---
title: "Strumenti di build e sviluppo"
---

# Strumenti di build e sviluppo

## Scopo

Il modulo `Build_&_Development_Tools` è la toolchain lato host che supporta l'intero ciclo di vita dello sviluppo del firmware per il Pibot CNC Pendant. Comprende l'orchestrazione della build ESP-IDF multi-scheda/multi-variante, la generazione e la personalizzazione delle risorse dell'interfaccia, i client di debug del trasporto lato PC, simulatori di firmware per eseguire test senza hardware CNC reale, utilità di conversione delle risorse (font, immagini, pacchetti linguistici) e un componente con motore di scripting Lua integrato. Tutti gli script vengono eseguiti sulla workstation dello sviluppatore — nulla in questo modulo viene flashato sull'ESP32.

---

## Architettura

```mermaid
graph TD
    subgraph Build_Management["Gestione della build (tools/build_scripts/)"]
        BM["build_mgr.py\nOrchestratore"]
        VBS["validate_build_scripts.py\nControllo CMake"]
        SR["size_report.py\nMetriche per variante"]
        ASS["aggregate_size_summary.py\nRiepilogo cross-variante"]
    end

    subgraph UI_Resources["Pipeline delle risorse dell'interfaccia (tools/build_scripts/)"]
        RC["resources_config.py\nRegistro di immagini + font"]
        GR["generate_resources.py\nGeneratore per la build del firmware"]
        GUR["generate_user_resources.py\nGeneratore di override per scheda SD"]
        GSR["generate_single_resource.py\nPatch di una singola risorsa"]
        BUM["build_ui_resources_from_manifest.py\nGeneratore autonomo"]
        PUK["package_user_resources_kit.py\nAssemblatore del kit"]
    end

    subgraph Utilities["Utilità (tools/build_scripts/)"]
        GDS["gen_dlc32_split_sdkconfig.py"]
        GOI["gen_ota_initial.py"]
        PLV["png_to_lvgl_c.py"]
    end

    subgraph UI_Studio["UI Studio (tools/ui_studio/)"]
        APP["app.py\nApp Flask + API dei colori"]
        KIT["kit_api.py\nBlueprint Immagini e Font"]
    end

    subgraph Simulators["Simulatore di firmware (tools/fw_simulator/)"]
        FWS["fw_simulator.py\nDispatcher"]
        FLU["fluidnc.py"]
        MAR["marlin.py"]
        REP["repetier.py"]
        SMO["smoothieware.py"]
    end

    subgraph Comm_Clients["Client di comunicazione (tools/)"]
        SB["serial_bridge.py\nRelè bidirezionale"]
        BT["bt_client/*\nBLE + BT SPP"]
        TEL["grblhal_telnet.py\nTCP/Telnet"]
        WST["ws_transfer_test.py\nWebSocket V1"]
    end

    subgraph Resource_Gen["Generazione delle risorse (tools/)"]
        TTF["ttf_to_fnt.py\nTTF → .fnt"]
        FC2F["font_c_to_fnt.py\n.c → .fnt"]
        IC2B["image_c_to_bin.py\n.c → .bin"]
        R2P["raw2png.py\nIstantanea → PNG"]
        LANG["build_template.py\naudit_translations.py"]
    end

    subgraph Lua["Motore Lua (components/EspLuaEngine/)"]
        LUA["Lua 5.4.7\nRuntime integrato"]
        LUAH["EspLuaEngine.h\nWrapper C++"]
    end

    BM -->|controllo preliminare| VBS
    BM -->|build per scheda| BoardScripts["boards/*/build_scripts/"]
    BM -->|dopo la build| SR --> ASS
    BM -->|avvia| GR
    GR -->|legge| RC
    GR -->|produce| BIN["ui_resources_*.bin"]
    GR -->|produce| HDR["Header C (sorgente del firmware)"]
    GR -->|produce| MAN["Manifest JSON"]
    MAN --> BUM & GSR & PUK
    PUK -->|raduna| KIT_DIR["ui_resources_kit/ (distribuito)"]

    APP --> KIT
    KIT -->|sottoprocesso| BUM & GSR
    KIT -->|sottoprocesso| TTF

    FWS --> FLU & MAR & REP & SMO
    FWS <-->|UART| ESP32["ESP32 Pendant"]

    SB & BT & TEL & WST <-->|trasporti| ESP32

    TTF & FC2F --> FNT[".fnt blob → partizione ui_resources"]
    IC2B --> IMGBIN[".bin blob di immagini"]
    R2P --> PNG_OUT["PNG (debug)"]
    LANG --> LNG["template.lng / pacchetti .lng"]

    LUAH --> LUA
```

