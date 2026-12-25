---
title: "串口客户端模块"
---

# 串口客户端模块

## 简介

**串口客户端（Serial Client）** 模块（`main/modules/serial/`）实现了基于 UART 的硬件串口传输，用于 CNC 机床通信。它是默认手持控制器配置（串口/USB CNC + WiFi 远程）中的主 CNC 链路，手持控制器通过直连 UART 与 CNC 控制器（FluidNC、grbl、grblHAL）通信。

该模块提供了一个全双工、面向行的 UART 通道，一个双向消息队列（使用共享的 `ESP3DClient` 基础设施），一个自动连接握手，一个周期性 ping/不活动超时机制，以及运行期用于改变波特率和交换 RX/TX 引脚的控制功能。

> **构建模型说明：** 同一时间只有一个 CNC 传输通道处于活动状态。当 `SOCKET_CLIENT_SERVICE` 为 OFF（默认值）时，串口即为 CNC 链路。完整的传输选择模型参见 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)，内存约束参见[功能资源矩阵](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架构概述

```mermaid
graph TB
    subgraph "串口客户端模块"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>FreeRTOS 任务</small>"]
    end

    subgraph "核心平台"
        BASE["ESP3DClient（基类）<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "CNC 集成"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "ESP-IDF UART 驱动"
        UART["uart_driver / GPIO"]
    end

    subgraph "UI / 显示"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## 文件参考

| 文件 | 角色 |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | 配置结构体 `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | 类声明 `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | 实现 + FreeRTOS 任务 |

---

## 核心组件

### `esp3d_serial_config_t`

定义于 `esp3d_serial_config.h`。它把全部 UART 驱动参数集中到一个结构体中，使客户端可以被（重新）配置，而无需把常量分散到代码各处。

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

唯一的全局实例 `esp3dSerialConfig` 在编译期由 `serial_def.h` → `board_config.h` 中定义的开发板专用宏（`UART_PORT_IDX`、`UART_RX_PIN`、`UART_TX_PIN` 等）填充。随后 `loadSettings()` 在运行时从 NVS 覆盖 `baud_rate` 和 `swap_rx_tx`。

---

### `ESP3DSerialClient`

声明于 `esp3d_serial_client.h`，继承自 `ESP3DClient`（参见 [`esp3d_core.md`](esp3d_core.md)）。

#### 类图

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### 关键成员作用

| 成员 | 类型 | 用途 |
|---|---|---|
| `_started` | `bool` | UART 驱动已安装，RX 任务正在运行 |
| `_active` | `bool` | 已启用处理。`disconnect()` 之后为 `false`，`reconnect()` 之后为 `true` |
| `_init_command_sent` | `bool` | 已向 CNC 发送初始化握手；在超时/重连/断开时重置 |
| `_ping_command_sent` | `bool` | 已发出 Ping（仅作信息用途；用于保护 ping 跟踪） |
| `_data` | `uint8_t*` | 原始读取缓冲区 —— `uart_read_bytes()` 的直接输出 |
| `_buffer` | `uint8_t*` | 行组装缓冲区 —— 累积字节直到遇到 `\n`/`\r` 或缓冲区满 |
| `_bufferPos` | `size_t` | `_buffer` 中当前的写入位置 |
| `_config` | ptr | 指向活动配置结构体的指针（指向 `esp3dSerialConfig`） |
| `_xHandle` | `TaskHandle_t` | `esp3d_serial_rx_task` 的句柄；任务在自删除前将其清空 |

---

## 生命周期管理

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as ESP-IDF UART 驱动
    participant Task as esp3d_serial_rx_task
    participant CNC as CNC 控制器

    System->>Client: begin()
    Note over Client: 若未使用 BT 则释放其内存
    Client->>Client: loadSettings() → NVS 波特率/交换
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true，_active=true
    Client->>Task: esp3d_task_create_pinned()

    loop 当 started() 为真时
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: 原始字节
            Client->>Client: 组装成行 → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: 最多等待 500 ms 让任务退出
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer)，销毁互斥锁
```

### `begin()`

1. **BT 内存释放** —— 如果未选择 `ESP3D_BT_SERIAL_FEATURE` 和 `ESP3D_BT_BLE_FEATURE` 中的任何一个，则释放 BT 控制器内存（可回收约 70 KB DRAM）。
2. **队列容量设置** —— RX 最大 4 KB（非 CNC 输出为 2 KB），TX 最大 4 KB（以便在 115 200 波特率下一次缓存完整的 `[ESP0]` 帮助输出）。
3. **`loadSettings()`** —— 从 NVS 读取 `esp3d_baud_rate` 和 `esp3d_swap_rx_tx`；遇到无效值时回退到默认值。
4. **缓冲区分配** —— 两个 `malloc()` 块，每块 `rx_buffer_size` 字节；分配失败时中止，并记录空闲堆大小和最大空闲块。
5. **互斥锁初始化** —— 为 RX 队列和 TX 队列分别创建 `pthread_mutex_t`。
6. **UART 驱动安装** —— 使用 `uart_driver_install()`，环形缓冲区加倍以留出余量。
7. **引脚配置** —— `_configure_uart_pins()` 处理可选的交换。
8. **任务创建** —— 在配置的核心上调用 `esp3d_task_create_pinned()`。
9. **初始状态** —— 如果串口是输出客户端，则通过 `ESP3DValues` 设置 `connection_status = "T"`（正在连接）。

### `end()`

以相反顺序优雅地关闭：通过清除 `_started` 向任务发信号，最多等待 500 ms 让任务自行删除（任务会在 `vTaskDelete(NULL)` 之前调用 `resetTaskHandle()`），若任务停滞则强制删除，销毁互斥锁（将基类指针置空，以防止重新进入时出现失效互斥锁的未定义行为），卸载 UART 驱动，最后释放缓冲区。

### `disconnect()` / `reconnect()`

| 操作 | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true`（抑制重新初始化） | `false`（允许重新初始化） |
| UART RX 环形缓冲区 | 已清空 | 已清空 |
| 客户端 RX 队列 | 已清空 | 已清空 |
| 客户端 TX 队列 | **已清空** | 未清空 |
| `connection_status` | `"?"` | `"T"`（正在连接） |
| 立即 ping | — | 是（通过 `sendPingCommand()`） |

`disconnect()` 会清空 TX 队列，以防止无人值守的目标上残留的流/脚本数据超时。`reconnect()` 由界面中的重试按钮调用 —— 它会先清空残留的 RX 数据，然后立即发送一个 ping，使 CNC 无需等待最长 10 秒的周期性 ping 定时器即可响应。

---

## 连接状态机

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : 收到有效数据\nsendInitCommand() 触发\nGCode 处理器确认身份
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : 不活动超时 30 秒\n_init_command_sent 重置
    Connected --> Disconnected : 调用 disconnect()
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : 30 秒超时且未发送初始化\n卡在 T 状态被强制改为问号

    Disconnected --> Connecting : 调用 reconnect()
    note right of Connecting : connection_status = 'T'\n立即发送 ping

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**状态码**（用于 `ESP3DValuesIndex::connection_status`）：

| 代码 | 含义 |
|---|---|
| `"T"` | 正在连接 / 尝试中 |
| `"C"` | 已连接并已识别 |
| `"?"` | 已断开 / 未知 |
| `"U"` | 未初始化（在 `begin()` 之前） |

---

## 数据流

### RX 路径（CNC → 手持控制器）

```mermaid
flowchart TD
    UART_HW["UART 硬件接收"] -->|ISR 填充环形缓冲区| DRIVER["ESP-IDF UART 驱动"]
    DRIVER -->|uart_read_bytes 10 毫秒超时| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|字节循环| ASSEMBLE["在 _buffer 中组装行\n累积直到换行或缓冲区满"]
    ASSEMBLE -->|完整行| FILTER{"BT 噪声过滤\n仅 ESP3D_DISPLAY_FEATURE"}
    FILTER -->|以 DISCONNECT 开头| VALUPDATE["connection_status = 问号\n重置初始化标志"]
    FILTER -->|以 SCANNING 开头| DROP["静默丢弃"]
    FILTER -->|有效行| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["RX 队列\nESP3DClient 双端队列\n最大 4 KB"]
    RXQUEUE -->|在 LVGL 任务上处理| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\n解析响应\n更新显示值"]
    CMD --> RENDER["ESP3DRenderingClient\n如果 target = all_clients"]
```

### TX 路径（手持控制器 → CNC）

```mermaid
flowchart TD
    GCODEHOST["GCode 主机 / UI 命令"] -->|处理消息| TXENQUEUE["enqueueTxByPriority\n高优先级插入队列前端"]
    TXENQUEUE --> TXQUEUE["发送队列\nESP3DClient deque\n最大 4 KB"]
    TXQUEUE -->|在 LVGL 任务中处理| GATE{"canSendData\n_started 与 _active"}
    GATE -->|断开连接后为 false| HOLD["发送被挂起\n等待重新连接"]
    GATE -->|true| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["UART 硬件发送"]
```

**关键设计要点：**
- RX 任务调用 `readSerial()`，它会在 `uart_read_bytes()` 内部阻塞最多 10 ms。没有添加额外的 `vTaskDelay`，以尽量降低 GCode 流式传输期间的 ACK 延迟。
- TX 排空在 LVGL 任务（Core 1）上的 `handle()` 中运行，由 `canSendData()` 控制。这可以防止在 `_active == false` 时排空 TX。
- `handle()` 中的 RX 排空**故意不**受 `_active` 限制，以便在断开连接事件期间仍能处理传入的固件响应。
- 当 RX 队列已满时，`pushMsgToRxQueue()` 会通过立即处理旧消息（`esp3dCommands.process()`）来腾出空间，而不是静默丢弃传入的消息。

---

## Ping 与空闲超时

该机制仅在启用 `ESP3D_DISPLAY_FEATURE` 时编译，并且仅在串口（或 `uart_ext`）为活动输出客户端时运行。

```mermaid
sequenceDiagram
    participant Task as readSerial() 循环
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: 首次调用时 lastActivity 初始化为 millis()
    Note over Task: 首次调用时 lastPing 初始化为 millis()

    loop 每次调用 readSerial()
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms 且 pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt age > 30 000 ms 空闲超时
            alt _init_command_sent == true 表示已连接
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else 初始化从未发送，卡在 T
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = now，为下一周期重新置位
        end
    end

    Note over Task: 收到有效数据会更新 lastActivity
    Note over Task: BT DISCONNECT 噪声会重置初始化标志和状态
```

**常量：**

| 常量 | 值 | 用途 |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | 空闲时自动 ping 之间的间隔 |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | 在此毫秒数内没有有效数据即判定为断开连接。通过 `gcodeHostService.linkSilenceTimeoutMs()`：grblHAL 归零循环（`firmware_status` 为 `HOME`）→ 若归零超时设置更长则采用该设置（grblHAL 在归零期间不输出数据） |

蓝牙模块的 `SCANNING` 行不会更新 `lastActivity`，因此即使接上了会产生周期性输出的蓝牙桥接模块，ping/超时循环仍能正常工作。

---

## 初始化握手

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as CNC 控制器

    Note over Client: 从 CNC 接收到第一条有效数据

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: 例如 FluidNC 使用 dollar-I 加换行符，无目标时为空
        alt 命令非空
            Client->>Client: 构建 ESP3DMessage\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: 通过 UART TX 发送命令
            CNC-->>Client: 身份响应
            Note over Client: GCode 处理器解析响应\n设置 connection_status = 'C'
        else 命令为空
            Client->>Client: _init_command_sent = true
            Note over Client: TARGET_IS_NONE 构建已跳过握手
        end
    else 已发送
        Client->>Client: 空操作
    end
```

---

## 运行时配置

### 波特率更改（`change_baud_rate`）

```mermaid
sequenceDiagram
    participant UI as 设置界面
    participant Client as ESP3DSerialClient
    participant UART as UART 驱动

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: 重置 _init_command_sent 和 _ping_command_sent
    Client->>Client: pthread_mutex_lock rx_mutex 和 tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock tx_mutex 和 rx_mutex
    Client->>UART: uart_get_baudrate() 验证实际波特率
```

重置 `_init_command_sent` 可确保在 CNC 响应后，握手过程会以新的波特率重新执行一次。

### RX/TX 引脚交换（`swap_rx_tx`）

某些线缆接法在物理上将 RX 与 TX 交叉。`swap_rx_tx(bool)` 通过 `esp_rom_gpio_connect_out/in_signal()` 重新分配 GPIO 信号，而无需重新安装 UART 驱动。该设置由设置屏幕保存到 NVS。

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|正常| B["TX 信号接到 tx_pin\nRX 信号接到 rx_pin"]
    C["swap_rx_tx == true"] -->|已交换| D["TX 信号接到 rx_pin\nRX 信号接到 tx_pin"]
    B --> E["gpio_reset_pin 两个物理引脚\nesp_rom_gpio_connect 连接信号\ngpio_set_pull_mode 在逻辑 RX 上设置 PULLUP\n_bufferPos 重置为 0"]
    D --> E
```

`begin()` 和 `swap_rx_tx()` 都会调用 `_configure_uart_pins()`，因此引脚设置始终保持一致。

---

## 内存布局

```mermaid
graph LR
    subgraph "堆 DRAM"
        D1["_data\nrx_buffer_size 字节\n原始 uart_read_bytes 输出"]
        D2["_buffer\nrx_buffer_size 字节\n行组装工作区"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["RX 队列 deque\n最大 4 KB 总负载"]
        TXQ["TX 队列 deque\n最大 4 KB 总负载"]
    end

    subgraph "UART 驱动缓冲区"
        URX["UART RX 环形缓冲区\nrx_buffer_size x 2"]
        UTX["UART TX 环形缓冲区\ntx_buffer_size"]
    end
```

**分配规则（依据 ESP32 内存约束）：**
- `_data` 和 `_buffer` 都在 `begin()` 中通过 `malloc()` 分配。如果任一分配失败，`begin()` 会记录总空闲堆和最大空闲块，然后返回 `false`。
- 缓冲区在 `end()` 中于函数返回前通过 `free()` 释放。
- `rx_buffer_size` 来自 `UART_RX_BUFFER_SIZE * 2`（开发板配置）；UART 驱动的环形缓冲区会再次翻倍（`rx_buffer_size * 2`），为驱动留出余量。
- TX 队列最大为 4 KB，因此完整的 `[ESP0]` 帮助输出（约 2700 字节）可以一次性容纳。在 115 200 波特率下，UART 每 10 ms tick 排空约 115 字节；1 KB 的上限会导致活锁，即每个排空周期释放的字节少于下一个条目添加的字节。
- 有关影响容量决策的堆、碎片以及 WiFi 与 BT 之间的 RAM 权衡，请参阅 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## a14 变更

- **自身应答一次性发送。** 收到的消息会经过 `processRxMsg()`，而 `process()` 首先调用 `sendOwnAnswer()`：对在本链路上收到的命令的长应答（`[ESP400]`、`[ESP0]`、`[ESP740]`…）会一次性写出，而不是溢出 TX 队列。传输写入被抽取到 `writeTxMsg()` 中，与 `handle()` 的 TX 排空共用。
- **低内存准入与丢失行。** 每条收到的行首先经过 `rxAdmit()`（被拒绝的行会被有意丢弃）；分配失败会调用 `esp3d_rx_line_lost()`，未发送给 CNC 的行会调用 `esp3d_tx_line_lost()`（它的 `ok` 永远不会到来，S21）。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的 "Lost Lines, Input Overflow and Resets"。
- **两种角色。** 当串口 / UART Ext 是 CNC 输出时，`isCncLink()` 为真：只有控制器响应，无需认证。否则 UART0 是**命令控制台**：在带认证（且未禁用串口认证）的情况下，其级别由客户端保存，并通过 `checkCommandChannelLine()` 在**每一行**上检查；访客只能发送 ESP 命令，只收到自己命令的应答（没有机器数据流），其他情况则收到拒绝文本；`logout()` 处理 `[ESP500]LOGOUT`。（重新）启动的控制台以访客身份开始。参见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) 第 2.2 节。
- **UART 溢出检测（输入溢出 S7）。** 在没有流控的情况下，当驱动的 RX 环形缓冲区已满时，驱动会在行内丢失字节，这可能以被截断但仍然有效的 G-code 形式到达 CNC。安装 UART 事件队列（`UART_EVENT_QUEUE_SIZE` = 20）仅用于查看 `UART_FIFO_OVF` / `UART_BUFFER_FULL`；`readSerial()` 在每次循环中不阻塞地排空它，而 `checkUartOverflow()` 还能捕获事件被丢弃后发现环形缓冲区已满的情况。反应：缓冲区中的数据被清空，当前行以及断行的剩余部分直到下一个结束字符都被丢弃，并且该丢失被报告为此来源的本地缓冲区溢出（在 CNC 链路上，流会被重置，数据流以错误停止）。暂停期间发生的溢出事件涉及的是已清除的数据，不算丢失。
- **完整写入。** 当 TX 环形缓冲区已满时，`uart_write_bytes()` 可能返回部分计数；剩余部分过去会被丢弃，导致 G-code 在单词中间被截断（`S1000` → `S1`）。现在客户端会循环直到整条消息写入完成，在没有进展时休眠一个真实 tick，在 TX 缓冲区停滞约 500 ms 后放弃。
- **启动 ping。** gcode 主机任务一运行就会发送 ping（类似 `reconnect()`），因此已经在运行的控制器会立即应答，而等待 `server_status` `C` 的启动序列不必等待第一个 10 s ping。初始化命令（`$I`）直接写入 TX 队列，而不经过 gcode 主机，因为它是在主机命令可能卡在等待 `ok` 时发送的；它的 `ok` 对主机来说是意外的，主机绝不会让这样的 ack 结束尚未发送的命令。
- **健壮的 `begin()`。** 不使用 `ESP_ERROR_CHECK`（失败不得 `abort()`）；驱动安装之后的任何失败都会通过 `end()` 回滚，使后续的 `begin()` 从干净状态开始。
- **限速的丢弃报告。** 被 `pushMsgToRxQueue()` 丢弃的 RX 消息每秒报告一次并附带计数（在洪泛下每行一条错误日志会让核心 0 的任务一直忙碌，直到任务看门狗触发，2026-10-20）。
- 报告的客户端类型在它是输出客户端时为 `uart_ext`，否则为 `serial`。

---

## 构建期功能开关

| 开关 | 对本模块的影响 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 启用 BT 噪声过滤、ping/超时循环，以及通过 `ESP3DValues` 更新 `connection_status` / `server_status` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | 两者都不存在时，`begin()` 调用 `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` 以回收 BT RAM |
| `ESP3D_UART_EXT_FEATURE` | 当该客户端是活动输出客户端时，RX 消息的 `origin` / `target` 设为 `uart_ext` |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | 强制所有传入 RX 消息的 `authentication_level = admin` |
| `TARGET_IS_NONE` | 跳过 `swap_rx_tx` 的 NVS 读取；`getInitCommand()` 返回 `""`（绕过握手） |
| `CONFIG_UART_ISR_IN_IRAM` | 为 UART 驱动 ISR 设置 `ESP_INTR_FLAG_IRAM`，以避免刷写操作期间的缓存未命中停滞 |

---

## 与其他模块的集成

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\nRX 分发"]
    SC -->|uart_write_bytes| CNC["CNC 控制器\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / Screen 回调\n连接状态显示"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|已解析的响应| GCODEHOST["ESP3DGCodeHostService\n流式传输 / 流量控制"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|dispatch| RENDER["ESP3DRenderingClient"]
    CMD -->|dispatch| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| 协作者 | 交互 |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | 基类 —— 双 deque 消息队列、消息工厂（`newMsg`、`setDataContent`、`deleteMsg`）、互斥锁辅助函数、优先级入队 |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | 对每条出队的 RX 消息调用 `process(msg)`；检查 `getOutputClient()` 以决定路由与噪声过滤 |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`、`sendPingCommand()`、`resetStartupCommandsSent()` —— 针对目标固件的钩子 |
| [`values.md`](values.md) — `ESP3DValues` | `set_value(connection_status / server_status)` 用于界面反馈；线程安全的 `get_value()` 重载供 RX 任务调用 |
| `ESP3DSettings` | 在 `loadSettings()` 时从 NVS 读取 `readUint32(esp3d_baud_rate)`、`readByte(esp3d_swap_rx_tx)` |
| `ESP3DRenderingClient` | 当串口为输出客户端时接收 CNC 响应（消息目标 = `all_clients`） |
| [`bluetooth_serial`](bluetooth_serial.md) | 同级传输模块 —— 相同的 `ESP3DClient` 基类与连接状态模型 |
| [`socket_client.md`](socket_client.md) | 同级传输模块 —— 相同的 `ESP3DClient` 基类与连接状态模型 |
| [`usb_serial.md`](usb_serial.md) | 同级传输模块 —— 相同的 `ESP3DClient` 基类与连接状态模型 |
| [`gcode_host.md`](gcode_host.md) | 流式传输的流控细节、在途数据上限机制以及启动命令序列 |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | CNC 固件集成总体概述 |
| [`Communication_Transports.md`](Communication_Transports.md) | 父模块 —— 四个传输模块的整体上下文 |

---

## 全局实例

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` 是一个文件作用域的单例。其他模块（GCode 主机、命令分发器、界面设置屏幕）通过 `extern` 声明引用它。开发板配置单例 `esp3dSerialConfig` 定义在同一个 `.cpp` 文件中，并在 `loadSettings()` 内通过 `configure(&esp3dSerialConfig)` 交给该客户端。
