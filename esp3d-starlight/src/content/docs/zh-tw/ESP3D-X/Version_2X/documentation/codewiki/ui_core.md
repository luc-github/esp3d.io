---
title: "ui_core — UI 框架核心"
---

# ui_core — UI 框架核心

## 簡介

`ui_core` 是 ESP3D TFT 顯示系統的基礎層。它為每一項 UI 層級的狀態提供集中管理：LVGL 任務生命週期、螢幕與元件註冊表、主題系統（色彩權杖 + LVGL 樣式）、顯示方向、語言選擇、UI 鎖定，以及快閃分割區資源載入。

`ui_components`、`common_screens` 與 `cnc_shared` 中所有的螢幕、可重複使用元件，以及 CNC 韌體 UI 模組，都建立在 `ui_core` 之上。它僅在 **Core 1** 上執行——也就是擁有 LVGL 的唯一執行緒——並且是 UI 其餘部分所使用的 `lv_style_t` 物件的唯一有效來源。

**來源檔案：**

| 檔案 | 角色 |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | LVGL FreeRTOS 任務執行器（`ESP3DXUi`） |
| `main/display/esp3d_ui.h/.cpp` | 集中式狀態管理員 + 樣式註冊表（`UIManager`） |
| `main/display/esp3d_resources.cpp` | 分割區 mmap、影像／字型／blob 載入器 |
| `main/display/esp3d_snapshot.h` | 螢幕擷取狀態（`snapshot_state_t`） |
| `main/display/esp3d_translations_id_map.h` | 數字檔案 ID ↔ `ESP3DLabel` 列舉查詢 |
| `main/display/esp3d_screen_transition.h` | `ESP3D_TRANSITION_START` / 計時器主體巨集（含例外處理保護） |
| `main/display/esp3d_unit_sections.h` | 依工作單位分段的點動步進／進給速率清單（`mm` / `in` 區段） |

小型 UI 層（`main/display/small_ui/`）**不**使用 `ui_core`：它有自己獨立的 LVGL 任務，且沒有 `UIManager`、主題或 `ui_resources`。3D 印表機 UI 的基礎建設（`main/display/3dprinter/`）與 CNC UI 一樣，建立在 `ui_core` 之上。請參閱 [UI_Framework_&_Screens](UI_Framework_and_Screens.md)。

---