---

## Sub-modules

### 1. Gestione della build (`tools/build_scripts/`)

Il livello principale di orchestrazione della build. `build_mgr.py` individua tutte le coppie scheda/variante da `boards/*/build_scripts/variants.py`, le delega agli script `build_one.py` di ogni scheda, raccoglie le metriche sulle dimensioni dei binari e produce riepiloghi comuni a tutte le varianti. `validate_build_scripts.py` verifica la coerenza tra gli script di build delle schede e il `CMakeLists.txt` principale prima di ogni build.

| Script | Ruolo |
|---|---|
| `build_mgr.py` | Orchestratore di primo livello; modalità interattiva e CLI |
| `validate_build_scripts.py` | Verifica incrociata delle dichiarazioni di opzione CMake |
| `size_report.py` | Analizza `idf.py size --format json` per ogni variante |
| `aggregate_size_summary.py` | Produce una tabella DRAM/IRAM/Flash allineata |

### 2. Pipeline delle risorse UI (`tools/build_scripts/`)

Genera la partizione flash `ui_resources` contenente immagini in formato LVGL, blob di font serializzati, dati delle palette dei temi e pacchetti linguistici. `resources_config.py` è l'unica fonte di verità per tutte le risorse; `generate_resources.py` viene eseguito durante la build del firmware e produce le intestazioni C consumate dal firmware (`esp3d_ui_offsets.h`, `esp3d_theme_palettes.h`, `esp3d_lang_packs.h` e, dalla a14, `esp3d_sound_defaults.h` per il modulo audio). Dalla a14 il binario della partizione termina anche con un trailer di build di 96 byte (variante + versione del firmware) controllato dall'aggiornamento tramite scheda SD; vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

| Script | Ruolo |
|---|---|
| `resources_config.py` | Dichiara ogni voce `ImageConfig` e `FontConfig` |
| `generate_resources.py` | Converte i PNG e i file `.c` dei font; assembla il binario della partizione + le intestazioni C |
| `generate_user_resources.py` | Ricompila `ui_resources.bin` con le sostituzioni dell'utente per il flash su scheda SD |
| `generate_single_resource.py` | Genera blob di patch (`.bin` / `.fnt`) per singola risorsa della scheda SD |
| `build_ui_resources_from_manifest.py` | Builder autonomo indipendente dal repository, che usa solo un manifest JSON |
| `package_user_resources_kit.py` | Assembla un `ui_resources_kit/` autonomo e distribuibile |

### 3. Script di utilità (`tools/build_scripts/`)

| Script | Ruolo |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | Trasforma il sdkconfig DLC32 condiviso in varianti specifiche per trasporto |
| `gen_ota_initial.py` | Genera `ota_data_initial.bin` da 8 KB per la selezione della partizione al primo avvio |
| `png_to_lvgl_c.py` | Converte i PNG in sorgenti immagine `.c` per LVGL v9 per il set di icone compilato staticamente |

### 3b. Flash Manager (`tools/flash_scripts/`)

`flash_mgr.py` genera il JSON della mappa di flash di una variante (`--generate`, chiamato alla fine di ogni build della scheda) e flasha una variante da `installer/` con esptool.

| Modalità | Comando |
|---|---|
| Interactive | `python flash_mgr.py` |
| Elenca varianti | `python flash_mgr.py --list` |
| Flash | `python flash_mgr.py --variant NAME --port COM17 [--baud 921600] [--erase-flash]` |
| Genera la mappa del flash | `python flash_mgr.py --variant NAME --generate [--flash-params PATH]` oppure `--variant-dir DIR --generate` |

- Gli offset del flash provengono dalla tabella di partizioni reale della variante (`partitions_<N>mb.bin` analizzata insieme agli altri file); i fallback con layout PiBot codificati nel codice vengono usati solo quando non si trova alcuna tabella.
- L'offset del bootloader dipende dal chip (`0x1000` su ESP32 / S2, `0x0` su S3 / C3 / C6 / H2, `0x2000` su C5 / H4 / P4).
- **Procedura guidata interattiva (a14):** variante, porta, baud ed erase vengono richiesti a turno, con le ultime scelte salvate come valori predefiniti (`.flash_mgr_prefs.json`). Ogni passaggio dopo il primo ha una voce `B) Back`. Un riepilogo viene sempre mostrato alla fine: Invio avvia, un numero modifica solo quel passaggio, `B` torna al passaggio precedente, `Q` esce.
- I helper `.bat` (`eraseflash.bat`, `flash4mb.bat`, `flash8mb.bat`, `dump.bat`, …) sono scorciatoie locali; `eraseflash.bat` ora usa `--chip auto`.

