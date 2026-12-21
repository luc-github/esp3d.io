---
title: "BSP 顯示器驅動程式 — SPI（`bsp_display_drivers_spi`）"
---

# BSP 顯示器驅動程式 — SPI（`bsp_display_drivers_spi`）

## 簡介

`bsp_display_drivers_spi` 模組為所有透過 4 線 SPI 匯流排連接 TFT LCD 顯示器的 ESP32 主機板，提供硬體層級的 SPI 面板控制器驅動程式。它是顯示堆疊的最底層：負責持有 SPI 匯流排、設定面板 IC，並對外提供 `esp_lcd_panel_handle_t`，供 BSP 主機板初始化層取用，以連接 LVGL 的 flush 回呼。

支援兩種顯示控制器：

| 驅動程式 | IC | 典型解析度 | 主機板 |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`、`esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911` |

共用的背光組態結構（`disp_backlight`）也屬於此模組，並由兩種驅動程式共同參照。

> **範圍說明：** 此模組僅涵蓋 SPI 面板控制器。Intel 8080（i80）並列匯流排驅動程式請見 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)。RGB 並列驅動程式請見 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)。方向／旋轉的計算方式，以及所有顯示類型共用的實體與邏輯解析度模型，請見 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 架構總覽

```mermaid
graph TD
    subgraph LVGL["LVGL（核心 1）"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["BSP 主機板初始化（board_init.c）"]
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

## HAL 中的模組位置

```mermaid
graph LR
    HAL[硬體抽象層]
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

    BOARD -->|呼叫 configure + get_handles| SPI
    BOARD -->|呼叫 configure + get_handles| I80
    BOARD -->|參照組態結構| RGB
    SPI -->|可能共用 SPI 匯流排| TOUCH
```

---

## 檔案地圖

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

## 元件參考

### 1. ILI9341 SPI 驅動程式（`disp_ili9341`）

#### 1.1 組態 — `spi_ili9341_config_t`

**檔案：** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

一個扁平的單一結構，依名稱分組為多個子結構，涵蓋 ILI9341 顯示器的所有可調參數：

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

**方向數值**（`spi_ili9341_orientation_t`）：

| 數值 | 設定的 MADCTL 位元 | 實體結果 |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT`（0） | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE`（1） | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED`（2） | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED`（3） | MV | 270° — 320 × 240 |

**主要欄位：**

| 欄位 | 用途 |
|---|---|
| `spi_bus.is_master` | 設為 `true` 時，驅動程式會呼叫 `spi_bus_initialize()`。當匯流排為共用時（例如與觸控 XPT2046 共用）請設為 `false`。 |
| `spi_bus.clock_speed_hz` | 典型值：ILI9341 為 40 MHz。 |
| `interface.swap_color_bytes` | 設為 `true` 時，會選擇 `LCD_RGB_ELEMENT_ORDER_BGR`，並將 LVGL 的 RGB565 輸出進行位元組交換，以符合面板的原生位元組順序。 |
| `lvgl.enable_callbacks` | 必須為 `true`，才能將 `on_color_trans_done` 連接至 `notify_lvgl_flush_ready`。 |
| `backlight.pin` | 若背光由獨立驅動程式以 PWM 控制，或沒有背光，請設為 `-1`。 |

#### 1.2 內部面板結構 — `ili9341_panel_t`

**檔案：** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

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

`madctl_val` 欄位是 ILI9341 MADCTL 暫存器（0x36）的執行期影子副本。所有方向操作（`mirror`、`swap_xy`）都會更新此欄位，並立即寫回面板。

#### 1.3 初始化指令表 — `ili9341_init_commands[]`

驅動程式內建一份 `ili9341_init_cmd_t` 表格，涵蓋：

- 電源控制 A/B（0xCB、0xCF）
- 驅動器時序控制 A/B（0xE8、0xEA）
- 電源開啟序列控制（0xED）
- 泵壓比控制（0xF7）
- 電源控制 1 與 2（0xC0、0xC1）
- VCOM 控制 1（0xC5）— 經過調整以修正開機時邊緣泛白的問題；VCOM 控制 2 則刻意省略，以保留 NVM 的出廠值
- 70 Hz 的更新率控制（0xB1）
- 顯示功能控制（0xB6）
- 停用 3-Gamma（0xF2）
- 正負 Gamma 校正（0xE0、0xE1）

表格以 `data_bytes == 0xFF` 的哨兵項目結尾。MADCTL、COLMOD、SLPOUT 與 DISPON 會在表格之後依受控的順序送出。

#### 1.4 面板操作

所有操作都實作 `esp_lcd_panel_t` vtable：

| 函式 | 指令 | 備註 |
|---|---|---|
| `panel_ili9341_reset` | 硬體：GPIO 翻轉；軟體：`SWRESET`（0x01） | 硬體翻轉前後各有 10 ms 延遲；軟體重置後為 20 ms |
| `panel_ili9341_init` | 電源／時序／Gamma 表格 → `MADCTL` → `COLMOD` → `SLPOUT` | `SLPOUT` 之後延遲 120 ms 再送 `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET`（0x2A）→ `RASET`（0x2B）→ `RAMWR`（0x2C） | 套用 `x_gap`／`y_gap` 偏移；位元組數 = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL`（0x36） | 設定／清除 `madctl_val` 中的 `MX_BIT` 與 `MY_BIT` |
| `panel_ili9341_swap_xy` | `MADCTL`（0x36） | 設定／清除 `madctl_val` 中的 `MV_BIT` |
| `panel_ili9341_invert_color` | `INVON`（0x21）／`INVOFF`（0x20） | |
| `panel_ili9341_set_gap` | —（僅儲存） | 偏移量在 `draw_bitmap` 中套用 |
| `panel_ili9341_disp_on_off` | `DISPON`（0x29）／`DISPOFF`（0x28） | |
| `panel_ili9341_del` | — | 重置 RST GPIO，釋放 `ili9341_panel_t` |

#### 1.5 初始化序列

`ili9341_spi_configure()` 是唯一的公開進入點，會執行完整的初始化序列：

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[設定背光 GPIO\n初始為關閉]
    B --> C{spi_bus.is_master?}
    C -- 是 --> D[spi_bus_initialize]
    C -- 否 --> E[跳過匯流排初始化\n匯流排已共用]
    D --> F[esp_lcd_new_panel_io_spi\n建立 io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\n建立 panel_handle\n對應 vtable]
    G --> H[esp_lcd_panel_reset\n硬體或軟體重置]
    H --> I[esp_lcd_panel_init\n電源／時序／Gamma 指令\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\n依方向設定]
    J --> K[esp_lcd_panel_mirror\n依方向設定]
    K --> L{invert_colors?}
    L -- 是 --> M[esp_lcd_panel_invert_color]
    L -- 否 --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[GPIO 背光開啟]
    O --> P[回傳 ESP_OK\n_is_initialized = true]
```

#### 1.6 Public API

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. ST7796 SPI 驅動程式（`disp_st7796`）

#### 2.1 組態結構

ST7796 驅動程式提供兩組並行的組態 API：

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — 定義於 `st7796.h`，供直接呼叫 `esp_lcd_new_panel_st7796()` 的主機板使用：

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

**`spi_st7796_config_t`** — 定義於 `disp_st7796_config.h`，是較新的分組子結構 API，其形狀與 `spi_ili9341_config_t` 相對應：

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

**方向數值**（`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`）：

| 數值 | 實際結果 |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 內部面板結構 — `lcd_panel_t`

**檔案：** `hardware/common/drivers/disp_st7796/st7796.c`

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

#### 2.3 面板操作

| 函式 | 指令 | 備註 |
|---|---|---|
| `lcd_panel_reset` | 硬體：GPIO 翻轉；軟體：`SWRESET` | 時序與 ILI9341 相同 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → 啟用 Extension Cmd2（0xF0=0xC3）→ 正／負 Gamma（0xE0、0xE1）→ 停用 Extension Cmd2（0xF0=0x3C）→ `DISPON` | `DISPON` 是在 `init` 內部發出的；與 ILI9341 不同，不會在 `_configure` 中另外發出 |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | 像素串流的編碼方式與 ILI9341 完全相同 |
| `lcd_panel_mirror` | `MADCTL` | MX／MY 位元 |
| `lcd_panel_swap_xy` | `MADCTL` | MV 位元 |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | 先儲存起來，在 `draw_bitmap` 中套用 |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | GPIO 重置 + `free` |

#### 2.4 透過 `esp_lcd_new_panel_st7796` 初始化

與具有獨立 `_configure` 門面的 ILI9341 驅動程式不同，ST7796 驅動程式使用 `esp_lcd_new_panel_st7796()` 作為唯一的工廠函式，其內部會呼叫 `reset` 與 `init`：

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[配置 lcd_panel_t\n為 RST 接腳設定 GPIO]
    B --> C[填入 vtable：\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\n硬體或軟體重置]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{方向？}
    F -- landscape 或\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait 或\nportrait_invert --> H[跳過 swap_xy]
    G --> I{方向？}
    H --> I
    I -- portrait_invert 或\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- portrait 或\nlandscape --> K[跳過 mirror]
    J --> L[回傳 disp_panel 控制代碼]
    K --> L
```

#### 2.5 Public API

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

### 3. 背光設定（`disp_backlight`）

**檔案：** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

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

當 `pwm_control = false` 時，只會使用 `gpio_num` 與 `output_invert`；驅動程式會輸出固定的邏輯電位。對於亮度只有全亮或關閉兩種狀態的 SPI TFT 開發板而言，這是常見的情況。

> **注意：** 對兩種 SPI 驅動程式而言，基本的背光 GPIO 控制（開／關）都直接內建在 `spi_ili9341_config_t.backlight` 與 `spi_st7796_config_t.backlight` 中，並完全由驅動程式的設定函式處理。`backlight_config_t` 則供那些將背光與面板驅動程式分開管理的開發板使用（例如透過 LEDC 進行 PWM 調光）。

---

## LVGL 整合

SPI 驅動程式不會直接呼叫任何 LVGL API。開發板初始化層（[`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)）透過三個函式負責整合橋接：`init_lvgl`、`lvgl_flush_cb` 與 `notify_lvgl_flush_ready`。

