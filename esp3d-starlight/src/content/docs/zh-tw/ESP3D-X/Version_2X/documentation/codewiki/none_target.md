---
title: "None Target — 空 CNC 韌體存根"
---

# None Target — 空 CNC 韌體存根

`none_target` 模組是 [CNC Firmware Integration](CNC_Firmware_Integration.md) 層的**空韌體目標（null firmware target）**。它為 [GCode host service](gcode_host.md) 及其流量控制層所需的每個介面，提供可安全編譯的 no-op 存根（stub）實作，讓韌體在沒有任何作用中的 CNC 韌體後端（無 FluidNC、Grbl 或 GrblHAL）的情況下，仍能建置並執行。

**請先閱讀：**

- [`gcode_host.md`](gcode_host.md) — 中央排程器；host 工作如何呼叫 handler 與 flow hook
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — 本模組在連結時間所取代的實際流量控制實作
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — 分層表格；CMake 目標選擇；為何此切割發生在連結時間而非執行時間

---

## 本模組的功能

`none_target` 滿足每個韌體建置都必須提供的兩個連結時間介面：

1. **`ESP3DGCodeHandlerService`** — host 工作會呼叫的 handler 單例，用於指令分類、ACK 偵測、啟動字串與韌體工作階段生命週期。
2. **`gcodeHostFlow*` 函式** — host 工作在每次送出、ACK、NACK 與重設事件時所呼叫的流量閘門 hook。

所有實作皆為純 no-op 或傳回安全常數。不會開啟任何傳輸、不會送出任何 GCode，也不會解析任何韌體回應。

---

## 在架構中的位置

