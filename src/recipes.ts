// Rezepte aus Zutaten: Zutaten mit Menge, Summe geteilt durch Portionen, als Mahlzeit eintragen oder als Favorit speichern.
// Rezepte selbst sind Vorlagen und stehen nicht im Audit; jede eingetragene Mahlzeit dagegen schon (und ist rückgängig machbar).
import { z } from "zod";
import { all, get, execute } from "./db.ts";
import * as core from "./core.ts";
import type { Actor } from "./audit.ts";
import { newBatchId } from "./audit.ts";

const n = (max: number) => z.number().min(0).max(max);
const Per = z.object({ kcal: n(10000), protein: n(1000).default(0), carbs: n(1000).default(0), fat: n(1000).default(0), fiber: n(500).nullable().optional(), sugar: n(1000).nullable().optional() }).strict();
export const Item = z.object({ name: z.string().trim().min(1).max(100), amount: z.number().positive().max(100000), unit: z.enum(["g", "ml", "portion"]), per: Per }).strict();
export const RecipeBody = z.object({ name: z.string().trim().min(1).max(200), portions: z.number().min(0.5).max(100), items: z.array(Item).min(1).max(40) }).strict();
type ItemT = z.infer<typeof Item>;
const MAX_RECIPES = 100;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** per = je 100 g/ml (unit g/ml) oder je Portion (unit portion). Faktor = Menge/100 bzw. Anzahl Portionen. */
export function nutrition(items: ItemT[], portions: number) {
  const f = (i: ItemT) => (i.unit === "portion" ? i.amount : i.amount / 100);
  const sum = (k: "kcal" | "protein" | "carbs" | "fat") => items.reduce((s, i) => s + (i.per[k] ?? 0) * f(i), 0);
  const all = (k: "fiber" | "sugar") => items.every((i) => i.per[k] != null);   // nur vollständig angeben, sonst würde die Summe zu klein sein
  const opt = (k: "fiber" | "sugar") => (all(k) ? items.reduce((s, i) => s + (i.per[k] ?? 0) * f(i), 0) : null);
  const per = (v: number | null) => (v == null ? null : r1(v / portions));
  const t = { kcal: sum("kcal"), protein: sum("protein"), carbs: sum("carbs"), fat: sum("fat"), fiber: opt("fiber"), sugar: opt("sugar") };
  return { total: { kcal: Math.round(t.kcal), protein: r1(t.protein), carbs: r1(t.carbs), fat: r1(t.fat), fiber: t.fiber == null ? null : r1(t.fiber), sugar: t.sugar == null ? null : r1(t.sugar) },
    per_portion: { kcal: Math.round(t.kcal / portions), protein: per(t.protein), carbs: per(t.carbs), fat: per(t.fat), fiber: per(t.fiber), sugar: per(t.sugar) } };
}
const shape = (r: any) => ({ id: r.id, name: r.name, portions: r.portions, items: r.items, ...nutrition(r.items, r.portions) });

export async function listRecipes(u: core.User) { return (await all<any>("SELECT * FROM recipes WHERE user_id=$1 ORDER BY LOWER(name), id", [u.id])).map(shape); }
export async function saveRecipe(u: core.User, input: unknown, id?: number) {
  const b = RecipeBody.parse(input);
  if (id == null) {
    if (Number((await get<{ c: string }>("SELECT COUNT(*) c FROM recipes WHERE user_id=$1", [u.id]))!.c) >= MAX_RECIPES) throw new core.UserError(400, `Maximal ${MAX_RECIPES} Rezepte`);
    const r = await get<any>("INSERT INTO recipes(user_id,name,portions,items) VALUES($1,$2,$3,$4) RETURNING *", [u.id, b.name, b.portions, JSON.stringify(b.items)]);
    return shape(r);
  }
  const r = await get<any>("UPDATE recipes SET name=$1,portions=$2,items=$3 WHERE id=$4 AND user_id=$5 RETURNING *", [b.name, b.portions, JSON.stringify(b.items), id, u.id]);
  if (!r) throw new core.UserError(404, "Rezept nicht gefunden");
  return shape(r);
}
export async function deleteRecipe(u: core.User, id: number) { if (!(await execute("DELETE FROM recipes WHERE id=$1 AND user_id=$2", [id, u.id])).changes) throw new core.UserError(404, "Rezept nicht gefunden"); return { deleted: true }; }
async function load(u: core.User, id: number) { const r = await get<any>("SELECT * FROM recipes WHERE id=$1 AND user_id=$2", [id, u.id]); if (!r) throw new core.UserError(404, "Rezept nicht gefunden"); return shape(r); }

export const LogBody = z.object({ portions: z.number().min(0.1).max(50).default(1), day: core.D.optional(), time: core.T.optional() }).strict();
export async function logRecipe(u: core.User, id: number, input: unknown, actorBase: Actor) {
  const b = LogBody.parse(input), r = await load(u, id), p = r.per_portion, q = b.portions;
  const sc = (v: number | null) => (v == null ? undefined : r1(v * q));
  const actor: Actor = { ...actorBase, batchId: newBatchId() };
  return core.addEntry(u, "meal", { day: b.day, time: b.time, name: q === 1 ? r.name : `${r.name} (${q.toLocaleString("de-DE")} Portionen)`, kcal: Math.round(p.kcal * q), protein: sc(p.protein), carbs: sc(p.carbs), fat: sc(p.fat), fiber: sc(p.fiber), sugar: sc(p.sugar),
    source: "user_exact", note: `Rezept, 1 Portion = ${r.portions === 1 ? "das ganze Rezept" : "1/" + r.portions.toLocaleString("de-DE")}` }, "pwa", actor);
}
export async function recipeToFavorite(u: core.User, id: number, actor: Actor) {
  const r = await load(u, id), p = r.per_portion;
  return core.saveFavorite(u, { name: r.name, kcal: p.kcal, protein: p.protein ?? 0, carbs: p.carbs ?? 0, fat: p.fat ?? 0, fiber: p.fiber ?? undefined, sugar: p.sugar ?? undefined }, actor);
}
