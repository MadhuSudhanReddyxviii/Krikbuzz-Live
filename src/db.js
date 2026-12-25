import { DatabaseSync } from 'node:sqlite';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';

export function openDb(path) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true });
  const db = new DatabaseSync(path);
  db.exec(`
    PRAGMA journal_mode=WAL;
    PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS users(
      id TEXT PRIMARY KEY, email TEXT UNIQUE NOT NULL, name TEXT NOT NULL,
      password_hash TEXT NOT NULL, role TEXT NOT NULL CHECK(role IN ('fan','admin')),
      created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sessions(
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      expires_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS matches(
      id TEXT PRIMARY KEY, state TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS balls(
      match_id TEXT NOT NULL REFERENCES matches(id), seq INTEGER NOT NULL,
      cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL,
      event TEXT NOT NULL, PRIMARY KEY(match_id, seq)
    );
    CREATE INDEX IF NOT EXISTS balls_over ON balls(match_id, cycle, innings, over_no);
    CREATE TABLE IF NOT EXISTS predictions(
      id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL REFERENCES matches(id),
      cycle INTEGER NOT NULL, innings INTEGER NOT NULL, over_no INTEGER NOT NULL,
      user_id TEXT NOT NULL REFERENCES users(id), bucket TEXT NOT NULL,
      points INTEGER, actual_bucket TEXT, created_at INTEGER NOT NULL,
      UNIQUE(match_id, cycle, innings, over_no, user_id)
    );
    CREATE TABLE IF NOT EXISTS chat(
      id INTEGER PRIMARY KEY AUTOINCREMENT, match_id TEXT NOT NULL REFERENCES matches(id),
      user_id TEXT NOT NULL REFERENCES users(id), text TEXT NOT NULL, created_at INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS chat_rate ON chat(match_id, user_id, created_at);
  `);
  return db;
}
export function transaction(db, work) {
  db.exec('BEGIN IMMEDIATE');
  try { const result = work(); db.exec('COMMIT'); return result; }
  catch (error) { db.exec('ROLLBACK'); throw error; }
}
