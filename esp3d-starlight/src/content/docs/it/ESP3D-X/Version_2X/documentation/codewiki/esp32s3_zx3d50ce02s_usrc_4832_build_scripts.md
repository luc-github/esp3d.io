---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — Script di build"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — Script di build

## Introduzione

Il modulo `esp32s3_zx3d50ce02s_usrc_4832_build_scripts` fornisce il livello di automazione della build basato su Python per la scheda **ESP32-S3 ZX3D50CE02S USRC 4832**, un pannello display 480×320 pilotato tramite il bus parallelo Intel 8080 (i80) con un controller ST7796. Situati in `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/`, i tre script incapsulano `idf.py` di ESP-IDF per automatizzare l'intera pipeline a più passaggi delle varianti del firmware: configurazione CMake, generazione della partizione delle risorse dell'interfaccia utente, iniezione degli artefatti di fabbrica, pacchettizzazione dell'installer e creazione della flash map.

La struttura a tre file rispecchia gli script di build di tutte le altre schede nel repository (ad es. `esp32s3_hmi43v3`, `pibot_pendant_v1_0`, `esp32s3_8048s070c`). Gli strumenti globali condivisi si trovano in [`tools_build_scripts`](tools_build_scripts.md). I moduli runtime associati a questa scheda sono documentati in [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) e [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md).

---

## Architettura del modulo

```mermaid
graph TD
    A["build_one.py\nPunto di ingresso / CLI"]
    B["common.py\nFunzioni di supporto della pipeline di build"]
    C["variants.py\nCatalogo delle varianti"]

    A -->|"importa VARIANTS,\nFACTORY_VARIANTS"| C
    A -->|"chiama build_variant(),\ncheck_variant()"| B
    C -->|"make_variant_args()\ngenera liste di flag cmake"| C
    B -->|"legge cmake_args dalla configurazione"| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nGeneratore della partizione UI"]
    B --> F["package_user_resources_kit.py\nAssemblatore del kit UI"]
    B --> G["flash_mgr.py\nGeneratore della mappa del flash"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### Responsabilità dei file

| File | Ruolo | Simboli principali |
|---|---|---|
| `build_one.py` | Punto di ingresso CLI — risolve il nome di una variante e delega agli helper | `main()` |
| `common.py` | Helper stateless che implementano l'intera pipeline di build | `build_variant()`, `check_variant()` |
| `variants.py` | Catalogo dichiarativo di tutte le configurazioni firmware valide per questa scheda | `VARIANTS`, `FACTORY_VARIANTS`, `make_variant_args()` |

---

## Riferimento dei componenti

### `variants.py` — Catalogo delle varianti

#### `make_variant_args(*on_flags)`

Genera un elenco deterministico e riproducibile di argomenti CMake `-D` per una singola variante. La funzione parte da `DEFAULT_OFF_CMAKE_ARGS` — ogni opzione CMake riconosciuta impostata su `OFF`, derivata dall'elenco esaustivo `ROOT_CMAKE_OPTIONS` — quindi aggiunge `-D <flag>` per ciascuna voce richiesta esplicitamente in `on_flags`.

Questo approccio **tutto su OFF e poi ON selettivo** impedisce che valori obsoleti della cache si propaghino tra varianti che condividono una directory di build e rende la configurazione di ogni variante completamente autoesplicita.

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` copre ogni opzione nota al sistema di build del firmware: selezione della scheda, dimensione della memoria flash, dimensione della PSRAM, destinazione del firmware, servizi di trasporto e flag delle funzionalità. Qualsiasi opzione non impostata esplicitamente su ON viene forzata a OFF.

#### `VARIANTS` — Catalogo del firmware di produzione

