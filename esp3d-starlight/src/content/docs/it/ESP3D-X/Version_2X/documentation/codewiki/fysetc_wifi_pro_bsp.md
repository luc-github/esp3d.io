---
title: "FYSETC WiFi Pro — Pacchetto di supporto alla scheda (BSP)"
---

# FYSETC WiFi Pro — Pacchetto di supporto alla scheda (BSP)

## Introduzione

Il modulo `fysetc_wifi_pro_bsp` è il Pacchetto di supporto alla scheda per la scheda **FYSETC WiFi Pro**. A differenza di tutte le altre schede supportate in questo progetto, la FYSETC WiFi Pro è un **bridge WiFi + SD headless**: non ha display, né touchscreen, né controlli di input fisici. Il suo unico scopo è dare a una macchina CNC la connettività wireless condividendo lo slot per la scheda SD della macchina tramite WiFi (WebUI, WebDAV, mDNS, SSDP).

Poiché non c'è hardware per il display, questo BSP è il più piccolo del codebase: `board_init()` registra semplicemente l'identità della scheda e restituisce `ESP_OK`. Tutta la complessità risiede nel layout dei pin hardware, nello schema di multiplexing della SD e nella configurazione di sdkconfig incentrata sul WiFi.

---

## Panoramica della scheda

| Proprietà             | Valore                                       |
|-----------------------|----------------------------------------------|
| **MCU**               | ESP32 (Xtensa LX6 dual-core, 240 MHz)        |
| **Flash**             | 4 MB (DIO, 80 MHz)                           |
| **PSRAM**             | Nessuna                                      |
| **Schermo**           | Nessuno                                      |
| **Touch**             | Nessuno                                      |
| **Input hardware**    | Nessuno (nessun pulsante, encoder, potenziometro) |
| **Connettività**      | WiFi (STA + fallback), UART (console/seriale) |
| **Archiviazione**     | Scheda SD via SPI (condivisa con la MCU CNC) |
| **Hostname predefinito** | `FYSETC-WIFI-PRO`                        |
| **Identificatore della scheda** | `FYSETC_WIFI_PRO`                   |
| **Versione**          | v1.0                                         |

---

## Architettura

### Contesto del sistema

La FYSETC WiFi Pro si trova tra una macchina CNC e la rete WiFi dell'utente. Si collega fisicamente allo slot della scheda SD della macchina CNC e multiplexa il bus SPI della SD tra sé e la MCU CNC.

```mermaid
graph TD
    subgraph WiFi["Rete WiFi"]
        Browser["Browser / WebUI"]
        WebDAVClient["Client WebDAV"]
        Discovery["Rilevamento mDNS / SSDP"]
    end

    subgraph FYSETC["FYSETC WiFi Pro (ESP32)"]
        direction TB
        WiFiStack["Stack WiFi (STA)"]
        WebServer["Server HTTP / WebUI"]
        WebDAVSvc["Servizio WebDAV"]
        mDNSSvc["mDNS + SSDP"]
        SDShared["Servizio SD condiviso\n(SPI MUX)"]
        Serial["UART seriale"]
        BSP["BSP: board_init()"]
    end

    subgraph CNC["Macchina CNC"]
        CNCMCU["MCU CNC\n(Marlin / grbl / FluidNC ...)"]
        SDCard["Scheda SD"]
    end

    Browser -->|HTTP| WebServer
    WebDAVClient -->|WebDAV| WebDAVSvc
    Discovery -.->|discovery| mDNSSvc
    WebServer --> WiFiStack
    WebDAVSvc --> SDShared
    SDShared -->|SPI MUX tramite GPIO26| SDCard
    CNCMCU -->|SPI CS| SDCard
    CNCMCU -->|UART| Serial
    BSP --> SDShared
    BSP --> Serial
```

### Architettura dei moduli

