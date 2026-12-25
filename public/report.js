// Auswertung im Tab "Verlauf": Woche, Monat oder 90 Tage, mit Vorperiode, Top-Lebensmitteln, CSV- und PDF-Export.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const sgn = (n, d = 0) => (n == null ? "–" : (n > 0 ? "+" : n < 0 ? "−" : "±") + fmt(Math.abs(n), d));
const dmy = (d) => `${+d.slice(8)}.${+d.slice(5, 7)}.${d.slice(2, 4)}`;
const add = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
const todayIn = (tz) => { try { return new Intl.DateTimeFormat("sv-SE", { timeZone: tz || undefined }).format(new Date()); } catch { return new Intl.DateTimeFormat("sv-SE").format(new Date()); } };

let topFoods = [];
let kind = localStorage.getItem("repKind") || "week", offset = 0;
if (!["week", "month", "90"].includes(kind)) kind = "week";

// Zeitraum nach Art und Versatz; Woche = Montag bis Sonntag, Monat = Kalendermonat, 90 = rollierend bis heute
export function periodFor(k, off, today) {
  if (k === "week") {
    const dow = (new Date(today + "T00:00:00Z").getUTCDay() + 6) % 7, from = add(today, -dow + off * 7);
    return { from, to: add(from, 6), label: `${dmy(from)} – ${dmy(add(from, 6))}` };
  }
  if (k === "month") {
    const [y, m] = today.split("-").map(Number), t = new Date(Date.UTC(y, m - 1 + off, 1));
    const from = t.toISOString().slice(0, 10), to = new Date(Date.UTC(t.getUTCFullYear(), t.getUTCMonth() + 1, 0)).toISOString().slice(0, 10);
    return { from, to, label: t.toLocaleDateString("de-DE", { month: "long", year: "numeric", timeZone: "UTC" }) };
  }
  const to = add(today, off * 90), from = add(to, -89);
  return { from, to, label: `${dmy(from)} – ${dmy(to)}` };
}

const row = (label, a, b, d, good) => `<tr><th scope="row">${label}</th><td>${a}</td><td class="muted">${b}</td><td class="${good ?? ""}">${d ?? ""}</td></tr>`;
const bar = (pct) => `<span class="rep-bar" aria-hidden="true"><i style="width:${Math.max(2, Math.min(100, pct))}%"></i></span>`;

