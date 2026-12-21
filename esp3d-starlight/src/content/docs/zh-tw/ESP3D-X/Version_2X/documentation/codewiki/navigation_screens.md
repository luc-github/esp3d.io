---
title: "導覽畫面"
---

# 導覽畫面

> **模組：** `cnc_shared > navigation_screens`
> **檔案：** `main/display/cnc/screens/main_screen.cpp`、`main/display/cnc/screens/information_screen.cpp`

---

## 總覽

`navigation_screens` 模組包含構成 CNC 手持盒 UI 最頂層導覽層的兩個畫面。

- **主畫面（Main screen）** — 放射狀中心選單；開機畫面之後的第一個畫面。透過圓形選單提供所有功能畫面的存取。承載連線狀態與韌體狀態的 overlay 元件。持有使用者操作的鎖定按鈕，並即時回應 CNC 連線狀態的變化。
- **資訊畫面（Information screen）** — 唯讀的系統資訊面板；從主畫面的第 1 區進入。顯示八行有標籤的資料，內容為靜態值或於執行期解析取得的值。

兩個畫面都遵循安全轉場通訊協定，並建置在畫面基礎設施（screen base infrastructure）之上。任一畫面都不會在 LVGL 事件回呼函式中執行任何 UI 變更。

---

## 在畫面樹中的位置

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## 主畫面

### 檔案

| 檔案 | 命名空間 |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### 公開 API

```cpp
namespace mainScreen {
    void create();
}
```

`create()` 是唯一公開的進入點。它由轉場系統透過 `createScreen(ESP3DScreenType::main)` 呼叫。

---

### 基底類別

`CircularMenuScreen` —— 在 `GenericScreen` 的基礎上，增加了一個放射狀的區塊選擇器（`CircularMenuComponent`）。畫面基底基礎設施請參見 [ui_core.md](ui_core.md)。

---

### 圓形選單區塊

主畫面在固定的 `circular_menu_section_conf_t` 陣列中定義了 8 個區塊。區塊索引在 `onMenuSectionRelease` 中直接對應到 `ESP3DScreenType`：

| 索引 | 圖示 | 標籤 | 目標畫面 | 是否受鎖定影響 | 啟用條件 |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | 否 | 永遠 |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | 否 | 永遠 |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | 否 | 永遠 |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **是** | 永遠 |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **是** | 永遠 |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **是** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **是** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **是** | NVS `esp3d_change_tool_enabled`；`TARGET_IS_GRBL` 時**永遠為 `false`** |

區塊 0–2 無論鎖定狀態為何皆可存取。區塊 3–7 在 UI 被鎖定時會停用。區塊 5–7 也可能在執行時期由 NVS 設定移除。

選單首次顯示時，`activateFirstAllowedSection()` 會選取第一個同時符合「已啟用」且在目前鎖定狀態下「被允許」的區塊。

---

### 虛擬按鈕

| 按鈕索引 | 角色 | 圖示 | 條件 |
|:---:|---|---|---|
| 0（按鈕 1） | OK —— 確認反白的區塊 | `ok_b` | 永遠可見 |
| 1（按鈕 2） | 空白（無動作） | — | 永遠為空白 |
| 2（按鈕 3） | 鎖定／解鎖切換 | `lock_b` / `unlock_b` | 僅在已連線且 `getHideLock()` 為 false 時顯示 |

**OK 按鈕行為：** 若動作被允許，`onOKButtonPress` 會對目前區塊呼叫 `simulate_click()`；`onOKButtonRelease` 則呼叫 `releaseSection()` 以完成點擊手勢。

**鎖定按鈕行為：** `onLockButtonPress` 會立即切換 `userSetLockState()`、更新按鈕圖示、重新執行 `activateFirstAllowedSection()`，並播放 `ESP3D_LOCK_BEEP` 或 `ESP3D_UNLOCK_BEEP`（a14：解鎖有自己的音效事件，過去使用的是選取音效）。鎖定狀態會透過 `UIManager` 保存。

---

### 具連線感知能力的鎖定系統

主畫面透過 `UIManager` 管理兩個獨立的鎖定層：

