---
title: "BSP 控制事件"
---

# BSP 控制事件

## 簡介

`bsp_control_events` 模組是開發板支援套件（BSP）中的**硬體到 UI 事件橋接**層。它定義了統一的事件負載結構（`control_event_t`）與自訂 LVGL 事件註冊系統（`control_events_init`），將實體硬體輸入——按鈕、旋轉編碼器、四段式開關、電位器與觸控螢幕——轉換為 UI 畫面可使用的 LVGL 事件。

每塊支援的開發板都各自帶有一份這些檔案，但所有開發板的結構與 API 都完全相同。這種一致性讓上層畫面程式可以獨立於實際存在的硬體或開發板來處理控制事件。

本模組是 [bsp_board_initialization](bsp_board_initialization.md) 的直接下層（該模組會呼叫 `control_events_init()`），並與 [bsp_physical_inputs](bsp.md) 為同層模組（後者提供原始的硬體讀取函式）。它所產生的事件由 [UI 框架畫面](UI_Framework_and_Screens.md)與 [CNC UI 畫面](cnc_shared.md)所使用。

---

## 架構總覽

```mermaid
graph TD
    subgraph BSP["開發板支援套件 (BSP)"]
        direction TB
        HW["實體硬體驅動程式<br/>(bsp_physical_inputs)"]
        CB["LVGL 讀取回呼<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["LVGL 事件系統"]
        STD["標準事件<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["自訂事件 (執行階段註冊)<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["UI 層"]
        SCREEN["作用中的畫面<br/>(lv_screen_active())"]
        CNC["CNC 畫面<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|原始讀取| CB
    CB -->|組出 control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

---

## 模組檔案

The module is replicated per board under `boards/<board>/components/bsp/`. All boards share an **identical structure** for `control_event_t` and `control_family_t`.

| File | Role |
|------|------|
| `control_types.h` | Type definitions: `control_family_t` enum, custom event `extern` declarations, `control_events_init()` prototype |
| `control_types.c` | Implementation of `control_events_init()` — registers custom event IDs with LVGL |
| `control_event.h` | Defines the unified `control_event_t` payload struct (includes `control_types.h`) |
| `esp3d_snapshot.h` | *(pibot_pendant_v1_0 only)* Thread-safe `snapshot_state_t` for screen capture |

### 開發板涵蓋範圍

| Board | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## 資料結構

### `control_family_t` — 硬體輸入家族

Defined in `control_types.h`. Classifies the physical source of a control event.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — 統一的事件負載

定義於 `control_event.h`。此結構會作為 `user_data` 指標，在 BSP 讀取回呼所發出的每一次 `lv_obj_send_event()` 呼叫中傳遞。接收事件的畫面會將事件資料再轉回 `control_event_t *`。

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**各 family 的欄位語意：**

| `family_id` | `btn_id` | `steps` | `press_duration` | 傳送的 LVGL 事件代碼 |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0、1、2 | 0 | 按住毫秒數 | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3（位置） | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1（CW）/ -1（CCW） | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100（對應後的 ADC 值） | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | LVGL 原生觸控事件（無 `control_event_t`） |

### `snapshot_state_t` — 畫面擷取狀態 *(僅限 pibot_pendant_v1_0)*

定義於 `esp3d_snapshot.h`，在 `#if ESP3D_SNAPSHOT_FEATURE` 條件下編譯。

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

此結構會同時被 LVGL 渲染任務（Core 1）與 snapshot 管理程式碼存取。`mutex` 與 `volatile` 標記確保了安全的並行存取。關於 snapshot 生命週期管理，請參閱 [Factory App Snapshot 文件](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)。

---

## 自訂 LVGL 事件

本模組註冊了三個事件，用以擴充 LVGL 內建的事件集合。由於它們是在執行階段透過 `lv_event_register_id()` 註冊，因此會取得 LVGL 保留範圍之外的 ID，且**永遠不會被 LVGL 原生元件的事件路由攔截**。

| 全域變數 | 註冊者 | 觸發時機 |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | 四段式開關切換到新的位置 |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | 前一個開關位置被放開 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | 電位器 ADC 值超過自適應變化門檻 |

這三個事件在 `control_types.h` 中以 `extern` 宣告，並在 `control_types.c` 的模組層級初始化為 `LV_EVENT_ALL`（哨兵值）。有效的 ID 只會在 `control_events_init()` 執行之後才被指派。

> ⚠️ **LVGL 限制：**在 `control_events_init()` 被呼叫之前，請勿使用這些事件代碼變數。它們的初始值 `LV_EVENT_ALL` 會比對上每一個事件，並導致錯誤的事件派發。

---

## API 參考

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**註冊三個自訂的 LVGL 事件代碼。**必須在 `lv_init()` **之後**、且在任何讀取回呼可能觸發**之前**呼叫。

