PRAGMA journal_mode = WAL;
PRAGMA synchronous = FULL;
PRAGMA foreign_keys = ON;
PRAGMA busy_timeout = 5000;

-- 键值配置。value 一律 TEXT，读时按 schema 转类型（SPEC §3.5）
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS questions (
  id         TEXT PRIMARY KEY,
  law        TEXT NOT NULL CHECK (law IN ('L1','L2','L3','L4')),
  seq        INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 3),
  text       TEXT NOT NULL CHECK (length(text) BETWEEN 4 AND 200),
  enabled    INTEGER NOT NULL DEFAULT 1 CHECK (enabled IN (0,1)),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_questions_law_seq ON questions(law, seq);

CREATE TABLE IF NOT EXISTS weeks (
  id                 INTEGER PRIMARY KEY AUTOINCREMENT,
  iso_year           INTEGER NOT NULL CHECK (iso_year BETWEEN 2000 AND 2999),
  iso_week           INTEGER NOT NULL CHECK (iso_week BETWEEN 1 AND 53),
  week_start         TEXT    NOT NULL CHECK (week_start GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]'),
  token_hash         TEXT    UNIQUE,
  token_expires_at   INTEGER,
  send_claimed_at    INTEGER,
  sent_at            INTEGER,
  mail_attempts      INTEGER NOT NULL DEFAULT 0,
  reminder_claimed_at INTEGER,
  reminder_sent_at   INTEGER,
  submitted_at       INTEGER,
  score              INTEGER CHECK (score >= 0),
  max_score          INTEGER CHECK (max_score >= 0),
  version            INTEGER NOT NULL DEFAULT 1,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL,
  CHECK (score IS NULL OR max_score IS NULL OR score <= max_score),
  CHECK (submitted_at IS NULL OR (score IS NOT NULL AND max_score IS NOT NULL))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_weeks_iso ON weeks(iso_year, iso_week);
CREATE INDEX IF NOT EXISTS idx_weeks_week_start ON weeks(week_start);
CREATE INDEX IF NOT EXISTS idx_weeks_submitted ON weeks(submitted_at) WHERE submitted_at IS NOT NULL;

-- 答案带题干快照：改题干/停用题目都不影响历史（AC-13）
CREATE TABLE IF NOT EXISTS answers (
  week_id       INTEGER NOT NULL REFERENCES weeks(id) ON DELETE CASCADE,
  question_id   TEXT    NOT NULL,
  value         INTEGER NOT NULL CHECK (value IN (0,1)),
  text_snapshot TEXT    NOT NULL,
  law           TEXT    NOT NULL CHECK (law IN ('L1','L2','L3','L4')),
  seq           INTEGER NOT NULL CHECK (seq BETWEEN 1 AND 3),
  PRIMARY KEY (week_id, question_id)
);
CREATE INDEX IF NOT EXISTS idx_answers_law ON answers(law);

CREATE TABLE IF NOT EXISTS reflections (
  week_id    INTEGER PRIMARY KEY REFERENCES weeks(id) ON DELETE CASCADE,
  f1         TEXT NOT NULL CHECK (length(f1) <= 300),
  f2         TEXT NOT NULL CHECK (length(f2) <= 300),
  f3         TEXT NOT NULL CHECK (length(f3) <= 300),
  f4         TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS events (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  kind       TEXT NOT NULL CHECK (kind IN (
               'mail_sent','mail_failed','mail_skipped','reminder_sent',
               'link_opened','form_submitted','backup_done','backup_failed')),
  week_id    INTEGER REFERENCES weeks(id) ON DELETE SET NULL,
  detail     TEXT,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_events_kind_created ON events(kind, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_events_week ON events(week_id);

CREATE TABLE IF NOT EXISTS mail_log (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  week_id       INTEGER REFERENCES weeks(id) ON DELETE SET NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('weekly','reminder','test','manual')),
  to_addr       TEXT NOT NULL,
  subject       TEXT NOT NULL,
  ok            INTEGER NOT NULL CHECK (ok IN (0,1)),
  smtp_code     TEXT,
  smtp_response TEXT,
  created_at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_mail_log_created ON mail_log(created_at DESC);
