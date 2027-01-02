---
title: "Tools — Kommunikationsclients: WebSocket (`tools_communication_clients_websocket`)"
---

# Tools — Kommunikationsclients: WebSocket (`tools_communication_clients_websocket`)

## Einführung

Das Modul `tools_communication_clients_websocket` stellt ein eigenständiges Python-Entwicklungs- und Testwerkzeug bereit — `tools/websocket/ws_transfer_test.py` —, das das binäre Dateiübertragungsprotokoll des **ESP3D WebSocket Protocol V1** implementiert. Es zielt auf den `/wsdata`-WebSocket-Endpunkt, der vom Daten-WebSocket-Dienst der Firmware bereitgestellt wird, und ist die wichtigste Referenzimplementierung auf der Host-Seite für binäres Hochladen, Herunterladen und das Abfragen der Protokollfähigkeiten.

Dieses Werkzeug wird während der Entwicklung eingesetzt, um den binären WebSocket-Kanal der Firmware zu überprüfen, die Integrität der Übertragung zu messen und die Datei-I/O sowohl auf dem internen Flash-Dateisystem als auch auf der SD-Karte zu debuggen — alles über eine Standard-Wi-Fi-TCP-Verbindung zu einem aktiven CNC-Handbediengerät.

> **Abgrenzung:** Dieses Werkzeug zielt ausschließlich auf `/wsdata` mit dem Subprotokoll `esp3d-v1` (binäres V1-Protokoll). Der WebUI-Socket unter `/ws` mit dem Subprotokoll `webui-v3` verwendet ein anderes binäres Streamformat für Live-Statusaktualisierungen und wird hier nicht behandelt. Siehe [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) und [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) für die anderen Kommunikationsclient-Tools in dieser Familie.

---

## Architekturübersicht

```mermaid
graph TD
    CLI["CLI-Einstiegspunkt<br/>(main)"]
    CONN["WebSocket-Verbindung<br/>ws://host:port/wsdata<br/>Subprotokoll: esp3d-v1"]
    PROBE["Abfrage der Binärfähigkeit<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["Textkanal<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["Binärkanal<br/>V1-Frame-Protokoll<br/>upload_file / download_file"]
    ABORT["Abbruch-Handler<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Willkommens-TEXT-Frame"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"beliebiger Pfad"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["status<br/>run_status"]
        CMD_LIST["list<br/>run_list"]
        CMD_UPLOAD["upload<br/>run_upload"]
        CMD_DOWNLOAD["Download<br/>run_download"]
        CMD_ROUNDTRIP["Roundtrip<br/>run_roundtrip"]
    end

    CLI --> CMD_STATUS
    CLI --> CMD_LIST
    CLI --> CMD_UPLOAD
    CLI --> CMD_DOWNLOAD
    CLI --> CMD_ROUNDTRIP

    CMD_STATUS --> PROBE
    CMD_LIST --> TEXT
    CMD_UPLOAD --> PROBE
    CMD_UPLOAD --> BINARY
    CMD_DOWNLOAD --> PROBE
    CMD_DOWNLOAD --> BINARY
    CMD_ROUNDTRIP --> PROBE
    CMD_ROUNDTRIP --> BINARY
```

---

## Modulkomponenten

### Dateistruktur

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### Wichtige Funktionen

