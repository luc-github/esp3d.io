---
title: "FYSETC WiFi Pro — Script di build"
---

# FYSETC WiFi Pro — Script di build

## Introduzione

Il modulo `fysetc_wifi_pro_build_scripts` contiene l'automazione della build basata su Python per la scheda **FYSETC WiFi Pro**. Segue lo stesso schema a tre file usato da tutte le altre schede del progetto (`build_one.py` / `common.py` / `variants.py`), ma riflette l'identità peculiare della scheda: un **bridge WiFi + SD headless** senza display, senza touch, senza Bluetooth e senza connessione diretta al firmware CNC.

A differenza delle schede a pulsantiera come `pibot_pendant_v1_0` o di quella con schermo grande `esp32s3_8048s070c`, la FYSETC WiFi Pro **non ha un'applicazione Factory** e **non ha un livello UI**. La sua unica variante firmware espone la WebUI integrata via WiFi, così che il browser di un host possa raggiungere il controllore CNC attraverso il link seriale della pulsantiera.

---

## Identità della scheda

| Proprietà | Valore |
|---|---|
| SoC | ESP32 (Xtensa LX6, dual-core) |
| Flash | 4 MB |
| PSRAM | Nessuna |
| Display / Touch | Nessuno (headless) |
| Target IDF | `esp32` |
| Trasporto CNC | Seriale (UART) → controllore CNC |
| Ruolo WiFi | Remoto (WebUI + WebDAV + mDNS + SSDP) |
| Bluetooth | Non utilizzato (WiFi e BT sono mutuamente esclusivi su questa scheda) |
| App Factory | Nessuna |

> **Contesto dell'architettura:** per il modello ruolo WiFi vs. trasporto CNC e i vincoli di memoria, consulta le note a livello di progetto in `CLAUDE.md` e `docs/guides/esp32_memory_constraints.md`.

---

## Struttura del modulo

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n(punto di ingresso CLI)"]
    CMN["common.py\n(orchestrazione della build)"]
    VAR["variants.py\n(definizioni delle varianti)"]
    IDF["idf.py\n(strumento di build ESP-IDF)"]
    FM["tools/flash_scripts/flash_mgr.py\n(generatore della mappa di flash)"]
    OUT["build/fysetc_4mb_wifi_generic/\n(artefatti della build)"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n(binari flashabili + mappa JSON)"]

    CLI -->|importa VARIANTS, FACTORY_VARIANTS| VAR
    CLI -->|chiama build_variant / check_variant| CMN
    CMN -->|subprocess: idf.py build / reconfigure / size| IDF
    CMN -->|subprocess: --generate| FM
    IDF --> OUT
    FM --> INST
```

---

## Riferimento dei componenti

### `build_one.py` — Punto di ingresso CLI

**Simbolo esportato:** `main()`

`main()` è il punto di ingresso dello script. Esso:

1. Unisce `FACTORY_VARIANTS` e `VARIANTS` in un unico dizionario di ricerca.
2. Legge il primo argomento posizionale non-flag come nome della variante.
3. Esce mostrando la guida dell'uso (elencando tutti i nomi delle varianti) se non viene fornito alcun nome.
4. Reindirizza a `check_variant` quando viene passato `--check`, oppure a `build_variant` in caso contrario.

Il flag `--clean` non viene analizzato qui — viene inoltrato in modo trasparente a `build_variant` tramite `sys.argv`, dove `common.py` lo verifica direttamente.

```
python build_one.py <variant_name> [--clean] [--check]
```

| Flag | Effetto |
|---|---|
| *(nessuno)* | Build incrementale completa |
| `--clean` | Elimina la directory di build e la directory dell'installer, poi esce |
| `--check` | Solo riconfigurazione di CMake (valida la configurazione, nessuna compilazione) |

---

### `common.py` — Orchestrazione della build

**Simboli esportati:** `build_variant(config)`, `check_variant(config)`

Questo file contiene tutta la logica indipendente dalla specifica variante che si sta compilando. Il suo grafo di chiamate interno è:

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

Pipeline di build completa per una variante:

1. **Clean** (flag `--clean`): rimuove la directory di build e la directory dell'installer, poi termina immediatamente.
2. **Build CMake** (`run_cmake_build`): invoca `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build`.
3. **Report dimensioni**: esegue `idf.py size` per stampare un riepilogo dell'uso della memoria.
4. **Flash map**: chiama `generate_flash_map` per (ri)scrivere `installer/<config>/<config>.json` tramite `flash_mgr.py`.

#### `check_variant(config)`

Validazione leggera della configurazione — esegue `idf.py reconfigure` (solo CMake, nessuna compilazione C). Utile per i pre-check della CI o per verificare che una combinazione di flag CMake sia coerente senza attendere una build completa.

#### IDF Target Guard

Ogni directory di build contiene un file marcatore `.idf_target`. Prima di ogni build o check, `_ensure_clean_build_dir` legge il marcatore. Se il target memorizzato nella cache differisce da `EXPECTED_IDF_TARGET` (`"esp32"`), l'intera directory di build viene eliminata per evitare contaminazioni tra target diversi.

#### Flag `PROD_BUILD`

A meno che `--dev` non sia presente in `sys.argv`, `-D PROD_BUILD=ON` viene aggiunto automaticamente a ogni invocazione di build o check. Questo attiva i percorsi CMake riservati alla produzione (ad esempio, rimozione dei simboli di debug, fissaggio dei livelli di log).

#### Build parallele

`common.py` riconosce un argomento `--jobs=N` inoltrato da [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`). Poiché `idf.py` non ha un flag CLI `-j`, il parallelismo viene applicato tramite `CMAKE_BUILD_PARALLEL_LEVEL` nell'ambiente del processo secondario.

