---
title: "tools_communication_clients"
---

# tools_communication_clients

## Einführung

Das Modul `tools_communication_clients` stellt **Entwicklerwerkzeuge auf der PC-Seite** bereit, um die Kommunikationsübertragungen der Pibot-CNC-Handbediengerät-Firmware zu testen, zu debuggen und zu überprüfen. Jedes Werkzeug spiegelt einen der Übertragungskanäle der Firmware wider und erlaubt es einem Entwickler, die exakten Protokollabläufe nachzubilden, die das Handbediengerät verwendet — ohne dass ein zweites physisches Handbediengerät oder eine CNC-Maschine benötigt wird.

Die Werkzeuge befinden sich im Verzeichnisbaum `tools/` und sind **selbstständige Python-Skripte**, die auf jedem Desktop-PC/Laptop laufen. Sie werden nicht in die Firmware kompiliert; sie interagieren je nach Werkzeug mit dem Handbediengerät oder mit einem CNC-Controller über USB, Bluetooth, Telnet (TCP) oder WebSocket.

> **Verwandtes Firmware-Modul:** [Communication_Transports](Communication_Transports.md) — die eingebetteten Implementierungen, die diese Werkzeuge testen.

---

## Architekturübersicht

```mermaid
graph TB
    subgraph PC ["Entwickler-Workstation (Python-Tools)"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n(bidirektionales Relais)"]
        BLE["fluidnc_ble.py\nFluidNcBle\n(BLE-GATT-Client)"]
        BTS["fluidnc_bt.py\nFluidNcBt\n(BT-SPP-Client)"]
        GBT["grblhal_bt.py\nGrblHalBt\n(BT-SPP-Client)"]
        SER["fluidnc_serial.py\nFluidNcSerial\n(UART-Client)"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n(TCP/Telnet-Client)"]
        WST["ws_transfer_test.py\nWebSocket V1\n(Dateiübertragungs-Tester)"]
    end

    subgraph FW ["Handbediengerät-Firmware (ESP32)"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["CNC-Steuerung"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART (zwei Ports)"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"BT SPP COM-Port"| EBTS
    GBT <-->|"BT SPP COM-Port"| EBTS
    TEL <-->|"TCP:23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode / Dateien"| FNC
```

Jedes Tool verbindet sich mit **einem Transport** und verwendet dasselbe Protokoll-Framing wie die Firmware, wodurch sie sich eignen für:

- Validieren eines Transports nach einer Codeänderung
- Manuelles Abspielen der Start-/Init-Sequenz des CNC-Handbediengeräts
- Aufzeichnen des Rohdatenverkehrs zum Debuggen
- Testen der binären Dateiübertragung (WebSocket-V1-Protokoll)

---

## Sub-Module

> **Automatisch generierte Dokumentationsdateien der Sub-Module:**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — Bluetooth-Clients (BLE + BT SPP)
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — WebSocket-V1-Transfer-Test

### 1. Serial Bridge — `tools/bridge/serial_bridge.py`

> **Detaillierte Referenz:** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

Ein bidirektionales serielles Relay, das gleichzeitig **zwei** serielle (USB/UART)-Ports verbindet und Daten in beide Richtungen weiterleitet. Hauptanwendungsfall: Einen PC zwischen das CNC-Handbediengerät und die CNC-Steuerung einschleifen, um Datenverkehr zu beobachten oder einzuschleusen, ohne die Firmware zu ändern.

| Klasse | Verantwortung |
|---|---|
| `SerialBridge` | Öffnet zwei `pyserial`-Ports, startet drei Threads (Port1→Port2, Port2→Port1, Tastatur), verarbeitet G-code-Befehle Zeile für Zeile |

Zentrale Fähigkeiten:
- Farbcodierte Konsolenausgabe (grün = Port1→Port2, blau = Port2→Port1, gelb = Tastatur-Injektion)
- Interaktive Tastatureingabe mit Shortcuts zum Portwechsel (`Ctrl+A`/`B`/`S` oder `1`/`2` eingeben)
- Eingebaute G-code-Shortcut-Befehle (`status`, `home`, `unlock`, `reset`)
- Plattformübergreifend (Windows `msvcrt`, Unix `select`)

**Schnellstart:**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

### 2. Bluetooth-Clients — `tools/bt_client/`

