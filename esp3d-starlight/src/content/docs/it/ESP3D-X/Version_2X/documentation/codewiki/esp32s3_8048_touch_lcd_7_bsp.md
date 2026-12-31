---
title: "ESP32S3 8048 Touch LCD 7 — Pacchetto di supporto della scheda (BSP)"
---

# ESP32S3 8048 Touch LCD 7 — Pacchetto di supporto della scheda (BSP)

Il modulo `esp32s3_8048_touch_lcd_7_bsp` è il livello di astrazione hardware della scheda **ESP32-S3 8048 Touch LCD 7"** — una scheda display da 7 pollici 800 × 480 con touch capacitivo, gestita da un controller compatibile ST7262 tramite un'interfaccia parallela RGB a 16 bit. Inizializza ogni periferica hardware richiesta dal firmware della pulsantiera, collega LVGL al pannello RGB e al controller touch GT911, gestisce l'expander IO CH422G su I²C che fornisce la linea di chip select della scheda SD, implementa una patch di riduzione del pixel clock per un accesso sicuro al filesystem e registra eventi di controllo personalizzati specifici della scheda, utilizzati dal livello dell'interfaccia utente.

Questa scheda si distingue dalle sue sorelle da 4,3 e 5 pollici per il **pannello display da 7 pollici**, l'**expander IO CH422G per il routing del CS della scheda SD** (nessun GPIO diretto disponibile) e il bus I²C condiviso che trasporta sia il traffico del touch sia quello dell'expander. Il modulo della scheda principale è documentato in [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md).

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Specifiche hardware](#2-specifiche-hardware)
3. [Architettura](#3-architettura)
4. [Analisi dei componenti](#4-analisi-dei-componenti)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [Header di configurazione](#44-header-di-configurazione)
5. [Flusso di inizializzazione](#5-flusso-di-inizializzazione)
6. [Sottosistema display](#6-sottosistema-display)
   - [Pipeline parallela RGB](#61-pipeline-parallela-rgb)
   - [Sincronizzazione VSYNC](#62-sincronizzazione-vsync)
   - [Buffer di disegno LVGL](#63-buffer-di-disegno-lvgl)
   - [Supporto snapshot](#64-supporto-snapshot)
7. [Sottosistema touch](#7-sottosistema-touch)
   - [Configurazione GT911](#71-configurazione-gt911)
   - [Callback touch e activity manager](#72-callback-touch-e-activity-manager)
8. [Integrazione della scheda SD e dell'expander IO](#8-integrazione-della-scheda-sd-e-dellexpander-io)
9. [Patch del pixel clock per l'accesso al filesystem](#9-patch-del-pixel-clock-per-laccesso-al-filesystem)
10. [Eventi di controllo personalizzati](#10-eventi-di-controllo-personalizzati)
11. [API pubblica](#11-api-pubblica)
12. [Flag di funzionalità a tempo di compilazione](#12-flag-di-funzionalità-a-tempo-di-compilazione)
13. [Modelli fratelli e riferimenti](#13-moduli-fratelli-e-riferimenti)

---

## 1. Panoramica del modulo

| Voce | Valore |
|------|-------|
| **Nome della scheda** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **Display** | ST7262, parallelo RGB565 a 16 bit, 800 × 480 px, 7 pollici |
| **Touch** | Goodix GT911, capacitivo, I²C |
| **Expander IO** | CH422G (I²C, bus condiviso con il touch) — CS della scheda SD |
| **Archiviazione** | Scheda SD tramite SPI2_HOST, CS attivato attraverso CH422G EXIO3 |
| **Controlli fisici** | Nessuno (encoder, pulsanti, interruttore e potenziometro sono NC) |
| **Directory sorgente** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **File sorgente principali** | `board_init.c`, `control_types.c` |
| **Header principali** | `board_init.h`, `board_config.h`, `control_event.h`, `control_types.h`, `tasks_def.h`, `disp_st7262_def.h`, `touch_gt911_def.h`, `disp_backlight_def.h` |

Il BSP è l'**unico** punto del firmware in cui risiedono i dettagli di I/O hardware relativi a questa scheda. Il resto del firmware (interfaccia utente, host GCode, trasporti di comunicazione) è indipendente dall'hardware e raggiunge la scheda esclusivamente tramite l'API pubblica esposta da `board_init.h` e dai handle LVGL restituiti da questo modulo.

---

## 2. Specifiche hardware

### Display

| Parametro | Valore |
|-----------|-------|
| Controller | ST7262 (parallelo RGB) |
| Interfaccia | Parallelo RGB565 a 16 bit (no SPI) |
| Dimensione fisica | 7 pollici |
| Risoluzione | 800 × 480 px |
| Pixel clock (normale) | `DISPLAY_PCLK_FREQ_HZ` (definito in `board_config.h`) |
| Pixel clock (accesso FS) | `DISPLAY_PATCH_FS_FREQ_HZ` (ridotto per la sicurezza di SD/flash) |
| Formato colore | RGB565 |
| Scambio di byte | Controllato da `DISPLAY_SWAP_COLOR_FLAG` |
| Posizione del frame buffer | PSRAM (`fb_in_psram = true`) |
| Buffer di disegno LVGL | Singolo o doppio, allocato in SPIRAM (`MALLOC_CAP_SPIRAM`) |
| Modalità di rendering LVGL | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### Retroilluminazione

| Parametro | Valore |
|-----------|-------|
| Controllo | PWM (LEDC) |
| Livello predefinito | `BACKLIGHT_DEFAULT_LEVEL_PCT` (definito in `board_config.h`) |

### Controller touch

| Parametro | Valore |
|-----------|-------|
| Controller | GT911 (capacitivo) |
| Interfaccia | I²C |
| Bus condiviso | Sì — lo stesso bus I²C dell'expander CH422G |
| Intervallo di lettura | 10 ms (periodo del timer indev di LVGL) |
| Mappatura delle coordinate | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### Expander IO (CH422G)

| Parametro | Valore |
|-----------|-------|
| Interfaccia | I²C (condivisa con GT911) |
| Scopo | Esegue il routing del CS della scheda SD (EXIO3) — nessun GPIO diretto disponibile |
| Uscita iniziale | `0x2E & ~(1<<3)` = `0x26` — EXIO3 LOW, CS attivato |
| Commutazione del CS necessaria | No — SPI2_HOST serve solo la scheda SD |

### Scheda SD

| Parametro | Valore |
|-----------|-------|
| Host SPI | SPI2_HOST |
| Segnale CS | CH422G EXIO3 (attivo basso, attivato una volta all'inizializzazione) |
| CLK / MOSI / MISO | GPIO diretti (definiti in `board_config.h`) |

### Controlli fisici

Tutti i GPIO dei controlli fisici sono impostati su `GPIO_NUM_NC`. Su questa scheda non sono presenti pulsanti fisici, encoder, interruttori, buzzer o potenziometri. Il framework degli eventi di controllo viene mantenuto in modo che i livelli superiori dell'interfaccia utente (condivisi tra tutte le schede) compilino e funzionino senza modifiche.

---

## 3. Architettura

### Relazioni ad alto livello tra i moduli

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["Hardware_Peripheral_Drivers"]
        D_ST["disp_st7262\n(driver del pannello RGB)"]
        D_BL["disp_backlight\n(retroilluminazione PWM)"]
        T_GT["touch_gt911\n(touch I2C)"]
        B_I2C["bus_i2c\n(bus I2C condiviso)"]
        IO_CH["io_ch422g\n(espansore I/O I2C)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["driver I2C"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["Core_Platform"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot (facoltativo)"]
    end

    subgraph UI["UI_Framework"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|configura| D_ST
    BI -->|configura| D_BL
    BI -->|utilizza| B_I2C
    BI -->|configura| IO_CH
    BI -->|configura| T_GT
    BI -->|registra la callback VSYNC| LCD
    BI -->|crea il timer dei tick| TIMER
    BI -->|alloca i buffer da| SPIRAM
    BI -->|chiama| AM
    BI -->|log tramite| LOG
    BI -->|hook di snapshot in flush| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|crea lv_display_t| LVGL
    BI -->|crea lv_indev_t| LVGL
    CT -->|registra eventi personalizzati| LVGL
    UIManager -->|acquisite il lock, chiama lv_timer_handler| LVGL
    UIManager -->|chiama board_init| BI
```

### Flusso interno dei dati BSP

```mermaid
graph LR
    subgraph ISR["Contesto ISR (VSYNC)"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["Task LVGL - Core 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "Take sem_gui_ready\nGive sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "Rilasciare sem_gui_ready" --> SEM_GUI
    FLUSH -- "Attendere sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[DMA del pannello RGB]
    TICK -- "lv_tick_inc ogni LVGL_TICK_PERIOD_MS" --> LVGL_CORE[timer principale di LVGL]
    TOUCH -- "touch_gt911_read" --> GT911[driver GT911]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. Analisi dei componenti

### 4.1 `board_init.c`

Il file sorgente di inizializzazione centrale. Contiene tutte le variabili di stato interne e tutte le funzioni callback necessarie per far funzionare LVGL su questa scheda.

#### Stato a livello di modulo

| Variabile | Tipo | Scopo |
|----------|------|---------|
| `lvgl_api_lock` | `_lock_t` | Mutex che protegge le chiamate API LVGL dall'accesso concorrente |
| `lvgl_display` | `lv_display_t *` | Handle del display LVGL |
| `lvgl_buf1` | `lv_color16_t *` | Buffer di disegno LVGL primario (SPIRAM) |
| `lvgl_buf2` | `lv_color16_t *` | Buffer di disegno secondario (SPIRAM, solo modalità double-buffer) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Timer periodico che genera `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Handle del dispositivo di input LVGL per il GT911 |
| `disp_panel` | `esp_lcd_panel_handle_t` | Handle del pannello ESP-LCD RGB |
| `sem_vsync_end` | `SemaphoreHandle_t` | Semafono binario: la ISR VSYNC sblocca la pipeline di flush |
| `sem_gui_ready` | `SemaphoreHandle_t` | Semafono binario: il flush segnala la disponibilità alla ISR VSYNC |

#### Funzioni

| Funzione | Ambito | Descrizione |
|----------|-------|-------------|
| `board_init()` | Pubblico | Entry point di primo livello: inizializza activity manager, retroilluminazione, ST7262, bus I²C, CH422G, GT911, LVGL ed eventi di controllo |
| `init_lvgl()` | Statico | Crea il display LVGL, alloca i buffer di disegno in SPIRAM, registra la callback di flush, avvia il timer di tick e crea l'`indev` touch |
| `init_touch_controller()` | Statico | Inizializza il bus I²C condiviso, configura facoltativamente il CH422G (SD CS), poi configura il GT911 |
| `lvgl_flush_cb()` | Statico | Callback di flush LVGL: scrittura facoltativa dello snapshot → scambio dei colori → sincronizzazione VSYNC → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | Statico (ISR) | ISR VSYNC del pannello RGB — si sincronizza con `lvgl_flush_cb` tramite la coppia di semafoni |
| `touch_read_cb()` | Statico | Callback di lettura `indev` LVGL — legge il GT911, mappa le coordinate, gestisce la soppressione del touch di risveglio |
| `increase_lvgl_tick()` | Statico | Callback `esp_timer` — chiama `lv_tick_inc(LVGL_TICK_PERIOD_MS)` |
| `bsp_accessFs()` | Pubblico (condizionale) | Riduce il clock dei pixel a `DISPLAY_PATCH_FS_FREQ_HZ` prima dell'I/O su flash/SD |
| `bsp_releaseFs()` | Pubblico (condizionale) | Ripristina il clock dei pixel a `DISPLAY_PCLK_FREQ_HZ` dopo l'I/O su flash/SD |
| `get_lvgl_display()` | Pubblico | Restituisce l'handle `lvgl_display` per l'uso da parte di `ESP3DXUi` |
| `get_lvgl_lock()` | Pubblico | Restituisce `&lvgl_api_lock` per l'accesso LVGL thread-safe |
| `get_touch_indev()` | Pubblico | Restituisce l'handle `touch_indev` |
| `board_get_name()` | Pubblico | Restituisce la stringa con il nome della scheda (`BOARD_NAME_STR`) |
| `board_get_version()` | Pubblico | Restituisce la stringa con la versione della scheda (`BOARD_VERSION_STR`) |

### 4.2 `control_event.h`

Definisce la struttura `control_event_t`: il payload comune distribuito tramite il sistema di eventi LVGL per tutti gli eventi di input hardware.

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

Poiché tutti i GPIO di controllo fisici su questa scheda sono `GPIO_NUM_NC`, gli eventi `control_event_t` per `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_ENCODER` e `CONTROL_FAMILY_POTENTIOMETER` vengono generati solo dai controlli virtuali emulati nel livello superiore dell'interfaccia web.

### 4.3 `control_types.c`

Dichiara e registra tre codici di evento LVGL personalizzati oltre a quelli integrati. A questi vengono assegnati ID reali da `lv_event_register_id()` all'interno di `control_events_init()`, che `board_init()` chiama alla fine della sua sequenza, dopo che `lv_init()` è stato eseguito.

| Evento | Scopo |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Interruttore fisico a 4 posizioni spostato in una nuova posizione |
| `LV_EVENT_SWITCH_RELEASED` | Interruttore fisico a 4 posizioni rilasciato |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Valore del potenziometro analogico modificato |

Tutti e tre sono inizializzati al sentinel `LV_EVENT_ALL` e ricevono ID validi solo dopo l'esecuzione di `control_events_init()`. Il codice che invia o riceve questi eventi non deve essere chiamato prima che `board_init()` abbia completato.

### 4.4 Header di configurazione

Tutte le costanti hardware sono separate in header dedicati `*_def.h` così che `board_init.c` rimanga libero da numeri magici.

| Header | Contenuto |
|--------|---------|
| `board_config.h` | Tutte le assegnazioni GPIO, le frequenze del clock dei pixel, la risoluzione del display, i pin I²C e la frequenza, i pin SD — la pin-map autorevole unica per questa scheda |
| `tasks_def.h` | Dimensioni dello stack dei task FreeRTOS, affinità dei core, priorità, `LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | `disp_st7262_config_t` completo collegato da `board_config.h`, inclusi i parametri di timing RGB |
| `touch_gt911_def.h` | `touch_gt911_config_t` completo collegato da `board_config.h`, inclusi i flag di swap/mirror degli assi |
| `disp_backlight_def.h` | `backlight_config_t` collegato da `board_config.h`, timer/canale/frequenza/risoluzione PWM |

---

## 5. Flusso di inizializzazione

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as backlight
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← schermo spento durante l'inizializzazione

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: handle disp_panel

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 LOW: CS SD attivo
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: Registra la callback disp_on_vsync_event
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb, periodo 10 ms
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← schermo acceso
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: ID evento registrati
    BSP-->>App: ESP_OK
```

---

## 6. Sottosistema display

### 6.1 Pipeline parallela RGB

Il pannello ST7262 è controllato tramite l'interfaccia parallela RGB dell'ESP32-S3. A differenza dei pannelli SPI, in cui la trasmissione dei pixel è controllata completamente dal software, il motore DMA RGB invia continuativamente i dati dei pixel da un framebuffer. La pipeline BSP da LVGL al pannello è:

```mermaid
flowchart TD
    A["LVGL renders partial area\n(Core 1 - LVGL task)"]
    B["lvgl_flush_cb() invoked\nwith area rect + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE?"}
    D["Write pixels to snapshot file\n(120-byte chunks via fwrite)"]
    E{"DISPLAY_SWAP_COLOR_FLAG?"}
    F["lv_draw_sw_rgb565_swap()\nswap R/B byte order in-place"]
    G["xSemaphoreGive(sem_gui_ready)\nsignal readiness to VSYNC ISR"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\nblock until VSYNC fires"]
    I["esp_lcd_panel_draw_bitmap()\npush buffer to panel DMA"]
    J["lv_display_flush_ready()\nnotify LVGL - render next area"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- sì --> D --> E
    C -- no  --> E
    E -- sì --> F --> G
    E -- no  --> G
    G --> H
    K -.->|si sblocca al confine VSYNC sicuro| H
    H --> I --> J
```

### 6.2 Sincronizzazione VSYNC

I pannelli RGB su ESP32-S3 trasmettono i dati dei pixel da un singolo frame buffer condiviso. Se LVGL scrive nuovi pixel mentre una scanline viene inviata, il tearing è visibile. Il BSP evita questo problema con una coppia di semafori binari:

| Semaforo | Direzione | Ruolo |
|-----------|-----------|------|
| `sem_gui_ready` | flush → ISR | Segnala che il buffer LVGL contiene nuovi dati pronti per il trasferimento DMA |
| `sem_vsync_end` | ISR → flush | Segnala che la finestra di blanking VSYNC si è aperta — trasferimento sicuro |

`lvgl_flush_cb` rilascia `sem_gui_ready`, quindi si blocca su `sem_vsync_end`. L'ISR VSYNC (`disp_on_vsync_event`) prende `sem_gui_ready` e rilascia `sem_vsync_end`, sbloccando il flush esattamente nella finestra di blanking. In questo modo ogni trasferimento DMA inizia su un confine di scanline.

> **Vincolo ISR:** `disp_on_vsync_event` viene eseguito nel contesto di interrupt. Usa `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR` e restituisce il flag `high_task_awoken` così FreeRTOS può ripianificare se è stata sbloccata un'attività con priorità superiore.

### 6.3 Buffer di disegno LVGL

Entrambi i buffer di disegno sono allocati dalla SPIRAM (`MALLOC_CAP_SPIRAM`) per preservare la scarsa DRAM interna per gli stack di FreeRTOS e l'heap degli oggetti LVGL.

| Flag di build | Numero di buffer | Comportamento |
|------------|-------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | Buffer singolo — più semplice, minore utilizzo della PSRAM |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | Buffer doppio — LVGL può renderizzare l'area successiva mentre il DMA è attivo |

Entrambi i buffer usano `LV_DISPLAY_RENDER_MODE_PARTIAL`. LVGL divide il display in strisce orizzontali e chiama `lvgl_flush_cb` una volta per striscia.

### 6.4 Supporto snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, `lvgl_flush_cb` scrive i dati dei pixel in un file aperto (`g_snapshot.file`) per ogni striscia renderizzata, costruendo una cattura grezza RGB565 a schermo intero. La cattura usa chunk da 120 byte per restare entro i vincoli DMA e di stack dell'ESP32-S3. Lo snapshot è considerato completo quando `captured_pixels >= expected_pixels`.

---

## 7. Sottosistema touch

### 7.1 Configurazione GT911

Il GT911 viene inizializzato tramite `touch_gt911_configure()` usando la configurazione specifica della scheda in `touch_gt911_def.h`. L'intervallo di coordinate nativo del GT911 può differire da quello del pannello 800 × 480; `touch_read_cb` lo normalizza al momento della lettura:

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

Il periodo del timer di lettura dell'indev LVGL è impostato a **10 ms** per un tracciamento touch reattivo.

### 7.2 Callback touch e Activity Manager

```mermaid
flowchart TD
    T1["Il timer indev di LVGL scatta (10 ms)"]
    T2["touch_read_cb() viene chiamata"]
    T3["touch_gt911_read() → touch_data"]
    T4{"is_pressed?"}
    T5{"prima pressione (last_pressed_state == false)?"}
    T6["activity_process_event()"]
    T7{"Lo schermo era inattivo?\n(restituisce false se sta riattivandosi)"}
    T8["Segna touch_consumed_for_wakeup = true\nSegnala RELEASED a LVGL\n(il touch di riattivazione viene soppresso)"]
    T9["Salva x/y mappati\nSegnala PRESSED a LVGL"]
    T10{"touch_consumed_for_wakeup?"}
    T11["Segnala RELEASED (drag ignorato\ndurante il ciclo di riattivazione)"]
    T12["Aggiorna x/y, segnala PRESSED\n(prosegue il drag)"]
    T13["Rilascio: activity_process_event()\nSegnala RELEASED a LVGL"]
    T14["Release: wake-up cycle ends\nReset touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- no --> T13 & T14
    T4 -- sì --> T5
    T5 -- yes (nuova pressione) --> T6
    T5 -- no (tenuto premuto) --> T10
    T6 --> T7
    T7 -- yes (risveglio dello schermo) --> T8
    T7 -- no (schermo attivo) --> T9
    T10 -- sì --> T11
    T10 -- no --> T12
```

**Isolamento del risveglio:** il primo touch dopo un periodo di inattività sveglia lo schermo ma non viene passato ai widget LVGL. Il flag `touch_consumed_for_wakeup` impedisce che il gesto che ha svegliato lo schermo attivi accidentalmente un pulsante o una voce di menu. Anche i successivi eventi touch all'interno dello stesso ciclo pressione-rilascio vengono soppressi finché il dito non viene sollevato.

---

## 8. Integrazione della scheda SD e dell'expander IO

Il chip-select della scheda SD (`SD_CS`) non ha un GPIO ESP32-S3 diretto su questa scheda; è collegato a **EXIO3** sull'expander IO I²C CH422G. L'expander viene inizializzato all'interno di `init_touch_controller()` quando `ESP3D_SD_CARD_FEATURE` è abilitato, condividendo il bus I²C che è stato appena aperto per il GT911.

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as Scheda SD (SPI)

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK  ← bus condiviso pronto

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW  →  CS SD attivo (scheda selezionata)
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: La scheda SD è selezionata permanentemente tramite EXIO3
    Note over SD: SPI2_HOST non ha altri dispositivi - il CS non deve mai cambiare stato
```

### Mappa di uscita CH422G

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **Importante:** questa costante deve coincidere tra `board_init.c` e il `main.c` dell'applicazione di fabbrica. Qualsiasi divergenza lascerà la scheda SD non selezionata e il montaggio della SD fallirà.

---

## 9. Patch del pixel-clock per l'accesso al filesystem

Sulle schede con display paralleli RGB, la DMA SPI simultanea della SD/flash e il segnale del pixel-clock RGB possono causare interferenze elettriche che corrompono il framebuffer RGB o producono errori SPI. Il BSP implementa una limitazione del pixel-clock controllata da `ESP3D_PATCH_FS_ACCESS_RELEASE`.

```mermaid
sequenceDiagram
    participant FS  as Livello del filesystem\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← il pannello si risincronizza con clock più basso
    BSP-->>FS: ESP_OK

    FS->>FS: Lettura o scrittura SD / flash

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← il pannello si risincronizza con clock normale
    BSP-->>FS: ESP_OK
```

Entrambe le funzioni proteggono da un handle del pannello `NULL`: restituiscono immediatamente `ESP_OK` se il display non è stato inizializzato, così il livello del filesystem può chiamarle senza condizioni.

> Vedi [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per l'architettura del driver RGB sottostante e una spiegazione completa delle motivazioni del clock-patch del filesystem.

---

## 10. Eventi di controllo personalizzati

`control_types.c` registra tre codici di evento LVGL personalizzati a livello di scheda. Consentono all'applicazione superiore di inviare eventi di input hardware tramite l'API LVGL standard `lv_event_send()` / `lv_obj_add_event_cb()`, anche per tipi di input privi di un equivalente LVGL integrato.

| Variabile globale | Scopo |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | Inviato quando un interruttore a 4 posizioni passa a una nuova posizione |
| `LV_EVENT_SWITCH_RELEASED` | Inviato quando l'interruttore viene rilasciato |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Inviato quando cambia il valore di un potenziometro analogico |

Tutti e tre sono inizializzati a `LV_EVENT_ALL` (sentinel non valido) a livello di file e ricevono ID validi da `lv_event_register_id()` quando viene chiamata `control_events_init()`. Questa funzione viene chiamata alla fine di `board_init()`, dopo che `lv_init()` è stata eseguita dentro `init_lvgl()`.

Poiché questa scheda non ha interruttori fisici, encoder o potenziometri, questi eventi sono definiti per la compatibilità API con il codice condiviso del livello superiore e non verranno generati da alcun interrupt hardware.

---

## 11. API pubblica

Tutti i simboli seguenti sono dichiarati in `board_init.h`.

### `board_init()`

```c
esp_err_t board_init(void);
```

Inizializzazione di primo livello della scheda. Coordina l'intero avvio dell'hardware in ordine di dipendenza. Deve essere chiamata una volta prima di utilizzare qualsiasi API LVGL o hardware.

Restituisce `ESP_OK` in caso di successo, oppure il codice di errore del primo sottosistema che ha restituito un errore.

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

Riduce la frequenza del clock dei pixel RGB a `DISPLAY_PATCH_FS_FREQ_HZ` e attende `DISPLAY_PATCH_FS_DELAY_MS` prima di un'operazione sul filesystem. Chiamata da `ESP3DFlash::accessFS()` e `ESP3DSd::accessFS()`.

Compilata solo quando `ESP3D_PATCH_FS_ACCESS_RELEASE` è abilitato. Restituisce immediatamente `ESP_OK` se `disp_panel` è `NULL`.

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

Ripristina il clock del pixel RGB a `DISPLAY_PCLK_FREQ_HZ` al termine di un'operazione sul filesystem. Deve essere associato a ogni chiamata `bsp_accessFs()`.

Compilato solo quando `ESP3D_PATCH_FS_ACCESS_RELEASE` è abilitato.

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

Restituisce l'handle del display LVGL creato durante `board_init()`. Utilizzato da `tft_ui_task` nel [UI Framework](UI_Framework_and_Screens.md). Restituisce `NULL` quando `ESP3D_DISPLAY_FEATURE` è disabilitato.

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

Restituisce un puntatore al mutex dell'API LVGL. Il task dell'interfaccia web acquisisce questo lock attorno a tutte le chiamate API `lv_*` per proteggersi dall'accesso simultaneo da parte di altri task. Restituisce `NULL` quando `ESP3D_DISPLAY_FEATURE` è disabilitato.

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

Restituisce l'handle del dispositivo di input touch LVGL. Compilato solo quando `ESP3D_TOUCH_FEATURE` è abilitato.

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

Restituisce le stringhe di identificazione della scheda definite in `board_config.h`. Utilizzate nell'output dei log e nelle schermate di informazioni di sistema.

---

### `control_events_init()`

```c
void control_events_init(void);
```

Registra i tre ID di evento personalizzati di LVGL. Chiamato automaticamente da `board_init()` — non chiamarlo direttamente.

---

## 12. Flag di funzionalità a tempo di compilazione

| Flag | Effetto quando è abilitato |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | Abilita l'intera pipeline display + LVGL |
| `ESP3D_TOUCH_FEATURE` | Abilita l'inizializzazione del GT911, la registrazione di `lv_indev` e `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Abilita il controllo della retroilluminazione PWM tramite `disp_backlight` |
| `ESP3D_SD_CARD_FEATURE` | Abilita l'inizializzazione del CH422G e l'attivazione del CS SD (EXIO3 LOW) |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | Abilita il limite del clock dei pixel durante le operazioni I/O del filesystem |
| `ESP3D_SNAPSHOT_FEATURE` | Abilita la cattura dei pixel durante il flush in un file SD |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Assegna un secondo buffer di disegno in SPIRAM per LVGL |
| `DISPLAY_SWAP_COLOR_FLAG` | Aggiunge un passaggio di byte-swap RGB565 in `lvgl_flush_cb` |

---

## 13. Moduli fratelli e riferimenti

### Altre sotto-moduli BSP di questa scheda

| Sotto-modulo | Documentazione | Scopo |
|------------|--------------|---------|
| Factory App | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | Partizione di recovery: flash OTA, aggiornamento delle risorse dell'interfaccia, menu navigabile con touch |
| Build Scripts | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | Matrice delle varianti, automazione della build, generazione delle risorse |

### Moduli BSP correlati (stessa pipeline RGB)

| Scheda | Display | Pannello | CH422G | Patch FS | Doc |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **Sì** | Sì | *(questo documento)* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | Sì | Sì | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | Sì | Sì | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | Sì | Sì | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | No | Sì | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **Differenza principale rispetto a `esp32s3_8048s043c/050c/070c`:** Queste schede instradano il CS SD tramite un GPIO diretto. Questa scheda lo instrada tramite EXIO3 del CH422G, il che richiede che l'expander I²C sia inizializzato prima di ogni accesso SD e che il CS resti attivato per l'intera durata dell'applicazione.

### Consumer a monte

| Consumer | Utilizza da questo BSP |
|----------|-------------------|
| [Framework dell'interfaccia](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` |
| [Livello di archiviazione](Storage_and_Configuration.md) — `ESP3DFlash`, `ESP3DSd` | `bsp_accessFs()`, `bsp_releaseFs()` |
| [Piattaforma core](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`, `board_get_name()`, `board_get_version()` |

### Riferimenti incrociati

- **Driver hardware** utilizzati da questo BSP: [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **Architettura del driver del display** (RGB parallelo, orientamento, motivazioni della patch FS): [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **Vincoli di LVGL e modello dei task dell'interfaccia**: [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **Vincoli di memoria** (utilizzo della SPIRAM, budget DRAM): [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14: `lv_conf.h` per LVGL 9.6

`components/bsp/lv_conf.h` è stato rigenerato dal template di LVGL 9.6.0 (`Configuration file for v9.6.0`) e i file sdkconfig impostano `CONFIG_LV_CONF_SKIP=n` in modo che questo file venga effettivamente utilizzato (vedi [Board_Support_Packages.md](Board_Support_Packages.md)). I valori del progetto vengono mantenuti (`LV_MEM_SIZE` 48 KB, posizioni dei monitor), `LV_USE_COLOR_FILTER` è 0 (i filtri colore non vengono utilizzati: il feedback della pressione è uno stile locale più scuro, vedi [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` non è più impostato nel file: LVGL prende `CONFIG_LV_COLOR_DEPTH`, oppure 16 come valore predefinito.
