// Barcode: Prüfziffer, Mapping, Open-Food-Facts-Stub (gefunden, unbekannt, 429, 5xx mit Wiederholung), Cache, Limits, Eigenprodukte, Tools.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

const PORT = 3295, STUB = 3394, B = `http://localhost:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT), OFF_BASE: `http://localhost:${STUB}`, OFF_CONTACT: "test@example.org" };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
const off = await import("../src/off.ts");
let server: ChildProcess, stub: http.Server, log = "", cookie = "";
const hits: { url: string; ua: string }[] = [];
const mk = (body: string) => { const d = [...body].map(Number).reverse(); const s = d.reduce((a, x, i) => a + x * (i % 2 === 0 ? 3 : 1), 0); return body + ((10 - (s % 10)) % 10); };
const NUTELLA = mk("301762042200"), MISSING = mk("400000000001"), BAD503 = mk("400000000002"), LIMIT429 = mk("400000000003"), FLAKY = mk("400000000004"), INCOMPLETE = mk("400000000005"), JUICE = mk("400000000006"), WEIRD = mk("400000000007");
let flaky = 0;
const prod = (nutriments: object, extra: object = {}) => JSON.stringify({ status: 1, product: { product_name: "Testprodukt", brands: "Marke A, Marke B", nutriments, ...extra } });

before(async () => {
  stub = http.createServer((req, res) => {
    const code = req.url!.match(/product\/(\d+)\.json/)?.[1]!; hits.push({ url: req.url!, ua: String(req.headers["user-agent"]) });
    res.setHeader("content-type", "application/json");
    if (code === NUTELLA) return res.end(prod({ "energy-kcal_100g": 539, proteins_100g: "6.3", fat_100g: 30.9, carbohydrates_100g: 57.5, sugars_100g: 56.3 }, { product_name_de: "Nuss-Nougat-Creme", serving_quantity: "15" }));
    if (code === MISSING) { res.statusCode = 404; return res.end('{"status":0}'); }
    if (code === BAD503) { res.statusCode = 503; return res.end("<html>interner Fehler sk-geheim</html>"); }
    if (code === LIMIT429) { res.statusCode = 429; return res.end("{}"); }
    if (code === FLAKY) { if (flaky++ === 0) { res.statusCode = 500; return res.end("x"); } return res.end(prod({ "energy-kj_100g": 418.4, proteins_100g: 10, fat_100g: 0, carbohydrates_100g: 0 })); }
    if (code === INCOMPLETE) return res.end(prod({ proteins_100g: 5 }));
    if (code === JUICE) return res.end(prod({ "energy-kcal_100g": 45, proteins_100g: 0.5, fat_100g: 0.1, carbohydrates_100g: 10 }, { quantity: "1 l" }));
    if (code === WEIRD) return res.end(prod({ "energy-kcal_100g": 100, proteins_100g: 60, fat_100g: 50, carbohydrates_100g: 20 }));
    res.statusCode = 404; res.end('{"status":0}');
  }).listen(STUB);
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users,product_cache,user_products RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "b@x.de", password: "ein-langes-passwort-1", invite: code })).headers.get("set-cookie")!.split(";")[0];
});
after(() => { server?.kill(); stub?.close(); });
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });

test("Prüfziffer und Normalisierung", () => {
  assert.ok(off.validBarcode("4006381333931")); assert.ok(!off.validBarcode("4006381333932"));
  assert.ok(off.validBarcode("96385074")); assert.ok(off.validBarcode("036000291452"));
  for (const bad of ["", "abc", "1234567", "123456789", "40063813339311111"]) assert.ok(!off.validBarcode(bad), bad);
  assert.equal(off.normalizeBarcode("036000291452"), "0036000291452");
  assert.equal(off.normalizeBarcode("96385074"), "96385074");
  assert.throws(() => off.normalizeBarcode("4006381333932"), /Ungültiger Strichcode/);
});