### 4. UI Studio (`tools/ui_studio/`)

Un'applicazione web Flask locale che fornisce un'interfaccia grafica basata sul browser per personalizzare i tre tipi di risorse dell'interfaccia: colori del tema (26 token semantici), immagini (override PNG per icona) e font (conversione da TTF o sostituzione di `.c`). Genera `esp3dtheme.ini`, patch SD individuali `.bin`/`.fnt` oppure una ricostruzione completa di `ui_resources.bin` invocando gli script del kit incluso.

### 5. Simulatore di firmware (`tools/fw_simulator/`)

Simulatore seriale lato PC che imita il firmware di stampanti CNC e 3D tramite una UART fisica o virtuale, consentendo di testare end-to-end la distribuzione dei GCode e i flussi dell'interfaccia della pulsantiera senza hardware CNC reale. Supporta FluidNC (6 assi, stato Grbl in tempo reale), Marlin, Repetier e Smoothieware con simulazione della fisica delle temperature.

### 6. Client di comunicazione (`tools/`)

Terminal di debug autonomi che replicano ogni canale di trasporto della pulsantiera:

| Strumento | Trasporto | Modulo di firmware di destinazione |
|---|---|---|
| `serial_bridge.py` | UART (relay a due porte) | `ESP3DSerialClient` |
| `fluidnc_serial.py` | UART (porta singola) | `ESP3DSerialClient` |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | `ESP3DBTBleClient` |
| `fluidnc_bt.py` / `grblhal_bt.py` | BT Classic SPP | `ESP3DBTSerialClient` |
| `grblhal_telnet.py` | TCP/Telnet | `ESP3DSocketClient` |
| `ws_transfer_test.py` | WebSocket V1 `/wsdata` | `ESP3DWebsocketClient` |

### 7. Generazione delle risorse (`tools/`)

Strumenti offline per la conversione e la verifica di font, immagini e pacchetti linguistici:

- **`tools/fonts/`** — `ttf_to_fnt.py` (TTF→`.fnt` in puro Python tramite FreeType + fontTools) e `font_c_to_fnt.py` (riscontro `.c` → `.fnt` di `lv_font_conv`)
- **`tools/images/`** — `image_c_to_bin.py` (convertitore di riferimento per immagini LVGL `.c` → `.bin`)
- **`tools/images_converter/`** — `raw2png.py` / `raws2pngs.py` (ESP32 screen snapshot → PNG)
- **`tools/language_packs/`** — `build_template.py` (genera `template.lng` dalle macro `*_defs.inc`) e `audit_translations.py` (rileva riferimenti `ESP3DLabel::` inutilizzati o non definiti in tutta la base di codice)

### 8. Motore Lua (`components/EspLuaEngine/`)

Un componente embedded con runtime Lua 5.4.7 e un wrapper C++ (`EspLuaEngine`) per il supporto allo scripting su ESP32. Include uno script di manutenzione `cleanLua.py` lato host. Si tratta di un componente del firmware; la parte relativa agli strumenti host è limitata allo script di manutenzione e all'integrazione con la build.

---

### 9. Configurazione CMake (`CMakeLists.txt`, `cmake/`) — modifiche della a14

