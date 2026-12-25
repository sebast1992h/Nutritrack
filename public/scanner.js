// Kamera-Scanner für EAN-13, EAN-8 und UPC-A. Nutzt BarcodeDetector des Browsers, sonst das selbst gehostete ZXing-Bündel (/vendor/scanner.js).
const FORMATS = ["ean_13", "ean_8", "upc_a"];

export function validBarcode(code) {
  if (!/^(\d{8}|\d{12,14})$/.test(code)) return false;
  const d = [...code].map(Number), chk = d.pop();
  return (10 - (d.reverse().reduce((s, x, i) => s + x * (i % 2 === 0 ? 3 : 1), 0) % 10)) % 10 === chk;
}

export class ScanError extends Error {}

async function makeDetector() {
  if ("BarcodeDetector" in window) {
    try { const sup = await window.BarcodeDetector.getSupportedFormats(); if (FORMATS.every((f) => sup.includes(f))) return new window.BarcodeDetector({ formats: FORMATS }); } catch {}
  }
  try { const m = await import("/vendor/scanner.js"); return new m.BarcodeDetector({ formats: FORMATS }); }
  catch { throw new ScanError("Der Scanner konnte nicht geladen werden (offline?). Gib den Code unten von Hand ein."); }
}

// Startet die Kamera im <video>. Ein Code zählt erst, wenn er in zwei Bildern nacheinander gleich und gültig erkannt wurde.
// Gibt stop() zurück, das die Kamera sicher freigibt.
export async function startScanner(video, onCode) {
  if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia) throw new ScanError("Die Kamera ist hier nicht verfügbar (nur über HTTPS). Gib den Code von Hand ein.");
  const detector = await makeDetector();
  let stream;
  try { stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 } }, audio: false }); }
  catch (e) {
    if (e?.name === "NotAllowedError" || e?.name === "SecurityError") throw new ScanError("Kamerazugriff verweigert. Erlaube ihn in den Einstellungen oder gib den Code von Hand ein.");
    if (e?.name === "NotFoundError" || e?.name === "OverconstrainedError") throw new ScanError("Keine Kamera gefunden. Gib den Code von Hand ein.");
    throw new ScanError("Die Kamera konnte nicht gestartet werden. Gib den Code von Hand ein.");
  }
  let stopped = false, last = "", busy = false;
  const stop = () => { stopped = true; clearInterval(timer); stream.getTracks().forEach((t) => t.stop()); video.srcObject = null; };
  video.srcObject = stream; video.setAttribute("playsinline", ""); video.muted = true;
  try { await video.play(); } catch { stop(); throw new ScanError("Die Kamera konnte nicht gestartet werden. Gib den Code von Hand ein."); }
  const timer = setInterval(async () => {
    if (stopped || busy || video.readyState < 2) return;
    busy = true;
    try {
      const found = (await detector.detect(video)).map((b) => b.rawValue).find(validBarcode);
      if (found && found === last) { stop(); navigator.vibrate?.(60); onCode(found); }
      else last = found ?? "";
    } catch { /* einzelnes Bild nicht lesbar: nächstes Bild */ }
    busy = false;
  }, 150);
  return stop;
}
