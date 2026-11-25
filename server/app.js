// express 装配。中间件顺序定死（SPEC §8.3）—— 顺序错了就是漏洞。
import express from 'express'
import { log, maskPath } from './log.js'
import { headers } from './http/headers.js'
import { errorHandler, notFoundHandler } from './http/errors.js'
import { rejectNonJsonWrites } from './http/validate.js'
import { csrfGuard } from './http/csrf.js'
import { requireSession } from './http/auth.js'
import { sendAdminHtml, sendFillHtml, sendTrendsHtml, serveStatic } from './http/static.js'
import healthRoutes from './http/routes/health.js'
import fillRoutes from './http/routes/fill.js'
import adminAuthRoutes from './http/routes/admin-auth.js'
import adminSettingsRoutes from './http/routes/admin-settings.js'
import adminQuestionsRoutes from './http/routes/admin-questions.js'
import adminMailRoutes from './http/routes/admin-mail.js'
import trendsRoutes from './http/routes/trends.js'
import weeksRoutes from './http/routes/weeks.js'
import exportRoutes from './http/routes/export.js'

function logRequest(req, res, next) {
  const start = process.hrtime.bigint()
  res.on('finish', () => {
    const durMs = Number((process.hrtime.bigint() - start) / 1000000n)
    log.info('http.request', {
      method: req.method,
      path: maskPath(req.originalUrl),
      status: res.statusCode,
      dur_ms: durMs,
    })
  })
  next()
}

export function createApp() {
  const app = express()
  app.disable('x-powered-by')
  // 反代后必须开，否则 req.secure 恒 false → Secure cookie 不下发 → 永远登不上
  app.set('trust proxy', 1)

  app.use(headers)
  app.use(logRequest)
  app.use('/api', (req, res, next) => {
    res.set('Cache-Control', 'no-store')
    next()
  })
  app.use(express.json({ limit: '64kb' }))
  // 写接口必须是 JSON：这是「不加 CSRF token」的第二个前置条件，勿删（SPEC §7.6）
  app.use('/api', rejectNonJsonWrites)
  app.use('/api/v1/admin', csrfGuard)

  // 具体先，通配后
  app.use('/api/v1', healthRoutes)
  app.use('/api/v1/fill', fillRoutes)
  app.use('/api/v1/admin', adminAuthRoutes) // login/session 必须先于 requireSession
  app.use('/api/v1/admin/settings', requireSession, adminSettingsRoutes)
  app.use('/api/v1/admin/questions', requireSession, adminQuestionsRoutes)
  app.use('/api/v1/admin', requireSession, adminMailRoutes)
  app.use('/api/v1', trendsRoutes, weeksRoutes)
  app.use('/api/v1', exportRoutes) // export.csv 自带 requireSession

  app.use(serveStatic)
  app.get('/f/:token', sendFillHtml)
  app.get('/admin', sendAdminHtml)
  app.get('/', sendTrendsHtml)

  app.use(notFoundHandler)
  app.use(errorHandler)
  return app
}
