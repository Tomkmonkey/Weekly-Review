// 每日 03:00 备份判定（SPEC §6.8）。失败不抛、不阻塞 tick。
import { getConfig } from '../config.js'
import { log } from '../log.js'
import { setMany } from '../store/settings.js'
import { runBackup } from '../store/backup.js'
import * as events from '../store/events.js'
import { localNow } from '../domain/clock.js'

const pad2 = (n) => String(n).padStart(2, '0')

export async function maybeBackup(st, ln, nowMs) {
  if (!(ln.h === 3 && ln.mi < 1)) return { ok: false, reason: 'not_backup_time' }

  const dateKey = `${ln.y}${pad2(ln.mo)}${pad2(ln.d)}`
  if (st.backup_last_at > 0) {
    const last = localNow(st.timezone, st.backup_last_at)
    const lastKey = `${last.y}${pad2(last.mo)}${pad2(last.d)}`
    if (lastKey === dateKey) return { ok: st.backup_last_ok === 1, reason: 'done_today' }
  }

  const cfg = getConfig()
  const r = await runBackup({ dir: cfg.backupDir, dateKey })
  setMany({ backup_last_at: nowMs, backup_last_ok: r.ok ? 1 : 0 }, nowMs)
  if (r.ok) {
    events.add('backup_done', null, `file=app-${dateKey}.db size=${r.size}`, nowMs)
    log.info('backup.done', { file: `app-${dateKey}.db`, size: r.size, weeks: r.weeks })
  } else {
    events.add('backup_failed', null, String(r.error ?? 'unknown').slice(0, 400), nowMs)
    log.error('backup.failed', { err: r.error })
  }
  return r
}
