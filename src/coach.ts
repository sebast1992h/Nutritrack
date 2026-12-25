// Wochenziel (Ampel) und Abgleich des Alltagsfaktors mit dem tatsächlichen Gewichtsverlauf.
import { type User, series, daySummary, nowIn, addDays, diffDays } from "./core.ts";
import { get, execute } from "./db.ts";

const rnd = (n: number | null | undefined, d = 0) => (n == null || !isFinite(n) ? null : Math.round(n * 10 ** d) / 10 ** d);
const mean = (a: number[]) => (a.length ? a.reduce((s, x) => s + x, 0) / a.length : null);

// ---------- Wochenziel ----------
export async function weekGoal(u: User) {
  const today = nowIn(u.tz).day;
  const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7, from = addDays(today, -dow), to = addDays(from, 6);
  const base = { week_from: from, week_to: to, light: null as null | "green" | "yellow" | "red" };
  const plan = (await daySummary(u, today)).plan;
  const T = u.goal_kg != null && u.goal_date && plan.days_left != null && plan.days_left > 0 ? plan.required_deficit_kcal : null;
  if (T == null) return { ...base, status: "no_goal", message: "Setze im Tab Ziel ein Zielgewicht und ein Zieldatum in der Zukunft, dann erscheint hier das Wochenziel." };
  if (T <= 0) return { ...base, status: "no_deficit_needed", target_per_day: T, message: "Für dein Ziel ist kein Defizit nötig." };
  const rows = (await series(u, from, to)).filter((r) => r.deficit != null);
  const actual = rows.reduce((s, r) => s + (r.deficit as number), 0);
  const remaining = diffDays(today, to) + 1;                       // heute und die Tage danach
  const target_week = T * 7, expected = T * rows.length;
  const out = { ...base, target_per_day: T, target_week, logged_days: rows.length, actual: Math.round(actual), expected_so_far: expected, remaining_days: remaining };
  if (!rows.length) return { ...out, status: "start", message: `Diese Woche ${Math.round(target_week).toLocaleString("de-DE")} kcal Defizit nötig, im Schnitt ${T.toLocaleString("de-DE")} pro Tag. Abgeschlossene Tage mit Mahlzeiten zählen.` };
  const need = target_week - actual, per = rnd(need / remaining)!;
  const ratio = actual / expected, light = ratio >= 0.9 ? "green" : ratio >= 0.6 ? "yellow" : "red";
  const msg = need <= 0 ? "Wochenziel erreicht." : `Noch ${Math.round(need).toLocaleString("de-DE")} kcal Defizit bis Sonntag, im Schnitt ${per.toLocaleString("de-DE")} pro Tag (heute eingeschlossen).`;
  return { ...out, status: "ok", light, need_total: Math.round(need), need_per_day: per, ratio: rnd(ratio, 2), message: msg };
}

// ---------- Alltagsfaktor-Abgleich ----------
// Energiebilanz: Aufnahme - Verbrauch = Gewichtsänderung * 7.700. Daraus folgt der tatsächliche Verbrauch und mit Grundumsatz und Training der Alltagsfaktor.
export function impliedFactor(avgIntake: number, deltaKg: number, spanDays: number, avgTraining: number, avgBmr: number) {
  const out = avgIntake - (deltaKg * 7700) / spanDays;
  return (out - avgTraining) / avgBmr;
}
const WINDOW = 28, MIN_SPAN = 21, MIN_WEIGHINGS = 6, MIN_LOGGED = 14, MIN_RATE = 0.7;

