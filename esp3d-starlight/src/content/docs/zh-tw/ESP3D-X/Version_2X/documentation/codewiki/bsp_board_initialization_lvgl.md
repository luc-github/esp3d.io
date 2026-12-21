---
title: "BSP 開發板初始化 — LVGL 子系統"
---

# BSP 開發板初始化 — LVGL 子系統

本文件說明開發板支援套件（BSP）中的 **LVGL 初始化層**。內容描述各支援的開發板如何啟動 LVGL 圖形函式庫：框架緩衝區配置、tick 計時器設定、顯示器 flush 接線，以及輸入裝置註冊。它是 [`bsp_board_initialization.md`](bsp_board_initialization.md) 的子模組。

---

## 目錄

1. [目的](#1-目的)
2. [在 BSP 階層中的位置](#2-在-bsp-階層中的位置)
3. [支援的開發板](#3-支援的開發板)
4. [核心函式](#4-核心功能)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [LVGL 初始化流程](#5-lvgl-初始化流程)
6. [顯示介面變體](#6-顯示介面變體)
   - [SPI 面板](#61-spi-panels)
   - [Intel 8080（i80）面板](#62-intel-8080i80面板)
   - [RGB 並列面板](#63-rgb-並列面板)
7. [框架緩衝區配置策略](#7-幀緩衝區配置策略)
8. [Tick 計時器](#8-tick-計時器)
9. [輸入裝置註冊](#9-輸入裝置註冊)
10. [Activity Manager 整合](#10-與-activity-manager-的整合)
11. [Snapshot 功能整合](#11-快照功能整合)
12. [匯出的存取子](#12-匯出的存取子accessor)
13. [與 LVGL 任務迴圈的整合](#13-與-lvgl-任務迴圈的整合)
14. [開發板比較矩陣](#14-開發板比較矩陣)
15. [並行處理與執行緒安全](#15-並行處理與執行緒安全)
16. [相關模組](#16-相關模組)

---

## 1. 目的

`bsp_board_initialization_lvgl` 模組只負責一件事：在實體顯示硬體初始化完成之後，讓 LVGL 進入**可進行轉譯的就緒狀態**。具體來說，它會：

- 呼叫 `lv_init()` 來初始化 LVGL 函式庫。
- 建立 LVGL 的邏輯 `lv_display_t` 物件，並將其繫結至硬體面板控制代碼。
- 從最適當的記憶體區域（可進行 DMA 的 IRAM/PSRAM 或 SPIRAM）配置繪圖緩衝區，並設定 LVGL 的部分轉譯（partial-render）管線。
- 安裝週期性的 `esp_timer`，呼叫 `lv_tick_inc()` 來推進 LVGL 內部的毫秒時鐘。
- 接上符合該開發板的 flush 完成機制（SPI 回呼、i80 ISR 回呼，或 RGB VSYNC 號誌），讓 LVGL 的 `lv_display_flush_ready()` 能在正確的時機被呼叫。
- 依據開發板的功能旗標，註冊所有邏輯輸入裝置（`lv_indev_t`）——觸控、按鈕、編碼器、開關與電位器。

它**不**負責顯示硬體驅動程式（由 [`bsp_board_initialization.md`](bsp_board_initialization.md) 的顯示章節處理），也不負責觸控控制器驅動程式。這些層會先執行；`init_lvgl()` 只是使用它們已初始化完成的控制代碼。

---

## 2. 在 BSP 階層中的位置

```mermaid
graph TD
    HAL["硬體抽象層 (BSP)"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← 目前模組"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()` (in [`bsp_board_initialization.md`](bsp_board_initialization.md)) orchestrates the call order:

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` must run **after** the display driver and touch controller are initialised because it queries their handles.

---

## 3. 支援的開發板

| Board ID | Display Driver | Interface | Touch IC | Extra Inputs |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB parallel | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | Buttons (3), Encoder, Switch (4-pos), Potentiometer |

---

## 4. 核心功能

### 4.1 `init_lvgl()`

**Signature:** `static esp_err_t init_lvgl(void)`  
**Scope:** `static` — internal to each board's `board_init.c`.

This function performs the full LVGL setup sequence. It is called once during `board_init()` and returns `ESP_OK` on success or a specific `esp_err_t` code on failure. Any failure is fatal: `board_init()` propagates the error and the firmware does not start.

**Responsibilities:**

| Step | LVGL / ESP-IDF API | Notes |
|---|---|---|
| 1. Library init | `lv_init()` | Must be the first LVGL call |
| 2. Get panel handle | Board-specific getter | e.g. `ili9341_spi_get_panel_handle()` |
| 3. Create display | `lv_display_create(W, H)` | Logical display object |
| 4. Allocate buffer(s) | `heap_caps_malloc()` | DMA or SPIRAM depending on board |
| 5. Configure buffers | `lv_display_set_buffers()` | Partial render mode |
| 6. Set color format | `lv_display_set_color_format()` | Always `LV_COLOR_FORMAT_RGB565` |
| 7. Set flush callback | `lv_display_set_flush_cb()` | Points to `lvgl_flush_cb` |
| 8. Create tick timer | `esp_timer_create()` + `esp_timer_start_periodic()` | Fires every `LVGL_TICK_PERIOD_MS` ms |
| 9. Register flush-done mechanism | Interface-specific | SPI callback / i80 ISR / RGB VSYNC semaphore |
| 10. Register input devices | `lv_indev_create()` per device | Touch always present if `ESP3D_TOUCH_FEATURE` |

### 4.2 `increase_lvgl_tick()`

**Signature:** `static void increase_lvgl_tick(void *arg)`  
**Called by:** `esp_timer` periodic callback — runs in a high-priority timer task, **not** the LVGL task.

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

這是本模組中最簡單的函式。它會推進 LVGL 單調遞增的毫秒計數器。LVGL 內部會用它來進行動畫、去彈跳與計時器排程。計時器週期（`LVGL_TICK_PERIOD_MS`）定義於 `tasks_def.h`，通常為 **5 ms**。

> ⚠️ **重要限制：** `lv_tick_inc()` 是唯一可以在 LVGL 任務以外安全呼叫的 LVGL API。所有其他 LVGL 呼叫都需要持有 `lvgl_api_lock`。此函式刻意不去取得該鎖。

---

## 5. LVGL 初始化流程

```mermaid
flowchart TD
    START([呼叫 board_init]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\n將亮度設為 0]
    BL --> DRVCFG[設定顯示驅動\n例如 ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[取得面板控制代碼\n來自顯示驅動]
        PH --> CD[lv_display_create W x H 像素]
        CD --> ALLOC

        subgraph ALLOC["緩衝區配置"]
            direction LR
            SB[單一緩衝區\nheap_caps_malloc buf1]
            DB[雙緩衝區\nheap_caps_malloc buf1 與 buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nPARTIAL 轉譯模式]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create 並啟動\n每 N ms 執行 increase_lvgl_tick]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["Flush-Done 機制"]
            direction TB
            SPI_CB["SPI：註冊 on_color_trans_done\n→ notify_lvgl_flush_ready"]
            I80_CB["i80：註冊 i80_flush_ready_cb\n→ lv_display_flush_ready"]
            RGB_SEM["RGB：註冊 on_vsync\n→ VSYNC 號誌配對"]
        end

        FLUSH_DONE --> INDEV[註冊 lv_indev_t\n觸控 / 按鈕 / 編碼器 / 開關 / 電位器]
        INDEV --> DONE([回傳 ESP_OK])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set 設為預設亮度]
    BL2 --> FINISH([board_init 完成])
```

---

## 6. 顯示介面變體

All three display bus types are handled inside `init_lvgl()`, but the flush-completion signalling differs significantly.

### 6.1 SPI Panels

**Boards:** `esp32s3_bzm_tft35_gt911` (ST7796), `pibot_pendant_v1_0` (ILI9341)

For SPI, the ESP-IDF `esp_lcd` layer provides an `on_color_trans_done` callback fired from the SPI ISR when a DMA transfer completes.

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務
    participant FCB as lvgl_flush_cb
    participant HW as SPI DMA 硬體
    participant ISR as on_color_trans_done 中斷
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler 觸發刷新
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: DMA 傳輸進行中
    HW-->>ISR: 傳輸完成中斷
    ISR->>NLF: 回呼觸發
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: 可開始下一個繪圖週期
```

此回呼在 `init_lvgl()` 中註冊：

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

回呼本身非常簡單——它只是利用以 `user_ctx` 傳入的顯示器控制代碼，將 flush 就緒通知轉發給 LVGL：

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Intel 8080（i80）面板

**開發板：** `esp32s3_hmi43v3`（RM68120）、`esp32s3_zx3d50ce02s_usrc_4832`（ST7796 i80）

i80 匯流排驅動程式透過直接的 void 回呼指標（而非 `esp_lcd_panel_io_callbacks_t`）通知 BSP，BSP 在設定顯示驅動程式時會註冊此回呼。顯示驅動程式模組會在其 ISR 內容中呼叫 `i80_flush_ready_cb()`。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務
    participant FCB as lvgl_flush_cb
    participant DRV as i80 顯示驅動
    participant ISR as DMA 完成 ISR
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler 觸發 flush
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: i80 DMA 傳輸
    DRV-->>ISR: 傳輸完成
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

The callback uses the module-level static `lvgl_display` pointer directly (it has no `user_ctx`):

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> 這就是為什麼 `lvgl_display` 必須在顯示驅動程式發起任何傳輸之前完成初始化。實務上，`i80_flush_ready_cb` 只會在 `init_lvgl()` 設定 `lvgl_display` 之後才觸發。

### 6.3 RGB 並列面板

**開發板：** `esp32s3_8048s070c`（EK9716）

RGB 面板會從單一共用的框架緩衝區持續串流像素資料。LVGL 在面板主動掃描的同時，將轉譯完成的圖塊寫入該緩衝區——若沒有同步，就會造成可見的畫面撕裂。解決方案是 **VSYNC 號誌配對**：

| 號誌 | 方向 | 意義 |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL 表示已完成圖塊寫入 |
| `sem_vsync_end` | ISR → LVGL | ISR 表示 VSYNC 空白期間已到達 |

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務（Core 1）
    participant FCB as lvgl_flush_cb
    participant PANEL as RGB 面板 DMA
    participant ISR as disp_on_vsync_event（ISR）

    Note over PANEL: 持續掃描框架緩衝區
    LVGL->>FCB: 圖塊轉譯完成，觸發 flush
    FCB->>FCB: 可選：lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive（圖塊已就緒）
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR（等待圖塊）
    Note over ISR: VSYNC 空白期間開始
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake（阻塞直到 VSYNC）
    FCB->>PANEL: esp_lcd_panel_draw_bitmap（安全視窗）
    FCB->>LVGL: lv_display_flush_ready
```

兩個號誌（semaphore）在 `init_lvgl()` 中都是建立為二值號誌：

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

VSYNC 回呼函式註冊在 RGB 面板上：

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **記憶體注意事項：** 在 `esp32s3_8048s070c` 上，繪圖緩衝區（draw buffer）是从 **SPIRAM**（`MALLOC_CAP_SPIRAM`）配置的，因為大型 RGB 幀緩衝區會耗盡可供 DMA 使用的 IRAM。其他所有開發板都使用 `MALLOC_CAP_DMA`。

---

## 7. 幀緩衝區配置策略

LVGL 以**部分繪製模式**（`LV_DISPLAY_RENDER_MODE_PARTIAL`）運作。它一次將一個矩形區塊繪入繪圖緩衝區，然後將其輸出（flush）到硬體。因此緩衝區大小的選擇，是在記憶體用量與輸出頻率之間做取捨。

```mermaid
graph LR
    subgraph "緩衝區大小計算"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\n或 DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 位元組"]
        W --> SIZE["draw_buf_size\n= W x Lines x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "記憶體區域選擇"
        direction TB
        DMA["MALLOC_CAP_DMA\nSPI 與 i80 開發板"]
        PSRAM["MALLOC_CAP_SPIRAM\nRGB 開發板：僅 8048s070c"]
    end

    subgraph "緩衝區數量"
        direction TB
        SINGLE["單一緩衝區\nbuf2 = NULL"]
        DOUBLE["雙緩衝區\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

**Double buffering** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) allows LVGL to render into one buffer while the DMA is transferring the other, improving throughput at the cost of doubling draw buffer memory consumption.

All allocation failures are checked and logged:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

若在啟用雙緩衝時第二個緩衝區配置失敗，函式會在返回前釋放 `lvgl_buf1`，以避免記憶體洩漏。

---

## 8. Tick 計時器

LVGL 需要一個單調遞增的毫秒計數器，才能運作計時器、動畫與輸入去抖（debounce）。

```mermaid
sequenceDiagram
    participant ET as esp_timer（高優先權任務）
    participant TK as increase_lvgl_tick
    participant LV as LVGL 內部
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop 每 LVGL_TICK_PERIOD_MS（通常為 5 ms）
        ET->>TK: 觸發回呼
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop UI 任務迴圈（約 5-100 ms 的自適應延遲）
        UIT->>LH: lv_timer_handler()
        LH->>LV: 檢查 lv_tick_get() 是否有到期的計時器
        LH-->>UIT: 回傳距下一個到期計時器的毫秒數
    end
```

The timer is created and started once in `init_lvgl()`:

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` 定義於 `tasks_def.h`。`esp_timer` 由一個專屬的 FreeRTOS 任務以高優先權觸發，與 LVGL 任務相互獨立。這確保了即使 `lv_timer_handler()` 被延遲，LVGL 的時鐘仍會持續推進。

---

## 9. 輸入裝置註冊

輸入裝置在 `init_lvgl()` 的末端註冊。每個 LVGL 輸入裝置（`lv_indev_t`）都會被建立、設定其類型與讀取回呼，並綁定到邏輯顯示器。

```mermaid
graph TD
    INIT[init_lvgl 結束]

    subgraph "所有具 ESP3D_TOUCH_FEATURE 的開發板"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\n讀取計時器週期 = 10 ms"]
    end

    subgraph "僅 pibot_pendant_v1_0"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 個位於 -1,-1 的虛擬點"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\n自適應速度節流"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 個位於 -1,-1 的虛擬點"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\n自適應 ADC 門檻值"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**Touch polling rate** is explicitly set to 10 ms (overriding LVGL's default refresh period) to avoid missing fast press/release cycles:

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**按鈕與開關裝置**使用 `LV_INDEV_TYPE_BUTTON`，其虛擬點座標為 `{-1, -1}`——事件會透過 `lv_obj_send_event()` 直接派送到目前的畫面，繞過 LVGL 的命中測試（hit-test）機制。讀取回呼的實作位於 [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md)。

**編碼器（Encoder）**採用自適應速度模型：量測事件之間的間隔，並與三個速度門檻（`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`）比較，選出 80 / 40 / 20 / 10 ms 的最小間隔。每次讀取回呼最多派發 5 個事件，以避免 LVGL 負載過重。

**電位計（Potentiometer）**採用自適應 ADC 門檻值：在一段可設定長度的不活動時間（`POT_INACTIVITY_THRESHOLD_MS`）之後，會套用較高的門檻值（`POT_WAKE_THRESHOLD_MAPPED`），以抑制旋鈕未被轉動時的 ADC 雜訊震盪。方向變化的偵測會在使用中降低門檻值，以獲得快速回應。

---

## 10. 與 Activity Manager 的整合

每個輸入讀取回呼都會與 `activity_manager` 整合，以實作畫面調暗／喚醒的流程。所有輸入類型的模式都一致：

```mermaid
flowchart TD
    READ[讀取原始硬體狀態]
    TRANSITION{偵測到狀態\n轉換？}
    PROCESS[activity_process_event]
    WAKEUP{回傳 false？\n系統原本在睡眠}
    CONSUME[消耗事件\ndata.state = RELEASED\n設定 consumed_for_wakeup = true]
    NORMAL[正常回報事件\ndata.state = PRESSED 或 KEY]
    RELEASE_CHECK{是否為已消耗\n按壓的放開？}
    IGNORE[忽略放開\n清除 consumed_for_wakeup]
    REPORT_RELEASE[正常回報放開\n呼叫 activity_process_event]
    NOOP[僅回報目前狀態\n不發送活動通知]

    READ --> TRANSITION
    TRANSITION -->|無狀態轉換| NOOP
    TRANSITION -->|新的按壓或按鍵| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|是－喚醒按壓| CONSUME
    WAKEUP -->|否－一般按壓| NORMAL
    TRANSITION -->|放開| RELEASE_CHECK
    RELEASE_CHECK -->|是－曾被消耗| IGNORE
    RELEASE_CHECK -->|否－一般放開| REPORT_RELEASE
```

The key invariant: **the first touch/press after a wake-up is consumed and never forwarded to LVGL**. This prevents accidental UI interactions when the user intends only to wake the display. The `touch_consumed_for_wakeup` (and `button_consumed_for_wakeup[]` for multi-button boards) static variable tracks this across read callback invocations.

---

## 11. 快照功能整合

When `ESP3D_SNAPSHOT_FEATURE` is enabled at compile time, `lvgl_flush_cb` intercepts pixel data as it is flushed and writes it to a file. This captures the raw framebuffer content without a separate DMA readback operation.

```mermaid
flowchart LR
    FCB[lvgl_flush_cb 被呼叫] --> SNP{g_snapshot.ongoing?}
    SNP -->|否| SKIP[繼續進行\n正常輸出]
    SNP -->|是| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|未取得| SKIP
    MUTEX -->|已取得| WRITE[將像素資料以\n120 位元組為單位寫入\ng_snapshot.file]
    WRITE --> CHECK{bytes_written\n== total_bytes?}
    CHECK -->|錯誤或 ferror| ERR[設定錯誤旗標\n清除 ongoing 旗標]
    CHECK -->|OK| COUNT[累加 captured_pixels]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels?}
    COMPLETE -->|是| DONE[清除 ongoing 旗標\n快照完成]
    COMPLETE -->|否| REL[xSemaphoreGive\n繼續擷取]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

快照（snapshot）以**120 位元組為一批**的方式寫入，以避免在輸出回呼中進行大量的堆疊配置。互斥鎖以非阻塞方式取得（`timeout = 0`），如此即使某次輸出被錯過也不會卡住 LVGL 任務；在這種情況下，該資料批會被無聲地跳過。

如需快照狀態機（`g_snapshot`、`snapshot_state_t`）的更多細節，請參見 BSP 快照標頭檔 `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`。

---

## 12. 匯出的存取子（Accessor）

每個開發板的 `board_init.c` 都匯出一組 `extern` C 函式，讓上層 UI（`ESP3DXUi`、`tft_ui_task`）能在不依賴內部靜態資料的情況下與 LVGL 互動：

| 函式 | 回傳型別 | 條件編譯 | 用途 |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | LVGL 邏輯顯示器物件 |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | 所有 LVGL API 呼叫的互斥鎖 |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | 觸控輸入裝置的 handle |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 按鈕輸入裝置（僅 pibot） |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 編碼器輸入裝置（僅 pibot） |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | 開關輸入裝置（僅 pibot） |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 電位計輸入裝置（僅 pibot） |

當 `ESP3D_DISPLAY_FEATURE` 被停用或對應的功能旗標未設定時，所有存取子都會回傳 `NULL`，讓呼叫端能在執行階段檢查硬體是否可用。

---

## 13. 與 LVGL 任務迴圈的整合

`board_init()` 返回後，`ESP3DXUi` 會建立 `tft_ui_task`（定義於 `main/display/esp3d_x_ui.cpp`）。此任務是**唯一**會呼叫 `lv_timer_handler()` 的執行脈絡。

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task（核心 1）
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick（計時器 ISR）

    BI->>BI: init_lvgl() 完成
    Note over BI: LVGL 已就緒，tick 計時器執行中
    BI-->>XUI: board_init 回傳 ESP_OK
    XUI->>UIT: xTaskCreatePinnedToCore（核心 1）

    loop 每 5-100 ms（自適應）
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: 距下一個計時器的毫秒數
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay（限制在 5-100 ms）
    end
```

`tft_ui_task` 也會在完成第一次完整繪製後，透過 `notifyFirstFrameRendered()` 通知開機流程，解除任何必須等待畫面可見的啟動邏輯的阻塞。

---

## 14. 開發板比較矩陣

| 屬性 | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| 顯示介面 | RGB | SPI | i80 | i80 | SPI |
| 顯示驅動晶片 | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| 輸出完成（flush-done）機制 | VSYNC 號誌 | SPI DMA 回呼 | i80 ISR 回呼 | i80 ISR 回呼 | SPI DMA 回呼 |
| 緩衝區記憶體 | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| 雙緩衝 | 可設定 | 可設定 | 可設定 | 可設定 | 可設定 |
| 觸控 IC | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| 觸控座標縮放 | 縮放至 DISPLAY_W/H | 直接 | 直接 | 直接 | 直接 |
| 已註冊按鈕 | — | — | — | — | 3 |
| 已註冊編碼器 | — | — | — | — | ✓ |
| 已註冊四段開關 | — | — | — | — | ✓ |
| 已註冊電位計 | — | — | — | — | ✓ |
| 需要 IO 擴展器 | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ PCLK 節流 | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs`（僅限 RGB 面板）

在 `esp32s3_8048s070c` 上啟用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 時，SD 卡存取會將 RGB 面板的像素時鐘降至 `DISPLAY_PATCH_FS_FREQ_HZ` 以避免 bus 衝突，並在釋放時還原為 `DISPLAY_PCLK_FREQ_HZ`。每次切換後都會套用短暫的 `vTaskDelay`。這些函式由檔案系統層呼叫，並非 `init_lvgl()` 本身的一部分。

---

## 15. 並行處理與執行緒安全

```mermaid
graph TD
    subgraph "核心 0"
        C0["網路 / BT / 序列埠任務\n（不存取 LVGL）"]
    end

    subgraph "核心 1"
        UIT["tft_ui_task\nlv_timer_handler - 需要鎖\nesp3dXValues.handle - 需要鎖"]
    end

    subgraph "計時器任務（高優先權）"
        TK["increase_lvgl_tick\nlv_tick_inc - 不需要鎖\n依 LVGL 設計為 ISR 安全"]
    end

    subgraph "ISR 情境"
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nISR 安全的 LVGL 呼叫"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nISR 安全的 LVGL 呼叫"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\n僅使用 FreeRTOS ISR API"]
    end

    LOCK["lvgl_api_lock\n_lock_t（C11 mutex）"]

    UIT -->|使用前取得 / 使用後釋放| LOCK
    TK -.->|不需要鎖| LOCK
    ISR1 -.->|ISR 安全的 LVGL 呼叫| LOCK
    ISR2 -.->|ISR 安全的 LVGL 呼叫| LOCK
    ISR3 -.->|未呼叫 LVGL| LOCK
```

**開發者規則：**

1. **`lv_tick_inc()`** — 可從任何情境呼叫，包括 ISR，不需要鎖。
2. **`lv_display_flush_ready()`** — LVGL 文件指出在 ISR 情境中呼叫是安全的。
3. **所有其他 `lv_*` API** — 必須在持有 `lvgl_api_lock` 的情況下呼叫（`_lock_acquire` / `_lock_release`）。
4. **切勿在 `board_init()` 本身中呼叫 LVGL** — `init_lvgl()` 會建立資料結構，但不會啟動繪圖迴圈。在該時間點 `tft_ui_task` 尚未啟動，因此初始化期間不需要鎖。
5. **不要在輸入讀取回呼中執行重量級操作** — 它們會在持有 LVGL 鎖的情況下於 `lv_timer_handler()` 內執行，直接影響影格率。請參見 `CLAUDE.md` 中的 LVGL 限制。

---

## 16. 相關模組

| 模組 | 關係 |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 上層 — 在 `board_init()` 內協調 `init_lvgl()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 相依 — 提供 `init_lvgl()` 所使用的 ILI9341 / ST7796 面板與 IO 控制代碼 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | 相依 — 提供 RM68120 / ST7796-i80 面板控制代碼與 flush-ready 通知 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | 相依 — 提供 EK9716 RGB 面板控制代碼 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 相依 — GT911、FT5x06、FT6336U 驅動程式在 `init_lvgl()` 之前初始化 |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | 相依 — `phy_buttons`、`phy_encoder`、`phy_switch`、`phy_potentiometer` 驅動程式 |
| [`bsp_control_events.md`](bsp_control_events.md) | 同層 — 定義 `control_event_t`，即輸入回呼中使用的自訂 LVGL 事件代碼 |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | 相依 — `hmi43v3` 上的 TCA9554 擴充器必須在觸控與顯示之前就緒 |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | 相依 — 觸控控制器初始化所使用的 I2C bus 驅動程式（`bus_i2c_init`） |
| [`bsp.md`](bsp.md) | 上層 BSP 總覽 — 完整的硬體抽象層地圖 |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 架構參考 — SPI 與 RGB 驅動程式模型、方向運算、`gfx.c` 的像素慣例 |
