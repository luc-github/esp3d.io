---
title: "firmware_status 模組"
---

# firmware_status 模組

## 簡介

`firmware_status` 模組是一個 CNC 專用的 UI 模組，會將已連線 CNC 韌體的即時狀態呈現給操作者。它由兩個互補的部分組成：

| 部分 | 檔案 | 角色 |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | 精簡且永遠可見的圖示，內嵌於其他畫面之中。點擊它會開啟全螢幕檢視。 |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | 全螢幕檢視，含有動態頁首、可捲動的訊息歷史記錄，以及依情境顯示的控制按鈕。 |

這兩個部分都是純消費者。所有 CNC 狀態都透過 `esp3dXValues` 可觀察資料匯流排傳遞（請參見 [values](values.md)），而底層資料則由目標平台專用的 GCode 處理服務提供（請參見 [CNC Firmware Integration](CNC_Firmware_Integration.md)）。

---

## 架構總覽

```mermaid
graph TD
    subgraph Data_Providers["資料提供者（其他模組）"]
        GH["esp3dGcodeHandler\n（CNC 韌體解析器）"]
        SH["esp3d_system_message_history\n（Pendant 系統記錄）"]
        XV["esp3dXValues\n（可觀察匯流排）"]
    end

    subgraph firmware_status_module["firmware_status 模組"]
        FSC["FirmwareStatusComponent\n（嵌入式圖示小工具）"]
        FSS["FirmwareStatusScreen\n（全螢幕檢視）"]
    end

    subgraph Host_Screens["主機畫面"]
        JS["點動畫面"]
        SS["狀態畫面"]
        OS["其他 CNC 畫面"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|"local_message_history"| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|"內嵌於"| JS
    FSC -->|"內嵌於"| SS
    FSC -->|"內嵌於"| OS

    FSC -->|"點擊 → 開啟"| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## Component 1:FirmwareStatusComponent

### 用途

`FirmwareStatusComponent` 是一個可重複使用的 LVGL 小工具（widget），主畫面會嵌入它，讓操作者能持續且一目了然地檢視 CNC 韌體狀態。它是一個可點擊的圖示：點擊後會切換至 `FirmwareStatusScreen`。

### 設定

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| 欄位 | 說明 |
|---|---|
| `align` | LVGL 在父容器中的對齊錨點 |
| `x_offset` / `y_offset` | 相對於錨點的位置偏移量 |
| `return_screen` | 操作者關閉 `FirmwareStatusScreen` 時要返回的畫面 |
| `prepare_parent_screen_destruction` | 選用的回呼函式，在導覽轉場期間宿主畫面被銷毀前呼叫 |

### 視覺結構

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

圖示對應至 `ESP3DFirmwareState` 的值（定義於 `main/display/cnc/esp3d_firmware_states.h`）：

| 狀態 | 圖示變數 | 含義 |
|---|---|---|
| `Unknown` | `status_s` | 未連線／狀態未知 |
| `idle` | `idle_s` | 機器閒置、已就緒 |
| `run` | `run_s` | 正在執行工作 |
| `alarm` | `alarm_s` | 警報狀態 |
| `check` | `check_s` | 檢查模式（空跑） |
| `door` | `door_s` | 安全門互鎖開啟 |
| `hold` | `hold_s` | 進給保持作用中 |
| `home` | `home_s` | 歸零循環 |
| `sleep` | `sleep_s` | 睡眠模式 |
| `jog` | `jog_s` | 手動點動 |
| `tool` | `tools_s` | 換刀 |
| `error` | `error_s` | 錯誤狀態 |

### 數值訂閱

| 索引 | 處理函式 | 效果 |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | 重新繪製圖示，以符合新的韌體狀態 |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | 依連線可用性顯示或隱藏該元件 |

**輸入溢位 (a14)：** 當 `gcodeHostService.inputOverflowLatched()` 為 true 時，無論 CNC 處於何種狀態，圖示都會顯示 `error`，直到使用者在 `FirmwareStatusScreen` 中按下 Restart（其會呼叫 `gcodeHostService.resetAll()`）為止。最後收到的狀態會保存在 `current_state_` 中。

**主題更新 (a14)：** `updateThemeColor()` 會重新套用按壓圓圈邊框顏色（`ESP3D_ACCENT_SELECT_COLOR`），並從 `current_state_` 重新繪製圖示。設定畫面會在使用者即時預覽主題以及套用主題時呼叫它。

**建構 (a14)：** 建構子不再拋出例外（呼叫端使用 `new (std::nothrow)` 並檢查 `isValid()`；例外會導致 `std::terminate`）。失敗時，它会在回滾已完成的操作（數值訂閱、元件註冊）後提前返回，接著解構子便會跳過 `prepareForDestruction()`。

### 導覽流程

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb (LVGL timer)
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: 點擊圖示
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create (一次性)
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: 顯示全螢幕畫面
```

