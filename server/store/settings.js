// settings 表读写 + 类型转换 + 默认值。SPEC §3.5 是唯一真源，默认值只在本文件出现（§10.8）。
import { getDb } from '../db/open.js'
import { log } from '../log.js'
import { isValidTimezone } from '../domain/clock.js'

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/

// type: int | str | time | tz | secret | bool
const SPEC = {
  send_weekday: { type: 'int', def: 1, min: 1, max: 7 },
  send_time: { type: 'time', def: '08:00' },
  timezone: { type: 'tz', def: 'Asia/Shanghai' },
  recipients: { type: 'str', def: '' },
  from_name: { type: 'str', def: 'Weekly Review' },
  smtp_host: { type: 'str', def: 'smtp.163.com' },
  smtp_port: { type: 'int', def: 465, min: 1, max: 65535 },
  smtp_secure: { type: 'str', def: 'ssl' },
  smtp_user: { type: 'str', def: '' },
  smtp_pass: { type: 'secret', def: '' },
  reminder_enabled: { type: 'bool', def: 1 },
  reminder_weekday: { type: 'int', def: 3, min: 1, max: 7 },
  reminder_time: { type: 'time', def: '20:00' },
  link_ttl_days: { type: 'int', def: 7, min: 1, max: 30 },
  admin_password_hash: { type: 'secret', def: '' },
  session_version: { type: 'int', def: 0, min: 0 },
  auth_fail_count: { type: 'int', def: 0, min: 0 },
  auth_lock_until: { type: 'int', def: 0, min: 0 },
  backup_last_at: { type: 'int', def: 0, min: 0 },
  backup_last_ok: { type: 'bool', def: 0 },
  base_url: { type: 'str', def: '' },
}

export const SETTINGS_KEYS = Object.keys(SPEC)
export const SECRET_KEYS = ['smtp_pass', 'admin_password_hash']

function coerce(key, raw) {
  const spec = SPEC[key]
  if (!spec) return undefined
  if (raw === null || raw === undefined || raw === '') {
    // 空串只在 secret/str 上合法；其余退回默认
    if (spec.type === 'str' || spec.type === 'secret') return ''
    return spec.def
  }
  if (spec.type === 'int' || spec.type === 'bool') {
    const n = Number(raw)
    if (!Number.isInteger(n)) return invalid(key, raw, spec)
    if (spec.type === 'bool') {
      if (n !== 0 && n !== 1) return invalid(key, raw, spec)
      return n
    }
    if (spec.min !== undefined && n < spec.min) return invalid(key, raw, spec)
    if (spec.max !== undefined && n > spec.max) return invalid(key, raw, spec)
    return n
  }
  const s = String(raw)
  if (spec.type === 'time') return HHMM.test(s) ? s : invalid(key, raw, spec)
  if (spec.type === 'tz') return isValidTimezone(s) ? s : invalid(key, raw, spec)
  return s
}

function invalid(key, raw, spec) {
  // 配置在库里被手改坏时：退回默认并大声记日志，绝不因配置脏值让服务挂掉（§10.7）
  log.error('settings.invalid_value', { key, reason: `期望 ${spec.type}，得到 ${String(raw).slice(0, 40)}，已退回默认值` })
  return spec.def
}

export function getAll() {
  const rows = getDb().prepare('SELECT key, value FROM settings').all()
  const raw = Object.fromEntries(rows.map((r) => [r.key, r.value]))
  const out = {}
  for (const [key, spec] of Object.entries(SPEC)) out[key] = coerce(key, raw[key], spec)
  return out
}

export function get(key) {
  const all = getAll()
  return all[key]
}

export function getRaw(key) {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key)
  return row ? row.value : null
}

function maskSecret(secret) {
  if (!secret) return ''
  const tail = secret.length <= 4 ? secret : secret.slice(-4)
  return `••••••${tail}`
}

// 对外可见形态：两个 secret 永不出现在响应里（AC-15）
export function getPublic() {
  const all = getAll()
  const out = {}
  for (const key of SETTINGS_KEYS) {
    if (SECRET_KEYS.includes(key)) continue
    out[key] = all[key]
  }
  return {
    ...out,
    smtp_pass_set: all.smtp_pass !== '',
    smtp_pass_masked: maskSecret(all.smtp_pass),
    password_set: all.admin_password_hash !== '',
    smtp_configured: all.smtp_user !== '' && all.smtp_pass !== '',
  }
}

export function setMany(patch, now = Date.now()) {
  const db = getDb()
  const stmt = db.prepare(
    `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
  )
  const tx = db.transaction((entries) => {
    for (const [key, value] of entries) {
      if (!SPEC[key]) continue
      const v = value === null || value === undefined ? '' : String(value)
      stmt.run(key, v, now)
    }
  })
  tx(Object.entries(patch).filter(([k]) => SPEC[k]))
}

export function bumpSessionVersion(now = Date.now()) {
  const cur = get('session_version')
  setMany({ session_version: cur + 1 }, now)
  return cur + 1
}

export function applyDefaults() {
  // 首次启动补齐缺失键（已存在的键不动）
  const db = getDb()
  const existing = new Set(db.prepare('SELECT key FROM settings').all().map((r) => r.key))
  const missing = {}
  for (const [key, spec] of Object.entries(SPEC)) if (!existing.has(key)) missing[key] = spec.def
  if (Object.keys(missing).length > 0) setMany(missing)
  return Object.keys(missing)
}
