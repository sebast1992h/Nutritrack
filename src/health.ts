// Apple Health: iPhone-Kurzbefehl schickt Messwerte per POST. Importiert werden Gewicht, einzelne Trainings und Wasser.
// Bewusst NICHT importiert: "Aktive Energie" pro Tag (würde mit dem Alltagsfaktor doppelt zählen).
import { createHash } from "node:crypto";
import { z } from "zod";
import { all, get, execute } from "./db.ts";
import { auditMutation, newBatchId, type Actor } from "./audit.ts";
import { type User } from "./core.ts";

const ISO = z.string().max(40).regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/, "ISO-8601 mit Zeitzone erwartet, z. B. 2026-12-25T07:30:00+01:00").refine((s) => !isNaN(Date.parse(s)), "ungültiges Datum");
const Id = z.string().min(1).max(100).optional();
export const Payload = z.object({
  weights: z.array(z.object({ at: ISO, kg: z.number().min(20).max(400), id: Id })).max(200).default([]),
  workouts: z.array(z.object({ start: ISO, name: z.string().min(1).max(200), minutes: z.number().min(0).max(1440).optional(), kcal: z.number().min(0).max(10000), id: Id })).max(200).default([]),
  water: z.array(z.object({ at: ISO, ml: z.number().min(1).max(5000), id: Id })).max(200).default([]),
}).strict().refine((p) => p.weights.length + p.workouts.length + p.water.length <= 200, "Höchstens 200 Einträge pro Aufruf");

// Datum und Uhrzeit des Zeitpunkts in der Zeitzone des Nutzers (berücksichtigt Sommerzeit)
export function localOf(iso: string, tz: string) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" })
    .formatToParts(new Date(iso)).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
}
const sha = (...a: (string | number)[]) => createHash("sha256").update(a.join("|")).digest("hex").slice(0, 40);
const extId = (kind: string, given: string | undefined, iso: string, value: number) => (given ? "id:" + given : "h:" + sha(kind, new Date(iso).toISOString(), value));
const sane = (iso: string) => { const t = Date.parse(iso); return t > Date.parse("2000-01-01") && t < Date.now() + 2 * 864e5; };

const actor = (batchId: string): Actor => ({ actorType: "system", actorName: "Apple Health", source: "apple_health", batchId });

export async function ingest(u: User, input: unknown) {
  const p = Payload.parse(input);
  const batchId = newBatchId();
  const res = { created: { weights: 0, workouts: 0, water: 0 }, skipped: { weights: 0, workouts: 0, water: 0 }, batch_id: batchId };
  const ignored = new Set((await all<{ kind: string; external_id: string }>("SELECT kind,external_id FROM ingest_ignored WHERE user_id=$1", [u.id])).map((r) => r.kind + "|" + r.external_id));
  const settings = (await get<{ health_workouts: boolean; health_water: boolean }>("SELECT health_workouts,health_water FROM users WHERE id=$1", [u.id]))!;

  async function insert(kind: "weight" | "workout" | "water", table: string, ext: string, row: Record<string, unknown>, summary: string, entity: "weight" | "activity" | "water") {
    if (ignored.has(kind + "|" + ext)) return false;
    if (await get(`SELECT 1 FROM ${table} WHERE user_id=$1 AND external_id=$2`, [u.id, ext])) return false;
    const cols = Object.keys(row);
    let id: number | undefined;
    try {
      await auditMutation({
        userId: u.id, actor: actor(batchId), action: "create", entityType: entity, summary, before: null, after: null,
        mutate: async (c) => {
          const r = await c.query(`INSERT INTO ${table}(user_id,via,external_id,${cols.join(",")}) VALUES($1,'apple_health',$2,${cols.map((_, i) => `$${i + 3}`).join(",")}) RETURNING id`, [u.id, ext, ...cols.map((k) => row[k])]);
          id = r.rows[0].id;
        },
        afterFromMutation: () => ({ kind: entity, id, ...row }), entityIdFromMutation: () => id,
      });
      return true;
    } catch (e: any) { if (e?.code === "23505") return false; throw e; } // gleichzeitiger zweiter Import: Eintrag existiert schon
  }

  const seenWeights = new Map<string, number[]>();
  for (const w of [...p.weights].sort((a, b) => Date.parse(a.at) - Date.parse(b.at))) {
    if (!sane(w.at)) { res.skipped.weights++; continue; }
    const { day, time } = localOf(w.at, u.tz);
    const same = [...(await all<{ kg: number }>("SELECT kg FROM weights WHERE user_id=$1 AND day=$2", [u.id, day])).map((r) => r.kg), ...(seenWeights.get(day) ?? [])];
    if (same.some((k) => Math.abs(k - w.kg) <= 0.2)) { res.skipped.weights++; continue; }  // schon (fast) dasselbe Gewicht an diesem Tag
    const ok = await insert("weight", "weights", extId("weight", w.id, w.at, w.kg), { day, time, kg: w.kg }, `Gewicht importiert: ${w.kg}`, "weight");
    if (ok) { res.created.weights++; seenWeights.set(day, [...(seenWeights.get(day) ?? []), w.kg]); } else res.skipped.weights++;
  }
  for (const t of p.workouts) {
    if (!settings.health_workouts || t.kcal <= 0 || !sane(t.start)) { res.skipped.workouts++; continue; }
    const { day, time } = localOf(t.start, u.tz);
    const row: Record<string, unknown> = { day, time, name: t.name, kcal: t.kcal, source: "apple_health" };
    if (t.minutes != null) row.minutes = t.minutes;
    (await insert("workout", "activities", extId("workout", t.id, t.start, t.kcal), row, `Training importiert: ${t.name}`, "activity")) ? res.created.workouts++ : res.skipped.workouts++;
  }
  for (const w of p.water) {
    if (!settings.health_water || !sane(w.at)) { res.skipped.water++; continue; }
    const { day, time } = localOf(w.at, u.tz);
    (await insert("water", "water", extId("water", w.id, w.at, w.ml), { day, time, ml: w.ml }, `Wasser importiert: ${w.ml} ml`, "water")) ? res.created.water++ : res.skipped.water++;
  }
  return res;
}

export async function status(u: User) {
  const s = (await get<{ health_workouts: boolean; health_water: boolean }>("SELECT health_workouts,health_water FROM users WHERE id=$1", [u.id]))!;
  const last = await get<{ at: string; n: string }>("SELECT MAX(created_at) at, COUNT(*) n FROM audit_events WHERE user_id=$1 AND source='apple_health' AND action='create'", [u.id]);
  const tokens = await all("SELECT id,name,last_used,expires_at FROM api_tokens WHERE user_id=$1 AND scope='ingest' ORDER BY id", [u.id]);
  return { workouts: s.health_workouts, water: s.health_water, last_import: last?.at ?? null, imported_total: Number(last?.n ?? 0), tokens };
}
export const Settings = z.object({ workouts: z.boolean().optional(), water: z.boolean().optional() });
export async function saveSettings(u: User, input: unknown) {
  const b = Settings.parse(input);
  if (b.workouts !== undefined) await execute("UPDATE users SET health_workouts=$1 WHERE id=$2", [b.workouts, u.id]);
  if (b.water !== undefined) await execute("UPDATE users SET health_water=$1 WHERE id=$2", [b.water, u.id]);
  return status(u);
}
