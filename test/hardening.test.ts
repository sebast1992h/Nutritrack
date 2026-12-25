// Härtung: Login-Grenzen halten auch bei parallelen Anfragen, Sperren treffen nur den Angreifer, Hash-Warteschlange ist begrenzt, Token-Widerruf.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3287, B = `http://localhost:${PORT}`;
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test", PORT: String(PORT), TRUST_PROXY: "1" };
const { pool, initializeDatabase } = await import("../src/db.ts");
const auth = await import("../src/auth.ts");
let server: ChildProcess, log = "", cookie = "", token = "";
const PW = "ein-langes-passwort-1";

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)?.[1];
  const r = await j("/api/register", "POST", { email: "h@x.de", password: PW, invite: code });
  assert.equal(r.status, 201, log);
  cookie = r.headers.get("set-cookie")!.split(";")[0];
  token = (await (await j("/api/tokens", "POST", { name: "t", days: 30 }, cookie)).json()).token;
});
after(() => server?.kill());

const j = (path: string, method = "GET", body?: unknown, cookie?: string, ip?: string) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(cookie ? { cookie } : {}), ...(ip ? { "x-forwarded-for": ip } : {}) }, body: body ? JSON.stringify(body) : undefined });
const mcpStatus = async () => (await fetch(B + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }) })).status;

test("Parallele Fehlversuche überschreiten die Grenze nicht, ein anderer Absender kann sich weiter anmelden", { timeout: 120000 }, async () => {
  const codes = await Promise.all(Array.from({ length: 25 }, (_, i) => j("/api/login", "POST", { email: "h@x.de", password: "falsch-" + i }, undefined, "10.9.9.9").then((r) => r.status)));
  assert.ok(codes.filter((c) => c === 401).length <= 10, JSON.stringify(codes));
  assert.ok(codes.filter((c) => c === 429).length >= 15, JSON.stringify(codes));
  assert.equal((await j("/api/login", "POST", { email: "h@x.de", password: PW }, undefined, "10.9.9.9")).status, 429);   // Angreifer bleibt gesperrt
  assert.equal((await j("/api/login", "POST", { email: "h@x.de", password: PW }, undefined, "10.8.8.8")).status, 200);   // du nicht
});

test("Hash-Warteschlange ist begrenzt: Überlast liefert Busy statt Stau", { timeout: 120000 }, async () => {
  const r = await Promise.allSettled(Array.from({ length: 20 }, () => auth.hashPw("x")));
  assert.ok(r.some((x) => x.status === "rejected" && x.reason instanceof auth.Busy), "keine Ablehnung");
  assert.ok(r.filter((x) => x.status === "fulfilled").length >= 8);
  assert.equal(await auth.hashPw("danach geht es wieder").then(() => true), true);
});

test("Passwortwechsel: Tokens bleiben nur ohne revoke_tokens gültig", { timeout: 60000 }, async () => {
  assert.equal(await mcpStatus(), 200);
  assert.equal((await j("/api/password", "POST", { current: PW, next: "zweites-langes-passwort-2" }, cookie, "10.7.7.7")).status, 200);
  assert.equal(await mcpStatus(), 200);
  const c2 = (await j("/api/login", "POST", { email: "h@x.de", password: "zweites-langes-passwort-2" }, undefined, "10.7.7.7")).headers.get("set-cookie")!.split(";")[0];
  const r = await j("/api/password", "POST", { current: "zweites-langes-passwort-2", next: "drittes-langes-passwort-3", revoke_tokens: true }, c2, "10.7.7.7");
  assert.equal((await r.json()).tokens_revoked, true);
  assert.equal(await mcpStatus(), 401);
});

test("Client-IP: X-Forwarded-For zählt nur von privaten Peers und nur mit TRUST_PROXY", async () => {
  const { clientIp } = await import("../src/ip.ts");
  assert.equal(clientIp("172.18.0.3", "1.2.3.4, 5.6.7.8", true).ip, "5.6.7.8");           // Caddy im Docker-Netz: letzter Eintrag
  assert.equal(clientIp("203.0.113.9", "6.6.6.6", true).ip, "203.0.113.9");                // direkt aus dem Internet: Header ignoriert
  assert.ok(clientIp("203.0.113.9", "6.6.6.6", true).warn);
  assert.equal(clientIp("::ffff:10.0.0.5", "7.7.7.7", true).ip, "7.7.7.7");
  assert.equal(clientIp("172.18.0.3", "1.2.3.4", false).ip, "172.18.0.3");                 // ohne TRUST_PROXY nie
  assert.ok(clientIp("172.18.0.3", "1.2.3.4", false).warn);                                // ... aber mit Hinweis auf die Fehlkonfiguration
  assert.ok(clientIp("172.18.0.3", undefined, true).warn);                                 // Port vermutlich direkt offen
  assert.equal(clientIp("172.32.0.1", "1.1.1.1", true).ip, "172.32.0.1");                  // 172.32 ist nicht privat
});
