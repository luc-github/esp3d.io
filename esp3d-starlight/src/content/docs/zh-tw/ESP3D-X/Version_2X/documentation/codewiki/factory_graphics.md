---
title: "Factory Graphics 模組"
---

# Factory Graphics 模組

`factory_graphics` 模組是一個極簡且獨立自足的 2D 圖形函式庫，僅供 **Factory Application** 使用。它提供原始的像素層級繪圖基元，直接寫入 LCD 控制器 — 完全繞過 LVGL 與主韌體的 UI 堆疊 — 因此非常適合開機前的工廠測試、韌體燒錄 UI，以及生產驗證過程中的快照擷取。

每塊支援的開發板都有各自版本的 `gfx.c`，負責將統一的公開 API 配接至該板子專屬的 LCD 驅動程式與字型大小。所有變體之間的 API 契約完全相同。

> **相關模組：**
> - [factory_app.md](factory_app.md) — 上層 Factory Application 的進入點與流程調度
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — 各板子專屬的 LCD 驅動程式 flush 函式，由 `gfx.c` 加以包裝
> - [factory_core.md](factory_core.md) — UI 層，會呼叫 `draw_*` 輔助函式並委派給本模組
> - [factory_tools.md](factory_app.md) — `snap2png.py` 工具，可將原始快照檔案轉換為 PNG 圖片

---

## 架構總覽

```mermaid
graph TD
    subgraph "工廠應用程式"
        MAIN["factory_core<br/>（main.c）<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["公開 API<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["gfx_flush() 包裝函式<br/>（內部）"]
        SNAP["快照子系統<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write()（內部）"]
        LINEBUF["靜態 line_buf[SCREEN_WIDTH]<br/>uint16_t - 無堆積配置"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>（SPI）"]
        ILI9341["ili9341_flush()<br/>（SPI）"]
        ILI9485["ili9485_flush()<br/>（RGB）"]
        ST7262["st7262_flush()<br/>（RGB 並行）"]
        RM68120["rm68120_flush()<br/>（I80）"]
        ST7796I80["st7796_i80_flush()<br/>（I80）"]
    end

    subgraph "Fonts (編譯時期、依開發板而異)"
        F8["font8x16<br/>（480x272 開發板）"]
        F11["font11x21<br/>（320x480 開發板）"]
        F12["font12x24<br/>（800x480 開發板）"]
    end

    subgraph "快照輸出"
        RAWFILE["原始 .snap 檔案<br/>位於 SD 卡<br/>（RGB565、列優先）"]
        SNAP2PNG["snap2png.py<br/>（factory_tools）"]
        PNG["PNG 預覽影像"]
    end

    MAIN -->|呼叫| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|開發板專屬| ST7796
    FLUSH -->|開發板專屬| ILI9341
    FLUSH -->|開發板專屬| ILI9485
    FLUSH -->|開發板專屬| ST7262
    FLUSH -->|開發板專屬| RM68120
    FLUSH -->|開發板專屬| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|字形查詢| F8
    API -->|字形查詢| F11
    API -->|字形查詢| F12
```

---

## 開發板變體矩陣

每塊開發板在 `boards/<board>/Factory/main/` 下都有自己的 `gfx.c`。各版本的實作在結構上完全相同；只有所匯入的 LCD 驅動程式標頭檔與字型標頭檔不同。

| 開發板 | LCD 驅動程式（flush 函式） | 匯流排 | 字型 | 螢幕尺寸 |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB 並行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB 並行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB 並行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB 並行 | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | 依開發板而定 | 依開發板而定 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | 依開發板而定 | 依開發板而定 |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | 依開發板而定 | 240 x 320 |

> **注意：** `SCREEN_WIDTH` 與 `SCREEN_HEIGHT` 定義在該開發板本地的 `hw_config.h` 中。`gfx.c` 絕不會寫死顯示尺寸——所有尺寸參考都透過這些巨集來取得。

---

## 元件關係

```mermaid
graph LR
    subgraph "每塊板子  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["LCD 驅動程式 .c/.h<br/>（st7796 / ili9341 / st7262 / ...）"]
        FONT["字型點陣圖 .c/.h<br/>（font11x21 / font8x16 / font12x24）"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>（factory_core）"]
    end

    GFX -->|包含| LCD
    GFX -->|包含| FONT
    GFX -->|包含| HW
    MAIN_C -->|"呼叫 gfx_*()"| GFX
    LCD -->|"SPI / RGB / I80 傳輸"| DISPLAY["實體 LCD"]
```

---

## 公開 API 參考

以下所有函式皆宣告於 `gfx.h`，且在各開發板變體中具有相同的簽名。

### 初始化

#### `void gfx_init(void)`

初始化圖形子系統。目前是空操作（no-op）的佔位實作——快照擷取會透過 `gfx_snapshot_begin()` 依需求開啟。必須在呼叫任何其他 `gfx_*` 函式之前先呼叫一次。

