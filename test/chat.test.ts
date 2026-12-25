// Chat-Test: echter Server + Stub statt Anthropic (ANTHROPIC_BASE_URL). Prüft Einwilligung, Tool-Schleife, Audit und Limits.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

const PORT = 3298, STUB = 3397, B = `http://localhost:${PORT}`;
const env = {
  ...process.env,
  DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test",
  PORT: String(PORT), ANTHROPIC_API_KEY: "test-key", ANTHROPIC_BASE_URL: `http://localhost:${STUB}`, CHAT_DAILY_LIMIT: "5",
};
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, stub: http.Server, log = "";
const seen: any[] = [];
let mode: "tool" | "error" | "slow" = "tool";

before(async () => {
  stub = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const body = JSON.parse(b); seen.push({ headers: req.headers, body });
    res.setHeader("content-type", "application/json");
    if (mode === "slow") await new Promise((r) => setTimeout(r, 400));
    if (mode === "error") { res.statusCode = 401; return res.end('{"error":"invalid x-api-key sk-secret"}'); }
    const last = body.messages.at(-1);
    if (typeof last.content === "string") // 1. Aufruf: Modell will Wasser loggen
      return res.end(JSON.stringify({ stop_reason: "tool_use", content: [{ type: "tool_use", id: "tu_1", name: "log_water", input: { ml: 300 } }] }));
    res.end(JSON.stringify({ stop_reason: "end_turn", content: [{ type: "text", text: "300 ml Wasser eingetragen." }] }));
  }).listen(STUB);
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
});
after(() => { server?.kill(); stub?.close(); });

const j = (path: string, method = "GET", body?: unknown, cookie?: string) =>
  fetch(B + path, { method, headers: { ...(method === "GET" ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
let cookie = "";
const ask = (text: string) => j("/api/chat", "POST", { messages: [{ role: "user", content: text }] }, cookie);

test("Chat: ohne Login 401, ohne Einwilligung 403", async () => {
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  const r = await j("/api/register", "POST", { email: "c@x.de", password: "ein-langes-passwort-1", invite: code });
  cookie = r.headers.get("set-cookie")!.split(";")[0];
  assert.equal((await j("/api/chat", "POST", { messages: [{ role: "user", content: "hi" }] })).status, 401);
  assert.equal((await ask("hi")).status, 403);
  assert.deepEqual((await (await j("/api/me", "GET", undefined, cookie)).json()).user.chat, { consent: false });
});

test("Chat: Tool-Schleife trägt Wasser ein und schreibt Audit mit Quelle chat", async () => {
  assert.equal((await j("/api/chat/consent", "POST", undefined, cookie)).status, 200);
  const r = await ask("Ich habe 300 ml Wasser getrunken");
  assert.equal(r.status, 200);
  const out = await r.json();
  assert.equal(out.reply, "300 ml Wasser eingetragen.");
  assert.equal(out.changed, true);
  assert.ok(out.batchId);
  const d = await (await j("/api/day", "GET", undefined, cookie)).json();
  assert.equal(d.water_ml, 300);
  const ev = (await pool.query("SELECT source,actor_type,batch_id FROM audit_events WHERE entity_type='water'")).rows[0];
  assert.deepEqual(ev, { source: "chat", actor_type: "claude", batch_id: out.batchId });
  assert.equal(seen[0].headers["x-api-key"], "test-key");
  assert.equal(seen[0].body.tools.length, 18);
  // Rückgängig per Batch
  assert.equal((await j(`/api/audit/batch/${out.batchId}/undo`, "POST", undefined, cookie)).status, 200);
  assert.equal((await (await j("/api/day", "GET", undefined, cookie)).json()).water_ml, 0);
});

const count = async (key: string) => (await pool.query("SELECT n FROM rate_limits WHERE key=$1", [key])).rows[0]?.n ?? 0;

test("Chat: Anthropic-Fehler lecken nicht zum Browser und kosten kein Kontingent", async () => {
  const before = await count("chat:day:1"), global = await count("chat:global");
  mode = "error";
  const r = await ask("hallo");
  assert.equal(r.status, 502);
  assert.ok(!(await r.text()).includes("sk-secret"));
  assert.equal(await count("chat:day:1"), before);   // zurückerstattet
  assert.equal(await count("chat:global"), global);
  mode = "tool";
});

test("Chat: Doppelanfragen werden per Datenbank-Sperre abgewiesen, ohne Kontingent zu verbrauchen", async () => {
  const before = await count("chat:day:1");
  mode = "slow";
  const [a, b] = await Promise.all([ask("Ich habe 300 ml Wasser getrunken"), ask("Ich habe 300 ml Wasser getrunken")]);
  mode = "tool";
  assert.deepEqual([a.status, b.status].sort(), [200, 429]);
  assert.equal(await count("chat:day:1"), before + 1);   // nur die bediente Anfrage zählt
  assert.equal(await count("chat:lock:1"), 0);           // Sperre wieder frei
  assert.equal((await ask("Ich habe 300 ml Wasser getrunken")).status, 200);
});

test("Chat: Tageslimit greift, Verlauf wird validiert", async () => {
  const codes: number[] = [];
  for (let i = 0; i < 4; i++) codes.push((await ask("noch eins")).status); // bisher 3 gezählt, Limit 5
  assert.deepEqual(codes, [200, 200, 429, 429]);
  assert.equal((await j("/api/chat", "POST", { messages: [{ role: "assistant", content: "x" }] }, cookie)).status, 400);
});
