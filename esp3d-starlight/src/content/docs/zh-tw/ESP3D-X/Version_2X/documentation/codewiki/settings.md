---
title: "設定模組"
---

# 設定模組

## 簡介

設定模組為 Pibot CNC 手持控制器提供完整的設定介面。它由兩個互補的畫面組成——放射狀的 **Settings Screen** 與可捲動的 **Settings List Screen**——兩者共同提供所有可設定參數，從 UI 外觀到 CNC 傳輸細節與點動（jog）運動調校。

兩個畫面都完全執行於 LVGL Core 1 之上，並遵循手持控制器的標準畫面生命週期：`create()` → 使用中 → `prepareForDestruction()` → LVGL `LV_EVENT_DELETE` 自動清理。所有變更都會透過 `ESP3DSettings`（`esp3dXsettings`）儲存至 NVS，並立即生效，或在下次重新啟動後生效，實際時機依各設定項目的說明而定。

---

## 架構總覽

```mermaid
graph TD
    main_screen["主畫面\n(main_screen.cpp)"]
    settings["設定畫面\n(settings_screen.cpp)\nCircularMenuScreen"]
    settings_list["設定清單畫面\n(settings_list_screen.cpp)\nListMenuScreen"]

    %% Sub-screens launched FROM Settings Screen
    languages["語言畫面"]
    output_selection["輸出選擇畫面"]
    baudrate["鮑率畫面"]
    wifi_scan["WiFi 掃描畫面"]
    scan_bt["BT 掃描畫面"]
    server_scan["伺服器掃描畫面"]
    message_box["訊息方塊畫面\n(確認對話框)"]

    %% Sub-screens launched FROM Settings List Screen
    polling["輪詢畫面"]
    screen_timeout["螢幕逾時畫面"]
    input_screen["輸入畫面\n（文字／數字／PIN）"]

    main_screen -->|導覽至設定| settings
    settings -->|返回上一頁| main_screen
    settings -->|設定編輯器區段| settings_list
    settings -->|語言區段| languages
    settings -->|輸出選擇區段| output_selection
    settings -->|輸出設定（serial/uart_ext）| baudrate
    settings -->|輸出設定（WiFi socket/ws）| wifi_scan
    settings -->|輸出設定（BT）| scan_bt
    settings -->|伺服器掃描區段| server_scan
    settings -->|重設／恢復出廠確認| message_box

    settings_list -->|返回上一頁| settings
    settings_list -->|"輪詢"| polling
    settings_list -->|"螢幕逾時"| screen_timeout
    settings_list -->|"檔案副檔名 / WiFi SSID / 等"| input_screen
    settings_list -->|"忽略 WiFi / 忽略藍牙 確認"| message_box
```

---

## 元件關係

```mermaid
graph LR
    subgraph 設定模組
        SS["SettingsScreen\n(CircularMenuScreen)"]
        SLS["SettingsListScreen\n(ListMenuScreen)"]
    end

    subgraph UI 框架
        CMScreen["CircularMenuScreen\n（基底類別）"]
        LMScreen["ListMenuScreen\n（基底類別）"]
        CMComp["CircularMenuComponent"]
        VBComp["VirtualButtonsComponent"]
    end

    subgraph 狀態疊層
        ConnStatus["ConnectionStatusComponent"]
        FwStatus["FirmwareStatusComponent"]
    end

    subgraph 核心服務
        UIManager["UIManager\n(ui_manager)"]
        Settings["ESP3DSettings\n(esp3dXsettings)"]
        Trans["TranslationService"]
        Buzzer["esp3d_sound"]
    end

    SS --> CMScreen
    SS --> ConnStatus
    SS --> FwStatus
    SLS --> LMScreen
    CMScreen --> CMComp
    CMScreen --> VBComp
    SS --> UIManager
    SS --> Settings
    SS --> Trans
    SS --> Buzzer
    SLS --> UIManager
    SLS --> Settings
    SLS --> Trans
```

---

## 螢幕生命週期

兩個螢幕都實作了整個 UI 框架中一致採用的安全三階段生命週期模式：

```mermaid
sequenceDiagram
    participant Caller
    participant Screen
    participant LVGL

    Caller->>Screen: create()
    Screen->>LVGL: lv_obj_create() + 註冊元件
    Screen->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    Screen->>UIManager: registerScreen()

    Note over Screen: 使用中

    Caller->>Screen: 透過 ESP3D_TRANSITION_START 執行 navigateTo(target)
    Screen->>Screen: cleanup_timer_cb() 觸發
    Screen->>Screen: prepareForDestruction()
    Screen->>LVGL: lv_scr_load_anim(next_screen)
    LVGL-->>Screen: LV_EVENT_DELETE 觸發
    Screen->>Screen: onScreenDestroy() - 刪除 C++ 物件
    Screen->>UIManager: unregisterScreen()
```

---

## 子模組

| 子模組 | 檔案 | 基底類別 | 用途 |
|---|---|---|---|
| [設定畫面](settings_settings_screen.md) | `settings_screen.cpp` | `CircularMenuScreen` | 放射狀功能表中心 — UI 偏好設定、主題、輸出路由 |
| [設定清單畫面](settings_settings_list_screen.md) | `settings_list_screen.cpp` | `ListMenuScreen` | 可捲動的清單編輯器 — 點動（jog）微調、網路認證、功能開關 |

---

## 設定畫面 — 高階摘要

**設定畫面**（`settingsScreen` 命名空間）是從主畫面進入的主要入口。它呈現一個 `CircularMenuScreen`（放射狀圖示功能表），其區塊會依建置功能進行條件式編譯。

### 功能表區塊（編譯時期條件式）

