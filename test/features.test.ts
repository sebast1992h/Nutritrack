// Kopieren, Vorschläge, Rezepte, Körpermaße, Wochenrückblick, Meilensteine. Handgerechnete Fixtures.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3286, B = `http://localhost:${PORT}`;
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test", PORT: String(PORT) };
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, log = "", cookie = "", cookie2 = "";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const dayOf = (off = 0) => { const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Berlin", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(new Date(Date.now() + off * 864e5)).map((x) => [x.type, x.value])); return `${p.year}-${p.month}-${p.day}`; };
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });
const add = async (k: string, b: object) => { const r = await j("/api/entries/" + k, "POST", b); assert.equal(r.status, 201, await r.clone().text()); return r.json(); };
const Y = dayOf(-1), T0 = dayOf(0);

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,measurements,recipes,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env: { ...env, REGISTRATION: "open" }, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await sleep(100);
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  cookie = (await j("/api/register", "POST", { email: "f@x.de", password: "ein-langes-passwort-1", invite: code }, "")).headers.get("set-cookie")!.split(";")[0];
  cookie2 = (await j("/api/register", "POST", { email: "g@x.de", password: "ein-langes-passwort-2" }, "")).headers.get("set-cookie")!.split(";")[0];
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: Number(Y.slice(0, 4)) - 36, activity_factor: 1.2 });
  await add("meal", { day: Y, time: "08:00", name: "Müsli", kcal: 500, protein: 20, carbs: 70, fat: 15, fiber: 8, source: "user_exact" });
  await add("meal", { day: Y, time: "12:30", name: "Pasta", kcal: 700, protein: 25, carbs: 100, fat: 20, source: "llm_estimate", note: "Notiz" });
});
after(() => server?.kill());

test("Kopieren: einzelne Mahlzeit auf jetzt, ganzer Tag mit Zeiten, ein Audit-Stapel, rückgängig, fremde IDs unmöglich", async () => {
  const meals = (await (await j("/api/day?date=" + Y)).json()).meals;
  const one = await (await j("/api/entries/copy", "POST", { from: Y, ids: [meals[0].id] })).json();
  assert.equal(one.copied, 1); assert.equal(one.to, T0);
  let today = (await (await j("/api/day")).json()).meals;
  assert.equal(today.length, 1); assert.equal(today[0].name, "Müsli"); assert.equal(today[0].fiber, 8); assert.equal(today[0].source, "user_exact");
  const all = await (await j("/api/entries/copy", "POST", { from: Y, keep_times: true })).json();
  assert.equal(all.copied, 2);
  today = (await (await j("/api/day")).json()).meals; assert.equal(today.length, 3);
  const pasta = today.find((m: any) => m.name === "Pasta"); assert.equal(pasta.time, "12:30"); assert.equal(pasta.note, "Notiz"); assert.equal(pasta.source, "llm_estimate"); assert.equal(pasta.fiber, null);
  assert.equal((await j(`/api/audit/batch/${all.batch_id}/undo`, "POST", {})).status, 200);
  assert.equal((await (await j("/api/day")).json()).meals.length, 1, "nur der Stapel ist weg");
  assert.equal((await j("/api/entries/copy", "POST", { from: dayOf(-30) })).status, 404);
  assert.equal((await j("/api/entries/copy", "POST", { from: Y, to: dayOf(5) })).status, 400);
  assert.equal((await j("/api/entries/copy", "POST", { from: "kaputt" })).status, 400);
  // fremdes Konto kann Mahlzeiten von f@x.de nicht kopieren (eigene Tage sind leer -> 404) und sieht keine Daten
  assert.equal((await j("/api/entries/copy", "POST", { from: Y, ids: [meals[0].id] }, cookie2)).status, 404);
  assert.equal((await (await j("/api/day?date=" + Y, "GET", undefined, cookie2)).json()).meals.length, 0);
});

