// Tagesupdate: Text gegen Handrechnung, Ampelgrenzen, Versandregeln (einmal pro Tag, Fenster, Wiederholung, Blockade). Stub statt api.telegram.org.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

const PORT = 3287, STUB = 3387, B = `http://localhost:${PORT}`, TOKEN = "123456:DIGESTTOKEN_geheim_abcdefghij";
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT), TELEGRAM_BOT_TOKEN: TOKEN, TELEGRAM_API_BASE: `http://localhost:${STUB}`, TELEGRAM_TICK_MS: "200" };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
const { lightKcal, lightProtein, lightFill } = await import("../src/digest.ts");
let server: ChildProcess, stub: http.Server, log = "", cookie = "", fail500 = 0;
const sent: { chat_id: number; text: string }[] = [];

const tzParts = (d: Date) => Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(d).map((x) => [x.type, x.value]));
const dayOf = (off = 0) => { const p = tzParts(new Date(Date.now() + off * 864e5)); return `${p.year}-${p.month}-${p.day}`; };
const berlin = (plus = 0) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour12: false, hour: "2-digit", minute: "2-digit" }).formatToParts(new Date(Date.now() + plus * 60_000)).map((x) => [x.type, x.value])); return `${p.hour === "24" ? "00" : p.hour}:${p.minute}`; };
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
const wait = async (f: () => boolean, ms = 4000) => { for (let t = 0; t < ms && !f(); t += 50) await new Promise((r) => setTimeout(r, 50)); return f(); };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const cfg = (o: object = {}) => ({ period: "yesterday", detail: "numbers", blocks: { kcal: true, macros: true, water_training: true, weight_week: true }, notify_empty: false, ...o });
const preview = async (c?: object) => (await (await j("/api/telegram/digest/preview", "POST", c ?? {})).json());
const row = async () => (await pool.query("SELECT telegram_chat_id::text chat, digest_at, digest_last FROM users WHERE id=1")).rows[0];
const digests = () => sent.filter((m) => m.text.startsWith("Tagesupdate"));
const Y = dayOf(-1), WD = new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(Y + "T12:00:00Z"));

before(async () => {
  stub = http.createServer(async (req, res) => {
    let b = ""; for await (const c of req) b += c;
    const method = req.url!.split("/").pop()!, body = b ? JSON.parse(b) : {};
    res.setHeader("content-type", "application/json");
    if (method === "getMe") return res.end('{"ok":true,"result":{"username":"nutritrack_test_bot"}}');
    if (method === "getUpdates") { await sleep(300); return res.end('{"ok":true,"result":[]}'); }
    if (method === "sendMessage") {
      if (body.chat_id === 666) { res.statusCode = 403; return res.end('{"ok":false,"error_code":403,"description":"Forbidden: bot was blocked by the user"}'); }
      if (fail500 > 0) { fail500--; res.statusCode = 500; return res.end('{"ok":false,"description":"Internal"}'); }
      sent.push({ chat_id: body.chat_id, text: body.text }); return res.end('{"ok":true,"result":{}}');
    }
    res.end('{"ok":true,"result":true}');
  }).listen(STUB);
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users,telegram_links RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await sleep(100);
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "d@x.de", password: "ein-langes-passwort-1", invite: code, tz: "Europe/Berlin" })).headers.get("set-cookie")!.split(";")[0];
  // Profil m, 180 cm, Alter 36 -> Grundumsatz 1750, Faktor 1.2 -> 2100 kcal, bei 80 kg Protein-Ziel 144 g
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: Number(Y.slice(0, 4)) - 36, activity_factor: 1.2 });
  const add = async (k: string, b: object) => assert.equal((await j("/api/entries/" + k, "POST", b)).status, 201);
  await add("weight", { day: Y, time: "07:00", kg: 80 });
  await add("meal", { day: Y, time: "08:00", name: "Geheimes Gericht A", kcal: 1200, protein: 70, carbs: 100, fat: 30, fiber: 10 });
  await add("meal", { day: Y, time: "19:00", name: "Geheimes Gericht B", kcal: 800, protein: 40, carbs: 80, fat: 20, fiber: 8 });
  await add("activity", { day: Y, time: "18:00", name: "Lauf", minutes: 30, kcal: 300 });
  await add("water", { day: Y, time: "12:00", ml: 2000 });
});
after(() => { server?.kill(); stub?.close(); });

