---
title: "cnc_grblhal 模块"
---

# cnc_grblhal 模块

## 简介

`cnc_grblhal` 模块是 CNC 固件集成层中针对 grblHAL 的具体实现。它与 [grblHAL](https://github.com/grblHAL) 控制器提供完整的双向通信：解析其状态报告和方括号响应、管理多阶段启动流程、实现基于 MPG 令牌的访问控制状态机，并更新可观测值系统，使界面能够实时响应。

这是项目中三个 CNC 固件目标之一（`cnc_grbl`、`cnc_fluidnc` 和 **`cnc_grblhal`**）。三者在 `none_target` 桩中声明相同的抽象接口，并被 [GCode 主机](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) 流式引擎和 `grblhal_module` 界面屏幕以完全相同的方式调用。

---

## 架构概述

```mermaid
graph TD
    subgraph "传输层"
        SERIAL[串口 / USB-串口]
        BT[蓝牙 SPP / BLE]
        TCP[套接字客户端]
        WS[WebSocket 客户端]
    end

    subgraph "核心平台"
        CMD[ESP3DCommands\ndispatch / canSendData]
        VALUES[ESP3DValues\n可观察状态]
        SETTINGS[ESP3DSettings\nNVS 配置]
        GCODE_HOST[GCode 主机服务\n流式传输引擎]
    end

    subgraph "cnc_grblhal 模块"
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[MPG 状态机\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[启动序列\n阶段 0-9]
        PARSER[协议解析器\nprocessStatus / processCommand\ngetType]
        HOMING[回零查询\n$22 / $44-$49]
        HISTORY[消息历史\n由 pthread 互斥锁保护的 deque]
    end

    subgraph "grblHAL 界面"
        STATUS_SCR[状态界面]
        JOG_SCR[点动界面]
        FILES_SCR[文件界面]
        PROBE_SCR[探测界面]
        TOOL_SCR[换刀界面]
        FW_STATUS[固件状态界面]
    end

    SERIAL & BT & TCP & WS -->|原始字节| CMD
    CMD -->|传入数据| HANDLER
    HANDLER -->|分类数据| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|订阅| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|分发消息| CMD
    CMD -->|传出数据| SERIAL & BT & TCP & WS
    SETTINGS -->|轮询间隔\nMPG 启用标志| HANDLER
    GCODE_HOST -->|sendGcode 调用| HANDLER
    HANDLER -->|流控指标| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## 模块结构

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

该模块只暴露一个全局单例：

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## 关键概念

### 1. grblHAL 协议

grblHAL 在经典 GRBL 文本协议的基础上扩展了额外的响应标记、实时命令字节和方括号信息块。

#### 状态报告

以 `<State|field1:val1|field2:val2|...>` 的形式发出 —— 由 `?`（轮询）触发，或在启用自动报告（`$481`）时自动发出。

| 字段 | 示例 | 说明 |
|-------|---------|-------------|
| State | `<Idle` | 机器状态：Idle、Run、Hold、Jog、Alarm 等 |
| `MPos:` | `MPos:0.000,0.000,0.000` | 机器位置（最多 6 个轴） |
| `WPos:` | `WPos:0.000,0.000,0.000` | 工件位置（最多 6 个轴） |
| `WCO:` | `WCO:0.000,0.000,0.000` | 工件坐标系偏移 |
| `FS:` | `FS:500,0` | 进给速度和主轴转速 |
| `Ov:` | `Ov:100,100,100` | 进给 / 快速 / 主轴倍率（%） |
| `Pn:` | `Pn:XY` | 活动输入引脚 |
| `A:` | `A:FM` | 附件状态 |
| `Bf:` | `Bf:35,1024` | 缓冲区：规划器可用块数、RX 可用字节数 |
| `SD:` | `SD:50.5,file.nc` | SD 任务进度和文件名 |
| `Ln:` | `Ln:1500` | 当前执行的行号 |
| `H:` | `H:1,7` | 回零状态和轴位掩码 |
| `TLR:` | `TLR:0` | 刀具长度参考已设置标志 |
| `MPG:` | `MPG:1` | MPG 令牌状态（grblHAL 特有） |
| `AR:` | `AR:200` | 自动报告间隔（毫秒） |

#### 方括号响应

| 模式 | 说明 |
|---------|-------------|
| `[VER:...]` | 来自 `$I` 的固件版本 |
| `[OPT:flags,blocks,bytes]` | 来自 `$I` 的构建选项和缓冲区大小 |
| `[AXS:N:names]` | 来自 `$I` 的轴数量和名称字符串 |
| `[BOARD:...]` | 来自 `$I` 的开发板名称 |
| `[NEWOPT:...]` | 扩展选项 —— 解析 `MPG` 和 `SD` 标签 |
| `[GC:...]` | 来自 `$G` 的解析器状态 |
| `[PRB:...]` | 探测结果 |
| `[FILE:...]` | 来自 `$F` 平面列表的 SD 文件条目 |
| `[MSG:ERR:...]` | 固件错误消息 |
| `[MSG:INFO:...]` | 固件信息消息 |
| `[MSG:Pgm End]` | 程序结束通知 |
| `[MSG:Homed...]` | 回零完成通知 |

#### 错误和报警代码

grblHAL 使用数字代码：`error:N`（代码 1–88、253）和 `ALARM:N`（代码 1–21）。该模块维护内部查找表（`grblhal_error_text` / `grblhal_alarm_text`），并同时格式化出紧凑状态（例如 `"ERROR:3"`）和供 UI 显示的可读描述。

---

### 2. 实时命令常量

所有单字节实时命令都在头文件中定义为字符串常量。它们绕过流控，从不需要换行符或 `ok` 确认。

#### 标准 GRBL 实时命令

| 常量 | 字节 | 用途 |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F`（`?`） | 轮询状态报告 |
| `GRBL_RT_FEED_HOLD` | `0x21`（`!`） | 进给保持 |
| `GRBL_RT_CYCLE_START` | `0x7E`（`~`） | 循环启动 / 继续 |
| `GRBL_RT_SOFT_RESET` | `0x18` | Ctrl-X 软复位 |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | 安全门切换 |
| `GRBL_RT_JOG_CANCEL` | `0x85` | 点动取消 |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | 进给 / 主轴倍率 |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | 泛流冷却切换 |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | 雾状冷却切换 |

#### grblHAL 特有的实时命令

| 常量 | 字节 | 用途 |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | 完整状态报告，包含 `\|MPG:` 和 `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | 切换 MPG 令牌（**切换 —— 而非查询**） |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | 切换自动报告（**切换 —— 而非查询**） |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | 确认换刀（M6 流程）—— 由 `processStatus()` 在进入 Tool 状态时自动发送，仅在手持控制器可以发送时（MPG ACTIVE 或 MPG 已禁用） |

> ⚠️ **切换语义**：`0x8B` 和 `0x8C` 是切换命令，而不是置位/清除命令。该模块在发送其中任一命令之前，会先通过 `0x87` 读取当前状态，以避免意外反转控制器已配置的状态。

---

### 3. MPG 状态机

grblHAL 支持 MPG（手动脉冲发生器）模式，多个发送方共享串口总线。只有持有**令牌**（`|MPG:1`）的发送方才能发送普通（非实时）命令。该模块实现了一个四状态机来协商并维持令牌。

#### 状态

| 状态 | `server_status` 值 | 含义 |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | 无传输连接 |
| `UNKNOWN` | `"T"` | 传输已连接；MPG 令牌状态尚未确定 |
| `PASSIVE` | `"R"` | 令牌被其他发送方持有；正在获取 |
| `ACTIVE` | `"C"` | 令牌由该手持控制器持有；完全控制 |

> 对于非 MPG 传输方式（Socket Client、WebSocket、BT BLE），令牌获取被抑制 —— 手持控制器被视为唯一发送方，并直接进入 `ACTIVE`。

#### 状态转换

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : 传输层已连接\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : 收到 MPG:1（其他发送方持有令牌）\n或收到 MPG:0（存在 MPG 模式）
    UNKNOWN --> ACTIVE : 处于 UNKNOWN 时无 MPG 字段\n（无 MPG 模式 / 唯一发送方）
    UNKNOWN --> DISCONNECTED : 2000ms 超时无响应

    PASSIVE --> ACTIVE : 发送 0x8B 后收到 MPG:1\n（获得令牌）
    PASSIVE --> UNKNOWN : 无响应看门狗\nmax(300ms, 3 倍上报间隔)

    ACTIVE --> PASSIVE : 收到 MPG:0\n（丢失令牌）
    ACTIVE --> UNKNOWN : 无响应看门狗\nmax(300ms, 3 倍上报间隔)
```

#### 令牌获取（PASSIVE 状态）

在 `PASSIVE` 状态下，`_tickMpgStateMachine()` 每 **300 ms** 发送一次 `0x8B`，直到在收到的状态报告中观察到 `|MPG:1`。如果在 `max(300 ms, 3 × reporting interval)` 时间内未收到响应，看门狗会重置为 `UNKNOWN`（a14：当报告间隔为 500 ms 或更长时，固定的 300 ms 会在两次 `<…>` 报告之间触发，并循环重新执行启动序列，每个周期都重发 `$I`；`esp3d_polling_interval_ms` 由 `updateReportingInterval()` 保持为最新值）。收到的每一行都算作响应：`processCommand()` 会为任意一行刷新 `_mpg_last_response`，而不仅仅是 `<…>` 报告（2026-12-02：排在约 20 行 `$I` 回复之后的报告导致看门狗在每次连接时都触发，循环重新执行启动序列——状态卡在“connecting”）。在 `ACTIVE` 状态下，当已有一半看门狗延时未收到任何行时，`_tickMpgStateMachine()` 会发送一个保活 `?`（`sendPingCommand()`，由 `_mpg_ping_ts` 限流），因此只有当控制器对直接查询也不应答时，看门狗才会触发——这在自动报告关闭（`$481=0`）或回零过程中是必需的。

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87（完整状态报告）
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: 已进入 PASSIVE，获取定时器复位

    loop 每 300ms 一次，直到 MPG:1
        Pendant->>grblHAL: 0x8B（切换 MPG 令牌）
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: 已进入 ACTIVE
    end
```

#### 普通命令门控

所有普通（非实时）命令都会经过 `canSendNormalCommand()`：

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

安全命令（`?`、`0x18`、`!`、`~`、`0x85`）始终绕过该门控，不受 MPG 状态影响。

**MPG 状态通知：**当处于 `ACTIVE` 且持有令牌时（最后一次 `|MPG:` = `1`），`_tickMpgStateMachine()` 每隔 `GRBLHAL_MPG_NOTIFY_INTERVAL_MS`（5 秒）发送一次 `0x87`，回零期间除外。grblHAL 会向所有连接广播状态报告，因此在 `MPG:1` 期间无法查询的主流客户端（ESP3D、WebUI）也能看到 `|MPG:1`。参见 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5。

**用户输入时的接管：**该处理器是活动管理器的非 UI 订阅者（`_onActivityEvent()`，在 `begin()` 中注册）。用户输入（而非连接状态变化）会设置 `_user_activity`；随后 `_tickMpgStateMachine()` 会收回已交还的令牌（`takeMpgToken()`），或在令牌被持有时重新开始空闲释放延时。`releaseMpgToken()` 会丢弃待处理的输入（即交出按钮的按下事件本身）。当未持有令牌时，状态文本为 "Read-only, stop OK"（标签 96）：实时命令仍然可用。

---

### 4. 多阶段启动序列

每建立一个新的传输连接时，处理器都会执行一次分阶段启动，以识别控制器、配置自动报告并查询回零设置。该序列对串口（打开端口时无欢迎信息）和 TCP/BT（连接时有欢迎信息）两种传输方式都能良好适应。

```mermaid
flowchart TD
    START([新建传输连接]) --> P0

    P0{阶段 0\n检测传输类型}
    P0 -->|串口/USB 串口/USB CDC| P0S[设置状态 C\n发送 0x87 → 阶段 7]
    P0 -->|TCP/BT + MPG 关闭| P0N[发送 0x87 → 阶段 7]
    P0 -->|TCP/BT + MPG 开启| P0M[进入 UNKNOWN\n监听 400ms → 阶段 1]

    P0M --> P1{阶段 1\n400ms 已过去？}
    P1 -->|状态已确定为 PASSIVE/ACTIVE| P8
    P1 -->|仍为 UNKNOWN| P1S[发送 0x87 → 阶段 2]

    P1S --> P2{阶段 2\n等待 MPG 状态稳定}
    P2 -->|已稳定| P8

    P7{阶段 7\n等待 AR 字段\n或 500ms 超时}
    P0S & P0N --> P7
    P7 --> P3

    P8{阶段 8 - MPG 开启\n等待 ACTIVE 状态}
    P8 -->|尚未 ACTIVE| P8
    P8 -->|ACTIVE，AR 未知| P7
    P8 -->|ACTIVE，AR 已知| P3

    P3[阶段 3\n发送 $I] --> P4{阶段 4\n等待 AXS: 响应}
    P4 --> P5{阶段 5\n轴数 ≤ 3？}
    P5 -->|是 - 跳过 $376| P9
    P5 -->|否 - 发送 $376| P6{阶段 6\n等待 $376 响应}
    P6 --> P9
    P9[阶段 9\n发送 $G + $13\n标记启动完成\nupdateReportingInterval]
    P9 --> DONE([启动完成])
```

#### 阶段摘要

| 阶段 | 动作 | 完成信号 |
|-------|--------|-------------------|
| 0 | 检测传输方式；发送 `0x87` 或进入 MPG 监听窗口 | 立即 |
| 1 | （MPG）等待 400 ms 监听窗口 | `_mpg_state_ts` 已过期 |
| 2 | （MPG）等待 `0x87` 之后 MPG 状态稳定 | `_mpg_state != UNKNOWN` |
| 7 | 等待完整状态报告中的 `\|AR:` 字段 | `_ar_status_known` 或 500 ms 超时 |
| 8 | （MPG）等待 `ACTIVE` 状态后再进行令牌门控查询 | `_mpg_state == ACTIVE` |
| 3 | 发送 `$I` | 立即 |
| 4 | 等待 `[AXS:]` 响应 | `_fw_info_received` |
| 5 | 若轴数 >3 则发送 `$376`（轴模式），否则跳过 | 立即 |
| 6 | 等待 `$376` 响应 | `_axis_mode_received` |
| 9 | 发送 `$G` 和 `$13`（报告单位）；标记启动完成；配置 `$481` | 立即 |

**a14 变更：**

- `handle()` 会先应用待处理的控制器会话重置（`gcodeHostService.consumeControllerSessionReset()`），然后才把本次 tick 的任何启动命令入队，因此清除操作绝不会丢弃重放的序列。欢迎消息（新的控制器会话：控制器已丢弃其缓冲区）会在启动重放之前调用 `gcodeHostService.requestControllerSessionReset()`；参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的 "Lost Lines, Input Overflow and Resets"。
- USB CDC 设备传输（`usb_cdc_device`）按串口 / USB 串口的方式处理：grblHAL 已在运行，打开端口时不会出现欢迎消息。
- `$13`（`$13=` 回复 → `report_unit`，`0` mm / `1` inch）给出状态报告中位置的单位，与 G20/G21 无关。发出的 G 代码不会被解析：UI 在其自身的模态命令之后以及点动屏幕打开时会重新发送 `$G`。

---

### 5. 自动上报配置

grblHAL 可以按固定间隔（`$481`，单位 ms）自动发出状态报告，无需显式的 `?` 轮询。该模块通过 `updateReportingInterval()` 读取和写入此设置。

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: 阶段 7：发送 0x87 以获取 AR 状态
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: 阶段 9 完成 - 配置上报
    Handler->>grblHAL: $481=200
    Note over Handler: AR 已处于激活状态 → 跳过 0x8C 切换

    alt AR 之前为关闭状态
        Handler->>grblHAL: 0x8C（启用切换）
        Note over Handler: _auto_reporting_active = true
    end
```

> 如果轮询间隔 NVS 设置为 `0`，模块不会改动 `$481` 或 `0x8C` —— 控制器自身的 NVS 配置才是权威来源。

当报告中缺少 `|Bf:` 时，模块会发送一次 `$10=2`（原为 `$10=3`；仅一次，控制器复位后可再次允许）：WPos 加缓冲区。上报的数值四舍五入到 3 位小数，因此以 MPos − WCO 计算出的 WPos 可能有 0.001 的偏差（例如在 `G92 X0` 之后立即如此）；工作位置是精确上报的，而 MPos 是计算得出的（WPos + WCO）。实际发送的值为 `$10=4098` = 2 + 位 12（4096，“回零时上报”）。

回零时上报：回零查询序列以一个 `$10` 查询结束；如果回复中位 12（`GRBLHAL_REPORT_WHEN_HOMING_BIT`）为清除状态，模块会写入 `$10=V|4096`（保留其他位）。若没有该位，grblHAL 在进入 `Home` 时会发送一次强制报告，此后在周期结束前既不响应 `?`，也不进行自动上报。回零超时设置（`esp3d_homing_timeout`）仍然是必需的：`$H` 本身只在周期结束时才被应答，并且当 `$10` 写入被拒绝时，它是回退方案。

---

### 6. 命令流水线（`sendGcode`）

`sendGcode()` 是所有对外数据的唯一入口。它执行 MPG 令牌门控，构造一个 `ESP3DMessage`，并通过 `ESP3DCommands` 将其分发出去。

```mermaid
flowchart LR
    CALLER([调用方]) --> SG[sendGcode]

    SG -->|实时 cmdType| BYPASS[绕过 MPG 门控]
    SG -->|普通 cmdType| GATE{canSendNormalCommand?}
    GATE -->|否| BLOCK([已阻止 - 返回 false])
    GATE -->|是| BYPASS

    BYPASS --> NEWLINE{需要换行符吗？}
    NEWLINE -->|是 - 使用栈缓冲区| BUF[复制到 256 字节\n栈缓冲区 + 换行符]
    NEWLINE -->|否| DIRECT[直接使用数据]

    BUF & DIRECT --> MSG[创建 ESP3DMessage\n设置优先级、request_id]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([活动传输])
```

**缓冲区约束**：栈缓冲区固定为 256 字节（`kSendBufferSize`）。超过 254 字节载荷的命令会被拒绝——这一上限远高于任何实际的手持控制器命令长度。

---

### 7. 传入数据分类（`getType`）

从 grblHAL 接收的每一行在路由之前都会先进行分类：

```mermaid
flowchart TD
    DATA([传入的行]) --> EMPTY{空 / 空白？}
    EMPTY -->|是| T_EMPTY[空行]
    EMPTY -->|否| STATUS{以 < 开头、以 > 结尾？}
    STATUS -->|是| T_RESPONSE[响应]
    STATUS -->|否| ACK{锚定的 'ok'？}
    ACK -->|是| T_ACK[确认]
    ACK -->|否| COMMENT{"; # 或 ( 前缀？"}
    COMMENT -->|是| T_COMMENT[注释]
    COMMENT -->|否| GCODE{M/G/T + 数字序列？}
    GCODE -->|紧急匹配| T_EMERGENCY[紧急命令]
    GCODE -->|正常| T_GCODE[G 代码]
    GCODE -->|否| DOLLAR{$ 前缀？}
    DOLLAR -->|是| T_ESP[ESP 命令]
    DOLLAR -->|否| RT{单字节实时命令？}
    RT -->|是| T_GCODE2[G 代码]
    RT -->|否| ERROR{带有 error: 或 ALARM: 前缀？}
    ERROR -->|是| T_ERROR[错误]
    ERROR -->|否| BRACKETED{已知的方括号标记？}
    BRACKETED -->|是| T_RESPONSE2[响应]
    BRACKETED -->|否| T_UNKNOWN[未知]
```

> **`ok` 锚定**：该检查要求 `ok` 位于位置 0，其后紧跟空白字符或空字符。若使用子串匹配，就会把包含 "ok" 的文件名错误地识别为确认信号，从而破坏流式传输的流控配额。

---

### 8. 位置数据处理

状态报告可能以任意组合携带 `MPos`、`WPos` 和 `WCO`。该模块会推导出缺失的部分，并将全部三项分发给 `ESP3DValues`。

```mermaid
flowchart TD
    STATUS([状态报告]) --> PARSE[解析 MPos / WPos / WCO\n每项最多 6 个轴]
    PARSE --> LOAD[若报告中缺少 WCO\n则从 values 中加载已存储的 WCO]
    LOAD --> DERIVE{位置缺失？}
    DERIVE -->|WPos 缺失| CALC_W[WPos = MPos 减去 WCO\n按最小轴数截断]
    DERIVE -->|MPos 缺失| CALC_M[MPos = WPos 加上 WCO\n按最小轴数截断]
    DERIVE -->|两者均存在| SKIP[无需推导]
    CALC_W & CALC_M & SKIP --> DISPATCH[分发至 ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[更新 axis_count\n安排归零查询]
```

位置和 WCO 保持固件报告的精度（a14）：毫米下 3 位小数，英寸下 4 位小数（`report_unit` = `1`）。`|Pn:` 仅在引脚处于激活状态时才报告；若没有它，`pin_states` 会被清空一次，因此界面会丢弃过时的引脚。

---

### 9. 归零查询

在首次揭示轴数的状态报告之后，模块会安排一次一次性的归零设置顺序查询：

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\nArm 错误:3 忽略窗口 = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop 对轴 0 到 N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\n将 homing_cycle_* / homing_single_* 发布到 ESP3DValues
```

`_computeHomingValues()` 推导出各轴的可观测量：
- **`homing_cycle_X`** = 若该轴对应的位出现在任一 `$44–$49` 位掩码中，且 `$22` 的位 0 已置位，则为 `"1"`  
- **`homing_single_X`** = 若 `homing_cycle_X` 为真，且 `$22` 的位 1 已置位，则为 `"1"`

---

### 10. SD 文件列表（`$F`）

grblHAL 的 `$F` / `$F+` 生成一个**扁平列表**，并以普通的 `ok` 结束（没有像 FluidNC 那样的 `[/sd/]` 结束标记）。模块在分发时置起一个标志，并拦截结束的 `ok`，向文件屏幕发送一个合成的哨兵值。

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

转发时会去掉挂载点前缀：`/sd/dir/x` → `dir/x`，`/dir/x` → `dir/x`。

---

### 11. 消息历史

grblHAL 的错误与信息消息会被累积在一个有界的 `std::deque<FirmwareMessage>` 中（最多 30 条）。访问由 `_message_history_mutex` 保护，因为 RX 任务（写入方）与 LVGL 固件状态屏幕（读取方）会并发运行。

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` 返回在互斥锁下取得的**快照副本**——实时的 deque 绝不会暴露给可能跨 LVGL 帧持有它的调用方。

**内存不足（a14）**：字符串构建与 deque 的 push 操作被包裹在 `try` / `catch (std::bad_alloc)` 中；在 RX 任务中发生 OOM 时，该消息会被丢弃并保留先前的历史记录，而不是由 `abort()` 复位开发板。

### 12. 恢复前复位与目标设置（a14）

- `requestResetBeforeResume()`（探测与换刀 STOP）会武装与 FluidNC 和 grbl 目标共享的状态机：处于武装状态时，通过 `sendGcode()` 发送的循环启动 `~` 会变成 `gcodeHostService.resetAll()` + 软复位 `0x18`。除 HOLD（或 `!` 之后的 RUN）之外的任何状态，包括 TOOL，都会清除它。参见 [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)。
- `sendGcode()` 会根据它所识别的命令类型设置 `msg->realtime`。
- `$F` 文件条目与 `[FILE_LIST_END]` 标记通过 `set_value_wait()` 发布。
- 新的目标设置（键与默认值与 FluidNC 相同，参见 [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)）：`esp3d_jog_show_all_axes`、`esp3d_jog_position_unit`、`esp3d_<axis>_probe_params`、带 `mm;…;in;…` 分段的 jog 列表、`esp3d_jog_wheel_sensitivity`（编码器构建）。

---

## 类参考

### `ESP3DGCodeHandlerService`

**文件**：`main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**全局实例**：`esp3dGcodeHandler`

#### 生命周期

| 方法 | 描述 |
|--------|-------------|
| `begin()` | 从 NVS 读取 `esp3d_polling_interval` 与 `esp3d_mpg_enabled`；设置 `_started = true` |
| `handle()` | 每个主机任务 tick 调用一次；驱动 `sendStartupCommands()`、`_tickMpgStateMachine()`、`tickHomingQueries()` |
| `end()` | 复位所有状态；清空消息历史；复位 MPG 与归零状态 |

#### 发送命令

| 方法 | 描述 |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | 统一的发送管道，包含 MPG 门控、换行符注入与消息分发 |
| `sendPingCommand()` | 以正常优先级发送 `?` |
| `sendStartupCommands()` | 驱动多阶段启动状态机 |
| `sendHomingQueries(axis_count)` | 武装一次性归零查询序列 |
| `updateReportingInterval(ms)` | 保存到 NVS；发送 `$481=N` 并按条件切换 `0x8C` |
| `runMacroFile(path)` | 通过发送 `$F=<absolute_path>` 运行 SD 宏 |

#### 接收数据处理

| 方法 | 描述 |
|--------|-------------|
| `getType(data)` | 将收到的一行分类为 `ESP3DDataType` |
| `processCommand(data)` | 处理带方括号的响应、错误、报警、设置以及 `ok` |
| `processStatus(data)` | 解析 `<...>` 状态报告；更新所有位置与状态可观察量 |
| `hasAck(command)` | 对非实时命令返回 `true`（它们会产生 `ok`） |
| `hasMultiLineReport(data)` | 始终返回 `false`（grblHAL 使用单行报告） |
| `forwardToScreen(command)` | 将 `M117` 消息路由到 `status_bar_label` 可观察量 |

#### MPG 状态机

| 方法 | 说明 |
|--------|-------------|
| `getMpgState()` | 返回当前的 `MpgState` |
| `isMpgEnabled()` | 返回 NVS 设置 |
| `canSendNormalCommand()` | 当 MPG 已禁用或状态为 `ACTIVE` 时返回 `true` |
| `resetStartupCommandsSent()` | 线程安全：递增代数计数器，以便从任意任务请求启动重置 |

#### 流式传输流控（由 GCode Host 使用）

| 方法 | 返回值 | 说明 |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | 同时在途行的最大值 |
| `getStreamPlannerBlocksFree()` | `uint8_t` | 来自 `\|Bf:` 规划器字段的实时值 |
| `getStreamRxBytesFree()` | `uint16_t` | 来自 `\|Bf:` RX 字节字段的实时值 |
| `getStreamRxBufferSize()` | `1024` | grblHAL 串口 RX 环形缓冲区大小（硬上限） |

#### 消息历史

| 方法 | 说明 |
|--------|-------------|
| `addMessageToHistory(type, content)` | 追加到有界双端队列；通知 `message_history` 可观察对象 |
| `getMessageHistory()` | 在互斥锁保护下返回快照副本 |
| `clearMessageHistory()` | 清空双端队列并通知可观察对象 |
| `getMessageCount()` | 在互斥锁保护下返回当前数量 |

#### 静态工具方法

| 方法 | 说明 |
|--------|-------------|
| `isRealTimeCommand(cmd)` | 对所有单字节实时命令返回 `true`，包括 `0x87`、`0x8B`、`0x8C` |
| `isSafetyCommand(cmd)` | 对 `?`、`0x18`、`!`、`~`、`0x85` 返回 `true` |
| `parseMCodes(gc_state)` | 返回处于活动状态的 M 代码（M3/M4/M5/M7/M8/M9）的位掩码 |
| `extractWCS(parser_state)` | 提取当前工件坐标系（G54–G59、G28、G30、G92） |
| `extractValue(parser_state, prefix)` | 提取带有给定字母前缀的数值 |

---

## 关键枚举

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

## 可观察值更新

以下 `ESP3DValuesIndex` 条目由本模块写入，并由 grblHAL 的 UI 屏幕消费：

| 可观察值 | 来源 | 说明 |
|-----------|--------|-------------|
| `server_status` | MPG 状态机、欢迎信息 | 连接状态：`"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`、错误、报警 | 控制器状态或 `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | 错误、报警 | 人类可读的错误/报警文本 |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | 机械位置（最多 6 个轴） |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | 工件位置（最多 6 个轴） |
| `wco_x/y/z/a/b/c` | `processStatus` | 工作坐标偏移 |
| `axis_count` | `processStatus`、`[AXS:]` | 检测到的轴数 |
| `axis_names` | `$I` 的 `[AXS:N:names]`（最多 6 个字母） | 例如 `"XYZABC"`、`"XYZU"`。`$376` 是旋转轴位域，保留在处理器（`isRotaryAxis()`）中，不是可观察值 |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | 当前进给速度 |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | 当前主轴转速 |
| `feed_override` | `processStatus` `\|Ov:` | 进给倍率 % |
| `rapid_override` | `processStatus` `\|Ov:` | 快速移动倍率 % |
| `spindle_override` | `processStatus` `\|Ov:` | 主轴倍率 % |
| `pin_states` | `processStatus` `\|Pn:` | 有效输入引脚字符串 |
| `accessory_states` | `processStatus` `\|A:` | 附件状态字符串 |
| `homed_state` | `processStatus` `\|H:` | 已回原点状态与轴位掩码 |
| `tool_length_ref` | `processStatus` `\|TLR:` | 刀具长度参考标志 |
| `buffer_blocks` | `processStatus` `\|Bf:` | 规划器空闲块数 |
| `buffer_bytes` | `processStatus` `\|Bf:` | 空闲接收字节数 |
| `planner_blocks` | `processCommand` `[OPT:]` | 规划器缓冲区总大小 |
| `job_progress` | `processStatus` `\|SD:` | SD 作业进度 % |
| `job_filename` | `processStatus` `\|SD:` | SD 作业文件名 |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | 当前执行行号 |
| `fw_version` | `processCommand` `[VER:]` | 固件版本字符串 |
| `target_fw_info` | `processCommand` `[VER:]` | 与 `fw_version` 相同 |
| `board_name` | `processCommand` `[BOARD:]` | 开发板名称字符串 |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | 存在 SD 卡时为 `"1"` |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | MPG 模式可用时为 `"1"` |
| `parser_state` | `processCommand` `[GC:]` | 完整解析器状态字符串 |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = 毫米（G21），`"1"` = 英寸（G20） |
| `probe_status` | `processCommand` `[PRB:]` | 探测结果数据 |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | SD 列表条目或 `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | 最近一条消息内容 |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | 该轴可回原点时为 `"1"` |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | 启用单轴回原点时为 `"1"` |
| `status_bar_label` | `forwardToScreen`（M117） | 屏幕状态栏文本 |

---

## 配置（NVS 设置）

| 设置索引 | 类型 | 说明 |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | 自动上报间隔（毫秒）；`0` = 不改动控制器配置 |
| `esp3d_mpg_enabled` | `byte` | `0` = 禁用 MPG；非零 = MPG 状态机激活 |

---

## 与其他 CNC 目标的比较

| 功能 | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| MPG 令牌机 | 否 | 否 | 是（4 个状态，`0x8B`） |
| 自动上报（`$481`） | 否 | 否 | 是（`$481` + `0x8C`） |
| 扩展实时 | 否 | 否 | 是（`0x87`、`0x8B`、`0x8C`、`0xA3`） |
| SD 列表协议 | POSIX 扫描（手持控制器侧） | 带 `[/sd/]` 结束标记的 `$F` | `$F` 平面列表，普通 `ok` 结束 |
| 轴模式查询（`$376`） | 否 | 否 | 是（ABC 与 UVW 对比） |
| 轴信息（`[AXS:]`） | 否 | 否 | 是 |
| 扩展选项（`[NEWOPT:]`） | 否 | 否 | 是 |
| 错误码 | 1–38 | 1–38 | 1–88、253 |
| 报警码 | 1–9 | 1–9 | 1–21 |
| 回原点设置查询 | 否 | 否 | 是（`$22`、`$44`–`$49`） |
| 欢迎信息检测 | `"Grbl"` 前缀 | `"Grbl"` 前缀 | `"Grbl"` 前缀 |
| 启动阶段 | 简单 | 简单 | 10 阶段序列 |

---

## 线程安全

| 资源 | 保护方式 | 访问方 |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | 接收任务（写方）、LVGL 屏幕（读方） |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | 任意任务（写方）、主机任务（读方） |
| 所有其他状态 | 仅主机任务（单写方） | `handle()` 由单个任务调用 |

启动重置采用**代计数模式**：调用方通过 `resetStartupCommandsSent()` 从任意任务递增该原子计数器；主机任务在 `sendStartupCommands()` 开头将 `_startup_reset_generation` 与 `_startup_reset_applied` 比较，并在各阶段之间应用重置——阶段机永远不会观察到半重置状态。

---

## 内存限制

遵循项目的 [ESP32 内存限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)：

- 所有发送缓冲区使用固定大小的栈数组（`kSendBufferSize = 256`）
- 热路径中不使用 VLA 或无界的 `std::string`
- `_message_history` 上限为 `MAX_FIRMWARE_MESSAGE_HISTORY = 30` 条
- `getMessageHistory()` 返回快照副本——实时 deque 不会暴露给可能跨 LVGL 帧持有它的调用方

---

## 相关文档

| 文档 | 说明 |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 核心 GCode 主机架构——`sendGcode()` 与流控指标如何被消费 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 流式传输状态机、流控、调度器 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输生命周期与 `server_status` 状态机 |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | `sendGcode()` 使用的消息优先级系统 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | UI 屏幕系统——grblHAL 屏幕如何订阅可观察值 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 功能 × SKU 矩阵，包含 grblHAL 目标 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性与资源限制 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆、碎片与分配规则 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | 日志宏与调试工作流 |
