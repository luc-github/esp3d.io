---
title: "factory_snapshot"
---

# factory_snapshot

## 簡介

`factory_snapshot` 模組提供一個內建於工廠還原程式（factory recovery app）中的**開發者除錯工具**。當編譯期旗標 `ENABLE_SNAPSHOT` 被設定時，在還原過程中的任何時刻按下 **BOOT 按鈕（GPIO0）**，都會擷取目前螢幕的全解析度畫面，並以原始 RGB565 檔案的形式儲存到 SD 卡上。

此機制對工廠程式的其他部分是透明的：它掛入既有的 GFX 圖形層，而非直接讀取 frame-buffer。當擷取被觸發時，模組會執行一次**全螢幕重繪** — 所有 `gfx_*` 繪圖呼叫會同時繪製螢幕，並將像素寫入已開啟的 snapshot 檔案。如此可確保輸出像素完全一致、沒有缺漏的影像，而不需要第二個 frame-buffer 或 DMA 回讀能力。

此模組純粹是工廠／開發用工具。它不存在於主韌體中，且只要不定義 `ENABLE_SNAPSHOT`，就不會被編進正式出貨的工廠韌體裡。

---

## 架構總覽

```mermaid
graph TD
    subgraph factory_app["工廠應用程式（main.c - 各開發板）"]
        A[app_main] --> B[主迴圈]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|燒錄期間| SC2[snapshot_check\ncalled after each %]
    end

    subgraph snapshot_module["factory_snapshot 模組"]
        SC --> SC_POLL{GPIO0 為低電位？}
        SC_POLL -->|否| SC_RET[立即返回]
        SC_POLL -->|是 - 去抖動 50 ms| ST[snapshot_take]
        ST --> SN[snap_find_next_number\n僅第一次呼叫]
        SN -->|偵測 snap000..999.raw| SD1[(SD 卡)]
        ST --> GB[gfx_snapshot_begin\n開啟檔案 + 寫入標頭]
        GB --> RD{s_snap_in_flash?}
        RD -->|否| DM[draw_menu]
        RD -->|是| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\n關閉檔案]
        GE --> INC[s_snapshot_count++]
        ST -->|等待釋放| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nseek + write RGB565\n每區段]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

模組完全位於 factory 應用程式的主要任務（main task）之中（沒有獨立的 FreeRTOS 任務）。`snapshot_check` 是主迴圈中的一個**非阻塞輪詢（non-blocking poll）**：若 GPIO0 未被觸發，它只需數道指令便會返回。只有實際的按鈕按下動作，才會以序列化方式走完整個擷取路徑。

---

## 模組在 Factory App 樹狀結構中的位置

`factory_snapshot` 模組是 `factory_core`（ESP32 開發板）與 `factory_app_core`（ESP32-S3 開發板）的葉次級模組。這兩者都是頂層 [Factory Application & Bootloader](factory_app_entry.md) 模組的子模組。

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - 此模組"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - 此模組"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[出廠 SD 卡]
    FA --> FL[出廠記錄]
```

> 此模組在兩棵程式碼樹中的邏輯完全相同；唯一的差異在於哪一個開發板的 `main.c` 包含其實作。

---

## 核心元件

這三個函式皆以 `static` 定義在特定開發板的 `main.c` 中，且**只有在定義了 `ENABLE_SNAPSHOT` 時才會被編譯**。

### 靜態狀態變數

| 變數 | 型別 | 初始值 | 用途 |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | 執行中的檔案計數器；`0` 會透過 `snap_find_next_number` 觸發延遲初始化 |
| `s_snap_in_flash` | `bool` | `false` | 在韌體寫入進行期間，由 flash 動作設為 `true` |
| `s_flash_last_percent` | `int` | `0` | 傳遞給 `draw_progress()` 的最後一個進度百分比 |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

掃描 SD 卡上的 `snap000.raw` 到 `snap999.raw`，並傳回第一個其檔案**不**存在的編號。整個工作階段中只會**呼叫一次**，即該工作階段內第一次呼叫 `snapshot_take()` 時（`s_snapshot_count == 0`），因此同一個救援工作階段中多次拍攝快照時，編號會連續遞增，而無需在每次按下時重新掃描記憶卡。

| 行為 | 細節 |
|---|---|
| 最大檔案數 | 999（`snap000.raw` … `snap998.raw`；到 999 即停止） |
| SD 狀態 | SD 必須已由呼叫端掛載完成 |
| 成本 | 每個槽位依序執行 `fopen/fclose`，直到找到間隔為止 |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

協調單一全螢幕擷取的流程。順序如下：

1. 掛載 SD 卡（`sdcard_mount`）。失敗時靜默中止。
2. 首次呼叫時，透過 `snap_find_next_number()` 決定起始檔案編號。
3. 建立路徑 `"/sdcard/snap%03d.raw"` 並呼叫 `gfx_snapshot_begin(path)`。
   - GFX 層會開啟檔案、寫入 8 位元組標頭（`width` 與 `height`，以 little-endian `uint32_t` 儲存），並將其餘檔案內容預先填為零。
