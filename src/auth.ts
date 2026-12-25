// Authentifizierung: Passwort-Hashing, Sitzungen, API-Tokens, Rate-Limits, Registrierungsregeln.
import { createHash, randomBytes, scrypt, timingSafeEqual } from "node:crypto";
import { get, all, execute } from "./db.ts";

export const sha = (s: string) => createHash("sha256").update(s).digest("hex");
// Konstantzeit-Vergleich zweier Strings (über Digests, damit die Länge nichts verrät)
export const safeEq = (a: string, b: string) => timingSafeEqual(createHash("sha256").update(a).digest(), createHash("sha256").update(b).digest());

// ---------- Passwörter: scrypt, Parameter stehen im Hash (scrypt$N$r$p$salt$hash) ----------
// N=2^17, r=8, p=1 entspricht der OWASP-Empfehlung (128 MiB RAM pro Hash). Hashes laufen nacheinander, damit der kleine VPS nicht in den Swap kippt.
const N = 2 ** 17, R = 8, P = 1, KEYLEN = 64, MAXMEM = 256 * 1024 * 1024;
// Die Warteschlange ist begrenzt: Wer mehr Hashes anstößt, als der Server schaffen kann, bekommt sofort "Busy" statt den Server zu verstopfen.
export class Busy extends Error { constructor() { super("Server ausgelastet"); } }
const MAX_PENDING = Number(process.env.HASH_QUEUE_MAX ?? 8);
let chain: Promise<unknown> = Promise.resolve(), pending = 0;
const serial = <T>(f: () => Promise<T>): Promise<T> => {
  if (pending >= MAX_PENDING) return Promise.reject(new Busy());
  pending++;
  const p = chain.then(f, f); chain = p.catch(() => {});
  return p.finally(() => { pending--; });
};
const derive = (pw: string, salt: Buffer, n: number, r: number, p: number, len: number) =>
  serial(() => new Promise<Buffer>((res, rej) => scrypt(pw, salt, len, { N: n, r, p, maxmem: MAXMEM }, (e, k) => (e ? rej(e) : res(k)))));

export async function hashPw(pw: string) {
  const salt = randomBytes(16);
  return `scrypt$${N}$${R}$${P}$${salt.toString("hex")}$${(await derive(pw, salt, N, R, P, KEYLEN)).toString("hex")}`;
}
// rehash = true, wenn der gespeicherte Hash schwächere Parameter hat (z. B. altes Format aus Version 0.1)
export async function checkPw(pw: string, stored: string) {
  let n = 16384, r = 8, p = 1, salt: string, hash: string;
  if (stored.startsWith("scrypt$")) { const x = stored.split("$"); n = Number(x[1]); r = Number(x[2]); p = Number(x[3]); salt = x[4]; hash = x[5]; }
  else [salt, hash] = stored.split(":");
  const want = Buffer.from(hash, "hex");
  const ok = timingSafeEqual(await derive(pw, Buffer.from(salt, "hex"), n, r, p, want.length), want);
  return { ok, rehash: ok && (n !== N || r !== R || p !== P || want.length !== KEYLEN) };
}
let dummy: string | undefined;
export async function dummyCheck(pw: string) { dummy ??= await hashPw("dummy"); await checkPw(pw, dummy); } // gleiche Laufzeit bei unbekannter E-Mail

// ---------- Rate-Limits (in der Datenbank, überleben Neustarts) ----------
// Zähler erhöhen und den neuen Stand zurückgeben, in einer einzigen Anweisung (atomar, auch bei parallelen Anfragen).
export async function bump(key: string, windowMs: number): Promise<number> {
  const now = Date.now();
  const r = await get<{ n: number }>(`INSERT INTO rate_limits(key,n,reset_at) VALUES($1,1,$2)
    ON CONFLICT(key) DO UPDATE SET
    n=CASE WHEN rate_limits.reset_at<$3 THEN 1 ELSE rate_limits.n+1 END,
    reset_at=CASE WHEN rate_limits.reset_at<$3 THEN $4 ELSE rate_limits.reset_at END
    RETURNING n`, [key, now + windowMs, now, now + windowMs]);
  return r!.n;
}
export const over = async (key: string, max: number, windowMs: number) => (await bump(key, windowMs)) > max;
export const blocked = async (key: string, max: number) => {
  const r = await get<{ n: number; reset_at: number }>("SELECT n,reset_at FROM rate_limits WHERE key=$1", [key]);
  return !!r && r.reset_at > Date.now() && r.n >= max;
};
export const refundLimit = (key: string) => execute("UPDATE rate_limits SET n=GREATEST(n-1,0) WHERE key=$1", [key]);
export const clearLimit = (key: string) => execute("DELETE FROM rate_limits WHERE key=$1", [key]);

