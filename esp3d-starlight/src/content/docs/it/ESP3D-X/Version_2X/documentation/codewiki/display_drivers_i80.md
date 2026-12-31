---
title: "Driver di display — Bus parallelo Intel 8080 (i80)"
---

# Driver di display — Bus parallelo Intel 8080 (i80)

## Introduzione

Il modulo `display_drivers_i80` fornisce driver per pannelli LCD compatibili con ESP-IDF per il **bus parallelo Intel 8080 (i80)**, noto anche come "8080-compatible MCU interface" o "8-bit/16-bit parallel" interface. A differenza delle interfacce SPI (seriale) o di streaming RGB, il bus i80 trasferisce i dati dei pixel su un bus dati parallelo largo (8 o 16 linee dati), offrendo una larghezza di banda molto superiore a SPI pur mantenendo una temporizzazione controllata dall'MCU: un vantaggio chiave per i display di medie e grandi dimensioni su ESP32-S3.

Questo modulo si trova nel livello di astrazione hardware (HAL) come pari di [display_drivers_spi.md](display_drivers_spi.md) e [display_drivers_rgb.md](display_drivers_rgb.md). È utilizzato esclusivamente dal codice BSP specifico della scheda; il livello applicativo (LVGL, UI Manager) non lo chiama mai direttamente.

Sono supportate due famiglie di controller:

| Sub-driver | Controller | Bus | Scheda tipica |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 16-bit | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796 (modalità i80) | i80 8/16-bit | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Panoramica dell'architettura

Ogni sub-driver è composto da tre file che formano due livelli distinti:

```
┌─────────────────────────────────────────────────┐
│              BSP  (board_init.c)                │  ← board-specific pin config + lifecycle
├─────────────────────────────────────────────────┤
│  WRAPPER LAYER   disp_<ic>.c / disp_<ic>.h      │  ← bus/IO init, flush-ready plumbing
├─────────────────────────────────────────────────┤
│  PANEL LAYER     <ic>_panel.c / <ic>_panel.h    │  ← esp_lcd_panel_t vtable implementation
├─────────────────────────────────────────────────┤
│  ESP-IDF esp_lcd  (esp_lcd_panel_io / ops)      │  ← IDF i80 bus + DMA engine
└─────────────────────────────────────────────────┘
```

### Responsabilità dei livelli

| Livello | File | Responsabilità |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | Mappatura dei pin, struct di configurazione, chiama `disp_<ic>_configure()`, collega la catena di flush LVGL |
| Wrapper | `disp_<ic>.c`, `disp_<ic>.h` | Crea il bus i80 e i handle IO del pannello, memorizza gli handle statici, inietta l'hook ISR `on_color_trans_done`, espone `get_panel_handle()` / `get_io_handle()` |
| Panel | `<ic>_panel.c`, `<ic>_panel.h` | Implementa la vtable completa `esp_lcd_panel_t`: `init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `invert_color`, `set_gap`, `disp_on_off`, `del` |

---

## Diagramma dei componenti

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\nor disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["Wrapper - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ Contesto ISR"]
    end

    subgraph PNL_RM["Pannello - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t vtable]
    end

    subgraph WRP_ST["Wrapper - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ Contesto ISR"]
    end

    subgraph PNL_ST["Pannello - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t vtable]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[Motore DMA / ISR]
    end

    subgraph LVGL["LVGL"]
        LVD[lv_display_t]
        LFR[lv_display_flush_ready]
    end

    BI --> ILCD
    BI --> ILVGL
    ILVGL --> LVD
    ILVGL --> LCB
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_RM
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_ST

    ILCD --> WCfg_RM
    ILCD --> WCfg_ST

    WCfg_RM --> BUS
    WCfg_RM --> PIO
    WCfg_RM --> PNEW_RM
    PNEW_RM --> PT_RM
    PT_RM --> DMA
    DMA -- on_color_trans_done --> WISR_RM
    WISR_RM --> IRCB
    IRCB --> LFR

    WCfg_ST --> BUS
    WCfg_ST --> PIO
    WCfg_ST --> PNEW_ST
    PNEW_ST --> PT_ST
    PT_ST --> DMA
    DMA -- on_color_trans_done --> WISR_ST
    WISR_ST --> IRCB
    IRCB --> LFR

    WIO_RM -.-> PIO
    WPH_RM -.-> PT_RM
    WIO_ST -.-> PIO
    WPH_ST -.-> PT_ST
```

