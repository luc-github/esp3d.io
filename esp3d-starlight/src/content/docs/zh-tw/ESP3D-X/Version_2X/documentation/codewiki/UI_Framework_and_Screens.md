---
title: "UI 框架與畫面"
---

# UI 框架與畫面

## 目的

`UI_Framework_&_Screens` 模組（`main/display/`）是 Pibot CNC Pendant 韌體完整的顯示與互動層。它負責畫面上的每一個像素：LVGL 任務生命週期、主題系統、從 flash 載入資源、畫面導覽、可重複使用的元件，以及所有 CNC 韌體專用的 UI 畫面。它只在 **Core 1** 上執行，並且是整個程式碼庫中唯一使用 LVGL API 的地方。

本模組分為四個層級：

| 層級 | 子模組 | 職責 |
|------|-----------|----------------|
| 基礎層 | `ui_core` | LVGL 任務執行器、`UIManager`、主題 token／樣式、flash 資源載入器 |
| 元件層 | `ui_components` | 可重複使用的元件：圓形選單、清單選單、面板、虛擬按鈕、自訂鍵盤 |
| 畫面層 | `common_screens`、`activity_monitoring` | 與傳輸方式無關的畫面（啟動畫面、輸入、訊息方塊、掃描、設定選擇器） |
| CNC 韌體 UI | `cnc_shared`、`fluidnc_module`、`grbl_module`、`grblhal_module` | 機台專用畫面：主畫面、點動、狀態、GC 狀態、檔案、探測、換刀 |

在 CNC pendant UI 旁邊還有另外兩個 UI 建置版本，由 CMake 選擇：

| 建置版本 | 資料夾 | 狀態 |
|---|---|---|
| **Small UI 層級**（`UI_TIER=SMALL` → `ESP3D_UI_SMALL`） | `main/display/small_ui/`（`ESP3DSmallUi`） | 適用於小尺寸螢幕（1.47" 172×320）的基本、獨立唯讀儀表板。不使用 pendant UI 的任何內容：自有 LVGL 任務，僅使用內建的 LVGL 字型與符號（不使用 `ui_resources`）。由板上的 page 按鈕切換頁面：(1) 遠端連線圖示（WiFi STA / AP / USB / BT）、網路狀態、IP、工作或更新進度弧；(2) SD 卡狀態與 SSID。`cmake/sanity_check.cmake` 只接受 `SMALL`（或未設定），並要求 `TFT_UI_SERVICE=ON` |
| **3D 印表機 UI**（`TARGET_FW_MARLIN` / `REPETIER` / `SMOOTHIEWARE`） | `main/display/3dprinter/` | 基礎建設：主畫面、設定畫面表頭與巨集管理員；其他資料夾僅放 `dummy.c` 佔位檔 |

---

## 架構

### 模組總覽