export async function renderReport(view, { api, user }) {
  const today = todayIn(user?.tz), p = periodFor(kind, offset, today);
  const qs = `from=${p.from}&to=${p.to}`;
  view.querySelector("#rep").innerHTML = `<p class="muted">Lade Auswertung …</p>`;
  const r = await api(`/report?${qs}`), c = r.current, pv = r.prev, d = r.diff;
  topFoods = r.top_foods;
  const mx = r.top_foods[0]?.kcal || 1, hx = Math.max(1, ...r.by_hour.map((h) => h.pct));
  view.querySelector("#rep").innerHTML = `
    <div class="card">
      <table class="rep"><thead><tr><th></th><th>Zeitraum</th><th>Vorher</th><th>Diff.</th></tr></thead><tbody>
        ${row("Erfasste Tage", `${c.days_logged} von ${c.days_done}`, `${pv.days_logged} von ${pv.days_done}`, d.logging_rate_pct == null ? "" : sgn(d.logging_rate_pct) + "%")}
        ${row("Kalorien Ø", `${fmt(c.avg_kcal)} kcal`, fmt(pv.avg_kcal), sgn(d.avg_kcal))}
        ${row("Protein Ø", `${fmt(c.avg_protein, 1)} g`, fmt(pv.avg_protein, 1), sgn(d.avg_protein, 1))}
        ${row("Kohlenh. Ø", `${fmt(c.avg_carbs, 1)} g`, fmt(pv.avg_carbs, 1))}
        ${row("Fett Ø", `${fmt(c.avg_fat, 1)} g`, fmt(pv.avg_fat, 1))}
        ${row("Ballaststoffe Ø", `${fmt(c.avg_fiber, 1)} g`, fmt(pv.avg_fiber, 1))}
        ${row("P/K/F in %", `${fmt(c.macro_pct.protein)}/${fmt(c.macro_pct.carbs)}/${fmt(c.macro_pct.fat)}`, `${fmt(pv.macro_pct.protein)}/${fmt(pv.macro_pct.carbs)}/${fmt(pv.macro_pct.fat)}`)}
        ${row("Protein je kg", `${fmt(c.protein_per_kg, 2)} g`, fmt(pv.protein_per_kg, 2))}
        ${row("Defizit Ø", `${fmt(c.avg_deficit)} kcal`, fmt(pv.avg_deficit), sgn(d.avg_deficit))}
        ${row("Soll-Defizit Ø", c.avg_target_deficit == null ? "–" : `${fmt(c.avg_target_deficit)} kcal`, fmt(pv.avg_target_deficit), c.avg_target_deficit != null && c.avg_deficit != null ? `${sgn(c.avg_deficit - c.avg_target_deficit)} Ist` : "")}
        ${row("Im Budget", `${c.days_in_budget} von ${c.days_with_budget}`, `${pv.days_in_budget} von ${pv.days_with_budget}`)}
        ${row("Wasserziel", `${c.days_water_goal} von ${c.days_logged}`, `${pv.days_water_goal} von ${pv.days_logged}`)}
        ${row("Ballaststoffziel", `${c.days_fiber_goal} von ${c.days_logged}`, `${pv.days_fiber_goal} von ${pv.days_logged}`)}
        ${row("Training", `${c.training.count}× ${fmt(c.training.kcal)} kcal`, `${pv.training.count}× ${fmt(pv.training.kcal)}`, sgn(d.training_count) + "×")}
      </tbody></table></div>
    <h2>Gewicht</h2><div class="card"><table class="rep"><tbody>
      ${row("Trend (kg)", `${fmt(c.weight.start_trend, 1)}→${fmt(c.weight.end_trend, 1)}`, `${fmt(pv.weight.start_trend, 1)}→${fmt(pv.weight.end_trend, 1)}`)}
      ${row("Veränderung", `${sgn(c.weight.change, 2)} kg`, sgn(pv.weight.change, 2), d.weight_change == null ? "" : sgn(d.weight_change, 2))}
      ${row("Pro Woche", `${sgn(c.weight.per_week, 2)} kg`, sgn(pv.weight.per_week, 2))}
      ${r.goal_kg_per_week != null ? row("Nötig/Woche", `${fmt(r.goal_kg_per_week, 2)} kg`, "") : ""}
      ${row("Messungen", String(c.weight.measurements), String(pv.weight.measurements))}
    </tbody></table></div>
    <h2>Top-Lebensmittel</h2><div class="card">${r.top_foods.length ? `<ul class="rep-list">${r.top_foods.map((t, i) => `<li><span>${esc(t.name)}<small class="muted"> ${t.count}×</small></span><b>${fmt(t.kcal)} kcal</b>${bar((t.kcal / mx) * 100)}<span class="rep-act"><span class="muted small">Ø Portion ${fmt(t.portion.kcal)} kcal</span><button class="chip" data-tf="fav" data-i="${i}" aria-label="${esc(t.name)} als Favorit speichern">★ Favorit</button><button class="chip" data-tf="add" data-i="${i}" aria-label="${esc(t.name)} jetzt eintragen">+ Heute</button></span></li>`).join("")}</ul>` : '<p class="muted" style="margin:0">Keine Mahlzeiten im Zeitraum.</p>'}</div>
    <h2>Kalorien nach Tageszeit</h2><div class="card">${r.by_hour.length ? `<ul class="rep-list">${r.by_hour.map((h) => `<li><span>${String(h.hour).padStart(2, "0")} Uhr</span><b>${h.pct} %</b>${bar((h.pct / hx) * 100)}</li>`).join("")}</ul>` : '<p class="muted" style="margin:0">Keine Mahlzeiten im Zeitraum.</p>'}</div>
    ${r.notes.length ? `<div class="hint" style="margin-top:14px">${r.notes.map((n) => `<div>${esc(n)}</div>`).join("")}</div>` : ""}
    <h2>Export</h2><div class="rep-dl">
      <a class="btn alt" href="/api/report.pdf?${qs}" download>PDF-Bericht</a>
      <a class="btn alt" href="/api/export.csv?${qs}&kind=days" download>CSV Tage</a>
      <a class="btn alt" href="/api/export.csv?${qs}&kind=meals" download>CSV Mahlzeiten</a></div>
    <p class="muted small">Ø = Durchschnitt der abgeschlossenen Tage mit erfassten Mahlzeiten. Vorperiode: ${dmy(r.previous.from)} – ${dmy(r.previous.to)}. CSV für Excel (Semikolon, Dezimalkomma).</p>`;
}

export function reportShell(view, ctx) {
  const p = periodFor(kind, offset, todayIn(ctx.user?.tz));
  view.querySelector("#repbar").innerHTML = `
    <div class="ranges">${[["week", "Woche"], ["month", "Monat"], ["90", "90 Tage"]].map(([k, l]) => `<button class="chip" data-rk="${k}" aria-pressed="${k === kind}" style="justify-content:center">${l}</button>`).join("")}</div>
    <div class="rep-nav"><button class="chip" data-rof="-1" aria-label="Voriger Zeitraum">‹</button><b aria-live="polite">${esc(p.label)}</b><button class="chip" data-rof="1" aria-label="Nächster Zeitraum" ${offset >= 0 ? "disabled" : ""}>›</button></div>`;
  view.onclick = async (e) => {
    const b = e.target.closest("button"); if (!b || b.disabled) return;
    if (b.dataset.tf) {
      const t = topFoods[Number(b.dataset.i)]; if (!t) return;
      const q = t.portion, v = { kcal: q.kcal, protein: q.protein ?? 0, carbs: q.carbs ?? 0, fat: q.fat ?? 0, ...(q.fiber != null ? { fiber: q.fiber } : {}), ...(q.sugar != null ? { sugar: q.sugar } : {}) };
      b.disabled = true;
      try {
        if (b.dataset.tf === "fav") await ctx.api("/favorites", "POST", { name: t.name, ...v });
        else await ctx.api("/entries/meal", "POST", { name: t.name, ...v, source: "llm_estimate", note: "aus Auswertung (Ø Portion)" });
        b.textContent = b.dataset.tf === "fav" ? "✓ Gespeichert" : "✓ Eingetragen";
      } catch (er) { b.disabled = false; alert(er.message); }
      return;
    }
    if (b.dataset.rk) { kind = b.dataset.rk; offset = 0; try { localStorage.setItem("repKind", kind); } catch {} }
    else if (b.dataset.rof) offset = Math.min(0, offset + Number(b.dataset.rof));
    else return;
    reportShell(view, ctx); try { await renderReport(view, ctx); } catch (er) { view.querySelector("#rep").innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; }
  };
}
