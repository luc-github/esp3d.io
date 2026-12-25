---
title: "None Target — 空 CNC 固件桩"
---

# None Target — 空 CNC 固件桩

`none_target` 模块是 [CNC 固件集成](CNC_Firmware_Integration.md) 层的**空固件目标**。它为 [GCode 主机服务](gcode_host.md) 及其流控层所需的每一个接口提供可安全编译的空操作（no-op）桩实现，使固件在没有任何活动 CNC 固件后端（无 FluidNC、Grbl 或 GrblHAL）的情况下也能构建并运行。

**请先阅读以下内容：**

- [`gcode_host.md`](gcode_host.md) — 中央调度器；主机任务如何调用处理程序与流控钩子
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — 本模块在链接期所替换的真实流控实现
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — 分层表；CMake 目标选择；为什么该划分发生在链接期而非运行期

---

## 本模块的作用

`none_target` 满足每一次固件构建都必须提供的两个链接期接口：

1. **`ESP3DGCodeHandlerService`** — 处理程序单例，主机任务通过它完成命令分类、ACK 检测、启动字符串处理以及固件会话生命周期管理。
2. **`gcodeHostFlow*` 函数** — 流控门钩子，主机任务在每一次发送、ACK、NACK 和复位事件时调用。

所有实现都是纯粹的空操作或安全的常量返回。不会打开任何传输通道，不会发送任何 GCode，也不会解析任何固件响应。

---

## 架构位置

