---
title: "螢幕基底基礎架構"
---

# 螢幕基底基礎架構

## 簡介

`screen_base_infrastructure` 模組定義了三個基礎類別,ESP3D-TFT UI 系統中的每個 LVGL
螢幕都是建構於其之上:

| 類別 | 標頭檔 | 角色 |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | 根基底 — LVGL 螢幕 + 可旋轉容器 + 虛擬按鍵列 |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | 延伸 `GenericScreen`,加入放射狀區塊選擇器元件 |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | 延伸 `GenericScreen`,加入可捲動清單導覽元件 |

專案中所有具體的螢幕都繼承自這三個類別其中之一。基礎架構負責處理 LVGL 物件擁有權、
方向旋轉、主題與語言回呼、虛擬按鍵管理、安全的兩階段銷毀,以及轉場保護 —
因此各個螢幕只需要實作自己的內容邏輯。

---

## 架構總覽

### 類別階層

```mermaid
classDiagram
    class GenericScreen {
        -lv_obj_t* screen_
        -lv_obj_t* container_
        -VirtualButtonsComponent* virtual_buttons_
        -bool is_valid_
        -bool is_prepared_for_destruction_
        -int32_t orientation_
        -ComponentType component_type_
        +static bool transition_in_progress_
        +static ESP3DScreenType host_screen_static_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
        +getVirtualButtons() VirtualButtonsComponent*
        +updateButtonsStyles()
        +getHostScreen()$ ESP3DScreenType
    }

    class CircularMenuScreen {
        -CircularMenuComponent* circular_menu_
        -bool is_prepared_for_destruction_screen_
        +getCircularMenu() CircularMenuComponent*
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        -ListMenuComponent* list_menu_
        -bool is_prepared_for_destruction_screen_
        +getListMenu() ListMenuComponent*
        +prepareForDestruction()
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +updateOrientation(angle)
        +updateButtonsStyles(force)
        +prepareForDestruction()
        +isValid() bool
    }

    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +releaseSection(section_id)
        +navigateToNextSection(direction)
        +update_section_icon(id, img)
        +update_section_color_and_mode(id, color, mode)
        +enableEncoderFor(index)
        +prepareForDestruction()
        +isValid() bool
    }

    class ListMenuComponent {
        +move_to_index(idx)
        +move_up()
        +move_down()
        +updateItemList(items, count, size)
        +refresh_visible_items()
        +setFooterActionZoneEnabled(enabled, count)
        +setEncoderInterceptCallback(cb, data)
        +prepareForDestruction()
        +isValid() bool
    }

    class RotaryBaseComponent {
        <<abstract>>
        +processEncoderStep(direction, step, total)*
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen
    GenericScreen *-- VirtualButtonsComponent
    CircularMenuScreen *-- CircularMenuComponent
    ListMenuScreen *-- ListMenuComponent
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
```

### 模組在 UI 框架中的位置

本模組位於 `UI_Framework_&_Screens` 的結構底層。所有其他畫面模組都向上依賴它；本模組中沒有任何項目依賴於特定的畫面。

```mermaid
graph TD
    UI[UI 架構與畫面]
    UC[ui_core\nUIManager · resources · snapshot]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← 此模組"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[韌體模組\nfluidnc · grbl · grblhal]

    UI --> UC
    UI --> COMP
    UI --> CS
    CS --> SBI
    CS --> MODAL
    CS --> NET
    CS --> SET
    CS --> CONN
    CS --> SYS
    UI --> CNC
    CNC --> FW

    SBI -.->|底座用於| MODAL
    SBI -.->|底座用於| NET
    SBI -.->|底座用於| SET
    SBI -.->|底座用於| CONN
    SBI -.->|底座用於| SYS
    SBI -.->|底座用於| CNC
    SBI -.->|底座用於| FW

    style SBI fill:#d4edda,stroke:#155724
```

### 元件歸屬地圖