計時器的間接處理方式讓 LVGL 事件回呼保持簡短且不阻塞（LVGL 的約束條件：事件回呼內不可執行繁重的工作；不可在事件回呼中銷毀畫面）。計時器建立之後，元件便會呼叫 `ui_manager.beginScreenTransition()`：這個全域的轉場訊號會告知畫面流程之外的程式碼（關鍵警示）有一項轉場正在待命（請參閱 [ui_core.md](ui_core.md)）。

### 靜態位置輔助函式

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

這些輔助函式讓宿主畫面能在所有顯示方向下一致地放置元件，而無須重複撰寫版面配置計算。

---

## 元件 2：FirmwareStatusScreen

### 目的

`FirmwareStatusScreen` 是全螢幕的詳細檢視畫面。它提供：
- **狀態標題列**，其背景顏色反映韌體狀態的緊急程度。
- **可捲動的訊息清單**，可顯示遠端 CNC 韌體訊息（`MSG:ERR`、`MSG:INFO`）或手持控制器本身的本地系統訊息。
- **情境式操作按鈕**，其圖示與行為會依目前韌體狀態而調整。
- 訊息清單的**編碼器捲動**（硬體編碼器或虛擬按鈕捲動模式）。

### 設定

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` 是操作者按下 Back 時重新建立的畫面。沒有 `prepare_parent_screen_destruction` 回呼函式，因為父畫面一律是透過 `createScreen()` 重新建立，而不是從儲存的狀態還原。

### 畫面版面配置

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### 狀態 → 視覺對應

| 韌體狀態 | 標題色彩 Token | 主要按鈕 | 送出的 GCode | 次要按鈕 | 送出的 GCode |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X`（解鎖） | `soft_reset_b` | `0x18`（軟體重設） |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~`（繼續） | `status_query_b` | `?`（狀態查詢） |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!`（進給暫停） | `status_query_b` | `?`（狀態查詢） |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85`（JOG 取消） | `status_query_b` | `?`（狀態查詢） |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18`（軟體重設） | `status_query_b` | `?`（狀態查詢） |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18`（軟體重設） | `status_query_b` | `?`（狀態查詢） |
| 其他 | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18`（軟體重設） | `status_query_b` | `?`（狀態查詢） |

返回按鈕（按鈕 2）一律導覽至 `return_screen`。所有情境式按鈕都不會關閉畫面 — 操作者可以在不離開此檢視的情況下送出多項命令。

**軟體重設（a14）：**在送出 `0x18` 之前，軟體重設動作會呼叫 `gcodeHostService.resetAll()`。控制器在重設時會丟棄其緩衝區，因此正在傳輸中的那一行永遠不會被確認，主機就會永遠等待；`resetAll()` 會丟棄主機佇列，並清除輸入溢位鎖存。重設之後會接著送出狀態查詢 `?`。

**輸入溢位（a14）：**當 `gcodeHostService.inputOverflowLatched()` 為 true 時，標題會在 CNC 狀態之上顯示 `ERROR`（以及 ERROR 按鈕，含 Restart），直到 Restart 清除鎖存為止。請參見 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。

次要按鈕使用 `status_query_b` 圖示（重新整理箭頭加上 `?`），因此它表達的是「查詢 CNC 狀態」，而不是本機重新整理。

### 數值訂閱

| 索引 | 來源 | 處理函式 | 效果 |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | 更新標題顏色、圖示、標題文字與按鈕組 |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | 當 Remote 來源作用中時重建訊息清單 |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | 當 Local 來源作用中時重建訊息清單 |

---

## 嚴重警示（`criticalAlert`）