> **Detaillierte Referenz:** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

Drei Tkinter-GUI-Terminals, die jeden von der Firmware unterstützten Bluetooth-Transport abdecken:

| Skript | Klasse | Protokoll | Ziel-Firmware |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT (Service `0xFFF0`) | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP (COM-Port) | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP (COM-Port) | `ESP3DBTSerialClient` — grblHAL |

Alle drei folgen demselben UI-Muster: Verbindungsumleiste, scrollendes Protokoll (farbcodiert RX/TX/INFO/ERR), Single-Byte-Befehlstasten in Echtzeit, eine manuelle Befehlseingabe und ein Roh-Hex-Sender.

Der BLE-Client (`FluidNcBle`) bietet zusätzlich:
- Asynchrones BLE-Scanning über `bleak` mit RSSI-Sortierung und Filterung nach Service-UUID
- GATT-Device-Name-Abfrage für Geräte ohne Namen
- MTU-bewusste Chunked-Writes (20-Byte-BLE-Standard)
- Wiedergabe des sequenziellen Init-Ablaufs, die dem Startverhalten des Handbediengeräts entspricht

**Schnellstart:**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

---

### 3. Serieller Client — `tools/serial_client/fluidnc_serial.py`

Ein Tkinter-GUI-Terminal zum Beobachten und Nachspielen der seriellen FluidNC-Verbindung des CNC-Handbediengeräts über einen USB/UART-Port. UART0 des Handbediengeräts (`GPIO1/GPIO3`) ist derselbe Port, der auch zum Flashen verwendet wird, und erscheint auf dem Host-PC als Standard-COM-Gerät.

| Klasse | Wichtige Methoden |
|---|---|
| `FluidNcSerial` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text_direct()`, `_send_full_sequence()` |

Die Benutzeroberfläche ist baugleich mit den BT-Serial-Clients. Sie zielt auf `ESP3DSerialClient` in der Firmware.

**Abgespielte Init-Sequenz** (entspricht dem Start des Handbediengeräts):

| Schaltfläche | Gesendeter Befehl |
|---|---|
| `$I (identifizieren)` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3 (vollständige Berichte)` | `$10=3\n` |

**Ein-Byte-Befehle in Echtzeit:** `?`, `!`, `~`, `0x18` (Reset), `0x85` (Jog-Abbruch)

**Schnellstart:**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

---

### 4. Telnet-Client — `tools/telnet_client/grblhal_telnet.py`

Ein Tkinter-GUI-Terminal, das sich über einen rohen TCP-Socket (Standard-Port 23 — Telnet) mit einer grblHAL-Steuerung verbindet. Damit wird derselbe TCP-Pfad durchlaufen, den die Firmware verwendet, wenn `SOCKET_CLIENT_SERVICE` aktiviert ist (`ESP3DSocketClient`).

| Klasse | Wichtige Methoden |
|---|---|
| `GrblHalTelnet` | `_connect()`, `_recv_loop()`, `_send_raw()`, `_send_text()`, `_send_hex()` |

**Bereitgestellte grblHAL-spezifische Echtzeit-Bytes:**

| Taste | Byte |
|---|---|
| Status report all | `0x87` |
| MPG toggle | `0x8B` |
| AR toggle | `0x8C` |
| Soft reset | `0x18` |
| Feed hold / cycle start / jog cancel | `!` / `~` / `0x85` |

**Schnellstart:**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**ESP3D-X-Telnetserver (a14):** Bei aktivierter Authentifizierung beginnt jede Verbindung als Gast. Füllen Sie **Password** aus (Benutzer oder Admin, oder als drittes Argument übergeben), um unmittelbar nach dem Verbinden `[ESP500] pwd=<password>` zu senden (im Log als `pwd=***` sichtbar), oder verwenden Sie die Schaltfläche **Login**; **Logout** sendet `[ESP500]LOGOUT` (die Verbindung bleibt offen, zurück zum Gast).

---

### 5. WebSocket-Übertragungstest — `tools/websocket/ws_transfer_test.py`

> **Detaillierte Referenz:** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

Ein Kommandozeilenwerkzeug, das die vollständige Binär-Dateiübertragungsebene des **ESP3D WebSocket Protocol V1** auf dem Endpunkt `/wsdata` (Subprotokoll `esp3d-v1`) implementiert. Es testet `ESP3DWebsocketClient` und `ESP3DWsDataService`.

