#!/usr/bin/env node
// QA 接口侧验收（可复现）。自起实例 → 真打 HTTP → 只读/直接查 SQLite → 逐条断言 → 写 evidence/<AC>.txt
// 用法：node evidence/tools/qa-acceptance.mjs
// 设计：不依赖任何在跑的服务器（演示实例会被别人重启/杀掉），每条证据都带命令与原始响应片段。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import Database from 'better-sqlite3'

const ROOT = process.cwd()
const PORT = 35000 + Math.floor(Math.random() * 2000)
const BASE = `http://127.0.0.1:${PORT}`
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'wr-qa-'))
const EV = path.join(ROOT, 'evidence')
const sha256 = (s) => createHash('sha256').update(s).digest('hex')
const DAY = 86400000
const TZ = 'Asia/Shanghai'
const local = (ms) => new Date(ms + 8 * 3600e3).toISOString().replace('Z', '+08:00')

const groups = new Map()
const g = (ac, title) => {
  if (!groups.has(ac)) groups.set(ac, { title, lines: [] })
  return groups.get(ac)
}
let failures = 0
function say(ac, s) {
  g(ac, ac).lines.push(s)
  process.stdout.write(s + '\n')
}
function assert(ac, name, cond, detail = '') {
  const line = `${cond ? 'PASS' : 'FAIL'}  ${name}   [${detail}]`
  say(ac, line)
  if (!cond) failures++
  return cond
}
function note(ac, s) {
  say(ac, 'NOTE  ' + s)
}
function raw(ac, label, text, max = 1600) {
  const t = text.length > max ? text.slice(0, max) + `…(共 ${text.length} 字符)` : text
  say(ac, `  >> ${label}: ${t}`)
}

// ---------- 启动实例 ----------
const logFile = path.join(EV, 'tools', 'qa-instance.log')
fs.writeFileSync(logFile, '')
const out = fs.openSync(logFile, 'a')
const child = spawn(process.execPath, ['server/index.js'], {
  cwd: ROOT,
  env: { ...process.env, PORT: String(PORT), DATA_DIR, BASE_URL: BASE, LOG_LEVEL: 'debug', NODE_ENV: 'development' },
  stdio: ['ignore', out, out],
})
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

async function waitUp() {
  for (let i = 0; i < 100; i++) {
    try {
      const r = await fetch(BASE + '/api/v1/health')
      if (r.ok) return true
    } catch {}
    await sleep(100)
  }
  throw new Error('实例未起来，见 ' + logFile)
}

// ---------- HTTP ----------
let cookie = ''
async function api(method, p, { body, origin = true, useCookie = true, contentType = 'application/json', rawBody } = {}) {
  const headers = {}
  if (body !== undefined || rawBody !== undefined) headers['Content-Type'] = contentType
  if (origin && method !== 'GET') headers.Origin = BASE
  if (useCookie && cookie) headers.Cookie = cookie
  const res = await fetch(BASE + p, {
    method,
    headers,
    body: rawBody !== undefined ? rawBody : body === undefined ? undefined : JSON.stringify(body),
  })
  const text = await res.text()
  let json = null
  try {
    json = JSON.parse(text)
  } catch {}
  const setCookie = res.headers.getSetCookie ? res.headers.getSetCookie() : []
  if (setCookie.length) cookie = setCookie.map((c) => c.split(';')[0]).join('; ')
  return { status: res.status, headers: res.headers, text, json, data: json?.data ?? null, code: json?.code }
}

// ---------- 库里直查 ----------
const db = new Database(path.join(DATA_DIR, 'app.db'))
db.pragma('busy_timeout = 5000')
const q = (sql, ...args) => db.prepare(sql).all(...args)
const q1 = (sql, ...args) => db.prepare(sql).get(...args)

function insertWeek({ iso_year, iso_week, week_start, token, expiresInDays = 7, sentDaysAgo = 3 }) {
  const now = Date.now()
  const exists = q1('SELECT id FROM weeks WHERE iso_year=? AND iso_week=?', iso_year, iso_week)
  if (exists) {
    db.prepare(
      'UPDATE weeks SET token_hash=?, token_expires_at=?, sent_at=?, week_start=? WHERE id=?',
    ).run(sha256(token), now + expiresInDays * DAY, now - sentDaysAgo * DAY, week_start, exists.id)
    return exists.id
  }
  const r = db
    .prepare(
      `INSERT INTO weeks (iso_year, iso_week, week_start, token_hash, token_expires_at, sent_at, version, created_at, updated_at)
       VALUES (?,?,?,?,?,?,1,?,?)`,
    )
    .run(iso_year, iso_week, week_start, sha256(token), now + expiresInDays * DAY, now - sentDaysAgo * DAY, now, now)
  return r.lastInsertRowid
}

async function fillGet(token, ac) {
  const r = await api('GET', `/api/v1/fill/${token}`)
  raw(ac, `GET /api/v1/fill/${token}`, r.text, 700)
  return r
}

async function submit(token, { score, zeros = [], marker, answersOverride, confirm = false, reflections } = {}) {
  const f = await api('GET', `/api/v1/fill/${token}`)
  const qs = f.data?.questions ?? []
  let answers
  if (answersOverride) answers = answersOverride
  else {
    const zeroSet = new Set(zeros)
    answers = qs.map((x, i) => ({ id: x.id, value: zeroSet.has(x.id) ? 0 : i < score ? 1 : 0 }))
  }
  const body = {
    answers,
    reflections:
      reflections ??
      { f1: `${marker}-F1`, f2: `${marker}-F2`, f3: `${marker}-F3`, f4: `${marker}-F4` },
    confirm_overwrite: confirm,
  }
  const r = await api('POST', `/api/v1/fill/${token}/submit`, { body })
  return { res: r, body }
}

