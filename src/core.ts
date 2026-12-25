// Domänenlogik: von REST-API und MCP-Server gemeinsam genutzt.
import { z } from "zod";
import { get, all, execute } from "./db.ts";
import { auditMutation, type Actor } from "./audit.ts";

export class UserError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
const defaultActor = (source: "pwa" | "mcp" | "system" = "pwa"): Actor => ({
  actorType: source === "mcp" ? "claude" : "user",
  actorName: source === "mcp" ? "Claude" : "Anwender",
  source,
});

export type User = {
  id: number; email: string; tz: string; sex: string | null; height_cm: number | null;
  birth_year: number | null; activity_factor: number; goal_kg: number | null; goal_date: string | null;
  protein_per_kg: number; fat_pct: number; water_goal_ml: number; fiber_goal_g: number; salt_goal_g: number; tour_state: string | null;
};
type Row = Record<string, any>;

export const getUser = (id: number) =>
  get<User>("SELECT id,email,tz,sex,height_cm,birth_year,activity_factor,goal_kg,goal_date,protein_per_kg,fat_pct,water_goal_ml,fiber_goal_g,salt_goal_g,tour_state FROM users WHERE id=$1", [id]);

// ---------- Zeit ----------
export const validTz = (tz: string) => { try { new Intl.DateTimeFormat("en", { timeZone: tz }); return true; } catch { return false; } };
export function nowIn(tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" })
    .formatToParts(new Date()).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
export const addDays = (d: string, n: number) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
export const diffDays = (a: string, b: string) => Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 864e5);
const rnd = (n: number | null | undefined, d = 0) => (n == null || !isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);

// ---------- Schemas ----------
export const D = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format YYYY-MM-DD").refine((s) => !isNaN(Date.parse(s)), "ungültiges Datum");
export const T = z.string().regex(/^\d{2}:\d{2}$/, "Format HH:MM");
const n = (max: number) => z.number().min(0).max(max);
const mealSrc = z.enum(["user_exact", "llm_estimate", "barcode"]).default("llm_estimate");
const actSrc = z.enum(["user_exact", "llm_estimate", "apple_health"]).default("llm_estimate");
const when = { day: D.optional(), time: T.optional() };
// Kategorien: feste vier, vorbelegt nach Uhrzeit (Frühstück 04:00–10:29, Mittag 10:30–14:29, Abend 17:00–21:29, sonst Snack)
export const CATEGORIES = ["fruehstueck", "mittag", "abend", "snack"] as const;
export const CATEGORY_LABEL: Record<(typeof CATEGORIES)[number], string> = { fruehstueck: "Frühstück", mittag: "Mittagessen", abend: "Abendessen", snack: "Snacks" };
export const categoryFor = (time: string): (typeof CATEGORIES)[number] => (time >= "04:00" && time < "10:30" ? "fruehstueck" : time >= "10:30" && time < "14:30" ? "mittag" : time >= "17:00" && time < "21:30" ? "abend" : "snack");
export const Meal = z.object({ ...when, name: z.string().min(1).max(200), kcal: n(10000), protein: n(1000).default(0), carbs: n(2000).default(0), fat: n(1000).default(0), fiber: n(500).optional(), sugar: n(1000).optional(), sat_fat: n(500).optional(), salt: n(100).optional(), category: z.enum(CATEGORIES).optional(), source: mealSrc, note: z.string().max(500).optional() });
export const Activity = z.object({ ...when, name: z.string().min(1).max(200), minutes: n(1440).optional(), kcal: n(10000), source: actSrc });
export const Weight = z.object({ ...when, kg: z.number().min(20).max(400) });
export const Water = z.object({ ...when, ml: z.number().min(1).max(5000) });
export const SITES = ["taille", "huefte", "brust", "oberarm", "oberschenkel"] as const;
export const SITE_LABEL: Record<(typeof SITES)[number], string> = { taille: "Taille", huefte: "Hüfte", brust: "Brust", oberarm: "Oberarm", oberschenkel: "Oberschenkel" };
export const Measure = z.object({ ...when, site: z.enum(SITES), cm: z.number().min(5).max(300) });
export const SCHEMAS = { meal: Meal, activity: Activity, weight: Weight, water: Water, measure: Measure };
const LABEL = { meal: "Mahlzeit", activity: "Aktivität", weight: "Gewicht", water: "Wasser", measure: "Körpermaß" } as const;
export const Profile = z.object({
  tz: z.string().refine(validTz, "unbekannte Zeitzone").optional(),
  sex: z.enum(["m", "f"]).optional(),
  height_cm: z.number().min(100).max(250).optional(),
  birth_year: z.number().int().min(1900).max(2020).optional(),
  activity_factor: z.number().min(1).max(2).optional(),
  goal_kg: z.number().min(30).max(300).nullable().optional(),
  goal_date: D.nullable().optional(),
  protein_per_kg: z.number().min(0.5).max(4).optional(),
  fat_pct: z.number().min(10).max(60).optional(),
  water_goal_ml: z.number().min(500).max(10000).optional(),
  fiber_goal_g: z.number().min(5).max(100).optional(),
  salt_goal_g: z.number().min(1).max(30).optional(),
});

