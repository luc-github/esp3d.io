---
title: "CNC GRBL 模块"
---

# CNC GRBL 模块

## 概述

`cnc_grbl` 模块是 PiBot CNC 手持控制器的 GRBL 1.1 固件集成层。它专门针对 GRBL 1.1 协议实现了 `ESP3DGCodeHandlerService` 接口，负责通过任意传输方式（串口 UART、USB 串口、蓝牙 SPP/BLE 或 TCP 套接字）与已连接的 GRBL 控制器进行双向通信。

该模块负责：

- **协议解析** — 解码 GRBL 1.1 产生的每一种响应类型（状态报告、`ok` 确认、错误/报警代码、设置、解析器状态、探测结果、固件版本）
- **命令发送** — 通过统一的消息管道，以正确的优先级和格式发送 G 代码和 GRBL 实时字节
- **连接生命周期** — 管理 4 阶段启动流程，用于配置 GRBL 并填充 UI 可观察数据
- **状态轮询** — 周期性发出 `?` 查询，因为 GRBL 在固件侧没有自动上报机制
- **流量控制集成** — 向 `cnc_gcode_host_flow` 中的流式流量控制门控暴露规划器块与 RX 缓冲区容量
- **消息历史** — 维护一个线程安全的环形缓冲区，保存固件 INFO/ERROR 消息，供固件状态屏幕显示

本模块是三个 CNC 目标实现之一。关于配套的变体，请参见 [cnc_fluidnc.md](cnc_fluidnc.md) 和 [cnc_grblhal.md](cnc_grblhal.md)。每个目标都必须满足的抽象（空）接口位于 `main/target/none/esp3d_gcode_handler_service.h`。

---

## 架构

### 在固件栈中的位置

```mermaid
flowchart TD
    subgraph UI["UI 框架（LVGL - 核心 1）"]
        GrblScreens["grbl_module 界面\n（status、jog、probe、files、change_tool）"]
        SharedScreens["共享 CNC 界面\n（main、settings、macros、jog、status）"]
    end

    subgraph Core["核心平台"]
        Values["ESP3DValues\n（可观察存储）"]
        Commands["ESP3DCommands\n（分发）"]
        Settings["ESP3DSettings\n（NVS）"]
    end

    subgraph Integration["CNC 固件集成"]
        GcodeHost["ESP3DGCodeHostService\n（gcode_host）"]
        FlowCtrl["gcodeHostFlow\n（cnc_gcode_host_flow）"]
        GrblHandler["ESP3DGCodeHandlerService\n（cnc_grbl - 本模块）"]
    end

    subgraph Transport["通信传输"]
        Serial["串口 / USB 串口"]
        BT["BT 串口 / BLE"]
        Socket["TCP Socket 客户端"]
    end

    GrblScreens -->|读取| Values
    SharedScreens -->|读取| Values
    GrblHandler -->|写入| Values
    GrblHandler -->|"sendGcode → dispatch"| Commands
    Commands -->|路由| GcodeHost
    GcodeHost -->|流量闸门| FlowCtrl
    FlowCtrl -->|查询容量| GrblHandler
    GcodeHost -->|发送字节| Transport
    Transport -->|RX 字节| GrblHandler
    GrblHandler -->|读取| Settings
```

### 组件关系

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

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : 存储
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : addStream 宏
    ESP3DGCodeHandlerService ..> ESP3DValues : 发布状态
    gcodeHostFlow ..> ESP3DGCodeHandlerService : 查询容量
```

---

## 源文件

| 文件 | 作用 |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | 公共接口、类型定义、GRBL 实时命令宏 |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | 所有解析、分发和生命周期逻辑的完整实现 |

全局单例是 `esp3dGcodeHandler`（在 `.cpp` 中定义）。

---

## GRBL 实时命令参考

实时命令是单字节值，发送时不带换行符，也不等待 `ok`。它们由 GRBL 的中断处理程序立即处理。

```mermaid
mindmap
  root((GRBL 实时命令))
    核心
      ? 状态报告 0x3F
      ! 进给保持 0x21
      ~ 循环启动 0x7E
      Ctrl-X 软复位 0x18
    扩展
      0x83 安全门切换
      0x84 安全门
      0x85 点动取消
    进给倍率覆盖
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    快速移动倍率覆盖
      0x95 100%
      0x96 50%
      0x97 25%
    主轴倍率覆盖
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E 停止
    冷却倍率覆盖
      0xA0 冷却液切换
      0xA1 雾冷切换