```mermaid
graph LR
    GS[GenericScreen] -->|建立並擁有| SCR[lv_obj_t screen_]
    GS -->|建立並擁有| CNT[lv_obj_t container_]
    GS -->|建立並擁有| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|繼承| GS
    CMS -->|建立並擁有| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|繼承| GS
    LMS -->|建立並擁有| LMC[ListMenuComponent]

    CMC -->|實作| RBC[RotaryBaseComponent]
    LMC -->|實作| RBC
```

---

## GenericScreen

**檔案：** `main/display/screens/generic_screen.h`

### 用途

`GenericScreen` 擁有每個畫面所需的三個基本 LVGL 物件：

- **`screen_`** — LVGL 的根畫面物件，於建構子中以 `lv_screen_load`（無動畫）載入，
  之後會同步刪除前一個畫面。
- **`container_`** — 佔滿整個畫面的子容器，用以容納畫面的實際內容，
  也是方向變更時會被旋轉的物件。
- **`virtual_buttons_`** — 一個 `VirtualButtonsComponent`，負責繪製實體按鈕列（或在僅觸控的建置版本中
  模擬實體控制），並將 `on_press`/`on_release` 回呼派發給擁有它的畫面。

在建構時，此類別也會向 `UIManager` 註冊該畫面，並透過管理員的回呼基礎設施訂閱
方向、主題與語言變更的通知。

### 建構子

```cpp
GenericScreen(
    lv_obj_t*                  parent,           // nullptr for a root screen
    ESP3DScreenType            host_screen,       // enum ID for this screen
    const virtual_button_conf_t configs[],        // BUTTONS_NB button descriptors
    void*                      user_data,         // forwarded to button callbacks
    int32_t                    angle = 0,         // initial rotation (tenths of degrees)
    ComponentType              component_type = ComponentType::generic_screen
);
```

- `parent` 對於頂層畫面為 `nullptr`；非空值會將該畫面嵌入為子小工具（罕見）。
- `host_screen` 是標識此畫面的 `ESP3DScreenType` 列舉值，供
  `UIManager::registerScreen` / `UIManager::getScreen` 使用。
- `configs` 必須是恰好包含 `BUTTONS_NB` 個 `virtual_button_conf_t` 描述子的陣列。每個
  描述子帶有圖示圖片、啟用／停用狀態、鎖定靈敏度旗標，以及
  `on_press`／`on_release` 回呼指標。
- `angle` 以十分之一度為單位（0、900、1800、2700），與 `UIManager::getOrientationAngle` 相符。

建構完成後，在使用物件之前請先檢查 `isValid()` —— LVGL 配置失敗會使
物件處於無效狀態。

### 公開介面

| 方法 | 說明 |
|---|---|
| `isValid() const` | 當所有 LVGL 物件皆配置成功時回傳 `true`。 |
| `getScreen() const` | 回傳底層的 `lv_obj_t*` 畫面物件。 |
| `getContainer() const` | 回傳可旋轉的內容容器。 |
| `getVirtualButtons() const` | 回傳其所拥有的 `VirtualButtonsComponent`。 |
| `prepareForDestruction()` | 開始兩階段拆除程序（見下文）。 |
| `showContainerFrame(bool)` | 切換容器周圍的除錯邊框（診斷輔助工具）。 |
| `rotateContainer(int32_t angle)` | 對 `container_` 套用新的旋轉角度並更新虛擬按鈕。 |
| `updateButtonsStyles()` | 將目前的主題色彩傳遞至所有虛擬按鈕。 |
| `getHostScreen()`（static） | 回傳目前已載入畫面的 `ESP3DScreenType`。 |

`transition_in_progress_` 靜態旗標宣告為 `protected`，由具體畫面與兩個子類別共同存取。
它會在 `GenericScreen` 建構子開始時設定，並在其結束時清除（畫面載入＋舊畫面刪除）。

### 生命週期與轉場安全性

畫面**絕不可在 LVGL 事件回呼內同步銷毀**。整個專案中使用的安全
模式為：