---

## Struttura dei file

```
hardware/drivers_video_i80/
├── disp_rm68120/
│   ├── disp_rm68120.h          # Public API — configure, get_panel/io_handle
│   ├── disp_rm68120.c          # Wrapper: bus/IO creation, ISR routing
│   ├── disp_rm68120_config.h   # disp_rm68120_config_t, orientation enum, callback typedef
│   ├── rm68120_panel.h         # esp_lcd_new_panel_rm68120() declaration
│   └── rm68120_panel.c         # Panel vtable implementation + init register sequence
└── disp_st7796_i80/
    ├── disp_st7796_i80.h       # Public API — configure, get_panel/io_handle
    ├── disp_st7796_i80.c       # Wrapper: bus/IO creation, ISR routing
    ├── disp_st7796_i80_config.h# disp_st7796_i80_config_t, orientation enum, callback typedef
    ├── st7796_i80_panel.h      # esp_lcd_new_panel_st7796_i80() declaration
    └── st7796_i80_panel.c      # Panel vtable implementation + init register sequence
```

---

## Sotto-driver: RM68120 (`disp_rm68120`)

### Panoramica

Il RM68120 è un controller TFT LCD Raydium che supporta una risoluzione fino a 480×800 su un bus parallelo i80 a 16 bit. Viene utilizzato sulla **scheda ESP32-S3 HMI 4.3″** (`esp32s3_hmi43v3`).

La sequenza di inizializzazione del RM68120 è ampia: programma tre curve gamma complete per canale (rosso D100h–D134h, verde D200h–D234h, blu D300h–D334h, più D400h–D634h per il secondo gruppo di canali), i regolatori di tensione AVDD/AVEE/VCL/VGLX (B000h–BA02h), i controlli del timing del display (C80xh) e l'output per l'effetto tearing, prima di inviare SLEEP OUT, MADCTL, COLMOD e DISPON.

### Struttura di configurazione

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h

typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC/RS, pclk_hz, lcd_cmd_bits (16-bit)
    esp_lcd_panel_dev_config_t    panel_config;  // RST GPIO, bits_per_pixel, RGB element order
    disp_rm68120_orientation_t    orientation;   // Portrait / Landscape / inverted variants
    uint16_t                      hor_res;       // Native horizontal resolution (pixels)
    uint16_t                      ver_res;       // Native vertical resolution (pixels)
} disp_rm68120_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_rm68120_flush_ready_cb_t)(void);
```

#### Enum di orientamento

| Valore | Gradi | Byte MADCTL | Scambio larghezza/altezza |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | No |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | Sì |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | No |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | Sì |

La struct del pannello memorizza anche un valore di direzione `scr_dir_t` (`SCR_DIR_LRTB`, `SCR_DIR_TBLR`, ecc.) derivato dall'orientamento, che codifica la direzione di scansione fisica del frame buffer.

### API pubblica

```c
// Initialize the i80 bus, panel IO, and RM68120 panel.
// flush_ready_cb is called from the DMA ISR when a pixel transfer completes.
esp_err_t disp_rm68120_configure(const disp_rm68120_config_t *config,
                                  disp_rm68120_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for use with esp_lcd_panel_* ops and LVGL user data.
esp_lcd_panel_handle_t disp_rm68120_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### Struct interna del pannello (`rm68120_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t          base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                      reset_gpio_num;
    bool                     reset_level;
    uint16_t                 width;          // effective after orientation swap
    uint16_t                 height;
    uint8_t                  dir;            // scr_dir_t scan direction
    int                      x_gap;
    int                      y_gap;
    unsigned int             bits_per_pixel;
    uint8_t                  madctl_val;     // current MADCTL register value (3600h)
    uint8_t                  colmod_cal;     // current COLMOD register value (3A00h)
} rm68120_panel_t;
```

### Operazioni della vtable del pannello

| Funzione | Descrizione |
|---|---|
| `panel_rm68120_reset` | Reset GPIO hardware (assert 20 ms + deassert 20 ms) oppure `SWRESET` software |
| `panel_rm68120_init` | Esegue `rm68120_reg_config()`, poi SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | Imposta la finestra delle colonne con 4 scritture separate su registro a 8 bit in CASET, la finestra delle righe con 4 scritture in RASET, poi `RAMWR` + burst di colori via DMA |
| `panel_rm68120_mirror` | Aggiorna i bit `MX` / `MY` del registro MADCTL attivo |
| `panel_rm68120_swap_xy` | Aggiorna il bit `MV` del registro MADCTL attivo |
| `panel_rm68120_invert_color` | Invia `INVON` o `INVOFF` |
| `panel_rm68120_set_gap` | Memorizza gli offset in pixel x/y applicati a ogni `draw_bitmap` |
| `panel_rm68120_disp_off` | Invia `DISPOFF` o `DISPON` |
| `panel_rm68120_del` | Resetta il GPIO RST e libera la struct del pannello |

> **Nota sul protocollo dei registri RM68120:** a differenza dello standard MIPI DCS, in cui un comando è seguito da un payload di dati in un'unica transazione, il RM68120 codifica ogni byte di comando e il suo indice di byte sequenziale in una parola a 16 bit sul bus i80. Ad esempio, il primo byte di CASET viene inviato come `(LCD_CMD_CASET << 8) + 0`, il secondo come `(LCD_CMD_CASET << 8) + 1`, e così via. Per questo motivo `draw_bitmap` esegue **otto chiamate `tx_param` separate** (quattro per CASET, quattro per RASET) invece di due payload da 4 byte.

---

## Sub-driver: ST7796 i80 (`disp_st7796_i80`)

### Panoramica

Il ST7796 è un controller TFT LCD Sitronix con modalità di interfaccia sia SPI sia parallela. Questo sub-driver copre la **variante i80 (parallela)** usata sulla **scheda ZX3D50CE02S** (`esp32s3_zx3d50ce02s_usrc_4832`). La variante SPI dello stesso controller è trattata in [display_drivers_spi.md](display_drivers_spi.md).

A differenza del RM68120, il pannello ST7796 i80 usa la struttura dei comandi MIPI DCS standard: CASET/RASET vengono inviati come transazioni singole con payload da 4 byte. L'inversione dei colori (`INVON`) è applicata per impostazione predefinita in `disp_st7796_i80_configure()` subito dopo `panel.init()`. Se l'orientamento è orizzontale, `swap_xy` viene applicato automaticamente anche durante la configurazione.

### Struttura di configurazione

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h

typedef struct {
    esp_lcd_i80_bus_config_t       bus_config;   // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t  io_config;    // CS, DC, pclk_hz, lcd_cmd_bits
    esp_lcd_panel_dev_config_t     panel_config; // RST GPIO, bits_per_pixel, RGB element order
    disp_st7796_i80_orientation_t  orientation;  // Portrait / Landscape / inverted
    uint16_t                       hor_res;      // Horizontal resolution (pixels)
    uint16_t                       ver_res;      // Vertical resolution (pixels)
} disp_st7796_i80_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

#### Enum dell'orientamento

| Valore | Gradi |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### API pubblica

```c
// Initialize the i80 bus, panel IO, and ST7796 panel.
// Also applies invert_color and swap_xy post-init when landscape orientation is selected.
esp_err_t disp_st7796_i80_configure(const disp_st7796_i80_config_t *config,
                                     disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for LVGL / esp_lcd_panel_* calls.
esp_lcd_panel_handle_t disp_st7796_i80_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

### Struct interna del pannello (`st7796_i80_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t           base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;     // current MADCTL register value
    uint8_t                   colmod_cal;     // current COLMOD register value
} st7796_i80_panel_t;
```

### Operazioni della vtable del pannello

| Funzione | Descrizione |
|---|---|
| `panel_st7796_i80_reset` | Reset GPIO hardware (impulso di 10 ms) o `SWRESET` software (ritardo di 20 ms) |
| `panel_st7796_i80_init` | SLEEP OUT (100 ms) → MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET (payload di 4 byte), RASET (payload di 4 byte), `RAMWR` + burst di colori DMA |
| `panel_st7796_i80_mirror` | Aggiorna i bit `MX` / `MY` del registro MADCTL attivo |
| `panel_st7796_i80_swap_xy` | Aggiorna il bit `MV` del registro MADCTL attivo |
| `panel_st7796_i80_invert_color` | Invia `INVON` o `INVOFF` |
| `panel_st7796_i80_set_gap` | Memorizza gli offset in pixel x/y |
| `panel_st7796_i80_disp_off` | Invia `DISPOFF` o `DISPON` |
| `panel_st7796_i80_del` | Esegue il reset del GPIO RST e libera la struct del pannello |

---

## Flusso dei dati: LVGL → DMA → Flush Ready

Il percorso di flush i80 è completamente asincrono e guidato dal DMA. Il task LVGL invia un buffer di pixel e ritorna immediatamente; LVGL può eseguire il rendering del frame successivo solo dopo che l'ISR ha segnalato il completamento.

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL (Core 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant Panel as pannello draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as ISR di completamento DMA
    participant Wrapper as notify_flush_ready (contesto ISR)
    participant CB as i80_flush_ready_cb (BSP)

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: scambio di colori opzionale (lv_draw_sw_rgb565_swap)
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - imposta la finestra delle colonne
    Panel->>IDF: tx_param(RASET) - imposta la finestra delle righe
    Panel->>IDF: tx_color(RAMWR, px_map, len) - avvia il burst DMA
    note over IDF: trasferimento DMA in corso (non bloccante)
    IDF-->>ISR: la callback on_color_trans_done viene attivata
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb() [= i80_flush_ready_cb in BSP]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: disegnare l'area successiva da aggiornare (se presente)
```