| Funktion | Rolle |
|---|---|
| `main` | CLI-Argument-Parser und Befehls-Dispatcher |
| `run_status` | Öffnet WebSocket, führt SR/RS-Abfrage aus, meldet die Fähigkeiten |
| `run_list` | Öffnet WebSocket, sendet ESP720/ESP740-Textbefehle, parst die Antwort |
| `run_upload` | Öffnet WebSocket, führt optional eine Abfrage aus und lädt danach eine lokale Datei hoch |
| `run_download` | Öffnet WebSocket, führt optional eine Abfrage aus und lädt danach eine entfernte Datei herunter |
| `run_roundtrip` | Upload + Download in einer Sitzung, danach MD5-Vergleich |
| `upload_file` | Kernzustandsmaschine für den Upload (SU→US→UP/PU-Schleife→EU→UE) |
| `download_file` | Kernzustandsmaschine für den Download (SD→DS→DP/PD-Schleife→ED/DE) |
| `abort_transfer` | Sendet den Abbruchbefehl CM(A), um einen laufenden Transfer zu unterbrechen |
| `exchange_sr_rs` | Sendet SR-Binärframe, wartet auf die RS-Antwort, gibt das geparste Info-Dictionary zurück |
| `ensure_binary_file_transfer` | Kapselt `exchange_sr_rs`; löst bei einem Fehler `WsTransferError` aus |
| `interpret_rs` | Parst die RS-Payload-Felder (Zustand, Version, Fortschritt) |
| `make_frame` | Erbaut einen Binärframe aus 4-Byte-Header + Payload |
| `parse_frame` | Dekodiert einen eingehenden Binärframe in (Opcode, Payload) |
| `recv_binary` | Wartet auf die nächste Binär-Nachricht über WebSocket; überspringe zwischengeschaltete Textframes |
| `recv_text_responses` | Sammelt Textframes bis zum Endmarker, Timeout oder Fehlerstopp |
| `recv_json_document` | Sammelt Textframes, bis gültiges JSON zusammengesetzt ist |
| `list_files` | Sendet ESP720/ESP740-Befehl; verarbeitet JSON- oder veraltete Textantwort |

---

## Protokollreferenz

### Transportschicht

Das Tool verbindet sich über die Python-Bibliothek [`websockets`](https://pypi.org/project/websockets/):

| Parameter | Wert |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| Subprotokoll | `esp3d-v1` |
| Erster Frame | TEXT-Willkommensnachricht vom Server |
| Folgende Frames | Binär (V1-Protokoll) oder TEXT (Antworten auf ESP-Befehle) |

### Format von Binärframes

Jede Binärnachricht (in beide Richtungen) besteht aus einem festen 4-Byte-Header, gefolgt von einem optionalen Payload:

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **Opcode**: 2 ASCII-Zeichen (z. B. `SR`, `US`, `DP`)
- **Payload-Länge**: uint16 Little-Endian — Anzahl der Bytes im Payload
- **Payload**: 0 bis N Bytes, das Format hängt vom Opcode ab

### Opcodes-Tabelle

| Opcode | Richtung | Bedeutung |
|---|---|---|
| `SR` | Client → Server | Statusanforderung (Abfrage) |
| `RS` | Server → Client | Statusantwort |
| `SU` | Client → Server | Upload starten |
| `US` | Server → Client | Uploadstart-ACK |
| `UP` | Client → Server | Upload-Paket |
| `PU` | Server → Client | Upload-Paket-ACK |
| `EU` | Client → Server | Upload beenden |
| `UE` | Server → Client | Upload-Ende-ACK |
| `SD` | Client → Server | Download starten |
| `DS` | Server → Client | Downloadstart-ACK |
| `DP` | Server → Client | Download-Paket |
| `PD` | Client → Server | Download-Paket-ACK |
| `ED` | Server → Client | Download beenden |
| `DE` | Client → Server | Download-Ende-ACK |
| `NK` | Client → Server | Negatives ACK (Anforderung zur Wiederübertragung) |
| `CM` | Client → Server | Befehl (z. B. `A` = Abbruch) |

### Werte der Statusbytes

Das erste Byte der meisten ACK-Payloads ist ein Statusindikator:

| Byte | ASCII | Bedeutung |
|---|---|---|
| `O` (0x4F) | OK | Operation angenommen / erfolgreich |
| `E` (0x45) | ERROR | Allgemeiner I/O- oder Pfadfehler |
| `B` (0x42) | BUSY | Ein anderer Übertragungsvorgang läuft bereits |
| `A` (0x41) | ABORT | Übertragung wurde abgebrochen |
| `U` (0x55) | UPLOAD | Server befindet sich derzeit in einem Upload-Vorgang |
| `D` (0x44) | DLOAD | Server befindet sich derzeit in einem Download-Vorgang |
| `L` (0x4C) | LOGIN | Anmeldung erforderlich: Authentifizierung aktiviert und der Socket ist nicht authentifiziert (a14, `S_LOGIN`) |

### Paketgröße

Upload-Pakete enthalten pro `UP`-Frame genau `PACKET_SIZE = 1024` Datenbytes (das letzte Paket kann kürzer sein). Diese Konstante muss auf der Firmware-Seite mit `ESP3D_WS_TRANSFER_PACKET_SIZE` übereinstimmen.

---

## Datenflussdiagramme

### (1) Verbindungsaufbau (Handshake)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware<br/>/wsdata-Handler

    Tool->>ESP: WebSocket-Upgrade (HTTP GET /wsdata, Sec-WebSocket-Protocol: esp3d-v1)
    ESP-->>Tool: 101 Switching Protocols
    ESP-->>Tool: TEXT "Welcome to ESP3D..." (Willkommensframe)
    opt --pwd PASSWORD (a14)
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" oder "admin"}
    end
    Note over Tool: Handshake abgeschlossen – Verbindung bereit
```

**Authentifizierung (a14):** Ist die Authentifizierung auf dem ESP aktiviert, beginnt jeder `/wsdata`-Socket als Gast. `open_session()` liest die Willkommensnachricht und sendet, wenn `--pwd` angegeben ist (Benutzer- oder Admin-Passwort), `[ESP500] json=yes pwd=<password>` (jeder ESP-Befehl mit einem gültigen `pwd=` authentifiziert den Socket; `[ESP500]` wird verwendet, weil er die resultierende Ebene beantwortet). Ein falsches Passwort beendet das Tool mit `ERROR: Login failed`. Ohne `--pwd` wird `SR` mit `RS` `L` beantwortet: `status` meldet **LOGIN REQUIRED** (eine Ablehnung, keine fehlende V1-Unterstützung), und Upload / Download / Roundtrip werden mit einem expliziten Fehler abgebrochen. Beispiele: `python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`.

### (2) Binäre Fähigkeitsabfrage (SR → RS)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware

    Tool->>ESP: BINARY [SR] (make_frame SR, leere Nutzlast)
    alt RS kommt innerhalb von binary_timeout an (Standard 3s)
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte, payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else Timeout
        Note over Tool: interpret_rs → binary_capable=False, timeout=True
    end
```

Der `RS`-Payload, wenn der Status `OK` ist:
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

Wenn der Status `UPLOAD` oder `DLOAD` ist (ein fortsetzbarer Transfer läuft), enthält der RS-Payload erweiterte Fortschrittsdaten:
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) Datei-Upload-Ablauf

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: Lesen der lokalen Datei in 1024-Byte-Blöcken beginnen

    loop Für jeden 1024-Byte-Block
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU] (keine Nutzdaten)
    ESP-->>Tool: [UE] status=OK

    Note over Tool: Upload abgeschlossen
