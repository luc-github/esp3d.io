---
title: "設定清單畫面"
---

# 設定清單畫面

## 總覽

**設定清單畫面**（`settings_settings_list_screen`）是一個可捲動的清單型 UI 畫面，提供所有可設定的手持器（pendant）選項。它是設定階層中的第二層，可從上層的[設定畫面](settings_settings_screen.md)中選取**設定編輯器**區段進入。

此畫面建構於 [`ListMenuScreen`](ui_components.md) 之上，呈現一個扁平且可捲動的異質設定項目清單。每個項目屬於兩種行為類型之一：

| 類型 | 行為 |
|---|---|
| **導覽** | 點擊／OK 會開啟次級畫面（輸入、掃描、確認） |
| **切換** | 點擊／OK 會就地翻轉一個布林 NVS 值；勾號會立即更新 |

所有項目、其標籤以及其啟用／可見性，都是在**執行階段**（runtime）依據目前使用中的傳輸方式、建置旗標與 NVS 值來解析，使清單能完全配合目前的韌體變體與連線模式。

---

## 架構

### 在畫面階層中的位置

```mermaid
graph TD
    MAIN["主畫面<br/>(main_screen)"]
    SETTINGS["設定畫面<br/>(settings_screen)<br/>CircularMenu"]
    LIST["設定清單畫面<br/>(settings_list_screen)<br/>← 目前模組 →"]
    POLLING["輪詢畫面"]
    TIMEOUT["螢幕逾時畫面"]
    INPUT["輸入畫面<br/>(文字 / 數字 / PIN / 清單)"]
    MSG["訊息方塊畫面<br/>(確認 / 資訊)"]

    MAIN -->|"設定區段"| SETTINGS
    SETTINGS -->|"設定編輯器區段"| LIST
    LIST -->|"輪詢"| POLLING
    LIST -->|"螢幕逾時"| TIMEOUT
    LIST -->|"檔案副檔名 / SSID / 密碼<br/>伺服器位址 / 連接埠 / WS 路徑<br/>驗證 PIN / 通行金鑰 / 步數 / 進給速率"| INPUT
    LIST -->|"忘記 WiFi / 忘記 BT 主機"| MSG
    LIST -->|"返回按鈕"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### 元件關係圖

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : 建立並擁有
    settingsListScreen --> SettingItem : 持有向量
    settingsListScreen --> JogSettingAxisData : 使用靜態陣列
    settingsListScreen --> UIManager : 註冊畫面
    settingsListScreen --> ESP3DSettings : 讀寫 NVS
    settingsListScreen --> ESP3DValues : 讀取 axis_names
    settingsListScreen --> ESP3DTranslationService : 翻譯標籤
    ListMenuScreen --> UIManager : 樣式來自
```

---

## 核心資料結構

### `SettingItem`

描述設定清單中的單一列。所有列都存放在 `std::vector<SettingItem>` 中，該容器由 `initializeSettingItems()` 在建立畫面時組建一次。

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### `SettingType` 列舉

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

一個靜態的編譯期陣列，將軸索引（0–5）對應到其 NVS 設定鍵值。由 `openJogStepsEditor()` 與 `openJogFeedrateEditor()` 使用。

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

軸的顯示字母是在執行階段透過 `ESP3DValuesIndex::axis_names` 解析（以支援 grblHAL 的 `$376` UVW 重新命名），若該位置的 observable 未設定或為空，則退回使用靜態字母。

---

## 設定項目型錄

所有項目都由 `initializeSettingItems()` 建立於單一的扁平 `std::vector` 中，並依下文所述順序呈現。

### 1 — 導覽設定（開啟次級畫面）

