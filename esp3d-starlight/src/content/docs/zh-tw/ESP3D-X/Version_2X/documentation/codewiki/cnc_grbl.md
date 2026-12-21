---
title: "CNC GRBL 模組"
---

# CNC GRBL 模組

## 總覽

`cnc_grbl` 模組是 PiBot CNC pendant 的 GRBL 1.1 韌體整合層。它專門針對 GRBL 1.1 協定實作 `ESP3DGCodeHandlerService` 介面，處理與已連線 GRBL 控制器之間的雙向通訊，並可透過任何傳輸方式（序列 UART、USB 序列、藍牙 SPP/BLE 或 TCP socket）運作。

本模組負責：

- **協定解析** — 解碼 GRBL 1.1 所產生的每一種回應類型（狀態報告、`ok` 確認、錯誤／警報碼、設定值、解析器狀態、探測結果、韌體版本）
- **指令發送** — 透過統一訊息管線，以正確的優先順序與格式發送 G-code 與 GRBL realtime 位元組
- **連線生命週期** — 管理 4 階段啟動序列，設定 GRBL 並填入 UI 的可觀察值（observable）
- **狀態輪詢** — 週期性發出 `?` 查詢，因為 GRBL 韌體端沒有自動回報機制
- **流量控制整合** — 將規劃區區塊（planner block）與 RX 緩衝區容量提供給 `cnc_gcode_host_flow` 中的串流流量控制閘門
- **訊息歷史** — 維護執行緒安全的環形緩衝區，存放韌體 INFO/ERROR 訊息，供韌體狀態畫面顯示

本模組是三個 CNC 目標實作之一。其他伴生版本請見 [cnc_fluidnc.md](cnc_fluidnc.md) 與 [cnc_grblhal.md](cnc_grblhal.md)。每個目標都必須實作的抽象（null）介面位於 `main/target/none/esp3d_gcode_handler_service.h`。

---

## 架構

### 在韌體堆疊中的位置

```mermaid
flowchart TD
    subgraph UI["UI 框架（LVGL - Core 1）"]
        GrblScreens["grbl_module 畫面\n（status、jog、probe、files、change_tool）"]
        SharedScreens["共用的 CNC 畫面\n（main、settings、macros、jog、status）"]
    end

    subgraph Core["核心平台"]
        Values["ESP3DValues\n（可觀察儲存區）"]
        Commands["ESP3DCommands\n（派發）"]
        Settings["ESP3DSettings\n（NVS）"]
    end

    subgraph Integration["CNC 韌體整合"]
        GcodeHost["ESP3DGCodeHostService\n(gcode_host)"]
        FlowCtrl["gcodeHostFlow\n(cnc_gcode_host_flow)"]
        GrblHandler["ESP3DGCodeHandlerService\n(cnc_grbl - 本模組)"]
    end

    subgraph Transport["通訊傳輸層"]
        Serial["Serial / USB Serial"]
        BT["BT Serial / BLE"]
        Socket["TCP Socket Client"]
    end

    GrblScreens -->|讀取| Values
    SharedScreens -->|讀取| Values
    GrblHandler -->|寫入| Values
    GrblHandler -->|"sendGcode → 派發"| Commands
    Commands -->|路由| GcodeHost
    GcodeHost -->|流量閘門| FlowCtrl
    FlowCtrl -->|查詢容量| GrblHandler
    GcodeHost -->|發送位元組| Transport
    Transport -->|RX 位元組| GrblHandler
    GrblHandler -->|讀取| Settings
```

