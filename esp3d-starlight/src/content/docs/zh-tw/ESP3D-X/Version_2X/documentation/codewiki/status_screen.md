---
title: "狀態畫面"
---

# 狀態畫面

**檔案：** `main/display/cnc/screens/status_screen.cpp`  
**命名空間：** `statusScreen`  
**模組群組：** `cnc_shared` → `status_screen`

---

## 總覽

狀態畫面是 CNC 手動控制器（pendant）的主要操作檢視。它在三個獨立區域中呈現即時的機台狀態：

| 區域 | 內容 | 控制方式 |
|---|---|---|
| **位置** | 6 軸 MPos/WPos 顯示 + 極限插銷指示 | 硬體開關（或觸控標題列） |
| **動作** | 5 個輪播子畫面（倍率、快速移動、GC 狀態、主軸／冷卻、工作） | 硬體電位器（或圖示按鈕列） |
| **按鈕** | 實體／虛擬按鈕，具有兩種行為模式 | 按鈕 1（在 Navigation ↔ Control 之間輪換） |

所有內容僅建立一次，並採用**延遲載入**，透過切換顯示／隱藏來減少在資源受限的 ESP32 硬體上的記憶體與 LVGL 物件負擔。

---

## 版面配置

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

---

## 列舉

### `PositionsAreaMode`

控制位置區域中顯示的內容。由硬體的 4 段開關（位置 0–3）驅動，或在僅觸控版本中由點擊標題列驅動（循環 0–2；鎖定不納入觸控循環）。

| 值 | 列舉 | 開關位置 | 顯示 |
|---|---|---|---|
| `none` | 0 | — | 初始哨兵值；尚未顯示任何內容 |
| `mpos_only` | 1 | 0 | 僅 MPos，大字體 |
| `wpos_only` | 2 | 1 | 僅 WPos，大字體 |
| `mpos_and_wpos` | 3 | 2 | 兩個欄位，中字體 |
| `locked` | 4 | 3 | 以 `mpos_and_wpos` 方式繪製，並啟用 UI 鎖定 |

### `ButtonsAreaMode`

透過按鈕 1 的按下／放開來循環切換。

| 值 | 按鈕 0 | 按鈕 1 | 按鈕 2 |
|---|---|---|---|
| `navigation` | SET（切換面板編輯） | SWITCH（循環切換模式） | BACK（→ 主畫面） |
| `control` | STOP（`$X`） | SWITCH（循環切換模式） | PAUSE（`!`）或 RESUME（`~`），依 `firmware_status` 決定 |

### `ActionAreaView`

由電位器控制（0–100 % 對應到循環重複的 50 單位週期，每個檢視佔 10 個單位）。僅觸控版本則改用一排／一列共 5 個圖示按鈕。

| 值 | 索引 | 電位器範圍 | 內容 |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | 進給＋主軸覆寫按鈕＋重設 |
| `rapid_gcodes` | 1 | 10–19 % | 快速移動覆寫（25 / 50 / 100 %） |
| `gc_status` | 2 | 20–29 % | G5X / G2X 按鈕（`G54` 優先於 `G21`，開啟 GC 狀態畫面）、進給速率、主軸轉速 |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5（主軸）＋ M7/M8/M9（冷卻） |
| `job_status` | 4 | 40–49 % | 工作狀態標籤＋工作進度條＋規劃器緩衝條 |
| `none` | 255 | — | 未啟用任何檢視（初始化前的哨兵值） |

---

## 狀態變數

### 核心模式狀態

| 變數 | 型別 | 說明 |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | 目前作用中的位置顯示模式 |
| `current_buttons_mode` | `ButtonsAreaMode` | 目前作用中的按鈕行為模式 |
| `current_action_view` | `ActionAreaView` | 目前作用中的動作子檢視 |
| `axis_count` | `uint32_t` | 作用中的軸數（1–6，來自 `ESP3DValuesIndex::axis_count`） |
| `potentiometer_value` | `int32_t` | 最後已知的電位器數值（0–100） |
| `action_area_enabled` | `bool` | 動作項目是否啟用（false = 已鎖定或未連接） |
| `lock_state_on_entry` | `bool` | 進入畫面時記錄的使用者鎖定狀態；離開開關位置 3 時還原 |

