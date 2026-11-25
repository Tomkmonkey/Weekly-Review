import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildDigest, buildReminder, buildTest, buildWeekly, escapeHtml } from '../server/mail/templates.js'

const DESIGN_HEXES = ['#16181a', '#5f6469']
const ALL_HEX = /#[0-9a-fA-F]{3,8}\b/g

const weeklyArgs = {
  label: '2026-W48',
  weekStart: '2026-11-23',
  weekEnd: '2026-11-29',
  linkUrl: 'https://review.example.com/f/TOKEN',
  digest: ['上周（第 47 周）9 / 12'],
  baseUrl: 'https://review.example.com',
}

// 邮件 HTML 里的 hex 只能来自 DESIGN.md 的 token 表（templates.js 的 COLORS）
function assertOnlyDesignHexes(html) {
  for (const hex of html.match(ALL_HEX) ?? []) {
    assert.ok(DESIGN_HEXES.includes(hex.toLowerCase()), `模板里出现非 token 的色值 ${hex}`)
  }
  assert.ok(!html.includes('#666'), '不许再出现 #666')
}

test('buildDigest：零历史 → 只一行', () => {
  assert.deepEqual(buildDigest({ prev: null, laws: [] }), ['这是第一周，从今天开始记'])
})

test('buildDigest：三行摘要（分数 / 最弱定律 / 下一步）', () => {
  const prev = { iso_week: 47, score: 9, max_score: 12, f3: '周一早上先写 20 分钟' }
  const laws = [
    { law: 'L1', yes: 3, answered: 3 },
    { law: 'L2', yes: 1, answered: 3 },
    { law: 'L4', yes: 2, answered: 3 },
  ]
  const lines = buildDigest({ prev, laws })
  assert.equal(lines.length, 3)
  assert.equal(lines[0], '上周（第 47 周）9 / 12')
  assert.equal(lines[1], '最弱：定律二 让它有吸引力（1 / 3）')
  assert.equal(lines[2], '你写的下一步：周一早上先写 20 分钟')
})

test('buildDigest：四项全满时不写「最弱」', () => {
  const prev = { iso_week: 47, score: 12, max_score: 12, f3: '' }
  const laws = [{ law: 'L1', yes: 3, answered: 3 }]
  assert.deepEqual(buildDigest({ prev, laws }), ['上周（第 47 周）12 / 12', '上周四项全满'])
})

test('buildDigest：f3 超 40 字截断加省略号，且只取首行', () => {
  const prev = { iso_week: 47, score: 9, max_score: 12, f3: `${'很长的下一步'.repeat(12)}\n第二行` }
  const line = buildDigest({ prev, laws: [] })[1]
  assert.ok(line.startsWith('你写的下一步：'))
  assert.ok(line.endsWith('…'))
  assert.ok(!line.includes('\n'))
})

test('buildDigest：无定律数据时只有分数行', () => {
  const prev = { iso_week: 47, score: 9, max_score: 12, f3: '' }
  assert.deepEqual(buildDigest({ prev, laws: [] }), ['上周（第 47 周）9 / 12'])
})

test('buildWeekly：主题含周号，正文含链接，HTML 只有 token 色值', () => {
  const m = buildWeekly(weeklyArgs)
  assert.ok(m.subject.includes('W48'))
  assert.ok(m.subject.includes('2026-W48'))
  assert.ok(m.text.includes('https://review.example.com/f/TOKEN'))
  assert.ok(m.text.includes('填写链接'))
  assert.ok(m.html.includes('https://review.example.com/f/TOKEN'))
  assertOnlyDesignHexes(m.html)
})

test('buildReminder / buildTest：都带链接与 token 色值', () => {
  const r = buildReminder(weeklyArgs)
  assert.ok(r.subject.includes('2026-W48'))
  assert.ok(r.text.includes('/f/TOKEN'))
  assertOnlyDesignHexes(r.html)
  const t = buildTest({ baseUrl: 'https://review.example.com', at: '2026-11-23T08:00:00+08:00' })
  assert.ok(t.text.includes('测试邮件'))
  assertOnlyDesignHexes(t.html)
})

test('HTML 里的用户文本必须转义（f3 来自用户输入）', () => {
  const evil = '<script>alert(1)</script>'
  const m = buildWeekly({ ...weeklyArgs, digest: [evil] })
  assert.ok(!m.html.includes('<script>'))
  assert.ok(m.html.includes('&lt;script&gt;'))
  assert.equal(escapeHtml('a&b"c\'d'), 'a&amp;b&quot;c&#39;d')
})
