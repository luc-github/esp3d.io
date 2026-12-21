---
title: "FluidNC 模組 — 連線狀態元件"
---

# FluidNC 模組 — 連線狀態元件

## 簡介

`fluidnc_module_connection_status` 模組定義了一個輕量緊湊、**可點擊的 LVGL UI 小工具**，能持續反映吊掛控制器（pendant）與 FluidNC CNC 控制器之間的即時連線狀態。它会在任何主機畫面的角落繪製一個圖示（或動態旋轉圖示），並在使用者點擊它時跳轉至 [`connection_status_screen`](connection_status_screen.md)。

**來源檔案：** `main/display/cnc/fluidnc/components/connection_status.h`

> **同類元件：** 其他支援的 CNC 韌體也有結構完全相同的版本：
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> 三者共用相同的公開 API 與行為；只有各自 `.cpp` 實作中，韌體專屬的狀態解析方式不同。

---

## 架構總覽

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module（FluidNC 專屬 UI）"]
        CSC["ConnectionStatusComponent\n(connection_status.h)"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["常見畫面"]
        CSS["connection_status_screen\n(connection_status_screen.h/.cpp)"]
    end

    subgraph CorePlatform["核心平台"]
        V["ESP3DValues\n(esp3d_values.h)"]
        ST["ESP3DScreenType\n(esp3d_screen_type.h)"]
    end

    subgraph LVGL["LVGL（Core 1 - UI 執行緒）"]
        LObj["lv_obj_t 物件\n(img, spinner, click_container,\npress_circle)"]
        LTimer["lv_timer_t\n（畫面切換計時器）"]
    end

    CSC -->|"訂閱 transport 與 server 狀態"| V
    V -->|"回呼：static_on_status_update"| CSC
    CSC -->|"按一下即產生"| LTimer
    LTimer -->|"open_status_screen_cb"| CSS
    CSC -->|"建立／管理"| LObj
    CSS -.->|"return_screen"| ST
    CTC & FS & PS -->|"嵌入"| CSC
```

此元件是一個**內嵌子小工具（embedded sub-widget）**——主畫面（change_tool、files、probe）會直接實例化它，並將其本身的 `lv_obj_t*` 作為父物件傳入。它不是一個完整畫面；而是疊在目前取得焦點的畫面之上。

---

## 元件類型

### `ConnectionStatusConfig`

一個純資料（plain-data）的設定結構，於建構時傳入元件（並可在執行期間透過 `updateConfig()` 更新）。

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| 欄位 | 用途 |
|---|---|
| `align` | LVGL 對齊常數 — 預設為右上角 |
| `x_offset` / `y_offset` | 微調相對於錨點的像素位置 |
| `return_screen` | 使用者關閉連線狀態畫面時要還原的畫面 |
| `prepare_parent_screen_destruction` | 在導覽切換期間宿主畫面被銷毀前呼叫的回呼函式 |

---

### `ConnectionStatusComponent`

小工具類別。它擁有指示器的 LVGL 物件樹，並管理訂閱與計時器的完整生命週期。

#### 公開 API

| 方法 | 說明 |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | 建構子 — 建立 LVGL 物件、訂閱數值回呼、設定初始視覺狀態 |
| `~ConnectionStatusComponent()` | 解構子 — 取消訂閱回呼（若尚未取消）、刪除 LVGL 物件 |
| `updateOrientation(angle)` | 當畫面旋轉時（0°、90°、180°、270°）重新定位指示器 |
| `updatePosition(align, x, y)` | 將指示器移動到新的錨點，而不重建它 |
| `updateConfig(config)` | 在執行階段取代整個設定 |
| `prepareForDestruction()` | 取消訂閱 `ESP3DValues` 並標記一個旗標；可在 LVGL 事件回呼內安全呼叫 |
| `isValid()` | 若建構成功且元件可正常運作，則回傳 `true` |
| `get_x_position(get_orientation)` | 靜態輔助函式 — 傳回目前或預設方向對應的正確 X 偏移量 |
| `get_y_position(get_orientation)` | 靜態輔助函式 — Y 偏移量 |
| `get_alignment(get_orientation)` | 靜態輔助函式 — 目前方向對應的 `lv_align_t` |
| `getHostScreen()` | 靜態 — 傳回目前擁有此元件的畫面類型 |

---

## LVGL 物件階層

```mermaid
graph TD
    parent["parent lv_obj_t\n(宿主畫面根節點)"]
    cc["click_container_\n(lv_obj_t - 透明,尺寸符合觸控目標)"]
    img["img_\n(lv_img - 狀態圖示)"]
    spinner["spinner_\n(lv_spinner - 於「T」狀態期間顯示)"]
    pc["press_circle_\n(lv_obj - 視覺按壓回饋)"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** —— 一個不可見、具觸控尺寸的容器，註冊了 `LV_EVENT_CLICKED` 回呼。將其尺寸設定得比圖示更大，可確保在小螢幕上有舒適的觸控目標。
- **`img_`** —— 從 `ui_resources` 分割區繪製狀態圖示圖片。
- **`spinner_`** —— LVGL 動畫轉圈指示器，僅在狀態為 **connecting**（`T`）時才顯示。
- **`press_circle_`** —— 一個半透明的圓形，在使用者輕觸時短暂閃現，提供觸覺回饋。

---

## 連線狀態模型

此元件追蹤 **兩個獨立的狀態字元** —— 一個代表傳輸層，一個代表 CNC 伺服器 —— 並將它們合併為單一的顯示狀態。

```mermaid
stateDiagram-v2
    [*] --> Unknown : 初始（兩者皆為 '?'）

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' 或 server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport 變為 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport 或 server 重設為 '?'
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : 正在重試

    Connected : C - Full control\nIcon: connected\nSpinner: hidden
    Connecting : T - Connecting\nIcon: hidden\nSpinner: visible
    AuthFailed : A - Auth failed\nIcon: warning\nSpinner: hidden
    RadioOff : dot - Radio off\nIcon: radio-off\nSpinner: hidden
    Unknown : ? - Disconnected\nIcon: disconnected\nSpinner: hidden
```

### 狀態字元對照

| 字元 | 語意 | 視覺顯示 |
|------|----------|--------|
| `?` | 未連線／無訊號 | 未連線圖示 |
| `.` | 無線功能關閉（WiFi/BT 已停用） | 無線關閉圖示 |
| `T` | 傳輸端或伺服器連線中 | 動態轉圈動畫 |
| `A` | 驗證失敗 | 警告圖示 |
| `C` | 已連線 — 完整 CNC 控制 | 已連線圖示 |

私有方法 `compute_display_state()` 會將 `_transport_status_` 與 `_server_status_` 的組合對應為單一的 `uint8_t` 狀態碼，`update_connection_status()` 再使用此狀態碼選取正確的 LVGL 視覺顯示。

---

## 資料流程 — 狀態更新

```mermaid
sequenceDiagram
    participant Transport as 通訊傳輸層<br/>（serial / BLE / socket / USB）
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [執行個體]
    participant LVGL as LVGL UI 執行緒（核心 1）

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: 呼叫已訂閱的回呼
    Static->>Instance: 委派給目前的執行個體
    Instance->>Instance: 更新 _transport_status_\n或 _server_status_
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\n顯示／隱藏 img_、spinner_、press_circle_
```

**為什麼要使用靜態回呼？** `ESP3DValues::subscribe()` 接受一般的函式指標（`callbackFunctionPtr_t`）。C++ 的非靜態成員函式指標與一般函式指標並不相容。靜態包裝函式 `static_on_status_update` 透過 `host_screen_static_` 持有目前執行個體的參照，在兩者之間建立橋樑，同時讓執行個體狀態維持私有。

---

## 點擊 → 畫面切換流程

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [靜態]
    participant Timer as lv_timer (單次觸發)
    participant OpenCB as open_status_screen_cb() [靜態]
    participant CSS as connection_status_screen::create()

    User->>CC: 輕觸
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: 將設定存入 pending_config_\n呼叫 prepare_parent_screen_destruction (若已設定)
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: 延後至下一個 LVGL tick\n安全：可避免在回呼內部銷毀物件
    Timer->>OpenCB: 在下一個 tick 觸發
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: 顯示連線狀態畫面
```

> **LVGL 安全規則：**畫面物件絕不可在*事件回呼內部*被銷毀——這樣做有可能在同一個 LVGL dispatch 週期中造成 use-after-free。單次計時器（one-shot timer）會將畫面切換延後到下一個 tick，這是整個程式碼庫中既定的安全做法。完整理由請見 [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 方向支援

pendant 可以四種方向之一來安裝。元件透過以下方式支援：

- **`updateOrientation(angle)`** — 當編碼器或設定改變顯示角度時，由宿主畫面呼叫。
- **靜態輔助函式**（`get_x_position`、`get_y_position`、`get_alignment`）— 讓宿主畫面能在元件建構*之前*就查詢正確的擺放位置，因此最初的 `ConnectionStatusConfig` 就已經是方向正確的。

```mermaid
flowchart LR
    OS["方向設定\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\n建構函式或 updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## 生命週期

```mermaid
flowchart TD
    A([主機畫面建立元件]) --> B[建構子\n建立 LVGL 物件\n訂閱 ESP3DValues]
    B --> C{isValid？}
    C -- 否 --> ERR([元件已失效\nis_valid_ = false])
    C -- 是 --> D[執行中\n接收狀態回呼\n處理點擊事件]
    D --> E[prepareForDestruction\n取消訂閱回呼\n設定旗標]
    E --> F[解構子\n刪除 LVGL 物件]
    F --> G([已銷毀])
```

`prepareForDestruction()` 特別與解構子分離，讓宿主畫面（host screen）能在 C++ 解構子執行之前，於 LVGL 事件回呼中安全地呼叫它。這種兩階段拆除方式可避免在所属畫面已開始銷毀後，仍呼叫到已失效的回呼。

---

## 靜態成員 — 設計理由

類別上有三個成員是 `static`：

| 靜態成員 | 用途 |
|---|---|
| `host_screen_static_` | 追蹤目前由哪個 `ESP3DScreenType` 持有此元件；供靜態回呼將更新路由至正確的實體 |
| `screen_timer_` | 保存待執行的一次性計時器控代；防止使用者快速點擊時重複建立 |
| `pending_config_` | 儲存點擊時擷取到的設定，讓 `open_status_screen_cb` 即使在實體可能已被拆除後仍能讀取 |

每個畫面在單一時點只有一個**作用中**的 `ConnectionStatusComponent`，因此這些成員可以安全地設為靜態。

---

## 相依性

| 相依項目 | 提供的內容 |
|---|---|
| `esp3d_values.h`（[ESP3DValues 模組](values.md)） | 可觀察數值匯流排 — `subscribe()` / `unsubscribe()`，傳遞傳輸層與伺服器狀態更新 |
| `screens/esp3d_screen_type.h` | `ESP3DScreenType` 列舉，識別所有可導航的畫面 |
| `connection_status_screen.h/.cpp`（[共用畫面](connection_status_screen.md)） | 點擊時開啟的全螢幕覆蓋層；接受帶有 `return_screen` 的 `ConnectionStatusScreenConfig` |
| LVGL（`lvgl.h`） | 元件工具包 — `lv_obj_t`、`lv_img`、`lv_spinner`、`lv_timer`、事件系統 |

---

## 整合範例

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

拆卸螢幕期間：

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## a14 變更

- **建構子不拋出例外。** 呼叫端會使用 `new (std::nothrow)` 並檢查 `isValid()`；例外會直接抵達 `std::terminate`。失敗時建構子會提前返回，並復原它已經完成的事項（在 `ui_manager` 中註冊元件、數值訂閱），而 `is_valid_` 只有在建構完全成功後才會被設定。接著解構子會針對僅部分建構完成的元件跳過 `prepareForDestruction()`。
- **`updateThemeColor()`** 會重新套用所有與主題相關的顏色：按壓圓圈邊框（`ESP3D_ACCENT_SELECT_COLOR`）、spinner 弧線（`ESP3D_ACCENT_ACTIVE_COLOR`）以及狀態重新著色，這些顏色都是根據快取的 transport / server 字元重新計算（`compute_display_state()`）。設定畫面會在使用主題即時預覽時，以及套用主題時呼叫它。
- radio 圖層只有在該 radio 是 CNC 連線時，才會寫入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，請參閱 [network.md](network.md)），因此當 CNC 使用序列連線、而遠端存取使用 WiFi 時，圖示只會跟隨 CNC 的 transport。

---

## 相關文件

| 文件 | 主題 |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | 此元件在點擊時開啟的全螢幕覆蓋層 |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 安全的畫面轉場模式（以計時器為基礎的銷毀） |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 整體畫面／元件架構 |
| [`values.md`](values.md) | `ESP3DValues` 可觀察系統——狀態訂閱的運作方式 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | transport 生命週期與 `?` / `T` / `C` / `A` / `.` 狀態模型 |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | 嵌入此元件的 FluidNC 同系列畫面 |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | 嵌入此元件的 FluidNC 同系列畫面 |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | 嵌入此元件的 FluidNC 同系列畫面 |
