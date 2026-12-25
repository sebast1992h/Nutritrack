# Nutritrack

Selbst gehostete PWA für Ernährung, Aktivität und Gewicht. Eingabe per Chat über MCP (Claude.ai), Auswertung in der App: Wochenansicht mit Tagesringen, Tagesbalken und Trendkurve, Kalorienbudget, Defizit, Makros, Zielplanung und ein Diagramm mit wählbaren Kurven. Dazu Prognose zum Zielgewicht, Wasser, Ballaststoffe und Zucker sowie Favoriten und häufige Mahlzeiten. Heller, freundlicher Look. Mehrbenutzerfähig mit Login.

## Schnellstart

```bash
cp .env.example .env        # DOMAIN und PUBLIC_URL anpassen
docker compose --profile https up -d --build
docker compose logs app | grep EINRICHTUNGSCODE
```

1. Rufe `https://deine-domain` auf. Bei leerer Datenbank erscheint die Einrichtung. Den Einrichtungscode findest du im Server-Log (oder du setzt `INVITE_CODE`).
2. Danach ist die Registrierung geschlossen. Weitere Konten legst du per Admin-Befehl an (siehe unten) oder du stellst `REGISTRATION=invite` mit `INVITE_CODE` ein.
3. Nur lokal testen: `docker compose up -d --build`, dann http://localhost:3000.
4. Ohne Docker: Node ≥ 22.18, `npm install`, `npm run dev`.

Ohne eigenen Reverse Proxy startet das Profil `https` Caddy mit automatischem Zertifikat (Ports 80/443, DNS-Eintrag auf den Server nötig). Alternativ zeigt ein Tunnel auf `http://localhost:3000`, dann `TRUST_PROXY=1` setzen.

## Konfiguration (.env)

| Variable | Bedeutung | Standard |
|---|---|---|
| `DOMAIN`, `PUBLIC_URL` | Domain für Caddy, öffentliche URL (`https://…` aktiviert Secure-Cookies) | |
| `REGISTRATION` | `closed`, `invite` (mit `INVITE_CODE`) oder `open` | `closed` |
| `INVITE_CODE` | Code für `invite` und für das erste Konto | zufällig im Log |
| `TRUST_PROXY` | `1`, wenn Caddy oder ein Tunnel davor sitzt (liest die Client-IP aus `X-Forwarded-For`) | `0` |
| `SESSION_DAYS` | absolute Lebensdauer einer Sitzung | 30 |
| `SESSION_IDLE_DAYS` | Ablauf bei Nichtbenutzung | 14 |
| `CHAT_IMAGE_DAILY_LIMIT` | Fotos pro Nutzer und Tag im Chat (Bildanalyse kostet mehr) | 15 |
| `TELEGRAM_BOT_TOKEN` | Token des Telegram-Bots für Erinnerungen (leer = Funktion aus). Nur in `.env`, nie im Repo | |

## Konten verwalten (ohne E-Mail-Versand)

```bash
docker compose exec app node src/admin.ts list-users
docker compose exec app node src/admin.ts create-user <email>       # gibt ein Start-Passwort aus
docker compose exec app node src/admin.ts reset-password <email>    # neues Passwort, beendet alle Sitzungen
docker compose exec app node src/admin.ts delete-user <email> --yes # löscht Konto und alle Daten
```

Nutzer ändern ihr Passwort selbst im Tab „Konto“. Ein Passwort-Reset per E-Mail gibt es nicht, dafür bräuchte es einen Mailserver.

## Claude.ai verbinden

Claude verbindet sich aus der Anthropic-Cloud, der Server muss also per HTTPS aus dem Internet erreichbar sein.

1. In der App: Tab „Konto“, Bereich „Verbindungen“, Token mit Gültigkeit (30 Tage, 90 Tage oder 1 Jahr) erstellen und kopieren. Er wird nur einmal angezeigt.
2. In Claude: Customize, Connectors, Add custom connector.
3. Server-URL `https://deine-domain/mcp`. Im Bereich Request headers `Authorization: Bearer <Token>` eintragen, keine OAuth-Anmeldung wählen.
4. Im Chat schreiben: „Mittags 2 Spiegeleier und eine Scheibe Vollkornbrot, danach 45 Minuten Radfahren.“

Läuft ein Token ab, antwortet der Server mit 401. Dann erstellst du einen neuen Token und trägst ihn im Connector ein. Die App warnt 14 Tage vorher.

