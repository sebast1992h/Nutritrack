// Barcode-Produktsuche über Open Food Facts (ODbL). Reihenfolge: eigene Produkte, globaler Cache, dann Open Food Facts.
import { readFileSync } from "node:fs";
import { z } from "zod";
import { get, all, execute } from "./db.ts";
import * as auth from "./auth.ts";

const BASE = process.env.OFF_BASE ?? "https://world.openfoodfacts.org";
const CONTACT = (process.env.OFF_CONTACT ?? "").trim();
const VERSION = (() => { try { return JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "1"; } catch { return "1"; } })();
const TTL_FOUND = 30 * 864e5, TTL_MISSING = 864e5, MAX_BODY = 256 * 1024;
const FIELDS = "code,product_name,product_name_de,brands,nutriments,serving_quantity,serving_size,quantity";

export class ProductError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
export const offEnabled = () => CONTACT.length > 3;

// ---------- Strichcode ----------
export function validBarcode(code: string) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = [...code].map(Number), chk = d.pop()!;
  const sum = d.reverse().reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0);
  return (10 - (sum % 10)) % 10 === chk;
}
// UPC-A (12) und GTIN-14 mit führender 0 werden auf EAN-13 vereinheitlicht, so speichert Open Food Facts sie.
export function normalizeBarcode(code: string) {
  code = code.trim();
  if (!validBarcode(code)) throw new ProductError(400, "Ungültiger Strichcode (Länge oder Prüfziffer stimmt nicht)");
  if (code.length === 12) return "0" + code;
  if (code.length === 14 && code.startsWith("0")) return code.slice(1);
  return code;
}

// ---------- Produktmodell ----------
export const Per100 = z.object({ kcal: z.number().min(0).max(1000).nullable(), protein: z.number().min(0).max(100).nullable(), carbs: z.number().min(0).max(100).nullable(), fat: z.number().min(0).max(100).nullable(), fiber: z.number().min(0).max(100).nullable(), sugar: z.number().min(0).max(100).nullable(), sat_fat: z.number().min(0).max(100).nullish(), salt: z.number().min(0).max(100).nullish() });
export const UserProduct = z.object({
  barcode: z.string(), name: z.string().min(1).max(200), brand: z.string().max(120).nullish(), unit: z.enum(["g", "ml"]).default("g"),
  per100: Per100, serving: z.number().min(1).max(5000).nullish(),
});
export type Product = { barcode: string; name: string; brand: string | null; unit: "g" | "ml"; per100: z.infer<typeof Per100>; serving: number | null; complete: boolean; warnings: string[]; origin: "user" | "off" };

// Fremde Texte (Open Food Facts ist offen editierbar): Steuerzeichen und Zeilenumbrüche raus, bevor sie in App, Chat oder Modell-Kontext gelangen
const clean = (v: unknown) => String(v ?? "").replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
const num = (v: unknown) => { const x = typeof v === "string" ? Number(v.replace(",", ".")) : typeof v === "number" ? v : NaN; return Number.isFinite(x) ? x : null; };
const r1 = (x: number | null) => (x == null ? null : Math.round(x * 10) / 10);

export function checkProduct(per100: z.infer<typeof Per100>) {
  const w: string[] = [];
  const { kcal, protein, carbs, fat } = per100;
  const complete = kcal != null && protein != null && carbs != null && fat != null;
  if (!complete) w.push("Die Nährwerte sind unvollständig. Bitte Werte prüfen und ergänzen.");
  if (protein != null && carbs != null && fat != null && protein + carbs + fat > 101) w.push("Protein, Kohlenhydrate und Fett ergeben zusammen mehr als 100 g je 100 g. Die Daten sind vermutlich fehlerhaft.");
  if (complete) {
    const est = 4 * protein! + 4 * carbs! + 9 * fat!;
    if (Math.abs(kcal! - est) > 15 && Math.abs(kcal! - est) / Math.max(est, 20) > 0.35) w.push(`Die Kalorien (${Math.round(kcal!)}) passen nicht zu den Makros (ca. ${Math.round(est)} kcal, Alkohol ist darin nicht enthalten). Bitte Packung prüfen.`);
  }
  return { complete, warnings: w };
}