| 層級 | 是否保存 | 設定者 | 清除者 |
|---|:---:|---|---|
| **使用者鎖定**（`userSetLockState`） | 是（NVS） | 按下鎖定按鈕 | 按下鎖定按鈕 |
| **系統鎖定**（`systemSetLockState`） | 否 | 中斷連線事件 | 連線事件 |

`getLockState()` 在任一层級處於作用中時會回傳 `true`。

**在 `create()` 時：**
1. `locked_at_startup_` 會從 NVS 擷取目前的使用者鎖定狀態。
2. 若 CNC 連線已經是 `"C"`（已連線），系統鎖定會立即被清除，並還原為 `locked_at_startup_` 的使用者鎖定狀態。
3. 若未連線，系統鎖定會被設為 `true`，且鎖定按鈕會被隱藏。

**在連線狀態變更時**（`onConnectionStatusUpdate`）：

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE`（開發版建置旗標）：強制讓 `is_connected = true`，如此鎖定按鈕一律會顯示，並且可以在沒有實際 CNC 連線的情況下進行測試。系統鎖定本身仍維持為未鎖定狀態。

---

### `server_status` 數值訂閱

`onScreenCreated()` 會透過 `esp3dXValues.subscribe()` 訂閱 `ESP3DValuesIndex::server_status`。回呼函式 `onConnectionStatusUpdate` 會在每次狀態變更時觸發：

| 數值 | 意義 |
|---|---|
| `"C"` | 已連線至 CNC |
| `"T"` | 嘗試中（連線中） |
| `"U"` | 未知 |
| `"?"` | 已中斷連線／連線遺失 |

此訂閱會在任何 LVGL 物件失效之前，於 `prepareForDestruction()` 中透過 `esp3dXValues.unsubscribe()` 移除。完整的 `ESP3DValues` 訂閱系統請參見 [values.md](values.md)。

---

### Overlay 元件

有兩個 overlay 元件建立在 `main_screen_obj_instance->getContainer()` 內部：

| 元件 | 類別 | 失敗模式 |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | 降級：畫面仍可使用，略過 overlay |
| `FirmwareStatusComponent` | `components/firmware_status.h` | 降級：畫面仍可使用，略過 overlay |

這兩個元件都會收到 `prepareForDestruction` 作為回呼，因此它們可以在自己的事件處理常式中發起切換回 `ESP3DScreenType::main` 的畫面轉場，而不需要持有指向該畫面命名空間的原始指標。請參見 [ui_components.md](ui_components.md)。

`onScreenDestroy` 中的銷毀順序：
1. 先刪除 `connection_status_component`。
2. 接著刪除 `firmware_status_component`。
3. 從 `UIManager` 注销畫面。
4. 最後刪除 `main_screen_obj_instance`。

---

### ActivityMonitoring

`ActivityMonitoring::setup()` 是在 `create()` 內部呼叫，而不是在啟動畫面（splash screen）中。這是刻意的設计：活動監控不得在主畫面就緒之前啟動，因為其閒置回呼可能會觸發畫面轉場。請參見 [activity_monitoring.md](activity_monitoring.md)。

---

### 模組層級的狀態變數

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### 生命週期

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### 配置安全性

`CircularMenuScreen`、`ConnectionStatusComponent` 與 `FirmwareStatusComponent` 全部都在 `try/catch` 內以 `new (std::nothrow)` 配置。若在 LVGL 任務內容中出現未被捕捉的 `std::bad_alloc`,便會呼叫 `std::terminate` 並使開發板重新啟動。

- `CircularMenuScreen` 配置失敗 → `create()` 提前返回;不會顯示任何畫面。
- 任一 overlay 配置失敗 → 畫面以降級模式繼續運作;不會拋出例外。
- `ui_manager.registerScreen` 配置失敗 → 拋出 `std::runtime_error`(致命錯誤;畫面若未向 UIManager 註冊就無法運作)。

---

## 資訊畫面

### 檔案

| 檔案 | 命名空間 |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### 公開 API

```cpp
namespace informationScreen {
    void create();
}
```

---

### 基礎類別

`GenericScreen`——基礎類別,提供 LVGL 畫面、全螢幕容器與虛擬按鈕。不含旋轉選單元件。請參閱 [ui_core.md](ui_core.md)。

---

### 虛擬按鈕

| 按鈕索引 | 角色 | 圖示 |
|:---:|---|---|
| 0(按鈕 1) | 空 | — |
| 1(按鈕 2) | 空 | — |
| 2(按鈕 3) | 返回 → 回到 `main` | `back_b` |

`onBackButtonPress` 會播放 `ESP3D_BACK_BEEP`。`onBackButtonRelease` 會呼叫 `ESP3D_TRANSITION_START`,目標為 `ESP3DScreenType::main`(透過常數 `RETURN_SCREEN` 定義)。

---

### 內容行

此畫面會垂直堆疊繪製 8 個靠左對齊的標籤,其為:

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

減少 1 px 可避免最後一行（軸數）被容器底緣裁切。

**行的配置（a14）：** 每個標籤都由 `placeInfoLine()` 配置：使用容器完整寬度（在版面配置階段解析，因此會跟隨容器旋轉）、將原本的左側偏移（`ESP3D_BUTTON_VERTICAL_OFFSET`）作為左右內距、最大高度為一行，並使用 `LV_LABEL_LONG_DOT`，如此長文字會以 `...` 結尾，而不會溢出螢幕（長文字模式需要有界限的高度，否則標籤會換行）。

| 行 | 標籤鍵 | 資料來源 | 備用值 |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION`（編譯期常數） | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit`（`"1"` = 英吋，否則為 mm） | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()`（switch + 編譯期條件） | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**目標韌體（第 1 行）與主機板名稱（第 4 行）**使用相同的兩層備援機制：主要值 → `target_fw_info` → `ESP3D_TARGET_NAME`。當值為空或是 `"?"`（尚未從 CNC 控制器收到）時，就會觸發此備援機制。

