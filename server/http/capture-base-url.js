// BASE_URL 留空（Docker 直连模式）时，登录后台会把当前访问地址记到 settings.base_url。
// 邮件里的填写链接靠这个地址拼；显式设置 BASE_URL 时永远以环境变量为准。
//
// 安全边界：只接受与本次请求 {protocol}://{Host} 完全一致的 Origin/Referer。
// 管理端的写请求已经过 csrfGuard 的 Origin 校验，这里再校验一次，避免 Host/Origin 被伪造。
import { getConfig } from '../config.js'
import { setMany } from '../store/settings.js'

function originOf(value) {
  try {
    const u = new URL(value)
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return ''
    return `${u.protocol}//${u.host}`
  } catch {
    return ''
  }
}

export function captureBaseUrl(req) {
  const cfg = getConfig()
  if (cfg.baseUrl || !cfg.baseUrlAuto) return ''

  const origin = originOf(req.get('origin') || req.get('referer') || '')
  const requestOrigin = `${req.protocol}://${req.get('host')}`
  if (!origin || origin !== requestOrigin) return ''

  setMany({ base_url: origin })
  return origin
}