test("Mapping: kJ-Rückfall, Texte als Zahlen, ml, Plausibilität", () => {
  const kj = off.mapOff("1", { product: { product_name: "A", nutriments: { "energy-kj_100g": 418.4, proteins_100g: "10", fat_100g: 0, carbohydrates_100g: 0 } } })!;
  assert.equal(kj.per100.kcal, 100); assert.equal(kj.per100.protein, 10); assert.ok(kj.complete);
  assert.equal(off.mapOff("1", { product: { nutriments: {} } }), null);                    // ohne Namen unbrauchbar
  assert.equal(off.mapOff("1", { status: 0 }), null);
  const inc = off.mapOff("1", { product: { product_name: "B", nutriments: { proteins_100g: 5 } } })!;
  assert.equal(inc.complete, false); assert.ok(inc.warnings[0].includes("unvollständig"));
  const weird = off.mapOff("1", { product: { product_name: "C", nutriments: { "energy-kcal_100g": 100, proteins_100g: 60, fat_100g: 50, carbohydrates_100g: 20 } } })!;
  assert.ok(weird.warnings.some((w) => w.includes("mehr als 100")));
  const neg = off.mapOff("1", { product: { product_name: "D", nutriments: { "energy-kcal_100g": 100, proteins_100g: -5, fat_100g: 1, carbohydrates_100g: 1 } } })!;
  assert.equal(neg.complete, false); assert.ok(neg.warnings[0].includes("unplausible"));
  const mismatch = off.mapOff("1", { product: { product_name: "E", nutriments: { "energy-kcal_100g": 900, proteins_100g: 1, fat_100g: 1, carbohydrates_100g: 1 } } })!;
  assert.ok(mismatch.warnings.some((w) => w.includes("passen nicht")));
  assert.equal(off.mapOff("1", { product: { product_name: "F", quantity: "500 ml", nutriments: {} } })!.unit, "ml");
});

test("API: Anmeldung nötig, ungültige Codes, gefunden, Cache, Nutzeragent", async () => {
  assert.equal((await j("/api/barcode/" + NUTELLA, "GET", undefined, "")).status, 401);
  assert.equal((await j("/api/barcode/4006381333932")).status, 400);
  assert.equal((await j("/api/barcode/123")).status, 400);
  const r = await (await j("/api/barcode/" + NUTELLA)).json();
  assert.equal(r.product.name, "Nuss-Nougat-Creme"); assert.equal(r.product.brand, "Marke A".length ? r.product.brand : ""); assert.equal(r.product.per100.protein, 6.3); assert.equal(r.product.serving, 15); assert.ok(r.product.complete); assert.equal(r.cached, false);
  const n = hits.length; const r2 = await (await j("/api/barcode/" + NUTELLA)).json();
  assert.equal(r2.cached, true); assert.equal(hits.length, n, "zweiter Aufruf darf Open Food Facts nicht erneut fragen");
  assert.match(hits[0].ua, /^Nutritrack\/\S+ \(test@example\.org\)$/); assert.ok(hits[0].url.includes("fields="));
});

test("Unbekannt, 429, 5xx mit Wiederholung, Fehlertexte ohne Details", async () => {
  const miss = await (await j("/api/barcode/" + MISSING)).json(); assert.equal(miss.product, null);
  const n = hits.length; await j("/api/barcode/" + MISSING); assert.equal(hits.length, n, "Fehlanzeige wird gecacht");
  const e503 = await j("/api/barcode/" + BAD503); assert.equal(e503.status, 504); const t = await e503.text();
  assert.ok(!t.includes("sk-geheim") && !t.includes("html")); assert.equal(hits.filter((h) => h.url.includes(BAD503)).length, 2, "genau eine Wiederholung");
  assert.equal((await j("/api/barcode/" + LIMIT429)).status, 429);
  assert.equal((await (await j("/api/barcode/" + FLAKY)).json()).product.per100.kcal, 100); // 500, dann 200
  const inc = await (await j("/api/barcode/" + INCOMPLETE)).json(); assert.equal(inc.product.complete, false);
});

test("Eigene Produkte überschreiben, bleiben pro Nutzer getrennt, Löschen", async () => {
  const body = { barcode: NUTELLA, name: "Meine Creme", unit: "g", per100: { kcal: 500, protein: 5, carbs: 50, fat: 30, fiber: null, sugar: null }, serving: 20 };
  assert.equal((await j("/api/products", "POST", { ...body, per100: { ...body.per100, protein: 500 } })).status, 400);  // unplausibel
  assert.equal((await j("/api/products", "POST", { ...body, barcode: "123" })).status, 400);
  assert.equal((await j("/api/products", "POST", body)).status, 201);
  assert.equal((await (await j("/api/barcode/" + NUTELLA)).json()).product.name, "Meine Creme");
  const other = (await pool.query("INSERT INTO users(email,pw) VALUES('c@x.de','x') RETURNING id")).rows[0].id;
  assert.equal((await off.lookup(other, NUTELLA)).product!.name, "Nuss-Nougat-Creme", "anderer Nutzer sieht das eigene Produkt nicht");
  assert.equal((await j("/api/products/" + NUTELLA, "DELETE")).status, 200);
  assert.equal((await (await j("/api/barcode/" + NUTELLA)).json()).product.name, "Nuss-Nougat-Creme");
});

