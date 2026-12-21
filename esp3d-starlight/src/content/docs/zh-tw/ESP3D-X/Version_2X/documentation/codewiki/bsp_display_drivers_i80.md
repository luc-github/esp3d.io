---
title: "BSP 顯示器驅動程式 —— Intel 8080（i80）並列匯流排"
---

# BSP 顯示器驅動程式 —— Intel 8080（i80）並列匯流排

## 簡介

`bsp_display_drivers_i80` 模組提供特定廠商的 LCD 面板驅動程式，用於透過 **Intel 8080（i80）8 位元或 16 位元並列匯流排**（又稱 8080 並列介面）連接的顯示器。這些驅動程式用於 ESP32-S3 開發板，其顯示頻寬需求超出 SPI 所能提供的範圍，但又沒有或不需要要求更高的 RGB 並列介面。

支援兩種控制器系列：

| 驅動程式 | 控制器 | 開發板 |
|--------|-----------|-------|
| `disp_rm68120` | RM68120（16 位元 i80 命令編碼） | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796（標準 8 位元 i80） | `esp32s3_zx3d50ce02s_usrc_4832` |

兩個驅動程式都位於 [BSP 硬體抽象層](bsp_bsp_board_initialization.md) 之內，並封裝 ESP-IDF 的 `esp_lcd` 框架。這些驅動程式的 SPI 版本記錄於 [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md)。RGB 並列面板驅動程式則位於 [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)。

---

## 架構

### 分層模型

每個 i80 驅動程式都分為兩層：

```mermaid
graph TD
    subgraph BSP["BSP 層（board_init.c）"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[面板控制代碼]
    end

    subgraph WRAPPER["封裝層（disp_rm68120.c / disp_st7796_i80.c）"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[on_color_trans_done ISR] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["面板層（rm68120_panel.c / st7796_i80_panel.c）"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **Wrapper layer** — Creates the i80 bus, panel IO, and panel objects. Installs the ISR callback that routes the DMA transfer-complete interrupt to LVGL's flush-ready signal. Exposes `_get_panel_handle()` and `_get_io_handle()` accessors for the BSP `init_lvgl` function.
- **Panel layer** — Implements the standard `esp_lcd_panel_t` virtual-dispatch interface (`init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `set_gap`, `invert_color`, `disp_on_off`, `del`). Each function sends the appropriate controller commands over the i80 IO handle.

---

### 元件對應圖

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

## 組態結構

兩個驅動程式都使用組態結構，將 ESP-IDF 原生的三個 `esp_lcd` 組態子結構打包在一起。引腳指派**不會**儲存在此處 —— 它們來自 `board_init.c` 中定義的開發板專屬常數，並在初始化時傳入。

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

兩個結構的**形式完全相同**，只有方向列舉型別不同，讓開發板作者在移植到新的 i80 開發板時可以遵循相同的模式。

### 支援的方向

| 列舉值 | 旋轉 | MADCTL `MV` | 備註 |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | 原生面板方向 |
| `*_ORIENTATION_LANDSCAPE` | 90° | 已設定 | 寬度 ↔ 高度交換 |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | MY + MX 已設定 |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | 已設定 | MY + MX + MV |

---

## 封裝層 API

兩個封裝層都遵循相同的慣例，提供三個函式的公開 API。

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

`configure` 函式在 `board_init` 期間**只會**被呼叫一次。第二次呼叫會立即傳回 `ESP_FAIL` —— 兩個封裝層都持有靜態的 `_panel_handle` 指標，並防範重複初始化。兩個 `get_*` 函式會傳回靜態儲存的控制代碼，若在 `configure` 之前被呼叫則會記錄錯誤。

---

## 面板層 —— 內部結構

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

`dir` 欄位追蹤八種 `scr_dir_t` 掃描方向之一（例如 `SCR_DIR_LRTB`、`SCR_DIR_TBLR`），該方向是在建構時依所選方向推導而得。這是 RM68120 特有的概念：控制器的掃描方向與 MADCTL 暫存器會一起設定，以針對每種旋轉產生正確的像素順序，並在橫向方向時交換 `width` 與 `height`。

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

ST7796 的結構較簡單 —— 方向是由封裝層在 `panel_init` 之後透過 `esp_lcd_panel_swap_xy` 套用，而不是在建構時編碼進面板結構中。

---

## 資料流：LVGL 刷新至顯示器

刷新（flush）週期是關鍵的即時路徑。它必須迅速完成，以免 LVGL 的 tick 計時器使 Core 1 上的 UI 任務停滯。

