# PROJECT_STATE — 周会系统（Weekly Review）

**目标**：每周一封邮件，点链接填一份《掌控习惯》四定律问卷，数据沉成周/月/年趋势。
**档位**：全团 ｜ **形态**：系统模式 ｜ **开始**：2026-11-23 ｜ **交付**：2026-11-23

## 当前阶段
Phase 5 — 已交付（Go）。19 条 AC 全部取证，备份演练通过，交付卡已出。

## 已完成（只列路径）
- `.design/DECISIONS.md` / `PRD.md` / `SPEC.md`（1822 行）/ `DESIGN.md`（887 行）/ `design-tokens.json` / `tokens.css` / `review_static.py`
- `server/` — 18 个端点 + 调度器 + SQLite(WAL) + scrypt 鉴权 + 原子发信占位
- `web/` — 三页（填写 / 趋势 / 后台），19 个静态文件，零依赖零 CDN
- `scripts/` — build.mjs / smoke.mjs / backup.mjs；`test/` — 54 条单测
- `deploy/weekly-review.service` / `.env.example` / `README.md`（292 行）
- `DELIVERY.md` — 交付卡（用户入口）
- `evidence/` — 21 个 AC 证据 + `VERDICT.md`（Go 裁决）+ `backup-drill.md`

## 验收数字
| 项 | 结果 |
|---|---|
| npm test | 54/54 |
| npm run smoke | 22/22 |
| npm run build | 通过（5 项 + 图标 7 条 + 许可）|
| review_static | 0 FAIL / 1 WARN（D14 token 命名，已登记豁免）|
| 浏览器实测 | 375 / 1440 无横向溢出、按钮等宽、文字不裁 |

## 已知取舍 / 交付后待用户确认
1. 真发信未测（无 163 授权码）→ 用户部署后点「发送测试邮件」验证。
2. systemd / Caddy 未实机跑（本机 Windows）→ 部署后确认开机自启与证书签发。
3. 调度器未等到真实周一 08:00 → 下一周期确认定时发信。
4. 库里只存 token 哈希 → 进程重启后周中提醒链接会换新。
5. 库内 settings.smtp_pass 明文存储（SPEC 只约束不出现在响应/DOM/日志）。

## 下一步（≤3，均为用户侧动作）
1. 照 README 六步部署，改对 `.env` 的 `BASE_URL`。
2. 生成 163 客户端授权码，在 `/admin` 填入并发测试邮件。
3. 下一个周一确认定时发信与收信。

## 团队状态
后端 / 前端 / 设计 / 架构 / QA / 运维的成员任务均已结束；QA 与运维因平台频率限制（429）中断，其已产出证据保留，裁决与交付卡由交付总监汇编。
