---
title: "Displaytreiber — Intel 8080 (i80) Parallel-Bus"
---

# Displaytreiber — Intel 8080 (i80) Parallel-Bus

## Einführung

Das Modul `display_drivers_i80` stellt ESP-IDF-kompatible LCD-Panel-Treiber für den **Intel 8080 (i80) Parallel-Bus** bereit, der auch als "8080-compatible MCU interface" oder "8-bit/16-bit parallel" bezeichnet wird. Anders als SPI (seriell) oder RGB-Streaming-Schnittstellen überträgt der i80-Bus Pixeldaten über einen breiten parallelen Datenbus (8 oder 16 Datenleitungen) und erreicht damit eine deutlich höhere Bandbreite als SPI, wobei das vom MCU gesteuerte Timing erhalten bleibt — ein wesentlicher Vorteil für mittelgroße bis große Displays auf ESP32-S3.

Dieses Modul liegt in der Hardware Abstraction Layer (HAL) auf der gleichen Ebene wie [display_drivers_spi.md](display_drivers_spi.md) und [display_drivers_rgb.md](display_drivers_rgb.md). Es wird ausschließlich vom board-spezifischen BSP-Code verwendet; die Anwendungsschicht (LVGL, UI Manager) ruft es niemals direkt auf.

Zwei Controller-Familien werden unterstützt:

| Sub-Treiber | Controller | Bus | Typisches Board |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 16-Bit | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796 (i80-Modus) | i80 8/16-Bit | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Architekturübersicht

Jeder Sub-Treiber besteht aus drei Dateien, die zwei getrennte Schichten bilden:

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

### Verantwortlichkeiten der Schichten

