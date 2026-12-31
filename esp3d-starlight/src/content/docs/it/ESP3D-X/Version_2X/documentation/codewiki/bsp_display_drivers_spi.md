---
title: "BSP Display Drivers — SPI (`bsp_display_drivers_spi`)"
---

# BSP Display Drivers — SPI (`bsp_display_drivers_spi`)

## Introduzione

Il modulo `bsp_display_drivers_spi` fornisce driver a livello hardware per i controller di pannello SPI di tutte le schede ESP32 che collegano il loro display TFT LCD tramite un bus SPI a 4 fili. È il livello più basso dello stack del display: gestisce il bus SPI, configura l'IC del pannello ed espone un `esp_lcd_panel_handle_t` che il livello di inizializzazione della scheda BSP utilizza per collegare la callback di flush di LVGL.

Sono supportati due controller di display:

| Driver | IC | Risoluzione tipica | Schede |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Una struttura di configurazione condivisa per la retroilluminazione (`disp_backlight`) fa parte di questo modulo ed è referenziata da entrambi i driver.

> **Nota sull'ambito:** questo modulo copre i controller di pannello solo SPI. Per i driver del bus parallelo Intel 8080 (i80) vedi [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md). Per i driver paralleli RGB vedi [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md). Per la matematica dell'orientamento/rotazione e per il modello di risoluzione fisica-vs-logica condiviso da tutti i tipi di display vedi [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph LVGL["LVGL (Core 1)"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["Inizializzazione della scheda BSP (board_init.c)"]
        BINIT[board_init]
        ILVGL[init_lvgl]
        NOTIFY[notify_lvgl_flush_ready]
    end

    subgraph SPI_DRIVERS["bsp_display_drivers_spi"]
        subgraph ILI9341["disp_ili9341"]
            ILI_CFG[spi_ili9341_config_t]
            ILI_CONF[ili9341_spi_configure]
            ILI_PANEL[ili9341_panel_t]
            ILI_IO[ili9341_spi_get_io_handle]
            ILI_PH[ili9341_spi_get_panel_handle]
        end

        subgraph ST7796["disp_st7796"]
            ST_CFG[spi_st7796_config_t\nesp_spi_st7796_config_t]
            ST_CONF[esp_lcd_new_panel_st7796]
            ST_PANEL[lcd_panel_t]
            ST_IO[st7796_spi_get_io_handle]
            ST_PH[st7796_spi_get_panel_handle]
        end

        subgraph BL["disp_backlight"]
            BL_CFG[backlight_config_t]
        end
    end

    subgraph ESP_LCD["ESP-IDF esp_lcd"]
        LCD_IO[esp_lcd_panel_io_handle_t]
        LCD_PANEL[esp_lcd_panel_handle_t]
        SPI_BUS[spi_bus_initialize]
        LCD_OPS[esp_lcd_panel_ops\ndraw_bitmap / mirror / swap_xy / ...]
    end

    BINIT --> ILI_CFG
    BINIT --> ST_CFG
    BINIT --> BL_CFG
    ILI_CFG --> ILI_CONF
    ST_CFG --> ST_CONF
    ILI_CONF --> SPI_BUS
    ST_CONF --> SPI_BUS
    ILI_CONF --> LCD_IO
    ILI_CONF --> LCD_PANEL
    ST_CONF --> LCD_IO
    ST_CONF --> LCD_PANEL
    ILI_PANEL --> LCD_OPS
    ST_PANEL --> LCD_OPS
    ILVGL --> ILI_IO
    ILVGL --> ILI_PH
    ILVGL --> ST_IO
    ILVGL --> ST_PH
    LCD_PANEL --> LV
    LCD_IO --> NOTIFY
    FLUSH --> LCD_OPS
    NOTIFY --> LV
```

---

## Posizione del modulo nella HAL

```mermaid
graph LR
    HAL[Hardware_Abstraction_Layer]
    BSP[bsp]
    SPI[bsp_display_drivers_spi]
    I80[bsp_display_drivers_i80]
    RGB[bsp_display_drivers_rgb]
    TOUCH[bsp_touch_controllers]
    BOARD[bsp_bsp_board_initialization]
    BUS[bsp_bus_drivers]

    HAL --> BSP
    BSP --> SPI
    BSP --> I80
    BSP --> RGB
    BSP --> TOUCH
    BSP --> BOARD
    BSP --> BUS

    BOARD -->|chiama configure + get_handles| SPI
    BOARD -->|chiama configure + get_handles| I80
    BOARD -->|fa riferimento alle struct di configurazione| RGB
    SPI -->|può condividere il bus SPI con| TOUCH
```

---

## Mappa dei file

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h   — spi_ili9341_config_t, orientation enum
│   └── disp_ili9341_spi.c      — full ILI9341 panel driver + configure entry point
├── disp_st7796/
│   ├── disp_st7796_config.h    — spi_st7796_config_t, orientation enum (modern API)
│   ├── st7796.h                — esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                — full ST7796 panel driver
└── disp_backlight/
    └── disp_backlight_config.h — backlight_config_t (GPIO or PWM/LEDC)
```

---

## Riferimento dei componenti

### 1. Driver SPI ILI9341 (`disp_ili9341`)

#### 1.1 Configurazione — `spi_ili9341_config_t`

**File:** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

Un'unica struttura piatta, raggruppata in sotto-strutture con nome, che raccoglie ogni parametro regolabile del display ILI9341:

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_ili9341_orientation_t orientation;
             bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_ili9341_config_t;
```

**Valori di orientamento** (`spi_ili9341_orientation_t`):

| Valore | Bit MADCTL impostati | Risultato fisico |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT` (0) | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE` (1) | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED` (2) | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED` (3) | MV | 270° — 320 × 240 |

**Campi principali:**

| Campo | Scopo |
|---|---|
| `spi_bus.is_master` | Imposta `true` per consentire al driver di chiamare `spi_bus_initialize()`. Imposta `false` quando il bus è condiviso (ad esempio, condiviso con il touch XPT2046). |
| `spi_bus.clock_speed_hz` | Valore tipico: 40 MHz per ILI9341. |
| `interface.swap_color_bytes` | Quando è `true`, seleziona `LCD_RGB_ELEMENT_ORDER_BGR` e scambia gli byte dell'output RGB565 di LVGL per corrispondere all'ordine dei byte nativo del pannello. |
| `lvgl.enable_callbacks` | Deve essere `true` per collegare `on_color_trans_done` → `notify_lvgl_flush_ready`. |
| `backlight.pin` | Imposta `-1` se la retroilluminazione è controllata PWM tramite un driver separato oppure non è presente. |

#### 1.2 Struttura interna del pannello — `ili9341_panel_t`

**File:** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

```c
typedef struct {
    esp_lcd_panel_t base;           // must be first — cast target for esp_lcd ops
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap;                      // pixel offset applied to every draw_bitmap call
    int y_gap;
    uint8_t fb_bits_per_pixel;      // 16 (RGB565) or 24 (RGB666)
    uint8_t madctl_val;             // live MADCTL register shadow
    uint8_t colmod_val;             // live COLMOD register shadow
    const ili9341_init_cmd_t *init_cmds;
    uint16_t init_cmds_size;
} ili9341_panel_t;
```

Il campo `madctl_val` è la copia in tempo di esecuzione del registro MADCTL (0x36) dell'ILI9341. Tutte le operazioni di orientamento (`mirror`, `swap_xy`) aggiornano questo campo e lo riscrivono immediatamente sul pannello.

#### 1.3 Tabella dei comandi di inizializzazione — `ili9341_init_commands[]`

Il driver include una tabella `ili9341_init_cmd_t` integrata che copre:

- Power Control A/B (0xCB, 0xCF)
- Driver Timing Control A/B (0xE8, 0xEA)
- Power On Sequence Control (0xED)
- Pump Ratio Control (0xF7)
- Power Control 1 & 2 (0xC0, 0xC1)
- VCOM Control 1 (0xC5) — regolato per eliminare l'alalone bianco ai bordi all'avvio; VCOM Control 2 omesso intenzionalmente per preservare il valore di fabbrica NVM
- Frame Rate Control a 70 Hz (0xB1)
- Display Function Control (0xB6)
- 3-Gamma disable (0xF2)
- Positive & Negative Gamma Correction (0xE0, 0xE1)

La tabella è terminata da una voce sentinella con `data_bytes == 0xFF`. MADCTL, COLMOD, SLPOUT e DISPON vengono inviati dopo la tabella in un ordine controllato.

#### 1.4 Operazioni del pannello

Tutte le operazioni implementano la vtable `esp_lcd_panel_t`:

| Funzione | Comando/i | Note |
|---|---|---|
| `panel_ili9341_reset` | HW: toggle del GPIO; SW: `SWRESET` (0x01) | Ritardi di 10 ms attorno al toggle HW; 20 ms dopo il reset SW |
| `panel_ili9341_init` | Tabella power/timing/gamma → `MADCTL` → `COLMOD` → `SLPOUT` | Ritardo di 120 ms dopo `SLPOUT` prima di `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET` (0x2A) → `RASET` (0x2B) → `RAMWR` (0x2C) | Applica gli offset `x_gap`/`y_gap`; numero di byte = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL` (0x36) | Imposta/azzera `MX_BIT` e `MY_BIT` in `madctl_val` |
| `panel_ili9341_swap_xy` | `MADCTL` (0x36) | Imposta/azzera `MV_BIT` in `madctl_val` |
| `panel_ili9341_invert_color` | `INVON` (0x21) / `INVOFF` (0x20) | |
| `panel_ili9341_set_gap` | — (solo memorizzato) | Offset applicato in `draw_bitmap` |
| `panel_ili9341_disp_on_off` | `DISPON` (0x29) / `DISPOFF` (0x28) | |
| `panel_ili9341_del` | — | Reimposta il GPIO RST, libera `ili9341_panel_t` |

#### 1.5 Sequenza di inizializzazione

`ili9341_spi_configure()` è il singolo punto di ingresso pubblico. Esegue l'intera sequenza di inizializzazione:

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[Configure backlight GPIO\ninitially OFF]
    B --> C{spi_bus.is_master?}
    C -- sì --> D[spi_bus_initialize]
    C -- no --> E[skip bus init\nbus already shared]
    D --> F[esp_lcd_new_panel_io_spi\ncreates io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\ncreates panel_handle\nmaps vtable]
    G --> H[esp_lcd_panel_reset\nhardware or software reset]
    H --> I[esp_lcd_panel_init\npower/timing/gamma cmds\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\nper orientation]
    J --> K[esp_lcd_panel_mirror\nper orientation]
    K --> L{invert_colors?}
    L -- sì --> M[esp_lcd_panel_invert_color]
    L -- no --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[Backlight GPIO ON]
    O --> P[return ESP_OK\n_is_initialized = true]
```

#### 1.6 API pubblica

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. Driver SPI ST7796 (`disp_st7796`)

#### 2.1 Strutture di configurazione

Il driver ST7796 include due API di configurazione parallele:

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — definite in `st7796.h`, usate dalle schede che chiamano direttamente `esp_lcd_new_panel_st7796()`:

```c
typedef struct {
    uint32_t spi_host_index;
    int16_t pin_miso, pin_mosi, pin_clk;
    bool is_master;
    int16_t max_transfer_sz, dma_channel;
    int16_t quadwp_io_num, quadhd_io_num;
} esp_spi_bus_st7796_config_t;

typedef struct {
    esp_lcd_panel_dev_config_t    panel_dev_config;
    esp_spi_bus_st7796_config_t   spi_bus_config;
    esp_lcd_panel_io_spi_config_t disp_spi_cfg;
    esp_spi_st7796_orientation_t  orientation;
    uint16_t hor_res, ver_res;
} esp_spi_st7796_config_t;
```

**`spi_st7796_config_t`** — definito in `disp_st7796_config.h`, l'API più recente con sotto-strutture raggruppate che rispecchia la forma di `spi_ili9341_config_t`:

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_st7796_orientation_t orientation; bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_st7796_config_t;
```

**Valori di orientamento** (`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`):

| Valore | Risultato fisico |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 Struttura interna del pannello — `lcd_panel_t`

**File:** `hardware/common/drivers/disp_st7796/st7796.c`

```c
typedef struct {
    esp_lcd_panel_t base;
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap, y_gap;
    unsigned int bits_per_pixel;  // 16 or 18
    uint8_t madctl_val;           // live MADCTL shadow
    uint8_t colmod_cal;           // live COLMOD shadow
} lcd_panel_t;
```

#### 2.3 Operazioni del pannello

| Funzione | Comando/i | Note |
|---|---|---|
| `lcd_panel_reset` | HW: toggle del GPIO; SW: `SWRESET` | Stesso timing dell'ILI9341 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → abilitazione Extension Cmd2 (0xF0=0xC3) → Gamma positivo/negativo (0xE0, 0xE1) → disabilitazione Extension Cmd2 (0xF0=0x3C) → `DISPON` | `DISPON` viene inviato dentro `init`; a differenza dell'ILI9341 non viene inviato separatamente in `_configure` |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | Codifica del flusso di pixel identica all'ILI9341 |
| `lcd_panel_mirror` | `MADCTL` | Bit MX/MY |
| `lcd_panel_swap_xy` | `MADCTL` | Bit MV |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | Salvato, applicato in `draw_bitmap` |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | Reset GPIO + `free` |

#### 2.4 Inizializzazione tramite `esp_lcd_new_panel_st7796`

A differenza del driver ILI9341, che ha una facciata `_configure` separata, il driver ST7796 usa `esp_lcd_new_panel_st7796()` come unica factory che internamente chiama `reset` e `init`:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[Allocate lcd_panel_t\nconfigure GPIO for RST pin]
    B --> C[Populate vtable:\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\nHW or SW reset]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{orientamento?}
    F -- landscape or\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait or\nportrait_invert --> H[salta swap_xy]
    G --> I{orientamento?}
    H --> I
    I -- portrait_invert or\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- verticale o\n或orizzontale --> K[salta specchiatura]
    J --> L[restituire handle di disp_panel]
    K --> L
```

#### 2.5 API pubblica

```c
// Factory — creates, resets, and inits the ST7796 panel in one call.
// io must be created by the board-init layer before calling this.
esp_err_t esp_lcd_new_panel_st7796(const esp_lcd_panel_io_handle_t io,
                                   const esp_spi_st7796_config_t *panel_cfg,
                                   esp_lcd_panel_handle_t *disp_panel);

// Handle accessors used by init_lvgl() (board-specific wrappers)
esp_lcd_panel_handle_t    st7796_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t st7796_spi_get_io_handle(void);
```

---

### 3. Configurazione della retroilluminazione (`disp_backlight`)

**File:** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

```c
typedef struct {
    bool pwm_control;        // true → LEDC PWM; false → simple GPIO on/off
    bool output_invert;      // invert the logic level
    gpio_num_t gpio_num;
    // PWM-only fields (ignored when pwm_control = false):
    int     timer_idx;       // ledc_timer_t
    int     channel_idx;     // ledc_channel_t
    uint8_t duty;            // 0–255
    uint16_t freq_hz;
    uint8_t resolution_bits;
} backlight_config_t;
```

Quando `pwm_control = false`, vengono usati solo `gpio_num` e `output_invert`; il driver applica un livello logico fisso. È il caso comune per le schede TFT SPI in cui la luminosità è o completamente accesa o spenta.

> **Nota:** Per entrambi i driver SPI, il controllo GPIO di base della retroilluminazione (on/off) è integrato direttamente in `spi_ili9341_config_t.backlight` e `spi_st7796_config_t.backlight`, ed è gestito interamente all'interno della funzione di configurazione del driver. `backlight_config_t` è usato dalle schede che gestiscono la retroilluminazione in modo indipendente dal driver del pannello (ad esempio, per la regolazione PWM tramite LEDC).

---

## Integrazione con LVGL

I driver SPI non chiamano direttamente alcuna API di LVGL. Il livello di inizializzazione della scheda ([`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)) possiede il ponte di integrazione tramite tre funzioni: `init_lvgl`, `lvgl_flush_cb` e `notify_lvgl_flush_ready`.

