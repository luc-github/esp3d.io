---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## Introduzione

Il modulo `esp32s3_bzm_tft35_gt911_build_scripts` contiene l'automazione della build in Python specifica della scheda per il target hardware **ESP32-S3 BZM TFT35 GT911** — una scheda ESP32-S3 con un display ST7796 SPI da 480×320 e un controller touch capacitivo GT911.

Questi script si trovano in `boards/esp32s3_bzm_tft35_gt911/build_scripts/` e costituiscono il punto di ingresso autorevole unico per compilare, pacchettizzare e installare qualsiasi variante del firmware per questa scheda. Orchestrano l'intera pipeline: generazione delle risorse dell'interfaccia web, build cmake di ESP-IDF tramite `idf.py`, gestione degli artefatti factory, pacchettizzazione dell'installer e generazione della flash-map.

Il modulo è un'istanza di uno schema di build specifico della scheda ripetuto in tutto il livello BSP; i suoi omologhi fratelli seguono una struttura identica a tre file. Laddove quelle schede differiscono per l'hardware (driver del display, controller touch, risoluzione, memoria), le differenze sono isolate completamente all'interno di `variants.py` e dei file `CMakeLists.txt` / `sdkconfig` della scheda — la logica della pipeline in `common.py` è condivisa per convenzione.

---

## Architettura

### Struttura del modulo

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### Relazioni tra i componenti

```mermaid
graph TD
    A[build_one.py\n::main] -->|cerca la configurazione della variante| B[variants.py\n::make_variant_args]
    A -->|delega a| C[common.py\n::build_variant]
    A -->|delega a| D[common.py\n::check_variant]

    B --> E[Dizionario VARIANTS\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[Dizionario FACTORY_VARIANTS\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[Artefatti factory\nbootloader + partizioni]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### Posizione nel sistema più ampio

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\napp factory + bootloader]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[firmware .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|chiama| GR
    BS -->|chiama idf.py| BSP
    BS -->|copia da| FAC
    BS -->|chiama| PK
    BS -->|chiama| FM
    BS -->|produce| Output
```

> Vedi [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) per il layer BSP di runtime a cui questa build è destinata.  
> Vedi [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) per l'app factory i cui artefatti vengono utilizzati qui.  
> Vedi [tools_build_scripts.md](tools_build_scripts.md) per la toolchain condivisa per la generazione delle risorse invocata da questi script.

---

## Riferimento dei componenti

### `variants.py` — Matrice delle varianti

#### `make_variant_args(*on_flags)`

La base del sistema di varianti. Produce un elenco completo di argomenti cmake `-D` mediante:

1. Parte da `DEFAULT_OFF_CMAKE_ARGS`: ogni opzione cmake nota (selettori di scheda, memoria, PSRAM, trasporti, destinazioni del firmware, funzionalità) impostata esplicitamente su `OFF`.
2. Estende quell'elenco con ciascun argomento `on_flags` formattato come `-D <flag>` (contiene già `=ON`).

**Perché prima tutto OFF?**  
Il cmake di ESP-IDF conserva i valori nella cache tra una build e l'altra. Senza azzerare esplicitamente ogni opzione, una cache obsoleta di una variante precedente potrebbe attivare silenziosamente alcune funzionalità in una nuova build. La base con tutto OFF impedisce la contaminazione tra varianti.

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### Registro delle varianti

Tutte le varianti sono definite come dizionari Python in `VARIANTS` e `FACTORY_VARIANTS`. Ogni voce contiene:

| Chiave | Descrizione |
|-----|-------------|
| `name` | Stringa identificativa canonica |
| `cmake` | Elenco di argomenti `-D` prodotti da `make_variant_args` |
| `cwd` | Directory di lavoro per `idf.py` (`REPO_ROOT` per il firmware, `FACTORY_DIR` per la factory) |
| `build_dir` | Percorso assoluto della directory di build cmake |

**Varianti firmware (`VARIANTS`)**

| Nome variante | Memoria | Trasporto | Firmware | Funzionalità principali |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi (socket client) | FluidNC | mDNS, LUA, TFT UI, touch |
| `8mb_serial_fluidnc` | 8 MB | seriale UART | FluidNC | TFT UI, touch |
| `8mb_serial_grbl` | 8 MB | seriale UART | GRBL | TFT UI, touch |
| `8mb_wifi_grblhal` | 8 MB | WiFi (socket client) | grblHAL | mDNS, TFT UI, touch |

**Variante factory (`FACTORY_VARIANTS`)**

| Nome variante | Memoria | Scopo |
|---|---|---|
| `factory_8mb` | 8 MB | Flash iniziale: bootloader personalizzato + tabella delle partizioni + app factory |