export function mapOff(code: string, raw: any): Product | null {
  const p = raw?.product;
  if (!p || typeof p !== "object") return null;
  const n = p.nutriments && typeof p.nutriments === "object" ? p.nutriments : {};
  const name = clean(p.product_name_de || p.product_name).slice(0, 200);
  if (!name) return null;
  const kj = num(n["energy-kj_100g"]);
  const kcal = num(n["energy-kcal_100g"]) ?? (kj != null ? kj / 4.184 : null);
  const per100 = { kcal: r1(kcal), protein: r1(num(n["proteins_100g"])), carbs: r1(num(n["carbohydrates_100g"])), fat: r1(num(n["fat_100g"])), fiber: r1(num(n["fiber_100g"])), sugar: r1(num(n["sugars_100g"])), sat_fat: r1(num(n["saturated-fat_100g"])), salt: r1(num(n["salt_100g"]) ?? (num(n["sodium_100g"]) != null ? num(n["sodium_100g"])! * 2.5 : null)) };
  const parsed = Per100.safeParse(per100);
  const safe = parsed.success ? parsed.data : { kcal: null, protein: null, carbs: null, fat: null, fiber: null, sugar: null, sat_fat: null, salt: null };
  const { complete, warnings } = checkProduct(safe);
  if (!parsed.success) warnings.unshift("Die Nährwertdaten enthalten unplausible Werte und wurden verworfen.");
  const unit = /\d\s*(ml|cl|l)\b/i.test(String(p.quantity ?? p.serving_size ?? "")) ? "ml" : "g";
  const sv = num(p.serving_quantity);
  return { barcode: code, name, brand: clean(String(p.brands ?? "").split(",")[0]).slice(0, 120) || null, unit, per100: safe, serving: sv != null && sv >= 1 && sv <= 5000 ? sv : null, complete: complete && parsed.success, warnings, origin: "off" };
}

// ---------- Abruf ----------
async function fetchOff(code: string): Promise<Product | null> {
  if (!offEnabled()) throw new ProductError(503, "Die Produktsuche ist nicht eingerichtet (OFF_CONTACT fehlt). Du kannst das Produkt manuell anlegen.");
  if (await auth.over("off:global", 10, 6e4)) throw new ProductError(429, "Die Produktsuche ist gerade ausgelastet. Bitte in einer Minute erneut versuchen.");
  const url = `${BASE}/api/v2/product/${code}.json?fields=${FIELDS}`;
  let last: unknown;
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      const res = await fetch(url, { headers: { "user-agent": `Nutritrack/${VERSION} (${CONTACT})`, accept: "application/json" }, signal: AbortSignal.timeout(5000) });
      if (res.status === 404) return null;
      if (res.status === 429) throw new ProductError(429, "Open Food Facts ist ausgelastet. Bitte später erneut versuchen.");
      if (res.status >= 500) { last = new Error("HTTP " + res.status); await new Promise((r) => setTimeout(r, 300)); continue; }
      if (!res.ok) throw new ProductError(502, "Die Produktdatenbank hat die Anfrage abgelehnt.");
      const buf = await res.arrayBuffer();
      if (buf.byteLength > MAX_BODY) throw new ProductError(502, "Antwort der Produktdatenbank zu groß.");
      const raw = JSON.parse(Buffer.from(buf).toString("utf8"));
      if (raw?.status === 0 || raw?.status === "failure") return null;
      return mapOff(code, raw);
    } catch (e) {
      if (e instanceof ProductError) throw e;
      last = e;
      if (attempt === 0) await new Promise((r) => setTimeout(r, 300));
    }
  }
  console.error("Open Food Facts nicht erreichbar:", (last as Error)?.message ?? last); // Details nur ins Log, nie zum Browser
  throw new ProductError(504, "Die Produktdatenbank ist gerade nicht erreichbar. Du kannst das Produkt manuell anlegen.");
}

export async function lookup(userId: number, rawCode: string): Promise<{ product: Product | null; cached: boolean }> {
  const code = normalizeBarcode(rawCode);
  const own = await get<{ data: any }>("SELECT data FROM user_products WHERE user_id=$1 AND barcode=$2", [userId, code]);
  if (own) { const d = own.data, c = checkProduct(d.per100); return { product: { ...d, barcode: code, serving: d.serving ?? null, brand: d.brand ?? null, complete: c.complete, warnings: c.warnings, origin: "user" }, cached: false }; }
  const hit = await get<{ found: boolean; data: any; fetched_at: number }>("SELECT found,data,fetched_at FROM product_cache WHERE barcode=$1", [code]);
  if (hit && Date.now() - Number(hit.fetched_at) < (hit.found ? TTL_FOUND : TTL_MISSING)) return { product: hit.found ? hit.data : null, cached: true };
  const product = await fetchOff(code);
  await execute(`INSERT INTO product_cache(barcode,found,data,fetched_at) VALUES($1,$2,$3,$4)
    ON CONFLICT(barcode) DO UPDATE SET found=$2,data=$3,fetched_at=$4`, [code, !!product, product ? JSON.stringify(product) : null, Date.now()]);
  return { product, cached: false };
}

export async function saveUserProduct(userId: number, input: unknown) {
  const p = UserProduct.parse(input);
  const code = normalizeBarcode(p.barcode);
  const data = { ...p, barcode: code, brand: p.brand ?? null, serving: p.serving ?? null };
  await execute(`INSERT INTO user_products(user_id,barcode,data,updated_at) VALUES($1,$2,$3,$4)
    ON CONFLICT(user_id,barcode) DO UPDATE SET data=$3,updated_at=$4`, [userId, code, JSON.stringify(data), Date.now()]);
  return lookup(userId, code);
}
export const deleteUserProduct = (userId: number, rawCode: string) => execute("DELETE FROM user_products WHERE user_id=$1 AND barcode=$2", [userId, normalizeBarcode(rawCode)]);

