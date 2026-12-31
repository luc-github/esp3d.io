---
title: "DLC32 MAX LCD — Pacchetto di supporto della scheda"
---

# DLC32 MAX LCD — Pacchetto di supporto della scheda

Il BSP **DLC32 MAX LCD** è destinato a una pulsantiera CNC compatta basata su ESP32 che abbina un ESP32-WROOM-32U-N8 da 8 MB a un display SPI touch capacitivo da 3.5″ 320 × 480 (verticale) (controller ST7796). La scheda è la MKS ESP-TFT35 V4.1 con un pannello TS35; le impostazioni del display sono state confermate su hardware il 2026-09-30. È una scheda solo display e touch: non sono presenti né scheda SD, né encoder rotativo, né potenziometro, né buzzer abilitato per impostazione predefinita. Tutti gli input dell'utente avvengono tramite touchscreen.

Il BSP si trova in `boards/dlc32_max_lcd/` ed è uno dei membri della famiglia di schede documentate insieme al [BSP pibot\_pendant\_v1\_0](pibot_pendant_v1_0.md) e alle [schede display esp32s3](esp32s3_8048s043c.md). Si integra con i [driver periferici hardware](Hardware_Peripheral_Drivers.md) condivisi, la [piattaforma core](Core_Platform_and_Infrastructure.md) e il [framework UI](UI_Framework_and_Screens.md).

---

## Indice

