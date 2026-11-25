import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  addDays,
  isoWeekOf,
  isoWeekStart,
  isoWeeksInYear,
  weekEntryOf,
  weekRangeLabel,
  weekStartsBetween,
} from '../server/domain/iso-week.js'

// SPEC §13.3 已实测的四条：实现不许与它对不上
const SPEC_CASES = [
  { input: [2026, 11, 23], iso_year: 2026, iso_week: 48, week_start: '2026-11-23' },
  { input: [2026, 12, 29], iso_year: 2026, iso_week: 53, week_start: '2026-12-28' },
  { input: [2027, 1, 1], iso_year: 2026, iso_week: 53, week_start: '2026-12-28' },
  { input: [2024, 12, 30], iso_year: 2025, iso_week: 1, week_start: '2024-12-30' },
]

test('isoWeekOf 与 SPEC 实测值一致', () => {
  for (const c of SPEC_CASES) {
    assert.deepEqual(isoWeekOf(...c.input), { iso_year: c.iso_year, iso_week: c.iso_week, week_start: c.week_start }, c.input.join('-'))
  }
})

test('周一/周日的边界：同一周必须落在同一个 week_start', () => {
  // 2026-11-23 是周一，2026-11-29 是同周周日
  assert.equal(isoWeekOf(2026, 11, 23).week_start, '2026-11-23')
  assert.equal(isoWeekOf(2026, 11, 29).week_start, '2026-11-23')
  assert.equal(isoWeekOf(2026, 11, 30).week_start, '2026-11-30')
})

test('跨年：12-31 属本周，次年 1-1 属上一年的最后一周', () => {
  assert.deepEqual(isoWeekOf(2026, 12, 31), { iso_year: 2026, iso_week: 53, week_start: '2026-12-28' })
  assert.deepEqual(isoWeekOf(2027, 1, 3), { iso_year: 2026, iso_week: 53, week_start: '2026-12-28' })
  assert.deepEqual(isoWeekOf(2027, 1, 4), { iso_year: 2027, iso_week: 1, week_start: '2027-01-04' })
})

test('53 周年不许硬编码 52', () => {
  const cases = [
    [2026, 53],
    [2025, 52],
    [2024, 52],
    [2020, 53],
    [2004, 53],
    [2001, 52],
  ]
  for (const [year, weeks] of cases) assert.equal(isoWeeksInYear(year), weeks, String(year))
  // 最后一周的周一反推必须回到同一周
  for (const [year, weeks] of cases) {
    const start = isoWeekStart(year, weeks)
    assert.deepEqual(isoWeekOf(...start.split('-').map(Number)), { iso_year: year, iso_week: weeks, week_start: start })
  }
})

test('isoWeekStart 与 isoWeekOf 互为逆运算（2024-2027 全部周）', () => {
  for (let year = 2024; year <= 2027; year += 1) {
    for (let week = 1; week <= isoWeeksInYear(year); week += 1) {
      const start = isoWeekStart(year, week)
      const back = isoWeekOf(...start.split('-').map(Number))
      assert.equal(back.iso_year, year, `${year}W${week}`)
      assert.equal(back.iso_week, week, `${year}W${week}`)
      assert.equal(back.week_start, start, `${year}W${week}`)
    }
  }
})

test('weekRangeLabel 读时算 week_end 与 label，不落库', () => {
  assert.deepEqual(weekRangeLabel('2026-11-23'), {
    iso_year: 2026,
    iso_week: 48,
    label: '2026-W48',
    week_start: '2026-11-23',
    week_end: '2026-11-29',
  })
  // 跨月
  assert.equal(weekRangeLabel('2026-12-28').week_end, '2027-01-03')
})

test('addDays 跨月跨年', () => {
  assert.equal(addDays('2026-12-28', 6), '2027-01-03')
  assert.equal(addDays('2026-03-01', -1), '2026-02-28')
  assert.equal(addDays('2024-03-01', -1), '2024-02-29') // 闰年
})

test('weekStartsBetween 含首尾且步长 7 天', () => {
  const list = weekStartsBetween('2026-09-07', '2026-11-23')
  assert.equal(list.length, 12)
  assert.equal(list[0], '2026-09-07')
  assert.equal(list[11], '2026-11-23')
  assert.equal(list[1], '2026-09-14')
  assert.deepEqual(weekStartsBetween('2026-01-05', '2026-01-04'), [])
})

test('weekEntryOf 由周一日期反推周号', () => {
  assert.deepEqual(weekEntryOf('2026-12-28'), { iso_year: 2026, iso_week: 53, week_start: '2026-12-28' })
})
