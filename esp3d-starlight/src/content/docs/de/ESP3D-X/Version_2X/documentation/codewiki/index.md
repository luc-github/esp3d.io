---
title: "Übersicht über das ESP3D-X-Repository"
---

# Übersicht über das ESP3D-X-Repository

## Zweck

`ESP3D-X` ist ein ESP-IDF-5.x-Firmware-Projekt für ein CNC-Handbediengerät mit Touchscreen, das auf ESP32/ESP32-S3-Hardware läuft. Es stellt eine Handbediengerät-Benutzeroberfläche mit mehreren Transportschichten und mehreren Firmware-Zielen für CNC-Maschinen bereit, die von FluidNC, grbl oder grblHAL gesteuert werden. Die Firmware übernimmt das GCode-Streaming in Echtzeit, die Anzeige des Maschinenstatus, die Jog-Steuerung, das Antasten, die Dateiverwaltung und den Fernzugriff — alles auf einem einzigen leistungsbegrenzten MCU ohne externen PSRAM auf dem primären Ziel-Board.

---

## End-to-End-Architektur

### Modulübersicht auf oberster Ebene

```mermaid
graph TD
    subgraph Host["Host / Entwicklermaschine"]
        TOOLS["Build & Development Tools\ntools/ · build_scripts/\nui_studio · fw_simulator · comm clients"]
    end

    subgraph ESP32["ESP32 / ESP32-S3-Zielplattform"]
        subgraph BSP["Board Support Package\nboards/*/components/bsp/"]
            BOARD["board_init.c\nDisplay · Touch · LVGL tick\nButtons · Encoder · Potentiometer"]
        end

        subgraph HAL["Hardware Peripheral Drivers\nhardware/"]
            DISP["Display drivers\nSPI · I80 · RGB"]
            TOUCH["Touch drivers\nFT5x06 · FT6336U · GT911 · XPT2046"]
            INPUT["Physical inputs\nButtons · Encoder · Switch · Potentiometer"]
            BUZZ["Buzzer\nLEDC PWM"]
        end

        subgraph CORE["Core Platform & Infrastructure\nmain/core/ · components/esp3d_log/"]
            ENTRY["app_main → ESP3DX::begin()"]
            SETTINGS["ESP3DSettings (NVS)"]
            VALUES["ESP3DValues\nObservable pub/sub bus"]
            CMD["ESP3DCommands\n[ESPxxx] handlers"]
            LOG["esp3d_log\nMacros · Backends · Hooks"]
            TRANS["ESP3DTranslationService\nLNG1 binary blobs"]
        end

        subgraph UI["UI Framework & Screens\nmain/display/"]
            UICORE["UIManager · ESP3DXUi\ntft_ui_task (Core 1)"]
            THEME["Theme system\n26 semantic tokens · 4 themes"]
            RES["esp3d_resources\nFlash partition XIP"]
            COMP["Reusable components\nCircularMenu · ListMenu\nPanel · VirtualButtons · Keyboard"]
            SCREENS["Screens\nSplash · Main · Jog · Status\nFiles · Probe · Settings · …"]
            CNC_UI["CNC-specific UI\ncnc/fluidnc · cnc/grbl · cnc/grblhal"]
        end

        subgraph CNC["CNC Firmware Integration\nmain/modules/gcode_host/ · main/target/"]
            GHOST["ESP3DGCodeHostService\nDual queue · State machine\nFlow control gates"]
            HANDLER["ESP3DGCodeHandlerService\nFluidNC / grbl / grblHAL\nProtocol parser"]
            FLOW["gcodeHostFlow*\nOk credit · Planner · RX window"]
        end

        subgraph TRANSPORT["Communication Transports\nmain/modules/"]
            SER["Serielle UART"]
            BTS["BT SPP"]
            BLE["BT BLE GATT"]
            USB["Serielle USB-OTG"]
            SOCK["Socket TCP"]
            WSC["WebSocket-Client"]
        end

        subgraph NETWORK["Network & Web Services\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["HTTP Server\nWebUI · Files · WebDAV"]
            WSRV["WebSocket Server\nWebUI · Data stream"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["Storage & Configuration\nmain/modules/filesystem/"]
            FLASH["Flash FS\n/fs (FAT or LittleFS)"]
            SD["SD Card\n/sd (SPI or SDIO)"]
            UPD["Update Service\nBoot-time SD update"]
            CFG["Config File\nINI parser"]
        end
    end

    TOOLS -->|idf.py build / flash| ESP32
    BOARD --> HAL
    ENTRY --> CORE
    CORE --> VALUES
    VALUES --> UI
    VALUES --> CNC
    UICORE --> COMP
    COMP --> SCREENS
    SCREENS --> CNC_UI
    CNC_UI --> GHOST
    GHOST <--> HANDLER
    HANDLER --> VALUES
    GHOST --> TRANSPORT
    TRANSPORT <-->|UART-Bytes| CNC_HW["CNC Controller\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["Log Backends\nSD · UART2 · Telnet · WebSocket"]
```

