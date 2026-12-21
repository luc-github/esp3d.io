---
title: "cnc_grblhal 模組"
---

# cnc_grblhal 模組

## 簡介

`cnc_grblhal` 模組是 CNC 韌體整合層中針對 grblHAL 的實作。它提供與 [grblHAL](https://github.com/grblHAL) 控制器的完整雙向通訊：解析其狀態報告與括號回應、管理多階段啟動序列、實作以 MPG token 為基礎的存取控制狀態機，並更新可觀察數值系統，讓 UI 能即時反應。

這是專案中三個 CNC 韌體目標之一（`cnc_grbl`、`cnc_fluidnc` 與 **`cnc_grblhal`**）。三者共用相同的抽象介面（宣告於 `none_target` stub 中），並以相同方式被 [GCode host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 串流引擎與 `grblhal_module` UI 畫面使用。

---

## 架構總覽

```mermaid
graph TD
    subgraph "傳輸層"
        SERIAL[序列埠 / USB-序列埠]
        BT[Bluetooth SPP / BLE]
        TCP[Socket 用戶端]
        WS[WebSocket 用戶端]
    end

    subgraph "核心平台"
        CMD[ESP3DCommands\ndispatch / canSendData]
        VALUES[ESP3DValues\n可觀察狀態]
        SETTINGS[ESP3DSettings\nNVS 設定]
        GCODE_HOST[GCode Host 服務\n串流引擎]
    end

    subgraph "cnc_grblhal 模組"
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[MPG 狀態機\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[啟動序列\n階段 0-9]
        PARSER[通訊協定解析器\nprocessStatus / processCommand\ngetType]
        HOMING[歸零查詢\n$22 / $44-$49]
        HISTORY[訊息歷史\n以 pthread-mutex 保護的 deque]
    end

    subgraph "grblHAL UI 畫面"
        STATUS_SCR[狀態畫面]
        JOG_SCR[Jog 畫面]
        FILES_SCR[檔案畫面]
        PROBE_SCR[探測畫面]
        TOOL_SCR[換刀畫面]
        FW_STATUS[韌體狀態畫面]
    end

    SERIAL & BT & TCP & WS -->|原始位元組| CMD
    CMD -->|傳入資料| HANDLER
    HANDLER -->|分類後的資料| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|訂閱| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|派送訊息| CMD
    CMD -->|傳出資料| SERIAL & BT & TCP & WS
    SETTINGS -->|輪詢間隔\nMPG 啟用旗標| HANDLER
    GCODE_HOST -->|sendGcode 呼叫| HANDLER
    HANDLER -->|流量控制指標| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## 模組結構

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

The module exposes a single global singleton:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## 關鍵概念

### 1. grblHAL 通訊協定

grblHAL 在經典的 GRBL 文字協定之上，增加了其他的回應 token、即時命令位元組，以及括號資訊區塊。

#### 狀態報告

以 `<State|field1:val1|field2:val2|...>` 的形式發出 — 由 `?`（輪詢）觸發，或在啟用自動回報（`$481`）時自動發出。

| 欄位 | 範例 | 說明 |
|-------|---------|-------------|
| State | `<Idle` | 機器狀態：Idle、Run、Hold、Jog、Alarm…… |
| `MPos:` | `MPos:0.000,0.000,0.000` | 機器位置（最多 6 軸） |
| `WPos:` | `WPos:0.000,0.000,0.000` | 工作位置（最多 6 軸） |
| `WCO:` | `WCO:0.000,0.000,0.000` | 工作座標偏移 |
| `FS:` | `FS:500,0` | 進給速率與主軸轉速 |
| `Ov:` | `Ov:100,100,100` | 進給／快速／主軸重寫倍率（%） |
| `Pn:` | `Pn:XY` | 作用中的輸入接腳 |
| `A:` | `A:FM` | 輔助裝置狀態 |
| `Bf:` | `Bf:35,1024` | 緩衝區：規劃器區塊剩餘數、RX 位元組剩餘數 |
| `SD:` | `SD:50.5,file.nc` | SD 工作進度與檔案名稱 |
| `Ln:` | `Ln:1500` | 目前執行的行號 |
| `H:` | `H:1,7` | 已歸零狀態與軸線遮罩 |
| `TLR:` | `TLR:0` | 刀具長度參考已設定旗標 |
| `MPG:` | `MPG:1` | MPG token 狀態（grblHAL 專屬） |
| `AR:` | `AR:200` | 自動回報間隔（毫秒） |

#### 括號回應

| 樣式 | 說明 |
|---------|-------------|
| `[VER:...]` | 來自 `$I` 的韌體版本 |
| `[OPT:flags,blocks,bytes]` | 來自 `$I` 的建置選項與緩衝區大小 |
| `[AXS:N:names]` | 來自 `$I` 的軸數與名稱字串 |
| `[BOARD:...]` | 來自 `$I` 的開發板名稱 |
| `[NEWOPT:...]` | 延伸選項 — 會解析 `MPG` 與 `SD` 標籤 |
| `[GC:...]` | 來自 `$G` 的解析器狀態 |
| `[PRB:...]` | 探測結果 |
| `[FILE:...]` | 來自 `$F` 平面清單的 SD 檔案項目 |
| `[MSG:ERR:...]` | 韌體錯誤訊息 |
| `[MSG:INFO:...]` | 韌體資訊訊息 |
| `[MSG:Pgm End]` | 程式結束通知 |
| `[MSG:Homed...]` | 歸零完成通知 |

#### 錯誤與警報代碼

grblHAL 使用數字代碼：`error:N`（代碼 1–88、253）與 `ALARM:N`（代碼 1–21）。模組維護內部的查詢表（`grblhal_error_text` / `grblhal_alarm_text`），並同時格式化出精簡狀態（例如 `"ERROR:3"`）與供 UI 使用的人可讀描述。

---

### 2. 即時命令常數

所有單位元組的即時命令都在標頭檔中以字串常數定義。它們會繞過流量控制，永遠不需要換行或 `ok` 確認。

#### 標準 GRBL 即時命令

| 常數 | 位元組 | 用途 |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | 輪詢狀態報告 |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | 進給保持 |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | 循環啟動／繼續 |
| `GRBL_RT_SOFT_RESET` | `0x18` | Ctrl-X 軟體重置 |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | 安全門切換 |
| `GRBL_RT_JOG_CANCEL` | `0x85` | 取消 Jog |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | 進給／主軸重寫倍率 |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` |  floods 冷卻液切換 |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | 霧狀冷卻液切換 |

#### grblHAL 專屬即時命令

| 常數 | 位元組 | 用途 |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | 完整狀態報告，包含 `\|MPG:` 與 `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | 切換 MPG token（**切換 — 不是查詢**） |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | 切換自動回報（**切換 — 不是查詢**） |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | 確認換刀（M6 流程）— 由 `processStatus()` 在每次進入 Tool 狀態時自動發送，且僅在手輪盒可發送時（MPG ACTIVE 或 MPG 停用） |

> ⚠️ **切換語意**：`0x8B` 與 `0x8C` 是切換（toggle），而非設定／清除命令。模組在發送其中之一前，會先透過 `0x87` 讀取目前狀態，以避免意外反轉控制器已設定的狀態。

---

### 3. MPG 狀態機

grblHAL 支援 MPG（Manual Pulse Generator，手動脈衝產生器）模式，多個發送端共用序列匯流排。只有持有 **token**（`|MPG:1`）的發送端才能發送一般（非即時）命令。模組實作了四狀態機來協商並維持 token。

#### 狀態

| 狀態 | `server_status` 值 | 意義 |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | 沒有傳輸連線 |
| `UNKNOWN` | `"T"` | 傳輸已連線；尚未判定 MPG token 狀態 |
| `PASSIVE` | `"R"` | token 由其他發送端持有；正在取得 |
| `ACTIVE` | `"C"` | token 由本手輪盒持有；完全控制 |

> 對於非 MPG 的傳輸方式（Socket 用戶端、WebSocket、BT BLE），會抑制 token 取得 — 手輪盒被視為唯一的發送端，並直接進入 `ACTIVE`。

#### 狀態移轉

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : 傳輸連線\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : 收到 MPG:1（其他發送端持有 token）\n或收到 MPG:0（存在 MPG 模式）
    UNKNOWN --> ACTIVE : 處於 UNKNOWN 時沒有 MPG 欄位\n（無 MPG 模式／唯一發送端）
    UNKNOWN --> DISCONNECTED : 2000ms 無回應逾時

    PASSIVE --> ACTIVE : 發送 0x8B 後收到 MPG:1\n（已取得 token）
    PASSIVE --> UNKNOWN : 無回應看門狗\nmax(300ms, 3 倍回報間隔)

    ACTIVE --> PASSIVE : 收到 MPG:0\n（已失去 token）
    ACTIVE --> UNKNOWN : 無回應看門狗\nmax(300ms, 3 倍回報間隔)
```

#### Token 取得（PASSIVE 狀態）

While in `PASSIVE`, `_tickMpgStateMachine()` sends `0x8B` every **300 ms** until `|MPG:1` is observed in an incoming status report. The watchdog resets to `UNKNOWN` if no response is received for `max(300 ms, 3 × reporting interval)` (a14: a fixed 300 ms fired between two `<…>` reports when the reporting interval was 500 ms or more, and re-ran the startup sequence in a loop, resending `$I` every cycle; `esp3d_polling_interval_ms` is kept current by `updateReportingInterval()`). Every line received counts as a response: `processCommand()` refreshes `_mpg_last_response` for any line, not only `<…>` reports (2026-12-02: the reports queued behind the ~20-line `$I` reply made the watchdog fire on every connection, re-running the startup sequence in a loop — status stuck on "connecting"). In `ACTIVE`, when no line has been received for half the watchdog delay, `_tickMpgStateMachine()` sends a keep-alive `?` (`sendPingCommand()`, throttled by `_mpg_ping_ts`), so the watchdog only fires if the controller does not answer a direct query either — needed when auto-reporting is off (`$481=0`) or during homing.

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87（完整狀態回報）
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: 進入 PASSIVE，重設擷取計時器

    loop 每 300ms 直到 MPG:1
        Pendant->>grblHAL: 0x8B（切換 MPG token）
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: 進入 ACTIVE
    end
```

#### 一般命令閘控

所有一般（非即時）命令都會經過 `canSendNormalCommand()`：

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

安全命令（`?`、`0x18`、`!`、`~`、`0x85`）一律繞過此閘門，不受 MPG 狀態影響。

**MPG 狀態通知：** 在持有 token 的 `ACTIVE` 狀態下（最後一次 `|MPG:` = `1`），`_tickMpgStateMachine()` 會每 `GRBLHAL_MPG_NOTIFY_INTERVAL_MS`（5 秒）發送一次 `0x87`，歸零期間除外。grblHAL 會將狀態報告廣播至每個連線，因此在 `MPG:1` 時無法查詢的主串流客戶端（ESP3D、WebUI）也能看到 `|MPG:1`。請參見 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5。

**使用者輸入時接手：** handler 是活動管理器（activity manager）的非 UI 訂閱者（`_onActivityEvent()`，在 `begin()` 中註冊）。使用者輸入（而非連線狀態變更）會設定 `_user_activity`；接著 `_tickMpgStateMachine()` 會取回已讓出的 token（`takeMpgToken()`），或在持有 token 時重新起算閒置釋放延遲。`releaseMpgToken()` 會捨棄待處理的輸入（讓出按鈕的那次按壓本身）。當未持有 token 時，狀態文字為 "Read-only, stop OK"（標籤 96）：即時命令仍可運作。

---

### 4. 多階段啟動序列

每當有新的傳輸連線時，handler 都會執行分階段啟動，以識別控制器、設定自動回報，並查詢歸零設定。此序列能同時適應序列傳輸（開啟埠時沒有歡迎訊息）與 TCP/BT 傳輸（連線時有歡迎訊息）。

```mermaid
flowchart TD
    START([新的傳輸連線]) --> P0

    P0{階段 0\n偵測傳輸類型}
    P0 -->|序列埠/USB-序列埠/USB CDC| P0S[設定狀態 C\n發送 0x87 → 階段 7]
    P0 -->|TCP/BT + MPG 關閉| P0N[發送 0x87 → 階段 7]
    P0 -->|TCP/BT + MPG 開啟| P0M[進入 UNKNOWN\n監聽 400ms → 階段 1]

    P0M --> P1{階段 1\n已滿 400ms？}
    P1 -->|狀態已穩定為 PASSIVE/ACTIVE| P8
    P1 -->|仍為 UNKNOWN| P1S[發送 0x87 → 階段 2]

    P1S --> P2{階段 2\n等待 MPG 狀態穩定}
    P2 -->|已穩定| P8

    P7{階段 7\n等待 AR 欄位\n或 500ms 逾時}
    P0S & P0N --> P7
    P7 --> P3

    P8{階段 8 - MPG 開啟\n等待 ACTIVE 狀態}
    P8 -->|尚未 ACTIVE| P8
    P8 -->|ACTIVE，AR 未知| P7
    P8 -->|ACTIVE，AR 已知| P3

    P3[階段 3\n發送 $I] --> P4{階段 4\n等待 AXS: 回應}
    P4 --> P5{階段 5\n軸數 ≤ 3？}
    P5 -->|是 - 跳過 $376| P9
    P5 -->|否 - 發送 $376| P6{階段 6\n等待 $376 回應}
    P6 --> P9
    P9[階段 9\n發送 $G + $13\n標記啟動完成\nupdateReportingInterval]
    P9 --> DONE([啟動完成])
```

#### 階段摘要

| 階段 | 動作 | 完成訊號 |
|-------|--------|-------------------|
| 0 | 偵測傳輸方式；傳送 `0x87` 或進入 MPG 監聽視窗 | 立即 |
| 1 | （MPG）等待 400 ms 監聽視窗 | `_mpg_state_ts` 已到期 |
| 2 | （MPG）等待 `0x87` 之後的 MPG 狀態穩定 | `_mpg_state != UNKNOWN` |
| 7 | 等待完整狀態報告中的 `\|AR:` 欄位 | `_ar_status_known` 或 500 ms 逾時 |
| 8 | （MPG）在權杖門控查詢之前等待 `ACTIVE` 狀態 | `_mpg_state == ACTIVE` |
| 3 | 傳送 `$I` | 立即 |
| 4 | 等待 `[AXS:]` 回應 | `_fw_info_received` |
| 5 | 若軸數 >3 則傳送 `$376`（軸模式），否則跳過 | 立即 |
| 6 | 等待 `$376` 回應 | `_axis_mode_received` |
| 9 | 傳送 `$G` 與 `$13`（回報單位）；標記啟動完成；設定 `$481` | 立即 |

**a14 變更：**

- `handle()` 會先套用待處理的控制器工作階段重設（`gcodeHostService.consumeControllerSessionReset()`），才將本 tick 的任何啟動命令排入佇列，因此 purge 不會遺失重放的序列。歡迎訊息（新的控制器工作階段：控制器已丟棄其緩衝區）會在啟動重放之前呼叫 `gcodeHostService.requestControllerSessionReset()`；請參見 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，"Lost Lines, Input Overflow and Resets"。
- USB CDC 裝置傳輸（`usb_cdc_device`）的處理方式與序列／USB 序列相同：grblHAL 已經在執行中，開啟連接埠時不會出現歡迎訊息。
- `$13`（`$13=` 回覆 → `report_unit`，`0` 為 mm／`1` 為 inch）會給出狀態報告中位置的單位，與 G20/G21 無關。傳出的 G-code 不會被解析：UI 在其自身的模態命令之後，以及點動畫面開啟時，會重新傳送 `$G`。

---

### 5. 自動回報設定

grblHAL 可以依固定間隔（`$481`，單位 ms）自動發出狀態報告，不需要明確的 `?` 輪詢。此模組透過 `updateReportingInterval()` 讀取與寫入此設定。

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: 階段 7：傳送 0x87 以取得 AR 狀態
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: 階段 9 完成 - 設定回報
    Handler->>grblHAL: $481=200
    Note over Handler: AR 已啟用 → 跳過 0x8C 切換

    alt AR 原本為 OFF
        Handler->>grblHAL: 0x8C (啟用切換)
        Note over Handler: _auto_reporting_active = true
    end
```

> If the polling interval NVS setting is `0`, the module does not touch `$481` or `0x8C` — the controller's own NVS configuration is authoritative.

When `|Bf:` is missing from the reports, the module sends `$10=2` once (was `$10=3`; one-shot, allowed again after a controller reset): WPos plus buffer. Reported values are rounded to 3 decimals, so WPos computed as MPos − WCO can be off by 0.001 (for example right after `G92 X0`); the work position is reported exactly and MPos is computed (WPos + WCO). The value actually sent is `$10=4098` = 2 + bit 12 (4096, "report when homing").

Report when homing: the homing query sequence ends with a `$10` query; if the reply has bit 12 (`GRBLHAL_REPORT_WHEN_HOMING_BIT`) clear, the module writes `$10=V|4096` (other bits kept). Without it grblHAL sends one forced report on entering `Home`, then answers neither `?` nor auto-report until the cycle ends. The homing timeout setting (`esp3d_homing_timeout`) remains needed: `$H` itself is acked only at the end of the cycle, and it is the fallback if the `$10` write is refused.

---

### 6. 命令管道（`sendGcode`）

`sendGcode()` is the single entry point for all outgoing data. It applies MPG token gating, constructs an `ESP3DMessage`, and dispatches it through `ESP3DCommands`.

```mermaid
flowchart LR
    CALLER([呼叫端]) --> SG[sendGcode]

    SG -->|即時 cmdType| BYPASS[繞過 MPG 閘門]
    SG -->|一般 cmdType| GATE{canSendNormalCommand?}
    GATE -->|否| BLOCK([已封鎖 - 返回 false])
    GATE -->|是| BYPASS

    BYPASS --> NEWLINE{需要換行嗎？}
    NEWLINE -->|是 - 使用堆疊緩衝區| BUF[複製到 256 位元組\n堆疊緩衝區 + 換行]
    NEWLINE -->|否| DIRECT[直接使用資料]

    BUF & DIRECT --> MSG[建立 ESP3DMessage\n設定 priority、request_id]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([作用中的 Transport])
```

**緩衝區限制**：堆疊緩衝區固定為 256 位元組（`kSendBufferSize`）。超過 254 位元組負載的命令會被拒絕——這遠高於任何實際的操作器命令長度。

---

### 7. 傳入資料分類（`getType`）

從 grblHAL 收到的每一行，都會在路由之前先進行分類：

```mermaid
flowchart TD
    DATA([傳入的行]) --> EMPTY{空白 / 只有空格?}
    EMPTY -->|是| T_EMPTY[empty_line]
    EMPTY -->|否| STATUS{以 < 開頭且以 > 結尾?}
    STATUS -->|是| T_RESPONSE[response]
    STATUS -->|否| ACK{錨定的 'ok'?}
    ACK -->|是| T_ACK[ack]
    ACK -->|否| COMMENT{"; # 或 ( 前綴?"}
    COMMENT -->|是| T_COMMENT[comment]
    COMMENT -->|否| GCODE{M/G/T + 數字序列?}
    GCODE -->|緊急比對符合| T_EMERGENCY[emergency_command]
    GCODE -->|一般| T_GCODE[gcode]
    GCODE -->|否| DOLLAR{$ 前綴?}
    DOLLAR -->|是| T_ESP[esp_command]
    DOLLAR -->|否| RT{單一位元組即時指令?}
    RT -->|是| T_GCODE2[gcode]
    RT -->|否| ERROR{error: 或 ALARM: 前綴?}
    ERROR -->|是| T_ERROR[error]
    ERROR -->|否| BRACKETED{已知的括號標記?}
    BRACKETED -->|是| T_RESPONSE2[response]
    BRACKETED -->|否| T_UNKNOWN[unknown]
```

> **`ok` anchoring**: The check requires `ok` at position 0 followed by whitespace or null. A substring match would incorrectly classify filenames containing "ok" as acknowledgments, corrupting streaming flow-control credits.

---

### 8. 位置資料處理

Status reports may carry `MPos`, `WPos`, and `WCO` in any combination. The module derives the missing set and dispatches all three to `ESP3DValues`.

```mermaid
flowchart TD
    STATUS([狀態報告]) --> PARSE[解析 MPos / WPos / WCO\n最多各 6 軸]
    PARSE --> LOAD[若報告中缺少 WCO\n則從數值載入已儲存的 WCO]
    LOAD --> DERIVE{缺少位置？}
    DERIVE -->|缺少 WPos| CALC_W[WPos = MPos 減去 WCO\n上限為最少的軸數]
    DERIVE -->|缺少 MPos| CALC_M[MPos = WPos 加上 WCO\n上限為最少的軸數]
    DERIVE -->|兩者都存在| SKIP[不需要推導]
    CALC_W & CALC_M & SKIP --> DISPATCH[派送至 ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[更新 axis_count\n排程回原點查詢]
```

位置與 WCO 會保留韌體報告的精度（a14）：mm 為 3 位小數，inch 為 4 位小數（`report_unit` = `1`）。`|Pn:` 僅在接腳作用中時才會回報；若沒有該欄位，`pin_states` 會被清除一次，讓 UI 丟棄過時的接腳狀態。

---

### 9. 歸零查詢

在第一次透露軸數的狀態報告之後，模組會排定一次性的歸零設定依序查詢：

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\n設定 error:3 忽略視窗 = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop 軸 0 到 N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\n將 homing_cycle_* / homing_single_* 發布到 ESP3DValues
```

`_computeHomingValues()` derives per-axis observables:
- **`homing_cycle_X`** = `"1"` if the axis bit appears in any `$44–$49` bitmask AND bit 0 of `$22` is set  
- **`homing_single_X`** = `"1"` if `homing_cycle_X` is true AND bit 1 of `$22` is set

---

### 10. SD 檔案清單（`$F`）

grblHAL's `$F` / `$F+` produces a **flat listing** terminated by a plain `ok` (no `[/sd/]` end marker like FluidNC). The module arms a flag on dispatch and intercepts the terminating `ok` to send a synthetic sentinel to the files screen.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL
    participant FilesScreen

    Handler->>grblHAL: $F  (_sd_listing_active = true)
    grblHAL-->>Handler: [FILE:/dir/part.nc SIZE:12345]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: [FILE:/dir/tool.nc SIZE:8765]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: ok
    Note over Handler: _sd_listing_active = false
    Handler->>FilesScreen: firmware_file_entry = "[FILE_LIST_END]"
```

轉發時會移除安裝點前置路徑：`/sd/dir/x` → `dir/x`、`/dir/x` → `dir/x`。

---

### 11. 訊息歷史

來自 grblHAL 的錯誤與資訊訊息，會累積在有上限的 `std::deque<FirmwareMessage>`（最多 30 筆）中。存取受到 `_message_history_mutex` 保護，因為 RX 任務（寫入者）與 LVGL 韌體狀態畫面（讀取者）會並發執行。

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` 會在 mutex 保護下回傳一份**快照複本**——不會將實際的 deque 暴露給可能跨 LVGL 畫面持有它的呼叫者。

**記憶體不足（a14）**：字串組建與 deque 推入都包在 `try` / `catch (std::bad_alloc)` 之中；若 RX 任務發生 OOM，則丟棄該訊息並保留先前的歷史，而不是以 `abort()` 重設板子。

### 12. 恢復前的重設與目標設定（a14）

- `requestResetBeforeResume()`（探測與換刀 STOP）會佈署與 FluidNC 及 grbl 目標共用的狀態機：在已佈署期間，透過 `sendGcode()` 傳送的循環啟動 `~` 會變成 `gcodeHostService.resetAll()` + 軟體重設 `0x18`。任何非 HOLD 的狀態（或 `!` 之後的 RUN），包括 TOOL，都會清除它。請參見 [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)。
- `sendGcode()` 會依其已知的命令類型設定 `msg->realtime`。
- `$F` 檔案項目與 `[FILE_LIST_END]` 標記會以 `set_value_wait()` 發布。
- 新的目標設定（鍵值與預設值與 FluidNC 相同，請參見 [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)）：`esp3d_jog_show_all_axes`、`esp3d_jog_position_unit`、`esp3d_<axis>_probe_params`、含 `mm;…;in;…` 區段的點動清單、`esp3d_jog_wheel_sensitivity`（encoder 版本）。

---

## 類別參考

### `ESP3DGCodeHandlerService`

**檔案**：`main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**全域實體**：`esp3dGcodeHandler`

#### 生命週期

| 方法 | 說明 |
|--------|-------------|
| `begin()` | 從 NVS 讀取 `esp3d_polling_interval` 與 `esp3d_mpg_enabled`；設定 `_started = true` |
| `handle()` | 每個 host-task tick 都會呼叫；驅動 `sendStartupCommands()`、`_tickMpgStateMachine()`、`tickHomingQueries()` |
| `end()` | 重設所有狀態；清除訊息歷史；重設 MPG 與歸零狀態 |

#### 傳出的命令

| 方法 | 說明 |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | 統一的傳送管線，含 MPG 門控、換行注入與訊息派送 |
| `sendPingCommand()` | 以一般優先權傳送 `?` |
| `sendStartupCommands()` | 驅動多階段啟動狀態機 |
| `sendHomingQueries(axis_count)` | 佈署一次性的歸零查詢序列 |
| `updateReportingInterval(ms)` | 儲存到 NVS；傳送 `$481=N`，並在條件成立時切換 `0x8C` |
| `runMacroFile(path)` | 透過傳送 `$F=<absolute_path>` 執行 SD 巨集 |

#### 傳入資料處理

| 方法 | 說明 |
|--------|-------------|
| `getType(data)` | 將收到的行分類為 `ESP3DDataType` |
| `processCommand(data)` | 處理括號回應、錯誤、警報、設定與 `ok` |
| `processStatus(data)` | 解析 `<...>` 狀態報告；更新所有位置與狀態的可觀察值 |
| `hasAck(command)` | 對非即時命令回傳 `true`（它們會產生 `ok`） |
| `hasMultiLineReport(data)` | 永遠回傳 `false`（grblHAL 使用單行報告） |
| `forwardToScreen(command)` | 將 `M117` 訊息路由到 `status_bar_label` 可觀察值 |

#### MPG 狀態機

| 方法 | 說明 |
|--------|-------------|
| `getMpgState()` | 回傳目前的 `MpgState` |
| `isMpgEnabled()` | 回傳 NVS 設定值 |
| `canSendNormalCommand()` | 當 MPG 已停用或狀態為 `ACTIVE` 時為 `true` |
| `resetStartupCommandsSent()` | 執行緒安全：遞增 generation 計數器，以便從任何任務請求啟動重設 |

#### 串流流量控制（由 GCode Host 取用）

| 方法 | 回傳 | 說明 |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | 同時在傳輸中的行數上限 |
| `getStreamPlannerBlocksFree()` | `uint8_t` | 來自 `\|Bf:` planner 欄位的即時值 |
| `getStreamRxBytesFree()` | `uint16_t` | 來自 `\|Bf:` RX bytes 欄位的即時值 |
| `getStreamRxBufferSize()` | `1024` | grblHAL 序列 RX 環形緩衝區大小（硬上限） |

#### 訊息歷史

| 方法 | 說明 |
|--------|-------------|
| `addMessageToHistory(type, content)` | 附加至有界的 deque；通知 `message_history` 可觀察值 |
| `getMessageHistory()` | 在 mutex 保護下回傳快照複本 |
| `clearMessageHistory()` | 清空 deque 並通知可觀察值 |
| `getMessageCount()` | 在 mutex 保護下回傳目前數量 |

#### 靜態工具函式

| 方法 | 說明 |
|--------|-------------|
| `isRealTimeCommand(cmd)` | 所有單一位元組即時命令（包含 `0x87`、`0x8B`、`0x8C`）皆為 `true` |
| `isSafetyCommand(cmd)` | `?`、`0x18`、`!`、`~`、`0x85` 為 `true` |
| `parseMCodes(gc_state)` | 回傳作用中 M 程式碼（M3/M4/M5/M7/M8/M9）的位元遮罩 |
| `extractWCS(parser_state)` | 擷取目前工作座標系統（G54–G59、G28、G30、G92） |
| `extractValue(parser_state, prefix)` | 擷取具有指定字母前綴的數值 |

---

## 主要列舉型別

### `MpgState`

```cpp
enum class MpgState : uint8_t {
    DISCONNECTED = 0,  // No transport — server_status "?"
    UNKNOWN      = 1,  // State not yet determined — server_status "T"
    PASSIVE      = 2,  // Token held by another sender — server_status "R"
    ACTIVE       = 3,  // Token held by this pendant — server_status "C"
};
```

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // Auto-detect: realtime if single byte, else normal
    normal   =  0,  // Requires newline and ok ACK; subject to MPG gate
    realtime =  1,  // Single byte; no newline, no ACK; always passes gate
};
```

### `MCodeMask`

```cpp
enum class MCodeMask : uint8_t {
    M3 = (1 << 0),  // Spindle CW
    M4 = (1 << 1),  // Spindle CCW
    M5 = (1 << 2),  // Spindle OFF
    M7 = (1 << 3),  // Mist coolant
    M8 = (1 << 4),  // Flood coolant
    M9 = (1 << 5),  // Coolant OFF
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1
};
```

---

## 更新的可觀察值

以下 `ESP3DValuesIndex` 項目由本模組寫入，並由 grblHAL UI 畫面取用：

| 可觀察值 | 來源 | 說明 |
|-----------|--------|-------------|
| `server_status` | MPG 狀態機、welcome | 連線狀態：`"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`、錯誤、警報 | 控制器狀態或 `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | 錯誤、警報 | 可讀的錯誤／警報文字 |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | 機械位置（最多 6 軸） |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | 工作位置（最多 6 軸） |
| `wco_x/y/z/a/b/c` | `processStatus` | 工作座標偏移 |
| `axis_count` | `processStatus`、`[AXS:]` | 偵測到的軸數 |
| `axis_names` | `$I` 的 `[AXS:N:names]`（最多 6 個字母） | 例如 `"XYZABC"`、`"XYZU"`。`$376` 是旋轉軸位元欄位，保留在處理函式中（`isRotaryAxis()`），不是可觀察值 |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | 目前進給速率 |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | 目前主軸轉速 |
| `feed_override` | `processStatus` `\|Ov:` | 進給倍率 % |
| `rapid_override` | `processStatus` `\|Ov:` | 快速移動倍率 % |
| `spindle_override` | `processStatus` `\|Ov:` | 主軸倍率 % |
| `pin_states` | `processStatus` `\|Pn:` | 作用中输入引腳字串 |
| `accessory_states` | `processStatus` `\|A:` | 配件狀態字串 |
| `homed_state` | `processStatus` `\|H:` | 回原點狀態與軸位元遮罩 |
| `tool_length_ref` | `processStatus` `\|TLR:` | 刀具長度參考旗標 |
| `buffer_blocks` | `processStatus` `\|Bf:` | 規劃器緩衝區可用區塊數 |
| `buffer_bytes` | `processStatus` `\|Bf:` | 可用 RX 位元組數 |
| `planner_blocks` | `processCommand` `[OPT:]` | 規劃器緩衝區總大小 |
| `job_progress` | `processStatus` `\|SD:` | SD 工作進度 % |
| `job_filename` | `processStatus` `\|SD:` | SD 工作檔案名稱 |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | 目前執行中的行號 |
| `fw_version` | `processCommand` `[VER:]` | 韌體版本字串 |
| `target_fw_info` | `processCommand` `[VER:]` | 與 `fw_version` 相同 |
| `board_name` | `processCommand` `[BOARD:]` | 開發板名稱字串 |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | 若有 SD 卡則為 `"1"` |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | 若有 MPG 模式則為 `"1"` |
| `parser_state` | `processCommand` `[GC:]` | 完整的解析器狀態字串 |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = mm（G21）、`"1"` = 英吋（G20） |
| `probe_status` | `processCommand` `[PRB:]` | 探測結果資料 |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | SD 清單項目或 `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | 最新訊息內容 |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | 若該軸可回原點則為 `"1"` |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | 若啟用單軸回原點則為 `"1"` |
| `status_bar_label` | `forwardToScreen`（M117） | 畫面狀態列文字 |

---

## 設定（NVS 設定值）

| 設定索引 | 型別 | 說明 |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | 自動回報間隔（毫秒）；`0` = 不更動控制器設定 |
| `esp3d_mpg_enabled` | `byte` | `0` = MPG 停用；非零 = MPG 狀態機啟用 |

---

## 與其他 CNC 目標的比較

| 功能 | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| MPG token 狀態機 | 否 | 否 | 是（4 種狀態，`0x8B`） |
| 自動回報（`$481`） | 否 | 否 | 是（`$481` + `0x8C`） |
| 延伸即時命令 | 否 | 否 | 是（`0x87`、`0x8B`、`0x8C`、`0xA3`） |
| SD 清單通訊協定 | POSIX 掃描（手繪器端） | `$F` 搭配 `[/sd/]` 結尾標記 | `$F` 平面清單，以一般 `ok` 結尾 |
| 軸模式查詢（`$376`） | 否 | 否 | 是（ABC 對 UVW） |
| 軸資訊（`[AXS:]`） | 否 | 否 | 是 |
| 延伸選項（`[NEWOPT:]`） | 否 | 否 | 是 |
| 錯誤碼 | 1–38 | 1–38 | 1–88、253 |
| 警報碼 | 1–9 | 1–9 | 1–21 |
| 回原點設定查詢 | 否 | 否 | 是（`$22`、`$44`–`$49`） |
| Welcome 偵測 | `"Grbl"` 前綴 | `"Grbl"` 前綴 | `"Grbl"` 前綴 |
| 啟動階段 | 簡單 | 簡單 | 10 階段序列 |

---

## 執行緒安全

| 資源 | 保護方式 | 存取者 |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | RX 任務（寫入者）、LVGL 畫面（讀取者） |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | 任何任務（寫入者）、host 任務（讀取者） |
| 所有其他狀態 | 僅 host 任務（單一寫入者） | `handle()` 由單一任務呼叫 |

啟動重設採用**計數器（generation counter）模式**：呼叫端透過 `resetStartupCommandsSent()` 從任何任務遞增該原子計數器；host 任務在 `sendStartupCommands()` 開頭將 `_startup_reset_generation` 與 `_startup_reset_applied` 比較，並在階段之間套用重設——階段狀態機永遠不會觀察到半重設的狀態。

---

## 記憶體限制

遵循專案的 [ESP32 記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)：

- 所有傳送緩衝區皆使用固定大小的堆疊陣列（`kSendBufferSize = 256`）
- 熱路徑中不使用 VLA 或無上限的 `std::string`
- `_message_history` 上限為 `MAX_FIRMWARE_MESSAGE_HISTORY = 30` 個項目
- `getMessageHistory()` 回傳快照複本——實際的 deque 絕不會暴露給可能跨 LVGL 畫面持有它的呼叫端

---

## 相關文件

| 文件 | 說明 |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 核心 GCode host 架構——`sendGcode()` 與流量控制指標如何被取用 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 串流狀態機、流量控制、排程器 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 傳輸生命週期與 `server_status` 狀態機 |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | `sendGcode()` 使用的訊息優先權系統 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI 畫面系統——grblHAL 畫面如何訂閱可觀察值 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 包含 grblHAL 目標在內的功能 × SKU 矩陣 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性與資源限制 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積、碎片化與配置規則 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | 日誌巨集與除錯工作流程 |