1. 在回呼內，標記虛擬按鈕並建立一次性 `lv_timer`
   （`cleanup_timer_cb`，0 ms）以離開回呼內容（`ESP3D_TRANSITION_START`）。
2. 在 `cleanup_timer_cb` 內，呼叫 `prepareForDestruction()`（在畫面與
   `VirtualButtonsComponent` 上設定保護旗標、解除訂閱、刪除計時器、重設指標），然後建立
   第二個一次性計時器（`transition_timer_cb`，50 ms，非阻塞）。
3. `transition_timer_cb` 呼叫 `createScreen(target)`。新畫面的 `GenericScreen`
   建構子會以 `lv_screen_load`（無動畫）載入它，然後
   **同步**刪除舊畫面（`lv_obj_del`），這會執行舊畫面的 `onScreenDestroy()`。

此雙計時器模式確保：
- 沒有 LVGL 回呼會在正被刪除的物件上執行。
- 沒有物件在繪製週期進行中被銷毀。
- `transition_in_progress_` 會在建構子執行期間設定，以抑制可重入轉場。

細節以及建構子中原本 50 ms `vTaskDelay` 的狀態：
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Old screen deletion*。

`GenericScreen::prepareForDestruction()` 會呼叫
`virtual_buttons_->prepareForDestruction()` 並設定 `is_prepared_for_destruction_ = true`。
覆寫 `prepareForDestruction()` 的子類別必須在基類呼叫之前先呼叫 `GenericScreen::prepareForDestruction()`
（或至少處理其自身的子元件）。

### 方向支援

`rotateContainer(int32_t angle)` 是方向變更的唯一進入點。它會：
1. 在 `container_` 上套用 `lv_obj_set_style_transform_rotation`。
2. 呼叫 `virtual_buttons_->updateOrientation(angle)`，使按鈕的命中測試區域也一併旋轉。

`UIManager` 會發出方向變更通知；具體畫面所註冊的
回呼會呼叫 `rotateContainer`。

---

## CircularMenuScreen

**檔案：** `main/display/screens/circular_menu_screen.h`

### 目的

`CircularMenuScreen` 在 `GenericScreen` 之上加入 `CircularMenuComponent`。它是任何呈現放射狀選單之畫面的基礎 —— 環繞中心圓盤排列的區塊 —— 使用者可透過旋轉實體編碼器或拖曳觸控把手（在僅觸控的
建置版本上）進行導覽。

使用於：`main_screen`、`settings_screen`（CNC 變體）。

### 建構子

```cpp
CircularMenuScreen(
    lv_obj_t*                    parent,
    ESP3DScreenType              host_screen,
    const circular_menu_conf_t&  menu_config,      // sections, callbacks, geometry
    const virtual_button_conf_t  button_configs[],
    void*                        user_data,
    int32_t                      angle = 0
);
```

`menu_config`（型別為 `circular_menu_conf_t`）包含：
- 一個 `SectionData` 描述器陣列——每個圓餅切片對應一個——各自描述其圖示圖片、可翻譯的標籤、啟用／停用狀態、鎖定靈敏度，以及 `on_press`／`on_release` 回呼函式。
- 幾何參數提示（外半徑、內半徑），用於排列圖示與圓弧時。

### 公開介面

| 方法 | 說明 |
|---|---|
| `getCircularMenu() const` | 回傳其所持有的 `CircularMenuComponent`。 |
| `showMenu()` | 委派給 `CircularMenuComponent::showMenu()`——讓選單可見。 |
| `prepareForDestruction()` 覆寫 | 先呼叫 `circular_menu_->prepareForDestruction()`，再呼叫基底類別。 |

具體的畫面會透過 `getCircularMenu()` 來：
- 更新切片圖示（`update_section_icon`）。
- 更新切片顏色與色彩模式（`update_section_color_and_mode`）。
- 模擬透過程式進行的切片選取（`simulate_click`／`releaseSection`）。
- 啟用編碼器聚焦至特定的子模式索引（`enableEncoderFor`）。