| Chiave | Memoria flash | Trasporto | Firmware | Flag extra degni di nota |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (Socket Client) | FluidNC | `MDNS_SERVICE`, `LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | Seriale | FluidNC | _(set di funzionalità minimo)_ |
| `8mb_serial_grbl` | 8 MB | Seriale | GRBL | _(set di funzionalità minimo)_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi (Socket Client) | GrblHAL | `MDNS_SERVICE` |

Tutte le varianti di produzione abilitano `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` e `UPDATE_SERVICE`.

> **Le varianti WiFi** usano `SOCKET_CLIENT_SERVICE=ON` (socket TCP verso il controller CNC) senza lo stack WebUI — coerente con il modello in cui il WiFi è il trasporto CNC. `cmake/sanity_check.cmake` impone l'esclusività reciproca tra `SOCKET_CLIENT_SERVICE` e i servizi WebUI (`SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE`).

#### `FACTORY_VARIANTS` — Catalogo del firmware di fabbrica

| Chiave | Memoria flash | Directory di lavoro |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

La variante di fabbrica usa una directory di lavoro dedicata (`Factory/`) e una base di build (`Factory/build/`). Il suo output viene raccolto in `Factory/installer/ESP3D-FACTORY_8MB/` e iniettato nelle directory degli installer di produzione da `copy_factory_artifacts()` durante ogni build di produzione.

---

### `build_one.py` — Punto di ingresso CLI

#### `main()`

Fornisce un'interfaccia a riga di comando minimale per avviare la build di una singola variante con nome. Unisce `FACTORY_VARIANTS` e `VARIANTS` in un unico dizionario di ricerca, risolve il nome richiesto e poi si affida completamente a `build_variant()` o `check_variant()` di `common.py`.

**Utilizzo:**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**Modalità supportate:**

| Flag | Comportamento |
|---|---|
| _(nessuno)_ | Pipeline completa — configura, genera risorse, compila, crea il pacchetto |
| `--clean` | Elimina la directory di build e la directory dell'installer, poi esce (nessuna ricompilazione) |
| `--check` | Solo `reconfigure` di CMake — convalida tutti i flag senza compilare |

Il codice di uscita del processo è il valore restituito dalla funzione delegata (0 = successo).

---

### `common.py` — Helper della pipeline di build

#### `check_variant(config)`

Esegue `idf.py reconfigure` (solo la fase di configurazione CMake) per verificare che i flag CMake di una variante siano coerenti e che superino tutti i controlli di integrità di ESP-IDF, senza produrre alcun binario. Restituisce 0 in caso di successo.

#### `build_variant(config)`

Coordina la pipeline di build completa per una singola variante. Restituisce 0 in caso di successo, un valore diverso da zero in caso di errore.

```mermaid
flowchart TD
    START([build_variant chiamato])
    CLEAN{--clean flag?}
    CLEAN_OP["clean_build_dir()\nRimuove build_dir + installer_dir"]
    PREP["prepare_build_dir()\nScrive il marker .idf_target\nSvuota la dir se il target è errato"]
    GENRES["generate_resources()\nProduce ui_resources_*.bin\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"È la variante di produzione?\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + partizioni\nda Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\nCopia *.bin in installer/"]
    KIT["_package_user_resources_kit()\nAssembla ui_resources_kit/"]
    LOG["_log_firmware_artifacts()\nAccoda a installer_history.log"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([Restituisce 0])
    FAIL([Restituisce un valore diverso da zero])

    START --> CLEAN
    CLEAN -->|sì| CLEAN_OP --> END
    CLEAN -->|no| PREP --> GENRES
    GENRES -->|fallito| FAIL
    GENRES -->|ok| BUILD
    BUILD -->|fallito| FAIL
    BUILD -->|ok| SIZE --> PROD
    PROD -->|variante di fabbrica| END
    PROD -->|variante di produzione| FACTORY_COPY
    FACTORY_COPY -->|fallito| FAIL
    FACTORY_COPY -->|ok| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

---

#### Dettagli dei passaggi della pipeline

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Scrive un file marcatore `.idf_target` (`esp32s3`) nella directory di build. A ogni chiamata confronta il target memorizzato nella cache con `EXPECTED_IDF_TARGET = "esp32s3"`; se la directory era stata usata precedentemente per un target diverso, viene eliminata automaticamente prima che il marcatore venga aggiornato. Questo evita una sottile corruzione della cache di CMake quando lo stesso percorso `build/` è condiviso tra target di schede diverse nel monorepo.

##### `generate_resources(cmake_args, build_dir)`

Chiama `tools/build_scripts/generate_resources.py` con:
- `--variant` impostato sulla stringa della variante di risorse (ad es. `8mb_wifi_fluidnc`) derivata da `resource_variant_string()`
- `--resolution res_480_320` — costante fissa della scheda corrispondente a `RESOLUTION_SCREEN` nella configurazione CMake della scheda
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/` (aggiunto solo se quella directory esiste)

Questo passaggio viene eseguito **prima** della compilazione del firmware, così che `esp3d_ui_offsets.h` sia presente per il compilatore C++. Vedi [display_i80_drivers](display_i80_drivers.md) per l'hardware del display sottostante e [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md) per il flusso di aggiornamento delle risorse sulla scheda SD.

##### `run_cmake_build(cmake_args, cwd, build_dir)`

Invoca:
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
con `IDF_TARGET=esp32s3` iniettato nell'ambiente. `PROD_BUILD=ON` viene aggiunto a meno che `--dev` non venga passato dalla riga di comando. Il grado di parallelismo è controllato tramite `CMAKE_BUILD_PARALLEL_LEVEL` quando `--jobs=N` viene inoltrato da `build_mgr.py` (idf.py non ha un flag `-j` nativo).

##### `copy_factory_artifacts(cmake_args)`

Per le varianti di produzione da 8 MB, copia i binari generati per il factory (bootloader, tabella delle partizioni, app factory) da `Factory/installer/ESP3D-FACTORY_8MB/` alla directory dell'installer della variante.

**Verifica di completezza**: una directory dell'installer vuota (che `file(MAKE_DIRECTORY)` di CMake può creare durante la fase di configurazione) viene trattata come una directory mancante: solo una directory contenente almeno un `bootloader_*.bin` è considerata completa. Se gli artifact sono assenti o incompleti, `_build_missing_factory()` avvia una ricompilazione automatica in-process della variante factory prima di continuare.

> `size_report.txt` è esplicitamente escluso dalla copia: il report delle dimensioni dell'app factory non deve sovrascrivere il report della variante di produzione, che `build_mgr.py` scrive separatamente.

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

Copia ogni `ui_resources_*.bin` prodotto da `generate_resources()` dalla directory di build alla directory dell'installer, rendendolo disponibile insieme al firmware per il flash.

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

Invoca `tools/build_scripts/package_user_resources_kit.py` per assemblare una directory `ui_resources_kit/` autonoma all'interno dell'installer. Questo kit autonomo consente agli utenti finali di personalizzare icone, font e colori dei temi senza necessità dell'intero repository.

##### `generate_flash_map(config)`

Chiama `tools/flash_scripts/flash_mgr.py --generate` per la directory dell'installer, fornendo opzionalmente `flash_params.json` dalla root della scheda. Il JSON del layout di flash risultante viene utilizzato dal tool per il flash.

---

#### Helper di supporto

| Funzione | Scopo |
|---|---|
| `build_config_name(cmake_args)` | Ricava il nome della sotto directory dell'installer (ad es. `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`) dai flag CMake |
| `resource_variant_string(cmake_args)` | Ricava la stringa `--variant` per `generate_resources.py` (ad es. `8mb_wifi_fluidnc`) |
| `installer_dir_for(config)` | Restituisce il percorso assoluto di output dell'installer per una config dict |
| `parse_cmake_flags(cmake_args)` | Analizza le coppie `-D KEY=VAL` da una lista di argomenti cmake in una dict `{KEY: VAL}` |
| `clean_build_dir(build_dir)` | Rimuove ricorsivamente una directory di build, stampando ciò che è stato rimosso |
| `ensure_idf_py()` | Interrompe l'esecuzione con un messaggio chiaro se `idf.py` non viene trovato in `IDF_PATH` |
| `_show_size_report(build_dir, cwd)` | Esegue `idf.py size` per mostrare le dimensioni delle sezioni ELF in modo leggibile dopo una build riuscita |
| `_log_firmware_artifacts(...)` | Aggiunge una voce `FACTORY` / `FIRMWARE` con timestamp a `installer_history.log` |
| `_build_missing_factory(source_dir)` | Ricompila automaticamente la variante factory il cui output alimenta `source_dir` |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo quando `source_dir` contiene almeno un `bootloader_*.bin` |

## a14 Modifiche alla build

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di ogni configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, quindi un binario delle risorse è adatto alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `8mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Convenzione di denominazione delle varianti

Tutti gli identificatori — la chiave della variante in `VARIANTS`, il nome della sottodirectory dell'installer, la stringa della variante delle risorse e il nome della directory di build — seguono lo stesso schema strutturato:

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` e `resource_variant_string()` derivano entrambi il loro output dagli stessi flag di CMake, mantenendo automaticamente sincronizzati tutti e quattro gli identificatori.

---

## Flusso dei dati: flag → artefatti dell'installer

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(cmake arg lists)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(subprocess)"]
        IDF["idf.py build\n(subprocess)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← from Factory"]
        PART["partitions_8MB.bin\n← from Factory"]
        FAC["factory_8MB.bin\n← from Factory"]
        FW["firmware.bin\n← from idf.py"]
        UI["ui_resources_*.bin\n← from generate_resources"]
        KIT["ui_resources_kit/\n← from package_user_kit"]
        MAP["flash_map.json\n← from flash_mgr"]
        LOG["installer_history.log\n← audit cumulativo"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|"names"| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## Struttura delle directory

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## Guida all'utilizzo

### Prerequisiti

- ESP-IDF v5.4.3 installato; la variabile di ambiente `IDF_PATH` che punta alla sua installazione (predefinito `C:\Users\luc\esp\v5.4.3\esp-idf`).
- Python 3.x disponibile come `python` o `python3`.
- La variante factory deve essere stata compilata almeno una volta prima di compilare qualsiasi variante di produzione, altrimenti `build_variant()` la attiverà automaticamente.

### Compilare una singola variante

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compilazione di tutte le varianti tramite il gestore globale

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### Compilazione parallela

Passa `--jobs=N` (inoltrato da `build_mgr.py`) per controllare `CMAKE_BUILD_PARALLEL_LEVEL`:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Build di sviluppo (salta PROD_BUILD)

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## Relazione con gli altri moduli

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n(questo modulo)"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 flush · touch"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\nFirmware di fabbrica"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\npackage_user_resources_kit"]
    HIDI80["display_i80_drivers\nST7796 i80 driver\ndisp_st7796_i80"]

    BS -->|"avvia la build del firmware di"| BSP
    BS -->|"avvia la build di fabbrica di"| FAC
    BS -->|"richiama gli script da"| TBS
    BSP -->|"usa il layer hardware"| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)**: il Board Support Package compilato dalle varianti di produzione. Fornisce `board_init()`, l'integrazione LVGL, la callback di flush pronto i80 (`i80_flush_ready_cb`) e l'inizializzazione del controller touch (`init_touch_controller`).

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)**: il firmware di fabbrica compilato da `FACTORY_VARIANTS`. Il suo output dell'installer (`ESP3D-FACTORY_8MB/`) viene utilizzato da `copy_factory_artifacts()` durante ogni build di produzione.

- **[`tools_build_scripts`](tools_build_scripts.md)** *(modulo fratello)*: contiene `generate_resources.py`, `package_user_resources_kit.py`, `build_mgr.py` e gli strumenti di flash che `common.py` invoca come processi secondari. Altri script di build della scheda (ad es. [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md), [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)) seguono lo stesso schema.

- **[`display_i80_drivers`](display_i80_drivers.md)**: fornisce il driver hardware `disp_st7796_i80`, il principale elemento di differenziazione di questa scheda rispetto ai pannelli su bus SPI (ad es. [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md), che usa SPI ST7796) o ai pannelli paralleli RGB (ad es. [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md), che usa ST7262).

---

## Principali decisioni di progettazione

### Base con tutte le flag su OFF

`make_variant_args()` forza ogni opzione CMake nota su `OFF` prima di abilitare il subset richiesto. Il dizionario di ogni variante è quindi completamente autoesplicativo: aggiungere o rimuovere un'opzione globale non cambia mai silenziosamente il comportamento di una variante esistente e la lista `cmake_args` risultante è l'unica fonte di verità per ciò che viene compilato nel binario.

### Ricompilazione automatica della build di fabbrica

`copy_factory_artifacts()` verifica la completezza degli artefatti prima della copia. Una directory dell'installer vuota (che `file(MAKE_DIRECTORY)` di CMake può creare durante la fase di configurazione) viene trattata come assente: una directory senza un `bootloader_*.bin` è considerata incompleta. Se la build di fabbrica manca o è parziale, viene ricompilata in-process prima che la build di produzione continui, rendendo le build da checkout fresco e dopo una clean completamente autoripristinabili senza passaggi manuali.

### Isolamento di `IDF_TARGET` tramite il marcatore `.idf_target`

Il file `.idf_target` in ogni directory di build protegge dall'esecuzione di una build per un `IDF_TARGET` sbagliato. Se il valore memorizzato nella cache è diverso da `esp32s3`, la directory viene eliminata automaticamente. Questo è importante in un monorepo che ospita schede destinate a `esp32`, `esp32s3` e `esp32c3`: altrimenti una discrepanza produrrebbe un binario silenziosamente errato.

### Risorse UI generate prima della compilazione del firmware

`generate_resources()` viene eseguita prima di `run_cmake_build()`. Questo garantisce che `esp3d_ui_offsets.h` (che contiene gli offset della partizione flash per i dati delle risorse UI) esista prima che il compilatore C++ elabori qualsiasi file sorgente che lo include, evitando errori di header non trovato nelle build pulite.

### Esclusione di `size_report.txt` durante la copia degli artefatti di fabbrica

Quando `copy_factory_artifacts()` copia dalla directory dell'installer di fabbrica, salta esplicitamente `size_report.txt`. Il report sulle dimensioni dell'app di fabbrica non deve sovrascrivere il report della variante di produzione, che `build_mgr.py` scrive separatamente al termine della build principale.

### Directory di build isolata per ogni variante

Ogni variante ha la propria directory di build (ad es. `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`). Questo consente a tutte le varianti di coesistere ed essere ricompilate in modo indipendente senza conflitti nella cache di CMake, al costo di spazio su disco aggiuntivo rispetto a una directory di build condivisa.
