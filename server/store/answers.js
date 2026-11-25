// answers 表。值 0/1 + 题干快照（AC-13：改题干不影响历史）。
import { getDb } from '../db/open.js'

export function deleteByWeek(weekId) {
  return getDb().prepare('DELETE FROM answers WHERE week_id = ?').run(weekId).changes
}

export function insertMany(weekId, rows) {
  const stmt = getDb().prepare(
    'INSERT INTO answers (week_id, question_id, value, text_snapshot, law, seq) VALUES (?, ?, ?, ?, ?, ?)',
  )
  for (const r of rows) stmt.run(weekId, r.id, r.value, r.text, r.law, r.seq)
  return rows.length
}

export function listByWeek(weekId) {
  return getDb()
    .prepare('SELECT question_id, law, seq, value, text_snapshot FROM answers WHERE week_id = ? ORDER BY law, seq')
    .all(weekId)
}

// 趋势页用：已提交周的定律作答行（含 week_start 便于按区间过滤）
export function lawRowsForTrends() {
  return getDb()
    .prepare(
      `SELECT w.week_start AS week_start, a.law AS law, a.value AS value
         FROM answers a JOIN weeks w ON w.id = a.week_id
        WHERE w.submitted_at IS NOT NULL
        ORDER BY w.week_start`,
    )
    .all()
}
