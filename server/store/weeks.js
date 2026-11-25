// weeks 表：占位（claim）、发信状态、提交事务。全项目唯一允许写 weeks 的地方。
import { createHash } from 'node:crypto'
import { getDb } from '../db/open.js'
import * as answersStore from './answers.js'
import * as reflectionsStore from './reflections.js'
import * as eventsStore from './events.js'

export function sha256Hex(s) {
  return createHash('sha256').update(String(s)).digest('hex')
}

export function ensureWeekRow({ iso_year, iso_week, week_start }, now = Date.now()) {
  const db = getDb()
  db.prepare(
    `INSERT OR IGNORE INTO weeks (iso_year, iso_week, week_start, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?)`,
  ).run(iso_year, iso_week, week_start, now, now)
  return findByIso(iso_year, iso_week)
}

export function findByIso(iso_year, iso_week) {
  return getDb().prepare('SELECT * FROM weeks WHERE iso_year = ? AND iso_week = ?').get(iso_year, iso_week) ?? null
}

export function findById(id) {
  return getDb().prepare('SELECT * FROM weeks WHERE id = ?').get(id) ?? null
}

// 唯一「未认证就能打到数据库」的入口（F2 的 ?token=、A1/A2 的路径 token）。
// 先用长度闸挡掉明显非法的串，再去查表：正常 token 是 32 字节 base64url = 43 字符。
export function findByToken(token) {
  const t = typeof token === 'string' ? token : ''
  if (t.length === 0 || t.length > 100) return null
  return getDb().prepare('SELECT * FROM weeks WHERE token_hash = ?').get(sha256Hex(t)) ?? null
}

export function allForTrends() {
  return getDb()
    .prepare(
      `SELECT id, iso_year, iso_week, week_start, score, max_score, submitted_at, sent_at
         FROM weeks ORDER BY week_start`,
    )
    .all()
}

// 第一重进程内互斥在 dispatch.js；这里是第二重数据库级占位。
export function claimWeekly(iso_year, iso_week, now = Date.now()) {
  const info = getDb()
    .prepare(
      `UPDATE weeks
          SET send_claimed_at = ?, mail_attempts = mail_attempts + 1, updated_at = ?
        WHERE iso_year = ? AND iso_week = ?
          AND sent_at IS NULL
          AND send_claimed_at IS NULL`,
    )
    .run(now, now, iso_year, iso_week)
  return info.changes
}

export function markSent(id, { now, token, token_expires_at }) {
  getDb()
    .prepare(
      `UPDATE weeks
          SET sent_at = ?, send_claimed_at = NULL, token_hash = ?, token_expires_at = ?, updated_at = ?
        WHERE id = ?`,
    )
    .run(now, token === undefined ? null : sha256Hex(token), token_expires_at ?? null, now, id)
}

export function releaseClaim(id, now = Date.now()) {
  getDb().prepare('UPDATE weeks SET send_claimed_at = NULL, updated_at = ? WHERE id = ?').run(now, id)
}

export function resetSent(id, now = Date.now()) {
  // E3 的唯一「撤销已发」入口：清 sent_at 让占位判定重新成立
  getDb()
    .prepare('UPDATE weeks SET sent_at = NULL, send_claimed_at = NULL, updated_at = ? WHERE id = ?')
    .run(now, id)
}

export function claimReminder(id, now = Date.now()) {
  const info = getDb()
    .prepare(
      `UPDATE weeks
          SET reminder_claimed_at = ?, updated_at = ?
        WHERE id = ?
          AND reminder_sent_at IS NULL
          AND reminder_claimed_at IS NULL`,
    )
    .run(now, now, id)
  return info.changes
}

export function markReminderSent(id, now = Date.now()) {
  getDb()
    .prepare('UPDATE weeks SET reminder_sent_at = ?, reminder_claimed_at = NULL, updated_at = ? WHERE id = ?')
    .run(now, now, id)
}