| File | Modifica |
|---|---|
| `CMakeLists.txt` | Nuove opzioni di scheda `ESP32_S3_TOUCH_LCD_1_47`, `ESP32_S3_LCD_1_47B` (PSRAM da 16 MB + 8 MB, piccoli display di stato), `BOARD_DISPLAY_TEST` (avvio di LCD / touch senza LVGL), opzione di servizio `USB_CDC_DEVICE_SERVICE` (client di comandi del dispositivo USB CDC nativo) |
| `cmake/build_config_name.cmake` (nuovo) | Calcola `BUILD_CONFIG_NAME` (ad esempio `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`, più `_LOG_<LEVEL>` quando i log sono attivi), usato per `installer/<name>/` e compilato come `ESP3D_BUILD_CONFIG_NAME` (riportato da `[ESP420]`). Incluso da `features.cmake` prima di `project()`. Scrive `<build_dir>/build_config_name.txt`, letto dagli script di build della scheda (`installer_config_name()`) |
| `cmake/features.cmake` | `UI_TIER` dalla configurazione della scheda: `SMALL` → `ESP3D_UI_SMALL` (dashboard autonoma `display/small_ui`, font LVGL integrati, nessuna partizione `ui_resources` e **nessun** `ESP3D_DISPLAY_FEATURE`: il core tratta la scheda come headless); non impostato → l'interfaccia della pulsantiera. Definizioni per `USB_CDC_DEVICE_SERVICE` e per il valore del backend dei log |
| `cmake/dev_tools.cmake` | Backend dei log documentati 0–5 (5 = USB CDC #1). `ESP3D_LOG_BACKEND` può essere sovrascritto con `-DESP3D_LOG_BACKEND=N`. Il backend 3 (telnet) è una **build di osservazione**: forza il server telnet su ON e il client socket WiFi CNC e i servizi di scoperta (mDNS, SSDP) su OFF prima che le opzioni diventino definizioni, quindi l'output WiFi CNC scompare; per il debug di un WiFi CNC usa 1 (SD) o 0 (seriale) |
| `cmake/postbuild.cmake` | Scrive un file vuoto `installer/<variant>/features/<OPTION>.tag` per ogni `OPTION()` principale che è su ON in questa build (elenco letto da `CMakeLists.txt`, cartella ricreata a ogni build), letto da `package_user_resources_kit.py`. Il target dell'app dipende dalla sub-build del bootloader, quindi la copia di `bootloader.bin` non può più essere eseguita per prima in una build pulita |
| `cmake/sanity_check.cmake` | `USB_CDC_DEVICE_SERVICE`: solo ESP32-S2 / S3, opt-in della scheda (`BOARD_USB_CDC_DEVICE_SUPPORTED`), in esclusiva con `USB_SERIAL_SERVICE`; `ESP3D_LOG_BACKEND=5` richiede `USB_CDC_DEVICE_SERVICE` |

---

## Flussi di dati principali

```mermaid
flowchart LR
    VPY["variants.py (per scheda)"] -->|rilevato da| BM["build_mgr.py"]
    BM -->|variante build_one.py| IDF["idf.py (ESP-IDF)"]
    IDF -->|ELF + map| SR["size_report.py"]
    SR -->|size_report.txt| INST["installer/variant/"]
    INST -->|aggregato da| SUM["installer/size_summary.txt"]

    RC["resources_config.py"] --> GR["generate_resources.py"]
    PNG["resources/*.png"] --> GR
    FC["resources/fonts/**/*.c"] --> GR
    GR --> BIN_PART["ui_resources_*.bin (flash)"]
    GR --> MAN["manifest JSON"]
    GR --> HDR["header C (sorgente firmware)"]
    MAN --> PUK["package_user_resources_kit.py"]
    PUK --> KIT["ui_resources_kit/ (zip utente finale)"]
```

## Riferimenti

### Documentazione dei componenti principali

- **Panoramica del sistema di build:** `CLAUDE.md` § Build System, `cmake/features.cmake`, `cmake/sanity_check.cmake`
- **Formato binario delle risorse UI e layout delle partizioni:** `docs/ui_resources/development.md`
- **Riferimento dei token della palette dei temi:** `docs/ui_resources/theme_palette.md`
- **Guida allo stile dell'interfaccia (LVGL):** `docs/ui_resources/ui_style_guide.md`
- **Personalizzazione delle risorse UI (utente finale):** `docs/user documentation/ui_resources_customization.md`
- **Guida della directory degli strumenti:** `docs/guides/tools.md`
- **Linee guida per la build delle schede:** `docs/guides/board_build_guidelines.md`
- **Matrice risorse/funzionalità (vincoli di trasporto):** `docs/features/feature_resource_matrix.md`
- **Protocollo binario WebSocket V1:** `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`
- **Guida al logging:** `docs/guides/esp3d_log_guide.md`

### Consumatori in runtime degli artefatti generati

- `main/display/esp3d_resources.cpp` — carica la partizione `ui_resources` in runtime (`IdToFont`, `IdToImg`, `load_font`)
- `main/display/esp3d_ui.cpp` — applica i token della palette dei temi (`ThemeColors`, `s_parseThemeIniEntry`)
- `main/modules/update/esp3d_update_service.cpp` — applica le patch `ui_resources.bin` della scheda SD
- `main/modules/translations/esp3d_translation_service.cpp` — carica i pacchetti lingua `.lng`

## Documenti di progettazione (repository)

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)


## Moduli correlati

- [lua_engine](lua_engine.md)
