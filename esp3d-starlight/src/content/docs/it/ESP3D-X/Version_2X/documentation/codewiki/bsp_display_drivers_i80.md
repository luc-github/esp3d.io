---
title: "Driver BSP per display — bus parallelo Intel 8080 (i80)"
---

# Driver BSP per display — bus parallelo Intel 8080 (i80)

## Introduzione

Il modulo `bsp_display_drivers_i80` fornisce driver specifici del produttore per pannelli LCD collegati tramite il **bus parallelo Intel 8080 (i80) a 8 o 16 bit**, noto anche come interfaccia parallela 8080. Questi driver vengono utilizzati sulle schede ESP32-S3 in cui le esigenze di banda del display superano ciò che SPI può fornire, ma in cui l'interfaccia parallela RGB, più impegnativa, non è disponibile o non è necessaria.

Sono supportate due famiglie di controller:

| Driver | Controller | Scheda |
|--------|-----------|-------|
| `disp_rm68120` | RM68120 (codifica dei comandi i80 a 16 bit) | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796 (i80 a 8 bit standard) | `esp32s3_zx3d50ce02s_usrc_4832` |

Entrambi i driver si collocano nel [livello di astrazione hardware BSP](bsp_bsp_board_initialization.md) e incapsulano il framework `esp_lcd` di ESP-IDF. I corrispondenti driver basati su SPI sono documentati in [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md). I driver per pannelli paralleli RGB si trovano in [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md).

---

## Architettura

### Modello a livelli

Ogni driver i80 è suddiviso in due livelli:

```mermaid
graph TD
    subgraph BSP["Livello BSP (board_init.c)"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[Handle del panel]
    end

    subgraph WRAPPER["Livello wrapper (disp_rm68120.c / disp_st7796_i80.c)"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[ISR di on_color_trans_done] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["Livello del pannello (rm68120_panel.c / st7796_i80_panel.c)"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **Livello wrapper** — Crea il bus i80, il panel IO e gli oggetti del pannello. Installa la callback ISR che instrada l'interruzione di completamento del trasferimento DMA verso il segnale flush-ready di LVGL. Espone le funzioni accessorie `_get_panel_handle()` e `_get_io_handle()` per la funzione `init_lvgl` del BSP.
- **Livello del pannello** — Implementa l'interfaccia a dispatch virtuale standard `esp_lcd_panel_t` (`init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `set_gap`, `invert_color`, `disp_on_off`, `del`). Ogni funzione invia i comandi appropriati al controller tramite l'handle IO i80.

---

### Mappa dei componenti

```mermaid
graph LR
    subgraph RM68120
        RM_CFG["disp_rm68120_config.h\ndisp_rm68120_config_t\ndisp_rm68120_orientation_t\ndisp_rm68120_flush_ready_cb_t"]
        RM_WRAP["disp_rm68120.c\ndisp_rm68120_configure()\ndisp_rm68120_get_io_handle()\ndisp_rm68120_get_panel_handle()"]
        RM_PANEL["rm68120_panel.c\nrm68120_panel_t\nesp_lcd_new_panel_rm68120()\npanel_rm68120_*()"]
        RM_CFG --> RM_WRAP
        RM_CFG --> RM_PANEL
        RM_WRAP --> RM_PANEL
    end

    subgraph ST7796_I80
        ST_CFG["disp_st7796_i80_config.h\ndisp_st7796_i80_config_t\ndisp_st7796_i80_orientation_t\ndisp_st7796_i80_flush_ready_cb_t"]
        ST_WRAP["disp_st7796_i80.c\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_io_handle()\ndisp_st7796_i80_get_panel_handle()"]
        ST_PANEL["st7796_i80_panel.c\nst7796_i80_panel_t\nesp_lcd_new_panel_st7796_i80()\npanel_st7796_i80_*()"]
        ST_CFG --> ST_WRAP
        ST_CFG --> ST_PANEL
        ST_WRAP --> ST_PANEL
    end

    HMI["esp32s3_hmi43v3\nboard_init.c"] --> RM_WRAP
    ZX["esp32s3_zx3d50ce02s_usrc_4832\nboard_init.c"] --> ST_WRAP
```

