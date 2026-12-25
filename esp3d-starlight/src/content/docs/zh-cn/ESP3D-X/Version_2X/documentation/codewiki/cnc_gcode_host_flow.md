---
title: "CNC GCode 主机流程 — 流控模块"
---

# CNC GCode 主机流程 — 流控模块

`cnc_gcode_host_flow` 模块是 Pibot 手持控制器固件中用于 GCode 数据流传输的 **CNC 专用流控闸门**。在任何普通优先级的 GCode 行被发送到 CNC 控制器之前，它会施加四道并发守卫，在固定大小的环形缓冲区中跟踪在途行，并通过线程安全接口暴露信用额度记账。

**请先阅读：**

- [`gcode_host.md`](gcode_host.md) — 中央调度器概述；分层表；双队列系统；流状态机
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — 为什么流控层在编译期与核心分离；CMake 选择；3D 打印机的未来路径；性能规则
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — 主机状态机细节；暂停/中止语义；ACK/超时/保活；门控让行以避免活锁

---

## 本模块的作用

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` 为所有 CNC 固件系列（FluidNC、grblHAL、GRBL）实现了 [gcode_host](gcode_host.md) 核心所需的流控接口。它会：

- 在 `s_pending_ok` 中跟踪已发送但尚未确认的行数（`ok` 信用额度）。
- 在固定大小的环形结构中跟踪所有在途行的线路字节总数（`s_inflight_bytes`），与 `|Bf:|` 的新鲜度无关。
- 通过 `gcodeHostFlowCanSendLine()` 让每条出站 GCode 行经过四个条件的门控。
- 在发送时（`gcodeHostFlowOnLineSent`）、正向确认时（`gcodeHostFlowOnAck`）和负向确认时（`gcodeHostFlowOnNack`）更新记账。
- 提供安全的跨任务重置路径（`gcodeHostFlowReset`），用于清空（purge）和紧急停止。

紧急/实时流量（`ESP3DMessagePriority::high`）**绝不**调用本模块 —— 它直接通过 `_forwardUrgent()` 传输。参见 [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 架构位置

```mermaid
graph TD
    subgraph "构建时选择 - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← 本模块"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（宽松桩实现）"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>（桩实现 - Marlin 未来支持 ⬜）"]
    end

    subgraph "Core GCode Host (共享)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "CNC 固件处理器"
        GRBLHAL["cnc_grblhal<br/>esp3d_gcode_handler_service"]
        FLUIDNC["cnc_fluidnc<br/>esp3d_gcode_handler_service"]
        GRBL["cnc_grbl<br/>esp3d_gcode_handler_service"]
    end

    HOST -- "gcodeHostFlowCanSendLine()" --> CNC
    HOST -- "gcodeHostFlowOnLineSent()" --> CNC
    HOST -- "gcodeHostFlowOnAck()" --> CNC
    HOST -- "gcodeHostFlowOnNack()" --> CNC
    HOST -- "gcodeHostFlowReset()" --> CNC
    HOST -- "gcodeHostFlowAtInFlightCap()" --> CNC
    CNC -- "esp3dGcodeHandler.getStreamMaxInFlight()\ngetStreamPlannerBlocksFree()\ngetStreamRxBufferSize()\ngetStreamRxBytesFree()\nhasAck()" --> FLUIDNC
    CNC -. "same interface" .-> GRBLHAL
    CNC -. "same interface" .-> GRBL
