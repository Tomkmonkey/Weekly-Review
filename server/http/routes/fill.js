// A1 GET /api/v1/fill/:token、A2 POST /api/v1/fill/:token/submit
// 填写页作用域：靠路径里的 token，无会话。响应里绝不含旧答案（AC-06 / AC-08）。
import { Router } from 'express'
import { getAll } from '../../store/settings.js'
import * as weeks from '../../store/weeks.js'
import * as questions from '../../store/questions.js'
import * as answers from '../../store/answers.js'
import * as events from '../../store/events.js'
import { weekRangeLabel } from '../../domain/iso-week.js'
import { isoLocal } from '../../domain/clock.js'
import { lawSubtotals, scoreOf, maxScoreOf } from '../../domain/scoring.js'
import { AppError, ERR, ok } from '../errors.js'
import { badParam, int, boolFlag } from '../validate.js'

const router = Router()
const LINK_OPEN_DEDUPE_MS = 6 * 60 * 60 * 1000

function loadWeekOrThrow(token) {
  const week = weeks.findByToken(token)
  if (!week) throw new AppError(ERR.BAD_TOKEN, { message: '这条链接无效' })
  if (week.token_expires_at !== null && week.token_expires_at <= Date.now()) {
    const tz = getAll().timezone
    throw new AppError(ERR.EXPIRED, {
      message: '这条链接已过期',
      data: {
        status: 'expired',
        expired_at: isoLocal(week.token_expires_at, tz),
        expired_at_ms: week.token_expires_at,
      },
    })
  }
  return week
}

router.get('/:token', (req, res) => {
  const st = getAll()
  const week = loadWeekOrThrow(req.params.token)

  // link_opened：同一 token 每 6 小时最多一条
  const now = Date.now()
  const last = events.lastOfKind(week.id, 'link_opened')
  if (!last || now - last.created_at >= LINK_OPEN_DEDUPE_MS) {
    events.add('link_opened', week.id, null, now)
  }

  const qs = questions.enabledList()
  const wl = weekRangeLabel(week.week_start)
  const data = {
    status: 'open',
    week: {
      iso_year: wl.iso_year,
      iso_week: wl.iso_week,
      label: wl.label,
      week_start: wl.week_start,
      week_end: wl.week_end,
    },
    questions: qs.map((q) => ({ id: q.id, law: q.law, seq: q.seq, text: q.text })),
    max_score: qs.length,
    expires_at: week.token_expires_at === null ? null : isoLocal(week.token_expires_at, st.timezone),
    expires_at_ms: week.token_expires_at,
  }

  if (week.submitted_at !== null) {
    // AC-06：只给分数与时间，不给任何答案原文或填空内容
    data.status = 'submitted'
    data.submitted = {
      at: isoLocal(week.submitted_at, st.timezone),
      at_ms: week.submitted_at,
      score: week.score,
      max_score: week.max_score,
      laws: lawSubtotals(answers.listByWeek(week.id)),
    }
  } else if (qs.length === 0) {
    data.status = 'no_questions'
  }

  return ok(res, data)
})

router.post('/:token/submit', (req, res) => {
  const st = getAll()
  const body = req.body ?? {}

  // 1. token 存在且未过期
  const week = loadWeekOrThrow(req.params.token)

  // 2. 题目集必须与当前启用集完全一致，否则 1007 让页面重渲染
  const qs = questions.enabledList()
  const expectedIds = qs.map((q) => q.id)
  if (qs.length === 0) {
    throw new AppError(ERR.QUESTIONS_CHANGED, { message: '题库已变更，请刷新后重填', data: { expected: [] } })
  }
  const given = Array.isArray(body.answers) ? body.answers : null
  if (!given) throw badParam('answers', '必须是数组')
  const givenIds = given.map((a) => (a && typeof a.id === 'string' ? a.id : null))
  const setEqual =
    givenIds.length === expectedIds.length &&
    new Set(givenIds).size === givenIds.length &&
    expectedIds.every((id) => givenIds.includes(id))
  if (!setEqual) {
    throw new AppError(ERR.QUESTIONS_CHANGED, { message: '题库已变更，请刷新后重填', data: { expected: expectedIds } })
  }

  // 3. value ∈ {0,1}
  const byId = new Map(given.map((a) => [a.id, a.value]))
  const rows = qs.map((q) => ({
    id: q.id,
    law: q.law,
    seq: q.seq,
    text: q.text,
    value: int(byId.get(q.id), { field: `answers.${q.id}`, min: 0, max: 1 }),
  }))

  // 4. 填空：f1/f2/f3 trim 后非空且 <=300；f4 可空，空串归一成 null
  const rf = body.reflections ?? {}
  const pick = (key, required) => {
    const raw = rf[key]
    if (raw === undefined || raw === null) {
      if (required) throw badParam(`reflections.${key}`, '这一项必填')
      return null
    }
    if (typeof raw !== 'string') throw badParam(`reflections.${key}`, '必须是字符串')
    const s = raw.trim()
    if (required && s === '') throw badParam(`reflections.${key}`, '这一项必填')
    if (s.length > 300) throw badParam(`reflections.${key}`, '最多 300 个字符')
    return s === '' ? null : s
  }
  const reflections = { f1: pick('f1', true), f2: pick('f2', true), f3: pick('f3', true), f4: pick('f4', false) }

  // 5. 已提交且未确认覆盖 → 1008
  if (week.submitted_at !== null && !boolFlag(body.confirm_overwrite)) {
    throw new AppError(ERR.ALREADY_SUBMITTED, { message: '本周已填写，是否覆盖' })
  }

  const score = scoreOf(rows)
  const max_score = maxScoreOf(rows)
  const now = Date.now()
  const result = weeks.submitWeek({ weekId: week.id, answers: rows, reflections, score, max_score, now })

  return ok(res, {
    score,
    max_score,
    submitted_at: isoLocal(result.submitted_at, st.timezone),
    overwritten: result.overwritten,
    laws: lawSubtotals(rows),
  })
})

export default router
