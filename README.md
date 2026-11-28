# Weekly Review — 周会系统

每周一封邮件，点链接填 12 道判断题 + 4 道填空，数据沉成周/月/年趋势。
单用户，无账号体系。Node 22 + Express 5 + SQLite + nodemailer，无前端构建工具。

- 契约：`.design/SPEC.md`（唯一真源）
- 需求：`.design/PRD.md`
- 决策：`.design/DECISIONS.md`

---

## Docker 一键部署（IP + 端口直连）

不需要在宿主机装 Node。前提：Docker Engine 24+ 与 Compose v2（`docker compose version` 能输出版本）。

```bash
docker compose up -d --build
curl -s http://127.0.0.1:1366/api/v1/health   # 期望 {"code":0,...}
```

部署后用 `http://你的服务器IP:1366` 访问，打开 `/admin` 设后台密码即可。**不需要在 `.env` 里写 IP**：首次登录后台时会自动记录当前访问地址，邮件里的填写链接就用它。Docker 直接把应用发布到宿主机 `0.0.0.0:1366`，不需要 Caddy/nginx，也不需要域名。

首次启动会自动创建 `./data`（数据库、备份、会话密钥都在里面），并把属主改成容器内的 `node`（uid 1000）。`docker compose down` 只停容器，不删数据。

### 访问与端口

- 云安全组/防火墙放行 `1366/tcp`；不需要开 80/443。
- 默认宿主端口 1366。要改就在 `.env` 设 `HOST_PORT`，然后用新的 `http://IP:端口` 登录一次后台，地址会自动更新。
- 想固定成域名（比如前面加自己的 HTTPS 反代），在 `.env` 设 `BASE_URL=https://你的域名`，并设 `COOKIE_SECURE=true`；显式 `BASE_URL` 会覆盖自动记录。
- 这是 HTTP 直连，填写链接的 token 会明文经过网络；只建议在可信网络或自用 VPS 上使用。
- 如果之前按旧教程在 `.env` 里设过 `BASE_URL` 或 `COOKIE_SECURE=true`，先删掉或改成正确值——`.env` 会覆盖自动模式。

### 数据与运维

- `DATA_DIR` 在 Docker 下固定为容器里的 `/data`，不用改；宿主路径用 `DATA_DIR_HOST`（默认 `./data`），宿主端口用 `HOST_PORT`（默认 `1366`）。这两个和可选的 `BASE_URL` 是 Docker 专用变量，裸机部署忽略。
- 第一次使用：打开 `/admin` 设后台密码并填 SMTP，流程同第二节。
- 数据库、备份都在宿主机 `./data`。备份落在 `./data/backup/`，宿主机直接可见。命令要带 `--user node`（`docker compose exec` 默认是 root，root 写的备份文件属主会不对）：

```bash
docker compose exec --user node app npm run backup
```

- 恢复：先 `docker compose stop app`，按第三节替换 `data/app.db`、删掉 `app.db-wal` / `app.db-shm`，再 `docker compose start app`。容器启动时会自动把 `./data` 的属主修正为 uid 1000。
- 更新代码：`git pull && docker compose up -d --build`。
- 看日志：`docker compose logs -f app`。
- 镜像基于 `node:22-alpine`，better-sqlite3 用 musl 预编译，构建不需要 gcc/python。`.env` 不会被打进镜像（`.dockerignore` 已排除），只在容器启动时注入。

---

## 一、部署六步（Linux VPS）

### 1. 装 Node 22

```bash
curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash -
sudo apt install -y nodejs
node -v        # 需要 v22.12.0 至 v24.x（package.json 的 engines 是 >=22.12.0 <25）
which node     # 记下这个路径，systemd unit 里要写绝对路径
```

### 2. 建用户与目录

```bash
sudo useradd -r -m -d /opt/weekly-review -s /usr/sbin/nologin weekly
sudo mkdir -p /opt/weekly-review
sudo chown -R weekly:weekly /opt/weekly-review
```

把代码放到 `/opt/weekly-review`（`git clone` 或 `rsync`）。**放完必须再 chown 一次**——否则文件属主是 root 或你自己的账号，下一步 `npm ci` 会 `EACCES`：

```bash
cd /opt/weekly-review
sudo chown -R weekly:weekly /opt/weekly-review
sudo -u weekly mkdir -p data          # 必须先存在，见第 5 步的说明
sudo -u weekly npm ci
```