// ---------- Einträge ----------
export const TBL = {
  meal: { t: "meals", f: ["day", "time", "name", "kcal", "protein", "carbs", "fat", "fiber", "sugar", "sat_fat", "salt", "category", "source", "note"] },
  activity: { t: "activities", f: ["day", "time", "name", "minutes", "kcal", "source"] },
  weight: { t: "weights", f: ["day", "time", "kg"] },
  water: { t: "water", f: ["day", "time", "ml"] },
  measure: { t: "measurements", f: ["day", "time", "site", "cm"] },
} as const;
export type Kind = keyof typeof TBL;
export const isKind = (k: string): k is Kind => Object.hasOwn(TBL, k);

export async function addEntry(u: User, kind: Kind, input: unknown, via: string, actor?: Actor) {
  const d = SCHEMAS[kind].parse(input) as Row;
  const now = nowIn(u.tz);
  d.time ??= !d.day || d.day === now.day ? now.time : "12:00";
  d.day ??= now.day;
  if (kind === "meal") d.category ??= categoryFor(d.time);
  const { t, f } = TBL[kind];
  const cols = f.filter((k) => d[k] !== undefined);
  const placeholders = cols.map((_, i) => `$${i + 3}`).join(",");
  let inserted: Row | undefined;
  await auditMutation({
    userId: u.id,
    actor: actor ?? defaultActor(via === "mcp" ? "mcp" : "pwa"),
    action: "create",
    entityType: kind,
    summary: `${LABEL[kind]} angelegt: ${d.name ?? d.kg ?? d.ml ?? (d.site ? SITE_LABEL[d.site as keyof typeof SITE_LABEL] + " " + d.cm + " cm" : "")}`,
    before: null,
    after: null,
    mutate: async (client) => {
      const r = await client.query(`INSERT INTO ${t}(user_id,via,${cols.join(",")}) VALUES($1,$2,${placeholders}) RETURNING *`,
        [u.id, via, ...cols.map((k) => d[k])]);
      inserted = { kind, id: r.rows[0].id, ...Object.fromEntries(cols.map((k) => [k,d[k]])) };
    },
    afterFromMutation: () => inserted,
    entityIdFromMutation: () => inserted?.id,
  });
  return inserted!;
}
export async function updateEntry(u: User, kind: Kind, id: number, changes: Row, actor?: Actor) {
  const { t, f } = TBL[kind];
  const parsed = SCHEMAS[kind].partial().parse(changes) as Row;
  const cols = Object.keys(changes).filter((k) => (f as readonly string[]).includes(k) && parsed[k] !== undefined);
  if (!cols.length) throw new Error("Keine gültigen Felder zum Ändern");
  const set = cols.map((c, i) => `${c}=$${i + 1}`).join(",");
  let before: Row | undefined, after: Row | undefined;
  await auditMutation({
    userId: u.id, actor: actor ?? defaultActor("pwa"), action: "update", entityType: kind, entityId: id,
    summary: `${LABEL[kind]} geändert`,
    before: null, after: null,
    mutate: async (client) => {
      const old = (await client.query(`SELECT * FROM ${t} WHERE id=$1 AND user_id=$2`, [id,u.id])).rows[0];
      if (!old) throw new Error("Eintrag nicht gefunden");
      before = { kind,id,...Object.fromEntries(f.map((c)=>[c,old[c]])) };
      const r = await client.query(`UPDATE ${t} SET ${set} WHERE id=$${cols.length+1} AND user_id=$${cols.length+2}`,
        [...cols.map((c)=>parsed[c]),id,u.id]);
      if (!r.rowCount) throw new Error("Eintrag nicht gefunden");
      const row = (await client.query(`SELECT * FROM ${t} WHERE id=$1 AND user_id=$2`, [id,u.id])).rows[0];
      after = { kind,id,...Object.fromEntries(f.map((c)=>[c,row[c]])) };
    },
    beforeFromMutation: () => before, afterFromMutation: () => after,
  });
  return { kind, id, updated: cols };
}
export async function deleteEntry(u: User, kind: Kind, id: number, actor?: Actor) {
  const { t, f } = TBL[kind];
  let before: Row | undefined;
  const audit_id = await auditMutation({
    userId: u.id, actor: actor ?? defaultActor("pwa"), action: "delete", entityType: kind, entityId: id,
    summary: `${LABEL[kind]} gelöscht`,
    before: null, after: null,
    mutate: async (client) => {
      const row = (await client.query(`SELECT * FROM ${t} WHERE id=$1 AND user_id=$2`, [id,u.id])).rows[0];
      if (!row) throw new Error("Eintrag nicht gefunden");
      before = { kind,id,...Object.fromEntries(f.map((c)=>[c,row[c]])) };
      await client.query(`DELETE FROM ${t} WHERE id=$1 AND user_id=$2`, [id,u.id]);
    },
    beforeFromMutation: () => before,
  });
  return { kind, id, deleted: true, audit_id: Number(audit_id) };
}
export async function updateProfile(u: User, input: unknown, actor?: Actor) {
  const p = Profile.parse(input) as Row;
  const cols = Object.keys(p).filter((k) => p[k] !== undefined);
  if (!cols.length) return (await getUser(u.id))!;
  let before: Row | undefined, after: Row | undefined;
  await auditMutation({
    userId:u.id, actor:actor ?? defaultActor("pwa"), action:"update", entityType:"profile",
    summary:"Profil oder Ziel geändert", before:null, after:null,
    mutate:async(client)=>{
      const old=(await client.query("SELECT * FROM users WHERE id=$1",[u.id])).rows[0];
      before=Object.fromEntries(cols.map((c)=>[c,old[c]]));
      const set=cols.map((c,i)=>`${c}=$${i+1}`).join(",");
      await client.query(`UPDATE users SET ${set} WHERE id=$${cols.length+1}`,[...cols.map((c)=>p[c]),u.id]);
      const row=(await client.query("SELECT * FROM users WHERE id=$1",[u.id])).rows[0];
      after=Object.fromEntries(cols.map((c)=>[c,row[c]]));
    },
    beforeFromMutation:()=>before, afterFromMutation:()=>after,
  });
  return (await getUser(u.id))!;
}

