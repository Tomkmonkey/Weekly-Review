import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isoLocal, isValidTimezone, localNow, localToEpoch, minutesOf, nextOccurrence } from '../server/domain/clock.js'

test('localNow 只依赖传入的 tz，不依赖进程 TZ', () => {
  // 2026-11-23T00:00:00Z
  const ms = Date.UTC(2026, 10, 23, 0, 0, 0)
  assert.deepEqual(localNow('Asia/Shanghai', ms), {
    y: 2026,
    mo: 11,
    d: 23,
    h: 8,
    mi: 0,
    s: 0,
    dow: 1,
    minutes: 480,
    date: '2026-11-23',
  })
  // 同一时刻换个时区必须是不同的墙钟（证明不是拿进程本地时间糊的）
  const ny = localNow('America/New_York', ms)
  assert.equal(ny.h, 19)
  assert.equal(ny.d, 22)
  assert.notEqual(ny.date, localNow('Asia/Shanghai', ms).date)
})

test('localNow 对非法时区退回默认值而不是抛错', () => {
  const ln = localNow('Not/AZone', Date.UTC(2026, 10, 23, 0, 0, 0))
  assert.equal(ln.h, 8)
})

test('isValidTimezone 表驱动', () => {
  const cases = [
    ['Asia/Shanghai', true],
    ['Europe/London', true],
    ['UTC', true],
    ['Not/AZone', false],
    ['', false],
    ['Asia/Shanghai; DROP', false],
  ]
  for (const [tz, ok] of cases) assert.equal(isValidTimezone(tz), ok, tz)
})

test('minutesOf 表驱动', () => {
  const cases = [
    ['00:00', 0],
    ['08:00', 480],
    ['20:30', 1230],
    ['23:59', 1439],
    ['24:00', null],
    ['8:00', null],
    ['08:60', null],
    ['', null],
    [null, null],
  ]
  for (const [input, expected] of cases) assert.equal(minutesOf(input), expected, String(input))
})

test('localToEpoch 与 localNow 往返一致（含跨日）', () => {
  const cases = [
    ['Asia/Shanghai', 2026, 11, 23, 8, 0],
    ['Asia/Shanghai', 2026, 12, 28, 20, 0],
    ['America/New_York', 2026, 11, 23, 8, 0],
    ['Europe/London', 2026, 7, 1, 9, 30],
  ]
  for (const [tz, y, mo, d, h, mi] of cases) {
    const ms = localToEpoch(tz, y, mo, d, h, mi)
    const back = localNow(tz, ms)
    assert.equal(back.y, y, `${tz} ${y}-${mo}-${d} ${h}:${mi}`)
    assert.equal(back.mo, mo)
    assert.equal(back.d, d)
    assert.equal(back.h, h)
    assert.equal(back.mi, mi)
  }
})

test('isoLocal 带偏移，SH 是 +08:00，纽约冬令时是 -05:00', () => {
  assert.equal(isoLocal(Date.UTC(2026, 10, 23, 0, 0, 0), 'Asia/Shanghai'), '2026-11-23T08:00:00+08:00')
  assert.equal(isoLocal(Date.UTC(2026, 10, 23, 13, 0, 0), 'America/New_York'), '2026-11-23T08:00:00-05:00')
})

test('nextOccurrence 严格在未来，且落在指定星期与时刻', () => {
  const cases = [
    // 周一 08:30 本地（已过点）→ 下周一
    { nowMs: Date.UTC(2026, 10, 23, 0, 30), weekday: 1, time: '08:00', expectDate: '2026-11-30' },
    // 周一 07:30 本地（还没到）→ 当天
    { nowMs: Date.UTC(2026, 10, 22, 23, 30), weekday: 1, time: '08:00', expectDate: '2026-11-23' },
    // 周三 → 下周一
    { nowMs: Date.UTC(2026, 10, 25, 4, 0), weekday: 1, time: '08:00', expectDate: '2026-11-30' },
  ]
  for (const c of cases) {
    const ms = nextOccurrence({ tz: 'Asia/Shanghai', weekday: c.weekday, time: c.time, nowMs: c.nowMs })
    const ln = localNow('Asia/Shanghai', ms)
    assert.ok(ms > c.nowMs, '必须严格未来')
    assert.equal(ln.dow, c.weekday)
    assert.equal(ln.minutes, minutesOf(c.time))
    assert.equal(ln.date, c.expectDate)
  }
})

test('nextOccurrence 对非法输入返回 null', () => {
  assert.equal(nextOccurrence({ tz: 'Asia/Shanghai', weekday: 9, time: '08:00', nowMs: Date.now() }), null)
  assert.equal(nextOccurrence({ tz: 'Asia/Shanghai', weekday: 1, time: 'bad', nowMs: Date.now() }), null)
})