```mermaid
sequenceDiagram
    participant LVGL as LVGL（Core 1）
    participant BSP  as lvgl_flush_cb（BSP）
    participant DRV  as panel_draw_bitmap
    participant DMA  as I80 DMA 引擎
    participant ISR  as on_color_trans_done（ISR）
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: 繪製完成，髒區 lv_area_t
    BSP->>BSP: 選擇性 RGB565 位元組交換（DISPLAY_SWAP_COLOR_FLAG）
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: 傳送 CASET / RASET 視窗暫存器
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: DMA 傳輸完成中斷
    ISR->>CB: 透過 user_ctx 呼叫 flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: 標記顯示器就緒，可開始下一幀
```

**Key points:**
- `on_color_trans_done` fires from **ISR context** (i80 bus DMA interrupt). The stored `flush_ready_cb` must be ISR-safe. `lv_display_flush_ready` is ISR-safe in LVGL v9.
- `esp_lcd_panel_draw_bitmap` blocks while sending the CASET/RASET command parameters, then starts the DMA pixel transfer asynchronously and returns.
- LVGL must **not** modify `px_map` until `lv_display_flush_ready` is received.
- When the snapshot feature is enabled, `lvgl_flush_cb` intercepts `px_map` before the draw call to capture raw pixel data to a file on the filesystem.

---

## 指令編碼差異

The two controllers differ fundamentally in how commands are addressed over the i80 bus:

### RM68120——16 位元位址編碼

The RM68120 uses a **16-bit command word** where the high byte is the register address and the low byte is the sub-index for multi-byte registers. Commands are constructed with the `<< 8` shift pattern:

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

此 16 位元編碼需要將 `bus_config` 設定為 16 位元資料寬度，並讓 `io_config.lcd_cmd_bits` 符合控制器的定址模型。

### ST7796 i80 —— 標準 8 位元命令

ST7796 使用標準的單位元組 LCD 命令，與同一控制器的 SPI 版本一致。行與列位址會被打包成單一次 4 位元組的參數傳輸：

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

## 初始化序列

### RM68120 初始化

RM68120 需要在 `rm68120_reg_config()` 中執行大量廠商專屬的暫存器序列，面板才能開始使用：

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[配置 rm68120_panel_t]
    B --> C[設定重置 GPIO]
    C --> D[將方向對應為 dir + madctl_val + 寬高交換]
    D --> E[依 bits_per_pixel 設定 colmod_cal]
    E --> F[連接 vtable 函式指標]
    F --> G[傳回面板控制代碼]
    G --> H[panel_rm68120_reset]
    H --> I[GPIO 翻轉 每緣 20ms\n或軟體 SWRESET + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\n頁面啟用 + gamma 表\n+ 電源 + VCOM + 時序]
    K --> L[SLPOUT + 100ms 延遲]
    L --> M[MADCTL - 掃描方向]
    M --> N[COLMOD - 像素格式]
    N --> O[DISPON]
```

`rm68120_reg_config` sends approximately 200 register writes across multiple vendor pages:

| Register range | Purpose |
|---|---|
| `F000–F004` | Page enable (unlock vendor registers) |
| `D1xx–D6xx` | 6-channel gamma correction curves (52 points each, R/G/B positive and negative) |
| `B0xx–B2xx` | AVDD voltage setting |
| `B1xx` | AVEE voltage setting |
| `B6xx–B9xx` | AVDD / AVEE / VCL boosting |
| `BAxx` | VGLX voltage |
| `BCxx–BDxx` | Gamma reference voltages (VGMP / VGMN) |
| `BE01` | VCOM level |
| `B700, C80x` | Gate EQ control and display timing |
| `3500` | TE (tearing effect) signal enable |
| `3A00` | COLMOD (pixel format) |
| `3600` | Memory Data Access Control (MADCTL) |

### ST7796 i80 Initialization

The ST7796 uses a minimal sequence, identical in structure to its SPI counterpart:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[配置 st7796_i80_panel_t]
    B --> C[設定重置 GPIO]
    C --> D[將 RGB 順序對應至 madctl_val]
    D --> E[依 bits_per_pixel 設定 colmod_cal]
    E --> F[接上 vtable 函式指標]
    F --> G[傳回面板控制代碼]
    G --> H[panel_st7796_i80_reset]
    H --> I[GPIO 各緣翻轉 10ms\n或軟體 SWRESET + 20ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[封裝：invert_color 為 true]
    O --> P[封裝：若為橫向則 swap_xy]
```

---

## 面板操作參考

所有操作都遵循 `esp_lcd_panel_t` 的 vtable 契約。兩個驅動程式都實作了完整的一組：

