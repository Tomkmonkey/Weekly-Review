// 环境变量读取与校验（SPEC §9.1）。
// 规则：缺必需项 → 抛出，进程启动即退出（配置错误必须大声失败，不许拖到第一次请求）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const LOG_LEVELS = ['debug', 'info', 'warn', 'error']
const COOKIE_SECURE = ['auto', 'true', 'false']

let cached = null
let dotEnvLoaded = false

// 本地 `npm start` / `npm run backup` 时读项目根的 .env。
// 环境变量里已经有 BASE_URL（systemd EnvironmentFile）就以环境变量为准，不覆盖。
export function loadDotEnv() {
  if (dotEnvLoaded) return false
  dotEnvLoaded = true
  if (process.env.BASE_URL) return false
  if (typeof process.loadEnvFile !== 'function') return false
  try {
    process.loadEnvFile(fileURLToPath(new URL('../.env', import.meta.url)))
    return true
  } catch {
    // 没有 .env 就走纯环境变量；缺 BASE_URL 会在 loadConfig 里报清楚
    return false
  }
}

function readVersion() {
  try {
    const pkg = JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
    return typeof pkg.version === 'string' ? pkg.version : '0.0.0'
  } catch {
    return '0.0.0'
  }
}

export function loadConfig(env = process.env) {
  const baseUrlRaw = (env.BASE_URL ?? '').trim()
  const baseUrlAuto = env.BASE_URL_AUTO === '1' || env.BASE_URL_AUTO === 'true'
  if (baseUrlRaw && !/^https?:\/\//i.test(baseUrlRaw)) {
    throw new Error('BASE_URL 必须是 http(s):// 开头，例如 https://review.example.com')
  }
  if (!baseUrlRaw && !baseUrlAuto) {
    throw new Error('BASE_URL 必须配置，例如 https://review.example.com；Docker 部署可设 BASE_URL_AUTO=1，首次登录后台时自动记录访问地址')
  }
  const baseUrl = baseUrlRaw.replace(/\/+$/, '')

  const portRaw = env.PORT ?? '1366'
  const port = Number(portRaw)
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`PORT 必须是 1-65535 的整数，当前为 ${JSON.stringify(portRaw)}`)
  }

  const dataDir = path.resolve(env.DATA_DIR || './data')
  try {
    fs.mkdirSync(dataDir, { recursive: true })
    fs.mkdirSync(path.join(dataDir, 'backup'), { recursive: true })
    fs.mkdirSync(path.join(dataDir, 'keys'), { recursive: true })
  } catch (e) {
    throw new Error(`DATA_DIR 无法创建：${dataDir}（${e.message}）`)
  }

  const logLevel = LOG_LEVELS.includes(env.LOG_LEVEL) ? env.LOG_LEVEL : 'info'
  const cookieSecure = COOKIE_SECURE.includes(env.COOKIE_SECURE) ? env.COOKIE_SECURE : 'auto'
  const sessionSecret = (env.SESSION_SECRET ?? '').trim()
  if (sessionSecret && sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET 长度必须 >= 32 字节；或留空让程序自动生成到 data/keys/session.key')
  }

  return Object.freeze({
    port,
    dataDir,
    dbFile: path.join(dataDir, 'app.db'),
    backupDir: path.join(dataDir, 'backup'),
    keyFile: path.join(dataDir, 'keys', 'session.key'),
    baseUrl,
    baseUrlAuto,
    nodeEnv: env.NODE_ENV || 'development',
    isProd: env.NODE_ENV === 'production',
    logLevel,
    cookieSecure,
    sessionSecret,
    version: readVersion(),
  })
}

export function getConfig() {
  if (!cached) {
    loadDotEnv()
    cached = loadConfig()
  }
  return cached
}

// 测试用：注入一份配置，避免每个测试都要摆环境变量。
export function setConfigForTest(cfg) {
  cached = Object.freeze({ ...cfg })
  return cached
}
