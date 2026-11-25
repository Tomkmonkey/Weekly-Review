#!/usr/bin/env node
// 手工备份（npm run backup）。可以与正在运行的服务并存：db.backup() 是 SQLite 在线备份。
import path from 'node:path'
import { getConfig } from '../server/config.js'
import { openDatabase, closeDatabase } from '../server/db/open.js'
import { runBackup, list } from '../server/store/backup.js'
import { localNow } from '../server/domain/clock.js'
import { getAll } from '../server/store/settings.js'

function die(msg) {
  process.stderr.write(`${msg}\n`)
  process.exit(1)
}

let cfg
try {
  cfg = getConfig()
} catch (e) {
  die(`配置有误：${e.message}`)
}

openDatabase({ dataDir: cfg.dataDir, filename: 'app.db' })
try {
  const ln = localNow(getAll().timezone)
  const dateKey = `${ln.y}${String(ln.mo).padStart(2, '0')}${String(ln.d).padStart(2, '0')}`
  const r = await runBackup({ dir: cfg.backupDir, dateKey })
  if (!r.ok) die(`备份失败：${r.error}`)
  process.stdout.write(
    `${JSON.stringify({ ok: true, file: path.basename(r.path), size: r.size, weeks: r.weeks, removed: r.removed }, null, 2)}\n`,
  )
  process.stdout.write(`现有备份：\n${list(cfg.backupDir).map((f) => `  ${f.name}  ${f.size}B`).join('\n')}\n`)
} catch (e) {
  die(`备份失败：${e.message}`)
} finally {
  closeDatabase()
}
