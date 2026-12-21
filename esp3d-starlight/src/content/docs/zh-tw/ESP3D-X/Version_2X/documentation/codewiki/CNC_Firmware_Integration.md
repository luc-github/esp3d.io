---
title: "CNC 韌體整合"
---

# CNC 韌體整合

## 目的

`CNC_Firmware_Integration` 模組是**手動控制器（pendant）韌體與所連接 CNC 控制器之間的雙向橋樑**。它負責：

- 透過優先佇列與 FreeRTOS 串流引擎（`ESP3DGCodeHostService`），排程、節流並確認每一條送出的 G-code 或 ESP 命令。
- 解析韌體通訊協定回應（狀態回報、`ok`/`error` 確認、檔案清單、解析器狀態），並將解碼後的數值發布到可觀察的 `ESP3DValues` 儲存區，讓 UI 即時反應。
- 在每一行送出之前強制執行流量控制閘門，避免超出控制器的 RX 緩衝區與規劃器佇列。
- 管理各韌體家族的連線階段生命週期（啟動序列、MPG token 協商、狀態輪詢）。

此模組是**針對每個韌體目標編譯一次**。CMake 在建置時只會選擇一個韌體處理常式與一個流量控制實作 — 沒有執行期多型的額外開銷。

相同的核心（`ESP3DGCodeHostService`、`ESP3DXStream`）也服務於**3D 印表機領域**：Marlin 處理常式與 3D 印表機流量層已作為基礎存在（`main/target/3dprinter/`）。Repetier 與 Smoothieware 僅是佔位（`description.txt`，無程式碼）。

---

## 架構總覽

### 模組在韌體堆疊中的位置

```mermaid
graph TD
    subgraph Producers["命令產生器"]
        UI["UI 畫面\njog / 狀態 / 巨集 / 測頭"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\n處理常式"]
        MACRO["巨集管理員\nSD / Flash 指令碼"]
    end

    subgraph CNC_Firmware_Integration["CNC 韌體整合"]
        XS["ESP3DXStream\n傳輸協調器"]
        GHS["ESP3DGCodeHostService\n排程器 · 狀態機 · 檔案 I/O"]
        FLOW["gcodeHostFlow*\n流量控制閘門"]
        HANDLER["ESP3DGCodeHandlerService\n韌體通訊協定處理常式"]
    end

    subgraph Transports["輸出傳輸 - 單一啟用"]
        SER["序列 UART"]
        USB["USB 序列"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["核心 - ESP3DValues"]
        EV["esp3dXValues\n可觀察狀態儲存區"]
    end

    UI & CMD & HTTP & MACRO -->|處理訊息| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|分類 RX / 傳送| HANDLER
    HANDLER -->|set_value| EV
    EV -->|訂閱| UI
    GHS -->|派送| Transports
    Transports <-->|位元組| CNC["CNC 韌體\nFluidNC / grblHAL / GRBL"]
```

### 建置階段圖層選擇

