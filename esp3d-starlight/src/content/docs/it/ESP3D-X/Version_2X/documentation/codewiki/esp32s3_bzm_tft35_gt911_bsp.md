---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

Board Support Package (BSP) per la scheda **ESP32-S3 BZM TFT 3.5″**, che abbina un display SPI con controller ST7796 a un controller touch capacitivo GT911. Il BSP collega i driver hardware grezzi a LVGL e al livello applicativo di ESP3D ed è accompagnato da un'applicazione di fabbrica autonoma e da un sistema di varianti di build basato su Python.

---

## Indice

1. [Panoramica dell'hardware](#1-panoramica-dellhardware)
2. [Struttura del modulo](#2-struttura-del-modulo)
3. [Architettura](#3-architettura)
4. [Riferimento dei componenti BSP](#4-riferimento-dei-componenti-bsp)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [Sottosistema display](#42-sottosistema-display)
   - 4.3 [Sottosistema touch](#43-sottosistema-touch)
   - 4.4 [Sistema di eventi di controllo](#44-sistema-di-eventi-di-controllo)
5. [Sequenza di inizializzazione](#5-sequenza-di-inizializzazione)
6. [Flusso dei dati](#6-flusso-dei-dati)
7. [Applicazione di fabbrica](#7-applicazione-factory)
8. [Sistema di build](#8-sistema-di-build)
9. [Riferimento della configurazione](#9-riferimento-della-configurazione)
10. [Integrazione con il livello applicativo](#10-integrazione-con-il-livello-applicativo)
11. [Moduli correlati](#11-moduli-correlati)

---

## 1. Panoramica dell'hardware

| Attributo | Valore |
|---|---|
| MCU | ESP32-S3 (modulo WROOM) |
| Controller del display | ST7796 |
| Interfaccia del display | SPI (SPI hardware con DMA) |
| Formato colori del display | RGB565 (16 bit) |
| Controller touch | GT911 |
| Interfaccia touch | I2C |
| Interfaccia scheda SD | SPI |
| Controllo della retroilluminazione | GPIO (PWM opzionale tramite LEDC) |
| Encoder | Quadratura tramite ESP32-S3 PCNT (opzionale) |
| Pulsanti | Fino a 3, attivi a livello basso |
| Buzzer | Buzzer passivo pilotato da GPIO |

La scheda espone un TFT da 3.5″ con multi-touch capacitivo. A differenza delle schede a touch resistivo della stessa famiglia (vedi [esp32_3248s035r](esp32_3248s035r_bsp.md)), per il GT911 non è richiesta alcuna calibrazione: le coordinate vengono lette direttamente dal controller tramite I2C.

---

## 2. Struttura del modulo

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. Architettura

### 3.1 Grafo di dipendenza dei componenti

```mermaid
graph TD
    subgraph Application["Livello applicativo"]
        APP["ESP3DX / UIManager<br/>(firmware principale)"]
    end

    subgraph BSP["Componente BSP<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["Driver hardware<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>Pannello SPI ST7796"]
        GT911["touch_gt911<br/>Touch GT911 I2C"]
        BL["disp_backlight<br/>Controllo retroilluminazione"]
        I2C["bus_i2c<br/>Bus I2C condiviso"]
    end

    subgraph LVGL_Stack["Stack LVGL"]
        LVGL["LVGL Core<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>Dispositivo di input touch"]
    end

    subgraph System["Servizi ESP3D"]
        ACT["activity_manager<br/>Rilevamento di risveglio"]
        SNAP["esp3d_snapshot<br/>Cattura dello schermo"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 Modello dei task a runtime

```mermaid
graph LR
    subgraph Core0["Core 0 - Rete e CNC"]
        NET["Task rete / seriale"]
        GH["Task GCode Host"]
    end

    subgraph Core1["Core 1 - Interfaccia (LVGL)"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() ogni LVGL_TICK_PERIOD_MS" --> UI
    UI -- "lvgl_flush_cb" --> DISP["Display ST7796<br/>(SPI + DMA)"]
    DISP -- "notify_lvgl_flush_ready<br/>(callback ISR)" --> UI
    UI -- "touch_read_cb<br/>(polling di 10 ms)10 ms)" --> TOUCH["GT911 Touch<br/>(I2C)"]
```

LVGL **deve** essere eseguito interamente sul Core 1. Il mutex `_lock_t lvgl_api_lock` (restituito da `get_lvgl_lock()`) deve essere detenuto da qualsiasi codice del Core 0 che chiama le API LVGL.

---

## 4. Riferimento dei componenti BSP

### 4.1 `board_init()`

**File:** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

Inizializzazione hardware di primo livello. Chiamata una volta da `ESP3DX::begin()` prima dell'avvio del task dell'interfaccia.

```c
esp_err_t board_init(void);
```

**Sequenza delle operazioni:**

1. `activity_manager_init()` — inizializza il tracker di inattività / risveglio
2. *(se `ESP3D_BRIGHTNESS_CONTROL_FEATURE`)* `backlight_configure()` + `backlight_set(0)` — retroilluminazione spenta durante l'inizializzazione
3. `st7796_spi_configure()` — configura il bus SPI e il pannello ST7796
4. `init_touch_controller()` — configura il bus I2C e il GT911
5. `init_lvgl()` — crea il display LVGL, alloca i buffer di disegno, avvia il timer di tick, registra le callback di flush e indev
6. `control_events_init()` — registra gli ID di evento personalizzati di LVGL

Restituisce `ESP_OK` in caso di successo; il primo passaggio che fallisce restituisce immediatamente il proprio `esp_err_t`.

**Funzioni di accesso** (usate da `ESP3DXUi`):

| Funzione | Restituisce |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — handle del display LVGL attivo |
| `get_lvgl_lock()` | `_lock_t*` — mutex per l'accesso alle API LVGL dagli altri core |
| `get_touch_indev()` | `lv_indev_t*` — il dispositivo di input touch LVGL |

---

### 4.2 Sottosistema display

#### Driver: ST7796 su SPI

Il pannello ST7796 viene inizializzato dal driver condiviso `disp_st7796_spi` (vedi [display_drivers_spi](display_drivers_spi.md)). La configurazione è fornita da `disp_st7796_spi_def.h` (istanza di pin/timing specifica della scheda di `spi_st7796_config_t`).

| Parametro | Descrizione |
|---|---|
| `spi_bus.host` | indice host SPI (`SPI2_HOST` o `SPI3_HOST`) |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | assegnazioni dei pin GPIO |
| `spi_bus.clock_speed_hz` | clock SPI (tipicamente 40–80 MHz) |
| `display.width / height` | risoluzione del pannello |
| `display.orientation` | rotazione mappata sul registro MADCTL |
| `interface.swap_color_bytes` | byte-swap RGB565 per l'allineamento DMA |

#### Buffer di disegno LVGL

I buffer vengono allocati dalla **DRAM con supporto DMA** (`MALLOC_CAP_DMA`):

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

Il double buffering è controllato da `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. Quando è abilitato, `lvgl_buf2` viene allocato insieme a `lvgl_buf1`, consentendo alle trasmissioni DMA di sovrapporsi al successivo ciclo di rendering.

#### `lvgl_flush_cb()`

Chiamata da LVGL quando una regione sporca deve essere inviata al display:

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *(se `ESP3D_SNAPSHOT_FEATURE`)* acquisisce i dati dei pixel in un `FILE*` aperto in `g_snapshot`, in blocchi di 120 byte
2. *(se `DISPLAY_SWAP_COLOR_FLAG`)* scambia i byte del buffer RGB565 in-place tramite `lv_draw_sw_rgb565_swap()`
3. chiama `esp_lcd_panel_draw_bitmap()` per inviare il rettangolo tramite SPI/DMA

#### `notify_lvgl_flush_ready()`

Registrata come `esp_lcd_panel_io_callbacks_t.on_color_trans_done`. Si attiva quando la trasmissione DMA SPI si completa e chiama `lv_display_flush_ready()` per sbloccare LVGL.

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

Callback `esp_timer` periodica che fa avanzare la base temporale di LVGL:

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

Periodo: `LVGL_TICK_PERIOD_MS` millisecondi (definito in `tasks_def.h`).

---

### 4.3 Sottosistema touch

Protetto da `ESP3D_TOUCH_FEATURE`. Se disabilitato, tutti i simboli touch vengono omessi.

#### Driver: GT911 su I2C

Il GT911 è un controller capacitivo multi-touch. LVGL utilizza solo il primo punto di contatto. La configurazione è fornita da `touch_gt911_def.h` (istanza specifica della scheda di `touch_gt911_config_t`).

| Campo | Descrizione |
|---|---|
| `i2c_addr[3]` | Indirizzi I2C candidati (0x5D / 0x14), terminati con 0 |
| `i2c_port` | Indice della porta I2C |
| `i2c_clk_speed` | Frequenza I2C (tipicamente 400 kHz) |
| `rst_pin / int_pin` | Pin GPIO di reset e interrupt |
| `swap_xy / invert_x / invert_y` | Correzioni dell'orientamento delle coordinate |
| `x_max / y_max` | 0 = rilevato automaticamente dai registri del dispositivo |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` — inizializza il bus I2C condiviso
2. `touch_gt911_configure()` — programma il GT911 e verifica la comunicazione I2C

#### `touch_read_cb()`

Registrata come callback di lettura del dispositivo di input LVGL. Chiamata ogni **10 ms** (configurata tramite `lv_timer_set_period`).

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**Logica di wake-up:** Il primo evento touch dopo che lo schermo è rimasto inattivo viene inoltrato a `activity_process_event()`. Se il gestore di attività indica una transizione di wake-up, il touch viene *consumato*: azzera il timer di inattività ma **non** invia un evento di pressione a LVGL. Questo impedisce che una toccata accidentale inneschi azioni dell'interfaccia dopo il risveglio dello schermo.

```mermaid
flowchart TD
    A["touch_read_cb chiamato"] --> B{"touch_data.is_pressed?"}
    B -- No --> C{"era stato premuto prima?"}
    C -- Sì --> D{"è stato consumato\nper il risveglio?"}
    D -- Sì --> E["Azzera il flag di risveglio\nLog: rilascio ignorato"]
    D -- No --> F["activity_process_event()\nLog: rilasciato"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- No --> G
    B -- Sì --> H{"first press\n(not previously pressed)?"}
    H -- Sì --> I["activity_process_event()"]
    I --> J{"returned true\n(already active)?"}
    J -- Sì --> K["data->state = PRESSED\nforward coords"]
    J -- No --> L["consumed_for_wakeup = true\ndata->state = RELEASED\nLog: consumed"]
    H -- No --> M{"consumed_for_wakeup?"}
    M -- No --> K
    M -- Sì --> G
```

---

### 4.4 Sistema di eventi di controllo

**File:**
- `control_event.h` — struttura `control_event_t`
- `control_types.c` — `control_events_init()` e ID di eventi personalizzati

#### `control_event_t`

Struttura unificata passata con qualsiasi evento di controllo LVGL personalizzato:

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### Eventi LVGL personalizzati

Tre codici evento LVGL personalizzati vengono registrati dopo `lv_init()`:

| Variabile globale | Significato |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Un interruttore fisico è stato premuto |
| `LV_EVENT_SWITCH_RELEASED` | Un interruttore fisico è stato rilasciato |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Il valore del potenziometro analogico è cambiato |

Gli ID vengono assegnati dinamicamente da `lv_event_register_id()` e memorizzati in variabili globali `lv_event_code_t` a livello di modulo. Questa scheda non utilizza i percorsi dell'encoder o del potenziometro nel BSP principale (sono disponibili per un'estensione futura), ma gli eventi sono pre-registrati in modo che il livello applicativo possa sottoscriversi ad essi in modo uniforme su tutte le schede supportate.

> **Nota:** `control_events_init()` **deve** essere chiamata dopo `lv_init()`. `board_init()` garantisce questo ordine.

---

## 5. Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as driver SPI ST7796
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [se buffer doppio]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. Flusso dei dati

### 6.1 Percorso di rendering (LVGL → Display)

```mermaid
flowchart LR
    subgraph Core1["Core 1"]
        LV["LVGL\nlv_task_handler()"] -- "regione sporca" --> FC["lvgl_flush_cb()"]
        FC -- "facoltativo\nscambio di byte RGB565" --> FC
        FC -- "facoltativo\nscrittura snapshot\n(blocchi da 120 byte)yte)" --> FILE["FILE* su flash/SD"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["Trasferimento SPI DMA"]
    end
    DMA -- "ISR on_color_trans_done" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["Pannello ST7796\nTFT da 3,5 pollici"]
```

### 6.2 Percorso di input touch (hardware → LVGL)

```mermaid
flowchart LR
    FINGER["Dito sul vetro"] --> GT911["GT911 (I2C)\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\nogni 10 ms"]
    CB -- "Controllo attività" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "risveglio: consuma" --> DROP["Soppressione evento di pressione"]
    ACT -- "già attivo: passa" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["Gesture LVGL\ne instradamento"]
```

---

## 7. Applicazione factory

**Percorso:** `boards/esp32s3_bzm_tft35_gt911/Factory/`

L'applicazione factory è un **progetto ESP-IDF autonomo** compilato separatamente dal firmware principale. Esegue direttamente sull'hardware senza LVGL, usando scritture SPI bare-metal per il display e un framebuffer software (`gfx.c`).

### 7.1 Scopo

- Collaudo hardware dopo l'assemblaggio del PCB
- Flusso di aggiornamento del firmware tramite scheda SD
- Gestione delle partizioni OTA (backup/ripristino di `otadata`)
- Cattura di snapshot dello schermo per la verifica visiva

### 7.2 Moduli principali

| Modulo | File | Descrizione |
|---|---|---|
| Display | `st7796.c` | Inizializzazione SPI bare-metal + flush (senza LVGL) |
| Touch | `touch.c` / `touch.h` | Wrapper GT911 che restituisce `touch_point_t` |
| Grafica | `gfx.c` | Framebuffer software, primitive, snapshot |
| Pulsanti | `buttons.c` | GPIO active-LOW, `button_is_pressed()` / `button_wait_press()` |
| Encoder | `encoder.c` | Decoder a quadratura PCNT, guardia GPIO_NUM_NC |
| Buzzer | `buzzer.c` | Buzzer passivo su GPIO, `buzzer_beep_short()` |
| Scheda SD | `sdcard.c` | Mount/unmount FAT SPI |
| Principale | `main.c` | Sistema di menu, OTA, aggiornamento da SD, snapshot |

### 7.3 Inizializzazione del display nella factory

`st7796_init()` esegue una sequenza hardware completa:

1. Configura le uscite GPIO DC / RST / retroilluminazione
2. Inizializza il bus SPI2 + collega il dispositivo a `TFT_SPI_FREQ_HZ`
3. Reset hardware tramite il pin RST (10 ms a livello basso → 120 ms di recupero)
4. SLPOUT (0x11) + 120 ms
5. MADCTL (0x36) — orientamento da `rotation_map[]`
6. COLMOD (0x3A) — formato pixel 0x55 (RGB565)
7. Curve gamma positive/negative (0xE0 / 0xE1)
8. DISPON (0x29)

`st7796_flush()` trasferisce i dati dei pixel in **chunk di 4 096 byte** tramite SPI in polling per rispettare i limiti di dimensione DMA.

### 7.4 Hook del bootloader factory

Esistono due livelli di override del bootloader:

| Percorso | Hook | Scopo |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | Framework di hook leggero |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` + `is_button_pressed` | Rileva la pressione prolungata di un pulsante all'avvio; esegue il backup di `otadata` e la cancella per forzare l'applicazione factory al prossimo reset |

### 7.5 Strumenti di flash

| Script | Descrizione |
|---|---|
| `tools/flash_all.py` | Flasha bootloader + tabella delle partizioni + app factory + firmware completo |
| `tools/flash_factory.py` | Flasha solo la partizione dell'app factory |

---

## 8. Sistema di build

**Percorso:** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

Il sistema di build segue lo stesso schema di tutte le altre schede del progetto.

### 8.1 Punti di ingresso

| Script | Utilizzo CLI | Descrizione |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | Compila una singola variante |
| `build_one.py` | `python build_one.py --check` | Dry-run CMake (senza compilazione) |

### 8.2 Pipeline delle varianti

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["Build config dict\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"--clean flag?"}
    CLEAN -- Sì --> RM["clean_build_dir()\npulisci la directory dell'installer"]
    CLEAN -- No --> RES["generate_resources()\npartizione ui_resources"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` parte da `DEFAULT_OFF_CMAKE_ARGS` (tutte le funzionalità opzionali OFF) e abilita selettivamente i flag:

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

La funzione `check_variant()` esegue un passaggio di configurazione CMake (`run_cmake_check`) senza compilare — usata nella CI per verificare sdkconfig e la logica CMake senza una build completa.

---

## 9. Riferimento della configurazione

### 9.1 Costanti del display (`board_config.h`)

| Macro | Descrizione |
|---|---|
| `BOARD_NAME_STR` | Nome della scheda leggibile |
| `BOARD_VERSION_STR` | Stringa della versione della scheda |
| `DISPLAY_WIDTH_PX` | Risoluzione orizzontale |
| `DISPLAY_HEIGHT_PX` | Risoluzione verticale |
| `DISPLAY_BUFFER_LINES_NB` | Numero di scanline per buffer di disegno LVGL |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = alloca due buffer per la sovrapposizione DMA |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = byte-swap RGB565 prima della trasmissione SPI |
| `LVGL_TICK_PERIOD_MS` | Intervallo di tick LVGL in millisecondi |

### 9.2 Costanti touch

| Macro | Descrizione |
|---|---|
| `TOUCH_I2C_PORT_IDX` | Indice della periferica I2C |
| `TOUCH_I2C_SDA_PIN` | GPIO SDA |
| `TOUCH_I2C_SCL_PIN` | GPIO SCL |
| `TOUCH_I2C_FREQ_HZ` | Clock I2C (ad es. 400000) |
| `TOUCH_RST_PIN` | GPIO di reset GT911 |
| `TOUCH_IRQ_PIN` | GPIO di interrupt GT911 |
| `TOUCH_SWAP_XY_FLAG` | Specchia gli assi X/Y nella configurazione GT911 |
| `TOUCH_MIRROR_X_FLAG` | Inverte la coordinata X |
| `TOUCH_MIRROR_Y_FLAG` | Inverte la coordinata Y |

### 9.3 Protezioni delle funzionalità

| Definizione della funzionalità | Effetto quando è abilitata |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Compila il percorso di inizializzazione del display + LVGL |
| `ESP3D_TOUCH_FEATURE` | Compila l'inizializzazione GT911 + `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Compila la chiamata di configurazione del backlight |
| `ESP3D_SNAPSHOT_FEATURE` | Compila il blocco di cattura pixel in `lvgl_flush_cb` |

### 9.4 Driver GT911 (`touch_gt911_config_t`)

Vedi [touch_drivers](touch_drivers.md) per la documentazione completa dei campi.

Il BSP fornisce un'istanza di configurazione predefinita specifica della scheda in `touch_gt911_def.h`, referenziata come `touch_gt911_default_config`.

### 9.5 Driver SPI ST7796 (`spi_st7796_config_t`)

Vedi [display_drivers_spi](display_drivers_spi.md) per la documentazione completa dei campi.

Il BSP fornisce un'istanza di configurazione predefinita specifica della scheda in `disp_st7796_spi_def.h`, referenziata come `st7796_default_config`.

### 9.6 Driver del backlight (`backlight_config_t`)

Vedi [display_drivers_spi](display_drivers_spi.md) per la documentazione completa dei campi.

Il BSP fornisce un'istanza di configurazione predefinita specifica della scheda in `disp_backlight_def.h`, referenziata come `backlight_cfg`.

---

## 10. Integrazione con il livello applicativo

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["Hardware pronto"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() on Core 1"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\ntheme init, screen creation"]
```

Il task UI acquisisce `get_lvgl_lock()` attorno a ogni chiamata di `lv_task_handler()`. Qualsiasi codice sul Core 0 che deve chiamare le API di LVGL (ad es. observer dei valori) deve acquisire la stessa lock. Questo singolo mutex protegge l'intero grafo di chiamate di LVGL.

Riferimenti:
- `lvgl_system` — `esp3d_lvgl.cpp`, `lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`, gestione dello schermo, sistema dei temi
- [activity_manager](esp3d_activity_manager.md) — timeout di inattività, politica di wake-up

---

## 11. Moduli correlati

| Modulo | Documentazione | Relazione |
|---|---|---|
| Driver SPI ST7796 / ILI9341 | [display_drivers_spi](display_drivers_spi.md) | Driver hardware del display usato da questo BSP |
| Driver touch GT911 / FT5x06 / XPT2046 | [touch_drivers](touch_drivers.md) | Driver hardware touch usato da questo BSP |
| Driver del backlight | [display_drivers_spi](display_drivers_spi.md) | Controllo del backlight PWM/GPIO |
| Driver del bus I2C | [communication_bus_drivers](bus_drivers.md) | Bus I2C condiviso per GT911 |
| Activity manager | [activity_manager](esp3d_activity_manager.md) | Rilevamento di wake-up / inattività |
| Core LVGL | `lvgl_system` | Motore grafico integrato da questo BSP |
| Display LVGL | `lvgl_display` | Ciclo di vita di `lv_display_t` |
| Dispositivo di input LVGL | [input_device](physical_input.md) | `lv_indev_t` e callback di lettura |
| Sistema eventi LVGL | `lvgl_event_system` | `lv_event_register_id()` usato da `control_events_init()` |
| UI core / UIManager | [ui_core](ui_core.md) | Utilizza `get_lvgl_display()` e `get_lvgl_lock()` |
| BSP Pibot Pendant v1.0 | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | BSP di riferimento per display SPI con encoder + pulsanti |
| BSP ESP32 3248S035R | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | Scheda simile SPI + ST7796 con touch resistivo (XPT2046) |
| BSP ESP32S3 4827S043C | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | Scheda ESP32-S3 simile con display parallelo RGB e touch FT5x06 |
| Documentazione Factory | [docs/Factory](docs/Factory/) | Architettura dell'app Factory e bootloader OTA |
| Architettura dei driver del display | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Pattern dei driver per pannelli SPI vs RGB |

## a14: `lv_conf.h` per LVGL 9.6

`components/bsp/lv_conf.h` è stato rigenerato dal template di LVGL 9.6.0 (`Configuration file for v9.6.0`) e i file sdkconfig impostano `CONFIG_LV_CONF_SKIP=n` in modo che questo file venga effettivamente utilizzato (vedi [Board_Support_Packages.md](Board_Support_Packages.md)). I valori del progetto vengono mantenuti (`LV_MEM_SIZE` 48 KB, posizioni dei monitor), `LV_USE_COLOR_FILTER` è 0 (i filtri colore non vengono usati: il feedback alla pressione è uno stile locale più scuro, vedi [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` non è più impostato nel file: LVGL prende `CONFIG_LV_COLOR_DEPTH`, oppure 16 come valore predefinito.