## 架構總覽

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nLVGL 任務執行器"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\n狀態 + 樣式註冊表"]
        RES["資源系統\nesp3d_resources.cpp\n分割區 mmap + 字型載入器"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["翻譯 ID 對照表\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["核心平台"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / 硬體驅動程式"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["ui_resources 分割區\n(快閃子類型 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / 韌體模組"]
    end

    XSYS -->|"固定於核心 1\ncreate_application()"| BSP
    XSYS -->|管理生命週期| RENDER
    XSYS -->|驅動每個 tick| UM
    UM -->|讀取/寫入| NVS
    UM -->|方向通知| VALS
    UM -->|語言變更時重新啟動| TID
    UM -->|apply* 樣式 API| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

關於 `ESP3DSettings`、`ESP3DValues` 與 `esp3d_log` 的詳細內容，請參閱 [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)。關於 BSP 與 `RenderingClient` 的詳細內容，請參閱 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md)。

---

## 元件詳細說明

### 1. `ESP3DXUi` — LVGL 任務執行器

**檔案：** `esp3d_x_ui.h`、`esp3d_x_ui.cpp`  
**全域實體：** `esp3dXui`

`ESP3DXUi` 擁有在**核心 1**上驅動 LVGL 的 FreeRTOS 任務（`tft_ui_task`）。UI 中沒有任何部分在此任務的內容之外執行。

#### 生命週期

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task（核心 1）
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop 每個 LVGL tick（min_delay..100 ms）
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**任務設定常數：**

| 常數 | 用途 |
|----------|---------|
| `LVGL_TASK_CORE` | 綁定的 CPU 核心（一律為核心 1） |
| `LVGL_TASK_PRIORITY` | FreeRTOS 優先權 |
| `LVGL_TASK_STACK_SIZE` | 堆疊大小（位元組） |
| `LVGL_TICK_PERIOD_MS` | 計時器處理函式呼叫之間的最小延遲 |

#### 開機同步號誌

| 方法 | 觸發時機 | 使用處 |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | 在 `create_application()` 之後第一次 `lv_timer_handler()` 執行完畢時 | 開機程序 — 螢幕開始顯示後，即可安全地執行啟動畫面之後的動作 |
| `waitUpdateCompletionRendered(ms)` | 在 `updateScreen::isCompletionHandled()` 回傳 true 之後 | 開機程序 — 重新啟動前，等待更新結果畫面可見 |

> ⚠️ **LVGL 鎖規則：**每個 `lv_obj_*` / `lv_style_*` 呼叫都必須發生在 `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)` 之內，或從 LVGL 事件／計時器回呼內部呼叫（該回呼本來就在任務內執行）。違反這點會在單執行緒的 LVGL 算繪器上造成競態條件。

---

### 2. `UIManager` — 集中式狀態管理員

**檔案：** `esp3d_ui.h`、`esp3d_ui.cpp`  
**全域實體：** `ui_manager`

`UIManager` 是單例（singleton），所有螢幕與元件都透過它來處理 UI 狀態。它擁有主題設定（token + 樣式）、作用中的螢幕／元件註冊表，以及所有持續性的 UI 設定。

```mermaid
classDiagram
    class UIManager {
        -user_lock_: bool
        -system_lock_: bool
        -hide_lock_: bool
        -current_orientation_: Orientation
        -current_theme_: Theme
        -current_language_: string
        -theme_: ThemeConfig
        -active_screens_: unordered_map
        -active_components_: unordered_map
        -screens_mutex_: mutex
        -components_mutex_: mutex
        +initialize() bool
        +cleanup()
        +getLockState() bool
        +userSetLockState(bool, save) bool
        +systemSetLockState(bool) bool
        +setHideLock(bool, save) bool
        +setOrientation(Orientation, save) bool
        +rotateCW() bool
        +rotateCCW() bool
        +setTheme(Theme, save) bool
        +nextTheme() bool
        +previousTheme() bool
        +setLanguage(string, save) bool
        +registerScreen(type, obj) bool
        +unregisterScreen(type) bool
        +getScreen(type) lv_obj_t
        +getActiveScreen() ESP3DScreenType
        +registerComponent(screen, component, ptr) bool
        +unregisterComponent(screen, component) bool
        +getComponent(screen, component) void
        +initializeStyles() bool
        +resetStyles()
        +applyButtonDefaultStyle(obj, radius)
        +applyListNodeStyle(obj, selected)
    }
    class ThemeConfig {
        +tokens: ThemeTokens
        +styles: ThemeStyles
    }
    class ThemeTokens {
        +bg_main: uint32_t
        +bg_panel: uint32_t
        +bg_overlay: uint32_t
        +bg_disabled: uint32_t
        +text_primary: uint32_t
        +text_secondary: uint32_t
        +text_disabled: uint32_t
        +icon_idle: uint32_t
        +border_idle: uint32_t
        +border_focus: uint32_t
        +accent_select: uint32_t
        +accent_active: uint32_t
        +accent_alert: uint32_t
        +accent_action: uint32_t
        +glow_select: uint32_t
        +glow_active: uint32_t
        +glow_alert: uint32_t
        +glow_action: uint32_t
        +text_on_select: uint32_t
        +text_on_active: uint32_t
        +text_on_alert: uint32_t
        +text_on_action: uint32_t
        +indicator_success: uint32_t
        +indicator_info: uint32_t
        +indicator_error: uint32_t
        +indicator_warning: uint32_t
    }
    class ThemeStyles {
        +screen_background: lv_style_t
        +screen_container: lv_style_t
        +button_default: lv_style_t
        +button_selected: lv_style_t
        +button_disabled: lv_style_t
        +label_small: lv_style_t
        +label_medium: lv_style_t
        +label_big: lv_style_t
        +container_transparent: lv_style_t
        +container_framed: lv_style_t
        +list_node: lv_style_t
        +list_node_selected: lv_style_t
        +circular_menu_styles: lv_style_t
        +panel_item_styles: lv_style_t
        +axis_button_styles: lv_style_t
        +progress_bar_styles: lv_style_t
        +textarea_input: lv_style_t
        +initialized: bool
    }
    UIManager --> ThemeConfig
    ThemeConfig --> ThemeTokens
    ThemeConfig --> ThemeStyles
```

#### 2.1 初始化順序

```mermaid
flowchart TD
    A([初始化]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n（蜂鳴器建置）"]
    C2 --> D[loadThemeNames 從分割區二進位區塊載入]
    D --> E{esp3dXValues\n已初始化？}
    E -- 否 --> F[esp3dXValues.initialize]
    E -- 是 --> G
    F --> G{翻譯服務\n已啟動？}
    G -- 否 --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n（CNC 目標）"]
    G -- 是 --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["讀取 hide_lock → user_lock\n讀取方向\n讀取主題 → applyTheme\n讀取語言"]
    J --> K[同步方向至 ESP3DValues]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 鎖定狀態（雙來源）

當 `user_lock_` 或 `system_lock_` 其中之一為 true 時，UI 即視為**已鎖定**。每個來源都是獨立的：

| 來源 | 設定函式 | 是否保存 | 受 `hide_lock_` 影響 |
|--------|--------|-----------|------------------------|
| `user_lock_` | `userSetLockState()` | 是（NVS） | 是 — 當設定 `hide_lock_` 時強制為 false |
| `system_lock_` | `systemSetLockState()` | 否（僅執行期） | 否 |
| `hide_lock_` | `setHideLock()` | 是（NVS） | — 啟用時強制 `user_lock_ = false` |

> **`ESP3D_NO_CONNECTION_LOCK_FEATURE` 建置版本：**`systemSetLockState()` 為空操作。系統鎖定永遠不會生效 — 在 CNC 未連接時進行 UI 測試時相當有用。

#### 2.3 螢幕與元件註冊表

同一時間只能有**一個**螢幕處於啟用狀態。所有元件類型都是**全域唯一**的（所有螢幕中每種類型只有一個實體）。

```mermaid
flowchart LR
    S1[Screen 建立 lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[Component 建立 struct] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["若為空，則傳回 ESP3DScreenType::none"]
    MAP_C -->|getComponent| C2[傳回型別化的指標給呼叫端]
    MAP_S -->|銷毀時執行 unregisterScreen| S3[項目已刪除]
    MAP_C -->|銷毀時 unregisterComponent| C3[項目已刪除]
```

兩種地圖都使用 `std::mutex`（各自獨立的 `screens_mutex_` 與 `components_mutex_`），以確保任何任務都能執行執行緒安全的存取。Component 鍵值為字串 `"screenType_componentType"`。

`registerScreen(type, screen, destructor)` 也會儲存該畫面本身的清理函式（它在開啟另一個畫面時所傳入的靜態 `prepareForDestruction()`；選填，`nullptr` 表示未知）。`getActiveScreenDestructor()` 會回傳該函式，讓畫面流程之外的程式碼——例如關鍵警報——能在目前顯示的畫面之上開啟一個畫面，方式與作用中的畫面完全相同（[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中的 Pattern 3）。

**全域轉場訊號** — 當排定轉場時會呼叫 `beginScreenTransition()`（`ESP3D_TRANSITION_START`、Pattern 3 的 `create()`、韌體狀態 component）；下一個畫面的 `registerScreen()` 會將其清除。`isScreenTransitionPending()` 是畫面之外的程式碼得知作用中畫面正被取代的唯一方式（各畫面的旗標為檔案區域內部）。此訊號在 2 秒後視為過期（`ESP3D_SCREEN_TRANSITION_STALE_MS`，轉場失敗），因此永不會永久封鎖。僅限 LVGL 執行緒。

**例外防護** — 轉場計時器主體（`esp3d_screen_transition.h`）將 `create_screen_func()` 包在 `try` / `catch` 之中：畫面與元件的建構子可能拋出例外（`std::runtime_error`、`std::bad_alloc`），而 LVGL 計時器回呼中未被捕捉的例外會呼叫 `std::terminate`（開發板重置）。失敗時會記錄日誌並退回主畫面。

#### 2.4 方向

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

角度會儲存到 NVS，並同步至 `ESP3DValues`（索引 `orientation`），讓畫面能透過可觀察系統回應旋轉事件。關於 `ESP3DValues` 如何通知觀察者，請參見 [values.md](values.md)。

#### 2.5 語言

`setLanguage(code)` 會將語言區域字串儲存到 NVS，並依序呼叫 `esp3dTranslationService.end()` 與 `esp3dTranslationService.begin()`，重新載入 `.lng` 二進位檔。關於完整的翻譯流程與二進位格式，請參見 [translations.md](translations.md)。

---

### 3. 主題系統

#### 3.1 ThemeTokens — 語意色彩語彙

26 個 RGBA 語彙儲存於 DRAM（共 104 位元組，格式 `0xRRGGBBAA`）。最低位元組為 LVGL 的不透明度：

| 群組 | 語彙 | 典型用途 |
|-------|--------|-------------|
| **背景** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | 畫面填滿、面板、半透明覆層、停用的控制項 |
| **文字** | `text_primary`, `text_secondary`, `text_disabled` | 數值、標籤、深色背景上的提示 |
| **圖示** | `icon_idle` | 靜止狀態下圓形／虛擬選單圖示的重新上色 |
| **邊框** | `border_idle`, `border_focus` | 閒置邊框；編碼器／觸控聚焦環 |
| **強調色填滿** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | 已選取、執行中、錯誤、返回／復原狀態 |
| **光暈** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | 模擬霓虹光暈的 LVGL `outline`（對應強調色較深的色調） |
| **強調色上的文字** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | 繪製在各種強調色背景上的文字／圖示 |
| **狀態指示器** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | 連線圓點、深色背景上的狀態標籤 |

**語彙存取輔助函式**（inline、零開銷）：

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

關於各主題的 token 值、token 命名慣例與設計理由的權威說明，請參考 [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)。

#### 3.2 調色盤儲存與備援

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["ui_resources 分割區\nblobs：主題 0..3\n104 位元組權杖 + 24 位元組名稱"]
        FALLBACK["esp3d_theme_palettes.h\n（編譯內建的預設值）\n400 位元組 .rodata"]
    end
    subgraph DRAM ["DRAM - 104 位元組"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "分割區不存在，或此主題沒有 blob" --> TOK
```

`applyTheme()` 會先嘗試從分割區 blob 載入 token。若無法取得（舊分割區、分割區不存在、項目損毀），它會靜默地退回使用編譯時內建的調色盤——系統仍能完全正常運作。載入之後會使用 BT.601 亮度進行對比檢查並記錄，以標示前景／背景區分不足的情形。

#### 3.3 主題名稱

每個分割區調色盤 blob 都可以在 104 位元組的顏色區塊之後，附加一個選用的 24 位元組顯示名稱。`loadThemeNames()` 會在 `initialize()` 時讀取一次。若不存在，`getThemeName()` 會回傳 `"Theme 1"` … `"Theme 4"`。

#### 3.4 SD 卡主題更新

```mermaid
sequenceDiagram
    participant UPD  as 更新服務
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as ui_resources 分割區

    UPD->>UI: 在 ESP3DUpdateType::theme_colors 上呼叫
    UI->>PART: 讀取目前的調色盤二進位資料 → 基準值
    UI->>SD: 透過 ESP3DConfigFile 解析 [theme1]..[theme4] 區段
    note right of SD: '鍵值：bg_main=0xRRGGBB、accent_select=...\nname=My Theme（選填）'
    loop 每個看到的區段
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: 回傳已寫入的數量（0 = 失敗）
    UPD->>UPD: 重新開機（寫入後 mmap 檢視已過期）
```

INI 值可以是 `0xRRGGBB`（6 位十六進位數字，alpha 會自動補上 `0xFF`）或 `0xRRGGBBAA`（8 位數字，明確指定 alpha）。只寫部分區段或省略某些鍵都是合法的 — 缺少鍵時會保留目前分割區的值。完整的 ini 結構請參閱 [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) 與 `esp3dtheme.ini.example` 預設檔案。

#### 3.5 ThemeStyles — LVGL 樣式註冊中心

`initializeStyles()` 會根據目前生效的 `ThemeTokens`，在 DRAM 中配置約 40 個 `lv_style_t` 結構。所有螢幕與元件**必須**使用 `UIManager` 的 `apply*Style()` 方法，而不是直接呼叫 `lv_style_init()`。這樣可以確保只需呼叫一次 `setTheme()`，就能以原子方式重新整理所有樣式：

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[將主題索引儲存至 NVS]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[從分割區 blob 載入 ThemeTokens 或使用備援]
    LOAD --> RST{styles.initialized?}
    RST -- 是 --> RESET["resetStyles - lv_style_reset() 全部約 40 個樣式"]
    RST -- 否 --> INIT
    RESET --> INIT["initializeStyles - lv_style_init() 全部使用新的 tokens"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**樣式類別與其 `apply*` API：**

| 類別 | 主要方法 |
|----------|-------------|
| 螢幕 | `applyScreenBackgroundStyle`、`applyScreenContainerStyle`、`applyRotaryContainerStyle`、`applyFramedContainerStyle` |
| 按鈕 | `applyButtonDefaultStyle(obj, radius)`、`applyButtonSelectedStyle(obj, state)`、`applyButtonDisabledStyle(obj)` |
| 標籤 | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| 容器 | `applyTransparentContainerStyle`、`applyFramedContainerStyle` |
| 狀態指示器 | `applyStatusIndicatorStyle`、`applyStatusClickableAreaStyle`、`applyStatusPressCircleStyle` |
| 圓形選單 | `applyCircularMenuContainerStyle`、`applyCircularMenuOuterCircleStyle`、`applyCircularMenuInnerCircleStyle`、`applyCircularMenuCenterRingStyle`、`applyCircularMenuCenterLabelStyle`、`applyCircularMenuOuterArcStyle`、`applyCircularMenuInnerArcStyle`、`applyCircularMenuClickZoneStyle`、`applyCircularMenuHandleStyle` |
| 面板項目 | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| 清單選單 | `applyListContainerStyle`、`applyListHeaderStyle`、`applyListNodeStyle(obj, selected)`、`tagListNodeStatusColor`、`tagListNodeNonSelectable` |
| 點動／探測 | `applyAxisButtonStyle(obj, active)`、`applyPinLabelStyle(obj, inverted)`、`applyProgressBarStyle`、`applyPotentiometerBarStyle` |
| 狀態螢幕 | `applySpindleButtonStyle(obj, active)`、`applyPinIndicatorStyle(obj, active)`、`applyJobProgressBarStyle` |
| 探測螢幕 | `applyParamButtonStyle(obj, focused)` |
| 範圍編輯器 | `applyRangeArcStyle(obj)`（弧形軌跡、數值指示器、旋鈕） |
| 通用／模態 | `applyTitleSectionStyle`、`applyMessageListStyle`、`applyContentBoxStyle`、`applyTextareaInputStyle`、`applyTextareaCursorStyle`、`applySpinnerStyle`、`applyMessageBoxStyle` |

> **樣式共用規則：**樣式為共用的物件 — **請勿**對已套用樣式的元件呼叫 `lv_obj_remove_style_all()`。請使用 `lv_obj_remove_style(obj, &style, part)` 移除特定樣式，同時讓其他樣式保持不變。

如需各螢幕完整的樣式清單、視覺檢查清單與設計決策，請參見 [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。

#### 3.6 `applyListNodeStyle` — 特殊的傳遞邏輯

`applyListNodeStyle()` 處理一個 LVGL 繼承上的邊界情況：類別樣式會阻擋 token 透過子標籤向下繼承。此方法直接在子標籤物件上設定 `text_on_active`（已選取節點）或 `text_primary`（未選取）。有兩個 LVGL 使用者旗標控制單一節點的行為：

| 旗標 | 意義 |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | 節點使用狀態顏色（例如指示器）— 跳過文字重新著色 |
| `LV_OBJ_FLAG_USER_2` | 節點不可選取 — 跳過選取樣式 |

#### 3.7 UI 聲音與操作期間的聲音狀態

`esp3d_ui.h` 將 UI 聲音巨集對應至聲音模組（`main/modules/buzzer/`，請參見 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)）的語意事件；音調本身由聲音模組定義（編譯時的預設值，可從 `ui_resources` / `/esp3dsound.ini` 覆寫），而非在 UI 中定義：

| 巨集 | 事件 |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

若未啟用 `ESP3D_BUZZER_FEATURE`，這些巨集即為空。`ESP3D_TICK_BEEP` 已不存在。

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` 會呼叫 `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()`，以便在靜默操作期間抑制聲音。計數器（`mute_count`）可支援巢狀呼叫；當其回到 0 時，會恢復先前儲存的啟用狀態：

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. 資源系統 — `esp3d_resources.cpp`

資源系統會將整個 `ui_resources` 燒錄分割區對應到記憶體，並在開機時將圖片、字型與二進位資料塊解析為可供 LVGL 使用的描述子。完整的二進位格式規格、分割區表格設定與建置流程整合，請參見 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

#### 4.1 分割區二進位版面配置

```
Offset 0
┌───────────────────────────────────────────┐
│  PartitionHeader  (24 bytes)              │
│  magic="ESP3", variant_key[12],           │
│  num_images, num_fonts, data_section_off  │
├───────────────────────────────────────────┤
│  ImageDirEntry[num_images]  (20 B each)   │
│  id, cf, w, h, stride,                    │
│  data_offset, data_size                   │
├───────────────────────────────────────────┤
│  FontDirEntry[num_fonts]  (16 B each)     │
│  id, data_offset, data_size, slot_size    │
│  (theme palette blobs share this space)   │
├───────────────────────────────────────────┤  ← data_section_offset
│  DATA SECTION                             │
│  ├─ Image pixel data  (XIP read)         │
│  ├─ Font blobs (header+bitmaps, XIP)     │
│  └─ Theme palette blobs (104 B + name)   │
└───────────────────────────────────────────┘
```

`variant_key`（12 位元組，以 null 補齊的 ASCII）必須與 `RESOURCES_VARIANT` 編譯期常數相符。若不相符，系統會記錄日誌，且所有資源會維持在編譯時嵌入的備援值 —— 系統仍可正常運作。

#### 4.2 圖片解析

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid、cf、w、h、stride\ndata_offset、data_size"]
    MAP["靜態 ID→lv_image_dsc_t* 對映表\n由 ESP3D_IMAGES_LIST 巨集建立"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → flash XIP 指標"]
    FALL["g_fallback_img_dsc\n編譯內建 L8 灰階\n24×24 或 32×32"]
    DIR -->|id 查詢| MAP
    MAP -->|符合| DSC
    MAP -->|無符合| FALL
```

所有影像描述子預設為 `g_fallback_img_dsc`（依解析度匹配的 L8 灰階佔位圖，於編譯時期由 `RESOURCES_ICON_SIZE` 選定）。在分割區目錄中找到的影像會就地覆寫預設描述子。

#### 4.3 字型載入 — XIP + 影子（Shadow）模式

字型圖形點陣圖保留在 flash 中（透過 XIP 快取讀取 — 零 DRAM 複製）。只有小型的指標解析結構會常駐在 DRAM：

```mermaid
flowchart LR
    subgraph Flash["Flash（XIP）"]
        BLOB["字型 blob\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM（約 150-250 bytes/字型）"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nkern 聯集（配對或類別）\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\noffset 修正，不複製像素"| SHADOW
    SHADOW -->|dsc 指標| LV["lv_font_t\nget_glyph_dsc → flash\nget_glyph_bitmap → flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` 是针对中等字型（medium font）的 5 個 cmap 範圍所調整的值。`load_font()` 在建構任何指標之前，會先將每個表格偏移量與 `font_size` 進行驗證 — 即使 magic 有效的損壞 blob 也會被拒絕，而不是在算繪時造成越界的 flash 讀取。

兩個 `static_assert` 防護檢查用於驗證版面配置假設：
- `LV_FONT_FMT_TXT_LARGE == 0` — cmap/kern 二進位版面配置所需
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` — 圖形描述子陣列步長（stride）所需

#### 4.4 Blob 存取（主題調色盤）

主題調色盤 blob 儲存在 `FontDirEntry` 槽位中，與字型共用相同的目錄與 ID 命名空間。`esp3d_resources_get_blob(id, &size)` 會直接回傳指向 mmapped 分割區的 const 指標 — 只要分割區仍處於對應狀態，且沒有任何 `esp3d_resources_write_blob()` 呼叫使其失效，該指標即為有效。

#### 4.5 備援策略

| 資源 | 分割區無法使用時的備援 |
|----------|----------------------------------------|
| 目錄中沒有影像 | `g_fallback_img_dsc` — 建置解析度的 L8 灰階佔位圖 |
| 目錄中沒有字型 | `lv_font_montserrat_14`（內建於 LVGL） |
| 缺少主題調色盤 blob | `THEME_PALETTES[]` 編譯進 FLASH 的預設值（400 位元組 `.rodata`） |
| 分割區不存在或變體錯誤 | 所有影像／字型維持在備援狀態；系統仍可正常運作 |

#### 4.6 SD 補丁機制

可以透過將檔案放在 SD 卡的 `/esp3dres/` 目錄中，套用具體的資源覆寫，而無需重新燒錄整個韌體：

```mermaid
sequenceDiagram
    participant UPD  as 更新服務
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as ui_resources 分割區

    UPD->>PATCH: 呼叫 ESP3DUpdateType::resource_patches 時
    PATCH->>SD: opendir /esp3dres
    loop 每個 *.bin（影像）或 *.fnt（字型）
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: 重新讀取分割區目錄
        PATCH->>PART: 驗證 id／尺寸／槽位大小
        PATCH->>PART: 透過 patch_write_to_partition() 進行扇區 R-M-E-W
        PATCH->>SD: 重新命名為 *.ok（成功）或 *.bad（失敗）
    end
    PATCH-->>UPD: 回傳已套用的數量
```

- `*.bin` 映像檔補丁：必須符合現有目錄項目中的 `cf`、`w`、`h`、`stride` 與 `data_size`。
- `*.fnt` 字型補丁：資料區塊必須能放入 `slot_size` 之內（補齊的槽位可容納較小的替代字型）。目錄中的 `data_size` 欄位會在資料寫入完成後，透過獨立的一次磁區寫入以原子方式更新。
- 若在資料寫入與重新命名之間發生斷電，檔案會維持未重新命名的狀態；補丁在下一次開機時可安全地重新套用。

完整的 SD 卡更新流程請參見 [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

### 5. 快照系統 — `esp3d_snapshot.h`

啟用 `ESP3D_SNAPSHOT_FEATURE` 時，`snapshot_state_t` 會跨多次 BSP 緩衝輸出回呼追蹤即時的螢幕擷取：

| 欄位 | 型別 | 用途 |
|-------|------|---------|
| `file` | `FILE*` | 開啟的輸出檔案，接收原始像素列 |
| `error` | `volatile bool` | 寫入失敗時由緩衝輸出回呼設立的錯誤旗標 |
| `expected_pixels` | `uint32_t` | 用於判斷完成的整帧總像素數 |
| `captured_pixels` | `volatile uint32_t` | 每次緩衝輸出呼叫時遞增的計數器 |
| `mutex` | `SemaphoreHandle_t` | 將對狀態結構的並行存取序列化 |
| `initialized` | `volatile bool` | 防止緩衝輸出鉤子存取未初始化的狀態 |
| `ongoing` | `volatile bool` | 擷取進行中的旗標；防護 BSP 緩衝輸出鉤子路徑 |

全域實體 `g_snapshot` 宣告於 `esp3d_snapshot.h`，並由 BSP 緩衝輸出回呼與 `main/core/esp3d_lvgl.cpp` 中的 `esp3d_snapshot_deinit()` 共同使用。

---

### 6. 翻譯 ID 對應表 — `esp3d_translations_id_map.h`

提供 `.lng` 二進位封包中所使用的數字檔案 ID，與整個 UI 原始碼中使用的強型別 `ESP3DLabel` 列舉之間的雙向查詢。

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

此表格儲存在 `.rodata`（快閃記憶體）中，以避免 DRAM 壓力。未知的檔案 ID 會回傳 `ESP3DLabel::unknown_index`；未知的標籤則回傳 `UINT16_MAX`。

完整的 `.lng` 二進位格式與 `ESP3DTranslationService` 處理流程請參見 [translations.md](translations.md)。

---

## 資料流程圖

### 完整初始化流程

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n（固定綁定於 Core 1）"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\nui_resources 分割區"]
    IMG["解析圖片\n→ lv_image_dsc_t[]"]
    FONT["載入字型\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["保留字型目錄\n以供 get_blob() 使用"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → 方向/主題/語言/鎖定"]
    APPLY["applyTheme()\n分割區 blob 或備援 → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["啟動畫面\nlv_timer_handler() 第一幀"]
    SEM["notifyFirstFrameRendered()"]

    MAIN --> XUI --> TASK
    TASK --> CA --> UM_INIT
    UM_INIT --> RES_INIT --> MMAP --> IMG & FONT & BLOB
    UM_INIT --> THEME_N
    UM_INIT --> VALS
    UM_INIT --> TRANS
    UM_INIT --> SETT --> APPLY --> STYLES
    CA --> SPLASH --> SEM
```

### 主題變更流程

```mermaid
sequenceDiagram
    participant SCR as 設定畫面
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as ui_resources 分割區
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob 存在
        PAR_X-->>UM: ThemeTokens（104 B）＋可選名稱
    else 分割區不存在或沒有 blob
        UM->>UM: 使用編譯內建的 THEME_PALETTES[2] 備援方案
    end
    UM->>UM: 記錄對比合理性檢查（BT.601 亮度）
    UM->>UM: resetStyles() - lv_style_reset 約 40 個樣式
    UM->>UM: initializeStyles() - 以新的 token 進行 lv_style_init
    UM->>LV: lv_obj_invalidate(active_screen)
```

### 資源 SD 修補流程

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + 像素"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"驗證\nid / dims / slot_size"}
    VALID -- 成功 --> RMEW["磁區 R-M-E-W\n寫入分割區"]
    RMEW --> REN_OK["重新命名 → icon_home.ok"]
    VALID -- 失敗 --> REN_BAD["重新命名 → icon_home.bad"]
```

---

## 與其他模組的整合

| 模組 | 關係 |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` 透過 `esp3dXsettings` 讀寫 NVS；在方向變更時通知 `ESP3DValues`；全程使用 `esp3d_log` 巨集 |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` 啟動 `RenderingClient`；BSP 的 `lvgl_flush_cb` / `increase_lvgl_tick` 由各開發板的 `board_init.c` 提供 |
| [values.md](values.md) | 在 LVGL tick 迴圈中呼叫 `esp3dXValues.handle()`，以便在不需要輪詢的情況下，將可觀察的數值變更傳遞給 UI 小工具 |
| [translations.md](translations.md) | `UIManager::setLanguage()` 會重新啟動 `ESP3DTranslationService`；`ESP3DTranslationIdMap` 將 `.lng` 套件中的數字 ID 對應到所有 UI 原始碼中使用的 `ESP3DLabel` 列舉值 |

---

## 關鍵限制

| 規則 | 理由 |
|------|-----------|
| 所有 `lv_obj_*` / `lv_style_*` 呼叫都必須位於 `_lock_acquire` / `_lock_release` 之內，或位於 LVGL 事件／計時器回呼中 | LVGL 在 Core 1 上是嚴格的單執行緒 |
| 絕不要在事件回呼中銷毀 LVGL 物件 | 使用 `lv_timer_create()` 建立清理計時器 — 請參見 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` 只能從 LVGL 任務中呼叫，或在其啟動之前呼叫 | `lv_style_*` API 不是執行緒安全的 |
| 絕不要在透過 `apply*Style()` 設定樣式的小工具上呼叫 `lv_obj_remove_style_all()` | 樣式是共用的物件；全部移除會將其從共用池中剝離，影響所有使用相同樣式的其他小工具 |
| `esp3d_resources_init()` 具冪等性 — 可安全地多次呼叫 | 由 `g_img_base != nullptr` 檢查把關 |
| 在 `esp3d_resources_write_blob()` 之後，mmap 檢視會失效 | 更新服務必須在成功寫入後立即重新啟動 |
| 資源與主題更新路徑中的所有 `calloc`／`malloc` 都必須檢查 | 系統在受限的堆積上運作（BT 模式下可用記憶體低至 10 KB）；任何配置失敗都必須記錄下來，並附上總可用量與最大區塊 |
| 必須成立 `LV_FONT_FMT_TXT_LARGE == 0` | `load_font()` 所假設的字型 blob 二進位配置需要此條件；於建置時透過 `static_assert` 驗證 |

---

## 相關文件

| 文件 | 內容 |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 螢幕基底型別、`GenericScreen` / `CircularMenuScreen` / `ListMenuScreen` 的繼承與註冊模式 |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 以計時器為基礎的安全螢幕切換模式；用於安全銷毀物件的清理計時器慣用法 |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分割區二進位格式（位元組對應）、`esp3d_resources.h` 完整 API、`generate_resources.py`、SD 卡更新機制 |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | 權威的 26 個 token 參考；各主題的 RGBA 值；設計慣例 |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles` 架構；完整的 `apply*` 目錄；各螢幕的樣式清單與視覺檢查核對表 |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 如何新增／修改圖示與字型；重新產生 `ui_resources.bin`；SD 卡更新與無電腦工作流程 |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log` / `esp3d_log_d` 巨集，以及 `esp3d_system_message_hook_log_errors()` 所使用的 hook 註冊 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積碎片化指引；為何 `largest_free_block` 比總可用堆積更重要 |


## 設計文件（儲存庫）

- [Lvgl 重新整理最佳化指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
