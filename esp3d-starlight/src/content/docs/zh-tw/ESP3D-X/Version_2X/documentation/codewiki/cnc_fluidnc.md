---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## 簡介

`cnc_fluidnc` 是**專屬於 FluidNC 的 CNC 韌體整合層**。它實作了 `ESP3DGCodeHandlerService`——通用 [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 核心與 FluidNC 韌體協定之間的唯一接觸點。

其職責如下：

- 分類並路由傳入的韌體位元組（狀態、`ok`、錯誤、警報、訊息、檔案項目、組態數值）。
- 解析 `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` 狀態報告，並將解碼後的數值推送至 [ESP3DValues](values.md)。
- 管理 6 階段啟動序列（輪詢間隔、規劃器區塊大小、報告遮罩、SD 卡偵測、報告單位與解析器狀態、初始狀態查詢），且僅在控制器獲得確認後才啟動。
- 排程各軸的歸零能力查詢（`$/axes/x/homing/cycle`、`$/axes/x/homing/allow_single_axis`），每個 UI tick 只送出一個指令，以避免淹沒傳輸層。
- 維護執行緒安全的訊息歷史環形緩衝區，存放供 [firmware_status_screen](firmware_status.md) 使用的 `[MSG:ERR:]` 與 `[MSG:INFO:]` 韌體訊息。
- 提供流量控制參數（`planner_blocks_free`、`rx_bytes_free`、`max_in_flight`），供 [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) 在每次 TX 閘門檢查時使用。

**來源檔案：**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**全域實體：** `esp3dGcodeHandler`（供 gcode host 任務與 UI 層使用）。

---

## 架構總覽

`cnc_fluidnc` 位於通用 [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 核心與 FluidNC 韌體之間，負責雙向轉譯。它是在**編譯時期**透過 CMake 選定的——每個韌體目標只會編入一個 CNC handler。

```mermaid
graph TD
    subgraph transport["通訊傳輸層"]
        SER[serial_client]
        USB[usb_serial]
        BT[bluetooth_serial]
        BLE[bluetooth_ble]
        SOCK[socket_client]
        WS[websocket_client]
    end

    subgraph gcode_host_core["gcode_host（核心）"]
        GH[ESP3DGCodeHostService\nesp3d_gcode_host_service.cpp]
        XS[ESP3DXStream\nesp3d_x_stream.cpp]
        FLOW[cnc_gcode_host_flow\nesp3d_gcode_host_flow.cpp]
    end

    subgraph cnc_fluidnc["cnc_fluidnc（本模組）"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["核心 - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["UI - FluidNC 畫面"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["FluidNC 韌體"] -->|UART / TCP / BT / BLE| transport
    transport -->|原始位元組| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|訂閱| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → 派送| GH
```

---

## 模組在建置中的位置

CMake selects exactly one `esp3d_gcode_handler_service.cpp` per build via the `TARGET_FW_*` option. The handler contract (method names and signatures) is the same across all targets; only the parsing logic differs.

| CMake target | Handler | Firmware |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC (this module) |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | Permissive passthrough |

---

## 關鍵型別

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // auto-detect from content
    normal   =  0,  // standard G-code / $ command, appends \n, expects ok
    realtime =  1,  // single-byte realtime, no \n, no ACK expected
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1,
};
```

### `FirmwareMessage`

存放於 `getMessageHistory()` 傳回的環形緩衝區中。

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

`parseMCodes()` 傳回的位元遮罩，用於從 `[GC:]` 解析器狀態偵測作用中的主軸／冷卻狀態。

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

### GRBL 即時指令巨集

供 `sendGcode(..., ESP3DCommandType::realtime)` 使用的單一字元字串常值。定義於標頭檔中，讓所有與 FluidNC 相關的模組共用相同常數，而無需另行 include。

| 巨集 | 位元組 | 動作 |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F`（`?`） | 請求狀態報告 |
| `GRBL_RT_FEED_HOLD` | `0x21`（`!`） | 進給暫停 |
| `GRBL_RT_CYCLE_START` | `0x7E`（`~`） | 恢復／循環啟動 |
| `GRBL_RT_SOFT_RESET` | `0x18` | Ctrl-X 軟體重置 |
| `GRBL_RT_JOG_CANCEL` | `0x85` | 取消 JOG |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | 安全門切換 |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | 進給覆寫 100% |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | 進給 ±10% / ±1% |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | 快速移動 100 / 50 / 25% |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | 主軸覆寫 |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | 泛濫式冷卻切換 |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | 霧狀冷卻切換 |

---

## 類別參考 — `ESP3DGCodeHandlerService`

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle() void
        +end() void
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +runMacroFile(absolute_path) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +hasMultiLineReport(data) bool
        +processCommand(data) bool
        +forwardToScreen(command) bool
        +isRealTimeCommand(cmd) bool$
        +updateReportingInterval(interval) bool
        +getInitCommand() const char*
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent() void
        +requestResetBeforeResume() void
        +requestToolChangerScan() void
        +sendHomingQueries(axis_count) bool
        +getStreamMaxInFlight() uint8_t
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +parseMCodes(gc_state) uint8_t$
        +is_mcode_set(mcodes, mask) bool$
        +extractWCS(parser_state) const char*$
        +extractValue(parser_state, prefix) const char*$
        +addMessageToHistory(type, content) void
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory() void
        +getMessageCount() size_t
        +started() bool
        -_started bool
        -_startup_commands_sent bool
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic~uint32_t~
        -_startup_reset_applied uint32_t
        -_homing_query_axes_total uint8_t
        -_homing_query_axis_idx uint8_t
        -_homing_query_step uint8_t
        -_homing_queries_sent bool
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_ignore_invalid_statement_count uint8_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
        -_reset_before_resume atomic~ResetBeforeResume~
        -_tool_changer_scan atomic~ToolChangerScan~
        -_tool_changer_found bool
        -scanToolChangerLine(data) bool
        -resetToolChangerScan() void
        -tickHomingQueries() void
        -applyStartupReset() void
        -isStatus(data) bool
        -processStatus(data) bool
        -extract_value_between(src, start, end, out, max) bool
    }
