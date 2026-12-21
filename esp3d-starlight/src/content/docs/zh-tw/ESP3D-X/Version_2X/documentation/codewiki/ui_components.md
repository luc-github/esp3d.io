---
title: "UI 元件模組"
---

# UI 元件模組

## 簡介

`ui_components` 模組（`main/display/components/`）提供可重複使用、獨立自主的 LVGL 小工具建構區塊，驅動 Pibot CNC Pendant 韌體中的每一個螢幕。此模組不是針對每個螢幕重複實作導覽與輸入邏輯，而是將六種不同的元件類型集中在一致的生命週期與編碼器處理契約之下。

**主要使用方：**[`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)、`cnc_shared` 螢幕（點動、狀態、巨集、設定），以及韌體專屬螢幕（FluidNC、grbl、grblHAL）。  
**主要相依：**[`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)（`UIManager`、`ThemeStyles`、主題語彙）、Core Platform（FreeRTOS、LVGL），以及 [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)（硬體編碼器／按鈕事件）。

> ⚠️ **LVGL 執行緒限制：**所有元件方法都必須從 Core 1（LVGL 任務）呼叫。唯一的例外是 `RotaryBaseComponent::handleEncoderEvent()`，它使用 FreeRTOS 互斥鎖安全地彙整來自 ISR 的編碼器步進，再派發至 LVGL 任務上處理。

---

## 架構總覽

```mermaid
graph TD
    subgraph ui_components["ui_components (main/display/components/)"]
        RBC["RotaryBaseComponent\n（抽象基底類別）"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n（命名空間）"]

        RBC -->|繼承| CMC
        RBC -->|繼承| LMC
        RBC -->|繼承| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n（ui_manager 全域）"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["輸入系統（BSP）"]
        ENC["硬體編碼器\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["硬體按鈕\nLV_EVENT_KEY"]
        SWT["硬體開關\nLV_EVENT_SWITCH_*"]
        POT["電位器\nADC 數值"]
    end

    subgraph screens["螢幕圖層"]
        CS["通用畫面"]
        CNC["CNC 專用畫面"]
    end

    CMC --> UM
    LMC --> UM
    PC  --> UM
    VBC --> UM
    CKC --> TS

    ENC --> RBC
    BTN --> VBC
    SWT --> VBC
    POT --> VBC

    CS  --> CMC
    CS  --> LMC
    CS  --> PC
    CS  --> VBC
    CS  --> CKC
    CNC --> CMC
    CNC --> LMC
    CNC --> PC
    CNC --> VBC
```

---

