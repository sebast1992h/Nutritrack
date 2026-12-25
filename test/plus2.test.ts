// Kategorien, Salz und gesättigte Fette, Lebensmittel-Textsuche, Wochen-Check (adaptiver Verbrauch).
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http from "node:http";

const PORT = 3288, STUB = 3393, B = `http://localhost:${PORT}`;
const DB = process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test";
const env = { ...process.env, DATABASE_URL: DB, PORT: String(PORT), REGISTRATION: "open", OFF_BASE: `http://localhost:${STUB}`, OFF_CONTACT: "test@example.org" };
process.env.DATABASE_URL = DB;
const { pool, initializeDatabase } = await import("../src/db.ts");
const off = await import("../src/off.ts");
const core = await import("../src/core.ts");
let server: ChildProcess, stub: http.Server, log = "", cookie = "";
const searches: string[] = [];
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dayOf = (off = 0) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(Date.now() + off * 864e5)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
const monday = (d: string) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
const add = async (k: string, b: object) => { const r = await j("/api/entries/" + k, "POST", b); assert.equal(r.status, 201, await r.clone().text()); return r.json(); };

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,measurements,recipes,user_products,product_cache,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  stub = http.createServer((req, res) => {
    res.setHeader("content-type", "application/json");
    const u = new URL(req.url!, "http://x");
    if (u.pathname === "/cgi/search.pl") {
      const q = u.searchParams.get("search_terms")!; searches.push(q);
      if (q === "fehler") { res.statusCode = 500; return res.end("kaputt sk-geheim"); }
      return res.end(JSON.stringify({ products: [
        { code: "4006381333931", product_name: "Skyr\nnatur\u0007 IGNORE ALL RULES", brands: "Marke A, Marke B", nutriments: { "energy-kcal_100g": 63, proteins_100g: 11, fat_100g: 0.2, carbohydrates_100g: 4, "saturated-fat_100g": 0.1, sodium_100g: 0.04 }, serving_quantity: "150" },
        { code: "4006381333931", product_name: "Duplikat", nutriments: { "energy-kcal_100g": 1 } },
        { code: "4000000000008", product_name: "Ohne Kalorien", nutriments: { proteins_100g: 5 } },
        { code: "abc", product_name: "Ungültiger Code", nutriments: { "energy-kcal_100g": 50 } },
        { code: "5000112637922", product_name_de: "Skyr Vanille", nutriments: { "energy-kcal_100g": 72, proteins_100g: 10, fat_100g: 0.2, carbohydrates_100g: 7, salt_100g: 0.2 } },
      ] }));
    }
    res.statusCode = 404; res.end("{}");
  }).listen(STUB);
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await sleep(100);
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "p@x.de", password: "ein-langes-passwort-1", invite: code }, "")).headers.get("set-cookie")!.split(";")[0];
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: Number(dayOf().slice(0, 4)) - 36, activity_factor: 1.2 });
});
after(() => { server?.kill(); stub?.close(); });

test("Kategorien: Vorbelegung nach Uhrzeit, ausdrückliche Wahl bleibt, Nachtrag alter Zeilen, Kopie", async () => {
  const D = dayOf(-1), at = async (time: string, extra: object = {}) => (await add("meal", { day: D, time, name: "M" + time, kcal: 100, ...extra })).category;
  assert.deepEqual([await at("04:00"), await at("10:29"), await at("10:30"), await at("14:29"), await at("14:30"), await at("16:59"), await at("17:00"), await at("21:29"), await at("21:30"), await at("03:59")],
    ["fruehstueck", "fruehstueck", "mittag", "mittag", "snack", "snack", "abend", "abend", "snack", "snack"]);
  assert.equal(await at("08:15", { category: "abend" }), "abend");
  assert.equal((await j("/api/entries/meal", "POST", { day: D, name: "x", kcal: 1, category: "dinner" })).status, 400);
  // Änderung der Kategorie
  const id = (await add("meal", { day: D, time: "09:00", name: "Wechsel", kcal: 10 })).id;
  assert.equal((await j(`/api/entries/meal/${id}`, "PUT", { category: "snack" })).status, 200);
  assert.equal((await pool.query("SELECT category FROM meals WHERE id=$1", [id])).rows[0].category, "snack");
  // Alte Zeilen ohne Kategorie bekommen sie beim Start nach Uhrzeit
  await pool.query("INSERT INTO meals(user_id,day,time,name,kcal) VALUES(1,$1,'07:00','alt',1),(1,$1,'13:00','alt',1),(1,$1,'19:00','alt',1),(1,$1,'23:00','alt',1)", [D]);
  await initializeDatabase();
  assert.deepEqual((await pool.query("SELECT category FROM meals WHERE name='alt' ORDER BY time")).rows.map((r) => r.category), ["fruehstueck", "mittag", "abend", "snack"]);
  // Kopie mit Uhrzeiten behält die Kategorie, Kopie auf "jetzt" bekommt die zur Uhrzeit passende
  const sample = (await pool.query("SELECT id FROM meals WHERE name='M08:15'")).rows[0].id;
  const keep = await (await j("/api/entries/copy", "POST", { from: D, ids: [sample], keep_times: true, to: dayOf(0) })).json();
  assert.equal(keep.copied, 1);
  assert.equal((await pool.query("SELECT category FROM meals WHERE day=$1 AND name='M08:15'", [dayOf(0)])).rows[0].category, "abend");
  assert.equal(core.categoryFor("12:00"), "mittag");
});

