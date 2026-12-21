---
title: "入口點模組"
---

# 入口點模組

## 總覽

**入口點（entry point）**模組是 ESP-IDF 執行期與整個 ESP3D-X 韌體之間的單一檔案橋樑。它由 `main/main.cpp` 組成，其中只包含 ESP-IDF 所要求的必要函式 `app_main()`。所有實際的開機邏輯都會立即委派給 `ESP3DX::begin()`，使這個模組成為一個薄、但在架構上極為重要的閘門。

```cpp
// main/main.cpp  — the complete file
static ESP3DX myTft;
extern "C" void app_main(void) { myTft.begin(); }
```

`ESP3DX` 類別（定義於 `main/core/includes/esp3d_x.h`，實作於 `main/core/esp3d_x.cpp`）以嚴格的相依順序協調每個子系統的啟動。對於任何處理開機行為、功能開關或記憶體預算的人員而言，理解這個順序至關重要。

---

## 架構

### 在系統中的位置

```mermaid
graph TD
    ESPIDF["ESP-IDF 執行期\n(FreeRTOS 排程器啟動)"]
    MAIN["main/main.cpp\napp_main()"]
    ESP3DX["ESP3DX::begin()\nmain/core/esp3d_x.cpp"]

    BOARD["BSP：board_init()\nboards/&lt;target&gt;/components/bsp/"]
    NVS["NVS 快閃\n設定保存"]
    SETTINGS["ESP3DSettings\n以 NVS 為後端的設定"]
    FS["Flash 檔案系統\nFlash + 選擇性 SD"]
    VALUES["ESP3DValues\n可觀察的系統狀態"]
    UI["ESP3DXUi → tft_ui_task\nCore 1 上的 LVGL"]
    STREAM["ESP3DXStream\nGCode 管線"]
    NETWORK["ESP3DXNetwork → networkTask\nCore 0 上的 WiFi / BT"]

    ESPIDF --> MAIN
    MAIN --> ESP3DX
    ESP3DX --> BOARD
    ESP3DX --> NVS
    NVS --> SETTINGS
    ESP3DX --> FS
    ESP3DX --> VALUES
    ESP3DX --> UI
    ESP3DX --> STREAM
    ESP3DX --> NETWORK
```

`app_main()` is called once by the ESP-IDF scheduler on **Core 0** after all hardware peripherals are ready. It is a `C`-linkage symbol (`extern "C"`) because the ESP-IDF startup code is C, while the firmware is C++.

---

## 元件關聯性

```mermaid
graph LR
    MAIN["main/main.cpp"]
    X["esp3d_x.h / esp3d_x.cpp\nESP3DX"]
    LOG["esp3d_log\n序列日誌後端"]
    BSP["board_init.h\nBSP（開發板專屬）"]
    NVS_LIB["nvs_flash (ESP-IDF)"]
    SETTINGS["esp3d_settings.h\nESP3DSettings"]
    FS["esp3d_flash.h / esp3d_sd.h\n檔案系統"]
    UPDATE["esp3d_update_service.h\nOTA 與資源更新"]
    VALUES["esp3d_values.h\nESP3DValues"]
    TRANS["esp3d_translation_service.h\n翻譯"]
    UI["esp3d_x_ui.h\nESP3DXUi"]
    STREAM["esp3d_x_stream.h\nESP3DXStream"]
    NET["esp3d_x_network.h\nESP3DXNetwork"]
    BUZZER["esp3d_sound.h"]
    SENSOR["esp3d_sensor.h"]
    LUA["EspLuaEngine"]
    CAM["camera.h"]

    MAIN -->|"建立實體並\n呼叫 begin()"| X
    X --> LOG
    X --> BSP
    X --> NVS_LIB
    X --> SETTINGS
    X --> FS
    X --> UPDATE
    X --> VALUES
    X --> TRANS
    X --> UI
    X --> STREAM
    X --> NET
    X -.->|"#if ESP3D_BUZZER_FEATURE"| BUZZER
    X -.->|"#if ESP3D_SENSOR_FEATURE"| SENSOR
    X -.->|"#if ESP3D_LUA_INTERPRETER_FEATURE"| LUA
    X -.->|"#if ESP3D_CAMERA_FEATURE"| CAM
```

虛線代表由 CMake 功能旗標控制的**編譯期選擇性**子系統。

---

## 初始化順序（開機流程）

