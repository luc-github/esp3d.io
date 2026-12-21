---
title: "grblHAL 模組 — 連線狀態元件"
---

# grblHAL 模組 — 連線狀態元件

## 簡介

`grblhal_module_connection_status` 模組提供**連線狀態指示小工具**，在所有 grblHAL 韌體畫面中皆可使用。它是一個緊湊且可點擊的 LVGL 元件，會固定佔用主機畫面的角落，讓操作者能即時、一目了然地檢視 CNC 連線狀態。只要輕點圖示一下，即可前往完整的[連線狀態畫面](connection_status_screen.md)。

此元件在架構上與 [fluidnc](fluidnc_module_connection_status.md) 及 [grbl](grbl_module_connection_status.md) 模組中的對應元件完全相同，僅有一項 grblHAL 專屬的擴充：`"R"`（唯讀／PASSIVE token）連線狀態，其他韌體目標並無相對應的狀態。

**原始碼檔案**

| 檔案 | 角色 |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | 類別宣告 — `ConnectionStatusComponent`、`ConnectionStatusConfig` |

---

## 架構總覽

```mermaid
graph TD
    subgraph "LVGL Core 1 Thread"
        HOST["Host Screen\n(status / jog / probe / change_tool)"]
        CSC["ConnectionStatusComponent\n(grblHAL variant)"]
        LVGL_OBJ["LVGL Objects\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "數值系統"
        VALUES["ESP3DValues\n(Observable store)"]
        TRANSPORT["connection_status\n(transport char)"]
        SERVER["server_status\n(server char)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (deferred)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"建立／擁有"| CSC
    CSC -->|"訂閱"| TRANSPORT
    CSC -->|"訂閱"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"轉譯"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

---

## 連線狀態模型

此元件追蹤來自 `ESP3DValues` 的兩個獨立狀態字元，並透過 `compute_display_state()` 將其結合成單一的 `display_state` 位元組。

| 來源索引 | 成員欄位 | 含義 |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | 實體／無線鏈路層（UART、BT、WiFi……） |
| `ESP3DValuesIndex::server_status` | `_server_status_` | 應用層 CNC 工作階段 |

### 狀態字元對照

| 字元 | 名稱 | 說明 | 僅限 grblHAL |
|------|------|-------------|:---:|
| `?` | 未知／未連線 | 預設值；傳輸層或工作階段尚未建立 | |
| `.` | 無線關閉 | 傳輸層已停用（WiFi／BT 已關閉） | |
| `T` | 連線中 | 傳輸層正在連線或伺服器交握進行中 | |
| `A` | 驗證失敗 | 伺服器拒絕驗證 | |
| `C` | 已連線（完整） | 工作階段已建立並擁有完整控制權 | |
| `R` | 已連線（唯讀） | 已連線但未持有 grblHAL PASSIVE 權杖——僅顯示模式 | ✓ |

> **grblHAL PASSIVE 注意事項：** `"R"` 狀態為 grblHAL 專屬。它表示手持器具有實際的連線，但目前未持有運動控制權杖，因此 CNC 命令會被封鎖。圖示會以不同的視覺狀態來呈現此情況。grbl 與 fluidnc 版本永遠不會產生 `"R"`。

---

## 元件結構

### `ConnectionStatusConfig`

一般的設定結構體；呼叫端在建構時傳入，之後可透過 `updateConfig()` 更新。

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| 欄位 | 用途 |
|-------|---------|
| `align` | LVGL 對齊錨點 — 預設為右上角 |
| `x_offset` / `y_offset` | 在錨點範圍內的微調偏移量 |
| `return_screen` | `connection_status_screen` 關閉後返回的畫面 |
| `prepare_parent_screen_destruction` | 選擇性回呼函式，在父畫面被銷毀前呼叫（例如取消訂閱同層元件） |

---

### `ConnectionStatusComponent`

主要的 widget 類別。每個內嵌連線指示器的宿主畫面（host screen）都會配置一個執行個體。

#### LVGL 物件階層

```mermaid
graph TD
    PARENT["parent（宿主畫面容器）"]
    CC["click_container_\n（透明、可點擊偵測）"]
    PC["press_circle_\n（視覺回饋圓環）"]
    IMG["img_\n（狀態圖示圖片）"]
    SP["spinner_\n（動態弧線——僅 T 狀態）"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| 物件 | LVGL 類型 | 角色 |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | 透明點擊區域；接收 `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | 按下時顯示的圓形高亮，提供觸覺回饋 |
| `img_` | `lv_obj_t`（image） | 顯示對應目前連線狀態的圖示 |
| `spinner_` | `lv_obj_t`（spinner） | 旋轉弧線；僅在 `_transport_status_ == 'T'` 時可見 |

#### 公開 API

| 方法 | 說明 |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | 建構子——建立 LVGL 物件、訂閱數值更新 |
| `~ConnectionStatusComponent()` | 解構子——取消數值訂閱、安全地刪除 LVGL 物件 |
| `updateOrientation(angle)` | 依新的顯示旋轉角度重新定位元件 |
| `updatePosition(align, x, y)` | 將元件移動到新的錨點／偏移位置，無需完整重建 |
| `updateConfig(config)` | 熱更新完整設定（在畫面切換改變返回目標時相當有用） |
| `prepareForDestruction()` | 由宿主畫面在銷毀自身前呼叫；解除回呼以防止使用後釋放（use-after-free） |
| `isValid() → bool` | 防護檢查——若建構失敗（配置錯誤）則回傳 `false` |

#### 靜態輔助函式（考量顯示方向的位置計算）

這些靜態輔助函式可讓同層元件計算自身相對於連線狀態圖示出現位置的位置，即使在實體尚未建立時也能使用。

| 方法 | 說明 |
|--------|-------------|
| `get_x_position(get_orientation)` | 回傳依目前顯示方向調整後的 X 像素偏移 |
| `get_y_position(get_orientation)` | 回傳依目前顯示方向調整後的 Y 像素偏移 |
| `get_alignment(get_orientation)` | 回傳依目前顯示方向調整後的 `lv_align_t` 錨點 |
| `getHostScreen() → ESP3DScreenType` | 回傳目前宿主的畫面類型——供 `connection_status_screen` 設定其返回目標使用 |

---

## 資料與事件流程

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Note over Values,CSC: 正常狀態更新流程
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - 儲存於 _transport_status_ 或 _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• 切換 img_ 來源\n• 顯示／隱藏 spinner_\n• 更新 press_circle_

    Note over LVGL,Screen: 使用者點擊流程
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ 儲存 cfg\n供計時器回呼使用
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### 回呼橋接模式

LVGL 的事件回呼是純 C 函式指標，無法帶入 C++ 的 `this` 指標。元件以靜態成員來橋接這個問題：

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

根據 [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 文件中所述之 LVGL 執行緒規則，計時器延遲導航（timer-deferred navigation）模式為**強制**要求：UI 物件絕不可在事件回呼（event callback）內同步銷毀。

---

## 生命週期與安全性

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : 已建立 LVGL 物件\n數值訂閱已啟用\nis_valid_ = true
    Constructing --> Invalid : 配置失敗\nis_valid_ = false

    Valid --> Updating : ESP3DValues 回呼觸發
    Updating --> Valid : 圖示／載入動畫已重新整理

    Valid --> PendingDestroy : 上層畫面呼叫 prepareForDestruction()
    PendingDestroy --> PendingDestroy : 傳入的回呼被靜默捨棄\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**關鍵的安全不變條件：**

1. `is_valid_` 會在 `static_on_status_update` 的開頭被檢查——建構失敗後的殘留回呼會被靜默地捨棄。
2. 在呼叫 `prepareForDestruction()` 之後，`is_prepared_for_destruction_` 會短路所有送入的回呼，避免在拆除階段存取已失效的 LVGL 物件。
3. 畫面導覽**一律延後**至 `lv_timer` 執行——絕不會在 LVGL 事件回呼內同步觸發。
4. `pending_config_`（靜態成員）儲存給計時器回呼使用的設定，避免對配置於堆疊的結構體產生參照失效的問題。

---

## 相依性

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "核心平台"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "UI 框架"
        LVGL["LVGL 函式庫"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "導覽目標"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (取用者)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"訂閱／讀取"| VALUES
    CSC -->|"lv_obj_* 呼叫"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"實體化"| CSS
    STATUS -->|"嵌入"| CSC
    JOG -->|"嵌入"| CSC
    PROBE -->|"嵌入"| CSC
    TOOL -->|"嵌入"| CSC
```

| 相依項目 | 類型 | 說明 |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | 執行期 | 提供 `connection_status` 與 `server_status` 變更事件的可觀察儲存區 |
| LVGL | 外部函式庫 | 所有小工具的繪製；嚴格限制在 Core 1 |
| `UIManager` | 單例 | 提供目前方向角度以供定位 |
| `ESP3DScreenType` | 列舉 | 識別主畫面與導覽目標 |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | 導覽目標 | 點擊時開啟的完整明細畫面 |

---

## 跨韌體變體

三個韌體模組都為 `ConnectionStatusComponent` 與 `ConnectionStatusConfig`  exposes 出**完全相同的公開 API**。唯一的行為差異在於 `compute_display_state()`，它將兩個原始狀態字元對應為一個顯示狀態位元組：

| 變體 | 額外狀態 | 標頭檔路徑 |
|---------|-------------|-------------|
| **grblHAL**（本模組） | `"R"` 唯讀 / PASSIVE token | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

此設計確保所有主機畫面能在各韌體目標之間以相同方式更新——只有 grblHAL 版本會為 PASSIVE（`"R"`）狀態顯示不同的視覺效果。

---

## 使用模式

在 grblHAL 主機畫面中典型的嵌入方式：

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **記憶體注意事項：**請使用 `new (std::nothrow)`，並一律檢查 `isValid()`。嵌入式堆積空間可能非常小（負載下最大可用區塊 < 1 KB）。切勿在 LVGL 事件或畫面回呼中拋出例外——未被捕捉的例外會使開發板重置。請參見 [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## a14 變更

- **建構子不拋出例外。**呼叫端使用 `new (std::nothrow)` 並檢查 `isValid()`；例外會抵達 `std::terminate`。失敗時建構子會提前返回，並復原它已完成的操作（在 `ui_manager` 中註冊元件、值訂閱），且只有在完全建構成功後才會設定 `is_valid_`。接著解構子會針對僅部分建構完成的元件跳過 `prepareForDestruction()`。
- **`updateThemeColor()`** 會重新套用所有依賴主題的顏色：按壓圓圈邊框（`ESP3D_ACCENT_SELECT_COLOR`）、spinner 弧形（`ESP3D_ACCENT_ACTIVE_COLOR`）以及狀態重新著色，這些顏色都由快取的 transport / server 狀態字元重新計算（`compute_display_state()`）。設定畫面會在即時主題預覽以及套用主題時呼叫它。
- radio 圖層只有在該 radio 為 CNC 連線時，才會寫入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`，請參見 [network.md](network.md)），因此當 CNC 使用序列連線、而 WiFi 用於遠端存取時，圖示只會跟隨 CNC 的 transport。

---

## 相關文件

| 文件 | 關聯性 |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | 此元件在點擊後前往的完整詳情畫面 |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | `createScreen()` 分派器；將 `ESP3DScreenType::connection_status` 路由至 `connectionStatusScreen` |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | 嵌入此元件的宿主畫面 |
| [`grblhal_module_probe`](grblhal_module_probe.md) | 嵌入此元件的宿主畫面，並對 `"C"` 作出反應以釋放系統鎖定 |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | grbl 的對應版本（API 相同，無 `"R"` 狀態） |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | fluidnc 的對應版本（API 相同，無 `"R"` 狀態） |
| [`values`](values.md) | 驅動狀態更新的 `ESP3DValues` 可觀察儲存區 |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 整體連線生命週期與狀態字元語意 |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL 畫面系統與必須採用計時器的轉場規則 |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 的堆積碎片與安全配置模式 |
