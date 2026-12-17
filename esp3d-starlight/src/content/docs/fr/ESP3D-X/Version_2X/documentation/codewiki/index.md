---
title: "Aperçu du dépôt ESP3D-X"
---

# Aperçu du dépôt ESP3D-X

## Objectif

`ESP3D-X` est un projet firmware ESP-IDF 5.x destiné à un boîtier de commande CNC tactile fonctionnant sur du matériel ESP32/ESP32-S3. Il fournit une interface de boîtier de commande multi-transport et multi-cibles firmware pour les machines CNC pilotées par FluidNC, grbl ou grblHAL. Le firmware gère le streaming GCode en temps réel, l'affichage de l'état de la machine, le contrôle jog, le sondage, la gestion des fichiers et l'accès distant — le tout sur un seul MCU contraint, sans PSRAM externe sur la carte cible principale.

---

## Architecture de bout en bout

### Cartographie des modules de haut niveau

```mermaid
graph TD
    subgraph Host["Hôte / Machine de développement"]
        TOOLS["Outils de build et de développement\ntools/ · build_scripts/\nui_studio · fw_simulator · comm clients"]
    end

    subgraph ESP32["Cible ESP32 / ESP32-S3"]
        subgraph BSP["Paquet de support de carte\nboards/*/components/bsp/"]
            BOARD["board_init.c\nAffichage · Toucher · tick LVGL\nBoutons · Encodeur · Potentiomètre"]
        end

        subgraph HAL["Pilotes périphériques matériels\nhardware/"]
            DISP["Pilotes d'affichage\nSPI · I80 · RGB"]
            TOUCH["Pilotes tactiles\nFT5x06 · FT6336U · GT911 · XPT2046"]
            INPUT["Entrées physiques\nBoutons · Encodeur · Interrupteur · Potentiomètre"]
            BUZZ["Buzzer\nLEDC PWM"]
        end

        subgraph CORE["Plateforme et infrastructure principales\nmain/core/ · components/esp3d_log/"]
            ENTRY["app_main → ESP3DX::begin()"]
            SETTINGS["ESP3DSettings (NVS)"]
            VALUES["ESP3DValues\nBus pub/sub observable"]
            CMD["ESP3DCommands\nGestionnaires [ESPxxx]"]
            LOG["esp3d_log\nMacros · Backends · Hooks"]
            TRANS["ESP3DTranslationService\nBlobs binaires LNG1"]
        end

        subgraph UI["Framework UI et écrans\nmain/display/"]
            UICORE["UIManager · ESP3DXUi\ntft_ui_task (Core 1)"]
            THEME["Système de thèmes\n26 jetons sémantiques · 4 thèmes"]
            RES["esp3d_resources\nPartition flash XIP"]
            COMP["Composants réutilisables\nCircularMenu · ListMenu\nPanel · VirtualButtons · Keyboard"]
            SCREENS["Écrans\nSplash · Main · Jog · Status\nFiles · Probe · Settings · …"]
            CNC_UI["UI spécifique CNC\ncnc/fluidnc · cnc/grbl · cnc/grblhal"]
        end

        subgraph CNC["Intégration firmware CNC\nmain/modules/gcode_host/ · main/target/"]
            GHOST["ESP3DGCodeHostService\nDouble file d'attente · Machine à états\nPortes de contrôle de flux"]
            HANDLER["ESP3DGCodeHandlerService\nFluidNC / grbl / grblHAL\nAnalyseur de protocole"]
            FLOW["gcodeHostFlow*\nCrédits Ok · Planner · Fenêtre RX"]
        end

        subgraph TRANSPORT["Transports de communication\nmain/modules/"]
            SER["UART série"]
            BTS["BT SPP"]
            BLE["BT BLE GATT"]
            USB["USB série OTG"]
            SOCK["Socket TCP"]
            WSC["Client WebSocket"]
        end

        subgraph NETWORK["Réseau et services web\nmain/modules/network/"]
            WIFI["ESP3DWifiClient\nSTA · AP"]
            HTTP["Serveur HTTP\nWebUI · Files · WebDAV"]
            WSRV["Serveur WebSocket\nWebUI · Flux de données"]
            MDNS["mDNS"]
            SSDP["SSDP / UPnP"]
        end

        subgraph STORAGE["Stockage et configuration\nmain/modules/filesystem/"]
            FLASH["Système de fichiers flash\n/fs (FAT ou LittleFS)"]
            SD["Carte SD\n/sd (SPI ou SDIO)"]
            UPD["Service de mise à jour\nMise à jour SD au démarrage"]
            CFG["Fichier de configuration\nAnalyseur INI"]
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
    TRANSPORT <-->|octets UART| CNC_HW["Contrôleur CNC\nFluidNC · grbl · grblHAL"]
    WIFI --> NETWORK
    NETWORK --> VALUES
    CORE --> STORAGE
    UPD --> VALUES
    LOG --> LOGBE["Backends de log\nSD · UART2 · Telnet · WebSocket"]
```

