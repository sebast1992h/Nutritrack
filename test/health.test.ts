// Apple-Health-Import: Token-Trennung, Idempotenz, Zeitzonen/Sommerzeit, Regeln für Gewicht und Trainings, Rückgängig, Grenzen.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3292, B = `http://localhost:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT) };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, log = "", cookie = "", ing = "", mcpTok = "";

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users,ingest_ignored RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await api("/api/register", "POST", { email: "h@x.de", password: "ein-langes-passwort-1", invite: code, tz: "Europe/Berlin" })).headers.get("set-cookie")!.split(";")[0];
  ing = (await (await api("/api/tokens", "POST", { name: "Health", days: 30, scope: "ingest" })).json()).token;
  mcpTok = (await (await api("/api/tokens", "POST", { name: "Claude", days: 30 })).json()).token;
});
after(() => server?.kill());
const api = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
const push = (body: unknown, token = ing, headers: Record<string, string> = {}) =>
  fetch(B + "/api/ingest/health", { method: "POST", headers: { "content-type": "application/json", authorization: "Bearer " + token, ...headers }, body: typeof body === "string" ? body : JSON.stringify(body) });
const q = async (sql: string, ...a: unknown[]) => (await pool.query(sql, a)).rows;

test("Token-Typen sind getrennt, ohne Token geht nichts", async () => {
  assert.equal((await push({}, mcpTok)).status, 401, "MCP-Token darf nicht importieren");
  assert.equal((await push({}, "nt_falsch")).status, 401);
  assert.equal((await fetch(B + "/api/ingest/health", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  assert.equal((await fetch(B + "/api/ingest/health", { headers: { authorization: "Bearer " + ing } })).status, 405);
  const m = await fetch(B + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + ing }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) });
  assert.equal(m.status, 401, "Import-Token darf nicht auf /mcp");
  assert.equal((await push({}, ing)).status, 200);
  assert.equal((await api("/api/ingest/health", "POST", {}, cookie)).status, 401, "Browser-Sitzung allein genügt nicht");
});

test("Import: Zeitzonen und Sommerzeit, Quelle, Idempotenz", async () => {
  const body = {
    weights: [{ at: "2026-03-29T01:30:00+01:00", kg: 84.0 }, { at: "2026-07-01T23:30:00Z", kg: 83.5 }],
    workouts: [{ start: "2026-03-29T03:30:00+02:00", name: "Laufen", minutes: 42, kcal: 410, id: "w-1" }, { start: "2026-03-29T08:00:00+02:00", name: "Pause", kcal: 0 }],
    water: [{ at: "2026-03-29T00:59:00Z", ml: 300 }, { at: "2026-03-29T01:00:00Z", ml: 200 }],
  };
  const r = await (await push(body)).json();
  assert.deepEqual(r.created, { weights: 2, workouts: 1, water: 2 }); assert.deepEqual(r.skipped, { weights: 0, workouts: 1, water: 0 });
  assert.deepEqual((await q("SELECT day,time,kg FROM weights ORDER BY day")).map((x) => [x.day, x.time, x.kg]), [["2026-03-29", "01:30", 84], ["2026-07-02", "01:30", 83.5]]); // Z -> Berlin Sommerzeit
  const act = (await q("SELECT day,time,name,minutes,kcal,source,via FROM activities"))[0];
  assert.deepEqual(act, { day: "2026-03-29", time: "03:30", name: "Laufen", minutes: 42, kcal: 410, source: "apple_health", via: "apple_health" });
  assert.deepEqual((await q("SELECT time FROM water ORDER BY time")).map((x) => x.time), ["01:59", "03:00"]); // Umstellung um 01:00 UTC: 00:59Z = 01:59 MEZ, 01:00Z = 03:00 MESZ
  const again = await (await push(body)).json();
  assert.deepEqual(again.created, { weights: 0, workouts: 0, water: 0 });
  assert.equal((await q("SELECT COUNT(*)::int n FROM weights"))[0].n, 2);
  const au = await q("SELECT actor_type,actor_name,source FROM audit_events WHERE source='apple_health'");
  assert.equal(au.length, 5); assert.deepEqual(au[0], { actor_type: "system", actor_name: "Apple Health", source: "apple_health" });
});

test("Gewichtsregel: gleicher Tag und höchstens 0,2 kg Unterschied wird übersprungen", async () => {
  await api("/api/entries/weight", "POST", { day: "2026-05-10", time: "07:00", kg: 82.0 });
  const r = await (await push({ weights: [{ at: "2026-05-10T09:00:00+02:00", kg: 82.15 }, { at: "2026-05-10T10:00:00+02:00", kg: 82.5 }, { at: "2026-05-10T11:00:00+02:00", kg: 82.6 }, { at: "2026-05-11T07:00:00+02:00", kg: 82.0 }] })).json();
  assert.deepEqual(r.created.weights, 2); assert.equal(r.skipped.weights, 2);   // 82.15 (zu nah an 82.0), 82.6 (zu nah an importierten 82.5)
  assert.deepEqual((await q("SELECT kg FROM weights WHERE day='2026-05-10' ORDER BY kg")).map((x) => x.kg), [82, 82.5]);
});

