---
title: "模態對話框畫面"
---

# 模態對話框畫面

## 總覽

`modal_dialog_screens` 模組為 Pibot CNC Pendant 韌體 UI 提供了兩種全螢幕模態對話框實作：
用於互動式鍵盤文字與數字輸入的**輸入畫面**，以及用於資訊、確認與錯誤對話框的**訊息方塊畫面**。
兩種畫面都遵循 `GenericScreen` 與 `UIManager` 所建立的相同架構模式，並設計為可在 Core 1 上
LVGL 的單執行緒繪製迴圈中安全共存。

這兩個元件在整個應用程式中都被使用 — 從 CNC 專屬畫面（jog、巨集、設定）到系統層級流程
（Wi-Fi 密碼、BT PIN、韌體更新確認）。它們絕不會由應用程式程式碼直接實例化；
而是由專屬的便利函式與結構化資料物件（`InputScreenData` / `MessageBoxScreenData`）
作為公開 API。

---

## 架構

```mermaid
graph TD
    subgraph modal_dialog_screens["modal_dialog_screens 模組"]
        IS["inputScreen 命名空間\n(input_screen.h/cpp)"]
        MB["messageBoxScreen 命名空間\n(message_box_screen.h/cpp)"]
    end

    GS["GenericScreen\n(generic_screen.h)"]
    UIM["UIManager\n(esp3d_ui.h)"]
    VBC["VirtualButtonsComponent\n(virtual_buttons_component.h)"]
    CKC["customKeyboard\n(custom_keyboard_component.h)"]
    LVGL["LVGL (lv_*)"]

    IS --> GS
    MB --> GS
    GS --> VBC
    GS --> LVGL
    IS --> CKC
    IS --> UIM
    MB --> UIM
    VBC --> LVGL
    CKC --> LVGL
```

兩個命名空間（`inputScreen`、`messageBoxScreen`）都建立在 `GenericScreen` 之上，後者提供
基本的 LVGL 螢幕物件、內容容器，以及沿著底部的 `VirtualButtonsComponent` 列。`inputScreen`
另外會在容器內實例化一個 `customKeyboard` 元件。`UIManager` 則用於螢幕註冊、解除註冊、
配合主題的樣式設定，以及方向管理。

---

## 元件關係

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +prepareForDestruction()
        +isValid() bool
    }

    class KeyboardConfig {
        +lv_obj_t* parent
        +lv_obj_t* textarea
        +KeyboardType initial_type
        +on_ok_cb_t on_ok
        +on_cancel_cb_t on_cancel
        +bool allow_leading_zeros
    }

    class InputScreenData {
        +const char* title
        +const char* default_value
        +const char* unit
        +KeyboardType keyboard_type
        +float min_value
        +float max_value
        +uint8_t decimal_places
        +uint8_t max_length
        +bool allow_leading_zeros
        +bool allow_empty
        +on_ok_callback()
        +on_cancel_callback()
        +prepare_current_screen_destruction()
        +ESP3DScreenType return_screen
    }

    class MessageBoxScreenData {
        +MessageBoxType type
        +const char* title
        +const char* content
        +ESP3DScreenType return_screen
        +on_ok_callback()
        +on_yes_callback()
        +on_no_callback()
        +on_action_callback()
        +on_middle_callback()
        +on_screen_created_callback()
        +prepare_current_screen_destruction()
        +action_button_icon
        +middle_button_icon
    }

    GenericScreen *-- VirtualButtonsComponent
    InputScreenData ..> GenericScreen : 建立
    InputScreenData ..> KeyboardConfig : 使用
    MessageBoxScreenData ..> GenericScreen : 建立