---

### Boot and Initialization Sequence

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
    X->>BSP: board_init() - display · touch · LVGL tick
    X->>X: ESP3DSettings::validate / reset NVS
    X->>X: ESP3DValues::initialize()
    X->>X: ESP3DTranslationService::begin()
    X->>UI: spawn tft_ui_task pinned to Core 1
    UI->>UI: UIManager::initialize() - load resources / theme
    UI->>UI: splash_screen::create()
    X->>X: ESP3DUpdateService::begin() - SD update check
    X->>STR: ESP3DXStream::begin() - GCode pipeline
    X->>NET: ESP3DXNetwork::begin() - WiFi or BT
    loop Every LVGL tick (Core 1)
        UI->>UI: ESP3DValues::handle() - drain update queue
        UI->>UI: lv_timer_handler()
    end
```

---

### Flux de données principal

```mermaid
flowchart LR
    subgraph Inputs["Entrées utilisateur (Core 1)"]
        TOUCH2["Toucher / Boutons\nEncodeur / Interrupteur"]
    end

    subgraph UILayer["Couche UI (Core 1)"]
        SCR["Écran actif\n(jog / status / files / …)"]
    end

    subgraph Bus["ESP3DValues\n(bus observable)"]
        PUB(("publication\nset_value()"))
        SUB(("abonnement\ncallback"))
    end

    subgraph CNCLayer["Intégration CNC (Core 0)"]
        GH["GCodeHostService\nOrdonnanceur + contrôle de flux"]
        PARSE["GCodeHandlerService\nAnalyseur de protocole"]
    end

    subgraph Wire["Transport"]
        UART["UART / BT / USB\n/ TCP / WS"]
    end

    subgraph HW["Contrôleur CNC"]
        FW["FluidNC / grbl / grblHAL"]
    end

    TOUCH2 --> SCR
    SCR -->|"send_gcode(jog cmd)"| GH
    GH -->|TX sous contrôle de flux| UART
    UART <-->|octets| FW
    FW -->|rapports d'état / ok| UART
    UART -->|ligne RX| PARSE
    PARSE -->|"set_value(positions / status / …)"| PUB
    PUB --> Bus
    Bus --> SUB
    SUB -->|callback sur le Core 1| SCR
    SCR -->|"lv_obj_set_text(…)"| SCR
```

---

### FreeRTOS Task Layout

```mermaid
graph LR
    subgraph Core0["Core 0"]
        NET2["networkTask\nWiFi lifecycle + service startup"]
        STREAM["streamTask\nGCode host + transport dispatch"]
        RXSER["esp3d_serial_rx_task\nor BT / USB / Socket RX task"]
    end

    subgraph Core1["Core 1"]
        LVGL2["tft_ui_task\nLVGL handler · screen updates"]
    end

    subgraph Shared["Shared (mutex-protected)"]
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

### Machine à états du contrôle de flux GCode CNC

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor
    ready_to_read_cursor --> read_cursor : aucune requête en attente
    read_cursor --> send_gcode_command : ligne lue
    read_cursor --> end : EOF
    send_gcode_command --> wait_for_ack : plafond de requêtes en vol atteint
    send_gcode_command --> ready_to_read_cursor : crédits ok
    wait_for_ack --> ready_to_read_cursor : ok reçu
    wait_for_ack --> error : délai d'attente 10 s
    ready_to_read_cursor --> paused : pause demandée
    paused --> ready_to_read_cursor : reprise
    error --> end
    end --> [*]