```

---

## Lifecycle

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: 從 NVS 讀取 esp3d_polling_interval\n_started = true

    loop 每個 gcode_host 任務 tick（約 10 ms）
        GH->>H: handle()
        H->>H: sendStartupCommands() [階段 0-5]
        H->>H: tickHomingQueries() [每次 tick 一個指令]
    end

    FW-->>GH: 原始位元組
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: 對 ESP3DValues 執行 set_value()

    App->>H: end()
    Note over H: _started = false\n清除訊息歷史
```

---

## 啟動序列

`sendStartupCommands()` 會經歷 6 個階段，每次 `handle()` 呼叫推進一個階段。每個階段只傳送一個指令並立即返回——不會阻塞。

```mermaid
flowchart TD
    START(["已呼叫 begin()\n_started = true"])
    WAIT{"server_status == C？\n（狀態報告、橫幅或 $I 回覆）"}
    P0["階段 0\n$Report/Interval=N\n（輪詢停用時跳過）"]
    P1["階段 1\n$planner_blocks"]
    P2["階段 2\n$10=2\n（WPos + 緩衝區報告遮罩）"]
    P3["階段 3\n$SDCARD\n（SD 卡偵測）"]
    P4["階段 4\n$report_inches + $G\n（報告單位、解析器狀態 - G20/G21、WCS）"]
    P5["階段 5\n?（即時狀態）\n_startup_commands_sent = true"]
    DONE(["啟動完成\n已記錄堆積記憶體里程碑"])

    START --> WAIT -->|是| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|否| START
```

**等待控制器（a14）：** `handle()` 會先套用待處理的控制器工作階段重置（`gcodeHostService.consumeControllerSessionReset()`），而且是在本 tick 的任何啟動指令排入佇列**之前**進行，因此清除動作絕不會丟掉重新播放的啟動序列。之後，序列只會在 `server_status` 為 `C` 時才開始（狀態報告、歡迎橫幅或 `$I` 回覆已確認控制器），如 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 所述。不會對靜默的連線盲目送出指令，否則指令會永遠等待其 `ok`。

**`$10=2`（a14，原為 `$10=3`）：** WPos 加上緩衝區狀態（流量控制需要 `|Bf:`）。報告會將每個數值四捨五入至小數 3 位，因此以兩個已四捨五入的數值計算出的位置（MPos − WCO）可能會有 0.001 的誤差（例如在半微米位置上執行 `G92 X0` 之後）。工作位置才是被歸零並實際使用的座標，因此它會被精確報告；MPos 則是計算而得（WPos + WCO），可能顯示 ±0.001 的差異。