### Regole critiche per questo flusso

- **`notify_flush_ready` viene eseguita nel contesto ISR.** Invoca la callback dell'utente tramite il puntatore `user_ctx` memorizzato durante la configurazione — zero allocazioni in heap, nessun blocco, nessuna chiamata alle API FreeRTOS.
- **`i80_flush_ready_cb` deve occupare una sola riga.** In tutti i BSP delle schede i80 contiene esattamente: `lv_display_flush_ready(lvgl_display);`.
- **`lvgl_flush_cb` non deve bloccarsi dopo aver inviato il bitmap.** Chiama `esp_lcd_panel_draw_bitmap()` e ritorna; LVGL riprende solo dopo che l'ISR viene eseguita.
- **Il campo `on_color_trans_done` viene sempre iniettato dal wrapper** — il BSP non lo imposta mai su `io_config`. Il wrapper sovrascrive quel campo prima di chiamare `esp_lcd_new_panel_io_i80`, facendo passare la callback attraverso `user_ctx`.

---

## Sequenza di inizializzazione della scheda

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{Backlight\nControl?}
    OPT_BL -- sì --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- no --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{IO Expander\nNeeded?}
    OPT_IO -- sì --> IOINIT[init_io_expander\ne.g. CH422G on hmi43v3]
    OPT_IO -- no --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\nor disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\nAllocate i80 bus handle]
    BUS --> PIO["esp_lcd_new_panel_io_i80\nIniezione di on_color_trans_done → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\nAllocazione della struct del pannello, popolamento della vtable"]
    PNEW --> RST["panel.reset()\nReset hardware o software"]
    RST --> INIT["panel.init()\nScrittura dei registri, tabelle gamma, timing"]
    INIT --> OPT_POST{Aggiustamenti\ndopo l'inizializzazione?}
    OPT_POST -- "ST7796: invert_color + swap_xy in landscape" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120: orientamento gestito in init --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{Funzionalità touch\nabilitata?}
    TOUCH -- sì --> TCHINI[init_touch_controller]
    TOUCH -- no --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\nBuffer di disegno singolo o doppio"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{Indev touch\nregistrato?}
    LVTOUCH -- sì --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- no --> DONE
    LTINDEV --> DONE([Scheda pronta])
```

---

## Pattern di integrazione BSP

Entrambe le schede i80 seguono lo stesso pattern di integrazione in tre parti. Ecco la forma canonica:

```c
// ── 1. Static board config (pin numbers are board-specific) ──────────────
static const disp_rm68120_config_t disp_rm68120_default_config = {
    .bus_config = {
        .dc_gpio_num     = PIN_DC,
        .wr_gpio_num     = PIN_WR,
        .clk_src         = LCD_CLK_SRC_DEFAULT,
        .data_gpio_nums  = { PIN_D0, PIN_D1, ... PIN_D15 },
        .bus_width       = 16,
        .max_transfer_bytes = DISPLAY_WIDTH_PX * DISPLAY_HEIGHT_PX * 2 + 8,
    },
    .io_config = {
        .cs_gpio_num     = PIN_CS,
        .pclk_hz         = 10 * 1000 * 1000,
        .lcd_cmd_bits    = 16,
        .lcd_param_bits  = 16,
        /* on_color_trans_done is left 0 here — wrapper injects it */
    },
    .panel_config = {
        .reset_gpio_num  = PIN_RST,
        .bits_per_pixel  = 16,
        .rgb_ele_order   = LCD_RGB_ELEMENT_ORDER_RGB,
    },
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
    .hor_res = 480,
    .ver_res = 800,
};

// ── 2. ISR-context flush-ready callback — must stay minimal ─────────────
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // single safe call, no blocking
}

