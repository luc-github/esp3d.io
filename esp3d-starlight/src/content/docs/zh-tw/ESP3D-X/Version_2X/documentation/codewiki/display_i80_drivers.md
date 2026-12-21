---
title: "顯示驅動程式 — Intel 8080（i80）並列匯流排"
---

# 顯示驅動程式 — Intel 8080（i80）並列匯流排

## 簡介

`display_drivers_i80` 模組提供相容於 ESP-IDF 的 LCD 面板驅動程式，用於 **Intel 8080（i80）並列匯流排**，也稱為「8080 相容 MCU 介面」或「8 位元/16 位元並列」介面。與 SPI（序列）或 RGB 資料流介面不同，i80 匯流排是透過寬頻的並列資料匯流排（8 或 16 條資料線）來傳輸像素資料，因此頻寬明顯高於 SPI，同時仍保留由 MCU 控制的時序——這對 ESP32-S3 上的中大型顯示器而言是一項關鍵優勢。

此模組位於硬體抽象層（HAL）中，與 [display_drivers_spi.md](display_drivers_spi.md) 及 [display_drivers_rgb.md](display_drivers_rgb.md) 屬於同層模組。它僅供特定開發板的 BSP 程式碼使用；應用層（LVGL、UI Manager）絕不會直接呼叫它。

支援兩種控制器家族：

| 子驅動程式 | 控制器 | 匯流排 | 典型開發板 |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 16 位元 | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796（i80 模式） | i80 8/16 位元 | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## 架構總覽

每個子驅動程式由三個檔案組成，形成兩個不同的層級：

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

### 各層職責

| 層級 | 檔案 | 職責 |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | 引腳對應、設定結構體、呼叫 `disp_<ic>_configure()`、串接 LVGL flush 鏈 |
| 封裝層 | `disp_<ic>.c`、`disp_<ic>.h` | 建立 i80 匯流排與面板 IO 控制代碼、儲存靜態控制代碼、注入 `on_color_trans_done` 中斷 hook、對外提供 `get_panel_handle()` / `get_io_handle()` |
| 面板層 | `<ic>_panel.c`、`<ic>_panel.h` | 實作完整的 `esp_lcd_panel_t` vtable：`init`、`reset`、`draw_bitmap`、`mirror`、`swap_xy`、`invert_color`、`set_gap`、`disp_on_off`、`del` |

---

