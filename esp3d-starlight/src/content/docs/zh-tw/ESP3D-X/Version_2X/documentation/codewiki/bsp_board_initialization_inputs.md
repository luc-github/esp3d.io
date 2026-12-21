---
title: "BSP 開發板初始化 — 實體輸入"
---

# BSP 開發板初始化 — 實體輸入

## 總覽

`bsp_board_initialization_inputs` 模組包含四個 LVGL 輸入裝置（indev）讀取回呼函式，負責在 **PiBot CNC Pendant v1.0** 開發板上，將原始實體硬體狀態橋接進 LVGL 的事件系統。在多開發板韌體中，只有這個開發板包含此模組，因為它是唯一除了觸控螢幕之外，還配備完整實體控制面板的目標。

此處定義的四個回呼函式為：

| 回呼函式 | 條件編譯 | 實體裝置 | LVGL indev 類型 |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 個按壓按鈕 | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 旋轉式正交編碼器 | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | 4 位置選擇開關 | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 類比電位器（ADC） | `LV_INDEV_TYPE_POINTER` |

四個回呼函式共用相同的設計契約：

1. **讀取**：從底層實體驅動程式讀取原始硬體狀態（請參見 [bsp_physical_inputs.md](bsp_physical_inputs.md)）。
2. **驗證**：以邊緣偵測驗證狀態變化 — 只有狀態轉換會觸發事件，持續的電平不會。
3. **閘控**：事件會經過 `activity_manager` 閘控，使顯示逾時後的第一個輸入能喚醒螢幕，而不觸發功能性動作。
4. **派送**：透過 `lv_obj_send_event()`，將具型別的 `control_event_t` 資料負載派送至作用中的 LVGL 畫面。

這些回呼函式在 `init_lvgl()` 內部*註冊*（請參見 [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)），而它們所使用的自訂 LVGL 事件代碼則由 `control_events_init()` 註冊（請參見 [bsp_bsp_control_events.md](bsp_bsp_control_events.md)）。

---

## 模組位置