```

**Aufbau des SU-Payloads:**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) Datei-Download-Ablauf

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop Bis ED empfangen wurde
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt Paket in der richtigen Reihenfolge
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else Nicht in der richtigen Reihenfolge
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: Erneute Übertragung ab der erwarteten ID
        end
    end

    ESP-->>Tool: [ED] (Ende der Datei)
    Tool->>ESP: [DE] status=OK

    Note over Tool: Download abgeschlossen, Datei auf dem Datenträger geschrieben
```

### (5) Roundtrip-Test-Ablauf

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware

    Note over Tool: Eine einzige WebSocket-Sitzung für beide Übertragungen

    Tool->>ESP: SR-Abfrage
    ESP-->>Tool: RS (binärfähig)

    Note over Tool: Phase 1 - Upload
    Tool->>ESP: SU + UP-Pakete + EU
    ESP-->>Tool: US + PU-ACKs + UE

    Note over Tool: Phase 2 - Download
    Tool->>ESP: SD + PD-ACKs + DE
    ESP-->>Tool: DS + DP-Pakete + ED

    Note over Tool: MD5(Original) == MD5(Empfangen)?
```

### (6) Dateilisten-Ablauf (Textkanal)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as ESP32-Firmware

    Note over Tool: Kein binärer SR/RS-Test - nur Textpfad

    alt SD-Pfad (beginnt mit /sd)
        Tool->>ESP: TEXT "[ESP740]/sd/gcodes json=yes\n"
    else Flash-Pfad
        Tool->>ESP: TEXT "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: TEXT (ein oder mehrere Frames mit JSON)
    Note over Tool: recv_json_document setzt Frames zusammen, bis gültiges JSON vorliegt
    Note over Tool: print_listing_from_json rendert die Ausgabe

    alt --text-Flag (veralteter Modus)
        Tool->>ESP: TEXT "[ESP720]/ \n"
        ESP-->>Tool: TEXT-Zeilen (D:/dir  F:/file size)
        ESP-->>Tool: TEXT "Gesamt:... Verfügbar:..."
        ESP-->>Tool: TEXT "ok"
    end
```