### 預設／恢復狀態

| 變數 | 型別 | 說明 |
|---|---|---|
| `preset_action_view_` | `int8_t` | 在 `create()` 時要顯示的預先設定檢視（−1 = 由電位器決定） |
| `preset_buttons_mode_` | `int8_t` | 在 `create()` 時的預先設定按鈕模式（−1 = navigation） |
| `potentiometer_shift_` | `int32_t` | 當預先設定檢視作用時，套用至電位器讀值的計算單位偏移量 |
| `resume_action_view_` | `int8_t` | 從輸入／訊息方塊畫面返回時要還原的檢視；**不會**被 `prepareForDestruction()` 重設，因此可跨越銷毀／重建週期而保留 |

### 顯示最佳化狀態

| 變數 | 說明 |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | WPos 與 MPos 群組各自獨立的節流時間戳記（最少 250 ms） |
| `wpos_update_pending` / `mpos_update_pending` | 輸出旗標：某個群組被節流時設定；由輸出計時器清除 |
| `position_flush_timer` | 300 ms 單次計時器，用於清空待處理的位置更新 |
| `last_planner_display_update_ms` | 規劃器緩衝條的節流時間戳記（最少 500 ms） |
| `last_known_pin_states[8]` | 最後見到的引腳狀態字串；未變更時會跳過 LVGL 樣式呼叫 |

---

## 主要資料結構

### `InputScreenContext`

保存數值輸入畫面（進給速率、主軸轉速）所需的字串與範圍。使用 struct 可避免在熱路徑中產生多個配置於堆積的 `std::string` 暫存物件。

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

將某個 `ActionAreaView` 對應到屬於它的控制面板項目 ID，供 `enableView()` 與 `enableAllActionItems()` 使用，可批次啟用／停用控制面板項目，而無需撰寫各檢視專屬的 `switch` 陳述式。

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## 螢幕生命週期

```mermaid
flowchart TD
    A["setInitialState()（可選）"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← 100 毫秒計時器"]
    K --> L[["畫面使用中"]]
    L --> M["使用者互動／數值更新"]
    M --> N{"離開畫面？"}
    N -- "按鈕 2／msg-box／input" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["刪除元件、重設靜態變數"]
```

### `create()` — 進入點

1. 重設所有 transition-guard 狀態。
2. 建立 `GenericScreen`（容器、虛擬按鈕、畫面物件）。
3. 建立標題標籤（`MPos` / `WPos` / 雙顯示）。
4. 建立位置區域與動作區域的容器，以及電位器進度條／圖示列。
5. 建立 `PanelComponent`（可聚焦項目的導覽）。
6. 呼叫 `createPositionsContentsArea()` — 將標籤指標陣列初始化為 `nullptr`；實際標籤採延遲建立。
7. 呼叫 `createActionAreaViews()` — 註冊檢視容器但不填入內容；檢視採延遲建立。
8. `initializeEventHandlers()` — 註冊開關、電位器與編碼器的 LVGL 事件；訂閱所有 `ESP3DValues`。
9. `performInitialSetup()` — 讀取初始軸數、電位器與開關位置，套用任何 `preset_action_view_` / `preset_buttons_mode_`，並呼叫 `showPositionsMode()` 與第一次的 `showActionView()`。
10. `createDeferredComponents()` — 排定一個 100 ms 的計時器，用於建立 `FirmwareStatusComponent` 與 `ConnectionStatusComponent`。
11. 在 `LV_EVENT_DELETE` 上註冊 `onScreenDestroy`。
12. 套用顯示器旋轉。

### `prepareForDestruction()`

在 LVGL 物件樹被刪除之前呼叫一次。透過 `cleanup_executed_` / `is_prepared_for_destruction_` 旗標進行防護。

