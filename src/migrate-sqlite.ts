import { existsSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { initializeDatabase, pool } from "./db.ts";

export async function migrateSqliteIfPresent() {
  await initializeDatabase();
  const path = process.env.SQLITE_DB_PATH ?? "/data/app.db";
  if (!existsSync(path)) return false;

  const count = await pool.query("SELECT COUNT(*) c FROM users");
  if (Number(count.rows[0].c) > 0) return false;

  const sqlite = new DatabaseSync(path, { readonly: true });
  const rows = <T>(sql: string) => sqlite.prepare(sql).all() as T[];
  const client = await pool.connect();
  try {
    await client.query("BEGIN");

    for (const u of rows<any>("SELECT * FROM users")) {
      await client.query(`INSERT INTO users(id,email,pw,tz,sex,height_cm,birth_year,activity_factor,goal_kg,goal_date,
        protein_per_kg,fat_pct,water_goal_ml,fiber_goal_g,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)
        ON CONFLICT(id) DO NOTHING`,
        [u.id,u.email,u.pw,u.tz,u.sex,u.height_cm,u.birth_year,u.activity_factor,u.goal_kg,u.goal_date,
         u.protein_per_kg,u.fat_pct,u.water_goal_ml ?? 2500,u.fiber_goal_g ?? 30,u.created_at]);
    }

    for (const r of rows<any>("SELECT * FROM sessions")) {
      await client.query(`INSERT INTO sessions(token_hash,user_id,expires_at,created_at,last_seen,ua)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(token_hash) DO NOTHING`,
        [r.token_hash,r.user_id,r.expires_at,r.created_at,r.last_seen,r.ua]);
    }
    for (const r of rows<any>("SELECT * FROM api_tokens")) {
      await client.query(`INSERT INTO api_tokens(id,user_id,name,token_hash,last_used,created_at,expires_at)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.name,r.token_hash,r.last_used,r.created_at,r.expires_at]);
    }
    for (const r of rows<any>("SELECT * FROM meals")) {
      await client.query(`INSERT INTO meals(id,user_id,day,time,name,kcal,protein,carbs,fat,fiber,sugar,source,note,via)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.day,r.time,r.name,r.kcal,r.protein,r.carbs,r.fat,r.fiber,r.sugar,r.source,r.note,r.via]);
    }
    for (const r of rows<any>("SELECT * FROM activities")) {
      await client.query(`INSERT INTO activities(id,user_id,day,time,name,minutes,kcal,source,via)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.day,r.time,r.name,r.minutes,r.kcal,r.source,r.via]);
    }
    for (const r of rows<any>("SELECT * FROM weights")) {
      await client.query(`INSERT INTO weights(id,user_id,day,time,kg,via) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.day,r.time,r.kg,r.via]);
    }
    for (const r of rows<any>("SELECT * FROM water")) {
      await client.query(`INSERT INTO water(id,user_id,day,time,ml,via) VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.day,r.time,r.ml,r.via]);
    }
    for (const r of rows<any>("SELECT * FROM favorites")) {
      await client.query(`INSERT INTO favorites(id,user_id,name,kcal,protein,carbs,fat,fiber,sugar,uses,last_used)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) ON CONFLICT(id) DO NOTHING`,
        [r.id,r.user_id,r.name,r.kcal,r.protein,r.carbs,r.fat,r.fiber,r.sugar,r.uses,r.last_used]);
    }

    for (const r of rows<any>("SELECT * FROM rate_limits")) {
      await client.query("INSERT INTO rate_limits(key,n,reset_at) VALUES($1,$2,$3) ON CONFLICT(key) DO NOTHING",
        [r.key,r.n,r.reset]);
    }
    await client.query(`
      SELECT setval('users_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM users),1));
      SELECT setval('sessions_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM sessions),1));
      SELECT setval('api_tokens_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM api_tokens),1));
      SELECT setval('meals_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM meals),1));
      SELECT setval('activities_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM activities),1));
      SELECT setval('weights_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM weights),1));
      SELECT setval('water_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM water),1));
      SELECT setval('favorites_id_seq', GREATEST((SELECT COALESCE(MAX(id),0) FROM favorites),1));
    `);
    await client.query("COMMIT");
    return true;
  } catch (error) {
    await client.query("ROLLBACK");
    throw error;
  } finally {
    sqlite.close();
    client.release();
  }
}