4. **依情境重新繪製**，使用 `s_snap_in_flash` 旗標：
   - `false` → 呼叫 `draw_menu()`（並重新顯示任何作用中的狀態訊息）。
   - `true`  → 呼叫 `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)`。

   在重新繪製期間，每個 `gfx_*` 圖形基元也會在 GFX 層內部呼叫 `snap_write()`，由它定位到正確的像素偏移並寫入 RGB565 資料。
5. 呼叫 `gfx_snapshot_end()` 關閉檔案。
6. 累加 `s_snapshot_count`。

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

輕量、非阻塞的 GPIO 輪詢。呼叫位置：
- **主迴圈**每次迭代呼叫一次。
- 在 `action_sd_update()` 與 `action_sd_update_res()` 內部，每更新 1 % 進度後呼叫。

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0?}
    B -- 否 --> Z[return]
    B -- 是 --> C[vTaskDelay 50 ms\n去抖動]
    C --> D{仍為低電位？}
    D -- 否 --> Z
    D -- 是 --> E[snapshot_take]
    E --> F{等待：gpio_level != 0}
    F -- 輪詢 20 ms --> F
    F --> G[vTaskDelay 50 ms\ndebounce 放開]
    G --> Z
```

第一次 50 ms 延遲之後的再次確認，可避免電氣雜訊造成誤擷取。放開等待則確保單次實體按壓不會觸發多次擷取。

---

## GFX 整合——雙重寫入轉譯

快照系統**不會**回讀畫面緩衝區（frame-buffer）。相反地，它運用出廠 GFX 圖層的逐段（per-span）寫入路徑（`snap_write`），在每個像素送往顯示器時加以攔截。完整的 GFX 圖層文件請參見 [factory_graphics](factory_graphics.md)。

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as LCD 驅動程式
    participant SD as SD 卡

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen、寫入 8B 標頭、主體填零
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() 或 draw_flashing_screen + draw_progress

    loop 每次呼叫 gfx_hline / gfx_fill_rect / gfx_draw_string
        GFX->>LCD: SPI / RGB 將像素寫入顯示器
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek 至像素偏移處、fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### `snap_write()` 詳細說明

`snap_write` 會以一個矩形範圍 `(x0, y0, x1, y1)` 以及一個指向位元組交換後 RGB565 資料的指標（與傳送至 SPI 控制器的緩衝區相同）來呼叫。它會：

1. 逐列走訪該範圍內的每一列。
2. 跳至 `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` 位置——這是一個隨機存取寫入。
3. 在寫入之前先反轉每個像素的位元組順序（`native = (sw >> 8) | (sw << 8)`），使檔案中產生**小端序的原生 RGB565**。

這種隨機存取跳位的方式意味著部分繪製或亂序繪製（例如在背景之後才繪製的覆蓋文字）也能在檔案中產生正確的合成影像，與擷取瞬間畫面上所顯示的內容完全一致。

---

## 原始檔案格式

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

檔案總大小 = `8 + width × height × 2` 位元組。

檔案名稱為 `snap000.raw`、`snap001.raw`、……`snap999.raw`，位於 SD 根目錄（`/sdcard/`）中。

### 範例 — 320 × 240 螢幕

| 欄位 | 位元組 | 值（十六進位） |
|---|---|---|
| width  | 4 | `40 01 00 00`（320 LE） |
| height | 4 | `F0 00 00 00`（240 LE） |
| pixel[0,0] | 2 | RGB565，例如 `00 F8` = 純紅色 |
| … | … | … |
| pixel[319,239] | 2 | 最後一個像素 |
| **總計** | **153 608 B** | `8 + 320×240×2` |

---

## 將快照轉換為 PNG

各開發板的 `Factory/tools/raw2png/snap2png.py` 會將一個或多個 `.raw` 檔案轉換為 PNG：

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

指令碼會讀取 8 位元組的標頭，逐像素將 RGB565 解碼為 RGB888，並透過 Pillow 儲存結果：

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## 建置時期設定

整個模組（包括 GPIO 設定）都包裹在 `#ifdef ENABLE_SNAPSHOT` 之中。當此旗標**未**設定時，出廠韌體不會有任何改變：不會設定任何 GPIO、不會存取 SD 卡，主迴圈也不執行 snapshot 輪詢。

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**GPIO0 設定**（僅在 `app_main` 內、`ENABLE_SNAPSHOT` 啟用時才套用）：

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 是標準的 ESP32 / ESP32-S3 BOOT 按鈕，所有支援的開發板均可使用。此按鈕為低電位有效：按下 = 電位 0。

---

## 資料流 — 完整的快照工作階段

