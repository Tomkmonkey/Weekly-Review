// 启动时回收孤儿占位（SPEC §6.7）。
// 只回收「明显死了」的占位（> 2 分钟），避免把另一个还活着的发送误判为孤儿。
import { log } from '../log.js'
import * as weeks from '../store/weeks.js'

const STALE_MS = 120000

export function recoverOrphans(nowMs = Date.now()) {
  const threshold = nowMs - STALE_MS
  const weekly = weeks.recoverOrphanClaims(threshold, nowMs)
  const reminder = weeks.recoverOrphanReminderClaims(threshold, nowMs)
  if (weekly > 0 || reminder > 0) {
    log.warn('recover.orphan_claims', { weekly, reminder })
  }
  return { weekly, reminder }
}
