// 静态文件与三个 HTML 壳（SPEC §4.3 A3 / §7.7）。
// 路径归一化后必须仍在 web/ 内（SPEC §10.9 文件路径边界校验在这里）。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { log } from '../log.js'

const PROJECT_ROOT = path.resolve(fileURLToPath(new URL('../../', import.meta.url)))
export const WEB_ROOT = path.join(PROJECT_ROOT, 'web')

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

const missingLogged = new Set()

function sendMissing(res, rel) {
  if (!missingLogged.has(rel)) {
    missingLogged.add(rel)
    log.error('static.missing', { file: rel, hint: '前端文件尚未放置到 web/ 目录' })
  }
  res.status(503).type('text/plain; charset=utf-8').send(`前端文件缺失：web/${rel}。请先放置前端产物到 web/ 目录。`)
}

export function serveStatic(req, res, next) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return next()
  const urlPath = req.path
  if (!urlPath.startsWith('/assets/') && urlPath !== '/favicon.ico') return next()

  let decoded
  try {
    decoded = decodeURIComponent(urlPath)
  } catch {
    return res.status(400).type('text/plain; charset=utf-8').send('bad path')
  }
  const abs = path.resolve(WEB_ROOT, `.${decoded}`)
  if (abs !== WEB_ROOT && !abs.startsWith(`${WEB_ROOT}${path.sep}`)) {
    return res.status(403).type('text/plain; charset=utf-8').send('forbidden')
  }
  return fs.stat(abs, (err, st) => {
    if (err || !st.isFile()) return next()
    res.set('Content-Type', MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream')
    // 没有内容哈希，必须每次回源校验，避免前端改了 JS 而用户拿到旧缓存
    res.set('Cache-Control', 'no-cache')
    return res.sendFile(abs)
  })
}

function sendPage(res, file) {
  const abs = path.join(WEB_ROOT, file)
  fs.readFile(abs, (err, buf) => {
    if (err) return sendMissing(res, file)
    res.set('Content-Type', 'text/html; charset=utf-8')
    res.set('Cache-Control', 'no-store')
    return res.send(buf)
  })
}

// /f/:token —— token 在 URL 里，绝不能进 Referer 或搜索引擎
export function sendFillHtml(req, res) {
  res.set('Referrer-Policy', 'no-referrer')
  res.set('X-Robots-Tag', 'noindex, nofollow')
  sendPage(res, 'fill.html')
}

export function sendTrendsHtml(req, res) {
  sendPage(res, 'trends.html')
}

export function sendAdminHtml(req, res) {
  sendPage(res, 'admin.html')
}
