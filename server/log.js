// JSON lines 到 stdout（SPEC §9.4）。journald 管轮转，不写文件。
// 脱敏：白名单字段进日志 + 键名黑名单兜底 + 邮箱掩码。
const LEVELS = { debug: 10, info: 20, warn: 30, error: 40 }
let minLevel = LEVELS.info

const SECRET_KEY_RE = /(pass(word)?|token|secret|cookie|authorization|hash|authcode|授权码)/i

export function setLevel(name) {
  if (LEVELS[name]) minLevel = LEVELS[name]
}

export function maskEmail(addr) {
  const s = String(addr ?? '')
  const at = s.indexOf('@')
  if (at < 1) return s ? `${s.slice(0, 1)}***` : ''
  return `${s.slice(0, 1)}***${s.slice(at)}`
}

// token 只留前 4 位（SPEC §7.4）
export function maskToken(token) {
  const s = String(token ?? '')
  return s.length <= 4 ? '***' : `${s.slice(0, 4)}***`
}

// 路径里的 token 也要脱敏，否则日志本身就是泄露面
export function maskPath(url) {
  return String(url ?? '')
    .replace(/\/f\/[^/?#]+/g, (m) => `/f/${maskToken(m.slice(3))}`)
    .replace(/\/fill\/[^/?#]+/g, (m) => `/fill/${maskToken(m.slice(6))}`)
    .replace(/([?&]token=)[^&#]*/g, (m, p) => `${p}***`)
}

function scrub(obj, depth = 0) {
  if (obj === null || obj === undefined) return obj
  if (depth > 3) return '[deep]'
  if (Array.isArray(obj)) return obj.slice(0, 20).map((v) => scrub(v, depth + 1))
  if (typeof obj === 'object') {
    const out = {}
    for (const [k, v] of Object.entries(obj)) {
      if (SECRET_KEY_RE.test(k)) {
        out[k] = '[redacted]'
        continue
      }
      if (k === 'to' || k === 'to_addr' || k === 'recipients') {
        out[k] = typeof v === 'string' && v.includes(',')
          ? v.split(',').map((x) => maskEmail(x.trim())).join(',')
          : maskEmail(v)
        continue
      }
      out[k] = scrub(v, depth + 1)
    }
    return out
  }
  if (typeof obj === 'string' && obj.length > 500) return `${obj.slice(0, 500)}…`
  return obj
}

function emit(lvl, ev, fields) {
  if (LEVELS[lvl] < minLevel) return
  const line = { t: Date.now(), lvl, ev }
  if (fields && typeof fields === 'object') Object.assign(line, scrub(fields))
  try {
    process.stdout.write(`${JSON.stringify(line)}\n`)
  } catch {
    // 日志失败不许影响业务
  }
}

export const log = {
  debug: (ev, fields) => emit('debug', ev, fields),
  info: (ev, fields) => emit('info', ev, fields),
  warn: (ev, fields) => emit('warn', ev, fields),
  error: (ev, fields) => emit('error', ev, fields),
}
