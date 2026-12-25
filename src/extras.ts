// Kopieren, Vorschläge für den Eintragsdialog, Wochenrückblick und Meilensteine. Alles deterministisch, ohne KI.
import { z } from "zod";
import { all } from "./db.ts";
import * as core from "./core.ts";
import { addDays, diffDays, nowIn, type User } from "./core.ts";
import { report } from "./report.ts";
import { newBatchId, type Actor } from "./audit.ts";

const rnd = (n: number | null | undefined, d = 0) => (n == null || !isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const nf = (n: number, d = 0) => n.toLocaleString("de-DE", { maximumFractionDigits: d, minimumFractionDigits: d });
const mondayOf = (d: string) => addDays(d, -((new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7));
const MAX_COPY = 30;

// ---------- Kopieren ("Wie gestern", Mahlzeit erneut eintragen) ----------
export const CopyBody = z.object({
  from: core.D, to: core.D.optional(), ids: z.array(z.number().int().positive()).max(MAX_COPY).optional(),
  keep_times: z.boolean().default(false),
}).strict();
export async function copyMeals(u: User, input: unknown, actorBase: Actor) {
  const b = CopyBody.parse(input), now = nowIn(u.tz), to = b.to ?? now.day;
  if (to > addDays(now.day, 1)) throw new core.UserError(400, "Das Zieldatum liegt zu weit in der Zukunft");
  const rows = await all<any>(`SELECT * FROM meals WHERE user_id=$1 AND day=$2 ${b.ids ? "AND id = ANY($3)" : ""} ORDER BY time,id LIMIT ${MAX_COPY}`, b.ids ? [u.id, b.from, b.ids] : [u.id, b.from]);
  if (!rows.length) throw new core.UserError(404, "Keine Mahlzeiten zum Kopieren gefunden");
  const batchId = newBatchId(), actor: Actor = { ...actorBase, batchId };
  const nz = <T,>(v: T | null) => (v == null ? undefined : v);
  for (const m of rows) {
    const time = b.keep_times ? m.time : to === now.day ? now.time : "12:00";
    const keepCat = b.keep_times;   // mit neuer Uhrzeit bekommt die Mahlzeit die dazu passende Kategorie
    await core.addEntry(u, "meal", { day: to, time, name: m.name, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat, fiber: nz(m.fiber), sugar: nz(m.sugar), sat_fat: nz(m.sat_fat), salt: nz(m.salt), category: keepCat ? nz(m.category) : undefined, source: m.source, note: nz(m.note) }, "pwa", actor);
  }
  return { copied: rows.length, to, batch_id: batchId };
}

// ---------- Vorschläge: gestern und "um diese Uhrzeit" ----------
export async function suggestions(u: User) {
  const now = nowIn(u.tz), mins = Number(now.time.slice(0, 2)) * 60 + Number(now.time.slice(3));
  const yesterday = addDays(now.day, -1);
  const slot = await all<any>(
    `SELECT MIN(name) name, COUNT(*)::int times, ROUND(AVG(kcal))::int kcal, ROUND(AVG(protein)::numeric,1)::float protein, ROUND(AVG(carbs)::numeric,1)::float carbs,
        ROUND(AVG(fat)::numeric,1)::float fat, ROUND(AVG(fiber)::numeric,1)::float fiber, ROUND(AVG(sugar)::numeric,1)::float sugar, ROUND(AVG(sat_fat)::numeric,1)::float sat_fat, ROUND(AVG(salt)::numeric,2)::float salt, MAX(day) last_day
     FROM meals WHERE user_id=$1 AND day>=$2 AND day<$3
       AND ABS((SUBSTR(time,1,2)::int*60 + SUBSTR(time,4,2)::int) - $4) <= 90
     GROUP BY LOWER(name) HAVING COUNT(*)>=2 ORDER BY times DESC, last_day DESC LIMIT 6`, [u.id, addDays(now.day, -60), now.day, mins]);
  const y = await all<any>("SELECT id,time,name,kcal FROM meals WHERE user_id=$1 AND day=$2 ORDER BY time,id LIMIT 12", [u.id, yesterday]);
  return { slot, yesterday: { day: yesterday, meals: y, kcal: y.reduce((s: number, m: any) => s + m.kcal, 0) } };
}

// ---------- Wochenrückblick ----------
export async function weekReview(u: User, anyDay?: string) {
  const today = nowIn(u.tz).day, from = mondayOf(anyDay ?? today), to = addDays(from, 6);
  if (from > today) throw new core.UserError(400, "Diese Woche liegt in der Zukunft");
  const r = await report(u, from, to), c = r.current;
  const base = { from, to, complete: to < today, good: [] as string[], weak: [] as string[], tip: null as string | null };
  if (c.days_done === 0) return { ...base, status: "too_early", message: "Diese Woche ist noch zu jung für einen Rückblick. Ab dem zweiten Tag gibt es erste Zahlen." };
  if (c.days_logged === 0) return { ...base, status: "no_data", message: "In dieser Woche wurden keine Mahlzeiten erfasst." };
  const good: string[] = [], weak: string[] = [], tips: string[] = [];
  const rate = c.days_logged / c.days_done;
  if (rate >= 0.85) good.push(`Du hast an ${c.days_logged} von ${c.days_done} Tagen Mahlzeiten erfasst.`);
  else if (rate < 0.6) { weak.push(`Nur an ${c.days_logged} von ${c.days_done} Tagen sind Mahlzeiten erfasst. Alle Zahlen sind nur so gut wie die Erfassung.`); tips.push("Trag Mahlzeiten direkt nach dem Essen ein oder nutze „Wie gestern“. Lieber grob als gar nicht."); }
  if (c.days_with_budget >= 3) {
    const q = c.days_in_budget / c.days_with_budget;
    if (q >= 0.7) good.push(`An ${c.days_in_budget} von ${c.days_with_budget} Tagen warst du im Kalorienbudget.`);
    else if (q <= 0.4) { weak.push(`Nur ${c.days_in_budget} von ${c.days_with_budget} Tagen lagen im Kalorienbudget.`); tips.push("Schau, an welchem Tag es am meisten drüber war, und plane dort eine Mahlzeit leichter."); }
  }
  const kgRef = c.weight.end_trend ?? c.weight.start_trend, pGoal = kgRef ? u.protein_per_kg * kgRef : null;
  if (pGoal && c.avg_protein != null) {
    const q = c.avg_protein / pGoal;
    if (q >= 0.9) good.push(`Protein im Schnitt ${nf(c.avg_protein)} g (Ziel ${nf(pGoal)} g).`);
    else if (q < 0.7) { weak.push(`Protein im Schnitt nur ${nf(c.avg_protein)} g (Ziel ${nf(pGoal)} g).`); tips.push("Baue eine proteinreiche Mahlzeit ein, zum Beispiel Quark, Eier, Hülsenfrüchte oder Fisch."); }
  }
  if (c.days_logged >= 3) {
    const wq = c.days_water_goal / c.days_logged, fq = c.days_fiber_goal / c.days_logged;
    if (wq >= 0.7) good.push(`Wasserziel an ${c.days_water_goal} von ${c.days_logged} Tagen erreicht.`);
    else if (wq < 0.4) { weak.push(`Wasserziel nur an ${c.days_water_goal} von ${c.days_logged} Tagen erreicht.`); tips.push("Stell dir zu jeder Mahlzeit ein Glas Wasser hin."); }
    if (fq >= 0.7) good.push(`Ballaststoffziel an ${c.days_fiber_goal} von ${c.days_logged} Tagen erreicht.`);
    else if (fq < 0.4) { weak.push(`Ballaststoffziel nur an ${c.days_fiber_goal} von ${c.days_logged} Tagen erreicht.`); tips.push("Mehr Gemüse, Hülsenfrüchte oder Vollkorn helfen bei den Ballaststoffen."); }
  }
  if (c.target_days >= 3 && c.avg_target_deficit && c.avg_deficit != null && c.avg_target_deficit > 0) {
    const q = c.avg_deficit / c.avg_target_deficit;
    if (q >= 0.9) good.push(`Wochenziel erreicht: Ø Defizit ${nf(c.avg_deficit)} kcal bei ${nf(c.avg_target_deficit)} kcal Soll.`);
    else if (q < 0.6) weak.push(`Unter dem Wochenziel: Ø Defizit ${nf(c.avg_deficit)} kcal, Soll ${nf(c.avg_target_deficit)} kcal.`);
  }
  const rows = await core.series(u, from, to), done = rows.filter((x) => x.day < today && x.kcal != null);
  const wkend = done.filter((x) => [0, 6].includes(new Date(x.day + "T00:00:00Z").getUTCDay())), wkday = done.filter((x) => !wkend.includes(x));
  if (wkend.length >= 1 && wkday.length >= 3) {
    const a = wkend.reduce((s, x) => s + x.kcal!, 0) / wkend.length, b = wkday.reduce((s, x) => s + x.kcal!, 0) / wkday.length;
    if (a > b * 1.15) { weak.push(`Am Wochenende im Schnitt ${nf(a - b)} kcal mehr als unter der Woche.`); tips.push("Plane für das Wochenende eine feste Mahlzeit mit Kalorienobergrenze, dann bleibt der Rest flexibel."); }
  }
  // Salz und gesättigte Fette: nur beurteilen, wenn mindestens 70 % der Mahlzeiten der Woche den Wert haben (sonst wäre die Summe zu klein und das Lob falsch)
  const cov = (await all<{ n: number; s: number; f: number }>("SELECT COUNT(*)::int n, COUNT(salt)::int s, COUNT(sat_fat)::int f FROM meals WHERE user_id=$1 AND day BETWEEN $2 AND $3", [u.id, from, to]))[0];
  if (c.days_logged >= 3 && cov.n > 0) {
    const sDays = done.filter((x) => x.salt != null);
    if (cov.s / cov.n >= 0.7 && sDays.length >= 3) {
      const avg = sDays.reduce((s, x) => s + x.salt!, 0) / sDays.length;
      if (avg <= u.salt_goal_g) good.push(`Salz im Schnitt ${nf(avg, 1)} g pro Tag (Ziel höchstens ${nf(u.salt_goal_g, 1)} g).`);
      else if (avg > u.salt_goal_g * 1.2) { weak.push(`Salz im Schnitt ${nf(avg, 1)} g pro Tag (Ziel höchstens ${nf(u.salt_goal_g, 1)} g).`); tips.push("Viel Salz steckt in Brot, Wurst, Käse und Fertiggerichten. Ein Austausch pro Tag bringt schon etwas."); }
    }
    const fDays = done.filter((x) => x.sat_fat != null && x.kcal != null);
    if (cov.f / cov.n >= 0.7 && fDays.length >= 3) {
      const avg = fDays.reduce((s, x) => s + x.sat_fat!, 0) / fDays.length, kcal = fDays.reduce((s, x) => s + x.kcal!, 0) / fDays.length, max = (kcal * 0.1) / 9;
      if (avg <= max) good.push(`Gesättigte Fette im Schnitt ${nf(avg, 1)} g (höchstens ${nf(max, 0)} g, das sind 10 % der Energie).`);
      else if (avg > max * 1.2) { weak.push(`Gesättigte Fette im Schnitt ${nf(avg, 1)} g (höchstens ${nf(max, 0)} g, das sind 10 % der Energie).`); tips.push("Gesättigte Fette stecken vor allem in Wurst, Butter, Sahne und Käse. Pflanzenöle und Nüsse sind eine Alternative."); }
    }
  }
  const over = done.filter((x) => x.budget != null).map((x) => ({ x, d: x.kcal! - (x.budget as number) })).sort((p, q) => q.d - p.d)[0];
  const best = done.filter((x) => x.deficit != null).sort((p, q) => (q.deficit as number) - (p.deficit as number))[0];
  if (c.weight.per_week != null && u.goal_kg != null && c.weight.end_trend != null) {
    const toward = (c.weight.end_trend - u.goal_kg) * c.weight.per_week < 0;
    if (toward) good.push(`Dein Gewichtstrend bewegt sich in Richtung Ziel (${c.weight.per_week > 0 ? "+" : "−"}${nf(Math.abs(c.weight.per_week), 2)} kg pro Woche).`);
    else if (Math.abs(c.weight.per_week) >= 0.1) weak.push("Dein Gewichtstrend bewegt sich gerade nicht in Richtung Ziel.");
  }
  return { ...base, status: "ok", good, weak, tip: tips[0] ?? (weak.length ? null : "Weiter so. Halte deinen Rhythmus bei."),
    best_day: best && best.deficit! > 0 ? { day: best.day, deficit: best.deficit } : null, over_day: over && over.d > 0 ? { day: over.x.day, over_kcal: Math.round(over.d) } : null,
    stats: { days_logged: c.days_logged, days_done: c.days_done, avg_kcal: c.avg_kcal, avg_protein: c.avg_protein } };
}

// ---------- Meilensteine ----------
export type Milestone = { id: string; kind: "weight" | "measure" | "week_goal" | "protein"; date: string; title: string };
const COUNTS = [1, 4, 8, 12, 26, 52];
export async function milestones(u: User) {
  const today = nowIn(u.tz).day, out: Milestone[] = [];
  const first = (await all<{ d: string | null }>(`SELECT LEAST((SELECT MIN(day) FROM weights WHERE user_id=$1),(SELECT MIN(day) FROM meals WHERE user_id=$1)) d`, [u.id]))[0]?.d;
  if (first) {
    const from = diffDays(first, today) > 790 ? addDays(today, -790) : first, rows = await core.series(u, from, today);
    // Gewicht (Trend, nicht einzelne Wiegungen)
    const w0 = (await all<{ kg: number }>("SELECT kg FROM weights WHERE user_id=$1 ORDER BY day,time,id LIMIT 1", [u.id]))[0]?.kg;
    if (w0 != null) {
      const dir = u.goal_kg != null && u.goal_kg > w0 ? -1 : 1;                    // 1 = abnehmen, -1 = zunehmen
      const tr = rows.filter((r) => r.trend != null) as (typeof rows[number] & { trend: number })[];
      for (let k = 1; k <= 60; k++) { const hit = tr.find((r) => (w0 - r.trend) * dir >= k); if (!hit) break; out.push({ id: "w" + k, kind: "weight", date: hit.day, title: `${k} kg ${dir > 0 ? "weniger" : "mehr"} als zum Start (Trend)` }); }
      if (u.goal_kg != null) { const hit = tr.find((r) => (r.trend - u.goal_kg!) * dir <= 0); if (hit && Math.abs(w0 - u.goal_kg) >= 0.5) out.push({ id: "goal", kind: "weight", date: hit.day, title: `Zielgewicht ${nf(u.goal_kg, 1)} kg erreicht` }); }
    }
    // Wochen: Wochenziel und Protein, nur abgeschlossene Wochen mit mindestens 4 erfassten Tagen
    const weeks = new Map<string, typeof rows>();
    for (const r of rows) { const m = mondayOf(r.day); if (addDays(m, 6) >= today) continue; if (m < from) continue; (weeks.get(m) ?? weeks.set(m, []).get(m)!).push(r); }
    let g = 0, p = 0; const gHit = new Set<number>(), pHit = new Set<number>();
    for (const [m, rs] of [...weeks].sort(([a], [b]) => (a < b ? -1 : 1))) {
      const sun = addDays(m, 6), logged = rs.filter((r) => r.kcal != null);
      if (logged.length < 4) continue;
      const both = rs.filter((r) => r.deficit != null && r.target_deficit != null && r.target_deficit > 0);
      if (both.length >= 4 && both.reduce((s, r) => s + (r.deficit as number), 0) / both.reduce((s, r) => s + (r.target_deficit as number), 0) >= 0.9) { g++; if (COUNTS.includes(g) && !gHit.has(g)) { gHit.add(g); out.push({ id: "g" + g, kind: "week_goal", date: sun, title: g === 1 ? "Erste Woche mit erreichtem Wochenziel" : `${g} Wochen mit erreichtem Wochenziel` }); } }
      const kg = [...rs].reverse().find((r) => r.trend != null)?.trend;
      if (kg && logged.reduce((s, r) => s + (r.protein ?? 0), 0) / logged.length >= 0.9 * u.protein_per_kg * kg) { p++; if (COUNTS.includes(p) && !pHit.has(p)) { pHit.add(p); out.push({ id: "p" + p, kind: "protein", date: sun, title: p === 1 ? "Erste Woche mit Proteinziel (90 %)" : `${p} Wochen mit Proteinziel (90 %)` }); } }
    }
  }
  // Maße: Taille und Hüfte minus, übrige Stellen beliebige Veränderung, jeweils in vollen cm gegenüber der ersten Messung
  const ms = await all<{ site: string; day: string; time: string; cm: number }>("SELECT site,day,time,cm FROM measurements WHERE user_id=$1 ORDER BY day,time,id", [u.id]);
  for (const site of core.SITES) {
    const list = ms.filter((x) => x.site === site); if (list.length < 2) continue;
    const c0 = list[0].cm, loss = site === "taille" || site === "huefte", label = core.SITE_LABEL[site];
    const seen = new Set<number>();
    for (const x of list.slice(1)) {
      const d = loss ? c0 - x.cm : Math.abs(c0 - x.cm), k = Math.floor(d + 1e-9);
      for (let i = 1; i <= Math.min(k, 40); i++) if (!seen.has(i)) { seen.add(i); out.push({ id: `m-${site}-${i}`, kind: "measure", date: x.day, title: loss ? `${label}: ${i} cm weniger als bei der ersten Messung` : `${label}: ${i} cm ${x.cm > c0 ? "mehr" : "weniger"} als bei der ersten Messung` }); }
    }
  }
  out.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : a.id < b.id ? -1 : 1));
  return { milestones: out, recent: out.filter((m) => diffDays(m.date, today) <= 7).map((m) => m.id) };
}

// Körpermaße: letzter Wert und Änderung je Stelle
export async function measureOverview(u: User) {
  const ms = await all<{ id: number; site: string; day: string; time: string; cm: number }>("SELECT id,site,day,time,cm FROM measurements WHERE user_id=$1 ORDER BY day,time,id", [u.id]);
  return core.SITES.map((site) => {
    const l = ms.filter((x) => x.site === site), last = l.at(-1), first = l[0];
    return { site, label: core.SITE_LABEL[site], last: last ? { id: last.id, day: last.day, cm: last.cm } : null, change_since_first: last && first && l.length > 1 ? rnd(last.cm - first.cm, 1) : null,
      history: l.slice(-24).map((x) => ({ id: x.id, day: x.day, cm: x.cm })) };
  });
}
