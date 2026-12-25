# Funktionen im Detail

Die Kurzanleitung steht in der [README](../README.md). Diese Seite beschreibt genau, wie die Funktionen rechnen und welche Grenzen sie haben.

## Berechnung

- Grundumsatz nach Mifflin-St Jeor aus dem Trendgewicht, mal Alltagsfaktor (ohne Training).
- Verbrauch = Grundumsatz × Alltagsfaktor + erfasstes Training. Defizit = Verbrauch − Aufnahme, nur für Tage mit Mahlzeiten.
- Gewichtstrend: exponentiell geglättet, damit Wasserschwankungen nicht dominieren.
- Zielplan: (Trendgewicht − Zielgewicht) × 7.700 kcal ÷ Tage bis zum Zieldatum. Das ist eine Näherung, kein medizinischer Rat. Warnungen erscheinen bei mehr als 1.000 kcal Defizit oder unter 1.200 kcal Ziel.
- Makroziele: Protein in g pro kg, Fett in % der Kalorien, Rest Kohlenhydrate.
- Prognose: Ø Defizit der letzten 14 abgeschlossenen Tage mit Mahlzeiten (mindestens 3), daraus Datum, an dem das Zielgewicht erreicht wird, und der Abstand zum Plan. Eine Schätzung, kein Versprechen.
- Wasser (Ziel einstellbar, Standard 2,5 l), Ballaststoffe (Ziel 30 g) und Zucker werden pro Tag summiert. Favoriten füllen im Eingabedialog die Werte vor, häufige Mahlzeiten ergeben sich aus den letzten 90 Tagen.

## Auswertung, Strichcode und Apple Health

**Auswertung** (Tab Verlauf, Ansicht „Bericht“): Woche (Mo bis So), Kalendermonat oder 90 Tage, jeweils mit Vorperiode und Differenz. Enthält Ø Kalorien und Makros, Erfassungsquote, Tage im Budget, Wasser- und Ballaststoffziel, Defizit, Training, Gewichtstrend, Top-Lebensmittel und Kalorien nach Tageszeit. Export als PDF und als CSV (Semikolon, Dezimalkomma, UTF-8 mit BOM für Excel; Zellen mit `=`, `+`, `-`, `@` am Anfang werden entschärft). Der laufende Tag zählt nicht in Durchschnitte und Defizit.

**Strichcode** (Eintrag hinzufügen, „Strichcode scannen“): Die Kamera liest EAN-13, EAN-8 und UPC-A (Prüfziffer wird geprüft, ein Code muss in zwei Bildern gleich erkannt werden). Safari/iOS hat keinen eingebauten `BarcodeDetector`, deshalb liegt ein selbst gehostetes ZXing-Bündel unter `public/vendor` (kein CDN). Produktdaten kommen aus eigenen Produkten, dem Cache (30 Tage, Fehlanzeige 1 Tag) oder Open Food Facts (ODbL, Daten: Open Food Facts). Unbekannte oder unvollständige Produkte legst du einmalig selbst an. Einträge tragen die Quelle `barcode` (Etikett „Etikett“) und die EAN in der Notiz.

**Apple Health**: Die Web-App kann HealthKit nicht lesen. Ein Kurzbefehl auf dem iPhone sendet Gewicht, einzelne Trainings und Wasser per POST an `/api/ingest/health` (Token vom Typ „Import“ aus Konto → Verbindungen, gilt nicht für `/mcp`). Wiederholte Importe sind sicher (Duplikate werden übersprungen, gelöschte oder zurückgenommene Einträge kommen nicht wieder). Die tägliche „Aktive Energie“ wird absichtlich nicht importiert, sie würde den Alltagsfaktor doppelt zählen. Ein Import ist ein Audit-Stapel und lässt sich zurücknehmen.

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