1. [Panoramica dell'architettura](#1-panoramica-dellarchitettura)
2. [Specifiche hardware](#2-specifiche-hardware)
3. [Struttura dei componenti del BSP](#3-struttura-dei-componenti-del-bsp)
4. [Sequenza di inizializzazione della scheda](#4-sequenza-di-inizializzazione-della-scheda)
5. [Sottosistema display](#5-sottosistema-del-display)
6. [Sottosistema touch](#6-sottosistema-touch)
7. [Eventi di controllo](#7-eventi-di-controllo)
8. [Struttura dei task FreeRTOS](#8-struttura-dei-task-freertos)
9. [Struttura delle partizioni flash](#9-layout-della-partizione-flash)
10. [Sistema di build](#10-sistema-di-build)
11. [Varianti del firmware](#11-varianti-di-firmware)
12. [Varianti di sdkconfig](#12-varianti-di-sdkconfig)
13. [Principali differenze rispetto alle altre schede](#13-principali-differenze-rispetto-alle-altre-schede)

---

## 1. Panoramica dell'architettura

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\nCostanti pin e timing]
        BI[board_init.c\nInizializzazione hardware]
        CT[control_types.h/.c\nEventi personalizzati LVGL]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nConfigurazione di compilazione LVGL]
        TASKS[tasks_def.h\nDimensioni e priorità dei task]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\nIstanze dei driver]
    end

    subgraph HW_DRIVERS["Driver periferiche hardware"]
        ST7796[disp_st7796_spi\nDriver display SPI]
        FT6336[touch_ft6336u\nDriver touch I2C]
        BL[disp_backlight\nRetroilluminazione GPIO]
        I2C[bus_i2c\nBus I2C condiviso]
    end

    subgraph CORE["Piattaforma core"]
        ACT[activity_manager\nGestione wake / idle]
        SNAP[esp3d_snapshot\nCattura schermo]
        LOG[esp3d_log]
    end

    subgraph UI["Framework UI (Core 1)"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[Schermate]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

Il BSP è l'unico layer specifico della scheda. Tutto ciò che sta sopra di esso (UIManager, schermate, host GCode, trasporti di comunicazione) è condiviso tra tutte le schede. `board_init()` è il singolo punto di ingresso chiamato da `ESP3DX::begin()` prima che il task UI venga avviato.

---

## 2. Specifiche hardware

| Componente | Dettaglio |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8 (Xtensa LX6 dual-core, 240 MHz) |
| **Flash** | 8 MB (nessuna PSRAM) |
| **Display** | TFT SPI 3.5″ 320 × 480, usato in orientamento verticale fisso — ST7796 |
| **Touch** | Controller capacitivo FT6336U, I2C |
| **Retroilluminazione** | GPIO 5, active-low (invertito), attenuazione PWM |
| **Seriale CNC** | UART2 (hardware) |
| **Ingressi fisici** | 1 pulsante fisico (GPIO 35); 3 pulsanti virtuali tramite interfaccia touch |
| **Scheda SD** | Nessuna (disabilitata nella configurazione della scheda) |
| **Buzzer** | Footprint GPIO 22 — disabilitato per impostazione predefinita |
| **Encoder** | Non presente |
| **Potenziometro** | Non presente |

### Pinout GPIO

| Funzione | GPIO | Note |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| Retroilluminazione | 5 | Active-low (invertito), LEDC PWM 5 kHz |
| Touch SDA | 0 | I2C0 |
| Touch SCL | 4 | I2C0 |
| Touch INT | 21 | |
| Touch RST | 14 | |
| UART2 RX | 16 | Ingresso seriale CNC |
| UART2 TX | 17 | Uscita seriale CNC |
| Pulsante fisico | 35 | Solo ingresso, senza pull-up |
| Buzzer | 22 | Segnaposto GPIO, non abilitato |

---

## 3. Struttura dei componenti del BSP

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

I file `*_def.h` contengono struct `const` di configurazione del driver istanziate direttamente dalle costanti di `board_config.h`. Questo pattern evita la configurazione dinamica e mantiene tutte le costanti hardware in un unico punto.

---

## 4. Sequenza di inizializzazione della scheda

`board_init()` viene eseguito una volta sul Core 0 prima della creazione del task LVGL. Inizializza l'hardware in un ordine rigoroso di dipendenza.

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u (I2C)
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: Il tracciamento di inattività/risveglio inizia

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure() poi backlight_set(0)
            Note over BL: Retroilluminazione spenta durante l'inizializzazione
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz, 320x480 verticale
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: solo mirror-X (specifico della scheda)

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() quindi touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz, indirizzo 0x38
        end

        BI->>LV: lv_init() quindi lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: allocazione del buffer di disegno DMA (singolo, 8 righe)
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic (LVGL tick, 20 ms)
        BI->>ST: registra on_color_trans_done per notify_lvgl_flush_ready
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) con touch_read_cb
            Note over LV: Periodo di polling del touch: 10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: Registra codici evento LVGL personalizzati
    end

    BI-->>App: ESP_OK
```

### Comportamento in caso di errore

Ogni passaggio restituisce `ESP_OK` oppure registra un errore e termina immediatamente. Se un passaggio fallisce, l'applicazione non raggiunge il task dell'interfaccia; il fallimento è visibile nel log seriale prima che il display sia attivo.

---

## 5. Sottosistema del display

### Configurazione del driver

| Parametro | Valore |
|---|---|
| Controller | ST7796 (modalità SPI) |
| Host SPI | SPI3_HOST |
| Velocità di clock | 20 MHz (40 MHz produce uno schermo nero uniforme con il backlight acceso e nessun errore nei log; anche 10 MHz funziona) |
| Risoluzione | 320 × 480 px (verticale) |
| Profondità colore | RGB565 a 16 bit |
| Byte swap | Abilitato (`DISPLAY_SWAP_COLOR_FLAG = 1`) |
| Orientamento | Verticale (`DISPLAY_ORIENTATION = 0`), fisso: `DYNAMIC_ROTATION_FEATURE` OFF, `DEFAULT_ORIENTATION` `PORTRAIT`, `FIXED_UI` OFF |
| Specchiatura | Solo Mirror-X, applicata in `board_init()` con `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` |
| Inversione dei colori | Attiva (`DISPLAY_INVERT_FLAG = 1`) |
| Controllo del backlight | GPIO 5, attivo basso, PWM (`BACKLIGHT_PWM_ENABLED_FLAG = 1`, 5 kHz, 8 bit, timer LEDC 0 / canale 0) |

L'enum dell'orientamento del driver ST7796 condiviso ha quattro combinazioni e non può esprimere solo Mirror-X, quindi `DISPLAY_ORIENTATION` resta su verticale semplice e la scheda applica essa stessa la specchiatura, come `esp32_3248s035c`. L'interfaccia usa il set di risorse `res_480_320`, il cui layout è disegnato per la verticale (vedi [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)).

> **Schermo nero su una nuova scheda SPI:** con il backlight acceso e nessun errore, prova prima un clock SPI basso (10 MHz); su questa scheda il sintomo sembrava un controller sbagliato o un cablaggio errato, ma era la frequenza SPI.

### Strategia dei buffer LVGL

```mermaid
graph LR
    LVGL["LVGL\n(Core 1)"] -->|"rendering parziale\n(8 righe x 320 px = 5120 B)"| BUF["buffer DMA\n(MALLOC_CAP_DMA)"]
    BUF -->|SPI DMA| ST7796["ST7796\npannello"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

La scheda utilizza un **singolo** buffer di rendering parziale (8 righe di scansione da 320 px, 5 120 byte). Il double buffering è disabilitato esplicitamente (`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`) per conservare l'heap sull'ESP32 senza PSRAM. La callback `notify_lvgl_flush_ready` viene invocata dalla ISR di completamento del DMA SPI e libera LVGL per avviare il successivo ciclo di rendering.

### Integrazione dello snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, `lvgl_flush_cb` intercetta ogni trasferimento DMA e trasmette i dati grezzi dei pixel a un file prima di inoltrarli al pannello, consentendo catture a schermo intero senza un frame buffer separato.

---

## 6. Sottosistema touch

### Configurazione del driver

| Parametro | Valore |
|---|---|
| Controller | FT6336U |
| Interfaccia | I2C0 |
| Indirizzo I2C | `0x38` |
| Velocità I2C | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| Swap XY | No |
| Mirror X/Y | No |
| Periodo di polling | 10 ms |

### Consumo del touch per il risveglio

La callback `touch_read_cb` implementa uno schema di **touch consumato per il risveglio** per evitare che la prima pressione dopo l'inattività dello schermo inneschi accidentalmente un'azione dell'interfaccia:

```mermaid
stateDiagram-v2
    [*] --> IDLE: schermo inattivo / touch rilasciato
    IDLE --> FIRST_PRESS: touch premuto
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() restituisce false\n(il display era in sospensione)
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() restituisce true\n(display già attivo)
    WAKEUP_CONSUMED --> IDLE: touch rilasciato (ignorato)
    NORMAL_PRESS --> IDLE: touch rilasciato\n(activity_process_event avvisato)
    NORMAL_PRESS --> NORMAL_PRESS: touch tenuto premuto
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: touch tenuto premuto (state=RELEASED inviato a LVGL)
```

`activity_process_event()` viene chiamata dal componente [Activity Manager](Core_Platform_and_Infrastructure.md), che gestisce il timeout dello schermo e il ciclo di vita di riduzione e risveglio della luminosità.

---

## 7. Eventi di controllo

### `control_event_t`

Tutti gli eventi di input hardware di questa scheda passano attraverso una struct unificata:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### Enum `control_family_t`

| Valore | Significato | Utilizzato su questa scheda |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | Pulsanti fisici | ✓ (GPIO 35 + 2 virtuali) |
| `CONTROL_FAMILY_SWITCH` | Interruttore a 4 posizioni | ✗ |
| `CONTROL_FAMILY_TOUCH` | Touchscreen | ✓ (input principale) |
| `CONTROL_FAMILY_ENCODER` | Encoder rotativo | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | Potenziometro analogico | ✗ |

### Event LVGL personalizzati

`control_events_init()` registra tre codici di evento personalizzati dopo `lv_init()`:

| Codice evento | Attivazione |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Interruttore posizionale premuto (non presente) |
| `LV_EVENT_SWITCH_RELEASED` | Interruttore posizionale rilasciato (non presente) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valore analogico modificato (non presente) |

Questi slot sono dichiarati per la compatibilità dell'interfaccia BSP. Non generano alcun evento hardware su questa scheda, ma sono necessari affinché il codice UI condiviso compili senza protezioni `#ifdef`. Vedi [Architettura del sistema di input](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) per sapere come le schermate consumano gli eventi di controllo.

---

## 8. Struttura dei task FreeRTOS

```mermaid
graph LR
    subgraph CORE0["Core 0"]
        NET["tftNetwork\nprio 0 / 4 KB"]
        UART["esp3d_serial_rx_task\nprio 10 / 4 KB"]
        SOCK["esp3d_socket_*\nprio 5 / 4-8 KB"]
    end
    subgraph CORE1["Core 1"]
        UI["tftUI (LVGL)\nprio 15 / 12 KB"]
        STREAM["tftStream\nprio 0 / 8 KB"]
        GCODE["esp3d_gcode_host_task\nprio 14 / 4 KB"]
        RENDER["esp3d_rendering_rx_task\nprio 5 / 4 KB"]
    end
    subgraph TIMERS["esp_timer (qualsiasi core)"]
        TICK["lvgl_tick\nperiodo 20 ms"]
    end
```

| Task | Core | Priorità | Stack |
|---|---|---|---|
| Rete (`tftNetwork`) | 0 | 0 | 4 096 B |
| RX seriale | 0 | 10 | 4 096 B |
| RX client socket | 0 | 5 | 8 192 B |
| RX server socket | 0 | 5 | 4 096 B |
| Interfaccia LVGL (`tftUI`) | 1 | 15 | 12 288 B |
| Host GCode | 1 | 14 | 4 096 B |
| RX rendering | 1 | 5 | 4 096 B |
| Stream (`tftStream`) | 1 | 0 | 8 192 B |

> **Importante:** LVGL viene eseguito esclusivamente sul Core 1, alla priorità più alta. Tutte le chiamate `lv_obj_*` devono provenire dal task dell'interfaccia (o sotto `lvgl_api_lock`). Consulta la documentazione [Screens Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per i pattern sicuri.

Non è montata alcuna PSRAM; `STREAM_CHUNK_SIZE` scende a 1 024 B (ramo `< 2 MB` in `tasks_def.h`).

---

## 9. Layout della partizione flash

La tabella delle partizioni è personalizzata e la tabella stessa è spostata in `0xC000` (invece di `0x8000` standard) per ospitare un'area bootloader più grande (~44 KB contro i 32 KB standard).

```
Address    Name          Type   SubType   Size        Notes
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      Standard ESP32 bootloader
0x0C000    [pt table]   —      —         —           Partition table (custom offset)
0x0D000    nvs           data   nvs       12 KB       NVS key-value store
0x10000    otadata       data   ota        8 KB       OTA selection metadata
0x20000    app0          app    ota_0      3.1 MB     Active firmware slot
0x340000   app1          app    ota_1      3.1 MB     OTA update slot
0x660000   ui_resources  data   0x42       212 KB     LVGL icon/font/theme assets
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS user filesystem
```

> **Nessuna partizione di fabbrica** — non è presente una scheda SD e quindi non esiste alcun meccanismo di recupero per un firmware danneggiato. Il doppio OTA (`app0` / `app1`) è l'unica via di recupero. Flasha il firmware iniziale con il comando esptool completo; gli aggiornamenti successivi passano attraverso il meccanismo OTA.

La partizione `ui_resources` è gestita dalla [pipeline di build di UI Resources](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). La partizione `flashfs` memorizza la configurazione dell'utente, le macro e i pacchetti linguistici.

---

## 10. Sistema di build

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"valida il nome della variante\ndalla dict VARIANTS"| BV["common.py\nbuild_variant()"]
    BV -->|"flag --clean"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|build normale| PREP["prepare_build_dir()\n(controllo del marker IDF_TARGET)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"binario della variante + header degli offset"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### Funzioni principali di `common.py`

| Funzione | Scopo |
|---|---|
| `build_variant(config)` | Pipeline di build completa: pulizia → risorse → cmake → report dimensioni → copia dell'installer |
| `check_variant(config)` | Solo `reconfigure` di CMake — valida i flag senza compilare |
| `generate_resources(cmake_args, build_dir)` | Deriva la stringa `--variant` dai flag cmake e chiama `generate_resources.py` |
| `resource_variant_string(cmake_args)` | Converte i flag cmake → stringa `{mem}mb_{transport}_{fw}` (ad es. `8mb_wifi_fluidnc`) |
| `build_config_name(cmake_args)` | Deriva il nome della configurazione (senza suffisso del log); viene passato anche a `generate_resources.py` come `--build-name`, così un binario delle risorse è adatto alla variante con o senza log |
| `installer_config_name(cmake_args, build_dir)` | Nome della directory dell'installer calcolato da CMake (`cmake/build_config_name.cmake`, che aggiunge il livello del log `_LOG_<LEVEL>`), letto da `<build_dir>/build_config_name.txt`; ricorre a `build_config_name()` prima di qualsiasi configure |
| `prepare_build_dir(build_dir)` | Scrive il marcatore `.idf_target`; pulisce la directory di build se il target è cambiato |
| `installer_dir_for(config)` | Restituisce il percorso `installer/<installer_config_name>/` quando `cwd == REPO_ROOT` |

### Invocazione

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

Per compilare tutte le varianti in una volta sola, usa `tools/build_scripts/build_mgr.py` a livello di repository, che scorre le schede e chiama `build_one.py` per ogni variante.

---

## 11. Varianti di firmware

Tutte le varianti richiedono `MEMORY_8_MB=ON`. La scheda lo impone in `board_config.cmake`: qualsiasi altra impostazione di memoria produce un `FATAL_ERROR`.

WiFi e Bluetooth sono mutualmente esclusivi (nessuna PSRAM; i due stack non possono coesistere). `cmake/sanity_check.cmake` lo verifica in fase di configurazione.

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin (lavori preparatori)"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + Socket client + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\nBT Serial + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\nSolo BT seriale"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\nSolo BLE"]
    FLUIDNC --> FS["8mb_serial_fluidnc\nSolo UART2"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + Socket client + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\nBT Serial + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\nSolo BT seriale"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\nSolo BLE"]
    GRBLHAL --> GS["8mb_serial_grblhal\nSolo UART2"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\nSolo UART2"]
    MARLIN --> MS["8mb_serial_marlin\nSolo UART2"]
```

### Matrice delle funzionalità delle varianti

| Variante | FW | Radio | UART2 | Client socket | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | Nessuna | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | Nessuna | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | Nessuna | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | Nessuna | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin` (`TARGET_FW_MARLIN=ON`, `SERIAL_SERVICE`, `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE`, `UPDATE_SERVICE`) è il target di build del lavoro preparatorio per la stampante 3D / Marlin aggiunto in a14 (vedi [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) e [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)).

> **Nessuna variante factory.** `FACTORY_VARIANTS = {}` in `variants.py`. La scheda non dispone di scheda SD, quindi il recupero dell'app di fabbrica non è implementato.

---

## 12. Varianti di sdkconfig

Cinque file di valori predefiniti sdkconfig coprono le cinque combinazioni radio. Il sistema di build seleziona quello appropriato in `board_config.cmake` in base ai flag `BT_SERVICE` / `WIFI_SERVICE` attivi. Il file viene applicato solo alla **prima** configurazione (quando non esiste un file `sdkconfig` nella directory di build); le configurazioni successive preservano eventuali modifiche effettuate con `menuconfig`.

| File | Applicato quando |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON` con sia `BT_SERIAL_SERVICE` che `BT_BLE_SERVICE` ON |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`, `BT_SERIAL_SERVICE=ON`, `BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`, `BT_BLE_SERVICE=ON`, `BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | Nessuna WiFi né BT attiva |

Tutti gli sdkconfig condividono queste impostazioni principali:

| Impostazione | Valore |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. Principali differenze rispetto alle altre schede

| Funzionalità | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32 (Xtensa) | ESP32 (Xtensa) | ESP32 |
| Flash | 8 MB (senza PSRAM) | 4 MB o 8 MB (senza PSRAM) | 4 MB |
| Display | 320×480 SPI ST7796, verticale | 240×320 SPI ILI9341 | 320×480 SPI ST7796, verticale |
| Touch | FT6336U (capacitivo) | FT6336U (capacitivo) | GT911 (capacitivo) |
| Pulsanti fisici | 1 | 3 | ✗ (solo touch) |
| Encoder | ✗ | ✓ | ✗ |
| Potenziometro | ✗ | ✓ | ✗ |
| Scheda SD | ✗ | ✓ | ✓ |
| App di fabbrica | ✗ | ✓ | ✓ |
| Buzzer | ✗ (solo footprint) | ✓ | ✗ |
| Coesistenza BT + WiFi | ✗ | ✗ (senza PSRAM) | ✗ |
| Modalità di fallback WiFi | Solo STA (nessun AP) | STA con fallback AP | STA con fallback AP |
| Hostname | `DLC32-MAX-LCD` | `ESP3D-TFT` | specifico della scheda |
| Buffer LVGL | Singolo / 8 righe | Singolo / configurabile | Singolo / configurabile |

### Comportamento del fallback WiFi

Questa scheda imposta `ESP3D_FALLBACK_MODE="1"` (resta in `wifi_sta` in caso di errore di connessione) invece del fallback AP predefinito. Questo significa che una connessione WiFi non riuscita mantiene la pulsantiera in modalità STA e l'utente deve riconnettersi manualmente tramite la [Schermata di stato della connessione](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## Documentazione correlata

- [Hardware — PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [Architettura dei driver di visualizzazione](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Architettura delle schermate](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [Flusso di transizione tra le schermate](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [Sistema di input](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [Gestione delle connessioni](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [Sviluppo delle risorse dell'interfaccia](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guida alle risorse dell'interfaccia](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Vincoli di memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [Matrice risorse/funzionalità](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [Guida di esp3d\_log](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
