// PRAGMA user_version 迁移（SPEC §10.3）。
// 未知/超前版本 → 拒绝启动；有变更 → 迁移前先自动备份一次。
import fs from 'node:fs'
import path from 'node:path'
import { log } from '../log.js'

const HERE = new URL('.', import.meta.url)
const readSql = (name) => fs.readFileSync(new URL(name, HERE), 'utf8')

// v1 = SPEC §3.2 全部 DDL + 12 题种子 + settings 默认值
const MIGRATIONS = [
  {
    v: 1,
    apply(db) {
      // schema.sql 含 PRAGMA journal_mode，不能在事务里跑，故本步不用事务包裹。
      // 语句本身全是 IF NOT EXISTS，重复执行安全。
      db.exec(readSql('schema.sql'))
      db.exec(readSql('seed-questions.sql'))
    },
  },
]

export const LATEST_VERSION = MIGRATIONS[MIGRATIONS.length - 1].v

function stamp() {
  const d = new Date()
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}`
}

export function currentVersion(db) {
  const v = db.pragma('user_version', { simple: true })
  return Number(v) || 0
}

export async function migrate(db, { backupDir } = {}) {
  const cur = currentVersion(db)
  if (cur > LATEST_VERSION) {
    throw new Error(
      `数据库由更新版本的程序创建（库 user_version=${cur}，本程序最高支持 ${LATEST_VERSION}）。` +
        '请升级程序，或从备份恢复。',
    )
  }
  const pending = MIGRATIONS.filter((m) => m.v > cur)
  if (pending.length === 0) return { from: cur, to: cur, applied: 0 }

  // 不可逆操作前强制备份（SPEC §10.3）
  if (cur > 0 && backupDir) {
    try {
      const dest = path.join(backupDir, `pre-migrate-v${cur}-${stamp()}.db`)
      await db.backup(dest)
      log.info('migrate.backup_ok', { from: cur, dest })
    } catch (e) {
      throw new Error(`迁移前备份失败，已中止迁移：${e.message}`)
    }
  }

  for (const m of pending) {
    m.apply(db)
    db.pragma(`user_version = ${m.v}`)
    log.info('migrate.applied', { version: m.v })
  }
  return { from: cur, to: LATEST_VERSION, applied: pending.length }
}
