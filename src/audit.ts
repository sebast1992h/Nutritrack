import { randomUUID } from "node:crypto";
import type pg from "pg";
import { all, get, transaction } from "./db.ts";

export type Actor = {
  actorType: "user" | "claude" | "system";
  actorName: string;
  source: "pwa" | "mcp" | "chat" | "admin" | "system" | "barcode" | "apple_health";
  batchId?: string;
};

export const newBatchId = () => randomUUID();

export async function auditMutation(args: {
  userId: number;
  actor: Actor;
  action: "create" | "update" | "delete";
  actionFromMutation?: () => "create" | "update" | "delete";
  entityType: string;
  entityId?: string | number;
  entityIdFromMutation?: () => string | number | undefined;
  summary: string;
  before: unknown | null;
  after: unknown | null;
  beforeFromMutation?: () => unknown | null;
  afterFromMutation?: () => unknown | null;
  mutate: (client: pg.PoolClient) => Promise<void>;
}) {
  return transaction(async (client) => {
    await args.mutate(client);
    const entityId = args.entityId ?? args.entityIdFromMutation?.();
    const action = args.actionFromMutation?.() ?? args.action;
    const before = args.beforeFromMutation ? args.beforeFromMutation() : args.before;
    const after = args.afterFromMutation ? args.afterFromMutation() : args.after;
    const r = await client.query(
      `INSERT INTO audit_events(user_id,actor_type,actor_name,source,action,entity_type,entity_id,batch_id,before_data,after_data,summary)
       VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [args.userId,args.actor.actorType,args.actor.actorName,args.actor.source,action,args.entityType,
       entityId == null ? null : String(entityId),args.actor.batchId ?? null,
       before == null ? null : JSON.stringify(before),after == null ? null : JSON.stringify(after),args.summary]);
    return r.rows[0].id as number;
  });
}

export const listAudit = (userId: number, limit = 100) =>
  all<any>(`SELECT id,user_id,actor_type,actor_name,source,action,entity_type,entity_id,batch_id,
    before_data,after_data,summary,status,created_at,undone_at,undo_event_id
    FROM audit_events WHERE user_id=$1 ORDER BY created_at DESC,id DESC LIMIT $2`,
    [userId, Math.min(500, Math.max(1, limit))]);

const ENTRY_TABLE: Record<string, string> = {
  meal: "meals", activity: "activities", weight: "weights", water: "water", measure: "measurements",
};

function matches(row: any, data: any) {
  if (!row || !data) return false;
  return Object.keys(data).filter((k)=>k !== "kind" && k !== "id")
    .every((k)=>String(row[k])===String(data[k]));
}

export async function undoAuditEvent(userId: number, eventId: number) {
  return transaction(async (client) => {
    const event = (await client.query(
      "SELECT * FROM audit_events WHERE id=$1 AND user_id=$2 FOR UPDATE",
      [eventId,userId])).rows[0];
    if (!event) throw new Error("Audit-Eintrag nicht gefunden");
    if (event.status !== "active") throw new Error("Diese Aktion wurde bereits rückgängig gemacht");

    if (event.entity_type === "profile") {
      const before = event.before_data;
      if (!before) throw new Error("Für diesen Eintrag ist kein Rückgängig-Stand vorhanden");
      const after = event.after_data;
      const current = (await client.query("SELECT * FROM users WHERE id=$1",[userId])).rows[0];
      if (!matches(current,after)) throw new Error("Konflikt: Das Profil wurde inzwischen verändert");
      const cols = Object.keys(before);
      if (cols.length) {
        const set = cols.map((c,i) => `${c}=$${i+1}`).join(",");
        await client.query(`UPDATE users SET ${set} WHERE id=$${cols.length+1}`,
          [...cols.map((c) => before[c]),userId]);
      }
    } else if (event.entity_type === "favorite") {
      if (event.action === "create") {
        const current=(await client.query("SELECT * FROM favorites WHERE id=$1 AND user_id=$2",[event.entity_id,userId])).rows[0];
        if(!matches(current,event.after_data)) throw new Error("Konflikt: Der Favorit wurde inzwischen verändert oder gelöscht");
        await client.query("DELETE FROM favorites WHERE id=$1 AND user_id=$2",
          [Number(event.entity_id),userId]);
      } else if (event.action === "delete") {
        const d = event.before_data;
        if((await client.query("SELECT id FROM favorites WHERE id=$1",[d.id])).rows[0]) throw new Error("Konflikt: Die Favoriten-ID wird bereits verwendet");
        await client.query(`INSERT INTO favorites(id,user_id,name,kcal,protein,carbs,fat,fiber,sugar,uses,last_used,sat_fat,salt)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
          [d.id,userId,d.name,d.kcal,d.protein,d.carbs,d.fat,d.fiber,d.sugar,d.uses,d.last_used,d.sat_fat??null,d.salt??null]);
      } else {
        const d = event.before_data;
        const current = (await client.query("SELECT * FROM favorites WHERE id=$1 AND user_id=$2",[event.entity_id,userId])).rows[0];
        if (!matches(current,event.after_data)) throw new Error("Konflikt: Der Favorit wurde inzwischen verändert");
        const r = await client.query("UPDATE favorites SET name=$1,kcal=$2,protein=$3,carbs=$4,fat=$5,fiber=$6,sugar=$7,uses=$8,last_used=$9,sat_fat=$12,salt=$13 WHERE id=$10 AND user_id=$11",
          [d.name,d.kcal,d.protein,d.carbs,d.fat,d.fiber,d.sugar,d.uses,d.last_used,d.id ?? Number(event.entity_id),userId,d.sat_fat??null,d.salt??null]);
        if (!r.rowCount) throw new Error("Konflikt: Der Favorit wurde inzwischen verändert oder gelöscht");
      }
    } else {
      const table = ENTRY_TABLE[event.entity_type];
      if (!table) throw new Error("Dieser Aktionstyp kann nicht rückgängig gemacht werden");
      const id = Number(event.entity_id);
      if (event.action === "create") {
        const current = (await client.query(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2`, [id,userId])).rows[0];
        if (!matches(current,event.after_data)) throw new Error("Konflikt: Der Eintrag wurde inzwischen verändert oder gelöscht");
        const r = await client.query(`DELETE FROM ${table} WHERE id=$1 AND user_id=$2`, [id,userId]);
        if (!r.rowCount) throw new Error("Konflikt: Der Eintrag wurde inzwischen verändert oder gelöscht");
      } else if (event.action === "delete") {
        const d = event.before_data;
        if((await client.query(`SELECT id FROM ${table} WHERE id=$1`,[id])).rows[0]) throw new Error("Konflikt: Die Eintrags-ID wird bereits verwendet");
        const cols = Object.keys(d).filter((k) => k !== "kind" && k !== "id");
        await client.query(`INSERT INTO ${table}(id,user_id,${cols.join(",")}) VALUES($1,$2,${cols.map((_,i)=>`$${i+3}`).join(",")})`,
          [id,userId,...cols.map((k)=>d[k])]);
      } else {
        const current = (await client.query(`SELECT * FROM ${table} WHERE id=$1 AND user_id=$2`, [id,userId])).rows[0];
        if (!matches(current,event.after_data)) throw new Error("Konflikt: Der Eintrag wurde inzwischen verändert");
        const d = event.before_data;
        const cols = Object.keys(d).filter((k) => k !== "kind" && k !== "id");
        const set = cols.map((c,i)=>`${c}=$${i+1}`).join(",");
        await client.query(`UPDATE ${table} SET ${set} WHERE id=$${cols.length+1} AND user_id=$${cols.length+2}`,
          [...cols.map((k)=>d[k]),id,userId]);
      }
    }

    const undo = await client.query(
      `INSERT INTO audit_events(user_id,actor_type,actor_name,source,action,entity_type,entity_id,batch_id,before_data,after_data,summary)
       VALUES($1,'user',$2,'pwa','undo',$3,$4,$5,$6,$7,$8) RETURNING id`,
      [userId,"Anwender",event.entity_type,event.entity_id,event.batch_id,event.after_data,event.before_data,
       `Rückgängig gemacht: ${event.summary}`]);
    await client.query("UPDATE audit_events SET status='undone',undone_at=now(),undo_event_id=$1 WHERE id=$2",
      [undo.rows[0].id,eventId]);
    return { undone: true, eventId };
  });
}
