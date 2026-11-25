# 备份恢复演练记录

| 项 | 值 |
|---|---|
| 演练时间 | 2026-11-23 22:32–22:37（本机时钟，UTC+1）；配置时区 Asia/Shanghai 下为 2026-11-24 05:32 |
| 演练机器 | Windows 11 + Node v22.22.2（本机只用于验证脚本逻辑，生产目标是 Linux VPS） |
| 演练库 | `data-dev/app.db`（演示库，11 周记录），全程未触碰 `data/` |
| 被测版本 | weekly-review 1.0.0，`package.json` 与 `package-lock.json` 一致 |
| 结论 | **通过**。备份可用、README 恢复步骤可执行、恢复后数据逐项一致 |
| 责任人 | 卜宕机 |

---

## 0. 为什么不能在 Windows 上宣称"生产验证过了"

本机不是 Linux，以下四项**没有**在本机验证，只做了静态核对，不能算作生产验证：

- systemd 的 `ProtectSystem=strict` / `ReadWritePaths` 权限行为
- `chown weekly:weekly` 的实际效果
- journald 日志轮转
- Caddy 证书签发

能在本机验证的是**脚本逻辑与数据正确性**（备份、恢复、校验、启动失败行为），这部分全部真跑，输出贴在下面。

---

## 1. 基线（破坏前）

```bash
node -e "const D=require('better-sqlite3');const db=new D('data-dev/app.db',{readonly:true});..."
```

```json
{"weeks":11,"answers":120,"reflections":10,"events":2,"settings":21,"week47_answers":12}
```

最新已填周：`{"iso_year":2026,"iso_week":47,"score":9,"max_score":12}`。
另记：`PRAGMA user_version = 1`，`questions = 12` 条，`timezone = Asia/Shanghai`。

基线这一份是从运行中的库用 `db.backup()` 打出来的（44 ms），**不是 `cp`**——原因见第 6 节反例 A。

## 2. 造备份

```bash
export BASE_URL=https://review.example.com DATA_DIR=./data-dev NODE_ENV=production
npm run backup
```

```json
{
  "ok": true,
  "file": "app-20261124.db",
  "size": 110592,
  "weeks": 11,
  "removed": []
}
```

| 指标 | 实测值 |
|---|---|
| 备份耗时（含 npm 启动开销） | **1 145 ms** |
| `db.backup()` 本身 | 44 ms |
| 备份文件大小 | **110 592 B（108 KB）** |
| 备份内 `weeks` 条数 | 11（与生产一致） |
| 退出码 | 0 |

文件名日期是 `20261124` 而不是当前本机日期 23 号，这是**正确**的：命名取的是 `settings.timezone`（Asia/Shanghai，UTC+8）的本地日期，当时上海已是 24 日凌晨 5 点。备份时间点跟随业务时区，不跟随机器的时区。

另一条必须成立的路：手工备份在**裸 shell**（不导任何环境变量）下也能跑，因为 `config.js` 会自己读项目根的 `.env`。实测：

```bash
env -u BASE_URL -u DATA_DIR -u NODE_ENV npm run backup   # exit=0，输出同上
```

这对应 README 的 `sudo -u weekly npm run backup`——用户在 SSH 里直接敲，环境变量是空的，能跑才算真的能跑。

## 3. 故意破坏

演练在独立目录 `data-dev/drill/` 里做，避免影响别人正在演示的库。

```bash
node -e "... DELETE FROM weeks WHERE iso_year=2026 AND iso_week IN (45,46,47) ..."
```

```
删除了 3 周（45/46/47）
破坏后： {"weeks":8,"answers":84,"reflections":7,"week47_answers":0,"latest":{"iso_week":44,"score":9}}
```

`answers` 从 120 掉到 84（3×12），`reflections` 从 10 掉到 7，趋势页最新一周从 47 退到 44 —— 事故形态成立。

## 4. 按 README 恢复

README 第三节原文（Linux 命令）照搬到演练目录执行：

```bash
# 生产命令                          # 演练时实际执行的
sudo systemctl stop weekly-review   # 演练无 systemd，跳过
cd /opt/weekly-review               # 已在项目根
sudo mv data/app.db data/app.db.broken.$(date +%s)      # -> data-dev/drill/app.db.broken.1795469630
sudo rm -f data/app.db-wal data/app.db-shm              # -> data-dev/drill/app.db-wal / -shm
sudo cp data/backup/app-20261124.db data/app.db         # -> data-dev/drill/backup/app-20261124.db
sudo chown weekly:weekly data/app.db                    # Windows 无此步
sudo systemctl start weekly-review                      # 见第 5 节，用 node 直接起
curl -s localhost:3000/api/v1/health
```

```
[1] mv 旧库完成
[2] 删除残留 WAL/SHM 完成
[3] cp 备份回主库完成
恢复命令耗时=846ms
```

**结论：README 的恢复步骤可执行，没有一步是假的。** 唯一需要改的是第 5 节里那条 `cp` 的硬编码日期（新装用户没有 `app-20261120.db` 这个文件），已在 README 里换成自动取最新一个。

## 5. 恢复后校验

| 校验项 | 基线 | 恢复后 | 结果 |
|---|---|---|---|
| `weeks` 条数 | 11 | 11 | 一致 |
| `answers` 行数 | 120 | 120 | 一致 |
| `reflections` 行数 | 10 | 10 | 一致 |
| `settings` 行数 | 21 | 21 | 一致 |
| 第 47 周 answers 行数 | 12 | 12 | 一致 |
| 最新已填周 score | 9 / 12 | 9 / 12 | 一致 |
| `PRAGMA integrity_check` | ok | ok | 通过 |

