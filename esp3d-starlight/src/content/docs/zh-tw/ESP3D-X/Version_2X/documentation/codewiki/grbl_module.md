---
title: "GRBL 模組"
---

# GRBL 模組

## 總覽

`grbl_module` 是 Pibot CNC pendant 中**專屬於 GRBL 韌體的使用者介面層**。它提供了一整套 LVGL 畫面、一個連線狀態覆蓋元件，以及一個集中式的畫面路由器——全部針對經典的 GRBL CNC 控制器協定（而非 FluidNC 或 grblHAL）調校而成。

其職責如下：

- 透過 `ESP3DValues` 訂閱，解析並回應 GRBL 狀態回報（`<Idle|MPos:…>`、`[PRB:…]`、`error:…` 等）
- 顯示即時機台狀態（位置、韌體狀態、引腳狀態）
- 讓操作者能與機台互動：換刀、探測、檔案串流傳輸、設定
- 透過單一的 `createScreen()` 分派器，將每個畫面建立請求路由到正確的 `create()` 函式

此模組位於 `main/display/cnc/grbl/`，只有在建置系統中選取 GRBL CNC 目標時才會被編譯。

---

## 架構總覽

```mermaid
graph TD
    subgraph grbl_module["GRBL 模組 - main/display/cnc/grbl/"]
        router["Screen Router\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["畫面"]
            change_tool["changeTool\nScreen"]
            files["files\nScreen"]
            probe["probe\nScreen"]
            shared_screens["Shared Screens\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["GRBL 元件"]
            conn_status["Connection Status\nComponent"]
        end
    end

    subgraph shared_cnc["Shared CNC Screens\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Status"]
        main_s["主畫面"]
        settings_s["設定"]
        macros_s["巨集"]
    end

    subgraph infra["核心基礎架構"]
        values["ESP3DValues\n(可觀察物件)"]
        gcode_host["GCode 主機\ngcodeHostService"]
        gcode_handler["GRBL GCode\n處理程式"]
        globalfs["GlobalFS\n(手持控制器 SD)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### 關鍵架構限制

| 限制 | 詳細說明 |
|---|---|
| **LVGL 單一執行緒** | 所有 UI 操作都在 Core 1 上執行。不得從 FreeRTOS 掃描任務呼叫 LVGL。 |
| **透過計時器進行畫面轉場** | 銷毀與建立使用 `lv_timer_create`，以避免在事件回呼中銷毀物件（`ESP3D_TRANSITION_TIMER_BODY` 巨集）。 |
| **透過訂閱更新數值** | 畫面訂閱 `ESP3DValues` 可觀察物件；回呼由 GRBL GCode 處理常式在 LVGL 執行緒上派送。 |
| **記憶體安全** | 所有堆積配置都使用 `std::nothrow` 並明確檢查 `nullptr`。探測參數儲存在 `std::map`，並使用靜態的每畫面守衛。 |
| **協同式取消** | 非同步 SD 掃描任務在其 `readdir` 迴圈中檢查 `scan_cancel_requested` 旗標 — 絕不強制終止。 |

---

## 模組元件

### 1. 畫面路由器

**檔案：** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

單一的 `createScreen(ESP3DScreenType)` 派送器，將每個 `ESP3DScreenType` 列舉值對應到相對的 `create()` 函式。它是 GRBL 模組中畫面導覽的**唯一進入點**，並套用編譯期功能守衛（`ESP3D_WIFI_FEATURE`、`ESP3D_BT_SERIAL_FEATURE` 等），使未使用的畫面類型不會被納入二進位檔。

→ 參見 [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. 連線狀態元件

**檔案：** `main/display/cnc/grbl/components/connection_status.h`

輕量級 LVGL 覆蓋小工具，放在任何需要連線狀態意見回饋的畫面右上角。它訂閱 `server_status` 與 `transport_status` 可觀察物件，從雙字元狀態碼推導出視覺圖示，並在點擊時開啟 `connection_status_screen`。

| 字元 | 意義 |
|---|---|
| `?` | 未連線／未連接 |
| `A` | 驗證失敗 |
| `T` | 連線中（傳輸層或伺服器交握） |
| `C` | 已連線 — 完整 CNC 控制作用中 |
| `.` | 無線電關閉 |

→ 參見 [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. 換刀畫面

**檔案：** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

CNC 換刀的操作者介面。支援兩種模式：

- **SET 模式（M61Q）** — 立即在韌體中設定目前刀具號，不進行任何移動。
- **CHANGE 模式（M6T）** — 透過 FluidNC `atc_manual` 巨集進行完整自動換刀（移動到換刀位置 → 暫停讓操作者安裝刀具 → 低速進給探測）。

在 M61Q 之後，會提供操作者一個選擇性的探測步驟，透過整合的 **Probe** 按鈕交接到探測畫面並帶回結果。

狀態機：`IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ 參見 [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. 檔案畫面

**檔案：** `main/display/cnc/grbl/screens/files_screen.cpp`

**本機吊掛盒 SD 卡**的檔案瀏覽器（GRBL 在韌體端沒有 SD）。主要功能：

- **非同步目錄掃描**（FreeRTOS 任務）在讀取 SD 卡時讓 LVGL Spinner 保持動畫 — 任務中零 LVGL 呼叫，LVGL 執行緒中零檔案系統呼叫。
- **四種檔案動作模式**（Process/Macro/Rename/Delete）透過硬體開關或點擊頁尾來循環切換。
- **工作串流**透過 `gcodeHostService.addStream()` — GCode host 使用 `ok` 流量控制，將各行傳送到已連線的 GRBL 控制器。
- 支援檔案副檔名篩選、透過 `MacroManager` 進行巨集標記、重新命名與刪除。
- 重新導向機制：啟動工作後，畫面透過延遲計時器轉場到 Status 畫面。

→ 參見 [grbl_module_files.md](grbl_module_files.md)

---

### 5. 探測畫面

**檔案：** `main/display/cnc/grbl/screens/probe_screen.cpp`

CNC 探測介面，具有**四步驟狀態機**：

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

各軸的操作者可設定參數（偏移、最大行程、縮回距離、進給速率）儲存在靜態 `std::map`，可在畫面重新建立後持續保存，並透過共用的 `inputScreen` 編輯。支援最多 6 個軸（X Y Z A B C）、grblHAL `|Pn:O` 探測中斷偵測、即時引腳指示器，以及動態逾時計算。

→ 參見 [grbl_module_probe.md](grbl_module_probe.md)

---

## 資料流：畫面生命週期

```mermaid
sequenceDiagram
    participant Op as 操作者
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as GRBL GCode 處理常式

    Op->>Router: 導覽（按鈕 / 返回 / 選單）
    Router->>Screen: create()
    Screen->>Screen: 配置 LVGL 物件
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop 即時更新
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: 更新標籤 / 驅動狀態機
    end

    Op->>Screen: 按鈕 / 編碼器
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: 返回
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [透過 lv_timer]
```

---

## 資料流：位置顯示節流

所有顯示 MPos/WPos 的 GRBL 畫面都套用共用的節流模式（最小間隔 250 ms），以避免 GRBL 控制器每 10 Hz 的位置更新淹沒 LVGL 執行緒：

```mermaid
flowchart TD
    A["on_positions_update 回呼\n(ESP3DValues 訂閱)"] --> B{已經過 < 250 ms？}
    B -- 是 --> C["設定待處理旗標\n(wpos_pending / mpos_pending)\n儲存最新值"]
    B -- 否 --> D["立即更新標籤\n重設待處理旗標\n記錄時間戳記"]
    C --> E["position_flush_timer_cb\n每 300 ms 觸發一次"]
    E --> F{是否有任一待處理旗標已設定？}
    F -- 是 --> G["從 ESP3DValues 儲存區\n讀取所有軸\n更新所有位置標籤\n重設旗標"]
    F -- 否 --> H["無動作"]
```

---

## 非同步 SD 掃描模式（檔案畫面）

檔案畫面採用嚴格的兩層所有權模型，以維護 FreeRTOS 掃描任務與 LVGL UI 執行緒之間的執行緒安全：

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任務（核心 1）
    participant Task as 掃描任務（FreeRTOS）
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: 顯示載入動畫，啟動 scan_check_timer

    loop 目錄掃描
        Task->>SD: readdir()
        Task->>Task: 附加至 staging_entries_
        Task->>Task: 檢查 scan_cancel_requested 旗標
    end

    Task->>Task: 設定 scan_completed = true
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb 輪詢 scan_completed
    LVGL->>LVGL: 複製 staging_entries_ → entries_
    LVGL->>LVGL: 重建檔案清單 UI
    LVGL->>LVGL: 刪除 scan_check_timer
```

**規則**：掃描工作**絕不**會呼叫任何 `lv_*` 函式。LVGL 計時器**絕不**會呼叫任何檔案系統函式。

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| **fluidnc_module** | FluidNC 韌體的兄弟模組；畫面結構相同，GCode 處理常式不同 |
| **grblhal_module** | grblHAL 韌體的兄弟模組；新增 UVW 軸、`$376` 名稱、`|Pn:O` 探測偵測 |
| **UI Framework & Screens** | 上層模組；提供 `GenericScreen`、`ListMenuScreen`、`UIManager`，以及共用的 CNC 畫面（主畫面、點動、狀態、設定、巨集） |
| **CNC Firmware Integration** | `ESP3DGCodeHandlerService`（GRBL 目標）會解析控制器回應，並將數值推送至 `ESP3DValues`；`gcodeHostService` 串流傳輸 GCode 檔案 |
| **Core Platform & Infrastructure** | `ESP3DValues` 可觀察系統、`ESP3DSettings`（NVS）、日誌巨集 |
| **Storage & Configuration** | `GlobalFileSystem` 供檔案畫面進行 SD 列表、重新命名與刪除 |

---

## 子模組文件索引

| 子模組 | 說明 | 檔案 |
|---|---|---|
| Screen Router | 所有 GRBL 畫面的集中式 `createScreen()` 分派器 | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Connection Status Component | 追蹤連線狀態並可點擊開啟的覆層小工具 | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Change Tool Screen | 具狀態機與可選探測的 M6T / M61Q 換刀 | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Files Screen | 手持盒 SD 檔案瀏覽器，具非同步掃描與 GCode 工作串流 | [grbl_module_files.md](grbl_module_files.md) |
| Probe Screen | 4 步驟 CNC 探測程序，含各軸參數與引腳指示 | [grbl_module_probe.md](grbl_module_probe.md) |


## 設計文件（儲存庫）

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
