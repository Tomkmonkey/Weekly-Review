// 打开数据库 + 4 条 pragma（SPEC §3.2/§3.6）。
// 全进程一个连接：better-sqlite3 是同步 API，单连接最简单也最快。
import fs from 'node:fs'
import path from 'node:path'
import Database from 'better-sqlite3'

let current = null

export function openDatabase({ dataDir, filename = 'app.db' }) {
  fs.mkdirSync(dataDir, { recursive: true })
  fs.mkdirSync(path.join(dataDir, 'backup'), { recursive: true })
  fs.mkdirSync(path.join(dataDir, 'keys'), { recursive: true })
  const file = path.join(dataDir, filename)
  const db = new Database(file)
  db.pragma('journal_mode = WAL')
  db.pragma('synchronous = FULL')
  db.pragma('foreign_keys = ON')
  db.pragma('busy_timeout = 5000')
  db.fileName = file
  current = db
  return db
}

export function getDb() {
  if (!current) throw new Error('数据库未打开：请先调用 openDatabase()')
  return current
}

// 探活。G1 的 db 字段用它；路由层不许出现 SQL，所以探活语句放在 db 层。
export function ping() {
  getDb().prepare('SELECT 1 AS x').get()
  return true
}

export function setDbForTest(db) {
  current = db
  return current
}

export function closeDatabase() {
  if (current) {
    try {
      current.close()
    } finally {
      current = null
    }
  }
}
