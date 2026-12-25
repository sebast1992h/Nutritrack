// Ablauf: Scannen oder Code tippen, Produkt laden (eigene Daten, Cache, Open Food Facts), Menge wählen, als Mahlzeit speichern.
import { startScanner, validBarcode, ScanError } from "/scanner.js";

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const $ = (s, r = document) => r.querySelector(s);

export function openBarcode({ api, dlg, day, time, onSaved, onBack, product }) {
  let stop = null, gen = 0; // gen: ein verspätet startender Scanner wird sofort wieder gestoppt, wenn der Schritt schon verlassen wurde
  const halt = () => { gen++; if (stop) { stop(); stop = null; } };
  dlg.addEventListener("close", halt, { once: true });
  const cancel = (btn) => { btn.onclick = () => { halt(); dlg.close(); }; };

  function scanStep(msg = "") {
    halt();
    dlg.innerHTML = `<form id="bc" novalidate><h3>Strichcode scannen</h3>
      <div class="scanbox"><video id="vid" playsinline muted aria-label="Kamerabild"></video><div class="scanline" aria-hidden="true"></div></div>
      <div class="err" role="alert" id="scanerr">${esc(msg)}</div>
      <label for="ean">Code von Hand eingeben</label>
      <div class="row2"><input id="ean" inputmode="numeric" autocomplete="off" maxlength="14" placeholder="z. B. 4006381333931"><button class="btn" id="go" style="margin-top:0">Suchen</button></div>
      <div class="btns"><button type="button" class="btn alt" id="back">Zurück</button><button type="button" class="btn alt" id="cx">Abbrechen</button></div></form>`;
    $("#back", dlg).onclick = () => { halt(); onBack(); }; cancel($("#cx", dlg));
    $("#bc", dlg).onsubmit = (e) => { e.preventDefault(); const c = $("#ean", dlg).value.replace(/\s/g, ""); if (!validBarcode(c)) { $("#scanerr", dlg).textContent = "Das ist kein gültiger Strichcode (Länge oder Prüfziffer stimmt nicht)."; return; } halt(); loadStep(c); };
    const mine = gen;
    startScanner($("#vid", dlg), (code) => { stop = null; loadStep(code); }).then((s) => { if (!dlg.open || mine !== gen) s(); else stop = s; })
      .catch((e) => { $(".scanbox", dlg)?.remove(); const el = $("#scanerr", dlg); if (el) el.textContent = e instanceof ScanError ? e.message : "Die Kamera konnte nicht gestartet werden."; });
  }

  async function loadStep(code) {
    dlg.innerHTML = `<div class="loading"><p>Suche Produkt …</p></div>`;
    let r;
    try { r = await api("/barcode/" + code); }
    catch (e) { return manualStep(code, null, e.message); }
    if (!r.product) return manualStep(code, null, "Dieses Produkt ist nicht in der Datenbank. Lege es einmalig selbst an, dann ist es beim nächsten Mal sofort da.");
    if (!r.product.complete) return manualStep(code, r.product, "Die Daten sind unvollständig. Bitte ergänzen.");
    amountStep(r.product);
  }

  function manualStep(code, p, msg) {
    const v = (k) => (p?.per100?.[k] ?? "");
    dlg.innerHTML = `<form id="mf"><h3>Produkt anlegen</h3><p class="muted small">EAN ${esc(code)}</p>${msg ? `<div class="hint">${esc(msg)}</div>` : ""}
      <label for="m_name">Bezeichnung</label><input id="m_name" required maxlength="200" value="${esc(p?.name ?? "")}">
      <div class="fgrid"><div><label for="m_unit">Bezugsmenge</label><select id="m_unit"><option value="g">je 100 g</option><option value="ml" ${p?.unit === "ml" ? "selected" : ""}>je 100 ml</option></select></div>
      <div><label for="m_srv">Portion (g/ml, optional)</label><input id="m_srv" type="number" step="any" min="1" inputmode="decimal" value="${p?.serving ?? ""}"></div>
      ${[["kcal", "Kalorien (kcal)", 1], ["protein", "Protein (g)", 1], ["carbs", "Kohlenhydrate (g)", 1], ["fat", "Fett (g)", 1], ["fiber", "Ballaststoffe (g)", 0], ["sugar", "Zucker (g)", 0], ["sat_fat", "Ges. Fett (g)", 0], ["salt", "Salz (g)", 0]].map(([k, l, req]) => `<div><label for="m_${k}">${l}</label><input id="m_${k}" type="number" step="any" min="0" inputmode="decimal" ${req ? "required" : ""} value="${v(k)}"></div>`).join("")}</div>
      <div class="err" role="alert"></div><div class="btns"><button type="button" class="btn alt" id="cx">Abbrechen</button><button class="btn">Speichern und weiter</button></div></form>`;
    cancel($("#cx", dlg));
    $("#mf", dlg).onsubmit = async (e) => {
      e.preventDefault();
      const nv = (k) => { const x = $("#m_" + k, dlg).value; return x === "" ? null : Number(x); };
      const body = { barcode: code, name: $("#m_name", dlg).value.trim(), brand: p?.brand ?? null, unit: $("#m_unit", dlg).value, serving: nv("srv"), per100: { kcal: nv("kcal"), protein: nv("protein"), carbs: nv("carbs"), fat: nv("fat"), fiber: nv("fiber"), sugar: nv("sugar"), sat_fat: nv("sat_fat"), salt: nv("salt") } };
      try { const r = await api("/products", "POST", body); amountStep(r.product); } catch (er) { $(".err", dlg).textContent = er.message; }
    };
  }

  function amountStep(p) {
    const def = p.serving ?? 100, u = p.unit;
    dlg.innerHTML = `<form id="af"><h3>${esc(p.name)}</h3><p class="muted small">${p.brand ? esc(p.brand) + " · " : ""}EAN ${esc(p.barcode)}</p>
      ${p.warnings.length ? `<div class="hint">${p.warnings.map((w) => `<div>${esc(w)}</div>`).join("")}</div>` : ""}
      <p class="small">Je 100 ${u}: ${fmt(p.per100.kcal)} kcal · P ${fmt(p.per100.protein, 1)} g · K ${fmt(p.per100.carbs, 1)} g · F ${fmt(p.per100.fat, 1)} g</p>
      <label for="amt">Menge (${u})</label><input id="amt" type="number" step="any" min="1" max="5000" inputmode="decimal" required value="${def}">
      <div class="chips">${p.serving ? `<button type="button" class="chip" data-a="${p.serving}">1 Portion (${fmt(p.serving)} ${u})</button>` : ""}<button type="button" class="chip" data-a="100">100 ${u}</button></div>
      <div class="card" style="margin-top:10px" id="prev" aria-live="polite"></div>
      <label style="display:flex;gap:8px;align-items:center;margin-top:12px"><input type="checkbox" id="fav" style="width:auto"> Als Favorit speichern</label>
      <div class="row2"><div><label for="f_day">Datum</label><input id="f_day" type="date" value="${esc(day)}"></div><div><label for="f_time">Uhrzeit</label><input id="f_time" type="time" value="${esc(time)}"></div></div>
      ${p.origin === "off" ? '<p class="muted small">Daten: Open Food Facts (ODbL). Angaben ohne Gewähr, bitte mit der Packung vergleichen.</p>' : ""}
      <div class="err" role="alert"></div><div class="btns"><button type="button" class="btn alt" id="edit">Werte ändern</button><button type="button" class="btn alt" id="cx">Abbrechen</button><button class="btn">Speichern</button></div></form>`;
    cancel($("#cx", dlg));
    const calc = () => { const a = Number($("#amt", dlg).value) || 0, k = a / 100, f = p.per100;
      $("#prev", dlg).innerHTML = `<b>${fmt(f.kcal * k)} kcal</b><div class="small muted">Protein ${fmt(f.protein * k, 1)} g · Kohlenhydrate ${fmt(f.carbs * k, 1)} g · Fett ${fmt(f.fat * k, 1)} g${f.salt != null ? ` · Salz ${fmt(f.salt * k, 2)} g` : ""}</div>`; };
    calc(); $("#amt", dlg).oninput = calc;
    dlg.querySelector(".chips").onclick = (e) => { const b = e.target.closest("[data-a]"); if (b) { $("#amt", dlg).value = b.dataset.a; calc(); } };
    $("#edit", dlg).onclick = () => manualStep(p.barcode, p, "");
    $("#af", dlg).onsubmit = async (e) => {
      e.preventDefault();
      const a = Number($("#amt", dlg).value), k = a / 100, f = p.per100, m = (x) => (x == null ? undefined : Math.round(x * k * 10) / 10), m2 = (x) => (x == null ? undefined : Math.round(x * k * 100) / 100);
      const meal = { name: `${p.name}${p.brand ? " (" + p.brand + ")" : ""}`.slice(0, 200), kcal: Math.round(f.kcal * k), protein: m(f.protein), carbs: m(f.carbs), fat: m(f.fat), fiber: m(f.fiber), sugar: m(f.sugar), sat_fat: m(f.sat_fat), salt: m2(f.salt), source: "barcode", note: `EAN ${p.barcode}, ${a} ${u}`, day: $("#f_day", dlg).value, time: $("#f_time", dlg).value };
      try {
        await api("/entries/meal", "POST", meal);
        if ($("#fav", dlg).checked) await api("/favorites", "POST", { name: meal.name, kcal: meal.kcal, protein: meal.protein ?? 0, carbs: meal.carbs ?? 0, fat: meal.fat ?? 0, fiber: meal.fiber, sugar: meal.sugar, sat_fat: meal.sat_fat, salt: meal.salt }).catch(() => {});
        halt(); dlg.close(); onSaved(meal.day);
      } catch (er) { $(".err", dlg).textContent = er.message; }
    };
  }

  if (product) (product.complete ? amountStep(product) : manualStep(product.barcode, product, "Die Daten sind unvollständig. Bitte ergänzen."));
  else scanStep();
}
