---
title: "CNC 固件集成"
---

# CNC 固件集成

## 目的

`CNC_Firmware_Integration` 模块是**手持控制器固件与所连接的 CNC 控制器之间的双向桥梁**。它负责：

- 通过优先级队列和 FreeRTOS 流式传输引擎（`ESP3DGCodeHostService`）调度、控制节奏并确认每一条外发的 G-code 或 ESP 命令。
- 解析固件协议响应（状态报告、`ok`/`error` 确认、文件列表、解析器状态），并将解码后的值发布到可观察的 `ESP3DValues` 存储中，使 Web 界面能够实时响应。
- 在每一行数据发送前执行流控门控，避免超出控制器的 RX 缓冲区和规划器队列。
- 管理与固件系列相关的会话生命周期（启动序列、MPG 令牌协商、状态轮询）。

该模块**针对每个固件目标编译一次**。CMake 在构建时只选择一个固件处理器和一个流控实现——不存在运行时多态的开销。

同一套核心（`ESP3DGCodeHostService`、`ESP3DXStream`）也服务于 **3D 打印机领域**：Marlin 处理器和 3D 打印机流控层已作为基础存在（`main/target/3dprinter/`）。Repetier 和 Smoothieware 目前仅为占位（`description.txt`，没有代码）。

---

## 架构概述

### 模块在固件栈中的位置

```mermaid
graph TD
    subgraph Producers["命令生产者"]
        UI["界面屏幕\n点动 / 状态 / 宏 / 探测"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\n处理程序"]
        MACRO["宏管理器\nSD / Flash 脚本"]
    end

    subgraph CNC_Firmware_Integration["CNC 固件集成"]
        XS["ESP3DXStream\n传输编排器"]
        GHS["ESP3DGCodeHostService\n调度器 · 状态机 · 文件 I/O"]
        FLOW["gcodeHostFlow*\n流控闸门"]
        HANDLER["ESP3DGCodeHandlerService\n固件协议处理程序"]
    end

    subgraph Transports["输出传输通道 - 仅一个处于活动状态"]
        SER["串口 UART"]
        USB["USB 串口"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["核心 - ESP3DValues"]
        EV["esp3dXValues\nObservable state store"]
    end

    UI & CMD & HTTP & MACRO -->|处理消息| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|分类 RX / 发送| HANDLER
    HANDLER -->|set_value| EV
    EV -->|订阅| UI
    GHS -->|分发| Transports
    Transports <-->|字节| CNC["CNC 固件\nFluidNC / grblHAL / GRBL"]
```

### 构建时层选择

