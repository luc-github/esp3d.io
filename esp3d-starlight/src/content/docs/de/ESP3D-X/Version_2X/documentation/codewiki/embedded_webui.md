---
title: "embedded_webui"
---

# embedded_webui

## Übersicht

Das **embedded_webui**-Modul (`embedded/`) ist die minimale integrierte Webseite, die direkt aus dem ESP32-Flash vom [http_service](http_service.md) bereitgestellt wird. Es bietet eine Fallback-Benutzeroberfläche ohne Installation — Terminal-Konsole, Datei-Browser und Firmware-/Ressourcen-Update — wenn das vollständige ESP3D-WEBUI-3.0-Paket auf dem Gerät nicht installiert ist.

Es ist ein einfaches JavaScript-/Webpack-Projekt (ohne Framework), das bewusst sehr klein gehalten wird: Der Produktionsbuild erzeugt **eine einzige gegzippte `index.html`**, die **unter 15 KB** bleiben muss, **vollständig offline** funktioniert und **keine externen Assets** lädt. Aktuelle Seitenversion: `3.0.0.a6`.

> **Übergeordnetes Modul:** [Network_&_Web_Services](Network_and_Web_Services.md) — die Seite wird vom HTTP-Server der Firmware aus `main/embedded/index.html.gz` bereitgestellt und nutzt dessen REST-/WebSocket-Endpunkte.

---

## Architekturübersicht

```mermaid
flowchart LR
    subgraph Browser["Browser"]
        PAGE["index.html + index.js\n(monolithisches Bundle)"]
    end

    subgraph Firmware["ESP32-Firmware"]
        HTTP["http_service\nHTTP-Server"]
        CMD["esp3d_commands\n[ESP800] / /command"]
        FS["filesystem\nFlash-FS / SD"]
        UPD["update_service\nOTA + ui_resources"]
        WSS["websocket_server\n/ws-Endpunkt"]
        AUTH["authentication\n/login"]
    end

    PAGE -->|"GET /command?cmd=[ESP800]"| CMD
    PAGE -->|"GET/POST /files · /sdfiles"| FS
    PAGE -->|"POST /updatefw"| UPD
    PAGE -->|"ws://host/ws (asynchron)"| WSS
    PAGE -->|"POST /login"| AUTH
    HTTP -->|"liefert index.html.gz aus"| PAGE
```

---

## Quellcode-Struktur

| Pfad | Rolle |
|------|------|
| `embedded/src/index.html` | HTML-Gerüst — Panels, Login-Modal, Element-IDs, die vom JS verwendet werden |
| `embedded/src/index.js` | **Das gesamte Laufzeitverhalten** (987 Zeilen, mit webpack gebündelt) |
| `embedded/src/menu.js` | Externe Links im oberen Menü (Firmware-Repo, WebUI-Repo, Wiki) |
| `embedded/src/style.css` | Styles, beim Build extrahiert und inline eingebettet |
| `embedded/config/webpack.prod.js` | Produktions-Build → eine einzige inline HTML-Datei → `dist/index.html.gz` |
| `embedded/config/webpack.dev.js` | Konfiguration des Dev-Servers (`npm run dev`) |
| `embedded/config/server.js` | Lokales Dev-Backend (express + express-ws, simuliert die Firmware-API) |
| `embedded/config/buildassets.js` | Nach dem Build: komprimiert das Favicon mit gzip und kopiert `index.html.gz` nach `main/embedded/` |
| `embedded/tools/format_sources.py` | Hilfsprogramm zur Formatierung des Quellcodes |

---

## Boot-Sequenz (`[ESP800]`-Erkennung)

1. `window.onload` bindet alle Event-Listener ein und ruft anschließend `getFWData()` auf.
2. `getFWData()` issues `GET /command?cmd=[ESP800]json=YES version=3.0.0.a6 time=<PC time>`.
3. `processFWJson()` prüft den `{status, cmd, data}`-Umschlag und konfiguriert danach die Benutzeroberfläche aus `json.data`:
   - `Authentication == "Enabled"` → Anmeldelink anzeigen
   - `FWVersion` → Versionsbeschriftung (Klick öffnet `/config`)
   - `FlashFileSystem` / `SDConnection` → Dateibereich anzeigen (Fallback auf `/sdfiles`, wenn kein Flash-Dateisystem vorhanden ist)
   - `WebUpdate` → Bereich zur Firmware-Aktualisierung anzeigen; `WebUpdateResources` → Auswahl des UI-Ressourcen-Ziels anzeigen
   - `HostPath`, `Hostname` (→ `document.title`), `RadioMode` (Captive-Portal-Erkennung → Warnung "begrenzte Umgebung")
4. WebSocket-Bootstrap (siehe unten), danach füllt `SendFileCommand("list", "all")` den Dateibrowser.

---

## Funktionsbereiche

### Terminal-Konsole
- Einklappbarer Bereich; Eingabe `GET /command?cmd=<text>`; Antwort wird über `processCmdJson` dargestellt (JSON formatiert, sonst Rohtext; `ESP3D says: command forwarded` wird herausgefiltert).
- Ringpuffer der letzten **300 Zeilen**, optionaler Auto-Scroll.

