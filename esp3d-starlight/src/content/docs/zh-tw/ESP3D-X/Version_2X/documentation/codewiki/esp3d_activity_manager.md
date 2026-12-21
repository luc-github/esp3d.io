---
title: "ESP3D Activity Manager"
---

# ESP3D 活動管理員

## 總覽

`esp3d_activity_manager` 模組為吊掛式控制器（pendant）韌體提供**集中的使用者活動偵測與通知系統**。其首要職責如下：

- **偵測使用者輸入**（觸控、按鍵、編碼器、電位器），涵蓋每一塊開發板 BSP 的輸入回呼（callback）。
- **廣播活動事件**給所有訂閱者，透過輕量且零堆積（zero-heap）的廣播器。
- **管理各訂閱者的閒置逾時**，觸發睡眠與喚醒回呼，並搭配相關的螢幕調暗漸變動畫。
- **控制輸入的消耗**：當螢幕從睡眠中喚醒時，第一個觸控事件會被吞掉，以免意外啟動某個 UI 元素。

本模組為必要的 ESP-IDF 元件，由所有支援開發板的 BSP `board_init()` 初始化，並由 UI 層透過 `ActivityMonitoring` 命名空間取用。

---

## 架構

本模組分為三層，每一層都有明確界定的角色：

```mermaid
graph TD
    subgraph "ESP-IDF Component (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>C 廣播器</b><br/>4 個訂閱者插槽的靜態陣列<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>C++ RAII 封裝</b><br/>逾時狀態機<br/>喚醒／睡眠回呼<br/>淡出中斷旗標"]
    end

    subgraph "UI Layer (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>ActivityMonitoring 名稱空間</b><br/>g_screenSubscriber<br/>LVGL 計時器（1 秒）<br/>setup()"]
    end

    subgraph "BSP Layer (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"開機時執行 activity_manager_init()"| AM
    BSP -->|"每個輸入事件都執行 activity_process_event()"| AM
    AM -->|"廣播至已註冊的插槽"| AS
    AS -->|"enable() / disable() 註冊／解除註冊插槽"| AM
    AS -->|"由…擁有"| AMon
    AMon -->|"LVGL 計時器每 1 秒觸發一次 handle()"| AS
    AMon -->|訂閱 server_status 數值| AM
```

### 元件檔案

| 檔案 | 語言 | 角色 |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | 公開 C API、型別、常數 |
| `components/esp3d_activity_manager/activity_manager.c` | C | Broadcaster 實作 |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | RAII 包裝類別宣告 |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | RAII 包裝類別實作 |
| `main/display/activity_monitoring.h` | C++ | `ActivityMonitoring` 公開 API |
| `main/display/activity_monitoring.cpp` | C++ | 畫面訂閱者 + LVGL 計時器 |

---

## C 層：`activity_manager`

### 型別與常數

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

內部訂閱者表格是 DRAM 中的**靜態陣列**——無堆積配置，無碎片化風險：

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### 公開 API

| 函式 | 說明 |
|---|---|
| `activity_manager_init()` | 將訂閱者表格填為零。由 BSP 的 `board_init()` 呼叫一次。 |
| `activity_manager_register(callback, user_data)` | 尋找第一個空槽並儲存回呼函式。回覆該槽的索引（ID）或 `ACTIVITY_SUBSCRIBER_ID_INVALID`。 |
| `activity_manager_unregister(id)` | 清除該槽。誤用時回覆 `ESP_ERR_INVALID_ARG` 或 `ESP_ERR_NOT_FOUND`。 |
| `activity_process_event()` | 呼叫每一個非空值的回呼函式。若事件應轉傳給 LVGL，則回覆 **`true`**；若某個與 UI 連結的訂閱者剛被喚醒、且該事件必須被消耗，則回覆 **`false`**。 |
| `activity_manager_get_subscriber_count()` | 回覆作用中（非空值）槽的數量。 |
| `activity_process_system_event()` | 與 `activity_process_event()` 相同，用於**非使用者輸入**的事件（連線狀態變更）。在其廣播期間，`activity_event_is_user_input()` 回覆 `false`。 |
| `activity_event_is_user_input()` | 對訂閱者回呼而言：當事件來自使用者輸入（觸控、按鈕、編碼器、開關、電位器）時為 `true`，在 `activity_process_system_event()` 內部為 `false`。此時若另一個工作在同一時刻廣播使用者事件，該事件會被視為系統事件（無害）。 |

