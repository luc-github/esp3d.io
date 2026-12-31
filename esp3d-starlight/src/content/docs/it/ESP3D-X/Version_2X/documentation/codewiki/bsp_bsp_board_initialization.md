---
title: "Modulo di inizializzazione della scheda BSP"
---

# Modulo di inizializzazione della scheda BSP

## Panoramica

Il modulo `bsp_bsp_board_initialization` è il **livello di inizializzazione hardware specifico della scheda** per il secondo gruppo di schede supportate nel firmware della pulsantiera ESP32/ESP32-S3. Ogni variante di scheda in questo modulo fornisce un'implementazione concreta di `board_init.c` che avvia la sua combinazione specifica di controller del display, controller touch, input fisici e framework LVGL nella sequenza corretta.

Questo modulo è figlio del modulo più ampio [`bsp`](bsp.md) e funziona come il punto di integrazione di livello più basso tra i driver hardware e il sistema UI basato su LVGL. Gestisce il **timer di tick di LVGL**, la **pipeline di flush del display**, la **registrazione dei dispositivi di input** e la **patch PCLK opzionale per l'accesso al filesystem** per le schede con pannello RGB.

---

## Schede coperte

| Scheda | SoC | Display | Bus | Touch | Input extra |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | Parallelo RGB | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 (i80) | FT5x06 | Espanditore IO TCA9554 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 (i80) | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | WiFi+SD senza schermo |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | Pulsanti, Encoder, Interruttore a 4 posizioni, Potenziometro, Buzzer |

---

## Architettura

### Posizione del modulo nella gerarchia BSP

```mermaid
graph TD
    HAL["Livello_di_astrazione_hardware"]
    BSP["bsp (modulo genitore)"]
    THIS["bsp_bsp_board_initialization\n(questo modulo)"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### Come si inserisce nel firmware

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["Piattaforma Core\nESP3DX::begin()"]
    BOARD["board_init()\n(questo modulo)"]
    LVGL["Framework LVGL\ntft_ui_task - Core 1"]
    UI["Framework UI\nUIManager / Schermate"]
    HW["Driver hardware\ndisplay / touch / ingressi"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` viene chiamato nelle prime fasi della sequenza di avvio del sistema. Deve completarsi prima che `tft_ui_task` inizi a eseguire LVGL sul Core 1. Tutte le chiamate LVGL successive a quel punto devono essere protette dal mutex `lvgl_api_lock` restituito da `get_lvgl_lock()`.

---