---

## Strutture di configurazione

Entrambi i driver usano strutture di configurazione che raggruppano le tre sotto-strutture di configurazione native `esp_lcd` di ESP-IDF. Le assegnazioni dei pin **non** sono memorizzate qui: provengono da costanti specifiche della scheda definite in `board_init.c` e passate al momento dell'inizializzazione.

### `disp_rm68120_config_t`

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data pins, clock frequency, data width
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC, command bits, color space
    esp_lcd_panel_dev_config_t    panel_config;  // Reset GPIO, RGB order, bits-per-pixel
    disp_rm68120_orientation_t    orientation;   // PORTRAIT / LANDSCAPE / *_INVERTED
    uint16_t                      hor_res;       // Horizontal resolution (pixels)
    uint16_t                      ver_res;       // Vertical resolution (pixels)
} disp_rm68120_config_t;

typedef void (*disp_rm68120_flush_ready_cb_t)(void);  // ISR-safe flush-complete signal
```

### `disp_st7796_i80_config_t`

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;
    esp_lcd_panel_io_i80_config_t io_config;
    esp_lcd_panel_dev_config_t    panel_config;
    disp_st7796_i80_orientation_t orientation;
    uint16_t                      hor_res;
    uint16_t                      ver_res;
} disp_st7796_i80_config_t;

typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

Entrambe le strutture sono **identiche nella forma** e differiscono solo per il tipo di enum dell'orientamento, consentendo agli autori delle schede di seguire lo stesso schema nel passaggio a una nuova scheda i80.

### Orientamenti supportati

| Valore enum | Rotazione | MADCTL `MV` | Note |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | Orientamento nativo del pannello |
| `*_ORIENTATION_LANDSCAPE` | 90° | impostato | Scambio Larghezza ↔ Altezza |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | MY + MX impostati |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | impostato | MY + MX + MV |

---

## API del livello wrapper

Entrambi i wrapper espongono un'API pubblica a tre funzioni che segue la stessa convenzione.

### RM68120

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120.c

esp_err_t disp_rm68120_configure(
    const disp_rm68120_config_t *config,
    disp_rm68120_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_rm68120_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### ST7796 i80

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80.c

esp_err_t disp_st7796_i80_configure(
    const disp_st7796_i80_config_t *config,
    disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_st7796_i80_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

La funzione `configure` viene chiamata **una sola volta** durante `board_init`. Chiamarla una seconda volta restituisce immediatamente `ESP_FAIL`: entrambi i wrapper mantengono un puntatore statico `_panel_handle` e impediscono la ri-inizializzazione. Le due funzioni `get_*` restituiscono gli handle memorizzati staticamente e registrano un errore se vengono chiamate prima di `configure`.

---

## Livello del pannello — Strutture interne

### `rm68120_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;          // Must be first — vtable pointer
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    uint16_t                  width;         // Logical width after orientation mapping
    uint16_t                  height;        // Logical height after orientation mapping
    uint8_t                   dir;           // scr_dir_t — one of 8 scan directions
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (0x3600)
    uint8_t                   colmod_cal;    // COLMOD register (0x3A00)
} rm68120_panel_t;
```

Il campo `dir` memorizza una delle otto direzioni di scansione `scr_dir_t` (ad es. `SCR_DIR_LRTB`, `SCR_DIR_TBLR`) derivata dall'orientamento scelto al momento della costruzione. Si tratta di un concetto specifico del RM68120: la direzione di scansione del controller e il registro MADCTL vengono impostati insieme per ottenere l'ordine corretto dei pixel per ogni rotazione, con `width` e `height` invertiti negli orientamenti orizzontali.

### `st7796_i80_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (LCD_CMD_MADCTL)
    uint8_t                   colmod_cal;    // COLMOD register (LCD_CMD_COLMOD)
} st7796_i80_panel_t;
```

La struttura dello ST7796 è più semplice — l'orientamento viene applicato dal livello wrapper tramite `esp_lcd_panel_swap_xy` dopo `panel_init`, invece di essere codificato all'interno della struct del panel in fase di costruzione.

---

## Flusso dei dati: dal flush di LVGL al display

Il ciclo di flush è il percorso critico in tempo reale. Deve completarsi tempestivamente per evitare che il tick timer di LVGL blocchi il task UI sul Core 1.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant BSP  as lvgl_flush_cb (BSP)
    participant DRV  as panel_draw_bitmap
    participant DMA  as Motore DMA I80
    participant ISR  as on_color_trans_done (ISR)
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: Render completato, lv_area_t da ridisegnare
    BSP->>BSP: Scambio di byte RGB565 opzionale (DISPLAY_SWAP_COLOR_FLAG)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: Invia i registri della finestra CASET / RASET
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: Interruzione di fine trasferimento DMA
    ISR->>CB: flush_ready_cb() tramite user_ctx
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: Segna il display come pronto, il frame successivo può iniziare
```