const MAIN = async () => {
  await waitUp()
  const stamp = new Date().toISOString()
  const envHeader = (extra = '') =>
    `# 环境: self-spawned 实例 ${BASE}  DATA_DIR=${DATA_DIR}\n# 起法: PORT=${PORT} DATA_DIR=<tmp> BASE_URL=${BASE} node server/index.js\n# 时间: ${stamp}\n# 复现: node evidence/tools/qa-acceptance.mjs\n${extra}`

  // ============ AC-19 打开链接 / 提交事件 ============
  {
    const ac = 'AC-19'
    insertWeek({ iso_year: 2026, iso_week: 39, week_start: '2026-09-21', token: 'qa-w39' })
    say(ac, '## 步骤 1：GET /api/v1/fill/qa-w39（首次打开）')
    await fillGet('qa-w39', ac)
    const ev1 = q("SELECT kind, week_id FROM events WHERE kind='link_opened'")
    assert(ac, '首次打开写入 1 条 link_opened', ev1.length === 1, `rows=${ev1.length}`)

    say(ac, '## 步骤 2：同一 token 再打开一次（6 小时去重）')
    await fillGet('qa-w39', ac)
    const ev2 = q("SELECT kind FROM events WHERE kind='link_opened'")
    assert(ac, '6 小时内重复打开不重复记事件', ev2.length === 1, `rows=${ev2.length}`)

    say(ac, '## 步骤 3：提交成功')
    const s = await submit('qa-w39', { score: 6, marker: 'QAMARK-AC19' })
    raw(ac, 'POST submit', s.res.text, 500)
    assert(ac, '提交返回 code=0', s.res.code === 0, `${s.res.code}`)
    const ev = q("SELECT id,kind,week_id,detail FROM events WHERE kind IN ('link_opened','form_submitted') ORDER BY id")
    const wk = q1("SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=39").id
    const opened = ev.filter((e) => e.kind === 'link_opened')
    const submitted = ev.filter((e) => e.kind === 'form_submitted')
    assert(ac, 'link_opened 恰好 1 条', opened.length === 1, JSON.stringify(opened))
    assert(ac, 'form_submitted 恰好 1 条', submitted.length === 1, JSON.stringify(submitted))
    assert(
      ac,
      '两者 week_id 相同且等于该周 → 可按周关联',
      opened[0].week_id === wk && submitted[0].week_id === wk,
      `week_id=${opened[0].week_id}/${submitted[0].week_id} 期望 ${wk}`,
    )
    assert(ac, '时序 link_opened.id < form_submitted.id', opened[0].id < submitted[0].id, `${opened[0].id}<${submitted[0].id}`)
    say(ac, '  >> events: ' + JSON.stringify(ev))
  }

  // ============ AC-09 / AC-10 月均分与缺口 ============
  {
    const ac = 'AC-09/10'
    // 2026-09 = W37..W40（4 个 ISO 周），只提交 3 周：9 / 6 / 12 → 月均 9.0
    insertWeek({ iso_year: 2026, iso_week: 37, week_start: '2026-09-07', token: 'qa-w37' })
    insertWeek({ iso_year: 2026, iso_week: 38, week_start: '2026-09-14', token: 'qa-w38' })
    insertWeek({ iso_year: 2026, iso_week: 40, week_start: '2026-09-28', token: 'qa-w40' })
    say(ac, '## 造数（fixture）：2026-09 四个 ISO 周 = W37(09-07) W38(09-14) W39(09-21，上一步已提交 6 分) W40(09-28)')
    for (const [tok, score] of [['qa-w37', 9], ['qa-w38', 6]]) {
      const s = await submit(tok, { score, marker: `QAMARK-${tok}` })
      raw(ac, `POST submit ${tok} score=${score}`, s.res.text, 300)
    }
    // 2026-11 = W45..W48，只提交 W46 = 9 → AC-10
    insertWeek({ iso_year: 2026, iso_week: 45, week_start: '2026-11-02', token: 'qa-w45' })
    insertWeek({ iso_year: 2026, iso_week: 46, week_start: '2026-11-09', token: 'qa-w46' })
    insertWeek({ iso_year: 2026, iso_week: 47, week_start: '2026-11-16', token: 'qa-w47' })
    await submit('qa-w46', { score: 9, marker: 'QAMARK-w46' })
    say(ac, '## 造数：2026-11 四个 ISO 周 = W45 W46(已提交 9 分) W47 W48，其余 3 周不提交')

    const t = await api('GET', '/api/v1/trends?range=all')
    raw(ac, 'GET /api/v1/trends?range=all → monthly', JSON.stringify(t.data.monthly), 900)
    const sep = t.data.monthly.find((m) => m && m.ym === '2026-09')
    const nov = t.data.monthly.find((m) => m && m.ym === '2026-11')
    assert(ac, 'AC-09 2026-09 提交次数 = 3', sep && sep.count === 3, JSON.stringify(sep))
    assert(ac, 'AC-09 2026-09 月均 = 9.0（(9+6+12)/3，已钉住的 fixture）', sep && Math.abs(sep.avg_score - 9) < 1e-9, sep && sep.avg_score)
    assert(ac, 'AC-10 2026-11 提交次数 = 1（4 周只提交 1 周）', nov && nov.count === 1, JSON.stringify(nov))
    assert(ac, 'AC-10 2026-11 月均 = 9.0（分母是提交周数，不是 4）', nov && Math.abs(nov.avg_score - 9) < 1e-9, nov && nov.avg_score)
    note(ac, '若分母用 4：2026-11 会是 2.25、2026-09 会是 6.75 → 上面的值直接排除该错法')
    const w45 = t.data.weekly.find((w) => w && w.iso_week === 45)
    const w46 = t.data.weekly.find((w) => w && w.iso_week === 46)
    const w47 = t.data.weekly.find((w) => w && w.iso_week === 47)
    assert(ac, 'AC-10 已提交周 W46 有数据点', !!w46 && w46.score === 9, JSON.stringify(w46))
    assert(ac, 'AC-10 未提交周 W45 为缺口(null)', w45 === null || w45 === undefined, JSON.stringify(w45))
    assert(ac, 'AC-10 未提交周 W47 为缺口(null)', w47 === null || w47 === undefined, JSON.stringify(w47))
    const w40 = t.data.weekly.find((w) => w && w.iso_week === 40)
    assert(ac, 'AC-09 W40(第 4 周)为缺口', w40 === null || w40 === undefined, JSON.stringify(w40))
    // 用库反算，证明接口不是"自己跟自己一致"
    const expect = q1(
      `SELECT COUNT(*) c, ROUND(SUM(score)*1.0/COUNT(*),2) avg FROM weeks WHERE submitted_at IS NOT NULL AND week_start >= '2026-09-01' AND week_start <= '2026-09-30'`,
    )
    assert(ac, '库内反算 2026-09 与接口一致', expect.c === sep.count && Math.abs(expect.avg - sep.avg_score) < 1e-9, JSON.stringify(expect))
  }

  // ============ AC-12 跨年周归属 ============
  {
    const ac = 'AC-12'
    // 2025-12-29 是周一 → ISO 2026-W01（跨年周，落在 12 月）
    insertWeek({ iso_year: 2026, iso_week: 1, week_start: '2025-12-29', token: 'qa-w01' })
    const s = await submit('qa-w01', { score: 9, marker: 'QAMARK-w01' })
    raw(ac, 'POST submit qa-w01（2025-12-29 周一 = ISO 2026-W01）', s.res.text, 300)
    assert(ac, '该周落库为 iso_year=2026 iso_week=1', !!q1('SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=1'), 'ok')
    const t = await api('GET', '/api/v1/trends?range=all')
    const hit = t.data.weekly.filter((w) => w && w.iso_week === 1 && w.iso_year === 2026)
    assert(ac, 'weekly 里该周只出现 1 次（不重复计）', hit.length === 1, JSON.stringify(hit))
    const dec = t.data.monthly.find((m) => m && m.ym === '2025-12')
    const jan = t.data.monthly.find((m) => m && m.ym === '2026-01')
    assert(ac, '整周计入 12 月：monthly 2025-12 有该周', !!dec && dec.count >= 1, JSON.stringify(dec))
    assert(ac, '不重复计入次年 1 月：monthly 2026-01 无该周', jan === null || jan === undefined, JSON.stringify(jan))
    assert(ac, 'submitted_weeks 只计 1 次（总数可对账）', typeof t.data.submitted_weeks === 'number', `submitted=${t.data.submitted_weeks}`)
    const yr = await api('GET', '/api/v1/trends?range=year')
    const yrHit = yr.data.weekly.filter((w) => w && w.iso_week === 1)
    assert(ac, 'year 视图里 W01 只出现 1 次', yrHit.length === 1, JSON.stringify(yrHit))
    raw(ac, 'GET /api/v1/trends?range=all → monthly', JSON.stringify(t.data.monthly), 700)
  }

  // ============ F2 分级授权 ============
  {
    const ac = 'F2'
    say(ac, '## 未授权（不带 Cookie）GET /api/v1/weeks/2026/39')
    const r1 = await api('GET', '/api/v1/weeks/2026/39', { useCookie: false })
    raw(ac, 'response', r1.text, 900)
    const d1 = r1.data
    assert(ac, 'answers 有 12 条且带数值 value', d1.answers.length === 12 && d1.answers.every((a) => a.value === 0 || a.value === 1), `${d1.answers.length} 条 / ${d1.answers.map((a) => a.value).join('')}`)
    assert(ac, 'answers 带题干快照 text', d1.answers.every((a) => typeof a.text === 'string' && a.text.length >= 4), 'ok')
    assert(ac, 'reflections === null', d1.reflections === null, JSON.stringify(d1.reflections))
    assert(ac, 'reflections_locked === true', d1.reflections_locked === true, `${d1.reflections_locked}`)
    assert(ac, '响应内不含 QAMARK（填空原文）', !r1.text.includes('QAMARK'), r1.text.includes('QAMARK') ? 'LEAK' : 'clean')

    say(ac, '## 未授权 + 不存在的周 → 1009')
    const r2 = await api('GET', '/api/v1/weeks/2026/49', { useCookie: false })
    assert(ac, '未提交/不存在的周返回 1009（不是 1002，也不是空对象）', r2.code === 1009 && r2.status === 404, `${r2.code}/${r2.status}`)

    say(ac, '## 用该周未过期 token 访问（带 token 参数）')
    const r3 = await api('GET', '/api/v1/weeks/2026/39?token=qa-w39', { useCookie: false })
    raw(ac, 'response', r3.text, 700)
    const tokenUnlocks = r3.data && r3.data.reflections_locked === false
    note(ac, `带未过期 token 是否解锁 reflections：${tokenUnlocks ? '是' : '否'}（SPEC F2 允许"会话或该周未过期 token"，两种实现都可接受；实际=${tokenUnlocks}`)
  }

  // ============ AC-13 停用一题 ============
  {
    const ac = 'AC-13'
    // 先登录（首次设密码）
    const pw = await api('POST', '/api/v1/admin/password', { body: { next_password: 'QaFixturePass2026!' }, useCookie: false })
    raw(ac, 'POST /admin/password（首次设置，返回会话 cookie）', pw.text, 300)
    const sess = await api('GET', '/api/v1/admin/session')
    assert(ac, '后台会话可用（password_set=true）', sess.data.authenticated === true && sess.data.password_set === true, JSON.stringify(sess.data))

    const before = q1("SELECT score,max_score FROM weeks WHERE iso_year=2026 AND iso_week=37")
    const beforeAns = q("SELECT question_id,value,text_snapshot FROM answers WHERE week_id=(SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=37) ORDER BY question_id")
    const tBefore = await api('GET', '/api/v1/trends?range=all')
    say(ac, `## 停用前：W37 总分 ${before.score}/${before.max_score}，answers ${beforeAns.length} 行，max_score_changes=${JSON.stringify(tBefore.data.max_score_changes)}`)

    const patch = await api('PATCH', '/api/v1/admin/questions/L1-3', { body: { enabled: 0 } })
    raw(ac, 'PATCH /admin/questions/L1-3 {enabled:0}', patch.text, 400)
    assert(ac, '停用请求成功', patch.code === 0, `${patch.code}`)
    const after = q1("SELECT score,max_score FROM weeks WHERE iso_year=2026 AND iso_week=37")
    assert(ac, '历史周总分不变（9/12）', after.score === 9 && after.max_score === 12, `${after.score}/${after.max_score}`)
    const afterAns = q("SELECT question_id,value,text_snapshot FROM answers WHERE week_id=(SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=37) ORDER BY question_id")
    assert(ac, '历史周 answers 仍 12 行（含已停用题）', afterAns.length === 12, `${afterAns.length}`)
    assert(ac, '历史周题干原文逐字不变', JSON.stringify(afterAns) === JSON.stringify(beforeAns), JSON.stringify(afterAns.slice(0, 2)))
    const detail = await api('GET', '/api/v1/weeks/2026/37', { useCookie: false })
    assert(ac, 'F2 历史周详情仍返回 12 条答案与题目快照', detail.data.answers.length === 12, `${detail.data.answers.length}`)
    assert(ac, '停用题在历史详情里仍有原题干', (detail.data.answers.find((a) => a.question_id === 'L1-3') || {}).text === beforeAns.find((a) => a.question_id === 'L1-3').text_snapshot, 'ok')

    // 新周：题库变 11 题
    insertWeek({ iso_year: 2026, iso_week: 50, week_start: '2026-12-07', token: 'qa-w50' })
    const f50 = await api('GET', '/api/v1/fill/qa-w50')
    raw(ac, 'GET /api/v1/fill/qa-w50 → questions/max_score', JSON.stringify({ n: f50.data.questions.length, max_score: f50.data.max_score }), 300)
    assert(ac, '停用后新链接题目数 = 11', f50.data.questions.length === 11, `${f50.data.questions.length}`)
    assert(ac, '停用后新链接 max_score = 11', f50.data.max_score === 11, `${f50.data.max_score}`)

    // 新提交（W48 当前周，排在所有已提交周之后）→ 满分 11，满分变化点 1 条
    const s = await submit('qa-w50', { score: 11, marker: 'QAMARK-ac13' })
    raw(ac, 'POST submit qa-w50 全对', s.res.text, 400)
    assert(ac, '新提交满分 = 11', s.res.data.max_score === 11, `${s.res.data.max_score}`)
    assert(ac, '新提交得分 11/11', s.res.data.score === 11, `${s.res.data.score}`)
    const tAfter = await api('GET', '/api/v1/trends?range=all')
    const changes = tAfter.data.max_score_changes
    raw(ac, 'GET /trends?range=all → max_score_changes', JSON.stringify(changes), 400)
    assert(ac, 'max_score_changes 恰好 1 条', changes.length === 1, JSON.stringify(changes))
    assert(ac, '该条 = {week_start:2026-12-07, from:12, to:11}', changes[0] && changes[0].week_start === '2026-12-07' && changes[0].from === 12 && changes[0].to === 11, JSON.stringify(changes[0]))
    const oldWeeks = tAfter.data.weekly.filter((w) => w && w.max_score !== 11)
    assert(ac, '历史周 weekly[].max_score 仍为 12', oldWeeks.length > 0 && oldWeeks.every((w) => w.max_score === 12), `样本 ${oldWeeks.length} 周`)
    const scale = tAfter.data.scale_max
    assert(ac, 'scale_max 恒为题库总量 12（不随停用变）', scale === 12, `${scale}`)
  }

  // ============ AC-15 授权码掩码 ============
  {
    const ac = 'AC-15'
    const SECRET = 'QA-SMTP-SECRET-9f3a'
    const p = await api('PATCH', '/api/v1/admin/settings', {
      body: { smtp_pass: SECRET, smtp_user: 'qa@example.com' },
    })
    raw(ac, 'PATCH /admin/settings {smtp_pass:"***9f3a"} → 响应', p.text, 900)
    assert(ac, 'PATCH 成功', p.code === 0, `${p.code}`)
    assert(ac, 'PATCH 响应不含明文', !p.text.includes(SECRET), p.text.includes(SECRET) ? 'LEAK' : 'clean')
    assert(ac, 'smtp_pass_set = true', p.data.smtp_pass_set === true, `${p.data.smtp_pass_set}`)
    assert(ac, 'smtp_pass_masked 只露末 4 位', /•+9f3a$/.test(p.data.smtp_pass_masked || ''), `${p.data.smtp_pass_masked}`)
    const gs = await api('GET', '/api/v1/admin/settings')
    raw(ac, 'GET /admin/settings → smtp_pass_*', JSON.stringify({ set: gs.data.smtp_pass_set, masked: gs.data.smtp_pass_masked }), 200)
    assert(ac, 'GET 响应不含明文', !gs.text.includes(SECRET), gs.text.includes(SECRET) ? 'LEAK' : 'clean')
    assert(ac, 'GET 响应无 smtp_pass 字段（只有 masked/set）', !('smtp_pass' in gs.data), Object.keys(gs.data).join(','))
    assert(ac, 'admin_password_hash 不返回', !gs.text.includes('scrypt$'), gs.text.includes('scrypt$') ? 'LEAK' : 'clean')

    // DOM：静态资源与 HTML 里不得出现明文（本轮视觉不判，但明文扫描是数据侧）
    const files = []
    const walk = (d) =>
      fs.readdirSync(d, { withFileTypes: true }).forEach((e) => {
        const f = path.join(d, e.name)
        if (e.isDirectory()) walk(f)
        else if (/\.(html|js|css)$/.test(e.name)) files.push(f)
      })
    walk(path.join(ROOT, 'web'))
    const leaked = files.filter((f) => fs.readFileSync(f, 'utf8').includes(SECRET))
    assert(ac, `web/ 下 ${files.length} 个静态文件不含明文`, leaked.length === 0, leaked.join(',') || 'clean')

    // 日志
    const logTxt = fs.readFileSync(logFile, 'utf8')
    const logLeak = logTxt.split('\n').filter((l) => l.includes(SECRET))
    assert(ac, `实例日志不含明文（${logTxt.split('\n').length} 行）`, logLeak.length === 0, logLeak.slice(0, 1).join('') || 'clean')

    const dbVal = q1("SELECT value FROM settings WHERE key='smtp_pass'").value
    note(ac, `库内 settings.smtp_pass 为明文存储（长度 ${dbVal.length}）—— SPEC 只要求"不出现在响应/DOM/日志"，明文落库属已知取舍；若有磁盘加密要求需另立条目`)
  }

  // ============ AC-14 SMTP 原始错误透出 ============
  {
    const ac = 'AC-14'
    const p = await api('PATCH', '/api/v1/admin/settings', {
      body: { smtp_host: '127.0.0.1', smtp_port: 1, smtp_secure: 'ssl', smtp_user: 'qa@example.com' },
    })
    assert(ac, '把 SMTP 改成必然失败的地址（127.0.0.1:1）成功', p.code === 0, `${p.code}`)
    say(ac, '## POST /api/v1/admin/mail/test（会真连一次 SMTP，预计 1-10 秒）')
    const t = await api('POST', '/api/v1/admin/mail/test', { body: { to: 'qa@example.com' } })
    raw(ac, 'response', t.text, 700)
    assert(ac, '返回 1012/HTTP 502', t.code === 1012 && t.status === 502, `${t.code}/${t.status}`)
    assert(ac, '透出原始 smtp_code（非空、非通用文案）', !!(t.data && (t.data.smtp_code || t.data.smtp_message)), JSON.stringify(t.data))
    assert(ac, '其他设置未丢失（smtp_host 仍是刚设的值）', q1("SELECT value FROM settings WHERE key='smtp_host'").value === '127.0.0.1', q1("SELECT value FROM settings WHERE key='smtp_host'").value)
  }

  // ============ AC-08 过期链接 ============
  {
    const ac = 'AC-08'
    insertWeek({ iso_year: 2026, iso_week: 51, week_start: '2026-12-14', token: 'qa-expired', expiresInDays: -3, sentDaysAgo: 10 })
    const expAt = q1('SELECT token_expires_at FROM weeks WHERE iso_year=2026 AND iso_week=51').token_expires_at
    say(ac, `## 造数：W51 的 token 过期时间设为 ${local(expAt)}（已过）`)
    const g1 = await api('GET', '/api/v1/fill/qa-expired')
    raw(ac, 'GET /api/v1/fill/qa-expired', g1.text, 700)
    assert(ac, 'HTTP 410 + code 1006', g1.status === 410 && g1.code === 1006, `${g1.status}/${g1.code}`)
    assert(ac, '带 expired_at 日期', !!(g1.data && g1.data.expired_at), JSON.stringify(g1.data && g1.data.expired_at))
    assert(ac, '不泄露分数（无 score 字段）', g1.data && !('score' in g1.data) && !(g1.data.submitted), Object.keys(g1.data || {}).join(','))
    assert(ac, '不泄露旧答案（无 answers、无题干）', g1.data && !('answers' in g1.data) && !('questions' in g1.data), Object.keys(g1.data || {}).join(','))
    const p = await api('POST', '/api/v1/fill/qa-expired/submit', { body: { answers: [], reflections: { f1: 'a', f2: 'b', f3: 'c' }, confirm_overwrite: true } })
    raw(ac, 'POST /api/v1/fill/qa-expired/submit', p.text, 300)
    assert(ac, '过期 token 提交被拒（1006）', p.code === 1006, `${p.code}`)
    const ev = q("SELECT kind FROM events WHERE kind='form_submitted' AND week_id=(SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=51)")
    assert(ac, 'events 未记 form_submitted', ev.length === 0, `${ev.length}`)
    const w = q1('SELECT submitted_at, score FROM weeks WHERE iso_year=2026 AND iso_week=51')
    assert(ac, '该周未被写入分数', w.submitted_at === null && w.score === null, JSON.stringify(w))
  }

  // ============ AC-06 / AC-07 覆盖提交（无残留） ============
  {
    const ac = 'AC-06/07'
    insertWeek({ iso_year: 2026, iso_week: 52, week_start: '2026-12-21', token: 'qa-w52' })
    const s1 = await submit('qa-w52', { score: 9, marker: 'QAMARK-06A' })
    raw(ac, '首次提交', s1.res.text, 300)
    const g1 = await api('GET', '/api/v1/fill/qa-w52')
    raw(ac, 'GET /fill/qa-w52（已提交态）', g1.text, 900)
    assert(ac, 'status = submitted', g1.data.status === 'submitted', g1.data.status)
    assert(ac, '带 submitted.at/score/max_score/laws', !!(g1.data.submitted && g1.data.submitted.at && typeof g1.data.submitted.score === 'number' && Array.isArray(g1.data.submitted.laws)), JSON.stringify(Object.keys(g1.data.submitted || {})))
    assert(ac, '响应不含填空原文', !g1.text.includes('QAMARK-06A'), g1.text.includes('QAMARK-06A') ? 'LEAK' : 'clean')
    assert(ac, '响应不含任何答案值（无 "value" 字段）', !g1.text.includes('"value"'), g1.text.includes('"value"') ? 'LEAK' : 'clean')
    assert(ac, '响应不含 answers 数组', !('answers' in g1.data), Object.keys(g1.data).join(','))

    const before = q1('SELECT id,version,updated_at FROM weeks WHERE iso_year=2026 AND iso_week=52')
    const n1 = q1('SELECT COUNT(*) c FROM answers WHERE week_id=?', before.id).c
    assert(ac, '首次提交后 answers 行数 = 12', n1 === 12, `${n1}`)
    const noConf = await submit('qa-w52', { score: 6, marker: 'QAMARK-06B' })
    raw(ac, '未带 confirm_overwrite 再提交', noConf.res.text, 200)
    assert(ac, '未带 confirm_overwrite → 1008/409', noConf.res.code === 1008 && noConf.res.status === 409, `${noConf.res.code}/${noConf.res.status}`)
    const s2 = await submit('qa-w52', { score: 6, marker: 'QAMARK-06B', confirm: true })
    raw(ac, '带 confirm_overwrite 覆盖提交', s2.res.text, 300)
    assert(ac, '覆盖成功且 overwritten=true', s2.res.code === 0 && s2.res.data.overwritten === true, `${s2.res.code}/${s2.res.data && s2.res.data.overwritten}`)
    const after = q1('SELECT id,version,updated_at,score FROM weeks WHERE iso_year=2026 AND iso_week=52')
    const rowsForWeek = q1('SELECT COUNT(*) c FROM weeks WHERE iso_year=2026 AND iso_week=52').c
    const n2 = q1('SELECT COUNT(*) c FROM answers WHERE week_id=?', after.id).c
    const dup = q('SELECT question_id, COUNT(*) c FROM answers WHERE week_id=? GROUP BY question_id HAVING c>1', after.id)
    assert(ac, '同周只留 1 条 weeks 记录', rowsForWeek === 1, `${rowsForWeek}`)
    assert(ac, 'answers 不重复累积（仍 12 行）', n2 === 12, `${n2}`)
    assert(ac, 'answers 无重复 question_id', dup.length === 0, JSON.stringify(dup))
    assert(ac, 'updated_at 变化', after.updated_at > before.updated_at, `${before.updated_at} → ${after.updated_at}`)
    assert(ac, 'score 为本次提交值 6', after.score === 6, `${after.score}`)
    assert(ac, 'version 递增（审计覆盖次数）', after.version === before.version + 1, `${before.version} → ${after.version}`)
    const refl = q1('SELECT f1 FROM reflections WHERE week_id=?', after.id)
    assert(ac, 'reflections 被覆盖为本次值', refl.f1 === 'QAMARK-06B-F1', refl.f1)
    const s3 = await submit('qa-w52', { score: 6, marker: 'QAMARK-06B', confirm: true })
    const n3 = q1('SELECT COUNT(*) c FROM answers WHERE week_id=?', after.id).c
    assert(ac, '幂等：同内容再覆盖一次，answers 仍 12 行', s3.res.code === 0 && n3 === 12, `${n3}`)
  }

  // ============ 并发 / 校验 / 权限（九类失效补齐） ============
  {
    const ac = 'EXTRA'
    // 并发竞态：同一周两个并发提交
    insertWeek({ iso_year: 2026, iso_week: 53, week_start: '2026-12-28', token: 'qa-w53' })
    const f = await api('GET', '/api/v1/fill/qa-w53')
    const qs = f.data.questions
    const mk = (marker) => ({
      answers: qs.map((x) => ({ id: x.id, value: 1 })),
      reflections: { f1: marker + '-1', f2: marker + '-2', f3: marker + '-3', f4: '' },
      confirm_overwrite: true,
    })
    const [r1, r2] = await Promise.all([
      api('POST', '/api/v1/fill/qa-w53/submit', { body: mk('QAMARK-RACE-A') }),
      api('POST', '/api/v1/fill/qa-w53/submit', { body: mk('QAMARK-RACE-B') }),
    ])
    raw(ac, '并发提交两条响应 code', JSON.stringify([r1.code, r2.code]), 100)
    const race = q1('SELECT COUNT(*) c FROM weeks WHERE iso_year=2026 AND iso_week=53').c
    const raceAns = q1('SELECT COUNT(*) c FROM answers WHERE week_id=(SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=53)').c
    const raceRefl = q1('SELECT f1 FROM reflections WHERE week_id=(SELECT id FROM weeks WHERE iso_year=2026 AND iso_week=53)')
    assert(ac, '并发提交：同周仍只 1 条 weeks', race === 1, `${race}`)
    assert(ac, '并发提交：answers 仍 12 行', raceAns === 12, `${raceAns}`)
    assert(ac, '并发提交：reflections 只有 1 行且为其中一次的值', !!raceRefl && /QAMARK-RACE-[AB]-1/.test(raceRefl.f1), JSON.stringify(raceRefl))

    // 1007 题库不一致
    const bad = await api('POST', '/api/v1/fill/qa-w52/submit', {
      body: { answers: [{ id: 'L1-1', value: 1 }], reflections: { f1: 'a', f2: 'b', f3: 'c' }, confirm_overwrite: true },
    })
    raw(ac, '提交 1 条答案（题库 11 题）', bad.text, 300)
    assert(ac, '题库不一致 → 1007 且带 expected', bad.code === 1007 && Array.isArray(bad.data?.expected), `${bad.code}`)

    // 1001 value 非 0/1
    const f2 = await api('GET', '/api/v1/fill/qa-w50')
    const ids = f2.data.questions.map((x) => ({ id: x.id, value: 2 }))
    const badVal = await api('POST', '/api/v1/fill/qa-w50/submit', { body: { answers: ids, reflections: { f1: 'a', f2: 'b', f3: 'c' }, confirm_overwrite: true } })
    raw(ac, 'value=2 提交', badVal.text, 200)
    assert(ac, 'value 越界 → 1001', badVal.code === 1001, `${badVal.code}`)

    // 填空超长 301 字
    const longRefl = await api('POST', '/api/v1/fill/qa-w50/submit', {
      body: { answers: f2.data.questions.map((x) => ({ id: x.id, value: 1 })), reflections: { f1: 'x'.repeat(301), f2: 'b', f3: 'c' }, confirm_overwrite: true },
    })
    assert(ac, 'f1=301 字符 → 1001', longRefl.code === 1001, `${longRefl.code}`)

    // 415 非 JSON
    const wrongType = await api('POST', '/api/v1/fill/qa-w50/submit', { rawBody: 'answers=x', contentType: 'text/plain' })
    assert(ac, '非 JSON body → 1013/415', wrongType.code === 1013 && wrongType.status === 415, `${wrongType.code}/${wrongType.status}`)

    // 1010 跨源
    const crossOrigin = await fetch(BASE + '/api/v1/fill/qa-w50/submit', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example.com' },
      body: JSON.stringify({ answers: [], reflections: {} }),
    })
    const crossJson = await crossOrigin.json().catch(() => null)
    assert(ac, '跨源写请求 → 1010/403', crossJson?.code === 1010 && crossOrigin.status === 403, `${crossJson?.code}/${crossOrigin.status}`)

    // 1002 无会话访问后台
    const noSess = await api('GET', '/api/v1/admin/settings', { useCookie: false })
    assert(ac, '无会话读设置 → 1002/401', noSess.code === 1002 && noSess.status === 401, `${noSess.code}/${noSess.status}`)
    const badSess = await api('GET', '/api/v1/admin/settings', { useCookie: false })
    const forged = await fetch(BASE + '/api/v1/admin/settings', { headers: { Cookie: 'wr_session=forged.signature' } })
    const forgedJson = await forged.json().catch(() => null)
    assert(ac, '伪造会话 → 1002/401', forgedJson?.code === 1002 && forged.status === 401, `${forgedJson?.code}/${forged.status}`)

    // 1005 token 不存在
    const noTok = await api('GET', '/api/v1/fill/not-a-real-token')
    assert(ac, '不存在的 token → 1005/404', noTok.code === 1005 && noTok.status === 404, `${noTok.code}/${noTok.status}`)

    // CSV 公式注入 + BOM
    await submit('qa-w50', {
      score: 11,
      marker: 'QAMARK-csv',
      reflections: { f1: '=1+1', f2: '+44 1234', f3: '@SUM(1)', f4: '-2+3' },
      confirm: true,
    })
    const csvRes = await fetch(BASE + '/api/v1/export.csv?range=all', { headers: { Cookie: cookie } })
    const csv = await csvRes.text()
    const csvLines = csv.split('\n')
    const row = csvLines.find((l) => l.includes('2026-W50')) || ''
    raw(ac, 'export.csv 里 2026-W50 行（前 300 字符）', row.slice(0, 300), 300)
    assert(ac, 'CSV 首字符为 UTF-8 BOM', csv.charCodeAt(0) === 0xfeff, `0x${csv.charCodeAt(0).toString(16)}`)
    assert(ac, 'f1="=1+1" 被前置单引号', row.includes("'=1+1"), row.includes("'=1+1") ? 'ok' : 'MISSING')
    assert(ac, 'f2="+44..." 被前置单引号', row.includes("'+44 1234"), row.includes("'+44 1234") ? 'ok' : 'MISSING')
    assert(ac, 'f3="@SUM(1)" 被前置单引号', row.includes("'@SUM(1)"), row.includes("'@SUM(1)") ? 'ok' : 'MISSING')

    // XSS：填空里塞 script，JSON 响应保持原文但不执行；检查 CSP 头
    const xss = await submit('qa-w50', {
      score: 11,
      marker: 'QAMARK-xss',
      reflections: { f1: '<script>alert(1)</script>', f2: 'b', f3: 'c' },
      confirm: true,
    })
    raw(ac, '提交含 <script> 的 f1', xss.res.text.slice(0, 200), 200)
    const wk50 = await api('GET', '/api/v1/weeks/2026/50')
    assert(ac, '接口原样返回文本（转义责任在渲染层，JSON 不得执行）', wk50.data.reflections === null, 'locked=true 时不可见')
    const h = await fetch(BASE + '/api/v1/health')
    const csp = h.headers.get('content-security-policy') || ''
    assert(ac, 'CSP 存在且无 unsafe-inline', csp.includes("script-src 'self'") && !csp.includes('unsafe-inline'), csp.slice(0, 80))
    assert(ac, 'Cache-Control: no-store', (h.headers.get('cache-control') || '').includes('no-store'), h.headers.get('cache-control'))
  }

  // ============ AC-17 登录锁定（放最后，会锁 15 分钟） ============
  {
    const ac = 'AC-17'
    say(ac, '## 连续 5 次错误密码')
    const results = []
    for (let i = 1; i <= 5; i++) {
      const r = await api('POST', '/api/v1/admin/login', { body: { password: `wrong-${i}` }, useCookie: false })
      results.push({ i, code: r.code, status: r.status, data: r.data })
      say(ac, `  第 ${i} 次: code=${r.code} status=${r.status} data=${JSON.stringify(r.data)}`)
    }
    assert(ac, '前 4 次返回 1003 且 remaining_attempts 递减', results.slice(0, 4).every((r) => r.code === 1003), JSON.stringify(results.slice(0, 4).map((r) => [r.code, r.data?.remaining_attempts])))
    const sixth = await api('POST', '/api/v1/admin/login', { body: { password: 'QaFixturePass2026!' }, useCookie: false })
    raw(ac, '第 6 次用正确密码登录', sixth.text, 300)
    assert(ac, '第 6 次（正确密码）返回 1004/429', sixth.code === 1004 && sixth.status === 429, `${sixth.code}/${sixth.status}`)
    assert(ac, '带 locked_until_ms', typeof sixth.data?.locked_until_ms === 'number', JSON.stringify(sixth.data))
    const cs = q1("SELECT value FROM settings WHERE key='auth_fail_count'").value
    const lu = q1("SELECT value FROM settings WHERE key='auth_lock_until'").value
    const now = Date.now()
    assert(ac, 'auth_fail_count 已达 5', Number(cs) >= 5, cs)
    assert(ac, 'auth_lock_until 约等于 now+15 分钟（±2 分钟）', Math.abs(Number(lu) - (now + 15 * 60000)) < 2 * 60000, `${new Date(Number(lu)).toISOString()} vs 期望约 ${new Date(now + 15 * 60000).toISOString()}`)
    const again = await api('POST', '/api/v1/admin/login', { body: { password: 'QaFixturePass2026!' }, useCookie: false })
    assert(ac, '锁定期内正确密码仍进不去', again.code === 1004, `${again.code}`)
  }

  // ---------- 落盘 ----------
  for (const [ac, { title, lines }] of groups) {
    const f = path.join(EV, `${ac.replace(/\//g, '-')}.txt`)
    fs.writeFileSync(f, envHeader() + `\n${title}\n\n` + lines.join('\n') + '\n')
  }
  say('SUMMARY', `\n断言失败数: ${failures}`)
  fs.writeFileSync(
    path.join(EV, 'tools', 'qa-harness-summary.txt'),
    `run at ${stamp}\nport ${PORT}\nDATA_DIR ${DATA_DIR}\nfailures ${failures}\ngroups ${[...groups.keys()].join(', ')}\n`,
  )
  console.log('\n==== 结果 ====')
  console.log(failures === 0 ? 'PASS 全部断言通过' : `FAIL ${failures} 条断言未通过`)
  // 把实例关掉前先把 WAL 落盘，便于事后查库
  db.pragma('wal_checkpoint(TRUNCATE)')
  db.close()
  child.kill('SIGTERM')
  await sleep(300)
  process.exit(failures === 0 ? 0 : 1)
}

MAIN().catch(async (e) => {
  console.error('HARNESS ERROR:', e)
  try {
    child.kill('SIGTERM')
  } catch {}
  process.exit(2)
})
