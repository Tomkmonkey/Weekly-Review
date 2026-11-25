import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildMonthList, buildTrends, buildWindow, isRange } from '../server/domain/trends.js'
import { isoWeeksInYear } from '../server/domain/iso-week.js'

const now = { y: 2026, mo: 11, d: 23 } // 2026-W48，week_start 2026-11-23
const day = 86400000

const row = (weekStart, { score = null, max = null, submitted = true, sent = true } = {}) => {
  const [y, mo, d] = weekStart.split('-').map(Number)
  const t = Date.UTC(y, mo - 1, d)
  return {
    iso_year: 2026,
    iso_week: 0,
    week_start: weekStart,
    score: submitted ? score : null,
    max_score: submitted ? max : null,
    submitted_at: submitted ? t + day : null,
    sent_at: sent ? t - 6 * day : null,
  }
}

const ROWS = [
  row('2026-09-21', { score: 9, max: 12 }), // W39
  row('2026-10-05', { score: 11, max: 12 }), // W41
  row('2026-10-26', { score: 5, max: 11 }), // W44，满分变化
  row('2026-11-16', { submitted: false }), // W47 只发了信没提交
]

// 定律作答：L1 共 9 行，其中 4 个「是」→ AC-11 的 4/9
const ANSWERS = [
  ...[1, 2, 3].map((seq) => ({ week_start: '2026-09-21', law: 'L1', value: 1 })),
  { week_start: '2026-10-05', law: 'L1', value: 1 },
  { week_start: '2026-10-05', law: 'L1', value: 0 },
  { week_start: '2026-10-05', law: 'L1', value: 0 },
  { week_start: '2026-10-26', law: 'L1', value: 0 },
  { week_start: '2026-10-26', law: 'L1', value: 0 },
  { week_start: '2026-10-26', law: 'L1', value: 0 },
]

test('isRange 表驱动', () => {
  for (const v of ['12w', 'year', 'all']) assert.equal(isRange(v), true, v)
  for (const v of ['12', 'MONTH', '', undefined, '12W']) assert.equal(isRange(v), false, String(v))
})

test('12w 窗口：正好 12 个点，最后一个点是本周', () => {
  const win = buildWindow('12w', now, ROWS)
  assert.equal(win.weeks.length, 12)
  assert.equal(win.weeks[11].week_start, '2026-11-23')
  assert.equal(win.weeks[0].week_start, '2026-09-07')
})

test('year 窗口：覆盖该年全部 ISO 周（2026 是 53 周）', () => {
  assert.equal(buildWindow('year', now, ROWS).weeks.length, isoWeeksInYear(2026))
})

test('all 窗口：从第一条记录到本周', () => {
  const win = buildWindow('all', now, ROWS)
  assert.equal(win.weeks[0].week_start, '2026-09-21')
  assert.equal(win.weeks[win.weeks.length - 1].week_start, '2026-11-23')
})

test('weekly：未提交周为 null，不补 0（AC-10）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  assert.equal(t.weekly.length, 12)
  const byStart = new Map(t.weekly.filter(Boolean).map((w) => [w.week_start, w]))
  assert.equal(byStart.size, 3)
  assert.deepEqual(byStart.get('2026-10-05'), { iso_year: 2026, iso_week: 0, week_start: '2026-10-05', score: 11, max_score: 12 })
  assert.equal(t.weekly.filter((w) => w === null).length, 9)
})

test('expected/submitted/submit_rate：应提交 = 真的发出过链接的周（SPEC §15 偏离 2）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  assert.equal(t.expected_weeks, 4)
  assert.equal(t.submitted_weeks, 3)
  assert.equal(t.submit_rate, 0.75)
})

test('monthly 长度由 range 定死（不是由数据定死）', () => {
  // 12w：当前月往前 12 个月
  const m12 = buildMonthList('12w', now, ROWS)
  assert.equal(m12.length, 12)
  assert.equal(m12[11], '2026-11')
  assert.equal(m12[0], '2025-12')
  // year：本年 1–12 月，未来月份也占位（值为 null，不画 0）
  const my = buildMonthList('year', now, ROWS)
  assert.equal(my.length, 12)
  assert.equal(my[0], '2026-01')
  assert.equal(my[11], '2026-12')
  // all：首条记录月到今天，不足 12 项补到 12
  const ma = buildMonthList('all', now, ROWS)
  assert.equal(ma.length, 12)
  assert.equal(ma[11], '2026-11')
  const za = buildMonthList('all', now, [])
  assert.equal(za.length, 12)
})

