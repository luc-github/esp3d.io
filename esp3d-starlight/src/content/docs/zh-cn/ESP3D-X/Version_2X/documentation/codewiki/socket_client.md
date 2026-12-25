---
title: "Socket 客户端模块"
---

# Socket 客户端模块

## 概述

Socket 客户端模块（`main/modules/socket_client/`）为手持控制器的 CNC 控制器链路实现了 **WiFi TCP 传输**。它是四种独立的 CNC 通信传输方式之一 —— 与[串口](serial_client.md)、[蓝牙串口](bluetooth_serial.md)和[蓝牙 BLE](bluetooth_ble.md)并列 —— 并且仅在构建时启用 `SOCKET_CLIENT_SERVICE` 的情况下使用。

启用后，该模块会与运行 FluidNC、grbl 或 grblHAL 的 CNC 控制器建立一条持久的原始 TCP 连接（类 Telnet 方式）。它在单个自愈式 FreeRTOS 任务中处理所有连接生命周期事件 —— WiFi 未就绪、主机不可达、半开连接、优雅重连 —— 无需网络层在每次重连时重启它。

> **构建互斥性：** `SOCKET_CLIENT_SERVICE` 与 `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS 服务互斥。在更改传输策略之前，请参阅 `cmake/sanity_check.cmake` 和 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架构

### 模块在系统中的位置

```mermaid
graph TD
    subgraph Network_Layer["网络层"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["套接字客户端模块（本模块）"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[连接状态机]
    end

    subgraph Core_Infrastructure["核心基础设施"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[ESP3DClient 基础]
    end

    subgraph CNC_Integration["CNC 集成"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["硬件 / 操作系统"]
        LWIP[lwIP BSD 套接字]
        FREERTOS[FreeRTOS]
        CNC[CNC 控制器\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|延迟 650 毫秒后 begin| SC
    NET -->|模式检查| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|host、port、enabled| SC
    SC -->|继承| CLIENT_BASE
    SC -->|生成| RX_TASK
    RX_TASK -->|驱动| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|TCP I/O| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|process| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|process| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|界面更新| UI["界面 / 屏幕"]
```

### 组件关系

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        #_rx_queue deque
        #_tx_queue deque
    }

    class ESP3DSocketClient {
        +begin() bool
        +end() void
        +handle() void
        +process(msg) void
        +flush() void
        +connect() bool
        +disconnect() void
        +stopAutoConnect() void
        +connectToServer() bool
        +readSocket() void
        +sendInitCommand() void
        +isConnected() bool
        +isRunning() bool
        +canSendData() bool
        +started() bool
        +resetTaskHandle() void
        -_state ESP3DSocketClientState
        -_socket int
        -_host char[64]
        -_port uint32_t
        -_started bool
        -_isRunning bool
        -_xHandle TaskHandle_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -_data char*
        -_buffer char*
        -_bufferPos size_t
        -_rxTimeout uint64_t
        -_lastDataReceived uint64_t
        -_lastPingTime uint64_t
        -_init_command_sent bool
        -_requires_explicit_connect bool
        -_consecutive_reset_count uint8_t
        -sendToSocket(data, len) bool
        -closeSocket() void
        -isEndChar(ch) bool
        -pushMsgToRxQueue(msg, size) bool
    }

    class ESP3DSocketClientState {
        <<enumeration>>
        disconnected
        connecting
        connected
        error
    }

    class ESP3DMessage {
        +data uint8_t*
        +size size_t
        +origin ESP3DClientType
        +target ESP3DClientType
        +authentication_level
        +request_id ESP3DRequest
        +type ESP3DMessageType
        +priority ESP3DMessagePriority
    }

    ESP3DClient <|-- ESP3DSocketClient
    ESP3DSocketClient --> ESP3DSocketClientState
    ESP3DSocketClient --> ESP3DMessage
```

---

## 连接状态机

TCP 连接的生命周期由 `ESP3DSocketClientState` 枚举管理。状态转换完全由 RX 任务循环驱动。

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / 任务已创建

    disconnected --> connecting : connectToServer() 被调用\n(WiFi STA 就绪 + 已有 IP)
    disconnected --> disconnected : WiFi STA 未就绪\n或尚无 IP\n(等待 5 秒后重试)

    connecting --> connected : TCP 握手成功\n(select() 可写 + SO_ERROR == 0)
    connecting --> disconnected : TCP 握手失败\n或超时（10 秒）\n或 _isRunning = false

    connected --> disconnected : recv() = 0（正常 FIN 关闭）\n或 ECONNRESET / ENOTCONN / EPIPE\n或不活动超时（30 秒）\n或调用 end()

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        已启用 TCP_NODELAY
        已发送初始化命令（$I\n）
        空闲时每 10 秒发送一次 Ping
        30 秒无活动后关闭连接
    end note

    note right of disconnected
        ECONNRESET 退避：正常为 3 秒，
        连续 3 次重置后为 10 秒
        connectToServer() 防止
        过早调用 getaddrinfo()
    end note
```

---

## 数据流

### RX 路径：CNC 控制器 → 手持控制器

```mermaid
sequenceDiagram
    participant CNC as CNC 控制器
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as RX 队列
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as UI / 数值

    loop 每约 10 ms（RX 任务循环）
        readSocket->>lwIP: recv(fd, _data, 1024, 0) 非阻塞
        lwIP-->>CNC: （来自 TCP 流的数据）
        CNC-->>lwIP: GCode 响应字节
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: 拼接到 _buffer\n按 \n 或 \r 分割
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: 解析响应
        GH->>UI: 更新位置 / 状态
    end
```

### TX 路径：手持控制器 → CNC 控制器

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / UI
    participant process as process(msg)
    participant TXQueue as TX 队列
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / BSD Socket
    participant CNC as CNC 控制器

    GH->>process: new ESP3DMessage（GCode 行）
    process->>TXQueue: enqueueTxByPriority(msg)\n高优先级 → 队首\n普通 → 队尾
    loop 每约 10 ms（state == connected）
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: send() 写入循环\n处理部分发送\nEAGAIN 最长 5 秒
        lwIP-->>CNC: TCP 字节
        handle->>handle: deleteMsg(msg)
    end
```

---

## 自愈连接循环

RX 任务（`esp3d_socket_client_rx_task`）除非调用 `end()`，否则不会退出。它在内部实现了全部重试与重连逻辑，无需外部编排。

```mermaid
flowchart TD
    START([任务开始]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- 否 --> EXIT([vTaskDelete 自身])
    CHECK_RUNNING -- 是 --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- 否 --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{成功？}
    CONNECT_OK -- 是 --> HANDLE
    CONNECT_OK -- 否 --> WAIT["等待 5 秒\n10 毫秒切片，检查 _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- 是 --> READ[readSocket\nrecv + 行组装\nping + 空闲检查]
    READ --> HANDLE[handle\ndrain RX → cmds\ndrain TX → socket]
    HANDLE --> SLEEP[等待 10 ms]
    SLEEP --> CHECK_RUNNING
```

### connectToServer() 详解

```mermaid
flowchart TD
    A([调用了 connectToServer]) --> B{WiFi STA 模式\n且存在本地 IP？}
    B -- 否 --> FAIL([返回 false])
    B -- 是 --> C[若已打开则 closeSocket]
    C --> D{纯 IPv4？\ninet_aton}
    D -- 是 --> E[跳过 getaddrinfo\n无堆内存，无 DNS]
    D -- 否 --> F[getaddrinfo\n解析主机名\n立即释放结果]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect 返回 EINPROGRESS]
    I --> J["select 循环（100 毫秒切片）\n最长 10 秒，检查 _isRunning"]
    J --> K{可写且 SO_ERROR == 0？}
    K -- 否 / 超时 --> FAIL2([closeSocket，返回 false])
    K -- 是 --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\n重置时间戳\n清空 TX / RX 队列]
    M --> N[设置 server_status = T]
    N --> O[sendInitCommand\n将初始化命令加入 TX 队列]
    O --> SUCCESS([返回 true])
```

---

## 保活与空闲检测

该模块维护两级看门狗，用于检测 lwIP 协议栈自身无法发现的失效 TCP 连接（例如静默断电，未发送任何 TCP FIN/RST）：

```mermaid
timeline
    title Connection health timeline (normal CNC auto-report every 200 ms)
    section Data flowing normally
        t+0s   : CNC sends status report
                 _lastDataReceived = now
                 _lastPingTime = now
    section Data stops
        t+10s  : No data for SOCKET_PING_INTERVAL_MS
                 send ping character
                 _lastPingTime = now
        t+10s+ : FluidNC responds with status
                 _lastDataReceived = now - connection healthy
    section Ping unanswered
        t+20s  : Still no data
                 send second ping
        t+30s  : SOCKET_INACTIVITY_TIMEOUT_MS reached
                 closeSocket
                 state = disconnected
                 server_status = ?
                 self-healing retry
```

| 常量 | 值 | 用途 |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | 若在此时长内未收到数据，则发送 `?` |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | 若发送 ping 后仍无数据，则关闭连接 |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | 清空不完整的行缓冲区（没有 `\n` 的提示符） |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | 重试被阻塞的 `send()` 的最长时间（WiFi 发送拥塞） |
| `RESET_BACKOFF_THRESHOLD` | 3 | 触发更长退避之前的连续重置次数 |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | 延长退避时间，以便远端 Telnet 服务器关闭失效会话 |

---

## 生命周期：begin() / end()

### begin() 流程

`begin()` 由 `ESP3DNetworkServices` 在 WiFi STA 获取 IP 后延迟 650 ms 调用。它也可以由 `[ESP134] ON` 命令直接触发。

```mermaid
flowchart TD
    A([调用了 begin]) --> LOCK{原子 begin 锁\n已经设置了吗？}
    LOCK -- 是 --> BUSY([返回 false])
    LOCK -- 否 --> END_PREV[结束 - 清理任何先前的状态]
    END_PREV --> CHK_OUTPUT{已配置的输出客户端\n== socket_client？}
    CHK_OUTPUT -- 否 --> NOOP([返回 true，无操作])
    CHK_OUTPUT -- 是 --> CHK_ENABLED{esp3d_socket_client_on == ON？}
    CHK_ENABLED -- 否 --> SET_Q[设置 server_status = ？\n返回 true]
    CHK_ENABLED -- 是 --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- 是 --> SET_Q2[设置 server_status = ？\n返回 true]
    CHK_EXPLICIT -- 否 --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{主机为空？}
    CHK_HOST -- 是 --> SET_Q3[设置 server_status = ？\n返回 true]
    CHK_HOST -- 否 --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0？}
    CHK_PORT -- 是 --> SET_Q4[设置 server_status = ？\n返回 true]
    CHK_PORT -- 否 --> ALLOC_DATA[malloc _data 1025 字节]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 字节]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\n8192 字节栈\n核心 0 / 优先级 5]
    SPAWN --> OK{pdPASS？}
    OK -- 是 --> SUCCESS([_isRunning = true，返回 true])
    OK -- 否 --> CLEANUP([释放缓冲区，返回 false])
```

### end() 流程

`end()` 是幂等的，可以从任何任务上下文中安全调用，包括在 RX 任务自身内部（自调用路径，例如当 `[ESP134] OFF` 通过 TCP 套接字到达时）。

```mermaid
flowchart TD
    A([end 被调用]) --> SELF{由 RX 任务自身调用？\nselfCall}

    SELF -- 是 --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[跳过 shutdown 与等待\n无法加入自身任务]
    SKIP_WAIT --> CLEANUP

    SELF -- 否 --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{套接字已打开且\nstate == connected？}
    SHUTDOWN -- 是 --> SHUT[shutdown SHUT_RDWR\n解除 RX 任务中阻塞的 recv]
    SHUTDOWN -- 否 --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["最多等待 2 秒让 RX 任务退出\n以 10 ms 为时间片，_xHandle 变为 NULL"]
    WAIT --> EXITED{_xHandle == NULL?}
    EXITED -- 是 --> CLOSE[closeSocket]
    EXITED -- 否 --> FORCE["log_e：强制删除\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([free _data\nfree _buffer\n重置端口 / 主机 / 状态])
```

> **互斥锁安全性：** 互斥锁在构造函数中**只初始化一次**，并且只在析构函数中销毁。`begin()` 和 `end()` 不得重新初始化或销毁它们——RX 任务可能在 `end()` 从其他上下文运行时持有某个互斥锁，而对已持有的互斥锁调用 `pthread_mutex_destroy()` 会导致死锁（CPU1 上的中断 WDT）。

---

## 消息路由

收到的字节被组装成行，包装进 `ESP3DMessage`，并根据套接字客户端是否为配置的输出传输通道进行路由：

| 条件 | `target` 字段 | 效果 |
|---|---|---|
| 套接字客户端**是**输出客户端 | `ESP3DClientType::all_clients` | 将响应广播给所有消费者（串口终端、WebUI 等）——与串口客户端的行为一致 |
| 套接字客户端**不是**输出客户端 | `ESP3DClientType::stream` | 仅路由到 GCode 主机，避免重复转发 |

- **认证级别：** 设为 `admin`——WiFi 局域网被视为受信任的网络。
- **`request_id.id`：** 设为套接字文件描述符，以便命令路由器能够关联回复。

### RX 队列淘汰策略

当 RX 队列已满时，模块会淘汰（处理）旧消息以腾出空间，而不是静默丢弃传入的数据：

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{addRxData 成功？}
    B -- 是 --> OK([完成])
    B -- No - queue full --> C[计算所需字节数]
    C --> D{getRxMsgsCount > 0\n且已释放 < 所需？}
    D -- 是 --> E[popRx 最旧的消息]
    E --> F[esp3dCommands.process\n被挤出的消息]
    F --> D
    D -- 否 --> G{addRxData 重试}
    G -- 是 --> OK
    G -- 否 --> FAIL([deleteMsg，日志错误])
```

---

## 配置

### NVS 设置

| 设置索引 | 类型 | 说明 |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | 使能标志：`1` = 开启，`0` = 关闭 |
| `esp3d_socket_client_address` | `string`（最多 63 个字符） | 目标 CNC 控制器的 IP 地址或主机名 |
| `esp3d_socket_client_port` | `uint32_t` | 目标 TCP 端口（Telnet / FluidNC 通常为 23） |

设置会在每次调用 `begin()` 时通过 `ESP3DSettings` 从 NVS 读取。可以在运行时通过设置屏幕（`settings_list_screen`）或 `[ESP134]` 命令进行修改，并在下一次调用 `connect()` 时生效。

### 编译期常量（`tasks_def.h`）

| 常量 | 典型值 | 说明 |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 字节 | RX 任务栈——比 socket server（4096）更大，因为 `getaddrinfo()`/DNS 需要约 3–4 KB 的 lwIP 栈深度 |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | FreeRTOS 任务优先级（与 socket server 共享） |
| `ESP3D_SOCKET_TASK_CORE` | 0（Core 0） | 绑定到 Core 0；LVGL/UI 运行在 Core 1 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 字节 | TX 与 RX 队列的字节上限 |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 毫秒 | WiFi STA 获取 IP 之后、调用 `begin()` 之前的延迟 |

### 编译功能标志

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

当设置为 `ON` 时，`cmake/sanity_check.cmake` 禁止 `SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE` 和 `WS_CLIENT_SERVICE` 同时处于活动状态。完整的兼容性矩阵参见 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## API 参考

### 公共接口（`ESP3DSocketClient`）

| 方法 | 说明 |
|---|---|
| `begin()` | 读取设置、分配缓冲区、创建 RX 任务。由 `ESP3DNetworkServices` 或 `[ESP134] ON` 调用。成功时返回 `true`，或在已配置为无操作时返回。原子标志可防止并发重入。 |
| `end()` | 拆除连接、停止 RX 任务、释放所有缓冲区。幂等。可在任意任务上下文中安全调用，包括 RX 任务自身。 |
| `handle()` | 排空一条 RX 消息 → `esp3dCommands`；排空一条 TX 消息 → 套接字。**单一调用者设计：** 只能从 RX 任务循环中调用。 |
| `process(msg)` | 将一条待发送消息加入 TX 队列（考虑优先级）。由命令路由器调用，用于把 GCode 转发给 CNC 控制器。 |
| `flush()` | 无操作（为与 `ESP3DClient` 保持 API 兼容）。TX 在 `handle()` 中排空。 |
| `connect()` | 清除 `_requires_explicit_connect` 并调用 `begin()`。由 `[ESP134] ON` 触发。 |
| `disconnect()` | 调用 `end()` 并设置 `server_status = '?'`。由 `[ESP134] OFF` 触发。 |
| `stopAutoConnect()` | 停止任何活动连接并设置 `_requires_explicit_connect = true`。当 SSID/密码变更时由 `wifi_scan_screen` 调用，以防止自动重连到错误的网络。 |
| `connectToServer()` | 解析主机（通过 `inet_aton` 走 IPv4 快速路径，回退到 `getaddrinfo`），创建非阻塞套接字，以 100 ms 的 select 时间片等待 TCP 握手。内部方法——由 RX 任务循环调用。 |
| `readSocket()` | `recv()` → 行组装 → `pushMsgToRxQueue`。同时处理 ping 保活和非活动超时。内部方法。 |
| `sendInitCommand()` | 每个 TCP 连接入队一次 GCode 处理器初始化命令（例如 `$I\n`），以触发固件标识。内部方法。 |
| `isConnected()` | 当 `_state == ESP3DSocketClientState::connected` 时为 `true`。 |
| `isRunning()` | 在 RX 任务循环应保持运行时为 `true`。 |
| `canSendData()` | 当已启动、已连接且套接字 fd 有效时为 `true`。 |
| `started()` | 在成功的 `begin()` 与下一次 `end()` 之间为 `true`。 |
| `resetTaskHandle()` | 由 RX 任务在 `vTaskDelete(NULL)` 之前立即调用，以将 `_xHandle` 置空。 |

### 全局单例

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

定义于 `esp3d_socket_client.cpp`。被以下引用：
- `ESP3DNetworkServices` —— 在网络状态切换时调用 `begin()` / `end()`
- `[ESP134]` 命令处理器 —— 用于 `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` —— 在 SSID/密码变更时调用 `stopAutoConnect()`
- `settings_list_screen` —— 读取 `host()` / `port()` 用于显示

---

## server_status 可观察对象

socket 客户端会写入 `ESP3DValuesIndex::server_status`，以驱动 Web 界面中的连接指示器：

| 值 | 设置方 | 含义 |
|---|---|---|
| `"T"` | `connectToServer()` | **Trying** —— TCP 链路已建立，等待固件识别（`$I` 响应） |
| `"C"` | GCode 处理器 | **Connected** —— 固件已识别，完全可用 |
| `"?"` | `begin()` / `end()` / 错误路径 | **Unknown / disconnected** —— 没有活动连接，或正在等待配置 |

有关所有传输方式的完整状态生命周期，参见 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

---

## a14 变更

- **自身的应答立即发送。** 收到的消息会经过 `processRxMsg()`，而 `process()` 首先调用 `sendOwnAnswer()`：对在本链路上收到的命令作出的长应答（`[ESP400]`、`[ESP0]`、`[ESP740]`……）会被立即写出，而不是溢出 TX 队列。传输层写入被抽取到 `writeTxMsg()` 中，与 `handle()` 的 TX 排空共用。
- **低内存准入与丢失的行。** 每条收到的行首先经过 `rxAdmit()`（被拒绝的行会被有意丢弃）；分配失败时调用 `esp3d_rx_line_lost()`，未发送给 CNC 的行则调用 `esp3d_tx_line_lost()`（它的 `ok` 永远不会到来，S21）。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的 "Lost Lines, Input Overflow and Resets"。
- **裸实时 ping。** `?` 保活以单个字节发送，不带 `\n`：如果带换行符，控制器会剥掉 `?`，并用 `ok` / `error:1` 应答剩下的空行，而 gcode 主机会把它当成自己那条待处理命令的回复（S20，流程失步）。
- 写错误不再直接把 `_isRunning` 设为 `false`：`readSocket()` 会在下一次 `recv()` 时检测到连接已断开。
- 调试日志会显示发送给 CNC 的字节的可见字符副本（不可见字节以 `\xNN` 表示）及其来源。
- 来自各网络层的 `server_status` / `connection_status` 遵循 `ESP3DNetwork::radioIsCncLink()`（[network.md](network.md)）；当已保存的服务器在 20 秒内无法访问时，连接状态屏幕可以回退到服务器扫描（[connection_status_screen.md](connection_status_screen.md)）。

---

## 与其他模块的集成

```mermaid
graph LR
    subgraph Uses["模块依赖"]
        NETSVC[ESP3DNetworkServices\nbegin / end 生命周期]
        WIFI[ESP3DWifiClient\ngetLocalIp 保护]
        NET[ESP3DNetwork\ngetMode 保护]
        SETTINGS[ESP3DSettings\nNVS 读取]
        CMDS[esp3dCommands\n路由消息]
        GH[GCodeHandlerService\ninit 命令]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["模块驱动"]
        GCODE_HOST[GCodeHostService\nstream 任务]
        UI_SCREENS[UI Screens\nconnection_status\nsettings_list]
    end

    NETSVC --> SC
    WIFI --> SC
    NET --> SC
    SETTINGS --> SC
    CMDS --> SC
    GH --> SC
    VALUES --> SC
    HAL --> SC

    SC --> GCODE_HOST
    SC --> VALUES
    VALUES --> UI_SCREENS
```

| 模块 | 交互 |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | 在获取到 WiFi IP 之后调用 `begin()`（延迟 650 ms）；在网络拆除时调用 `end()` |
| [`ESP3DWifiClient`](wifi.md) | 在 `connectToServer()` 中检查 `getLocalIp()`，以防在 lwIP 就绪之前过早调用 `getaddrinfo()` |
| [`ESP3DNetwork`](network.md) | 检查 `getMode()`，在尝试 TCP 连接之前确认 WiFi STA 模式已激活 |
| [`ESP3DSettings`](settings.md) | 在 `begin()` 期间从 NVS 读取主机地址、端口和启用标志 |
| [`esp3dCommands`](esp3d_commands.md) | 通过 `process()` 接收解析后的 CNC 响应；`getOutputClient()` 决定消息广播范围 |
| [`GCodeHandlerService`](gcode_host.md) | 提供 `getInitCommand()` 用于连接后的握手；`resetStartupCommandsSent()` 在重连时重新开始启动序列 |
| [`GCodeHostService`](gcode_host.md) | 通过 `process()` 将 GCode 行发送给 socket 客户端；由 GCode 流式传输状态机进行流控 |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` 驱动界面上的连接指示器 |
| [`connection_status_screen`](connection_status_screen.md) | 订阅 `server_status`，以便在界面上显示传输状态 |
| [`settings_list_screen`](settings_settings_list_screen.md) | 从设置中读取主机/端口，并在它们变更时调用 `stopAutoConnect()` |

---

## 内存方面的考虑

本模块遵循项目范围内的 ESP32 内存规则（参见 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）：

- **动态缓冲区：** `begin()` 中有两次 `malloc()` 调用，每次 1025 字节 —— `_data`（`recv()` 的原始目标）和 `_buffer`（行组装累加器）。两者都会检查是否失败，并记录空闲堆和最大空闲块。
- **队列字节上限：** TX 和 RX 队列的上限为 `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES`（2048 字节），以限制最坏情况下的堆占用。
- **栈大小：** 8192 字节，而 socket 服务器为 4096 字节。之所以需要额外的空间，是因为 `getaddrinfo()` / DNS 解析会占用约 3–4 KB 的 lwIP 内部栈深度。
- **纯 IP 的快速路径：** 在 `getaddrinfo()` 之前先尝试 `inet_aton()`。对于直接的 IP 地址（常见的 CNC Telnet 目标），这完全避免了堆分配和 DNS 往返。
- **`getaddrinfo()` 结果：** 在复制解析出的地址后立即释放 —— 没有堆引用逃逸出连接路径。
- **热路径中不分配内存：** `readSocket()` 在每次 recv 迭代中都复用静态分配的 `_data` 和 `_buffer`。

## 并发与线程安全

| 资源 | 保护机制 |
|---|---|
| `_tx_queue` | `_tx_mutex`（pthread 非递归互斥锁，在构造函数中初始化，在析构函数中销毁） |
| `_rx_queue` | `_rx_mutex`（同样的模式） |
| `_socket` fd | 在 `close()` **之前**被置为无效值 `FREE_SOCKET_HANDLE`。`sendToSocket()` 在每次循环迭代中重新校验 fd，以检测由 `end()` 或 WiFi 拆除引起的并发关闭 |
| `begin()` 重入 | `std::atomic_flag` —— RAII 的 `BeginLockRelease` 确保在所有退出路径上清除该标志 |
| `_isRunning` | 由 `end()` 写入，由 RX 任务循环读取 —— 单比特布尔值；在所有 ESP32 目标上读取都是原子的 |
| `_state` | 仅由 RX 任务写入；其他任务读取仅用于状态显示（该值为 8 位，就显示用途而言，读取在观测上是安全的） |

> **单一调用者设计：** `handle()`、`readSocket()` 和 `sendToSocket()` 仅从 RX 任务中调用。这消除了对 TX 排空路径加写互斥锁的必要，并保证来自两条消息的 GCode 字节绝不会在线路上交错。

---

## 相关文档

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) —— 所有传输方式下的连接状态生命周期、`server_status` 取值
- [`gcode_host.md`](gcode_host.md) —— GCode 主机服务架构与启动顺序
- [`serial_client.md`](serial_client.md) —— 串口传输（ping/不活动模式在此处镜像复用）
- [`socket_server.md`](socket_server.md) —— 对应的服务器端 TCP 传输（与本模块互斥）
- [`websocket_client.md`](websocket_client.md) —— WebSocket 传输（socket 客户端的替代方案；同样互斥）
- [`network.md`](network.md) —— 网络编排器与射频模式管理
- [`wifi.md`](wifi.md) —— WiFi STA/AP 生命周期
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) —— 功能兼容性与 WiFi/CNC SKU 型号
