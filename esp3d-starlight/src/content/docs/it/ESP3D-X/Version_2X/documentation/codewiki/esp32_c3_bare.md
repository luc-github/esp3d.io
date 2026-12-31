---
title: "Modulo scheda ESP32_C3_BARE"
---

# Modulo scheda ESP32_C3_BARE

Il modulo di supporto della scheda **ESP32_C3_BARE** fornisce script di build, definizioni BSP e configurazione hardware per un bridge minimale da WiFi a seriale basato su ESP32-C3. A differenza delle schede con display presenti in questo repository (vedi [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) o [esp32_3248s035r.md](esp32_3248s035r.md)), questa scheda è **senza interfaccia**: non ha un TFT, nessun controller touch e nessuna UI LVGL. Il suo unico scopo è collegare un controller CNC (Grbl / grblHAL / FluidNC) tramite UART a un client Web UI remoto tramite WiFi.

---

## Indice

1. [Scopo e ambito](#1-scopo-e-ambito)
2. [Profilo hardware](#2-profilo-hardware)
3. [Architettura del modulo](#3-architettura-dei-moduli)
4. [Componente BSP](#4-componente-bsp)
5. [Sistema di build](#5-sistema-di-build)
6. [Varianti di build](#6-varianti-di-build)
7. [Layout della memoria flash](#7-layout-della-memoria-flash)
8. [Mappa dei task FreeRTOS](#8-mappa-dei-task-freertos)
9. [Vincoli delle funzionalità](#9-vincoli-delle-funzionalità)
10. [Flusso di lavoro della build](#10-flusso-di-build)
11. [Confronto delle funzionalità con altre schede](#11-confronto-delle-funzionalità-con-altre-schede)
12. [Documentazione correlata](#12-documentazione-correlata)

---

## 1. Scopo e ambito

ESP32-C3-BARE funziona da **bridge WiFi senza interfaccia** tra un PC host che esegue la Web UI e una macchina CNC collegata tramite seriale UART. L'architettura è volutamente minimale:

- **WiFi** → serve la Web UI integrata, gestisce HTTP + WebSocket, mDNS, SSDP e aggiornamenti OTA.
- **Seriale (UART0)** → inoltra i comandi GCode al controller CNC e trasmette di nuovo le risposte.

Non esiste alcun tipo di interfaccia utente locale. Tutta l'interazione con l'utente avviene da remoto tramite un browser.

```mermaid
graph LR
    PC["PC / Browser\n(Web UI)"]
    C3["ESP32-C3-BARE\n(WiFi Bridge)"]
    CNC["Controller CNC\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0 (seriale)\nTX=GPIO21 RX=GPIO20\n115200 baud"| CNC
```

---

## 2. Profilo hardware

| Proprietà | Valore |
|---|---|
| SoC | ESP32-C3 (RISC-V a singolo core, 160 MHz) |
| Flash | 4 MB (DIO, 80 MHz) |
| PSRAM | Nessuna |
| Display | Nessuno (headless) |
| Touch | Nessuno |
| Bluetooth | Non utilizzato (varianti solo WiFi) |
| USB | Solo USB-JTAG/CDC (nessun USB OTG) |
| UART (CNC) | UART0 — TX: GPIO21, RX: GPIO20 |
| Baud UART | 115200, 8N1, nessun controllo di flusso |
| Scheda SD | SPI tramite multiplexer — **pin da definire, implementazione rinviata** |
| Hostname della scheda | `ESP32-C3-BARE` |
| Fallback WiFi | Modalità 1 (resta in STA in caso di errore di connessione) |
| Stringa nome scheda | `"ESP32-C3-BARE"` |
| Versione della scheda | `"v1.0"` |

---

## 3. Architettura dei moduli

### 3.1 Struttura delle directory del repository

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET, sdkconfig selection, feature overrides
├── flash_params.json           # esptool flash parameters (chip, mode, freq, reset)
├── partitions_4mb.csv          # Single-OTA partition table for 4MB flash
├── sdkconfig.4mb.wifi          # Default sdkconfig for 4MB WiFi build
├── build_scripts/
│   ├── build_one.py            # CLI entry-point: build or check a single variant
│   ├── common.py               # Shared build helpers: build_variant, check_variant
│   └── variants.py             # Variant definitions and make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF component registration
        ├── board_config.h      # Pin assignments and hardware constants
        ├── board_init.h / .c   # board_init(), board_get_name(), board_get_version()
        ├── serial_def.h        # Extern declaration of esp3dSerialConfig
        ├── sd_def.h            # SD card config (SPI via multiplexer, pins NC)
        └── tasks_def.h         # FreeRTOS task sizes, priorities, and buffer sizes
```

### 3.2 Relazioni tra i componenti

```mermaid
graph TD
    subgraph Build_Scripts["Script di build"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["Componente BSP (components/bsp/)"]
        H1["board_config.h\nDefinizioni pin, parametri UART"]
        H2["tasks_def.h\nDimensioni dello stack, priorità"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["Configurazione della scheda"]
        C1["board_config.cmake\nIDF_TARGET, sdkconfig,\nfunzionalità forzate OFF"]
        C2["sdkconfig.4mb.wifi\nCPU, WiFi, HTTP, RTOS\nimpostazioni predefinite"]
        C3["partitions_4mb.csv\nLayout della flash"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"invoca idf.py con\ni flag CMake -D"| Config
    Config -->|carica i percorsi di inclusione BSP| BSP
    BSP -->|utilizzato da| CORE["Piattaforma core\n(esp3d_core, serial_client,\nnetwork, http_service)"]
```

---

## 4. Componente BSP

Il BSP per questa scheda è volutamente minimale — non c'è un display, nessun controller touch, nessun encoder e nessuna applicazione di ripristino di fabbrica.

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

Rispetto alle schede con display (che chiamano `init_lvgl()`, `init_touch_controller()`, `lvgl_flush_cb()`, ecc.), questo BSP non esegue alcuna inizializzazione di periferiche all'avvio. Tutto l'hardware di cui il firmware ha bisogno (UART, WiFi, stack HTTP) viene inizializzato dai rispettivi moduli nella piattaforma core.

### 4.2 `board_config.h` — Assegnazione dei pin

| Costante | Valore | Descrizione |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | Baud rate CNC predefinito |
| `UART_PORT_IDX` | `UART_NUM_0` | Porta UART hardware |
| `UART_RX_BUFFER_SIZE` | `512` | Buffer anulare UART RX |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | Timeout di flush inattivo |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **Non collegato — SD rinviata** |
| `SD_SPI_FREQ_KHZ` | `4000` | Frequenza SPI quando la SD è implementata |

### 4.3 `tasks_def.h` — Dimensionamento FreeRTOS

Poiché l'ESP32-C3 è **single-core**, tutti i task usano il Core 0. Non esiste la separazione Core 1 / Core 0 presente sulle schede dual-core (Xtensa / ESP32-S3).

Vedi [§8 Mappa dei task FreeRTOS](#8-mappa-dei-task-freertos) per la tabella completa.

### 4.4 `sd_def.h` — Scheda SD (rinviata)

La scheda SD usa SPI tramite un multiplexer. Tutti e quattro i pin SPI sono attualmente `GPIO_NUM_NC`. La struct di configurazione `esp3dSdConfig` è presente e con il tipo corretto, ma l'hardware non è ancora cablato. Non abilitare `SD_CARD_SERVICE` finché il progetto del multiplexer non è definitivo e i pin non sono assegnati.

### 4.5 Dipendenze CMake

Il componente BSP dichiara i seguenti requisiti dei componenti IDF:

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

Non esistono dipendenze da LVGL, dal driver del display o dal driver touch.

---

## 5. Sistema di build

### 5.1 Responsabilità degli script

| Script | Ruolo |
|---|---|
| `build_one.py` | Punto di ingresso CLI: analizza il nome della variante e i flag, delega a `build_variant()` o `check_variant()` |
| `common.py` | Motore di build di basso livello: invoca `idf.py`, applica `IDF_TARGET=esp32c3`, gestisce le directory di build, genera la flash map |
| `variants.py` | Livello dati: definisce il dizionario `VARIANTS` e la factory `make_variant_args()` |

### 5.2 Pattern `make_variant_args()`

Tutte le opzioni CMake elencate in `ROOT_CMAKE_OPTIONS` vengono prima impostate su `OFF`, poi i flag specifici di ciascuna variante vengono portati su `ON`. Questo pattern esplicito di whitelist seguita dall'attivazione impedisce che valori obsoleti o ereditati della cache CMake attivino funzionalità non previste.

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 Flusso di compilazione

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["Analisi del nome variante\nda VARIANTS + FACTORY_VARIANTS"]
    CHECK{"Flag --check?"}
    CLEAN{"Flag --clean?"}
    RM["Rimuove la directory di build\ne la directory installer"]
    RECONF["idf.py reconfigure\n(solo configurazione CMake)"]
    BUILD["idf.py build\n(IDF_TARGET=esp32c3 imposto)"]
    SIZE["idf.py size\n(stampa il report delle dimensioni)"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["Uscita 0 - OK"]
    FAIL["Uscita diversa da zero - FAILED"]

    CLI --> PARSE --> CHECK
    CHECK -->|Sì| RECONF
    CHECK -->|No| CLEAN
    CLEAN -->|Sì| RM --> OK
    CLEAN -->|No| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 Imposizione del target IDF

`common.py` scrive un file marcatore `.idf_target` nella directory di compilazione. All'invocazione successiva, se il target memorizzato nella cache è diverso da `"esp32c3"`, l'intera directory di compilazione viene **eliminata** prima della riconfigurazione. Questo impedisce la sottile corruzione della cache CMake tra target diversi.

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 Build di produzione vs. sviluppo

| Flag | Effetto |
|---|---|
| *(predefinito)* | `PROD_BUILD=ON` iniettato automaticamente |
| `--dev` passato allo script | `PROD_BUILD` non aggiunto — logging di debug e assert attivi |

### 5.6 Supporto per build parallele

L'argomento `--jobs=N` viene inoltrato tramite `CMAKE_BUILD_PARALLEL_LEVEL` (non tramite `idf.py -j`, che non è supportato). Viene passato da `build_mgr.py` quando orchestra build parallele multi-scheda (vedi [tools_build_scripts.md](tools_build_scripts.md)).

### 5.7 Directory di output

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

## 6. Varianti di build

Questa scheda **non ha varianti di fabbrica** (`FACTORY_VARIANTS = {}`). Non esiste un bootloader personalizzato, nessuna applicazione di recupero di fabbrica e nessun meccanismo di backup/ripristino dei dati OTA all'avvio, tutti presenti invece nelle schede con pulsantiera completa come `pibot_pendant_v1_0`.

### 6.1 Riferimento delle varianti

| Nome variante | Firmware CNC | WiFi | Seriale | mDNS | SSDP | WebUI | Ora | Aggiornamento | Cartella di build |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin (lavori preparatori a14) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

Tutte e quattro le varianti condividono lo stesso insieme di funzionalità — l'unica differenza è il flag `TARGET_FW_*`, che determina quale parser di risposta CNC e quale logica di controllo del flusso GCode vengono compilati. Consulta [cnc_grbl.md](cnc_grbl.md), [cnc_grblhal.md](cnc_grblhal.md) e [cnc_fluidnc.md](cnc_fluidnc.md) per le differenze a livello di parser.

### 6.2 Insieme di funzionalità abilitate (tutte le varianti)

```mermaid
graph LR
    subgraph ON["Sempre ON"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

    subgraph OFF["Sempre OFF (vincoli della scheda)"]
        HTTPS["HTTPS_SERVICE\n(no PSRAM)"]
        USB["USB_SERIAL_SERVICE\n(no OTG)"]
        TFT["TFT_UI_SERVICE\n(no display)"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(pin da definire)"]
    end
```

---

**a14:** il nome della directory dell'installer deriva da CMake (`installer_config_name(cmake_args, build_dir)` legge `<build_dir>/build_config_name.txt`, che contiene il suffisso `_LOG_<LEVEL>`; in alternativa ricorre a `build_config_name()`). Questa scheda non ha uno schermo, quindi non sono presenti né `ui_resources` né `--build-name`.

## 7. Layout della memoria flash

Lo schema delle partizioni usa un **singolo slot OTA** senza partizione `ota_1`, scambiando la sicurezza degli aggiornamenti ridondanti con una regione dell'applicazione più grande e un volume SPIFFS ampio per gli asset della WebUI e i file dell'utente.

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **Nota:** non esiste una partizione `ota_1`. Gli aggiornamenti OTA sovrascrivono direttamente `ota_0`. Se un aggiornamento viene interrotto, il dispositivo potrebbe non avviarsi finché non si riesegue il flash tramite USB.

### Parametri di flash (`flash_params.json`)

| Parametro | Valore |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. Mappa dei task FreeRTOS

L'ESP32-C3 è **single-core** — tutti i task sono vincolati al Core 0. Non esiste un task LVGL (Core 1), nessun task di rendering dell'interfaccia e nessuna interruzione di flush dello schermo. Il modello di scheduling è più semplice rispetto alle schede dual-core.

```mermaid
graph TD
    subgraph Core0["Core 0 - Tutte le attività"]
        T1["Attività di rete (tftNetwork)\nStack: 4096 B | Priorità: 0"]
        T2["Attività di stream (tftStream)\nStack: 8192 B | Priorità: 0"]
        T3["UART RX (esp3d_serial_rx_task)\nStack: 4096 B | Priorità: 10"]
        T4["Host GCode (esp3d_gcode_host_task)\nStack: 4096 B | Priorità: 14"]
        T5["Socket RX (esp3d_socket_rx_task)\nStack: 4096 B | Priorità: 5"]
        T6["WS RX / WS Client\nStack: 4096-8192 B | Priorità: 5"]
        T7["Rendering RX\nStack: 4096 B | Priorità: 5"]
        T8["Demone HTTP (httpd)\nStack: 6144 B"]
        T9["Effimere: wifi_scan, server_scan\nStack: 4096 B | Priorità: 1"]
    end
```

### Riferimento dimensioni dei compiti

| Compito | Stack | Priorità | Core |
|---|---|---|---|
| Rete (`tftNetwork`) | 4096 B | 0 | 0 |
| Stream (`tftStream`) | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| GCode host | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| WS client | 8192 B | 5 | 0 |
| Rendering RX | 4096 B | 5 | 0 |
| daemon HTTP | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**Dimensione del chunk:** `STREAM_CHUNK_SIZE = 1024 B` (senza PSRAM; aumenta su schede con PSRAM).

**Limiti HTTP (senza PSRAM):**

| Costante | Valore |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. Vincoli delle funzionalità

Le seguenti funzionalità sono **permanentemente disabilitate** da `board_config.cmake` indipendentemente dai flag CMake passati da chi invoca la build:

| Flag della funzionalità | Motivo per cui è forzato OFF |
|---|---|
| `HTTPS_SERVICE` | I buffer TLS (~50 KB/connessione) richiedono PSRAM — il C3 non ne ha |
| `USB_SERIAL_SERVICE` | L'ESP32-C3 ha solo USB-JTAG/CDC; nessuna periferica USB OTG |
| `TFT_UI_SERVICE` | Nessun hardware di display su questa scheda |

Le seguenti funzionalità sono **assenti da tutte le definizioni di variante** (OFF per omissione):

| Funzionalità | Nota |
|---|---|
| `BT_SERVICE` | Non utilizzata; WiFi e BT sono mutuamente esclusivi sul C3 a causa dei vincoli di RAM |
| `SD_CARD_SERVICE` | Hardware SD non ancora cablato (vedi [§4.4](#44-sd_defh--scheda-sd-rinviata)) |
| `LUA_INTERPRETER_SERVICE` | Non necessaria per un bridge headless |
| `SOCKET_CLIENT_SERVICE` | Non applicabile — WiFi è il link *remoto*, non il link *CNC* |
| `WS_CLIENT_SERVICE` | Non necessaria |
| `NOTIFICATIONS_SERVICE` | Non necessaria |
| `CAMERA_SERVICE` | Nessun hardware della fotocamera |

Per la tabella dei vincoli di sistema (WiFi vs. BT, SOCKET_CLIENT vs. WEB_SERVICES, ecc.), consulta [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## 10. Flusso di build

### 10.1 Prerequisiti

- ESP-IDF v5.4.3 installato e con l'ambiente caricato (oppure variabile di ambiente `IDF_PATH` impostata).
- Python 3.x disponibile nel path di sistema.

### 10.2 Compilare una singola variante

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 Build tramite Build Manager

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

Consulta [tools_build_scripts.md](tools_build_scripts.md) per la documentazione di `build_mgr.py`.

### 10.4 Flash

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 Gestione di sdkconfig

Il file `sdkconfig.4mb.wifi` contiene i valori `CONFIG_*` predefiniti per questa scheda. Viene applicato **solo una volta** — quando il file `build/<variant>/sdkconfig` non esiste ancora. Dopo la prima build, le modifiche di `menuconfig` vengono conservate nei riavvii di `cmake`.

Per ripristinare i valori predefiniti della scheda:

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **Non modificare** direttamente `build/<variant>/sdkconfig` per modifiche permanenti — modifica invece `sdkconfig.4mb.wifi`.

---

## 11. Confronto delle funzionalità con altre schede

| Funzionalità | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3 (RISC-V) | ESP32-S3 | ESP32 (Xtensa) | ESP32-S3 |
| Core | 1 | 2 | 2 | 2 |
| Flash | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | Nessuna | 8 MB | Nessuna | 8 MB |
| Display | Nessuno (headless) | ILI9341 SPI | ILI9341 SPI | Parallelo RGB |
| Touch | Nessuno | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | No | Sì | Sì | Sì |
| WiFi | Sì | Sì | Sì | Sì |
| Bluetooth | Non usato | BT SPP / BLE | — | — |
| HTTPS | No (senza PSRAM) | Sì | No (senza PSRAM) | Sì |
| Seriale USB | No (senza OTG) | No | No | Sì |
| App di fabbrica | No | Sì | Sì | Sì |
| Bootloader personalizzato | No | Sì | No | No |
| Encoder | No | Sì | No | No |
| Buzzer | No | Sì | No | Sì |

---

## 12. Documentazione correlata

| Documento | Rilevanza |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilità delle funzionalità, modello di utilizzo WiFi/CNC, "ticket" delle risorse |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice completa delle funzionalità hardware × SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, frammentazione, budget RAM WiFi vs BT |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Convenzioni generali per la build delle schede |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`, `generate_resources.py`, `flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Architettura del servizio host GCode |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Macchina a stati e controllo del flusso per lo streaming GCode |
| [cnc_grbl.md](cnc_grbl.md) | Target Grbl: parser, gestione delle risposte |
| [cnc_grblhal.md](cnc_grblhal.md) | Target grblHAL: parser, controllo del flusso |
| [cnc_fluidnc.md](cnc_fluidnc.md) | Target FluidNC: parser, streaming dei file |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del trasporto e modello di stato |
| [mdns.md](mdns.md) | Riferimento ai servizi registrati mDNS |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP per pulsantiera completa (riferimento di confronto) |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | Strumenti di sviluppo (bridge seriale, test WebSocket, simulatori) |
