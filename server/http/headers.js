// 全站安全响应头（SPEC §7.7）。
// CSP 的 script-src 'self' / style-src 'self' 意味着不允许内联脚本与样式
// —— scripts/build.mjs 第 2 条门禁就是为这条存在的。
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self'",
  "img-src 'self' data:",
  "connect-src 'self'",
  "form-action 'none'",
  "frame-ancestors 'none'",
  "base-uri 'none'",
].join('; ')

export function headers(req, res, next) {
  res.set('Content-Security-Policy', CSP)
  res.set('X-Content-Type-Options', 'nosniff')
  res.set('Referrer-Policy', 'no-referrer')
  res.set('X-Frame-Options', 'DENY')
  res.set('X-Robots-Tag', 'noindex, nofollow')
  if (req.secure) res.set('Strict-Transport-Security', 'max-age=31536000')
  next()
}
