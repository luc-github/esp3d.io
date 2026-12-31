---
title: "Inizializzazione della scheda BSP — Sottosistema LVGL"
---

# Inizializzazione della scheda BSP — Sottosistema LVGL

Questo documento descrive il **livello di inizializzazione LVGL** del Board Support Package (BSP). Illustra come ciascuna scheda supportata avvia la libreria grafica LVGL: allocazione del frame buffer, configurazione del timer di tick, collegamento del flush del display e registrazione dei dispositivi di input. È un sottomodulo di [`bsp_board_initialization.md`](bsp_board_initialization.md).

---

## Indice

1. [Scopo](#1-scopo)
2. [Posizione nella gerarchia della BSP](#2-posizione-nella-gerarchia-della-bsp)
3. [Schede supportate](#3-schede-supportate)
4. [Funzioni principali](#4-funzioni-principali)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [Flusso di inizializzazione di LVGL](#5-flusso-di-inizializzazione-di-lvgl)
6. [Varianti dell'interfaccia del display](#6-varianti-dellinterfaccia-del-display)
   - [Pannelli SPI](#61-pannelli-spi)
   - [Pannelli Intel 8080 (i80)](#62-pannelli-intel-8080-i80)
   - [Pannelli paralleli RGB](#63-pannelli-rgb-paralleli)
7. [Strategia di allocazione del frame buffer](#7-strategia-di-allocazione-del-framebuffer)
8. [Timer di tick](#8-timer-di-tick)
9. [Registrazione dei dispositivi di input](#9-registrazione-dei-dispositivi-di-input)
10. [Integrazione con l'Activity Manager](#10-integrazione-con-activity-manager)
11. [Integrazione della funzione Snapshot](#11-integrazione-della-funzione-snapshot)
12. [Accessor esportati](#12-accessor-esportati)
13. [Integrazione con il ciclo di task di LVGL](#13-integrazione-con-il-loop-del-task-lvgl)
14. [Matrice di confronto delle schede](#14-matrice-di-confronto-delle-schede)
15. [Concorrenza e sicurezza dei thread](#15-concorrenza-e-sicurezza-dei-thread)
16. [Moduli correlati](#16-moduli-correlati)

---

## 1. Scopo

Il modulo `bsp_board_initialization_lvgl` ha un solo compito: portare LVGL in uno **stato pronto per il rendering** dopo che l'hardware fisico del display è stato inizializzato. In particolare:

- Chiama `lv_init()` per inizializzare la libreria LVGL.
- Crea l'oggetto logico LVGL `lv_display_t` e lo collega all'handle del pannello hardware.
- Alloca i buffer di disegno dalla regione di memoria più appropriata (IRAM/PSRAM con supporto DMA o SPIRAM) e configura la pipeline di rendering parziale di LVGL.
- Installa un `esp_timer` periodico che chiama `lv_tick_inc()` per far avanzare il clock interno a millisecondi di LVGL.
- Collega il meccanismo di completamento del flush adatto alla scheda (callback SPI, callback ISR i80 o semaforo VSYNC RGB) in modo che `lv_display_flush_ready()` di LVGL venga chiamato al momento giusto.
- Registra tutti i dispositivi di input logici (`lv_indev_t`): touch, pulsanti, encoder, interruttori e potenziometro, in base ai flag delle funzionalità della scheda.

Non **possiede** il driver dell'hardware del display (gestito dalla sezione display di [`bsp_board_initialization.md`](bsp_board_initialization.md)) né il driver del controller touch. Questi livelli vengono eseguiti prima; `init_lvgl()` utilizza gli handle che trovano già inizializzati.

---

## 2. Posizione nella gerarchia della BSP

```mermaid
graph TD
    HAL["Livello di astrazione hardware (BSP)"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← modulo corrente"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()` (in [`bsp_board_initialization.md`](bsp_board_initialization.md)) coordina l'ordine delle chiamate:

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_touch_controller()        (touch layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` deve essere eseguita **dopo** l'inizializzazione del driver del display e del controller touch, perché interroga i loro handle.

---

## 3. Schede supportate

| ID scheda | Driver display | Interfaccia | IC touch | Input extra |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB parallelo | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | Pulsanti (3), Encoder, Interruttore (4 posizioni), Potenziometro |

---

## 4. Funzioni principali

### 4.1 `init_lvgl()`

**Firma:** `static esp_err_t init_lvgl(void)`  
**Ambito:** `static` — interno al `board_init.c` di ciascuna scheda.

Questa funzione esegue l'intera sequenza di configurazione di LVGL. Viene chiamata una volta durante `board_init()` e restituisce `ESP_OK` in caso di successo oppure un specifico codice `esp_err_t` in caso di errore. Qualsiasi errore è fatale: `board_init()` propagazione dell'errore e il firmware non viene avviato.

**Responsabilità:**

| Passaggio | LVGL / ESP-IDF API | Note |
|---|---|---|
| 1. Inizializzazione della libreria | `lv_init()` | Deve essere la prima chiamata LVGL |
| 2. Ottieni handle del panel | Getter specifico della scheda | ad es. `ili9341_spi_get_panel_handle()` |
| 3. Crea display | `lv_display_create(W, H)` | Oggetto display logico |
| 4. Alloca buffer | `heap_caps_malloc()` | DMA o SPIRAM a seconda della scheda |
| 5. Configura i buffer | `lv_display_set_buffers()` | Modalità di rendering parziale |
| 6. Imposta formato colore | `lv_display_set_color_format()` | Sempre `LV_COLOR_FORMAT_RGB565` |
| 7. Imposta callback di flush | `lv_display_set_flush_cb()` | Punta a `lvgl_flush_cb` |
| 8. Crea timer di tick | `esp_timer_create()` + `esp_timer_start_periodic()` | Si attiva ogni `LVGL_TICK_PERIOD_MS` ms |
| 9. Registra il meccanismo di flush completato | Specifico dell'interfaccia | callback SPI / ISR i80 / semaforo VSYNC RGB |
| 10. Registra i dispositivi di input | `lv_indev_create()` per dispositivo | Touch sempre presente se `ESP3D_TOUCH_FEATURE` |

### 4.2 `increase_lvgl_tick()`

**Firma:** `static void increase_lvgl_tick(void *arg)`  
**Chiamata da:** callback periodica di `esp_timer` — eseguita in un task timer ad alta priorità, **non** nel task LVGL.

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

Questa è la funzione più semplice del modulo. Fa avanzare il contatore monotono di millisecondi di LVGL. LVGL la usa internamente per le animazioni, il debouncing e la pianificazione dei timer. Il periodo del timer (`LVGL_TICK_PERIOD_MS`) è definito in `tasks_def.h` ed è tipicamente **5 ms**.

> ⚠️ **Vincolo critico:** `lv_tick_inc()` è la sola API di LVGL la cui chiamata è sicura dall'esterno del task LVGL. Tutte le altre chiamate LVGL richiedono di detenere `lvgl_api_lock`. Questa funzione non acquisisce il lock di proposito.

---

## 5. Flusso di inizializzazione di LVGL

```mermaid
flowchart TD
    START([board_init chiamato]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\nset brightness to 0]
    BL --> DRVCFG[Display driver configure\ne.g. ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[Get panel handle\nfrom display driver]
        PH --> CD[lv_display_create W x H pixel]
        CD --> ALLOC

        subgraph ALLOC["Allocazione buffer"]
            direction LR
            SB[Single Buffer\nheap_caps_malloc buf1]
            DB[Double Buffer\nheap_caps_malloc buf1 and buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nmodalità di rendering PARTIAL]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create e avvio\nincrease_lvgl_tick ogni N ms]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["Meccanismo di flush completato"]
            direction TB
            SPI_CB["SPI: registra on_color_trans_done\n→ notify_lvgl_flush_ready"]
            I80_CB["i80: registra i80_flush_ready_cb\n→ lv_display_flush_ready"]
            RGB_SEM["RGB: registra on_vsync\n→ coppia di semafori VSYNC"]
        end

        FLUSH_DONE --> INDEV[Registra lv_indev_t\ntouch / pulsanti / encoder / interruttori / potenziometri]
        INDEV --> DONE([return ESP_OK])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set al livello predefinito]
    BL2 --> FINISH([board_init completato])
```

---

## 6. Varianti dell'interfaccia del display

Tutti e tre i tipi di bus del display sono gestiti all'interno di `init_lvgl()`, ma la segnalazione del completamento del flush differisce notevolmente.

### 6.1 Pannelli SPI

**Schede:** `esp32s3_bzm_tft35_gt911` (ST7796), `pibot_pendant_v1_0` (ILI9341)

Per SPI, il layer `esp_lcd` di ESP-IDF fornisce una callback `on_color_trans_done` attivata dall'ISR SPI quando un trasferimento DMA si completa.

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL
    participant FCB as lvgl_flush_cb
    participant HW as Hardware SPI DMA
    participant ISR as ISR on_color_trans_done
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler attiva il flush
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: Trasferimento DMA in corso
    HW-->>ISR: Interruzione di trasferimento completato
    ISR->>NLF: La callback viene eseguita
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: Il prossimo ciclo di rendering può iniziare
```

La callback viene registrata in `init_lvgl()`:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

La callback stessa è minimale: si limita a inoltrare la notifica di flush pronto a LVGL usando l'handle del display passato come `user_ctx`:

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Pannelli Intel 8080 (i80)

**Schede:** `esp32s3_hmi43v3` (RM68120), `esp32s3_zx3d50ce02s_usrc_4832` (ST7796 i80)

Il driver del bus i80 notifica il BSP tramite un puntatore diretto a una callback void (non un `esp_lcd_panel_io_callbacks_t`), che il BSP registra quando configura il driver del display. Il modulo del driver del display chiama `i80_flush_ready_cb()` dal proprio contesto ISR.

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL
    participant FCB as lvgl_flush_cb
    participant DRV as Driver display i80
    participant ISR as ISR DMA completato
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler attiva il flush
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: Trasferimento DMA i80
    DRV-->>ISR: Trasferimento completato
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

La callback usa direttamente il puntatore statico `lvgl_display` a livello di modulo (non ha un `user_ctx`):

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> È per questo che `lvgl_display` deve essere inizializzato prima che il driver del display esegua qualsiasi trasferimento. In pratica `i80_flush_ready_cb` viene invocato solo dopo che `init_lvgl()` ha impostato `lvgl_display`.

### 6.3 Pannelli RGB paralleli

**Scheda:** `esp32s3_8048s070c` (EK9716)

I pannelli RGB trasmettono i dati dei pixel in modo continuo da un singolo frame buffer condiviso. LVGL scrive i tile renderizzati in quel buffer mentre il pannello sta eseguendo attivamente la scansione: senza sincronizzazione ciò provoca uno strappo visibile dell'immagine. La soluzione è una **coppia di semafori VSYNC**:

| Semaforo | Direzione | Significato |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL segnala di aver terminato la scrittura del tile |
| `sem_vsync_end` | ISR → LVGL | ISR segnala che è arrivato il periodo di blanking VSYNC |

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL (Core 1)
    participant FCB as lvgl_flush_cb
    participant PANEL as DMA del pannello RGB
    participant ISR as disp_on_vsync_event (ISR)

    Note over PANEL: Scansione continua del frame buffer
    LVGL->>FCB: Tile di rendering pronto, flush attivato
    FCB->>FCB: Opzionale: lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive (tile pronto)
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR (attende il tile)
    Note over ISR: Inizio dell'intervallo di blanking VSYNC
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake (blocca fino al VSYNC)
    FCB->>PANEL: esp_lcd_panel_draw_bitmap (finestra sicura)
    FCB->>LVGL: lv_display_flush_ready
```

Entrambi i semafori vengono creati come semafori binari in `init_lvgl()`:

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

La callback VSYNC viene registrata sul pannello RGB:

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **Nota sulla memoria:** su `esp32s3_8048s070c` i buffer di disegno vengono allocati dalla **SPIRAM** (`MALLOC_CAP_SPIRAM`) perché il grande framebuffer RGB esaurisce l'IRAM con supporto DMA. Tutte le altre schede usano `MALLOC_CAP_DMA`.

---

## 7. Strategia di allocazione del framebuffer

LVGL funziona in **modalità di rendering parziale** (`LV_DISPLAY_RENDER_MODE_PARTIAL`). Renderizza una porzione rettangolare alla volta nel buffer di disegno, quindi la invia all'hardware. Il dimensionamento dei buffer bilancia quindi l'uso della memoria con la frequenza dei flush.

```mermaid
graph LR
    subgraph "Calcolo della dimensione del buffer"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\nor DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 byte"]
        W --> SIZE["draw_buf_size\n= W x Lines x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "Selezione della regione di memoria"
        direction TB
        DMA["MALLOC_CAP_DMA\nSPI and i80 boards"]
        PSRAM["MALLOC_CAP_SPIRAM\nRGB board: 8048s070c only"]
    end

    subgraph "Numero di buffer"
        direction TB
        SINGLE["Single buffer\nbuf2 = NULL"]
        DOUBLE["Double buffer\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

**Double buffering** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) consente a LVGL di eseguire il rendering in un buffer mentre il DMA trasferisce l'altro, migliorando il throughput al costo di raddoppiare il consumo di memoria dei buffer di disegno.

Tutti i fallimenti di allocazione vengono verificati e registrati:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

Se l'allocazione del secondo buffer fallisce quando il double buffering è abilitato, `lvgl_buf1` viene liberato prima del ritorno per prevenire una perdita di memoria.

---

## 8. Timer di tick

LVGL richiede un contatore di millisecondi a incremento monotono per far funzionare timer, animazioni e debounce degli input.

```mermaid
sequenceDiagram
    participant ET as esp_timer (attività ad alta priorità)
    participant TK as increase_lvgl_tick
    participant LV as Interni di LVGL
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop Ogni LVGL_TICK_PERIOD_MS (tipicamente 5 ms)
        ET->>TK: Genera la callback
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop Ciclo dell'attività UI (ritardo adattivo ~5-100 ms)
        UIT->>LH: lv_timer_handler()
        LH->>LV: Verifica con lv_tick_get() i timer in scadenza
        LH-->>UIT: Restituisce i ms fino al prossimo timer in scadenza
    end
```

Il timer viene creato e avviato una sola volta in `init_lvgl()`:

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` è definito in `tasks_def.h`. L'`esp_timer` viene attivato da un task FreeRTOS dedicato a priorità elevata, in modo indipendente dal task LVGL. Questo garantisce che il clock di LVGL avanzhi anche quando `lv_timer_handler()` viene ritardato.

---

## 9. Registrazione dei dispositivi di input

I dispositivi di input vengono registrati alla fine di `init_lvgl()`. Ogni dispositivo di input LVGL (`lv_indev_t`) viene creato, ne vengono impostati il tipo e la callback di lettura e viene associato al display logico.

```mermaid
graph TD
    INIT[fine di init_lvgl]

    subgraph "Tutte le schede con ESP3D_TOUCH_FEATURE"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\nperiodo del timer di lettura = 10 ms"]
    end

    subgraph "solo pibot_pendant_v1_0"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 punti virtuali a -1,-1"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\nRallentamento velocità adattivo"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 punti virtuali a -1,-1"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\nSoglia ADC adattiva"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**La frequenza di polling del touch** è impostata esplicitamente a 10 ms (sovrascrivendo il periodo di aggiornamento predefinito di LVGL) per evitare di perdere cicli rapidi di pressione/rilascio:

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**I dispositivi a pulsante e interruttore** usano `LV_INDEV_TYPE_BUTTON` con coordinate di punto virtuale `{-1, -1}` — gli eventi vengono inviati direttamente alla schermata attiva tramite `lv_obj_send_event()`, bypassando il meccanismo di hit-test di LVGL. Le implementazioni delle callback di lettura si trovano in [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md).

**L'encoder** usa un modello di velocità adattivo: l'intervallo tra gli eventi viene misurato e confrontato con tre soglie di velocità (`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`), selezionando intervalli minimi di 80 / 40 / 20 / 10 ms. Un massimo di 5 eventi viene inviato per ogni chiamata della callback di lettura, per evitare di sovraccaricare LVGL.

**Il potenziometro** usa una soglia ADC adattiva: una soglia più alta (`POT_WAKE_THRESHOLD_MAPPED`) viene applicata dopo un periodo di inattività configurabile (`POT_INACTIVITY_THRESHOLD_MS`) per sopprimere le oscillazioni di rumore dell'ADC quando la manopola non viene ruotata. Il rilevamento del cambio di direzione riduce la soglia durante l'uso attivo, per una risposta rapida.

---

## 10. Integrazione con Activity Manager

Ogni callback di lettura degli input si integra con `activity_manager` per implementare un flusso di riduzione della luminosità dello schermo / risveglio. Il modello è coerente in tutti i tipi di input:

```mermaid
flowchart TD
    READ[Leggere lo stato hardware grezzo]
    TRANSITION{State transition\ndetected?}
    PROCESS[activity_process_event]
    WAKEUP{Returns false?\nSystem was sleeping}
    CONSUME[Consume event\ndata.state = RELEASED\nSet consumed_for_wakeup = true]
    NORMAL[Report event normally\ndata.state = PRESSED or KEY]
    RELEASE_CHECK{Release of a\nconsumed press?}
    IGNORE[Ignore release\nClear consumed_for_wakeup]
    REPORT_RELEASE[Report release normally\ncall activity_process_event]
    NOOP[Report current state only\nno activity notification]

    READ --> TRANSITION
    TRANSITION -->|Nessuna transizione| NOOP
    TRANSITION -->|Nuova pressione o tasto| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|Sì - pressione di risveglio| CONSUME
    WAKEUP -->|No - pressione normale| NORMAL
    TRANSITION -->|Rilascio| RELEASE_CHECK
    RELEASE_CHECK -->|Sì - pressione consumata| IGNORE
    RELEASE_CHECK -->|No - rilascio normale| REPORT_RELEASE
```

L'invariante chiave: **il primo touch/premizione dopo un risveglio viene consumato e non viene mai inoltrato a LVGL**. Questo impedisce interazioni accidentali con l'interfaccia utente quando l'utente vuole semplicemente svegliare il display. La variabile statica `touch_consumed_for_wakeup` (e `button_consumed_for_wakeup[]` per le schede con più pulsanti) tiene traccia di questo attraverso le invocazioni della callback di lettura.

---

## 11. Integrazione della funzione Snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato in fase di compilazione, `lvgl_flush_cb` intercetta i dati dei pixel durante il flush e li scrive in un file. In questo modo viene catturato il contenuto grezzo del framebuffer senza un'operazione di readback DMA separata.

```mermaid
flowchart LR
    FCB[lvgl_flush_cb chiamato] --> SNP{g_snapshot.ongoing?}
    SNP -->|No| SKIP[Proceed with\nnormal flush]
    SNP -->|Sì| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|Non acquisito| SKIP
    MUTEX -->|Acquisito| WRITE[Write pixel data in\n120-byte chunks to\ng_snapshot.file]
    WRITE --> CHECK{bytes_written\n== total_bytes?}
    CHECK -->|Errore o ferror| ERR[Set error flag\nClear ongoing flag]
    CHECK -->|OK| COUNT[Incrementa captured_pixels]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels?}
    COMPLETE -->|Sì| DONE[Azzera il flag ongoing\nsnapshot completato]
    COMPLETE -->|No| REL[xSemaphoreGive\ncontinua la cattura]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

Lo snapshot viene scritto in **chunk di 120 byte** per evitare allocazioni sullo stack di grandi dimensioni nella callback di flush. Il mutex viene acquisito in modo non bloccante (`timeout = 0`) affinché un flush perso non blocchi il task LVGL; in tal caso il chunk viene saltato silenziosamente.

Per ulteriori dettagli sulla macchina a stati dello snapshot (`g_snapshot`, `snapshot_state_t`), consulta l'header dello snapshot BSP in `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`.

---

## 12. Accessor esportati

Il file `board_init.c` di ogni scheda espone un insieme di funzioni C `extern` che consentono al livello superiore dell'interfaccia (`ESP3DXUi`, `tft_ui_task`) di interagire con LVGL senza dipendere dalle funzioni statiche interne:

| Funzione | Restituisce | Guardia | Scopo |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | L'oggetto display LVGL logico |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | Lucchetto di mutua esclusione per tutte le chiamate API di LVGL |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | Handle del dispositivo di input touch |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | Dispositivo di input dei pulsanti (solo pibot) |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Dispositivo di input dell'encoder (solo pibot) |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Dispositivo di input degli interruttori (solo pibot) |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Dispositivo di input del potenziometro (solo pibot) |

Tutti gli accessor restituiscono `NULL` quando `ESP3D_DISPLAY_FEATURE` è disabilitato o il flag della funzione corrispondente non è impostato, consentendo a chi li chiama di verificare la disponibilità dell'hardware a runtime.

---

## 13. Integrazione con il loop del task LVGL

Dopo che `board_init()` ha terminato, `ESP3DXUi` avvia `tft_ui_task` (definito in `main/display/esp3d_x_ui.cpp`). Questo task è l'**unico contesto** che chiama `lv_timer_handler()`.

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task (Core 1)
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick (ISR del timer)

    BI->>BI: init_lvgl() completato
    Note over BI: LVGL pronto, timer di tick in esecuzione
    BI-->>XUI: board_init restituisce ESP_OK
    XUI->>UIT: xTaskCreatePinnedToCore (Core 1)

    loop Ogni 5-100 ms (adattivo)
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: ms fino al timer successivo
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay(clamped 5-100 ms)
    end
```

Il `tft_ui_task` segnala anche la sequenza di avvio tramite `notifyFirstFrameRendered()` dopo il primo ciclo di rendering completo, sbloccando qualsiasi logica di avvio che deve attendere che il display sia visibile.

---

## 14. Matrice di confronto delle schede

| Proprietà | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| Interfaccia display | RGB | SPI | i80 | i80 | SPI |
| Driver display | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| Meccanismo flush-done | Semaphore VSYNC | Callback SPI DMA | Callback ISR i80 | Callback ISR i80 | Callback SPI DMA |
| Memoria buffer | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| Doppio buffer | Configurabile | Configurabile | Configurabile | Configurabile | Configurabile |
| IC touch | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| Scala coordinate touch | Scala a DISPLAY_W/H | Diretta | Diretta | Diretta | Diretta |
| Pulsanti registrati | — | — | — | — | 3 |
| Encoder registrato | — | — | — | — | ✓ |
| Switch a 4 posizioni registrato | — | — | — | — | ✓ |
| Potenziometro registrato | — | — | — | — | ✓ |
| IO Expander richiesto | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ Limitazione PCLK | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs` (solo pannello RGB)

Quando `ESP3D_PATCH_FS_ACCESS_RELEASE` è abilitato su `esp32s3_8048s070c`, gli accessi alla scheda SD riducono il clock dei pixel del pannello RGB a `DISPLAY_PATCH_FS_FREQ_HZ` per evitare conflitti sul bus, per poi ripristinarlo a `DISPLAY_PCLK_FREQ_HZ` al rilascio. Dopo ogni transizione viene applicata una breve `vTaskDelay`. Queste funzioni sono chiamate dal livello del filesystem e non fanno parte di `init_lvgl()` stesso.

---

## 15. Concorrenza e sicurezza dei thread

```mermaid
graph TD
    subgraph "Core 0"
        C0["Task di rete / BT / seriale\n(nessun accesso a LVGL)"]
    end

    subgraph "Core 1"
        UIT["tft_ui_task\nlv_timer_handler - richiede lock\nesp3dXValues.handle - richiede lock"]
    end

    subgraph "Timer task (alta priorità)"
        TK["increase_lvgl_tick\nlv_tick_inc - lock non necessario\nISR-safe per design di LVGL"]
    end

    subgraph "Contesto ISR"
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nChiamata LVGL ISR-safe"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nChiamata LVGL ISR-safe"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\nSolo API ISR di FreeRTOS"]
    end

    LOCK["lvgl_api_lock\n_lock_t (mutex C11)"]

    UIT -->|acquisire prima / rilasciare dopo| LOCK
    TK -.->|nessun lock necessario| LOCK
    ISR1 -.->|chiamata LVGL sicura da ISR| LOCK
    ISR2 -.->|chiamata LVGL sicura da ISR| LOCK
    ISR3 -.->|nessuna chiamata LVGL eseguita| LOCK
```

**Regole per gli sviluppatori:**

1. **`lv_tick_inc()`** — può essere chiamata da qualsiasi contesto, inclusa l'ISR, senza necessità di lock.
2. **`lv_display_flush_ready()`** — LVGL la documenta come sicura nel contesto ISR.
3. **Tutte le altre API `lv_*`** — devono essere chiamate con `lvgl_api_lock` detenuto (`_lock_acquire` / `_lock_release`).
4. **Non chiamare mai LVGL da `board_init()` stesso** — `init_lvgl()` configura le strutture ma non avvia il loop di rendering. `tft_ui_task` non è ancora stato avviato in quel momento, quindi durante l'inizializzazione non serve alcun lock.
5. **Non eseguire operazioni pesanti all'interno delle callback di lettura input** — vengono eseguite dentro `lv_timer_handler()` mentre il lock LVGL è detenuto, con un impatto diretto sul frame rate. Vedi i vincoli LVGL in `CLAUDE.md`.

---

## 16. Moduli correlati

| Modulo | Relazione |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | Genitore — orchestra `init_lvgl()` all'interno di `board_init()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Dipendenza — fornisce il pannello ILI9341 / ST7796 e gli handle IO utilizzati da `init_lvgl()` |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Dipendenza — fornisce gli handle del pannello RM68120 / ST7796-i80 e la notifica di flush completato |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Dipendenza — fornisce l'handle del pannello RGB EK9716 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Dipendenza — driver GT911, FT5x06, FT6336U inizializzati prima di `init_lvgl()` |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | Dipendenza — driver `phy_buttons`, `phy_encoder`, `phy_switch`, `phy_potentiometer` |
| [`bsp_control_events.md`](bsp_control_events.md) | Collega — definisce `control_event_t`, codici di evento LVGL personalizzati usati nelle callback di input |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | Dipendenza — l'espander TCA9554 su `hmi43v3` deve essere attivo prima del touch e del display |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | Dipendenza — driver del bus I2C (`bus_i2c_init`) usato dall'inizializzazione del controller touch |
| [`bsp.md`](bsp.md) | Panoramica BSP di primo livello — mappa completa del livello di astrazione hardware |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Riferimento sull'architettura — modello driver SPI vs RGB, calcoli dell'orientamento, convenzioni dei pixel in `gfx.c` |
