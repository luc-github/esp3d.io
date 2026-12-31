---
title: "Script di build ESP32-S3 HMI43V3"
---

# Script di build ESP32-S3 HMI43V3

Il modulo `esp32s3_hmi43v3_build_scripts` fornisce l'orchestrazione della build in Python specifica della scheda per il pannello **ESP32-S3 HMI43V3**, una scheda display da 4,3 pollici e 800×480 che utilizza il controller RM68120 su un'interfaccia parallela Intel 8080 (i80). Questi script definiscono ogni variante di firmware supportata, gestiscono la toolchain ESP-IDF, rigenerano la partizione delle risorse dell'interfaccia utente, assemblano gli artefatti di fabbrica e producono una directory di installazione pronta da flashare — il tutto con un solo comando.

---

## Panoramica del modulo

Il modulo si trova in `boards/esp32s3_hmi43v3/build_scripts/` ed è composto esattamente da tre file. Questa struttura è lo **stesso schema** utilizzato da tutte le schede del progetto (vedi [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md), [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md), ecc.).

| File | Ruolo |
|---|---|
| `build_one.py` | Punto di ingresso CLI — analizza gli argomenti, risolve la variante, delega a `common.py` |
| `common.py` | Motore di orchestrazione della build — tutta la logica della pipeline, helper per i percorsi, invocazione di IDF |
| `variants.py` | Registro delle varianti — matrici di flag CMake per ogni configurazione di firmware supportata |

### Identità della scheda

| Proprietà | Valore |
|---|---|
| MCU | ESP32-S3 |
| Flash | 8 MB |
| Display | 4.3″ 800×480 RM68120 tramite Intel 8080 (i80) |
| Touch | Capacitivo (I²C) |
| `IDF_TARGET` | `esp32s3` |
| Token di risoluzione | `res_800_480` |
| CSV partizioni | `partitions_8mb.csv` |

Il layer BSP che inizializza questo hardware a runtime è documentato in [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md). L'applicazione di recupero di fabbrica è documentata in [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md).

---

## Architettura

```mermaid
graph TD
    subgraph Developer["Sviluppatore / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n(punto di ingresso CLI)"]
        D["common.py\n(motore della pipeline)"]
        E["variants.py\n(registro delle varianti)"]
    end

    subgraph ExternalTools["Strumenti esterni"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["Output della build"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n(CMake / ELF / .bin)"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n(artefatti da flashare)"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n(bootloader + partizioni)"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## Descrizione dei file

### `build_one.py` — Punto di ingresso CLI

Fornisce un comando di build diretto per una singola variante. È l'interfaccia destinata all'utente; le build automatizzate multi-variante usano `build_mgr.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)).

**Funzione: `main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Effetto |
|---|---|
| _(nessuno)_ | Build completa: risorse + firmware + passaggi post-build |
| `--clean` | Elimina le directory di build e dell'installer, poi esce |
| `--check` | Solo configurazione CMake (`idf.py reconfigure`) — nessuna compilazione |

**Logica di risoluzione:**

```mermaid
flowchart TD
    Start([build_one.py invocato]) --> ParseArgs[Analizza sys.argv]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{Argomento nome\nfornito?}
    HasName -- No --> PrintUsage[Stampa uso + elenco varianti\nexit 1]
    HasName -- Sì --> KnownVariant{Name in\nall_variants?}
    KnownVariant -- No --> PrintError[Stampa errore\nexit 1]
    KnownVariant -- Sì --> CheckFlag{--check\nnegli argomenti?}
    CheckFlag -- Sì --> CheckVariant["check_variant(config)"]
    CheckFlag -- No --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([esci con codice di ritorno])
    BuildVariant --> Exit
