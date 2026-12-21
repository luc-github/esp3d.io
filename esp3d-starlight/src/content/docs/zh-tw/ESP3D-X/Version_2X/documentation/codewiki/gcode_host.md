---
title: "GCode Host 模組"
---

# GCode Host 模組

`gcode_host` 模組是吊掛韌體的**中央 CNC 命令排程器**。每一條送出的 G-code 或 ESP 命令——无论是以互動方式輸入、由巨集觸發，或是從檔案串流輸出——都會透過此模組進行排序、節流與確認。它負責強制執行流量控制、序列化並行的命令來源，並管理串流工作的完整生命週期。

---

## 相關文件

| 文件 | 主題 |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Core 與 domain 流程拆分、CMake 接線、測試範圍 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 狀態機細節、暫停／恢復／中斷語意、流量節點 |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 一般優先權與高優先權訊息的路由 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸生命週期、連線狀態 |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | ESP3DClient 基底類別、訊息系統 |

---

## 1. 模組目的與位置

`gcode_host` 模組位於所有命令生產者（UI 畫面、巨集、HTTP/WebSocket 處理程式、命令子系統）與單一作用中的輸出傳輸通道（Serial、USB-Serial、Bluetooth SPP/BLE、Socket 或 WebSocket）之間。它是**輸出 CNC 通道唯一的擁有者**。

```mermaid
graph TB
    subgraph Producers
        UI[UI 畫面<br/>jog / 狀態 / 巨集]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>處理常式]
        MACRO[巨集管理員<br/>SD / Flash 指令碼]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["輸出傳輸層 - 僅一個作用中"]
        SER[序列 UART]
        USB[USB 序列]
        BT[BT SPP / BLE]
        SOCK[Socket / WebSocket]
    end

    CNC["CNC 韌體<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"分派至 _outputClient"| Transports
    Transports <-->|位元組| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|RX 訊息| GH
```

---

## 2. 高階架構

此模組分為**與目標平台無關的核心**與**依韌體系列劃分的流程實作**。此切分方式在編譯時期由 CMake 固定——不存在執行期多型。

```mermaid
graph LR
    subgraph Core["核心 - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>佇列 · 狀態機 · 檔案 I/O<br/>逾時 · 清除 · ESP700 API"]
        XStr["ESP3DXStream<br/>傳輸協調器"]
    end

    subgraph Flow["流程 - main/target/family/modules/gcode_host/"]
        CNC_F["CNC 流程 - target/cnc/<br/>ok 額度 + planner/RX 閘門"]
        NONE_F["None 流程 - target/none/<br/>寬鬆直通"]
        FUT_F["3D 流程 - target/3dprinter/ ⬜<br/>Marlin 前暫為樁腳"]
    end

    subgraph Handler["處理程式 - main/target/firmware/"]
        FNC[FluidNC 處理程式]
        GBH[grblHAL 處理程式]
        GBL[GRBL 處理程式]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**各層職責：**

| 層級 | 路徑 | 角色 |
|-------|------|------|
| **核心** | `main/modules/gcode_host/` | 佇列、FreeRTOS 任務、檔案 I/O、狀態機、`_forwardUrgent`、ESP700/701 API |
| **CNC 流程** | `main/target/cnc/modules/gcode_host/` | `ok` 額度 + 規劃器緩衝區／RX 視窗閘門——目前實際生效的流程 |
| **None 流程** | `main/target/none/modules/gcode_host/` | 對 `TARGET_FW_NONE` 寬鬆地直接轉傳 |
| **3D 流程 ⬜** | `main/target/3dprinter/modules/gcode_host/` | 在實作 Marlin 校驗串流之前僅為佔位實作 |
| **處理程式** | `main/target/cnc/<fw>/` | 解析狀態回報、維護緩衝區快取、`hasAck()`、`isRealTimeCommand()` |

---

## 3. 來源檔案對照

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h      ← ESP3DGCodeHostService, ESP3DGcodeStream, ESP3DPurgeCommand
├── esp3d_gcode_host_service.cpp    ← Main service implementation + FreeRTOS task
├── esp3d_gcode_host_types.h        ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h                ← ESP3DXStream declaration
└── esp3d_x_stream.cpp              ← Transport orchestrator + streamTask

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← CNC flow gate logic (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← Permissive stub (TARGET_FW_NONE)

main/target/cnc/<firmware>/
├── esp3d_gcode_handler_service.h   ← Handler interface
└── esp3d_gcode_handler_service.cpp ← Status parsing, buffer cache, firmware-specific logic
```