### 資料流：從 LVGL 刷新到 SPI 傳輸

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>（核心 1）
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as SPI 面板驅動程式<br/>（ili9341 / st7796）
    participant HW as LCD 硬體<br/>（SPI 匯流排 + 面板 IC）

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: 選選：為快照功能進行攔截<br/>（將 px_map 以每塊 120 B 分段寫入 SD 檔案）
    BSP->>BSP: 選用的 RGB565 位元組交換<br/>lv_draw_sw_rgb565_swap()<br/>若為 DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET - 設定欄（column）視窗
    DRV->>HW: RASET - 設定列（row）視窗
    DRV->>HW: RAMWR + DMA 像素突發傳輸
    HW-->>BSP: on_color_trans_done 中斷<br/>（SPI DMA 傳輸完成）
    BSP->>LV: lv_display_flush_ready(disp)<br/>透過 notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — 輸出完成回呼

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

此回呼函式在 `init_lvgl()` 中透過以下方式註冊：

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

`user_ctx` 就是 `lv_display_t *` 指標，因此此回呼函式不依賴任何全域狀態。`notify_lvgl_flush_ready` 必須在驅動程式設定中透過 `lvgl.enable_callbacks = true` 啟用；當回呼被停用時，`lvgl_flush_cb` 必須直接呼叫 `lv_display_flush_ready()`（同步模式）。

