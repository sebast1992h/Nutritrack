// Tägliches Tagesupdate per Telegram. Rein deterministisch: feste Vorlagen und Zahlen aus der Datenbank, keine KI.
// Im Text stehen nur Summen und Ampeln, nie Namen von Lebensmitteln oder Notizen (keine Formatierung, kein parse_mode).
import { z } from "zod";
import * as core from "./core.ts";
import { weekGoal } from "./coach.ts";

export const DigestConfig = z.object({
  period: z.enum(["yesterday", "today"]).default("yesterday"),
  detail: z.enum(["numbers", "light"]).default("light"),
  blocks: z.object({ kcal: z.boolean().default(true), macros: z.boolean().default(true), water_training: z.boolean().default(true), weight_week: z.boolean().default(true) }).strict().default({ kcal: true, macros: true, water_training: true, weight_week: true }),
  notify_empty: z.boolean().default(false),
}).strict();
export type DigestConfig = z.infer<typeof DigestConfig>;
export const DEFAULT_DIGEST: DigestConfig = DigestConfig.parse({});
export const parseDigestConfig = (raw: unknown): DigestConfig => { const r = DigestConfig.safeParse(raw); return r.success ? r.data : DEFAULT_DIGEST; };

export type Light = "green" | "yellow" | "red";
const ICON: Record<Light, string> = { green: "🟢", yellow: "🟡", red: "🔴" };
// Grenzen (in Tests festgenagelt): Anteil am Ziel, ab dem grün bzw. gelb gilt.
export const lightShare = (value: number, goal: number, green: number, yellow: number): Light => { const r = value / goal; return r >= green ? "green" : r >= yellow ? "yellow" : "red"; };
export const lightKcal = (eaten: number, budget: number): Light => (eaten <= budget ? "green" : eaten <= budget * 1.1 ? "yellow" : "red");
export const lightProtein = (v: number, goal: number) => lightShare(v, goal, 0.9, 0.7);
export const lightFill = (v: number, goal: number) => lightShare(v, goal, 1, 0.7);   // Wasser, Ballaststoffe

const nf = (n: number, d = 0) => n.toLocaleString("de-DE", { maximumFractionDigits: d, minimumFractionDigits: d });
const dayLabel = (day: string) => new Intl.DateTimeFormat("de-DE", { weekday: "long", day: "2-digit", month: "2-digit", timeZone: "UTC" }).format(new Date(day + "T12:00:00Z"));
const dateDe = (day: string) => day.split("-").reverse().join(".");
const MAX = 3500;

export async function buildDigest(u: core.User, cfg: DigestConfig, publicUrl = ""): Promise<{ text: string; skip: boolean; day: string }> {
  const now = core.nowIn(u.tz), day = cfg.period === "yesterday" ? core.addDays(now.day, -1) : now.day;
  const s = await core.daySummary(u, day), today = cfg.period === "today", nums = cfg.detail === "numbers";
  const head = today ? `Tagesupdate, Stand heute ${now.time.slice(0, 5)}` : `Tagesupdate für ${dayLabel(day)}`;
  const tail = publicUrl ? "\n" + publicUrl : "";
  if (!s.meals.length) return { day, skip: !cfg.notify_empty, text: `${head}\nKeine Einträge.${tail}` };
  const lines: string[] = [head], lights: string[] = [], b = cfg.blocks, e = s.eaten;
  const add = (icon: Light | null, label: string, detail: string) => { if (nums) lines.push(`${icon ? ICON[icon] + " " : ""}${detail}`); else if (icon) lights.push(`${ICON[icon]} ${label}`); };
  if (b.kcal) {
    if (s.budget_kcal != null) {
      const ic = lightKcal(e.kcal, s.budget_kcal);
      add(ic, "Kalorien", `Kalorien: ${nf(e.kcal)} von ${nf(s.budget_kcal)} kcal${s.deficit_kcal != null ? `, Defizit ${today ? "bisher " : ""}${nf(s.deficit_kcal)}` : ""}`);
    } else add(null, "Kalorien", `Kalorien: ${nf(e.kcal)} kcal`);
  }
  if (b.macros) {
    const pg = s.plan.protein_g;
    const parts = [pg ? `Protein ${nf(e.protein)} von ${nf(pg)} g` : `Protein ${nf(e.protein)} g`, `Kohlenhydrate ${nf(e.carbs)} g`, `Fett ${nf(e.fat)} g`];
    add(pg ? lightProtein(e.protein, pg) : null, "Protein", parts.join(" · "));
  }
  if (b.water_training) {
    const w = lightFill(s.water_ml, s.water_goal_ml), f = lightFill(e.fiber, s.fiber_goal_g);
    if (nums) {
      lines.push(`${ICON[w]} Wasser ${nf(s.water_ml / 1000, 1)} von ${nf(s.water_goal_ml / 1000, 1)} l · ${ICON[f]} Ballaststoffe ${nf(e.fiber)} von ${nf(s.fiber_goal_g)} g`);
      lines.push(s.activities.length ? `Training: ${s.activities.length} ${s.activities.length === 1 ? "Einheit" : "Einheiten"}, ${nf(s.burned_kcal)} kcal` : "Training: keins");
    } else lights.push(`${ICON[w]} Wasser`, `${ICON[f]} Ballaststoffe`);
  }
  if (b.weight_week) {
    if (nums && s.trend_kg != null) lines.push(`Gewichtstrend: ${nf(s.trend_kg, 1)} kg`);
    const wg = await weekGoal(u);
    const wl = wg.light as Light | null;
    if (wg.status === "ok" && wl) {
      const need = (wg as any).need_total as number;
      if (nums) lines.push(`${ICON[wl]} Wochenziel: ${need <= 0 ? "erreicht" : `noch ${nf(need)} kcal Defizit bis Sonntag`}`);
      else lights.push(`${ICON[wl]} Wochenziel`);
    }
    if (nums) { const f = await core.forecast(u); if (f.status === "ok" && f.projected_date) lines.push(`Prognose Zielgewicht: ${dateDe(f.projected_date)}`); }
  }
  if (!nums && lights.length) lines.splice(1, 0, lights.join(" · "));
  let text = lines.join("\n") + tail;
  if (text.length > MAX) text = text.slice(0, MAX - 1) + "…";
  return { day, skip: false, text };
}
