// Rundgang-Status (users.tour_state), Datumsfelder als Zahlen, Löschen mit Rückgängig per Audit-ID.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3289, B = `http://localhost:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT), REGISTRATION: "open" };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, log = "", cookie = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,measurements,recipes,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await sleep(100);
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "u@x.de", password: "ein-langes-passwort-1", invite: code }, "")).headers.get("set-cookie")!.split(";")[0];
});
after(() => { server?.kill(); });

test("Rundgang: neues Konto ohne Status, Speichern, nur gültige Werte", async () => {
  assert.equal((await (await j("/api/me")).json()).user.tour_state, null);
  assert.equal((await j("/api/tour", "POST", { state: "weiter" })).status, 400);
  assert.equal((await j("/api/tour", "POST", { state: "skipped" }, "")).status, 401);
  assert.equal((await j("/api/tour", "POST", { state: "skipped" })).status, 200);
  assert.equal((await (await j("/api/me")).json()).user.tour_state, "skipped");
  assert.equal((await j("/api/tour", "POST", { state: "done" })).status, 200);
  assert.equal((await (await j("/api/me")).json()).user.tour_state, "done");
});

test("Migration: bestehende Konten gelten als eingewiesen, neue nicht", async () => {
  await pool.query("ALTER TABLE users DROP COLUMN tour_state");        // Zustand vor dieser Version
  await initializeDatabase();
  assert.equal((await pool.query("SELECT tour_state FROM users WHERE email='u@x.de'")).rows[0].tour_state, "done");
  await pool.query("INSERT INTO users(email,pw) VALUES('neu@x.de','x')");
  await initializeDatabase();                                           // erneuter Start ändert neue Konten nicht
  assert.equal((await pool.query("SELECT tour_state FROM users WHERE email='neu@x.de'")).rows[0].tour_state, null);
  await pool.query("DELETE FROM users WHERE email='neu@x.de'");
});

test("Geräteliste und Tokens liefern Zeiten als Zahlen (kein Invalid Date im Browser)", async () => {
  const s = (await (await j("/api/sessions")).json()).sessions;
  assert.ok(s.length >= 1);
  for (const x of s) { assert.equal(typeof x.last_seen, "number"); assert.equal(typeof x.created_at, "number"); assert.ok(!Number.isNaN(new Date(x.last_seen).getTime())); }
  const t = await (await j("/api/tokens", "POST", { name: "T", days: 30 })).json();
  assert.ok(t.token);
  const list = (await (await j("/api/tokens")).json()).tokens;
  assert.equal(typeof list[0].expires_at, "number");
});

test("Löschen liefert eine Audit-ID, über die sich der Eintrag zurückholen lässt (Eintrag, Favorit, Messung)", async () => {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin" }).format(new Date());
  const m = await (await j("/api/entries/meal", "POST", { day, time: "12:00", name: "Suppe", kcal: 200, salt: 1.5 })).json();
  const del = await (await j(`/api/entries/meal/${m.id}`, "DELETE")).json();
  assert.equal(del.deleted, true); assert.equal(typeof del.audit_id, "number");
  assert.equal((await pool.query("SELECT count(*)::int c FROM meals WHERE id=$1", [m.id])).rows[0].c, 0);
  assert.equal((await j(`/api/audit/${del.audit_id}/undo`, "POST")).status, 200);
  const back = (await pool.query("SELECT name,kcal,salt,category FROM meals WHERE id=$1", [m.id])).rows[0];
  assert.deepEqual(back, { name: "Suppe", kcal: 200, salt: 1.5, category: "mittag" });

  const f = await (await j("/api/favorites", "POST", { name: "Riegel", kcal: 150, protein: 5, carbs: 20, fat: 5 })).json();
  const fd = await (await j(`/api/favorites/${f.id}`, "DELETE")).json();
  assert.equal(typeof fd.audit_id, "number");
  assert.equal((await j(`/api/audit/${fd.audit_id}/undo`, "POST")).status, 200);
  assert.equal((await pool.query("SELECT count(*)::int c FROM favorites WHERE name='Riegel'")).rows[0].c, 1);

  const me = await (await j("/api/entries/measure", "POST", { site: "taille", cm: 90, day })).json();
  const md = await (await j(`/api/entries/measure/${me.id}`, "DELETE")).json();
  assert.equal(typeof md.audit_id, "number");
});
