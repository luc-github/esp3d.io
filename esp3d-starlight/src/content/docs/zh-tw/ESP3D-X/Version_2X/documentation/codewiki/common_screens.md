---
title: "`common_screens` 模組總覽"
---

# `common_screens` 模組總覽

**路徑：** `main/display/screens`

## 目的

`common_screens` 模組為 Pibot CNC Pendant 提供完整、可重複使用且與韌體無關的 LVGL 畫面程式庫。它被劃分為六個子模組，共同涵蓋應用程式在 CNC 韌體專屬流程（FluidNC、grbl、grblHAL）之外所需的所有畫面。每個子模組都建立在此模組所定義的基礎設施之上，並遵循透過巨集（`ESP3D_TRANSITION_START`、`ESP3D_CLEANUP_TIMER_BODY`、`ESP3D_PREPARE_DESTRUCTION_GUARD`）強制執行的共用生命週期模式。

所有畫面都只在 **Core 1**（LVGL 任務）上執行，並使用基於計時器的兩階段銷毀機制，避免在事件回呼中刪除 LVGL 物件。

---

## 子模組摘要

| 子模組 | 路徑 | 主要畫面 |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`、`circular_menu_screen.h`、`list_menu_screen.h` | 所有畫面的基底類別 |
| `modal_dialog_screens` | `input_screen.h/cpp`、`message_box_screen.h/cpp` | 鍵盤輸入、確認／資訊對話框 |
| `network_scan_screens` | `wifi_scan_screen.cpp`、`scan_bt_screen.cpp`、`server_scan_screen.cpp` | WiFi AP、BT 裝置與 mDNS 伺服器的非同步掃描與選取 |
| `settings_selection_screens` | `baudrate_screen.cpp`、`polling_screen.cpp`、`screen_timeout_screen.cpp`、`output_selection_screen.cpp`、`languages_screen.cpp` | 會寫入 NVS 保存的預定義清單選擇器 |
| `connection_status_screen` | `connection_status_screen.h/cpp` | 互動式傳輸／CNC 連線診斷中心 |
| `system_lifecycle_screens` | `splash_screen.cpp`、`update_screen.cpp` | 開機啟動畫面與 SD 卡韌體／資源更新 |

---

## 架構

### 在 UI 架構中的位置

```mermaid
graph TD
    LVGL[LVGL - 核心 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← 本模組]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### 內部子模組相依性圖

```mermaid
graph TD
    SBI[螢幕基礎設施\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[模態對話框畫面\ninputScreen · messageBoxScreen]
    NSS[網路掃描畫面\nWiFi · 藍牙 · 伺服器]
    SSS[設定選項畫面\n鮑率 · 輪詢 · 逾時 · 輸出 · 語言]
    CSS[連線狀態畫面]
    SLS[系統生命週期畫面\n啟動畫面 · 更新]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|被使用於| NSS
    MDS -.->|被使用於| SSS
    MDS -.->|被使用於| CSS
```

### 類別階層

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : 例項化
    GenericScreen <.. messageBoxScreen : 例項化
    GenericScreen <.. connectionStatusScreen : 例項化
    GenericScreen <.. splashScreen : 原始 lv_obj（不使用 GenericScreen）
    GenericScreen <.. updateScreen : 例項化
    ListMenuScreen <.. baudrateScreen : 例項化
    ListMenuScreen <.. wifiScanScreen : 例項化
    ListMenuScreen <.. scanBTScreen : 例項化
    ListMenuScreen <.. serverScanScreen : 例項化
    ListMenuScreen <.. languagesScreen : 例項化
    CircularMenuScreen <.. mainScreen : 例項化（cnc_shared）
```

---

## 共用生命週期模式

Every screen in this module follows the same two-phase timer-based destruction pattern to comply with LVGL's single-thread constraint.

```mermaid
sequenceDiagram
    participant CB as 事件回呼（核心 1）
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: 已設定守衛，事件被封鎖
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → new GenericScreen
    Note over LVGL: lv_screen_load(next)（無動畫），<br/>然後同步執行 lv_obj_del(old)
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

沒有載入動畫（已移除），也沒有延遲刪除：請參閱
`docs/architecture/screen_transitions_flow.md` § *Old screen deletion*。

所有畫面共用的重要防護變數：

| 變數 | 角色 |
|---|---|
| `is_prepared_for_destruction_` | 在銷毀開始後封鎖重入 |
| `cleanup_executed_` | 使 `prepareForDestruction()` 具冪等性 |
| `transition_in_progress_`（static） | 防止可重入的畫面切換 |

---

## 子模組詳細說明

### `screen_base_infrastructure`

基礎層。提供三個基底類別，供專案中其他所有畫面使用：

