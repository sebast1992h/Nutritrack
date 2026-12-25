import { initChat, destroyChat } from "/chat.js";
import { renderReport, reportShell } from "/report.js";
import { openBarcode } from "/barcode.js";
import { renderHealth } from "/health.js";
import { renderTelegram } from "/telegram.js";
import { weekGoalCard, calibrationCard } from "/coach.js";
import { renderPlus } from "/plus.js";
import { renderReview } from "/review.js";
import { offerTour, startTour } from "/tour.js";
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const CATS = [["fruehstueck", "Frühstück"], ["mittag", "Mittagessen"], ["abend", "Abendessen"], ["snack", "Snacks"]];
const catFor = (t) => (t >= "04:00" && t < "10:30" ? "fruehstueck" : t >= "10:30" && t < "14:30" ? "mittag" : t >= "17:00" && t < "21:30" ? "abend" : "snack");   // wie im Server
const shortDay = (d) => d.slice(8) + "." + d.slice(5, 7) + ".";

let user = null, tab = "today", day = null, cur = null, chartRows = [], moreOpen = false, connOpen = false, foodsBack = "goal";
let range = Number(localStorage.getItem("range")) || 30;
const SERIES_ALL = [
  { k: "trend", l: "Gewichtstrend", u: "kg", d: 1, col: "--s1" },
  { k: "weight", l: "Gewicht", u: "kg", d: 1, col: "--s2", dots: 1 },
  { k: "deficit", l: "Defizit", u: "kcal", d: 0, col: "--s3" },
  { k: "target_deficit", l: "Soll-Defizit", u: "kcal", d: 0, col: "--s11", share: "deficit", dash: 1 },
  { k: "cum_deficit", l: "Defizit kumuliert", u: "kcal", d: 0, col: "--s4" },
  { k: "cum_target", l: "Soll kumuliert", u: "kcal", d: 0, col: "--s12", share: "cum_deficit", dash: 1 },
  { k: "kcal", l: "Kalorien", u: "kcal", d: 0, col: "--s5" },
  { k: "tdee", l: "Verbrauch", u: "kcal", d: 0, col: "--s6" },
  { k: "burned", l: "Training", u: "kcal", d: 0, col: "--s10" },
  { k: "protein", l: "Protein", u: "g", d: 0, col: "--p" },
  { k: "carbs", l: "Kohlenhydrate", u: "g", d: 0, col: "--c" },
  { k: "fat", l: "Fett", u: "g", d: 0, col: "--f" },
  { k: "water", l: "Wasser", u: "ml", d: 0, col: "--s7" },
  { k: "fiber", l: "Ballaststoffe", u: "g", d: 0, col: "--s8" },
  { k: "sugar", l: "Zucker", u: "g", d: 0, col: "--s9" },
];
const DEFAULT_SERIES = ["trend", "deficit", "target_deficit"];
const SERIES = [...SERIES_ALL.filter((x) => DEFAULT_SERIES.includes(x.k)), ...SERIES_ALL.filter((x) => !DEFAULT_SERIES.includes(x.k))];
let sel = new Set(JSON.parse(localStorage.getItem("sel") || JSON.stringify(DEFAULT_SERIES)));

const wipeCaches = () => { try { caches.keys().then((ks) => ks.filter((k) => k.startsWith("nutritrack-data")).forEach((k) => caches.delete(k))); } catch {} };
async function api(path, method = "GET", body) {
  const r = await fetch("/api" + path, { method, headers: method === "GET" || method === "DELETE" ? {} : { "content-type": "application/json" }, body: method === "GET" || method === "DELETE" ? undefined : JSON.stringify(body ?? {}) });
  const j = await r.json().catch(() => ({}));
  if (r.status === 401 && !path.startsWith("/login") && !path.startsWith("/register")) wipeCaches();   // Sitzung weg: keine Daten des alten Kontos offline behalten
  if (!r.ok) throw Object.assign(new Error(j.error || r.statusText), { status: r.status });
  if ((path === "/login" || path === "/register") && method === "POST") wipeCaches();            // anderes Konto auf demselben Gerät: nichts vom Vorgänger übernehmen
  return j;
}

// ---------- Anmeldung ----------
// Kurzmeldung unten mit optionalem Rückgängig für einen Audit-Stapel
function toast(msg, undo) {
  document.querySelector(".toast")?.remove();
  const t = document.createElement("div"); t.className = "toast"; t.setAttribute("role", "status");
  const sp = document.createElement("span"); sp.textContent = msg; t.append(sp);
  if (undo) {
    const path = typeof undo === "object" ? `/audit/${undo.audit}/undo` : `/audit/batch/${encodeURIComponent(undo)}/undo`;
    const b = document.createElement("button"); b.type = "button"; b.textContent = "Rückgängig";
    b.onclick = async () => { b.disabled = true; try { await api(path, "POST", {}); t.remove(); show(tab); } catch (er) { sp.textContent = er.message; } };
    t.append(b);
  }
  document.body.append(t); setTimeout(() => t.remove(), 9000);
}
const goToday = () => { day = null; show("today"); };

async function authView() {
  destroyChat();
  let cfg = { registration: "closed", setup: false };
  try { cfg = await api("/config"); } catch {}
  let reg = cfg.setup, em = "";                       // ohne Konto direkt die Einrichtung zeigen
  const draw = (msg = "") => {
    const needCode = reg && cfg.registration === "code";
    $("#app").innerHTML = `<form class="auth" id="af"><h1>Nutritrack</h1><p class="muted">${cfg.setup ? "Erstes Konto einrichten" : reg ? "Konto anlegen" : "Anmelden"}</p>
      <label for="em">E-Mail</label><input id="em" type="email" autocomplete="username" required value="${esc(em)}">
      <label for="pw">Passwort${reg ? " (mindestens 10 Zeichen)" : ""}</label><input id="pw" type="password" autocomplete="${reg ? "new-password" : "current-password"}" required minlength="${reg ? 10 : 1}">
      <label class="chk"><input type="checkbox" id="sp"> Passwort anzeigen</label>
      ${needCode ? `<label for="iv">${cfg.setup ? "Einrichtungscode (steht im Server-Log)" : "Einladungscode"}</label><input id="iv" autocomplete="off" required>` : ""}
      <div class="err" role="alert">${esc(msg)}</div>
      <button class="btn" style="width:100%">${reg ? "Konto anlegen" : "Anmelden"}</button>
      ${cfg.registration !== "closed" && !cfg.setup ? `<p><button type="button" class="btn alt" style="width:100%" id="sw">${reg ? "Ich habe schon ein Konto" : "Neues Konto anlegen"}</button></p>` : ""}
      ${!reg ? `<p class="muted small">Passwort vergessen? Es gibt keinen E-Mail-Reset: Der Betreiber dieser App kann es für dich zurücksetzen.${cfg.registration === "closed" && !cfg.setup ? " Ein Konto legt der Betreiber für dich an." : ""}</p>` : ""}</form>`;
    $("#sp").onchange = (e) => { $("#pw").type = e.target.checked ? "text" : "password"; };
    $("#sw")?.addEventListener("click", () => { em = $("#em").value; reg = !reg; draw(); });
    $("#af").onsubmit = async (e) => {
      e.preventDefault(); em = $("#em").value;
      try {
        await api(reg ? "/register" : "/login", "POST", { email: em, password: $("#pw").value, invite: $("#iv")?.value || undefined, tz: Intl.DateTimeFormat().resolvedOptions().timeZone });
        user = (await api("/me")).user; tab = "today"; shell();
      } catch (er) { draw(er.message); }
    };
  };
  draw();
}

// ---------- Gerüst ----------
const ICON = {
  today: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  chart: '<path d="M3 17l5-6 4 3 8-9"/><path d="M3 21h18"/>',
  goal: '<circle cx="12" cy="12" r="9"/><circle cx="12" cy="12" r="4.5"/><circle cx="12" cy="12" r=".8"/>',
  audit: '<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5M12 7v5l3 2"/>',
  connect: '<circle cx="12" cy="8" r="4"/><path d="M4 21c1-4 4-6 8-6s7 2 8 6"/>',
};
const TABS = [["today", "Heute"], ["chart", "Verlauf"], ["goal", "Ziel"], ["audit", "Änderungen"], ["connect", "Konto"]];
const tourCtx = () => ({ api, user: (u) => { if (u) user = u; return user; }, reloadUser: async () => (await api("/me")).user, showToday: async () => { day = null; await show("today"); }, openAdd: () => openForm("meal") });
function shell() {
  $("#app").innerHTML = `<main id="view"></main><nav aria-label="Hauptnavigation">${TABS.map(([k, l]) => `<button data-tab="${k}"><svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICON[k]}</svg><span>${l}</span></button>`).join("")}</nav>`;
  $("nav").onclick = (e) => { const t = e.target.closest("[data-tab]")?.dataset.tab; if (t) show(t); };
  show(tab);
  initChat(user);
  if (user.tour_state == null) setTimeout(() => { if (user && user.tour_state == null) offerTour(tourCtx()); }, 600);   // nur angeboten, nie erzwungen
}
async function show(t, arg) {
  const changed = t !== tab; tab = t;
  document.querySelectorAll("nav button").forEach((b) => (b.dataset.tab === t ? b.setAttribute("aria-current", "page") : b.removeAttribute("aria-current")));
  if (changed) window.scrollTo(0, 0);
  try { await views[t](arg); }
  catch (e) { if (e.status === 401) { user = null; authView(); } else $("#view").innerHTML = `<div class="hint" role="alert">${esc(e.message)}${navigator.onLine ? "" : " (offline)"}</div>`; }
}
const shiftDay = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };

// ---------- Heute und Woche ----------
const WD = ["So", "Mo", "Di", "Mi", "Do", "Fr", "Sa"];
const wdOf = (d) => new Date(d + "T00:00:00Z").getUTCDay();
const mondayOf = (d) => shiftDay(d, -((wdOf(d) + 6) % 7));
const dm = (d) => `${+d.slice(8)}.${+d.slice(5, 7)}.`;
const isoWeek = (d) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + 4 - (t.getUTCDay() || 7)); return Math.ceil(((t - Date.UTC(t.getUTCFullYear(), 0, 1)) / 864e5 + 1) / 7); };
const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
const sgn = (n) => (n == null ? "–" : (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n)));

async function viewToday() {
  const d = (cur = await api("/day" + (day ? `?date=${day}` : "")));
  day = d.day;
  const mon = mondayOf(day), sun = shiftDay(mon, 6), today = d.today.day;
  const [{ rows }, { rows: tr }, fc, wg, cal] = await Promise.all([api(`/series?from=${mon}&to=${sun}`), api("/series?days=30"), api("/forecast"), api("/weekgoal").catch(() => null), day === (cur?.today?.day ?? day) ? api("/calibration").catch(() => null) : null]);
  const isToday = day === today;
  const ms = isToday ? await api("/milestones").catch(() => null) : null;
  const e = d.eaten, bud = d.budget_kcal, p = d.plan, rem = d.remaining_kcal, def = d.deficit_kcal;

  // Wochenleiste mit Donut-Ringen (Anteil am Tagesbudget)
  const strip = rows.map((r) => {
    const over = r.budget && r.kcal > r.budget, pct = r.budget && r.kcal != null ? Math.min(100, Math.round((r.kcal / r.budget) * 100)) : 0;
    return `<button class="dy" data-day="${r.day}" ${r.day === day ? 'aria-current="date"' : ""} aria-label="${WD[wdOf(r.day)]} ${dm(r.day)}${pct ? ", " + pct + " Prozent vom Budget" : ""}"><span>${WD[wdOf(r.day)]}</span><div class="ring" style="--pct:${pct};--rc:${over ? "#F5A524" : "#14B8A6"}"><i>${+r.day.slice(8)}</i></div></button>`;
  }).join("");

  // Tagesbalken der Woche, gestapelt nach Makros, gestrichelt das Ø-Budget
  const budgets = rows.map((r) => r.budget).filter((v) => v != null), avgBud = mean(budgets);
  const scale = Math.max(1, ...rows.map((r) => r.kcal ?? 0), ...budgets) * 1.05;
  const bars = rows.map((r) => {
    const lbl = `${WD[wdOf(r.day)]} ${dm(r.day)}${r.kcal != null ? ", " + fmt(r.kcal) + " kcal" : ", keine Mahlzeiten"}`;
    if (r.kcal == null) return `<button class="col" data-day="${r.day}" aria-label="${lbl}"></button>`;
    const h = (r.kcal / scale) * 150, mk = r.protein * 4 + r.carbs * 4 + r.fat * 9, seg = (v, c) => `<i style="height:${(h * v) / mk}px;background:var(${c})"></i>`;
    return `<button class="col" data-day="${r.day}" aria-label="${lbl}" style="opacity:${r.day === day ? 1 : 0.55}"><div class="stack">${mk ? seg(r.fat * 9, "--f") + seg(r.carbs * 4, "--c") + seg(r.protein * 4, "--p") : `<i style="height:${h}px;background:var(--muted)"></i>`}</div></button>`;
  }).join("");
  const labels = rows.map((r) => `<div><span class="muted">${WD[wdOf(r.day)]}</span><br><span class="${r.day !== today && r.deficit > 0 ? "good" : r.day !== today && r.deficit < 0 ? "warnc" : "muted"}">${r.day === today ? "offen" : sgn(r.deficit)}</span></div>`).join("");

  // Trendkurve der letzten 30 Tage
  const tv = tr.map((r) => r.trend).filter((v) => v != null);
  let spark = "";
  if (tv.length > 1) {
    const lo = Math.min(...tv), hi = Math.max(...tv), n = tv.length;
    const pts = tv.map((v, i) => `${((i * 320) / (n - 1)).toFixed(1)},${(6 + 26 * (1 - (v - lo) / (hi - lo || 1))).toFixed(1)}`);
    spark = `<svg viewBox="0 0 320 40" width="100%" height="44" role="img" aria-label="Gewichtstrend der letzten 30 Tage von ${fmt(tv[0], 1)} auf ${fmt(tv.at(-1), 1)} Kilogramm" style="margin-top:10px"><polyline points="${pts.join(" ")}" fill="none" stroke="var(--s1)" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="${pts.at(-1).split(",")[0]}" cy="${pts.at(-1).split(",")[1]}" r="4.5" fill="var(--s1)"/></svg>`;
  }
  const tracked = rows.filter((r) => r.kcal != null);

  // Kalorienbalken des gewählten Tages
  const mk = e.protein * 4 + e.carbs * 4 + e.fat * 9, sc = Math.max(bud ?? 0, e.kcal, 1);
  const seg = (c, v) => `<i class="${c}" style="width:${((v / mk) * e.kcal / sc) * 100}%"></i>`;
  const bar = !e.kcal ? "" : mk ? seg("p", e.protein * 4) + seg("c", e.carbs * 4) + seg("f", e.fat * 9) : `<i class="n" style="width:${(e.kcal / sc) * 100}%"></i>`;
  const hero = bud == null
    ? `<div class="big">${fmt(e.kcal)}<span class="lbl">kcal gegessen</span></div>`
    : `<div class="big ${rem < 0 ? "over" : ""}">${fmt(Math.abs(rem))}<span class="lbl">kcal ${rem < 0 ? "drüber" : "übrig"}</span></div>`;
  const items = [...d.meals, ...d.activities, ...d.weights, ...d.waters].sort((a, b) => a.time.localeCompare(b.time) || a.id - b.id);
  const row = (i) => {
    const tag = i.source === "llm_estimate" ? '<span class="tag">Schätzung</span>' : i.source === "barcode" ? '<span class="tag">Etikett</span>' : i.source === "apple_health" ? '<span class="tag">Health</span>' : "";
    const more = [i.fiber != null ? `Ballaststoffe ${fmt(i.fiber)} g` : "", i.sugar != null ? `Zucker ${fmt(i.sugar)} g` : "", i.sat_fat != null ? `ges. Fett ${fmt(i.sat_fat, 1)} g` : "", i.salt != null ? `Salz ${fmt(i.salt, 1)} g` : ""].filter(Boolean);
    const [name, sub, val] = i.kind === "meal"
      ? [i.name, `Protein ${fmt(i.protein)} g, Kohlenhydrate ${fmt(i.carbs)} g, Fett ${fmt(i.fat)} g${more.length ? ", " + more.join(", ") : ""}`, `${fmt(i.kcal)} kcal`]
      : i.kind === "activity" ? [i.name, "Training" + (i.minutes ? `, ${fmt(i.minutes)} min` : ""), `${fmt(i.kcal)} kcal`]
      : i.kind === "water" ? ["Wasser", "", `${fmt(i.ml)} ml`]
      : ["Gewicht", "", `${fmt(i.kg, 1)} kg`];
    return `<li><span class="muted small">${esc(i.time)}</span><div><button class="name" data-edit="${i.kind}:${i.id}">${esc(name)}</button>${tag}${i.kind === "meal" ? `<button class="star" data-fav="${i.id}" aria-pressed="${!!i.is_fav}" aria-label="${i.is_fav ? "Favorit, erneut speichern aktualisiert die Werte" : "Als Favorit speichern"}">${i.is_fav ? "★" : "☆"}</button>` : ""}${i.kind === "meal" ? `<button class="star" data-copy="${i.id}" aria-label="${esc(name)} jetzt erneut eintragen" title="Jetzt erneut eintragen">↻</button>` : ""}<div class="muted small">${esc(sub)}</div></div><span class="val">${val}</span><button class="x" data-del="${i.kind}:${i.id}" aria-label="${esc(name)} löschen">×</button></li>`;
  };
  // Mahlzeiten nach Kategorie mit Zwischensumme, danach Training, Wasser und Gewicht in Zeitfolge
  const entriesHtml = () => {
    const meals = items.filter((i) => i.kind === "meal"), rest = items.filter((i) => i.kind !== "meal");
    let html = "";
    for (const [k, l] of CATS) {
      const g = meals.filter((m) => (m.category ?? catFor(m.time)) === k);
      if (g.length) html += `<li class="cathead"><b>${l}</b><span class="muted small">${fmt(g.reduce((s, m) => s + m.kcal, 0))} kcal</span></li>` + g.map(row).join("");
    }
    if (rest.length) html += (meals.length ? '<li class="cathead"><b>Training, Wasser, Gewicht</b></li>' : "") + rest.map(row).join("");
    return html;
  };
  const M = [["Protein", "protein", "--p", "protein_g"], ["Kohlenhydrate", "carbs", "--c", "carbs_g"], ["Fett", "fat", "--f", "fat_g"]];
  const saltOver = d.salt_known !== 0 && e.salt > d.salt_goal_g;
  const waterTile = `<div class="tile wide"><div><span class="tl">Wasser</span><b>${fmt(d.water_ml / 1000, 1)}<small> / ${fmt(d.water_goal_ml / 1000, 1)} l</small></b><span class="tb"><i style="width:${Math.min(100, (d.water_ml / d.water_goal_ml) * 100)}%;background:var(--s7)"></i></span></div><div class="qb"><button data-water="250" aria-label="250 Milliliter Wasser hinzufügen">+250 ml</button><button data-water="500" aria-label="500 Milliliter Wasser hinzufügen">+500 ml</button></div></div>`;
  const moreTiles = `${waterTile}
    <details class="more" id="more" ${moreOpen || saltOver ? "open" : ""}><summary>Mehr Werte: Salz, Zucker, Ballaststoffe${saltOver ? ' <span class="warnc">· Salz über Ziel</span>' : ""}</summary>
    <div class="tiles">
    <div class="tile">Ballaststoffe<b>${fmt(e.fiber)}<small> / ${fmt(d.fiber_goal_g)} g</small></b><span><i style="width:${Math.min(100, (e.fiber / d.fiber_goal_g) * 100)}%;background:var(--s8)"></i></span></div>
    <div class="tile" title="Gesamtzucker inklusive natürlichem Zucker, daher ohne Zielwert">Zucker (gesamt)<b>${fmt(e.sugar)}<small> g</small></b><div class="small muted" style="font-weight:600">ohne Ziel</div></div>
    <div class="tile" title="Höchstwert pro Tag">Salz (max.)<b>${d.salt_known === 0 ? "–" : fmt(e.salt, 1)}<small> / ${fmt(d.salt_goal_g, 1)} g</small></b><span><i style="width:${Math.min(100, (e.salt / d.salt_goal_g) * 100)}%;background:${saltOver ? "var(--bad)" : "var(--s9)"}"></i></span>${d.salt_known != null && d.salt_known < 100 ? `<div class="small muted" style="font-weight:600;margin-top:4px">${d.salt_known === 0 ? "keine Angaben" : d.salt_known + " % der Mahlzeiten mit Angabe"}</div>` : ""}</div></div>
    <div class="tiles"><div class="tile" title="Höchstwert: 10 % der Energie">Ges. Fett (max.)<b>${fmt(e.sat_fat, 1)}<small>${d.sat_fat_max_g ? " / " + fmt(d.sat_fat_max_g) : ""} g</small></b><span><i style="width:${d.sat_fat_max_g ? Math.min(100, (e.sat_fat / d.sat_fat_max_g) * 100) : 0}%;background:${d.sat_fat_max_g && e.sat_fat > d.sat_fat_max_g ? "var(--bad)" : "var(--f)"}"></i></span></div></div></details>`;
  const fcMsg = {
    no_goal: "Setze im Tab „Ziel“ ein Zielgewicht, dann erscheint hier die Prognose.",
    too_little_data: `Noch zu wenig Daten: Die Prognose braucht mindestens 3 abgeschlossene Tage mit Mahlzeiten (bisher ${fc.tracked_days ?? 0}).`,
    reached: `Zielgewicht erreicht. Dein Trend liegt bei ${fmt(fc.trend_kg, 1)} kg.`,
    wrong_direction: `Aktuell bewegt sich dein Gewicht nicht in Richtung Ziel (Ø Defizit ${sgn(fc.avg_deficit)} kcal pro Tag).`,
    too_slow: "Bei diesem Tempo dauert es länger als drei Jahre bis zum Ziel.",
  }[fc.status];
  const ahead = fc.days_ahead;
  const fcHtml = fc.status === "ok"
    ? `<div class="muted small">Zielgewicht ${fmt(fc.goal_kg, 1)} kg voraussichtlich am</div><div class="fcdate">${new Date(fc.projected_date + "T00:00:00").toLocaleDateString("de-DE", { day: "numeric", month: "long", year: "numeric" })}</div>
      ${ahead == null ? "" : `<div class="${ahead >= 0 ? "good" : "warnc"}" style="font-weight:700">${ahead === 0 ? "Genau im Plan" : `${Math.abs(ahead)} Tage ${ahead > 0 ? "vor" : "hinter"} dem Plan`} <span class="muted small" style="font-weight:600">(Zieldatum ${dm(fc.goal_date)}${fc.goal_date.slice(0, 4)}${fc.projected_kg_at_goal_date != null ? `, dann etwa ${fmt(fc.projected_kg_at_goal_date, 1)} kg` : ""})</span></div>`}
      ${fc.progress_pct == null ? "" : `<div class="pbar" role="img" aria-label="${fc.progress_pct} Prozent des Wegs geschafft"><i style="width:${fc.progress_pct}%"></i></div><div class="muted small">${fc.progress_pct} % geschafft: Start ${fmt(fc.start_kg, 1)} kg, Trend ${fmt(fc.trend_kg, 1)} kg, Ziel ${fmt(fc.goal_kg, 1)} kg</div>`}
      <p class="muted small" style="margin:8px 0 0">Basis: Ø Defizit ${fmt(fc.avg_deficit)} kcal (etwa ${fmt(fc.kg_per_week, 2)} kg pro Woche) der letzten ${fc.tracked_days} abgeschlossenen Tage. Das ist eine Schätzung, kein Versprechen.</p>`
    : `<p class="muted" style="margin:0">${fcMsg}</p>${fc.status === "no_goal" ? '<button class="btn alt" data-goto="goal" style="margin-top:12px">Ziel festlegen</button>' : ""}`;
  const dayName = new Date(day + "T00:00:00").toLocaleDateString("de-DE", { weekday: "long", day: "numeric", month: "long" });

  $("#view").innerHTML = `
    <div class="wkhead"><div><h1>Woche ${isoWeek(day)}</h1><div class="muted">${dm(mon)} – ${dm(sun)}${sun.slice(0, 4)}</div></div>
      <div class="nv"><button data-wk="-7" aria-label="Vorherige Woche">‹</button><button data-wk="7" aria-label="Nächste Woche" ${sun >= today ? "disabled" : ""}>›</button></div></div>
    <div class="strip" role="group" aria-label="Tage der Woche">${strip}</div>
    <div class="dayline"><span>${dayName}</span>${isToday ? "" : '<button class="link" data-today>Zu heute</button>'}</div>
    <section class="card hero" aria-label="Tagesbilanz">${hero}<div class="bar" role="img" aria-label="Gegessene Kalorien nach Makronährstoffen">${bar}</div>
      <div class="facts"><div><b>${fmt(e.kcal)}</b><span class="muted small">gegessen</span></div><div><b>${fmt(bud)}</b><span class="muted small">Budget inkl. Training</span></div>
      <div><b>${fmt(d.burned_kcal)}</b><span class="muted small">Training</span></div>
      <div><b class="${def > 0 ? "good" : def < 0 ? "warnc" : ""}">${def == null ? "–" : fmt(Math.abs(def))}</b><span class="muted small">${def != null && def < 0 ? "Überschuss" : "Defizit"}</span></div></div>
      ${isToday && def != null ? '<p class="muted small" style="margin-bottom:0">Der Tag läuft noch: Das Defizit sinkt mit jeder weiteren Mahlzeit.</p>' : ""}</section>
    ${p.target_kcal == null ? '<div class="hint">Für Kalorienziel und Defizit braucht Nutritrack Größe, Geburtsjahr, Geschlecht und ein Gewicht.<div class="btns" style="display:flex;gap:8px;flex-wrap:wrap;margin-top:8px"><button class="btn sm" data-tour-profile>In vier Fragen einrichten</button><button class="btn alt sm" data-goto="goal">Im Profil ausfüllen</button></div></div>' : ""}
    ${p.warnings.map((w) => `<div class="hint">${esc(w)}</div>`).join("")}
    <div class="tiles">${M.map(([l, k, c, t]) => `<div class="tile">${l}<b>${fmt(e[k])}<small>${p[t] ? " / " + fmt(p[t]) : ""} g</small></b><span><i style="width:${p[t] ? Math.min(100, (e[k] / p[t]) * 100) : 0}%;background:var(${c})"></i></span></div>`).join("")}</div>
    ${moreTiles}
    ${isToday && cal?.status === "suggest" && !cal.dismissed ? `<div class="hint checkin" role="group" aria-label="Wochen-Check"><b>Wochen-Check:</b> Laut Gewichtsverlauf verbrauchst du etwa ${fmt(cal.observed_tdee)} kcal pro Tag (bisher geschätzt: ${fmt(cal.current_tdee)}). Mit Alltagsfaktor ${fmt(cal.suggested_factor, 2)} ${cal.budget_change >= 0 ? "steigt" : "sinkt"} dein Tagesbudget um etwa ${fmt(Math.abs(cal.budget_change))} kcal.${Math.abs(cal.budget_change) > 300 ? " Das ist eine große Änderung: Prüfe vorher, ob alle Mahlzeiten und Wiegungen erfasst sind." : ""}<div class="btns" style="margin-top:8px"><button class="btn" data-cal-apply="${cal.suggested_factor}" style="margin:0">Übernehmen</button><button class="btn alt" data-cal-later style="margin:0">Später</button><button class="btn alt" data-cal-details style="margin:0">Details</button></div><p class="muted small" style="margin:8px 0 0">Eine Schätzung aus Aufnahme und Gewichtstrend der letzten 28 Tage. Es ändert sich nichts ohne dein Okay, und die Änderung steht im Audit.</p></div>` : ""}
    ${isToday ? weekGoalCard(wg) : ""}
    ${ms?.recent?.length ? `<div class="hint" role="status">🏁 <b>Neu:</b> ${ms.milestones.filter((m) => ms.recent.includes(m.id)).slice(0, 2).map((m) => esc(m.title)).join(" · ")}</div>` : ""}
    <h2>Diese Woche</h2>
    <div class="card"><div class="stats"><div>Ø Kalorien<b>${fmt(mean(tracked.map((r) => r.kcal)))}</b></div><div>Ø Defizit<b>${fmt(mean(rows.map((r) => r.deficit).filter((v) => v != null)))}</b></div><div>Gewichtstrend<b>${d.trend_kg == null ? "–" : fmt(d.trend_kg, 1) + " kg"}</b></div></div>${spark}
      <div class="wk" role="group" aria-label="Kalorien je Tag" style="margin-top:14px">${avgBud ? `<div class="line" style="bottom:${(avgBud / scale) * 150}px"></div>` : ""}${bars}</div>
      <div class="wl">${labels}</div>
      <p class="muted small" style="margin:10px 0 0">Zahl unter dem Tag: Defizit (+) oder Überschuss (−). Gestrichelt: Ø Tagesbudget${avgBud ? " " + fmt(avgBud) + " kcal" : ""}.</p></div>
    <h2>Prognose</h2><div class="card">${fcHtml}</div>
    <h2>Einträge am ${dm(day)}</h2><div class="card">${!isToday && d.meals.length ? '<button class="btn alt" data-copyday="1" style="margin:0 0 8px">Alle Mahlzeiten auf heute kopieren</button>' : ""}${items.length ? `<ul class="entries">${entriesHtml()}</ul>` : `<div class="empty"><p class="muted" style="margin:0 0 4px">${isToday ? "Noch nichts erfasst." : "An diesem Tag ist nichts erfasst."}</p><div class="btns" style="display:flex;gap:8px;flex-wrap:wrap"><button class="btn sm" data-add>Eintrag hinzufügen</button>${user?.chat ? '<button class="btn alt sm" data-open-chat>Im Chat eintragen</button>' : ""}</div></div>`}</div>
    <button class="fab" data-add aria-label="Eintrag hinzufügen">+</button>`;
  $("#more")?.addEventListener("toggle", (ev) => (moreOpen = ev.target.open));
  const map = new Map(items.map((i) => [i.kind + ":" + i.id, i]));
  $("#view").onclick = async (ev) => {
    const b = ev.target.closest("button"); if (!b) return;
    if (b.dataset.day) { day = b.dataset.day; show("today"); }
    else if (b.dataset.wk) { day = shiftDay(day, Number(b.dataset.wk)); if (day > today) day = today; show("today"); }
    else if (b.hasAttribute("data-today")) { day = null; show("today"); }
    else if (b.dataset.water) { await api("/entries/water", "POST", { ml: Number(b.dataset.water), day }).catch((er) => alert(er.message)); show("today"); }
    else if (b.dataset.fav) { const m = map.get("meal:" + b.dataset.fav); await api("/favorites", "POST", { name: m.name, kcal: m.kcal, protein: m.protein, carbs: m.carbs, fat: m.fat, fiber: m.fiber ?? undefined, sugar: m.sugar ?? undefined, sat_fat: m.sat_fat ?? undefined, salt: m.salt ?? undefined }).catch((er) => alert(er.message)); show("today"); }
    else if (b.dataset.copy) { try { const r = await api("/entries/copy", "POST", { from: day, ids: [Number(b.dataset.copy)] }); toast("Mahlzeit heute eingetragen", r.batch_id); day = null; show("today"); } catch (er) { alert(er.message); } }
    else if (b.dataset.copyday) { try { const r = await api("/entries/copy", "POST", { from: day, keep_times: true }); toast(`${r.copied} Mahlzeiten auf heute kopiert (Uhrzeiten wie damals, bei Bedarf anpassen)`, r.batch_id); day = null; show("today"); } catch (er) { alert(er.message); } }
    else if (b.dataset.calApply) { try { await api("/profile", "PUT", { activity_factor: Number(b.dataset.calApply) }); const nd = await api("/day"); toast(`Alltagsfaktor ${fmt(Number(b.dataset.calApply), 2)} übernommen. Neues Tagesbudget: ${fmt(nd.plan.target_kcal)} kcal (steht im Audit).`); show("today"); } catch (er) { alert(er.message); } }
    else if (b.dataset.goto) show(b.dataset.goto)
    else if (b.hasAttribute("data-tour-profile")) startTour(tourCtx(), { only: "profile" }).then(() => show("today"))
    else if (b.hasAttribute("data-open-chat")) document.querySelector(".chat-fab")?.click()
    else if (b.hasAttribute("data-cal-later")) { await api("/calibration/dismiss", "POST", {}).catch(() => {}); show("today"); }
    else if (b.hasAttribute("data-cal-details")) show("goal");
    else if (b.hasAttribute("data-add")) openForm("meal");
    else if (b.dataset.edit) openForm(b.dataset.edit.split(":")[0], map.get(b.dataset.edit));
    else if (b.dataset.del) { const [k, id] = b.dataset.del.split(":"); try { const r = await api(`/entries/${k}/${id}`, "DELETE"); toast("Eintrag gelöscht", { audit: r.audit_id }); } catch (er) { alert(er.message); } show("today"); }
  };
}