**`$report_inches`（a14）：** 查詢狀態報告中位置的單位（`$/report_inches=true|false`，儲存於 `report_unit`），這與 G20/G21 工作單位無關。請參見 [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

**歡迎橫幅 = 新工作階段（a14）：** `Grbl …[FluidNC` 橫幅表示 FluidNC 重新啟動了其工作階段（軟體重置或重新開機）：例如 `$Report/Interval` 等工作階段設定會遺失。handler 會呼叫 `gcodeHostService.requestControllerSessionReset()`（控制器已丟棄其緩衝區，因此 host 會捨棄其進行中的狀態與任何正在執行的任務；套用在 host 任務上，並先進行清除），接著呼叫 `resetStartupCommandsSent()` 以重新播放啟動序列與歸零查詢，以及 `resetToolChangerScan()`。請參見 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。

**重置交握（§2.14）：** 任何任務（傳輸層 RX、LVGL 重新連線）都會呼叫 `resetStartupCommandsSent()`，以原子方式遞增 `_startup_reset_generation`。host 任務會在 `sendStartupCommands()` 中兩個階段之間消耗此計數器，因此階段狀態機永遠不會觀察到半重置狀態。實際的重置僅由 `applyStartupReset()` 在 host 任務上套用。

---

## 歸零查詢

一旦啟動序列結束（其最後一個階段會傳送 `?`，因此隨後的狀態回報會排入這些查詢）且軸數已知，`sendHomingQueries()` 就會排入各軸的歸零能力查詢。`tickHomingQueries()` 以**每次 `handle()` tick 一則指令**的方式逐筆處理，以避免塞滿傳輸層。

```mermaid
flowchart TD
    SR["processStatus() 偵測到 axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\n啟動忽略視窗：_ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() — 每次 handle() tick 時呼叫"]
    STEP0["步驟 0：$/axes/x/homing/cycle"]
    STEP1["步驟 1：$/axes/x/homing/allow_single_axis\n軸索引往前一個"]
    DONE["所有軸都已完成\n_homing_queries_sent = true\n已記錄 Heap 里程碑"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|最後一軸| DONE
```

FluidNC builds that do not have per-axis homing settings respond with `error:3` / `[MSG:ERR: Invalid $ statement]`. The `_ignore_invalid_statement_count` window absorbs exactly `axis_count * 2` such responses (one per command, two commands per axis) without forwarding them to the UI as real errors.

The `[MSG:ERR: ...]` lines sent by FluidNC when no SD card is inserted are always ignored (substring match, so any error code is covered): `sdmmc_card_init failed code 0x...`, `Failed to mount device`, `filesystem error: SD Card is inaccessible: ESP_...`. They are not firmware errors, so they neither set `firmware_status` to `ERROR:...` / `last_error_status` nor add an entry to the message history. The list is `sd_absent_errors[]` in the `[MSG:ERR:` branch of the FluidNC handler.

---

## 輸入資料分類 — `getType()`

`getType()` is called by the gcode host on every received line **before** `processCommand()`. It returns an `ESP3DDataType` value that governs flow-control credit release (ack → release one in-flight slot) and routing.

| Response pattern | `ESP3DDataType` returned |
|---|---|
| `<…>` (status report) | `response` |
| `ok` (anchored) | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`, `[GC:…]`, `[PRB:…]`, `[VER:…]`, `Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`, `[FILE:…]`, `[/sd/…]` or `[/sd …]` | `response` |
| `G…`, `M…`, `T…` (with numeric code) | `gcode` |
| `$…` | `esp_command` |
| `?`, `!`, `~`, `\x18` (single char) | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!` (emergency gcode) | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`, `#`, `(` | `comment` |
| blank line | `empty_line` |
| otherwise | `unknown` |

> **Ack anchoring:** only a line whose first two bytes are `ok` followed by whitespace, newline, or `\0` releases a flow-control credit. A substring match (e.g. a filename containing "ok") must not release a credit.

---

## 輸入資料處理 — `processCommand()`

`processCommand()` is called for every line that was not classified as an ack. It returns `true` if the line was recognized and consumed.

```mermaid
flowchart TD
    DATA["收到資料行"]
    OK{"以 'ok' 開頭？"}
    STATUS{"isStatus() = '<...>'？"}
    GRBL{"以 'Grbl ...[FluidNC' 開頭？"}
    ERROR{"以 'error:' 開頭？"}
    ALARM{"以 'ALARM:' 開頭？"}
    CFG{"以 '$' 開頭且包含 '='？"}
    GC{"以 '[GC:' 開頭？"}
    HOMED{"以 '[MSG:Homed' 開頭？"}
    MSGERR{"以 '[MSG:ERR:' 開頭？"}
    MSGMACHINE{"以 '[MSG:Machine:' 開頭？"}
    MSGINFO{"以 '[MSG:INFO:' 開頭？"}
    DIR{"以 '[DIR:'、'[/sd/' 或 '[/sd ' 開頭？"}
    FILE{"以 '[FILE:' 開頭？"}
    PRB{"以 '[PRB:' 開頭？"}
    VER{"以 '[VER:' 開頭？"}
    SDCARD{"以 '/SDCARD:' 開頭？"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["return false"]

    CD{"$CD 掃描進行中？\nscanToolChangerLine()"}
    DATA --> CD -->|傾印資料行| DONE0["return true"]
    CD -->|否| OK
    OK -->|是| DONE1["return true"]
    OK -->|否| STATUS
    STATUS -->|是| PROC_STATUS["processStatus()\n更新 20+ 個 ESP3DValues"]
    STATUS -->|否| GRBL
    GRBL -->|是| CONN["設定 connection_status='C'\n設定 server_status='C'\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|否| ERROR
    ERROR -->|是| ERR_PROC["解碼錯誤代碼\n設定 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    ERROR -->|否| ALARM
    ALARM -->|是| ALM_PROC["解碼警報代碼\n設定 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    ALARM -->|否| CFG
    CFG -->|是| CFG_PROC["解析 planner_blocks\nhoming/cycle、allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|否| GC
    GC -->|是| GC_PROC["設定 parser_state\n擷取 G20/G21 -> current_unit"]
    GC -->|否| HOMED
    HOMED -->|是| HOMED_PROC["即時傳送 '?'"]
    HOMED -->|否| MSGERR
    MSGERR -->|是| MSGERR_PROC["檢查忽略視窗\n設定 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    MSGERR -->|否| MSGMACHINE
    MSGMACHINE -->|是| MACH_PROC["設定 board_name"]
    MSGMACHINE -->|否| MSGINFO
    MSGINFO -->|是| INFO_PROC["若存在則擷取 Machine 名稱\n設定 board_name\naddMessageToHistory(INFO)"]
    MSGINFO -->|否| DIR
    DIR -->|是| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|否| FILE
    FILE -->|是| FILE_PROC["依允許的副檔名篩選\n若接受則設定 firmware_file_entry"]
    FILE -->|否| PRB
    PRB -->|是| PRB_PROC["設定 probe_status"]
    PRB -->|否| VER
    VER -->|是| VER_PROC["擷取 'FluidNC vX.Y.Z'\n設定 fw_version、target_fw_info\nresetToolChangerScan()\nserver_status='C'（序列埠時再加上 connection_status）"]
    VER -->|否| SDCARD
    SDCARD -->|是| SD_PROC["設定 fw_has_sd='1'"]
    SDCARD -->|否| SCREEN
    SCREEN -->|符合| SCR_PROC["設定 status_bar_label（M117）"]
    SCREEN -->|不符合| UNKNOWN
```

---

## 狀態回報解析 — `processStatus()`

FluidNC 的狀態回報格式為 `<State|field:value|…>`。`processStatus()` 會解析它，並將每個解碼後的欄位推入 `ESP3DValues`。

```mermaid
flowchart TD
    RAW["原始：<State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c（永久保存）"]
    S5["5. 計算缺少的位置\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate、spindle_speed\n（或分別為 F: 與 S:）"]
    S7["7. Ov: -> feed_override、rapid_override、spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks、buffer_bytes\n更新 _stream_planner_blocks、_stream_rx_bytes"]
    S11["11. SD: -> job_progress、job_filename、job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries()（僅一次）"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**Position precision (a14):** positions keep the firmware report precision: 3 decimals in mm, 4 in inch (`report_unit` = `1`). WCO too, since WPos is computed from it and a rounded WCO would shift WPos.

**Pins (a14):** `|Pn:` is only reported while a pin is active. Without the field, `pin_states` is cleared once (not on every report), so the UI drops stale pins.

**Reset before resume tracking:** see [Reset Before Resume](#恢復前的重設a14) below.

**WCO persistence:** FluidNC only includes `WCO:` in every N-th status report (the report mask is set by `$10=2`). When absent, `processStatus()` reloads the last stored WCO values from `ESP3DValues` and uses them to derive the missing position type. This means the UI always has both MPos and WPos even when only one is present in the raw message.

---

## `sendGcode()` — 統一指令派送

All outgoing commands (both realtime and normal) pass through `sendGcode()`. The method allocates a single `ESP3DMessage`, sets its priority, appends a newline for normal commands (using a fixed 256-byte stack buffer — no heap allocation), and dispatches to `esp3dCommands.dispatch()`.

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"data 是否非空？"}
    CHK_CLIENT{"canSendData()？"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"一般指令\n缺少換行？"}
    COPY_NL["複製到 256 位元組的堆疊緩衝區\n附加換行"]
    COPY_DIRECT["直接呼叫 setDataContent"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|是| CHK_CLIENT
    CHK_DATA -->|否| ERR["return false"]
    CHK_CLIENT -->|是| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|否| ERR
    NEWLINE -->|是| COPY_NL --> DISPATCH
    NEWLINE -->|否| COPY_DIRECT --> DISPATCH
```

`sendGcode()` 也會依其已知的指令類型設定 `msg->realtime`，因此 gcode 主機不必再自行推算。即時的 `?` 是單一位元組且沒有換行：FluidNC 不會針對它回覆 `ok`，即使處於 Hold 也會立刻回應（先前關於 Hold 期間 `ok` 會累積的說明已不再適用）。

**優先權與指令類型的對應：**

| `cmdType` | `priority` | 使用情境 |
|---|---|---|
| `realtime` | `normal` | `?` 狀態輪詢 — 遵守佇列順序 |
| `realtime` | `high` | `!` 進給暫停、`\x85` 點動取消 — 繞過主機佇列 |
| `normal` | `normal` | 標準 G-code 與 `$` 指令（預設） |
| `normal` | `high` | 保留供未來使用（繞過主機、一般格式化） |

---

## 恢復前的重設（a14）

以 `!` 暫停而被取消的序列（例如探測或換刀過程中的 STOP）絕不可在 `~` 時重新啟動。畫面會呼叫 `requestResetBeforeResume()`（LVGL 任務），其會設定一個原子狀態：

| 狀態 | 由誰設定 | 意義 |
|---|---|---|
| `none` | 預設值；已派送軟體重設；控制器以其他方式離開 Hold | 沒有待處理項目 |
| `armed` | `requestResetBeforeResume()` | 等待 HOLD 狀態（RUN 也會被接受：`!` 之後的減速階段） |
| `hold_seen` | `processStatus()`（RX 任務） | 控制器已被暫停 |

當狀態不是 `none` 時，透過 `sendGcode()` 送出的循環啟動 `~` 會被取代為 `gcodeHostService.resetAll()` 與軟體重設 `0x18`（控制器會丟棄其緩衝區，因此正在處理中的那一行永遠不會被確認）。任何實際派送的軟體重設都會清除該狀態；若派送失敗則維持 armed。任何非 HOLD 的狀態（或暫停前的 RUN）都會清除它，因此過期的旗標絕不會讓之後的恢復變成重設。呼叫端：各 CNC 韌體的探測與換刀畫面。

## 換刀器掃描 — `$CD`（a14）

`requestToolChangerScan()`（LVGL 任務）在每個控制器工作階段中傳送一次 `$CD`，以得知主軸是否配有換刀器。結果存放在 `fw_tool_changer` 值中：

| 值 | 意義 |
|---|---|
| `?` | 未知（尚未掃描、掃描中止、新的工作階段） |
| `s` | 掃描待處理（換刀畫面在收到回覆前保持 M6T 停用；傾印需要幾秒鐘） |
| `0` | 沒有換刀器 |
| `1` | 主軸具有非空的 `atc:` 或 `m6_macro:` |

掃描狀態（`idle` → `sent` → `dump_seen` → `idle`）是原子的，並由兩個任務共同寫入。掃描進行期間，`scanToolChangerLine()` 會先看到每一行：設定傾印行（`key:` / `key: value`，無論是最上層或有縮排）都會被吞掉；結尾的 `ok` 只有在傾印已開始後才會結束掃描（較早出現的 `ok` 屬於舊指令）；出現 `error:` 或 10 秒內未結束（`TOOL_CHANGER_SCAN_TIMEOUT_MS`）則給出 `?`，此時畫面會退回在 M6T 之後偵測缺少換刀器的方式。`resetToolChangerScan()`（banner、`$I` 回覆）會再次設為 `?`，因為設定可能已變更。UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)。

