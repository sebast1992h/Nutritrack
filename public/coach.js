// Karten für Wochenziel (Heute) und Alltagsfaktor-Vorschlag (Ziel).
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const fmt = (n, d = 0) => (n == null ? "–" : Number(n).toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const LIGHT = { green: ["Im Plan", "var(--good)"], yellow: ["Etwas hinten", "var(--warn)"], red: ["Deutlich hinten", "var(--bad)"] };

export function weekGoalCard(w) {
  if (!w || w.status === "no_deficit_needed") return "";
  if (w.status === "no_goal") return `<h2>Wochenziel</h2><div class="card"><p class="muted" style="margin:0">${esc(w.message)}</p><button class="btn alt" data-goto="goal" style="margin-top:12px">Ziel festlegen</button></div>`;
  const [label, col] = LIGHT[w.light] ?? [null, "var(--muted)"];
  const pct = w.target_week ? Math.max(0, Math.min(100, Math.round(((w.actual ?? 0) / w.target_week) * 100))) : 0;
  return `<h2>Wochenziel</h2><div class="card" role="group" aria-label="Wochenziel Defizit">
    <div style="display:flex;align-items:center;gap:10px;margin-bottom:8px">${label ? `<span aria-hidden="true" style="width:14px;height:14px;border-radius:50%;background:${col};flex:none"></span><b style="color:${col}">${label}</b>` : ""}
      <span class="muted small" style="margin-left:auto">${fmt(w.actual ?? 0)} von ${fmt(w.target_week)} kcal</span></div>
    ${w.status === "ok" ? `<div class="track" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${pct}" aria-label="Wochendefizit erreicht" style="height:8px;border-radius:4px;background:var(--line);overflow:hidden"><i style="display:block;height:100%;width:${pct}%;background:${col}"></i></div>` : ""}
    <p style="margin:10px 0 0">${esc(w.message)}</p>
    ${w.status === "ok" ? `<p class="muted small" style="margin:6px 0 0">Soll ${fmt(w.target_per_day)} kcal je Tag, bisher ${fmt(w.logged_days)} Tage erfasst.</p>` : ""}</div>`;
}

export function calibrationCard(c) {
  if (!c) return "";
  const rows = c.status === "suggest" || c.status === "ok" || c.status === "implausible"
    ? `<table class="rep"><tbody><tr><th scope="row">Aktueller Faktor</th><td>${fmt(c.current_factor, 2)}</td></tr><tr><th scope="row">Passt zum Verlauf</th><td>${fmt(c.observed_factor, 2)}</td></tr>${c.observed_tdee != null ? `<tr><th scope="row">Verbrauch laut Verlauf</th><td>${fmt(c.observed_tdee)} kcal/Tag</td></tr><tr><th scope="row">Verbrauch bisher geschätzt</th><td>${fmt(c.current_tdee)} kcal/Tag</td></tr>` : ""}
       <tr><th scope="row">Erwartet pro Woche</th><td>${c.expected_kg_per_week == null ? "–" : fmt(c.expected_kg_per_week, 2) + " kg"}</td></tr><tr><th scope="row">Tatsächlich pro Woche</th><td>${fmt(c.actual_kg_per_week, 2)} kg</td></tr></tbody></table>` : "";
  const btn = c.status === "suggest" ? `<button class="btn" data-cal="${c.suggested_factor}" style="margin-top:12px">Faktor ${fmt(c.suggested_factor, 2)} übernehmen${c.budget_change != null ? ` (Budget ${c.budget_change >= 0 ? "+" : "−"}${fmt(Math.abs(c.budget_change))} kcal)` : ""}</button>` : "";
  const warn = c.status === "implausible" ? "hint" : "";
  return `<h2>Alltagsfaktor prüfen</h2><div class="card"><p class="${warn}" style="margin-top:0">${esc(c.message)}</p>${rows}${btn}
    <p class="muted small" style="margin-bottom:0">Vergleich der letzten ${c.window_days} Tage: erfasste Kalorien gegen den Gewichtstrend. Es ändert sich nichts, solange du nicht selbst übernimmst.</p></div>`;
}