- 在所有具顯示功能的開發板上（`#if ESP3D_DISPLAY_FEATURE`），都會由 `board_init()` 無條件呼叫。
- 內部會呼叫 `lv_event_register_id()` 三次，並將回傳的代碼存入全域的 `lv_event_code_t` 變數。
- 單次開機只應呼叫一次；重複呼叫會造成重複註冊並浪費事件 ID。

---

## 初始化流程

```mermaid
sequenceDiagram
    participant App as 應用程式 (main.cpp)
    participant BI as board_init()
    participant HW as 實體硬體初始化
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [若啟用 BUTTONS 功能]
    BI->>HW: phy_encoder_configure() [若啟用 ENCODER 功能]
    BI->>HW: phy_switch_configure() [若啟用 SWITCH 功能]
    BI->>HW: phy_potentiometer_configure() [若啟用 POTENTIOMETER 功能]
    BI->>LVGL: init_lvgl() → lv_init() + 註冊 indev 回呼
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>指派 LV_EVENT_SWITCH_PRESSED<br/>指派 LV_EVENT_SWITCH_RELEASED<br/>指派 LV_EVENT_POTENTIOMETER_CHANGED
    CEI-->>BI: 返回
    BI-->>App: ESP_OK
```

> ⚠️ **Critical ordering constraint:** `control_events_init()` must execute after `lv_init()`. This is enforced by the `board_init()` call sequence. Calling it before `lv_init()` will produce undefined event IDs.

---

## 資料流：硬體輸入 → LVGL 畫面

```mermaid
flowchart LR
    subgraph HW["硬體層"]
        PHY["實體輸入<br/>（GPIO / ADC / PCNT）"]
    end

    subgraph BSP_CB["BSP 回呼函式（核心 1 - LVGL 任務）"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["事件建構"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["LVGL 發送"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["UI 畫面處理常式"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|觸控驅動程式| TCB

    BCB -->|PRESSED / RELEASED| CET
    ECB -->|KEY + steps| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### 事件代碼對應

| 讀取回呼 | 事件觸發 | 傳送的 LVGL 事件代碼 |
|---------------|--------------|----------------------|
| `button_read_cb` | 偵測到按下（上升緣） | `LV_EVENT_PRESSED` |
| `button_read_cb` | 偵測到放開（下降緣） | `LV_EVENT_RELEASED`（含 `press_duration`） |
| `encoder_read_cb` | 偵測到旋轉（自適應節流） | `LV_EVENT_KEY`（每個定位段一個事件，單次呼叫最多 5 個） |
| `switch_read_cb` | 前一個位置被放開 | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | 新位置被按下 | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | ADC 變化超過自適應門檻 | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## 與 Activity Manager 的整合

所有讀取回呼在派發事件之前，都會透過 `activity_process_event()` 與 activity manager 互動（參閱[核心平台與應用程式服務](Core_Platform_and_Infrastructure.md)）。這實現了**畫面喚醒邏輯**：

- 若 `activity_process_event()` 回傳 `false`，表示該輸入已被當作**喚醒事件**使用——不會為該次按下／旋轉派發任何 LVGL 事件。
- 若回傳 `true`，則依正常流程派發 LVGL 事件。
- 編碼器回呼會對 `activity_process_event()` 的呼叫套用 **100 ms 節流**，以避免在持續旋轉時進行過度的喚醒檢查。

```mermaid
flowchart TD
    A["偵測到輸入"] --> B{"activity_process_event()"}
    B -->|"回傳 false\n（喚醒已消費）"| C["抑制 LVGL 事件\n標記按鈕已消費"]
    B -->|"回傳 true\n（系統已處於活動狀態）"| D["建構 control_event_t\nlv_obj_send_event()"]