### 元件關聯性

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle()
        +end()
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +processCommand(data) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent()
        +updateReportingInterval(interval) bool
        +runMacroFile(path) bool
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +getStreamMaxInFlight() uint8_t
        +addMessageToHistory(type, content)
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory()
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic_uint32
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_stream_rx_buffer_size uint16_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
    }

    class FirmwareMessage {
        +type FirmwareMessageType
        +content string
    }

    class ESP3DGCodeHostService {
        +addStream(path, auth, asMacro) bool
        +process(msg)
    }

    class gcodeHostFlow {
        +gcodeHostFlowCanSendLine(len) bool
        +gcodeHostFlowOnAck()
        +gcodeHostFlowOnLineSent(len)
    }

    class ESP3DValues {
        +set_value(index, value)
        +get_value(index) const char*
    }

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : 儲存
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : 新增 addStream 巨集
    ESP3DGCodeHandlerService ..> ESP3DValues : 發布狀態
    gcodeHostFlow ..> ESP3DGCodeHandlerService : 查詢容量
```

---

## 原始碼檔案

| 檔案 | 角色 |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | 公開介面、型別定義、GRBL realtime 指令巨集 |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | 所有解析、派發與生命週期邏輯的完整實作 |

全域單例為 `esp3dGcodeHandler`（定義於 `.cpp` 中）。

---

## GRBL Realtime 指令參考

Realtime 指令是不帶換行、也不等待 `ok` 就發出的單一位元組值。它們會由 GRBL 的中斷處理常式立即處理。

```mermaid
mindmap
  root((GRBL 即時指令))
    核心
      ? 狀態報告 0x3F
      ! 進給暫停 0x21
      ~ 循環啟動 0x7E
      Ctrl-X 軟體重設 0x18
    擴充
      0x83 安全門切換
      0x84 安全門
      0x85 取消點動
    進給覆寫
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    快速移動覆寫
      0x95 100%
      0x96 50%
      0x97 25%
    主軸覆寫
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E 停止
    冷卻液覆寫
      0xA0 全面冷卻切換
      0xA1 霧狀冷卻切換
```

All constants are defined as string-literal macros (`GRBL_RT_*`) in the header and are passed directly to `sendGcode()` with `cmdType = ESP3DCommandType::realtime`.

---

## 指令派送流程

All commands — realtime or normal — travel through the same unified pipeline. Priority and command type are orthogonal: a realtime command can be either high-priority (e.g., emergency stop) or normal-priority (e.g., `?` status query that must respect queue order).

```mermaid
sequenceDiagram
    participant Caller as 螢幕 / 處理常式
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as 輸出傳輸層

    Caller->>sendGcode: data, cmdType, priority
    sendGcode->>sendGcode: 判斷是否需要 needsNewline\nrealtime=false 時，一般訊息若缺少換行則補上換行
    sendGcode->>sendGcode: 配置 ESP3DMessage\n來源設為串流，並設定優先權
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: 立即轉送，略過流量控制
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: 檢查進行中上限最多 4 筆\n檢查規劃器區塊\n檢查 RX 視窗
        GcodeHost->>Transport: 閘門放行後再傳送
    end

    Transport-->>GcodeHost: RX 回應
    GcodeHost->>sendGcode: async processCommand(response)
```

### 固定堆疊緩衝區安全

`sendGcode()` 在必須附加換行時，會使用 256 位元組的堆疊緩衝區（不使用堆積配置、不使用 VLA）。超過 254 位元組的指令會被拒絕並記錄錯誤。這符合嵌入式記憶體安全規則：單一有界限的配置、不使用 `malloc`、熱路徑中不使用 `std::string`。

---

## 連線生命週期

### 啟動序列（4 階段狀態機）

首次連線（或重新連線）時，`sendStartupCommands()` 會執行依序進行的 4 階段初始化。每次呼叫只推進一個階段，以避免阻塞 LVGL 任務。

```mermaid
stateDiagram-v2
    [*] --> Wait : 呼叫 begin()
    Wait : 等待控制器\nserver_status == C
    Wait --> Phase0 : 狀態報告、banner 或 $I 回覆

    Phase0 : 階段 0 - 報告遮罩\n$10=2\n每個狀態都含 WPos + Bf
    Phase1 : 階段 1 - 設定傾印\n$$\n解析 $22 歸零啟用、$13 報告單位
    Phase2 : 階段 2 - 解析器狀態\n$G\n解析單位 G20/G21、WCS、M 程式碼
    Phase3 : 階段 3 - 首次狀態\n?\n填入位置 + 韌體狀態
    Done : startup_sent = true\n輪詢已啟用

    Phase0 --> Phase1 : 收到 ok
    Phase1 --> Phase2 : 收到 ok
    Phase2 --> Phase3 : 收到 ok
    Phase3 --> Done : 狀態已解析

    Done --> Wait : resetStartupCommandsSent()\n傳輸層重新連線或 Grbl banner
