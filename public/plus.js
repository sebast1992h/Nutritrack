// Verlauf → Fortschritt (Meilensteine, Körpermaße) und „Meine Lebensmittel“ (Favoriten, Rezepte).
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const dmy = (d) => d.slice(8) + "." + d.slice(5, 7) + "." + d.slice(2, 4);
const $ = (s, r = document) => r.querySelector(s);
const MS_ICON = { weight: "⚖️", measure: "📏", week_goal: "🎯", protein: "💪" };

export async function renderPlus(box, api, ctx, part = "progress") {
  const again = () => renderPlus(box, api, ctx, part);
  const foods = part === "foods";
  const [ms, me, rc, fav] = await Promise.all([foods ? null : api("/milestones").catch(() => null), foods ? null : api("/measures").catch(() => null), foods ? api("/recipes").catch(() => null) : null, foods ? api("/favorites").catch(() => ({ favorites: [] })) : { favorites: [] }]);
  box.innerHTML = foods ? favoritesCard(fav.favorites) + recipesCard(rc) : milestonesCard(ms) + measuresCard(me);
  box.onclick = async (e) => {
    const b = e.target.closest("button"); if (!b) return;
    try {
      if (b.dataset.msAll) { box.querySelector("#ms-more").hidden = false; b.hidden = true; }
      else if (b.dataset.mdel) { const r = await api(`/entries/measure/${b.dataset.mdel}`, "DELETE"); ctx.toast("Messung gelöscht", { audit: r.audit_id }); again(); }
      else if (b.dataset.fdel) { const r = await api("/favorites/" + b.dataset.fdel, "DELETE"); ctx.toast("Favorit gelöscht", { audit: r.audit_id }); again(); }
      else if (b.dataset.rnew != null) openRecipe(api, fav.favorites, null, again);
      else if (b.dataset.redit) openRecipe(api, fav.favorites, rc.recipes.find((r) => r.id === Number(b.dataset.redit)), again);
      else if (b.dataset.rlog) openLog(api, rc.recipes.find((r) => r.id === Number(b.dataset.rlog)), ctx);
      else if (b.dataset.rfav) { await api(`/recipes/${b.dataset.rfav}/favorite`, "POST", {}); b.textContent = "★ Gespeichert"; b.disabled = true; }
      else if (b.dataset.rdel && confirm("Rezept löschen? Das lässt sich nicht rückgängig machen. Bereits eingetragene Mahlzeiten bleiben bestehen.")) { await api(`/recipes/${b.dataset.rdel}`, "DELETE"); again(); }
    } catch (er) { alert(er.message); }
  };
  box.onsubmit = async (e) => {
    if (e.target.id !== "mf") return; e.preventDefault();
    const f = e.target, cm = Number(f.cm.value.replace(",", "."));
    try { await api("/entries/measure", "POST", { site: f.site.value, cm, day: f.day.value || undefined }); again(); }
    catch (er) { $(".err", f).textContent = er.message; }
  };
}

function milestonesCard(ms) {
  if (!ms) return "";
  const list = ms.milestones;
  const li = (m) => `<li style="grid-template-columns:28px 1fr auto"><span aria-hidden="true">${MS_ICON[m.kind] ?? "🏁"}</span><div>${esc(m.title)}${ms.recent.includes(m.id) ? ' <span class="tag">Neu</span>' : ""}</div><span class="muted small">${dmy(m.date)}</span></li>`;
  return `<h2>Meilensteine</h2><div class="card">${list.length ? `<ul class="entries">${list.slice(0, 5).map(li).join("")}</ul>${list.length > 5 ? `<ul class="entries" id="ms-more" hidden>${list.slice(5).map(li).join("")}</ul><button class="btn alt" data-ms-all="1" style="margin-top:8px">Alle ${list.length} anzeigen</button>` : ""}`
    : '<p class="muted" style="margin:0">Noch keine. Meilensteine entstehen aus Trendgewicht, Körpermaßen, Wochenzielen und Proteinwochen. Es gibt bewusst keine Serien und keine Strafen.</p>'}</div>`;
}

