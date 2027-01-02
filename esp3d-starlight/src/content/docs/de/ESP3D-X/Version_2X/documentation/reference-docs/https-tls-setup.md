---
title: "HTTPS-/TLS-Einrichtung — selbstsigniertes Zertifikat"
---

> Gilt für: ESP32-S3 + PSRAM-Builds mit `HTTPS_SERVICE=ON`
> Zuletzt aktualisiert: 2026-04-16

---

## Übersicht

Wenn `HTTPS_SERVICE=ON` ist, sucht der HTTP-Dienst beim Start nach einem Zertifikat
und einem privaten Schlüssel auf LittleFS:

```
/fs/cert/server.crt   ← PEM certificate (self-signed, or CA-signed)
/fs/cert/server.key   ← PEM private key (unencrypted)
```

- **Dateien gefunden** → Der Server startet im HTTPS-Modus. WebSocket-Endpunkte (`/ws`,
  `/wsdata`) werden automatisch zu `wss://` — keine zusätzliche Konfiguration erforderlich.
- **Dateien fehlen** → Der Server greift auf reines HTTP zurück, damit Sie das Zertifikat
  über WebDAV oder den WebUI-Dateimanager hochladen und danach neu starten können.

---

## Voraussetzungen

Installieren Sie **OpenSSL** (auf jeder Plattform):

