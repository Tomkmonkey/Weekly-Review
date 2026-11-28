# SPEC — 周会系统（Weekly Review）

版本 v1.0 ｜ 日期 2026-11-23 ｜ 作者 高见远（首席架构师）
上游：`.design/PRD.md` v1.0、`.design/DECISIONS.md` D1–D8 / A1–A5
**本文是前后端唯一契约。与本文冲突的实现一律以本文为准；本文与 PRD 冲突处见 §15。**

---

## 0. 环境事实（不做其他假设）

| 项 | 值 | 验证方式 |
|---|---|---|
| 宿主机 | 用户自有 VPS，Linux x86_64，glibc | 用户提供 |
| Node | 22.x LTS。本机实测 **v22.22.2**、npm 10.9.7 | `node -v` |
| Node ABI | 127 | `process.versions.modules` |
| 用户规模 | 1 人。无账号体系、无多人、无分享入口 | D1 |
| 发信 | 163 个人邮箱，`smtp.163.com:465` SSL，客户端授权码 | D4 |
| 反向代理 | 用户自备（建议 Caddy 自动 HTTPS），本进程只监听 127.0.0.1 或 0.0.0.0:1366 | 本文 §9.1 |

---

## 1. 术语（出现即按此定义实现）

```
[术语] ISO 周
[人话] 一年按"第几周"编号，周一为一周第一天，跨年那几天算上一年的最后一周
[决定] 用 ISO 8601：iso_year + iso_week 两列，week_start 存该周周一的本地日期
[代价] 高：改周归属规则等于把所有历史趋势重算。注意 2026 年是 53 周年（2026-12-28 起为 W53），代码不许硬编码 52
```

```
[术语] 即时（epoch ms）
[人话] 所有"几点几分"存成一个整数，单位是毫秒，起点是 1970 年 UTC
[决定] 库里所有 *_at 列一律 INTEGER epoch ms（UTC）；所有"日期"列（week_start）一律 TEXT 'YYYY-MM-DD'
[代价] 中：以后换 Postgres 要改成 TIMESTAMPTZ，但两者可无损互转
```

```
[术语] 覆盖提交
[人话] 同一周只留一条记录，重填就是把这条换掉，不是再加一条
[决定] weeks 上 UNIQUE(iso_year, iso_week)；answers 上 PRIMARY KEY(week_id, question_id)；提交在单个事务内 DELETE+INSERT
[代价] 高：如果做成"追加"，趋势会重复计分且无法判重
```

```
[术语] 发信占位（claim）
[人话] 发信前先在库里"占个坑"：谁占到坑谁发，占不到说明别人已经发了
[决定] UPDATE ... WHERE sent_at IS NULL 的 changes 必须等于 1 才发信；这不是"查一下再发"
[代价] 中：多一个列与一次 UPDATE，换来进程重启/双击/重复 tick 都不会发两封
```

```
[术语] 在线备份
[人话] 数据库还在被别人用的时候也能拷出一份完整的文件，不用先停服务
[决定] 用 better-sqlite3 的 db.backup(dest)（SQLite 在线备份 API），不用 cp，不用 .db+.wal 拼
[代价] 低：一个函数调用
```

```
[术语] token 哈希
[人话] 数据库里只存邮件链接的"指纹"，不存链接原文，库被人看到也拼不出链接
[决定] token = randomBytes(32).base64url（43 字符）；库里存 sha256(token) 十六进制
[代价] 低：查表前先哈希一次
```

---

## 2. 技术栈（逐项钉死，不给备选清单）

| 层 | 选择 | 版本（钉死） | 为什么是它 | 安装是否要编译工具链 |
|---|---|---|---|---|
| 运行时 | Node.js | `>=22.12.0 <25`（实测 22.22.2） | 用户 VPS 已有；单进程 + 一个定时器，无需容器 | — |
| HTTP 框架 | Express | **5.3.0**（精确） | 18 个端点、3 个静态页。Express 5 原生支持 async handler 抛错进错误中间件，省掉每处 try/catch。Nest 要多一层 DI 才有同等功能，对 18 个端点属过度设计 | 否（纯 JS） |
| SQLite 驱动 | better-sqlite3 | **13.2.0**（精确） | 同步 API，`db.backup()` 直接给在线备份（不依赖 VPS 上有没有 `sqlite3` CLI）；`engines: node>=22` | **否**。实测 `npm i better-sqlite3@13.2.0` 用 3 秒装完 2 个包，走 prebuilt binary（node-gyp 未触发）。linux-x64 glibc 有对应 prebuild |
| 邮件 | nodemailer | **10.6.1**（精确） | 唯一在用的 SMTP 库；无依赖；支持 SSL/465 与 STARTTLS | 否（纯 JS） |
| 前端 | 无构建工具。原生 ES Module + 手写 SVG | — | 判据见 §2.1 | 否 |
| 数据库 | SQLite（文件） | 随驱动 | 单用户、每年 52 行周记录 + 624 行答案，SQLite 上限百万级，绰绰有余 | — |
| 进程守护 | systemd | 系统自带 | 见 §9.2 | — |

### 2.1 前端为什么不上 Vite + React + TS

判据只有一条：**三页（填写/趋势/后台）的总代码量 + 部署复杂度，哪个更小**。

| | 原生 ES Module | Vite + React + TS |
|---|---|---|
| 依赖体积 | 0 个前端依赖 | 约 180–250 MB node_modules |
| 构建步骤 | 无（`npm run build` 只做静态自检，见 §2.3） | tsc + vite build，多 2 个配置文件 |
| 三页总代码量（估算，按本 SPEC 的页面规格） | 约 1100 行（含手写 SVG 图表约 130 行） | 约 1250 行（同样的逻辑 + JSX + 类型；TS 类型约 80 行是净收益） |
| 图表 | 手写 SVG：折线带缺口 45 行、柱状 30 行、进度条 15 行 | 同样要手写或引入 recharts（+150KB） |
| 部署失败面 | 静态文件不存在就 404，一眼看出 | 构建失败、产物路径错、hash 缓存错 |
| 调试 | 浏览器直接看源码 | 需要 source map |

结论：**不上构建工具**。图形是"12 个点的折线 + 12 根的柱 + 4 条进度条"，任何图表库都比手写大一个数量级；表单状态是"12 组单选 + 4 个文本框 + 一个按钮的禁用条件"，用原生 DOM 大约 200 行。TS 的类型收益在共享契约上，而契约已由本文 + `scripts/smoke.mjs` 兜住。

### 2.2 明确不引入（写了就是不引入）

| 不引入 | 理由 |
|---|---|
| ORM（Prisma / Drizzle / Sequelize） | 6 张表、全部 SQL 已知。ORM 挡住的恰恰是本系统最需要的三条原生能力：原子占位 UPDATE、`db.backup()`、`ON CONFLICT` 覆盖提交 |
| UI 组件库（AntD / shadcn / Tailwind） | 视觉要求是"白底黑字无渐变"，一个 300 行的 `base.css` 就够。UI 库会带来主题覆盖与版本升级 |
| 图表库（ECharts / recharts / Chart.js） | 三个图都小于 45 行 SVG，引入即 +150KB 首屏 |
| 状态管理（Redux / Zustand） | 三页互不共享状态，各自一个模块级变量 |
| 日期库（dayjs / moment / luxon） | 只用 `Intl.DateTimeFormat` + 一个 ISO 周函数（§6.3 已验证），约 40 行 |
| 校验库（zod / joi） | 边界只有 18 个端点，`http/validate.js` 里 5 个原语（str/int/bool/enum/oneOf）够用 |
| Docker | 用户 VPS 单进程，systemd 足够；多一层镜像构建只增加部署失败面 |
| 日志库（pino / winston） | 输出 JSON lines 到 stdout，journald 管轮转（§9.4）。30 行 `log()` 够 |
| TypeScript | 见 §2.1 |

### 2.3 一条命令能跑起来

```bash
npm ci && npm run build && npm start
```

`package.json` 关键字段（精确版本，不用 `^`）：

```json
{
  "name": "weekly-review",
  "private": true,
  "type": "module",
  "engines": { "node": ">=22.12.0 <25" },
  "dependencies": {
    "better-sqlite3": "13.2.0",
    "express": "5.3.0",
    "nodemailer": "10.6.1"
  },
  "scripts": {
    "start": "node server/index.js",
    "build": "node scripts/build.mjs",
    "test": "node --test test/",
    "smoke": "node scripts/smoke.mjs",
    "backup": "node scripts/backup.mjs"
  }
}
```

`npm run build` **不打包**，它是一次**上线前自检**，任何一项不过就退出码非 0：

1. 对 `web/**/*.js` 逐个 `node --check`（语法错在浏览器里只报一行，这里能指到行号）
2. 扫 `web/**/*.html`：出现 `<script>` 内联代码、`on*=` 属性、`style=` 属性 → 失败（CSP 要求，见 §7.6）
3. 扫 `web/**/*` 与 `server/**/*`：出现 emoji → 失败（团队 P0 规则 1）
4. 扫 `web/**/*.css|js`：出现紫色系/粉色渐变 hex（`#a855f7`、`#d946ef`、`#ec4899` 及 `linear-gradient` 中含上述色）→ 失败（团队 P0 规则 2）
5. 写 `web/build.json`：`{ "version": "<git short sha 或时间戳>", "builtAt": <epoch ms>, "fileCount": n }`

`.nvmrc` 内容：`22`

### 2.4 图标策略（团队 P0 规则 1 的落地，全项目唯一来源）

**结论：图标几何一律来自 RemixIcon（MIT），但以「内联 SVG 拷贝」方式引入——不加 npm 依赖、不走 CDN、不用图标字体。全项目唯一落点是 `web/assets/icons.js`。**

与 DESIGN.md 的 `stack_note: 图标库全项目锁定 RemixIcon` 一致：**设计契约里的"锁定 RemixIcon"指的是几何与命名来源，不是"运行时加载 RemixIcon 包"。** 这两件事必须分开，否则首屏预算（§10.1）与 CSP（§7.7）都会被破。

| 项 | 钉死 |
|---|---|
| 几何来源 | RemixIcon 官方图标，共 6 个：`check-line`、`close-line`、`error-warning-line`、`restart-line`、`arrow-down-s-line`、`checkbox-blank-circle-fill`（名称已与设计逐个核对；注意 RemixIcon 的箭头族叫 `arrow-*`，**没有** `chevron-down-line` 这个名字）。**path 数据原样拷贝，不许手改坐标、不许改 stroke**。`-line` 后缀只出现在本列作溯源，**代码里的 key 一律不带后缀** |
| 落点 | 只有 `web/assets/icons.js` 一个文件，导出 `ICONS = { check, close, 'error-warning', restart, 'chevron-down', dot }`，每个值是完整 `<svg>` 字符串。代码里可 grep 到的图标名只有这 6 个 |
| 命名别名 | 设计文档里曾用 **`cross` 指 X 字形**，现已拆成两个独立图标：`close`（关闭）与 `error-warning`（错误）。**`web/` 任意文件出现 `cross` 这个 key 名 → 构建失败**。一个名字糊住两个语义，会让人拿叉当错误图标，用户以为那个叉能点。设计文档里保留一处点名禁令（为说明禁的是什么），不在 `web/` 下，门禁不会误报 |
| 用途映射（与 DESIGN.md §8.3 一致） | `check` = 判断题选中（是/否共用）；`close` = **只表示关闭**（弹层关闭按钮）；`error-warning` = **只表示出错**（字段错误、状态条失败、**提交失败常驻行行首**、登录错误）；`chevron-down` = 三个 `<select>` 的折叠箭头 + 发信日志「查看更多」；`restart` = `需重启` 前缀；`dot` = **只表示中性的状态变化**（满分变更图注行首，唯一一处） |
| **`dot` 与图中标记必须分开**（前端几乎必然把两者实现成同一个东西） | `dot` **只用在满分变更图注的行首**（唯一消费者，16px SVG），表示中性的状态变化。**图中的满分变更标记不是图标**，是 CSS 画的 4px 点或空心 `<circle>`，钉在那一周的时刻。一句话区分：**一个是「一句话前面的符号」，一个是「时间轴上的位置」**。以下两处**不用 `dot`**：① 失败常驻行行首用 `error-warning` 三角（那行讲的是出错，圆点会被读成"中性变化"）② 弹层锁定段不加任何图标（"锁住"不是"错误"，用 `error-warning` 会被读成"读取出错"） |
| SVG 规格 | 沿用 RemixIcon 原始 `viewBox="0 0 24 24"`；`fill="currentColor"`（RemixIcon 的 line 图标是 fill 而非 stroke，**不要改成 stroke**，改了就和设计稿对不上）；`width`/`height` 不写在 SVG 上，由外层 CSS 控制 |
| 尺寸 | 由 CSS `width/height` 控制。**允许集合只有 `{16, 20}`**：`check` / `error-warning` / `restart` / `dot` 用 16，`close` / `chevron-down` 用 20。**13px 与 24px 均不在集合内**（设计确认：原稿的 13px 是笔误；1.5 的 stroke 在 13px + DPR1 下会被抗锯齿糊成 2px 灰边）。若某处需要与 13px 文字同高，用文字符号或 CSS 画的圆点，**不要用图标缩到 13** |
| 颜色 | 只吃 `currentColor`。**但颜色禁止写成表现属性**：`fill="var(--accent)"` 不生效（表现属性不接受自定义属性），必须给 class 由 CSS 出颜色（`.chart-line { stroke: var(--accent) }`）；`stroke-width` / `r` / `d` / `points` 这类表现属性 CSP 不拦，可以直接写 |
| 数量 | **allowlist 是 6 个 key 的闭集，但契约不约束"导出几个"**。当前实现 6 个全部导出（`dot` 唯一消费者是满分变更图注行首）。新增图标必须：① 在 DESIGN.md 里指明用的哪个 RemixIcon 名 ② 拷进 icons.js ③ 在本表登记 ④ 同步改 `scripts/build.mjs` 的 allowlist。四条缺一条即构建失败 |
| **新图标的两问判据**（比一张清单好用，因为它管将来还没出现的图标） | 加图标前先问两件事：① 它属于**动作**还是**状态**？——线描 = 动作，实心 = 状态；② 若属于状态，它是**中性变化**还是**出错**？——圆点 = 中性，三角 = 出错。两问答完，形状就定了，不需要讨论"哪个好看" |
| **allowlist 是许可清单，不是库存清单**（门禁语义） | `require:build` 只检查"导出的 key 是否**超出** allowlist"（防造新图标），**不检查"allowlist 里的 key 是否都导出"**。理由：任何时刻都可能出现"许可了但暂时不用"的图标；全等检查会把许可清单变成强制清单，逼实现者落一个没人调用的代码路径。**子集通过，超出失败。** |
| **符号分工：圆点 = 中性变化，三角 = 出错** | `dot` 唯一消费者是**满分变更图注的行首**（中性变化：满分从 12 降到 11，不是问题）。**失败常驻行用 `error-warning` 的三角，不用圆点**——那行讲的是出错。把两者都做成圆点，等于告诉用户"满分变化和提交失败是同一类事"。三角另有优势：独立形状，不与"未读标记/分隔符"这类圆点语义相撞，色觉障碍用户读起来更稳 |
| 三条设计判断（已入契约） | ① **「否」按钮不加 `close` 图标**：选中态统一用 `check`。给「否」加叉会让同一个叉同时表示"否定答案"与"错误"，形状与语义打架。② **图表数据点用 `<circle>`，不用图标**：图标自带 stroke 与内边距，当数据点会偏 0.5px。③ **图表上的满分变更标记用 CSS 画的 4px 点**（贴在数据点上），不用图标——坐标上的标记与文字行首的前缀是两件事，前者该用图形基元，后者该用图标 |
| 许可 | `web/assets/icons.LICENSE` 存 RemixIcon 的 MIT 原文 + 一行来源 URL。**这是引用的法定义务，不是可选项** |
| 禁止 | emoji 当图标；图标字体（Font Awesome / Iconfont / remixicon.css）；运行时依赖（`npm i remixicon`、`@remixicon/react`、`<link href="...remixicon.css">`、`@iconify`、`lucide`、`heroicons`）；`background-image` 引位图；**用缩小到 13px 的图标去对齐 13px 小字** |
| 门禁（`scripts/build.mjs`） | ① emoji 扫描（已有）② `web/**` 出现 `remixicon.css`、`@iconify`、`font-awesome`、`lucide`、`heroicons`、`<link` 指向外部图标 CDN → 失败 ③ `package.json` 出现 `remixicon`/`@remixicon/*` 依赖 → 失败 ④ `icons.js` 导出的 key **超出** 6 个 allowlist → 失败（**注意：是"超出"才失败，不是"必须全有"**，见下方说明） ⑤ `icons.js` 里的 `viewBox` 不是 `0 0 24 24` → 失败 ⑥ `web/**` 出现 `cross` 这个 key 名 → 失败（别名禁止）⑦ CSS 里图标宽高出现 `13px` 或 `24px` → 失败 |

为什么"拷贝 5 个 path"比"引一个包"好，又比"自己画"对：

| 方案 | 首屏成本 | CSP | 与设计稿一致性 | 判定 |
|---|---|---|---|---|
| `npm i remixicon` + 引 css/字体 | +50–120 KB（字体或全量 css） | 需放开 `font-src`，破 §7.7 | 高 | **否** |
| CDN `<link>` | +1 外部请求，离线/被墙即掉图 | 需放开 `style-src`/`font-src` | 高 | **否** |
| 自己画 5 个图标 | +1.2 KB | 干净 | **低**——我画的勾和设计师心里的勾不是一条曲线 | 否（我原先的决定，现改） |
| **拷贝 RemixIcon 的 5 个 path 进 icons.js** | +1.2 KB | 干净 | 高（几何完全一致） | **是** |