// ---------- Login-Schutz ----------
// Die Versuche werden VOR dem Hashen gezählt (atomar). So kann ein Schwung paralleler Anfragen die Grenze nicht unterlaufen.
// Drei Zähler: Konto+IP (ein Angreifer sperrt damit nur sich selbst aus, nicht dich), IP allgemein, und das Konto insgesamt
// mit hoher Schwelle gegen verteiltes Raten.
export const LOGIN_MAX = { acctIp: 10, ip: 30, acct: 100 };
export const loginKeys = (email: string, ip: string) => {
  const h = sha(email).slice(0, 16);
  return { acctIp: `login:acct:${h}:${sha(ip).slice(0, 12)}`, ip: "login:ip:" + ip, acct: "login:acctall:" + h };
};
/** true = der Versuch ist erlaubt (und wurde gezählt) */
export async function reserveLogin(email: string, ip: string) {
  const k = loginKeys(email, ip), w = 9e5;
  const [a, b, c] = [await bump(k.acctIp, w), await bump(k.ip, w), await bump(k.acct, w)];
  return a <= LOGIN_MAX.acctIp && b <= LOGIN_MAX.ip && c <= LOGIN_MAX.acct;
}
/** Nach erfolgreichem Login: die Zähler dieses Versuchs zurücknehmen */
export async function releaseLogin(email: string, ip: string) {
  const k = loginKeys(email, ip);
  await clearLimit(k.acctIp); await refundLimit(k.ip); await refundLimit(k.acct);
}

// ---------- Sitzungen ----------
export const SESSION_DAYS = Number(process.env.SESSION_DAYS ?? 30);      // absolute Lebensdauer
const IDLE_DAYS = Number(process.env.SESSION_IDLE_DAYS ?? 14);           // Ablauf bei Nichtbenutzung
export async function createSession(userId: number, ua: string) {
  const t = randomBytes(32).toString("base64url"), now = Date.now();
  await execute("INSERT INTO sessions(token_hash,user_id,expires_at,created_at,last_seen,ua) VALUES($1,$2,$3,$4,$5,$6)",
    [sha(t), userId, now + SESSION_DAYS * 864e5, now, now, ua.slice(0, 200)]);
  return t;
}
export async function findSession(token: string) {
  const now = Date.now();
  const r = await get<{ id: number; user_id: number; last_seen: number }>(
    "SELECT id,user_id,last_seen FROM sessions WHERE token_hash=$1 AND expires_at>$2 AND last_seen>$3",
    [sha(token), now, now - IDLE_DAYS * 864e5]);
  if (!r) return null;
  if (now - r.last_seen > 36e5) await execute("UPDATE sessions SET last_seen=$1 WHERE id=$2", [now, r.id]);
  return { id: r.id as number, userId: r.user_id as number };
}

// ---------- API-Tokens (mit Ablaufdatum) ----------
export type Scope = "mcp" | "ingest";
export async function createToken(userId: number, name: string, days: number, scope: Scope = "mcp") {
  const token = "nt_" + randomBytes(24).toString("base64url"), exp = Date.now() + days * 864e5;
  const r = await get<{ id: number }>("INSERT INTO api_tokens(user_id,name,token_hash,expires_at,scope) VALUES($1,$2,$3,$4,$5) RETURNING id",
    [userId, name, sha(token), exp, scope]);
  return { id: r!.id, token, expires_at: exp, scope };
}
export async function authToken(token: string, scope: Scope = "mcp") {
  const r = await get<{ id: number; user_id: number }>(
    "SELECT id,user_id FROM api_tokens WHERE token_hash=$1 AND scope=$2 AND (expires_at IS NULL OR expires_at>$3)",
    [sha(token), scope, Date.now()]);
  return r ? { id: r.id as number, userId: r.user_id as number } : null;
}

// ---------- Registrierung: closed (Standard) | invite (mit INVITE_CODE) | open ----------
const REG = ["open", "invite"].includes(process.env.REGISTRATION ?? "") ? (process.env.REGISTRATION as string) : "closed";
const INVITE = process.env.INVITE_CODE ?? "";
export const userCount = async () => Number((await get<{ c: string }>("SELECT COUNT(*) c FROM users"))!.c);
let setupCode = "";
// Code, der gerade für die Registrierung gilt. Solange kein Konto existiert, ist das INVITE_CODE oder ein zufälliger Einrichtungscode im Server-Log.
export async function regCode() {
  if ((await userCount()) > 0) return INVITE;
  if (INVITE) return INVITE;
  if (!setupCode) { setupCode = randomBytes(9).toString("base64url"); console.log(`\n>>> EINRICHTUNGSCODE für das erste Konto: ${setupCode}\n`); }
  return setupCode;
}
export async function regMode(): Promise<"open" | "code" | "closed"> {
  if (REG === "open") return "open";
  if ((await userCount()) === 0) return "code";
  return REG === "invite" && INVITE ? "code" : "closed";
}
export const isSetup = async () => (await userCount()) === 0;
export function warnConfig() {
  if (REG === "open") console.warn("WARNUNG: REGISTRATION=open, jeder darf sich registrieren.");
  if (REG === "invite" && !INVITE) console.warn("WARNUNG: REGISTRATION=invite ohne INVITE_CODE, Registrierung bleibt geschlossen.");
}

export async function cleanup() {
  const now = Date.now();
  await execute("DELETE FROM sessions WHERE expires_at<$1 OR last_seen<$2", [now, now - IDLE_DAYS * 864e5]);
  await execute("DELETE FROM rate_limits WHERE reset_at<$1", [now]);
}