```

所有常量都在头文件中定义为字符串字面量宏（`GRBL_RT_*`），并直接以 `cmdType = ESP3DCommandType::realtime` 传给 `sendGcode()`。

---

## 命令分发流程

所有命令——实时命令或普通命令——都经过同一条统一的处理管线。优先级与命令类型是相互独立的：实时命令既可以是高优先级（例如紧急停止），也可以是普通优先级（例如 `?` 状态查询，它必须遵守队列顺序）。

```mermaid
sequenceDiagram
    participant Caller as 界面 / 处理程序
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as 输出传输

    Caller->>sendGcode: data、cmdType、priority
    sendGcode->>sendGcode: 判断 needsNewline\nrealtime=false，normal=若缺少则追加换行
    sendGcode->>sendGcode: 分配 ESP3DMessage\norigin 设为 stream，设置优先级
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: 立即转发，绕过流程
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: 检查在途上限最多 4\n检查规划器缓冲区\n检查 RX 窗口
        GcodeHost->>Transport: 闸门清空后发送
    end

    Transport-->>GcodeHost: RX 响应
    GcodeHost->>sendGcode: async processCommand(response)
```

### 固定栈缓冲区安全性

`sendGcode()` 在需要追加换行符时使用 256 字节的栈缓冲区（无堆分配、无 VLA）。超过 254 字节的命令会被拒绝并记录错误日志。这符合嵌入式内存安全规则：单一有界分配、不使用 `malloc`、热路径中不使用 `std::string`。

---

## 连接生命周期

### 启动序列（4 阶段状态机）

首次连接（或重新连接）时，`sendStartupCommands()` 会执行顺序式的 4 阶段初始化。每次调用只推进一个阶段，以避免阻塞 LVGL 任务。

```mermaid
stateDiagram-v2
    [*] --> Wait : begin() 被调用
    Wait : 等待控制器\nserver_status == C
    Wait --> Phase0 : 状态报告、横幅或 $I 回复

    Phase0 : 阶段 0 - 报告掩码\n$10=2\n每个状态中都包含 WPos + Bf
    Phase1 : 阶段 1 - 设置转储\n$$\n解析 $22 回零使能、$13 报告单位
    Phase2 : 阶段 2 - 解析器状态\n$G\n确定单位 G20/G21、WCS、M 代码
    Phase3 : 阶段 3 - 首个状态\n?\n填充位置 + 固件状态
    Done : startup_sent = true\n轮询已激活

    Phase0 --> Phase1 : 已收到 ok
    Phase1 --> Phase2 : 已收到 ok
    Phase2 --> Phase3 : 已收到 ok
    Phase3 --> Done : 状态已解析

    Done --> Wait : resetStartupCommandsSent()\n传输层重连或 Grbl 横幅
