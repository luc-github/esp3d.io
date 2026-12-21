---
title: "CNC GCode Host Flow — 流量控制模組"
---

# CNC GCode Host Flow — 流量控制模組

`cnc_gcode_host_flow` 模組是 Pibot 手控制器韌體中，供 GCode 串流使用的 **CNC 專用流量控制閘門**。它会在任何一般優先順序的 GCode 行被传送至 CNC 控制器之前，強制執行四項並行的護衛檢查，並以固定大小的環形緩衝區追蹤在途行，同時透過執行緒安全的介面提供額度（credit）計數。

**建議先閱讀：**

- [`gcode_host.md`](gcode_host.md) — 中央排程器總覽；層級表格；雙佇列系統；串流狀態機
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — 為什麼流量層在編譯時期與核心分離；CMake 選擇；3D 印表機的未來路徑；效能規則
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — 主機狀態機細節；暫停／中斷語意；ACK／逾時／keepalive；閘門讓出（gate-yield）的活鎖預防

---

## 這個模組做什麼

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` 實作了 [gcode_host](gcode_host.md) 核心所需、並供所有 CNC 韌體家族（FluidNC、grblHAL、GRBL）使用的流量控制介面。它会：

- 在 `s_pending_ok` 中追蹤已送出但尚未被確認的行數（`ok` 額度）。
- 在固定大小的環形结构中追蹤所有在途行的線上位元組總數（`s_inflight_bytes`），與 `|Bf:|` 的新鮮度無關。
- 透過 `gcodeHostFlowCanSendLine()` 讓每一條送出的 GCode 行通過四項條件檢查。
- 在送出（`gcodeHostFlowOnLineSent`）、正向確認（`gcodeHostFlowOnAck`）與負向確認（`gcodeHostFlowOnNack`）時更新計數。
- 提供安全的多任務重設路徑（`gcodeHostFlowReset`），供清除（purge）與緊急停止使用。

緊急／即時流量（`ESP3DMessagePriority::high`）**絕不**会呼叫這個模組——它直接透過 `_forwardUrgent()` 處理。請參見 [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 在架構中的位置

```mermaid
graph TD
    subgraph "編譯時期選擇 - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← 本模組"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（寬鬆 stub）"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（stub - Marlin 未來 ⬜）"]
    end

    subgraph "核心 GCode Host（共用）"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "CNC 韌體處理常式"
        GRBLHAL["cnc_grblhal<br/>esp3d_gcode_handler_service"]
        FLUIDNC["cnc_fluidnc<br/>esp3d_gcode_handler_service"]
        GRBL["cnc_grbl<br/>esp3d_gcode_handler_service"]
    end

    HOST -- "gcodeHostFlowCanSendLine()" --> CNC
    HOST -- "gcodeHostFlowOnLineSent()" --> CNC
    HOST -- "gcodeHostFlowOnAck()" --> CNC
    HOST -- "gcodeHostFlowOnNack()" --> CNC
    HOST -- "gcodeHostFlowReset()" --> CNC
    HOST -- "gcodeHostFlowAtInFlightCap()" --> CNC
    CNC -- "esp3dGcodeHandler.getStreamMaxInFlight()\ngetStreamPlannerBlocksFree()\ngetStreamRxBufferSize()\ngetStreamRxBytesFree()\nhasAck()" --> FLUIDNC
    CNC -. "相同介面" .-> GRBLHAL
    CNC -. "相同介面" .-> GRBL
