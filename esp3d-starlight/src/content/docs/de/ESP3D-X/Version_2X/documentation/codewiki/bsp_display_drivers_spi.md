---
title: "BSP-Display-Treiber — SPI (`bsp_display_drivers_spi`)"
---

# BSP-Display-Treiber — SPI (`bsp_display_drivers_spi`)

## Einführung

Das Modul `bsp_display_drivers_spi` stellt Treiber auf Hardware-Ebene für SPI-Panel-Controller bereit, die für alle ESP32-Boards gelten, die ihr TFT-LCD-Display über einen 4-adrigen SPI-Bus anschließen. Es ist die unterste Schicht des Display-Stacks: Es verwaltet den SPI-Bus, konfiguriert den Panel-IC und stellt einen `esp_lcd_panel_handle_t` bereit, den die BSP-Board-Initialisierungsschicht verwendet, um den Flush-Callback von LVGL einzubinden.

Zwei Display-Controller werden unterstützt:

| Treiber | IC | Typische Auflösung | Boards |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Eine gemeinsame Konfigurationsstruktur für die Hintergrundbeleuchtung (`disp_backlight`) gehört ebenfalls zu diesem Modul und wird von beiden Treibern verwendet.

> **Hinweis zum Umfang:** Dieses Modul behandelt ausschließlich SPI-Panel-Controller. Für Intel-8080 (i80)-Parallel-Bus-Treiber siehe [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md). Für RGB-Parallel-Treiber siehe [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md). Für die Ausrichtungs-/Rotationsmathematik und das physikalische-vs-logische Auflösungsmodell, das allen Display-Typen gemeinsam ist, siehe [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph LVGL["LVGL (Core 1)"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["BSP-Board-Initialisierung (board_init.c)"]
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

## Position des Moduls in der HAL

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

    BOARD -->|ruft configure + get_handles auf| SPI
    BOARD -->|ruft configure + get_handles auf| I80
    BOARD -->|verweist auf Konfigurationsstrukturen| RGB
    SPI -->|teilt möglicherweise den SPI-Bus mit| TOUCH
```

---

## Dateizuordnung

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

## Komponentenreferenz

### 1. ILI9341-SPITreiber (`disp_ili9341`)

#### 1.1 Konfiguration — `spi_ili9341_config_t`

**Datei:** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

Eine einzelne flache Struktur, gruppiert in benannte Sub-Strukturen, die alle einstellbaren Parameter des ILI9341-Displays erfasst:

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

**Ausrichtungswerte** (`spi_ili9341_orientation_t`):

| Wert | gesetzte MADCTL-Bits | Physisches Ergebnis |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT` (0) | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE` (1) | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED` (2) | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED` (3) | MV | 270° — 320 × 240 |

**Wichtige Felder:**

| Feld | Zweck |
|---|---|
| `spi_bus.is_master` | `true` setzen, damit der Treiber `spi_bus_initialize()` aufruft. `false` setzen, wenn der Bus geteilt wird (z. B. gemeinsam mit Touch XPT2046). |
| `spi_bus.clock_speed_hz` | Typischer Wert: 40 MHz für ILI9341. |
| `interface.swap_color_bytes` | Wenn `true`, wird `LCD_RGB_ELEMENT_ORDER_BGR` ausgewählt und die RGB565-Ausgabe von LVGL byte-getauscht, um der nativen Byte-Reihenfolge des Panels zu entsprechen. |
| `lvgl.enable_callbacks` | Muss `true` sein, damit `on_color_trans_done` → `notify_lvgl_flush_ready` verdrahtet wird. |
| `backlight.pin` | Auf `-1` setzen, wenn die Hintergrundbeleuchtung per PWM über einen separaten Treiber gesteuert wird oder nicht vorhanden ist. |

#### 1.2 Interne Panel-Struktur — `ili9341_panel_t`

**Datei:** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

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

Das Feld `madctl_val` ist das Spiegelabbild des ILI9341-MADCTL-Registers (0x36) zur Laufzeit. Alle Ausrichtungsoperationen (`mirror`, `swap_xy`) aktualisieren dieses Feld und schreiben es sofort zurück an das Panel.

#### 1.3 Initialisierungskommandotabelle — `ili9341_init_commands[]`

Der Treiber enthält eine eingebaute `ili9341_init_cmd_t`-Tabelle, die Folgendes abdeckt:

- Power Control A/B (0xCB, 0xCF)
- Driver Timing Control A/B (0xE8, 0xEA)
- Power On Sequence Control (0xED)
- Pump Ratio Control (0xF7)
- Power Control 1 & 2 (0xC0, 0xC1)
- VCOM Control 1 (0xC5) — abgestimmt, um den weißen Randglanz beim Hochfahren zu beheben; VCOM Control 2 wurde absichtlich weggelassen, um den Werkswert im NVM zu erhalten
- Frame Rate Control bei 70 Hz (0xB1)
- Display Function Control (0xB6)
- 3-Gamma-Deaktivierung (0xF2)
- Positive & Negative Gamma Correction (0xE0, 0xE1)

Die Tabelle wird durch einen Sentinel-Eintrag mit `data_bytes == 0xFF` beendet. MADCTL, COLMOD, SLPOUT und DISPON werden nach der Tabelle in kontrollierter Reihenfolge gesendet.

#### 1.4 Panel-Operationen

Alle Operationen implementieren die Vtable `esp_lcd_panel_t`:

| Funktion | Befehl(e) | Hinweise |
|---|---|---|
| `panel_ili9341_reset` | HW: GPIO-Toggle; SW: `SWRESET` (0x01) | 10-ms-Verzögerungen um den HW-Toggle herum; 20 ms nach dem SW-Reset |
| `panel_ili9341_init` | Power-/Timing-/Gamma-Tabelle → `MADCTL` → `COLMOD` → `SLPOUT` | 120-ms-Verzögerung nach `SLPOUT` vor `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET` (0x2A) → `RASET` (0x2B) → `RAMWR` (0x2C) | Wendet die `x_gap`/`y_gap`-Versätze an; Anzahl der Bytes = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL` (0x36) | Setzt/löscht `MX_BIT` und `MY_BIT` in `madctl_val` |
| `panel_ili9341_swap_xy` | `MADCTL` (0x36) | Setzt/löscht `MV_BIT` in `madctl_val` |
| `panel_ili9341_invert_color` | `INVON` (0x21) / `INVOFF` (0x20) | |
| `panel_ili9341_set_gap` | — (nur gespeichert) | Versatz wird in `draw_bitmap` angewendet |
| `panel_ili9341_disp_on_off` | `DISPON` (0x29) / `DISPOFF` (0x28) | |
| `panel_ili9341_del` | — | Setzt den RST-GPIO zurück, gibt `ili9341_panel_t` frei |

#### 1.5 Initialisierungssequenz

`ili9341_spi_configure()` ist der einzige öffentliche Einstiegspunkt. Es führt die vollständige Initialisierungssequenz aus:

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[Configure backlight GPIO\ninitially OFF]
    B --> C{spi_bus.is_master?}
    C -- ja --> D[spi_bus_initialize]
    C -- nein --> E[skip bus init\nbus already shared]
    D --> F[esp_lcd_new_panel_io_spi\ncreates io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\ncreates panel_handle\nmaps vtable]
    G --> H[esp_lcd_panel_reset\nhardware or software reset]
    H --> I[esp_lcd_panel_init\npower/timing/gamma cmds\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\nper orientation]
    J --> K[esp_lcd_panel_mirror\nper orientation]
    K --> L{invert_colors?}
    L -- ja --> M[esp_lcd_panel_invert_color]
    L -- nein --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[GPIO-Hintergrundbeleuchtung EIN]
    O --> P[return ESP_OK\n_is_initialized = true]
```

#### 1.6 Öffentliche API

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. ST7796-SPI-Treiber (`disp_st7796`)

#### 2.1 Konfigurationsstrukturen

Der ST7796-Treiber enthält zwei parallele Konfigurations-APIs:

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — definiert in `st7796.h`, verwendet von Boards, die `esp_lcd_new_panel_st7796()` direkt aufrufen:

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

**`spi_st7796_config_t`** — definiert in `disp_st7796_config.h`, die neuere API mit gruppierten Unterstrukturen, die in ihrer Form `spi_ili9341_config_t` entspricht:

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

**Ausrichtungswerte** (`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`):

| Wert | Physisches Ergebnis |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 Interne Panel-Struktur — `lcd_panel_t`

**Datei:** `hardware/common/drivers/disp_st7796/st7796.c`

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

#### 2.3 Panel-Operationen

| Funktion | Befehl(e) | Anmerkungen |
|---|---|---|
| `lcd_panel_reset` | HW: GPIO-Umschaltung; SW: `SWRESET` | Gleiches Timing wie ILI9341 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → Extension Cmd2 aktivieren (0xF0=0xC3) → Positives/Negatives Gamma (0xE0, 0xE1) → Extension Cmd2 deaktivieren (0xF0=0x3C) → `DISPON` | `DISPON` wird innerhalb von `init` gesendet; anders als beim ILI9341 wird es nicht separat in `_configure` gesendet |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | Identische Pixel-Stream-Kodierung wie ILI9341 |
| `lcd_panel_mirror` | `MADCTL` | MX/MY-Bits |
| `lcd_panel_swap_xy` | `MADCTL` | MV-Bit |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | Gespeichert, angewendet in `draw_bitmap` |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | GPIO-Reset + `free` |

#### 2.4 Initialisierung über `esp_lcd_new_panel_st7796`

Anders als der ILI9341-Treiber, der eine separate `_configure`-Fassade besitzt, verwendet der ST7796-Treiber `esp_lcd_new_panel_st7796()` als einzige Factory, die intern `reset` und `init` aufruft:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[Allocate lcd_panel_t\nconfigure GPIO for RST pin]
    B --> C[Populate vtable:\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\nHW or SW reset]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{Ausrichtung?}
    F -- landscape or\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait or\nportrait_invert --> H[swap_xy überspringen]
    G --> I{Ausrichtung?}
    H --> I
    I -- portrait_invert oder\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- Hochformat oder\nQuerformat --> K[Spiegelung überspringen]
    J --> L[disp_panel-Handle zurückgeben]
    K --> L
```

#### 2.5 Öffentliche API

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

### 3. Konfiguration der Hintergrundbeleuchtung (`disp_backlight`)

**Datei:** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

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

Wenn `pwm_control = false`, werden nur `gpio_num` und `output_invert` verwendet; der Treiber legt einen festen Logikpegel an. Dies ist der Normalfall für SPI-TFT-Boards, bei denen die Helligkeit entweder vollständig eingeschaltet oder ausgeschaltet ist.

> **Hinweis:** Bei beiden SPI-Treibern ist die grundlegende GPIO-Steuerung der Hintergrundbeleuchtung (ein/aus) direkt in `spi_ili9341_config_t.backlight` und `spi_st7796_config_t.backlight` eingebettet und wird vollständig innerhalb der Konfigurationsfunktion des Treibers behandelt. `backlight_config_t` wird von Boards verwendet, die die Hintergrundbeleuchtung unabhängig vom Paneltreiber verwalten (z. B. für PWM-Dimmung über LEDC).

---

## LVGL-Integration

Die SPI-Treiber rufen keine LVGL-APIs direkt auf. Die Board-Initialisierungsschicht ([`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)) besitzt die Integration-Brücke über drei Funktionen: `init_lvgl`, `lvgl_flush_cb` und `notify_lvgl_flush_ready`.

### Datenfluss: LVGL-Flush bis zur SPI-Übertragung

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>(Core 1)
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as SPI-Panel-Treiber<br/>(ili9341 / st7796)
    participant HW as LCD-Hardware<br/>(SPI-Bus + Panel-IC)

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: optional: Abfangen für die Snapshot-Funktion<br/>(px_map in Chunks in SD-Datei schreiben, 120 B/Chunk)
    BSP->>BSP: optionaler RGB565-Byte-Swap<br/>lv_draw_sw_rgb565_swap()<br/>wenn DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET - Spaltenfenster festlegen
    DRV->>HW: RASET - Zeilenfenster festlegen
    DRV->>HW: RAMWR + DMA-Pixel-Burst
    HW-->>BSP: on_color_trans_done IRQ<br/>(SPI-DMA-Übertragung abgeschlossen)
    BSP->>LV: lv_display_flush_ready(disp)<br/>über notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — Callback für den Abschluss des Flush-Vorgangs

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

Dieser Callback wird in `init_lvgl()` über Folgendes registriert:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

`user_ctx` ist der `lv_display_t *`-Zeiger, sodass der Callback keine Abhängigkeit von globalem Zustand hat. `notify_lvgl_flush_ready` muss über `lvgl.enable_callbacks = true` in der Treiberkonfiguration aktiviert werden; wenn Callbacks deaktiviert sind, muss `lvgl_flush_cb` `lv_display_flush_ready()` direkt aufrufen (synchroner Modus).

> ⚠️ **LVGL-Threadbeschränkung:** `lv_display_flush_ready()` muss außerhalb des LVGL-Tasks oder aus einem ISR-sicheren Kontext aufgerufen werden. Der Callback für den Abschluss der SPI-DMA läuft in einem ESP-IDF-ISR-Kontext und erfüllt damit diese Anforderung. Rufen Sie ihn niemals selbst in `lvgl_flush_cb` auf, wenn DMA-Callbacks verwendet werden — dies führt zu einer doppelten Benachrichtigung und beschädigt die LVGL-Render-Pipeline.

### `init_lvgl` — Anbindung des Displays an LVGL

Die Funktion `init_lvgl()` in der `board_init.c` jedes Boards führt diese Schritte in dieser Reihenfolge aus:

1. `lv_init()` — initialisiert die LVGL-Interna
2. Holen von `panel_handle` und `io_handle` vom Treiber (`ili9341_spi_get_*` / `st7796_spi_get_*`)
3. `lv_display_create(width, height)` — erstellt das LVGL-Display-Objekt
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — Allokieren von einem oder zwei DMA-fähigen Zeichenpuffern
5. `lv_display_set_buffers(...)` — Registrieren der Puffer in `LV_DISPLAY_RENDER_MODE_PARTIAL`
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — Speichern des Panel-Handles für `lvgl_flush_cb`
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. Erstellen und Starten des `esp_timer`, der `increase_lvgl_tick` periodisch aufruft
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — Anbinden von `notify_lvgl_flush_ready`
11. Registrieren der Eingabegeräte für Touch / Taster / Encoder / Schalter / Potentiometer, sofern erforderlich

### Puffer-Strategie

| Konfiguration | Puffer | Render-Modus |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × (`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`) Bytes | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × gleiche Größe | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

Beide Puffer werden mit `MALLOC_CAP_DMA` alloziert, um Zero-Copy-SPI-DMA-Übertragungen zu ermöglichen. Ein Allokationsfehler während `init_lvgl` gibt `ESP_ERR_NO_MEM` zurück und wird als fataler Board-Init-Fehler weitergereicht.

### Zusammenspiel mit der Snapshot-Funktion

Wenn `ESP3D_SNAPSHOT_FEATURE` aktiviert ist, fängt `lvgl_flush_cb` jeden partiellen Flush ab, um Roh-Pixeldaten (in Blöcken zu 120 Bytes) in eine offene SD-Datei zu schreiben; die Synchronisation erfolgt über `g_snapshot.mutex`. Dies geschieht vor der SPI-Übertragung und beeinflusst die normale Display-Ausgabe nicht. Die Struktur `snapshot_state_t` finden Sie in `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`.

---

## Zuordnung von Boards zu Treibern

```mermaid
graph LR
    subgraph Boards["Boards mit SPI-Treibern"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["SPI-Treiber"]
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

### Hinweise pro Board

| Board | Treiber | Touch-IC | SPI-Bus-Sharing |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | Gemeinsamer SPI-Bus — Display und Touch auf demselben Host |
| `esp32_2432s028r` | ILI9341 | XPT2046 | Gemeinsamer SPI-Bus |
| `esp32_3248s035c` | ST7796 | Kapazitiv (I²C) | Display auf eigenem SPI-Bus |
| `esp32_3248s035r` | ST7796 | XPT2046 | Gemeinsamer SPI-Bus |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911 (I²C) | Display auf eigenem SPI-Bus |
| `dlc32_max_lcd` | ST7796 | — | — |

Wenn der XPT2046 (resistiver Touch) den SPI-Bus mit dem Display teilt, muss `spi_bus.is_master` für das erste Gerät `true` sein, damit dieser Gerät den Bus initialisiert, und `false` für die folgenden Geräte am selben Host. Siehe [`bsp_touch_controllers.md`](bsp_touch_controllers.md) für Details zu SPI beim XPT2046.

---

## Vergleich: ILI9341 vs. ST7796

| Aspekt | ILI9341 | ST7796 |
|---|---|---|
| **Auflösung** | 240 × 320 max | 320 × 480 max |
| **Einstiegspunkt der Initialisierung** | Separate `ili9341_spi_configure()`-Fassade | Einzelne `esp_lcd_new_panel_st7796()`-Factory |
| **Platzierung von `DISPON`** | Nach `init`, in `_configure` über `disp_on_off(true)` | Direkt in `lcd_panel_init` selbst |
| **Gamma-Initialisierung** | Vollständiges positives + negatives Gamma (0xE0, 0xE1) + ausführliche Abstimmung der Stromversorgung | Positives + negatives Gamma über den Extension-Cmd2-Block (0xF0 über Gate) |
| **Farbtiefe** | 16-Bit RGB565 oder 18-Bit RGB666 | 16-Bit oder 18-Bit |
| **Orientierungs-API** | `spi_ili9341_orientation_t` — benannte Ausrichtungen Portrait/Landscape | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **Stil der Konfigurationsstruktur** | `spi_ili9341_config_t` (verschachtelte Sub-Structs) | `esp_spi_st7796_config_t` (flach + `esp_lcd`-Typen) **oder** `spi_st7796_config_t` (verschachtelt, neuer) |
| **VCOM Control 2** | Absichtlich weggelassen — behält den NVM-Fabrikwert bei | Nicht zutreffend |
| **Handle-Zugriffsfunktionen** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## Ausrichtung und MADCTL

Beide Treiber verwenden das MADCTL-Register (0x36), um die Displayausrichtung zur Laufzeit zu steuern. Die gleiche Bit-Semantik gilt für beide ICs:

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

**Zuordnung Ausrichtung → MADCTL (Implementierung ILI9341):**

| Ausrichtung | swap_xy | mirror_x | mirror_y | Resultierende MADCTL-Bits |
|---|---|---|---|---|
| Hochformat (0°) | false | true | false | MX |
| Querformat (90°) | true | true | true | MX + MY + MV |
| Hochformat invertiert (180°) | false | false | true | MY |
| Querformat invertiert (270°) | true | false | false | MV |

Die Operationen `mirror` und `swap_xy` aktualisieren den aktuellen `madctl_val`-Shadow und veranlassen sofort eine MADCTL-Schreiboperation — es gibt keinen verzögerten Apply-Schritt.

> Siehe [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) für die systemweite Diskussion der Semantik von `swap_xy` + `mirror` und der Konventionen für physische vs. logische Auflösung, die für alle Display-Treibertypen gelten.

---

## Speicherbeschränkungen

Alle Allokationen folgen den eingebetteten Speicherregeln des Projekts (ESP32, begrenzter DRAM):

- `ili9341_panel_t` und `lcd_panel_t` werden mit `calloc(1, sizeof(...))` alloziert — immer mit `NULL` geprüft; bei einem Fehler wird `ESP_ERR_NO_MEM` zurückgegeben.
- Die GPIO-Konfiguration (`gpio_config()`) verwendet stacklokale `io_conf`-Strukturen.
- Keine dynamischen Allokationen im normalen Render-Pfad (`draw_bitmap`) — SPI-Transaktionen verwenden statische Deskriptoren, die vom ESP-IDF-Treiber `spi_master` verwaltet werden.
- Die LVGL-DMA-Zeichenpuffer werden in `init_lvgl()` mit `MALLOC_CAP_DMA` alloziert; Double-Buffering verdoppelt den Bedarf und muss gegen den verfügbaren Heap abgewogen werden.
- Die Tabelle `ili9341_init_commands[]` ist `static const` und liegt im Flash (rodata) — kein DRAM-Verbrauch zur Laufzeit.

---

## Verwandte Dokumentation

| Dokument | Zusammenhang |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Display-Treiberarchitektur auf Systemebene; physische vs. logische Auflösung; Orientierungs-/Rotationsmathematik für alle Treibertypen |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Display-Treiber für den Intel-8080-Parallelbus (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Display-Treiber für den RGB-Parallelbus (EK9716, ILI9485, ST7262) |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | Board-Init-Schicht, die diese Treiber aufruft und LVGL verdrahtet |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Touch-Treiber — XPT2046 kann das SPI-Bus mit dem Display teilen |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | TFT-/LVGL-UI × SKU-Matrix, die zeigt, welche Boards welchen Display-Treiber verwenden |
