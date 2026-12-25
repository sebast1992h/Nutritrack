import http from "node:http";
import { readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize } from "node:path";
import { z } from "zod";
import { get, all, execute } from "./db.ts";
import { migrateSqliteIfPresent } from "./migrate-sqlite.ts";
import * as core from "./core.ts";
import * as auth from "./auth.ts";
import { clientIp } from "./ip.ts";
import { handleMcp } from "./mcp.ts";
import { handleChat, chatState, chatEnabled, giveConsent, ChatError } from "./chat.ts";
import * as off from "./off.ts";
import * as health from "./health.ts";
import * as telegram from "./telegram.ts";
import { exportAll } from "./export.ts";
import * as extras from "./extras.ts";
import * as recipes from "./recipes.ts";
import { weekGoal, calibration, dismissCheckin } from "./coach.ts";
import { report, exportCsv } from "./report.ts";
import { reportPdf } from "./report-pdf.ts";
import { listAudit, undoAuditEvent, type Actor } from "./audit.ts";

const PORT = Number(process.env.PORT ?? 3000);
const SECURE = (process.env.PUBLIC_URL ?? "").startsWith("https://");
const TRUST_PROXY = process.env.TRUST_PROXY === "1";   // nur hinter Caddy/Tunnel aktivieren
const PUB = join(import.meta.dirname, "..", "public");
const MIME: Record<string, string> = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".json": "application/json", ".webmanifest": "application/manifest+json", ".png": "image/png", ".wasm": "application/wasm", ".svg": "image/svg+xml" };

class HttpError extends Error { status: number; constructor(status: number, msg: string) { super(msg); this.status = status; } }
const send = (res: http.ServerResponse, status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }); res.end(JSON.stringify(body)); };
async function readJson(req: http.IncomingMessage) {
  const chunks: Buffer[] = []; let n = 0;
  for await (const c of req) { n += c.length; if (n > 1e6) throw new HttpError(413, "Anfrage zu groß"); chunks.push(c); }
  const s = Buffer.concat(chunks).toString();
  try { return s ? JSON.parse(s) : {}; } catch { throw new HttpError(400, "Ungültiges JSON"); }
}
const cookie = (req: http.IncomingMessage, name: string) => req.headers.cookie?.split(";").map((c) => c.trim().split("=")).find(([k]) => k === name)?.[1];
let ipWarned = false;
const ipOf = (req: http.IncomingMessage) => {
  const r = clientIp(req.socket.remoteAddress || "?", req.headers["x-forwarded-for"], TRUST_PROXY);
  if (r.warn && !ipWarned) { ipWarned = true; console.warn("WARNUNG: " + r.warn); }
  return r.ip;
};
const tooMany = () => new HttpError(429, "Zu viele Versuche. Bitte später erneut versuchen.");

async function session(req: http.IncomingMessage) {
  const sid = cookie(req, "sid");
  const s = sid ? await auth.findSession(sid) : null;
  const user = s ? await core.getUser(s.userId) : undefined;
  return user ? { user, sid: s!.id } : null;
}
async function startSession(req: http.IncomingMessage, res: http.ServerResponse, userId: number) {
  const t = await auth.createSession(userId, String(req.headers["user-agent"] ?? ""));
  res.setHeader("Set-Cookie", `sid=${t}; HttpOnly; Path=/; SameSite=Lax; Max-Age=${auth.SESSION_DAYS * 86400}${SECURE ? "; Secure" : ""}`);
}
async function assertRegistration(invite?: string) {
  const m = await auth.regMode();
  if (m === "closed") throw new HttpError(403, "Die Registrierung ist geschlossen.");
  if (m === "code" && !(invite && auth.safeEq(invite, await auth.regCode()))) throw new HttpError(403, "Code ungültig");
}

const email = z.string().email().max(200).transform((s) => s.toLowerCase());
const Register = z.object({ email, password: z.string().min(10, "Passwort: mindestens 10 Zeichen").max(200), invite: z.string().max(200).optional(), tz: z.string().refine(core.validTz).optional() });
const Login = z.object({ email, password: z.string().min(1).max(200) });
const NewPw = z.string().min(10, "Neues Passwort: mindestens 10 Zeichen").max(200);