| 操作 | RM68120 函式 | ST7796 i80 函式 | 備註 |
|-----------|-----------------|---------------------|-------|
| 刪除 | `panel_rm68120_del` | `panel_st7796_i80_del` | 釋放重置 GPIO、釋放結構體 |
| 重置 | `panel_rm68120_reset` | `panel_st7796_i80_reset` | 硬體（GPIO）或軟體（SWRESET） |
| 初始化 | `panel_rm68120_init` | `panel_st7796_i80_init` | 傳送廠商初始化序列 |
| 繪製點陣圖 | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| 顏色反轉 | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| 鏡像 | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | MADCTL 中的 MX / MY 位元 |
| XY 交換 | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | MADCTL 中的 MV 位元 |
| 設定間距 | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | 座標偏移（x_gap、y_gap） |
| 顯示開／關 | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### 繪製點陣圖 — 視窗位址計算

兩個驅動程式在傳送視窗位址之前，都會先套用 `x_gap`／`y_gap` 偏移：

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

當面板的可視區域不是從控制器位址 0,0 開始時，gap 機制會處理實體解析度與邏輯解析度之間的偏移。關於更完整的方向與 gap 設計脈絡，請參見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 開發板整合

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

此開發板上的 IO 擴展器（`init_io_expander`）控制 RM68120 的電源啟用線與重置線。i80 資料匯流排引腳直接連接到 ESP32-S3 的 GPIO 矩陣。IO 擴展器驅動程式請參見 [bsp_io_expanders.md](bsp_io_expanders.md)。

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

## 相依性圖

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|呼叫 configure| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|IO 線 / 重置| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|背光 PWM| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|觸控讀取| TOUCH[bsp_touch_controllers]
```

---

## 記憶體與時序注意事項

### DMA Buffers

LVGL draw buffers must be allocated with `MALLOC_CAP_DMA` because the i80 DMA engine reads directly from them:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

在 ESP32-S3 上，可供 DMA 使用的記憶體是內部 SRAM。兩塊開發板都採用部分更新模式（`LV_DISPLAY_RENDER_MODE_PARTIAL`），以在 ESP32 SRAM 的限制下讓緩衝區大小維持在可管理的範圍。也可以啟用雙緩衝（`DISPLAY_USE_DOUBLE_BUFFER_FLAG`），讓 LVGL 在一個緩衝區中繪製的同時，由 DMA 引擎傳輸另一個緩衝區。

### 中斷服務程式的限制

`i80_flush_ready_cb` 是在**中斷環境**中執行：

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

內部的 `disp_*_notify_flush_ready` 轉接層會註冊為 `esp_lcd_panel_io_i80_config_t.user_ctx` 中的 `on_color_trans_done`，它會將內容指標轉回 `disp_*_flush_ready_cb_t` 並加以呼叫。此函式不得呼叫任何會阻塞的 FreeRTOS API（例如 `xQueueSend`、`vTaskDelay`、`xSemaphoreTake` 等）。

### 顏色位元組交換

兩塊開發板都會在呼叫 `esp_lcd_panel_draw_bitmap` 之前，依條件對 RGB565 像素資料進行位元組交換：

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

這是為了補償 LVGL 內部的顏色表示法與 i80 控制器所預期的格式之間的端序差異。是否需要交換，取決於開發板的接線方式與控制器設定。

---

## 驅動程式比較摘要

| 面向 | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| 命令字組寬度 | 16 位元（`cmd << 8`） | 8 位元（標準） |
| 初始化序列長度 | 約 200 次暫存器寫入（gamma 表 + 電源） | 約 5 條命令 |
| 方向處理 | 內部處理（`dir` 欄位、8 種掃描方向、依方向使用 MADCTL） | 由封裝層在初始化後套用 `swap_xy` / `mirror` |
| 顏色反轉 | 明確使用 INVON / INVOFF | 封裝層在初始化後呼叫 `invert_color(true)` |
| 每像素位元數 | 16 / 18 / 24 | 16 / 18 / 24 |
| RGB 元素順序 | 透過 `madctl_val` 選擇 RGB 或 BGR | 透過 `madctl_val` 選擇 RGB 或 BGR |
| 重置脈衝寬度 | 每緣 20 ms | 每緣 10 ms |
| 使用於開發板 | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## 相關文件

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — SPI 面板驅動程式（ILI9341、ST7796 SPI）
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — RGB 並列面板驅動程式（EK9716、ILI9485、ST7262）
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 完整的開發板初始化序列與顯示功能旗標
- [bsp_io_expanders.md](bsp_io_expanders.md) — HMI43v3 上用於面板重置／電源的 TCA9554 / CH422G IO 擴展器
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — 與這些顯示器搭配的觸控控制器驅動程式
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 高階顯示驅動程式架構：SPI、i80 與 RGB 的差異、實體／邏輯解析度、旋轉計算
