---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

**ESP32-S3 HMI43V3** 開發板工廠測試應用程式的顯示子系統。它提供一個輕量、不需 framebuffer 的圖形 API（`gfx.c`），以及一個套用在共用 RM68120 i80 並行 LCD 驅動程式（`rm68120.c`）之上的開發板專用薄封裝層。

本模組是構成 [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) 的五個子系統之一：

| 同層模組 | 角色 |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | 選單邏輯、OTA 操作，以及所有 `gfx_*` 函式的呼叫端 |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | 按鍵、編碼器、觸控、蜂鳴器 |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | SD 卡掛載／卸載（快照檔案會輸出到此處） |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | 主機端工具，包含用於快照轉換的 `snap2png.py` |

---

## 架構

### 模組在工廠測試應用程式中的位置

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\n圖形抽象層"]
        RM["rm68120.c\n驅動程式封裝"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\n共用 RM68120 元件"]:::external
    PANEL["RM68120 LCD 面板\n(480×272 - i80 16 位元)"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["SD 卡\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### 內部元件架構

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - 公開繪圖 API"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitives\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Text Rendering\ngfx_draw_char\ngfx_draw_string\nfont12x24 bitmap"]
        SNAP["Snapshot Subsystem\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy to RM68120 + snapshot file"]
    end

    subgraph RM_LAYER["rm68120.c - 顯示驅動程式包裝層"]
        direction TB
        RM_INIT["rm68120_init()\nConfigures i80 bus, semaphore"]
        RM_FLUSH["rm68120_flush()\nByte-swap + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - gives semaphore"]
        SEM["Binary Semaphore\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## 硬體介面 — i80（Intel 8080）並列匯流排

HMI43V3 主機板透過 **Intel 8080（i80）16 位元並列匯流排**來驅動其 LCD，這在架構上與其他主機板所使用的 SPI 螢幕（例如 pibot 手把上的 ILI9341）以及 8048s／8048_touch 系列所使用的 RGB 並列面板都不相同。

| 屬性 | 數值 |
|---|---|
| 控制器 | Raydium RM68120 |
| 匯流排類型 | Intel 8080（i80）— 16 位元寬 |
| 傳輸模式 | 非同步／DMA 佇列 |
| 像素格式 | RGB565（16 bpp） |
| 方向 | 橫向（`DISP_RM68120_ORIENTATION_LANDSCAPE`） |
| 解析度 | `SCREEN_WIDTH` × `SCREEN_HEIGHT`（來自 `hw_config.h`） |
| 時脈 | `TFT_PCLK_FREQ_HZ`（來自 `hw_config.h`） |
| CS 引腳 | `TFT_CS_PIN` |
| DC 引腳 | `TFT_DC_PIN` |
| WR 引腳 | `TFT_WR_PIN` |
| RST 引腳 | `TFT_RST_PIN` |
| 資料引腳 | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15`（16 條線） |

### 為何非同步傳輸需要號誌（semaphore）

與 SPI（會封鎖直到傳輸完成）不同，i80 的 DMA 傳輸是**丟出去就不管（fire-and-forget）**的 —— CPU 會立即返回，而完成中斷則在稍後才觸發。如果在第一次傳輸完成之前就發出第二次 flush，DMA 可能仍在讀取暫存緩衝區時，該緩衝區就被覆寫了。

驅動程式以**二值號誌**（`s_flush_done_sem`）來解決這個問題：

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd (DMA)
    participant ISR as i80 ISR

    Note over RM: 初始化：號誌已預先給出（可用）

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N)
    RM->>RM: xSemaphoreTake()－第一次呼叫立即通過
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: 返回（DMA 已排入佇列）

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N+1)
    RM->>RM: xSemaphoreTake()－阻塞直到 DMA 完成

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: 解除阻塞，寫入暫存緩衝區
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### 位元組順序慣例

所有開發板都共用相同的 `gfx.c` 結構，且依慣例 `gfx.c` 一律輸出**大端序（big-endian）RGB565**（網路／SPI 順序）。RM68120 的 i80 匯流排需要**原生（小端序）RGB565**。`rm68120_flush()` 會先將每個位元組交換後寫入本端的暫存緩衝區，再呼叫 `esp_lcd_panel_draw_bitmap()`：

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

這讓 `gfx.c` 能在各開發板系列之間保持可移植性，同時將與硬體相關的修正隔離在驅動程式封裝層中。

---

## 元件參考

### `gfx.c` — 圖形抽象層

`gfx.c` 持有靜態行緩衝區（`line_buf[SCREEN_WIDTH]`），並提供完整的公開繪圖介面。它沒有任何堆積配置；所有繪圖皆逐行進行。

#### 公開 API

| 函式 | 簽名 | 說明 |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | 空操作的佔位函式。快照為按需啟用；顯示器初始化由 `rm68120_init()` 完成。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 以 `color` 填滿整個螢幕。透過 `line_buf` 一次傳送一個列。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 使用內建的 12×24 像素 `font12x24` 點矩陣圖形繪製單一字元。不在 `0x20–0x7E` 範圍內的字元會被取代為 `'?'`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 由左至右繪製以 null 結尾的字串。遇到螢幕右邊緣即停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 水平線。會裁剪至螢幕邊界。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 垂直線。會裁剪至螢幕邊界。每次 flush 呼叫傳送一個像素。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 空心矩形（四條線）。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 實心填滿矩形。會裁剪至螢幕邊界。透過 `line_buf` 一次傳送一個列。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | 開啟原始檔案並寫入 8 位元組的標頭。若已有擷取進行中或無法建立檔案，則回傳 `false`。僅在定義了 `ENABLE_SNAPSHOT` 時才編譯。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | 關閉快照檔案。若沒有任何擷取進行中，則回傳 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | 當快照檔案開啟時回傳 `true`。 |

#### 內部函式

| 函式 | 說明 |
|---|---|
| `static gfx_flush()` | 薄封裝代理：呼叫 `rm68120_flush()`，然後在定義了 `ENABLE_SNAPSHOT` 且有擷取進行中時，有條件地呼叫 `snap_write()`。 |
| `static snap_write()` | 在快照檔案中尋找邊界矩形對應的正確偏移位置並寫入像素。會為檔案執行反向位元組交換（big-endian → 原生）。 |

#### 色彩編碼流程

所有公開 API 函式都以**原生 RGB565**（主機端序）接收顏色。`gfx.c` 在寫入 `line_buf` 或字元點矩陣緩衝區之前、以及呼叫 `gfx_flush()` 之前，會先套用 big-endian 位元組交換。

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

---

### `rm68120.c` — 顯示驅動程式包裝層

這是共用元件 `hardware/drivers_video_i80/disp_rm68120`（請參閱 [display_i80_drivers](display_i80_drivers.md)）之上的一層薄包裝。它不會重新實作面板通訊協定，只提供初始化的黏合程式碼、號誌機（semaphore），以及暫存緩衝區的位元組交換。

#### 函式

| 函式 | 簽章 | 說明 |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | 建立輸出（flush）號誌機（預先設為已給出狀態）、使用 `disp_rm68120_configure()` 設定 i80 匯流排，並儲存面板控制代碼。 |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 取得號誌機（若先前的 DMA 仍在進行中則會阻塞）、將位元組交換後寫入靜態的 `scratch[SCREEN_WIDTH]` 緩衝區，並呼叫 `esp_lcd_panel_draw_bitmap()`。`len` 是**像素數量**，而非位元組數量。 |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | 由 i80 匯流排驅動程式在傳輸完成時呼叫的 ISR 內容回呼函式。它會釋放號誌機，並在較高優先權的工作被解除阻塞時讓出控制權。 |

#### 初始化設定

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

回呼函式 `rm68120_flush_ready_cb` 會以 `user_ctx` 的身分傳遞給 `disp_rm68120_configure()`，而該函式會透過共用驅動程式的 `disp_rm68120_notify_flush_ready()`，將其註冊到 i80 面板 IO 的 `on_color_trans_done` 事件上。

---

## 快照系統

快照功能會在出廠測試期間，將全螢幕的原始影像擷取到 SD 卡。此功能為**編譯時期選擇性啟用**，需透過 `ENABLE_SNAPSHOT` 開啟。

### 擷取流程

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 已按下\nsnapshot_check() 偵測到邊緣"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\n找出第一個未使用的 snapXXX.raw"]
    BEGIN["gfx_snapshot_begin(filepath)\n開啟檔案,寫入 8 位元組標頭\n以黑色預先填滿(512 位元組區塊)"]
    REDRAW["全螢幕重繪\ndraw_menu() 或 draw_flashing_screen()\n所有 gfx_* 呼叫現在都採雙重寫入"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[主機] snap2png.py snapXXX.raw\n轉換為 PNG 以供視覺驗證"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### 原始檔案格式

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

檔案總大小為 `8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` 位元組。

### snap_write() 像素對應

對於擷取期間所攷截到的每一次 flush 呼叫，`snap_write()` 會計算邊界矩形中每一列在檔案內的目標偏移量：

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

由於 `gfx.c` 在繪圖緩衝區中以大端序儲存像素，`snap_write()` 會在 `fwrite()` 之前先換算回本機位元序：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### BSP 與 Factory App Snapshot 比較

主韌體 BSP（`board_init.c`）在 `lvgl_flush_cb()` 內部實作了自身的快照機制。這兩套系統是彼此獨立的：

| 屬性 | Factory App Snapshot | BSP / LVGL Snapshot |
|---|---|---|
| 位置 | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| 掛載點 | 靜態 `gfx_flush()` 代理 | `lvgl_flush_cb()` 中位於 `draw_bitmap` 之前 |
| 觸發方式 | 按下 `GPIO_NUM_0` | UI 層 / `esp3d_snapshot_*` API |
| 同步 | 不需要（單一任務） | 互斥鎖（`g_snapshot.mutex`） |
| 檔案格式 | `width(4) + height(4) + raw RGB565` | 原始像素串流（無標頭） |

---

## 資料流程圖

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["位元組交換\n原生序轉為大端序"]
        FLUSH_PROXY["gfx_flush()\n代理函式"]
        SNAP_WRITE["snap_write()\n（若正在擷取）"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n（DMA 忙碌時阻塞）"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["位元組交換\n大端序轉為原生序"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["SD 卡\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "若為 ENABLE_SNAPSHOT\n且正在擷取" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "DMA 完成中斷" --> SEM_GIVE
```

---

## 相依性

### 編譯時期相依性

| 相依性 | 路徑 | 用途 |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | 公開的 GFX API 標頭檔 |
| `rm68120.h` | `Factory/main/rm68120.h` | RM68120 封裝 API 標頭檔 |
| `font12x24.h` | `Factory/main/font12x24.h` | 內嵌的 12×24 像素點陣字型 |
| `hw_config.h` | `Factory/main/hw_config.h` | 引腳定義、`SCREEN_WIDTH`、`SCREEN_HEIGHT`、`TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | 共用的 i80 驅動程式元件（請參閱 [display_i80_drivers](display_i80_drivers.md)） |
| `factory_log.h` | `Factory/main/factory_log.h` | `FACTORY_LOGD` 巨集（消除 SD 堆疊的雜訊） |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`、`xSemaphoreTake`、`xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`、`esp_lcd_panel_draw_bitmap` |

### 執行時期相依圖

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n（共用硬體元件）"]
    FREERTOS["FreeRTOS\n二值號誌"]
    ESP_LCD["esp_lcd\n面板繪製點陣圖"]
    SD_CARD["SD 卡\n（可選，僅供快照）"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## 與 BSP 的關係

BSP（[esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)）與 out 出廠應用的顯示功能共用相同的底層 `disp_rm68120` 硬體元件。兩者**絕不會同時作用**——出廠應用是獨立於主韌體運作的。它們的 `i80_flush_ready_cb` / `rm68120_flush_ready_cb` 模式遵循相同的號誌（semaphore）紀律，原因也相同（非同步 DMA 的顺序）。

```mermaid
graph TB
    subgraph FACTORY["工廠應用程式（此模組）"]
        FA_GFX["gfx.c\n簡單像素 API"]
        FA_RM["rm68120.c\n封裝層＋號誌"]
    end

    subgraph BSP["開發板 BSP（主韌體）"]
        BSP_LVGL["lvgl_flush_cb()\nLVGL 局部渲染"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\n共用元件"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"表示 LVGL 刷新已完成"| BSP_LVGL

    PANEL["RM68120 LCD 面板"]
    SHARED --> PANEL
```

---

## 與其他開發板顯示模組的比較

出廠應用程式（factory app）的顯示子系統在每個支援的開發板上都以平行的結構存在。此開發板是該系列中兩款使用 i80 並列匯流排的開發板之一：

| 開發板 | 模組 | 控制器 | 匯流排類型 | 驅動程式檔案 |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 16-bit** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (display) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (display) | ST7262 | RGB 並列 | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | RGB 並列 | — |

所有開發板共用相同的 `gfx.c` API 介面，以及相同的 `snap_write()`／快照檔案格式。只有顯示驅動程式檔案與匯流排介面不同。

---

## 關鍵設計決策

1. **無幀緩衝區（framebuffer）**：繪圖採即時、逐行的方式，透過 `line_buf[SCREEN_WIDTH]` 完成。在 DRAM 受限的 ESP32-S3 上，這能將 RAM 用量降到最低，代價是不保留場景狀態。

2. **gfx.c 中的大端序（big-endian）慣例**：由於 `gfx.c` 一律以 big-endian 寫入，該檔案可在 SPI 與 i80 開發板之間移植。每個驅動程式封裝層負責其匯流排所需的位元組交換。

3. **初始化時預先給出號誌（semaphore）**：第一次呼叫 `rm68120_flush()` 一定能順利執行而不被阻塞。後續的呼叫會等待進行中的 DMA，而不是再多增加一個幀的延遲。

4. **ISR 回呼函式加上 `IRAM_ATTR`**：`rm68120_flush_ready_cb()` 由 i80 匯流排的 ISR 執行，必須常駐於 IRAM，以避免在讀取快閃記憶體時因快取未命中而停頓。

5. **`snap_write()` 使用 seek 而非附加寫入**：快照檔案在 `gfx_snapshot_begin()` 時會先以黑色填滿，因此部分擷取（例如應用程式在繪製中途當掉）會產生含黑色區域的有效檔案，而不是被截斷的檔案。

---

## 相關文件

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — 上層出廠應用程式
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — 選單邏輯以及所有 `gfx_*` 的呼叫端
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — 開發板支援套件（LVGL + 相同的 RM68120 驅動程式）
- [display_i80_drivers](display_i80_drivers.md) — 共用的 RM68120 與 ST7796-i80 硬體元件
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — SD 卡（快照檔案的存放位置）
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — 用於快照轉換的 `snap2png.py` 主機端工具
- `docs/architecture/display_drivers.md` — 顯示驅動程式架構總覽（SPI vs RGB-parallel vs i80）
- `docs/Factory/` — 出廠應用程式總覽與燒錄程序
