---
title: "cnc_shared"
---

# cnc_shared

## 總覽

**cnc_shared** 模組（`main/display/cnc/`）是手持盒韌體中共用的 CNC 使用者介面層。它實作了**三種受支援 CNC 韌體目標（FluidNC、grblHAL 與 grbl）共通**的每個畫面與元件，讓韌體專屬模組（[fluidnc_module](fluidnc_module.md)、[grbl_module](grbl_module.md)、[grblhal_module](grblhal_module.md)）只需要提供其協定專屬的行為（狀態解析、指令方言、檔案／探測工作流程）。

其內容包含：

- **應用程式畫面**（`screens/`）—— 面向操作者的 UI：點動（jogging）、即時狀態、巨集、設定、資訊與韌體狀態
- **韌體狀態元件**（`components/firmware_status.*`）—— 由即時數值系統供料的共用連線／狀態指示器
- **共用定義** —— `esp3d_firmware_states.h`（對應至顏色／標籤的標準機器狀態列舉）與 `esp3d_system_translations_defs.inc`（畫面翻譯）
- **各解析度資源**（`res_320_240/`、`res_480_272/`、`res_480_320/`、`res_800_480/`）—— 每種受支援顯示尺寸適用的字型、圖片與版面配置常數

> **上層模組：** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) —— cnc_shared 建於通用畫面框架（[ui_core](ui_core.md)、[ui_components](ui_components.md)）之上，並使用其提供的可重複使用元件（虛擬按鈕、圓形選單、清單選單、訊息方塊）。

---

## 架構總覽

```mermaid
flowchart TD
    MAIN["main_screen\n導覽中樞（圓形選單）"]
    JOG["jog_screen\n多軸點動"]
    STATUS["status_screen\n即時機器狀態"]
    MACROS["macros_screen + macro_manager\n使用者 G-code 巨集"]
    SETTINGS["settings_screen + settings_list_screen\n韌體設定"]
    INFO["information_screen\n系統資訊"]
    FWSTAT["firmware_status 元件\n連線與狀態指示器"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"狀態／連線回饋"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["韌體專屬模組"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"指令／查詢"| FW
    FW -->|"解析後的狀態回報"| FWSTAT
```

---

## 子模組

### [firmware_status](firmware_status.md) —— 韌體狀態元件

共用元件（`components/firmware_status.*`），負責追蹤所連線 CNC 韌體的狀態 —— 連線生命週期、機器狀態列舉（`esp3d_firmware_states.h`），以及在各畫面間重複使用的視覺狀態指示器。它會正規化各韌體目標所回報的內容，使 UI 在機器執行 FluidNC、grblHAL 或 grbl 時都能以相同方式反應。

### [status_screen](status_screen.md) —— 即時狀態畫面

操作者對機器的即時檢視：軸位置（工件／機器座標）、進給與主軸倍率覆寫、目前狀態，以及執行中工作的進度。它訂閱即時數值系統，因此會隨著韌體持續送出狀態回報而不斷更新 —— UI 本身不需要輪詢迴圈。

### [jog_screen](jog_screen.md) —— 點動畫面

多軸點動介面：軸選擇、點動距離段、連續與增量移動，以及速率控制。設計上可由觸控（虛擬按鈕）操作，也可由具實體旋編碼器／按鈕的板子操作，並在僅有觸控的板子上提供螢幕輸入模擬。

### [macro_system](macro_system.md) —— 巨集系統

使用者自訂的 G-code 巨集：`macro_manager.*` 處理具名巨集序列的儲存與執行，`macros_screen.*` 則提供清單選單 UI 以瀏覽、啟動與管理它們。巨集是透過與手動輸入相同的指令管線送至韌體。

### [settings](settings.md) —— 設定畫面

韌體設定管理：`settings_screen.*` 用於單一設定的編輯（含驗證），`settings_list_screen.*` 用於瀏覽韌體所公開的完整設定表（例如在 ESP3D 風格目標上透過 `ESP400` 指令）。數值在進入畫面時讀取，並透過目前使用的傳輸層寫回。

### [navigation_screens](navigation_screens.md) —— 導覽與資訊畫面

導覽主幹：`main_screen.*` —— 開機後顯示的中樞，所有功能畫面皆由此抵達（圓形選單）—— 以及 `information_screen.*`，其回報系統與韌體資訊（版本、IP 位址、建置選項）。

---

## 與韌體專屬模組的關係

cnc_shared 刻意**不含任何協定邏輯**。指令格式化、狀態回報解析、檔案傳輸、探測與換刀工作流程都放在各目標模組中：

- [fluidnc_module](fluidnc_module.md) —— FluidNC 目標（`main/display/cnc/fluidnc/`）
- [grbl_module](grbl_module.md) —— grbl 目標（`main/display/cnc/grbl/`）
- [grblhal_module](grblhal_module.md) —— grblHAL 目標（`main/display/cnc/grblhal/`）

共用畫面透過共用的 G-code 處理序與用戶端傳輸層發出指令並取用狀態（請參見 [gcode_host](gcode_host.md) 與 [Communication_Transports](Communication_Transports.md)），這正是單一畫面實作能服務三種韌體方言的原因。


## 設計文件（儲存庫）

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
