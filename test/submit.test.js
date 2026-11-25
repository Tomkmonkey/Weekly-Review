// 提交事务与占位的集成测试：真开一个临时 SQLite，跑真 SQL。
import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { closeDatabase, getDb, openDatabase } from '../server/db/open.js'
import { migrate } from '../server/db/migrate.js'
import * as weeks from '../server/store/weeks.js'
import * as answers from '../server/store/answers.js'
import * as reflections from '../server/store/reflections.js'
import * as questions from '../server/store/questions.js'
import * as events from '../server/store/events.js'
import { getAll } from '../server/store/settings.js'
import { lawSubtotals, scoreOf } from '../server/domain/scoring.js'
import { weekEntryOf } from '../server/domain/iso-week.js'

let dir

before(async () => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-test-'))
  const db = openDatabase({ dataDir: dir })
  await migrate(db)
})

after(() => {
  closeDatabase()
  fs.rmSync(dir, { recursive: true, force: true })
})

function answersFromEnabled(pick) {
  return questions.enabledList().map((q) => ({ ...q, value: pick(q) }))
}

test('迁移后：12 题全启用，settings 默认值按 SPEC §3.5', () => {
  const qs = questions.enabledList()
  assert.equal(qs.length, 12)
  assert.deepEqual(qs.map((q) => q.id).slice(0, 3), ['L1-1', 'L1-2', 'L1-3'])
  const st = getAll()
  assert.equal(st.send_weekday, 1)
  assert.equal(st.send_time, '08:00')
  assert.equal(st.timezone, 'Asia/Shanghai')
  assert.equal(st.reminder_weekday, 3)
  assert.equal(st.link_ttl_days, 7)
  assert.equal(st.smtp_port, 465)
})

test('题干照抄 PRD（抽样逐字比对）', () => {
  const qs = questions.enabledList()
  const find = (id) => qs.find((q) => q.id === id).text
  assert.equal(find('L1-1'), '本周我把想养成的那件事，写在了每天都会看到的地方（便签、日历、待办清单）')
  assert.equal(find('L3-1'), '本周我做过一次「两分钟版本」——把这件事缩到两分钟内就能开始的规模')
  assert.equal(find('L4-3'), '本周我有一次没做到，但第二天就恢复了')
})

test('覆盖提交：同一周只有一条，answers 12 行，version 递增', () => {
  const cur = weekEntryOf('2026-11-23')
  const w = weeks.ensureWeekRow(cur, Date.now())
  const first = answersFromEnabled((q) => (q.id === 'L2-2' ? 0 : 1))
  const s1 = scoreOf(first)
  const r1 = weeks.submitWeek({
    weekId: w.id,
    answers: first,
    reflections: { f1: 'A', f2: 'B', f3: 'C', f4: null },
    score: s1,
    max_score: first.length,
  })
  assert.equal(r1.overwritten, false)
  assert.equal(r1.version, 2)

  const second = answersFromEnabled((q) => (q.id === 'L1-1' || q.id === 'L1-2' ? 0 : 1))
  const s2 = scoreOf(second)
  const r2 = weeks.submitWeek({
    weekId: w.id,
    answers: second,
    reflections: { f1: 'A2', f2: 'B2', f3: 'C2', f4: null },
    score: s2,
    max_score: second.length,
  })
  assert.equal(r2.overwritten, true)
  assert.equal(r2.version, 3)

  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM weeks').get().n, 1)
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM answers').get().n, 12)
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM reflections').get().n, 1)
  const row = weeks.findByIso(cur.iso_year, cur.iso_week)
  assert.equal(row.score, s2)
  assert.equal(row.max_score, 12)
  assert.equal(reflections.get(w.id).f1, 'A2')
  assert.equal(events.recent(10).filter((e) => e.kind === 'form_submitted').length, 2)
})

test('f4 留空写 NULL，不写空串（PRD §4.3）', () => {
  const cur = weekEntryOf('2026-11-30')
  const w = weeks.ensureWeekRow(cur, Date.now())
  const rows = answersFromEnabled(() => 1)
  weeks.submitWeek({ weekId: w.id, answers: rows, reflections: { f1: 'x', f2: 'y', f3: 'z', f4: null }, score: 12, max_score: 12 })
  assert.equal(getDb().prepare('SELECT f4 FROM reflections WHERE week_id = ?').get(w.id).f4, null)
})