> **Nota**: le varianti factory impostano `cwd = FACTORY_DIR` (la sottodirectory `Factory/`) e vengono compilate separatamente dal firmware principale. Producono i binari del bootloader e delle partizioni da cui dipendono tutte le varianti regolari.

#### Costanti specifiche della scheda

| Costante | Valore | Scopo |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | Passata a `generate_resources.py` per selezionare le dimensioni corrette di icone/font per il display ST7796 480×320 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Impostata forzatamente nell'ambiente di build per prevenire discrepanze del target IDF dovute alle impostazioni di VSCode o della shell |

---

### `common.py` — Motore della pipeline di build

#### `build_variant(config)`

La funzione di build principale. Esegue la pipeline completa per un dato dizionario di configurazione della variante.

```mermaid
flowchart TD
    Start([build_variant chiamato]) --> Clean{Flag --clean?}
    Clean -->|Sì| Wipe[wipe build_dir\nwipe installer_dir\nreturn 0]
    Clean -->|No| Prep[prepare_build_dir\ntag dir with .idf_target]

    Prep --> GenRes[generate_resources\nui_resources partition .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{Errore?}
    ResFail -->|Sì| Fail([OPERAZIONE FALLITA])
    ResFail -->|No| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{Fallito?}
    CMakeFail -->|Sì| Fail
    CMakeFail -->|No| Size[_show_size_report\nidf.py size]

    Size --> IsMain{cwd == REPO_ROOT?\nfirmware variant}
    IsMain -->|No - variante factory| Done([OK])
    IsMain -->|Sì| CopyFac[copy_factory_artifacts\nbootloader + partitions]
    CopyFac --> FacFail{Fallito?}
    FacFail -->|Sì| Fail
    FacFail -->|No| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**Comportamenti principali**:

- `--clean` salta l'intera build e rimuove solo gli artefatti: restituisce `0` immediatamente dopo la pulizia.
- Per le varianti factory (`cwd != REPO_ROOT`), vengono eseguiti solo i passaggi fino a `_show_size_report`. I passaggi di pacchettizzazione degli artefatti vengono saltati.
- Se `copy_factory_artifacts` rileva binari factory mancanti, **avvia automaticamente una build factory** prima di continuare. In questo modo il bootloader e la tabella delle partizioni sono sempre disponibili.

#### `check_variant(config)`

Una modalità di verifica leggera che esegue `idf.py reconfigure` (solo configurazione cmake) senza compilare. Usata con il flag `--check` in `build_one.py`. Utile per convalidare i flag cmake e sdkconfig senza il costo della build completa.

#### Helper per la generazione delle risorse

| Funzione | Scopo |
|---|---|
| `resource_variant_string(cmake_args)` | Converte i flag cmake nella stringa di variante di `generate_resources.py` (ad esempio `8mb_wifi_fluidnc`). Restituisce `None` per le varianti factory, che non hanno una partizione di risorse UI. |
| `generate_resources(cmake_args, build_dir)` | Invoca `tools/build_scripts/generate_resources.py` con gli argomenti corretti `--variant`, `--resolution`, `--partition-csv` e `--out`. Passa facoltativamente `--board-resources` se esiste una directory `resources/` sotto la root della scheda. |

#### Gestione della directory di build

| Funzione | Scopo |
|---|---|
| `prepare_build_dir(build_dir)` | Verifica che `build_dir` esista e scrive un file marcatore `.idf_target`. Chiama prima `_ensure_clean_build_dir` per cancellare la directory se la target memorizzata nella cache non corrisponde a `esp32s3`. |
| `_ensure_clean_build_dir(build_dir)` | Legge `.idf_target` da una directory di build esistente. Se il valore non corrisponde a `EXPECTED_IDF_TARGET`, la directory viene rimossa con `shutil.rmtree` per prevenire corruzioni cross-target. |

#### Gestione degli artefatti factory

| Funzione | Scopo |
|---|---|
| `copy_factory_artifacts(cmake_args)` | Copia i binari del bootloader e delle partizioni da `Factory/installer/ESP3D-FACTORY_8MB/` in `installer/<variant>/`. Salta `size_report.txt` per evitare di sovrascrivere il report della variante del firmware. |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo se `source_dir` esiste e contiene almeno un file `bootloader_*.bin`. Una directory vuota (configurata con cmake ma mai compilata) viene trattata come una directory mancante. |
| `_build_missing_factory(source_dir)` | Individua la variante factory il cui output dell'installer corrisponde a `source_dir` e chiama `build_variant` su di essa. Usata per le ricostruzioni automatiche della factory. |

#### Pacchettizzazione dell'installer

| Funzione | Scopo |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia tutti i file `ui_resources_*.bin` dalla directory di build nella directory dell'installer. |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Chiama `tools/build_scripts/package_user_resources_kit.py` per assemblare la directory autonoma `ui_resources_kit/`, un bundle autonomo che gli utenti finali possono usare per personalizzare icone, font e colori dei temi senza un checkout completo del repository. Richiede un manifest JSON prodotto da `generate_resources.py`. |
| `generate_flash_map(config)` | Chiama `tools/flash_scripts/flash_mgr.py --generate` per produrre il JSON della flash map della variante, che l'installer web e gli strumenti di flash utilizzano per sapere esattamente cosa flashare a quali indirizzi. |
| `_log_firmware_artifacts(...)` | Aggiunge una sezione con timestamp a `installer_history.log` che classifica ogni file come `FACTORY` o `FIRMWARE` a scopo di audit. |

#### Utilità per la denominazione cmake

| Funzione | Scopo |
|---|---|
| `build_config_name(cmake_args)` | Deriva il nome della directory di output della variante leggibile da un umano (ad esempio `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`) a partire dai flag cmake. Usato sia per `installer/<subdir>` sia per le voci di log. |
| `installer_dir_for(config)` | Restituisce il percorso assoluto di output dell'installer per qualsiasi configurazione di variante. Le varianti regolari corrispondono a `REPO_ROOT/installer/<build_config_name>`. Le varianti factory corrispondono a `Factory/installer/ESP3D-FACTORY_8MB`. |
| `parse_cmake_flags(cmake_args)` | Analizza una lista di argomenti cmake `-D` in un dict `{name: value}`. Gestisce sia la forma `-D NAME=VALUE` (due token) sia quella `-DNAME=VALUE` (token singolo). |

#### Gestione dell'ambiente e di IDF

| Funzione | Scopo |
|---|---|
| `ensure_idf_py()` | Verifica che `idf.py` esista in `IDF_PATH/tools/idf.py`. Stampa un errore chiaro ed esce se non viene trovato. `IDF_PATH` viene letto dall'ambiente (predefinito `C:\Users\luc\esp\v5.4.3\esp-idf`). |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Assembla ed esegue `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`. Impone `IDF_TARGET=esp32s3` nell'ambiente del processo figlio. Passa `CMAKE_BUILD_PARALLEL_LEVEL` se è stato indicato `--jobs=N`. |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Come `run_cmake_build`, ma esegue `reconfigure` invece di `build`. |
| `_get_jobs_env_value()` | Cerca in `sys.argv` un argomento `--jobs=N` inoltrato da `build_mgr.py`. Il valore viene passato tramite `CMAKE_BUILD_PARALLEL_LEVEL` perché `idf.py` non accetta un flag `-j` da CLI. |

---

### `build_one.py` — Punto di ingresso CLI

#### `main()`

L'interfaccia a riga di comando autonoma per puntare a una singola variante con nome.

**Utilizzo**:
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**Comportamento**:
1. Analizza `sys.argv` per estrarre il nome della variante e i flag delle opzioni.
2. Unisce `FACTORY_VARIANTS` e `VARIANTS` in un unico dizionario di ricerca.
3. Se non viene indicato un nome, stampa l'elenco delle varianti disponibili ed esce con codice 1.
4. Se il nome non è noto, stampa un errore ed esce con codice 1.
5. `--check`: chiama `check_variant()` (solo riconfigurazione cmake).
6. Predefinito: chiama `build_variant()` (pipeline di compilazione completa).

**Esempi**:
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` viene tipicamente invocato da `build_mgr.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)) durante la compilazione della matrice completa delle varianti, ma può essere eseguito anche manualmente per i cicli di sviluppo su una singola variante.

---

## Flusso dei dati

### Pipeline di compilazione completa del firmware

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as File system

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\nscrive il marcatore .idf_target

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\nenv: IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin, firmware.elf, map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: report delle dimensioni (stdout)

    CM->>FS: copy_factory_artifacts()\nFactory/installer/ESP3D-FACTORY_8MB/ in installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\nbuild_dir/*.bin in installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### Dipendenza della build automatica di fabbrica

```mermaid
flowchart TD
    FW[Variante del firmware da compilare\nad es. 8mb_wifi_fluidnc] --> Check{Artefatti Factory\npresenti in\nFactory/installer/ESP3D-FACTORY_8MB/?}
    Check -->|Sì - bootloader_8MB.bin trovato| Copy[Copia in installer/<variant>/]
    Check -->|No o directory vuota| AutoBuild[_build_missing_factory\nCompila prima factory_8mb]
    AutoBuild --> Check2{Compilazione riuscita?}
    Check2 -->|Sì| Copy
    Check2 -->|No| Fail[FAILED: artefatti Factory non disponibili]
    Copy --> Continue[Continua la pipeline del firmware]