```mermaid
graph TD
    subgraph UI_Framework_and_Screens["UI_Framework_&_Screens (main/display/)"]
        direction TB
        CORE["ui_core\nesp3d_x_ui / UIManager\n主題系統 / 資源"]
        COMP["ui_components\nCircularMenu / ListMenu\nPanel / VirtualButtons\nCustomKeyboard"]
        COMMON["common_screens\nSplash / Input / MessageBox\nNetworkScan / SettingsPickers\nConnectionStatus / Update"]
        ACT["activity_monitoring\n畫面逾時 / 背光漸變"]
        SHARED["cnc_shared\nMain / Jog / Status / GcState\nSettings / Macros\nFirmwareStatus / CriticalAlert"]

        subgraph Firmware_Modules["韌體專用模組"]
            FLUID["fluidnc_module\nConnectionStatus\nChangeTool / Files / Probe"]
            GRBL["grbl_module\nConnectionStatus\nChangeTool / Files / Probe\n畫面路由"]
            GRBLHAL["grblhal_module\nConnectionStatus\nChangeTool / Files / Probe\n畫面路由"]
        end

        CORE --> COMP
        CORE --> COMMON
        COMP --> COMMON
        COMP --> SHARED
        COMMON --> SHARED
        ACT --> SHARED
        SHARED --> Firmware_Modules
    end

    subgraph Platform["核心平台與基礎設施"]
        VALS["ESP3DValues\n（可觀察系統）"]
        SETS["ESP3DSettings (NVS)"]
        TRANS["ESP3DTranslationService"]
        LOG["esp3d_log"]
    end

    subgraph Hardware["BSP / 硬體驅動程式"]
        BSP["board_init.c\nlvgl_flush_cb / increase_lvgl_tick"]
        BL["disp_backlight"]
        PART["ui_resources 分割區\n（flash、XIP）"]
    end

    subgraph CNC["CNC 韌體整合"]
        GH["esp3dGcodeHandler\n（依韌體目標而定）"]
    end

    CORE -->|讀取／寫入| SETS
    CORE -->|通知方向| VALS
    CORE -->|語言變更時重新啟動| TRANS
    CORE -->|spi_flash_mmap| PART
    CORE -->|綁定 Core 1 任務| BSP
    ACT -->|backlight_set| BL
    ACT -->|訂閱 server_status| VALS
    SHARED -->|訂閱可觀察值| VALS
    Firmware_Modules -->|sendGcode| GH
    GH -->|更新可觀察值| VALS
```

### LVGL 任務生命週期

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (Core 1)
    participant UM   as UIManager
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>Task: xTaskCreatePinnedToCore(Core 1)
    Task->>UM: ui_manager.initialize()
    UM->>UM: esp3d_resources_init() → spi_flash_mmap
    UM->>UM: esp3d_sound.reloadDefinitions()（蜂鳴器音效建立）
    UM->>UM: loadThemeNames
    UM->>UM: esp3dXValues.initialize()
    UM->>UM: esp3dTranslationService.begin()
    UM->>UM: criticalAlert::begin()（CNC 目標）
    UM->>UM: loadStateFromSettings / applyTheme / initializeStyles
    Task->>LVGL: create_application() → splash_screen::create()
    loop 每個 LVGL 計時週期
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

### 主題與樣式管線

```mermaid
flowchart LR
    PART["ui_resources 分割區\nblob：主題 0..3\n104 位元組 token + 名稱"]
    FALLBACK["esp3d_theme_palettes.h\n編譯時內建的預設值"]
    TOKENS["ThemeTokens\n26 個語意化 RGBA token\n（背景、文字、強調色、光暈、\n指示器群組）"]
    STYLES["ThemeStyles\n約 40 個 lv_style_t 物件\napply* API"]
    WIDGETS["LVGL 元件\n（所有畫面與元件）"]

    PART -->|"esp3d_resources_get_blob()"| TOKENS
    FALLBACK -->|"分割區不存在或已過期"| TOKENS
    TOKENS -->|"initializeStyles()"| STYLES
    STYLES -->|"applyButtonDefaultStyle()\napplyListNodeStyle()\napplyCircularMenuStyle()\n…"| WIDGETS
```

### 畫面導覽（CNC 共用流程）

