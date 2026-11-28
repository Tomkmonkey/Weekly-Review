// 发信判定与执行（SPEC §6.4 / §6.5）。
// 三重防重发：① 进程内 inFlight ② 数据库占位 claim ③ weeks(iso_year, iso_week) UNIQUE。
import { randomBytes } from 'node:crypto'
import { getConfig } from '../config.js'
import { log, maskEmail } from '../log.js'
import * as weeks from '../store/weeks.js'
import * as events from '../store/events.js'
import * as mailLog from '../store/mail-log.js'
import { localToEpoch, minutesOf } from '../domain/clock.js'
import { weekRangeLabel } from '../domain/iso-week.js'
import { buildDigest, buildReminder, buildWeekly } from '../mail/templates.js'
import { isConfigured } from '../mail/transport.js'
import { send } from '../mail/send.js'

const CATCHUP_MS = 24 * 60 * 60 * 1000
const REMINDER_WINDOW_MS = 6 * 60 * 60 * 1000
const MAX_ATTEMPTS = 5

const inFlight = new Set()
// 主信与提醒共用同一个 token。库里只存哈希，所以明文只可能来自内存缓存；
// 进程重启后退化为「新 token」（旧链接失效），这点在 README 与回传里写明。
const tokenCache = new Map()
const TOKEN_CACHE_MAX = 200

function rememberToken(weekId, token) {
  tokenCache.set(weekId, token)
  if (tokenCache.size > TOKEN_CACHE_MAX) {
    const oldest = tokenCache.keys().next().value
    tokenCache.delete(oldest)
  }
}

// 本周计划时刻（本地墙钟 → epoch）。用差值判断是否在窗口内，避免「跨过午夜就判漏发」
function scheduledThisWeek(st, ln, weekday, time) {
  const target = minutesOf(time)
  if (target === null) return null
  const delta = weekday - ln.dow
  const base = new Date(Date.UTC(ln.y, ln.mo - 1, ln.d + delta))
  return localToEpoch(
    st.timezone,
    base.getUTCFullYear(),
    base.getUTCMonth() + 1,
    base.getUTCDate(),
    Math.floor(target / 60),
    target % 60,
  )
}

function skipOnce(week, detail, nowMs) {
  if (!events.hasSkip(week.id, detail)) {
    events.add('mail_skipped', week.id, detail, nowMs)
    log.warn('mail.skipped', { iso_year: week.iso_year, iso_week: week.iso_week, detail })
  }
  return { ok: false, reason: detail }
}