```mermaid
graph LR
    subgraph "一律顯示"
        POLL[輪詢間隔]
    end
    subgraph "視建置／傳輸條件而定"
        TO["螢幕逾時<br/>BRIGHTNESS_CONTROL"]
        EXT["檔案副檔名<br/>非 grblHAL"]
        AUTH["藍牙 PIN／BLE 密碼金鑰<br/>BT_SERIAL 或 BT_BLE"]
        FBT["忘記藍牙主機<br/>BT_SERIAL 或 BT_BLE"]
        SSID["WiFi SSID<br/>WIFI_FEATURE"]
        PWD["WiFi 密碼<br/>WIFI_FEATURE"]
        FW["忘記 WiFi<br/>WIFI_FEATURE"]
        SA["伺服器位址<br/>IP_CNC_CLIENT"]
        SP["伺服器連接埠<br/>IP_CNC_CLIENT"]
        WS["WS 路徑<br/>WS_CLIENT_SERVICE"]
        WHEEL["滾輪靈敏度<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - 文字"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - 確認"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**滾輪靈敏度(a14,`ESP3D_HARDWARE_ENCODER_FEATURE`):** `onWheelSensitivityClick()` 會針對 `esp3d_jog_wheel_sensitivity` 開啟 [range editor](settings_selection_screens.md)(0–100,步進 1),完成後返回 `settings_list`。弧線下方的說明為 Off(0)、Low(1–33)、Medium(34–66)或 High(67–100);`on_set` 會將該位元組寫入 NVS。jog 畫面在進入時會讀取值:0 = 傳統手輪 jog,1–100 = 進給跟隨滾輪轉速,且超過速度閾值時會使用下一段步進(請參閱 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md))。

### 2 — 切換設定(就地布林反轉)

| 標籤 | NVS 鍵 | 條件 |
|---|---|---|
| 巨集 | `esp3d_macros_enabled` | 一律顯示 |
| 探測 | `esp3d_probe_enabled` | 一律顯示 |
| 換刀 | `esp3d_change_tool_enabled` | 在 GRBL 上隱藏 |
| 略過安全焦點 | `esp3d_bypass_safety_focus` | 一律顯示 |
| 顯示所有軸 | `esp3d_jog_show_all_axes` | 一律顯示,位於 jog 軸列上方 |
| 指令使用位置單位 | `esp3d_jog_position_unit` | 切換式,一律顯示,緊接在「顯示所有軸」之後 |
| MPG 模式 | `esp3d_mpg_enabled` | 僅限 grblHAL;在 Telnet/WebSocket 傳輸下隱藏 |
| 交換 RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | 僅限 Serial 或 UART ext 傳輸 |

切換某個開關時,`toggleSetting()` 會立即:
1. 讀取目前的 NVS 位元組。
2. 將其反轉並寫回。
3. 套用該項目專用的副作用(見下表)。
4. 呼叫 `refresh_visible_items()` 重新繪製可見的列(僅更新 ✓/✗ 符號,不需重新載入整個畫面)。

每個切換開關的副作用:

| 切換開關 | 副作用 |
|---|---|
| **巨集已啟用** | `macroManager::loadFromFile()` |
| **巨集已停用** | `macroManager::clearAllMacros()` + `markClean()` |
| **MPG 模式**(grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()`:由 host 任務立即套用,不需重新啟動(自 2026-12-03 起) |
| **交換 RX/TX** | 即時呼叫 `serialClient.swap_rx_tx()` 或 `uartExtClient.swap_rx_tx()` |
| **顯示所有軸** | 以 0 ms 的一次性計時器重建清單(`initializeSettingItems()` + `updateItemList()`)——列絕不會在其自身的事件回呼內被刪除——並維持目前的檢視:相同的第一個可見列、相同的選取列(先在原本最後一個可見列上呼叫 `move_to_index()`,再在選取列上呼叫) |

### 3 — Jog 設定(每軸導覽至輸入畫面)

六軸 × 兩項參數 = 最多 12 個 jog 項目。**顯示所有軸**關閉(預設):只保留偵測到之軸的列(`axis_count`,連線前為 "3",並限制在 3..6);開啟:顯示 6 個軸。每個項目都會開啟一個 `input_screen`,並使用專門的鍵盤類型:

| 項目 | 鍵盤類型 | NVS 鍵 |
|---|---|---|
| `<Axis>` 步進 | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| `<Axis>` 進給率 | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**單位分段(a14):** 對於線性軸(X、Y、Z),清單會為每個單位各設一個分段(`mm;…;in;…`)。編輯器以 `unit_sections = true` 開啟,鍵盤上並带有 mm/in 切換鍵;開啟時會停在目前 jog 單位所在的分段(`isMachineInInches()`:當 `esp3d_jog_position_unit` 開啟時為報告單位,否則為 G20/G21 工作單位)。步進的單位標籤為 `mm` / `in`,進給率的單位標籤為 `mm/min` / `in/min`。標題與標籤會先複製到本地緩衝區,因為 `translate()` 傳回的是共用緩衝區。旋轉軸(A、B、C)以度為單位,沒有分段。請參閱 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)。

```mermaid
graph TD
    subgraph "X 軸（索引 0）"
        XS[X 步數] --> I1["input_screen - NumericListFloat"]
        XF[X 進給速率] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Y（索引 1）至 C（索引 5）"
        DOT["（每個軸均採用相同的兩項模式）"]
    end
```

---

## 螢幕生命週期

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - 建立 SettingItem 的向量
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create、lv_list_create 等
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: 畫面已啟用 - 使用者捲動並進行互動

    Caller->>SLS: 返回按鈕被按下 - onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - 設定 next_screen_target = settings
    SLS->>LVGL: 啟動 cleanup_timer
    LVGL-->>SLS: cleanup_timer_cb 觸發 - 呼叫 prepareForDestruction()
    LVGL-->>SLS: transition_timer_cb 觸發 - 呼叫 createScreen(settings)
    LVGL-->>SLS: LV_EVENT_DELETE 觸發 - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: 刪除 settings_list_screen_obj_instance