```mermaid
graph TD
    subgraph BSP["fysetc_wifi_pro_bsp"]
        board_init["board_init()\nboard_config.h: pin\ntasks_def.h: attività\nsd_def.h: configurazione SD\nserial_def.h: configurazione UART"]
    end

    subgraph Platform["Piattaforma core"]
        esp3d_log["esp3d_log"]
        ESP3DX["ESP3DX::begin()"]
    end

    subgraph Services["Servizi applicativi"]
        Network["ESP3DNetwork\n(WiFi STA)"]
        HTTP["ESP3DHttpService\n(WebUI + WebDAV)"]
        SD["ESP3DSD\n(SPI condiviso)"]
        SerialClient["ESP3DSerialClient\n(UART0)"]
        Discovery2["ESP3DmDNS + ESP3Dssdp"]
        Update["ESP3DUpdateService"]
    end

    board_init -->|Identità dei log| esp3d_log
    board_init -->|Restituisce ESP_OK| ESP3DX
    ESP3DX --> Network
    ESP3DX --> HTTP
    ESP3DX --> SD
    ESP3DX --> SerialClient
    ESP3DX --> Discovery2
    ESP3DX --> Update
    SD -->|Configurazione sd_def.h| board_init
    SerialClient -->|Configurazione serial_def.h| board_init
```

---

## Struttura dei file BSP

```
boards/fysetc_wifi_pro/
├── board_config.cmake          # CMake board selection & capability flags
├── flash_params.json           # esptool flash parameters
├── partitions_4mb.csv          # Custom partition table
├── sdkconfig.4mb.wifi          # IDF sdkconfig defaults
├── build_scripts/
│   ├── build_one.py            # Single-variant build entry point
│   ├── common.py               # Shared build/check helpers
│   └── variants.py             # Variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── CMakeLists.txt      # IDF component registration
        ├── board_init.h        # Public API: board_init, board_get_name/version
        ├── board_init.c        # Implementation (minimal: logs and returns)
        ├── board_config.h      # GPIO assignments, UART, SD pin config
        ├── sd_def.h            # esp3dSdConfig struct (SPI mode)
        ├── serial_def.h        # esp3dSerialConfig extern declaration
        └── tasks_def.h         # FreeRTOS task sizes, priorities, cores
```

---

## API pubbliche del BSP

### `board_init.h`

```c
esp_err_t   board_init(void);        // Initialize board hardware
const char *board_get_name(void);    // Returns "FYSETC WiFi Pro"
const char *board_get_version(void); // Returns "v1.0"
```

`board_init()` è l'unico punto di ingresso obbligatorio chiamato da `ESP3DX::begin()`. Su questa scheda è volutamente minimale: registra il nome e la versione della scheda e restituisce immediatamente `ESP_OK`. Non c'è alcun sottosistema di display, LVGL, touch o controllo hardware da inizializzare.

> **Perché così minimale?**
> Tutte le altre schede di questo progetto inizializzano LVGL, il suo driver del display e un controller touch dentro `board_init()`. Il FYSETC WiFi Pro non ha nessuna di queste periferiche, quindi la funzione è una no-op a parte la registrazione dell'identificazione. Tutta l'inizializzazione reale è gestita dal livello applicativo (`ESP3DX::begin()`).

### Stub del display (`#if ESP3D_DISPLAY_FEATURE`)

`board_init.h` protegge gli stub `get_lvgl_display()` e `get_lvgl_lock()` dietro il flag di compilazione `ESP3D_DISPLAY_FEATURE`. Questo flag è sempre `OFF` per questa scheda (forzato in `board_config.cmake`), quindi questi stub non vengono mai compilati in produzione.

---

## Configurazione hardware (`board_config.h`)

### UART (console / link seriale CNC)

