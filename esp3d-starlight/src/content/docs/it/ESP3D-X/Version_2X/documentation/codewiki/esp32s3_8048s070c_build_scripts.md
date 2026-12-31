---
title: "Script di build per esp32s3_8048s070c"
---

# Script di build per esp32s3_8048s070c

Automazione della build per la scheda **ESP32S3-8048S070C**: un modulo ESP32-S3 con un display RGB parallelo 800 × 480 e touch capacitivo. I tre script in `boards/esp32s3_8048s070c/build_scripts/` formano un mini sistema di build autonomo che coordina la compilazione ESP-IDF, la generazione della partizione delle risorse dell'interfaccia, la preparazione degli artefatti factory e la creazione dei pacchetti di installazione per ogni variante di firmware distribuita per questa scheda.

---

## Struttura del modulo

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## Architettura

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>Punto di ingresso CLI</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "Strumenti condivisi (tools/build_scripts/)"
        GR["generate_resources.py<br/><i>Binario partizione UI + header</i>"]
        PK["package_user_resources_kit.py<br/><i>Kit di aggiornamento autonomo per scheda SD</i>"]
        FM["flash_mgr.py<br/><i>Mappa flash JSON</i>"]
        BM["build_mgr.py<br/><i>Esecuzione batch multi-scheda</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "Output (installer/<variant>/)"
        OUT1["Artefatti firmware *.bin"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>(dal build Factory)"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|importa| VR
    B1 -->|chiama| CM
    BM -->|delega a| B1
    CM -->|legge| VR
    CM -->|invoca| GR
    CM -->|invoca| IDF
    CM -->|copia| OUT2
    CM -->|invoca| PK
    CM -->|invoca| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## Responsabilità dei componenti

### `build_one.py` — punto di ingresso CLI

Punto di ingresso per una singola variante, usato sia direttamente dagli sviluppatori sia da [`build_mgr.py`](tools_build_scripts.md) quando l'obiettivo è questa scheda specifica.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Comportamento |
|---|---|
| *(nessuno)* | Costruisce la variante indicata end-to-end |
| `--clean` | Cancella la directory di build + la directory dell'installer; **non** ricompila |
| `--check` | Esegue solo `reconfigure` di CMake — nessuna compilazione |

Lo script unisce `FACTORY_VARIANTS` e `VARIANTS` di `variants.py` in un'unica tabella di ricerca, così che le varianti di fabbrica e quelle del firmware condividano la stessa interfaccia CLI.

**Codici di uscita:** `0` = successo, `1` = errore — adatto alle pipeline CI e all'aggregazione degli errori di `build_mgr.py`.

---

### `variants.py` — Registro delle varianti

Definisce ogni configurazione di build per la scheda. Vengono esportati due dizionari:

| Dizionario | Scopo |
|---|---|
| `VARIANTS` | Immagini firmware rilasciabili |
| `FACTORY_VARIANTS` | Immagini di recovery/reset di fabbrica (`cwd` diverso) |

#### `make_variant_args(*on_flags)` — Disciplina dei flag

Ogni opzione CMake conosciuta dal sistema di build è elencata in `ROOT_CMAKE_OPTIONS` e **forzata a `OFF`** in primo luogo. Solo i flag passati esplicitamente a `make_variant_args` vengono impostati su `ON`. Questo impedisce che valori obsoleti di un CMakeCache precedente trapelino nella directory di build di una variante diversa.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### Varianti definite

| Chiave variante | Memoria | Trasporto | Firmware | Servizi extra |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + seriale | FluidNC | mDNS, Socket Client, Update, Lua |
| `16mb_serial_fluidnc` | 16 MB | Solo seriale | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | Solo seriale | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + seriale | GrblHAL | mDNS, Socket Client, Update, Lua |
| `factory_16mb` *(factory)* | 16 MB | — | App di fabbrica | — |

> **Vincolo WiFi + Socket Client:** `SOCKET_CLIENT_SERVICE=ON` è il trasporto CNC WiFi corretto per questa scheda.  
> Il sistema di build (`cmake/sanity_check.cmake`) vieta `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` e `WS_CLIENT_SERVICE` quando `SOCKET_CLIENT_SERVICE` è ON.  
> Vedi [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) e la matrice delle risorse delle funzionalità per i dettagli.

#### Struttura delle directory

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

La funzione helper `build_config_name(cmake_args)` deriva in modo deterministico il nome della directory dell'installer dai flag CMake, così è sempre coerente tra le build.

---

### `common.py` — Orchestratore delle build

Tutta la logica di build che non è specifica della variante risiede qui. Le due funzioni pubbliche chiamate da `build_one.py` sono:

#### `build_variant(config)` — Pipeline di build completa

```mermaid
flowchart TD
    A([build_variant chiamata]) --> B{Flag --clean?}
    B -- Sì --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([return 0])
    B -- No --> D[prepare_build_dir<br/>creazione + tag per esp32s3]
    D --> E[generate_resources<br/>binario ui_resources + header]
    E --> F{risorse OK?}
    F -- No --> FAIL1([FALLITO: ui_resources])
    F -- Sì --> G["idf.py build<br/>-B build_dir -D flags"]
    G --> H{build OK?}
    H -- No --> FAIL2([ERRORE: cmake/ninja])
    H -- Sì --> I[idf.py size report]
    I --> J{cwd == REPO_ROOT?<br/>ossia variante del firmware}
    J -- No --> OK([OK: build factory completata])
    J -- Sì --> K[copy_factory_artifacts<br/>bootloader + partizioni da Factory/installer/]
    K --> L{artefatti completi?}
    L -- No --> FAIL3([FALLITO: artefatti di fabbrica])
    L -- Sì --> M[_copy_ui_resources_bin<br/>ui_resources_*.bin in installer/]
    M --> N[_package_user_resources_kit<br/>manifest in installer/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([OK: build del firmware completata])
```

#### `check_variant(config)` — Solo convalida CMake

Esegue `idf.py reconfigure` (il passaggio di configurazione CMake, senza compilazione). Usato dai comandi `build_mgr.py --check_*` e da `build_one.py --check` per intercettare gli errori CMake nella CI senza una compilazione completa.

---

## Funzioni helper principali

| Funzione | File | Scopo |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | Crea l'elenco dei flag CMake con una base sicura tutto disattivato |
| `build_config_name(cmake_args)` | common.py | Deriva in modo deterministico il nome della directory dell'installer dai flag |
| `resource_variant_string(cmake_args)` | common.py | Mappa i flag CMake → stringa di `generate_resources.py --variant` (ad es. `16mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | common.py | Calcola il percorso di output dell'installer per qualsiasi variante |
| `generate_resources(cmake_args, build_dir)` | common.py | Invoca `generate_resources.py` per il binario della partizione UI |
| `copy_factory_artifacts(cmake_args)` | common.py | Prepara bootloader/partizioni da `Factory/installer/` nella directory dell'installer del firmware; avvia una ricompilazione automatica della variante factory se gli artefatti sono assenti o incompleti |
| `prepare_build_dir(build_dir)` | common.py | Crea la directory di build e scrive il marcatore `.idf_target`; elimina il contenuto della directory se il marcatore indica un target diverso (impedisce la corruzione del CMakeCache tra target diversi) |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | Esegue `idf.py build`; rispetta `--jobs=N` tramite `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | Esegue solo `idf.py reconfigure` (nessuna build) |
| `_package_user_resources_kit(...)` | common.py | Assembla un kit di risorse UI autonomo per scheda SD in `installer/<variant>/ui_resources_kit/` |
| `generate_flash_map(config)` | common.py | Chiama `flash_mgr.py --generate` per scrivere `flash_map.json` |
| `_log_firmware_artifacts(...)` | common.py | Aggiunge una voce con timestamp a `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | common.py | Verifica che `Factory/installer/` contenga almeno un `bootloader_*.bin` (directory vuota = incompleto) |

---

## Pipeline di build — Flusso dei dati

```mermaid
flowchart LR
    subgraph Input
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "pipeline di common.py"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["copia degli artefatti"]
        PKT["creazione del kit"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## a14 Modifiche alla build

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, in alternativa, usa `build_config_name()` prima di qualsiasi fase di configure; anche `copy_factory_artifacts(cmake_args, build_dir)` lo utilizza.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, quindi un binario delle risorse è adatto alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `16mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Categorie di flag CMake

`ROOT_CMAKE_OPTIONS` reimposta tutti i flag noti prima che ogni variante applichi le proprie selezioni. I flag sono raggruppati per area di interesse:

```mermaid
mindmap
  root((Flag CMake))
    Selezione scheda
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... tutte le schede elencate"
    Memoria
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    Target firmware
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    Trasporti
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    UI / Periferiche
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    Servizi di rete
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    Funzionalità opzionali
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## Relazione della variante factory

La variante factory (`factory_16mb`) usa un **`CMakeLists.txt` separato** con radice in `boards/esp32s3_8048s070c/Factory/` invece che nella radice del repo. La sua build produce l'applicazione di recovery (vedi [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)) e posiziona i binari in `Factory/installer/ESP3D-FACTORY_16MB/`.

Le varianti del firmware dipendono da questi artefatti factory:

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as Factory di build
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build (firmware)
    CM->>CM: copy_factory_artifacts()
    CM->>CM: controllare Factory/installer/ESP3D-FACTORY_16MB/
    alt Artefatti mancanti o incompleti
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ popolata
    end
    CM->>INS: copiare bootloader_16MB.bin
    CM->>INS: copiare partitions_16MB.bin
    CM->>INS: copiare ota_data_initial.bin
    CM->>INS: copiare ui_resources_16MB_*.bin
    CM->>INS: scrivere installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **Controllo di completezza:** `_factory_artifacts_complete` verifica che la directory dell'installer factory contenga almeno un file `bootloader_*.bin`. Una directory che esiste ma è vuota (creata da `file(MAKE_DIRECTORY)` di CMake durante la configurazione ma mai compilata correttamente) viene trattata come una directory mancante e innesca una ricompilazione automatica della factory.

> **Profondità di `--clean`:** quando `--clean` viene applicato alla variante factory, `build_variant` elimina anche eventuali `CMakeCache.txt` precedenti trovati nel *genitore* di `build_dir` (ad es. `Factory/build/`), coprendo le vecchie build eseguite con `idf.py` senza il flag `-B <subdir>` che hanno lasciato artefatti nella posizione sbagliata.

---

## Isolamento del target IDF

`prepare_build_dir` scrive un file marker `.idf_target` all'interno di ogni directory di build per registrare che è stata configurata per `esp32s3`. Se una build successiva rileva una discrepanza — ad es. perché la directory era stata precedentemente usata per un chip diverso — svuota completamente la directory prima di procedere, prevenendo la contaminazione incrociata del CMakeCache.

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← contents: "esp32s3"
```

## Contesto specifico della scheda

| Proprietà | Valore |
|---|---|
| MCU | ESP32-S3 |
| Display | 800 × 480, parallelo RGB |
| Touch | Capacitivo (suffisso `c` nel nome della scheda) |
| Flash | 16 MB (tutte le varianti) |
| Target IDF | `esp32s3` (imposto tramite il marcatore `.idf_target`) |
| Tabella delle partizioni | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| Stringa di risoluzione dell'interfaccia | `res_800_480` (deve corrispondere a `RESOLUTION_SCREEN` in `board_config.cmake`) |
| Overlay sdkconfig | `sdkconfig.16mb.wifi`, `sdkconfig.16mb.serial` |
| Componente BSP | `boards/esp32s3_8048s070c/components/bsp/` |

La costante `RESOLUTION` (`res_800_480`) viene usata da `generate_resources.py` per selezionare le risorse corrette di immagini e font dall'albero condiviso `resources/`.

---

## Integrazione con `build_mgr.py`

[`build_mgr.py`](tools_build_scripts.md) individua le varianti di questa scheda scansionando tutti i file `boards/*/build_scripts/variants.py` in tutto il repository. Delega l'esecuzione delle singole varianti a `build_one.py` tramite subprocess, trasmettendo i flag `--clean`, `--check`, `--dev` e `--jobs=N`.

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

In alternativa, chiama direttamente `build_one.py` per un flusso di lavoro più veloce a variante singola:

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## Integrazione delle risorse UI

Ogni variante del firmware richiede un binario di partizione flash `ui_resources` corrispondente. `common.py` lo genera automaticamente *prima* di compilare il firmware chiamando `generate_resources.py` con parametri specifici della variante derivati dai flag CMake:

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**Output injectati nella build:**

| File | Destinazione | Scopo |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | Binario della partizione flashato insieme al firmware |
| `esp3d_ui_offsets.h` | `main/display/` | ID di immagini/font compilati nel firmware |
| `esp3d_theme_palettes.h` | `main/display/` | Colori di riserva dei temi compilati nel firmware |
| `esp3d_lang_packs.h` | `main/display/` | ID degli slot lingua compilati nel firmware |
| `ui_resources_manifest_*.json` | `build/<variant>/` | Input per `package_user_resources_kit.py` |

Per il formato del binario della partizione UI vedi [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).  
Per personalizzare icone e font tramite il kit per scheda SD vedi [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md).

---

## Schede sorelle parallele

Questo modulo segue lo stesso schema a tre file delle altre schede ESP32-S3. Le differenze tra le schede risiedono nel BSP, non negli script di build:

| Modulo script di build della scheda | Risoluzione | Interfaccia del display |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | Parallelo RGB (ST7262) |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | Parallelo RGB (ST7262) |
| **`esp32s3_8048s070c_build_scripts`** (questo documento) | **800 × 480** | **Parallelo RGB** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | Parallelo RGB |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | Parallelo RGB |

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | BSP: inizializzazione del display, touch, integrazione LVGL per questa scheda |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Applicazione di recupero di fabbrica creata da `factory_16mb` |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato della partizione `ui_resources`, struttura del binario, meccanismi di aggiornamento tramite scheda SD |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Come aggiungere/sostituire icone e font; flusso di lavoro del kit per scheda SD |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenzioni di build tra le schede e introduzione di una nuova scheda |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura del driver parallelo RGB, matematica di rotazione/orientamento |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilità delle funzionalità; policy di trasporto WiFi + Socket Client |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Linee guida sulla frammentazione dell'heap per configurazioni seriale + WiFi |
