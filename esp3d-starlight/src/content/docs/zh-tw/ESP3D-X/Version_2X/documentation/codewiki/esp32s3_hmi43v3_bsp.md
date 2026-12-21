---
title: "ESP32-S3 HMI43V3 開發板支援套件（BSP）"
---

# ESP32-S3 HMI43V3 開發板支援套件（BSP）

`esp32s3_hmi43v3_bsp` 模組是 **ESP32-S3 HMI43V3** 的開發板支援套件（BSP）——一塊以 ESP32-S3 SoC 為核心的 4.3 吋電容式觸控顯示板。它會初始化各個硬體子系統（顯示、觸控、IO 擴充器、LVGL），並對外提供一致的 BSP 介面供主韌體取用。由於所有硬體存取都封裝在此模組中，應用程式韌體的其他部分即可與開發板無關。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [硬體拓撲](#2-硬體拓撲)
3. [軟體架構](#3-軟體架構)
4. [初始化順序](#4-初始化順序)
5. [元件參考](#5-元件參考)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [LVGL 整合](#6-lvgl-整合)
7. [顯示管線](#7-顯示管線)
8. [觸控管線](#8-觸控管線)
9. [控制事件系統](#9-控制事件系統)
10. [快照功能](#10-快照功能)
11. [建置系統](#11-建置系統)
12. [出廠測試應用程式](#12-出廠應用程式)
13. [相依性](#13-相依性)
14. [設定常數（快速參考）](#14-設定常數快速參考)

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **開發板識別碼** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **顯示控制器** | RM68120（4.3 ″，Intel 8080 / I80 並列匯流排） |
| **觸控控制器** | FT5x06 電容式（I²C） |
| **IO 擴充器** | TCA9554（I²C，與觸控共用匯流排） |
| **共用 I²C 匯流排** | 背光致能與觸控重設皆經 TCA9554 路由 |
| **色彩格式** | RGB 565 |
| **LVGL 繪圖模式** | 局部更新，單一或雙 DMA 緩衝區 |
| **觸控 indev 輪詢** | 10 ms |
| **LVGL tick 週期** | `LVGL_TICK_PERIOD_MS`（來自 `tasks_def.h`） |

### 模組樹位置

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. 硬體拓撲

```mermaid
graph TD
    subgraph ESP32-S3 SoC
        I80["Intel 8080（I80）\n並列匯流排"]
        I2C["I²C 匯流排\n（共用）"]
        DMA["DMA 引擎"]
        TIMER["esp_timer\n（LVGL tick）"]
        CPU["CPU 核心"]
    end

    subgraph 顯示子系統
        RM68120["RM68120\n顯示控制器\n4.3 吋 TFT 面板"]
    end

    subgraph 觸控子系統
        FT5x06["FT5x06\n電容式觸控\n控制器"]
    end

    subgraph IO 擴展器
        TCA9554["TCA9554\n8 位元 GPIO 擴展器\n（背光 + 觸控重置）"]
    end

    I80 -->|"16 位元平行資料\n+ 控制訊號"| RM68120
    DMA -->|"像素資料"| I80
    I2C -->|"指令／狀態"| TCA9554
    I2C -->|"觸控座標"| FT5x06
    TCA9554 -->|"GPIO：BL_EN"| RM68120
    TCA9554 -->|"GPIO：RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **關鍵限制**：TCA9554 IO 擴充器**必須在** RM68120 顯示器與 FT5x06 觸控控制器**之前完成初始化**，因為背光致能與觸控重置訊號都是透過它路由的。

---

## 3. 軟體架構

```mermaid
graph TD
    subgraph "應用層"
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(LVGL 任務處理常式)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph "BSP 層  -  esp32s3_hmi43v3_bsp"
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [ISR]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph "硬體驅動程式層"
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(io_expander_drivers)"]
        BUS_I2C_DRV["bus_i2c\n(communication_bus_drivers)"]
    end

    subgraph "LVGL 堆疊"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "橫切功能"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(logging_system)"]
        SNAPSHOT["esp3d_snapshot\n（可選）"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"可選"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. 初始化順序

`board_init()` 會強制執行嚴格的順序。每個步驟都是下一步的先決條件：

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as LVGL 堆疊

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: 將 BL_EN 輸出設為 HIGH，<br/>觸控 RST 輸出設為 HIGH
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: 建立 I80 匯流排，<br/>面板 IO、RM68120 面板，<br/>傳送初始化序列
    DISP-->>BSP: ESP_OK（panel_handle 於內部儲存）

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: 偵測 I²C 位址，<br/>並套用翻轉／反相設定
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: 註冊自訂 LVGL 事件 ID
    BSP-->>APP: ESP_OK
```

---

## 5. 元件參考

### 5.1 `board_init.c`

主要檔案：`boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### 公開 API

| 符號 | 簽章 | 說明 |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | 最上層的開發板初始化。成功時回傳 `ESP_OK`；任何子步驟失敗都會立即向上傳遞（快速失敗）。 |
| `board_get_name` | `const char *board_get_name(void)` | 回傳 `BOARD_NAME_STR`（來自 `board_config.h` 的編譯期常數）。 |
| `board_get_version` | `const char *board_get_version(void)` | 回傳 `BOARD_VERSION_STR`。 |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | LVGL 顯示控制代碼的存取子（供 `ESP3DXUi` 使用）。當 `ESP3D_DISPLAY_FEATURE` 停用時回傳 `NULL`。 |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | LVGL API 互斥鎖的存取子（供 `ESP3DXUi` 使用）。當顯示功能停用時回傳 `NULL`。 |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | 觸控輸入裝置控制代碼的存取子（受 `ESP3D_TOUCH_FEATURE` 保護）。 |

#### 內部／靜態函式

| 符號 | 說明 |
|---|---|
| `i80_flush_ready_cb` | 向 RM68120 驅動程式註冊為 DMA 完成的中斷回呼（ISR callback）。會呼叫 `lv_display_flush_ready()` 以解除 LVGL 渲染的阻塞。在 ISR 內容中執行。 |
| `lvgl_flush_cb` | LVGL 的 flush 回呼。選擇性地将像素寫入快照檔案（`ESP3D_SNAPSHOT_FEATURE`）、選擇性地在 RGB565 緩衝區上做位元組交換（`DISPLAY_SWAP_COLOR_FLAG`），然後呼叫 `esp_lcd_panel_draw_bitmap()`。 |
| `touch_read_cb` | LVGL 輸入裝置的讀取回呼（週期 10 ms）。讀取 `touch_ft5x06_data_t`，實作喚醒抑制（第一次觸控只喚醒螢幕，不會轉送給 LVGL），並呼叫 `activity_process_event()`。 |
| `increase_lvgl_tick` | `esp_timer` 週期性回呼。呼叫 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` 來推進 LVGL 的內部時鐘。 |
| `init_io_expander` | 透過 `bus_i2c_init()` 初始化共用的 I²C 匯流排，然後設定 TCA9554。必須是第一個與顯示相關的呼叫。 |
| `init_touch_controller` | 在共用的 I²C 匯流排上初始化 FT5x06（該匯流排已由 `init_io_expander` 建立）。 |
| `init_lvgl` | 配置 DMA 像素緩衝區、建立 LVGL 顯示與觸控輸入裝置，並啟動週期性的 tick 計時器。 |

#### 關鍵檔案層級狀態變數

| 變數 | 型別 | 用途 |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | 來自 LVGL 任務以外的所有 `lv_*` API 呼叫的互斥機制 |
| `lvgl_display` | `lv_display_t *` | 包裝 RM68120 面板的 LVGL 顯示物件 |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | 具 DMA 能力的像素緩衝區（自 `MALLOC_CAP_DMA` 配置） |
| `lvgl_tick_timer` | `esp_timer_handle_t` | 驅動 `lv_tick_inc()` 的週期性高解析度計時器 |
| `touch_indev` | `lv_indev_t *` | 由 FT5x06 支援的 LVGL 指標輸入裝置 |

---

### 5.2 `control_event.h`

檔案：`boards/esp32s3_hmi43v3/components/bsp/control_event.h`

定義了每種控制輸入（觸控、編碼器、開關、電位器）在以 LVGL 自訂事件派送時所攜帶的統一事件負載。

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

此結構體會在整個 UI 層中，於 `lv_event_send()` 呼叫裡以 `event_data` 的形式傳遞。UI 畫面可透過以下方式取得：

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

参见 [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md) 以了解完整的控制系列設計——手把 BSP 使用相同的 `control_event_t` 模式，並額外支援其他實體輸入類型（編碼器、電位器、開關）。

---

### 5.3 `control_types.c`

檔案：`boards/esp32s3_hmi43v3/components/bsp/control_types.c`

在 `lv_init()` 執行完畢後，註冊三個自訂的 LVGL 事件 ID：

| 全域變數 | 註冊的事件 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 實體開關被按下 |
| `LV_EVENT_SWITCH_RELEASED` | 實體開關被放開 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 電位器數值改變 |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

三個變數在編譯時期皆初始化為 `LV_EVENT_ALL`，並在執行時期由 `lv_event_register_id()` 指派唯一的 ID。

> **LVGL 執行緒規則**：`control_events_init()` 必須嚴格地在 `lv_init()` 之後、且在任何 UI 畫面訂閱這些事件之前，從 LVGL 任務（Core 1）呼叫。

---

## 6. LVGL 整合

```mermaid
graph LR
    subgraph "LVGL 任務  (核心 1)"
        TH["lv_task_handler()"]
        RENDER["渲染引擎\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(10 ms 計時器)"]
    end

    subgraph "ISR／計時器內容"
        TICK["increase_lvgl_tick()\n(esp_timer 週期性)"]
        I80ISR["i80_flush_ready_cb()\n(I80 DMA 完成 ISR)"]
    end

    subgraph "硬體"
        DMA_BUF["DMA 緩衝區\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"DMA 完成 ISR"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**雙緩衝模式**（`DISPLAY_USE_DOUBLE_BUFFER_FLAG`）：啟用時會配置第二個 DMA 緩衝區，讓 LVGL 在前一個畫面透過 I80 匯流排傳輸的同時準備下一張畫面，從而消除 flush 停頓。

**色彩位元組交換**（`DISPLAY_SWAP_COLOR_FLAG`）：某些 RM68120 面板版本期望 RGB565 位元組以交換後的順序排列。當設定此旗標時，`lv_draw_sw_rgb565_swap()` 會在 `lvgl_flush_cb()` 內、`esp_lcd_panel_draw_bitmap()` 之前被呼叫。這是在軟體中實作的，會帶來與髒矩形大小成正比的小型 CPU 開銷。

**Tick 精確度**：`increase_lvgl_tick` 透過 `esp_timer`（硬體計時器，而非 FreeRTOS tick）觸發，因此不論 FreeRTOS tick 速率為何，都能為 LVGL 動畫計時提供次毫秒級的精確度。

---

## 7. 顯示管線

```mermaid
flowchart LR
    A["LVGL 繪製\n像素 → buf1"] --> B{快照\n進行中？}
    B -->|"是（ESP3D_SNAPSHOT_FEATURE）"| C["將圖塊寫入\ng_snapshot.file\n每次 120 位元組"]
    B -->|"否"| D{交換顏色？}
    C --> D
    D -->|"是（DISPLAY_SWAP_COLOR_FLAG）"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"否"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"I80 並行\n16 位元匯流排"| G["RM68120\n顯示控制器"]
    G -->|"DMA 完成 ISR"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL 解除阻塞\n下一幀"]
```

RM68120 驅動程式（`display_drivers_i80` → `disp_rm68120`）負責：
- 使用 `esp_lcd_new_i80_bus()` 建立 I80 匯流排
- 使用 `esp_lcd_new_panel_io_i80()` 建立面板 IO 控制代碼
- 面板初始化序列：SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- 內部的 `disp_rm68120_notify_flush_ready` ISR，其會呼叫 BSP 提供的 `i80_flush_ready_cb`

完整的驅動程式參考請見 [`display_drivers_i80.md`](display_drivers_i80.md)。

---

## 8. 觸控管線

```mermaid
flowchart TD
    A["FT5x06 硬體\n（電容式感測器）"] -->|"I²C 讀取"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_read_cb()\n（LVGL indev，10 ms）"]
    C --> D{本次工作階段中\n第一次按壓？}
    D -->|"是"| E["activity_process_event()"]
    E --> F{螢幕原本\n處於睡眠狀態嗎？}
    F -->|"是 → 喚醒"| G["設定 touch_consumed_for_wakeup = true\n轉發：LV_INDEV_STATE_RELEASED"]
    F -->|"否 → 已經醒著"| H["設定 touch_consumed_for_wakeup = false\n轉發：LV_INDEV_STATE_PRESSED（x,y）"]
    D -->|"連續按壓"| I{喚醒\n週期作用中？}
    I -->|"是"| J["轉傳：LV_INDEV_STATE_RELEASED\n（抑制）"]
    I -->|"否"| K["轉傳：LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{偵測到\n放開？}
    L -->|"是＋喚醒週期"| M["清除旗標\n抑制放開事件"]
    L -->|"是＋正常"| N["activity_process_event()\n轉傳：LV_INDEV_STATE_RELEASED"]
```

**喚醒抑制**（Wake-up suppression）是以兩個靜態布林值實作的：
- `last_pressed_state` —— 追蹤先前的觸控狀態，以便偵測邊緣
- `touch_consumed_for_wakeup` —— 當為 `true` 時，會抑制按下事件與對應的放開事件，使其不傳入 LVGL

這樣可確保螢幕喚醒時不會誤觸發任何 UI 點擊。

FT5x06 驅動程式設定（`touch_ft5x06_config_t`）支援：
- 最多 3 個候选 I²C 位址（初始化時自動偵測）
- 座標交換（`swap_xy`）與反轉（`invert_x`、`invert_y`），供旋轉安裝的面板使用
- 選擇性的硬體重置（`rst_pin`）與中斷（`int_pin`）GPIO 引腳
- 可設定座標範圍（`x_max`、`y_max`；0 = 從裝置讀取）

完整的驅動程式 API 請見 [`touch_drivers.md`](touch_drivers.md)。

---

## 9. 控制事件系統

HMI43V3 BSP 為實體控制項註冊了三種自訂 LVGL 事件。事件負載（`control_event_t`）帶有 UI 畫面所需的所有資訊，而 UI 畫面不必知道來源硬體為何。

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["UI 畫面\n事件處理常式"]
    E2 --> UI
    E3 --> UI

    subgraph "control_event_t 負載資料"
        P1["indev → 來源 lv_indev_t*"]
        P2["btn_id → 控制項識別碼"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["steps → 帶符號的編碼器增量"]
        P6["press_duration → 按住毫秒數"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**註冊時機**：ID 是在執行階段由 `control_events_init()` 中的 `lv_event_register_id()` 指派，而該函式會在 `init_lvgl()` 完成後由 `board_init()` 呼叫。三個全域變數（`LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_SWITCH_RELEASED`、`LV_EVENT_POTENTIOMETER_CHANGED`）保存所指派的數值代碼，在 `board_init()` 返回之後，於任何任務中使用都是安全的。

---

## 10. 快照功能

當定義了 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb()` 會在像素送往顯示器之前，將每個算繪完成的圖塊（tile）擷取到已開啟的檔案控制代碼中。快照會累積多次 flush 呼叫，直到完整邏輯畫面都被擷取完畢為止。

**擷取流程**（位於 `lvgl_flush_cb` 內，由 `ESP3D_SNAPSHOT_FEATURE` 保護）：

1. 檢查 `g_snapshot.ongoing`（非原子性讀取——安全，因為此處只有 LVGL 任務會寫入它）。
2. 取得 `g_snapshot.mutex`（非阻塞的 `xSemaphoreTake(... , 0)`）——若互斥鎖忙碌則跳過該圖塊，而不是阻塞算繪管線。
3. 以 `CHUNK_SIZE = 120` 位元組為區塊，透過 `fwrite()` 寫入像素，避免占用大量堆疊空間。
4. 累加 `g_snapshot.captured_pixels`；當其 `>= g_snapshot.expected_pixels` 時，清除 `g_snapshot.ongoing`。
5. 發生任何 `fwrite` 錯誤時：設定 `g_snapshot.error = true`、清除 `ongoing`，並停止。

此功能會與 ``lvgl_system.md`` 中所述的高階快照 API 整合。

---

## 11. 建置系統

模組：`esp32s3_hmi43v3_build`
路徑：`boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"CMake -D 參數清單"| D["build_variant(config)\ncommon.py"]
    D --> E{"--clean\n旗標？"}
    E -->|"是"| F["clean_build_dir()\n+ 安裝程式目錄"]
    E -->|"否"| G["generate_resources()\nui_resources 分割區"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`**（`variants.py`）：從 `DEFAULT_OFF_CMAKE_ARGS`（所有功能關閉）開始，只啟用傳入的旗標，產生具決定性的 CMake 引數清單。這會控制哪些功能被編譯（WiFi、BT、WebUI、傳輸方式選擇等）。

**建置流程步驟**：
1. 在進行任何編譯之前，先產生 `ui_resources` 二進位分割區（圖示、字型、主題調色盤）。
2. 在開發板專用的建置目錄中，透過 CMake 執行 `idf.py`。
3. 列印大小報告，以便及早發現記憶體回退問題。
4. 將出廠韌體產物複製到安裝程式目錄。
5. 將 `ui_resources.bin` 複製到安裝程式中。
6. 為終端使用者的 SD 卡更新打包 `ui_resources_kit/`（失敗時不會中止建置）。
7. 寫入快閃位址對應表。

完整的跨開發板建置工作流程請參見 [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)，`ui_resources` 分割區格式請參見 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 12. 出廠應用程式

模組：`esp32s3_hmi43v3_factory_app`
路徑：`boards/esp32s3_hmi43v3/Factory/`

出廠應用程式是一個獨立的 ESP-IDF 專案，用於生產燒錄與開發板驗證。它**不**使用 LVGL——而是以最精簡的幀緩衝區堆疊直接驅動 RM68120，讓二位元檔案保持小巧，並完全獨立於主韌體。

```mermaid
graph TD
    subgraph "工廠測試 App  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "顯示"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(IRAM_ATTR ISR → 號誌)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "輸入"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "儲存"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "救援操作"
            BOOT["action_boot_partition()\n選擇 OTA 槽位"]
            SD_UPD["action_sd_update()\n從 SD 刷寫韌體"]
            SD_RES["action_sd_update_res()\n從 SD 刷寫 ui_resources"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "選單 UI（幀緩衝區）"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph 刷寫工具
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|esptool| MAIN
    FLASH_FAC -->|esptool| MAIN
```

**與主 BSP 的主要差異**：出廠的 `rm68120_flush_ready_cb` 具有 `IRAM_ATTR` 屬性，並且會在中斷（ISR）內容中向 FreeRTOS 號誌量（semaphore）送出訊號（`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`）。這種同步等待號誌量的模式適用於單一用途的出廠應用程式，但與主韌體所使用的 LVGL 非同步管線並不相容。

關於所有開發板共用的出廠應用程式架構細節，請參見 [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/)。

---

## 13. 相依性

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["activity_manager"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["lvgl_object_core"]
    BSP --> D8["lvgl_display"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["lvgl_event_system"]
    BSP -.->|"可選"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| 相依套件 | 在此 BSP 中的角色 |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | 透過 I80 匯流排的 RM68120 面板驅動程式；提供 `disp_rm68120_configure()`、`disp_rm68120_get_panel_handle()`，以及內部的 flush-ready ISR 掛鉤 |
| [`touch_drivers`](touch_drivers.md) | FT5x06 電容式觸控；提供 `touch_ft5x06_configure()` 與 `touch_ft5x06_read()` |
| [`io_expander_drivers`](io_expanders.md) | TCA9554 8 位元 IO 擴充器；提供 `io_tca9554_configure()` 用於背光致能與觸控重置 GPIO |
| [`communication_bus_drivers`](bus_drivers.md) | 共用 I²C 匯流排輔助程式；`bus_i2c_init()` 具冪等性，可安全地對共用匯流排呼叫一次 |
| [`activity_manager`](esp3d_activity_manager.md) | 螢幕閒置／喚醒邏輯；在 `board_init()`（初始化）與 `touch_read_cb()`（事件）中呼叫 |
| [`logging_system`](esp3d_log.md) | 整個初始化流程與回呼函式皆使用 `esp3d_log` / `esp3d_log_e` 巨集 |
| LVGL 核心 | `lv_display_t`、`lv_indev_t`、`lv_event_register_id()`、`lv_tick_inc()`——請參見 ``lvgl_object_core``、``lvgl_display``、[`input_device`](physical_input.md) |
| ``lvgl_system`` | 快照功能整合（`g_snapshot`、`esp3d_snapshot.h`） |

**使用相同 I80 介面的其他 BSP**（供交叉參考）：
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — 走 I80 的 ST7796，使用相同的 `i80_flush_ready_cb` 模式
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — 走 SPI 的 ST7796，搭配 GT911 觸控

**使用 RGB 並列匯流排的開發板**（不同的顯示架構）：
- [`esp32s3_8048s043c`](bsp.md)、[`esp32s3_8048s050c`](bsp.md)、[`esp32s3_8048s070c`](bsp.md) — 使用 `disp_on_vsync_event` 而非 `i80_flush_ready_cb`

---

## 14. 設定常數（快速參考）

所有與開發板相關的常數都定義在 `board_config.h` 與 `tasks_def.h` 中。下表列出 `board_init.c` 中引用的每個符號：

| 常數 | 使用於 | 意義 |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`、`board_get_name` | 可讀的開發板名稱字串 |
| `BOARD_VERSION_STR` | `board_init`、`board_get_version` | 硬體版本字串 |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | 邏輯顯示寬度（像素） |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | 邏輯顯示高度（像素） |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | 每個 DMA 繪圖緩衝區的位元組大小 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = 配置 `buf2` 以進行雙緩衝繪圖 |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = 在寫入面板前交換 RGB565 的位元組順序 |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`、`increase_lvgl_tick` | LVGL tick 的累加週期（毫秒） |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | 共用匯流排所使用的 ESP-IDF I²C 連接埠編號 |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | I²C SDA 的 GPIO 編號 |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | I²C SCL 的 GPIO 編號 |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | I²C 時鐘頻率（Hz） |

### 編譯期功能旗標

| 旗標 | 定義時的效果 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 在 `board_init()` 中啟用 IO 擴展器＋顯示器＋觸控＋LVGL 初始化 |
| `ESP3D_TOUCH_FEATURE` | 在 `init_lvgl()` 中啟用 `init_touch_controller()` 與 `lv_indev_t` 註冊 |
| `ESP3D_SNAPSHOT_FEATURE` | 啟用 `lvgl_flush_cb()` 內的像素擷取路徑 |

---

*關於一般的顯示驅動架構（SPI、I80 與 RGB 並列的比較），請見 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。關於與 DMA 緩衝區大小設定相關的記憶體限制，請見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。*

---

## a14：LVGL 9.6 適用的 `lv_conf.h`

`components/bsp/lv_conf.h` 已根據 LVGL 9.6.0 範本（`Configuration file for v9.6.0`）重新產生，且 sdkconfig 檔案設定為 `CONFIG_LV_CONF_SKIP=n`，因此這個檔案實際上會被使用（請見 [Board_Support_Packages.md](Board_Support_Packages.md)）。專案本身的數值予以保留（`LV_MEM_SIZE` 為 48 KB、monitor 位置設定），`LV_USE_COLOR_FILTER` 為 0（未使用色彩濾鏡：壓按回饋是較暗的區域性樣式，請見 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 已不再於檔案中設定：LVGL 會取用 `CONFIG_LV_COLOR_DEPTH`，預設為 16。