// Eintrag für eine Menge (g oder ml) berechnen
export function mealFor(p: Product, amount: number) {
  if (!p.complete) throw new ProductError(422, "Die Produktdaten sind unvollständig. Bitte die Werte zuerst prüfen und speichern.");
  if (!(amount > 0 && amount <= 5000)) throw new ProductError(400, "Menge muss zwischen 1 und 5000 liegen");
  const k = amount / 100, m = (v: number | null) => (v == null ? undefined : Math.round(v * k * 10) / 10), m2 = (v: number | null) => (v == null ? undefined : Math.round(v * k * 100) / 100);
  return { name: `${p.name}${p.brand ? " (" + p.brand + ")" : ""}`.slice(0, 200), kcal: Math.round(p.per100.kcal! * k), protein: m(p.per100.protein), carbs: m(p.per100.carbs), fat: m(p.per100.fat), fiber: m(p.per100.fiber), sugar: m(p.per100.sugar), sat_fat: m(p.per100.sat_fat ?? null), salt: m2(p.per100.salt ?? null), source: "barcode" as const, note: `EAN ${p.barcode}, ${amount} ${p.unit}` };
}

// ---------- Textsuche ----------
// Reihenfolge: eigene Favoriten, eigene Produkte, dann Open Food Facts (Ergebnisse einen Tag lang zwischengespeichert, OFF erlaubt nur wenige Suchen pro Minute).
const SEARCH_TTL = 864e5, SEARCH_BODY = 1024 * 1024;
const esc = (s: string) => s.replace(/[\\%_]/g, "\\$&");
export async function searchFoods(userId: number, rawQuery: string) {
  const q = clean(rawQuery).slice(0, 80);
  if (q.length < 2) throw new ProductError(400, "Bitte mindestens 2 Zeichen eingeben");
  const like = `%${esc(q)}%`;
  const favorites = await all<any>("SELECT id,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt FROM favorites WHERE user_id=$1 AND name ILIKE $2 ORDER BY uses DESC, name LIMIT 5", [userId, like]);
  const mine = (await all<{ barcode: string; data: any }>("SELECT barcode,data FROM user_products WHERE user_id=$1 AND data->>'name' ILIKE $2 ORDER BY updated_at DESC LIMIT 5", [userId, like]))
    .map((r) => { const c = checkProduct(r.data.per100); return { ...r.data, barcode: r.barcode, serving: r.data.serving ?? null, brand: r.data.brand ?? null, complete: c.complete, warnings: c.warnings, origin: "user" } as Product; });
  const out: { favorites: any[]; products: Product[]; off: Product[]; off_error: string | null } = { favorites, products: mine, off: [], off_error: null };
  if (!offEnabled()) { out.off_error = "Die Suche in Open Food Facts ist nicht eingerichtet (OFF_CONTACT fehlt)."; return out; }
  const key = "q:" + q.toLowerCase().replace(/\s+/g, " ");
  const hit = await get<{ data: Product[]; fetched_at: number }>("SELECT data,fetched_at FROM product_cache WHERE barcode=$1", [key]);
  if (hit && Date.now() - Number(hit.fetched_at) < SEARCH_TTL) { out.off = hit.data; return out; }
  if (await auth.over("off:search", 8, 6e4)) { out.off_error = "Die Online-Suche ist gerade ausgelastet. Bitte in einer Minute erneut versuchen."; return out; }
  try {
    const url = `${BASE}/cgi/search.pl?search_terms=${encodeURIComponent(q)}&search_simple=1&action=process&json=1&page_size=20&lc=de&sort_by=unique_scans_n&fields=${FIELDS}`;
    const res = await fetch(url, { headers: { "user-agent": `Nutritrack/${VERSION} (${CONTACT})`, accept: "application/json" }, signal: AbortSignal.timeout(8000) });
    if (!res.ok) throw new Error("HTTP " + res.status);
    const buf = await res.arrayBuffer();
    if (buf.byteLength > SEARCH_BODY) throw new Error("Antwort zu groß");
    const raw = JSON.parse(Buffer.from(buf).toString("utf8"));
    const list = Array.isArray(raw?.products) ? raw.products : [];
    const seen = new Set<string>();
    for (const p of list) {
      const code = String(p?.code ?? "");
      if (!/^\d{8,14}$/.test(code) || seen.has(code)) continue;
      const m = mapOff(code, { product: p });
      if (m && m.per100.kcal != null) { seen.add(code); out.off.push(m); }
      if (out.off.length >= 15) break;
    }
    await execute(`INSERT INTO product_cache(barcode,found,data,fetched_at) VALUES($1,$2,$3,$4) ON CONFLICT(barcode) DO UPDATE SET found=$2,data=$3,fetched_at=$4`, [key, out.off.length > 0, JSON.stringify(out.off), Date.now()]);
  } catch (e) {
    console.error("Open-Food-Facts-Suche fehlgeschlagen:", (e as Error).message);          // Details nur ins Log
    out.off_error = "Die Online-Suche ist gerade nicht erreichbar. Eigene Treffer und Favoriten funktionieren weiter.";
  }
  return out;
}