## Sicherheit

| Maßnahme | Umsetzung |
|---|---|
| Registrierung | standardmäßig geschlossen, Einrichtungscode für das erste Konto, Codevergleich in Konstantzeit |
| Passwörter | scrypt N=2^17, r=8, p=1 (OWASP), Parameter im Hash, alte Hashes werden beim Login automatisch hochgestuft, Hashing nacheinander (RAM-schonend) |
| Login-Schutz | 10 Fehlversuche pro Konto und 30 pro IP in 15 Minuten, danach 429. Die Zähler liegen in der Datenbank und überleben Neustarts. Wer sein Konto gesperrt sieht, wartet 15 Minuten. |
| MCP | 120 Anfragen pro Minute und Token, 30 ungültige Tokens pro 10 Minuten und IP, Tokens laufen ab, Widerruf jederzeit |
| Sitzungen | absolute und Leerlauf-Lebensdauer, Geräteliste, einzelne oder alle anderen Geräte abmelden, Passwortwechsel beendet alle anderen Sitzungen, abgelaufene Einträge werden stündlich gelöscht |
| API | 600 Anfragen pro Minute und Nutzer, JSON-Pflicht bei schreibenden Anfragen, SameSite-Cookies, CSP, Ausgabe-Escaping |
| Container | read-only, ohne Capabilities, `no-new-privileges`, Speicher- und Prozesslimit, Log-Rotation |
| Caddy | HSTS, Body-Limit 1 MB, kein Server-Header |

Zusätzlich nötig, aber nicht Teil der Software: Firewall (nur 22/80/443), SSH nur per Key, automatische Updates, verschlüsselte externe Backups.

## Audit-Trail

Nutritrack erfasst Datenänderungen in der PWA und über MCP/Claude in einer unveränderlichen PostgreSQL-Historie. Mahlzeiten, Aktivitäten, Gewichte, Wasser, Favoriten und Profil-/Zieländerungen enthalten vorherigen und neuen Zustand.

Im Tab „Änderungen“ (Audit-Trail) können aktive Aktionen einzeln rückgängig gemacht werden. Mehrere Änderungen eines MCP-Requests gehören zu derselben Batch-ID. Konflikte werden erkannt, wenn ein Eintrag nach seiner Erfassung verändert oder gelöscht wurde.

## PostgreSQL

Nutritrack verwendet PostgreSQL als Datenbank. Beim `docker compose up` werden Datenbank und Schema automatisch gestartet bzw. angelegt.

Die Daten liegen im Docker-Volume `postgres-data`. Zusätzlich dient `nutritrack-data` weiterhin für Daten unter `/data` und lokale Dateien.