const FIELDS = {
  meal: [["name", "Bezeichnung", "text"], ["kcal", "Kalorien (kcal)", "number"], ["protein", "Protein (g)", "number"], ["carbs", "Kohlenhydrate (g)", "number"], ["fat", "Fett (g)", "number"], ["fiber", "Ballaststoffe (g)", "number"], ["sugar", "Zucker (g)", "number"], ["sat_fat", "Ges. Fett (g)", "number"], ["salt", "Salz (g)", "number"]],
  activity: [["name", "Aktivität", "text"], ["minutes", "Dauer (min)", "number"], ["kcal", "Verbrannte kcal", "number"]],
  weight: [["kg", "Gewicht (kg)", "number"]],
  water: [["ml", "Menge (ml)", "number"]],
};
const KINDS = { meal: "Mahlzeit", activity: "Aktivität", weight: "Gewicht", water: "Wasser" };
function openForm(kind, entry) {
  const dlg = $("#dlg");
  const draw = (k) => {
    kind = k;
    dlg.innerHTML = `<form id="ef"><h3>${entry ? "Eintrag ändern" : "Eintrag hinzufügen"}</h3>
      ${entry ? "" : `<label for="k">Art</label><select id="k">${Object.entries(KINDS).map(([v, l]) => `<option value="${v}" ${v === k ? "selected" : ""}>${l}</option>`).join("")}</select>`}
      ${k === "meal" && !entry ? '<button type="button" class="btn alt" id="scan" style="margin:8px 0 0;width:100%">Strichcode scannen</button><label for="fs" style="margin-top:10px">Lebensmittel suchen</label><input id="fs" type="search" autocomplete="off" maxlength="80" placeholder="z. B. Skyr, Haferflocken, Pizza"><div id="fres" aria-live="polite"></div><div id="chips" class="chipsrow"></div><button type="button" class="link" id="mgmt" style="margin-top:6px">Favoriten und Rezepte verwalten</button>' : ""}
      ${k === "meal" ? `<div class="scale" role="group" aria-label="Portion anpassen"><span class="small muted">Portion</span>${[0.5, 1, 1.5, 2].map((x) => `<button type="button" class="chip" data-scale="${x}">×${String(x).replace(".", ",")}</button>`).join("")}</div>` : ""}
      <div class="fgrid">${FIELDS[k].map(([n, l, t]) => `<div${t === "text" ? ' style="grid-column:1/-1"' : ""}><label for="f_${n}">${l}</label><input id="f_${n}" type="${t}" ${t === "number" ? 'step="any" min="0" inputmode="decimal"' : ""} ${["name", "kcal", "kg", "ml"].includes(n) ? "required" : ""} value="${esc(entry?.[n] ?? "")}"></div>`).join("")}</div>
      ${k === "meal" ? `<label for="f_category">Kategorie</label><select id="f_category">${CATS.map(([v, l]) => `<option value="${v}">${l}</option>`).join("")}</select>` : ""}
      <div class="row2"><div><label for="f_day">Datum</label><input id="f_day" type="date" value="${entry?.day ?? day}"></div>
      <div><label for="f_time">Uhrzeit</label><input id="f_time" type="time" value="${entry?.time ?? (day === cur.today.day ? cur.today.time : "12:00")}"></div></div>
      <div class="err" role="alert"></div><div class="btns"><button type="button" class="btn alt" id="cx">Abbrechen</button><button class="btn">Speichern</button></div></form>`;
    $("#k", dlg)?.addEventListener("change", (e) => draw(e.target.value));
    $("#cx", dlg).onclick = () => dlg.close();
    $("#mgmt", dlg)?.addEventListener("click", () => { dlg.close(); foodsBack = tab; show("foods"); });
    const catSel = $("#f_category", dlg);
    if (catSel) {                                                        // vorbelegt nach Uhrzeit, bis du selbst wählst
      catSel.value = entry?.category ?? catFor($("#f_time", dlg).value || "12:00");
      catSel.onchange = () => (catSel.dataset.touched = "1");
      $("#f_time", dlg).addEventListener("input", (ev) => { if (!catSel.dataset.touched) catSel.value = catFor(ev.target.value || "12:00"); });
    }
    $("#fs", dlg)?.addEventListener("input", onSearchInput);
    $("#scan", dlg)?.addEventListener("click", () => openBarcode({ api, dlg, day: $("#f_day", dlg).value || day, time: $("#f_time", dlg).value || "12:00", onBack: () => draw("meal"), onSaved: (d) => { day = d; show("today"); } }));
    $("#ef", dlg).onsubmit = async (e) => {
      e.preventDefault();
      const body = { day: $("#f_day").value, time: $("#f_time").value };
      for (const [n, , t] of FIELDS[kind]) { const v = $("#f_" + n).value; if (v !== "") body[n] = t === "number" ? Number(v) : v; }
      if (kind === "meal" || kind === "activity") body.source = "user_exact";
      if (kind === "meal") body.category = $("#f_category").value;
      try { await (entry ? api(`/entries/${kind}/${entry.id}`, "PUT", body) : api(`/entries/${kind}`, "POST", body)); dlg.close(); day = body.day; show("today"); }
      catch (er) { $(".err", dlg).textContent = er.message; }
    };
    if (k === "meal" && !entry) loadChips();
  };
  // Vorlagen: gestern übernehmen, um diese Uhrzeit, Rezepte, Favoriten, häufig. Antippen füllt das Formular, Menge und Uhrzeit lassen sich noch anpassen.
  const NUTR = ["kcal", "protein", "carbs", "fat", "fiber", "sugar", "sat_fat", "salt"];
  const setBase = (x) => { dlg._base = Object.fromEntries(NUTR.map((n) => [n, x[n] == null || x[n] === "" ? null : Number(x[n])])); };
  const readBase = () => Object.fromEntries(NUTR.map((n) => { const v = $("#f_" + n, dlg)?.value; return [n, v === "" || v == null ? null : Number(v)]; }));
  // Suche: eigene Favoriten und Produkte zuerst, dann Open Food Facts. Ein Treffer führt zur Mengenwahl wie beim Strichcode.
  let hits = [], searchTimer = 0, searchSeq = 0;
  function onSearchInput(e) {
    clearTimeout(searchTimer);
    const q = e.target.value.trim(), box = $("#fres", dlg), mine = ++searchSeq;
    if (q.length < 2) { box.innerHTML = ""; return; }
    box.innerHTML = '<p class="muted small">Suche …</p>';
    searchTimer = setTimeout(async () => {
      try {
        const r = await api("/foods/search?q=" + encodeURIComponent(q));
        if (mine !== searchSeq || !$("#fres", dlg)) return;                    // veraltete Antwort
        hits = [...r.products, ...r.off];
        const favs = r.favorites.map((x) => `<button type="button" class="hit" data-fill='${esc(JSON.stringify(x))}'><b>★ ${esc(x.name)}</b><small>${fmt(x.kcal)} kcal je Portion</small></button>`).join("");
        const list = hits.map((p, i) => `<button type="button" class="hit" data-hit="${i}"><b>${esc(p.name)}</b><small>${p.brand ? esc(p.brand) + " · " : ""}${p.origin === "user" ? "eigenes Produkt · " : ""}${fmt(p.per100.kcal)} kcal je 100 ${p.unit}${p.complete ? "" : " · unvollständig"}</small></button>`).join("");
        box.innerHTML = (favs || list ? `<div class="hits">${favs}${list}</div>` : '<p class="muted small">Nichts gefunden.</p>') + (r.off_error ? `<p class="small muted">${esc(r.off_error)}</p>` : "") + (r.off.length ? '<p class="small muted">Online-Daten: Open Food Facts (ODbL), Angaben ohne Gewähr.</p>' : "");
      } catch (er) { if (mine === searchSeq && $("#fres", dlg)) $("#fres", dlg).innerHTML = `<p class="small" role="alert">${esc(er.message)}</p>`; }
    }, 450);
  }
  async function loadChips() {
    const [fav, sug, rec] = await Promise.all([api("/favorites").catch(() => null), api("/suggestions").catch(() => null), api("/recipes").catch(() => null)]);
    const box = $("#chips", dlg); if (!box) return;
    const chip = (x, pre = "") => `<button type="button" class="chip" data-fill='${esc(JSON.stringify(x))}'>${pre}${esc(x.name)}<small>${fmt(x.kcal)} kcal</small></button>`;
    const grp = (title, arr) => (arr.length ? `<div class="small muted">${title}</div><div class="chips">${arr.join("")}</div>` : "");
    const y = sug?.yesterday;
    box.innerHTML = (y?.meals.length ? `<button type="button" class="btn alt" data-yday="${y.day}" style="margin:8px 0 0;width:100%">Wie gestern: ${y.meals.length} ${y.meals.length === 1 ? "Mahlzeit" : "Mahlzeiten"}, ${fmt(y.kcal)} kcal übernehmen</button>` : "")
      + grp("Um diese Uhrzeit gegessen", (sug?.slot ?? []).map((x) => chip(x)))
      + grp("Rezepte (1 Portion)", (rec?.recipes ?? []).slice(0, 8).map((r) => chip({ name: r.name, ...r.per_portion }, "🍲 ")))
      + grp("Favoriten", (fav?.favorites ?? []).slice(0, 8).map((x) => chip(x, "★ ")))
      + grp("Häufig gegessen", (fav?.frequent ?? []).slice(0, 6).map((x) => chip(x)));
    box.onclick = chipClick;
    async function chipClick(e) {
      const yb = e.target.closest("[data-yday]");
      if (yb) { yb.disabled = true; try { const r = await api("/entries/copy", "POST", { from: yb.dataset.yday, keep_times: true }); dlg.close(); toast(`${r.copied} Mahlzeiten von gestern übernommen (Uhrzeiten wie gestern, bei Bedarf anpassen)`, r.batch_id); day = null; show("today"); } catch (er) { yb.disabled = false; alert(er.message); } return; }
      const b = e.target.closest("[data-fill]"); if (!b) return;
      const x = JSON.parse(b.dataset.fill);
      for (const n of ["name", ...NUTR]) { const el = $("#f_" + n, dlg); if (el) el.value = x[n] ?? ""; }
      setBase(x);
    }
    const fres = $("#fres", dlg);
    if (fres) fres.onclick = (e) => {
      const h = e.target.closest("[data-hit]");
      if (h) { openBarcode({ api, dlg, product: hits[Number(h.dataset.hit)], day: $("#f_day", dlg).value || day, time: $("#f_time", dlg).value || "12:00", onBack: () => draw("meal"), onSaved: (d) => { day = d; show("today"); } }); return; }
      if (e.target.closest("[data-fill]")) chipClick(e);
    };
  }
  dlg.oninput = (e) => { if (e.target.id?.startsWith("f_")) dlg._base = null; };      // von Hand geändert: nächste Skalierung geht von den neuen Werten aus
  dlg.onclick = (e) => {
    const b = e.target.closest("[data-scale]"); if (!b) return;
    if (!dlg._base) setBase(readBase());
    const f = Number(b.dataset.scale);
    for (const n of NUTR) { const el = $("#f_" + n, dlg), v = dlg._base[n]; if (el && v != null) el.value = n === "kcal" ? Math.round(v * f) : n === "salt" ? Math.round(v * f * 100) / 100 : Math.round(v * f * 10) / 10; }
    dlg.querySelectorAll("[data-scale]").forEach((x) => x.setAttribute("aria-pressed", String(x === b)));
  };
  dlg.addEventListener("close", () => { dlg.oninput = dlg.onclick = null; dlg._base = null; }, { once: true });
  draw(kind); dlg.showModal();
}