---

## Diagramm der Komponenteninteraktion

```mermaid
graph LR
    subgraph Host ["Host (Entwicklermaschine)"]
        CLI["ws_transfer_test.py<br/>CLI-Tool"]
        PY["Python asyncio +<br/>websockets-Bibliothek"]
    end

    subgraph ESP32 ["ESP32-Handbediengerät-Firmware"]
        WS_SRV["WebSocket-Daten-Service<br/>esp3d_ws_data_service.h<br/>/wsdata-Endpunkt"]
        WS_CLIENT["WebSocket-Client-Modul<br/>esp3d_websocket_client.h<br/>(ausgehend - hier nicht verwendet)"]
        HTTP["HTTP-Service<br/>esp3d_http_service.h"]
        FLASH["Flash-Dateisystem<br/>esp3d_flash.h"]
        SD["SD-Karte<br/>esp3d_sd.h"]
        GCODE["GCode-Host<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"WebSocket-Frames<br/>Binäres V1-Protokoll"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|"ausgehende CNC-Verbindung"| GCODE
```

> **Hinweis:** Dieses Tool verbindet sich mit dem **WebSocket-Server** der Firmware (`esp3d_ws_data_service`). Der separate **WebSocket-Client** (`esp3d_websocket_client`) ist ein ausgehender Transport, mit dem das Handbediengerät eine CNC-Steuerung verbindet, und hat nichts mit diesem Tool zu tun. Siehe [`websocket_client`](websocket_client.md) für den Client auf Firmware-Seite und [`Network_&_Web_Services`](Network_and_Web_Services.md) für die vollständige serverseitige Architektur.

---

## Fehlerbehandlung

### `WsTransferError`

Eine typisierte Exception-Klasse, die alle erwarteten Fehler auf Protokollebene kapselt. Der Wrapper `_run_async()` fängt sie ab und beendet das Programm mit dem Code `1`, nachdem er nach `stderr` geschrieben hat. Dadurch werden saubere Protokollablehnungen (falscher Pfad, fehlende Datei, Server beschäftigt) von unerwarteten Python- oder Netzwerkfehlern getrennt.

### Gründe für fehlgeschlagene ACKs

| Status | Bedeutung | Erkannt bei |
|---|---|---|
| `E` ERROR | Datei fehlt, Pfad ungültig oder E/A-Fehler | Antworten SU, SD, UP, EU |
| `B` BUSY | Ein anderer Transfer ist bereits im Gange | Antworten SU, SD |
| `A` ABORT | Transfer wurde abgebrochen | Antworten SU, SD |
| Opcode stimmt nicht überein | Unerwarteter Antwort-Opcode empfangen | Beliebiger ACK-Schritt |
| Leere Nutzlast | ACK-Frame ohne Statusbyte eingetroffen | Beliebiger ACK-Schritt |
| Paket-ID stimmt nicht überein | ESP hat eine andere Paket-ID bestätigt als gesendet | UP/PU-Schleife |
| Frame zu kurz | Frame-Header unter 4 Bytes | `parse_frame` |

### Abbruch bei fehlerhaften Textantworten

Der Helfer `recv_text_responses` erkennt diese Zeichenketten vom ESP als endgültige Fehlerzustände (nach ihnen wird kein abschließendes `ok` erwartet):

