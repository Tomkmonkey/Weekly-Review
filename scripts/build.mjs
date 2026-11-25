#!/usr/bin/env node
// 上线前自检，不打包。SPEC §2.3（五项）+ §2.4（图标七条门禁）。
// 任何一项不过 → 退出码 1。web/ 由前端负责，本脚本对它只读；web/ 不存在时跳过相关项。
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(fileURLToPath(new URL('..', import.meta.url)))
const WEB = path.join(ROOT, 'web')
const ICONS_FILE = path.join(WEB, 'assets', 'icons.js')
const LICENSE_FILE = path.join(WEB, 'assets', 'icons.LICENSE')
const EMOJI = /\p{Extended_Pictographic}/u
const PURPLE_PINK = ['#a855f7', '#d946ef', '#ec4899', '#c026d3', '#db2777']
// SPEC §2.4：允许的 6 个，名字以本表为准
const ICON_ALLOWLIST = ['check', 'close', 'error-warning', 'chevron-down', 'restart', 'dot']
const ICON_LIBS = ['remixicon.css', '@iconify', 'font-awesome', 'fontawesome', 'lucide', 'heroicons', 'iconfont']

const problems = []
const notes = []
const fail = (check, file, line, msg) => problems.push({ check, file, line, msg })

function walk(dir) {
  if (!fs.existsSync(dir)) return []
  const out = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name)
    if (entry.isDirectory()) out.push(...walk(p))
    else out.push(p)
  }
  return out
}

const rel = (p) => path.relative(ROOT, p).split(path.sep).join('/')
const lineOf = (text, index) => text.slice(0, index).split('\n').length
const read = (p) => fs.readFileSync(p, 'utf8')

const webFiles = walk(WEB)
const webExists = fs.existsSync(WEB)

// ── §2.3 第 1 条：web/**/*.js 逐个 node --check ──
if (webExists) {
  for (const f of webFiles.filter((p) => p.endsWith('.js') || p.endsWith('.mjs'))) {
    const r = spawnSync(process.execPath, ['--check', f], { encoding: 'utf8' })
    if (r.status !== 0) fail('1 语法', rel(f), 0, (r.stderr || '').trim().split('\n')[0])
  }
}

// ── §2.3 第 2 条：禁内联 <script> / on*= / style=（CSP 要求）──
if (webExists) {
  for (const f of webFiles.filter((p) => p.endsWith('.html'))) {
    const text = read(f)
    for (const m of text.matchAll(/<script\b([^>]*)>/gi)) {
      if (!/\bsrc\s*=/i.test(m[1])) fail('2 CSP', rel(f), lineOf(text, m.index), '内联 <script> 违反 script-src self')
    }
    for (const m of text.matchAll(/\son[a-z]{2,}\s*=/gi)) {
      fail('2 CSP', rel(f), lineOf(text, m.index), `内联事件属性 ${m[0].trim()} 违反 script-src self`)
    }
    for (const m of text.matchAll(/\sstyle\s*=/gi)) {
      fail('2 CSP', rel(f), lineOf(text, m.index), 'style= 属性违反 style-src self')
    }
  }
}

// ── §2.3 第 3 条：emoji 扫描（web + server）──
for (const dir of [WEB, path.join(ROOT, 'server')]) {
  for (const f of walk(dir)) {
    if (!/\.(js|mjs|css|html|json|sql|svg)$/.test(f)) continue
    const text = read(f)
    const m = EMOJI.exec(text)
    if (m) fail('3 emoji', rel(f), lineOf(text, m.index), `出现 emoji ${JSON.stringify(m[0])}`)
  }
}

// ── §2.3 第 4 条：紫色/粉色 hex（含 linear-gradient 里的）──
if (webExists) {
  for (const f of webFiles.filter((p) => /\.(css|js|html)$/.test(p))) {
    const text = read(f)
    const lower = text.toLowerCase()
    for (const hex of PURPLE_PINK) {
      const i = lower.indexOf(hex)
      if (i >= 0) fail('4 配色', rel(f), lineOf(text, i), `出现紫色/粉色 ${hex}`)
    }
  }
}

