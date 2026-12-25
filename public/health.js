// Karte "Apple Health" im Tab Verbinden: Import-Token, Schalter, Status und Anleitung für den Kurzbefehl.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dt = (v) => new Date(v).toLocaleString("de-DE", { day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit" });

const EXAMPLE = `{
  "weights": [ { "at": "2026-12-25T07:30:00+01:00", "kg": 84.2 } ],
  "workouts": [ { "start": "2026-12-25T18:00:00+01:00", "name": "Laufen", "minutes": 42, "kcal": 410 } ],
  "water": [ { "at": "2026-12-25T10:00:00+01:00", "ml": 250 } ]
}`;

export async function renderHealth(box, api, fresh) {
  const s = await api("/health");
  const exp = (t) => { if (!t.expires_at) return "läuft nicht ab"; const at = Number(t.expires_at), d = Math.ceil((at - Date.now()) / 864e5); return d < 0 ? "abgelaufen" : d <= 14 ? `läuft in ${d} Tagen ab, bald erneuern` : "gültig bis " + new Date(at).toLocaleDateString("de-DE"); };
  box.innerHTML = `<h2>Apple Health</h2><div class="card">
    <p style="margin-top:0">Ein Kurzbefehl auf dem iPhone schickt Gewicht, einzelne Trainings und Wasser an Nutritrack. Die App selbst kann Health nicht lesen.</p>
    <p class="small muted">${s.last_import ? `Letzter Import: ${dt(s.last_import)}. Insgesamt ${s.imported_total} importierte Einträge.` : "Noch kein Import."} Importierte Trainings tragen das Etikett „Health“ und lassen sich unter „Audit“ zurücknehmen.</p>
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="hw" style="width:auto" ${s.workouts ? "checked" : ""}> Trainings importieren</label>
    <label style="display:flex;gap:8px;align-items:center"><input type="checkbox" id="hh" style="width:auto" ${s.water ? "checked" : ""}> Wasser importieren</label>
    <p class="muted small">Gewicht wird übernommen, außer am selben Tag steht schon ein Wert, der höchstens 0,2 kg abweicht. Die tägliche „Aktive Energie“ wird absichtlich nicht importiert, sie würde den Alltagsfaktor doppelt zählen.</p>
    ${fresh ? `<div class="hint"><b>Neuer Import-Token</b><div class="token" id="it">${esc(fresh)}</div><button class="btn alt" id="icp" style="margin-top:6px">Kopieren</button><div class="small">Jetzt kopieren und im Kurzbefehl eintragen. Er wird nur einmal angezeigt.</div></div>` : ""}
    ${s.tokens.length ? `<ul class="entries">${s.tokens.map((t) => `<li style="grid-template-columns:1fr 36px"><div><b>${esc(t.name)}</b><div class="small">${exp(t)}</div><div class="muted small">${t.last_used ? "zuletzt genutzt " + dt(Date.parse(t.last_used)) : "noch nicht genutzt"}</div></div><button class="x" data-hrm="${t.id}" aria-label="Token widerrufen">×</button></li>`).join("")}</ul>` : ""}
    <button class="btn alt" id="hnew" style="margin-top:8px">Import-Token erstellen</button>
    <details style="margin-top:12px"><summary>Anleitung für den Kurzbefehl</summary>
      <ol class="steps small">
        <li>Importtoken oben erstellen und kopieren. Dieser Token gilt nur für den Import, nicht für Claude.</li>
        <li>iPhone: App „Kurzbefehle“, Tab „Automation“, „Neue Automation“, „Tageszeit“ (zum Beispiel jeden Morgen) und „Sofort ausführen“ wählen.</li>
        <li>Aktionen hinzufügen: „Health-Stichproben suchen“ für Körpergewicht (letzte 2 Tage) und „Trainings suchen“ (letzte 2 Tage). Aus den Ergebnissen ein Wörterbuch im unten gezeigten Format bauen.</li>
        <li>Zum Schluss „Inhalt von URL abrufen“: URL <b>${esc(location.origin)}/api/ingest/health</b>, Methode POST, Kopfzeile <code>Authorization: Bearer &lt;Token&gt;</code>, Anfragetext „JSON“.</li>
        <li>Wiederholte Importe sind ungefährlich: schon vorhandene Einträge werden übersprungen, gelöschte kommen nicht wieder.</li>
      </ol>
      <p class="small muted" style="margin-bottom:4px">Format (Zeitpunkte mit Zeitzone, höchstens 200 Einträge je Aufruf):</p>
      <pre class="small" style="overflow:auto;background:var(--bg);padding:10px;border-radius:8px;margin:0">${esc(EXAMPLE)}</pre>
    </details></div>`;
  const save = async (k, el) => { try { await api("/health/settings", "PUT", { [k]: el.checked }); } catch (e) { el.checked = !el.checked; alert(e.message); } };
  box.querySelector("#hw").onchange = (e) => save("workouts", e.target);
  box.querySelector("#hh").onchange = (e) => save("water", e.target);
  box.querySelector("#icp")?.addEventListener("click", () => navigator.clipboard.writeText(fresh).then(() => (box.querySelector("#icp").textContent = "Kopiert")));
  box.querySelector("#hnew").onclick = async () => { const r = await api("/tokens", "POST", { name: "Apple Health", days: 365, scope: "ingest" }); renderHealth(box, api, r.token); };
  box.onclick = async (e) => { const b = e.target.closest("[data-hrm]"); if (b && confirm("Import-Token widerrufen? Der Kurzbefehl verliert den Zugriff.")) { await api("/tokens/" + b.dataset.hrm, "DELETE"); renderHealth(box, api); } };
}