- `No SD` — SD-Karte fehlt oder ist nicht eingebunden
- `SD busy` — SD-Karte wird von einem anderen Vorgang verwendet
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :` (Präfixübereinstimmung)
- `Path incorrect` / `Path inccorrect` (Tippfehler-Variante der Firmware wird ebenfalls behandelt)

---

## CLI-Referenz

### Installation

```bash
pip install websockets
```

### Globale Optionen

| Option | Standard | Beschreibung |
|---|---|---|
| `--host` | `192.168.1.100` | IP-Adresse des ESP32-Handbediengeräts |
| `--port` | `8282` | WebSocket-Port |
| `--binary-timeout` | `3.0` | Sekunden, die auf die SR→RS-Binärantwort gewartet wird |
| `--skip-binary-check` | false | SR/RS-Test vor Upload/Download/Roundtrip überspringen |

### Befehle

#### `status` — Binärer Funktionstest

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

Führt die zweistufige Prüfung durch:
1. WebSocket-Upgrade auf `/wsdata` mit dem Subprotokoll `esp3d-v1` — prüft, ob der Datenendpunkt vorhanden ist und der Server das Subprotokoll akzeptiert
2. SR → RS-Binärtest — bestätigt, dass der Server auf das V1-Binärprotokoll antwortet

#### `list` — Verzeichnisauflistung

```bash
# Flash root — json=yes by default (structured, fast)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /fs   # alias for /

# SD card subdirectory
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /sd/gcodes

# Print the raw JSON document instead of formatted output
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --raw-json

# Legacy line-by-line text mode (no json=yes)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --text
```

Verwendet `[ESP720]` für Flash-Pfade und `[ESP740]` für SD-Pfade. `/fs` wird für die ESP720-Kompatibilität zu `/` normalisiert.

#### `upload` — Datei-Upload

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

Führt zuerst den SR/RS-Test durch (außer bei `--skip-binary-check`) und überträgt die Datei anschließend in 1024-Byte-Paketen mit Bestätigung pro Paket.

#### `download` — Datei-Download

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

Führt zuerst den SR/RS-Test durch (außer bei `--skip-binary-check`), überträgt Pakete mit ACK pro Paket und sendet NAK für jedes Paket außerhalb der Reihenfolge.

#### `roundtrip` — Integritätstest

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

Innerhalb einer einzelnen WebSocket-Sitzung: lädt die Datei hoch, lädt sie in eine temporäre Datei `.received` wieder herunter, berechnet die MD5-Prüfsumme beider Dateien, gibt Erfolg/Misserfolg aus und entfernt die temporäre Datei bei Erfolg. Beendet mit dem Code `1` bei abweichender MD5-Prüfsumme.

---

## Prozessablauf: interne Zustandsmaschinen

### Upload-Zustandsmaschine

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket geöffnet + Willkommensnachricht empfangen
    Probing --> SendingSU : SR→RS OK (oder Prüfung übersprungen)
    Probing --> Failed : RS nicht empfangen / Fehler
    SendingSU --> WaitingUS : SU-Rahmen gesendet
    WaitingUS --> SendingPackets : US OK
    WaitingUS --> Failed : US ERROR / BUSY / ABORT
    SendingPackets --> WaitingPU : UP-Paket gesendet
    WaitingPU --> SendingPackets : PU OK (weitere Daten)
    WaitingPU --> SendingEU : PU OK (letztes Paket)
    WaitingPU --> Failed : PU ERROR / ID stimmt nicht überein
    SendingEU --> WaitingUE : EU-Rahmen gesendet
    WaitingUE --> Done : UE OK
    WaitingUE --> Failed : UE FEHLER
    Done --> [*]
    Failed --> [*]
```

### Download-Zustandsmaschine

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket geöffnet + Willkommensnachricht empfangen
    Probing --> SendingSD : SR→RS OK (oder Prüfung übersprungen)
    Probing --> Failed : RS nicht empfangen / Fehler
    SendingSD --> WaitingDS : SD-Rahmen gesendet
    WaitingDS --> ReceivingPackets : DS OK (Dateigröße bekannt)
    WaitingDS --> Failed : DS ERROR / BUSY / ABORT
    ReceivingPackets --> CheckSequence : DP-Paket empfangen
    CheckSequence --> SendingPD : Reihenfolge korrekt → Chunk schreiben + ACK senden
    CheckSequence --> SendingNAK : Falsche Reihenfolge
    SendingNAK --> ReceivingPackets : NAK gesendet → auf erneute Übertragung warten
    SendingPD --> ReceivingPackets : weitere Pakete erwartet
    ReceivingPackets --> SendingDE : ED end-of-file received
    SendingDE --> Done : DE gesendet
    Done --> [*]
    Failed --> [*]
