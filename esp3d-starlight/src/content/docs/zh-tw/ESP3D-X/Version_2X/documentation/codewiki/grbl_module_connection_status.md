---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## 簡介

`grbl_module_connection_status` 是 grbl 韌體專用的**連線狀態指示小工具（widget）**。它是一個緊湊、可點擊的 LVGL 元件，顯示在 CNC 畫面的右上角。此小工具透過結合物傳層與伺服器／應用層這兩種獨立的狀態訊號，將它們整合成單一圖示，藉此反映吊掛控制器（pendant）與 grbl CNC 控制器之間的即時連線狀態，並在使用者點擊時開啟完整的 [connection_status_screen](connection_status_screen.md)。

**來源檔案：** `main/display/cnc/grbl/components/connection_status.h`

---

## 架構總覽

此元件位於 UI 層與反應式數值系統（reactive value system）的交界處。它自行持有自己的 LVGL 物件，直接訂閱 `ESP3DValues` 以取得即時更新，並將詳細的連線管理委派給一個專屬的全螢幕畫面。

```mermaid
graph TD
    subgraph grbl_module["grbl_module（UI 架構與畫面）"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["主機畫面（grbl）"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["共用畫面"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["核心 - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"內嵌（parent lv_obj_t*）"| CSS
    CSS -->|訂閱| CV
    CSS -->|訂閱| SV
    CSS -->|點擊 → 計時器 → createScreen| SR
    SR -->|建立| CSScreen
    CFG -->|"設定"| CSS
    CSScreen -->|讀取相同數值| CV
    CSScreen -->|讀取相同數值| SV
```

---

## 元件關係圖

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : 設定
    ConnectionStatusComponent --> ESP3DValues : 訂閱\nconnection_status\nserver_status
```

---

## 連線狀態參考

元件會追蹤兩個獨立的狀態字元，各自透過 `ESP3DValues` 傳遞：

| `ESP3DValuesIndex`   | 字元 | 意義                                        |
|----------------------|-----------|------------------------------------------------|
| `connection_status`  | `U`       | 未知／初始化中                         |
| `connection_status`  | `T`       | 傳輸層連線中（WiFi 關聯、藍牙配對…） |
| `connection_status`  | `C`       | 傳輸層已連線                            |
| `connection_status`  | `?`       | 傳輸層已中斷連線／未設定        |
| `connection_status`  | `.`       | 無線電已關閉                                      |
| `server_status`      | `T`       | 伺服器／應用程式交握進行中       |
| `server_status`      | `C`       | 伺服器已連線 — 完整 CNC 控制            |
| `server_status`      | `A`       | 驗證失敗                          |
| `server_status`      | `?`       | 伺服器已中斷連線                            |

私有方法 `compute_display_state()` 會將這兩個字元結合成單一的 `uint8_t` 圖示選取器，傳遞給 `update_connection_status()`。顯示的狀態遵循**最壞情況優先**：任一層級出現非 `C` 的狀態，都會讓指示器降為降級狀態。只有當傳輸層與伺服器**都**為 `C` 時，元件才會顯示完全連線的圖示。

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : transport 或 server = 'T'
    Connecting --> Connected : 兩者 = 'C'
    Connecting --> Disconnected : 逾時／錯誤
    Connected --> Disconnected : transport 或 server ≠ 'C'
    Disconnected --> Connecting : 重新連線嘗試
    Connected --> AuthFailed : server = 'A'
    AuthFailed --> Connecting : 重試
```

**`Connecting`（`T`）狀態時的視覺回饋：**會將 `spinner_` 這個 LVGL 物件設為可見；在其他所有狀態下則將其隱藏。

---

## LVGL 物件階層

```mermaid
graph TD
    P["parent lv_obj_t*\n（畫面容器）"]
    CC["click_container_\n（透明、可點擊區域）"]
    IMG["img_\n（狀態圖示－依狀態而異）"]
    SP["spinner_\n（動畫弧形－於 'T' 時顯示）"]
    PC["press_circle_\n（按壓漣漪視覺效果）"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` 的尺寸對應圖示區域，並接收 `LV_EVENT_CLICKED` → 轉發至 `on_click_event`。
- `img_` 顯示組合狀態圖示（已連線／未連線／驗證失敗／無線關閉）。
- `spinner_` 在 `T`（連線中）狀態期間，以動畫弧線取代圖示。
- `press_circle_` 提供類按壓觸感的回饋。

---

## 資料流

```mermaid
sequenceDiagram
    participant FW as 韌體／傳輸層
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL（核心 1）
    participant User as 使用者

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ 顯示 spinner_、隱藏 img_

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ 顯示 img_（已連線圖示）、隱藏 spinner_

    User->>LVGL: 點擊圖示
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: 宿主畫面上的 prepareForDestruction()
    CSC->>LVGL: createScreen(connection_status)
```

