---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

Script di automazione della build per la scheda **ESP32-S3 4827S043C**, un pannello LCD capacitivo touch da 480×272. Questo modulo gestisce l'intera pipeline di build del firmware: composizione dei flag CMake, invocazione di ESP-IDF, generazione delle risorse dell'interfaccia, preparazione degli artefatti di fabbrica e creazione dei pacchetti di installazione per ogni variante di firmware supportata.

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Struttura dei file](#2-struttura-dei-file)
3. [Diagramma dell'architettura](#3-diagramma-dellarchitettura)
4. [Riferimento dei componenti](#4-riferimento-dei-componenti)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [Catalogo delle varianti](#5-catalogo-delle-varianti)
6. [Pipeline di build](#6-pipeline-di-build)
7. [Sistema di flag CMake](#7-sistema-di-flag-cmake)
8. [Struttura dell'output dell'installer](#8-struttura-delloutput-dellinstaller)
9. [Mappa delle dipendenze](#9-mappa-delle-dipendenze)
10. [Utilizzo](#10-utilizzo)
11. [Moduli correlati](#11-moduli-correlati)

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Scheda** | ESP32-S3 4827S043C |
| **Display** | 480 × 272 px, RGB parallelo, touch capacitivo (GT911) |
| **Costante di risoluzione** | `res_480_272` |
| **Target IDF** | `esp32s3` |
| **Varianti di flash** | solo 16 MB |
| **Firmware CNC supportati** | FluidNC, grblHAL, GRBL |
| **Trasporti** | Seriale, WiFi (client socket) |
| **Applicazione di fabbrica** | `boards/esp32s3_4827s043c/Factory/` |

Gli script si trovano in `boards/esp32s3_4827s043c/build_scripts/` e seguono lo stesso schema a tre file usato per tutte le schede di questo repository. Rappresentano il punto di ingresso principale della build per gli sviluppatori che lavorano su questa scheda e vengono invocati anche programmaticamente dal gestore di build dell'intero repository (`tools/build_scripts/build_mgr.py`).

> **Vedi anche:** [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) per il Board Support Package (BSP) che questi script compilano e [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) per l'applicazione di fabbrica i cui artefatti vengono preparati qui.

---

## 2. Struttura dei file

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. Diagramma dell'architettura

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|importa| V
    B -->|importa| C
    C -->|legge gli argomenti cmake da| V

    C -->|"subprocess: idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"subprocess: generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"subprocess: package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"subprocess: flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|genera| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|genera| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|postbuild copia| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|preparati da build_variant| INST
    PK -->|genera| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|produce| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory (generata automaticamente se assente)"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|uniti in| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n(orchestratore multi-variante)"] -->|"python build_one.py name"| B
```

---

## 4. Riferimento dei componenti

### 4.1 `variants.py`

Definisce **cosa** compilare. Nessuna logica di build risiede qui: sono dati puri.

#### `ROOT_CMAKE_OPTIONS`

Un elenco principale di tutte le `OPTION()` di CMake esposte dal `CMakeLists.txt` principale, che copre:

| Categoria | Opzioni |
|---|---|
| Selezione della scheda | `ESP32S3_4827S043C`, `ESP32S3_8048S043C`, `ESP32_PIBOT_CNC_PENDANT_V1`, … (16 schede in totale) |
| Memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Firmware di destinazione | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, … |
| Trasporti | `SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE`, `SOCKET_CLIENT_SERVICE`, … |
| Funzionalità | `TFT_UI_SERVICE`, `MDNS_SERVICE`, `UPDATE_SERVICE`, `LUA_INTERPRETER_SERVICE`, `SD_CARD_SERVICE`, … |

#### `DEFAULT_OFF_CMAKE_ARGS`

Generato automaticamente da `ROOT_CMAKE_OPTIONS`: un elenco piatto di coppie `-D OPTION=OFF` che copre **ogni** opzione. In questo modo si garantisce che nessun valore obsoleto della cache di CMake derivante da una build precedente nella stessa directory possa attivare accidentalmente una funzionalità non prevista per la variante corrente.

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

Restituisce l'elenco completo `-D KEY=VALUE` per una variante. Ogni `on_flag` è una stringa come `"ESP32S3_4827S043C=ON"` che viene aggiunta dopo i valori predefiniti che disattivano tutto, sovrascrivendoli. CMake elabora i flag `-D` da sinistra a destra, quindi i valori successivi hanno la priorità.

#### Dizionario `VARIANTS`

| Chiave | Trasporto | Firmware CNC | Funzionalità extra della chiave |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + Seriale | FluidNC | MDNS, SOCKET_CLIENT, LUA |
| `16mb_serial_fluidnc` | Solo seriale | FluidNC | UPDATE |
| `16mb_serial_grbl` | Solo seriale | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + Seriale | grblHAL | MDNS, SOCKET_CLIENT, LUA |

Ogni voce è un dict con quattro chiavi:

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### Dizionario `FACTORY_VARIANTS`

| Chiave | Memoria | CWD | Scopo |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | Applicazione factory — fornisce il bootloader e la tabella delle partizioni per tutte le varianti regolari |

Le varianti factory usano un set minimo di flag CMake (solo memoria) perché l'app factory ha il proprio `CMakeLists.txt` e non condivide il sistema di flag di feature principale.

---

### 4.2 `common.py`

Implementa **come** compilare. Tutte le chiamate ai subprocess e la gestione dei file sono centralizzate qui.

#### Costanti di percorso

| Costante | Valore |
|---|---|
| `SCRIPT_DIR` | Percorso assoluto di `build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | Radice del repository |
| `IDF_PATH` | Dall'env `IDF_PATH`, predefinito su un percorso Windows locale |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` — deve corrispondere a `board_config.cmake` |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### Riepilogo delle funzioni

| Funzione | Scopo |
|---|---|
| `ensure_idf_py()` | Verifica che `idf.py` sia raggiungibile; esce con un messaggio informativo in caso contrario |
| `prepare_build_dir(build_dir)` | Crea la directory; scrive il marcatore `.idf_target`; elimina la directory se il marcatore non corrisponde a `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | `shutil.rmtree` di una directory di build o di installer |
| `parse_cmake_flags(cmake_args)` | Analizza un elenco `-D KEY=VALUE` in un `dict` |
| `build_config_name(cmake_args)` | Deriva il nome della sottodirectory dell'installer, ad es. `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | Deriva la stringa per `generate_resources.py --variant`, ad es. `16mb_wifi_fluidnc`; restituisce `None` per la factory |
| `generate_resources(cmake_args, build_dir)` | Esegue `generate_resources.py` per produrre `ui_resources_*.bin` + manifest |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | Esegue `run_cmake_check` e riporta l'esito positivo o negativo |
| `build_variant(config)` | Pipeline di build completa (vedi §6) |
| `copy_factory_artifacts(cmake_args)` | Unisce la directory dell'installer factory in quella dell'installer della variante; compila automaticamente la factory se assente |
| `installer_dir_for(config)` | Risolve il percorso di output dell'installer per una data configurazione di variante |
| `generate_flash_map(config)` | Esegue `flash_mgr.py --generate` per produrre `<config>.json` |
| `_get_jobs_env_value()` | Estrae `--jobs=N` da `sys.argv` per `CMAKE_BUILD_PARALLEL_LEVEL` |
| `_show_size_report(build_dir, cwd)` | `idf.py size` — stampato solo su stdout, non bloccante |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Prepara `ui_resources_*.bin` nella directory dell'installer |
| `_package_user_resources_kit(...)` | Esegue `package_user_resources_kit.py` per creare `ui_resources_kit/` |
| `_log_firmware_artifacts(...)` | Aggiunge la provenienza della build a `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | Verifica che `bootloader_*.bin` esista nella directory dell'installer factory |
| `_build_missing_factory(source_dir)` | Esegue in modo ricorsivo `build_variant` per la variante factory corrispondente |
| `_ensure_clean_build_dir(build_dir)` | Interna: elimina la directory di build in caso di IDF_TARGET non corrispondente |

#### Controllo di IDF_TARGET

`prepare_build_dir` scrive un file marcatore `.idf_target` in ogni directory di build, contenente la stringa `esp32s3`. Se il marcatore esiste ma contiene una stringa di target diversa (ad es. `esp32` residua di un'altra scheda), la directory viene eliminata automaticamente **prima** che venga scritto qualsiasi nuovo file. Questo evita una contaminazione silenziosa tra target diversi quando una directory di build viene riutilizzata su schede differenti.

#### Build di produzione vs di sviluppo

Se `--dev` non è presente in `sys.argv`, il flag `-D PROD_BUILD=ON` viene aggiunto automaticamente a ogni invocazione di CMake. In questo modo i simboli di debug/logging restano fuori dalle immagini di release senza costringere chi invoca il comando a ricordare il flag.

#### Supporto per la build parallela

`_get_jobs_env_value()` cerca `--jobs=N` in `sys.argv` (iniettato da `build_mgr.py`) e imposta `CMAKE_BUILD_PARALLEL_LEVEL` nell'ambiente del subprocess. La CLI di `idf.py` non accetta direttamente `-j`/`--jobs`, quindi la variabile di ambiente è il meccanismo corretto.

---

### 4.3 `build_one.py`

Wrapper CLI leggero attorno a `common.build_variant` e `common.check_variant`.

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

Flusso di controllo di `main()`:

```mermaid
flowchart TD
    A([inizio]) --> B{Argomenti posizionali presenti?}
    B -- No --> C["stampa l'utilizzo + i nomi delle varianti disponibili\nexit 1"]
    B -- Sì --> D["unisci FACTORY_VARIANTS + VARIANTS\nnel dizionario all_variants"]
    D --> E{nome presente in all_variants?}
    E -- No --> F["stampa l'errore + i nomi disponibili\nexit 1"]
    E -- Sì --> G{--check negli argomenti?}
    G -- Sì --> H["check_variant(all_variants[name])\nesci con il codice di ritorno"]
    G -- No --> I["build_variant(all_variants[name])\nesci con codice di ritorno"]
```

La ricerca unita (`{**FACTORY_VARIANTS, **VARIANTS}`) garantisce che le varianti factory e quelle regolari condividano lo stesso namespace CLI — `python build_one.py factory_16mb` funziona nello stesso modo di `python build_one.py 16mb_wifi_fluidnc`.

---

## 5. Catalogo delle varianti

### Varianti firmware regolari

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 MB Flash"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + Seriale\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · Seriale\nAggiornamento"]
        V3["16mb_serial_grbl\nGRBL · Seriale\nAggiornamento"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + Seriale\nMDNS · SocketClient · Lua"]
    end
```

| Chiave variante | Memoria | Trasporto | Target CNC | Funzionalità extra notevoli |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + seriale | FluidNC | MDNS, SocketClient, Lua |
| `16mb_serial_fluidnc` | 16 MB | Seriale | FluidNC | Aggiornamento |
| `16mb_serial_grbl` | 16 MB | Seriale | GRBL | Aggiornamento |
| `16mb_wifi_grblhal` | 16 MB | WiFi + seriale | grblHAL | MDNS, SocketClient, Lua |

Tutte e quattro le varianti condividono: `ESP32S3_4827S043C=ON`, `MEMORY_16_MB=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `SERIAL_SERVICE=ON`.

### Variante di fabbrica

| Chiave variante | Memoria | CWD | Artefatti prodotti |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`, `partitions_16MB.bin`, binario app di fabbrica |

Le build della variante regolare invocano automaticamente la build di fabbrica se i suoi artefatti sono assenti o incompleti (nessun `bootloader_*.bin`).

---

## 6. Pipeline di build

La sequenza completa eseguita da `build_variant(config)`:

```mermaid
flowchart TD
    Start([build_variant chiamato]) --> Clean{--clean flag?}

    Clean -- Sì --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\nse cwd factory: cancella anche la build dir padre"]
    WipeBuild --> Exit0([return 0])

    Clean -- No --> PrepDir["prepare_build_dir(build_dir)\n• controlla il marker .idf_target\n• cancella se IDF_TARGET non corrisponde\n• crea la dir\n• scrive il marker"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• risolve resource_variant_string()\n• esegue generate_resources.py\n  --variant --resolution --partition-csv --out\n  [--board-resources se boards/.../resources/ esiste]"]
    GenRes --> ResOK{returncode == 0?}
    ResOK -- No --> FailRes([FAILED: generazione di ui_resources\nreturn non-zero])
    ResOK -- Sì --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N (se --jobs=N)"]
    CMake --> CMakeOK{returncode == 0?}
    CMakeOK -- No --> FailCMake([FAILED: build del firmware\nreturn non-zero])
    CMakeOK -- Sì --> Size["_show_size_report()\nidf.py size  (solo informativo)"]

    Size --> IsRoot{cwd == REPO_ROOT?\ncioè non una factory variant}
    IsRoot -- No --> PrintOK_Factory([OK: factory variant completata\nreturn 0])

    IsRoot -- Sì --> CopyFactory["copy_factory_artifacts(cmake_args)\n• individua Factory/installer/ESP3D-FACTORY_16MB/\n• se mancante o incompleto: _build_missing_factory()\n• copia bootloader, partitions, factory bin\n  in installer/config_name/"]
    CopyFactory --> FactoryOK{returncode == 0?}
    FactoryOK -- No --> FailFactory([FAILED: artifact factory non disponibili\nreturn 1])
    FactoryOK -- Sì --> VerifyBL["verifica bootloader_16MB.bin nella dir installer\n(stampa la dimensione del file per conferma)"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\ncopia ui_resources_*.bin in installer/config_name/"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• cerca ui_resources_manifest_*.json in build_dir\n• esegue package_user_resources_kit.py\n  in installer/config_name/ui_resources_kit/\nnon fatale in caso di errore"]
    PkgKit --> Log["_log_firmware_artifacts()\naggiunge le voci FIRMWARE e FACTORY\na installer_history.log"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\nin installer/config_name/config_name.json"]
    FlashMap --> PrintOK([OK: return 0])
```

### Riepilogo dei passi

| Passo | Strumento invocato | Output principale |
|---|---|---|
| Generazione delle risorse UI | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`, `ui_resources_manifest_<variant>.json`, `esp3d_ui_offsets.h` |
| Compilatione del firmware | `idf.py build` | `<variant>.elf`, `<variant>.bin`, `bootloader.bin`, `partitions.bin` |
| Report delle dimensioni | `idf.py size` | Solo stdout |
| Predisposizione dei file factory | `shutil.copy2` interno | `bootloader_16MB.bin`, `partitions_16MB.bin`, bin factory → `installer/<config>/` |
| Predisposizione delle risorse UI | `shutil.copy2` interno | `ui_resources_<variant>.bin` → `installer/<config>/` |
| Creazione del pacchetto kit utente | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| Registrazione della provenienza | interno | `installer/<config>/installer_history.log` (aggiunta) |
| Generazione della mappa di flash | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 Modifiche alla build

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso di log) viene passato a `generate_resources.py` come `--build-name`, così un binario di risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `16mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Sistema di flag CMake

### Come vengono composti i flag

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ nomi di opzioni"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... tutte le opzioni OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["Elenco finale degli argomenti cmake passato a idf.py\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON (aggiunto da common.py)"]
```

La strategia "tutto disattivato, quindi abilita selettivamente" garantisce una configurazione riproducibile indipendentemente da ciò che è memorizzato nella cache nella directory di build.

### Derivazione del nome della configurazione

`build_config_name()` associa i flag CMake a un nome canonico di directory per l'installer:

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` associa gli stessi flag all'identificatore più breve della variante di risorse usato da `generate_resources.py`:

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

Restituisce `None` per le varianti di fabbrica — non hanno una partizione di risorse per l'UI.

### Categorie di flag ed esclusioni reciproche

| Categoria | Regola |
|---|---|
| Selezione della scheda | Esattamente un flag della scheda `=ON` |
| Memoria | Esattamente un flag di memoria `=ON` |
| Target del firmware | Esattamente un `TARGET_FW_*=ON` |
| WiFi vs Bluetooth | Esclusivi tra loro — nessuna PSRAM su questa scheda. `cmake/sanity_check.cmake` lo verifica in fase di configurazione. |
| `SOCKET_CLIENT_SERVICE` | Valido solo quando `WIFI_SERVICE=ON`. Se ON, `WEBUI_SERVER`, `SSDP_SERVICE` e `WS_SERVER_SERVICE` sono vietati. |

---

## 8. Struttura dell'output dell'installer

Dopo un `build_variant` riuscito per una variante regolare:

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

Output della variante factory:

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

Il file `installer_history.log` separa le voci per tipo, per tracciare quali file provengono dalla build factory e quali dal firmware:

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. Mappa delle dipendenze

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/ (script esterni)"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\nchiama build_one.py per ogni variante"]
    end

    subgraph firmware_src["Sorgente del firmware"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["Sorgente Factory"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt e main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|subprocess| GR
    CM -->|subprocess| PK
    CM -->|subprocess| FM
    CM -->|subprocess| IDF
    BM -->|subprocess| BO

    IDF -->|legge| RL
    IDF -->|legge| BSP
    IDF -->|legge| FA

    GR -->|legge la configurazione della scheda da| BSP
    GR -->|usa la costante RESOLUTION da| CM
```

---

## 10. Utilizzo

### Compila una singola variante

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### Compila tutte le varianti tramite build_mgr

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### Prerequisiti dell'ambiente

| Requisito | Note |
|---|---|
| Variabile di ambiente `IDF_PATH` | Deve puntare all'installazione di ESP-IDF 5.4.3 |
| Shell con ESP-IDF attivato | Esegui `. $IDF_PATH/export.sh` (Linux/Mac) o `export.bat` (Windows) prima della compilazione |
| Python 3.8+ | Usato tramite `sys.executable` per tutte le chiamate ai subprocess, per garantire la coerenza della versione |
| Flag `--dev` | Ometti `PROD_BUILD=ON` per mantenere nel firmware le macro di logging di debug/verbose |

### Aggiunta di una nuova variante

1. Apri `boards/esp32s3_4827s043c/build_scripts/variants.py`.
2. Aggiungi una voce a `VARIANTS` usando `make_variant_args()`:

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. Verifica la configurazione CMake: `python build_one.py 16mb_serial_grblhal --check`.
4. Esegui una build completa: `python build_one.py 16mb_serial_grblhal`.

> **Promemoria sui vincoli:** WiFi (`WIFI_SERVICE`) e Bluetooth (`BT_SERVICE`) sono mutualmente esclusivi su questa scheda (nessuna PSRAM). `cmake/sanity_check.cmake` lo verifica durante la fase di configurazione. Consulta [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) prima di aggiungere nuove combinazioni di servizi e [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per le implicazioni sul budget di RAM.

## 11. Moduli correlati

| Modulo | Relazione |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | BSP compilato da questi script — `board_init`, configurazione di LVGL, driver del display RGB, touch GT911 |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | Applicazione factory i cui artefatti dell'installer vengono preparati durante le build regolari della variante |
| [`tools_build_scripts.md`](tools_build_scripts.md) | Strumenti di build dell'intero repository: `build_mgr.py`, `generate_resources.py`, `package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | Script di build di una scheda sorella — stesso schema a tre file, display SPI |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | Script di build di una scheda sorella — display SPI, touch resistivo |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | Scheda sorella ESP32-S3 — display RGB 800×480, stesso schema di script di build |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | Scheda sorella ESP32-S3 — display da 7 pollici 800×480 |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenzioni e linee guida per la build delle schede |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Matrice di compatibilità delle funzionalità — da consultare prima di modificare i flag di trasporto o di servizio |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato della partizione delle risorse UI; spiega gli input e gli output di `generate_resources.py` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Vincoli dell'heap di ESP32-S3 rilevanti per la scelta della variante |