Die Zugangsdaten stehen in `.env` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`). **`POSTGRES_PASSWORD` ist Pflicht**: ohne Wert startet der Stack nicht (Vorschlag: `openssl rand -hex 24`). Das Passwort steckt im Datenbank-Volume. Bei einer bestehenden Installation mit dem früheren Standard `nutritrack` trägst du deshalb zuerst genau dieses Passwort ein. Zum Ändern: `docker compose exec postgres psql -U nutritrack -c "ALTER USER nutritrack PASSWORD 'neu'"` und danach denselben Wert in `.env` setzen.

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

## Berechnung

- Grundumsatz nach Mifflin-St Jeor aus dem Trendgewicht, mal Alltagsfaktor (ohne Training).
- Verbrauch = Grundumsatz × Alltagsfaktor + erfasstes Training. Defizit = Verbrauch − Aufnahme, nur für Tage mit Mahlzeiten.
- Gewichtstrend: exponentiell geglättet, damit Wasserschwankungen nicht dominieren.
- Zielplan: (Trendgewicht − Zielgewicht) × 7.700 kcal ÷ Tage bis zum Zieldatum. Das ist eine Näherung, kein medizinischer Rat. Warnungen erscheinen bei mehr als 1.000 kcal Defizit oder unter 1.200 kcal Ziel.
- Makroziele: Protein in g pro kg, Fett in % der Kalorien, Rest Kohlenhydrate.
- Prognose: Ø Defizit der letzten 14 abgeschlossenen Tage mit Mahlzeiten (mindestens 3), daraus Datum, an dem das Zielgewicht erreicht wird, und der Abstand zum Plan. Eine Schätzung, kein Versprechen.
- Wasser (Ziel einstellbar, Standard 2,5 l), Ballaststoffe (Ziel 30 g) und Zucker werden pro Tag summiert. Favoriten füllen im Eingabedialog die Werte vor, häufige Mahlzeiten ergeben sich aus den letzten 90 Tagen.

## Aufbau

```
src/db.ts      SQLite-Schema, Migration, tägliches Backup (VACUUM INTO, 14 Stück, /data/backups)
src/auth.ts    Passwort-Hashing, Sitzungen, Tokens, Rate-Limits, Registrierungsregeln
src/core.ts    Validierung, Einträge, Berechnungen (gemeinsam für API und MCP)
src/mcp.ts     MCP-Server (Streamable HTTP, zustandslos, pro Token an einen Nutzer gebunden)
src/index.ts   HTTP-Server: REST-API, Login, Konto, statische PWA
src/admin.ts   Kommandozeile für Konten
test/          Automatische Tests (node:test): Berechnungen, Rechte, Auth und echter Server
.github/       CI-Workflow (Tests, Docker-Build) und Dependabot
public/        PWA ohne Build-Schritt (Vanilla JS, SVG-Diagramm, Service Worker)
```

Node führt die TypeScript-Dateien direkt aus (Type Stripping), es gibt keinen Build-Schritt. Datenbanken aus Version 0.1 werden beim Start automatisch migriert.

## Auswertung, Strichcode und Apple Health

**Auswertung** (Tab Verlauf, Ansicht „Bericht“): Woche (Mo bis So), Kalendermonat oder 90 Tage, jeweils mit Vorperiode und Differenz. Enthält Ø Kalorien und Makros, Erfassungsquote, Tage im Budget, Wasser- und Ballaststoffziel, Defizit, Training, Gewichtstrend, Top-Lebensmittel und Kalorien nach Tageszeit. Export als PDF und als CSV (Semikolon, Dezimalkomma, UTF-8 mit BOM für Excel; Zellen mit `=`, `+`, `-`, `@` am Anfang werden entschärft). Der laufende Tag zählt nicht in Durchschnitte und Defizit.

**Strichcode** (Eintrag hinzufügen, „Strichcode scannen“): Die Kamera liest EAN-13, EAN-8 und UPC-A (Prüfziffer wird geprüft, ein Code muss in zwei Bildern gleich erkannt werden). Safari/iOS hat keinen eingebauten `BarcodeDetector`, deshalb liegt ein selbst gehostetes ZXing-Bündel unter `public/vendor` (kein CDN). Produktdaten kommen aus eigenen Produkten, dem Cache (30 Tage, Fehlanzeige 1 Tag) oder Open Food Facts (ODbL, Daten: Open Food Facts). Unbekannte oder unvollständige Produkte legst du einmalig selbst an. Einträge tragen die Quelle `barcode` (Etikett „Etikett“) und die EAN in der Notiz.

**Apple Health**: Die Web-App kann HealthKit nicht lesen. Ein Kurzbefehl auf dem iPhone sendet Gewicht, einzelne Trainings und Wasser per POST an `/api/ingest/health` (Token vom Typ „Import“ aus dem Tab Verbinden, gilt nicht für `/mcp`). Wiederholte Importe sind sicher (Duplikate werden übersprungen, gelöschte oder zurückgenommene Einträge kommen nicht wieder). Die tägliche „Aktive Energie“ wird absichtlich nicht importiert, sie würde den Alltagsfaktor doppelt zählen. Ein Import ist ein Audit-Stapel und lässt sich zurücknehmen.

Neue Einstellungen:

| Variable | Bedeutung |
|---|---|
| `OFF_CONTACT` | **Pflicht für die Produktsuche.** Kontakt-E-Mail für den User-Agent bei Open Food Facts (`Nutritrack/<Version> (<OFF_CONTACT>)`). Ohne sie meldet die App, dass die Suche nicht eingerichtet ist; manuelle Produkte gehen trotzdem. |
| `OFF_BASE` | Optional, Standard `https://world.openfoodfacts.org` (für Tests umlenkbar). |

Der Scanner wird gebaut: `npm run build:vendor` (esbuild, erzeugt `public/vendor/`, nicht im Git). Das Dockerfile macht das in einer eigenen Stufe; beim Start ohne Docker einmal `npm ci && npm run build:vendor` ausführen. Die Content-Security-Policy erlaubt dafür `script-src 'self' 'wasm-unsafe-eval'`, die Kamera nur für die eigene Seite (`Permissions-Policy: camera=(self)`).

