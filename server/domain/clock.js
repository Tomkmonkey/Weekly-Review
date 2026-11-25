// 按配置时区算当地时间，不依赖进程 TZ（SPEC §6.3）。
// 禁止：new Date().getHours()、toLocaleString() 后切片、process.env.TZ = tz。
const cache = new Map()

function fmtFor(tz) {
  let f = cache.get(tz)
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone: tz,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    })
    cache.set(tz, f)
  }
  return f
}

const pad2 = (n) => String(n).padStart(2, '0')

export function isValidTimezone(tz) {
  if (typeof tz !== 'string' || tz.trim() === '') return false
  try {
    fmtFor(tz).format(new Date(0))
    return true
  } catch {
    return false
  }
}

export function localNow(tz, ms = Date.now()) {
  const safeTz = isValidTimezone(tz) ? tz : 'Asia/Shanghai'
  const p = Object.fromEntries(fmtFor(safeTz).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  const y = +p.year
  const mo = +p.month
  const d = +p.day
  return {
    y,
    mo,
    d,
    h: +p.hour,
    mi: +p.minute,
    s: +p.second,
    dow: new Date(Date.UTC(y, mo - 1, d)).getUTCDay() || 7, // 1=周一 … 7=周日
    minutes: +p.hour * 60 + +p.minute,
    date: `${y}-${pad2(mo)}-${pad2(d)}`,
  }
}

// 'HH:mm' → 分钟数
export function minutesOf(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? ''))
  if (!m) return null
  return +m[1] * 60 + +m[2]
}

// 本地墙钟时间 → epoch ms。做法：先假设墙钟就是 UTC，再用该时刻的真实偏移修正（迭代 2 次覆盖 DST 边界）。
export function localToEpoch(tz, y, mo, d, h, mi) {
  const targetAsUtc = Date.UTC(y, mo - 1, d, h, mi, 0)
  let epoch = targetAsUtc
  for (let i = 0; i < 2; i += 1) {
    const ln = localNow(tz, epoch)
    const asUtc = Date.UTC(ln.y, ln.mo - 1, ln.d, ln.h, ln.mi, 0)
    const delta = targetAsUtc - asUtc
    if (delta === 0) break
    epoch += delta
  }
  return epoch
}

// epoch ms → 带偏移的 ISO 8601（SPEC §4.1：时间输出一律带偏移）
export function isoLocal(ms, tz = 'Asia/Shanghai') {
  const whole = Math.floor(Number(ms) / 1000) * 1000
  const ln = localNow(tz, whole)
  const offsetMin = Math.round((Date.UTC(ln.y, ln.mo - 1, ln.d, ln.h, ln.mi, ln.s) - whole) / 60000)
  const sign = offsetMin >= 0 ? '+' : '-'
  const abs = Math.abs(offsetMin)
  return `${ln.y}-${pad2(ln.mo)}-${pad2(ln.d)}T${pad2(ln.h)}:${pad2(ln.mi)}:${pad2(ln.s)}${sign}${pad2(Math.floor(abs / 60))}:${pad2(abs % 60)}`
}

// 下一次「每周 weekday 的 HH:mm」（严格未来；今天已过则顺延 7 天）
export function nextOccurrence({ tz, weekday, time, nowMs = Date.now() }) {
  const target = minutesOf(time)
  if (target === null || !(weekday >= 1 && weekday <= 7)) return null
  const now = localNow(tz, nowMs)
  let delta = (weekday - now.dow + 7) % 7
  if (delta === 0 && target <= now.minutes) delta = 7
  const base = new Date(Date.UTC(now.y, now.mo - 1, now.d + delta))
  const y = base.getUTCFullYear()
  const mo = base.getUTCMonth() + 1
  const d = base.getUTCDate()
  return localToEpoch(tz, y, mo, d, Math.floor(target / 60), target % 60)
}