| 區塊 | 功能防護 | 動作 |
|---|---|---|
| 鎖定 UI | — | 切換手持器鎖定按鈕的顯示與隱藏 |
| 音效 | `ESP3D_BUZZER_FEATURE` | 切換蜂鳴器開／關 |
| 旋轉 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | 編碼器調整畫面方向（0°/90°/180°/270°） |
| 背光 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 編碼器調整亮度 0–100% |
| 語言 | — | 導覽至語言畫面 |
| 主題 | — | 編碼器循環切換可用的 UI 主題（即時預覽） |
| 重設設定 | — | 確認 → `esp3dXsettings.reset()` → 重新啟動 |
| 出廠重開 | `ESP3D_FACTORY_FEATURE` | 確認 → 開機進入出廠分割區 → 重新啟動 |
| 設定編輯器 | — | 導覽至設定清單畫面 |
| 輸出選取 | BT/WiFi/UART Ext 建置版本 | 導覽至輸出選取畫面 |
| 輸出設定 | — | 依情境而定：鮑率／WiFi 掃描／BT 掃描 |
| 伺服器掃描 | `ESP3D_IP_CNC_CLIENT_FEATURE` | 導覽至伺服器掃描畫面 |

### 編碼器模式

圓形功能表除了正常的區塊導覽之外，還支援三種特殊的編碼器子模式：

- `ESP3D_ENCODER_THEME` — 循環切換主題；在確認前即時預覽顏色
- `ESP3D_ENCODER_ROTATION` — 以 ±90° 為步進旋轉 `pending_orientation_`；於 Back/OK 時確認或取消
- `ESP3D_ENCODER_BACKLIGHT` — 以 5% 為增量調整亮度；確認後儲存至 NVS

完整細節請參見[設定畫面](settings_settings_screen.md)。

---

## 設定清單畫面 — 高階摘要

**設定清單畫面**（`settingsListScreen` 命名空間）是一個可捲動的 `ListMenuScreen`，可從設定編輯器區塊進入。它提供兩類設定：

### 導覽設定（會開啟子畫面或對話框）

- 輪詢間隔、畫面逾時、檔案副檔名
- 網路認證：WiFi SSID／密碼／清除、BT PIN／BLE passkey／清除 BT Host
- IP/WebSocket 傳輸：伺服器位址、伺服器連接埠、WebSocket 路徑
- 各軸的 Jog 步距與 Jog 進給速率（X/Y/Z/A/B/C）

### 切換設定（就地勾選開／關）

- 已啟用巨集、已啟用探測頭、已啟用換刀
- 略過安全焦點、MPG 模式（僅限 grblHAL）、交換 RX/TX

清單會透過 `last_selected_index` 在導覽之間保留捲動位置。軸名稱會遵循 grblHAL 的 `$376` UVW 命名可觀察變數（`axis_names`）。

完整細節請參見[設定清單畫面](settings_settings_list_screen.md)。

---

## 資料流

```mermaid
flowchart TD
    NVS[("NVS\n(ESP3DSettings)")]
    User["使用者輸入\n(觸控 / 編碼器 / 按鈕)"]

    subgraph 設定畫面
        SS_Read["讀取目前數值\n(蜂鳴器、主題、背光…)"]
        SS_Write["寫入更新後的數值\n(切換 / 編碼器確認)"]
    end

    subgraph 設定清單畫面
        SLS_Read["讀取設定值\n(點動步進、WiFi SSID…)"]
        SLS_Write["寫入設定值\n(於 OK 回呼時)"]
    end

    NVS -->|"load on create"| SS_Read
    NVS -->|"load on create"| SLS_Read
    User --> SS_Read
    User --> SLS_Read
    SS_Write -->|"writeByte / writeString"| NVS
    SLS_Write -->|"writeByte / writeString\n/ writeUint32"| NVS
```

---

## 整合點

| 系統 | 使用畫面 | 用途 |
|---|---|---|
| `ESP3DSettings`（`esp3dXsettings`） | 兩個畫面 | 讀取／寫入所有永久設定值 |
| `UIManager`（`ui_manager`） | 兩個畫面 | 主題、方向、畫面註冊、覆蓋層錨定 |
| `ESP3DTranslationService` | 兩個畫面 | 所有標籤於渲染時進行翻譯 |
| `esp3d_sound` | 設定畫面 | 音效開關＋聽覺回饋 |
| `ESP3DCommands` | 設定清單畫面 | 偵測目前使用的傳輸類型，以決定條件式項目 |
| `ConnectionStatusComponent` | 設定畫面 | 即時傳輸狀態覆蓋層 |
| `FirmwareStatusComponent` | 設定畫面 | 即時 CNC 韌體狀態覆蓋層 |
| `messageBoxScreen` | 兩個畫面 | 確認對話框（重設、恢復出廠、清除 WiFi／藍牙） |
| `inputScreen` | 設定清單畫面 | 用於憑證與點動值的文字／數字／PIN 編輯器 |
| `macroManager` | 設定清單畫面 | 當巨集開關變更時載入／清除巨集清單 |

---

## 相關文件

- [UI Framework Core](ui_core.md) — 基礎畫面類別（`CircularMenuScreen`、`ListMenuScreen`）
- [UI Components](ui_components.md) — `CircularMenuComponent`、`VirtualButtonsComponent`、`ListMenuComponent`
- [Common Screens](common_screens.md) — `inputScreen`、`messageBoxScreen`、`languagesScreen`、`baudrateScreen`
- [CNC Shared Screens](cnc_shared.md) — 同層畫面：主畫面、點動、狀態、巨集、韌體狀態
- [Core Platform](esp3d_core.md) — `ESP3DSettings`、`ESP3DValues`、`UIManager`
- [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — 畫面系統架構
- [docs/architecture/screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — 畫面切換的安全模式