async function api(req: http.IncomingMessage, res: http.ServerResponse, m: string, p: string, url: URL) {
  if ((m === "POST" || m === "PUT") && !(req.headers["content-type"] ?? "").includes("application/json")) throw new HttpError(415, "JSON erforderlich");
  const ip = ipOf(req);

  if (p === "/api/config" && m === "GET") return send(res, 200, { registration: await auth.regMode(), setup: await auth.isSetup() });
  if (p === "/api/register" && m === "POST") {
    if (await auth.over("reg:ip:" + ip, 5, 36e5)) throw tooMany();
    const b = Register.parse(await readJson(req));
    await assertRegistration(b.invite);
    const pw = await auth.hashPw(b.password);
    await assertRegistration(b.invite);            // Zustand kann sich während des Hashens geändert haben (erstes Konto)
    try {
      const r = await get<{ id: number }>("INSERT INTO users(email,pw,tz) VALUES($1,$2,$3) RETURNING id",
        [b.email, pw, b.tz ?? "Europe/Berlin"]);
      await startSession(req, res, r!.id);
    } catch (e) { throw new HttpError(409, String(e).includes("UNIQUE") ? "E-Mail bereits registriert" : "Registrierung fehlgeschlagen"); }
    return send(res, 201, { ok: true });
  }
  if (p === "/api/login" && m === "POST") {
    const b = Login.parse(await readJson(req));
    if (!(await auth.reserveLogin(b.email, ip))) throw tooMany();
    const row = await get<{ id: number; pw: string }>("SELECT id,pw FROM users WHERE email=$1", [b.email]);
    let ok = false, rehash = false;
    if (row) ({ ok, rehash } = await auth.checkPw(b.password, row.pw)); else await auth.dummyCheck(b.password);
    if (!ok) throw new HttpError(401, "E-Mail oder Passwort falsch");
    await auth.releaseLogin(b.email, ip);
    if (rehash) { try { await execute("UPDATE users SET pw=$1 WHERE id=$2", [await auth.hashPw(b.password), row!.id]); } catch (e) { if (!(e instanceof auth.Busy)) throw e; } }   // beim nächsten Login erneut
    await startSession(req, res, row!.id);
    return send(res, 200, { ok: true });
  }

  const s = await session(req);
  if (!s) throw new HttpError(401, "Nicht angemeldet");
  const u = s.user;
  const pwaActor: Actor = { actorType:"user", actorName:u.email, source:"pwa" };
  if (await auth.over("api:" + u.id, 600, 6e4)) throw tooMany();
  let mm: RegExpMatchArray | null;

  if (p === "/api/me" && m === "GET") return send(res, 200, { user: { ...u, chat: await chatState(u.id) } });
  if (p === "/api/chat/consent" && m === "POST") {
    if (!chatEnabled()) throw new HttpError(404, "Chat ist nicht aktiviert");
    await giveConsent(u.id);
    return send(res, 200, { ok: true });
  }
  if (p === "/api/chat" && m === "POST") {
    try { return send(res, 200, await handleChat(u, await readJson(req))); }
    catch (e) { if (e instanceof ChatError) throw new HttpError(e.status, e.message); throw e; }
  }
  if (p === "/api/logout" && m === "POST") {
    const sid = cookie(req, "sid"); if (sid) await execute("DELETE FROM sessions WHERE token_hash=$1", [auth.sha(sid)]);
    res.setHeader("Set-Cookie", "sid=; HttpOnly; Path=/; Max-Age=0"); return send(res, 200, { ok: true });
  }
  if (p === "/api/password" && m === "POST") {
    const b = z.object({ current: z.string().max(200), next: NewPw, revoke_tokens: z.boolean().default(false) }).parse(await readJson(req));
    if (!(await auth.reserveLogin(u.email, ip))) throw tooMany();
    const row = await get<{ pw: string }>("SELECT pw FROM users WHERE id=$1", [u.id]);
    if (!(await auth.checkPw(b.current, row!.pw)).ok) throw new HttpError(403, "Aktuelles Passwort ist falsch");
    await auth.releaseLogin(u.email, ip);
    if (b.current === b.next) throw new HttpError(400, "Das neue Passwort muss sich vom alten unterscheiden");
    await execute("UPDATE users SET pw=$1 WHERE id=$2", [await auth.hashPw(b.next), u.id]);
    await execute("DELETE FROM sessions WHERE user_id=$1 AND id<>$2", [u.id, s.sid]);
    if (b.revoke_tokens) await execute("DELETE FROM api_tokens WHERE user_id=$1", [u.id]);
    return send(res, 200, { ok: true, tokens_revoked: b.revoke_tokens });
  }
  if (p === "/api/tour" && m === "POST") {
    const b = z.object({ state: z.enum(["done", "skipped"]) }).parse(await readJson(req));
    await execute("UPDATE users SET tour_state=$1 WHERE id=$2", [b.state, u.id]);
    return send(res, 200, { ok: true, tour_state: b.state });
  }
  if (p === "/api/sessions" && m === "GET") {
    const rows = await all("SELECT id,created_at,last_seen,ua FROM sessions WHERE user_id=$1 ORDER BY last_seen DESC", [u.id]);
    return send(res, 200, { sessions: rows.map((r) => ({ ...r, created_at: Number(r.created_at), last_seen: Number(r.last_seen), current: r.id === s.sid })) });
  }
  if (p === "/api/sessions" && m === "DELETE") { await execute("DELETE FROM sessions WHERE user_id=$1 AND id<>$2", [u.id, s.sid]); return send(res, 200, { ok: true }); }
  if ((mm = p.match(/^\/api\/sessions\/(\d+)$/)) && m === "DELETE") { await execute("DELETE FROM sessions WHERE id=$1 AND user_id=$2", [Number(mm[1]), u.id]); return send(res, 200, { ok: true }); }
  if (p === "/api/profile" && m === "PUT") return send(res, 200, { user: await core.updateProfile(u, await readJson(req), pwaActor) });
  if (p === "/api/day" && m === "GET") return send(res, 200, await core.daySummary(u, core.D.optional().parse(url.searchParams.get("date") ?? undefined)));
  if (p === "/api/series" && m === "GET") {
    const to = core.D.default(core.nowIn(u.tz).day).parse(url.searchParams.get("to") ?? undefined);
    const days = Math.min(800, Math.max(1, Number(url.searchParams.get("days")) || 30));
    const from = core.D.default(core.addDays(to, -(days - 1))).parse(url.searchParams.get("from") ?? undefined);
    return send(res, 200, { rows: await core.series(u, from, to) });
  }
  if (p === "/api/entries/copy" && m === "POST") return send(res, 201, await extras.copyMeals(u, await readJson(req), pwaActor));
  if (p === "/api/suggestions" && m === "GET") return send(res, 200, await extras.suggestions(u));
  if (p === "/api/weekreview" && m === "GET") return send(res, 200, await extras.weekReview(u, core.D.optional().parse(url.searchParams.get("week") ?? undefined)));
  if (p === "/api/milestones" && m === "GET") return send(res, 200, await extras.milestones(u));
  if (p === "/api/measures" && m === "GET") return send(res, 200, { sites: await extras.measureOverview(u) });
  if (p === "/api/recipes" && m === "GET") return send(res, 200, { recipes: await recipes.listRecipes(u) });
  if (p === "/api/recipes" && m === "POST") return send(res, 201, await recipes.saveRecipe(u, await readJson(req)));
  if ((mm = p.match(/^\/api\/recipes\/(\d+)(?:\/(log|favorite))?$/))) {
    const id = Number(mm[1]);
    if (!mm[2] && m === "PUT") return send(res, 200, await recipes.saveRecipe(u, await readJson(req), id));
    if (!mm[2] && m === "DELETE") return send(res, 200, await recipes.deleteRecipe(u, id));
    if (mm[2] === "log" && m === "POST") return send(res, 201, await recipes.logRecipe(u, id, await readJson(req), pwaActor));
    if (mm[2] === "favorite" && m === "POST") return send(res, 201, await recipes.recipeToFavorite(u, id, pwaActor));
  }
  if ((mm = p.match(/^\/api\/entries\/(\w+)(?:\/(\d+))?$/)) && core.isKind(mm[1])) {
    const kind = mm[1], id = Number(mm[2]);
    if (m === "POST" && !mm[2]) return send(res, 201, await core.addEntry(u, kind, await readJson(req), "pwa", pwaActor));
    if (m === "PUT" && mm[2]) return send(res, 200, await core.updateEntry(u, kind, id, await readJson(req), pwaActor));
    if (m === "DELETE" && mm[2]) return send(res, 200, await core.deleteEntry(u, kind, id, pwaActor));
  }
  if (p === "/api/weekgoal" && m === "GET") return send(res, 200, await weekGoal(u));
  if (p === "/api/calibration/dismiss" && m === "POST") return send(res, 200, await dismissCheckin(u));
  if (p === "/api/calibration" && m === "GET") return send(res, 200, await calibration(u));
  if (p.startsWith("/api/telegram")) {
    const wrap = async (f: () => Promise<unknown>, code = 200) => { try { return send(res, code, await f()); } catch (e) { if (e instanceof telegram.TelegramError) throw new HttpError(e.status === 0 ? 502 : e.status, e.message); throw e; } };
    if (p === "/api/telegram" && m === "GET") return send(res, 200, await telegram.status(u));
    if (p === "/api/telegram" && m === "DELETE") return wrap(async () => { await telegram.unlink(u.id); return telegram.status(u); });
    if (p === "/api/telegram/link" && m === "POST") { if (await auth.over("tg:link:" + u.id, 10, 36e5)) throw tooMany(); return wrap(() => telegram.createLinkCode(u.id), 201); }
    if (p === "/api/telegram/settings" && m === "PUT") return wrap(async () => telegram.saveSettings(u, await readJson(req)));
    if (p === "/api/telegram/digest" && m === "PUT") return wrap(async () => telegram.saveDigest(u, await readJson(req)));
    if (p === "/api/telegram/digest/preview" && m === "POST") { if (await auth.over("tg:preview:" + u.id, 60, 6e4)) throw tooMany(); return wrap(async () => { const b = await readJson(req); return telegram.previewDigest(u, b && Object.keys(b as object).length ? b : undefined); }); }
    if (p === "/api/telegram/digest/test" && m === "POST") return wrap(async () => { await telegram.sendDigestNow(u); return { ok: true }; });
    if (p === "/api/telegram/test" && m === "POST") return wrap(async () => { await telegram.sendTest(u.id); return { ok: true }; });
  }
  if (p === "/api/export/all.zip" && m === "GET") {
    if (await auth.over("export:" + u.id, 5, 36e5)) throw tooMany();
    const buf = await exportAll(u);
    res.writeHead(200, { "content-type": "application/zip", "content-disposition": `attachment; filename="nutritrack-export-${core.nowIn(u.tz).day}.zip"`, "cache-control": "no-store", "content-length": buf.length });
    return void res.end(buf);
  }
  if (p === "/api/health" && m === "GET") return send(res, 200, await health.status(u));
  if (p === "/api/health/settings" && m === "PUT") return send(res, 200, await health.saveSettings(u, await readJson(req)));
  if (p === "/api/foods/search" && m === "GET") {
    if (await auth.over("foodsearch:" + u.id, 30, 6e4)) throw tooMany();
    try { return send(res, 200, { ...(await off.searchFoods(u.id, url.searchParams.get("q") ?? "")), off_enabled: off.offEnabled() }); }
    catch (e) { if (e instanceof off.ProductError) throw new HttpError(e.status, e.message); throw e; }
  }
  if ((mm = p.match(/^\/api\/barcode\/(\d+)$/)) && m === "GET") {
    if (await auth.over("barcode:" + u.id, 30, 6e4)) throw tooMany();
    try { const r = await off.lookup(u.id, mm[1]); return send(res, 200, { ...r, off_enabled: off.offEnabled() }); }
    catch (e) { if (e instanceof off.ProductError) throw new HttpError(e.status, e.message); throw e; }
  }
  if (p === "/api/products" && m === "POST") {
    try { return send(res, 201, await off.saveUserProduct(u.id, await readJson(req))); }
    catch (e) { if (e instanceof off.ProductError) throw new HttpError(e.status, e.message); throw e; }
  }
  if ((mm = p.match(/^\/api\/products\/(\d+)$/)) && m === "DELETE") {
    try { await off.deleteUserProduct(u.id, mm[1]); return send(res, 200, { ok: true }); }
    catch (e) { if (e instanceof off.ProductError) throw new HttpError(e.status, e.message); throw e; }
  }
  if ((p === "/api/report" || p === "/api/report.pdf" || p === "/api/export.csv") && m === "GET") {
    const to = core.D.default(core.nowIn(u.tz).day).parse(url.searchParams.get("to") ?? undefined);
    const from = core.D.default(core.addDays(to, -6)).parse(url.searchParams.get("from") ?? undefined);
    const bad = (e: unknown) => new HttpError(400, e instanceof Error ? e.message : "Ungültiger Zeitraum");
    const file = (type: string, name: string, body: string | Buffer) => { res.writeHead(200, { "content-type": type, "content-disposition": `attachment; filename="${name}"`, "cache-control": "no-store" }); res.end(body); };
    if (p === "/api/report") return send(res, 200, await report(u, from, to).catch((e) => { throw bad(e); }));
    if (p === "/api/report.pdf") { const r = await report(u, from, to).catch((e) => { throw bad(e); }); return file("application/pdf", `nutritrack-${from}_${to}.pdf`, await reportPdf(r, "")); }
    const kind = z.enum(["days", "meals"]).default("days").parse(url.searchParams.get("kind") ?? undefined);
    return file("text/csv; charset=utf-8", `nutritrack-${kind}-${from}_${to}.csv`, await exportCsv(u, from, to, kind).catch((e) => { throw bad(e); }));
  }
  if (p === "/api/forecast" && m === "GET") return send(res, 200, await core.forecast(u));
  if (p === "/api/audit" && m === "GET") {
    const limit = Math.min(500, Math.max(1, Number(url.searchParams.get("limit")) || 100));
    return send(res, 200, { events: await listAudit(u.id, limit) });
  }
  if ((mm = p.match(/^\/api\/audit\/(\d+)\/undo$/)) && m === "POST") {
    try { return send(res, 200, await undoAuditEvent(u.id, Number(mm[1]))); }
    catch (e) { throw new HttpError(409, (e as Error).message); }
  }
  if ((mm = p.match(/^\/api\/audit\/batch\/([^/]+)\/undo$/)) && m === "POST") {
    const events = await all<{ id:number }>("SELECT id FROM audit_events WHERE user_id=$1 AND batch_id=$2 AND status='active' ORDER BY id",
      [u.id,decodeURIComponent(mm[1])]);
    let undone = 0;
    for (const event of events) {
      try { await undoAuditEvent(u.id,event.id); undone++; } catch {}
    }
    return send(res, 200, { undone });
  }
  if (p === "/api/favorites" && m === "GET") return send(res, 200, { favorites: await core.listFavorites(u), frequent: await core.frequentMeals(u) });
  if (p === "/api/favorites" && m === "POST") return send(res, 201, await core.saveFavorite(u, await readJson(req), pwaActor));
  if ((mm = p.match(/^\/api\/favorites\/(\d+)$/)) && m === "DELETE") return send(res, 200, await core.deleteFavorite(u, Number(mm[1]), pwaActor));
  if (p === "/api/tokens" && m === "GET") return send(res, 200, { tokens: (await all<any>("SELECT id,name,scope,last_used,created_at,expires_at FROM api_tokens WHERE user_id=$1 ORDER BY id", [u.id])).map((t) => ({ ...t, expires_at: t.expires_at == null ? null : Number(t.expires_at) })) });
  if (p === "/api/tokens" && m === "POST") {
    const b = z.object({ name: z.string().min(1).max(60), days: z.number().int().min(1).max(365).default(90), scope: z.enum(["mcp", "ingest"]).default("mcp") }).parse(await readJson(req));
    return send(res, 201, await auth.createToken(u.id, b.name, b.days, b.scope)); // Klartext nur dieses eine Mal
  }
  if ((mm = p.match(/^\/api\/tokens\/(\d+)$/)) && m === "DELETE") { await execute("DELETE FROM api_tokens WHERE id=$1 AND user_id=$2", [Number(mm[1]), u.id]); return send(res, 200, { ok: true }); }
  throw new HttpError(404, "Nicht gefunden");
}

