// mail_log 表。smtp_code / smtp_response 必须原样留住（AC-14：用户要靠它搜原因）。
import { getDb } from '../db/open.js'

export function add({ weekId, kind, to, subject, ok, smtpCode, smtpResponse }, now = Date.now()) {
  return getDb()
    .prepare(
      `INSERT INTO mail_log (week_id, kind, to_addr, subject, ok, smtp_code, smtp_response, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      weekId ?? null,
      kind,
      to,
      String(subject ?? '').slice(0, 200),
      ok ? 1 : 0,
      smtpCode ? String(smtpCode).slice(0, 40) : null,
      smtpResponse ? String(smtpResponse).slice(0, 500) : null,
      now,
    ).lastInsertRowid
}

export function recent(limit = 30) {
  return getDb()
    .prepare(
      `SELECT m.id, m.kind, m.to_addr, m.subject, m.ok, m.smtp_code, m.created_at,
              w.iso_year, w.iso_week
         FROM mail_log m LEFT JOIN weeks w ON w.id = m.week_id
        ORDER BY m.created_at DESC, m.id DESC LIMIT ?`,
    )
    .all(limit)
}

export function lastResult() {
  const row = getDb()
    .prepare('SELECT ok, kind, smtp_code, created_at FROM mail_log ORDER BY created_at DESC, id DESC LIMIT 1')
    .get()
  return row ?? null
}

// 末尾连续失败条数（R2：>= 2 时后台顶部要醒目提示）
export function consecutiveFailures(limit = 20) {
  const rows = getDb()
    .prepare('SELECT ok FROM mail_log ORDER BY created_at DESC, id DESC LIMIT ?')
    .all(limit)
  let n = 0
  for (const r of rows) {
    if (r.ok === 1) break
    n += 1
  }
  return n
}
