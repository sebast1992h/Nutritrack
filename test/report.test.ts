// Auswertung: handgerechnete Fixtures (Profil m, 180 cm, 1990, Faktor 1.2, Gewicht 80 kg -> Grundumsatz 1755, Verbrauch 2106 kcal)
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";

const PORT = 3296, B = `http://localhost:${PORT}`;
const env = { ...process.env, DATABASE_URL: process.env.DATABASE_URL ?? "postgresql://nutritrack:nutritrack@localhost:5432/nutritrack_test", PORT: String(PORT) };
const { pool, initializeDatabase } = await import("../src/db.ts");
let server: ChildProcess, log = "", cookie = "";

before(async () => {
  await initializeDatabase();
  await pool.query("TRUNCATE TABLE audit_events,meals,activities,weights,water,favorites,sessions,api_tokens,rate_limits,users RESTART IDENTITY CASCADE");
  server = spawn(process.execPath, ["src/index.ts"], { env, stdio: ["ignore", "pipe", "pipe"] });
  server.stdout!.on("data", (d) => (log += d)); server.stderr!.on("data", (d) => (log += d));
  for (let i = 0; i < 50 && !log.includes("EINRICHTUNGSCODE"); i++) await new Promise((r) => setTimeout(r, 100));
  const code = log.match(/EINRICHTUNGSCODE[^:]*: (\S+)/)![1];
  const r = await j("/api/register", "POST", { email: "r@x.de", password: "ein-langes-passwort-1", invite: code });
  cookie = r.headers.get("set-cookie")!.split(";")[0];
  await j("/api/profile", "PUT", { sex: "m", height_cm: 180, birth_year: 1990, activity_factor: 1.2 });
  const add = async (kind: string, b: object) => assert.equal((await j("/api/entries/" + kind, "POST", b)).status, 201);
  await add("weight", { day: "2025-02-24", time: "07:00", kg: 80 }); await add("weight", { day: "2025-03-03", time: "07:00", kg: 80 });
  const m = (day: string, time: string, name: string, kcal: number, protein: number, carbs: number, fat: number, fiber: number) => add("meal", { day, time, name, kcal, protein, carbs, fat, fiber });
  await m("2025-03-03", "08:00", "Haferflocken", 600, 30, 80, 10, 8); await m("2025-03-03", "12:30", "Hähnchen", 800, 60, 50, 20, 6);
  await m("2025-03-04", "08:15", "Haferflocken", 600, 30, 80, 10, 8); await m("2025-03-06", "19:00", "haferflocken", 400, 20, 50, 7, 5);
  await m("2025-02-25", "12:00", "Pizza", 1000, 40, 120, 40, 4);
  await add("activity", { day: "2025-03-03", time: "18:00", name: "Lauf", minutes: 30, kcal: 300 });
  await add("water", { day: "2025-03-03", time: "10:00", ml: 3000 });
  await m("2025-04-01", "12:00", "=HYPERLINK(\"http://evil\")", 100, 0, 0, 0, 0);
});
after(() => server?.kill());
const j = (path: string, method = "GET", body?: unknown, c = cookie) =>
  fetch(B + path, { method, headers: { ...(method === "GET" ? {} : { "content-type": "application/json" }), ...(c ? { cookie: c } : {}) }, body: body ? JSON.stringify(body) : undefined });

