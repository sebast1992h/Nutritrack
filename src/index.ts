import http from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join, normalize } from "node:path";
import { z } from "zod";
import { backup, db } from "./db.ts";
import * as core from "./core.ts";
import * as auth from "./auth.ts";
import { handleMcp } from "./mcp.ts";

const PORT = Number(process.env.PORT ?? 3000);
const SECURE = (process.env.PUBLIC_URL ?? "").startsWith("https://");
const TRUST_PROXY = process.env.TRUST_PROXY === "1";   // nur hinter Caddy/Tunnel aktivieren
const PUB = join(import.meta.dirname, "..", "public");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".svg": "image/svg+xml" };

class HttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
const send = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
async function readJson(req: http.IncomingMessage) {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 1e6) throw new HttpError(413, "Anfrage zu groß"); chunks.push(c); }
  const s = Buffer.concat(chunks).toString();
  try { return s ? JSON.parse(s) : {}; } catch { throw new HttpError(400, "Ungültiges JSON"); }
}
const cookie = (req: http.IncomingMessage, name: string) => req.headers.cookie?.split(";").map((c) => c.trim().split("=")).find(([k]) => k === name)?.[1];
const ipOf = (req: http.IncomingMessage) => (TRUST_PROXY ? String(req.headers["x-forwarded-for"] ?? "").split(",").pop()?.trim() : "") || req.socket.remoteAddress || "?";
const tooMany = () => new HttpError(429, "Zu viele Versuche. Bitte später erneut versuchen.");

function session(req: http.IncomingMessage) {
  const sid = cookie(req, "sid");
  const s = sid ? auth.findSession(sid) : null;
  const user = s ? core.getUser(s.userId) : undefined;
  return user ? { user, sid: s!.id } : null;
}
function startSession(req: http.IncomingMessage, res: http.ServerResponse, userId: number) {
  const t = auth.createSession(userId, String(req.headers["user-agent"] ?? ""));
  res.setHeader("Set-Cookie", `sid=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${auth.SESSION_DAYS * 86400}${SECURE ? "; Secure" : ""}`);
}
function assertRegistration(invite?: string) {
  const m = auth.regMode();
  if (m === "closed") throw new HttpError(403, "Die Registrierung ist geschlossen.");
  if (m === "code" && !(invite && auth.safeEq(invite, auth.regCode()))) throw new HttpError(403, "Code ungültig");
}

const email = z.string().email().max(200).transform((s) => s.toLowerCase());
const Register = z.object({ email, password: z.string().min(10, "Passwort: mindestens 10 Zeichen").max(200), invite: z.string().max(200).optional(), tz: z.string().refine(core.validTz).optional() });
const Login = z.object({ email, password: z.string().min(1).max(200) });
const NewPw = z.string().min(10, "Neues Passwort: mindestens 10 Zeichen").max(200);

