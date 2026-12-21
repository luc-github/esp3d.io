---
title: "設定選擇畫面"
---

# 設定選擇畫面

## 總覽

**設定選擇畫面**模組是由五個單一用途的清單選擇畫面所組成的集合，讓使用者能從預先定義的一組選項中選取一個值，並將其儲存至 NVS（Non-Volatile Storage，非揮發性儲存空間）。每個畫面都建置於 [`ListMenuScreen`](UI_Framework_and_Screens.md) 之上，並遵循完全一致的生命週期模式，使它們保持一致、記憶體安全，且能安全地在 LVGL 事件回呼中自行銷毀。

這五個畫面分別為：

| 畫面 | 命名空間 | 修改的設定 |
|---|---|---|
| 鮑率 | `baudrateScreen` | `esp3d_baud_rate` |
| 輪詢間隔 | `pollingScreen` | `esp3d_polling_interval`（透過 GCode 處理程式） |
| 螢幕逾時 | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| 輸出用戶端 | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| 語言 | `languagesScreen` | 使用中的翻譯資料包 |

---

## 架構

### 在 UI 階層中的位置

設定選擇畫面是從設定導覽流程抵達的葉節點：

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

本模組中的所有畫面都不會再開啟下層子畫面，唯獨 `output_selection_screen` 可能在重新啟動前開啟 `message_box_screen` 確認對話框。

### 元件相依性

| 相依元件 | 使用對象 |
|---|---|
| `ListMenuScreen` | 全部五個畫面（基底類別） |
| `UIManager`（`esp3d_ui.h`） | 全部五個畫面 |
| `ESP3DSettings` | baudrate、polling、screen\_timeout、output\_selection |
| `ESP3DTranslationService` | 全部五個畫面（標籤與語言清單） |
| `esp3d_resources`（圖示） | 全部五個畫面（`back_b`、`ok_b`、`refresh_b`） |
| `message_box_screen` | output\_selection（重新啟動確認） |
| `ActivityMonitoring` | screen\_timeout（即時逾時更新） |
| `ESP3DGCodeHandlerService` | polling（即時間隔更新） |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate（即時鮑率變更） |
| `ESP3DNetwork` | output\_selection（radio 模式切換） |

---

## 共同畫面生命週期

全部五個畫面都實作了相同的狀態機，並透過共用的巨集來強制執行
（`ESP3D_TRANSITION_START`、`ESP3D_TRANSITION_RESET`、`ESP3D_CLEANUP_TIMER_BODY`、
`ESP3D_PREPARE_DESTRUCTION_GUARD`、`ESP3D_TRANSITION_TIMER_BODY`）。

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### 生命週期關鍵函式

| 函式 | 角色 |
|---|---|
| `create()` | 建立項目清單、建立 `ListMenuScreen`、向 `UIManager` 註冊（並一併註冊其 `prepareForDestruction`，因此全域覆蓋層（例如嚴重警告）可以拆除這個畫面，請參閱 [ui_core.md](ui_core.md)）、掛上 `LV_EVENT_DELETE` 回呼 |
| `onScreenDestroy()` | LVGL 刪除回呼：若尚未執行則觸發 `prepareForDestruction()`，然後取消註冊並釋放 `ListMenuScreen` |
| `prepareForDestruction()` | 具冪等性（透過 `ESP3D_PREPARE_DESTRUCTION_GUARD`）：呼叫 `screen->prepareForDestruction()` 以取消待處理的 LVGL 計時器與回呼 |
| `cleanup_timer_cb()` | 在按鈕放開後觸發；呼叫 `prepareForDestruction()`，然後排程 `transition_timer_cb` |
| `transition_timer_cb()` | 在 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 之後觸發；呼叫 `createScreen(next_screen_target)` |

### 常見按鈕佈局

| 位置 | 預設指派 | `languages_screen` |
|---|---|---|
| 按鈕 1（左） | 確定 | 設定／選取 |
| 按鈕 2（中） | *（空白）* | 重新整理 |
| 按鈕 3（右） | 返回 | 返回 |