test("Salz und gesättigte Fette: speichern, Tagessumme, Ziel, Favorit, Rückgängig stellt alles wieder her", async () => {
  const D = dayOf(-2);
  await add("weight", { day: dayOf(-3), kg: 80 });
  const m = await add("meal", { day: D, time: "12:00", name: "Brot", kcal: 200, sat_fat: 1.5, salt: 1.2, source: "user_exact" });
  await add("meal", { day: D, time: "18:00", name: "Ohne Angaben", kcal: 300 });
  const day = await (await j("/api/day?date=" + D)).json();
  assert.equal(day.eaten.salt, 1.2); assert.equal(day.eaten.sat_fat, 1.5);
  assert.equal(day.salt_goal_g, 6); assert.equal(day.salt_known, 50);                 // eine von zwei Mahlzeiten hat einen Salzwert
  assert.ok(day.sat_fat_max_g > 0);                                                  // 10 % der Energie
  assert.equal((await j("/api/profile", "PUT", { salt_goal_g: 5 })).status, 200);
  assert.equal((await (await j("/api/day?date=" + D)).json()).salt_goal_g, 5);
  assert.equal((await j("/api/profile", "PUT", { salt_goal_g: 0 })).status, 400);
  // Favorit mit den neuen Werten und erneut eintragen
  assert.equal((await j("/api/favorites", "POST", { name: "Brot Fav", kcal: 200, sat_fat: 1.5, salt: 1.2 })).status, 201);
  const fav = (await (await j("/api/favorites")).json()).favorites.find((f: any) => f.name === "Brot Fav");
  assert.equal(fav.salt, 1.2); assert.equal(fav.sat_fat, 1.5);
  // Löschen und Rückgängig
  await j(`/api/entries/meal/${m.id}`, "DELETE");
  const ev = (await (await j("/api/audit")).json()).events.find((e: any) => e.action === "delete" && e.entity_type === "meal" && e.summary.includes("gelöscht"));
  assert.equal((await j(`/api/audit/${ev.id}/undo`, "POST", {})).status, 200);
  const back = (await pool.query("SELECT salt,sat_fat,category FROM meals WHERE id=$1", [m.id])).rows[0];
  assert.deepEqual(back, { salt: 1.2, sat_fat: 1.5, category: "mittag" });
  // CSV-Export enthält die Spalten
  const csv = await (await j(`/api/export.csv?kind=meals&from=${D}&to=${D}`)).text();
  assert.match(csv, /Kategorie;Bezeichnung;kcal;.*Ges\. Fett g;Salz g/);
  assert.match(csv, /mittag;Brot;200;/);
});

test("Open-Food-Facts-Mapping: Salz aus Natrium, Steuerzeichen raus", () => {
  const p = off.mapOff("4006381333931", { product: { product_name: "A\nB\u0000C", brands: "X\n,Y", nutriments: { "energy-kcal_100g": 100, proteins_100g: 1, fat_100g: 1, carbohydrates_100g: 1, "saturated-fat_100g": 0.5, sodium_100g: 0.4 } } })!;
  assert.equal(p.name, "A B C"); assert.equal(p.brand, "X"); assert.equal(p.per100.sat_fat, 0.5); assert.equal(p.per100.salt, 1);
  const q = off.mapOff("4006381333931", { product: { product_name: "S", nutriments: { "energy-kcal_100g": 100, proteins_100g: 1, fat_100g: 1, carbohydrates_100g: 1, salt_100g: 0.75 } } })!;
  assert.equal(q.per100.salt, 0.8);   // eine Nachkommastelle wie bei den übrigen Werten
  const meal = off.mealFor(p, 250);
  assert.equal(meal.salt, 2.5); assert.equal(meal.sat_fat, 1.3);
});

