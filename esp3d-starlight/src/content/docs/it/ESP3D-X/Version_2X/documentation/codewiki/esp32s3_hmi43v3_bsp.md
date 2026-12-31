---
title: "ESP32-S3 HMI43V3: pacchetto di supporto alla scheda (BSP)"
---

# ESP32-S3 HMI43V3: pacchetto di supporto alla scheda (BSP)

Il modulo `esp32s3_hmi43v3_bsp` è il pacchetto di supporto alla scheda per **ESP32-S3 HMI43V3** — una scheda con display capacitivo touch da 4,3 pollici basata su un SoC ESP32-S3. Inizializza ogni sottosistema hardware (display, touch, espanditore IO, LVGL) ed espone un'interfaccia BSP uniforme utilizzata dal firmware principale. Poiché tutto l'accesso all'hardware è incapsulato qui, il resto del firmware dell'applicazione è indipendente dalla scheda.

---

## Indice

1. [Panoramica del modulo](#1-panoramica-del-modulo)
2. [Topologia hardware](#2-topologia-hardware)
3. [Architettura del software](#3-architettura-software)
4. [Sequenza di inizializzazione](#4-sequenza-di-inizializzazione)
5. [Riferimento dei componenti](#5-riferimento-dei-componenti)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [Integrazione con LVGL](#6-integrazione-di-lvgl)
7. [Pipeline del display](#7-pipeline-del-display)
8. [Pipeline del touch](#8-pipeline-touch)
9. [Sistema di eventi di controllo](#9-sistema-di-eventi-di-controllo)
10. [Funzione Snapshot](#10-funzione-di-snapshot)
11. [Sistema di build](#11-sistema-di-build)
12. [Applicazione di fabbrica](#12-applicazione-factory)
13. [Dipendenze](#13-dipendenze)
14. [Costanti di configurazione (riferimento rapido)](#14-costanti-di-configurazione-riferimento-rapido)

---

## 1. Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **Identificatore della scheda** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **Controller del display** | RM68120 (4.3 ″, bus parallelo Intel 8080 / I80) |
| **Controller touch** | FT5x06 capacitivo (I²C) |
| **Espanditore IO** | TCA9554 (I²C, bus condiviso con il touch) |
| **Bus I²C condiviso** | Abilitazione della retroilluminazione + reset del touch instradati tramite TCA9554 |
| **Formato colore** | RGB 565 |
| **Modalità di rendering LVGL** | Parziale, buffer DMA singolo o doppio |
| **Polling dell'indev touch** | 10 ms |
| **Periodo del tick LVGL** | `LVGL_TICK_PERIOD_MS` (da `tasks_def.h`) |

### Posizione nell'albero del modulo

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. Topologia hardware

```mermaid
graph TD
    subgraph ESP32-S3 SoC
        I80["Intel 8080 (I80)\nBus parallelo"]
        I2C["Bus I²C\n(condiviso)"]
        DMA["Motore DMA"]
        TIMER["esp_timer\n(tick LVGL)"]
        CPU["Core CPU"]
    end

    subgraph Sottosistema display
        RM68120["RM68120\nController del display\nPannello TFT 4.3 ″"]
    end

    subgraph Sottosistema touch
        FT5x06["FT5x06\nController touch\ncapacitivo"]
    end

    subgraph Espansore IO
        TCA9554["TCA9554\nEspansore GPIO a 8 bit\n(retroilluminazione + reset touch)"]
    end

    I80 -->|"Dati paralleli a 16 bit\n+ segnali di controllo"| RM68120
    DMA -->|"dati pixel"| I80
    I2C -->|"comando/stato"| TCA9554
    I2C -->|"coordinate touch"| FT5x06
    TCA9554 -->|"GPIO: BL_EN"| RM68120
    TCA9554 -->|"GPIO: RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **Vincolo principale**: l'expander IO TCA9554 **deve essere inizializzato prima** sia del display RM68120 sia del controller touch FT5x06, perché i segnali di abilitazione della retroilluminazione e di reset del touch passano attraverso di esso.

---

## 3. Architettura software

```mermaid
graph TD
    subgraph "Livello applicativo"
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(gestore del task LVGL)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph "Livello BSP  -  esp32s3_hmi43v3_bsp"
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [ISR]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph "Livello driver hardware"
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(io_expander_drivers)"]
        BUS_I2C_DRV["bus_i2c\n(communication_bus_drivers)"]
    end

    subgraph "Stack LVGL"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "Trasversale"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(logging_system)"]
        SNAPSHOT["esp3d_snapshot\n(facoltativo)"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"facoltativo"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. Sequenza di inizializzazione

`board_init()` impone un ordine rigoroso. Ogni passaggio è prerequisito del successivo:

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as stack LVGL

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: Imposta l'uscita BL_EN su HIGH,<br/>uscita RST del touch su HIGH
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: Crea il bus I80,<br/>IO del pannello, pannello RM68120,<br/>invia la sequenza di inizializzazione
    DISP-->>BSP: ESP_OK (panel_handle memorizzato internamente)

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: Rileva l'indirizzo I²C,<br/>applica la configurazione swap/invert
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: Registra ID di evento LVGL personalizzati
    BSP-->>APP: ESP_OK
```

---

## 5. Riferimento dei componenti

### 5.1 `board_init.c`

File principale: `boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### API pubblica

| Simbolo | Firma | Descrizione |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Inizializzazione di primo livello della scheda. Restituisce `ESP_OK` in caso di successo; qualsiasi errore di un sotto-passaggio viene propagato immediatamente (fail-fast). |
| `board_get_name` | `const char *board_get_name(void)` | Restituisce `BOARD_NAME_STR` (costante a tempo di compilazione da `board_config.h`). |
| `board_get_version` | `const char *board_get_version(void)` | Restituisce `BOARD_VERSION_STR`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Accessor per l'handle del display LVGL (usato da `ESP3DXUi`). Restituisce `NULL` quando `ESP3D_DISPLAY_FEATURE` è disabilitato. |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Accessor per il mutex dell'API LVGL (usato da `ESP3DXUi`). Restituisce `NULL` quando il display è disabilitato. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Accessor per l'handle del dispositivo di input touch (protetto da `ESP3D_TOUCH_FEATURE`). |

#### Funzioni private/statiche

| Simbolo | Descrizione |
|---|---|
| `i80_flush_ready_cb` | Registrata come callback ISR di completamento DMA presso il driver RM68120. Chiama `lv_display_flush_ready()` per sbloccare il rendering LVGL. Eseguita nel contesto ISR. |
| `lvgl_flush_cb` | Callback di flush LVGL. Facoltativamente scrive i pixel nel file snapshot (`ESP3D_SNAPSHOT_FEATURE`), facoltativamente scambia gli byte del buffer RGB565 (`DISPLAY_SWAP_COLOR_FLAG`), poi chiama `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback di lettura del dispositivo di input LVGL (periodo 10 ms). Legge `touch_ft5x06_data_t`, implementa la soppressione del risveglio (il primo touch sveglia lo schermo ma non viene inoltrato a LVGL) e chiama `activity_process_event()`. |
| `increase_lvgl_tick` | Callback periodica `esp_timer`. Chiama `lv_tick_inc(LVGL_TICK_PERIOD_MS)` per far avanzare il clock interno di LVGL. |
| `init_io_expander` | Inizializza il bus I²C condiviso tramite `bus_i2c_init()` e poi configura il TCA9554. Deve essere la prima chiamata relativa al display. |
| `init_touch_controller` | Inizializza il FT5x06 sul bus I²C condiviso (già attivato da `init_io_expander`). |
| `init_lvgl` | Alloca i buffer di pixel DMA, crea il display LVGL e l'indev touch, avvia il timer di tick periodico. |

#### Variabili di stato principali a livello di file

| Variabile | Tipo | Scopo |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | Mutua esclusione per tutte le chiamate API `lv_*` originate fuori dal task LVGL |
| `lvgl_display` | `lv_display_t *` | Oggetto display LVGL che incapsula il pannello RM68120 |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | Buffer di pixel compatibili DMA (allocati da `MALLOC_CAP_DMA`) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Timer periodico ad alta risoluzione che genera `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Dispositivo di input puntatore LVGL supportato dal FT5x06 |

---

### 5.2 `control_event.h`

File: `boards/esp32s3_hmi43v3/components/bsp/control_event.h`

Definisce il payload unificato degli eventi trasportato da ogni input di controllo (touch, encoder, interruttore, potenziometro) quando viene inviato come evento personalizzato LVGL.

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

Questa struct viene passata come `event_data` nelle chiamate a `lv_event_send()` in tutto il livello dell'interfaccia. Le schermate dell'interfaccia la recuperano con:

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

Vedi [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md) per il design completo della famiglia di controlli — il BSP della pulsantiera usa lo stesso pattern `control_event_t` con tipi di input fisici aggiuntivi (encoder, potenziometro, interruttori).

---

### 5.3 `control_types.c`

File: `boards/esp32s3_hmi43v3/components/bsp/control_types.c`

Registra tre ID di evento LVGL personalizzati dopo l'esecuzione di `lv_init()`:

| Variabile globale | Evento registrato |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Un interruttore fisico è stato premuto |
| `LV_EVENT_SWITCH_RELEASED` | Un interruttore fisico è stato rilasciato |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Il valore del potenziometro è cambiato |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

Tutte e tre le variabili sono inizializzate a `LV_EVENT_ALL` in fase di compilazione e ricevono ID univoci tramite `lv_event_register_id()` in fase di esecuzione.

> **Regola dei thread LVGL**: `control_events_init()` deve essere chiamata dal task LVGL (Core 1) strettamente dopo `lv_init()` e prima che qualsiasi schermata dell'interfaccia si sottoscriva a questi eventi.

---

## 6. Integrazione di LVGL

```mermaid
graph LR
    subgraph "LVGL Task  (Core 1)"
        TH["lv_task_handler()"]
        RENDER["Motore di rendering\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(timer 10 ms)"]
    end

    subgraph "Contesto ISR / timer"
        TICK["increase_lvgl_tick()\n(esp_timer periodico)"]
        I80ISR["i80_flush_ready_cb()\n(ISR completamento DMA I80)"]
    end

    subgraph "Hardware"
        DMA_BUF["Buffer DMA\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"ISR DMA completato"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**Modalità a doppio buffer** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`): se abilitata, viene allocato un secondo buffer DMA così che LVGL possa preparare il frame successivo mentre quello precedente viene trasferito sul bus I80, eliminando lo stallo del flush.

**Byte-swap dei colori** (`DISPLAY_SWAP_COLOR_FLAG`): alcune varianti del pannello RM68120 si aspettano i byte RGB565 in ordine invertito. Quando il flag è impostato, `lv_draw_sw_rgb565_swap()` viene chiamata all'interno di `lvgl_flush_cb()` prima di `esp_lcd_panel_draw_bitmap()`. Questo viene applicato in software e comporta un piccolo costo CPU proporzionale alle dimensioni del rettangolo dirty.

**Precisione del tick**: `increase_lvgl_tick` viene attivato tramite `esp_timer` (timer hardware, non il tick di FreeRTOS), garantendo una precisione sub-millisecondo per le temporizzazioni delle animazioni LVGL indipendentemente dalla frequenza del tick di FreeRTOS.

---

## 7. Pipeline del display

```mermaid
flowchart LR
    A["LVGL renderizza\ni pixel → buf1"] --> B{Snapshot\nin corso?}
    B -->|"sì (ESP3D_SNAPSHOT_FEATURE)"| C["Scrive i tile in\ng_snapshot.file\nin blocchi di 120 byte"]
    B -->|"no"| D{Scambio colori?}
    C --> D
    D -->|"sì (DISPLAY_SWAP_COLOR_FLAG)"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"no"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"I80 parallelo\nbus a 16 bit"| G["RM68120\nController del display"]
    G -->|"ISR di completamento DMA"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL sblocca\nil frame successivo"]
```

Il driver RM68120 (`display_drivers_i80` → `disp_rm68120`) gestisce:
- Creazione del bus I80 con `esp_lcd_new_i80_bus()`
- Handle IO del pannello con `esp_lcd_new_panel_io_i80()`
- Sequenza di inizializzazione del pannello: SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- La ISR interna `disp_rm68120_notify_flush_ready` che invoca la `i80_flush_ready_cb` fornita dal BSP

Vedi [`display_drivers_i80.md`](display_drivers_i80.md) per il riferimento completo del driver.

---

## 8. Pipeline touch

```mermaid
flowchart TD
    A["FT5x06 HW\n(sensore capacitivo)"] -->|"Lettura I²C"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_ft5x06_read()\n(LVGL indev, 10 ms)"]
    C --> D{Prima pressione\ndi questa sessione?}
    D -->|"sì"| E["activity_process_event()"]
    E --> F{Lo schermo era\nin sospensione?}
    F -->|"sì → risveglio"| G["Imposta touch_consumed_for_wakeup = true\nInoltra: LV_INDEV_STATE_RELEASED"]
    F -->|"no → già attivo"| H["Imposta touch_consumed_for_wakeup = false\nInoltra: LV_INDEV_STATE_PRESSED (x,y)"]
    D -->|"pressione di continuazione"| I{Ciclo di\nrisveglio attivo?}
    I -->|"sì"| J["Inoltro: LV_INDEV_STATE_RELEASED\n(soppressione)"]
    I -->|"no"| K["Inoltro: LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{Rilascio\nrilevato?}
    L -->|"sì + ciclo di risveglio"| M["Azzera il flag\nSopprime l'evento di rilascio"]
    L -->|"sì + normale"| N["activity_process_event()\nInoltro: LV_INDEV_STATE_RELEASED"]
```

La **soppressione del wake-up** è implementata con due booleani statici:
- `last_pressed_state` — tiene traccia del stato touch precedente per rilevare i fronti
- `touch_consumed_for_wakeup` — quando è `true`, sopprime sia la pressione sia il rilascio corrispondente, impedendo che raggiungano LVGL

Questo garantisce che nessun tap accidentale sull'interfaccia si attivi al risveglio dello schermo.

La configurazione del driver FT5x06 (`touch_ft5x06_config_t`) supporta:
- Fino a 3 indirizzi I²C candidati (rilevati automaticamente all'inizializzazione)
- Scambio delle coordinate (`swap_xy`) e inversione (`invert_x`, `invert_y`) per pannelli montati ruotati
- Pin GPIO opzionali per il reset hardware (`rst_pin`) e l'interruzione (`int_pin`)
- Intervallo di coordinate configurabile (`x_max`, `y_max`; 0 = letto dal dispositivo)

Vedi [`touch_drivers.md`](touch_drivers.md) per l'API completa del driver.

---

## 9. Sistema di eventi di controllo

Il BSP HMI43V3 registra tre eventi LVGL personalizzati per i controlli fisici. Il payload dell'evento (`control_event_t`) trasporta tutte le informazioni necessarie alle schermate dell'interfaccia senza che queste debbano conoscere l'hardware di origine.

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["Gestori eventi\ndella schermata UI"]
    E2 --> UI
    E3 --> UI

    subgraph "control_event_t payload"
        P1["indev → lv_indev_t* di origine"]
        P2["btn_id → identificatore del controllo"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["steps → delta encoder con segno"]
        P6["press_duration → ms di pressione"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**Tempistica della registrazione**: gli ID vengono assegnati a runtime da `lv_event_register_id()` in `control_events_init()`, che viene chiamata da `board_init()` dopo il completamento di `init_lvgl()`. Le tre variabili globali (`LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`, `LV_EVENT_POTENTIOMETER_CHANGED`) contengono i codici numerici assegnati e possono essere usate in sicurezza da qualsiasi task dopo che `board_init()` ha terminato.

---

## 10. Funzione di snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è definita, `lvgl_flush_cb()` acquisisce ogni tile renderizzato in un handle di file aperto prima che i pixel vengano inviati al display. Lo snapshot accumula più chiamate di flush finché non è stato acquisito l'intero frame logico.

**Flusso di acquisizione** (dentro `lvgl_flush_cb`, protetto da `ESP3D_SNAPSHOT_FEATURE`):

1. Verifica `g_snapshot.ongoing` (lettura non atomica — sicura perché qui è solo il task LVGL a scriverla).
2. Prende `g_snapshot.mutex` (`xSemaphoreTake(... , 0)` non bloccante) — salta il tile se il mutex è occupato, invece di bloccare la pipeline di rendering.
3. Scrive i pixel in chunk di `CHUNK_SIZE = 120` byte tramite `fwrite()` per evitare un uso eccessivo dello stack.
4. Accumula `g_snapshot.captured_pixels`; quando `>= g_snapshot.expected_pixels`, azzera `g_snapshot.ongoing`.
5. In caso di errore di `fwrite`: imposta `g_snapshot.error = true`, azzera `ongoing` e si ferma.

Questa funzione si integra con l'API di snapshot di livello superiore documentata in ``lvgl_system.md``.

---

## 11. Sistema di build

Modulo: `esp32s3_hmi43v3_build`
Percorso: `boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"Elenco degli argomenti -D di CMake"| D["build_variant(config)\ncommon.py"]
    D --> E{"--clean\nflag?"}
    E -->|"sì"| F["clean_build_dir()\n+ cartella installer"]
    E -->|"no"| G["generate_resources()\npartizione ui_resources"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`** (`variants.py`): parte da `DEFAULT_OFF_CMAKE_ARGS` (tutte le funzionalità disattivate) e abilita solo i flag passati come argomenti, producendo una lista deterministica di argomenti CMake. Questo controlla quali funzionalità vengono compilate (WiFi, BT, WebUI, selezione del trasporto, ecc.).

**Fasi della pipeline di build**:
1. Genera la partizione binaria `ui_resources` (icone, font, palette dei temi) prima di qualsiasi compilazione.
2. Esegue `idf.py` tramite CMake nella directory di build specifica della scheda.
3. Stampa un report sulle dimensioni per individuare precocemente regressioni di memoria.
4. Copia gli artefatti dell'app factory nella directory dell'installer.
5. Copia `ui_resources.bin` nell'installer.
6. Crea il pacchetto `ui_resources_kit/` per gli aggiornamenti su scheda SD degli utenti finali (non critico se fallisce).
7. Scrive la mappa degli indirizzi di flash.

Vedi [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) per l'intero flusso di build cross-scheda e [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) per il formato della partizione `ui_resources`.

---

## 12. Applicazione factory

Modulo: `esp32s3_hmi43v3_factory_app`
Percorso: `boards/esp32s3_hmi43v3/Factory/`

L'applicazione factory è un progetto ESP-IDF autonomo usato per il flash in produzione e per la convalida della scheda. **Non** usa LVGL: controlla il RM68120 direttamente con uno stack minimale di framebuffer per mantenere il binario piccolo e completamente indipendente dal firmware principale.

```mermaid
graph TD
    subgraph "App Factory  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "Display"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(IRAM_ATTR ISR → semaforo)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "Input"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "Archiviazione"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "Azioni di recupero"
            BOOT["action_boot_partition()\nseleziona lo slot OTA"]
            SD_UPD["action_sd_update()\nflash del firmware da SD"]
            SD_RES["action_sd_update_res()\nflashare ui_resources da SD"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "Menu UI (framebuffer)"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph "Strumenti di flash"
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|"esptool"| MAIN
    FLASH_FAC -->|"esptool"| MAIN
```

**Differenza principale rispetto al BSP principale**: il `rm68120_flush_ready_cb` di serie è `IRAM_ATTR` e invia un segnale a un semaforo FreeRTOS dal contesto ISR (`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`). Questo pattern di attesa sincrona del semaforo è adatto all'app factory a scopo unico ma è incompatibile con la pipeline asincrona LVGL utilizzata nel firmware principale.

Consulta [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) per i dettagli sull'architettura dell'app factory condivisi tra tutte le schede.

---

## 13. Dipendenze

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["activity_manager"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["lvgl_object_core"]
    BSP --> D8["lvgl_display"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["lvgl_event_system"]
    BSP -.->|"opzionale"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| Dipendenza | Ruolo in questo BSP |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | Driver del pannello RM68120 su bus I80; fornisce `disp_rm68120_configure()`, `disp_rm68120_get_panel_handle()` e l'hook ISR interno per il flush pronto |
| [`touch_drivers`](touch_drivers.md) | Touch capacitivo FT5x06; fornisce `touch_ft5x06_configure()` e `touch_ft5x06_read()` |
| [`io_expander_drivers`](io_expanders.md) | Espanditore IO a 8 bit TCA9554; fornisce `io_tca9554_configure()` per l'abilitazione della retroilluminazione e il GPIO di reset del touch |
| [`communication_bus_drivers`](bus_drivers.md) | Helper condiviso per il bus I²C; `bus_i2c_init()` è idempotente e sicuro da chiamare una volta per il bus condiviso |
| [`activity_manager`](esp3d_activity_manager.md) | Logica di inattività dello schermo / risveglio; chiamata in `board_init()` (inizializzazione) e in `touch_read_cb()` (evento) |
| [`logging_system`](esp3d_log.md) | Macro `esp3d_log` / `esp3d_log_e` in tutta l'inizializzazione e nelle callback |
| LVGL core | `lv_display_t`, `lv_indev_t`, `lv_event_register_id()`, `lv_tick_inc()` — vedi ``lvgl_object_core``, ``lvgl_display``, [`input_device`](physical_input.md) |
| ``lvgl_system`` | Integrazione della funzione snapshot (`g_snapshot`, `esp3d_snapshot.h`) |

**BSP fratelli che utilizzano la stessa interfaccia I80** (per riferimento incrociato):
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — ST7796 su I80, stesso pattern `i80_flush_ready_cb`
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — ST7796 su SPI con touch GT911

**Schede che utilizzano il bus parallelo RGB** (architettura del display diversa):
- [`esp32s3_8048s043c`](bsp.md), [`esp32s3_8048s050c`](bsp.md), [`esp32s3_8048s070c`](bsp.md) — utilizzano `disp_on_vsync_event` al posto di `i80_flush_ready_cb`

---

## 14. Costanti di configurazione (riferimento rapido)

Tutte le costanti specifiche della scheda sono definite in `board_config.h` e `tasks_def.h`. La tabella seguente elenca ogni simbolo referenziato in `board_init.c`:

| Costante | Usata in | Significato |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`, `board_get_name` | Stringa con il nome della scheda leggibile dall'utente |
| `BOARD_VERSION_STR` | `board_init`, `board_get_version` | Stringa della revisione hardware |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | Larghezza logica del display in pixel |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | Altezza logica del display in pixel |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | Dimensione in byte di ciascun buffer di disegno DMA |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = alloca `buf2` per il rendering con buffer doppio |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = scambia l'ordine dei byte RGB565 prima della scrittura sul pannello |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`, `increase_lvgl_tick` | Periodo di incremento del tick LVGL in millisecondi |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | Numero della porta I²C ESP-IDF per il bus condiviso |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | Numero GPIO per SDA I²C |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | Numero GPIO per SCL I²C |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | Frequenza del clock I²C in Hz |

### Flag di funzionalità a tempo di compilazione

| Flag | Effetto quando è definito |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Abilita l'inizializzazione di IO expander + display + touch + LVGL in `board_init()` |
| `ESP3D_TOUCH_FEATURE` | Abilita `init_touch_controller()` e la registrazione di `lv_indev_t` in `init_lvgl()` |
| `ESP3D_SNAPSHOT_FEATURE` | Abilita il percorso di cattura dei pixel all'interno di `lvgl_flush_cb()` |

---

*Per l'architettura generale del driver del display (SPI vs I80 vs parallelo RGB), vedi [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md). Per i vincoli di memoria rilevanti per il dimensionamento dei buffer DMA, vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).*

---

## a14: `lv_conf.h` per LVGL 9.6

`components/bsp/lv_conf.h` è stato rigenerato dal template di LVGL 9.6.0 (`Configuration file for v9.6.0`) e i file sdkconfig impostano `CONFIG_LV_CONF_SKIP=n`, quindi questo file viene effettivamente utilizzato (vedi [Board_Support_Packages.md](Board_Support_Packages.md)). I valori del progetto vengono mantenuti (`LV_MEM_SIZE` 48 KB, posizioni dei monitor), `LV_USE_COLOR_FILTER` è 0 (i filtri colore non vengono utilizzati: il feedback premuto è uno stile locale più scuro, vedi [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` non è più impostato nel file: LVGL prende `CONFIG_LV_COLOR_DEPTH`, oppure 16 come valore predefinito.
