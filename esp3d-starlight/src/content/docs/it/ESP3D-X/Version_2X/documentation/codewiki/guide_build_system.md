---
title: "Sistema di build e flag delle funzionalità"
---

# Sistema di build e flag delle funzionalità
File sorgente rilevanti

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## Scopo e ambito

Questo documento descrive il sistema di build basato su CMake e i flag delle funzionalità a tempo di compilazione usati nel firmware PiBot CNC Pendant. Illustra la strategia di configurazione multilivello (scheda, memoria, radio e firmware di destinazione), il modello di dipendenza tra i componenti e il modo in cui i flag del preprocessore vengono usati per ottimizzare il binario in base alle capacità hardware specifiche e ai vincoli di memoria.

---

## Architettura del sistema di build

Il firmware usa una struttura CMake avanzata costruita sul sistema di build ESP-IDF. Automatizza la selezione delle configurazioni della scheda, delle dimensioni della memoria e dei firmware CNC di destinazione.

### Gerarchia di configurazione

Il processo di build segue un ordine di risoluzione specifico definito nel `CMakeLists.txt` principale:

1. Selezione dell'hardware: definisce la scheda fisica (ad esempio `ESP32_PIBOT_CNC_PENDANT_V1`). [CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Dimensioni della flash e della PSRAM: configura le tabelle di partizione e il dimensionamento dei buffer a livello di applicazione. [CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. Firmware di destinazione: imposta il dialetto G-code e il layout dell'interfaccia (FluidNC, grblHAL, Marlin, ecc.). [CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. Servizi di comunicazione: abilita/disabilita seriale, USB, WiFi o Bluetooth. [CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### Configurazione specifica della scheda

Ogni scheda ha una directory dedicata (ad esempio `boards/pibot_pendant_v1_0/`) che contiene un file `board_config.cmake`. Questo file impone i valori predefiniti specifici dell'hardware:

- Selezione della configurazione SDK: seleziona dinamicamente la variante di `sdkconfig` in base alle dimensioni della memoria e allo stack radio. Per la scheda PiBot, WiFi e BT sono mutuamente esclusivi a causa dell'assenza di PSRAM. [boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- Valori predefiniti dell'hardware: impone `TFT_UI_SERVICE`, `SD_CARD_SERVICE` e i flag di input hardware (`HARDWARE_ENCODER`, `HARDWARE_BUTTONS`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) a `ON`. [boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- Risoluzione e layout: imposta `RESOLUTION_SCREEN` (ad esempio `res_320_240`) e disabilita la rotazione dinamica per ottimizzare le prestazioni di LVGL. [boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

Sources:[CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## Flag delle funzionalità e macro del preprocessore

I flag delle funzionalità vengono mappati dalle variabili CMake `OPTION` alle macro del preprocessore C++ in `cmake/features.cmake`. Questi flag consentono al compilatore di rimuovere il codice non utilizzato, riducendo l'ingombro in flash e in RAM.

### Logica di mappatura (spazio delle entità di codice)

| Opzione CMake | Macro del preprocessore | Funzionalità interessata |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | Abilita lo stack LVGL, UIManager e Screen. [cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | Abilita i driver del controller touch. [cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Abilita il supporto per encoder rotativo basato su PCNT. [cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | Abilita lo stack di rete e i client basati su WiFi. [cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | Abilita Bluetooth Classic (SPP) e BLE. [cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | Abilita il client TCP per CNC-over-IP. [cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | Disattiva tutti i log di sviluppo e gli snapshot. [cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### Specializzazione del firmware di destinazione

Il file `cmake/features.cmake` gestisce l'iniezione dei percorsi di inclusione in base ai flag `TARGET_FW_*`. In questo modo solo i parser G-code e i componenti dell'interfaccia pertinenti al controller CNC scelto (ad esempio FluidNC) sono visibili al compilatore. [cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

Sources:[cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## Dipendenze tra componenti e gestione delle sorgenti

Il file `main/CMakeLists.txt` funge da manifesto dinamico e aggiunge le directory sorgente alla lista `SOURCES` solo se i relativi flag delle funzionalità sono abilitati.

### Diagramma di inclusione dinamica delle sorgenti

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["Sorgenti principali (core, core/commands, modules/gcode_host, modules/values)"]
    subgraph subGraph0 ["Moduli condizionali"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd o telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

Sources:[main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## Controlli di coerenza della build

Per prevenire combinazioni hardware/software non valide, `cmake/sanity_check.cmake` esegue una convalida durante la fase di generazione.

### Regole di incompatibilità

- WiFi vs. Bluetooth: mutualmente esclusivi sulle schede prive di PSRAM (come la PiBot Pendant) perché l'ESP32 non può mantenere entrambi gli stack in RAM contemporaneamente. [cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Socket server vs. client: un singolo dispositivo non può funzionare sia come server TCP (in ingresso) sia come client TCP (in uscita verso il CNC) sulla stessa gamma di porte. [cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- Blocco della risorsa CNC su IP: se `SOCKET_CLIENT_SERVICE` è abilitato, funzioni come `SSDP_SERVICE` e `WEBUI_SERVER` sono vietate per garantire che la station WiFi sia dedicata al collegamento CNC. [cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- Backend di logging: il backend 1 (SD) richiede `SD_CARD_SERVICE=ON` e il backend 3 (Telnet) richiede `SOCKET_SERVER_SERVICE=ON`. [cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

Sources:[cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## Post-build e generazione dell'installer

Il sistema di build include uno step post-build in `cmake/postbuild.cmake` che impacchetta i binari risultanti in una struttura di directory standardizzata.

### Flusso degli artefatti di build

1. Rilevamento: rileva il nome della configurazione in base a memoria, radio e firmware (ad es. `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`). [cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. Impacchettamento: crea una directory `installer/`. [cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. Denominazione dei binari: copia e rinomina il binario del firmware per includere i dettagli della configurazione. [cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA e partizioni: genera `ota_data_initial.bin` e copia `partition-table.bin` per il flash del firmware. [cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. Flash Manager: genera una mappa flash in JSON per la variante e include `flash_mgr.py` per una distribuzione agevole. [cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

Sources:[cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## Automazione delle varianti di build

Il firmware supporta la build automatizzata di più varianti tramite script Python che passano argomenti CMake specifici. Le varianti vengono individuate dal file `build_scripts/variants.py` di ogni scheda. [tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### Diagramma di mappatura delle varianti

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["Argomenti CMake"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### Generazione delle risorse

Lo script `common.py` di ogni scheda gestisce la generazione del binario della partizione `ui_resources`. In questo modo il logo di avvio, le icone e i caratteri corrispondono alla risoluzione e al firmware di destinazione della variante specifica. [boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

Sources:[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
