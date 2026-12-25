// Telegram: Verknüpfung per Code, Erinnerung genau einmal, nur ohne Mahlzeit, Fehlerfälle, Token nie in Logs. Stub statt api.telegram.org.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

const PORT = 3290, STUB = 3389, B = `http://localhost:${PORT}`, TOKEN = "123456:TESTTOKEN_geheim_abcdefghij";
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT), TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_BASE: `http://localhost:${STUB}`, TELEGRAM_TICK_MS: "200" };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, stub: http.Server, log = "", cookie = "";
const sent: { chat_id: number; text: string }[] = [], queue: any[] = [], paths: string[] = [];
let uid = 1;
const say = (chat: number, text: string, type = "private") => queue.push({ update_id: uid++, message: { chat: { id: chat, type }, text } });

before(async () => {
  stub = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c; paths.push(req.url!);
    const method = req.url!.split("/").pop()!, body = b ? JSON.parse(b) : {};
    res.setHeader("content-type", "application/json");
    if (!req.url!.startsWith(`/bot${TOKEN}/`)) { res.statusCode = 401; return res.end('{"ok":false,"description":"Unauthorized"}'); }
    if (method === "getMe") return res.end('{"ok":true,"result":{"username":"nutritrack_test_bot"}}');
    if (method === "deleteWebhook") return res.end('{"ok":true,"result":true}');
    if (method === "getUpdates") { for (let i = 0; i < 6 && !queue.length; i++) await new Promise((r) => setTimeout(r, 50)); return res.end(JSON.stringify({ ok: true, result: queue.splice(0) })); }
    if (method === "sendMessage") {
      if (body.chat_id === 666) { res.statusCode = 403; return res.end('{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}'); }
      sent.push({ chat_id: body.chat_id, text: body.text }); return res.end('{"ok":true,"result":{}}');
    }
    res.statusCode = 404; res.end('{"ok":false}');
  }).listen(STUB);
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users,telegram_links RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "t@x.de", password: "ein-langes-passwort-1", invite: code, tz: "Europe/Berlin" })).headers.get("set-cookie")!.split(";")[0];
});
after(() => { server?.kill(); stub?.close(); });
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
const wait = async (f: () => boolean, ms = 4000) => { for (let t = 0; t < ms && !f(); t += 50) await new Promise((r) => setTimeout(r, 50)); return f(); };
const berlin = (plus = 0) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour12: false, hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(Date.now() + plus * 60_000)).map((x) => [x.type, x.value])); return `${p.hour === "24" ? "00" : p.hour}:${p.minute}`; };
const row = async () => (await pool.query("SELECT telegram_chat_id::text chat, remind_at, remind_last FROM users WHERE id=1")).rows[0];