### 編碼器與觸控互動

`CircularMenuComponent` 繼承自 `RotaryBaseComponent`。每當收到編碼器事件時,基底類別會
以去抖動方式累加步數,然後驅動 `CircularMenuComponent` 中的 `processEncoderStep`,
再由它呼叫 `navigateToNextSection`,讓高亮弧順時針或逆時針移動。

在僅觸控的建置版本(`!ESP3D_HARDWARE_ENCODER_FEATURE`)中,元件會在中央圓盤上建立一個
拖曳把手物件。拖曳它時會計算出絕對極角座標,並透過 `getSectionAtAngle` 對應到最接近的
圓餅切片,直接選取該區塊——這條路徑上並不會累加步數。放開手指時,把手會透過
`updateHandlePosition` 吸附回所選取的區塊。

每種 `ESP3DScreenType` 的最後選取區塊,會保存在 `menu_memories_` 這個靜態向量中,
並跨畫面切換持續存在(以 `screen_id` 為鍵的簡單線性搜尋)。在建構時,
`determineInitialSection()` 會還原先前保存的選取狀態。

---

## ListMenuScreen

**檔案:** `main/display/screens/list_menu_screen.h`

### 用途

`ListMenuScreen` 在 `GenericScreen` 之上加入了一個 `ListMenuComponent`。它是任何
需要顯示可捲動、可選取清單的畫面的基底——例如設定項目、語言代碼、鮑率、
檔案名稱等。

使用於:`baudrate_screen`、`polling_screen`、`screen_timeout_screen`、
`output_selection_screen`、`languages_screen`、`files_screen`(grbl / grblhal / fluidnc
版本)、`macros_screen`、`settings_list_screen`、`wifi_scan_screen`、`scan_bt_screen`、
`server_scan_screen`。

### 建構函式

```cpp
ListMenuScreen(
    lv_obj_t*               parent,
    ESP3DScreenType         host_screen,
    const char*             title_text,            // header label
    const void*             items,                 // opaque pointer to item array
    uint32_t                item_count,
    uint32_t                item_size,             // sizeof(item type)
    void (*display_cb)(lv_obj_t*, const void*, void*, void*),  // render one row
    void (*click_cb)(const void*, void*, void*),               // handle row tap
    const virtual_button_conf_t button_configs[],
    int32_t                 initial_selection = -1,
    void*                   user_data = nullptr,
    int32_t                 angle = 0
);
```

串列會儲存一個指向呼叫端項目陣列的**型別抹除**（type-erased）指標，並透過 `item_size`
運算重新轉型。這讓元件無需樣板即可處理任何 plain-old-data 項目型別。元件不負責 `items`
的生命週期；擁有該資料的畫面必須讓陣列保持存活。

`display_cb` 會接收到 `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`。
其實作會呼叫 `UIManager` 風格的輔助函式（`applyListNodeStyle`、`applyLabelStyle` 等）
來轉譯該列的內容。

`click_cb` 會接收到 `(const void* item, void* list_ptr, void* user_data)`，當某列被輕觸
或以編碼器按壓確認時，會由 `ListMenuComponent` 呼叫。

### 公開介面

| 方法 | 說明 |
|---|---|
| `getListMenu() const` | 回傳其持有的 `ListMenuComponent`。 |
| `prepareForDestruction()` 覆寫 | 先呼叫 `list_menu_->prepareForDestruction()`，再呼叫基底類別。 |

具體的畫面會透過 `getListMenu()` 來：
- 透過程式碼導覽：`move_to_index`、`move_up`、`move_down`。
- 在非同步資料更新後重新整理內容：`updateItemList`、`refresh_visible_items`。
- 標註列：`tagListNodeStatusColor`、`tagListNodeNonSelectable`（透過 `UIManager`）。
- 設定選用的頁尾動作區域：`setFooterActionZoneEnabled`（由
  `macros_screen` 與 `files_screen` 使用，以提供觸控模擬開關）。