```mermaid
stateDiagram-v2
    [*] --> Splash
    Splash --> Main : 已建立連線或逾時
    Main --> Jog : 功能表區塊 → 移動
    Main --> Status : 功能表區塊 → 狀態
    Main --> Settings : 功能表區塊 → 設定
    Main --> FirmwareStatus : 功能表區塊 → 主控台
    Settings --> SettingsList : 子設定
    Settings --> Information : 關於
    Status --> GcState : 檢視 3、解析器狀態
    GcState --> Status : 返回
    SettingsList --> RangeEditor : 手輪靈敏度
    RangeEditor --> SettingsList : 設定／返回
    Status --> ChangeTool : 要求換刀（M6）（韌體事件）
    Jog --> ChangeTool : 使用者導覽
    ChangeTool --> Probe : 選用的刀具測針
    Probe --> ChangeTool : 傳回結果
    Status --> Files : 檔案功能表
    Files --> Status : 已啟動任務
    Files --> MessageBox : 確認／刪除
    MessageBox --> Files : 返回
    Settings --> ConnectionStatus : 傳輸資訊
    Settings --> WiFiScan : 連線至 WiFi
    Settings --> ServerScan : 連線至 TCP 伺服器
    Settings --> BtScan : 連線至藍牙主機
    Settings --> Baudrate : 鮑率選擇
    Settings --> Language : 語言選擇器
    Settings --> ScreenTimeout : 逾時選擇器
    Settings --> Polling : 輪詢間隔選擇器
    Settings --> OutputSelection : 傳輸方式選擇器
    Jog --> Input : 編輯步進／進給速率
    Status --> Input : 編輯覆寫設定
    Input --> Jog
    Input --> Status
```

**critical alert**（`main/display/cnc/components/critical_alert.cpp`）不是一個導覽目標：它訂閱 `critical_alert` 值，當 UI 外部觸發的情況需要使用者介入時（輸入溢位、Recover 動作），它会在目前作用的畫面上方開啟一個訊息方塊。

### 工作單位（英吋／毫米）

兩個共用的標頭檔承載了多個畫面所使用的單位邏輯：

- `main/display/esp3d_unit_sections.h` — 點動步進／進給速率清單中，每個工作單位各有一組區段（`mm;0.01;0.1;1;10;in;0.001;0.01;0.1;1`）；由 G20 / G21 選擇該區段，永遠不會進行任何換算。
- `main/display/cnc/screens/position_unit.h` — 位置旁邊的 `mm` / `in` 標籤遵循**回報單位**（`$13` / `report_inches`），而非 G20 / G21；位置按鈕上作用中的 WCS 徽章也是如此。

詳細說明：[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)、[inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

### 元件階層

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        +handleEncoderEvent(lv_event_t*)
        +setDebounceThreshold(int64_t)
        #processEncoderStep(dir, step, total)*
    }
    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +updateOrientation(orientation)
        +updateThemeColor()
        +enableEncoderFor(index)
        +prepareForDestruction()
    }
    class ListMenuComponent {
        +move_up() / move_down()
        +updateItemList(items, count)
        +setEncoderInterceptCallback(cb)
        +prepareForDestruction()
    }
    class PanelComponent {
        +addItem(obj, values) int32_t
        +setFocusedItem(id)
        +enableEncoderFor(mode)
        +activateItem(id)
        +prepareForDestruction()
    }
    class VirtualButtonsComponent {
        +update_button(idx, icon, enabled)
        +simulate_click(idx)
        +updateOrientation(orientation)
        +attachSwitchEmulation(obj, n)$
        +prepareForDestruction()
    }
    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig) lv_obj_t*
        +set_type(obj, KeyboardType)
        +finalize_numeric_input(obj, allowLeadingZeros)
    }
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## 核心元件文件

