// 趋势口径（SPEC §4.3 F1 / PRD §6）。纯函数：只吃行数组，不碰数据库。
import { isoWeekOf, isoWeekStart, isoWeeksInYear, addDays } from './iso-week.js'
import { LAWS } from './scoring.js'

const RANGES = ['12w', 'year', 'all']
const round3 = (n) => Math.round(n * 1000) / 1000
const round2 = (n) => Math.round(n * 100) / 100
const hasValue = (v) => v !== null && v !== undefined

export function isRange(v) {
  return RANGES.includes(v)
}

function entry(weekStart) {
  const [y, mo, d] = weekStart.split('-').map(Number)
  const w = isoWeekOf(y, mo, d)
  return { iso_year: w.iso_year, iso_week: w.iso_week, week_start: w.week_start }
}

// 区间窗口：有序的周列表 + 集合（集合用来过滤 answers）
export function buildWindow(range, now, rows = []) {
  const cur = isoWeekOf(now.y, now.mo, now.d)
  let starts = []
  if (range === '12w') {
    for (let i = 11; i >= 0; i -= 1) starts.push(addDays(cur.week_start, -7 * i))
  } else if (range === 'year') {
    const n = isoWeeksInYear(cur.iso_year)
    for (let w = 1; w <= n; w += 1) starts.push(isoWeekStart(cur.iso_year, w))
  } else {
    // all：从「第一条已提交周」到本周（SPEC F1 表：range=all 的起点是第一笔记录，不是第一次发信）
    const seen = rows.filter(isSubmitted).map((r) => r.week_start).sort()
    if (seen.length > 0) {
      let startStr = seen[0]
      let guard = 0
      while (startStr <= cur.week_start && guard < 3000) {
        starts.push(startStr)
        startStr = addDays(startStr, 7)
        guard += 1
      }
    }
  }
  const weeks = starts.map(entry)
  return { weeks, set: new Set(weeks.map((w) => w.week_start)), current: cur }
}

function isSubmitted(r) {
  return hasValue(r.submitted_at)
}

const pad2 = (n) => String(n).padStart(2, '0')
const ymOf = (y, mo) => `${y}-${pad2(mo)}`

// 以 endYm 为最后一项，往前取 count 个月
function shiftMonths(endYm, count) {
  const [y, mo] = endYm.split('-').map(Number)
  const out = []
  for (let i = count - 1; i >= 0; i -= 1) {
    const d = new Date(Date.UTC(y, mo - 1 - i, 1))
    out.push(ymOf(d.getUTCFullYear(), d.getUTCMonth() + 1))
  }
  return out
}

// monthly 的长度由 range 定死，不由数据决定。
// 若按"有数据的月份"返回，近 12 个月只画得出 3 根柱，用户会读成"系统只有 3 个月数据"。
export function buildMonthList(range, now, rows = []) {
  const curYm = ymOf(now.y, now.mo)
  if (range === 'year') return Array.from({ length: 12 }, (_, i) => ymOf(now.y, i + 1))
  if (range === '12w') return shiftMonths(curYm, 12)
  const firsts = rows.filter(isSubmitted).map((r) => r.week_start.slice(0, 7)).sort()
  if (firsts.length === 0) return shiftMonths(curYm, 12)
  const [fy, fm] = firsts[0].split('-').map(Number)
  const span = (now.y - fy) * 12 + (now.mo - fm) + 1
  return shiftMonths(curYm, Math.max(12, span))
}

export function buildTrends({ range, now, timezone, rows = [], answers = [], questionTotal = 0 }) {
  const win = buildWindow(range, now, rows)
  const byStart = new Map(rows.map((r) => [r.week_start, r]))

  const weekly = win.weeks.map((w) => {
    const r = byStart.get(w.week_start)
    if (!r || !isSubmitted(r)) return null
    return {
      iso_year: r.iso_year,
      iso_week: r.iso_week,
      week_start: r.week_start,
      score: r.score,
      max_score: r.max_score,
    }
  })

  // 月归属：按 week_start 的年月（PRD §6，跨年周整周计入周一的月份）
  const monthList = buildMonthList(range, now, rows)
  const monthBuckets = new Map(monthList.map((ym) => [ym, []]))
  for (const r of rows) {
    if (!isSubmitted(r)) continue
    const bucket = monthBuckets.get(r.week_start.slice(0, 7))
    if (bucket) bucket.push(r)
  }
  const monthly = monthList.map((ym) => {
    const bucket = monthBuckets.get(ym)
    if (!bucket || bucket.length === 0) return null
    const sum = bucket.reduce((acc, r) => acc + (r.score ?? 0), 0)
    return { ym, avg_score: round2(sum / bucket.length), count: bucket.length }
  })

  // 定律得分率：分子 = 该定律「是」次数，分母 = 该区间该定律真实作答行数（SPEC §15 偏离 1）
  const agg = new Map(LAWS.map((l) => [l, { law: l, yes: 0, answered: 0 }]))
  for (const a of answers) {
    if (!win.set.has(a.week_start)) continue
    const row = agg.get(a.law)
    if (!row) continue
    row.answered += 1
    if (a.value === 1) row.yes += 1
  }
  const laws = LAWS.map((l) => {
    const row = agg.get(l)
    return { law: l, yes: row.yes, answered: row.answered, rate: row.answered > 0 ? round3(row.yes / row.answered) : 0 }
  })

  const submittedInWin = rows.filter((r) => isSubmitted(r) && win.set.has(r.week_start))
  const expected_weeks = rows.filter((r) => hasValue(r.sent_at) && win.set.has(r.week_start)).length
  const submitted_weeks = submittedInWin.length

  let extremes = null
  if (range === 'year' && submittedInWin.length > 0) {
    const sorted = [...submittedInWin].sort((a, b) => (a.week_start < b.week_start ? -1 : 1))
    const pick = (best) =>
      sorted.reduce((acc, r) => (best(r.score, acc.score) ? r : acc), sorted[0])
    const minRow = pick((a, b) => a < b)
    const maxRow = pick((a, b) => a > b)
    extremes = {
      max: { iso_year: maxRow.iso_year, iso_week: maxRow.iso_week, score: maxRow.score },
      min: { iso_year: minRow.iso_year, iso_week: minRow.iso_week, score: minRow.score },
    }
  }

  // 满分变化点：相邻已提交周 max_score 不同（AC-13 的「本月起满分 11」标注）
  const max_score_changes = []
  let prev = null
  for (const r of [...submittedInWin].sort((a, b) => (a.week_start < b.week_start ? -1 : 1))) {
    if (prev && prev.max_score !== r.max_score) {
      max_score_changes.push({ week_start: r.week_start, from: prev.max_score, to: r.max_score })
    }
    prev = r
  }

  return {
    range,
    timezone,
    // y 轴上限：题库总题数（含已停用）。不随区间变、不随停用变。
    // 拿 weekly[].max_score 当轴上限会让满分 11 的周把 12 分的点甩到轴外，切区间时轴还会伸缩。
    scale_max: questionTotal,
    submitted_weeks,
    expected_weeks,
    submit_rate: round3(submitted_weeks / Math.max(1, expected_weeks)),
    weekly,
    monthly,
    laws,
    extremes,
    max_score_changes,
  }
}
