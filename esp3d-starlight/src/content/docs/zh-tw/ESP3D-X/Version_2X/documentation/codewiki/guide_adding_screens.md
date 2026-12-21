---
title: "新增畫面"
---

# 新增畫面
相關原始程式檔

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

本指南提供逐步的流程，說明如何為 PiBot CNC Pendant 韌體新增應用程式畫面。內容涵蓋建立可與現有 UI 框架整合的可用畫面所需的技術需求、程式碼結構與整合點。

關於畫面生命週期管理與基底類別的資訊，請參閱 **7.2. 畫面生命週期管理**；關於可整合至畫面的可重複使用元件的詳細資訊，請參閱 **8. 可重複使用的 UI 元件**

---

## 總覽

畫面系統建基於階層式架構，每個畫面：

1. 由一個 `ESP3DScreenType` 列舉值識別 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. 在專屬的命名空間中實作 `create()` 函式 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. 透過集中式的 `createScreen()` 分派器進行路由 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. 繼承 `GenericScreen` 以取得方向（orientation）與樣式等共同功能 [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. 向 `UIManager` 註冊自己以進行生命週期管理 [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

畫面註冊層架構

```mermaid
flowchart TD
    subgraph subGraph3 ["UIManager 整合"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["UIManager 元件註冊表"]
        CLEANUP["LV_EVENT_DELETE 回呼"]
    end
    subgraph subGraph2 ["畫面實作"]
        NAMESPACE["yourScreen 命名空間"]
        CREATE_FUNC["yourScreen::create() 函式"]
        GENERIC["GenericScreen 執行個體"]
        CONTAINER["lv_obj_t* container"]
        UI_ELEMENTS["UI 元素（標籤、按鈕等）"]
    end
    subgraph subGraph1 ["畫面分派器"]
        CREATE["createScreen()（esp3d_screen_type.cpp:122-232）"]
        SWITCH["switch(screen_type) case 敘述"]
    end
    subgraph subGraph0 ["螢幕註冊層"]
        ENUM["ESP3DScreenType 列舉（esp3d_screen_type.h:26-61）"]
        NAMES["screen_type_names 陣列（esp3d_screen_type.h:81-103）"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## 畫面建立時序

下圖使用程式碼庫中實際的函式與變數名稱，顯示從畫面建立請求到作用中畫面的完整流程：

畫面初始化時序

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as "createScreen(type)"
    participant Namespace as "yourScreen::create()"
    participant GenericScreen as "GenericScreen::GenericScreen()"
    participant UIManager as "ui_manager"
    participant LVGL as "LVGL 函式庫"
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: case 會導向 yourScreen::create()
    Note over Namespace: 定義 button_configs[]
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: 檢查 transition_in_progress_
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: 建立 VirtualButtonsComponent
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: 傳回執行個體指標
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: 傳回 container_
    Note over Namespace: 在容器上建立 UI 元素
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: 訂閱數值更新
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

來源：[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## 逐步實作指南

### 1. 將螢幕類型加入列舉

將你的螢幕類型加入 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61) 中的 `ESP3DScreenType` 列舉。若已啟用 `ESP3D_LOG`，請同時將字串名稱加入 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103) 的 `screen_type_names` 陣列。

### 2. 加入前置宣告與分派案例

在 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115) 中，於你的螢幕所屬的命名空間內加入其 `create()` 函式的前置宣告。接著，在 `createScreen()` 函式 [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231) 中加入一個 case 陳述式。

### 3. 實作 create() 函式

`create()` 函式是螢幕實體化的進入點，通常遵循以下模式：

1. 檢查是否已有實體：使用靜態實體指標（例如 `files_screen_obj_instance`）避免重複建立 [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. 定義按鈕設定：使用 `virtual_button_conf_t` 結構定義底部的虛擬按鈕。
3. 實體化 GenericScreen：由它處理 LVGL 螢幕的基礎建立、背景樣式與元件註冊 [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. 取得容器：透過 `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) 存取可旋轉的容器，以便放置你的 UI 元素。
5. 建立 UI 元素：在容器上使用標準的 LVGL 函式（`lv_label_create` 等）。
6. 訂閱數值：若螢幕需要即時資料（例如位置），請使用 `onFileEntryUpdate` 風格的回呼函式訂閱 `esp3dTftValues` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. 設定清理：在螢幕物件上加入 `LV_EVENT_DELETE` 回呼函式以處理銷毀。若使用標準的轉場模式，請使用 `ESP3D_TRANSITION_START` 或 `ESP3D_CLEANUP_TIMER_BODY` 巨集 [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

來源：[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## 元件整合

螢幕通常會使用專屬的元件。`GenericScreen` 的建構子會自動將自己註冊為 `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| 元件 | 類別 / 型別 | 用途 |
| --- | --- | --- |
| 虛擬按鈕 | `VirtualButtonsComponent` | 管理底部 3 個導覽／動作按鈕 [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| 清單選單 | `ListMenuScreen` | 可捲動清單（例如檔案瀏覽）的基底類別 [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| 狀態指示器 | `ConnectionStatusComponent` | 顯示網路／通訊狀態 [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### 設定虛擬按鈕

按鈕是在 `GenericScreen` 初始化期間進行設定 [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs`：`virtual_button_conf_t` 的陣列。
- `hardware_btn_id`：對應實體按鈕（0、1、2）。
- `updateButtonsStyles()`：主題變更時更新按鈕的外觀 [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

來源：[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## 生命週期與清理

每個畫面都必須實作清理機制，通常由 `LV_EVENT_DELETE` 觸發。

畫面清理流程

```mermaid
flowchart TD
    EVENT["已觸發 LV_EVENT_DELETE"]
    UNSUB["取消訂閱 esp3dTftValues"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["刪除 screen_instance"]
    RESET["將靜態指標設為 nullptr"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

`GenericScreen` 中的 `prepareForDestruction()` 方法負責將元件從 `UIManager` 注销，並清理虛擬按鈕 [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)。某些特定畫面（例如 `files_screen`）會延伸此行為，以停止計時器（如 `watchdog_timer`）並清空緩衝區 [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

來源：[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## 翻譯整合

文字絕不應寫死在程式碼中。請使用 `ESP3DTranslationService` 與 `ESP3DLabel` 列舉。

1. 定義 Label：在 `.inc` 定義檔（例如 `esp3d_translations_defs.inc`）中新增 label 定義。
2. 產生 Enum：`ESP3D_TR_DEF` 巨集會在 `ESP3DLabel` 中產生對應的列舉值 [main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. 實作 Fallback：確認該字串已加入英文 fallback 資料表 `kEnglishTexts` [main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. 取得文字：在你的畫面中，使用 `esp3d_translations_english(ESP3DLabel::label_name)` 來取得文字 [main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

來源：[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