```

CMake links **exactly one** flow implementation per build (`cmake/features.cmake`):

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

沒有執行期多型。Include 路徑：`-I main/target/<family>/modules/gcode_host`。

---

## 內部狀態

所有狀態皆為靜態，並由單一葉階互斥鎖（leaf mutex）保護：

| 變數 | 型別 | 說明 |
|---|---|---|
| `s_pending_ok` | `uint8_t` | 已送出且 `hasAck()` 為 true 的行數，扣除已收到的 `ok`／`error:`。上限為 255。 |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | 固定環形緩衝區：每一在途行的線上位元組長度。 |
| `s_inflight_head` | `uint8_t` | 環形緩衝區中最舊項目的索引。 |
| `s_inflight_count` | `uint8_t` | 環形緩衝區中有效項目的數量。 |
| `s_inflight_bytes` | `uint16_t` | 所有在途行線上位元組的累計總和。 |
| `s_last_block_log_ms` | `uint32_t` | 用於節流 `Flow block` 記錄輸出的時間戳記。 |
| `s_flow_mutex` | `pthread_mutex_t` | 葉階互斥鎖——持有期間不會再取得其他專案鎖。 |

**關鍵常數：**

| 常數 | 值 | 用途 |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | 當剩餘區塊數小於或等於此值時，視為 planner 已滿。與 `jog_screen.cpp` 使用相同數值。 |
| `kFlowBlockLogIntervalMs` | `500 ms` | 重複出現的 `Flow block` 記錄訊息之間的最小間隔（避免 10 ms 重試時造成 UART 洗版）。 |
| `kInFlightRingSize` | `8` | 環形緩衝區容量。必須嚴格大於任何韌體的 `getStreamMaxInFlight()`（目前為 4）。 |

---

## 四個流量閘門

`gcodeHostFlowCanSendLine()` 依序檢查四項條件。全部必須通過：

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{pending_ok ≥\nmax_in_flight?}
    B -- 是 --> BLOCK1["封鎖：'在途上限'\nlog_flow_block() 已節流"]
    B -- 否  --> C{planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- 是 --> BLOCK2["封鎖：'planner 已滿'\nlog_flow_block() 已節流"]
    C -- 否 --> D{"inflight_bytes + wire_len\n> rx_buffer_size?\n（僅在 rx_capacity > 0 時）"}
    D -- 是 --> BLOCK3["封鎖：'rx 視窗'\nlog_flow_block() 已節流"]
    D -- 否 --> E{"wire_len > rx_bytes_free?\n（僅在 rx_free > 0 時）"}
    E -- 是 --> BLOCK4["封鎖：'rx 位元組'\nlog_flow_block() 已節流"]
    E -- 否 --> OK(["return true\n- 允許送出"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

**Gate sources:**

| Gate | Source | Firmware values |
|---|---|---|
| **`ok` credit** | `s_pending_ok` vs `esp3dGcodeHandler.getStreamMaxInFlight()` | FluidNC / grblHAL: 4 |
| **Planner blocks** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` — integer cache updated from `\|Bf:blocks\|` in `processStatus()` | gate inactive until first report |
| **RX window (hard)** | `s_inflight_bytes + wire_len` vs `getStreamRxBufferSize()` | grblHAL: 1024 B, FluidNC: 256 B. Does not depend on `\|Bf:\|` freshness. |
| **RX bytes snapshot** | `wire_len` vs `getStreamRxBytesFree()` — from last `\|Bf:bytes\|` field | gate inactive until first status report |

