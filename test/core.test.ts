import { test, before } from "node:test";
import assert from "node:assert/strict";
import { randomBytes, scryptSync } from "node:crypto";

process.env.DATABASE_URL ??= "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";

const { pool, initializeDatabase } = await import("../src/db.ts");
const core = await import("../src/core.ts");
const auth = await import("../src/auth.ts");

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
});

const mkUser = async (email: string) => {
  const r = await pool.query(
    "INSERT INTO users(email,pw,tz,sex,height_cm,birth_year) VALUES($1,$2,$3,$4,$5,$6) RETURNING id",
    [email, "x", "Europe/Berlin", "m", 180, 1990],
  );
  return (await core.getUser(r.rows[0].id))!;
};
const DAY = "2026-01-10";

test("Grundumsatz nach Mifflin-St Jeor", async () => {
  const u = await mkUser("bmr@x.de");
  assert.equal(core.bmrFor(u, 84, "2026-12-01"), 1790);
  assert.equal(core.bmrFor(u, null, DAY), null);
});

test("Gewichtstrend glättet Ausschläge", async () => {
  const u = await mkUser("trend@x.de");
  await core.addEntry(u, "weight", { day: "2026-01-01", kg: 80 }, "test");
  await core.addEntry(u, "weight", { day: "2026-01-02", kg: 82 }, "test");
  assert.equal((await core.daySummary(u, "2026-01-02")).trend_kg, 80.4);
});

test("Defizit, Budget und Makroziele", async () => {
  const u = await mkUser("plan@x.de");
  await core.addEntry(u, "weight", { day: DAY, kg: 80 }, "test");
  await core.addEntry(u, "meal", { day: DAY, name: "Essen", kcal: 1800, protein: 100, carbs: 200, fat: 60 }, "test");
  let d = await core.daySummary(u, DAY);
  assert.equal(d.deficit_kcal, 475);
  const u2 = await core.updateProfile(u, { goal_kg: 75, goal_date: "2026-04-20" });
  d = await core.daySummary(u2, DAY);
  assert.equal(d.plan.required_deficit_kcal, 385);
  assert.equal(d.plan.target_kcal, 1890);
  assert.equal(d.plan.protein_g, 144);
});

test("Tage ohne Mahlzeiten haben kein Defizit", async () => {
  const u = await mkUser("nodef@x.de");
  await core.addEntry(u, "weight", { day: DAY, kg: 80 }, "test");
  assert.equal((await core.daySummary(u, DAY)).deficit_kcal, null);
});

test("Wasser, Ballaststoffe und Zucker werden summiert", async () => {
  const u = await mkUser("water@x.de");
  await core.addEntry(u, "water", { day: DAY, ml: 250 }, "test");
  await core.addEntry(u, "water", { day: DAY, ml: 500 }, "test");
  await core.addEntry(u, "meal", { day: DAY, name: "Müsli", kcal: 300, fiber: 6, sugar: 12 }, "test");
  await core.addEntry(u, "meal", { day: DAY, name: "Apfel", kcal: 80, fiber: 3, sugar: 15 }, "test");
  const d = await core.daySummary(u, DAY);
  assert.equal(d.water_ml, 750);
  assert.equal(d.eaten.fiber, 9);
  assert.equal(d.eaten.sugar, 27);
  assert.equal((await core.series(u, DAY, DAY))[0].water, 750);
});

test("Eingaben werden validiert", async () => {
  const u = await mkUser("valid@x.de");
  await assert.rejects(() => core.addEntry(u, "meal", { name: "x", kcal: -5 }, "test"));
  await assert.rejects(() => core.addEntry(u, "weight", { kg: 5 }, "test"));
  await assert.rejects(() => core.addEntry(u, "water", { ml: 99999 }, "test"));
});

test("Mandantentrennung: fremde Einträge sind unsichtbar", async () => {
  const a = await mkUser("a@x.de"), b = await mkUser("b@x.de");
  const e = await core.addEntry(a, "meal", { day: DAY, name: "Geheim", kcal: 500 }, "test");
  assert.equal((await core.daySummary(b, DAY)).meals.length, 0);
  await assert.rejects(() => core.updateEntry(b, "meal", e.id, { kcal: 1 }), /nicht gefunden/);
  await assert.rejects(() => core.deleteEntry(b, "meal", e.id), /nicht gefunden/);
});

