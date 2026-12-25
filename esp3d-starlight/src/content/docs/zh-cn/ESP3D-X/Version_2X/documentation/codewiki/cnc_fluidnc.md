---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## 简介

`cnc_fluidnc` 是 **FluidNC 专用的 CNC 固件集成层**。它实现了 `ESP3DGCodeHandlerService`——通用 [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 核心与 FluidNC 固件协议之间的唯一接触点。

其职责包括：

- 对传入的固件字节进行分类和路由（状态、`ok`、错误、报警、消息、文件条目、配置值）。
- 解析 `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` 状态报告，并将解码后的值推送至 [ESP3DValues](values.md)。
- 管理 6 阶段启动序列（轮询间隔、规划器块大小、报告掩码、SD 卡探测、报告单位与解析器状态、初始状态查询），仅在控制器确认后启动。
- 调度各轴回零能力查询（`$/axes/x/homing/cycle`、`$/axes/x/homing/allow_single_axis`），每个 UI tick 只发送一条命令，以避免淹没传输层。
- 为 `[MSG:ERR:]` 和 `[MSG:INFO:]` 固件消息维护线程安全的消息历史环形缓冲区，供 [firmware_status_screen](firmware_status.md) 使用。
- 提供流控参数（`planner_blocks_free`、`rx_bytes_free`、`max_in_flight`），供 [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) 在每次 TX 门控检查时使用。

**源文件：**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**全局实例：** `esp3dGcodeHandler`（由 gcode host 任务和 UI 层使用）。

---

## 架构概述

`cnc_fluidnc` 位于通用 [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 核心与 FluidNC 固件之间，负责双向转换。它在**编译期**通过 CMake 选择——每个固件目标只编译一个 CNC 处理程序。

```mermaid
graph TD
    subgraph transport["通信传输方式"]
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

    subgraph cnc_fluidnc["cnc_fluidnc（本模块）"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["核心 - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["界面 - FluidNC 屏幕"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["FluidNC 固件"] -->|UART / TCP / BT / BLE| transport
    transport -->|原始字节| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|订阅| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → dispatch| GH
```

---

## 模块在构建中的位置

CMake 通过 `TARGET_FW_*` 选项为每次构建选择唯一一个 `esp3d_gcode_handler_service.cpp`。处理程序契约（方法名与签名）在所有目标中都相同；只有解析逻辑有所不同。

| CMake 目标 | 处理程序 | 固件 |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC（本模块） |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | 宽松直通 |

---

## 关键类型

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

存储在 `getMessageHistory()` 返回的环形缓冲区中。

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

`parseMCodes()` 返回的位掩码，用于从 `[GC:]` 解析器状态中检测处于激活状态的主轴/冷却液。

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

### GRBL 实时命令宏

用于 `sendGcode(..., ESP3DCommandType::realtime)` 的单字符字符串字面量。它们定义在头文件中，因此所有与 FluidNC 相关的模块都能共享同一组常量，而无需单独包含。

| 宏 | 字节 | 动作 |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | 请求状态报告 |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | 进给保持 |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | 恢复 / 循环启动 |
| `GRBL_RT_SOFT_RESET` | `0x18` | Ctrl-X 软复位 |
| `GRBL_RT_JOG_CANCEL` | `0x85` | 取消点动 |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | 安全门切换 |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | 进给倍率 100% |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | 进给 ±10% / ±1% |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | 快速移动 100 / 50 / 25% |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | 主轴倍率 |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | 冷却液开/关切换 |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | 喷雾切换 |

---

## 类参考 — `ESP3DGCodeHandlerService`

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

## 生命周期

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: 从 NVS 读取 esp3d_polling_interval\n_started = true

    loop 每个 gcode_host 任务节拍（约 10 毫秒）
        GH->>H: handle()
        H->>H: sendStartupCommands() [阶段 0-5]
        H->>H: tickHomingQueries() [每个节拍一条命令]
    end

    FW-->>GH: 原始字节
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: 对 ESP3DValues 调用 set_value()

    App->>H: end()
    Note over H: _started = false\n清除消息历史
```

---

## 启动序列

`sendStartupCommands()` 依次推进 6 个阶段，每次 `handle()` 调用推进一个阶段。每个阶段只发送一条命令并立即返回——它不会阻塞。

```mermaid
flowchart TD
    START(["begin() 已调用\n_started = true"])
    WAIT{"server_status == C?\n（状态报告、横幅或 $I 回复）"}
    P0["阶段 0\n$Report/Interval=N\n（若已禁用轮询则跳过）"]
    P1["阶段 1\n$planner_blocks"]
    P2["阶段 2\n$10=2\n（WPos + 缓冲区报告掩码）"]
    P3["阶段 3\n$SDCARD\n（SD 卡探测）"]
    P4["阶段 4\n$report_inches + $G\n（报告单位、解析器状态 - G20/G21、WCS）"]
    P5["阶段 5\n?（实时状态）\n_startup_commands_sent = true"]
    DONE(["启动完成\n已记录堆内存里程碑"])

    START --> WAIT -->|是| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|否| START
```

**等待控制器（a14）：** `handle()` 首先应用待处理的控制器会话重置（`gcodeHostService.consumeControllerSessionReset()`），**在**本次 tick 的任何启动命令入队**之前**进行，因此清空操作绝不会丢弃重放的启动序列。只有当 `server_status` 为 `C` 时（状态报告、欢迎横幅或 `$I` 回复确认了控制器），该序列才会开始，如 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 中所述。不会向静默的线路盲目发送命令，否则命令将永远等待它们的 `ok`。

**`$10=2`（a14，原为 `$10=3`）：** WPos 加缓冲区状态（`|Bf:` 为流控所需）。报告将每个值四舍五入到 3 位小数，因此由两个已四舍五入的值计算出的位置（MPos − WCO）可能偏差 0.001（例如在半微米位置上执行 `G92 X0` 之后）。工作位置是被归零并用于加工的位置，因此它被精确报告；MPos 是计算得出的（WPos + WCO），可能显示 ±0.001 的偏差。

**`$report_inches`（a14）：** 查询状态报告中位置的单位（`$/report_inches=true|false`，存储在 `report_unit` 中），它与 G20/G21 工作单位无关。参见 [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

**欢迎横幅 = 新会话（a14）：** `Grbl …[FluidNC` 横幅表示 FluidNC 重启了它的会话（软复位或重启）：诸如 `$Report/Interval` 之类的会话设置会丢失。处理器调用 `gcodeHostService.requestControllerSessionReset()`（控制器丢弃了它的缓冲区，因此主机丢弃其进行中的状态和任何正在运行的作业；在主机任务上应用，先清空），然后调用 `resetStartupCommandsSent()` 以重放启动序列和归位查询，以及 `resetToolChangerScan()`。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的 "Lost Lines, Input Overflow and Resets"。

**复位握手（§2.14）：** 任何任务（传输 RX、LVGL 重连）都会调用 `resetStartupCommandsSent()`，它以原子方式递增 `_startup_reset_generation`。主机任务在 `sendStartupCommands()` 的两个阶段之间消费该计数器，因此阶段状态机绝不会观察到半复位状态。实际的复位仅由 `applyStartupReset()` 在主机任务上应用。

---

## 归零查询

启动序列完成后（其最后一个阶段会发送 `?`，因此随后的状态报告会调度这些查询），并且轴数已知时，`sendHomingQueries()` 会调度逐轴的归零能力查询。`tickHomingQueries()` 以**每个 `handle()` 周期一条命令**的速度逐条处理它们，以避免使传输层饱和。

```mermaid
flowchart TD
    SR["processStatus() 检测到 axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\n设置忽略窗口：_ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() - 每次 handle() 滴答时调用"]
    STEP0["步骤 0：$/axes/x/homing/cycle"]
    STEP1["步骤 1：$/axes/x/homing/allow_single_axis\n推进轴索引"]
    DONE["所有轴完成\n_homing_queries_sent = true\n记录堆内存里程碑"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|最后一个轴| DONE
```

没有逐轴归零设置的 FluidNC 构建版本会以 `error:3` / `[MSG:ERR: Invalid $ statement]` 响应。`_ignore_invalid_statement_count` 窗口恰好吸收 `axis_count * 2` 个此类响应（每条命令一个，每轴两条命令），而不会将它们作为真实错误转发给 UI。

未插入 SD 卡时 FluidNC 发送的 `[MSG:ERR: ...]` 行始终被忽略（子串匹配，因此涵盖任何错误代码）：`sdmmc_card_init failed code 0x...`、`Failed to mount device`、`filesystem error: SD Card is inaccessible: ESP_...`。它们不是固件错误，因此既不会将 `firmware_status` 设为 `ERROR:...` / `last_error_status`，也不会向消息历史添加条目。该列表是 FluidNC 处理器 `[MSG:ERR:` 分支中的 `sd_absent_errors[]`。

---

## 入站数据分类 — `getType()`

`getType()` 由 gcode 主机在收到每一行时、**在** `processCommand()` **之前**调用。它返回一个 `ESP3DDataType` 值，用于决定流控额度的释放（ack → 释放一个在途槽位）以及路由。

| 响应模式 | 返回的 `ESP3DDataType` |
|---|---|
| `<…>`（状态报告） | `response` |
| `ok`（锚定匹配） | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`、`[GC:…]`、`[PRB:…]`、`[VER:…]`、`Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`、`[FILE:…]`、`[/sd/…]` 或 `[/sd …]` | `response` |
| `G…`、`M…`、`T…`（带数字代码） | `gcode` |
| `$…` | `esp_command` |
| `?`、`!`、`~`、`\x18`（单个字符） | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!`（紧急 gcode） | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`、`#`、`(` | `comment` |
| 空行 | `empty_line` |
| 其他情况 | `unknown` |

> **Ack 锚定：** 只有前两个字节为 `ok` 且其后紧跟空白字符、换行符或 `\0` 的行才会释放一个流控额度。子串匹配（例如文件名中包含 "ok"）不得释放额度。

---

## 入站数据处理 — `processCommand()`

`processCommand()` 会为每一行未被分类为 ack 的行调用。如果该行被识别并消费，则返回 `true`。

```mermaid
flowchart TD
    DATA["已收到数据行"]
    OK{"以 'ok' 开头？"}
    STATUS{"isStatus() = '<...>'？"}
    GRBL{"以 'Grbl ...[FluidNC' 开头？"}
    ERROR{"以 'error:' 开头？"}
    ALARM{"以 'ALARM:' 开头？"}
    CFG{"以 '$' 开头且包含 '='？"}
    GC{"以 '[GC:' 开头？"}
    HOMED{"以 '[MSG:Homed' 开头？"}
    MSGERR{"以 '[MSG:ERR:' 开头？"}
    MSGMACHINE{"以 '[MSG:Machine:' 开头？"}
    MSGINFO{"以 '[MSG:INFO:' 开头？"}
    DIR{"以 '[DIR:'、'[/sd/' 或 '[/sd ' 开头？"}
    FILE{"以 '[FILE:' 开头？"}
    PRB{"以 '[PRB:' 开头？"}
    VER{"以 '[VER:' 开头？"}
    SDCARD{"以 '/SDCARD:' 开头？"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["返回 false"]

    CD{"$CD 扫描正在运行？\nscanToolChangerLine()"}
    DATA --> CD -->|转储行| DONE0["返回 true"]
    CD -->|否| OK
    OK -->|是| DONE1["返回 true"]
    OK -->|否| STATUS
    STATUS -->|是| PROC_STATUS["processStatus()\n更新 20+ 个 ESP3DValues"]
    STATUS -->|否| GRBL
    GRBL -->|是| CONN["set connection_status='C'\nset server_status='C'\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|否| ERROR
    ERROR -->|是| ERR_PROC["解码错误代码\n设置 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    ERROR -->|否| ALARM
    ALARM -->|是| ALM_PROC["解码报警代码\n设置 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    ALARM -->|否| CFG
    CFG -->|是| CFG_PROC["解析 planner_blocks\n回零/循环，allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|否| GC
    GC -->|是| GC_PROC["设置 parser_state\n提取 G20/G21 -> current_unit"]
    GC -->|否| HOMED
    HOMED -->|是| HOMED_PROC["实时发送 '?'"]
    HOMED -->|否| MSGERR
    MSGERR -->|是| MSGERR_PROC["检查忽略窗口\n设置 firmware_status、last_error_status\naddMessageToHistory(ERR)"]
    MSGERR -->|否| MSGMACHINE
    MSGMACHINE -->|是| MACH_PROC["设置 board_name"]
    MSGMACHINE -->|否| MSGINFO
    MSGINFO -->|是| INFO_PROC["提取 Machine 名称（如存在）\n设置 board_name\naddMessageToHistory(INFO)"]
    MSGINFO -->|否| DIR
    DIR -->|是| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|否| FILE
    FILE -->|是| FILE_PROC["按允许的扩展名过滤\n若被接受则设置 firmware_file_entry"]
    FILE -->|否| PRB
    PRB -->|是| PRB_PROC["设置 probe_status"]
    PRB -->|否| VER
    VER -->|是| VER_PROC["提取 'FluidNC vX.Y.Z'\n设置 fw_version、target_fw_info\nresetToolChangerScan()\nserver_status='C'（+ 串口上的 connection_status）"]
    VER -->|否| SDCARD
    SDCARD -->|是| SD_PROC["设置 fw_has_sd='1'"]
    SDCARD -->|否| SCREEN
    SCREEN -->|匹配| SCR_PROC["设置 status_bar_label（M117）"]
    SCREEN -->|无匹配| UNKNOWN
```

---

## 状态报告解析 — `processStatus()`

FluidNC 状态报告的格式为 `<State|field:value|…>`。`processStatus()` 会解析它，并将每个解码后的字段推入 `ESP3DValues`。

```mermaid
flowchart TD
    RAW["原始：<State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c（持久化）"]
    S5["5. 计算缺失的位置\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate, spindle_speed\n（或分别使用 F: 和 S:）"]
    S7["7. Ov: -> feed_override, rapid_override, spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks, buffer_bytes\n_stream_planner_blocks、_stream_rx_bytes 已更新"]
    S11["11. SD: -> job_progress, job_filename, job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries()（一次）"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**位置精度（a14）：** 位置保留固件报告的精度：毫米下为 3 位小数，英寸下为 4 位小数（`report_unit` = `1`）。WCO 也是如此，因为 WPos 由它计算得出，而经过取整的 WCO 会使 WPos 发生偏移。

**引脚（a14）：** `|Pn:` 仅在引脚处于激活状态时才会报告。若没有该字段，`pin_states` 只会被清除一次（而不是在每次报告时都清除），因此 Web 界面会丢弃过时的引脚状态。

**恢复前复位跟踪：** 见下方的 [恢复前复位跟踪](#恢复前复位a14)。

**WCO 持久化：** FluidNC 只在每第 N 个状态报告中包含 `WCO:`（报告掩码由 `$10=2` 设置）。当该字段缺失时，`processStatus()` 会从 `ESP3DValues` 重新加载上次存储的 WCO 值，并用它们推导出缺失的位置类型。这意味着即使原始消息中只出现其中一个，Web 界面也始终同时拥有 MPos 和 WPos。

---

## `sendGcode()` — 统一的命令分发

所有发出的命令（实时命令和普通命令）都会经过 `sendGcode()`。该方法分配单个 `ESP3DMessage`，设置其优先级，为普通命令追加一个换行符（使用固定的 256 字节栈缓冲区——不进行堆分配），然后分发给 `esp3dCommands.dispatch()`。

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"数据非空？"}
    CHK_CLIENT{"canSendData()?"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"普通命令\n缺少换行符？"}
    COPY_NL["复制到 256 字节栈缓冲区\n追加换行符"]
    COPY_DIRECT["直接调用 setDataContent"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|是| CHK_CLIENT
    CHK_DATA -->|否| ERR["返回 false"]
    CHK_CLIENT -->|是| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|否| ERR
    NEWLINE -->|是| COPY_NL --> DISPATCH
    NEWLINE -->|否| COPY_DIRECT --> DISPATCH
```

`sendGcode()` 还会依据它已知的命令类型设置 `msg->realtime`，因此 gcode 主机无需重新推导。实时 `?` 是单个字节且不带换行符：FluidNC 不会为它发送 `ok`，即使处于 Hold 状态也会立即应答（此前关于 hold 期间 `ok` 会堆积的说明已不再适用）。

**优先级与命令类型的关系：**

| `cmdType` | `priority` | 用例 |
|---|---|---|
| `realtime` | `normal` | `?` 状态查询 —— 遵循队列顺序 |
| `realtime` | `high` | `!` 进给保持、`\x85` 点动取消 —— 绕过主机队列 |
| `normal` | `normal` | 标准 G 代码和 `$` 命令（默认） |
| `normal` | `high` | 未来使用（绕过主机，正常格式化） |

---

## 恢复前复位（a14）

用 `!` 保持的已取消序列（例如探测或换刀过程中的 STOP）绝不能通过 `~` 重新启动。屏幕会调用 `requestResetBeforeResume()`（LVGL 任务），它置起一个原子状态：

| 状态 | 设置方 | 含义 |
|---|---|---|
| `none` | 默认；已发出一次软复位；控制器以其他方式离开 Hold | 无待处理项 |
| `armed` | `requestResetBeforeResume()` | 等待 HOLD 状态（接受 RUN：`!` 之后仍在减速） |
| `hold_seen` | `processStatus()`（RX 任务） | 控制器处于保持状态 |

当状态不是 `none` 时，通过 `sendGcode()` 发送的循环启动 `~` 会被替换为 `gcodeHostService.resetAll()` 和一次软复位 `0x18`（控制器会丢弃其缓冲区，因此正在传输的那一行永远不会被确认）。任何实际发出的软复位都会清除该状态；若发出失败，则状态保持为 armed。任何非 HOLD 的状态（或保持之前的 RUN）都会清除它，因此过期的标志绝不会把之后的恢复变成复位。调用方：所有 CNC 固件的探测屏幕和换刀屏幕。

## 换刀器扫描 — `$CD`（a14）

`requestToolChangerScan()`（LVGL 任务）在每个控制器会话中发送一次 `$CD`，以了解主轴是否配有换刀器。结果保存在 `fw_tool_changer` 值中：

| 值 | 含义 |
|---|---|
| `?` | 未知（尚未扫描、扫描中止、新会话） |
| `s` | 扫描待完成（换刀屏幕在收到应答前保持 M6T 禁用；转储需要几秒） |
| `0` | 无换刀器 |
| `1` | 主轴具有非空的 `atc:` 或 `m6_macro:` |

扫描状态（`idle` → `sent` → `dump_seen` → `idle`）是原子的，由两个任务共同写入。在其运行期间，`scanToolChangerLine()` 会先看到每一行：配置转储行（`key:` / `key: value`，顶层或缩进）会被消费掉；只有在转储已开始之后，收尾的 `ok` 才会结束扫描（更早出现的 `ok` 属于之前的命令）；`error:` 或 10 秒内未结束（`TOOL_CHANGER_SCAN_TIMEOUT_MS`）会给出 `?`，此时屏幕回退为在 M6T 之后检测换刀器缺失。`resetToolChangerScan()`（banner、`$I` 应答）会重新置为 `?`，因为配置可能已经变化。UX 流程：[change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)。

---

## 流控接口

[cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) 模块在每次 TX 门检查时调用以下方法。它们必须返回缓存的整数 —— 热路径上不允许进行字符串解析。

| 方法 | 返回值 | 更新者 |
|---|---|---|
| `getStreamMaxInFlight()` | `4`（编译期常量） | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks`（uint8_t） | `processStatus()` 通过 `|Bf:|` 字段 |
| `getStreamRxBytesFree()` | `_stream_rx_bytes`（uint16_t） | `processStatus()` 通过 `|Bf:|` 字段 |
| `getStreamRxBufferSize()` | `256`（FluidNC 最大行长度） | — |

`|Bf:b,r|` 在窄化之前会先做钳位：格式错误的值若大于 255 或大于 65535，会被钳制到该类型的最大值，而不是回绕。

---

## 消息历史

环形缓冲区累积从固件接收到的 `[MSG:ERR:]` 和 `[MSG:INFO:]` 行。它由 [firmware_status_screen](firmware_status.md) 通过 `getMessageHistory()` 消费。

```mermaid
sequenceDiagram
    participant RX as Gcode 主机任务（RX 路径）
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen（LVGL 任务）

    RX->>H: processCommand("[MSG:ERR:Homing fail]")
    H->>H: addMessageToHistory(ERR, "Homing fail")\n_message_history.push_back()\n环形缓冲区：超过 30 时 pop_front
    H->>EV: set_value(message_history, "Homing fail")
    EV->>UI: 订阅回调（LVGL 任务）
    UI->>H: getMessageHistory() - 在互斥锁下返回快照副本
    UI->>UI: 重新渲染消息列表
```

**线程安全性：** `_message_history` 由 `_message_history_mutex` 保护。`addMessageToHistory()` 在对 deque 进行修改时锁定该互斥量，随后在调用 `set_value()`（它会获取 `ESP3DValues` 互斥量）之前释放，以避免锁顺序引发的死锁。`getMessageHistory()` 返回一个 `std::vector` 快照——调用方永远不会遍历实时的 deque。

**内存不足（a14）：** 构建消息字符串并将其压入 deque 的过程被包裹在 `try` / `catch (std::bad_alloc)` 中。当 RX 任务出现 OOM 时，该消息会被丢弃并保留此前的历史记录，同时输出错误日志，给出空闲堆大小和最大空闲块，而不是由 `abort()` 复位开发板。

---

## 错误与报警代码表

FluidNC 以 `error:N` 报告错误，以 `ALARM:N` 报告报警。`processCommand()` 通过 `fluidnc_error_text()` 和 `fluidnc_alarm_text()`（文件作用域的静态函数，未导出）将数字代码映射为简短的英文文本。

**错误代码（部分）：**

| 代码 | 文本 |
|---|---|
| 1 | 期望的命令字母 |
| 8 | 该命令要求处于空闲状态 |
| 9 | G 代码锁定 |
| 60 | 挂载设备失败 |
| 110 | 认证失败 |
| 130 | 点动已取消 |
| 152 | 配置无效 |

**报警代码：**

| 代码 | 文本 |
|---|---|
| 1 | 触发硬限位 |
| 3 | 运动中复位 |
| 4 | 探针失败（初始状态） |
| 6 | 归零失败（复位） |
| 9 | 归零失败（无限位开关） |
| 14 | 未归零 |

完整表格见 `.cpp` 文件。无法识别的代码会落到 `"Unknown error"` / `"Unknown alarm"`。

---

## 解析器状态工具函数（静态）

这些辅助函数用于解析在 `$G` 之后收到的 `[GC:]` 模态状态字符串。它们是静态方法，可在任何 FluidNC 界面屏幕中调用，无需处理器实例。

### `parseMCodes(gc_state)`

返回表示已激活 M 代码的 `uint8_t` 位掩码。与 `is_mcode_set()` 配合使用。

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

返回指向一个静态 4 字节缓冲区的指针（`"G54"` … `"G59"`、`"G38"`、`"G30"`、`"G92"`）。未找到时默认为 `"G54"`。最后匹配的 G 代码生效（可处理解析器状态中列出多个 WCS 代码的边界情况）。

### `extractValue(parser_state, prefix)`

返回指向一个静态 12 字节缓冲区的指针，其中包含给定前缀字符之后的数值（`'F'` 表示进给速度，`'S'` 表示主轴转速，`'T'` 表示刀具号）。未找到时返回 `"0"`。

> **静态缓冲区警告：** 这三个辅助函数都写入同一个 `static char` 缓冲区。它们不可重入，只能从 LVGL 任务（Core 1）中调用。

---

## `runMacroFile()`

FluidNC 有一块固件内置的 SD 卡。存放在其中的宏通过发送 `$SD/Run=<absolute_path>` 来运行。这与 grbl 不同（grbl 的固件中没有 SD 卡——宏由 gcode 主机从手持控制器的 SD 卡流式传输），也与 grblHAL 不同（grblHAL 采用类似的固件 SD 卡模型）。

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

由 [fluidnc_module_files](fluidnc_module_files.md) 在用户从文件屏幕确认启动作业后调用。

---

## 目标设置（a14）

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` 新增了以下 NVS 设置（INI 分节 `[pendant]`）：

| 设置 | NVS 键 | 默认 | 作用 |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | 设置列表显示全部 6 个轴的点动设置（`1`），或仅显示已检测到的轴（`0`；尚未连接时为 `3`） |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1`：点动步长 / 进给速度及其标签遵循报告单位（`$13` / `report_inches`），而不是 G20/G21，并且每条 `$J` 都带有该单位字（`$J=G21G91…` / `$J=G20G91…`）。探测遵循相同的单位（标签 "Commands in position unit"）；其单位字是模态的，因此探测成功后会恢复工作单位和距离模式。`0`：经典模式，直线轴不带单位字。旋转轴始终使用 `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12`（Z：`mm;10;-50;3;200;in;0.4;-2;0.12;8`） | 每个轴的探测参数 `offset;max_travel;retract;feed_rate`，每个工作单位一节，仅可在探测屏幕中编辑 |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | 旋转轴：角度，无单位分节 |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | 仅适用于 `ESP3D_HARDWARE_ENCODER_FEATURE`。`0` = 经典手轮点动；`1`–`100` = 进给跟随手轮转速，超过速度阈值时执行下一步（见 [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)） |

点动步长和进给速度列表现按工作单位分节，例如 `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` 和 `mm;100;500;1000;2000;5000;in;4;20;40;80;200`（见 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)）。完整的单位逻辑：[inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)。

---

## 本模块写入的 `ESP3DValues`

`processStatus()` 和 `processCommand()` 共同写入以下值。所有下游 UI 屏幕都通过 `esp3dXValues.subscribe()` 订阅这些值。

| `ESP3DValuesIndex` | 写入时机 | 来源字段 |
|---|---|---|
| `firmware_status` | 每次状态报告 | `<State>` |
| `connection_status` | 在 `<…>`、`Grbl …[FluidNC` 横幅，或串口 / UART Ext 链路上的 `$I` 回复时 | — |
| `server_status` | 在 `<…>`、`Grbl …[FluidNC` 横幅或 `$I` 回复时 | — |
| `report_unit` | `$/report_inches=` 回复 | `0` mm，`1` inch |
| `fw_tool_changer` | `$CD` 扫描 | `?`、`s`、`0`、`1` |
| `position_mx/my/mz/ma/mb/mc` | 状态报告 | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | 状态报告 | `WPos:` 或计算得出 |
| `wco_x/y/z/a/b/c` | 状态报告（存在 `WCO:` 时） | `WCO:` |
| `axis_count` | 首次包含位置的状态报告 | 派生 |
| `feed_rate` | 状态报告 | `FS:` 或 `F:` |
| `spindle_speed` | 状态报告 | `FS:` 或 `S:` |
| `feed_override` | 状态报告 | `Ov:` 字段 0 |
| `rapid_override` | 状态报告 | `Ov:` 字段 1 |
| `spindle_override` | 状态报告 | `Ov:` 字段 2 |
| `pin_states` | 状态报告 | `Pn:` |
| `accessory_states` | 状态报告 | `A:` |
| `buffer_blocks` | 状态报告 | `Bf:` 字段 0 |
| `buffer_bytes` | 状态报告 | `Bf:` 字段 1 |
| `job_progress` | 状态报告 | `SD:` 百分比 |
| `job_filename` | 状态报告 | `SD:` 文件名（去掉 `/sd/` 前缀） |
| `job_status` | 状态报告 | 由 SD 进度派生 |
| `job_current_line` | 状态报告 | `Ln:` |
| `parser_state` | `[GC:]` 响应 | 完整清理后的字符串 |
| `current_unit` | `[GC:]` 响应 | G20=inch(`"1"`)，G21=mm(`"0"`) |
| `probe_status` | `[PRB:]` 响应 | `x,y,z:success` |
| `fw_version` | `[VER:]` 响应 | `FluidNC vX.Y.Z` |
| `target_fw_info` | `[VER:]` 响应 | 与 `fw_version` 相同 |
| `fw_has_sd` | `/SDCARD:` 响应 | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | 机器名称字符串 |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | 错误文本 |
| `firmware_file_entry` | `[DIR:]`、`[FILE:]`、`[/sd/]` / `[/sd ]`（结束标记：旧版 FluidNC 发送 `[/sd/ Free:…]`，较新版本为 `[/sd Free:…]`） | 原始固件行，配合 `set_value_wait()` |
| `planner_blocks` | `$/planner_blocks=N` 响应 | 值字符串 |
| `homing_cycle_x/y/z/a/b/c` | `$/axes/x/homing/cycle` 响应 | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | 仅作为通知触发 |
| `status_bar_label` | `M117` 命令 | 消息文本 |

---

## 对应模块

三个 CNC 目标的处理器接口完全相同。固件特有的差异被隔离在各自的 `esp3d_gcode_handler_service.cpp` 中。

| 模块 | 目录 | 固件 | SD 模型 |
|---|---|---|---|
| `cnc_fluidnc` *（本模块）* | `main/target/cnc/fluidnc/` | FluidNC | 固件 SD — `$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | 无固件 SD — 从手持控制器流式传输 |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | 固件 SD — 固件运行命令 |

---

## 依赖

| 依赖 | 作用 |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 调用 `getType()`、`processCommand()`、`hasAck()`、`sendStartupCommands()`、流控 getter |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 读取 `_stream_planner_blocks` / `_stream_rx_bytes` 用于发送（TX）门控 |
| [ESP3DValues](values.md) | 可观察值系统 —— 接收所有解析后的固件状态 |
| [ESP3DCommands](esp3d_core.md) | `canSendData()` 保护；`dispatch()` 用于发送消息 |
| [ESP3DSettings](esp3d_core.md) | 从 NVS 读取 `esp3d_polling_interval` 和 `esp3d_files_extensions` |
| [fluidnc_module_files](fluidnc_module_files.md) | 调用 `runMacroFile()` 启动 SD 作业 |
| [firmware_status_screen](firmware_status.md) | 消费 `getMessageHistory()` |
| [fluidnc_module screens](fluidnc_module.md) | 订阅本模块写入的值 |

---

## 关键约束

- **仅主机任务可执行变更操作。** `_startup_commands_phase`、`_homing_query_*` 和 `applyStartupReset()` 只在 gcode 主机任务上写入。`resetStartupCommandsSent()` 是唯一可以从其他任务安全调用的方法（它只是递增一个 `std::atomic`）。
- **`handle()` 中不得阻塞。** `sendStartupCommands()` 和 `tickHomingQueries()` 每次调用只发送一条命令并立即返回 —— 它们从不空转或等待响应。
- **`sendGcode()` 热路径中不进行堆分配。** 用于追加换行符的缓冲区是栈上的一个 256 字节数组。超过 254 字节的命令会被拒绝并记录错误日志。
- **`_stream_planner_blocks` / `_stream_rx_bytes` 仅作缓存。** 在 `processStatus()` 中从 `|Bf:|` 更新，并在 `gcodeHostFlowCanSendLine()` 中读取，无需字符串解析。
- **调用 `set_value()` 时不得持有消息历史互斥锁。** `addMessageToHistory()` 始终在通知 `ESP3DValues` 之前释放 `_message_history_mutex`，以避免与 `ESP3DValues` 内部互斥锁产生锁顺序死锁。
- **静态解析缓冲区不可重入。** `extractWCS()`、`extractValue()` 和 `parseMCodes()` 写入 `static char` 缓冲区。它们只能从 LVGL 任务（Core 1）或单线程上下文中调用。


## 设计文档（仓库）

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