我原先写的是"手写 4 个图标"。设计师给出了具体几何来源（RemixIcon）之后，手写就变成"用我的曲线覆盖设计师的曲线"，这是架构师在替设计做像素决定，越界了。改为拷贝。

**数量的收敛过程（4 → 6 → 5 → 6 → 5 → 6，最终 6）**，记下来防止有人以为在瞎改：

1. **4**（我的初稿）：`check / cross / chevron / dot`，其中 `dot` 指图表数据点
2. **6**：设计第一轮映射与本文件别处已在用的 `close / error-warning / restart` 冲突，按并集放到 6
3. **5**：设计第二轮把 `cross` 拆成 `close` + `error-warning`、撤掉 `dot`（数据点改 `<circle>`、图上标记改 CSS 4px 点）、补 `chevron-down`
4. **6**：一度回补 `dot`，理由是"架构原本在用"
5. **5**：复核发现第 4 步的前提已不存在（原用途已被 `<circle>`/CSS 点取代），撤回
6. **6**：`dot` 的用途重新定义为"行首状态点"，与图中标记彻底分开（当时写的是两处落点，第 7 步收敛为一处）
7. **5（最终落地）**：设计判断失败常驻行的第二信号用 `error-warning` 的三角更强（独立形状、与红灰都不撞、语义更准），`dot` 本轮不落码

**真正的收敛动作不是定一个数，而是把"导出几个"从契约里删掉**：allowlist 固定 6 个闭集（删了会回潮），导出数量由实现按诉求决定，门禁只做子集检查。

**定稿：allowlist 6 个闭集；当前实现 6 个全部导出。** 契约不约束导出数量——理由与三种状态的代价对比见 §17.9。

**这段反复要记的教训**：改图标数量之前，必须先问"这个图标现在还用在哪"，再问"这个名字要不要留"。第 3 步到第 5 步的三次翻转，根因都是拿"名字"当"用途"来判断——同一个名字在不同轮次指的不是同一件事，结论自然不同。第 6 步之所以能定下来，是因为先定死了用途（行首状态点），数量才跟着确定。

---

## 3. 数据模型

### 3.1 时间与类型的三条硬规则

1. **瞬时时间**（发生过的事）：`INTEGER` epoch ms，UTC。列名以 `_at` 结尾。禁止存字符串、禁止存本地时间。
2. **日历日期**（属于哪一天这件事）：`TEXT` 'YYYY-MM-DD'，含义是**配置时区下的本地日期**。列名以 `_start`/`_date` 结尾。只有 `weeks.week_start` 一个。
3. **不存派生值**：`week_end`、`label`（2026-W47）、周号对应的月份，全部读时算，不落库。

理由：周归属规则（§6 PRD：按周一所在月计）一旦落库成 `month` 列，改规则要改历史数据；不落库则只改一个纯函数。

### 3.2 完整 DDL（`server/db/schema.sql`，已在 Node 22 + better-sqlite3 13.2.0 上跑通）

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 键值配置。value 一律 TEXT，读时按 schema 转类型（见 §3.5）
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id         TEXT PRIMARY KEY,                       -- 'L1-1' … 'L4-3'，业务键，永不复用
  law        TEXT NOT NULL CHECK (law IN ('L1','L2','L3','L4')),
  seq        INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 3),
  text       TEXT NOT NULL CHECK (length(text) BETWEEN 4 AND 200),
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_law_seq ON questions(law, seq);