`ESP3DX::begin()` 在主任務（Core 0）上執行，並遵循嚴格的順序。標記為 `[optional]` 的步驟只有在對應的 CMake 功能旗標啟用時才會被編入。

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 執行期
    participant MAIN as app_main()
    participant X as ESP3DX::begin()
    participant BSP as board_init()
    participant NVS as nvs_flash
    participant SET as ESP3DSettings
    participant FS as Flash / SD 檔案系統
    participant UPD as UpdateService
    participant VAL as ESP3DValues
    participant UI as ESP3DXUi
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>MAIN: app_main() [Core 0]
    Note over MAIN: ESP3DX 建構子 → esp3d_log_init()
    MAIN->>X: myTft.begin()

    X->>NVS: nvs_flash_init() [若損毀則抹除]
    X->>BSP: board_init() [LCD、觸控、LVGL tick]
    X->>SET: isValidSettingsNvs() → 讀取或 reset()

    Note over X: [選擇性] Buzzer、Lua、Sensor、USB、Camera

    X->>FS: flashFs.begin()
    X->>FS: sd.begin() [選擇性：SD_CARD_FEATURE]

    X->>UPD: detect() [選擇性：UPDATE_FEATURE]
    Note over UPD: 掃描 SD 上的韌體／設定／資源 — 尚未套用

    X->>VAL: esp3dXValues.initialize()

    X->>UI: esp3dTranslationService.begin() + esp3dXui.begin() [選擇性：DISPLAY_FEATURE]
    Note over UI: 在 Core 1 上產生 tft_ui_task（LVGL 迴圈）

    alt 有待套用的更新 [UPDATE_FEATURE]
        X->>UI: waitFirstFrameRendered(3000ms)
        X->>UPD: begin() → 套用更新並重新啟動
        Note over X: 回傳 false — 系統重新啟動
    else 無更新
        X->>STR: esp3dXstream.begin() [GCode 管線]
        X->>NET: esp3dXnetwork.begin() [選擇性：WIFI 或 BT]
        Note over NET: 在 Core 0 上產生 networkTask
        X-->>MAIN: return true
    end
```

### 關鍵觀察

| Step | Notes |
|---|---|
| `esp3d_log_init()` | Called in the `ESP3DX` **constructor**, before `begin()`. The serial log backend is active from the very first line. |
| `board_init()` | BSP-specific. Initializes the display panel, touch controller, LVGL tick timer, and any board-specific GPIO. See [Board Support Packages documentation](Board_Support_Packages.md). |
| NVS validation | If NVS is corrupt or version-mismatched, `ESP3DSettings::reset()` is called to restore factory defaults before anything else reads from settings. |
| `esp3dXValues.initialize()` | Always runs regardless of the display feature flag. Network and CNC code may call `set_value` / `get_value` even on headless builds. |
| `esp3dXui.begin()` | Returns immediately after spawning `tft_ui_task`. The UI runs independently on **Core 1**. The calling task only blocks when an update is pending. |
| Update path | If an update is detected, `begin()` waits for the update screen to become visible (`waitFirstFrameRendered`), applies the update, then **returns `false`**. The system reboots. The normal boot path never executes. |
| `esp3dXnetwork.begin()` | Spawns `networkTask`, which initializes the TCP/IP stack (`esp_netif_init`) and starts WiFi or Bluetooth depending on build configuration. WiFi and Bluetooth are mutually exclusive (hardware constraint). |

---

## Feature-Gate Summary

The entry point's behavior changes significantly depending on compile-time flags set in `CMakeLists.txt`:

```mermaid
graph TD
    FLAGS["CMake 功能旗標"]
    DISPLAY["ESP3D_DISPLAY_FEATURE\n→ UI 任務、翻譯、\n  更新螢幕"]
    UPDATE["ESP3D_UPDATE_FEATURE\n→ SD 更新偵測與\n  正常啟動前套用"]
    WIFI["ESP3D_WIFI_FEATURE\n→ 含 TCP/IP 堆疊的 networkTask"]
    BT["ESP3D_BT_SERIAL_FEATURE /\nESP3D_BT_BLE_FEATURE\n→ 含藍牙的 networkTask\n（與 WiFi 互斥）"]
    SD["ESP3D_SD_CARD_FEATURE\n→ SD 檔案系統初始化、更新偵測"]
    USB["ESP3D_USB_SERIAL_FEATURE\n→ USB OTG 主機初始化／解除初始化"]
    BUZZER["ESP3D_BUZZER_FEATURE\n→ 聲音模組（esp3d_sound）"]
    SENSOR["ESP3D_SENSOR_FEATURE\n→ sensor.begin()"]
    LUA["ESP3D_LUA_INTERPRETER_FEATURE\n→ lua_interpreter.begin()"]
    CAM["ESP3D_CAMERA_FEATURE\n→ camera.begin()"]

    FLAGS --> DISPLAY
    FLAGS --> UPDATE
    FLAGS --> WIFI
    FLAGS --> BT
    FLAGS --> SD
    FLAGS --> USB
    FLAGS --> BUZZER
    FLAGS --> SENSOR
    FLAGS --> LUA
    FLAGS --> CAM
