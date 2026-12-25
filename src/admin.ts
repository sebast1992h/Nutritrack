// Verwaltung per Kommandozeile (ohne E-Mail-Versand):
//   docker compose exec app node src/admin.ts list-users
//   docker compose exec app node src/admin.ts create-user <email>
//   docker compose exec app node src/admin.ts reset-password <email> [--revoke-tokens]
//   docker compose exec app node src/admin.ts delete-user <email> --yes
import { randomBytes } from "node:crypto";
import { get, all, execute, initializeDatabase } from "./db.ts";
import { hashPw } from "./auth.ts";

const [cmd, emailArg, flag] = process.argv.slice(2);
const revoke = flag === "--revoke-tokens";
const email = emailArg?.toLowerCase();
const temp = () => randomBytes(12).toString("base64url");
async function main() {
  await initializeDatabase();
  const find = () => get<{ id: number }>("SELECT id FROM users WHERE email=$1", [email]);
  if (cmd === "list-users") {
    console.table(await all("SELECT id,email,tz,created_at FROM users ORDER BY id"));
  } else if (cmd === "create-user" && email) {
    const pw = temp();
    try { await execute("INSERT INTO users(email,pw) VALUES($1,$2)", [email, await hashPw(pw)]); }
    catch { console.error("Konto existiert bereits."); process.exit(1); }
    console.log(`Konto angelegt.\nE-Mail:    ${email}\nPasswort:  ${pw}\nBitte nach dem ersten Login im Tab "Verbinden" ändern.`);
  } else if (cmd === "reset-password" && email) {
    const u = await find(); if (!u) { console.error("Konto nicht gefunden."); process.exit(1); }
    const pw = temp();
    await execute("UPDATE users SET pw=$1 WHERE id=$2", [await hashPw(pw), u.id]);
    await execute("DELETE FROM sessions WHERE user_id=$1", [u.id]);
    await execute("DELETE FROM rate_limits WHERE key LIKE 'login:%'");
    if (revoke) await execute("DELETE FROM api_tokens WHERE user_id=$1", [u.id]);
    console.log(`Neues Passwort für ${email}: ${pw}\nAlle Sitzungen wurden beendet. ${revoke ? "Alle API-Tokens wurden widerrufen." : "API-Tokens bleiben gültig. Bei Verdacht erneut mit --revoke-tokens ausführen."}`);
  } else if (cmd === "delete-user" && email && flag === "--yes") {
    const u = await find(); if (!u) { console.error("Konto nicht gefunden."); process.exit(1); }
    await execute("DELETE FROM users WHERE id=$1", [u.id]);
    console.log(`${email} und alle zugehörigen Daten wurden gelöscht.`);
  } else {
    console.log("Befehle: list-users | create-user <email> | reset-password <email> [--revoke-tokens] | delete-user <email> --yes");
  }
}

main().catch((error) => { console.error(error); process.exit(1); });