async function api(req: http.IncomingMessage, res: http.ServerResponse, m: string, p: string, url: URL) {
  if ((m === "POST" || m === "PUT") && !(req.headers["content-type"] ?? "").includes("application/json")) throw new HttpError(415, "JSON erforderlich");
  const ip = ipOf(req);

  if (p === "/api/config" && m === "GET") return send(res, 200, { registration: auth.regMode(), setup: auth.isSetup() });
  if (p === "/api/register" && m === "POST") {
    if (auth.over("reg:ip:" + ip, 5, 36e5)) throw tooMany();
    const b = Register.parse(await readJson(req));
    assertRegistration(b.invite);
    const pw = await auth.hashPw(b.password);
    assertRegistration(b.invite);            // Zustand kann sich während des Hashens geändert haben (erstes Konto)
    try {
      const r = db.prepare("INSERT INTO users(email,pw,tz) VALUES(?,?,?)").run(b.email, pw, b.tz ?? "Europe/Berlin");
      startSession(req, res, Number(r.lastInsertRowid));
    } catch (e) { throw new HttpError(409, String(e).includes("UNIQUE") ? "E-Mail bereits registriert" : "Registrierung fehlgeschlagen"); }
    return send(res, 201, { ok: true });
  }
  if (p === "/api/login" && m === "POST") {
    const b = Login.parse(await readJson(req));
    const ak = "login:acct:" + auth.sha(b.email).slice(0, 16), ik = "login:ip:" + ip;
    if (auth.blocked(ak, 10) || auth.blocked(ik, 30)) throw tooMany();   // 10 Fehlversuche pro Konto, 30 pro IP in 15 Minuten
    const row = db.prepare("SELECT id, pw FROM users WHERE email=?").get(b.email) as any;
    let ok = false, rehash = false;
    if (row) ({ ok, rehash } = await auth.checkPw(b.password, row.pw)); else await auth.dummyCheck(b.password);
    if (!ok) { auth.bump(ak, 9e5); auth.bump(ik, 9e5); throw new HttpError(401, "E-Mail oder Passwort falsch"); }
    auth.clearLimit(ak);
    if (rehash) db.prepare("UPDATE users SET pw=? WHERE id=?").run(await auth.hashPw(b.password), row.id);
    startSession(req, res, row.id);
    return send(res, 200, { ok: true });
  }

  const s = session(req);
  if (!s) throw new HttpError(401, "Nicht angemeldet");
  const u = s.user;
  if (auth.over("api:" + u.id, 600, 6e4)) throw tooMany();
  let mm: RegExpMatchArray | null;

  if (p === "/api/me" && m === "GET") return send(res, 200, { user: u });
  if (p === "/api/logout" && m === "POST") {
    const sid = cookie(req, "sid"); if (sid) db.prepare("DELETE FROM sessions WHERE token_hash=?").run(auth.sha(sid));
    res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; Max-Age=0"); return send(res, 200, { ok: true });
  }
  if (p === "/api/password" && m === "POST") {
    const b = z.object({ current: z.string().max(200), next: NewPw }).parse(await readJson(req));
    const ak = "login:acct:" + auth.sha(u.email).slice(0, 16);
    if (auth.blocked(ak, 10)) throw tooMany();
    const row = db.prepare("SELECT pw FROM users WHERE id=?").get(u.id) as any;
    if (!(await auth.checkPw(b.current, row.pw)).ok) { auth.bump(ak, 9e5); throw new HttpError(403, "Aktuelles Passwort ist falsch"); }
    if (b.current === b.next) throw new HttpError(400, "Das neue Passwort muss sich vom alten unterscheiden");
    db.prepare("UPDATE users SET pw=? WHERE id=?").run(await auth.hashPw(b.next), u.id);
    db.prepare("DELETE FROM sessions WHERE user_id=? AND rowid<>?").run(u.id, s.sid);   // alle anderen Geräte abmelden
    return send(res, 200, { ok: true });
  }
  if (p === "/api/sessions" && m === "GET") {
    const rows = db.prepare("SELECT rowid AS id, created_at, last_seen, ua FROM sessions WHERE user_id=? ORDER BY last_seen DESC").all(u.id) as any[];
    return send(res, 200, { sessions: rows.map((r) => ({ ...r, current: r.id === s.sid })) });
  }
  if (p === "/api/sessions" && m === "DELETE") { db.prepare("DELETE FROM sessions WHERE user_id=? AND rowid<>?").run(u.id, s.sid); return send(res, 200, { ok: true }); }
  if ((mm = p.match(/^\/api\/sessions\/(\d+)$/)) && m === "DELETE") { db.prepare("DELETE FROM sessions WHERE rowid=? AND user_id=?").run(Number(mm[1]), u.id); return send(res, 200, { ok: true }); }
  if (p === "/api/profile" && m === "PUT") return send(res, 200, { user: core.updateProfile(u, await readJson(req)) });
  if (p === "/api/day" && m === "GET") return send(res, 200, core.daySummary(u, core.D.optional().parse(url.searchParams.get("date") ?? undefined)));
  if (p === "/api/series" && m === "GET") {
    const to = core.D.default(core.nowIn(u.tz).day).parse(url.searchParams.get("to") ?? undefined);
    const days = Math.min(800, Math.max(1, Number(url.searchParams.get("days")) || 30));
    const from = core.D.default(core.addDays(to, -(days - 1))).parse(url.searchParams.get("from") ?? undefined);
    return send(res, 200, { rows: core.series(u, from, to) });
  }
  if ((mm = p.match(/^\/api\/entries\/(\w+)(?:\/(\d+))?$/)) && core.isKind(mm[1])) {
    const kind = mm[1], id = Number(mm[2]);
    if (m === "POST" && !mm[2]) return send(res, 201, core.addEntry(u, kind, await readJson(req), "pwa"));
    if (m === "PUT" && mm[2]) return send(res, 200, core.updateEntry(u, kind, id, await readJson(req)));
    if (m === "DELETE" && mm[2]) return send(res, 200, core.deleteEntry(u, kind, id));
  }
  if (p === "/api/forecast" && m === "GET") return send(res, 200, core.forecast(u));
  if (p === "/api/favorites" && m === "GET") return send(res, 200, { favorites: core.listFavorites(u), frequent: core.frequentMeals(u) });
  if (p === "/api/favorites" && m === "POST") return send(res, 201, core.saveFavorite(u, await readJson(req)));
  if ((mm = p.match(/^\/api\/favorites\/(\d+)$/)) && m === "DELETE") return send(res, 200, core.deleteFavorite(u, Number(mm[1])));
  if (p === "/api/tokens" && m === "GET") return send(res, 200, { tokens: db.prepare("SELECT id,name,last_used,created_at,expires_at FROM api_tokens WHERE user_id=? ORDER BY id").all(u.id) });
  if (p === "/api/tokens" && m === "POST") {
    const b = z.object({ name: z.string().min(1).max(60), days: z.number().int().min(1).max(365).default(90) }).parse(await readJson(req));
    return send(res, 201, auth.createToken(u.id, b.name, b.days)); // Klartext nur dieses eine Mal
  }
  if ((mm = p.match(/^\/api\/tokens\/(\d+)$/)) && m === "DELETE") { db.prepare("DELETE FROM api_tokens WHERE id=? AND user_id=?").run(Number(mm[1]), u.id); return send(res, 200, { ok: true }); }
  throw new HttpError(404, "Nicht gefunden");
}

