// Karte "Erinnerung per Telegram" im Tab Verbinden.
const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

export async function renderTelegram(box, api, link) {
  const s = await api("/telegram");
  if (!s.available) { box.innerHTML = `<h2>Erinnerung per Telegram</h2><div class="card"><p class="muted" style="margin:0">Nicht eingerichtet. Der Betreiber muss einen Bot bei @BotFather anlegen und <code>TELEGRAM_BOT_TOKEN</code> setzen.</p></div>`; return; }
  box.innerHTML = `<h2>Erinnerung per Telegram</h2><div class="card">
    <p style="margin-top:0">Ein Telegram-Bot erinnert dich, wenn bis zur gewählten Uhrzeit noch keine Mahlzeit eingetragen ist. Die Nachricht enthält keine Gesundheitsdaten.</p>
    ${s.linked ? `<p><b>Verknüpft.</b> <span class="muted small">Mit /stop im Chat oder hier trennst du die Verbindung.</span></p>
      <label for="ra">Erinnern um</label><div class="row2"><input id="ra" type="time" value="${esc(s.remind_at ?? "")}"><button class="btn" id="rs" style="margin-top:0">Speichern</button></div>
      <p class="muted small">Leer lassen und speichern schaltet die Erinnerung aus. Sie kommt höchstens einmal am Tag und nur innerhalb von 3 Stunden nach der Uhrzeit.</p>
      <div class="err" role="alert" id="re"></div>
      <div class="btns" style="justify-content:flex-start"><button class="btn alt" id="rt">Testnachricht</button><button class="btn alt" id="ru">Trennen</button></div>`
    : link ? `<div class="hint"><ol class="steps small"><li>${link.url ? `Öffne <a href="${esc(link.url)}" target="_blank" rel="noopener">den Bot in Telegram</a> und tippe auf Start.` : `Öffne deinen Bot in Telegram und sende:`}</li>
        <li>Falls nichts passiert, sende ihm <b>/start ${esc(link.code)}</b>.</li><li>Der Code gilt 15 Minuten und nur einmal. Danach diese Seite neu laden.</li></ol></div><button class="btn alt" id="rl">Neuen Code erzeugen</button>`
    : `<button class="btn" id="rl" style="margin-top:0">Mit Telegram verknüpfen</button>`}</div>`;
  const err = (m) => { const e = box.querySelector("#re"); if (e) e.textContent = m; };
  const redo = (l) => renderTelegram(box, api, l).catch((er) => { box.innerHTML = `<div class="hint" role="alert">${esc(er.message)}</div>`; });
  box.querySelector("#rl")?.addEventListener("click", async () => { try { redo(await api("/telegram/link", "POST", {})); } catch (e) { alert(e.message); } });
  box.querySelector("#rs")?.addEventListener("click", async (ev) => { try { await api("/telegram/settings", "PUT", { remind_at: box.querySelector("#ra").value || null }); err(""); ev.target.textContent = "Gespeichert ✓"; setTimeout(() => (ev.target.textContent = "Speichern"), 2000); } catch (e) { err(e.message); } });
  box.querySelector("#rt")?.addEventListener("click", async (ev) => { ev.target.disabled = true; try { await api("/telegram/test", "POST", {}); ev.target.textContent = "Gesendet"; } catch (e) { err(e.message); ev.target.disabled = false; if (/Verknüpfung/.test(e.message)) redo(); } });
  box.querySelector("#ru")?.addEventListener("click", async () => { if (confirm("Telegram trennen?")) { await api("/telegram", "DELETE"); redo(); } });
  if (link && !s.linked) { // nach dem Start im Bot erscheint die Verknüpfung ohne Neuladen
    let n = 0; const t = setInterval(async () => { if (!box.isConnected || ++n > 60) return clearInterval(t); try { if ((await api("/telegram")).linked) { clearInterval(t); redo(); } } catch { clearInterval(t); } }, 3000);
  }
}