所有標籤文字都会在 `create()` 時解析。畫面是靜態的——顯示期間不會重新整理數值。離開後再回到此畫面，才會顯示新的數值。

---

### 通訊模式對應

第 3 行由 `esp3dCommands.getOutputClient()` 建置，並套用編譯期的條件防護：

| `ESP3DClientType` | 顯示字串 | 防護條件 |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | 一律 |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | 一律 |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | 一律 |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| 預設 | `"???"` | — |

`getOutputClient()` 的實作請參見 [esp3d_commands.md](esp3d_commands.md)。

---

### 生命週期

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

`rotateContainer()` 會在所有 LVGL 物件建立完成之後才呼叫，因此方向轉換會一次套用到已完整建置的容器上。

---

### 配置安全性

`GenericScreen` 執行個體使用 `new (std::nothrow)`，並搭配明確的空值／有效性檢查。失敗時，`create()` 會刪除尚未完成的物件並提前返回（不會擲出例外）。畫面只是不會顯示出來。`registerScreen` 失敗時則會擲出 `std::runtime_error`。

---

## 共用的轉場模式

兩個畫面都實作了完全相同的雙計時器協定：

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

0 ms 清理計時器是必要的，因為 `prepareForDestruction()` 會使 LVGL 物件失效，而輸入裝置（`indev`）在目前的 tick 中可能仍參照這些物件。延後到下一個 LVGL 週期，可確保事件處理常式在任何物件被存取之前已經返回。

關鍵巨集：

| 巨集 | 用途 |
|---|---|
| `ESP3D_TRANSITION_RESET` | 在 `create()` 時將所有轉場狀態初始化為零 |
| `ESP3D_TRANSITION_START` | 防止重複啟動；建立 `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | 0 ms 計時器的內容；呼叫 `prepareForDestruction()`，然後建立 `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | 延遲計時器的內容；呼叫 `createScreen()` |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | 位於 `prepareForDestruction()` 頂端的冪等性防護 |

---

## 相關文件

- [ui_core.md](ui_core.md) — `GenericScreen` 與 `CircularMenuScreen` 基底類別
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` 與 `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — 啟動畫面與開機順序
- [settings_selection_screens.md](settings_selection_screens.md) — 設定畫面（主選單的第 0 節）
- [values.md](values.md) — `ESP3DValues` 訂閱系統、`server_status` 索引
- [translations.md](translations.md) — `ESP3DLabel` 鍵值與翻譯服務
- [activity_monitoring.md](activity_monitoring.md) — 在此處呼叫的 `ActivityMonitoring::setup()`
- [esp3d_commands.md](esp3d_commands.md) — 在資訊畫面上使用的 `getOutputClient()`


## 設計文件（儲存庫）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
