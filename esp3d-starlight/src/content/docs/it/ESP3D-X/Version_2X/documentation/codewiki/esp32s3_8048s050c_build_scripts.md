---
title: "Script di build per ESP32S3-8048S050C"
---

# Script di build per ESP32S3-8048S050C

## Introduzione

Il modulo `esp32s3_8048s050c_build_scripts` fornisce l'automazione della build in Python per la scheda **ESP32S3-8048S050C** — un pannello display touch capacitivo da 5 pollici 800×480 pilotato da un'interfaccia parallela RGB (controller ST7262). È una delle schede con il display più grande della famiglia di pulsantiere e utilizza lo stesso schema a tre script condiviso da tutte le schede in `boards/`:

| File | Scopo |
|---|---|
| `variants.py` | Dichiara tutte le configurazioni compilabili come dizionari denominati |
| `common.py` | Implementa l'intera pipeline di build che ogni variante esegue |
| `build_one.py` | Punto di ingresso CLI: seleziona una singola variante e la inoltra a `common.py` |

Questo modulo opera sulla **radice del repository** (per il firmware di produzione) e su `boards/esp32s3_8048s050c/Factory/` (per l'immagine di ripristino di fabbrica). Produce directory di installazione autonome utilizzate dalla toolchain di flash.

---

## Architettura del modulo

```mermaid
graph TD
    CLI["build_one.py\n(Punto di ingresso CLI)"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"import"| VAR
    CLI -->|"import"| COM
    COM -->|"legge il dict di configurazione"| VAR

    subgraph "Interni di common.py"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## Struttura delle directory

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## Riferimento dei componenti

### `variants.py` — Definizioni delle varianti di build

#### `make_variant_args(*on_flags) → list[str]`

La funzione factory per gli elenchi di argomenti CMake. Inizia impostando **ogni** opzione CMake nota su `OFF` (tramite `DEFAULT_OFF_CMAKE_ARGS`, costruita da `ROOT_CMAKE_OPTIONS`) e poi riattiva selettivamente solo i flag passati come argomenti.

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

Questo approccio a "whitelist" garantisce che i valori obsoleti presenti nella cache di una build precedente di una scheda o di una configurazione diversa non possano mai trapelare nella build corrente.

#### `ROOT_CMAKE_OPTIONS`

L'elenco esaustivo delle opzioni booleane CMake mutuamente esclusive e additive che `make_variant_args` reimposta. Correspondono direttamente alle dichiarazioni `OPTION()` nel `CMakeLists.txt` di primo livello del progetto.

| Categoria | Opzioni |
|---|---|
| **Selezione scheda** | `ESP32S3_8048S050C`, `ESP32S3_8048S043C`, `ESP32S3_8048S070C`, `ESP32S3_4827S043C`, `ESP32S3_8048_TOUCH_LCD_7`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (tutte le schede) |
| **Memoria flash** | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| **Destinazione del firmware** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_REPETIER`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_NONE` |
| **Trasporto** | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| **Servizi** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `UPDATE_SERVICE`, `NOTIFICATIONS_SERVICE`, `CAMERA_SERVICE` |
| **Web / Autenticazione** | `WEB_SERVICES`, `HTTPS_SERVICE`, `WEBUI_SERVER`, `WEBDAV_SERVICES`, `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE`, `ESP3D_AUTHENTICATION`, `DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — Firmware di produzione

| Chiave | Scheda | Memoria | Radio | Firmware CNC | Note |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Socket client, mDNS, Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | Seriale | FluidNC | Minima, senza rete |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | Seriale | GRBL | Minima, senza rete |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Socket client, mDNS, Lua |

Tutte le varianti di produzione condividono:
- `cwd` = `REPO_ROOT` (CMakeLists.txt del firmware principale)
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — Firmware di recupero

| Chiave | Memoria | `cwd` | Directory di build |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

I flag CMake della variante di fabbrica sono minimi: viene impostata solo la dimensione della memoria, senza flag di selezione della scheda o di servizio. Il `CMakeLists.txt` dell'applicazione di fabbrica stessa gestisce tutto il resto. Vedi [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md).

---

### `common.py` — Pipeline di build

#### Costanti della scheda

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` è fissata a `"res_800_480"` (800 × 480 pixel) e viene passata a `generate_resources.py` per selezionare le dimensioni corrette di icone e font per questo display. Se `board_config.cmake` modifica `RESOLUTION_SCREEN`, questa costante deve essere aggiornata perché corrisponda.

#### `build_variant(config) → int`

Il punto di ingresso principale della build. Restituisce `0` in caso di successo, un valore diverso da zero in caso di errore.

```mermaid
flowchart TD
    A([build_variant chiamato]) --> B{Flag --clean?}
    B -->|Sì| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([return 0])
    B -->|No| D[prepare_build_dir\ntag .idf_target marker]
    D --> E[generate_resources\nui_resources .bin + offsets header]
    E --> F{Risorse OK?}
    F -->|No| FAIL1([return valore non zero])
    F -->|Sì| G[run_cmake_build\nidf.py build]
    G --> H{Build OK?}
    H -->|No| FAIL2([return con valore non zero])
    H -->|Sì| I[_show_size_report]
    I --> J{cwd == REPO_ROOT?}
    J -->|Nessuna fase factory| OK([return 0])
    J -->|Sì| K[copy_factory_artifacts\nbootloader + partizioni + factory.bin]
    K --> L{Artefatti OK?}
    L -->|No| FAIL3([return 1])
    L -->|Sì| M[verifica del bootloader nell'installer]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([return 0])
```

#### `check_variant(config) → int`

Esegue `idf.py reconfigure` senza compilare. Serve per convalidare rapidamente la configurazione CMake (conflitti di flag, dipendenze mancanti). Il flag `--check` in `build_one.py` reindirizza a questa funzione.

#### `build_config_name(cmake_args) → str`

Ricava il nome della sottodirectory dell'installer dai flag CMake. Formato:

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

Esempi:
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

Deriva la stringa `--variant` per `generate_resources.py`. Formato:

```
<mem>mb_<transport>_<fw>
```

Esempi: `16mb_wifi_fluidnc`, `16mb_serial_grbl`. Restituisce `None` per le combinazioni non riconosciute, il che salta silenziosamente la generazione delle risorse e la creazione del kit.

#### `generate_resources(cmake_args, build_dir) → int`

Chiama `tools/build_scripts/generate_resources.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)) per produrre:
- `ui_resources_<variant>.bin` — immagine della partizione
- `esp3d_ui_offsets.h` — header degli offset dei simboli incluso dal firmware

