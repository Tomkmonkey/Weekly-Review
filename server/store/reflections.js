// reflections 表。f4 允许 NULL：空串在接口层归一成 NULL（PRD §4.3），不写空字符串。
import { getDb } from '../db/open.js'

export function upsert(weekId, { f1, f2, f3, f4 }, now = Date.now()) {
  getDb()
    .prepare(
      `INSERT INTO reflections (week_id, f1, f2, f3, f4, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(week_id) DO UPDATE SET
         f1 = excluded.f1, f2 = excluded.f2, f3 = excluded.f3, f4 = excluded.f4,
         updated_at = excluded.updated_at`,
    )
    .run(weekId, f1, f2, f3, f4 ?? null, now, now)
}

export function get(weekId) {
  return getDb().prepare('SELECT f1, f2, f3, f4 FROM reflections WHERE week_id = ?').get(weekId) ?? null
}
