# Bilanz

Selbst gehostete PWA für Ernährung, Aktivität und Gewicht. Eingabe per Chat über MCP (Claude.ai), Auswertung in der App: Wochenansicht mit Tagesringen, Tagesbalken und Trendkurve, Kalorienbudget, Defizit, Makros, Zielplanung und ein Diagramm mit wählbaren Kurven. Heller, freundlicher Look. Mehrbenutzerfähig mit Login.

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

## Konten verwalten (ohne E-Mail-Versand)

```bash
docker compose exec app node src/admin.ts list-users
docker compose exec app node src/admin.ts create-user <email>       # gibt ein Start-Passwort aus
docker compose exec app node src/admin.ts reset-password <email>    # neues Passwort, beendet alle Sitzungen
docker compose exec app node src/admin.ts delete-user <email> --yes # löscht Konto und alle Daten
```

Nutzer ändern ihr Passwort selbst im Tab „Verbinden“. Ein Passwort-Reset per E-Mail gibt es nicht, dafür bräuchte es einen Mailserver.

## Claude.ai verbinden

Claude verbindet sich aus der Anthropic-Cloud, der Server muss also per HTTPS aus dem Internet erreichbar sein.

1. In der App: Tab „Verbinden“, Token mit Gültigkeit (30 Tage, 90 Tage oder 1 Jahr) erstellen und kopieren. Er wird nur einmal angezeigt.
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

## MCP-Tools

| Tool | Zweck |
|---|---|
| `log_meal` | Mehrere Lebensmittel auf einmal, mit kcal und Makros (`source`: `llm_estimate` oder `user_exact`) |
| `log_activity` | Aktivität mit verbrannten kcal |
| `log_weight` | Gewicht |
| `get_day_summary` | Tagesbilanz mit allen Einträgen und IDs |
| `get_progress` | Trend, Ø-Defizit 7 Tage, Zielplan, fehlende Profilfelder |
| `set_goal` | Zielgewicht/-datum und Profil |
| `update_entry` / `delete_entry` | Korrigieren und Löschen per ID |

## Berechnung

- Grundumsatz nach Mifflin-St Jeor aus dem Trendgewicht, mal Alltagsfaktor (ohne Training).
- Verbrauch = Grundumsatz × Alltagsfaktor + erfasstes Training. Defizit = Verbrauch − Aufnahme, nur für Tage mit Mahlzeiten.
- Gewichtstrend: exponentiell geglättet, damit Wasserschwankungen nicht dominieren.
- Zielplan: (Trendgewicht − Zielgewicht) × 7.700 kcal ÷ Tage bis zum Zieldatum. Das ist eine Näherung, kein medizinischer Rat. Warnungen erscheinen bei mehr als 1.000 kcal Defizit oder unter 1.200 kcal Ziel.
- Makroziele: Protein in g pro kg, Fett in % der Kalorien, Rest Kohlenhydrate.

## Aufbau

```
src/db.ts      SQLite-Schema, Migration, tägliches Backup (VACUUM INTO, 14 Stück, /data/backups)
src/auth.ts    Passwort-Hashing, Sitzungen, Tokens, Rate-Limits, Registrierungsregeln
src/core.ts    Validierung, Einträge, Berechnungen (gemeinsam für API und MCP)
src/mcp.ts     MCP-Server (Streamable HTTP, zustandslos, pro Token an einen Nutzer gebunden)
src/index.ts   HTTP-Server: REST-API, Login, Konto, statische PWA
src/admin.ts   Kommandozeile für Konten
public/        PWA ohne Build-Schritt (Vanilla JS, SVG-Diagramm, Service Worker)
```

Node führt die TypeScript-Dateien direkt aus (Type Stripping), es gibt keinen Build-Schritt. Datenbanken aus Version 0.1 werden beim Start automatisch migriert.

## Backups

Die Datenbank liegt im Volume `bilanz-data`, tägliche Kopien in `/data/backups`. Sichere dieses Volume zusätzlich extern und verschlüsselt, zum Beispiel:

```bash
docker compose cp app:/data/backups ./backups
```

## Bekannte Grenzen

- SQLite statt Postgres, Anmeldung am MCP per Token im Header statt OAuth.
- Kein 2FA/Passkey, keine E-Mail-Bestätigung, kein Passwort-Reset per E-Mail.
- Kein Datenexport für Nutzer (Löschung nur per Admin-Befehl). Für Gesundheitsdaten fremder Personen (DSGVO) sind Export, Einwilligung und Datenschutzerklärung Pflicht, bevor du die App für Dritte öffnest.
- Offline nur lesend (zuletzt geladene Daten, Tokens und Sitzungen werden nie zwischengespeichert).
- Das Defizit des laufenden Tages wird in der Tagesansicht angezeigt, fließt aber nicht in Kurve, Wochenwerte und Durchschnitte ein, weil es erst am Tagesende aussagekräftig ist.
- Docker-Build, Claude.ai-Anbindung und PWA-Installation auf Handys sind nicht in einer echten Umgebung getestet.