---

### 圖形基元繪製

所有顏色皆為 16 位元 **RGB565**，採用主端（原生）位元組順序。模組內部會在資料送往硬體之前，先為 SPI 顯示器處理位元組交換。

#### `void gfx_clear(uint16_t color)`

以單一顏色填滿整個螢幕。使用靜態的 `line_buf`，並逐列寫出，以避免配置large的堆疊空間。

| 參數 | 說明 |
|---|---|
| `color` | RGB565 填滿顏色（主端位元組順序） |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

在像素位置 `(x, y)` 繪製單一 ASCII 字元（0x20-0x7E）。非可列印字元會被取代為 `?`。字形會先繪入暫時的堆疊緩衝區（`FONT_WIDTH x FONT_HEIGHT` 像素），再以單一次 LCD 寫入呼叫輸出。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 字元格線的左上角，以像素為單位 |
| `c` | 要繪製的 ASCII 字元 |
| `fg` | 前景（墨水）顏色，RGB565 |
| `bg` | 背景顏色，RGB565 |

**裁切：** 超出右側或底部邊界的水準字元會被裁切至螢幕邊界。若 `x < 0` 或 `y < 0`，則完全跳過該字元。

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

透過對每個字元呼叫 `gfx_draw_char()` 來繪製以 null 結尾的字串，並讓 `x` 每個字元前進 `FONT_WIDTH`。到達螢幕右側邊緣時即停止，不會換行。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 第一個字元的基準位置，以像素為單位 |
| `str` | 以 null 結尾的 ASCII 字串 |
| `fg`、`bg` | 前景與背景顏色，RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

從 `(x, y)` 開始繪製寬度為 `w` 的水平線。以該顏色填滿 `line_buf`，並執行單一次 LCD 輸出。會裁切至螢幕邊界。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 起始位置 |
| `w` | 寬度（像素） |
| `color` | RGB565 線條顏色 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

從 `(x, y)` 開始繪製高度為 `h` 的垂直線。每一列執行一次單一像素的輸出。會裁切至螢幕邊界。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 起始位置 |
| `h` | 高度（像素） |
| `color` | RGB565 線條顏色 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

繪製空心矩形外框。內部由四次 `gfx_hline()` 與 `gfx_vline()` 呼叫組成：上邊、下邊、左邊、右邊。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 左上角 |
| `w`、`h` | 寬度與高度（像素） |
| `color` | RGB565 外框顏色 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

繪製實心填滿的矩形。以該顏色填滿 `line_buf` 一次，然後逐列輸出。會裁切至螢幕邊界。

| 參數 | 說明 |
|---|---|
| `x`、`y` | 左上角 |
| `w`、`h` | 寬度與高度（像素） |
| `color` | RGB565 填滿顏色 |

---

### 快照 API

快照子系統僅在建置時有定義 `ENABLE_SNAPSHOT` 的情況下才會編入。若未定義此巨集，`gfx_snapshot_begin()` 與 `gfx_snapshot_end()` 會回傳 `false`，且 `gfx_snapshot_is_capturing()` 會回傳 `false`——所有其他繪製函式仍正常運作。

#### `bool gfx_snapshot_begin(const char *filepath)`

在 `filepath` 開啟一個原始二進位檔案（必須是已掛載檔案系統上的路徑，通常為 SD 卡），並開始攔截所有 `gfx_flush()` 呼叫，以便在輸出至顯示器的同時將像素資料鏡射到檔案中。

檔案在開啟時會立即預先配置並清零，因此任何未明確重繪的區域會保持黑色，而不會含有雜亂資料。

| 參數 | 說明 |
|---|---|
| `filepath` | 輸出檔案的完整路徑，例如 `/sdcard/snap0001.snap` |

**傳回值：** 成功時為 `true`；若已有擷取作業進行中，或無法建立檔案（錯誤會透過 `ESP_LOGE` 記錄），則為 `false`。

**寫入的檔案格式：**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
> **呼叫者責任：** 在呼叫 `gfx_snapshot_begin()` 之後，呼叫者必須在呼叫 `gfx_snapshot_end()` 之前觸發一次完整的螢幕重繪。只有在該期間內執行的繪圖操作才會被擷取。

---

#### `bool gfx_snapshot_end(void)`

關閉快照檔案並停止像素攔截。

**傳回值：** 成功時傳回 `true`；若沒有任何擷取程序進行中則傳回 `false`。

---

#### `bool gfx_snapshot_is_capturing(void)`

若目前有快照檔案處於開啟狀態且正在擷取像素資料，則傳回 `true`。

---

## 資料流

