// Wochenrückblick (Verlauf, dritte Ansicht): was lief gut, wo hakte es, ein Tipp. Regeln liegen serverseitig, keine KI.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const dm = (d) => `${+d.slice(8)}.${+d.slice(5, 7)}.`;
const shift = (d, n) => { const t = new Date(d + "T00:00:00Z"); t.setUTCDate(t.getUTCDate() + n); return t.toISOString().slice(0, 10); };
let week = null;

export async function renderReview(box, api, today) {
  const r = await api("/weekreview" + (week ? `?week=${week}` : ""));
  week = r.from;
  const list = (items, cls, icon) => (items.length ? `<ul class="rv ${cls}">${items.map((x) => `<li><span aria-hidden="true">${icon}</span><span>${esc(x)}</span></li>`).join("")}</ul>` : "");
  const body = r.status === "ok"
    ? `${r.good.length ? `<h3>Das lief gut</h3>${list(r.good, "ok", "✓")}` : ""}${r.weak.length ? `<h3>Hier hakte es</h3>${list(r.weak, "weak", "!")}` : ""}
       ${r.tip ? `<div class="hint"><b>Tipp:</b> ${esc(r.tip)}</div>` : ""}
       ${r.over_day ? `<p class="muted small">Höchster Überschuss: ${dm(r.over_day.day)} mit ${r.over_day.over_kcal.toLocaleString("de-DE")} kcal über Budget.</p>` : ""}
       ${r.best_day ? `<p class="muted small">Größtes Defizit: ${dm(r.best_day.day)} mit ${r.best_day.deficit.toLocaleString("de-DE")} kcal.</p>` : ""}
       ${!r.good.length && !r.weak.length ? '<p class="muted">Diese Woche ist unauffällig, oder es fehlen noch Angaben (Profil, Gewicht).</p>' : ""}
       ${r.complete ? "" : '<p class="muted small">Die Woche läuft noch. Der Rückblick passt sich mit jedem Tag an.</p>'}`
    : `<p class="muted">${esc(r.message)}</p>`;
  box.innerHTML = `<div class="wkhead" style="align-items:center;margin-bottom:12px"><div><b>${dm(r.from)} – ${dm(r.to)}${r.to.slice(0, 4)}</b></div><div class="nv"><button data-rw="-7" aria-label="Vorherige Woche">‹</button><button data-rw="7" aria-label="Nächste Woche" ${shift(r.from, 7) > today ? "disabled" : ""}>›</button></div></div>
    <div class="card" id="rvc">${body}</div>
    <p class="muted small">Regeln statt KI: Zahlen aus deinen Einträgen, feste Schwellen. Der Rückblick ist nur so gut wie die Erfassung, und kein Ersatz für ärztlichen oder ernährungsberatenden Rat.</p>`;
  box.onclick = async (e) => { const b = e.target.closest("[data-rw]"); if (!b) return; week = shift(r.from, Number(b.dataset.rw)); await renderReview(box, api, today).catch((er) => { box.innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; }); };
}