```

---

### Transport Selection (Build-time)

```mermaid
graph TD
    BUILD["CMakeLists.txt\nfeature flags"]

    BUILD --> SER2["Serial UART\n(default)"]
    BUILD --> BTS2["BT SPP\nESP3D_BT_SERIAL_FEATURE"]
    BUILD --> BLE2["BT BLE GATT\nESP3D_BT_BLE_FEATURE"]
    BUILD --> USB2["USB Serial OTG\nESP3D_USB_SERIAL_FEATURE"]
    BUILD --> SOC2["Socket Client TCP\nSOCKET_CLIENT_SERVICE"]
    BUILD --> WSC2["WebSocket Client\nESP3D_WS_CLIENT_SERVICE_FEATURE"]

    BTS2 -- "no PSRAM: mutually exclusive" --> WIFI2["WiFi transports\n(SOC / WSC)"]
    BLE2 -- "no PSRAM: mutually exclusive" --> WIFI2
    BTS2 -- "one radio" --- BLE2
    SOC2 -- "same CNC-over-WiFi role" --- WSC2

    SANITY["cmake/sanity_check.cmake\nenforces all exclusions"]
    BUILD --> SANITY
```

---

### Modèle de produits WiFi / CNC

```mermaid
graph LR
    subgraph SKU_A["SKU A - CNC série + télécommande WiFi"]
        SA_CNC["Série / UART USB → contrôleur CNC"]
        SA_WIFI["WiFi → WebUI HTTP · Données WS · mDNS · SSDP"]
    end

    subgraph SKU_B["SKU B - CNC WiFi uniquement"]
        SB_CNC["Client socket TCP → contrôleur CNC"]
        note["WebUI · SSDP · serveur WS DÉSACTIVÉ\n(cmake/sanity_check.cmake)"]
    end

    subgraph SKU_C["SKU C - CNC Bluetooth"]
        SC_CNC["BT SPP ou BLE → contrôleur CNC"]
        SC_note["WiFi DÉSACTIVÉ (pas de PSRAM)\nseulement ~10 Ko de heap disponible"]
    end
