---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

Script di automazione della compilazione per la scheda **ESP32-3248S035R** (ESP32, flash da 4 MB, display ST7796 SPI da 480 × 320 con **touch resistivo XPT2046**). Questi tre script Python definiscono ogni *variante* denominata del firmware per questa scheda e coordinano l'intera pipeline di compilazione: generazione delle risorse dell'interfaccia web, compilazione ESP-IDF, iniezione degli artefatti factory, assemblaggio dell'installer e generazione della flash-map.

La scheda `esp32_3248s035r` è la variante con touch resistivo della `esp32_3248s035c`. Entrambe le schede condividono lo stesso display ST7796 e l'identico schema di script di compilazione basato su tre file, ma differiscono per il sottosistema touch (XPT2046 resistivo rispetto al GT911 capacitivo) e per il passaggio `touch_calibrate()` che è esclusivo di questa variante.

---

## Indice

1. [Posizione del modulo](#1-posizione-del-modulo)
2. [Panoramica dei file](#2-panoramica-dei-file)
3. [Sistema di varianti](#3-sistema-di-varianti)
4. [Pipeline di compilazione](#4-pipeline-di-build)
5. [Convenzioni di directory e percorsi](#5-directory-e-convenzioni-dei-percorsi)
6. [Riferimento dei componenti](#6-riferimento-dei-componenti)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [Ambiente e prerequisiti](#7-ambiente-e-prerequisiti)
8. [Utilizzo](#8-utilizzo)
9. [Aggiungere una nuova variante](#9-aggiunta-di-una-nuova-variante)
10. [Dipendenze tra moduli](#10-dipendenze-tra-moduli)

---

## 1. Posizione del modulo

Questo modulo è uno dei tre sotto-moduli fratelli che insieme costituiscono il pacchetto completo della scheda `esp32_3248s035r`. Gli altri due fratelli sono documentati separatamente:

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** — le sorgenti dell'app Factory il cui output di compilazione (bootloader, tabella delle partizioni, binario factory) viene copiato da questo modulo nella directory dell'installer di ogni variante regolare.
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** — il Board Support Package (inizializzazione della scheda, cablaggio LVGL, calibrazione XPT2046, eventi di controllo) compilato in ogni variante di firmware.

Gli script di compilazione invocano anche le utilità di **[Strumenti di build, risorse e sviluppo](Build_and_Development_Tools.md)** per la generazione delle risorse dell'interfaccia web e per l'impacchettamento del kit di installazione.

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>(board_init, LVGL, calibrazione touch XPT2046)"]
    FACTORY["esp32_3248s035r_factory<br/>(app factory, bootloader)"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>(idf.py)"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"flag -D di cmake"| IDF
    BUILD -->|"chiamate"| TOOLS
    FACTORY -->|"bootloader + partizioni<br/>+ factory.bin"| INSTALLER
    BSP -->|"compilato nel firmware"| IDF
    IDF -->|"firmware.bin + dati OTA"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

La scheda sorella `esp32_3248s035c` usa una struttura identica a tre file; vedi **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)** per il confronto.

---

## 2. Panoramica dei file

| File | Ruolo |
|------|------|
| `variants.py` | Dichiara ogni variante di build con un nome come dict Python con i flag cmake, la directory di lavoro e la directory di build. Unica fonte di verità per *che cosa* si può compilare. |
| `common.py` | Implementa l'intera pipeline di compilazione — pulizia, invocazione di cmake, generazione delle risorse, iniezione degli artefatti di fabbrica, assemblaggio dell'installer e generazione della flash-map. |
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

## 3. Sistema di varianti

### 3.1 Principio di progettazione

Ogni variante è un semplice `dict` Python con quattro chiavi:

| Chiave | Tipo | Descrizione |
|-----|------|-------------|
| `name` | `str` | Identificatore leggibile dall'utente, usato anche come suffisso della directory di build |
| `cmake` | `list[str]` | Elenco ordinato di argomenti `-D KEY=VALUE` passati così come sono a `idf.py` |
| `cwd` | `str` | Directory di lavoro per `idf.py` (`REPO_ROOT` per le varianti normali, `FACTORY_DIR` per la variante factory) |
| `build_dir` | `str` | Percorso assoluto della directory degli artefatti di build |

### 3.2 Registro delle varianti (`VARIANTS` + `FACTORY_VARIANTS`)

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["VARIANTI (firmware standard)"]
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
| `4mb_wifi_fluidnc` | 4 MB | WiFi + seriale | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | Seriale | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | Seriale | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + seriale | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | Seriale | Marlin (lavori preparatori a14, SD + Factory) | — | — | — |
| `factory_4mb` *(speciale)* | 4 MB | — | Factory App | — | — | — |

> **Nota:** `SOCKET_CLIENT_SERVICE=ON` dedica il radio WiFi al collegamento TCP CNC. `WEBUI_SERVER` e `WS_SERVER_SERVICE` sono intenzionalmente OFF: `cmake/sanity_check.cmake` lo impone quando `SOCKET_CLIENT_SERVICE` è ON.

> **Nota sul Bluetooth:** attualmente non sono definite varianti BT per questa scheda. `ROOT_CMAKE_OPTIONS` include `BT_SERVICE`, `BT_SERIAL_SERVICE` e `BT_BLE_SERVICE` per la coerenza dei flag tra le schede, ma abilitare BT e WiFi contemporaneamente è vietato (nessuna PSRAM su questa scheda; `sanity_check.cmake` impone l'esclusione reciproca).

### 3.3 `make_variant_args()` — Generazione dei flag

`make_variant_args()` inizia impostando **ogni** opzione cmake nota a `OFF` (`DEFAULT_OFF_CMAKE_ARGS`), poi sovrascrive selettivamente specifici flag a `ON`. Questo evita che valori obsoleti della cache cmake di un profilo di build precedente trapelino in quello corrente.

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["Elenco ROOT_CMAKE_OPTIONS<br/>(tutti i flag di scheda / memoria / trasporto /<br/>firmware / funzionalità)"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["Elenco argomenti cmake<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

L'elenco finale viene aggiunto alla riga di comando di `idf.py`, così le voci `-D` successive prevalgono su quelle precedenti per i flag che vengono abilitati.

`ROOT_CMAKE_OPTIONS` copre sei categorie:

| Categoria | Esempi |
|----------|---------|
| Selezione della scheda | `ESP32_3248S035R`, `ESP32_3248S035C`, `ESP32S3_4827S043C`, … |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Target del firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, … |
| Trasporti | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, … |
| Funzionalità | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |

---

## 4. Pipeline di build

**Modifiche della build a14:**

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di ogni configure, ripiega su `build_config_name()`. Anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, così un binario delle risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `4mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).


### 4.1 `build_variant()` — Build completa

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"Flag --clean?"}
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
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• source: Factory/installer/ESP3D-FACTORY_4MB/\n• auto-build factory if artifacts missing\n• copy bootloader_4MB.bin, partitions_4mb.bin, factory_4MB.bin\n• log to installer_history.log"]
    FACTORY_FAIL{"rc != 0?"}
    FAIL_FACTORY(["FALLITO: artefatti factory"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• copy ui_resources_*.bin to installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• call package_user_resources_kit.py\n• output: installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• append FIRMWARE section to installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• call flash_mgr.py --variant-dir … --generate\n• output: installer/<config>/<config>.json"]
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

Un percorso leggero che esegue `idf.py reconfigure` (solo fase di configurazione cmake, nessuna compilazione) per convalidare i flag cmake senza produrre alcun binario. Utile per individuare rapidamente gli errori di configurazione prima di una build completa.

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir segnala la riconfigurazione"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED: stampa l'errore, restituisce rc"])
    OK(["OK: restituisce 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- sì --> FAIL_OUT
    FAIL -- no --> OK
```

### 4.3 Auto-bootstrap degli artefatti Factory

Le varianti normali dipendono dai binari del bootloader e della tabella delle partizioni compilati dalla variante factory. `copy_factory_artifacts()` implementa una dipendenza auto-riparante: se `Factory/installer/ESP3D-FACTORY_4MB/` è assente o incompleto (nessun `bootloader_*.bin` presente), avvia automaticamente `build_variant(factory_4mb)` prima di procedere.

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["ERRORE: impossibile generare gli artefatti factory"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["return 0"])

    CHECK --> PRESENT
    PRESENT -- sì --> COPY --> DONE
    PRESENT -- no --> BUILD_FACTORY --> VERIFY
    VERIFY -- sì --> COPY
    VERIFY -- no --> ERROR
```

> **Perché `size_report.txt` è escluso:** la build di fabbrica scrive il proprio `size_report.txt`. Copiarlo sovrascriverebbe il report delle dimensioni della variante regolare, che `build_mgr.py` scrive separatamente.

### 4.4 Protezione IDF\_TARGET

`prepare_build_dir()` scrive un file marker `.idf_target` e cancella la directory di build se il target memorizzato nella cache non corrisponde a `"esp32"`. Questo evita che una directory di build ESP32-S3 obsoleta provochi una compilazione errata silenziosa.

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir esiste?"}
    READ_MARKER["legge .idf_target"]
    MATCH{"cached == 'esp32'?"}
    WIPE["shutil.rmtree(build_dir)\n(differenza: cancellazione completa)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["scrive .idf_target = 'esp32'"]

    DIR_EXISTS -- sì --> READ_MARKER --> MATCH
    MATCH -- no --> WIPE --> MKDIR --> WRITE
    MATCH -- sì --> WRITE
    DIR_EXISTS -- no --> MKDIR --> WRITE
```

---

## 5. Directory e convenzioni dei percorsi

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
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

`build_config_name()` ricava il nome della sottodirectory dell'installer dai flag cmake:

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Token radio: `wifi`, `serial`, `bt`, `bt_serial`, `bt_ble`.

Per la variante di fabbrica (`cwd == FACTORY_DIR`), al suo posto viene usato il nome fisso `ESP3D-FACTORY_4MB`.

### Stringa della variante delle risorse

`resource_variant_string()` ricava l'argomento `--variant` per `generate_resources.py`:

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

Restituisce `None` per la variante factory (per essa non viene generata alcuna partizione di risorse UI).

---

## 6. Riferimento dei componenti

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Genera l'elenco di argomenti cmake per una variante. Parte da `DEFAULT_OFF_CMAKE_ARGS` (tutte le flag in `ROOT_CMAKE_OPTIONS` impostate su `OFF`) e aggiunge ogni elemento di `on_flags` come `-D <flag>` per sovrascriverlo su `ON`.

#### `VARIANTS`

| Chiave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

Tutte le varianti regolari condividono: `ESP32_3248S035R=ON`, `MEMORY_4_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SD_CARD_SERVICE=ON`, `UPDATE_SERVICE=ON`, `FACTORY_SERVICE=ON`.

#### `FACTORY_VARIANTS`

| Chiave | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

La variante factory imposta solo `MEMORY_4_MB=ON` e `MEMORY_8_MB=OFF`; tutte le flag delle funzionalità sono controllate dal CMakeLists di Factory.

#### Costanti di percorso

| Costante | Valore |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Radice del repository (due livelli sopra `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### Costanti

| Nome | Valore / Origine |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | Due livelli sopra `build_scripts/` |
| `IDF_PATH` | Variabile di ambiente `$IDF_PATH`; predefinito `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"` (codificata direttamente per il pannello 480 × 320 di questa scheda) |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### Funzioni pubbliche

| Funzione | Firma | Scopo |
|----------|-----------|---------| 
| `build_variant` | `(config: dict) → int` | Esegue l'intera pipeline di build per una variante |
| `check_variant` | `(config: dict) → int` | Esegue solo la riconfigurazione cmake (senza compilazione) |
| `installer_dir_for` | `(config: dict) → str \| None` | Calcola il percorso della directory di output dell'installer |
| `generate_flash_map` | `(config: dict)` | Invoca `flash_mgr.py --generate` dopo una build riuscita |

#### Funzioni interne

| Funzione | Scopo |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | Analizza le coppie `-D KEY=VALUE` dall'elenco di argomenti cmake e le converte in un `dict` |
| `build_config_name(cmake_args)` | Deriva il nome della sottodirectory dell'installer dalle flag cmake |
| `resource_variant_string(cmake_args)` | Deriva la stringa per `generate_resources.py --variant`; `None` per factory |
| `generate_resources(cmake_args, build_dir)` | Chiama `generate_resources.py` per produrre il binario della partizione di risorse UI |
| `copy_factory_artifacts(cmake_args)` | Copia i binari di bootloader/partizione dall'installer factory; avvia automaticamente la build factory se sono assenti |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo se `source_dir` contiene un file `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Individua e compila la variante factory il cui output è `source_dir` |
| `prepare_build_dir(build_dir)` | Verifica che la directory di build esista; scrive il marcatore `.idf_target`; la elimina se il target non corrisponde |
| `_ensure_clean_build_dir(build_dir)` | Legge il marcatore `.idf_target`; chiama `shutil.rmtree` se non corrisponde a `"esp32"` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | Invoca `idf.py … build` con `IDF_TARGET=esp32` forzato nell'ambiente |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Invoca `idf.py … reconfigure` con `IDF_TARGET=esp32` forzato nell'ambiente |
| `_show_size_report(build_dir, cwd)` | Stampa l'output di `idf.py size` dopo una build riuscita |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` dalla directory di build alla directory dell'installer |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | Chiama `package_user_resources_kit.py` per assemblare il kit autonomo per l'utente finale |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | Aggiunge a `installer_history.log` voci `FACTORY`/`FIRMWARE` con timestamp |
| `clean_build_dir(build_dir)` | Rimuove la directory di build tramite `shutil.rmtree` |
| `ensure_idf_py()` | Verifica che `IDF_PY` esista; interrompe con un messaggio chiaro in caso contrario |
| `_get_jobs_env_value()` | Analizza `--jobs=N` da `sys.argv`; propagato tramite `CMAKE_BUILD_PARALLEL_LEVEL` |

#### Nota sulla parallelizzazione — `_get_jobs_env_value()`

`idf.py` non dispone dell'opzione CLI `-j` / `--jobs`. Il numero di job viene impostato invece tramite la variabile di ambiente `CMAKE_BUILD_PARALLEL_LEVEL`, che il passo `cmake --build` sottostante rispetta indipendentemente dal generatore di build (Ninja o Make).

---

### 6.3 `build_one.py`

#### `main()`

L'unica funzione in `build_one.py`. Unisce `FACTORY_VARIANTS` e `VARIANTS`, cerca il nome della variante richiesta e invia l'esecuzione a `check_variant()` o `build_variant()`.

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["filtra gli argomenti non-flag → nomi"]
    EMPTY{"nomi vuoti?"}
    LISTALL["print usage + all variant names\nsys.exit(1)"]
    LOOKUP{"name in\nall_variants?"}
    ERROR["print error + available names\nsys.exit(1)"]
    CHECKFLAG{"--check\nin args?"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- sì --> LISTALL
    EMPTY -- no --> LOOKUP
    LOOKUP -- no --> ERROR
    LOOKUP -- sì --> CHECKFLAG
    CHECKFLAG -- sì --> CV
    CHECKFLAG -- no --> BV
```

`--clean` non viene analizzato in `build_one.py` — viene letto direttamente da `sys.argv` dentro `build_variant()` in `common.py`.

---

## 7. Ambiente e prerequisiti

| Requisito | Dettagli |
|-------------|---------|
| Python | 3.x (invocato come `sys.executable`) |
| ESP-IDF | v5.4.3, attivato nella shell (`IDF_PATH` deve essere impostato, oppure deve esistere il percorso predefinito di Windows) |
| CMake | Incluso in ESP-IDF |
| Ninja / Make | Incluso in ESP-IDF |
| `--jobs=N` | Facoltativo; inoltrato tramite `CMAKE_BUILD_PARALLEL_LEVEL` alla build cmake sottostante |

Imposta `IDF_PATH` per sovrascrivere il percorso di installazione predefinito:

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. Utilizzo

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

Codici di uscita: `0` = successo, valore diverso da zero = errore (propagati direttamente da `build_variant` / `check_variant`).

---

## 9. Aggiunta di una nuova variante

1. Apri `boards/esp32_3248s035r/build_scripts/variants.py`.
2. Chiama `make_variant_args()` con i flag desiderati e aggiungi la voce a `VARIANTS`:

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. Valida la configurazione cmake: `python build_one.py 4mb_bt_ble_grblhal --check`
4. Compilazione: `python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **Mutua esclusione Bluetooth + WiFi:** questa scheda non ha PSRAM. `cmake/sanity_check.cmake` rifiuta le combinazioni di `BT_SERVICE` e `WIFI_SERVICE`.

---

## 10. Dipendenze tra moduli

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>App factory - bootloader_4MB.bin,<br/>partitions_4mb.bin, factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init, LVGL, calibrazione XPT2046,<br/>control_events - compilato nel firmware"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py (chiama build_one.py)"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>generazione della flash map"]

    SANITY["cmake/sanity_check.cmake<br/>impongo l'esclusione di BT/WiFi,<br/>SOCKET_CLIENT vs WebUI"]

    THIS -->|"copy_factory_artifacts()\nauto-attivato se gli artefatti mancano"| FACTORY
    THIS -->|"idf.py compila il BSP come componente"| BSP
    THIS -->|"subprocess: generate_resources.py\nsubprocess: package_user_resources_kit.py"| TOOLS
    THIS -->|"subprocess: idf.py build / reconfigure"| IDF
    THIS -->|"subprocess: flash_mgr.py --generate"| FLASH
    IDF -->|"valuta in fase di configurazione"| SANITY
```

| Dipendenza | Direzione | Natura |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | Tempo di compilazione | `copy_factory_artifacts()` ne copia l'output; la compila automaticamente se assente |
| `esp32_3248s035r_bsp` | Tempo di compilazione | Compilato da `idf.py` come componente ESP-IDF del firmware principale |
| `tools_build_scripts` (generate_resources) | Sottoprocesso a runtime | Genera `ui_resources_*.bin` ed `esp3d_ui_offsets.h` prima dell'esecuzione di `idf.py` |
| `tools_build_scripts` (package_user_resources_kit) | Sottoprocesso a runtime | Assembla il kit autonomo di personalizzazione dell'interfaccia per l'utente finale |
| `tools_build_scripts` (build_mgr) | Chiamante | Invoca `build_one.py` come sottoprocesso per compilazioni batch multi-scheda |
| `tools/flash_scripts/flash_mgr.py` | Sottoprocesso a runtime | Genera il JSON della mappa di flash della variante per l'installatore web |
| `cmake/sanity_check.cmake` | Tempo di compilazione | Impone l'esclusività del trasporto (BT vs WiFi, SOCKET_CLIENT vs WebUI/WS) |