**執行緒安全注意事項：** `static_on_status_update` 由 `ESP3DValues::handle()` 呼叫，而該函式執行於 LVGL 任務（Core 1）之上。因此回呼函式內所有後續的 LVGL 呼叫都是安全的，不需要額外加上鎖。以計時器為基礎的畫面切換（`open_status_screen_cb`）會將畫面建立延遲到下一個 LVGL tick —— 這符合 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中所規定的安全畫面切換模式。

---

## 訂閱生命週期

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\n建構函式"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["Widget 仍存活－更新就地重新算繪"]
    D --> E{"使用者點擊或\n畫面即將關閉"}
    E -- "點擊" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\n於宿主畫面回呼時"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "畫面銷毀" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

靜態回呼函式（`static_on_status_update`）會透過靜態的 `host_screen_static_` 指標委派給實體方法 `on_status_update`。由於 `static_on_status_update` 已被註冊為訂閱回呼函式，即使在中間的畫面切換之後，它仍然保持有效 — `is_prepared_for_destruction_` 防衛機制可避免對已銷毀的 widget 執行操作。

---

## 公開 API 參考

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| 欄位 | 預設值 | 用途 |
|-------|---------|---------|
| `align` | `LV_ALIGN_TOP_RIGHT` | 元件的 LVGL 對齊錨點 |
| `x_offset` | `0` | 相對於錨點的水平像素偏移 |
| `y_offset` | `0` | 相對於錨點的垂直像素偏移 |
| `return_screen` | `ESP3DScreenType::main` | 關閉 `connection_status_screen` 後的返回目標 |
| `prepare_parent_screen_destruction` | `nullptr` | 可選的鉤子，在導覽期間銷毀宿主畫面之前呼叫 |

### `ConnectionStatusComponent`

#### 建構函式

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| 參數 | 說明 |
|-----------|-------------|
| `parent` | 要將此小部件掛載其下的 LVGL 物件（通常為 `screen_instance_->getContainer()`） |
| `host_screen` | 標識呼叫端的畫面；會儲存於 `host_screen_static_`，供畫面路由回呼使用 |
| `config` | 定位與導覽設定 |
| `angle` | 初始方向角度（0°、90°、180°、270°），來自 `ui_manager.getOrientationAngle()` |

#### 實體方法

| 方法 | 說明 |
|--------|-------------|
| `updateOrientation(angle)` | 針對新的顯示旋轉重新定位小部件 |
| `updatePosition(align, x, y)` | 將小部件移動到新的 LVGL 錨點／偏移，而無需重建物件 |
| `updateConfig(config)` | 取代已儲存的設定（影響下一次的點擊導覽） |
| `prepareForDestruction()` | 設定銷毀防護標記；必須在宿主畫面的 LVGL 物件被刪除之前呼叫 |
| `isValid()` | 若元件建構成功則回傳 `true` |

#### 靜態輔助方法

| 方法 | 說明 |
|--------|-------------|
| `get_x_position(use_orientation)` | 回傳依方向調整後的標準 x 偏移 |
| `get_y_position(use_orientation)` | 回傳依方向調整後的標準 y 偏移 |
| `get_alignment(use_orientation)` | 回傳對應方向的標準 LVGL 對齊方式 |
| `getHostScreen()` | 回傳目前作用中宿主畫面的 `ESP3DScreenType` |

---

## 整合模式

grbl 模組中的主機畫面會將此元件作為成員嵌入。典型的用法模式如下：

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

此小工具會內嵌於以下 grbl 畫面中：

| 畫面 | 連線狀態對該畫面的影響 |
|--------|-------------------------------------------|
| `jog_screen` | 切換 `systemSetLockState`；重新連線時軸向顯示延遲 1 秒 |
| `status_screen` | 切換 `systemSetLockState`；更新動作區域狀態 |
| `probe_screen` | 切換 `systemSetLockState`；觸發軸數刷新 |
| `change_tool_screen` | 僅記錄日誌（無鎖定效果） |
| `files_screen` | 用於工作啟動的門檻判斷 |
| `main_screen` | 鎖定按鈕的可見性與狀態由 `server_status` 決定 |

---

## 點擊時的畫面導覽

當使用者點擊指示器時，元件會：

1. 播放選擇提示音（`ESP3D_SELECTION_BEEP`）。
2. 建立一次性的 `lv_timer_t`（`screen_timer_`），將畫面切換延後至下一個 LVGL tick。
3. 在 `open_status_screen_cb` 中，先呼叫 `prepare_parent_screen_destruction`（若有設定），再呼叫 `createScreen(ESP3DScreenType::connection_status)`。
4. grbl 畫面路由器（`esp3d_screen_type.cpp::createScreen`）會以 `return_screen = ESP3DScreenType::settings` 建立 `connectionStatusScreen` 實體。

