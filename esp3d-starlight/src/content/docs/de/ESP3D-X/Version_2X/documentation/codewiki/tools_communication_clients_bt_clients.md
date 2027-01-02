---
title: "Tools für den Bluetooth-Debug-Client (`tools/bt_client/`)"
---

# Tools für den Bluetooth-Debug-Client (`tools/bt_client/`)

## Einführung

Das Modul `tools_communication_clients_bt_clients` stellt drei leichte **Desktop-GUI-Tools für die Entwicklerseite** bereit, mit denen sich die Bluetooth-Kommunikationstransporte des CNC-Handbediengeräts direkt von einem Host-PC aus testen und debuggen lassen. Jedes Tool spiegelt eine bestimmte Kombination aus CNC-Firmware × TransportsTechnologie und erlaubt es Entwicklern, die Verbindung zum Handbediengerät zu simulieren, den rohen Datenverkehr zu prüfen und firmware-spezifische Initialisierungsabläufe erneut abzuspielen — ohne das Handbediengerät-Flashen oder -Neubauen der Firmware.

| Tool-Datei | Transport | Ziel-Firmware | Abhängigkeit |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

Alle drei Tools teilen ein gemeinsames Design-Muster: eine **Tkinter-GUI** im Haupt-Thread, einen **Empfangs-Thread im Hintergrund** (oder einen dedizierten asyncio-Loop-Thread für BLE) und ein farbcodiertes Terminal-Logging.

