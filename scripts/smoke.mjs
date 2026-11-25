#!/usr/bin/env node
// 端到端冒烟（SPEC §13.2）。用临时 DATA_DIR 起一个独立实例，逐条断言，任何一条失败退出码 1。
// 断言 16/17 顺序对调：第 17 条要插一条「历史周」fixture 才能验满分变化点，
// 插进去会让第 16 条的导出行数变化，所以先导再插。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import Database from 'better-sqlite3'
import { addDays, isoWeekOf } from '../server/domain/iso-week.js'
import { localNow } from '../server/domain/clock.js'

const PORT = 32000 + Math.floor(Math.random() * 2000)
const BASE = `http://127.0.0.1:${PORT}`
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-smoke-'))
const TZ = 'Asia/Shanghai'
const DAY = 86400000

const rows = []
let cookie = ''
const sha256 = (s) => createHash('sha256').update(s).digest('hex')

function record(n, name, ok, extra = '') {
  rows.push({ n, name, ok, extra })
  if (!ok) process.stderr.write(`  断言 ${n} 失败：${name} ${extra}\n`)
}

async function call(method, p, { body, sendCookie = true, origin = true } = {}) {
  const headers = {}
  if (body !== undefined) headers['Content-Type'] = 'application/json'
  if (origin && method !== 'GET') headers.Origin = BASE
  if (sendCookie && cookie) headers.Cookie = cookie
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {
    json = null
  }
  return { status: res.status, json, text, headers: res.headers }
}

function withDb(fn) {
  const db = new Database(path.join(DATA_DIR, 'app.db'))
  db.pragma('busy_timeout = 5000')
  try {
    return fn(db)
  } finally {
    db.close()
  }
}

const INSERT_WEEK = `INSERT INTO weeks (iso_year, iso_week, week_start, token_hash, token_expires_at, sent_at, submitted_at, score, max_score, created_at, updated_at)
  VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  ON CONFLICT(iso_year, iso_week) DO UPDATE SET
    token_hash = excluded.token_hash, token_expires_at = excluded.token_expires_at, sent_at = excluded.sent_at`

function weekOf(weekStart) {
  const [y, mo, d] = weekStart.split('-').map(Number)
  return isoWeekOf(y, mo, d)
}

async function waitHealth(timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      const r = await fetch(`${BASE}/api/v1/health`)
      if (r.ok) return true
    } catch {
      // 还没起来
    }
    await new Promise((r) => setTimeout(r, 120))
  }
  return false
}

const child = spawn(process.execPath, ['server/index.js'], {
  env: {
    ...process.env,
    PORT: String(PORT),
    DATA_DIR,
    BASE_URL: BASE,
    NODE_ENV: 'test',
    LOG_LEVEL: 'warn',
    COOKIE_SECURE: 'false',
    SESSION_SECRET: '',
  },
  stdio: ['ignore', 'pipe', 'pipe'],
})
let serverOut = ''
child.stdout.on('data', (d) => {
  serverOut += d.toString()
})
child.stderr.on('data', (d) => {
  serverOut += d.toString()
})