### 記憶體安全

所有 `new` 呼叫都在 `try/catch` 區塊內使用 `std::nothrow`。若未捕捉的 `std::bad_alloc` 發生在 LVGL 回呼中，會呼叫 `std::terminate` 並重置 ESP32。失敗時，函式會記錄錯誤並返回，讓先前的畫面保持完整。

項目清單向量也會將其建構過程包在 `try/catch` 中：若配置在中途失敗，`create()` 會偵測到清單為空或不完整，並提前返回，而不會建立損壞的畫面。

### 清單項目顯示模式

每個畫面的 `display*Item()` 回呼都遵循相同的佈局：

1. `lv_obj_clean(container)` — 重新繪製前先清除。
2. 若該項目為目前的啟用值：在 `LV_ALIGN_LEFT_MID` 位置建立使用 `ESP3D_INDICATOR_SUCCESS_COLOR` 的 `LV_SYMBOL_OK` 標籤。
3. 在 `ESP3D_LIST_START_TEXT` 偏移處建立文字標籤，並使用 `LV_LABEL_LONG_DOT` 處理溢位。
4. 停用標籤與容器上的捲軸。

---

## 畫面參考

### `baudrate_screen`

**檔案：** `main/display/screens/baudrate_screen.cpp`

**用途：** 讓使用者從 `SupportedBaudList` 中選擇序列鮑率。變更會立即套用到 UART 驅動程式，無需重新啟動。

#### 項目結構

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### 選取時的資料流

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行為說明

- 項目清單是由與開發板相關的 `SupportedBaudList[]` / `SupportedBaudListSize` 編譯期常數所建立。
- 每個項目會使用 `ESP3DLabel::bps` 的翻譯，標示為 `"<value> bps"`。
- 當啟用 `ESP3D_UART_EXT_FEATURE` 時，若 `uartExtClient.change_baud_rate()` 為目前作用中的輸出用戶端，則即時的 baud rate 變更會導向至該函式。
- **導覽：** 返回 → `ESP3DScreenType::settings`

---

### `polling_screen`

**檔案：** `main/display/screens/polling_screen.cpp`

**用途：** 讓使用者從 `SupportedPollingList` 中選擇 CNC 狀態回報的輪詢間隔。變更會透過 GCode handler 服務即時套用。

#### 項目結構

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### 選取時的資料流

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行為說明

- 顯示格式化：`0` → `"None"`，`< 1000 ms` → `"X ms"`，`≥ 1000 ms` → `"X sec"`。
- **grblHAL 限制：** 數值 `> 1000 ms` 會從清單中略過，因為 grblHAL 的 `$481` 自動回報間隔上限為 1000 ms。
- `updateReportingInterval()` 呼叫一次即同時完成 NVS 保存與即時計時器更新。
- **導覽：** 返回 → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**檔案：** `main/display/screens/screen_timeout_screen.cpp`

**編譯守衛：** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**用途：** 讓使用者從 `SupportedTimeoutList` 中選擇螢幕自動關閉的逾時時間。變更會保存到 NVS，並立即套用到活動監控訂閱者。

#### 項目結構

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### 選取時的資料流

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### 行為說明

- 顯示格式化：`0` → `"None"`、`< 60 s` → `"X sec"`、`< 3600 s` → `"X min"`、`≥ 3600 s` → `"X hour"`。
- 逾時值會先轉換為毫秒，再傳遞給 `ActivitySubscriber::setTimeout()`。
- 當未定義 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 時，此畫面不會納入建置。`settings_list_screen` 也會在同一個條件保護下，有條件地省略其選單項目。
- **導覽：** 返回 → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**檔案：** `main/display/screens/output_selection_screen.cpp`

**編譯條件：** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**用途：** 讓使用者選取 CNC 通訊輸出用戶端。自 a14 起，**每一次**變更都會在所有建置版本中儲存至 NVS，並透過主機板重新啟動來套用。