// ---------- Berechnungen ----------
// Grundumsatz nach Mifflin-St Jeor
export function bmrFor(u: User, kg: number | null, day: string) {
  if (!kg || !u.height_cm || !u.birth_year || !u.sex) return null;
  return 10 * kg + 6.25 * u.height_cm - 5 * (Number(day.slice(0, 4)) - u.birth_year) + (u.sex === "m" ? 5 : -161);
}
// Gewichtstrend: exponentiell geglättet (Tage ohne Messung halten den Trend, Lücken erhöhen das Gewicht der nächsten Messung)
async function trend(u: User, to: string) {
  const rows = await all<{ day: string; kg: number }>("SELECT day, AVG(kg)::float kg FROM weights WHERE user_id=$1 AND day<=$2 GROUP BY day ORDER BY day", [u.id, to]);
  const out = new Map<string, { w: number | null; t: number }>();
  if (!rows.length) return { out, at: (_d: string) => null as number | null };
  const raw = new Map(rows.map((r) => [r.day, r.kg]));
  const start = rows[0].day;
  let t = rows[0].kg, last = start;
  for (let d = start, i = 0; d <= to && i < 4000; d = addDays(d, 1), i++) {
    const w = raw.get(d) ?? null;
    if (w !== null) { if (d !== start) t += (1 - 0.8 ** Math.max(1, diffDays(last, d))) * (w - t); last = d; }
    out.set(d, { w, t });
  }
  const first = out.get(start)!.t, final = [...out.values()].at(-1)!.t;
  return { out, at: (d: string) => out.get(d)?.t ?? (d < start ? first : final) };
}
// Zielplanung: nötiges Tagesdefizit aus Trendgewicht, Zielgewicht und Zieldatum (7.700 kcal ≈ 1 kg, grobe Näherung)
function goalPlan(u: User, kg: number | null, day: string, base: number | null) {
  const empty = { target_kcal: null, protein_g: null, carbs_g: null, fat_g: null, required_deficit_kcal: null, kg_per_week: null, days_left: null, warnings: [] as string[] };
  if (kg == null || base == null) return empty;
  const warnings: string[] = [];
  let daily = 0, daysLeft: number | null = null;
  if (u.goal_kg != null && u.goal_date) {
    daysLeft = diffDays(day, u.goal_date);
    if (daysLeft > 0) daily = ((kg - u.goal_kg) * 7700) / daysLeft;
    else warnings.push("Das Zieldatum ist erreicht oder vorbei: Kalorienziel = Erhaltung.");
  }
  const target = Math.round(base - daily);
  if (daily > 1000) warnings.push("Das nötige Defizit liegt über 1.000 kcal pro Tag. Das ist sehr aggressiv: Zieldatum später setzen oder Zielgewicht anpassen.");
  if (target < 1200) warnings.push("Das Kalorienziel liegt unter 1.200 kcal. Bitte Ziel überdenken und ggf. ärztlich beraten lassen.");
  const protein = u.protein_per_kg * kg, fat = ((u.fat_pct / 100) * target) / 9;
  return { target_kcal: target, protein_g: Math.round(protein), fat_g: Math.round(fat), carbs_g: Math.max(0, Math.round((target - protein * 4 - fat * 9) / 4)),
    required_deficit_kcal: Math.round(daily), kg_per_week: rnd((daily * 7) / 7700, 2), days_left: daysLeft, warnings };
}

