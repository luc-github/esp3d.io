---
title: "核心平台與基礎設施"
---

# 核心平台與基礎設施

## 目的

`Core_Platform_&_Infrastructure` 是 ESP3D-X CNC 手持控制器韌體的基礎層。它負責完整的韌體生命週期，從 ESP-IDF 的 `app_main` 進入點一直到所有子系統的初始化，並提供其他每個模組都依賴的共用服務：持久化設定、模組間訊息匯流排、`[ESPxxx]` 指令分派器、可觀察的執行期狀態系統、具可插拔後端的結構化日誌子系統、多語言翻譯服務，以及集中式的使用者活動追蹤系統。所有其他模組（UI、CNC 整合、網路、傳輸層）都建立在此處定義的服務之上。

---

## 架構

### 模組組成

```mermaid
graph TB
    subgraph CPI["核心平台與基礎設施"]
        direction TB
        EP["entry_point\nmain/main.cpp\napp_main()"]
        CORE["esp3d_core\nmain/core/\nESP3DX · 設定 · 訊息\n指令 · HAL · LVGL 工具"]
        CMD["esp3d_commands\nmain/core/commands/\nESP0…ESP950 處理常式"]
        LOG["esp3d_log\ncomponents/esp3d_log/\n巨集 · 後端 · 鉤子"]
        VAL["values\nmain/modules/values/\nESP3DValues 可觀察匯流排"]
        ACT["esp3d_activity_manager\ncomponents/esp3d_activity_manager/\n輸入偵測 · 閒置逾時"]
        TRANS["translations\nmain/modules/translations/\nESP3DTranslationService\nLNG1 blob 格式"]
    end

    EP --> CORE
    CORE --> CMD
    CORE --> LOG
    CORE --> VAL
    CORE --> TRANS
    ACT --> VAL
    CMD --> VAL
    CMD --> CORE
```

### 初始化順序

```mermaid
sequenceDiagram
    participant IDF as ESP-IDF 執行環境
    participant EP  as app_main()
    participant X   as ESP3DX::begin()
    participant NVS as nvs_flash
    participant BSP as board_init()
    participant SET as ESP3DSettings
    participant LOG as esp3d_log_init()
    participant VAL as ESP3DValues
    participant TR  as ESP3DTranslationService
    participant UI  as ESP3DXUi（LVGL 任務 Core 1）
    participant STR as ESP3DXStream
    participant NET as ESP3DXNetwork

    IDF->>EP: app_main() [Core 0]
    EP->>X: ESP3DX::begin()
    X->>LOG: esp3d_log_init()
    X->>NVS: nvs_flash_init()
    X->>BSP: board_init() - 顯示器、觸控、LVGL tick
    X->>SET: 驗證 NVS 結構，必要時執行 reset()
    X->>VAL: initialize() - 配置緩衝區池
    X->>TR: begin() - 從分割區鎖定 LNG1 blob
    X->>UI: begin() - 在 Core 1 上產生 tft_ui_task
    X->>STR: begin() - GCode 處理管線
    X->>NET: begin() - WiFi 或 BT networkTask
```

### 開機後的 FreeRTOS 任務配置

```mermaid
graph LR
    subgraph "核心 0"
        NET["networkTask\nESP3DXNetwork"]
        STR["streamTask\nESP3DXStream"]
        SER["esp3d_serial_rx_task"]
    end
    subgraph "核心 1"
        UI["tft_ui_task\nLVGL 處理常式"]
    end
    subgraph "共用服務"
        VAL2["ESP3DValues\n（可觀察、以互斥鎖保護）"]
        SET2["ESP3DSettings\n（NVS）"]
        LOG2["esp3d_log\n（以互斥鎖保護）"]
    end
    NET <--> VAL2
    STR <--> VAL2
    UI  <--> VAL2
    NET <--> SET2
    UI  <--> SET2
```

### 訊息匯流排資料流

```mermaid
flowchart TD
    SERIAL["序列埠接收任務"] -->|ESP3DMessage| CMD2["ESP3DCommands\nprocess()"]
    BT["藍牙接收任務"]         -->|ESP3DMessage| CMD2
    HTTP["HTTP 處理程式"]      -->|ESP3DMessage| CMD2
    CMD2 -->|"[ESPxxx] → 執行"| HANDLER["ESPxxx 處理常式"]
    CMD2 -->|"GCode → 轉送"| GCODE["GCode 主機"]
    HANDLER -->|"dispatch() 一般"| TXQ["目標 TX 佇列（後方）"]
    HANDLER -->|"dispatch() 高優先"| TXF["目標 TX 佇列（前端）"]
    TXQ --> TX["傳輸層 TX"]
    TXF --> TX
```