- 重設 `preset_action_view_`、`preset_buttons_mode_`、`potentiometer_shift_`、`last_active_override_item_id_`。
- 從作用中的畫面移除 LVGL 事件回呼。
- 在 `PanelComponent`、`FirmwareStatusComponent`、`ConnectionStatusComponent` 與 `GenericScreen` 上呼叫 `prepareForDestruction()`。
- 取消訂閱所有 `ESP3DValues` 訂閱。
- 若 `position_flush_timer` 與 `deferred_components_timer` 仍在運作，則將其刪除。

### `onScreenDestroy()` — `LV_EVENT_DELETE`

若尚未呼叫過 `prepareForDestruction()`，則進行緊急清理。接著：

- 刪除 `panel_component`、`firmware_status_component`、`connection_status_component`。
- 將畫面從 `UIManager` 中登註。
- 刪除 `status_screen_obj_instance`。
- 將所有靜態指標與數值變數重設為安全預設值。

---

## 延遲載入 — 位置區域

標籤**不會**在畫面建構時建立。`createPositionsContentsArea()` 只會將指標陣列清零。`showPositionsMode()` 會在第一次呼叫時，依要求.mode 建立所需的標籤物件，之後的呼叫則重複使用它們。

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["隱藏所有現有標籤"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["針對每個啟用軸"]
    Loop --> Check{"標籤存在嗎？"}
    Check -- 否 --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["設定位置並顯示"]
    Check -- 是 --> Show
    Show --> PinCheck{"引腳指示器存在嗎？"}
    PinCheck -- 否 --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["設定位置 + 顯示"]
    PinCheck -- 是 --> ShowPin
    ShowPin --> NextAxis["下一軸"]
```

### 雙模式與單模式標籤集

| 模式 | 軸字母標籤 | 數值標籤 | 額外 |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]`（大型字型） | `position_axis_labels[i]`（大型字型） | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]`（中型字型） | `position_mpos_labels[i]` + `position_wpos_labels[i]`（各為中型字型） | WPos 欄位位於 `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## 延遲載入 — 動作檢視

`showActionView()` 會在第一次被要求時建立該檢視的 LVGL 物件，之後的切換則只隱藏／顯示容器。

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"view == current_action_view?"}
    Guard -- 是 --> Return["return（無操作）"]
    Guard -- 否 --> DisableOld["enableView(old_view, false)\n隱藏舊容器"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"容器已填充？"}
    Lazy -- 否 --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\n顯示容器\n面板：setFocusedItem()"]
    Lazy -- 是 --> EnableNew
    EnableNew --> ReApplyLock{"action_area_enabled == false?"}
    ReApplyLock -- 是 --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- 否 --> Done["完成"]
    Disable --> Done
