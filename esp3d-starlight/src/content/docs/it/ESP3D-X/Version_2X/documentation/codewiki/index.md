---
title: "Panoramica del repository ESP3D-X"
---

# Panoramica del repository ESP3D-X

## Scopo

`ESP3D-X` è un progetto firmware ESP-IDF 5.x per una pulsantiera CNC touchscreen che funziona su hardware ESP32/ESP32-S3. Fornisce un'interfaccia pulsantiera multi-transport e multi-firmware-target per macchine CNC controllate da FluidNC, grbl o grblHAL. Il firmware gestisce lo streaming GCode in tempo reale, la visualizzazione dello stato della macchina, il controllo jog, il probing, la gestione dei file e l'accesso remoto — il tutto su un'unica MCU con risorse limitate, senza PSRAM esterna sulla scheda di destinazione principale.

---

## Architettura end-to-end

### Mappa dei moduli di primo livello

```mermaid
graph TD
    subgraph Host["Host / Macchina di sviluppo"]
        TOOLS["Build & Development Tools\ntools/ · build_scripts/\nui_studio · fw_simulator · comm clients"]
    end

    subgraph ESP32["ESP32 / ESP32-S3 di destinazione"]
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
            SER["UART seriale"]
            BTS["BT SPP"]
            BLE["BT BLE GATT"]
            USB["USB seriale OTG"]
            SOCK["Socket TCP"]
            WSC["Client WebSocket"]
        end

        subgraph NETWORK["Network & Web Services\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["Server HTTP\nWebUI · File · WebDAV"]
            WSRV["Server WebSocket\nWebUI · Flusso di dati"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["Archiviazione e configurazione\nmain/modules/filesystem/"]
            FLASH["Flash FS\n/fs (FAT o LittleFS)"]
            SD["Scheda SD\n/sd (SPI o SDIO)"]
            UPD["Servizio di aggiornamento\nAggiornamento SD all'avvio"]
            CFG["File di configurazione\nParser INI"]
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
    TRANSPORT <-->|Byte UART| CNC_HW["Controller CNC\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["Backend di log\nSD · UART2 · Telnet · WebSocket"]
```

---

### Sequenza di avvio e inizializzazione

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF Runtime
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
    X->>BSP: board_init() - schermo · touch · tick LVGL
    X->>X: ESP3DSettings::validate / reset NVS
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: avvia tft_ui_task vincolato al Core 1
    UI->>UI: UIManager::initialize() - caricamento risorse / tema
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - controllo aggiornamento SD
    X->>STR: ESP3DXStream::begin() - pipeline GCode
    X->>NET: ESP3DXNetwork::begin() - WiFi o BT
    loop Ogni tick LVGL (Core 1)
        UI->>UI: ESP3DValues::handle() - svuotamento coda di aggiornamento
        UI->>UI: lv_timer_handler()
    end