## 元件圖

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\n或 disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["封裝層 - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ ISR 上下文"]
    end

    subgraph PNL_RM["面板層 - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t vtable]
    end

    subgraph WRP_ST["封裝層 - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ ISR 上下文"]
    end

    subgraph PNL_ST["面板層 - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t vtable]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[DMA 引擎 / ISR]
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

## 檔案結構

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

## Sub-Driver: RM68120 (`disp_rm68120`)

### Overview

The RM68120 is a Raydium TFT LCD controller supporting up to 480×800 resolution on an i80 16-bit parallel bus. It is used on the **ESP32-S3 HMI 4.3″ board** (`esp32s3_hmi43v3`).

The RM68120 initialization sequence is extensive: it programs three full per-channel gamma curves (Red D100h–D134h, Green D200h–D234h, Blue D300h–D334h, plus D400h–D634h for the second set of channels), AVDD/AVEE/VCL/VGLX voltage regulators (B000h–BA02h), display timing controls (C80xh), and tearing-effect output before issuing SLEEP OUT, MADCTL, COLMOD, and DISPON.

### 設定結構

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

#### 方向列舉

| 數值 | 角度 | MADCTL 位元組 | 寬/高交換 |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | 否 |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | 是 |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | 否 |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | 是 |

面板結構體另會儲存一個由方向推導而來的 `scr_dir_t` 方向值（`SCR_DIR_LRTB`、`SCR_DIR_TBLR` 等），用以編碼實體框架緩衝區的掃描方向。

### 公開 API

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

### 內部面板結構體（`rm68120_panel_t`）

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

### 面板 Vtable 操作

| 函式 | 說明 |
|---|---|
| `panel_rm68120_reset` | 硬體 GPIO 重設（20 ms 致能 + 20 ms 解除致能）或軟體 `SWRESET` |
| `panel_rm68120_init` | 執行 `rm68120_reg_config()`，接著 SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | 透過 4 次獨立的 8 位元暫存器寫入設定 CASET 欄位視窗，透過 4 次寫入設定 RASET 列視窗，接著送出 `RAMWR` + DMA 色彩資料傳輸 |
| `panel_rm68120_mirror` | 更新即時 MADCTL 暫存器的 `MX` / `MY` 位元 |
| `panel_rm68120_swap_xy` | 更新即時 MADCTL 暫存器的 `MV` 位元 |
| `panel_rm68120_invert_color` | 傳送 `INVON` 或 `INVOFF` |
| `panel_rm68120_set_gap` | 儲存每次 `draw_bitmap` 時套用的 x/y 像素偏移量 |
| `panel_rm68120_disp_off` | 傳送 `DISPOFF` 或 `DISPON` |
| `panel_rm68120_del` | 重設 RST GPIO 並釋放面板結構體 |

> **RM68120 暫存器通訊協定注意事項：** 與標準 MIPI DCS 在單一次交易中先送命令、再帶資料負載的方式不同，RM68120 會將每個命令位元組與其依序的位元組索引編碼為 i80 匯流排上的一個 16 位元字組。例如，CASET 的第一個位元組以 `(LCD_CMD_CASET << 8) + 0` 傳送，第二個以 `(LCD_CMD_CASET << 8) + 1` 傳送，以此類推。這就是 `draw_bitmap` 會發出 **八次獨立的 `tx_param` 呼叫**（CASET 四次、RASET 四次），而非兩次 4 位元組負載的原因。

---

## 子驅動程式：ST7796 i80（`disp_st7796_i80`）

### 總覽

ST7796 是 Sitronix 的 TFT LCD 控制器，同時具備 SPI 與並列介面模式。本子驅動程式涵蓋的是用於 **ZX3D50CE02S 開發板**（`esp32s3_zx3d50ce02s_usrc_4832`）的 **i80（並列）變體**。同一顆控制器的 SPI 變體則於 [display_drivers_spi.md](display_drivers_spi.md) 中介紹。

與 RM68120 不同，ST7796 i80 面板採用標準的 MIPI DCS 命令框架：CASET/RASET 是以單一次 4 位元組負載的交易送出。顏色反轉（`INVON`）預設會在 `disp_st7796_i80_configure()` 中、於 `panel.init()` 之後立即套用。若方向為橫向，設定時也會自動套用 `swap_xy`。

### 設定結構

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

#### 方向列舉

| 數值 | 角度 |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### 公開 API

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

### 內部面板結構（`st7796_i80_panel_t`）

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

### 面板 Vtable 操作

| 函式 | 說明 |
|---|---|
| `panel_st7796_i80_reset` | 硬體 GPIO 重設（10 ms 脈衝）或軟體 `SWRESET`（20 ms 延遲） |
| `panel_st7796_i80_init` | SLEEP OUT（100 ms）→ MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET（4 位元組負載）、RASET（4 位元組負載）、`RAMWR` + DMA 色彩傳輸 |
| `panel_st7796_i80_mirror` | 更新即時 MADCTL 暫存器的 `MX` / `MY` 位元 |
| `panel_st7796_i80_swap_xy` | 更新即時 MADCTL 暫存器的 `MV` 位元 |
| `panel_st7796_i80_invert_color` | 傳送 `INVON` 或 `INVOFF` |
| `panel_st7796_i80_set_gap` | 儲存 x/y 像素偏移量 |
| `panel_st7796_i80_disp_off` | 傳送 `DISPOFF` 或 `DISPON` |
| `panel_st7796_i80_del` | 重設 RST GPIO 並釋放面板結構 |

---

## 資料流：LVGL → DMA → Flush Ready

i80 的 flush 路徑完全非同步，且由 DMA 驅動。LVGL 任務提交像素緩衝區後立即返回；只有在 ISR 通知完成之後，LVGL 才能繪製下一幀。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務（Core 1）
    participant BSP as lvgl_flush_cb（BSP）
    participant Panel as panel draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as DMA 完成 ISR
    participant Wrapper as notify_flush_ready（ISR ctx）
    participant CB as i80_flush_ready_cb（BSP）

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: 選擇性色彩交換（lv_draw_sw_rgb565_swap）
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - 設定欄（column）視窗
    Panel->>IDF: tx_param(RASET) - 設定列（row）視窗
    Panel->>IDF: tx_color(RAMWR, px_map, len) - 啟動 DMA 傳輸
    note over IDF: DMA 傳輸進行中（非阻塞）
    IDF-->>ISR: on_color_trans_done callback 觸發
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb() [= i80_flush_ready_cb in BSP]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: 繪製下一個髒區（若有）
```

### 此流程的重要規則

- **`notify_flush_ready` runs in ISR context.** It invokes the user callback through the `user_ctx` pointer stored at configure time — zero heap allocation, no blocking, no FreeRTOS API calls.
- **`i80_flush_ready_cb` must be one line.** In all i80 board BSPs it contains exactly: `lv_display_flush_ready(lvgl_display);`.
- **`lvgl_flush_cb` must not block after submitting the bitmap.** It calls `esp_lcd_panel_draw_bitmap()` and returns; LVGL resumes only after the ISR fires.
- **The `on_color_trans_done` field is always injected by the wrapper** — the BSP never sets it on `io_config`. The wrapper overwrites that field before calling `esp_lcd_new_panel_io_i80`, piping the callback through `user_ctx`.

---

## 開發板初始化順序

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{背光\n控制？}
    OPT_BL -- 是 --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- 否 --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{IO 擴展器\n需要嗎？}
    OPT_IO -- 是 --> IOINIT[init_io_expander\n例如 CH422G 用於 hmi43v3]
    OPT_IO -- 否 --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\n或 disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\n配置 i80 匯流排控制代碼]
    BUS --> PIO["esp_lcd_new_panel_io_i80\n注入 on_color_trans_done → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\n配置面板結構體，填入 vtable"]
    PNEW --> RST["panel.reset()\n硬體或軟體重置"]
    RST --> INIT["panel.init()\n寫入暫存器、gamma 表與時序"]
    INIT --> OPT_POST{初始化後\n調整？}
    OPT_POST -- "ST7796：invert_color + 橫向 swap_xy" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120：方向已於初始化中處理 --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{觸控功能\n已啟用？}
    TOUCH -- 是 --> TCHINI[init_touch_controller]
    TOUCH -- 否 --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\n單一或雙重繪製緩衝區"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{觸控輸入裝置\n已註冊？}
    LVTOUCH -- 是 --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- 否 --> DONE
    LTINDEV --> DONE([開發板已就緒])
```

---

## BSP 整合模式

兩塊 i80 主機板都遵循相同的三部分整合模式。以下是標準形式：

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

## 主機板支援矩陣

| 主機板 | 驅動程式 | 控制器 | 位元/像素 | 方向 | IO 擴充器 | 觸控 |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | 橫向 | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | 橫向 | — | FT6336U |

兩塊主機板也都隨附出廠測試應用程式，其中包含精簡的獨立 flush-ready callback：
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> `esp32s3_hmi43v3` 主機板需要 CH422G I/O 擴充器來驅動 RM68120 的重設線並控制背光 GPIO。IO 擴充器驅動程式的詳細說明請參見 [bsp.md](bsp.md)。

---

## RM68120 與 ST7796-i80 差異

| 面向 | RM68120 | ST7796 i80 |
|---|---|---|
| 暫存器通訊協定 | 擴充式：每個 16 位元字組為 `(cmd << 8) + byte_index` | 標準 MIPI DCS：`cmd` + 連續資料負載 |
| CASET / RASET | 8 次獨立的 `tx_param` 呼叫（每次一個位元組） | 2 次 `tx_param` 呼叫（每次 4 位元組負載） |
| Gamma 表 | 啟動時在 `rm68120_reg_config()` 中完整程式化 | 使用晶片預設 gamma；啟動時不自訂 gamma |
| 分頁解鎖序列 | 需要：在暫存器群組之前送出 F000h–F004h 序列 | 不需要 |
| 反色預設值 | 不反色（驅動程式只套用方向的 MADCTL） | 預設為反色 — `configure()` 中一律套用 `INVON` |
| 方向處理 | 在 `esp_lcd_new_panel_rm68120()` 內部使用 `scr_dir_t` 完整解析 | 由 wrapper 在 `disp_st7796_i80_configure()` 中為橫向套用 `swap_xy` |
| 色彩順序 | 可透過 `rgb_ele_order` 設定（`LCD_RGB_ELEMENT_ORDER_RGB/BGR`） | 可透過 `rgb_ele_order` 設定 |
| 像素色彩格式 | 透過 COLMOD 設定 16/18/24 bpp（0x55/0x66/0x77） | 透過 COLMOD 設定 16/18/24 bpp（0x55/0x66/0x77） |

---

## 與其他顯示匯流排類型的比較

```mermaid
graph LR
    subgraph i80["i80 - 本模組"]
        I1[8 或 16 條並行資料線]
        I2[由 MCU 控制的 WR / CS / DC]
        I3[DMA 傳輸 → ISR flush-ready]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 條串行 MOSI 線]
        S2[CS / DC GPIO]
        S3[SPI ISR flush-ready]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[RGB565 串流 · 16 條線]
        R2[VSYNC / HSYNC / DE 時序]
        R3[VSync 事件觸發 flush]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| 屬性 | i80（本模組） | SPI | RGB |
|---|---|---|---|
| 資料線 | 8 或 16 | 1（MOSI） | 16（RGB565） |
| 時序控制 | MCU（WR 脈衝） | MCU（CLK 邊緣） | 面板（VSYNC/HSYNC） |
| Flush 觸發 | `on_color_trans_done` DMA ISR | DMA ISR / `notify_flush_ready` | `disp_on_vsync_event` |
| 幀緩衝區 | 部分 — 位於 MCU 可進行 DMA 的 RAM | 部分 — 位於 MCU RAM | 完整幀 — 通常位於 PSRAM |
| 典型面板尺寸 | 3.5–5″ | ≤ 3.5″ | 4.3–7″ |
| GPIO 數量 | 高（8–16 條資料 + 控制） | 低（≤ 4） | 非常高（16 條資料 + 同步） |

---

## 記憶體考量

i80 驅動程式本身每個面板只配置一個小型結構（`calloc(1, sizeof(<panel>_t))`）。所有較可觀的記憶體都由 BSP 持有：

- **繪製緩衝區：**在 `init_lvgl()` 中透過 `heap_caps_malloc(..., MALLOC_CAP_DMA)` 配置。**必須使用可進行 DMA 的內部 DRAM** — ESP32-S3 的 i80 DMA 引擎在沒有特殊設定的情況下無法存取 PSRAM。
- **單緩衝與雙緩衝：**由每塊主機板的編譯期旗標 `DISPLAY_USE_DOUBLE_BUFFER_FLAG` 控制。雙緩衝可消除撕裂，但代價是 DMA 緩衝區的配置量加倍。
- **Flush 路徑不做記憶體配置：**`notify_flush_ready` ISR 處理常式不執行任何堆積操作。
- **Snapshot 功能：**啟用 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb` 會在 flush 期間將像素區塊寫入檔案。區塊大小固定為 120 位元組，以避免堆疊壓力。

各種顯示組態的堆積預算分析請參見 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 上層架構：SPI 與 i80 與 RGB 之比較、實體／邏輯解析度、方向換算 |
| [display_drivers_spi.md](display_drivers_spi.md) | SPI 匯流排驅動程式：ILI9341、ST7796 SPI 變體 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | RGB 並行串流驅動程式：EK9716、ILI9485、ST7262 |
| [bsp.md](bsp.md) | 主機板支援套件：board_init、觸控控制器、IO 擴充器、控制事件 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積預算、DMA 緩衝區大小、碎片化指引 |