const strip = (kind: Kind, x: Row) => { const { user_id, ...rest } = x; return { kind, ...rest }; };
export async function daySummary(u: User, day?: string) {
  const now = nowIn(u.tz);
  day ??= now.day;
  const q = (t: string) => all<Row>(`SELECT * FROM ${t} WHERE user_id=$1 AND day=$2 ORDER BY time,id`, [u.id, day]);
  const meals = await all<Row>("SELECT m.*, EXISTS(SELECT 1 FROM favorites f WHERE f.user_id=m.user_id AND LOWER(f.name)=LOWER(m.name)) AS is_fav FROM meals m WHERE m.user_id=$1 AND m.day=$2 ORDER BY m.time,m.id", [u.id, day]);
  const acts = await q("activities"), wts = await q("weights"), waters = await q("water");
  const sum = (a: Row[], k: string) => a.reduce((s, x) => s + (x[k] ?? 0), 0);
  const eaten = { kcal: rnd(sum(meals, "kcal"))!, protein: rnd(sum(meals, "protein"), 1)!, carbs: rnd(sum(meals, "carbs"), 1)!, fat: rnd(sum(meals, "fat"), 1)!, fiber: rnd(sum(meals, "fiber"), 1)!, sugar: rnd(sum(meals, "sugar"), 1)!, sat_fat: rnd(sum(meals, "sat_fat"), 1)!, salt: rnd(sum(meals, "salt"), 1)! };
  const burned = rnd(sum(acts, "kcal"))!;
  const tr = await trend(u, day);
  const kg = tr.at(day);
  const bmr = bmrFor(u, kg, day);
  const base = bmr == null ? null : bmr * u.activity_factor;
  const plan = goalPlan(u, kg, day, base);
  const budget = plan.target_kcal == null ? null : plan.target_kcal + burned;
  return {
    day, today: now, weight_kg: wts.length ? wts.at(-1)!.kg : null, trend_kg: rnd(kg, 1),
    eaten, water_ml: rnd(sum(waters, "ml"))!, water_goal_ml: u.water_goal_ml, fiber_goal_g: u.fiber_goal_g, salt_goal_g: u.salt_goal_g, sat_fat_max_g: plan.target_kcal == null ? null : Math.round((plan.target_kcal * 0.1) / 9),
    salt_known: meals.length ? Math.round((100 * meals.filter((x) => x.salt != null).length) / meals.length) : null, burned_kcal: burned, bmr: rnd(bmr), tdee: base == null ? null : Math.round(base + burned),
    deficit_kcal: base == null || !meals.length ? null : Math.round(base + burned - eaten.kcal), // nur an Tagen mit Mahlzeiten
    budget_kcal: budget, remaining_kcal: budget == null ? null : budget - eaten.kcal, plan,
    meals: meals.map((x) => strip("meal", x)), activities: acts.map((x) => strip("activity", x)), weights: wts.map((x) => strip("weight", x)), waters: waters.map((x) => strip("water", x)),
  };
}
export async function brief(u: User, day: string) {
  const { meals, activities, weights, waters, today, ...b } = await daySummary(u, day);
  return b;
}

