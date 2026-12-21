---
title: "FluidNC 模組 — 換刀畫面"
---

# FluidNC 模組 — 換刀畫面

**換刀畫面（Change Tool Screen）**是 FluidNC 專用的 UI，用於從吊掛控制器（pendant）管理 CNC 換刀作業。它提供兩種操作模式——透過 FluidNC 的 `atc_manual` 巨集（`M6T`）進行完整的馬達驅動換刀，以及立即在原地登記刀具（`M61Q`）——並附上即時的機台與工作位置讀值，以及選擇性的換刀後探測流程。

---

## 目錄

1. [模組總覽](#模組總覽)
2. [架構位置](#架構位置)
3. [核心抽象](#核心抽象)
   - [換刀狀態機](#換刀狀態機)
   - [換刀模式](#刀具切換模式)
   - [面板項目](#面板項目)
4. [元件架構](#元件架構)
5. [資料流程與數值訂閱](#資料流與數值訂閱)
6. [位置顯示與節流](#位置顯示與節流)
7. [使用者互動模型](#使用者互動模型)
   - [虛擬按鈕](#虛擬按鈕)
   - [面板編碼器互動](#面板編碼器互動)
   - [探測提示流程](#探測提示流程)
8. [畫面生命週期](#螢幕生命週期)
9. [記憶體安全](#記憶體安全)
10. [關鍵常數與逾時](#重要常數與逾時)
11. [相依性](#相依性)

---

## 模組總覽

| 屬性 | 值 |
|---|---|
| **檔案** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **命名空間** | `changeToolScreen` |
| **公開 API** | `changeToolScreen::create()` |
| **返回畫面** | `ESP3DScreenType::main` |
| **韌體目標** | 僅限 FluidNC |

此畫面是 **FluidNC 專用**的實作。grbl 與 grblHAL 韌體對應的畫面位於它們各自的同級模組中。三者共用 [cnc_shared.md](cnc_shared.md) 中所述的 CNC 共用基礎設施。

---

## 架構位置

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

此畫面可從 `main_screen.cpp` 進入（請參閱 [cnc_shared.md](cnc_shared.md) — navigation_screens），途徑為 `createScreen(ESP3DScreenType::change_tool)`。

---

## 核心抽象

### 換刀狀態機

此畫面擁有區域性的 `ToolChangeState` 列舉，用以驅動所有 UI 更新、按鈕狀態與 GCode 派送。狀態機僅透過韌體狀態回呼與使用者操作來推進——絕不使用輪詢。

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**復原路徑**：當 `last_firmware_state` 為 `HOLD` 或 `error`，且韌體狀態轉為 `IDLE` 時，任何 `FAILED` 或 `CANCELLED` 狀態都會自動清除並回到 `IDLE`（若在 CHANGE 模式下目標等於目前刀具，則回到 `FAILED`）。

**逾時處理**：若 60 秒逾時觸發時韌體仍忙碌，則會設定 `pending_timeout_revert`，並在下一個韌體狀態回呼時才套用 FAILED 狀態，而非立即套用，以避免復原命令與進行中的韌體狀態變更之間產生競態。

---

### 刀具切換模式

| 模式 | 發送的 GCode | FluidNC 行為 | 移動 |
|---|---|---|---|
| **SET**（`M61Q`） | `M61Q<num>` | 僅在解析器狀態中註冊刀具編號 | 無 |
| **CHANGE**（`M6T`） | `M6T<num>` | 觸發 `atc_manual` 巨集：移動到換刀位置、在 HOLD 中暫停、於使用者確認後繼續、以 ETS 進行探測 | 有 |

模式按鈕的標籤會反映目前啟用的模式：
- **SET 模式**：標籤顯示 `M61Q`
- **CHANGE 模式**：標籤顯示 `TX >`，其中 `X` 為目前的刀具編號

點擊模式按鈕（或在模式取得焦點時按下 Button 0）會在兩種模式之間立即切換。此切換一律為即時動作 — 永遠不會進入編碼器編輯模式。

---

### 面板項目

互動式面板包含由 `PanelComponent` 管理的兩個項目：

| 常數 | `panel_id` 變數 | 小工具 | 動作 |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | 切換 SET / CHANGE 模式 |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | 選取目標刀具（0–255） |

當狀態為不可編輯（`MOVING_TO_CHANGE`、`WAITING_USER`、`PROBING`）或 `awaiting_probe_decision` 為 true 時，這兩個項目都會被停用。

---

## 元件架構

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### 靜態變數群組

所有 UI 狀態都保存在靜態的檔案層級變數中（單一實例畫面）：

| 群組 | 關鍵變數 |
|---|---|
| 畫面／元件實例 | `screen_instance`、`panel_component`、`firmware_status_component`、`connection_status_component` |
| 狀態追蹤 | `current_state`、`current_mode`、`current_tool`、`target_tool`、`previous_tool`、`saved_target_tool` |
| 韌體追蹤 | `last_firmware_state`、`pending_timeout_revert` |
| 校調流程 | `awaiting_probe_decision`、`returning_from_probe` |
| 位置節流 | `last_wpos_display_update_ms`、`last_mpos_display_update_ms`、`wpos_update_pending`、`mpos_update_pending` |
| 計時器 | `timeout_timer`、`position_flush_timer`、`transition_timer`、`cleanup_timer` |

---

## 資料流與數值訂閱

畫面在 `create()` 期間訂閱 [ESP3DValues](Core_Platform_and_Infrastructure.md) 可觀察儲存機制中的 8 個索引，並在 `prepareForDestruction()` 中取消訂閱。

| 索引 | 回呼函式 | 效果 |
|---|---|---|
| `parser_state` | `on_parser_state_update` | 取出 `T` 值 → 更新 `current_tool`（僅限可編輯狀態） |
| `firmware_status` | `on_firmware_status_update` | 驅動整個狀態機 |
| `position_wx/wy/wz` | `on_positions_update`（WPos） | 以 250 ms 節流更新 WPos 標籤 |
| `position_mx/my/mz` | `on_positions_update`（MPos） | 以 250 ms 節流更新 MPos 標籤 |
| `server_status` | `on_connection_status_update` | 僅記錄（不影響 UI） |

### `on_firmware_status_update` — 狀態轉換邏輯

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` — 工具擷取

輔助函式 `extract_tool_from_parser_state()` 會呼叫 `esp3dGcodeHandler.extractValue(str, 'T')`，從 FluidNC GCode 解析器狀態字串（例如 `"G0 G54 G17 T2 F0 S0"`）中解析出 `T` 欄位。只有在畫面處於可編輯狀態時，解析結果才會更新 `current_tool`。

---

## 位置顯示與節流

位置顯示會同時呈現 X、Y、Z 的機械位置（MPos）與工作位置（WPos）。由於韌體會在單一狀態回報週期內快速連續輸出全部六個軸，因此採用兩層節流機制，避免 LVGL 標籤更新過於頻繁。

**第 1 層 —— 每次回呼的閘門（250 ms）**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**Tier 2 — 清除計時器（300 ms）**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**為何要為每個群組 Separate 時間戳記與旗標**:`handle()` 會在同一個 LVGL tick 中,從同一份狀態回報派送所有位置回呼。若共用時間戳記,WPos 的直通(passthrough)就可能重設 MPos 的閘門,導致其中一組被餓死。每個群組各自獨立的狀態可確保兩者各自推進。

**為何要從 store 讀取，而非使用回呼帶過來的值**：當一組當中的第一個回呼通過節流閘門時，該群組其餘兩個軸就會被擋下。在通過的那個回呼內部重新從 `esp3dXValues.get_value()` 讀取，可確保三個標籤都以最新儲存的值原子性地一起更新。

---

## 使用者互動模型

### 虛擬按鈕

按鈕組態是動態的——每次呼叫 `setToolChangeState()` 與 `updateVirtualButtons()` 時都會改變：

| 狀態 | 按鈕 0 | 按鈕 1 | 按鈕 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` 啟用 | `change_b` 啟用（若為有效操作） | `back_b` 啟用 |
| MOVING\_TO\_CHANGE / PROBING | 停用 | `stop_b` 啟用（CANCEL） | 停用 |
| WAITING\_USER | 停用 | `change_b` 啟用（RESUME） | 停用 |
| 等待探測決策 | 全部停用 | 全部停用 | 全部停用 |

CHANGE 模式的「有效操作」需要 `current_tool != target_tool`。SET 模式一律有效。

**按鈕 0（OK）**——針對 TARGET 項目，在 `PANEL_NAVIGATION_MODE` 與 `PANEL_EDITING_MODE` 之間切換編碼器；當焦點位於 MODE 項目時則立即切換模式。

**按鈕 1**——依情境而定：

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**按鈕 2（BACK）** — 在 `MOVING_TO_CHANGE`、`WAITING_USER`、`PROBING` 與 `awaiting_probe_decision` 期間被封鎖。其他情況則會觸發標準的 `ESP3D_TRANSITION_START` 清理序列，返回 `RETURN_SCREEN`（主畫面）。

### 面板編碼器互動

| 事件 | 項目 | 效果 |
|---|---|---|
| `ON_ACTIVE` 於 MODE | mode 按鈕 | 立即切換 CHANGE ↔ SET；停留在導覽模式 |
| `ON_ACTIVE` 於 TARGET | target 按鈕 | 開啟 `inputScreen` 進行數字輸入（0–255，最多 3 位數） |
| `ON_CHANGE`（編碼器旋轉）於 TARGET | target 按鈕 | 遞增／遞減 `target_tool`（0↔255 循環）— 僅在編輯模式下 |
| `ON_FOCUS` | 兩者皆是 | 僅記錄 |

### 探測提示流程

在 `M61Q`（SET 模式）成功之後，畫面會疊層顯示兩個按鈕並停用其他所有項目，以提供選擇性的刀長探測：

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

---

## 螢幕生命週期

### 建立（`create()`）

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE`——在建構期間靜音
2. 銷毀任何已存在的 `screen_instance`（防止重複建立）
3. 透過 `ESP3D_TRANSITION_RESET` 重設過渡旗標
4. 從 store 讀取 `parser_state` → 初始化 `current_tool`
5. 若適用，從 `saved_target_tool` 還原 `target_tool`（在 FAILED/CANCELLED 週期之間保留使用者的選擇）
6. 以 3 組虛擬按鈕設定執行 `new (std::nothrow) GenericScreen`
7. `createToolSelectorHeader()` → 含 2 個項目的 `PanelComponent`
8. `createPositionDisplay()` → 6 個位置標籤
9. `createStatusBar()` → 狀態標籤 + spinner + 探測提示按鈕（隱藏）
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. 啟動 `position_flush_timer`（300 ms）
12. 訂閱 8 個 `ESP3DValues` 索引
13. 依目前 store 中的值初始化位置標籤
14. 依目前韌體狀態呼叫 `setToolChangeState(IDLE or FAILED)`
15. `handleProbeScreenReturn()`——若從探測畫面返回則處理其結果
16. `ESP3D_RESTORE_SOUND_STATE`

### 銷毀（`prepareForDestruction()` + `onScreenDestroy()`）

`prepareForDestruction()` 由 `cleanup_executed` 與 `is_prepared_for_destruction` 保護，以避免重複執行。其內容為：

1. 儲存 `target_tool` → `saved_target_tool`（供 FAILED/CANCELLED 使用；SUCCESS 時清除）
2. 取消訂閱全部 8 個 `ESP3DValues` 索引
3. 對三個元件皆呼叫 `prepareForDestruction()`
4. 刪除 `timeout_timer` 與 `position_flush_timer`
5. 移除 LVGL encoder 事件回呼
6. 呼叫 `GenericScreen::prepareForDestruction()`
7. 將所有 UI 元素指標設為 null（避免殘留的 LVGL 物件參照）

`onScreenDestroy()`（LVGL `LV_EVENT_DELETE` 處理常式）接著會刪除 C++ 物件（`panel_component`、`firmware_status_component`、`connection_status_component`、`screen_instance`）並呼叫 `ui_manager.unregisterScreen()`。

### 目標刀具持久化

`saved_target_tool`（static，初始值為 `-1`）串接連續的 `create()` 呼叫。在 FAILED 或 CANCELLED 之後會儲存該值，使用者就不必重新輸入目標刀具。在 SUCCESS 時則清除為 `-1`，使下一次開啟時以 `current_tool + 1` 重新開始。

---

## 記憶體安全

本模組遵循專案的嵌入式記憶體安全規則（請見 `docs/guides/esp32_memory_constraints.md`）：

| 模式 | 套用位置 |
|---|---|
| `new (std::nothrow)` | 全部四個以 heap 配置的物件（`GenericScreen`、`PanelComponent`、`FirmwareStatusComponent`、`ConnectionStatusComponent`） |
| 每次配置後進行 null 與有效性檢查 | `if (!ptr \|\| !ptr->isValid())` 防護、記錄錯誤、刪除、設為 nullptr、返回或降級 |
| 每次存取 LVGL 前呼叫 `lv_obj_is_valid()` | 所有 UI 元素指標的解參照 |
| 固定大小的 `snprintf` 緩衝區 | 所有字串格式化——熱路徑中不使用 `std::string` |
| LVGL 內容中不得有未捕捉的例外 | 降級 overlay 模式：失敗的 overlay 會被靜默跳過，而非拋出例外 |
| 重複釋放防護 | `cleanup_executed` 旗標防止 `prepareForDestruction()` 執行兩次 |
| encoder 回呼清理 | 在 LVGL 物件刪除之前，於 `prepareForDestruction()` 中呼叫 `lv_obj_remove_event_cb()` |

---

## 重要常數與逾時

| 常數 | 值 | 用途 |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | 若韌體未完成，自動取消 M6T 作業並還原刀具 |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | 每個軸群組標籤更新之間的最小間隔（WPos 與 MPos 分開追蹤） |
| 排流計時器週期 | 300 ms | `position_flush_timer` 週期（節流間隔 + 50 ms 餘裕） |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | 按鈕 2（BACK）的導覽目標 |
| 刀具編號範圍 | 0 – 255 | `current_tool` 與 `target_tool`（`uint8_t`）的有效範圍，encoder 旋轉時會繞回 |
| 輸入編輯器最大長度 | 3 位數 | `inputScreen` 對數字刀具輸入所強制限制的长度 |

---

## 相依性

| 模組 | 角色 |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` 與 `ConnectionStatusConfig`——顯示傳輸／伺服器連線狀態的 overlay |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` 與 `FirmwareStatusConfig`——顯示即時 FluidNC 狀態字串的 overlay |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | 選用的換刀後刀具長度探測；結果透過 `probeScreen::getResult()` 與 `probeScreen::clearResult()` 讀取 |
| [common_screens.md](common_screens.md) — modal dialogs | `inputScreen::create()` 用於數字刀具編號輸入（0–255，最多 3 位數） |
| [ui_components.md](ui_components.md) | `GenericScreen`、`PanelComponent`、`VirtualButtonsComponent`、`RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — values | `ESP3DValues` 可觀察 store——`subscribe`、`unsubscribe`、`get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` 派送 `M6T`、`M61Q`、`GRBL_RT_CYCLE_START`；`extractValue()` 解析 parser 狀態 |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — translations | `esp3dTranslationService.translate()` 用於所有 UI 標籤字串 |
| [ui_core.md](ui_core.md) | `UIManager`（`ui_manager`）——畫面註冊、樣式輔助、方向角度 |


## a14 變更

- **換刀器偵測（`$CD`）。** 畫面在每個控制器工作階段中只呼叫一次 `esp3dGcodeHandler.requestToolChangerScan()`（建立時，或控制器在畫面開啟後才連線時）。在答案尚未回覆期間（`fw_tool_changer` = `s`），M6T 模式的 Start 保持停用並顯示說明；若為 `0`（無 `atc:` / `m6_macro:`），M6T 無法啟動，且 no-ATC 訊息會說明原因（返回 M61Q 時清除）；`?`（未知）則維持允許 M6T。請見 [cnc_fluidnc.md](cnc_fluidnc.md#tool-changer-scan--cd-a14)。
- **無換刀器時的 M6T。** 此時 FluidNC 只会更新刀具編號：不移動、不 HOLD，保持 Idle 並推送 `[GC:…T<n>]`。「Idle 期間 Parser T == 目標」在機器保持 Idle 達 `TOOL_CHANGE_NO_ATC_SETTLE_MS`（1 秒，約為 200 ms 下的 5 次自動回報）後視為完成；其間出現任何其他狀態（ATC 開始移動或 HOLD）都會取消此判定。不會還原任何東西，並會自動建議下一把刀，如同換刀已完成。
- **移動中取消。** 在 `MOVING_TO_CHANGE` / `PROBING` 期間取消會發送 feed hold 與 `requestResetBeforeResume()`：下一次 resume 會變成 soft reset，因此已取消的序列永遠不會重新啟動（與探測 STOP 相同）。
- **使用者操作期間不計時。** 當畫面等待使用者換刀（`WAITING_USER`）時不會執行逾時；序列繼續時會重新起算新的 `TOOL_CHANGE_TIMEOUT_MS`（60 秒）。待定的逾時只在 IDLE 時結束：任何其他變化（例如延後 Resume 後的 HOLD → RUN）都不代表序列結束；ALARM 則透過警報處理結束它。
- **錯誤顯示。** 錯誤訊息下方會顯示警告圖示（錯誤為錯誤色，警告為橘色）；訊息有固定寬度並會捲動，而非撐滿整個寬度。錯誤值的比對不分大小寫（`ERROR:<code>` / `Error:…`）。
- **從換刀流程進行探測。**「使用者停止探測」與「未探測就退出」的回報方式與「Ignore」相同：M61Q 已成功，沒有取消任何動作。由此開啟的探測畫面會量測 Z 並顯示提示，而非 `Idle`。
- **靜音防護。** `SoundMuteGuard`（RAII）會在 `create()` 的每條離開路徑（正常返回、提前返回、例外）還原儲存的靜音狀態，因此蜂鳴器不會一直靜音到重新開機。
- MPos / WPos 標題後方加上小型的 `mm` / `in` 單位（所回報位置的單位）。

UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)。

---

## 設計文件（儲存庫）

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