```

CMake 在每次构建中只链接**一个** flow 实现（`cmake/features.cmake`）：

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

不存在运行时多态。包含路径：`-I main/target/<family>/modules/gcode_host`。

---

## 内部状态

所有状态都是静态的，并由单个叶子互斥锁保护：

| 变量 | 类型 | 说明 |
|---|---|---|
| `s_pending_ok` | `uint8_t` | 已发送且 `hasAck()` 为 true 的行数，减去已收到的 `ok`/`error:` 数。上限为 255。 |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | 固定环形缓冲区：每条在途行的线路字节长度。 |
| `s_inflight_head` | `uint8_t` | 环形缓冲区中最旧条目的索引。 |
| `s_inflight_count` | `uint8_t` | 环形缓冲区中有效条目的数量。 |
| `s_inflight_bytes` | `uint16_t` | 所有在途行的线路字节数累计和。 |
| `s_last_block_log_ms` | `uint32_t` | 用于限制 `Flow block` 日志输出的时间戳。 |
| `s_flow_mutex` | `pthread_mutex_t` | 叶子互斥锁——持有期间不再获取项目中的其他锁。 |

**关键常量：**

| 常量 | 值 | 用途 |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | 空闲块数量小于或等于该值时，规划器被视为已满。与 `jog_screen.cpp` 中的取值相同。 |
| `kFlowBlockLogIntervalMs` | `500 ms` | 重复 `Flow block` 日志消息之间的最小间隔（防止 10 ms 重试导致 UART 刷屏）。 |
| `kInFlightRingSize` | `8` | 环形缓冲区容量。必须严格大于任何固件的 `getStreamMaxInFlight()`（当前为 4）。 |

---

## 四个 flow 门控

`gcodeHostFlowCanSendLine()` 按顺序检查四个条件。全部必须通过：

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{pending_ok ≥\nmax_in_flight?}
    B -- 是 --> BLOCK1["阻止：'in-flight cap'\nlog_flow_block() 已限流"]
    B -- 否  --> C{planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- 是 --> BLOCK2["阻止：'planner full'\nlog_flow_block() 已限流"]
    C -- 否  --> D{"inflight_bytes + wire_len\n> rx_buffer_size?\n（仅当 rx_capacity > 0 时）"}
    D -- 是 --> BLOCK3["阻止：'rx window'\nlog_flow_block() 已限流"]
    D -- 否  --> E{"wire_len > rx_bytes_free？\n（仅当 rx_free > 0 时）"}
    E -- 是 --> BLOCK4["阻塞：'rx bytes'\nlog_flow_block() 被限流"]
    E -- 否  --> OK(["return true\n- 允许发送"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

**门控来源：**

| 门控 | 来源 | 固件取值 |
|---|---|---|
| **`ok` 额度** | `s_pending_ok` 与 `esp3dGcodeHandler.getStreamMaxInFlight()` 比较 | FluidNC / grblHAL：4 |
| **规划器缓冲块** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` —— 整数缓存由 `processStatus()` 中的 `\|Bf:blocks\|` 更新 | 在首次上报之前门控不生效 |
| **RX 窗口（硬性）** | `s_inflight_bytes + wire_len` 与 `getStreamRxBufferSize()` 比较 | grblHAL：1024 B，FluidNC：256 B。不依赖 `\|Bf:\|` 的新鲜度。 |
| **RX 字节快照** | `wire_len` 与 `getStreamRxBytesFree()` 比较 —— 取自上一个 `\|Bf:bytes\|` 字段 | 在首次状态上报之前门控不生效 |

