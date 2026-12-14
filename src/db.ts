import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";

const path = process.env.DB_PATH ?? "./data/app.db";
mkdirSync(dirname(path), { recursive: true });
export const db = new DatabaseSync(path);

db.exec(`
PRAGMA journal_mode=WAL;
PRAGMA foreign_keys=ON;
CREATE TABLE IF NOT EXISTS users(
  id INTEGER PRIMARY KEY, email TEXT UNIQUE NOT NULL, pw TEXT NOT NULL,
  tz TEXT NOT NULL DEFAULT 'Europe/Berlin', sex TEXT, height_cm REAL, birth_year INTEGER,
  activity_factor REAL NOT NULL DEFAULT 1.3, goal_kg REAL, goal_date TEXT,
  protein_per_kg REAL NOT NULL DEFAULT 1.8, fat_pct REAL NOT NULL DEFAULT 25,
  created_at TEXT DEFAULT CURRENT_TIMESTAMP);
CREATE TABLE IF NOT EXISTS sessions(
  token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE, expires_at INTEGER NOT NULL,
  created_at INTEGER, last_seen INTEGER, ua TEXT);
CREATE TABLE IF NOT EXISTS api_tokens(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, last_used TEXT, created_at TEXT DEFAULT CURRENT_TIMESTAMP, expires_at INTEGER);
CREATE TABLE IF NOT EXISTS rate_limits(key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS meals(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, time TEXT NOT NULL, name TEXT NOT NULL, kcal REAL NOT NULL,
  protein REAL NOT NULL DEFAULT 0, carbs REAL NOT NULL DEFAULT 0, fat REAL NOT NULL DEFAULT 0,
  fiber REAL, sugar REAL, source TEXT NOT NULL DEFAULT 'llm_estimate', note TEXT, via TEXT);
CREATE TABLE IF NOT EXISTS activities(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, time TEXT NOT NULL, name TEXT NOT NULL, minutes REAL, kcal REAL NOT NULL,
  source TEXT NOT NULL DEFAULT 'llm_estimate', via TEXT);
CREATE TABLE IF NOT EXISTS weights(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, time TEXT NOT NULL, kg REAL NOT NULL, via TEXT);
CREATE TABLE IF NOT EXISTS water(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL, time TEXT NOT NULL, ml REAL NOT NULL, via TEXT);
CREATE TABLE IF NOT EXISTS favorites(
  id INTEGER PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  name TEXT NOT NULL COLLATE NOCASE, kcal REAL NOT NULL, protein REAL NOT NULL DEFAULT 0, carbs REAL NOT NULL DEFAULT 0,
  fat REAL NOT NULL DEFAULT 0, fiber REAL, sugar REAL, uses INTEGER NOT NULL DEFAULT 0, last_used TEXT, UNIQUE(user_id, name));
CREATE INDEX IF NOT EXISTS i_water ON water(user_id, day);
CREATE INDEX IF NOT EXISTS i_meals ON meals(user_id, day);
CREATE INDEX IF NOT EXISTS i_acts ON activities(user_id, day);
CREATE INDEX IF NOT EXISTS i_wts ON weights(user_id, day);
`);

// Migration für Datenbanken aus Version 0.1
const addCol = (t: string, c: string, def: string) => { if (!(db.prepare(`PRAGMA table_info(${t})`).all() as any[]).some((x) => x.name === c)) db.exec(`ALTER TABLE ${t} ADD COLUMN ${c} ${def}`); };
addCol("sessions", "created_at", "INTEGER"); addCol("sessions", "last_seen", "INTEGER"); addCol("sessions", "ua", "TEXT"); addCol("api_tokens", "expires_at", "INTEGER");
addCol("users", "water_goal_ml", "REAL NOT NULL DEFAULT 2500"); addCol("users", "fiber_goal_g", "REAL NOT NULL DEFAULT 30");
db.exec("UPDATE sessions SET created_at=COALESCE(created_at,strftime('%s','now')*1000), last_seen=COALESCE(last_seen,strftime('%s','now')*1000)");

// Tägliches Backup per VACUUM INTO (konsistent, auch im laufenden Betrieb). Die letzten 14 bleiben.
const BK = process.env.BACKUP_DIR ?? join(dirname(path), "backups");
export function backup() {
  try {
    mkdirSync(BK, { recursive: true });
    const f = join(BK, `nutritrack-${new Date().toISOString().slice(0, 10)}.db`);
    if (!existsSync(f)) db.exec(`VACUUM INTO '${f.replace(/'/g, "''")}'`);
    readdirSync(BK).filter((n) => n.startsWith("nutritrack-")).sort().slice(0, -14).forEach((n) => rmSync(join(BK, n)));
  } catch (e) {
    console.error("backup failed", e);
  }
}