```

### 銷毀安全模式

此畫面使用雙旗標防護機制，無論是哪條路徑（使用者導覽或 LVGL  initiates 的刪除）觸發銷毀，都能避免重複清理：

- `is_prepared_for_destruction_` —— 由 `prepareForDestruction()` 設定一次；後續呼叫會受 `ESP3D_PREPARE_DESTRUCTION_GUARD` 保護而成為無操作（no-op）。
- `cleanup_executed_` —— 巨集內部額外的冪等性防護。

`onScreenDestroy()`（`LV_EVENT_DELETE` 回呼）若一般轉場路徑尚未執行過，會自行呼叫 `prepareForDestruction()`，確保由 LVGL 發起的銷毀（例如來自父畫面的切換）一律都能乾淨地處理。

所選取的索引會保存在檔案層級的 `last_selected_index` 中，因此當使用者從子畫面返回時，清單會從相同的列重新進入。

---

## 資料流程圖

### 切換設定的互動

```mermaid
flowchart TD
    USER[使用者點擊列或按下 OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[從 NVS 讀取 readByte]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[writeByte 寫入 NVS]
    WRITE --> SPECIAL{需要特殊的\n副作用嗎？}
    SPECIAL -->|巨集已啟用| LOAD[macroManager::loadFromFile]
    SPECIAL -->|巨集已停用| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|grblHAL 上的 MPG 模式| INFO[requestMpgModeReload - 不需重新啟動]
    SPECIAL -->|交換 RX/TX| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|無| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### 導覽設定互動

```mermaid
flowchart TD
    USER[使用者點擊該列或按下 OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() － 例如 onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[儲存 last_selected_index]
    HANDLER --> DEST{目標類型？}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\n或 show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|清單畫面| TRANS["ESP3D_TRANSITION_START\npolling 或 screen_timeout 畫面"]
    INPUT -->|OK 回呼觸發| WRITE_NVS[將數值儲存至 NVS]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\n還原儲存的索引"]
    MSG -->|Yes 回呼觸發| ACTION[執行遺忘 / 清除動作]
    ACTION --> RETURN
    TRANS --> RETURN
```

### NVS 讀取／寫入路徑

```mermaid
flowchart LR
    SLS[設定清單畫面] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|技術支援：| NVS["ESP-IDF NVS\nFlash 儲存空間"]
```

---

## 編譯期條件式摘要

完整的項目清單由編譯期評估的前處理器旗標，以及畫面建立時評估的傳輸協定檢查來決定是否顯示。

| 設定項目 | 保護條件 |
|---|---|
| Screen Timeout | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| File Extensions | `!TARGET_IS_GRBLHAL` |
| BT PIN / BLE Passkey | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` + 作用中傳輸協定相符 |
| Forget BT Host | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` + 作用中傳輸協定相符 |
| WiFi SSID / Password / Forget | `ESP3D_WIFI_FEATURE` |
| Server Address / Port | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| WebSocket Path | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Tool Change toggle | `!TARGET_IS_GRBL` |
| MPG Mode toggle | `TARGET_IS_GRBLHAL` + serial 或 uart_ext 傳輸協定（執行期檢查） |
| Swap RX/TX toggle | serial 或 `ESP3D_UART_EXT_FEATURE` 傳輸協定（執行期檢查） |

---

## 關鍵函式參考

### `create()`
當使用者選取 Settings Editor 區段時，由 `settings_screen` 呼叫的進入點。會重設所有轉場保護條件、呼叫 `initializeSettingItems()`、以 `std::nothrow` 配置 `ListMenuScreen`、向 `UIManager` 註冊此畫面、掛上 `LV_EVENT_DELETE` 清理回呼、套用旋轉，並還原先前儲存的選取索引。透過明確的存在性檢查來防止重複實體化，檢查失敗時會拋出 `std::runtime_error`。

### `initializeSettingItems()`
依依賴順序清空並重建檔案層級的 `setting_items_` 向量。所有條件式項目都在此針對編譯期旗標與執行期作用中的傳輸協定進行評估。整個函式主體都以 `try/catch(std::exception)` 包覆，以便在_heap_ 碎片化的情況下捕捉 `std::bad_alloc`——只顯示部分清單也比讓開發板重置來得好。

### `displaySettingItem(container, item, screen_instance, user_data)`
`ListMenuComponent` 在繪製期間或 `refresh_visible_items()` 之後，針對每個可見列所呼叫的 LVGL 顯示回呼。

- **Toggle 列**：繪製從 NVS 即時讀取的 ✓（`ESP3D_INDICATOR_SUCCESS_COLOR`）或 ✗（`ESP3D_INDICATOR_ERROR_COLOR`）符號，後面接著已翻譯的標籤。顏色會以 `ui_manager.tagListNodeStatusColor()` 標記，讓 `applyListNodeStyle()` 在該列失去選取反白時能正確還原顏色。
- **導覽列**：繪製已翻譯的標籤；對於 jog 項目，`%c` 軸字母佔位符會由 `getAxisLetter(axis_index)` 填入。

### `onSettingItemClick(item, screen_instance, user_data)`
由 OK 按鈕放開路徑與直接的清單點擊事件共同呼叫的統一點擊處理常式：
1. 播放作用中項目的嗶聲。
2. 對於 **Toggle** 項目：呼叫 `toggleSetting()`。
3. 對於 **Navigation** 項目：呼叫 `on_click()`。

### `toggleSetting(index, label)`
從 NVS 讀取 `index` 位置的位元組、將其反轉、寫回，套用任何項目專屬的副作用，然後在作用中的 `ListMenuComponent` 上呼叫 `refresh_visible_items()`，只重新繪製可見列而不重建整個畫面。

### `getAxisLetter(axis_idx)`
解析 jog 軸列要顯示的字母。從可觀察（observable）系統讀取 `ESP3DValuesIndex::axis_names`；當該可觀察值為空或小於 `axis_idx` 時，則退回使用 `jog_axis_configs[axis_idx].axis_letter`。這使得 grblHAL 的 UVW 命名在整個設定 UI 中都能透明呈現。

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
供六個各軸點擊回呼（`onXStepsClick`、…、`onCFeedrateClick`）使用的通用輔助函式。它們會儲存 `last_selected_index`、將目前的 NVS 值讀入堆疊緩衝區，然後建構 `InputScreenData` 結構並傳遞給 `inputScreen::create()`，同時將軸索引編碼為 `user_data`（透過 `reinterpret_cast<intptr_t>`）以供儲存回呼使用。

### `cleanup_timer_cb` / `transition_timer_cb`
CNC UI 層各處使用的標準兩階段延遲轉場。`cleanup_timer_cb` 會呼叫 `prepareForDestruction()`，以停用輸入並停止離開畫面上的 LVGL 更新；`transition_timer_cb` 接著呼叫 `createScreen(next_screen_target)`。完整模式請參閱[畫面轉場架構](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

### `onScreenDestroy(e)`
掛在 LVGL 畫面物件上的 `LV_EVENT_DELETE` 處理常式。若正常轉場路徑尚未執行，會先呼叫 `prepareForDestruction()` 作為安全網，然後呼叫 `ui_manager.unregisterScreen()` 並 `delete` 掉 `ListMenuScreen` 這個 C++ 物件。

---

## 網路驗證子流程

當作用中的傳輸協定為 BT Serial 或 BT BLE 時，`onNetworkAuthClick()` 會從 `esp3dCommands.getOutputClient()` 讀取作用中的傳輸協定，並分派給對應的處理常式：

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{使用中傳輸方式？}
    DETECT -->|BT Serial| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 位數字\nallow_empty = true"]
    DETECT -->|BT BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 位數字\n預設 123456"]
    DETECT -->|Serial／其他| NOOP[無可用驗證，僅記錄警告]
    BTPIN -->|按下 OK 時| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|按下 OK 時| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` 會顯示 `message_box_screen` 確認視窗。若選擇 **Yes**，處理程式會：
1. 對作用中的 BT 用戶端呼叫 `disconnect()`。
2. 呼叫 `clearTargetDevice()` 與 `clearBondedDevices()`。
3. 將空字串寫入 PIN/Passkey 的 NVS 金鑰。

---

## LVGL 執行緒限制

此畫面完全在 **Core 1**（LVGL 任務）上執行。所有回呼函式（`displaySettingItem`、`onSettingItemClick`、`toggleSetting`、`onScreenDestroy`、計時器回呼）皆由 LVGL 任務內容呼叫，因此不可阻塞。

本模組遵守的主要限制：

- 回呼函式中的 NVS 讀寫為同步但非常短暫——每幀顯示路徑中不會進行耗費堆積記憶體的操作。
- `initializeSettingItems()` 中的 `std::vector` 配置只在畫面建立時發生一次，不會在每個算繪幀重複執行。
- `refresh_visible_items()` 只重繪可見的 LVGL 物件，避免整個清單重建，並將 GPU 負載降到最低。
- 轉場計時器使用 `lv_timer_create` 將畫面切換延後至 LVGL 事件回呼堆疊之外，避免可重入的刪除問題。

關於一般的 LVGL 執行緒模型與安全規則，請參閱 [CLAUDE.md — LVGL Constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md)。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | 上層畫面；透過「Settings Editor」圓形選單區塊導航至此 |
| [ui_components — ListMenuScreen](ui_components.md) | 提供可捲動清單 UI 與虛擬按鈕列的基底類別 |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | 用於由此畫面啟動的所有文字／數字／PIN／清單輸入對話框 |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | 用於 Forget WiFi 與 Forget BT Host 的確認對話框 |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | 用於輪詢間隔選擇的子畫面 |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | 用於螢幕背光逾時選擇的子畫面 |
| [macro_system](macro_system.md) | 在巨集切換時呼叫 `macroManager::loadFromFile()` 與 `clearAllMacros()` |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | 所有持久化設定所需的 NVS 讀寫後端 |
| [values — ESP3DValues](values.md) | `axis_names` 可觀察值，由 `getAxisLetter()` 讀取以動態解析軸向字母 |
| [translations](translations.md) | `esp3dTranslationService.translate()`，用於所有顯示的標籤與格式化的點動標題 |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 一般的畫面生命週期、安全轉場模式，以及兩階段計時器模型 |


## 設計文件（儲存庫）

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
