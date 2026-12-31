---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

Script di automazione della build per la scheda **ESP32-S3 8048 Touch LCD 7**. Questo modulo è l'unico punto di ingresso per produrre artefatti di firmware flashabili per questa scheda: configura i flag di funzionalità di CMake, genera la partizione delle risorse dell'interfaccia utente, invoca ESP-IDF, copia gli artefatti del bootloader di fabbrica e assembla la directory finale dell'installer — il tutto da un singolo comando Python.

---

## Panoramica del modulo

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

Questo modulo è uno dei molti moduli di script di build per schede con lo stesso identico pattern presenti nel repository. I suoi moduli fratelli (`esp32s3_8048s043c_build_scripts`, `esp32s3_8048s050c_build_scripts`, ecc.) seguono esattamente lo stesso layout a tre file. Il modulo di primo livello [`tools_build_scripts`](Build_and_Development_Tools.md) (`tools/build_scripts/build_mgr.py`) orchestra tutte le schede insieme durante la build dell'intera matrice del firmware.

---

## Architettura

### Diagramma dei componenti

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ helpers]
        BO[build_one.py\nmain]
    end

    BO -->|import| V
    BO -->|import| C
    C  -->|import| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|subprocess: build_one.py| BO
    C    -->|subprocess| GR
    C    -->|subprocess| PK
    C    -->|subprocess| FM
    C    -->|subprocess| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - facoltativo]
    end

    V -->|percorsi| BCMAKE
    C -->|legge| FINSTALLER
    C -->|legge| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### Pipeline di build (`build_variant`)

```mermaid
flowchart TD
    START([build_variant chiamata]) --> CLEAN{flag --clean?}
    CLEAN -->|sì| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([return 0])

    CLEAN -->|no| PREP[prepare_build_dir\ncreate + write .idf_target marker]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|fallimento| FAILRES([FAILED])
    GENRES -->|successo| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|fallimento| FAILBUILD([FALLITO])
    BUILD -->|successo| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?\nfirmware variant?}
    FACTCHECK -->|no - build di fabbrica| DONE([OK])

    FACTCHECK -->|sì - build del firmware| COPYF[copy_factory_artifacts\nbootloader + partitions\nfrom Factory/installer/]
    COPYF -->|mancante - rebuild automatico| AUTOBUILD[_build_missing_factory\nbuild factory_8mb first]
    AUTOBUILD --> COPYF
    COPYF -->|fallimento| FAILFACT([FALLITO])
    COPYF -->|successo| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin to installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\nassemble standalone SD-update kit]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json via flash_mgr.py]
    FMAP --> DONE2([OK])
```

---

## File

### `variants.py` — Definizioni delle varianti

Dichiara ogni configurazione compilabile per questa scheda. Vengono esportati due dizionari:

- **`VARIANTS`** — varianti di firmware normali (flashate nella partizione dell'applicazione principale)
- **`FACTORY_VARIANTS`** — varianti di firmware per i test di fabbrica (progetto ESP-IDF separato in `Factory/`)

#### `make_variant_args(*on_flags)`

La funzione di supporto principale che costruisce una lista di argomenti CMake. Inizia impostando **ogni** opzione CMake nota su `OFF` (usando `ROOT_CMAKE_OPTIONS`), poi abilita solo i flag passati come argomenti. Questo schema "blocca tutto, consenti solo la lista esplicita" garantisce che i valori obsoleti della cache CMake di una build precedente non possano contaminare la nuova configurazione.

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### Costanti di percorso

| Costante | Valore risolto |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | Radice del repository |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### Varianti definite

##### Varianti di firmware (`VARIANTS`)

| Chiave | Flash | Trasporto CNC | Target firmware | Funzionalità extra |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (socket client TCP) | FluidNC | MDNS, interpretatore Lua |
| `8mb_serial_fluidnc` | 8 MB | UART seriale | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART seriale | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi (socket client TCP) | grblHAL | MDNS |

Tutte le varianti di firmware includono: `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`.

> **Vincolo WiFi + socket-client:** quando `SOCKET_CLIENT_SERVICE=ON`, `cmake/sanity_check.cmake` vieta che `WEBUI_SERVER`, `SSDP_SERVICE`, `WS_SERVER_SERVICE` e `WS_CLIENT_SERVICE` siano abilitati simultaneamente. Vedi [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità.

##### Varianti factory (`FACTORY_VARIANTS`)

| Chiave | Flash | Scopo |
|---|---|---|
| `factory_8mb` | 8 MB | Test di factory + firmware di ripristino OTA |

La variante factory usa `FACTORY_DIR` come sua directory di lavoro (un progetto ESP-IDF separato). I suoi output finiscono in `Factory/installer/ESP3D-FACTORY_8MB/` e vengono copiati automaticamente in ogni directory dell'installer del firmware regolare durante `build_variant`. Vedi [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) per i dettagli sull'applicazione factory stessa.

#### Categorie di opzioni CMake (`ROOT_CMAKE_OPTIONS`)

Tutte le opzioni elencate qui sono forzate a `OFF` salvo abilitazione esplicita in una definizione di variante:

| Categoria | Opzioni |
|---|---|
| Selezione della scheda | `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1` e tutti gli altri 14 target di scheda |
| Memoria flash | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Target firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_MARLIN`, `TARGET_FW_NONE` |
| Trasporti | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| UI / hardware | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `CAMERA_SERVICE` |
| Servizi di rete | `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| Varie | `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION`, `LUA_INTERPRETER_SERVICE`, `TIME_SERVICE`, `NOTIFICATIONS_SERVICE`, `UPDATE_SERVICE`, `USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — Orchestrazione della build

Contiene tutta la logica di build riutilizzabile. Le due funzioni pubbliche principali sono `build_variant` e `check_variant`; tutto il resto è un helper interno.

#### `build_variant(config)`

Pipeline di build completa per un singolo dict di configurazione della variante.

**Struttura del dict di configurazione:**

| Chiave | Tipo | Descrizione |
|---|---|---|
| `name` | `str` | Nome della variante leggibile dall'utente, usato nell'output del log |
| `cmake` | `list[str]` | Argomenti CMake prodotti da `make_variant_args()` |
| `cwd` | `str` | Directory di lavoro per `idf.py`: `REPO_ROOT` per il firmware, `FACTORY_DIR` per la factory |
| `build_dir` | `str` | Directory di output dedicata per gli artefatti compilati |

**Passi eseguiti in ordine:**

1. **Modalità `--clean`** — Elimina `build_dir`, eventuali artefatti cmake obsoleti nella directory padre (`CMakeCache.txt`) e `installer_dir`. Restituisce immediatamente con codice di uscita 0.

2. **`prepare_build_dir`** — Crea `build_dir` e scrive un file marcatore `.idf_target` (`esp32s3`). Se la directory conteneva precedentemente una build per un target IDF diverso, l'intera directory viene prima svuotata per prevenire contaminazioni tra target.

3. **`generate_resources`** — Invoca `tools/build_scripts/generate_resources.py` per produrre il binario di partizione `ui_resources_*.bin`, `esp3d_ui_offsets.h`, `esp3d_theme_palettes.h` e `esp3d_lang_packs.h`. La stringa della variante (ad es. `8mb_wifi_fluidnc`) e il CSV delle partizioni (`partitions_8mb.csv`) vengono derivati automaticamente dai flag cmake. Gli override specifici della scheda per l'UI provenienti da `boards/esp32s3_8048_touch_lcd_7/resources/` vengono passati quando quella directory esiste.

4. **`run_cmake_build`** — Esegue `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build` con `IDF_TARGET=esp32s3`. In modalità di produzione (senza il flag `--dev`) tutti gli strumenti di sviluppo vengono disabilitati tramite `PROD_BUILD=ON`. Imposta facoltativamente `CMAKE_BUILD_PARALLEL_LEVEL` da un argomento `--jobs=N` inoltrato da `build_mgr.py`.

5. **`_show_size_report`** — Esegue `idf.py size` per ottenere una ripartizione della memoria leggibile dall'utente dopo una compilazione riuscita.

6. **Artefatti factory** (solo per le varianti di firmware, dove `cwd == REPO_ROOT`):
   - `copy_factory_artifacts` copia `bootloader_8MB.bin`, la tabella delle partizioni e i binari dell'app factory da `Factory/installer/ESP3D-FACTORY_8MB/` nella directory dell'installer.
   - `_factory_artifacts_complete` verifica che la directory sorgente esista **e** contenga un file `bootloader_*.bin`: una directory vuota (creata durante la fase di configure di cmake da `file(MAKE_DIRECTORY)`) viene considerata incompleta.
   - Se gli artefatti sono assenti, `_build_missing_factory` costruisce automaticamente la variante `factory_8mb` prima di riprovare la copia.

7. **`_copy_ui_resources_bin`** — Copia il file `ui_resources_*.bin` generato nel passo 3 da `build_dir` nella directory dell'installer.

8. **`_package_user_resources_kit`** — Chiama `tools/build_scripts/package_user_resources_kit.py` per assemblare un kit autonomo in `installer/<config>/ui_resources_kit/`. Questo kit autonomo consente agli utenti finali di personalizzare immagini, font e colori dei temi tramite scheda SD senza un clone completo del repository. Vedi [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

9. **`_log_firmware_artifacts`** — Aggiunge una voce con timestamp a `installer_history.log`, contrassegnando ogni file come `FACTORY` (dal build della factory) o `FIRMWARE` (da questa build).

10. **`generate_flash_map`** — Chiama `tools/flash_scripts/flash_mgr.py --generate` per produrre `flash_map.json` da `flash_params.json`, fornendo allo strumento di flash una mappa completa degli indirizzi per la directory dell'installer.

#### `check_variant(config)`

Valida una configurazione senza compilare. Esegue solo `idf.py reconfigure` (fase di configure di cmake + `cmake/sanity_check.cmake`). Usato dai comandi `build_mgr.py --check_*` per validare rapidamente l'intera matrice delle varianti senza attendere una compilazione.

#### Helper interni principali

| Funzione | Scopo |
|---|---|
| `parse_cmake_flags(cmake_args)` | Analizza `["-D", "KEY=VAL", ...]` in un dict `{KEY: VAL}` per l'ispezione programmatica |
| `build_config_name(cmake_args)` | Deriva il nome della sottodirectory dell'installer dai flag, ad es. `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Deriva la stringa per `generate_resources.py --variant`, ad es. `8mb_wifi_fluidnc`; restituisce `None` per combinazioni non riconosciute |
| `installer_dir_for(config)` | Restituisce il percorso assoluto `installer/<subdir>` (la formula differisce tra varianti factory e firmware) |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo quando `source_dir` esiste e contiene un file `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Associa `source_dir` a una variante factory in base al percorso dell'installer e chiama `build_variant` su di essa |
| `prepare_build_dir(build_dir)` | Crea la directory + scrive il marcatore `.idf_target`; svuota la directory in caso di target non corrispondente |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Esegue `idf.py build` con `IDF_TARGET=esp32s3` e `CMAKE_BUILD_PARALLEL_LEVEL` facoltativo |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Esegue `idf.py reconfigure` con `IDF_TARGET=esp32s3` |
| `generate_resources(cmake_args, build_dir)` | Costruisce ed esegue il processo `generate_resources.py` |
| `_package_user_resources_kit(...)` | Costruisce ed esegue il processo `package_user_resources_kit.py` |
| `generate_flash_map(config)` | Costruisce ed esegue il processo `flash_mgr.py --generate` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` con un messaggio nel log |
| `_show_size_report(build_dir, cwd)` | Esegue `idf.py size` |
| `_log_firmware_artifacts(...)` | Aggiunge a `installer_history.log` l'elenco dei file contrassegnati `FACTORY`/`FIRMWARE` |
| `_copy_ui_resources_bin(...)` | Copia `ui_resources_*.bin` dalla directory di build a quella dell'installer |
| `_get_jobs_env_value()` | Analizza `--jobs=N` da `sys.argv` per `CMAKE_BUILD_PARALLEL_LEVEL` |

**Costanti specifiche della scheda:**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — Punto di ingresso CLI

Un wrapper CLI minimale per l'uso diretto da parte degli sviluppatori, che importa da `variants.py` e `common.py`.

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` unisce sia `FACTORY_VARIANTS` sia `VARIANTS` in un unico namespace, così qualsiasi chiave di variante può essere raggiunta per nome indipendentemente dal tipo.

---

## Modifiche della build a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso di log) viene passato a `generate_resources.py` come `--build-name`, così un binario delle risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `8mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Flusso dei dati

### Risoluzione della configurazione della variante

```mermaid
flowchart LR
    A["Elenco dei flag cmake\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\ndict: da CHIAVE a valore]
    B --> C1[build_config_name\nnome della directory installer]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### Contenuti della directory dell'installer

Dopo una build del firmware riuscita, la directory dell'installer contiene:

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY: custom bootloader binary
├── partitions_8MB.bin                   ← FACTORY: partition table
├── factory_8MB.bin                      ← FACTORY: factory test/restore firmware
├── firmware.bin                         ← FIRMWARE: main application image
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE: UI partition (images + fonts + palettes + lang)
├── flash_map.json                       ← FIRMWARE: flash address map for flash_mgr.py
├── installer_history.log                ← audit log with FACTORY/FIRMWARE tags per file
└── ui_resources_kit/                    ← FIRMWARE: standalone SD-card customization kit
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← default PNG, font .c, theme .ini source files
    └── README.md
```

### Dipendenza dall'artefatto Factory

```mermaid
sequenceDiagram
    participant BV as build_variant (firmware)
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant (factory_8mb)
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)?
    alt bootloader_*.bin presente
        FA-->>CA: True
        CA->>BV: copia i file in installer/
    else directory mancante o vuota
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb config)
        FAC->>FDIR: produce bootloader_8MB.bin ecc.
        FB-->>CA: codice di ritorno 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: copia i file in installer/
    end
```

---

## Utilizzo

### Compilare una singola variante (diretta)

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### Compilare tramite `build_mgr.py` (consigliata per CI / matrice completa)

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### Prerequisiti

| Requisito | Dettagli |
|---|---|
| Python 3.9+ | Necessario per tutti gli script |
| ESP-IDF v5.4.3 | Deve essere installato; la variabile di ambiente `IDF_PATH` deve puntare ad esso |
| `idf.py` accessibile | `ensure_idf_py()` termina anticipatamente con un errore chiaro se `idf.py` non viene trovato in `$IDF_PATH/tools/idf.py` |

---

## Aggiunta o modifica delle varianti

Per aggiungere una nuova variante di firmware:

1. **Apri `variants.py`** e aggiungi una nuova voce al dict `VARIANTS`:

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **Controlla le regole di coerenza** — verifica che la combinazione di flag non violi `cmake/sanity_check.cmake` (ad es. `SOCKET_CLIENT_SERVICE` e `WEBUI_SERVER` non possono coesistere).

3. **Valida prima della build** per individuare rapidamente gli errori di cmake:

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **Nota:** `build_config_name()` e `resource_variant_string()` derivano automaticamente i nomi dai flag di cmake. Non sono necessarie modifiche a `common.py`, a meno che non venga introdotta una nuova dimensione di memoria o una nuova categoria di trasporto che la logica di parsing esistente non gestisce.

---

## Relazione con gli altri moduli

| Modulo | Relazione |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | Componente BSP compilato da questi script; fornisce `board_init`, `init_lvgl`, `lvgl_flush_cb`, `disp_on_vsync_event` e `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | Firmware factory compilato dalla variante `factory_8mb`; i suoi artefatti di bootloader e partizione vengono copiati automaticamente in ogni directory dell'installer del firmware regolare |
| [`Build, risorse e toolchain di sviluppo`](Build_and_Development_Tools.md) | `build_mgr.py` orchestra questa scheda insieme a tutte le altre; `generate_resources.py` e `package_user_resources_kit.py` vengono chiamati come sottoprocessi durante `build_variant` |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | Scheda sorella con struttura a tre file identica; stessa architettura di display parallelo RGB e stesso pattern `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | Scheda sorella; stesso pattern di build, display da 5 pollici |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | Scheda sorella; stesso pattern di build, display da 7 pollici |