test("Vorschläge: gestern und Mahlzeiten um diese Uhrzeit", async () => {
  const s = await (await j("/api/suggestions")).json();
  assert.equal(s.yesterday.day, Y); assert.equal(s.yesterday.meals.length, 2); assert.equal(s.yesterday.kcal, 1200);
  assert.ok(Array.isArray(s.slot));
  // Slot braucht mindestens 2 Vorkommen im Zeitfenster +-90 min: zweimal "Brötchen" um die jetzige Uhrzeit an früheren Tagen
  const now = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Berlin", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date());
  await add("meal", { day: dayOf(-3), time: now === "24:00" ? "00:00" : now, name: "Brötchen", kcal: 250, protein: 8, carbs: 45, fat: 3 });
  await add("meal", { day: dayOf(-4), time: now === "24:00" ? "00:00" : now, name: "brötchen", kcal: 270, protein: 9, carbs: 47, fat: 4 });
  const s2 = await (await j("/api/suggestions")).json();
  const b = s2.slot.find((x: any) => x.name.toLowerCase() === "brötchen"); assert.ok(b, JSON.stringify(s2.slot));
  assert.equal(b.times, 2); assert.equal(b.kcal, 260);
});

test("Rezept: Summen je Portion handgerechnet, Eintragen mit Portionen, Favorit, Validierung, Mandantentrennung", async () => {
  // 200 g Haferflocken (je 100 g: 370 kcal, 13 P, 59 C, 7 F, 10 Ballast.), 500 ml Milch (je 100 ml: 47, 3.4, 4.8, 1.5, ohne Ballaststoffe), 1 Portion Honig (64 kcal, 0 P, 17 C, 0 F)
  const body = { name: "Porridge", portions: 2, items: [
    { name: "Haferflocken", amount: 200, unit: "g", per: { kcal: 370, protein: 13, carbs: 59, fat: 7, fiber: 10 } },
    { name: "Milch", amount: 500, unit: "ml", per: { kcal: 47, protein: 3.4, carbs: 4.8, fat: 1.5 } },
    { name: "Honig", amount: 1, unit: "portion", per: { kcal: 64, carbs: 17 } }] };
  const r = await (await j("/api/recipes", "POST", body)).json();
  // Summe: kcal 740+235+64 = 1039, Protein 26+17+0 = 43, KH 118+24+17 = 159, Fett 14+7.5+0 = 21.5. Ballaststoffe unvollständig -> null
  assert.deepEqual(r.total, { kcal: 1039, protein: 43, carbs: 159, fat: 21.5, fiber: null, sugar: null });
  assert.deepEqual(r.per_portion, { kcal: 520, protein: 21.5, carbs: 79.5, fat: 10.8, fiber: null, sugar: null });
  const l = await (await j(`/api/recipes/${r.id}/log`, "POST", { portions: 1.5, day: T0, time: "13:00" })).json();
  const meal = (await (await j("/api/day")).json()).meals.find((m: any) => m.id === l.id);
  assert.equal(meal.name, "Porridge (1,5 Portionen)"); assert.equal(meal.kcal, 780); assert.equal(meal.protein, 32.3); assert.equal(meal.carbs, 119.3); assert.equal(meal.fat, 16.2); assert.equal(meal.source, "user_exact");
  assert.equal((await j(`/api/recipes/${r.id}/favorite`, "POST", {})).status, 201);
  assert.equal((await (await j("/api/favorites")).json()).favorites.find((f: any) => f.name === "Porridge").kcal, 520);
  const upd = await (await j(`/api/recipes/${r.id}`, "PUT", { ...body, portions: 4 })).json(); assert.equal(upd.per_portion.kcal, 260);
  for (const bad of [{ ...body, portions: 0 }, { ...body, items: [] }, { ...body, items: [{ ...body.items[0], amount: -1 }] }, { ...body, items: [{ ...body.items[0], unit: "kg" }] }, { ...body, extra: 1 }]) assert.equal((await j("/api/recipes", "POST", bad)).status, 400);
  // fremdes Konto sieht und ändert nichts
  assert.equal((await j("/api/recipes", "GET", undefined, "")).status, 401);
  assert.deepEqual((await (await j("/api/recipes", "GET", undefined, cookie2)).json()).recipes, []);
  assert.equal((await j(`/api/recipes/${r.id}`, "PUT", body, cookie2)).status, 404);
  assert.equal((await j(`/api/recipes/${r.id}/log`, "POST", {}, cookie2)).status, 404);
  assert.equal((await j(`/api/recipes/${r.id}`, "DELETE", undefined, cookie2)).status, 404);
  assert.equal((await j(`/api/recipes/${r.id}`, "DELETE")).status, 200);
  assert.equal((await j(`/api/recipes/${r.id}`, "DELETE")).status, 404);
  assert.equal((await j(`/api/recipes/${r.id}/log`, "POST", {})).status, 404);
});