function recipientsOf(st) {
  return String(st.recipients ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

async function sendToAll({ st, week, kind, tpl, nowMs }) {
  const list = recipientsOf(st)
  let ok = true
  let first = null
  for (const to of list) {
    const r = await send({ to, subject: tpl.subject, text: tpl.text, html: tpl.html })
    mailLog.add(
      {
        weekId: week.id,
        kind,
        to,
        subject: tpl.subject,
        ok: r.ok,
        smtpCode: r.smtp_code,
        smtpResponse: r.smtp_response,
      },
      nowMs,
    )
    if (!r.ok) {
      ok = false
      if (!first) first = r
    }
    log.info(r.ok ? 'mail.sent' : 'mail.failed', {
      iso_year: week.iso_year,
      iso_week: week.iso_week,
      kind,
      to: maskEmail(to),
      smtp_code: r.smtp_code,
    })
  }
  if (list.length === 0) return { ok: false, reason: 'no_recipients' }
  if (ok) {
    const last = { ok: true, smtp_code: '250', smtp_response: 'accepted', to: list.join(',') }
    return last
  }
  return { ok: false, smtp_code: first?.smtp_code ?? 'EUNKNOWN', smtp_response: first?.smtp_response ?? '', reason: 'smtp_failed' }
}

// 主信核心：不看时间窗口，调用方负责判定
async function sendWeekly({ st, week, nowMs, manual = false }) {
  const key = `weekly-${week.iso_year}-${week.iso_week}`
  if (inFlight.has(key)) return { ok: false, reason: 'in_flight' }
  inFlight.add(key)
  try {
    if (!isConfigured(st)) return skipOnce(week, 'smtp_not_configured', nowMs)
    if (recipientsOf(st).length === 0) return skipOnce(week, 'no_recipients', nowMs)
    if (week.mail_attempts >= MAX_ATTEMPTS) return { ok: false, reason: 'too_many_attempts' }
    const cfg = getConfig()
    const baseUrl = cfg.baseUrl || st.base_url
    if (!baseUrl) return skipOnce(week, 'base_url_not_set', nowMs)
    if (weeks.claimWeekly(week.iso_year, week.iso_week, nowMs) !== 1) {
      return { ok: false, reason: 'already_claimed_or_sent' }
    }

    const token = randomBytes(32).toString('base64url')
    rememberToken(week.id, token)
    const tokenExpiresAt = nowMs + st.link_ttl_days * 86400000
    const wl = weekRangeLabel(week.week_start)
    const prev = weeks.previousSubmittedBefore(week.week_start)
    const digest = buildDigest({ prev, laws: prev ? weeks.lawStatsOf(prev.id) : [] })
    const tpl = buildWeekly({
      label: wl.label,
      weekStart: wl.week_start,
      weekEnd: wl.week_end,
      linkUrl: `${baseUrl}/f/${token}`,
      digest,
      baseUrl,
    })

    const result = await sendToAll({ st, week, kind: manual ? 'manual' : 'weekly', tpl, nowMs })
    if (result.ok) {
      weeks.markSent(week.id, { now: nowMs, token, token_expires_at: tokenExpiresAt })
      events.add('mail_sent', week.id, `kind=${manual ? 'manual' : 'weekly'}`, nowMs)
    } else {
      weeks.releaseClaim(week.id, nowMs)
      events.add('mail_failed', week.id, `smtp_code=${result.smtp_code ?? 'unknown'}`, nowMs)
    }
    return result
  } finally {
    inFlight.delete(key)
  }
}

async function sendReminder({ st, week, nowMs, manual = false }) {
  const key = `reminder-${week.iso_year}-${week.iso_week}`
  if (inFlight.has(key)) return { ok: false, reason: 'in_flight' }
  inFlight.add(key)
  try {
    if (!isConfigured(st)) return skipOnce(week, 'smtp_not_configured', nowMs)
    if (recipientsOf(st).length === 0) return skipOnce(week, 'no_recipients', nowMs)
    const cfg = getConfig()
    const baseUrl = cfg.baseUrl || st.base_url
    if (!baseUrl) return skipOnce(week, 'base_url_not_set', nowMs)
    if (weeks.claimReminder(week.id, nowMs) !== 1) return { ok: false, reason: 'already_claimed_or_sent' }

    let token = tokenCache.get(week.id)
    if (!token) {
      token = randomBytes(32).toString('base64url')
      rememberToken(week.id, token)
      // 缓存丢失（进程重启）：换新 token，但不延长有效期
      weeks.replaceToken(week.id, token, nowMs)
    }
    const wl = weekRangeLabel(week.week_start)
    const tpl = buildReminder({
      label: wl.label,
      weekStart: wl.week_start,
      weekEnd: wl.week_end,
      linkUrl: `${baseUrl}/f/${token}`,
      baseUrl,
    })

    const result = await sendToAll({ st, week, kind: manual ? 'manual' : 'reminder', tpl, nowMs })
    if (result.ok) {
      weeks.markReminderSent(week.id, nowMs)
      events.add('reminder_sent', week.id, `kind=${manual ? 'manual' : 'reminder'}`, nowMs)
    } else {
      weeks.releaseReminderClaim(week.id, nowMs)
      events.add('mail_failed', week.id, `smtp_code=${result.smtp_code ?? 'unknown'}`, nowMs)
    }
    return result
  } finally {
    inFlight.delete(key)
  }
}

export async function maybeSendWeekly(st, ln, nowMs, week) {
  if (week.sent_at !== null) return { ok: false, reason: 'already_sent' }
  const sched = scheduledThisWeek(st, ln, st.send_weekday, st.send_time)
  if (sched === null) return { ok: false, reason: 'bad_send_time' }
  if (nowMs < sched) return { ok: false, reason: 'not_yet' }
  if (nowMs - sched > CATCHUP_MS) return skipOnce(week, 'outside_catchup_window', nowMs)
  if (!st.recipients) return skipOnce(week, 'no_recipients', nowMs)
  if (!isConfigured(st)) return skipOnce(week, 'smtp_not_configured', nowMs)
  return sendWeekly({ st, week, nowMs, manual: false })
}

export async function maybeSendReminder(st, ln, nowMs, week) {
  if (st.reminder_enabled !== 1) return { ok: false, reason: 'reminder_disabled' }
  if (week.sent_at === null) return { ok: false, reason: 'weekly_not_sent' }
  if (week.submitted_at !== null) return { ok: false, reason: 'already_submitted' }
  if (week.reminder_sent_at !== null) return { ok: false, reason: 'reminder_sent' }
  const sched = scheduledThisWeek(st, ln, st.reminder_weekday, st.reminder_time)
  if (sched === null) return { ok: false, reason: 'bad_reminder_time' }
  if (nowMs < sched) return { ok: false, reason: 'not_yet' }
  if (nowMs - sched > REMINDER_WINDOW_MS) return skipOnce(week, 'outside_reminder_window', nowMs)
  if (!isConfigured(st)) return skipOnce(week, 'smtp_not_configured', nowMs)
  return sendReminder({ st, week, nowMs, manual: false })
}

// E3 手工发信：忽略时间窗口，仍走占位
export async function sendWeeklyNow({ st, week, nowMs }) {
  return sendWeekly({ st, week, nowMs, manual: true })
}

export async function sendReminderNow({ st, week, nowMs }) {
  return sendReminder({ st, week, nowMs, manual: true })
}