test("Report: Kennzahlen, Vorperiode und Differenzen stimmen mit der Handrechnung überein", async () => {
  const r = await (await j("/api/report?from=2025-03-03&to=2025-03-09")).json();
  const c = r.current;
  assert.deepEqual(r.previous, { from: "2025-02-24", to: "2025-03-02" });
  assert.equal(c.days, 7); assert.equal(c.days_logged, 3); assert.equal(c.logging_rate_pct, 43);
  assert.equal(c.avg_kcal, 800); assert.equal(c.avg_protein, 46.7); assert.equal(c.avg_carbs, 86.7); assert.equal(c.avg_fat, 15.7); assert.equal(c.avg_fiber, 9);
  assert.deepEqual(c.macro_pct, { protein: 28, carbs: 51, fat: 21 });
  assert.equal(c.protein_per_kg, 0.58);
  assert.equal(c.avg_deficit, 1406); assert.equal(c.total_deficit, 4218); assert.equal(c.implied_kg, 0.55);
  assert.equal(c.days_with_budget, 3); assert.equal(c.days_in_budget, 3);
  assert.equal(c.days_water_goal, 1); assert.equal(c.days_fiber_goal, 0);
  assert.deepEqual(c.training, { count: 1, kcal: 300, minutes: 30 });
  assert.equal(c.weight.measurements, 1); assert.equal(c.weight.per_week, null);
  assert.ok(r.notes.some((n: string) => n.includes("zwei Messungen")));
  assert.equal(r.prev.avg_kcal, 1000); assert.equal(r.prev.logging_rate_pct, 14); assert.equal(r.prev.avg_deficit, 1106);
  assert.deepEqual(r.diff, { avg_kcal: -200, avg_protein: 6.7, avg_deficit: 300, weight_change: 0, training_count: 1, logging_rate_pct: 29 });
  assert.deepEqual(r.top_foods.map((t: any) => [t.name.toLowerCase(), t.count, t.kcal, t.protein]), [["haferflocken", 3, 1600, 80], ["hähnchen", 1, 800, 60]]);
  assert.deepEqual(r.by_hour, [{ hour: 8, kcal: 1200, pct: 50 }, { hour: 12, kcal: 800, pct: 33 }, { hour: 19, kcal: 400, pct: 17 }]);
  assert.equal(r.daily.length, 7);
});

test("Report: Randfälle (laufender Tag, leerer Zeitraum, Grenzen, Auth)", async () => {
  assert.equal((await j("/api/report", "GET", undefined, "")).status, 401);
  assert.equal((await j("/api/report.pdf", "GET", undefined, "")).status, 401);
  assert.equal((await j("/api/export.csv", "GET", undefined, "")).status, 401);
  const empty = await (await j("/api/report?from=2024-01-01&to=2024-01-07")).json();
  assert.equal(empty.current.avg_kcal, null); assert.equal(empty.current.logging_rate_pct, 0); assert.equal(empty.top_foods.length, 0);
  assert.equal((await j("/api/report?from=2025-03-09&to=2025-03-01")).status, 400);
  assert.equal((await j("/api/report?from=2024-01-01&to=2025-03-01")).status, 400);          // > 366 Tage
  assert.equal((await j("/api/report?from=quatsch")).status, 400);
  const now = await (await j("/api/report")).json();                                         // Standard: letzte 7 Tage inkl. heute
  assert.equal(now.days, 7); assert.ok(now.notes.some((n: string) => n.includes("laufende Tag")));
  const long = await j("/api/report?from=2024-03-01&to=2025-03-01"); assert.equal(long.status, 200); // genau 366 Tage
});

test("Report ohne Profil: Hinweis statt Defizit", async () => {
  await pool.query("UPDATE users SET height_cm=NULL");
  const r = await (await j("/api/report?from=2025-03-03&to=2025-03-09")).json();
  assert.equal(r.current.avg_deficit, null); assert.equal(r.current.avg_kcal, 800);
  assert.ok(r.notes.some((n: string) => n.startsWith("Profil ergänzen")));
  await j("/api/profile", "PUT", { height_cm: 180 });
});

