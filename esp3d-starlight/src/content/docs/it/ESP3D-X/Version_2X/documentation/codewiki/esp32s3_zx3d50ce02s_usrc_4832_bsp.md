---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — Pacchetto di supporto alla scheda"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — Pacchetto di supporto alla scheda

Il modulo `esp32s3_zx3d50ce02s_usrc_4832_bsp` è il pacchetto di supporto alla scheda (Board Support Package, BSP) del display **ZX3D50CE02S USRC 4832**, un pannello compatto basato su ESP32-S3 con un TFT da 480×320 pilotato tramite l'interfaccia parallela Intel 8080 (i80) e un controller touch capacitivo FT5x06. Fa parte della raccolta più ampia [Board Support Packages](Board_Support_Packages.md) e segue lo stesso design a livelli di tutti gli altri BSP di questo progetto.

---

## Indice

1. [Panoramica dell'hardware](#1-panoramica-dellhardware)
2. [Architettura del modulo](#2-architettura-del-modulo)
3. [Riferimento dei componenti](#3-riferimento-dei-componenti)
   - 3.1 [board_init.c — nucleo del BSP](#31-board_initc--nucleo-bsp)
   - 3.2 [control_event.h — tipo di evento di controllo](#32-control_eventh--tipo-di-evento-di-controllo)
   - 3.3 [control_types.c — registrazione degli eventi LVGL](#33-control_typesc--registrazione-degli-eventi-lvgl)
4. [Sequenza di inizializzazione](#4-sequenza-di-inizializzazione)
5. [Sottosistema display](#5-sottosistema-display)
6. [Sottosistema touch](#6-sottosistema-touch)
7. [Integrazione con LVGL](#7-integrazione-lvgl)
8. [Sistema di eventi di controllo](#8-sistema-di-eventi-di-controllo)
9. [Applicazione di fabbrica](#9-applicazione-di-fabbrica)
10. [Sistema di build e varianti](#10-sistema-di-build-e-varianti)
11. [Dipendenze](#11-dipendenze)
12. [Moduli correlati](#12-moduli-correlati)

---

## 1. Panoramica dell'hardware

| Caratteristica | Valore |
|---|---|
| SoC | ESP32-S3 |
| Controller del display | ST7796 |
| Bus del display | Intel 8080 (i80) parallelo a 16 bit |
| Risoluzione del display | 480 × 320 px (RGB565) |
| Controller touch | FT5x06 (multi-touch capacitivo) |
| Bus touch | I²C |
| Pulsanti fisici | Fino a 3 (GPIO, attivi a livello basso) |
| Encoder rotativo | Opzionale (decodificatore a quadratura PCNT) |
| Buzzer | Opzionale (GPIO) |
| Archiviazione | microSD (SPI) |

> **Nota:** i pin dell'encoder e del buzzer sono protetti: se `ENCODER_A_PIN`, `ENCODER_B_PIN` o `BUZZER_PIN` sono definiti come `GPIO_NUM_NC`, l'inizializzazione viene saltata silenziosamente. Questo rende il BSP portabile tra le sottovarianti di questa famiglia di pannelli senza modifiche al codice.

---

## 2. Architettura del modulo

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["Driver periferiche hardware"]
        ST7796I80["disp_st7796_i80\n(driver del pannello I80)"]
        FT5X06["touch_ft5x06\n(touch capacitivo)"]
        I2C["bus_i2c\n(bus I²C)"]
        BL["disp_backlight\n(retroilluminazione PWM)"]
    end

    subgraph LVGL_Layer["LVGL (Core 1)"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t (puntatore)"]
        LV_TIMER["lv_tick timer"]
    end

    subgraph App["Firmware principale"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"configura"| ST7796I80
    BI -->|"configura"| FT5X06
    BI -->|"tramite"| I2C
    BI -->|"opzionale"| BL
    BI -->|"crea"| LV_DISP
    BI -->|"crea"| LV_INDEV
    BI -->|"avvia"| LV_TIMER
    CT -->|"registra gli ID dopo lv_init()"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

Il BSP è l'unico proprietario di tutti gli handle hardware (pannello, touch, display LVGL, timer di tick). L'applicazione principale li recupera tramite tre funzioni accessor esposte da `board_init.h`:

| Accessor | Restituisce |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — guardia di mutua esclusione per tutte le chiamate API LVGL |
| `get_touch_indev()` | `lv_indev_t *` (protetto da `ESP3D_TOUCH_FEATURE`) |

---

## 3. Riferimento dei componenti

### 3.1 `board_init.c` — Nucleo BSP

**Percorso:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

Unica fonte di verità per l'avvio dell'hardware. Tutte le funzioni interne sono `static`; vengono esportate solo `board_init()`, `board_get_name()`, `board_get_version()` e i tre accessor.

#### API pubblica

| Simbolo | Firma | Descrizione |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Punto di ingresso principale. Chiama ogni sottoprocedura di inizializzazione in ordine. Restituisce `ESP_OK` in caso di successo; il primo fallimento interrompe l'esecuzione e propagazione del codice di errore. |
| `board_get_name` | `const char *board_get_name(void)` | Restituisce `BOARD_NAME_STR` da `board_config.h`. |
| `board_get_version` | `const char *board_get_version(void)` | Restituisce `BOARD_VERSION_STR` da `board_config.h`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Restituisce l'handle del display LVGL (NULL quando `ESP3D_DISPLAY_FEATURE` è disabilitato). |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Restituisce il puntatore al mutex dell'API LVGL. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Restituisce l'handle del dispositivo di input touch. |

#### Funzioni interne statiche

| Simbolo | Scopo |
|---|---|
| `i80_flush_ready_cb` | Callback nel contesto ISR registrata con `disp_st7796_i80_configure()`. Chiamata quando il trasferimento DMA I80 si completa; segnala a LVGL tramite `lv_display_flush_ready()`. |
| `lvgl_flush_cb` | Callback di flush LVGL. Facoltativamente acquisisce i dati dei pixel nel file snapshot (`ESP3D_SNAPSHOT_FEATURE`), scambia i byte dei dati RGB565 se `DISPLAY_SWAP_COLOR_FLAG` è impostato, quindi chiama `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback di polling del dispositivo di input LVGL (periodo di 10 ms). Legge `touch_ft5x06_data_t`, instrada gli eventi di risveglio tramite `activity_manager` e sopprime il primo touch di un nuovo ciclo di risveglio per prevenire l'attivazione accidentale dell'interfaccia. |
| `increase_lvgl_tick` | Callback periodica di `esp_timer`; chiama `lv_tick_inc(LVGL_TICK_PERIOD_MS)` per far avanzare la base temporale LVGL. |
| `init_touch_controller` | Inizializza il bus I²C tramite `bus_i2c_init()`, poi configura il FT5x06 tramite `touch_ft5x06_configure()`. |
| `init_lvgl` | Configurazione completa di LVGL: `lv_init()`, creazione del display, allocazione del buffer DMA (singolo o doppio, in base a `DISPLAY_USE_DOUBLE_BUFFER_FLAG`), callback di flush, timer di tick e registrazione del dispositivo di input touch. |

---

### 3.2 `control_event.h` — Tipo di evento di controllo

**Percorso:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

Definisce il payload trasportato da tutti gli eventi di controllo personalizzati LVGL distribuiti dai dispositivi di input fisici alle schermate dell'interfaccia.

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

Questa struttura è usata a livello di sistema ovunque lo stato di ingresso fisico debba essere inoltrato alle schermate LVGL. Vedi [UI_Framework_&_Screens](UI_Framework_and_Screens.md) per sapere come le schermate consumano questi eventi.

---

### 3.3 `control_types.c` — Registrazione degli eventi LVGL

**Percorso:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

Registra presso LVGL gli eventi personalizzati specifici della scheda e li espone come costanti globali `lv_event_code_t`.

| Variabile globale | Descrizione |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Generato quando un interruttore/pulsante fisico passa allo stato premuto. |
| `LV_EVENT_SWITCH_RELEASED` | Generato quando un interruttore/pulsante fisico viene rilasciato. |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Generato quando cambia il valore di un potenziometro analogico. |

**`control_events_init(void)`** deve essere chiamato **dopo** `lv_init()` (viene invocato alla fine di `board_init()`). Chiama `lv_event_register_id()` una volta per ogni evento e memorizza l'ID dinamico restituito.

> **Importante:** tutti e tre gli ID sono inizializzati a `LV_EVENT_ALL` all'avvio. Leggerli prima che `control_events_init()` venga eseguito produce risultati non corretti.

---

## 4. Sequenza di inizializzazione

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: panel_handle pronto

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: ID di evento personalizzati assegnati

    BI-->>App: ESP_OK
```

Il fallimento di un passaggio restituisce immediatamente l'errore — i passaggi successivi non vengono tentati, evitando uno stato hardware parziale.

---

## 5. Sottosistema display

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"snapshot facoltativo\nscrittura a blocchi"| SNAP["g_snapshot\n(I/O file)"]
    LVGL_CB -->|"byte-swap RGB565\n(DISPLAY_SWAP_COLOR_FLAG)"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["Pannello ST7796 i80"]
    PANEL -->|"ISR di completamento DMA"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### Costanti di configurazione principali (da `board_config.h`)

| Costante | Ruolo |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | Risoluzione logica passata a `lv_display_create` |
| `DISP_BUF_SIZE_BYTES` | Dimensione dell'allocazione del buffer DMA per buffer |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → allocazione di `buf2` per il double buffering |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → applica lo byte-swap RGB565 in-place prima dell'invio al pannello |
| `LVGL_TICK_PERIOD_MS` | Periodo del timer di tick (millisecondi) |

### Supporto snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` viene compilato, `lvgl_flush_cb` intercetta ogni flush e trasmette i dati dei pixel a un file aperto (`g_snapshot.file`) in chunk di 120 byte. Lo snapshot viene contrassegnato come completo quando `captured_pixels >= expected_pixels`. Gli errori di scrittura impostano `g_snapshot.error = true` e interrompono la cattura.

> Il limite di 120 byte per chunk è volutamente piccolo per restare entro i budget sicuri di stack e heap sull'ESP32-S3. Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per le indicazioni sulla frammentazione.

---

## 6. Sottosistema touch

```mermaid
graph TD
    TCB["touch_read_cb()\n[timer LVGL, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{Primo touch\ndel ciclo di risveglio?}
    WAKE -->|"Sì → sopprimi"| LV_DATA
    WAKE -->|"No → inoltra le coordinate"| LV_DATA
```

### Logica di soppressione del wake-up

La callback touch mantiene due flag `static bool`:

| Flag | Scopo |
|---|---|
| `last_pressed_state` | Traccia se un dito era appoggiato nel poll precedente |
| `touch_consumed_for_wakeup` | Impostato quando la prima pressione di un nuovo ciclo di wake-up viene consumata da `activity_process_event()` |

Un evento touch che sveglia il display **non** viene inoltrato a LVGL — viene inviato solo una pressione continua successiva o una nuova pressione dopo il rilascio. Questo impedisce l'attivazione accidentale dell'interfaccia quando l'utente si limita a svegliare lo schermo.

### Touch dell'app di fabbrica

L'applicazione di fabbrica usa la propria coppia leggera `touch_init()` / `touch_read()` (`Factory/main/touch.c`) che mappa linearmente le coordinate grezze FT5x06 sulle dimensioni dello schermo, senza la logica di wake-up:

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. Integrazione LVGL

```mermaid
graph TB
    subgraph Core1["FreeRTOS Core 1 - Task LVGL"]
        TICK["esp_timer ISR\nincrease_lvgl_tick()"]
        FLUSH["lv_display flush\nlvgl_flush_cb()"]
        INPUT["lv_indev poll 10ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["Motore LVGL"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"guards all lv_* calls\nfrom main app"| LV
```

### Strategia del buffer

| Modalità | Condizione | Descrizione |
|---|---|---|
| **Buffer singolo** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | Un buffer DMA; LVGL attende il completamento del flush prima di renderizzare il frame successivo |
| **Buffer doppio** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | Due buffer DMA; LVGL può renderizzare in `buf2` mentre `buf1` è in trasferimento |

Entrambi i buffer sono allocati dall'heap `MALLOC_CAP_DMA`. Il fallimento dell'allocazione restituisce immediatamente `ESP_ERR_NO_MEM` e interrompe `board_init`.

### Sicurezza dei thread in LVGL

Ogni codice esterno al task LVGL che chiama le API `lv_*` deve acquisire prima `lvgl_api_lock`. Il task principale dell'interfaccia (`tft_ui_task`) mantiene questo lock attorno a ogni chiamata di `lv_timer_handler()`. Consulta [UI_Framework_&_Screens](UI_Framework_and_Screens.md) per l'architettura dei task.

> ⚠️ **LVGL viene eseguito esclusivamente sul Core 1.** Non chiamare mai le funzioni `lv_*` dai task del Core 0 senza prima acquisire il lock.

---

## 8. Sistema di eventi di controllo

Il BSP registra tre eventi LVGL personalizzati per le periferiche fisiche che non hanno un tipo di input LVGL nativo:

```mermaid
graph LR
    subgraph Physical["Input fisici"]
        SW["Interruttore a leva"]
        POT["Potenziometro (ADC)"]
    end
    subgraph Events["Eventi LVGL personalizzati"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["Payload control_event_t"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"Callback del driver BSP"| EVT_SP
    SW -->|"Callback del driver BSP"| EVT_SR
    POT -->|"Callback del driver BSP"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id` (tipo `control_family_t`) consente alle schermate dell'interfaccia di instradare gli eventi verso il gestore corretto senza ispezionare il puntatore `indev` grezzo. Le schermate CNC — jog, stato, sonda — si iscrivono a questi eventi per reagire ai controlli fisici senza polling. Vedi [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

> **Nota sul potentiometro:** `LV_EVENT_POTENTIOMETER_CHANGED` viene registrato da questo BSP indipendentemente dal fatto che l'hardware sia presente o meno. La lettura ADC effettiva e la distribuzione degli eventi dipendono dagli hook driver facoltativi specifici della scheda.

---

## 9. Applicazione di fabbrica

L'applicazione di fabbrica associata si trova in `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` ed è un **progetto ESP-IDF autonomo** — non è collegato al firmware principale. Fornisce le funzionalità per la convalida hardware al primo avvio e per l'aggiornamento del firmware.

```mermaid
graph TD
    FM["app_main() - Factory"]

    subgraph Display["Display (ST7796 i80 - diretto, senza LVGL)"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n(ISR semaphore)"]
        GFX --> ST_I80
    end

    subgraph Input["Periferiche di input"]
        TCH["touch.c - FT5x06 (I²C, coordinate lineari)"]
        BTN["buttons.c - 3× GPIO attive a livello basso"]
        ENC["encoder.c - PCNT quadratura"]
        BUZ["buzzer.c - beep GPIO"]
    end

    subgraph Storage["Archiviazione"]
        SD["sdcard.c - montaggio/smontaggio SPI"]
    end

    subgraph Actions["Azioni del menu"]
        BOOT["action_boot_partition\n→ seleziona lo slot OTA"]
        UPD["action_sd_update\n→ flasha il firmware da SD"]
        RES["action_sd_update_res\n→ flasha ui_resources da SD"]
        SNAP["snapshot_take\n→ cattura lo schermo su SD"]
    end

    subgraph Tools["Strumenti Python lato host"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### Progettazione ISR del display di fabbrica

Il percorso di flush del display di fabbrica usa un semaforo binario invece della catena di callback LVGL. `st7796_i80_flush_ready_cb` è `IRAM_ATTR` e cede il controllo a un'attività con priorità superiore se ne è stata sbloccata una:

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

Questo è più semplice del percorso LVGL perché l'app di fabbrica non ha uno scheduler di attività LVGL con cui coordinarsi.

### Note hardware di input

| Periferica | Guardia di inizializzazione |
|---|---|
| Pulsanti | `pin_mask == 0` → salta la configurazione GPIO (nessun pin definito come `GPIO_NUM_NC`) |
| Encoder | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → salta la configurazione PCNT |
| Buzzer | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → salta la configurazione GPIO |

L'encoder usa il driver PCNT (Pulse Counter) di ESP-IDF in modalità quadratura con un filtro glitch da 1000 ns, in linea con la configurazione del firmware principale.

---

## 10. Sistema di build e varianti

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"argomenti cmake da"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"genera"| RES["partizione ui_resources"]
    BV -->|"esegue"| CMAKE["idf.py cmake build"]
    BV -->|"impacchetta"| KIT["ui_resources_kit/"]
    BV -->|"produce"| FMAP["Mappa del flash JSON + artefatti"]
```

### Script di build

| File | Funzione principale | Descrizione |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | Punto di ingresso CLI; analizza il flag `--clean` e invia l'elaborazione a `build_variant()` |
| `build_scripts/common.py` | `build_variant()` | Coordina l'intera pipeline: clean → generazione delle risorse → cmake → report delle dimensioni → pacchettizzazione degli artefatti |
| `build_scripts/common.py` | `check_variant()` | Convalida il nome della variante richiesta rispetto alle varianti note |
| `build_scripts/variants.py` | `make_variant_args()` | Parte da `DEFAULT_OFF_CMAKE_ARGS` (tutte le funzionalità disattivate) e abilita solo i flag passati come argomenti |

### Schema delle varianti

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

Ogni variante denominata corrisponde a una specifica combinazione di flag `CMAKE_OPTION` (tipo di trasporto, funzionalità dell'interfaccia web, destinazione del firmware CNC). I risultati della build vengono generati in una sottodirectory `build/<variant_name>/` dedicata a ogni variante. Consulta [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) per l'elenco completo delle varianti.

---

## 11. Dipendenze

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\npanel init · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot (extern, facoltativo)"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["Libreria LVGL\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### Dettaglio delle dipendenze dai driver periferici

| Driver | Utilizzato da | Scopo |
|---|---|---|
| `disp_st7796_i80` | `board_init`, `init_lvgl` | Configurazione del pannello I80 e recupero di `esp_lcd_panel_handle_t` |
| `touch_ft5x06` | `init_touch_controller`, `touch_read_cb` | Lettura touch capacitiva su I²C |
| `bus_i2c` | `init_touch_controller` | Inizializzazione del bus I²C condiviso |
| `disp_backlight` | `board_init` | Retroilluminazione controllata PWM (abilitata da `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `activity_manager` | `board_init`, `touch_read_cb` | Gestione del timeout dello schermo e degli eventi di risveglio |

Consulta [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) per la documentazione completa dell'API dei driver.

---

## 12. Moduli correlati

| Modulo | Relazione |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Collezione principale; definisce il pattern BSP comune condiviso da tutte le schede |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Fornisce tutti i driver hardware di basso livello utilizzati da questo BSP |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Utilizza `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` e gli eventi LVGL personalizzati |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`, `ESP3DX::begin()` che chiama `board_init()`, componente activity manager |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Il parente architetturale più vicino: utilizza anch'esso ST7796 su i80 con lo stesso pattern ISR `i80_flush_ready_cb` |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Applicazione factory standalone associata a questa scheda |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Automazione della build per tutte le varianti del firmware di questa scheda |

---

## a14: `lv_conf.h` per LVGL 9.6

`components/bsp/lv_conf.h` è stato rigenerato dal template di LVGL 9.6.0 (`Configuration file for v9.6.0`) e i file sdkconfig impostano `CONFIG_LV_CONF_SKIP=n`, quindi questo file viene effettivamente utilizzato (vedi [Board_Support_Packages.md](Board_Support_Packages.md)). I valori del progetto vengono mantenuti (`LV_MEM_SIZE` 48 KB, posizioni dei monitor), `LV_USE_COLOR_FILTER` è 0 (i filtri colore non vengono utilizzati: il feedback premuto è uno stile locale più scuro, vedi [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` non è più impostato nel file: LVGL prende `CONFIG_LV_COLOR_DEPTH`, oppure 16 come valore predefinito.