async function mcp(req: http.IncomingMessage, res: http.ServerResponse, m: string) {
  if (m !== "POST") { res.setHeader("Allow", "POST"); throw new HttpError(405, "Nur POST"); }
  const ip = ipOf(req), fk = "mcp:fail:" + ip;
  if (await auth.blocked(fk, 30)) throw tooMany();
  const auth_ = req.headers.authorization ?? "";
  const tok = auth_.startsWith("Bearer ") ? auth_.slice(7).trim() : "";
  const row = tok ? await auth.authToken(tok) : null;
  if (!row) { await auth.bump(fk, 6e5); res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"'); throw new HttpError(401, "Token fehlt, ist ungültig oder abgelaufen"); }
  if (await auth.over("mcp:tok:" + row.id, 120, 6e4)) { res.setHeader("Retry-After", "60"); throw tooMany(); }
  await execute("UPDATE api_tokens SET last_used=$1 WHERE id=$2", [new Date().toISOString(), row.id]);
  await handleMcp(req, res, row.userId, await readJson(req));
}

// Import aus dem iPhone-Kurzbefehl: nur mit Token vom Typ "ingest" (ein MCP-Token wird hier abgelehnt, ein Import-Token nicht für /mcp akzeptiert)
async function ingestHealth(req: http.IncomingMessage, res: http.ServerResponse, m: string) {
  if (m !== "POST") { res.setHeader("Allow", "POST"); throw new HttpError(405, "Nur POST"); }
  const ip = ipOf(req), fk = "ingest:fail:" + ip;
  if (await auth.blocked(fk, 30)) throw tooMany();
  const h = req.headers.authorization ?? "", tok = h.startsWith("Bearer ") ? h.slice(7).trim() : "";
  const row = tok ? await auth.authToken(tok, "ingest") : null;
  if (!row) { await auth.bump(fk, 6e5); res.setHeader("WWW-Authenticate", 'Bearer error="invalid_token"'); throw new HttpError(401, "Token fehlt, ist ungültig, abgelaufen oder hat nicht den Typ Import"); }
  if (!(req.headers["content-type"] ?? "").startsWith("application/json")) throw new HttpError(415, "Content-Type application/json erwartet");
  if (await auth.over("ingest:tok:" + row.id, 60, 6e4)) { res.setHeader("Retry-After", "60"); throw tooMany(); }
  await execute("UPDATE api_tokens SET last_used=$1 WHERE id=$2", [new Date().toISOString(), row.id]);
  const user = await core.getUser(row.userId);
  if (!user) throw new HttpError(401, "Konto nicht gefunden");
  return send(res, 200, await health.ingest(user, await readJson(req)));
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

async function main() {
await migrateSqliteIfPresent();
http.createServer(async (req, res) => {
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("Permissions-Policy", "camera=(self), microphone=(), geolocation=()");
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'");
  try {
    const url = new URL(req.url ?? "/", "http://x"), p = url.pathname, m = req.method ?? "GET";
    if (p === "/health") return send(res, 200, { ok: true });
    if (p === "/mcp") return await mcp(req, res, m);
    if (p === "/api/ingest/health") return await ingestHealth(req, res, m);
    if (p.startsWith("/api/")) return await api(req, res, m, p, url);
    return await serveStatic(res, p);
  } catch (e) {
    if (res.headersSent) return res.end();
    if (e instanceof HttpError) { if (e.status === 413) res.setHeader("connection", "close"); return send(res, e.status, { error: e.message }); } // Rest des zu großen Bodys nicht abwarten
    if (e instanceof auth.Busy) { res.setHeader("Retry-After", "5"); return send(res, 503, { error: "Der Server ist gerade ausgelastet. Bitte gleich erneut versuchen." }); }
    if (e instanceof core.UserError) return send(res, e.status, { error: e.message });
    if (e instanceof z.ZodError) return send(res, 400, { error: e.issues.map((i) => `${i.path.join(".") || "Eingabe"}: ${i.message}`).join("; ") });
    console.error(e); send(res, 500, { error: "Interner Fehler" });
  }
}).listen(PORT, () => console.log(`Nutritrack läuft auf Port ${PORT}`));

auth.warnConfig();
if (!existsSync(join(PUB, "vendor", "scanner.js"))) console.warn("Hinweis: Der Barcode-Scanner ist nicht gebaut (public/vendor fehlt). Bitte `npm run build:vendor` ausführen; ohne das geht nur die manuelle Eingabe.");
telegram.startTelegram();
await auth.regCode();
await auth.cleanup();
setInterval(() => void auth.cleanup(), 3600e3).unref();
}

main().catch((error) => {
  console.error("PostgreSQL konnte nicht initialisiert werden:", error);
  process.exit(1);
});
