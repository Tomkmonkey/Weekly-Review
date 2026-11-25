// 错误码表（SPEC §4.2 唯一真源）+ 统一错误中间件 + 响应信封。
import { log } from '../log.js'

export const ERR = {
  PARAM: 1001,
  NO_SESSION: 1002,
  BAD_PASSWORD: 1003,
  LOCKED: 1004,
  BAD_TOKEN: 1005,
  EXPIRED: 1006,
  QUESTIONS_CHANGED: 1007,
  ALREADY_SUBMITTED: 1008,
  NOT_FOUND: 1009,
  ORIGIN_FORBIDDEN: 1010,
  WEEK_EXISTS: 1011,
  SMTP_FAILED: 1012,
  NOT_JSON: 1013,
  INTERNAL: 1014,
  SMTP_NOT_CONFIGURED: 1015,
}

export const HTTP_STATUS = {
  1001: 400,
  1002: 401,
  1003: 401,
  1004: 429,
  1005: 404,
  1006: 410,
  1007: 409,
  1008: 409,
  1009: 404,
  1010: 403,
  1011: 409,
  1012: 502,
  1013: 415,
  1014: 500,
  1015: 503,
}

export const MESSAGE = {
  1001: '参数不对',
  1002: '请先登录',
  1003: '密码不对',
  1004: '错误次数过多，请稍后再试',
  1005: '这条链接无效',
  1006: '这条链接已过期',
  1007: '题库已变更，请刷新后重填',
  1008: '本周已填写，是否覆盖',
  1009: '记录不存在',
  1010: '请求来源不被允许',
  1011: '该周记录已存在',
  1012: '邮件发送失败',
  1013: '请求格式不对',
  1014: '服务出错了',
  1015: '邮件通道未配置',
}

export class AppError extends Error {
  constructor(code, { message, data, http } = {}) {
    super(message ?? MESSAGE[code] ?? '服务出错了')
    this.name = 'AppError'
    this.code = code
    this.data = data === undefined ? null : data
    this.http = http ?? HTTP_STATUS[code] ?? 500
  }
}

export function ok(res, data, status = 200) {
  return res.status(status).json({ code: 0, data: data ?? {}, message: '' })
}

export function notFoundHandler(req, res) {
  if (req.path.startsWith('/api/')) {
    return res.status(404).json({ code: ERR.NOT_FOUND, data: null, message: '记录不存在' })
  }
  return res.status(404).type('text/plain; charset=utf-8').send('页面不存在')
}

export function errorHandler(err, req, res, next) {
  if (res.headersSent) return next(err)

  if (err instanceof AppError) {
    if (err.http >= 500) log.error('http.app_error', { code: err.code, msg: err.message })
    return res.status(err.http).json({ code: err.code, data: err.data, message: err.message })
  }

  // body-parser 的两类：非 JSON / 超限
  if (err && err.type === 'entity.parse.failed') {
    return res.status(415).json({ code: ERR.NOT_JSON, data: null, message: MESSAGE[ERR.NOT_JSON] })
  }
  if (err && err.type === 'entity.too.large') {
    return res.status(413).json({ code: ERR.NOT_JSON, data: null, message: '请求体过大' })
  }

  log.error('http.unhandled', { method: req.method, path: req.path, err: String(err?.message ?? err) })
  return res.status(500).json({ code: ERR.INTERNAL, data: null, message: MESSAGE[ERR.INTERNAL] })
}