Se esiste una directory `boards/esp32s3_8048s050c/resources/`, viene passata come `--board-resources` per iniettare le sostituzioni di icone/font specifiche della scheda prima dei valori predefiniti condivisi. Vedi la [guida allo sviluppo di ui_resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

#### `copy_factory_artifacts(cmake_args) → int`

Copia i tre artefatti di fabbrica da `Factory/installer/ESP3D-FACTORY_16MB/` nella directory di output dell'installer:

| File | Descrizione |
|---|---|
| `bootloader_16MB.bin` | Bootloader personalizzato (può includere hook di fabbrica) |
| `partitions_16MB.bin` | Binario della tabella delle partizioni |
| `factory_16MB.bin` | Applicazione di test di fabbrica + recupero OTA |

Se gli artefatti di fabbrica sono assenti o incompleti (directory vuota a causa di una build precedente fallita), viene chiamata `_build_missing_factory()` per avviare automaticamente una build di fabbrica prima di continuare.

`_factory_artifacts_complete()` protegge dal caso limite in cui `file(MAKE_DIRECTORY)` di cmake, in fase di configurazione, crea una directory vuota, che altrimenti sembrerebbe presente ma produrrebbe un'immagine di flash difettosa.

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

Scrive un file marcatore `.idf_target` contenente `"esp32s3"` nella directory di build. Nelle chiamate successive il marcatore viene riletto e confrontato; se la destinazione è cambiata (ad esempio lo stesso percorso `build/` è stato riutilizzato per una build ESP32-C3), la directory viene eliminata automaticamente prima di procedere.

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Richiama `tools/build_scripts/package_user_resources_kit.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)) per assemblare una cartella `ui_resources_kit/` autonoma all'interno della directory dell'installer. Gli utenti finali possono usare questo kit per personalizzare icone e font senza clonare il repository.

#### `_get_jobs_env_value() → str | None`

Analizza un argomento facoltativo `--jobs=N` inoltrato da `build_mgr.py`. Poiché `idf.py` non ha un'opzione CLI `-j`, il valore viene iniettato tramite la variabile di ambiente `CMAKE_BUILD_PARALLEL_LEVEL`, che il passo `cmake --build` sottostante rispetta indipendentemente dal generatore CMake.

---

### `build_one.py` — Punto di ingresso CLI

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` unisce `FACTORY_VARIANTS` e `VARIANTS` in un unico dizionario di ricerca, così entrambe le categorie sono raggiungibili dallo stesso comando.

---

## Pipeline di build — Flusso dei dati

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as Filesystem

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - scrive il marcatore .idf_target
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: scrive ui_resources_16mb_wifi_fluidnc.bin
    GR-->>FS: scrive esp3d_ui_offsets.h
    CM->>IDF: idf.py -B build_dir [cmake flags] build
    IDF-->>FS: scrive i file .bin, .elf, .map del firmware
    CM->>IDF: idf.py size  (report delle dimensioni)
    CM->>FS: copia Factory/installer/ESP3D-FACTORY_16MB/ → installer/
    CM->>FS: copia ui_resources_*.bin → installer/
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: write installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: append installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>FS: write installer/flash_map.json
    CM-->>BO: return 0
    BO-->>Dev: exit 0
```

## a14 Modifiche alla build

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di ogni configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, quindi un binario delle risorse è adatto alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `16mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Dettagli sulla configurazione delle varianti

### Varianti WiFi (`16mb_wifi_fluidnc`, `16mb_wifi_grblhal`)

```mermaid
graph LR
    subgraph "Flag abilitati"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\no GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

Le varianti WiFi usano `SOCKET_CLIENT_SERVICE` (socket TCP verso il controller CNC) anziché `WEBUI_SERVER`. Questo è il modello di prodotto "WiFi CNC" descritto nell'architettura del progetto — WiFi è riservato al collegamento di trasporto CNC. `SSDP_SERVICE` e `WEBUI_SERVER` **non** sono abilitati (sono in conflitto con `SOCKET_CLIENT_SERVICE` secondo `cmake/sanity_check.cmake`). Vedi [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

### Varianti seriali (`16mb_serial_fluidnc`, `16mb_serial_grbl`)

Impronta minima: sono abilitati solo `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` e `UPDATE_SERVICE`. Nessuno stack di rete viene inizializzato, massimizzando la DRAM disponibile per l'interfaccia e l'host GCode. Nemmeno il motore Lua è presente.

---

## Requisiti dell'ambiente

| Requisito | Note |
|---|---|
| **Python ≥ 3.8** | `subprocess`, f-strings, `os.path` |
| **ESP-IDF v5.4.3** | Percorso ricavato dalla variabile di ambiente `IDF_PATH`; il valore predefinito alternativo è un percorso Windows |
| **`IDF_TARGET`** | Impostato automaticamente su `esp32s3` dagli script; non sovrascriverlo |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | Facoltativo; trasmesso da `--jobs=N` |

---

## Directory di output dell'installer

Dopo una build riuscita di una variante di produzione, la directory dell'installer contiene tutto il necessario per flashare un dispositivo da zero:

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### Formato di `installer_history.log`

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## Relazione con gli altri script di build delle schede

Tutti i moduli degli script di build delle schede seguono lo stesso identico schema a tre file. Gli script di ESP32S3-8048S050C sono i più simili a quelli delle schede sorelle con pannello RGB:

| Modulo | Display | Risoluzione | Differenza principale |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | Display più piccolo, pipeline altrimenti identica |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | Display più grande, pipeline identica |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | Fornitore alternativo del pannello da 7" |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | Display SPI, ILI9341, strumenti Factory aggiuntivi |

Tutti questi moduli chiamano lo stesso tool condiviso in [tools_build_scripts.md](tools_build_scripts.md) (`generate_resources.py`, `package_user_resources_kit.py`) e lo stesso `flash_mgr.py`.

---

## Utilizzo

### Compila una singola variante

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### Compila tutte le varianti (tramite il gestore di build)

Lo script `tools/build_scripts/build_mgr.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)) coordina le build multi-scheda e multi-variante e chiama `build_one.py` per ogni voce. Trasmette `--jobs=N` per la compilazione parallela.