### 訂閱者

| 訂閱者 | 與 UI 連結 | 角色 |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | 是 | 螢幕逾時：休眠（淡出）與喚醒（恢復亮度）；喚醒用的觸控會被消耗 |
| grblHAL MPG（`ESP3DGCodeHandlerService::_onActivityEvent`，於 `begin()` 中註冊） | 否 | 僅供使用者輸入：取回被歸還的 MPG token，或在其被持有時重新起算閒置釋放延遲（請見 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5）。永不消耗輸入。 |

### 事件處理邏輯

```mermaid
flowchart TD
    A["已呼叫 activity_process_event()"] --> B["走訪所有訂閱者 slot"]
    B --> C{"slot.callback\n!= NULL？"}
    C -- 否 --> B
    C -- 是 --> D["呼叫 callback(user_data, &is_ui_linked)"]
    D --> E{"傳回 true\n（喚醒）？"}
    E -- 否 --> B
    E -- "是 + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "是 + is_ui_linked = false" --> G["記錄非 UI 喚醒\n（不會阻擋輸入）"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- 是 --> I["return false\n（事件已取用）"]
    H -- 否 --> J["return true\n（事件已正常處理）"]
```

---

## C++ 層：`ActivitySubscriber`

`ActivitySubscriber` 是一個**僅可移動（move-only）的 RAII 物件**，它包裝了一個訂閱者槽位（subscriber slot），並提供：

- 可設定的閒置**逾時**（`uint64_t`，單位為毫秒，以 FreeRTOS tick 計量）。
- **喚醒回呼**（`std::function<void()>`），在訂閱者進入休眠後第一次偵測到活動時被呼叫。
- **休眠回呼**，在逾時到期且其間沒有任何活動時被呼叫一次。
- 一個 **`linkedToUI`** 旗標，控制喚醒時是否讓觸發它的輸入事件被 LVGL 消耗掉。
- 一個**共用的 `_fading` 旗標**（static、volatile），讓休眠淡出迴圈可以被並行的喚醒乾淨地中斷。

### 狀態機

```mermaid
stateDiagram-v2
    [*] --> Disabled : 已建構
    Disabled --> Active : enable()\n註冊插槽\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() 偵測到\nelapsed >= timeout\n觸發 onSleep()
    Sleeping --> Active : onNotify() 由廣播端呼叫\n觸發 onWakeUp()\n回傳 true（喚醒）
    Active --> Active : onNotify() 被呼叫\n回傳 false（正常活動）\n更新 _lastActivityMs
    Active --> Disabled : disable() 或解構子
    Sleeping --> Disabled : disable() 或解構子
```

### 主要方法

| 方法 | 說明 |
|---|---|
| `enable()` | 向活動管理員註冊；啟動閒置計時器。具冪等保護——若已註冊則回傳 `false`。 |
| `disable()` | 註銷該註冊槽。由解構子自動呼叫。 |
| `handle()` | 由 LVGL 計時器每 1 秒呼叫一次。檢查 `elapsed >= _timeoutMs`；若為真，則轉入睡眠狀態並觸發 `_onSleep`。 |
| `onNotify(is_ui_linked*)` | 透過靜態跳板（trampoline）呼叫的內部回呼。更新 `_lastActivityMs`。於喚醒轉換時回傳 `true`，於一般活動時回傳 `false`。會將 `_linkedToUI` 的值寫入 `*is_ui_linked`。 |
| `setTimeout(ms)` | 更新逾時時間並重設活動計時器。在啟用狀態下呼叫是安全的。 |
| `getElapsedTime()` | 回傳自上次偵測到活動以來經過的毫秒數。 |
| `isActive()` | 當訂閱者處於清醒狀態且逾時尚未到期時為 `true`。 |
| `isFading()` / `setFading()` / `interruptFade()` | 用於在睡眠與喚醒回呼之間協調背光淡入淡出動畫的靜態輔助函式。 |

### `linkedToUI` 旗標

此旗標區分兩類訂閱者：