test("Ohne Anmeldung nichts, Status ohne Geheimnisse", async () => {
  assert.equal((await fetch(B + "/api/telegram")).status, 401);
  assert.equal((await fetch(B + "/api/telegram/link", { method: "POST", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  const s = await (await j("/api/telegram")).json();
  assert.deepEqual([s.available, s.linked, s.remind_at, s.bot], [true, false, null, "nutritrack_test_bot"]);
});

test("Verknüpfung: falscher Code, richtiger Code, Wiederverwendung, Gruppenchat", async () => {
  const l = await (await j("/api/telegram/link", "POST", {})).json();
  assert.match(l.code, /^[A-Z2-9]{8}$/); assert.ok(l.url.includes("nutritrack_test_bot") && l.url.includes(l.code));
  assert.ok((await pool.query("SELECT 1 FROM telegram_links WHERE code_hash=$1", [l.code])).rowCount === 0, "Code wird nur als Hash gespeichert");
  say(111, "/start ABCDEFGH"); say(111, "hallo"); say(500, "/start " + l.code, "group");
  assert.ok(await wait(() => sent.some((m) => m.text.includes("ungültig"))));
  assert.equal((await row()).chat, null);
  say(111, "/start " + l.code.toLowerCase());                                                  // Eingabe in Kleinbuchstaben ist okay
  assert.ok(await wait(() => sent.some((m) => m.text.startsWith("Verknüpft"))));
  assert.equal((await row()).chat, "111");
  const n = sent.length; say(222, "/start " + l.code);
  assert.ok(await wait(() => sent.length > n)); assert.equal(sent.at(-1)!.chat_id, 222); assert.ok(sent.at(-1)!.text.includes("ungültig"));
  assert.equal((await pool.query("SELECT COUNT(*)::int n FROM users WHERE telegram_chat_id IS NOT NULL")).rows[0].n, 1);
  const s = await (await j("/api/telegram")).json(); assert.equal(s.linked, true); assert.ok(!JSON.stringify(s).includes("111"), "Chat-ID gehört nicht in die Antwort");
});

test("Erinnerung: nicht zu früh, genau einmal, nicht wenn schon gegessen", async () => {
  const base = sent.length;
  assert.equal((await j("/api/telegram/settings", "PUT", { remind_at: "25:99" })).status, 400);
  await j("/api/telegram/settings", "PUT", { remind_at: berlin(30) });                         // in 30 Minuten: noch nicht
  await new Promise((r) => setTimeout(r, 800)); assert.equal(sent.length, base);
  const now = berlin(-1); if (now > berlin(0)) return;                                          // kurz nach Mitternacht: Tageswechsel, Test auslassen
  await j("/api/telegram/settings", "PUT", { remind_at: now });
  assert.ok(await wait(() => sent.length === base + 1)); assert.ok(sent.at(-1)!.text.startsWith("Erinnerung")); assert.equal(sent.at(-1)!.chat_id, 111);
  assert.ok(!/kcal|kg/.test(sent.at(-1)!.text), "keine Gesundheitsdaten in der Nachricht");
  await new Promise((r) => setTimeout(r, 1000)); assert.equal(sent.length, base + 1, "nur einmal pro Tag");
  await pool.query("UPDATE users SET remind_last=NULL"); await j("/api/entries/meal", "POST", { name: "Frühstück", kcal: 300 });
  await new Promise((r) => setTimeout(r, 1000)); assert.equal(sent.length, base + 1, "mit Mahlzeit keine Erinnerung");
  assert.notEqual((await row()).remind_last, null, "Tag ist trotzdem erledigt");
  await pool.query("DELETE FROM meals"); await pool.query("UPDATE users SET remind_last=NULL, remind_at=$1", [berlin(-240)]);   // Zeitfenster (3 h) verpasst, z. B. nach Neustart
  await new Promise((r) => setTimeout(r, 800)); assert.equal(sent.length, base + 1);
});

test("Testnachricht und Lösen per Web und per /stop", async () => {
  const n = sent.length; assert.equal((await j("/api/telegram/test", "POST", {})).status, 200); assert.ok(await wait(() => sent.length > n));
  assert.ok(sent.at(-1)!.text.startsWith("Testnachricht"));
  assert.equal((await (await j("/api/telegram", "DELETE")).json()).linked, false);
  assert.equal((await j("/api/telegram/test", "POST", {})).status, 409);
  const l = await (await j("/api/telegram/link", "POST", {})).json(); say(111, "/start " + l.code);
  assert.ok(await wait(() => sent.filter((m) => m.text.startsWith("Verknüpft")).length === 2));
  say(111, "/stop"); assert.ok(await wait(() => sent.some((m) => m.text.startsWith("Erinnerungen und Tagesupdate beendet")))); assert.equal((await row()).chat, null);
});

test("Bot blockiert (403): Verknüpfung wird gelöst, Fehler gelangen nicht zum Browser", async () => {
  await pool.query("DELETE FROM meals");
  await pool.query("UPDATE users SET telegram_chat_id=666, remind_at=$1, remind_last=NULL", [berlin(-1)]);
  if (berlin(-1) > berlin(0)) return;
 
  let r; for (let i = 0; i < 40 && (r = await row()).chat !== null; i++) await new Promise((x) => setTimeout(x, 100));
  assert.equal((await row()).chat, null);
  await pool.query("UPDATE users SET telegram_chat_id=666");
  const t = await j("/api/telegram/test", "POST", {}); assert.equal(t.status, 409); const body = await t.text(); assert.ok(!body.includes("blocked") && !body.includes(TOKEN));
});

test("Token taucht nie in Logs oder Antworten auf; Anfragen an Telegram tragen ihn nur im Pfad", async () => {
  assert.ok(!log.includes(TOKEN), "Token im Server-Log");
  assert.ok(!log.includes("TESTTOKEN"), "Teil des Tokens im Server-Log");
  assert.ok(paths.every((p) => p.startsWith(`/bot${TOKEN}/`)));
});

test("Ohne TELEGRAM_BOT_TOKEN ist die Funktion aus und meldet das klar", async () => {
  const e2 = { ...env, PORT: "3289", TELEGRAM_BOT_TOKEN: "" }; let l2 = "";
  const s2 = spawn(process.execPath, ["src/index.ts"], { env: e2, stdio: ["ignore", "pipe", "pipe"] });
  s2.stdout!.on("data", (d) => (l2 += d)); s2.stderr!.on("data", (d) => (l2 += d));
  try {
    for (let i = 0; i < 50 && !l2.includes("läuft auf Port"); i++) await new Promise((r) => setTimeout(r, 100));
    const h = { cookie, "content-type": "application/json" };
    assert.equal((await (await fetch("http://localhost:3289/api/telegram", { headers: h })).json()).available, false);
    const r = await fetch("http://localhost:3289/api/telegram/link", { method: "POST", headers: h, body: "{}" });
    assert.equal(r.status, 503); assert.match((await r.json()).error, /TELEGRAM_BOT_TOKEN/);
  } finally { s2.kill(); }
});
