---
title: "顯示器驅動程式 — SPI (`display_drivers_spi`)"
---

# 顯示器驅動程式 — SPI (`display_drivers_spi`)

## 簡介

`display_drivers_spi` 模組是硬體抽象層（HAL）的 SPI 面板控制器驅動層。它提供兩支相容於 ESP-IDF 的自訂 LCD 面板驅動程式——一支對應 **ILI9341**，一支對應 **ST7796S** 控制器——以及一個共用的背光設定型別。自 a14 起，它也包含 1.47 吋面板的兩支驅動程式：**JD9853**（自有面板驅動程式＋封裝）與 **ST7789**（包覆 ESP-IDF 面板驅動程式的封裝），請見 [JD9853 與 ST7789](#jd9853-與-st7789--單一呼叫式封裝a14)。兩支驅動程式都實作了標準的 `esp_lcd_panel_t` 虛擬函式介面，讓所有上層程式碼（BSP、LVGL）都能透過同一組一致的 API 驅動任一種顯示控制器。

**本模組負責的部分：**

- 配置、初始化並持有每個受支援 SPI 控制器的 `esp_lcd_panel_t` 控制代碼
- 管理 SPI 匯流排與用於像素傳輸的 DMA 管線
- 以 MADCTL 實作方向設定（0°/90°/180°/270°），且每影格不耗用任何 CPU 成本
- 提供 `on_color_trans_done` ISR 回呼掛鉤，在 DMA 傳輸完成後釋放 LVGL 的渲染緩衝區
- 對外提供 `backlight_config_t` 型別，以進行 GPIO 或 PWM 背光控制

**本模組不負責的部分：**

- RGB 並列面板驅動程式 → 請見 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel 8080（i80）並列面板驅動程式 → 請見 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- 觸控控制器設定 → 請見 [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- 各開發板的引腳指派與 LVGL 重新整理回呼接線 → 請見 [`bsp_board_initialization.md`](bsp_board_initialization.md)
- 方向數學、SPI 與 RGB 面板家族的比較、`gfx.c` 的像素計數慣例 → 請見 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## 模組在 HAL 中的位置

```mermaid
graph TD
    HAL["硬體抽象層"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← 目前模組"]
    I80["display_drivers_i80"]
    RGB["display_drivers_rgb"]
    TOUCH["touch_controllers"]
    BOARD_INIT["bsp_board_initialization"]
    IO_EXP["io_expanders"]
    BUS["bus_drivers"]
    PHYS["physical_inputs"]

    HAL --> BSP
    HAL --> CURRENT
    HAL --> I80
    HAL --> RGB
    HAL --> TOUCH
    HAL --> BOARD_INIT
    HAL --> IO_EXP
    HAL --> BUS
    HAL --> PHYS

    BOARD_INIT -->|"呼叫 configure / get_panel_handle\n接線 lvgl_flush_cb"| CURRENT
    CURRENT -->|"可能與之共用 SPI 匯流排"| TOUCH
```

---

## 檔案結構圖

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
├── disp_jd9853/                 (a14, 1.47" boards)
│   ├── disp_jd9853_config.h     spi_jd9853_config_t, spi_jd9853_orientation_t
│   ├── disp_jd9853_spi.c/.h     jd9853_spi_configure() wrapper + handle getters
│   └── jd9853.c/.h              JD9853 panel driver + esp_lcd_new_panel_jd9853()
├── disp_st7789/                 (a14, 1.47" boards)
│   ├── disp_st7789_config.h     spi_st7789_config_t, spi_st7789_orientation_t
│   └── disp_st7789_spi.c/.h     st7789_spi_configure() wrapper around ESP-IDF esp_lcd_new_panel_st7789()
└── disp_backlight/
    └── disp_backlight_config.h  backlight_config_t (GPIO or LEDC PWM)
```

---

## 元件架構

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n（初始化命令表）"]
            ILI_PANEL["ili9341_panel_t\n（內部狀態）"]
            ILI_CONF["ili9341_spi_configure()\n（公開進入點）"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n（內部狀態）"]
            ST_NEW["esp_lcd_new_panel_st7796()\n（公開進入點）"]
        end

        BL_CFG["backlight_config_t\n(disp_backlight_config.h)"]
    end

    ILI_CFG --> ILI_CONF
    ILI_CMD --> ILI_CONF
    ILI_CONF --> ILI_PANEL
    ILI_CONF --> ILI_GET

    ST_CFG1 --> ST_NEW
    ST_CFG2 --> ST_NEW
    ST_NEW --> ST_PANEL
```

`ili9341_panel_t` 與 `lcd_panel_t`（ST7796 的內部結構）都是私有的堆積配置，且將 `esp_lcd_panel_t` 作為其第一個成員來延伸，因此可安全地透過 `__containerof` 進行轉型。所有面板操作都透過 `esp_lcd_panel_t` 的 vtable 分派，絕不直接呼叫。

---

## 受支援的控制器與開發板對應

| 控制器 | 典型解析度 | 開發板 |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`、`esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911` |
| **JD9853**（a14） | 172 × 320 | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **ST7789**（a14） | 172 × 320 | [`ESP32_S3_LCD_1_47B`](esp32_s3_lcd_1_47b.md) |

各開發板重點說明：

- **`pibot_pendant_v1_0`** — 主要的 pendant 目標。ILI9341 採直向（portrait）。另外在 `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` 中還有一支獨立於本模組的 ILI9341 驅動程式，供出廠應用程式使用。
- **`esp32_2432s028r`** — ILI9341 與 XPT2046 觸控控制器共用 SPI 匯流排（`spi_bus.is_master = false`）。
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S 帶有 MADCTL 特殊設定（`0x88`），會略過方向列舉值。文件見 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。
- **`esp32s3_bzm_tft35_gt911`** — ST7796S 搭配 GT911 觸控（I²C）；方向設定尚未經硬體驗證。
- **`ESP32_S3_TOUCH_LCD_1_47` / `ESP32_S3_LCD_1_47B`** — 1.47 吋 IPS 玻璃，172 個可視欄位置中於 240 欄的控制器 RAM 中（`col_offset = 34`），色彩反轉開啟，僅直向模式已在硬體上驗證。小型 UI 層級（LVGL 局部緩衝區，於 BSP 重新整理回呼中以 RGB565 位元組交換）。

---

## 初始化流程

### ILI9341 — 單一呼叫式 configure 模式

`ili9341_spi_configure()` 負責完整的生命週期：SPI 匯流排、面板 IO、面板建立、重置、初始化、方向與背光。

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - 背光 GPIO\n初始為 OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- 是 --> BUS["spi_bus_initialize()"]
    IS_MASTER -- 否 --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\n配置 ili9341_panel_t\n接上 vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\n硬體 GPIO 脈衝或軟體 SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\n電源/時序/伽瑪表\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\n依方向列舉值設定"]
    ORIENT --> INV{invert_colors?}
    INV -- 是 --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- 否 --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - 背光 ON"]
    BL_ON --> DONE["return ESP_OK\npanel_handle 存入靜態變數"]
```

After this call the BSP retrieves the panel handle with `ili9341_spi_get_panel_handle()` and passes it to `init_lvgl()`.

### ST7796S — 呼叫端管理匯流排＋工廠建立模式

The BSP must initialize the SPI bus and create the panel IO handle before calling `esp_lcd_new_panel_st7796()`, which then performs reset, init, and orientation atomically.

```mermaid
flowchart TD
    BSP_WORK["BSP（board_init.c）：\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\n接線 vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma 擴充 cmd2 → DISPON"]
    INIT --> SWAP{橫向或\nlandscape_invert？}
    SWAP -- 是 --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- 否 --> MIR
    SXY --> MIR{portrait_invert 或\nlandscape_invert？}
    MIR -- 是 --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- 否 --> RET
    MIRXY --> RET["return ESP_OK\n透過 *disp_panel 處理"]
```

### JD9853 與 ST7789 — 單一呼叫式封裝（a14）

兩者都遵循 ILI9341 的模式：由一次 `*_spi_configure(&config)` 呼叫負責背光 GPIO（先關閉）、SPI 匯流排（`is_master`）、面板 IO（SPI 模式 0、佇列深度 10）、面板建立、方向、欄偏移、反色，以及最後開啟背光。控制代碼可透過 `jd9853_spi_get_panel_handle()` / `jd9853_spi_get_io_handle()`（分別對應 `st7789_spi_*`）讀回；BSP 會在 IO 控制代碼上註冊自己的 `on_color_trans_done` 回呼。設定結構除了前綴之外完全相同；多出的欄位是 `display.col_offset`（沿短邊的可視區域偏移，172 × 320 為 34）。

| | JD9853 (`disp_jd9853`) | ST7789 (`disp_st7789`) |
|---|---|---|
| 面板驅動程式 | 自有 `jd9853.c`（`esp_lcd_new_panel_jd9853()`），修改自 Espressif 範本 | ESP-IDF 的 `esp_lcd_new_panel_st7789()`，該元件僅加以包覆 |
| 重置 / 初始化 | 位於 `esp_lcd_new_panel_jd9853()` 內：硬體重置脈衝（或 SWRESET）、SLPOUT、MADCTL、COLMOD，接著是 Waveshare 的廠商序列（未更動，以 DISPON 結尾） | 封裝會呼叫 `esp_lcd_panel_reset()`、`esp_lcd_panel_init()`，最後呼叫 `esp_lcd_panel_disp_on_off(true)` |
| 像素格式 | 僅 RGB565（`bits_per_pixel` 必須為 16：廠商序列會強制設定 COLMOD `0x05`） | RGB565（16 bpp） |
| 反色 | 當 `invert_colors` 時呼叫 `esp_lcd_panel_invert_color()`（失敗僅記錄日誌） | 一律以設定值套用 |

方向表（兩者相同；取自 Waveshare 參考文件——並非 ST7796 驅動程式的 4 種組合表）。當 X/Y 交換時，欄偏移會移到另一個軸上：

| 列舉值 | swap_xy | mirror_x | mirror_y | 間距（x, y） |
|---|---|---|---|---|
| `PORTRAIT` | ✗ | ✗ | ✗ | (`col_offset`, 0) |
| `LANDSCAPE` | ✓ | ✓ | ✗ | (0, `col_offset`) |
| `PORTRAIT_INVERTED` | ✗ | ✓ | ✓ | (`col_offset`, 0) |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✓ | (0, `col_offset`) |

只有 `PORTRAIT` 已在硬體上驗證（兩塊板子皆是）。JD9853 的 `draw_bitmap` 會將該間距加到視窗上，並像其他驅動程式一樣傳送 CASET / RASET / RAMWR。

---

## MADCTL 方向參考

兩支驅動程式都使用 MADCTL 暫存器（0x36），透過三個位元來設定方向：

| 位元 | 遮罩 | 意義 |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | 交換列與行（軸轉置） |
| MX | `LCD_CMD_MX_BIT` | 鏡像 X（欄位址方向） |
| MY | `LCD_CMD_MY_BIT` | 鏡像 Y（列位址方向） |

**ILI9341 方向表**（由 `ili9341_spi_configure()` 套用）：

| 列舉值 | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**ST7796 方向表**（在 `esp_lcd_new_panel_st7796()` 內部套用）：

| 列舉值 | swap_xy | 鏡像（X, Y） |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ 只有 `swap_xy` 而沒有任何鏡像是**反射**，而非旋轉——ST7796 的 `landscape` 情況可能需要針對特定開發板覆寫 MADCTL。證明與各開發板的變通數值請見 [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## LVGL 重新整理（Flush）流程

SPI 面板控制器本身帶有 GRAM，因此 MCU 只需透過 DMA 推送發生變化的像素矩形。之後面板便會自主地將 GRAM 掃描輸出到玻璃上，與 SPI 活動無關。

```mermaid
sequenceDiagram
    participant LVGL as LVGL (核心 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done (ISR)
    participant NOTIFY as notify_lvgl_flush_ready (BSP)

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + 像素資料
    Note over DMA: 非同步 DMA 傳輸進行中
    DMA->>ISR: 交易完成中斷
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: 算繪緩衝區已釋放，下一幀即可開始
```

**各 SPI 開發板上的重新整理訊號模型：**

| 模型 | 開發板 | 機制 |
|---|---|---|
| **非同步（建議）** | 本 repo 中所有 SPI 開發板 | panel IO 設定中的 `on_color_trans_done` callback → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **同步** | 舊式／簡單開發板 | 在 `lvgl_flush_cb()` 結束時直接呼叫 `lv_disp_flush_ready()`，阻塞至 SPI 傳輸完成 |

> 非同步模型讓 LVGL 能在 DMA 排空目前緩衝區的同時準備下一個算繪緩衝區——在受限的 SPI 時脈下，這對維持流暢的 30+ FPS 至關重要。

**⚠️ LVGL 執行緒限制：** `lv_disp_flush_ready()` 只能從 LVGL 任務（Core 1）呼叫，或透過 ISR 安全的封裝函式呼叫。切勿在沒有 `notify_lvgl_flush_ready()` 間接層的情況下，直接從 SPI ISR 呼叫它。

---

## 背光設定

`backlight_config_t`（來自 `disp_backlight_config.h`）是所有 SPI 開發板共用背光控制的共用型別。它同時支援簡單的 GPIO 與透過 LEDC 的 PWM 調光。

| 欄位 | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ 使用 | ✓ 使用 |
| `output_invert` | ✓ 使用 | ✓ 使用 |
| `timer_idx`、`channel_idx` | 忽略 | ✓ 使用 |
| `duty`、`freq_hz`、`resolution_bits` | 忽略 | ✓ 使用 |

ILI9341 驅動程式使用 `spi_ili9341_config_t` 的 `backlight` 子結構，以內建方式管理自己的背光（簡單的 `gpio_set_level()`）。`backlight_config_t` 則提供給獨立於面板驅動程式之外管理背光的 BSP 使用。

---

## 面板操作總覽

兩個驅動程式實作了相同的 `esp_lcd_panel_t` vtable：

| 操作 | ILI9341 函式 | ST7796 函式 | SPI 命令 |
|---|---|---|---|
| Delete | `panel_ili9341_del` | `lcd_panel_del` | —（僅釋放資源） |
| Reset | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01`（SW） |
| Init | `panel_ili9341_init` | `lcd_panel_init` | `0x11`、`0x36`、`0x3A`、`0xE0`、`0xE1`、`0x29` |
| Draw bitmap | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`、`0x2B`、`0x2C` |
| Mirror | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| Swap XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Invert color | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Set gap | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | —（僅儲存，於繪圖時使用） |
| Display on/off | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## 詳細元件參考

如需各函式的文件、設定欄位說明、初始化命令表解析以及公開 API 簽名，請參見：

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — 本模組中全部三個驅動程式的完整元件參考

---

## 相關文件

| 文件 | 內容 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 與 RGB 面板家族的比較；方向／旋轉的數學計算；`swap_xy` 的 PCLK 成本；`gfx.c` 的像素計數慣例；`ESP3D_DYNAMIC_ROTATION_FEATURE`；完整開發板參考表 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 各驅動程式的元件參考：設定結構、面板結構、操作表、初始化流程圖、公開 API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80 並列匯流排驅動程式（RM68120、ST7796 i80） |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 並列驅動程式（EK9716、ILI9485、ST7262） |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 各開發板的 `board_init.c`——呼叫這些驅動程式並接上 `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | 顯示相關的 BSP 初始化：重新整理回呼、vsync 事件、flush-ready 訊號 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 觸控控制器——方向必須與顯示器獨立校準 |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 新 SPI 開發板的移植步驟 |