- 攔截編碼器移動作為非導覽用途：`setEncoderInterceptCallback`
  （由 `macros_screen` 使用，以支援拖曳重新排序模式）。
- 更新頁尾文字（目前模式符號）：`update_footer_text`。

### 編碼器與觸控互動

`ListMenuComponent` 繼承 `RotaryBaseComponent`。`processEncoderStep` 會將選取位置
往上一項（逆時針步進）或往下一項（順時針步進）移動。當選取位置到達任一端點
且 `needs_scrolling()` 為 true 時，可見視窗會捲動，讓選取的項目保持在畫面上。

頁尾整合的 DOWN 按鈕提供等同於一步編碼器向下移動的觸控導覽。當以
`switch_cycle_count >= 2` 呼叫 `setFooterActionZoneEnabled` 時，左側頁尾區域會透過
`VirtualButtonsComponent::attachSwitchEmulation` 接成觸控開關模擬器，產生與實體開關
相同的 `LV_EVENT_SWITCH_RELEASED` 事件，而無需變更取用事件的畫面事件處理常式。

選用的編碼器攔截回呼（`setEncoderInterceptCallback`）可讓畫面在預設導覽之前
先處理解碼器事件——例如在重新排序模式中將項目上移或下移——並回傳 `true`
以抑制一般的捲動。

---

## 資料流

### 畫面建立流程

```mermaid
flowchart TD
    A["具體畫面 create() 被呼叫\n例如 baudrate_screen::create"] --> B{哪種佈局？}
    B -->|清單| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|環形| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|自訂| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["GenericScreen 建構子\n建立 screen_ + container_\n建立 VirtualButtonsComponent\n向 UIManager 註冊"]
    D --> F
    E --> F

    C --> G["ListMenuComponent 建構子\n建立標題列 · 虛擬節點清單 · 頁尾"]
    D --> H["CircularMenuComponent 建構子\n建立弧形 · 圖示 · 中央標籤 · 分區"]

    F --> I{"isValid()？"}
    G --> I
    H --> I
    I -->|否| J["esp3d_log_e - 中止"]
    I -->|是| K["套用樣式 · 註冊數值訂閱\n載入初始資料"]
    F --> L["lv_screen_load（無動畫）\n然後 lv_obj_del（舊畫面）- 同步"]
```

### 輸入路由

```mermaid
flowchart LR
    subgraph 硬體
        HW_BTN[GPIO 按鈕]
        HW_ENC[旋轉編碼器]
        HW_SW[開關／電位器]
    end
    subgraph LVGL 觸控
        TOUCH[觸控面板事件]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["螢幕回呼\n例如 onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["更新弧線高亮\n+ 中心標籤"]
    LMC_NAV --> RENDER["重新整理可見\n節點列"]
```

### 安全兩階段銷毀

```mermaid
sequenceDiagram
    participant CB as 事件回呼
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as CircularMenu / ListMenu 元件
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: （編碼器與觸控事件現已封鎖）
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: （按鈕事件現已封鎖）
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: 建構子：lv_screen_load(new)（無動畫），<br/>然後同步執行 lv_obj_del(old screen)
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → 刪除實體
```

