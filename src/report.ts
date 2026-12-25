// Auswertung: Wochen-/Monatsberichte aus der Tagesreihe, mit Vorperiode, Top-Lebensmitteln, CSV- und PDF-Export.
import { all } from "./db.ts";
import { type User, series, nowIn, addDays, diffDays } from "./core.ts";

const MAX_DAYS = 366;
const rnd = (n: number | null | undefined, d = 0) => (n == null || !isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const avg = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

type Rows = Awaited<ReturnType<typeof series>>;

async function stats(u: User, from: string, to: string, today: string, rows: Rows) {
  const done = rows.filter((r) => r.day < today);                      // abgeschlossene Tage; der laufende Tag ist unvollständig
  const logged = done.filter((r) => r.kcal != null);
  const col = (k: "kcal" | "protein" | "carbs" | "fat" | "fiber") => logged.map((r) => r[k] ?? 0);
  const kcal = avg(col("kcal")), protein = avg(col("protein")), carbs = avg(col("carbs")), fat = avg(col("fat")), fiber = avg(col("fiber"));
  const macroKcal = (protein ?? 0) * 4 + (carbs ?? 0) * 4 + (fat ?? 0) * 9;
  const pct = (g: number | null, f: number) => (g == null || macroKcal <= 0 ? null : Math.round(((g * f) / macroKcal) * 100));
  const withBudget = logged.filter((r) => r.budget != null);
  const defs = rows.filter((r) => r.deficit != null).map((r) => r.deficit as number);
  const tg = rows.filter((r) => r.deficit != null && r.target_deficit != null).map((r) => r.target_deficit as number);
  const tr = rows.filter((r) => r.trend != null);
  const wts = await all<{ n: string }>("SELECT COUNT(*) n FROM weights WHERE user_id=$1 AND day BETWEEN $2 AND $3", [u.id, from, to]);
  const wCount = Number(wts[0]?.n ?? 0);
  const startT = tr[0]?.trend ?? null, endT = tr.at(-1)?.trend ?? null;
  const spanDays = tr.length > 1 ? diffDays(tr[0].day, tr.at(-1)!.day) : 0;
  const change = startT != null && endT != null ? endT - startT : null;
  const perWeek = change != null && wCount >= 2 && spanDays >= 5 ? (change / spanDays) * 7 : null;
  const act = await all<{ n: string; kcal: number; min: number }>("SELECT COUNT(*) n, COALESCE(SUM(kcal),0)::float kcal, COALESCE(SUM(minutes),0)::float min FROM activities WHERE user_id=$1 AND day BETWEEN $2 AND $3", [u.id, from, to]);
  const kgRef = endT ?? startT;
  return {
    from, to, days: rows.length, days_done: done.length, days_logged: logged.length,
    logging_rate_pct: done.length ? Math.round((logged.length / done.length) * 100) : null,
    avg_kcal: rnd(kcal), avg_protein: rnd(protein, 1), avg_carbs: rnd(carbs, 1), avg_fat: rnd(fat, 1), avg_fiber: rnd(fiber, 1),
    macro_pct: { protein: pct(protein, 4), carbs: pct(carbs, 4), fat: pct(fat, 9) },
    protein_per_kg: protein != null && kgRef ? rnd(protein / kgRef, 2) : null,
    days_in_budget: withBudget.filter((r) => (r.kcal ?? 0) <= (r.budget as number)).length, days_with_budget: withBudget.length,
    days_water_goal: logged.filter((r) => (r.water ?? 0) >= u.water_goal_ml).length,
    days_fiber_goal: logged.filter((r) => (r.fiber ?? 0) >= u.fiber_goal_g).length,
    avg_target_deficit: rnd(avg(tg)), target_days: tg.length,
    avg_deficit: rnd(avg(defs)), total_deficit: defs.length ? Math.round(defs.reduce((s, x) => s + x, 0)) : null, deficit_days: defs.length,
    implied_kg: defs.length ? rnd(defs.reduce((s, x) => s + x, 0) / 7700, 2) : null,
    training: { count: Number(act[0]?.n ?? 0), kcal: Math.round(act[0]?.kcal ?? 0), minutes: Math.round(act[0]?.min ?? 0) },
    weight: { measurements: wCount, start_trend: rnd(startT, 1), end_trend: rnd(endT, 1), change: rnd(change, 2), per_week: rnd(perWeek, 2) },
  };
}

const sub = (a: number | null, b: number | null, d = 0) => (a == null || b == null ? null : rnd(a - b, d));

export async function report(u: User, from: string, to: string) {
  if (from > to) throw new Error("Das Startdatum liegt nach dem Enddatum");
  const len = diffDays(from, to) + 1;
  if (len > MAX_DAYS) throw new Error(`Maximal ${MAX_DAYS} Tage pro Auswertung`);
  const today = nowIn(u.tz).day;
  const pTo = addDays(from, -1), pFrom = addDays(pTo, -(len - 1));
  const rows = await series(u, from, to), prevRows = await series(u, pFrom, pTo);
  const cur = await stats(u, from, to, today, rows), prev = await stats(u, pFrom, pTo, today, prevRows);
  const top = await all<any>(
    `SELECT MIN(name) name, COUNT(*) n, SUM(kcal)::float kcal, SUM(protein)::float protein,
       AVG(kcal)::float a_kcal, AVG(protein)::float a_protein, AVG(carbs)::float a_carbs, AVG(fat)::float a_fat, AVG(fiber)::float a_fiber, AVG(sugar)::float a_sugar FROM meals
     WHERE user_id=$1 AND day BETWEEN $2 AND $3 GROUP BY LOWER(name) ORDER BY SUM(kcal) DESC, LOWER(name) LIMIT 8`, [u.id, from, to]);
  const hours = await all<{ h: string; kcal: number }>(
    "SELECT SUBSTR(time,1,2) h, SUM(kcal)::float kcal FROM meals WHERE user_id=$1 AND day BETWEEN $2 AND $3 GROUP BY 1 ORDER BY 1", [u.id, from, to]);
  const total = hours.reduce((s, x) => s + x.kcal, 0);
  const notes: string[] = [];
  const missing = (["sex", "height_cm", "birth_year"] as const).filter((k) => u[k] == null);
  if (missing.length) notes.push("Profil ergänzen (Geschlecht, Größe, Geburtsjahr), sonst gibt es kein Defizit und kein Tagesbudget.");
  if (cur.weight.measurements < 2) notes.push("Für den Gewichtsverlauf werden mindestens zwei Messungen im Zeitraum benötigt.");
  if (cur.days_logged < Math.min(3, cur.days_done)) notes.push("Wenig erfasste Tage: Durchschnitte sind wenig aussagekräftig.");
  if (to >= today) notes.push("Der laufende Tag ist in Durchschnitten und Defizit nicht enthalten.");
  const goalRate = u.goal_kg != null && u.goal_date && cur.weight.end_trend != null
    ? rnd(((cur.weight.end_trend - u.goal_kg) * 7) / Math.max(1, diffDays(to < today ? to : today, u.goal_date)), 2) : null; // nötige kg/Woche; positiv = abnehmen
  return {
    from, to, days: len, previous: { from: pFrom, to: pTo }, current: cur, prev: prev, goal_kg_per_week: goalRate,
    diff: {
      avg_kcal: sub(cur.avg_kcal, prev.avg_kcal), avg_protein: sub(cur.avg_protein, prev.avg_protein, 1), avg_deficit: sub(cur.avg_deficit, prev.avg_deficit),
      weight_change: sub(cur.weight.change, prev.weight.change, 2), training_count: cur.training.count - prev.training.count, logging_rate_pct: sub(cur.logging_rate_pct, prev.logging_rate_pct),
    },
    top_foods: top.map((t) => ({ name: t.name, count: Number(t.n), kcal: Math.round(t.kcal), protein: Math.round(t.protein),
      portion: { kcal: rnd(t.a_kcal), protein: rnd(t.a_protein, 1), carbs: rnd(t.a_carbs, 1), fat: rnd(t.a_fat, 1), fiber: rnd(t.a_fiber, 1), sugar: rnd(t.a_sugar, 1) } })),
    by_hour: hours.map((x) => ({ hour: Number(x.h), kcal: Math.round(x.kcal), pct: total ? Math.round((x.kcal / total) * 100) : 0 })),
    daily: rows, notes,
  };
}

// ---------- CSV ----------
// Excel (de): Semikolon, Dezimalkomma, UTF-8 mit BOM. Zellen, die mit = + - @ Tab oder CR beginnen, werden entschärft (CSV-Injection).
const guard = (s: string) => (/^[=+\-@\t\r]/.test(s) ? "'" + s : s);
const cell = (v: unknown) => {
  if (v == null) return "";
  if (typeof v === "number") return String(v).replace(".", ",");
  const s = guard(String(v));
  return /[;"\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csv = (head: string[], rows: unknown[][]) => "\ufeff" + [head, ...rows].map((r) => r.map(cell).join(";")).join("\r\n") + "\r\n";

export async function exportCsv(u: User, from: string, to: string, kind: "days" | "meals") {
  if (from > to) throw new Error("Das Startdatum liegt nach dem Enddatum");
  if (diffDays(from, to) + 1 > MAX_DAYS) throw new Error(`Maximal ${MAX_DAYS} Tage pro Export`);
  if (kind === "meals") {
    const r = await all<any>("SELECT day,time,category,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt,source FROM meals WHERE user_id=$1 AND day BETWEEN $2 AND $3 ORDER BY day,time,id", [u.id, from, to]);
    return csv(["Datum", "Zeit", "Kategorie", "Bezeichnung", "kcal", "Protein g", "Kohlenhydrate g", "Fett g", "Ballaststoffe g", "Zucker g", "Ges. Fett g", "Salz g", "Quelle"], r.map((m) => [m.day, m.time, m.category, m.name, m.kcal, m.protein, m.carbs, m.fat, m.fiber, m.sugar, m.sat_fat, m.salt, m.source]));
  }
  const rows = await series(u, from, to);
  return csv(["Datum", "Gewicht kg", "Trend kg", "kcal", "Protein g", "Kohlenhydrate g", "Fett g", "Ballaststoffe g", "Zucker g", "Wasser ml", "Training kcal", "Verbrauch kcal", "Budget kcal", "Defizit kcal"],
    rows.map((r) => [r.day, r.weight, r.trend, r.kcal, r.protein, r.carbs, r.fat, r.fiber, r.sugar, r.water, r.burned, r.tdee, r.budget, r.deficit]));
}