### Flusso dei dati: dal flush di LVGL alla trasmissione SPI

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>(Core 1)
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as Driver del pannello SPI<br/>(ili9341 / st7796)
    participant HW as Hardware LCD<br/>(bus SPI + IC del pannello)

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: facoltativo: intercettazione per la funzione snapshot<br/>(scrittura a chunk di px_map su file SD, 120 B/chunk)
    BSP->>BSP: facoltativo: byte-swap RGB565<br/>lv_draw_sw_rgb565_swap()<br/>se DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET - imposta la finestra delle colonne
    DRV->>HW: RASET - imposta la finestra delle righe
    DRV->>HW: RAMWR + burst di pixel DMA
    HW-->>BSP: IRQ on_color_trans_done<br/>(trasferimento DMA SPI completato)
    BSP->>LV: lv_display_flush_ready(disp)<br/>tramite notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — Callback di completamento del flush

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);   // unblocks LVGL's render cycle
    return false;
}
```

Questa callback è registrata in `init_lvgl()` tramite:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

Il `user_ctx` è il puntatore `lv_display_t *`, quindi la callback non ha dipendenze dallo stato globale. `notify_lvgl_flush_ready` deve essere abilitata tramite `lvgl.enable_callbacks = true` nella configurazione del driver; quando le callback sono disabilitate, `lvgl_flush_cb` deve chiamare `lv_display_flush_ready()` direttamente (modalità sincrona).

> ⚠️ **Vincolo sui thread di LVGL:** `lv_display_flush_ready()` deve essere chiamata dall'esterno del task LVGL o da un contesto sicuro per le ISR. La callback di completamento della DMA SPI viene eseguita in un contesto ISR di ESP-IDF, il che soddisfa questo requisito. Non chiamarla mai dall'interno della stessa `lvgl_flush_cb` quando si usano callback DMA: farlo causa una doppia notifica e corrompe la pipeline di rendering di LVGL.

### `init_lvgl` — Collegamento del display a LVGL

La funzione `init_lvgl()` in `board_init.c` di ogni scheda esegue questi passaggi in ordine:

1. `lv_init()` — inizializza gli interni di LVGL
2. Recupera `panel_handle` e `io_handle` dal driver (`ili9341_spi_get_*` / `st7796_spi_get_*`)
3. `lv_display_create(width, height)` — crea l'oggetto display di LVGL
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — alloca uno o due buffer di disegno compatibili con DMA
5. `lv_display_set_buffers(...)` — registra i buffer in `LV_DISPLAY_RENDER_MODE_PARTIAL`
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — memorizza il panel handle per `lvgl_flush_cb`
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. Crea e avvia l'`esp_timer` che chiama periodicamente `increase_lvgl_tick`
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — collega `notify_lvgl_flush_ready`
11. Registra i dispositivi di input touch / pulsante / encoder / interruttore / potenziometro secondo necessità

### Strategia dei buffer

| Configurazione | Buffer | Modalità di rendering |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × (`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`) byte | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × la stessa dimensione | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

Entrambi i buffer sono allocati con `MALLOC_CAP_DMA` per consentire trasferimenti SPI DMA zero-copy. Il fallimento dell'allocazione durante `init_lvgl` restituisce `ESP_ERR_NO_MEM` e viene propagato come errore fatale di inizializzazione della scheda.

### Interazione con la funzione Snapshot

Quando `ESP3D_SNAPSHOT_FEATURE` è abilitata, `lvgl_flush_cb` intercetta ogni flush parziale per scrivere i dati grezzi dei pixel (in blocchi di 120 byte) su un file SD aperto tramite `g_snapshot.mutex` per la sincronizzazione. Questo avviene prima del trasferimento SPI e non influisce sull'output normale del display. Consulta `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` per la struttura `snapshot_state_t`.

---

## Mappa scheda-driver

```mermaid
graph LR
    subgraph Boards["Schede che usano driver SPI"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["Driver SPI"]
        ILI[disp_ili9341]
        ST[disp_st7796]
    end

    P1 --> ILI
    P2 --> ILI
    P3 --> ST
    P4 --> ST
    P5 --> ST
    P6 --> ST
```

### Note per scheda

| Scheda | Driver | IC touch | Condivisione del bus SPI |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | Bus SPI condiviso — display e touch sullo stesso host |
| `esp32_2432s028r` | ILI9341 | XPT2046 | Bus SPI condiviso |
| `esp32_3248s035c` | ST7796 | Capacitivo (I²C) | Display su bus SPI dedicato |
| `esp32_3248s035r` | ST7796 | XPT2046 | Bus SPI condiviso |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911 (I²C) | Display su bus SPI dedicato |
| `dlc32_max_lcd` | ST7796 | — | — |

Quando XPT2046 (touch resistivo) condivide il bus SPI con il display, `spi_bus.is_master` deve essere `true` per il primo dispositivo, così che inizializzi il bus, e `false` per i dispositivi successivi sullo stesso host. Vedi [`bsp_touch_controllers.md`](bsp_touch_controllers.md) per i dettagli SPI di XPT2046.

---

## Confronto tra ILI9341 e ST7796

| Aspetto | ILI9341 | ST7796 |
|---|---|---|
| **Risoluzione** | 240 × 320 max | 320 × 480 max |
| **Punto di ingresso dell'init** | Facciata separata `ili9341_spi_configure()` | Unica factory `esp_lcd_new_panel_st7796()` |
| **Posizionamento di `DISPON`** | Dopo `init`, in `_configure` tramite `disp_on_off(true)` | Direttamente dentro `lcd_panel_init` |
| **Init del gamma** | Gamma positivo + negativo completo (0xE0, 0xE1) + ampia regolazione dell'alimentazione | Gamma positivo + negativo tramite il blocco Extension Cmd2 (0xF0 con gate) |
| **Profondità colore** | 16-bit RGB565 o 18-bit RGB666 | 16-bit o 18-bit |
| **API di orientamento** | `spi_ili9341_orientation_t` — nomi Portrait/Landscape | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **Stile della struttura di configurazione** | `spi_ili9341_config_t` (sotto-strutture nidificate) | `esp_spi_st7796_config_t` (piatta + tipi `esp_lcd`) **oppure** `spi_st7796_config_t` (nidificata, più recente) |
| **VCOM Control 2** | Intenzionalmente omesso — preserva il valore di fabbrica NVM | Non applicabile |
| **Accessor degli handle** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## Orientamento e MADCTL

Entrambi i driver usano il registro MADCTL (0x36) per controllare l'orientamento del display a runtime. La stessa semantica dei bit vale per entrambi gli IC:

```
MADCTL bit layout (D7–D0):
  MY  MX  MV  ML  BGR MH  —   —
  |   |   |   |   |
  |   |   |   |   └── Color order (0=RGB, 1=BGR)
  |   |   |   └────── LCD vertical refresh direction
  |   |   └────────── Row/Column exchange (swap XY axes)
  |   └────────────── Column address order (mirror X)
  └────────────────── Row address order (mirror Y)
```

**Mappatura orientamento → MADCTL (implementazione ILI9341):**

| Orientamento | swap_xy | mirror_x | mirror_y | Bit MADCTL risultanti |
|---|---|---|---|---|
| Portrait (0°) | false | true | false | MX |
| Landscape (90°) | true | true | true | MX + MY + MV |
| Portrait invertito (180°) | false | false | true | MY |
| Landscape invertito (270°) | true | false | false | MV |

Le operazioni `mirror` e `swap_xy` aggiornano l'ombra `madctl_val` in tempo reale e emettono immediatamente una scrittura MADCTL — non esiste un passaggio di applicazione differita.

> Vedi [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) per la discussione a livello di sistema sulla semantica di `swap_xy` + `mirror` e sulle convenzioni di risoluzione fisica vs. logica utilizzate in tutti i tipi di driver del display.

---

## Vincoli di memoria

Tutte le allocazioni seguono le regole di memoria embedded del progetto (ESP32, DRAM limitata):

- `ili9341_panel_t` e `lcd_panel_t` vengono allocati con `calloc(1, sizeof(...))` — sempre verificato per `NULL`; restituisce `ESP_ERR_NO_MEM` in caso di errore.
- La configurazione GPIO (`gpio_config()`) utilizza struct `io_conf` locali sullo stack.
- Nessuna allocazione dinamica durante il normale percorso di rendering (`draw_bitmap`) — le transazioni SPI utilizzano descriptor statici gestiti dal driver `spi_master` di ESP-IDF.
- I buffer di disegno DMA di LVGL vengono allocati in `init_lvgl()` con `MALLOC_CAP_DMA`; il double buffering raddoppia il requisito e deve essere valutato rispetto all'heap disponibile.
- La tabella `ili9341_init_commands[]` è `static const` e posizionata in flash (rodata) — zero占用 di DRAM a runtime.

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura dei driver del display a livello di sistema; risoluzione fisica vs. logica; matematica dell'orientamento/rotazione per tutti i tipi di driver |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Driver del display con bus parallelo Intel 8080 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Driver del display con bus parallelo RGB (EK9716, ILI9485, ST7262) |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | Livello di inizializzazione della scheda che chiama questi driver e collega LVGL |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Driver touch — XPT2046 può condividere il bus SPI con il display |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | Matrice TFT / LVGL UI × SKU che mostra quali schede utilizzano quale driver del display |
