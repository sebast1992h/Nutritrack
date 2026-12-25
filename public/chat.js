// Chat-Bubble unten rechts. Vanilla JS, kein Build. Der Verlauf liegt nur im Arbeitsspeicher (Seite neu laden = neuer Chat).
const MAX_HISTORY = 20;
const SUGGESTIONS = ["Mittags 2 Spiegeleier und eine Scheibe Vollkornbrot", "Wie war mein Tag bisher?", "Ich habe 300 ml Wasser getrunken"];
const ICON = '<svg viewBox="0 0 24 24" width="26" height="26" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.6A8 8 0 1 1 21 12z"/></svg>';

let fab, panel, log, note, form, input, sendBtn, camBtn, fileIn, preview, pending = null, history = [], busy = false, consent = false;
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
  fileIn = el("input", { type: "file", accept: "image/*", hidden: true, "aria-hidden": "true", tabIndex: -1 });
  camBtn = el("button", { className: "chat-cam", type: "button", "aria-label": "Foto vom Essen hinzufügen", title: "Foto vom Essen", textContent: "📷" });
  camBtn.onclick = () => fileIn.click();
  fileIn.onchange = async () => { const f = fileIn.files?.[0]; fileIn.value = ""; if (f) await attach(f); };
  preview = el("div", { className: "chat-prev", hidden: true });
  form = el("form", { className: "chat-form" }, camBtn, input, sendBtn, fileIn);
  form.onsubmit = (e) => { e.preventDefault(); const t = input.value; input.value = ""; fitInput(); send(t); };
  input.oninput = fitInput;
  input.onkeydown = (e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing && matchMedia("(pointer:fine)").matches) { e.preventDefault(); form.requestSubmit(); } };

  const head = el("div", { className: "chat-head" },
    el("b", { textContent: "Assistent" }),
    el("span", { className: "grow" }),
    el("button", { type: "button", className: "chat-x", textContent: "Neu", "aria-label": "Neuen Chat beginnen", onclick: reset }),
    el("button", { type: "button", className: "chat-x", textContent: "✕", "aria-label": "Chat schließen", onclick: () => setOpen(false) }));
  note = el("p", { className: "chat-note", textContent: "Schätzwerte, keine medizinische Beratung." });
  panel = el("section", { className: "chat-panel", role: "dialog", "aria-label": "Assistent", hidden: true }, head, log, note, preview, form);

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
  history = []; busy = false; clearPending(); // beim Abmelden nichts zurücklassen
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
    el("p", { textContent: "Damit der Assistent Einträge für dich anlegen kann, werden deine Nachrichten und die dafür nötigen Daten (z. B. deine Tagesübersicht) an Anthropic (Claude) übertragen und dort verarbeitet. Fotos, die du sendest, werden nur für diese eine Antwort übertragen und nicht gespeichert. Alles, was der Chat einträgt, steht im Audit-Trail und lässt sich rückgängig machen." }),
    btn));
}

function clearPending() { pending = null; if (preview) { preview.replaceChildren(); preview.hidden = true; } }
function reset() { if (busy) return; history = []; clearPending(); render(); }

// Foto verkleinern (max. 1024 px, JPEG): spart Datenmenge und Kosten, entfernt EXIF mit Ort und Kameradaten.
async function shrink(file) {
  let bmp;
  try { bmp = await createImageBitmap(file, { imageOrientation: "from-image" }); }
  catch { bmp = await new Promise((ok, no) => { const u = URL.createObjectURL(file), i = new Image(); i.onload = () => { URL.revokeObjectURL(u); ok(i); }; i.onerror = () => { URL.revokeObjectURL(u); no(new Error("Das Bild konnte nicht gelesen werden.")); }; i.src = u; }); }
  for (const [max, q] of [[1024, 0.8], [800, 0.7], [640, 0.6]]) {
    const w = bmp.width || bmp.naturalWidth, h = bmp.height || bmp.naturalHeight, k = Math.min(1, max / Math.max(w, h));
    const c = document.createElement("canvas"); c.width = Math.round(w * k); c.height = Math.round(h * k);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    const blob = await new Promise((r) => c.toBlob(r, "image/jpeg", q));
    if (blob && blob.size < 480_000) return blob;
  }
  throw new Error("Das Foto ist zu groß.");
}
async function attach(file) {
  if (busy) return;
  clearPending();
  if (!file.type.startsWith("image/")) return addMsg("assistant", "Bitte wähle ein Bild aus.", { error: true });
  try {
    const blob = await shrink(file), b64 = await new Promise((ok, no) => { const r = new FileReader(); r.onload = () => ok(String(r.result).split(",")[1]); r.onerror = () => no(new Error("Lesefehler")); r.readAsDataURL(blob); });
    pending = { media_type: "image/jpeg", data: b64, url: "data:image/jpeg;base64," + b64 };   // data: statt blob:, weil die CSP nur data: für Bilder erlaubt
    const img = el("img", { src: pending.url, alt: "Gewähltes Foto", width: 56, height: 56 });
    const rm = el("button", { type: "button", className: "chat-x", textContent: "✕", "aria-label": "Foto entfernen", onclick: clearPending });
    preview.replaceChildren(img, el("span", { className: "small", textContent: "Das Foto wird nur für diese Antwort an Anthropic gesendet und nicht gespeichert. Mengen sind grobe Schätzungen." }), rm);
    preview.hidden = false; input.focus();
  } catch (e) { addMsg("assistant", e.message || "Das Foto konnte nicht verarbeitet werden.", { error: true }); }
}

async function send(text) {
  text = text.trim();
  const img = pending; pending = null;
  if (img && !text) text = "Was ist auf dem Foto und wie viele Kalorien hat es ungefähr? Bitte eintragen.";
  if (!text || busy) { pending = pending ?? img; return; }
  log.querySelector(".chat-chips")?.remove();
  const mine = addMsg("user", text);
  if (img) { mine.prepend(el("img", { src: img.url, alt: "Gesendetes Foto", className: "chat-photo" })); preview.replaceChildren(); preview.hidden = true; }
  if (!navigator.onLine) return addMsg("assistant", "Du bist offline. Der Chat braucht eine Internetverbindung.", { error: true });
  busy = true; sendBtn.disabled = true;
  history.push({ role: "user", content: img ? "(Foto gesendet) " + text : text });
  const typing = el("div", { className: "chat-msg bot chat-typing", "aria-label": "Assistent schreibt" }, el("i"), el("i"), el("i"));
  log.append(typing); scroll();
  try {
    let msgs = history.slice(-MAX_HISTORY);
    while (msgs.length && msgs[0].role !== "user") msgs.shift();
    const r = await fetch("/api/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ messages: msgs, ...(img ? { image: { media_type: img.media_type, data: img.data } } : {}) }) });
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
