// ISO 8601 周数学。纯函数，零依赖，零 IO。
// 硬规则：本文件只用 Date.UTC + getUTC* 做「日历算术」，绝不用于「现在几点」（那是 clock.js 的事）。
// new Date().getDay() 依赖进程时区，禁止出现在本文件。

const DAY_MS = 86400000
const pad2 = (n) => String(n).padStart(2, '0')

// 输入配置时区下的本地年/月/日 → { iso_year, iso_week, week_start }
export function isoWeekOf(y, mo, d) {
  const t = new Date(Date.UTC(y, mo - 1, d))
  const day = t.getUTCDay() || 7 // 周一=1 … 周日=7
  t.setUTCDate(t.getUTCDate() + 4 - day) // 挪到该周周四，周四定年
  const yearStart = new Date(Date.UTC(t.getUTCFullYear(), 0, 1))
  const iso_week = Math.ceil(((t - yearStart) / DAY_MS + 1) / 7)
  const monday = new Date(Date.UTC(y, mo - 1, d))
  monday.setUTCDate(monday.getUTCDate() - (day - 1))
  return {
    iso_year: t.getUTCFullYear(),
    iso_week,
    week_start: `${monday.getUTCFullYear()}-${pad2(monday.getUTCMonth() + 1)}-${pad2(monday.getUTCDate())}`,
  }
}

// 'YYYY-MM-DD' 加减天数，纯日历算术
export function addDays(dateStr, days) {
  const [y, mo, d] = dateStr.split('-').map(Number)
  const t = new Date(Date.UTC(y, mo - 1, d))
  t.setUTCDate(t.getUTCDate() + days)
  return `${t.getUTCFullYear()}-${pad2(t.getUTCMonth() + 1)}-${pad2(t.getUTCDate())}`
}

// 某个 ISO 周的周一日期
export function isoWeekStart(year, week) {
  const jan4 = new Date(Date.UTC(year, 0, 4))
  const day = jan4.getUTCDay() || 7
  const monday = new Date(Date.UTC(year, 0, 4 - (day - 1)))
  monday.setUTCDate(monday.getUTCDate() + (week - 1) * 7)
  return `${monday.getUTCFullYear()}-${pad2(monday.getUTCMonth() + 1)}-${pad2(monday.getUTCDate())}`
}

// 某年有多少个 ISO 周：12-28 永远落在该年最后一周
export function isoWeeksInYear(year) {
  return isoWeekOf(year, 12, 28).iso_week
}

// 由周一日期反推 { iso_year, iso_week, week_start }
export function weekEntryOf(weekStart) {
  const [y, mo, d] = weekStart.split('-').map(Number)
  return isoWeekOf(y, mo, d)
}

// 展示用：周区间与标签。week_end / label 一律读时算，不落库（SPEC §3.1）
export function weekRangeLabel(weekStart) {
  const [y, mo, d] = weekStart.split('-').map(Number)
  const { iso_year, iso_week } = isoWeekOf(y, mo, d)
  return {
    iso_year,
    iso_week,
    label: `${iso_year}-W${pad2(iso_week)}`,
    week_start: weekStart,
    week_end: addDays(weekStart, 6),
  }
}

// 区间内每个 ISO 周的周一日期（含首尾）
export function weekStartsBetween(fromStart, toStart) {
  const out = []
  let cur = fromStart
  let guard = 0
  while (cur <= toStart && guard < 1000) {
    out.push(cur)
    cur = addDays(cur, 7)
    guard += 1
  }
  return out
}
