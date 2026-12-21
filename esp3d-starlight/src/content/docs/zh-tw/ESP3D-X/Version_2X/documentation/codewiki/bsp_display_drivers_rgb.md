---
title: "BSP 顯示驅動程式 — RGB 並行（DPI）面板模組"
---

# BSP 顯示驅動程式 — RGB 並行（DPI）面板模組

> **模組：** `bsp_display_drivers_rgb`
> **路徑：** `hardware/drivers_video_rgb/`
> **範圍：** 此韌體所支援之所有 RGB 並行（DPI）顯示控制器
> 的設定結構與面板識別資訊。
> **相關：** 完整的跨系列架構參考（SPI 與 RGB 與 i80 之比較、方向運算、PCLK 成本、`gfx.c` 慣例）
> 請參閱 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 目錄

1. [目的與範圍](#1-目的與範圍)
2. [架構總覽](#2-架構總覽)
3. [RGB 並行與其他顯示系列之比較](#3-rgb-並行介面與其他顯示器系列的比較)
4. [支援的面板驅動程式](#4-支援的面板驅動程式)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [設定結構剖析](#5-設定結構剖析)
6. [方向列舉](#6-方向列舉)
7. [實體解析度與邏輯解析度](#7-實體解析度與邏輯解析度)
8. [BSP 整合 — flush 與 vsync 流程](#8-bsp-整合--flush-與-vsync-流程)
9. [開發板相容性矩陣](#9-開發板相容性矩陣)
10. [移植新的 RGB 面板](#10-移植新的-rgb-面板)
11. [重要限制與常見陷阱](#11-重要限制與常見陷阱)
12. [相關模組](#12-相關模組)

---

## 1. 目的與範圍

`bsp_display_drivers_rgb` 模組提供 RGB 並行（DPI）顯示面板的**設定層**。
它不包含執行時的面板控制程式碼；其作用是定義具型別的設定結構，供各開發板的 BSP
（`board_init.c`）填入，並傳遞給底層的 `disp_<panel>_configure()` 初始化函式。

每個支援的面板會提供：

| 檔案 | 內容 |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`、`disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`、`disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`、`disp_ili9485_orientation_t` |

這三種結構共用完全相同的記憶體佈局：先是一個內嵌的
`esp_lcd_rgb_panel_config_t`（ESP-IDF 的 RGB 匯流排／時序描述項），接著是方向列舉、
邏輯水平解析度與邏輯垂直解析度。

---

## 2. 架構總覽

```mermaid
graph TD
    subgraph BSP["BSP 層 - board_init.c"]
        BI[board_init]
        FLUSH[lvgl_flush_cb]
        VSYNC[disp_on_vsync_event 中斷服務程式]
    end

    subgraph RGB_MODULE["bsp_display_drivers_rgb"]
        ST7262_CFG["disp_st7262_config.h\n(disp_st7262_config_t)"]
        EK9716_CFG["disp_ek9716_config.h\n(disp_ek9716_config_t)"]
        ILI9485_CFG["disp_ili9485_config.h\n(disp_ili9485_config_t)"]
    end

    subgraph ESPIDF["ESP-IDF - esp_lcd"]
        RGB_PANEL["esp_lcd_rgb_panel\n(esp_lcd_panel_rgb.h)"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SWAP_XY["esp_lcd_panel_swap_xy()"]
        MIRROR["esp_lcd_panel_mirror()"]
    end

    subgraph MEMORY["記憶體"]
        PSRAM["PSRAM 幀緩衝區\n(DMA 串流至玻璃面板)"]
    end

    subgraph LVGL_LAYER["UI 層 - LVGL (Core 1)"]
        LVGL["lv_display_t"]
    end

    BI -->|"disp_st7262_configure(&cfg)"| ST7262_CFG
    BI -->|"disp_ek9716_configure(&cfg)"| EK9716_CFG
    BI -->|"disp_ili9485_configure(&cfg)"| ILI9485_CFG

    ST7262_CFG -->|"panel_config"| RGB_PANEL
    EK9716_CFG -->|"panel_config"| RGB_PANEL
    ILI9485_CFG -->|"panel_config"| RGB_PANEL

    RGB_PANEL --> DRAW_BMP
    RGB_PANEL --> SWAP_XY
    RGB_PANEL --> MIRROR
    DRAW_BMP --> PSRAM

    LVGL -->|"flush 回呼"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"RGB VSYNC 中斷"| FLUSH
```

---

## 3. RGB 並行介面與其他顯示器系列的比較

RGB parallel panels are architecturally distinct from SPI and i80 panels used on other boards.
Understanding the difference is essential before modifying any RGB driver.

| Property | SPI panel-controller | i80 parallel | **RGB parallel (this module)** |
|---|---|---|---|
| Example chips | ILI9341, ST7796 | RM68120, ST7796-i80 | **ST7262, EK9716, ILI9485** |
| On-chip frame buffer (GRAM)? | **Yes** — controller holds full frame | **Yes** | **No** — ESP32-S3 PSRAM is the frame buffer |
| Pixel transport | SPI DMA per dirty region | i80 DMA per dirty region | Continuous GDMA stream HSYNC/VSYNC/PCLK |
| Orientation change cost | Free — single MADCTL register write | Free — single register write | **CPU-side software pixel transform** (see §6 and §11) |
| ESP-IDF driver | `esp_lcd_panel_io_spi` + vendor driver | `esp_lcd_panel_io_i80` + vendor driver | **`esp_lcd_rgb_panel`** |
| Flush sync mechanism | `notify_lvgl_flush_ready` callback | `i80_flush_ready_cb` callback | **`disp_on_vsync_event` VSYNC ISR + semaphore pair** |
| PSRAM required? | No | No | **Yes** (frame buffer lives in PSRAM) |

For the full architectural discussion of both families, see [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## 4. 支援的面板驅動程式

### 4.1 ST7262

| Property | Value |
|---|---|
| Config header | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| Config type | `disp_st7262_config_t` |
| Orientation enum | `disp_st7262_orientation_t` |
| Native base orientation | `PORTRAIT` = 0° |
| Typical glass size | 800×480 (4.3" and 5.0") |
| Boards using it | `esp32s3_8048s043c`, `esp32s3_8048s050c` |

The ST7262 is a common RGB interface bridge chip found on 800×480 boards. It passes timing
signals directly to the LCD glass with minimal initialization. Its orientation enum begins at
`PORTRAIT` = 0° (identity), making its 4-way mapping consistent with the EK9716.

### 4.2 EK9716

| Property | Value |
|---|---|
| Config header | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| Config type | `disp_ek9716_config_t` |
| Orientation enum | `disp_ek9716_orientation_t` |
| Native base orientation | `PORTRAIT` = 0° |
| Typical glass size | 800×480 (7.0") |
| Boards using it | `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

The EK9716 drives larger 7" RGB panels. Like the ST7262, its `PORTRAIT` orientation is defined
as 0° (no swap, no mirror). The two chips are interchangeable at the config-structure level.

### 4.3 ILI9485

| Property | Value |
|---|---|
| Config header | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| Config type | `disp_ili9485_config_t` |
| Orientation enum | `disp_ili9485_orientation_t` |
| Native base orientation | **`LANDSCAPE` = 0°** (differs from ST7262/EK9716 — see §6) |
| Typical glass size | 480×272 (4.3") — physically landscape |
| Boards using it | `esp32s3_4827s043c` |

The ILI9485 orientation enum is deliberately offset from the other two: because its glass is
natively in landscape format (480 wide × 272 tall), `LANDSCAPE` maps to 0° / identity and
`PORTRAIT` maps to the 90° rotation needed for a portrait-mount application. This differs from
ST7262/EK9716 where `PORTRAIT` is identity. See §6 for the full orientation math.

---

## 5. 設定結構剖析

All three config structures share the same layout pattern:

```c
typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; // RGB panel bus/timing — feeds esp_lcd_rgb_panel
    disp_<panel>_orientation_t orientation;  // Logical orientation (drives swap_xy/mirror)
    uint16_t hor_res;                        // Logical horizontal resolution (LVGL-facing)
    uint16_t ver_res;                        // Logical vertical resolution (LVGL-facing)
} disp_<panel>_config_t;
```

```mermaid
classDiagram
    class disp_st7262_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_st7262_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ek9716_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ek9716_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ili9485_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ili9485_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class esp_lcd_rgb_panel_config_t {
        +esp_lcd_rgb_timing_t timings
        +size_t data_width
        +int hsync_gpio_num
        +int vsync_gpio_num
        +int de_gpio_num
        +int pclk_gpio_num
        +int data_gpio_nums[]
        +on_frame_trans_done callback
    }

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : 內嵌
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : 內嵌
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : 內嵌
```

### `esp_lcd_rgb_panel_config_t` 中的關鍵欄位

| Field | Purpose |
|---|---|
| `timings.h_res` / `timings.v_res` | **Physical** scan resolution — must match the glass wiring exactly |
| `timings.pclk_hz` | Pixel clock frequency — lower if a rotated panel shows drift (see §11) |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | Glass-specific timing parameters from the panel datasheet |
| `data_width` | Bits per pixel on the parallel bus (typically 16 for RGB565) |
| `hsync_gpio_num`, `vsync_gpio_num`, `de_gpio_num`, `pclk_gpio_num` | Timing signal GPIO assignments |
| `data_gpio_nums[]` | 16 parallel data GPIO assignments |
| `on_frame_trans_done` | VSYNC end callback — wired to `disp_on_vsync_event` by the BSP |

---

## 6. 方向列舉

### ST7262 與 EK9716（語意相同）

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485（以 LANDSCAPE 為優先，因為玻璃面板實體上寬大於高）

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### 旋轉 → 轉換對應（三種面板皆相同）

| 旋轉 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 | 是否為有效旋轉？ |
|---|---|---|---|---|---|
| 0°（恆等） | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| `swap_xy` 單獨使用*（無效）* | true | false | false | **−1** | ❌ 為鏡射，非旋轉 |
| `swap_xy` + 兩軸皆鏡射*（無效）* | true | true | true | **−1** | ❌ 為鏡射，非旋轉 |

> ⚠️ **重要規則：** `swap_xy` 單獨使用時矩陣行列式為 −1 —— 它是沿對角線的鏡射，
> **而非旋轉**。文字將會以反向方式繪製。`swap_xy` **一律**必須搭配恰好一個鏡射軸，
> 才能構成真正的 90° 或 270° 旋轉。
>
> 這是實際曾在 `disp_ili9485.c` 中發現並修正的錯誤，發生於 `esp32s3_4827s043c` 的 bring-up
> 期間（2026-08-05）。完整的數學證明與修正歷史請參閱
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5。

### 與 `ESP3D_DEFAULT_ORIENTATION` 的連結

各開發板在 BSP 中的 `disp_<panel>_def.h` 會透過四分支的 `#if` 鏈，將 CMake 層的
`ESP3D_ORIENTATION_*` 巨集直接對應到驅動程式的方向列舉。這確保了實體驅動方向一律跟隨
UI 層的方向設定，不會無聲地漂移。完整的 `ESP3D_DEFAULT_ORIENTATION` 統一架構請參閱
[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9。

---

## 7. 實體解析度與邏輯解析度

RGB 面板無法像 SPI 的 MADCTL 暫存器那樣重新對應其實體掃描解析度。實體解析度由玻璃的
行／列數決定，且**必須**完全相符地提供給 `esp_lcd_rgb_panel_config_t.timings.h_res/v_res`。

對於面板以旋轉方式安裝的開發板（例如 `esp32s3_4827s043c` 的 480×272 玻璃旋轉 90°
安裝，以呈現直向 UI），`board_config.h` 中需要兩組獨立的解析度設定：

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

`disp_<panel>_config_t` 同時承載兩者：
- **`panel_config.timings.h_res / v_res`** — 實體（玻璃接線，GDMA 串流輸出的依據）
- **`hor_res / ver_res`** — 邏輯（傳遞給 LVGL 顯示驅動程式註冊）

```mermaid
flowchart LR
    subgraph HW["硬體（由玻璃接線固定）"]
        GLASS["玻璃：480 x 272 px\n（實體橫向）"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n（邏輯直向）"]
    end

    subgraph SW["軟體"]
        LVGL_D["LVGL 顯示\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n（PORTRAIT_INVERTED = 270 度）"]
    end

    GLASS -- "掃描時序" --> PC
    PC -- "實體尺寸" --> SW_ROT
    LR -- "邏輯尺寸" --> LVGL_D
    SW_ROT -- "將像素座標重新對應至 PSRAM" --> GLASS
```

> For un-rotated boards (e.g. `esp32s3_8048s043c` with ST7262 at native 800×480 landscape),
> physical and logical resolutions are identical. Define both macro pairs anyway to
> self-document whether the board has a rotated mount, and to avoid re-auditing call sites if a
> rotation is ever added later.

---

## 8. BSP 整合 — flush 與 vsync 流程

RGB parallel panels use a **VSYNC-synchronized flush** pattern that is fundamentally different
from the `notify_lvgl_flush_ready` callback used by SPI and i80 panels. The reason: because
the PSRAM frame buffer is DMA-streamed continuously, writing to it mid-frame causes visible
tearing. The VSYNC interrupt signals the safe-to-write window.

### 同步元件

| Symbol | Location | Role |
|---|---|---|
| `sem_gui_ready` | `board_init.c` (static) | Binary semaphore: LVGL signals when a frame is ready to push |
| `sem_vsync_end` | `board_init.c` (static) | Binary semaphore: VSYNC ISR signals when the previous frame scan has ended |
| `disp_on_vsync_event` | `board_init.c` | Registered as `panel_config.on_frame_trans_done`; runs in ISR context |
| `lvgl_flush_cb` | `board_init.c` | Registered as LVGL `flush_cb`; runs in LVGL task (Core 1) |

### Flush 序列

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務（核心 1）
    participant FLUSH as lvgl_flush_cb
    participant SEM as 號誌
    participant ISR as disp_on_vsync_event（中斷）
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as PSRAM 畫面緩衝區
    participant GDMA as GDMA 至玻璃面板

    LVGL->>FLUSH: 髒汙區域已就緒（px_map）
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: VSYNC 中斷觸發，訊框掃描結束
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: 寫入像素（若 swap_xy 啟用則以軟體旋轉／鏡像）
    PSRAM-->>GDMA: 持續的 DMA 資料流傳至玻璃面板
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### 為何與 SPI/i80 不同

SPI 與 i80 面板控制器擁有自己的 GRAM。這些控制器所發出的 flush-ready 訊號
（`notify_lvgl_flush_ready` / `i80_flush_ready_cb`）代表「DMA 傳輸至控制器內部 GRAM
已完成」——接著控制器便會獨立驅動玻璃。對 RGB 面板而言並不存在控制器 GRAM：
`disp_on_vsync_event` 表示玻璃已從 PSRAM 完成上一個畫格的掃描，此時覆寫緩衝區不會產生撕裂。
CPU 必須**等待**此訊號才能寫入，而 SPI/i80 開發板則是啟動 DMA 後收到「完成」中斷。

---

## 9. 開發板相容性矩陣

| 開發板 | 面板驅動程式 | 實體解析度 | 邏輯解析度 | 安裝方式 | 方向列舉值 |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272（橫向） | 272×480（直向） | 旋轉 90° | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED`（swap_xy + mirror_y = 270°） |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | 原生橫向 | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | 原生橫向 | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | 原生橫向 | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | 原生橫向 | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ 800×480 開發板的方向值是根據其原生橫向玻璃所預期的數值。**出貨前請務必經硬體確認。**
> 任何顯示方向的變更之後，觸控方向都必須在實際硬體上重新獨立推導。
> 硬體確認狀態表請參閱 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11。

---

## 10. 移植新的 RGB 面板

```mermaid
flowchart TD
    A["1. 在 hardware/drivers_video_rgb/disp_panel/\n下建立 disp_panel_config.h"]
    B["2. 定義方向列舉\n將 0 度對應至玻璃的原生形狀：\n玻璃高於寬時 PORTRAIT=0\n玻璃寬於高時 LANDSCAPE=0"]
    C["3. 定義設定結構體\n包含 panel_config、orientation、hor_res、ver_res"]
    D["4. 在 .c 檔案中實作 disp_panel_configure()\n- esp_lcd_new_rgb_panel\n- 依方向套用 swap_xy/mirror\n- 註冊 disp_on_vsync_event 作為\n  panel_config.on_frame_trans_done"]
    E["5. 在 board_init.c 中：\n- 實體化設定結構體\n- 透過 4 分支 #if 鏈將方向對應至\n  ESP3D_DEFAULT_ORIENTATION\n- 將 panel_config.timings 設為實體解析度\n- 將 hor_res/ver_res 設為邏輯（LVGL）解析度"]
    F["6. 在 board_config.h 中：\n若安裝為旋轉式，請定義\nDISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX\n（兩組數值一律都要定義）"]
    G["7. 硬體驗證：\n- 燒錄並確認文字顯示方向正確\n- 若為鏡像：翻轉方向列舉值\n- 獨立重新推導觸控校正"]
    H["8. 若旋轉後出現撕裂或漂移：\n調低 DISPLAY_PCLK_FREQ_HZ\n（swap_xy 在 RGB DMA 像素複製路徑上\n會造成可測量的 CPU 成本）"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### 方向列舉的撰寫規則

1. 判斷**玻璃的原生形狀**：寬於高（原生橫向）或高於寬（原生直向）。
2. 將 `LANDSCAPE`（較寬）或 `PORTRAIT`（較高）對應為 **0°／恆等** — 不交換、不鏡像。
3. 對於 90° 與 270° 的值：**`swap_xy` 必須恰好搭配一個鏡像軸。** 絕不可單獨使用
   `swap_xy`。
4. 180° 一律為 `mirror_x + mirror_y`，不交換。
5. 對於旋轉安裝的開發板，`PORTRAIT` 與 `PORTRAIT_INVERTED`（90° 與 270°）何者在實體上
   正確是無從計算的 — 每塊新的旋轉安裝開發板都需預留一次硬體迭代。

---

## 11. 重要限制與常見陷阱

### PSRAM 為必要條件

本模組中的所有開發板均採用 ESP32-S3，並配備 8 MB 或 16 MB 的 octal-SPI PSRAM。
`esp_lcd_rgb_panel` 會在初始化時從 PSRAM 配置畫面緩衝區。切勿嘗試將 RGB 面板驅動程式
移植到一般 ESP32（無 PSRAM）— 配置會在執行階段失敗，且不會出現任何編譯階段的警告。

### `swap_xy` 會造成可測量的 CPU 成本

當 `swap_xy=true` 啟用時，`esp_lcd_rgb_panel` 會從快速的逐列 `memcpy` 路徑切換為
逐像素計算索引的複製方式（ESP-IDF 中的 `components/esp_lcd/rgb/rgb_lcd_rotation_sw.h`）。
這在 `esp_lcd_panel_draw_bitmap()` 期間會明顯變慢，並且即使在 0°/180° 方向下穩定的面板，
也可能在時序邊際較緊的面板上重新引入撕裂或漂移。若旋轉安裝的 RGB 開發板出現未旋轉的同型板
沒有的漂移，請**先調低 `DISPLAY_PCLK_FREQ_HZ`**。`esp32s3_4827s043c` 正是因為這項成本
而需要從 14 MHz 降至 8 MHz。

### 不要對會被多次 flush 的緩衝區進行位元組交換

`lvgl_flush_cb()` 中的 `DISPLAY_SWAP_COLOR_FLAG` 會觸發 `lv_draw_sw_rgb565_swap()`。
Factory 應用程式的 `gfx.c` 可能會以同一個緩衝區多次呼叫 `_flush()`（為求效率，每列呼叫一次）。
原地交換會在第一次呼叫時反轉位元組順序，並在第二次呼叫時又反轉回來，因而無聲地破壞每隔一列／
行的資料。若需要位元組交換，一律要交換到**獨立的暫存緩衝區**。關於 `gfx.c` 的像素計數慣例與
暫存緩衝區規則，請參閱 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8。

### 觸控方向一律需獨立調整

與 RGB 面板開發板搭配的觸控控制器（GT911、FT6336U、FT5x06）擁有自己的 `swap_xy`、
`invert_x`、`invert_y` 設定，與顯示器的 `swap_xy`／鏡像設定完全獨立。**任何顯示方向列舉的
變更之後，都必須在實際硬體上重新推導觸控校正** — 並不存在將顯示器的交換／鏡像位元與觸控軸
對應連結起來的公式。觸控驅動程式 API 請參閱 [bsp_touch_controllers.md](bsp_touch_controllers.md)。

### `hor_res` / `ver_res` 是邏輯值，而非實體值

`disp_<panel>_config_t.hor_res` / `ver_res` 是傳遞給 LVGL 的值，必須反映**邏輯**（旋轉後）
的座標空間。對於 480×272 玻璃旋轉 90° 安裝的開發板，`hor_res=272`、`ver_res=480`。
對於旋轉安裝的開發板，**切勿**將實體的 `panel_config.timings.h_res` / `v_res` 值複製到
這些欄位 — 其結果是 LVGL 顯示器以錯誤的長寬比註冊，且不會出現任何編譯階段的錯誤。

---

## 12. 相關模組

| 模組／文件 | 關係 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **主要架構參考**：SPI、RGB 與 i80 系列比較、方向數學（swap_xy 行列式證明）、PCLK 成本、`gfx.c` 像素計數慣例、實體與邏輯解析度、`ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI` 架構、開發板硬體確認狀態表 |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI 面板驅動程式（ILI9341、ST7796）— 相同的設定結構體模式、SPI 傳輸；基於 MADCTL 的方向調整是免費的（無 CPU 成本） |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | i80 並列介面面板驅動程式（RM68120、ST7796-i80）— DMA 傳輸；以 `notify_flush_ready` 同步取代 VSYNC 號誌 |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | `disp_<panel>_configure()` 何處被呼叫、號誌何處建立，以及 `disp_on_vsync_event` / `lvgl_flush_cb` 如何連接至 LVGL |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 與 RGB 面板開發板搭配的觸控驅動程式（GT911、FT6336U、FT5x06）— 方向與顯示器獨立調整 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 使用本模組設定所產生之邏輯解析度的 LVGL UI 層 |
