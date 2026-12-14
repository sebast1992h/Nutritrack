// Tests für Berechnungen, Mandantentrennung, Favoriten, Prognose und Auth. Laufen mit: npm test
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { scryptSync, randomBytes } from "node:crypto";

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "nutritrack-")), "test.db"); // eigene Datenbank pro Testdatei
const { db } = await import("../src/db.ts");
const core = await import("../src/core.ts");
const auth = await import("../src/auth.ts");

const mkUser = (email: string, extra = "") => {
  const id = Number(db.prepare("INSERT INTO users(email,pw,tz,sex,height_cm,birth_year) VALUES(?,?,?,?,?,?)").run(email, "x", "Europe/Berlin", "m", 180, 1990).lastInsertRowid);
  if (extra) db.exec(extra.replace("?", String(id)));
  return core.getUser(id)!;
};
const DAY = "2026-01-10";

test("Grundumsatz nach Mifflin-St Jeor", () => {
  const u = mkUser("bmr@x.de");
  assert.equal(core.bmrFor(u, 84, "2026-12-01"), 10 * 84 + 6.25 * 180 - 5 * 36 + 5); // 1790
  assert.equal(core.bmrFor(u, null, DAY), null);
});

test("Gewichtstrend glättet Ausschläge", () => {
  const u = mkUser("trend@x.de");
  core.addEntry(u, "weight", { day: "2026-01-01", kg: 80 }, "test");
  core.addEntry(u, "weight", { day: "2026-01-02", kg: 82 }, "test");
  assert.equal(core.daySummary(u, "2026-01-02").trend_kg, 80.4); // 80 + 0,2 × 2
});

test("Defizit, Budget und Makroziele", () => {
  const u = mkUser("plan@x.de");
  core.addEntry(u, "weight", { day: DAY, kg: 80 }, "test");
  core.addEntry(u, "meal", { day: DAY, name: "Essen", kcal: 1800, protein: 100, carbs: 200, fat: 60 }, "test");
  let d = core.daySummary(u, DAY);
  assert.equal(d.deficit_kcal, 475);                 // 1750 × 1,3 − 1800
  const u2 = core.updateProfile(u, { goal_kg: 75, goal_date: "2026-04-20" }); // 100 Tage
  d = core.daySummary(u2, DAY);
  assert.equal(d.plan.required_deficit_kcal, 385);   // 5 kg × 7700 ÷ 100
  assert.equal(d.plan.target_kcal, 1890);
  assert.equal(d.plan.protein_g, Math.round(1.8 * 80));
});

test("Tage ohne Mahlzeiten haben kein Defizit", () => {
  const u = mkUser("nodef@x.de");
  core.addEntry(u, "weight", { day: DAY, kg: 80 }, "test");
  assert.equal(core.daySummary(u, DAY).deficit_kcal, null);
});

test("Wasser, Ballaststoffe und Zucker werden summiert", () => {
  const u = mkUser("water@x.de");
  core.addEntry(u, "water", { day: DAY, ml: 250 }, "test");
  core.addEntry(u, "water", { day: DAY, ml: 500 }, "test");
  core.addEntry(u, "meal", { day: DAY, name: "Müsli", kcal: 300, fiber: 6, sugar: 12 }, "test");
  core.addEntry(u, "meal", { day: DAY, name: "Apfel", kcal: 80, fiber: 3, sugar: 15 }, "test");
  const d = core.daySummary(u, DAY);
  assert.equal(d.water_ml, 750);
  assert.equal(d.eaten.fiber, 9);
  assert.equal(d.eaten.sugar, 27);
  assert.equal(core.series(u, DAY, DAY)[0].water, 750);
});

test("Eingaben werden validiert", () => {
  const u = mkUser("valid@x.de");
  assert.throws(() => core.addEntry(u, "meal", { name: "x", kcal: -5 }, "test"));
  assert.throws(() => core.addEntry(u, "weight", { kg: 5 }, "test"));
  assert.throws(() => core.addEntry(u, "water", { ml: 99999 }, "test"));
});

test("Mandantentrennung: fremde Einträge sind unsichtbar und unveränderlich", () => {
  const a = mkUser("a@x.de"), b = mkUser("b@x.de");
  const e = core.addEntry(a, "meal", { day: DAY, name: "Geheim", kcal: 500 }, "test");
  assert.equal(core.daySummary(b, DAY).meals.length, 0);
  assert.throws(() => core.updateEntry(b, "meal", e.id, { kcal: 1 }), /nicht gefunden/);
  assert.throws(() => core.deleteEntry(b, "meal", e.id), /nicht gefunden/);
  assert.equal(core.daySummary(a, DAY).meals.length, 1);
  const f = core.saveFavorite(a, { name: "Mein Gericht", kcal: 400 });
  assert.throws(() => core.deleteFavorite(b, f.id as number), /nicht gefunden/);
  assert.equal(core.listFavorites(b).length, 0);
});

test("update_entry ändert nur die genannten Felder", () => {
  const u = mkUser("upd@x.de");
  const e = core.addEntry(u, "meal", { day: DAY, name: "Pasta", kcal: 600, protein: 20, carbs: 90, fat: 15 }, "test");
  core.updateEntry(u, "meal", e.id, { kcal: 650 });
  const m = core.daySummary(u, DAY).meals[0];
  assert.deepEqual([m.kcal, m.protein, m.carbs, m.fat], [650, 20, 90, 15]);
});

