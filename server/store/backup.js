// 在线备份（SPEC §3.6 / §9.3）。WAL 模式下唯一安全的备份方式：db.backup()。
// 禁止 cp app.db（会缺 WAL 里的最新提交）。
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'
import { getDb } from '../db/open.js'

const NAME_RE = /^app-(\d{8})\.db$/

export function list(dir) {
  if (!fs.existsSync(dir)) return []
  return fs
    .readdirSync(dir)
    .filter((f) => NAME_RE.test(f))
    .sort()
    .map((f) => {
      const p = path.join(dir, f)
      const st = fs.statSync(p)
      return { name: f, path: p, size: st.size, mtimeMs: st.mtimeMs }
    })
}

// 保留：最近 14 个日备份 + 每月 1 号各一个
export function prune(dir, keepDaily = 14) {
  const files = list(dir)
  const monthly = files.filter((f) => f.name.endsWith('01.db'))
  const daily = files.filter((f) => !f.name.endsWith('01.db')).slice(-keepDaily)
  const keep = new Set([...monthly, ...daily].map((f) => f.name))
  const removed = []
  for (const f of files) {
    if (keep.has(f.name)) continue
    try {
      fs.unlinkSync(f.path)
      removed.push(f.name)
    } catch {
      // 删不掉不影响本次备份
    }
  }
  return removed
}

function verify(file) {
  const db = new Database(file, { readonly: true, fileMustExist: true })
  try {
    return db.prepare('SELECT COUNT(*) AS n FROM weeks').get().n
  } finally {
    db.close()
  }
}

// dateKey: 配置时区下的本地日期 'YYYYMMDD'
export async function runBackup({ dir, dateKey, keepDaily = 14 }) {
  fs.mkdirSync(dir, { recursive: true })
  const dest = path.join(dir, `app-${dateKey}.db`)
  try {
    await getDb().backup(dest)
    const weeks = verify(dest)
    const size = fs.statSync(dest).size
    const removed = prune(dir, keepDaily)
    return { ok: true, path: dest, size, weeks, removed }
  } catch (e) {
    return { ok: false, path: dest, error: e.message }
  }
}
