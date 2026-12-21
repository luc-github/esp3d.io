---
title: "settings_settings_screen"
---

# settings_settings_screen

## 簡介

`settings_settings_screen` 是**最上層的吊掛盒（pendant）設定畫面**。它以圓形（放射狀）選單
呈現，每個扇形區塊對應吊掛盒的一項可設定內容——從外觀選項（主題、語言、背光）到傳輸接線
（序列埠鮑率、藍牙裝置掃描、WiFi 伺服器掃描），再到具破壞性的操作（恢復出厂設定、出廠重啟）。

**來源檔案：** `main/display/cnc/screens/settings_screen.cpp`

此畫面建構於 [`CircularMenuScreen`](screen_base_infrastructure.md) 之上，因此繼承了標準的
放射狀導覽、兩階段拆除（two-phase tear-down）以及編碼器／觸控拖曳基礎設施。它也承載兩個
覆層元件——`ConnectionStatusComponent` 與 `FirmwareStatusComponent`——與其他 CNC 工作畫面
保持一致。

---

## 架構總覽

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared (UI 框架與畫面)"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n(基底類別)"]
        GS["GenericScreen\n(基底類別)"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["子畫面"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["父畫面"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["永久儲存區"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"導覽至"| SS
    SS --> CMS --> GS
    SS -->|"覆疊"| CSC
    SS -->|"覆疊"| FSC
    SS -->|"語言區段"| LANG
    SS -->|"設定編輯器區段"| SLS
    SS -->|輸出設定 serial/uart| BR
    SS -->|輸出設定 wifi/ws| WS
    SS -->|輸出設定 BT| BT
    SS -->|伺服器掃描區段| SRV
    SS -->|輸出選取區段| OPS
    SS -->|確認| MB
    SS -->|讀取/寫入| NVS
```

---

## 章節地圖

圓形選單由許多區段組成，這些區段會透過前置處理器旗標在**編譯時期**納入或排除。區段會依序指派 ID（`SettingsSections` 列舉），從 0 開始；總數為 `ESP3D_TOTAL_SECTIONS`。

| Section 列舉 | 預設 ID | 編譯守衛 | 標籤鍵 | 行為 |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | 永遠 | `show_lock_ui` / `hide_lock_ui` | 切換 UI 鎖定的可見性（保存至 NVS，圖示就地更新） |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | 切換音效開／關（保存，`esp3d_sound.enable()`，請參見 [buzzer.md](buzzer.md)） |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | 進入旋轉編輯模式；編碼器循環 0→90→180→270 度 |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 原值 `"N%"` | 進入背光編輯模式；編碼器以 ±5% 調整（0–100%） |
| `ESP3D_SECTION_LANGUAGE` | +0 | 永遠 | `ui_language` | 導覽至 `languages_screen` |
| `ESP3D_SECTION_THEME` | +1 | 永遠 | `theme` + 主題名稱 | 進入主題選擇編輯模式；編碼器每一步即時預覽 |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | 永遠 | `reset_settings` | 確認對話框，然後 `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | 確認對話框，然後 `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | 永遠 | `settings_editor` | 導覽至 `settings_list_screen` |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | 動態 | 導覽至 `output_selection_screen` |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | 永遠 | 依用戶端類型動態決定 | 依**執行中**的輸出用戶端導覽至 `baudrate_screen`、`wifi_scan_screen` 或 `scan_bt_screen` |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | 導覽至 `server_scan_screen`；除非 `socket_client` 或 `websocket_client` 為作用中的輸出，否則隱藏 |

### 輸出設定動態路由

`ESP3D_SECTION_OUTPUT_CONFIGURATION` 區段的導覽目標是在執行期由**執行中**的輸出用戶端
（`esp3dCommands.getOutputClient()`）決定，`create()`（a14）中顯示的區段也是如此。NVS 值
（`esp3d_output_client`）是下次開機所用的模式：在「選擇 WiFi + 拒絕重新啟動」之後，裝置仍處於
序列埠模式，此時若顯示 WiFi（掃描按鈕…）所提供的動作，在重新啟動發生前只會以「invalid mode」
失敗。輸出選擇畫面請參見 [settings_selection_screens.md](settings_selection_screens.md)。

| `ESP3DClientType` | 目標畫面 |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext`（若為 `ESP3D_UART_EXT_FEATURE`） | `baudrate_screen` |
| `socket_client`（若為 `ESP3D_IP_CNC_CLIENT_FEATURE`） | `wifi_scan_screen` |
| `websocket_client`（若為 `ESP3D_WS_CLIENT_SERVICE_FEATURE`） | `wifi_scan_screen` |
| `bt_serial` / `bt_ble`（若為 `ESP3D_BT_*_FEATURE`） | `scan_bt_screen` |

---

## 編碼器模式

編碼器在三個區段中可由選單導覽**重新作為**數值編輯使用。作用中的模式在
`CircularMenuComponent::encoderEnabledFor()` 內追蹤，並由 `onEncoderEvent` 查詢。

| 模式常數 | 值 | 作用時機 | 編碼器方向的效果 |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | base | 預設 | 導覽至相鄰區段 |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | 旋轉區段已啟用 | 循環方向 0/900/1800/2700（十分之一度），並會繞回 |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | 背光區段已啟用 | 調整亮度 ±5%（限制在 0–100%） |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | 主題區段已啟用 | 循環至下／上一個主題並即時預覽 |

**區段在第一次點擊時進入編輯模式**，並在**第二次點擊時結束／儲存**；Back 按鈕會取消並還原
先前快取的值。作用中時，區段弧線與圖示顏色會變為 `ESP3D_ACCENT_ACTIVE_COLOR`，以提供視覺回饋。

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : 輕觸 Rotation 區段（第 1 次）
    SelectionMode --> BacklightEdit : 輕觸 Backlight 區段（第 1 次）
    SelectionMode --> ThemeEdit : 輕觸 Theme 區段（第 1 次）
    RotationEdit --> SelectionMode : 輕觸 Rotation 區段（第 2 次）－套用
    RotationEdit --> SelectionMode : 按返回鍵－取消並還原 cached_orientation_
    BacklightEdit --> SelectionMode : 輕觸 Backlight 區段（第 2 次）－儲存至 NVS
    BacklightEdit --> SelectionMode : 按返回鍵－取消並還原 cached_backlight_level_
    ThemeEdit --> SelectionMode : 輕觸 Theme 區段（第 2 次）－儲存至 NVS
    ThemeEdit --> SelectionMode : 按返回鍵－取消並還原 cached_theme_
```

---

## 虛擬按鈕

畫面底部定義了三個虛擬按鈕：

| 按鈕位置 | 圖示（選取模式） | 圖示（編輯模式，僅觸控） | 按下行為 | 放開行為 |
|---|---|---|---|---|
| 按鈕 0（OK） | 確認圖示 | 確認圖示 | 在圓形選單上執行 `simulate_click(current_section)` | `releaseSection(current_section)` |
| 按鈕 1（順時針旋轉） | 隱藏 | `arrow_up_b` | 透過 `emitEncoderStep(1)` 發出 `+1` 編碼器步進 | 無動作 |
| 按鈕 2（返回／逆時針旋轉） | `back_b` | `arrow_down_b` | 選取模式：嗶聲。硬體編碼器編輯：無動作。僅觸控編輯：發出 `-1` 編碼器步進 | 選取模式：導覽至 `main_screen`。硬體編碼器編輯：取消並還原快取值 |

每次區塊按下／放開後都會呼叫 `ShowEncoderControls(bool state)`，以顯示／隱藏按鈕 1，並在
`back_b` 與 `arrow_down_b` 之間切換按鈕 2 的圖示，使按鈕列與目前的編碼器模式保持一致。此函式在
硬體編碼器版本（`ESP3D_HARDWARE_ENCODER_FEATURE`）中為無動作。

---

## 函式參考

### `create()`

當要求 `ESP3DScreenType::settings` 時，由畫面路由器呼叫的進入點。

1. 透過 `ESP3D_TRANSITION_RESET` 重設所有靜態轉場保護旗標。
2. 若執行個體已存在，則擲出 `std::runtime_error`（表示畫面管理有 bug）。
3. 建立靜態的 `settings_menu_sections[]` 陣列（於編譯時期依功能旗標篩選）。
4. 以 `std::nothrow` 建立 `CircularMenuScreen`；並以 `isValid()` 進行驗證。
5. 在 `showMenu()` 算繪前預先初始化主題區塊文字（避免首次開機時，靜態區塊陣列仍為 `Translatable`
   而閃過純「Theme」標籤）。
6. 呼叫 `showMenu()` 算繪放射狀選單。
7. 向 `UIManager` 註冊此畫面，並將 `LV_EVENT_DELETE` 處理常式（`onScreenDestroy`）掛到 LVGL
   根物件上，以便安全地自動清理。
8. 呼叫 `onScreenCreated()`，將執行時期才知道的初始狀態套用到每個區塊。
9. 在僅觸控版本中，一開始先隱藏按鈕 1（只在編輯數值時顯示）。
10. 以 `std::nothrow` 建立 `ConnectionStatusComponent` 與 `FirmwareStatusComponent`
    疊加層；若配置失敗則記錄並平穩地跳過。

### `onScreenDestroy(lv_event_t *e)`

註冊於根畫面物件的 LVGL `LV_EVENT_DELETE` 處理常式。

- 若尚未呼叫過 `prepareForDestruction()`（緊急路徑），則在此呼叫它。
- 刪除 `firmware_status_component` 與 `connection_status_component`。
- 呼叫 `ui_manager.unregisterScreen(ESP3DScreenType::settings)`。
- 刪除 `settings_screen_obj_instance`，並將所有靜態指標設為 null。

### `onMenuSectionPress(int32_t section_id)`

由 `CircularMenuComponent` 在任何區塊按下事件時呼叫。

- 防範無效的畫面狀態與轉場鎖（`isActionAllowed`）。
- 播放 `ESP3D_SELECTION_BEEP`。

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

主要的動作分派器。處理放開時所有區塊專屬的邏輯。

| 區塊 | 執行的動作 |
|---|---|
| `LOCK_UI` | 切換 `ui_manager.getHideLock()`，並就地更新區塊圖示與標籤 |
| `SOUND` | 切換 `esp3d_sound.enable(!esp3d_sound.enabled(), true)`（儲存至設定），並就地更新區塊圖示與標籤 |
| `ROTATION` | 切換 `ESP3D_ENCODER_ROTATION` 模式；離開時透過 `ui_manager.setOrientationFromAngle()` 套用暫存的方向 |
| `BACKLIGHT` | 切換 `ESP3D_ENCODER_BACKLIGHT` 模式；離開時若有變更，則將 `esp3d_brightness_level` 寫入 NVS |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | 切換 `ESP3D_ENCODER_THEME` 模式；離開時若有變更則呼叫 `ui_manager.setTheme()`。在即時預覽以及套用主題時，連線狀態與韌體狀態元件會與虛擬按鈕及圓形選單一樣收到 `updateThemeColor()`（a14） |
| `RESET_SETTINGS` | 開啟確認用的 `message_box_screen`；確認後：`esp3dXsettings.reset()`，接著資訊方塊、2 秒計時器，然後 `esp_restart()` |
| `FACTORY_REBOOT` | 開啟確認用的 `message_box_screen`；確認後：`esp3dCommands.rebootToFactory()`，接著資訊方塊、2 秒計時器，然後 `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | 使用正在執行的輸出客戶端（`getOutputClient()`）；路由至 `baudrate`、`wifi_scan` 或 `scan_bt` |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

每次放開後都會呼叫 `ShowEncoderControls`，使按鈕的可見性與新的編碼器模式同步。

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

根據目前的編碼器模式分派編碼器步進：

- **`ESP3D_ENCODER_ROTATION`**：將 `pending_orientation_` 加或減 900（十分之一度），並在 [0, 2700]
  邊界處繞回。會呼叫 `setCenterTextRotation` 以進行即時預覽。
- **`ESP3D_ENCODER_BACKLIGHT`**：將 `pending_backlight_level_` 調整 `direction * 5`，並限制在
  [0, 100] 之間。會呼叫 `backlight_set()` 並更新該區塊的 raw text 標籤。
- **`ESP3D_ENCODER_THEME`**：呼叫 `ui_manager.nextTheme(false)` 或 `previousTheme(false)`，
  更新主題區塊的文字，並透過 `lv_obj_invalidate` 強制重新繪製虛擬按鈕與圓形選單，
  以達到完整的即時預覽。
- **`ESP3D_MENU_SELECTION`**（預設）：此處不執行任何動作；由基底類別自動處理區塊
  導覽。

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **選取模式**：播放 `ESP3D_BACK_BEEP`。
- **編輯模式、硬體編碼器**：不播放嗶聲；取消動作在按鍵放開時觸發。
- **編輯模式、僅觸控**：透過
  `VirtualButtonsComponent::emitEncoderStep(-1)` 發出 `-1` 的編碼器步進（按鈕 2 同時兼作逆時針旋轉）。

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **僅觸控、編輯模式**：放開時不執行任何動作（動作已在按下時執行）。
- **硬體編碼器、編輯模式**：將編碼器重設為 `ESP3D_MENU_SELECTION`，並還原快取的值：
  - **旋轉**：透過 `updateOrientation` +
    `setCenterTextRotation` 還原 `cached_orientation_`。
  - **背光**：透過 `backlight_set()` 還原 `cached_backlight_level_` 並更新標籤。
  - **主題**：透過 `ui_manager.setTheme(cached_theme_, false)` 還原 `cached_theme_`，並
    強制更新虛擬按鈕與圓形選單的主題色彩。
- **選取模式**：呼叫 `navigateTo(RETURN_SCREEN)`（`ESP3DScreenType::main`）。

### `onOKButtonPress(int32_t button_idx, void *user_data)`

透過 `CircularMenuComponent::simulate_click`，在 `get_current_section()` 上模擬一次區塊按下。

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

透過 `CircularMenuComponent::releaseSection` 釋放模擬的區塊按下。

### `onRotatePress(int32_t button_idx, void *user_data)`

僅存在於純觸控版本的建置中（`!ESP3D_HARDWARE_ENCODER_FEATURE`）。

透過 `VirtualButtonsComponent::emitEncoderStep(1)` 發出 `+1` 的編碼器步進。在數值編輯模式下，按鈕 1
會充当順時針編碼器的替代按鍵。

### `cleanup_timer_cb(lv_timer_t *timer)`

兩階段拆除程序的第一階段。呼叫畫面與所有覆蓋元件的 `prepareForDestruction()`，啟動朝向目標畫面的
LVGL 載入動畫，然後以 `ESP3D_TRANSITION_SCREEN_DELAY_MS` 設定 `transition_timer_cb` 的計時器。

### `transition_timer_cb(lv_timer_t *timer)`

拆除程序的第二階段。在 LVGL 動畫完成後觸發。會呼叫
`createScreen(next_screen_target)` 來建立目的畫面的實體，並清除 `transition_in_progress_`。

---

## 生命週期與拆除

```mermaid
sequenceDiagram
    participant User
    participant SS as 設定畫面
    participant UIManager
    participant LVGL

    User->>SS: 點擊返回按鈕（選取模式）
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - 已對畫面與覆蓋層設定 guard
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb 觸發
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb 觸發
    SS->>UIManager: createScreen(main)

    LVGL->>SS: 舊畫面物件上的 LV_EVENT_DELETE
    SS->>SS: onScreenDestroy() - 刪除覆蓋層、取消註冊、刪除實例
```

`is_prepared_for_destruction_` 旗標是一個單向閂鎖（one-way latch）。一經設定，所有區塊點擊、
編碼器與按鈕的回呼函式都會提前返回，不會觸碰任何 LVGL 物件。`cleanup_executed_`
旗標則可避免 `prepareForDestruction()` 在明確導覽與 LVGL 刪除事件同時抵達時被執行兩次。

---

## 資料流：數值編輯模式（背光範例）

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: 點擊背光區塊（第 1 次點擊，進入編輯模式）
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: 快取與暫存值設為目前的層級

    User->>SS: 順時針旋轉編碼器
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: 點擊背光區塊（第 2 次點擊－確認）
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt 使用者按返回鍵而非確認
        User->>SS: 放開返回按鈕（硬體編碼器）
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## 重設／恢復出廠重新開機確認流程

這兩種具破壞性的操作都採用兩步驟的訊息方塊模式，以防止意外執行：

```mermaid
flowchart TD
    A["使用者點擊「重設設定」\n或「恢復出廠重啟」"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{使用者選擇}
    C -- "取消" --> D["返回 settings_screen\n不變更狀態"]
    C -- "確認" --> E["執行動作\nreset() 或 rebootToFactory()"]
    E --> F["200 毫秒計時器\n讓確認框關閉"]
    F --> G["messageBoxScreen::show_information()\n主機板即將重新啟動……"]
    G --> H["2000 毫秒計時器\n讓使用者閱讀訊息"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` 會傳遞給 `show_confirmation`，讓設定畫面在訊息方塊覆顯於其上之前，能安全地拆除。

---

## 初始區段狀態（`onScreenCreated`）

徑向選單轉譯完成後，`onScreenCreated()` 會套用無法寫死在靜態 `settings_menu_sections[]` 陣列中的執行期已知覆寫值：

| 區段 | 初始化 |
|---|---|
| `LOCK_UI` | 圖示與標籤設定為符合 `ui_manager.getHideLock()` |
| `SOUND` | 圖示與標籤設定為符合 `esp3d_sound.enabled()` |
| `BACKLIGHT` | 原始文字標籤設定為來自 `backlight_get_current()` 的 `"N%"` |
| `THEME` | 弧形顏色設定為 `ESP3D_ACCENT_SELECT_COLOR`；標籤透過 `getCurrentThemeName()` 更新為目前的主題名稱 |
| `OUTPUT_SELECTION` | 圖示與標籤設定為符合目前的 `esp3d_output_client` |
| `OUTPUT_CONFIGURATION` | 圖示與標籤設定為符合目前的 `esp3d_output_client` |
| `SERVER_SCAN` | 對所有用戶端隱藏（`UIItemType::Hidden`），`socket_client` / `websocket_client` 除外 |

---

## 覆疊元件

兩個覆疊元件都以 `std::nothrow` 建立。若配置失敗，畫面仍能完全正常運作，只是缺少該覆疊指示器。

### `ConnectionStatusComponent`

以頂角的小圖示顯示即時連線狀態（傳輸層＋伺服器）。
點擊後會導覽至 `connection_status_screen`，並帶入
`return_screen = ESP3DScreenType::settings`。詳細的介面參考請見
[`grbl_module_connection_status.md`](grbl_module_connection_status.md)；設定畫面使用的元件與其他 CNC 畫面相同。

### `FirmwareStatusComponent`

顯示即時的韌體狀態圖示。點擊後會導覽至 `firmware_status_screen`，
並在使用者按返回時回到 `settings_screen`。

兩個覆疊元件都將 `prepareForDestruction` 作為其 `prepare_parent_screen_destruction` 鉤子傳遞，
如此透過點擊覆疊元件離開設定畫面時，就能在覆疊元件的目標畫面開啟之前，正確地拆除設定畫面。

---

## 靜態狀態變數

| 變數 | 型別 | 用途 |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | 唯一執行個體指標；於導覽之間為 null |
| `connection_status_component` | `ConnectionStatusComponent *` | 連線覆疊元件執行個體 |
| `firmware_status_component` | `FirmwareStatusComponent *` | 韌體覆疊元件執行個體 |
| `transition_timer` | `lv_timer_t *` | 第二階段拆除計時器控制代碼 |
| `cleanup_timer` | `lv_timer_t *` | 第一階段拆除計時器控制代碼 |
| `is_prepared_for_destruction_` | `bool` | 由 `prepareForDestruction()` 設定的單向閉鎖 |
| `cleanup_executed_` | `bool` | 防止清理作業重複執行 |
| `next_screen_target` | `ESP3DScreenType` | 於轉場開始前儲存的目的畫面 |
| `cached_orientation_` | `int32_t` | 進入旋轉編輯模式當下的方向 |
| `pending_orientation_` | `int32_t` | 旋轉編輯期間使用中的方向值 |
| `cached_backlight_level_` | `int` | 進入背光編輯模式當下的亮度 |
| `pending_backlight_level_` | `int` | 背光編輯期間使用中的亮度值 |
| `cached_theme_` | `Theme` | 進入主題編輯模式當下的主題 |

---

## LVGL 物件階層

```mermaid
graph TD
    SCR["lv_screen 根節點\n向 UIManager 註冊\nLV_EVENT_DELETE 觸發 onScreenDestroy"]
    CON["container_\n可旋轉的全螢幕子節點"]
    CIR["CircularMenuComponent\n放射狀區塊與中心圓盤"]
    VBT["VirtualButtonsComponent\n底部三顆按鈕列"]
    CSC["ConnectionStatusComponent\n右上角覆蓋層"]
    FSC["FirmwareStatusComponent\n左上角覆蓋層"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## 導覽地圖

```mermaid
flowchart LR
    MAIN["main_screen"] -->|"設定區塊"| SS["settings_screen"]
    SS -->|"語言區塊"| LANG["languages_screen"]
    SS -->|"設定編輯器區塊"| SLS["settings_list_screen"]
    SS -->|"輸出設定 serial 或 uart_ext"| BR["baudrate_screen"]
    SS -->|"輸出設定 socket 或 websocket"| WS["wifi_scan_screen"]
    SS -->|"輸出設定 bt_serial 或 bt_ble"| BT["scan_bt_screen"]
    SS -->|"伺服器掃描區塊"| SRV["server_scan_screen"]
    SS -->|"輸出選擇區塊"| OPS["output_selection_screen"]
    SS -->|"重置或恢復出廠確認"| MB["message_box_screen"]
    SS -->|"返回按鈕"| MAIN
    SS -->|"點擊 ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"點擊 FirmwareStatus"| FS["firmware_status_screen"]
```

---

## 依附元件

| 依附元件 | 角色 |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | 基底類別 — 放射狀選單、方向、虛擬按鈕、兩階段拆除 |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | 即時連線狀態疊加層；與 jog／狀態／探測畫面相同的元件 |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | 即時韌體狀態疊加層 |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 用於重設設定與出廠重新啟動的確認與資訊對話框 |
| `UIManager` (`esp3d_ui.h`) | 主題管理（`getTheme`、`setTheme`、`nextTheme`、`previousTheme`、`getCurrentThemeName`）、方向（`setOrientationFromAngle`、`getOrientationAngle`）、隱藏鎖定狀態 |
| `ESP3DSettings` / `esp3dXsettings` | 針對 `esp3d_output_client`、`esp3d_brightness_level` 的 NVS 讀寫 |
| `esp3d_sound` | 音效開關切換與啟用狀態查詢 |
| `backlight_set` / `backlight_get_current` | 硬體背光控制（需要 `ESP3D_BRIGHTNESS_CONTROL_FEATURE`） |
| `esp3dCommands.rebootToFactory()` | 出廠重新啟動的 OTA 分割區切換（需要 `ESP3D_FACTORY_FEATURE`） |
| `ESP3DTranslationService` | 確認與資訊訊息文字的執行期標籤翻譯 |
| LVGL | 所有繪製、計時器與事件傳遞 |

---

## 相關文件

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`、`CircularMenuScreen`、兩階段拆除模式
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 完整的畫面連接對照表與硬體矩陣
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 以計時器為基礎的畫面轉場通訊協定細節
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — 進階手把設定（jog 步進／進給速率、網路參數、輪詢等）的子畫面
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — `ConnectionStatusComponent` API 參考
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — 主題 token 參考（`ESP3D_ACCENT_ACTIVE_COLOR`、`ESP3D_ACCENT_SELECT_COLOR` 等）
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 主題系統的語意色彩 token 定義