```

---

## Référence des modules principaux

| Module | Chemin | Documentation principale |
|---|---|---|
| **Paquets de support de carte** | `boards/*/components/bsp/` | `docs/guides/board_build_guidelines.md` |
| **Pilotes périphériques matériels** | `hardware/` | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| **Plateforme et infrastructure principales** | `main/core/`, `components/esp3d_log/` | `docs/guides/esp32_memory_constraints.md`, `docs/guides/esp3d_log_guide.md` |
| **Framework UI et écrans** | `main/display/` | `docs/architecture/screens_architecture.md`, `docs/architecture/screen_transitions_flow.md`, `docs/ui_resources/theme_palette.md`, `docs/ui_resources/ui_style_guide.md` |
| **Intégration firmware CNC** | `main/modules/gcode_host/`, `main/target/` | `docs/architecture/gcode_host_architecture.md`, `docs/architecture/gcode_host_streaming_flow.md` |
| **Transports de communication** | `main/modules/serial/`, `bt_serial/`, `bt_ble/`, `usb_serial/`, `usb_cdc_device/`, `socket_client/`, `websocket_client/` | `docs/architecture/connection_management.md`, `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` |
| **Réseau et services web** | `main/modules/network/`, `wifi/`, `http/`, `websocket_server/`, `mdns/`, `ssdp/` | `docs/features/feature_resource_matrix.md`, `docs/features/mdns.md` |
| **Stockage et configuration** | `main/modules/filesystem/`, `update/`, `config_file/` | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md`, `docs/ui_resources/development.md` |
| **Outils de build et de développement** | `tools/` | `docs/guides/tools.md`, `docs/guides/board_build_guidelines.md` |
| **Backends de log** | `main/modules/log/` | `docs/guides/esp3d_log_guide.md` |

### Documents d'architecture clés

| Document | Sujet |
|---|---|
| `docs/architecture/connection_management.md` | Cycle de vie du transport, états de connexion (`U/T/C/?/A`) |
| `docs/architecture/gcode_host_architecture.md` | Séparation des domaines Core et CNC, câblage CMake |
| `docs/architecture/gcode_host_streaming_flow.md` | Machine à états, pause/reprise/abandon, portes de flux |
| `docs/architecture/esp3d_message_priority_system.md` | Acheminement des messages normaux vs haute priorité |
| `docs/architecture/screens_architecture.md` | Enregistrement des écrans, base `GenericScreen` |
| `docs/architecture/screen_transitions_flow.md` | Idiome de transition sûr basé sur un timer |
| `docs/architecture/Input_system.md` | Pipeline encodeur, boutons, interrupteur, potentiomètre |
| `docs/architecture/display_drivers.md` | Pile de pilotes SPI/I80/RGB, calcul d'orientation |
| `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` | Arbitrage du bus SD entre l'ESP32 et le MCU |
| `docs/features/feature_resource_matrix.md` | Compatibilité des fonctionnalités, modèle SKU WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Fragmentation du tas, budgets RAM au pire cas |
| `docs/guides/esp3d_log_guide.md` | Macros de journalisation, backends, hooks d'exécution |
| `docs/ui_resources/development.md` | Format binaire de la partition `ui_resources`, pipeline de mise à jour SD |
| `docs/ui_resources/theme_palette.md` | 26 jetons de couleur sémantiques, valeurs RGBA par thème |
| `docs/ui_resources/ui_style_guide.md` | Architecture de `ThemeStyles`, catalogue des fonctions `apply*` |
| `docs/guides/ui_resources_guide.md` | Ajout d'icônes et de polices, flux de mise à jour par carte SD |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | Référence matérielle du boîtier de commande physique |

### Commandes de build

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

## Documentation des modules

| Module | Contenu |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Les 18 cartes prises en charge : BSP, applications d'usine, bootloaders, scripts de build |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Pilots d'afficheur (SPI/I80/RGB), tactile, entrées physiques, bus, buzzer |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | Point d'entrée, esp3d_core, commandes [ESPxxx], valeurs observables, journaux, traductions |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Framework LVGL, composants réutilisables, écrans génériques et CNC (FluidNC/grbl/grblHAL) |
| [CNC_Firmware_Integration](CNC_Firmware_Integration.md) | Hôte G-code, streaming, analyseurs de protocole FluidNC / grbl / grblHAL |
| [Communication_Transports](Communication_Transports.md) | UART, Bluetooth SPP/BLE, USB OTG, sockets TCP, client WebSocket |
| [Network_&_Web_Services](Network_and_Web_Services.md) | WiFi, serveur HTTP/WebUI, serveur WebSocket, mDNS, SSDP, authentification |
| [Storage_&_Configuration](Storage_and_Configuration.md) | Systèmes de fichiers (flash/SD), service de mise à jour, fichier de configuration INI |
| [Build_&_Development_Tools](Build_and_Development_Tools.md) | Scripts de build, simulateur de firmware, UI Studio, clients de communication |
| [embedded_webui](embedded_webui.md) | Page web embarquée minimale (terminal, fichiers, mise à jour) servie depuis la flash |
| [logging_backends](logging_backends.md) | Backends de journalisation (seriemoniteur, SD, reseau) |

---

## Modules liés

- [logging_backends](logging_backends.md)


## Guides du développeur (tutoriels)

Guides pratiques pour **étendre** le firmware (extraits de l'analyse DeepWiki) :

- [guide_development](guide_development.md) — aperçu des guides
- [guide_build_system](guide_build_system.md) — système de build et drapeaux de fonctionnalités
- [guide_adding_screens](guide_adding_screens.md) — ajouter un écran
- [guide_adding_settings](guide_adding_settings.md) — ajouter un réglage persistant
- [guide_adding_realtime_values](guide_adding_realtime_values.md) — ajouter une valeur en temps réel
- [guide_extending_gcode](guide_extending_gcode.md) — étendre le support du G-code
- [guide_translations](guide_translations.md) — travailler avec les traductions
- [guide_custom_ui_components](guide_custom_ui_components.md) — créer un composant d'interface
- [guide_debugging](guide_debugging.md) — débogage et tests

Références supplémentaires :

- [settings_reference](settings_reference.md) — catalogue complet des réglages (clés NVS, types, valeurs par défaut)
- [glossary](glossary.md) — glossaire du projet


## Documents de conception (dépôt)

- [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md)
- [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [user_documentation](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/user_doc/user_documentation.md)
