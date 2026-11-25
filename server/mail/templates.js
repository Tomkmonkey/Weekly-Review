// 邮件模板（纯函数，可单测）。text 优先（163 反垃圾），html 只做最简 <p> 排版。
import { LAW_NAMES } from '../domain/scoring.js'

// 色值只在这里出现一次，来源是 .design/DESIGN.md §token 的 :root 变量（--ink / --muted）。
// 邮件客户端不解析 CSS 变量，HTML 里只能写字面 hex —— 所以收到这张表里做唯一出处，
// 不许在模板字符串里再散落任何 hex。改色只改这两行，同时回查 DESIGN.md 的对比度表。
const COLORS = {
  ink: '#16181a', // DESIGN.md colors.ink（正文、标题）
  muted: '#5f6469', // DESIGN.md colors.muted（元信息、说明）
}

const ESC = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ESC[c])
}

function htmlOf(lines, footer) {
  const body = lines.filter((l) => l !== '').map((l) => `<p style="color:${COLORS.ink}">${escapeHtml(l)}</p>`).join('')
  return `<div>${body}<p style="color:${COLORS.muted}">${escapeHtml(footer)}</p></div>`
}

// 三行摘要（SPEC §11 Q3 / PRD Q3）
export function buildDigest({ prev, laws } = {}) {
  if (!prev) return ['这是第一周，从今天开始记']
  const lines = [`上周（第 ${prev.iso_week} 周）${prev.score} / ${prev.max_score}`]

  const ranked = (laws ?? []).filter((l) => l.answered > 0)
  if (ranked.length === 0) {
    // 没有定律数据时只给分数行
  } else {
    const weakest = ranked.reduce((a, b) => (a.yes / a.answered <= b.yes / b.answered ? a : b))
    if (weakest.yes === weakest.answered) {
      lines.push('上周四项全满')
    } else {
      lines.push(`最弱：${LAW_NAMES[weakest.law] ?? weakest.law}（${weakest.yes} / ${weakest.answered}）`)
    }
  }

  const f3 = String(prev.f3 ?? '').split('\n')[0].trim()
  if (f3) {
    const shown = f3.length > 40 ? `${f3.slice(0, 40)}…` : f3
    lines.push(`你写的下一步：${shown}`)
  }
  return lines
}

function withFooter(lines, baseUrl) {
  return [...lines, '', `这是你自己的周会提醒，发信设置可在 ${baseUrl}/admin 关闭`]
}

export function buildWeekly({ label, weekStart, weekEnd, linkUrl, digest, baseUrl }) {
  const subject = `第 ${label.split('-W')[1]} 周（${label}）｜本周周会 ${weekStart} ~ ${weekEnd}`
  const lines = withFooter(
    [
      `${label} 这一周的周会，12 道判断题，约 90 秒。`,
      '',
      `填写链接（7 天内有效）：${linkUrl}`,
      '',
      ...(digest ?? []),
    ],
    baseUrl,
  )
  return { subject, text: lines.join('\n'), html: htmlOf(lines, `这是你自己的周会提醒，发信设置可在 ${baseUrl}/admin 关闭`) }
}

export function buildReminder({ label, weekStart, weekEnd, linkUrl, baseUrl }) {
  const subject = `提醒：${label} 的周会还没填（${weekEnd} 前）`
  const lines = withFooter(
    [
      `${label}（${weekStart} ~ ${weekEnd}）这一周你还没填。`,
      '',
      `同一个链接：${linkUrl}`,
    ],
    baseUrl,
  )
  return { subject, text: lines.join('\n'), html: htmlOf(lines, `这是你自己的周会提醒，发信设置可在 ${baseUrl}/admin 关闭`) }
}

export function buildTest({ baseUrl, at }) {
  const subject = '测试邮件｜周会系统邮件通道正常'
  const lines = withFooter(
    [`这是一封测试邮件，发送时间 ${at ?? ''}。`, '收到它说明 SMTP 通道可用，周会提醒会按设定时间发出。'],
    baseUrl,
  )
  return { subject, text: lines.join('\n'), html: htmlOf(lines, `这是你自己的周会提醒，发信设置可在 ${baseUrl}/admin 关闭`) }
}
