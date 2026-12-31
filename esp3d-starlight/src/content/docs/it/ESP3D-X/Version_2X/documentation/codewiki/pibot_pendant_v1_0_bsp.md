---
title: "PiBot Pendant v1.0 — Pacchetto di supporto alla scheda (BSP)"
---

# PiBot Pendant v1.0 — Pacchetto di supporto alla scheda (BSP)

Il modulo `pibot_pendant_v1_0_bsp` è il livello di astrazione hardware per la scheda **PiBot CNC Pendant v1.0**. Inizializza ogni componente hardware della pulsantiera — display, touch, pulsanti fisici, encoder rotativo, interruttore a 4 posizioni, potenziometro analogico, buzzer e retroilluminazione — e collega ciascuna periferica al sottosistema di input device di LVGL, così che il resto del firmware possa operare su puri eventi dell'interfaccia senza sapere nulla dell'hardware sottostante.

All'interno della famiglia di schede supportate, questo è il BSP più ricco di input: è l'unica scheda che supporta contemporaneamente un pannello touch capacitivo, pulsanti fisici, un encoder rotativo, un interruttore multi-posizione e un potenziometro analogico.

---

## Indice

1. [File del modulo](#1-file-del-modulo)
2. [Panoramica dell'hardware](#2-panoramica-dellhardware)
3. [Architettura](#3-architettura)
4. [Dettagli dei componenti](#4-dettagli-dei-componenti)
   - 4.1 [board\_init.c — Inizializzazione master](#41-board_initc--inizializzazione-principale)
   - 4.2 [control\_event.h — Struttura di evento unificata](#42-control_eventh--struttura-eventi-unificata)
   - 4.3 [control\_types.c — Registrazione di eventi LVGL personalizzati](#43-control_typesc--registrazione-di-eventi-lvgl-personalizzati)
   - 4.4 [esp3d\_snapshot.h — Stato di cattura dello schermo](#44-esp3d_snapshoth--stato-della-cattura-della-schermata)
5. [Sequenza di inizializzazione](#5-sequenza-di-inizializzazione)
6. [Sottosistemi di input](#6-sottosistemi-di-input)
   - 6.1 [Touch capacitivo (FT6336U)](#61-touch-capacitivo-ft6336u)
   - 6.2 [Pulsanti fisici](#62-pulsanti-fisici)
   - 6.3 [Encoder rotativo](#63-encoder-rotativo)
   - 6.4 [Interruttore a 4 posizioni](#64-interruttore-a-4-posizioni)
   - 6.5 [Potenziometro analogico](#65-potenziometro-analogico)
7. [Pipeline del display](#7-pipeline-di-visualizzazione)
   - 7.1 [Flush LVGL e completamento DMA](#71-flush-lvgl-e-completamento-dma)
   - 7.2 [Funzione di snapshot dello schermo](#72-funzione-snapshot-dello-schermo)
8. [Integrazione con Activity Manager](#8-integrazione-con-lactivity-manager)
9. [Eventi LVGL personalizzati](#9-eventi-lvgl-personalizzati)
10. [Flag delle funzionalità](#10-flag-delle-funzionalità)
11. [Dipendenze](#11-dipendenze)
12. [Moduli correlati](#12-moduli-correlati)

---

## 1. File del modulo

| File | Scopo |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | Inizializzazione master della scheda; tutte le callback LVGL |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — payload unificato per tutti gli eventi di input |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | Registra a runtime i codici di evento LVGL personalizzati |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — struct di stato per la cattura dello schermo |

---

## 2. Panoramica dell'hardware

| Periferica | Componente / Interfaccia | Flag funzionalità |
|-----------|-----------------|--------------|
| Display | ILI9341 su SPI | `ESP3D_DISPLAY_FEATURE` |
| Retroilluminazione | PWM tramite `disp_backlight` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Touch | FT6336U su I2C | `ESP3D_TOUCH_FEATURE` |
| Pulsanti fisici | 3 pulsanti GPIO tramite `phy_buttons` | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| Encoder rotativo | Encoder a quadratura tramite `phy_encoder` (PCNT) | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| Interruttore a 4 posizioni | 4 ingressi GPIO tramite `phy_switch` | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| Potenziometro | ADC tramite `phy_potentiometer` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| Buzzer | PWM LEDC tramite `buzzer` (volume = ciclo di lavoro, `BUZZER_PWM_DUTY_PERCENT`) | `ESP3D_BUZZER_FEATURE` |

Il display ILI9341 utilizza un bus SPI (driver `disp_ili9341_spi`). Il controller touch capacitivo FT6336U condivide un bus I2C (`bus_i2c`) inizializzato con la coppia di pin definita da `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` in `board_config.h`.

---

## 3. Architettura

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["Driver hardware"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["Livello LVGL"]
        LDISP[lv_display]
        LINDEV_T[touch indev]
        LINDEV_B[button indev]
        LINDEV_E[encoder indev]
        LINDEV_S[switch indev]
        LINDEV_P[potentiometer indev]
    end

    subgraph App["Livello applicativo"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[Schermate]
    end

    BI -->|configura| ILI
    BI -->|configura| BL
    BI -->|configura| FT
    BI -->|inizializza bus I2C| I2C
    I2C --> FT
    BI -->|configura| PENC
    BI -->|configura| PBTN
    BI -->|configura| PSWI
    BI -->|configura| PPOT
    BI -->|configura| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|tipo di payload| LINDEV_B
    CE -->|tipo di payload| LINDEV_E
    CE -->|tipo di payload| LINDEV_S
    CE -->|tipo di payload| LINDEV_P
    CT -->|registra eventi personalizzati| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

## 4. Dettagli dei componenti

### 4.1 `board_init.c` — Inizializzazione principale

Questo singolo file è il punto di ingresso per tutto l'hardware della pulsantiera. Gestisce:

- **Variabili statiche di livello di modulo** (tutte protette da feature flag): `lvgl_display`, `lvgl_buf1/2`, `lvgl_tick_timer` e una `lv_indev_t *` per dispositivo di input.
- **`board_init()`** — l'unica funzione chiamata dal firmware esterno (tramite `board_init.h`). Esegue l'intera sequenza di inizializzazione hardware in un ordine di dipendenza rigoroso (vedi §5).
- **Pipeline di flush di LVGL** — `lvgl_flush_cb()` + `notify_lvgl_flush_ready()` (vedi §7).
- **Cinque callback di lettura di LVGL** — una per dispositivo di input (vedi §6).
- **Funzioni di accesso** — `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` e altre, chiamate da `ESP3DXUi` all'avvio del task dell'interfaccia.

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — Struttura eventi unificata

Tutti i dispositivi di input non touch (pulsanti, encoder, interruttori, potenziometri) consegnano gli eventi alla schermata LVGL attiva usando un payload comune. Il puntatore a questa struct viene passato come argomento `user_data` di `lv_obj_send_event()`.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` è dichiarata in `control_types.h` ed enumera `CONTROL_FAMILY_BUTTONS`, `CONTROL_FAMILY_ENCODER`, `CONTROL_FAMILY_SWITCH`, `CONTROL_FAMILY_POTENTIOMETER`. Le schermate usano `family_id` per distinguere quale dispositivo fisico ha inviato l'evento quando più indev condividono lo stesso codice evento LVGL (ad es. sia gli indev dei pulsanti sia quelli degli interruttori generano `LV_EVENT_PRESSED`).

### 4.3 `control_types.c` — Registrazione di eventi LVGL personalizzati

LVGL definisce solo un insieme fisso di codici evento integrati. Per esprimere in modo pulito i cambi di stato di interruttori e potenziometri, tre codici aggiuntivi vengono registrati a runtime dopo `lv_init()`:

| Variabile globale | Valore iniziale | Assegnata da |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL` (sentinella) | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` viene chiamata alla fine di `init_lvgl()` (dentro `board_init()`). Dopo la chiamata, tutte e tre le variabili globali contengono valori `lv_event_code_t` univoci che possono essere usati con `lv_obj_add_event_cb()` e `lv_obj_send_event()` in qualsiasi punto dell'applicazione. Vedi §9 per esempi di utilizzo.

### 4.4 `esp3d_snapshot.h` — Stato della cattura della schermata

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, la callback di flush intercetta i dati grezzi dei pixel che LVGL invia al display e li accumula in un file. L'intero sottosistema di snapshot è coordinato attraverso un'unica struct globale:

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Il flag `ongoing` è l'unica autorizzazione: la callback di flush la verifica in modo atomico prima di provare a prendere il mutex. I dati dei pixel vengono scritti in blocchi di massimo 120 byte per rispettare il limite sicuro del buffer dello stack per i target embedded (vedi i vincoli di memoria in CLAUDE.md). Quando `captured_pixels >= expected_pixels`, `ongoing` viene azzerato, interrompendo la cattura.

Consulta il modulo ``lvgl_system`` per l'API di snapshot di livello superiore (`esp3d_snapshot_deinit`).

---

## 5. Sequenza di inizializzazione

`board_init()` viene eseguito una sola volta dal punto di ingresso dell'applicazione, prima dell'avvio del task dell'interfaccia LVGL. L'ordine è determinato dalle dipendenze hardware.

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 con MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\nincrease_lvgl_tick a LVGL_TICK_PERIOD_MS"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\ntouch / pulsante / encoder / interruttore / potenziometro"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([Inizializzazione completata])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

**Gestione degli errori**: ogni passaggio controlla `ret != ESP_OK` e restituisce immediatamente con un log di errore. Il chiamante (`ESP3DX::begin()`) è responsabile dell'arresto dell'avvio se l'inizializzazione della scheda non riesce.

Il **retroilluminazione** è impostata a 0 prima dell'inizializzazione del display, così l'utente non vede mai dati casuali sul pannello durante la sequenza di inizializzazione. Viene alzata al livello di luminosità configurato in seguito dal livello dell'interfaccia una volta che la prima schermata è stata renderizzata.

---

## 6. Sottosistemi di input

Tutti i dispositivi di input vengono interrogati dal timer interno di LVGL tramite le loro callback di lettura registrate. Il periodo di polling di ciascun indev usa il periodo di aggiornamento predefinito di LVGL **tranne** l'indev del touch, il cui timer viene esplicitamente ridotto a **10 ms** per ridurre la probabilità di perdere cicli rapidi di pressione/rilascio.

### 6.1 Touch capacitivo (FT6336U)

**Callback**: `touch_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_POINTER`  
**Periodo di polling**: 10 ms (sovrascritto rispetto al valore predefinito)

La callback implementa il rilevamento dei fronti per evitare di inondare LVGL con transizioni premuto/rilasciato ripetute:

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : premuto AND activity_process_event() == false
    Released --> Pressed : premuto AND activity_process_event() == true

    WakeUp --> ConsumedHold : ancora premuto (segnala RELEASED a LVGL)
    ConsumedHold --> Released : rilasciato - ignora il rilascio

    Pressed --> Pressed : ancora premuto (segnala la posizione a ogni ciclo di polling)
    Pressed --> Released : rilasciato - activity_process_event()
```

- **Ciclo di risveglio**: il primo touch dopo il timeout dello schermo viene consumato (riportato come `RELEASED` a LVGL) in modo che serva solo a svegliare il display e non venga mai inoltrato all'applicazione come azione dell'interfaccia.
- **Segnalazione della posizione**: mentre il touch è mantenuto, le coordinate vengono inoltrate a LVGL a ogni ciclo di polling.

### 6.2 Pulsanti fisici

**Callback**: `button_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_BUTTON`  
**Canali**: 3 (indici 0, 1, 2)

Ordine di elaborazione all'interno di una singola invocazione della callback: **tutte le transizioni a rilasciato sono gestite prima delle transizioni a premuto**. Questo evita il caso limite in cui un pulsante che passa da rilasciato a premuto nello stesso ciclo di polling invia la pressione prima del rilascio.

Ciascun pulsante:
- Riceve il proprio `control_event_t` con `family_id = CONTROL_FAMILY_BUTTONS` e `btn_id = i`.
- Accumula `press_duration` (ms) tra l'inizio della pressione e il rilascio.
- Invia gli eventi direttamente alla schermata attiva tramite `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])`.
- Applica la stessa logica di consumo del risveglio del touch: la prima pressione dopo il periodo di inattività viene consumata.

Il puntatore alla schermata attiva viene validato prima di ogni invio dell'evento; se la schermata viene distrutta a metà callback, l'evento viene scartato silenziosamente con un messaggio nel log.

### 6.3 Encoder rotativo

**Callback**: `encoder_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_ENCODER`  
**Direzione**: invertibile via software tramite `ENCODER_INVERT_ROTATION`

L'encoder utilizza un **algoritmo di velocità adattivo** per bilanciare la reattività con il sovraccarico di LVGL:

```mermaid
flowchart LR
    R["phy_encoder_read\nclic != 0"] --> WAKE{"activity_process_event\nogni 100 ms?"}
    WAKE -- "risveglio" --> IGN["ignora\ndata.state = RELEASED"]
    WAKE -- "normale" --> DELTA["misura\ntime_since_last (ms)"]

    DELTA --> TH{"confronta con\nle soglie di velocità"}
    TH -- "< 10 ms" --> SKIP["salta - troppo veloce"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["Invia fino a 5 eventi LV_EVENT_KEY\nper callback\npassi = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

La notifica di attività è limitata a una volta ogni 100 ms per evitare di bloccare la callback durante rotazioni frequenti dell'encoder.

Ogni evento inviato alla schermata attiva trasporta un `control_event_t` con:
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1` (in senso orario) o `-1` (in senso antiorario)
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4 Interruttore a 4 posizioni

**Callback**: `switch_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_BUTTON` (4 canali virtuali)  
**Eventi personalizzati**: `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`

L'interruttore modella un selettore rotativo esclusivo: una sola posizione può essere attiva alla volta. Il driver (`phy_switch_read`) restituisce `ESP_ERR_INVALID_RESPONSE` per stati multi-posizione fisicamente impossibili (errore di cablaggio hardware o rimbalzo dei contatti). Questi stati vengono scartati silenziosamente e **non attivano l'activity manager**, prevenendo risvegli indesiderati.

Elaborazione: le transizioni di rilascio vengono generate prima delle transizioni di pressione (stesso schema dei pulsanti). Gli eventi vengono inviati direttamente alla schermata attiva:

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

Il payload `control_event_t` contiene `btn_id = i` (0–3) e `family_id = CONTROL_FAMILY_SWITCH`.

### 6.5 Potenziometro analogico

**Callback**: `potentiometer_read_cb()`  
**Tipo LVGL**: `LV_INDEV_TYPE_POINTER` (riutilizzato per il valore analogico)  
**Evento personalizzato**: `LV_EVENT_POTENTIOMETER_CHANGED`  
**Intervallo mappato**: 0–100 (dal valore ADC grezzo 0–4095)

L'ADC del potenziometro è rumoroso, quindi la callback applica uno schema di **soglia adattiva**:

| Condizione | Soglia |
|-----------|-----------|
| Inattivo per più di `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED` (alta — sopprime il rumore dell'ADC) |
| Rilevato un cambio di direzione (uso attivo) | 1 (ultrasensibile) |
| Valore decrescente (uso attivo) | 2 |
| Valore crescente (uso attivo) | 3 |

Un **timestamp dell'ultima attività** registra quando il potenziometro ha prodotto un cambiamento reale. Se non si verifica alcun cambiamento reale entro `POT_INACTIVITY_THRESHOLD_MS`, la soglia torna al valore elevato di soppressione del rumore, così che il tremolio dell'ADC a riposo non svegli ripetutamente lo schermo.

Alla prima chiamata, `initialization_done` blocca il valore corrente, così che non ci sia alcun salto all'avvio.

Il campo `control_event_t.steps` contiene il **valore mappato (0–100)**, non un delta. Le schermate che ricevono `LV_EVENT_POTENTIOMETER_CHANGED` leggono `.steps` come la posizione assoluta del potenziometro.

---

## 7. Pipeline di visualizzazione

### 7.1 Flush LVGL e completamento DMA

```mermaid
sequenceDiagram
    participant LVGL as LVGL Core
    participant FCB as lvgl_flush_cb
    participant SNAP as Logica dello snapshot
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: se g_snapshot.ongoing -> scrittura dei pixel su file (chunk <= 120 B)
    FCB->>FCB: lv_draw_sw_rgb565_swap (se DISPLAY_SWAP_COLOR_FLAG)
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: Trasferimento SPI DMA
    DMA-->>RCMPL: IRQ on_color_trans_done
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` viene chiamato **solo** da `notify_lvgl_flush_ready()` (la callback di completamento SPI DMA registrata tramite `esp_lcd_panel_io_register_event_callbacks()`), mai direttamente da `lvgl_flush_cb()`. In questo modo LVGL attende il completamento hardware prima di avviare il successivo ciclo di rendering.

`DISPLAY_SWAP_COLOR_FLAG` è una costante di compilazione in `board_config.h`. Quando è impostata, l'ordine dei byte RGB565 viene invertito prima del trasferimento DMA per corrispondere all'ordine dei byte nativo dell'ILI9341.

### 7.2 Funzione snapshot dello schermo

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitata, `lvgl_flush_cb()` intercetta i dati dei pixel prima che raggiungano il bus SPI. Lo snapshot viene accumulato attraverso più chiamate di flush (LVGL esegue il flush di aree parziali in modalità `LV_DISPLAY_RENDER_MODE_PARTIAL`) finché `captured_pixels >= expected_pixels`.

Vincoli principali:

- **Dimensione del chunk**: i dati dei pixel vengono scritti in chunk di al massimo 120 byte per restare entro il limite sicuro del buffer dello stack sui target embedded.
- **Mutex**: `g_snapshot.mutex` viene tentato con un timeout pari a zero (`xSemaphoreTake(..., 0)`). Se il mutex non è disponibile, il flush prosegue senza scrivere, mantenendo LVGL sbloccato.
- **Recupero dagli errori**: qualsiasi errore di `fwrite` imposta `g_snapshot.error = true` e `g_snapshot.ongoing = false`, terminando in modo pulito la cattura senza influire sulla pipeline del display.
- **Formato dei pixel**: dedotto da `sizeof(lv_color_t)` in fase di esecuzione — 2 byte per RGB565, 4 byte per ARGB8888.

---

## 8. Integrazione con l'activity manager

Tutte e cinque le callback di input interrogano l'**activity manager** prima di elaborare qualsiasi evento. Questo crea un meccanismo unificato di risveglio dello schermo per tutti i tipi di input.

```mermaid
flowchart TD
    INPUT["Input event detected\n(touch / button / encoder / switch / potentiometer)"] --> APE["activity_process_event()"]

    APE -- "returns true\n(sistema già attivo)" --> NORMAL["Forward event to LVGL\nas normal UI event"]
    APE -- "returns false\n(il sistema era in sleep / si è appena svegliato)" --> CONSUME["Consume event\n(report RELEASED to LVGL)\ndo NOT forward to UI"]

    CONSUME --> WAKE["Screen wakes\nfirst input silently discarded"]
    NORMAL --> UI["La schermata attiva riceve l'evento"]
```

Ogni tipo di input ha una limitazione del controllo di attività leggermente diversa:

| Input | Quando viene chiamata `activity_process_event()` |
|-------|------------------------------------------|
| Touch | A ogni transizione di pressione (da non premuto a premuto) |
| Pulsanti | A ogni transizione di pressione; al rilascio se la pressione non era un risveglio |
| Encoder | Al massimo una volta per finestra di 100 ms |
| Switch | A ogni transizione valida in stato premuto; gli stati non validi (multi-posizione) la saltano completamente |
| Potenziometro | Solo quando viene rilevata una variazione reale superiore alla soglia adattiva |

Vedi [`activity_manager`](esp3d_activity_manager.md) per i dettagli sull'implementazione di `activity_manager_init()` e `activity_process_event()`.

---

## 9. Eventi LVGL personalizzati

Questo BSP registra tre codici evento LVGL assenti in tutti gli altri BSP di schede del progetto:

| Codice evento | Attivazione | Payload (`user_data`) |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | Il canale dello Switch passa a attivo | `control_event_t *` con `family_id = CONTROL_FAMILY_SWITCH`, `btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | Il canale dello Switch passa a non attivo | Uguale |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Il potenziometro supera la soglia adattiva | `control_event_t *` con `steps = 0..100` |

Questi codici vengono registrati da `control_events_init()` tramite `lv_event_register_id()`, che restituisce interi univoci oltre `LV_EVENT_LAST`. Le variabili globali sono dichiarate `extern` in `control_types.h` e visibili a tutte le schermate.

**Utilizzo nelle schermate:**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

Consumatori principali di questi eventi: [`cnc_shared_screens`](cnc_shared.md) (`jog_screen`, `status_screen`, `macros_screen`).

---

## 9b. Modifiche alla scheda a14

| File | Modifica |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15 (duty cycle del tono = volume, 1–50 %, 50 = volume massimo). Abbassato da 50: si sospetta che i picchi di corrente dell'amplificatore SC8002B sui beep rapidi ripetuti dei tasti causino reset da BROWNOUT (2026-11-01, non confermato sull'hardware). |
| `buzzer_def.h` | `.duty_percent = BUZZER_PWM_DUTY_PERCENT` passato a `buzzer_configure()` (vedi [bsp_buzzer.md](bsp_buzzer.md)). |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**. Con priorità 0 lo svuotamento TX (ultimo passaggio di ogni jog e di ogni comando) veniva eseguito solo nel tempo avanzato da LVGL (15) e dall'host gcode (14) sul core 1: sono state misurate latenze di scheduling di 10–40 ms per jog, e fino ad altri 500 ms quando entrava in azione il ciclo di retry UART. 13 lo mantiene sotto l'host e LVGL ma schedulabile subito dopo di essi; il task continua a dormire 10 ms per ciclo, quindi non può affamare nessun altro (audit delle latenze 2026-10-17, rischio B2). |
| `lv_conf.h` | Rigenerato per LVGL 9.6 (con `CONFIG_LV_CONF_SKIP=n` nei file sdkconfig, vedi [Board_Support_Packages.md](Board_Support_Packages.md)). |

Il layout delle partizioni da 8 MB di PiBot (slot app da 3 MB, `ui_resources` a 0x620000, factory a 0x780000) è descritto in [Board_Support_Packages.md](Board_Support_Packages.md).

---

## 10. Flag delle funzionalità

Tutto l'hardware opzionale è controllato da flag di compilazione definiti in `board_config.h` (o `sdkconfig`). Il BSP compila correttamente con qualsiasi combinazione:

| Flag | Protegge |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | L'intero display e il sottosistema LVGL |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Inizializzazione del PWM della retroilluminazione |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`, `touch_read_cb`, `touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`, `button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`, `encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`, `switch_indev`, `LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`, `potentiometer_indev`, `LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | Il blocco snapshot dentro `lvgl_flush_cb` e `snapshot_state_t` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | Alloca `lvgl_buf2` (buffer doppio DMA) |
| `ENCODER_INVERT_ROTATION` | Inverte la direzione oraria/antioraria dell'encoder |

Le combinazioni delle varianti di build sono gestite da [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md).

---

## 11. Dipendenze

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| Dipendenza | Scopo |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | Driver del pannello SPI ILI9341 e driver della retroilluminazione |
| [`touch_drivers`](touch_drivers.md) | Driver touch capacitivo FT6336U |
| [`communication_bus_drivers`](bus_drivers.md) | Inizializzazione condivisa del bus I2C per il controller touch |
| [`physical_input_drivers`](physical_input.md) | Encoder (PCNT), pulsanti GPIO, interruttore a 4 posizioni, potenziometro (ADC) |
| [`buzzer_driver`](buzzer.md) | Uscita dei toni del buzzer |
| [`activity_manager`](esp3d_activity_manager.md) | Gestione del timeout dello schermo e del risveglio |
| ``lvgl_system`` | Sottosistemi LVGL core, display, indev, eventi e timer |
| `esp_lcd` (ESP-IDF) | Astrazione IO del pannello LCD e callback di completamento DMA |
| `esp_timer` (ESP-IDF) | Timer tick ad alta risoluzione che alimenta `lv_tick_inc` |
| `FreeRTOS` (ESP-IDF) | Mutex `SemaphoreHandle_t` usato nello stato snapshot |

---

## 12. Moduli correlati

| Modulo | Relazione |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Applicazione di test di fabbrica per lo stesso hardware; usa il proprio driver ILI9341 leggero (`ili9341.c`) senza LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Bootloader personalizzato con recupero OTA attivato da pulsante (`is_button_pressed`, `backup_and_erase_otadata`, `beep_confirm`) |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | Script di build (`build_one.py`, `variants.py`, `common.py`) che controllano quali feature flag vengono compilati |
| [`bsp`](bsp.md) | Tutti gli altri BSP delle schede — riferimento per capire cosa è comune (touch, display, pulsanti) e cosa è specifico di questa scheda (encoder, interruttore, potenziometro) |
| [`cnc_shared_screens`](cnc_shared.md) | Consumatore principale di `LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_POTENTIOMETER_CHANGED` e del payload `control_event_t` |
| ``lvgl_system`` | Possiede `esp3d_snapshot_deinit()` e `lv_timer_pause_all/resume_all`, usati insieme alla funzione di cattura snapshot |
| [`activity_monitoring`](activity_monitoring.md) | Monitoraggio dell'attività lato UI che completa l'integrazione `activity_manager` lato BSP |


## Documenti di progettazione (repository)

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