```

---

## 硬體輸入處理

### 開關 → `switch_event_cb`

接收 `LV_EVENT_SWITCH_PRESSED`，其內容為帶有 `btn_id`（0–3）的 `control_event_t`。

| btn_id | PositionsAreaMode | 備註 |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | 強制執行 `userSetLockState(true)`；離開時還原 `lock_state_on_entry` |

鎖定／解鎖的狀態轉換會觸發 `updateActionAreaState()`，以啟用或停用所有面板項目與虛擬按鈕。

### 電位器 → `potentiometer_event_cb`

接收 `LV_EVENT_POTENTIOMETER_CHANGED`，其內容為 `steps`（0–100）。透過 `mapPotentiometerToView()` 對應至某個檢視（50 單位一個循環，每 10 單位一個檢視）。檢視變更時會呼叫 `showActionView()`；進度條則一律更新。

**僅觸控的電位器模擬：** 一排（直向）或一列（橫向）的 5 個圖示按鈕（`pot_view_selector`）會取代進度列。每個按鈕透過合成 `LV_EVENT_POTENTIOMETER_CHANGED` 事件並抑制中間的嗶聲，直接選取對應的檢視畫面。

### 編碼器 → `encoder_event_handler`

將 `LV_EVENT_KEY` 轉發給 `PanelComponent::handleEncoderEvent()`。每次移動後都會呼叫 `updateMCodeButtonsState()`，讓 M 程式碼按鈕的顏色與焦點位置保持同步。

**僅觸控的編碼器模擬：** 當 `encoder_emulation_active_` 為 true 時，按鈕 1 透過 `VirtualButtonsComponent::emitEncoderStep()` 發出 `+1` 步進，按鈕 2 發出 `−1` 步進。編輯期間會透過 `ShowEncoderControls()` 隱藏電位器圖示列。

### 按鈕 0 — SET / STOP

| 模式 | 放開時的動作 |
|---|---|
| `navigation` | 在 `PANEL_NAVIGATION_MODE` 與 `PANEL_EDITING_MODE` 之間切換 `PanelComponent`；顯示／隱藏編碼器控制項 |
| `control` | 傳送 `$X`（解除警報） |

### 按鈕 1 — SWITCH（永遠）

按下／放開：將 `current_buttons_mode` 加 1 後對 2 取餘數，並呼叫 `updateButtonsArea()`。在觸控編碼器模擬模式下：按下時發出 `+1` 編碼器步進。

### 按鈕 2 — BACK / PAUSE-RESUME

| 模式 | 放開時的動作 |
|---|---|
| `navigation` | 透過 `ESP3D_TRANSITION_START` 巨集導航至 `RETURN_SCREEN`（主畫面） |
| `control` | 若 `firmware_status` 以 `"HOLD"` 開頭：傳送 `GRBL_RT_CYCLE_START`；否則以高優先權傳送 `GRBL_RT_FEED_HOLD` |

---

## 面板事件 — `onPanelEvent`

`PanelComponent` 會傳遞四種回呼類型：

| 類型 | 意義 | 典型動作 |
|---|---|---|
| `ON_FOCUS` | 編碼器將焦點移到此項目 | 停用上一個項目、將面板設回 `NAVIGATION_MODE`、呼叫 `ShowEncoderControls(false)` |
| `ON_ACTIVE` | 項目進入編輯模式 | 突顯按鈕、呼叫 `ShowEncoderControls(true)`（覆寫、WCS），或立即傳送 G 程式碼（快速移動、M 程式碼、重置按鈕） |
| `ON_CHANGE` | 在編輯模式下的編碼器步進 | 傳送即時 G 程式碼位元組（進給／主軸覆寫步進、WCS 預覽更新） |
| `ON_STANDBY` | 項目離開編輯模式 | 停用按鈕、呼叫 `ShowEncoderControls(false)`，若有變更則傳送最後的 WCS 命令 |

### WCS / 單位：GC 狀態畫面（a14）

WCS 選擇器已從狀態畫面移出。`gc_status` 檢視畫面的 G5X / G2X 按鈕（兩列：上方為作用中的 WCS、下方為工作單位，例如 `G54` / `G21`，佔用左欄）會開啟 **GC 狀態畫面**（`gcStateScreen`、`main/display/cnc/screens/gc_state_screen.cpp/.h`、畫面類型 `gc_state`）。即使該檢視在其他情況下被停用，此按鈕仍然可以存取，因為該畫面會自行保護其編輯動作。UX 流程：[gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md)。

GC 狀態畫面：

- 唯讀顯示解析器狀態報告（`[GC:…]`、`parser_state` 值）。
- **G5X 按鈕：** 編輯方式與舊的狀態畫面 WCS 項目相同：啟用 → 用編碼器／方向鍵循環切換 G54…G59（`nextWcs()`，會循環；若是延伸的 `G59.x` 或未知值則從 G54 / G59 重新開始）→ 停用時傳送，且僅在有變更且仍被允許時才傳送。按鈕會顯示它即將傳送的 WCS（G54 作用中 → `G55`）。
- **單位按鈕：** 同時切換工作單位**與**報告單位，不需確認：mm = `G21` + `$13=0`（FluidNC 上為 `$report_inches=false`）、in = `G20` + `$13=1`（`$report_inches=true`）；其參考依據是報告單位，而非 G20/G21。之後會讀回報告單位。此設定在 grbl / grblHAL 上會保留（EEPROM 中的 `$13`），在 FluidNC 上僅存在於 RAM。按鈕會顯示另一個報告單位。
- 兩個按鈕僅在機器處於 Idle、已連線（除非有 `NO_CONNECTION_LOCK`）、已解鎖，且沒有工作正在執行或暫停時才啟用（`canChangeModalState()`，與 jog 畫面的 WCS 按鈕共用）。
- `sendModalCommand(cmd)` 會傳送該模態命令，然後再次要求解析器狀態（`$G`），用於韌體本身不會推送 `[GC:]` 的情況（FluidNC 會推送）；失敗時會發出錯誤嗶聲並回傳 false。`unitCode(parser_state)` 會回傳 `G20` 或 `G21`（以最後一個符合者為準，預設為 `G21`）。

### 位置單位（`position_unit.h`，a14）

小型的 `mm` / `in` 標籤會緊接在 MPos / WPos 標題之後（`updatePositionUnitLabels()`）：顯示的是狀態報告中位置的單位（`report_unit`，來自 `$13` / `report_inches`），**不是** G20/G21。`positionUnitText(rotary)`（旋轉軸為度數）與 `parserStateHasWord()` 由狀態、jog、探測與換刀畫面共用，這些畫面也會用它來顯示作用中 WCS 的徽章。

---

## 傳送的 G 程式碼命令

| 動作 | 命令 | 優先權 |
|---|---|---|
| 進給覆寫 +10 % | `GRBL_RT_FEED_INC_10` | 高 |
| 進給覆寫 −10 % | `GRBL_RT_FEED_DEC_10` | 高 |
| 進給覆寫重置 | `GRBL_RT_FEED_100_PERCENT` | 一般 |
| 主軸覆寫 +10 % | `GRBL_RT_SPINDLE_INC_10` | 高 |
| 主軸覆寫 −10 % | `GRBL_RT_SPINDLE_DEC_10` | 高 |
| 主軸覆寫重置 | `GRBL_RT_SPINDLE_100_PERCENT` | 高 |
| 快速移動 25 % | `GRBL_RT_RAPID_25_PERCENT` | 一般 |
| 快速移動 50 % | `GRBL_RT_RAPID_50_PERCENT` | 一般 |
| 快速移動 100 % | `GRBL_RT_RAPID_100_PERCENT` | 高 |
| 主軸順時針 | `M3` | 一般 |
| 主軸逆時針 | `M4` | 一般 |
| 主軸關閉 | `M5` | 一般 |
| 霧狀冷卻切換 | `GRBL_RT_COOLANT_MIST_TOGGLE` | 高 |
| 液狀冷卻切換 | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | 高 |
| 兩者皆關閉（M9） | mist toggle + flood toggle | 高 × 2 |
| 狀態請求 | `GRBL_RT_STATUS_REPORT` | 一般 |
| 解除警報 | `$X` | 一般 |
| 進給保持（暫停） | `GRBL_RT_FEED_HOLD` | 高 |
| 循環啟動（繼續） | `GRBL_RT_CYCLE_START` | 一般 |
| WCS 選取 | `G54`…`G59`（來自 GC 狀態畫面） | 一般 |
| 進給速率 | `F<value>`，以工作單位輸入並顯示；數值未變更時不會傳送（a14） | 一般 |
| 主軸轉速 | `S<value>` | 一般 |
| 解析器狀態更新 | F / S 之後的 `$G`（FluidNC 上不需要，因為它會在 S / F 變更時推送 `[GC:]`） | 一般 |
| STOP | 停止供應主機資料流，然後執行軟重置 `0x18`（清空規劃器） | 高 |

---

## 數值訂閱

所有訂閱都在 `initializeEventHandlers()` 中註冊，並在 `prepareForDestruction()` 中移除。

```mermaid
flowchart LR
    subgraph "ESP3DValues 訂閱"
        AX["axis_count"]
        BB["buffer_blocks"]
        SS["server_status"]
        PS["pin_states"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["feed_override"]
        RO["rapid_override"]
        SO["spindle_override"]
        FR["feed_rate"]
        SPD["spindle_speed"]
        PAR["解析器狀態"]
        JS["任務狀態"]
        JP["任務進度"]
        FS["韌體狀態"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### Callback 行為細節

| Callback | 主要行為 |
|---|---|
| `on_axis_count_update` | 限縮為 1–6；呼叫 `updatePositionsAreaMode()`，該函式會再次執行 `showPositionsMode()` |
| `on_positions_update` | **節流**：每群組 250 ms（WPos/MPos 分開追蹤）。待處理的更新由 `position_flush_timer` 一次輸出。只對已可見的 label 更新 `lv_label_set_text()`；版面變更延後至模式變更路徑處理。 |
| `on_pins_state_update` | **變更偵測**：與 `last_known_pin_states` 比較；若字串完全相同則跳過所有 LVGL 樣式操作。最多以 10 Hz 由 CNC 狀態輪詢觸發；變更偵測可避免多餘的 `lv_obj_set_style_*` 呼叫。 |
| `on_connection_status_update` | 將 `"C"` 對應至 `systemSetLockState(false)`；任何其他值 → `systemSetLockState(true)`。呼叫 `updateActionAreaState()`。 |
| `on_overrides_update` | 依 `ESP3DValuesIndex` 分流：更新 `feed_override_item_id` 文字（`F: X%`）、`spindle_override_item_id` 文字（`S: X%`）、`rapid_override_label`、`feed_value_label` 或 `spindle_value_label`。 |
| `on_parser_state_update` | 擷取 WCS（`extractWCS`）、進給（`F` 值）、主軸（`S` 值）；更新對應的 label；呼叫 `updateMCodeButtonsState()`。 |
| `on_job_status_update` | 更新 `job_status_label` 文字。 |
| `on_job_progress_update` | 更新 `job_progress_label` 文字，並以動畫更新 `job_progress_bar` 的值。 |
| `on_planner_buffer_update` | **節流**：500 ms。設定 `planner_progress_bar` 的值；呼叫 `updatePlannerProgressBarStyle()` 將列條著色為綠／橘／紅（≥73 % → 綠、≥40 % → 橘、<40 % → 紅）。 |
| `on_firmware_status_update` | 若 `current_buttons_mode == control`，則呼叫 `updateButtonsArea()`，在 PAUSE 與 RESUME 之間切換按鈕 2 的圖示。 |

---

## 動作區域 — 啟用／停用邏輯

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- 是 --> Disable
    L1 -- 否 --> L2{"server_status == 'C'?\n（若為 NO_CONNECTION_LOCK 則跳過）"}
    L2 -- 否 --> Disable
    L2 -- 是 --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"action_area_enabled 有變更嗎？"}
    Enable --> Changed
    Changed -- 否 --> NoOp["無動作"]
    Changed -- 是 --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["panel_component->disableItem() 套用於所有檢視項目"]
    Apply --> VButtons["VirtualButtonsComponent：以 enabled 旗標更新按鈕"]
    Apply --> LVState["在動作按鈕上執行 lv_obj_add/clear_state(LV_STATE_DISABLED)"]
```

批次停用之後，G5X / G2X 按鈕一律會重新啟用：它只會開啟 GC 狀態畫面，而該畫面的編輯在該處受到保護。

**情境式按鈕規則（a14）：**

- OK（SET）：在加工狀態檢視中停用（此處沒有可編輯項目）；會先離開編輯模式，讓使用者一律可以退出。
- STOP：僅在機器移動或保持（hold）時、或加工正在串流時啟用（主機串流的加工可能在狀態回報之間，而韌體仍回報 IDLE）；它也取決於加工狀態。
- PAUSE / RESUME：在 RUN / JOG 中為進給保持（feed hold），在 HOLD 中為週期啟動（cycle start）。
- 啟用只套用在可見的檢視：隱藏的檢視維持停用，否則編碼器會導覽到看不見的項目。當停用動作導致面板失去焦點時，會將焦點交還給可見檢視中第一個啟用的項目。
- 檢視 → 項目 id 的表格會依實體（instance）重設（殘留的 id 可能與下一個實體的面板項目產生別名衝突）。

**進給與主軸顯示（a14）：** F 是以工作單位（G20/G21）輸入並顯示，與手搖進給速率相同；當韌體以其他單位回報 `[GC:]` 的 F 時，會轉換後顯示（FluidNC 一律以 mm/min 回報：G20 中的 `F10` 對應 `F254`）。確認未變更（可能已四捨五入）的值時不會傳送任何內容，因此程式化的進給永遠不會被改變。`r` = 實際值（狀態回報 `FS:`），`s` = 設定值（解析器狀態）。

**檢視與焦點還原（a14）：** 當前往輸入框或訊息框時，會記住目前的檢視與取得焦點的項目（重新建立後項目 id 會改變）；兩者在 `create()` 結束時還原。

---

## M-Code 按鈕顏色

檢視 3（`spindle_coolant`）會顯示 M3/M4/M5 與 M7/M8/M9 按鈕。其背景顏色反映目前機器狀態，此狀態由 `ESP3DValuesIndex::parser_state` 透過 `esp3dGcodeHandler.parseMCodes()` 解析而得。

| 狀態 | 背景 | 圖示顏色 |
|---|---|---|
| 啟用中 | `ESP3D_ACCENT_ACTIVE_COLOR` | `text_on_active` token |
| 未啟用 | `ESP3D_SCREEN_BACKGROUND_COLOR` | `text_primary` token |

解析器狀態不明時的主動規則：
- 未回報主軸 M-code → M5 顯示為啟用。
- 未回報冷卻 M-code → M9 顯示為啟用。
- M7 與 M8 可同時存在；M9 會排除兩者。

`updateMCodeButtonsState()` 會由 `on_parser_state_update`、`encoder_event_handler`、`showActionView()` 與 `enableAllActionItems()` 呼叫。

---

## 電位器映射詳細

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` 在 `performInitialSetup()` 中的計算方式如下：

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

使得電位器的實體靜止位置能對應到預設檢視，而無需使用者轉動旋鈕。

---

## 畫面切換安全性

畫面切換遵循全專案的 `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` 巨集鏈（請參閱 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)）：