**Punti chiave:**
- `on_color_trans_done` viene invocato dal **contesto ISR** (interruzione DMA del bus i80). Il `flush_ready_cb` memorizzato deve essere sicuro per il contesto ISR. `lv_display_flush_ready` è sicuro per il contesto ISR in LVGL v9.
- `esp_lcd_panel_draw_bitmap` blocca durante l'invio dei parametri del comando CASET/RASET, poi avvia in modo asincrono il trasferimento DMA dei pixel e ritorna.
- LVGL **non** deve modificare `px_map` finché non riceve `lv_display_flush_ready`.
- Quando la funzione snapshot è abilitata, `lvgl_flush_cb` intercetta `px_map` prima della chiamata di disegno per catturare i dati grezzi dei pixel in un file sul filesystem.

---

## Differenze nella codifica dei comandi

I due controller differiscono fondamentalmente nel modo in cui i comandi vengono indirizzati sul bus i80:

### RM68120 — codifica dell'indirizzo a 16 bit

Lo RM68120 usa una **parola di comando a 16 bit** in cui il byte alto è l'indirizzo del registro e il byte basso è il sub-indice per i registri multi-byte. I comandi sono costruiti con lo schema di shift `<< 8`:

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

Questa codifica a 16 bit richiede che `bus_config` sia configurato per una larghezza di dati a 16 bit e che `io_config.lcd_cmd_bits` corrisponda al modello di indirizzamento del controller.

### ST7796 i80 — comandi standard a 8 bit

Lo ST7796 usa comandi LCD standard a singolo byte, coerenti con la variante SPI dello stesso controller. Gli indirizzi di colonna e di riga sono impacchettati in un'unica transazione di parametri da 4 byte:

```c
// CASET as a single 4-byte parameter block
esp_lcd_panel_io_tx_param(io, LCD_CMD_CASET,
    (uint8_t[]){
        (x_start >> 8) & 0xFF, x_start & 0xFF,
        ((x_end - 1) >> 8) & 0xFF, (x_end - 1) & 0xFF,
    }, 4);
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR, color_data, len);
```

---

## Sequenze di inizializzazione

### Inizializzazione RM68120

