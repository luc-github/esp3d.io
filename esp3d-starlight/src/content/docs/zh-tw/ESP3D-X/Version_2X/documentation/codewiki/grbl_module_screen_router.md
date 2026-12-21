---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## 總覽

`grbl_module_screen_router` 是 **grbl CNC 韌體目標**的集中式畫面派遣層。它只對外提供一個函式 — `createScreen(ESP3DScreenType)` — 負責將畫面類型權杖轉譯為具體的 LVGL 畫面建立呼叫。grbl 目標中的每一次畫面切換都會匯流經此單一進入點，讓系統其餘部分擁有穩定、與韌體無關的導覽 API。

此模組位於：

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

在 `main/display/cnc/grblhal/screens/` 之下存在一個結構完全相同的對應檔案（`grblhal_module_screen_router`）。兩者共用相同的列舉定義與相同的路由邏輯；差異僅在於各自納入的韌體專屬畫面實作不同。

---

## 架構

### 在 UI 階層中的位置

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Common Screens\n(common_screens)"]
    CNCShared["CNC Shared Screens\n(cnc_shared)"]
    GrblSpecific["grbl-specific Screens\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"呼叫 createScreen(type)"| Router
    Router -->|"委派給 namespace::create()"| Common
    Router -->|"委派給 namespace::create()"| CNCShared
    Router -->|"委派給 namespace::create()"| GrblSpecific
    Router -->|以 cfg 建立實體| ConnStatus
```

`UIManager`（請參見 [ui_core.md](ui_core.md)）管理使用中畫面的註冊表，並持有 LVGL 物件的生命週期。當需要轉場時，它會以具型別的 token 呼叫 `createScreen()`；路由器會將該 token 解析為正確的 `namespace::create()` 函式，呼叫端無須知道涉及哪些實作檔案。

---

## 核心型別

### `ESP3DScreenType` 列舉

定義於 `esp3d_screen_type.h`。每個可導覽的目標都有一個列舉值；其中有數個會依硬體／功能旗標有條件地編譯：

| 列舉值 | 條件 | 說明 |
|---|---|---|
| `none` | 一律 | 哨兵值／無畫面 |
| `splash` | 一律 | 開機畫面 |
| `main` | 一律 | 主要 CNC 導覽中樞 |
| `settings` | 一律 | 設定圓形選單 |
| `settings_list` | 一律 | 平面設定清單 |
| `information` | 一律 | 韌體／裝置資訊 |
| `languages` | 一律 | 語言選擇 |
| `baudrate` | 一律 | 鮑率選擇器 |
| `polling` | 一律 | 輪詢間隔選擇器 |
| `status` | 一律 | 即時 CNC 狀態（進給、主軸、覆寫） |
| `gc_state` (a14) | 一律 | 狀態畫面的 GC 狀態子畫面：解析器狀態、WCS G54–G59、工作單位 G20/G21（`gcStateScreen::create()`） |
| `range_editor` (a14) | 一律 | 通用的界限值編輯器；存在於列舉中，但由其呼叫端直接開啟（`rangeEditorScreen::create(data)`），而非透過路由器 |
| `jog` | 一律 | 點動／軸移動 |
| `files` | 一律 | 檔案管理員（grbl 原生掃描） |
| `macros` | 一律 | 巨集管理員 |
| `change_tool` | 一律 | 換刀流程 |
| `probe` | 一律 | 探測流程 |
| `firmware_status` | 一律 | 韌體訊息記錄／狀態 |
| `connection_status` | 一律 | 傳輸層＋伺服器連線狀態 |
| `message_box` | 一律 | 模組化訊息／確認對話框 |
| `input` | 一律 | 通用文字／數字／PIN 輸入 |
| `output_selection` | BT 或 WiFi 或 UART 擴充 | 傳輸輸出選擇器 |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 顯示逾時選擇器 |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | 藍牙裝置掃描 |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | WiFi AP 掃描 |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | CNC-over-IP 伺服器掃描 |
| `update` | `ESP3D_UPDATE_FEATURE` | OTA／SD 更新 |
| `empty` | 一律 | 哨兵值（列舉結尾） |

> **注意：** `message_box`、`input` 與 `firmware_status` 出現在列舉中，但不會透過 `createScreen()` 派送。這些是模組化覆層，由需要它們的畫面直接啟動（例如透過 `messageBoxScreen::show_confirmation()` 或 `inputScreen::show_numeric_input()`）。

### `ComponentType` 列舉

同樣定義於 `esp3d_screen_type.h`。`UIManager` 將其用作元件註冊表鍵值（`screenType_componentType`）的一部分：

| 列舉值 | LVGL 元件 |
|---|---|
| `generic_screen` | `GenericScreen` 基底 |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | 訊息方塊小工具 |
| `panel` | `PanelComponent` |

### 除錯字串表格

啟用 `ESP3D_LOG` 時，標頭檔還會定義兩個字串陣列與兩個輔助巨集：

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

這些會由 `createScreen()` 使用，在每次狀態轉換時輸出一行可讀的記錄：

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## 公開 API

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**執行緒／LVGL 安全性：**必須 exclusively 由 LVGL 任務（Core 1）呼叫。所有畫面切換都使用計時器回呼（`lv_timer_*`），將銷毀與建立動作延後到事件處理常式之外執行；`createScreen` 本身即是該延後序列的最後一步。

**錯誤處理：**當遇到未知的 `screen_type` 值時，會使用 `esp3d_log_e` 記錄錯誤並退回至 `mainScreen::create()`，避免出現空白畫面。

---

## 畫面與命名空間的路由對應

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["語言\n→ languagesScreen::create()"]
    IN --> BAUD["鮑率\n→ baudrateScreen::create()"]
    IN --> POLL["輪詢\n→ pollingScreen::create()"]
    IN --> CONN["連線狀態\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["掃描藍牙\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["WiFi 掃描\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["伺服器掃描\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["輸出選擇\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"預設 / 未知"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## 元件相依性

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "CNC-共用畫面"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "grbl-專屬畫面"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph 常用畫面
        C1["splashScreen"]
        C2["languagesScreen"]
        C3["baudrateScreen"]
        C4["pollingScreen"]
        C5["connectionStatusScreen"]
        C6["wifiScanScreen"]
        C7["scanBTScreen"]
        C8["serverScanScreen"]
        C9["outputSelectionScreen"]
        C10["screenTimeoutScreen"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## 編譯期功能門管

當某個螢幕類型所需的支援功能被停用時，該螢幕類型就會完全排除於二進位檔之外。同樣的 `#if` 條件式保護會同時出現在列舉（標頭檔中）與 `switch`（實作檔中），確保編譯器永遠不會看到無法解析的列舉值，或缺失的 `namespace::create` 符號。

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"啟用"| SBT["scan_bt"]
    WIFI -->|"啟用"| SWIFI["wifi_scan"]
    IP -->|"啟用"| SIP["server_scan"]
    BRT -->|"啟用"| SBRT["screen_timeout"]
    UPD -->|"啟用"| SUPD["更新"]
    BT & WIFI & UART -->|"任一啟用"| SOUT["output_selection"]
```

功能旗標以 `OPTION()` 宣告於 `CMakeLists.txt` 中，並由 `cmake/features.cmake` 轉換為前置處理器定義。互斥限制（例如 Bluetooth 與 WiFi 不可同時啟用）會由 `cmake/sanity_check.cmake` 進行驗證。完整的相容性矩請見 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 畫面切換流程

所有導覽都遵循 LVGL 單執行緒模型（Core 1）所要求的、以計時器為基礎的延遲處理模式。`createScreen` 永遠是*目的畫面*步驟——它絕不會直接銷毀前一個畫面。

```mermaid
sequenceDiagram
    participant User as 使用者／系統事件
    participant CB as 事件回呼<br/>（LVGL 任務、核心 1）
    participant TTmr as transition_timer_cb<br/>（lv_timer、下一個 tick）
    participant CTmr as cleanup_timer_cb<br/>（lv_timer、較晚的 tick）
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: 觸控／編碼器／數值更新
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: 立即返回 - 未修改任何 LVGL 物件
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: （新畫面已上線）
    Router-->>TTmr: （返回）
    TTmr->>CTmr: 排定 cleanup_timer_cb
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: 先前畫面物件已銷毀
```

> **LVGL 限制（關鍵）：** LVGL 物件絕不可在觸發該次畫面切換的事件回呼（callback）內建立或銷毀。雙計時器模式（先切換、後清理）可確保這兩個操作發生在不同的 LVGL tick 上，安全地位於事件堆疊之外。違反此限制會導致 use-after-free（使用後釋放）當機。權威參考請見 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## `connection_status` 特殊情況

`connection_status` 案例是唯一一個會將設定結構體傳遞給 `create()` 的案例。路由器將 `cfg.return_screen = ESP3DScreenType::settings` 寫死在程式碼中，這表示連線狀態畫面上的 Back 按鈕一律會回到 Settings 畫面。若呼叫端需要不同的返回目標，必須直接呼叫 `connectionStatusScreen::create(cfg)`，而不是透過路由器。

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

`ConnectionStatusScreenConfig` 結構體（定義於 `main/display/screens/connection_status_screen.h`）包含 `return_screen` 欄位（預設為 `ESP3DScreenType::main`），以及自 a14 起新增的 `open_server_scan_when_connected`（預設為 `false`，由 WiFi 掃描畫面設定，請參見 [connection_status_screen.md](connection_status_screen.md)）。

---

## grbl 與 grblHAL Router 比較

兩種韌體目標的 router 檔案在結構上完全相同。唯一有意義的差異在於被連結的 `filesScreen` 實作：

| 面向 | grbl | grblHAL |
|------|---|---|
| 檔案路徑 | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| 列舉／標頭檔 | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | 透過 `file_scan_task` + `scan_check_timer_cb` 的原生 SD 掃描 | 透過 `onFileEntryUpdate` + `watchdog_timer_cb` 的被推送式更新 |
| 所有其他畫面 | 相同的路由與實作 | 相同的路由與實作 |

兩個 `switch` 主體完全相同。目標選擇於建置時透過 `CMakeLists.txt` 完成；每次建置只會編譯一種韌體目標。

---

## 相關文件

| 主題 | 參考 |
|---|---|
| 畫面架構總覽 | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 安全的畫面切換模式 | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| grbl 檔案畫面 | [grbl_module_files.md](grbl_module_files.md) |
| grbl 探測畫面 | [grbl_module_probe.md](grbl_module_probe.md) |
| grbl 換刀畫面 | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| grbl 連線狀態元件 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| CNC 共用畫面（狀態、點動、巨集……） | [cnc_shared.md](cnc_shared.md) |
| 共用畫面（啟動畫面、掃描、設定選擇器） | [common_screens.md](common_screens.md) |
| UIManager、主題與樣式系統 | [ui_core.md](ui_core.md) |
| 功能旗標相容性矩陣 | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| 逐個畫面的 UX 流程 | [`docs/ux_flows/`](ux_flows/) |