// ── §2.4 ②：禁图标字体/CDN ──
if (webExists) {
  for (const f of webFiles.filter((p) => /\.(css|js|html)$/.test(p))) {
    const text = read(f)
    const lower = text.toLowerCase()
    for (const lib of ICON_LIBS) {
      const i = lower.indexOf(lib)
      if (i >= 0) fail('图标②', rel(f), lineOf(text, i), `禁止引入图标库标识 ${lib}（图标只能在 assets/icons.js 内联 SVG）`)
    }
    for (const m of text.matchAll(/<link\b[^>]*href\s*=\s*["']?(https?:)?\/\//gi)) {
      fail('图标②', rel(f), lineOf(text, m.index), '<link> 指向外部资源（外部图标 CDN 一律不许）')
    }
  }
}

// ── §2.4 ③：package.json 出现 remixicon 依赖 ──
try {
  const pkg = JSON.parse(read(path.join(ROOT, 'package.json')))
  for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
    for (const name of Object.keys(pkg[field] ?? {})) {
      if (name === 'remixicon' || name.startsWith('@remixicon/')) {
        fail('图标③', 'package.json', 0, `${field} 出现 ${name}`)
      }
    }
  }
} catch (e) {
  fail('图标③', 'package.json', 0, `读不动 package.json：${e.message}`)
}

// ── §2.4 ④⑤：icons.js 的 key 必须在 allowlist 内，viewBox 必须是 0 0 24 24 ──
function iconKeys(src) {
  const head = /export\s+const\s+ICONS\s*=\s*\{/.exec(src)
  if (!head) return null
  let i = head.index + head[0].length
  let depth = 1
  let body = ''
  while (i < src.length && depth > 0) {
    const ch = src[i]
    if (ch === '{') depth += 1
    else if (ch === '}') {
      depth -= 1
      if (depth === 0) break
    }
    body += ch
    i += 1
  }
  const keys = []
  for (const m of body.matchAll(/(?:^|[,{\s])(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:/g)) {
    keys.push(m[1] ?? m[2] ?? m[3])
  }
  return keys
}

if (!fs.existsSync(ICONS_FILE)) {
  if (webExists) fail('图标④', rel(ICONS_FILE), 0, '缺少 web/assets/icons.js（图标唯一落点）')
} else {
  const src = read(ICONS_FILE)
  const keys = iconKeys(src)
  if (!keys) {
    fail('图标④', rel(ICONS_FILE), 0, '找不到 `export const ICONS = { … }`')
  } else {
    for (const k of keys) {
      if (!ICON_ALLOWLIST.includes(k)) fail('图标④', rel(ICONS_FILE), 0, `key "${k}" 不在 allowlist（${ICON_ALLOWLIST.join(' / ')}）`)
    }
    const missing = ICON_ALLOWLIST.filter((k) => !keys.includes(k))
    if (missing.length > 0) notes.push(`图标④ 提示：icons.js 尚未包含 ${missing.join(' / ')}（allowlist 允许但非强制）`)
  }
  const boxes = [...src.matchAll(/viewBox\s*=\s*["']([^"']+)["']/g)].map((m) => m[1].trim())
  if (boxes.length === 0) fail('图标⑤', rel(ICONS_FILE), 0, '找不到 viewBox（RemixIcon 原始 viewBox="0 0 24 24"）')
  for (const b of boxes) {
    if (b !== '0 0 24 24') fail('图标⑤', rel(ICONS_FILE), 0, `viewBox="${b}" 不是 "0 0 24 24"`)
  }
}

// ── §2.4 ⑥：cross 别名禁止（web/ 任意文件出现即失败）──
if (webExists) {
  for (const f of webFiles.filter((p) => /\.(css|js|html|json|svg)$/.test(p))) {
    const text = read(f)
    for (const m of text.matchAll(/\bcross\b/g)) {
      fail('图标⑥', rel(f), lineOf(text, m.index), 'cross 是 close 的别名，已禁止；关闭用 close，错误用 error-warning')
    }
  }
}

// ── §2.4 ⑦：CSS 里图标宽高出现 13px 或 24px ──
if (webExists) {
  for (const f of webFiles.filter((p) => p.endsWith('.css'))) {
    const text = read(f)
    for (const m of text.matchAll(/(?:^|[;{\s])(width|height)\s*:\s*(13px|24px)\b/gi)) {
      fail('图标⑦', rel(f), lineOf(text, m.index), `${m[1]}: ${m[2]} 不在图标尺寸集合 {16, 20} 内（13px 是设计稿笔误）`)
    }
  }
}

// ── §2.4 许可：RemixIcon MIT 原文必须在 ──
if (webExists) {
  if (!fs.existsSync(LICENSE_FILE)) {
    fail('图标许可', rel(LICENSE_FILE), 0, '缺少 web/assets/icons.LICENSE（RemixIcon MIT 原文 + 来源 URL，法定义务）')
  } else {
    const lic = read(LICENSE_FILE)
    if (!/MIT/i.test(lic) || !/remixicon/i.test(lic)) {
      fail('图标许可', rel(LICENSE_FILE), 0, 'icons.LICENSE 里找不到 MIT 或 RemixIcon 字样，请贴原文而非占位')
    }
  }
}

if (problems.length > 0) {
  for (const p of problems) console.error(`失败 [${p.check}] ${p.file}:${p.line} — ${p.msg}`)
  console.error(`\n自检未通过：${problems.length} 个问题`)
  process.exit(1)
}
for (const n of notes) console.log(n)

// ── §2.3 第 5 条：写 web/build.json ──
if (webExists) {
  const sha = spawnSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT, encoding: 'utf8' })
  const version = sha.status === 0 ? sha.stdout.trim() : String(Date.now())
  const payload = { version, builtAt: Date.now(), fileCount: webFiles.length }
  fs.writeFileSync(path.join(WEB, 'build.json'), `${JSON.stringify(payload, null, 2)}\n`)
  console.log(`自检通过（§2.3 五项 + §2.4 图标七条 + 许可）。web/build.json = ${JSON.stringify(payload)}`)
} else {
  console.log('自检通过（web/ 尚不存在，已跳过与 web/ 相关的项；server/ 的 emoji 扫描已通过）')
}