```mermaid
graph LR
    subgraph Core["核心 - 所有目標共用"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["流程層 - 每次建置編譯一個"]
        CNC_F["CNC 流程\ntarget/cnc/modules/gcode_host/\nok credit + 規劃器 + RX 閘門"]
        PRN_F["3D 印表機流程\ntarget/3dprinter/modules/gcode_host/\nok credit + RX 視窗"]
        NONE_F["None 流程\ntarget/none/modules/gcode_host/\n寬鬆樁函式"]
    end

    subgraph Handler["處理常式 - 每次建置編譯一個"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin（前置作業）\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## 雙佇列系統

主機服務維護兩個獨立的串流佇列，每 10 ms 的 tick 處理一次：

```mermaid
graph TB
    subgraph Scripts["_scripts - 立即 / 優先佇列"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - 長時間執行的檔案任務佇列"]
        M1["fs_stream - 任務 1"]
        M2["fs_stream - 任務 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["作用中的串流\n_current_stream_ptr"]

    Scripts -->|"優先處理"| SEL
    Streams -->|"當 _scripts 為空時作為備援"| SEL
    SEL --> ACT
```

Scripts always preempt file streams at `ready_to_read_cursor` or `paused` states. A file stream paused while scripts run auto-resumes once the script queue drains.

---

## 資料流狀態機

Each queued stream advances through the following states (up to 4 steps per 10 ms tick):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : 檔案已開啟／指令已就緒
    ready_to_read_cursor --> read_cursor : 無待處理的請求
    ready_to_read_cursor --> pause : 已請求暫停
    read_cursor --> send_gcode_command : 已讀取 G-code 行
    read_cursor --> end : cursor == totalSize
    send_gcode_command --> wait_for_ack : 已達進行中上限
    send_gcode_command --> ready_to_read_cursor : 有可用額度
    send_gcode_command --> ready_to_read_cursor : 流量閘門關閉－讓出並儲存該行
    wait_for_ack --> ready_to_read_cursor : 已收到 ok
    wait_for_ack --> wait_for_ack : 靜默 2 秒，即時模式？傳送 keepalive
    wait_for_ack --> error : 收到錯誤，指令被拒
    wait_for_ack --> error : 逾時 10 秒，連線遺失
    pause --> paused
    paused --> resume : 恢復通知
    resume --> paused : 已設定 _resume_pending
    error --> end
    end --> [*]
```

保活訊號 `?` 會走高位優先順序路徑傳送（不需要流量額度），因此 10 秒逾時只會在連線死掉時觸發，而不會在進給暫停（feed hold）或長時間停留（dwell）期間觸發。同樣的 2 秒 ping 也在保護已關閉的流量閘門：若 ping 在 10 秒內都未獲得回應，即宣告連線遺失。`error:` 是針對恰好一行命令的負向確認：會釋放一個額度，目前串流與主檔案串流會進入 `error`（`command_rejected`）；不會重送。詳情：[gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)，「ACK、逾時與錯誤」。

---

## CNC 流量控制閘門

`gcodeHostFlowCanSendLine()` 在送出任何一般 G-code 行之前，會評估四個條件：

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"planner blocks > 閾值?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ rx_bytes_free 快照?"}
    OK["✅ 可傳送"]
    BLOCK["🚫 讓出給 ready_to_read_cursor\n（保留該行 - 指令碼重新整理 Bf）"]

    SEND --> C1
    C1 -- 否 --> BLOCK
    C1 -- 是 --> C2
    C2 -- 否 --> BLOCK
    C2 -- 是 --> C3
    C3 -- 否 --> BLOCK
    C3 -- 是 --> C4
    C4 -- 否 --> BLOCK
    C4 -- 是 --> OK
```

| Gate | Threshold |
|------|-----------|
| **ok credit** | `getStreamMaxInFlight()` — 4 for FluidNC / grblHAL / GRBL |
| **Planner buffer** | ≤ 5 free blocks → blocked (`kPlannerBlocksThreshold`) |
| **RX window (hard)** | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B, GRBL: 128 B by default, updated from `[OPT:]` |
| **RX bytes snapshot** | `|Bf:bytes|` from last status report |

The 3D printer flow (Marlin groundwork) keeps only the ok credit (1 line in flight) and the same character-counting RX window (120 B): classic Marlin has no `|Bf:|` planner report.

---

## 韌體處理常式比較

| Feature | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| Status reporting | Poll `?` at interval | Auto-report (`$Report/Interval`) | Poll `?` / auto-report (`$481`) |
| SD card files | Pendant SD only (streamed) | Firmware SD (`$SD/Run=`) | Firmware SD (firmware run cmd) |
| MPG token machine | No | No | Yes (4 states, `0x8B`) |
| Homing queries | `$22` only | Per-axis (`$/axes/x/homing/…`) | `$22` + `$44`–`$49` |
| Error format | `error:N` (codes 1–38) | `error:N` (codes 1–152) | `error:N` (codes 1–88, 253) |
| Alarm format | `ALARM:N` (codes 1–9) | `[MSG:ERR:…]` rich | `ALARM:N` (codes 1–21) |
| RX buffer | 128 B (from `[OPT:]`) | 256 B | 1024 B |
| Startup phases | 4-phase | 6-phase | 10-phase |
| Macro execution | Stream from pendant SD | `$SD/Run=<path>` | Firmware run command |

---

## 優先權與緊急繞過

High-priority messages bypass flow control entirely:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)\n繞過流程 - TX 優先\n（即時：!、~、0x18、0x85、?）"]
    QUEUE["一般 RX 佇列\n資料流狀態機 + 流量控制"]

    MSG --> CHK
    CHK -- 是 --> URG
    CHK -- 否  --> QUEUE
```

---

## 遺失行、輸入溢位與重置

在送往控制器或從控制器回來的途中遺失一行，會破壞 ok 額度的記帳（`ok` 永遠不會來，或是針對主機不認識的行才來）。主機會明確處理每一次遺失，而不是等待逾時。偵測過程不需配置記憶體，且可在任何任務中運作（`main/core/esp3d_client.cpp`）；主機任務在 `handle()` 中消費這些旗標。

| 事件 | 偵測方式 | 主機反應 |
|---|---|---|
| **記憶體飽和**（情況 A）— 因堆積低於准入保留量而拒絕輸入行（6144 B 可用 / 最大區塊 2048 B；CNC 連線的關鍵行降至 3072 / 1024 B） | `esp3d_rx_overflow_raise()` | 完整清除所有佇列、發出嚴重警示、**關閉輸入**：除了 CNC 連線與單一安全即時命令（`! ~ ? 0x18 0x85`）之外，所有輸入都會被拒絕，直到使用者按下 Restart 或 Recover 為止。輸入關閉期間，韌體狀態圖示與畫面會顯示 `ERROR` |
| **本機緩衝區溢位**（情況 B）— 某個來源的佇列已滿，但記憶體正常 | `esp3d_rx_buffer_lost(origin)` | 只清除該來源，並發出非阻塞通知；來自其他來源的 SD 任務會繼續執行 |
| **要送給控制器的行未送出**（寫入錯誤、CNC 輸出客戶端的 TX 佇列已滿） | `esp3d_tx_line_lost(client)` | 重置流量、停止串流，通知 "Lines to CNC not sent: stream stopped" |
| **低記憶體下丟棄孤立的輸入行**（無突發流量） | `esp3d_rx_isolated_drop_take()` | 丟棄該行，不清除佇列；警告 "Low memory: command dropped"（每 10 秒最多一次） |
| **控制器連線階段重置** — 軟重置或控制器重新開機後的歡迎橫幅 | 韌體處理常式呼叫 `gcodeHostService.requestControllerSessionReset()` | `consumeControllerSessionReset()` 丟棄主機狀態；正在執行的任務會以訊息中止 |
| **使用者 Restart / Recover**（韌體狀態畫面、嚴重警示） | `gcodeHostService.resetAll()` | 最多等待 500 ms 讓主機 tick 處於閒置，丟棄所有佇列、清除溢位旗標、**重新開啟輸入**、清除嚴重警示。若被拒絕（逾時），下一次送出的軟重置仍會觸發連線階段重置路徑 |

由其他任務呼叫的清除作業（`resetAll()`、`purgeByOrigin()`、`purgeByRequestId()`）與主機 tick 一樣，都在相同的互斥機制下執行（`_emergency_stopping` + 等待閒置）。詳情：[gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)（「來自其他任務的清除作業」）與 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3「低記憶體准入防護」。

---

## 原始檔對應表

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h/.cpp   ← ESP3DGCodeHostService, dual queues, state machine
├── esp3d_gcode_host_types.h          ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h/.cpp             ← ESP3DXStream, transport orchestrator

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← CNC flow gates (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← Permissive stubs (TARGET_FW_NONE)

main/target/cnc/fluidnc/
└── esp3d_gcode_handler_service.h/.cpp ← FluidNC protocol handler

main/target/cnc/grbl/
└── esp3d_gcode_handler_service.h/.cpp ← GRBL 1.1 protocol handler

main/target/cnc/grblhal/
└── esp3d_gcode_handler_service.h/.cpp ← grblHAL protocol handler

main/target/3dprinter/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← 3D printer flow (ok credit + RX window)

main/target/3dprinter/marlin/
└── esp3d_gcode_handler_service.h/.cpp ← Marlin protocol handler (groundwork)

main/target/none/
└── esp3d_gcode_handler_service.h/.cpp ← Null stub handler (inline methods; the .cpp only defines the global instance)

main/core/esp3d_client.cpp            ← Low-memory admission guard, lost-line / overflow flags
```

---

## 核心元件文件

| Document | Topic |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | 核心＋領域流程拆分、CMake 接線、測試範圍 |
| `docs/architecture/gcode_host_streaming_flow.md` | 狀態機細節、暫停／繼續／中止語意、流量閘門 |
| `docs/architecture/esp3d_message_priority_system.md` | 一般優先權與高優先權訊息的路由 |
| `docs/architecture/connection_management.md` | 傳輸生命週期、連線狀態 |
| `docs/features/feature_resource_matrix.md` | 功能相容性、WiFi／CNC 使用模型 |
| `docs/guides/esp32_memory_constraints.md` | 串流節點的堆積記憶體、碎片化與配置規則 |
| `docs/guides/esp3d_log_guide.md` | `esp3d_log` 巨集、流程追蹤量測 |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | 輸入溢位案例 A／B、S7（UART 環形緩衝）、S21（TX 遺失）、測試狀態 |

## 相關模組

- [none_target](none_target.md)


## 設計文件（儲存庫）

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