```mermaid
sequenceDiagram
    participant User as 開發者
    participant GPIO as GPIO0
    participant ML as main-loop
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as gfx 圖層
    participant SD as SD 卡

    loop 每次 main-loop 迭代
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 未按下
        SC-->>ML: return
    end

    User->>GPIO: 按下 BOOT 按鈕

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level 傳回 0
    SC->>SC: vTaskDelay 50 ms 去抖動
    SC->>GPIO: gpio_get_level 仍為 0，已確認
    SC->>ST: snapshot_take()

    alt 本次工作階段的第一次擷取
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: 偵測 snap000.raw 至 snapN.raw
        SD-->>SN: 第一次出現缺口位於索引 N
        SN-->>ST: N e.g. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: 開啟檔案、寫入 8 位元組標頭、將內容填為零

    ST->>GFX: draw_menu() 或 draw_flashing_screen + draw_progress
    Note over GFX,SD: 每個圖形基本函式都呼叫 snap_write 寫入 SD

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ 現在為 4

    SC->>GPIO: 每 20 ms 輪詢直到放開
    SC->>SC: vTaskDelay 50 ms 放開去抖動
    SC-->>ML: return
```

---

## 與 Flash 操作的互動

在 `action_sd_update()` 與 `action_sd_update_res()` 執行期間，每更新 1 % 的進度就會呼叫一次 `snapshot_check()`。為了確保快照擷取到正確的螢幕狀態（進度列而非功能表），有兩個靜態旗標會協調繪製內容：

```mermaid
stateDiagram-v2
    [*] --> MenuContext : 開機／顯示選單
    MenuContext --> FlashContext : action_sd_update 開始\ns_snap_in_flash = true
    FlashContext --> MenuContext : 燒錄完成／失敗\ns_snap_in_flash = false
    MenuContext --> Capturing : GPIO0 被按下
    FlashContext --> Capturing : GPIO0 被按下
    Capturing --> MenuContext : 擷取完成（原本為選單）
    Capturing --> FlashContext : 擷取完成（原本為燒錄中）

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` 會在燒錄作業期間每次呼叫 `draw_progress()` 時更新，因此在燒錄過程中擷取的快照會顯示該瞬間正確的進度百分比。

---

## 開發板支援矩陣

| 開發板 | 支援快照 | 顯示驅動程式 | 實體 BOOT 按鈕 |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗（無 ENABLE_SNAPSHOT） | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> 所有支援快照的開發板都將 GPIO0 作為 ESP 標準的 BOOT 按鈕，並配有板載上拉電阻。

---

## BSP 快照狀態（`esp3d_snapshot.h`）

`pibot_pendant_v1_0` BSP 另外在 `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`
中定義了 `snapshot_state_t`。此結構體屬於**主韌體**（而非 factory app），並由該開發板上的 LVGL 顯示管線使用：

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

此結構**未被** factory 快照模組使用。factory 模組採用的是 `gfx.c` 中更簡單、單執行緒的做法（`s_snap_file`）。

---

## 相依項目

| 相依項目 | 角色 |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`、`gfx_snapshot_end`、`snap_write` — 雙重寫入的 GFX 層 |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` — 建立檔案時的 SD 存取 |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`、`draw_progress` — 在 flash 擷取期間重新繪製 |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` — 在選單擷取期間重新繪製 |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` — 診斷輸出 |
| ESP-IDF `driver/gpio` | `gpio_config`、`gpio_get_level` — BOOT 按鈕輸入 |
| ESP-IDF `freertos/task` | `vTaskDelay` — 去抖動（debounce）計時 |

---

## 重要限制

- **僅限單一任務。** `snapshot_check` 一律由 factory 應用程式的主任務呼叫。不需要 ISR、不需要 DMA 回呼，也不需要 FreeRTOS 的同步處理。
- **SD 卡共用。** SD 卡同時供韌體更新動作與快照模組使用。兩者都會各自獨立呼叫 `sdcard_mount()`；factory 應用程式絕不會在各次作業之間保持 SD 為開啟狀態。
- **不依賴 LVGL。** factory 應用程式不使用 LVGL。GFX 層是一個專為特定用途打造、不使用 framebuffer 的繪圖函式庫，可透過開發板的 SPI / i80 / RGB 驅動程式直接寫入 LCD。
- **堆疊用量。** `snapshot_take` 在堆疊上使用 40 位元組的路徑緩衝區，且不做任何動態配置。`snap_find_next_number` 使用 40 位元組的檔案名稱緩衝區。兩者都遠低於 factory 應用程式的 4 KB 任務堆疊。
- **每張 SD 卡最多 1000 個快照**（`snap000.raw` … `snap999.raw`）。當 `snap_find_next_number` 掃描到 999 時就會停止掃描並傳回 999，後續的擷取將會覆寫 `snap999.raw`。


## 設計文件（儲存庫）

- [快照系統](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