1. `cleanup_timer_cb` 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之後觸發：呼叫 `prepareForDestruction()`，並排程 `transition_timer`。
2. `transition_timer_cb` 在第二段延遲之後觸發：在目標畫面上呼叫 `createScreen()`。
3. `onScreenDestroy` 在 LVGL 銷毀舊畫面物件樹時觸發。

`is_prepared_for_destruction_` 與 `cleanup_executed_` 兩個守衛可防止在使用者於第一個計時器觸發前又觸發第二次切換時發生雙重清理。

當畫面離開並前往輸入畫面或訊息方塊畫面時，會在呼叫 `prepareForDestruction()` 之前先將 `resume_action_view_` 設為 `current_action_view`。重新建立時，`performInitialSetup()` 會讀取 `resume_action_view_` 並將其轉換為 `preset_action_view_`，以便自動還原相同的檢視。

---

## 延遲元件建立

`createDeferredComponents()` 會在 `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`（100 ms）排程一次性的 `lv_timer`，以建立：

- `FirmwareStatusComponent` — 左上角覆層；顯示韌體狀態字串。請參閱 [firmware_status.md](firmware_status.md)。
- `ConnectionStatusComponent` — 右上角覆層；顯示傳輸層／伺服器狀態。請參閱 [grbl_module_connection_status.md](grbl_module_connection_status.md)。

