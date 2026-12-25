// Chat-Bubble unten rechts. Vanilla JS, kein Build. Der Verlauf liegt nur im Arbeitsspeicher (Seite neu laden = neuer Chat).
const MAX_HISTORY = 20;
const SUGGESTIONS = ["Mittags 2 Spiegeleier und eine Scheibe Vollkornbrot", "Wie war mein Tag bisher?", "Ich habe 300 ml Wasser getrunken"];
const ICON = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';

let fab, panel, log, note, form, input, sendBtn, history = [], busy = false, consent = false;
let onKey, onResize;

const el = (tag, props = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) (k in n ? (n[k] = v) : n.setAttribute(k, v));
  n.append(...kids);
  return n;
};
const mobile = () => matchMedia("(max-width:639px)").matches;

export function initChat(user) {
  destroyChat();
  if (!user?.chat) return; // Chat serverseitig nicht aktiviert
  consent = !!user.chat.consent;

  fab = el("button", { className: "chat-fab", type: "button", "aria-label": "Assistent öffnen", "aria-expanded": "false" });
  fab.innerHTML = ICON;
  fab.onclick = () => setOpen(true);

  log = el("div", { className: "chat-log", role: "log", "aria-live": "polite" });
  input = el("textarea", { rows: 1, maxLength: 2000, placeholder: "Was hast du gegessen?", "aria-label": "Nachricht" });
  sendBtn = el("button", { className: "chat-send", type: "submit", "aria-label": "Senden", textContent: "➤" });
  form = el("form", { className: "chat-form" }, input, sendBtn);
  form.onsubmit = (e) => { e.preventDefault(); const t = input.value; input.value = ""; fitInput(); send(t); };
  input.oninput = fitInput;
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } };

  const head = el("div", { className: "chat-head" },
    el("b", { textContent: "Assistent" }),
    el("span", { className: "grow" }),
    el("button", { type: "button", className: "chat-x", textContent: "Neu", "aria-label": "Neuen Chat beginnen", onclick: reset }),
    el("button", { type: "button", className: "chat-x", textContent: "✕", "aria-label": "Chat schließen", onclick: () => setOpen(false) }));
  note = el("p", { className: "chat-note", textContent: "Schätzwerte, keine medizinische Beratung." });
  panel = el("section", { className: "chat-panel", role: "dialog", "aria-label": "Assistent", hidden: true }, head, log, note, form);

  document.body.append(fab, panel);
  onKey = (e) => {
    if (panel.hidden) return;
    if (e.key === "Escape") return setOpen(false);
    if (e.key !== "Tab" || !mobile()) return; // Vollbild auf dem Handy: Fokus bleibt im Chat
    const f = [...panel.querySelectorAll("button:not([disabled]),textarea")].filter((x) => !x.closest("[hidden]"));
    if (!f.length) return;
    const a = document.activeElement, out = !panel.contains(a);
    if (e.shiftKey && (out || a === f[0])) { e.preventDefault(); f.at(-1).focus(); }
    else if (!e.shiftKey && (out || a === f.at(-1))) { e.preventDefault(); f[0].focus(); }
  };
  onResize = fitPanel;
  document.addEventListener("keydown", onKey);
  window.visualViewport?.addEventListener("resize", onResize);
  render();
}

export function destroyChat() {
  fab?.remove(); panel?.remove(); fab = panel = null;
  document.removeEventListener("keydown", onKey);
  window.visualViewport?.removeEventListener("resize", onResize);
  history = []; busy = false; // beim Abmelden nichts zurücklassen
}

function setOpen(v) {
  panel.hidden = !v; fab.hidden = v;
  fab.setAttribute("aria-expanded", String(v));
  if (v) { fitPanel(); (consent ? input : log.querySelector("button"))?.focus(); }
  else fab.focus();
}

// iOS: Die Bildschirmtastatur verkleinert nur den visuellen Viewport, daher Höhe von Hand anpassen.
function fitPanel() {
  panel.setAttribute("aria-modal", String(mobile()));
  const vv = window.visualViewport;
  if (mobile() && vv) { panel.style.height = vv.height + "px"; panel.style.top = vv.offsetTop + "px"; }
  else { panel.style.height = ""; panel.style.top = ""; }
}
function fitInput() { input.style.height = "auto"; input.style.height = Math.min(input.scrollHeight, 120) + "px"; }
const scroll = () => { log.scrollTop = log.scrollHeight; };