test("Ampelgrenzen: Kalorien +10 %, Protein 90/70 %, Wasser und Ballaststoffe 100/70 %", () => {
  assert.deepEqual([2400, 2640, 2641].map((v) => lightKcal(v, 2400)), ["green", "yellow", "red"]);
  assert.deepEqual([90, 89, 70, 69].map((v) => lightProtein(v, 100)), ["green", "yellow", "yellow", "red"]);
  assert.deepEqual([100, 99, 70, 69].map((v) => lightFill(v, 100)), ["green", "yellow", "yellow", "red"]);
});

test("Vorschau mit Zahlen entspricht der Handrechnung", async () => {
  const r = await preview(cfg());
  assert.equal(r.skip, false); assert.equal(r.day, Y);
  assert.equal(r.text, [
    `Tagesupdate für ${WD}`,
    "🟢 Kalorien: 2.000 von 2.400 kcal, Defizit 400",
    "🟡 Protein 110 von 144 g · Kohlenhydrate 180 g · Fett 50 g",
    "🟡 Wasser 2,0 von 2,5 l · 🔴 Ballaststoffe 18 von 30 g",
    "Training: 1 Einheit, 300 kcal",
    "Gewichtstrend: 80,0 kg",
  ].join("\n"));
  assert.ok(!/Geheimes|Lauf/.test(r.text), "keine Namen im Text");
});

test("Nur Ampel: keine Gesundheitszahlen; Bausteine einzeln abschaltbar", async () => {
  const r = await preview(cfg({ detail: "light" }));
  assert.equal(r.text, `Tagesupdate für ${WD}\n🟢 Kalorien · 🟡 Protein · 🟡 Wasser · 🔴 Ballaststoffe`);
  assert.ok(!/\d/.test(r.text.split("\n").slice(1).join("\n")));
  const off = await preview(cfg({ blocks: { kcal: false, macros: false, water_training: true, weight_week: false } }));
  assert.equal(off.text, [`Tagesupdate für ${WD}`, "🟡 Wasser 2,0 von 2,5 l · 🔴 Ballaststoffe 18 von 30 g", "Training: 1 Einheit, 300 kcal"].join("\n"));
  const none = await preview(cfg({ blocks: { kcal: false, macros: false, water_training: false, weight_week: false } }));
  assert.equal(none.text, `Tagesupdate für ${WD}`);
});

test("Heute: Kopfzeile mit Stand; ohne Einträge keine Nachricht, auf Wunsch Kurzmeldung; nie null oder NaN", async () => {
  const t = await preview(cfg({ period: "today" }));
  assert.equal(t.skip, true); assert.match(t.text, /^Tagesupdate, Stand heute \d\d:\d\d\nKeine Einträge\.$/);
  const t2 = await preview(cfg({ period: "today", notify_empty: true })); assert.equal(t2.skip, false);
  for (const c of [cfg(), cfg({ detail: "light" }), cfg({ period: "today" })]) assert.ok(!/null|NaN|undefined/.test((await preview(c)).text));
});

test("Zielgewicht gesetzt: Wochenzeile und Prognose erscheinen, ohne Ziel nicht", async () => {
  const todayDay = dayOf(0), ymd = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  await j("/api/profile", "PUT", { goal_kg: 75, goal_date: ymd(todayDay, 100) });
  const r = await preview(cfg()); const lines = r.text.split("\n");
  const monday = new Date(todayDay + "T12:00:00Z").getUTCDay() === 1;                                   // montags liegt "gestern" noch in der Vorwoche
  const wl = lines.find((l: string) => l.includes("Wochenziel"));
  if (!monday) assert.match(wl ?? "", /^[🟢🟡🔴] Wochenziel: (erreicht|noch [\d.]+ kcal Defizit bis Sonntag)$/u, r.text);
  const l = await preview(cfg({ detail: "light" })); assert.ok(!/\d/.test(l.text.split("\n").slice(1).join("\n")), l.text);
  await j("/api/profile", "PUT", { goal_kg: null, goal_date: null });
  assert.ok(!(await preview(cfg())).text.includes("Wochenziel"));
});

