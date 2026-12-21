---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — 開發板支援套件"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — 開發板支援套件

`esp32s3_zx3d50ce02s_usrc_4832_bsp` 模組是 **ZX3D50CE02S USRC 4832** 顯示板的開發板支援套件（Board Support Package，BSP），這是一款緊湊型的 ESP32-S3 面板，配備 480×320 TFT，透過 Intel 8080（i80）平行介面驅動，並搭載電容式 FT5x06 觸控控制器。它屬於更廣泛的[開發板支援套件](Board_Support_Packages.md)集合，並遵循與本專案中所有其他 BSP 相同的分層設計。

---

## 目錄

1. [硬體總覽](#1-硬體總覽)
2. [模組架構](#2-模組架構)
3. [元件參考](#3-元件參考)
   - 3.1 [board_init.c — BSP 核心](#31-board_initc--bsp-核心)
   - 3.2 [control_event.h — 控制事件型別](#32-control_eventh--控制事件型別)
   - 3.3 [control_types.c — LVGL 事件註冊](#33-control_typesc--lvgl-事件註冊)
4. [初始化流程](#4-初始化順序)
5. [顯示子系統](#5-顯示子系統)
6. [觸控子系統](#6-觸控子系統)
7. [LVGL 整合](#7-lvgl-整合)
8. [控制事件系統](#8-控制事件系統)
9. [工廠測試應用程式](#9-出廠應用程式)
10. [建置系統與變體](#10-建置系統與變體)
11. [相依性](#11-相依性)
12. [相關模組](#12-相關模組)

---

## 1. 硬體總覽

| 屬性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| 顯示控制器 | ST7796 |
| 顯示匯流排 | Intel 8080（i80）16 位元平行介面 |
| 顯示解析度 | 480 × 320 px（RGB565） |
| 觸控控制器 | FT5x06（電容式多點觸控） |
| 觸控匯流排 | I²C |
| 實體按鍵 | 最多 3 個（GPIO，低電平有效） |
| 旋轉編碼器 | 選配（PCNT 正交解碼器） |
| 蜂鳴器 | 選配（GPIO） |
| 儲存 | microSD（SPI） |

> **注意：**編碼器與蜂鳴器引腳具有保護機制——若 `ENCODER_A_PIN`、`ENCODER_B_PIN` 或 `BUZZER_PIN` 被定義為 `GPIO_NUM_NC`，初始化程序會被靜默跳過。這使得 BSP 无需修改程式碼即可在此面板家族的不同子版本之間移植。

---

## 2. 模組架構

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["硬體週邊驅動程式"]
        ST7796I80["disp_st7796_i80\n(I80 面板驅動程式)"]
        FT5X06["touch_ft5x06\n(電容式觸控)"]
        I2C["bus_i2c\n(I²C 匯流排)"]
        BL["disp_backlight\n(PWM 背光)"]
    end

    subgraph LVGL_Layer["LVGL（核心 1）"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t（指標）"]
        LV_TIMER["lv_tick 計時器"]
    end

    subgraph App["主韌體"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"設定"| ST7796I80
    BI -->|"設定"| FT5X06
    BI -->|"透過"| I2C
    BI -->|"可選"| BL
    BI -->|"建立"| LV_DISP
    BI -->|"建立"| LV_INDEV
    BI -->|"啟動"| LV_TIMER
    CT -->|"在 lv_init() 之後註冊 ID"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

BSP 是所有硬體代控代（面板、觸控、LVGL 顯示器、tick 計時器）的唯一持有者。主應用程式透過 `board_init.h` 所提供的三個存取子函式來取得這些代控代：

| 存取子 | 傳回值 |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — 所有 LVGL API 呼叫的互斥保護 |
| `get_touch_indev()` | `lv_indev_t *`（受 `ESP3D_TOUCH_FEATURE` 保護） |

---

## 3. 元件參考

### 3.1 `board_init.c` — BSP 核心

**路徑：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

硬體初始化的單一真實來源。所有內部函式皆為 `static`；僅匯出 `board_init()`、`board_get_name()`、`board_get_version()` 以及三個存取子。

#### 公開 API

| 符號 | 簽名 | 說明 |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | 主要進入點。依序呼叫每個子初始化程序。成功時傳回 `ESP_OK`；第一個失敗的項目會中止流程並向上傳遞錯誤碼。 |
| `board_get_name` | `const char *board_get_name(void)` | 傳回 `board_config.h` 中的 `BOARD_NAME_STR`。 |
| `board_get_version` | `const char *board_get_version(void)` | 傳回 `board_config.h` 中的 `BOARD_VERSION_STR`。 |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | 傳回 LVGL 顯示器代控代（當 `ESP3D_DISPLAY_FEATURE` 停用時為 NULL）。 |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | 傳回 LVGL API 的 mutex 指標。 |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | 傳回觸控輸入裝置代控代。 |

#### 內部靜態函式

| 符號 | 用途 |
|---|---|
| `i80_flush_ready_cb` | 註冊於 `disp_st7796_i80_configure()` 的 ISR 環境回呼。當 I80 DMA 傳輸完成時被呼叫；透過 `lv_display_flush_ready()` 通知 LVGL。 |
| `lvgl_flush_cb` | LVGL 刷新回呼。可選擇將像素資料擷取到快照檔案（`ESP3D_SNAPSHOT_FEATURE`），若設定了 `DISPLAY_SWAP_COLOR_FLAG` 則對 RGB565 資料進行位元組交換，然後呼叫 `esp_lcd_panel_draw_bitmap()`。 |
| `touch_read_cb` | LVGL 輸入裝置輪詢回呼（週期 10 ms）。讀取 `touch_ft5x06_data_t`，將喚醒事件導向 `activity_manager`，並抑制新喚醒週期的第一次觸控，以避免意外觸發 UI。 |
| `increase_lvgl_tick` | 週期性 `esp_timer` 回呼；呼叫 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` 來推進 LVGL 的時間基準。 |
| `init_touch_controller` | 透過 `bus_i2c_init()` 初始化 I²C 匯流排，然後透過 `touch_ft5x06_configure()` 設定 FT5x06。 |
| `init_lvgl` | 完整的 LVGL 設定：`lv_init()`、建立顯示器、DMA 緩衝區配置（單緩衝或雙緩衝，依 `DISPLAY_USE_DOUBLE_BUFFER_FLAG` 而定）、刷新回呼、tick 計時器，以及觸控輸入裝置註冊。 |

---

### 3.2 `control_event.h` — 控制事件型別

**路徑：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

定義所有自訂 LVGL 控制事件所夾帶的資料內容，這些事件由實體輸入裝置派發至 UI 畫面。

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

此結構在系統中被廣泛使用，只要需要將實體輸入狀態轉發至 LVGL 畫面即可。關於畫面如何取用這些事件，請參見 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

---

### 3.3 `control_types.c` — LVGL 事件註冊

**路徑：** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

向 LVGL 註冊開發板專屬的自訂事件，並將其公開為全域的 `lv_event_code_t` 常數。

| 全域變數 | 說明 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 當實體開關／按鈕狀態變為按下時觸發。 |
| `LV_EVENT_SWITCH_RELEASED` | 當實體開關／按鈕被放開時觸發。 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 當類比電位計數值改變時觸發。 |

**`control_events_init(void)`** 必須在 **`lv_init()` 之後**呼叫（它是在 `board_init()` 的末端被呼叫）。它會為每個事件呼叫一次 `lv_event_register_id()`，並儲存回傳的動態 ID。

> **重要：** 這三個 ID 在啟動時都会被初始化為 `LV_EVENT_ALL`。若在 `control_events_init()` 執行之前讀取它們，會得到不正確的結果。

---

## 4. 初始化順序

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: panel_handle 已就緒

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: 已指派自訂事件 ID

    BI-->>App: ESP_OK
```

任何步驟失敗都會立即回傳錯誤——後續步驟不會再執行，以避免硬體處於部分初始化的狀態。

---

## 5. 顯示子系統

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"可選快照\n分段寫入"| SNAP["g_snapshot\n（檔案 I/O）"]
    LVGL_CB -->|"RGB565 位元組交換\n(DISPLAY_SWAP_COLOR_FLAG)"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["ST7796 i80 面板"]
    PANEL -->|"DMA 完成中斷服務程式"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### 關鍵設定常數（來自 `board_config.h`）

| 常數 | 用途 |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | 傳遞給 `lv_display_create` 的邏輯解析度 |
| `DISP_BUF_SIZE_BYTES` | 每個緩衝區的 DMA 緩衝區配置大小 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → 配置 `buf2` 以進行雙緩衝 |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → 在傳送給面板之前，先對 RGB565 進行原地位元組交換 |
| `LVGL_TICK_PERIOD_MS` | Tick 計時器週期（毫秒） |

### 快照支援

當編入 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb` 會攔截每一次的 flush，並以 120 位元組為單位，將像素資料串流輸出到已開啟的檔案（`g_snapshot.file`）。當 `captured_pixels >= expected_pixels` 時，即標記快照已完成。寫入錯誤會設定 `g_snapshot.error = true` 並中止擷取。

> 120 位元組的分塊上限是刻意設得很小，以便在 ESP32-S3 上維持安全的堆疊與堆積記憶體用量。關於記憶體破碎化的說明，請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 6. 觸控子系統

```mermaid
graph TD
    TCB["touch_read_cb()\n[LVGL timer, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{First touch\nof wake-up cycle?}
    WAKE -->|"是 → 抑制"| LV_DATA
    WAKE -->|"否 → 轉發座標"| LV_DATA
```

### 喚醒抑制邏輯

觸控回呼函式維護兩個 `static bool` 旗標：

| 旗標 | 用途 |
|---|---|
| `last_pressed_state` | 追蹤上一次輪詢時手指是否按在螢幕上 |
| `touch_consumed_for_wakeup` | 當新喚醒週期的第一次按壓被 `activity_process_event()` 消耗時予以設定 |

喚醒螢幕的觸控事件**不會**被轉發給 LVGL——只有後續的持續按住，或放開後的新一次按壓才會被派送。這可避免使用者只是喚醒螢幕時意外觸發 UI。

### 出廠應用程式的觸控

出廠應用程式使用自己的輕量型 `touch_init()` / `touch_read()` 組合（`Factory/main/touch.c`），它不含喚醒邏輯，會將 FT5x06 的原始座標線性對應至螢幕尺寸：

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. LVGL 整合

```mermaid
graph TB
    subgraph Core1["FreeRTOS 核心 1 - LVGL 任務"]
        TICK["esp_timer ISR\nincrease_lvgl_tick()"]
        FLUSH["lv_display 刷新\nlvgl_flush_cb()"]
        INPUT["lv_indev 輪詢 10ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["LVGL 引擎"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"保護所有來自\n主程式的 lv_* 呼叫"| LV
```

### 緩衝區策略

| 模式 | 條件 | 說明 |
|---|---|---|
| **單緩衝區** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 一個 DMA 緩衝區；LVGL 會等待 DMA 傳輸完成後才算繪下一格畫面 |
| **雙緩衝區** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 兩個 DMA 緩衝區；LVGL 可在 `buf1` 傳輸的同時算繪至 `buf2` |

兩個緩衝區皆自 `MALLOC_CAP_DMA` _heap_ 配置。配置失敗會立即回傳 `ESP_ERR_NO_MEM` 並中止 `board_init`。

### LVGL 執行緒安全

所有在 LVGL 任務之外、且會呼叫 `lv_*` API 的程式碼，都必須先取得 `lvgl_api_lock`。主 UI 任務（`tft_ui_task`）在每次呼叫 `lv_timer_handler()` 前後都會持有此鎖。任務架構請參見 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

> ⚠️ **LVGL 只在 Core 1 上執行。** 切勿在未先取得鎖的情況下，從 Core 0 的任務呼叫 `lv_*` 函式。

---

## 8. 控制事件系統

BSP 針對三種在 LVGL 中沒有對應原生輸入型別的實體週邊，註冊了自訂的 LVGL 事件：

```mermaid
graph LR
    subgraph Physical["實體輸入"]
        SW["撥動開關"]
        POT["電位器（ADC）"]
    end
    subgraph Events["自訂 LVGL 事件"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["control_event_t 承載資料"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"BSP 驅動程式回呼"| EVT_SP
    SW -->|"BSP 驅動程式回呼"| EVT_SR
    POT -->|"BSP 驅動程式回呼"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id`（型別為 `control_family_t`）可讓 UI 畫面將事件導向正確的處理常式，而無需檢查原始的 `indev` 指標。CNC 畫面——jog、狀態、探測——會訂閱這些事件，以便在無需輪詢的情況下回應實體控制項。請參見 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

> **電位器注意事項：** 無論硬體是否已實裝，此 BSP 都會註冊 `LV_EVENT_POTENTIOMETER_CHANGED`。實際的 ADC 讀取與事件派送則取決於選用的板子專屬驅動程式 hook。

---

## 9. 出廠應用程式

隨附的出廠應用程式位於 `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/`，是一個**獨立的 ESP-IDF 專案**——它並未與主韌體連結。它提供首次開機時的硬體驗證與韌體更新功能。

```mermaid
graph TD
    FM["app_main() - 出廠設定"]

    subgraph Display["顯示器（ST7796 i80 - 直接驅動，無 LVGL）"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n(ISR semaphore)"]
        GFX --> ST_I80
    end

    subgraph Input["輸入週邊"]
        TCH["touch.c - FT5x06（I²C，線性座標）"]
        BTN["buttons.c - 3× GPIO 低電位觸發"]
        ENC["encoder.c - PCNT 正交編碼"]
        BUZ["buzzer.c - GPIO 蜂鳴"]
    end

    subgraph Storage["儲存"]
        SD["sdcard.c - SPI 掛載／卸載"]
    end

    subgraph Actions["選單動作"]
        BOOT["action_boot_partition\n→ 選取 OTA 槽位"]
        UPD["action_sd_update\n→ 從 SD 刷寫韌體"]
        RES["action_sd_update_res\n→ 從 SD 刷寫 ui_resources"]
        SNAP["snapshot_take\n→ 擷取畫面存至 SD"]
    end

    subgraph Tools["主機端 Python 工具"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### 原廠顯示 ISR 設計

原廠顯示的 flush 路徑使用二元號誌（binary semaphore），而非 LVGL 的回呼鏈。`st7796_i80_flush_ready_cb` 具有 `IRAM_ATTR` 屬性，並且會在有較高優先權的工作被解除封鎖時讓出控制權：

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

這比 LVGL 路徑更簡單，因為出廠應用程式沒有需要相互協調的 LVGL 任務排程器。

### 輸入硬體注意事項

| 週邊設備 | 初始化防護 |
|---|---|
| 按鍵 | `pin_mask == 0` → 跳過 GPIO 設定（沒有任何引腳定義為 `GPIO_NUM_NC`） |
| 編碼器 | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → 跳過 PCNT 設定 |
| 蜂鳴器 | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → 跳過 GPIO 設定 |

編碼器使用 ESP-IDF 的 PCNT（脈衝計數器）驅動程式，以正交模式並搭配 1000 ns 的毛刺濾波器運作，與主韌體的設定一致。

---

## 10. 建置系統與變體

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"cmake 參數來自"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"產生"| RES["ui_resources 分割區"]
    BV -->|"執行"| CMAKE["idf.py cmake build"]
    BV -->|"封裝"| KIT["ui_resources_kit/"]
    BV -->|"產出"| FMAP["燒錄映射 JSON + 產物"]
```

### 建置指令碼

| 檔案 | 主要函式 | 說明 |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | CLI 進入點；解析 `--clean` 旗標並分派給 `build_variant()` |
| `build_scripts/common.py` | `build_variant()` | 統籌整條流程：clean → 資源產生 → cmake → 大小報告 → 產物打包 |
| `build_scripts/common.py` | `check_variant()` | 檢查要求的名稱是否為已知的變體 |
| `build_scripts/variants.py` | `make_variant_args()` | 從 `DEFAULT_OFF_CMAKE_ARGS`（所有功能關閉）出發，只啟用以參數傳入的旗標 |

### 變體模式

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

每個具名變體都對應到一組特定的 `CMAKE_OPTION` 旗標組合（傳輸類型、UI 功能、CNC 韌體目標）。建置輸出會放在該變體專屬的 `build/<variant_name>/` 子目錄中。完整的變體清單請參見 [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)。

---

## 11. 相依性

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\n面板初始化 · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot（extern、可選）"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["LVGL 函式庫\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### 週邊驅動程式相依性細節

| 驅動程式 | 使用於 | 用途 |
|---|---|---|
| `disp_st7796_i80` | `board_init`、`init_lvgl` | I80 面板設定與 `esp_lcd_panel_handle_t` 取得 |
| `touch_ft5x06` | `init_touch_controller`、`touch_read_cb` | 透過 I²C 進行電容式觸控讀取 |
| `bus_i2c` | `init_touch_controller` | 共用 I²C 匯流排初始化 |
| `disp_backlight` | `board_init` | PWM 控制背光（由 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 控管） |
| `activity_manager` | `board_init`、`touch_read_cb` | 螢幕逾時與喚醒事件處理 |

完整的驅動程式 API 文件請參見 [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)。

---

## 12. 相關模組

| 模組 | 關係 |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | 上層彙整；定義所有開發板共用的 BSP 模式 |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | 提供此 BSP 所使用的所有底層硬體驅動程式 |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | 使用 `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` 與自訂的 LVGL 事件 |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`、會呼叫 `board_init()` 的 `ESP3DX::begin()`、activity manager 元件 |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | 架構上最接近的姊妹板——同樣使用 i80 介面的 ST7796，並採用相同的 `i80_flush_ready_cb` ISR 模式 |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 此開發板隨附的獨立工廠測試應用程式 |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | 此開發板所有韌體變體的建置自動化 |

---

## a14：`lv_conf.h` 供 LVGL 9.6 使用

`components/bsp/lv_conf.h` 已依 LVGL 9.6.0 範本（`Configuration file for v9.6.0`）重新產生，且 sdkconfig 檔案設定 `CONFIG_LV_CONF_SKIP=n`，因此這個檔案實際上會被使用（請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。專案原有的數值予以保留（`LV_MEM_SIZE` 48 KB、monitor 位置），`LV_USE_COLOR_FILTER` 為 0（未使用色彩濾鏡：按下時的回饋改用較暗的區域性樣式，請參見 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 已不再於檔案中設定：LVGL 會採用 `CONFIG_LV_COLOR_DEPTH`，預設為 16。