| 屬性 | 值 |
|---|---|
| **原始碼檔案** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **開發板** | 僅 `pibot_pendant_v1_0` |
| **上層模組** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **同層模組** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)、[bsp_board_initialization_display.md](bsp_board_initialization_display.md)、[bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **實體驅動程式** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **事件類型** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## 架構總覽

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["輸入回呼函式（此模組）"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["實體輸入驅動程式\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["LVGL Indev 框架"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["應用層"]
        AM["activity_manager\nactivity_process_event()"]
        AS["作用中的 LVGL 畫面\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "read_cb 輪詢" --> BRC
    EINDEV -- "read_cb 輪詢" --> ERC
    SINDEV -- "read_cb 輪詢" --> SRC
    PINDEV -- "read_cb 輪詢" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## 資料流程

```mermaid
flowchart LR
    HW["實體硬體\nGPIO / PCNT / ADC"]

    subgraph PHY["phy_* 驅動程式"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["BSP 回呼（本模組）"]
        BRC["button_read_cb\n邊緣偵測 x3\n喚醒閘控\npress_duration 追蹤"]
        ERC["encoder_read_cb\n自適應速度節流\n翻轉反轉選項\n每次輪詢最多 5 個事件"]
        SRC["switch_read_cb\n邊緣偵測 x4\n拒絕無效狀態"]
        PRC["potentiometer_read_cb\nADC 對應至 0..100\n自適應閾值\n方向追蹤"]
    end

    subgraph EVENTS["派送至目前畫面的 LVGL 事件"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\n喚醒仲裁"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## `control_event_t` 資料負載

四個回呼函式都會填滿一個 `control_event_t` 結構，並將其作為 LVGL 事件的使用者資料指標傳遞。接收事件的畫面會檢查 `family_id`，以便在有多種 indev 類型同時作用時，辨識輸入來源。

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| 回呼函式 | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | 自按下起經過的毫秒數 |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 或 -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## 回呼函式詳細說明

### `button_read_cb`

**條件編譯：** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**管理：** 3 個按壓按鈕（索引 0、1、2）  
**LVGL indev 類型：** `LV_INDEV_TYPE_BUTTON`

此回呼函式在單一次 LVGL 輪詢中，對全部三個按鈕進行完整的邊緣偵測。它刻意**先處理所有放開邊緣，再處理所有按下邊緣**，以避免兩者發生在同一個輪詢視窗時遺失狀態轉換。

#### 狀態變數

| 變數 | 用途 |
|---|---|
| `last_states[3]` | 每個按鈕的上一次狀態（邊緣偵測） |
| `button_consumed_for_wakeup[3]` | 標記曾造成喚醒的按下事件 — 其配對的放開事件也會被一併抑制 |
| `press_start_time[3]` | 每次按下開始的時間戳記（ms），用於在放開時計算 `press_duration` |
| `button_events[3]` | 每個按鈕預先配置的 `control_event_t`；`btn_id` = 0/1/2，`family_id` = `CONTROL_FAMILY_BUTTONS` |

#### 處理流程

```mermaid
flowchart TD
    A["呼叫 button_read_cb"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["return - 無事件"]
    B -- "ESP_OK" --> C

    C["第 1 遍：掃描所有按鈕尋找 RELEASE\nlast=pressed 且 current=released"] --> D{{"按鈕 i\n發現狀態轉換？"}}
    D -- "是" --> E{"consumed_for_wakeup[i]？"}
    E -- "是" --> F["清除旗標\n跳過放開事件"]
    E -- "否" --> G["activity_process_event()\n計算 press_duration\n傳送 LV_EVENT_RELEASED 與 control_event_t"]
    D -- "否" --> H["繼續進行第 2 遍"]
    F --> H
    G --> H

    H["第 2 遍：掃描所有按鈕尋找 PRESS\nlast=released 且 current=pressed"] --> I{{"按鈕 i\n發現狀態轉換？"}}
    I -- "是" --> J{"activity_process_event()\n傳回 true？"}
    J -- "true（作用中）" --> K["記錄 press_start_time\n傳送 LV_EVENT_PRESSED 與 control_event_t"]
    J -- "false（喚醒）" --> L["設定 consumed_for_wakeup[i]=true\n抑制事件"]
    I -- "否" --> M["結束"]
    K --> M
    L --> M
```

#### 事件派送

| LVGL Event | Condition |
|---|---|
| `LV_EVENT_PRESSED` | Rising edge, system was already active |
| `LV_EVENT_RELEASED` | Falling edge, press was not a wake-up |

---

### `encoder_read_cb`

**Guard:** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**Manages:** Single quadrature rotary encoder (ESP32 PCNT-based)  
**LVGL indev type:** `LV_INDEV_TYPE_ENCODER`

The encoder driver accumulates pulse counts between polls. This callback converts the accumulated count into throttled `LV_EVENT_KEY` events using an adaptive speed system that reduces latency for fast spins while still filtering noise at slow speeds.

#### 自適應速度閾值

| `time_since_last` | Applied `min_interval` | Effect |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Slow turn — relaxed gating |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Normal turn |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Fast turn |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | Very fast — minimal suppression |

At most **5 events** are generated per poll cycle to prevent LVGL queue saturation during rapid spins.

#### 處理流程

```mermaid
flowchart TD
    A["呼叫 encoder_read_cb"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED，return"]
    B -- "clicks != 0" --> C

    C["活動節流：100 ms 視窗"] --> D{"activity_process_event()\n是否喚醒？"}
    D -- "喚醒（false）" --> Z2["忽略所有編碼器事件\ndata->RELEASED，return"]
    D -- "作用中（true）" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 ms？"}
    F -- "是" --> Z3["跳過：太快\ndata->RELEASED，return"]
    F -- "否" --> G

    G["依據 time_since_last\n選取 min_interval"] --> H{"time_since_last\n>= min_interval？"}
    H -- "否" --> Z4["跳過\ndata->RELEASED，return"]
    H -- "是" --> I

    I["套用 ENCODER_INVERT_ROTATION 旗標\nstep = +/-1、key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["迴圈：傳送 N 次 LV_EVENT_KEY\n並設定 control_event_t.steps = step"]
    J --> K["每個事件後更新 last_output_time"]
```

#### 派送的事件

| LVGL 事件 | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY`（順時針） | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY`（逆時針） | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**條件編譯：** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**管理：** 4 位置選擇開關（索引 0、1、2、3）  
**LVGL indev 類型：** `LV_INDEV_TYPE_BUTTON`

選擇開關將實體位置編碼為四個 GPIO 中恰好有一個處於作用狀態。回呼函式會驗證讀取值、拒絕無效狀態（例如機械彈跳期間有多個位置同時作用），並在位置變更時觸發一次按下事件，以及在舊位置取消作用時觸發一次放開事件。

> **重要：** 無效狀態（`ESP_ERR_INVALID_RESPONSE`）會被靜默丟棄，*不會*呼叫 `activity_process_event()`。這可避免在機械開關切換期間造成顯示畫面誤喚醒。

#### 處理流程

```mermaid
flowchart TD
    A["呼叫 switch_read_cb"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["記錄警告\n不觸發 activity\nreturn"]
    B -- "其他 ESP_ERR" --> E2["記錄錯誤並 return"]
    B -- "ESP_OK" --> C

    C["掃描 RELEASE\nlast=true 且 current=false"] --> D{{"位置 i 已放開？"}}
    D -- "是" --> F["傳送 LV_EVENT_SWITCH_RELEASED\nlast_states[i]=false\nreturn"]
    D -- "不符" --> G

    G["掃描 PRESS\nlast=false 且 current=true"] --> H{{"位置 i 已按下？"}}
    H -- "是" --> I["activity_process_event()\n傳送 LV_EVENT_SWITCH_PRESSED\nlast_states[i]=true\nreturn"]
    H -- "不符" --> Z["無變化"]
```

#### 觸發的事件（執行期註冊的自訂代碼）

| LVGL 事件 | 註冊者 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 由 `control_events_init()` 透過 `lv_event_register_id()` 註冊 |
| `LV_EVENT_SWITCH_RELEASED` | 由 `control_events_init()` 透過 `lv_event_register_id()` 註冊 |

---

### `potentiometer_read_cb`

**防護條件：** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**管理對象：** ESP32 ADC 通道上的類比電位器  
**LVGL indev 類型：** `LV_INDEV_TYPE_POINTER`

電位器提供連續的 12 位元 ADC 讀值（0–4095），並映射為 0–100 的整數範圍。ADC 讀值含有熱雜訊與電氣雜訊，可能在穩定的機械位置上產生震盪。此回呼函式使用自適應門檻值：在 actively 使用時收緊、在閒置時放寬，以將真正的移動與雜訊區分開來。

#### 自適應門檻值邏輯

| 條件 | 門檻值 | 理由 |
|---|---|---|
| 閒置超過 `POT_INACTIVITY_THRESHOLD_MS` 之後 | `POT_WAKE_THRESHOLD_MAPPED`（高） | 靜止時的雜訊不得喚醒螢幕 |
| 方向反轉（使用中） | 1 | 立即捕捉反轉，讓介面反應靈敏 |
| 使用中的下降（100 到 0） | 2 | 下降時稍微靈敏一些 |
| 使用中的上升（0 到 100） | 3 | 上升時使用標準門檻值 |

#### 處理流程

```mermaid
flowchart TD
    A["呼叫 potentiometer_read_cb"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\n驅動層無變化" --> Z["data->RELEASED, return"]
    B -- "其他 ESP_ERR" --> E2["記錄錯誤\ndata->RELEASED, return"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"第一次讀取\n初始化?"}
    D -- "是" --> INIT["儲存 last_mapped_value = mapped\n儲存 last_activity_time = now\n回傳 RELEASED"]
    D -- "否" --> E

    E["delta = mapped - last_mapped_value\n偵測方向變化"] --> F

    F{"閒置時間 > POT_INACTIVITY_THRESHOLD_MS?"}
    F -- "是" --> G["threshold = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "否" --> H{"方向改變?"}
    H -- "是" --> I["threshold = 1"]
    H -- "否, delta < 0" --> J["threshold = 2"]
    H -- "否, delta >= 0" --> K["threshold = 3"]

    G & I & J & K --> L{"abs(delta) >= threshold?"}
    L -- "否" --> Z2["data->RELEASED"]
    L -- "是" --> M["更新 last_activity_time\nactivity_process_event()\ncontrol_event_t.steps = mapped\n發送 LV_EVENT_POTENTIOMETER_CHANGED\n更新 last_mapped_value + direction"]
```

#### 事件派送（執行階段註冊的自訂代碼）

| LVGL Event | Registered by | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` via `lv_event_register_id()` | Mapped value 0–100 |

---

## Activity Manager 整合

Every callback integrates with `activity_process_event()` from the `esp3d_activity_manager` component. The function simultaneously resets the inactivity timer **and** returns a boolean that indicates whether the system was already awake:

- `true` — system was active; process the event normally and forward it to the UI.
- `false` — this event *caused* the wake-up; consume it silently, do not forward to the UI.

```mermaid
sequenceDiagram
    participant LVGL as LVGL tick
    participant CB as 輸入回呼
    participant AM as activity_manager
    participant SCR as 使用中畫面

    Note over LVGL,SCR: 顯示逾時，畫面進入休眠
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false（原本休眠，現在已喚醒）
    CB->>CB: 將事件標記為 consumed_for_wakeup
    CB-->>LVGL: data->RELEASED（事件已抑制）

    Note over LVGL,SCR: 一般正常使用
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true（已處於活動狀態）
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

開關回呼函式在無效狀態下**不會**呼叫 `activity_process_event()`，以避免機械彈跳時因雜訊而誤喚醒。

---

## LVGL Indev 註冊總覽

下表彙整了每個 indev 在 `init_lvgl()` 中的設定方式。按鈕與開關的 indev 使用虛設的座標點 `{-1, -1}`，因為事件路由是透過 `lv_obj_send_event()` 手動完成的，從而繞過 LVGL 內部由按鈕到座標點的命中測試。

| Indev 控制代碼 | `lv_indev_type_t` | `read_cb` | 額外設定 |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` 全部設為 `{-1, -1}` |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` 全部設為 `{-1, -1}` |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## 編譯時期功能防護條件

每個回呼函式及其相對應的 indev 註冊都各自包裹在功能防護條件中，使 `pibot_pendant_v1_0` 目標可以在啟用任何實體輸入子組合的情況下建置。

```mermaid
graph LR
    subgraph Guards["功能防護條件 - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ button_indev 註冊"]
    F2 --> ERC["encoder_read_cb\n+ encoder_indev 註冊"]
    F3 --> SRC["switch_read_cb\n+ switch_indev 註冊"]
    F4 --> PRC["potentiometer_read_cb\n+ potentiometer_indev 註冊"]
```

---

## 初始化序列上下文

These callbacks are registered as the last hardware step inside `init_lvgl()`, which is itself called near the end of `board_init()`. `control_events_init()` must run *after* `init_lvgl()` because `lv_event_register_id()` requires LVGL to be initialised first.

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as 顯示驅動程式
    participant PHY as phy_* 驅動程式
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [if TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [if BUTTONS]
    BI->>PHY: phy_encoder_configure()        [if ENCODER]
    BI->>PHY: phy_switch_configure()         [if SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [if POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [if BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: 註冊 button_read_cb、<br/>encoder_read_cb、<br/>switch_read_cb、<br/>potentiometer_read_cb<br/>作為 LVGL indev 的讀取回呼函式
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() 用於<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: 完成
    BI-->>APP: ESP_OK
```

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 上層模組 — `board_init()` 的協調流程、所有開發板的總覽 |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | 同層 — `init_lvgl()` 的實作；這些回呼函式的註冊位置 |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | 同層 — `lvgl_flush_cb`、`notify_lvgl_flush_ready`、顯示管線 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | 同層 — `touch_read_cb`、`init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | 實體驅動層：`phy_buttons`、`phy_encoder`、`phy_potentiometer`、`phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | `control_event_t` 型別、`control_events_init()`、自訂 LVGL 事件 ID |
