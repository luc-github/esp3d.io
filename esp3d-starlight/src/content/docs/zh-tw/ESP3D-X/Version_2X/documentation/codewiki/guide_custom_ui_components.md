---
title: "建立自訂 UI 元件"
---

# 建立自訂 UI 元件
相關原始碼檔案

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## 目的與範圍

本指南說明在 PiBot CNC Pendant 韌體中建立可重複使用 UI 元件的模式與最佳實務。元件是自成一格的 UI 元素，可整合到多個畫面中，並在整个應用程式中提供一致的行為與外觀。

本文件聚焦於元件架構、生命週期管理與整合模式。關於建立完整應用程式畫面的資訊，請參閱 **11.2 Adding New Screens**；關於 UI 框架基礎，請參閱 **2.4 UI Layer** 與 **7.1 UIManager**

---

## 元件架構總覽

韌體提供了多種建立 UI 元件的模式，取決於元件的複雜度，以及是否需要處理編碼器輸入。`PanelComponent` 是專門用於互動式項目的容器，同時支援導覽模式與編輯模式。

```mermaid
flowchart LR
    subgraph subGraph2 ["元件支援"]
        UIMGR["UIManager（esp3d_ui.h）ui_manager 單例"]
        COMPTYPE["ComponentType 列舉 virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["可重複使用元件"]
        VBUTTONS["VirtualButtonsComponent（virtual_buttons_component.h）三按鈕介面"]
        CMENU["CircularMenuComponent（circular_menu_component.h）放射狀導覽選單"]
        PANEL["PanelComponent（panel_component.h）具編輯模式的項目清單"]
        FWSTATUS["FirmwareStatusComponent（firmware_status.h）狀態指示器"]
    end
    subgraph subGraph0 ["基底類別"]
        ROTARY["RotaryBaseComponent（rotary_base_component.h）抽象編碼器處理程式"]
        GENERIC["GenericScreen（generic_screen.h）畫面基底類別"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

元件架構階層

來源：

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## 元件類型與其角色

| 元件類型 | 基底類別 | 用途 | 需要註冊 |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | 無 | 具備硬體／虛擬輸入的三按鈕介面 | 是 |
| `CircularMenuComponent` | `RotaryBaseComponent` | 搭配編碼器的放射狀導覽選單 | 是 |
| `PanelComponent` | `RotaryBaseComponent` | 具焦點模式與編輯模式的項目格線／清單 | 是 |
| `FirmwareStatusComponent` | 無 | 具點擊處理器的狀態指示器 | 是 |
| `GenericScreen` | 無 | 提供標準容器與按鈕佈局的基底類別 | 是 |

來源：

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## 元件生命週期模式

所有元件都遵循標準化的兩階段銷毀生命週期，以確保在面對非同步事件與畫面切換時，仍能安全地清理資源。

```mermaid
stateDiagram-v2
    state "元件處理事件 回應編碼器輸入 更新顯示" as Active----note
    state "封鎖新事件 回呼函式的安全旗標 防止競態條件" as CleanupPhase----note
```

元件生命週期狀態機

來源：

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### 生命週期旗標

每個元件都維護多個旗標，以追蹤其狀態：

| 旗標 | 用途 | 設定時機 |
| --- | --- | --- |
| `is_valid_` | 元件可正常運作 | 建構子（setup 之後）[main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | 已啟動銷毀程序，封鎖事件 | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | 靜態旗標，防止並行的畫面切換 | `GenericScreen` 建構子 [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

來源：

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## PanelComponent 模式

`PanelComponent` 是一個功能強大且可重複使用的元件，用於需要選取項目與調整數值的畫面。它管理一組 `PanelItem` 物件，其中每個物件都可以使用旋轉編碼器來聚焦或編輯。

### 統一的回呼系統

`PanelComponent` 使用 `panel_callback_t` 來通知上層畫面狀態的變更，例如取得聚焦或數值更新。

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

來源：

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### 互動式項目管理

項目會以一份可能的值清單加入面板。元件會負責處理這些值的循環切換與視覺更新。

- `addItem()`：將 LVGL 物件加入受管理的清單。若該項目可編輯，則會設定觸控事件與旗標 [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()`：將視覺焦點與編碼器目標移動到指定的 ID [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()`：讓父畫面可以更新標籤文字（利於多語系翻譯）[main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()`：在導覽時跳過該項目，並將 `LV_STATE_DISABLED` 套用到 LVGL 物件 [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

來源：

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## 建立由編碼器控制的元件

會回應旋轉編碼器輸入的元件，應該繼承自 `RotaryBaseComponent`。

```mermaid
flowchart LR
    subgraph subGraph1 ["具體實作"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() override 處理 Nav 與 Edit 邏輯"]
    end
    subgraph subGraph0 ["RotaryBaseComponent 契約"]
        ABSTRACT["RotaryBaseComponent（rotary_base_component.h）"]
        PURE["純虛擬函式：processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

編碼器元件架構

來源：

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### 實作 processEncoderStep

實作時必須覆寫 `processEncoderStep`，以定義順時針／逆時針旋轉如何影響元件狀態。`PanelComponent` 使用兩種模式：`PANEL_NAVIGATION_MODE` 用於切換項目，`PANEL_EDITING_MODE` 用於變更數值 [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

來源：

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## 與 GenericScreen 的整合

`GenericScreen` 為需要在底部配置標準三按鈕版面、並由 `VirtualButtonsComponent` 管理的畫面提供基礎類別。它同時會為主要 UI 內容建立標準的 `container_`。

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "傳回實體"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

GenericScreen 元件整合

來源：

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

---

## 最佳實務

### 1. 記憶體安全（std::nothrow）

建構子應使用 `std::nothrow` 進行動態配置，以避免未捕捉的例外狀況導致 LVGL 任務當機。

- 參考資料：`GenericScreen` 使用 `std::nothrow` 配置 `virtual_buttons_`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. 編碼器緩衝區管理

建立使用編碼器的新元件時，應清除實體編碼器緩衝區，以避免前一個畫面殘留的「幽靈」脈衝。

- 參考資料：`VirtualButtonsComponent::resetEncoderSteps()` 會在 `PanelComponent` 的建構子中被呼叫 [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. 具回應性的導覽

為編碼器處理設定適當的去抖動（debounce）與累積極限，讓 UI 既有回應性又穩定。

- 參考資料：`PanelComponent` 設定 50ms 的去抖動門檻，以及 -10 到 10 的極限 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. 元件註冊

一律在建構子中向 `UIManager` 註冊元件，並在 `prepareForDestruction()` 中解除註冊。這能讓 UI 系統正確管理元件的生命週期。

- 參考資料：[main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56) 中的 `ui_manager.registerComponent()` 呼叫

資料來源：

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