test("Trainings: Einstellung aus, nur Einzeltrainings, keine Tages-Aktivenergie", async () => {
  assert.equal((await (await api("/api/health")).json()).workouts, true);
  await api("/api/health/settings", "PUT", { workouts: false, water: false });
  const r = await (await push({ workouts: [{ start: "2026-06-01T10:00:00+02:00", name: "Rad", kcal: 300 }], water: [{ at: "2026-06-01T10:00:00+02:00", ml: 200 }] })).json();
  assert.deepEqual(r.created, { weights: 0, workouts: 0, water: 0 }); assert.deepEqual(r.skipped, { weights: 0, workouts: 1, water: 1 });
  await api("/api/health/settings", "PUT", { workouts: true, water: true });
  const bad = await push({ active_energy: [{ day: "2026-06-01", kcal: 500 }] }); assert.equal(bad.status, 400, "unbekannte Felder werden abgelehnt");
});

test("Rückgängig per Stapel; gelöschte oder zurückgenommene Einträge kommen nicht wieder", async () => {
  const body = { workouts: [{ start: "2026-08-01T10:00:00+02:00", name: "Yoga", kcal: 100 }, { start: "2026-08-02T10:00:00+02:00", name: "Schwimmen", kcal: 250 }] };
  const r = await (await push(body)).json(); assert.equal(r.created.workouts, 2);
  const undo = await api(`/api/audit/batch/${r.batch_id}/undo`, "POST", {}); assert.equal(undo.status, 200); assert.equal((await undo.json()).undone, 2);
  assert.equal((await q("SELECT COUNT(*)::int n FROM activities WHERE day>='2026-08-01'"))[0].n, 0);
  assert.deepEqual((await (await push(body)).json()).created, { weights: 0, workouts: 0, water: 0 }, "zurückgenommen bleibt zurückgenommen");
  const r2 = await (await push({ workouts: [{ start: "2026-09-01T10:00:00+02:00", name: "Tennis", kcal: 200 }] })).json(); assert.equal(r2.created.workouts, 1);
  const id = (await q("SELECT id FROM activities WHERE name='Tennis'"))[0].id;
  assert.equal((await api(`/api/entries/activity/${id}`, "DELETE")).status, 200);
  assert.equal((await (await push({ workouts: [{ start: "2026-09-01T10:00:00+02:00", name: "Tennis", kcal: 200 }] })).json()).created.workouts, 0, "gelöscht bleibt gelöscht");
});

test("Status und Zusammenspiel: Gesamtzahl, letzter Import, Token-Liste", async () => {
  const s = await (await api("/api/health")).json();
  assert.ok(s.imported_total >= 6); assert.ok(s.last_import); assert.equal(s.tokens.length, 1); assert.equal(s.tokens[0].name, "Health");
  const toks = await (await api("/api/tokens")).json(); assert.deepEqual(toks.tokens.map((t: any) => t.scope).sort(), ["ingest", "mcp"]);
  const day = await (await api("/api/day?date=2026-03-29")).json(); assert.equal(day.burned_kcal, 410);
});

test("Ungültige und zu große Eingaben", async () => {
  for (const b of [{ weights: [{ at: "gestern", kg: 80 }] }, { weights: [{ at: "2026-01-01T07:00:00+01:00", kg: 5 }] }, { workouts: [{ start: "2026-01-01T07:00:00+01:00", name: "", kcal: 1 }] }, { water: [{ at: "2026-01-01T07:00:00", ml: 100 }] }, { weights: "x" }])
    assert.equal((await push(b)).status, 400, JSON.stringify(b));
  assert.equal((await push("{kaputt")).status, 400);
  const many = Array.from({ length: 201 }, (_, i) => ({ at: "2026-01-01T07:00:00+01:00", ml: 10 + i }));
  assert.equal((await push({ water: many })).status, 400);
  // Der Server bricht große Bodies ab; je nach Timing sieht der Client 413 oder einen Verbindungsabbruch, angelegt wird in beiden Fällen nichts.
  const big = await push("x".repeat(1_100_000)).then((r) => r.status, () => 413); assert.equal(big, 413);
  assert.equal((await push({}, ing, { "content-type": "text/plain" })).status, 415);
  const future = await (await push({ water: [{ at: "2099-01-01T07:00:00+01:00", ml: 100 }] })).json(); assert.equal(future.created.water, 0);
});

test("Performance: 200 Einträge in einem Aufruf", async () => {
  const water = Array.from({ length: 200 }, (_, i) => ({ at: new Date(Date.UTC(2026, 9, 1, 0, i)).toISOString(), ml: 100 + i }));
  const t = Date.now(); const r = await (await push({ water })).json();
  assert.equal(r.created.water, 200); assert.ok(Date.now() - t < 15000, "zu langsam " + (Date.now() - t));
  assert.equal((await (await push({ water })).json()).created.water, 0);
});
