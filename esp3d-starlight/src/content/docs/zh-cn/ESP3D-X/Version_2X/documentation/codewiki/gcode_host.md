---
title: "GCode Host 模块"
---

# GCode Host 模块

`gcode_host` 模块是手持控制器固件的**中央 CNC 命令调度器**。每一条对外发出的 G-code 或 ESP 命令——无论是交互式输入的、由宏触发的，还是从文件流式读取的——都要经过该模块进行排序、节拍控制和确认。它负责执行流控、将并发的命令来源串行化，并管理流式传输任务的完整生命周期。

---

## 相关文档

| 文档 | 主题 |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 核心层与领域层流程划分、CMake 组织方式、测试范围 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 状态机细节、暂停/恢复/中止语义、流控闸门 |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 普通消息与高优先级消息的路由 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输层生命周期、连接状态 |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | ESP3DClient 基类、消息系统 |

---

## 1. 模块用途与位置

`gcode_host` 模块位于所有命令生产者（界面屏幕、宏、HTTP/WebSocket 处理器、命令子系统）与唯一的活动输出传输通道（串口、USB-Serial、蓝牙 SPP/BLE、Socket 或 WebSocket）之间。它是**对外 CNC 通道的唯一所有者**。

```mermaid
graph TB
    subgraph Producers
        UI[UI 界面<br/>点动 / 状态 / 宏]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>处理程序]
        MACRO[宏管理器<br/>SD / Flash 脚本]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["输出传输方式 - 仅一个处于活动状态"]
        SER[串口 UART]
        USB[USB 串口]
        BT[蓝牙 SPP / BLE]
        SOCK[套接字 / WebSocket]
    end

    CNC["CNC 固件<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"分派到 _outputClient"| Transports
    Transports <-->|字节| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|RX 消息| GH
```

---

## 2. 高层架构

该模块被划分为**与目标无关的核心**和**按固件家族划分的流程实现**。这一划分在编译期由 CMake 固定 —— 不存在运行时多态。