```

---

## 輸入畫面（`inputScreen`）

### 用途

`inputScreen` 會呈現一個全螢幕的輸入對話框，內含標題、單行文字輸入框與虛擬鍵盤。它支援數字、英數字以及分號分隔清單的輸入，並可設定範圍與小數位數的驗證。它是所有畫面中唯一用來向使用者收集文字或數值的機制。

### 鍵盤類型

| `KeyboardType` enum | 說明 | 按鍵組合 |
|---|---|---|
| `Numeric` | 標準數字輸入 | `0–9`、`.`（選填）、`-`（選填）、退格鍵 |
| `Alphanumeric` | 完整字母＋符號鍵盤 | A–Z、0–9、符號、分頁 |
| `NumericListFloat` | 分號分隔的浮點數清單 | `0–9`、`.`、`;`、退格鍵 |
| `NumericListInt` | 分號分隔的整數清單 | `0–9`、`;`、退格鍵 |

對於 `Numeric` 鍵盤，其版面配置會在執行階段進一步縮減：

- 若 `decimal_places == 0` → 小數點鍵隱藏 → 僅能輸入整數。
- 若 `min_value >= 0` → 負號鍵隱藏 → 僅能輸入正數。
- 若 `allow_leading_zeros == true` → 進入 PIN 模式；前導零會被保留，且會略過 `LV_EVENT_VALUE_CHANGED` 正規化處理常式。

### 公開 API

```cpp
namespace inputScreen {

// Full configuration-driven entry point
void create(const InputScreenData& data);

// Convenience wrappers
void show_numeric_input(ESP3DScreenType return_to,
                        const char* title,
                        const char* default_value,
                        const char* unit,
                        void (*on_ok)(const char*, void*),
                        float min_value = 0.0f,
                        float max_value = FLT_MAX,
                        uint8_t decimal_places = 0,
                        void* user_data = nullptr,
                        void (*prepare_cleanup)(void) = nullptr);

void show_text_input(ESP3DScreenType return_to,
                     const char* title,
                     const char* default_value,
                     void (*on_ok)(const char*, void*),
                     uint8_t max_length = 32,
                     void* user_data = nullptr,
                     bool allow_empty = false,
                     void (*prepare_cleanup)(void) = nullptr);

void show_pin_input(ESP3DScreenType return_to,
                    const char* title,
                    const char* default_value,
                    void (*on_ok)(const char*, void*),
                    uint8_t pin_length = 4,
                    void* user_data = nullptr,
                    bool allow_empty = false,
                    void (*prepare_cleanup)(void) = nullptr);

} // namespace inputScreen
```

**`InputScreenData` 預設值** — `min_value = 0.0f`、`max_value = FLT_MAX`、`decimal_places = 0`、
`max_length = 32`、`allow_leading_zeros = false`、`allow_empty = false`、`unit_sections = false`。

### 單位分段（a14）

對於清單鍵盤（`NumericListFloat`、`NumericListInt`），一個儲存值可以為每個單位各存放一份清單，`"mm;…;in;…"`（[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)，解析於 `esp3d_unit_sections.h`）：

| 欄位 | 用途 |
|---|---|
| `unit_sections` | 啟用此模式；`default_value` 可存放 `mm;…;in;…`；此時會忽略 `unit` |
| `unit_inch` | 先顯示的分段（`true` = in） |
| `unit_mm` / `unit_in` | 編輯各分段時標題中顯示的單位（預設為 `mm` / `in`） |

- 建立時 `parseUnitSections()` 會拆分該值；舊的未標記清單會套用到兩種單位，並在先顯示的分段中編輯。
- 鍵盤會取得 mm/in 切換鍵（`customKeyboard::enable_unit_toggle()`，請參見 [ui_components.md](ui_components.md)）。`on_unit_toggle()` 會將已編輯的文字保留在其分段中，顯示另一個分段，並更新標題 `"<title> (<unit>)"`（`apply_title_text()`）。
- 按下 OK 時，`finalize_unit_sections()` 會將每個非空分段驗證為數值清單，用 `composeUnitSections()` 重新組合成清單，然後檢查是否為空以及 `max_length`；`on_ok` 會收到完整的 `mm;…;in;…` 字串。字串操作會以 `try` / `catch` 保護。

### 驗證邏輯

```mermaid
flowchart TD
    A([OK 按鈕已放開]) --> US{unit_sections?}
    US -- 是 --> USF[finalize_unit_sections\n驗證每個區段，重新組合]
    USF -- 有效 --> OK
    USF -- 無效 --> ERR
    US -- 否 --> B{數值類型？}
    B -- 是 --> C[finalize_numeric_input\n正規化邊界情況]
    B -- 否 --> D
    C --> D[update_input_buffer 從 textarea]
    D --> E{PIN 模式？\nallow_leading_zeros}
    E -- 是 --> F{length == 0?}
    F -- allow_empty=true --> OK([呼叫 on_ok 回呼])
    F -- 否 --> G{length > max_length?}
    G -- 否 --> OK
    G -- 是 --> ERR([錯誤嗶聲\n不轉換])
    E -- 否 --> H{length == 0?}
    H -- allow_empty=true --> OK
    H -- 否 --> I{KeyboardType？}
    I -- NumericListFloat --> J[驗證分號清單\n浮點值 > 0]
    I -- NumericListInt --> K[驗證分號清單\n整數值 > 0]
    I -- Numeric --> L[strtof 解析\n範圍檢查\n小數位數檢查]
    I -- Alphanumeric --> M[僅長度檢查]
    J & K & L & M --> N{custom_validator？}
    N -- 是 --> O[呼叫 custom_validator\n可寫入副本]
    O -- false --> ERR
    O -- true --> OK
    N -- 否 --> OK
