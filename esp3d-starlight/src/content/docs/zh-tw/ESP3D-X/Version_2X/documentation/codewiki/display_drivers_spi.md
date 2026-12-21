---
title: "顯示驅動程式 — SPI（`display_drivers_spi`）"
---

# 顯示驅動程式 — SPI（`display_drivers_spi`）

## 簡介

`display_drivers_spi` 模組是硬體抽象層（HAL）中的 SPI 面板控制器驅動層。它提供兩個相容於 ESP-IDF 的自訂 LCD 面板驅動程式——一個對應 **ILI9341**，一個對應 **ST7796S** 控制器——以及一個共用的背光設定型別。兩個驅動程式都實作了標準的 `esp_lcd_panel_t` 虛擬函式介面，讓所有上層程式碼（BSP、LVGL）都能透過同一組一致的 API 驅動任一種顯示控制器。

**本模組負責：**

- 配置、初始化並持有每個受支援 SPI 控制器的 `esp_lcd_panel_t` 控制代碼
- 管理 SPI 總線以及用於像素傳輸的 DMA 管線
- 以 MADCTL 實作方向（0°/90°/180°/270°），且每影格不耗費任何 CPU 成本
- 提供 `on_color_trans_done` ISR 回呼掛鉤，在 DMA 傳輸完成後釋放 LVGL 的繪圖緩衝區
- 對外提供 `backlight_config_t` 型別，用於 GPIO 或 PWM 背光控制

**本模組不負責：**

