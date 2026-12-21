---
title: "RGB 並行顯示器驅動程式 — 技術文件"
---

# RGB 並行顯示器驅動程式 — 技術文件

> **模組：** `bsp_display_drivers_rgb`
> **來源路徑：** `hardware/drivers_video_rgb/`
> **元件：** `disp_ek9716_config_t`、`disp_ili9485_config_t`、`disp_st7262_config_t`
> **用途：** 韌體所支援的三種 RGB 並行（DPI）面板控制器的設定層。每個驅動程式都提供具型別的設定結構與方向列舉，將 ESP-IDF 原始的 `esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror` 呼叫抽象化，隱藏在面向開發板的 API 之後。

---

## 目錄

1. [簡介](#簡介)
2. [架構總覽](#架構總覽)
3. [驅動程式清單](#驅動程式清單)
4. [設定結構](#設定結構)
   - [共同欄位](#共用欄位)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [方向列舉](#方向列舉)
   - [ST7262 與 EK9716（原生直向）](#st7262-與-ek9716原生直向)
   - [ILI9485（原生橫向 — 方向對應不同）](#ili9485原生橫向--方向對應不同)
6. [RGB 並行與 SPI/I80 驅動程式的比較](#rgb-並行與-spii80-驅動程式的比較)
7. [實體解析度與邏輯解析度](#實體解析度與邏輯解析度)
8. [VSync 同步與 LVGL 刷新（flush）路徑](#vsync-同步與-lvgl-刷新路徑)
9. [SD 卡共用匯流排限制](#sd-卡共用匯流排限制)
10. [開發板相容性矩陣](#開發板相容性矩陣)
11. [與 BSP 層的整合](#與-bsp-層的整合)
12. [資料流程圖](#資料流程圖)
13. [元件互動圖](#元件互動圖)
14. [重要限制與常見陷阱](#關鍵限制與常見陷阱)
15. [相關文件](#相關文件)

---

## 簡介

`display_drivers_rgb` 模組提供透過 **RGB 並行（DPI）** 介面驅動之顯示器的硬體設定層。與 SPI 或 Intel 8080（i80）面板控制器不同——後者自身帶有晶片內的 frame buffer RAM（GRAM），並透過序列或 8/16-bit 資料匯流排接收像素資料——RGB 並行面板**沒有晶片內的 frame buffer**。ESP32-S3 本身的 PSRAM 就是 framebuffer；由 GDMA 引擎持續將其串流至面板玻璃，並與硬體的 HSYNC/VSYNC/DE/PCLK 訊號同步。

此結構上的差異使 RGB 驅動程式模組在 C-API 層面簡單許多（它*僅是設定*，而非面板命令驅動程式），但也需要更審慎的系統整合：PSRAM 配置、BSP 內的 VSync 號誌同步，以及 PCLK 頻率預算，都是 SPI 面板不會遇到、但至關重要的正確性考量。

本模組中的三個驅動程式共用完全相同的結構佈局：

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

關於方向計算、驗證狀態，以及這些選擇對 UI 層的影響，請參見 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)，該文件是跨系列的標準參考。

---

## 架構總覽

```mermaid
graph TD
    subgraph "應用層（Core 1）"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "BSP 層 — 各開發板的 board_init.c"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(ISR)"]
        SEM["VSync 號誌\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "ESP-IDF RGB 驅動程式"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["GDMA 引擎\n（連續串流）"]
    end

    subgraph "display_drivers_rgb 模組"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "硬體"
        PSRAM["ESP32-S3 PSRAM\n（framebuffer）"]
        GLASS["RGB 面板玻璃\n（HSYNC/VSYNC/DE/PCLK\n＋16 條資料線）"]
    end

    LVGL -->|"flush 請求"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"ISR 號誌交換"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"像素轉換\n（swap_xy/mirror）"| PSRAM
    GDMA -->|"連續 DMA 串流"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"註冊 on_vsync"| RGB
    ST7262 -->|"panel_config 傳入\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config 傳入\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config 傳入\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## 驅動程式清單

| Driver | Config header | Orientation enum | Typical board / panel size |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c, esp32s3_8048s050c (800×480) |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c, esp32s3_8048_touch_lcd_7 (800×480 / 1024×600) |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c (480×272 native, mounted 90°) |

All three drivers delegate panel initialisation entirely to ESP-IDF's `esp_lcd_rgb_panel` component (`esp_lcd_new_rgb_panel()`). The config struct is the sole output of this module — it feeds the BSP layer's `board_init.c` which calls the ESP-IDF API.

---

## 設定結構

### 共用欄位

Every RGB config struct contains the same three fields:

| Field | Type | Description |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | ESP-IDF RGB panel configuration: PSRAM handle, GDMA settings, PCLK frequency, HSYNC/VSYNC/DE polarity, back/front porch timings, 16 parallel data pin assignments, and **physical** `h_res`/`v_res` (glass pixel count — fixed by wiring, never virtual). |
| `orientation` | `disp_<panel>_orientation_t` | Logical orientation for the mounted board. Maps directly to an `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` call sequence at init. |
| `hor_res` | `uint16_t` | **Logical** horizontal resolution in pixels, LVGL-facing. Equals `DISPLAY_WIDTH_PX`. May differ from `panel_config.timings.h_res` when the board is rotated 90°/270°. |
| `ver_res` | `uint16_t` | **Logical** vertical resolution in pixels, LVGL-facing. Equals `DISPLAY_HEIGHT_PX`. May differ from `panel_config.timings.v_res` when the board is rotated 90°/270°. |

> **Important:** `panel_config.timings.h_res` and `v_res` must **always** equal the physical glass pixel matrix size. They are fixed by hardware wiring and cannot be virtualised. The logical `hor_res`/`ver_res` fields carry the board's orientation-corrected shape that LVGL operates on.

---

### disp_st7262_config_t

```c
/* hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_st7262_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_st7262_config_t;
```

ST7262 是原生橫向的 800×480 RGB 控制器。其方向列舉採用直觀的 0°/90°/180°/270° 對應（請參見下方的[方向列舉](#方向列舉)）。

---

### disp_ek9716_config_t

```c
/* hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ek9716_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ek9716_config_t;
```

EK9716 是另一個原生橫向的 RGB 控制器。其方向列舉與 ST7262 相同，採用 0°/90°/180°/270° 對應。

---

### disp_ili9485_config_t

```c
/* hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ili9485_orientation_t orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ili9485_config_t;
```

此程式碼庫中所使用的 ILI9485 是以 **RGB565 並行模式**接線（而非其 SPI 命令介面模式）。其原生玻璃方向為**橫向**（480×272），但參考開發板（`esp32s3_4827s043c`）是以旋轉 90° 的方式安裝於外殼中。因此其方向列舉值帶有與另外兩個驅動程式不同的 `swap_xy`/`mirror` 語意——請參見下方章節。

---

## 方向列舉

### ST7262 與 EK9716（原生直向）

ST7262 與 EK9716 的方向列舉都採用相同且直觀的對應：

| 列舉值 | 旋轉角度 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **注意：** 在這些面板的原生玻璃方向下，`PORTRAIT` 變體對應到 0°。

---

### ILI9485（原生橫向 — 方向對應不同）

ILI9485 的原生玻璃佈局為**橫向**（480×272）。`esp32s3_4827s043c` 開發板在吊掛式外殼內以旋轉 90° 的方式安裝它，因此其 `PORTRAIT` 列舉值**並不代表** 0°，而是代表旋轉 90° 後的顯示方式。此對應已在 2026-08 修正，以修復一個鏡射錯誤（請參見 [display_drivers.md §方向計算](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)）：

| 列舉值 | 邏輯方向 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 | 說明 |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0°（原生） | — | — | — | +1 ✅ | 無轉換 |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | 點鏡射 |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | swap ＋ mirror X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | swap ＋ mirror Y |

> ⚠️ **關鍵規則：** 單獨使用 `swap_xy` 時，其轉換矩陣的行列式為 −1（這是鏡射，而非旋轉——在硬體上文字會以鏡像／反向的方式顯示）。`swap_xy` 一律必須搭配恰好**一條**鏡射軸，才能產生真正的旋轉（行列式 +1）。這在先前版本中是已確認的硬體錯誤。完整推導請參見 [display_drivers.md §方向計算](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## RGB 並行與 SPI/I80 驅動程式的比較

```mermaid
graph LR
    subgraph "SPI / I80 面板控制器"
        S1["ILI9341, ST7796\nILI9488"]
        S2["自有 GRAM\n（frame buffer 位於\n控制器晶片內）"]
        S3["MADCTL 暫存器 0x36\n硬體重新對應\n零 CPU 成本"]
        S4["esp_lcd_panel_io_spi\n或 esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

    subgraph "RGB 並行面板 — 本模組"
        R1["ILI9485, ST7262\nEK9716"]
        R2["無 GRAM — ESP32-S3\nPSRAM 即為 framebuffer"]
        R3["swap_xy + mirror\nCPU 端像素轉換\n實際代價：若出現撕裂\n則降低 PCLK"]
        R4["esp_lcd_rgb_panel\n＋GDMA 連續串流"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "I80 並行 — 獨立模組"
        I1["RM68120, ST7796-i80"]
        I2["自有 GRAM ＋ 8/16-bit\n資料匯流排（非 DPI）"]
        I3["notify_flush_ready()\n或 i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

For the SPI 驅動程式的詳細內容,請參見 [display_drivers_spi.md](display_drivers_spi.md)。I80 驅動程式的詳細內容,請參見 [display_drivers_i80.md](display_drivers_i80.md)。

| 特性 | SPI(MADCTL) | RGB 並行(本模組) | I80 並行 |
|---|---|---|---|
| 幀緩衝區位置 | 控制器 GRAM | ESP32 PSRAM | 控制器 GRAM |
| 方向調整成本 | 免費(暫存器寫入) | CPU 像素轉換(實際成本) | 免費(暫存器寫入) |
| 是否需要 VSync | 否 | **是**(號誌對) | 否 —— `notify_flush_ready` 回呼 |
| 刷新回呼風格 | `notify_lvgl_flush_ready()` | VSync 號誌閘門 | `i80_flush_ready_cb()` |
| PCLK / 像素時鐘 | 不適用(SPI 時鐘) | 關鍵 —— 若出現畫面撕裂請調低 | 不適用(i80 WR 選通信號) |
| 是否需要 PSRAM | 否 | **是**(繪圖緩衝區) | 否 |

---

## 實體解析度與邏輯解析度

由於 RGB 並行面板無法重新對應其實體掃描解析度,因此對於任何以旋轉方式安裝的開發板,都存在**兩組獨立的解析度**:

```
┌──────────────────────────────────────────────────────────┐
│  board_config.h (main firmware)                          │
│                                                          │
│  // Logical (LVGL-facing, portrait terms)                │
│  #define DISPLAY_WIDTH_PX              272               │
│  #define DISPLAY_HEIGHT_PX             480               │
│                                                          │
│  // Physical (glass wiring, feeds panel_config.timings)  │
│  #define DISPLAY_PANEL_PHYSICAL_WIDTH_PX    480          │
│  #define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX   272          │
└──────────────────────────────────────────────────────────┘
```

```mermaid
graph TD
    subgraph "旋轉安裝的開發板 - 例如 esp32s3_4827s043c"
        P["實體玻璃矩陣\n480 欄 x 272 列\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\n連接實體與邏輯"]
        L["邏輯 LVGL 畫布\n寬 272 x 高 480\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"實體掃描"| T
        T -->|"邏輯畫布"| L
    end

    subgraph "原生方向的開發板 - 例如 esp32s3_8048s043c"
        P2["實體玻璃\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["邏輯畫布\n800 x 480\nhor_res = 800  ver_res = 480\n無需轉換"]
        P2 -->|"恆等"| L2
    end
```

> **Define both macro pairs for every RGB board**, even if the physical and logical resolutions are identical. This makes rotated-mount boards self-documenting and avoids silent divergence if orientation is later changed.

The Factory app uses the same convention under different macro names:
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` — logical
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` — physical

---

## VSync 同步與 LVGL 刷新路徑

RGB parallel panels require explicit VSync synchronisation to prevent screen tearing. Because the GDMA engine streams the framebuffer to the glass continuously, writing pixels at an arbitrary moment will produce partial-frame artifacts. The BSP layer implements a two-semaphore protocol:

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: 刷新請求（髒汙區域）
    Note over FLUSH: 可選：lv_draw_sw_rgb565_swap()<br/>（若為 DISPLAY_SWAP_COLOR_FLAG）
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: sem_give(sem_vsync_end)，於下一個 VSync 脈衝時
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: 像素轉換（swap_xy／鏡像）<br/>寫入 PSRAM 幀緩衝區
    FLUSH->>LVGL: lv_display_flush_ready()
```

**重點:**
- `sem_gui_ready` 與 `sem_vsync_end` 是在 `init_lvgl()` 中建立的二值 FreeRTOS 號誌。
- VSync 中斷服務程式(`disp_on_vsync_event`)是透過 `esp_lcd_rgb_panel_register_event_callbacks()` 註冊的。
- 刷新回呼函式會在 `sem_vsync_end` 上**阻塞** —— 絕對不可在中斷服務程式內容中呼叫,也不可由無法承受阻塞的高優先權任務呼叫。
- LVGL 繪圖緩衝區配置於 PSRAM(`MALLOC_CAP_SPIRAM`),因為內部 SRAM 不足以應付 RGB 面板所需的緩衝區大小。
- 選擇性的 `DISPLAY_SWAP_COLOR_FLAG` 會在等待 VSync **之前**對像素緩衝區進行位元組交換 —— 若該緩衝區會跨多次刷新呼叫重複使用,則絕不可原地交換(請參見[關鍵限制](#關鍵限制與常見陷阱))。

---

## SD 卡共用匯流排限制

數款 RGB 開發板在 RGB 並行資料匯流排與 SD 卡 SPI/SDIO 匯流排之間共用 GPIO 引腳。受影響開發板的 BSP 層會提供:

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

這些保護機制出現在 `board_init.c` 中,適用於:`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c` 與 `esp32s3_8048_touch_lcd_7`。

```mermaid
sequenceDiagram
    participant APP as 應用程式
    participant BSP as BSP board_init.c
    participant SD as SD 卡驅動程式
    participant RGB as RGB 面板 DMA

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: 暫停 / 中止 DMA
    BSP->>SD: 重新設定共用的 GPIO 引腳供 SD 使用
    APP->>SD: SD 讀寫操作
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: 釋放共用的 GPIO 引腳
    BSP->>RGB: 恢復 DMA,還原 RGB 引腳設定
```

> **Not all RGB boards have this constraint.** `esp32s3_4827s043c` does not expose `bsp_accessFs`/`bsp_releaseFs` because its SD card uses dedicated pins. Check the specific board's `board_init.c` before accessing the filesystem on an RGB board.

See [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) for the full SD-sharing protocol.

---

## 開發板相容性矩陣

| Board | Driver config struct | Physical resolution | Logical resolution | Default orientation | `bsp_accessFs`? |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480 (portrait) | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | No |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480 (landscape) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Yes** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480 (landscape) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Yes** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480 (landscape) | TBD — not yet ported | **Yes** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600 (landscape) | TBD — not yet ported | **Yes** |

> **"Not yet ported"** entries: orientation, PCLK frequency, and touch calibration must be hardware-confirmed on each board before marking as complete. Do not assume values transfer from a sibling board — see [display_drivers.md §Common pitfalls](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls).

---

## 與 BSP 層的整合

The RGB config structs are consumed exclusively by each board's `board_init.c` inside the BSP component. The typical call chain at boot:

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["填入 disp_panel_config_t\n引腳指派、時序、方向"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config、disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"orientation != 0 度?"}
    G -->|是| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|否| I["跳過轉換函式呼叫"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["建立 sem_gui_ready\nsem_vsync_end"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res、ver_res"]
    M --> N["配置 PSRAM 繪圖緩衝區\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["啟動 LVGL tick 計時器"]
```

設定結構中的 `orientation` 欄位會驅動 `swap_xy`/`mirror` 的呼叫順序 —— 它是實體顯示方向的**唯一權威來源**。`hor_res`/`ver_res` 欄位則會直接傳遞給 `lv_display_create()`,作為邏輯 LVGL 畫布尺寸。

在從 CMake 連結 `DEFAULT_ORIENTATION` 的開發板上(例如 `esp32s3_4827s043c`),`orientation` 欄位是由 CMake 層的 `ESP3D_ORIENTATION_*` 巨集推導而來 —— 實體驅動程式方向與 UI 層的方向選擇共用同一個真實來源。完整的統一設計請參見 [display_drivers.md §UI 層方向](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation)。

---

## 資料流程圖

```mermaid
flowchart LR
    subgraph "LVGL 核心 1"
        LV1["lv_timer_handler()"]
        LV2["將髒區域繪製\n至繪圖緩衝區\nPSRAM"]
        LV3["lvgl_flush_cb()\n每個髒區域呼叫一次"]
    end

    subgraph "BSP 刷新路徑"
        F1["選擇性 RGB565 位元組交換\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\n阻塞直到 VSync 中斷服務程式觸發"]
        F4["esp_lcd_panel_draw_bitmap()\n像素轉換後寫入\nPSRAM 幀緩衝區"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "硬體路徑"
        H1["VSync 中斷服務程式\ndisp_on_vsync_event()"]
        H2["GDMA:將 PSRAM\n幀緩衝區串流至玻璃面板"]
        H3["RGB 面板玻璃\n連續光柵掃描"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"寫入 PSRAM 幀緩衝區"| H2
    H2 --> H3
    H3 -->|"VSYNC 脈衝"| H1
```

---

## 元件互動圖

```mermaid
graph TD
    subgraph "display_drivers_rgb 模組"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "BSP 層 - 各開發板的 board_init.c"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "Factory 應用程式 - 各開發板"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph "觸控控制器 - 平行模組"
        T1["touch_gt911 GT911\nI2C - 大型 RGB 面板"]
        T2["touch_ft5x06 / ft6336u\nI2C 替代方案"]
    end

    C1 -->|"由…使用"| B1
    C1 -->|"由…使用"| B2
    C2 -->|"由…使用"| B3
    C2 -->|"由…使用"| B4
    C3 -->|"由…使用"| B5
    C1 -->|"內嵌"| E1
    C2 -->|"內嵌"| E1
    C3 -->|"內嵌"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"獨立驅動\n未使用設定結構"| E1
    FA2 -->|"獨立驅動\n未使用設定結構"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Factory 應用程式備註:** Factory 應用程式(`boards/*/Factory/main/st7262.c`)實作了自身精簡的 `st7262_init()` / `st7262_flush()`,並未使用 `disp_st7262_config_t` 結構。它直接以寫死的設定值呼叫 `esp_lcd_new_rgb_panel()`。這兩條程式碼路徑是**彼此獨立**的 —— 對 BSP 驅動程式設定結構的變更不會自動套用到 Factory 應用程式。

---

## 關鍵限制與常見陷阱

### PCLK 頻率與 `swap_xy` 的 CPU 成本

ESP-IDF 的 `esp_lcd_rgb_panel` 將 `swap_xy` 實作為逐像素的索引計算（`rgb_lcd_rotation_sw.h`），而非未旋轉面板所使用的純 `memcpy`。這會在每次 `draw_bitmap()` 呼叫時明顯增加 CPU 負載。

> **若旋轉過的 RGB 面板出現撕裂或畫面漂移，而同系列未旋轉的面板卻沒有：** 請先調低 `DISPLAY_PCLK_FREQ_HZ`（例如 `esp32s3_4827s043c` 就需要從 14 MHz 降到 8 MHz）。不要想當然認為這與 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 所記錄的 flash/PSRAM 頻寬問題相同——兩者症狀相似，但根本原因不同。

### 觸控校正是獨立的

觸控控制器（GT911、FT5x06、FT6336U）有自己的 `swap_xy`/`invert_x`/`invert_y` 設定，與顯示驅動的方向在實體上並無關聯。每當顯示方向改變時，這些設定**都必須在實際硬體上重新推導**，包括在 `PORTRAIT` 與 `PORTRAIT_INVERTED` 變體之間切換時。並不存在可將顯示的 `swap_xy`/`mirror` 位元對應到觸控設定位元的公式。請參見 [display_drivers.md §Touch axis tuning](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning)。

### 切勿就地對重複使用的緩衝區進行位元組交換

若已設定 `DISPLAY_SWAP_COLOR_FLAG`，位元組交換操作必須針對**獨立的暫存緩衝區**，而不是呼叫端的像素對應區。BSP 會在 VSync 等待之前對 `px_map` 指標呼叫 `lv_draw_sw_rgb565_swap()`；若 LVGL 在多次 `lvgl_flush_cb()` 呼叫之間重複使用同一個緩衝區（例如多列填滿），就地交換會使每隔一次的呼叫結果損壞。與此相關的 `gfx.c` 位元組順序注意事項，請參見 [display_drivers.md §gfx.c pixel-count convention](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention)。

### 方向隔離：CMake → 驅動程式 → UI 必須保持同步

在透過 CMake 連接 `DEFAULT_ORIENTATION` 的開發板上（例如 `esp32s3_4827s043c`），設定結構中的 `orientation` 欄位是由一串 CMake 巨集推導而來。若 CMake 層级的值與硬編碼的 C 值 ever 出現分歧，面板就會以錯誤方向掃描，而 LVGL 卻以相反方向繪製——這是一種會無聲通過編譯的失敗模式。務必讓方向只由單一的 CMake 來源驅動。請參見 [display_drivers.md §UI-layer orientation](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation)。

### `panel_config.timings` 中的實體解析度必須與玻璃面板相符

`panel_config.timings.h_res` 與 `v_res` 並非軟體可設定的視窗大小——它們是實體玻璃的硬體像素矩陣數量。若將其設為*邏輯*（旋轉後的）解析度，會產生錯誤的 GDMA 時序並導致畫面損壞。對於旋轉 90° 的安裝方式，`timings.h_res` = 實體寬度（行）、`timings.v_res` = 實體高度（列）——這與邏輯的 `hor_res`/`ver_res` 正好相反。

### PSRAM 配置可能因碎片化而失敗

RGB 面板的繪製緩衝區很大（800×480 的 RGB565 緩衝區約 768 KB）。這些必須從 PSRAM 配置（`MALLOC_CAP_SPIRAM`）。配置是在 `init_lvgl()` 中執行，並有記錄失敗的處理路徑——在斷言「記憶體足夠」之前，務必先檢查記錄以及最大的可用 PSRAM 區塊。請參見 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相關文件

| 文件 | 相關性 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **主要的跨系列參考：** SPI 與 RGB 與 I80 的比較、方向數學（行列式證明）、實體解析度與邏輯解析度、PCLK 成本、觸控調整、`gfx.c` 像素計數慣例、UI 層方向（`ESP3D_DYNAMIC_ROTATION_FEATURE`）、開發板參考表 |
| [display_drivers_spi.md](display_drivers_spi.md) | SPI 面板驅動程式細節（ILI9341、ST7796）——MADCTL、GRAM、零成本方向調整 |
| [display_drivers_i80.md](display_drivers_i80.md) | Intel 8080 並列驅動程式細節（RM68120、ST7796-i80）——`notify_flush_ready`、`i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | 具有引腳多工 SD 的 RGB 開發板所用之 SD 卡共用匯線協定（`bsp_accessFs`/`bsp_releaseFs`） |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 使用本模組所初始化顯示器的 LVGL 畫面系統 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | PSRAM 碎片化、堆積記憶體限制、繪製緩衝區配置策略 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 如何移植新開發板，含 RGB 面板方向啟動的檢查清單 |