| `linkedToUI` | 喚醒時的行為 |
|---|---|
| `true`（例如螢幕背光） | `activity_process_event()` 回傳 `false` → BSP **抑制輸入**，因此第一次觸控不會觸發 UI 動作。 |
| `false`（例如 MPG 編碼器） | `activity_process_event()` 回傳 `true` → BSP **正常處理輸入**——實體控制一律立即回應，即使是在喚醒螢幕時也是如此。 |

---

## UI 層：`ActivityMonitoring` 命名空間

此命名空間定義於 `main/display/activity_monitoring.h/.cpp`，負責管理實際的螢幕訂閱者，並將其與 LVGL 事件迴圈連結。

### 全域螢幕訂閱者

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

**睡眠回呼**會在 `vTaskDelay` 迴圈中執行阻塞式的淡出。每次迭代時，它都會檢查 `ActivitySubscriber::isFading()` —— 若並行的喚醒事件透過 `interruptFade()` 清除該旗標，迴圈便會提前結束，並讓背光維持在目前的亮度。**喚醒回呼**接著會將其恢復為儲存在 NVS 中的亮度（`esp3d_brightness_level`）。

### 初始化順序

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: 訂閱者表格已清零

    UI->>UI: initialize()，僅第一次呼叫時
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: LVGL 計時器每秒觸發 handle()

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id，例如 slot 0
```

`ActivityMonitoring::setup()` 具有**冪等性**：可安全地從多個畫面呼叫。內部的 `system_initialized` 旗標會確保 `initialize()` 只執行一次。後續的呼叫若訂閱者尚未註冊，則只會呼叫 `enable()`。

呼叫來源：`main/display/cnc/screens/main_screen.cpp`（`create()` 函式）。

### 作為活動來源的伺服器狀態

除了直接的硬體輸入之外，`server_status` 可觀察值的任何變更（請參閱[數值](values.md)）都會觸發活動事件：

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

這可避免螢幕在 CNC 連線狀態變更（連線中、已連線、斷線中）期間變暗。這是**系統**事件，而非使用者輸入：MPG 訂閱者會忽略它（歸還 MPG token 會改變狀態；若視為使用者輸入，它會立刻再次取得 token）。

### 逾時設定

逾時值會在初始化時從 NVS 讀取：

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

它可以在執行階段從螢幕逾時設定畫面（`main/display/screens/screen_timeout_screen.cpp`）進行更新：

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

當訂閱者處於啟用狀態時，`setTimeout()` 的呼叫會重設閒置計時器並標記 `_isActive = true`，避免立即觸發錯誤的休眠事件。

---

## 資料流：從輸入事件到螢幕喚醒

```mermaid
sequenceDiagram
    participant HW as 硬體（觸控 / 按鈕 / 編碼器）
    participant BSP as BSP 輸入回呼
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as LVGL 引擎

    HW->>BSP: 偵測到原始輸入
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now（FreeRTOS ticks）

    alt 螢幕處於休眠狀態（_isActive == false）
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - 恢復亮度
        Sub-->>AM: return true（喚醒），*is_ui_linked = true
        AM-->>BSP: return false（事件已處理）
        BSP->>LVGL: 抑制輸入（state = RELEASED）
    else 螢幕已經是啟用狀態（_isActive == true）
        Sub-->>AM: return false（正常活動），*is_ui_linked = true
        AM-->>BSP: return true（正常處理）
        BSP->>LVGL: 轉送輸入座標
    end
```

---

## 資料流程：閒置逾時 → 螢幕休眠

```mermaid
sequenceDiagram
    participant Timer as LVGL 計時器（1 秒）
    participant Sub as g_screenSubscriber
    participant BL as 背光驅動程式

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep()－開始淡出
        Sub->>BL: setFading(true)
        loop 每 50 ms，亮度步進 -10
            Sub->>BL: backlight_set(brightness--)
            alt 淡出期間發生喚醒事件
                Note over Sub,BL: interruptFade() 清除 _fading 旗標
                Sub->>Sub: 提前結束迴圈
            end
        end
        Sub->>BL: 若未被中斷則執行 backlight_set(0)
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: 螢幕保持啟用，無須處理
    end
