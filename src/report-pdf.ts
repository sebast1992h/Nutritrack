// PDF-Bericht (serverseitig, pdfkit mit Standardschrift Helvetica: deckt deutsche Umlaute ab, keine Sonderzeichen außerhalb WinAnsi verwenden).
import PDFDocument from "pdfkit";
import type { report } from "./report.ts";

type R = Awaited<ReturnType<typeof report>>;
const f = (v: number | null | undefined, d = 0) => (v == null ? "-" : v.toLocaleString("de-DE", { minimumFractionDigits: d, maximumFractionDigits: d }));
const sg = (v: number | null | undefined, d = 0) => (v == null ? "-" : (v > 0 ? "+" : "") + f(v, d));
const dm = (s: string) => `${s.slice(8, 10)}.${s.slice(5, 7)}.${s.slice(0, 4)}`;
// Nur druckbare Zeichen aus WinAnsi zulassen, sonst erscheinen Platzhalter.
const safe = (s: string) => s.replace(/[^\x20-\x7E\u00A0-\u00FF]/g, "?");

export function reportPdf(r: R, userName: string): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: "A4", margin: 48, info: { Title: `Nutritrack Auswertung ${r.from} bis ${r.to}`, Author: "Nutritrack" } });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c)); doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject);
    const c = r.current, p = r.prev;
    doc.font("Helvetica-Bold").fontSize(20).text("Nutritrack Auswertung");
    doc.font("Helvetica").fontSize(11).fillColor("#555").text(`${dm(r.from)} bis ${dm(r.to)} (${r.days} Tage), Vorperiode ${dm(r.previous.from)} bis ${dm(r.previous.to)}`);
    if (userName) doc.text(safe(userName));
    doc.fillColor("#000").moveDown();
    const section = (t: string) => { doc.moveDown(0.6).font("Helvetica-Bold").fontSize(13).text(t).moveDown(0.2).font("Helvetica").fontSize(10.5); };
    const x0 = doc.page.margins.left, cols = [x0, x0 + 230, x0 + 330, x0 + 430];
    const row = (a: string, b: string, cc = "", d = "", bold = false) => {
      if (doc.y > doc.page.height - doc.page.margins.bottom - 20) doc.addPage();
      const y = doc.y; doc.font(bold ? "Helvetica-Bold" : "Helvetica");
      doc.text(safe(a), cols[0], y, { width: 225, lineBreak: false }); doc.text(b, cols[1], y, { width: 95, lineBreak: false }); doc.text(cc, cols[2], y, { width: 95, lineBreak: false }); doc.text(d, cols[3], y, { width: 95, lineBreak: false });
      doc.y = y + 15; doc.x = x0;
    };
    section("Kennzahlen");
    row("", "Zeitraum", "Vorperiode", "Differenz", true);
    row("Erfassungsquote", `${f(c.logging_rate_pct)} %`, `${f(p.logging_rate_pct)} %`, sg(r.diff.logging_rate_pct));
    row("Kalorien (Durchschnitt)", `${f(c.avg_kcal)} kcal`, `${f(p.avg_kcal)} kcal`, sg(r.diff.avg_kcal));
    row("Protein (Durchschnitt)", `${f(c.avg_protein, 1)} g`, `${f(p.avg_protein, 1)} g`, sg(r.diff.avg_protein, 1));
    row("Kohlenhydrate (Durchschnitt)", `${f(c.avg_carbs, 1)} g`, `${f(p.avg_carbs, 1)} g`);
    row("Fett (Durchschnitt)", `${f(c.avg_fat, 1)} g`, `${f(p.avg_fat, 1)} g`);
    row("Ballaststoffe (Durchschnitt)", `${f(c.avg_fiber, 1)} g`, `${f(p.avg_fiber, 1)} g`);
    row("Makroanteile P/K/F", `${f(c.macro_pct.protein)}/${f(c.macro_pct.carbs)}/${f(c.macro_pct.fat)} %`, `${f(p.macro_pct.protein)}/${f(p.macro_pct.carbs)}/${f(p.macro_pct.fat)} %`);
    row("Protein pro kg", `${f(c.protein_per_kg, 2)} g`, `${f(p.protein_per_kg, 2)} g`);
    row("Tage im Budget", `${c.days_in_budget} von ${c.days_with_budget}`, `${p.days_in_budget} von ${p.days_with_budget}`);
    row("Wasserziel erreicht", `${c.days_water_goal} von ${c.days_logged}`, `${p.days_water_goal} von ${p.days_logged}`);
    row("Ballaststoffziel erreicht", `${c.days_fiber_goal} von ${c.days_logged}`, `${p.days_fiber_goal} von ${p.days_logged}`);
    row("Defizit (Durchschnitt)", `${f(c.avg_deficit)} kcal`, `${f(p.avg_deficit)} kcal`, sg(r.diff.avg_deficit));
    row("Soll-Defizit (Durchschnitt)", c.avg_target_deficit == null ? "-" : `${f(c.avg_target_deficit)} kcal`, p.avg_target_deficit == null ? "-" : `${f(p.avg_target_deficit)} kcal`);
    row("Training", `${c.training.count}x, ${f(c.training.kcal)} kcal`, `${p.training.count}x, ${f(p.training.kcal)} kcal`, sg(r.diff.training_count));
    section("Gewicht");
    row("Trend Start / Ende", `${f(c.weight.start_trend, 1)} / ${f(c.weight.end_trend, 1)} kg`, `${f(p.weight.start_trend, 1)} / ${f(p.weight.end_trend, 1)} kg`);
    row("Veränderung", `${sg(c.weight.change, 2)} kg`, `${sg(p.weight.change, 2)} kg`, sg(r.diff.weight_change, 2));
    row("pro Woche", `${sg(c.weight.per_week, 2)} kg`, `${sg(p.weight.per_week, 2)} kg`);
    row("Messungen", String(c.weight.measurements), String(p.weight.measurements));
    section("Top-Lebensmittel nach Kalorien");
    if (!r.top_foods.length) doc.text("Keine Mahlzeiten im Zeitraum.");
    for (const t of r.top_foods) row(t.name, `${f(t.kcal)} kcal`, `${t.count}x`, `${f(t.protein)} g Protein`);
    section("Kalorien nach Tageszeit");
    if (!r.by_hour.length) doc.text("Keine Mahlzeiten im Zeitraum.");
    else doc.text(r.by_hour.map((h) => `${String(h.hour).padStart(2, "0")} Uhr: ${h.pct} %`).join("   "), x0, doc.y, { width: 500 });
    if (r.notes.length) { section("Hinweise"); for (const n of r.notes) doc.text("- " + safe(n), x0, doc.y, { width: 500 }); }
    doc.moveDown().fontSize(8.5).fillColor("#777").text("Alle Werte sind Schätzungen aus eigenen Eingaben, keine medizinische Beratung. Defizit und Gewichtsprognose beruhen auf der Näherung 7.700 kcal je kg.", x0, doc.y, { width: 500 });
    doc.end();
  });
}