```

**a14 changes:**

- `handle()` first applies a pending controller session reset (`gcodeHostService.consumeControllerSessionReset()`) **before** any startup command of the tick is queued, so the purge can never drop the replayed startup sequence. The sequence then starts only once `server_status` is `C` (status report, welcome banner or `$I` reply), as in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md): nothing is sent blind to a silent line, where the commands would wait forever for their `ok`.
- **`$10=2`** (was `$10=3`): WPos plus buffer. Every reported value is rounded to 3 decimals, so a position computed from two rounded values (MPos − WCO) can be off by 0.001, for example right after `G92 X0` on a half-micron position. The work position is the one zeroed and worked with, so it is reported exactly; MPos is computed (WPos + WCO).
- **`$13`** in the `$$` dump gives the unit of the positions in status reports (`report_unit`), independent of G20/G21. Outgoing G-code is not parsed: the UI re-sends `$G` after its own modal commands and when the jog screen opens.
- **Grbl banner = new session:** the controller restarted (power-up or soft reset) and discarded its buffer. The handler calls `gcodeHostService.requestControllerSessionReset()` (the host drops its in-flight state and any running job; applied on the host task, purge first), then `resetStartupCommandsSent()`.

#### 執行緒安全重設（世代計數器模式）

Any task (serial RX, BT connect, LVGL reconnect handler) may call `resetStartupCommandsSent()` at any time. The function only atomically increments a generation counter. The actual reset (`_startup_commands_sent = false`, `_startup_commands_phase = 0`) is applied by the host task at the **start** of `sendStartupCommands()`, between phase transitions, so the phase machine never observes a half-reset state.

```mermaid
sequenceDiagram
    participant AnyTask as 任意任務 RX 或 LVGL
    participant HostTask as GCode 主機任務
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() 下一個 tick
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: 傳送階段 0 $10=2
```

---

## 協定解析

### 資料型別分類（`getType`）

在派發收到的行之前，gcode host 會先呼叫 `getType()` 進行分類。這會決定是否釋放一次 `ok` 額度、該行是否路由到 `processCommand()` 等。

```mermaid
flowchart TD
    IN[收到的行] --> STRIP[去除前導空白]
    STRIP --> EMPTY{空行或 CRLF？}
    EMPTY -->|是| T_EMPTY[empty_line]
    EMPTY -->|否| STATUS{以尖括號開頭？}
    STATUS -->|是| T_RESP[回應，交給 processStatus]
    STATUS -->|否| ACK{開頭為錨定的 ok？}
    ACK -->|是| T_ACK[ack - 釋放流量額度]
    ACK -->|否| COMMENT{分號、# 或括號？}
    COMMENT -->|是| T_COMMENT[comment]
    COMMENT -->|否| GCODE{M、G 或 T 後面接數字？}
    GCODE -->|是| T_GCODE[gcode]
    GCODE -->|否| DOLLAR{以美元符號開頭？}
    DOLLAR -->|是| T_ESP[esp_command]
    DOLLAR -->|否| RT{單一 realtime 字元？}
    RT -->|是| T_GCODE2[gcode]
    RT -->|否| ERRPFX{error 冒號或 ALARM 冒號？}
    ERRPFX -->|是| T_ERR[error]
    ERRPFX -->|否| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT？}
    GRBLPUSH -->|是| T_RESP2[response]
    GRBLPUSH -->|否| T_UNK[unknown]