```

---

## BSP 整合模式

每個受支援開發板的 `board_init()` 都遵循相同的模式：

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

`touch_consumed_for_wakeup` 區域旗標可確保喚醒時抑制**整個按壓－拖曳－放開序列**,而不僅是最初的觸碰按下。

---

## 記憶體與限制

| 屬性 | 數值 |
|---|---|
| 最大訂閱者數量 | 4(編譯期 `ACTIVITY_MANAGER_MAX_SUBSCRIBERS`) |
| DRAM 佔用量 | `4 × sizeof(subscriber_entry_t)` ≈ 32 位元組 |
| 堆積配置 | **無**——僅使用靜態陣列 |
| FreeRTOS 相依性 | 透過 `pdTICKS_TO_MS()` 使用 `xTaskGetTickCount()` 取得毫秒時間戳記 |
| 執行緒安全 | 所有呼叫皆源自 LVGL 任務(Core 1)。目前的訂閱者集合不需要跨核心同步。 |
| `_fading` 旗標 | `volatile bool`——在睡眠淡出與喚醒回呼之間,任何可能的任務邊界都能看見它。 |

> ⚠️ **LVGL 執行緒規則**:`ActivitySubscriber::handle()` 與所有 `ActivityMonitoring` 呼叫都在 Core 1(LVGL 任務)上執行。若從 Core 0 的任務呼叫 `activity_process_event()`,就需要在訂閱者表格外加上一個 mutex。

---

## 相依性

```mermaid
graph LR
    AM["esp3d_activity_manager\n（元件）"] --> LOG["esp3d_log\n（元件）"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nserver_status 訂閱"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["disp_backlight BSP 驅動程式\nbacklight_set()"]
    BSP["BSP board_init.c\n（所有開發板）"] --> AM
```

- **[esp3d_log](esp3d_log.md)**：各處皆使用的 `esp3d_log()` / `esp3d_log_e()` 巨集。
- **[values](values.md)**：可觀察值（Observable value）系統；`server_status` 訂閱項目可在連線事件發生時讓畫面保持喚醒狀態。
- **ESP3DSettings**：以 NVS 為基礎的設定；`esp3d_screen_timeout` 與 `esp3d_brightness_level` 分別在初始化時與每次喚醒時讀取。
- **[bsp_board_initialization](bsp_board_initialization.md)**：每個開發板的 `board_init()` 都會以 `activity_manager_init()` 作為第一個步驟，並讓所有後續的輸入回呼函式都以 `activity_process_event()` 作為條件判斷。
- **BSP 顯示器背光驅動程式**：`disp_backlight.h` / `backlight_set()` —— 硬體亮度控制，受 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 編譯旗標保護。
- **LVGL**：`lv_timer_create()` 驅動每 1 秒執行一次的 `handle()` 週期性呼叫。

---

## 建置設定

此元件在各開發板的 BSP `CMakeLists.txt` 中被宣告為相依元件：

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

元件本身只需要 `esp3d_log`：

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

`ESP3D_BRIGHTNESS_CONTROL_FEATURE` 這個 CMake 選項會控管 `activity_monitoring.cpp` 中所有的背光漸變邏輯。停用時,LVGL 計時器仍會被建立(以便日後擴充),但不會實體化 `g_screenSubscriber`,也不會執行任何背光呼叫。

---

## 新增訂閱者

若要新增第二個訂閱者(例如:MPG 喚醒指示器):

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

訂閱者表最多支援 `ACTIVITY_MANAGER_MAX_SUBSCRIBERS`（預設為 4）個並行插槽。若需要更多訂閱者，請調高此常數 —— 每個額外插槽的 DRAM 成本為 8 bytes。

---

## 相關文件

- [bsp_board_initialization](bsp_board_initialization.md) —— 每塊開發板的 `board_init()` 都会整合此模組。
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) —— BSP 輸入回呼模式，`activity_process_event()` 在這些模式中受到控管。
- [bsp_board_initialization_display](bsp_board_initialization_display.md) —— 由睡眠／喚醒回呼所控制的顯示器與背光初始化。
- [values](values.md) —— 可觀察值系統；`server_status` 會觸發活動事件。
- [esp3d_log](esp3d_log.md) —— 本模組各處使用的日誌巨集。