#### 可用的用戶端（依功能旗標）

| 用戶端類型 | 功能旗標 | 顯示標籤 |
|---|---|---|
| `serial` | 一律包含 | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### 資料列指示器

正在運行的用戶端（`esp3dCommands.getOutputClient()`）與已儲存的用戶端（NVS 中的 `esp3d_output_client`）在下一次開機前可能不同，因此每一列會顯示三種狀態之一：

| 指示器 | 意義 |
|---|---|
| `LV_SYMBOL_OK`（成功顏色） | 正在運行且已儲存：作用中且已持久化 |
| `->`（成功顏色） | 正在運行，但已儲存的是供下次開機使用的其他用戶端 |
| `LV_SYMBOL_WARNING`（警告顏色） | 已儲存供下次開機使用，但尚未運行 |

在 a14 之前，已儲存的用戶端會立即顯示勾號，這讓人以為切換已經完成（2026-10-14 的實地回報）。

#### 選取時的決策流程

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

點擊已儲存供下次開機使用的列時，會再次提供重新啟動的選項，因此使用者在取消之後仍可觸發重新啟動。

#### 寫入的 NVS 欄位

| 欄位 | 類型 | 說明 |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | 所選取的 `ESP3DClientType` |
| `esp3d_radio_mode` | `uint8_t` | 由用戶端類型推導而來：`off`、`wifi_sta`、`bluetooth_serial`、`bluetooth_ble` |

#### 行為說明

- `esp3d_output_client` 與 `esp3d_radio_mode` 都以原子方式寫入，確保兩者在重新啟動後仍保持一致。
- 每次變更都需要重新啟動。先前 serial 與 WiFi 之間的即時切換已被移除：`setOutputClient()` 會立即變更路由，而 `setModeAsync()` 需要數秒才能完成連線，且舊通道上傳輸中的位元組會在 G-code 行的中間被截斷（欄位回報 2026-10-14）。BT 與 UART Ext 本來就需要重新啟動（無線電堆疊、開機時的用戶端選擇）。舊的即時套用分支仍存在於原始碼中，但已無法觸及（`constexpr bool needs_restart = true`）。
- `esp3d_radio_mode` 由用戶端推導而來：BT 使用 `bluetooth_serial` / `bluetooth_ble`，socket 與 WebSocket 用戶端使用 `wifi_sta`，其他情況則為 `off`。在透過網路記錄 Log 的除錯版本（`ESP3D_LOG_BACKEND` 3 = telnet 或 4 = WebSocket）中，serial / UART Ext 會保留目前的無線電模式，讓 Log 維持可存取。
- `prepareForDestruction` 函式指標會傳遞給 `message_box_screen`，以便在對話框出現之前正確地拆除目前畫面。
- **導覽：** 返回 → `ESP3DScreenType::settings`

---

### `languages_screen`

**檔案：** `main/display/screens/languages_screen.cpp`、`main/display/screens/languages_screen.h`

**用途：** 讓使用者從儲存在 `ui_resources` 分割區中的語言套件裡選擇介面語言。變更會立即生效——不需要重新啟動。標題列本身也會隨之更新，以反映新的語系。

#### `LanguageInfo` 結構（來自 `languages_screen.h`）

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### 資料流程

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### 行為說明

- 語言資料來自 `esp3dTranslationService`，它會直接從 `ui_resources` 分割區讀取可用的語言槽位——不需要掃描檔案系統，且操作是立即完成的。
- `select_current_language()` 會將清單捲動到 `code` 與 `esp3dTranslationService.getLanguageCode()` 相符的項目，若未設定任何項目則退回 `"default"`。
- 變更語言後，會以重新翻譯過的 `select_language` 標籤呼叫 `update_title_text()`，讓畫面標題立即反映新語言。
- Refresh 按鈕會重新讀取分割區，以防語言包是透過 SD 卡更新加入而未重新開機的情況。
- **導覽：** Back → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**檔案：** `main/display/screens/range_editor_screen.cpp`、`main/display/screens/range_editor_screen.h`（於 a14 新增）