```mermaid
flowchart LR
    AnyGrblScreen["任意 grbl CNC 螢幕\n(點動 / 狀態 / 探測 / …)"] -->|"輕觸指示燈"| DetailScreen["connection_status_screen\n(傳輸 + 伺服器詳細資料)"]
    DetailScreen -->|"返回按鈕"| SettingsScreen["settings_screen\n(grbl 路由器預設)"]
```

> **注意：** `ConnectionStatusScreenConfig` 中的 `return_screen` 會由 grbl 畫面路由器設定為 `ESP3DScreenType::settings`，並覆寫宿主程式的 `ConnectionStatusConfig` 中所設定的任何 `return_screen`。這點在 grbl、grblHAL 與 FluidNC 路由器中都是一致的。

---

## 方向感知

此元件會針對四種顯示旋轉方向調整自身位置。三個靜態輔助函式（`get_alignment`、`get_x_position`、`get_y_position`）在 `use_orientation = true`（預設值）時，會在內部查詢 `ui_manager.getOrientationAngle()`，因此呼叫端可以在建立畫面時直接使用它們，而不需要另外儲存角度。傳入 `false` 則會傳回未旋轉的標準值（可用於重設為預設值）。

---

## a14 的變更

- **建構子不拋出例外。** 呼叫端使用 `new (std::nothrow)` 並檢查 `isValid()`；若拋出例外將會抵達 `std::terminate`。發生失敗時，建構子會提前返回並回復原它已經完成的動作（在 `ui_manager` 中註冊元件、訂閱數值），而 `is_valid_` 只有在建構完全成功後才會被設定。接著解構子會針對部分建構完成的元件跳過 `prepareForDestruction()`。
- **`updateThemeColor()`** 會重新套用所有與主題相關的颜色：壓按圓圈邊框（`ESP3D_ACCENT_SELECT_COLOR`）、旋轉弧線（`ESP3D_ACCENT_ACTIVE_COLOR`）以及狀態重新著色，這些都是從快取的傳輸層／伺服器字元重新計算（`compute_display_state()`）。設定畫面會在即時的主題預覽以及套用主題時呼叫它。
- radio 圖層只有在該 radio 是 CNC 連線時，才會寫入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，請參見 [network.md](network.md)），因此當使用序列式 CNC 連線並以 WiFi 進行遠端存取時，圖示只會跟隨 CNC 傳輸層變化。

---

## 對應模組

此元件對於其他受支援的韌體目標，具有結構上**完全相同**的對應模組。三者的介面、生命週期與狀態機都相同：

| 模組 | 檔案 | 韌體 |
|--------|------|----------|
| `grbl_module_connection_status` *（本模組）* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL（內嵌於 `grblhal_module`） | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

韌體特定的差異（若有）會隔離在 `.cpp` 實作檔案中（不是標頭檔），具體是在 `compute_display_state()` 以及 `update_connection_status()` 如何將狀態對應到圖示的部分。

---

## 相依性

| 相依項目 | 角色 |
|------------|------|
| `lvgl` | LVGL 介面轉譯與事件系統 |
| [ESP3DValues](values.md) | 可觀察數值系統——提供 `connection_status` 與 `server_status` 的更新 |
| `screens/esp3d_screen_type.h` | 用於導覽目標的 `ESP3DScreenType` 列舉 |
| [connection_status_screen](connection_status_screen.md) | 點擊時開啟的全螢幕詳細檢視畫面 |
| [UIManager](ui_core.md) | 方向角度、樣式套用、畫面註冊 |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()`——實體化 `connection_status_screen` |

---

## 重要限制

- **僅限 LVGL 執行緒。** 所有方法都必須從 LVGL 任務（Core 1）呼叫。訂閱回呼 `static_on_status_update` 已透過 `ESP3DValues::handle()` 保證在 Core 1 上執行。
- **不可阻塞。** 畫面切換使用 `lv_timer_create`——切勿在事件回呼中直接呼叫 `createScreen`。
- **`prepareForDestruction()` 為必要動作**，必須在刪除元件之前、或在父畫面的 LVGL 物件被釋放之前呼叫，以防止訂閱回呼對已失效的指標進行操作。
- **靜態成員是每個韌體目標全域共用的。** 由於 `host_screen_static_`、`screen_timer_` 與 `pending_config_` 都是 `static`，因此每個韌體模組在同一時間只能有一個 `ConnectionStatusComponent` 實體處於作用中。這點由畫面架構所強制維持——每個韌體模組在任一時刻都只有一個作用中的畫面。