## Komfort, Rezepte, Maße und Rückblick

**Schneller eintragen**: Im Eintragsdialog stehen oben „Wie gestern“ (übernimmt alle Mahlzeiten von gestern mit den Uhrzeiten), Mahlzeiten „um diese Uhrzeit“ (mindestens zweimal in den letzten 60 Tagen, ±90 Minuten), Rezepte, Favoriten und häufig Gegessenes. In der Eintragsliste legt ↻ eine Mahlzeit erneut für jetzt an; an vergangenen Tagen kopiert „Alle Mahlzeiten auf heute kopieren“ den ganzen Tag. Jedes Kopieren ist ein Audit-Stapel mit „Rückgängig“. Beim Anlegen und Ändern skalieren ×0,5 / ×1 / ×1,5 / ×2 die Portion (Kalorien, Makros, Ballaststoffe, Zucker).

**Foto im Chat**: Die Kamera-Taste im Chat schickt ein Foto zur Schätzung an Claude. Das Bild wird im Browser auf höchstens 1024 px verkleinert (JPEG, ohne EXIF/Ortsdaten), nur für diese eine Anfrage an Anthropic gesendet und nirgends gespeichert (weder Datenbank noch Log). Der Server prüft Typ und Dateikopf, die Größe (ca. 520 KB) und ein eigenes Tageslimit (`CHAT_IMAGE_DAILY_LIMIT`). Schätzungen aus Fotos sind grob; der Chat weist darauf hin und trägt wie sonst mit Quelle „Schätzung“ ein. Text im Bild wird als Daten behandelt, nicht als Anweisung.

**Rezepte** (Ziel → Meine Lebensmittel, oder im Eintragsdialog „Favoriten und Rezepte verwalten“): Zutaten mit Menge (g, ml oder Portionen) und Nährwerten je 100 g/ml bzw. je Portion, geteilt durch die Portionszahl. Eintragen mit beliebiger Portionszahl (Quelle „genau“), als Favorit speichern. Ballaststoffe und Zucker erscheinen nur, wenn sie bei allen Zutaten angegeben sind, sonst würde die Summe zu klein. Rezepte selbst sind Vorlagen und stehen nicht im Audit; jede eingetragene Mahlzeit schon.

**Körpermaße** (Verlauf → Fortschritt): Taille, Hüfte, Brust, Oberarm, Oberschenkel in cm mit Verlauf und Änderung seit der ersten Messung; im Audit und Export enthalten.

**Wochenrückblick** (Verlauf, Ansicht „Rückblick“): Was lief gut, wo hakte es, ein Tipp. Reine Regeln mit festen Schwellen, keine KI: Erfassung (ab 85 % gut, unter 60 % schwach), Kalorienbudget (≥ 70 % der Tage gut, ≤ 40 % schwach), Protein (≥ 90 % bzw. < 70 % des Ziels), Wasser und Ballaststoffe (≥ 70 % bzw. < 40 % der Tage), Wochenziel, Wochenende mehr als 15 % über Werktagen, Gewichtstrend Richtung Ziel.

**Meilensteine** (Verlauf → Fortschritt, Hinweis auf Heute): Jedes volle kg beim Trendgewicht gegenüber dem ersten Gewicht, Zielgewicht erreicht, jedes volle cm bei den Maßen (Taille und Hüfte: weniger), Wochen mit erreichtem Wochenziel und mit Proteinziel (90 %) bei 1, 4, 8, 12, 26 und 52 Wochen. Bewusst keine Serien und keine Strafen.

## Kategorien, Salz, Textsuche und Wochen-Check

**Mahlzeiten-Kategorien**: Vier feste Gruppen (Frühstück, Mittagessen, Abendessen, Snacks), die Heute-Liste zeigt sie mit Zwischensumme. Ohne Angabe ordnet die App nach Uhrzeit zu: 04:00–10:29 Frühstück, 10:30–14:29 Mittag, 17:00–21:29 Abend, sonst Snack. Im Dialog folgt das Feld der Uhrzeit, bis du es selbst änderst. Bestehende Einträge werden beim Start einmalig nach derselben Regel zugeordnet. „Kopieren“ übernimmt die Kategorie nur mit Uhrzeiten, sonst gilt die neue Uhrzeit.