let exitCode = 0
try {
  if (!(await waitHealth())) throw new Error(`服务未在 15 秒内起来：\n${serverOut}`)

  const ln = localNow(TZ)
  const cur = isoWeekOf(ln.y, ln.mo, ln.d)
  const now = Date.now()
  const token = randomBytes(32).toString('base64url')
  // fixture：本周一条已发信、未提交的周记录（调度器就是这么写的）
  withDb((db) =>
    db.prepare(INSERT_WEEK).run(cur.iso_year, cur.iso_week, cur.week_start, sha256(token), now + 7 * DAY, now, null, null, null, now, now),
  )
  // 1
  const health = await call('GET', '/api/v1/health')
  record(1, 'GET /health → 200 code 0', health.status === 200 && health.json?.code === 0, health.text)
  // 2
  const sess0 = await call('GET', '/api/v1/admin/session')
  record(2, 'session → password_set=false', sess0.json?.data?.password_set === false, sess0.text)
  // 3
  const shortPw = await call('POST', '/api/v1/admin/password', { body: { next_password: '12345678901' } })
  record(3, '首次密码 11 位 → 1001', shortPw.json?.code === 1001, shortPw.text)
  // 4
  const setPw = await call('POST', '/api/v1/admin/password', { body: { next_password: '123456789012' } })
  const setCookie = setPw.headers.getSetCookie?.() ?? []
  cookie = (setCookie[0] ?? '').split(';')[0]
  record(4, '首次密码 12 位 → 200 且带 Set-Cookie', setPw.json?.code === 0 && cookie.startsWith('wr_session='), setPw.text)
  // 5
  const noAuth = await call('GET', '/api/v1/admin/settings', { sendCookie: false })
  record(5, 'settings 无 cookie → 1002', noAuth.json?.code === 1002, noAuth.text)
  // 6
  const st1 = await call('GET', '/api/v1/admin/settings')
  record(6, 'settings 响应不含 smtp_pass 字段', st1.json?.code === 0 && !st1.text.includes('"smtp_pass":'), st1.text.slice(0, 200))
  // 7
  const p1 = await call('PATCH', '/api/v1/admin/settings', { body: { smtp_pass: 'abcd1234' } })
  const masked1 = p1.json?.data?.smtp_pass_masked ?? ''
  record(7, 'PATCH smtp_pass → 掩码以 1234 结尾', p1.json?.code === 0 && masked1.endsWith('1234') && !p1.text.includes('abcd1234'), masked1)
  // 8
  const p2 = await call('PATCH', '/api/v1/admin/settings', { body: { from_name: 'Weekly Review' } })
  record(8, 'PATCH 省略 smtp_pass → 掩码不变', p2.json?.data?.smtp_pass_masked === masked1, String(p2.json?.data?.smtp_pass_masked))
  // 9
  const mailTest = await call('POST', '/api/v1/admin/mail/test', { body: {} })
  record(9, '测试信（无 smtp_user）→ 1015', mailTest.json?.code === 1015, mailTest.text)
  // 10
  const off1 = await call('PATCH', '/api/v1/admin/questions/L1-3', { body: { enabled: 0 } })
  record(10, 'PATCH questions/L1-3 enabled=0 → 200', off1.json?.code === 0 && off1.json?.data?.item?.enabled === 0, off1.text)
  // 11
  const qsAll = (await call('GET', '/api/v1/admin/questions')).json?.data?.items ?? []
  const target = qsAll.filter((q) => q.enabled === 1).map((q) => q.id)
  let lastRejected = false
  for (let i = 0; i < target.length; i += 1) {
    const r = await call('PATCH', `/api/v1/admin/questions/${target[i]}`, { body: { enabled: 0 } })
    if (i === target.length - 1) lastRejected = r.json?.code === 1001
  }
  for (let i = 0; i < target.length - 1; i += 1) {
    await call('PATCH', `/api/v1/admin/questions/${target[i]}`, { body: { enabled: 1 } })
  }
  record(11, '停用全部 → 最后一次 1001（至少保留一道）', lastRejected)
  // 12
  const a1 = await call('GET', `/api/v1/fill/${token}`)
  const qs = a1.json?.data?.questions ?? []
  record(12, 'A1 → status=open 且题目 11 道', a1.json?.data?.status === 'open' && qs.length === 11, a1.text.slice(0, 200))
  // 13
  const partial = await call('POST', `/api/v1/fill/${token}/submit`, {
    body: { answers: qs.slice(0, 10).map((q) => ({ id: q.id, value: 1 })), reflections: { f1: 'a', f2: 'b', f3: 'c', f4: '' } },
  })
  record(13, '提交 10/11 题 → 1007 且带 expected', partial.json?.code === 1007 && (partial.json?.data?.expected ?? []).length === 11, partial.text.slice(0, 200))
  // 14
  const ones = new Set(['L1-1', 'L1-2', 'L2-1', 'L2-2', 'L4-1', 'L4-2'])
  const full = await call('POST', `/api/v1/fill/${token}/submit`, {
    body: {
      answers: qs.map((q) => ({ id: q.id, value: ones.has(q.id) ? 1 : 0 })),
      reflections: { f1: '本周做完了评审', f2: '晚上被会议打断', f3: '周一早上先写 20 分钟', f4: '' },
      confirm_overwrite: false,
    },
  })
  record(14, '提交 11/11 → 200 score=6 max_score=11', full.json?.code === 0 && full.json?.data?.score === 6 && full.json?.data?.max_score === 11, full.text.slice(0, 240))
  // 15
  const f4 = withDb((db) => db.prepare('SELECT f4 FROM reflections WHERE week_id = (SELECT id FROM weeks WHERE iso_year=? AND iso_week=?)').get(cur.iso_year, cur.iso_week))
  record(15, 'reflections.f4 空串归一成 NULL', f4?.f4 === null, JSON.stringify(f4))
  // 16
  const csvRes = await fetch(`${BASE}/api/v1/export.csv?range=all`, { headers: { Cookie: cookie } })
  const csvBuf = Buffer.from(await csvRes.arrayBuffer())
  const csvText = csvBuf.toString('utf8').replace(/^\uFEFF/, '')
  const csvLines = csvText.trim().split('\r\n')
  const wantHeader = 'week,week_start,submitted_at_local,score,max_score,L1-1,'
  record(
    16,
    'export.csv → BOM + 表头 week,week_start… + 2 行',
    csvBuf[0] === 0xef && csvBuf[1] === 0xbb && csvBuf[2] === 0xbf && csvLines[0].startsWith(wantHeader) && csvLines.length === 2,
    `lines=${csvLines.length} head=${csvLines[0].slice(0, 40)}`,
  )
  // 17：插一条「历史周」fixture（max_score 12 且已提交），验满分变化点
  const prevStart = addDays(cur.week_start, -7)
  const prev = weekOf(prevStart)
  withDb((db) =>
    db.prepare(INSERT_WEEK).run(prev.iso_year, prev.iso_week, prev.week_start, null, null, now - 7 * DAY, now - 6 * DAY, 9, 12, now - 7 * DAY, now - 6 * DAY),
  )
  const tr = await call('GET', '/api/v1/trends?range=12w')
  const changes = tr.json?.data?.max_score_changes ?? []
  const trData = tr.json?.data ?? {}
  record(
    17,
    'trends → scale_max=12 / monthly 12 项 / max_score_changes 1 条（12→11）',
    tr.json?.code === 0 &&
      trData.scale_max === 12 &&
      Array.isArray(trData.monthly) &&
      trData.monthly.length === 12 &&
      Array.isArray(trData.weekly) &&
      trData.weekly.length === 12 &&
      changes.length === 1 &&
      changes[0].from === 12 &&
      changes[0].to === 11,
    `scale_max=${trData.scale_max} weekly=${trData.weekly?.length} monthly=${trData.monthly?.length} changes=${JSON.stringify(changes)}`,
  )
  // 18：过期 token
  const expStart = addDays(cur.week_start, 7)
  const exp = weekOf(expStart)
  const expToken = randomBytes(32).toString('base64url')
  withDb((db) =>
    db.prepare(INSERT_WEEK).run(exp.iso_year, exp.iso_week, exp.week_start, sha256(expToken), now - DAY, now - 2 * DAY, null, null, null, now - 2 * DAY, now - 2 * DAY),
  )
  const expired = await call('GET', `/api/v1/fill/${expToken}`)
  record(
    18,
    '过期链接 → 1006 且响应体不含 score',
    expired.status === 410 && expired.json?.code === 1006 && !expired.text.includes('score') && !expired.text.includes('answers'),
    expired.text.slice(0, 200),
  )
  // 19（AC-06）已提交的链接只回分数，不回任何答案原文
  const a1again = await call('GET', `/api/v1/fill/${token}`)
  record(
    19,
    'AC-06 已提交 → status=submitted 且响应体无 answers/reflections',
    a1again.json?.data?.status === 'submitted' &&
      a1again.json?.data?.submitted?.score === 6 &&
      !a1again.text.includes('"answers"') &&
      !a1again.text.includes('reflections'),
    a1again.text.slice(0, 200),
  )
  // 20（F2 分级授权）无凭据：answers 公开、reflections 锁定；带 token：解锁
  const lockedDetail = await call('GET', `/api/v1/weeks/${cur.iso_year}/${cur.iso_week}`, { sendCookie: false })
  const openDetail = await call('GET', `/api/v1/weeks/${cur.iso_year}/${cur.iso_week}?token=${token}`, { sendCookie: false })
  const lockedAnswers = lockedDetail.json?.data?.answers ?? []
  record(
    20,
    'F2 分级授权 → 无凭据 answers 11 条+reflections 锁定；带 token 解锁',
    lockedDetail.json?.code === 0 &&
      lockedAnswers.length === 11 &&
      lockedAnswers[0].text.length > 4 &&
      lockedDetail.json?.data?.reflections === null &&
      lockedDetail.json?.data?.reflections_locked === true &&
      !lockedDetail.text.includes('本周做完了评审') &&
      openDetail.json?.data?.reflections_locked === false &&
      openDetail.json?.data?.reflections?.f1 === '本周做完了评审',
    `locked=${lockedDetail.json?.data?.reflections_locked} open_locked=${openDetail.json?.data?.reflections_locked}`,
  )
  // 21（B2）登出后旧 cookie 立刻失效（session_version + 1）
  const out = await call('POST', '/api/v1/admin/logout', { body: {} })
  const afterLogout = await call('GET', '/api/v1/admin/settings')
  record(21, 'B2 登出 → 旧 cookie 立即 1002', out.json?.code === 0 && afterLogout.json?.code === 1002, afterLogout.text)
  // 22（AC-17）连续错 5 次锁定，第 6 次正确密码也进不去
  const codes = []
  for (let i = 0; i < 5; i += 1) {
    const bad = await call('POST', '/api/v1/admin/login', { body: { password: 'wrong-password' }, sendCookie: false })
    codes.push(bad.json?.code)
  }
  const sixth = await call('POST', '/api/v1/admin/login', { body: { password: '123456789012' }, sendCookie: false })
  record(
    22,
    'AC-17 连错 5 次 → 第 6 次正确密码仍 1004',
    codes.slice(0, 4).every((c) => c === 1003) && codes[4] === 1004 && sixth.json?.code === 1004,
    `codes=${codes.join(',')} sixth=${sixth.json?.code}`,
  )
} catch (e) {
  process.stderr.write(`冒烟执行中断：${e.message}\n`)
  exitCode = 1
} finally {
  child.kill('SIGTERM')
  await new Promise((r) => setTimeout(r, 400))
  if (!child.killed) child.kill('SIGKILL')
  fs.rmSync(DATA_DIR, { recursive: true, force: true })
}

const passedCount = rows.filter((r) => r.ok).length
for (const r of rows) process.stdout.write(`${r.ok ? 'PASS' : 'FAIL'} ${String(r.n).padStart(2)}  ${r.name}\n`)
process.stdout.write(`\n${passedCount}/${rows.length} 通过\n`)
if (exitCode === 0 && passedCount !== rows.length) exitCode = 1
process.exit(exitCode)