計時器控制代碼會存放在 `deferred_components_timer`，如此 `prepareForDestruction()` 就能在畫面於計時器觸發前被銷毀時（例如快速導覽）取消它。

---

## 公開 API

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

預先設定 `create()` 將套用的檢視與按鈕模式。必須在 `create()` 之前呼叫。任一參數傳入 −1 即使用預設值（由電位器驅動的檢視、導覽模式）。

| 參數 | 類型 | 預設值 | 說明 |
|---|---|---|---|
| `view` | `ActionView`（對應 `ActionAreaView`） | −1 | 進入畫面時要顯示的檢視 |
| `buttons_mode` | `ButtonsMode`（對應 `ButtonsAreaMode`） | −1 | 進入時的分類模式 |

由 `main_screen.cpp` 在從特定情境啟動狀態畫面時呼叫（例如執行中的工作 → `control` 模式下的 `job_status` 檢視）。

### `create()`

建立並啟動狀態畫面。在關鍵配置失敗（畫面容器、面板元件）時會拋出 `std::runtime_error`。非關鍵失敗（韌體／連線狀態元件）會被記錄但不會中止建立程序。

---

## 軸向字母解析

`axisLetterAt(uint32_t i)` 會解析軸索引 `i` 要顯示的字母：

1. 讀取 `ESP3DValuesIndex::axis_names`（由 grblHAL 的 `$376` UVW 回應填入）。
2. 若未設定則退回使用 `"XYZABC"`（FluidNC、grblHAL ≤3 軸）。