**Salz und gesättigte Fette**: Optionale Felder je Mahlzeit (auch bei Favoriten, Strichcode, Export, CSV, Chat/MCP). Tagesziel Salz im Profil (Standard 6 g, Höchstwert); gesättigte Fette gelten bis 10 % der Energie des Tagesbudgets. Die Kacheln zeigen, bei wie viel Prozent der Mahlzeiten eine Angabe vorliegt, denn fehlende Angaben sind keine Nullen. Der Wochenrückblick bewertet beides nur, wenn mindestens 70 % der Mahlzeiten der Woche den Wert haben und an mindestens 3 Tagen etwas erfasst wurde (gut: im Ziel, schwach: mehr als 20 % darüber). Rezepte enthalten (noch) kein Salz und keine gesättigten Fette.

**Textsuche**: Das Suchfeld im Eintragsdialog durchsucht Favoriten, eigene Produkte und Open Food Facts (höchstens 5 + 5 + 15 Treffer, nur mit kcal-Angabe). Treffer führen zur Mengenabfrage wie beim Strichcode. Antworten werden 1 Tag zwischengespeichert; Limits: 30 Suchen pro Minute und Nutzer, global 8 pro Minute an Open Food Facts (`OFF_CONTACT` ist nötig). Fällt Open Food Facts aus, bleiben Favoriten und eigene Produkte nutzbar. Daten unter ODbL, ohne Gewähr.

**Wochen-Check**: Auf „Heute“ erscheint ein Vorschlag, wenn der aus Aufnahme und Gewichtstrend der letzten 28 Tage geschätzte Verbrauch deutlich vom angenommenen abweicht. „Übernehmen“ setzt den Alltagsfaktor im Profil (mit Audit-Eintrag), „Später“ blendet bis Montag aus. Ohne dein Okay ändert sich nichts.

## Bedienung und Rundgang

**Aufbau**: Heute (Tagesbilanz, Makros, Wasser, „Mehr Werte“ mit Salz, Zucker, Ballaststoffen, Einträge nach Kategorie), Verlauf (Kurve, Bericht, Rückblick, Fortschritt), Ziel (Profil in Basis und „Erweitert“, Plan, Alltagsfaktor, Link zu „Meine Lebensmittel“), Änderungen (Audit-Trail mit „Rückgängig“) und Konto (Export, Rundgang, Passwort, Geräte, eingeklappt „Verbindungen“ für Claude, Apple Health und Telegram).

**Rundgang**: Neue Konten bekommen beim ersten Start ein Angebot („Rundgang starten“ oder „Später“), nie einen Zwang. Er besteht aus vier Fragen zum Profil (Geschlecht und Geburtsjahr, Größe und Gewicht, Alltagsaktivität, Ziel) mit sofortiger Anzeige des Tagesbudgets und einer Markierungstour über Heute (Tagesbilanz, Nährwerte, Eintragen mit Probe-Dialog, Assistent, Bereiche). Fehlt ein Element, etwa weil der Chat nicht aktiviert ist, entfällt der Schritt. Esc beendet. Der Fortschritt steht in `users.tour_state` (leer = nie angeboten, `done`, `skipped`) und gilt damit geräteübergreifend. Beim Einspielen dieser Version gelten bestehende Konten als eingewiesen. Wiederholen: Konto → „Rundgang starten“. Auf Heute startet „In vier Fragen einrichten“ nur den Profilteil, solange das Profil unvollständig ist.

**Löschen und Rückgängig**: Einträge, Favoriten und Messungen werden ohne Rückfrage gelöscht; ein Hinweis unten bietet „Rückgängig“ (über die Audit-ID, die der Server beim Löschen zurückgibt). Rezepte, Tokens und Geräte werden weiter mit Rückfrage entfernt, weil sie nicht im Audit stehen.

## Ziele, Erinnerung und Export

**Soll-Defizit** (Diagramm im Verlauf): Gestrichelte Linien „Soll-Defizit“ und „Soll kumuliert“ liegen auf derselben Skala wie das Ist-Defizit. Das Soll ist das tägliche Defizit, das nötig ist, um das Zielgewicht bis zum Zieldatum zu erreichen. Es wird aus dem Gewichtstrend berechnet und ändert sich daher mit ihm. Ohne Zielgewicht, Zieldatum oder nach Ablauf des Datums gibt es keine Linie. Die Auswertung zeigt das Ø Soll-Defizit.