---

## 流量控制介面

[cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) 模組在每次 TX 閘門檢查時都會呼叫下列方法。它們必須回傳已快取的整數 — 熱路徑上不允許進行字串解析。

| 方法 | 回傳值 | 更新者 |
|---|---|---|
| `getStreamMaxInFlight()` | `4`（編譯期常數） | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks`（uint8_t） | `processStatus()` 透過 `|Bf:|` 欄位 |
| `getStreamRxBytesFree()` | `_stream_rx_bytes`（uint16_t） | `processStatus()` 透過 `|Bf:|` 欄位 |
| `getStreamRxBufferSize()` | `256`（FluidNC 最大行長度） | — |

`|Bf:b,r|` 在窄化之前會先箝制：格式錯誤的值 > 255 或 > 65535 會被箝制到型別最大值，而不是溢位回繞。

---

## 訊息歷史

環形緩衝區會彙整從韌體收到的 `[MSG:ERR:]` 與 `[MSG:INFO:]` 行。它由 [firmware_status_screen](firmware_status.md) 透過 `getMessageHistory()` 消費。

```mermaid
sequenceDiagram
    participant RX as Gcode 主機任務（RX 路徑）
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen（LVGL 任務）

    RX->>H: processCommand("[MSG:ERR:Homing fail]")
    H->>H: addMessageToHistory(ERR, "Homing fail")\n_message_history.push_back()\n環形緩衝區：超過 30 筆時 pop_front
    H->>EV: set_value(message_history, "Homing fail")
    EV->>UI: 訂閱回呼（LVGL 任務）
    UI->>H: getMessageHistory() - 在 mutex 保護下回傳快照複本
    UI->>UI: 重新渲染訊息清單
