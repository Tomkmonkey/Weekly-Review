# 页面编排单 · 纯白极简周会系统 单用户 每周邮件问卷 填写页 趋势页 后台设置 工具型界面 中文

形态：**应用界面**　受众：**给自己/团队用（工具）**
配色：垂直行业 **无（通用）** → 取 **石板灰·浅色**
必备项按产品性质：**B2B SaaS**（垂直行业的必备项属于顾客侧，工具不适用）

**这个行业的惯例**：首屏要有真实界面；定价页必须存在

**这个行业别做**：假截图、只有「联系我们」没有价格

## 1 配色（直接照抄这九个槽）

```css
:root{
  --bg:#fafafa;
  --surface:#ffffff;
  --border:#e2e3e3;
  --ink:#1b1c1d;
  --muted:#696b6d;
  --accent:#728aa1;
  --accent-ink:#ffffff;
  --danger:#c32d28;
  --ring:#728aa1;
}
```

对比度自检（数据自带）：{"textOnBg": 16.35, "mutedOnBg": 5.13, "primaryFgOnPrimary": 5.06, "primaryOnBg": 4.85}

## 2 字号阶（八档，正文 17px 起，比例约 1.33）

```css
  --fs-small:13px;
  --fs-body-sm:15px;
  --fs-body:17px;
  --fs-lead:22px;
  --fs-h3:26px;
  --fs-h2:34px;
  --fs-h1:46px;
  --fs-display:61px;
```
行高：标题 1.05–1.15，正文 1.6–1.7。**字号只用这几档，不许出现 18/19/21。**

## 3 间距与容器

```css
:root{--space-1:4px;--space-2:8px;--space-3:12px;--space-4:16px;--space-6:24px;--space-8:32px;--space-12:48px;--space-18:72px;}
.wrap{max-width:1040px;margin:0 auto;padding:0 var(--space-6)}

@media (min-width:1280px){ .wrap{max-width:1200px} }
```
节内 48px，节间 **72 与 112 交替** —— 节奏差就是靠这个做出来的。

**容器宽必须随视口长**：≥1440 用 1200、1024–1439 用 1040、<768 用 100%+24px。
只写一个 640 左右的小容器，在 1440 屏上就是中间一条窄带、两侧各空 200px——
这是「看起来没做完」最常见的原因。**必须有一条 `@media (min-width:1280px)` 的规则。**

## 4 逐节编排（照这个顺序，不许加卡片网格）

| # | 版式 | 这一屏写什么 | 行业必备项 | 节间距 |
|:--:|---|---|---|---|
| 1 | 底部 Tab 外壳（`app-shell-tab`） | 首屏外壳：导航在哪、当前在哪、主操作是什么 | 一句话价值 | 112px |
| 2 | 列表 + 详情（`list-detail`） | 列表 + 详情：一屏看多条的密度 | 产品截图 | 72px |
| 3 | 密集表格（`table-dense`） | 密集表格：可排序、可筛选、行内有操作 | 能力清单 | 112px |
| 4 | 设置页（`settings-page`） | 设置：分组、开关、危险区单独放 | 定价 | 72px |
| 5 | 空态页（`empty-state`） | 空态：没有数据时给下一步，不要只写「暂无」 | 客户案例 | 112px |

## 5 图片怎么处理

- 首屏**必须有视觉**：真实照片最好；拿不到就用内联 SVG 插画，**不要留灰块**。
- 正文每 2–3 节插一张图，**裁切比例统一**（如全部 4:3 或 3:2）。
- 所有图片位置在交付说明里列成清单：`第 N 张 → 换成什么内容的照片`。

## 6 照哪份改

`templates/prototype/example-team-tool.html` —— 应用界面的下限。

**做完跑**：`visual_metrics_check` / `design_presence` / `layout_variety` / `visual_align`。