---

## 4. 核心資料結構

### `ESP3DGcodeStream`

每個排入佇列的項目——無論是單一命令、多命令批次,還是檔案路徑——都是一個配置於堆積的 `ESP3DGcodeStream` 節點:

| 欄位 | 型別 | 說明 |
|-------|------|-------------|
| `id` | `uint64_t` | 建立時間戳記(毫秒)——同時用作工作持續時間的基準 |
| `requestId` | `uint` | 供 `purgeByRequestId()` 使用的來源標記(0 = 未標記,永不清除) |
| `totalSize` | `uint64_t` | 負載字串的位元組長度或檔案大小 |
| `processedSize` | `uint64_t` | 已確認處理的位元組數(用於進度回報) |
| `cursorPos` | `uint64_t` | 負載或檔案中目前的讀取位置 |
| `type` | `ESP3DGcodeHostStreamType` | 串流分類(見下表) |
| `state` | `ESP3DGcodeStreamState` | 目前的狀態機狀態 |
| `auth_type` | `ESP3DAuthenticationLevel` | 從來源繼承而來的驗證內容 |
| `active` | `bool` | 由串流選取所設定;非作用中的串流會被保留而不處理 |
| `dataStream` | `char*` | 配置於堆積的負載字串或檔案系統路徑 |
| `realtime` | `bool` | 即時命令位元組(來自 `ESP3DMessage::realtime`):直接送出,不加 `\n`、不給流量額度、不等待 ack(a14) |
| `origin` | `ESP3DClientType` | 命令串流的來源客戶端(檔案與內部指令碼為 `no_client`):讓本端緩衝區溢位時只清除該來源(a14) |

`_addStream()` / `_addStreams()` 會接收 `realtime` 旗標與 `origin`。配置失敗(例如堆積耗盡,常見於客戶端輸入大量湧入時)會丟棄該命令並記錄錯誤日誌;若未被捕捉,此例外過去會導致主機任務 `abort()`。

### `ESP3DPurgeCommand`

用於序列化的清除多載,可在清除之後依序送出命令,並在命令之間套用延遲:

| 欄位 | 型別 | 說明 |
|-------|------|-------------|
| `cmd` | `const char*` | 清除後以高優先順序送出的命令字串 |
| `delay_ms` | `uint32_t` | 送出此命令之後套用的延遲(0 = 無) |

### 串流型別(`ESP3DGcodeHostStreamType`)

| 型別 | 來源 | 佇列 | 說明 |
|------|--------|-------|-------------|
| `single_command` | UI / API | `_scripts` | 單一 G-code 或 ESP 命令 |
| `multiple_commands` | API | `_scripts` | 以換行/分號分隔的命令批次 |
| `fs_script` | 巨集 | `_scripts` | Flash 檔案系統檔案,立即執行(優先) |
| `sd_script` | 巨集 | `_scripts` | SD 卡檔案,立即執行(優先) |
| `fs_stream` | ESP700 | `_streams` | Flash 檔案工作,逐行串流 |
| `sd_stream` | ESP700 | `_streams` | SD 卡工作,逐行串流 |

`*_script` 與 `*_stream` 的差異由 `_add_stream()` 中的 `executeFirst` 旗標決定:指令碼加入優先的 `_scripts` 佇列;串流則加入 `_streams`(主要工作)佇列。

---

## 5. 雙佇列系統

此服務維護兩個獨立的串列,各自由其專屬的互斥鎖保護:

```mermaid
graph TB
    subgraph Scripts["_scripts  -  立即／優先佇列"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  長時間執行的檔案工作佇列"]
        M1["fs_stream - 工作 1"]
        M2["fs_stream - 工作 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["使用中的串流<br/>_current_stream_ptr"]

    Scripts -->|"優先"| SEL
    Streams -->|"_scripts 為空時的備用"| SEL
    SEL --> ACT
```

**選擇規則（每次 `handle()` tick 都會評估）：**

1. 若 `_scripts` 非空，其最前面的項目會成為作用中的串流。
2. 若 `_scripts` 為空而 `_streams` 中有項目，則該項目會成為作用中的串流。
3. 只有檔案串流（`fs_stream`、`sd_stream`）可以被傳入的指令**搶佔**；指令串流則會不受打斷地執行至完成。
4. 檔案串流只能在 `ready_to_read_cursor` 或 `paused` 狀態下被搶佔。
5. 當所有指令都執行完畢，且暫停中的主串流已設定 `_resume_pending` 時，串流選擇會自動觸發工作重啟（`start` 狀態）。