- **`GenericScreen`**（`generic_screen.h`）— 擁有 LVGL 畫面物件、可旋轉的內容容器，以及一條 `VirtualButtonsComponent` 按鈕列。向 `UIManager` 註冊。
- **`CircularMenuScreen`**（`circular_menu_screen.h`）— 在 `GenericScreen` 之上加入放射狀區塊選擇器（`CircularMenuComponent`）。由 `main_screen` 與 `settings_screen` 使用。
- **`ListMenuScreen`**（`list_menu_screen.h`）— 在 `GenericScreen` 之上加入虛擬捲動清單（`ListMenuComponent`）。由所有以清單為基礎的畫面使用。

### `modal_dialog_screens`

兩個全螢幕覆層對話框，可從應用程式中的任何畫面呼叫：

- **`inputScreen`** — 可設定的鍵盤輸入（數字、英數字、PIN、分號分隔清單）。會驗證範圍、小數位數、長度，以及選擇性的前導零。
- **`messageBoxScreen`** — 具型別的對話框（`Information`、`Confirmation`、`Error`、`InformationWithAction`），最多可有三個動作按鈕。

兩者都使用**建立計時器鏈**（讓呼叫端能在對話框出現前完成銷毀）與**關閉計時器鏈**（安全地銷毀並導向其他畫面）。

### `network_scan_screens`

三個共用相同模式的非同步掃描與選取畫面：以 `ListMenuScreen` 為基礎、FreeRTOS 掃描任務（不在 LVGL 執行緒上）、250 ms 輪詢計時器，以及載入轉圈動畫。

- **`wifiScanScreen`** — 掃描 802.11 AP，處理三種 WiFi 驅動程式狀態，透過 `inputScreen` 提示輸入密碼，並導向 `connectionStatusScreen`。
- **`scanBTScreen`** — 掃描 BT Classic／BLE 裝置，支援 PIN 輸入，並有顯示剩餘掃描時間的倒數計時器。
- **`serverScanScreen`** — 透過 mDNS（`_telnet._tcp` 或 `_ws._tcp`）探索 CNC 伺服器，並防範重新連線時已知的 TLSF/lwIP 競態問題。

### `settings_selection_screens`

五個單一用途的清單選擇器，會立即寫入 NVS 並即時套用變更：

| 畫面 | 寫入的 NVS 鍵值 | 即時效果 |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`、`esp3d_radio_mode` | 即時切換或重新啟動 |
| `languagesScreen` | 目前的語言代碼 | `ui_manager.setLanguage()` — 不需重新啟動 |

### `connection_status_screen`

全螢幕診斷中心，並排顯示傳輸端與 CNC 伺服器的狀態，並根據目前的連線狀態字元（`C`、`T`、`A`、`?`、`.`）顯示會變化的自適應動作按鈕。訂閱 `ESP3DValues` 的 `connection_status` 與 `server_status` 值。提供驗證失敗時的 PIN／密碼重新輸入流程。

### `system_lifecycle_screens`

兩個涵蓋裝置運作生命週期的畫面：

- **`splashScreen`** — 開機時顯示；載入巨集、顯示 logo，並在 1 500 ms 後自動切換。使用原始 LVGL（不使用 `GenericScreen`），以將啟動時的堆積壓力降到最低。
- **`updateScreen`** — 當 SD 卡更新服務偵測到待處理的韌體、資源或設定檔時顯示。使用韌體內嵌字型（非 XIP），因為 `ui_resources` 分割區可能在畫面使用中時被抹除。進度透過 `ESP3DValues` 傳遞以維持執行緒安全（更新在 Core 0 執行，LVGL 在 Core 1 執行）。

---

## 主要相依性

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

---

## 核心元件文件

| 文件 | 內容 |
|---|---|
| `docs/architecture/screens_architecture.md` | 完整的畫面系統：`UIManager`、`ESP3DScreenType`、註冊、方向、完整生命週期 |
| `docs/architecture/screen_transitions_flow.md` | 基於計時器的安全切換模式；`ESP3D_TRANSITION_START`／`ESP3D_CLEANUP_TIMER_BODY` 巨集 |
| `docs/architecture/Input_system.md` | 實體編碼器、按鈕、開關、電位器導向虛擬按鈕的路由 |
| `docs/ui_resources/ui_style_guide.md` | `ThemeStyles` 架構、`apply*` 函式、各畫面樣式清單 |
| `docs/ui_resources/theme_palette.md` | 26 個語意色彩權杖（`ESP3D_*` 常數）、RGBA 格式、各主題的值 |
| `docs/guides/esp32_memory_constraints.md` | 堆積碎片化處理手冊；受限建置的記憶體配置規則 |
| `docs/features/feature_resource_matrix.md` | WiFi／BT／socket 用戶端的互斥關係；RAM 預算 |
| `docs/features/mdns.md` | mDNS 註冊服務（與 `serverScanScreen` 相關） |
| `docs/ui_resources/development.md` | `ui_resources` 分割區的二進位格式；SD 卡更新機制（與 `updateScreen` 和 `languagesScreen` 相關） |
| `docs/architecture/connection_management.md` | 傳輸端生命週期與連線狀態字元通訊協定 |

## 相關模組

- [network_scan_screens](network_scan_screens.md)


## 設計文件（儲存庫）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