`better-sqlite3` 13.2.0 的 npm 包里自带 8 个平台的预编译二进制（`prebuilds/`，含 linux-x64 与 linux-musl-x64），没有 `install` / `postinstall` 脚本，**正常情况下不会触发 node-gyp**，不需要 gcc/python。
只有在你自己强制 `npm rebuild` 时才会走编译，那时才需要：`sudo apt install -y build-essential python3`。

### 3. 配 `.env`

```bash
sudo -u weekly cp .env.example .env   # 用 weekly 身份拷，避免 next 一步存不进去
sudo -u weekly nano .env
```

必改三项：

| 变量 | 值 |
|---|---|
| `BASE_URL` | 你的正式域名，如 `https://review.example.com`。**缺失或不是 http(s):// 开头，进程启动即退出** |
| `DATA_DIR` | `/opt/weekly-review/data`（绝对路径最稳） |
| `COOKIE_SECURE` | 上了 HTTPS 用 `true`（或 `auto`）；本地 http 调试用 `false` |

`BASE_URL` 是最容易漏的一项：模板里的 `https://review.example.com` 是占位符，**程序只检查它是不是 http(s):// 开头，不会检查域名对不对**。忘了改，邮件里的链接全部指向 example.com，而且启动不报错——等到你点邮件链接才发现。改完用下面这条确认：

```bash
grep BASE_URL .env      # 应该是你的真实域名
```

`SESSION_SECRET` 留空即可：第一次用到会话时（第一次打开后台或填写页）会生成 32 字节密钥写入 `data/keys/session.key`（权限 0600）。启动那一刻还不会生成，`data/keys/` 是空的属于正常。

```bash
chmod 600 .env          # .env 里有 163 授权码
```

### 4. 生成 163 客户端授权码

163 个人邮箱的 SMTP **不能**用登录密码，必须用「客户端授权密码」：

1. 浏览器登录 <https://mail.163.com>（网页版，不是邮箱客户端）
2. 顶部「设置」→「POP3/SMTP/IMAP」
3. 打开「SMTP 服务」，按提示做一次短信验证
4. 点「新增授权密码」，会弹出一串 16 位字符（形如 `ABCDEFGHJKLMNPQR`）。**只显示一次，先粘到记事本**
5. 回到后台 `/admin` → 分组「邮件通道」五项这样填（括号里是界面上的字段名）：

| 项 | 值 |
|---|---|
| 主机（SMTP 主机） | `smtp.163.com` |
| 端口（SMTP 端口） | `465` |
| 加密（加密方式） | `SSL`（另一个选项是 STARTTLS，163 用 465 时选 SSL） |
| 账号（SMTP 账号） | 你的完整邮箱地址，如 `you@163.com` |
| 授权码（SMTP 授权码） | 第 4 步那 16 位字符 |

收件人不在这一组：在它上面的分组「发信」里的「收件人邮箱」，填 1–3 个自己的地址，多个用逗号分隔。**不填收件人就不会发信**，状态条会显示「未配置邮件通道」。

> 忘了/被风控了：回到同一个页面「删除」旧授权密码再「新增」一个，然后把后台的授权码换掉，点「发送测试邮件」验证。
> 没有 163 账号也能先用别的 SMTP：把主机/端口/加密方式改成对应服务商的值即可。

### 5. 起服务并设成开机自启

```bash
cd /opt/weekly-review
sudo -u weekly npm run build         # 上线前自检：语法 / CSP / emoji / 配色 / 图标库

sudo cp deploy/weekly-review.service /etc/systemd/system/
sudo nano /etc/systemd/system/weekly-review.service   # 把 ExecStart 的 node 路径改成 `which node` 的结果
grep ExecStart /etc/systemd/system/weekly-review.service   # 核对一眼，见下面的常见坑
sudo systemctl daemon-reload
sudo systemctl enable --now weekly-review
systemctl status weekly-review
curl -s localhost:1366/api/v1/health    # 期望 {"code":0,"data":{"ok":true,"db":"ok",...}}
```

三个会让这一步失败的坑，按出现频率排：