| 子模組 | 路徑 | 關鍵檔案 | 文件 |
|-----------|------|-----------|---------------|
| **ui_core** — LVGL 任務、UIManager、主題、資源 | `main/display/` | `esp3d_x_ui.h/cpp`、`esp3d_ui.h/cpp`、`esp3d_resources.cpp`、`esp3d_snapshot.h`、`esp3d_translations_id_map.h` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)、[`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)、[`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)、[`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| **ui_components** — 可重複使用的元件 | `main/display/components/` | `circular_menu_component.h`、`list_menu_component.h`、`panel_component.h`、`virtual_buttons_component.h`、`custom_keyboard_component.h/cpp` | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)、[`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **common_screens** — 與傳輸方式無關的畫面 | `main/display/screens/` | `generic_screen.h`、`circular_menu_screen.h`、`list_menu_screen.h`、`input_screen.*`、`message_box_screen.*`、`splash_screen.*`、`wifi_scan_screen.*`、`connection_status_screen.*`、`range_editor_screen.*` | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)、[`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| **activity_monitoring** — 畫面逾時／背光 | `main/display/activity_monitoring.cpp` | `activity_monitoring.cpp/.h` | `components/esp3d_activity_manager/` |
| **cnc_shared** — 共用的 CNC 畫面 | `main/display/cnc/screens/` | `main_screen.cpp`、`jog_screen.cpp`、`status_screen.cpp`、`settings_screen.cpp`、`macros_screen.cpp`、`macro_manager.h/cpp`、`firmware_status_screen.cpp`、`information_screen.cpp`、`gc_state_screen.cpp`、`position_unit.h`；`components/critical_alert.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **fluidnc_module** — FluidNC 專用 UI | `main/display/cnc/fluidnc/` | `connection_status.h`、`change_tool_screen.cpp`、`files_screen.cpp`、`probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grbl_module** — grbl 專用 UI | `main/display/cnc/grbl/` | `esp3d_screen_type.cpp`、`connection_status.h`、`change_tool_screen.cpp`、`files_screen.cpp`、`probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| **grblhal_module** — grblHAL 專用 UI | `main/display/cnc/grblhal/` | `esp3d_screen_type.cpp`、`connection_status.h`、`change_tool_screen.cpp`、`files_screen.cpp`、`probe_screen.cpp` | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |

### 相關文件

| 主題 | 文件 |
|-------|---------|
| 畫面架構、`GenericScreen` 基底類別、註冊模式 | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 以計時器為基礎的安全畫面切換寫法 | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 輸入系統（編碼器、按鈕、開關、電位器） | [`docs/architecture/Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| 顯示驅動程式架構（SPI / RGB / I80、方向換算） | [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
| `ui_resources` 分割區的二進位格式、`generate_resources.py`、SD 更新 | [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| 26 個語意化色彩語彙、各主題的 RGBA 值、設計慣例 | [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| `ThemeStyles` 架構、`apply*` 目錄、各畫面樣式清單 | [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| 新增／修改圖示與字型、SD 卡更新流程 | [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) |
| FluidNC / grblHAL 各畫面 UX 流程 | [`docs/ux_flows/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/) |
| UI 音效（語意化的 `ESP3DSoundEvent` API、`ESP3D_SELECTION_BEEP` …） | [`docs/architecture/sound_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md) |
| 編碼器點動（jog）、手輪靈敏度設定 | [`docs/architecture/handwheel_jog.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md) |
| UI 分級策略（SMALL / MEDIUM / BIG；1.47" 儀表板） | [`docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md) |
| 記憶體限制（堆積區、碎片、WiFi 與 BT 之比較） | [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |

---

## 關鍵限制

| 規則 | 原因 |
|------|--------|
| 所有 `lv_obj_*` / `lv_style_*` 呼叫都必須位於 `_lock_acquire` / `_lock_release` 之間，或在 LVGL 的事件／計時器回呼中執行 | LVGL 在 Core 1 上嚴格為單執行緒 |
| 絕不可在事件回呼中銷毀 LVGL 物件 | 請使用 `lv_timer_create()` 建立的清理計時器——請參見 `screen_transitions_flow.md` |
| `initializeStyles()` / `resetStyles()` 只能在 LVGL 任務中，或在该任務啟動之前呼叫 | `lv_style_*` API 非執行緒安全 |
| 絕不可對透過 `apply*Style()` 設定樣式的元件呼叫 `lv_obj_remove_style_all()` | 樣式為共用物件；全部移除會使它們脫離共用池 |
| 在 `esp3d_resources_write_blob()` 之後，mmap 檢視即已失效 | 更新服務必須在 blob 寫入成功後立即重新啟動 |
| 顯示相關程式碼中所有 `calloc`/`malloc` 都必須檢查；失敗時記錄總剩餘空間與最大可用區塊 | 在藍牙模式下堆積區可能降至約 10 KB；配置失敗若未被察覺會導致系統當機 |
