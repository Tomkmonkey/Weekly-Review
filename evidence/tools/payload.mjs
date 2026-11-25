// 生成提交载荷：node payload.mjs <zeroIds逗号分隔> <marker>
const ids = ['L1-1','L1-2','L1-3','L2-1','L2-2','L2-3','L3-1','L3-2','L3-3','L4-1','L4-2','L4-3']
const zeros = new Set((process.argv[2] || '').split(',').filter(Boolean))
const m = process.argv[3] || 'QAMARK'
const body = {
  answers: ids.map((id) => ({ id, value: zeros.has(id) ? 0 : 1 })),
  reflections: { f1: `${m}-F1`, f2: `${m}-F2`, f3: `${m}-F3`, f4: `${m}-F4` },
  confirm_overwrite: false,
}
process.stdout.write(JSON.stringify(body))