```

**Thread safety:** `_message_history` is protected by `_message_history_mutex`. `addMessageToHistory()` locks the mutex for the deque mutation, then releases it before calling `set_value()` (which acquires the `ESP3DValues` mutex) to prevent lock-ordering deadlocks. `getMessageHistory()` returns a snapshot `std::vector` — callers never iterate the live deque.

**Out of memory (a14):** building the message string and pushing it into the deque are wrapped in `try` / `catch (std::bad_alloc)`. On OOM in the RX task the message is dropped and the previous history kept, with an error log giving the free heap and the largest free block, instead of `abort()` resetting the board.

---

## 錯誤與警報代碼表

FluidNC reports errors as `error:N` and alarms as `ALARM:N`. `processCommand()` maps numeric codes to short English text via `fluidnc_error_text()` and `fluidnc_alarm_text()` (file-scope static functions, not exported).

**Error codes (selected):**

| Code | Text |
|---|---|
| 1 | Expected command letter |
| 8 | Command requires idle state |
| 9 | G-code lock |
| 60 | Failed to mount device |
| 110 | Authentication failed |
| 130 | Jog cancelled |
| 152 | Configuration is invalid |

**Alarm codes:**

| Code | Text |
|---|---|
| 1 | Hard limit triggered |
| 3 | Reset while in motion |
| 4 | Probe fail (initial state) |
| 6 | Homing fail (reset) |
| 9 | Homing fail (no limit switch) |
| 14 | Unhomed |

Full tables are in the `.cpp` file. Unrecognized codes fall through to `"Unknown error"` / `"Unknown alarm"`.

---

## 解析器狀態工具（靜態）

These helpers parse the `[GC:]` modal state string received after `$G`. They are static methods usable from any FluidNC UI screen without requiring a handler instance.

### `parseMCodes(gc_state)`

Returns a `uint8_t` bitmask of active M-codes. Use with `is_mcode_set()`.

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

回傳指向一個靜態 4 位元組緩衝區的指標（`"G54"` … `"G59"`、`"G28"`、`"G30"`、`"G92"`）。若找不到則預設為 `"G54"`。最後一個符合的 G 程式碼優先（可處理解析器狀態中列出多個 WCS 代碼的邊界情況）。

### `extractValue(parser_state, prefix)`

回傳指向一個靜態 12 位元組緩衝區的指標，其內容為指定前導字元之後的數值（`'F'` 為進給速率、`'S'` 為主軸轉速、`'T'` 為刀具號）。若找不到則回傳 `"0"`。

> **靜態緩衝區警告：** 這三個輔助函式都寫入同一個 `static char` 緩衝區。它們不具可重入性，只能從 LVGL 任務（Core 1）呼叫。

---

## `runMacroFile()`

FluidNC 具有韌體端的 SD 卡。存放在其中的巨集是透過傳送 `$SD/Run=<absolute_path>` 來執行。這與 grbl（無韌體 SD——巨集是透過 gcode 主機從吊掛端 SD 串流）以及 grblHAL（類似的韌體 SD 模型）不同。

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

當使用者在檔案畫面確認啟動工作時，由 [fluidnc_module_files](fluidnc_module_files.md) 呼叫。

---

## 目標設定（a14）

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` 新增了這些 NVS 設定（INI 區段 `[pendant]`）：