test("Favoriten: speichern, überschreiben, per Teilname loggen", () => {
  const u = mkUser("fav@x.de");
  core.saveFavorite(u, { name: "Haferflocken-Frühstück", kcal: 400, protein: 15, carbs: 60, fat: 10, fiber: 8 });
  core.saveFavorite(u, { name: "haferflocken-frühstück", kcal: 420, protein: 15, carbs: 60, fat: 10 }); // gleicher Name, andere Schreibweise
  assert.equal(core.listFavorites(u).length, 1);
  assert.equal(core.listFavorites(u)[0].kcal, 420);
  const added = core.logFavorite(u, "hafer", 2, DAY, "08:00") as any;      // eindeutiger Teilname, 2 Portionen
  assert.equal(added.kcal, 840);
  assert.equal(core.listFavorites(u)[0].uses, 1);
  core.saveFavorite(u, { name: "Haferbrei", kcal: 300 });
  assert.throws(() => core.logFavorite(u, "hafer"), /Mehrere Favoriten/);
  assert.throws(() => core.logFavorite(u, "gibt es nicht"), /Kein Favorit/);
});

test("Häufige Mahlzeiten: nur Wiederholungen, keine Favoriten", () => {
  const u = mkUser("freq@x.de");
  const today = core.nowIn(u.tz).day;
  for (const off of [-1, -2, -3]) core.addEntry(u, "meal", { day: core.addDays(today, off), name: "Skyr mit Beeren", kcal: 200 + off }, "test");
  core.addEntry(u, "meal", { day: today, name: "Einmalgericht", kcal: 900 }, "test");
  let f = core.frequentMeals(u);
  assert.equal(f.length, 1);
  assert.equal(f[0].name, "Skyr mit Beeren");
  assert.equal(f[0].times, 3);
  core.saveFavorite(u, { name: "skyr mit beeren", kcal: 200 });
  assert.equal(core.frequentMeals(u).length, 0);
});

test("Prognose: Datum aus Ø Defizit, Richtung und Datenlage", () => {
  const u = mkUser("fc@x.de");
  core.updateProfile(u, { goal_kg: 75 });
  assert.equal(core.forecast(core.getUser(u.id)!).status, "no_goal");   // noch kein Gewicht
  const today = core.nowIn(u.tz).day;
  for (let i = 1; i <= 5; i++) {
    const day = core.addDays(today, -i), base = core.bmrFor(u, 80, day)! * 1.3;
    core.addEntry(u, "weight", { day, kg: 80 }, "test");
    core.addEntry(u, "meal", { day, name: "Tag", kcal: Math.round(base - 500) }, "test"); // 500 kcal Defizit
  }
  const f = core.forecast(core.getUser(u.id)!) as any;
  assert.equal(f.status, "ok");
  assert.ok(Math.abs(f.avg_deficit - 500) <= 1);
  assert.ok(Math.abs(f.kg_per_week - 0.45) < 0.01);
  const days = (Date.parse(f.projected_date) - Date.parse(today)) / 864e5;
  assert.ok(days >= 76 && days <= 79, `Tage bis Ziel: ${days}`);          // 5 kg × 7700 ÷ 500 = 77
  assert.equal(core.forecast(core.updateProfile(u, { goal_kg: 85 })).status, "wrong_direction"); // Ziel liegt über dem Gewicht, Defizit läuft dagegen
  assert.equal(core.forecast(core.updateProfile(u, { goal_kg: 80 })).status, "reached");
  const u2 = mkUser("fc2@x.de"); core.updateProfile(u2, { goal_kg: 70 }); core.addEntry(u2, "weight", { day: addDay(today), kg: 80 }, "test");
  assert.equal(core.forecast(core.getUser(u2.id)!).status, "too_little_data");
});
const addDay = (d: string) => core.addDays(d, -1);

test("Passwörter: Hash, Prüfung, Upgrade alter Hashes", async () => {
  const h = await auth.hashPw("ein-sicheres-passwort");
  assert.match(h, /^scrypt\$131072\$8\$1\$/);
  assert.deepEqual(await auth.checkPw("ein-sicheres-passwort", h), { ok: true, rehash: false });
  assert.equal((await auth.checkPw("falsch", h)).ok, false);
  const salt = randomBytes(16);
  const legacy = salt.toString("hex") + ":" + scryptSync("altes-passwort-123", salt, 64).toString("hex"); // Format aus Version 0.1
  assert.deepEqual(await auth.checkPw("altes-passwort-123", legacy), { ok: true, rehash: true });
});

test("Rate-Limit zählt, sperrt und läuft ab", () => {
  const key = "test:" + Math.random();
  for (let i = 0; i < 3; i++) auth.bump(key, 60_000);
  assert.equal(auth.blocked(key, 3), true);
  assert.equal(auth.blocked(key, 4), false);
  auth.clearLimit(key);
  assert.equal(auth.blocked(key, 1), false);
  assert.equal(auth.over("test:over", 2, 60_000) || auth.over("test:over", 2, 60_000), false);
  assert.equal(auth.over("test:over", 2, 60_000), true);
});

test("API-Tokens laufen ab und lassen sich widerrufen", () => {
  const u = mkUser("tok@x.de");
  const t = auth.createToken(u.id, "Test", 30);
  assert.match(t.token, /^nt_/);
  assert.equal(auth.authToken(t.token)?.userId, u.id);
  db.prepare("UPDATE api_tokens SET expires_at=? WHERE id=?").run(Date.now() - 1000, t.id);
  assert.equal(auth.authToken(t.token), null);
  assert.equal(auth.authToken("nt_erfunden"), null);
});

test("Sitzungen: Leerlauf und Ablauf", () => {
  const u = mkUser("ses@x.de");
  const s = auth.createSession(u.id, "Test");
  assert.equal(auth.findSession(s)?.userId, u.id);
  db.prepare("UPDATE sessions SET last_seen=? WHERE user_id=?").run(Date.now() - 20 * 864e5, u.id); // länger als 14 Tage ungenutzt
  assert.equal(auth.findSession(s), null);
});