> ⚠️ **LVGL 執行緒限制：** `lv_display_flush_ready()` 必須在 LVGL 任務之外，或在中斷安全（ISR-safe）的內容中呼叫。SPI DMA 完成回呼是在 ESP-IDF 的 ISR 內容中執行，這符合此項要求。當使用 DMA 回呼時，切勿在 `lvgl_flush_cb` 本身內部呼叫它——這樣會造成重複通知並破壞 LVGL 的渲染管線。

### `init_lvgl` — 將顯示器接到 LVGL

各開發板 `board_init.c` 中的 `init_lvgl()` 函式依序執行以下步驟：

1. `lv_init()` — 初始化 LVGL 內部機制
2. 從驅動程式取得 `panel_handle` 與 `io_handle`（`ili9341_spi_get_*` / `st7796_spi_get_*`）
3. `lv_display_create(width, height)` — 建立 LVGL 顯示器物件
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — 配置一個或兩個可進行 DMA 的繪圖緩衝區
5. `lv_display_set_buffers(...)` — 以 `LV_DISPLAY_RENDER_MODE_PARTIAL` 註冊緩衝區
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — 儲存面板控制代碼供 `lvgl_flush_cb` 使用
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. 建立並啟動定期呼叫 `increase_lvgl_tick` 的 `esp_timer`
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — 連接 `notify_lvgl_flush_ready`
11. 依需要註冊觸控／按鍵／编码器／開關／電位器等輸入裝置

### 緩衝區策略

| 設定 | 緩衝區 | 渲染模式 |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 ×（`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`）位元組 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × 相同大小 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

兩個緩衝區都以 `MALLOC_CAP_DMA` 配置，以允許零複製的 SPI DMA 傳輸。若在 `init_lvgl` 期間配置失敗，會回傳 `ESP_ERR_NO_MEM`，並向上層傳遞為致命的開發板初始化錯誤。

### 與快照功能的互動