| Symbol                  | Value           | Description                   |
|-------------------------|-----------------|-------------------------------|
| `UART_TX_PIN`           | GPIO_NUM_1      | Trasmissione                  |
| `UART_RX_PIN`           | GPIO_NUM_3      | Ricezione                     |
| `UART_PORT_IDX`         | UART_NUM_0      | Porta UART hardware           |
| `UART_BAUD_RATE_BPS`    | 115200          | Baud rate predefinito         |
| `UART_RX_BUFFER_SIZE`   | 512 bytes       | Buffer a anello RX hardware   |
| `UART_TX_BUFFER_SIZE`   | 0 (unbuffered)  | Le scritture sono sincrone    |
| `UART_RX_FLUSH_TIMEOUT` | 1500 ms         | Timeout di flush RX in idle   |

### SPI della scheda SD

| Symbol                  | Value        | Description                           |
|-------------------------|--------------|---------------------------------------|
| `SD_MISO_PIN`           | GPIO_NUM_2   | SPI MISO (D0)                         |
| `SD_MOSI_PIN`           | GPIO_NUM_15  | SPI MOSI (CMD)                        |
| `SD_CLK_PIN`            | GPIO_NUM_14  | Clock SPI (CLK)                       |
| `SD_CS_PIN`             | GPIO_NUM_26  | Selezione chip SPI / **linea di selezione MUX** |
| `SD_SPI_HOST_IDX`       | SPI2_HOST    | Host SPI ESP-IDF                      |
| `SD_SPI_FREQ_HZ`        | 20 MHz       | Frequenza del clock SPI               |
| `SD_MAX_TRANSFER_SIZE`  | 4096 bytes   | Limite di trasferimento DMA           |
| `SD_ALLOCATION_SIZE`    | 4096 bytes   | Unità di allocazione dei cluster FatFS |

### Bus SD condiviso (MUX)

Il FYSETC WiFi Pro usa uno schema di **multiplexing software** per condividere la scheda SD tra l'ESP32 e il MCU della CNC. Non c'è alcun IC MUX discreto: è la linea CS stessa a fungere da arbitro del bus.