function spark(h) {
  if (h.length < 2) return "";
  const v = h.map((x) => x.cm), lo = Math.min(...v), hi = Math.max(...v), n = v.length;
  const pts = v.map((y, i) => `${((i * 100) / (n - 1)).toFixed(1)},${(4 + 20 * (1 - (y - lo) / (hi - lo || 1))).toFixed(1)}`).join(" ");
  return `<svg viewBox="0 0 100 28" width="90" height="26" role="img" aria-label="Verlauf von ${fmt(v[0], 1)} auf ${fmt(v.at(-1), 1)} cm"><polyline points="${pts}" fill="none" stroke="var(--accent, #0b8a6f)" stroke-width="2" vector-effect="non-scaling-stroke"/></svg>`;
}
function measuresCard(me) {
  if (!me) return "";
  const today = new Date().toISOString().slice(0, 10);
  const rows = me.sites.filter((s) => s.last).map((s) => `<li style="grid-template-columns:1fr auto 44px"><div><b>${esc(s.label)}</b><div class="muted small">${fmt(s.last.cm, 1)} cm am ${dmy(s.last.day)}${s.change_since_first != null ? `, seit Beginn ${s.change_since_first > 0 ? "+" : s.change_since_first < 0 ? "−" : ""}${fmt(Math.abs(s.change_since_first), 1)} cm` : ""}</div></div>${spark(s.history)}<button class="x" data-mdel="${s.last.id}" aria-label="Letzte Messung ${esc(s.label)} löschen">×</button></li>`).join("");
  return `<h2>Körpermaße</h2><div class="card">${rows ? `<ul class="entries">${rows}</ul>` : '<p class="muted" style="margin:0 0 8px">Maße ergänzen das Gewicht: Sie zeigen Fortschritt, auch wenn die Waage stockt.</p>'}
    <form id="mf" style="margin-top:10px"><div class="row2"><div><label for="ms">Stelle</label><select id="ms" name="site">${me.sites.map((s) => `<option value="${s.site}">${esc(s.label)}</option>`).join("")}</select></div>
    <div><label for="mc">Umfang (cm)</label><input id="mc" name="cm" type="text" inputmode="decimal" required></div></div>
    <label for="md">Datum</label><input id="md" name="day" type="date" value="${today}">
    <div class="err" role="alert"></div><button class="btn">Messung speichern</button></form>
    <p class="muted small" style="margin-bottom:0">Immer gleich messen: morgens, entspannt, am Bauchnabel bzw. an der dicksten Stelle. Die Löschen-Taste entfernt die jeweils letzte Messung.</p></div>`;
}

function favoritesCard(list) {
  return `<h2>Favoriten</h2><div class="card">${list.length ? `<ul class="entries">${list.map((f) => `<li style="grid-template-columns:1fr 44px"><div><b>${esc(f.name)}</b><div class="muted small">${fmt(f.kcal)} kcal, Protein ${fmt(f.protein)} g, Kohlenhydrate ${fmt(f.carbs)} g, Fett ${fmt(f.fat)} g, ${f.uses}× genutzt</div></div><button class="x" data-fdel="${f.id}" aria-label="${esc(f.name)} löschen">×</button></li>`).join("")}</ul>` : '<p class="muted" style="margin:0">Noch keine Favoriten. Tippe in der Tagesansicht auf den Stern bei einer Mahlzeit oder sag dem Assistenten: „Speichere das als Favorit.“</p>'}</div>`;
}