**Wochenziel** (Heute): Mo bis So, Ist-Defizit gegen Soll mit Ampel (grün ab 90 %, gelb ab 60 %, sonst rot). Der laufende Tag zählt nicht.

**Alltagsfaktor-Abgleich** (Ziel): Vergleicht den Gewichtsverlauf der letzten 28 Tage mit dem erwarteten Verlauf und schlägt einen Alltagsfaktor vor. Nur ein Vorschlag mit Knopf „Übernehmen“, nichts passiert automatisch. Voraussetzung: mindestens 21 Tage Spanne, 6 Wiegungen, 14 erfasste Tage (70 %). Werte unter 1,0 oder über 2,0 gelten als unplausibel und werden nicht vorgeschlagen (meist fehlen dann Einträge).

**Top-Lebensmittel** (Auswertung): Pro Eintrag „Favorit“ (Durchschnittsportion) oder „Eintragen“ (heute, Quelle Schätzung).

**Telegram-Erinnerung** (Konto → Verbindungen): Ein Bot erinnert zur gewählten Uhrzeit, wenn bis dahin noch nichts gegessen wurde (höchstens einmal am Tag, innerhalb von 3 Stunden nach der Uhrzeit, ohne Gesundheitsdaten im Text). Einrichtung: bei @BotFather `/newbot`, Token als `TELEGRAM_BOT_TOKEN` in `.env`, neu starten. In der App „Mit Telegram verknüpfen“, im Bot auf Start tippen (Code gilt 15 Minuten, einmalig, nur im Privatchat). `/stop` im Chat oder „Trennen“ löst die Verknüpfung, ebenso wenn der Bot blockiert wird. Die App fragt Telegram per Long Polling ab (nur ausgehende Verbindungen, kein Webhook). Der Token taucht in keinem Log, keiner Antwort und keinem Fehlertext auf, Chat-IDs gehen nie an den Browser.

**Telegram-Tagesupdate** (Konto → Verbindungen, nach der Verknüpfung): Eine tägliche Zusammenfassung zur gewählten Uhrzeit, ohne KI aus festen Vorlagen und deinen Daten gebaut. Einstellbar sind Zeitraum („Gestern“, z. B. 07:30, oder „Heute bisher“, z. B. 21:00), Detailgrad („Nur Ampel“ oder „Mit Zahlen“), vier Bausteine (Kalorien und Budget, Makros, Wasser/Ballaststoffe/Training, Gewicht und Wochenziel) und ob auch ein Tag ohne Einträge gemeldet wird (Standard: nein). Ohne Uhrzeit ist das Update aus, der Standard-Detailgrad ist die Ampel, damit keine Gesundheitszahlen im Chat stehen, solange du das nicht wählst. Ampeln: Kalorien grün bis zum Budget, gelb bis 10 % darüber; Protein grün ab 90 %, gelb ab 70 % des Ziels; Wasser und Ballaststoffe grün ab 100 %, gelb ab 70 %. Der Text enthält nie Namen von Lebensmitteln oder Notizen. Höchstens eine Nachricht pro Tag innerhalb von 3 Stunden nach der Uhrzeit; bei einem Telegram-Fehler wird später erneut versucht. „Vorschau“ zeigt den Text, ohne zu senden. Erinnerung und Update sind unabhängig voneinander (eigene Uhrzeiten).

**Gesamtexport** (Konto): ZIP mit `export.json` und je einer CSV für Mahlzeiten, Aktivitäten, Gewicht, Wasser, Favoriten, Produkte und Audit. Ohne Passwort, Token-Werte, Sitzungen und Telegram-Verknüpfung; höchstens 5 Exporte pro Stunde.

## Tests und CI

```bash
npm ci
npm run build:vendor   # Scanner-Bündel (nur für den Barcode-Scanner im Browser nötig)
npm test        # 96 Tests, braucht Node ≥ 22.18 und eine PostgreSQL-Testdatenbank
```

Die Tests laufen mit leeren Wegwerf-Datenbanken. `test/core.test.ts` prüft Berechnungen, Mandantentrennung, Favoriten, Prognose, Passwörter, Tokens und Sitzungen. `test/api.test.ts` startet den echten Server und prüft Registrierung, Login-Sperre, Passwortwechsel und MCP. Bei jedem Push und Pull Request führt GitHub Actions (`.github/workflows/ci.yml`) die Tests aus, prüft die Abhängigkeiten mit `npm audit` und baut das Docker-Image samt Health-Check.