test("CSV: Semikolon, Dezimalkomma, BOM, Formelzellen entschärft; PDF ist ein gültiges PDF", async () => {
  const d = await j("/api/export.csv?from=2025-03-03&to=2025-03-04");
  assert.match(d.headers.get("content-type")!, /text\/csv/); assert.match(d.headers.get("content-disposition")!, /attachment/);
  const raw = Buffer.from(await d.arrayBuffer()); assert.deepEqual([...raw.subarray(0, 3)], [0xef, 0xbb, 0xbf]); // BOM (fetch().text() würde ihn verschlucken)
  const t = raw.toString("utf8").slice(1); assert.ok(t.startsWith("Datum;Gewicht kg"));
  assert.ok(t.includes("2025-03-03;80;80;1400;90;130;30;14;"), t);
  const m = await (await j("/api/export.csv?kind=meals&from=2025-04-01&to=2025-04-01")).text();
  assert.ok(m.includes(`"'=HYPERLINK(""http://evil"")"`), m);
  assert.equal((await j("/api/export.csv?kind=x")).status, 400);
  const pdf = await j("/api/report.pdf?from=2025-03-03&to=2025-03-09");
  assert.equal(pdf.headers.get("content-type"), "application/pdf");
  const buf = Buffer.from(await pdf.arrayBuffer());
  assert.equal(buf.subarray(0, 5).toString(), "%PDF-"); assert.ok(buf.length > 1500);
  assert.ok(buf.subarray(-10).toString().includes("%%EOF"));
});

test("Performance: 800-Tage-Fenster bleibt schnell", async () => {
  const t = Date.now(); const r = await j("/api/report?from=2024-03-01&to=2025-03-01"); await r.json();
  assert.ok(Date.now() - t < 3000, "zu langsam: " + (Date.now() - t));
});

test("Soll-Defizit: Serie, kumulierte Soll-Linie und Auswertung (Handrechnung)", async () => {
  // 80 kg Trend, Ziel 78 kg am 2025-03-23 -> am 2025-03-03 sind es 20 Tage: (2 kg * 7700) / 20 = 770 kcal je Tag
  await j("/api/profile", "PUT", { goal_kg: 78, goal_date: "2025-03-23" });
  const rows = (await (await j("/api/series?from=2025-03-03&to=2025-03-06")).json()).rows;
  assert.equal(rows[0].target_deficit, 770);                       // 03-03: 20 Tage übrig
  assert.equal(rows[1].target_deficit, 811);                       // 03-04: 19 Tage -> 15400/19 = 810,5 -> 811
  assert.equal(rows[0].cum_target, 770); assert.equal(rows[1].cum_target, 770 + 811); // 03-05 ohne Mahlzeit zählt nicht
  assert.equal(rows[2].cum_target, 770 + 811);
  assert.equal(rows[3].cum_target, 770 + 811 + 906);              // 03-06: 17 Tage -> 905,9 -> 906
  const r = await (await j("/api/report?from=2025-03-03&to=2025-03-09")).json();
  assert.equal(r.current.target_days, 3); assert.equal(r.current.avg_target_deficit, 829);                  // (770 + 811 + 906) / 3
  await j("/api/profile", "PUT", { goal_kg: null, goal_date: null });
  const none = (await (await j("/api/series?from=2025-03-03&to=2025-03-04")).json()).rows;
  assert.equal(none[0].target_deficit, null); assert.equal(none[0].cum_target, null);
});

test("Top-Lebensmittel liefern Ø-Portionswerte für Favorit und Wiedereintragen", async () => {
  const r = await (await j("/api/report?from=2025-03-03&to=2025-03-09")).json();
  const h = r.top_foods.find((t: any) => t.name.toLowerCase() === "haferflocken");
  assert.deepEqual(h.portion, { kcal: 533, protein: 26.7, carbs: 70, fat: 9, fiber: 7, sugar: null });   // (600+600+400)/3, (30+30+20)/3, (80+80+50)/3, (10+10+7)/3, (8+8+5)/3
  const fav = await j("/api/favorites", "POST", { name: h.name, kcal: h.portion.kcal, protein: h.portion.protein, carbs: h.portion.carbs, fat: h.portion.fat, fiber: h.portion.fiber });
  assert.equal(fav.status, 201);
});