```

---

## Abhängigkeiten

### Extern (Python)

| Paket | Zweck |
|---|---|
| `websockets` | Asynchroner WebSocket-Client (`pip install websockets`) |
| `asyncio` | Coroutine-Runtime für alle asynchronen I/O-Vorgänge |
| `argparse` | Parsing von CLI-Argumenten |
| `hashlib` | Berechnung der MD5-Prüfsumme für den Roundtrip-Vergleich |
| `struct` | Binäres Packen/Entpacken von Frame-Headern und Payload-Feldern |
| `json` | Parsing von ESP720/ESP740-JSON-Verzeichnislisten |
| `os`, `sys` | Datei-I/O, Pfad-Hilfsfunktionen und Prozess-Exit-Codes |

### Gegenstücke auf Firmware-Seite

| Firmware-Komponente | Dokumentation | Beziehung |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | Der `/wsdata`-Server-Endpunkt, mit dem sich dieses Tool verbindet |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | Ausgehender WS-Transport für CNC — separat, hier nicht getestet |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Flash-Dateisystem, auf das serverseitig beim Hochladen/Herunterladen zugegriffen wird |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | SD-Karte, auf die serverseitig beim Hochladen/Herunterladen zugegriffen wird |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Die zugrunde liegende WebSocket-Server-Infrastruktur |

---

## Verwandte Module

| Modul | Dokumentation | Hinweise |
|---|---|---|
| Serielle Brücke | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | Host ↔ serielle Brücke für das UART-Debugging |
| BT-Clients | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | BLE/SPP-Bluetooth-Testclients |
| Firmware-Simulator | [`tools_firmware_simulator`](tools_firmware_simulator.md) | Mock-CNC-Firmware für Offline-Tests |
| WebSocket-Server | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Firmware-WS-Server (`/wsdata`, `/ws`) |
| WebSocket-Client | [`websocket_client`](websocket_client.md) | Ausgehender WS-Transport zur CNC auf Firmware-Seite |
| Kommunikationstransporte | [`Communication_Transports`](Communication_Transports.md) | Übersicht über alle Firmware-Transportmodule |

---

## Verwendungshinweise

### Pfad-Konventionen

| Speicherort | Pfadargument des Tools | Verwendeter ESP-Befehl |
|---|---|---|
| Flash-Wurzel | `/` oder `/fs` | `ESP720` mit Pfad `/` |
| Flash-Unterverzeichnis | `/subdir` | `ESP720` mit Pfad `/subdir` |
| SD-Wurzel | `/sd` | `ESP740` mit Pfad `/sd` |
| SD-Unterverzeichnis | `/sd/gcodes` | `ESP740` mit Pfad `/sd/gcodes` |

> `/fs` wird für `ESP720`-Flash-Verzeichnislister automatisch zu `/` normalisiert, entsprechend der VFS-Wurzelkonvention der Firmware.

### Zwischengeschobene Text-Frames

Die Firmware kann jederzeit während einer binären Übertragung unangeforderte TEXT-Frames senden (Statusaktualisierungen, Logzeilen). Der `recv_binary`-Helper überspringt und gibt diese Frames transparent aus, damit sie die Zustandsmaschine des binären Protokolls niemals beschädigen.

### Timeout des binären Probes

Der Standardwert von `--binary-timeout` von 3 Sekunden ist absichtlich kurz. Läuft auf dem Server ein Build ohne aktivierten Datenhandler, erreicht der RS-Frame nie das Ziel, und ein langes Timeout würde das Tool blockieren. Erhöhen Sie den Wert nur auf 5–10 Sekunden, wenn Sie langsame oder überlastete Netzwerkbedingungen debuggen.

### Abhängigkeit vom Build-Flag

Die Fähigkeit zur binären Übertragung über `/wsdata` ist nur in Firmware-Builds vorhanden, in denen der WebSocket-Datendienst einkompiliert ist. Sehen Sie in `docs/features/feature_resource_matrix.md` und in den Optionen der `CMakeLists.txt` des Projekts nach, ob der Ziel-Build diesen Dienst enthält, bevor Sie Upload- oder Download-Befehle ausführen.