## Relazioni tra i componenti per scheda

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - pannello RGB"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - ISR VSYNC"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|semaforo VSYNC| B1_FLUSH
        B1_FS -.->|limita il PCLK| B1_EK
    end

    subgraph spi_bzm ["esp32s3_bzm_tft35_gt911 - pannello SPI"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - ISR DMA"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA completato| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - pannello i80 + espansore IO"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - ISR i80"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|trasferimento completato| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + ingressi fisici completi"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - ISR DMA"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA completata| P_LVGL
    end
```

---

## Flussi di inizializzazione

### `board_init()` — Sequenza comune

```mermaid
flowchart TD
    START(["board_init() chiamata"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\nsolo hmi43v3"]
    DISP["Configurazione driver display\nspecifica della scheda"]
    TOUCH_INIT["init_touch_controller()\nif ESP3D_TOUCH_FEATURE"]
    PHYS["Inizializzazione ingressi fisici\nsolo pibot: pulsanti / encoder / switch / potenziometro / buzzer"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> I passaggi con sfondo beige sono condizionali ai flag di funzione a tempo di compilazione (`ESP3D_BRIGHTNESS_CONTROL_FEATURE`, `ESP3D_TOUCH_FEATURE`, `ESP3D_HARDWARE_BUTTONS_FEATURE`, ecc.). `fysetc_wifi_pro` salta tutti i passaggi relativi a display e input: il suo `board_init()` registra lo stato headless e restituisce immediatamente.

### `init_lvgl()` — Sequenza interna

```mermaid
flowchart TD
    START2(["Chiamata di init_lvgl()"])
    LVINIT["lv_init()"]
    GET_HANDLE["Ottieni handle del pannello/IO\ndal driver del display (getter specifico della scheda)"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nSPIRAM per RGB - DMA per SPI e i80"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\nincrease_lvgl_tick ogni LVGL_TICK_PERIOD_MS"]
    REG_CB["Registra la callback di completamento del driver\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event (specifiche della scheda)"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - se ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["Registra indev extra\npulsante / encoder / interruttore / potenziometro\nsolo pibot_pendant_v1_0"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## Pipeline di flush del display per tipo di bus

Ogni tipo di bus utilizza un meccanismo diverso per segnalare a LVGL che i dati del frame sono stati consumati dall'hardware.

### SPI — ILI9341 (pibot) e ST7796-SPI (bzm_tft35)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: Render completato → chiama flush_cb
    FLUSH->>FLUSH: Cattura dei pixel dello snapshot [se ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [se DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - DMA asincrono
    Note over DRV,ISR: Il trasferimento DMA viene eseguito in background
    DRV-->>ISR: on_color_trans_done viene generato
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Pianifica il rendering successivo
```

### Intel 8080 / i80 — RM68120 (hmi43v3) e ST7796-i80 (zx3d50)

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Bus i80
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: Render completato → chiama flush_cb
    FLUSH->>FLUSH: Cattura dei pixel dello snapshot [se ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [se DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: Trasferimento completato - registrato durante la configurazione
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Pianifica il rendering successivo
```

### RGB parallelo — EK9716 (8048s070c) — Senza tearing con VSYNC

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant DRV as Pannello RGB
    participant VSYNC as disp_on_vsync_event() [VSYNC ISR]

    Note over LVGL,VSYNC: Due semafori binari: sem_gui_ready e sem_vsync_end

    LVGL->>FLUSH: Render completato → chiama flush_cb
    FLUSH->>FLUSH: Cattura dei pixel dello snapshot [se ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [se DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY) - BLOCCA
    Note over DRV,VSYNC: Si attiva l'interrupt VSYNC hardware
    DRV-->>VSYNC: callback on_vsync
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: Pianifica il render successivo
```

> **Perché la sincronizzazione VSYNC?** I pannelli RGB eseguono continuamente lo scanout da un frame buffer condiviso in PSRAM. Senza questa sincronizzazione, la scrittura di nuovi dati pixel entra in concorrenza con lo scanout in corso e produce tearing visibile. I due semafori garantiscono che i dati dei pixel vengano scritti solo durante l'intervallo di blanking verticale. Consulta [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per il modello completo del driver RGB.

---

## Input touch e gestione del wake-up

Tutte le schede con touch implementano lo stesso **pattern di consumo del wake-up** in `touch_read_cb()`. Il primo evento touch dopo un timeout di inattività sveglia il display ma **non viene inoltrato all'interfaccia**, prevenendo attivazioni accidentali.

```mermaid
flowchart TD
    READ["Legge il driver del touch\nGT911 / FT5x06 / FT6336U"]
    PRESSED{is_pressed?}

    FIRST{Prima pressione?\nnon last_pressed_state}
    WAKE_CHK["activity_process_event()\nrestituisce false = il sistema era inattivo"]
    CONSUME["touch_consumed_for_wakeup = true\nSegnala: STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\nSegnala: STATE_PRESSED in x,y"]

    STILL_HELD{Ancora premuto\ne non consumato?}
    HOLD_PRESS["Segnala: STATE_PRESSED"]
    HOLD_REL["Segnala: STATE_RELEASED"]

    WAS_PRESS{Era stato\nprecedentemente premuto?}
    IGNORE_REL["Azzera il flag consumato\nIgnora il rilascio (ciclo di risveglio)"]
    NORM_REL["activity_process_event()\nSegnala: STATE_RELEASED"]
    IDLE["Segnala: STATE_RELEASED"]

    READ --> PRESSED
    PRESSED -->|sì| FIRST
    PRESSED -->|no| WAS_PRESS

    FIRST -->|sì - transizione| WAKE_CHK
    WAKE_CHK -->|era inattivo| CONSUME
    WAKE_CHK -->|era attivo| NORM_PRESS

    FIRST -->|no - ancora premuto| STILL_HELD
    STILL_HELD -->|non consumato| HOLD_PRESS
    STILL_HELD -->|consumato| HOLD_REL

    WAS_PRESS -->|sì - transizione di rilascio| IGNORE_REL
    IGNORE_REL -->|era stato consumato| IGNORE_REL
    IGNORE_REL -->|era normale| NORM_REL
    WAS_PRESS -->|no| IDLE
```

La funzione `activity_process_event()` è fornita dal componente `activity_manager`. Consulta [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) per la struttura `control_event_t` e la registrazione degli eventi.

---

## Callback di input fisici (solo PiBot Pendant v1.0)

La scheda `pibot_pendant_v1_0` è la variante con il maggior numero di input. Registra cinque dispositivi di input LVGL oltre al touch, tutti che inviano eventi personalizzati alla schermata LVGL attiva.

### Mappa dei dispositivi di input

```mermaid
graph LR
    subgraph indevs ["Dispositivi di input LVGL - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\ntimer: polling 10 ms"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 pulsanti fisici"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\nbasato su PCNT"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\nrotativo a 4 posizioni"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC 12-bit"]
    end

    FT6["driver FT6336U"] --> TD
    PHY_BTN["driver phy_buttons"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["driver phy_switch"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|eventi personalizzati sulla schermata attiva| SCR["lv_screen_active()"]
```

Gli eventi dei pulsanti e degli interruttori portano un payload `control_event_t` con `family_id` (BUTTONS / ENCODER / SWITCH / POTENTIOMETER), `btn_id` e `steps`. Gli eventi dell'encoder vengono inviati come `LV_EVENT_KEY` con `LV_KEY_LEFT` / `LV_KEY_RIGHT`. Gli eventi del potenziometro usano `LV_EVENT_POTENTIOMETER_CHANGED` con `steps` = valore mappato 0–100.

### Logica di velocità adattiva dell'encoder

La callback dell'encoder implementa una limitazione della frequenza su più livelli per evitare l'inondazione di eventi LVGL restando reattiva a una rotazione rapida:

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"clicks == 0?"}
    SKIP["data->state = RELEASED - return"]
    WAKE2{"activity_process_event() restituisce false?"}
    CONSUME2["Consume per il risveglio - return"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"soglia di time_since_last"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["molto veloce\nmin_interval = 10 ms"]
    GATE{"time_since_last ≥ min_interval?"}
    EMIT["Invia LV_EVENT_KEY per click\nmax 5 eventi per chiamata\nstep = ±1, key = LEFT o RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|sì| SKIP
    NO_CHG -->|no| WAKE2
    WAKE2 -->|in sonno| CONSUME2
    WAKE2 -->|attivo| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|troppo presto| SKIP
    GATE -->|pronto| EMIT
```

### Logica della soglia adattiva del potenziometro

La callback del potenziometro usa una soglia adattiva per distinguere il movimento reale dell'utente dal rumore dell'ADC, in particolare dopo un periodo di inattività:

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{tempo dall'ultima attività\nreale > INACTIVITY_THRESHOLD?}
    TH_WAKE["soglia = POT_WAKE_THRESHOLD_MAPPED\nalta - filtra il rumore dopo l'inattività"]
    DIR_CHG2{Direzione\ncambiata?}
    TH_DIR["soglia = 1\nultrasensibile in caso di inversione di direzione"]
    DESCEND{delta < 0?}
    TH_DESC["soglia = 2\npiù sensibile in discesa"]
    TH_NORM["soglia = 3\nnormale in salita"]
    GATE2{"abs(delta) ≥ soglia?"}
    EMIT2["Aggiorna last_activity_time\nactivity_process_event()\nInvia LV_EVENT_POTENTIOMETER_CHANGED\nsteps = mapped_value (0-100)"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|sì| TH_WAKE
    INACT -->|no| DIR_CHG2
    DIR_CHG2 -->|sì| TH_DIR
    DIR_CHG2 -->|no| DESCEND
    DESCEND -->|sì| TH_DESC
    DESCEND -->|no| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|sì| EMIT2
    GATE2 -->|no| IDLE2
```

---

## Patch PCLK per l'accesso al filesystem (schede RGB)

Sulle schede che usano un pannello parallelo RGB (`esp32s3_8048s070c` e simili), il clock dei pixel del display e il bus SPI/SDIO per l'accesso alla scheda SD competono per il bus PSRAM dell'ESP32-S3. L'accesso simultaneo causa contesa della larghezza di banda e una potenziale corruzione dei dati.

La coppia `bsp_accessFs()` / `bsp_releaseFs()` (inclusa nella compilazione quando `ESP3D_PATCH_FS_ACCESS_RELEASE` è definito) riduce temporaneamente il clock dei pixel del display prima di qualsiasi accesso al filesystem e lo ripristina successivamente:

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as Driver del pannello RGB

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: Lettura/scrittura SD o flash
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

Il ritardo dopo ogni modifica del PCLK consente al pannello RGB di stabilizzarsi. Entrambe le funzioni verificano che l'handle `disp_panel` non sia NULL e restituiscono immediatamente `ESP_OK` se il display non è stato inizializzato.

Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) (§ Serial CNC + WiFi remote — guida operativa sulla frammentazione) per un'analisi completa della contesa del bus PSRAM.

---

## Integrazione della funzionalità Snapshot

Tutte le schede con supporto per il display includono condizionalmente la logica di cattura dei pixel all'interno di `lvgl_flush_cb()` quando `ESP3D_SNAPSHOT_FEATURE` è abilitato. Durante una cattura la callback di flush:

1. Verifica `g_snapshot.ongoing` (impostato dal trigger dello snapshot).
2. Acquisisce `g_snapshot.mutex` con un tentativo **non bloccante** (`xSemaphoreTake(..., 0)`).
3. Scrive i dati dei pixel da `px_map` in `g_snapshot.file` in **chunk di 120 byte**, dimensionati per rientrare nello stack limitato e nell'heap frammentato dell'ESP32.
4. Incrementa `g_snapshot.captured_pixels`; azzera `g_snapshot.ongoing` quando `captured_pixels >= expected_pixels`.
5. Rilascia il mutex, quindi prosegue con il normale percorso di flush del display.

Questo avviene **all'interno della callback di flush di LVGL sul Core 1** e non deve bloccarsi sul mutex. Se il mutex è detenuto da un altro task (ad esempio la sequenza di chiusura dello snapshot), il flush semplicemente salta la scrittura per quel frame. Vedi `esp3d_snapshot.h` nel modulo [`display_core`](ui_core.md) per la struttura `g_snapshot`.

---

## API pubblica

Il file `board_init.c` di ogni scheda esporta i seguenti simboli tramite `board_init.h`:

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `board_init()` | `esp_err_t` | Inizializzazione completa dell'hardware e di LVGL. Deve completarsi prima dell'avvio di `tft_ui_task`. |
| `board_get_name()` | `const char *` | Nome della scheda leggibile da `BOARD_NAME_STR`. |
| `board_get_version()` | `const char *` | Stringa della versione della scheda da `BOARD_VERSION_STR`. |
| `get_lvgl_display()` | `lv_display_t *` | Handle del display LVGL. Restituisce `NULL` quando la funzionalità display è disabilitata. |
| `get_lvgl_lock()` | `_lock_t *` | Mutex delle API LVGL. Deve essere detenuto da qualsiasi chiamante di API LVGL non sul Core 1. |
| `get_touch_indev()` | `lv_indev_t *` | Dispositivo di input touch (`ESP3D_TOUCH_FEATURE`). |
| `get_button_indev()` | `lv_indev_t *` | Dispositivo di input a pulsanti — solo pibot (`ESP3D_HARDWARE_BUTTONS_FEATURE`). |
| `get_encoder_indev()` | `lv_indev_t *` | Dispositivo di input encoder — solo pibot (`ESP3D_HARDWARE_ENCODER_FEATURE`). |
| `get_switch_indev()` | `lv_indev_t *` | Dispositivo a switch a 4 posizioni — solo pibot (`ESP3D_HARDWARE_SWITCH_FEATURE`). |
| `get_potentiometer_indev()` | `lv_indev_t *` | Dispositivo potenziometro — solo pibot (`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`). |
| `bsp_accessFs()` | `esp_err_t` | Riduce il PCLK del display prima dell'accesso al FS — schede RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |
| `bsp_releaseFs()` | `esp_err_t` | Ripristina il PCLK del display dopo l'accesso al FS — schede RGB (`ESP3D_PATCH_FS_ACCESS_RELEASE`). |

---

## Riferimento dei flag di funzionalità

| Flag | Effetto su board_init |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Condiziona l'intero percorso di inizializzazione di display + LVGL. |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Abilita la configurazione della retroilluminazione e le chiamate iniziali di spegnimento/ripristino. |
| `ESP3D_TOUCH_FEATURE` | Abilita l'inizializzazione del driver touch e la registrazione LVGL di `touch_indev`. |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | Abilita il driver GPIO a 3 pulsanti e `button_indev`. |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Abilita l'encoder rotativo basato su PCNT e `encoder_indev`. |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Abilita il driver dello switch a 4 posizioni e `switch_indev`. |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Abilita il driver del potenziometro ADC e `potentiometer_indev`. |
| `ESP3D_BUZZER_FEATURE` | Abilita l'inizializzazione del driver PWM del buzzer. |
| `ESP3D_SNAPSHOT_FEATURE` | Compila il percorso di cattura dei pixel all'interno di `lvgl_flush_cb()`. |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Compila la riduzione del PCLK in `bsp_accessFs()` / `bsp_releaseFs()`. |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloca un secondo buffer di disegno (`lvgl_buf2`) insieme a `lvgl_buf1`. |
| `DISPLAY_SWAP_COLOR_FLAG` | Chiama `lv_draw_sw_rgb565_swap()` nella callback di flush prima dell'invio dei pixel. |

---

## Strategia di allocazione della memoria

Le allocazioni dei buffer di disegno seguono rigorosamente i vincoli di memoria dell'ESP32. Il flag di capacità deve corrispondere a quanto richiesto dal motore DMA del display:

| Tipo di bus | Schede | Limite di allocazione | Motivazione |
|---|---|---|---|
| Parallelo RGB | 8048s070c | `MALLOC_CAP_SPIRAM` | Buffer troppo grande per la RAM interna; il motore RGB legge direttamente dalla PSRAM |
| SPI | bzm_tft35, pibot | `MALLOC_CAP_DMA` | Il motore DMA SPI richiede SRAM interna con supporto DMA |
| Intel 8080 (i80) | hmi43v3, zx3d50 | `MALLOC_CAP_DMA` | Il motore DMA i80 richiede SRAM interna con supporto DMA |

In caso di fallimento dell'allocazione, `board_init()` restituisce immediatamente `ESP_ERR_NO_MEM`. Non è previsto alcun fallback: il fallimento dell'allocazione del buffer del display è considerato non recuperabile. Se la modalità a doppio buffer è abilitata e la seconda allocazione fallisce, il primo buffer viene liberato prima del ritorno.

Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per l'analisi della frammentazione dell'heap e le indicazioni sul dimensionamento dei buffer.

---

## Vincoli di threading di LVGL

> ⚠️ **Critico:** LVGL è single-threaded ed esegue esclusivamente sul **Core 1** all'interno di `tft_ui_task`. Vedi [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

Le seguenti regole si applicano a tutte le callback registrate da questo modulo:

- **`touch_read_cb`, `button_read_cb`, `encoder_read_cb`, `switch_read_cb`, `potentiometer_read_cb`** — chiamate dal task LVGL sul Core 1. Non devono bloccarsi. I calcoli pesanti o le transazioni I2C/SPI devono essere delegati.
- **`increase_lvgl_tick`** — chiamata da un task timer ESP ad alta priorità. Chiama solo `lv_tick_inc()`, documentato come sicuro per le ISR.
- **`notify_lvgl_flush_ready`** (ISR DMA SPI), **`i80_flush_ready_cb`** (ISR i80), **`disp_on_vsync_event`** (ISR VSYNC) — chiamate dal contesto ISR. Possono chiamare solo funzioni sicure per le ISR: `lv_display_flush_ready()` o le varianti FreeRTOS `FromISR`. Non chiamare mai le API LVGL standard da queste callback.
- Qualsiasi task **diverso dal Core 1** che deve chiamare API LVGL (ad esempio per attivare un aggiornamento della schermata) deve acquisire il mutex restituito da `get_lvgl_lock()` prima di farlo e rilasciarlo subito dopo.

---

## Moduli e documentazione correlati

| Riferimento | Descrizione |
|---|---|
| [`bsp.md`](bsp.md) | Modulo BSP principale — schede di primo livello (esp32_2432s028r, esp32_3248s035*, esp32s3_4827s043c, esp32s3_8048s043/050/touch_lcd_7) |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | Definizione di `control_event_t` e `control_events_init()` — tipi di evento LVGL personalizzati |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Driver dei pannelli SPI ILI9341 e ST7796 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Driver del bus parallelo RM68120 e ST7796-i80 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Driver del pannello parallelo RGB EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Driver touch GT911, FT5x06, FT6336U |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Driver phy_buttons, phy_encoder, phy_switch, phy_potentiometer |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Inizializzazione del bus I2C e software-SPI |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Driver degli espansori IO TCA9554 e CH422G |
| [`bsp_buzzer.md`](bsp_buzzer.md) | Driver PWM del buzzer |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`, task UI LVGL (`tft_ui_task`), UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura dei driver SPI vs RGB, calcoli di rotazione, semantica del PCLK |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Modello di threading di LVGL sul Core 1, ciclo di vita delle schermate |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Frammentazione dell'heap, contesa del bus PSRAM, guida operativa al dimensionamento dei buffer |