> **Geltungsbereich** — dies sind ausschließlich Entwicklungswerkzeuge auf der Host-Seite. Sie laufen nicht auf dem ESP32. Die Transportimplementierungen auf dem Gerät finden Sie in [`tools_communication_clients.md`](tools_communication_clients.md) und in den in [`Communication_Transports.md`](Communication_Transports.md) dokumentierten Firmware-Modulen.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "Host-PC - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "Transport-Bibliothek"
        BLEAK["bleak\nBLE-GATT-Client"]
        PYSERIAL_F["pyserial\nSerielle Schnittstelle"]
        PYSERIAL_G["pyserial\nSerielle Schnittstelle"]
    end

    subgraph "Radio / Betriebssystem"
        BT_RADIO["Bluetooth-Radio\n(BLE-Advertisement + GATT)"]
        COM_PORT["COM-Port des Betriebssystems\n(BT Classic SPP-Kopplung)"]
    end

    subgraph "Handbediengerät-Firmware - ESP32"
        BLE_FW["esp3d_bt_ble_client\nBLE GATT server\nservice 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nSPP server"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### Von allen drei Tools gemeinsame Designprinzipien

- **Tkinter-GUI mit einem einzigen Fenster** — kein externes UI-Framework erforderlich; läuft überall, wo Python 3 installiert ist.
- **Nicht blockierendes I/O** — der Empfang läuft in einem Daemon-Thread (SPP-Tools) oder in einem eigenen asyncio-Event-Loop-Thread (BLE-Tool); der Haupt-Thread von Tkinter wird nie blockiert.
- **Farbcodiertes Protokoll** — cyan für TX, grün für RX, dunkelgrau für interne Protokollzeilen des Handbediengeräts, die mit `[` beginnen, gelb für Informationen, rot für Fehler.
- **Mit Zeitstempel versehene Einträge** — jede Protokollzeile wird mit `HH:MM:SS` Präfix versehen.
- **Vorbelegung über die CLI** — alle Tools akzeptieren optionale positionale Argumente, um die Verbindungsfelder vorzufüllen, sodass sie direkt mit einer bekannten Konfiguration gestartet werden können.
- **Abgesicherte Abhängigkeitsprüfung** — fehlende Python-Pakete werden beim Import abgefangen und vor dem Beenden in einem nativen Dialog angezeigt; keine kryptischen Tracebacks für den Benutzer.

---

## Modulkomponenten

### 1. `FluidNcBle` — BLE-GATT-Client für FluidNC (`fluidnc_ble.py`)

#### Zweck
Stellt eine Verbindung zur BLE-Transportebene des Handbediengeräts her (`ESP3DBTBleClient`) und durchläuft den vollständigen FluidNC-Startablauf über BLE. Nützlich, um die Zustellung von GATT-Benachrichtigungen, das Chunking ohne Antwort (write-without-response) und die Service-Erkennung von einem PC aus zu überprüfen.

#### Übersicht der BLE-Services und Characteristics

```mermaid
graph LR
    subgraph "GATT-Dienst 0xFFF0"
        RX["RX-Charakteristik 0xFFF1\nNotify - CNC an PC"]
        TX["TX-Charakteristik 0xFFF2\nWrite - PC an CNC"]
    end
    PC["Host-PC\nFluidNcBle"] -- "write_gatt_char\nkeine Antwort, 20-Byte-Chunks" --> TX
    RX -- "BLE-Notify-Callback\n_on_notify" --> PC
```

| UUID | Richtung | GATT-Eigenschaft | Beschreibung |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Primary Service | FluidNC-BLE-Dienst |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX — das CNC-Handbediengerät sendet CNC-Antworten |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX — der Host sendet G-Code / Befehle |
| `00002a00-0000-1000-8000-00805f9b34fb` | nur Scan | Read | Generic Access / Device Name (Nameauflösung während des Scans) |

#### Thread-Modell

```mermaid
sequenceDiagram
    participant UI as Tkinter-Hauptthread
    participant BLE as BLE-asyncio-Loop-Thread
    participant Radio as BLE-Funk / Handbediengerät

    UI->>BLE: _schedule(coro) über run_coroutine_threadsafe
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: verbunden
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: Benachrichtigung (CNC-Daten)
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 0-20 bytes)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 20-40 bytes)
```

- Die BLE-asyncio-Schleife läuft dauerhaft in einem Daemon-Thread (`_ble_thread`), der einmal bei der Konstruktion gestartet wird.
- Alle BLE-Coroutinen werden vom UI-Thread über `_schedule()` → `asyncio.run_coroutine_threadsafe` eingereicht.
- Alle UI-Aktualisierungen aus dem BLE-Thread verwenden `root.after(0, …)`, um sicher zurück zum Tkinter-Thread zu wechseln.

#### MTU-bewusste Aufteilung von Schreibvorgängen
BLE-Schreiben ohne Antwort ist durch die ausgehandelte ATT-MTU begrenzt. `FluidNcBle` verwendet einen konservativen **Standardwert von 20 Byte** (die laut BLE-Spezifikation garantierte Mindestnutzlast) und teilt jeden Schreibvorgang auf:

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### BLE-Scan-Ablauf

```mermaid
flowchart TD
    A[Benutzer klickt auf Scan] --> B["BleakScanner.discover\nreturn_adv=True - 8 s Timeout"]
    B --> C{Geräte ohne\nNamen?}
    C -- Ja --> D["_query_device_name\nkurzer GATT-Verbindungsaufbau\n0x2A00 lesen - 3 s Timeout pro Gerät"]
    D --> E[Aufgelöste Namen zusammenführen]
    C -- Nein --> E
    E --> F["Sortierung:\n1. hat Service 0xFFF0, Stern markiert\n2. RSSI absteigend"]
    F --> G["Combobox füllen\nErstes Gerät mit Stern vorauswählen"]
```

#### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `_start_scan` / `_do_scan` | Passiver + aktiver BLE-Scan, Namensauflösung, Service-Filterung |
| `_query_device_name` | Verbindet kurzzeitig und liest den GATT Device Name (0x2A00) für unbenannte Geräte |
| `_toggle_connect` / `_do_connect` | Verbindungsaufbau mit `disconnected_callback`; startet Notify auf der RX-Charakteristik |
| `_do_disconnect` | Sauberes Trennen; löscht die Referenz auf `_client` |
| `_on_notify` | BLE-Benachrichtigungs-Handler; sammelt Bytes in `_rx_buf` und gibt sie bei `\n` frei |
| `_do_write` | Asynchroner Schreibvorgang mit Aufteilung in 20-Byte-MTU-Chunks |
| `_send_raw` | Sendet fertige `bytes` (wird für Echtzeit-Einzelbyte-Befehle verwendet) |
| `_send_text_direct` | Sendet einen benannten UTF-8-Textbefehl mit angehängtem `\n` |
| `_send_text` | Liest das Befehls-Eingabefeld und sendet als Text + `\n` |
| `_send_full_sequence` | Spielt `INIT_COMMANDS` in einem Daemon-Thread mit 300-ms-Abständen ab |
| `_send_hex` | Parst durch Leerzeichen getrennte Hex-Tokens und ruft `_send_raw` auf |

---

### 2. `FluidNcBt` — BT-Classic-SPP-Client für FluidNC (`fluidnc_bt.py`)

#### Zweck
Verbindet sich mit dem BT-Serial-Transport des CNC-Handbediengeräts (`ESP3DBTSerialClient`) über den OS-COM-Port, der entsteht, wenn ein Classic-Bluetooth-SPP-Gerät gekoppelt wird. Reproduziert die Startsequenz des Handbediengeräts, um den vollständigen FluidNC-Handshake über SPP zu überprüfen.

#### Thread-Modell

```mermaid
sequenceDiagram
    participant UI as Tkinter-Haupt-Thread
    participant RX as recv_thread-Daemon
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop Empfangsschleife
        RX->>Port: ser.read(256) blockiert, 1-s-Timeout
        Port-->>RX: Bytes vom Handbediengerät
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data) - UI-Thread, kleines nicht blockierendes Schreiben
```

- `_recv_loop` läuft in einem Daemon-Thread; liest jeweils bis zu 256 Bytes, puffert zeilenweise bis `\n` und übergibt an die UI über `root.after`.
- Alle Schreibvorgänge sind synchron im UI-Thread. Die seriellen Schreibvorgänge sind klein (einzelne Befehlszeilen) und blockieren die UI nicht wahrnehmbar.

#### FluidNC-Initialisierungssequenz
Das Tool repliziert die exakte Befehlssequenz, die vom Handbediengerät beim Start gesendet wird:

| Reihenfolge | Befehl | Zweck |
|---|---|---|
| 1 | `$I` | Firmware-Build-Informationen abrufen |
| 2 | `$Report/Interval=100` | Auto-Report-Intervall auf 100 ms setzen |
| 3 | `$planner_blocks` | Puffergröße des Planers abfragen |
| 4 | `$10=3` | Vollständige Statusberichte aktivieren |

Der Button **▶ Full sequence** führt diese mit 200 ms Pausen zwischen den Befehlen in einem Daemon-Thread aus, um ein Blockieren der UI zu vermeiden.

#### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `_refresh_ports` | Listet die verfügbaren seriellen Schnittstellen über `serial.tools.list_ports` auf |
| `_connect` | Öffnet `serial.Serial`, startet den `_recv_loop`-Thread |
| `_disconnect` | Stoppt die Empfangsschleife, schließt den Port, setzt den UI-Zustand zurück |
| `_recv_loop` | Daemon-Thread: liest, puffert zeilenweise, übergibt an die UI |
| `_send_raw` | Schreibt rohe Bytes (verwendet für Einzelbyte-Echtzeitbefehle) |
| `_send_text_direct` | Schreibt einen benannten UTF-8-Textbefehl + `\n` |
| `_send_text` | Liest das Befehls-Eingabefeld, sendet als Text + `\n` |
| `_send_hex` | Parst durch Leerzeichen getrennte Hex-Tokens, ruft `_send_raw` auf |
| `_send_full_sequence` | Spielt `INIT_COMMANDS` in einem Daemon-Thread mit 200 ms Pausen wieder ab |

---

### 3. `GrblHalBt` — BT Classic SPP-Client für grblHAL (`grblhal_bt.py`)

#### Zweck
Stellt eine Verbindung zum BT-Serial-Transport des Handbediengeräts her, wenn das Handbediengerät auf die **grblHAL**-Firmware zielt. grblHAL verwendet zusätzliche Einzelbyte-Echtzeitbefehle über den Standardumfang von grbl hinaus — insbesondere MPG- und Auto-Report-Modusschalter. Dieses Tool stellt diese grblHAL-spezifischen Befehle direkt über eigene Buttons bereit.

#### Echtzeit-Befehlssatz von grblHAL

| Button-Beschriftung | Byte-Wert | Bedeutung bei grblHAL |
|---|---|---|
| `0x87 — Status report all` | `\x87` | Erweiterter Statusbericht (alle Felder) |
| `0x8B — MPG toggle` | `\x8B` | MPG-Modus (Manual Pulse Generator) umschalten |
| `0x8C — AR toggle` | `\x8C` | Auto-Report-Modus umschalten |
| `0x18 — Soft reset` | `\x18` | Soft-Reset (wie bei Standard-grbl) |
| `! — Feed hold` | `!` | Feed Hold |
| `~ — Cycle start` | `~` | Zyklusstart / Fortsetzen |
| `0x85 — Jog cancel` | `\x85` | Jog abbrechen |
| `? — Status query` | `?` | Inline-Statusabfrage |

> **Hinweis:** `0x8B` (MPG-Toggle) ist besonders wichtig für Workflows mit dem Handbediengerät. grblHAL erfordert, dass das MPG-Token beansprucht wird, bevor Jog-Befehle von einem externen Handbediengerät akzeptiert werden. Dieser Button ermöglicht es Entwicklern, den Token-Handshake zu bestätigen, ohne dass ein physisches Handbediengerät vorhanden ist.

#### Thread-Modell
Identisch zu `FluidNcBt`: Ein Daemon-Empfangsthread liest von der seriellen Schnittstelle und übergibt Zeilen über `root.after` an den UI-Thread. Alle Schreibvorgänge sind synchron im UI-Thread.

#### Wichtige Methoden

| Methode | Beschreibung |
|---|---|
| `_refresh_ports` | Listet die COM-Ports über `serial.tools.list_ports` auf |
| `_connect` / `_disconnect` | Öffnen/schließen `serial.Serial`, verwalten den Empfangs-Thread |
| `_recv_loop` | Daemon-Thread: liest, puffert zeilenweise, übergibt (alle RX werden in Lime angezeigt — keine Unterscheidung zum gedimmten Log) |
| `_send_raw` | Schreibt rohe Bytes mit hex-formatierter Log-Zeile |
| `_send_text` | Liest das Eingabefeld, sendet als UTF-8-Text + `\n` |
| `_send_hex` | Parst durch Leerzeichen getrennte Hex-Tokens, ruft `_send_raw` auf |

---

## Toolübergreifender Funktionsvergleich

| Funktion | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| Tkinter-GUI | ✓ | ✓ | ✓ |
| Zeitgestempeltes Log mit Farbcodierung | ✓ | ✓ | ✓ |
| Manuelle Eingabe von Textbefehlen | ✓ | ✓ | ✓ |
| Hex-Byte-Sender | ✓ | ✓ | ✓ |
| Einzelbyte-Echtzeitbefehle | ✓ | ✓ | ✓ |
| Button zum Löschen des Logs | ✓ | ✓ | ✓ |
| Vorbelegung von CLI-Argumenten | ✓ | ✓ | ✓ |
| Dialog für fehlende Abhängigkeiten | ✓ | ✓ | ✓ |
| BLE-Gerätescanner (RSSI + Servicefilter) | ✓ | — | — |
| GATT-Gerätenamensauflösung (0x2A00) | ✓ | — | — |
| asyncio-Event-Loop-Thread | ✓ | — | — |
| MTU-bewusstes Chunking in 20-Byte-Schreibvorgängen | ✓ | — | — |
| Notify-Registrierung auf der RX-Characteristic | ✓ | — | — |
| Auflistung der COM-Ports | — | ✓ | ✓ |
| Baudraten-Auswahl (9600–921600) | — | ✓ | ✓ |
| Wiedergabe der FluidNC-Init-Sequenz | ✓ | ✓ | — |
| Gedimmter Log-Stil für `[…]`-Zeilen des Handbediengeräts | ✓ | ✓ | — |
| grblHAL MPG-/AR-Toggle-Buttons | — | — | ✓ |

---

## Datenflussdiagramme

### BLE-Client (`fluidnc_ble.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter-Benutzeroberfläche
    participant BLE as BLE-asyncio-Thread
    participant Pendant as ESP32-Pendant-BLE-GATT-Server

    User->>UI: Auf Scan klicken
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 s
    Pendant-->>BLE: Advertisement - Dienst 0xFFF0
    BLE->>UI: _on_scan_done - Combobox mit Stern markiertes Gerät vorausgewählt

    User->>UI: Auf Connect klicken
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: Connected
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - Status "Connected" limettengrün

    User->>UI: Klicken Sie auf "? Status query"
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: Lime-Zeile im Protokoll
```

### SPP-Clients (`fluidnc_bt.py` / `grblhal_bt.py`)

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter-Benutzeroberfläche
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP Server

    User->>UI: Auf Connect klicken - COM5 mit 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: recv_thread-Daemon starten

    loop Empfangsschleife
        RX->>Port: ser.read(256)
        Port-->>RX: Bytes vom Handbediengerät
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: Auf "! Feed hold" klicken
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: Auf Full sequence klicken
    UI->>UI: Daemon-Thread starten
    loop INIT_COMMANDS mit 200 ms Abstand
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

---

## Gegenstücke der Firmware-Transporte

Diese Desktop-Tools testen die entsprechenden Firmware-Module auf dem Gerät:

| Desktop-Tool | Firmware-Modul | Quellpfad |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

Der BLE-GATT-Server auf der Firmware-Seite registriert denselben Service (`0xFFF0`) und dieselben Characteristics (`0xFFF1` Benachrichtigung, `0xFFF2` Schreiben), mit denen sich `fluidnc_ble.py` verbindet. Der von `ESP3DBTSerialClient` bereitgestellte SPP-Server ist das, womit sich das Betriebssystem verbindet und das es gegenüber `fluidnc_bt.py` und `grblhal_bt.py` als COM-Port erscheint.

Siehe [`bluetooth_ble.md`](bluetooth_ble.md) und [`bluetooth_serial.md`](bluetooth_serial.md) für den Lebenszyklus auf dem Gerät, die Details der FreeRTOS-Tasks und die Zustandsmaschine für die Verbindung.

> **Erinnerung zur Build-Einschränkung** — Bluetooth und WiFi schließen sich auf diesem Board gegenseitig aus (kein PSRAM). Ein Build des Handbediengeräts mit aktivem BT-Transport hat WiFi deaktiviert. Siehe `cmake/sanity_check.cmake` und die Ressourcenmatrix der Funktionen in der Projektdokumentation.

---

## Abhängigkeiten & Installation

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nPython-Standardbibliothek - keine Installation erforderlich"]
    PYSERIAL --> TKINTER
```

| Werkzeug | Installationsbefehl | Minimales Python |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` ist Teil der Python-Standardbibliothek. Unter Debian/Ubuntu Linux ist möglicherweise ein separates Paket erforderlich: `sudo apt install python3-tk`.

---

## Verwendung

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**Typischer Arbeitsablauf:**
1. Klicken Sie auf **Scan** — sammelt 8 s lang BLE-Advertisements und löst die Namen über GATT für nicht benannte Geräte auf.
2. Geräte, die den Service `0xFFF0` advertisen, werden mit **★** markiert und nach oben sortiert; wählen Sie eines aus.
3. Klicken Sie auf **Connect** — registriert Benachrichtigungen auf `0xFFF1` (RX-Charakteristik).
4. Verwenden Sie **Real-time commands** für die sofortige Steuerung mit einzelnen Bytes (`?`, `!`, `~`, Soft-Reset, Jog-Abbruch).
5. Verwenden Sie die einzelnen Buttons **Init sequence** oder **▶ Full sequence**, um den Startablauf des Handbediengeräts erneut auszuführen.
6. Geben Sie beliebigen G-Code oder `$`-Befehle in das Feld **Command** ein und drücken Sie Enter oder **Send**.
7. Verwenden Sie das Feld **Hex** für die Injektion von Rohbytes (z. B. `18` für `\x18` Soft-Reset).

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**Hinweis zur Plattform:** Unter Windows das Handbediengerät über *Bluetooth & devices → Add device* koppeln. Nach dem Koppeln wird im Device Manager unter *Ports (COM & LPT)* ein neuer COM-Port angezeigt. Unter Linux/macOS den BlueZ-Stack (`rfcomm bind`) oder die D-Bus-API von BlueZ verwenden, um ein `/dev/rfcomm*`-Gerät zu erstellen und es in der Dropdown-Liste auszuwählen.

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**Ablauf des grblHAL-MPG-Tokens:**
1. Verbindung mit dem SPP-COM-Port des Handbediengeräts herstellen.
2. Auf **0x8B — MPG toggle** klicken, um das MPG-Handbediengerät-Token zu beanspruchen.
3. Die Firmware antwortet mit einem Statusbericht, der bestätigt, dass der MPG-Modus aktiv ist.
4. Jog-Befehle senden oder `?` verwenden, um den Status abzufragen.
5. Erneut auf **0x8B** klicken, um das Token freizugeben, wenn die Arbeit beendet ist.

---

## Farbschema des Logs

Alle drei Werkzeuge verwenden dieselbe Farbkonvention:

| Farbe | Tag | Bedeutung |
|---|---|---|
| Cyan | `tx` | Vom PC an das Handbediengerät gesendete Daten |
| Hellgrün | `rx` | Vom Handbediengerät empfangene Antworten der CNC-Firmware |
| Dunkles Grau `#606060` | `rx_log` | Interne Logzeilen des Handbediengeräts, die mit `[` beginnen — nur FluidNC-Werkzeuge |
| Gelb | `info` | Verbindungsereignisse, Scan-Ergebnisse, Abschnittsüberschriften |
| Rot | `err` | Fehler, Verbindungsverlust, ungültige Eingabe |

---

## Verwandte Dokumentation

- [`tools_communication_clients.md`](tools_communication_clients.md) — übergeordnetes Modul; Übersicht aller Kommunikations-Client-Werkzeuge
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — `ESP3DBTBleClient`-Firmware-Modul auf dem Gerät (GATT-Server-Lebenszyklus, FreeRTOS-Task)
- [`bluetooth_serial.md`](bluetooth_serial.md) — `ESP3DBTSerialClient`-Firmware-Modul auf dem Gerät (SPP-Server-Lebenszyklus, GAP/SPP-Callbacks)
- [`Communication_Transports.md`](Communication_Transports.md) — Übersicht aller Transportmodule
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — CNC-Firmware-Simulator auf der PC-Seite (seriell, ergänzendes Werkzeug)