test('停用一题后：新提交满分 11，历史周分数与原题干不变（AC-13）', () => {
  const before = weeks.findByIso(2026, 48)
  const beforeRows = answers.listByWeek(before.id)
  assert.equal(before.max_score, 12)

  questions.update('L1-3', { enabled: 0 }, Date.now())
  const cur = weekEntryOf('2026-12-07')
  const w = weeks.ensureWeekRow(cur, Date.now())
  const rows = answersFromEnabled(() => 1)
  assert.equal(rows.length, 11)
  weeks.submitWeek({ weekId: w.id, answers: rows, reflections: { f1: 'x', f2: 'y', f3: 'z', f4: null }, score: 11, max_score: 11 })

  const after = weeks.findByIso(2026, 48)
  assert.equal(after.max_score, 12)
  assert.deepEqual(answers.listByWeek(before.id), beforeRows)

  // 改题干也不影响历史快照
  questions.update('L1-1', { text: '本周我把这件事写在了日历上（改过的题干）' }, Date.now())
  const snapshot = answers.listByWeek(before.id).find((r) => r.question_id === 'L1-1').text_snapshot
  assert.equal(snapshot, '本周我把想养成的那件事，写在了每天都会看到的地方（便签、日历、待办清单）')
  questions.update('L1-3', { enabled: 1 }, Date.now())
})

test('占位 SQL 是原子的：第一次 changes=1，第二次 0（SPEC §6.4 第二重）', () => {
  const cur = weekEntryOf('2026-12-14')
  weeks.ensureWeekRow(cur, Date.now())
  assert.equal(weeks.claimWeekly(cur.iso_year, cur.iso_week, Date.now()), 1)
  assert.equal(weeks.claimWeekly(cur.iso_year, cur.iso_week, Date.now()), 0)
  const row = weeks.findByIso(cur.iso_year, cur.iso_week)
  assert.equal(row.mail_attempts, 1)
  weeks.releaseClaim(row.id, Date.now())
  assert.equal(weeks.findByIso(cur.iso_year, cur.iso_week).send_claimed_at, null)
})

test('token 只存 sha256，查表要先哈希', () => {
  const cur = weekEntryOf('2026-12-21')
  const w = weeks.ensureWeekRow(cur, Date.now())
  const token = 'test-token-abcdefghijklmnopqrstuvwxyz0123456'
  weeks.markSent(w.id, { now: Date.now(), token, token_expires_at: Date.now() + 86400000 })
  const row = weeks.findByIso(cur.iso_year, cur.iso_week)
  assert.equal(row.token_hash, weeks.sha256Hex(token))
  assert.equal(row.token_hash.length, 64)
  assert.notEqual(row.token_hash, token)
  assert.equal(weeks.findByToken(token).id, w.id)
  assert.equal(weeks.findByToken('wrong-token'), null)
})

test('孤儿占位只回收 2 分钟前的（§6.7）', () => {
  const cur = weekEntryOf('2026-12-28')
  const w = weeks.ensureWeekRow(cur, Date.now())
  const now = Date.now()
  getDb().prepare('UPDATE weeks SET send_claimed_at = ? WHERE id = ?').run(now - 60000, w.id)
  assert.equal(weeks.recoverOrphanClaims(now - 120000, now), 0) // 才 1 分钟，不动
  getDb().prepare('UPDATE weeks SET send_claimed_at = ? WHERE id = ?').run(now - 180000, w.id)
  assert.equal(weeks.recoverOrphanClaims(now - 120000, now), 1)
})

test('lawSubtotals 与入库答案一致', () => {
  const w = weeks.findByIso(2026, 48)
  const sub = lawSubtotals(answers.listByWeek(w.id))
  assert.equal(sub.reduce((s, r) => s + r.max, 0), 12)
  assert.equal(sub.reduce((s, r) => s + r.score, 0), w.score)
})
