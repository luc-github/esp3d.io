---
title: "PiBot Pendant v1.0 — 開發板支援套件（BSP）"
---

# PiBot Pendant v1.0 — 開發板支援套件（BSP）

`pibot_pendant_v1_0_bsp` 模組是 **PiBot CNC Pendant v1.0** 開發板的硬體抽象層。它會初始化手把上的每一項硬體——顯示器、觸控、實體按鍵、旋轉編碼器、4 段開關、類比電位器、蜂鳴器與背光——並將每個外設接線至 LVGL 的輸入裝置子系統，讓韌體其餘部分只需處理純 UI 事件，無需了解底層硬體的任何細節。

在受支援的開發板系列中，這是輸入裝置最豐富的 BSP：它是唯一同時支援電容式觸控面板、實體按鍵、旋轉編碼器、多段開關與類比電位器的開發板。

---

## 目錄

1. [模組檔案](#1-模組檔案)
2. [硬體總覽](#2-硬體總覽)
3. [架構](#3-架構)
4. [元件詳細說明](#4-元件詳細說明)
   - 4.1 [board\_init.c — 主初始化](#41-board_initc--主初始化)
   - 4.2 [control\_event.h — 統一事件結構](#42-control_eventh--統一事件結構)
   - 4.3 [control\_types.c — 自訂 LVGL 事件註冊](#43-control_typesc--自訂-lvgl-事件註冊)
   - 4.4 [esp3d\_snapshot.h — 螢幕擷取狀態](#44-esp3d_snapshoth--畫面擷取狀態)
5. [初始化順序](#5-初始化程序)
6. [輸入子系統](#6-輸入子系統)
   - 6.1 [電容式觸控（FT6336U）](#61-電容式觸控ft6336u)
   - 6.2 [實體按鍵](#62-實體按鍵)
   - 6.3 [旋轉編碼器](#63-旋轉編碼器)
   - 6.4 [4 段開關](#64-4-位置切換開關)
   - 6.5 [類比電位器](#65-類比電位器)
7. [顯示管線](#7-顯示管線)
   - 7.1 [LVGL 刷新與 DMA 完成](#71-lvgl-刷新與-dma-完成)
   - 7.2 [螢幕快照功能](#72-螢幕快照功能)
8. [Activity Manager 整合](#8-activity-manager-整合)
9. [自訂 LVGL 事件](#9-自訂-lvgl-事件)
10. [功能旗標](#10-功能旗標)
11. [相依性](#11-相依性)
12. [相關模組](#12-相關模組)

---

## 1. 模組檔案

| 檔案 | 用途 |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | 開發板主初始化；所有 LVGL 回呼函式 |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — 所有輸入事件的統一負載 |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | 在執行階段註冊自訂 LVGL 事件代碼 |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — 螢幕擷取的狀態結構 |

---

## 2. 硬體總覽

| 外設 | 零件／介面 | 功能旗標 |
|-----------|-----------------|--------------|
| 顯示器 | ILI9341（經 SPI） | `ESP3D_DISPLAY_FEATURE` |
| 背光 | 經 `disp_backlight` 的 PWM | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| 觸控 | FT6336U（經 I2C） | `ESP3D_TOUCH_FEATURE` |
| 實體按鍵 | 3 個 GPIO 按鍵，經 `phy_buttons` | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| 旋轉編碼器 | 正交編碼器，經 `phy_encoder`（PCNT） | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| 4 段開關 | 4 個 GPIO 輸入，經 `phy_switch` | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| 電位器 | ADC，經 `phy_potentiometer` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| 蜂鳴器 | LEDC PWM，經 `buzzer`（音量＝佔空比，`BUZZER_PWM_DUTY_PERCENT`） | `ESP3D_BUZZER_FEATURE` |

ILI9341 顯示器使用一條 SPI 匯流排（`disp_ili9341_spi` 驅動程式）。FT6336U 電容式觸控控制器共用一條 I2C 匯流排（`bus_i2c`），該匯流排以 `board_config.h` 中由 `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` 定義的引腳對進行初始化。

---

## 3. 架構

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["硬體驅動程式"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["LVGL 圖層"]
        LDISP[lv_display]
        LINDEV_T[觸控 indev]
        LINDEV_B[按鈕 indev]
        LINDEV_E[編碼器 indev]
        LINDEV_S[開關 indev]
        LINDEV_P[電位計 indev]
    end

    subgraph App["應用層"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[畫面]
    end

    BI -->|設定| ILI
    BI -->|設定| BL
    BI -->|設定| FT
    BI -->|初始化 I2C 匯流排| I2C
    I2C --> FT
    BI -->|設定| PENC
    BI -->|設定| PBTN
    BI -->|設定| PSWI
    BI -->|設定| PPOT
    BI -->|設定| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|負載類型| LINDEV_B
    CE -->|負載類型| LINDEV_E
    CE -->|負載類型| LINDEV_S
    CE -->|負載類型| LINDEV_P
    CT -->|註冊自訂事件| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

---

## 4. 元件詳細說明

### 4.1 `board_init.c` — 主初始化

這個單一檔案是 pendant 上所有硬體的進入點。它負責：

- **模組層級的靜態變數**（全部由功能旗標保護）：`lvgl_display`、`lvgl_buf1/2`、`lvgl_tick_timer`，以及每個輸入裝置各一個 `lv_indev_t *`。
- **`board_init()`** —— 唯一由外層韌體（透過 `board_init.h`）呼叫的函式。它會依照嚴格的相依順序，執行完整的硬體初始化程序（見 §5）。
- **LVGL 刷新管線** —— `lvgl_flush_cb()` + `notify_lvgl_flush_ready()`（見 §7）。
- **五個 LVGL 讀取回呼函式** —— 每個輸入裝置各一個（見 §6）。
- **存取子函式** —— `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` 等，由 `ESP3DXUi` 在 UI 任務啟動期間呼叫。

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — 統一事件結構

所有非觸控輸入裝置（按鍵、編碼器、開關、電位器）都使用共同的資料載入結構（payload），將事件傳遞給目前作用中的 LVGL 畫面。此結構體的指標會作為 `lv_obj_send_event()` 的 `user_data` 引數傳入。

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` 宣告於 `control_types.h`，其中列出了 `CONTROL_FAMILY_BUTTONS`、`CONTROL_FAMILY_ENCODER`、`CONTROL_FAMILY_SWITCH`、`CONTROL_FAMILY_POTENTIOMETER`。當多個 indev 共用相同的 LVGL 事件代碼時（例如按鈕與開關 indev 都會觸發 `LV_EVENT_PRESSED`），畫面會使用 `family_id` 來分辨事件是由哪個實體裝置所發出。

### 4.3 `control_types.c` — 自訂 LVGL 事件註冊

LVGL 只定義了一組固定的內建事件代碼。為了能清楚表達開關與電位器的狀態變化，在 `lv_init()` 之後會在執行階段註冊三個額外的事件代碼：

| 全域變數 | 初始值 | 指派者 |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL`（哨兵值） | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` 會在 `init_lvgl()` 的結尾被呼叫（位於 `board_init()` 之內）。呼叫之後，這三個全域變數都會持有獨一無二的 `lv_event_code_t` 值，可在應用程式中的任何地方搭配 `lv_obj_add_event_cb()` 與 `lv_obj_send_event()` 使用。使用範例請參見 §9。

### 4.4 `esp3d_snapshot.h` — 畫面擷取狀態

當 `ESP3D_SNAPSHOT_FEATURE` 啟用時，flush 回呼函式會攔截 LVGL 推送至顯示器的原始像素資料，並將其彙整存入檔案。整個快照子系統都是透過一個全域結構體來協調：

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

`ongoing` 旗標是唯一的閘門：flush 回呼函式在嘗試取得 mutex 之前，會以原子方式檢查它。像素資料會以最多 120 位元組為單位分批寫入，以符合嵌入式目標的安全堆疊緩衝區上限（請參閱 CLAUDE.md 中的記憶體限制）。當 `captured_pixels >= expected_pixels` 時，會清除 `ongoing`，從而停止擷取。

如需更高階的快照 API（`esp3d_snapshot_deinit`），請參閱 ``lvgl_system`` 模組。

---

## 5. 初始化程序

`board_init()` 會在 LVGL UI 任務啟動之前，從應用程式進入點執行一次。其順序由硬體相依性決定。

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 使用 MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\n於 LVGL_TICK_PERIOD_MS 遞增 increase_lvgl_tick"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\n觸控 / 按鈕 / 編碼器 / 開關 / 電位計"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([初始化完成])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

每個步驟都會檢查 `ret != ESP_OK`，並在失敗時立即回傳並輸出錯誤紀錄。呼叫端（`ESP3DX::begin()`）負責在開發板初始化失敗時中止啟動流程。

**背光**在顯示器初始化之前會先設為 0，如此使用者在初始化程序期間就不會在面板上看到雜訊。之後待第一個畫面算繪完成，UI 層會再將其提升至設定的亮度值。

---

## 6. 輸入子系統

所有輸入裝置均由 LVGL 的內部計時器透過其註冊的讀取回呼函式進行輪詢。每個 indev 的輪詢週期都使用 LVGL 的預設更新週期，**唯獨**觸控 indev 除外，其計時器被明確縮短為 **10 ms**，以降低遺失快速按下／放開循環的機率。

### 6.1 電容式觸控（FT6336U）

**回呼函式**：`touch_read_cb()`  
**LVGL 類型**：`LV_INDEV_TYPE_POINTER`  
**輪詢週期**：10 ms（覆寫預設值）

此回呼函式實作了緣側偵測，以避免大量重複的 pressed／released 狀態切換淹沒 LVGL：

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : 已按下 且 activity_process_event() == false
    Released --> Pressed : 已按下 且 activity_process_event() == true

    WakeUp --> ConsumedHold : 仍按著（向 LVGL 回報 RELEASED）
    ConsumedHold --> Released : 已放開 - 忽略放開事件

    Pressed --> Pressed : 仍按著（每次輪詢都回報位置）
    Pressed --> Released : 已放開 - activity_process_event()
```

- **喚醒週期**：螢幕逾時後的第一次觸控會被消耗掉（向 LVGL 回報為 `RELEASED`），因此它只會喚醒顯示器，而永遠不會被當成 UI 動作轉傳給應用程式。
- **位置回報**：在按住期間，每個輪詢週期都會將座標轉傳給 LVGL。

### 6.2 實體按鍵

**回呼函式**：`button_read_cb()`  
**LVGL 型別**：`LV_INDEV_TYPE_BUTTON`  
**通道**：3 個（索引 0、1、2）

單次回呼呼叫中的處理順序：**所有 released 轉換會在 pressed 轉換之前處理**。這樣可避免一種corner case：某個按鍵在同一個輪詢週期中從 released 轉為 pressed，卻在 release 之前就先觸發了 press。

每個按鍵：
- 會取得自己的 `control_event_t`，其 `family_id = CONTROL_FAMILY_BUTTONS` 且 `btn_id = i`。
- 在按下的開始與放開之間累計 `press_duration`（ms）。
- 透過 `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])` 直接將事件路由至目前的畫面。
- 套用與觸控相同的喚醒消耗邏輯：閒置後的第一次按下會被消耗掉。

每次派送事件前都會驗證目前畫面的指標；若畫面在回呼執行期間被銷毀，該事件會被靜默丟棄並記錄一則訊息。

### 6.3 旋轉編碼器

**回呼函式**：`encoder_read_cb()`  
**LVGL 型別**：`LV_INDEV_TYPE_ENCODER`  
**方向**：可透過 `ENCODER_INVERT_ROTATION` 在軟體層反轉

編碼器使用**自適應速度演算法**，在反應速度與避免 LVGL 超載之間取得平衡：

```mermaid
flowchart LR
    R["phy_encoder_read\nclicks != 0"] --> WAKE{"activity_process_event\n每 100 ms 一次？"}
    WAKE -- "喚醒" --> IGN["忽略\ndata.state = RELEASED"]
    WAKE -- "正常" --> DELTA["量測\ntime_since_last（ms）"]

    DELTA --> TH{"與\n速度閾值比較"}
    TH -- "< 10 ms" --> SKIP["跳過 - 太快"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["每個回呼最多傳送 5 個 LV_EVENT_KEY 事件\n步進 = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

活動通知經過節流處理，每 100 ms 最多發送一次，以避免在編碼器頻繁轉動時阻塞回呼。

每個傳送至作用中螢幕的事件都會夾帶一個 `control_event_t`，其中包含：
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1`（順時針）或 `-1`（逆時針）
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4 4 位置切換開關

**回呼**：`switch_read_cb()`  
**LVGL 類型**：`LV_INDEV_TYPE_BUTTON`（4 個虛擬通道）  
**自訂事件**：`LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_SWITCH_RELEASED`

此開關模擬的是互斥式旋轉選擇器：同一時間只能有一個位置處於作用狀態。驅動程式（`phy_switch_read`）對於實體上不可能出現的多位置狀態會回傳 `ESP_ERR_INVALID_RESPONSE`（硬體接線錯誤或接觸彈跳）。這些狀態會被默默丟棄，且**不會觸發活動管理員**，從而避免偽觸發喚醒。

處理方式：釋放（released）轉換會先於按下（pressed）轉換觸發（與按鈕的模式相同）。事件會直接派發給作用中的螢幕：

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

`control_event_t` 負載內含 `btn_id = i`（0–3）與 `family_id = CONTROL_FAMILY_SWITCH`。

### 6.5 類比電位器

**回呼函式**：`potentiometer_read_cb()`  
**LVGL 型別**：`LV_INDEV_TYPE_POINTER`（重新用於類比值）  
**自訂事件**：`LV_EVENT_POTENTIOMETER_CHANGED`  
**對應範圍**：0–100（來自 ADC 原始值 0–4095）

電位器的 ADC 雜訊較大，因此回呼函式採用**自適應門檻值**機制：

| 條件 | 門檻值 |
|-----------|-----------|
| 閒置超過 `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED`（高——可抑制 ADC 雜訊） |
| 偵測到方向改變（使用中） | 1（超高靈敏度） |
| 數值下降（使用中） | 2 |
| 數值上升（使用中） | 3 |

**最後活動時間戳記**會記錄電位器上次產生實際變化的時間。若在 `POT_INACTIVITY_THRESHOLD_MS` 內沒有發生實際變化，門檻值就會還原為高雜訊抑制值，如此_idle_ 狀態下的 ADC 抖動就不會反覆喚醒螢幕。

在第一次呼叫時，`initialization_done` 會鎖定（latch）目前數值，以避免啟動時的跳動。

`control_event_t.steps` 欄位帶的是**對應後的數值（0–100）**，而非增量。收到 `LV_EVENT_POTENTIOMETER_CHANGED` 的畫面會將 `.steps` 解讀為電位器的絕對位置。

---

## 7. 顯示管線

### 7.1 LVGL 刷新與 DMA 完成

```mermaid
sequenceDiagram
    participant LVGL as LVGL 核心
    participant FCB as lvgl_flush_cb
    participant SNAP as 快照邏輯
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: 若 g_snapshot.ongoing -> 將像素寫入檔案（區塊 <= 120 B）
    FCB->>FCB: lv_draw_sw_rgb565_swap（若 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: SPI DMA 傳輸
    DMA-->>RCMPL: on_color_trans_done 中斷
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` **只**會從 `notify_lvgl_flush_ready()` 中被呼叫（透過 `esp_lcd_panel_io_register_event_callbacks()` 註冊的 SPI DMA 完成回呼），絕不會直接從 `lvgl_flush_cb()` 呼叫。這樣可確保 LVGL 等待硬體完成後，才開始下一個繪圖週期。

`DISPLAY_SWAP_COLOR_FLAG` 是 `board_config.h` 中的編譯期常數。設定後，RGB565 的位元組順序會在 DMA 傳輸前被交換，以符合 ILI9341 的原生位元組順序。

### 7.2 螢幕快照功能

當啟用 `ESP3D_SNAPSHOT_FEATURE` 時，`lvgl_flush_cb()` 會在像素資料到達 SPI 匯流排之前將其攔截下來。快照會跨多次 flush 呼叫累積（LVGL 在 `LV_DISPLAY_RENDER_MODE_PARTIAL` 模式下會分區繪製），直到 `captured_pixels >= expected_pixels` 為止。

主要限制如下：

- **區塊大小**：像素資料以最多 120 位元組的區塊寫入，以符合嵌入式目標平台安全的堆疊緩衝區上限。
- **互斥鎖**：`g_snapshot.mutex` 會以零逾時方式嘗試取得（`xSemaphoreTake(..., 0)`）。若互斥鎖無法取得，flush 仍會繼續進行但不寫入資料，讓 LVGL 不會被阻塞。
- **錯誤回覆**：任何 `fwrite` 失敗都會設定 `g_snapshot.error = true` 與 `g_snapshot.ongoing = false`，乾淨地終止擷取程序，且不影響顯示管線。
- **像素格式**：於執行期由 `sizeof(lv_color_t)` 推導而來——RGB565 為 2 位元組，ARGB8888 為 4 位元組。

---

## 8. Activity Manager 整合

所有五個輸入回呼在處理任何事件之前，都會先查詢 **activity manager**。這在所有輸入類型之間建立了統一螢幕喚醒機制。

```mermaid
flowchart TD
    INPUT["偵測到輸入事件\n（觸控／按鈕／編碼器／開關／電位器）"] --> APE["activity_process_event()"]

    APE -- "回傳 true\n（系統已處於活動狀態）" --> NORMAL["將事件轉發給 LVGL\n視為一般 UI 事件"]
    APE -- "回傳 false\n（系統正在休眠／剛甦醒）" --> CONSUME[" consumes 此事件\n（向 LVGL 回報 RELEASED）\n切勿轉發給 UI"]

    CONSUME --> WAKE["螢幕甦醒\n首次輸入被靜默捨棄"]
    NORMAL --> UI["活動中的畫面接收事件"]
```

每種輸入類型的活動檢查節流方式略有不同：

| 輸入 | 何時呼叫 `activity_process_event()` |
|-------|------------------------------------------|
| 觸控 | 每次按壓狀態轉換時（未按下 → 按下） |
| 按鈕 | 每次按壓狀態轉換時；放開時若該次按壓不是喚醒動作則也會呼叫 |
| 編碼器 | 每 100 ms 視窗內最多一次 |
| 開關 | 每次有效的按下狀態轉換時；無效（多段位）狀態會完全跳過 |
| 電位器 | 僅在偵測到超過自適應閾值的實際變化時 |

關於 `activity_manager_init()` 與 `activity_process_event()` 的實作細節，請參見 [`activity_manager`](esp3d_activity_manager.md)。

---

## 9. 自訂 LVGL 事件

此 BSP 註冊了三個在專案中所有其他開發板 BSP 都沒有的 LVGL 事件代碼：

| 事件代碼 | 觸發時機 | 負載（`user_data`） |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | 開關通道轉為啟用 | `control_event_t *`，其中 `family_id = CONTROL_FAMILY_SWITCH`、`btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | 開關通道轉為未啟用 | 相同 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 電位器跨越自適應閾值 | `control_event_t *`，其中 `steps = 0..100` |

這些代碼由 `control_events_init()` 使用 `lv_event_register_id()` 註冊，該函式會傳回大於 `LV_EVENT_LAST` 的唯一整數。這些全域值在 `control_types.h` 中以 `extern` 宣告，並对所有畫面可見。

**在畫面中的用法：**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

這些事件的主要消費者：[`cnc_shared_screens`](cnc_shared.md)（`jog_screen`、`status_screen`、`macros_screen`）。

---

## 9b. a14 主機板變更

| 檔案 | 變更 |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15（提示音工作週期＝音量，1–50 %，50 為最大聲）。由 50 調降：SC8002B 放大器在快速重複按鍵嗶聲時出現的電流峰值，疑似會造成 BROWNOUT 重置（2026-11-01，尚未在硬體上確認）。 |
| `buzzer_def.h` | `.duty_percent = BUZZER_PWM_DUTY_PERCENT` 傳遞給 `buzzer_configure()`（請參見 [bsp_buzzer.md](bsp_buzzer.md)）。 |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**。在優先權 0 時，TX 排空（每次 jog 與命令的最後一跳）只能在核心 1 上 LVGL（15）與 gcode host（14）之後剩下的時間裡執行：實測每次 jog 有 10–40 ms 的排程延遲，且在 UART 重試迴圈啟動時還要多出最多 500 ms。設為 13 可讓它維持在主機與 LVGL 之下，但能在它們之後立即被排程；此任務每次迴圈仍會休眠 10 ms，因此不會造成其他任務挨餓（延遲稽核 2026-10-17，風險 B2）。 |
| `lv_conf.h` | 已針對 LVGL 9.6 重新產生（sdkconfig 檔案中設有 `CONFIG_LV_CONF_SKIP=n`，請參見 [Board_Support_Packages.md](Board_Support_Packages.md)）。 |

PiBot 8 MB 分割區配置（3 MB 應用程式槽、`ui_resources` 位於 0x620000、factory 位於 0x780000）說明於 [Board_Support_Packages.md](Board_Support_Packages.md)。

---

## 10. 功能旗標

所有選用的硬體都由 `board_config.h`（或 `sdkconfig`）中定義的編譯期旗標控制。BSP 在任意的旗標組合下都能順利編譯：

| 旗標 | 防護範圍 |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | 整個顯示與 LVGL 子系統 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 背光 PWM 初始化 |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`、`touch_read_cb`、`touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`、`button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`、`encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`、`switch_indev`、`LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`、`potentiometer_indev`、`LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | `lvgl_flush_cb` 與 `snapshot_state_t` 中的 Snapshot 區塊 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 配置 `lvgl_buf2`（DMA 雙緩衝區） |
| `ENCODER_INVERT_ROTATION` | 交換編碼器的順時針／逆時針方向 |

建置變體的組合由 [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) 管理。

---

## 11. 相依性

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| 相依性 | 用途 |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | ILI9341 SPI 面板驅動程式與背光驅動程式 |
| [`touch_drivers`](touch_drivers.md) | FT6336U 電容式觸控驅動程式 |
| [`communication_bus_drivers`](bus_drivers.md) | 觸控控制器共用的 I2C 匯流排初始化 |
| [`physical_input_drivers`](physical_input.md) | 編碼器（PCNT）、GPIO 按鈕、4 段開關、電位計（ADC） |
| [`buzzer_driver`](buzzer.md) | 蜂鳴器音調輸出 |
| [`activity_manager`](esp3d_activity_manager.md) | 螢幕逾時與喚醒管理 |
| ``lvgl_system`` | LVGL 核心、顯示、indev、事件與計時器子系統 |
| `esp_lcd` (ESP-IDF) | LCD 面板 IO 抽象層與 DMA 完成回呼 |
| `esp_timer` (ESP-IDF) | 驅動 `lv_tick_inc` 的高解析度 tick 計時器 |
| `FreeRTOS` (ESP-IDF) | snapshot 狀態中使用的 `SemaphoreHandle_t` 互斥鎖 |

---

## 12. 相關模組

| 模組 | 關係 |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | 相同硬體的出廠測試應用程式；使用自己輕量的 ILI9341 驅動程式（`ili9341.c`），不使用 LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | 具按鈕觸發 OTA 救援功能的自訂開機載入程式（`is_button_pressed`、`backup_and_erase_otadata`、`beep_confirm`） |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | 控制編入哪些功能標記的建置腳本（`build_one.py`、`variants.py`、`common.py`） |
| [`bsp`](bsp.md) | 所有其他開發板 BSP——用於了解哪些部分是共通的（觸控、顯示、按鈕），哪些是本開發板特有的（編碼器、開關、電位計） |
| [`cnc_shared_screens`](cnc_shared.md) | `LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_POTENTIOMETER_CHANGED` 以及 `control_event_t` 負載的主要使用端 |
| ``lvgl_system`` | 擁有 `esp3d_snapshot_deinit()` 與 `lv_timer_pause_all/resume_all`，與 snapshot 擷取功能搭配使用 |
| [`activity_monitoring`](activity_monitoring.md) | UI 端的活動監控，與 BSP 端的 `activity_manager` 整合相互補充 |


## 設計文件（儲存庫）

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
