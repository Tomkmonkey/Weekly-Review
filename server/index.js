// 唯一入口：读 env → 开库 → 迁移 → 回收孤儿占位 → 起调度 → listen。只装配，不写业务。
// .env 的加载在 config.js（loadDotEnv），与 scripts/backup.mjs 共用一处。
import { getConfig } from './config.js'
import { log, setLevel } from './log.js'
import { openDatabase, closeDatabase } from './db/open.js'
import { migrate } from './db/migrate.js'
import { applyDefaults, setMany } from './store/settings.js'
import { recoverOrphans } from './scheduler/recover.js'
import { startScheduler, stopScheduler } from './scheduler/tick.js'
import { createApp } from './app.js'

function fatal(ev, err) {
  process.stderr.write(`${JSON.stringify({ t: Date.now(), lvl: 'error', ev, err: String(err?.message ?? err) })}\n`)
}

async function main() {
  const cfg = getConfig()
  setLevel(cfg.logLevel)

  const db = openDatabase({ dataDir: cfg.dataDir, filename: 'app.db' })
  await migrate(db, { backupDir: cfg.backupDir })
  const filled = applyDefaults()
  if (filled.length > 0) log.info('settings.defaults_applied', { keys: filled.join(',') })
  // base_url 显式配置时以环境变量为准；Docker 自动模式留空，
  // 保留库里上次登录后台时记录的访问地址（见 server/http/capture-base-url.js）。
  if (cfg.baseUrl) setMany({ base_url: cfg.baseUrl })
  recoverOrphans()

  const app = createApp()
  const server = app.listen(cfg.port, () => {
    log.info('server.listening', { port: cfg.port, base_url: cfg.baseUrl, base_url_auto: cfg.baseUrlAuto, version: cfg.version, env: cfg.nodeEnv })
  })
  server.on('error', (e) => {
    fatal('server.listen_failed', e)
    process.exit(1)
  })
  startScheduler()

  let closing = false
  const shutdown = (sig) => {
    if (closing) return
    closing = true
    log.info('server.shutdown', { sig })
    stopScheduler()
    const force = setTimeout(() => process.exit(0), 5000)
    if (typeof force.unref === 'function') force.unref()
    server.close(() => {
      closeDatabase()
      process.exit(0)
    })
  }
  process.on('SIGTERM', () => shutdown('SIGTERM'))
  process.on('SIGINT', () => shutdown('SIGINT'))

  // 未捕获异常：记一行然后退出，让 systemd 拉起来（带病继续跑比重启更危险）
  process.on('uncaughtException', (e) => {
    fatal('process.uncaught_exception', e)
    process.exit(1)
  })
  process.on('unhandledRejection', (e) => {
    fatal('process.unhandled_rejection', e)
    process.exit(1)
  })
}

main().catch((e) => {
  fatal('startup.failed', e)
  process.exit(1)
})