// Tagesreihe für das Diagramm. Defizit = Verbrauch (Grundumsatz × Alltagsfaktor + Training) − Aufnahme.
export async function series(u: User, from: string, to: string) {
  if (diffDays(from, to) > 800) from = addDays(to, -800);
  const tr = await trend(u, to);
  const agg = async (sql: string) => new Map((await all<Row>(sql, [u.id, from, to])).map((r) => [r.day, r]));
  const meals = await agg("SELECT day, SUM(kcal)::float kcal, SUM(protein)::float protein, SUM(carbs)::float carbs, SUM(fat)::float fat, SUM(fiber)::float fiber, SUM(sugar)::float sugar, SUM(sat_fat)::float sat_fat, SUM(salt)::float salt FROM meals WHERE user_id=$1 AND day BETWEEN $2 AND $3 GROUP BY day");
  const acts = await agg("SELECT day, SUM(kcal)::float kcal FROM activities WHERE user_id=$1 AND day BETWEEN $2 AND $3 GROUP BY day");
  const waters = await agg("SELECT day, SUM(ml)::float ml FROM water WHERE user_id=$1 AND day BETWEEN $2 AND $3 GROUP BY day");
  const rows = []; let cum = 0, cumT = 0; const today = nowIn(u.tz).day;
  for (let d = from; d <= to; d = addDays(d, 1)) {
    const m = meals.get(d), burned = acts.get(d)?.kcal ?? 0, o = tr.out.get(d);
    const kg = tr.at(d), b = bmrFor(u, kg, d), base = b == null ? null : b * u.activity_factor, tdee = base == null ? null : base + burned;
    const plan = goalPlan(u, kg, d, base), target = plan.target_kcal, budget = target == null ? null : target + burned;
    // Soll-Defizit: nötiges Tagesdefizit fürs Zieldatum, gerechnet mit dem Trendgewicht dieses Tages (nur mit Zielgewicht und Zieldatum in der Zukunft)
    const soll = u.goal_kg != null && u.goal_date && plan.days_left != null && plan.days_left > 0 ? plan.required_deficit_kcal : null;
    const deficit = m && tdee != null && d !== today ? tdee - m.kcal : null; // der laufende Tag zählt nicht, sein Defizit wäre unvollständig
    if (deficit != null) { cum += deficit; if (soll != null) cumT += soll; }
    rows.push({ day: d, weight: rnd(o?.w, 1), trend: rnd(o?.t, 2), kcal: rnd(m?.kcal), protein: rnd(m?.protein, 1), carbs: rnd(m?.carbs, 1), fat: rnd(m?.fat, 1), fiber: rnd(m?.fiber, 1), sugar: rnd(m?.sugar, 1), sat_fat: rnd(m?.sat_fat, 1), salt: rnd(m?.salt, 1), water: rnd(waters.get(d)?.ml),
      burned: burned ? rnd(burned) : null, tdee: rnd(tdee), budget: rnd(budget), deficit: rnd(deficit), cum_deficit: Math.round(cum), target_deficit: soll, cum_target: soll != null || cumT !== 0 ? Math.round(cumT) : null });
  }
  return rows;
}