```mermaid
graph LR
    subgraph Core["核心 - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>队列 · 状态机 · 文件 I/O<br/>超时 · 清除 · ESP700 API"]
        XStr["ESP3DXStream<br/>传输编排器"]
    end

    subgraph Flow["流程 - main/target/family/modules/gcode_host/"]
        CNC_F["CNC 流程 - target/cnc/<br/>ok 计数 + 规划器/RX 门控"]
        NONE_F["None 流程 - target/none/<br/>宽松直通"]
        FUT_F["3D 流程 - target/3dprinter/ ⬜<br/>占位实现，待 Marlin"]
    end

    subgraph Handler["处理程序 - main/target/firmware/"]
        FNC[FluidNC 处理程序]
        GBH[grblHAL 处理程序]
        GBL[GRBL 处理程序]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**各层职责：**

| 层 | 路径 | 职责 |
|-------|------|------|
| **核心** | `main/modules/gcode_host/` | 队列、FreeRTOS 任务、文件 I/O、状态机、`_forwardUrgent`、ESP700/701 API |
| **CNC 流程** | `main/target/cnc/modules/gcode_host/` | `ok` 信用额度 + 规划器缓冲区/RX 窗口门控 —— 当前生效 |
| **None 流程** | `main/target/none/modules/gcode_host/` | 面向 `TARGET_FW_NONE` 的宽松直通 |
| **3D 流程 ⬜** | `main/target/3dprinter/modules/gcode_host/` | 占位实现，待 Marlin 校验和流式传输实现后补全 |
| **处理程序** | `main/target/cnc/<fw>/` | 解析状态报告、维护缓冲区缓存、`hasAck()`、`isRealTimeCommand()` |

---

## 3. 源文件映射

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

## 4. 核心数据结构

### `ESP3DGcodeStream`

每个入队项——无论是单条命令、多命令批次还是文件路径——都是一个堆分配的 `ESP3DGcodeStream` 节点：

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| `id` | `uint64_t` | 创建时间戳（毫秒）——同时用作作业时长计算基准 |
| `requestId` | `uint` | 供 `purgeByRequestId()` 使用的来源标记（0 = 未标记，永不清除） |
| `totalSize` | `uint64_t` | 载荷字符串的字节长度或文件大小 |
| `processedSize` | `uint64_t` | 已确认处理的字节数（用于进度上报） |
| `cursorPos` | `uint64_t` | 载荷或文件中的当前读取位置 |
| `type` | `ESP3DGcodeHostStreamType` | 流分类（见下表） |
| `state` | `ESP3DGcodeStreamState` | 当前状态机状态 |
| `auth_type` | `ESP3DAuthenticationLevel` | 从来源处继承的认证上下文 |
| `active` | `bool` | 由流选择设置；非活动流被挂起而不处理 |
| `dataStream` | `char*` | 堆分配的载荷字符串或文件系统路径 |
| `realtime` | `bool` | 实时命令字节（来自 `ESP3DMessage::realtime`）：裸发送，不带 `\n`，不占用流量额度，不等待 ack（a14） |
| `origin` | `ESP3DClientType` | 命令流的来源客户端（文件和内部脚本为 `no_client`）：使本地缓冲区溢出时仅清除该来源（a14） |

`_addStream()` / `_addStreams()` 接收 `realtime` 标志和 `origin`。分配失败（例如在客户端输入洪泛导致堆耗尽时）会丢弃该命令并记录错误日志；若未被捕获，该异常曾会导致宿主任务 `abort()`。

### `ESP3DPurgeCommand`

用于有序清除重载，按顺序发送清除后的命令并在命令之间施加延迟：

| 字段 | 类型 | 说明 |
|-------|------|-------------|
| `cmd` | `const char*` | 清除后以高优先级发送的命令字符串 |
| `delay_ms` | `uint32_t` | 发送该命令后施加的延迟（0 = 无） |

### 流类型（`ESP3DGcodeHostStreamType`）

| 类型 | 来源 | 队列 | 说明 |
|------|--------|-------|-------------|
| `single_command` | UI / API | `_scripts` | 单条 G-code 或 ESP 命令 |
| `multiple_commands` | API | `_scripts` | 以换行/分号分隔的命令批次 |
| `fs_script` | 宏 | `_scripts` | 闪存文件系统文件，立即执行（优先） |
| `sd_script` | 宏 | `_scripts` | SD 卡文件，立即执行（优先） |
| `fs_stream` | ESP700 | `_streams` | 闪存文件作业逐行流式处理 |
| `sd_stream` | ESP700 | `_streams` | SD 卡作业逐行流式处理 |

`*_script` 与 `*_stream` 之间的区分由 `_add_stream()` 中的 `executeFirst` 标志决定：脚本加入优先的 `_scripts` 队列；流加入 `_streams`（主作业）队列。

---

## 5. 双队列系统

该服务维护两个独立的列表，各自受自己的互斥量保护：

```mermaid
graph TB
    subgraph Scripts["_scripts  -  立即 / 优先队列"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  长时间运行的文件作业队列"]
        M1["fs_stream - 作业 1"]
        M2["fs_stream - 作业 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["活动流<br/>_current_stream_ptr"]

    Scripts -->|"优先"| SEL
    Streams -->|"_scripts 为空时的回退"| SEL
    SEL --> ACT
```

**选择规则（每个 `handle()` 周期都会评估）：**

1. 如果 `_scripts` 非空，其队首条目成为活动流。
2. 如果 `_scripts` 为空且 `_streams` 中有条目，则该条目成为活动流。
3. 只有文件流（`fs_stream`、`sd_stream`）可以被传入的脚本**抢占**；命令流会不间断地运行至完成。
4. 文件流只有在 `ready_to_read_cursor` 或 `paused` 状态下才能被抢占。
5. 当所有脚本都已排空，且已暂停的主流的 `_resume_pending` 已置位时，流选择会自动触发作业重启（`start` 状态）。

每个队列独立计算的最大队列深度：**50 个条目**（`ESP3D_MAX_STREAM_SIZE`）；超出部分的添加会被丢弃，并输出带速率限制的日志（最多每 2 秒一次）。

---

## 6. 流状态机

每个 `ESP3DGcodeStream` 都会依次经历以下状态，由 `_handle_stream_states()` 驱动，每个 `handle()` 周期最多推进 **4 步**（可通过 `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` 配置）：

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : 流已加入队列

    start --> ready_to_read_cursor : 文件已打开 / 命令就绪
    start --> error : 打开失败

    ready_to_read_cursor --> read_cursor : 没有待处理的请求
    ready_to_read_cursor --> pause  : 已请求暂停（仅主流）
    ready_to_read_cursor --> abort  : 已请求中止（仅主流）

    read_cursor --> send_gcode_command : 已读取 G-code 行
    read_cursor --> send_esp_command   : 检测到 ESP 命令
    read_cursor --> end                : cursor == totalSize
    read_cursor --> error              : 读取失败

    send_gcode_command --> wait_for_ack         : 需要确认且已达在途上限
    send_gcode_command --> ready_to_read_cursor : 无需确认或有可用额度
    send_gcode_command --> ready_to_read_cursor : 流控门关闭 - 让出 + 保存该行
    send_gcode_command --> error                : 无连接 / 分配失败

    wait_for_ack --> ready_to_read_cursor : 已收到 ok 且信用额度可用
    wait_for_ack --> error                : 超时 10 秒

    send_esp_command --> ready_to_read_cursor : 继续读取
    send_esp_command --> end                  : single_command 完成
    send_esp_command --> error                : 分配失败

    pause --> paused : 暂停脚本已排队或已跳过
    paused --> resume : 已收到恢复通知

    resume --> paused : 恢复脚本已排队，_resume_pending 已设置

    abort --> end : 停止脚本已排队或已跳过

    error --> end : 清理并通知用户

    end --> [*] : 流节点已释放
```

**阻塞状态** —— 当状态机进入以下状态之一时，同一周期内不会再继续链接后续步骤：
`wait_for_ack`、`paused`、`pause`、`error`、`end`、`abort`

---

## 7. 运行时循环（`handle()`）

`handle()` 每 `ESP3D_GCODE_HOST_TASK_TICK_MS` 毫秒（默认 **10 毫秒**）由专用 FreeRTOS 任务（`esp3d_gcode_host_task`，核心 0，优先级 14）调用一次：

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - RX 队列
    participant ST as _handle_stream_states() - 最多 4 步
    participant GH as esp3dGcodeHandler.handle()

    loop 每 10 毫秒
        Task ->> H  : 调用
        H  ->> N  : 检查暂停/恢复/中止的 FreeRTOS 通知（索引 1 / 2 / 3）
        H  ->> S  : 选择活动流（脚本优先于流）
        H  ->> M  : 排空 RX 队列 - 来自固件的 ok / error / status
        H  ->> ST : 推进状态机（最多 4 步，遇到阻塞状态时停止）
        H  ->> GH : 固件处理程序节拍
    end
```

**a14：** `handle()` 首先调用 `consumeControllerSessionReset()`（见 §11b）。每个阶段的 tick 时长会以 debug 级别记录日志（临时插桩，2026-11-01）。

> **为什么 RX 在 states 之前？** 在 `_handle_msgs()` 中收到的 `ok` 会释放 `wait_for_ack`，因此 `ready → read → send` 这条链可以在**同一个 tick** 内完成——这对于通过串口/USB/BT 进行的 GRBL 单行流式传输吞吐量至关重要。

---

## 8. CNC 流控

CNC 流控实现（`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`）在允许发送之前，会让每一行 G 代码都经过四项并发检查的把关：

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"planner blocks > threshold?"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ Bf-bytes 快照?"}
    OK["✅ 可以发送"]
    BLOCK["🚫 让位给 ready_to_read_cursor<br/>（保存该行 - 脚本可运行以刷新 Bf）"]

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

| 门控 | 机制 | 阈值 |
|------|-----------|-----------|
| **ok 额度** | `pending_ok` 计数器（已发送行数减去已收到的 ok 数） | `getStreamMaxInFlight()` — FluidNC / grblHAL 上为 4 |
| **规划器缓冲区** | 来自状态报告缓存的 `|Bf:blocks|` | ≤ 5 个块 → 阻塞 |
| **RX 窗口（硬性）** | 在途线路字节长度的本地环形缓冲区；发送时压入，收到 ok 或错误时弹出 | `getStreamRxBufferSize()` — grblHAL：1024 B，FluidNC：256 B |
| **RX 字节快照** | 状态报告中最后一个 `|Bf:bytes|` 值 | 该行必须能容纳；在收到第一份报告之前门控不生效 |

### 流控 API（每次构建编译一个实现）

| 函数 | 调用时机 |
|----------|-------------|
| `gcodeHostFlowReset()` | 流启动、中止、全部清除、错误 |
| `gcodeHostFlowCanSendLine(len)` | 在 `send_gcode_command` 状态中发送（TX）之前 |
| `gcodeHostFlowOnLineSent(cmd)` | 成功派发之后 — 递增 `pending_ok`，压入 RX 环形缓冲区 |
| `gcodeHostFlowOnAck()` | 收到 RX `ok` 时 — 递减 `pending_ok`，弹出 RX 环形缓冲区 |
| `gcodeHostFlowOnNack()` | 收到 RX `error:N` 时 — 递减 `pending_ok`，弹出 RX 环形缓冲区 |
| `gcodeHostFlowAtInFlightCap()` | 发送之后 — 决定是否进入 `wait_for_ack` |
| `gcodeHostFlowPendingOk()` | 查询当前在途额度数量 |

### 流控门让出（防止活锁）

当门控在 `send_gcode_command` 中拒绝某一行时，流**不会停驻**在该状态——该状态不可中断，因此排队的脚本（刷新 `|Bf:|` 的 GRBL `?` 状态轮询器）将永远无法运行，规划器读数也永远不会重新打开门控。取而代之的是：

1. 已读取的行被保存：`_flow_pending_line`、`_flow_pending_stream`、`_flow_pending_cursor`。
2. 流让出并返回 `ready_to_read_cursor`（可中断——脚本可以运行）。
3. 重新进入 `read_cursor` 时，恢复已保存的行，流直接跳回 `send_gcode_command`，无需从文件重新读取。
4. 当有行处于待处理状态时暂停/中止，`cursorPos` 会回退到 `_flow_pending_cursor`，以便恢复时能正确重新读取该行（与恢复时的 `_openFile` / `fseek` 保持一致）。

### 保活 / 链路看门狗

`wait_for_ack` 和流控门关闭状态共用同一条看门狗规则，与用户设置的轮询间隔无关：

- 在 **`ESP3D_WAIT_ACK_KEEPALIVE_MS`**（2 秒）静默之后：以**高优先级**发送一个实时 `?`（不消耗流控额度）——只要控制器仍在线，即使处于 Hold 或 dwell 状态也总会应答 `?`。
- 在总共静默 **`ESP3D_COMMAND_TIMEOUT`**（10 秒）之后：流控复位，流被置为 `error` 状态（`time_out`），状态栏显示 `communication_lost`。
- **状态报告会重置超时（a14）。** CNC `<…>` 报告的类型为 `response` 而非 `status`；现在它们会被识别（与处理器的 `isStatus()` 使用相同的判断）并重置超时；否则某个命令若把 `ok` 拖过 10 秒（`$H` 回零、较长的 `G4`、进给保持），即使保活 `?` 已获应答，仍会以 `time_out` 结束。

---

## 9. 优先级与紧急旁路

该服务在 `process()` 内部立即根据 `ESP3DMessagePriority` 对消息进行路由：

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>改投递到 _outputClient<br/>加入 TX 队列前端<br/>（无流控，不等待 ACK）"]
    QUEUE["addRxData(msg)<br/>普通 RX 队列<br/>流状态机 + 流控"]

    MSG --> CHK
    CHK -- 是 --> URG
    CHK -- 否  --> QUEUE
```

**高优先级（紧急）消息完全绕过：**
- RX 队列和流状态机
- 所有 CNC 流控门控
- ACK 等待与超时跟踪

典型的紧急命令：进给保持 `!`、循环启动 `~`、软复位 `0x18`、点动取消 `0x85`、探测/急停流程、由看门狗注入的保活 `?`，以及由 `_sendHighPriorityCommand()` 注入的清空后取消命令。

完整的优先级路由说明请参阅 [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 10. 暂停 / 恢复 / 中止

暂停、恢复和中止通过 FreeRTOS 任务通知在专用索引上发出信号（pause=1、resume=2、abort=3；索引 0 是通用唤醒信号）。它们只针对**主流**（`_current_main_stream_ptr`），而不是任意脚本。

```mermaid
sequenceDiagram
    participant UI      as UI 线程
    participant Host    as gcode_host_task
    participant Scripts as _scripts 队列
    participant Job     as fs_stream 任务

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : 在 ready_to_read_cursor 中应用<br/>仅当 current == 主数据流时。<br/>脚本（例如 ? 轮询器）会先运行至完成。
    Host ->> Job     : state = paused
    opt 已配置 _pause_script
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: 脚本运行至完成
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → 回到 paused，_resume_pending = true
    opt 已配置 _resume_script
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection 检测到<br/>_scripts 为空 + _resume_pending<br/>→ 触发 start（重新打开文件 + fseek）
    Host ->> Job     : 状态 = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : 状态 = abort → end
    opt _stop_script 已配置
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**关键不变量：**

| 规则 | 原因 |
|------|--------|
| 当**脚本**处于活动状态时，挂起的暂停/中止会被延迟执行 | 防止把 `?` 轮询脚本困在 `pause` 状态（每个周期都重新注入 `_pause_script`） |
| `_resume_pending` 会延迟作业重启，直到 `_scripts` 清空 | 防止作业行在恢复脚本之前发出（例如在主轴重启之前先运动） |
| 主流结束时丢弃过期请求 | 不得在下一个作业中触发 |
| `_resume_pending` 期间的第二次恢复被忽略 | 避免重复注入脚本 |
| 已处于暂停状态时的暂停被忽略 | 避免重复排队暂停脚本 |
| 恢复脚本期间的暂停会取消 `_resume_pending` | 作业保持暂停状态，而不是来回跳动 |
| `abortAll()` 丢弃当前作业之后所有已排队的 `_streams` 条目 | 脚本会被保留（停止脚本仍需运行） |

---

## 11. 清空 API

清空函数会以原子方式清除已排队的命令，并可选择在其后注入一条高优先级命令。它们在修改队列之前，使用 `_emergency_stopping` + `_waitHandleIdle(timeout)` 对主机任务进行门控（清空操作为 50 ms，`resetAll()` 为 500 ms）。若超时，清空操作会被**拒绝**，绝不会强制执行：列表保持不变，只发送清空操作之后的那条命令。参见 [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) 中的“Purges from another task”：

```mermaid
sequenceDiagram
    participant Caller as 调用方 —— 例如 jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as handle() 节拍
    participant Q      as RX / TX / _scripts 队列

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) —— 等待正在进行的节拍完成（false = 拒绝清除）
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : 删除匹配的 _scripts 条目<br/>在 free 之前清除 _current_stream_ptr（避免悬空指针）
    opt 设置 commandAfterPurge
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### 可用的清空方法

| 方法 | 过滤器 | 典型用例 |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | `ESP3DClientType` 来源 | 取消来自某个特定输入源的所有命令 |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | 取消带有已知 ID 的命令（例如所有点动移动） |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` + 有序的后置清空命令 | 以渐进减速和命令间延时实现平滑的点动停止 |

> 请求 ID `0` 表示**未标记**，永远不会被 `purgeByRequestId` 匹配。`stream->id` 字段是创建时间戳——它不是请求 ID，不能当作请求 ID 来比较。

---

### 11b. 复位、溢出与会话 API（a14）

| 方法 | 线程 | 作用 |
|--------|--------|------|
| `resetAll()` | 任意（UI） | 丢弃主机持有的所有内容：队列中的命令和作业（包括当前作业）、流控状态、RX 队列；清除输入溢出锁存标志。在控制器软复位（Restart、Recover、恢复前的 reset）时调用：控制器会丢弃其缓冲区，因此在途的那一行永远不会返回 `ok`。使用 `_waitHandleIdle(500)`；超时则拒绝执行（软复位仍会送达控制器，其横幅会在主机任务上丢弃主机状态） |
| `inputOverflowLatched()` | 任意 | `esp3d_rx_input_closed()`：由输入溢出置位，仅由 `resetAll()` 清除；置位期间状态指示器显示错误 |
| `requestControllerSessionReset()` | 目标 RX 任务 | 欢迎横幅已到达（来自任意源的软复位，或控制器重启）：置位一个原子标志 |
| `consumeControllerSessionReset()` | 主机任务 | 应用待处理的会话复位（丢弃主机状态；若作业被中止则发送本地消息）。在 `handle()` 开头以及处理器的 `sendStartupCommands()` 在入队任何内容之前调用，因此重放的启动序列不会被丢弃 |

`_waitHandleIdle(timeout_ms = 50)` 在超时时刻滴答仍在运行时返回 `false`，此时调用方不得触碰链表或流指针（一次强制的 `resetAll()` 曾在 `_handle_stream_selection()` 中引发 `LoadProhibited`，2026-11-01）。若由主机任务自身调用，则立即返回 `true`。它等待一个真实的 FreeRTOS 滴答（在 `CONFIG_FREERTOS_HZ=100` 时为 10 ms）：更短的等待只是纯粹的让出，而在 LVGL（优先级 15）中这样做从未让主机任务（优先级 14，同一核心）完成其滴答。

**输入溢出：** 当低内存保护拒绝传入消息时，队列中的命令已不再可信。主机会丢弃所有内容，包括作业；在作业期间它还会发送进给保持（控制器仍会执行其缓冲区中的移动；随后 Restart 会对其软复位）。每次事件只通知一次（清空后的堆内存数值可区分是洪泛还是泄漏），状态会被重新发布以便指示器显示错误，并打开严重告警（[firmware_status.md](firmware_status.md)）。在输入关闭期间，某个传输通道已入队的行会被丢弃，手持控制器的普通命令也会被阻止（那些仍留在控制器中被清空的行的应答会被记到它们名下）；只有 CNC 应答和实时命令可以通过。

**本地缓冲区溢出（情况 B）：** `_purgeOrigin(origin)` 只清除单一来源的 RX / TX 消息和已排队的脚本，并给出本地提示；其余部分继续运行。`_cncResponsesLost()` 处理丢失的 CNC 响应或未发送到 CNC 的行（`esp3d_tx_line_lost`，S21）：流程复位，数据流停止并报错。低内存下被丢弃的孤立输入行最多每 10 秒报告一次。被拒绝的消息以及脚本列表已满的日志会做速率限制（每秒 1 条并附带计数）。完整模型：[CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，“丢失的行、输入溢出与复位”。

---

## 12. 输出传输选择（`ESP3DXStream`）

`ESP3DXStream` 作为 **`tftStream` FreeRTOS 任务**（Core 0）运行。它启动 `gcodeHostService`，然后根据 NVS 持久化的输出客户端设置启动恰好一个输出传输客户端：

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["从 NVS 获取 getOutputClient()"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>或在 WiFi STA 上延迟到网络服务中处理"]
    WSC["esp3dWebsocketClient.begin()<br/>或在 WiFi STA 上延迟到网络服务中处理"]
    CDC["usbCdcDeviceClient.begin()<br/>（独立任务，USB_CDC_DEVICE_FEATURE）"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

USB CDC 设备客户端（a14）在此处被启动为 CNC 链路，无论 `[ESP935]` 如何设置（该设置用于命令通道角色）；它运行在自己的任务中，因此 `handle()` 不会轮询它。

`ESP3DXStream` 中的 `handle()` 每个 tick 轮询所有活动的传输客户端一次（`esp3dSocketClient` 除外，它完全由其自身的 RX 任务驱动，以避免在 TCP 链路上出现交错写入）。

传输生命周期的详细信息请参见 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

---

## 13. ACK、超时与错误处理

固件响应在 `_parseResponse()` 中由 `esp3dGcodeHandler.getType()` 分类：

| 响应类别 | 主机中的动作 |
|----------------|----------------|
| `ack`（`ok`） | `gcodeHostFlowOnAck()` —— 释放一个额度；额度空闲时退出 `wait_for_ack`；`pending_ok == 0` 时结束 `single_command`。只有已经发送的命令（`wait_for_ack`）才能被 ack 结束（a14）：一个意外的 `ok`（例如对传输层 `$I` 的回复）曾会在下一个单条命令发送之前就把它结束，导致该命令丢失 |
| `status`（`<...>`，类型为 `response`） | 刷新超时；处理器从 `\|Bf:\|` 更新规划器/RX 缓存 |
| `error`（`error:N`） | `gcodeHostFlowOnNack()` —— 释放一个额度；将当前流**和**主状态流设为 `error`（`command_rejected`）；不自动重发 |
| 其他 | 被 gcode 主机忽略（记录为 "useless response"） |

在没有待处理额度时收到的 `error:`（超出查询范围）只会显示在状态栏上，不影响流状态。

---

### 客户端输入的实时分类（a14）

从客户端（串口控制台、telnet、WebUI……）接收到的文本不携带命令类型；主机只对它分类一次，之后该类型由 `stream->realtime` 承载，绝不重新推导。单个字节在它是已知的实时命令**或 0x80–0xFF 范围内的任意字节**时即为实时字节：grbl 1.1 协议（grblHAL 和 FluidNC 也是如此）为实时命令保留了扩展 ASCII 范围，控制器会丢弃其中未知的字节。若带着 `\n` 发送，控制器会剥离该字节，并以一个 `ok` 回应这个空行，而主机会把这个 `ok` 当作自己待处理命令的应答（失步，S20；曾在启动时于 USB 串口控制台上遇到寄生 `0xFE` 的情况）。控制字符 0x00–0x1F 不会被重新分类（其含义由固件决定）。以普通优先级排队的实时命令（例如 socket 客户端的 `?` ping）也会直接发出，不占用行额度，也不等待 ack。

---

## 14. 命令转义约定

对于 `single_command` 和 `multiple_commands` 类型，命令之间用未转义的 `;` 或 `\n` 分隔。需要按字面出现的字符在到达 `_add_stream()` 之前会被转义：

| 要按字面发送 | 在命令字符串中写入 |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;`（两个字符） | `\\\;` |

任何其他 `\x` 序列都按原样保留（反斜杠保持不变）。转义在 `_add_stream()` 中解析一次，之后字符串才被存入 `dataStream`。文件路径（`fs_stream`、`sd_stream`）永远不会被转义或拆分。

---

## 15. 关键可调常量

所有常量都可以在 `bsp/tasks_def.h` 中按开发板覆盖：

| 常量 | 默认值 | 作用 |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | `handle()` 调用之间的延迟。**不要低于 FreeRTOS 的 tick 周期**（`CONFIG_FREERTOS_HZ=100` → 最小 10 ms；更低的值会被取整为 `vTaskDelay(0)`，使优先级为 14 的主机任务变成忙循环，导致 Core 1 上的 LVGL 被饿死） |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | 每个 tick 的状态机步数。**首选的吞吐量调节手段** —— 4 ≈ 100 行/秒；8 ≈ 200 行/秒，且不会增加额外的唤醒开销 |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | 无响应超时 → 流进入 `error` + `communication_lost`。仅 grblHAL：当 `firmware_status` 为 `HOME` 时改用回零超时设置（`esp3d_homing_timeout`，单位秒，默认 120，通过 `esp3dGcodeHandler.getHomingTimeoutMs()` 读取）（grblHAL 在回零过程中保持静默，只在结束时回应 `$H`），参见 `ack_timeout_ms()` → `linkSilenceTimeoutMs()`（公开方法，串口 / USB 串口 / USB CDC 的不活动超时也使用它） |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | 发送保活 `?` 之前的静默时长（在 `wait_for_ack` 和流控门关闭两种情况下都适用） |
| `ESP3D_MAX_STREAM_SIZE` | 50 | 每个队列的最大条目数（`_scripts` 和 `_streams` 各自独立计算） |
| `STREAM_CHUNK_SIZE` | 依开发板而定 | 文件读取缓冲区大小 —— 设置了 `ESP3D_PSRAM_FEATURE` 时使用 PSRAM（`heap_caps_malloc(MALLOC_CAP_SPIRAM)`），否则使用 DRAM |

---

## 16. 错误码（`ESP3DGcodeHostError`）

| 代码 | 名称 | 原因 |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | 在 `ESP3D_COMMAND_TIMEOUT` 时间内没有固件响应 |
| 2 | `data_send` | 传输层发送失败 |
| 4 | `ack_number` | ACK 序号不匹配 |
| 5 | `memory_allocation` | `malloc` 返回 `nullptr` |
| 10 | `unknow` | 未分类错误 |
| 11 | `file_not_found` | 文件在文件系统中不存在 |
| 12 | `file_system` | 文件系统访问或 stat 错误 |
| 13 | `empty_file` | 文件大小报告为 0 |
| 14 | `access_denied` | 文件打开被拒绝 |
| 15 | `cursor_out_of_range` | `fseek` 到光标位置失败 |
| 16 | `list_full` | 队列已达 `ESP3D_MAX_STREAM_SIZE` 容量上限 |
| 17 | `aborted` | 流被用户请求中止 |
| 18 | `command_too_long` | 行超过 255 字节 |
| 19 | `no_connection` | 发送时未配置输出客户端 |
| 20 | `command_rejected` | 固件返回 `error:N`（对某一行的否定应答） |

---

## 17. 组件交互总结

```mermaid
graph TB
    subgraph gcode_host_module["gcode_host 模块"]
        XS["ESP3DXStream<br/>streamTask · 核心 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · 核心 0"]
        FLOW["gcodeHostFlow*<br/>CNC / 无 / 3D 存根"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["翻译服务"]
    NOTIF["通知服务"]
    GH["ESP3DGCodeHandlerService<br/>按固件目标"]
    TC["活动传输客户端<br/>串口 / USB / BT / 套接字"]

    XS  -->|"begin + handle"| GHS
    XS  -->|开始| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"open / read / close"| FS
    GHS -->|"set_value"| VAL
    GHS -->|翻译| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"handle + classify RX"| GH
    GHS -->|分发| CMD
    CMD -->|"process to client"| TC
    TC  -->|RX 消息| GHS
```

## 18. 构建说明

- **PSRAM：** 当定义了 `ESP3D_PSRAM_FEATURE` 时，文件读取缓冲区通过 `heap_caps_malloc(MALLOC_CAP_SPIRAM)` 从 PSRAM 分配。若没有 PSRAM，则使用固定大小的 `STREAM_CHUNK_SIZE` 字节 DRAM 数组。
- **CMake 流程选择：** `cmake/features.cmake` 会添加正确的包含路径（`-I main/target/<family>/modules/gcode_host`），从而每个目标系列只编译一个 `esp3d_gcode_host_flow.cpp`。完整的 CMake 映射请参见 [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)。
- **FreeRTOS 通知槽位：** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` 必须 **≥ 4**（wake=0、pause=1、resume=2、abort=3）。`_handle_notifications()` 内部的 `static_assert` 会在编译期强制检查这一点。
- **内存限制：** 关于与流节点和消息分配相关的堆碎片化指导，请参见 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。
- **日志：** 流程插桩使用 `esp3d_log`（标准详细日志，始终包含在构建中）。关于日志级别和后端配置，请参见 [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。