// ── 3. LVGL flush callback — runs on LVGL task (Core 1) ─────────────────
static void lvgl_flush_cb(lv_display_t *disp,
                           const lv_area_t *area,
                           uint8_t *px_map) {
    esp_lcd_panel_handle_t panel = lv_display_get_user_data(disp);
    if (DISPLAY_SWAP_COLOR_FLAG) {
        lv_draw_sw_rgb565_swap(
            px_map,
            (area->x2 + 1 - area->x1) * (area->y2 + 1 - area->y1));
    }
    // Submit to DMA — returns immediately, ISR fires lv_display_flush_ready later
    esp_lcd_panel_draw_bitmap(panel,
                              area->x1, area->y1,
                              area->x2 + 1, area->y2 + 1,
                              px_map);
}

// ── 4. board_init wires everything together ──────────────────────────────
ret = disp_rm68120_configure(&disp_rm68120_default_config, i80_flush_ready_cb);
// init_lvgl() retrieves the panel handle via disp_rm68120_get_panel_handle()
```

---

## Matrice di supporto delle schede

| Scheda | Driver | Controller | Bits/px | Orientamento | Espansore I/O | Touch |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | Orizzontale | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | Orizzontale | — | FT6336U |

Entrambe le schede vengono fornite anche con applicazioni di test di fabbrica che includono una callback flush-ready minimale e autonoma:
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> La scheda `esp32s3_hmi43v3` richiede l'espansore I/O CH422G per pilotare la linea di reset del RM68120 e controllare il GPIO della retroilluminazione. Vedi [bsp.md](bsp.md) per i dettagli sul driver dell'espansore I/O.

---

## Differenze tra RM68120 e ST7796-i80

| Aspetto | RM68120 | ST7796 i80 |
|---|---|---|
| Protocollo dei registri | Esteso: `(cmd << 8) + byte_index` per parola a 16 bit | MIPI DCS standard: `cmd` + payload di dati contiguo |
| CASET / RASET | 8 chiamate `tx_param` separate (un byte ciascuna) | 2 chiamate `tx_param` (payload di 4 byte ciascuna) |
| Tabelle gamma | Interamente programmate in `rm68120_reg_config()` all'avvio | Gamma predefinito del silicon; nessun gamma personalizzato all'avvio |
| Sequenza di sblocco pagina | Richiesta: sequenza F000h–F004h prima dei gruppi di registri | Non richiesta |
| Inversione predefinita | Non invertita (il driver applica solo l'orientamento MADCTL) | Invertita per impostazione predefinita — `INVON` sempre applicata in `configure()` |
| Gestione dell'orientamento | Risolta completamente all'interno di `esp_lcd_new_panel_rm68120()` usando `scr_dir_t` | `swap_xy` applicato dal wrapper in `disp_st7796_i80_configure()` per l'orientamento orizzontale |
| Ordine dei colori | Configurabile tramite `rgb_ele_order` (`LCD_RGB_ELEMENT_ORDER_RGB/BGR`) | Configurabile tramite `rgb_ele_order` |
| Formato colore del pixel | 16/18/24 bpp tramite COLMOD (0x55/0x66/0x77) | 16/18/24 bpp tramite COLMOD (0x55/0x66/0x77) |

---

## Confronto con altri tipi di bus display

```mermaid
graph LR
    subgraph i80["i80 - Questo modulo"]
        I1[8 o 16 linee di dati parallele]
        I2[WR / CS / DC controllate dalla MCU]
        I3[Burst DMA → ISR pronta allo svuotamento]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 linea seriale MOSI]
        S2[CS / DC GPIO]
        S3[ISR SPI pronta allo svuotamento]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[Streaming RGB565 · 16 linee]
        R2[Timing VSYNC / HSYNC / DE]
        R3[L'evento VSync attiva il flush]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| Proprietà | i80 (questo modulo) | SPI | RGB |
|---|---|---|---|
| Linee dati | 8 o 16 | 1 (MOSI) | 16 (RGB565) |
| Controllo del timing | MCU (impulso WR) | MCU (fronte CLK) | Pannello (VSYNC/HSYNC) |
| Trigger di flush | ISR DMA di `on_color_trans_done` | ISR DMA / `notify_flush_ready` | `disp_on_vsync_event` |
| Frame buffer | Parziale — nella RAM dell'MCU con supporto DMA | Parziale — nella RAM dell'MCU | Frame completo — tipicamente PSRAM |
| Dimensioni tipiche del pannello | 3.5–5″ | ≤ 3.5″ | 4.3–7″ |
| Numero di GPIO | Alto (8–16 dati + controllo) | Basso (≤ 4) | Molto alto (16 dati + sync) |

---

## Considerazioni sulla memoria

I driver i80 stessi allocano solo una piccola struct per pannello (`calloc(1, sizeof(<panel>_t))`). Tutta la memoria sostanziale appartiene al BSP:

- **Draw buffer:** Allocato in `init_lvgl()` tramite `heap_caps_malloc(..., MALLOC_CAP_DMA)`. **È richiesta una DRAM interna con supporto DMA** — il motore DMA i80 dell'ESP32-S3 non può accedere alla PSRAM senza una configurazione speciale.
- **Buffer singolo vs doppio:** Controllato per scheda dal flag di compilazione `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. Il double buffering elimina il tearing al costo di raddoppiare l'allocazione del buffer DMA.
- **Il percorso di flush non effettua allocazioni:** L'handler ISR `notify_flush_ready` non esegue operazioni sull'heap.
- **Funzione snapshot:** Quando `ESP3D_SNAPSHOT_FEATURE` è abilitato, `lvgl_flush_cb` scrive chunk di pixel in un file durante il flush. La dimensione del chunk è fissata a 120 byte per evitare pressioni sullo stack.

Vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per l'analisi del budget dell'heap nelle diverse configurazioni di display.

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architettura di primo livello: SPI vs i80 vs RGB, risoluzione fisica/logica, calcoli dell'orientamento |
| [display_drivers_spi.md](display_drivers_spi.md) | Driver del bus SPI: ILI9341, variante SPI ST7796 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Driver di streaming parallelo RGB: EK9716, ILI9485, ST7262 |
| [bsp.md](bsp.md) | Board Support Package: board_init, controller touch, espanditori IO, eventi di controllo |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Budget dell'heap, dimensionamento del buffer DMA, indicazioni sulla frammentazione |
