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
    : `<button class="btn" id="rl" style="margin-top:0">Mit Telegram verknüpfen</button>`}</div>${s.linked ? digestCard(s) : ""}`;
  wireDigest(box, api, s);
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

const BLOCKS = [["kcal", "Kalorien und Budget"], ["macros", "Makros"], ["water_training", "Wasser, Ballaststoffe und Training"], ["weight_week", "Gewicht und Wochenziel"]];
function digestCard(s) {
  const d = s.digest, opt = (v, cur, l) => `<option value="${v}"${v === cur ? " selected" : ""}>${l}</option>`;
  return `<h2>Tagesupdate per Telegram</h2><div class="card" id="dg">
    <p style="margin-top:0">Eine Zusammenfassung zu festen Zeiten, ohne KI aus deinen Daten gebaut. Ohne Uhrzeit ist sie aus.</p>
    <label for="da">Senden um</label><input id="da" type="time" value="${esc(s.digest_at ?? "")}">
    <label for="dp">Zeitraum</label><select id="dp">${opt("yesterday", d.period, "Gestern (z. B. morgens)")}${opt("today", d.period, "Heute bisher (z. B. abends)")}</select>
    <label for="dd">Detailgrad</label><select id="dd">${opt("light", d.detail, "Nur Ampel, keine Zahlen")}${opt("numbers", d.detail, "Mit Zahlen")}</select>
    <p class="muted small" id="dn" ${d.detail === "numbers" ? "" : "hidden"}>Mit Zahlen stehen deine Gesundheitsdaten im Chat. Telegram-Bots chatten nicht Ende-zu-Ende-verschlüsselt, die Nachricht liegt bei Telegram.</p>
    ${BLOCKS.map(([k, l]) => `<label class="chk"><input type="checkbox" data-b="${k}"${d.blocks[k] ? " checked" : ""}> ${l}</label>`).join("")}
    <label class="chk"><input type="checkbox" id="de"${d.notify_empty ? " checked" : ""}> Auch ohne Einträge melden</label>
    <div class="err" role="alert" id="dr"></div>
    <pre id="dv" class="muted" style="white-space:pre-wrap;font:inherit;margin:8px 0" hidden></pre>
    <div class="btns" style="justify-content:flex-start"><button class="btn" id="ds" style="margin-top:0">Speichern</button><button class="btn alt" id="dpv">Vorschau</button><button class="btn alt" id="dt">Jetzt senden</button></div>
    <p class="muted small">Die Vorschau zeigt die Einstellungen von oben, „Jetzt senden“ nutzt die gespeicherten.</p>
  </div>`;
}
function wireDigest(box, api, s) {
  const dg = box.querySelector("#dg"); if (!dg) return;
  const $ = (q) => dg.querySelector(q), err = (m) => { $("#dr").textContent = m; };
  const cfg = () => ({ period: $("#dp").value, detail: $("#dd").value, blocks: Object.fromEntries([...dg.querySelectorAll("[data-b]")].map((c) => [c.dataset.b, c.checked])), notify_empty: $("#de").checked });
  $("#dd").onchange = () => { $("#dn").hidden = $("#dd").value !== "numbers"; };
  $("#dp").onchange = () => { if (!$("#da").value) $("#da").value = $("#dp").value === "today" ? "21:00" : "07:30"; };
  $("#ds").onclick = async (ev) => { try { await api("/telegram/digest", "PUT", { at: $("#da").value || null, config: cfg() }); err(""); ev.target.textContent = "Gespeichert ✓"; setTimeout(() => (ev.target.textContent = "Speichern"), 2000); } catch (e) { err(e.message); } };
  $("#dpv").onclick = async () => { try { const r = await api("/telegram/digest/preview", "POST", cfg()); err(""); $("#dv").hidden = false; $("#dv").textContent = r.skip ? "(Würde nicht gesendet: keine Einträge)\n" + r.text : r.text; } catch (e) { err(e.message); } };
  $("#dt").onclick = async (ev) => { ev.target.disabled = true; try { await api("/telegram/digest/test", "POST", {}); err(""); ev.target.textContent = "Gesendet"; } catch (e) { err(e.message); ev.target.disabled = false; } };
}