```

---

### `variants.py` — Registro delle varianti

Definisce tutte le configurazioni di firmware supportate come dizionari Python. Ogni voce è una **configurazione di variante** consumata da `build_variant()`.

#### `make_variant_args(*on_flags)`

L'helper centrale per costruire liste di argomenti CMake pulite e riproducibili. Funziona secondo il principio **tutto OFF e poi ON**:

1. `ROOT_CMAKE_OPTIONS` elenca ogni opzione CMake nota per l'intero progetto (schede, dimensioni della memoria, trasporti, destinazioni del firmware, servizi).
2. `DEFAULT_OFF_CMAKE_ARGS` espande ciascuna in `-D <OPTION>=OFF`, ripristinando tutte le opzioni a un baseline noto.
3. `make_variant_args(*on_flags)` copia `DEFAULT_OFF_CMAKE_ARGS` e aggiunge ogni flag richiesto come `-D <FLAG>` (che deve portare il proprio suffisso `=ON`).

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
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
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

Questo garantisce che nessun valore obsoleto di CMakeCache derivante da una build precedente possa contaminare una nuova configurazione.

#### Schema di configurazione delle varianti

Ogni voce in `VARIANTS` e `FACTORY_VARIANTS` è un dict con quattro chiavi:

| Chiave | Tipo | Descrizione |
|---|---|---|
| `name` | `str` | Identificatore leggibile dall'utente, usato anche come suffisso della directory di build |
| `cmake` | `list[str]` | Elenco completo degli argomenti cmake prodotto da `make_variant_args()` |
| `cwd` | `str` | Directory di lavoro per `idf.py` — `REPO_ROOT` per le varianti normali, `FACTORY_DIR` per la factory |
| `build_dir` | `str` | Percorso assoluto della directory di build CMake dedicata |

#### Varianti definite

##### Varianti firmware (`VARIANTS`)

| Nome variante | Memoria | Trasporto | Firmware CNC | Servizi extra |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Seriale + WiFi | FluidNC | mDNS, Socket Client, Lua |
| `8mb_serial_fluidnc` | 8 MB | Seriale | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | Seriale | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | Seriale + WiFi | grblHAL | mDNS, Socket Client |

Tutte le varianti firmware condividono: `ESP32S3_HMI43V3=ON`, `TFT_UI_SERVICE=ON`, `TFT_TOUCH_SERVICE=ON`, `UPDATE_SERVICE=ON`.

##### Variante factory (`FACTORY_VARIANTS`)

| Nome variante | Scopo | `cwd` |
|---|---|---|
| `factory_8mb` | App di recovery/test flashata nella partizione factory | `boards/esp32s3_hmi43v3/Factory/` |

La build della factory produce `bootloader_8MB.bin` e i binari della tabella delle partizioni che sono **prerequisiti obbligatori** per tutte le varianti firmware normali (vedi [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)).

#### Convenzione di denominazione delle varianti

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

La stessa convenzione guida `build_config_name()` in `common.py` per derivare il nome della directory di output dell'installer (`ESP32S3_HMI43V3_8MB_wifi_fluidnc`, ecc.) e `resource_variant_string()` per selezionare la corretta configurazione della partizione UI.

---

### `common.py` — Motore di orchestrazione della build

Contiene tutta la logica della pipeline. È importato sia da `build_one.py` sia da `build_mgr.py`, a livello di progetto.

#### Costanti di percorso

| Costante | Valore | Scopo |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | Percorso di questi script |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | Radice dell'albero di questa scheda |
| `REPO_ROOT` | Radice del repository | `cwd` per le varianti di firmware normali |
| `IDF_PATH` | `$IDF_PATH` env o predefinito di Windows | Installazione di ESP-IDF |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | Punto di ingresso per la build di ESP-IDF |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | Generatore della partizione UI |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | Creazione del pacchetto del kit |
| `RESOLUTION` | `"res_800_480"` | Token della risoluzione del display della scheda |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | Target IDF imposto per questa scheda |

#### `build_variant(config)` — Pipeline di build completa

La funzione pubblica principale. Esegue la sequenza completa per produrre una directory di installer flashabile:

```mermaid
flowchart TD
    Start([build_variant chiamato]) --> CleanCheck{--clean\npresente in argv?}
    CleanCheck -- Sì --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{cwd !=\nREPO_ROOT?}
    CleanFactory -- Sì --> CleanParent[Pulisce anche la directory di build\nsuperiore se CMakeCache è presente]
    CleanFactory -- No --> CleanInstaller[pulizia di installer_dir]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- No --> PrepareDir["prepare_build_dir(build_dir)\n→ crea la directory + scrive il marcatore .idf_target"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0?}
    ResourceOK -- No --> FailResources([FAILED: risorse\nreturn rc])
    ResourceOK -- Sì --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0?}
    BuildOK -- No --> FailBuild([FAILED: cmake\nreturn rc])
    BuildOK -- Sì --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT?}
    IsRegular -- No --> SuccessFactory([OK: variante factory])
    IsRegular -- Sì --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ bootloader + partizioni"]
    CopyFactory --> FactoryOK{result == 0?}
    FactoryOK -- No --> FailFactory([FAILED: artefatti factory\nreturn 1])
    FactoryOK -- Sì --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK: variante regolare])
