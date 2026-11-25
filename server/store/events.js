// events 表。detail 里绝不放 token / 密码（SPEC §3.2）。
import { getDb } from '../db/open.js'

export function add(kind, weekId, detail, now = Date.now()) {
  getDb()
    .prepare('INSERT INTO events (kind, week_id, detail, created_at) VALUES (?, ?, ?, ?)')
    .run(kind, weekId ?? null, detail === undefined ? null : String(detail).slice(0, 500), now)
}

// 同一 token 每 6 小时最多一条 link_opened（A1 去重）
export function lastOfKind(weekId, kind) {
  return (
    getDb()
      .prepare('SELECT id, created_at FROM events WHERE week_id = ? AND kind = ? ORDER BY created_at DESC LIMIT 1')
      .get(weekId, kind) ?? null
  )
}

// 漏发原因只记一次，避免每 20 秒 tick 灌一条
export function hasSkip(weekId, detail) {
  return (
    getDb()
      .prepare('SELECT 1 AS x FROM events WHERE week_id = ? AND kind = ? AND detail = ? LIMIT 1')
      .get(weekId, 'mail_skipped', detail) !== undefined
  )
}

export function recent(limit = 50) {
  return getDb()
    .prepare('SELECT id, kind, week_id, detail, created_at FROM events ORDER BY created_at DESC LIMIT ?')
    .all(limit)
}