test("Einstellungen: Validierung, Speichern, Vorschau sendet nichts", async () => {
  assert.equal((await fetch(B + "/api/telegram/digest", { method: "PUT", headers: { "content-type": "application/json" }, body: "{}" })).status, 401);
  for (const bad of [{ at: "25:00", config: cfg() }, { at: "07:30", config: { ...cfg(), extra: 1 } }, { at: "07:30", config: cfg({ detail: "alles" }) }, { at: "07:30" }]) assert.equal((await j("/api/telegram/digest", "PUT", bad)).status, 400);
  const before = sent.length;
  const ok = await j("/api/telegram/digest", "PUT", { at: berlin(240), config: cfg({ detail: "light" }) });
  assert.equal(ok.status, 200); const s = await ok.json();
  assert.equal(s.digest.detail, "light"); assert.equal(s.digest.period, "yesterday"); assert.ok(!JSON.stringify(s).includes("chat"));
  await preview(cfg()); assert.equal(sent.length, before);
});

test("Versand: nicht vor der Uhrzeit, genau einmal pro Tag, nicht nach dem Fenster; Erinnerung unabhängig", async () => {
  await pool.query("UPDATE users SET telegram_chat_id=777, digest_last=NULL, remind_at=NULL");
  await sleep(700); assert.equal(digests().length, 0, "zu früh");                                       // digest_at liegt 4 h in der Zukunft
  await j("/api/telegram/digest", "PUT", { at: berlin(-240), config: cfg() }); await sleep(700);
  assert.equal(digests().length, 0, "Fenster (3 h) vorbei");
  await j("/api/telegram/digest", "PUT", { at: berlin(-1), config: cfg({ detail: "light" }) });
  await pool.query("UPDATE users SET remind_at=$1, remind_last=NULL", [berlin(-1)]);
  assert.ok(await wait(() => digests().length === 1)); await sleep(900);
  assert.equal(digests().length, 1, "genau einmal"); assert.equal(digests()[0].chat_id, 777);
  assert.equal(digests()[0].text, `Tagesupdate für ${WD}\n🟢 Kalorien · 🟡 Protein · 🟡 Wasser · 🔴 Ballaststoffe`);
  assert.equal((await row()).digest_last, dayOf(0));
  assert.ok(sent.some((m) => m.text.startsWith("Erinnerung")), "Erinnerung kommt zusätzlich und unabhängig");
});

test("Telegram-Fehler 500: später erneut, am Ende genau eine Nachricht", async () => {
  sent.length = 0; fail500 = 2;
  await j("/api/telegram/digest", "PUT", { at: berlin(-1), config: cfg() });
  assert.ok(await wait(() => digests().length === 1, 6000)); await sleep(700);
  assert.equal(digests().length, 1); assert.equal(fail500, 0);
  assert.ok(!log.includes(TOKEN), "Token nicht im Log");
});

test("Bot blockiert (403): Verknüpfung gelöst, nichts davon im Browser; Testsenden mit Ratenlimit", async () => {
  await pool.query("UPDATE users SET telegram_chat_id=666, digest_last=NULL");
  let gone = false; for (let i = 0; i < 80 && !gone; i++) { gone = (await row()).chat === null; if (!gone) await sleep(50); }
  assert.ok(gone, "Verknüpfung gelöst");
  const s = await (await j("/api/telegram")).json(); assert.equal(s.linked, false);
  assert.equal((await j("/api/telegram/digest/test", "POST", {})).status, 409);
  await pool.query("UPDATE users SET telegram_chat_id=888"); sent.length = 0; await pool.query("DELETE FROM rate_limits");
  const codes: number[] = []; for (let i = 0; i < 6; i++) codes.push((await j("/api/telegram/digest/test", "POST", {})).status);
  assert.deepEqual(codes, [200, 200, 200, 200, 200, 429]);
  assert.equal(digests().length, 5); assert.ok(!log.includes(TOKEN));
});