export async function progress(u: User, days = 30) {
  const today = nowIn(u.tz).day;
  const rows = await series(u, addDays(today, -(days - 1)), today);
  const tracked = rows.slice(-7).filter((r) => r.deficit != null);
  const avg7 = tracked.length ? tracked.reduce((s, r) => s + r.deficit!, 0) / tracked.length : null;
  const tr = rows.filter((r) => r.trend != null), first = tr[0], last = tr.at(-1);
  const missing = (["sex", "height_cm", "birth_year"] as const).filter((k) => u[k] == null);
  return {
    today, window_days: days, trend_kg: rnd(last?.trend, 1), trend_change_kg: first && last ? rnd(last.trend! - first.trend!, 2) : null,
    avg_deficit_7d: rnd(avg7), tracked_days_7d: tracked.length, implied_kg_per_week: avg7 == null ? null : rnd((avg7 * 7) / 7700, 2),
    goal: { goal_kg: u.goal_kg, goal_date: u.goal_date, ...(await daySummary(u, today)).plan },
    profile: { tz: u.tz, sex: u.sex, height_cm: u.height_cm, birth_year: u.birth_year, activity_factor: u.activity_factor, protein_per_kg: u.protein_per_kg, fat_pct: u.fat_pct },
    forecast: await forecast(u), missing_profile_fields: missing, has_weight: !!last,
  };
}