function recipesCard(rc) {
  if (!rc) return "";
  const li = (r) => `<li style="grid-template-columns:1fr"><div><b>${esc(r.name)}</b> <span class="muted small">${fmt(r.portions, r.portions % 1 ? 1 : 0)} Portionen, ${fmt(r.per_portion.kcal)} kcal je Portion</span>
    <div class="btns sm" style="justify-content:flex-start;margin-top:8px"><button class="btn" data-rlog="${r.id}">Eintragen</button><button class="btn alt" data-redit="${r.id}">Bearbeiten</button><button class="btn alt" data-rfav="${r.id}">☆ Favorit</button><button class="btn alt" data-rdel="${r.id}">Löschen</button></div></div></li>`;
  return `<h2>Rezepte</h2><div class="card">${rc.recipes.length ? `<ul class="entries">${rc.recipes.map(li).join("")}</ul>` : '<p class="muted" style="margin:0 0 8px">Rezepte rechnen Zutaten mit Mengen auf Portionen um. So lassen sich gemischte Gerichte genau eintragen.</p>'}
    <button class="btn" data-rnew="1">Neues Rezept</button></div>`;
}

// ---- Rezept eintragen: Portionen abfragen ----
function openLog(api, r, ctx) {
  const dlg = $("#dlg");
  dlg.innerHTML = `<form id="lf"><h3>${esc(r.name)} eintragen</h3><p class="muted small">1 Portion: ${fmt(r.per_portion.kcal)} kcal, Protein ${fmt(r.per_portion.protein, 1)} g</p>
    <label for="lp">Portionen</label><input id="lp" type="text" inputmode="decimal" value="1">
    <div class="err" role="alert"></div><div class="btns"><button type="button" class="btn alt" id="cx">Abbrechen</button><button class="btn">Eintragen</button></div></form>`;
  $("#cx", dlg).onclick = () => dlg.close();
  $("#lf", dlg).onsubmit = async (e) => {
    e.preventDefault();
    try { const res = await api(`/recipes/${r.id}/log`, "POST", { portions: Number($("#lp").value.replace(",", ".")) }); dlg.close(); ctx?.toast?.(`„${r.name}“ eingetragen`, res.batch_id); ctx?.goToday?.(); }
    catch (er) { $(".err", dlg).textContent = er.message; }
  };
  dlg.showModal();
}