test("Update ändert nur angegebene Felder", async () => {
  const u = await mkUser("upd@x.de");
  const e = await core.addEntry(u, "meal", { day: DAY, name: "Pasta", kcal: 600, protein: 20, carbs: 90, fat: 15 }, "test");
  await core.updateEntry(u, "meal", e.id, { kcal: 650 });
  const m = (await core.daySummary(u, DAY)).meals[0];
  assert.deepEqual([m.kcal, m.protein, m.carbs, m.fat], [650, 20, 90, 15]);
});

test("Favoriten werden gespeichert und per Teilname verwendet", async () => {
  const u = await mkUser("fav@x.de");
  await core.saveFavorite(u, { name: "Haferflocken-Frühstück", kcal: 400, protein: 15, carbs: 60, fat: 10, fiber: 8 });
  await core.saveFavorite(u, { name: "haferflocken-frühstück", kcal: 420, protein: 15, carbs: 60, fat: 10 });
  assert.equal((await core.listFavorites(u)).length, 1);
  const added = await core.logFavorite(u, "hafer", 2, DAY, "08:00");
  assert.equal(added.kcal, 840);
  assert.equal((await core.listFavorites(u))[0].uses, 1);
});

test("Häufige Mahlzeiten: Wiederholungen ohne Favoriten", async () => {
  const u = await mkUser("freq@x.de");
  const today = core.nowIn(u.tz).day;
  for (const off of [-1, -2, -3]) await core.addEntry(u, "meal", { day: core.addDays(today, off), name: "Skyr mit Beeren", kcal: 200 }, "test");
  await core.addEntry(u, "meal", { day: today, name: "Einmalgericht", kcal: 900 }, "test");
  const f = await core.frequentMeals(u);
  assert.equal(f.length, 1);
  assert.equal(f[0].name, "Skyr mit Beeren");
  assert.equal(Number(f[0].times), 3);
});

test("Prognose liefert einen gültigen Status", async () => {
  const u = await mkUser("forecast@x.de");
  await core.updateProfile(u, { goal_kg: 75 });
  assert.equal((await core.forecast((await core.getUser(u.id))!)).status, "no_goal");
  const today = core.nowIn(u.tz).day;
  for (let i = 1; i <= 5; i++) {
    const day = core.addDays(today, -i);
    await core.addEntry(u, "weight", { day, kg: 80 }, "test");
    await core.addEntry(u, "meal", { day, name: "Tag", kcal: 1800 }, "test");
  }
  const f = await core.forecast((await core.getUser(u.id))!);
  assert.ok(["ok", "too_little_data"].includes(f.status));
});

test("Passwörter werden gehasht und geprüft", async () => {
  const h = await auth.hashPw("ein-sicheres-passwort");
  assert.match(h, /^scrypt\$131072\$8\$1\$/);
  assert.deepEqual(await auth.checkPw("ein-sicheres-passwort", h), { ok: true, rehash: false });
  assert.equal((await auth.checkPw("falsch", h)).ok, false);
  const salt = randomBytes(16);
  const legacy = salt.toString("hex") + ":" + scryptSync("altes-passwort-123", salt, 64).toString("hex");
  assert.deepEqual(await auth.checkPw("altes-passwort-123", legacy), { ok: true, rehash: true });
});

test("Rate-Limits zählen und sperren", async () => {
  const key = "test:" + randomBytes(4).toString("hex");
  for (let i = 0; i < 3; i++) await auth.bump(key, 60_000);
  assert.equal(await auth.blocked(key, 3), true);
  await auth.clearLimit(key);
  assert.equal(await auth.blocked(key, 1), false);
});

test("API-Tokens laufen ab", async () => {
  const u = await mkUser("token@x.de");
  const t = await auth.createToken(u.id, "Test", 30);
  assert.match(t.token, /^nt_/);
  assert.equal((await auth.authToken(t.token))?.userId, u.id);
  await pool.query("UPDATE api_tokens SET expires_at=$1 WHERE id=$2", [Date.now() - 1000, t.id]);
  assert.equal(await auth.authToken(t.token), null);
});

test("Sitzungen laufen ab und werden nach Leerlauf ungültig", async () => {
  const u = await mkUser("session@x.de");
  const token = await auth.createSession(u.id, "Test");
  assert.equal((await auth.findSession(token))?.userId, u.id);
  await pool.query("UPDATE sessions SET last_seen=$1 WHERE user_id=$2", [Date.now() - 20 * 864e5, u.id]);
  assert.equal(await auth.findSession(token), null);
});