// ---------- Prognose zum Zielgewicht ----------
// Basis: Ø Defizit der letzten 14 abgeschlossenen Tage mit Mahlzeiten (der laufende Tag zählt nicht), 7.700 kcal ≈ 1 kg.
export async function forecast(u: User) {
  const today = nowIn(u.tz).day;
  const tr = await trend(u, today);
  const kgNow = tr.at(today);
  const first = await get<{ kg: number }>("SELECT kg FROM weights WHERE user_id=$1 ORDER BY day,time LIMIT 1", [u.id]);
  const out: Row = { status: "ok", goal_kg: u.goal_kg, goal_date: u.goal_date, trend_kg: rnd(kgNow, 1), start_kg: first?.kg ?? null };
  if (kgNow == null || u.goal_kg == null) return { ...out, status: "no_goal" };
  const rows = (await series(u, addDays(today, -14), addDays(today, -1))).filter((r) => r.deficit != null);
  if (rows.length < 3) return { ...out, status: "too_little_data", tracked_days: rows.length };
  const avg = rows.reduce((s, r) => s + r.deficit!, 0) / rows.length, delta = kgNow - u.goal_kg; // delta > 0: abnehmen
  Object.assign(out, { avg_deficit: Math.round(avg), kg_per_week: rnd((avg * 7) / 7700, 2), tracked_days: rows.length });
  if (out.start_kg != null && out.start_kg !== u.goal_kg) out.progress_pct = Math.round(Math.min(100, Math.max(0, ((out.start_kg - kgNow) / (out.start_kg - u.goal_kg)) * 100)));
  if (Math.abs(delta) < 0.2) return { ...out, status: "reached" };
  if (delta * avg <= 0) return { ...out, status: "wrong_direction" };
  const days = Math.ceil((Math.abs(delta) * 7700) / Math.abs(avg));
  if (days > 1095) return { ...out, status: "too_slow" };
  out.projected_date = addDays(today, days);
  if (u.goal_date) {
    const left = diffDays(today, u.goal_date);
    out.days_ahead = left - days;                                                    // > 0: vor dem Plan
    out.projected_kg_at_goal_date = rnd(kgNow - (avg * Math.max(left, 0)) / 7700, 1);
  }
  return out;
}

