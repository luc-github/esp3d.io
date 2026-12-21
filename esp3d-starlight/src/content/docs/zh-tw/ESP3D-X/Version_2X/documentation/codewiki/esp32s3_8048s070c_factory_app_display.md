---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

ESP32-S3 8048S070C 板卡 Factory 應用程式的顯示子系統。它提供一個輕量級的軟體繪圖 API（`gfx.c`），底層由精簡的 EK9716 RGB 並列面板驅動程式（`ek9716.c`）支援，在出廠測試、韌體燒錄與 SD 卡更新作業期間驅動 800×480 的 7 吋電容式觸控螢幕。

---

## 目錄

1. [模組總覽](#模組總覽)
2. [架構](#架構)
3. [元件說明](#元件說明)
   - [gfx — 繪圖 API](#gfx--圖形-api)
   - [ek9716 — RGB 面板驅動程式包裝層](#ek9716--rgb-面板驅動程式包裝層)
   - [font12x24 — 點陣字型](#font12x24--點陣字型)
   - [hw_config — 硬體常數](#hw_config--硬體常數)
4. [資料流程](#資料流程)
5. [色彩管線與位元組交換慣例](#色彩管線與位元組交換慣例)
6. [快照功能](#快照功能)
7. [API 參考](#api-參考)
8. [關鍵設計決策](#關鍵設計決策)
9. [相依性與相關模組](#相依性與相關模組)

---

## 模組總覽

本模組涵蓋兩個原始碼檔案及其標頭檔：

| 檔案 | 角色 |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | 公開繪圖 API：清除、文字、線條、矩形、快照 |
| `Factory/main/ek9716.c` + `ek9716.h` | RGB 並列面板驅動程式：初始化、背光、像素輸出 |
| `Factory/main/font12x24.c` + `font12x24.h` | 自動產生之 12×24 點陣字型（ASCII 0x20–0x7E） |
| `Factory/main/hw_config.h` | 板卡專屬的引腳定義與螢幕尺寸 |

**硬體目標：** ESP32-S3、800×480 EK9716 RGB 面板（原生橫向、16 位元並列）、GT911 電容式觸控（I²C）、SD 卡（SPI）。

**背景：** Factory 應用程式是一個獨立的 ESP-IDF 應用程式，燒錄至專屬的 factory 分割區。它在主吊掛（pendant）韌體之前執行，並提供救援／更新選單。此顯示模組完全以 C 語言繪製該選單，不依賴 LVGL——選單邏輯如何呼叫這些函式，請參見 [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md)。

---

## 架構

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c － 選單、動作)"]
    B["gfx.c\n(繪圖 API)"]
    C["ek9716.c\n(RGB 面板驅動程式封裝)"]
    D["disp_ek9716\n(共用硬體驅動程式元件)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF、PSRAM 幀緩衝區)"]
    F["font12x24.c\n(點陣字型)"]
    G["hw_config.h\n(接腳、SCREEN_WIDTH/HEIGHT)"]
    H["SD 卡\n(快照 .raw 檔案)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(內部封裝)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|"SCREEN_WIDTH / SCREEN_HEIGHT"| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## 元件說明

### gfx — 圖形 API

**File:** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

The public drawing surface for the Factory application. All draw calls follow the same pattern:

1. Apply screen clipping.
2. Build a row of big-endian RGB565 pixels into a static 800-pixel line buffer.
3. Call the internal `gfx_flush()` wrapper, which forwards to `ek9716_flush()` and, when snapshot capture is active, also calls `snap_write()`.

**Static resources:**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` 刻意保持為空——初始化由面板驅動程式（`ek9716_init()`）負責，該函式會在 `gfx_init()` 之前由 `main.c` 呼叫。

---

### ek9716 — RGB 面板驅動程式包裝層

**檔案：** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

這是共用元件 `hardware/drivers_video_rgb/disp_ek9716`（與主吊掛韌體使用相同驅動程式）之上的一層薄包裝。主要職責：

- 使用板卡精確的時序參數（HSYNC、VSYNC、DE、PCLK、16 支資料腳）設定 `esp_lcd_rgb_panel`。
- 控制背光 GPIO（僅開／關——救援選單不需要 PWM 調光）。
- 自 `gfx.c` 接收大端序（big-endian）的 RGB565 像素資料，將其位元組交換為原生順序，再透過 `esp_lcd_panel_draw_bitmap()` 寫入以 PSRAM 為後端的幀緩衝區。

**靜態資源：**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**7 吋 EK9716 面板的關鍵時序參數：**

| 參數 | 數值 |
|-----------|-------|
| 像素時鐘 | 12 MHz |
| 解析度 | 800 × 480 |
| HSYNC 脈衝／後沿／前沿 | 30 / 16 / 210 |
| VSYNC 脈衝／後沿／前沿 | 13 / 10 / 22 |
| PCLK 有效緣 | 負緣 |
| 幀緩衝區位置 | PSRAM（`fb_in_psram = true`） |

> **關於像素時鐘的注意事項：** `hw_config.h` 中的註解標示 12 MHz 為初步取值。若初次燒錄後出現「畫面水平整齊偏移」的症狀，請調低時鐘（例如降至 11 MHz 或 10 MHz）——這與在 `esp32s3_8048s050c` 上觀察到的診斷模式相同。關於一般的方向／時序診斷方法，請參見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

### font12x24 — 點陣字型

**檔案：** `boards/esp32s3_8048s070c/Factory/main/font12x24.c`（自動產生）

| 屬性 | 數值 |
|----------|-------|
| 字形尺寸 | 12 × 24 像素 |
| 每個位元組數 | 48（24 列 × 每列 2 位元組） |
| 字元範圍 | ASCII 0x20（空格）– 0x7E（`~`） |
| 位元順序 | 每個位元組內 MSB 在前 |

超出可印製範圍的字元會由 `gfx_draw_char()` 以 `?` 取代。字型資料編譯進韌體快閃記憶體中，而非從 SD 卡載入。可使用 `Factory/tools/generate_font/generate_font.py` 重新產生（參見 [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)）。

---

### hw_config — 硬體常數

**檔案：** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

定義所有板卡專屬的硬體設定，供 `gfx.c`、`ek9716.c`、`touch.c`、`sdcard.c`、`buttons.c` 與 `buzzer.c` 使用。

**螢幕常數（供 gfx.c 使用）：**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

與 4827s043c 板卡（其面板為 90° 旋轉安裝，需要 Separate 的實體／邏輯尺寸常數）不同，此面板為原生橫向。實體與邏輯尺寸完全相同——`DISP_EK9716_ORIENTATION_LANDSCAPE` 是純直通設定，不含 `swap_xy` 或鏡像轉換。

**週邊引腳摘要：**

| 週邊 | 備註 |
|------------|-------|
| RGB 面板 | 16 支資料腳（GPIO 1–48）、HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42)、背光 GPIO 2 |
| 觸控（GT911） | I²C0、SDA=19、SCL=20、RST=38、INT=NC（中斷腳預設未連接） |
| SD 卡 | SPI2、MISO=13、MOSI=11、CLK=12、CS=10、20 MHz |
| 按鍵 | 未焊接（GPIO_NUM_NC） |
| 蜂鳴器 | 未焊接（GPIO_NUM_NC） |
| 編碼器 | 未焊接（GPIO_NUM_NC） |

---

## 資料流程

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>（PSRAM 幀緩衝區）
    participant S as SD 卡<br/>（快照）

    M->>G: gfx_clear(COLOR_BLACK)
    loop 每一列 y = 0..479
        G->>G: 以位元組交換後的大端序顏色填入 line_buf[800]
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: 位元組交換 line_buf → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "要更新嗎？", WHITE, BLACK)
    loop 每個字元 c
        G->>G: font12x24_get_glyph(c) → 48 位元組點陣圖
        G->>G: 將字形展開至 char_buf[288 像素]
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: 位元組交換至 scratch，draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: 快照擷取（ENABLE_SNAPSHOT）
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → 寫入 8 位元組標頭 → 預先填入 768000 位元組的零
    M->>G: gfx_fill_rect(...) [完整重繪]
    G->>E: gfx_flush(...)
    G->>S: snap_write() - 位元組交換回本機位元序，每列 fseek+fwrite
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## 色彩管線與位元組交換慣例

Two byte-swap operations traverse the full stack. They cancel each other out for the display path, but each serves a distinct architectural purpose:

```mermaid
graph LR
    A["gfx.c - 呼叫端\nRGB565 原生端序\n例如 COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\n已套用大端序交換\n（SPI 慣例，所有開發板\n共用）"]
    C["ek9716.c - scratch\n還原為原生端序\n（RGB 面板需要原生端序）"]
    D["PSRAM 幀緩衝區\n原生 RGB565"]
    E["實體 EK9716 面板\n16 位元並列匯流排"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\n於 ek9716_flush() 中"| C
    C --> D
    D --> E
```

**為什麼 `gfx.c` 使用大端序？** `gfx.c` 是本儲存庫中所有板卡共用的慣例。SPI 介面面板（ILI9341、ST7796 等）以 MSB 在前傳輸位元組，且面板控制器期望收到大端序的 RGB565——因此 `gfx.c` 只做一次交換，所有 SPI 介面的板卡驅動程式就能透明地取得正確的位元組順序。對於此 RGB 並列板卡，`ek9716.c` 會在呼叫 `esp_lcd_panel_draw_bitmap()` 之前把交換反轉回來。

**為什麼 `ek9716.c` 需要獨立的 scratch 緩衝區？** `gfx_hline()`、`gfx_fill_rect()` 與 `gfx_clear()` 只會填滿 `line_buf` 一次，然後每一列以*同一個緩衝區指標*呼叫一次 `gfx_flush()`。若 `ek9716_flush()` 原地交換位元組，第二列的呼叫就會收到已交換過的資料並再交換回來——導致顏色錯誤的列交替出現。`ek9716.c` 中的靜態 `scratch[SCREEN_WIDTH]` 寫入獨立緩衝區，使 `line_buf` 在各列之間保持不變。此問題最早是在 `esp32s3_4827s043c` 板卡的 `ili9485.c` 實作中被發現。

**快照位元組交換：** `gfx.c` 中的 `snap_write()` 會從 `gfx.c` 自身的行緩衝區接收大端序資料，並在寫入檔案前把交換反轉回來：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

這確保 `.raw` 快照檔案含有 `snap2png.py` 所期望的原生端序 RGB565。

---

## 快照功能

快照系統會在全螢幕重繪週期中，將二進位螢幕截圖擷取到 SD 卡。它以 `ENABLE_SNAPSHOT` 前置處理旗標進行條件式編譯。

### 檔案格式

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### 擷取生命週期

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → 寫入 8 位元組標頭\n→ 預先填入 768 000 個零位元組
    Capturing --> Capturing : 每次呼叫 gfx_flush() 都會執行 snap_write()\n（每列像素寫入至計算後的檔案偏移位置）
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**預期使用模式**（由 `main.c` 統籌）：
1. 掛載 SD 卡（透過 `sdcard_mount()`）。
2. 尋找下一個可用的快照檔案名稱（`main.c` 中的 `snap_find_next_number()`）。
3. 呼叫 `gfx_snapshot_begin("/sdcard/snap000.raw")`。
4. 對所需的螢幕狀態執行**完整重繪**——由於檔案已預先填入零值，任何在此期間未重繪的區域都會呈現黑色。
5. 呼叫 `gfx_snapshot_end()`。
6. 檔案可立即在 SD 卡上讀取。

`gfx_snapshot_is_capturing()` 讓呼叫端能在不存取內部 `s_snap_file` 指標的情況下檢查擷取狀態——在 `main.c` 中用於保護 `snapshot_check()`／`snapshot_take()` 函式。

### 轉換為 PNG

工具：`boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

需求：`pip install Pillow`

此工具會為每個像素解碼原生位元組序的 RGB565 → RGB888（含 5 位元與 6 位元通道展開），並儲存為標準 PNG。完整的工具清單請參見 [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)。

---

## API 參考

### gfx.h — 公開繪圖 API

所有座標皆以像素為單位。原點 (0, 0) 位於左上角。所有函數都會靜靜地裁剪至螢幕邊界（0–799 × 0–479）。顏色為 RGB565 值，以呼叫端的自然原生位元組序表示。

**顏色輔助函式：**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**函式參考：**

| 函式 | 簽名 | 說明 |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | 空操作的佔位函式。必須在 `ek9716_init()` 之後呼叫。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 填滿整個 800×480 螢幕。會送出 480 次 flush 呼叫（每列一次）。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 繪製一個 12×24 px 的 ASCII 字元。超出範圍的 `c` 會繪製為 `?`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 由左至右繪製以 null 結尾的字串；遇到螢幕右緣即停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 從 (`x`, `y`) 開始、長度為 `w` 像素的水平線。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 長度為 `h` 像素的垂直線。**每一像素列會呼叫一次 `gfx_flush()`** — 在效能關鍵路徑上請避免過長的垂直線。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 空心矩形外框；由 2 條 hline + 2 條 vline 組成。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 實心填滿矩形；會送出 `h` 次整列寬度的 flush 呼叫。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* 開啟快照檔案、寫入標頭，並預先填滿黑色。若無法建立檔案或已在擷取中，則回傳 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* 關閉快照檔案。若目前未在擷取，則回傳 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* 快照檔案開啟期間回傳 `true`。 |

### ek9716.h — 面板驅動 API

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` 必須在 `app_main()` 中、任何 `gfx_*` 呼叫之前被呼叫。`ek9716_flush()` 是內部實作細節，僅由 `gfx.c` 呼叫；不應該從 `main.c` 直接呼叫。`len` 參數是**像素數量**，而非位元組數量。

---

## 關鍵設計決策

### 原生橫向 — 沒有實體／邏輯之分

EK9716 面板以其天然的橫向方式安裝。`SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800，且 `SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480。`DISP_EK9716_ORIENTATION_LANDSCAPE` 不會套用 `swap_xy` 或鏡像 — 它是純直通（passthrough）。這與 `esp32s3_4827s043c` 不同，後者的 4.3" 面板在 PCB 上旋轉了 90°，需要實體／邏輯尺寸的區分。完整的方向與旋轉數學模型請見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

### PSRAM 幀緩衝區（RGB 並行介面）

`esp_lcd_rgb_panel` 需要在 PSRAM 中配置持續存在的幀緩衝區（`fb_in_psram = true`）。DMA 引擎會持續掃描此緩衝區以驅動 RGB 並行bus — 不像 SPI 面板那樣有「傳送區域」指令。`esp_lcd_panel_draw_bitmap()` 會將新的像素複製到 PSRAM 緩衝區中，顯示器則在下一幀掃描時取得變更。這也意味著使用單一幀緩衝區（無雙緩衝），以將 PSRAM 用量控制在範圍內。

### 所有開發板共用的 `gfx.c` 慣例

在此儲存庫中，每個具有 factory app display 模組的開發板（pibot_pendant_v1_0、esp32s3_4827s043c、esp32s3_8048s043c、esp32s3_8048s050c 等），其 `gfx.c` API 與其內部大端序慣例都是逐位元組完全相同的。唯一與開發板相關的部分是 `*_flush()` 後端（此處為 `ek9716_flush()`，其他處則為 `st7262_flush()`、`ili9341_flush()` 等）。這種可移植性是刻意設計的，在移植到新開發板時應予保留。

### 無 LVGL 相依性

Factory app 僅使用這個原始的 `gfx` API 來繪製整個選單。這消除了 LVGL 的初始化開銷，使 factory 分區的二進位檔案大小維持最小，並避免了 FreeRTOS 任務的限制（在主韌體中 LVGL 於 Core 1 上是單執行緒的）。為主韌體設定 LVGL 的 BSP 元件（`esp32s3_8048s070c_bsp`）是完全獨立的元件，並未連結進 Factory app 的二進位檔案中。

---

## 相依性與相關模組

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - 選單與動作邏輯"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - SD 掛載／卸載"]
    INPUT["esp32s3_8048s070c_factory_app_input\ntouch、按鈕、編碼器、蜂鳴器"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py、燒錄指令碼"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716 共用元件"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL（僅主韌體）"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\n類似模組，ILI9341 SPI 面板"]

    MAIN -->|"呼叫所有 gfx_* 函式"| THIS
    THIS -->|"ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap"| RGBDRV
    THIS -.->|"ENABLE_SNAPSHOT：\nsnap_write 至 /sdcard"| STOR
    TOOLS -.->|"snap2png.py 將 .raw 轉為 .png\ngenerate_font.py 重新產生字型"| THIS
    BSP -.-|"共用 EK9716 硬體驅動，\n但 app 與 LVGL 情境各自獨立"| THIS
    INPUT -->|"touch 事件觸發重繪\n由 main.c 統籌"| MAIN
    PIBOT -.-|"相同的 gfx.c API 契約\n不同的 LCD 後端"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| 模組 | 關係 |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **消費者。** 呼叫所有 `gfx_*` 函式，繪製 factory 救援選單、進度列與狀態訊息。 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **執行期相依（有條件）。** 當 `ENABLE_SNAPSHOT` 啟用時，必須先掛載 SD 卡，才能呼叫 `gfx_snapshot_begin()`。 |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **同儕。** touch 事件在 `main.c` 中驅動選單選擇與重繪請求，而非直接在此模組中處理。 |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **開發工具。** `snap2png.py` 將 `.raw` 快照檔案轉為 PNG；`generate_font.py` 重新產生 `font12x24.c`。 |
| [display_rgb_drivers](display_rgb_drivers.md) | **硬體驅動。** 提供共用的 `disp_ek9716` 元件（RGB 面板設定 + `esp_lcd_rgb_panel` 初始化），供 `ek9716.c` 使用。 |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **共用硬體，情境不同。** BSP 將同一個 EK9716 面板設定給主韌體中的 LVGL 使用；factory app 不使用 BSP。 |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **類似模組。** PiBot Pendant v1.0 factory 顯示（ILI9341 SPI，240×320）。相同的 `gfx.c` API 契約；不同的 `ili9341.c` 後端與螢幕尺寸。 |