```mermaid
graph TD
    subgraph "构建期选择 - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（真实流控：ok 额度 + 规划器/RX 门控）"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>（宽松桩实现 ← 本模块）"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（桩实现 - Marlin 未来 ⬜）"]
    end

    subgraph "处理程序选择 - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>（内联桩实现 ← 本模块）"]
    end

    subgraph "核心 GCode 主机（共享）"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake 在每次构建中只链接**恰好一个**流程实现和**恰好一个**处理程序：

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## 源文件

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — 处理程序存根

### Enums

这两个枚举在此处声明，并且也必须出现在每个真正的处理程序头文件中，这样无论选择哪个目标，调用处的编译结果都完全相同。

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

用于识别固件级注入的命令。在 none 目标中，`getFwCommandString()` 对每一个取值都返回 `""`。

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

将一行 GCode 分类为排队（queued）或实时（real-time）。none 目标把每一条命令都视为 `unknown`，并且从不路由实时流量。

---

### `ESP3DGCodeHandlerService`

一个没有成员状态的 `final` 类。每个方法都在头文件内联定义。在文件作用域声明了一个全局实例：

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### 生命周期方法

| 方法 | 返回 | 行为 |
|---|---|---|
| `begin()` | `true` | 始终报告成功；没有真正的初始化。 |
| `handle()` | — | 空操作；由主机任务周期性调用。 |
| `end()` | — | 空操作；在关闭时调用。 |
| `started()` | `false` | 表示没有活动的固件会话。主机任务据此跳过活动流式传输循环。 |

#### 命令分类

| 方法 | 返回 | 行为 |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | 不解析；每一行都是不透明的。 |
| `isRealTimeCommand(const char *)` *(static)* | `false` | 不识别任何实时命令。 |
| `hasMultiLineReport(const char *)` | `false` | 不预期多行响应。 |
| `processCommand(const char *)` | `false` | 命令被静默丢弃。 |

#### ACK / 流控查询

这些方法由主机任务和流控层调用。none 目标的取值经过挑选，使主机永远不会因为等待永远不会到达的事件而死锁。

| 方法 | 返回 | 为什么取这个值 |
|---|---|---|
| `isAckNeeded()` | `false` | 没有待处理的 ACK → 主机永远不会进入 `wait_for_ack`。 |
| `hasAck(const char *)` | `true` | 接收到的每一行都被视为隐式 ACK；不会无限期持有额度。 |
| `getLineResend()` | `0` | 从不请求重发行。 |
| `getStreamMaxInFlight() const` | `1` | 保守的窗口；即使被调用，也能让主机流控循环保持平凡正确。 |
| `canAcceptStreamLine(size_t) const` | `true` | 始终就绪；没有传输背压。 |

#### 通信

| 方法 | 返回 | 行为 |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | GCode 被静默丢弃；未附加任何传输通道。 |
| `forwardToScreen(const char *)` | `false` | 没有可转发的内容；不会有固件响应到达。 |
| `getLastError()` | `""` | 不跟踪错误状态。 |

#### 启动与诊断

| 方法 | 返回 | 行为 |
|---|---|---|
| `getInitCommand()` | `""` | 没有固件特定的初始化字符串。 |
| `sendStartupCommands()` | `false` | 不发送任何命令。 |
| `resetStartupCommandsSent()` | — | 空操作。 |
| `sendPingCommand()` | `false` | 不发送保活命令。 |
| `updateReportingInterval(uint32_t)` | `false` | 未配置上报。 |
| `getFwCommandString(FW_GCodeCommand)` | `""` | 未定义任何固件命令字符串。 |

---

## `esp3d_gcode_host_flow.cpp` — 流控桩实现

提供 `esp3d_gcode_host_flow.h` 中声明的流控门钩子函数的空操作实现。[cnc_gcode_host_flow](cnc_gcode_host_flow.md) 模块为 CNC 构建提供真实实现；none 目标在链接期替换它们。

### 函数

| 函数 | 返回 | 与真实实现相比的行为 |
|---|---|---|
| `gcodeHostFlowReset()` | — | 空操作。真实实现：以原子方式将 `pending_ok` 清零、清空在途环形缓冲区、重置 `inflight_bytes`。 |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | 始终允许发送；忽略 `line_len`。真实实现：检查四个并发门控（ok 额度、规划器块、RX 窗口、RX 字节快照）。 |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | 空操作；丢弃 `cmd`。真实实现：当 `hasAck(cmd)` 为真时，递增 `pending_ok` 并把线上字节长度压入在途环形缓冲区。 |
| `gcodeHostFlowOnAck()` | — | 空操作。真实实现：递减 `pending_ok`、弹出环形缓冲区中最旧的条目、减少 `inflight_bytes`。 |
| `gcodeHostFlowOnNack()` | — | 空操作。真实实现：与 `OnAck` 相同的记账方式；`error:N` 释放一个额度。 |
| `gcodeHostFlowOnError()` | — | 空操作。真实实现：调用 `gcodeHostFlowReset()`。 |
| `gcodeHostFlowAtInFlightCap()` | `false` | 报告窗口始终开放。真实实现：当 `pending_ok >= getStreamMaxInFlight()` 时返回 `true`。 |
| `gcodeHostFlowPendingOk()` | `0` | 不跟踪任何在途行。真实实现：在互斥锁保护下返回 `s_pending_ok`；主机据此决定是否进入 `wait_for_ack`。 |

> **注意：** `gcodeHostFlowReset()` 存在于这个 none 目标桩实现中。该函数在真实的 [cnc_gcode_host_flow](cnc_gcode_host_flow.md) 中也会被调用，但在那里它被列为由 `gcodeHostFlowOnError()` 触发的内部复位 —— none 桩实现与真实实现在 `esp3d_gcode_host_flow.h` 中共用同一个公开声明。

---

## 保守的默认取值 — 理由

桩返回值的选择，是为了让 [GCode 主机任务](gcode_host.md) 无论被调度多少次，都保持在安全的空闲状态：

| 桩取值 | 作用 |
|---|---|
| `started()` → `false` | 主机完全跳过活动流式传输循环。 |
| `gcodeHostFlowCanSendLine()` → `true` | 即使主机确实迭代也不会死锁；不保存待发行，不会出现活锁。 |
| `gcodeHostFlowAtInFlightCap()` → `false` | 主机在空操作发送之后永远不会进入 `wait_for_ack`。 |
| `hasAck()` → `true`、`gcodeHostFlowPendingOk()` → `0` | 任何行都不会被重试，也不会被扣住去等待永远不会到达的 ACK。 |
| `isAckNeeded()` → `false` | 在主机层面提供一致的冗余保护。 |
| `getStreamMaxInFlight()` → `1` | 平凡地满足任何 `pending_ok < max_in_flight` 检查。 |

---

## 内存占用

所有 `ESP3DGCodeHandlerService` 方法都在头文件中 `inline`；不会为该类本身生成翻译单元。`esp3d_gcode_host_flow.cpp` 编译为八个平凡函数，其中几个最终只剩一条 `ret` 指令。

没有动态分配、没有 FreeRTOS 对象、没有互斥锁、没有静态状态。none 目标给固件镜像增加的代码体积可以忽略不计。

---

## 参见

| 文档 | 关系 |
|---|---|
| [`gcode_host.md`](gcode_host.md) | 完整的 gcode_host 模块：调度器、双队列、状态机、流控钩子的调用方式 |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | 真实流控实现 —— 对 CNC 目标链接它而不是本文件；描述全部门控与在途环形缓冲区 |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 分层表、CMake 选择、性能规则、未来的 3D 打印机路径 |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | 父模块概述 |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC 处理程序 — `processStatus()`、`hasAck()`、缓冲区缓存 |
| [`cnc_grblhal.md`](cnc_grblhal.md) | GrblHAL 处理程序 |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL 处理程序 |