test("Körpermaße: eintragen, ändern, löschen mit Audit und Rückgängig, Validierung", async () => {
  const a = await add("measure", { day: dayOf(-20), time: "07:00", site: "taille", cm: 92 });
  await add("measure", { day: dayOf(-10), time: "07:00", site: "taille", cm: 90.4 });
  await add("measure", { day: dayOf(-1), time: "07:00", site: "taille", cm: 88.9 });
  await add("measure", { day: dayOf(-1), time: "07:05", site: "oberarm", cm: 35 });
  for (const bad of [{ site: "kopf", cm: 50 }, { site: "taille", cm: 2 }, { site: "taille" }]) assert.equal((await j("/api/entries/measure", "POST", bad)).status, 400);
  const o = await (await j("/api/measures")).json(), t = o.sites.find((s: any) => s.site === "taille");
  assert.equal(t.last.cm, 88.9); assert.equal(t.change_since_first, -3.1); assert.equal(t.history.length, 3);
  assert.equal(o.sites.find((s: any) => s.site === "oberarm").change_since_first, null);
  assert.equal((await j(`/api/entries/measure/${a.id}`, "PUT", { cm: 91.5 })).status, 200);
  const ev = (await (await j("/api/audit")).json()).events.find((e: any) => e.entity_type === "measure" && e.action === "update");
  assert.match(ev.summary, /Körpermaß geändert/);
  assert.equal((await j(`/api/audit/${ev.id}/undo`, "POST", {})).status, 200);
  assert.equal(Number((await pool.query("SELECT cm FROM measurements WHERE id=$1", [a.id])).rows[0].cm), 92);
  assert.equal((await j(`/api/entries/measure/${a.id}`, "DELETE")).status, 200);
});

test("Wochenrückblick: Regeln, Tipp, leere, zu junge und zukünftige Woche", async () => {
  const mon = (d: string) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t.toISOString().slice(0, 10); };
  const add7 = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
  const m0 = mon(dayOf(-14));
  await add("weight", { day: add7(m0, -3), time: "07:00", kg: 80 });
  for (let i = 0; i < 7; i++) { const d = add7(m0, i), big = i >= 5 ? 2000 : 1600; // Sa/So mehr
    await add("meal", { day: d, time: "08:00", name: "A", kcal: big, protein: 40, carbs: 100, fat: 50, source: "user_exact" }); await add("meal", { day: d, time: "19:00", name: "B", kcal: big, protein: 40, carbs: 100, fat: 50, source: "user_exact" }); }
  const r = await (await j("/api/weekreview?week=" + add7(m0, 3))).json();
  assert.equal(r.status, "ok"); assert.equal(r.from, m0); assert.equal(r.complete, true);
  assert.deepEqual(r.good, ["Du hast an 7 von 7 Tagen Mahlzeiten erfasst."]);
  assert.ok(r.weak.some((x: string) => x.startsWith("Nur 0 von 7 Tagen lagen im Kalorienbudget")), JSON.stringify(r.weak));
  assert.ok(r.weak.some((x: string) => x.startsWith("Protein im Schnitt nur 80 g (Ziel 144 g)")), JSON.stringify(r.weak));
  assert.ok(r.weak.some((x: string) => x.startsWith("Wasserziel nur an 0 von 7 Tagen")));
  assert.ok(r.weak.some((x: string) => x.startsWith("Ballaststoffziel nur an 0 von 7 Tagen")));
  assert.ok(r.weak.some((x: string) => x === "Am Wochenende im Schnitt 800 kcal mehr als unter der Woche."), JSON.stringify(r.weak));
  assert.match(r.tip, /^Schau, an welchem Tag/); assert.equal(r.over_day.day, add7(m0, 5)); assert.equal(r.over_day.over_kcal > 1000, true);
  assert.equal((await j("/api/weekreview?week=" + dayOf(14))).status, 400);
  assert.equal((await (await j("/api/weekreview?week=" + dayOf(-200))).json()).status, "no_data");
  assert.ok(!/null|NaN|undefined/.test(JSON.stringify([r.good, r.weak, r.tip])));
  await pool.query("DELETE FROM weights; DELETE FROM meals WHERE day<$1", [dayOf(-5)]).catch(async () => { await pool.query("DELETE FROM weights"); await pool.query("DELETE FROM meals WHERE day<$1", [dayOf(-5)]); });
});

