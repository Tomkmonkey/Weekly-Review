// 边界校验原语（SPEC §10.9：校验只放在边界，route 入口一处）。
// 不用 zod/joi —— 18 个端点，5 个原语够用。
import { AppError, ERR } from './errors.js'
import { isValidTimezone } from '../domain/clock.js'

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
const EMAIL = /^[^\s@,]+@[^\s@,]+\.[^\s@,]{2,}$/

export function badParam(field, reason) {
  return new AppError(ERR.PARAM, { message: `参数不对：${field}`, data: { field, reason } })
}

export function str(v, { field, min = 0, max = 100000, trim = true } = {}) {
  if (typeof v !== 'string') throw badParam(field, '必须是字符串')
  const s = trim ? v.trim() : v
  if (s.length < min) throw badParam(field, `至少要 ${min} 个字符`)
  if (s.length > max) throw badParam(field, `最多 ${max} 个字符`)
  return s
}

export function optionalStr(v, opts) {
  if (v === undefined || v === null) return undefined
  return str(v, opts)
}

export function int(v, { field, min = -Infinity, max = Infinity } = {}) {
  const n = typeof v === 'number' ? v : Number(v)
  if (!Number.isInteger(n)) throw badParam(field, '必须是整数')
  if (n < min) throw badParam(field, `不能小于 ${min}`)
  if (n > max) throw badParam(field, `不能大于 ${max}`)
  return n
}

export function bool01(v, { field } = {}) {
  if (v === true || v === 1 || v === '1') return 1
  if (v === false || v === 0 || v === '0') return 0
  throw badParam(field, '必须是 0 或 1')
}

export function oneOf(v, list, { field } = {}) {
  if (!list.includes(v)) throw badParam(field, `必须是 ${list.join(' / ')} 之一`)
  return v
}

export function timeOfDay(v, { field } = {}) {
  if (typeof v !== 'string' || !HHMM.test(v)) throw badParam(field, '必须是 HH:mm（00:00–23:59）')
  return v
}

export function timezone(v, { field } = {}) {
  if (!isValidTimezone(v)) throw badParam(field, '不是合法的 IANA 时区名')
  return v
}

export function email(v, { field } = {}) {
  const s = str(v, { field, min: 3, max: 254 })
  if (!EMAIL.test(s)) throw badParam(field, '不是合法邮箱地址')
  return s
}

// 逗号分隔收件人，1–3 个；空串表示不发信，单独处理
export function emailList(v, { field, maxCount = 3 } = {}) {
  const raw = str(v, { field, min: 0, max: 500 })
  if (raw === '') return ''
  const parts = raw.split(',').map((x) => x.trim()).filter((x) => x !== '')
  if (parts.length === 0) return ''
  if (parts.length > maxCount) throw badParam(field, `最多 ${maxCount} 个收件人`)
  return parts.map((p) => email(p, { field })).join(',')
}

export function boolFlag(v) {
  return v === true
}

// 写接口必须 application/json（SPEC §7.6 第 2 条前置条件：堵住「表单 + SameSite 被绕过」）
export function rejectNonJsonWrites(req, res, next) {
  if (!['POST', 'PATCH', 'PUT', 'DELETE'].includes(req.method)) return next()
  const hasBody = Number(req.headers['content-length'] ?? 0) > 0 || Boolean(req.headers['transfer-encoding'])
  if (!hasBody) return next()
  const ct = String(req.headers['content-type'] ?? '').toLowerCase()
  if (!ct.startsWith('application/json')) {
    return next(new AppError(ERR.NOT_JSON, { message: '请求格式不对' }))
  }
  return next()
}