---

### Start- und Initialisierungsablauf

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF-Runtime
    participant Main as app_main (Core 0)
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant UI as tft_ui_task (Core 1)
    participant NET as networkTask (Core 0)
    participant STR as streamTask (Core 0)

    IDF->>Main: app_main()
    Main->>X: ESP3DX::begin()
    X->>X: esp3d_log_init()
    X->>X: nvs_flash_init()
    X->>BSP: board_init() - Display · Touch · LVGL-Tick
    X->>X: ESP3DSettings::validate / NVS zurücksetzen
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: tft_ui_task auf Core 1 binden und starten
    UI->>UI: UIManager::initialize() - Ressourcen laden / Design
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - SD-Update-Prüfung
    X->>STR: ESP3DXStream::begin() - GCode-Pipeline
    X->>NET: ESP3DXNetwork::begin() - WiFi oder BT
    loop Jeder LVGL-Tick (Core 1)
        UI->>UI: ESP3DValues::handle() - Update-Warteschlange abarbeiten
        UI->>UI: lv_timer_handler()
    end
```

---

### Kern-Datenfluss

```mermaid
flowchart LR
    subgraph Inputs["Benutzereingaben (Core 1)"]
        TOUCH2["Touch / Tasten\nEncoder / Schalter"]
    end

    subgraph UILayer["UI-Schicht (Core 1)"]
        SCR["Aktive Ansicht\n(Jog / Status / Dateien / …)"]
    end

    subgraph Bus["ESP3DValues\n(beobachtbarer Bus)"]
        PUB(("veröffentlichen\nset_value()"))
        SUB(("registrieren\nCallback"))
    end

    subgraph CNCLayer["CNC-Integration (Core 0)"]
        GH["GCodeHostService\nScheduler + Flusssteuerung"]
        PARSE["GCodeHandlerService\nProtokoll-Parser"]
    end

    subgraph Wire["Transport"]
        UART["UART / BT / USB\n/ TCP / WS"]
    end

    subgraph HW["CNC-Controller"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|flussgesteuertes TX| UART
    UART <-->|Bytes| FW
    FW -->|Statusmeldungen / ok| UART
    UART -->|RX-Leitung| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|Callback auf Core 1| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### Aufbau der FreeRTOS-Tasks

```mermaid
graph LR
    subgraph Core0["Kern 0"]
        NET2["networkTask\nWiFi-Lebenszyklus + Start der Dienste"]
        STREAM["streamTask\nGCode-Host + Transport-Verteilung"]
        RXSER["esp3d_serial_rx_task\noder BT / USB / Socket-Empfangs-Task"]
    end

    subgraph Core1["Kern 1"]
        LVGL2["tft_ui_task\nLVGL-Handler · Bildschirmaktualisierungen"]
    end

    subgraph Shared["Gemeinsam (Mutex-geschützt)"]
        VAL2["ESP3DValues"]
        SET2["ESP3DSettings (NVS)"]
        GFS2["GlobalFileSystem"]
        LOG2["esp3d_log"]
    end

    NET2 <--> VAL2
    STREAM <--> VAL2
    LVGL2 <--> VAL2
    NET2 <--> SET2
    STREAM <--> GFS2
    LVGL2 <--> SET2
```

---

### Zustandsmaschine für die GCode-Flusskontrolle der CNC

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : keine ausstehende Anfrage
    read_cursor --> send_gcode_command : Zeile gelesen
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : Obergrenze für laufende Anfragen erreicht
    send_gcode_command --> ready_to_read_cursor : Credits ok
    wait_for_ack --> ready_to_read_cursor : ok empfangen
    wait_for_ack --> error : Timeout 10 s
    ready_to_read_cursor --> paused : Pause angefordert
    paused --> ready_to_read_cursor : Fortsetzen
    error --> end
    end --> [*]
```

---

### Transportauswahl (Build-Zeit)

```mermaid
graph TD
    BUILD["CMakeLists.txt\nfeature flags"]

    BUILD --> SER2["Serial UART\n(default)"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "ohne PSRAM: gegenseitig ausgeschlossen" --> WIFI2["WiFi transports\n(SOC / WSC)"]
    BLE2 -- "ohne PSRAM: gegenseitig ausgeschlossen" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\nenforces all exclusions"]
    BUILD --> SANITY
```

---

### Produktmodell WiFi / CNC

```mermaid
graph LR
    subgraph SKU_A["SKU A - Serielles CNC + WiFi-Fernbedienung"]
        SA_CNC["Seriell / USB UART → CNC-Controller"]
        SA_WIFI["WiFi → HTTP-WebUI · WS-Daten · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - Nur WiFi-CNC"]
        SB_CNC["Socket-Client TCP → CNC-Controller"]
        note["WebUI · SSDP · WS-Server DEAKTIVIERT\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - Bluetooth-CNC"]
        SC_CNC["BT SPP oder BLE → CNC-Controller"]
        SC_note["WiFi DEAKTIVIERT (ohne PSRAM)\nnur ~10 KB Heap verfügbar"]
    end
```

---

## Referenz zu den Kernmodulen

| Modul | Pfad | Hauptdokumentation |
|---|---|---|
| **Board-Unterstützungspakete** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **Treiber für Hardware-Peripherie** | `hardware/` | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| **Kernplattform und Infrastruktur** | `main/core/`, `components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`, `docs/guides/esp3d_log_guide.md` |
| **UI-Framework und Ansichten** | `main/display/` | `docs/architecture/screens_architecture.md`, `docs/architecture/screen_transitions_flow.md`, `docs/ui_resources/theme_palette.md`, `docs/ui_resources/ui_style_guide.md` |
| **CNC-Firmware-Integration** | `main/modules/gcode_host/`, `main/target/` | `docs/architecture/gcode_host_architecture.md`, `docs/architecture/gcode_host_streaming_flow.md` |
| **Kommunikationstransporte** | `main/modules/serial/`, `bt_serial/`, `bt_ble/`, `usb_serial/`, `usb_cdc_device/`, `socket_client/`, `websocket_client/` | `docs/architecture/connection_management.md`, `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **Netzwerk- und Webdienste** | `main/modules/network/`, `wifi/`, `http/`, `websocket_server/`, `mdns/`, `ssdp/` | `docs/features/feature_resource_matrix.md`, `docs/features/mdns.md` |
| **Speicher und Konfiguration** | `main/modules/filesystem/`, `update/`, `config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`, `docs/ui_resources/development.md` |
| **Build- und Entwicklungstools** | `tools/` | `docs/guides/tools.md`, `docs/guides/board_build_guidelines.md` |
| **Log-Backends** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### Wichtige Architekturdokumente

| Dokument | Thema |
|---|---|
| `docs/architecture/connection_management.md` | Transportlebenszyklus, Verbindungsstatus (`U/T/C/?/A`) |
| `docs/architecture/gcode_host_architecture.md` | Trennung von Kern- und CNC-Domäne, CMake-Einbindung |
| `docs/architecture/gcode_host_streaming_flow.md` | Zustandsmaschine, Pause/Fortsetzen/Abbruch, Flow-Gates |
| `docs/architecture/esp3d_message_priority_system.md` | Nachrichten-Routing: normal gegenüber hoher Priorität |
| `docs/architecture/screens_architecture.md` | Registrierung von Ansichten, Basis `GenericScreen` |
| `docs/architecture/screen_transitions_flow.md` | Sicheres Idiom für timerbasierte Übergänge |
| `docs/architecture/Input_system.md` | Pipeline für Encoder, Tasten, Schalter und Potentiometer |
| `docs/architecture/display_drivers.md` | SPI/I80/RGB-Treiber-Stack, Berechnung der Ausrichtung |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | SD-Bus-Arbitrierung zwischen ESP32 und MCU |
| `docs/features/feature_resource_matrix.md` | Funktionskompatibilität, WiFi/CNC-SKU-Modell |
| `docs/guides/esp32_memory_constraints.md` | Heap-Fragmentierung, RAM-Budgets im ungünstigsten Fall |
| `docs/guides/esp3d_log_guide.md` | Logging-Makros, Backends, Laufzeit-Hooks |
| `docs/ui_resources/development.md` | Binärformat der `ui_resources`-Partition, SD-Update-Pipeline |
| `docs/ui_resources/theme_palette.md` | 26 semantische Farb-Tokens, RGBA-Werte pro Design |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles`-Architektur, Katalog der `apply*`-Funktionen |
| `docs/guides/ui_resources_guide.md` | Hinzufügen von Icons und Schriftarten, Workflow für SD-Karten-Updates |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Physische Hardware-Referenz des Handbediengeräts |

### Build-Befehle

```bash
# Build for a specific board/variant
idf.py build

# Flash and monitor
idf.py flash monitor

# Multi-board build (via build manager)
python tools/build_scripts/build_mgr.py

# Generate UI resources partition
python tools/build_scripts/generate_resources.py

# Launch UI Studio (theme/image/font editor)
cd tools/ui_studio && python app.py
```

---

## Moduldokumentation

| Modul | Inhalt |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Die 18 unterstützten Boards: BSP, Factory-Apps, Bootloader, Build-Skripte |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Display-Treiber (SPI/I80/RGB), Touch, physische Eingänge, Busse, Buzzer |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | Einstiegspunkt, esp3d_core, [ESPxxx]-Befehle, beobachtbare Werte, Logs, Übersetzungen |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | LVGL-Framework, wiederverwendbare Komponenten, generische und CNC-Ansichten (FluidNC/grbl/grblHAL) |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | G-code-Host, Streaming, Protokollparser für FluidNC / grbl / grblHAL |
| [Communication_Transports](Communication_Transports.md) | UART, Bluetooth SPP/BLE, USB OTG, TCP-Sockets, WebSocket-Client |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi, HTTP-/WebUI-Server, WebSocket-Server, mDNS, SSDP, Authentifizierung |
| [Storage_&_Configuration](Storage_and_Configuration.md) | Dateisysteme (Flash/SD), Update-Dienst, INI-Konfigurationsdatei |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | Build-Skripte, Firmware-Simulator, UI Studio, Kommunikations-Clients |
| [embedded_webui](embedded_webui.md) | Minimale eingebettete Webseite (Terminal, Dateien, Update), die vom Flash-Speicher bereitgestellt wird |
| [logging_backends](logging_backends.md) | Logging-Backends (seriemoniteur, SD, reseau) |

---

## Verwandte Module

- [logging_backends](logging_backends.md)


## Entwickler-Anleitungen (Tutorials)

Praktische Anleitungen, um die Firmware zu **erweitern** (aus der DeepWiki-Analyse extrahiert):

- [guide_development](guide_development.md) — Übersicht über die Anleitungen
- [guide_build_system](guide_build_system.md) — Build-System und Feature-Flags
- [guide_adding_screens](guide_adding_screens.md) — Eine Ansicht hinzufügen
- [guide_adding_settings](guide_adding_settings.md) — Eine persistente Einstellung hinzufügen
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — Einen Echtzeitwert hinzufügen
- [guide_extending_gcode](guide_extending_gcode.md) — Die G-code-Unterstützung erweitern
- [guide_translations](guide_translations.md) — Mit Übersetzungen arbeiten
- [guide_custom_ui_components](guide_custom_ui_components.md) — Eine UI-Komponente erstellen
- [guide_debugging](guide_debugging.md) — Fehlersuche und Tests

Weitere Referenzen:

- [settings_reference](settings_reference.md) — Kompletter Einstellungskatalog (NVS-Keys, Typen, Standardwerte)
- [glossary](glossary.md) — Projektglossar


## Design-Dokumente (Repository)

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Benutzerhandbuch](../../user-guide/index.mdx)