// ---------- Favoriten und häufige Mahlzeiten ----------
export const Favorite = z.object({ name: z.string().min(1).max(200), kcal: n(10000), protein: n(1000).default(0), carbs: n(2000).default(0), fat: n(1000).default(0), fiber: n(500).optional(), sugar: n(1000).optional(), sat_fat: n(500).optional(), salt: n(100).optional() });
const FAVCOLS = "id,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt,uses,last_used";
export async function saveFavorite(u: User, input: unknown, actor?: Actor) {
  const f = Favorite.parse(input);
  let before: Row | null = null, after: Row | null = null, entityId: number | undefined;
  let favoriteAction: "create" | "update" = "create";
  await auditMutation({
    userId:u.id, actor:actor ?? defaultActor("pwa"), action:"update", entityType:"favorite",
    summary:`Favorit gespeichert: ${f.name}`, before:null, after:null,
    mutate:async(client)=>{
      const existing=(await client.query("SELECT * FROM favorites WHERE user_id=$1 AND LOWER(name)=LOWER($2)",[u.id,f.name])).rows[0];
      if(existing){
        favoriteAction="update";
        before={...existing};
        await client.query("UPDATE favorites SET name=$1,kcal=$2,protein=$3,carbs=$4,fat=$5,fiber=$6,sugar=$7,sat_fat=$8,salt=$9 WHERE id=$10",
          [f.name,f.kcal,f.protein,f.carbs,f.fat,f.fiber??null,f.sugar??null,f.sat_fat??null,f.salt??null,existing.id]);
        after=(await client.query("SELECT * FROM favorites WHERE id=$1",[existing.id])).rows[0];
        entityId=existing.id;
      }else{
        favoriteAction="create";
        const r=await client.query("INSERT INTO favorites(user_id,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *",
          [u.id,f.name,f.kcal,f.protein,f.carbs,f.fat,f.fiber??null,f.sugar??null,f.sat_fat??null,f.salt??null]);
        after={...r.rows[0]};
        entityId=r.rows[0].id;
      }
    },
    entityIdFromMutation:()=>entityId,
    actionFromMutation:()=>favoriteAction,
    beforeFromMutation:()=>before,
    afterFromMutation:()=>after,
  });
  return await get<Row>(`SELECT ${FAVCOLS} FROM favorites WHERE user_id=$1 AND LOWER(name)=LOWER($2)`, [u.id, f.name]) as Row;
}
export const listFavorites = async (u: User) => await all<Row>(`SELECT ${FAVCOLS} FROM favorites WHERE user_id=$1 ORDER BY uses DESC, name`, [u.id]);
export async function deleteFavorite(u: User, id: number, actor?: Actor) {
  let before: Row | undefined;
  const audit_id = await auditMutation({
    userId:u.id, actor:actor ?? defaultActor("pwa"), action:"delete", entityType:"favorite", entityId:id,
    summary:"Favorit gelöscht", before:null, after:null,
    mutate:async(client)=>{
      const row=(await client.query("SELECT * FROM favorites WHERE id=$1 AND user_id=$2",[id,u.id])).rows[0];
      if(!row) throw new Error("Favorit nicht gefunden");
      before={...row};
      await client.query("DELETE FROM favorites WHERE id=$1 AND user_id=$2",[id,u.id]);
    },
    beforeFromMutation:()=>before,
  });
  return { id, deleted: true, audit_id: Number(audit_id) };
}
export async function findFavorite(u: User, name: string) {
  const exact = await get<Row>(`SELECT ${FAVCOLS} FROM favorites WHERE user_id=$1 AND LOWER(name)=LOWER($2)`, [u.id, name.trim()]);
  if (exact) return exact;
  const like = await all<Row>(`SELECT ${FAVCOLS} FROM favorites WHERE user_id=$1 AND LOWER(name) LIKE LOWER($2)`, [u.id, `%${name.trim()}%`]);
  if (like.length === 1) return like[0];
  if (like.length > 1) throw new Error(`Mehrere Favoriten passen: ${like.map((x) => x.name).join(", ")}. Bitte genauer angeben.`);
  throw new Error(`Kein Favorit "${name}" gefunden. Vorhanden: ${(await listFavorites(u)).slice(0, 10).map((x) => x.name).join(", ") || "keine"}.`);
}
export async function logFavorite(u: User, name: string, portions = 1, day?: string, time?: string, via = "mcp", actor?: Actor) {
  const f = await findFavorite(u, name), k = portions, m = (v: number | null) => (v == null ? undefined : rnd(v * k, 1));
  const added = await addEntry(u, "meal", { day, time, name: k === 1 ? f.name : `${f.name} (${k}x)`, kcal: rnd(f.kcal * k, 1), protein: m(f.protein), carbs: m(f.carbs), fat: m(f.fat), fiber: m(f.fiber), sugar: m(f.sugar), sat_fat: m(f.sat_fat), salt: m(f.salt), source: "user_exact" }, via, actor);
  await execute("UPDATE favorites SET uses=uses+1,last_used=$1 WHERE id=$2", [nowIn(u.tz).day, f.id]);
  return added;
}
// Mahlzeiten, die du in den letzten Tagen mindestens zweimal gegessen hast und die noch keine Favoriten sind (Durchschnittswerte)
export async function frequentMeals(u: User, limit = 8, sinceDays = 90) {
  return await all<Row>(`SELECT MIN(name) AS name, COUNT(*) AS times, ROUND(AVG(kcal)::numeric)::int AS kcal,
      ROUND(AVG(protein)::numeric,1)::float AS protein, ROUND(AVG(carbs)::numeric,1)::float AS carbs,
      ROUND(AVG(fat)::numeric,1)::float AS fat, ROUND(AVG(fiber)::numeric,1)::float AS fiber,
      ROUND(AVG(sugar)::numeric,1)::float AS sugar, ROUND(AVG(sat_fat)::numeric,1)::float AS sat_fat, ROUND(AVG(salt)::numeric,2)::float AS salt, MAX(day) AS last_day
    FROM meals WHERE user_id=$1 AND day>= $2 AND LOWER(name) NOT IN (SELECT LOWER(name) FROM favorites WHERE user_id=$3)
    GROUP BY LOWER(name) HAVING COUNT(*)>=2 ORDER BY times DESC, last_day DESC LIMIT $4`,
    [u.id, addDays(nowIn(u.tz).day, -sinceDays), u.id, limit]);
}