## Umzug von Version 0.3 (Bilanz)

Das Volume heißt jetzt `nutritrack-data` statt `bilanz-data`. Beim ersten Start mit der neuen Compose-Datei entsteht ein leeres Volume. Willst du vorhandene Daten behalten, kopiere sie vorher (Namen mit `docker volume ls` prüfen, sie beginnen mit dem Stack-Namen):

```bash
docker compose down
docker volume create nutritrack_nutritrack-data
docker run --rm -v nutritrack_bilanz-data:/from -v nutritrack_nutritrack-data:/to alpine sh -c "cp -a /from/. /to/"
docker compose up -d --build
```

## Backups

Die Datenbank liegt im Volume `nutritrack-data`, tägliche Kopien in `/data/backups`. Sichere dieses Volume zusätzlich extern und verschlüsselt, zum Beispiel:

```bash
docker compose cp app:/data/backups ./backups
```

## Bekannte Grenzen

- Anmeldung am MCP per Token im Header statt OAuth.
- Kein 2FA/Passkey, keine E-Mail-Bestätigung, kein Passwort-Reset per E-Mail.
- Export ist da, Löschung nur per Admin-Befehl. Für Gesundheitsdaten fremder Personen (DSGVO) sind Einwilligung, Löschfunktion und Datenschutzerklärung Pflicht, bevor du die App für Dritte öffnest.
- Favoriten und häufige Mahlzeiten sind Vorlagen für einen Portionswert. Gemischte Gerichte mit unterschiedlichen Mengen musst du beim Eintragen anpassen.
- Offline nur lesend (zuletzt geladene Daten, Tokens und Sitzungen werden nie zwischengespeichert).
- Das Defizit des laufenden Tages wird in der Tagesansicht angezeigt, fließt aber nicht in Kurve, Wochenwerte und Durchschnitte ein, weil es erst am Tagesende aussagekräftig ist.
- Docker-Build, Claude.ai-Anbindung und PWA-Installation auf Handys sind nicht in einer echten Umgebung getestet. Ebenso nicht auf einem echten iPhone getestet: Kamera im installierten Web-App-Symbol, Kurzbefehl-Automation, echte Open-Food-Facts-Antworten (Feldnamen laut Dokumentation, `fiber_100g` und `serving_quantity` nicht bestätigt).
- Textsuche: nur gegen einen simulierten Open-Food-Facts-Server getestet; Trefferqualität und echte Limits der Live-Suche sind unbestätigt. Der Wochen-Check erscheint nur in der Heute-Ansicht, nicht per Telegram.
- Barcode: UPC-E wird nicht gelesen. Daten aus Open Food Facts sind von der Community gepflegt und können falsch sein; die App warnt bei Unplausiblem.
- Telegram: nur gegen einen simulierten Telegram-Server getestet, nicht gegen die echte API. Eine Erinnerung pro Nutzer.
- Apple Health: nur Import, keine Rückrichtung (Mahlzeiten nach Health).


## Sicherheit: Anmeldeschutz und Proxy

- **Fehlversuche** werden vor dem Prüfen des Passworts gezählt, auch bei parallelen Anfragen. Gesperrt wird pro Konto und IP (10 Versuche in 15 Minuten), pro IP (30) und für das Konto insgesamt (100, gegen verteiltes Raten). Ein Angreifer sperrt damit nur seine eigene Adresse, nicht dich.
- **Hash-Last**: Passwort-Hashes laufen nacheinander und die Warteschlange ist auf 8 begrenzt (`HASH_QUEUE_MAX`). Bei Überlast antwortet der Server mit 503 statt zu verstopfen.
- **`TRUST_PROXY=1`** gehört in jede Installation hinter Caddy oder einem Tunnel. `X-Forwarded-For` zählt nur, wenn die Verbindung aus einem privaten Netz kommt. Der Server warnt im Log, wenn Proxy-Header ohne `TRUST_PROXY` ankommen oder wenn mit `TRUST_PROXY=1` Anfragen ohne Header eintreffen (Port dann vermutlich direkt offen).
- **Passwort ändern**: Das Formular widerruft auf Wunsch auch alle API-Tokens (Claude, Kurzbefehle müssen danach neu verbunden werden). Admin: `node src/admin.ts reset-password <email> --revoke-tokens`.
- **Offline-Cache**: Gespeicherte API-Antworten werden bei Abmelden, Login und abgelaufener Sitzung gelöscht.