```

The button callback additionally tracks a `button_consumed_for_wakeup[]` flag per button index to suppress the corresponding **release** event when the press was used for wake-up.

---

## PiBot Pendant：完整控制矩陣

The `pibot_pendant_v1_0` board is the most input-rich configuration and exercises all `control_family_t` values simultaneously:

```mermaid
graph LR
    subgraph Inputs["實體輸入（pibot_pendant_v1_0）"]
        B0["按鈕 0"] & B1["按鈕 1"] & B2["按鈕 2"]
        ENC["旋轉編碼器"]
        SW0["開關位置 0"] & SW1["開關位置 1"] & SW2["開關位置 2"] & SW3["開關位置 3"]
        POT["電位器（ADC）"]
        TS["觸控螢幕（XPT2046）"]
    end

    subgraph LVGL_I["LVGL indev 控代"]
        ID_B["按鈕 indev\n（CONTROL_FAMILY_BUTTONS）"]
        ID_E["編碼器 indev\n（CONTROL_FAMILY_ENCODER）"]
        ID_S["開關 indev\n（CONTROL_FAMILY_SWITCH）"]
        ID_P["指標 indev\n（CONTROL_FAMILY_POTENTIOMETER）"]
        ID_T["觸控 indev\n（CONTROL_FAMILY_TOUCH）"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### 編碼器自適應速度

編碼器回呼實作了**四級自適應節流**，以在 Core 1 上平衡回應速度與 CPU 負載：

| 距上次事件的時間 | 強制套用的最小間隔 | 使用情境 |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | 緩慢且有意圖的旋轉 |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | 正常旋轉 |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | 快速旋轉 |
| < 快速門檻值 | 10 ms | 極快速的轉動 |

每次回呼呼叫**最多 5 個事件**的硬性上限，可避免快速轉動時 LVGL 任務過載。

### 電位計自適應門檻值

電位計回呼使用**具方向感知的自適應門檻值**（ADC 值對應至 0–100），以區分有意的變更與 ADC 雜訊：

| 條件 | 門檻值 | 原因 |
|-----------|-----------|--------|
| 經過 `POT_INACTIVITY_THRESHOLD_MS` 的靜默之後 | `POT_WAKE_THRESHOLD_MAPPED` | 過濾閒置時的 ADC 雜訊，防止誤觸發喚醒 |
| 偵測到方向反轉 | 1 | 反轉時超靈敏（正在使用中） |
| 數值遞減（100→0） | 2 | 對 CNC 進給速率覆寫調降時更靈敏 |
| 數值遞增（0→100） | 3 | 正常靈敏度 |

---

## 元件互動圖

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events（本模組）"]
        CTH["control_types.h\ncontrol_family_t 列舉\nLV_EVENT_xxx extern 宣告\ncontrol_events_init() 原型"]
        CTC["control_types.c\ncontrol_events_init() 實作\nlv_event_register_id() × 3"]
        CEH["control_event.h\ncontrol_event_t 結構"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n（僅 pibot_pendant_v1_0）"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\n在 lv_init() 之後\n呼叫 control_events_init()"]
        CB["讀取回呼\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["UI 畫面"]
        GENERIC["通用畫面\n（UI Framework）"]
        CNC_SCR["CNC 畫面\n（CNC 韌體 UI）"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|必須先執行| CTC
    CTC -->|註冊自訂 ID| LVGL_REG

    BI -->|在 lv_init 之後呼叫| CTC
    CB -->|透過其讀取硬體| PHY_DRV
    CB -->|建構| CEH
    CB -->|透過其發送事件| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## 關鍵設計決策

### 為何採用統一的 `control_event_t`？

與其為每種輸入類型使用各自獨立的結構，單一載入資料讓畫面只需註冊**一個 LVGL 事件處理常式**，並依 `family_id` 進行分派。這使 UI 層與硬體細節保持解耦，也避免各開發板的畫面程式碼產生分歧。

### 為何 Switch 與 Potentiometer 使用自訂 LVGL 事件？

`LV_EVENT_PRESSED` 與 `LV_EVENT_RELEASED` 在傳遞到畫面物件之前，就會被 LVGL 的元件系統（按鈕、清單等）攔截並消費。透過 `lv_event_register_id()` 註冊的自訂事件代碼可繞過元件攔截——它們會直接送達畫面物件，讓 switch 與 potentiometer 事件能在不干擾的情況下驅動畫面層邏輯。

### 為何在各開發板重複實作，而非共用元件？

每個開發板的 BSP 元件都刻意保持獨立自主。`control_types.h` / `control_event.h` 這組檔案很小（不含開發板專屬邏輯），因此重複實作的成本很低。建置系統也維持簡單——每個開發板的 `CMakeLists.txt` 只設定自己的 BSP 元件，沒有跨板的相依性。

---

## 相關文件

| 文件 | 關係 |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | 在 LVGL 初始化之後，由 `board_init()` 呼叫 `control_events_init()`；並實作讀取回呼 |
| [bsp (bsp_physical_inputs)](bsp.md) | 提供 `phy_xxx_read()` 函式供讀取回呼使用 |
| [UI Framework 與通用畫面](UI_Framework_and_Screens.md) | 畫面透過 LVGL 事件處理常式接收並處理 `control_event_t` |
| [CNC 韌體 UI 畫面](cnc_shared.md) | `switch_event_cb`、`encoder_event_handler`、`potentiometer_event_cb` 處理控制事件 |
| [核心平台與應用服務](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` 整合於所有讀取回呼中 |
| [輸入系統架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | 較高層級的輸入處理策略說明 |
| [Factory App — Snapshot 系統](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | `snapshot_state_t` 的生命週期與使用細節 |