### 一般繪圖路徑

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD 驅動程式（st7796 / st7262 / ...）
    participant HW as 實體顯示器

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop 逐字元
        GFX->>GFX: gfx_draw_char() - 在堆疊上建立 char_buf
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: SPI / RGB / I80 像素傳輸
    end
```

### 快照擷取路徑

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD 驅動程式
    participant FILE as SD 卡 .snap 檔案

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - 寫入 8 位元組標頭，預先填入零

    note over APP,FILE: 呼叫端觸發整屏重繪

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: 每列呼叫一次 gfx_flush()
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek 至該列偏移位置，fwrite 原生 RGB565

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: 每個字元呼叫一次 gfx_flush()
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek 至字元區域，fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: .snap 檔案於 SD 卡上完成
    note over FILE: factory_tools 的 snap2png.py 轉換為 PNG
```

### 色彩編碼流程

```mermaid
flowchart LR
    A["API 呼叫<br/>color = 原生 RGB565<br/>（主機位元組順序）"]
    B["SPI 傳輸線上的位元組交換<br/>swapped = (color >> 8) | (color << 8)"]
    C["儲存於 line_buf / char_buf"]
    D["gfx_flush() 傳至 LCD 驅動程式<br/>（SPI 傳輸線上為大端序）"]
    E["snap_write()<br/>反轉交換回原生格式<br/>native = (sw >> 8) | (sw << 8)"]
    F["寫入 .snap 檔案<br/>（原生 RGB565 LE）"]

    A --> B --> C --> D
    C --> E --> F
```

> **為什麼要兩次位元組交換？** SPI LCD 控制器在傳輸線上期望的是 big-endian 的 RGB565。算繪緩衝區存放的是已预先交換過、可直接供 LCD 驅動程式使用的資料。快照寫入器收到的正是這些已预先交換過的緩衝區，並在寫入磁碟前將交換反轉回來，產生原生的 little-endian RGB565，讓 `snap2png.py` 可以直接讀取，無需任何額外轉換。

---

## 內部設計備註

### 靜態行緩衝區

單一一個 `static uint16_t line_buf[SCREEN_WIDTH]` 由 `gfx_clear()`、`gfx_hline()` 與 `gfx_fill_rect()` 共用。這消除了熱算繪路徑上所有的堆積配置，並在資源受限的工廠應用程式環境中保證可預期的記憶體用量。

字元繪製路徑使用一個大小為 `FONT_WIDTH x FONT_HEIGHT` 像素的區域性**堆疊**緩衝區（font12x24 最多 288 位元組）。所有緩衝區都維持在 ESP32 工廠環境的安全配置上限之內。

### 不依賴 LVGL

`gfx.c` 對 LVGL 沒有任何依賴。這是刻意的設计：工廠應用程式在主應用程式之前啟動，不會初始化 LVGL 的排程器或任務，且只需要簡單、具確定性的像素輸出，以及極小的初始化開銷。關於主韌體 UI 系統的說明，請參見 [display_core.md](ui_core.md)。

### 裁剪

每個繪圖圖元在呼叫 `gfx_flush()` 之前都會驗證並裁剪座標。完全落在 `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` 之外的座標不會產生任何輸出，也不會造成程式崩潰。

### 快照位元組偏移計算

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

`fseek()` 在繪製區域內每更新一個列時會被呼叫一次。這種隨機存取的寫入模型讓單一的繪製呼叫（字元、矩形）只更新檔案中屬於自己的區域，而不需要在 RAM 中配置完整的 framebuffer。

### Snapshot 預先配置

`gfx_snapshot_begin()` 會以 512 位元組為單位的區塊寫入，將整個 `SCREEN_WIDTH x SCREEN_HEIGHT x 2` 像素區域寫入為零。這保證了即使呼叫端沒有重繪每一個像素，仍能產生完整且有效的影像，並避免未使用的螢幕區域殘留未定義的資料。

---

## 檔案位置

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## 依賴性摘要

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>公開 API 宣告"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["開發板 LCD 驅動程式標頭檔<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["字型標頭檔<br/>font11x21.h / font8x16.h / font12x24.h<br/>提供 font_get_glyph()"]
    GFX -->|"僅 ENABLE_SNAPSHOT"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - 供快照預先填入使用的 memset"]
```

| 標頭檔 / 函式庫 | 角色 |
|---|---|
| `gfx.h` | 公開 API 宣告（由 `main.c` 及其他呼叫端引入） |
| `hw_config.h` | 螢幕與字型尺寸巨集（各開發板專用數值） |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | LCD 驅動程式的 flush 函式宣告 |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | 字形點陣表與 `font*_get_glyph()` 查詢 |
| `<string.h>` | 用於快照檔案預先填值的 `memset()` |
| `<stdio.h>`、`<errno.h>` | 快照檔案 I/O（`fopen`、`fwrite`、`fseek`、`fclose`） |
| `esp_log.h` | `ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW` 快照狀態訊息 |
