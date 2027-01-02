---
title: "Modul für Kommunikations-Transporte"
---

# Modul für Kommunikations-Transporte

## Zweck

Das Modul `Communication_Transports` (`main/modules/`) stellt alle Implementierungen der CNC-Controller-Verbindungen für die CNC-Handbediengerät-Firmware bereit. Es kapselt das physische Medium und das Netzwerkmedium in einer gemeinsamen Basisklasse `ESP3DClient` und bietet dem GCode-Host sowie dem Befehls-Dispatcher eine einheitliche, prioritätsgesteuerte Schnittstelle für die Nachrichtenwarteschlange – unabhängig davon, welcher Transport aktiv ist.

Jeder Transport ist **unabhängig und gegenseitig ausschließend** bei der Erstellung: Pro Firmware-Image ist genau ein CNC-Link-Transport einkompiliert. Das Modul deckt folgende Transportoptionen ab:

| Transport | Unterpfad | Physisches Medium | Build-Flag |
|---|---|---|---|
| Serial UART | `serial/` | UART-Pins | immer verfügbar |
| Bluetooth SPP | `bt_serial/` | Klassisches Bluetooth | `ESP3D_BT_SERIAL_FEATURE` |
| Bluetooth BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB Serial (OTG) | `usb_serial/` | USB-Host (VCP) | `ESP3D_USB_SERIAL_FEATURE` |
| USB-CDC-Gerät (a14) | `usb_cdc_device/` | Natives USB-Gerät (TinyUSB, CDC #0) | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Socket Client (TCP) | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Socket Server (TCP) | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| WebSocket Client | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

Ein spezieller interner `rendering`-Client (`rendering/`) fungiert als Senke im selben Prozess und leitet Befehle ohne jedes physische Medium direkt an den aktiven GCode-Handler weiter.

---

## Architektur

### Position des Moduls in der Firmware

```mermaid
graph TD
    subgraph Core_Platform["Kernplattform"]
        CMD["esp3dCommands\n(Befehls-Dispatcher)"]
        VALUES["ESP3DValues\n(beobachtbarer Zustand)"]
        SETTINGS["ESP3DSettings\n(NVS)"]
        BASE["ESP3DClient\n(Basisklasse - Warteschlangen + Mutexe)"]
    end

    subgraph Communication_Transports["Kommunikationstransporte (dieses Modul)"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["CNC-Integration"]
        HANDLER["ESP3DGCodeHandlerService\n(FluidNC / grbl / grblHAL)"]
        HOST["ESP3DGCodeHostService\n(Streaming + Flusssteuerung)"]
    end

    subgraph Network["Netzwerk / Hardware"]
        UART["UART-Treiber"]
        BT_STACK["Bluedroid-Stack\n(GAP + SPP / GATTC)"]
        USB_STACK["USB-Host + CDC-ACM\nVCP-Treiber"]
        LWIP["lwIP BSD-Sockets"]
        WS_LIB["esp_websocket_client\n(RFC 6455)"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"route"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"NVS liest bei begin()"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### Gemeinsam genutzter Transport-Vertrag

Alle Transports implementieren dieselbe Lebenszyklus-Schnittstelle, die von `ESP3DClient` geerbt wird:

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### Datenfluss (alle Transports, gleiches Muster)

```mermaid
sequenceDiagram
    participant CNC as CNC-Controller
    participant Transport as Aktiver Transport<br/>(RX-Task / Callback)
    participant RXQueue as RX-Warteschlange<br/>(ESP3DClient)
    participant Handle as handle()<br/>(Hauptschleife)
    participant CMD as esp3dCommands
    participant TXQueue as TX-Warteschlange<br/>(ESP3DClient)

    CNC->>Transport: Rohe Bytes / Frame
    Transport->>Transport: Zusammenstellung der Zeile im Puffer
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: Bytes / Frame senden
```

### Zustandsmaschine für den Verbindungsstatus (gemeinsam für alle Transports)

```mermaid
stateDiagram-v2
    [*] --> U : Nicht gestartet
    U --> T : begin() / connect() aufgerufen
    T --> C : Firmware identifiziert\n(Antwort auf Init-Befehl empfangen)
    T --> QM : Verbindung fehlgeschlagen / Zeitüberschreitung
    C --> QM : Verbindung verloren / Zeitüberschreitung bei Inaktivität
    C --> A : Authentifizierung fehlgeschlagen (BT/BLE)
    QM --> T : Automatischer Wiederverbindungsversuch
    QM --> [*] : end() aufgerufen
    C --> [*] : end() aufgerufen

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### Gegenseitige Ausschlüsse zur Build-Zeit

```mermaid
graph LR
    SERIAL["Serielle UART\n(Standard-CNC-Verbindung)"]
    BTS["BT seriell SPP"]
    BLE["BT BLE GATT"]
    USB["USB seriell"]
    CDC["USB-CDC-Gerät"]
    SOCLIENT["Socket-Client\n(WiFi CNC)"]
    SOSERVER["Socket-Server\n(WiFi lauscht)"]
    WSC["WebSocket-Client\n(WiFi WS CNC)"]

    BTS -- "ohne PSRAM:\ngegenseitig ausgeschlossen" --> WIFI["WiFi-Transporte\n(SOC / SOSERVER / WSC)"]
    BLE -- "ohne PSRAM:\ngegenseitig ausgeschlossen" --> WIFI
    BTS -- "ein BT-Funkmodul" --- BLE
    SOCLIENT -- "gleiche CNC-über-WiFi-Rolle" --- SOSERVER
    SOCLIENT -- "gleiche CNC-über-WiFi-Rolle" --- WSC
    SOSERVER -- "gleiche WiFi-CNC-Rolle" --- WSC
    USB -- "ein OTG-Controller\n(Host vs. Gerät)" --- CDC
```

> Die Ausschlüsse werden zur Build-Zeit durch `cmake/sanity_check.cmake` erzwungen. Siehe `docs/features/feature_resource_matrix.md` für die vollständige Kompatibilitätsmatrix.

---

## Kernkomponenten

### `ESP3DSerialClient` — `main/modules/serial/`

UART-Transport (die Standard-CNC-Verbindung). Führt einen eigenen FreeRTOS-RX-Task (`esp3d_serial_rx_task`) aus. Unterstützt das Ändern der Baudrate zur Laufzeit (`change_baud_rate()`) und das Vertauschen der RX/TX-Pins (`swap_rx_tx()`). Implementiert einen Watchdog mit 10-s-Ping / 30-s-Inaktivitäts-Timeout. Gibt bei `begin()` den Speicher des Bluetooth-Controllers frei, wenn keine BT-Funktion aktiv ist (~70 KB DRAM stehen wieder zur Verfügung).

Wichtige Dateien:
- `main/modules/serial/esp3d_serial_client.h` — Klasse `ESP3DSerialClient`
- `main/modules/serial/esp3d_serial_client.cpp` — Implementierung + FreeRTOS-Task
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

Bluetooth-Classics-SPP-Transport. Verwaltet den Lebenszyklus des Bluedroid-Stacks (Controller → Bluedroid → GAP → SPP). Unterstützt das Scannen von Geräten (`scan()`), die veraltete PIN-Authentifizierung, das Löschen der Bonding-Verbindungen und die automatische Wiederverbindung mit exponentiellem Back-off (5 Versuche, 5 s → 80 s). Gibt bei `begin()` den BLE-Speicher frei.

Wichtige Dateien:
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — Klasse `ESP3DBTSerialClient`
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — GAP/SPP-Callbacks + Lebenszyklus
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice` (Scan-Ergebnis)
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

BLE-GATT-Client-Transport für den UART-over-BLE-Service mit der UUID `0xFFF0` (Protokoll des BTT-Moduls). Handelt die MTU aus (Standard 247 Bytes), ermittelt die Handles von Service und Characteristics, aktiviert Benachrichtigungen über die CCCD und fragmentiert TX-Frames nach MTU−3. Implementiert Pairing mit Secure Connections, MITM-Schutz und Passkey-Unterstützung.

Wichtige Dateien:
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — Klasse `ESP3DBTBleClient`
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — GAP/GATTC-Callbacks + Lebenszyklus
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

Zweischichtiger USB-Seriell-Transport. Die Hardware-Treiberschicht (`hardware/drivers_usb_otg/usb_serial/`) verwaltet die USB-OTG-PHY des ESP32-S3 im Host-Modus, installiert den CDC-ACM-Host-Treiber und registriert sechs VCP-Chipsatz-Treiber (FT23x, CP210x, CH34x integriert; PL2303, CH9102, STM32 benutzerdefiniert). Die Anwendungsschicht (`main/modules/usb_serial/`) übernimmt das Verbindungs-Polling, die RX-Pufferung und die Einbindung in die GCode-Pipeline.

Wichtige Dateien:
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — PHY-Initialisierung, Task, VCP-Registrierung
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — Klasse `ESP3DUsbSerialClient`
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — Verbindungs-Task + Callbacks

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

Client auf CDC #0 des TinyUSB-Dual-CDC-Treibers (CDC #1 führt die Logs, siehe [logging_backends.md](logging_backends.md)). Das Board ist hier das USB-**Gerät**; bei USB Serial ist es der Host. Zwei Rollen, je nach ausgewähltem Output-Client:

| Rolle | Wann | Verhalten |
|---|---|---|
| Befehlskanal (Standard) | Der Output-Client ist nicht `usb_cdc_device` | Ein PC-Terminal sendet ESP3D-Befehle und G-Code und erhält die direkten Antworten sowie eine Monitoring-Kopie der `all_clients`-Broadcasts, solange es den Port offen hält (DTR). Gleiches Modell wie der Telnet-Client `socket_server`. Aktiviert mit `[ESP935]` (ENABLE / DISABLE beim nächsten Boot, CLOSE bis zum Boot oder ENABLE) |
| CNC-Verbindung | `[ESP950]USB-CDC` (Output-Client `usb_cdc_device`) | Der USB-Host ist hier die Maschinenseite; derselbe Vertrag wie beim Client `usb_serial`: Init-Befehl (`$I…`) einmal pro Verbindung, Ping-/Inaktivitätszyklus, Verbindungsstatus, jede G-Code-Zeile in der Warteschlange (kein Observer-Drop). Wird von `ESP3DXStream` gestartet, unabhängig davon, was `[ESP935]` sagt. Der Host muss DTR setzen |

- `isConnected()`: enumeriert, nicht im Suspend-Modus und DTR gesetzt; `canSendData()` = gestartet und verbunden.
- Eigener FreeRTOS-Task (`readData()`: Sitzungsverfolgung, wartet bis zu 10 ms auf Daten); statischer Puffer zum Zusammensetzen von Zeilen (`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`, 512 auf den 1,47"-Boards), keine Speicherallokation im RX-Pfad; Treiber-Overruns werden gemeldet.
- Authentifizierung (wenn die serielle Authentifizierung nicht deaktiviert ist): `pwd=`-Behandlung pro Zeile über `esp3dCommands.checkCommandChannelLine()`; `logout()` für `[ESP500]LOGOUT`.
- Build-Regeln (`cmake/sanity_check.cmake`): nur ESP32-S2 / S3; das Board muss dies ausdrücklich aktivieren (`BOARD_USB_CDC_DEVICE_SUPPORTED`, USB-Stecker an den nativen GPIO19/20, sofern diese Pins frei sind); exklusiv zu `USB_SERIAL_SERVICE` (Host und Gerät teilen sich einen OTG-Controller). Heute entscheiden sich nur die beiden 1,47"-Boards dafür (`sdkconfig.usb_cdc_device`).

Vollständige Beschreibung: [usb_cdc_device.md](usb_cdc_device.md). Treiber: siehe auch [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md), "Native USB Device".

### `ESP3DSocketClient` — `main/modules/socket_client/`

WiFi-TCP-Client-Transport (Telnet-Stil). Implementiert eine selbstheilende RX-Task, die nicht blockierende `connect()` / `recv()` / `send()`-Schleifen ohne externe Orchestrierung ausführt. Schützt vor einem zu frühen Aufruf von `getaddrinfo()` (schneller `inet_aton()`-Pfad für reine IPs). Wendet ein EAGAIN-Retry-Budget von 5 s bei überlastetem WiFi-TX und einen Inaktivitäts-Timeout von 30 s an.

Wichtige Dateien:
- `main/modules/socket_client/esp3d_socket_client.h` — `ESP3DSocketClient`-Klasse
- `main/modules/socket_client/esp3d_socket_client.cpp` — RX-Task + Zustandsmaschine

### `ESP3DSocketServer` — `main/modules/socket_server/`

WiFi-TCP-Server-Transport. Nimmt bis zu zwei gleichzeitige eingehende Telnet-Clients an. Führt pro Sitzung eine optionale Authentifizierung durch (`ESP3D_AUTHENTICATION_FEATURE`). Leitet Unicast-Antworten (über den Socket-fd) und Broadcast-Nachrichten an die verbundenen Clients weiter.

Wichtige Dateien:
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` + `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — Accept-Schleife + RX/TX-Dispatch

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

WiFi-WebSocket-Client-Transport (WS/WSS). Basiert auf dem mitgelieferten `components/esp_websocket_client/` (RFC 6455). Unterstützt ein `webui-v3`-Binär-Subprotokoll für die FluidNC-Kompatibilität. Entkoppelt den IDF-Event-Callback-Kontext von der RX-Task mithilfe einer FreeRTOS-Chunk-Warteschlange (`WsChunk`, 128 Bytes pro Slot, Tiefe 24).

Wichtige Dateien:
- `main/modules/websocket_client/esp3d_websocket_client.h` — `ESP3DWebsocketClient`-Klasse
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — Event-Handler + RX-Task
- `components/esp_websocket_client/esp_websocket_client.c` — mitgelieferter WS-Transport

### `ESP3DRenderingClient` — `main/modules/rendering/`

Interner Sink im selben Prozess. Empfängt Nachrichten von `esp3dCommands` und stellt sie direkt `esp3dGcodeHandler.processCommand()` zu, über eine FreeRTOS-Task, die in 10-ms-Intervallen abfragt. Kein externer Endpunkt — wird verwendet, um lokal gesendete GCode-Befehle direkt auf dem Handbediengerät selbst weiterzuleiten.

Wichtige Dateien:
- `main/modules/rendering/esp3d_rendering_client.h` — `ESP3DRenderingClient`-Klasse
- `main/modules/rendering/esp3d_rendering_client.cpp` — FreeRTOS-Task + Dispatch

---

## Referenzen

### Architekturdokumentation

- `docs/architecture/connection_management.md` — gemeinsame Initialisierungssequenz, `"U"/"T"/"C"/"?"/"A"`-Statuscodes und transportübergreifendes Verbindungsmodell
- `docs/architecture/gcode_host_architecture.md` — GCode-Host-Integration und Init-Befehlssequenz, die von allen Transports verwendet wird
- `docs/architecture/gcode_host_streaming_flow.md` — Flusssteuerung und In-Flight-Cap-Mechanismus, relevant für TX aus den Transports

### Funktions- & Ressourcenbeschränkungen

- `docs/features/feature_resource_matrix.md` — vollständige Transport-Kompatibilitätsmatrix, WiFi/CNC-SKU-Modell, Ressourcen-Ticket-Abrechnung
- `docs/guides/esp32_memory_constraints.md` — Heap-Fragmentierung, RAM-Budget WiFi vs. BT, Allokationsregeln

### Wichtige Quelldateien

| Datei | Rolle |
|---|---|
| `main/core/includes/esp3d_client.h` | `ESP3DClient`-Basisklasse — Dual-Deque-Warteschlangen, Nachrichten-Lebenszyklus |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands` — leitet empfangene Nachrichten an Handler weiter |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings` — NVS-Lesezugriffe bei `begin()` |
| `main/modules/values/esp3d_values.h` | `ESP3DValues` — Observables `connection_status` / `server_status` |
| `cmake/sanity_check.cmake` | Durchsetzung der gegenseitigen Ausschlussbedingungen zur Build-Zeit |

## Verwandte Module

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## Design-Dokumente (Repository)

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
