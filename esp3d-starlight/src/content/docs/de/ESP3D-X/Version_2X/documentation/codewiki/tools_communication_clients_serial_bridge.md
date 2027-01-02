---
title: "Serial Bridge Tool"
---

# Serial Bridge Tool

Die **Serial Bridge** ist ein Entwicklungs- und Debugging-Werkzeug auf PC-Seite, das einen transparenten, bidirektionalen Datenkanal zwischen zwei seriellen/USB-Ports herstellt. Ihr Hauptanwendungsfall ist das gleichzeitige Verbinden zweier Geräte mit FluidNC (oder einer kompatiblen CNC-Firmware), damit Entwickler den G-Code-Datenverkehr während der Integrationstests beobachten, weiterleiten und einspeisen können, ohne Änderungen an der Firmware einzuspielen.

Es ist eines von mehreren Kommunikations-Client-Tools im Projekt; siehe [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) für die Bluetooth-Entsprechungen und [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) für WebSocket-basierte Tests.

---

## Inhaltsverzeichnis

1. [Zweck des Moduls](#1-zweck-des-moduls)
2. [Architekturübersicht](#2-architekturübersicht)
3. [Komponentenreferenz](#3-komponentenreferenz)
4. [Thread-Modell](#4-threading-modell)
5. [Datenfluss](#5-datenfluss)
6. [Tastatureingabe und Befehlsverarbeitung](#6-tastatureingabe-und-befehlsverarbeitung)
7. [Konfiguration und CLI](#7-konfiguration--cli)
8. [Plattformspezifische Aspekte](#8-plattformüberlegungen)
9. [Einstellungen der seriellen Schnittstelle](#9-einstellungen-der-seriellen-leitung)
10. [Verwendungsbeispiele](#10-verwendungsbeispiele)
11. [Beziehung zur Firmware](#11-beziehung-zur-firmware)

---

## 1. Zweck des Moduls

| Aspekt | Detail |
|---|---|
| **Datei** | `tools/bridge/serial_bridge.py` |
| **Sprache** | Python 3 |
| **Externe Abhängigkeit** | `pyserial` |
| **Hauptverwendung** | Bidirektionale Weiterleitung zwischen zwei seriellen Schnittstellen eines CNC auf einem Entwickler-PC |
| **Nebenverwendung** | Manuelle G-Code-Injektion in ein aktives Gerät ohne einen separaten Terminal-Emulator |

Das Tool ist bewusst ein eigenständiges Skript ohne Abhängigkeit vom Firmware-Build-System. Es wird direkt von einem Entwickler während des Bring-up der Hardware, bei Integrationstests oder bei der Fehleranalyse des Protokolls aufgerufen.

---

## 2. Architekturübersicht

```mermaid
graph TB
    subgraph PC["Entwickler-PC"]
        subgraph Bridge["SerialBridge-Prozess"]
            KB["Tastatureingabe-Thread"]
            T1["Bridge-Thread\nPort1 → Port2"]
            T2["Bridge-Thread\nPort2 → Port1"]

            Q1["queue1to2"]
            Q2["queue2to1"]
            QK1["keyboard_queue_port1"]
            QK2["keyboard_queue_port2"]

            KB -->|"target=1"| QK1
            KB -->|"target=2"| QK2
            T1 --- Q1
            T1 --- QK1
            T2 --- Q2
            T2 --- QK2
        end

        S1["ser1\n(pyserial)"]
        S2["ser2\n(pyserial)"]

        T1 -->|"lesen / schreiben"| S1
        T1 -->|"schreiben"| S2
        T2 -->|"lesen / schreiben"| S2
        T2 -->|"schreiben"| S1
    end

    subgraph HW1["Gerät A (z. B. FluidNC)"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["Gerät B (z. B. Handbediengerät)"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"USB-Kabel"| UART1
    S2 <-->|"USB-Kabel"| UART2
```

Die Bridge führt drei gleichzeitige Threads in einem einzigen Python-Prozess aus. Die gesamte Koordination zwischen den Threads erfolgt über `queue.Queue`-Objekte — auf keinen gemeinsam genutzten veränderlichen Zustand wird ohne die implizite Synchronisierung der Warteschlange zugegriffen.

---

## 3. Komponentenreferenz

### `SerialBridge`-Klasse

Zentraler Orchestrator. Wird einmal von `main()` instanziiert und mit `start()` gesteuert.

| Mitglied | Typ | Zweck |
|---|---|---|
| `port1_name` / `port2_name` | `str` | OS-Port-Bezeichner (`COM3`, `/dev/ttyUSB0`, ...) |
| `baudrate` | `int` | Baudrate, die auf beide Ports angewendet wird (Standard `115200`) |
| `timeout` | `float` | Timeout pro Lesevorgang in Sekunden (Standard `0.1`) |
| `keyboard_input` | `bool` | Ob der Tastatur-Thread gestartet wird |
| `running` | `bool` | Gemeinsames Stopp-Flag; auf `False` setzen, um alle Threads sauber zu beenden |
| `ser1` / `ser2` | `serial.Serial` | pyserial-Handles für die beiden Ports |
| `queue1to2` / `queue2to1` | `Queue` | Transportieren Daten zwischen den Bridge-Threads |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | Vom Benutzer eingegebene Befehle, die an den entsprechenden Port weitergeleitet werden |
| `target_port` | `int` (1 oder 2) | Welcher Port die per Tastatur eingefügten Befehle erhält |
| `command_history` | `list[str]` | Sammelt gesendete Befehle als Referenz für die Sitzung |

#### Wichtige Methoden

| Methode | Aufgabe |
|---|---|
| `connect()` | Öffnet beide seriellen Schnittstellen mit 8N1, ohne Flusskontrolle. Gibt `False` bei einem Fehler zurück. |
| `disconnect()` | Schließt beide Ports; kann in einem teilweise verbundenen Zustand aufgerufen werden. |
| `bridge_data(source, dest, ..., keyboard_queue)` | Hauptschleife eines Bridge-Threads; liest aus `source`, schreibt nach `dest` und leert die zugehörige Tastatur-Warteschlange. |
| `keyboard_input_thread()` | Liest die Benutzereingabe und gibt sie an `process_command()` weiter. Plattformsübergreifende Implementierung. |
| `process_command(command)` | Leitet Sonder-Keywords (`help`, `exit`, `switch`, `status`, `home`, `unlock`, `reset`) weiter oder gibt rohen Text an `send_command()`. |
| `send_command(command, target_port)` | Hängt `\n` an, kodiert in UTF-8-Bytes und legt es in die entsprechende Tastatur-Warteschlange. |
| `start()` | Startet die Threads und blockiert, bis `running` den Wert `False` annimmt. |

---

### Funktion `main()`

Einstiegspunkt. Parst die CLI-Argumente mit `argparse`, zeigt ein Konfigurationsbanner an und ruft `bridge.start()` auf.

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list or\nno ports given?"}
    B -->|"--list"| C[list_serial_ports\nand exit 0]
    B -->|"keine Ports"| D[list_serial_ports\nand exit 1]
    B -->|"Ports angegeben"| E[Print banner\nInstantiate SerialBridge]
    E --> F[bridge.start]
    F --> G([Prozess wird beendet])
```

---

### Hilfsfunktion `list_serial_ports()`

Verwendet `serial.tools.list_ports.comports()`, um die verfügbaren Ports zu enumerieren und Gerätebezeichnung, Beschreibung, Hersteller und Seriennummer auszugeben. Gibt eine `list[str]` mit Gerätepfaden zurück.

---

## 4. Threading-Modell

```mermaid
sequenceDiagram
    participant M as Hauptthread
    participant T1 as Thread: Port1→Port2
    participant T2 as Thread: Port2→Port1
    participant KB as Thread: Tastatur

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: Sleep-Schleife während der Ausführung

    loop Läuft
        T1->>T1: ser1 lesen (in_waiting)
        T1->>T1: zeilenweise parsen
        T1->>T1: an ser2 schreiben
        T1->>T1: keyboard_queue_port1 leeren → ser1

        T2->>T2: ser2 lesen (in_waiting)
        T2->>T2: zeilenweise parsen
        T2->>T2: in ser1 schreiben
        T2->>T2: keyboard_queue_port2 leeren → ser2

        KB->>KB: stdin lesen
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

Alle drei Threads sind Daemon-Threads. Wenn der Hauptthread aus irgendeinem Grund endet (z. B. unbehandelte Ausnahme), beendet das Betriebssystem die Daemon-Threads automatisch — ein explizites `join()` ist nicht erforderlich.

---

## 5. Datenfluss

### Weiterleitung von Port zu Port

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["bytearray-Puffer erweitern"]
    B --> C{"'\\n' im Puffer?"}
    C -->|ja| D["Vollständige Zeile abschneiden"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["Decodieren & ausgeben\\n[Port1→Port2]"]
    G --> C
    C -->|nein| H{"Puffer > 100 Bytes?"}
    H -->|ja| I["ser2.write(buffer)\\nPuffer leeren"]
    H -->|nein| J["1 ms warten\nnächste Iteration"]
    I --> J
```

> **Hinweis zum Design — Pufferung zeilenweise.** FluidNC antwortet auf G-code und sendet G-code zeilenweise (mit LF beendet). Der Bridge sammelt Bytes, bis ein Zeilenumbruch gefunden wird, und leitet erst dann weiter; so bleibt die Log-Ausgabe konsistent. Die Overflow-Sicherung von 100 Bytes verhindert, dass der Puffer unbegrenzt wächst, wenn ein Gerät eine sehr lange Zeile ohne abschließenden Zeilenumbruch sendet.

### Injizieren von Tastatureingaben

```mermaid
flowchart LR
    KB["Keyboard-Thread"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["bridge_data loop\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["print [Keyboard→PortN]"]
```

Tastaturbefehle werden immer in den **Quell**-Port des Threads geschrieben, der die entsprechende Tastatur-Warteschlange besitzt, wodurch die Richtung eindeutig bleibt.

---

## 6. Tastatureingabe und Befehlsverarbeitung

### Modell der Port-Auswahl

```mermaid
stateDiagram-v2
    [*] --> Port1 : Standardziel
    Port1 --> Port2 : '2' eingeben / port2 / Ctrl+B / Ctrl+S / umschalten
    Port2 --> Port1 : '1' eingeben / port1 / Ctrl+A / Ctrl+S / umschalten
```

### Eingebaute Befehlsweiterleitung

| Eingabe | Sendet an Gerät | Hinweis |
|---|---|---|
| `status` | `?` + `\n` | Echtzeit-Statusanfrage für FluidNC/grbl |
| `home` | `$H` + `\n` | Homing-Zyklus |
| `unlock` | `$X` + `\n` | Alarm entsperren |
| `reset` | `0x18` (Ctrl+X) | Soft-Reset — kein Zeilenumbruch angehängt |
| `switch` / `1` / `2` | — | Ändert nur `target_port` |
| `help` | — | Gibt die Befehlsreferenz auf stdout aus |
| `exit` | — | Setzt `running = False` |
| *(alles andere)* | Rohtext + `\n` | Wird als G-Code-Befehl weitergeleitet |

### Plattformübergreifende Tastaturbehandlung

```mermaid
flowchart TD
    A{Plattform?}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["Zeichenweise\nZeilenakkumulation\nCtrl+A / Ctrl+B / Ctrl+S-Tastenkombinationen"]
    C --> E["Zeilenweise\nvollständiges readline (Select-Timeout 100 ms)"]
    D --> F[process_command]
    E --> F
```

Der Windows-Pfad sammelt die Zeichen manuell, um die Erkennung von Ctrl-Tasten und die Behandlung von Backspace zu ermöglichen. Der Unix-Pfad verwendet `select` mit einem Timeout von 100 ms für einen einfacheren Readline-Ansatz. Infolgedessen muss der Portwechsel unter Unix vollständig mit Textbefehlen (`1`, `2`, `switch`) erfolgen und nicht mit Ctrl-Tastenkombinationen.

---

## 7. Konfiguration & CLI

### Argumente

| Argument | Standard | Beschreibung |
|---|---|---|
| `port1` | *(erforderlich)* | Pfad der ersten seriellen Schnittstelle |
| `port2` | *(erforderlich)* | Pfad der zweiten seriellen Schnittstelle |
| `-b` / `--baudrate` | `115200` | Baudrate (muss mit der Firmware-Einstellung des Geräts übereinstimmen) |
| `-t` / `--timeout` | `0.1` | Lese-Timeout in Sekunden |
| `--no-keyboard` | `False` | Deaktiviert den Thread für die Tastatureingabe; reiner Relais-Modus |
| `--list` | `False` | Verfügbare Ports auflisten und beenden |

### Abhängigkeit

```bash
pip install pyserial
```

Keine weiteren Laufzeitabhängigkeiten außer der Python-Standardbibliothek.

---

## 8. Plattformüberlegungen

| Funktion | Windows | Linux / macOS |
|---|---|---|
| Erfassung von Tastaturzeichen | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Strg+Tasten-Kombinationen | `Ctrl+A` (Port1), `Ctrl+B` (Port2), `Ctrl+S` (Wechsel) | Nicht unterstützt; `1`, `2`, `switch` als Textbefehle verwenden |
| Format des Port-Pfads | `COM3`, `COM10`, ... | `/dev/ttyUSB0`, `/dev/ttyACM0`, ... |
| Raw-Modus des Terminals | Nicht erforderlich | Nicht erforderlich |

---

## 9. Einstellungen der seriellen Leitung

Beide Ports werden mit identischen festen Einstellungen geöffnet, die dem Standard von FluidNC / ESP32 UART entsprechen:

| Parameter | Wert |
|---|---|
| Bytegröße | 8 Bit |
| Parität | Keine |
| Stoppbits | 1 |
| XON/XOFF-Flusskontrolle | Deaktiviert |
| RTS/CTS-Flusskontrolle | Deaktiviert |
| DTR/DSR-Flusskontrolle | Deaktiviert |

Diese Einstellungen entsprechen dem firmwareseitigen seriellen Transport, der in `main/modules/serial/esp3d_serial_config.h` konfiguriert ist. Die Baudrate ist der einzige Wert, der über `-b` angepasst werden muss, wenn die Firmware-Konfiguration nicht dem Standard entspricht.

---

## 10. Verwendungsbeispiele

### Verfügbare Ports auflisten

```bash
python tools/bridge/serial_bridge.py --list
```

### Einfache Bridge (Linux)

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### Einfache Bridge (Windows)

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### Benutzerdefinierte Baudrate

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### Stille Bridge — ohne Tastatur, geeignet für Pipelines in Skripten

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### Interaktive Sitzung — typischer Arbeitsablauf

```
╔════════════════════════════════════════════╗
║   FluidNC Serial Bridge - Bidirectional    ║
╚════════════════════════════════════════════╝

✓ Connected to /dev/ttyUSB0
✓ Connected to /dev/ttyUSB1
Bridge active!

G-code [Port1]> status          <- sends '?' to Port1
[Port1→Port2] <Idle|MPos:0.000,0.000,0.000|FS:0,0>

G-code [Port1]> 2               <- switch target to Port2
   -> Switched to Port2 (/dev/ttyUSB1)

G-code [Port2]> $I              <- send info request to Port2
[Port2→Port1] [VER:3.7.8 FluidNC]

G-code [Port2]> exit
✓ Serial bridge closed.
```

---

## 11. Beziehung zur Firmware

Die serielle Brücke arbeitet vollständig auf der PC-Seite — sie hat keine Build-Zeit-Abhängigkeit von der ESP-IDF-Firmware. Ihre Rolle im Entwicklungs-Workflow ist:

```mermaid
graph LR
    subgraph Firmware["ESP32-Firmware (Gerät)"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["Entwickler-PC"]
        SB["serial_bridge.py\n(dieses Modul)"]
        SIM["fw_simulator.py\n(tools_firmware_simulator)"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n(tools_communication_clients_bt_clients)"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"Loopback / zweiter Port"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`** (`main/modules/serial/esp3d_serial_client.cpp`) — die eingebettete Gegenstelle, die die UART auf dem ESP32 besitzt und `esp3d_serial_rx_task` in ihrer eigenen FreeRTOS-Task ausführt. Die Brücke verbindet sich über USB mit diesem Gerät.
- **`fw_simulator.py`** ([tools_firmware_simulator.md](tools_firmware_simulator.md)) — kann anstelle eines physischen Geräts als zweiter Endpunkt der Brücke verwendet werden und ermöglicht vollständig virtuelle Integrationstests mit simulierten Antworten von FluidNC, grbl oder anderer Firmware.
- **BT-Clients** ([tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)) — alternative Transport-Clients für Tests über Bluetooth SPP (`fluidnc_bt.py`, `grblhal_bt.py`) oder BLE (`fluidnc_ble.py`) anstelle von UART.
- **WebSocket-Test** ([tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)) — wird verwendet, wenn der CNC-Transport über WiFi TCP/WebSocket und nicht seriell erfolgt.

> **Erinnerung zur Exklusivität des Transports:** Im Standard-Firmware-Build ist seriell (UART) der CNC-Transport, und WiFi bedient die WebUI/Remote-Schnittstelle. `SOCKET_CLIENT_SERVICE` und seriell schließen sich auf Build-Ebene gegenseitig aus, was durch `cmake/sanity_check.cmake` erzwungen wird. Das vollständige Verbindungsmodell ist in `docs/architecture/connection_management.md` beschrieben.
