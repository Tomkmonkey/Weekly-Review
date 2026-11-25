// 后台密码哈希（scrypt）+ 会话签名与校验（SPEC §7.1 / §7.2）。
// 密码与会话都属于「认证」，放同一个文件；会话密钥缺失/不足 → 启动即失败。
import { createHmac, randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto'
import fs from 'node:fs'
import { promisify } from 'node:util'
import { getConfig } from '../config.js'
import { log } from '../log.js'
import { get } from '../store/settings.js'
import { AppError, ERR } from './errors.js'

const scrypt = promisify(scryptCb)

// N=32768 用默认 maxmem(32MB) 会抛 ERR_CRYPTO_INVALID_SCRYPT_PARAMS，必须显式给 64MB
const N = 1 << 15
const R = 8
const P = 1
const KEYLEN = 32
const MAXMEM = 64 * 1024 * 1024
const SALT_LEN = 16

export async function hashPassword(password) {
  const salt = randomBytes(SALT_LEN)
  const hash = await scrypt(password, salt, KEYLEN, { N, r: R, p: P, maxmem: MAXMEM })
  return `scrypt$${N}$${R}$${P}$${salt.toString('base64')}$${Buffer.from(hash).toString('base64')}`
}

export async function verifyPassword(password, stored) {
  if (typeof stored !== 'string' || stored === '') return false
  const parts = stored.split('$')
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false
  const n = Number(parts[1])
  const r = Number(parts[2])
  const p = Number(parts[3])
  if (!Number.isInteger(n) || !Number.isInteger(r) || !Number.isInteger(p)) return false
  let salt
  let expected
  try {
    salt = Buffer.from(parts[4], 'base64')
    expected = Buffer.from(parts[5], 'base64')
  } catch {
    return false
  }
  if (salt.length === 0 || expected.length === 0) return false
  const actual = Buffer.from(await scrypt(password, salt, expected.length, { N: n, r, p, maxmem: MAXMEM }))
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

// ---- 会话 ----

export const COOKIE_NAME = 'wr_session'
export const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000

let secretCache = null

export function sessionSecret() {
  if (secretCache) return secretCache
  const cfg = getConfig()
  if (cfg.sessionSecret) {
    secretCache = Buffer.from(cfg.sessionSecret, 'utf8')
    return secretCache
  }
  if (fs.existsSync(cfg.keyFile)) {
    const buf = fs.readFileSync(cfg.keyFile)
    // 文件存在但读不出/长度不足 → 启动即失败（配置错误大声失败）
    if (buf.length < 32) {
      throw new Error(`会话密钥文件长度不足 32 字节：${cfg.keyFile}。删掉它让程序重新生成，或改用 SESSION_SECRET`)
    }
    secretCache = buf
    return secretCache
  }
  const buf = randomBytes(32)
  fs.writeFileSync(cfg.keyFile, buf, { mode: 0o600 })
  log.info('session.key_generated', { path: cfg.keyFile })
  secretCache = buf
  return secretCache
}

const b64u = (input) => Buffer.from(input).toString('base64url')

export function newSessionId() {
  return randomBytes(18).toString('base64url')
}

export function signSession({ sid, sv, exp }) {
  const payload = b64u(JSON.stringify({ sid, sv, exp }))
  const sig = b64u(createHmac('sha256', sessionSecret()).update(`v1.${payload}`).digest())
  return `v1.${payload}.${sig}`
}

function parseCookies(header) {
  const out = {}
  for (const part of String(header ?? '').split(';')) {
    const i = part.indexOf('=')
    if (i < 0) continue
    const k = part.slice(0, i).trim()
    if (!k) continue
    out[k] = decodeURIComponent(part.slice(i + 1).trim())
  }
  return out
}

export function readSession(req) {
  const raw = parseCookies(req.headers.cookie)[COOKIE_NAME]
  if (!raw) return null
  const m = /^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]+)$/.exec(raw)
  if (!m) return null
  const expected = createHmac('sha256', sessionSecret()).update(`v1.${m[1]}`).digest()
  let given
  try {
    given = Buffer.from(m[2], 'base64url')
  } catch {
    return null
  }
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  let payload
  try {
    payload = JSON.parse(Buffer.from(m[1], 'base64url').toString('utf8'))
  } catch {
    return null
  }
  if (!payload || typeof payload.exp !== 'number' || payload.exp <= Date.now()) return null
  if (payload.sv !== get('session_version')) return null
  return { sid: payload.sid, sv: payload.sv, exp: payload.exp }
}

function secureFor(req) {
  const mode = getConfig().cookieSecure
  if (mode === 'true') return true
  if (mode === 'false') return false
  return Boolean(req.secure)
}

export function setSessionCookie(req, res, { sid }) {
  const exp = Date.now() + SESSION_TTL_MS
  res.cookie(COOKIE_NAME, signSession({ sid, sv: get('session_version'), exp }), {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    maxAge: SESSION_TTL_MS,
    secure: secureFor(req),
  })
  return exp
}

export function clearSessionCookie(req, res) {
  res.clearCookie(COOKIE_NAME, {
    httpOnly: true,
    sameSite: 'strict',
    path: '/',
    secure: secureFor(req),
  })
}

export function requireSession(req, res, next) {
  const session = readSession(req)
  if (!session) return next(new AppError(ERR.NO_SESSION))
  req.session = session
  return next()
}