// Wochen-Check: Vorschlag gilt bis zum Montag als erledigt, wenn du ihn wegklickst
const mondayOf = (d: string) => addDays(d, -((new Date(d + "T00:00:00Z").getUTCDay() + 6) % 7));
export async function dismissCheckin(u: User) {
  const week = mondayOf(nowIn(u.tz).day);
  await execute("UPDATE users SET checkin_dismissed=$1 WHERE id=$2", [week, u.id]);
  return { dismissed: true, until: addDays(week, 7) };
}
export async function calibration(u: User) {
  const r = await calibrationRaw(u);
  const d = (await get<{ c: string | null }>("SELECT checkin_dismissed c FROM users WHERE id=$1", [u.id]))?.c;
  return { ...r, dismissed: d != null && d === mondayOf(nowIn(u.tz).day) };
}
async function calibrationRaw(u: User) {
  const today = nowIn(u.tz).day, to = addDays(today, -1), from = addDays(today, -WINDOW);
  const cur = u.activity_factor;
  const out: Record<string, unknown> = { current_factor: cur, window_days: WINDOW };
  if (u.sex == null || u.height_cm == null || u.birth_year == null) return { ...out, status: "no_profile", message: "Ergänze Geschlecht, Größe und Geburtsjahr, damit der Faktor geprüft werden kann." };
  const rows = await series(u, from, to);
  const tr = rows.filter((r) => r.trend != null), logged = rows.filter((r) => r.kcal != null);
  const span = tr.length > 1 ? diffDays(tr[0].day, tr.at(-1)!.day) : 0;
  const weighings = rows.filter((r) => r.weight != null).length;
  const rate = logged.length / rows.length;
  const reasons: string[] = [];
  if (span < MIN_SPAN) reasons.push(`Gewichtsverlauf über mindestens ${MIN_SPAN} Tage nötig (jetzt ${span})`);
  if (weighings < MIN_WEIGHINGS) reasons.push(`mindestens ${MIN_WEIGHINGS} Wiegungen nötig (jetzt ${weighings})`);
  if (logged.length < MIN_LOGGED || rate < MIN_RATE) reasons.push(`mindestens ${MIN_LOGGED} erfasste Tage und ${Math.round(MIN_RATE * 100)} % Erfassungsquote nötig (jetzt ${logged.length} Tage, ${Math.round(rate * 100)} %)`);
  if (reasons.length) return { ...out, status: "too_little_data", reasons, message: "Noch zu wenig Daten für eine Aussage: " + reasons.join("; ") + "." };
  const intake = mean(logged.map((r) => r.kcal as number))!, training = mean(rows.map((r) => r.burned ?? 0))!;
  const bmrs = rows.filter((r) => r.tdee != null).map((r) => ((r.tdee as number) - (r.burned ?? 0)) / cur);   // Grundumsatz je Tag (tdee = BMR * Faktor + Training)
  const bmr = mean(bmrs)!;
  const delta = (tr.at(-1)!.trend as number) - (tr[0].trend as number);
  const raw = impliedFactor(intake, delta, span, training, bmr);
  const expectedWeek = mean(rows.filter((r) => r.deficit != null).map((r) => r.deficit as number)), actualWeek = (delta / span) * 7;
  Object.assign(out, { observed_factor: rnd(raw, 2), avg_intake: Math.round(intake), avg_training: Math.round(training), bmr: Math.round(bmr), trend_change_kg: rnd(delta, 2), span_days: span, weighings,
    expected_kg_per_week: expectedWeek == null ? null : rnd((-expectedWeek * 7) / 7700, 2), actual_kg_per_week: rnd(actualWeek, 2), confidence: span >= 27 && weighings >= 10 ? "medium" : "low" });
  if (raw < 1 || raw > 2) return { ...out, status: "implausible", message: raw < 1
    ? "Der Gewichtsverlauf passt nicht zu den erfassten Kalorien (rechnerisch weniger als Grundumsatz). Am wahrscheinlichsten fehlen Mahlzeiten oder sie sind zu niedrig geschätzt. Prüfe zuerst die Erfassung, bevor du den Faktor änderst."
    : "Der Gewichtsverlauf passt nicht zu den erfassten Kalorien (rechnerisch sehr hoher Verbrauch). Am wahrscheinlichsten sind Mahlzeiten zu hoch geschätzt oder doppelt erfasst." };
  const suggested = rnd(raw, 2)!;
  Object.assign(out, { observed_tdee: Math.round(intake - (delta * 7700) / span), current_tdee: Math.round(bmr * cur + training), budget_change: Math.round((suggested - cur) * bmr) });
  if (Math.abs(suggested - cur) < 0.05) return { ...out, status: "ok", suggested_factor: suggested, message: "Dein Alltagsfaktor passt zum tatsächlichen Gewichtsverlauf." };
  return { ...out, status: "suggest", suggested_factor: suggested, message: `Dein Gewichtsverlauf passt eher zu einem Alltagsfaktor von ${suggested.toLocaleString("de-DE")} als zu ${cur.toLocaleString("de-DE")}. Das ist eine Schätzung (Wassereinlagerungen und Erfassungsfehler verfälschen sie).` };
}