只验数据库文件还不够——**要验"应用能把这库用起来"**。用恢复后的目录起一个实例（端口 3199）：

```
health 200，耗时(从 spawn 到 200) = 407 ms
body: {"code":0,"data":{"ok":true,"db":"ok","version":"1.0.0"},"message":""}
trends?range=all  status 200
submitted_weeks = 10 | expected_weeks = 10 | submit_rate = 1
weekly 点数 = 11 | monthly = 12 | laws = 4
weekly 最后 3 点 = [...{"iso_week":46,"score":9},{"iso_week":47,"score":9},null]
GET /weeks/2026/47 status 200 | score = 9 / 12
根路径状态 200 content-type text/html; charset=utf-8
```

趋势页 11 个点、第 47 周 9/12 —— **README 说的"趋势页能看到历史记录"实测成立**。

## 6. 两个反例（证明 README 那两句警告不是摆设）

### 反例 A：`cp app.db` 得到的是坏备份

```
-rw-r--r-- 1 ikun 197609    4096 Nov 23 22:17 data-dev/app.db
-rw-r--r-- 1 ikun 197609 2303112 Nov 23 22:34 data-dev/app.db-wal
cp data-dev/app.db data-dev/drill/cp-only.db   # 只拷主文件，不拷 WAL
打开失败: no such table: weeks
```

主文件只有 4 KB，全部数据还在 2.2 MB 的 `-wal` 里。拷出来的文件"能打开、不是空的、大小正常"，但**一张表都没有**。这就是"看起来有备份，实际没有"。

### 反例 B：恢复时忘记 `rm -f app.db-wal app.db-shm`，数据仍然是丢的，且不报错

```
# 先造一个"进程被 kill 掉、WAL 里留着未落盘提交"的现场
WAL 大小 = 53592
进程正常关闭后 weeks = 8

# 然后：只 cp 备份回 app.db，残留 WAL 留着不动
打开成功，weeks = 8
integrity_check = ok
```

**这是本次演练最值得记下的一条**：残留 WAL 会让恢复后的库"打开成功、`integrity_check` 说 ok、服务正常起来"，但 3 周数据依然是丢的。没有报错，没有告警，只有你把数字数一遍才发现。所以 README 里那句"关键：残留 WAL 会与恢复的文件错配"必须留在原地，不能被后来者当成啰嗦删掉。

## 7. 配置错误是否启动即炸（顺带验的）

README 与 `.env.example` 都宣称"缺失或格式不对，进程启动即退出"。实测四条：

| 场景 | 退出码 | stderr |
|---|---|---|
| 缺 `BASE_URL` | 1 | `BASE_URL 必须配置，例如 https://review.example.com（当前为空或不是 http(s):// 开头）` |
| `BASE_URL=review.example.com`（缺协议） | 1 | 同上 |
| `PORT=abc` | 1 | `PORT 必须是 1-65535 的整数，当前为 "abc"` |
| `SESSION_SECRET=short` | 1 | `SESSION_SECRET 长度必须 >= 32 字节；或留空让程序自动生成到 data/keys/session.key` |

再一条：把库文件写成垃圾内容后启动 → 退出码 1，stderr `{"ev":"startup.failed","err":"file is not a database"}`。
配合 `Restart=always`，这会把 `systemd` 拉进重启循环直到 `StartLimitBurst` 触发 failed —— 症状是"站点打不开、状态 failed"，不是"页面报错"。写进交付说明书的排查表了。

## 8. 备份目录的一个已知瑕疵（记下，供后端决定要不要修）

一次 `npm run backup` 后，备份目录里是三个文件：

```
app-20261124.db       110592 B
app-20261124.db-shm    32768 B
app-20261124.db-wal        0 B
```

原因是 `store/backup.js` 的 `verify()` 用 `new Database(file, {readonly:true})` 打开备份做条数校验，只读打开 WAL 库会顺手生成 `-shm` / 空 `-wal`。`prune()` 只匹配 `^app-(\d{8})\.db$`，所以这两个旁文件**永远不会被清理**，每个日期各留 32 KB。

影响：不影响恢复（README 的 `cp` 只拷 `.db`），不影响 `backup_check`，只是备份目录会慢慢多出垃圾，`rsync` 异地时也会一起传过去。单用户场景下一年约 12 MB。属于清理问题，不是数据安全问题，未擅自改后端代码，已报给后端与主理人。

## 9. 实测 RPO / RTO

| 指标 | 设计值（SPEC §9.3） | 本次实测 | 说明 |
|---|---|---|---|
| RPO | 24 小时 | 24 小时（机制决定：每天 03:00 一次 `db.backup()`） | 本次只跑了一次手工备份，没有跨越 24 小时观察自动任务，**自动调度未做长时观察** |
| RTO（机器时间） | ≤ 15 分钟 | **1.25 秒**（恢复命令 846 ms + 起到 health 200 407 ms） | 不含人工操作时间 |
| RTO（含人工） | ≤ 15 分钟 | 估 **3–5 分钟**（6 条命令，其中 `cp` 与 `chown` 是打字时间） | 本次由脚本执行，人工耗时未实测 |

**RPO 的实话**：真正的 RPO 取决于"最后一次成功备份"距今多久。备份文件在 `data/backup/app-YYYYMMDD.db`，掉数据前先 `ls -l data/backup/` 看一眼最新一份是什么时候的——那份之后填的内容就没了。这句话原样写进 `DELIVERY.md` 了。

## 10. 下次什么时候再练

- 每季度一次；
- 任何一次改表结构（`migrate.js` 里加版本）之后必须补一次；
- 换 VPS 或换部署方式之后必须补一次。

演练记录写在本文件，不要另开新文件——同一份记录连续追加，才看得出"是不是真的每季度做了"。