### Dateibrowser
- Endpunkt: `GET <fspath>?action=<list|delete|createdir|deletedir>&filename=...&path=...`, wobei `fspath` `/files` (Flash) oder `/sdfiles` (SD-Fallback) ist.
- Zeichnet die Statusleiste (Gesamt/belegt/Auslastungsanzeige), Verzeichnisse (Größe `-1`) und anschließend Dateien, case-insensitiv sortiert; Navigation über `currentPath`, Eintrag "Up..", Löschen einzelner Einträge mit Bestätigungsabfrage.
- Ein Klick auf eine Datei öffnet sie in einem neuen Tab. Wird `index.html(.gz)` unter `HostPath` erkannt, wird der **WebUI-Link** eingeblendet (Tor zur vollständigen ESP3D-WEBUI).
- Upload mehrerer Dateien: `POST <fspath>` mit `FormData` — jedem Dateiwert geht ein Feld `<path><name>S` mit seiner Größe voraus, damit die Firmware die Vollständigkeit prüfen kann; Fortschrittsbalken über `upload.progress`.

### Update der Firmware und der UI-Ressourcen
- `POST /updatefw` (Firmware-OTA) oder `POST /updatefw?partition=ui_resources` (Ressourcen-Partition), mit demselben `FormData`-Vertrag mit Größenpräfix.
- Erfolg bei der Firmware → Countdown (40 s) und danach Neuladen der Seite; Erfolg bei den Ressourcen → "Bitte Gerät neu starten".

### Authentication
- Modaler Login: `POST /login` mit den Formularfeldern `USER` / `PASSWORD` / `SUBMIT=yes`; HTTP **401** an beliebiger Stelle löst `handle401()` aus (blendet das Modal erneut ein, verbirgt alle Panels). Siehe [Authentifizierung](authentication.md).

### WebSocket channel
- **Asynchroner Modus** (Standard): `ws(s)://<same host>/ws`, Subprotokoll `webui-v3` — wird von [websocket_server](websocket_server.md) verarbeitet.
- **Synchroner (veralteter) Modus**: `ws://<WebSocketIP>:<WebSocketPort>` aus den Feldern `[ESP800]`.
- Binäre Frames werden in Text dekodiert und an die Konsole angehängt; Text-Steuerungsnachrichten: `currentID` (Sitzungs-ID), `activeID` (verwirft die Seite, wenn ein anderer Client die Übernahme vorgenommen hat), `ERROR` (bricht einen laufenden Upload ab).
- Nicht sauberes Schließen / Fehler → `finalizeServerDisconnect()` (blendet die UI aus, markiert den Titel mit "(disconnected)"); sauberes Schließen → erneuter Verbindungsversuch nach 3 s.

### Captive-Portal-Erkennung
`isLimitedEnvironment()` prüft den Host der Seite gegen bekannte Domains für Konnektivitätsprüfungen (Android/Apple/Microsoft), wenn `RadioMode == "AP"` ist, und warnt den Benutzer darauf hin, stattdessen die echte IP-Adresse des Boards aufzurufen.

---

## Build-Pipeline

```bash
npm run build   # = npm run pack && npm run convert-assets
```

1. **`pack`** — Webpack-Produktion: Babel (`preset-env` + core-js), CSS-Extraktion, `HtmlWebpackPlugin` + Inline-Script-/CSS-Plugins → eine HTML-Datei, minifiziert, dann `CompressionPlugin` → `dist/index.html.gz`.
2. **`convert-assets`** — `buildassets.js` gzipt das Favicon und kopiert `index.html.gz` nach **`main/embedded/index.html.gz`**, wo der HTTP-Server der Firmware es übernimmt.

Entwicklung: `npm run dev` startet den webpack-dev-server plus das Express-Mock-Backend (`config/server.js`).

---

## Abhängigkeiten

| Verwendet | Bereitgestellt von |
|---|---|
| `[ESP800]` JSON-Fähigkeiten, `/command` | [esp3d_commands](esp3d_commands.md), [gcode_host](gcode_host.md) |
| HTTP-Server, Auslieferung statischer Dateien | [http_service](http_service.md) |
| `/ws` asynchroner WebSocket | [websocket_server](websocket_server.md) |
| `/login`, 401-Ablauf | [authentication](authentication.md) |
| Aktionen für `/files`, `/sdfiles` | [filesystem](filesystem.md) |
| `/updatefw` OTA + Ressourcen-Partition | [update_service](update_service.md) |

## Verwandte Designdokumente (Repository)

- [Embedded WebUI — Funktionsübersicht](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_function_inventory.md)
- [Embedded WebUI — Build-Ablauf und JSON/API-Vertrag](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_build_and_json_flow.md)
- [Embedded WebUI — Rewrite-Risiken und Anti-Patterns](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/embedded_webui_rewrite_risks_and_antipatterns.md)
- [docs/embedded README](https://github.com/luc-github/ESP3D-X/blob/main/docs/embedded/README.md)


## Designdokumente (Repository)

- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
