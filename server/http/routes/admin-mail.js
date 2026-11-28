// E1 测试信 / E2 发信日志 / E3 手工发信 / E4 状态条
import { Router } from 'express'
import { getConfig } from '../../config.js'
import { getAll } from '../../store/settings.js'
import * as mailLog from '../../store/mail-log.js'
import * as weeks from '../../store/weeks.js'
import { isoLocal, localNow, nextOccurrence } from '../../domain/clock.js'
import { isoWeekOf } from '../../domain/iso-week.js'
import { buildTest } from '../../mail/templates.js'
import { isConfigured } from '../../mail/transport.js'
import { send } from '../../mail/send.js'
import { sendReminderNow, sendWeeklyNow } from '../../scheduler/dispatch.js'
import { AppError, ERR, ok } from '../errors.js'
import { email, int, oneOf } from '../validate.js'
import { captureBaseUrl } from '../capture-base-url.js'

const router = Router()

function recipientsOf(st) {
  return String(st.recipients ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s !== '')
}

router.post('/mail/test', async (req, res) => {
  captureBaseUrl(req)
  const st = getAll()
  const now = Date.now()
  if (!isConfigured(st)) throw new AppError(ERR.SMTP_NOT_CONFIGURED, { message: '邮件通道未配置' })

  const body = req.body ?? {}
  const fallback = recipientsOf(st)[0] || st.smtp_user
  const to = body.to === undefined || body.to === '' ? fallback : email(body.to, { field: 'to' })
  if (!to) throw new AppError(ERR.PARAM, { message: '参数不对：to', data: { field: 'to', reason: '没有收件人' } })

  const cfg = getConfig()
  const baseUrl = cfg.baseUrl || st.base_url
  if (!baseUrl) {
    throw new AppError(ERR.PARAM, {
      message: '还没有记录站点地址：请用浏览器打开后台页并登录一次',
      data: { field: 'base_url' },
    })
  }
  const tpl = buildTest({ baseUrl, at: isoLocal(now, st.timezone) })
  const r = await send({ to, subject: tpl.subject, text: tpl.text, html: tpl.html })

  // 侧记 mail_log，不改任何 weeks 状态
  mailLog.add(
    { weekId: null, kind: 'test', to, subject: tpl.subject, ok: r.ok, smtpCode: r.smtp_code, smtpResponse: r.smtp_response },
    now,
  )

  if (!r.ok) {
    // AC-14：原始错误码与原文必须透出，用户要靠它去搜 163 授权码问题
    throw new AppError(ERR.SMTP_FAILED, {
      message: '邮件发送失败',
      data: { ok: false, smtp_code: r.smtp_code, smtp_message: r.smtp_response, to },
    })
  }
  return ok(res, { ok: true, smtp_code: r.smtp_code, smtp_response: r.smtp_response, to })
})

router.get('/mail/logs', (req, res) => {
  const st = getAll()
  const raw = req.query.limit
  const limit = raw === undefined ? 30 : int(raw, { field: 'limit', min: 1, max: 200 })
  const items = mailLog.recent(limit).map((m) => ({
    id: m.id,
    kind: m.kind,
    iso_year: m.iso_year ?? null,
    iso_week: m.iso_week ?? null,
    to: m.to_addr,
    subject: m.subject,
    ok: m.ok === 1,
    smtp_code: m.smtp_code,
    created_at: isoLocal(m.created_at, st.timezone),
    created_at_ms: m.created_at,
  }))
  return ok(res, { items, limit })
})