```

### 版面配置結構

```
┌─────────────────────────────────┐
│         Title (+ unit)          │  medium font, top-center
│  ┌───────────────────────────┐  │
│  │ Textarea (default_value)  │  │  big font for numeric, medium for text/list
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │                           │  │
│  │   Custom Keyboard         │  │  customKeyboard component
│  │   (type-dependent layout) │  │
│  │                           │  │
│  └───────────────────────────┘  │
│   [OK]         [ ]      [Back]  │  VirtualButtonsComponent
└─────────────────────────────────┘
```

---

## 訊息方塊畫面（`messageBoxScreen`）

### 用途

`messageBoxScreen` 會呈現一個全螢幕的覆蓋層，包含具型別的標題列、文字內容區域，
以及最多三個動作按鈕。共支援四種對話方塊類型，每一種都有各自的色彩編碼
與按鈕版面配置。

### 對話方塊類型

| `MessageBoxType` | 標題列顏色 | 按鈕版面配置 | 典型用途 |
|---|---|---|---|
| `Information` | `accent_active`（藍色） | 置中：OK | 通知、狀態訊息 |
| `Confirmation` | `accent_select`（加深） | 左：Yes、右：No | 破壞性動作的防護 |
| `Error` | `accent_alert`（紅色）＋發光外框 | 置中：OK | 失敗情況 |
| `InformationWithAction` | `accent_active`＋發光外框 | 左：Action、中：Middle（選填）、右：OK | 換刀、檔案操作 |

當 `return_screen == ESP3DScreenType::none` 時，按鈕會被完全隱藏——這使得
畫面可以顯示無法關閉的進度／狀態訊息方塊。

### 公開 API

```cpp
namespace messageBoxScreen {

// Full configuration-driven entry point
void create(const MessageBoxScreenData& data);

// Convenience wrappers
void show_information(ESP3DScreenType return_to, const char* title, const char* content,
                      void (*callback)(void*) = nullptr, void* user_data = nullptr,
                      void (*prepare_cleanup)(void) = nullptr);

void show_confirmation(ESP3DScreenType return_to, const char* title, const char* content,
                       void (*on_yes)(void*), void (*on_no)(void*) = nullptr,
                       void* user_data = nullptr,
                       void (*prepare_cleanup)(void) = nullptr);

void show_error(ESP3DScreenType return_to, const char* title, const char* content,
                void (*callback)(void*) = nullptr, void* user_data = nullptr,
                void (*prepare_cleanup)(void) = nullptr);

} // namespace messageBoxScreen
```

### 版面配置結構

```
┌──────────────────────────────────┐
│  ╔═══════════ Title ════════════╗ │  accent-coloured title bar (type-dependent)
│  ╚═════════════════════════════╝ │
│                                  │
│                                  │
│          Content text            │  wrapping label, centred, medium font
│                                  │
│                                  │
│  [Action]   [Middle]    [OK]     │  VirtualButtonsComponent (layout varies by type)
└──────────────────────────────────┘
```

---

## 共用生命週期模式

兩個畫面都實作了相同的、以計時器為基礎的生命週期，以確保 LVGL 物件能被安全地管理。
由於 LVGL 是單執行緒的，任何 LVGL 物件都不得在事件回呼（event callback）內部被銷毀；
所有狀態轉換都必須透過計時器延後處理。

`inputScreen::create()` 與 `messageBoxScreen::create()` 都會呼叫 `ui_manager.beginScreenTransition()`（a14）：
呼叫端畫面會透過延後的計時器被取代，而全域訊號則會要求畫面流程之外的程式碼（緊急警示）等待。
訊息方塊會以 `registerScreen(message_box, screen, prepareForDestruction)` 進行註冊。
緊急警示本身會在任何畫面上開啟一個訊息方塊，並使用目前作用中畫面所註冊的解構子
（[firmware_status.md](firmware_status.md#critical-alert-criticalalert)）。

### 建立計時器鏈（含呼叫端清理）

當模態對話框是從一個必須先銷毀自身的既有畫面開啟時，會執行一套兩階段的計時器鏈：

```mermaid
sequenceDiagram
    participant Caller as 呼叫端畫面
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL 計時器佇列

    Caller->>IS: create(data)，並設定 prepare_current_screen_destruction
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: 先離開 LVGL 回呼上下文
    LVGL->>IS: caller_cleanup_timer_cb 觸發
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: creation_timer_cb 觸發
    IS->>IS: create_now()－建立 LVGL 物件，並向 UIManager 註冊