// 提醒重发新 token 时用：只换 token_hash，绝不延长 token_expires_at（PRD #13 不追溯）
export function replaceToken(id, token, now = Date.now()) {
  getDb()
    .prepare('UPDATE weeks SET token_hash = ?, updated_at = ? WHERE id = ?')
    .run(sha256Hex(token), now, id)
}

export function releaseReminderClaim(id, now = Date.now()) {
  getDb().prepare('UPDATE weeks SET reminder_claimed_at = NULL, updated_at = ? WHERE id = ?').run(now, id)
}

export function resetReminderSent(id, now = Date.now()) {
  getDb()
    .prepare('UPDATE weeks SET reminder_sent_at = NULL, reminder_claimed_at = NULL, updated_at = ? WHERE id = ?')
    .run(now, id)
}

export function recoverOrphanClaims(thresholdMs, now = Date.now()) {
  return getDb()
    .prepare(
      `UPDATE weeks SET send_claimed_at = NULL, updated_at = ?
        WHERE sent_at IS NULL AND send_claimed_at IS NOT NULL AND send_claimed_at < ?`,
    )
    .run(now, thresholdMs).changes
}

export function recoverOrphanReminderClaims(thresholdMs, now = Date.now()) {
  return getDb()
    .prepare(
      `UPDATE weeks SET reminder_claimed_at = NULL, updated_at = ?
        WHERE reminder_sent_at IS NULL AND reminder_claimed_at IS NOT NULL AND reminder_claimed_at < ?`,
    )
    .run(now, thresholdMs).changes
}

// 覆盖提交：单事务，任何一步抛错整体回滚（SPEC §4.3 A2）。
// 子表的 SQL 仍写在 answers.js / reflections.js（一张表只在一处出现 SQL）。
export function submitWeek({ weekId, answers, reflections, score, max_score, now = Date.now() }) {
  const db = getDb()
  const tx = db.transaction(() => {
    answersStore.deleteByWeek(weekId)
    answersStore.insertMany(weekId, answers)
    reflectionsStore.upsert(weekId, reflections, now)

    const before = db.prepare('SELECT submitted_at FROM weeks WHERE id = ?').get(weekId)
    db.prepare(
      `UPDATE weeks
          SET submitted_at = ?, score = ?, max_score = ?, version = version + 1, updated_at = ?
        WHERE id = ?`,
    ).run(now, score, max_score, now, weekId)
    const after = db.prepare('SELECT submitted_at, version FROM weeks WHERE id = ?').get(weekId)

    eventsStore.add('form_submitted', weekId, `score=${score}/${max_score}`, now)
    return { submitted_at: after.submitted_at, version: after.version, overwritten: before.submitted_at !== null }
  })
  return tx()
}

export function listSubmittedInRange(fromStart, toStart) {
  return getDb()
    .prepare(
      `SELECT id, iso_year, iso_week, week_start, score, max_score, submitted_at
         FROM weeks
        WHERE submitted_at IS NOT NULL AND week_start >= ? AND week_start <= ?
        ORDER BY week_start`,
    )
    .all(fromStart, toStart)
}

export function previousSubmittedBefore(weekStart) {
  return (
    getDb()
      .prepare(
        `SELECT w.id, w.iso_year, w.iso_week, w.score, w.max_score, w.week_start, r.f3
           FROM weeks w LEFT JOIN reflections r ON r.week_id = w.id
          WHERE w.submitted_at IS NOT NULL AND w.week_start < ?
          ORDER BY w.week_start DESC LIMIT 1`,
      )
      .get(weekStart) ?? null
  )
}

export function lawStatsOf(weekId) {
  return getDb()
    .prepare(
      `SELECT law, SUM(value) AS yes, COUNT(*) AS answered
         FROM answers WHERE week_id = ? GROUP BY law
        ORDER BY (1.0 * SUM(value) / COUNT(*)) ASC, law ASC`,
    )
    .all(weekId)
}