```

#### `check_variant(config)` — Convalida della configurazione

Esegue `idf.py reconfigure` (solo il passaggio di configurazione CMake, senza compilazione). Usato per una convalida rapida dei flag CMake senza una compilazione completa.

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: dizionario config
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: codice di uscita
    CV-->>CLI: codice di uscita (0 = OK)
```

#### Riferimento delle funzioni di supporto

| Funzione | Restituisce | Scopo |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | Estrae le coppie `-D KEY=VALUE` da una lista di argomenti cmake |
| `build_config_name(cmake_args)` | `str` | Deriva il nome della directory dell'installer in stile `ESP32S3_HMI43V3_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | `str or None` | Deriva una stringa in stile `8mb_wifi_fluidnc` per `generate_resources.py --variant` |
| `installer_dir_for(config)` | `str or None` | Restituisce la directory di output assoluta dell'installer per una configurazione |
| `prepare_build_dir(build_dir)` | — | Crea la directory di build e scrive `.idf_target`; la pulisce se il target è cambiato |
| `_ensure_clean_build_dir(build_dir)` | — | Pulisce build_dir se `.idf_target` non corrisponde a `EXPECTED_IDF_TARGET` |
| `clean_build_dir(build_dir)` | — | Wrapper di `shutil.rmtree` con logging |
| `ensure_idf_py()` | — | Verifica che `IDF_PY` esista; esce con codice 1 e istruzioni se non lo fa |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | Invoca `idf.py -B build_dir … build` con l'ambiente corretto |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | Invoca `idf.py -B build_dir … reconfigure` |
| `generate_resources(cmake_args, build_dir)` | `int` | Chiama `generate_resources.py` per produrre il binario della partizione UI |
| `copy_factory_artifacts(cmake_args)` | `int` | Copia i binari di bootloader/partizione dalla directory dell'installer factory; esegue automaticamente la build della factory se manca |
| `_factory_artifacts_complete(source_dir)` | `bool` | Restituisce True solo quando è presente un `bootloader_*.bin` nella directory dell'installer factory |
| `_build_missing_factory(source_dir)` | `int` | Trova e ricompila la variante factory corrispondente alla directory dell'installer indicata |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | Copia `ui_resources_*.bin` da build_dir a installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | Esegue `package_user_resources_kit.py` per assemblare il kit di personalizzazione autonomo |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | Aggiunge a `installer_history.log` una sezione FIRMWARE con timestamp |
| `_show_size_report(build_dir, cwd)` | — | Esegue `idf.py size` dopo una build riuscita |
| `generate_flash_map(config)` | — | Chiama `flash_mgr.py --generate` per produrre `flash_map.json` |
| `_get_jobs_env_value()` | `str or None` | Legge `--jobs=N` da argv per `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## Flusso dei dati

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n(flag cmake)"]
        ENV["Ambiente\nIDF_PATH, --jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/ (facoltativo)"]
    end

    subgraph Pipeline["pipeline di common.py"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n(CMake + ninja)"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## Modifiche della build a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, quindi un binario delle risorse è adatto alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `8mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## Interazione tra i componenti

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS dict"]
        FDICT["FACTORY_VARIANTS dict"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## Dipendenza dagli artefatti factory

Le varianti di firmware regolari richiedono i binari del bootloader e delle partizioni prodotti dalla variante factory. `common.py` applica questa dipendenza automaticamente:

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args (MEMORY_8_MB=ON)
    CFA->>FAC: controllare source_dir
    FAC-->>CFA: Falso (mancante o vuoto)
    CFA->>BMF: source_dir
    BMF->>BVF: compilare la variante factory
    BVF->>FS: scrivere bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0 (successo)
    CFA->>FAC: ricontrollare source_dir
    FAC-->>CFA: Vero
    CFA->>CFA: copiare i file in installer_dir
    CFA-->>BV: 0 (successo)
```

`_factory_artifacts_complete()` valida la presenza di un file `bootloader_*.bin` (non solo l'esistenza della directory) perché CMake crea la directory di destinazione durante la fase di configure ma la popola solo dopo una build factory riuscita.

---

## Controllo dell'IDF target

Per prevenire build corrotte durante il passaggio da un valore `IDF_TARGET` all'altro, `prepare_build_dir()` scrive un file marcatore `.idf_target` e lo valida a ogni invocazione:

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\nesiste?}
    B -- No --> Create[mkdir + scrive .idf_target = 'esp32s3']
    B -- Sì --> C{.idf_target\nfile presente?}
    C -- No --> D[cached = None]
    C -- Sì --> E[legge la stringa del target memorizzata]
    D --> F{cached ==\n'esp32s3'?}
    E --> F
    F -- No --> G["shutil.rmtree(build_dir)\npoi mkdir + scrive il marcatore"]
    F -- Sì --> H[build_dir OK così com'è]
```

---

## Layout degli output della build

Dopo una build completa di una variante regolare, viene prodotta la seguente struttura di directory:

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## Categorie di flag CMake

`ROOT_CMAKE_OPTIONS` in `variants.py` elenca ogni opzione a livello di progetto. Le categorie rilevanti per questa scheda sono:

| Categoria | Opzioni usate per questa scheda |
|---|---|
| **Selezione della scheda** | `ESP32S3_HMI43V3` |
| **Memoria flash** | `MEMORY_8_MB` |
| **PSRAM** | _(non usata nelle varianti attuali)_ |
| **Target firmware CNC** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL` |
| **Comunicazione** | `SERIAL_SERVICE`, `WIFI_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| **Display / Touch** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| **Discovery** | `MDNS_SERVICE` |
| **Scripting** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

Tutte le altre opzioni in `ROOT_CMAKE_OPTIONS` sono forzate a `OFF` da `make_variant_args()` per impedire che uno stato residuo della CMakeCache influisca sull'output.

Per l'elenco completo delle opzioni e delle loro interazioni (controlli di coerenza, esclusioni reciproche), consulta [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md).

---

## Supporto per build parallele

`idf.py` non ha un'opzione nativa `-j` / `--jobs`. Il parallelismo viene gestito tramite la variabile di ambiente `CMAKE_BUILD_PARALLEL_LEVEL`, che il passo `cmake --build` sottostante rispetta indipendentemente dal generatore (Ninja o Make):

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py` (vedi [tools_build_scripts.md](tools_build_scripts.md)) inietta `--jobs=N` quando invoca in parallelo gli script di build delle singole schede.

---

## Integrazione delle risorse dell'interfaccia utente

Prima di qualsiasi compilazione del firmware, `generate_resources()` chiama `generate_resources.py` con i flag esatti della variante, garantendo che:

1. Il binario della partizione `ui_resources` corrisponda al layout di flash definito da `partitions_8mb.csv`.
2. L'header `esp3d_ui_offsets.h` generato sia presente nella directory di build prima che il compilatore C++ lo legga.
3. Le sostituzioni specifiche della scheda per l'interfaccia utente (icone, font, colori del tema) in `boards/esp32s3_hmi43v3/resources/` vengano applicate quando la directory esiste.

La funzione `resource_variant_string()` fa da ponte tra il dominio dei flag di CMake e la convenzione di denominazione usata da `generate_resources.py`:

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

Per i dettagli completi sul sistema delle risorse dell'interfaccia utente, sul formato binario delle partizioni e su `ui_resources_kit/`, vedi [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Build completa della variante Regular: diagramma di sequenza

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FK as build factory (se necessario)
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: cerca la configurazione della variante
    VR-->>BO: dict di configurazione (argomenti cmake, build_dir, cwd=REPO_ROOT)
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + scrittura di .idf_target
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: firmware ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: Controlla Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt artefatti mancanti o incompleti
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: copia bootloader + partizioni → installer_dir

    CM->>CM: _copy_ui_resources_bin() - copia il .bin in installer_dir
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - aggiungi a installer_history.log
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: return 0
    BO-->>User: exit 0 (OK)
```

---

## Riferimento rapido d'uso

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP di runtime: `board_init()`, configurazione LVGL, callback di flush i80 — costruito dalle varianti di firmware definite qui |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | App di recupero di fabbrica costruita da `factory_8mb`; fornisce il bootloader e i binari delle partizioni richiesti da tutte le varianti regolari |
| [tools_build_scripts.md](tools_build_scripts.md) | Strumenti di build condivisi: `build_mgr.py` (orchestratore multi-scheda), `generate_resources.py` (generatore della partizione UI), `package_user_resources_kit.py` (assemblatore del kit), `flash_mgr.py` (generatore della mappa di flash) |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partizione delle risorse UI: formato binario, API `esp3d_ui_offsets.h`, denominazione delle varianti di risorse, override specifici per scheda |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenzioni di build a livello di scheda, interazioni tra le opzioni CMake e controlli di coerenza condivisi tra tutti i BSP |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | Script di build di una scheda sorella — stesso schema a tre file, display diverso (SPI ST7796 + touch GT911) |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | Script di build di una scheda sorella — stesso schema a tre file, hardware a pulsantiera con ILI9341 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | Script di build di una scheda sorella — pannello RGB (ST7262), display più grande da 7″ |
