// 计分（SPEC §5.1）。纯函数。
export const LAWS = ['L1', 'L2', 'L3', 'L4']

export const LAW_NAMES = {
  L1: '定律一 让它显而易见',
  L2: '定律二 让它有吸引力',
  L3: '定律三 让它简便易行',
  L4: '定律四 让它令人愉悦',
}

// answers: [{ law, value }] —— 只统计本次提交的题（= 当时启用集）
export function scoreOf(answers) {
  let n = 0
  for (const a of answers) if (a.value === 1) n += 1
  return n
}

export function maxScoreOf(answers) {
  return answers.length
}

// 四定律小计。max 取该定律实际作答行数：停用一题后，该定律满分就是 2（AC-13）
export function lawSubtotals(answers) {
  const acc = new Map(LAWS.map((l) => [l, { law: l, score: 0, max: 0 }]))
  for (const a of answers) {
    const row = acc.get(a.law)
    if (!row) continue
    row.max += 1
    if (a.value === 1) row.score += 1
  }
  return LAWS.map((l) => acc.get(l))
}