> **重要規則：**絕不可從 LVGL 事件回呼內部對畫面呼叫 `lv_obj_del()`。
> 一律透過計時器延後處理。請參閱 [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

### CircularMenuScreen 銷毀細節

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen（基底）
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() 覆寫
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: 完成
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: 完成

    Note over CMS: ~CircularMenuScreen() 解構子
    CMS->>CMC: 刪除 circular_menu_
    CMC->>CMC: 銷毀弧形、圖示、點擊區域
    CMS->>GS: ~GenericScreen()
    GS->>VBC: 刪除 virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## 常見模式

### 兩階段畫面拆除

所有畫面都遵循此模式；切勿在回呼中同步刪除畫面：

```
[user action callback]
  → lv_timer_create(cleanup_timer_cb, 0 ms)   // leave the callback context

[cleanup_timer_cb]
  → prepareForDestruction()          // blocks all further events
  → lv_timer_create(transition_timer_cb, 50 ms)

[transition_timer_cb]
  → createScreen(target)
      → new GenericScreen: lv_screen_load(new)   // no animation
                           lv_obj_del(old)        // synchronous → old onScreenDestroy()
```

### `is_prepared_for_destruction_`

`GenericScreen` 與每個元件（`VirtualButtonsComponent`、`CircularMenuComponent`、
`ListMenuComponent`）都各自維護自己的 `is_prepared_for_destruction_` 旗標。在每個事件處理函式
頂端的防護檢查（`isPreparedForDestruction()`）可避免在拆除程序開始後，才從 LVGL 事件管線中
已排入的事件所引發的 use-after-free。

### `transition_in_progress_`（static）

在 `GenericScreen` 中以 `protected` 宣告，並由所有具體畫面共用。任何會觸發新畫面切換的程式碼
都會先檢查此旗標，若已設定就直接返回。這可防止在 `GenericScreen` 建構子載入新畫面並刪除舊
畫面的過程中，發生可重入（re-entrant）的畫面切換。

### 向 UIManager 註冊

建構子會呼叫 `UIManager::registerScreen(host_screen, screen_)`，而元件則會呼叫
`UIManager::registerComponent(host_screen, component_type, this)`。`UIManager` 將這些物件存放在
兩個以 `ESP3DScreenType` 與 `ComponentType` 為鍵的 `unordered_map` 表格中。需要存取仍存活元件的
靜態事件處理函式會改用 `UIManager::getComponent(...)`，而不是捕捉原始的 `this` 指標，因為一旦
畫面切換開始，這些指標就不安全了。

---

## 相依性

```mermaid
graph LR
    SBI[screen_base_infrastructure]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM["UIManager\nThemeStyles · ThemeColors · ThemeTimes"]
        EST[ESP3DScreenType 列舉]
        RES[esp3d_resources]
    end

    subgraph platform
        LVGL["LVGL\nlv_obj_t · lv_event_t · lv_timer_t"]
        LOG["esp3d_log\nesp3d_log_e · esp3d_log"]
    end

    SBI --> VBC
    SBI --> CMC
    SBI --> LMC
    SBI --> UIM
    SBI --> EST
    SBI --> LVGL
    SBI --> LOG
    CMC --> RBC
    LMC --> RBC
```

| 相依元件 | 角色 |
|---|---|
| `VirtualButtonsComponent` | 繪製於畫面底部的實體與模擬按鍵列；由 `GenericScreen` 管理。請參見 [ui_components.md](ui_components.md)。 |
| `CircularMenuComponent` | 支援編碼器與觸控拖曳導航的環形選項選擇器；由 `CircularMenuScreen` 管理。請參見 [ui_components.md](ui_components.md)。 |
| `ListMenuComponent` | 具標題、頁尾與編碼器導航的可捲動清單；由 `ListMenuScreen` 管理。請參見 [ui_components.md](ui_components.md)。 |
| `RotaryBaseComponent` | 執行緒安全的編碼器增量累加器與派發器；為兩種選單元件的基礎。請參見 [ui_components.md](ui_components.md)。 |
| `UIManager` | 作用中畫面與元件的全域註冊中心；為方向／主題／語言回呼的來源。請參見 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。 |
| `ThemeStyles` | 每種主題僅初始化一次的共用 `lv_style_t` 池，供所有樣式套用輔助函式參照。請參見 [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)。 |
| `ESP3DScreenType` | 識別各畫面的列舉型別；為 `UIManager` 註冊表中的鍵值。 |
| LVGL | 所有物件建立、樣式設定、動畫與事件派送。 |
| `esp3d_log` | 結構化的除錯與錯誤記錄；其巨集在正式版建置時會被編譯移除。請參見 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。 |

---

## 使用對象

下列模組群組在此基礎設施之上建立其具體畫面：

- **`modal_dialog_screens`** — `input_screen`、`message_box_screen`（透過自訂鍵盤／模態版面
  直接使用 `GenericScreen`，請參閱 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)）。