CREATE TABLE IF NOT EXISTS weeks (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  iso_year           INTEGER NOT NULL CHECK (iso_year BETWEEN 2000 AND 2999),
  iso_week           INTEGER NOT NULL CHECK (iso_week BETWEEN 1 AND 53),
  week_start         TEXT    NOT NULL CHECK (week_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  token_hash         TEXT    UNIQUE,                 -- sha256(token) hex；null = 未发过信
  token_expires_at   INTEGER,
  send_claimed_at    INTEGER,                        -- 占位时间；发信成功后转成 sent_at
  sent_at            INTEGER,
  mail_attempts      INTEGER NOT NULL DEFAULT 0,
  reminder_claimed_at INTEGER,
  reminder_sent_at   INTEGER,
  submitted_at       INTEGER,
  score              INTEGER CHECK (score >= 0),
  max_score          INTEGER CHECK (max_score >= 0),
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  CHECK (score IS NULL OR max_score IS NULL OR score <= max_score),
  CHECK (submitted_at IS NULL OR (score IS NOT NULL AND max_score IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_weeks_iso ON weeks(iso_year, iso_week);
CREATE INDEX IF NOT EXISTS idx_weeks_week_start ON weeks(week_start);
CREATE INDEX IF NOT EXISTS idx_weeks_submitted ON weeks(submitted_at) WHERE submitted_at IS NOT NULL;

-- 答案带题干快照：改题干/停用题目都不影响历史（AC-13）
CREATE TABLE IF NOT EXISTS answers (
  week_id       INTEGER NOT NULL REFERENCES weeks(id) ON DELETE CASCADE,
  question_id   TEXT    NOT NULL,
  value         INTEGER NOT NULL CHECK (value IN (0,1)),
  text_snapshot TEXT    NOT NULL,                    -- 提交那一刻的题干原文
  law           TEXT    NOT NULL CHECK (law IN ('L1','L2','L3','L4')),
  seq           INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 3),
  PRIMARY KEY (week_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_answers_law ON answers(law);

CREATE TABLE IF NOT EXISTS reflections (
  week_id    INTEGER PRIMARY KEY REFERENCES weeks(id) ON DELETE CASCADE,
  f1         TEXT NOT NULL CHECK (length(f1) <= 300),
  f2         TEXT NOT NULL CHECK (length(f2) <= 300),
  f3         TEXT NOT NULL CHECK (length(f3) <= 300),
  f4         TEXT,                                   -- 允许 NULL（PRD 4.3：留空写 NULL，不写空串）
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL CHECK (kind IN (
               'mail_sent','mail_failed','mail_skipped','reminder_sent',
               'link_opened','form_submitted','backup_done','backup_failed')),
  week_id    INTEGER REFERENCES weeks(id) ON DELETE SET NULL,
  detail     TEXT,                                   -- ≤500 字符，禁止放 token/密码
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_kind_created ON events(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_week ON events(week_id);

CREATE TABLE IF NOT EXISTS mail_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  week_id       INTEGER REFERENCES weeks(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('weekly','reminder','test','manual')),
  to_addr       TEXT NOT NULL,
  subject       TEXT NOT NULL,
  ok            INTEGER NOT NULL CHECK (ok IN (0,1)),
  smtp_code     TEXT,                                -- '250' / 'EAUTH' / 'ETIMEDOUT'
  smtp_response TEXT,                                -- 原始返回，截 500 字符（AC-14 要它）
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_log_created ON mail_log(created_at DESC);
```

初始化顺序：`schema.sql` → 种子 12 题（`seed-questions.sql`）→ 种子 settings 默认值（§3.5）。

### 3.3 `weeks` 逐列说明（这张表决定其余一切）

| 列 | 类型 | 谁能写 | 说明 |
|---|---|---|---|
| `iso_year`/`iso_week` | INTEGER | 调度器（创建行时） | 唯一业务键。**同一周只有一行**，由 UNIQUE 兜底 |
| `week_start` | TEXT | 调度器 | 该周周一的本地日期。趋势按它排序、按月归属 |
| `token_hash` | TEXT UNIQUE | 调度器 | 每次发信重新生成（主信与补发提醒共用同一 token，见 §6.5） |
| `token_expires_at` | INTEGER | 调度器 | `sent_at + link_ttl_days*86400000`。**发信时算定，之后改设置不追溯**（PRD #13） |
| `send_claimed_at` | INTEGER | 调度器 | 发信占位。非空且 `sent_at` 为空 = 正在发/上次发到一半死了 |
| `sent_at` | INTEGER | 调度器 | 确认发出。**非空 = 永不再发主信** |
| `mail_attempts` | INTEGER | 调度器 | 每个窗口内最多 5 次，超了不再重试（避免 163 风控） |
| `reminder_claimed_at`/`reminder_sent_at` | INTEGER | 调度器 | 与主信同构，补发提醒用 |
| `submitted_at` | INTEGER | 提交接口 | 非空即"本周已填写"（AC-06） |
| `score`/`max_score` | INTEGER | 提交接口 | **提交时快照**。停用题后历史分数不变（AC-13） |
| `version` | INTEGER | 提交接口 | 每次覆盖 `+1`，用于审计"被覆盖过几次" |

### 3.4 索引与查询的对应关系

| 查询 | 用到的索引 |
|---|---|
| 按周取一条（每次 tick、每次打开链接） | `uq_weeks_iso`、`token_hash` 的 UNIQUE |
| 趋势页近 12 周 / 本年 / 全部，按 `week_start` 排序 | `idx_weeks_week_start` |
| 统计已提交周 | `idx_weeks_submitted`（部分索引，只索引已提交行） |
| 定律得分率 `GROUP BY law` | `idx_answers_law` |
| 后台最近 30 条发信 | `idx_mail_log_created` |
| 状态条"上次发信结果" | `idx_mail_log_created` 首行 |

数据量上限：52 行/年 `weeks`、624 行/年 `answers`。**50 年也不到 4 万行**，不需要分区、不需要归档策略。这条写下来是为了防止后来者过度设计。

### 3.5 settings 键清单（唯一真源，含默认值与取值范围）

| key | 类型 | 默认 | 范围/校验 | 生效 |
|---|---|---|---|---|
| `send_weekday` | int (1=周一…7=周日) | `1` | 1–7 | 即时 |
| `send_time` | str `HH:mm` | `"08:00"` | 正则 `^([01]\d|2[0-3]):[0-5]\d$` | 即时 |
| `timezone` | str IANA | `"Asia/Shanghai"` | `Intl.supportedValuesOf('timeZone')` 包含它，否则拒绝保存 | 即时 |
| `recipients` | str 逗号分隔 | `""` | 逗号切开后逐个过邮箱正则，1–3 个；空 = 不发信 | 即时 |
| `from_name` | str | `"Weekly Review"` | 1–60 字符 | 即时 |
| `smtp_host` | str | `"smtp.163.com"` | 非空 | 即时 |
| `smtp_port` | int | `465` | 1–65535 | 即时 |
| `smtp_secure` | str | `"ssl"` | `ssl` \| `starttls` | 即时 |
| `smtp_user` | str | `""` | 非空才发信 | 即时 |
| `smtp_pass` | str（**只写不读**） | `""` | 空串/缺省 = 不修改 | 即时 |
| `reminder_enabled` | bool | `1` | 0/1 | 即时 |
| `reminder_weekday` | int | `3` | 1–7 | 即时 |
| `reminder_time` | str `HH:mm` | `"20:00"` | 同上 | 即时 |
| `link_ttl_days` | int | `7` | 1–30 | 即时 |
| `admin_password_hash` | str（`scrypt$…`，**只写不读**） | `""` | 见 §7.1 | 即时 |
| `session_version` | int | `0` | 登出/改密时 +1 | — |
| `auth_fail_count` | int | `0` | ≥0 | — |
| `auth_lock_until` | int epoch ms | `0` | — | — |
| `backup_last_at` | int epoch ms | `0` | — | — |
| `backup_last_ok` | bool | `0` | — | — |
| `base_url` | str | `""` | 优先由环境变量 `BASE_URL` 提供；`BASE_URL_AUTO=1` 时留空，首次登录后台时自动记录当前访问地址，**不在页面可改** | 需重启（env）/ 即时（自动记录） |

端口 / 数据路径 / 日志级别（PRD #17–#19）**不进 settings 表**：它们要在进程启动前读到，存在库里等于自己骗自己。后台页只读展示 + 标注"改 `Environment=` 后重启"。见 §15 偏离项 3。

### 3.6 WAL：开

| | 选择 | 理由 |
|---|---|---|
| `journal_mode` | **WAL** | 调度器每 20 秒读一次、写只发生在发信/提交时；WAL 下读写不互斥，不会出现 `SQLITE_BUSY` 把 tick 卡死 |
| `synchronous` | **FULL** | 每周只写 1–2 次。FULL 与 NORMAL 的差别是"断电丢最后一次提交"，而丢的正是用户刚填完的 16 个字段。一个 fsync 几毫秒，不值得省 |

**备份影响（必须写进运维文档）**：WAL 模式下数据库是三个文件 `app.db` / `app.db-wal` / `app.db-shm`。**`cp app.db` 会得到一个坏备份**（缺 WAL 里的最新提交）。所以备份只有两条路：
- 程序内：`db.backup(dest)`（本项目采用）
- 手工：`sqlite3 data/app.db "VACUUM INTO 'data/backup/app-xxx.db'"`（需 VPS 装了 sqlite3 CLI，非必需）

---

## 4. 接口契约

### 4.1 通用约定

**响应信封**（除 CSV 外全部适用，含 4xx/5xx）：

```json
{ "code": 0, "data": {}, "message": "" }
```

- `code` 0 = 成功；非 0 见 §4.2
- 失败时 `data` 为 `null`，`message` 是给用户看的中文一句话
- 详细字段错误放 `data: { field, reason }` 或 `data: { fields: [{field, reason}] }`

**其他约定**：

| 项 | 约定 |
|---|---|
| 前缀 | 所有 API 在 `/api/v1`。URL 带版本，不用 Header |
| 认证 | 后台接口靠 Cookie `wr_session`；填写接口靠路径里的 token。**没有其他认证方式** |
| 内容类型 | 所有写接口必须 `Content-Type: application/json`，否则 415 |
| 请求体上限 | 64 KB（`express.json({limit:'64kb'})`）。16 个字段最多 1.3KB，留足余量 |
| 分页 | 只有 `mail/logs` 需要，用 `?limit=`（默认 30，上限 200），不做游标 |
| 时间输出 | 一律 ISO 8601 带偏移，如 `2026-11-23T08:00:00+08:00`；另给 `_ms` 整数版本供前端排序 |
| 幂等 | 每个写接口在本文单独标注（§4.4 汇总） |
| 缓存 | 所有 `/api/*` 响应 `Cache-Control: no-store` |
| 超时 | 前端 fetch 一律 `AbortSignal.timeout(15000)`；服务端到 SMTP 25 秒（§4.5） |

### 4.2 错误码表（唯一真源）

| code | HTTP | message（用户可见） | 何时 |
|---|---|---|---|
| 0 | 200 | — | 成功 |
| 1001 | 400 | `参数不对：{字段}` | 边界校验失败 |
| 1002 | 401 | `请先登录` | 无会话/会话失效 |
| 1003 | 401 | `密码不对` | 登录密码错（PRD §3 页面 3 原文） |
| 1004 | 429 | `错误次数过多，请 {n} 分钟后再试` | 锁定中 |
| 1005 | 404 | `这条链接无效` | token 查不到 |
| 1006 | 410 | `这条链接已过期` | token 过期（`data.expired_at` 带日期） |
| 1007 | 409 | `题库已变更，请刷新后重填` | 提交时题目集与页面不一致（§5.3） |
| 1008 | 409 | `本周已填写，是否覆盖` | 已提交且未带 `confirm_overwrite` |
| 1009 | 404 | `记录不存在` | 周详情查不到 |
| 1010 | 403 | `请求来源不被允许` | Origin/Referer 校验失败 |
| 1011 | 409 | `该周记录已存在` | 唯一约束兜底（正常不该出现） |
| 1012 | 502 | `邮件发送失败` | SMTP 失败（`data.smtp_code`/`data.smtp_message` 给原始信息） |
| 1013 | 415 | `请求格式不对` | 非 JSON body |
| 1014 | 500 | `服务出错了` | 未捕获异常（细节只进日志） |
| 1015 | 503 | `邮件通道未配置` | 点测试邮件但 SMTP 五项不全 |

### 4.3 端点逐个定义

#### A. 填写页（token 作用域，无需登录）

**A1 `GET /api/v1/fill/:token`**

- 副作用：写 `events(kind='link_opened')`，**同一 token 每 6 小时最多一条**（去重，避免刷新刷爆）
- 成功 `200`：

```json
{
  "code": 0,
  "data": {
    "status": "open",
    "week": { "iso_year": 2026, "iso_week": 48, "label": "2026-W48",
              "week_start": "2026-11-23", "week_end": "2026-11-29" },
    "questions": [
      { "id": "L1-1", "law": "L1", "seq": 1, "text": "本周我把想养成的那件事，写在了每天都会看到的地方（便签、日历、待办清单）" }
    ],
    "max_score": 12,
    "expires_at": "2026-11-30T08:00:00+08:00",
    "expires_at_ms": 1796025600000
  }
}
```

- `status` 四值：`open` / `submitted` / `expired` / `no_questions`
  - `submitted` → 额外带 `submitted: { at, at_ms, score, max_score, laws: [...] }`，**不含任何答案原文或填空内容**（AC-06）
  - `expired` → 额外带 `expired_at`，**不含分数、不含答案**（AC-08）
  - `no_questions` → `questions: []`，页面显示"题库未启用"
- 失败：1005（404）、1006（410）

**A2 `POST /api/v1/fill/:token/submit`**

```json
{
  "answers": [ { "id": "L1-1", "value": 1 }, { "id": "L1-2", "value": 0 } ],
  "reflections": { "f1": "…", "f2": "…", "f3": "…", "f4": "" },
  "confirm_overwrite": false
}
```

- 校验顺序（任一失败即返回，顺序固定，便于测试）：
  1. token 存在且未过期 → 否则 1005/1006
  2. `answers` 数组长度 == 当前启用题数，且 id 集合完全相等 → 否则 1007（`data.expected: ["L1-1", …]` 让页面重渲染）
  3. `value` ∈ {0,1}
  4. `f1`/`f2`/`f3` trim 后非空且 ≤300 字符；`f4` 可空（空串归一成 `null`）
  5. 已提交且 `confirm_overwrite !== true` → 1008
- 成功 `200`：

```json
{
  "code": 0,
  "data": {
    "score": 9, "max_score": 12, "submitted_at": "2026-11-23T08:12:44+08:00",
    "overwritten": false,
    "laws": [ { "law": "L1", "score": 3, "max": 3 }, { "law": "L2", "score": 2, "max": 3 },
              { "law": "L3", "score": 2, "max": 3 }, { "law": "L4", "score": 2, "max": 3 } ]
  }
}
```

- 事务边界（必须同一个 `db.transaction` 内，任何一步抛错整体回滚）：`DELETE answers(week_id)` → `INSERT answers`（带题干快照）→ upsert `reflections` → `UPDATE weeks SET submitted_at, score, max_score, version=version+1, updated_at` → `INSERT events(form_submitted)`
- 幂等：**幂等（覆盖语义）**。同内容重复提交结果一致，只有 `updated_at`/`version` 变。原因见 §4.4

**A3 `GET /f/:token`（HTML，不是 API）**

- 返回 `web/fill.html` 静态文件，不含任何用户数据（数据由 A1 取）。`Content-Type: text/html; charset=utf-8`
- 响应头：`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex, nofollow`（token 在 URL 里，绝不能进 Referer 或搜索引擎）

#### B. 后台认证

**B1 `POST /api/v1/admin/login`** body `{ "password": "…" }`

- 成功 `200`：`{ code:0, data:{ ok:true } }` + `Set-Cookie: wr_session=…; HttpOnly; SameSite=Strict; Path=/; Max-Age=604800[; Secure]`
- 失败：1003（401，`data.remaining_attempts` 1–4）、1004（429，`data.locked_until_ms`）、1002（401，还没设过密码）
- 副作用：成功 → `auth_fail_count=0`, `auth_lock_until=0`；失败 → count+1，达 5 则 `auth_lock_until=now+15min`
- 幂等：**不可重试**（每次失败都会累加计数，前端不许自动重试）

**B2 `POST /api/v1/admin/logout`**（需会话）

- `200` `{code:0,data:{ok:true}}` + 清 cookie + `session_version += 1`（让已发出的所有 cookie 立刻失效）
- 幂等：幂等

**B3 `GET /api/v1/admin/session`**（无需会话）

```json
{ "code": 0, "data": { "authenticated": true, "password_set": true } }
```

- 用途：页面判断"显示登录框还是首次设置密码框"。信息量仅为布尔，可接受

**B4 `POST /api/v1/admin/password`**

- 首次（`admin_password_hash` 为空）：无需会话，body `{ "next_password": "…" }`，长度 ≥12；成功后**直接返回会话 cookie**（省一次登录）
- 之后：需会话，body `{ "current_password": "…", "next_password": "…" }`，须校验 current
- 成功 `200` `{code:0,data:{ok:true}}`；成功即 `session_version += 1` 并对当前请求重发 cookie（**不踢当前会话**，PRD #16）
- 失败：1001（长度不足/新旧相同）、1002、1003
- 幂等：非幂等，禁止重试

#### C. 设置

**C1 `GET /api/v1/admin/settings`**（需会话）

```json
{
  "code": 0,
  "data": {
    "send_weekday": 1, "send_time": "08:00", "timezone": "Asia/Shanghai",
    "recipients": "", "from_name": "Weekly Review",
    "smtp_host": "smtp.163.com", "smtp_port": 465, "smtp_secure": "ssl",
    "smtp_user": "",
    "smtp_pass_set": true,
    "smtp_pass_masked": "••••••1234",
    "smtp_configured": true,
    "reminder_enabled": 1, "reminder_weekday": 3, "reminder_time": "20:00",
    "link_ttl_days": 7,
    "readonly_env": { "port": 1366, "data_dir": "/opt/weekly-review/data",
                      "log_level": "info", "base_url": "https://review.example.com" },
    "effects": { "send_time": "instant", "timezone": "instant", "port": "restart" }
  }
}
```

- **`smtp_pass` 永不出现在响应里**（AC-15）。只有 `smtp_pass_set` 布尔与 `smtp_pass_masked`（`••••••` + 末 4 位）
- `admin_password_hash` **绝不返回**，只返回 `password_set`

**C2 `PATCH /api/v1/admin/settings`**（需会话，body 为部分字段）

- 提交 `smtp_pass: ""` 或省略 → 不改；非空 → 覆盖
- 响应同 C1 全量 + `data.restart_required: ["port"]`（本次改了需重启的项时）
- 失败：1001（`data.fields: [{field,reason}]`）、1002、1010
- 副作用：保存成功后 `scheduler.wake()`，下一 tick 立刻按新时间判定（"即时生效"的落地方式）
- 幂等：幂等（同值重复 PATCH 结果一致）

#### D. 题库

**D1 `GET /api/v1/admin/questions`**（需会话）

```json
{ "code": 0, "data": { "items": [
  { "id": "L1-1", "law": "L1", "seq": 1, "text": "…", "enabled": 1,
    "answered_count": 41, "updated_at": "…" } ] } }
```

**D2 `PATCH /api/v1/admin/questions/:id`**（需会话）body `{ "text"?: string, "enabled"?: 0|1 }`

- 只允许 `text` 与 `enabled`。出现 `law`/`seq`/`delete` → 1001 `"题库只可改文字或停用"`
- 停用后若启用题数变 0 → 1001 `"至少要保留一道启用的题"`
- `text` 长度 4–200，trim 后非空
- **没有 `DELETE /api/v1/admin/questions/:id` 路由**（PRD 4.4：不可删除）。请求它得到 404
- 幂等：幂等

#### E. 邮件

**E1 `POST /api/v1/admin/mail/test`**（需会话）body `{ "to"?: "x@y.com" }`

- 成功 `200`：`{ code:0, data:{ ok:true, smtp_code:"250", smtp_response:"250 Mail OK", to:"…" } }`
- SMTP 失败 `502`：`{ code:1012, data:{ ok:false, smtp_code:"EAUTH", smtp_message:"535 Error: authentication failed" }, message:"邮件发送失败" }`
  → **原始错误码与原文必须透出**（AC-14，用户要靠它去搜 163 授权码问题）
- 未配置 → 1015
- 侧记 `mail_log(kind='test')`，**不改任何 weeks 状态**
- 幂等：非幂等（会真发信），前端按钮点击后禁用 3 秒

**E2 `GET /api/v1/admin/mail/logs?limit=30`**（需会话）

```json
{ "code": 0, "data": { "items": [
  { "id": 88, "kind": "weekly", "iso_year": 2026, "iso_week": 47,
    "to": "me@example.com", "subject": "第 47 周 …", "ok": true,
    "smtp_code": "250", "created_at": "2026-11-16T08:00:03+08:00" } ], "limit": 30 } }
```

**E3 `POST /api/v1/admin/dispatch/now`**（需会话）body `{ "kind": "weekly" | "reminder" }`

- 用途：漏发补救 / 换邮箱后立刻验证。强制发本周那一封（忽略时间窗口，仍走占位）
- 已发过且 `force !== true` → 1008；带 `force: true` 则重置 `sent_at = NULL` 后重发（**这是唯一的"撤销已发"入口**，只允许会话用户操作）
- 记录 `mail_log(kind='manual')`
- 幂等：非幂等

**E4 `GET /api/v1/admin/status`**（需会话）

```json
{ "code": 0, "data": {
  "smtp_configured": true,
  "last_mail": { "ok": true, "at": "2026-11-16T08:00:03+08:00", "kind": "weekly" },
  "consecutive_failures": 0,
  "next_weekly_at": "2026-11-23T08:00:00+08:00",
  "next_reminder_at": "2026-11-25T20:00:00+08:00",
  "this_week": { "iso_year": 2026, "iso_week": 48, "sent": true, "submitted": false },
  "last_backup": { "ok": true, "at": "2026-11-23T03:00:01+08:00" },
  "auth_locked_until": null,
  "version": "1.0.0"
} }
```

- `consecutive_failures ≥ 2` → 页面顶部显示醒目提示（PRD R2）
- `smtp_configured === false` → 提示态"未配置邮件通道，不会发信"

#### F. 趋势 / 周详情 / 导出

**F1 `GET /api/v1/trends?range=12w|year|all`**（**无需会话**，趋势页是根路径公开只读）

> 为什么公开：用户从桌面浏览器直接开 `/trends`，加登录会把 G2 的心智负担搬到复盘场景。数据是自评分数，不含 token，不含可提交入口。填写页仍需 token+过期校验。

```json
{ "code": 0, "data": {
  "range": "12w", "timezone": "Asia/Shanghai", "generated_at": "…",
  "scale_max": 12,
  "submitted_weeks": 8, "expected_weeks": 10, "submit_rate": 0.8,
  "weekly": [
    { "iso_year": 2026, "iso_week": 39, "week_start": "2026-09-21", "score": 9, "max_score": 12 },
    null
  ],
  "monthly": [
    { "ym": "2026-09", "avg_score": 8.5, "count": 4 },
    null
  ],
  "laws": [ { "law": "L1", "yes": 19, "answered": 45, "rate": 0.42 } ],
  "extremes": { "max": { "iso_year": 2026, "iso_week": 41, "score": 11 },
                "min": { "iso_year": 2026, "iso_week": 44, "score": 5 } },
  "max_score_changes": [ { "week_start": "2026-10-05", "from": 12, "to": 11 } ]
} }
```

口径（与 PRD §6 一致处不重复，改动处见 §15）：

| 字段 | 定义 |
|---|---|
| `scale_max` | **图表 y 轴上限**，`SELECT COUNT(*) FROM questions`（**含已停用题**）。语义是"这个量表的天花板"，因此**不随区间变、不随停用题变**，只随题库扩容变（v1 题库不可增删，所以恒为 12）。这是全响应里**唯一**允许当作 y 轴上限的值——拿 `weekly[].max_score` 当轴上限会让 12 分的周落到轴外，或在切区间时让轴伸缩 |
| `weekly` | `range=12w`：以本周为最后一个点，往前共 12 个 ISO 周；无提交为 `null`（前端画缺口，**不画 0**）。`range=year`：本年全部 ISO 周。`range=all`：从第一条提交周到本周 |
| `expected_weeks` | `COUNT(weeks WHERE sent_at IS NOT NULL AND 落在区间内)`——**"应提交"= 系统真的发出过链接的周**，见 §15 偏离项 2 |
| `submitted_weeks` | 区间内 `submitted_at IS NOT NULL` 的周数 |
| `submit_rate` | `submitted_weeks / max(1, expected_weeks)`，保留 3 位 |
| `monthly` | 按 `week_start` 的年月归属（PRD §6 周归属规则）；`avg_score` 分母 = 该月提交周数；无提交月为 `null` |
| `laws[].rate` | `yes / answered`。`answered` = 区间内 `answers` 表该定律的行数——**"答过的次数"**，见 §15 偏离项 1 |
| `extremes` | 仅 `range=year` 返回，无提交时 `null` |
| `max_score_changes` | 相邻已提交周 `max_score` 发生变化的点，供趋势页标注满分变化（PRD §5、AC-13）。**不变量：一周最多一条**（`max_score` 是每周一个标量，变更是相邻已提交周的差分，同一周不可能出现两个 from/to）。若有间隔周，变更落在**后一条已提交周**的 `week_start` 上。消费规则见 §8.4 第 3 条 |

- 失败：1001（range 值非法）

**F2 `GET /api/v1/weeks/:isoYear/:isoWeek`**（**分级授权**：答案公开，填空需凭据）

| 数据块 | 谁可见 | 理由 |
|---|---|---|
| `week` / `submitted_at` / `score` / `max_score` | **所有人**（与 F1 同级） | 这些数字 F1 已经公开了，再藏没有意义 |
| `answers[]`（12 个 0/1 + 题干快照 + 定律归属） | **所有人** | 题干来自 PRD 公开题库，分值只有 12 个比特。用户点开某周的真实动机是"我哪一题答了否"，藏起来等于把趋势页最常用的动作变成登录墙 |
| `reflections`（f1–f4 原文） | **需会话，或带该周未过期 token** | 这四段是全系统唯一真正私密的内容：用户自己写的"最大阻力""下一步"。趋势页在站点根路径且无需登录，若一并公开，等于把一部个人周记放到公网上 |

**依据（威胁模型）**：F1 公开的代价是"别人知道你的自评分数走势"，这是可接受的；F2 若把 f1–f4 也公开，代价升级为"别人能读你一年的私人笔记"，这不是同一个量级。所以按数据敏感度切开，而不是按接口切。

响应（未授权时 `reflections: null` + `reflections_locked: true`）：

```json
{ "code": 0, "data": {
  "week": { "iso_year": 2026, "iso_week": 47, "week_start": "2026-11-16" },
  "submitted_at": "2026-11-16T08:31:02+08:00",
  "score": 9, "max_score": 12,
  "answers": [ { "question_id": "L1-1", "law": "L1", "seq": 1, "value": 1,
                 "text": "（提交时的题干原文）" } ],
  "reflections": null,
  "reflections_locked": true } }
```

已授权时 `reflections: { f1, f2, f3, f4 }`、`reflections_locked: false`。

- **答案文本取 `answers.text_snapshot`，不 join 当前 `questions` 表**（AC-13 的落地）
- 失败：1009（该周无记录，或该周未提交）。**已不再返回 1002**——公开放宽后没有"未认证"这个失败态
- **侧信道禁令（未授权时必须守住）**：`reflections_locked: true` 时，前端**不许**对 `f1`–`f4` 渲染任何"未填写 / 空 / 无内容"之类字样，也不许用占位符长度暗示内容有无。理由：`f4` 本来就是可空字段（PRD 4.3），如果锁定态下把 `null` 显示成"未填写"、把"有值但被锁"显示成别的，用户就能从空值反推出"他到底写没写"，分级授权等于白做。锁定态的文案必须**与数据无关**（固定一句「这些笔记需要登录后查看」+ 去登录入口）。**落地细节**：锁定态下前端不许对 f1–f4 做任何依赖内容长度的处理（按字数撑高占位块、按行数决定间距等），这类代码会无意中泄漏"有内容/没内容"。验收时这一条只能人工看，机器抓不到
- 残留面：公开部分可被枚举（`for w in 1..53`）。因此 `answers` 里不得再加任何自由文本字段；将来若有人要往这里加 `f1`，那就是把私密区块重新公开，必须回来改本节
- 幂等：幂等（只读）

**F3 `GET /api/v1/export.csv?range=12w|year|all`**（需会话）

- `Content-Type: text/csv; charset=utf-8`，`Content-Disposition: attachment; filename="weekly-review-20261123.csv"`
- 首行 UTF-8 BOM（`\uFEFF`，Excel 中文不乱码）。这是 CSV 的唯一例外：不走 JSON 信封
- 列：`week, week_start, submitted_at_local, score, max_score, L1-1, L1-2, L1-3, L2-1, L2-2, L2-3, L3-1, L3-2, L3-3, L4-1, L4-2, L4-3, f1, f2, f3, f4`
  - `week` 形如 `2026-W47`，与页面显示**同一形式**（不拆成 `iso_year` + `iso_week` 两列：两个数字列要用户自己拼，而 `2026-W47` 的字典序与时间序一致，Excel 排序直接可用）
- 未作答的题列留空；未提交的周**不导出**（导出的是记录，不是日历）
- **CSV 公式注入防护**：任何以 `= + - @ \t \r` 开头的单元格，前置一个单引号 `'`（`f1`–`f4` 是用户自由文本，Excel 会把 `=1+1` 当公式执行）
- 幂等：幂等

#### G. 健康检查

**G1 `GET /api/v1/health`** → `{ code:0, data:{ ok:true, db:"ok", version:"1.0.0" } }`

- 无认证、无敏感信息。`db` 由 `SELECT 1` 探活；失败返回 503

### 4.4 幂等性汇总（写接口必须逐条声明）

| 接口 | 幂等 | 依据 / 键 |
|---|---|---|
| A2 提交 | **幂等（覆盖语义）** | 同一周唯一行 + `answers` 主键覆盖。重复提交不产生第二条（AC-07） |
| B1 登录 | **不可重试** | 每次失败累加 `auth_fail_count` |
| B2 登出 | 幂等 | 重复登出只是再 `+1` session_version |
| B4 改密 | **不可重试** | 同上 |
| C2 改设置 | 幂等 | 同值 PATCH 结果一致 |
| D2 改题 | 幂等 | 同值 PATCH 结果一致 |
| E1 测试信 | **不可重试** | 会真发信，前端点击后禁用 |
| E3 手工发信 | **不可重试** | 同上；`force` 是显式的"重发"意图 |
| A1 打开链接 | 幂等 | 事件 6 小时去重 |

### 4.5 超时预算表（逐层递减）

| 层 | 预算 | 依据 |
|---|---|---|
| 浏览器 fetch | 15 000 ms | `AbortSignal.timeout(15000)`；超时页面报"提交失败，内容已保留"（AC-18） |
| Express 请求处理 | 20 000 ms | 单条 SQL 都在 1 ms 级，正常永远到不了 |
| SMTP 连接 | 10 000 ms | 163 建连 |
| SMTP 整次发送 | 25 000 ms | `connectionTimeout:10000, greetingTimeout:10000, socketTimeout:25000` |
| 调度 tick | 30 000 ms | tick 间隔 20 秒 + 在途标记，慢发送不会重入（§6.2） |
| 备份 | 120 000 ms | 库 < 5 MB，实际 < 100 ms |

外层必须大于内层。SMTP 25s < tick 30s < 进程无整体超时。

---

## 5. 领域逻辑（算法钉死，避免各写一套）

### 5.1 计分

```
score      = Σ answers.value                      // 只统计本次提交的题（= 当时启用集）
max_score  = answers.length                       // 停用 1 题则 11
law_score  = Σ answers.value WHERE law = 'Lx'     // 0–3
```

- 提交时把 `score`/`max_score` 快照进 `weeks`。**读趋势时不再重算**（避免题库变更污染历史）
- 不换算百分制、不打等级、不与上周做差（PRD §5 明确不做）

### 5.2 周与日期数学（`server/domain/iso-week.js`，纯函数，零依赖）

已在 Node 22.22.2 实测（输出见 §13.3）：

```js
// 输入配置时区下的本地年/月/日，输出 { iso_year, iso_week, week_start }
export function isoWeekOf(y, mo, d) {
  const t = new Date(Date.UTC(y, mo - 1, d))
  const day = t.getUTCDay() || 7              // 周一=1 … 周日=7
  t.setUTCDate(t.getUTCDate() + 4 - day)      // 挪到该周周四，周四定年
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  const iso_week = Math.ceil(((t - yearStart) / 86400000 + 1) / 7)
  const monday = new Date(Date.UTC(y, mo - 1, d))
  monday.setUTCDate(monday.getUTCDate() - (day - 1))
  const p = (n) => String(n).padStart(2, '0')
  return {
    iso_year: t.getUTCFullYear(),
    iso_week,
    week_start: `${monday.getUTCFullYear()}-${p(monday.getUTCMonth() + 1)}-${p(monday.getUTCDate())}`,
  }
}
```

**坑（必须遵守）**：`Date.UTC` + `getUTC*` 全程只在"日历算术"里用，绝不用于"现在几点"。`new Date().getDay()` 依赖进程时区，**禁止出现在本文件里**。

2026 年是 53 周年（2026-12-28 起为 W53）。`iso_week` 上限 53 已写进 CHECK。

### 5.3 提交时的题库一致性

页面拿到的题目集来自 A1；提交时服务端按"当前 `enabled=1`"重新取一次：

- 集合相等 → 正常提交
- 不等（用户在两个标签页之间、或后台刚停用一题）→ **409 / 1007**，`data.expected` 返回新集合，页面弹一句"题库已更新，已为你刷新"并重渲染，**不丢已填内容**（按 `question_id` 保留）

这是"题库可变"与"分数可追溯"之间的唯一冲突点，用 409 显式暴露，不做静默兜底。

---

## 6. 调度与幂等（本系统最容易出错的部分）

### 6.1 结论：`setInterval` 20 秒，不用 node-cron

| | `setInterval` 20s（选它） | node-cron / cron 表达式 |
|---|---|---|
| 改设置即时生效 | 每次 tick 重读 settings，天然生效 | 要注销旧任务再注册新任务，且 cron 表达式从 `HH:mm` 反推容易出错 |
| 时区 | 自己用 `Intl` 算（§6.3），不依赖进程 TZ | 依赖库的 timezone 实现，多一层不确定 |
| 依赖 | 0 | +1 个包（含 moment-timezone 一类的历史包袱） |
| 精度 | 最差晚 20 秒，满足 AC-01「60 秒内」 | 秒级 |
| 失效模式 | 进程活着就一定跑 | 任务注册失败会静默不跑 |

**"每 20 秒"不是"每 20 秒发一封"**——发不发由 §6.2 的占位决定。tick 只是"现在是否该发"的判定时机。

### 6.2 tick 的完整流程（`server/scheduler/tick.js`）

```js
let running = false
const inFlight = new Set()        // 第一重：进程内互斥

export async function tick() {
  if (running) return             // 上一轮还没跑完，直接跳过
  running = true
  try {
    const st = readSettings()             // 每次都重读，即时生效的来源
    const now = clock.localNow(st.timezone) // 见 §6.3
    const cur = isoWeekOf(now.y, now.mo, now.d)
    const week = ensureWeekRow(cur)        // INSERT OR IGNORE，幂等

    await maybeSendWeekly(st, now, week)
    await maybeSendReminder(st, now, week)
    await maybeBackup(st, now)
  } catch (e) {
    log.error('tick.failed', { err: e.message })   // tick 永不抛给 process
  } finally {
    running = false
  }
}

setInterval(tick, 20_000)
tick()                                  // 启动即跑一次（覆盖"重启后可能已过点"的情况）
export const wake = () => { void tick() } // 设置保存后立刻判定
```

### 6.3 按配置时区算当地时间，不依赖进程 TZ（已实测）

```js
// server/domain/clock.js
const cache = new Map()
function fmtFor(tz) {
  let f = cache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz, hourCycle: 'h23',
      year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
    cache.set(tz, f)                  // 构造一个 Intl 对象约 0.1ms，缓存避免每 tick 重建
  }
  return f
}

export function localNow(tz, ms = Date.now()) {
  const p = Object.fromEntries(fmtFor(tz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const y = +p.year, mo = +p.month, d = +p.day
  return {
    y, mo, d, h: +p.hour, mi: +p.minute, s: +p.second,
    dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() || 7,  // 1=周一 … 7=周日
    minutes: +p.hour * 60 + +p.minute,
  }
}
```

**实测证据**（本机 `process.env.TZ` 未设置，系统本地 21:57）：`localNow('Asia/Shanghai')` 返回 `2026-11-24 04:57`，与 `new Date().getHours()` = 21 完全不同 → 证明计算只依赖配置值。

**禁止**：`new Date().getHours()`、`toLocaleString()` 后字符串切片、`process.env.TZ = tz`（后者会污染进程内所有日期行为，且并发下不可靠）。

**夏令时坑**：`Asia/Shanghai` 无 DST，本项目默认安全。若用户改成有 DST 的时区，某天可能出现 02:30 不存在/出现两次 → 表现为"当天不发"。兜底是 §6.6 的 catch-up 窗口（24 小时内补一次），这让 DST 的后果从"丢一周"降为"晚几小时"。

### 6.4 主信判定（`maybeSendWeekly`）

```
触发条件（全部满足）：
  1. st.recipients 非空 且 SMTP 五项齐全
  2. now.dow === st.send_weekday
  3. now.minutes >= st.send_time 换算的分钟数
  4. now 距本周计划时刻 <= CATCHUP_MS (24h)      ← 补发窗口
  5. week.sent_at IS NULL
  6. week.mail_attempts < 5
  7. !inFlight.has(`${iso_year}-${iso_week}-weekly`)
```

占位（第二重，数据库级）：

```sql
UPDATE weeks
   SET send_claimed_at = ?, mail_attempts = mail_attempts + 1, updated_at = ?
 WHERE iso_year = ? AND iso_week = ?
   AND sent_at IS NULL
   AND send_claimed_at IS NULL
```

`changes === 1` 才继续；否则 `return`（别人在发，或已经发过）。

发信成功 → `UPDATE weeks SET sent_at=?, send_claimed_at=NULL, token_expires_at=?` + `INSERT mail_log(ok=1)` + `INSERT events(mail_sent)`。
发信失败 → `UPDATE weeks SET send_claimed_at=NULL`（把坑还回去，下一 tick 重试）+ `mail_log(ok=0, smtp_code, smtp_response)` + `events(mail_failed)`。

**第三重**：`weeks` 上 `UNIQUE(iso_year, iso_week)`——同一周物理上只有一行，"同一周发两封主信"需要两次 `sent_at IS NULL` 都为真，而第二次已经是非空。三重叠加后，重复发信只可能来自"人为点 E3 且带 force"。

### 6.5 补发提醒（`maybeSendReminder`）

```
条件（全部满足）：
  1. st.reminder_enabled === 1
  2. now.dow === st.reminder_weekday 且 now.minutes >= 提醒时刻
  3. now 距计划时刻 <= 6h（提醒窗口比主信短：过期提醒没意义）
  4. week.sent_at IS NOT NULL     ← 主信真的发出去了才谈补发
  5. week.submitted_at IS NULL    ← 已提交不发（AC-02）
  6. week.reminder_sent_at IS NULL 且 reminder_claimed_at IS NULL
```

占位 SQL 与主信同构（`WHERE reminder_sent_at IS NULL AND reminder_claimed_at IS NULL`）。
**提醒复用同一个 token**：不重新生成，避免"两封邮件两个链接"造成用户困惑；`token_expires_at` 不延长。

### 6.6 重启后是否补发漏掉的周

**策略：补发窗口 24 小时，且只补"当前这一周"。历史周永不补。**

| 情形 | 行为 | 理由 |
|---|---|---|
| 周一 08:00 VPS 正好在重启，08:00:40 才起来 | 补发（在 24h 窗口内） | G1 要求"漏发 0 次"，一次重启不该让用户丢一周 |
| 周一 09:00 手动改发信时间为 08:00 | 补发 | 用户刚配好，期待立刻收到 |
| 停机 3 天后恢复（本周还没到发信日） | 本周按正常时刻发；**上 3 周不补** | 补 3 封过期邮件的价值为负：用户看到"第 45 周"已无法再填，只会以为系统坏了 |
| 停机到周三才恢复（本周已过窗口） | 记 `events(mail_skipped)`，**不补** | 周三已进入提醒窗口，主信+提醒连发两封是骚扰。后台状态条可见 |
| 上周 `sent_at` 为空但本周已到 | 只处理本周 | 同上 |

`events(mail_skipped)` 的 `detail` 写原因（`"outside_catchup_window"` / `"smtp_not_configured"` / `"no_recipients"`），让后台能回答"上周为什么没发"。

### 6.7 崩溃点恢复（发到一半进程死了）

启动时执行一次 `recoverOrphans()`：

```sql
UPDATE weeks SET send_claimed_at = NULL
 WHERE sent_at IS NULL AND send_claimed_at IS NOT NULL AND send_claimed_at < ?
-- ? = now - 120000（2 分钟前），只回收"明显死了"的占位
```

判定 `send_claimed_at` 过期才回收，避免把另一个还活着的发送误判为孤儿。**已知残余风险**：占位后、SMTP 返回前进程被杀，本周会在下一 tick 重发一次 → 用户可能收到两封相同邮件。这个洞不堵（堵它需要引入 outbox + 消息 id 去重，对单用户系统是过度设计），但在后台状态条与 `mail_log` 里可见，可人工判断。

### 6.8 每日备份

tick 内判定 `localNow.h === 3 && localNow.mi < 1 && backup_last_date !== today` → `db.backup()` → 记录 `backup_last_at` + `events(backup_done|backup_failed)`。保留策略见 §9.3。

---

## 7. 安全

### 7.1 后台密码哈希

- 算法：**scrypt**（`node:crypto` 内置，无需原生依赖；不用 bcrypt 是因为它要 node-gyp 编译，与 §2 的"无编译工具链"目标冲突）
- 参数：`N=32768 (1<<15), r=8, p=1, keylen=32, salt=16 字节随机`
- **必须显式传 `maxmem`**：实测 `N=32768` 用默认 `maxmem`(32MB) 会抛 `ERR_CRYPTO_INVALID_SCRYPT_PARAMS`，传 `maxmem: 64*1024*1024` 才通过，单次约 130 ms（登录场景完全可接受）
- 存储格式：`scrypt$32768$8$1$<salt_b64>$<hash_b64>`（自描述，将来调参可平滑升级：登录时按存储串里的参数校验，成功后用新参数重算）
- 校验：`crypto.timingSafeEqual`，先比长度
- **禁止**：明文、MD5、SHA1、SHA256 裸哈希、日志里出现密码

### 7.2 会话

| 项 | 值 |
|---|---|
| Cookie 名 | `wr_session` |
| 值格式 | `v1.<b64url(JSON{sid,sv,exp})>.<b64url(HMAC-SHA256(payload))>` |
| 签名密钥 | 环境变量 `SESSION_SECRET`（≥32 字节）。缺失时首次启动生成 32 随机字节写入 `data/keys/session.key`（`chmod 0600`），并打一行 notice。**文件存在但读不出/长度不足 → 启动即失败**（配置错误大声失败） |
| 属性 | `HttpOnly; SameSite=Strict; Path=/; Max-Age=604800`；`Secure` 由 `COOKIE_SECURE`（`auto` 时看 `req.secure` 或 `x-forwarded-proto`） |
| 有效期 | 7 天固定，不滑动续期（后台低频，长期挂着没必要） |
| 撤销 | 登出 / 改密 → `settings.session_version += 1`；校验时 cookie 里的 `sv` 必须等于当前值，否则 401。**这让登出真正生效，而不只是清前端** |
| 会话固定 | 登录成功时生成新 `sid`（每次登录重新签发，不复用） |
| `trust proxy` | 反代后必须 `app.set('trust proxy', 1)`，否则 `req.secure` 恒 false → Secure cookie 不下发，用户永远登不上 |

### 7.3 登录限流

- 规则：连续错 5 次 → 锁 15 分钟。第 6 次即使密码正确也返回 1004
- 存储：**落库**（`settings.auth_fail_count` / `auth_lock_until`），不是只放内存
- 为什么落库：放内存时，任何人只要能让进程重启（或 VPS 抖动）就重置计数，限流形同虚设。落库成本是一次 settings 写入，发生在"失败的登录"这种低频路径上
- 成功登录 / 锁定到期 → 计数归零
- 不做 IP 维度限流：单用户场景，用户可能从多个网络登；IP 维度只会把自己锁在门外。文档写明这条取舍

### 7.4 填写链接 token

| 项 | 值 |
|---|---|
| 生成 | `crypto.randomBytes(32).toString('base64url')` → 43 字符（256 bit 熵） |
| 存储 | 只存 `sha256(token)` 十六进制（64 字符）。库被读走也拼不出链接 |
| 校验 | 每次请求服务端 `sha256(入参)` 查 `weeks.token_hash`；命中后再判 `token_expires_at > now` |
| 有效期 | `token_expires_at`，默认 `sent_at + 7 天`；改 `link_ttl_days` 只影响之后新发的（PRD #13） |
| 重发 | 主信与提醒共用同一 token；`E3 force` 重发时**重新生成**（新链接，旧链接随之失效，符合"换邮箱后作废旧链接"的直觉） |
| 泄露面 | token 进 URL。所以：`Referrer-Policy: no-referrer`、`X-Robots-Tag: noindex`、响应 `no-store`、日志里只打 token 前 4 位 |

### 7.5 注入与 XSS

| 面 | 做法 |
|---|---|
| SQL | 全部 `db.prepare(...).run/get/all(...)` 参数化。**唯一允许拼接的字符串是静态 SQL 里的列名常量**（如 `SELECT L1-1 …` 这类导出列，写死在代码里，不含用户输入） |
| 填空文本（f1–f4、题干） | **存原文**（不转义、不裁剪内容、只 trim 首尾空白）。渲染时转义 |
| 渲染 | 前端一律 `textContent` / `document.createTextNode`。**禁止 `innerHTML` 接用户数据**。图表 SVG 里只有数字与固定文本 |
| 服务端模板 | 只有 `web/*.html` 静态壳，不含用户数据，无需转义层 |
| CSV | 公式注入防护（§4.3 F3）：`= + - @ \t \r` 开头的单元格前置 `'` |
| 邮件正文 | nodemailer 的 `text` 与 `html` 分开构造；`html` 里的摘要文本做 HTML 转义（用户上周可能写了 `<script>`，而邮件客户端比浏览器更宽松） |
| 长度上限 | 填空 300 字符（DB CHECK + 接口校验双层），题干 200 字符 |

### 7.6 CSRF：结论是"不加 token 足够"，但有三个前置条件

**结论：不引入 CSRF token。** 理由与条件：

1. `SameSite=Strict`：跨站发起的所有请求（含顶级导航、表单提交）都不带 `wr_session`。这是主要防线
2. 所有写接口**强制 `Content-Type: application/json`**（否则 415）。HTML 表单只能发 `application/x-www-form-urlencoded` / `multipart/form-data` / `text/plain`，无法伪造 JSON 请求。这堵住了"表单 + Strict 被绕过"的经典组合
3. 所有后台写接口额外校验 `Origin`（缺失则看 `Referer`）必须同源，否则 1010/403

**这三个条件任何一个被放宽，就必须补 CSRF token。** 写进代码注释，防止后来者"顺手支持一下表单提交"把防线拆了。

不上 token 的收益：免去 token 签发/校验/前端注入三处代码，且后台只有单用户低频操作。

### 7.7 其他响应头（`server/http/headers.js`，全站统一）

```
Content-Security-Policy: default-src 'self'; script-src 'self'; style-src 'self';
  img-src 'self' data:; connect-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'
X-Content-Type-Options: nosniff
Referrer-Policy: no-referrer
X-Frame-Options: DENY
Strict-Transport-Security: max-age=31536000   （仅 HTTPS 时下发）
X-Robots-Tag: noindex, nofollow
```

`script-src 'self'` + `style-src 'self'` 意味着**不允许内联脚本/样式**——这正是 §2.3 第 2 条门禁存在的原因。`form-action 'none'` 顺带把 CSRF 的表单路径彻底关死。

**CSP 里故意不出现 `font-src`**：本项目零 web font（§10.1），不声明 `font-src` 就等于退回 `default-src 'self'`，任何外部字体都加载不了。这是有意的，不是漏写——将来谁想引 web font，会立刻被 CSP 拦下并回来读这一行。同理 `img-src` 只放 `'self' data:`（图标是内联 SVG，不是 img）。

SVG 颜色的边界：**表现属性里写 `var(--x)` 不生效**（CSP 也不管这个，是浏览器规则），必须 class + CSS。但 `stroke-width`/`r`/`d`/`points` 这类几何表现属性 CSP 不拦，可以直接写在 SVG 上（§8.4 第 11 条）。

### 7.8 日志脱敏

禁止记录：`smtp_pass`、`admin_password_hash`、完整 token、完整 Cookie、请求体全量。
`redact(event, obj)` 白名单：只允许显式列出的字段进日志。邮箱按 `a***@example.com` 脱敏。
PRD 明确不采集 IP 与 UA，所以 SQLite 里没有这两列，日志里也不写。

---

## 8. 目录结构与分层

### 8.1 完整目录树

```
weekly-review/
├── package.json                 # 精确版本依赖 + 5 个 script
├── .nvmrc                       # 22
├── .env.example                 # 全部环境变量 + 注释（不含真实值）
├── .gitignore                   # data/ .env
├── README.md                    # 部署 6 步 + 备份恢复 + 163 授权码怎么生成
├── server/
│   ├── index.js                 # 唯一入口：读 env → 开库 → 迁移 → 起调度 → listen（只装配）
│   ├── app.js                   # express 装配：中间件顺序定死（见 §8.3）
│   ├── config.js                # 读 env，缺 BASE_URL 且未开 BASE_URL_AUTO 即抛，导出冻结对象
│   ├── log.js                   # log.info/warn/error → JSON lines stdout
│   ├── db/
│   │   ├── open.js              # new Database(path) + 4 条 pragma + 备份目录确保存在
│   │   ├── migrate.js           # PRAGMA user_version 迁移，未知版本拒启
│   │   ├── schema.sql           # §3.2 全部 DDL
│   │   └── seed-questions.sql   # 12 题 + settings 默认值
│   ├── domain/                  # 纯函数，零 IO，零 import 自 store/http
│   │   ├── iso-week.js          # isoWeekOf / weekRangeLabel
│   │   ├── clock.js             # localNow / minutesOf / nextOccurrence
│   │   ├── scoring.js           # scoreOf / lawSubtotals
│   │   └── trends.js            # buildTrends(range, rows, answers)
│   ├── store/                   # 唯一允许写 SQL 的层
│   │   ├── settings.js          # get/getAll/setMany（含类型转换与默认值）
│   │   ├── questions.js         # list/updateText/updateEnabled/enabledSet
│   │   ├── weeks.js             # ensureWeekRow/claimWeekly/claimReminder/submit/findByToken
│   │   ├── answers.js           # insertMany/deleteByWeek/listByWeek
│   │   ├── reflections.js       # upsert/get
│   │   ├── events.js            # add/list
│   │   ├── mail-log.js          # add/recent/lastResult
│   │   └── backup.js            # runBackup/prune/list
│   ├── mail/
│   │   ├── transport.js         # 由 settings 构造 nodemailer transport（超时参数在此）
│   │   ├── templates.js         # buildWeekly/buildReminder/buildTest/buildDigest（纯函数）
│   │   └── send.js              # send(msg) → {ok, smtp_code, smtp_response}
│   ├── scheduler/
│   │   ├── tick.js              # §6.2 的 tick + wake + setInterval
│   │   ├── dispatch.js          # maybeSendWeekly / maybeSendReminder
│   │   ├── backup-job.js        # 每日 03:00 判定
│   │   └── recover.js           # 启动时回收孤儿占位
│   └── http/
│       ├── headers.js           # §7.7 全站安全头
│       ├── errors.js            # AppError + 错误码表 + 统一错误中间件
│       ├── validate.js          # str/int/bool/enum/email/timeOfDay/tz
│       ├── auth.js              # signSession/readSession/requireSession/sessionVersion
│       ├── csrf.js              # Origin/Referer 同源校验（只挂在写接口）
│       ├── ratelimit.js         # 登录失败计数与锁定（读写 settings）
│       ├── static.js            # 静态文件 + no-store + 正确 MIME
│       └── routes/
│           ├── fill.js          # A1 A2
│           ├── admin-auth.js    # B1 B2 B3 B4
│           ├── admin-settings.js# C1 C2
│           ├── admin-questions.js # D1 D2
│           ├── admin-mail.js    # E1 E2 E3 E4
│           ├── trends.js        # F1
│           ├── weeks.js         # F2
│           ├── export.js        # F3
│           └── health.js        # G1
├── web/
│   ├── fill.html                # /f/:token 的静态壳（无内联脚本/样式）
│   ├── trends.html              # / （根路径直接是趋势页）
│   ├── admin.html               # /admin
│   └── assets/
│       ├── base.css             # 全部样式（纯白极简，系统字体栈）
│       ├── dom.js               # el/text/on/clear/show（20 行原语）
│       ├── api.js               # get/post/patch + 错误码 → 中文提示 + 15s 超时
│       ├── format.js            # 日期区间/百分比/掩码显示
│       ├── charts.js            # lineChart(带缺口)/barChart/lawBars（纯 SVG 字符串）
│       └── pages/
│           ├── fill.js          # 页面 1
│           ├── trends.js        # 页面 2
│           └── admin.js         # 页面 3
├── data/                        # 运行期生成，.gitignore，systemd 唯一可写目录
│   ├── app.db  app.db-wal  app.db-shm
│   ├── backup/
│   └── keys/session.key
├── scripts/
│   ├── build.mjs                # §2.3 五道自检
│   ├── smoke.mjs                # §13 端到端验证
│   └── backup.mjs               # 手工备份（npm run backup）
├── test/                        # node --test
│   ├── iso-week.test.js
│   ├── clock.test.js
│   ├── scoring.test.js
│   ├── trends.test.js
│   └── submit.test.js
└── deploy/
    └── weekly-review.service    # systemd unit（§9.2）
```

### 8.2 分层方向（硬规则，违反即打回）

```
server:  routes → mail / scheduler / store → db
         domain 可被任何层 import，但 domain 不许 import 任何层
         store 是唯一允许出现 SQL 字符串的目录
         routes 不许出现 SQL、不许出现 nodemailer

web:     pages → assets/api → assets/dom|format|charts
         api.js 不许 import pages
         charts.js / format.js / dom.js 互相独立，不许互相 import
```

| 禁止 | 为什么 |
|---|---|
| `routes/*` 里写 `db.prepare(...)` | 同一张表两处 SQL，改一次漏一次 |
| `domain/*` import `store` 或 `express` | 纯函数才能被 `node --test` 直接测，不需要起库 |
| `server/*` import `web/*` | 前端产物是静态文件，服务端不该知道它的内部结构 |
| 单文件 > 300 行 | 超过就说明一个文件干了不止一件事 |
| 任何 `utils.js` / `helpers.js` / `common.js` | 垃圾桶文件。要放什么就按职责起名（`format.js` 管格式化，`validate.js` 管边界校验） |

**文件粒度示例**（按此标准判断"是不是太粗"）：
- `store/settings.js` 只管 settings 表的读写与类型转换；不要顺手把备份逻辑放进去
- `mail/send.js` 只管"发一封已经拼好的信"，不管什么时候发（那是 `dispatch.js`）、不管怎么拼（那是 `templates.js`）
- `scheduler/tick.js` 只管"每 20 秒叫一次"，不判断发不发信

### 8.3 `app.js` 中间件顺序（顺序错了就是漏洞）

```js
app.disable('x-powered-by')
app.set('trust proxy', 1)
app.use(headers)                       // 安全头
app.use(logRequest)                    // 只记 方法/路径/状态/耗时
app.use('/api', (req,res,next)=>{ res.set('Cache-Control','no-store'); next() })
app.use(express.json({ limit: '64kb' }))
app.use('/api', rejectNonJsonWrites)   // 写接口非 JSON → 415
app.use('/api/v1/admin', csrfGuard)    // 写方法才校验 Origin
// 路由挂载顺序：具体先，通配后
app.use('/api/v1', healthRoutes)
app.use('/api/v1/fill', fillRoutes)
app.use('/api/v1/admin', adminAuthRoutes)   // login 必须先于 requireSession
app.use('/api/v1/admin', requireSession, adminSettingsRoutes, adminQuestionsRoutes,
        adminMailRoutes, exportRoutes)
app.use('/api/v1', trendsRoutes, weeksRoutes)
app.use(staticFiles)                   // web/
app.get('/f/:token', sendFillHtml)
app.get('/admin', sendAdminHtml)
app.get('/', sendTrendsHtml)
app.use(notFound)                      // 404 信封
app.use(errorHandler)                  // 最后：AppError → 信封；未知 → 1014
```

### 8.4 前端实现硬约束（与 DESIGN.md 对齐，写进代码前逐条过）

以下 15 条来自设计契约，属于**会被实现者顺手改坏的**一类，因此升格为架构约束。每条都给"违反后会怎样"。

| # | 约束 | 为什么不可协商 |
|---|---|---|
| 1 | 焦点环唯一写法：`outline: 2px solid var(--focus); outline-offset: 2px`。**禁止 `box-shadow` 环** | 填写页的 12 行题目在 `overflow:hidden` 容器里，box-shadow 环会被父级裁掉 → 键盘用户看不到焦点位置。这是可访问性 P0，且只在键盘操作下暴露，鼠标测试测不出来 |
| 2 | 趋势折线按**连续周分段**：遍历 `weekly[]`，遇到 `null` 就断段，每段生成一条 `<path>`。**禁止虚线补连续、禁止把 `null` 补成 0、禁止插值平滑** | 补 0 会让"漏填一周"在图上变成悬崖跌到谷底，用户读成全面退步（PRD §6 明确"未提交不补 0 分"）。虚线连接等于假装有数据。这三样都是把"没有数据"伪装成"数据为 0" |
| 3 | 满分变化标注：`max_score_changes[].week_start` 定位到**那一周的点**，文案用 **"第 N 周起满分 11"**，不用"本月起" | 停用题可能发生在月中，写"本月起"会让该月前两周的分数对不上满分的说法。周粒度是唯一不会说谎的粒度。一周最多一条变更（见 §4.3 F1 的不变量），不会同点挂两标签 |
| 4 | 全站只有 `--bg: #ffffff` 一种底色，无第二底色；分区只用 `1px solid var(--line)` + 72/112 留白 | D5 纯白极简。第二种底色（灰卡片、条纹斑马线）一出现，页面就开始有"层级感"了，与基调冲突 |
| 5 | 圆角上限 8px（仅浮层用 `--r-lg`），按钮/输入 2px（`--r-sm`） | 与 DESIGN.md token 一致；圆角是"模板味"最明显的来源 |
| 6 | 判断题的「是/否」是 **4 个 `radiogroup`**（每组内部方向键切换，tab 只进一次），**不是 switch** | 用 switch 会让屏幕阅读器读成"开关"，且 12 个 switch 逐个 tab 要按 24 次。后台"逐题启用"才是真二值，那里才用 switch |
| 7 | 「还差 N 题」用 `aria-live="polite"` 常驻文本，**不用 toast** | 这个提示需要持续可见（用户要知道还差几题才能提交），toast 8 秒就没了。aria-live 让屏幕阅读器在计数变化时播报 |
| 8 | 提交失败是**两件事**，文案故意不同：① **Toast**「提交失败，内容已保留」，停留 8 秒可手动关；② **常驻一行 13px `--danger` 字**「上次提交失败，内容还在」，行首配 `error-warning` 16px（**不是 `dot`**，见 §2.4 符号分工），直到下次提交成功才消失。且**不清空任何已填内容** | AC-18 点名要 Toast。两者是 events 与 state 的区别：Toast 通知"刚才那次失败了"，常驻行告诉"你现在看到的数据可能没保存"。**文案不同是刻意的**——同一句弹两遍，用户会以为系统出了两个错。实现时不许为了"统一提示方式"把其中任一删掉 |
| 9 | `body` 必须写 `font-variant-numeric: tabular-nums` | 系统字体的比例数字会让 `9 / 12` 与 `10 / 12` 宽度不同，12 周柱下的「提交 3 次」会左右摇晃。这不是可选样式，是表格能不能读的前提。**缺它不报错、不崩、截图也看不出**，只是数字列慢慢歪——最难在验收时抓到的一类缺陷，所以进机械门禁 |
| 10 | **禁止任何按字数计算的固定宽度**（如给标题留 8 个字宽）。只能用 `max-width` + 自动换行 | Windows 雅黑与 Mac PingFang 的标点宽度不同，按字数算的宽度在其中一端必然错位。系统字体栈（不下载字体）的代价就在这里 |
| 11 | SVG 的颜色**不写在表现属性里**：`fill="var(--accent)"` 不生效，必须给 class 由 CSS 出颜色（`.chart-line { stroke: var(--accent) }`）。表现属性 `stroke-width`/`r`/`d`/`points` CSP 不拦，可直接写 | 表现属性不解析 CSS 自定义属性，写进属性等于颜色静默丢失（渲染成黑色或不渲染），且只在 token 改名时暴露 |
| 12 | 数据点用 `<circle>`，**不用图标** | 图标自带 stroke 与内边距，当数据点会偏 0.5px，和折线对不齐 |
| 13 | y 轴上限**只能**取 `data.scale_max`（§4.3 F1）。刻度固定 `0 / 6 / scale_max`。满分降到 11 的周用**空心点 + 图注一行「第 N 周起满分 11」**表达。**禁止**用 `weekly[].max_score` 当上限，**禁止**在前端对 `weekly` 做 `Math.max(...)`。唯一允许的写法是 `Number(data.scale_max) || 12`（单一路径；非数字/0/缺失时退回 12，只读这一个标量，**不碰 `weekly`**） | 轴是尺子，尺子不能因为量的东西变了就伸缩。用 `weekly[].max_score` 当上限，区间里含满分 11 的周就会让 12 分的点落到轴外；按区间算则切「近 12 周 / 本年 / 全部」时同一条线整体跳高跳低，用户会以为数据变了。**为什么前端不许自己算**：`scale_max = COUNT(*) FROM questions`（含已停用），题库扩到 15 题时它自然变 15，不需要任何前端公式；一旦前端也留一份 `Math.max(...)`，同一个数字就有两个权威来源，而那个公式恰好在"含满分 11 的周"上算错 |
| 14 | 空态不占位：题目区初始高度 **0**，不画骨架屏、不画占位条、不出 spinner，白底留白即空态；超 300ms 才出一行 `正在取题…`（`aria-live="polite"`）。**禁止用 `min-height` 给题目区占位** | `min-height` 在停用题目后会留一块空白，比位移难看。CLS 不是风险：题目区插入点在提交区之上，而提交区初始就在首屏外 |
| 15 | 授权码掩码框用 `readonly`，**不用 `disabled`**，且必须可聚焦，配 `aria-describedby` 说明「已保存，留空表示不修改」 | `disabled` 的输入框不可聚焦，读屏用户听不到"这个框是什么、能不能改"，会以为密码丢了 |
| 16 | `design-tokens.json` 是 token 源，`web/assets/base.css` 顶部 `:root` 手写成 CSS 自定义属性（`--bg` / `--ink` / `--line` / `--focus` / `--r-sm` / `--r-lg` 等）。**不引入构建期 token 转换工具** | 无构建工具（§2.1）。token 变了改两处（json + css），比为一个 3 页项目引入 style-dictionary 便宜 |

**补充一条失败态的语义底线**（与第 6 条同一原则）：任何状态差异都要有**第二信号**——形状（实心/空心）、图标、或文字，不能只有颜色。色觉障碍用户看不出"红字 ≠ 黑字"。

**token 与 CSS 的漂移防护（`scripts/build.mjs` 必检三项）**：

| 检查 | 不过时的后果 |
|---|---|
| `base.css` 必须存在 `--focus` 定义 | 缺了就退回浏览器默认焦点环，第 1 条整个作废，且只在键盘下暴露 |
| `base.css` 必须存在 `--line` 定义 | 缺了分区线消失，页面变一坨白 |
| `base.css` 必须出现 `tabular-nums` | 缺了数字列会慢慢歪，不报错、不崩、截图看不出 |

三条都必须**失败即停**，不是警告。另有一条软检查：`:root` 之外的规则体里出现硬编码 hex → 只警告不失败（个别一次性色值可以接受）。


### 8.5 字面色值的唯一合法形态（`web/` 与 `server/` 规则不同）

这条是因为 `server/mail/templates.js` 里出现 `#666` 被报成门禁失败而补的。结论：**不是所有字面 hex 都算违规，判据是"是否集中声明 + 是否标了出处"。**

| 位置 | 允许的写法 | 由谁保证 |
|---|---|---|
| `web/**`（CSS / JS） | 一律用 `:root` 变量，禁止规则体内写字面 hex | `scripts/build.mjs`（界面门禁）静态扫描 |
| `server/**`（如邮件 HTML） | **必须**集中在一个具名常量表里、每项标注对应的 DESIGN.md token 名；表外禁止出现任何字面 hex | **单元测试**，不是静态 grep |

为什么两边规则不同：

1. **邮件客户端不解析 CSS 变量**，HTML 里只能写字面 hex。这是平台事实，不是懒。
2. **界面门禁的适用范围就是 `web/**`**。`review_static.py` 里写的是 `WEB = ROOT / "web"`，它根本扫不到 `server/`。把 `server/` 也纳入 grep 会得到一个"永远有 2 行命中"的假失败，而假失败会训练人忽略门禁。
3. **单测能表达"只许这两个值"，grep 只能表达"不许出现 #"**。后者的正解是"把 `#` 藏起来"（拼串、`\x23`），那是作弊，而且会让下一个想改颜色的人再也搜不到。所以 `server/` 这层交给 `test/mail-templates.test.js`：断言渲染出的 HTML 里所有 `#xxxxxx` ∈ token 集合，并显式断言不含被替换掉的旧值。

**禁止**：为通过门禁而把色值写成 `'#' + '666666'`、`\x23`、base64 或任何等价手法。发现即视为违规，且比原来的字面 hex 更糟——字面 hex 至少可被搜到与比对。


---

## 9. 部署与运维

### 9.1 环境变量（`.env.example`）

```bash
PORT=1366
DATA_DIR=./data
BASE_URL=                               # 邮件链接靠它拼；Docker 可留空并设 BASE_URL_AUTO=1
BASE_URL_AUTO=0                         # 1 = 允许留空，首次登录后台时自动记录访问地址
NODE_ENV=production
LOG_LEVEL=info                          # debug|info|warn|error（需重启）
COOKIE_SECURE=auto                      # auto|true|false（本地 http 调试用 false）
SESSION_SECRET=                         # 留空则自动生成到 data/keys/session.key
```

`config.js` 的校验规则（缺一即抛出，错误信息点名）：

```
BASE_URL 非空但不是 http(s):// 开头，或为空且 BASE_URL_AUTO!=1 → throw new Error('BASE_URL 必须配置…')
PORT 非 1-65535 整数 → throw
DATA_DIR 不存在 → mkdir -p；创建失败 → throw
```

### 9.2 systemd unit（`deploy/weekly-review.service`）

```ini
[Unit]
Description=Weekly Review
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=weekly
Group=weekly
WorkingDirectory=/opt/weekly-review
EnvironmentFile=/opt/weekly-review/.env
Environment=NODE_ENV=production
ExecStart=/usr/local/bin/node server/index.js
Restart=always
RestartSec=3
StandardOutput=journal
StandardError=journal
SyslogIdentifier=weekly-review
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/opt/weekly-review/data

[Install]
WantedBy=multi-user.target
```

**要点与坑**：

| 项 | 说明 |
|---|---|
| `ExecStart` 必须写 **node 的绝对路径** | 用 nvm 装的 node，systemd 读不到 shell 的 PATH，写 `node` 会 `status=203/EXEC`。用 `which node` 查 |
| `WorkingDirectory` | 决定 `DATA_DIR=./data` 的基准。写绝对路径更稳 |
| `EnvironmentFile` | 值里有空格的不用引号会截断；163 授权码无空格，安全 |
| `ReadWritePaths=/opt/weekly-review/data` | `ProtectSystem=strict` 下只有这个目录可写。放别处写不进去（`EROFS`），这是好事，能挡住"日志写进代码目录" |
| `Restart=always` | 崩溃 3 秒后自起。配合 §6.6 的 24h 补发窗口，重启不丢周 |
| 时区 | **不要**在 unit 里设 `TZ`。本系统按 `settings.timezone` 算（§6.3），设了反而误导后来者 |
| 时间同步 | VPS 必须开 `systemd-timesyncd` 或 `chrony`。时钟漂移 10 分钟 = 邮件晚 10 分钟，且 `Intl` 算得再准也没用 |

### 9.3 备份（RPO / RTO）

| 项 | 值 | 依据 |
|---|---|---|
| **RPO（最多丢多少）** | **24 小时**（可能丢 1 次未备份的提交） | 数据粒度是"周"。丢一次提交的代价 = 用户重填一次（约 90 秒，G2 已保证）。**待业务方确认** |
| **RTO（最多停多久）** | **15 分钟**（人工执行 5 条命令） | 单文件替换，无迁移 |
| 频率 | 每日 03:00（配置时区本地时间） | 夜里无人填 |
| 方式 | `db.backup(dest)`，SQLite 在线备份 API | WAL 下唯一安全的方式（§3.6） |
| 目录 | `data/backup/app-YYYYMMDD.db` | 与库同盘；见下方"异地"说明 |
| 保留 | 最近 14 个日备份 + 每月 1 个（每月 1 号的备份另存为 `app-YYYYMM01.db`），最多约 17 个文件 | 每次成功备份后按文件名排序删多余 |
| 备份范围（六类） | 数据库（本项）、配置文件 `.env`（**手工复制，不入备份目录**，含密钥）、`data/keys/session.key`、题库（在库里）、定时任务（systemd unit 在 `deploy/`）、第三方（163 授权码在 `.env`） | 缺 `.env` 就是"库恢复了但发不出信" |
| 异地 | **本期不做自动异地**。README 写一条 `rsync` 命令让用户自己加到 cron（可选） | 加自动异地要引入云存储凭据，超出单用户系统的合理复杂度 |
| 校验 | 每次备份后 `open(dest, {readonly:true})` + `SELECT COUNT(*) FROM weeks`，失败即 `events(backup_failed)` | 防止"备份成功但文件是坏的" |

**恢复步骤（README 原文，5 条命令）**：

```bash
systemctl stop weekly-review
cd /opt/weekly-review
mv data/app.db data/app.db.broken.$(date +%s)
rm -f data/app.db-wal data/app.db-shm          # 关键：残留 WAL 会与恢复的文件错配
cp data/backup/app-20261120.db data/app.db
chown weekly:weekly data/app.db
systemctl start weekly-review
curl -s localhost:1366/api/v1/health          # 期望 {"code":0,"data":{"ok":true,...}}
```

恢复后验证（README 给一句）：后台登录 → 趋势页能看到记录 → 发一封测试邮件。

### 9.4 日志与轮转

| 项 | 决定 |
|---|---|
| 落到哪 | **只写 stdout**，systemd 收进 journal。不写文件 |
| 轮转 | journald 管。`/etc/systemd/journald.conf` 加 `SystemMaxUse=200M`、`MaxRetentionSec=30day` |
| 查看 | `journalctl -u weekly-review -f`；按级别 `journalctl -u weekly-review -p err` |
| 格式 | 单行 JSON：`{"t":<epoch ms>,"lvl":"info","ev":"mail.sent","iso_year":2026,"iso_week":48,"dur_ms":412}` |
| 为什么不用文件 | 写文件就要 logrotate、就要处理 `ProtectSystem` 权限、就要担心磁盘写满。B 端单进程交给 journald 是"恰到好处" |
| 用户可见的日志 | 不发信日志在文件里看，走 `mail_log` 表 + 后台 E2。两者分工：journal 给开发者排障，`mail_log` 给用户看"上周为什么没收到" |

### 9.5 HTTPS 与反代（README 给三条命令）

```bash
# Caddy：一行拿到自动证书
sudo caddy reverse-proxy --from review.example.com --to 127.0.0.1:1366
```

必须同时满足：`COOKIE_SECURE=true`（或 `auto` + `trust proxy`）、`BASE_URL` 用 `https://`、`X-Forwarded-Proto` 透传（Caddy/nginx 默认）。
**不加 HTTPS 的后果**：Cookie 的 `Secure` 属性失效（靠 `COOKIE_SECURE=false` 降级），且 token 在 URL 里明文过网。文档要写明"生产必须 HTTPS"。邮件链接若非 https，163 部分客户端会提示不安全。

---

## 10. 质量属性（闭口，不留"开发时注意"）

### 10.1 性能预算

| 指标 | 目标 | 依据 |
|---|---|---|
| 填写页首屏传输（gz） | ≤ 60 KB | 无框架无图片无 web font：HTML 3KB + CSS 6KB + JS 18KB，gz 后约 9KB |
| 字体下载量 | **0 字节** | 只用系统字体栈（PingFang SC → Hiragino → HarmonyOS Sans SC → Microsoft YaHei → system-ui）。中文字体子集 ≥300KB，是 60KB 预算的 5 倍，任何 web font 方案都不成立。识别度改由尺度比 2.71、字重上限 500、零字距、`tabular-nums` 承担（§8.4 第 9/10 条） |
| LCP（4G 中端机） | ≤ 1.5 s | 一个 HTML + 三个小文件 |
| INP | ≤ 100 ms | 点"是/否"只改一个 class 与一个计数器 |
| API P95（本机/VPS 同机） | ≤ 80 ms | 单表查询 + 索引 |
| 趋势页 API P95（10 年数据） | ≤ 150 ms | 520 行 weeks + 6240 行 answers |
| 提交接口 P95 | ≤ 120 ms | 一个事务，13 条语句（12 answers 用一条 multi-insert） |
| 内存常驻 | ≤ 80 MB | Node 22 空进程约 40MB + better-sqlite3 |

**不做缓存**：没有 Redis、没有内存缓存层。数据量下"查询即计算"比"缓存 + 失效"简单一个数量级。这条写下来是为了防止后来者加缓存把 bug 加进来。

### 10.2 可靠性

| 项 | 决策 |
|---|---|
| 幂等 | 见 §4.4 汇总表 |
| 超时 | 见 §4.5 预算表 |
| 降级清单 | ① SMTP 挂了：不发信，后台状态条红 + `consecutive_failures` 计数，填写页与趋势页完全不受影响 ② 备份失败：`events(backup_failed)` + 状态条提示，不阻塞 tick ③ 数据库损坏：SQLite 打不开时进程退出码非 0（systemd 会 `Restart=always` 反复重启，第 3 次后 `StartLimitBurst` 触发进入 failed，运维手册指向恢复步骤） ④ 时钟不同步：无自愈，文档要求开 NTP |
| RPO/RTO | §9.3 |
| 单点 | 全部单点（单进程、单库、单邮箱）。这是 D1 单用户场景下的合理选择，不引入冗余 |

### 10.3 数据演进

| 项 | 决策 |
|---|---|
| 迁移机制 | `PRAGMA user_version`。`migrate.js` 里一个数组 `[{v:1, sql:[...]}, ...]`，按顺序在事务里执行 |
| 版本超前 | 库的 `user_version` 大于代码已知最大版本 → **拒绝启动**，错误信息写"数据库由更新版本的程序创建" |
| 变更策略 | expand → migrate → contract 三阶段。v1 内不做删列/改类型 |
| 不可逆操作 | 需要单独发布 + 迁移前强制备份（`migrate.js` 执行前自动跑一次 `db.backup()`） |
| 字段删除 | v1 不允许。真要删，先停读写一周再删 |

### 10.4 合规与隐私

| 项 | 决策 |
|---|---|
| 采集字段 | 只有：周号、12 个 0/1、4 段自填文本、提交时间。**不采集 IP、UA、地理位置、设备信息**（PRD §2 已定） |
| 字段必要性 | 12 题 + 3 填空 = 计分与趋势的全部输入；f4 可选（PRD 4.3）。答不出"不采会怎样"的字段已在 PRD 阶段删完 |
| 存储区域 | 用户自己的 VPS，不跨境（除非用户 VPS 在境外，由用户自理） |
| 留存 | 无限期（个人自评数据，用户要看一年走势） |
| 删除链路 | 本期不提供（PRD 未要求，单用户自用）。README 给一条手工命令 `sqlite3 data/app.db "DELETE FROM weeks WHERE iso_year=2026"` |
| 未成年人 | 不涉及 |
| 邮件合规 | 收件人是用户本人；每封邮件带一行"这是你自己的周会提醒，发信设置可在 {BASE_URL}/admin 关闭"（起到退订说明作用） |

### 10.5 SEO 与渲染

| 项 | 决策 |
|---|---|
| 渲染 | 三页都是静态壳 + 客户端取数（CSR）。**不做 SSR/SSG**：内容全在登录后或 token 后，搜不到也不需要搜 |
| 索引 | 全站 `X-Robots-Tag: noindex, nofollow` + `<meta name="robots" content="noindex">`。**填写页尤其必须**（token 在 URL） |
| canonical / hreflang | 不需要（单语言、不索引） |
| 分享卡 | 不做。`og:` 标签会把标题带进别人分享的卡片，与"token 不外泄"冲突 |
| 自然流量 | 不追求。这是自用工具 |

### 10.6 对外复用

不提供 SDK / 组件库 / 公开 API。`/api/v1` 的版本前缀保留是**为了将来的自己**（改契约时有地方放 v2），不是为了第三方。

### 10.7 能力缝三角闭合表（每一行都必须三项齐全）

| 能力 | 定义 | 实现 | 消费者 | 默认值 | 失败语义 |
|---|---|---|---|---|---|
| 邮件发送 | `mail/send.js: send({to,subject,text,html})` → `{ok,smtp_code,smtp_response}` | nodemailer 10.6.1 + SMTP(465 SSL / STARTTLS) | `scheduler/dispatch.js`（主信、提醒）、`routes/admin-mail.js`（测试信、手工发） | 未配置 SMTP（`smtp_user` 或 `smtp_pass` 空）→ **不发信**，`events(mail_skipped, detail='smtp_not_configured')` | 永不抛给 HTTP 层（除测试接口）；失败写 `mail_log(ok=0)` + `events(mail_failed)`；占位回滚以便下 tick 重试，上限 5 次 |
| 时间与周号 | `domain/clock.js: localNow(tz)` / `domain/iso-week.js: isoWeekOf(y,mo,d)` | `Intl.DateTimeFormat` + UTC 日历算术 | `scheduler/tick.js`、`routes/trends.js`、`routes/export.js`、`mail/templates.js` | `timezone='Asia/Shanghai'`（settings 默认值，读取时兜底） | 时区字符串非法 → **保存设置时即拒绝**（1001），不进入运行期；运行期读到非法值 → 退回默认值并 `log.error`（不回滚用户设置，避免"改个时区把系统改挂"） |
| 数据库备份 | `store/backup.js: runBackup()` → `{ok, path, size, error}` | `better-sqlite3` 的 `db.backup(dest)` + 只读校验 | `scheduler/backup-job.js`（每日 03:00）、`scripts/backup.mjs`（手工） | 每日 03:00、保留 14+3 | 失败 → `events(backup_failed)` + `settings.backup_last_ok=0`，后台状态条提示；**不抛、不阻塞 tick** |
| 配置读取 | `store/settings.js: getAll()` → 已解析类型的冻结对象 | SQLite `settings` 表 + §3.5 的类型表 | 全部路由与调度 | §3.5 的"默认"列 | 缺键 → 用默认值（不写回）；**类型不合法 → `log.error` + 用默认值**（配置在库里被手改坏时，宁可退回默认也不能让服务挂）；`BASE_URL` 为空且未开 `BASE_URL_AUTO` → 启动即退出 |

**孤儿能力检查：0 个。** 本轮不定义任何"预留接口""未来可扩展"的抽象：
- 不做 `StorageAdapter`（本系统无上传）
- 不做 `MailProvider` 接口（只有一个 SMTP 实现，加接口就是孤儿）
- 不做 `Clock` 接口（`domain/clock.js` 是纯函数，测试直接传 `ms` 参数即可注入，不需要接口）
- 不做 `Repository<T>` 泛型基类（6 张表的手写 SQL 比泛型基类短）

### 10.8 默认值必须显式 resolve

```js
// store/settings.js —— 唯一允许出现默认值的地方
const DEFAULTS = { send_weekday: 1, send_time: '08:00', timezone: 'Asia/Shanghai', /* §3.5 */ }

export function getAll() {
  const raw = Object.fromEntries(db.prepare('SELECT key,value FROM settings').all().map(r => [r.key, r.value]))
  const out = {}
  for (const [k, def] of Object.entries(DEFAULTS)) out[k] = parse(k, raw[k], def)   // parse 做类型转换 + 校验
  return Object.freeze(out)
}
```

`dispatch.js` 只接收已解析的 `st`，**不在执行逻辑里写 `?? default`**。这样"默认值是什么"只有一处可查。

### 10.9 校验只放在九个边界

| 边界 | 在本项目里是 | 校验在哪 |
|---|---|---|
| 用户输入 | 所有 HTTP 请求体 / query / path | `http/validate.js`，在 route 入口 |
| 配置文件 | `.env` | `config.js`，启动时 |
| 数据库读取 | `settings` 的 TEXT 值、`questions`/`weeks` 行 | `store/settings.js`、`store/*` 读出的行做类型断言 |
| SMTP 响应 | nodemailer 返回对象 | `mail/send.js` |
| 环境变量 | `process.env` | `config.js` |
| 文件路径 | 静态文件服务 | `http/static.js`（路径归一化后校验在 `web/` 内） |
| 其他（模型返回/队列/Worker/网络响应） | **本项目没有** | — |
| **不做校验** | `store` → `domain` → 模板拼接之间的内部调用 | 类型系统（JSDoc）+ 测试保证，不再重复运行时判断 |

**禁止**：给内部函数加 `if (!x) x = default` 这类兜底（会掩盖真实缺陷）。**禁止**：对同一字段在 route、store、模板三处各校验一遍。

---

## 11. 回答 PRD 第十章三个待确认

### Q1 时区按配置值计算是否可行 → **可行**

依据（已在 Node 22.22.2 实测）：
- `new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai', hourCycle:'h23', ... }).formatToParts(new Date())` 在 `process.env.TZ` 未设置、系统本地为 21:57 时，返回 `2026-11-24 04:57`——计算完全由参数 `timeZone` 决定，与进程时区无关
- 因此 `settings.timezone` 保持"即时生效"，PRD #3 的"需重启"假设**不需要启用**
- 代码要点（见 §6.3）：① 用 `formatToParts` 而不是 `toLocaleString()` 后切片（后者格式随 locale/ICU 版本变） ② `hourCycle:'h23'` 避免 12 小时制的 `24:00` ③ 缓存 `Intl.DateTimeFormat` 实例（构造约 0.1ms，20 秒一次无所谓，但趋势页每次请求会构造）
- 禁止 `process.env.TZ = tz`：污染进程内所有日期行为，且 `Intl` 缓存后可能不生效
- 残余风险：有 DST 的时区在切换日可能"当天不发"，由 24h catch-up 窗口兜底（§6.3）

### Q2 `events` 表本期建不建 → **建**

- 成本：一张表 + 8 个 kind 的 CHECK + 两处 `INSERT`，约 25 行代码
- 不建的后果：护栏 1（链接打开→提交完成率）无法测量；AC-19（`link_opened` 与 `form_submitted` 可按周关联）直接不可验收；"上周为什么没发信"只能翻 journal
- 扩展说明：PRD §2 写的是"四类事件"，本 SPEC 扩到 8 类（加 `mail_failed`/`mail_skipped`/`reminder_sent`/`backup_*`），因为 AC-02 要验提醒、§6.6 要解释漏发。见 §15 偏离项 4

### Q3 邮件附上周摘要 → **附**

- 数据来源：一条 SQL
  ```sql
  SELECT w.iso_year, w.iso_week, w.score, w.max_score, r.f3
    FROM weeks w LEFT JOIN reflections r ON r.week_id = w.id
   WHERE w.submitted_at IS NOT NULL AND w.week_start < ?   -- 本周一
   ORDER BY w.week_start DESC LIMIT 1
  ```
  另需一条按定律算最弱：
  ```sql
  SELECT law, SUM(value) AS yes, COUNT(*) AS answered
    FROM answers WHERE week_id = ? GROUP BY law ORDER BY (1.0*SUM(value)/COUNT(*)) ASC, law ASC
  ```
- 模板（`mail/templates.js: buildDigest(prev, laws)`，纯函数，可单测）：

```
上周（第 47 周）9 / 12
最弱：定律二 让它有吸引力（2 / 3）
你写的下一步：把手机放在客厅充电
```

- 拼接规则：
  - 分数带满分（"9 / 12"，停用题时显示 "9 / 11"），不显示百分制
  - "最弱"= 得分率最低的定律，并列时按 L1→L4 顺序取第一个；全为满分时整行替换成"上周四项全满"
  - `f3` 取第一行、截断 40 字符、超出加 `…`；`f3` 为空（历史脏数据）则整行省略
  - 无历史（第一次发信）→ 整段摘要替换成一行"这是第一周，从今天开始记"
  - 纯文本优先（163 反垃圾），HTML 版只做最简 `<p>` 排版，不带图片/外链 CSS/追踪像素
- 打开率靠 `events(link_opened)` 测，不靠追踪像素（PRD 不采集 IP/UA，像素会违背这条）

---

## 12. 验收标准 → 实现点对账（AC-01…AC-19）

| AC | 实现点（证据） |
|---|---|
| AC-01 | `scheduler/tick.js` tick 20s；`scheduler/dispatch.js: maybeSendWeekly`；`domain/clock.js: localNow`；`mail/templates.js: buildWeekly`；`events(mail_sent)` |
| AC-02 | `dispatch.js: maybeSendReminder`（条件含 `submitted_at IS NULL`） |
| AC-03 | `routes/fill.js: GET` + `web/assets/pages/fill.js`（按钮初态 disabled） |
| AC-04 | `pages/fill.js: updateSubmitState()`（显示"还差 N 题"） |
| AC-05 | `store/weeks.js: submit()` 事务；`domain/scoring.js` |
| AC-06 | `routes/fill.js` 返回 `status='submitted'` 且**不含答案字段**（响应体里搜不到 `answers`） |
| AC-07 | `answers` 主键覆盖 + `weeks.version += 1`；`confirm_overwrite` 校验 |
| AC-08 | `routes/fill.js` 过期分支 → 1006/410，响应体不含 `score` |
| AC-09 | `domain/trends.js`：`avg = Σscore / count` |
| AC-10 | `trends.js` 分母用提交周数；未提交周输出 `null` |
| AC-11 | `trends.js: laws[].rate = yes/answered`（4/9 → 0.444 → 页面 `Math.round(rate*100)`=44） |
| AC-12 | `domain/iso-week.js: isoWeekOf` 只产出 `week_start`（周一）；按月归属只看 `week_start` 的年月 → 跨年周天然只归属一次 |
| AC-13 | `answers.text_snapshot` + `weeks.score/max_score` 快照；`trends.max_score_changes` 标注 |
| AC-14 | `routes/admin-mail.js` 502 分支透出 `smtp_code`/`smtp_message`；且失败不影响已保存设置（设置写库与测试信无事务关联） |
| AC-15 | `GET /admin/settings` 无 `smtp_pass` 字段，只有 `smtp_pass_masked`；`store/settings.js` 永不 SELECT 出该值给路由 |
| AC-16 | `trends.js` 空数据 → `weekly/monthly/laws` 全空数组；`pages/trends.js` 显示空态文案，不渲染 SVG |
| AC-17 | `http/ratelimit.js` + `settings.auth_lock_until`（落库，重启不重置） |
| AC-18 | `assets/api.js` 15s 超时 → 抛错但不清 DOM；`pages/fill.js` Toast"提交失败，内容已保留" |
| AC-19 | `events` 两类事件都带 `week_id` → 可按周关联 |

---

## 13. 端到端验证步骤（收尾即验收）

### 13.1 首次手工验证（人工，10 分钟）

```bash
git clone <repo> && cd weekly-review
cp .env.example .env
# 编辑 .env：BASE_URL=http://localhost:1366（本地先不套 HTTPS）
npm ci && npm run build && npm start
```

浏览器依次：
1. 打开 `http://localhost:1366/admin` → 显示"首次设置密码" → 设 12 位密码 → 进入设置页
2. 填 SMTP 五项（163 授权码）+ 收件人 = 自己 → 保存 → 授权码显示 `••••••1234`
3. 点"发送测试邮件" → 收件箱收到（**进垃圾箱则记录，属于 R1**）
4. 点"立即发送本周邮件" → 收到含 `/f/<43位token>` 的邮件
5. 打开该链接 → 12 题 + 4 填空 → 只答 11 题时按钮灰、显示"还差 1 题"（AC-04）
6. 答完提交 → 显示"9 / 12" + 四定律小计（AC-05）
7. 刷新同一链接 → 显示"本周已填写"，**不显示任何旧答案**（AC-06）
8. 点"重新填写"→ 确认覆盖 → 提交 → 后台查 `SELECT COUNT(*) FROM weeks` 仍为 1（AC-07）
9. 打开 `http://localhost:1366/` → 趋势页 1 个点（显示"再填一周就能看到走势"）
10. 后台改密码 → 退出 → 新密码登录 → 旧密码失败 5 次后锁定（AC-17）

### 13.2 自动化冒烟（`npm run smoke`，每次改动后必须过）

`scripts/smoke.mjs` 用**临时 DATA_DIR**（`mkdtemp`）起一个独立实例，跑 20 条断言，任何一条失败退出码 1：

```
 1  GET  /api/v1/health → 200 code 0
 2  GET  /api/v1/admin/session → password_set=false
 3  POST /api/v1/admin/password（首次，11 位）→ 1001（长度不足）
 4  POST /api/v1/admin/password（首次，12 位）→ 200 且带 Set-Cookie
 5  GET  /api/v1/admin/settings（无 cookie）→ 1002
 6  GET  /api/v1/admin/settings（带 cookie）→ 不含 smtp_pass 字段
 7  PATCH /api/v1/admin/settings {smtp_pass:'abcd1234'} → smtp_pass_masked 以 '1234' 结尾
 8  PATCH 同上但 smtp_pass 省略 → masked 不变（"留空=不修改"）
 9  POST /api/v1/admin/mail/test（无 SMTP 凭据）→ 1015
10  PATCH /api/v1/admin/questions/L1-3 {enabled:0} → 200
11  停用全部 12 题（逐个） → 最后一次 1001（"至少保留一道"）
12  GET  /f/<token> 对应 A1 → status=open，questions 长度=11
13  POST 提交（只交 11 题中 10 题）→ 1007（题库不一致校验）
14  POST 提交（11 题全交，f1/f2/f3 有值，f4=''）→ 200 score=6 max_score=11
15  GET  库内 reflections.f4 IS NULL（空串归一成 NULL）
16  POST 再把 L1-3 启用后 GET trends?range=12w → max_score_changes 有 1 条，且 scale_max=12（含已停用题，不随区间变）
17  GET  /api/v1/export.csv → 首字节是 EF BB BF，含表头，行数=2，首列形如 '2026-W47'
18  造一条 token_expires_at 过期的周 → GET A1 → 1006 且响应体不含 'score'
19  GET  /api/v1/weeks/2026/48（无 cookie）→ 200；answers 有值、reflections 为 null、reflections_locked=true
20  GET  /api/v1/weeks/2026/48（带 cookie）→ reflections 有值、reflections_locked=false（分级授权，§4.3 F2）
```

### 13.3 已完成的验证（本 SPEC 写作时实际跑过）

| 验证 | 结果 |
|---|---|
| `better-sqlite3@13.2.0` 安装 | `added 2 packages in 3s`，**未触发 node-gyp 编译** |
| §3.2 全部 DDL 建表 | 通过（含 CHECK、部分索引、GLOB 约束） |
| 原子占位 `UPDATE ... WHERE sent_at IS NULL` | 第 1 次 `changes=1`，第 2 次 `changes=0` |
| 覆盖提交（事务内 DELETE+INSERT+upsert） | 提交两次后 `answers=12` 行、`weeks=1` 行、`reflections=1` 行，`score` 更新为第二次的值 |
| `Intl` 时区与进程 TZ 无关 | `process.env.TZ=undefined`，系统本地 21:57，`Asia/Shanghai` 得 04:57 |
| ISO 周算法 | `2026-11-23`→W48(start 2026-11-23)；`2026-12-29`→2026-W53(start 2026-12-28)；`2027-01-01`→2026-W53；`2024-12-30`→2025-W01 |
| `db.backup()` 在线备份 | 备份文件可被只读打开，`COUNT(weeks)=1` 与源一致 |
| WAL 生效 | `PRAGMA journal_mode` 返回 `wal` |
| scrypt `N=32768` | 默认 maxmem **失败**（`ERR_CRYPTO_INVALID_SCRYPT_PARAMS`），传 `maxmem:64MB` 通过，130ms |
| Express 5.3.0 + nodemailer 10.6.1 加载 | POST JSON 200、`/f/:token` 路由 200、未知路由 404 |

---

## 14. 本次不做（out-of-scope，出现即为镀金）

| 不做 | 说明 |
|---|---|
| 账号体系、多用户、权限矩阵、邀请 | D1 |
| 密码找回 / 邮件验证码登录 | 单用户，忘了密码改库一条 SQL（README 给命令） |
| App / 小程序 / 站内通知 / Web Push | D2/D3 |
| 任何上传（头像、附件、图片） | 无此需求；因此也没有 `StorageAdapter` 与病毒扫描 |
| 图表钻取、AI 点评、评分等级、与上周对比文案 | PRD N3 |
| CSV 导入、题库批量导入 | PRD 未要求 |
| 多语言 / i18n / 时区以外的本地化 | 中文单语 |
| 深色模式 / 主题切换 | D5 纯白极简 |
| PWA / 离线缓存 / Service Worker | 增加一层缓存一致性问题，单用户无收益 |
| Docker / K8s | §2.2 |
| 自动异地备份 | §9.3 |
| `/api/v2`、SDK、对外 OpenAPI 文档 | §10.6。契约就是本文 |
| 真实 SMTP 集成测试（CI 里发真信） | 冒烟里只测"未配置 → 1015"与模板纯函数；真发信靠 §13.1 第 3 步人工 |
| 前端单元测试 | 三页逻辑靠 §13.1 人工走查 + 冒烟；`charts.js` 是纯字符串函数，肉眼可验 |
| 数据库加密（SQLCipher） | 单用户自用 VPS，磁盘加密交给 VPS（README 一句建议） |

---

## 15. 偏离 PRD 的条款（逐条给理由，需 PM 确认）

> 团队要求"改 PRD 必须留痕"。以下 4 条我改了或补了 PRD 未定义的部分。

### 偏离 1（改）：§6 定律得分率的分母

- **PRD 原文**：月视图"定律得分率 = 该月该定律「是」次数 / (该月提交周数 × 3)"，并附"停用题按「非是」不计入分子前先按启用题数折算"（这句本身自相矛盾）
- **本 SPEC**：`分母 = 该区间内 answers 表中该定律的实际行数`（即"真正答过的次数"）
- **理由**：停用一题后，用户每周只被问 2 题，分母若仍按 `3×周数` 会把"没问过"算成"答了否"，得分率凭空下降，恰好是护栏 2（题库变更跳变幅度）要监控的假跳变
- **影响**：全部 12 题启用时两式完全等价，**AC-11 的 44% 结论不变**（4/9）。仅在停用题或中途改题库时不同
- **代价**：低。分母来自 `COUNT(*)`，不用改表

### 偏离 2（改）：§6 年度提交率的分母

- **PRD 原文**："该年已提交且归属该年的周数 / 该年截至今日已过去的整周数"
- **本 SPEC**：`分母 = 该区间内 sent_at IS NOT NULL 的周数`（"系统真的发出过邀请的周"）
- **理由**：用户若在 7 月才部署，前者会显示 `3/28 = 11%`，看起来像"用户极度不自律"，实际上系统五月才存在。后者把"应提交"定义为"被邀请过"，与主指标定义（已提交/应提交）语义一致，也把"发信失败的那周"正确排除（用户没被邀请，不该算缺勤）
- **影响**：AC-09/10 不涉及提交率，结论不变。只有"中途开始使用"与"发信失败"两种情形不同
- **代价**：低。`COUNT` 加一个条件

### 偏离 3（补）：PRD §7 的 #17/#18/#19 三项设置不进 settings 表

- **PRD 原文**：端口、数据文件路径、日志级别列为设置项（生效方式"需重启"）
- **本 SPEC**：这三项由**环境变量**提供，后台页只读展示 + 标注"改 `Environment=` 后重启"，不可在页面修改
- **理由**：需要在进程启动前读到的配置，存在数据库里等于让用户以为能改但改不了（改完重启读的还是旧值，因为读库需要先知道库在哪）。这是"配置错误必须大声失败"的延伸
- **影响**：后台少三个可编辑输入框，多三行只读展示
- **代价**：低

### 偏离 4（补）：`events` 从 4 类扩到 8 类

- **PRD 原文**：`mail_sent` / `link_opened` / `form_submitted` / `smpt_error`（原文拼写）
- **本 SPEC**：`mail_sent` / `mail_failed` / `mail_skipped` / `reminder_sent` / `link_opened` / `form_submitted` / `backup_done` / `backup_failed`（`smpt_error` 更正为 `mail_failed`）
- **理由**：AC-02 要验"补发提醒是否发出"（需 `reminder_sent`）；§6.6 要能回答"上周为什么没发"（需 `mail_skipped` + detail）；备份静默失败是最容易烂掉的一环（需 `backup_*`）
- **影响**：一张表多 4 个枚举值，无新表
- **代价**：可忽略

### 另有 4 处 PRD 未定义、本 SPEC 已定死（不需改 PRD，仅备案）

| # | 事项 | 本 SPEC 的决定 | 位置 |
|---|---|---|---|
| A | 漏发后是否补发、补多久 | 补发窗口 24 小时，只补当前周，历史周永不补 | §6.6 |
| B | 用户填到一半后台改了题库 | 提交返回 409/1007 + 新题目集，页面重渲染并保留已填内容 | §5.3 |
| C | 趋势页是否需要登录 | 不需要（公开只读） | §4.3 F1 |
| D | 周详情弹层是否需要登录 | **分级**：分数与 12 题答案公开；**四道填空原文需会话或该周 token** | §4.3 F2 |

---

## 16. 契约变更流程

1. 改本文 → 2. 通知前端/后端 → 3. 同步改 `scripts/smoke.mjs` 的对应断言 → 4. 才允许改代码
2. 后端**只能**在 `API.md` 写"实现注记"，不能改字段名/错误码/响应形状
3. `openapi.yaml` 由本文派生（后端负责生成，字段必须与本文一致）；本文与 `openapi.yaml` 冲突时以本文为准
4. 破坏性变更（删字段/改类型/改错误码）→ 一律新开 `/api/v2`，v1 至少保留 6 个月（本项目实际只有自己用，这条是纪律不是需求）

---

## 17. 与 DESIGN.md 的对齐（设计契约提出的三点，逐条落位）

设计师提出三件"会落到数据契约与实现上"的事。其中两件在本文写作时已覆盖，一件我改了决定。逐条落位如下，供实现者对照，也供日后追溯"这条为什么这么设计"。

### 17.1 当周题库快照 → 已覆盖，见 §3.2 `answers` 表

| 设计要求 | 本 SPEC 的落点 |
|---|---|
| 历史周仍按原题干显示（PRD 4.4、AC-13） | `answers.text_snapshot`：提交那一刻的题干原文 |
| 弹层要显示该题的定律归属 | `answers.law`（`L1`–`L4`） |
| 弹层要排序（12 题按定律×序号） | `answers.seq`（1–3），排序键 `(law, seq)` |
| 弹层要显示 0/1 与当周总分 | `answers.value` + `weeks.score` / `weeks.max_score` |
| 每题分值 | 恒为 1 分（PRD §5：无加权、无部分分），**因此不需要分值列**。若将来引入加权，加 `answers.weight`，届时 §15 需补一条偏离 |

**方案取舍**：没有选"题库版本号 + 版本题干表"。理由：12 题 × 52 周 = 624 行/年，每行多存 4 个字段（题干/定律/序号/值）成本可忽略；而版本表要引入 `question_versions` 表 + 版本指针 + 迁移，一次多两处 join，且"哪一周用的哪版"仍需在 `weeks` 上记指针。快照是"恰到好处"的那一侧。读取侧唯一代价：`F2` 不许 join 当前 `questions` 表——这条已写进 §4.3 F2。

### 17.2 `maxScore` 与生效周 → 已覆盖，且补了消费规则

| 设计要求 | 本 SPEC 的落点 |
|---|---|
| 周粒度满分 | `weekly[].max_score`（每周一个点，已含在 F1 响应里） |
| 满分变更起点 | `max_score_changes: [{ week_start, from, to }]` |
| 月聚合里也要 `maxScore` | **不加**。月内可能跨一次满分变化（月中停用一题），给月一个 `max_score` 必然要在两种选择里说谎（取月初值或月末值）。月视图的标注落位由 §8.4 第 3 条从 `max_score_changes[].week_start` 推出来 |

前端消费方式（三行伪代码，写进实现）：

```js
const monthOf = (weekStart) => weekStart.slice(0, 7)          // '2026-10-05' → '2026-10'
const changes = data.max_score_changes.map(c => ({ ym: monthOf(c.week_start), ...c }))
// 渲染月柱时：找到该月最近一次 change，标注「第 N 周起满分 11」
```

若 `max_score_changes` 为空数组（题库从未改过），前端**不渲染任何标注**，也不许写死"满分 12"——12 这个数字只能来自 `weekly[].max_score`（每周值）或 `scale_max`（轴上限）。两者用途不同，见 §17.7。

### 17.3 前端不可协商项 → 已升格为 §8.4 的 16 条

焦点环写法、折线分段、单一底色与圆角上限、`radiogroup` vs `switch`、`aria-live` vs toast 全部进 §8.4。第二轮设计又补了 7 条，第三轮再补/改 3 条，现在共 16 条：`tabular-nums`（第 9）、禁按字数算固定宽度（第 10）、SVG 颜色走 class（第 11）、数据点用 `<circle>`（第 12）、y 轴取 `scale_max`（第 13）、空态不占位（第 14）、掩码框 `readonly`（第 15）、token 手写 `:root`（第 16）。

**为什么这些要进架构契约而不是留在设计文档**：它们全都满足同一个特征——**违反后在正常路径上看不出来**。鼠标用户看不到焦点环被裁；单周数据看不出轴尺度会变；`fill="var(...)"` 失败只在改 token 时暴露；`disabled` 只有读屏用户受影响；`min-height` 留下的空白要到停用题目后才出现；缺 `tabular-nums` 只是数字列慢慢歪。这类约束不写进契约，就一定在实现时被"优化"掉。

### 17.4 我改了自己的一条决定：图标（4 → 5，且改为拷贝）

- **原决定**（本文 v1.0）：`web/assets/icons.js` 手写 4 个图标，禁止任何第三方图标库
- **改后**（§2.4）：几何来自 **RemixIcon**，以**拷贝 path 进 `icons.js` 的内联 SVG** 形式引入；仍禁止 npm 依赖、CDN、图标字体
- **为什么改**：设计契约已锁定 RemixIcon 并按其出稿。我手写就会变成"用架构师的曲线覆盖设计师的曲线"，属于越界；而 `npm i remixicon` 会让首屏多 50–120KB 并破 CSP。拷贝 path 同时满足"几何一致"与"零运行时依赖 + 1.2KB"
- **连带新增**：`web/assets/icons.LICENSE`（MIT 原文 + 来源 URL，引用的法定义务）、`icons.js` allowlist 门禁（7 条，含 `cross` 别名检查与 13/24px 尺寸检查）
- **数量的收敛过程 4 → 6 → 5 → 6 → 5 → 6 → 5**：每轮都在"要不要 `dot`"上翻，根因是拿"名字"判断而不是"用途"。最终处置不是"定一个数"，而是**把"导出几个"这个变量从契约里删掉**：allowlist 固定 6 个闭集，导出数量由实现按诉求决定，门禁只做子集检查。详见 §17.9
- **拆 `cross` 是这一轮最对的一处**：拿叉当错误图标，用户会以为那个叉能点关闭。同一个字形服务两个语义，是全站最容易误读的一类设计债，拆开后 `close` 只表示关闭、`error-warning` 只表示错误

### 17.5 两处曾列为"待确认"，现已闭合

| # | 事项 | 结论 |
|---|---|---|
| 1 | DESIGN.md 635 行"尺寸只 16/20/24" vs 516 行 `restart` 用 13px | **设计原话确认：13px 是笔误**，且"用缩小图标去对齐小字"这个想法本身就是错的（视觉重量靠 stroke 与 currentColor，不靠字号；13px + DPR1 下 1.5 的 stroke 会被糊成 2px 灰边）。§2.4 定为 `{16, 20}`，13 与 24 都不在集合内。详见 §17.7 第 1 项的留痕 |
| 2 | 判断题选项"不禁用" vs 提交按钮"未答满不可点" | 确认不冲突（不同对象）。已写死：**选项永不禁用，只有提交按钮按"当前启用题数"启用/禁用**。AC-04 按此验收 |

第 2 条我一开始按"冲突"记，复核原文后确认是我读快了。保留记录是为了让实现者一眼看到规则，而不是各自猜一遍。

### 17.6 第二轮设计回执的处理（8 项，逐项结论）

| # | 设计提出 | 我的处理 |
|---|---|---|
| 1 | 字体改系统栈 + `body` 必须 `tabular-nums`；禁按字数算固定宽度 | **接受**，进 §8.4 第 9/10 条。零 web font 是 §10.1 预算的直接推论，设计侧的连带代价（标点宽度随系统变）由第 10 条兜住 |
| 2 | 无内联 style 已给 8 个状态类；SVG 颜色不能写表现属性 | **接受**，第 11 条。补一句边界：`stroke-width`/`r`/`d`/`points` 这类表现属性 CSP 不拦，可直接写——否则实现者会过度保守，把几何也搬进 CSS 变量 |
| 3 | 图标 4 个够用（映射 check / cross / chevron / dot） | **改成 6 个 + 别名禁止**（§17.4）。`close`（弹层关闭）、`error-warning`（错误态）、`restart`（`需重启` 前缀）在 DESIGN.md 别处已在用，不能因为新映射就删掉；`cross` 与 `close` 同字形，统一叫 `close`。（此结论已被 §17.7 第 3 项取代：最终 5 个） |
| 4 | 「否」按钮不加叉；图表点用 `<circle>` 不用 `dot` | **接受**，两条都进 §2.4 用途映射与 §8.4 第 12 条，理由照抄进契约 |
| 5 | 空态不占位、禁 `min-height`、超 300ms 才出"正在取题…" | **接受**，第 14 条。设计的 CLS 论证成立：插入点在提交区之上，提交区初始就在首屏外 |
| 6 | `{已答}/{总数}` 全面占位化；y 轴固定 0/6/12，满分变化用空心点 | **接受**，第 13 条。y 轴上限取后端 `scale_max`；前端不再保留任何对 `weekly` 的聚合公式（详见 §17.7 第 4 项与 §17.9） |
| 7 | **F2 对已提交周公开**，去掉登录墙 | **部分接受——分级授权**（§4.3 F2）。分数与 12 题答案公开；**f1–f4 原文仍需会话或该周 token**。理由见下 |
| 8 | CSV 周号与页面同形式；`max_score_changes` 一周多条要合并 | **两点都接受**。CSV 列改为 `week`（`2026-W47`）+ `week_start`，删掉拆开的 `iso_year`/`iso_week`；`max_score_changes` 在结构上不可能一周多条（`max_score` 每周一个标量，变更是相邻已提交周的差分），已把这条**不变量**写进 §4.3 F1，而不是加合并逻辑 |

**第 7 项为什么不全部接受**：设计的理由（同一类数据、不含 token、不含提交入口）我认，但它漏了一层——`answers` 与 `reflections` 不是同一敏感度。12 个 0/1 加公开题库的题干，泄露后果是"别人知道你的自评走势"；f1–f4 泄露的后果是"别人能读你一年的私人笔记"（最大阻力、下一步、想补充的话）。趋势页在站点根路径且无需登录，这个区别决定了是"公开一个分数面板"还是"公开一部周记"。

所以按数据块切，不按接口切：**设计想要的体验保住了（点开就能看哪题答了否），只有真正私密的那一块留在门后。** 未登录兜底版式不用全删，缩到只罩住 `reflections` 一段即可（`reflections_locked: true` 时显示"登录后可看原始回答"），其余可复用。

**第 3 项的实际后果**：allowlist 从 4 个变 6 个（第三轮再收敛到 5 个，见 §17.7），`build.mjs` 的图标门禁扩到 7 条。这条要通知后端，别按 4 个写。

### 17.7 第三轮设计回执的处理（6 项）

| # | 设计提出 | 我的处理 |
|---|---|---|
| 1 | 13px 是笔误，allowlist 只留 `{16, 20}`，13 与 24 都删 | **接受**。设计给的两条理由都对：图标与文字对齐靠 `stroke-width` + `currentColor`，不靠字号；13px 下 1.5 的 stroke 在 DPR1 会被抗锯齿糊成 2px 灰边。§2.4 尺寸表已改，并加门禁第 ⑦ 条扫 CSS 里出现 13px/24px 的图标宽高。**我上一轮说"13 不是笔误"是错的，这条已改** |
| 2 | 「选项永不禁用、按钮才禁用」确认，并补理由（答完还想改选是高频场景，禁掉会逼人走"重新填写"的二次确认） | **接受**，理由已抄进 §8.4 第 6 条附近。这条理由比"PRD 允许改选"更有说服力：它解释了为什么禁用会让完成率下降 |
| 3 | 图标定 5 个：`check` / `close` / `error-warning` / `chevron-down` / `restart`；撤 `dot`；`close` 与 `error-warning` 必须分开 | **接受**（§2.4 已改）。拆 `cross` 是这一轮最对的一处——拿叉当错误图标，用户会以为那个叉能点关闭。（`dot` 最终以"行首状态点"的用途保留，定稿 6 个，见 §2.4 与 §17.9） |
| 4 | **加 `scale_max` 整数字段**（语义 = 题库总题数含已停用，不随区间/停用变） | **接受**，已进 §4.3 F1 响应与口径表。设计给的理由成立：`weekly[].max_score` 是每周值，当轴上限会让 12 分的周落到轴外；按区间算则切区间时轴会伸缩。**"轴是尺子，尺子不能因为量的东西变了就伸缩"这句我原样写进 §8.4 第 13 条。** 加一个整数换掉前端一次额外请求 + 一处缓存状态，值得 |
| 5 | 标注文案挪到图表下方一行图注（375 屏 x 轴标签区只有 315px，塞不下 8 个汉字） | **接受**。§8.4 第 3 条只管文案与锚点（空心点 + 「第 N 周起满分 11」），位置归设计 |
| 6 | 第 8 条 Toast 她改稿了：拆成 Toast（events，8 秒可关）+ 常驻一行 `--danger` 字（state，直到下次成功），两处文案故意不同 | **接受，且这条比我原来写的更好**。我原来只说"必须有 Toast"，没区分 events 与 state。已按她的拆法重写 §8.4 第 8 条：Toast「提交失败，内容已保留」/ 常驻「上次提交失败，内容还在」，并写明"文案不同是刻意的——同一句弹两遍，用户会以为系统出了两个错" |

**第 1 项要留痕的自我更正**：上一轮我在 §2.4 与 §17.5 写"设计确认 13px 不是笔误"，是**基于 team-lead 转达的转述**，不是设计原话。这一轮设计明确说"是笔误、并解释了为什么那个想法本身是错的"，我改回来了。这个来回说明一件事：**尺寸/取值范围这类精确值，转述一次就可能定死一个错的数字**，所以最终的准绳只能是设计文档原文，不是我或 team-lead 的复述。allowlist 现在钉死在 `{16, 20}`。

**另有一条设计对门禁的要求，我也采纳了**：`font-variant-numeric: tabular-nums` 和 `--focus`、`--line` 一起进 `build.mjs` 的必检三项（失败即停，不是警告）。理由她说得准：缺它不报错、不崩、截图也看不出，只是数字列慢慢歪——这种缺陷在验收时几乎抓不到，只能靠机械检查。

### 17.8 `scale_max` 的最终口径（已收敛，只有一个说法）

**全文对 `scale_max` 只有一种口径：保留该字段，前端不许自己算。** §17.6 / §17.7 里出现的 `MAX_SCALE` 字样只是历史留痕，不是第二种实现口径，实现者按本节与 §4.3 F1、§8.4 第 13 条做。

| 项 | 定论 |
|---|---|
| 字段 | `scale_max`，整数，F1 响应顶层（§4.3 F1） |
| 取值 | `SELECT COUNT(*) FROM questions`，**含已停用题**。v1 题库不可增删，所以恒为 12；将来题库扩到 15 题它自然变 15 |
| 前端 | 只读 `data.scale_max`。**禁止**对 `weekly` 做 `Math.max(...)` 之类的聚合 |
| `Number(...) \|\| 12` 的语义（不只是兜底，也是降级） | `scale_max` 为 `0` / `null` / 非数字时都退回 12。`0` 只可能出现在"题库被清空"这种不该发生的状态：此时页面画出 0–12 的空图并显示"这段时间没有记录"，**而不是抛错白屏**——用户至少能看出"没有数据"，而不是"系统坏了"。这不等于允许静默：`0` 仍应记 `log.error`（§10.8「配置错误大声失败」针对启动期，运行期的异常值要留痕） |
| 前端写法 | **`Number(data.scale_max) \|\| 12`**，就这一条路径。非数字/0/字段缺失时退回 12；只读这一个标量，**不碰 `weekly`**，因此不会重新引入"轴随区间伸缩"的问题（设计稿已按此对齐） |
| 为什么不再保留聚合公式 | 那个公式在"区间含满分 11 的周"上会算错（把 12 分的点顶出轴外），正是引入 `scale_max` 要修掉的 bug；两套并存会让同一个数字有两个权威来源。team-lead 已确认以此为准 |

### 17.9 图标：allowlist 6 个闭集，导出数量不进契约（已冻结）

**这一节故意不写"导出几个"——那个数字每写一次就翻一次，而它对用户零影响。契约约束的是许可范围与必须满足的诉求。**

| 项 | 定稿 |
|---|---|
| allowlist（许可闭集） | 6 个：`check` / `close` / `error-warning` / `chevron-down` / `restart` / `dot` |
| 导出数量 | **契约不约束**。当前实现导出 6 个（`dot` 有 1 个消费者，见下行） |
| 门禁语义 | **子集检查**：导出 key 超出 allowlist 即失败；缺了不失败 |
| `dot` 的消费者 | **1 处**：满分变更图注行首（中性变化）。失败常驻行用 `error-warning` 三角（出错），两者不混 |
| 必须满足的诉求 | ① 失败常驻行必须有第二信号（形状或图标），行首用 `error-warning` ② 满分变更图注行首用 `dot` ③ 图中标记不是图标（CSS 4px 点 / 空心 `<circle>`） ④ **圆点只表中性变化、三角只表出错**，两者不互换 |
| 将来新增图标 | 按 §2.4「新图标的两问判据」走：先问动作还是状态（线描/实心），再问中性还是出错（圆点/三角）。**不需要改本节**，只要在 allowlist 内 |

**为什么不写导出数量**：这个数在本项目里翻过五次（4→6→5→6→5→6→5），每次都是"某处说要用/不用"，而它对用户可见行为零影响——只要三条诉求满足，5 个和 6 个的实现完全等价。把变量从契约里删掉，翻转就停止了。

**为什么 `dot` 只留一个消费者，而不是两个**（这处设计提了反对意见，我接受）：

`dot` 曾计划用于两处：满分变更图注行首、失败常驻行行首。最终**只用前者**。理由是两个符号讲的是不同的事：

| 符号 | 语义 | 用在哪 |
|---|---|---|
| 圆点 `dot` | **中性的状态变化**（满分从 12 降到 11，不是问题） | 满分变更图注行首 |
| 三角 `error-warning` | **出错** | 字段错误、状态条失败、提交失败常驻行行首、登录错误 |

把两者都做成圆点，等于告诉用户"满分变化和提交失败是同一类事"。三角另有优势：独立形状，不与"未读标记 / 分隔符"这类圆点语义相撞，色觉障碍用户读起来更稳——这正是"必须有第二信号"那条诉求的原始意图。

**这条修正了本文件先前"`dot` 有两个消费者"的写法。** 设计给的是"两个符号各归其位"，比"一个符号管两种状态"更准；我按她的分工改，不改她的稿。

**冻结机制：**

1. 本节是图标数量的唯一权威，其他章节的过程叙述只作留痕，不构成第二口径
2. **数量变更必须由 team-lead 直接以文字发给架构**，不接受二次转述；转述只能传"要不要改"，不能传"改成几个"
3. 变更顺序：**先定用途 → 再定许可范围 → 再改门禁 → 最后改代码与稿子**。反过来做一定返工
4. **口径冲突时以 `icons.js` 的实际导出为准**，不以任何人的转述为准——设计与架构各自都可能误传

**这轮六次翻转的技术根源**：`dot` 这个名字在不同轮次指的不是同一件事（先是"图表数据点"，后是"行首状态点"）。按名字的连续性推结论必然翻来覆去，按用途判断才能收敛。

同时确认一条协作原则（设计提出、我采纳）：**机器门禁是权威，设计稿不是**。稿子与 allowlist 冲突时，正确动作是回来改契约或改门禁，不是让实现者绕开——门禁被绕过一次就会变成摆设。