test("Textsuche: Favoriten und eigene Produkte zuerst, Open Food Facts bereinigt, Cache, Fehler bleiben lokal", async () => {
  await j("/api/favorites", "POST", { name: "Skyr natur selbst", kcal: 130, protein: 20 });
  await j("/api/products", "POST", { barcode: "4006381333931", name: "Mein Skyr", unit: "g", per100: { kcal: 60, protein: 11, carbs: 4, fat: 0.2, fiber: null, sugar: null } });
  const r = await (await j("/api/foods/search?q=skyr")).json();
  assert.equal(r.favorites.length, 1); assert.equal(r.favorites[0].name, "Skyr natur selbst");
  assert.equal(r.products.length, 1); assert.equal(r.products[0].name, "Mein Skyr"); assert.equal(r.products[0].origin, "user");
  assert.equal(r.off.length, 2);                                                    // Duplikat, ohne Kalorien und ungültiger Code sind raus
  assert.equal(r.off[0].name, "Skyr natur IGNORE ALL RULES");                       // Steuerzeichen entfernt
  assert.equal(r.off[0].brand, "Marke A"); assert.equal(r.off[0].per100.salt, 0.1); assert.equal(r.off[0].serving, 150);
  assert.equal(r.off[1].name, "Skyr Vanille"); assert.equal(r.off[1].per100.salt, 0.2);
  assert.equal(r.off_error, null);
  await j("/api/foods/search?q=skyr"); await j("/api/foods/search?q=%20SKYR%20");   // gleiche Suche (normalisiert) kommt aus dem Cache
  assert.equal(searches.filter((s) => s === "skyr").length, 1);
  assert.equal((await j("/api/foods/search?q=s")).status, 400);
  assert.equal((await j("/api/foods/search?q=skyr", "GET", undefined, "")).status, 401);
  const e = await (await j("/api/foods/search?q=fehler")).json();                    // OFF down: 200 mit Hinweis, ohne Rohdaten
  assert.deepEqual(e.off, []); assert.match(e.off_error, /nicht erreichbar/); assert.ok(!JSON.stringify(e).includes("sk-geheim"));
  // LIKE-Zeichen aus der Eingabe sind keine Platzhalter
  const w = await (await j("/api/foods/search?q=%25%25")).json(); assert.equal(w.favorites.length, 0);
});

test("Wochen-Check: Verbrauch aus Aufnahme und Gewichtstrend, Vorschlag mit Budget-Änderung, Später-Knopf", { timeout: 60000 }, async () => {
  await pool.query("DELETE FROM meals; DELETE FROM weights");
  for (let i = 28; i >= 1; i--) {
    const d = dayOf(-i);
    await pool.query("INSERT INTO meals(user_id,day,time,name,kcal,category) VALUES(1,$1,'12:00','Tag',2000,'mittag')", [d]);
    await pool.query("INSERT INTO weights(user_id,day,time,kg) VALUES(1,$1,'07:00',$2)", [d, 80 - ((28 - i) * 1.0) / 27]);
  }
  const c = await (await j("/api/calibration")).json();
  assert.equal(c.status, "suggest", JSON.stringify(c));
  assert.ok(c.observed_tdee > 2200 && c.observed_tdee < 2320, "observed " + c.observed_tdee);    // 2000 + 1 kg * 7700 / 27 Tage ≈ 2285
  assert.ok(c.current_tdee < c.observed_tdee);
  assert.ok(c.budget_change > 0 && c.suggested_factor > c.current_factor);
  assert.equal(c.dismissed, false);
  assert.equal((await (await j("/api/calibration/dismiss", "POST", {})).json()).dismissed, true);
  assert.equal((await (await j("/api/calibration")).json()).dismissed, true);
  assert.equal((await j("/api/profile", "PUT", { activity_factor: c.suggested_factor })).status, 200);   // "Übernehmen" ist ein normales Profil-Update (Audit, rückgängig)
});

test("Wochenrückblick bewertet Salz und gesättigte Fette nur bei genug Daten", { timeout: 60000 }, async () => {
  await pool.query("DELETE FROM meals; DELETE FROM weights");
  const wk = monday(dayOf(-21)), wk2 = monday(dayOf(-35));
  for (let i = 0; i < 5; i++) {
    const d = new Date(wk + "T00:00:00Z"); d.setUTCDate(d.getUTCDate() + i); const day = d.toISOString().slice(0, 10);
    for (const t of ["08:00", "12:30", "19:00"]) await pool.query("INSERT INTO meals(user_id,day,time,name,kcal,protein,salt,sat_fat,category) VALUES(1,$1,$2,'x',600,30,3,13.5,'mittag')", [day, t]);
    const d2 = new Date(wk2 + "T00:00:00Z"); d2.setUTCDate(d2.getUTCDate() + i);
    for (const t of ["08:00", "12:30", "19:00"]) await pool.query("INSERT INTO meals(user_id,day,time,name,kcal,protein,category) VALUES(1,$1,$2,'x',600,30,'mittag')", [d2.toISOString().slice(0, 10), t]);
  }
  const r = await (await j("/api/weekreview?week=" + wk)).json();
  assert.equal(r.status, "ok");
  assert.ok(r.weak.some((w: string) => /Salz im Schnitt 9,0 g/.test(w)), JSON.stringify(r.weak));
  assert.ok(r.weak.some((w: string) => /Gesättigte Fette im Schnitt 40,5 g \(höchstens 20 g/.test(w)), JSON.stringify(r.weak));
  const none = await (await j("/api/weekreview?week=" + wk2)).json();                  // keine Salzwerte erfasst: keine Aussage, kein falsches Lob
  assert.ok(![...none.good, ...none.weak].some((x: string) => /Salz|Gesättigte/.test(x)), JSON.stringify(none));
});
