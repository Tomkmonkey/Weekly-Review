// questions 表。题库只可改题干或停用，不可删除（PRD §4.4）。
import { getDb } from '../db/open.js'

const LAW_ORDER = "CASE law WHEN 'L1' THEN 1 WHEN 'L2' THEN 2 WHEN 'L3' THEN 3 ELSE 4 END"

export function list() {
  return getDb()
    .prepare(
      `SELECT q.id, q.law, q.seq, q.text, q.enabled, q.updated_at,
              (SELECT COUNT(*) FROM answers a WHERE a.question_id = q.id) AS answered_count
         FROM questions q
        ORDER BY ${LAW_ORDER}, q.seq`,
    )
    .all()
}

export function enabledList() {
  return getDb()
    .prepare(`SELECT id, law, seq, text FROM questions WHERE enabled = 1 ORDER BY ${LAW_ORDER}, seq`)
    .all()
}

export function getById(id) {
  return getDb().prepare('SELECT id, law, seq, text, enabled, updated_at FROM questions WHERE id = ?').get(id) ?? null
}

export function countEnabled() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM questions WHERE enabled = 1').get().n
}

// scale_max 的唯一来源：题库总题数（含已停用题）。停用不改它，见 SPEC §4.3 口径表。
export function countAll() {
  return getDb().prepare('SELECT COUNT(*) AS n FROM questions').get().n
}

export function update(id, { text, enabled }, now = Date.now()) {
  const db = getDb()
  if (text !== undefined) {
    db.prepare('UPDATE questions SET text = ?, updated_at = ? WHERE id = ?').run(text, now, id)
  }
  if (enabled !== undefined) {
    db.prepare('UPDATE questions SET enabled = ?, updated_at = ? WHERE id = ?').run(enabled, now, id)
  }
  return getById(id)
}