```

**a14 的变更：**

- `handle()` 会先应用待处理的控制器会话重置（`gcodeHostService.consumeControllerSessionReset()`），**然后才**将本次 tick 的任何启动命令入队，因此清除操作绝不会丢弃重放的启动序列。该序列只有在 `server_status` 变为 `C`（状态报告、欢迎横幅或 `$I` 回复）之后才会开始，正如 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 中所述：不会盲目地向静默的线路发送数据，否则命令将永远等待它们的 `ok`。
- **`$10=2`**（原为 `$10=3`）：WPos 加缓冲区。每个上报值都会舍入到 3 位小数，因此由两个已舍入值计算出的位置（MPos − WCO）可能相差 0.001，例如在半微米位置上执行 `G92 X0` 之后立即如此。工作位置是被归零并用于加工的位置，因此会被精确上报；MPos 则是计算得出的（WPos + WCO）。
- `$$` 输出中的 **`$13`** 给出状态报告中位置的单位（`report_unit`），与 G20/G21 无关。发出的 G 代码不会被解析：Web 界面在发送自己的模态命令之后以及打开点动屏幕时会重新发送 `$G`。
- **Grbl 横幅 = 新会话：** 控制器已重启（上电或软复位）并丢弃了其缓冲区。处理器会调用 `gcodeHostService.requestControllerSessionReset()`（主机丢弃其进行中的状态和任何正在运行的作业；在主机任务上应用，先执行清除），然后调用 `resetStartupCommandsSent()`。

#### 线程安全的重置（世代计数器模式）

任何任务（串口 RX、BT 连接、LVGL 重连处理器）都可以在任意时刻调用 `resetStartupCommandsSent()`。该函数只是以原子方式递增一个世代计数器。真正的重置（`_startup_commands_sent = false`、`_startup_commands_phase = 0`）由主机任务在 `sendStartupCommands()` 的**开头**、在各阶段转换之间应用，因此阶段状态机绝不会观察到半重置状态。

```mermaid
sequenceDiagram
    participant AnyTask as 任意任务 RX 或 LVGL
    participant HostTask as GCode 主机任务
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() 下一个 tick
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: 发送阶段 0 $10=2
```

---

## 协议解析

### 数据类型分类（`getType`）

在分发收到的行之前，gcode 主机会调用 `getType()` 对其进行分类。这决定了是否释放一个 `ok` 额度、该行是否路由到 `processCommand()` 等。

```mermaid
flowchart TD
    IN[接收到的行] --> STRIP[去除前导空白]
    STRIP --> EMPTY{为空或 CRLF？}
    EMPTY -->|是| T_EMPTY[empty_line]
    EMPTY -->|否| STATUS{以尖括号开头？}
    STATUS -->|是| T_RESP[对 processStatus 的响应]
    STATUS -->|否| ACK{在开头处锚定正常吗？}
    ACK -->|是| T_ACK[ack - 释放流量额度]
    ACK -->|否| COMMENT{分号、井号还是括号？}
    COMMENT -->|是| T_COMMENT[注释]
    COMMENT -->|否| GCODE{M、G 或 T 后跟数字？}
    GCODE -->|是| T_GCODE[gcode]
    GCODE -->|否| DOLLAR{以美元符号开头？}
    DOLLAR -->|是| T_ESP[esp_command]
    DOLLAR -->|否| RT{单个实时字符？}
    RT -->|是| T_GCODE2[gcode]
    RT -->|否| ERRPFX{error 冒号还是 ALARM 冒号？}
    ERRPFX -->|是| T_ERR[error]
    ERRPFX -->|否| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT？}
    GRBLPUSH -->|是| T_RESP2[响应]
    GRBLPUSH -->|否| T_UNK[未知]
