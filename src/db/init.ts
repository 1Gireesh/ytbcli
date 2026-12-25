import type { Database } from "bun:sqlite"

function tableColumns(sqlite: Database, table: string): Set<string> {
  const rows = sqlite.query(`PRAGMA table_info(${table})`).all() as Array<{ name: string }>
  return new Set(rows.map((row) => row.name))
}

function ensureColumn(sqlite: Database, table: string, column: string, definition: string): void {
  const columns = tableColumns(sqlite, table)
  if (!columns.has(column)) {
    sqlite.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`)
  }
}

function repairLiteralTimestamps(sqlite: Database, table: string, columns: string[]): void {
  const existing = tableColumns(sqlite, table)
  for (const column of columns) {
    if (existing.has(column)) {
      sqlite.exec(`UPDATE ${table} SET ${column} = datetime('now') WHERE ${column} = 'datetime(''now'')'`)
    }
  }
}

export function initializeDatabase(sqlite: Database): void {
  sqlite.exec("PRAGMA journal_mode = WAL")
  sqlite.exec("PRAGMA foreign_keys = ON")

  sqlite.exec(`
    CREATE TABLE IF NOT EXISTS playlists (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playlist_items (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      playlist_id INTEGER NOT NULL,
      url TEXT NOT NULL,
      title TEXT,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (playlist_id) REFERENCES playlists(id) ON DELETE CASCADE
    );

    CREATE TABLE IF NOT EXISTS queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      title TEXT,
      channel TEXT,
      duration INTEGER,
      position INTEGER NOT NULL DEFAULT 0,
      created_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS playback_state (
      id INTEGER PRIMARY KEY DEFAULT 1,
      queue_id INTEGER,
      position REAL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now')),
      FOREIGN KEY (queue_id) REFERENCES queue(id) ON DELETE SET NULL
    );

    CREATE TABLE IF NOT EXISTS history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      title TEXT,
      channel TEXT,
      duration INTEGER,
      started_at TEXT,
      finished_at TEXT,
      watched_duration INTEGER,
      played_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS config (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL,
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS ratings (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      title TEXT,
      channel TEXT,
      duration INTEGER,
      rating INTEGER NOT NULL,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS media_stats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL UNIQUE,
      title TEXT,
      channel TEXT,
      duration INTEGER,
      play_count INTEGER NOT NULL DEFAULT 0,
      repeat_count INTEGER NOT NULL DEFAULT 0,
      watched_seconds INTEGER NOT NULL DEFAULT 0,
      completed_count INTEGER NOT NULL DEFAULT 0,
      skip_count INTEGER NOT NULL DEFAULT 0,
      last_position REAL NOT NULL DEFAULT 0,
      first_played_at TEXT,
      last_played_at TEXT,
      created_at TEXT DEFAULT (datetime('now')),
      updated_at TEXT DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_media_stats_watched ON media_stats(watched_seconds DESC);
    CREATE INDEX IF NOT EXISTS idx_media_stats_plays ON media_stats(play_count DESC);
    CREATE INDEX IF NOT EXISTS idx_media_stats_repeats ON media_stats(repeat_count DESC);
    CREATE INDEX IF NOT EXISTS idx_media_stats_last ON media_stats(last_played_at DESC);

    CREATE TABLE IF NOT EXISTS tracker_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      url TEXT NOT NULL,
      event TEXT NOT NULL,
      detail TEXT,
      title TEXT,
      position REAL,
      duration INTEGER,
      delta_seconds INTEGER NOT NULL DEFAULT 0,
      at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_tracker_events_at ON tracker_events(at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_tracker_events_url ON tracker_events(url, at DESC);
    CREATE INDEX IF NOT EXISTS idx_tracker_events_event ON tracker_events(event);

    CREATE TABLE IF NOT EXISTS tracker_daily (
      day TEXT PRIMARY KEY,
      watched_seconds INTEGER NOT NULL DEFAULT 0,
      plays INTEGER NOT NULL DEFAULT 0,
      repeats INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT DEFAULT (datetime('now'))
    );
  `)

  ensureColumn(sqlite, "queue", "channel", "TEXT")
  ensureColumn(sqlite, "queue", "duration", "INTEGER")
  ensureColumn(sqlite, "history", "started_at", "TEXT")
  ensureColumn(sqlite, "history", "finished_at", "TEXT")
  ensureColumn(sqlite, "history", "watched_duration", "INTEGER")

  repairLiteralTimestamps(sqlite, "playlists", ["created_at", "updated_at"])
  repairLiteralTimestamps(sqlite, "playlist_items", ["created_at"])
  repairLiteralTimestamps(sqlite, "queue", ["created_at"])
  repairLiteralTimestamps(sqlite, "history", ["played_at"])
  repairLiteralTimestamps(sqlite, "config", ["updated_at"])
  repairLiteralTimestamps(sqlite, "ratings", ["created_at", "updated_at"])
}