### 可觀察數值的更新流程

```mermaid
sequenceDiagram
    participant T as 傳輸任務（Core 0）
    participant V as ESP3DValues
    participant Q as 更新佇列（30 個槽位）
    participant L as LVGL 任務（Core 1）
    participant CB as 畫面回呼

    T->>V: set_value(index, "1.234", Update)
    V->>Q: enqueue（或取代重複項）
    loop 每個 LVGL tick
        L->>V: handle()
        V->>Q: dequeue → 寫入緩衝區池
        V->>V: 擷取訂閱者清單快照
        V->>CB: 呼叫回呼（在互斥鎖之外）
        CB->>CB: 更新 LVGL 小工具（在 Core 1 上安全）
    end
```

---

## 子模組參考

| 子模組 | 路徑 | 角色 |
|---|---|---|
| `entry_point` | `main/main.cpp` | 精簡的 `app_main` 橋接 → `ESP3DX::begin()` |
| `esp3d_core` | `main/core/` | `ESP3DX`、`ESP3DSettings`、`ESP3DJsonSettings`、`ESP3DClient`/`ESP3DMessage`、`ESP3DCommands`、`esp3d_hal`、LVGL 快照工具程式、系統訊息歷史、字串輔助函式 |
| `esp3d_commands` | `main/core/commands/` | `[ESP0]`–`[ESP950]` 處理常式實作 |
| `esp3d_log` | `components/esp3d_log/` | 依嚴重等級過濾的巨集（`esp3d_log`、`_d`、`_w`、`_e`）、以互斥鎖序列化的輸出、5 個可插拔後端、執行期鉤子 API |
| `values` | `main/modules/values/` | `ESP3DValues` 發布／訂閱匯流排 — 單一區塊池、循環更新佇列、訂閱者串列，所有回呼都在 Core 1 上執行 |
| `esp3d_activity_manager` | `components/esp3d_activity_manager/` | BSP 輸入彙整 → 閒置逾時 → 背光淡出／喚醒、首次觸控抑制 |
| `translations` | `main/modules/translations/` | `ESP3DTranslationService` — 在 mmapped flash 中對 LNG1 blob 進行二元搜尋、英文 `.rodata` 備援、SD 卡語言包更新 |

---

## 關鍵限制

| 限制 | 詳細說明 |
|---|---|
| LVGL **只在 Core 1 上執行** | 絕不可從 Core 0 的任務或ISR（中斷服務常式）呼叫 LVGL API |
| `ESP3DValues::handle()` 由 LVGL 任務呼叫 | 因此所有訂閱者回呼都是 UI 安全的 |
| 日誌巨集在 `ESP3D_LOG=0` 時編譯為零 | 一律用 `{}` 包住，以避免日誌被移除時出現殘留的 `if` |
| NVS 寫入由互斥鎖序列化 | 非遞迴；絕不可在讀取回呼中呼叫 `write` |
| 緩衝區池採單一區塊配置 | 在可用堆積約 10 KB（BT 模式）下，將堆積碎片化降到最低 |
| 禁止在熱路徑中使用 `std::string` | 使用 `snprintf` 寫入固定緩衝區；任何 `std::string` 都要以 `try/catch(std::bad_alloc)` 保護 |

---

## 文件參考

| 文件 | 內容 |
|---|---|
| `docs/guides/esp32_memory_constraints.md` | 堆積碎片化處理手冊；每種設定的最壞情況 RAM 預算 |
| `docs/guides/esp3d_log_guide.md` | 日誌巨集層級、後端選擇、執行期鉤子註冊 |
| `docs/architecture/connection_management.md` | 傳輸層如何設定 `connection_status` 與 `server_status` 可觀察值 |
| `docs/architecture/gcode_host_architecture.md` | GCode 處理常式如何將 CNC 數值寫入 `ESP3DValues` |
| `docs/architecture/screens_architecture.md` | UI 畫面如何訂閱數值並透過回呼回應 |
| `docs/ui_resources/development.md` | `ui_resources` 分割區格式；字型／圖片／語言 blob 管線 |
| `docs/features/feature_resource_matrix.md` | 功能旗標相容性矩陣；互斥規則 |
| `cmake/sanity_check.cmake` | 建置時強制執行功能旗標限制 |

## 設計文件（儲存庫）

- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