async function mcp(req: http.IncomingMessage, res: http.ServerResponse, m: string) {
  if (m !== "POST") { res.setHeader("Allow", "POST"); throw new HttpError(405, "Nur POST"); }
  const ip = ipOf(req), fk = "mcp:fail:" + ip;
  if (auth.blocked(fk, 30)) throw tooMany();                                 // 30 ungültige Tokens pro 10 Minuten und IP
  const auth_ = req.headers.authorization ?? "";
  const tok = auth_.startsWith("Bearer ") ? auth_.slice(7).trim() : "";
  const row = tok ? auth.authToken(tok) : null;
  if (!row) { auth.bump(fk, 6e5); res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"'); throw new HttpError(401, "Token fehlt, ist ungültig oder abgelaufen"); }
  if (auth.over("mcp:tok:" + row.id, 120, 6e4)) { res.setHeader("Retry-After", "60"); throw tooMany(); }   // 120 Anfragen pro Minute und Token
  db.prepare("UPDATE api_tokens SET last_used=? WHERE id=?").run(new Date().toISOString(), row.id);
  await handleMcp(req, res, row.userId, await readJson(req));
}

async function serveStatic(res: http.ServerResponse, p: string) {
  const f = normalize(join(PUB, p === "/" ? "index.html" : p));
  if (!f.startsWith(PUB)) throw new HttpError(403, "Verboten");
  try {
    const data = await readFile(f);
    res.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream", "cache-control": "no-cache" });
    res.end(data);
  } catch { throw new HttpError(404, "Nicht gefunden"); }
}

http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Content-Security-Policy", "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const url = new URL(req.url ?? "/", "http://x"), p = url.pathname, m = req.method ?? "GET";
    if (p === "/health") return send(res, 200, { ok: true });
    if (p === "/mcp") return await mcp(req, res, m);
    if (p.startsWith("/api/")) return await api(req, res, m, p, url);
    return await serveStatic(res, p);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) return send(res, e.status, { error: e.message });
    if (e instanceof z.ZodError) return send(res, 400, { error: e.issues.map((i) => `${i.path.join(".") || "Eingabe"}: ${i.message}`).join("; ") });
    console.error(e); send(res, 500, { error: "Interner Fehler" });
  }
}).listen(PORT, () => console.log(`Nutritrack läuft auf Port ${PORT}`));

auth.warnConfig();
auth.regCode();                      // gibt bei leerer Datenbank den Einrichtungscode im Log aus
auth.cleanup(); backup();
setInterval(auth.cleanup, 3600e3).unref();
setInterval(backup, 6 * 3600e3).unref();
