// Origin/Referer 同源校验，只挂在写接口（SPEC §7.6 第 3 条前置条件）。
// 注意：这个校验与 SameSite=Strict + 强制 JSON 三者是一组，缺一条就必须补 CSRF token。
import { getConfig } from '../config.js'
import { AppError, ERR } from './errors.js'

const SAFE_METHODS = ['GET', 'HEAD', 'OPTIONS']

function originOf(url) {
  try {
    const u = new URL(url)
    return `${u.protocol}//${u.host}`
  } catch {
    return null
  }
}

export function csrfGuard(req, res, next) {
  if (SAFE_METHODS.includes(req.method)) return next()
  const cfg = getConfig()
  const source = req.get('origin') || req.get('referer') || ''
  if (!source) {
    return next(new AppError(ERR.ORIGIN_FORBIDDEN, { message: '请求来源不被允许', data: { reason: '缺少 Origin 与 Referer' } }))
  }
  const given = originOf(source)
  const allowed = new Set([originOf(cfg.baseUrl), `${req.protocol}://${req.get('host')}`])
  if (!given || !allowed.has(given)) {
    return next(
      new AppError(ERR.ORIGIN_FORBIDDEN, {
        message: '请求来源不被允许',
        data: { reason: `来源 ${given ?? '(非法)'} 不在允许列表` },
      }),
    )
  }
  return next()
}