当被阻塞时，`gcodeHostFlowCanSendLine()` 返回 `false`，主机按流保存待发行（`_flow_pending_line` / `_flow_pending_cursor`），然后让回 `ready_to_read_cursor` —— 这样已排队的脚本（例如刷新 `|Bf:|` 的 GRBL `?` 轮询器）就能运行并重新打开门控。参见 [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield"。

---

## 公共 API

所有函数都在 `esp3d_gcode_host_flow.h` 中声明（包含路径来自 CMake）。除 `gcodeHostFlowReset()` 之外，其余函数均由 GCode 主机任务调用；`gcodeHostFlowReset()` 也会在任意任务上的清除/紧急路径中被调用。

### `gcodeHostFlowReset()`

原子性地将 `s_pending_ok` 清零、清空在途环形缓冲区并重置 `s_inflight_bytes`。在任意任务上都是线程安全的。可防止主机任务与清除/紧急路径之间出现"幻影额度 / RX 窗口溢出"竞争。

**调用位置：** 流启动、中止、`_clearAllStreams`、超时错误路径。

---

### `gcodeHostFlowPendingOk()`

在锁保护下返回 `s_pending_ok`。主机用它来决定是否进入 `wait_for_ack`。

---

### `gcodeHostFlowAtInFlightCap()`

当 `s_pending_ok >= getStreamMaxInFlight()` 时返回 `true`。主机在一次成功发送之后调用它，以决定是进入 `wait_for_ack`（已饱和）还是直接链接到下一行。

---

### `gcodeHostFlowOnLineSent(cmd)`

在一行被派发到传输层之后立即调用。如果 `hasAck(cmd)` 为 `true`（不是实时命令），则将 `s_pending_ok` 递增，并把线上字节长度（`strlen(cmd)`，其中已包含主机追加的 `'\n'`）压入在途环形缓冲区。

实时命令（`?`、`!`、`~`、`0x18`、……）的 `hasAck()` 返回 `false`，不消耗额度。

---

### `gcodeHostFlowOnAck()`

在收到 `ok` 时调用。将 `s_pending_ok` 递减（下限为 0），弹出环形缓冲区中最旧的条目，并减少 `s_inflight_bytes`。

---

### `gcodeHostFlowOnNack()`

在收到 `error:N` 时调用。额度记账方式与 `gcodeHostFlowOnAck()` 相同 —— `error:N` 是**恰好一行的负向确认**，会释放一个额度。流中止（停止作业、注入停止脚本）由主机负责。

---

### `gcodeHostFlowOnError()` *(internal linkage)*

调用 `gcodeHostFlowReset()`。由主机在检测到超时或链路丢失时调用。

---

## 线程安全模型

```mermaid
graph LR
    HT["GCode 主机任务\n（核心 0）"]
    PT["排料 / 紧急路径\n（任意任务）"]
    MU["s_flow_mutex\n（pthread 叶互斥锁）"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "重置" --> MU
```

`s_flow_mutex` 是一个**叶互斥锁**：在获取它时不会持有项目中的其他锁。在该锁保护下执行的唯一工作是整数运算、一次 `millis()` 读取以及日志调用——没有内存分配、没有 I/O、没有 FreeRTOS API。

该互斥锁防止了 §2.15 中的竞态：若 `gcodeHostFlowReset()` 在主机任务确认（ack）过程中由 purge 路径到达，否则会将已归零的计数器再次递减，或使 `s_inflight_bytes` 与 `s_pending_ok` 不一致。

---

## 数据流——行生命周期

```mermaid
sequenceDiagram
    participant HOST as GCode 主机任务
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as CNC 控制器

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt 闸门开启 - 允许发送
        HOST->>CNC: 发送 cmd\n（通过传输层）
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true（正常行）
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: 进入 wait_for_ack？

        CNC-->>HOST: "ok" 或 "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: 主机将流设置为错误状态
        end
    else 闸门已关闭 - yield
        HOST->>HOST: 保存到 _flow_pending_line\nyield → ready_to_read_cursor
    end
```

---

## 在途环形缓冲区内部机制

该环形缓冲区记录每一条未确认行的线路字节长度，使硬件 RX 窗口门控不依赖过时的 `|Bf:|` 报告。

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`** —— 在 `(head + count) % kInFlightRingSize` 处追加。环形缓冲区溢出（本不应发生——环形缓冲区大于 `max_in_flight`）会用 `esp3d_log_e` 记录日志，并跳过该槽位，而不是悄悄破坏 `s_inflight_bytes`。
- **`inflight_pop()`** —— 从 `head` 移除，推进 `head`，并从 `s_inflight_bytes` 中减去释放的长度。在空环形缓冲区上静默不执行任何操作。
- 两个辅助函数都是 `static`（文件内部），必须在 `s_flow_mutex` 保护下调用。

---

## 门控与主机状态机的交互

流控模块不驱动状态机；它是一个纯粹的门控，只在 `send_gcode_command`（TX 路径）和 `_parseResponse`（RX 路径）这两个固定点被调用。

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : 读取 G-code 行

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\n或 single_command 始终等待
    send_gcode_command --> ready_to_read_cursor : 闸门打开，额度可用

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : 闸门打开
        check_gate --> yield_pending : 闸门关闭
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : 保存 _flow_pending_line\n返回 ready_to_read_cursor
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : 超时 → OnError() → Reset()
```

`yield_pending` 分支是防止活锁的机制。没有它，不可中断的 `send_gcode_command` 状态在规划器满时会永远阻塞——用于刷新 `|Bf:|` 的 `?` 状态轮询脚本在状态机卡在该状态时永远无法运行。

---

## 与 `none` 目标存根的关系

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` 为所有公共函数提供空的空操作。`gcodeHostFlowReset()` 是空函数体。`none` 处理器的 `hasAck()` 无条件返回 `true`，因此所有发送都会成功，无需任何额度跟踪。为 `TARGET_FW_NONE` 选用（无头 / CI 构建测试配置）。

---

## 日志约定

所有日志调用都使用 `esp3d_log`（标准详细日志，始终编译）。在调试（bring-up）阶段，日志在正常的 `idf.py monitor` 会话中保持可见。

| 日志标签 | 频率 | 内容 |
|---|---|---|
| `Flow sent` | 每条发送的行 | `pending`、`bf`、`rx`、`inflight_bytes`、`ack` 标志 |
| `Flow ack` | 每收到一次 `ok` | `pending`、`bf`、`rx`、`inflight_bytes` |
| `Flow nack` | 每收到一次 `error:N` | `pending`、`inflight_bytes` |
| `Flow block` | 限流——每 500 ms 最多 1 条 | 原因字符串、行长度、所有计数器 |
| `Flow reset` | 复位时若 `pending_ok > 0` | 之前的 `pending_ok` 值 |
| `Flow error` | 调用 `gcodeHostFlowOnError()` 时 | 固定字符串 |

流式传输验证通过后若要屏蔽流控日志，只需在 `esp3d_gcode_host_flow.cpp` 中把 `esp3d_log(` 改名为 `esp3d_log_d(`。参见 [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。

---

## 性能约束

- **每行无堆分配**。所有状态都是静态的（环形数组 + 普通整数）。
- **`gcodeHostFlowCanSendLine()` 内不做字符串解析**。处理器维护由 `processStatus()` 更新的整数缓存（`_stream_planner_blocks`、`_stream_rx_bytes`）。
- 每行的门控开销：一次 `pthread_mutex_lock` + 四次整数比较 + 一次 `pthread_mutex_unlock`。相对于 10 ms 的主机节拍和传输 I/O 延迟可以忽略不计。
- `kInFlightRingSize`（8）必须严格大于固件的 `getStreamMaxInFlight()`（当前为 4）。如果提高 `max_in_flight`，请相应增大环形缓冲区大小。
- 本模块禁止使用虚方法、`std::function` 和每行堆分配——参见 `gcode_host_architecture.md` §"Performance rules"。

---

## 另见

| 文档 | 关系 |
|---|---|
| [`gcode_host.md`](gcode_host.md) | 完整的 gcode_host 模块：调度器、队列系统、流式数据结构、状态机 |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 分层表、CMake 选择、3D 打印机未来、性能规则 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 状态机细节、ACK/超时/保活、门控让出的活锁修复、恢复时的游标回退 |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | FluidNC 处理器——`processStatus()`、`hasAck()`、`getStreamMaxInFlight()`、缓冲区缓存 |
| [`cnc_grblhal.md`](cnc_grblhal.md) | grblHAL 处理器——相同接口，不同的 RX 缓冲区大小（1024 B） |
| [`cnc_grbl.md`](cnc_grbl.md) | GRBL 处理器 |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 紧急旁路（`_forwardUrgent`）——为什么高优先级流量从不调用流控函数 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输生命周期；`gcodeHostFlowReset()` 如何融入连接丢失恢复 |