```

> **關於 `ok` 偵測的說明**：`getType()` 使用的是錨定檢查 —— `ptr[0]=='o' && ptr[1]=='k'` 之後再接終止字元檢查 —— 而非 `strstr`。若改用子字串比對，會錯誤地將檔名或其他含有 "ok" 的行判定為 ACK，進而破壞串流流量控制的額度計算。

### 回應處理（`processCommand`）

```mermaid
flowchart TD
    CMD[processCommand 資料] --> OK{以 ok 開頭?}
    OK -->|是| RETURN_OK[return true]

    OK -->|否| STAT{isStatus?}
    STAT -->|是| PS[processStatus]

    STAT -->|否| BANNER{以 Grbl 空格開頭?}
    BANNER -->|是| CONN[設定 connection_status=C\n設定 server_status=C\n擷取 fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|否| ERR{以 error 冒號開頭?}
    ERR -->|是| ERRTBL[查詢 grbl_error_text N\n設定 firmware_status=ERROR:N\n設定 last_error_status=text\naddMessageToHistory ERR]

    ERR -->|否| ALARM{以 ALARM 冒號開頭?}
    ALARM -->|是| ALARMTBL[查詢 grbl_alarm_text N\n設定 firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|否| SETTING{$N 等於某值?}
    SETTING -->|是| S22{$22 是否等於 homing?}
    S22 -->|是| HOMING[設定 homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|否| GC{以括號 GC 冒號開頭?}
    GC -->|是| PARSER[設定 parser_state\n將 G20/G21 擷取至 current_unit]

    GC -->|否| MSG{以括號 MSG 冒號開頭?}
    MSG -->|是| MSGSTORE[addMessageToHistory INFO\n若為 Pgm End 則設定 job_status=completed]

    MSG -->|否| PRB{以括號 PRB 冒號開頭?}
    PRB -->|是| PROBE[設定 probe_status]

    PRB -->|否| VER{以括號 VER 冒號開頭?}
    VER -->|是| FWVER[設定 fw_version\n設定 target_fw_info]

    VER -->|否| OPT{以括號 OPT 冒號開頭?}
    OPT -->|是| FLOWCAP[設定 planner_blocks\n設定 _stream_rx_buffer_size]

    OPT -->|否| FWD[forwardToScreen - 檢查 M117]
```

### 狀態報告解析（`processStatus`）

A GRBL status report has the form:
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
WCO is only included periodically by GRBL; WPos is inferred when absent using stored WCO values.

```mermaid
flowchart TD
    SR[狀態回報字串] --> STATE[擷取角括號與第一根\n豎線之間的狀態]
    STATE --> SET_FW[設定 firmware_status\n設定 server_status=C\n若為序列傳輸則設定 connection_status=C]

    SR --> MPOS{是否有 Pipe MPos 冒號？}
    MPOS -->|是| PM[解析 MPos 座標至 mpos_data]
    MPOS -->|否| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{是否有 Pipe WPos 冒號？}
    WPOS -->|是| PW[解析 WPos 座標至 wpos_data]

    SR --> WCO{訊息中是否有 Pipe WCO 冒號？}
    WCO -->|是| PWC[解析 WCO 至 wco_data]
    WCO -->|否| LOAD[從 ESP3DValues 載入已儲存的 WCO]

    PM & PW & PWC & LOAD --> DERIVE[推導缺少的位置\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[將 MPos 派送至 position_mx/my/mz/ma/mb/mc\n將 WPos 派送至 position_wx/wy/wz/wa/wb/wc\n若訊息中存在則將 WCO 派送至 wco_x/y/z/a/b/c]

    SR --> FS{是否有 Pipe FS 冒號？}
    FS -->|是| FEEDSPIN[設定 feed_rate 與 spindle_speed]
    FS -->|否| FSEP{是否有 Pipe F 冒號與 Pipe S 冒號？}
    FSEP -->|是| FEEDSPIN2[分別設定]

    SR --> OV{是否有 Pipe Ov 冒號？}
    OV -->|是| OVS[設定 feed_override\nrapid_override\nspindle_override]

    SR --> BF{是否有 Pipe Bf 冒號？}
    BF -->|是| BFPARSE[設定 buffer_blocks 與 buffer_bytes\n更新 _stream_planner_blocks\n更新 _stream_rx_bytes 以進行流量控制]

    SR --> PN{是否有 Pipe Pn 冒號？}
    PN -->|是| PINS[設定 pin_states]
    PN -->|否| NOPINS[清除 pin_states 一次]

    SR --> AC{是否有 Pipe A 冒號？}
    AC -->|是| ACC[設定 accessory_states]

    SR --> LN{是否有 Pipe Ln 冒號？}
    LN -->|是| LINE[設定 job_current_line]

    SR --> AX[依偵測到的最大軸數設定 axis_count]
```

---

## 串流流量控制

GRBL 在韌體端除了 `ok` 之外沒有其他交握機制。吊掛端透過 `cnc_gcode_host_flow` 實作三道閘門的流量控制模型，以避免超出控制器的 RX 環形緩衝區與規劃器佇列。

```mermaid
flowchart LR
    SEND[嘗試傳送一行，長度 N bytes]

    SEND --> INFLIGHT{待確認的 ok\n>= max_in_flight 4?}
    INFLIGHT -->|是| BLOCK1[封鎖 - 在途上限]

    INFLIGHT -->|否| PLANNER{規劃器可用區塊\n<= 閾值 1?}
    PLANNER -->|是| BLOCK2[封鎖 - 規劃器已滿]

    PLANNER -->|否| RXWINDOW{inflight_bytes + N+1\n> rx_buffer_size 128?}
    RXWINDOW -->|是| BLOCK3[封鎖 - RX 硬上限]

    RXWINDOW -->|否| RXFREE{N+1 > rx_bytes_free\n取自 Bf 欄位?}
    RXFREE -->|是| BLOCK4[封鎖 - RX 位元組]

    RXFREE -->|否| SEND_OK[傳送這一行\ngcodeHostFlowOnLineSent]

    ACK[收到 ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### 本模組提供的容量數值

| Method | Default | Source | Updated |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | Hardcoded | Never |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | Every status report |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | Every status report |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | Once at startup via `$I` |

The `[OPT:]` response from `$I` (sent via `getInitCommand()`) refines the RX buffer size from the board's actual compile-time value. The flow-control gates use this as a hard ceiling regardless of what `|Bf:|` reports.

---

## 恢復前的重設與位置精度（a14）

- `requestResetBeforeResume()` arms a state machine shared with the FluidNC and grblHAL targets: while armed, a cycle start `~` sent through `sendGcode()` becomes `gcodeHostService.resetAll()` + soft reset `0x18`, so a cancelled sequence held with `!` (probe or tool change STOP) can never resume. See [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14) for the states.
- `sendGcode()` sets `msg->realtime` from the command type it knows, so the gcode host does not re-derive it.
- Positions (and WCO) keep the firmware report precision: 3 decimals in mm, 4 in inch (`report_unit` = `1`).
- Target settings added in `esp3d_target_settings_defs.inc`: `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, per-axis probe parameters `esp3d_<axis>_probe_params`, jog lists with `mm;…;in;…` sections, and `esp3d_jog_wheel_sensitivity` (encoder builds). Same keys and defaults as FluidNC: see [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14).

---

## 狀態輪詢

GRBL does not auto-report; the pendant must poll. After startup completes, `handle()` sends a `?` command at the configured interval.

```mermaid
sequenceDiagram
    participant Tick as handle() 每次主機迴圈 tick
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode 即時一般優先權

    Tick->>Handler: handle()
    Handler->>Handler: sendStartupCommands() 若尚未執行
    Handler->>HAL: millis()
    HAL-->>Handler: now
    Handler->>Handler: now - last_ping >= polling_interval?
    alt 已超過間隔時間
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: 已派送
        Handler->>Handler: last_ping = now
    end
```

輪詢間隔儲存於 NVS（`esp3d_polling_interval`），並在執行期透過 `updateReportingInterval()` 更新。即時的 `?` 指令使用 **normal** 優先權，因此會遵守輸出佇列的順序，不會插到使用者 G-code 前面。

---

## 錯誤與警報代碼表

GRBL 1.1 只回報數字代碼（`error:N`、`ALARM:N`）。可讀的文字完全存放在吊掛端。

### 錯誤代碼（`grbl_error_text`）

| 代碼 | 文字 |
|---|---|
| 1 | 預期的指令字母 |
| 2 | 數字格式錯誤 |
| 3 | 無效的敘述 |
| 4 | 數值 < 0 |
| 5 | 設定已停用 |
| 6 | 數值 < 3 usec |
| 7 | EEPROM 讀取失敗。使用預設值 |
| 8 | 非閒置狀態 |
| 9 | G-code 鎖定 |
| 10 | 未啟用歸零 |
| 11 | 行溢位 |
| 12 | 脈衝速率 > 30kHz |
| 13 | 請檢查門戶 |
| 14 | 行長度超過上限 |
| 15 | 行程超過上限 |
| 16 | 無效的點動（jog）指令 |
| 17 | 設定已停用（雷射需要 PWM） |
| 20 | 不支援的指令 |
| 21 | 模態群組衝突 |
| 22 | 未定義進給速率 |
| 23 | 指令值非整數 |
| 24 | 軸指令衝突 |
| 25 | 單字重複 |
| 26 | 沒有軸單字 |
| 27 | 無效的行號 |
| 28 | 缺少數值單字 |
| 29 | 不支援的座標系統 |
| 30 | G53 無效的移動模式 |
| 31 | 不允許軸單字 |
| 32 | G2/G3 圓弧需要軸單字 |
| 33 | 無效的移動目標 |
| 34 | 圓弧半徑錯誤 |
| 35 | G2/G3 圓弧需要偏移單字 |
| 36 | 未使用的數值單字 |
| 37 | G43.1 動態刀具長度偏移軸錯誤 |
| 38 | 刀具編號 > 上限 |

### 警報代碼（`grbl_alarm_text`）

| 代碼 | 文字 |
|---|---|
| 1 | 硬限位已觸發 |
| 2 | 移動目標超過行程 |
| 3 | 移動中重置 |
| 4 | 探測失敗（初始狀態） |
| 5 | 探測失敗（未接觸） |
| 6 | 歸零失敗（重置） |
| 7 | 歸零失敗（門被打開） |
| 8 | 歸零失敗（pull-off） |
| 9 | 歸零失敗（未偵測到極限開關） |

格式錯誤的回應（`error:` 或 `ALARM:` 後面沒有數字代碼）會以原始文字儲存，而不會被默默對應為代碼 0。

---

## 訊息歷史

此模組為韌體狀態畫面保留一個有上限的韌體訊息環形緩衝區（`[MSG:…]`、`error:N`、`ALARM:N`）。

```mermaid
flowchart LR
    MSG["[MSG:text]"] -->|INFO| ADD
    ERR["error:N"] -->|ERR| ADD
    ALARM["ALARM:N"] -->|ERR| ADD

    ADD["addMessageToHistory\n鎖定 _message_history_mutex\nDeque push_back\n若 size > 30 則 Pop front\n解鎖"]

    ADD -->|鎖外| NOTIFY["esp3dXValues.set_value\nmessage_history 內容\n通知 LVGL 畫面"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\n在鎖下複製快照"| ADD
```

- **Capacity**: 30 messages (oldest evicted when full)
- **Thread safety**: `pthread_mutex_t` protects the deque. `set_value()` is called **outside** the mutex because it acquires the `ESP3DValues` mutex internally — holding both simultaneously would risk deadlock.
- **Consumer API**: `getMessageHistory()` returns a `std::vector` snapshot (copied under lock) so callers never iterate a live deque.
- **Out of memory (a14)**: building the string and the deque push are wrapped in `try` / `catch (std::bad_alloc)`. On OOM in the RX task the message is dropped and the previous history kept (error log with free heap and largest block), instead of `abort()` resetting the board.

---

## M 碼與解析器狀態工具

The module provides static helpers used by the `grbl_module` UI screens:

```mermaid
classDiagram
    class StaticUtilities {
        +parseMCodes(gc_state) uint8_t
        +is_mcode_set(mcodes, mask) bool
        +extractWCS(parser_state) const char*
        +extractValue(parser_state, prefix) const char*
        +isRealTimeCommand(cmd) bool
    }

    class MCodeMask {
        <<enumeration>>
        M3 = 0x01 主軸順時針
        M4 = 0x02 主軸逆時針
        M5 = 0x04 主軸關閉
        M7 = 0x08 霧狀冷卻
        M8 = 0x10 沖淋冷卻
        M9 = 0x20 冷卻關閉
    }
```

| 輔助函式 | 用途 |
|---|---|
| `parseMCodes(gc_state)` | 從 `[GC:]` 規劃器狀態字串傳回作用中 M-code 的位元遮罩 |
| `is_mcode_set(mcodes, mask)` | 測試單一 M-code 位元 |
| `extractWCS(parser_state)` | 擷取作用中的工作座標系統（G54–G59、G28、G30、G92） |
| `extractValue(parser_state, prefix)` | 依前綴字元（例如 `'F'`、`'S'`、`'T'`）擷取數值 |
| `isRealTimeCommand(cmd)` | 對單位元組的即時位元組（0x3F、0x21、0x7E、0x18、0x83–0x85、0x90–0x9E、0xA0–0xA1）傳回 true |

---

## 巨集執行

GRBL 韌體本身沒有 SD 卡。巨集是存放在**吊掛端 SD**上的檔案，由 gcode host 串流輸出。

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / UI
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: 在路徑前面加上 "/sd"
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: 串流從指令佇列前端開始
```

設定 `executeAsMacro = true` 會將該串流置於腳本佇列的**最前端**，因此它會在任何已排入佇列的工作之前執行。

---

## UI 畫面路由器

`grbl_module` 在 `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` 中註冊了自己的畫面路由器 `createScreen()`。GRBL 變體的所有畫面建立都會經過此函式。畫面會盡可能與其他 CNC 變體共用（請參閱 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)）。

```mermaid
flowchart TD
    CS[createScreen 類型] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen GRBL 專屬]
    CS --> FILES[files → filesScreen 搭配 file_scan_task 的 pendant SD]
    CS --> TOOL[change_tool → changeToolScreen GRBL 專屬]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[languages → languagesScreen]
    CS --> BAUD[baudrate → baudrateScreen]
    CS --> CONN[connection_status → connectionStatusScreen]
    CS --> POLL[polling → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan 依建置旗標條件式啟用]
```

### GRBL 專屬畫面

| 畫面 | 檔案 | 與同類畫面的主要差異 |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | 使用 `file_scan_task` + `dirent` 掃描 **pendant SD**；沒有韌體檔案清單 |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | 讀取由 `[PRB:]` 解析器所設定的 `probe_status` 值 |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | 透過 ignore 或探測序列進行換刀；韌體端沒有刀具表 |

---

## 與同級目標的主要差異

| 功能 | cnc_grbl（本模組） | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| 狀態回報 | 依間隔輪詢 `?` | 自動回報（不需輪詢） | 依間隔輪詢 `?` |
| SD 卡檔案 | 僅 pendant SD | 韌體 SD（FluidNC web FS） | 韌體 SD（grblHAL） |
| 回原點 | 僅可透過 `$22` 使用全軸 `$H` | 可逐軸設定 | 可逐軸設定 |
| 錯誤格式 | `error:N` 數字 | `error:N` 相同 | `error:N` 相同 |
| 警報格式 | `ALARM:N` 數字 | `[MSG:ERR …]` 豐富格式 | `ALARM:N` 相同 |
| 解析器狀態查詢 | `$G` 產出 `[GC:…]` | `$G` 產出 `[GC:…]` | `$G` 產出 `[GC:…]` |
| RX 緩衝區容量 | 預設 128 B，依 `[OPT:]` 微調 | 較大的 WebSocket 框架 | 可設定 |
| 啟動初始化命令 | 透過 `getInitCommand()` 送出 `$I` | `$I` | `$I` |
| 多行回報 | 未使用 | 未使用 | 部分回應會使用 |
| 巨集執行 | 從 pendant SD 串流傳輸 | 送出 Run 命令至韌體 SD | 送出 Run 命令至韌體 SD |

---

## 發布的可觀察值

本模組在每個狀態解析週期都會寫入 `ESP3DValues`。完整的可觀察儲存區參考請見 [values.md](values.md)。

| ESP3DValuesIndex | 設定者 | 觸發條件 |
|---|---|---|
| `firmware_status` | `processStatus`、`processCommand` | 來自狀態回報、錯誤、警報的狀態 |
| `server_status` | `processStatus`、banner、`$I` 回應 | 有效狀態、`Grbl ` banner 或 `$I` 回應 |
| `connection_status` | `processStatus`、banner、`$I` 回應 | 已確認 Serial / UART Ext 傳輸層 |
| `report_unit` | `processCommand` | `$$` 傾印中的 `$13=`（`0` mm、`1` inch） |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | 狀態中的 `\|MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` 或由其推導 |
| `wco_x/y/z/a/b/c` | `processStatus` | 訊息中出現 `\|WCO:` 時 |
| `axis_count` | `processStatus` | 從位置偵測到的最大軸數 |
| `feed_rate` | `processStatus` | `\|FS:` 或 `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` 或 `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` 欄位 0 |
| `rapid_override` | `processStatus` | `\|Ov:` 欄位 1 |
| `spindle_override` | `processStatus` | `\|Ov:` 欄位 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` 欄位 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` 欄位 1 |
| `pin_states` | `processStatus` | `\|Pn:`；當該欄位不存在時清除一次（所有接腳皆已釋放） |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` 或 `Grbl ` banner |
| `target_fw_info` | `processCommand` | `[VER:]` 或 `Grbl ` banner |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | `[GC:]` 中的 G20/G21 |
| `homing_cycle_x/y/z` | `processCommand` | `$22=` 設定 |
| `homing_single_x/y/z` | `processCommand` | 對 GRBL 而言 `$22=` 一律為 `"0"` |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` 或 `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | 任何 INFO/ERR 訊息 |
| `status_bar_label` | `forwardToScreen` | `M117` 命令 |

---

## 相關文件

- [cnc_fluidnc.md](cnc_fluidnc.md) — FluidNC 韌體整合（同級目標）
- [cnc_grblhal.md](cnc_grblhal.md) — grblHAL 韌體整合（同級目標）
- [gcode_host.md](gcode_host.md) — 串流管線與流量控制架構
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — 三道閘門流量控制實作
- [values.md](values.md) — `ESP3DValues` 可觀察儲存區
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 傳輸層生命週期與連線狀態模型
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — GCode host 核心與 CNC 流程拆分
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — 串流狀態機細節
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — UI 畫面系統總覽
