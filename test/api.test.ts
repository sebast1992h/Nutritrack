// Integrationstest: startet den echten Server mit leerer Datenbank und prüft Registrierung, Login-Schutz, Konto und MCP.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, execFileSync, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createHash } from "node:crypto";

const PORT = 3299, B = `http://localhost:${PORT}`;
const env = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test",
  PORT: String(PORT),
};
const { pool, initializeDatabase } = await import("../src/db.ts");
const auth = await import("../src/auth.ts");
let server: ChildProcess, log = "";

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  assert.ok(log.includes("läuft auf Port"), "Server startet nicht:\n" + log);
});
after(() => server?.kill());

const j = (path: string, method = "GET", body?: unknown, cookie?: string) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
const ck = (r: Response) => r.headers.get("set-cookie")!.split(";")[0];
const mcp = (token: string, method: string, params?: unknown) =>
  fetch(B + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }) });

let cookie = "", token = "";

test("Erstes Konto nur mit Einrichtungscode, danach ist die Registrierung geschlossen", async () => {
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)?.[1];
  assert.ok(code);
  const body = { email: "a@x.de", password: "ein-langes-passwort-1" };
  assert.equal((await j("/api/register", "POST", body)).status, 403);
  assert.equal((await j("/api/register", "POST", { ...body, invite: "falsch" })).status, 403);
  const r = await j("/api/register", "POST", { ...body, invite: code });
  assert.equal(r.status, 201);
  cookie = ck(r);
  assert.equal((await (await j("/api/config")).json()).registration, "closed");
  assert.equal((await j("/api/register", "POST", { ...body, email: "b@x.de", invite: code })).status, 403);
});

test("Geschützte Routen verlangen eine Anmeldung", async () => {
  assert.equal((await j("/api/me")).status, 401);
  assert.equal((await j("/api/me", "GET", undefined, cookie)).status, 200);
  assert.equal((await fetch(B + "/api/entries/meal", { method: "POST", headers: { cookie, "content-type": "text/plain" }, body: "{}" })).status, 415); // CSRF-Schutz
});

test("Einträge per REST, Wochenreihe und Prognose-Endpunkt", async () => {
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: 1990, goal_kg: 75, goal_date: "2027-12-01" }, cookie);
  assert.equal((await j("/api/entries/weight", "POST", { kg: 82 }, cookie)).status, 201);
  assert.equal((await j("/api/entries/water", "POST", { ml: 250 }, cookie)).status, 201);
  assert.equal((await j("/api/entries/meal", "POST", { name: "Test", kcal: 500, fiber: 5 }, cookie)).status, 201);
  const d = await (await j("/api/day", "GET", undefined, cookie)).json();
  assert.equal(d.water_ml, 250); assert.equal(d.eaten.fiber, 5);
  assert.equal((await (await j("/api/forecast", "GET", undefined, cookie)).json()).status, "too_little_data");
  assert.equal((await j("/api/favorites", "POST", { name: "Mein Test", kcal: 300 }, cookie)).status, 201);
  assert.equal((await (await j("/api/favorites", "GET", undefined, cookie)).json()).favorites.length, 1);
});

test("MCP: Token nötig, 17 Tools, Wasser und Favoriten funktionieren", async () => {
  token = (await (await j("/api/tokens", "POST", { name: "Test", days: 30 }, cookie)).json()).token;
  assert.equal((await mcp("nt_falsch", "ping")).status, 401);
  const tools = (await (await mcp(token, "tools/list")).json()).result.tools.map((t: any) => t.name);
  for (const t of ["log_meal", "log_water", "log_favorite", "save_favorite", "frequent_meals", "get_progress"]) assert.ok(tools.includes(t), t);
  assert.equal(tools.length, 17);
  const call = async (name: string, args: unknown) => (await (await mcp(token, "tools/call", { name, arguments: args })).json()).result;
  assert.equal((await call("log_water", { ml: 500 })).isError, false);
  const fav = await call("log_favorite", { name: "mein test", portions: 2 });
  assert.equal(fav.isError, false);
  assert.equal(JSON.parse(fav.content[0].text).added.kcal, 600);
  assert.equal((await call("log_meal", { items: [{ name: "x", kcal: -1 }] })).isError ?? true, true);
});

test("Login-Schutz sperrt Konto und IP, aber nur für den Angreifer", { timeout: 60000 }, async () => {
  const k = auth.loginKeys("bob@x.de", "1.2.3.4");
  await pool.query("INSERT INTO rate_limits(key,n,reset_at) VALUES($1,10,$2) ON CONFLICT(key) DO UPDATE SET n=10,reset_at=$2", [k.acctIp, Date.now() + 900000]);
  assert.equal(await auth.reserveLogin("bob@x.de", "1.2.3.4"), false);   // 11. Versuch von derselben IP
  assert.equal(await auth.reserveLogin("bob@x.de", "5.6.7.8"), true);    // Konto ist für andere IPs nicht gesperrt
});

test("Passwortwechsel beendet die anderen Sitzungen", async () => {
  const other = ck(await j("/api/login", "POST", { email: "a@x.de", password: "ein-langes-passwort-1" }));
  assert.equal((await j("/api/me", "GET", undefined, other)).status, 200);
  assert.equal((await j("/api/password", "POST", { current: "ein-langes-passwort-1", next: "neues-langes-passwort-2" }, cookie)).status, 200);
  assert.equal((await j("/api/me", "GET", undefined, other)).status, 401);
  assert.equal((await j("/api/me", "GET", undefined, cookie)).status, 200);
});