| Ebene | Dateien | Verantwortung |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | Pin-Zuordnung, Konfigurationsstrukturen, ruft `disp_<ic>_configure()` auf, bindet die LVGL-Flush-Kette an |
| Wrapper | `disp_<ic>.c`, `disp_<ic>.h` | Erstellt i80-Bus- und Panel-IO-Handles, speichert statische Handles, injiziert den `on_color_trans_done`-ISR-Hook, stellt `get_panel_handle()` / `get_io_handle()` bereit |
| Panel | `<ic>_panel.c`, `<ic>_panel.h` | Implementiert die vollständige `esp_lcd_panel_t`-Vtable: `init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `invert_color`, `set_gap`, `disp_on_off`, `del` |

---

## Komponentendiagramm

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\noder disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["Wrapper - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ ISR-Kontext"]
    end

    subgraph PNL_RM["Panel - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t vtable]
    end

    subgraph WRP_ST["Wrapper - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ ISR-Kontext"]
    end

    subgraph PNL_ST["Panel - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t vtable]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[DMA-Engine / ISR]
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

## Dateistruktur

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

## Sub-Treiber: RM68120 (`disp_rm68120`)

### Übersicht

Der RM68120 ist ein TFT-LCD-Controller von Raydium, der eine Auflösung von bis zu 480×800 auf einem i80-Parallelbus mit 16 Bit unterstützt. Er wird auf dem **ESP32-S3 HMI 4.3″-Board** (`esp32s3_hmi43v3`) verwendet.

Die Initialisierungssequenz des RM68120 ist umfangreich: Sie programmiert drei vollständige Gamma-Kurven pro Kanal (Rot D100h–D134h, Grün D200h–D234h, Blau D300h–D334h, zusätzlich D400h–D634h für den zweiten Satz von Kanälen), die Spannungsregler AVDD/AVEE/VCL/VGLX (B000h–BA02h), die Anzeigetimings (C80xh) und die Ausgabe gegen Tearing-Effekte, bevor SLEEP OUT, MADCTL, COLMOD und DISPON gesendet werden.

### Struktur der Konfiguration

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

#### Orientierungs-Enum

| Wert | Grad | MADCTL-Byte | Breite/Höhe vertauscht |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | Nein |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | Ja |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | Nein |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | Ja |

Die Panel-Struktur speichert zusätzlich einen Richtungswert `scr_dir_t` (`SCR_DIR_LRTB`, `SCR_DIR_TBLR` usw.), der aus der Orientierung abgeleitet wird und die physikalische Abtastrichtung des Frame-Buffers kodiert.

### Öffentliche API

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

### Interne Panel-Struktur (`rm68120_panel_t`)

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

### Vtable-Operationen des Panels

| Funktion | Beschreibung |
|---|---|
| `panel_rm68120_reset` | Hardware-GPIO-Reset (20 ms aktiv + 20 ms inaktiv) oder Software-`SWRESET` |
| `panel_rm68120_init` | Führt `rm68120_reg_config()` aus, danach SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | Legt das Spaltenfenster über 4 separate 8-Bit-Registerwrites an CASET fest, das Zeilenfenster über 4 Writes an RASET, danach `RAMWR` + DMA-Farb-Burst |
| `panel_rm68120_mirror` | Aktualisiert die Bits `MX` / `MY` des aktiven MADCTL-Registers |
| `panel_rm68120_swap_xy` | Aktualisiert das Bit `MV` des aktiven MADCTL-Registers |
| `panel_rm68120_invert_color` | Sendet `INVON` oder `INVOFF` |
| `panel_rm68120_set_gap` | Speichert die x/y-Pixelversätze, die bei jedem `draw_bitmap` angewendet werden |
| `panel_rm68120_disp_off` | Sendet `DISPOFF` oder `DISPON` |
| `panel_rm68120_del` | Setzt den RST-GPIO zurück und gibt die Panel-Struktur frei |

> **Hinweis zum RM68120-Registerprotokoll:** Anders als bei Standard-MIPI-DCS, bei dem ein Befehl in einer einzelnen Transaktion von einer Daten-Nutzlast gefolgt wird, kodiert der RM68120 jedes Befehlsbyte und seinen aufeinanderfolgenden Byte-Index in ein 16-Bit-Wort auf dem i80-Bus. So wird zum Beispiel das erste Byte von CASET als `(LCD_CMD_CASET << 8) + 0` gesendet, das zweite als `(LCD_CMD_CASET << 8) + 1` usw. Deshalb führt `draw_bitmap` **acht separate `tx_param`-Aufrufe** aus (vier für CASET, vier für RASET) anstatt von zwei 4-Byte-Nutzlasten.

---

## Sub-Treiber: ST7796 i80 (`disp_st7796_i80`)

### Übersicht

Der ST7796 ist ein TFT-LCD-Controller von Sitronix mit SPI- und Parallel-Schnittstellenmodus. Dieser Sub-Treiber behandelt die **i80-Variante (parallel)**, die auf dem **Board ZX3D50CE02S** (`esp32s3_zx3d50ce02s_usrc_4832`) verwendet wird. Die SPI-Variante desselben Controllers wird in [display_drivers_spi.md](display_drivers_spi.md) behandelt.

Anders als der RM68120 verwendet das ST7796-i80-Panel den Standard-Befehlsrahmen von MIPI DCS: CASET/RASET werden als einzelne 4-Byte-Nutzlasttransaktionen gesendet. Die Farbinversion (`INVON`) wird standardmäßig in `disp_st7796_i80_configure()` unmittelbar nach `panel.init()` angewendet. Wenn die Ausrichtung quer ist, wird `swap_xy` beim Konfigurieren ebenfalls automatisch angewendet.

### Konfigurationsstruktur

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

#### Ausrichtungs-Enum

| Wert | Grad |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### Öffentliche API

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

### Interne Panel-Struktur (`st7796_i80_panel_t`)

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

### Vtable-Operationen des Panels

| Funktion | Beschreibung |
|---|---|
| `panel_st7796_i80_reset` | Hardware-GPIO-Reset (10-ms-Impuls) oder Software-`SWRESET` (20-ms-Verzögerung) |
| `panel_st7796_i80_init` | SLEEP OUT (100 ms) → MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET (4-Byte-Nutzlast), RASET (4-Byte-Nutzlast), `RAMWR` + DMA-Farbburst |
| `panel_st7796_i80_mirror` | Aktualisiert die `MX`/`MY`-Bits des aktiven MADCTL-Registers |
| `panel_st7796_i80_swap_xy` | Aktualisiert das `MV`-Bit des aktiven MADCTL-Registers |
| `panel_st7796_i80_invert_color` | Sendet `INVON` oder `INVOFF` |
| `panel_st7796_i80_set_gap` | Speichert die x/y-Pixelversätze |
| `panel_st7796_i80_disp_off` | Sendet `DISPOFF` oder `DISPON` |
| `panel_st7796_i80_del` | Setzt den RST-GPIO zurück und gibt die Panel-Struktur frei |

---

## Datenfluss: LVGL → DMA → Flush bereit

Der i80-Flush-Pfad ist vollständig asynchron und DMA-gesteuert. Der LVGL-Task reicht einen Pixel-Puffer ein und kehrt sofort zurück; LVGL kann das nächste Bild erst rendern, nachdem die ISR den Abschluss signalisiert hat.

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task (Core 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant Panel as Panel draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as DMA-Complete-ISR
    participant Wrapper as notify_flush_ready (ISR-Kontext)
    participant CB as i80_flush_ready_cb (BSP)

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: optionaler Farbtausch (lv_draw_sw_rgb565_swap)
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - Spaltenfenster festlegen
    Panel->>IDF: tx_param(RASET) - Zeilenfenster festlegen
    Panel->>IDF: tx_color(RAMWR, px_map, len) - startet DMA-Burst
    note over IDF: DMA-Übertragung läuft (nicht blockierend)
    IDF-->>ISR: Der Callback on_color_trans_done wird ausgelöst
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb() [= i80_flush_ready_cb im BSP]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: Nächsten Updatebereich rendern (falls vorhanden)
```