最大佇列深度：每個佇列各自為 **50 個項目**（`ESP3D_MAX_STREAM_SIZE`）；超出時新增的項目會被丟棄，並輸出經過節流的錯誤記錄（最多每 2 秒一次）。

---

## 6. 串流狀態機

每個 `ESP3DGcodeStream` 都會由 `_handle_stream_states()` 驅動，依序經歷下列狀態，每次 `handle()` tick 最多執行 **4 個步驟**（可透過 `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` 設定）：

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : 串流已加入佇列

    start --> ready_to_read_cursor : 檔案已開啟／指令就緒
    start --> error : 開啟失敗

    ready_to_read_cursor --> read_cursor : 沒有待處理的請求
    ready_to_read_cursor --> pause  : 已要求暫停（僅限主串流）
    ready_to_read_cursor --> abort  : 已要求中止（僅限主串流）

    read_cursor --> send_gcode_command : 已讀取 G-code 行
    read_cursor --> send_esp_command   : 偵測到 ESP 指令
    read_cursor --> end                : cursor == totalSize
    read_cursor --> error              : 讀取失敗

    send_gcode_command --> wait_for_ack         : 需要 ack 且已達 in-flight 上限
    send_gcode_command --> ready_to_read_cursor : 不需要 ack 或有可用額度
    send_gcode_command --> ready_to_read_cursor : 流量閘門關閉 - yield 並儲存該行
    send_gcode_command --> error                : 無連線／配置失敗

    wait_for_ack --> ready_to_read_cursor : 收到 ok 且有可用額度
    wait_for_ack --> error                : 逾時 10 秒

    send_esp_command --> ready_to_read_cursor : 繼續讀取
    send_esp_command --> end                  : single_command 完成
    send_esp_command --> error                : 配置失敗

    pause --> paused : 暫停指令碼已佇列或已跳過
    paused --> resume : 收到繼續執行的通知

    resume --> paused : 繼續指令碼已佇列，_resume_pending 已設定

    abort --> end : 停止指令碼已佇列或已跳過

    error --> end : 清理並通知使用者

    end --> [*] : 串流節點已釋放
```

**封鎖狀態（Blocking states）**——狀態機在落入以下任一狀態時，不會在同一個 tick 內接續執行後續步驟：
`wait_for_ack`、`paused`、`pause`、`error`、`end`、`abort`

---

## 7. 執行期迴圈（`handle()`）

`handle()` 會每隔 `ESP3D_GCODE_HOST_TASK_TICK_MS` 毫秒（預設為 **10 ms**），由專屬的 FreeRTOS 任務（`esp3d_gcode_host_task`，Core 0，優先權 14）呼叫一次：

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - RX 佇列
    participant ST as _handle_stream_states() - 最多 4 個步驟
    participant GH as esp3dGcodeHandler.handle()

    loop 每 10 ms
        Task ->> H  : 呼叫
        H  ->> N  : 檢查暫停／繼續／中止的 FreeRTOS 通知（索引 1 / 2 / 3）
        H  ->> S  : 選取作用中的串流（腳本優先於串流）
        H  ->> M  : 清空 RX 佇列 - 來自韌體的 ok / error / status
        H  ->> ST : 推進狀態機（最多 4 個步驟，遇到阻塞狀態即停止）
        H  ->> GH : 韌體處理常式 tick
    end
```

**a14：** `handle()` 會先呼叫 `consumeControllerSessionReset()`（請參見 §11b）。每個階段的 tick 持續時間會以 debug 層級記錄（暫時性的量測插樁，2026-11-01）。

> **為什麼 RX 要在 states 之前？** 在 `_handle_msgs()` 中收到的 `ok` 會釋放 `wait_for_ack`，使 `ready → read → send` 這條鏈能在**同一個 tick** 內完成——這對 GRBL 透過 serial/USB/BT 進行單行串流的輸送量而言至關重要。

---

## 8. CNC 流量控制