| Operation | CLI-Subkommando | Beschreibung |
|---|---|---|
| Binärunterstützung prüfen | `status` | `SR` senden, auf `RS` warten — bestätigt die V1-Fähigkeit |
| Dateien auflisten | `list <path>` | `[ESP720]`/`[ESP740]`-Befehl senden, JSON oder Text empfangen |
| Upload | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| Download | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| Roundtrip | `roundtrip <local> <remote_dir>` | Upload + Download + MD5-Vergleich |

**Schnellstart:**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

---

## Vergleichsmatrix der Tools

| Tool | Transport | GUI | Zielfirmware | Firmware-Konfigurations-Flag |
|---|---|---|---|---|
| `serial_bridge.py` | UART (zwei Ports) | CLI | `ESP3DSerialClient` | Immer verfügbar |
| `fluidnc_serial.py` | UART (ein Port) | Tkinter | `ESP3DSerialClient` | Immer verfügbar |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP (Telnet) | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **Gegenseitiger Ausschluss:** Die `cmake/sanity_check.cmake` der Firmware verbietet, `SOCKET_CLIENT_SERVICE` und die WebUI/SSDP-Dienste gleichzeitig zu aktivieren. Bluetooth (BLE/SPP) und WiFi sind auf Boards ohne PSRAM ebenfalls gegenseitig ausgeschlossen. Siehe [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md), bevor Sie einen Transport auswählen.

---

## Protokollabläufe

### Startinitialisierung der Firmware (serielle / BT-Clients)

Alle seriellen und BT-Clients bieten eine Schaltfläche "Full sequence", die den G-code-Handshake beim Start des CNC-Handbediengeräts erneut abspielt:

```mermaid
sequenceDiagram
    participant PC as Debug-Client (PC)
    participant FW as Handbediengerät-Firmware
    participant CNC as CNC-Controller

    FW->>CNC: $I
    CNC-->>FW: Firmware-Info-Zeichenkette
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: Der Debug-Client spielt dieselbe Sequenz erneut ab
    PC->>FW: $I\n
    FW->>CNC: (weitergeleitet)
    CNC-->>FW: Info
    FW-->>PC: RX: Infozeile
```

### Binäre Abfrage für WebSocket V1 (SR/RS)

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: WebSocket-Verbindung /wsdata (esp3d-v1)
    ESP-->>PC: TEXT-Willkommensframe
    PC->>ESP: BINARY-Frame [SR][len=0]
    alt Binär unterstützt
        ESP-->>PC: BINARY-Frame [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else Keine Binärunterstützung / Timeout
        Note right of PC: binary_capable = False
    end
```

---

## Abhängigkeiten

| Tool | Python-Pakete |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | nur Standardbibliothek (`socket`, `threading`, `tkinter`) |
| `ws_transfer_test.py` | `websockets` |

Alle Tools erfordern **Python 3.9+** und sind plattformübergreifend (Windows / Linux / macOS).

---

## Verzeichnisstruktur

```
tools/
├── bridge/
│   └── serial_bridge.py          # Bidirectional serial relay
├── bt_client/
│   ├── fluidnc_ble.py            # BLE GATT debug terminal
│   ├── fluidnc_bt.py             # BT Serial debug terminal (FluidNC)
│   └── grblhal_bt.py             # BT Serial debug terminal (grblHAL)
├── serial_client/
│   └── fluidnc_serial.py         # UART debug terminal (FluidNC)
├── telnet_client/
│   └── grblhal_telnet.py         # TCP/Telnet debug terminal (grblHAL)
└── websocket/
    └── ws_transfer_test.py       # WebSocket V1 file transfer tester
```

## Siehe auch

- [Communication_Transports](Communication_Transports.md) — Firmware-Implementierungen, die mit diesen Tools getestet werden
- [Network_&_Web_Services](Network_and_Web_Services.md) — WebSocket-Server, HTTP- und mDNS-Dienste
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) — allgemeine Anleitung für das Verzeichnis `tools/` (aus `docs/guides/tools.md`)
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — Referenz zum binären Protokoll WebSocket V1
- [tools_build_scripts](tools_build_scripts.md) — Skripte zur Build-Automatisierung (benachbartes Modul)