```mermaid
graph TD
    subgraph "建置時間選擇 - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（實際 flow：ok credit + planner/RX 閘門）"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>（寬容存根 ← 本模組）"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（存根 - Marlin 未來 ⬜）"]
    end

    subgraph "Handler 選擇 - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>（inline 存根 ← 本模組）"]
    end

    subgraph "核心 GCode Host（共用）"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake links **exactly one** flow implementation and **exactly one** handler per build:

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## 來源檔案

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — 處理常式存根

### Enums

Both enums are declared here and must also exist in every real handler header so call sites compile identically regardless of the selected target.

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

識別韌體層級注入的指令。`getFwCommandString()` 對 none target 中的每個值都傳回 `""`。

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

將 GCode 行分類為佇列或即時（real-time）。none target 將每個指令都視為 `unknown`，且永不路由即時流量。

---

### `ESP3DGCodeHandlerService`

一個沒有任何成員狀態的 `final` 類別。每個方法都直接在標頭檔中以 inline 定義。檔案層級宣告了一個全域實體：

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### 生命週期方法

| 方法 | 傳回 | 行為 |
|---|---|---|
| `begin()` | `true` | 一律回報成功；沒有實際的初始化。 |
| `handle()` | — | 純 no-op；由 host 工作週期性呼叫。 |
| `end()` | — | 純 no-op；在關閉時呼叫。 |
| `started()` | `false` | 表示沒有作用中的韌體工作階段。host 工作會以此跳過主動串流迴圈。 |

#### 指令分類

| 方法 | 傳回 | 行為 |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | 不解析；每一行都是不透明的。 |
| `isRealTimeCommand(const char *)` *(static)* | `false` | 不識別任何即時指令。 |
| `hasMultiLineReport(const char *)` | `false` | 預期不會有多行回應。 |
| `processCommand(const char *)` | `false` | 指令被靜默丟棄。 |

#### ACK／流量控制查詢

這些方法由 host 工作與流量控制層呼叫。none target 的值經過特別選擇，確保 host 永遠不會因為等待永遠不會發生的事件而死鎖。

| 方法 | 傳回 | 為何使用此值 |
|---|---|---|
| `isAckNeeded()` | `false` | 沒有待處理的 ACK → host 永不進入 `wait_for_ack`。 |
| `hasAck(const char *)` | `true` | 每一行收到的內容都被視為隱含的 ACK；不會無限期保留任何 credit。 |
| `getLineResend()` | `0` | 永不要求重送任何行。 |
| `getStreamMaxInFlight() const` | `1` | 保守的視窗；即使被呼叫，也能讓 host 的 flow 迴圈保持顯而易見地正確。 |
| `canAcceptStreamLine(size_t) const` | `true` | 永遠可就緒；沒有傳輸背壓。 |

#### 通訊

| 方法 | 傳回 | 行為 |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | GCode 被靜默丟棄；未連接任何傳輸。 |
| `forwardToScreen(const char *)` | `false` | 沒有可轉送的內容；不會有任何韌體回應送達。 |
| `getLastError()` | `""` | 不追蹤任何錯誤狀態。 |

#### 啟動與診斷

| 方法 | 傳回 | 行為 |
|---|---|---|
| `getInitCommand()` | `""` | 沒有韌體特定的初始化字串。 |
| `sendStartupCommands()` | `false` | 未送出任何指令。 |
| `resetStartupCommandsSent()` | — | 純 no-op。 |
| `sendPingCommand()` | `false` | 未送出任何 keepalive。 |
| `updateReportingInterval(uint32_t)` | `false` | 未設定任何回報。 |
| `getFwCommandString(FW_GCodeCommand)` | `""` | 未定義任何韌體指令字串。 |

---

## `esp3d_gcode_host_flow.cpp` — 流量控制存根

提供 `esp3d_gcode_host_flow.h` 中所宣告之流量閘門 hook 函式的 no-op 實作。[cnc_gcode_host_flow](cnc_gcode_host_flow.md) 模組為 CNC 建置提供實際實作；none target 在連結時間將其取代。

### 函式

| 函式 | 傳回 | 與實際實作相比的行為 |
|---|---|---|
| `gcodeHostFlowReset()` | — | 純 no-op。實際版本：以原子方式將 `pending_ok` 歸零、清空 in-flight 環形緩衝、重設 `inflight_bytes`。 |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | 一律允許送出；忽略 `line_len`。實際版本：檢查四個並行閘門（ok credit、planner 區塊、RX 視窗、RX 位元組快照）。 |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | 純 no-op；丟棄 `cmd`。實際版本：當 `hasAck(cmd)` 為 true 時，遞增 `pending_ok` 並將線上位元組長度推入 in-flight 環形緩衝。 |
| `gcodeHostFlowOnAck()` | — | 純 no-op。實際版本：遞減 `pending_ok`、彈出環形緩衝中最舊的項目、減少 `inflight_bytes`。 |
| `gcodeHostFlowOnNack()` | — | 純 no-op。實際版本：與 `OnAck` 相同的計帳；`error:N` 會釋放一個 credit。 |
| `gcodeHostFlowOnError()` | — | 純 no-op。實際版本：呼叫 `gcodeHostFlowReset()`。 |
| `gcodeHostFlowAtInFlightCap()` | `false` | 回報視窗永遠開啟。實際版本：當 `pending_ok >= getStreamMaxInFlight()` 時傳回 `true`。 |
| `gcodeHostFlowPendingOk()` | `0` | 不追蹤任何 in-flight 行。實際版本：在 mutex 保護下傳回 `s_pending_ok`；host 以此決定是否進入 `wait_for_ack`。 |

> **注意：** 此 none target 存根中存在 `gcodeHostFlowReset()`。該函式在實際的 [cnc_gcode_host_flow](cnc_gcode_host_flow.md) 中也會被呼叫，但在那裡被列為由 `gcodeHostFlowOnError()` 觸發的內部重設——none 存根與實際實作共用 `esp3d_gcode_host_flow.h` 中相同的公開宣告。

---

## 保守的預設值 — 理由

存根的傳回值經過選擇，讓 [GCode host 工作](gcode_host.md) 無論 tick 多少次，都能維持在安全的閒置狀態：

| 存根值 | 效果 |
|---|---|
| `started()` → `false` | host 完全跳過主動串流迴圈。 |
| `gcodeHostFlowCanSendLine()` → `true` | 即使 host 真的迭代也不會死鎖；不會保存待處理行，也不會活鎖。 |
| `gcodeHostFlowAtInFlightCap()` → `false` | host 在 no-op 送出後永不進入 `wait_for_ack`。 |
| `hasAck()` → `true`、`gcodeHostFlowPendingOk()` → `0` | 任何行都不會因為等待永遠不會到來的 ACK 而被重試或保留。 |
| `isAckNeeded()` → `false` | 在 host 層級提供一致的多餘防護。 |
| `getStreamMaxInFlight()` → `1` | 輕鬆滿足任何 `pending_ok < max_in_flight` 檢查。 |

---

## 記憶體佔用

所有 `ESP3DGCodeHandlerService` 方法在標頭檔中都是 `inline`；不會為該類別本身產生任何編譯單元。`esp3d_gcode_host_flow.cpp` 編譯後只產生八個簡單函式，其中數個甚至簡化為單一行 `ret` 指令。

沒有動態配置、沒有 FreeRTOS 物件、沒有 mutex、沒有靜態狀態。none target 對韌體映像的程式碼大小增加可以忽略不計。

---

## 另請參見

| 文件 | 關係 |
|---|---|
| [`gcode_host.md`](gcode_host.md) | 完整的 gcode_host 模組：排程器、雙佇列、狀態機、flow hook 的呼叫方式 |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | 實際的 flow 實作——CNC 目標會連結它而非本檔案；說明全部四個閘門與 in-flight 環形緩衝 |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 分層表格、CMake 選擇、效能規則、未來的 3D 印表機路徑 |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | 上層模組總覽 |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC handler——`processStatus()`、`hasAck()`、緩衝快取 |
| [`cnc_grblhal.md`](cnc_grblhal.md) | GrblHAL handler |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL handler |