- RGB 並列面板驅動程式 → 請見 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel 8080（i80）並列面板驅動程式 → 請見 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- 觸控控制器設定 → 請見 [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- 各開發板的引腳指派與 LVGL flush 回呼接線 → 請見 [`bsp_board_initialization.md`](bsp_board_initialization.md)
- 方向數學計算、SPI 與 RGB 面板家族的比較、`gfx.c` 的像素計數慣例 → 請見 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## 模組在 HAL 中的位置

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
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
    CURRENT -->|"可能與之共用 SPI 總線"| TOUCH
```

---

## 檔案結構

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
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
            ILI_CMD["ili9341_init_cmd_t\n(初始化命令表)"]
            ILI_PANEL["ili9341_panel_t\n(內部狀態)"]
            ILI_CONF["ili9341_spi_configure()\n(公開進入點)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(內部狀態)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(公開進入點)"]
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

`ili9341_panel_t` 與 `lcd_panel_t`（ST7796 的內部結構）都是私有的堆積配置，其第一個成員為 `esp_lcd_panel_t`，因此可安全地透過 `__containerof` 進行轉型。所有面板操作都透過 `esp_lcd_panel_t` 的 vtable 分派，絕不會被直接呼叫。

---

## 支援的控制器與開發板對應

| 控制器 | 典型解析度 | 開發板 |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

各開發板重點說明：

- **`pibot_pendant_v1_0`** — 主要的吊掛控制器（pendant）目標。ILI9341 採直向（portrait）方向。另外在 `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` 中還有一個獨立於本模組的 ILI9341 驅動程式，供出廠應用（factory app）使用。
- **`esp32_2432s028r`** — ILI9341 與 XPT2046 觸控控制器共用 SPI 總線（`spi_bus.is_master = false`）。
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S 有一個 MADCTL 特殊處理（`0x88`），會繞過方向列舉值。已記錄於 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。
- **`esp32s3_bzm_tft35_gt911`** — ST7796S 搭配 GT911 觸控（I²C）；方向設定尚未經硬體驗證。

---

## 初始化流程

### ILI9341 — 單一呼叫式設定模式

`ili9341_spi_configure()` 負責完整的生命週期：SPI 總線、面板 IO、面板建立、重設、初始化、方向與背光。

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
    RESET --> INIT["esp_lcd_panel_init()\n電源/時序/gamma 表\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\n依方向列舉值"]
    ORIENT --> INV{invert_colors?}
    INV -- 是 --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- 否 --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - 背光 ON"]
    BL_ON --> DONE["return ESP_OK\npanel_handle 存入靜態變數"]
```

After this call the BSP retrieves the panel handle with `ili9341_spi_get_panel_handle()` and passes it to `init_lvgl()`.

### ST7796S——呼叫端管理匯流排＋工廠建立模式

The BSP must initialize the SPI bus and create the panel IO handle before calling `esp_lcd_new_panel_st7796()`, which then performs reset, init, and orientation atomically.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\n綁定 vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma 擴充 cmd2 → DISPON"]
    INIT --> SWAP{landscape 或\nlandscape_invert？}
    SWAP -- 是 --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- 否 --> MIR
    SXY --> MIR{portrait_invert 或\nlandscape_invert？}
    MIR -- 是 --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- 否 --> RET
    MIRXY --> RET["return ESP_OK\n透過 *disp_panel 處理"]
```

---

## MADCTL 方向參考

兩個驅動程式都使用 MADCTL 暫存器（0x36），透過三個位元來設定方向：

| 位元 | 遮罩 | 意義 |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | 交換行/列（軸向轉置） |
| MX | `LCD_CMD_MX_BIT` | X 鏡像（列位址方向） |
| MY | `LCD_CMD_MY_BIT` | Y 鏡像（行位址方向） |

**ILI9341 方向表**（由 `ili9341_spi_configure()` 套用）：

| 列舉值 | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**ST7796 方向表**（在 `esp_lcd_new_panel_st7796()` 內部套用）：

| 列舉值 | swap_xy | mirror (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ 只有 `swap_xy` 而沒有任何鏡像是**反射**，而非旋轉——ST7796 的 `landscape` 情況可能需要針對特定開發板的 MADCTL 覆寫。證明與各開發板的變通數值請見 [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## LVGL Flush 管線

SPI 面板控制器本身帶有 GRAM，因此 MCU 只需要透過 DMA 推送有變化的像素區塊。之後面板會自行將其 GRAM 掃描輸出到玻璃面板上，與 SPI 活動無關。

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant BSP as lvgl_flush_cb（BSP）
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done（ISR）
    participant NOTIFY as notify_lvgl_flush_ready（BSP）

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + 像素資料
    Note over DMA: 非同步 DMA 傳輸進行中
    DMA->>ISR: 交易完成中斷
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: 繪圖緩衝區已釋放 - 可開始下一影格
```

**各 SPI 開發板的 flush 訊號模型：**

| 模型 | 開發板 | 機制 |
|---|---|---|
| **非同步（建議）** | 本 repo 中所有 SPI 開發板 | 面板 IO 設定中的 `on_color_trans_done` 回呼 → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **同步** | 舊式／簡單的開發板 | 在 `lvgl_flush_cb()` 結尾直接呼叫 `lv_disp_flush_ready()`，阻塞直到 SPI 傳輸完成 |

> 非同步模型讓 LVGL 能在 DMA 排空目前緩衝區的同時準備下一個繪圖緩衝區——在 SPI 時脈受限的情況下，這對維持流暢的 30+ FPS 至關重要。

**⚠️ LVGL 執行緒限制：** `lv_disp_flush_ready()` 只能從 LVGL 任務（Core 1）呼叫，或透過 ISR 安全的封裝呼叫。絕不可在沒有 `notify_lvgl_flush_ready()` 間接層的情況下，直接從 SPI ISR 中呼叫。

---

## 背光設定

`backlight_config_t`（來自 `disp_backlight_config.h`）是所有 SPI 開發板共用的背光控制型別。它同時支援簡單的 GPIO 控制與透過 LEDC 的 PWM 調光。

| 欄位 | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ 使用 | ✓ 使用 |
| `output_invert` | ✓ 使用 | ✓ 使用 |
| `timer_idx`, `channel_idx` | 忽略 | ✓ 使用 |
| `duty`, `freq_hz`, `resolution_bits` | 忽略 | ✓ 使用 |

ILI9341 驅動程式使用 `spi_ili9341_config_t` 的 `backlight` 子結構，在內部自行管理背光（單純的 `gpio_set_level()`）。對於獨立於面板驅動程式之外管理背光的 BSP，則可使用 `backlight_config_t`。

---

## 面板操作總覽

兩個驅動程式都實作了完全相同的 `esp_lcd_panel_t` vtable：

| 操作 | ILI9341 函式 | ST7796 函式 | SPI 指令 |
|---|---|---|---|
| 刪除 | `panel_ili9341_del` | `lcd_panel_del` | —（僅釋放資源） |
| 重設 | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01`（SW） |
| 初始化 | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| 繪製點陣圖 | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| 鏡像 | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| 交換 XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| 反轉顏色 | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| 設定間距 | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | —（僅儲存，繪製時使用） |
| 顯示開/關 | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## 詳細元件參考

如需各功能的詳細文件、設定欄位說明、初始化命令表的解析,以及公開 API 簽章,請參見:

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — 本模組中三個驅動程式的完整元件參考

---

## 相關文件

| 文件 | 內容 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 與 RGB 面板家族的比較;方向/旋轉的數學計算;`swap_xy` 的 PCLK 成本;`gfx.c` 的像素計數慣例;`ESP3D_DYNAMIC_ROTATION_FEATURE`;完整開發板參考表 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 各驅動程式的元件參考:設定結構體、面板結構體、操作表、初始化流程圖、公開 API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80 並列匯流排驅動程式(RM68120、ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 並列驅動程式(EK9716、ILI9485、ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 各開發板的 `board_init.c` — 會呼叫這些驅動程式並接上 `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | 顯示器專用的 BSP 初始化:flush 回呼、vsync 事件、flush 就緒訊號 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 觸控控制器 — 其方向必須與顯示器分開校準 |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 新 SPI 開發板的移植步驟 |