| 现象 | 原因 | 修法 |
|---|---|---|
| `status=failed`，日志 `Failed to set up mount namespacing: No such file or directory` | unit 里 `ReadWritePaths=/opt/weekly-review/data`，但 `data/` 目录不存在。`ProtectSystem=strict` 下这个路径必须提前建好 | `sudo -u weekly mkdir -p /opt/weekly-review/data` 后重试 |
| `status=203/EXEC` | `ExecStart` 里的 node 路径不存在（nodesource 装在 `/usr/bin/node`，unit 默认写的是 `/usr/local/bin/node`） | 用 `grep ExecStart` 核对，改成 `which node` 的输出 |
| `status=failed`，日志 `file is not a database` 或 `BASE_URL 必须配置` | 库文件坏了 / `.env` 没配好 | 库坏了走第三节的恢复；配置错了改 `.env` 后 `systemctl restart` |

`npm run build` 是静态自检，不打包，不写 `web/` 之外的任何东西。它**红着不修就别上线**：红说明代码里有违反项目约定（emoji 当图标、图标名不在许可清单、配色越界）的地方，改完再跑。退出码非 0 时 `web/build.json` 不会更新，但服务仍然能起来（实测过），所以别指望"能打开就是没问题"。

### 6. 配 HTTPS 反代（Caddy）

三条前置条件，缺一条证书就签不下来（这是"站点打不开"最常见的原因）：

1. **域名已经解析到这台机器**：`ping 你的域名` 必须返回本机公网 IP。DNS 还没生效时 Caddy 会一直重试签发证书，浏览器看到的是超时或证书错误。
2. **80 与 443 端口对公网开放**：`sudo ufw allow 80,443/tcp`；有云安全组的，在控制台放行同样两个端口。Caddy 签发证书要用 80 做 HTTP 校验。
3. **1366 端口不要对公网开放**：程序监听 `0.0.0.0:1366`，直连 1366 会绕过 HTTPS，填写链接里的 token 明文过网。`sudo ufw deny 1366`，或安全组里只放行 80/443。

推荐方式（写进 Caddyfile，开机自启、证书自动续期）：

```bash
sudo apt install -y caddy
sudo nano /etc/caddy/Caddyfile
```

把文件内容整个换成下面两行（`你的域名` 换成真实域名，不要带 `https://`）：

```
你的域名 {
    reverse_proxy 127.0.0.1:1366
}
```

```bash
sudo caddy validate --config /etc/caddy/Caddyfile   # 先验语法
sudo systemctl reload caddy
sudo systemctl status caddy                         # 应为 active (running)
curl -s https://你的域名/api/v1/health              # 期望 {"code":0,...}
```

临时验证方式（只是先看看证书能不能签下来，不要当生产用）：

```bash
sudo systemctl stop caddy          # 必须先停，否则 80/443 被占，报 address already in use
sudo caddy reverse-proxy --from 你的域名 --to 127.0.0.1:1366
# Ctrl-C 就断，重启机器也不会自己起来。验证完记得 systemctl start caddy
```

nginx 也满足要求，但要自己签证书，且必须透传这两个头：

```nginx
server {
    listen 443 ssl;
    server_name 你的域名;
    location / {
        proxy_pass http://127.0.0.1:1366;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto $scheme;
    }
}
```

Caddy / nginx 默认都会透传 `X-Forwarded-Proto`，程序已 `trust proxy`，配合 `COOKIE_SECURE=true` 才能下发 Secure cookie。
**生产必须 HTTPS**：填写链接的 token 在 URL 里，走明文 http 等于把链接广播出去。

---

## 二、第一次使用

1. 打开 `https://你的域名/admin` → 显示「首次设置密码」→ 设一个 ≥12 位的密码（设完直接进设置页，不用再登一次）
2. 填 SMTP 五项 + 收件人（1–3 个自己的地址）→ 保存 → 授权码显示成 `••••••1234`
3. 点「发送测试邮件」→ 检查收件箱（**进垃圾箱也要记下来，属于 PRD R1**）
4. 点「立即发送本周邮件」→ 收到含 `/f/<43位token>` 的链接
5. 打开链接填一遍 → 提交 → 打开站点根路径看趋势页

后台所有写接口都要求 `Origin` 同源（CSRF 防线之一）。用 curl 手工调时记得带：

```bash
curl -X POST https://你的域名/api/v1/admin/mail/test \
  -H 'Content-Type: application/json' -H 'Origin: https://你的域名' \
  -b 'wr_session=...' -d '{}'
```

---

## 三、备份与恢复

