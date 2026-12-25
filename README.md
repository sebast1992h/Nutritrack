# Nutritrack

![CI](https://github.com/sebast1992h/Nutritrack/actions/workflows/ci.yml/badge.svg)

**Dein Ernährungstagebuch zum Selbst-Hosten.** Kalorien, Nährwerte, Wasser, Gewicht und Fortschritt an einem Ort. Du trägst per Hand ein, suchst Lebensmittel, scannst Strichcodes oder schreibst einfach in den Chat: „Mittags zwei Spiegeleier und eine Scheibe Brot“. Deine Daten liegen auf deinem eigenen Server.

![Nutritrack: Heute, Eintragen, Verlauf und Wochenrückblick](docs/img/uebersicht.png)

*Alle Bilder in dieser Anleitung zeigen Beispieldaten.*

## Inhalt

- [Was Nutritrack kann](#was-nutritrack-kann)
- [Was du brauchst](#was-du-brauchst)
- [Installation zum Ausprobieren](#installation-zum-ausprobieren)
- [Die ersten Schritte in der App](#die-ersten-schritte-in-der-app)
- [So benutzt du die App](#so-benutzt-du-die-app)
- [Optional verbinden](#optional-verbinden)
- [Häufige Fragen](#häufige-fragen)
- [Datenschutz in Kürze](#datenschutz-in-kürze)
- [Weiterlesen](#weiterlesen)

## Was Nutritrack kann

- **Tagesbilanz**: Dein Kalorienbudget für heute, was schon gegessen ist, was übrig bleibt, dazu Protein, Kohlenhydrate, Fett, Wasser, Salz und mehr.
- **Schnell eintragen**: Suche, Strichcode, „Wie gestern“, Favoriten, Rezepte oder per Chat mit Assistent (auch mit Foto).
- **Fortschritt sehen**: Gewichtstrend, Defizit gegen Soll, Wochen- und Monatsberichte, ein Wochenrückblick mit Tipps und Meilensteine.
- **Ziel planen**: Zielgewicht und Datum festlegen, die App rechnet dein Tagesbudget und eine Prognose aus.
- **Alles rückgängig machbar**: Jede Änderung steht im Änderungsverlauf und lässt sich zurücknehmen.
- **Mehrere Personen**: Jeder hat ein eigenes Konto mit eigenen Daten.
- **Auf dem Handy wie eine App**: Als Web-App zum Home-Bildschirm hinzufügen (HTTPS nötig).

| Heute | Eintragen | Suchen |
|---|---|---|
| <img src="docs/img/heute.png" width="230" alt="Tagesbilanz mit Kalorienbudget, Makros und Wasser"> | <img src="docs/img/eintragen.png" width="230" alt="Dialog zum Eintragen mit Strichcode, Suche und Vorlagen"> | <img src="docs/img/suche.png" width="230" alt="Suchergebnisse für ein Lebensmittel"> |

| Verlauf | Bericht | Rückblick |
|---|---|---|
| <img src="docs/img/kurve.png" width="230" alt="Kurve mit Gewichtstrend, Defizit und Soll-Defizit"> | <img src="docs/img/bericht.png" width="230" alt="Wochenbericht mit Vergleich zur Vorwoche"> | <img src="docs/img/rueckblick.png" width="230" alt="Wochenrückblick: was gut lief und was haperte"> |

| Ziel | Fortschritt | Assistent |
|---|---|---|
| <img src="docs/img/ziel.png" width="230" alt="Profil und Ziel"> | <img src="docs/img/fortschritt.png" width="230" alt="Meilensteine und Körpermaße"> | <img src="docs/img/assistent.png" width="230" alt="Chat-Assistent mit Vorschlägen"> |

## Was du brauchst

- **Einen Rechner oder Server mit Docker.** Zum Ausprobieren reicht dein eigener Computer.
- **Eine Domain mit HTTPS**, wenn die App aus dem Internet erreichbar sein soll. Das ist nötig, damit du sie am Handy installieren kannst und damit Claude.ai sich verbinden kann. Der mitgelieferte Caddy besorgt das Zertifikat automatisch.
- *Optional:* einen **Anthropic-API-Schlüssel** für den Chat-Assistenten (Abrechnung nach Verbrauch, im Anthropic-Konto lässt sich ein Ausgabenlimit setzen). Ohne Schlüssel bleibt der Chat ausgeschaltet, alles andere funktioniert.

## Installation zum Ausprobieren

```bash
git clone https://github.com/sebast1992h/Nutritrack.git
cd Nutritrack
cp .env.example .env
```

1. Öffne `.env` und trage bei `POSTGRES_PASSWORD` ein Passwort ein. Eines erzeugst du mit `openssl rand -hex 24`.
2. Starte alles: `docker compose up -d --build`
3. Hole den Einrichtungscode für das erste Konto: `docker compose logs app | grep EINRICHTUNGSCODE`
4. Öffne <http://localhost:3000>, lege dein Konto an und gib den Einrichtungscode ein.

Fertig. Beim ersten Start bietet dir die App einen kurzen Rundgang an.

**Für den dauerhaften Betrieb im Internet** trägst du in `.env` deine `DOMAIN` und `PUBLIC_URL` ein und startest mit `docker compose --profile https up -d --build`. Alles Weitere (weitere Konten, Sicherheit, Sicherungen, Einstellungen) steht in [docs/betrieb.md](docs/betrieb.md).

## Die ersten Schritte in der App

Beim ersten Start fragt dich die App, ob du den Rundgang machen möchtest. Er dauert etwa zwei Minuten, ist freiwillig („Später“ genügt) und lässt sich jederzeit unter **Konto → Rundgang starten** wiederholen.

| 1. Willkommen | 2. Vier Fragen zu dir | 3. Dein Tagesbudget | 4. Rundgang über „Heute“ |
|---|---|---|---|
| <img src="docs/img/rundgang-willkommen.png" width="170" alt="Willkommensdialog"> | <img src="docs/img/rundgang-profil.png" width="170" alt="Erste Profilfrage"> | <img src="docs/img/rundgang-budget.png" width="170" alt="Berechnetes Tagesbudget"> | <img src="docs/img/rundgang-schritt1.png" width="170" alt="Markierung der Tagesbilanz"> |

Die vier Fragen sind Geschlecht und Geburtsjahr, Größe und aktuelles Gewicht, wie aktiv du im Alltag bist (ohne Sport) und dein Ziel. Daraus berechnet die App dein **Tagesbudget in Kalorien**. Das sind Schätzwerte und keine medizinische Beratung. Du kannst alles später unter **Ziel** ändern.

Danach trägst du deine erste Mahlzeit ein (Plus unten rechts). Schon nach wenigen Tagen füllen sich Kurven und Berichte.

## So benutzt du die App

Unten findest du fünf Bereiche: **Heute**, **Verlauf**, **Ziel**, **Änderungen** und **Konto**.

### Heute

<img src="docs/img/woche.png" width="230" align="right" alt="Wochenübersicht mit Defizit je Tag und Prognose">

- Oben wählst du den Tag in der **Wochenleiste**. Die Ringe zeigen, wie viel vom Budget schon verbraucht ist.
- Die große Zahl zeigt, wie viele Kalorien **übrig** sind (oder wie viele du **drüber** bist). Darunter stehen „gegessen“, „Budget inklusive Training“ und das **Defizit**.
- **Defizit** heißt: Verbrauch minus Aufnahme. Der laufende Tag zählt noch nicht in Durchschnitte, weil er erst abends aussagekräftig ist.
- Darunter: Protein, Kohlenhydrate und Fett gegen deine Tagesziele, **Wasser** mit den Tasten +250 und +500 ml und unter „Mehr Werte“ Salz, Zucker, Ballaststoffe und gesättigte Fette.
- Die Einträge des Tages sind nach **Frühstück, Mittagessen, Abendessen und Snacks** sortiert. Die Zuordnung folgt der Uhrzeit, du kannst sie beim Eintragen ändern.
- Weiter unten: Wochenziel, Wochenübersicht und die **Prognose**, wann du dein Zielgewicht erreichst.
- Ab und zu erscheint ein **Wochen-Check**: Passt dein Gewichtsverlauf nicht zu deinem angenommenen Verbrauch, schlägt die App einen anderen Alltagsfaktor vor. Es ändert sich nichts ohne dein „Übernehmen“.

### Eintragen

Tippe auf das **Plus**. Es gibt mehrere Wege, wähle den bequemsten:

| Weg | So geht es |
|---|---|
| **Suchen** | Tippe ein Lebensmittel ein. Die App zeigt zuerst deine Favoriten und eigenen Produkte, danach Treffer aus [Open Food Facts](https://world.openfoodfacts.org). |
| **Strichcode** | „Strichcode scannen“ liest die Verpackung mit der Kamera. Unbekannte Produkte legst du einmal selbst an. |
| **Wie gestern** | Übernimmt alle Mahlzeiten von gestern mit den Uhrzeiten. |
| **Vorlagen** | Mahlzeiten „um diese Uhrzeit“, Rezepte, Favoriten und häufig Gegessenes: antippen, Portion anpassen (×0,5, ×1,5 oder ×2), speichern. |
| **Von Hand** | Name und Kalorien reichen, alles andere ist optional (Nährwerte, Salz, Kategorie, Datum, Uhrzeit). |
| **Chat** | Schreib dem Assistenten, was du gegessen hast, oder schick ein Foto. Er schätzt die Werte, trägt sie ein und markiert sie als „Schätzung“. |

Einträge lassen sich antippen und ändern. Mit dem Stern speicherst du eine Mahlzeit als **Favorit**, mit ↻ trägst du sie jetzt noch einmal ein. Löschst du etwas, erscheint unten kurz ein Hinweis mit **Rückgängig**.

Eigene **Rezepte** (Zutaten mit Gramm und Portionen) und **Favoriten** verwaltest du über „Favoriten und Rezepte verwalten“ im Eintragsdialog.

### Verlauf

Vier Ansichten, oben umschaltbar:

- **Kurve**: Gewichtstrend, Defizit und Soll-Defizit für 7 Tage bis 1 Jahr. Unter „Weitere Kurven“ gibt es zusätzliche (Kalorien, Protein, Wasser und mehr). Die Skalen der ersten beiden Kurven stehen links und rechts. Tippst du ins Diagramm, siehst du die Werte des Tages.
- **Bericht**: Woche, Monat oder 90 Tage im Vergleich zum Zeitraum davor, als PDF und CSV exportierbar.
- **Rückblick**: Was in der Woche gut lief, wo es haperte und ein Tipp. Das sind feste Regeln, keine KI.
- **Fortschritt**: Meilensteine (zum Beispiel jedes volle Kilo) und Körpermaße wie Taille und Hüfte. Maße zeigen Fortschritt auch dann, wenn die Waage stockt.

### Ziel

Hier stellst du Größe, Alltagsaktivität, Zielgewicht und Zieldatum ein. Unter „Erweitert“ passt du Eiweiß, Fett, Wasser, Ballaststoffe und das Salzlimit an. Die App zeigt dir den **Plan** (Tagesbudget, nötiges Defizit) und prüft mit dem **Alltagsfaktor-Abgleich**, ob dein Verbrauch zu deinem Gewichtsverlauf passt.

### Änderungen

Jede Änderung an deinen Daten steht hier, auch die vom Assistenten oder aus einer Verbindung. Mit **Rückgängig** stellst du den Zustand davor wieder her.

### Konto

Export aller Daten (ZIP), Rundgang, Passwort ändern, angemeldete Geräte und, eingeklappt, die **Verbindungen**.

## Optional verbinden

Unter **Konto → Verbindungen** und in der Konfiguration (`.env`) schaltest du Erweiterungen ein. Jede ist freiwillig:

| Erweiterung | Was sie bringt | Einrichtung |
|---|---|---|
| **Chat-Assistent** | Eintragen per Text und Foto, Fragen zu deinem Tag | `ANTHROPIC_API_KEY` in `.env` eintragen und neu starten |
| **Claude.ai** | Von Claude aus eintragen und abfragen | Token unter Verbindungen erstellen, in Claude als Connector eintragen (HTTPS nötig), siehe [docs/betrieb.md](docs/betrieb.md#claudeai-verbinden) |
| **Apple Health** | Gewicht, Trainings und Wasser per Kurzbefehl übernehmen | Import-Token unter Verbindungen, Anleitung dort |
| **Telegram** | Erinnerung und tägliche Zusammenfassung | Bot bei @BotFather anlegen, `TELEGRAM_BOT_TOKEN` in `.env`, dann in der App verknüpfen |
| **Produktsuche und Strichcode** | Nährwerte aus Open Food Facts | `OFF_CONTACT` (deine Kontakt-E-Mail) in `.env` eintragen |

## Häufige Fragen

**Wie genau sind die Werte?** Eigene Eingaben sind so genau, wie du sie machst. Werte vom Assistenten sind Schätzungen und tragen das Etikett „Schätzung“, Werte aus der Produktdatenbank das Etikett „Etikett“. Open Food Facts wird von einer Community gepflegt, die App warnt bei unplausiblen Angaben.

**Ich habe mein Passwort vergessen.** Es gibt keinen E-Mail-Reset. Wer die App betreibt, setzt es zurück: `docker compose exec app node src/admin.ts reset-password <email>`.

**Wie bekommen andere Personen ein Konto?** Der Betreiber legt es mit `docker compose exec app node src/admin.ts create-user <email>` an, oder du erlaubst die Registrierung mit Einladungscode (`REGISTRATION=invite`).

**Ich habe aus Versehen etwas gelöscht.** Direkt nach dem Löschen bietet ein Hinweis unten „Rückgängig“ an. Später findest du die Aktion unter **Änderungen**.

**Warum zeigt „Heute“ ein anderes Defizit als gestern?** Der laufende Tag ist noch nicht abgeschlossen. Sein Defizit sinkt mit jeder Mahlzeit und zählt erst ab dem nächsten Tag in Kurven und Durchschnitte.

**Der Chat-Button fehlt.** Der Assistent ist nur sichtbar, wenn der Betreiber einen `ANTHROPIC_API_KEY` eingetragen hat.

**Die Produktsuche meldet, dass sie nicht eingerichtet ist.** Der Betreiber muss `OFF_CONTACT` setzen. Eigene Produkte und Favoriten funktionieren auch ohne.

**Wie nehme ich meine Daten mit?** Unter **Konto → Alle Daten exportieren** bekommst du ein ZIP mit allen Einträgen als JSON und CSV. Passwörter und Tokens sind nicht enthalten.

**Ist das ein Medizinprodukt?** Nein. Kalorien- und Defizitwerte sind Näherungen (7.700 kcal je kg Körpergewicht) und ersetzen keine medizinische oder ernährungsberaterische Beratung. Die App warnt bei sehr hohem Defizit oder sehr niedrigem Ziel.

## Datenschutz in Kürze

- Alle Daten liegen in der PostgreSQL-Datenbank auf deinem Server. Es gibt keine Werbung und kein Tracking, Schriften werden selbst ausgeliefert.
- Externe Dienste werden nur kontaktiert, wenn du sie einschaltest: Open Food Facts bei Suche und Strichcode (der Suchbegriff bzw. Code), Anthropic beim Chat (deine Nachricht, Fotos nur für diese eine Anfrage und ohne Speicherung), Telegram bei Erinnerungen.
- Passwörter werden mit scrypt gespeichert. Konto, Sitzungen, Tokens und Schutzmaßnahmen sind in [docs/betrieb.md](docs/betrieb.md#sicherheit) beschrieben.
- Wenn du die App für andere Personen öffnest, sind das Gesundheitsdaten. Dann brauchst du Einwilligung, Löschmöglichkeit und eine Datenschutzerklärung (siehe [Bekannte Grenzen](docs/entwicklung.md#bekannte-grenzen)).

## Weiterlesen

| Dokument | Für wen | Inhalt |
|---|---|---|
| [docs/betrieb.md](docs/betrieb.md) | Betreiber | Installation, `.env`-Einstellungen, Konten, Sicherheit, Datenbank, Sicherungen, Umzug |
| [docs/funktionen.md](docs/funktionen.md) | Neugierige | Wie genau gerechnet wird, Regeln hinter Rückblick, Ampeln und Wochen-Check, Strichcode, Apple Health, Telegram |
| [docs/entwicklung.md](docs/entwicklung.md) | Entwickler | Aufbau des Codes, MCP-Werkzeuge, Tests und CI, bekannte Grenzen |
