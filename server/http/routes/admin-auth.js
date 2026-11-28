// B1 登录 / B2 登出 / B3 会话状态 / B4 改密。挂在 requireSession 之前（login 必须免会话）。
import { Router } from 'express'
import { getAll, setMany, bumpSessionVersion } from '../../store/settings.js'
import { AppError, ERR, ok } from '../errors.js'
import { str } from '../validate.js'
import {
  clearSessionCookie,
  hashPassword,
  newSessionId,
  readSession,
  setSessionCookie,
  verifyPassword,
} from '../auth.js'
import { lockState, recordFailure, resetFailures } from '../ratelimit.js'
import { captureBaseUrl } from '../capture-base-url.js'

const router = Router()
const MIN_PASSWORD_LEN = 12

function lockedError(minutes, lockedUntil) {
  return new AppError(ERR.LOCKED, {
    message: `错误次数过多，请 ${minutes} 分钟后再试`,
    data: { locked_until_ms: lockedUntil },
  })
}

router.get('/session', (req, res) => {
  const st = getAll()
  return ok(res, { authenticated: readSession(req) !== null, password_set: st.admin_password_hash !== '' })
})

router.post('/login', async (req, res) => {
  const now = Date.now()
  const st = getAll()
  if (st.admin_password_hash === '') {
    throw new AppError(ERR.NO_SESSION, { message: '还没设置过密码，请先在后台设置密码' })
  }
  const lock = lockState(now)
  if (lock.locked) throw lockedError(lock.minutes, lock.locked_until_ms)

  const password = str(req.body?.password ?? '', { field: 'password', min: 1, max: 200, trim: false })
  const matched = await verifyPassword(password, st.admin_password_hash)
  if (!matched) {
    const r = recordFailure(now)
    if (r.locked) throw lockedError(r.minutes, r.locked_until_ms)
    throw new AppError(ERR.BAD_PASSWORD, {
      message: '密码不对',
      data: { remaining_attempts: r.remaining_attempts },
    })
  }
  resetFailures(now)
  captureBaseUrl(req)
  const exp = setSessionCookie(req, res, { sid: newSessionId() })
  return ok(res, { ok: true, expires_at_ms: exp })
})

router.post('/logout', (req, res) => {
  if (!readSession(req)) throw new AppError(ERR.NO_SESSION)
  clearSessionCookie(req, res)
  // 让已发出的所有 cookie 立刻失效（登出不只是清前端）
  bumpSessionVersion()
  return ok(res, { ok: true })
})

router.post('/password', async (req, res) => {
  const now = Date.now()
  const st = getAll()
  const body = req.body ?? {}
  const firstTime = st.admin_password_hash === ''

  const next = str(body.next_password ?? '', { field: 'next_password', min: MIN_PASSWORD_LEN, max: 200, trim: false })

  if (!firstTime) {
    if (!readSession(req)) throw new AppError(ERR.NO_SESSION)
    const lock = lockState(now)
    if (lock.locked) throw lockedError(lock.minutes, lock.locked_until_ms)

    const current = str(body.current_password ?? '', { field: 'current_password', min: 1, max: 200, trim: false })
    const matched = await verifyPassword(current, st.admin_password_hash)
    if (!matched) {
      const r = recordFailure(now)
      if (r.locked) throw lockedError(r.minutes, r.locked_until_ms)
      throw new AppError(ERR.BAD_PASSWORD, { message: '密码不对', data: { remaining_attempts: r.remaining_attempts } })
    }
    if (await verifyPassword(next, st.admin_password_hash)) {
      throw new AppError(ERR.PARAM, { message: '参数不对：next_password', data: { field: 'next_password', reason: '不能与当前密码相同' } })
    }
  }

  const hash = await hashPassword(next)
  setMany({ admin_password_hash: hash }, now)
  resetFailures(now)
  captureBaseUrl(req)
  // 不踢当前会话：先 +1 再对当前请求重发 cookie（PRD #16）
  bumpSessionVersion()
  const exp = setSessionCookie(req, res, { sid: newSessionId() })
  return ok(res, { ok: true, first_time: firstTime, expires_at_ms: exp })
})

export default router
