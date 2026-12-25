# Entwicklung

## Aufbau

```
src/index.ts      HTTP-Server: REST-API, Login, Konto, statische PWA
src/core.ts       Validierung, Einträge, Berechnungen (gemeinsam für API und MCP)
src/db.ts         PostgreSQL-Schema und Migrationen (beim Start, idempotent)
src/auth.ts       Passwort-Hashing, Sitzungen, Tokens, Rate-Limits, Registrierungsregeln
src/audit.ts      Audit-Trail: Änderungen protokollieren und rückgängig machen
src/mcp.ts        MCP-Server (Streamable HTTP, zustandslos, pro Token an einen Nutzer gebunden)
src/tools.ts      Werkzeuge für MCP und für den Chat-Assistenten
src/chat.ts       Chat-Assistent (Anthropic API), Limits, Einwilligung
src/off.ts        Open Food Facts: Strichcode, Textsuche, Cache
src/coach.ts      Wochenziel und Alltagsfaktor-Abgleich
src/extras.ts     Kopieren, Vorschläge, Körpermaße, Meilensteine, Wochenrückblick
src/recipes.ts    Rezepte
src/report.ts     Auswertung (JSON, CSV), report-pdf.ts: PDF
src/export.ts     Gesamtexport als ZIP
src/health.ts     Apple-Health-Import
src/telegram.ts   Telegram-Bot, digest.ts: Tagesupdate
src/admin.ts      Kommandozeile für Konten
test/             Automatische Tests (node:test) gegen echte PostgreSQL und den echten Server
public/           PWA ohne Build-Schritt (Vanilla JS, SVG-Diagramme, Service Worker, Rundgang in tour.js)
client/, scripts/ Bündel für den Barcode-Scanner (esbuild, Ergebnis in public/vendor, nicht im Git)
.github/          CI-Workflow (Tests, Abhängigkeitsprüfung, Docker-Build) und Dependabot
docs/             Diese Dokumentation und die Screenshots (docs/img)
```

Node führt die TypeScript-Dateien direkt aus (Type Stripping), es gibt keinen Build-Schritt für den Server. Datenbanken aus Version 0.1 (SQLite) werden beim Start automatisch migriert.

## MCP-Tools

| Tool | Zweck |
|---|---|
| `log_meal` | Mehrere Lebensmittel auf einmal, mit kcal und Makros (`source`: `llm_estimate` oder `user_exact`) |
| `log_activity` | Aktivität mit verbrannten kcal |
| `log_weight` | Gewicht |
| `log_water` | Wasser in ml |
| `save_favorite`, `list_favorites`, `log_favorite`, `delete_favorite` | Favoriten mit exakten Werten speichern und per Name loggen (`portions` skaliert) |
| `frequent_meals` | Oft gegessene Mahlzeiten, die noch keine Favoriten sind |
| `get_day_summary` | Tagesbilanz mit allen Einträgen und IDs |
| `get_progress` | Trend, Ø-Defizit 7 Tage, Prognose zum Zielgewicht, Zielplan, fehlende Profilfelder |
| `get_report` | Auswertung für Woche, Monat oder frei gewählten Zeitraum mit Vorperiode, Top-Lebensmitteln und Tageszeiten |
| `search_food` | Lebensmittel per Text suchen (Favoriten, eigene Produkte, Open Food Facts) |
| `lookup_product` / `log_product` | Verpacktes Produkt per Strichcode nachschlagen (eigene Produkte, Open Food Facts) und mit Menge eintragen |
| `set_goal` | Zielgewicht/-datum und Profil |
| `update_entry` / `delete_entry` | Korrigieren und Löschen per ID |

## Tests und CI

```bash
npm ci
npm run build:vendor   # Scanner-Bündel (nur für den Barcode-Scanner im Browser nötig)
npm test        # 96 Tests, braucht Node ≥ 22.18 und eine PostgreSQL-Testdatenbank
```

Die Tests laufen mit leeren Wegwerf-Datenbanken. `test/core.test.ts` prüft Berechnungen, Mandantentrennung, Favoriten, Prognose, Passwörter, Tokens und Sitzungen. `test/api.test.ts` startet den echten Server und prüft Registrierung, Login-Sperre, Passwortwechsel und MCP. Bei jedem Push und Pull Request führt GitHub Actions (`.github/workflows/ci.yml`) die Tests aus, prüft die Abhängigkeiten mit `npm audit` und baut das Docker-Image samt Health-Check.

## Bekannte Grenzen

- Anmeldung am MCP per Token im Header statt OAuth.
- Kein 2FA/Passkey, keine E-Mail-Bestätigung, kein Passwort-Reset per E-Mail.
- Export ist da, Löschung nur per Admin-Befehl. Für Gesundheitsdaten fremder Personen (DSGVO) sind Einwilligung, Löschfunktion und Datenschutzerklärung Pflicht, bevor du die App für Dritte öffnest.
- Favoriten und häufige Mahlzeiten sind Vorlagen für einen Portionswert. Gemischte Gerichte mit unterschiedlichen Mengen musst du beim Eintragen anpassen.
- Offline nur lesend (zuletzt geladene Daten, Tokens und Sitzungen werden nie zwischengespeichert).
- Das Defizit des laufenden Tages wird in der Tagesansicht angezeigt, fließt aber nicht in Kurve, Wochenwerte und Durchschnitte ein, weil es erst am Tagesende aussagekräftig ist.
- Docker-Build und Start laufen in der CI. Der Betrieb auf einem echten Server mit HTTPS, die Claude.ai-Anbindung und die PWA-Installation auf Handys sind nicht in einer echten Umgebung getestet. Ebenso nicht auf einem echten iPhone getestet: Kamera im installierten Web-App-Symbol, Kurzbefehl-Automation, echte Open-Food-Facts-Antworten (Feldnamen laut Dokumentation, `fiber_100g` und `serving_quantity` nicht bestätigt).
- Textsuche: nur gegen einen simulierten Open-Food-Facts-Server getestet; Trefferqualität und echte Limits der Live-Suche sind unbestätigt. Der Wochen-Check erscheint nur in der Heute-Ansicht, nicht per Telegram.
- Barcode: UPC-E wird nicht gelesen. Daten aus Open Food Facts sind von der Community gepflegt und können falsch sein; die App warnt bei Unplausiblem.
- Telegram: nur gegen einen simulierten Telegram-Server getestet, nicht gegen die echte API. Eine Erinnerung pro Nutzer.
- Apple Health: nur Import, keine Rückrichtung (Mahlzeiten nach Health).