function addMsg(role, text, opts = {}) {
  const m = el("div", { className: "chat-msg " + (role === "user" ? "me" : "bot") + (opts.error ? " err" : ""), textContent: text }); // textContent: kein HTML, kein XSS
  if (opts.undo) m.append(undoButton(opts.undo));
  log.append(m); scroll();
  return m;
}

function undoButton(batchId) {
  const b = el("button", { type: "button", className: "chat-undo", textContent: "↩ Änderung rückgängig machen" });
  b.onclick = async () => {
    b.disabled = true;
    const r = await fetch(`/api/audit/batch/${encodeURIComponent(batchId)}/undo`, { method: "POST", headers: { "content-type": "application/json" } }).catch(() => null);
    if (r?.ok) { b.replaceWith(el("span", { className: "chat-undone", textContent: "Rückgängig gemacht" })); document.dispatchEvent(new CustomEvent("nutritrack:changed")); }
    else { b.disabled = false; b.textContent = "Rückgängig fehlgeschlagen – erneut versuchen"; }
  };
  return b;
}

function render() {
  log.replaceChildren();
  form.hidden = note.hidden = !consent;
  if (!consent) return renderConsent();
  addMsg("assistant", "Hallo! Sag mir einfach, was du gegessen, getrunken oder trainiert hast, ich trage es für dich ein.");
  const chips = el("div", { className: "chat-chips" }, ...SUGGESTIONS.map((s) => el("button", { type: "button", textContent: s, onclick: () => send(s) })));
  log.append(chips);
}

function renderConsent() {
  const btn = el("button", { type: "button", className: "btn", textContent: "Verstanden, Chat aktivieren" });
  btn.onclick = async () => {
    btn.disabled = true;
    const r = await fetch("/api/chat/consent", { method: "POST", headers: { "content-type": "application/json" } }).catch(() => null);
    if (r?.ok) { consent = true; render(); input.focus(); } else { btn.disabled = false; btn.textContent = "Fehlgeschlagen – erneut versuchen"; }
  };
  log.append(el("div", { className: "chat-consent" },
    el("b", { textContent: "Vor der ersten Nutzung" }),
    el("p", { textContent: "Damit der Assistent Einträge für dich anlegen kann, werden deine Nachrichten und die dafür nötigen Daten (z. B. deine Tagesübersicht) an Anthropic (Claude) übertragen und dort verarbeitet. Alles, was der Chat einträgt, steht im Audit-Trail und lässt sich rückgängig machen." }),
    btn));
}

function reset() { if (busy) return; history = []; render(); }

async function send(text) {
  text = text.trim();
  if (!text || busy) return;
  log.querySelector(".chat-chips")?.remove();
  addMsg("user", text);
  if (!navigator.onLine) return addMsg("assistant", "Du bist offline. Der Chat braucht eine Internetverbindung.", { error: true });
  busy = true; sendBtn.disabled = true;
  history.push({ role: "user", content: text });
  const typing = el("div", { className: "chat-msg bot chat-typing", "aria-label": "Assistent schreibt" }, el("i"), el("i"), el("i"));
  log.append(typing); scroll();
  try {
    let msgs = history.slice(-MAX_HISTORY);
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: msgs }) });
    const j = await r.json().catch(() => ({}));
    if (r.status === 401) return location.reload();
    if (r.status === 403) { consent = false; history.pop(); render(); return; }
    if (!r.ok) throw new Error(j.error || "Fehler " + r.status);
    history.push({ role: "assistant", content: j.reply });
    typing.remove();
    addMsg("assistant", j.reply, { undo: j.changed ? j.batchId : null });
    if (j.changed) document.dispatchEvent(new CustomEvent("nutritrack:changed")); // Ansicht im Hintergrund neu laden
  } catch (e) {
    typing.remove(); history.pop();
    addMsg("assistant", e.message || "Das hat nicht geklappt.", { error: true });
  } finally {
    busy = false; if (sendBtn) sendBtn.disabled = false;
  }
}
