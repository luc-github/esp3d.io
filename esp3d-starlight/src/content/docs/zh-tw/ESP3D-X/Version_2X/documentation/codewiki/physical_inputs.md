---
title: "實體輸入模組"
---

# 實體輸入模組

## 簡介

**physical_inputs** 模組提供低階硬體驅動程式，供 CNC 手控器（pendant）電板上所使用的離散式非觸控輸入裝置使用。它是 BSP 層中唯一專門處理人工操作之機械控制件的子模組：按鈕、正交旋轉編碼器、多段位選擇開關，以及類比電位器。

每個驅動程式都是自成一體的：它對外提供 **設定（configure）／讀取（read）／去初始化（deinit）** 的生命週期，並保持與電板無關。與電板相關的接線細節（GPIO 編號、ADC 通道、上拉策略、去抖動時間等）會在執行期透過具型別的設定結構注入，使驅動程式程式碼得以在所有支援的電板變體之間共用。

此模組位於：

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## 架構總覽

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + 去彈跳\n3 個按鈕"]
        ENC["phy_encoder\nESP-IDF PCNT\n正交解碼"]
        POT["phy_potentiometer\nADC 單次轉換\n刷臂位置"]
        SWT["phy_switch\nGPIO + 去彈跳\n4 段選擇器"]
    end

    subgraph bsp["BSP 層 - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["LVGL 輸入裝置層"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(按鈕)"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n(電位器)"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(開關)"]
    end

    subgraph events["控制事件系統"]
        CE["control_event_t\n統一事件描述子"]
        CEI["control_events_init()\n自訂 LVGL 事件代碼"]
    end

    SCR["作用中畫面\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## 元件說明

### 1. `phy_buttons` — 實體按鍵

**檔案:** `phy_buttons_config.h`、`phy_buttons.h`、`phy_buttons.c`

管理最多 **3 個獨立的按鍵**,連接到 GPIO 引腳。驅動程式在內部處理去彈跳與有效位準極性,並對外提供簡單的布林值陣列讀取介面。

#### 設定結構

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| 欄位              | 類型         | 說明                                            |
|--------------------|--------------|--------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | GPIO 編號，每個按鈕一個（索引 0–2）               |
| `pullups_enabled`  | `bool`       | 啟用 ESP-IDF 內部上拉電阻                      |
| `debounce_ms`      | `uint32_t`   | 接觸彈跳過濾，通常為 20–50 ms              |
| `active_low`       | `bool`       | 按鈕接至 GND 時為 `true`；接至 VCC 側時為 `false`  |

#### API

| 函式 | 說明 |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | 初始化 GPIO 引腳與彈跳狀態 |
| `phy_buttons_read(bool states[3])` | 將目前的按下／放開狀態填入 `states[]` |
| `phy_buttons_deinit(void)` | 釋放 GPIO 資源 |

---

### 2. `phy_encoder` — 正交旋轉編碼器

**檔案：** `phy_encoder_config.h`、`phy_encoder.h`、`phy_encoder.c`

使用 ESP-IDF 的 **PCNT（Pulse Counter）** 週邊實作硬體加速的正交解碼。兩個 PCNT 通道會解碼兩個相位信號的上下緣（**4× 解析度**）。當計數器達到設定上限時，watch point 會觸發 ISR 回呼，確保快速旋轉絕不會被無聲地遺失。

#### 設定結構

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| 欄位 | 說明 |
|---|---|
| `pin_a` / `pin_b` | A 相與 B 相的 GPIO 連接（正交訊號對） |
| `steps_per_rev` | 供上層將原始脈衝數換算為轉數 |
| `pcnt_high_limit` / `pcnt_low_limit` | ISR 監聽點；PCNT 計數器到達這些限值時會自動清除，以防止計數回繞 |
| `pcnt_glitch_ns` | 硬體去抖動；預設 500 ns 可在雜訊抑制與靈敏度之間取得平衡 |

#### API

| 函式 | 說明 |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | 初始化 PCNT 單元、兩個通道、監聽點與 ISR 佇列 |
| `phy_encoder_read(int32_t *steps)` | 回傳自上次讀取以來的脈衝增量；並清除內部 PCNT 計數器 |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | 回傳自初始化以來累計的總步數 |
| `phy_encoder_reset_steps(void)` | 將總步數累計器歸零 |
| `phy_encoder_get_config(phy_encoder_config_t *)` | 將目前設定複製輸出 |
| `phy_encoder_deinit(void)` | 停止、停用並刪除 PCNT 單元；釋放 FreeRTOS 佇列 |

#### 內部 PCNT ISR 回呼常式

```c
// ISR context — sends the watch-point value to the FreeRTOS queue
static bool encoder_pcnt_on_reach(pcnt_unit_handle_t unit,
                                  const pcnt_watch_event_data_t *edata,
                                  void *user_ctx);
```

執行於 **ISR 內容（ISR context）**。它會透過 `xQueueSendFromISR` 將檢查點（watch-point）的值推入 `encoder_queue`。主程式的 `phy_encoder_read()` 會清空該佇列：若發現極限事件，便會重置 PCNT 計數器並清除 `accumulated_pulses`。

#### 4× 正交解碼 — 通道設定

```mermaid
graph LR
    subgraph ChanA["PCNT 通道 A（邊緣取 pin_a，電平取 pin_b）"]
        A1["上升緣 → +1\n當 pin_b = LOW 時"]
        A2["下降緣 → −1\n當 pin_b = LOW 時"]
        A3["反向動作\n當 pin_b = HIGH 時"]
    end
    subgraph ChanB["PCNT 通道 B（邊緣取 pin_b，電平取 pin_a）"]
        B1["上升緣 → +1\n當 pin_a = HIGH 時"]
        B2["下降緣 → −1\n當 pin_a = HIGH 時"]
        B3["反向動作\n當 pin_a = LOW 時"]
    end
    formula["4 個 PCNT 計數 = 1 次邏輯點擊\nclicks = accumulated_pulses / 4"]
```

任一封道上的每一個邊緣都會計入計數。`phy_encoder_read()` 會將原始的 PCNT 單位轉換為邏輯點擊數：

```c
int32_t new_clicks = accumulated_pulses / 4;
int32_t clicks     = new_clicks - encoder_steps; // delta since last read
```

---

### 3. `phy_potentiometer` — 類比電位器

**檔案：** `phy_potentiometer_config.h`、`phy_potentiometer.h`、`phy_potentiometer.c`

透過 ESP-IDF 的 **ADC oneshot** API，從電阻式電位器讀取連續的位置訊號。原始的 12 位元 ADC 數值會選擇性地在多次取樣之間進行平均，以降低雜訊後再回傳給呼叫端。

#### 設定結構

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| 欄位 | 說明 |
|---|---|
| `channel` | 依據開發板專屬的 ADC 通道對應，由 `pin` 對應而來 |
| `width` | `ADC_BITWIDTH_12` → 原始值範圍 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → 滿量程約 3.3 V（最常見） |
| `filter_enabled` / `filter_samples` | 多取樣平均；可降低 ADC 雜訊，但會增加延遲 |

#### API

| 函式 | 說明 |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | 初始化 ADC 單次取樣（oneshot）控制代碼並進行通道校正 |
| `phy_potentiometer_read(uint32_t *value)` | 讀取原始 ADC 值（0–4095）；若變化量低於驅動程式門檻值則回傳 `ESP_ERR_INVALID_RESPONSE` |
| `phy_potentiometer_deinit(void)` | 刪除 ADC 單次取樣控制代碼 |

---

### 4. `phy_switch` — 4 位置選擇開關

**檔案：** `phy_switch_config.h`、`phy_switch.h`、`phy_switch.c`

解碼 **3 線、4 位置旋轉選擇開關**，每個開關位置會啟動 3 個 GPIO 輸入的獨特組合。驅動程式在回報位置之前，會先驗證 GPIO 位元樣式是否為已知的有效狀態，並在機械切換的過渡狀態期間回傳 `ESP_ERR_INVALID_RESPONSE`。

#### 設定結構

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| 欄位 | 說明 |
|---|---|
| `pins[3]` | 每個引腳編碼 4 段狀態中的一個位元 |
| `pullups_enabled` | 啟用 GPIO 內部上拉電阻（滑動端在每個位置會將引腳拉至 GND） |
| `debounce_ms` | 防止機械觸點切換時產生錯誤的狀態跳變 |

#### API

| 函式 | 說明 |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | 初始化 GPIO 引腳 |
| `phy_switch_read(bool states[4])` | 將解碼後的 4 段狀態填入 `states[]`；引腳組合無效時回傳 `ESP_ERR_INVALID_RESPONSE` |
| `phy_switch_deinit(void)` | 釋放 GPIO 資源 |

> **重要：** BSP 的 `switch_read_cb` 會將 `ESP_ERR_INVALID_RESPONSE` 視為靜默忽略，對於無效狀態**不會**呼叫 `activity_process_event()`。這可避免機械觸點在位置間彈跳時，顯示器出現幽靈喚醒。

---

## 資料流

```mermaid
sequenceDiagram
    participant HW as 硬體（GPIO / ADC / PCNT）
    participant DRV as phy_* 驅動程式
    participant CB as *_read_cb (BSP)
    participant ACT as activity_manager
    participant LVGL as LVGL indev 計時器（~10 ms）
    participant SCR as 作用中畫面

    LVGL->>CB: 輪詢週期
    CB->>DRV: phy_*_read()
    DRV->>HW: 讀取 GPIO / PCNT 計數器 / ADC
    HW-->>DRV: 原始值
    DRV-->>CB: 處理後的狀態 / 變化量

    alt 輸入已變更（超過門檻值）
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = 正常 / false = 喚醒
        alt 正常運作
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else 喚醒週期（螢幕原本處於休眠）
            CB-->>LVGL: 靜默吞掉事件，不派發給 UI
        end
    else 無變化或無效狀態
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## 控制事件系統

四種實體輸入類型共用統一的事件描述器，並以 `user_data` 的形式傳遞至 LVGL 事件回呼函式：

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

靜態的 `control_event_t` 執行個體是為每個回呼函式宣告的（而非每個事件都做堆積配置），因此輪詢熱路徑中不會有任何動態配置。

### 自訂 LVGL 事件代碼

開機時會由 `control_events_init()`（在 `board_init()` 結尾處呼叫）註冊兩個其他的 LVGL 事件代碼：

| 事件代碼 | 來源回呼函式 | 意義 |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | 開關移動到新的有效位置 |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | 開關離開某個位置（轉換中） |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | 滑動端數值變化超過自適應閾值 |

其餘輸入使用的是標準 LVGL 事件代碼：

| 事件代碼 | 來源回呼函式 | 意義 |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | 按鈕按下 |
| `LV_EVENT_RELEASED` | `button_read_cb` | 按鈕放開（會帶有 `press_duration`） |
| `LV_EVENT_KEY` | `encoder_read_cb` | 編碼器旋轉：`LV_KEY_LEFT` 或 `LV_KEY_RIGHT` |

---

## LVGL 整合

每個實體輸入都會在 `init_lvgl()` 內註冊為 **LVGL 輸入裝置**（`lv_indev_t`），並由編譯時的功能旗標把關：

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - 有條件的 indev 註冊"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (10 ms 輪詢)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 個虛擬點)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 個虛擬點)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **LVGL 執行緒安全：** 所有 `*_read_cb` 函式都在 **Core 1** 的 LVGL 計時器任務中執行。它們絕不可阻塞、絕不可在熱路徑中進行動態配置，且必須快速完成。LVGL 任務必須隨時保持回應能力——全域 LVGL 限制請參見 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

### 編碼器：自適應速率限制

編碼器回呼在派送 `LV_EVENT_KEY` 之前會套用依速度調整的節流機制，以避免 LVGL 在快速旋轉時被淹沒：

| 距上次派送事件的時間 | 最小派送間隔 |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < 快速閾值 | 10 ms |

此外，每個輪詢週期的事件數上限為 `max_events_per_call = 5`。方向可選擇由編譯期旗標 `ENCODER_INVERT_ROTATION` 反轉。

### 電位器：自適應閾值

電位器回呼使用遲滯策略，以區分真正的使用者輸入與 ADC 雜訊。原始 ADC 數值（0–4095）會先線性對應到 0–100，再套用閾值：

| 條件 | 對應後的變化閾值 |
|---|---|
| 靜止超過 `POT_INACTIVITY_THRESHOLD_MS` 之後 | `POT_WAKE_THRESHOLD_MAPPED`（高） |
| 使用中方向反轉 | 1 個單位 |
| 使用中數值下降 | 2 個單位 |
| 使用中數值上升 | 3 個單位 |

### 按鍵：喚醒耗損

當按鍵 presses 使系統從顯示睡眠中喚醒時，該次完整的按下與放開週期會被完全消耗（不會轉送到作用中的畫面）：

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## 初始化序列

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Display driver init\n(ILI9341 SPI + backlight)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|是| E["init_touch_controller()"]
    D -->|否| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|是| G["phy_buttons_configure()"]
    F -->|否| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|是| I["phy_encoder_configure()\nPCNT unit + ISR queue"]
    H -->|否| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|是| K["phy_switch_configure()"]
    J -->|否| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|是| M["phy_potentiometer_configure()\nADC 單次觸發代碼"]
    L -->|否| N
    M --> N["init_lvgl()\n依已啟用的功能建立 lv_indev"]
    N --> O["control_events_init()\n註冊自訂 LVGL 事件 ID"]
    O --> P["開發板已就緒"]
```

---

## 開發板支援矩陣

實體輸入的驅動程式碼透過 `hardware/common/drivers/` 在所有開發板之間共用。目前只有 `pibot_pendant_v1_0` 透過其功能旗標啟用了全部四種實體輸入類型：

| 開發板 | 按鈕（3×） | 編碼器 | 開關（4 段） | 電位器 |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*`（觸控面板） | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

沒有實體輸入的開發板遵循相同的 `board_init` 模式；由於其 `CMakeLists.txt` 中相對應的功能旗標設為 `OFF`，因此不存在 `phy_*_configure()` 呼叫。

---

## 記憶體與即時性限制

| 驅動程式 | 堆積配置 | 中斷使用 |
|---|---|---|
| `phy_buttons` | 無——僅有靜態 GPIO 狀態 | 無 |
| `phy_encoder` | 於 `configure` 時執行一次 `xQueueCreate(10)` | `encoder_pcnt_on_reach` 在 ISR 中執行；僅使用 `xQueueSendFromISR` |
| `phy_potentiometer` | 於 `configure` 時配置一次 ADC oneshot 控制代碼 | 無 |
| `phy_switch` | 無——僅有靜態 GPIO 狀態 | 無 |

在正常運作期間（`board_init` 完成之後）**不會進行動態配置**。編碼器 ISR  exclusively 使用 `xQueueSendFromISR`——這是唯一可在 ISR 內容中安全使用的 FreeRTOS 呼叫。所有 BSP 讀取回呼僅使用配置於堆疊上的區域變數與 `static` 變數，以避免堆積碎片化。關於全平台的配置策略，請參閱 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相依性地圖

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\n按鈕 + 開關"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\n僅編碼器"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\n僅電位計"]
    physical_inputs --> FREERTOS["FreeRTOS 佇列\nPCNT ISR → 讀取任務"]
    physical_inputs --> ESP3D_LOG["esp3d_log\n日誌巨集"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["LVGL lv_indev API"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **ESP-IDF GPIO driver** — 由 `phy_buttons` 與 `phy_switch` 用於數位 I/O。
- **ESP-IDF PCNT driver** — 僅由 `phy_encoder` 用於硬體正交解碼。
- **ESP-IDF ADC oneshot** — 僅由 `phy_potentiometer` 使用。
- **FreeRTOS Queue** — 將 PCNT 的 ISR 橋接到任務情境中的 `phy_encoder_read()`。
- **`esp3d_log`** — 巨集用法與日誌層級請參見 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。
- **`activity_manager`** — 由 BSP 回呼（而非由驅動程式）呼叫，用以維持顯示器活動狀態並偵測喚醒週期。
- **LVGL** — 輸入裝置由 BSP 層註冊，而非由驅動程式本身註冊。畫面如何取用 `control_event_t` 負載，請參見 [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) 與 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | LVGL 輸入裝置如何被 UI 畫面取用 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 畫面事件處理模式與 LVGL 執行緒規則 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 實體輸入如何觸發畫面切換 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 在 `board_init` 中共同初始化的 SPI/RGB/i80 顯示驅動程式 |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | GPIO 引腳配置、電路圖與電路板布局 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 堆疊記憶體限制與配置規則 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | 日誌巨集用法、層級與除錯工作流程 |