test('monthly 聚合按年月，与 12w 的 weekly 窗口无关（跨年的月份也要有柱）', () => {
  const rows = [...ROWS, row('2025-12-15', { score: 8, max: 12 })] // 在 12 个月里，但不在 12w 周窗口里
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows, answers: [], questionTotal: 12 })
  assert.equal(t.monthly.length, 12)
  assert.deepEqual(t.monthly[0], { ym: '2025-12', avg_score: 8, count: 1 })
  assert.equal(t.weekly.filter(Boolean).length, 3) // 周窗口仍只含 3 周
})

test('monthly：分母是该月提交周数，无提交月为 null（AC-09）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS, questionTotal: 12 })
  const sep = t.monthly.find((m) => m && m.ym === '2026-09')
  assert.deepEqual(sep, { ym: '2026-09', avg_score: 9, count: 1 })
  const oct = t.monthly.find((m) => m && m.ym === '2026-10')
  assert.deepEqual(oct, { ym: '2026-10', avg_score: 8, count: 2 })
  // 11 月窗口内有周但没提交 → null（不画 0）
  assert.equal(t.monthly.length, 12)
  assert.equal(t.monthly[11], null)
  assert.equal(t.monthly.filter(Boolean).length, 2)
})

test('scale_max = 题库总题数，不随 range 变、不随停用变', () => {
  for (const range of ['12w', 'year', 'all']) {
    const t = buildTrends({ range, now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS, questionTotal: 12 })
    assert.equal(t.scale_max, 12, range)
  }
  // 停用一题后 max_score 会变 11，但 scale_max 仍是题库总数 12
  const rows = [...ROWS, row('2026-11-02', { score: 9, max: 11 })]
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows, answers: [], questionTotal: 12 })
  assert.equal(t.scale_max, 12)
  assert.equal(t.weekly.filter(Boolean).some((w) => w.max_score === 11), true)
})

test('laws：rate = yes/answered，4/9 → 0.444（AC-11）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  const l1 = t.laws.find((l) => l.law === 'L1')
  assert.deepEqual(l1, { law: 'L1', yes: 4, answered: 9, rate: 0.444 })
  const l2 = t.laws.find((l) => l.law === 'L2')
  assert.deepEqual(l2, { law: 'L2', yes: 0, answered: 0, rate: 0 })
})

test('extremes 只在 range=year 返回', () => {
  const w = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  assert.equal(w.extremes, null)
  const y = buildTrends({ range: 'year', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  assert.deepEqual(y.extremes, {
    max: { iso_year: 2026, iso_week: 0, score: 11 },
    min: { iso_year: 2026, iso_week: 0, score: 5 },
  })
})

test('max_score_changes：相邻已提交周满分变化点（AC-13）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: ROWS, answers: ANSWERS })
  assert.deepEqual(t.max_score_changes, [{ week_start: '2026-10-26', from: 12, to: 11 }])
})

test('零记录：weekly/monthly/laws 全空、提交率 0、不抛错（AC-16）', () => {
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: [], answers: [] })
  assert.equal(t.submitted_weeks, 0)
  assert.equal(t.expected_weeks, 0)
  assert.equal(t.submit_rate, 0)
  assert.equal(t.weekly.filter(Boolean).length, 0)
  assert.equal(t.monthly.filter(Boolean).length, 0)
  assert.deepEqual(t.laws.map((l) => l.answered), [0, 0, 0, 0])
  assert.deepEqual(t.max_score_changes, [])
  assert.equal(t.extremes, null)
})

test('区间外的记录不参与统计', () => {
  const outside = [row('2025-06-02', { score: 12, max: 12 }), ...ROWS]
  const t = buildTrends({ range: '12w', now, timezone: 'Asia/Shanghai', rows: outside, answers: [] })
  assert.equal(t.submitted_weeks, 3)
  assert.equal(t.expected_weeks, 4)
})
