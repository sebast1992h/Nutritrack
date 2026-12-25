// Gesamtexport: ZIP wird mit eigenem Parser gelesen (End-of-Central-Directory, Inflate, CRC), Inhalt gegen Fixtures geprüft.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { inflateRawSync, crc32 } from "node:zlib";

const PORT = 3288, B = `http://localhost:${PORT}`;
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test", PORT: String(PORT) };
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, log = "", cookie = "";
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  const r = await j("/api/register", "POST", { email: "e@x.de", password: "ein-langes-passwort-1", invite: code });
  cookie = r.headers.get("set-cookie")!.split(";")[0];
  await j("/api/entries/meal", "POST", { day: "2025-03-03", time: "08:00", name: "=HYPERLINK(\"http://evil\")", kcal: 600, protein: 30, carbs: 80, fat: 10 });
  await j("/api/entries/meal", "POST", { day: "2025-03-03", time: "12:00", name: "Müsli; mit \"Zimt\"", kcal: 400, protein: 10, carbs: 60, fat: 5 });
  await j("/api/entries/weight", "POST", { day: "2025-03-03", time: "07:00", kg: 80.5 });
  await j("/api/tokens", "POST", { name: "geheim", days: 30 });
});
after(() => server?.kill());

function unzip(buf: Buffer) {
  const e = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06])); assert.ok(e >= 0);
  const n = buf.readUInt16LE(e + 10); let p = buf.readUInt32LE(e + 16); const out: Record<string, Buffer> = {};
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(p), 0x02014b50);
    const crc = buf.readUInt32LE(p + 16), cs = buf.readUInt32LE(p + 20), us = buf.readUInt32LE(p + 24), nl = buf.readUInt16LE(p + 28), off = buf.readUInt32LE(p + 42);
    const name = buf.subarray(p + 46, p + 46 + nl).toString("utf8");
    const dl = buf.readUInt16LE(off + 26), data = inflateRawSync(buf.subarray(off + 30 + dl, off + 30 + dl + cs));
    assert.equal(data.length, us); assert.equal(crc32(data), crc); out[name] = data; p += 46 + nl;
  }
  return out;
}

test("Export: Anmeldung nötig, ZIP-Header, alle Dateien vorhanden und konsistent", async () => {
  assert.equal((await j("/api/export/all.zip", "GET", undefined, "")).status, 401);
  const r = await j("/api/export/all.zip");
  assert.equal(r.status, 200); assert.equal(r.headers.get("content-type"), "application/zip");
  assert.match(r.headers.get("content-disposition")!, /^attachment; filename="nutritrack-export-\d{4}-\d\d-\d\d\.zip"$/);
  assert.equal(r.headers.get("cache-control"), "no-store");
  const f = unzip(Buffer.from(await r.arrayBuffer()));
  assert.deepEqual(Object.keys(f).sort(), ["README.txt", "activities.csv", "audit.csv", "export.json", "favorites.csv", "meals.csv", "measurements.csv", "products.csv", "recipes.csv", "water.csv", "weights.csv"]);
  const json = JSON.parse(f["export.json"].toString());
  assert.equal(json.format, "nutritrack-export"); assert.equal(json.user.email, "e@x.de");
  assert.equal(json.meals.length, 2); assert.equal(json.weights[0].kg, 80.5); assert.equal(json.api_tokens[0].name, "geheim");
  const meals = f["meals.csv"].toString("utf8");
  assert.ok(meals.startsWith("\ufeff")); assert.equal(meals.trim().split(/\r?\n/).length, 3);
  assert.match(meals, /"'=HYPERLINK/);            // CSV-Injection entschärft
  assert.match(meals, /"Müsli; mit ""Zimt"""/);   // Quoting
});

test("Export: keine Geheimnisse (Passwort-Hash, Token-Werte, Sitzungen, Telegram) und Ratenlimit", async () => {
  const f = unzip(Buffer.from(await (await j("/api/export/all.zip")).arrayBuffer()));
  const all = Object.values(f).map((b) => b.toString()).join("\n");
  const hash = (await pool.query("SELECT pw FROM users")).rows[0]?.pw as string | undefined;
  if (hash) assert.ok(!all.includes(hash));
  for (const t of (await pool.query("SELECT token_hash FROM api_tokens")).rows) assert.ok(!all.includes(t.token_hash));
  assert.ok(!all.includes(cookie.split("=")[1])); assert.ok(!/telegram|chat_id|\bpw\b|token_hash/i.test(JSON.stringify(Object.keys(JSON.parse(f["export.json"].toString()).user))));
  let last = 0; for (let i = 0; i < 3; i++) last = (await j("/api/export/all.zip")).status;
  assert.equal(last, 200); assert.equal((await j("/api/export/all.zip")).status, 429);
});
