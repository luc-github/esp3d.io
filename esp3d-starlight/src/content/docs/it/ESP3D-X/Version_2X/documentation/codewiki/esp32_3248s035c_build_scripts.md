---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

Script di automazione della build per la scheda **ESP32-3248S035C** (ESP32, 4 MB di flash, display ST7796 SPI da 480 × 320 con touch capacitivo GT911). Questi tre script Python definiscono ogni *variante* denominata del firmware per questa scheda e coordinano l'intera pipeline di build: generazione delle risorse dell'interfaccia, compilazione ESP-IDF, iniezione degli artefatti di fabbrica, assemblaggio dell'installer e generazione della flash-map.

---

## Indice

1. [Posizione del modulo](#1-posizione-del-modulo)
2. [Panoramica dei file](#2-panoramica-dei-file)
3. [Sistema di varianti](#3-sistema-di-varianti)
4. [Pipeline di build](#4-pipeline-di-build)
5. [Convenzioni di directory e percorsi](#5-convenzioni-per-directory-e-percorsi)
6. [Riferimento dei componenti](#6-riferimento-dei-componenti)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Ambiente e prerequisiti](#7-ambiente-e-prerequisiti)
8. [Utilizzo](#8-utilizzo)
9. [Dipendenze tra moduli](#9-dipendenze-tra-moduli)

---

## 1. Posizione del modulo

Questo modulo è uno dei tre sotto-moduli fratelli che insieme costituiscono il pacchetto completo della scheda `esp32_3248s035c`. Gli altri due fratelli sono documentati separatamente:

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** — i sorgenti dell'app Factory di cui questo modulo copia l'output della build nella directory dell'installer di ogni variante regolare.
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** — il Board Support Package compilato in ogni variante del firmware.

Gli script di build invocano anche le utilità di **[tools\_build\_scripts](tools_build_scripts.md)** per la generazione delle risorse dell'interfaccia e per la creazione del kit di installazione.

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>(board_init, LVGL, touch)"]
    FACTORY["esp32_3248s035c_factory<br/>(app factory, bootloader)"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"flag -D di cmake"| IDF
    BUILD -->|"chiama"| TOOLS
    FACTORY -->|"bootloader + partizioni<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilato nel firmware"| IDF
    IDF -->|"firmware.bin + dati OTA"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

---

## 2. Panoramica dei file

| File | Ruolo |
|------|------|
| `variants.py` | Dichiara ogni variante di build con un nome come un dict Python con i flag cmake, la directory di lavoro e la directory di build. Unica fonte di verità per *ciò* che può essere compilato. |
| `common.py` | Implementa l'intera pipeline di build — pulizia, invocazione di cmake, generazione delle risorse, iniezione degli artefatti di fabbrica, assemblaggio dell'installer e generazione della flash-map. |
| `build_one.py` | Punto di ingresso CLI leggero. Analizza il nome della variante da `sys.argv`, quindi delega a `check_variant()` o `build_variant()` in `common.py`. |

```mermaid
graph LR
    CLI["build_one.py<br/>(punto di ingresso CLI)"]
    COMMON["common.py<br/>(logica della pipeline)"]
    VARIANTS["variants.py<br/>(registro delle varianti)"]

    CLI -->|"importa VARIANTS, FACTORY_VARIANTS"| VARIANTS
    CLI -->|"chiama build_variant() / check_variant()"| COMMON
    COMMON -->|"legge cmake / cwd / build_dir"| VARIANTS
```

---

## 3. Sistema di varianti

### 3.1 Principio di progettazione

Ogni variante è un semplice `dict` Python con quattro chiavi:

| Chiave | Tipo | Descrizione |
|-----|------|-------------|
| `name` | `str` | Identificatore leggibile dall'uomo, usato anche come suffisso della directory di build |
| `cmake` | `list[str]` | Elenco ordinato di argomenti `-D KEY=VALUE` passati così come sono a `idf.py` |
| `cwd` | `str` | Directory di lavoro per `idf.py` (`REPO_ROOT` per le varianti regolari, `FACTORY_DIR` per la variante di fabbrica) |
| `build_dir` | `str` | Percorso assoluto della directory degli artefatti di build |

### 3.2 Registro delle varianti (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTI (firmware regolare)"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"artefatti richiesti da"| V1
    FV1 -->|"artefatti richiesti da"| V2
    FV1 -->|"artefatti richiesti da"| V3
    FV1 -->|"artefatti richiesti da"| V4
```

#### Matrice delle funzionalità

| Variante | Memoria | Trasporto | Firmware | MDNS | Socket Client | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + Seriale | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | Seriale | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | Seriale | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + Seriale | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | Seriale | Marlin (preparativi a14) | — | — | — |
| `factory_4mb` *(speciale)* | 4 MB | — | Factory App | — | — | — |

> **Nota:** `SOCKET_CLIENT_SERVICE=ON` viene usato per il controllo CNC via WiFi (socket TCP verso la macchina). `WEBUI_SERVER` e `WS_SERVER_SERVICE` sono volutamente su OFF: la radio WiFi è dedicata al collegamento CNC. Consulta la [feature resource matrix](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per i dettagli.

### 3.3 `make_variant_args()` — Generazione dei flag

`make_variant_args()` inizia impostando **ogni** opzione cmake nota su `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), poi sovrascrive selettivamente alcuni flag specifici a `ON`. In questo modo si evita che valori obsoleti della cache cmake di una build precedente con un profilo diverso trapelino in quella corrente.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Elenco ROOT_CMAKE_OPTIONS<br/>(tutti i flag scheda / memoria / trasporto /<br/>firmware / funzionalità)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Elenco argomenti cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

L'elenco finale viene aggiunto alla riga di comando `idf.py`, così le voci `-D` successive prevalgono su quelle precedenti per i flag che vengono abilitati.

---

## 4. Pipeline di build

**Modifiche alla build di a14:**

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ripiega su `build_config_name()`. Anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, così un binario delle risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `4mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Build completa

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"--clean flag?"}
    WIPE["clean_build_dir(build_dir)\nclean installer_dir"]
    RETURN_CLEAN(["return 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → wipe if IDF_TARGET mismatch\n• write .idf_target marker = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• derive variant string (e.g. '4mb_wifi_fluidnc')\n• call generate_resources.py --variant … --resolution res_480_320\n• output: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0?"}
    FAIL_RES(["FAILED: generazione di ui_resources"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forced in env\n• CMAKE_BUILD_PARALLEL_LEVEL from --jobs=N"]
    CMAKE_FAIL{"rc != 0?"}
    FAIL_BUILD(["FAILED: build cmake"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT?\n(regular variant)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• origine: Factory/installer/ESP3D-FACTORY_4MB/\n• build automatica del factory se gli artefatti mancano\n• copia bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• log su installer_history.log"]
    FACTORY_FAIL{"rc != 0?"}
    FAIL_FACTORY(["FALLITO: artefatti factory"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• copia ui_resources_*.bin in installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• chiama package_user_resources_kit.py\n• output: installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• aggiunge la sezione FIRMWARE a installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• chiama flash_mgr.py --variant-dir … --generate\n• output: installer/<config>/<config>.json"]
    OK(["return 0 - OK"])

    START --> CLEAN
    CLEAN -- sì --> WIPE --> RETURN_CLEAN
    CLEAN -- no --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- sì --> FAIL_RES
    GEN_FAIL -- no --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- sì --> FAIL_BUILD
    CMAKE_FAIL -- no --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- sì --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- sì --> FAIL_FACTORY
    FACTORY_FAIL -- no --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- no --> OK
```

### 4.2 `check_variant()` — Solo convalida della configurazione

Un percorso leggero che esegue `idf.py reconfigure` (solo fase di configurazione cmake, nessuna compilazione) per convalidare i flag cmake senza produrre alcun binario.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir forza la riconfigurazione"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FALLITO: stampa l'errore, restituisce rc"])
    OK(["OK: restituisce 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- sì --> FAIL_OUT
    FAIL -- no --> OK
```

### 4.3 Auto-bootstrap degli artefatti factory

Le varianti normali dipendono dai binari del bootloader e della tabella delle partizioni compilati dalla variante factory. `copy_factory_artifacts()` implementa una dipendenza auto-riparante:

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["ERRORE: impossibile produrre gli artefatti factory"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- sì --> COPY --> DONE
    PRESENT -- no --> BUILD_FACTORY --> VERIFY
    VERIFY -- sì --> COPY
    VERIFY -- no --> ERROR
```

### 4.4 Protezione IDF_TARGET

Per evitare che directory di build obsolete riferite a un target di chip diverso (ad esempio una build ESP32-S3) causino una compilazione errata silenziosa, `prepare_build_dir()` scrive un file marcatore `.idf_target` e cancella la directory se il target memorizzato nella cache non corrisponde a `"esp32"`.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir esiste?"}
    READ_MARKER["leggere .idf_target"]
    MATCH{"cached == 'esp32'?"}
    WIPE["shutil.rmtree(build_dir)\n(mismatch: wipe)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["scrivere .idf_target = 'esp32'"]

    DIR_EXISTS -- sì --> READ_MARKER --> MATCH
    MATCH -- no --> WIPE --> MKDIR --> WRITE
    MATCH -- sì --> WRITE
    DIR_EXISTS -- no --> MKDIR --> WRITE
```

---

## 5. Convenzioni per directory e percorsi

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### Denominazione della directory dell'installer

`build_config_name()` deriva il nome della sottodirectory dell'installer dai flag cmake:

```
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

Per la variante factory (`cwd == FACTORY_DIR`), al suo posto viene utilizzato il nome fisso `ESP3D-FACTORY_4MB`.

---

## 6. Riferimento dei componenti

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Genera la lista di argomenti cmake per una variante. Parte da `DEFAULT_OFF_CMAKE_ARGS` (tutti i flag in `ROOT_CMAKE_OPTIONS` impostati a `OFF`) e aggiunge ogni elemento di `on_flags` come `-D <flag>` per sovrascriverlo a `ON`.

#### `ROOT_CMAKE_OPTIONS`

Elenco principale di ogni opzione cmake attivabile dell'intero progetto, raggruppate per categoria:

| Categoria | Esempi |
|----------|---------|
| Selezione della scheda | `ESP32_3248S035C`, `ESP32_3248S035R`, `ESP32S3_4827S043C`, … |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Destinazione del firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Trasporti | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Funzionalità | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

#### `VARIANTS`

| Chiave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| Chiave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### Costanti

| Nome | Valore / Origine |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | Due livelli sopra `build_scripts/` |
| `IDF_PATH` | variabile di ambiente `$IDF_PATH`, predefinita `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (codificata direttamente per questa scheda) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Funzioni pubbliche

| Funzione | Firma | Scopo |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | Esegue l'intera pipeline di build per una variante |
| `check_variant` | `(config: dict) → int` | Esegue solo la riconfigurazione cmake (nessuna compilazione) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcola il percorso della directory di output dell'installer |
| `generate_flash_map` | `(config: dict)` | Invoca `flash_mgr.py --generate` dopo una build riuscita |

#### Funzioni interne

| Funzione | Scopo |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analizza le coppie `-D KEY=VALUE` dalla lista di argomenti cmake in un `dict` |
| `build_config_name(cmake_args)` | Deriva il nome della configurazione leggibile (usato come nome della directory dell'installer) |
| `resource_variant_string(cmake_args)` | Deriva la stringa `--variant` per `generate_resources.py` (ad es. `"4mb_wifi_fluidnc"`); restituisce `None` per le varianti factory |
| `generate_resources(cmake_args, build_dir)` | Chiama `generate_resources.py`; salta silenziosamente se non è presente una variante di risorse |
| `copy_factory_artifacts(cmake_args)` | Copia i binari factory nella directory dell'installer; esegue automaticamente la build della factory se manca |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo se `source_dir` contiene almeno un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Individua ed esegue la build della variante factory corrispondente confrontando le directory dell'installer |
| `prepare_build_dir(build_dir)` | Crea la directory di build e scrive `.idf_target`; la svuota prima se il target non corrisponde |
| `_ensure_clean_build_dir(build_dir)` | Svuota la directory di build se il marcatore `.idf_target` non corrisponde a `EXPECTED_IDF_TARGET` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Esegue `idf.py … build` con `IDF_TARGET=esp32` forzato nell'ambiente |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Esegue `idf.py … reconfigure` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` con verifica dell'esistenza |
| `_show_size_report(build_dir, cwd)` | Esegue `idf.py size` (informativo, non bloccante) |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` dalla directory di build alla directory dell'installer |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Chiama `package_user_resources_kit.py`; i fallimenti non sono bloccanti (WARN) |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Aggiunge una sezione `FIRMWARE` a `installer_history.log` |
| `ensure_idf_py()` | Interrompe con un errore chiaro se il percorso `IDF_PY` non esiste |
| `_get_jobs_env_value()` | Estrae `--jobs=N` da `sys.argv` da usare come `CMAKE_BUILD_PARALLEL_LEVEL` |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

Il registro unito (`{**FACTORY_VARIANTS, **VARIANTS}`) fa sì che `factory_4mb` e tutte le varianti regolari siano accessibili dalla stessa CLI senza distinguere tra i due dizionari.

---

## 7. Ambiente e prerequisiti

| Requisito | Dettagli |
|------------|---------|
| ESP-IDF | v5.4.3, attivato nella shell corrente (`idf.py` nel PATH o `IDF_PATH` impostato) |
| Python | 3.x (gli script richiamano se stessi tramite `sys.executable`) |
| `IDF_PATH` | Deve puntare alla radice di ESP-IDF; il valore predefinito di riserva è `C:\Users\luc\esp\v5.4.3\esp-idf` |
| Target IDF della scheda | `esp32` (imposto tramite la variabile di ambiente `IDF_TARGET` e il marcatore `.idf_target`) |
| `tools/build_scripts/generate_resources.py` | Necessario per la generazione della partizione delle risorse dell'interfaccia |
| `tools/build_scripts/package_user_resources_kit.py` | Necessario per il packaging del kit (non fatale se fallisce) |
| `tools/flash_scripts/flash_mgr.py` | Necessario per la generazione del JSON della flash map (chiamato dopo la build) |

> **Build parallele:** Passa `--jobs=N` tramite `build_mgr.py`. Il valore viene inoltrato come `CMAKE_BUILD_PARALLEL_LEVEL` nell'ambiente; `idf.py` non accetta `-j` direttamente.

> **Build di produzione rispetto a quelle di sviluppo:** Per impostazione predefinita (quando `--dev` è assente) il flag cmake `-D PROD_BUILD=ON` viene iniettato automaticamente. Passa `--dev` sulla riga di comando per evitarlo.

---

## 8. Utilizzo

### Compila una singola variante

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### Pulisci le directory di build e installer di una variante

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### Valida la configurazione cmake senza compilare

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### Elenca tutte le varianti disponibili

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### Compila tutte le varianti tramite build\_mgr

Il file di primo livello `tools/build_scripts/build_mgr.py` orchestra le build multi-scheda e multi-variante e inoltra `--jobs=N` per il parallelismo. Consulta [tools\_build\_scripts](tools_build_scripts.md) per i dettagli.

---

## 9. Dipendenze tra moduli

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph Strumenti esterni
        GENRES["tools/build_scripts/generate_resources.py<br/>binario della partizione delle risorse UI"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>ui_resources_kit/ autonomo"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>mappa flash JSON"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>build con cmake + ninja"]
    end

    subgraph Moduli correlati
        BSP["esp32_3248s035c_bsp<br/>compilato nel firmware"]
        FACTORYMOD["esp32_3248s035c_factory<br/>(origine degli artefatti factory)"]
    end

    subgraph Output dell'installer
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"subprocess"| GENRES
    BS -->|"subprocess"| PKGKIT
    BS -->|"subprocess"| FLASHMGR
    BS -->|"subprocess"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"mappa flash dei *.json"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>bootloader · partizioni · factory.bin"| INSTALLER
    BSP -.->|"componente cmake"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### Riepilogo delle dipendenze

| Dipendenza | Direzione | Natura |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | Consuma l'output della build | `shutil.copy2` di `bootloader_4MB.bin`, `partitions_4mb.bin`, `factory_4MB.bin` da `Factory/installer/ESP3D-FACTORY_4MB/` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | Compilato nel firmware | componente cmake ESP-IDF — nessuna dipendenza Python diretta |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | Chiamata a un subprocess | Genera `ui_resources_*.bin` e `esp3d_ui_offsets.h` per la partizione del display |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | Chiamata a un subprocess (non fatale) | Assembla il kit di personalizzazione utente autonomo |
| `tools/flash_scripts/flash_mgr.py` | Chiamata a un subprocess | Genera il JSON della mappa di flash per variante consumato dal web installer |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | Pari strutturale | Stesso schema a tre file; riferimento utile per il confronto su una scheda diversa |
