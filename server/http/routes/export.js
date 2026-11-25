// F3 GET /api/v1/export.csv?range=12w|year|all（需会话）
// CSV 是唯一不走 JSON 信封的例外。带 UTF-8 BOM，Excel 中文不乱码。
import { Router } from 'express'
import { getAll } from '../../store/settings.js'
import * as weeks from '../../store/weeks.js'
import * as answers from '../../store/answers.js'
import * as reflections from '../../store/reflections.js'
import { isoLocal, localNow } from '../../domain/clock.js'
import { buildWindow, isRange } from '../../domain/trends.js'
import { requireSession } from '../auth.js'
import { AppError, ERR } from '../errors.js'

const router = Router()

const QUESTION_IDS = []
for (const law of ['L1', 'L2', 'L3', 'L4']) for (let i = 1; i <= 3; i += 1) QUESTION_IDS.push(`${law}-${i}`)

// 列名照 SPEC §4.3 F3 定死：第一列是 week（2026-W47 形式），不拆成两列数字
const HEADER = ['week', 'week_start', 'submitted_at_local', 'score', 'max_score', ...QUESTION_IDS, 'f1', 'f2', 'f3', 'f4']

const pad2 = (n) => String(n).padStart(2, '0')

// CSV 公式注入防护：= + - @ TAB CR 开头的单元格前置单引号
function cell(value) {
  let s = value === null || value === undefined ? '' : String(value)
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`
  if (/[",\r\n]/.test(s)) s = `"${s.replace(/"/g, '""')}"`
  return s
}

router.get('/export.csv', requireSession, (req, res) => {
  const range = req.query.range === undefined ? 'all' : String(req.query.range)
  if (!isRange(range)) {
    throw new AppError(ERR.PARAM, {
      message: '参数不对：range',
      data: { field: 'range', reason: '必须是 12w / year / all 之一' },
    })
  }
  const st = getAll()
  const nowMs = Date.now()
  const ln = localNow(st.timezone, nowMs)
  const rows = weeks.allForTrends()
  const win = buildWindow(range, ln, rows)

  const targets = rows
    .filter((r) => r.submitted_at !== null && win.set.has(r.week_start))
    .sort((a, b) => (a.week_start < b.week_start ? -1 : 1))

  const lines = [HEADER.join(',')]
  for (const w of targets) {
    const map = new Map(answers.listByWeek(w.id).map((a) => [a.question_id, a.value]))
    const rf = reflections.get(w.id) ?? {}
    const row = [
      `${w.iso_year}-W${pad2(w.iso_week)}`,
      w.week_start,
      w.submitted_at === null ? '' : isoLocal(w.submitted_at, st.timezone),
      w.score,
      w.max_score,
      ...QUESTION_IDS.map((id) => (map.has(id) ? map.get(id) : '')),
      rf.f1 ?? '',
      rf.f2 ?? '',
      rf.f3 ?? '',
      rf.f4 ?? '',
    ]
    lines.push(row.map(cell).join(','))
  }

  const dateKey = `${ln.y}${String(ln.mo).padStart(2, '0')}${String(ln.d).padStart(2, '0')}`
  const body = `\uFEFF${lines.join('\r\n')}\r\n`
  res.set('Content-Type', 'text/csv; charset=utf-8')
  res.set('Content-Disposition', `attachment; filename="weekly-review-${dateKey}.csv"`)
  res.set('Cache-Control', 'no-store')
  return res.send(body)
})

export default router