Il RM68120 richiede un'ampia sequenza di registri specifica del produttore in `rm68120_reg_config()` prima che il pannello possa essere utilizzato:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[Allocare rm68120_panel_t]
    B --> C[Configurare il GPIO di reset]
    C --> D[Mappare l'orientamento in dir + madctl_val + scambio width/height]
    D --> E[Impostare colmod_cal da bits_per_pixel]
    E --> F[Collegare i puntatori alle funzioni della vtable]
    F --> G[Restituire l'handle del pannello]
    G --> H[panel_rm68120_reset]
    H --> I[Commutare il GPIO per 20ms su ogni fronte\no SWRESET software + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\nabilitazione pagina + tabelle gamma\n+ alimentazione + VCOM + timing]
    K --> L[SLPOUT + ritardo di 100ms]
    L --> M[MADCTL - direzione di scansione]
    M --> N[COLMOD - formato pixel]
    N --> O[DISPON]
```

`rm68120_reg_config` invia circa 200 scritture di registri su più pagine del produttore:

| Intervallo di registri | Scopo |
|---|---|
| `F000–F004` | Abilitazione pagina (sblocco dei registri del produttore) |
| `D1xx–D6xx` | Curve di correzione gamma a 6 canali (52 punti ciascuna, polarità positive e negative di R/G/B) |
| `B0xx–B2xx` | Impostazione della tensione AVDD |
| `B1xx` | Impostazione della tensione AVEE |
| `B6xx–B9xx` | Boost AVDD / AVEE / VCL |
| `BAxx` | Tensione VGLX |
| `BCxx–BDxx` | Tensioni di riferimento gamma (VGMP / VGMN) |
| `BE01` | Livello VCOM |
| `B700, C80x` | Controllo Gate EQ e timing del display |
| `3500` | Abilitazione del segnale TE (tearing effect) |
| `3A00` | COLMOD (formato dei pixel) |
| `3600` | Memory Data Access Control (MADCTL) |

### Inizializzazione ST7796 i80

Lo ST7796 utilizza una sequenza minima, identica nella struttura alla sua controparte SPI:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[Allocare st7796_i80_panel_t]
    B --> C[Configurare il GPIO di reset]
    C --> D[Mappare l'ordine RGB su madctl_val]
    D --> E[Impostare colmod_cal da bits_per_pixel]
    E --> F[Collegare i puntatori di funzione della vtable]
    F --> G[Restituire l'handle del pannello]
    G --> H[panel_st7796_i80_reset]
    H --> I[Toggle GPIO 10ms per ogni fronte\no SW SWRESET + 20ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[Wrapper: invert_color true]
    O --> P[Wrapper: swap_xy se in modalità orizzontale]
```

---

## Riferimento delle operazioni del pannello

Tutte le operazioni seguono il contratto della vtable `esp_lcd_panel_t`. Entrambi i driver implementano l'insieme completo:

| Operazione | Funzione RM68120 | Funzione ST7796 i80 | Note |
|-----------|-----------------|---------------------|-------|
| Elimina | `panel_rm68120_del` | `panel_st7796_i80_del` | Rilascia il GPIO di reset, libera la struct |
| Reset | `panel_rm68120_reset` | `panel_st7796_i80_reset` | HW (GPIO) o SW (SWRESET) |
| Inizializzazione | `panel_rm68120_init` | `panel_st7796_i80_init` | Invia la sequenza di inizializzazione del produttore |
| Disegna bitmap | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| Inverti colore | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| Specchia | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | Bit MX / MY in MADCTL |
| Scambia XY | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | Bit MV in MADCTL |
| Imposta gap | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | Offset delle coordinate (x_gap, y_gap) |
| Display on/off | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### Disegna bitmap — calcolo dell'indirizzo della finestra

Entrambi i driver applicano l'offset `x_gap`/`y_gap` prima di inviare l'indirizzo della finestra:

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

Il meccanismo gap gestisce gli offset tra risoluzione fisica e logica quando l'area attiva di un pannello non inizia all'indirizzo 0,0 del controller. Consulta [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per il contesto più ampio sul design dell'orientamento e del gap.

---

## Integrazione delle schede

### `esp32s3_hmi43v3` — RM68120

```
board_init()
 ├── activity_manager_init()
 ├── init_io_expander()                    ← TCA9554/CH422G: reset/power-enable lines
 ├── disp_rm68120_configure(               ← create i80 bus + RM68120 panel
 │       &disp_rm68120_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()               ← see bsp_touch_controllers.md
 └── init_lvgl()
      ├── lv_init()
      ├── disp_rm68120_get_panel_handle()  ← retrieve handle for LVGL user_data
      ├── lv_display_create(WIDTH, HEIGHT)
      ├── heap_caps_malloc(DMA) × 1 or 2  ← DMA-capable SRAM draw buffers
      ├── lv_display_set_flush_cb(lvgl_flush_cb)
      └── esp_timer periodic (LVGL tick)
```

L'expander IO (`init_io_expander`) di questa scheda controlla le linee di abilitazione dell'alimentazione e di reset per il RM68120. I pin del bus dati i80 sono collegati direttamente alla matrice GPIO dell'ESP32-S3. Consulta [bsp_io_expanders.md](bsp_io_expanders.md) per il driver dell'expander IO.

### `esp32s3_zx3d50ce02s_usrc_4832` — ST7796 i80

```
board_init()
 ├── activity_manager_init()
 ├── backlight_configure()                     ← PWM backlight (optional)
 │   backlight_set(0)                          ← start dark, avoid flash on boot
 ├── disp_st7796_i80_configure(                ← create i80 bus + ST7796 panel
 │       &disp_st7796_i80_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()
 └── init_lvgl()
      ├── lv_init()
      ├── disp_st7796_i80_get_panel_handle()
      └── ... (identical LVGL setup pattern)
```

---

## Diagramma delle dipendenze

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|chiama configure| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|Linee IO / reset| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|retroilluminazione PWM| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|lettura touch| TOUCH[bsp_touch_controllers]
```

---

## Considerazioni su memoria e tempistiche

### Buffer DMA

I buffer di disegno di LVGL devono essere allocati con `MALLOC_CAP_DMA` perché il motore DMA i80 legge direttamente da essi:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

Su ESP32-S3 la memoria con supporto DMA è la SRAM interna. Su entrambe le schede viene utilizzata una modalità di rendering parziale (`LV_DISPLAY_RENDER_MODE_PARTIAL`) per mantenere la dimensione dei buffer gestibile, dati i vincoli di SRAM dell'ESP32. Il double buffering (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) può essere abilitato per consentire a LVGL di eseguire il rendering in un buffer mentre il motore DMA trasferisce l'altro.

### Vincoli ISR

`i80_flush_ready_cb` viene eseguito in **contesto di interrupt**:

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

Il shim interno `disp_*_notify_flush_ready`, registrato come `on_color_trans_done` in `esp_lcd_panel_io_i80_config_t.user_ctx`, riconverte il puntatore al contesto in `disp_*_flush_ready_cb_t` e lo chiama. Questa funzione non deve invocare alcuna API FreeRTOS bloccante (niente `xQueueSend`, `vTaskDelay`, `xSemaphoreTake`, ecc.).

### Scambio dei byte del colore

Entrambe le schede applicano in modo condizionale uno scambio dei byte sui dati dei pixel RGB565 prima di chiamare `esp_lcd_panel_draw_bitmap`:

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

Questo compensa le differenze di endianness tra la rappresentazione interna dei colori di LVGL e quella attesa dal controller i80. Se lo scambio sia necessario dipende dal cablaggio della scheda e dalla configurazione del controller.

---

## Riepilogo del confronto dei driver

| Aspetto | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| Larghezza della word di comando | 16 bit (`cmd << 8`) | 8 bit (standard) |
| Lunghezza della sequenza di inizializzazione | ~200 scritture su registri (tabelle gamma + alimentazione) | ~5 comandi |
| Gestione dell'orientamento | Interna (campo `dir`, 8 direzioni di scansione, MADCTL per orientamento) | `swap_xy` / `mirror` applicati dal wrapper dopo l'inizializzazione |
| Inversione dei colori | INVON / INVOFF espliciti | Il wrapper chiama `invert_color(true)` dopo l'inizializzazione |
| Bit per pixel | 16 / 18 / 24 | 16 / 18 / 24 |
| Ordine degli elementi RGB | RGB o BGR tramite `madctl_val` | RGB o BGR tramite `madctl_val` |
| Larghezza dell'impulso di reset | 20 ms per ogni fronte | 10 ms per ogni fronte |
| Utilizzata sulla scheda | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Documentazione correlata

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — driver dei pannelli SPI (ILI9341, ST7796 SPI)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — driver dei pannelli paralleli RGB (EK9716, ILI9485, ST7262)
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — sequenza di inizializzazione completa della scheda e flag delle funzionalità del display
- [bsp_io_expanders.md](bsp_io_expanders.md) — espansori IO TCA9554 / CH422G usati per il reset e l'alimentazione del pannello su HMI43v3
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — driver dei controller touch associati a questi display
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — architettura dei driver del display di alto livello: SPI vs. i80 vs. RGB, risoluzione fisica/logica, calcolo della rotazione
