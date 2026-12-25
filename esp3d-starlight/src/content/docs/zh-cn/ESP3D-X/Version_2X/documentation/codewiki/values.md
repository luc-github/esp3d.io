---
title: "ESP3DValues — 可观察状态总线"
---

# ESP3DValues — 可观察状态总线

`ESP3DValues` 是 ESP3D-TFT 固件的核心响应式状态系统。  
它实现了**发布-订阅（pub/sub）模式**，将 CNC 固件的数据生产者（传输层、GCode 处理器）与 UI 消费者（屏幕、组件）解耦——无需轮询、完全线程安全，并且内存占用专为 ESP32 受限的堆空间而设计。

---

## 目录

1. [目的](#1-目的)
2. [架构概述](#2-架构概述)
3. [数据结构](#3-数据结构)
4. [内存布局](#4-内存布局)
5. [数值目录](#5-值目录)
6. [生命周期](#6-生命周期)
7. [核心操作](#7-核心操作)
8. [更新流程](#8-更新流程)
9. [订阅模型](#9-订阅模型)
10. [线程安全模型](#10-线程安全模型)
11. [组件集成映射](#11-组件集成图)
12. [配置常量](#12-配置常量)
13. [相关文档](#13-相关文档)

---

## 1. 目的

`ESP3DValues` 解决一个特定的问题：**如何在不轮询、不产生竞争、且不耗尽 ESP32 堆内存的前提下，把快速变化的 CNC 机器状态（位置、速度、状态）从后台传输任务传递到 LVGL UI 任务。**

关键设计承诺：

- **事件驱动**——没有任何任务轮询数值；所有更新都通过 `set_value()` → `handle()` → 回调流转
- **LVGL 安全**——所有订阅者回调仅在 LVGL 任务（核心 1）中触发，因此可以直接更新控件，无需额外的同步
- **节省内存**——定义存放在 Flash（RODATA）中，运行时缓冲区是一块连续的堆内存，订阅者使用带函数指针的扁平池，而不是 `std::function`
- **防死锁**——回调始终在内部互斥锁释放_之后_调用，因此在回调中重入调用 `set_value()` 或 `unsubscribe()` 不会造成死锁

---

## 2. 架构概述

```mermaid
graph TB
    subgraph Producers["生产者（后台任务）"]
        GH["GCode 处理器\n（target/cnc/*）"]
        NET["网络 / 传输\n（Serial、BT、Socket、WS）"]
        UPD["更新服务"]
    end

    subgraph ValuesModule["ESP3DValues 模块\n（main/modules/values/）"]
        SV["set_value()\n队列更新"]
        Q["更新队列\n（循环，30 个槽位）"]
        RT["运行时缓冲区池\n（DRAM - 单次 malloc）"]
        DEF["静态定义\n（Flash / RODATA）"]
        SUB["订阅者池\n（48 个槽位，链表）"]
        H["handle()\n出队 → 通知"]
    end

    subgraph Consumers["消费者（LVGL 任务 - 核心 1）"]
        UI["界面屏幕与组件"]
        AM["活动监视器"]
    end

    GH -->|set_value| SV
    NET -->|set_value| SV
    UPD -->|set_value| SV
    SV --> Q
    DEF -.->|定义大小与初始化| RT
    Q -->|dequeue| H
    H -->|write| RT
    H -->|快照回调| SUB
    H -->|调用回调| UI
    H -->|调用回调| AM
    RT -.->|get_value| UI
```

## 3. 数据结构

### `ESP3DValuesDefinition`（Flash / RODATA）

每个值的编译期描述。以 `const` 数组形式存储在 Flash 中——永远不会复制到 DRAM。

| 字段 | 类型 | 描述 |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | 该值的唯一标识符 |
| `type` | `ESP3DValuesType` | 数据类型（`byte_t`、`integer_t`、`string_t`、`float_t`） |
| `size` | `size_t` | 值字符串的最大字节长度（不含结束符） |
| `initial_value` | `const char*` | 指向 Flash 中的字符串字面量，用于初始化和 `clear()` |

### `ESP3DValueRuntime`（DRAM）

每个值的运行时状态。`value` 指针指向唯一的 `_buffer_pool` 分配区——无需为每个值单独 `malloc`。

| 字段 | 类型 | 描述 |
|-------|------|-------------|
| `value` | `char*` | 指向缓冲区池的指针；始终以 NUL 结尾 |

### `ESP3DValuesUpdate`（DRAM——队列）

循环更新队列中的一个槽位。同时最多存在 30 个条目。

| 字段 | 类型 | 描述 |
|-------|------|-------------|
| `index` | `ESP3DValuesIndex` | 正在更新的是哪个值 |
| `value[128]` | `char[]` | 新的值字符串（最大 `MAX_VALUE_LENGTH`） |
| `action` | `ESP3DValuesCbAction` | `Add`、`Delete`、`Clear` 或 `Update` |

### SubscriptionSlot（DRAM——内存池）

扁平订阅者池中的一个条目。为每个值构成一个侵入式单链表。

| 字段 | 类型 | 大小 | 描述 |
|-------|------|------|-------------|
| `callback` | `callbackFunctionPtr_t` | 4 B | 原始函数指针——避免 `std::function` 的开销 |
| `next_slot` | `int8_t` | 1 B | 该值链表中的下一个槽位（`-1` 表示结束） |
| `in_use` | `bool` | 1 B | 内存池分配标志 |
| _(填充)_ | — | 2 B | 对齐，总计 8 B |

### 回调签名

```c
typedef bool (*callbackFunctionPtr_t)(
    ESP3DValuesIndex    index,   // Which value changed
    const char*         value,   // New value string
    ESP3DValuesCbAction action   // What happened (Update / Add / Delete / Clear)
);
```

---

## 4. 内存布局

```mermaid
block-beta
    columns 2
    block:flash["Flash / RODATA"]:2
        defs["static_values_definitions[]\nESP3DValuesDefinition × N\n（索引、类型、大小、init_val 指针）"]
        inits["字符串字面量\n'0.000'、'?'、'idle'、…"]
    end
    block:dram["DRAM - 堆"]:2
        rtarr["_runtime_values[]\nESP3DValueRuntime × N\n（仅 char* 指针）"]
        pool["_buffer_pool\n单次 malloc - 所有值字符串\n连续存放、以 NUL 结尾"]
        subpool["_subscriber_pool[]\nSubscriptionSlot × 48"]
        firstsub["_first_subscriber[]\nint8_t × N\n（每个值的链表头）"]
        queue["_update_queue[]\nESP3DValuesUpdate × 30"]
    end
```

**单块池分配**是关键的设计选择：`initialize()` 不是为每个值各调用一次 `malloc`，而是先计算所需的总缓冲区大小（所有 `definition.size + 1` 之和），一次性分配，然后在其内部分配内部指针。这在已经十分紧张的 ESP32 堆上最大限度地减少了堆碎片。

---

## 5. 值目录

值在三个文件中通过 **X-macro 模式**声明。`ESP3D_VAL_DEF(name, type, size, init)` 宏在每次 include 之前被重新定义——在 `esp3d_values_list.h` 中作为枚举项，在 `esp3d_values.cpp` 中作为定义表的一行——因此同一批 `.inc` 文件可以同时服务两种用途而无需重复。

### 5.1 核心值（`esp3d_values.cpp` —— 始终存在）

| 索引 | 类型 | 大小 | 初始值 | 说明 |
|-------|------|------|------|-------------|
| `connection_status` | string | 16 | `"?"` | 传输连接状态（`U`/`T`/`C`/`?`/`A`） |
| `server_status` | string | 16 | `"?"` | CNC 服务器可达性 |
| `firmware_status` | string | 128 | `"?"` | 来自固件的原始机器状态字符串 |
| `orientation` | string | 1 | `"0"` | 屏幕旋转 / 方向 |
| `target_fw_info` | string | 32 | `"?"` | 目标固件版本摘要 |
| `local_message_history` | string | 128 | `""` | 手持控制器本地系统消息（资源/主题警告） |
| `critical_alert` | string | 128 | `""` | 在 UI 之外（gcode 主机任务）触发的严重警报：`"<kind>[:<details>]"`（例如 `overflow:free=… largest=…`）会在当前屏幕顶层打开严重警报；为空表示已清除。参见 [firmware_status.md](firmware_status.md#critical-alert-criticalalert)（a14） |

#### 条件核心值

| 索引 | 构建条件 | 说明 |
|-------|-----------------|-------------|
| `status_bar_label` | `ESP3D_HAS_STATUS_BAR` | 状态栏中显示的标签 |
| `current_ip` | `ESP3D_WIFI_FEATURE` | 当前 WiFi IP 地址 |
| `socket_server_status` | `ESP3D_SOCKET_SERVER_FEATURE` | Telnet 服务器状态：`S` 客户端，`X` 无，`F` 认证失败，`.` 已停止（大小 2，初始值 `.`）。在 a14 之前，它在索引枚举中已声明，但定义中缺失，因此每次 `set_value()` 都会失败 |
| `update_progress` | `ESP3D_UPDATE_FEATURE` | OTA/SD 更新进度 `0`–`100` |
| `update_status` | `ESP3D_UPDATE_FEATURE` | 人类可读的更新状态消息 |

### 5.2 CNC 系统值（`esp3d_system_values_defs.inc`）

在**所有** CNC 固件目标（grbl、grblHAL、FluidNC）之间共享。

| 分组 | 索引 | 说明 |
|-------|---------|-------|
| 机器位置（MPos） | `position_mx/my/mz/ma/mb/mc` | 来自状态报告 |
| 工作位置（WPos） | `position_wx/wy/wz/wa/wb/wc` | 来自状态报告 |
| 工作坐标偏移（WCO） | `wco_x/y/z/a/b/c` | 来自状态报告 |
| 速度 | `feed_rate`、`spindle_speed`、`rapid_rate` | 实时速率 |
| 倍率覆盖 | `feed_override`、`rapid_override`、`spindle_override` | 百分比值 |
| 机器状态 | `pin_states`、`accessory_states`、`homed_state`、`tool_length_ref` | 实时引脚/附件状态 |
| 规划缓冲区 | `buffer_blocks`、`buffer_bytes` | 可用规划容量 |
| 解析器状态 | `parser_state`、`current_unit` | 来自 `$G` 的模态状态；`current_unit`：`"0"`=mm，`"1"`=in |
| 作业 | `job_status`、`job_progress`、`job_duration`、`job_filename`、`job_total_lines`、`job_current_line` | GCode 流式传输进度 |
| 其他 | `axis_count`、`axis_names`、`probe_status`、`last_error_status`、`message_history` | 轴配置、探测结果、错误历史 |
| 固件信息 | `fw_version`、`board_name`、`fw_has_sd`、`fw_has_mpg` | 启动时从 `$I` / 欢迎序列中填充 |

### 5.3 目标特定值（`esp3d_target_values_defs.inc`）

每个固件目标都在 `main/target/cnc/<fw>/` 中提供自己的 `.inc` 文件。

#### grbl / grblHAL

| 索引 | 说明 |
|-------|-------------|
| `firmware_file_entry` | 固件文件列表过程中的当前文件项 |
| `planner_blocks` | 规划缓冲区深度（grbl 与 grblHAL 的格式不同） |
| `homing_cycle_x/y/z/a/b/c` | 各轴回零循环能力标志 |
| `homing_single_x/y/z/a/b/c` | 各轴单轴回零支持标志 |

#### FluidNC / none

`main/target/cnc/fluidnc/` 和 `main/target/none/` 通过相同的 `.inc` 机制提供各自的目标特定值。

---

## 6. 生命周期

```mermaid
stateDiagram-v2
    [*] --> Constructed : ESP3DValues() - 互斥锁初始化
    Constructed --> Initialized : initialize()
    note right of Initialized
        分配：
          _runtime_values[]
          _buffer_pool（单次 malloc）
          _subscriber_pool[]
          _first_subscriber[]
        将所有值设为 initial_value
    end note
    Initialized --> Running : 每个 LVGL tick 都会调用 handle()
    Running --> Running : set_value() / subscribe() / unsubscribe()
    Running --> Cleared : clear() - 将所有值重置为 initial_value
    Cleared --> Running : 正常恢复
    Running --> Destroyed : ~ESP3DValues()
    note right of Destroyed
        unsubscribe_all()
        free(_buffer_pool)
        free(_runtime_values)
        free(_subscriber_pool)
        free(_first_subscriber)
        pthread_mutex_destroy()
    end note
    Destroyed --> [*]
```

---

## 7. 核心操作

### `initialize()`

必须在调用任何其他方法之前调用一次。它分配四个堆内存块（运行时值数组、缓冲区池、订阅者池、首个订阅者索引数组），根据 Flash 定义初始化所有值，并重置更新队列。

### `handle()`

在每个 tick 由 LVGL 任务调用（通过 `UIManager` / `tft_ui_task`）。它逐条处理循环更新队列。对于每一条：

1. 获取互斥锁
2. 从队列中取出一个 `ESP3DValuesUpdate`
3. 将新值写入缓冲区池（仅当它与当前值不同时——**变更检测**；未变化的值不会通知，流值除外，见下文）
4. 将订阅者链表快照到本地栈数组中
5. 释放互斥锁
6. 在互斥锁之外调用所有已快照的回调

### `set_value(index, value, action)`

线程安全；可以从任何 FreeRTOS 任务调用。它获取互斥锁，检查队列中是否已存在相同索引的待处理条目（如果存在，则就地**替换**该条目，而不是追加），然后入队。如果队列已满（30 条），返回 `false`。

**对订阅者的影响（陷阱）：**
- 仅变更通知：状态机发送命令后，等待一个它*可能已经*拥有的值（例如 `?` 之后的 `firmware_status == "IDLE"`），将永远不会收到回调。请先用 `get_value(index, buf, size)` 读取当前值（参见探测屏幕的 `startProbeSequence()`）。
- 合并：一个短暂的中间值（例如两个 `IDLE` 之间的 `RUN`）可能在 `handle()` 运行之前就在队列中被覆盖，从而永远无法被看到。

### 流式值（`is_stream_value()`）

每个固件行携带一次更新的值（目前是 `firmware_file_entry`、SD 列表条目）会绕过上述两种机制：它们永远不会与待处理的队列条目合并，即使与上一个值相同也会发出通知——否则一连串的列表行只会保留最后一行，而重复的行也会丢失。

### 触发值（`is_trigger_value()`）

仅用作**通知触发器**的值（目前是 `message_history` 和 `local_message_history`：其值是最后一条消息文本，订阅者从其提供方重新读取完整历史）只绕过变更检测：即使与上一个值相同也会发出通知（同一条固件消息收到两次仍然是一条新的历史记录，否则固件状态屏幕的列表就不会刷新），但它们仍会在队列中合并（一次刷新可覆盖任意数量的新条目）。

### `set_value_wait(index, value, max_wait_ms = 500, action)`

与 `set_value()` 相同，但当队列已满时，它会以 10 ms 为步长等待（在 `FREERTOS_HZ=100` 时为 1 个 tick），最多等待 `max_wait_ms` 让 `handle()` 排空队列，而不是丢弃该更新（115200 波特率下的列表突发，约每行 3 ms，可能超过 UI 循环的处理速度，而 UI 循环最多每约 100 ms 才排空一次队列）。FluidNC / grblHAL 的 gcode 处理器用它来处理 `firmware_file_entry`。**不得在运行 `handle()` 的任务（UI 任务）中调用**：它会一直等待自己，直到超时。

### `get_value(index)` _（旧版——不安全的指针）_

返回指向实时内部缓冲区的直接指针。速度快，但指针所指的内容可能并发变化。仅在从 LVGL 任务（即运行 `handle()` 的同一任务）调用时才安全。

### `get_value(index, out_buffer, out_size)` _（安全副本）_

获取互斥锁，将当前值复制到调用方的缓冲区，然后释放。在 LVGL 任务之外的任何任务中，都优先使用这种方式。

### `subscribe(index, callback)` / `unsubscribe(index, callback)`

两者都是线程安全的。`subscribe` 会去重（如果该回调已注册，则静默返回 `true`）。`unsubscribe` 遍历给定索引的链表并释放对应的池槽。`unsubscribe_all()` 以原子方式重置整个池。

---

## 8. 更新流程

```mermaid
sequenceDiagram
    participant T as 传输任务<br/>（核心 0）
    participant V as ESP3DValues
    participant Q as 更新队列
    participant L as LVGL 任务<br/>（核心 1）
    participant CB as 屏幕回调

    T->>V: set_value(index, "1.234", Update)
    V->>V: 锁定互斥量
    V->>Q: 扫描重复索引
    alt 发现重复项
        V->>Q: 替换现有条目中的值
    else 无重复项且队列未满
        V->>Q: 将新的 ESP3DValuesUpdate 加入队列
    end
    V->>V: 解锁互斥量

    loop 每个 LVGL 节拍
        L->>V: handle()
        V->>V: 锁定互斥锁
        V->>Q: 取出下一个更新
        V->>V: 比较新值与当前值
        alt 值确实发生了变化
            V->>V: strncpy 复制到缓冲区池
            V->>V: 将订阅者链快照到本地数组
        end
        V->>V: 解锁互斥锁
        alt 值确实发生了变化
            loop 遍历每个已快照的回调
                V->>CB: callback(index, new_value, action)
                CB->>CB: 更新 LVGL 控件<br/>（安全 —— 始终在 LVGL 任务中执行）
            end
        end
    end
```

---

## 9. 订阅模型

每个值索引都有自己的 **侵入式单链表**，由 `SubscriptionSlot` 条目组成，全部取自一个共享的扁平池，总共 48 个槽位。

```mermaid
graph LR
    FS["_first_subscriber[pos_A]\n= 槽位 3"]
    FS --> S3["槽位 3\ncb: onPositionUpdate\nnext: 7"]
    S3 --> S7["槽位 7\ncb: onJogUpdate\nnext: -1（结束）"]

    FS2["_first_subscriber[pos_B]\n= 槽位 1"]
    FS2 --> S1["槽位 1\ncb: onStatusUpdate\nnext: -1（结束）"]

    FREE["空闲槽位\nin_use=false\n槽位 0、2、4、5…"]
```

**订阅：**

1. 查找 `pos = get_index_position(index)`
2. 遍历 `_first_subscriber[pos]` 处的链表，检测重复项
3. `allocate_slot()` —— 在池中找到第一个 `in_use == false` 的槽位
4. 设置 `callback`，插入到链表头部

**取消订阅：**

1. 遍历给定索引对应的链表
2. 修改 `prev.next_slot`，把找到的槽位从链中摘除
3. `free_slot()` —— 标记为未使用，清除回调

**调用前先做快照模式**（在 `handle()` 中）：
在持有互斥锁期间，订阅者链表会被快照到一个局部栈数组中。随后在互斥锁释放之后再调用回调。这样可以避免两类缺陷：

- **死锁**：回调中调用 `set_value()` 重新进入 `ESP3DValues`，会再次获取同一个非递归互斥锁
- **ABA / 遍历失效**：回调在链表遍历过程中调用 `unsubscribe()`

---

## 10. 线程安全模型

```mermaid
graph LR
    T0["核心 0 任务\n传输 / GCode 处理程序"] -->|"set_value()\n获取互斥锁"| MTX["pthread_mutex_t\n_mutex"]
    T1["核心 1 LVGL 任务\nhandle() / get_value 安全"] -->|"handle() / get_value（安全）\n获取互斥锁"| MTX
    MTX --> SHARED["缓冲区池\n更新队列\n订阅者池"]
```

| 关注点 | 机制 |
|---------|-----------|
| 队列写入/读取竞争 | `pthread_mutex_t` 保护所有队列读写操作 |
| 缓冲区写入/读取竞争 | 在 `handle()` 中的 `strncpy` 期间持有互斥锁，并使用安全的 `get_value()` |
| 回调重入 / 死锁 | 订阅者列表在互斥锁**内**做快照；回调在**锁外**触发 |
| 通知期间订阅者列表的 ABA 问题 | 在回调触发之前完成快照；调用期间不做实时遍历 |
| LVGL 线程安全 | `handle()` 仅从 LVGL 任务调用；因此所有回调都在核心 1 上运行 |

> ⚠️ **关键规则**：只能从 LVGL 任务调用 `handle()`。订阅者回调中更新 UI 控件之所以安全，正是因为保持了这一不变量。违反它会造成本 LVGL 数据损坏。

---

## 11. 组件集成图

### 生产者 —— 通过 `set_value()` 写入值

| 组件 | 来源模块 | 写入的值 |
|-----------|---------------|----------------|
| `ESP3DGCodeHandlerService` | [CNC 固件集成](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 所有 CNC 系统值 + 目标值（位置、状态、倍率覆盖、作业进度…） |
| `ESP3DSerialClient`, `ESP3DBTSerialClient`, `ESP3DBTBleClient`, `ESP3DSocketClient`, `ESP3DUsbSerialClient` | [通信传输](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `connection_status`, `server_status` |
| `ESP3DNetwork` | [网络与 Web 服务](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `current_ip`, `connection_status` |
| `ESP3DUpdateService` | 存储与配置 | `update_progress`, `update_status` |
| `UIManager` | [UI 框架](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `orientation`, `firmware_status`, `local_message_history` |

### 消费者 —— 通过 `subscribe()` 注册，在回调中响应

| 屏幕 / 组件 | 订阅的值 | 用途 |
|--------------------|------------------|---------|
| `status_screen` | 位置、倍率覆盖、作业状态、进给/主轴、规划器缓冲区、引脚、连接 | 主 CNC 状态显示 |
| `jog_screen` | 位置、连接、引脚、规划器缓冲区、轴数 | 点动显示与安全互锁 |
| `probe_screen` | 位置、连接、固件状态、引脚、探测状态、轴数 | 探测流程 |
| `firmware_status_screen` | `firmware_status`, `message_history` | 原始固件消息日志 |
| `connection_status_screen` | `connection_status`, `socket_server_status` | 传输/服务器状态指示覆盖层 |
| `files_screen` | `firmware_status`, `firmware_file_entry` | 来自固件的文件列表 |
| `update_screen` | `update_progress`, `update_status` | OTA/SD 更新进度条 |
| `main_screen` | `connection_status` | 导航锁定指示 |
| `information_screen` | `fw_version`, `board_name`, `axis_count`, `axis_names`, 所有系统信息 | 固件与机器信息显示 |
| `change_tool_screen` | `connection_status`, `firmware_status`, `parser_state` | 换刀流程状态 |
| `activity_monitoring` | `server_status` | 活动超时跟踪 |

### 由 `handle()` 调用

`handle()` 由 `tft_ui_task` → `UIManager::handle()` 在每个 LVGL 定时器节拍调用。  
完整的 UI 任务循环与系统初始化请参见 [`esp3d_core.md`](esp3d_core.md)。

```mermaid
graph LR
    TICK["FreeRTOS LVGL 节拍"] --> UI["UIManager::handle()"]
    UI --> VAL["esp3dXValues.handle()"]
    VAL --> CB["屏幕回调\nLVGL 控件更新"]
```

---

## 12. 配置常量

定义于 `main/modules/values/esp3d_values.h`：

| 常量 | 值 | 用途 |
|----------|-------|---------|
| `MAX_TOTAL_SUBSCRIBERS` | `48` | 所有值共享的订阅槽总数。相比 a14 中的 38 已提升：预算 = 常驻订阅者（连接/固件状态组件、关键告警、活动监控：约 6 个）+ 同一时刻存活的最大屏幕（CNC 点动屏幕：含 WCS 徽标/按钮时为 33 个）。取值为 38 时，点动屏幕的订阅会失败，回零按钮缺失。每个槽的开销：8 字节堆内存 + 4 字节 LVGL 任务栈（`handle()` 快照） |
| `MAX_VALUE_LENGTH` | `128` | 更新队列中缓冲的最大字符串长度 |
| `MAX_UPDATE_QUEUE_SIZE` | `30` | 待处理更新的环形队列容量 |
| `INVALID_SLOT_INDEX` | `-1` | 哨兵值：链表结束 / 无订阅者 |

> **容量设定指引：**
>
> - 如果 `subscribe()` 返回 `false`，请增大 `MAX_TOTAL_SUBSCRIBERS`。
> - 如果日志显示 "Update queue full"，请增大 `MAX_UPDATE_QUEUE_SIZE`。
> - 这两个常量都在 `uint8_t` / `int8_t` 范围内；请保持它们较小，以符合 ESP32 堆内存与结构体大小的限制。
> - `MAX_VALUE_LENGTH`（队列缓冲区）与定义表中每个值的 `size` 无关；即使定义允许更长的值，超过 128 字节的值在队列中也会被截断。

---

## 13. 相关文档

| 文档 | 相关性 |
|----------|-----------|
| [`esp3d_core.md`](esp3d_core.md) | 核心平台、`ESP3DX::begin()`、系统初始化与 LVGL 任务 |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 各传输层如何设置 `connection_status` 与 `server_status` |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode 处理器如何解析固件响应并写入 CNC 值 |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 在作业流式传输期间驱动值更新的状态机 |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 屏幕如何订阅值并响应回调 |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 与屏幕创建/销毁绑定的订阅/取消订阅生命周期 |
| [`esp3d_log.md`](esp3d_log.md) | values 模块中全程使用的日志宏（`esp3d_log`、`esp3d_log_e`） |