CNC 流量控制的實作（`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`）在允許傳輸之前，會讓每一行 G-code 都先通過四項並行的檢查：

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight？"}
    C2{"planner blocks > threshold？"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size？"}
    C4{"wire_len ≤ Bf-bytes 快照？"}
    OK["✅ 可發送"]
    BLOCK["🚫 讓出給 ready_to_read_cursor<br/>（保留該行 - 腳本可執行以重新整理 Bf）"]

    SEND --> C1
    C1 -- 否  --> BLOCK
    C1 -- 是 --> C2
    C2 -- 否  --> BLOCK
    C2 -- 是 --> C3
    C3 -- 否  --> BLOCK
    C3 -- 是 --> C4
    C4 -- 否  --> BLOCK
    C4 -- 是 --> OK
```

| 閘門 | 機制 | 閾值 |
|------|-----------|-----------|
| **ok 額度** | `pending_ok` 計數器（已送出的行數減去收到的 ok 數） | `getStreamMaxInFlight()` — FluidNC / grblHAL 為 4 |
| **規劃器緩衝區** | 來自狀態回報快取的 `|Bf:blocks|` | ≤ 5 個區塊 → 阻塞 |
| **RX 視窗（硬性）** | 在途 wire 位元組長度的本地環形緩衝；送出時推入，收到 ok 或錯誤時彈出 | `getStreamRxBufferSize()` — grblHAL：1024 B，FluidNC：256 B |
| **RX 位元組快照** | 狀態回報中最後一個 `|Bf:bytes|` 值 | 該行必須能容納；在收到第一份回報之前閘門不啟用 |

### 流程 API（每次建置編譯一個實作）

| 函式 | 何時呼叫 |
|----------|-------------|
| `gcodeHostFlowReset()` | 串流啟動、中止、全部清除、錯誤 |
| `gcodeHostFlowCanSendLine(len)` | 在 `send_gcode_command` 狀態中進行 TX 之前 |
| `gcodeHostFlowOnLineSent(cmd)` | 成功派送之後 — 遞增 `pending_ok`，推入 RX 環形緩衝 |
| `gcodeHostFlowOnAck()` | 收到 RX `ok` 時 — 遞減 `pending_ok`，彈出 RX 環形緩衝 |
| `gcodeHostFlowOnNack()` | 收到 RX `error:N` 時 — 遞減 `pending_ok`，彈出 RX 環形緩衝 |
| `gcodeHostFlowAtInFlightCap()` | 送出之後 — 決定是否進入 `wait_for_ack` |
| `gcodeHostFlowPendingOk()` | 查詢目前的在途額度數量 |

### 流程閘門讓出（防止活鎖）

當閘門在 `send_gcode_command` 中拒絕某一行時，串流**不會停留在**該狀態 — 因為該狀態不可中斷，所以已排隊的指令稿（重新整理 `|Bf:|` 的 GRBL `?` 狀態輪詢器）永遠不會執行，而規劃器量表也永遠不會重新開啟閘門。取而代之的做法是：

1. 已讀取的那一行會被儲存起來：`_flow_pending_line`、`_flow_pending_stream`、`_flow_pending_cursor`。
2. 串流讓回 `ready_to_read_cursor`（可中斷 — 指令稿可以執行）。
3. 再次進入 `read_cursor` 時，會還原所儲存的行，串流直接跳回 `send_gcode_command`，不必重新從檔案讀取。
4. 在有行待處理時暫停／中止，會將 `cursorPos` 回退到 `_flow_pending_cursor`，使恢復時能正確地重新讀取該行（與恢復時的 `_openFile` / `fseek` 一致）。

### 保活／連線看門狗

`wait_for_ack` 與流程閘門關閉狀態共用相同的看門狗規則，與使用者設定的輪詢間隔無關：

- 在 **`ESP3D_WAIT_ACK_KEEPALIVE_MS`**（2 秒）沒有回應之後：會以**高優先權**送出即時 `?`（不消耗流程額度）— 正常運作的控制器即使在 Hold 或延遲（dwell）中，也一律會回應 `?`。
- 在完全沒有回應達 **`ESP3D_COMMAND_TIMEOUT`**（10 秒）之後：重設流程，將串流設為 `error` 狀態（`time_out`），並在狀態列顯示 `communication_lost`。
- **狀態回報會重設逾時（a14）。** CNC `<…>` 回報的型別是 `response`，而非 `status`；現在會被識別出來（與各處理器的 `isStatus()` 相同的判斷方式）並重設逾時，否則某些命令即使保活 `?` 已獲得回應，但若其 `ok` 超過 10 秒才送出（`$H` 歸零、長 `G4`、進給暫停），仍會以 `time_out` 結束。

---

## 9. 優先權與緊急旁通

此服務在 `process()` 內部立即依據 `ESP3DMessagePriority` 路由訊息：

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>重新導向至 _outputClient<br/>加入 TX 前端佇列<br/>（無流量控制、不等待 ack）"]
    QUEUE["addRxData(msg)<br/>一般 RX 佇列<br/>串流狀態機＋流量控制"]

    MSG --> CHK
    CHK -- 是 --> URG
    CHK -- 否  --> QUEUE
```

**高優先順序（緊急）訊息會完全繞過：**
- RX 佇列與串流狀態機
- 所有 CNC 流量控制閘門
- ACK 等待與逾時追蹤

典型的緊急命令：進給保持 `!`、循環啟動 `~`、軟體重設 `0x18`、點動取消 `0x85`、探測／緊急停止流程、由看門狗注入的 keepalive `?`，以及由 `_sendHighPriorityCommand()` 注入的 purge 後取消命令。

完整的優先順序路由參考請見 [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 10. 暫停／繼續／中止

暫停、繼續與中止是透過 FreeRTOS 任務通知在專用索引上發出訊號（pause=1、resume=2、abort=3；索引 0 為一般喚醒訊號）。它們只針對**主串流**（`_current_main_stream_ptr`），而非任意腳本。

```mermaid
sequenceDiagram
    participant UI      as UI 執行緒
    participant Host    as gcode_host_task
    participant Scripts as _scripts 佇列
    participant Job     as fs_stream 作業

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : 套用於 ready_to_read_cursor<br/>僅在 current == main stream 時。<br/>腳本（例如 ? poller）會先執行至完成。
    Host ->> Job     : state = paused
    opt 已設定 _pause_script
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: 腳本執行至完成
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → 回到 paused，_resume_pending = true
    opt 已設定 _resume_script
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection 偵測到<br/>_scripts 為空 + _resume_pending<br/>→ 觸發 start（重新開啟檔案 + fseek）
    Host ->> Job     : state = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : state = abort → end
    opt _stop_script 已設定
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**Key invariants:**

| 規則 | 原因 |
|------|--------|
| 當**腳本**作用中時,暫緩處理待執行的暫停/中止 | 避免 `?` 輪詢腳本被卡在 `pause` 狀態(每個 tick 都重新注入 `_pause_script`) |
| `_resume_pending` 會延後任務重啟,直到 `_scripts` 清空 | 避免任務行在 resume 腳本之前就送出(例如主軸重啟前就先動作) |
| 主串流結束時,捨棄已過期的請求 | 不可在下一個任務時才觸發 |
| 在 `_resume_pending` 期間,第二次 resume 會被忽略 | 避免重複注入腳本 |
| 已處於暫停狀態時的 pause 會被忽略 | 不會重新排入暫停腳本 |
| 在 resume 腳本期間執行 pause 會取消 `_resume_pending` | 任務維持暫停狀態,而非反覆跳動 |
| `abortAll()` 會捨棄目前任務之後所有已排入的 `_streams` 項目 | 腳本會保留(stop 腳本仍須執行) |

---

## 11. 清除 API

清除函式會以原子方式清空已排入的命令,並可選擇在之後注入一則高優先順序的命令。它們在變更佇列之前,會使用 `_emergency_stopping` + `_waitHandleIdle(timeout)` 來管控 host 任務(清除作業為 50 ms,`resetAll()` 為 500 ms)。若逾時,清除作業會被**拒絕**,絕不會強制執行:串列維持原樣,只送出清除之後的那則命令。請參見 [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md),「Purges from another task」:

```mermaid
sequenceDiagram
    participant Caller as 呼叫端 - 例如 jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as handle() tick
    participant Q      as RX / TX / _scripts 佇列

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) - 等待進行中的 tick 完成（false = 拒絕清除）
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : 刪除符合的 _scripts 項目<br/>在 free 之前先清空 _current_stream_ptr（避免懸空指標）
    opt 設定 commandAfterPurge
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### 可用的清除方法

| 方法 | 篩選條件 | 典型使用情境 |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | `ESP3DClientType` 來源 | 取消來自特定輸入來源的所有命令 |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | 取消標記為已知 ID 的命令（例如所有點動移動） |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` ＋依序排列的清除後命令 | 以漸進減速與命令間延遲，實現平順的點動停止 |

> 請求 ID `0` 是**未標記**的，永遠不會被 `purgeByRequestId` 匹配到。`stream->id` 欄位是建立時間戳記——它不是請求 ID，不可當作請求 ID 來比較。

---

### 11b. 重置、溢位與工作階段 API（a14）

| 方法 | 執行緒 | 角色 |
|--------|--------|------|
| `resetAll()` | 任何（UI） | 捨棄主機端所持的一切：佇列中的命令與工作（包含目前進行中的工作）、流量控制狀態、RX 佇列；並清除輸入溢位閉鎖。在控制器軟體重置時呼叫（Restart、Recover、resume 之前的 reset）：控制器會丟棄其緩衝區，因此正在處理中的那一行永遠不會收到 `ok`。使用 `_waitHandleIdle(500)`；逾時時拒絕執行（軟體重置仍會送達控制器，而其橫幅訊息會在主機端執行緒上捨棄主機端狀態） |
| `inputOverflowLatched()` | 任何 | `esp3d_rx_input_closed()`：由輸入溢位設定，只有 `resetAll()` 能清除；設定期間狀態指示器會顯示錯誤 |
| `requestControllerSessionReset()` | 目標 RX 執行緒 | 歡迎橫幅送達時（來自任何來源的軟體重置，或控制器重新開機）：設定一個原子旗標 |
| `consumeControllerSessionReset()` | 主機端執行緒 | 套用待處理的工作階段重置（捨棄主機端狀態；若工作被中斷則顯示本地訊息）。在 `handle()` 的最開頭，以及處理器的 `sendStartupCommands()` 佇列任何內容之前呼叫，因此重播的啟動序列永遠不會被捨棄 |

`_waitHandleIdle(timeout_ms = 50)` 在逾時時 tick 仍在執行中會回傳 `false`，此時呼叫者不得存取那些串列或串流指標（2026-11-01 曾有一次強制呼叫 `resetAll()`，導致 `_handle_stream_selection()` 中發生 `LoadProhibited`）。由主機端執行緒本身呼叫時，它會立即回傳 `true`。它會等待一個真正的 FreeRTOS tick（在 `CONFIG_FREERTOS_HZ=100` 下為 10 ms）：更短的等待只是純讓出（yield），而從 LVGL（優先權 15）呼叫時，它永遠無法讓主機端執行緒（優先權 14，同一核心）完成其 tick。

**輸入溢位：**當低記憶體防護機制拒絕傳入的訊息時，佇列中的命令就再也無法信任。主機端會捨棄一切，包含工作；在工作進行期間它還會送出進給保持（控制器仍會執行其緩衝中的移動；之後以 Restart 對其進行軟體重置）。每次事件只通知一次（清除後的 heap 數值可區分是訊息洪水還是記憶體洩漏），狀態會重新發布，讓指示器顯示錯誤，並開啟嚴重警告（[firmware_status.md](firmware_status.md)）。當輸入關閉時，某個傳輸層已佇列的行會被捨棄，pendant 的一般命令也會被阻擋（控制器中仍殘留的、那些已被清除行的 ack 會被誤歸給它們）；只有 CNC 回應與即時命令可以通過。

**本機緩衝區溢位（情況 B）：** `_purgeOrigin(origin)` 只清除單一來源的 RX / TX 訊息與已佇列的腳本，並發出本機通知；其餘部分仍持續執行。`_cncResponsesLost()` 處理 CNC 回應遺失、或有行未傳送至 CNC 的情況（`esp3d_tx_line_lost`、S21）：重設資料流，並以錯誤狀態停止串流。在低記憶體下被捨棄的單一行，最多每 10 秒回報一次。被拒絕的訊息與腳本清單已滿的記錄會進行速率限制（每秒 1 筆並附計數）。完整模型：[CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。

---

## 12. 輸出傳輸選取（`ESP3DXStream`）

`ESP3DXStream` 以 **`tftStream` FreeRTOS 任務**（Core 0）執行。它會啟動 `gcodeHostService`，然後依據存於 NVS 的輸出用戶端設定，恰好啟動一個輸出傳輸用戶端：

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["來自 NVS 的 getOutputClient()"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>或延後至 WiFi STA 的網路服務"]
    WSC["esp3dWebsocketClient.begin()<br/>或延後至 WiFi STA 的網路服務"]
    CDC["usbCdcDeviceClient.begin()<br/>（獨立任務，USB_CDC_DEVICE_FEATURE）"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

USB CDC 裝置客戶端（a14）在此一律作為 CNC 連結啟動，不論 `[ESP935]` 為何（該設定是給命令通道角色使用的）；它有自己的任務，因此 `handle()` 不會輪詢它。

`ESP3DXStream` 中的 `handle()` 每個 tick 會輪詢所有作用中的傳輸客戶端一次（`esp3dSocketClient` 除外，它完全由其自身的 RX 任務驅動，以避免在 TCP 連線上交錯寫入）。

傳輸生命週期的詳細說明請見 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

---

## 13. ACK、逾時與錯誤處理

韌體回應在 `_parseResponse()` 中由 `esp3dGcodeHandler.getType()` 分類：

| 回應類別 | 主機中的處理動作 |
|----------------|----------------|
| `ack`（`ok`） | `gcodeHostFlowOnAck()` — 釋放一個 credit；當 credit 有空額時離開 `wait_for_ack`；當 `pending_ok == 0` 時結束 `single_command`。只有已送出的命令（`wait_for_ack`）才能被 ack 結束（a14）：非預期的 `ok`（例如傳輸層 `$I` 的回覆）過去會在下一個單一行命令送出之前就將其結束，導致該命令遺失 |
| `status`（`<...>`，型別為 `response`） | 重新整理逾時；處理函式從 `\|Bf:\|` 更新規劃器／RX 快取 |
| `error`（`error:N`） | `gcodeHostFlowOnNack()` — 釋放一個 credit；將目前串流**以及**主串流設為 `error`（`command_rejected`）；不會自動重送 |
| 其他 | 由 gcode 主機忽略（記錄為 "useless response"） |

在沒有待處理 credit 的情況下收到的 `error:`（out-of-query）只顯示在狀態列上，不影響串流狀態。

---

### 客戶端輸入的 realtime 分類（a14）

從客戶端（序列主控台、telnet、WebUI…）收到的文字本身不帶命令型別；主機只分類一次，之後型別由 `stream->realtime` 攜帶，永不重新推導。單一位元組在屬於已知的 realtime 命令**或為 0x80–0xFF 之間的任何位元組**時即為 realtime：grbl 1.1 協定（grblHAL 與 FluidNC 亦然）保留延伸 ASCII 範圍作為 realtime 命令，控制器會丟棄其中不認識的命令。若連同 `\n` 一起送出，控制器會剝掉該位元組，並以一個 `ok` 回覆這個空行，主機卻會把它當成自己待處理命令的回覆（失同步，S20；曾在開機時於 USB 序列主控台上看到寄生性的 `0xFE`）。控制字元 0x00–0x1F 不會被重新分類（其意義因韌體而異）。以一般優先權排入佇列的 realtime 命令（例如 socket 客戶端的 `?` ping）也會直接送出，不占用行 credit，也不等待 ack。

---

## 14. 命令跳脫（Escaping）慣例

對於 `single_command` 與 `multiple_commands` 型別，命令之間以未跳脫的 `;` 或 `\n` 分隔。必須以字面形式出現的字元，在送到 `_add_stream()` 之前會先跳脫：

| 要以字面形式送出的內容 | 在命令字串中的寫法 |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;`（兩個字元） | `\\\;` |

任何其他 `\x` 序列都原樣保留（保留反斜線）。跳脫只在 `_add_stream()` 中解析一次，之後字串才存入 `dataStream`。檔案路徑（`fs_stream`、`sd_stream`）永不跳脫或分割。

---

## 15. 可調整的主要常數

所有常數都可以在 `bsp/tasks_def.h` 中依開發板覆寫：

| 常數 | 預設值 | 效果 |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | `handle()` 呼叫之間的延遲。**不要低於 FreeRTOS 的 tick 週期**（`CONFIG_FREERTOS_HZ=100` → 最小 10 ms；更低值會取整為 `vTaskDelay(0)`，使優先權 14 的主機任務變成忙碌迴圈，讓 Core 1 上的 LVGL 挨餓） |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | 每個 tick 的狀態機步驟數。**建議優先使用的輸送量調整手段** — 4 ≈ 100 行/秒；8 ≈ 200 行/秒，且不會增加額外喚醒成本 |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | 無回應逾時 → 串流 `error` + `communication_lost`。僅限 grblHAL：當 `firmware_status` 為 `HOME` 時改用回原點逾時設定（`esp3d_homing_timeout`，單位秒，預設 120，透過 `esp3dGcodeHandler.getHomingTimeoutMs()` 讀取）（grblHAL 在回原點循環期間保持靜默，只在結束時回覆 `$H`），請見 `ack_timeout_ms()` → `linkSilenceTimeoutMs()`（公開方法，序列／USB 序列／USB CDC 的不活動逾時也使用它） |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | 送出 keepalive `?` 之前的靜默時間（在 `wait_for_ack` 與流量閘門關閉兩種情況下皆是） |
| `ESP3D_MAX_STREAM_SIZE` | 50 | 每個佇列的最大筆數（`_scripts` 與 `_streams` 各自獨立計算） |
| `STREAM_CHUNK_SIZE` | 依開發板而異 | 檔案讀取緩衝區大小 — 當設定 `ESP3D_PSRAM_FEATURE` 時使用 PSRAM（`heap_caps_malloc(MALLOC_CAP_SPIRAM)`），否則使用 DRAM |

---

## 16. 錯誤碼（`ESP3DGcodeHostError`）

| 碼 | 名稱 | 原因 |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | 在 `ESP3D_COMMAND_TIMEOUT` 內沒有收到韌體回應 |
| 2 | `data_send` | 傳輸層傳送失敗 |
| 4 | `ack_number` | ACK 序號不符 |
| 5 | `memory_allocation` | `malloc` 回傳 `nullptr` |
| 10 | `unknow` | 未分類的錯誤 |
| 11 | `file_not_found` | 檔案在檔案系統中不存在 |
| 12 | `file_system` | 檔案系統存取或 stat 錯誤 |
| 13 | `empty_file` | 檔案大小回報為 0 |
| 14 | `access_denied` | 開啟檔案被拒絕 |
| 15 | `cursor_out_of_range` | `fseek` 到游標位置失敗 |
| 16 | `list_full` | 佇列已達 `ESP3D_MAX_STREAM_SIZE` 容量 |
| 17 | `aborted` | 串流依使用者要求中止 |
| 18 | `command_too_long` | 行長度超過 255 位元組 |
| 19 | `no_connection` | 送出時未設定輸出客戶端 |
| 20 | `command_rejected` | 韌體回傳 `error:N`（對某一行的負向 ack） |

---

## 17. 元件互動總覽

```mermaid
graph TB
    subgraph gcode_host_module["gcode_host 模組"]
        XS["ESP3DXStream<br/>streamTask · Core 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · Core 0"]
        FLOW["gcodeHostFlow*<br/>CNC / None / 3D 預存根"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["翻譯服務"]
    NOTIF["通知服務"]
    GH["ESP3DGCodeHandlerService<br/>依韌體目標而定"]
    TC["使用中傳輸端用戶端<br/>serial / USB / BT / socket"]

    XS  -->|"begin + handle"| GHS
    XS  -->|起始| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"open / read / close"| FS
    GHS -->|"set_value"| VAL
    GHS -->|轉譯| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"handle + classify RX"| GH
    GHS -->|分派| CMD
    CMD -->|"process to client"| TC
    TC  -->|RX 訊息| GHS
```

---

## 18. 建置備註

- **PSRAM:** 當定義了 `ESP3D_PSRAM_FEATURE` 時,檔案讀取緩衝區會透過 `heap_caps_malloc(MALLOC_CAP_SPIRAM)` 從 PSRAM 配置。若沒有 PSRAM,則會使用固定大小為 `STREAM_CHUNK_SIZE` 位元組的 DRAM 陣列。
- **CMake 流程選擇:** `cmake/features.cmake` 會加入正確的 include 路徑(`-I main/target/<family>/modules/gcode_host`),因此每個目標家族只會編譯一個 `esp3d_gcode_host_flow.cpp`。完整的 CMake 對應請參見 [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。
- **FreeRTOS 通知槽位:** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` 必須 **≥ 4**(wake=0、pause=1、resume=2、abort=3)。`_handle_notifications()` 內的 `static_assert` 會在編譯時期強制執行此限制。
- **記憶體限制:** 與串流節點及訊息配置相關的堆積碎片化指引,請參見 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。
- **記錄:** 流程偵測工具使用 `esp3d_log`(標準詳細輸出,存在於所有建置中)。記錄層級與後端設定請參見 [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。