### Kritische Regeln für diesen Ablauf

- **`notify_flush_ready` läuft im ISR-Kontext.** Es ruft den Benutzer-Callback über den `user_ctx`-Zeiger auf, der bei der Konfiguration gespeichert wird — keine Heap-Allokation, kein Blockieren, keine Aufrufe der FreeRTOS-API.
- **`i80_flush_ready_cb` muss einzeilig sein.** In allen i80-Board-BSPs enthält es genau: `lv_display_flush_ready(lvgl_display);`.
- **`lvgl_flush_cb` darf nach dem Übermitteln der Bitmap nicht blockieren.** Es ruft `esp_lcd_panel_draw_bitmap()` auf und kehrt zurück; LVGL wird erst fortgesetzt, nachdem die ISR ausgelöst wurde.
- **Das Feld `on_color_trans_done` wird immer vom Wrapper injiziert** — der BSP setzt es niemals auf `io_config`. Der Wrapper überschreibt dieses Feld, bevor er `esp_lcd_new_panel_io_i80` aufruft, und leitet den Callback durch `user_ctx`.

---

## Ablauf der Board-Initialisierung

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{Backlight\nControl?}
    OPT_BL -- ja --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- nein --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{IO Expander\nNeeded?}
    OPT_IO -- ja --> IOINIT[init_io_expander\ne.g. CH422G on hmi43v3]
    OPT_IO -- nein --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\nor disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\nAllocate i80 bus handle]
    BUS --> PIO["esp_lcd_new_panel_io_i80\non_color_trans_done injizieren → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\nPanel-Struktur allokieren, Vtable befüllen"]
    PNEW --> RST["panel.reset()\nHardware- oder Software-Reset"]
    RST --> INIT["panel.init()\nRegister, Gamma-Tabellen und Timing schreiben"]
    INIT --> OPT_POST{Nach dem Init\nAnpassungen?}
    OPT_POST -- "ST7796: invert_color + swap_xy im Querformat" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120: Ausrichtung wird in init behandelt --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{Touch-Funktion\naktiviert?}
    TOUCH -- ja --> TCHINI[init_touch_controller]
    TOUCH -- nein --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\nEinfacher oder doppelter Zeichenpuffer"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{Touch-Indev\nregistriert?}
    LVTOUCH -- ja --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- nein --> DONE
    LTINDEV --> DONE([Board bereit])