```

> **关于 `ok` 检测的说明**：`getType()` 使用锚定检查 —— `ptr[0]=='o' && ptr[1]=='k'` 后接终止符检查 —— 而不是 `strstr`。子串匹配会错误地把文件名或其他包含 "ok" 的行判定为 ACK，从而破坏流式传输的流控信用额度统计。

### 响应处理（`processCommand`）

```mermaid
flowchart TD
    CMD[processCommand 数据] --> OK{以 ok 开头？}
    OK -->|是| RETURN_OK[返回 true]

    OK -->|否| STAT{isStatus？}
    STAT -->|是| PS[processStatus]

    STAT -->|否| BANNER{以 Grbl 空格开头？}
    BANNER -->|是| CONN[设置 connection_status=C\n设置 server_status=C\n提取 fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|否| ERR{以 error: 开头？}
    ERR -->|是| ERRTBL[查找 grbl_error_text N\n设置 firmware_status=ERROR:N\n设置 last_error_status=text\naddMessageToHistory ERR]

    ERR -->|否| ALARM{以 ALARM: 开头？}
    ALARM -->|是| ALARMTBL[查找 grbl_alarm_text N\n设置 firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|否| SETTING{$N 是否等于该值？}
    SETTING -->|是| S22{$22 是否等于 homing？}
    S22 -->|是| HOMING[设置 homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|否| GC{以方括号 GC 冒号开头？}
    GC -->|是| PARSER[设置 parser_state\n提取 G20/G21 到 current_unit]

    GC -->|否| MSG{以方括号 MSG 冒号开头？}
    MSG -->|是| MSGSTORE[addMessageToHistory INFO\n如果程序结束则设置 job_status=completed]

    MSG -->|否| PRB{以方括号 PRB 冒号开头？}
    PRB -->|是| PROBE[设置 probe_status]

    PRB -->|否| VER{是否以方括号 VER 加冒号开头？}
    VER -->|是| FWVER[设置 fw_version\n设置 target_fw_info]

    VER -->|否| OPT{是否以方括号 OPT 加冒号开头？}
    OPT -->|是| FLOWCAP[设置 planner_blocks\n设置 _stream_rx_buffer_size]

    OPT -->|否| FWD[forwardToScreen - 检查 M117]
```

### 状态报告解析（`processStatus`）

GRBL 状态报告的形式如下：
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
WCO 仅由 GRBL 周期性给出；当 WCO 缺失时，使用已存储的 WCO 值推断 WPos。

```mermaid
flowchart TD
    SR[状态报告字符串] --> STATE[提取尖括号与第一个竖线之间的状态]
    STATE --> SET_FW[设置 firmware_status\n设置 server_status=C\n若为串口传输则设置 connection_status=C]

    SR --> MPOS{竖线 MPos 冒号是否存在？}
    MPOS -->|是| PM[将 MPos 坐标解析到 mpos_data]
    MPOS -->|否| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{竖线 WPos 冒号是否存在？}
    WPOS -->|是| PW[将 WPos 坐标解析到 wpos_data]

    SR --> WCO{消息中是否存在竖线 WCO 冒号？}
    WCO -->|是| PWC[将 WCO 解析到 wco_data]
    WCO -->|否| LOAD[从 ESP3DValues 加载已存储的 WCO]

    PM & PW & PWC & LOAD --> DERIVE[推导缺失的位置\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[将 MPos 分发到 position_mx/my/mz/ma/mb/mc\n将 WPos 分发到 position_wx/wy/wz/wa/wb/wc\n若消息中存在则将 WCO 分发到 wco_x/y/z/a/b/c]

    SR --> FS{存在竖线 F 冒号吗？}
    FS -->|是| FEEDSPIN[设置 feed_rate 和 spindle_speed]
    FS -->|否| FSEP{分别检查竖线 F 冒号和竖线 S 冒号吗？}
    FSEP -->|是| FEEDSPIN2[分别设置]

    SR --> OV{竖线 Ov 冒号是否存在？}
    OV -->|是| OVS[设置 feed_override\nrapid_override\nspindle_override]

    SR --> BF{竖线 Bf 冒号是否存在？}
    BF -->|是| BFPARSE[设置 buffer_blocks 和 buffer_bytes\n更新 _stream_planner_blocks\n更新 _stream_rx_bytes 用于流量控制]

    SR --> PN{竖线 Pn 冒号是否存在？}
    PN -->|是| PINS[设置 pin_states]
    PN -->|否| NOPINS[清除一次 pin_states]

    SR --> AC{A 管道符后是否有冒号？}
    AC -->|是| ACC[设置 accessory_states]

    SR --> LN{Ln 管道符后是否有冒号？}
    LN -->|是| LINE[设置 job_current_line]

    SR --> AX[根据检测到的最大轴数设置 axis_count]
```

---

## 流式流控

除 `ok` 之外，GRBL 在固件端没有握手机制。手持控制器通过 `cnc_gcode_host_flow` 实现了三级门控的流控模型，以避免超出控制器的 RX 环形缓冲区和规划器队列。

```mermaid
flowchart LR
    SEND[尝试发送行\n长度 N 字节]

    SEND --> INFLIGHT{待确认 ok\n>= max_in_flight 4？}
    INFLIGHT -->|是| BLOCK1[阻塞 - 在途上限]

    INFLIGHT -->|否| PLANNER{规划器空闲块\n<= threshold 1？}
    PLANNER -->|是| BLOCK2[阻塞 - 规划器已满]

    PLANNER -->|否| RXWINDOW{inflight_bytes + N+1\n> rx_buffer_size 128？}
    RXWINDOW -->|是| BLOCK3[阻塞 - RX 硬上限]

    RXWINDOW -->|否| RXFREE{N+1 > rx_bytes_free\n来自 Bf 字段？}
    RXFREE -->|是| BLOCK4[块 - RX 字节数]

    RXFREE -->|否| SEND_OK[发送行\ngcodeHostFlowOnLineSent]

    ACK[接收 ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### 本模块提供的容量值

| 方法 | 默认值 | 来源 | 更新时机 |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | 硬编码 | 从不 |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | 每次状态报告 |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | 每次状态报告 |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | 启动时通过 `$I` 获取一次 |

`$I` 返回的 `[OPT:]` 响应（通过 `getInitCommand()` 发送）会用开发板实际的编译期值来细化 RX 缓冲区大小。流控闸门以此为硬性上限，无论 `|Bf:|` 上报什么值。

---

## 恢复前复位与位置精度（a14）

- `requestResetBeforeResume()` 会激活一个与 FluidNC 和 grblHAL 目标共用的状态机：处于已激活状态时，通过 `sendGcode()` 发送的循环启动 `~` 会变成 `gcodeHostService.resetAll()` + 软复位 `0x18`，因此用 `!` 挂起的已取消序列（探头或换刀 STOP）永远不会恢复。各状态说明见 [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)。
- `sendGcode()` 会根据它已知的命令类型设置 `msg->realtime`，因此 gcode 主机无需重新推导。
- 位置（以及 WCO）保持固件的上报精度：毫米为 3 位小数，英寸为 4 位小数（`report_unit` = `1`）。
- 在 `esp3d_target_settings_defs.inc` 中新增的目标设置：`esp3d_jog_show_all_axes`、`esp3d_jog_position_unit`、逐轴探头参数 `esp3d_<axis>_probe_params`、带 `mm;…;in;…` 分段的 jog 列表，以及 `esp3d_jog_wheel_sensitivity`（编码器构建版本）。键名与默认值与 FluidNC 相同：见 [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)。

---

## 状态轮询

GRBL 不会自动上报；手持控制器必须轮询。启动完成后，`handle()` 会按配置的间隔发送 `?` 命令。

```mermaid
sequenceDiagram
    participant Tick as 每个主机循环节拍都执行 handle()
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode 实时普通优先级

    Tick->>Handler: handle()
    Handler->>Handler: 若尚未执行则调用 sendStartupCommands()
    Handler->>HAL: millis()
    HAL-->>Handler: now
    Handler->>Handler: now - last_ping >= polling_interval?
    alt 间隔已到期
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: 已分发
        Handler->>Handler: last_ping = now
    end
```

轮询间隔存储在 NVS（`esp3d_polling_interval`）中，并在运行时通过 `updateReportingInterval()` 更新。实时 `?` 命令使用**普通**优先级，因此它们遵循发送队列的顺序，不会插到用户 G 代码之前。

---

## 错误与报警代码表

GRBL 1.1 只报告数字代码（`error:N`、`ALARM:N`）。人类可读的文本完全位于手持控制器一侧。

### 错误代码（`grbl_error_text`）

| 代码 | 文本 |
|---|---|
| 1 | 期望的命令字母 |
| 2 | 数字格式错误 |
| 3 | 无效语句 |
| 4 | 值 < 0 |
| 5 | 设置已禁用 |
| 6 | 值 < 3 微秒 |
| 7 | EEPROM 读取失败。使用默认值 |
| 8 | 非空闲状态 |
| 9 | G 代码已锁定 |
| 10 | 未启用回零 |
| 11 | 行溢出 |
| 12 | 步进速率 > 30kHz |
| 13 | 检查门开关 |
| 14 | 超出行长限制 |
| 15 | 超出行程 |
| 16 | 无效的点动命令 |
| 17 | 设置已禁用（激光需要 PWM） |
| 20 | 不支持的命令 |
| 21 | 模态组冲突 |
| 22 | 未定义的进给速率 |
| 23 | 命令值不是整数 |
| 24 | 轴命令冲突 |
| 25 | 字重复 |
| 26 | 没有轴字 |
| 27 | 无效行号 |
| 28 | 缺少值字 |
| 29 | 不支持的坐标系 |
| 30 | G53 无效运动模式 |
| 31 | 不允许轴字 |
| 32 | G2/G3 圆弧需要轴字 |
| 33 | 无效运动目标 |
| 34 | 圆弧半径错误 |
| 35 | G2/G3 圆弧需要偏移字 |
| 36 | 未使用的值字 |
| 37 | G43.1 动态刀具长度偏移轴错误 |
| 38 | 刀具号 > 最大值 |

### 报警代码（`grbl_alarm_text`）

| 代码 | 文本 |
|---|---|
| 1 | 触发硬限位 |
| 2 | 运动目标超出行程 |
| 3 | 运动中复位 |
| 4 | 探针失败（初始状态） |
| 5 | 探针失败（未接触） |
| 6 | 回零失败（复位） |
| 7 | 回零失败（门被打开） |
| 8 | 回零失败（脱开失败） |
| 9 | 回零失败（无限位开关） |

格式错误的响应（`error:` 或 `ALARM:` 之后没有数字代码）会按原始文本存储，而不会静默地映射为代码 0。

---

## 消息历史

该模块为固件状态屏幕维护一个有界的固件消息环形缓冲区（`[MSG:…]`、`error:N`、`ALARM:N`）。

```mermaid
flowchart LR
    MSG["[消息:文本]"] -->|INFO| ADD
    ERR["错误:N"] -->|ERR| ADD
    ALARM["告警:N"] -->|ERR| ADD

    ADD["addMessageToHistory\n锁定 _message_history_mutex\n双端队列 push_back\n若大小 > 30 则弹出队首\n解锁"]

    ADD -->|锁外| NOTIFY["esp3dXValues.set_value\nmessage_history 内容\n通知 LVGL 界面"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\n在锁内复制快照"| ADD
```

- **容量**：30 条消息（满时淘汰最旧的一条）
- **线程安全**：`pthread_mutex_t` 保护该双端队列。`set_value()` 在互斥锁**之外**调用，因为它内部会获取 `ESP3DValues` 的互斥锁——同时持有两者会有死锁风险。
- **消费者 API**：`getMessageHistory()` 返回一个 `std::vector` 快照（在锁内复制），因此调用方永远不会遍历正在变动的双端队列。
- **内存不足（a14）**：字符串构建与双端队列入队操作都包裹在 `try` / `catch (std::bad_alloc)` 中。当 RX 任务发生 OOM 时，该消息被丢弃并保留之前的历史记录（错误日志中包含剩余堆内存和最大可用块），而不是让 `abort()` 重置开发板。

---

## M 代码与解析器状态工具

该模块提供了一些静态辅助函数，供 `grbl_module` 的界面屏幕使用：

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
        M3 = 0x01 主轴正转
        M4 = 0x02 主轴反转
        M5 = 0x04 主轴停止
        M7 = 0x08 雾状冷却
        M8 = 0x10 冷却液全开
        M9 = 0x20 冷却液关闭
    }
```

| 辅助函数 | 用途 |
|---|---|
| `parseMCodes(gc_state)` | 从 `[GC:]` 解析器状态字符串返回活动 M 代码的位掩码 |
| `is_mcode_set(mcodes, mask)` | 测试单个 M 代码位 |
| `extractWCS(parser_state)` | 提取活动的工作坐标系（G54–G59、G28、G30、G92） |
| `extractValue(parser_state, prefix)` | 按前缀字符提取数值（例如 `'F'`、`'S'`、`'T'`） |
| `isRealTimeCommand(cmd)` | 对单字节实时字节返回 true（0x3F、0x21、0x7E、0x18、0x83–0x85、0x90–0x9E、0xA0–0xA1） |

---

## 宏执行

GRBL 固件没有 SD 卡。宏是存储在**手持控制器 SD 卡**上、由 gcode 主机流式传输的文件。

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / 界面
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: 在路径前添加“/sd”
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: 流式传输从脚本队列前端开始
```

将 `executeAsMacro = true` 设置后，数据流会被放到脚本队列的**最前面**，因此它会在任何已排队的任务之前运行。

---

## UI 屏幕路由器

`grbl_module` 在 `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` 中注册了自己的屏幕路由器 `createScreen()`。GRBL 变体的所有屏幕创建都会经过这个函数。屏幕尽可能与其他 CNC 变体共享（参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)）。

```mermaid
flowchart TD
    CS[createScreen 类型] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen GRBL 专用]
    CS --> FILES[files → filesScreen 吊坠式 SD，带 file_scan_task]
    CS --> TOOL[change_tool → changeToolScreen GRBL 专用]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[languages → languagesScreen]
    CS --> BAUD[baudrate → baudrateScreen]
    CS --> CONN[connection_status → connectionStatusScreen]
    CS --> POLL[polling → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan 取决于构建标志]
```

### GRBL 专用屏幕

| 屏幕 | 文件 | 与同级模块的主要区别 |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | 使用 `file_scan_task` + `dirent` 扫描**手持控制器 SD 卡**；无固件文件列表 |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | 读取由 `[PRB:]` 解析器设置的 `probe_status` 值 |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | 通过忽略或探测序列换刀；无固件侧刀具表 |

---

## 与同级目标的关键区别

| 特性 | cnc_grbl（本模块） | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| 状态上报 | 按间隔轮询 `?` | 自动上报（无需轮询） | 按间隔轮询 `?` |
| SD 卡文件 | 仅手持控制器 SD | 固件 SD（FluidNC Web 文件系统） | 固件 SD（grblHAL） |
| 回零 | 仅通过 `$22` 使用全轴 `$H` | 可按轴配置 | 可按轴配置 |
| 错误格式 | `error:N` 数字 | `error:N` 相同 | `error:N` 相同 |
| 报警格式 | `ALARM:N` 数字 | `[MSG:ERR …]` 富格式 | `ALARM:N` 相同 |
| 解析器状态查询 | `$G` 返回 `[GC:…]` | `$G` 返回 `[GC:…]` | `$G` 返回 `[GC:…]` |
| RX 缓冲区容量 | 默认 128 B，由 `[OPT:]` 细化 | 更大的 WebSocket 帧 | 可配置 |
| 启动初始化命令 | 通过 `getInitCommand()` 发送 `$I` | `$I` | `$I` |
| 多行报告 | 未使用 | 未使用 | 用于部分响应 |
| 宏执行 | 从手持控制器 SD 流式传输 | 向固件 SD 运行命令 | 向固件 SD 运行命令 |

---

## 发布的可观察值

本模块在每个状态解析周期都会写入 `ESP3DValues`。完整的可观察存储区参考请参见 [values.md](values.md)。

| ESP3DValuesIndex | 设置者 | 触发条件 |
|---|---|---|
| `firmware_status` | `processStatus`、`processCommand` | 来自状态报告、错误、报警的状态 |
| `server_status` | `processStatus`、横幅、`$I` 回复 | 有效状态、`Grbl ` 横幅或 `$I` 回复 |
| `connection_status` | `processStatus`、横幅、`$I` 回复 | 串口 / UART Ext 传输已确认 |
| `report_unit` | `processCommand` | `$$` 转储中的 `$13=`（`0` mm，`1` inch） |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | 状态中的 `\|MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` 或推导得出 |
| `wco_x/y/z/a/b/c` | `processStatus` | 消息中存在 `\|WCO:` 时 |
| `axis_count` | `processStatus` | 在位置中检测到的最大轴数 |
| `feed_rate` | `processStatus` | `\|FS:` 或 `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` 或 `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` 字段 0 |
| `rapid_override` | `processStatus` | `\|Ov:` 字段 1 |
| `spindle_override` | `processStatus` | `\|Ov:` 字段 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` 字段 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` 字段 1 |
| `pin_states` | `processStatus` | `\|Pn:`；当该字段缺失时清除一次（所有引脚已释放） |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` 或 `Grbl ` 横幅 |
| `target_fw_info` | `processCommand` | `[VER:]` 或 `Grbl ` 横幅 |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | `[GC:]` 中的 G20/G21 |
| `homing_cycle_x/y/z` | `processCommand` | `$22=` 设置 |
| `homing_single_x/y/z` | `processCommand` | 对 GRBL 而言 `$22=` 始终为 `"0"` |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` 或 `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | 任何 INFO/ERR 消息 |
| `status_bar_label` | `forwardToScreen` | `M117` 命令 |

---

## 相关文档

- [cnc_fluidnc.md](cnc_fluidnc.md) — FluidNC 固件集成（同级目标）
- [cnc_grblhal.md](cnc_grblhal.md) — grblHAL 固件集成（同级目标）
- [gcode_host.md](gcode_host.md) — 流式传输管道与流控架构
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — 三闸门流控实现
- [values.md](values.md) — `ESP3DValues` 可观察存储区
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 传输生命周期与连接状态模型
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — GCode 主机核心与 CNC 流程划分
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — 流式传输状态机详解
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — UI 屏幕系统概述