router.post('/dispatch/now', async (req, res) => {
  captureBaseUrl(req)
  const st = getAll()
  const body = req.body ?? {}
  const kind = oneOf(body.kind, ['weekly', 'reminder'], { field: 'kind' })
  const now = Date.now()
  const ln = localNow(st.timezone, now)
  const cur = isoWeekOf(ln.y, ln.mo, ln.d)
  let week = weeks.ensureWeekRow(cur, now)

  if (kind === 'reminder' && week.submitted_at !== null) {
    throw new AppError(ERR.ALREADY_SUBMITTED, { message: '本周已填写，无需提醒' })
  }

  if (kind === 'weekly') {
    if (week.sent_at !== null) {
      if (body.force !== true) {
        throw new AppError(ERR.ALREADY_SUBMITTED, {
          message: '本周邮件已发过，需要重发请带 force: true',
          data: { reason: 'already_sent' },
        })
      }
      // 唯一「撤销已发」入口：重置后走正常占位
      weeks.resetSent(week.id, now)
      week = weeks.findById(week.id)
    }
    const r = await sendWeeklyNow({ st, week, nowMs: now })
    return respond(res, r, 'weekly')
  }

  if (week.reminder_sent_at !== null) {
    if (body.force !== true) {
      throw new AppError(ERR.ALREADY_SUBMITTED, {
        message: '本周提醒已发过，需要重发请带 force: true',
        data: { reason: 'already_sent' },
      })
    }
    weeks.resetReminderSent(week.id, now)
    week = weeks.findById(week.id)
  }
  const r = await sendReminderNow({ st, week, nowMs: now })
  return respond(res, r, 'reminder')
})

function respond(res, r, kind) {
  if (r.ok) return ok(res, { ok: true, kind, smtp_code: r.smtp_code, smtp_response: r.smtp_response })
  if (r.reason === 'smtp_not_configured') throw new AppError(ERR.SMTP_NOT_CONFIGURED, { message: '邮件通道未配置' })
  if (r.reason === 'no_recipients') {
    throw new AppError(ERR.PARAM, { message: '参数不对：recipients', data: { field: 'recipients', reason: '还没设置收件人' } })
  }
  if (r.reason === 'base_url_not_set') {
    throw new AppError(ERR.PARAM, { message: '还没有记录站点地址：请用浏览器打开后台页并登录一次', data: { field: 'base_url' } })
  }
  throw new AppError(ERR.SMTP_FAILED, {
    message: '邮件发送失败',
    data: { ok: false, smtp_code: r.smtp_code ?? 'EUNKNOWN', smtp_message: r.smtp_response ?? '', reason: r.reason },
  })
}

router.get('/status', (req, res) => {
  const st = getAll()
  const cfg = getConfig()
  const now = Date.now()
  const ln = localNow(st.timezone, now)
  const cur = isoWeekOf(ln.y, ln.mo, ln.d)
  const week = weeks.findByIso(cur.iso_year, cur.iso_week)
  const last = mailLog.lastResult()
  const lockUntil = st.auth_lock_until > now ? st.auth_lock_until : null

  const weeklyAt = nextOccurrence({ tz: st.timezone, weekday: st.send_weekday, time: st.send_time, nowMs: now })
  const reminderAt =
    st.reminder_enabled === 1
      ? nextOccurrence({ tz: st.timezone, weekday: st.reminder_weekday, time: st.reminder_time, nowMs: now })
      : null

  return ok(res, {
    smtp_configured: isConfigured(st),
    last_mail: last
      ? { ok: last.ok === 1, kind: last.kind, smtp_code: last.smtp_code, at: isoLocal(last.created_at, st.timezone), at_ms: last.created_at }
      : null,
    consecutive_failures: mailLog.consecutiveFailures(),
    next_weekly_at: weeklyAt === null ? null : isoLocal(weeklyAt, st.timezone),
    next_weekly_at_ms: weeklyAt,
    next_reminder_at: reminderAt === null ? null : isoLocal(reminderAt, st.timezone),
    next_reminder_at_ms: reminderAt,
    this_week: {
      iso_year: cur.iso_year,
      iso_week: cur.iso_week,
      sent: Boolean(week && week.sent_at !== null),
      submitted: Boolean(week && week.submitted_at !== null),
    },
    last_backup: st.backup_last_at > 0
      ? { ok: st.backup_last_ok === 1, at: isoLocal(st.backup_last_at, st.timezone), at_ms: st.backup_last_at }
      : null,
    auth_locked_until: lockUntil,
    version: cfg.version,
  })
})

export default router