When blocked, `gcodeHostFlowCanSendLine()` returns `false` and the host saves the pending line per-stream (`_flow_pending_line` / `_flow_pending_cursor`) then yields back to `ready_to_read_cursor` — so queued scripts (e.g. the GRBL `?` poller that refreshes `|Bf:|`) can run and reopen the gate. See [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield".

---

## Public API

All functions are declared in `esp3d_gcode_host_flow.h` (include path from CMake). Called from the GCode host task except `gcodeHostFlowReset()`, which is also called from purge/emergency paths on arbitrary tasks.

### `gcodeHostFlowReset()`

Atomically zeroes `s_pending_ok`, empties the in-flight ring, and resets `s_inflight_bytes`. Thread-safe on any task. Prevents "phantom credit / RX window overrun" races between the host task and purge/emergency paths.

**Called from:** stream start, abort, `_clearAllStreams`, timeout error path.

---

### `gcodeHostFlowPendingOk()`

Returns `s_pending_ok` under lock. The host uses this to decide whether to enter `wait_for_ack`.

---

### `gcodeHostFlowAtInFlightCap()`

Returns `true` when `s_pending_ok >= getStreamMaxInFlight()`. Called by the host after a successful send to decide between entering `wait_for_ack` (saturated) or chaining directly to the next line.

---

### `gcodeHostFlowOnLineSent(cmd)`

Called immediately after a line is dispatched to the transport. If `hasAck(cmd)` is `true` (not a realtime command), increments `s_pending_ok` and pushes the wire byte length (`strlen(cmd)`, which already includes the host-appended `'\n'`) into the in-flight ring.

Realtime commands (`?`, `!`, `~`, `0x18`, …) return `false` from `hasAck()` and do not consume a credit.

---

### `gcodeHostFlowOnAck()`

Called on `ok` received. Decrements `s_pending_ok` (floor 0), pops the oldest ring entry, reduces `s_inflight_bytes`.

---

### `gcodeHostFlowOnNack()`

Called on `error:N` received. Same credit accounting as `gcodeHostFlowOnAck()` — `error:N` is the **negative acknowledge of exactly one line** and releases one credit. Stream abort (stopping the job, injecting the stop script) is the host's responsibility.

---

### `gcodeHostFlowOnError()` *(internal linkage)*

Calls `gcodeHostFlowReset()`. Invoked on timeout or link-lost detection by the host.

---

## 執行緒安全模型

```mermaid
graph LR
    HT["GCode 主機任務\n（核心 0）"]
    PT["清除／緊急路徑\n（任何任務）"]
    MU["s_flow_mutex\n（pthread 葉互斥鎖）"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "重設" --> MU
```

`s_flow_mutex` 是**葉階互斥鎖**：取得它時不會持有其他專案鎖。鎖內只做整數運算、一次 `millis()` 讀取與記錄呼叫——沒有記憶體配置、沒有 I/O、沒有 FreeRTOS API。

此互斥鎖避免了 §2.15 的競態：若主機任務正在處理 ack 的中途，由清除路徑送來 `gcodeHostFlowReset()`，否則會扣掉已歸零的計數器，或使 `s_inflight_bytes` 與 `s_pending_ok` 不一致。

---

## 資料流——行的生命週期

```mermaid
sequenceDiagram
    participant HOST as GCode Host 任務
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as CNC 控制器

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt 閘門開啟 - 允許送出
        HOST->>CNC: 送出 cmd\n（透過 transport）
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true（一般行）
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: 進入 wait_for_ack？

        CNC-->>HOST: "ok" 或 "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: host 將串流設為 error 狀態
        end
    else 閘門關閉 - 讓出
        HOST->>HOST: 儲存至 _flow_pending_line\n讓出 → ready_to_read_cursor
    end
```

---

## 飛行中環形緩衝區內部細節

The ring records the wire byte length of every unacknowledged line so that the hard RX window gate does not depend on stale `|Bf:|` reports.

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`**——在 `(head + count) % kInFlightRingSize` 處附加。環形緩衝區溢位（理論上不會發生——環形緩衝區大於 `max_in_flight`）會以 `esp3d_log_e` 記錄，並跳過該槽位，而不是悄悄破壞 `s_inflight_bytes`。
- **`inflight_pop()`**——從 `head` 移除、推進 `head`，並從 `s_inflight_bytes` 扣除釋放的長度。環形緩衝區為空時靜默不動作。
- 兩個輔助函式皆為 `static`（檔案內部），且必須在 `s_flow_mutex` 之下呼叫。

---

## 閘門與主機狀態機互動

flow 模組不會驅動狀態機;它只是一個純閘門,在 `send_gcode_command`(TX 路徑)與 `_parseResponse`(RX 路徑)這兩個固定點被呼叫。

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : 已讀取 G-code 行

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\n或 single_command 一律等待
    send_gcode_command --> ready_to_read_cursor : 閘門開啟,額度可用

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : 閘門開啟
        check_gate --> yield_pending : 閘門關閉
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : 儲存 _flow_pending_line\n返回 ready_to_read_cursor
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : 逾時 → OnError() → Reset()
```

`yield_pending` 分支是防止活鎖(livelock)的機制。若沒有它,當規劃器已滿時,不可中斷的 `send_gcode_command` 狀態會永遠阻塞——狀態機卡在那裡時,負責更新 `|Bf:|` 的 `?` 狀態輪詢腳本永遠無法執行。

---

## 與 `none` target 存根(stub)的關係

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` 為所有公開函式提供空的 no-op 實作。`gcodeHostFlowReset()` 是空函式主體。`none` handler 的 `hasAck()` 無條件回傳 `true`,因此所有發送都會成功,不需要任何額度追蹤。此實作供 `TARGET_FW_NONE`(無介面 / CI 建置測試設定)使用。

---

## 記錄慣例

所有記錄呼叫都使用 `esp3d_log`(標準 verbose,一律會編入)。在 bring-up 期間,一般 `idf.py monitor` 工作階段仍能看到這些記錄。

| 記錄標籤 | 頻率 | 內容 |
|---|---|---|
| `Flow sent` | 每發送一行 | `pending`、`bf`、`rx`、`inflight_bytes`、`ack` 旗標 |
| `Flow ack` | 每收到一次 `ok` | `pending`、`bf`、`rx`、`inflight_bytes` |
| `Flow nack` | 每收到一次 `error:N` | `pending`、`inflight_bytes` |
| `Flow block` | 節流——每 500 ms 最多 1 次 | 原因字串、行長度、所有計數器 |
| `Flow reset` | 重設且 `pending_ok > 0` 時 | 先前的 `pending_ok` 值 |
| `Flow error` | 呼叫 `gcodeHostFlowOnError()` 時 | 固定字串 |

串流驗證完成後,若要讓 flow 記錄靜音,只需在 `esp3d_gcode_host_flow.cpp` 內把 `esp3d_log(` 改名為 `esp3d_log_d(`。請參見 [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。

---

## 效能限制

- **每行不做堆積配置**。所有狀態皆為靜態(環形陣列 + 一般整數)。
- `gcodeHostFlowCanSendLine()` 內**不解析字串**。handler 維護由 `processStatus()` 更新的整數快取(`_stream_planner_blocks`、`_stream_rx_bytes`)。
- 每行的閘門成本:一次 `pthread_mutex_lock` + 四次整數比較 + 一次 `pthread_mutex_unlock`。相對於 10 ms 的主機 tick 與傳輸 I/O 延遲,可忽略不計。
- `kInFlightRingSize`(8)必須嚴格大於韌體的 `getStreamMaxInFlight()`(目前為 4)。若提高 `max_in_flight`,請一併加大環形緩衝區大小。
- 此模組禁止使用虛函式、`std::function` 與每行堆積配置——請參見 `gcode_host_architecture.md` §「效能規則」。

---

## 另請參見

| 文件 | 關聯 |
|---|---|
| [`gcode_host.md`](gcode_host.md) | 完整的 gcode_host 模組:排程器、佇列系統、串流資料結構、狀態機 |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 分層表格、CMake 選擇、3D 印表機未來規劃、效能規則 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 狀態機細節、ACK/逾時/keepalive、閘門讓出的活鎖修正、恢復時的光標回退 |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC handler——`processStatus()`、`hasAck()`、`getStreamMaxInFlight()`、緩衝區快取 |
| [`cnc_grblhal.md`](cnc_grblhal.md) | grblHAL handler——相同介面,不同的 RX 緩衝區大小(1024 B) |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL handler |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 緊急旁路(`_forwardUrgent`)——為何高優先權流量永不呼叫 flow 函式 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸生命週期;`gcodeHostFlowReset()` 如何納入連線中斷的恢復流程 |