#### `build_config_name(cmake_args)`

Ricava la stringa di configurazione canonica dai flag CMake, rispecchiando la variabile `BUILD_CONFIG_NAME` prodotta da `cmake/postbuild.cmake`. Per questa scheda il risultato è sempre:

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

Questo stringa viene usata come nome della sottodirectory dell'installer.

#### `generate_flash_map(config)`

Dopo una build riuscita, questa funzione chiama `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate` (facoltativamente con `--flash-params boards/fysetc_wifi_pro/flash_params.json` se quel file esiste) per produrre un layout di flash JSON utilizzato dal tool di flash basato su web.

---

### `variants.py` — Definizioni delle varianti

**Simboli esportati:** `make_variant_args(*on_flags)`, `VARIANTS`, `FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

Implementa il pattern *baseline tutto OFF* condiviso da ogni scheda di questo progetto:

1. Tutte le opzioni CMake note in `ROOT_CMAKE_OPTIONS` vengono passate come `-D OPTION=OFF`.
2. Ogni flag in `*on_flags` viene poi aggiunto come `-D FLAG` (chi chiama fornisce il suffisso `=ON`).

Ciò garantisce che il cambio di scheda non lasci mai valori `ON` obsoleti di una configurazione precedente nella cache di CMake, perché ogni opzione viene reimpostata esplicitamente.

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n(elenco completo delle opzioni)"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["Elenco finale degli argomenti CMake\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"base"| MVA
    MVA --> OUT
```

#### `VARIANTS`

La scheda espone **una variante di firmware**:

| Chiave | `4mb_wifi_generic` |
|---|---|
| Scheda | `FYSETC_WIFI_PRO=ON` |
| Memoria | `MEMORY_4_MB=ON` |
| Target CNC | `TARGET_FW_NONE=ON` |
| Trasporto CNC | `SERIAL_SERVICE=ON` |
| Rete | `WIFI_SERVICE=ON` |
| Discovery | `MDNS_SERVICE=ON`, `SSDP_SERVICE=ON` |
| Ora | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`, `WEBUI_SERVER=ON`, `WEBDAV_SERVICES=ON` |
| Archiviazione | `SD_CARD_SERVICE=ON`, `SD_SHARED_SERVICE=ON` |
| Manutenzione | `UPDATE_SERVICE=ON` |
| Cartella di build | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Cartella di lavoro | `REPO_ROOT` (progetto principale del firmware) |

**Omissioni notevoli** (tutte esplicitamente `OFF`):

| Categoria | Opzioni disabilitate |
|---|---|
| UI | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| Bluetooth | `BT_SERVICE` |
| Seriale esteso | `UART_EXT_SERVICE`, `USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`, `SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`, `WS_CLIENT_SERVICE` |
| Scripting | `LUA_INTERPRETER_SERVICE` |
| Notifiche | `NOTIFICATIONS_SERVICE` |
| Autenticazione | `ESP3D_AUTHENTICATION` |
| Telecamera | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

Dizionario `{}` vuoto. FYSETC WiFi Pro **non ha un'applicazione di fabbrica**: non c'è personalizzazione del bootloader, nessun menu di recupero e nessun firmware di test pre-produzione per questa scheda. Confronta con [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) o [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md), che entrambi includono un'app di fabbrica completa accanto al firmware principale.

---

## Flusso di build completo

```mermaid
sequenceDiagram
    participant Dev as Sviluppatore
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py (ESP-IDF)
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: cerca VARIANTS["4mb_wifi_generic"]
    VR-->>B1: config {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure (solo CMake)
        IDF-->>CM: codice di uscita
        CM-->>Dev: OK / FAILED
    else --clean
        B1->>CM: build_variant(config) con --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: completato
    else build normale
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir (controllo IDF_TARGET)
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: codice di uscita
        CM->>IDF: idf.py size (report memoria)
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: Mappa flash JSON scritta
        CM-->>Dev: OK / FAILED
    end
```

---

## Percorsi e ambiente

| Simbolo | Valore |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | Radice del progetto (due livelli sopra `build_scripts/`) |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| Directory di build | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| Directory di installer | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | Variabile di ambiente `$IDF_PATH` (ricorre a `C:\Users\luc\esp\v5.4.3\esp-idf`) |
| `IDF_TARGET` | `esp32` (valore fisso; imposto tramite il marcatore `.idf_target`) |

---

## Insieme di funzionalità abilitate

Il diagramma seguente mostra quali sottosistemi del firmware sono attivi nella variante `4mb_wifi_generic` e come si relazionano con i moduli più ampi dell'architettura:

```mermaid
graph TB
    subgraph "FYSETC WiFi Pro Firmware (4mb_wifi_generic)"
        SER["Client seriale\n(SERIAL_SERVICE)"]
        WIFI["Stack WiFi\n(WIFI_SERVICE)"]
        SD["Scheda SD\n(SD_CARD_SERVICE\nSD_SHARED_SERVICE)"]
        WEB["Servizi Web\n(WEB_SERVICES)"]
        WUI["Server WebUI\n(WEBUI_SERVER)"]
        WDA["WebDAV\n(WEBDAV_SERVICES)"]
        MDNS["mDNS\n(MDNS_SERVICE)"]
        SSDP["SSDP\n(SSDP_SERVICE)"]
        TIME["Servizio ora\n(TIME_SERVICE)"]
        UPD["Servizio di aggiornamento\n(UPDATE_SERVICE)"]
        TARGET["TARGET_FW_NONE\n(host CNC generico)"]
    end

    subgraph "Disabilitato - scheda senza display"
        direction LR
        D1["TFT_UI / Touch"]
        D2["BT / BLE"]
        D3["Socket Client/Server"]
        D4["WebSocket Server/Client"]
        D5["Lua / Fotocamera / HTTPS"]
        D6["Notifiche / Autenticazione"]
    end

    SER -->|"UART ↔ controllore CNC"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## Modifiche della build a14

- Il nome della directory dell'installer deriva da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello di log `_LOG_<LEVEL>`): `installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt` e ricorre a `build_config_name()` prima di qualsiasi configure.
- Questa scheda non ha schermo:no `ui_resources`, nessun `--build-name`.

---

## Come questo modulo si inserisce nel sistema di build più ampio

I moduli `build_scripts/` per scheda sono i **nodi foglia** della gerarchia del sistema di build. L'orchestratore di primo livello è [`tools_build_scripts`](tools_build_scripts.md) (`build_mgr.py`), che individua tutti gli script di build delle schede e gestisce le build parallele multi-scheda. Il `build_one.py` di ogni scheda può anche essere invocato in modo autonomo per le build di sviluppo a variante singola.

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n(orchestratore di primo livello)"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n(questo modulo)"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["Firmware principale\n(main/main.cpp → ESP3DX::begin())"]

    BM -->|"subprocess / import"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include board BSP"| BSP
```

### Moduli correlati

| Modulo | Relazione |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | BSP companion (`board_init.c`); compilato nel firmware avviato da questi script |
| [`tools_build_scripts`](tools_build_scripts.md) | Fornisce `build_mgr.py` (orchestrazione multi-scheda) e `flash_mgr.py` (invocato da `generate_flash_map`) |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | I moduli WiFi, HTTP, WebDAV, mDNS, SSDP e Time che costituiscono la maggior parte del firmware compilato |
| [`Communication_Transports`](Communication_Transports.md) | Il transport `serial_client` (`SERIAL_SERVICE`) che collega il WiFi alla UART del controller CNC |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`, `ESP3DSettings` ed `ESP3DValues` — il core del firmware che `idf.py build` compila |

---

## Guida per gli sviluppatori

### Prerequisiti

- ESP-IDF v5.4.3 installato e variabile di ambiente `IDF_PATH` impostata.
- Python 3 in `PATH`.

### Creazione della variante

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### Flash del firmware

Dopo una build riuscita, i binari pronti per il flash e la mappa flash JSON vengono scritti in:

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

Usa `tools/flash_scripts/flash_mgr.py` o lo strumento di flash basato su web per programmare il dispositivo.

### Aggiunta di una nuova variante

1. Apri `variants.py`.
2. Definisci la nuova configurazione chiamando `make_variant_args(...)` con i flag `ON` desiderati.
3. Aggiungi una voce a `VARIANTS` (o `FACTORY_VARIANTS` se è una build in modalità factory — attualmente non ce ne sono per questa scheda).
4. Scegli un percorso `build_dir` univoco sotto `BUILD_BASE`.

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **Promemoria sui vincoli:** non abilitare contemporaneamente `BT_SERVICE` e `WIFI_SERVICE` su questa scheda — l'ESP32 non ha PSRAM e non può sostenere entrambi gli stack radio. Vedi `cmake/sanity_check.cmake` per le esclusioni reciproche applicate.

### Esecuzione tramite il build manager di primo livello

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` individua `build_one.py` nella directory `build_scripts/` di ogni scheda e la invoca come processo secondario, quindi questa scheda partecipa automaticamente.
