import pg from "pg";
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const { Pool } = pg;

export const pool = new Pool({
  connectionString: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack",
});

export const query = (text: string, params: unknown[] = []) =>
  pool.query(text, params);

export const get = async <T = any>(text: string, params: unknown[] = []) => {
  const r = await pool.query(text, params);
  return r.rows[0] as T | undefined;
};

export const all = async <T = any>(text: string, params: unknown[] = []) => {
  const r = await pool.query(text, params);
  return r.rows as T[];
};

export const execute = async (text: string, params: unknown[] = []) => {
  const r = await pool.query(text, params);
  return { changes: r.rowCount ?? 0 };
};

export const transaction = async <T>(fn: (client: pg.PoolClient) => Promise<T>) => {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const result = await fn(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release();
  }
};

export async function initializeDatabase() {
  await pool.query(`
    CREATE TABLE IF NOT EXISTS users(
      id SERIAL PRIMARY KEY, email TEXT UNIQUE NOT NULL, pw TEXT NOT NULL,
      tz TEXT NOT NULL DEFAULT 'Europe/Berlin', sex TEXT, height_cm REAL, birth_year INTEGER,
      activity_factor REAL NOT NULL DEFAULT 1.3, goal_kg REAL, goal_date TEXT,
      protein_per_kg REAL NOT NULL DEFAULT 1.8, fat_pct REAL NOT NULL DEFAULT 25,
      water_goal_ml REAL NOT NULL DEFAULT 2500, fiber_goal_g REAL NOT NULL DEFAULT 30,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS sessions(
      id SERIAL PRIMARY KEY, token_hash TEXT UNIQUE NOT NULL,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      expires_at BIGINT NOT NULL, created_at BIGINT, last_seen BIGINT, ua TEXT);
    CREATE TABLE IF NOT EXISTS api_tokens(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, token_hash TEXT UNIQUE NOT NULL, last_used TEXT,
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(), expires_at BIGINT);
    CREATE TABLE IF NOT EXISTS rate_limits(
      key TEXT PRIMARY KEY, n INTEGER NOT NULL, reset_at BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS meals(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL, name TEXT NOT NULL, kcal REAL NOT NULL,
      protein REAL NOT NULL DEFAULT 0, carbs REAL NOT NULL DEFAULT 0, fat REAL NOT NULL DEFAULT 0,
      fiber REAL, sugar REAL, source TEXT NOT NULL DEFAULT 'llm_estimate', note TEXT, via TEXT);
    CREATE TABLE IF NOT EXISTS activities(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL, name TEXT NOT NULL, minutes REAL, kcal REAL NOT NULL,
      source TEXT NOT NULL DEFAULT 'llm_estimate', via TEXT);
    CREATE TABLE IF NOT EXISTS weights(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL, kg REAL NOT NULL, via TEXT);
    CREATE TABLE IF NOT EXISTS water(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL, ml REAL NOT NULL, via TEXT);
    CREATE TABLE IF NOT EXISTS measurements(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      day TEXT NOT NULL, time TEXT NOT NULL, site TEXT NOT NULL, cm REAL NOT NULL, via TEXT);
    CREATE INDEX IF NOT EXISTS measurements_user_day ON measurements(user_id, site, day);
    CREATE TABLE IF NOT EXISTS recipes(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, portions REAL NOT NULL DEFAULT 1, items JSONB NOT NULL DEFAULT '[]', created_at TIMESTAMPTZ NOT NULL DEFAULT now());
    CREATE TABLE IF NOT EXISTS favorites(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      name TEXT NOT NULL, kcal REAL NOT NULL, protein REAL NOT NULL DEFAULT 0,
      carbs REAL NOT NULL DEFAULT 0, fat REAL NOT NULL DEFAULT 0, fiber REAL, sugar REAL,
      uses INTEGER NOT NULL DEFAULT 0, last_used TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS i_favorites_name ON favorites(user_id, LOWER(name));
    CREATE INDEX IF NOT EXISTS i_water ON water(user_id, day);
    CREATE INDEX IF NOT EXISTS i_meals ON meals(user_id, day);
    CREATE INDEX IF NOT EXISTS i_acts ON activities(user_id, day);
    CREATE INDEX IF NOT EXISTS i_wts ON weights(user_id, day);
    CREATE TABLE IF NOT EXISTS audit_events(
      id BIGSERIAL PRIMARY KEY,
      user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      actor_type TEXT NOT NULL,
      actor_name TEXT NOT NULL,
      source TEXT NOT NULL,
      action TEXT NOT NULL,
      entity_type TEXT NOT NULL,
      entity_id TEXT,
      batch_id TEXT,
      before_data JSONB,
      after_data JSONB,
      summary TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'active',
      created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
      undone_at TIMESTAMPTZ,
      undo_event_id BIGINT REFERENCES audit_events(id));
    CREATE INDEX IF NOT EXISTS i_audit_user ON audit_events(user_id, created_at DESC);
    CREATE INDEX IF NOT EXISTS i_audit_batch ON audit_events(batch_id);
    ALTER TABLE users ADD COLUMN IF NOT EXISTS chat_consent_at TIMESTAMPTZ;
    ALTER TABLE api_tokens ADD COLUMN IF NOT EXISTS scope TEXT NOT NULL DEFAULT 'mcp';
    ALTER TABLE users ADD COLUMN IF NOT EXISTS health_workouts BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS health_water BOOLEAN NOT NULL DEFAULT TRUE;
    ALTER TABLE weights ADD COLUMN IF NOT EXISTS external_id TEXT;
    ALTER TABLE activities ADD COLUMN IF NOT EXISTS external_id TEXT;
    ALTER TABLE water ADD COLUMN IF NOT EXISTS external_id TEXT;
    CREATE UNIQUE INDEX IF NOT EXISTS weights_ext ON weights(user_id, external_id) WHERE external_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS activities_ext ON activities(user_id, external_id) WHERE external_id IS NOT NULL;
    CREATE UNIQUE INDEX IF NOT EXISTS water_ext ON water(user_id, external_id) WHERE external_id IS NOT NULL;
    -- Gelöschte importierte Einträge merken, damit der nächste Import sie nicht wieder anlegt (kein FK: Konto-Löschung bleibt einfach)
    CREATE TABLE IF NOT EXISTS ingest_ignored(user_id INTEGER NOT NULL, kind TEXT NOT NULL, external_id TEXT NOT NULL, PRIMARY KEY(user_id, kind, external_id));
    CREATE OR REPLACE FUNCTION nt_ignore_deleted() RETURNS trigger AS $f$
    BEGIN
      IF OLD.external_id IS NOT NULL AND EXISTS (SELECT 1 FROM users WHERE id = OLD.user_id) THEN
        INSERT INTO ingest_ignored(user_id, kind, external_id) VALUES (OLD.user_id, TG_ARGV[0], OLD.external_id) ON CONFLICT DO NOTHING;
      END IF;
      RETURN OLD;
    END $f$ LANGUAGE plpgsql;
    DROP TRIGGER IF EXISTS weights_ignore ON weights; CREATE TRIGGER weights_ignore AFTER DELETE ON weights FOR EACH ROW EXECUTE FUNCTION nt_ignore_deleted('weight');
    DROP TRIGGER IF EXISTS activities_ignore ON activities; CREATE TRIGGER activities_ignore AFTER DELETE ON activities FOR EACH ROW EXECUTE FUNCTION nt_ignore_deleted('workout');
    DROP TRIGGER IF EXISTS water_ignore ON water; CREATE TRIGGER water_ignore AFTER DELETE ON water FOR EACH ROW EXECUTE FUNCTION nt_ignore_deleted('water');
    ALTER TABLE users ADD COLUMN IF NOT EXISTS telegram_chat_id BIGINT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS remind_at TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS remind_last TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS digest_at TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS digest_last TEXT;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS digest_cfg JSONB;
    CREATE UNIQUE INDEX IF NOT EXISTS users_telegram_chat ON users(telegram_chat_id) WHERE telegram_chat_id IS NOT NULL;
    ALTER TABLE meals ADD COLUMN IF NOT EXISTS category TEXT;
    ALTER TABLE meals ADD COLUMN IF NOT EXISTS sat_fat REAL;
    ALTER TABLE meals ADD COLUMN IF NOT EXISTS salt REAL;
    ALTER TABLE favorites ADD COLUMN IF NOT EXISTS sat_fat REAL;
    ALTER TABLE favorites ADD COLUMN IF NOT EXISTS salt REAL;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS salt_goal_g REAL NOT NULL DEFAULT 6;
    ALTER TABLE users ADD COLUMN IF NOT EXISTS checkin_dismissed TEXT;
    -- Rundgang: NULL = noch nicht angeboten. Bestehende Konten gelten beim Anlegen der Spalte als eingewiesen.
    DO $$ BEGIN
      IF NOT EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='users' AND column_name='tour_state') THEN
        ALTER TABLE users ADD COLUMN tour_state TEXT;
        UPDATE users SET tour_state='done';
      END IF;
    END $$;
    -- Kategorie nach Uhrzeit nachtragen (einmalig wirksam, danach gibt es keine Zeilen ohne Kategorie mehr)
    UPDATE meals SET category = CASE
      WHEN time >= '04:00' AND time < '10:30' THEN 'fruehstueck'
      WHEN time >= '10:30' AND time < '14:30' THEN 'mittag'
      WHEN time >= '17:00' AND time < '21:30' THEN 'abend'
      ELSE 'snack' END
      WHERE category IS NULL;
    CREATE TABLE IF NOT EXISTS telegram_links(
      user_id INTEGER PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE, code_hash TEXT NOT NULL, expires_at BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS product_cache(
      barcode TEXT PRIMARY KEY, found BOOLEAN NOT NULL, data JSONB, fetched_at BIGINT NOT NULL);
    CREATE TABLE IF NOT EXISTS user_products(
      id SERIAL PRIMARY KEY, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      barcode TEXT NOT NULL, data JSONB NOT NULL, updated_at BIGINT NOT NULL, UNIQUE(user_id, barcode));
  `);
}