| Plattform | Installation |
|----------|---------|
| Windows | [Win64 OpenSSL](https://slproweb.com/products/Win32OpenSSL.html) oder `winget install ShiningLight.OpenSSL` |
| macOS | `brew install openssl` (auf den meisten Systemen bereits vorhanden) |
| Linux | `sudo apt install openssl` |

Überprüfen: `openssl version` → sollte `OpenSSL 3.x.x …` ausgeben

---

## Schritt 1 — Erzeugen des privaten Schlüssels

```bash
openssl genrsa -out server.key 2048
```

- RSA mit 2048 Bit — kompatibel mit allen Browsern und den mbedTLS-Standardwerten von ESP-IDF.
- Der Schlüssel ist **unverschlüsselt** (keine `-aes256`-Passphrase). mbedTLS auf dem ESP32
  kann zur Laufzeit nicht nach einer Passphrase fragen.

**ECDSA-Alternative** (kleiner, schnellerer Handshake, spart ~4 KB Krypto-Zwischenspeicher):

```bash
openssl ecparam -name prime256v1 -genkey -noout -out server.key
```

---

## Schritt 2 — Erzeugen des selbstsignierten Zertifikats

```bash
openssl req -new -x509 \
  -key server.key \
  -out server.crt \
  -days 3650 \
  -subj "/CN=esp32pendant" \
  -addext "subjectAltName=IP:192.168.1.x,DNS:esp32pendant.local"
```

Ersetzen Sie `192.168.1.x` durch die statische IP des Handbediengeräts (oder die IP, die es
üblicherweise von Ihrem Router erhält) und `esp32pendant.local` durch seinen mDNS-Hostnamen.

`-days 3650` = 10 Jahre. Browser warnen beim Ablauf, verweigern die Verbindung aber nicht
(der Benutzer klickt einmal pro Browser auf "Accept risk").

### Was in `-subj` und `subjectAltName` einzutragen ist

| Feld | Wert | Warum |
|-------|-------|-----|
| `CN` | beliebige Bezeichnung (z. B. `esp32pendant`) | Wird im Zertifikatsdialog des Browsers angezeigt |
| `IP:…` | LAN-IP des Handbediengeräts | Chrome/Firefox erfordern SAN für IP-Zugriff |
| `DNS:…` | mDNS-Name des Handbediengeräts | Ermöglicht `https://esp32pendant.local/` |

Wenn Sie die IP nicht im Voraus kennen, lassen Sie `IP:` weg und verwenden Sie nur den
DNS-Namen oder einen Platzhalter: `DNS:*.local` (von den meisten LAN-Browsern akzeptiert).

### Schneller One-Liner (ohne SAN — nur zum Testen)

```bash
openssl req -new -x509 -key server.key -out server.crt -days 3650 \
  -subj "/CN=esp32pendant"
```

Browser zeigen ohne SAN eine Warnung, aber die Verbindung ist trotzdem verschlüsselt.

---

## Schritt 3 — Überprüfen der Dateien

```bash
# Check the certificate
openssl x509 -in server.crt -noout -text | grep -E "Subject|Not After|Alt"

# Check the key matches the certificate
openssl x509 -noout -modulus -in server.crt | openssl md5
openssl rsa  -noout -modulus -in server.key | openssl md5
# Both lines must print the same MD5 hash.
# For ECDSA keys use: openssl ec -noout -pubout -in server.key | openssl md5
```

Erwartete Ausgabe (RSA-Beispiel):

```
        Subject: CN=esp32pendant
        Not After : Apr 15 2036 ...
            IP Address:192.168.1.42, DNS:esp32pendant.local
(stdin)= a3f2c1...   ← same on both lines
(stdin)= a3f2c1...
```

---

## Schritt 4 — Hochladen der Dateien auf das Handbediengerät

Das Handbediengerät muss laufen (HTTPS_SERVICE=ON, noch kein Zertifikat → HTTP-Fallback).

### Option A — WebDAV (empfohlen)

Binden Sie den WebDAV-Share des Handbediengeräts in Ihrem Dateimanager ein oder verwenden
Sie `cadaver` / WinSCP:

```
http://<pendant-ip>/webdav/
```

Erstellen Sie das Verzeichnis `/cert/` und laden Sie beide Dateien hoch:

```
/cert/server.crt
/cert/server.key
```

### Option B — WebUI-Dateimanager

Öffnen Sie `http://<pendant-ip>/` in einem Browser, navigieren Sie zum Abschnitt **Files**,
erstellen Sie das Verzeichnis `/cert/` und laden Sie `server.crt` und danach `server.key` hoch.

### Option C — curl

```bash
# Create /cert/ directory first (WebDAV MKCOL)
curl -X MKCOL http://<pendant-ip>/webdav/cert/

# Upload certificate
curl -T server.crt http://<pendant-ip>/webdav/cert/server.crt

# Upload private key
curl -T server.key http://<pendant-ip>/webdav/cert/server.key
```

---

## Schritt 5 — Neustart

Starten Sie das Handbediengerät nach dem Hochladen neu (Ausschalten/Einschalten oder Befehl
`[ESP444]`).

Beim nächsten Start führt der HTTP-Dienst:
1. Liest `/fs/cert/server.crt` und `/fs/cert/server.key` in PSRAM-Puffer.
2. Ruft `httpd_ssl_start()` auf — der Server läuft auf `https://<ip>:<port>/`.
3. Loggt: `TLS cert loaded: cert=NNN B  key=NNN B`

Im Boot-Log sollte stehen:

```
I: Starting HTTPS server on port: '80'
I: TLS cert loaded: cert=1423 B  key=1702 B
```

(Port 80 ist die Standardeinstellung für den HTTP-Port; HTTPS kann auf jedem Port laufen.)

---

## Vertrauen des Browsers

Selbstsignierte Zertifikate werden von Browsern standardmäßig nicht vertraut.
Optionen für die LAN-Nutzung:

### Zertifikat dauerhaft vertrauen (empfohlen für die tägliche Nutzung)

Importieren Sie `server.crt` in den vertrauenswürdigen Zertifikatspeicher des Browsers /
Betriebssystems:

| Plattform | Schritte |
|----------|-------|
| **Windows** | Doppelklick auf `server.crt` → Install → **Local Machine** → **Trusted Root Certification Authorities** |
| **macOS** | `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain server.crt` |
| **Linux (Chrome/Chromium)** | Settings → Privacy → Manage certificates → Authorities → Import |
| **Firefox** | `about:config` → `security.enterprise_roots.enabled = true`, dann Import in den Betriebssystem-Speicher (siehe oben) |
| **Android** | Settings → Security → Install certificate → CA certificate |

### Einmalige Ausnahme

Rufen Sie `https://<pendant-ip>/` auf und klicken Sie auf **Advanced** → **Proceed anyway**.
Die Ausnahme bleibt pro Browser-Profil bestehen. Für gelegentlichen Zugriff ausreichend.

### Warnung "Not secure" und Brotli-Komprimierung

Auch wenn der Browser das Vorhängeschloss **"Not secure"** anzeigt (nicht vertrautes
selbstsigniertes Zertifikat), ist die Verbindung weiterhin **verschlüsseltes HTTPS**.
Zwei praktische Konsequenzen:

| Funktion | Verhalten |
|---------|-----------|
| **Brotli** (`index.html.br`) | Wird korrekt ausgeliefert — der Browser sendet `Accept-Encoding: br` bei jeder HTTPS-Verbindung, ob vertraut oder nicht. |
| **HSTS-/CSP-Upgrade** | Wird angewendet — die Header `upgrade-insecure-requests` und `Strict-Transport-Security` werden unabhängig vom Zertifikatsvertrauen gesendet. |
| **WebSocket (`wss://`)** | Funktioniert — dieselbe TLS-Sitzung umfasst die WebSocket-Upgrades. |

Die Bezeichnung "not secure" bedeutet, dass der Browser die **Identität des Servers nicht
überprüfen** kann (keine vertrauenswürdige CA-Kette). Es bedeutet **nicht**, dass die Daten
unverschlüsselt sind.

Die Auslieferung von Brotli erfordert:
- `HTTPS_SERVICE=ON` im Build
- Eine `.br`-Datei auf LittleFS, neben oder anstelle des `.gz`-Gegenstücks
  (z. B. `/fs/index.html.br`)
- Der Server läuft im HTTPS-Modus (Zertifikat + Schlüssel beim Start vorhanden)

Beim reinen HTTP-Fallback (kein Zertifikat) liefert der Server `.gz` oder die rohe Datei aus;
`.br`-Dateien im Dateisystem werden ignoriert.

---

## Zertifikat erneuern oder ersetzen

1. Erzeugen Sie ein neues Paar `server.crt` / `server.key` (Schritte 1–2).
2. Hochladen über WebDAV oder WebUI (das Handbediengerät läuft im HTTP-Fallback, wenn das
   alte Zertifikat gelöscht wurde, oder in HTTPS, wenn das alte Zertifikat noch gültig ist).
3. Neustart.

Um den HTTP-Fallback zu erzwingen (z. B. um nach Zertifikatsablauf über HTTP zu ersetzen):
- Löschen Sie `/fs/cert/server.crt` **oder** `/fs/cert/server.key` im WebUI-Dateimanager.
- Neustart → Das Handbediengerät startet im HTTP-Fallback-Modus.
- Neues Paar hochladen, erneut neu starten.

---

## Fehlerbehebung

| Symptom | Ursache | Abhilfe |
|---------|-------|-----|
| Handbediengerät startet nach dem Zertifikat-Upload in HTTP | Datei fehlt oder falscher Pfad | Genaue Pfade prüfen: `/cert/server.crt` und `/cert/server.key` (ohne vorangestelltes `/fs/`) in der WebUI; LittleFS fügt das `/fs`-Präfix intern hinzu |
| Boot-Log: `No TLS cert/key at /fs/cert/server.crt` | Dateien auf LittleFS nicht gefunden | Erneut hochladen, mit der WebUI-Dateiliste überprüfen |
| Boot-Log: `Failed to allocate cert/key buffers` | PSRAM nicht initialisiert | `CONFIG_SPIRAM=y` in sdkconfig prüfen |
| Browser: `ERR_CERT_COMMON_NAME_INVALID` | SAN fehlt oder falsche IP/DNS | Zertifikat mit korrektem `subjectAltName` neu erzeugen |
| Browser: `ERR_CERT_AUTHORITY_INVALID` | Selbstsigniert nicht vertraut | Zertifikat in den Vertrauensspeicher des Betriebssystems/Browsers importieren (siehe oben) |
| `openssl … modulus` MD5-Abweichung | Schlüssel passt nicht zum Zertifikat | Beide Dateien gemeinsam neu erzeugen |
| WebDAV-Upload schlägt mit 401 fehl | Authentifizierung aktiviert | Zugangsdaten angeben: `curl -u admin:password -T …` |

---

## Sicherheitshinweise

- Der private Schlüssel (`server.key`) gewährt Zugriff zum Entschlüsseln des gesamten
  TLS-Traffics. Bewahren Sie ihn geheim auf — geben Sie ihn nicht außerhalb Ihres LAN weiter.
- LittleFS auf dem Flash-Speicher ist nicht verschlüsselt. Bei einem LAN-Handbediengerät ist
  das akzeptabel; physischer Zugriff auf das Board gewährt bereits vollen Flash-Zugriff.
- Für höhere Sicherheit verwenden Sie ein CA-signiertes Zertifikat (z. B. Let's Encrypt mit
  einer lokalen DNS-Challenge) und setzen Sie eine kurze Gültigkeitsdauer.
- Verwenden Sie denselben Schlüssel nicht für mehrere Geräte.

---

---

## CNC-WebSocket-Client über `wss://` (Phase 2)

Wenn der CNC-Controller (FluidNC, grblHAL…) TLS an seinem WebSocket-Endpunkt aktiviert hat,
stellen Sie der CNC-Adresse im Handbediengerät das Präfix `wss://` voran.

### Aktivierung

Setzen Sie im Handbediengerät-WebUI oder mit dem Befehl `[ESP410]` das Feld
**CNC server address** auf:

```
wss://192.168.1.42
```

anstelle des reinen:

```
192.168.1.42
```

Das Handbediengerät erkennt das Präfix `wss://` beim Start, entfernt es und aktiviert TLS für
die ausgehende `esp_websocket_client`-Verbindung. Das Präfix `ws://` wird ebenfalls akzeptiert
(explizites reines WebSocket). Jeder Wert ohne Präfix verwendet standardmäßig `ws://`.

### TLS-Überprüfungsrichtlinie für die CNC-Verbindung

Das Zertifikat auf der CNC-Seite wird **nicht überprüft** (keine CA-Zertifikat-Prüfung,
`skip_cert_common_name_check = true`). Dies ist für die LAN-Nutzung beabsichtigt:

- Der CNC-Controller hat typischerweise ein selbstsigniertes Zertifikat ohne passende CA.
- Ziel ist die **Verschlüsselung des CNC-Traffics**, nicht die gegenseitige Authentifizierung.
- Für strengere Setups binden Sie das CA-Zertifikat des CNC-Controllers ein und setzen Sie
  `cfg.cert_pem` in `esp3d_websocket_client.cpp`.

### Unabhängig von `HTTPS_SERVICE`

Der `wss://`-CNC-Client funktioniert unabhängig davon, ob der eigene HTTP-Server des
Handbediengeräts HTTPS oder reines HTTP verwendet. Die beiden TLS-Kontexte sind vollständig
getrennt.

---

## Siehe auch

- [features.md §9.1](features-matrix.md) — HTTPS-Speicheranalyse und PSRAM-Anforderung
- [feature_resource_matrix.md](feature-resource-matrix.md) — Koexistence von WiFi / HTTPS
- [esp32_memory_constraints.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — Regeln zur PSRAM-Zuweisung
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — WebSocket-Testtools