```

巨集定義請見 `cmake/features.cmake`，互斥規則（例如 WiFi + BT、socket client + WebUI）請見 `cmake/sanity_check.cmake`。

**`main/CMakeLists.txt` 原始碼（a14）：**

- `TFT_UI_SERVICE` 搭配 `UI_TIER` = `SMALL` 時只編譯 `display/small_ui`（1.47" 面板專用的獨立儀表板，不含 pendant UI 的任何內容）；其他任何 tier 都會編譯完整的 pendant UI。
- `USB_CDC_DEVICE_SERVICE` 會加入 `modules/usb_cdc_device`（USB CDC 裝置端用戶端，請見 [Communication_Transports.md](Communication_Transports.md)）。
- `ESP3D_LOG_BACKEND` = 5 會加入 `modules/log/usb_cdc`（請見 [logging_backends.md](logging_backends.md)）。

---

## 開機後的 FreeRTOS 任務拓撲

`begin()` 成功完成後，系統會穩定為以下的任務配置：

```mermaid
graph LR
    subgraph "核心 0"
        MAIN_TASK["主要任務\n(app_main 返回後，\n任務即被刪除)"]
        NET_TASK["networkTask\n(ESP3DXNetwork)"]
        STREAM_TASK["streamTask\n(ESP3DXStream)"]
        SERIAL_TASK["esp3d_serial_rx_task\n(選擇性)"]
        USB_TASK["usb_lib_task\n(選擇性)"]
        CAM_TASK["攝影機任務\n(選擇性)"]
    end

    subgraph "核心 1"
        UI_TASK["tft_ui_task\n(LVGL 處理常式)"]
    end

    subgraph "共用狀態"
        VALUES_SYS["ESP3DValues\n(以 mutex 保護)"]
        SETTINGS_SYS["ESP3DSettings\n(NVS)"]
    end

    NET_TASK <--> VALUES_SYS
    STREAM_TASK <--> VALUES_SYS
    UI_TASK <--> VALUES_SYS
    NET_TASK <--> SETTINGS_SYS
    UI_TASK <--> SETTINGS_SYS
```

> ⚠️ **Critical constraint**: LVGL is single-threaded and runs exclusively on **Core 1** inside `tft_ui_task`. All other tasks must never call LVGL APIs directly. Shared data is exchanged through `ESP3DValues` (observable, mutex-protected). See [UI Framework & Screens documentation](UI_Framework_and_Screens.md) for the full LVGL threading model.

---

## 開機路徑更新細節

When a firmware or resource update is detected on the SD card, the boot sequence diverges from normal operation:

```mermaid
flowchart TD
    A["begin() 開始"] --> B[FS + SD 初始化]
    B --> C{SD 可用？}
    C -- 否 --> D[跳過更新偵測]
    C -- 是 --> E["UpdateService::detect()"]
    E --> F{找到更新？}
    F -- 否 --> D
    D --> G["esp3dXValues.initialize()"]
    G --> H["esp3dXui.begin()"]
    H --> I["esp3dXstream.begin()"]
    I --> J["esp3dXnetwork.begin()"]
    J --> K[return true - 正常運作]

    F -- 是 --> L["esp3dXValues.initialize()"]
    L --> M["esp3dXui.begin()\n顯示 update_screen"]
    M --> N[waitFirstFrameRendered 3000ms]
    N --> O["UpdateService::begin()\n套用韌體 / 資源 / 設定"]
    O --> P{成功？}
    P -- 是 --> Q[waitUpdateCompletionRendered\n+ 固定延遲]
    P -- 否 --> Q
    Q --> R[系統重啟]
    R --> A
```

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [核心平台與基礎設施](Core_Platform_and_Infrastructure.md) | 定義 `ESP3DX`、`ESP3DSettings`、`ESP3DValues`、`ESP3DCommands`，以及開機時初始化的記錄系統 |
| [開發板支援套件](Board_Support_Packages.md) | `board_init()` 在 `begin()` 中直接呼叫 — 為每個硬體目標提供顯示、觸控與 LVGL tick |
| [UI 框架與畫面](UI_Framework_and_Screens.md) | `ESP3DXUi::begin()` 啟動 LVGL 任務；入口點以 `waitFirstFrameRendered` 為更新流程把關 |
| [CNC 韌體整合](CNC_Firmware_Integration.md) | `ESP3DXStream::begin()` 在更新檢查之後啟動 GCode 管線任務 |
| [網路與 Web 服務](Network_and_Web_Services.md) | `ESP3DXNetwork::begin()` 產生網路任務（WiFi 或 Bluetooth，於建置時互斥） |
| [儲存與設定](Storage_and_Configuration.md) | Flash 與 SD 檔案系統在 `begin()` 中較早初始化，早於任何會讀取檔案的服務 |
| [硬體週邊驅動程式](Hardware_Peripheral_Drivers.md) | 低階驅動程式，供 `board_init()` 用於顯示、觸控、編碼器與蜂鳴器 |
