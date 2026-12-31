---
title: "Script di build ESP32S3_8048S043C"
---

# Script di build ESP32S3_8048S043C

Il modulo `esp32s3_8048s043c_build_scripts` è il livello di automazione della build specifico della scheda per il target hardware **ESP32S3-8048S043C**, una scheda ESP32-S3 con display parallelo RGB 800×480 e 16 MB di flash. I suoi tre script Python incapsulano `idf.py` di ESP-IDF per produrre pacchetti di installazione del firmware completamente coerenti tra loro: la partizione delle risorse dell'interfaccia, il binario del firmware, il bootloader di fabbrica e la tabella delle partizioni, il JSON della mappa di flash e un kit autonomo per la personalizzazione da parte dell'utente, il tutto in un'unica pipeline riproducibile.

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Architettura](#2-architettura)
3. [Struttura dei file](#3-struttura-dei-file)
4. [Concetti chiave](#4-concetti-chiave)
5. [Riferimento dei componenti](#5-riferimento-dei-componenti)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [Catalogo delle varianti](#6-catalogo-delle-varianti)
7. [Flusso del processo di build](#7-flusso-del-processo-di-build)
8. [Flusso dei dati: assemblaggio degli artefatti](#8-flusso-dei-dati-assemblaggio-degli-artefatti)
9. [Dipendenze tra moduli](#9-dipendenze-tra-moduli)
10. [Utilizzo](#10-utilizzo)
11. [Costanti della scheda e ambiente](#11-costanti-della-scheda-e-ambiente)

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Posizione** | `boards/esp32s3_8048s043c/build_scripts/` |
| **Linguaggio** | Python 3 |
| **Versione ESP-IDF** | 5.4.3 |
| **Target IDF** | `esp32s3` |
| **Risoluzione della scheda** | 800 × 480 (`res_800_480`) |
| **Dimensioni di flash supportate** | solo 16 MB |
| **Moduli associati** | Vedi [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md), [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

Questo modulo segue lo stesso schema a tre file usato da tutte le altre schede in `boards/`:

| File | Ruolo |
|---|---|
| `variants.py` | Dichiara ogni variante compilabile come un semplice dict Python |
| `build_one.py` | Punto di ingresso CLI — indica una variante e inoltra l'elaborazione a `common.py` |
| `common.py` | Motore di build — orchestra ESP-IDF, la generazione delle risorse e la creazione dei pacchetti di artefatti |

Per gli strumenti di build condivisi e indipendenti dalla scheda (generatore di risorse, pacchettizzatore di kit, reporter delle dimensioni, gestore di build) vedi [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

## 2. Architettura

### 2.1 Relazioni ad alto livello tra i componenti

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n(punto di ingresso CLI)"]
        CM["common.py\n(motore di build)"]
        VA["variants.py\n(registro delle varianti)"]
    end

    subgraph "Shared tools (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph "Moduli di schede correlate"
        FAC["esp32s3_8048s043c_factory\n(build della variante di fabbrica)"]
    end

    subgraph "Output (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|"ricerca del dizionario delle varianti"| VA
    BO -->|"build_variant / check_variant"| CM
    CM -->|"idf.py build / reconfigure"| IDF
    CM -->|"generate_resources.py --variant"| GR
    CM -->|"package_user_resources_kit.py"| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|"build automatico se mancano gli artefatti"| FAC
    IDF -->|"binario del firmware"| INS
    GR -->|"ui_resources_*.bin"| INS
    FAC -->|"bootloader + tabella delle partizioni"| INS
    FM -->|"mappa del flash *.json"| INS
    PK -->|"ui_resources_kit/"| INS
```

### 2.2 Dipendenze a livello di script

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n(ricostruzione automatica del percorso di fabbrica)"| VA
```

---

## 3. Struttura dei file

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

Tutti i percorsi in `common.py` e `variants.py` sono ancorati a:

| Ancoraggio | Valore | Derivato da |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | radice del repository | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | installazione di ESP-IDF | variabile di ambiente `$IDF_PATH` (predefinito: `C:\Users\luc\esp\v5.4.3\esp-idf`) |

---

## 4. Concetti chiave

### 4.1 Dizionario delle varianti

Ogni configurazione compilabile è rappresentata come un semplice dict Python con quattro chiavi:

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

Esistono due registri:
- **`VARIANTS`** — varianti di firmware regolari; `cwd` è `REPO_ROOT`.
- **`FACTORY_VARIANTS`** — varianti dell'app di fabbrica; `cwd` è `boards/esp32s3_8048s043c/Factory/`.

`build_one.py` le unisce con `{**FACTORY_VARIANTS, **VARIANTS}` in modo che ogni nome sia raggiungibile da una singola chiamata CLI.

### 4.2 Valori predefiniti deterministici (baseline tutto OFF)

`variants.py` definisce `ROOT_CMAKE_OPTIONS`, un elenco esaustivo di tutte le opzioni CMake attivabili nel progetto (selezione della scheda, dimensione della memoria, PSRAM, destinazione del firmware, trasporti, funzionalità). `make_variant_args()` pre-genera `DEFAULT_OFF_CMAKE_ARGS` che imposta ogni opzione su `OFF`, quindi sovrascrive selettivamente solo i flag che appartengono alla variante richiesta:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

Ciò garantisce che i valori obsoleti della cache di CMake derivanti da una build precedente di una variante diversa non possano trapelare in quella corrente.

### 4.3 Protezione IDF_TARGET

`prepare_build_dir()` in `common.py` scrive un file marker `.idf_target` all'interno della directory di build. Prima di ogni build, `_ensure_clean_build_dir()` legge il marker e cancella l'intera directory di build se è stata prodotta per un chip target diverso. Questo impedisce una contaminazione silenziosa tra MCU quando la stessa macchina host ha recentemente eseguito una build per una variante ESP32 diversa.

### 4.4 Ricostruzione automatica degli artefatti Factory

Le varianti di firmware regolari dipendono dagli artefatti Factory (binario del bootloader personalizzato, tabella delle partizioni) prodotti dalla variante `factory_16mb`. `copy_factory_artifacts()` verifica se `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` contiene un file `bootloader_*.bin`. In caso contrario — oppure se la directory è vuota perché `cmake/targets.cmake` l'ha ricreata senza completare la build — esegue automaticamente `build_variant(factory_16mb_config)` prima di continuare con la build regolare.

### 4.5 Stringa della variante di risorse

`resource_variant_string(cmake_args)` decodifica i flag CMake nel formato di stringa utilizzato da `generate_resources.py` (ad es. `16mb_wifi_grblhal`). Restituisce `None` per la variante Factory (che non ha una partizione di risorse dell'interfaccia web), facendo sì che `generate_resources()` salti silenziosamente la generazione delle risorse per quella variante.

---

## 5. Riferimento dei componenti

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

Crea l'elenco completo di argomenti cmake per una variante.

| Aspetto | Dettaglio |
|---|---|
| **Input** | Una o più stringhe `"KEY=VALUE"` (i flag da attivare) |
| **Output** | `list[str]` piatto di coppie `-D KEY=VALUE`: prima tutte le opzioni OFF, poi le sovrascritture richieste aggiunte in coda |
| **Effetti collaterali** | Nessuno — puramente funzionale |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

Elenco principale di tutte le opzioni CMake dell'intero progetto. Raggruppate in categorie:

| Categoria | Opzioni |
|---|---|
| Selezione della scheda | `ESP32S3_8048S043C`, `ESP32S3_4827S043C`, `ESP32S3_8048S050C`, … (15 schede in totale) |
| Dimensione della memoria | `MEMORY_4_MB`, `MEMORY_8_MB`, `MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`, `PSRAM_2_MB`, `PSRAM_4_MB`, `PSRAM_8_MB` |
| Target del firmware | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL`, `TARGET_FW_MARLIN`, `TARGET_FW_SMOOTHIEWARE`, `TARGET_FW_REPETIER`, `TARGET_FW_NONE` |
| Trasporti | `SERIAL_SERVICE`, `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE`, `WIFI_SERVICE`, `BT_SERVICE`, `BT_SERIAL_SERVICE`, `BT_BLE_SERVICE` |
| Funzionalità | `TFT_UI_SERVICE`, `SD_CARD_SERVICE`, `BUZZER_SERVICE`, `LUA_INTERPRETER_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `WEBUI_SERVER`, `SOCKET_CLIENT_SERVICE`, `UPDATE_SERVICE`, … |

#### `VARIANTS` e `FACTORY_VARIANTS`

Vedi la [Sezione 6](#6-catalogo-delle-varianti) per la tabella completa.

---

### 5.2 `build_one.py`

#### `main()`

Punto di ingresso della CLI. Accetta un nome di variante posizionale più flag di modalità opzionali.

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| Flag | Comportamento |
|---|---|
| *(nessuno)* | Build completa della variante indicata tramite `build_variant()` |
| `--clean` | Pulisce le directory di build e dell'installer, poi esce |
| `--check` | Valida la configurazione cmake tramite `check_variant()` senza compilare |
| `--dev` | Soppime `PROD_BUILD=ON` (build di sviluppo) |
| `--jobs=N` | Imposta `CMAKE_BUILD_PARALLEL_LEVEL=N` per la compilazione ninja parallela |

**Gestione degli errori**:
- Nome variante assente → stampa l'uso e i nomi disponibili, esce con codice 1.
- Nome sconosciuto → stampa l'errore e l'elenco dei nomi validi, esce con codice 1.
- Errore di build/check → trasmette il codice di uscita non zero di `common.py`.

---

### 5.3 `common.py`

#### `build_variant(config) → int`

Orchestratore principale della build. Restituisce 0 in caso di successo, un valore non zero in caso di errore.

**Pipeline** (in ordine):

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

Se `cwd != REPO_ROOT` (cioè la variante factory stessa), i passaggi 6–10 vengono saltati perché la build factory produce in modo indipendente la propria directory di installazione.

---

#### `check_variant(config) → int`

Validazione in dry-run. Esegue `idf.py reconfigure` (solo la fase di configurazione di CMake) per individuare gli errori di cmake senza compilare nulla. Utile per i controlli preliminari della CI o per validare rapidamente nuove definizioni di variante.

---

#### `prepare_build_dir(build_dir)`

Assicura che `build_dir` esista e appartenga al target IDF atteso (`esp32s3`). Si affida a `_ensure_clean_build_dir()`, che legge `.idf_target` e cancella la directory se il target memorizzato non corrisponde a `EXPECTED_IDF_TARGET`. Deve essere chiamata **prima** che `generate_resources()` scriva i file in `build_dir`, così il file marker esiste quando cmake viene avviato.

---

#### `generate_resources(cmake_args, build_dir) → int`

Decodifica `cmake_args` in una stringa di variante di risorsa tramite `resource_variant_string()`, quindi invoca:

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

L'argomento `--board-resources` viene aggiunto solo se `boards/esp32s3_8048s043c/resources/` esiste, consentendo override facoltativi di icone/font/tema per singola scheda oltre ai valori predefiniti delle risorse condivise. Restituisce 0 (salta in silenzio) per le varianti senza una variante di risorse riconosciuta (ad es. Factory).

---

#### `copy_factory_artifacts(cmake_args) → int`

1. Verifica in `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` la presenza di un `bootloader_*.bin` (`_factory_artifacts_complete()`).
2. Se è assente o la directory è vuota: chiama `_build_missing_factory()` che cerca la configurazione factory corrispondente in `FACTORY_VARIANTS` ed esegue un `build_variant()` completo su di essa.
3. Copia tutti gli artefatti (escluso `size_report.txt`) in `installer/<config_name>/`.
4. Aggiunge una sezione di log `FACTORY` a `installer_history.log`.

---

#### `build_config_name(cmake_args) → str`

Ricava il nome della sottodirectory dell'installer dai flag cmake. Formato:
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

---

Esempi:
- `ESP32S3_8048S043C_16MB_wifi_fluidnc`
- `ESP32S3_8048S043C_16MB_serial_grbl`
- `ESP32S3_8048S043C_16MB_bt_serial_grblhal`

---

#### `resource_variant_string(cmake_args) → str | None`

Converte i flag cmake → stringa variante di `generate_resources.py`. Formato: `<mem>mb_<transport>_<firmware>`.

| Flag cmake impostati su ON | Stringa variante delle risorse |
|---|---|
| `MEMORY_16_MB`, `WIFI_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`, `TARGET_FW_GRBL` (nessuna radio esplicita) | `16mb_serial_grbl` |
| `MEMORY_16_MB`, `BT_SERIAL_SERVICE`, `TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`, `BT_BLE_SERVICE`, `TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| Variante di fabbrica (nessuna combinazione mem/fw riconosciuta) | `None` — generazione delle risorse saltata |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

Compone ed esegue:
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

Override dell'ambiente applicati al subprocess:
- `IDF_TARGET=esp32s3` — forza il target corretto indipendentemente da qualsiasi impostazione di VS Code / shell.
- `CMAKE_BUILD_PARALLEL_LEVEL=N` — impostato quando `--jobs=N` è presente in `sys.argv` (propagato da `build_mgr.py`).

`PROD_BUILD=ON` viene aggiunto a meno che `--dev` non sia presente in `sys.argv`.

---

#### `generate_flash_map(config)`

Richiama `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (con `--flash-params boards/esp32s3_8048s043c/flash_params.json` facoltativo). Produce la mappa flash JSON della variante, consumata dal web installer e da `flash_mgr`.

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

Individua il file `ui_resources_manifest_*.json` scritto da `generate_resources.py` e richiama:
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

Produce una directory autonoma (nessun clone del repository richiesto) che gli utenti finali possono usare per personalizzare icone, font e colori del tema tramite scheda SD. Vedi [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md).

---

#### Funzioni di supporto

| Funzione | Scopo |
|---|---|
| `ensure_idf_py()` | Verifica che `idf.py` esista in `IDF_PATH`; esce con un errore se manca |
| `clean_build_dir(build_dir)` | `shutil.rmtree` su `build_dir` |
| `parse_cmake_flags(cmake_args)` | Analizza un elenco piatto `-D KEY=VALUE` in un dizionario `{KEY: VALUE}` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | Esegue `idf.py reconfigure` per `check_variant()` |
| `_show_size_report(build_dir, cwd)` | Esegue `idf.py size` — solo informativo, non blocca la build |
| `installer_dir_for(config)` | Restituisce il percorso della directory di output dell'installer per un dizionario di config |
| `_factory_artifacts_complete(source_dir)` | Restituisce `True` solo se la directory esiste **e** contiene un `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | Individua e compila la variante factory la cui directory installer corrisponde a `source_dir` |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | Copia `ui_resources_*.bin` dalla directory di build alla directory installer |
| `_log_firmware_artifacts(...)` | Aggiunge una sezione `FIRMWARE` con timestamp a `installer_history.log` |
| `_get_jobs_env_value()` | Analizza `--jobs=N` da `sys.argv` per `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. Catalogo delle varianti

### Varianti di firmware regolari (`VARIANTS`)

| Nome | Memoria | Radio | Firmware CNC | Servizi extra | Directory di build |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | Seriale, mDNS, Socket Client, Lua, Aggiornamento | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | Seriale | FluidNC | Aggiornamento | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | Seriale | GRBL | Aggiornamento | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | Seriale, mDNS, Socket Client, Lua, Aggiornamento | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

Tutte le varianti regolari abilitano `TFT_UI_SERVICE=ON` e `TFT_TOUCH_SERVICE=ON`.

### Varianti factory (`FACTORY_VARIANTS`)

| Nome | Memoria | CWD | Directory di build |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

La variante factory produce gli artefatti del bootloader personalizzato e della tabella delle partizioni da cui dipendono tutte le varianti regolari. Viene eseguita dalla sottodirectory `Factory/` e produce il proprio output installer in `Factory/installer/ESP3D-FACTORY_16MB/`. Vedi [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) per i dettagli sull'applicazione factory.

---

## a14 Modifiche alla build

- Il nome della directory installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e, prima di qualsiasi configure, ripiega su `build_config_name()`; anche `copy_factory_artifacts(cmake_args, build_dir)` lo usa.
- `build_config_name()` (senza suffisso del log) viene passato a `generate_resources.py` come `--build-name`, così un binario delle risorse si adatta alla variante con o senza log (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)).
- Nuova variante `16mb_serial_marlin` (preparazione per Marlin, `TARGET_FW_MARLIN=ON`).
- `components/bsp/lv_conf.h` viene rigenerato per LVGL 9.6 (vedi [Board_Support_Packages.md](Board_Support_Packages.md)).

---

## 7. Flusso del processo di build

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["Look up variant dict\nfrom VARIANTS + FACTORY_VARIANTS"]
    LOOKUP --> MODE{Flag?}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py reconfigure\nvalidate cmake only"]
    CHECK --> CHKRES{risultato}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "diverso da 0" --> CHKFAIL(["FALLITO"])

    MODE -- "--clean" --> CLEAN["Clean build_dir\nClean installer_dir\nIf factory cwd: also clean parent build dir"]
    CLEAN --> CLEANOK(["Fatto - nessun artefatto generato"])

    MODE -- "build" --> PREP["prepare_build_dir()\nControllo IDF_TARGET\nCrea dir + scrive marcatore .idf_target"]
    PREP --> GENRES["generate_resources()\nDecodifica resource_variant_string()\nEsegue generate_resources.py\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0?}
    RESOK -- no --> FAILRES(["ERRORE\nGenerazione risorse UI"])
    RESOK -- sì --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\nenv: IDF_TARGET=esp32s3, PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0?}
    BUILDOK -- no --> FAILBUILD(["ERRORE\nbuild cmake/ninja"])
    BUILDOK -- sì --> SIZE["_show_size_report()\nidf.py size  (solo informativo)"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?}
    FACTCHECK -- "factory variant\ncwd = Factory/" --> DONE

    FACTCHECK -- "variante regolare" --> COPYFACT["copy_factory_artifacts()\nCheck Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\npresent?}
    FACTPRES -- no --> AUTOBUILD["_build_missing_factory()\nLookup factory config\nRun build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["Copy bootloader, partitions, ota_data\nto installer/config_name/ dir"]
    FACTPRES -- sì --> COPYFACT2
    COPYFACT2 --> VERIFYBL["Verify bootloader in installer/\nPrint file size to console"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\nCopy ui_resources_*.bin\nfrom build_dir to installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\nTrova ui_resources_manifest_*.json\nEsegue package_user_resources_kit.py\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\nAggiunge la sezione FIRMWARE\na installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\nProduce la mappa flash *.json"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. Flusso dei dati: assemblaggio degli artefatti

```mermaid
flowchart LR
    subgraph "origine del flag cmake"
        FLAGS["VARIANTS / FACTORY_VARIANTS\ndicts in variants.py"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph "idf.py build"
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Factory build (factory_16mb)"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\nflash address map"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\n*.json flash map\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"argomenti cmake"| RESGEN
    FLAGS -->|"argomenti cmake"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"manifest JSON"| KITBUILD
    INSTALLER -->|"percorso directory variante"| FLASHMAP
```

---

## 9. Dipendenze tra moduli

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts (questo modulo)"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "Schede simili"
        FAC["esp32s3_8048s043c_factory\nFactory app + custom bootloader"]
        BSP["esp32s3_8048s043c_bsp\nBoard Support Package"]
    end

    subgraph "Strumenti di build condivisi"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "Strumenti di runtime"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"Attivazione automatica se gli artefatti mancano"| FAC
    BLDMGR -->|"subprocess: python build_one.py"| BO
    FAC -->|"binari di bootloader + tabella delle partizioni"| CM
    BSP -->|"compilati nel firmware da idf.py"| ESPIDF
```

**Relazione con `build_mgr.py`**: lo script `build_mgr.py` di livello superiore [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) coordina le build batch multi-scheda e multi-variante chiamando il `build_one.py` di ogni scheda come processo secondario, passando `--jobs=N` per la compilazione parallela. Questo modulo è progettato per essere invocato direttamente da uno sviluppatore oppure come processo secondario di `build_mgr.py`.

---

## 10. Utilizzo

### Compilare una singola variante

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### Elencare tutte le varianti disponibili

```bash
python build_one.py
```

Uscita:
```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### Pulizia prima della ricompilazione

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### Validare la configurazione cmake senza compilare

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### Build per sviluppatori (salta `PROD_BUILD=ON`)

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### Compilazione parallela

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### Ambiente richiesto

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

Se `IDF_PATH` non è impostato, `common.py` usa come alternativa `C:\Users\luc\esp\v5.4.3\esp-idf` e termina con un errore chiaro se `idf.py` non viene trovato in quel percorso.

---

## 11. Costanti della scheda e ambiente

| Costante | Valore | Scopo |
|---|---|---|
| `RESOLUTION` | `res_800_480` | Passata a `generate_resources.py`: seleziona la scala di immagini/font per il pannello 800×480 |
| `EXPECTED_IDF_TARGET` | `esp32s3` | Scritta nel marcatore `.idf_target`; le discrepanze provocano una pulizia completa della directory di build |
| `_TARGET_MARKER` | `.idf_target` | Nome del file di protezione della destinazione IDF per ciascuna directory di build |
| `PROD_BUILD=ON` | Definizione CMake | Applicata a meno che non sia presente il flag `--dev`; abilita le ottimizzazioni di produzione in `cmake/` |
| Sottodirectory dell'installer di fabbrica | `ESP3D-FACTORY_16MB` | Nome fisso nel codice, corrispondente al percorso di output di `cmake/targets.cmake` per la build di fabbrica |

### Struttura della directory di build

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

## Vedi anche

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — Pacchetto di supporto alla scheda: driver del display RGB ST7262, touch GT911, inizializzazione LVGL, callback di flush basata su vsync, arbitraggio SD `bsp_accessFs`/`bsp_releaseFs`
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — Applicazione di fabbrica: interfaccia di calibrazione touch, flusso di aggiornamento da SD, gestione delle partizioni OTA, hook personalizzati del bootloader
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — Strumenti di build condivisi: `build_mgr.py` (build batch), `generate_resources.py` (partizione delle risorse dell'interfaccia web), `package_user_resources_kit.py`, script di report delle dimensioni
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — Script di build per schede sorelle (stesso schema a tre file, risoluzione del display e varianti diverse)
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — Scheda sorella 800×480 con lo stesso tipo di pannello RGB ma BSP diverso
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — Guida alla build a livello di progetto: configurazione IDF, flag delle funzionalità, strategia delle partizioni
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Formato della partizione delle risorse dell'interfaccia web, API di `generate_resources.py`, flusso di aggiornamento da scheda SD