```

當不需要呼叫端清理時，會直接呼叫 `create_now()`，不使用任何計時器。

共用字串（`shared_title`、`shared_placeholder`、`shared_unit`）會在計時器觸發之前先填入，
以便從堆疊配置的呼叫端內容所傳入的 `const char*` 指標，能在延遲期間保持有效。

### 關閉計時器鏈

當使用者按下 OK、Yes、No、Action 或 Cancel 時，會執行以下序列：

```mermaid
sequenceDiagram
    participant BTN as 按鈕放開回呼
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL 計時器佇列
    participant NS as 下一畫面

    BTN->>IS: on_ok_release / on_yes_release / on_action_release / 等
    IS->>IS: 呼叫使用者回呼（on_ok_callback、on_yes_callback…）
    IS->>LVGL: cleanup_timer_cb（0ms）－守衛：is_prepared_for_destruction_
    LVGL->>IS: cleanup_timer_cb 觸發
    IS->>IS: prepareForDestruction()－銷毀鍵盤、清除緩衝區
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: transition_timer_cb 觸發
    IS->>NS: createScreen(return_screen)
    Note over NS: 載入新畫面，LVGL 刪除舊畫面
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen，刪除 GenericScreen 實體
```

**防護標記**（Guard flags）可防止重複執行：`is_prepared_for_destruction_` 會封鎖任何第二次按鈕
按下，而 `cleanup_executed_` 則透過 `ESP3D_PREPARE_DESTRUCTION_GUARD` 巨集防止 `prepareForDestruction()` 執行兩次。

### 狀態變數（各命名空間內，static）

| 變數 | 用途 |
|---|---|
| `transition_timer` | 延遲的畫面切換計時器 |
| `cleanup_timer` | 在轉場前觸發 `prepareForDestruction` |
| `caller_cleanup_timer` | 延遲呼叫端畫面的銷毀（0 ms） |
| `creation_timer` | 在呼叫端清理後延遲執行 `create_now()` |
| `is_prepared_for_destruction_` | 防止重複清理／過晚的按鈕按下 |
| `cleanup_executed_` | 確保 `prepareForDestruction` 的冪等性 |
| `next_screen_target` | 在計時器延遲期間儲存目標畫面類型 |
| `shared_title`、`shared_placeholder`、`shared_unit` | 讓字串資料在計時器間隔期間保持有效 |

---

## 資料流

```mermaid
flowchart LR
    subgraph Caller["呼叫端畫面（例如 settings_list_screen）"]
        C1["建立 InputScreenData /\nMessageBoxScreenData"]
        C2["設定 prepare_current_screen_destruction"]
    end

    subgraph Modal["模態對話框畫面"]
        M1["create()"]
        M2["將資料儲存於 current_data\n將字串複製到 shared_*"]
        M3["計時器鏈 → create_now()"]
        M4["建立 LVGL 版面配置\n向 UIManager 註冊"]
        M5["使用者輸入 / 按鈕按下"]
        M6["驗證 / 執行回呼"]
        M7["計時器鏈 → createScreen(return_screen)"]
    end

    subgraph Target["返回畫面"]
        T1["已呼叫 createScreen()\n已載入 LVGL 畫面"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

---

## LVGL 安全限制

下列規則在兩個畫面中全面實施，並與專案的
[LVGL 限制](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md)保持一致：

| 規則 | 實作方式 |
|---|---|
| 絕不在事件回呼中銷毀 LVGL 物件 | 所有銷毀動作皆透過 `lv_timer_create` 延後執行 |
| 更新 UI 前先偵測變更 | 所有按鈕處理常式皆有 `is_prepared_for_destruction_` 閘門 |
| LVGL 任務中不得阻塞 | 所有計時器皆為 0 ms 或 `ESP3D_TRANSITION_SCREEN_DELAY_MS` — 不作阻塞式等待 |
| 熱路徑中不作動態配置 | 輸入緩衝區使用 `std::string`；鍵盤每個畫面只建立一次 |
| 防護 `std::string` 的配置 | 在 `validate_input()` 自訂驗證器路徑中捕捉 `std::bad_alloc` |
| 共用的字串儲存 | `shared_title`、`shared_placeholder`、`shared_unit` 在計時器間隔中仍有效，不會產生懸空指標 |
| 使用前先檢查 `lv_obj_is_valid()` | 在每次呼叫 LVGL 之前，套用於 `textarea`、`keyboard`、`container` |

---

## 整合點

### 呼叫端（消費者）

兩個畫面都會從廣泛的各種應用畫面中被呼叫。關於使用情境，請參考下列模組
文件：

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — 整體畫面階層，以及模態
  對話框如何融入導覽流程。
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — 轉場計時器模式與
  `createScreen()` 分派。
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — 實體編碼器與按鈕事件如何被導向
  關閉這些畫面的虛擬按鈕。

主要呼叫端如下：

| 畫面 | 使用 `inputScreen` | 使用 `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | Wi-Fi SSID／密碼、BT PIN、伺服器位址／連接埠、jog 進給速率、步進值 | 重設確認、忘記 Wi-Fi／BT |
| `macros_screen` | 巨集描述編輯 | 確認執行／全部清除／刪除 |
| `jog_screen` | 自訂步進值編輯 | — |
| `status_screen` | 進給／主軸倍率值 | — |
| `files_screen`（所有韌體版本） | 檔案重新命名 | 確認刪除、確認啟動工作 |
| `scan_bt_screen` | BT PIN 輸入 | — |
| `wifi_scan_screen` | Wi-Fi 密碼輸入 | — |
| `change_tool_screen`（所有韌體版本） | 刀具偏移量測值 | 忽略／量測選擇 |

### 相依性

| 相依項目 | 角色 |
|---|---|
| `GenericScreen`（[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)） | 基礎畫面、容器、`VirtualButtonsComponent` 工廠 |
| `UIManager`（[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)） | 樣式套用、畫面註冊、方向角度 |
| `customKeyboard` | 按鍵輸入、OK／Cancel 事件、PIN 模式 |
| `ESP3DScreenType` | 識別已註冊畫面供 `UIManager` 使用的列舉 |
| `esp3d_log` / `esp3d_log_e` | 診斷輸出（詳細／錯誤層級） |
| LVGL `lv_timer_*` | 延後執行，以確保物件生命週期安全 |

---

## 使用範例

### 數值輸入 — 整數、僅限正數

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::settings_list,   // return screen
    "Jog feedrate",                   // title
    current_feedrate.c_str(),         // default value
    "mm/min",                         // unit
    [](const char* value, void* ud) { // OK callback
        saveFeedrate(value);
    },
    1.0f,      // min_value
    10000.0f,  // max_value
    0,         // decimal_places → integer mode
    nullptr,   // user_data
    prepareForDestruction  // caller cleanup
);
```

### 數值輸入 — 帶小數點的浮點數

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::jog,
    "Step size",
    "0.1",
    "mm",
    onStepSaved,
    0.001f, 100.0f,
    3,       // 3 decimal places
    user_data,
    prepareForDestruction
);
```

### PIN 輸入 — 可留空（清除 PIN）

```cpp
inputScreen::show_pin_input(
    ESP3DScreenType::settings_list,
    translationService.translate(ESP3DLabel::bt_pin),
    current_pin.c_str(),
    onPinSaved,
    4,      // pin_length
    nullptr,
    true,   // allow_empty → clearing the PIN means no authentication
    prepareForDestruction
);
```

### 確認對話框

```cpp
messageBoxScreen::show_confirmation(
    ESP3DScreenType::macros,
    translationService.translate(ESP3DLabel::clear_all),
    translationService.translate(ESP3DLabel::clear_all_confirm),
    onConfirmClearAll,   // on_yes
    nullptr,             // on_no (just returns)
    nullptr,
    prepareForDestruction
);
```

### 錯誤對話框——僅可確認

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### 具行動資訊 — 換刀

```cpp
MessageBoxScreenData data(
    "Tool Change",                    // title
    message.c_str(),                  // content
    ESP3DScreenType::none,            // return_screen=none → no auto-dismiss
    onProbeButtonClick,               // action button (left)
    nullptr,                          // middle button (unused)
    onIgnoreButtonClick,              // OK button (right)
    user_data,
    prepareForDestruction,
    &probe_b,                         // action button icon
    nullptr,                          // middle button icon
    onScreenCreatedCallback,          // called after LVGL layout is built
    user_data
);
messageBoxScreen::create(data);
```

---

## 相關文件

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 完整的 UI 畫面階層、`GenericScreen`、
  `UIManager`、`VirtualButtonsComponent`。
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 以計時器為基礎的轉場模式
  （`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY` 巨集）。
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — 硬體按鈕／編碼器／觸控輸入路由至虛擬
  按鈕的方式。
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`、`applyLabelStyle`、
  `applyTextareaInputStyle`、色彩 token。
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — 訊息方塊標題列所使用的
  `accent_active`、`accent_alert`、`accent_select`、`accent_action` token 值。
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — 哪些 SKU 提供哪些輸入／對話方塊流程。