```

---

### Flusso principale dei dati

```mermaid
flowchart LR
    subgraph Inputs["Input utente (Core 1)"]
        TOUCH2["Touch / Pulsanti\nEncoder / Interruttore"]
    end

    subgraph UILayer["Livello UI (Core 1)"]
        SCR["Schermata attiva\n(jog / stato / file / …)"]
    end

    subgraph Bus["ESP3DValues\n(bus osservabile)"]
        PUB(("publish\nset_value()"))
        SUB(("subscribe\ncallback"))
    end

    subgraph CNCLayer["Integrazione CNC (Core 0)"]
        GH["GCodeHostService\nScheduler + controllo del flusso"]
        PARSE["GCodeHandlerService\nParser del protocollo"]
    end

    subgraph Wire["Trasporto"]
        UART["UART / BT / USB\n/ TCP / WS"]
    end

    subgraph HW["Controller CNC"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|TX con controllo di flusso| UART
    UART <-->|byte| FW
    FW -->|report di stato / ok| UART
    UART -->|linea RX| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|callback sul Core 1| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### Struttura dei task FreeRTOS

```mermaid
graph LR
    subgraph Core0["Core 0"]
        NET2["networkTask\nCiclo di vita WiFi + avvio dei servizi"]
        STREAM["streamTask\nHost GCode + smistamento del trasporto"]
        RXSER["esp3d_serial_rx_task\no task RX BT / USB / Socket"]
    end

    subgraph Core1["Core 1"]
        LVGL2["tft_ui_task\nGestore LVGL · aggiornamenti della schermata"]
    end

    subgraph Shared["Condivisa (protetta da mutex)"]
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

### Macchina a stati del controllo di flusso GCode CNC

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : nessuna richiesta in sospeso
    read_cursor --> send_gcode_command : riga letta
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : limite richieste in corso raggiunto
    send_gcode_command --> ready_to_read_cursor : crediti ok
    wait_for_ack --> ready_to_read_cursor : ok ricevuto
    wait_for_ack --> error : timeout 10 s
    ready_to_read_cursor --> paused : pausa richiesta
    paused --> ready_to_read_cursor : riprendi
    error --> end
    end --> [*]
```

---

### Selezione del trasporto (in fase di build)

```mermaid
graph TD
    BUILD["CMakeLists.txt\nfeature flags"]

    BUILD --> SER2["Serial UART\n(default)"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "senza PSRAM: si escludono a vicenda" --> WIFI2["WiFi transports\n(SOC / WSC)"]
    BLE2 -- "senza PSRAM: si escludono a vicenda" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\nenforces all exclusions"]
    BUILD --> SANITY
```

---

### Modello di prodotto WiFi / CNC

```mermaid
graph LR
    subgraph SKU_A["SKU A - CNC seriale + WiFi remoto"]
        SA_CNC["Seriale / USB UART → controllore CNC"]
        SA_WIFI["WiFi → HTTP WebUI · WS Data · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - Solo WiFi CNC"]
        SB_CNC["Socket Client TCP → controllore CNC"]
        note["WebUI · SSDP · WS Server DISABILITATO\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - CNC Bluetooth"]
        SC_CNC["BT SPP o BLE → controllore CNC"]
        SC_note["WiFi DISABILITATO (senza PSRAM)\nsolo ~10 KB di heap disponibili"]
    end
```

---

## Riferimento dei moduli principali

| Modulo | Percorso | Documentazione principale |
|---|---|---|
| **Pacchetti di supporto alla scheda** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **Driver periferiche hardware** | `hardware/` | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| **Piattaforma principale e infrastruttura** | `main/core/`, `components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`, `docs/guides/esp3d_log_guide.md` |
| **Framework UI e schermate** | `main/display/` | `docs/architecture/screens_architecture.md`, `docs/architecture/screen_transitions_flow.md`, `docs/ui_resources/theme_palette.md`, `docs/ui_resources/ui_style_guide.md` |
| **Integrazione del firmware CNC** | `main/modules/gcode_host/`, `main/target/` | `docs/architecture/gcode_host_architecture.md`, `docs/architecture/gcode_host_streaming_flow.md` |
| **Trasporti di comunicazione** | `main/modules/serial/`, `bt_serial/`, `bt_ble/`, `usb_serial/`, `usb_cdc_device/`, `socket_client/`, `websocket_client/` | `docs/architecture/connection_management.md`, `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **Rete e servizi web** | `main/modules/network/`, `wifi/`, `http/`, `websocket_server/`, `mdns/`, `ssdp/` | `docs/features/feature_resource_matrix.md`, `docs/features/mdns.md` |
| **Archiviazione e configurazione** | `main/modules/filesystem/`, `update/`, `config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`, `docs/ui_resources/development.md` |
| **Strumenti di build e sviluppo** | `tools/` | `docs/guides/tools.md`, `docs/guides/board_build_guidelines.md` |
| **Backend di log** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### Documenti chiave dell'architettura

| Documento | Argomento |
|---|---|
| `docs/architecture/connection_management.md` | Ciclo di vita del trasporto, stati della connessione (`U/T/C/?/A`) |
| `docs/architecture/gcode_host_architecture.md` | Divisione dei domini Core + CNC, collegamento CMake |
| `docs/architecture/gcode_host_streaming_flow.md` | Macchina a stati, pausa/ripresa/annullamento, gate di flusso |
| `docs/architecture/esp3d_message_priority_system.md` | Routing dei messaggi normali vs ad alta priorità |
| `docs/architecture/screens_architecture.md` | Registrazione delle schermate, base `GenericScreen` |
| `docs/architecture/screen_transitions_flow.md` | Idioma sicuro per transizioni basate su timer |
| `docs/architecture/Input_system.md` | Pipeline di encoder, pulsanti, interruttori, potentiometro |
| `docs/architecture/display_drivers.md` | Stack di driver SPI/I80/RGB, calcolo dell'orientamento |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | Arbitraggio del bus SD tra ESP32 e MCU |
| `docs/features/feature_resource_matrix.md` | Compatibilità delle funzionalità, modello SKU WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Frammentazione dell'heap, budget di RAM nel caso peggiore |
| `docs/guides/esp3d_log_guide.md` | Macro di log, backend, hook di runtime |
| `docs/ui_resources/development.md` | Formato binario della partizione `ui_resources`, pipeline di aggiornamento SD |
| `docs/ui_resources/theme_palette.md` | 26 token di colore semantici, valori RGBA per tema |
| `docs/ui_resources/ui_style_guide.md` | Architettura di `ThemeStyles`, catalogo delle funzioni `apply*` |
| `docs/guides/ui_resources_guide.md` | Aggiunta di icone e font, flusso di aggiornamento della scheda SD |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Riferimento hardware della pulsantiera fisica |

### Comandi di build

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

## Documentazione dei moduli

| Modulo | Contenuto |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Le 18 schede supportate: BSP, app di serie, bootloader, script di build |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Driver di display (SPI/I80/RGB), touch, ingressi fisici, bus, buzzer |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | Entry point, esp3d_core, comandi [ESPxxx], valori osservabili, log, traduzioni |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Framework LVGL, componenti riutilizzabili, schermate generiche e CNC (FluidNC/grbl/grblHAL) |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | Host G-code, streaming, parser del protocollo FluidNC / grbl / grblHAL |
| [Communication_Transports](Communication_Transports.md) | UART, Bluetooth SPP/BLE, USB OTG, socket TCP, client WebSocket |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi, server HTTP/WebUI, server WebSocket, mDNS, SSDP, autenticazione |
| [Storage_&_Configuration](Storage_and_Configuration.md) | File system (flash/SD), servizio di aggiornamento, file di configurazione INI |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | Script di build, simulatore di firmware, UI Studio, client di comunicazione |
| [embedded_webui](embedded_webui.md) | Pagina web embedded minima (terminale, file, aggiornamento) servita dalla memoria flash |
| [logging_backends](logging_backends.md) | Backend di registrazione (monitor seriale, SD, rete) |

---

## Moduli correlati

- [logging_backends](logging_backends.md)


## Guide per sviluppatori (tutorial)

Guide pratiche per **estendere** il firmware (estratte dall'analisi DeepWiki):

- [guide_development](guide_development.md) — panoramica delle guide
- [guide_build_system](guide_build_system.md) — sistema di build e flag delle funzionalità
- [guide_adding_screens](guide_adding_screens.md) — aggiungere una schermata
- [guide_adding_settings](guide_adding_settings.md) — aggiungere un'impostazione persistente
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — aggiungere un valore in tempo reale
- [guide_extending_gcode](guide_extending_gcode.md) — estendere il supporto per il G-code
- [guide_translations](guide_translations.md) — lavorare con le traduzioni
- [guide_custom_ui_components](guide_custom_ui_components.md) — creare un componente dell'interfaccia
- [guide_debugging](guide_debugging.md) — debug e test

Riferimenti aggiuntivi:

- [settings_reference](settings_reference.md) — catalogo completo delle impostazioni (chiavi NVS, tipi, valori predefiniti)
- [glossary](glossary.md) — glossario del progetto


## Documenti di progettazione (repository)

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Guida per l'utente](../../user-guide/index.mdx)
