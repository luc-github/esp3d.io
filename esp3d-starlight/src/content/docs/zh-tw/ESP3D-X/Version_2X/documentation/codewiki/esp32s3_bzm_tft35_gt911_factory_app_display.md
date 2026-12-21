---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

**ESP32-S3 BZM TFT 3.5"** 主機板（GT911 電容式觸控版本）上 Factory 救援應用程式的顯示子系統。它提供兩層堆疊 — 繪圖 API（`gfx.c`）建置在精簡的獨立 ST7796 SPI 驅動程式（`st7796.c`）之上 — 讓 factory 應用程式能算繪其互動式選單 UI、進度指示器與診斷畫面。選擇性的快照子系統（在定義 `ENABLE_SNAPSHOT` 時編入）會將每個算繪畫面同時輸出至 SD 卡上的一個原始檔案，讓 `snap2png.py` 工具能產生 PNG 稽核紀錄。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [元件說明](#元件說明)
   - [gfx.c — 圖形抽象層](#gfxc--圖形抽象層)
   - [st7796.c — ST7796 SPI 顯示驅動程式](#st7796c--st7796-spi-顯示器驅動程式)
3. [API 參考](#api-參考)
   - [繪圖 API（gfx.h）](#繪圖-apigfxh)
   - [驅動程式 API（st7796.h）](#驅動程式-apist7796h)
4. [資料流](#資料流)
   - [一般算繪路徑](#一般繪圖路徑)
   - [快照擷取路徑](#快照擷取路徑)
5. [快照檔案格式](#快照檔案格式)
6. [ST7796 初始化順序](#st7796-初始化順序)
7. [記憶體設計](#記憶體設計)
8. [硬體組態](#硬體組態)
9. [色彩編碼與位元組順序](#顏色編碼與位元組順序)
10. [模組關係](#模組關係)

---

## 架構總覽

本模組是獨立自主的顯示堆疊，與主韌體中基於 LVGL 的 UI 系統相互隔離。它完全在 factory 應用程式的單一任務內容中運作 — 不使用 LVGL、不使用 DMA 回呼、不使用 FreeRTOS 佇列。所有 SPI 傳輸都使用同步輪詢（`spi_device_polling_transmit`）。

```mermaid
graph TD
    subgraph Factory_App["工廠應用 (esp32s3_bzm_tft35_gt911_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\n圖形抽象層\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["快照子系統\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nST7796 SPI 驅動程式\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["硬體"]
        SPI["ESP-IDF SPI 主控\n(輪詢模式, SPI3_HOST)"]
        TFT["ST7796 TFT\n320×480 RGB565\n(直向模式)"]
        SD["SD 卡\n(快照檔案)"]
        FONT["font11x21\n11×21 點陣字型"]
    end

    MAIN -->|"gfx_* 呼叫"| GFX
    GFX -->|"gfx_flush() 封裝函式"| ST77
    GFX -.->|"snap_write()\n[若正在擷取]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### 各層職責

| 層級 | 檔案 | 角色 |
|-------|------|------|
| **繪圖 API** | `gfx.c` | 圖元層級的基本圖形；位元組交換管理；快照分流輸出 |
| **硬體驅動程式** | `st7796.c` | SPI 匯流排設定；ST7796 暫存器序列；分段 DMA 傳輸 |
| **點陣圖字形資料** | `font11x21.h` | 內嵌 11×21 點陣圖字形，透過 `font11x21_get_glyph()` 存取 |
| **引腳設定** | `hw_config.h` | `TFT_*` GPIO/SPI 巨集；`SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## 元件說明

### gfx.c — 圖形抽象層

`gfx.c` 提供工廠應用韌體 UI 繪圖器所使用的完整繪圖語彙。其設計優先順序如下：

- **零動態配置** — 在繪圖熱路徑中，`static uint16_t line_buf[SCREEN_WIDTH]`（直向模式下為 640 位元組）會在所有畫線、填滿與清除操作之間重複使用。
- **一致的位元組交換** — 每個顏色值在寫入 `line_buf` 或 `char_buf` 之前，都只會被從主機位元序轉換為 SPI 高位元序（ST7796 的傳輸格式）一次。
- **透明的快照分流** — 內部唯一的 `gfx_flush()` 封裝會同時呼叫 `st7796_flush()` 與（擷取時的）`snap_write()`，因此沒有任何繪圖呼叫端需要察覺快照的存在。

`gfx_init()` 刻意保持為空。在任何繪圖呼叫之前，必須另外透過 `st7796_init()` 初始化 ST7796 驅動程式。

#### 快照子系統（`ENABLE_SNAPSHOT`）

當編譯時定義了 `ENABLE_SNAPSHOT`，`gfx.c` 便會獲得一個以檔案為後端的影格緩衝区分流輸出：

- `gfx_snapshot_begin(filepath)` 會開啟檔案、寫入 8 位元組的標頭（寬度與高度以 `uint32_t` 小端格式儲存），並將圖元區域預先填為零（黑色）。之後呼叫端應執行**全螢幕重繪**來填滿該檔案。
- 之後每次呼叫 `gfx_flush()` 都會透過 `snap_write()` 將其圖元資料寫入已開啟的檔案，並將位元組從 SPI 高位元序還原為原生的 RGB565。
- `gfx_snapshot_end()` 關閉檔案。
- `snap_write()` 使用 `fseek` 將每一列定位到正確的檔案偏移位置（`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`），讓區域性更新能落在正確的列上，而無需完整的暫存緩衝區。

原始快照檔案由 [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 的 `snap2png.py` 腳本離線處理，該腳本會讀取標頭中的尺寸，並將 RGB565 圖元串流轉換為標準 PNG。

---

### st7796.c — ST7796 SPI 顯示器驅動程式

`st7796.c` 是僅供工廠模式使用的極簡 SPI 驅動程式，驅動 ST7796 TFT 控制器。它**不**使用 [`display_spi_drivers`](display_spi_drivers.md)（`hardware/common/drivers/disp_st7796/`）中的共用硬體驅動程式；而是提供精簡且獨立完整的實作，適合工廠環境（無 LVGL、無 `esp_lcd` 面板 API 抽象層、無 ESP3D-X 記錄相依性）。

**主要設計選擇：**

- 使用 `spi_device_polling_transmit` — 同步傳輸、不依賴 DMA 回呼，在非 RTOS 敏感的單一任務環境中延遲可預期。
- 在 `spi_bus_initialize()` 之前先呼叫 `spi_bus_free()`，以處理主韌體軟體重設進入工廠分割區後 SPI3 週邊仍殘留狀態的情況。
- 圖元資料以 **4096 位元組為單位分段**傳送，以符合 SPI DMA 傳輸大小的限制。
- 在 `st7796_init()` 期間保持背光關閉（`gpio_set_level(TFT_LED, 0)`），避免使用者看到不完整的初始化畫面；之後由呼叫端以 `st7796_backlight(true)` 開啟背光。
- gamma 調校位元組（指令 `0xE0`/`0xE1`）沿用 `hardware/common/drivers/disp_st7796/st7796.c` 中正式版 ST7796 驅動程式所使用的數值，確保工廠應用與主韌體之間的視覺一致性。
- DC（資料／指令）GPIO 由 `lcd_cmd()`（DC=0）與 `lcd_data()`（DC=1）在每次 SPI 傳輸前直接控制。

---

## API 參考

### 繪圖 API（gfx.h）

所有座標皆為相對於左上角 `(0, 0)` 的圖元數。所有函式都會靜默裁剪至螢幕邊界 — 不會有任何呼叫導致超出範圍的 SPI 傳輸。顏色以原生主機位元序的 RGB565 表示；內部的 `gfx_flush()` 封裝會透明地處理 SPI 位元組交換。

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

| 函式 | 簽章 | 說明 |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | 佔位函式；目前不做任何事。請在繪圖前另行呼叫 `st7796_init()`。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 以單一的 RGB565 顏色填滿整個螢幕。每一列傳送一次整列的 flush（直向模式下為 480 次呼叫）。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 在 `(x, y)` 以前景色與背景色繪製單一 11×21 的字元。無法列印的字元會以 `?` 取代。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 由左至右繪製以 null 結尾的字串。當下一個字元會超出 `SCREEN_WIDTH` 時即停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 從 `(x, y)` 開始繪製寬度為 `w` 的水平線。僅呼叫一次 `gfx_flush()`。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 從 `(x, y)` 開始繪製高度為 `h` 的垂直線。每次 flush 呼叫只傳送**一個像素**——在效能關鍵的路徑中應避免非常高的線。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 使用 2 條水平線 + 2 條垂直線繪製空心矩形外框。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 繪製實心填滿的矩形，每一列傳送一次整列的 flush。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *（需要 `ENABLE_SNAPSHOT`）* 開啟原始擷取檔案。若已在擷取中或無法建立檔案，則回傳 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *（需要 `ENABLE_SNAPSHOT`）* 關閉擷取檔案。若目前並未在擷取中，則回傳 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *（需要 `ENABLE_SNAPSHOT`）* 若目前有快照檔案已開啟，則回傳 `true`。 |

### 驅動程式 API（st7796.h）

| 函式 | 簽章 | 說明 |
|----------|-----------|-------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | 設定 GPIO 引腳、初始化 SPI3_HOST 上的 SPI 匯流排與裝置，並執行 ST7796 啟動序列。成功時回傳 `ESP_OK`。 |
| `st7796_backlight` | `void st7796_backlight(bool on)` | 啟用（`true`）或停用（`false`）TFT 背光 GPIO（GPIO 48）。 |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 設定 CASET/RASET 位址視窗，並以 4096 位元組的 DMA 區塊傳送 `len` 個 RGB565 像素。資料必須已是 SPI 高位元在前（big-endian）的位元組順序。 |

靜態函式 `lcd_cmd()`、`lcd_data()` 與 `lcd_data_byte()` 屬於 `st7796.c` 內部，不是公開介面的一部分。

---

## 資料流

### 一般繪圖路徑

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop 針對每一行
        G->>G: 將顏色位元組交換後寫入 line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET（欄位址）
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET（行位址）
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR（記憶體寫入）
        loop 每次 4096 位元組的資料區塊
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### 快照擷取路徑

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as SD 卡檔案

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → 寫入 8 位元組標頭（寬＝320、高＝480 LE）→ 預先填入 307,200 個零位元組
    G-->>M: true

    note over M: 開始全螢幕重繪

    loop 每次繪圖呼叫
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - 顯示已更新
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek 至該列偏移 → 反轉位元組順序 → fwrite 像素
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: 原始檔案已可供 snap2png.py 使用
```

---

## 快照檔案格式

由 `gfx_snapshot_begin` / `gfx_snapshot_end` 所產生之原始快照檔案，其二進位版面配置如下：

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**檔案總大小**（320×480 直向）：`8 + 320 × 480 × 2 = 307,208 bytes`

`snap_write()` 函式會復原 `gfx.c` 繪圖函式在寫入檔案前所套用的 SPI 大端序位元組交換，因此儲存的數值是原生位元序的 RGB565，可直接被標準影像工具讀取：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

[`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 的 `snap2png.py` 指令碼會讀取此格式，並產生標準的 PNG 檔案。

---

## ST7796 初始化順序

`st7796_init()` 會先設定 GPIO 與 SPI，再執行 ST7796 的啟動暫存器順序：

```mermaid
flowchart TD
    A["GPIO 設定\nDC(40) + LED(48) + RST(45) 設為 OUTPUT\n初始化期間背光關閉"] --> B
    B["spi_bus_free(SPI3_HOST)\n清除舊韌體殘留的 SPI 狀態"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\n速度 = 20 MHz，CS = GPIO 41"] --> E
    E["RST 低電位 10 ms → RST 高電位\n⏱ 延遲 120 ms"] --> F
    F["CMD 0x11 - 離開睡眠模式\n⏱ 延遲 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - 設定顯示方向（預設：0x48 直向）"] --> H
    H["CMD 0x3A + 0x55\n像素格式 = 16 位元 RGB565"] --> I
    I["CMD 0xF0 + 0xC3\n解鎖擴充命令集 2"] --> J
    J["CMD 0xE0 - 正伽瑪（14 位元組）"] --> K
    K["CMD 0xE1 - 負伽瑪（14 位元組）"] --> L
    L["CMD 0xF0 + 0x3C\n鎖定擴充命令集 2"] --> M
    M["CMD 0x29 - 顯示開啟\n⏱ 延遲 50 ms"] --> N
    N["初始化完成\n呼叫端呼叫 st7796_backlight(true)"]
```

**旋轉對應（`SCREEN_ROTATION` → MADCTL 位元組）：**

| `SCREEN_ROTATION` | MADCTL | 邏輯尺寸 | 方向 |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | 橫向 |
| `1` (**預設**) | `0x48` | **320 × 480** | **直向** |
| `2` | `0xE8` | 480 × 320 | 橫向反轉 |
| `3` | `0x88` | 320 × 480 | 直向反轉 |

> ⚠️ 直向預設值（`SCREEN_ROTATION = 1`）與主韌體所使用的 `res_480_320` UI 資源組方向相符。此值取自 `esp32_3248s035c` 上相同 GT911+ST7796 組合經硬體確認的數值，且**尚未在此特定開發板的硬體上獨立驗證**。

---

## 記憶體設計

此模組設計為可在出廠應用程式受限的 DRAM 預算內運作（無 WiFi 堆疊、無藍牙）。

```mermaid
graph LR
    subgraph Static_BSS["靜態／BSS － 零堆積區成本"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 bytes\n在所有繪圖呼叫間重複使用"]
        SF["s_snap_file  FILE*\n僅限 ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["堆疊 － 每次呼叫時配置，返回時釋放"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 bytes\n僅限 gfx_draw_char"]
        TX["spi_transaction_t  約 32 bytes\nst7796_flush 的內層迴圈"]
    end
```

**遵循的重點限制：**

- 任何繪圖路徑中都不使用 `malloc()` / `new`。
- `char_buf`（462 位元組）是單次呼叫中最大的堆疊配置；它落在專案[記憶體限制指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)所定義的 512 位元組安全上限之內。
- `line_buf` 是模組層級的靜態變數——同一個緩衝區會供每一次填滿或清除動作的每一列重複使用，因而同時消除了配置額外開銷與碎片化風險。
- `snap_write()` 在緊密的逐像素迴圈中使用 `fseek`/`fwrite`，中間不使用堆積緩衝區；I/O 效率由 SD 卡的內部緩衝機制處理。

---

## 硬體組態

所有引腳指派與顯示器幾何都在編譯時期由 `hw_config.h` 解析決定。出廠應用程式不支援執行階段重新組態。

### ST7796 SPI 顯示器（SPI3_HOST）

| 巨集 | GPIO | 用途 |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | SPI 週邊 |
| `TFT_CS` | 41 | 晶片選取（低電位有效） |
| `TFT_DC` | 40 | 資料/指令選取（低＝指令，高＝資料） |
| `TFT_MOSI` | 38 | SPI 資料輸出至顯示器 |
| `TFT_CLK` | 39 | SPI 時脈 |
| `TFT_MISO` | NC | 未連接——面板為唯寫 |
| `TFT_RST` | 45 | 硬體重置（亦與 GT911 觸控 RST 共用） |
| `TFT_LED` | 48 | 背光開啟（高電位有效） |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz（保守值；40 MHz 為主要韌體目標） |

### 螢幕尺寸

| 巨集 | 直向（預設） | 橫向 |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 或 2 |

### 觸控控制器（GT911，I2C）——供參考

GT911 觸控控制器與 `TFT_RST` 線（GPIO 45）共用。由於 `st7796_init()` 已經會將 RST 由低拉至高以重置 ST7796 面板，因此不需要另外對 GT911 進行硬體重置。觸控由 [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) 處理，不屬於本顯示模組的一部分。

### 未實裝的週邊

按鍵（`BUTTON_1/2/3_PIN`）、蜂鳴器（`BUZZER_PIN`）與編碼器（`ENCODER_A/B_PIN`）皆為 `GPIO_NUM_NC`——此電路板僅具觸控功能。

---

## 顏色編碼與位元組順序

在閱讀或修改繪圖程式碼時，理解位元組交換（byte-swap）管線相當重要：

```mermaid
flowchart LR
    APP["應用程式色彩\nRGB565 主機端位元組序\n例如 COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\n每個色彩只套用一次，在填滿 line_buf 之前"| LBUF
    LBUF["line_buf[]\n大端序 RGB565\n（ST7796 傳輸格式）"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["ST7796 TFT\n接收大端序 RGB565\n來自 SPI MOSI"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["SD 卡檔案\n本機位元組序 RGB565\n（可被影像工具直接讀取）"]
```

`gfx.c` 中的位元組交換（byte-swap）只在填滿 `line_buf` 或 `char_buf` 之前執行一次。由於 `line_buf` 會跨多次列（row）呼叫重複使用（例如 `gfx_fill_rect` 會以同一個緩衝區呼叫 `gfx_flush` H 次），因此交換動作只在緩衝區初始化時發生，而非每次 flush 時都執行——這樣可避免驅動程式在原地再次交換時所產生的雙重交換（double-swap）錯誤。與某些 RGB 並列介面（RGB-parallel）的開發板驅動程式（例如 `esp32s3_8048s043c`）不同，`st7796_flush()` 會將像素資料直接傳送至 SPI，不做任何額外的位元組處理。

---

## 模組關係

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - 選單、動作、快照觸發)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + esp_lcd 執行期)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"gfx_* API"| Display
    Main -->|"sdcard_mount() 需於\n快照檔案路徑有效之前執行"| Storage
    Main --> Input
    Tools -.->|"snap2png.py 會讀取\n來自 SD 的 .raw 檔案"| Storage

    Display -.->|"相同的實體面板，\n不同的驅動堆疊"| BSP
    BSP -.->|"正式產品執行期\n使用 esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| 模組 | 關係 |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **消費者** — 呼叫所有 `gfx_*` 函式來繪製工廠測試 UI；協調快照生命週期（`gfx_snapshot_begin` → 完整重繪 → `gfx_snapshot_end`） |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **同儕模組** — 掛載 SD 卡（`/sdcard`），使快照檔案路徑（例如 `/sdcard/snap000.raw`）在呼叫 `gfx_snapshot_begin()` 之前即為有效 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **同儕模組** — 處理 GT911 電容式觸控、按鍵、編碼器與蜂鳴器；與 ST7796 螢幕重設共用 `TFT_RST` GPIO（GPIO 45） |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **工具** — `snap2png.py` 將本模組輸出的 `.raw` 快照轉換為 PNG 檔案 |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **平行實作** — BSP 在主 pendant 韌體中使用 `esp_lcd` 框架 + LVGL 驅動同一塊實體 ST7796 面板；本工廠模組則提供完全獨立且更簡單的驅動程式 |
| [`display_spi_drivers`](display_spi_drivers.md) | **正式產品對應版本** — `hardware/common/drivers/disp_st7796/st7796.c` 是 BSP 所使用的正式 ST7796 驅動程式；本模組中的 `st7796.c` 在不使用 `esp_lcd`／ESP3D-X 相依鏈的情況下，重新實作了相同的初始化序列 |

### 與其他工廠測試顯示模組的比較

在此儲存庫中，所有採用 SPI 的工廠測試顯示模組，其 `gfx.c` API 皆完全相同（函式名稱相同、`GFX_RGB565` 巨集相同、`COLOR_*` 常數相同、快照通訊協定相同）。只有底層硬體驅動檔案不同：

| 開發板模組 | 顯示驅動 IC | 介面 | 驅動檔案 |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *（本模組）* | ST7796 | SPI3、20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c`（僅寫入） |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB 並行 | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB 並行 | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB 並行 | `ek9716.c` |

字體字形尺寸會依開發板而異：本開發板使用 **11×21** 字體（比 `pibot_pendant_v1_0` 使用的 8×16 與 `esp32s3_8048s070c` 使用的 12×24 更寬），是針對 320 像素的直向寬度所調整。

---

## 關鍵設計決策

### 不依賴 `esp_lcd`

工廠測試程式必須維持精簡，且不得引入主韌體的元件樹。`st7796.c` 只使用純 ESP-IDF SPI 主機驅動程式（`driver/spi_master.h`）與標準 GPIO API——不使用 `esp_lcd`、`esp3d_log` 或 LVGL。

### 靜態行緩衝區避免堆積碎塊

`line_buf[SCREEN_WIDTH]` 在模組層級以靜態方式配置。所有填滿操作（`gfx_clear`、`gfx_fill_rect`、`gfx_hline`）都只預先填滿緩衝區一次，並在多次列輸出呼叫之間重複使用。這可避免在資源受限的環境中產生堆積碎塊，並省去重複的色彩／位元組交換計算。

### 以輪詢傳輸取代中斷驅動 SPI

全檔案皆使用 `spi_device_polling_transmit()`。工廠測試程式為單執行緒，無法從佇列／非同步 SPI 獲益——輪詢可避免短傳輸時的 FreeRTOS 任務額外開銷，並讓傳輸序列完全可預測。

### SPI 匯流排重新初始化保護

在呼叫 `spi_bus_initialize()` 之前一律先呼叫 `spi_bus_free(SPI3_HOST)`。這可處理常見情況：軟體重設進入工廠分區後，SPI3 仍殘留主韌體 `disp_st7796` 驅動程式所留下的狀態。

### 4096 位元組的 DMA 區塊

`st7796_flush()` 會將較大的像素資料分割為 4096 位元組的區塊。無論要寫入的像素區域為何，這樣都能維持在 SPI DMA 硬體傳輸大小的限制之內。

### 快照預填策略

快照檔案會在 `gfx_snapshot_begin()` 時預先填入 307,200 個位元組的零（黑色）。這樣可確保在擷取期間內任何未被明確重繪的螢幕區域都會呈現為黑色，而不會殘留過舊或未初始化的資料——由於沒有 RAM Framebuffer 可供複製，這點至關重要。

### 與觸控控制器共用 RST 引腳

GPIO 45 是 ST7796 面板與 GT911 觸控控制器共用的硬體重置線。`st7796_init()` 的切換動作（RST 低電位 → 高電位）會同時重置兩顆 IC。不會另外發出觸控重置訊號，這簡化了初始化程序，也與 `esp32_3248s035c`/`esp32_3248s035r` 開發板所採用的模式一致。