// ---- Rezept-Editor ----
const blank = () => ({ name: "", amount: 100, unit: "g", per: { kcal: 0, protein: 0, carbs: 0, fat: 0, fiber: null, sugar: null } });
export const factorOf = (i) => (i.unit === "portion" ? i.amount : i.amount / 100);
export function previewTotals(items, portions) {
  const sum = (k) => items.reduce((s, i) => s + (Number(i.per[k]) || 0) * factorOf(i), 0), p = portions > 0 ? portions : 1;
  return { kcal: sum("kcal") / p, protein: sum("protein") / p, carbs: sum("carbs") / p, fat: sum("fat") / p };
}
function openRecipe(api, favorites, recipe, done) {
  const dlg = $("#dlg"), st = recipe ? { name: recipe.name, portions: recipe.portions, items: structuredClone(recipe.items) } : { name: "", portions: 2, items: [blank()] };
  const num = (v) => (v === "" || v == null ? null : Number(String(v).replace(",", ".")));
  const draw = () => {
    const per = (i, k, l) => `<div><label>${l}</label><input data-i="${i}" data-k="${k}" type="text" inputmode="decimal" value="${st.items[i].per[k] ?? ""}"></div>`;
    dlg.innerHTML = `<form id="rf"><h3>${recipe ? "Rezept ändern" : "Neues Rezept"}</h3>
      <label for="rn">Name</label><input id="rn" value="${esc(st.name)}" maxlength="200" required>
      <label for="rp">Portionen (ganzes Rezept)</label><input id="rp" type="text" inputmode="decimal" value="${st.portions}">
      ${st.items.map((it, i) => `<fieldset class="ing"><legend>Zutat ${i + 1}</legend><input data-i="${i}" data-k="name" value="${esc(it.name)}" placeholder="Name" maxlength="100" aria-label="Name der Zutat ${i + 1}">
        <div class="row2"><div><label>Menge</label><input data-i="${i}" data-k="amount" type="text" inputmode="decimal" value="${it.amount}"></div>
        <div><label>Einheit</label><select data-i="${i}" data-k="unit">${[["g", "Gramm"], ["ml", "Milliliter"], ["portion", "Portionen"]].map(([v, l]) => `<option value="${v}"${v === it.unit ? " selected" : ""}>${l}</option>`).join("")}</select></div></div>
        <p class="muted small" style="margin:4px 0">Nährwerte ${it.unit === "portion" ? "je 1 Portion" : "je 100 " + it.unit} (leer lassen, wenn unbekannt):</p>
        <div class="fgrid">${per(i, "kcal", "kcal")}${per(i, "protein", "Protein g")}${per(i, "carbs", "Kohlenh. g")}${per(i, "fat", "Fett g")}${per(i, "fiber", "Ballast. g")}${per(i, "sugar", "Zucker g")}</div>
        ${st.items.length > 1 ? `<button type="button" class="btn alt" data-rm="${i}">Zutat entfernen</button>` : ""}</fieldset>`).join("")}
      <div class="btns" style="justify-content:flex-start"><button type="button" class="btn alt" id="addi">+ Zutat</button>${favorites.length ? `<select id="favi" aria-label="Zutat aus Favorit"><option value="">+ aus Favorit…</option>${favorites.map((f, i) => `<option value="${i}">${esc(f.name)}</option>`).join("")}</select>` : ""}</div>
      <p class="hint" id="rsum" aria-live="polite"></p>
      <div class="err" role="alert"></div><div class="btns"><button type="button" class="btn alt" id="cx">Abbrechen</button><button class="btn">Speichern</button></div></form>`;
    sum();
  };
  const sum = () => { const t = previewTotals(st.items, num(st.portions) || 1); $("#rsum", dlg).textContent = `Je Portion: ${fmt(t.kcal)} kcal, Protein ${fmt(t.protein, 1)} g, Kohlenhydrate ${fmt(t.carbs, 1)} g, Fett ${fmt(t.fat, 1)} g`; };
  dlg.oninput = (e) => {
    const t = e.target;
    if (t.id === "rn") st.name = t.value; else if (t.id === "rp") { st.portions = num(t.value); sum(); }
    else if (t.dataset.k) { const it = st.items[Number(t.dataset.i)], k = t.dataset.k; if (k === "name") it.name = t.value; else if (k === "unit") { it.unit = t.value; draw(); return; } else if (k === "amount") it.amount = num(t.value); else it.per[k] = num(t.value); sum(); }
  };
  dlg.onclick = (e) => {
    const b = e.target.closest("button"); if (!b) return;
    if (b.id === "cx") dlg.close();
    else if (b.id === "addi") { st.items.push(blank()); draw(); }
    else if (b.dataset.rm) { st.items.splice(Number(b.dataset.rm), 1); draw(); }
  };
  dlg.onchange = (e) => {
    if (e.target.id !== "favi" || e.target.value === "") return;
    const f = favorites[Number(e.target.value)];
    st.items = st.items.filter((i) => i.name || i.per.kcal); st.items.push({ name: f.name, amount: 1, unit: "portion", per: { kcal: f.kcal, protein: f.protein, carbs: f.carbs, fat: f.fat, fiber: f.fiber ?? null, sugar: f.sugar ?? null } }); draw();
  };
  dlg.onsubmit = async (e) => {
    e.preventDefault();
    const clean = st.items.map((i) => ({ name: i.name.trim(), amount: i.amount, unit: i.unit, per: Object.fromEntries(Object.entries(i.per).filter(([k, v]) => v != null || ["fiber", "sugar"].includes(k)).map(([k, v]) => [k, v ?? (["fiber", "sugar"].includes(k) ? null : 0)])) }));
    try { await api(recipe ? `/recipes/${recipe.id}` : "/recipes", recipe ? "PUT" : "POST", { name: st.name, portions: st.portions, items: clean }); dlg.close(); dlg.onsubmit = dlg.oninput = dlg.onclick = dlg.onchange = null; done(); }
    catch (er) { $(".err", dlg).textContent = er.message; }
  };
  dlg.addEventListener("close", () => { dlg.onsubmit = dlg.oninput = dlg.onclick = dlg.onchange = null; }, { once: true });
  draw(); dlg.showModal();
}
