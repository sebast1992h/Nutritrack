// Gesamtexport des eigenen Kontos als ZIP: eine JSON-Datei mit allem plus eine CSV je Tabelle. Keine Geheimnisse (Passwort-Hash, Tokens, Sitzungen, Telegram-Chat).
import { deflateRawSync, crc32 } from "node:zlib";
import { all, get } from "./db.ts";
import { csv } from "./report.ts";
import type { User } from "./core.ts";
import { nutrition } from "./recipes.ts";

type Table = { name: string; rows: Record<string, unknown>[]; cols: string[] };

function zip(files: { name: string; data: Buffer }[]) {
  const parts: Buffer[] = [], central: Buffer[] = []; let offset = 0;
  const now = new Date(), dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1), dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  for (const f of files) {
    const name = Buffer.from(f.name, "utf8"), comp = deflateRawSync(f.data), crc = crc32(f.data);
    const h = Buffer.alloc(30); h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8); h.writeUInt16LE(dosTime, 10); h.writeUInt16LE(dosDate, 12);
    h.writeUInt32LE(crc, 14); h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(f.data.length, 22); h.writeUInt16LE(name.length, 26);
    parts.push(h, name, comp);
    const c = Buffer.alloc(46); c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10); c.writeUInt16LE(dosTime, 12); c.writeUInt16LE(dosDate, 14);
    c.writeUInt32LE(crc, 16); c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(f.data.length, 24); c.writeUInt16LE(name.length, 28); c.writeUInt32LE(offset, 42);
    central.push(c, name); offset += 30 + name.length + comp.length;
  }
  const cd = Buffer.concat(central), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, cd, end]);
}
const plain = (v: unknown) => (v instanceof Date ? v.toISOString() : v !== null && typeof v === "object" ? JSON.stringify(v) : v);

export async function exportAll(u: User) {
  const q = (sql: string) => all<Record<string, unknown>>(sql, [u.id]);
  const user = (await get<Record<string, unknown>>("SELECT email,tz,sex,height_cm,birth_year,activity_factor,goal_kg,goal_date,protein_per_kg,fat_pct,water_goal_ml,fiber_goal_g,salt_goal_g,health_workouts,health_water,remind_at,created_at FROM users WHERE id=$1", [u.id]))!;
  const T = (name: string, rows: Record<string, unknown>[], cols?: string[]): Table => ({ name, rows, cols: cols ?? Object.keys(rows[0] ?? {}) });
  const products = (await q("SELECT barcode,data,updated_at FROM user_products WHERE user_id=$1 ORDER BY barcode")).map((r: any) => ({ barcode: r.barcode, name: r.data?.name, brand: r.data?.brand, unit: r.data?.unit, serving: r.data?.serving, ...Object.fromEntries(Object.entries(r.data?.per100 ?? {}).map(([k, v]) => ["per100_" + k, v])), updated_at: r.updated_at }));
  const recipes = (await q("SELECT id,name,portions,items FROM recipes WHERE user_id=$1 ORDER BY id")).map((r: any) => ({ ...r, kcal_per_portion: nutrition(r.items, r.portions).per_portion.kcal }));
  const tables: Table[] = [
    T("meals", await q("SELECT id,day,time,category,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt,source,note,via FROM meals WHERE user_id=$1 ORDER BY day,time,id"), ["id", "day", "time", "category", "name", "kcal", "protein", "carbs", "fat", "fiber", "sugar", "sat_fat", "salt", "source", "note", "via"]),
    T("activities", await q("SELECT id,day,time,name,minutes,kcal,source,via FROM activities WHERE user_id=$1 ORDER BY day,time,id"), ["id", "day", "time", "name", "minutes", "kcal", "source", "via"]),
    T("weights", await q("SELECT id,day,time,kg,via FROM weights WHERE user_id=$1 ORDER BY day,time,id"), ["id", "day", "time", "kg", "via"]),
    T("water", await q("SELECT id,day,time,ml,via FROM water WHERE user_id=$1 ORDER BY day,time,id"), ["id", "day", "time", "ml", "via"]),
    T("measurements", await q("SELECT id,day,time,site,cm FROM measurements WHERE user_id=$1 ORDER BY day,time,id"), ["id", "day", "time", "site", "cm"]),
    T("recipes", recipes, ["id", "name", "portions", "kcal_per_portion", "items"]),
    T("favorites", await q("SELECT id,name,kcal,protein,carbs,fat,fiber,sugar,sat_fat,salt,uses,last_used FROM favorites WHERE user_id=$1 ORDER BY id"), ["id", "name", "kcal", "protein", "carbs", "fat", "fiber", "sugar", "sat_fat", "salt", "uses", "last_used"]),
    T("products", products, ["barcode", "name", "brand", "unit", "serving", "per100_kcal", "per100_protein", "per100_carbs", "per100_fat", "per100_fiber", "per100_sugar", "per100_sat_fat", "per100_salt", "updated_at"]),
    T("audit", await q("SELECT id,created_at,actor_type,actor_name,source,action,entity_type,entity_id,batch_id,summary,status,undone_at,before_data,after_data FROM audit_events WHERE user_id=$1 ORDER BY id"), ["id", "created_at", "actor_type", "actor_name", "source", "action", "entity_type", "entity_id", "batch_id", "summary", "status", "undone_at", "before_data", "after_data"]),
  ];
  const tokens = await q("SELECT name,scope,created_at,expires_at,last_used FROM api_tokens WHERE user_id=$1 ORDER BY id");   // ohne Token-Hashes
  const json = { format: "nutritrack-export", version: 1, exported_at: new Date().toISOString(), user, ...Object.fromEntries(tables.map((t) => [t.name, t.rows])), api_tokens: tokens };
  const readme = "Nutritrack-Export\r\n\r\nexport.json enthält alle Daten, die CSV-Dateien je eine Tabelle (Semikolon, Dezimalkomma, UTF-8 mit BOM, für Excel).\r\nNicht enthalten: Passwort, Token-Werte, Sitzungen und die Telegram-Verknüpfung.\r\n";
  const files = [
    { name: "README.txt", data: Buffer.from(readme) },
    { name: "export.json", data: Buffer.from(JSON.stringify(json, null, 1)) },
    ...tables.map((t) => ({ name: t.name + ".csv", data: Buffer.from(csv(t.cols, t.rows.map((r) => t.cols.map((c) => plain(r[c]))))) })),
  ];
  return zip(files);
}