**用途：** 有範圍整數值（例如 0–100）的通用編輯器。以弧形顯示該值在其範圍中的位置，上方為標題，中央則為目前值的選擇性說明文字與數值本身。它不是 `ListMenuScreen`。

#### 控制方式

| 輸入 | 動作 |
|---|---|
| 編碼器旋轉 | 每段定位（detent）數值 − / + 一個 `step` |
| 按鍵 0 / 2（左 / 右） | `-` / `+`，或 `Set` / `Back` |
| 按鍵 1（中） | 在兩種模式間切換按鍵 0 / 2 的功能（以 `-` / `+` 模式開啟） |
| 觸控 | 可拖曳弧形 |

#### `RangeEditorScreenData`

| 欄位 | 作用 |
|---|---|
| `title`、`unit` | 顯示於弧形上方 / 附加在數值之後（例如 `%`）。標題會被複製到 `rangeEditorScreen::shared_title`，因為 `translate()` 會傳回共用緩衝區 |
| `min_value`、`max_value`、`step`、`value` | 範圍、每段定位或每次按鍵的變更量、初始值（會經過限縮） |
| `describe(value, user_data)` | 目前值的選擇性說明文字 |
| `on_change(value, user_data)` | 每次變更時的選擇性即時預覽（例如亮度） |
| `on_set(value, user_data)` | 按下 Set 時以最終值呼叫：請在此儲存 |
| `on_back(initial_value, user_data)` | 選擇性，按下 Back 時呼叫（例如復原預覽） |
| `return_screen` | 按下 Set 或 Back 後開啟的畫面 |
| `prepare_current_screen_destruction` | 呼叫端的清理作業，在建立編輯器前以 0 ms 計時器執行 |

#### 生命週期

與 `inputScreen` / `messageBoxScreen` 相同的模式（[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)，Pattern 3）：呼叫端直接在其點擊處理常式中呼叫 `rangeEditorScreen::create(data)`（不使用 `ESP3D_TRANSITION_START`）。呼叫端的清理作業在 0 ms 計時器中執行，之後編輯器在延遲計時器中建立。Set 與 Back 會以標準的 `ESP3D_TRANSITION_START` 流程返回 `return_screen`。弧形使用 `applyRangeArcStyle()`（[ui_core.md](ui_core.md)）。

目前的呼叫端：`settings_list_screen` → `onWheelSensitivityClick()`（`ESP3D_HARDWARE_ENCODER_FEATURE`），其編輯的是 `esp3d_jog_wheel_sensitivity`（0 = 傳統 jog，1–100 = 比例式，請參見 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）。

---

## 呼叫端參考

下表彙整了每個畫面從何處開啟，以及由哪個函式觸發轉場。

| 畫面 | 開啟來源 | 觸發函式 |
|---|---|---|
| `baudrate_screen` | `settings_screen` | Baud rate 選單項目回呼 |
| `output_selection_screen` | `settings_screen` | Output client 選單項目回呼 |
| `languages_screen` | `settings_screen` | Language 選單項目回呼 |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()`（直接 `create()`，詳見上文） |

所有清單畫面的呼叫端都使用 `ESP3D_TRANSITION_START` 巨集，它會儲存目前的捲動位置（`last_selected_index`）、準備呼叫端畫面進行銷毀，並透過 `transition_timer_cb` 排程目標畫面的建立。

---

## 相關文件

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`、`UIManager`、畫面生命週期巨集、`GenericScreen` 基底類別
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings`（NVS 讀寫）、`ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient`（`change_baud_rate`）、`ESP3DSocketClient`、`ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork`（`setModeAsync`）
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService`（`updateReportingInterval`）
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — 完整的畫面架構參考
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — 轉場時序與巨集細節
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — 樣式 token 與 `applyLabelStyle` / `applyListNodeStyle` 的用法
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` 及相關顏色 token
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — `ui_resources` 分割區：語言包二進位格式與 SD 卡更新流程