**檔案：**`main/display/cnc/components/critical_alert.h/.cpp`（a14 新增）。`criticalAlert::begin()` 由 `UIManager::initialize()`（LVGL 任務）呼叫一次。

當 UI 外部發生的情況需要使用者處理時，嚴重警示會在**目前作用中的任何畫面上方**開啟錯誤訊息方塊。種類（數值 `<kind>[:<details>]`）：

- `overflow` — 輸入溢位清除：Error 方塊，OK = Recover（下方流程）。
- `mpg_required`（僅限 grblHAL，2026-12-03）— 當手持器 MPG 模式設定為關閉時，MPG 連接埠上出現 `error:78`（請參見 [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5）：InformationWithAction 方塊「Enable MPG mode in the pendant settings.」，動作按鈕 `take_token_b` = 寫入 `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`，OK = 關閉；並返回作用中的畫面。非阻斷式警示（未設定 `shown_`）：每次被拒絕的嘗試都會再次觸發（處理函式會先清除數值再設定它，因為 ESP3DValues 只在數值改變時通知），在訊息方塊顯示期間會被捨棄，若仍處於待處理狀態則會被 `overflow` 警示取代。

```mermaid
sequenceDiagram
    participant GH as gcode 主機任務
    participant XV as esp3dXValues
    participant CA as criticalAlert（LVGL 任務）
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: 設定 critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: 建立標題＋內容，啟動重試計時器（100 ms）
    loop 直到安全為止
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = active screen destructor, OK = onRecover)
    MB-->>CA: 已按下 OK
    CA->>GH: resetAll()，然後 0x18 軟體重設＋? 狀態查詢
```

- gcode host 任務會將 `ESP3DValuesIndex::critical_alert` 發布為 `"<kind>[:<details>]"`；空值會清除它（並取消待處理的開啟動作）。數值回呼函式在 LVGL 任務中執行。
- `overflow` 會使用已翻譯的 `input_overflow_title` / `input_overflow_msg` 標籤，並將詳細資訊放在括號內；其他任何類型則顯示一般錯誤標題與原始數值。
- 開啟流程遵循 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 的 Pattern 3，解構式則為在 `UIManager::registerScreen()` 中註冊的作用中畫面。計時器會在尚未安全時，每 `CRITICAL_ALERT_RETRY_MS`（100 ms）重試一次：有延遲的畫面切換待處理、沒有作用中的畫面、正在執行韌體更新（絕不中斷），或已顯示訊息框（單一實體，它無法取代自己）。
- OK（`onRecover`）會呼叫 `gcodeHostService.resetAll()`，傳送軟重設（高優先權）與狀態查詢，並讓訊息框返回主畫面。

---

## 資料流

```mermaid
flowchart LR
    subgraph CNC_Transport["CNC 傳輸（其他模組）"]
        RX["Serial / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode 處理常式（其他模組）"]
        Parse["processCommand()\n解析 status 與 MSG: 各行"]
        MH["addMessageToHistory()\n_message_history deque\n[由 pthread_mutex 保護]"]
    end

    subgraph SystemLog["系統記錄（其他模組）"]
        SysMsg["esp3d_system_message_history\ndeque [由 mutex 保護]"]
    end

    subgraph Values["esp3dXValues 匯流排"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen  （LVGL / Core 1）"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["getMessageHistory() 快照\n或 get_history() 快照"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### 固定捲動位置、避免打斷操作

`refreshMessageList()` 只有在檢視已捲動到最頂端（最新訊息）時，才會重建 LVGL 子清單。如果操作者已向下捲動以檢視較舊的訊息，傳入的更新通知會被靜默跳過，直到操作者捲動回頂端為止。這樣可避免連續傳入的韌體訊息與操作者的捲動位置相互衝突。

---

## 訊息來源切換

來源切換列讓操作者可以在執行階段於兩種來源之間切換訊息清單，而不用離開畫面：

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` 會將傳入的通知索引與目前可見的來源進行比對，只有在兩者相符時才重新繪製，藉此避免對隱藏來源執行不必要的 LVGL 工作。

---

## 編碼器／捲動互動

### 硬體編碼器（已定義 `ESP3D_HARDWARE_ENCODER_FEATURE`）

畫面會在 `LV_EVENT_KEY` 上註冊 `onEncoderEvent()`。每當編碼器移動一步：
1. 檢查捲動邊界（`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`）。
2. 播放對應方向的通知嗶聲（`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`）。
3. 透過 `lv_obj_scroll_by(..., LV_ANIM_ON)` 捲動 `ENCODER_SCROLL_STEP`（15 px）的距離。

### 虛擬按鈕（無硬體編碼器）

```mermaid
stateDiagram-v2
    [*] --> Normal : 畫面已建立
    Normal --> ScrollMode : 操作者點選訊息清單
    ScrollMode --> Normal : 操作者點選按鈕 0（離開捲動模式）
    ScrollMode --> ScrollMode : 按鈕 1 → 向上捲動\n按鈕 2 → 向下捲動
    Normal --> Normal : 按鈕 0 = 情境操作\n按鈕 1 = 次要操作\n按鈕 2 = 返回
```

在捲動模式下，按鈕 1 與按鈕 2 會發出合成的編碼器步進（`emitEncoderStep(±1)`），並由 `onEncoderEvent()` 處理，使捲動邏輯集中在同一處，並消除程式碼重複。

---

## 螢幕生命週期

```mermaid
sequenceDiagram
    participant Caller as 呼叫端 (FirmwareStatusComponent\n或其他畫面)
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: 建立 GenericScreen (按鈕、容器)
    FSS->>FSS: 建置 UI (標題區、切換列、訊息清單)
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: 畫面已啟用 - 接收數值更新

    Caller->>FSS: 操作者按下 Back
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL 刪除畫面物件

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: 刪除 screen_instance_
```

關鍵生命週期規則（與全專案一致的畫面轉場模式相同）：

- **事件回呼函式內不可直接銷毀畫面。** 所有轉場都必須透過一次性的 LVGL 計時器（`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`）進行。
- `prepareForDestruction()` 具冪等性（由 `is_prepared_for_destruction_` 把關）。若計時器路徑已執行過，`LV_EVENT_DELETE` 再次呼叫它是安全的。
- 取消訂閱後，所有靜態 UI 指標（`title_label_`、`message_list_` 等）都會設為 `nullptr`，避免殘留的訂閱回呼存取已釋放的 LVGL 物件。

---

## 相依性

```mermaid
graph LR
    FM["firmware_status\n（此模組）"]

    LVGL["LVGL\n（UI 渲染）"]
    XV["esp3dXValues\n（可觀察匯流排）"]
    GH["esp3dGcodeHandler\n（CNC 韌體整合）"]
    SH["esp3d_system_message_history\n（吊掛式系統日誌）"]
    GS["GenericScreen\n（基底畫面）"]
    VB["VirtualButtonsComponent\n（按鈕列）"]
    UIM["UIManager\n（畫面註冊與樣式）"]
    FS["ESP3DFirmwareState\n（狀態列舉）"]
    ST["ESP3DScreenType\n（畫面路由）"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| 相依性 | 模組文件 | 角色 |
|---|---|---|
| LVGL | — | 所有 UI 物件的建立、版面配置、事件與轉譯 |
| `esp3dXValues` | [values](values.md) | 可觀察匯流排；模組訂閱其中三個索引 |
| `esp3dGcodeHandler` | [CNC 韌體整合](CNC_Firmware_Integration.md) | 遠端訊息歷史提供者與 GCode 命令接收端 |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | 本機（手持器）訊息歷史提供者 |
| `GenericScreen` | [UI 框架與畫面](UI_Framework_and_Screens.md) | 基底畫面，提供容器、旋轉支援與按鈕列 |
| `VirtualButtonsComponent` | [UI 框架與畫面](UI_Framework_and_Screens.md) | 三按鈕列，可在執行期更新圖示與顏色 |
| `UIManager` | [UI 框架與畫面](UI_Framework_and_Screens.md) | 樣式套用、畫面註冊表、方向角度 |
| `ESP3DFirmwareState` | —（`esp3d_firmware_states.h`） | 標準狀態列舉，與 `FirmwareStatusComponent` 的圖示對應共用 |
| `ESP3DScreenType` | — | 供路由器使用的型別化畫面識別碼 |

---

## 執行緒與安全性注意事項

| 顧慮 | 緩解方式 |
|---|---|
| 由 CNC RX 任務（Core 0）寫入 `_message_history` 雙端佇列 | 提供者內含 `pthread_mutex_t`；呼叫端一律透過 `getMessageHistory()` 取得快照——絕不直接走訪實際的雙端佇列 |
| 由日誌鉤子寫入 `esp3d_system_message_history` 雙端佇列 | 提供者內含互斥鎖；呼叫端使用 `esp3d_system_message_get_history()`，其會傳回快照複本 |
| 值訂閱回呼在 Core 1（LVGL 任務）上被呼叫 | 所有 LVGL 物件更新都留在訂閱回呼內——沒有跨核心的 LVGL 呼叫 |
| 在 LVGL 事件回呼內刪除畫面 | 禁止；所有銷毀路徑都使用一次性 LVGL 計時器，將工作延後到事件內容之外執行 |
| 快速刷新的韌體訊息串流與操作者的捲動位置 | `refreshMessageList()` 中的黏性捲動檢查——只有在檢視釘選於頂部時才重建子物件清單 |

---

## 關鍵函式參考

### FirmwareStatusComponent

| 函式 | 說明 |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | 建立圖示元件並訂閱值更新（不會拋出例外；請檢查 `isValid()`） |
| `updateThemeColor()` | 重新套用與主題相關的颜色（按壓圓圈、圖示） |
| `~FirmwareStatusComponent()` | 取消值訂閱並銷毀 LVGL 物件 |
| `updateOrientation(angle)` | 為新的顯示旋轉重新定位圖示 |
| `updatePosition(align, x, y)` | 在父物件內移動圖示 |
| `updateConfig(config)` | 更新返回畫面與銷毀回呼 |
| `prepareForDestruction()` | 在宿主畫面被銷毀前取消值訂閱 |
| `get_x_position(orientation)` | 靜態：傳回考量方向的 X 偏移 |
| `get_y_position(orientation)` | 靜態：傳回考量方向的 Y 偏移 |
| `get_alignment(orientation)` | 靜態：傳回考量方向的 LVGL 對齊方式 |

### FirmwareStatusScreen（命名空間 `firmwareStatusScreen`）

| 函式 | 說明 |
|---|---|
| `create(config)` | 建立並註冊整個畫面 |
| `onFirmwareStatusUpdate(idx, value, action)` | 訂閱回呼：更新標題列顏色、圖示與按鈕組 |
| `onMessageHistoryUpdate(idx, value, action)` | 訂閱回呼：有條件地為作用中的來源重建訊息清單 |
| `onSourceTogglePressed(e)` | 在遠端（韌體）與本機（手持器）訊息清單來源之間切換 |
| `onEncoderEvent(e)` | 處理硬體編碼器步進以捲動訊息清單 |
| `on_action_press/release(idx, ...)` | 按鈕 0：傳送符合情境的 GCode 命令 |
| `on_secondary_press/release(idx, ...)` | 按鈕 1：傳送次要命令（ALARM 時為軟重啟，其他情況為狀態查詢） |
| `on_back_press/release(idx, ...)` | 按鈕 2：啟動以計時器為基礎的轉換，返回 `return_screen` |
| `cleanup_timer_cb(timer)` | 執行 `prepareForDestruction()`，然後啟動轉換計時器 |
| `transition_timer_cb(timer)` | 呼叫 `createScreen(next_screen_target_)` 以重新建立父畫面 |
| `onScreenDestroy(e)` | `LV_EVENT_DELETE` 處理常式：從 UIManager 取消註冊並刪除該實例 |

---

## 相關文件

- [UI 框架與畫面](UI_Framework_and_Screens.md) — `GenericScreen` 基底類別、畫面生命週期模式、轉換巨集
- [CNC 韌體整合](CNC_Firmware_Integration.md) — GCode 處理常式服務、訊息歷史提供者、即時命令常數
- [values](values.md) — `ESP3DValues` 可觀察匯流排、訂閱模型、值索引（`critical_alert`）
- [ui_core](ui_core.md) — 畫面註冊表的解構子，以及嚴重警示所使用的整體轉換訊號
- [esp3d_core](esp3d_core.md) — 系統訊息歷史（`ESP3DSystemMessage`、`ESP3DSystemMessageType`）
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 狀態對應顏色對照表中引用的語意色彩權杖
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — 圖示與字型管理（例如 `idle_s`、`alarm_s` 等圖示變數）
