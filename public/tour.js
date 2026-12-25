// Rundgang: Willkommen, Profil in vier Fragen, Markierungen über „Heute“. Ohne KI, ohne Bibliothek.
// Der Fortschritt liegt am Konto (users.tour_state: leer = noch nicht angeboten, done, skipped) und gilt damit auf jedem Gerät.
const $ = (s, r = document) => r.querySelector(s);
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const reduced = () => matchMedia("(prefers-reduced-motion:reduce)").matches;

const FACTORS = [[1.2, "Überwiegend sitzend", "Büro, wenig Wege am Tag"], [1.3, "Leicht aktiv", "Immer wieder auf den Beinen"], [1.4, "Viel auf den Beinen", "z. B. Verkauf, Pflege, Service"], [1.5, "Körperlich arbeitend", "z. B. Handwerk, Bau, Landwirtschaft"]];
const STEPS = [
  { sel: ".hero", title: "Dein Tag auf einen Blick", text: "Oben siehst du, wie viele Kalorien heute noch übrig sind. Das Budget kommt aus deinem Profil und wächst mit jedem Training." },
  { sel: ".tiles", title: "Nährwerte und Wasser", text: "Protein, Kohlenhydrate und Fett mit Tageszielen. Darunter das Wasser mit zwei Schnelltasten. Salz, Ballaststoffe und mehr findest du unter „Mehr Werte“." },
  { sel: ".fab", title: "Eintragen", text: "Mit dem Plus trägst du Mahlzeiten, Training, Wasser oder Gewicht ein. Im Dialog helfen Suche, Strichcode, „Wie gestern“, Favoriten und Rezepte.", tryit: "Dialog ansehen" },
  { sel: ".chat-fab", title: "Assistent", text: "Schreib einfach „Mittags zwei Spiegeleier und Brot“ oder fotografiere dein Essen. Der Assistent schätzt die Werte und trägt sie ein. Alles lässt sich rückgängig machen.", optional: true },
  { sel: "nav", title: "Die fünf Bereiche", text: "Verlauf: Kurve, Bericht, Wochenrückblick und Fortschritt. Ziel: Profil, Plan und Alltagsfaktor. Änderungen: alles, was sich geändert hat, mit „Rückgängig“. Konto: Passwort, Export und Verbindungen wie Apple Health oder Telegram." },
  { center: true, title: "Fertig", text: "Das war der Rundgang. Du findest ihn jederzeit unter Konto → Rundgang wieder." },
];

let busy = false;

// Kleiner Dialog mit eigenem Element, damit der Eintragsdialog (#dlg) unberührt bleibt.
function modal(html, { label, onCancel } = {}) {
  const d = document.createElement("dialog");
  d.className = "tourdlg"; d.setAttribute("aria-label", label);
  d.innerHTML = html;
  d.addEventListener("cancel", (e) => { e.preventDefault(); onCancel?.(); });
  document.body.append(d); d.showModal();
  return d;
}

async function save(ctx, state) {          // „Später“ überschreibt nie ein erledigtes Tutorial; ein Durchlauf setzt immer auf „done“
  const u = ctx.user();
  if (!u || (state === "skipped" ? u.tour_state != null : u.tour_state === "done")) return;
  try { await ctx.api("/tour", "POST", { state }); u.tour_state = state; } catch {}
}

// ---- 1. Willkommen (wird beim ersten Start angeboten, nie erzwungen) ----
export function offerTour(ctx) {
  if (busy) return; busy = true;
  const d = modal(`<h2 style="margin:0 0 8px">Willkommen bei Nutritrack</h2>
    <p>Dein Ernährungstagebuch: Kalorien, Nährwerte, Gewicht und Fortschritt an einem Ort. Einträge machst du per Hand, Suche, Strichcode oder im Chat mit dem Assistenten.</p>
    <p class="muted small" style="margin-top:0">Der Rundgang dauert etwa zwei Minuten: vier Fragen zu dir für dein Tagesbudget, dann zeigen wir dir die wichtigsten Stellen.</p>
    <div class="btns"><button type="button" class="btn alt" data-act="later">Später</button><button type="button" class="btn" data-act="go">Rundgang starten</button></div>
    <p class="muted small" style="margin:10px 0 0">Du findest ihn jederzeit unter Konto.</p>`, { label: "Willkommen", onCancel: () => later() });
  const close = () => { d.close(); d.remove(); busy = false; };
  const later = async () => { close(); await save(ctx, "skipped"); };
  d.onclick = async (e) => {
    const a = e.target.closest("[data-act]")?.dataset.act; if (!a) return;
    if (a === "later") return later();
    close(); await startTour(ctx);
  };
  $("[data-act=go]", d).focus();
}

