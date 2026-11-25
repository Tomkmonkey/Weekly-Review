// F1 GET /api/v1/trends?range=12w|year|all
// 公开只读（SPEC §4.3 F1）：可见范围只到分数，不含 token、不含提交入口、不含 f1–f4。
import { Router } from 'express'
import { getAll } from '../../store/settings.js'
import * as weeks from '../../store/weeks.js'
import * as answers from '../../store/answers.js'
import * as questions from '../../store/questions.js'
import { isoLocal, localNow } from '../../domain/clock.js'
import { buildTrends, isRange } from '../../domain/trends.js'
import { AppError, ERR, ok } from '../errors.js'

const router = Router()

router.get('/trends', (req, res) => {
  const range = req.query.range === undefined ? '12w' : String(req.query.range)
  if (!isRange(range)) {
    throw new AppError(ERR.PARAM, {
      message: '参数不对：range',
      data: { field: 'range', reason: '必须是 12w / year / all 之一' },
    })
  }
  const st = getAll()
  const nowMs = Date.now()
  const ln = localNow(st.timezone, nowMs)
  const t = buildTrends({
    range,
    now: ln,
    timezone: st.timezone,
    rows: weeks.allForTrends(),
    answers: answers.lawRowsForTrends(),
    questionTotal: questions.countAll(),
  })

  // 字段顺序照 SPEC §4.3 F1 的示例排，读接口文档时不用来回找
  return ok(res, {
    range: t.range,
    timezone: t.timezone,
    generated_at: isoLocal(nowMs, st.timezone),
    generated_at_ms: nowMs,
    scale_max: t.scale_max,
    submitted_weeks: t.submitted_weeks,
    expected_weeks: t.expected_weeks,
    submit_rate: t.submit_rate,
    weekly: t.weekly,
    monthly: t.monthly,
    laws: t.laws,
    extremes: t.extremes,
    max_score_changes: t.max_score_changes,
  })
})

export default router