### Sovrascrivere il percorso IDF

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## Aggiunta di una nuova variante

1. Apri `variants.py`.
2. Chiama `make_variant_args(...)` con i flag richiesti e aggiungi una voce a `VARIANTS`:

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. Verifica che la nuova chiave di variante sia riconosciuta da `resource_variant_string()` in `common.py` — aggiungi lì una mappatura del trasporto se necessario.
4. Controlla la compatibilità dei vincoli di build con `cmake/sanity_check.cmake` prima di abilitare combinazioni di servizi (ad es. BT e WiFi non possono coesistere; `SOCKET_CLIENT_SERVICE` esclude `WEBUI_SERVER`). Vedi [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Documentazione correlata

- **Livello BSP**: [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) — `board_init()`, flush LVGL, driver touch, vsync, protezione accesso SD
- **App di fabbrica**: [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) — hook del bootloader, recupero OTA, menu di aggiornamento SD
- **Strumenti condivisi**: [tools_build_scripts.md](tools_build_scripts.md) — `generate_resources.py`, `build_mgr.py`, `package_user_resources_kit.py`
- **Risorse UI**: [ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — formato della partizione, override specifici della scheda, aggiornamento della scheda SD
- **Matrice delle funzionalità**: [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — modello di utilizzo WiFi/CNC, esclusioni di servizi
- **Vincoli di memoria**: [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — budget di heap per configurazione di trasporto
- **Architettura del display**: [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — pannello parallelo RGB, specificità ST7262
