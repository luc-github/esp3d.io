---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

PiBot Pendant V1.0 出廠應用的顯示子系統。它提供兩層堆疊——繪圖 API（`gfx.c`）位於精簡的 ILI9341 SPI 驅動程式（`ili9341.c`）之上——出廠應用使用它來算繪互動式選單 UI、進度指示器與診斷畫面。另可選擇啟用快照子系統（在定義 `ENABLE_SNAPSHOT` 時編入），它會將每個算繪完成的畫面同時輸出到 SD 卡上的一個原始檔，讓 `snap2png.py` 工具能據此產生出廠測試結果的 PNG 稽核紀錄。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [元件說明](#元件說明)
   - [gfx.c — 繪圖抽象層](#gfxc--繪圖抽象層)
   - [ili9341.c — ILI9341 SPI 顯示驅動程式](#ili9341c--ili9341-spi-顯示器驅動程式)
3. [API 參考](#api-參考)
   - [繪圖 API（gfx.h）](#繪圖-apigfxh)
   - [驅動程式 API（ili9341.h）](#驅動程式-apiili9341h)
4. [資料流](#資料流)
   - [一般算繪路徑](#正常繪製路徑)
   - [快照擷取路徑](#快照擷取路徑)
5. [快照檔案格式](#快照檔案格式)
6. [ILI9341 初始化順序](#ili9341-初始化序列)
7. [記憶體設計](#記憶體設計)
8. [硬體組態](#硬體組態)
9. [色彩編碼與位元組順序](#顏色編碼與位元組順序)
10. [模組關係](#模組之間的關係)

---

## 架構總覽

本模組是一套獨立自主的顯示堆疊，與主韌體中基於 LVGL 的 UI 系統相互隔離。它完全在出廠應用的單一任務內容中運作——不使用 LVGL、不使用 DMA 回呼、不使用 FreeRTOS 佇列。所有 SPI 傳輸都採用同步輪詢（`spi_device_polling_transmit`）。

```mermaid
graph TD
    subgraph Factory_App["工廠應用程式 (pibot_pendant_v1_0_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\n圖形抽象層\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["快照子系統\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nILI9341 SPI 驅動程式\n───────────────────────\nili9341_init / ili9341_flush\nili9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["硬體"]
        SPI["ESP-IDF SPI 主機\n(輪詢模式)"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["SD 卡\n(快照檔案)"]
    end

    MAIN -->|"gfx_* 呼叫"| GFX
    GFX -->|"gfx_flush() 包裝函式"| ILI
    GFX -.->|"snap_write()\n［若正在擷取］"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### 層級職責

| 層級 | 檔案 | 角色 |
|-------|------|------|
| **繪圖 API** | `gfx.c` | 像素層級圖元；位元組交換管理；快照分流 |
| **硬體驅動程式** | `ili9341.c` | SPI bus 設定；ILI9341 暫存器序列；分段傳輸 |
| **字型資料** | `font8x16.h` | 內嵌 8×16 點陣字型，透過 `font8x16_get_glyph()` 存取 |
| **引腳設定** | `hw_config.h` | `TFT_*` GPIO/SPI 巨集；`SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## 元件說明

### gfx.c — 繪圖抽象層

`gfx.c` 提供 out 廠應用 UI 繪製器所使用的完整繪圖語彙。其設計優先順序為：

- 繪製熱路徑上**零動態配置**——所有畫線、填滿與清除操作皆重複使用同一個 `static uint16_t line_buf[SCREEN_WIDTH]`。
- **一致的位元組交換**——每個顏色值在寫入 `line_buf` 或 `char_buf` 之前，都恰好一次地從主機位元序交換為 SPI 高位元在前（ILI9341 的傳輸格式）。
- **透明的快照分流**——單一內部的 `gfx_flush()` 封裝會同時呼叫 `ili9341_flush()` 與（於擷取時）`snap_write()`，因此任何繪製呼叫端都無需察知快照作業。

`gfx_init()` 刻意保持為空。在任何繪製呼叫之前，必須先透過 `ili9341_init()` 單獨初始化 ILI9341 驅動程式。

#### 快照子系統（`ENABLE_SNAPSHOT`）

於編譯時定義了 `ENABLE_SNAPSHOT` 之後，`gfx.c` 會增加一個以檔案為後端的 frame buffer 分流：

- `gfx_snapshot_begin(filepath)` 會開啟檔案、寫入 8 位元組的標頭，並先以零值（黑色）填滿像素區域。之後呼叫端應執行**全螢幕重繪**來填入檔案內容。
- 之後每次 `gfx_flush()` 呼叫都會透過 `snap_write()` 將其像素資料寫入已開啟的檔案，並將位元組從 SPI 高位元在前還原為原生 RGB565。
- `gfx_snapshot_end()` 關閉檔案。
- `snap_write()` 使用 `fseek` 將每一列定位到正確的檔案偏移（`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`），讓局部區域的更新能落在正確的列上，而無需完整的暫存緩衝區。

原始快照檔案由 [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) 的 `snap2png.py` 腳本離線處理，該腳本會讀取標頭中的尺寸，並將 RGB565 像素串流轉換為標準 PNG。

---

### ili9341.c — ILI9341 SPI 顯示器驅動程式

`ili9341.c` 是針對 ILI9341 TFT 控制器的極簡 SPI 驅動程式，僅供出廠應用使用。它不使用 [`display_spi_drivers`](display_drivers_spi.md) 中的共用硬體驅動程式；而是提供精簡且自我完整的實作，以符合出廠環境（無 LVGL、無 ESP LCD 面板 API 抽象層）。

**主要設計選擇：**

- 使用 `spi_device_polling_transmit`——同步傳輸、不依賴 DMA 回呼，在非 RTOS 敏感的單一任務環境中延遲可預期。
- 在 `spi_bus_initialize()` 之前先呼叫 `spi_bus_free()`，以處理上一版韌體軟體重置後 SPI2 週邊仍殘留狀態的情況。
- 像素資料以 **4096 位元組為單位分段**傳送，以符合 SPI DMA 傳輸大小的限制。
- 在 `ili9341_init()` 期間保持背光關閉（`gpio_set_level(TFT_LED, 0)`），避免使用者看到不完整的初始化畫面；之後由呼叫端以 `ili9341_backlight(true)` 開啟。
- 反轉顯示（`0x21`）預設為啟用，因為多數 ILI9341 面板需要它才能正確呈現顏色。原始碼中的註解可指引遇到顏色反轉的硬體移植者。
- DC（資料／指令）GPIO 由 `lcd_cmd()`（DC=0）與 `lcd_data()`（DC=1）在每次 SPI 傳輸前直接驅動。

---

## API 參考

### 繪圖 API（gfx.h）

所有座標皆為相對於左上角 `(0, 0)` 的像素值。所有函式都會靜默裁剪至螢幕邊界——沒有任何呼叫會造成超出範圍的 SPI 傳輸。

| 函式 | 簽名 | 說明 |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | 佔位用；目前是空操作。繪製前需另行呼叫 `ili9341_init()`。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 以單色 RGB565 填滿整個螢幕。使用 `line_buf` 逐列繪製。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 在 `(x, y)` 以前景與背景顏色繪製單一 8×16 字元。不可列印的字元會以 `?` 取代。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 由左至右繪製以 null 結尾的字串。若下一個字元會超出 `SCREEN_WIDTH` 則停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 從 `(x, y)` 開始繪製寬度為 `w` 的水平線。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 從 `(x, y)` 開始繪製高度為 `h` 的垂直線。每次 flush 呼叫傳送一個像素。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 以四次畫線呼叫繪製空心矩形外框。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 使用 `line_buf` 逐列繪製實心填滿的矩形。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *（需要 `ENABLE_SNAPSHOT`）* 開啟原始擷取檔案。若已在擷取中或無法建立檔案，則回傳 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *（需要 `ENABLE_SNAPSHOT`）* 關閉擷取檔案。若目前未在擷取中，則回傳 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *（需要 `ENABLE_SNAPSHOT`）* 若目前有已開啟的快照檔案，則回傳 `true`。 |

### 驅動程式 API（ili9341.h）

| 函式 | 簽名 | 說明 |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | 設定 GPIO 引腳、初始化 SPI bus 與裝置，並執行 ILI9341 啟動序列。成功時回傳 `ESP_OK`。 |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | 啟用（`true`）或關閉（`false`）TFT 背光 GPIO。 |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 設定欄／列位址視窗，並以 4096 位元組為單位分段傳送 `len` 個 RGB565 像素。資料必須已是 SPI 高位元在前之位元組順序。 |

靜態函式 `lcd_cmd()`、`lcd_data()` 與 `lcd_data_byte()` 為 `ili9341.c` 內部使用，不屬於公開介面。

---

## 資料流

### 正常繪製路徑

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop 每一列
        G->>G: 將顏色位元組交換後寫入 line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - 欄位址
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - 列位址
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - 記憶體寫入
        loop 每塊 4096 位元組
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### 快照擷取路徑

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as SD 卡檔案

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → 寫入 8 位元組標頭 → 預先填入零（黑色）
    G-->>M: true

    note over M: 全螢幕重繪開始

    loop 每次繪圖呼叫
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - 顯示器已更新
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek 到資料列偏移 → 反接位元組 → fwrite 像素
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: 原始檔案已可供 snap2png.py 使用
```

---

## 快照檔案格式

由 `gfx_snapshot_begin` / `gfx_snapshot_end` 產出的原始快照檔案，其二進位位元組配置如下：

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (e.g. 240)
4        4        uint32 LE     Screen height (e.g. 320)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**檔案總大小**（240×320 顯示器）：`8 + 240 × 320 × 2 = 153,608 bytes`

`snap_write()` 函式會復原 `gfx.c` 繪圖函式在寫入檔案前所套用的 SPI 高位元在前（big-endian）位元組交換，因此儲存的數值是原生位元序（native-endian）的 RGB565，可供標準影像工具直接讀取。

[`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) 的 `snap2png.py` 腳本會讀取此格式，並輸出標準的 PNG 檔案。

---

## ILI9341 初始化序列

`ili9341_init()` 會先設定 GPIO 與 SPI，再執行 ILI9341 的啟動暫存器序列：

```mermaid
flowchart TD
    A["GPIO 設定\nDC 引腳 + LED 引腳設為 OUTPUT\n初始化期間背光關閉"] --> B
    B["spi_bus_free(TFT_HOST)\n清除舊韌體殘留的 SPI 狀態"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ,CS = TFT_CS"] --> E
    E["CMD 0x01 - 軟體重置\n⏱ 延遲 150 ms"] --> F
    F["CMD 0x11 - 脫離睡眠\n⏱ 延遲 120 ms"] --> G
    G["CMD 0x3A + 0x55\n像素格式 = 16 位元 RGB565"] --> H
    H["CMD 0x21 - 顯示反相開啟\n多數 ILI9341 面板需要此設定才能正確顯示顏色\n若顏色看起來是反相的,請變更為 0x20"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\n記憶體存取控制 - 設定顯示方向"] --> J
    J["CMD 0x29 - 開啟顯示\n⏱ 延遲 50 ms"] --> K
    K["初始化完成\n呼叫端執行 ili9341_backlight(true)"]
```

**旋轉對應表（透過 `SCREEN_ROTATION` 設定 MADCTL 位元組）：**

| `SCREEN_ROTATION` | MADCTL | 方向 |
|:-----------------:|--------|-------------|
| 0 | `0x28` | 橫向 |
| 1 | `0x48` | 直向 |
| 2 | `0xE8` | 橫向反轉 |
| 3 | `0x88` | 直向反轉 |

---

## 記憶體設計

此模組設計為可在出廠應用程式受限的 DRAM 預算內運作（沒有 WiFi 堆疊、沒有藍牙，但仍是資源有限的 ESP32）。

```mermaid
graph LR
    subgraph Static_BSS["Static / BSS - 零 heap 成本"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 bytes\n在所有繪圖呼叫間重複使用"]
        SF["s_snap_file  FILE*\n僅限 ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Stack - 每次呼叫時配置，返回時釋放"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 bytes\n僅 gfx_draw_char 使用"]
        TX["spi_transaction_t  約 32 bytes\nili9341_flush 的內部迴圈"]
    end
```

**Key constraints respected:**

- 任何繪圖路徑中都不使用 `malloc()` / `new`。
- `char_buf`（256 bytes）是單次呼叫中最大的堆疊配置；它在專案記憶體指引所定義的 512-byte 安全上限之內。
- `line_buf` 是模組層級的靜態變數——同一個緩衝區會供每一次填滿或清除動作的每一列重複使用，因而同時消除了配置額外開銷與碎片化風險。
- `snap_write()` 在緊密的逐像素迴圈中使用 `fseek`/`fwrite`，中間沒有堆積緩衝區；I/O 效率由 SD 卡本身的內部緩衝機制處理。

---

## 硬體組態

所有引腳指派與顯示器幾何參數都在編譯時期由 `hw_config.h` 解析決定。出廠應用程式不支援執行階段重新組態。

| 巨集 | 用途 |
|-------|---------|
| `TFT_HOST` | ESP32 SPI 主機（`SPI2_HOST` / `SPI3_HOST`） |
| `TFT_MOSI` | GPIO：SPI Master-Out（輸出資料至顯示器） |
| `TFT_MISO` | GPIO：SPI Master-In（通常為 `-1`；顯示器為唯寫） |
| `TFT_CLK` | GPIO：SPI 時脈 |
| `TFT_CS` | GPIO：晶片選取（低電位有效） |
| `TFT_DC` | GPIO：資料／命令選擇（low = command，high = data） |
| `TFT_LED` | GPIO：背光致能 |
| `TFT_SPI_FREQ_HZ` | SPI 時脈頻率（Hz） |
| `SCREEN_WIDTH` | 顯示器寬度（像素，例如 240） |
| `SCREEN_HEIGHT` | 顯示器高度（像素，例如 320） |
| `SCREEN_ROTATION` | 旋轉索引 0–3（請參閱上方的旋轉對應表） |
| `FONT_WIDTH` | 字元儲存格寬度（像素，8） |
| `FONT_HEIGHT` | 字元儲存格高度（像素，16） |
| `FONT_BYTES_PER_ROW` | `font8x16` 點陣圖中每一列 glyph 的位元組數 |

完整的硬體電路圖與引腳對應，請參閱 [PiBot CNC Pendant Hardware Documentation](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)。

---

## 顏色編碼與位元組順序

在閱讀或修改繪圖程式碼時，了解位元組交換（byte-swap）管線相當重要：

```mermaid
flowchart LR
    APP["應用程式顏色\nRGB565 主機位元組序\n例如 0xF800 = 紅色"]
    -->|"(c >> 8) | (c << 8)\n在 gfx.c 中進行位元組交換"| BUF
    BUF["SPI 緩衝區 / line_buf\nRGB565 高位元組在前\n例如 0x00F8 = 線上的紅色"]
    -->|"ili9341_flush()\nMOSI 資料線"| PANEL
    PANEL["ILI9341 面板\n正確解碼 RGB565\n顯示紅色像素"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\n反位元組交換"| FILE
    FILE["原始快照檔案\nRGB565 原生位元組序\n可供 snap2png.py 使用"]
```

- **每種顏色在 `gfx.c` 內部都只會被位元組交換一次**，之後才會進入 `line_buf` 或 `char_buf`。
- `ili9341_flush()` 收到的是已交換過的資料，並會原封不動地透過 SPI 傳送出去。
- `snap_write()` 會從 `gfx_flush()` 接收已交換的資料，在寫入檔案之前先**還原交換**，恢復成原生位元序的 RGB565，以便離線處理工具使用。

---

## 模組之間的關係

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n（此模組）"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"gfx_* 繪圖函式"| DISP
    DISP -.->|"快照 .raw 檔案\n（ENABLE_SNAPSHOT）"| STORAGE
    TOOLS -.->|"snap2png.py 讀取\n原始快照檔案"| STORAGE
    INPUT -->|"按鈕/觸控事件\n觸發 UI 重新繪製"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\n啟動 factory app"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\n共用 ILI9341 驅動程式\n供主韌體使用"]
    end

    DISP -.->|"平行實作\n僅供 factory app 使用，不使用 LVGL"| SHARED_ILI
```

**Relationship summary:**

| Related Module | Relationship |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | 主要消費者 — `main.c` 中所有 `draw_*` 函式都會呼叫本模組的 `gfx_*` API |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | 同層模組 — 按鍵／觸控／編碼器事件會透過 `main.c` 觸發顯示重新繪製 |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | 快照輸出目的地 — 在呼叫 `gfx_snapshot_begin()` 之前，必須先透過 `sdcard_mount()` 掛載 SD 卡 |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | 離線消費者 — `snap2png.py` 會將本模組產生的原始 `.raw` 檔案轉換為 PNG 圖片 |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | 啟動會初始化此顯示子系統的量產版（factory）應用程式 |
| [`display_spi_drivers`](display_drivers_spi.md) | 平行實作 — 主韌體使用共用的 ESP LCD panel-API ILI9341 驅動程式；量產版應用程式則使用自己精簡的版本，不依賴 LVGL |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | BSP 層，在主韌體中以 LVGL 驅動相同的實體顯示器 — 不同的程式碼路徑，相同的硬體 |

> **重要：**本模組**僅屬於量產版韌體（factory firmware）**。它**不會被連結**到主要的 pendant 韌體中。主韌體的顯示堆疊使用 LVGL，並透過 [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) 板級支援套件，搭配 [`display_spi_drivers`](display_drivers_spi.md) 面板驅動程式。關於量產版與主韌體之間完整的顯示驅動程式架構比較，請參閱 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。
