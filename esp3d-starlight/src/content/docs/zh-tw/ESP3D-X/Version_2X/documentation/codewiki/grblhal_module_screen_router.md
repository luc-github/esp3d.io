---
title: "grblHAL 模組 — 螢幕路由器"
---

# grblHAL 模組 — 螢幕路由器

**grblHAL 螢幕路由器**是在 grblHAL 韌體變體中建立所有 UI 螢幕的唯一進入點。它實作了*工廠模式*（Factory pattern）：呼叫端提供一個 `ESP3DScreenType` 列舉值，路由器便委派給對應螢幕命名空间的 `create()` 函式。所有控制可選功能螢幕（藍牙、Wi-Fi、伺服器掃描、亮度、OTA 更新）的條件式編譯保衛式（conditional-compilation guards）都集中在這裡 —— 其他程式碼不需要知道實際編入了哪些螢幕類型。

---

## 目錄

1. [模組總覽](#1-模組總覽)
2. [架構位置](#2-架構位置)
3. [元件參考](#3-元件參考)
4. [螢幕類型目錄](#4-螢幕型錄)
5. [派送流程](#5-分派流程)
6. [受功能開關控制的螢幕](#6-依功能開關啟用的畫面)
7. [與 grbl 螢幕路由器的關係](#7-與-grbl-screen-router-的關係)
8. [資料流圖](#8-資料流圖)
9. [相依性](#9-相依性)
10. [設計規則與限制](#10-設計規則與限制)

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **原始檔** | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| **標頭檔** | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| **公開 API** | `void createScreen(ESP3DScreenType screen_type)` |
| **CNC 目標** | grblHAL |
| **LVGL 執行緒** | Core 1 —— 僅可從 LVGL 任務中呼叫 |

路由器的整體執行期行為就是對 `ESP3DScreenType` 列舉做一個 `switch` 敘述。每個 `case` 會呼叫對應命名空间的 `create()` 函式後返回。路由器本身不持有任何螢幕狀態。

---

## 2. 架構位置

路由器位於 **UI 框架**（UIManager、螢幕生命週期）與 **grblHAL 專屬螢幕實作**之間的邊界上。

```mermaid
flowchart TD
    A[UIManager\nesp3d_ui.h] -->|"createScreen()"| B[grblHAL 螢幕路由\nesp3d_screen_type.cpp]

    B --> C[共用螢幕\nscreens/]
    B --> D[CNC 共用螢幕\ncnc/screens/]
    B --> E[grblHAL 專屬螢幕\ncnc/grblhal/screens/]

    C --> C1[splash / main / settings\nlanguages / baudrate\npolling / update …]
    D --> D1[status / gc_state / jog / macros\nfirmware_status / settings_list\ninformation]
    E --> E1[change_tool\nprobe\nfiles]

    style B fill:#2d6a9f,color:#fff
```

> **另請參見**
> - [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — 在此接線整合的 `connection_status` 畫面元件
> - [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — `change_tool` 畫面
> - [grblhal_module_files.md](grblhal_module_files.md) — `files` 畫面
> - [grblhal_module_probe.md](grblhal_module_probe.md) — `probe` 畫面
> - [grbl_module_screen_router.md](grbl_module_screen_router.md) — grbl 的對應版本（結構相同）

---

## 3. 元件參考

### `ESP3DScreenType` 列舉（`esp3d_screen_type.h`）

一個以 `uint8_t` 為底層的列舉類別（enum class），為系統中每一種可能的畫面命名。grblHAL 與 grbl 兩個路由器共用同一個列舉；每個路由器只會編譯其功能旗標（feature flag）為啟用狀態的那些 `case` 分支。

```cpp
enum class ESP3DScreenType : uint8_t {
    none = 0,
    splash, main, settings, information, languages,
#if (ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE)
    scan_bt,
#endif
    baudrate, change_tool, probe, macros, files, jog, status, gc_state,
    output_selection, message_box, polling, screen_timeout,
    input, range_editor, settings_list, firmware_status, connection_status,
#if ESP3D_WIFI_FEATURE
    wifi_scan,
#endif
#if ESP3D_IP_CNC_CLIENT_FEATURE
    server_scan,
#endif
#if ESP3D_UPDATE_FEATURE
    update,
#endif
    empty
};
```

### `ComponentType` 列舉（`esp3d_screen_type.h`）

列舉註冊於 `UIManager` 中可重複使用的子元件。整個畫面系統都會使用到，但**不會**由路由器本身進行派發。

```cpp
enum class ComponentType : uint8_t {
    none = 0,
    generic_screen, circular_menu_screen, virtual_buttons,
    circular_menu, list_menu, list_menu_screen,
    connection_status, firmware_status, message_box, panel
};
```

### `createScreen(ESP3DScreenType screen_type)` (`esp3d_screen_type.cpp`)

此模組唯一的公開函式。

| 面向 | 詳細說明 |
|---|---|
| **簽章** | `void createScreen(ESP3DScreenType screen_type)` |
| **執行緒** | 必須在 LVGL 任務執行緒（Core 1）上呼叫 |
| **副作用** | 會呼叫某個畫面命名空間的 `create()`，該函式會配置 LVGL 物件 |
| **錯誤路徑** | 未知的列舉值 → `esp3d_log_e()` + 回退至 `mainScreen::create()` |
| **日誌** | 進入時：`esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type))` |

**`connection_status` 特殊情況** — 這是唯一會將設定結構傳遞給 `create()` 的 `case`：

```cpp
case ESP3DScreenType::connection_status: {
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

此韌體變體的回傳目標已硬性設為 `settings`。

### `SCREEN_STR(index)` 巨集（`esp3d_screen_type.h`）

這是編譯時期的輔助工具，會將 `ESP3DScreenType` 值對應成可供人閱讀的字串，供記錄（logging）使用。只有在啟用 `ESP3D_LOG` 時才會定義。

---

## 4. 螢幕型錄

下表列出 grblHAL 路由器分派的每個 `case`、其調用的命名空間，以及擁有該螢幕實作的來源模組。

| `ESP3DScreenType` | 調用的命名空間 | 所屬模組／文件 |
|---|---|---|
| `splash` | `splashScreen` | [common_screens](grblhal_module.md) |
| `main` | `mainScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `settings` | `settingsScreen` | [cnc_shared / settings](grblhal_module.md) |
| `settings_list` | `settingsListScreen` | [cnc_shared / settings](grblhal_module.md) |
| `information` | `informationScreen` | [cnc_shared / navigation_screens](grblhal_module.md) |
| `languages` | `languagesScreen` | [common_screens](grblhal_module.md) |
| `baudrate` | `baudrateScreen` | [common_screens](grblhal_module.md) |
| `polling` | `pollingScreen` | [common_screens](grblhal_module.md) |
| `status` | `statusScreen` | [cnc_shared / status_screen](grblhal_module.md) |
| `jog` | `jogScreen` | [cnc_shared / jog_screen](grblhal_module.md) |
| `macros` | `macrosScreen` | [cnc_shared / macro_system](grblhal_module.md) |
| `change_tool` | `changeToolScreen` | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) |
| `probe` | `probeScreen` | [grblhal_module_probe.md](grblhal_module_probe.md) |
| `files` | `filesScreen` | [grblhal_module_files.md](grblhal_module_files.md) |
| `connection_status` | `connectionStatusScreen` | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) |
| `output_selection` *（選用）* | `outputSelectionScreen` | [common_screens](grblhal_module.md) |
| `scan_bt` *（選用）* | `scanBTScreen` | [common_screens](grblhal_module.md) |
| `wifi_scan` *（選用）* | `wifiScanScreen` | [common_screens](grblhal_module.md) |
| `server_scan` *（選用）* | `serverScanScreen` | [common_screens](grblhal_module.md) |
| `screen_timeout` *（選用）* | `screenTimeoutScreen` | [common_screens](grblhal_module.md) |
| `update` *（選用）* | `updateScreen` | [common_screens](grblhal_module.md) |

> **未在此處分派：** `none`、`message_box`、`input`、`firmware_status`、`empty`
> 這些螢幕型別由其所屬的螢幕直接管理（模態覆蓋層、內嵌元件），永遠不會透過 `createScreen()` 提出要求。

---

## 5. 分派流程

```mermaid
flowchart TD
    CALLER["Caller\n(UIManager / screen transition)"]
    ENTRY["createScreen(screen_type)"]
    LOG["esp3d_log(SCREEN_STR)"]
    SWITCH{switch\nscreen_type}

    CALLER -->|ESP3DScreenType| ENTRY
    ENTRY --> LOG --> SWITCH

    SWITCH -->|main| S_MAIN["mainScreen::create()"]
    SWITCH -->|settings| S_SET["settingsScreen::create()"]
    SWITCH -->|settings_list| S_SETL["settingsListScreen::create()"]
    SWITCH -->|information| S_INFO["informationScreen::create()"]
    SWITCH -->|languages| S_LANG["languagesScreen::create()"]
    SWITCH -->|鮑率| S_BAUD["baudrateScreen::create()"]
    SWITCH -->|輪詢| S_POLL["pollingScreen::create()"]
    SWITCH -->|狀態| S_STAT["statusScreen::create()"]
    SWITCH -->|點動| S_JOG["jogScreen::create()"]
    SWITCH -->|巨集| S_MAC["macrosScreen::create()"]
    SWITCH -->|change_tool| S_CT["changeToolScreen::create()"]
    SWITCH -->|探測| S_PRB["probeScreen::create()"]
    SWITCH -->|檔案| S_FIL["filesScreen::create()"]
    SWITCH -->|啟動畫面| S_SPL["splashScreen::create()"]
    SWITCH -->|連線狀態| S_CONN["connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]
    SWITCH -->|"可選畫面\n（BT/WiFi/IP/OTA/亮度）"| S_OPT["optional screen::create()"]
    SWITCH -->|預設| S_DEF["esp3d_log_e + mainScreen::create()"]

    style S_CONN fill:#4a8,color:#fff
    style S_DEF fill:#a44,color:#fff
    style S_OPT fill:#886,color:#fff
```

---

## 6. 依功能開關啟用的畫面

部分畫面會依據建置時的功能旗標（feature flag）有條件地編譯。路由器使用相同的功能旗標來納入或排除相對應的 `case` 分支。

```mermaid
flowchart LR
    subgraph "永遠編譯"
        A1[主畫面 / 設定 / 状态]
        A2[點動 / 探測 / 檔案]
        A3[巨集 / 更換刀具]
        A4[啟動畫面 / 資訊 / 語言]
        A5[鮑率 / 輪詢 / 設定清單]
        A6[連線狀態]
    end

    subgraph "ESP3D_BT_SERIAL_FEATURE\nor ESP3D_BT_BLE_FEATURE"
        B1[掃描藍牙]
    end

    subgraph "BT 或 WiFi 或 UART_EXT"
        B2[輸出選擇]
    end

    subgraph "ESP3D_WIFI_FEATURE"
        C1[WiFi 掃描]
    end

    subgraph "ESP3D_IP_CNC_CLIENT_FEATURE"
        D1[伺服器掃描]
    end

    subgraph "ESP3D_BRIGHTNESS_CONTROL_FEATURE"
        E1[螢幕逾時]
    end

    subgraph "ESP3D_UPDATE_FEATURE"
        F1[更新]
    end
```

`output_selection` 畫面會在下列**任一**旗標被設定時納入：
- `ESP3D_BT_SERIAL_FEATURE`
- `ESP3D_BT_BLE_FEATURE`
- `ESP3D_WIFI_FEATURE`
- `ESP3D_UART_EXT_FEATURE`

> **記憶體注意事項：** 在啟用藍牙的 ESP32 上，可用堆積記憶體可能降至約 10 KB。停用未使用服務的 Feature 旗標可同時減少二元檔案大小與執行時期的堆積記憶體佔用量。請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 7. 與 grbl Screen Router 的關係

grblHAL 與 grbl 的 router 在結構上完全相同。它們共用：
- 相同的 `ESP3DScreenType` 列舉與 `ComponentType` 列舉（定義於 `esp3d_screen_type.h`）
- 相同的 dispatched screen type 清單
- 相同的 feature 編譯條件保護

它們的差異僅在於各自前置宣告並呼叫的**畫面實作命名空間**：

| Screen | grbl router 呼叫 | grblHAL router 呼叫 |
|---|---|---|
| `change_tool` | `grbl/screens/change_tool_screen.cpp` | `grblhal/screens/change_tool_screen.cpp` |
| `probe` | `grbl/screens/probe_screen.cpp` | `grblhal/screens/probe_screen.cpp` |
| `files` | `grbl/screens/files_screen.cpp` | `grblhal/screens/files_screen.cpp` |

所有其他畫面（common 與 CNC 共用）對兩種 router 而言，都會解析到相同的實體 `.cpp` 編譯單元。

grbl 版本請參見 [grbl_module_screen_router.md](grbl_module_screen_router.md)。

---

## 8. 資料流圖

下圖顯示畫面切換請求的生命週期，從 UI 事件觸發到 LVGL 物件建立為止。

```mermaid
sequenceDiagram
    participant Screen as 目前畫面<br/>（例如 mainScreen）
    participant UIManager
    participant Router as createScreen()<br/>grblHAL 路由
    participant Target as 目標畫面<br/>namespace::create()
    participant LVGL as LVGL<br/>（核心 1）

    Screen->>UIManager: 要求轉換（ESP3DScreenType）
    UIManager->>UIManager: 排定以計時器為基礎的轉換
    note over UIManager: 安全的計時器模式 - 永遠不要<br/>在事件回呼中銷毀物件
    UIManager->>Router: createScreen(screen_type)
    Router->>Router: 記錄 + switch(screen_type)
    Router->>Target: create()
    Target->>LVGL: lv_obj_create() + 版面配置
    Target->>UIManager: registerScreen(type, lv_obj)
    LVGL-->>Target: 物件控制代碼
    Target-->>Router: （回傳）
    Router-->>UIManager: （回傳）
```

> **LVGL 執行緒限制：** `createScreen()` **必須**從 LVGL 任務（Core 1）呼叫。畫面物件絕不可在 ISR、Core 0 上的 FreeRTOS 任務，或 LVGL 事件回呼內部建立或銷毀。請使用 `lv_timer_create()` 來進行延後切換。
> 關於切換計時器（transition timer）模式，請參閱 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)。

---

## 9. 相依性

### 直接引入

| 標頭檔 | 用途 |
|---|---|
| `esp3d_screen_type.h` | `ESP3DScreenType` 列舉、`SCREEN_STR` 巨集、`createScreen` 宣告 |
| `esp3d_log.h` | `esp3d_log()` / `esp3d_log_e()` 記錄巨集 |
| `screens/connection_status_screen.h` | `ConnectionStatusScreenConfig` 結構體（除了模組自身的標頭檔之外，唯一的直接標頭檔引入） |

### 前置宣告的命名空間

路由器使用 C++ 命名空間前置宣告——不引入其他標頭檔——以將耦合降到最低。每個命名空間都会在連結階段解析到對應畫面的 `.cpp` 編譯單元。

```mermaid
graph LR
    R[grblHAL 畫面路由] -- "前置宣告" --> NS1[mainScreen]
    R -- "前置宣告" --> NS2[settingsScreen\nsettingsListScreen]
    R -- "前置宣告" --> NS3[statusScreen]
    R -- "前置宣告" --> NS4[jogScreen]
    R -- "前置宣告" --> NS5["changeToolScreen\n★ grblHAL 專屬"]
    R -- "前置宣告" --> NS6["probeScreen\n★ grblHAL 專屬"]
    R -- "前置宣告" --> NS7["filesScreen\n★ grblHAL 專屬"]
    R -- "前置宣告" --> NS8[macrosScreen]
    R -- "前置宣告" --> NS9["languagesScreen / baudrateScreen\npollingScreen / splashScreen\ninformationScreen / …"]

    style NS5 fill:#2d6a9f,color:#fff
    style NS6 fill:#2d6a9f,color:#fff
    style NS7 fill:#2d6a9f,color:#fff
```

### 執行期相依性（透過 UIManager）

路由器本身不会直接與 `UIManager` 互動。它所呼叫的 `create()` 函式會在內部呼叫 `UIManager::registerScreen()`。`UIManager` 的相關文件請參見 [ui_core 模組](grblhal_module.md)。

---

## 10. 設計規則與限制

### 將新畫面加入 grblHAL 路由器

1. 在 `esp3d_screen_type.h` 的 `ESP3DScreenType` 中**定義列舉值**。並同步修改 `screen_type_names[]` 除錯陣列（同一檔案、位於 `#if ESP3D_LOG` 區段內）。
2. 在 `esp3d_screen_type.cpp` 中**加入前置宣告**：
   ```cpp
   namespace myNewScreen {
       void create();
   }
   ```
3. **在 `createScreen()` 中新增一個 `case`**：
   ```cpp
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   ```
4. 若該畫面為選用功能，請**以 feature guard（功能保護）進行包覆**：
   ```cpp
   #if YOUR_FEATURE_FLAG
   case ESP3DScreenType::my_new_screen:
       myNewScreen::create();
       break;
   #endif
   ```
5. **實作 `myNewScreen::create()`**，並遵循 [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) 中所記錄的轉場計時器與 LVGL 生命週期模式。

### 不變式（Invariants）

| 規則 | 理由 |
|---|---|
| `createScreen()` 僅為「呼叫即返回」 | 路由器不保存任何狀態；所有畫面狀態都存放在該畫面自己的翻譯單元中 |
| 每個 `case` 都必須有 `break` | 若發生 fall-through，會連續呼叫兩個 `create()` 函式，產生重複的 LVGL 物件 |
| 未知的型別會回退到 `main` 並記錄錯誤日誌 | 避免在發生意料之外的列舉值時出現空白畫面 |
| `connection_status` 一律返回 `settings` | 這是在路由器層面強制執行的 grblHAL 變體策略；grbl 路由器也有相同的硬編碼行為 |
| 所有 `create()` 呼叫都發生在 Core 1 | LVGL 是單執行緒的；在 Core 0 存取會造成資料競爭（data race）與斷言失敗 |
| 所有條件式都使用大括號 `{}` | 日誌巨集（`esp3d_log`）在正式版本中會展開為空；若寫成 `if (cond) esp3d_log(...)` 就會變成 `if (cond) ;` —— 控制流程因而損壞 |

### LVGL 限制摘要

- 絕不可從 LVGL 事件回呼函式中直接呼叫 `createScreen()`。
- 一律使用 `lv_timer_create()` + `lv_timer_set_repeat_count(t, 1)` 來排程導航。
- 在事件情境中刪除畫面時，請使用 `lv_obj_del_async()`（而非 `lv_obj_del()`）。
- 在呼叫 `lv_obj_*` 之前先套用變更偵測，以避免不必要的重繪。

> 完整轉場規則：[`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
> 畫面架構總覽：[`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
> 日誌指南：[`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
