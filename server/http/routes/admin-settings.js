// C1 GET / C2 PATCH /api/v1/admin/settings
// smtp_pass 与 admin_password_hash 永不出现在响应里（AC-15）。
import { Router } from 'express'
import { getConfig } from '../../config.js'
import { getPublic, setMany } from '../../store/settings.js'
import { AppError, ERR, ok } from '../errors.js'
import { bool01, emailList, int, oneOf, str, timeOfDay, timezone as tzCheck } from '../validate.js'
import { wake } from '../../scheduler/tick.js'
import { captureBaseUrl } from '../capture-base-url.js'

const router = Router()

const EFFECTS = {
  send_weekday: 'instant',
  send_time: 'instant',
  timezone: 'instant',
  recipients: 'instant',
  from_name: 'instant',
  smtp_host: 'instant',
  smtp_port: 'instant',
  smtp_secure: 'instant',
  smtp_user: 'instant',
  reminder_enabled: 'instant',
  reminder_weekday: 'instant',
  reminder_time: 'instant',
  link_ttl_days: 'instant',
  port: 'restart',
  data_dir: 'restart',
  log_level: 'restart',
  base_url: 'restart',
}
// 注意：effects 里不出现 smtp_pass / admin_password_hash —— 任何以 secret 字段名作 key
// 的结构都可能被前端误读成"值"，也会让"响应不含 smtp_pass"这条断言失效（AC-15）。
// 这两个字段的生效方式同样是 instant，前端按字段名硬编码即可。

// 由环境变量提供，页面只读展示（SPEC §15 偏离 3）
const ENV_ONLY = ['port', 'data_dir', 'log_level', 'base_url']

function view(extra = {}) {
  const cfg = getConfig()
  const pub = getPublic()
  return {
    ...pub,
    readonly_env: {
      port: cfg.port,
      data_dir: cfg.dataDir,
      log_level: cfg.logLevel,
      base_url: cfg.baseUrl || pub.base_url,
    },
    effects: EFFECTS,
    ...extra,
  }
}

router.get('/', (req, res) => {
  captureBaseUrl(req)
  return ok(res, view())
})

router.patch('/', (req, res) => {
  const body = req.body ?? {}
  const patch = {}
  const fields = []

  const attempt = (field, fn) => {
    try {
      const v = fn()
      if (v !== undefined) patch[field] = v
    } catch (e) {
      if (e instanceof AppError && e.code === ERR.PARAM) {
        fields.push({ field: e.data?.field ?? field, reason: e.data?.reason ?? e.message })
        return
      }
      throw e
    }
  }

  for (const key of ENV_ONLY) {
    if (body[key] !== undefined) {
      fields.push({ field: key, reason: '该项由环境变量提供，改 .env 后重启进程' })
    }
  }

  if (body.send_weekday !== undefined) attempt('send_weekday', () => int(body.send_weekday, { field: 'send_weekday', min: 1, max: 7 }))
  if (body.send_time !== undefined) attempt('send_time', () => timeOfDay(body.send_time, { field: 'send_time' }))
  if (body.timezone !== undefined) attempt('timezone', () => tzCheck(body.timezone, { field: 'timezone' }))
  if (body.recipients !== undefined) attempt('recipients', () => emailList(body.recipients, { field: 'recipients', maxCount: 3 }))
  if (body.from_name !== undefined) attempt('from_name', () => str(body.from_name, { field: 'from_name', min: 1, max: 60 }))
  if (body.smtp_host !== undefined) attempt('smtp_host', () => str(body.smtp_host, { field: 'smtp_host', min: 1, max: 200 }))
  if (body.smtp_port !== undefined) attempt('smtp_port', () => int(body.smtp_port, { field: 'smtp_port', min: 1, max: 65535 }))
  if (body.smtp_secure !== undefined) attempt('smtp_secure', () => oneOf(body.smtp_secure, ['ssl', 'starttls'], { field: 'smtp_secure' }))
  if (body.smtp_user !== undefined) attempt('smtp_user', () => str(body.smtp_user, { field: 'smtp_user', min: 0, max: 200 }))
  if (body.reminder_enabled !== undefined) attempt('reminder_enabled', () => bool01(body.reminder_enabled, { field: 'reminder_enabled' }))
  if (body.reminder_weekday !== undefined) attempt('reminder_weekday', () => int(body.reminder_weekday, { field: 'reminder_weekday', min: 1, max: 7 }))
  if (body.reminder_time !== undefined) attempt('reminder_time', () => timeOfDay(body.reminder_time, { field: 'reminder_time' }))
  if (body.link_ttl_days !== undefined) attempt('link_ttl_days', () => int(body.link_ttl_days, { field: 'link_ttl_days', min: 1, max: 30 }))

  // 授权码：空串/缺省 = 不修改（PRD 页面 3 的「留空表示不修改」）
  if (body.smtp_pass !== undefined) {
    attempt('smtp_pass', () => {
      const s = str(body.smtp_pass, { field: 'smtp_pass', min: 0, max: 200, trim: true })
      return s === '' ? undefined : s
    })
  }

  if (fields.length > 0) {
    throw new AppError(ERR.PARAM, { message: '参数不对', data: { fields } })
  }

  if (Object.keys(patch).length > 0) {
    setMany(patch)
    // 「即时生效」的落地：保存成功后立刻判定一次（不等下一 tick）
    wake()
  }

  return ok(res, view({ restart_required: [] }))
})

export default router