test("Meilensteine: Gewicht (Trend, Ziel), Maße; keine Meilensteine ohne Daten", async () => {
  assert.deepEqual((await (await j("/api/milestones")).json()).milestones.filter((m: any) => m.kind === "weight"), []);
  await add("weight", { day: dayOf(-40), time: "07:00", kg: 90 });
  for (let i = 0; i <= 38; i++) await add("weight", { day: dayOf(-39 + i), time: "07:00", kg: 88.2 - i * 0.02 });
  await j("/api/profile", "PUT", { goal_kg: 85, goal_date: dayOf(120) });
  await add("measure", { day: dayOf(-30), time: "07:00", site: "taille", cm: 92 });
  const mon = (d: string) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() - ((t.getUTCDay() + 6) % 7)); return t; };
  const wk = mon(dayOf(-21));                                                      // eine abgeschlossene Woche: 5 Tage, 1.500 kcal, 160 g Protein
  for (let i = 0; i < 5; i++) { const t = new Date(wk); t.setUTCDate(t.getUTCDate() + i); await add("meal", { day: t.toISOString().slice(0, 10), time: "12:00", name: "Z", kcal: 1500, protein: 160, carbs: 100, fat: 50, source: "user_exact" }); }
  const m = await (await j("/api/milestones")).json();
  const w = m.milestones.filter((x: any) => x.kind === "weight");
  assert.ok(w.some((x: any) => x.id === "w1"), JSON.stringify(w));               // Trend fällt unter 89 kg
  assert.ok(!w.some((x: any) => x.id === "w4"));                                  // 86 kg wird nicht erreicht
  assert.ok(!w.some((x: any) => x.id === "goal"));
  const taille = m.milestones.filter((x: any) => x.id.startsWith("m-taille"));
  assert.deepEqual(taille.map((x: any) => x.id).sort(), ["m-taille-1", "m-taille-2", "m-taille-3"]);   // 92 -> 88,9 = 3,1 cm
  assert.ok(!m.milestones.some((x: any) => x.id.startsWith("m-oberarm")));
  const sun = new Date(wk); sun.setUTCDate(sun.getUTCDate() + 6);
  assert.equal(m.milestones.find((x: any) => x.id === "p1")?.date, sun.toISOString().slice(0, 10), JSON.stringify(m.milestones));
  assert.equal(m.milestones.find((x: any) => x.id === "g1")?.date, sun.toISOString().slice(0, 10));
  assert.ok(!m.milestones.some((x: any) => x.id === "p4" || x.id === "g4"));
  assert.ok(m.milestones.every((x: any, i: number, a: any[]) => i === 0 || a[i - 1].date >= x.date), "neueste zuerst");
  assert.ok(m.recent.every((id: string) => m.milestones.some((x: any) => x.id === id)));
});
