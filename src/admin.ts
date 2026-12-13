// Verwaltung per Kommandozeile (ohne E-Mail-Versand):
//   docker compose exec app node src/admin.ts list-users
//   docker compose exec app node src/admin.ts create-user <email>
//   docker compose exec app node src/admin.ts reset-password <email>
//   docker compose exec app node src/admin.ts delete-user <email> --yes
import { randomBytes } from "node:crypto";
import { db } from "./db.ts";
import { hashPw } from "./auth.ts";

const [cmd, emailArg, flag] = process.argv.slice(2);
const email = emailArg?.toLowerCase();
const temp = () => randomBytes(12).toString("base64url");
const find = () => db.prepare("SELECT id FROM users WHERE email=?").get(email) as any;

if (cmd === "list-users") {
  console.table(db.prepare("SELECT id,email,tz,created_at FROM users ORDER BY id").all());
} else if (cmd === "create-user" && email) {
  const pw = temp();
  try { db.prepare("INSERT INTO users(email,pw) VALUES(?,?)").run(email, await hashPw(pw)); }
  catch { console.error("Konto existiert bereits."); process.exit(1); }
  console.log(`Konto angelegt.\nE-Mail:    ${email}\nPasswort:  ${pw}\nBitte nach dem ersten Login im Tab "Verbinden" ändern.`);
} else if (cmd === "reset-password" && email) {
  const u = find(); if (!u) { console.error("Konto nicht gefunden."); process.exit(1); }
  const pw = temp();
  db.prepare("UPDATE users SET pw=? WHERE id=?").run(await hashPw(pw), u.id);
  db.prepare("DELETE FROM sessions WHERE user_id=?").run(u.id);   // alle Geräte abmelden
  db.prepare("DELETE FROM rate_limits WHERE key LIKE 'login:%'").run();
  console.log(`Neues Passwort für ${email}: ${pw}\nAlle Sitzungen wurden beendet. API-Tokens bleiben gültig, bei Verdacht im Tab "Verbinden" widerrufen.`);
} else if (cmd === "delete-user" && email && flag === "--yes") {
  const u = find(); if (!u) { console.error("Konto nicht gefunden."); process.exit(1); }
  db.prepare("DELETE FROM users WHERE id=?").run(u.id);          // Einträge, Sitzungen, Tokens: ON DELETE CASCADE
  console.log(`${email} und alle zugehörigen Daten wurden gelöscht.`);
} else {
  console.log("Befehle: list-users | create-user <email> | reset-password <email> | delete-user <email> --yes");
}
