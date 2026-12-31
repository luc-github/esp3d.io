---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

Script del sistema di build per la scheda **PiBot CNC Pendant v1.0**. Questo modulo è l'unico punto autorevole per definire quali configurazioni di firmware esistono per questa scheda, come vengono compilate e come tutti gli artefatti in output vengono assemblati in una directory pronta per l'installer. Avvolge `idf.py` di ESP-IDF con una logica specifica della scheda: risoluzione dei flag di variante, generazione delle risorse dell'interfaccia, iniezione degli artefatti di fabbrica, pacchettizzazione del kit utente e generazione della flash-map.

---

## Indice

1. [Posizione del modulo e mappa dei file](#1-posizione-del-modulo-e-mappa-dei-file)
2. [Panoramica dell'architettura](#2-panoramica-dellarchitettura)
3. [Sistema delle varianti](#3-sistema-di-varianti)
4. [Pipeline di build](#4-pipeline-di-build)
5. [Gestione degli artefatti di fabbrica](#5-gestione-degli-artefatti-di-fabbrica)
6. [Struttura dell'output dell'installer](#6-struttura-delloutput-dellinstaller)
7. [Riferimento del layout delle partizioni](#7-riferimento-del-layout-delle-partizioni)
8. [Costanti di configurazione della scheda](#8-costanti-di-configurazione-della-scheda)
9. [Integrazione degli strumenti](#9-integrazione-con-gli-strumenti)
10. [Riferimento di utilizzo](#10-riferimento-sullutilizzo)
11. [Relazioni tra i componenti](#11-relazioni-tra-i-componenti)

---

## 1. Posizione del modulo e mappa dei file

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. Panoramica dell'architettura

Il modulo di build è un livello Python puro che si trova tra lo sviluppatore ed ESP-IDF. Non compila mai il codice direttamente: anzi, guida `idf.py` con i flag corretti, coordina le fasi pre- e post-build e assicura che tutto l'output finisca nella directory di installazione corretta.

```mermaid
graph TD
    Dev["Sviluppatore / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["modulo pibot_pendant_v1_0_build"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["Strumenti repo"]
        GR["generate_resources.py\npartizione risorse UI"]
        PKG["package_user_resources_kit.py\nkit autonomo"]
        FM["flash_mgr.py\nflash map JSON"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\nfirmware"]
        FACT["bootloader_*.bin\npartitions_*.bin\nartefatti factory"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\nflash map"]
        LOG["installer_history.log"]
    end

    Dev -->|"nome variante\n--clean / --check"| BO
    BO -->|"dizionario di configurazione"| COM
    VAR -->|"flag cmake + percorsi"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|"idf.py -B build_dir + flag di cmake"| IDF
    COM -->|"idf.py -B build_dir"| IDF_SIZE
    COM -->|"--variant --manifest"| PKG
    COM -->|"--variant-dir --generate"| FM
    IDF --> APP
    GR --> UIRES
    COM -->|"copia degli artefatti factory"| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. Sistema di varianti

### 3.1 Struttura delle varianti

Ogni variante è un dizionario Python con quattro chiavi:

| Chiave | Tipo | Descrizione |
|-----|------|-------------|
| `name` | `str` | Identificatore univoco della variante (anche l'argomento CLI) |
| `cmake` | `list[str]` | Elenco piatto di argomenti `-D flag=value` passati a `idf.py` |
| `cwd` | `str` | Directory di lavoro per `idf.py` (`REPO_ROOT` per quella normale, `FACTORY_DIR` per quella factory) |
| `build_dir` | `str` | Percorso assoluto della directory di build isolata |

### 3.2 Composizione dei flag — `make_variant_args()`

`variants.py` definisce `ROOT_CMAKE_OPTIONS`: un elenco principale di tutte le opzioni CMake riconosciute dal progetto. `DEFAULT_OFF_CMAKE_ARGS` viene generato da questo elenco con ogni flag impostato su `OFF`. `make_variant_args(*on_flags)` copia quella base e abilita solo i flag elencati:

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

Questo schema "deny-all, allow-selected" (nega tutto, consente i selezionati) impedisce che flag obsoleti di una build precedente trapelino nella configurazione di una variante diversa.

### 3.3 Matrice completa delle varianti

```mermaid
graph LR
    subgraph MEM4["4 MB di memoria flash"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\nSolo seriale"]
        F4BS["4mb_bt_serial_fluidnc\nBluetooth SPP"]
        F4BB["4mb_bt_ble_fluidnc\nBluetooth BLE"]
    end

    subgraph MEM8F["8 MB di memoria flash - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\nSolo seriale"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["8 MB di memoria flash - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["8 MB di memoria flash - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["Fabbrica"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### Flag delle funzionalità per categoria di variante

| Flag | 4MB WiFi | 4MB Serial | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB Serial | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ Le varianti WiFi usano `SOCKET_CLIENT_SERVICE` (CNC su TCP) + `MDNS_SERVICE`. Questo corrisponde al modello WiFi come trasporto CNC descritto in [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).  
> ² `BT_SERIAL_SERVICE` e `BT_BLE_SERVICE` sono mutuamente esclusivi: non possono essere entrambi `ON`.

### 3.4 Convenzione di denominazione delle varianti

Il nome della directory di output dell'installer è derivato da `build_config_name()`:

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| Componente | Valori |
|-----------|--------|
| `{MEMORY}` | `4MB`, `8MB` |
| `{radio}` | `_wifi`, `_serial`, `_bt_serial`, `_bt_ble`, `_bt` |
| `{firmware}` | `fluidnc`, `grblhal`, `grbl` |

Esempi:

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

La **stringa della variante di risorse** (usata da `generate_resources.py`) adopera una forma più breve:

```
{N}mb_{transport}_{firmware}          e.g.  8mb_wifi_fluidnc
```

Le varianti di fabbrica non producono una stringa della variante di risorse: non contengono alcuna partizione `ui_resources`.

---

## 4. Pipeline di build

### 4.1 Sequenza completa — `build_variant(config)`

```mermaid
flowchart TD
    START([build_variant chiamato]) --> CLEAN{Flag --clean?}
    CLEAN -->|Sì| WIPE["clean_build_dir\npulizia installer_dir\npulizia build genitore se factory"]
    WIPE --> EXIT0([restituisce 0])

    CLEAN -->|No| PREP["prepare_build_dir\n_ensure_clean_build_dir: pulisce se IDF_TARGET è cambiato\nos.makedirs\nscrive il marker .idf_target"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources se esistono override"]

    RESGEN -->|errore| FAIL1([restituisce un valore diverso da zero])
    RESGEN -->|ok| BUILD["run_cmake_build\nidf.py -B build_dir\n  flag cmake\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|errore| FAIL2([restituisce un valore diverso da zero])
    BUILD -->|ok| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT?\nVariante regolare?}

    FACTCHECK -->|No - variante factory| OK([restituisce 0])

    FACTCHECK -->|Sì| COPYF["copy_factory_artifacts\nLocalizza ESP3D-FACTORY_4MB o _8MB\nCompila automaticamente la variante factory se mancante\nCopia i file bin del bootloader e delle partizioni\nAggiunge le righe FACTORY a installer_history.log"]

    COPYF -->|errore| FAIL3([restituisce 1])

    COPYF -->|ok| VERIFY["Verificare la presenza di bootloader_mem.bin\nstamparne la dimensione"]

    VERIFY --> UIRES["_copy_ui_resources_bin\ncopiare ui_resources_*.bin\nda build_dir a installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\nnon fatale in caso di errore"]

    KIT --> LOGF["_log_firmware_artifacts\naggiungere la sezione FIRMWARE\na installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([restituisce 0])
```

### 4.2 Percorso di solo controllo — `check_variant(config)`

Usato da `build_one.py --check` e `build_mgr.py --check_*`. Esegue solo il passaggio di configurazione di CMake, senza compilazione: valida rapidamente la correttezza dei flag e le regole di `sanity_check.cmake`:

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 Protezione del target IDF — `prepare_build_dir()`

Ogni directory di build memorizza un file marker `.idf_target`. A ogni invocazione, `_ensure_clean_build_dir()` legge questo file e svuota la directory se il valore memorizzato differisce da `EXPECTED_IDF_TARGET` (`"esp32"`). Questo impedisce la contaminazione tra target diversi quando lo stesso repo compila sia le schede `esp32` sia quelle `esp32s3`.

### 4.4 Selezione di sdkconfig (lato CMake)

`board_config.cmake` seleziona il file di sdkconfig predefiniti corretto durante la fase di configurazione di CMake. La selezione si applica **solo una volta** quando `build/<variant>/sdkconfig` non esiste ancora, preservando le modifiche successive effettuate con `menuconfig`:

```mermaid
graph LR
    MEM{Memoria?} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{Radio?} -->|Solo BT_SERIAL| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|Solo BT_BLE| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|Entrambi i flag BT| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|Nessuno| SR["sdkconfig.Nmb.serial"]
```

### 4.5 Build parallele

La compilazione parallela è controllata tramite la variabile di ambiente `CMAKE_BUILD_PARALLEL_LEVEL` (`idf.py` non ha un'opzione CLI `-j`). Passa `--jobs=N` tramite `build_mgr.py`:

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` estrae `--jobs=N` da `sys.argv` e inietta il valore nell'ambiente del processo figlio.

---

## 5. Gestione degli artefatti di fabbrica

Le varianti normali del firmware dipendono dagli artefatti factory-app (binario del bootloader personalizzato, binari della tabella delle partizioni) prodotti dalla build di fabbrica. Questi sono gestiti da `copy_factory_artifacts()`.

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\nla directory esiste E bootloader_*.bin presente?
    alt Artefatti presenti
        CAF->>INST: copia bootloader_*.bin, partitions_*.bin, otadata_*.bin
        CAF->>INST: aggiunge le voci FACTORY a installer_history.log
    else Directory mancante o vuota
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: produce artefatti
        CAF->>INST: copia artefatti
    end
```

**Controllo di completezza**: `_factory_artifacts_complete()` verifica che sia presente almeno un `bootloader_*.bin` all'interno della directory. `file(MAKE_DIRECTORY)` di CMake può lasciare una directory vuota se la build factory fallisce: la sola esistenza della directory non è sufficiente.

Il `size_report.txt` dell'installer factory **non** viene copiato, per evitare di sovrascrivere il report delle dimensioni della variante regolare.

> Per i dettagli sull'app factory, vedi [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md).  
> Per gli hook del bootloader personalizzato, vedi [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 6. Struttura dell'output dell'installer

Dopo una build riuscita della variante regolare, la directory dell'installer è autonoma per il flash:

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` contrassegna ogni file come `FACTORY` o `FIRMWARE` a ogni esecuzione della build, creando una traccia di audit con timestamp utile a diagnosticare build parziali o non corrispondenti.

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\noutput di idf.py"]
    GR["generate_resources.py\nbinario ui_resources"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\nmappa flash JSON"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake postbuild"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. Riferimento del layout delle partizioni

Entrambi i layout usano un bootloader personalizzato che richiede `CONFIG_PARTITION_TABLE_OFFSET=0xC000` (bootloader da 44 KB, contro i 32 KB predefiniti di ESP-IDF). La partizione `ui_resources` (sottotipo personalizzato `0x42`) è l'archivio delle risorse dell'interfaccia — vedi [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

### Layout da 4 MB — singolo slot OTA

| Partizione | Tipo | Offset | Dimensione | Note |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Impostazioni basate su NVS (`ESP3DSettings`) |
| `otadata` | data/ota | `0x10000` | 8 KB | Selettore dello slot OTA |
| `app0` | app/ota_0 | `0x20000` | 2.560 KB | Singolo slot app — l'OTA sovrascrive in loco |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | Icone dell'interfaccia, font, colori dei temi, pacchetti di lingua, suoni |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | Archiviazione dei file dell'utente in LittleFS |
| *(factory)* | app/factory | `0x3A0000` | 384 KB | Commentata nel CSV; l'immagine factory viene flashata lì |

### Layout da 8 MB — doppio OTA (A/B)

| Partizione | Tipo | Offset | Dimensione | Note |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | Impostazioni basate su NVS |
| `otadata` | data/ota | `0x10000` | 8 KB | Selettore dello slot OTA |
| `app0` | app/ota_0 | `0x20000` | 3.072 KB | Slot OTA A |
| `app1` | app/ota_1 | `0x320000` | 3.072 KB | Slot OTA B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | Icone dell'interfaccia, font, colori dei temi, pacchetti di lingua, suoni |
| `flashfs` | data/spiffs | `0x660000` | 1.152 KB | Archiviazione dei file dell'utente in LittleFS |
| *(factory)* | app/factory | `0x780000` | 512 KB | Commentata nel CSV; l'immagine factory viene flashata lì |

> **4 MB vs 8 MB**: Il layout da 4 MB ha un singolo slot app — l'OTA lo sovrascrive in loco. Il layout da 8 MB aggiunge uno slot `app1` completo per un OTA A/B atomico reale. Entrambi usano 256 KB per `ui_resources` (layout ridisegnato il 2026-10-21; ci si aspetta una `ui_resources` completa, poiché gli slot dei font assorbono lo spazio libero). La riga della partizione factory è commentata in entrambi i CSV: l'app factory si trova alla fine della memoria flash, fuori dalla tabella.

## Modifiche della build a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e ricorre a `build_config_name()` prima di qualsiasi configure.
- `build_config_name()` (senza suffisso di log) viene passato a `generate_resources.py` come `--build-name` (trailer della build, vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)); `copy_factory_artifacts(cmake_args, build_dir)` usa il nome dell'installer di CMake.

---

## 8. Costanti di configurazione della scheda

Definite in `common.py` e `board_config.cmake`:

| Costante | Valore | Dove è impostata |
|----------|-------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` predefinito | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py` (override tramite la variabile di ambiente `IDF_PATH`) |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1` (resta in WiFi STA in caso di errore) | `board_config.cmake` |
| Chip di flash | `esp32`, `dio`, `80 MHz` | `flash_params.json` |

**Perché `FIXED_UI=ON`?**  
I pulsanti fisici, l'encoder, l'interruttore selettore e il potenziometro sono cablati in posizioni fisse sull'involucro del PCB. A differenza delle schede solo touch, in cui il layout dell'interfaccia può essere ruotato liberamente, i controlli virtuali a schermo devono rispecchiare la posizione dei controlli fisici, quindi il cambio di orientamento in fase di esecuzione è disabilitato.

**Perché `SHOW_MENU_FACTORY=OFF`?**  
La modalità factory è accessibile tramite il comando `[ESP400]FACTORY` e la pressione prolungata del pulsante di boot fisico. La voce del menu delle impostazioni a schermo su cui si basano altre schede è ridondante in questo caso ed è nascosta.

**Perché `ESP3D_FALLBACK_MODE=1`?**  
Quando una connessione WiFi STA non riesce, la scheda resta in modalità `wifi_sta` invece di passare alla modalità AP. Questo consente all'utente di riconnettersi manualmente tramite la schermata di stato della connessione — adatto a una pulsantiera che si trova sempre entro la portata della rete della macchina stessa.

---

## 9. Integrazione con gli strumenti

### 9.1 `generate_resources.py`

Viene invocato **prima** di `idf.py build`, così il binario della partizione `ui_resources` e l'header `esp3d_ui_offsets.h` sono disponibili quando il firmware viene compilato. Questo garantisce che le costanti di offset del firmware compilato corrispondano sempre alla partizione che viene flashata.

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

Il flag `--board-resources` applica, sopra i valori predefiniti condivisi di `resources/`, le sostituzioni specifiche della scheda (logo di avvio con il marchio PiBot, uno per ogni destinazione del firmware). Vedi [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per il meccanismo di sostituzione.

### 9.2 `package_user_resources_kit.py`

Crea un kit autonomo che gli utenti finali possono eseguire senza clonare l'intero repository per personalizzare icone, font o colori del tema e ricreare la partizione `ui_resources` tramite scheda SD.

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

Il fallimento è **non fatale**: la build registra `WARN` e continua.

### 9.3 `flash_mgr.py`

Genera `<config_name>.json` che descrive la mappa completa del flash (indirizzi + percorsi dei file binari). Questo file viene utilizzato dall'installatore web e da `flash_mgr.py --flash`.

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

Il build manager a livello di repo (`tools/build_scripts/build_mgr.py`) individua automaticamente questo modulo scansionando `boards/*/build_scripts/variants.py` e delega le build a variante singola a `build_one.py`. Usa `build_mgr.py` per operazioni batch multi-variante o multi-scheda; usa `build_one.py` per il lavoro mirato su una singola variante.

---

## 10. Riferimento sull'utilizzo

### Compilazione di una singola variante

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### Compilazione tramite `build_mgr.py`

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### Flash del firmware

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### Build di sviluppo (log dettagliato)

Aggiungi `--dev` per omettere il flag cmake `PROD_BUILD=ON`, mantenendo attivo il log dettagliato nel firmware:

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### Sostituzione del percorso IDF

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. Relazioni tra i componenti

Questo modulo di build si trova all'intersezione di diversi moduli fratelli. Consuma gli artefatti dei sottomoduli factory e guida la compilazione del BSP e del firmware principale.

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build (questo modulo)"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["Supporto scheda"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\nencoder / pulsanti / touch / interruttori / potenziometro / inizializzazione LVGL"]
    end

    subgraph FACTORY["Sottomoduli Factory"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nili9341 · touch · pulsanti\nbuzzer · sdcard · gfx · encoder"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\nbackup OTA · toni del buzzer\nrilevamento del pulsante fisico"]
    end

    subgraph TOOLS["Strumenti a livello di repo"]
        BMGR["tools/build_scripts/build_mgr.py\norchestrazione multi-scheda"]
        GENR["tools/build_scripts/generate_resources.py\nbinario della partizione UI"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\nkit utente autonomo"]
        FMGR["tools/flash_scripts/flash_mgr.py\nmappa del flash + scrittura"]
    end

    subgraph MAIN["Firmware principale"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py compila"| BSP
    BS -->|"idf.py compila"| MAINF
    BS -->|"compila la variante factory_4/8mb"| FACT
    BS -->|"compila la variante factory_4/8mb"| BOOT
    BS -->|"invoca la pre-compilazione"| GENR
    BS -->|"invoca la post-compilazione"| PKGR
    BS -->|"invoca la post-compilazione"| FMGR
    BOOT -.->|"artefatto bootloader_*.bin"| BS
    FACT -.->|"artefatto dell'app factory"| BS
```

### Mappa dei riferimenti incrociati

| Modulo correlato | Documentazione | Relazione |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | Componente BSP (encoder, pulsanti, interruttore, potenziometro, init LVGL, touch) compilato nel firmware da questo modulo di build |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | App di test factory creata dalle varianti `factory_4mb`/`factory_8mb`; il suo artefatto del bootloader viene iniettato automaticamente nelle varianti normali |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook personalizzati del bootloader: `backup_and_erase_otadata`, toni di conferma del buzzer, rilevamento del pulsante fisico all'avvio |
| `build_system` | [build_system.md](tools_build_scripts.md) | Stesso schema a tre file (`build_one.py`, `common.py`, `variants.py`) condiviso da tutte le schede; pibot aggiunge passaggi unici (flag di input fisico, override delle risorse della scheda, protezione della ricompilazione automatica factory) |
| `factory_tools` | [factory_tools.md](factory_tools.md) | `flash_all.py` e `flash_factory.py` in `Factory/tools/`: script di flash di basso livello per la programmazione diretta del chip, bypassando `flash_mgr` |
| Risorse UI | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Partizione `ui_resources` generata prima della build; override specifici della scheda in `boards/pibot_pendant_v1_0/resources/` (logo di avvio PiBot per destinazione del firmware) |
| Matrice delle funzionalità | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Documenta WiFi come trasporto CNC vs WiFi come remoto; le varianti WiFi di pibot usano `SOCKET_CLIENT_SERVICE=ON` (CNC su TCP) |
| Vincoli di memoria | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 senza PSRAM; determina la restrizione a 4 MB solo FluidNC |
