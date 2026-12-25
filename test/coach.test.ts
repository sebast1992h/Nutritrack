// Wochenziel (Ampel) und Alltagsfaktor-Abgleich, jeweils mit gerechneten Fixtures relativ zu "heute".
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3291, B = `http://localhost:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT) };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
const { impliedFactor } = await import("../src/coach.ts");
const { nowIn, addDays } = await import("../src/core.ts");
let server: ChildProcess, log = "", cookie = "";
const today = nowIn("Europe/Berlin").day, year = Number(today.slice(0, 4));
const bmr = (kg: number, y = year) => 10 * kg + 6.25 * 180 - 5 * (y - 1990) + 5;
const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7, monday = addDays(today, -dow);

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "c@x.de", password: "ein-langes-passwort-1", invite: code, tz: "Europe/Berlin" })).headers.get("set-cookie")!.split(";")[0];
});
after(() => server?.kill());
const j = (path: string, method = "GET", body?: unknown) =>
  fetch(B + path, { method, headers: { ...(method === "GET" ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
const add = async (kind: string, b: object) => assert.equal((await j("/api/entries/" + kind, "POST", b)).status, 201);

test("impliedFactor: Handrechnung", () => {
  assert.equal(Math.round(impliedFactor(2000, 0, 27, 0, 1755) * 100) / 100, 1.14);
  assert.equal(Math.round(impliedFactor(2000, -1, 27, 0, 1755) * 100) / 100, 1.3);       // 285 kcal/Tag mehr Verbrauch als Aufnahme
  assert.equal(Math.round(impliedFactor(2000, 0, 27, 200, 1800) * 100) / 100, 1);         // Training wird abgezogen
});

test("Ohne Ziel und ohne Profil: klare Hinweise statt Zahlen", async () => {
  assert.equal((await (await j("/api/weekgoal")).json()).status, "no_goal");
  assert.equal((await (await j("/api/calibration")).json()).status, "no_profile");
  assert.equal((await fetch(B + "/api/weekgoal")).status, 401);
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: 1990, activity_factor: 1.2 });
  const c = await (await j("/api/calibration")).json(); assert.equal(c.status, "too_little_data"); assert.ok(c.reasons.length >= 2);
});

test("Wochenziel: Ampel grün, gelb, rot nach gerechnetem Defizit", async () => {
  await add("weight", { day: addDays(today, -40), time: "07:00", kg: 80 });
  await j("/api/profile", "PUT", { goal_kg: 78, goal_date: addDays(today, 77) });            // 2 kg * 7700 / 77 Tage = 200 kcal Soll je Tag
  const done = []; for (let d = monday; d < today; d = addDays(d, 1)) { done.push(d); await add("meal", { day: d, time: "12:00", name: "Test", kcal: 1500 }); }
  const w = await (await j("/api/weekgoal")).json();
  assert.equal(w.target_per_day, 200); assert.equal(w.target_week, 1400); assert.equal(w.week_from, monday);
  assert.equal(w.remaining_days, 7 - dow);
  if (!done.length) { assert.equal(w.status, "start"); return; }                                // Montag: noch kein abgeschlossener Tag
  const perDay = Math.round(1.2 * bmr(80) - 1500);                                             // Verbrauch minus Aufnahme
  assert.equal(w.status, "ok"); assert.equal(w.logged_days, done.length); assert.equal(w.actual, perDay * done.length);
  assert.equal(w.light, "green"); assert.equal(w.need_total, 1400 - perDay * done.length);
  await pool.query("UPDATE meals SET kcal=$1", [1.2 * bmr(80) - 150]);                         // Defizit 150 von 200 Soll = 75 %
  assert.equal((await (await j("/api/weekgoal")).json()).light, "yellow");
  await pool.query("UPDATE meals SET kcal=$1", [1.2 * bmr(80) + 100]);                         // Überschuss
  const red = await (await j("/api/weekgoal")).json(); assert.equal(red.light, "red"); assert.ok(red.need_total > 1400);
  await j("/api/profile", "PUT", { goal_kg: 85, goal_date: addDays(today, 77) });              // Zunehmen: kein Defizit nötig
  assert.equal((await (await j("/api/weekgoal")).json()).status, "no_deficit_needed");
  await pool.query("DELETE FROM meals"); await j("/api/profile", "PUT", { goal_kg: null, goal_date: null });
});

test("Alltagsfaktor: Vorschlag, passt, unplausibel", async () => {
  for (let i = 28; i >= 1; i--) {
    const d = addDays(today, -i);
    await add("meal", { day: d, time: "12:00", name: "Test", kcal: 2000 });
    if (i % 2 === 0) await add("weight", { day: d, time: "07:00", kg: 80 });
  }
  const c = await (await j("/api/calibration")).json();
  const exp = 2000 / bmr(80);
  assert.equal(c.status, "suggest"); assert.ok(Math.abs(c.observed_factor - exp) < 0.015, `${c.observed_factor} vs ${exp}`);
  assert.equal(c.suggested_factor, c.observed_factor); assert.equal(c.trend_change_kg, 0); assert.equal(c.avg_intake, 2000);
  assert.ok(c.message.includes("eher"));
  await j("/api/profile", "PUT", { activity_factor: Math.round(exp * 100) / 100 });
  assert.equal((await (await j("/api/calibration")).json()).status, "ok");
  await pool.query("UPDATE meals SET kcal=1200");                                              // 1200 kcal und kein Gewichtsverlust: Erfassung unvollständig?
  const bad = await (await j("/api/calibration")).json(); assert.equal(bad.status, "implausible"); assert.ok(bad.message.includes("Erfassung"));
  assert.equal(bad.suggested_factor, undefined, "bei unplausiblem Ergebnis wird nichts vorgeschlagen");
});

test("get_progress (MCP) liefert Wochenziel und Faktor-Prüfung mit", async () => {
  const token = (await (await j("/api/tokens", "POST", { name: "t", days: 5 })).json()).token;
  const r = await (await fetch(B + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name: "get_progress", arguments: {} } }) })).json();
  const out = JSON.parse(r.result.content[0].text); assert.ok(out.week_goal); assert.ok(out.activity_factor_check);
});
