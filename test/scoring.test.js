import { test } from 'node:test'
import assert from 'node:assert/strict'
import { LAWS, lawSubtotals, maxScoreOf, scoreOf } from '../server/domain/scoring.js'

const a = (law, seq, value) => ({ id: `${law}-${seq}`, law, seq, value })

test('scoreOf / maxScoreOf：只统计本次提交的题', () => {
  const cases = [
    { answers: [], score: 0, max: 0 },
    { answers: [a('L1', 1, 1)], score: 1, max: 1 },
    { answers: [a('L1', 1, 1), a('L1', 2, 0)], score: 1, max: 2 },
    { answers: [a('L1', 1, 1), a('L2', 1, 1), a('L3', 1, 1)], score: 3, max: 3 },
    { answers: [a('L1', 1, 0), a('L1', 2, 0), a('L1', 3, 0)], score: 0, max: 3 },
  ]
  for (const c of cases) {
    assert.equal(scoreOf(c.answers), c.score)
    assert.equal(maxScoreOf(c.answers), c.max)
  }
})

test('lawSubtotals 始终返回四定律（无题目的定律 max=0）', () => {
  const rows = lawSubtotals([a('L1', 1, 1), a('L1', 2, 1), a('L1', 3, 0)])
  assert.deepEqual(rows.map((r) => r.law), LAWS)
  assert.deepEqual(rows[0], { law: 'L1', score: 2, max: 3 })
  assert.deepEqual(rows[1], { law: 'L2', score: 0, max: 0 })
})

test('停用一题后该定律满分变 2（AC-13 的 score/max 快照前提）', () => {
  const rows = lawSubtotals([a('L1', 1, 1), a('L1', 2, 0)])
  assert.deepEqual(rows[0], { law: 'L1', score: 1, max: 2 })
})

test('12 题全启用：总分 = 四定律小计之和', () => {
  const answers = []
  for (const law of LAWS) for (let i = 1; i <= 3; i += 1) answers.push(a(law, i, i === 3 ? 0 : 1))
  const sub = lawSubtotals(answers)
  assert.equal(scoreOf(answers), 8)
  assert.equal(sub.reduce((s, r) => s + r.score, 0), 8)
  assert.equal(sub.reduce((s, r) => s + r.max, 0), 12)
})

test('value 只认 1 为「是」，其余一律不计分', () => {
  assert.equal(scoreOf([{ law: 'L1', value: 0 }, { law: 'L1', value: 1 }]), 1)
})
