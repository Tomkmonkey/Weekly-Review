// 登录失败计数与锁定（SPEC §7.3）。落库，重启不重置。
// 不做 IP 维度限流：单用户，用户可能从多个网络登，IP 维度只会把自己锁在门外。
import { get, setMany } from '../store/settings.js'

export const MAX_FAILS = 5
export const LOCK_MS = 15 * 60 * 1000

export function lockState(now = Date.now()) {
  const until = get('auth_lock_until')
  if (until > now) {
    return {
      locked: true,
      locked_until_ms: until,
      minutes: Math.max(1, Math.ceil((until - now) / 60000)),
    }
  }
  if (until !== 0) {
    // 锁定已到期 → 计数归零
    setMany({ auth_lock_until: 0, auth_fail_count: 0 }, now)
  }
  return { locked: false, locked_until_ms: null, minutes: 0 }
}

export function recordFailure(now = Date.now()) {
  const next = get('auth_fail_count') + 1
  if (next >= MAX_FAILS) {
    const until = now + LOCK_MS
    setMany({ auth_fail_count: next, auth_lock_until: until }, now)
    return { locked: true, locked_until_ms: until, minutes: LOCK_MS / 60000, remaining_attempts: 0 }
  }
  setMany({ auth_fail_count: next }, now)
  return { locked: false, locked_until_ms: null, remaining_attempts: MAX_FAILS - next }
}

export function resetFailures(now = Date.now()) {
  setMany({ auth_fail_count: 0, auth_lock_until: 0 }, now)
}