啟用 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb` 會攔截每一次的部分刷新，並透過 `g_snapshot.mutex` 進行同步，將原始像素資料（以 120 位元組為單位分段）寫入已開啟的 SD 檔案。這發生在 SPI 傳輸之前，且不影響正常的顯示輸出。`snapshot_state_t` 結構請參見 `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`。

---

## 開發板與驅動程式對應

```mermaid
graph LR
    subgraph Boards["使用 SPI 驅動程式的開發板"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["SPI 驅動程式"]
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

### Per-Board Notes

| Board | Driver | Touch IC | SPI Bus Sharing |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | Shared SPI bus — display and touch on same host |
| `esp32_2432s028r` | ILI9341 | XPT2046 | Shared SPI bus |
| `esp32_3248s035c` | ST7796 | Capacitive (I²C) | Display on dedicated SPI bus |
| `esp32_3248s035r` | ST7796 | XPT2046 | Shared SPI bus |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911 (I²C) | Display on dedicated SPI bus |
| `dlc32_max_lcd` | ST7796 | — | — |

When XPT2046 (resistive touch) shares the SPI bus with the display, `spi_bus.is_master` must be `true` for the first device to initialize the bus and `false` for subsequent devices on the same host. See [`bsp_touch_controllers.md`](bsp_touch_controllers.md) for XPT2046 SPI details.

---

## ILI9341 與 ST7796 比較

| Aspect | ILI9341 | ST7796 |
|---|---|---|
| **Resolution** | 240 × 320 max | 320 × 480 max |
| **Init entry point** | Separate `ili9341_spi_configure()` façade | Single `esp_lcd_new_panel_st7796()` factory |
| **`DISPON` placement** | After `init`, in `_configure` via `disp_on_off(true)` | Inside `lcd_panel_init` itself |
| **Gamma init** | Full positive + negative gamma (0xE0, 0xE1) + extensive power tuning | Positive + negative gamma via Extension Cmd2 block (0xF0 gated) |
| **Color depth** | 16-bit RGB565 or 18-bit RGB666 | 16-bit or 18-bit |
| **Orientation API** | `spi_ili9341_orientation_t` — named Portrait/Landscape | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **Config structure style** | `spi_ili9341_config_t` (nested sub-structs) | `esp_spi_st7796_config_t` (flat + `esp_lcd` types) **or** `spi_st7796_config_t` (nested, newer) |
| **VCOM Control 2** | Intentionally omitted — preserves NVM factory value | Not applicable |
| **Handle accessors** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## 方向與 MADCTL

Both drivers use the MADCTL register (0x36) to control display orientation at runtime. The same bit semantics apply to both ICs:

```
MADCTL 位元佈局（D7–D0）：
  MY  MX  MV  ML  BGR MH  —   —
  |   |   |   |   |
  |   |   |   |   └── 色彩順序（0=RGB、1=BGR）
  |   |   |   └────── LCD 垂直更新方向
  |   |   └────────── 列／欄交換（交換 XY 軸）
  |   └────────────── 欄位位址順序（X 鏡像）
  └────────────────── 列位址順序（Y 鏡像）
```

**方向 → MADCTL 對應（ILI9341 實作）：**

| 方向 | swap_xy | mirror_x | mirror_y | 最終 MADCTL 位元 |
|---|---|---|---|---|
| 直向（0°） | false | true | false | MX |
| 橫向（90°） | true | true | true | MX + MY + MV |
| 反向直向（180°） | false | false | true | MY |
| 反向橫向（270°） | true | false | false | MV |

`mirror` 與 `swap_xy` 操作會更新即時的 `madctl_val` 影子值，並立即送出 MADCTL 寫入——沒有延後套用的步驟。

> 關於 `swap_xy` + `mirror` 語意，以及所有顯示驅動類型共用的實體解析度與邏輯解析度慣例，請參見全系統層面的討論：[`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 記憶體限制

所有配置皆遵守專案的嵌入式記憶體規則（ESP32，DRAM 受限）：

- `ili9341_panel_t` 與 `lcd_panel_t` 使用 `calloc(1, sizeof(...))` 配置——一律會檢查是否為 `NULL`；失敗時回傳 `ESP_ERR_NO_MEM`。
- GPIO 設定（`gpio_config()`）使用堆疊區域的 `io_conf` 結構。
- 一般繪圖路徑（`draw_bitmap`）期間沒有動態配置——SPI 交易使用由 ESP-IDF `spi_master` 驅動程式管理的靜態描述子。
- LVGL 的 DMA 繪圖緩衝區在 `init_lvgl()` 中以 `MALLOC_CAP_DMA` 配置；雙緩衝會使需求加倍，必須與可用堆積空間权衡評估。
- `ili9341_init_commands[]` 表格為 `static const`，放置於 flash（rodata）——執行時 DRAM 佔用為零。

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 系統層級的顯示驅動架構；實體解析度與邏輯解析度；所有驅動類型的方向／旋轉計算 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Intel 8080 並排匯流排顯示驅動（RM68120、ST7796 i80） |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 並排匯流排顯示驅動（EK9716、ILI9485、ST7262） |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | 呼叫這些驅動程式並接線 LVGL 的開發板初始化層 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 觸控驅動程式——XPT2046 可能與顯示器共用 SPI 匯流排 |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | TFT／LVGL UI × SKU 矩陣，列出哪些開發板使用哪種顯示驅動 |