```

---

## BSP-Integrationsmuster

Beide i80-Boards folgen demselben dreiteiligen Integrationsmuster. Hier ist die kanonische Form:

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

## Board-Unterstützungsmatrix

| Board | Treiber | Controller | Bits/px | Ausrichtung | IO-Expander | Touch |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | Querformat | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | Querformat | — | FT6336U |

Beide Boards werden auch mit Factory-Testanwendungen ausgeliefert, die einen schlanken eigenständigen Flush-Ready-Callback enthalten:
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> Das Board `esp32s3_hmi43v3` benötigt den CH422G I/O-Expander, um die Reset-Leitung des RM68120 anzusteuern und den GPIO der Hintergrundbeleuchtung zu steuern. Siehe [bsp.md](bsp.md) für Details zum I/O-Expander-Treiber.

---

## Unterschiede zwischen RM68120 und ST7796-i80

| Aspekt | RM68120 | ST7796 i80 |
|---|---|---|
| Registerprotokoll | Erweitert: `(cmd << 8) + byte_index` pro 16-Bit-Wort | Standard MIPI DCS: `cmd` + zusammenhängende Datenpayload |
| CASET / RASET | 8 separate `tx_param`-Aufrufe (je ein Byte) | 2 `tx_param`-Aufrufe (je 4-Byte-Payload) |
| Gammatabellen | Vollständig in `rm68120_reg_config()` beim Start programmiert | Standard-Gamma des Siliziums; kein benutzerdefiniertes Gamma beim Start |
| Seiten-Freischaltsequenz | Erforderlich: F000h–F004h-Sequenz vor den Registergruppen | Nicht erforderlich |
| Standard-Invertierung | Nicht invertiert (der Treiber wendet nur die Ausrichtung per MADCTL an) | Standardmäßig invertiert — `INVON` wird in `configure()` immer angewendet |
| Behandlung der Ausrichtung | Vollständig in `esp_lcd_new_panel_rm68120()` aufgelöst, unter Verwendung von `scr_dir_t` | `swap_xy` wird vom Wrapper in `disp_st7796_i80_configure()` für Querformat angewendet |
| Farbreihenfolge | Über `rgb_ele_order` konfigurierbar (`LCD_RGB_ELEMENT_ORDER_RGB/BGR`) | Über `rgb_ele_order` konfigurierbar |
| Farbformat der Pixel | 16/18/24 bpp über COLMOD (0x55/0x66/0x77) | 16/18/24 bpp über COLMOD (0x55/0x66/0x77) |

---

## Vergleich mit anderen Display-Bustypen

```mermaid
graph LR
    subgraph i80["i80 - Dieses Modul"]
        I1[8 oder 16 parallele Datenleitungen]
        I2[MCU-gesteuertes WR / CS / DC]
        I3[DMA-Burst → ISR bereit zum Flushen]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 serielle MOSI-Leitung]
        S2[CS / DC GPIO]
        S3[SPI-ISR bereit zum Flushen]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[RGB565-Streaming · 16 Leitungen]
        R2[VSYNC / HSYNC / DE-Timing]
        R3[VSync-Ereignis löst Flush aus]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| Eigenschaft | i80 (dieses Modul) | SPI | RGB |
|---|---|---|---|
| Datenleitungen | 8 oder 16 | 1 (MOSI) | 16 (RGB565) |
| Timingsteuerung | MCU (WR-Impuls) | MCU (CLK-Flanke) | Panel (VSYNC/HSYNC) |
| Flush-Trigger | `on_color_trans_done` DMA-ISR | DMA-ISR / `notify_flush_ready` | `disp_on_vsync_event` |
| Framebuffer | Teilweise — im DMA-fähigen RAM des MCU | Teilweise — im RAM des MCU | Vollständiger Frame — typischerweise PSRAM |
| Typische Panelgröße | 3,5–5″ | ≤ 3,5″ | 4,3–7″ |
| Anzahl der GPIOs | Hoch (8–16 Daten + Steuerung) | Niedrig (≤ 4) | Sehr hoch (16 Daten + Synchronisation) |

---

## Speicheraspekte

Die i80-Treiber selbst allozieren nur eine kleine Struct pro Panel (`calloc(1, sizeof(<panel>_t))`). Der gesamte wesentliche Speicher gehört zum BSP:

- **Draw-Buffer:** Wird in `init_lvgl()` über `heap_caps_malloc(..., MALLOC_CAP_DMA)` alloziert. **DMA-fähiger internes DRAM ist erforderlich** — die i80-DMA-Engine des ESP32-S3 kann ohne spezielle Konfiguration nicht auf den PSRAM zugreifen.
- **Einfacher oder doppelter Puffer:** Wird pro Board über die Compile-Time-Flag `DISPLAY_USE_DOUBLE_BUFFER_FLAG` gesteuert. Double Buffering vermeidet Tearing, verdoppelt jedoch die Allokierung des DMA-Puffers.
- **Der Flush-Pfad ist ohne Speicherallokierung:** Der ISR-Handler `notify_flush_ready` führt keine Heap-Operationen aus.
- **Snapshot-Funktion:** Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, schreibt `lvgl_flush_cb` während des Flushes Pixelblöcke in eine Datei. Die Blockgröße ist auf 120 Bytes festgelegt, um den Stack zu entlasten.

Siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die Heap-Budget-Analyse über die verschiedenen Display-Konfigurationen hinweg.

---

## Verwandte Dokumentation

| Dokument | Thema |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Architektur auf oberster Ebene: SPI vs. i80 vs. RGB, physische/logische Auflösung, Berechnung der Ausrichtung |
| [display_drivers_spi.md](display_drivers_spi.md) | SPI-Bustreiber: ILI9341, SPI-Variante ST7796 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | RGB-Parallel-Streaming-Treiber: EK9716, ILI9485, ST7262 |
| [bsp.md](bsp.md) | Board Support Package: board_init, Touch-Controller, IO-Expander, Steuerungsereignisse |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap-Budgets, Dimensionierung des DMA-Puffers, Hinweise zur Fragmentierung |