// ---- Gesamtablauf ----
export async function startTour(ctx, { only } = {}) {
  if (busy) return;
  busy = true;
  try {
    const r = await profileWizard(ctx);
    if (r === "abort") { await save(ctx, "skipped"); return; }
    if (only === "profile") return;                  // „Kurz einrichten“ auf Heute: nur die Fragen, der Rundgang bleibt angeboten
    await spotlight(ctx);
    await save(ctx, "done");
  } finally { busy = false; }
}

// ---- 2. Profil in vier Fragen ----
function profileWizard(ctx) {
  return new Promise((resolve) => {
    const u = ctx.user() ?? {};
    const a = { sex: u.sex ?? "", birth_year: u.birth_year ?? "", height_cm: u.height_cm ?? "", kg: "", af: u.activity_factor ?? 1.3, goal: u.goal_kg ? "change" : "hold", goal_kg: u.goal_kg ?? "", goal_date: u.goal_date ?? "" };
    let step = 0, d;
    const N = 4;
    const radio = (name, val, title, sub, on) => `<label class="opt"><input type="radio" name="${name}" value="${val}" ${on ? "checked" : ""}><span><b>${title}</b>${sub ? `<small>${sub}</small>` : ""}</span></label>`;
    const body = () => [
      `<p class="q">Wer bist du?</p><fieldset class="opts"><legend class="sr">Geschlecht für den Grundumsatz</legend>${radio("sex", "m", "Männlich", "", a.sex === "m")}${radio("sex", "f", "Weiblich", "", a.sex === "f")}</fieldset><p class="muted small" style="margin-top:0">Das Geschlecht fließt nur in die Berechnung des Grundumsatzes ein.</p>
       <label for="t_by">Geburtsjahr</label><input id="t_by" type="number" inputmode="numeric" min="1900" max="2020" value="${esc(a.birth_year)}" placeholder="z. B. 1990" autocomplete="bday-year">`,
      `<p class="q">Größe und aktuelles Gewicht</p><div class="row2"><div><label for="t_h">Größe (cm)</label><input id="t_h" type="number" inputmode="decimal" step="any" min="100" max="250" value="${esc(a.height_cm)}" placeholder="z. B. 178"></div>
       <div><label for="t_kg">Gewicht (kg)</label><input id="t_kg" type="number" inputmode="decimal" step="any" min="20" value="${esc(a.kg)}" placeholder="${u.height_cm ? "leer = unverändert" : "z. B. 82,5"}"></div></div>`,
      `<p class="q">Wie aktiv bist du im Alltag, ohne Sport?</p><fieldset class="opts"><legend class="sr">Alltagsaktivität</legend>${FACTORS.map(([v, t, s]) => radio("af", v, t, s, Number(a.af) === v)).join("")}</fieldset>`,
      `<p class="q">Was ist dein Ziel?</p><fieldset class="opts"><legend class="sr">Ziel</legend>${radio("goal", "hold", "Gewicht halten", "Dein Budget entspricht dem Verbrauch", a.goal === "hold")}${radio("goal", "change", "Auf ein Zielgewicht hinarbeiten", "Abnehmen oder zunehmen bis zu einem Datum", a.goal === "change")}</fieldset>
       <div id="t_goal" ${a.goal === "change" ? "" : "hidden"}><div class="row2"><div><label for="t_gk">Zielgewicht (kg)</label><input id="t_gk" type="number" inputmode="decimal" step="any" min="30" value="${esc(a.goal_kg)}"></div>
       <div><label for="t_gd">Bis wann</label><input id="t_gd" type="date" value="${esc(a.goal_date)}"></div></div></div>`,
    ][step];
    const draw = (err = "") => {
      d.innerHTML = `<div class="tour-prog" aria-hidden="true">${Array.from({ length: N }, (_, i) => `<i class="${i <= step ? "on" : ""}"></i>`).join("")}</div>
        <p class="muted small" style="margin:8px 0 0">Frage ${step + 1} von ${N}</p>
        <form id="tw">${body()}<div class="err" role="alert">${esc(err)}</div>
        <div class="btns">${step ? '<button type="button" class="btn alt" data-act="back">Zurück</button>' : '<button type="button" class="btn alt" data-act="skip">Überspringen</button>'}<button class="btn">${step === N - 1 ? "Plan berechnen" : "Weiter"}</button></div></form>
        ${step ? '<p style="margin:6px 0 0;text-align:center"><button type="button" class="link" data-act="skip">Profil überspringen</button></p>' : ""}`;
      d.querySelectorAll("input[name=goal]").forEach((r) => (r.onchange = () => { $("#t_goal", d).hidden = r.value !== "change" || !r.checked; if (r.value === "change" && !$("#t_gd", d).value) $("#t_gd", d).value = new Date(Date.now() + 84 * 864e5).toISOString().slice(0, 10); }));
      $("input:not([type=radio])", d)?.focus({ preventScroll: true });
    };
    const read = () => {
      const v = (id) => $("#" + id, d)?.value ?? "", ch = (n) => d.querySelector(`input[name=${n}]:checked`)?.value;
      if (step === 0) { a.sex = ch("sex") ?? a.sex; a.birth_year = v("t_by"); }
      if (step === 1) { a.height_cm = v("t_h"); a.kg = v("t_kg"); }
      if (step === 2) a.af = ch("af") ?? a.af;
      if (step === 3) { a.goal = ch("goal") ?? a.goal; a.goal_kg = v("t_gk"); a.goal_date = v("t_gd"); }
    };
    const done = (r) => { d.close(); d.remove(); resolve(r); };
    const finish = async () => {
      const body = {}, num = (x) => (x === "" || x == null ? undefined : Number(String(x).replace(",", ".")));
      if (a.sex) body.sex = a.sex;
      if (num(a.birth_year)) body.birth_year = num(a.birth_year);
      if (num(a.height_cm)) body.height_cm = num(a.height_cm);
      body.activity_factor = Number(a.af);
      if (a.goal === "change" && num(a.goal_kg) && a.goal_date) { body.goal_kg = num(a.goal_kg); body.goal_date = a.goal_date; }
      else if (a.goal === "hold") { body.goal_kg = null; body.goal_date = null; }
      try {
        await ctx.api("/profile", "PUT", body);
        if (num(a.kg)) await ctx.api("/entries/weight", "POST", { kg: num(a.kg) });
        ctx.user(await ctx.reloadUser());
        const day = await ctx.api("/day");
        return plan(day.plan);
      } catch (er) { draw(er.message); }
    };
    const plan = (p) => {
      const ok = p.target_kcal != null;
      d.innerHTML = `<h2 style="margin:0 0 8px">${ok ? "Dein Tagesbudget" : "Fast geschafft"}</h2>
        ${ok ? `<p class="tour-big">${fmt(p.target_kcal)}<span> kcal pro Tag</span></p><p class="muted">Dazu kommt, was du an Training erfasst. Richtwerte pro Tag: Protein ${fmt(p.protein_g)} g, Kohlenhydrate ${fmt(p.carbs_g)} g, Fett ${fmt(p.fat_g)} g.</p>` : '<p>Für das Budget fehlen noch Angaben (Größe, Geburtsjahr, Geschlecht und ein Gewicht). Du kannst sie jederzeit unter „Ziel“ ergänzen.</p>'}
        ${(p.warnings ?? []).map((w) => `<div class="hint">${esc(w)}</div>`).join("")}
        <p class="muted small">Das sind Schätzwerte und keine medizinische Beratung. Du kannst alles unter „Ziel“ ändern.</p>
        <div class="btns"><button type="button" class="btn" data-act="next">Weiter zum Rundgang</button></div>`;
      $("[data-act=next]", d).focus();
    };
    d = modal("", { label: "Profil in vier Fragen", onCancel: () => done("abort") });
    d.onclick = (e) => { const b = e.target.closest("[data-act]"); if (!b) return; const act = b.dataset.act; if (act === "skip") done("cancel"); else if (act === "back") { read(); step--; draw(); } else if (act === "next") done("ok"); };
    d.onsubmit = (e) => {
      e.preventDefault(); read();
      if (step === 0 && a.birth_year && (Number(a.birth_year) < 1900 || Number(a.birth_year) > 2020)) return draw("Bitte ein Geburtsjahr zwischen 1900 und 2020 angeben.");
      if (step === 3 && a.goal === "change" && (!a.goal_kg || !a.goal_date)) return draw("Bitte Zielgewicht und Datum angeben oder „Gewicht halten“ wählen.");
      if (step < N - 1) { step++; draw(); } else finish();
    };
    draw();
  });
}