```mermaid
graph LR
    subgraph Core["核心 - 所有目标共用"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["流程层 - 每次构建编译一个"]
        CNC_F["CNC 流程\ntarget/cnc/modules/gcode_host/\nok credit + 规划器 + RX 门控"]
        PRN_F["3D 打印机流程\ntarget/3dprinter/modules/gcode_host/\nok credit + RX 窗口"]
        NONE_F["None 流程\ntarget/none/modules/gcode_host/\n宽松存根"]
    end

    subgraph Handler["处理器 - 每次构建编译一个"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin（前期基础）\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## 双队列系统

主机服务维护两个独立的流队列，每 10 ms 的节拍处理一次：

```mermaid
graph TB
    subgraph Scripts["_scripts - 立即 / 优先队列"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - 长时间运行的文件作业队列"]
        M1["fs_stream - 作业 1"]
        M2["fs_stream - 作业 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["活动流\n_current_stream_ptr"]

    Scripts -->|"优先"| SEL
    Streams -->|"_scripts 为空时的回退方案"| SEL
    SEL --> ACT
```

脚本始终会抢占处于 `ready_to_read_cursor` 或 `paused` 状态的文件流。在脚本运行期间被暂停的文件流，会在脚本队列排空后自动恢复。

---

## 流状态机

每个入队的流都会按以下状态推进（每 10 ms 节拍最多推进 4 步）：

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : 文件已打开 / 命令就绪
    ready_to_read_cursor --> read_cursor : 无待处理请求
    ready_to_read_cursor --> pause : 已请求暂停
    read_cursor --> send_gcode_command : 已读取 G-code 行
    read_cursor --> end : cursor == totalSize
    send_gcode_command --> wait_for_ack : 已达在途上限
    send_gcode_command --> ready_to_read_cursor : 有可用额度
    send_gcode_command --> ready_to_read_cursor : 流控闸门关闭 - 让出 + 保存行
    wait_for_ack --> ready_to_read_cursor : 收到 ok
    wait_for_ack --> wait_for_ack : 静默 2 秒，实时数据？保活
    wait_for_ack --> error : 收到 error，命令被拒绝
    wait_for_ack --> error : 超时 10 秒，链路断开
    pause --> paused
    paused --> resume : 恢复通知
    resume --> paused : _resume_pending 已设置
    error --> end
    end --> [*]
```

keepalive `?` 通过高优先级路径发送（不占用流量额度），因此 10 s 超时只在链路失效时触发，而不会在进给保持或长时间停留期间触发。同样的 2 s ping 也用于保护已关闭的流量闸门：如果 ping 在 10 s 内一直没有应答，则判定链路已丢失。`error:` 是对恰好一行的否定应答：释放一个额度，当前流和主文件流进入 `error`（`command_rejected`）；不会重发。详见：[gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)，“ACK, timeout, and errors”。

---

## CNC 流量控制闸门

`gcodeHostFlowCanSendLine()` 在发送任何常规 G 代码行之前会评估四个条件：

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"pending_ok < max_in_flight?"}
    C2{"planner 块数 > 阈值？"}
    C3{"inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"wire_len ≤ rx_bytes_free 快照？"}
    OK["✅ 可以发送"]
    BLOCK["🚫 让位给 ready_to_read_cursor\n（节省行数 - 脚本刷新 Bf）"]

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

| 门控 | 阈值 |
|------|-----------|
| **ok credit** | `getStreamMaxInFlight()` — FluidNC / grblHAL / GRBL 为 4 |
| **规划器缓冲区** | 空闲块 ≤ 5 → 阻塞（`kPlannerBlocksThreshold`） |
| **RX 窗口（硬限制）** | `getStreamRxBufferSize()` — grblHAL：1024 B，FluidNC：256 B，GRBL：默认 128 B，由 `[OPT:]` 更新 |
| **RX 字节快照** | 来自上一次状态报告的 `|Bf:bytes|` |

3D 打印机流程（Marlin 基础实现）只保留 ok credit（在途 1 行）以及相同的按字符计数的 RX 窗口（120 B）：经典 Marlin 没有 `|Bf:|` 规划器报告。

---

## 固件处理器对比

| 特性 | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| 状态报告 | 按间隔轮询 `?` | 自动报告（`$Report/Interval`） | 轮询 `?` / 自动报告（`$481`） |
| SD 卡文件 | 仅手持控制器 SD（流式传输） | 固件 SD（`$SD/Run=`） | 固件 SD（固件运行命令） |
| MPG 令牌状态机 | 否 | 否 | 是（4 个状态，`0x8B`） |
| 归零查询 | 仅 `$22` | 按轴（`$/axes/x/homing/…`） | `$22` + `$44`–`$49` |
| 错误格式 | `error:N`（代码 1–38） | `error:N`（代码 1–152） | `error:N`（代码 1–88、253） |
| 报警格式 | `ALARM:N`（代码 1–9） | `[MSG:ERR:…]` 富格式 | `ALARM:N`（代码 1–21） |
| RX 缓冲区 | 128 B（来自 `[OPT:]`） | 256 B | 1024 B |
| 启动阶段 | 4 阶段 | 6 阶段 | 10 阶段 |
| 宏执行 | 从手持控制器 SD 流式传输 | `$SD/Run=<path>` | 固件运行命令 |

---

## 优先级与紧急旁路

高优先级消息完全绕过流控：

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)\n旁路流程 - 发送前端\n（实时：!、~、0x18、0x85、?）"]
    QUEUE["普通 RX 队列\n流状态机 + 流量控制"]

    MSG --> CHK
    CHK -- 是 --> URG
    CHK -- 否  --> QUEUE
```

---

## 丢失的行、输入溢出与复位

在发往控制器或从控制器返回的路上丢失一行，会破坏 ok 计数（`ok` 始终不来，或者对应的是主机并不认识的某一行）。主机显式处理每一次丢失，而不是等待超时。检测过程无需分配内存，并且可在任何任务中工作（`main/core/esp3d_client.cpp`）；主机任务在 `handle()` 中消费这些标志。

| 事件 | 检测 | 主机响应 |
|---|---|---|
| **内存饱和**（情形 A）——输入行被拒绝，因为堆低于准入预留值（6144 B 空闲 / 2048 B 最大块；CNC 链路关键行降至 3072 / 1024 B） | `esp3d_rx_overflow_raise()` | 完全清空所有队列，发出严重警报，**关闭输入**：除 CNC 链路和单条安全实时命令（`! ~ ? 0x18 0x85`）之外的所有输入都被拒绝，直到用户按下 Restart 或 Recover。输入关闭期间，固件状态图标和屏幕显示 `ERROR` |
| **本地缓冲区溢出**（情形 B）——某个来源的队列已满，而内存正常 | `esp3d_rx_buffer_lost(origin)` | 仅清空该来源的队列，给出非阻塞提示；来自其他来源的 SD 任务继续进行 |
| **发往控制器的行未发送**（写入错误，CNC 输出客户端的 TX 队列已满） | `esp3d_tx_line_lost(client)` | 重置流控，停止数据流，提示 "Lines to CNC not sent: stream stopped" |
| **低内存下丢弃孤立输入行**（非突发情况） | `esp3d_rx_isolated_drop_take()` | 丢弃该行，不清空队列；警告 "Low memory: command dropped"（每 10 秒最多一次） |
| **控制器会话重置**——软复位或控制器重启后出现欢迎横幅 | 固件处理器调用 `gcodeHostService.requestControllerSessionReset()` | `consumeControllerSessionReset()` 丢弃主机状态；正在运行的任务被中止并给出提示信息 |
| **用户执行 Restart / Recover**（固件状态屏幕、严重警报） | `gcodeHostService.resetAll()` | 最多等待 500 ms 让主机 tick 空闲，丢弃所有队列，清除溢出标志，**重新打开输入**，清除严重警报。如果被拒绝（超时），下一次发送的软复位仍会触发会话重置路径 |

从其他任务调用的清空操作（`resetAll()`、`purgeByOrigin()`、`purgeByRequestId()`）与主机 tick 采用相同的互斥机制（`_emergency_stopping` + 等待空闲）。详见：[gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)（"Purges from another task"）和 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3 "Low-memory admission guard"。

---

## 源文件映射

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

## 核心组件文档

| 文档 | 主题 |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | 核心与领域流程划分、CMake 接线、测试范围 |
| `docs/architecture/gcode_host_streaming_flow.md` | 状态机细节、暂停/恢复/中止语义、流量闸门 |
| `docs/architecture/esp3d_message_priority_system.md` | 普通消息与高优先级消息的路由 |
| `docs/architecture/connection_management.md` | 传输生命周期、连接状态 |
| `docs/features/feature_resource_matrix.md` | 功能兼容性、WiFi/CNC 使用模型 |
| `docs/guides/esp32_memory_constraints.md` | 堆、碎片、流节点的分配规则 |
| `docs/guides/esp3d_log_guide.md` | `esp3d_log` 宏、流程插桩 |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | 输入溢出案例 A / B、S7（UART 环形缓冲区）、S21（TX 丢失）、测试状态 |

## 相关模块

- [none_target](none_target.md)


## 设计文档（仓库）

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
