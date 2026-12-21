---
title: "BSP 實體輸入"
---

# BSP 實體輸入

`bsp_physical_inputs` 模組提供 PiBot CNC Pendant（`pibot_pendant_v1_0`）實體輸入裝置的低階驅動程式。它將四種不同的硬體週邊——按鈕、旋轉編碼器、類比電位器與 4 段旋轉開關——抽象化為一致的「設定／讀取」API，供 BSP 層使用。

這些驅動程式位於輸入堆疊的最底層：它們負責硬體週邊的生命週期（GPIO、PCNT、ADC），並對外提供簡單的讀取函式。BSP 的 board-init 回呼會將這些讀取結果轉譯為 LVGL 輸入裝置事件，並以具型別的 `control_event_t` 結構路由至目前的畫面。

---

## 模組在 HAL 中的位置

```mermaid
graph TD
    subgraph Application["應用層"]
        CNC["CNC 畫面<br/>（狀態、jog、巨集…）"]
    end

    subgraph BSP["BSP 層 - pibot_pendant_v_1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ 自訂 LVGL 事件"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - 實體輸入驅動程式"]
        BTN["phy_buttons<br/>GPIO 去抖動讀取"]
        ENC["phy_encoder<br/>PCNT 正交解碼"]
        POT["phy_potentiometer<br/>ADC 單次轉換 + 濾波"]
        SW["phy_switch<br/>GPIO 位置解碼"]
    end

    subgraph HW["ESP32 硬體週邊"]
        GPIO["GPIO"]
        PCNT["PCNT 單元"]
        ADC["ADC 單次轉換"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **Board scope:** These drivers are used exclusively by `pibot_pendant_v1_0`. Touchscreen-only boards (e.g. `esp32s3_8048s043c`, `esp32_2432s028r`) do not instantiate any `phy_*` driver. See [bsp_board_initialization.md](bsp_board_initialization.md) for the full board-init context and [bsp_bsp_control_events.md](bsp_bsp_control_events.md) for the event routing layer.

---

## 元件架構

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>設定 / 讀取"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>設定 / 讀取 / 解除初始化"]
            EI["phy_encoder.c<br/>PCNT + ISR 佇列"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>設定 / 讀取"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>設定 / 讀取 / get_state"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

每個子驅動程式都遵循相同的模式：

| 檔案 | 角色 |
|---|---|
| `phy_<device>_config.h` | 設定結構（引腳、時序、ADC 參數） |
| `phy_<device>.h` | 公開 API 宣告 |
| `phy_<device>.c` | 實作；保存靜態硬體狀態 |

---

## 驅動程式參考

### phy_buttons — 按鈕

**檔案：** `hardware/common/drivers/phy_buttons/`

#### 設定

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| 函式 | 說明 |
|---|---|
| `phy_buttons_configure(config)` | 依設定初始化 GPIO 引腳 |
| `phy_buttons_read(bool states[3])` | 單次讀取全部 3 個按鈕並去抖動；按下時設定 `states[i] = true` |

#### 行為說明
- 三個按鈕在一次呼叫中一併讀取；BSP 分兩趟分別處理「按下」與「放開」的狀態變化，避免遺失多按鈕事件。
- `active_low = true` 是 Pendant 硬體的預設值（按鈕按下時將 GPIO 拉至 GND，並啟用內部上拉電阻）。

---

### phy_encoder — 旋轉編碼器

**檔案：** `hardware/common/drivers/phy_encoder/`

#### 設定

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| 函式 | 說明 |
|---|---|
| `phy_encoder_configure(config)` | 建立 PCNT 單元、兩個正交通道、毛刺濾波器、觸發點回呼，並開始計數 |
| `phy_encoder_read(int32_t *steps)` | 回傳自上次呼叫以來的增量脈數；清除 PCNT 計數器 |
| `phy_encoder_get_total_steps(int32_t *total)` | 回傳自初始化以來累計的絕對脈數 |
| `phy_encoder_reset_steps()` | 將累計計數器歸零並清除 PCNT 單元 |
| `phy_encoder_get_config(config)` | 將目前生效的設定複製到呼叫者提供的結構 |
| `phy_encoder_deinit()` | 停止、停用並刪除 PCNT 單元；釋放事件佇列 |

#### 內部實作：PCNT 正交解碼

```mermaid
sequenceDiagram
    participant HW as "編碼器引腳（A、B）"
    participant PCNT as "PCNT 單元（ESP-IDF）"
    participant ISR as "encoder_pcnt_on_reach (ISR)"
    participant Q as "FreeRTOS 佇列"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: A/B 上的邊緣變化
    PCNT->>PCNT: 正交解碼（每脈 ±1，4X 模式）
    PCNT-->>ISR: 到達觸發點（高／低上限）
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: 清空觸發事件 → 若到達上限則重設
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: 增量脈數
```

- **4X mode** — both edges of A and B are counted, giving 4 pulses per mechanical detent.
- **Limit watch-points** (`pcnt_high_limit`, `pcnt_low_limit`) fire an ISR when the counter wraps; the ISR enqueues the event so `phy_encoder_read()` can reset the accumulator on the next poll.
- **Glitch filter** — a 500 ns hardware filter (hardcoded, overrides `pcnt_glitch_ns`) suppresses contact bounce at the PCNT level.
- **Interrupt priority 1** is used to keep encoder IRQ latency low without conflicting with higher-priority peripherals.

---

### phy_potentiometer — 類比電位器

**Files:** `hardware/common/drivers/phy_potentiometer/`

#### Configuration

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| 函式 | 說明 |
|---|---|
| `phy_potentiometer_configure(config)` | 以指定的通道與衰減設定初始化 ADC 單次轉換控制代碼 |
| `phy_potentiometer_read(uint32_t *value)` | 回傳原始 ADC 讀值（12 位元時為 0–4095）；當 `filter_enabled = true` 時套用多點取樣平均 |

#### 在 BSP 中的使用

BSP 的 `potentiometer_read_cb` 會將 0–4095 的原始值對應為 0–100，並套用**自適應雜訊門檻**：

| 條件 | 套用的門檻 |
|---|---|
| 經過 `POT_INACTIVITY_THRESHOLD_MS` 沒有任何變化 | `POT_WAKE_THRESHOLD_MAPPED`（較高——避免 ADC 雜訊造成喚醒） |
| 偵測到方向反轉（使用中） | 1（超高靈敏度） |
| 遞減方向（使用中） | 2 |
| 遞增方向（使用中） | 3 |

當超過門檻時，BSP 會觸發 `LV_EVENT_POTENTIOMETER_CHANGED`，並將 `control_event_t.steps` 設為對應後的 0–100 值。

在 CNC 狀態畫面（`status_screen.cpp`）中，電位器被用作**檢視選擇器**，可在位置／倍率／規畫器（planner）資料檢視之間循環切換。畫面層級的用法請參見 [cnc_common_screens.md](cnc_shared.md)。

---

### phy_switch — 4 段旋轉開關

**檔案：** `hardware/common/drivers/phy_switch/`

#### 設定

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| 函式 | 說明 |
|---|---|
| `phy_switch_configure(config)` | 依設定初始化 GPIO 引腳 |
| `phy_switch_read(bool *states)` | 解碼目前位置；以 one-hot 方式填入 `states[4]`（只有 `states[pos] = true`）；引腳組合不合法（切換過程中的雜訊）時回傳 `ESP_ERR_INVALID_RESPONSE` |
| `phy_switch_get_state(uint32_t *key_code)` | 回傳目前位置索引（0–3） |

#### 行為說明
- **3 支 GPIO 引腳 → 4 個位置**，採用二元編碼。無效組合（非位置 0–3 的合法 3 位元樣式）會回傳 `ESP_ERR_INVALID_RESPONSE`。
- BSP 會忽略無效的回傳值且不呼叫 `activity_process_event()`，避免在位置切換過程中造成畫面的誤喚醒。
- 開關事件會驅動 jog 畫面與巨集畫面中的軸向／步進量選擇。請參見 [cnc_common_screens.md](cnc_shared.md)。

---

## 資料流：從實體輸入到 LVGL 畫面

```mermaid
flowchart TD
    subgraph HW["硬體"]
        BTN_HW["按鈕<br/>GPIO x3"]
        ENC_HW["編碼器<br/>GPIO A/B → PCNT"]
        POT_HW["電位器<br/>GPIO → ADC"]
        SW_HW["旋轉開關<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - LVGL 輸入裝置回呼"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["LVGL 事件派送"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["目前的 LVGL 畫面"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|喚醒檢查| ACT
    ECB -->|喚醒檢查| ACT
    PCB -->|喚醒檢查| ACT
    SCB -->|僅有效狀態| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## 控制事件結構

四個驅動程式都透過 BSP 中定義的共用型別 `control_event_t` 回報：

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

自訂的 LVGL 事件代碼是在啟動時由 `control_events_init()` 註冊：

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

標準的 LVGL 事件（`LV_EVENT_PRESSED`、`LV_EVENT_RELEASED`、`LV_EVENT_KEY`）則分別沿用為按鈕與編碼器的事件。

完整的控制事件分類與註冊生命週期，請參見 [bsp_bsp_control_events.md](bsp_bsp_control_events.md)。

---

## 編碼器自適應速率節流

BSP 的編碼器回呼會依據使用者轉動的速度來節流輸出速率，在避免 LVGL 佇列飽和的同時，讓快速轉動時的反應維持流暢：

```mermaid
flowchart TD
    R["phy_encoder_read() → clicks ≠ 0"]
    T["量測 time_since_last（ms）"]
    S1{"≥ SLOW 門檻？"}
    S2{"≥ NORMAL 門檻？"}
    S3{"≥ FAST 門檻？"}

    R --> T --> S1
    S1 -- 是 --> I1["min_interval = 80 ms"]
    S1 -- 否 --> S2
    S2 -- 是 --> I2["min_interval = 40 ms"]
    S2 -- 否 --> S3
    S3 -- 是 --> I3["min_interval = 20 ms"]
    S3 -- 否 --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval？"}
    CHK -- 是 --> SEND["最多發送 5 個 LV_EVENT_KEY 事件<br/>（每次 step = ±1，direction = LV_KEY_LEFT/RIGHT）"]
    CHK -- 否 --> SKIP["跳過（data->state = RELEASED）"]
```

- Maximum 5 events per callback call prevents cascading LVGL queue buildup on fast turns.
- The `ENCODER_INVERT_ROTATION` compile-time flag negates `clicks` before direction mapping, allowing physical mounting in either orientation without driver changes.

---

## Wake-up Integration

All four BSP callbacks participate in the **activity manager** to support screen dim/sleep functionality:

```mermaid
sequenceDiagram
    participant DRV as "phy_* 驅動程式"
    participant CB as "BSP 讀取回呼"
    participant AM as "activity_process_event()"
    participant UI as "目前的 LVGL 畫面"

    CB->>DRV: 讀取硬體狀態
    DRV-->>CB: 狀態已變更
    CB->>AM: activity_process_event()
    alt 系統處於休眠狀態
        AM-->>CB: 回傳 false（喚醒事件）
        CB->>CB: 消費此輸入——不要傳送至 UI
        Note over CB: 避免喚醒時誤觸點動／動作
    else 系統本來就已喚醒
        AM-->>CB: 回傳 true
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**關鍵差異：** `phy_switch_read()` 在遇到無效的 GPIO 組合（機械切換過程中的雜訊）時會回傳 `ESP_ERR_INVALID_RESPONSE`。在這種情況下，BSP 的 `switch_read_cb` 會完全跳過 `activity_process_event()`，避免開關在位置間彈跳時造成誤喚醒。

---

## 編碼器 PCNT 生命週期

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        建立 PCNT 單元
        掛載兩個正交通道
        設定毛刺濾波器（500 ns）
        Watch point：上限 + 下限
        註冊 ISR 回呼
        建立佇列（深度 10）
        清除並啟動計數器
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + clear [每次讀取]
    Counting --> LimitHit : Watch point 觸發 → ISR → 佇列
    LimitHit --> Counting : phy_encoder_read() 清空佇列 → 重置累加器
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        狀態變數歸零
    end note
```

---

## 開發板支援矩陣

| 開發板 | 按鈕 | 編碼器 | 電位計 | 開關 | 觸控 |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

所有開發板的觸控控制器驅動程式都在 [bsp_touch_controllers.md](bsp_touch_controllers.md) 中說明。

---

## ESP-IDF 週邊使用摘要

| 驅動程式 | ESP-IDF 週邊 | 主要 API |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`、`gpio_get_level()` |
| `phy_encoder` | PCNT（脈衝計數器單元） | `pcnt_new_unit()`、`pcnt_new_channel()`、`pcnt_unit_register_event_callbacks()`、`pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC Oneshot | `adc_oneshot_new_unit()`、`adc_oneshot_config_channel()`、`adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`、`gpio_get_level()` |

> **記憶體備註：** 所有驅動程式狀態都保存在靜態變數中。`phy_encoder_configure()` 之後不會再進行堆積配置（該函式會為 PCNT 事件配置一個深度為 10 的 FreeRTOS 佇列）。這符合專案中「關鍵路徑應避免執行期堆積配置」的約束。完整的配置策略請見 `docs/guides/esp32_memory_constraints.md`。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 承載 BSP 的 `board_init()`，由它呼叫 `phy_*_configure()` 並註冊 LVGL indev 回呼 |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | 定義 `control_event_t`、`control_family_t`，以及本模組呼叫端所使用的自訂 LVGL 事件 ID |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 電容式／電阻式觸控並行的輸入子系統；共用相同的 BSP `board_init` 生命週期 |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | 觸控控制器所使用的 I2C/SPI 匯流排驅動程式；`phy_*` 驅動程式對其無直接相依 |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | 通用 ADC 感測器驅動程式；`phy_potentiometer` 是相同 ADC oneshot 模式的特殊化實例 |
| [cnc_common_screens.md](cnc_shared.md) | 使用按鈕、編碼器、電位計與開關所產生之 `control_event_t` 事件的 CNC 介面畫面 |