`updatePinsStates()` 中的引腳狀態比對也會使用 `axisLetterAt()`，以正確地將 grblHAL 的 `|Pn:` 回報比對到重新命名的 UVW 軸。

---

## 條件式編譯

| 功能旗標 | 關閉時 | 開啟時 |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 無實體編碼器；編輯時以按鈕 1／2 進行編碼器模擬 | 實體編碼器事件經由 `encoder_event_handler` 處理 |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 無實體電位器；以 5 個圖示按鈕取代進度列來選擇檢視 | 由電位器的 `steps` 驅動 `mapPotentiometerToView()` ＋進度列 |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 無實體開關；標題列變成觸控按鈕，循環切換 `mpos_only` → `wpos_only` → `mpos_and_wpos` | 4 段開關直接驅動 `PositionsAreaMode` |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` 在中斷連線時鎖定操作區 | 操作區狀態與連線狀態無關 |

---

## LVGL 效能限制

遵循全專案的 LVGL 限制（在 Core 1 上以單執行緒運作）：

| 技術 | 套用位置 |
|---|---|
| **節流回呼** | `on_positions_update`（250 ms，WPos／MPos 各有獨立時間戳）；`on_planner_buffer_update`（500 ms） |
| **輸出計時器** | `position_flush_timer`（300 ms 一次性）會清空先前被節流的待處理位置更新 |
| **變更偵測** | `on_pins_state_update` — 當引腳字串相同時跳過所有 `lv_obj_set_style_*` 呼叫 |
| **延遲建立物件** | 位置標籤與操作檢視容器僅在首次使用時建立 |
| **以顯示／隱藏取代建立／刪除** | 所有位置標籤組與全部 5 個檢視容器在模式／檢視變更時是被隱藏，而非銷毀 |
| **延遲建立重量型元件** | `FirmwareStatusComponent` 與 `ConnectionStatusComponent` 在畫面建立後 100 ms 才建立 |
| **聲音抑制** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` 會包覆那些否則會觸發多次重疊嗶聲的檢視切換序列 |

---

## 相依元件

| 元件 | 角色 | 參考 |
|---|---|---|
| `GenericScreen` | 基礎畫面容器＋虛擬按鈕 | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | 可聚焦項目導覽＋編碼器分派 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | 左上角狀態覆層 | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | 右上角連線覆層 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | 實體／虛擬按鈕管理＋開關／電位器模擬 | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | 數值／文字輸入模態視窗（進給速率、主軸轉速） | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | 資訊／確認模態視窗（GC 資訊） | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | 可觀察系統 — 所有 CNC 狀態 | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | G-code 傳送＋解析器輔助函式（`parseMCodes`、`extractValue`、`extractWCS`） | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | 主題權杖、鎖定狀態、畫面註冊 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | 標籤翻譯 | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## 設計文件（程式碼儲存庫）

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
