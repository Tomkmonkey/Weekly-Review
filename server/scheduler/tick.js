// 每 20 秒叫一次（SPEC §6.1 / §6.2）。tick 只负责「现在要不要发」的时机，发不发由 dispatch 判定。
// 每次 tick 重读 settings —— 这就是「改完即时生效」的全部实现。
import { log } from '../log.js'
import { getAll } from '../store/settings.js'
import * as weeks from '../store/weeks.js'
import { localNow } from '../domain/clock.js'
import { isoWeekOf } from '../domain/iso-week.js'
import { maybeSendReminder, maybeSendWeekly } from './dispatch.js'
import { maybeBackup } from './backup-job.js'

export const TICK_MS = 20000

let timer = null
let running = false
let pending = false

export async function tick(nowMs = Date.now()) {
  if (running) {
    pending = true
    return { skipped: 'running' }
  }
  running = true
  let out = null
  try {
    const st = getAll()
    const ln = localNow(st.timezone, nowMs)
    const cur = isoWeekOf(ln.y, ln.mo, ln.d)
    const week = weeks.ensureWeekRow(cur, nowMs)
    out = {
      weekly: await maybeSendWeekly(st, ln, nowMs, week),
      reminder: await maybeSendReminder(st, ln, nowMs, week),
      backup: await maybeBackup(st, ln, nowMs),
    }
  } catch (e) {
    // tick 永不抛给 process
    log.error('tick.failed', { err: String(e?.message ?? e) })
  } finally {
    running = false
    if (pending) {
      pending = false
      queueMicrotask(() => {
        void tick()
      })
    }
  }
  return out
}

// 设置保存后立刻判定一次
export function wake() {
  void tick()
}

export function startScheduler(intervalMs = TICK_MS) {
  if (timer) return timer
  void tick() // 启动即跑一次，覆盖「重启后可能已过点」
  timer = setInterval(() => {
    void tick()
  }, intervalMs)
  if (typeof timer.unref === 'function') timer.unref()
  return timer
}

export function stopScheduler() {
  if (timer) clearInterval(timer)
  timer = null
}
