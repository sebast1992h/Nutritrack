// Erinnerung per Telegram-Bot. Nur ausgehende Verbindungen (Long Polling), kein Webhook und keine öffentliche Adresse nötig.
// Der Bot-Token steht nur in der Umgebung und darf nie in Logs, Antworten oder Fehlertexte gelangen.
import { createHash, randomInt } from "node:crypto";
import { z } from "zod";
import { all, get, execute, transaction } from "./db.ts";
import * as auth from "./auth.ts";
import { nowIn, getUser, type User } from "./core.ts";
import { DigestConfig, DEFAULT_DIGEST, parseDigestConfig, buildDigest } from "./digest.ts";

const TOKEN = (process.env.TELEGRAM_BOT_TOKEN ?? "").trim();
const API = process.env.TELEGRAM_API_BASE ?? "https://api.telegram.org";
const TICK_MS = Number(process.env.TELEGRAM_TICK_MS ?? 60_000);
const PUBLIC_URL = process.env.PUBLIC_URL ?? "";
const CODE_TTL = 15 * 60_000, WINDOW_MIN = 180;
export const telegramEnabled = () => TOKEN.length > 10;
export class TelegramError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }

const clean = (s: unknown) => String(s instanceof Error ? s.message : s).split(TOKEN).join("***");
async function tg<T = any>(method: string, body: object = {}, timeoutMs = 15_000): Promise<T> {
  let res: Response;
  try { res = await fetch(`${API}/bot${TOKEN}/${method}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) }); }
  catch (e) { throw new TelegramError(0, "Telegram nicht erreichbar: " + clean((e as any)?.cause?.code ?? (e as Error)?.name ?? "Fehler")); }
  const j: any = await res.json().catch(() => null);
  if (!res.ok || !j?.ok) throw new TelegramError(res.status, clean(j?.description ?? "HTTP " + res.status));
  return j.result as T;
}

let botName: { v: string; at: number } | null = null;
export async function botUsername() {
  if (!telegramEnabled()) return null;
  if (botName && Date.now() - botName.at < 36e5) return botName.v;
  try { const me = await tg<{ username: string }>("getMe"); botName = { v: me.username, at: Date.now() }; return me.username; } catch { return null; }
}

// ---------- Verknüpfung ----------
const sha = (s: string) => createHash("sha256").update(s).digest("hex");
const ALPHA = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
export async function createLinkCode(userId: number) {
  if (!telegramEnabled()) throw new TelegramError(503, "Telegram ist nicht eingerichtet (TELEGRAM_BOT_TOKEN fehlt).");
  const code = Array.from({ length: 8 }, () => ALPHA[randomInt(ALPHA.length)]).join(""), expires = Date.now() + CODE_TTL;
  await execute(`INSERT INTO telegram_links(user_id,code_hash,expires_at) VALUES($1,$2,$3) ON CONFLICT(user_id) DO UPDATE SET code_hash=$2,expires_at=$3`, [userId, sha(code), expires]);
  const name = await botUsername();
  return { code, expires_at: expires, url: name ? `https://t.me/${name}?start=${code}` : null, bot: name };
}
export async function status(u: User) {
  const r = (await get<{ telegram_chat_id: string | null; remind_at: string | null; digest_at: string | null; digest_cfg: unknown }>("SELECT telegram_chat_id,remind_at,digest_at,digest_cfg FROM users WHERE id=$1", [u.id]))!;
  return { available: telegramEnabled(), linked: r.telegram_chat_id != null, remind_at: r.remind_at, digest_at: r.digest_at, digest: parseDigestConfig(r.digest_cfg), bot: await botUsername() };
}
export const unlink = (userId: number) => execute("UPDATE users SET telegram_chat_id=NULL, remind_last=NULL, digest_last=NULL WHERE id=$1", [userId]);
export const Settings = z.object({ remind_at: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Format HH:MM").nullable() });
export async function saveSettings(u: User, input: unknown) {
  const b = Settings.parse(input);
  await execute("UPDATE users SET remind_at=$1, remind_last=NULL WHERE id=$2", [b.remind_at, u.id]);
  return status(u);
}
async function chatOf(userId: number) { const r = await get<{ telegram_chat_id: string | null }>("SELECT telegram_chat_id FROM users WHERE id=$1", [userId]); return r?.telegram_chat_id ?? null; }
export async function sendTest(userId: number) {
  if (await auth.over("tg:test:" + userId, 5, 10 * 60_000)) throw new TelegramError(429, "Zu viele Testnachrichten. Bitte später erneut versuchen.");
  const chat = await chatOf(userId); if (!chat) throw new TelegramError(409, "Telegram ist nicht verknüpft.");
  try { await tg("sendMessage", { chat_id: Number(chat), text: "Testnachricht von Nutritrack. Die Verknüpfung funktioniert." }); }
  catch (e) { if (e instanceof TelegramError && (e.status === 403 || e.status === 400)) { await unlink(userId); throw new TelegramError(409, "Telegram hat die Nachricht abgelehnt, die Verknüpfung wurde gelöst. Bitte neu verknüpfen."); } console.error("Telegram-Test fehlgeschlagen:", clean(e)); throw new TelegramError(502, "Telegram ist gerade nicht erreichbar."); }
}

// ---------- Eingehende Nachrichten ----------
export async function handleUpdate(upd: any) {
  const m = upd?.message; if (!m || m.chat?.type !== "private" || typeof m.text !== "string") return;   // Gruppen und alles außer Text ignorieren
  const chat = Number(m.chat.id), text = m.text.trim();
  const say = (t: string) => tg("sendMessage", { chat_id: chat, text: t }).catch((e) => console.error("Telegram-Antwort fehlgeschlagen:", clean(e)));
  if (!/^\/(start|stop)(@\w+)?(\s|$)/.test(text)) return;
  if (await auth.over("tg:chat:" + chat, 12, 3_600_000)) return;                                       // Raten von Codes bremsen
  if (/^\/stop/.test(text)) { await execute("UPDATE users SET telegram_chat_id=NULL, remind_last=NULL, digest_last=NULL WHERE telegram_chat_id=$1", [chat]); return void (await say("Erinnerungen und Tagesupdate beendet. Du kannst in Nutritrack jederzeit neu verknüpfen.")); }
  const code = text.split(/\s+/)[1]?.toUpperCase();
  if (!code) return void (await say("Hallo! Erzeuge in Nutritrack unter Verbinden einen Verknüpfungscode und sende ihn mit /start CODE."));
  if (!/^[A-Z2-9]{8}$/.test(code)) return void (await say("Der Code ist ungültig oder abgelaufen. Erzeuge in Nutritrack einen neuen."));
  const ok = await transaction(async (c) => {
    const l = (await c.query("DELETE FROM telegram_links WHERE code_hash=$1 AND expires_at>$2 RETURNING user_id", [sha(code), Date.now()])).rows[0];
    if (!l) return false;
    await c.query("UPDATE users SET telegram_chat_id=NULL WHERE telegram_chat_id=$1", [chat]);          // ein Chat gehört zu genau einem Konto
    await c.query("UPDATE users SET telegram_chat_id=$1, remind_last=NULL, digest_last=NULL WHERE id=$2", [chat, l.user_id]);
    return true;
  });
  await say(ok ? "Verknüpft. Stelle in Nutritrack die Erinnerungszeit ein. Mit /stop beendest du die Erinnerungen." : "Der Code ist ungültig oder abgelaufen. Erzeuge in Nutritrack einen neuen.");
}

// ---------- Erinnerungen ----------
const mins = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
export async function tick() {
  const users = await all<{ id: number; tz: string; chat: string; remind_at: string; remind_last: string | null }>(
    "SELECT id,tz,telegram_chat_id chat,remind_at,remind_last FROM users WHERE telegram_chat_id IS NOT NULL AND remind_at IS NOT NULL");
  for (const u of users) {
    try {
      const now = nowIn(u.tz), n = mins(now.time), at = mins(u.remind_at);
      if (n < at || n >= at + WINDOW_MIN || u.remind_last === now.day) continue;                         // zu früh, zu spät (z. B. nach Neustart) oder heute schon erledigt
      const claim = (await execute("UPDATE users SET remind_last=$1 WHERE id=$2 AND remind_last IS DISTINCT FROM $1", [now.day, u.id])).changes;
      if (claim !== 1) continue;
      const meals = Number((await get<{ n: string }>("SELECT COUNT(*) n FROM meals WHERE user_id=$1 AND day=$2", [u.id, now.day]))!.n);
      if (meals > 0) continue;
      try { await tg("sendMessage", { chat_id: Number(u.chat), text: `Erinnerung: Du hast heute noch keine Mahlzeit eingetragen.${PUBLIC_URL ? "\n" + PUBLIC_URL : ""}` }); }
      catch (e) {
        if (e instanceof TelegramError && (e.status === 403 || e.status === 400)) { await unlink(u.id); console.error("Telegram-Verknüpfung gelöst (Bot blockiert oder Chat weg), Konto", u.id); }
        else { await execute("UPDATE users SET remind_last=NULL WHERE id=$1", [u.id]); console.error("Telegram-Erinnerung später erneut:", clean(e)); }
      }
    } catch (e) { console.error("Erinnerungslauf fehlgeschlagen:", clean(e)); }
  }
}

// ---------- Tagesupdate ----------
const HHMM = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "Format HH:MM");
export const DigestSettings = z.object({ at: HHMM.nullable(), config: DigestConfig }).strict();
export async function saveDigest(u: User, input: unknown) {
  const b = DigestSettings.parse(input);
  await execute("UPDATE users SET digest_at=$1, digest_cfg=$2, digest_last=NULL WHERE id=$3", [b.at, JSON.stringify(b.config), u.id]);
  return status(u);
}
async function digestCfg(userId: number) { const r = await get<{ digest_cfg: unknown }>("SELECT digest_cfg FROM users WHERE id=$1", [userId]); return parseDigestConfig(r?.digest_cfg ?? DEFAULT_DIGEST); }
// Vorschau: gleicher Text wie beim Versand, aber nichts wird gesendet. Optional mit noch nicht gespeicherter Konfiguration.
export async function previewDigest(u: User, input?: unknown) {
  const cfg = input === undefined ? await digestCfg(u.id) : DigestConfig.parse(input);
  const d = await buildDigest(u, cfg, PUBLIC_URL);
  return { text: d.text, skip: d.skip, day: d.day };
}
export async function sendDigestNow(u: User) {
  if (await auth.over("tg:digest:" + u.id, 5, 10 * 60_000)) throw new TelegramError(429, "Zu viele Testnachrichten. Bitte später erneut versuchen.");
  const chat = await chatOf(u.id); if (!chat) throw new TelegramError(409, "Telegram ist nicht verknüpft.");
  const d = await buildDigest(u, { ...(await digestCfg(u.id)), notify_empty: true }, PUBLIC_URL);
  try { await tg("sendMessage", { chat_id: Number(chat), text: d.text }); }
  catch (e) { if (e instanceof TelegramError && (e.status === 403 || e.status === 400)) { await unlink(u.id); throw new TelegramError(409, "Telegram hat die Nachricht abgelehnt, die Verknüpfung wurde gelöst. Bitte neu verknüpfen."); } throw new TelegramError(502, "Telegram ist gerade nicht erreichbar."); }
}
export async function digestTick() {
  const users = await all<{ id: number; tz: string; chat: string; digest_at: string; digest_last: string | null; digest_cfg: unknown }>(
    "SELECT id,tz,telegram_chat_id chat,digest_at,digest_last,digest_cfg FROM users WHERE telegram_chat_id IS NOT NULL AND digest_at IS NOT NULL");
  for (const r of users) {
    try {
      const now = nowIn(r.tz), n = mins(now.time), at = mins(r.digest_at);
      if (n < at || n >= at + WINDOW_MIN || r.digest_last === now.day) continue;
      const claim = (await execute("UPDATE users SET digest_last=$1 WHERE id=$2 AND digest_last IS DISTINCT FROM $1", [now.day, r.id])).changes;
      if (claim !== 1) continue;                                                                          // anderer Lauf war schneller
      const u = await getUser(r.id); if (!u) continue;
      const d = await buildDigest(u, parseDigestConfig(r.digest_cfg), PUBLIC_URL);
      if (d.skip) continue;
      try { await tg("sendMessage", { chat_id: Number(r.chat), text: d.text }); }
      catch (e) {
        if (e instanceof TelegramError && (e.status === 403 || e.status === 400)) { await unlink(r.id); console.error("Telegram-Verknüpfung gelöst (Bot blockiert), Konto", r.id); }
        else { await execute("UPDATE users SET digest_last=NULL WHERE id=$1", [r.id]); console.error("Telegram-Tagesupdate später erneut:", clean(e)); }
      }
    } catch (e) { console.error("Tagesupdate fehlgeschlagen:", clean(e)); }
  }
}

let started = false;
export function startTelegram() {
  if (!telegramEnabled() || started) return; started = true;
  setInterval(() => { void tick(); void digestTick(); }, TICK_MS).unref();
  void (async () => {
    let offset: number | undefined;
    try { await tg("deleteWebhook"); } catch (e) { console.error("Telegram deleteWebhook:", clean(e)); }
    for (;;) {
      try {
        const ups = await tg<any[]>("getUpdates", { offset, timeout: 25, allowed_updates: ["message"] }, 40_000);
        for (const u of ups) { offset = u.update_id + 1; try { await handleUpdate(u); } catch (e) { console.error("Telegram-Update fehlgeschlagen:", clean(e)); } }
      } catch (e) { console.error("Telegram-Abruf:", clean(e)); await new Promise((r) => setTimeout(r, 5000)); }
    }
  })();
}