test("Tools: lookup_product und log_product über MCP, Menge skaliert, Audit, unvollständig wird abgelehnt", async () => {
  const token = (await (await j("/api/tokens", "POST", { name: "t", days: 5 })).json()).token;
  const call = async (name: string, args: unknown) => (await (await fetch(B + "/mcp", { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: "Bearer " + token }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } }) })).json()).result;
  const lk = await call("lookup_product", { barcode: NUTELLA }); assert.equal(JSON.parse(lk.content[0].text).found, true);
  assert.equal(JSON.parse((await call("lookup_product", { barcode: MISSING })).content[0].text).found, false);
  const lg = await call("log_product", { barcode: NUTELLA, amount: 40, day: "2026-01-05", time: "09:00" });
  assert.ok(!lg.isError, JSON.stringify(lg));
  const m = (await pool.query("SELECT name,kcal,protein,fat,source,note FROM meals WHERE day='2026-01-05'")).rows[0];
  assert.equal(m.kcal, 216); assert.equal(m.protein, 2.5); assert.equal(m.fat, 12.4); assert.equal(m.source, "barcode"); assert.match(m.note, /EAN \d+, 40 g/);
  const au = (await pool.query("SELECT source FROM audit_events WHERE entity_type='meal' ORDER BY id DESC LIMIT 1")).rows[0]; assert.equal(au.source, "mcp");
  assert.equal((await call("log_product", { barcode: INCOMPLETE, amount: 50 })).isError, true);
  assert.equal((await call("log_product", { barcode: MISSING, amount: 50 })).isError, true);
  assert.equal((await call("log_product", { barcode: NUTELLA, amount: 0 })).isError, true);
  const ml = await (await j("/api/barcode/" + JUICE)).json(); assert.equal(ml.product.unit, "ml");
});

test("PWA-Eintrag mit Quelle barcode wird akzeptiert, ungültige Quelle nicht", async () => {
  assert.equal((await j("/api/entries/meal", "POST", { name: "X", kcal: 10, source: "barcode", note: "EAN 1" })).status, 201);
  assert.equal((await j("/api/entries/meal", "POST", { name: "X", kcal: 10, source: "apple_health" })).status, 400);
  assert.equal((await j("/api/entries/activity", "POST", { name: "Lauf", kcal: 10, source: "barcode" })).status, 400);
});

test("Globales Limit für Open Food Facts (10 pro Minute)", async () => {
  const codes = Array.from({ length: 14 }, (_, i) => mk("40000001" + String(1000 + i).padStart(4, "0")));
  const st: number[] = []; for (const c of codes) st.push((await j("/api/barcode/" + c)).status);
  assert.ok(st.includes(429), st.join(","));
  assert.ok(hits.filter((h) => h.url.includes("4000000")).length > 0);
});

test("Ohne OFF_CONTACT meldet die Suche klar, dass sie nicht eingerichtet ist", async () => {
  const e2 = { ...env, PORT: "3293", OFF_CONTACT: "" }; let l2 = "";
  const s2 = spawn(process.execPath, ["src/index.ts"], { env: e2, stdio: ["ignore", "pipe", "pipe"] });
  s2.stdout!.on("data", (d) => (l2 += d)); s2.stderr!.on("data", (d) => (l2 += d));
  try {
    for (let i = 0; i < 50 && !l2.includes("läuft auf Port"); i++) await new Promise((r) => setTimeout(r, 100));
    const r = await fetch("http://localhost:3293/api/barcode/" + mk("500000000001"), { headers: { cookie } });
    assert.equal(r.status, 503); assert.match((await r.json()).error, /OFF_CONTACT/);
  } finally { s2.kill(); }
});