- **`network_scan_screens`** — `wifi_scan_screen`、`scan_bt_screen`、`server_scan_screen`
  （使用 `ListMenuScreen`）。
- **`settings_selection_screens`** — `baudrate_screen`、`polling_screen`、
  `screen_timeout_screen`、`output_selection_screen`、`languages_screen`（使用 `ListMenuScreen`）。
- **`connection_status_screen`** — 對其僅顯示狀態的版面直接使用 `GenericScreen`。
- **`system_lifecycle_screens`** — `splash_screen`、`update_screen`（使用 `GenericScreen`）。
- **`cnc_shared`** — `main_screen`、`settings_screen` 使用 `CircularMenuScreen`；`jog_screen`、
  `status_screen`、`macros_screen`、`settings_list_screen` 使用 `ListMenuScreen`；CNC 整合層的
  相關說明請參閱
  [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。
- **`fluidnc_module`**、**`grbl_module`**、**`grblhal_module`** — 韌體專屬畫面
  （`files_screen`、`probe_screen`、`change_tool_screen`），以 `ListMenuScreen` 與
  `GenericScreen` 為基礎建立。

---

## LVGL 執行緒限制

> ⚠️ **LVGL 只在 Core 1 上執行**（`tft_ui_task`）。所有 `lv_obj_t*` 操作 ——
> 包括建立、更新與刪除畫面 —— 都必須在該任務上進行。

| 規則 | 理由 |
|---|---|
| 絕不在事件回呼中呼叫 `lv_obj_del()` | LVGL 仍在走訪物件樹；刪除會造成損壞 |
| 一律將銷毀延後到 `lv_timer` | 可確保在目前的 LVGL 派發週期完成後才執行 |
| 在任何計時器觸發前呼叫 `prepareForDestruction()` | 避免仍在進行中的回呼存取已部分銷毀的畫面 |
| 不要從 Core 0 建立畫面物件 | 來自 Core 0 任務的資料必須透過派發至 LVGL 任務的 `ESP3DValues` 訂閱來傳遞 |

完整的執行緒模型請參閱 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)，
標準的計時器式轉場模式請參閱
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 記憶體考量

本模組針對 RAM 極度受限的 ESP32（在藍牙模式下可用堆積低至約 10 KB）：

- **`GenericScreen`** 會配置一個 `VirtualButtonsComponent`。按鈕設定
  （`virtual_button_conf_t[BUTTONS_NB]`）是小型固定大小的陣列 —— 不會動態成長。
- **`CircularMenuScreen`** 會配置一個 `CircularMenuComponent`，其內部會依區塊數量配置
  `click_zones[]` 與 `icons[]` 陣列。請使用必要數量的最少區塊數。
- **`ListMenuScreen`** 會配置一個 `ListMenuComponent`，其使用**虛擬捲動串列串列** ——
  不論 `item_count` 為何，只有可見的列（`visible_lines_`）會被實體化為 LVGL 物件。
  這對於項目許多的串列（檔案瀏覽器、語言清單等）至關重要。
- 所有建構子預設都將 `is_valid_ = false`，只有在完全成功時才設為 `true`。
  **在存取任何成員之前，一律要在建構後檢查 `isValid()`**。

關於堆積破碎的處理指引，請參閱 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 整體畫面系統：UIManager、畫面類型、完整生命週期 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 標準的計時器式安全轉場模式；清理順序細節 |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`、`CircularMenuComponent`、`ListMenuComponent`、`RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles` 架構、`apply*` 函式、各畫面樣式清單 |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | 實體編碼器、按鈕、電位器與開關的整合 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積破碎處理手冊；受限建置的配置規則 |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | `ThemeStyles` 所引用的色彩權杖（`ESP3D_*` 常數） |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 驅動畫面內容更新的 CNC 整合 |
