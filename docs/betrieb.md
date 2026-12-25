# Betrieb: Installation, Konfiguration, Sicherheit

Diese Seite ist für alle, die Nutritrack auf einem eigenen Rechner oder Server betreiben. Die Bedienung der App steht in der [README](../README.md), Details zu den Funktionen in [funktionen.md](funktionen.md).

## Installation im Überblick

```bash
git clone https://github.com/sebast1992h/Nutritrack.git && cd Nutritrack
cp .env.example .env        # POSTGRES_PASSWORD setzen, bei Internetbetrieb DOMAIN und PUBLIC_URL
docker compose --profile https up -d --build     # mit HTTPS (Caddy); lokal ohne --profile https
docker compose logs app | grep EINRICHTUNGSCODE
```

1. Rufe `https://deine-domain` auf (lokal: http://localhost:3000). Bei leerer Datenbank erscheint die Einrichtung. Den Einrichtungscode findest du im Server-Log (oder du setzt `INVITE_CODE`).
2. Danach ist die Registrierung geschlossen. Weitere Konten legst du per Admin-Befehl an (siehe unten) oder du stellst `REGISTRATION=invite` mit `INVITE_CODE` ein.
3. Ohne eigenen Reverse Proxy startet das Profil `https` Caddy mit automatischem Zertifikat (Ports 80/443, DNS-Eintrag auf den Server nötig). Alternativ zeigt ein Tunnel auf `http://localhost:3000`, dann `TRUST_PROXY=1` setzen.
4. Ohne Docker: Node ≥ 22.18, eine erreichbare PostgreSQL-Datenbank (`DATABASE_URL`), `npm ci`, `npm run build:vendor`, `npm start` (oder `npm run dev`).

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

## Sicherheit: Anmeldeschutz und Proxy

- **Fehlversuche** werden vor dem Prüfen des Passworts gezählt, auch bei parallelen Anfragen. Gesperrt wird pro Konto und IP (10 Versuche in 15 Minuten), pro IP (30) und für das Konto insgesamt (100, gegen verteiltes Raten). Ein Angreifer sperrt damit nur seine eigene Adresse, nicht dich.
- **Hash-Last**: Passwort-Hashes laufen nacheinander und die Warteschlange ist auf 8 begrenzt (`HASH_QUEUE_MAX`). Bei Überlast antwortet der Server mit 503 statt zu verstopfen.
- **`TRUST_PROXY=1`** gehört in jede Installation hinter Caddy oder einem Tunnel. `X-Forwarded-For` zählt nur, wenn die Verbindung aus einem privaten Netz kommt. Der Server warnt im Log, wenn Proxy-Header ohne `TRUST_PROXY` ankommen oder wenn mit `TRUST_PROXY=1` Anfragen ohne Header eintreffen (Port dann vermutlich direkt offen).
- **Passwort ändern**: Das Formular widerruft auf Wunsch auch alle API-Tokens (Claude, Kurzbefehle müssen danach neu verbunden werden). Admin: `node src/admin.ts reset-password <email> --revoke-tokens`.
- **Offline-Cache**: Gespeicherte API-Antworten werden bei Abmelden, Login und abgelaufener Sitzung gelöscht.

## Audit-Trail

Nutritrack erfasst Datenänderungen in der PWA und über MCP/Claude in einer unveränderlichen PostgreSQL-Historie. Mahlzeiten, Aktivitäten, Gewichte, Wasser, Favoriten und Profil-/Zieländerungen enthalten vorherigen und neuen Zustand.

Im Tab „Änderungen“ (Audit-Trail) können aktive Aktionen einzeln rückgängig gemacht werden. Mehrere Änderungen eines MCP-Requests gehören zu derselben Batch-ID. Konflikte werden erkannt, wenn ein Eintrag nach seiner Erfassung verändert oder gelöscht wurde.

## PostgreSQL

Nutritrack verwendet PostgreSQL als Datenbank. Beim `docker compose up` werden Datenbank und Schema automatisch gestartet bzw. angelegt.

Die Daten liegen im Docker-Volume `postgres-data`. Zusätzlich dient `nutritrack-data` weiterhin für Daten unter `/data` und lokale Dateien.

Die Zugangsdaten stehen in `.env` (`POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`). **`POSTGRES_PASSWORD` ist Pflicht**: ohne Wert startet der Stack nicht (Vorschlag: `openssl rand -hex 24`). Das Passwort steckt im Datenbank-Volume. Bei einer bestehenden Installation mit dem früheren Standard `nutritrack` trägst du deshalb zuerst genau dieses Passwort ein. Zum Ändern: `docker compose exec postgres psql -U nutritrack -c "ALTER USER nutritrack PASSWORD 'neu'"` und danach denselben Wert in `.env` setzen.

## Backups

Nutritrack legt **keine eigenen Sicherungen** an. Die Daten liegen in PostgreSQL im Docker-Volume `postgres-data`. Eine Sicherung erstellst du zum Beispiel so (nicht in jeder Umgebung ausprobiert, bitte einmal testweise wiederherstellen):

```bash
docker compose exec -T postgres pg_dump -U nutritrack nutritrack | gzip > nutritrack-$(date +%F).sql.gz
# Wiederherstellen in eine leere Datenbank:
gunzip -c nutritrack-2026-12-25.sql.gz | docker compose exec -T postgres psql -U nutritrack nutritrack
```

Benutzername und Datenbankname stehen in `.env` (`POSTGRES_USER`, `POSTGRES_DB`). Lege die Sicherungen zusätzlich extern und verschlüsselt ab. Jeder Nutzer kann außerdem unter Konto seine eigenen Daten als ZIP exportieren.

## Umzug von Version 0.3 (Bilanz)

Das Volume heißt jetzt `nutritrack-data` statt `bilanz-data`. Beim ersten Start mit der neuen Compose-Datei entsteht ein leeres Volume. Willst du vorhandene Daten behalten, kopiere sie vorher (Namen mit `docker volume ls` prüfen, sie beginnen mit dem Stack-Namen):

```bash
docker compose down
docker volume create nutritrack_nutritrack-data
docker run --rm -v nutritrack_bilanz-data:/from -v nutritrack_nutritrack-data:/to alpine sh -c "cp -a /from/. /to/"
docker compose up -d --build
```