## 元件階層

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        -lv_obj_t* parent_
        -ESP3DScreenType screen_id_
        -SemaphoreHandle_t mutex_
        -int32_t accumulated_steps_
        -int64_t last_event_time_
        -int64_t debounce_threshold_
        +handleEncoderEvent(lv_event_t*) void
        +setDebounceThreshold(int64_t) void
        +setAccumulationLimits(int32_t, int32_t) void
        #processEncoderStep(int32_t, int32_t, int32_t)* void
        #onEncoderProcessingStart(int32_t, int32_t) void
        #onEncoderProcessingEnd(int32_t, int32_t) void
    }

    class CircularMenuComponent {
        -CircularMenuData data_
        -int32_t orientation_
        -uint8_t encoder_enabled_index_
        -MenuMemory[] menu_memories_$
        +CircularMenuComponent(lv_obj_t*, ESP3DScreenType, circular_menu_conf_t&, int32_t)
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +simulate_click(int32_t) void
        +releaseSection(int32_t) void
        +get_current_section() int32_t
        +enableEncoderFor(uint8_t) void
        +update_section_icon(int32_t, lv_image_dsc_t*) void
        +updateSectionTranslatableText(int32_t, ESP3DLabel) void
        +updateTranslations() void
        +countEnabledSections() uint32_t
        +getVisualIndex(int32_t) int32_t
        +showMenu() void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class ListMenuComponent {
        -lv_obj_t* list_container_
        -lv_obj_t* main_container_
        -const void* item_list_
        -uint32_t item_count_
        -int32_t selected_index_
        -list_node_t* head_
        -list_node_t* tail_
        -uint32_t visible_lines_
        +move_to_index(int32_t) void
        +move_up() void
        +move_down() void
        +get_selected_index() int32_t
        +updateItemList(const void*, uint32_t, uint32_t) bool
        +refresh_visible_items() void
        +refresh_single_item(int32_t) void
        +forceFooterDisplay(bool) void
        +setFooterActionZoneEnabled(bool, uint32_t) void
        +setEncoderInterceptCallback(cb, void*) void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class PanelComponent {
        -PanelItem[] items_
        -int32_t focused_item_id_
        -uint8_t encoder_mode_
        -panel_callback_t global_callback_
        +addItem(lv_obj_t*, vector~string~, bool) int32_t
        +removeItem(int32_t) bool
        +disableItem(int32_t, bool) bool
        +setFocusedItem(int32_t) bool
        +getFocusedItem() int32_t
        +getCurrentValue(int32_t) string
        +updateItemText(int32_t, string) bool
        +enableEncoderFor(uint8_t) void
        +activateItem(int32_t) bool
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class VirtualButtonsComponent {
        -lv_obj_t* buttons_[BUTTONS_NB]
        -lv_obj_t* icons_[BUTTONS_NB]
        -virtual_button_conf_t configs_[BUTTONS_NB]
        -int32_t orientation_
        +update_button(int32_t, lv_image_dsc_t*, bool) void
        +show_button(int32_t, bool) void
        +simulate_click(int32_t) void
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +attachSwitchEmulation(lv_obj_t*, uint32_t, bool)$ void
        +emitEncoderStep(int32_t)$ void
        +resetEncoderSteps()$ bool
        +getSwitchPosition()$ uint32_t
        +getPotValue()$ uint32_t
        +prepareForDestruction() void
    }

    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig&) lv_obj_t*
        +set_type(lv_obj_t*, KeyboardType) void
        +set_textarea(lv_obj_t*, lv_obj_t*) void
        +get_type(lv_obj_t*) KeyboardType
        +destroy(lv_obj_t*) void
        +finalize_numeric_input(lv_obj_t*, bool) void
    }

    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## 元件

### 1. RotaryBaseComponent

**檔案：** `main/display/components/rotary_base_component.h`

這是所有編碼器驅動元件建構於其上的抽象基礎。它使用 FreeRTOS 互斥鎖安全地處理 ISR 至 LVGL 任務的邊界，以可設定的去彈跳（debouncing）累積快速的編碼器脈衝，並透過純虛函式 `processEncoderStep()` 以受控制的方式分批派送。

**主要職責：**
- 執行緒安全的步驟累積，來源為編碼器 ISR 事件（`handleEncoderEvent`）
- 去彈跳過濾（門檻值可設定，預設值已針對手持控制器硬體調校）
- 批次派送：呼叫 `onEncoderProcessingStart` → 每一步呼叫 `processEncoderStep` → `onEncoderProcessingEnd`
- 儲存 `screen_id_`，讓衍生類別可以保存各螢幕的狀態

**衍生類別的設計契約：**

| 方法 | 必要 | 用途 |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **是** | 處理一個編碼器脈衝 |
| `onEncoderProcessingStart(direction, total_steps)` | 否 | 批次前的介面準備（例如抑制動畫） |
| `onEncoderProcessingEnd(direction, total_steps)` | 否 | 批次後的收尾作業（例如保存狀態） |

**編碼器事件派送流程：**

```mermaid
sequenceDiagram
    participant ISR as 編碼器 ISR（核心 0）
    participant RBC as RotaryBaseComponent
    participant Derived as 派生元件
    participant LVGL as LVGL（核心 1）

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: 取得互斥鎖
    RBC->>RBC: 累計步數（含去抖動）
    RBC->>RBC: 釋放互斥鎖
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop 針對每一累計步數
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: 更新 UI 物件
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

---

### 2. CircularMenuComponent

**檔案：** `main/display/components/circular_menu_component.h`

在圓形畫布上繪製的放射狀分區選單。各分區沿圓環平均分布；高亮的弧線與中心標籤指出目前選取的項目。同時支援硬體編碼器導覽，以及——當未設定 `ESP3D_HARDWARE_ENCODER_FEATURE` 時——供僅支援觸控的開發板使用的角度拖曳把手。

**設定巨集：**

| 巨集 | 說明 |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | 使用 `ESP3DLabel` 翻譯的分區 |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | 使用原始字串標籤的分區 |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | 可翻譯分區，可自訂顏色與顏色模式 |
| `RAW_TEXT_CUSTOM_SECTION(...)` | 原始文字分區，可自訂顏色與顏色模式 |

**主要型別：**

```c
// Single section descriptor
typedef struct {
    UIItemType       type;                // Image | Hidden
    const void      *img_path;            // lv_image_dsc_t pointer
    TextType         text_type;           // Translatable | Raw
    ESP3DLabel       translatable_label;
    std::string      raw_text;
    void (*on_press)(int32_t section_id);
    void (*on_release)(int32_t section_id, uint32_t duration_ms);
    bool             isLockable;
    uint32_t         color;               // RGB
    MenuColorType    color_mode;          // Theme | CustomDarker
    bool             enabled;             // v2.1: runtime enable/disable
} circular_menu_section_conf_t;
```

**區塊啟用／停用（v2.1）：** `enabled` 欄位會將區塊從視覺版面配置中隱藏，但不會將其從設定陣列中移除。使用 `countEnabledSections()` 可取得視覺上的數量，使用 `getVisualIndex(section_id)` 可將設定索引對應到其視覺版面配置位置。

**區塊記憶體：** 每個 `ESP3DScreenType` 最後一次使用的區塊會儲存在靜態的 `menu_memories_` 向量中，因此返回某個畫面時會自動 restores 先前的選取。

更正：

**區塊記憶體：** 每個 `ESP3DScreenType` 最後一次使用的區塊會儲存在靜態的 `menu_memories_` 向量中，因此返回某個畫面時會自動還原先前的選取。

**色彩模式：**

| `MenuColorType` | 一般狀態 | 壓下狀態 |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR`（主題 token） | 較淺的主題色調 |
| `CustomDarker` | `color` 欄位 | `color` 欄位的較深色調 |

**區塊生命週期：**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: on_press 回呼
    Pressed --> Released: on_release 回呼
    Released --> Idle
    Idle --> NextSection: 編碼器步進／拖曳
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\n或 enabled=false
    Disabled --> Idle: update_section_type(Image)\n或 enabled=true
```

**編碼器索引模式：**

| `encoder_enabled_index_` | 行為 |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | 編碼器在各區塊間旋轉切換選取 |
| 其他索引 | 編碼器透過 `on_encoder_event` 回呼傳送數值編輯事件 |

**中央圓盤 = OK（a14）：** 中央圓盤（`data_.center_disk`）可以點擊。點擊會按下並放開目前選取的區塊，與 OK 按鈕完全相同（`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`）。放開事件一律傳給被按下的那個區塊，即使其間選取已經改變也一樣。當沒有選取任何區塊，或該動作不被允許時，點擊會被忽略，且圓盤的按下狀態會被移除。只有圓盤可以點擊，中央環圈不行，因此僅供觸控使用的拖曳把手帶狀區域保持可用。

**按下回饋（a14）：** 當區塊被按下時（觸控其圖示、中央圓盤或 OK 按鈕），`setPressedFeedback()` 會將選取扇形（`inner_arc`）與中央圓盤向黑色加深 30 %（`CIRCULAR_MENU_PRESSED_DARKEN`）。較深的顏色是在按下時依目前的填滿顏色計算而來，並設為 `LV_STATE_PRESSED` 區域樣式，因此適用於所有主題以及各區塊各自的顏色。LVGL 的顏色濾鏡無法使用：每個開發板的 `lv_conf.h` 中 `LV_USE_COLOR_FILTER` 都是 0（請參見 [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)）。

**選取幾何（a14）：** 已選取區塊的填滿在外側邊框與中央環的兩邊留下相同的間距，且等於環／中央圓盤之間的間距，因此三個間距在結構上完全相同（這取代了依解析度調整 `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` 的做法）。第二道發光弧（`data_.inner_glow`）會繪製在中央環之上，並透過 `syncInnerGlow()` 鏡像外側發光效果（角度、不透明度、顏色），使已選取的區塊在兩側邊緣都有框線。

**僅觸控的拖曳把手（無硬體編碼器）：** 當未定義 `ESP3D_HARDWARE_ENCODER_FEATURE` 時，會在環的中心附近繪製一個拖曳把手。在選取模式下，把手會追蹤手指的絕對角度，並直接選取包含該角度的區塊弧段（`getSectionAtAngle()`）。在數值編輯子模式下，則退回使用 `processEncoderStep()` 的相對增量調整。

---

### 3. ListMenuComponent

**檔案：** `main/display/components/list_menu_component.h`

一個可垂直捲動的清單，由精簡的串列清單虛擬渲染器支援。只有可見的列會轉譯為 LVGL 物件（`list_node_t`）；捲動時透過 `add_node` / `remove_head` / `remove_tail` 重複使用節點，以在資源受限的 ESP32 記憶體堆積上維持記憶體效率。

**虛擬渲染視窗：**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["節點 0\ncontainer\nitem_idx = top_index_"]
    N0 --> N1["節點 1\ncontainer\nitem_idx"]
    N1 --> Ndots["… visible_lines_ 節點 …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**版面區塊：**

```
┌──────────────────────────────────┐
│  ▲   Title Text                  │  ← title_container_  (optional UP button)
├──────────────────────────────────┤
│  Item 0   (selected highlight)   │
│  Item 1                          │  ← list_container_   (visible_lines_ nodes)
│  Item N                          │
├──────────────────────────────────┤
│  [action zone]        ▼          │  ← footer_container_ (optional)
└──────────────────────────────────┘
```

**顯示與點擊回呼：**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**編碼器攔截：**可選的 `encoder_intercept_cb_t` 能在預設的上移／下移邏輯執行之前攔截編碼器步進，藉此啟用重新排序模式（用於巨集畫面）。

**頁尾模式：**

| API | 效果 |
|---|---|
| `forceFooterDisplay(true)` | 即使清單只佔一頁也顯示頁尾 |
| `update_footer_text(text)` | 在頁尾設定動作圖示／標籤 |
| `setFooterActionZoneEnabled(true, n)` | 分割頁尾：左側為可點擊的動作區塊＋右側為 DOWN 箭頭；當 n ≥ 2 時接上開關模擬 |

---

### 4. PanelComponent

**檔案：** `main/display/components/panel_component.h`

由任意 LVGL 物件（`PanelItem`）組成的面板，編碼器可在其中的項目之間導覽並編輯。與清單不同，項目是由上層畫面手動排版；此元件只管理焦點、數值切換以及兩種編碼器模式。

**編碼器模式：**

| 常數 | 值 | 編碼器行為 |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | 在項目之間移動焦點 |
| `PANEL_EDITING_MODE` | 1 | 循環切換聚焦項目的數值清單 |

**統一回呼：**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**項目狀態機：**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\n或 setFocusedItem()
    note right of Focused: ON_FOCUS 回呼已觸發
    Focused --> Active: enableEncoderFor(EDITING_MODE)\n或 activateItem()
    note right of Active: ON_ACTIVE 回呼已觸發
    Active --> Active: processEncoderStep() 循環數值
    note right of Active: 每一步觸發 ON_CHANGE 回呼
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: ON_STANDBY 回呼已觸發
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**a14 的變更：**

- `setFocusedItem(item_id, silent = false)`：`silent = true` 會跳過焦點變更的嗶聲。畫面在建立時還原焦點後會使用它（因為 `addItem()` 已自動聚焦第一個項目），例如點動畫面、探測畫面。
- 最後繪製的焦點與模式（`last_rendered_focus_id_`、`last_rendered_mode_`）現在是每個實體各自的成員。它們原本是函式層級的 `static` 值，由所有面板共用；由於每個面板的項目 id 都從 0 開始，新面板的第一次焦點繪製可能被跳過。
- 重新啟用項目時會重新套用其目前的樣式（預設、聚焦或啟用中）。先前停用時會強制將標籤設為停用顏色，且在焦點改變之前沒有任何機制將其還原。
- 若焦點遺失（例如所有項目一次都被停用），導覽會退回至第一個啟用的項目，讓編碼器恢復運作，而不是失去反應。

---

### 5. VirtualButtonsComponent

**檔案：** `main/display/components/virtual_buttons_component.h`

繪製 `BUTTONS_NB` 個螢幕上按鈕（在 `board_config.h` 中依開發板定義），並與其對應的硬體按鈕保持一致。同時也是僅觸控模擬的入口，用於模擬低階開發板上缺少的硬體功能。

**設定巨集：**

| 巨集 | 位置 | 硬體按鈕 ID |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | 左（`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`） | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | 中央（`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`） | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | 右（`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`） | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | 左 | 0 — 已預先接好 OK 圖示 |
| `BUTTON_x_EMPTY()` | 任意 | -1（無硬體對應） |

**顏色模式：**

| `ButtonColorType` | 說明 |
|---|---|
| `Theme` | 使用 `ESP3D_MENU_ICON_COLOR` 主題語彙 |
| `CustomDarker` | 自訂 RGB；壓下時為較暗的色調 |
| `CustomFilled` | 自訂 RGB 並填滿背景 |

**僅觸控模擬的靜態輔助方法：**

| 方法 | 用途 |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | 讓任何 LVGL 物件以點擊方式循環切換虛擬開關。當已設定 `ESP3D_HARDWARE_SWITCH_FEATURE` 時不做任何事。 |
| `emitEncoderStep(steps)` | 注入合成的編碼器步進事件 — 供僅觸控硬體上的數值編輯畫面使用 |
| `resetEncoderSteps()` | 重設累計的步進計數器 |
| `getSwitchPosition()` | 傳回目前的開關位置（硬體或模擬） |
| `getPotValue()` | 傳回目前的電位器 ADC 值（硬體或模擬） |

**硬體按鈕事件流程：**

```mermaid
sequenceDiagram
    participant HW as 硬體按鈕（BSP）
    participant VBC as VirtualButtonsComponent
    participant Screen as 父畫面

    HW->>VBC: LV_EVENT_KEY（hardware_button_safe_handler）
    VBC->>VBC: 檢查 is_prepared_for_destruction_
    VBC->>VBC: 檢查 isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: 放開事件時 ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard（命名空間）

**檔案：** `main/display/components/custom_keyboard_component.h/.cpp`

一個無狀態的工廠命名空間，用於建立與目標 `lv_textarea` 相連結的 LVGL `lv_buttonmatrix` 鍵盤。鍵盤資料（類型、回呼、textarea 參照）會以內部的 `KeyboardData` 結構儲存在 buttonmatrix 的 `user_data` 中。

**`KeyboardConfig` — 建立參數：**

```cpp
struct KeyboardConfig {
    lv_obj_t*    parent;               // Parent container for keyboard
    lv_obj_t*    textarea;             // Target textarea to write to
    KeyboardType initial_type;         // Initial keyboard layout
    on_ok_cb_t   on_ok;               // Reserved (OK handled by physical button)
    on_cancel_cb_t on_cancel;         // Reserved (Cancel handled by physical button)
    void*        user_data;
    bool         allow_leading_zeros;  // true = PIN mode (preserve "0042" as-is)
};
```

**鍵盤類型：**

| `KeyboardType` | 列數 | 說明 |
|---|---|---|
| `NumericIntPos` | 4 | 0–9、退格鍵、游標方向鍵 |
| `NumericFloatNeg` | 4 | 0–9、`.`、`-`、退格鍵、游標方向鍵 |
| `NumericListFloat` | 4 | 0–9、`.`、`;` 清單分隔符、退格鍵、游標方向鍵 |
| `NumericListInt` | 4 | 0–9、`;` 清單分隔符、退格鍵、游標方向鍵 |

**mm/in 切換鍵（a14）：** `enable_unit_toggle(keyboard, inch, cb, user_data)` 會將清單鍵盤（僅限 `NumericListFloat` 或 `NumericListInt`）切換為在退格鍵旁邊带有 `mm` / `in` 鍵的版面配置。該鍵的標籤即為要切換到的單位（目前正在編輯的單位顯示在標題中）。按下它會交換標籤，接著呼叫 `cb(inch, user_data)`，由該回呼交換 textarea 的內容；此鍵永遠不會插入文字。此鍵為系統按鈕。在 `lv_buttonmatrix_set_ctrl_map()` 之後會再次標記系統按鈕，因為該呼叫會重設每個按鈕的旗標。`input_screen` 會針對每種單位的 jog 步進／進給速率清單使用它（[jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）。
| `AlphanumericABC` | 5 | A–Z 大寫 + `[abc]` + `[1#]` 切換 |
| `Alphanumericabc` | 5 | a–z 小寫 + `[ABC]` + `[1#]` 切換 |
| `AlphanumericNum` | 5 | 0–9 + 符號 + 返回字母切換（會記住上次的字母模式） |

**鍵盤類型狀態機：**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" 已按下
    abc --> ABC: "[ABC]" 已按下
    ABC --> Num: "[1#]" 已按下\nlast_letter_mode = ABC
    abc --> Num: "[1#]" 已按下\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" 已按下
    Num --> abc: "[abc]" 已按下
```

**按鈕視覺類別：**

| 類別 | 背景 | 文字顏色 | 套用時機 |
|---|---|---|---|
| 一般字元 | `ESP3D_SCREEN_BACKGROUND_COLOR`（深） | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`（淺） | 預設狀態 |
| 系統按鈕 | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR`（淺） | `ESP3D_SCREEN_BACKGROUND_COLOR`（深） | 退格、方向鍵、`ABC`、`abc`、`1#`、空白鍵、`;`、`mm`、`in` |
| 按下（任何） | `ESP3D_ACCENT_SELECT_COLOR` | 淺色 | `LV_STATE_PRESSED` |

**數字輸入驗證（`validate_numeric_input`）— 每次按鍵後依序套用的規則：**

1. 空輸入 → `"0"`（除非為 PIN 模式 / `allow_leading_zeros`）
2. 移除重複的小數點（保留第一個）
3. 前導 `.` → 在前面加上 `"0"`（例如 `"."` → `"0."`）
4. 前導 `"-."` → 變為 `"-0."`
5. 去除前導零，除非其前面有 `.` 或處於 PIN 模式（例如 `"01"` → `"1"`，`"0.5"` 保持不變）
6. 單獨的 `"-"` → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` — 在按下 OK 時正規化邊界情況：**

| 輸入 | 輸出 |
|---|---|
| `""`、`"."`、`"-."` | `"0"` |
| `"-0"`、`"-0."`、`"0."` | `"0"` |
| `"-0.000…"`（全為零、負數） | `"0"` |
| `"123."`（尾端有小數點） | `"123"` |
| PIN 模式下的任何值（`allow_leading_zeros=true`） | 不變 |

---

## 資料流程：從編碼器事件到介面更新

```mermaid
flowchart TD
    A["BSP 編碼器 ISR\n（核心 0）"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["LVGL 任務 - 核心 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|取得互斥鎖\n累加步數\n釋放互斥鎖| C
        C["processAccumulatedSteps()"]
        C --> D{作用中元件\n編碼器模式}
        D -->|"CircularMenu\n選取模式"| E["navigateToNextSection()\n高亮圓弧 + 中心文字"]
        D -->|"Panel\n編輯模式"| F["editCurrentItem()\n循環切換數值清單"]
        D -->|"List\n導覽"| G["move_up() / move_down()\n滑動虛擬視窗"]
        E --> H["LVGL 渲染失效"]
        F --> H
        G --> H
    end

    H -->|"下一個刷新週期"| I["顯示驅動程式\n(SPI / RGB / I80)"]
```

---

## 生命週期與銷毀安全

所有元件都採用兩階段銷毀模式，以防止在 LVGL 事件回呼中發生 use-after-free：

```mermaid
sequenceDiagram
    participant Screen as 父畫面
    participant Comp as 元件
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: 所有事件回呼現在都會檢查此旗標並提前返回
    Screen->>LVGL: cleanup_timer_cb 觸發（定時器安全）
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: 釋放已配置的記憶體\n（區塊、節點、項目等）
```

> ⚠️ **切勿直接在 LVGL 事件回呼中銷毀元件物件。**一律使用 `cleanup_timer_cb`——所有螢幕所使用的標準模式請參考 [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

`is_valid_` 旗標可避免在建構子拋出例外時（例如記憶體碎片化導致配置失敗）對僅部分建構完成的元件進行操作。

---

## 整合模式：單一螢幕上的多個元件

```mermaid
graph TD
    subgraph Screen["範例 CNC 畫面 - Core 1"]
        create["create()"] --> CM["CircularMenuComponent\n主導覽環"]
        create --> VB["VirtualButtonsComponent\n3 個實體按鈕"]
        create --> KB["customKeyboard::create()\n依需求顯示為輸入覆蓋層"]

        CM  -->|"on_press / on_release 回呼"| SH["畫面處理常式\nsimulate_click / releaseSection"]
        VB  -->|"on_press / on_release 回呼"| SH2["畫面處理常式\n動作派送"]
        KB  -->|"LV_EVENT_CLICKED (buttonmatrix)"| TA["lv_textarea（已連結）"]

        SH  --> VAL["ESP3DValues 更新\n（可觀察系統）"]
        SH2 --> VAL
        VAL --> SUB["訂閱者回呼\n→ 數值變更時重新整理 UI"]
    end
```

## 交叉參照

| 主題 | 文件 |
|---|---|
| 螢幕建立、註冊與導覽總覽 | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| 以計時器進行的安全螢幕切換 | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| 硬體編碼器／按鈕／開關／電位計 BSP | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| 主題語彙權杖、`ThemeStyles`、`apply*` 樣式函式 | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| 主題色彩語彙權杖（`ESP3D_*` 常數、26 個語意權杖） | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| 元件載入的圖片與字型資源 | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`、`ESP3DXUi`、顯示驅動程式整合 | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
