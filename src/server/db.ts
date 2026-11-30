import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

let dbInstance: DatabaseSync | null = null;
let currentDbPath = '';

export function getDb(customPath?: string): DatabaseSync {
  const targetPath = customPath || process.env.SQLITE_DB_PATH || './data/eventflow.db';
  if (dbInstance && currentDbPath === targetPath) {
    return dbInstance;
  }
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
  }

  if (targetPath !== ':memory:') {
    const dir = path.dirname(path.resolve(targetPath));
    fs.mkdirSync(dir, { recursive: true });
  }

  const db = new DatabaseSync(targetPath);
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA busy_timeout = 5000;');

  runMigrations(db);

  dbInstance = db;
  currentDbPath = targetPath;
  return db;
}

export function closeDb() {
  if (dbInstance) {
    dbInstance.close();
    dbInstance = null;
    currentDbPath = '';
  }
}

function runMigrations(db: DatabaseSync) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id TEXT PRIMARY KEY,
      applied_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  const applied = db
    .prepare('SELECT id FROM schema_migrations WHERE id = ?')
    .get('001_init') as { id: string } | undefined;

  if (!applied) {
    const migrationPath = path.resolve(process.cwd(), 'migrations/001_init.sql');
    const sql = fs.readFileSync(migrationPath, 'utf8');
    db.exec(sql);
    db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('001_init');
  }

  const appliedHasVip = db
    .prepare('SELECT id FROM schema_migrations WHERE id = ?')
    .get('002_event_has_vip') as { id: string } | undefined;

  if (!appliedHasVip) {
    const cols = db.prepare(`PRAGMA table_info(events)`).all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === 'has_vip')) {
      db.exec('ALTER TABLE events ADD COLUMN has_vip INTEGER NOT NULL DEFAULT 1;');
    }
    db.prepare('INSERT INTO schema_migrations (id) VALUES (?)').run('002_event_has_vip');
  }
}

export function runInTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Ignore rollback error if transaction already closed
    }
    throw err;
  }
}