| 設定 | NVS 鍵 | 預設值 | 作用 |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | 設定清單顯示全部 6 軸的 jog 設定（`1`），或只顯示已偵測到的軸（`0`；尚未連接時為 3） |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1`：jog 步進／進給速率及其標籤遵循回報單位（`$13` / `report_inches`）而非 G20/G21，且每個 `$J` 都帶有該單位字（`$J=G21G91…` / `$J=G20G91…`）。探測遵循相同單位（標籤「Commands in position unit」）；其單位字為模態，因此探測成功後會還原工作單位與距離模式。`0`：傳統模式，線性軸不帶單位字。旋轉軸一律使用 `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12`（Z：`mm;10;-50;3;200;in;0.4;-2;0.12;8`） | 各軸探測 `offset;max_travel;retract;feed_rate`，每個工作單位一個區段，僅可從探測畫面編輯 |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | 旋轉軸：角度，無單位區段 |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | 僅限 `ESP3D_HARDWARE_ENCODER_FEATURE`。`0` = 傳統手輪 jog；`1`–`100` = 進給跟隨手輪轉速，超過速度閾值時進入下一步階（請見 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)） |

jog 步進與進給速率清單現在每個工作單位一個區段，例如 `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` 與 `mm;100;500;1000;2000;5000;in;4;20;40;80;200`（請見 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）。完整單位邏輯：[inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

---

## 本模組寫入的 `ESP3DValues`

`processStatus()` 與 `processCommand()` 共同寫入以下數值。所有下游 UI 畫面都透過 `esp3dXValues.subscribe()` 訂閱這些數值。

| `ESP3DValuesIndex` | 寫入時機 | 來源欄位 |
|---|---|---|
| `firmware_status` | 每次狀態回報 | `<State>` |
| `connection_status` | 在序列／UART Ext 鏈路上收到 `<…>`、`Grbl …[FluidNC` 橫幅或 `$I` 回覆時 | — |
| `server_status` | 收到 `<…>`、`Grbl …[FluidNC` 橫幅或 `$I` 回覆時 | — |
| `report_unit` | `$/report_inches=` 回覆 | `0` mm、`1` inch |
| `fw_tool_changer` | `$CD` 掃描 | `?`、`s`、`0`、`1` |
| `position_mx/my/mz/ma/mb/mc` | 狀態回報 | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | 狀態回報 | `WPos:` 或計算得出 |
| `wco_x/y/z/a/b/c` | 狀態回報（有 `WCO:` 時） | `WCO:` |
| `axis_count` | 第一次含位置的狀態回報 | 推導而得 |
| `feed_rate` | 狀態回報 | `FS:` 或 `F:` |
| `spindle_speed` | 狀態回報 | `FS:` 或 `S:` |
| `feed_override` | 狀態回報 | `Ov:` 欄位 0 |
| `rapid_override` | 狀態回報 | `Ov:` 欄位 1 |
| `spindle_override` | 狀態回報 | `Ov:` 欄位 2 |
| `pin_states` | 狀態回報 | `Pn:` |
| `accessory_states` | 狀態回報 | `A:` |
| `buffer_blocks` | 狀態回報 | `Bf:` 欄位 0 |
| `buffer_bytes` | 狀態回報 | `Bf:` 欄位 1 |
| `job_progress` | 狀態回報 | `SD:` 百分比 |
| `job_filename` | 狀態回報 | `SD:` 檔案名稱（去除 `/sd/` 前綴） |
| `job_status` | 狀態回報 | 由 SD 進度推導 |
| `job_current_line` | 狀態回報 | `Ln:` |
| `parser_state` | `[GC:]` 回應 | 完整清理後的字串 |
| `current_unit` | `[GC:]` 回應 | G20=inch（`"1"`）、G21=mm（`"0"`） |
| `probe_status` | `[PRB:]` 回應 | `x,y,z:success` |
| `fw_version` | `[VER:]` 回應 | `FluidNC vX.Y.Z` |
| `target_fw_info` | `[VER:]` 回應 | 與 `fw_version` 相同 |
| `fw_has_sd` | `/SDCARD:` 回應 | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | 機器名稱字串 |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | 錯誤文字 |
| `firmware_file_entry` | `[DIR:]`、`[FILE:]`、`[/sd/]` / `[/sd ]`（結束標記：舊版 FluidNC 傳送 `[/sd/ Free:…]`，新版本為 `[/sd Free:…]`） | 原始韌體行，並使用 `set_value_wait()` |
| `planner_blocks` | `$/planner_blocks=N` 回應 | 數值字串 |
| `homing_cycle_x/y/z/a/b/c` | `$/axes/x/homing/cycle` 回應 | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | 僅作為通知觸發 |
| `status_bar_label` | `M117` 命令 | 訊息文字 |

---

## 對應模組

三種 CNC 目標的處理函式介面完全相同。與韌體相關的差異都隔離在各自的 `esp3d_gcode_handler_service.cpp` 中。

| 模組 | 目錄 | 韌體 | SD 模型 |
|---|---|---|---|
| `cnc_fluidnc` *（本模組）* | `main/target/cnc/fluidnc/` | FluidNC | 韌體 SD——`$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | 無韌體 SD——從吊掛端串流 |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | 韌體 SD——韌體執行命令 |

---

## 相依性

| 相依項目 | 作用 |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 呼叫 `getType()`、`processCommand()`、`hasAck()`、`sendStartupCommands()`、流量控制 getter |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 讀取 `_stream_planner_blocks` / `_stream_rx_bytes` 以進行 TX 節流 |
| [ESP3DValues](values.md) | 可觀察數值系統——接收所有已解析的韌體狀態 |
| [ESP3DCommands](esp3d_core.md) | `canSendData()` 守衛；`dispatch()` 用於傳出的訊息 |
| [ESP3DSettings](esp3d_core.md) | 從 NVS 讀取 `esp3d_polling_interval` 與 `esp3d_files_extensions` |
| [fluidnc_module_files](fluidnc_module_files.md) | 呼叫 `runMacroFile()` 以啟動 SD 工作 |
| [firmware_status_screen](firmware_status.md) | 消費 `getMessageHistory()` |
| [fluidnc_module screens](fluidnc_module.md) | 訂閱本模組寫入的數值 |

---

## 重要限制

- **變更操作僅限主機任務。** `_startup_commands_phase`、`_homing_query_*` 與 `applyStartupReset()` 只在 gcode 主機任務上寫入。`resetStartupCommandsSent()` 是唯一可安全地從其他任務呼叫的方法（它只遞增一個 `std::atomic`）。
- **`handle()` 中不得阻塞。** `sendStartupCommands()` 與 `tickHomingQueries()` 每次呼叫只傳送一個命令並立即返回——它們絕不空轉或等待回應。
- **`sendGcode()` 熱路徑中不做堆積配置。** 附加換行的緩衝區是堆疊上的一個 256 位元組陣列。超過 254 位元組的命令會被拒絕並記錄錯誤日誌。
- **`_stream_planner_blocks` / `_stream_rx_bytes` 僅作為快取。** 在 `processStatus()` 中由 `|Bf:|` 更新，並由 `gcodeHostFlowCanSendLine()` 讀取，不需解析字串。
- **呼叫 `set_value()` 時不得持有訊息歷史 mutex。** `addMessageToHistory()` 一律在通知 `ESP3DValues` 之前釋放 `_message_history_mutex`，以避免與 `ESP3DValues` 內部 mutex 產生鎖序死結。
- **靜態解析器緩衝區不具可重入性。** `extractWCS()`、`extractValue()` 與 `parseMCodes()` 會寫入 `static char` 緩衝區。它們只能從 LVGL 任務（Core 1）或單執行緒環境呼叫。

## 設計文件（儲存庫）

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
