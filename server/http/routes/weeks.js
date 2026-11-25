// F2 GET /api/v1/weeks/:isoYear/:isoWeek —— 分级授权（SPEC §4.3 F2）
//   week / submitted_at / score / max_score / answers[]  → 所有人（与 F1 同级）
//   reflections（f1–f4）                                → 需会话，或该周有效 token；否则 null + reflections_locked
// 理由：分数走势公开可接受，周记是私人笔记，两者不是一个量级。
// 答案文本取 answers.text_snapshot，不 join 当前 questions（AC-13 的落地）。
import { Router } from 'express'
import { getAll } from '../../store/settings.js'
import * as weeks from '../../store/weeks.js'
import * as answers from '../../store/answers.js'
import * as reflections from '../../store/reflections.js'
import { isoLocal } from '../../domain/clock.js'
import { readSession } from '../auth.js'
import { AppError, ERR, ok } from '../errors.js'
import { int } from '../validate.js'

const router = Router()

// 有会话，或带了该周自己的未过期 token
function canSeeReflections(req, week) {
  if (readSession(req) !== null) return true
  const token = typeof req.query.token === 'string' ? req.query.token : ''
  if (!token) return false
  const byToken = weeks.findByToken(token)
  if (!byToken || byToken.id !== week.id) return false
  return byToken.token_expires_at === null || byToken.token_expires_at > Date.now()
}

router.get('/weeks/:isoYear/:isoWeek', (req, res) => {
  const st = getAll()
  const isoYear = int(req.params.isoYear, { field: 'isoYear', min: 2000, max: 2999 })
  const isoWeek = int(req.params.isoWeek, { field: 'isoWeek', min: 1, max: 53 })

  const week = weeks.findByIso(isoYear, isoWeek)
  // 只有"该周有记录且已提交"才有可看的东西；未提交等同不存在（不再返回 1002）
  if (!week || week.submitted_at === null) throw new AppError(ERR.NOT_FOUND, { message: '记录不存在' })

  const unlocked = canSeeReflections(req, week)
  const rf = unlocked ? reflections.get(week.id) : null

  return ok(res, {
    week: { iso_year: week.iso_year, iso_week: week.iso_week, week_start: week.week_start },
    submitted_at: isoLocal(week.submitted_at, st.timezone),
    submitted_at_ms: week.submitted_at,
    score: week.score,
    max_score: week.max_score,
    answers: answers.listByWeek(week.id).map((r) => ({
      question_id: r.question_id,
      law: r.law,
      seq: r.seq,
      value: r.value,
      text: r.text_snapshot,
    })),
    reflections: unlocked ? { f1: rf?.f1 ?? null, f2: rf?.f2 ?? null, f3: rf?.f3 ?? null, f4: rf?.f4 ?? null } : null,
    reflections_locked: !unlocked,
  })
})

export default router