数据库是 WAL 模式（三个文件 `app.db` / `app.db-wal` / `app.db-shm`）。
**`cp app.db` 会得到坏备份**——缺 WAL 里未落盘的最新提交。只用下面两条路：

```bash
# 自动：每天配置时区的 03:00，程序内 db.backup()，保留最近 14 个日备份 + 每月 1 号各一个
# 手工（可以和服务同时跑，不用停服）：
cd /opt/weekly-review && sudo -u weekly npm run backup
```

### 恢复（5 条命令 + 1 条验证）

```bash
sudo systemctl stop weekly-review
cd /opt/weekly-review
sudo mv data/app.db data/app.db.broken.$(date +%s)
sudo rm -f data/app.db-wal data/app.db-shm      # 关键：残留 WAL 会与恢复的文件错配
sudo cp data/backup/app-20261120.db data/app.db
sudo chown weekly:weekly data/app.db
sudo systemctl start weekly-review
curl -s localhost:1366/api/v1/health
```

恢复后验证三步：后台能登录 → 趋势页能看到历史记录 → 发一封测试邮件。

### 备份范围（缺一样都算没备份）

| 项 | 位置 | 谁备 |
|---|---|---|
| 数据库 | `data/app.db` | 程序自动 + `npm run backup` |
| 163 授权码与全部配置 | `.env`（含密钥，**手工复制，不要放进 backup 目录**） | 手工 |
| 会话密钥 | `data/keys/session.key` | 手工（丢了只是让所有人重新登录） |
| 题库 | 在数据库里 | 随库 |
| systemd unit | `deploy/weekly-review.service` | 在仓库里 |
| 前端产物 | `web/` | 在仓库里 |

异地备份（可选，本期不做自动化）：自己加一条 cron

```bash
rsync -az /opt/weekly-review/data/backup/ user@另一台机器:/backup/weekly-review/
```

### 删数据

本期不提供删除界面（PRD 未要求）。手工：

```bash
sudo -u weekly sqlite3 data/app.db "DELETE FROM weeks WHERE iso_year = 2026;"
```

---

## 四、日常运维

```bash
journalctl -u weekly-review -f          # 跟日志（单行 JSON）
journalctl -u weekly-review -p err      # 只看错误
journalctl -u weekly-review --since "1 hour ago"
```

日志只写 stdout，journald 轮转。建议 `/etc/systemd/journald.conf` 加：

```
SystemMaxUse=200M
MaxRetentionSec=30day
```

**时间同步必须开**（`systemd-timesyncd` 或 `chrony`）。时钟漂移 10 分钟 = 邮件晚 10 分钟，时区算得再准也没用。

改设置项：大部分即时生效（保存后立刻重新判定一次）。端口/数据目录/日志级别改 `.env` 后 `sudo systemctl restart weekly-review`。

---

## 五、本地开发

```bash
cp .env.example .env      # 把 BASE_URL 改成 http://localhost:1366，COOKIE_SECURE=false
npm ci
npm run build             # 五项静态自检，不打包
npm test                  # node --test：iso-week / clock / scoring / trends / submit
npm run smoke             # 起一个临时实例，跑 18 条端到端断言
npm start
```

`npm run smoke` 用的是临时 `DATA_DIR`（`mkdtemp`），不会碰你 `./data` 里的真实数据。

---

## 六、已知取舍（照 SPEC 抄下来，避免后来者反复问）

| 项 | 取舍 |
|---|---|
| 登录限流 | 按「连续错 5 次锁 15 分钟」落库计数，**不做 IP 维度**。单用户从多个网络登，IP 维度只会把自己锁在门外 |
| CSRF | 不加 token，靠 `SameSite=Strict` + 强制 JSON 请求体 + Origin 校验三条。**任何一条被放宽就必须补 token** |
| 链接 token | 库里只存 `sha256(token)`。提醒复用主信同一个 token 靠进程内缓存；进程重启后提醒会换新 token（旧链接失效），这是"只存哈希"的必然代价 |
| 补发窗口 | 主信 24 小时、提醒 6 小时，只补当前这一周，历史周永不补 |
| 备份异地 | 不做自动化，README 给一条 rsync 命令 |
| 数据库加密 | 不做。交给 VPS 磁盘加密 |
| 缓存 | 没有 Redis、没有内存缓存。数据量下"查询即计算"更简单 |