```

### Mappatura delle stringhe della variante delle risorse

```mermaid
flowchart LR
    CMake["flag cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["flag cmake\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["Variante factory\nnessun flag WIFI/BT/FW"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() saltato\nnessuna partizione UI per la factory"]
```

---

## Modifiche alla build di a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ricorre a `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso di log) viene passato a `generate_resources.py` come `--build-name`, così un binario delle risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `8mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Struttura dell'output dell'installer

Dopo una build riuscita di `8mb_wifi_fluidnc`, la directory `installer/` contiene:

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

L'app di fabbrica viene compilata separatamente e salvata in:

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## Matrice delle funzionalità delle varianti

| Variante | Flash | Trasporto CNC | Firmware | WiFi | mDNS | LUA | Aggiornamento |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Client socket (TCP) | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | Seriale UART | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | Seriale UART | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Client socket (TCP) | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

Tutte le varianti del firmware includono: `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` e `SERIAL_SERVICE` (anche le varianti WiFi mantengono la seriale per il debug/fallback).

> ⚠️ WiFi e Bluetooth sono mutuamente esclusivi su questa scheda (nessuna PSRAM). Per BZM TFT35 GT911 non sono definite varianti BT — solo WiFi o seriale. Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) e `cmake/sanity_check.cmake` per i vincoli sottostanti.

---

## Guida per gli sviluppatori

### Prerequisiti

- ESP-IDF v5.4.3 installato e `IDF_PATH` impostato nell'ambiente (oppure il percorso Windows predefinito `C:\Users\luc\esp\v5.4.3\esp-idf` deve essere valido).
- Python 3.x solo con la libreria standard (nessuna dipendenza di terze parti in questi script).
- sdkconfig e CMakeLists.txt specifici della scheda presenti in `boards/esp32s3_bzm_tft35_gt911/`.

### Compilazione di una singola variante

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### Compilazione tramite build_mgr

Il `tools/build_scripts/build_mgr.py` condiviso può gestire tutte le varianti della scheda. Chiama `build_one.py` per ogni variante e inoltra `--jobs=N` per la compilazione cmake parallela:

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

Consulta [tools_build_scripts.md](tools_build_scripts.md) per la documentazione completa di `build_mgr.py`.

### Aggiunta di una nuova variante

1. Apri `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`.
2. Aggiungi una nuova voce a `VARIANTS` usando `make_variant_args()`:

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. Verifica che la variante risolva a una stringa di risorsa riconosciuta controllando `resource_variant_string()` — il trasporto deve essere uno tra `wifi`, `bt`, `bt_serial`, `bt_ble` o `serial`.
4. Conferma i vincoli: BT e WiFi non possono essere combinati su questa scheda (nessuna PSRAM). Vedi `cmake/sanity_check.cmake`.

### Numero di job paralleli

Passa `--jobs=N` come argomento da riga di comando; `common.py` lo intercetta e imposta `CMAKE_BUILD_PARALLEL_LEVEL`:

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### Build di sviluppo vs produzione

Per impostazione predefinita, `PROD_BUILD=ON` viene passato a cmake (rimozione dei simboli di debug, ecc.). Passa `--dev` per disabilitarlo:

```bash
python build_one.py 8mb_serial_grbl --dev
```

### Override dell'interfaccia specifici della scheda

Inserisci PNG di icone personalizzate, font o file di colori del tema in `boards/esp32s3_bzm_tft35_gt911/resources/`. Gli script di build rilevano automaticamente questa directory e passano `--board-resources` a `generate_resources.py`, sovrascrivendo i valori predefiniti condivisi solo per questa scheda.

Consulta [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) (ui_resources) e [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) per l'intero flusso di lavoro.

---

## Relazione con le schede sorelle

Tutte le schede del layer BSP condividono lo stesso schema di script di build con tre file. Gli script di `esp32s3_bzm_tft35_gt911` sono strutturalmente identici a quelli delle schede sorelle: le differenze specifiche della scheda sono:

| Aspetto | esp32s3_bzm_tft35_gt911 | Esempio: esp32s3_8048s070c |
|---|---|---|
| Costante `RESOLUTION` | `res_480_320` | `res_800_480` |
| Flag cmake della scheda | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| Driver del display | ST7796 SPI | ST7262 RGB parallelo |
| Controller touch | GT911 (capacitivo I2C) | GT911 (capacitivo I2C) |
| Varianti definite | 4 firmware + 1 factory | set di varianti diverso |

Per la documentazione sulle schede sorelle, consulta i rispettivi file `*_build_scripts.md` (ad es. [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)).