// ---------- Verlauf ----------
let chartMode = ["report", "review", "progress"].includes(localStorage.getItem("chartMode")) ? localStorage.getItem("chartMode") : "chart";
const modeBar = () => `<div class="ranges seg" role="group" aria-label="Ansicht">${[["chart", "Kurve"], ["report", "Bericht"], ["review", "Rückblick"], ["progress", "Fortschritt"]].map(([k, l]) => `<button class="chip" data-mode="${k}" aria-pressed="${k === chartMode}" style="justify-content:center">${l}</button>`).join("")}</div>`;
async function viewChart() {
  if (chartMode === "progress") {
    $("#view").innerHTML = `<h2 style="margin-top:4px">Verlauf</h2>${modeBar()}<div id="plus"></div>`;
    $("#view").onclick = (e) => { const b = e.target.closest("button[data-mode]"); if (b) { chartMode = b.dataset.mode; localStorage.setItem("chartMode", chartMode); show("chart"); } };
    await renderPlus($("#plus"), api, { toast, goToday }, "progress").catch((er) => { $("#plus").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
    return;
  }
  if (chartMode === "review") {
    $("#view").innerHTML = `<h2 style="margin-top:4px">Verlauf</h2>${modeBar()}<div id="rvbox"></div>`;
    $("#view").onclick = (e) => { const b = e.target.closest("button[data-mode]"); if (b) { chartMode = b.dataset.mode; localStorage.setItem("chartMode", chartMode); show("chart"); } };
    await renderReview($("#rvbox"), api, cur?.today?.day ?? new Date().toISOString().slice(0, 10)).catch((er) => { $("#rvbox").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
    return;
  }
  if (chartMode === "report") {
    $("#view").innerHTML = `<h2 style="margin-top:4px">Verlauf</h2>${modeBar()}<div id="repbar"></div><div id="rep"></div>`;
    const ctx = { api, user }, v = $("#view");
    reportShell(v, ctx);
    const h = v.onclick;
    v.onclick = (e) => { const b = e.target.closest("button[data-mode]"); if (b) { chartMode = b.dataset.mode; localStorage.setItem("chartMode", chartMode); show("chart"); } else h(e); };
    await renderReport(v, ctx).catch((er) => { $("#rep").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
    return;
  }
  const chip = (s) => `<button class="chip" data-k="${s.k}" aria-pressed="${sel.has(s.k)}" style="--col:var(${s.col})"><i></i>${s.l}</button>`;
  $("#view").innerHTML = `<h2 style="margin-top:4px">Verlauf</h2>${modeBar()}
    <div class="ranges">${[7, 30, 90, 365].map((r) => `<button class="chip" data-range="${r}" aria-pressed="${r === range}" style="justify-content:center">${r === 365 ? "1 Jahr" : r + " Tage"}</button>`).join("")}</div>
    <div class="chips">${SERIES.filter((s) => DEFAULT_SERIES.includes(s.k)).map(chip).join("")}</div>
    <details class="more" id="morecurves" ${SERIES.some((s) => !DEFAULT_SERIES.includes(s.k) && sel.has(s.k)) ? "open" : ""}><summary>Weitere Kurven (${SERIES.length - DEFAULT_SERIES.length})</summary><div class="chips">${SERIES.filter((s) => !DEFAULT_SERIES.includes(s.k)).map(chip).join("")}</div></details>
    <div class="card"><div class="chart" id="chart"></div><div id="legend" class="small" style="margin-top:8px"></div></div>
    <p class="muted small">Links und rechts stehen die Skalen der ersten beiden gewählten Kurven in deren Farbe. Weitere Kurven haben jeweils eine eigene Skala. Soll (gestrichelt) und Ist teilen sich eine. Die Werte erscheinen beim Berühren des Diagramms. Defizit gibt es nur für Tage mit erfassten Mahlzeiten.</p>`;
  $("#view").onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.mode) { chartMode = b.dataset.mode; localStorage.setItem("chartMode", chartMode); return show("chart"); }
    if (b.dataset.range) { range = Number(b.dataset.range); localStorage.setItem("range", range); show("chart"); }
    if (b.dataset.k) { sel.has(b.dataset.k) ? sel.delete(b.dataset.k) : sel.add(b.dataset.k); localStorage.setItem("sel", JSON.stringify([...sel])); b.setAttribute("aria-pressed", sel.has(b.dataset.k)); drawChart(); }
  };
  chartRows = (await api(`/series?days=${range}`)).rows;
  drawChart();
}
function drawChart() {
  const box = $("#chart"), legend = $("#legend"), rows = chartRows, n = rows.length;
  const active = SERIES.filter((s) => sel.has(s.k) && rows.some((r) => r[s.k] != null));
  if (!active.length) { box.innerHTML = '<p class="muted" style="margin:0">Keine Daten für die gewählten Kurven in diesem Zeitraum.</p>'; legend.innerHTML = ""; return; }
  // Soll- und Ist-Kurve teilen sich eine Skala, sonst wäre der Abgleich wertlos
  const scaleOf = (s) => {
    const grp = s.share ?? s.k, fin = SERIES.filter((t) => (t.share ?? t.k) === grp && active.includes(t)).flatMap((t) => rows.map((r) => r[t.k]).filter((v) => v != null));
    let lo = Math.min(...fin), hi = Math.max(...fin); if (lo === hi) { lo -= 1; hi += 1; }
    const pad = (hi - lo) * 0.08; return { grp, lo: lo - pad, hi: hi + pad };
  };
  const axes = []; for (const s of active) { const sc = scaleOf(s); if (!axes.some((a) => a.grp === sc.grp)) axes.push({ ...sc, s }); }
  const W = Math.max(300, box.clientWidth || 700), H = 260, L = 44, R = axes.length > 1 ? 44 : 8, T = 16, B = 22;
  const x = (i) => (n === 1 ? W / 2 : L + (i * (W - L - R)) / (n - 1));
  let svg = [1, 2, 3].map((g) => `<line x1="${L}" x2="${W - R}" y1="${T + ((H - T - B) * g) / 4}" y2="${T + ((H - T - B) * g) / 4}" style="stroke:var(--line)"/>`).join("");
  let leg = "";
  for (const s of active) {
    const vals = rows.map((r) => r[s.k]), own = vals.filter((v) => v != null);
    const { lo, hi } = scaleOf(s), real = [Math.min(...own), Math.max(...own)];
    const y = (v) => (T + (H - T - B) * (1 - (v - lo) / (hi - lo))).toFixed(1);
    let path = "", pen = false, dots = "";
    vals.forEach((v, i) => {
      if (v == null) { pen = false; return; }
      path += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v)}`; pen = true;
      if (s.dots || (vals[i - 1] == null && vals[i + 1] == null)) dots += `<circle cx="${x(i).toFixed(1)}" cy="${y(v)}" r="${s.dots ? 3.5 : 3}" style="fill:var(${s.col})"/>`;
    });
    svg += (s.dots ? "" : `<path d="${path}" fill="none" stroke-width="${s.dash ? 2 : 2.5}" ${s.dash ? 'stroke-dasharray="6 4"' : ""} stroke-linejoin="round" stroke-linecap="round" style="stroke:var(${s.col})"/>`) + dots;
    leg += `<div><span style="color:var(${s.col})">●</span> ${s.l}: ${fmt(real[0], s.d)} bis ${fmt(real[1], s.d)} ${s.u}</div>`;
  }
  axes.slice(0, 2).forEach((a, k) => {           // Skala der ersten beiden Kurven: links und rechts, in deren Farbe
    const left = k === 0, ax = left ? L - 6 : W - R + 6, anc = left ? "end" : "start";
    for (const g of [1, 2, 3]) svg += `<text x="${ax}" y="${T + ((H - T - B) * g) / 4 + 4}" text-anchor="${anc}" font-size="11" font-weight="700" style="fill:var(${a.s.col})">${fmt(a.lo + (a.hi - a.lo) * (1 - g / 4), a.s.d)}</text>`;
    svg += `<text x="${ax}" y="${T - 4}" text-anchor="${anc}" font-size="10" style="fill:var(--muted)">${a.s.u}</text>`;
  });
  const lab = (i, a) => `<text x="${x(i)}" y="${H - 6}" text-anchor="${a}" font-size="12" style="fill:var(--muted)">${shortDay(rows[i].day)}</text>`;
  svg += lab(0, n > 1 ? "start" : "middle") + (n > 2 ? lab(Math.floor((n - 1) / 2), "middle") : "") + (n > 1 ? lab(n - 1, "end") : "");
  box.innerHTML = `<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="Verlauf der gewählten Kurven">${svg}<line id="vl" y1="${T}" y2="${H - B}" visibility="hidden" style="stroke:var(--muted)"/></svg><div class="tip" hidden></div>`;
  legend.innerHTML = leg;
  const svgEl = $("svg", box), tip = $(".tip", box), vl = $("#vl", box);
  const move = (ev) => {
    const rc = svgEl.getBoundingClientRect(), fx = ((ev.clientX - rc.left) / rc.width) * W;
    const i = n === 1 ? 0 : Math.max(0, Math.min(n - 1, Math.round(((fx - L) * (n - 1)) / (W - L - R))));
    vl.setAttribute("x1", x(i)); vl.setAttribute("x2", x(i)); vl.setAttribute("visibility", "visible");
    tip.hidden = false;
    tip.innerHTML = `<b>${new Date(rows[i].day + "T00:00:00").toLocaleDateString("de-DE", { weekday: "short", day: "numeric", month: "short" })}</b>${active.map((s) => `<div><span style="color:var(${s.col})">●</span> ${s.l}: ${fmt(rows[i][s.k], s.d)} ${s.u}</div>`).join("")}`;
    const px = (x(i) / W) * rc.width, w = tip.offsetWidth;
    tip.style.left = Math.max(0, Math.min(rc.width - w, px - w / 2)) + "px";
  };
  svgEl.onpointermove = move; svgEl.onpointerdown = move;
  svgEl.onpointerleave = () => { tip.hidden = true; vl.setAttribute("visibility", "hidden"); };
}

// ---------- Ziel ----------
async function viewGoal(saved) {
  const [{ user: u }, d, { favorites }, rc, cal] = await Promise.all([api("/me"), api("/day"), api("/favorites"), api("/recipes").catch(() => null), api("/calibration").catch(() => null)]);
  user = u; const p = d.plan;
  const factors = [[1.2, "Überwiegend sitzend (1,2)"], [1.3, "Leicht aktiv, immer wieder auf den Beinen (1,3)"], [1.4, "Viel auf den Beinen, z. B. Verkauf oder Pflege (1,4)"], [1.5, "Körperlich arbeitend, z. B. Handwerk (1,5)"]];
  if (!factors.some(([v]) => v === u.activity_factor)) factors.push([u.activity_factor, `Eigener Wert (${fmt(u.activity_factor, 2)})`]);
  const inp = (id, label, type, val, extra = "") => `<div><label for="${id}">${label}</label><input id="${id}" type="${type}" ${type === "number" && !extra.includes("inputmode") ? 'inputmode="decimal"' : ""} value="${esc(val ?? "")}" ${extra}></div>`;
  $("#view").innerHTML = `<h2 style="margin-top:4px">Ziel und Profil</h2>
    <form class="card" id="gf">
      <label for="sex">Geschlecht (für den Grundumsatz)</label><select id="sex"><option value="">Bitte wählen</option><option value="m" ${u.sex === "m" ? "selected" : ""}>Männlich</option><option value="f" ${u.sex === "f" ? "selected" : ""}>Weiblich</option></select>
      <div class="row2">${inp("h", "Größe (cm)", "number", u.height_cm, 'step="any" min="100" max="250"')}${inp("by", "Geburtsjahr", "number", u.birth_year, 'min="1900" max="2020" inputmode="numeric"')}</div>
      <label for="af">Alltagsaktivität ohne Training</label><select id="af">${factors.map(([v, l]) => `<option value="${v}" ${v === u.activity_factor ? "selected" : ""}>${l}</option>`).join("")}</select>
      <div class="row2">${inp("gk", "Zielgewicht (kg)", "number", u.goal_kg, 'step="any" min="30"')}${inp("gd", "Zieldatum", "date", u.goal_date)}</div>
      <details class="more adv"><summary>Erweiterte Einstellungen: Nährstoffziele, Wasser, Zeitzone</summary>
      <div class="row2">${inp("pp", "Protein (g pro kg)", "number", u.protein_per_kg, 'step="any" min="0.5" max="4"')}${inp("fp", "Fett (% der Kalorien)", "number", u.fat_pct, 'min="10" max="60" inputmode="numeric"')}</div>
      <div class="row2">${inp("wg", "Wasserziel (ml)", "number", u.water_goal_ml, 'min="500" max="10000" step="50" inputmode="numeric"')}${inp("fg", "Ballaststoffziel (g)", "number", u.fiber_goal_g, 'min="5" max="100" inputmode="numeric"')}</div>
      <div class="row2">${inp("sg", "Salz höchstens (g)", "number", u.salt_goal_g, 'min="1" max="30" step="0.5"')}${inp("tz", "Zeitzone", "text", u.tz)}</div></details>
      <div class="err" role="alert">${saved ? `<span class="good">Gespeichert.${p.target_kcal != null ? " Dein Tagesbudget: " + fmt(p.target_kcal) + " kcal pro Tag." : ""}</span>` : ""}</div><button class="btn">Speichern</button></form>
    <h2>Dein Plan</h2><div class="card">${p.target_kcal == null ? '<p class="muted" style="margin:0">Sobald Profil und ein Gewicht vorhanden sind, erscheint hier der Plan.</p>' : `
      <p style="margin-top:0"><b>${fmt(p.target_kcal)} kcal</b> pro Tag, zuzüglich Training.</p>
      <p>${u.goal_kg == null || !u.goal_date ? "Ohne Zielgewicht und Zieldatum entspricht das dem Erhaltungsbedarf." : p.days_left > 0 ? `Nötiges Defizit: <b>${fmt(p.required_deficit_kcal)} kcal</b> pro Tag, etwa ${fmt(p.kg_per_week, 2)} kg pro Woche, noch ${fmt(p.days_left)} Tage.` : "Das Zieldatum ist erreicht oder vorbei."}</p>
      <p>Protein ${fmt(p.protein_g)} g, Kohlenhydrate ${fmt(p.carbs_g)} g, Fett ${fmt(p.fat_g)} g pro Tag.</p>
      ${p.warnings.map((w) => `<div class="hint">${esc(w)}</div>`).join("")}`}
      <p class="muted small" style="margin-bottom:0">Rechenbasis: Grundumsatz nach Mifflin-St Jeor × Alltagsfaktor, 7.700 kcal entsprechen etwa 1 kg Körpergewicht (grobe Näherung). Das ist keine medizinische Beratung.</p></div>
    ${calibrationCard(cal)}
    <h2>Meine Lebensmittel</h2><div class="card"><p style="margin-top:0">${favorites.length} ${favorites.length === 1 ? "Favorit" : "Favoriten"}${rc ? `, ${rc.recipes.length} ${rc.recipes.length === 1 ? "Rezept" : "Rezepte"}` : ""}</p><button class="btn alt" data-goto="foods" style="margin-top:0">Favoriten und Rezepte öffnen</button></div>`;
  $("#view").onclick = async (e) => {
    const c = e.target.closest("[data-cal]"); if (c) { try { await api("/profile", "PUT", { activity_factor: Number(c.dataset.cal) }); show("goal", true); } catch (er) { alert(er.message); } return; }
    const g = e.target.closest("[data-goto]"); if (g) { foodsBack = "goal"; show(g.dataset.goto); }
  };
  $("#gf").onsubmit = async (e) => {
    e.preventDefault();
    const num = (id) => ($("#" + id).value === "" ? undefined : Number($("#" + id).value));
    try {
      await api("/profile", "PUT", { sex: $("#sex").value || undefined, height_cm: num("h"), birth_year: num("by"), activity_factor: num("af"), goal_kg: num("gk") ?? null, goal_date: $("#gd").value || null, protein_per_kg: num("pp"), fat_pct: num("fp"), tz: $("#tz").value || undefined, water_goal_ml: num("wg"), fiber_goal_g: num("fg"), salt_goal_g: num("sg") });
      show("goal", true);
    } catch (er) { $(".err").textContent = er.message; }
  };
}

// ---------- Meine Lebensmittel (Favoriten und Rezepte) ----------
async function viewFoods() {
  $("#view").innerHTML = `<button class="link" data-back style="padding-left:0">‹ Zurück</button><h2 style="margin-top:0">Meine Lebensmittel</h2><p class="muted small" style="margin-top:4px">Vorlagen, die du beim Eintragen mit einem Tipp übernimmst.</p><div id="plus"></div>`;
  $("#view").onclick = (e) => { if (e.target.closest("[data-back]")) show(foodsBack === "foods" ? "goal" : foodsBack); };
  await renderPlus($("#plus"), api, { toast, goToday }, "foods").catch((er) => { $("#plus").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
}

// ---------- Konto (und Verbindungen) ----------
const device = (ua = "") => {
  const os = /iPhone|iPad/.test(ua) ? "iOS" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : /Mac OS/.test(ua) ? "macOS" : /Linux/.test(ua) ? "Linux" : "Gerät";
  const br = /Edg\//.test(ua) ? "Edge" : /Firefox\//.test(ua) ? "Firefox" : /Chrome\//.test(ua) ? "Chrome" : /Safari\//.test(ua) ? "Safari" : "Browser";
  return `${br} auf ${os}`;
};
const dt = (ms) => { const d = new Date(Number(ms)); return Number.isNaN(d.getTime()) ? "unbekannt" : d.toLocaleString("de-DE", { dateStyle: "medium", timeStyle: "short" }); };
function expiry(t) {
  if (!t.expires_at) return '<span class="muted">läuft nie ab (älterer Token)</span>';
  const left = t.expires_at - Date.now();
  if (left < 0) return '<span style="color:var(--bad)">abgelaufen</span>';
  const days = Math.ceil(left / 864e5);
  return left < 14 * 864e5 ? `<span class="warnc">läuft in ${days} Tagen ab</span>` : `<span class="muted">läuft am ${new Date(Number(t.expires_at)).toLocaleDateString("de-DE")} ab</span>`;
}
async function viewConnect(newToken) {
  const [{ tokens: allTokens }, { sessions }] = await Promise.all([api("/tokens"), api("/sessions")]);
  const tokens = allTokens.filter((t) => t.scope !== "ingest");
  const soon = tokens.some((t) => t.expires_at && t.expires_at - Date.now() < 14 * 864e5);
  if (newToken) connOpen = true;
  const sesRow = (x) => `<li style="grid-template-columns:1fr 44px"><div><b>${esc(device(x.ua))}</b>${x.current ? '<span class="tag">dieses Gerät</span>' : ""}<div class="muted small">angemeldet ${dt(x.created_at)}</div><div class="muted small">zuletzt aktiv ${dt(x.last_seen)}</div></div>${x.current ? "<span></span>" : `<button class="x" data-ses="${x.id}" aria-label="${esc(device(x.ua))} abmelden">×</button>`}</li>`;
  $("#view").innerHTML = `<h2 style="margin-top:4px">Konto</h2>
    <div class="card"><p style="margin-top:0">${esc(user.email)}</p><div class="btns" style="display:flex;gap:8px;flex-wrap:wrap"><a class="btn alt" href="/api/export/all.zip" download style="margin:0;text-decoration:none">Alle Daten exportieren (ZIP)</a><button class="btn alt" id="lo" style="margin:0">Abmelden</button></div>
      <p class="muted small" style="margin:10px 0 0">Der Export enthält Einträge, Profil, Favoriten, eigene Produkte und Änderungsverlauf als JSON und CSV, aber keine Passwörter oder Token.</p></div>
    <h2>Rundgang</h2><div class="card"><p style="margin-top:0">Eine kurze Einführung in die wichtigsten Stellen der App, inklusive Profil in vier Fragen.</p><button class="btn alt" id="tour" style="margin-top:0">Rundgang starten</button></div>
    <details class="more fold" id="pwd"><summary>Passwort ändern</summary>
    <form id="pf"><label for="pc" style="margin-top:0">Aktuelles Passwort</label><input id="pc" type="password" autocomplete="current-password" required>
      <label for="pn">Neues Passwort (mindestens 10 Zeichen)</label><input id="pn" type="password" autocomplete="new-password" minlength="10" required>
      <label for="pn2">Neues Passwort wiederholen</label><input id="pn2" type="password" autocomplete="new-password" minlength="10" required>
      <label class="chk"><input id="prt" type="checkbox" checked> <span>Auch alle API-Tokens widerrufen (Claude, Kurzbefehle müssen danach neu verbunden werden)</span></label>
      <div class="err" id="pe" role="alert"></div><button class="btn" style="margin-top:4px">Passwort ändern</button>
      <p class="muted small" style="margin-bottom:0">Alle anderen Geräte werden dabei abgemeldet.</p></form></details>
    <h2>Angemeldete Geräte</h2>
    <div class="card"><ul class="entries">${sessions.slice(0, 5).map(sesRow).join("")}</ul>${sessions.length > 5 ? `<details class="more"><summary>Weitere Geräte (${sessions.length - 5})</summary><ul class="entries">${sessions.slice(5).map(sesRow).join("")}</ul></details>` : ""}
      ${sessions.length > 1 ? '<button class="btn alt" id="others" style="margin-top:8px">Alle anderen abmelden</button>' : ""}</div>
    <details class="more fold" id="conn" ${connOpen ? "open" : ""}><summary>Verbindungen: Claude, Apple Health, Telegram</summary>
    <h2 style="margin-top:12px">Claude verbinden</h2>
    <div class="card"><ol class="steps"><li>Unten einen Token erstellen. Er wird nur einmal angezeigt.</li>
      <li>In Claude öffnen: Customize, Connectors, Add custom connector.</li>
      <li>Server-URL eintragen: <b>${esc(location.origin)}/mcp</b></li>
      <li>Im Bereich Request headers eintragen: <code>Authorization: Bearer &lt;dein Token&gt;</code>. Keine OAuth-Anmeldung wählen.</li>
      <li>Im Chat schreiben, zum Beispiel: „Mittags zwei Spiegeleier und eine Scheibe Vollkornbrot, danach 45 Minuten Radfahren.“</li></ol>
      <p class="muted small" style="margin-bottom:0">Claude verbindet sich aus der Anthropic-Cloud. Die URL muss deshalb per HTTPS aus dem Internet erreichbar sein.</p></div>
    ${newToken ? `<div class="card" style="margin-top:12px"><b>Neuer Token</b><div class="token" id="nt">${esc(newToken)}</div><button class="btn alt" id="cp" style="margin-top:0">Kopieren</button><p class="muted small">Jetzt kopieren. Später ist er nicht mehr sichtbar. Läuft er ab, erstellst du einen neuen und trägst ihn im Connector ein.</p></div>` : ""}
    <h2>Tokens</h2>${soon ? '<div class="hint">Ein Token läuft bald ab. Erstelle rechtzeitig einen neuen, sonst verliert Claude den Zugriff.</div>' : ""}
    <div class="card">${tokens.length ? `<ul class="entries">${tokens.map((t) => `<li style="grid-template-columns:1fr 44px"><div><b>${esc(t.name)}</b><div class="small">${expiry(t)}</div><div class="muted small">${t.last_used ? "zuletzt genutzt " + dt(Date.parse(t.last_used)) : "noch nicht genutzt"}</div></div><button class="x" data-rm="${t.id}" aria-label="Token ${esc(t.name)} widerrufen">×</button></li>`).join("")}</ul>` : '<p class="muted" style="margin:0">Noch kein Token.</p>'}
      <form id="tf" style="display:grid;grid-template-columns:1fr;gap:8px;margin-top:12px"><input id="tn" placeholder="Name, z. B. Claude" required maxlength="60" aria-label="Name des Tokens">
        <select id="td" aria-label="Gültigkeit"><option value="30">30 Tage</option><option value="90" selected>90 Tage</option><option value="365">1 Jahr</option></select>
        <button class="btn" style="margin:0">Token erstellen</button></form></div>
    <div id="health"></div>
    <div id="telegram"></div></details>`;
  $("#conn").addEventListener("toggle", (ev) => (connOpen = ev.target.open));
  $("#tour").onclick = () => startTour(tourCtx());
  renderTelegram($("#telegram"), api).catch((er) => { $("#telegram").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
  renderHealth($("#health"), api).catch((er) => { $("#health").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
  $("#tf").onsubmit = async (e) => { e.preventDefault(); const r = await api("/tokens", "POST", { name: $("#tn").value, days: Number($("#td").value) }); show("connect", r.token); };
  $("#pf").onsubmit = async (e) => {
    e.preventDefault(); const err = $("#pe");
    if ($("#pn").value !== $("#pn2").value) { err.textContent = "Die neuen Passwörter stimmen nicht überein."; return; }
    try { await api("/password", "POST", { current: $("#pc").value, next: $("#pn").value, revoke_tokens: $("#prt").checked }); show("connect"); }
    catch (er) { err.textContent = er.message; }
  };
  $("#cp")?.addEventListener("click", () => navigator.clipboard.writeText(newToken).then(() => ($("#cp").textContent = "Kopiert")));
  $("#view").onclick = async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.dataset.rm && confirm("Token widerrufen? Verbundene Clients verlieren den Zugriff.")) { await api("/tokens/" + b.dataset.rm, "DELETE"); show("connect"); }
    else if (b.dataset.ses) { await api("/sessions/" + b.dataset.ses, "DELETE"); show("connect"); }
    else if (b.id === "others" && confirm("Alle anderen Geräte abmelden?")) { await api("/sessions", "DELETE"); show("connect"); }
  };
  $("#lo").onclick = async () => { await api("/logout", "POST").catch(() => {}); (await caches.keys()).forEach((k) => caches.delete(k)); user = null; day = null; authView(); };
}

async function viewAudit() {
  const { events } = await api("/audit");
  const actorLabel = (e) => e.actor_type === "claude" ? "Claude" : e.actor_type === "system" ? "System" : "Anwender";
  const dt = (s) => new Date(s).toLocaleString("de-DE", { day:"2-digit", month:"2-digit", year:"numeric", hour:"2-digit", minute:"2-digit" });
  $("#view").innerHTML = `<h2 style="margin-top:4px">Änderungen</h2><p class="muted small" style="margin-top:0">Jede Änderung an deinen Daten steht hier, auch die vom Assistenten oder aus Verbindungen. Mit „Rückgängig“ stellst du den Zustand davor wieder her (Audit-Trail).</p>
    ${events.length ? `<div class="card"><ul class="entries">${events.map((e) => `
      <li style="grid-template-columns:1fr auto">
        <div>
          <div class="small muted">${dt(e.created_at)} · ${actorLabel(e)} · ${esc(e.actor_name)}</div>
          <b>${esc(e.summary)}</b>
          ${e.status === "undone" ? '<div class="muted small">Rückgängig gemacht</div>' : e.status === "conflict" ? '<div class="warnc small">Konflikt</div>' : ""}
          <details class="small muted"><summary>Vorher / Nachher</summary><pre>${esc(JSON.stringify({before:e.before_data,after:e.after_data},null,2))}</pre></details>
        </div>
        ${e.status === "active" && e.action !== "undo" ? `<button class="btn alt" data-audit-undo="${e.id}" style="padding:8px 10px">Rückgängig</button>` : ""}
      </li>`).join("")}</ul></div>` : '<div class="card"><p class="muted" style="margin:0">Noch keine Aktionen erfasst.</p></div>'}`;
  $("#view").onclick = async (e) => {
    const b = e.target.closest("[data-audit-undo]");
    if (!b) return;
    if (!confirm("Diese Aktion rückgängig machen?")) return;
    try { await api("/audit/" + b.dataset.auditUndo + "/undo", "POST"); show("audit"); }
    catch (er) { alert(er.message); show("audit"); }
  };
}

addEventListener("resize", () => { if (tab === "chart" && $("#chart")) drawChart(); });
const views = { today: viewToday, chart: viewChart, goal: viewGoal, audit: viewAudit, connect: viewConnect, foods: viewFoods };

if ("serviceWorker" in navigator) navigator.serviceWorker.register("/sw.js").catch(() => {});
try { user = (await api("/me")).user; } catch {}
user ? shell() : authView();

// Der Chat hat Daten geändert: aktuelle Ansicht im Hintergrund neu laden
document.addEventListener("nutritrack:changed", () => { if (user) show(tab); });