| Symbol                       | Value       | Description                                        |
|------------------------------|-------------|----------------------------------------------------|
| `SD_SHARED_MUX_PIN`          | GPIO_NUM_26 | Uguale a CS — controlla la selezione del MUX       |
| `SD_SHARED_MUX_ESP_VALUE`    | LOW (0)     | L'ESP32 possiede il bus SD                         |
| `SD_SHARED_MUX_IDLE_VALUE`   | HIGH (1)    | Il MCU della CNC possiede il bus SD (l'ESP32 è in idle) |
| `SD_SHARED_SWITCH_DELAY_MS`  | 10 ms       | Ritardo di stabilizzazione dopo il cambio del MUX  |
| `SD_WATCHDOG_MS`             | 300 000 ms  | Tempo massimo di mantenimento prima del rilascio forzato |
| `SD_CS_SENSE_PIN`            | GPIO_NUM_32 | Rileva l'attività CS del MCU della CNC — LOW significa che il MCU è occupato |
| `SD_CS_SENSE_ACTIVE_VALUE`   | LOW (0)     | Indica che il MCU sta pilotando attivamente la linea CS della SD |
| `SD_POWER_PIN`               | GPIO_NUM_27 | Controllo dell'alimentazione della scheda SD       |
| `SD_POWER_ACTIVE_VALUE`      | LOW (0)     | LOW = SD alimentata                                |
| `SD_SHARED_D1_PIN`           | GPIO_NUM_4  | Isolamento SDIO D1 (INPUT_PULLUP quando il MCU possiede il bus) |
| `SD_SHARED_D2_PIN`           | GPIO_NUM_12 | Isolamento SDIO D2 (INPUT_PULLUP quando il MCU possiede il bus) |

> Per la macchina a stati completa dell'arbitrato SD condiviso e il protocollo di proprietà, vedi [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md).

---

## Bus SD condiviso — flusso dei dati

```mermaid
sequenceDiagram
    participant ESP as ESP32 (WiFi Pro)
    participant MUX as GPIO26 (CS / MUX)
    participant SENSE as GPIO32 (CS Sense)
    participant SD as Scheda SD
    participant MCU as CNC MCU

    Note over ESP,MCU: Stato di inattività: il MCU possiede il bus (GPIO26 ALTO)

    MCU->>MUX: Porta CS a livello BASSO (avvia la transazione SPI)
    SENSE-->>ESP: GPIO32 passa a BASSO, ESP rileva che il MCU è occupato
    MCU->>SD: Transazione SPI (lettura / scrittura)
    MCU->>MUX: Rilascia CS ad ALTO (transazione conclusa)
    SENSE-->>ESP: GPIO32 passa ad ALTO, il bus è libero

    ESP->>MUX: Imposta GPIO26 a BASSO (ESP acquisisce il bus)
    ESP->>SD: Transazione SPI (lettura / scrittura WebDAV)
    ESP->>MUX: Imposta GPIO26 su HIGH (rilascio del bus)

    Note over MCU: L'MCU può rioccupare il bus in qualsiasi momento
```

## Confronto con le schede display

Questo BSP è volutamente ridimensionato rispetto a tutte le altre schede del progetto. La tabella seguente lo mette a confronto con una tipica scheda display (ad es. `pibot_pendant_v1_0_bsp`):

| Capacità BSP                     | FYSETC WiFi Pro | Schede display (tipiche) |
|----------------------------------|:---------------:|:------------------------:|
| `board_init()`                   | ✓               | ✓                        |
| `init_lvgl()`                    | —               | ✓                        |
| `lvgl_flush_cb()`                | —               | ✓                        |
| `notify_lvgl_flush_ready()`      | —               | ✓ (schede display SPI)   |
| `disp_on_vsync_event()`          | —               | ✓ (schede display RGB)   |
| `increase_lvgl_tick()`           | —               | ✓                        |
| `init_touch_controller()`        | —               | ✓                        |
| `touch_read_cb()`                | —               | ✓                        |
| `button_read_cb()`               | —               | ✓ (solo pibot)           |
| `encoder_read_cb()`              | —               | ✓ (solo pibot)           |
| `potentiometer_read_cb()`        | —               | ✓ (solo pibot)           |
| `control_event_t`                | —               | ✓                        |
| `control_events_init()`          | —               | ✓                        |
| Scheda SD (SPI, MUX condiviso)   | ✓               | Opzionale (alcune schede)|
| App di fabbrica                  | —               | ✓ (maggior parte schede) |
| Bootloader personalizzato        | —               | ✓ (pibot, schede cam)    |
| `TFT_UI_SERVICE`                 | OFF (forzato)   | ON                       |
| `TFT_TOUCH_SERVICE`              | OFF (forzato)   | ON                       |
| `BUZZER_SERVICE`                 | OFF (forzato)   | Opzionale                |
| `WIFI_SERVICE`                   | ON              | Opzionale                |

Il sistema UI, il task LVGL e la documentazione sui driver del display **non sono applicabili** a questa scheda. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) e [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per questi sistemi.

---

## Sistema di build

### Selezione della scheda in CMake (`board_config.cmake`)

Quando a CMake viene passato `FYSETC_WIFI_PRO=ON`:

- Il target è bloccato su `esp32`.
- `MEMORY_4_MB=ON` è **richiesto** — qualsiasi altra dimensione di memoria provoca un errore CMake fatale.
- `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` e `BUZZER_SERVICE` sono **forzati a OFF**.
- `SD_CARD_SERVICE` e `SD_SHARED_SERVICE` sono **forzati a ON**.
- Tutti i flag di input hardware (`HARDWARE_BUTTONS`, `HARDWARE_ENCODER`, `HARDWARE_SWITCH`, `HARDWARE_POTENTIOMETER`) sono impostati a OFF.
- Definizioni a tempo di compilazione: `-DESP3D_HOSTNAME="FYSETC-WIFI-PRO"`, `-DESP3D_FALLBACK_MODE="1"`.

### Componente IDF (`components/bsp/CMakeLists.txt`)

Il componente BSP ha dipendenze minime — nessun driver del display, nessun LVGL, nessuna libreria touch:

```
Requires: esp_timer, esp3d_log, nvs_flash, driver
Sources:  board_init.c
```

### Varianti di build (`build_scripts/variants.py`)

Per questa scheda esiste **una sola variante di produzione** e **nessuna variante di fabbrica**:

| Variant name         | Description                                                                |
|----------------------|----------------------------------------------------------------------------|
| `4mb_wifi_generic`   | Bridge WiFi completo: seriale + WiFi + mDNS + SSDP + WebUI + WebDAV + SD + OTA |

```
Build output: build/fysetc_4mb_wifi_generic/
```

**Funzionalità abilitate in `4mb_wifi_generic`:**

```
FYSETC_WIFI_PRO=ON    MEMORY_4_MB=ON       TARGET_FW_NONE=ON
SERIAL_SERVICE=ON     WIFI_SERVICE=ON
MDNS_SERVICE=ON       SSDP_SERVICE=ON      TIME_SERVICE=ON
WEB_SERVICES=ON       WEBUI_SERVER=ON      WEBDAV_SERVICES=ON
SD_CARD_SERVICE=ON    SD_SHARED_SERVICE=ON
UPDATE_SERVICE=ON
```

> **`TARGET_FW_NONE`** significa che il firmware non analizza le risposte specifiche di CNC (nessun tracciamento della posizione, nessuna macchina a stati per l'host GCode). La scheda agisce puramente come bridge WiFi SD trasparente con una WebUI. Vedi [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) per sapere quando è attivo un target di firmware CNC.

### Compilazione

```bash
# Using the board build script (from repo root):
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic

# With options:
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --clean
python boards/fysetc_wifi_pro/build_scripts/build_one.py 4mb_wifi_generic --check

# Or directly via idf.py from repo root:
idf.py -DFYSETC_WIFI_PRO=ON -DMEMORY_4_MB=ON \
       -DTARGET_FW_NONE=ON -DWIFI_SERVICE=ON \
       -DWEBUI_SERVER=ON -DWEBDAV_SERVICES=ON \
       -DSD_CARD_SERVICE=ON -DSD_SHARED_SERVICE=ON \
       build

idf.py flash monitor
```

---

## Layout delle partizioni

La flash da 4 MB utilizza una tabella di partizioni personalizzata. Il bootloader è esteso a 48 KB (la tabella di partizioni inizia all'offset `0xC000`) per ospitare le dimensioni del bootloader di IDF 5.x:

| Nome      | Tipo | SubType | Offset    | Size    | Scopo                             |
|-----------|------|---------|-----------|---------|--------------------------------|
| nvs       | data | nvs     | 0x00D000  | 12 KB   | Impostazioni ESP3D (NVS)         |
| otadata   | data | ota     | 0x010000  | 8 KB    | Selezione dello slot OTA         |
| app0      | app  | ota_0   | 0x020000  | 3 MB    | Applicazione principale          |
| flashfs   | data | spiffs  | 0x320000  | 576 KB  | WebUI + file di configurazione (SPIFFS) |

```
0x00000  ┌──────────────────────────────┐
         │  Bootloader  (48 KB)         │
0x0C000  ├──────────────────────────────┤
         │  Partition Table             │
0x0D000  ├──────────────────────────────┤
         │  nvs  (12 KB)                │
0x10000  ├──────────────────────────────┤
         │  otadata  (8 KB)             │
0x20000  ├──────────────────────────────┤
         │                              │
         │  app0 / ota_0  (3 MB)        │
         │                              │
0x320000 ├──────────────────────────────┤
         │  flashfs / SPIFFS  (576 KB)  │
0x400000 └──────────────────────────────┘
```

> **Importante:** `CONFIG_PARTITION_TABLE_OFFSET=0xC000` deve essere impostato in sdkconfig. È già preconfigurato in `sdkconfig.4mb.wifi` e viene applicato automaticamente in una nuova build.

---

## Struttura dei task FreeRTOS

> **Nessun task LVGL.** Questa scheda non esegue alcun task UI. Entrambi i core sono completamente disponibili per la rete e l'elaborazione dei dati.

| Task                          | Stack    | Core | Priorità | Gruppo di simboli di config |
|-------------------------------|----------|------|----------|-----------------------------|
| `networkTask`                 | 4 096 B  | 0    | 0        | `NETWORK_*`                 |
| `esp3d_serial_rx_task`        | 4 096 B  | 0    | 10       | `UART_*`                    |
| `esp3d_socket_rx_task`        | 4 096 B  | 0    | 5        | `ESP3D_SOCKET_*`            |
| `esp3d_socket_client_rx`      | 8 192 B  | 0    | 5        | `ESP3D_SOCKET_CLIENT_*`     |
| `esp3d_rendering_rx_task`     | 4 096 B  | 1    | 5        | `ESP3D_RENDERING_*`         |
| `esp3d_gcode_host_task`       | 4 096 B  | 1    | 14       | `ESP3D_GCODE_HOST_*`        |
| `streamTask`                  | 8 192 B  | 1    | 0        | `STREAM_*`                  |
| httpd (interno IDF)           | 8 192 B  | quals. | —      | `ESP3D_HTTP_STACK_SIZE`     |
| wifi_scan / server_scan       | 4 096 B  | quals. | idle+1 | effimero, non vincolato     |

```mermaid
graph LR
    subgraph Core0["Core 0: rete"]
        N["networkTask\npri=0, 4 KB"]
        U["serial_rx_task\npri=10, 4 KB"]
        S["socket_rx_task\npri=5, 4 KB"]
        SC["socket_client_rx\npri=5, 8 KB"]
    end
    subgraph Core1["Core 1: elaborazione dati"]
        R["rendering_rx_task\npri=5, 4 KB"]
        G["gcode_host_task\npri=14, 4 KB"]
        ST["streamTask\npri=0, 8 KB"]
    end
    subgraph Unpinned["Non vincolato (effimero)"]
        W["wifi_scan\n4 KB, idle+1"]
        SS["server_scan\n4 KB, idle+1"]
    end
```

La dimensione del chunk dello stream scala con la PSRAM. Non essendoci PSRAM su questa scheda, `STREAM_CHUNK_SIZE` è 1024 byte (vedi `tasks_def.h`).

---

## Punti salienti di sdkconfig (`sdkconfig.4mb.wifi`)

| Impostazione                           | Valore  | Motivazione                                      |
|----------------------------------------|---------|--------------------------------------------------|
| `CONFIG_ESPTOOLPY_FLASHSIZE`           | 4MB     | Vincolo della scheda                            |
| `CONFIG_ESP_DEFAULT_CPU_FREQ_MHZ_240`  | y       | Frequenza massima della CPU per il throughput   |
| `CONFIG_PARTITION_TABLE_OFFSET`        | 0xC000  | Prevede spazio per il bootloader da 48 KB       |
| `CONFIG_SPIRAM` (non impostata)        | —       | Nessuna PSRAM su questa scheda                  |
| `CONFIG_FATFS_LFN_STACK`               | y       | Nomi di file lunghi senza allocazione nell'heap |
| `CONFIG_FATFS_SECTOR_4096`             | y       | Dimensione del settore delle schede SD moderne  |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN`         | 1024    | WebUI richiede intestazioni di richiesta ampie  |
| `CONFIG_HTTPD_WS_SUPPORT`              | y       | Supporto WebSocket in httpd                     |
| `CONFIG_ESP_WIFI_STATIC_RX_BUFFER_NUM` | 5       | Buffer WiFi statici — riduce la frammentazione heap |
| `CONFIG_ESP_WIFI_STATIC_TX_BUFFER`     | y       | Buffer TX statici                               |
| `CONFIG_SPI_MASTER_ISR_IN_IRAM`        | y       | L'ISR SPI della SD sopravvive alla pressione sulla cache WiFi |
| `CONFIG_UART_ISR_IN_IRAM`              | y       | L'ISR UART sopravvive alle mancate cache del flash |
| `CONFIG_COMPILER_CXX_EXCEPTIONS`       | y       | Necessario per la cattura di `std::bad_alloc`   |
| `CONFIG_ESP_GDBSTUB_ENABLED`           | y       | Supporto al debug remoto GDB                    |

Per le implicazioni sulla frammentazione dell'heap dei buffer WiFi statici vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Configurazione del servizio SD condiviso (`sd_def.h`)

L'header `sd_def.h` definisce la struct `esp3dSdConfig` usata da `ESP3DSD::begin()`:

```c
esp3d_sd_config_t esp3dSdConfig = {
    .interface_type = ESP3D_SD_INTERFACE_SPI,
    .detect_pin     = GPIO_NUM_NC,   // no hardware card-detect pin
    .detect_value   = 0,
    .freq           = 20000000,      // 20 MHz SPI clock
    .spi = {
        .mosi_pin        = GPIO_NUM_15,
        .miso_pin        = GPIO_NUM_2,
        .clk_pin         = GPIO_NUM_14,
        .cs_pin          = GPIO_NUM_26,
        .host            = SPI2_HOST,
        .speed_divider   = 1,
        .max_transfer_sz = 4096,
        .allocation_size = 4096,
    }
};
```

La logica di arbitraggio SD condivisa (rilevamento CS su `GPIO32`, controllo dell'alimentazione su `GPIO27`, isolamento D1/D2 su `GPIO4`/`GPIO12`) è gestita dal layer SD Shared Service sopra il BSP. Il BSP non chiama direttamente alcuna funzione di arbitraggio. Consulta [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) per il protocollo completo di proprietà.

---

## Parametri di flash (`flash_params.json`)

```json
{
  "chip":       "esp32",
  "flash_mode": "dio",
  "flash_freq": "80m",
  "before":     "default_reset",
  "after":      "hard_reset"
}
```

Usato da `build_one.py` quando invoca `esptool.py`. La modalità DIO è necessaria per questo classico ESP32 (non per ESP32-S3, che usa QIO).

---

## Flusso di inizializzazione

```mermaid
flowchart TD
    A["app_main()\nmain/main.cpp"] --> B["ESP3DX::begin()"]
    B --> C["board_init()\nboards/fysetc_wifi_pro/components/bsp/board_init.c"]
    C --> D["esp3d_log: FYSETC WiFi Pro v1.0\nScheda WiFi+SD headless"]
    D --> E["return ESP_OK"]
    E --> F["ESP3DSettings::begin()\nInizializzazione NVS"]
    F --> G["ESP3DValues::begin()\nInizializzazione sistema osservabile"]
    G --> H["ESP3DNetwork::begin()\nAvvio WiFi STA"]
    H --> I["Avvio servizi di rete\nmDNS / SSDP / HTTP+WebUI / WebDAV / SD / OTA"]
    I --> J["ESP3DSerialClient::begin()\nUART0 per il collegamento seriale CNC"]
```

La responsabilità del BSP termina allo step E. Tutto ciò che segue è gestito dal core dell'applicazione (`ESP3DX`). Questo è voluto: una scheda senza display non ha hardware video da configurare e tutti gli altri servizi (SD, UART, WiFi) si inizializzano autonomamente a partire dalle struct di configurazione definite negli header del BSP.

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocollo di arbitraggio del bus SD tra ESP32 e MCU CNC |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilità delle funzionalità, modello di utilizzo del trasporto WiFi/CNC |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matrice completa hardware/connettività/servizi x SKU |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Frammentazione dell'heap, budget RAM del WiFi, strategia del buffer statico |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Come aggiungere o modificare i BSP delle schede |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del trasporto e sistema di stato della connessione |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Host GCode (non attivo in modalità TARGET_FW_NONE) |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura dei driver del display (non applicabile a questa scheda) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema delle schermate dell'UI (non applicabile a questa scheda) |