// ---- 3. Markierungen über „Heute“ ----
async function spotlight(ctx) {
  await ctx.showToday();
  window.scrollTo(0, 0);
  function target(s) { const el = s.sel && $(s.sel); return el && !el.hidden && el.getBoundingClientRect().width > 0 ? el : null; }
  const list = STEPS.filter((s) => s.center || target(s));      // fehlende Elemente (z. B. Chat nicht aktiviert) entfallen
  const prevFocus = document.activeElement;
  return new Promise((resolve) => {
    let i = 0;
    const block = document.createElement("div"), hl = document.createElement("div"), card = document.createElement("div");
    block.className = "tour-block"; hl.className = "tour-hl"; card.className = "tour-card";
    card.setAttribute("role", "dialog"); card.setAttribute("aria-modal", "true"); card.setAttribute("aria-live", "polite");
    document.body.append(block, hl, card);
    const place = () => {
      const s = list[i], el = s.center ? null : target(s);
      if (!el) { hl.style.display = "none"; Object.assign(card.style, { top: "50%", left: "50%", transform: "translate(-50%,-50%)" }); return; }
      hl.style.display = "";
      const r = el.getBoundingClientRect(), pad = 6;
      Object.assign(hl.style, { top: r.top - pad + "px", left: r.left - pad + "px", width: r.width + pad * 2 + "px", height: r.height + pad * 2 + "px" });
      card.style.transform = "none"; card.style.left = Math.max(12, (innerWidth - card.offsetWidth) / 2) + "px";
      const h = card.offsetHeight, below = r.bottom + pad + 12, above = r.top - pad - 12 - h;
      const top = below + h <= innerHeight - 8 ? below : above >= 8 ? above : Math.max(8, innerHeight - h - 12);
      card.style.top = top + "px";
    };
    const render = () => {
      const s = list[i], last = i === list.length - 1;
      card.innerHTML = `<p class="muted small" style="margin:0 0 4px">${last ? "&nbsp;" : `Schritt ${i + 1} von ${list.length - 1}`}</p><h3>${esc(s.title)}</h3><p>${esc(s.text)}</p>
        ${s.tryit ? `<button type="button" class="btn alt sm" data-t="try">${esc(s.tryit)}</button>` : ""}
        <div class="btns">${i ? '<button type="button" class="btn alt" data-t="back">Zurück</button>' : '<button type="button" class="btn alt" data-t="skip">Beenden</button>'}<button type="button" class="btn" data-t="next">${last ? "Los geht’s" : "Weiter"}</button></div>`;
      const el = s.center ? null : target(s);
      if (el && !el.closest("nav, .fab, .chat-fab")) el.scrollIntoView({ block: "center", behavior: "auto" });
      requestAnimationFrame(() => { place(); $("[data-t=next]", card)?.focus({ preventScroll: true }); });
    };
    const end = () => { removeEventListener("resize", place); removeEventListener("scroll", place, true); removeEventListener("keydown", key, true); block.remove(); hl.remove(); card.remove(); prevFocus?.focus?.(); resolve(); };
    const key = (e) => {
      if (e.key === "Escape") { e.preventDefault(); end(); }
      else if (e.key === "Tab") { const f = [...card.querySelectorAll("button")]; if (!f.length) return; const first = f[0], lastB = f.at(-1); if (e.shiftKey && document.activeElement === first) { e.preventDefault(); lastB.focus(); } else if (!e.shiftKey && document.activeElement === lastB) { e.preventDefault(); first.focus(); } else if (!card.contains(document.activeElement)) { e.preventDefault(); first.focus(); } }
    };
    card.onclick = async (e) => {
      const t = e.target.closest("[data-t]")?.dataset.t; if (!t) return;
      if (t === "skip") end();
      else if (t === "back") { i--; render(); }
      else if (t === "next") { if (i === list.length - 1) end(); else { i++; render(); } }
      else if (t === "try") {          // Dialog zeigen, danach geht es an gleicher Stelle weiter
        block.style.display = hl.style.display = card.style.display = "none";
        const dlg = $("#dlg"); ctx.openAdd();
        dlg.addEventListener("close", () => { block.style.display = card.style.display = ""; i++; render(); }, { once: true });
      }
    };
    addEventListener("resize", place); addEventListener("scroll", place, true); addEventListener("keydown", key, true);
    render();
  });
}
