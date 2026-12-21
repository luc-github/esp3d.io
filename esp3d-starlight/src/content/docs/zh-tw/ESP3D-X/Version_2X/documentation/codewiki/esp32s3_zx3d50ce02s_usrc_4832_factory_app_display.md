---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

ESP32-S3 ZX3D50CE02S USRC 4832 出廠應用程式的顯示子系統。此模組擁有出廠測試與韌體救援期間所使用的完整繪圖堆疊：一顆透過 8 位元 Intel 8080（i80）並列匯流排驅動的 ST7796 控制器，前方再由一套輕量軟體繪圖函式庫負責介面繪製。它是四個同級模組之一，這四個模組共同構成此電路板的完整出廠應用程式——關於會呼叫本層的救援／選單邏輯，請參見 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [架構](#2-架構)
3. [元件：ST7796 I80 驅動程式（`st7796_i80.c`）](#3-元件st7796-i80-驅動程式st7796_i80c)
4. [元件：GFX 繪圖函式庫（`gfx.c`）](#4-元件gfx-圖形函式庫gfxc)
5. [資料流](#5-資料流)
6. [快照子系統](#6-snapshot-子系統)
7. [組態參考](#7-設定參考)
8. [模組間相依性](#8-模組間相依性)
9. [與同級顯示模組的比較](#9-與同類顯示模組的比較)

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **電路板** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **顯示控制器** | ST7796 |
| **匯流排介面** | 8 位元 Intel 8080（i80）並列 |
| **解析度** | 480 × 320 px（橫向） |
| **色彩格式** | RGB565，BGR 元件順序 |
| **傳輸端序** | 大型端序（傳輸前先做位元組交換） |
| **來源檔案** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **共用硬體驅動程式** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### 設計理念

出廠應用程式不使用 LVGL。它改用一套極簡、自我contained 的繪圖堆疊，完全不進行動態配置，且 RAM 佔用極小：

- `gfx.c` 中的一個**靜態列緩衝區**（`line_buf[SCREEN_WIDTH]`）會重複用於每一列的寫入。
- `st7796_i80_flush()` 內部的一個**靜態暫存緩衝區**（`scratch[SCREEN_WIDTH]`）會在交給 DMA 之前保存已完成位元組交換的資料列。
- 一個**二元號誌（binary semaphore）**會將連續的非同步傳輸序列化，確保在 DMA 交易進行期間不會覆寫任一個緩衝區。

---

## 2. 架構

### 2.1 模組在出廠應用程式中的位置

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["工廠應用程式"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - menu, OTA, update logic)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ THIS MODULE ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c, encoder.c, touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py, flash_factory.py)"]
    end

    RECOVERY -->|"gfx_* 繪圖呼叫"| DISPLAY
    RECOVERY -->|"讀取事件"| INPUT
    FLASH -.->|"燒錄腳本"| RECOVERY
```

### 2.2 內部元件堆疊

```mermaid
graph TD
    GFX["gfx.c\n軟體圖形函式庫\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nI80 匯流排驅動程式封裝\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80（共用硬體元件）\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["ESP-IDF esp_lcd i80 匯流排\nesp_lcd_panel_draw_bitmap()"]

    PANEL["ST7796 面板（硬體）\n480 × 320 · BGR · 8-bit i80"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|"DMA / 平行寫入"| PANEL
    PANEL -.->|"傳輸完成 ISR"| I80
```

---

## 3. 元件：ST7796 I80 驅動程式（`st7796_i80.c`）

### 3.1 職責

| 關注點 | 解決方案 |
|---|---|
| 匯流排初始化 | 以 `hw_config.h` 中與開發板相關的引腳與時序常數，封裝 `disp_st7796_i80_configure()` |
| 非同步傳輸同步 | 二元號誌（binary semaphore）— 初始化時給出，每次進入 flush 時取得，由 ISR 歸還 |
| 位元組順序 | `gfx.c` 產生的是大端序（big-endian）RGB565；此驅動在交給 DMA 之前會先換回本機位元組序 |
| 面板控柄 | 於 `disp_st7796_i80_configure()` 之後取得一次，並快取於 `s_panel` |

### 3.2 狀態變數

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` 在 `st796_i80_init()` 成功執行後即為有效。`s_flush_done_sem` 是一個二值號誌（binary semaphore），會初始化為*給定*的狀態，因此第一次的 flush 永遠不會被阻塞。

### 3.3 公開 API

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

執行一次性初始化：

1. 建立二元號誌（binary semaphore）並預先釋放它。
2. 使用開發板的硬體常數填入 `disp_st7796_i80_config_t`：
   - **8 位元資料匯流排** — 引腳 `TFT_DATA_PIN_0 … TFT_DATA_PIN_7`；上方 8 個 `data_gpio_nums` 欄位以 `-1` 補齊。
   - **控制引腳** — `TFT_DC_PIN`、`TFT_WR_PIN`、`TFT_CS_PIN`、`TFT_RST_PIN`。
   - **時鐘** — `TFT_PCLK_FREQ_HZ`；`trans_queue_depth = 10`。
   - **面板** — BGR 元件順序、16 bpp、重設為低電位有效、橫向（landscape）方向。
   - `max_transfer_bytes = SCREEN_WIDTH * 2`（每次傳輸一個列）。
3. 呼叫 `disp_st7796_i80_configure()`，並將 `st7796_i80_flush_ready_cb` 作為完成時的中斷服務程式（ISR）傳入。
4. 透過 `disp_st7796_i80_get_panel_handle()` 取得面板控制代碼。

成功時回傳 `ESP_OK`；若號誌建立失敗則回傳 `ESP_ERR_NO_MEM`；若面板控制代碼為空則回傳 `ESP_FAIL`。

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

將一個矩形區域（實務上永遠只有一列）傳輸到面板：

1. **取得** `s_flush_done_sem`——會阻塞，直到前一次 DMA 完成為止。
2. **位元組交換**：將最多 `SCREEN_WIDTH` 個像素從 `data` 交換位元組後寫入靜態的 `scratch[]` 緩衝區：
   `scratch[i] = (v >> 8) | (v << 8)`——將大端序（big-endian）的 RGB565 轉換為本機位元組序。
3. 以 `scratch` 作為來源呼叫 `esp_lcd_panel_draw_bitmap()`。

`len` 是**像素數量**，不是位元組數量。為安全起见，會將其上限限制在 `SCREEN_WIDTH`。

### 3.4 ISR 回呼

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

由 i80 匯流排驅動程式在 DMA 傳輸完成時觸發。它會呼叫 `xSemaphoreGiveFromISR()`，並在較高優先權的工作被喚醒時發出 `portYIELD_FROM_ISR()`。為符合 ESP-IDF 對 ISR 擺放位置的要求，此函式被置於 IRAM（`IRAM_ATTR`）中。

### 3.5 號誌生命週期

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as 二元號誌

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()［已預先給出］

    Note over FLUSH,SEM: 第一次清空 - 立即進行
    FLUSH->>SEM: xSemaphoreTake()［可用 → 已取得］
    FLUSH->>FLUSH: 位元組互換至 scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: 第二次清空 - 等待 DMA
    FLUSH->>SEM: xSemaphoreTake()［封鎖直到 ISR 觸發］
    FLUSH->>FLUSH: 位元組互換至 scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. 元件:GFX 圖形函式庫(`gfx.c`)

### 4.1 職責

`gfx.c` 是提供給工廠應用程式其餘部分使用的唯一繪圖介面。它管理共用的列緩衝區、執行所有裁剪、在色彩填充層級處理位元組交換,並可選擇性地將每一次寫入同步鏡射到 SD 卡上的快照檔案。

### 4.2 內部狀態

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

所有儲存在 `line_buf` 以及每次呼叫所用的 `char_buf` 中的顏色值，在傳遞給 `gfx_flush()` 之前都已预先換序為 big-endian。

### 4.3 內部 flush 包裝函式

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

這是像素传递到硬體的**唯一途徑**：

- 一律會呼叫 `st7796_i80_flush()`。
- 若有定義 `ENABLE_SNAPSHOT`，則還會呼叫 `snap_write()`。

### 4.4 公開 API

所有顏色參數皆為**原生 RGB565** 值（呼叫端不需要進行位元組交換）。函式庫會在內部處理端序問題。

#### `gfx_init()`

```c
void gfx_init(void);
```

目前為空操作（no-op）。快照狀態依需求管理。提供此函式是為了與其他板子實作維持 API 對稱性。

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

使用 `color` 填滿整個顯示畫面。先將顏色進行一次位元組交換（byte-swap），用該值填滿 `line_buf`，然後將同一列資料傳送 `SCREEN_HEIGHT` 次。

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

使用內建的 8 × 16 點陣字型（`font8x16`）算繪單一字元：

1. 將 `c` 限制在可列印範圍 `[0x20, 0x7E]` 內；否則以 `'?'` 取代。
2. 透過 `font8x16_get_glyph(c)` 查詢字形（glyph）。
3. 使用已預先交換的 `fg_swap`/`bg_swap` 值，將每個位元展開為 `FONT_WIDTH × FONT_HEIGHT` 的區域像素緩衝區。
4. 將 `x1`/`y1` 裁剪至螢幕邊界，並在一次呼叫中輸出整個字形。

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

為每個字元呼叫 `gfx_draw_char()`，並將 `x` 往前推進 `FONT_WIDTH`。當 `x + FONT_WIDTH > SCREEN_WIDTH` 時停止。

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

繪製水平線。會裁剪至螢幕邊界，以交換後的顏色填滿 `line_buf[0..w-1]`，並將其作為單一列範圍輸出（flush）。

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

繪製垂直線。每個像素都是獨立的一次單像素 `gfx_flush()` 呼叫（每次迭代處理一個列）。

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

使用四個繪線呼叫繪製空心矩形：

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

填滿實心矩形。裁剪後，先填入 `line_buf[0..w-1]` 一次，再將其輸出 `h` 次（每列呼叫一次）。

### 4.5 繪圖呼叫流程

```mermaid
flowchart TD
    CALLER["Recovery / main.c\n(draw_header、draw_menu、draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["基本圖形函式\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["顏色位元組交換\nswapped = (color >> 8) | (color << 8)"]
        FILL["填入 line_buf 或 char_buf"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["將像素位元組交換後存入 scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["flush_ready_cb() 中斷服務常式\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n（僅限 ENABLE_SNAPSHOT）"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"transfer done"| ISR
```

---

## 5. 資料流

### 5.1 像素顏色在各層之間的流轉

每一層都會增加或移除一次位元組交換（byte-swap）。整體效果是 ST7796 收到的永遠是 native-endian 的 RGB565，且元素順序為 BGR。

```mermaid
flowchart LR
    A["Caller\nRGB565 native\ne.g. 0xF800 = red"]
    B["gfx.c\nByte-swap → big-endian\n0x00F8"]
    C["line_buf / char_buf\nbig-endian RGB565\nin SRAM"]
    D["st7796_i80_flush()\nByte-swap → native\n0xF800 in scratch[]"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → 8-bit i80 bus\nnative endian"]
    F["ST7796 panel\nBGR element order\nDisplayed correctly"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"以 data[] 傳遞"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **為什麼要雙重交換？** `gfx.c` 遵循本專案中所有其他開發板的 `gfx.c` 共同採用的大端序（big-endian）慣例（最初是為 SPI 面板所撰寫）。i80 驅動程式會在交接給 DMA 之前先把交換反轉回來。這樣就能讓繪圖層在所有開發板間保持一致，同時在傳輸層進行調整。

### 5.2 靜態緩衝區記憶體版面配置

```
SRAM: line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 bytes  (static in gfx.c)
SRAM: scratch[SCREEN_WIDTH]        480 × uint16_t = 960 bytes  (static local in st7796_i80_flush)

Total static RAM for render buffers: 1 920 bytes
No dynamic allocation anywhere in the render path.
```

---

## 6. Snapshot 子系統

以 `-DENABLE_SNAPSHOT` 編譯時,每個傳送到顯示器的像素也會同時寫入一個原始二進位檔案。工廠測試時會利用此功能,在沒有實體相機的情況下擷取畫面狀態。

### 6.1 檔案格式

```
Offset       Size      Type          Description
──────       ────      ──────────    ──────────────────────────────────────────
0            4 bytes   uint32_t LE   Width in pixels  (= SCREEN_WIDTH)
4            4 bytes   uint32_t LE   Height in pixels (= SCREEN_HEIGHT)
8            W×H×2     uint16_t[]    Raw RGB565, native endian, row-major,
                                     top-left origin
```

檔案總大小：`8 + 480 × 320 × 2 = 307 208 bytes`（≈ 300 KB）。

### 6.2 公開快照 API

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` 會先以零值填滿整個像素區域，因此任何未繪製的區域都會顯示為黑色，而非未初始化的資料。

### 6.3 內部的 `snap_write()`

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

當擷取功能作用中時，每一列都會由 `gfx_flush()` 呼叫。它會先Seek至每一列正確的檔案偏移位置，並在寫入之前，將傳入的 big-endian 像素反轉位元組順序（un-swap）回原生格式：

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 快照擷取時序

```mermaid
sequenceDiagram
    participant MAIN as main.c（復原模組）
    participant GFX  as gfx.c
    participant FILE as 快照檔案（SD 卡）
    participant HW   as ST7796 顯示器

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen()，寫入 8 位元組標頭
    GFX->>FILE: 以零填滿 307 200 位元組
    Note over GFX: s_snap_file != NULL

    loop 全螢幕重繪
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(row pixels)
        GFX->>FILE: snap_write(row pixels, un-swapped to native)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. 設定參考

所有硬體接腳常數與顯示幾何參數都定義在 `hw_config.h`（依開發板而異，不屬於本模組的一部分）。本模組所使用的符號如下：

| 符號 | 使用位置 | 意義 |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`、`st7796_i80.c` | 水平解析度（480） |
| `SCREEN_HEIGHT` | `gfx.c` | 垂直解析度（320） |
| `TFT_DC_PIN` | `st7796_i80_init()` | 資料／指令選擇 GPIO |
| `TFT_WR_PIN` | `st7796_i80_init()` | 寫入選通 GPIO |
| `TFT_CS_PIN` | `st7796_i80_init()` | 晶片選擇 GPIO |
| `TFT_RST_PIN` | `st7796_i80_init()` | 重設 GPIO |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | 8 位元平行資料匯流排 GPIO |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | i80 像素時脈頻率 |
| `FONT_WIDTH` | `gfx.c` | 字形寬度，單位為像素（8） |
| `FONT_HEIGHT` | `gfx.c` | 字形高度，單位為像素（16） |
| `FONT_BYTES_PER_ROW` | `gfx.c` | 每字形列的位元組數（8 寬字形為 1） |
| `ENABLE_SNAPSHOT` | `gfx.c`（選用） | 用於啟用 SD 快照擷取的編譯期旗標 |

---

## 8. 模組間相依性

### 8.1 相依性圖

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80（共用硬體元件）"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["字型資源"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["開發板設定"]
        HWCFG["hw_config.h\n引腳指派、解析度"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["出廠記錄"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"呼叫 gfx_* API"| GFX
    GFX -->|"呼叫 st7796_i80_flush()"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"ESP-IDF esp_lcd i80 匯流排"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 執行期介面總覽

| 呼叫端 | 函式 | 用途 |
|---|---|---|
| `main.c`（還原模組） | `gfx_init()` | 開機時的一次性初始化 |
| `main.c` | `gfx_clear()` | 狀態切換之間清空畫面 |
| `main.c` | `gfx_fill_rect()` | 背景區域、進度條 |
| `main.c` | `gfx_draw_string()` | 標籤、狀態文字 |
| `main.c` | `gfx_rect()` | 選單項目邊框 |
| `main.c` | `gfx_hline()` / `gfx_vline()` | 分隔線、指示器 |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | 工廠快照擷取 |
| `gfx.c` | `st7796_i80_init()` | 於主機板初始化期間呼叫一次 |
| `gfx.c` | `st7796_i80_flush()` | 逐列像素傳輸 |

---

## 9. 與同類顯示模組的比較

工廠應用的顯示層在本專案的所有主機板上都採用相同的雙檔案模式（`gfx.c` ＋ 面板驅動程式封裝層）。主機板實作的特色在於其 **8 位元 i80 並列匯流排** 與 **非同步號誌設計**，而此設計模式與 HMI43v3 板（16 位元 i80 RM68120 面板）相同。

| 模組 | 控制器 | 匯流排 | 驅動程式中的位元組交換 | 非同步號誌 | 備註 |
|---|---|---|---|---|---|
| **本模組**（zx3d50ce02s） | ST7796 | 8 位元 i80 | ✅ | ✅ 二值號誌 | 8 支資料接腳 ＋ 8 個填補的 `-1`；有使用 CS 接腳；BGR 順序 |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | 16 位元 i80 | ✅ | ✅（相同的 ISR 模式） | 16 位元匯流排；無 CS 接腳；RGB 順序 |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | 不適用 | 不適用 | SPI 傳輸為同步 |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | 不適用 | 不適用 | 相同控制器，SPI 路徑 |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | RGB 並列 | 不適用 | ✅ vsync 事件 | RGB 面板使用 vsync 回呼，而非傳輸完成 ISR |
| `esp32s3_4827s043c` | ILI9485 | RGB 並列 | 不適用 | ✅ vsync 事件 | 與 ST7262 主機板相同的 vsync 模式 |

### 匯流排類型比較

```mermaid
flowchart LR
    subgraph SPI["SPI boards\n(synchronous)"]
        direction TB
        S1["gfx.c"] -->|"blocking SPI write\n(returns when done)"| S2["LCD"]
    end
    subgraph I80["i80 boards - this module\n(async DMA)"]
        direction TB
        I1["gfx.c"] -->|"佇列 DMA 寫入"| I2["i80 ISR\n(semaphore give)"] -->|"下一次重新整理解除阻塞"| I3["LCD"]
    end
    subgraph RGB["RGB-parallel boards\n(async vsync)"]
        direction TB
        R1["gfx.c"] -->|"寫入顯示緩衝區"| R2["vsync DMA\n(event callback)"] --> R3["LCD"]
    end
```

如需支援此模組的共用硬體驅動程式，請參閱 [`display_drivers_i80`](display_drivers_i80.md) 模組文件。

---

*本模組屬於 `esp32s3_zx3d50ce02s_usrc_4832_factory_app` 群組的一員。相關子系統請參閱：*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — 按鍵、編碼器與觸控輸入*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — OTA 救援邏輯與選單系統*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — 出廠燒錄指令碼*
- *[`display_drivers_i80`](display_drivers_i80.md) — 共用的 ST7796 i80 與 RM68120 硬體驅動程式*
