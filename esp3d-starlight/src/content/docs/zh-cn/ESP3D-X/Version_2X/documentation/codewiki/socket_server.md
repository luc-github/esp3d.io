---
title: "Socket Server 模块"
---

# Socket Server 模块

## 简介

**socket_server** 模块（`main/modules/socket_server/`）实现了一个被动式 TCP 套接字服务器，用于接受来自外部工具的入站连接——通常是 PC 端终端、上位机脚本或调试客户端——并把 GCode 命令转发给 CNC 固件，同时将固件响应流式回传给每一个已连接的客户端。

它与 [socket_client](socket_client.md) 模块**完全相反**：socket client 通过 WiFi 主动拨出连接到远程 CNC 控制器，而 socket server 则是*监听*，让远程客户端拨入。在同一个固件构建中，这两种传输方式只能有一种处于活动状态；参见 [构建约束](#构建约束)。

该服务器提供经典的 **telnet 风格 TCP 接口**：输入纯文本行，输出纯文本响应。它最多支持**两个并发客户端**、非阻塞 I/O、可选的按会话身份验证，以及为 ESP32 拥塞的 WiFi 发送缓冲区而设计的有界 EAGAIN 重试策略。

---

## 架构概述

```mermaid
graph TD
    subgraph "WiFi Stack (lwIP)"
        LS[监听套接字<br/>SOCK_STREAM / O_NONBLOCK]
        C0[客户端套接字 0<br/>TCP_NODELAY]
        C1[客户端套接字 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [FreeRTOS 任务]"
        GC[getClient<br/>accept 循环]
        RS[readSockets<br/>recv 循环]
        HL[handle<br/>清空 RX / TX 队列]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(RX 队列)]
        TXQ[(TX 队列)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "核心平台"
        CMD[esp3dCommands<br/>命令分发]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>端口 / 开关]
        AUTH[esp3dAuthenthicationService<br/>会话管理]
    end

    LS -->|accept| GC
    GC --> C0
    GC --> C1
    C0 -->|recv| RS
    C1 -->|recv| RS
    RS -->|pushMsgToRxQueue| RXQ
    RXQ -->|popRx| HL
    HL -->|process| CMD
    CMD -->|process| TXQ
    TXQ -->|popTx| HL
    HL -->|sendToSocket| C0
    HL -->|sendToSocket| C1
    GC <--> CI
    RS <--> CI
    HL <--> CI
    CMD --> VAL
    HL --> VAL
    SET -->|begin| ESP3DSocketServer
    AUTH <-->|session| CI
```

## 组件结构

### `ESP3DSocketInfos`（结构体）

定义于 `esp3d_socket_server.h`。在 `_clients[]` 数组中，**每个客户端槽位**都有一个实例。

| 字段 | 类型 | 说明 |
|---|---|---|
| `socket_id` | `int` | lwIP socket 文件描述符；槽位为空时为 `FREE_SOCKET_HANDLE`（-1） |
| `source_addr` | `struct sockaddr_storage` | 在 `accept()` 时捕获的客户端 IP 地址和端口 |
| `session_id` | `char[25]` | 认证会话令牌*（仅在启用 `ESP3D_AUTHENTICATION_FEATURE` 时存在）* |

### `ESP3DSocketServer`（类）

继承自 [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)，后者提供了双端队列（RX/TX）消息排队基础设施。

**容量常量：**

| 常量 | 值 | 含义 |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | 最大同时 TCP 客户端数 |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | 若在此时间窗口内未收到换行符，则强制刷新不完整的行 |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | 阻塞的 `send()` 重试的最长时间，超时后放弃 |

**关键私有成员：**

| 成员 | 类型 | 说明 |
|---|---|---|
| `_listen_socket` | `int` | 主服务器 socket（非阻塞）；关闭时为 -1 |
| `_clients[2]` | `ESP3DSocketInfos[]` | 客户端槽位数组 |
| `_data` | `char*` | 共享的原始接收缓冲区（`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` 字节） |
| `_buffer` | `char**` | 每客户端的行组装缓冲区（2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`） |
| `_port` | `uint32_t` | 在 `begin()` 时从 NVS 设置中读取的 TCP 端口 |
| `_started` | `bool` | `begin()` 成功且任务正在运行时为 true |
| `_isRunning` | `bool` | 控制 RX 任务主循环；由 `end()` 设为 `false` |
| `_xHandle` | `TaskHandle_t` | FreeRTOS 任务句柄；任务退出时为 `NULL` |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | 队列保护互斥锁（在 `begin()` 中创建，在 `end()` 中销毁） |

---

## 生命周期

```mermaid
stateDiagram-v2
    [*] --> Idle : 构造函数 / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : 任务已创建，套接字已绑定
    Starting --> Idle : 分配或绑定失败（回滚）
    Running --> Running : getClient / readSockets / handle  [每 10 毫秒循环]
    Running --> Stopping : 调用了 end()
    Stopping --> Idle : 互斥量已销毁，缓冲区已释放
    Idle --> Starting : 再次调用 begin()
```

### `begin()`

1. 从 NVS 读取 `esp3d_socket_on`；如果为 **OFF**，则立即返回 `true`（`_started` 保持为 `false`）。
2. 将 RX 队列最大长度设为 **4096 字节**。
3. 创建 `_rx_mutex` 和 `_tx_mutex`（pthreads）。
4. 从 NVS 读取 `esp3d_socket_port` 到 `_port`。
5. 分配 `_data`（原始读取缓冲区）和 `_buffer[0..1]`（行组装缓冲区）。任何一次分配失败都会回滚全部已分配的内容。
6. 创建 `esp3d_socket_rx_task` 并绑定到 `ESP3D_SOCKET_TASK_CORE`。
7. 将 `esp3dXValues` 状态设为 `"X"`（正在监听，无客户端）。

### `end()`

同时处理正常的外部调用路径以及来自 RX 任务内部的自调用（启动失败路径）：

1. 将 `_isRunning` 设为 `false`，通知任务循环退出。
2. 关闭所有客户端套接字（`closeAllClients()`），这会立即解除任何阻塞中的 `sendToSocket()` EAGAIN 重试循环。
3. 清空 RX 和 TX 队列。
4. 清除所有 `socket_server` 认证会话（如果该功能已启用）。
5. 最多等待 **1000 ms** 让 RX 任务句柄变为 `NULL`；若未变为 `NULL` 则强制删除。
6. 销毁两个互斥量，并在基类中将其指针置为 NULL。
7. 关闭监听套接字。
8. 释放 `_data` 和 `_buffer`。
9. 将状态设为 `"."`（已停止）。

---

## FreeRTOS 任务

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

固定到 `ESP3D_SOCKET_TASK_CORE`，栈大小 `ESP3D_SOCKET_TASK_SIZE`，优先级 `ESP3D_SOCKET_TASK_PRIORITY`。

```mermaid
flowchart TD
    A[esp3d_socket_rx_task 启动] --> B[startSocketServer]
    B -->|失败| Z[结束 + vTaskDelete]
    B -->|成功| C{isRunning?}
    C -->|是| D[getClient]
    D --> E[readSockets]
    E --> F[handle]
    F --> G[等待 10 ms]
    G --> C
    C -->|否| Z
```

**`startSocketServer()`** 执行以下操作：
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — 创建 TCP 套接字
- `fcntl(O_NONBLOCK)` — 设为非阻塞，使 `accept()` 不会阻塞循环
- `bind()` 绑定到 `INADDR_ANY : _port`
- `listen()`，backlog 为 1

---

## 客户端连接流程

```mermaid
sequenceDiagram
    participant Remote as 远程 TCP 客户端
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN（连接）
    Server->>Server: accept() - 新套接字 fd
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: 设置 socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv() - 行组装缓冲区
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: 响应数据

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: 设置 socket_server_status = "X"（如果是最后一个客户端）
```

### 身份验证（可选）

当启用 `ESP3D_AUTHENTICATION_FEATURE` 时：

- 新客户端的**第一条消息必须**包含 `pwd=<password>` 参数。
- 密码由 `esp3dAuthenthicationService.getAuthenticatedLevel()` 进行校验。
- 成功时：创建一个 24 字符的会话 ID，存入 `client->session_id`，并向身份验证服务插入一条会话记录。
- 失败时：回送 `ERROR_MSG`，该消息被**丢弃**（套接字保持打开以便重试）。
- 后续消息使用缓存的会话记录；不再重复校验密码。
- 会话在 `closeSocket()` 和 `end()` 时被清除。

当 `ESP3D_AUTHENTICATION_FEATURE` 被**禁用**时，每条消息都会自动获得 `ESP3DAuthenticationLevel::admin`。

有关完整的身份验证生命周期，请参阅 [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 数据流

### RX 路径（接收到命令分发）

```mermaid
flowchart LR
    subgraph lwIP / WiFi
        NET[网络字节]
    end
    subgraph "readSockets()"
        RECV["recv() 存入 _data"]
        LA["按行组装到 _buffer[s]"]
        FLUSH["超时刷新（1500 毫秒）"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[身份验证检查 / 会话查找]
        BUILD["构建 ESP3DMessage<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - RX 队列]
        EVICT["若队列已满则清除旧消息<br/>（先处理，然后重试）"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar 或缓冲区已满| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|队列已满| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**行帧解析：** 字符会不断累积到 `_buffer[s]` 中，直到检测到 `'\n'` 或 `'\r'`（`isEndChar()`）或缓冲区已满（`ESP3D_SOCKET_RX_BUFFER_SIZE`）。1500 ms 的空闲超时同样会触发一次刷新，确保不完整的命令不会丢失。

### 发送路径（响应发送）

```mermaid
flowchart LR
    CMD2[esp3dCommands / GCode 主机]
    TXQ2[TX 队列]
    ROUTE{request_id.id}
    ALL[广播给所有客户端]
    ONE[单播到匹配的套接字]
    SEND[sendToSocket]

    CMD2 -->|处理消息| TXQ2
    TXQ2 -->|在 handle 中 popTx| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**`sendToSocket()` 内部实现：**
- 循环执行，直到全部 `len` 个字节写入完成。
- 遇到 `EAGAIN`/`EWOULDBLOCK`（WiFi 发送缓冲区已满）时：每次重试休眠 `ESP3D_MINIMAL_WAIT` ms，并受 **5000 ms 截止时间** 约束。超过截止时间后放弃发送并返回 `false`。
- 每次重试前都会重新校验该 socket fd 是否仍归某个客户端槽位所有——防止在并发的 `closeAllClients()` 之后向已被回收的文件描述符写入数据。
- `send()` 返回 0 被视为致命的流错误。

---

## 状态值

服务器通过 `ESP3DValuesIndex::socket_server_status` 可观察值上报自身状态（参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)）：

| 状态标记 | 含义 |
|---|---|
| `"."` | 服务器未启动（已禁用或在 `end()` 之后） |
| `"X"` | 正在监听，没有客户端连接 |
| `"S"` | 至少有一个客户端已连接 |
| `"F"` | 上一次连接尝试认证失败 |

[connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 订阅该值，以便在界面中显示服务器状态。

---

## 设置

这两项设置均由 `ESP3DSettings` 管理，并存储在 NVS 中。

| 设置索引 | 类型 | 说明 |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | 使用 `ESP3DState::on` 启用服务器；其他任何值都会跳过 `begin()` |
| `esp3d_socket_port` | `uint32_t` | 服务器绑定的 TCP 端口（通常为 23，用于 telnet 方式访问） |

这些设置可以在界面中通过设置列表屏幕（`onServerPortClick` / `onServerAddressClick`）进行编辑。界面流程参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 构建约束

套接字服务器受 `SOCKET_SERVER_SERVICE` CMake 选项控制，并须遵守 `cmake/sanity_check.cmake` 中实施的互斥规则。

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|禁止使用| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|禁止使用| SSDP[SSDP_SERVICE]
    SSrv -->|禁止使用| WEB[WEBUI_SERVER]
    SSrv -->|禁止使用| WSS[WS_SERVER_SERVICE]
    SSrv -->|禁止使用| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|与……互斥| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — 两个并发的 WiFi TCP 传输会超出该开发板可用的 DRAM。
- **WiFi + Bluetooth** — 硬件限制；目标开发板上没有 PSRAM。

对于默认的 PiBot CNC 手持控制器构建，`SOCKET_SERVER_SERVICE` 为 **OFF**（此时启用的是 WebUI + SSDP）。仅当将手持控制器用作 telnet 端点且不使用 Web 界面时才启用它。

完整的兼容性矩阵请参见 `docs/features/feature_resource_matrix.md`。

---

## 内存布局

所有缓冲区都在 `begin()` 中从堆分配，并在 `end()` 中释放；任何部分失败时都会完全回滚。

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` 用于 `_buffer` 指针数组，正是为了让 `begin()` 中的回滚循环可以安全地对未初始化的槽位调用 `free(_buffer[s])`（这些槽位保证为 `NULL`）。关于 ESP32 内存限制的说明，参见 `docs/guides/esp32_memory_constraints.md`。

---

## 并发模型

```mermaid
graph TD
    subgraph "核心 1 - LVGL 任务"
        UI[UI 回调 / 设置写入]
    end
    subgraph "核心 ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph "共享资源"
        RXQ_S[(RX 队列 - _rx_mutex)]
        TXQ_S[(TX 队列 - _tx_mutex)]
        SESS[认证会话列表 - _sessions_mutex]
        VALS[esp3dXValues - 内部互斥锁]
    end

    UI -->|读/写设置| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[命令分发上下文] --> TXQ_S
    CMD_CTX --> SESS
```

- **RX 与 TX 队列**由专用的 pthread 互斥锁保护，这些互斥锁通过 `setRxMutex()` / `setTxMutex()` 注册到基类。
- **认证会话列表**由 `esp3dAuthenthicationService` 内部的 `_sessions_mutex` 保护。
- **`esp3dXValues`** 拥有自己的内部互斥锁；`set_value()` 可安全地从任何任务调用。
- `_clients[]`、`_data` 和 `_buffer` **仅从 RX 任务访问**；无需为它们提供外部锁。
- `end()` 在销毁互斥锁和释放缓冲区**之前**会等待 RX 任务退出（最多 1000 ms），从而防止 use-after-free。

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| [socket_client.md](socket_client.md) | 同级传输方式——在构建时互斥；客户端主动拨出，服务器接受传入连接 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `ESP3DClient` 基类提供双 deque 消息队列和互斥锁辅助方法 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 最终通过 `esp3dCommands` 接收来自服务器 RX 队列的路由命令 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 流式传输流程，产生指向特定 socket fd 的 TX 消息 |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 每个已连接客户端的会话创建、查找与拆除 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` 订阅 `socket_server_status`；`settings_list_screen` 编辑端口/启用设置 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | 基于 WebSocket 的替代传输方式；不能与 socket 服务器在同一构建中共存 |
| `docs/features/feature_resource_matrix.md` | 完整的 WiFi / CNC 传输兼容性矩阵与资源票据核算 |
| `docs/guides/esp32_memory_constraints.md` | 与多缓冲区分配策略相关的堆碎片化指南 |

---

## API 参考

### 公共方法

| 方法 | 说明 |
|---|---|
| `bool begin()` | 读取设置、分配资源、创建任务。成功时返回 `true`，或在服务器被有意禁用时返回 `true`。 |
| `void end()` | 通知任务退出、关闭所有 socket、销毁互斥锁、释放缓冲区。可安全地从任何任务调用，包括 RX 任务自身。 |
| `void handle()` | 处理一条 RX 消息（发送至 `esp3dCommands`）和一条 TX 消息（发送至 socket）。由 RX 任务每 10 ms 调用一次。 |
| `void process(ESP3DMessage* msg)` | 按优先级将一条待发送消息入队；入队后调用 `flush()`。 |
| `void flush()` | 空操作（为保持与 `ESP3DClient` 的 API 兼容性而保留）。 |
| `bool startSocketServer()` | 创建、绑定并监听 TCP socket。由 RX 任务调用一次。 |
| `bool getClient()` | 接受一个待处理连接，对其进行配置（非阻塞、TCP_NODELAY），并发送欢迎消息。 |
| `void readSockets()` | 对所有活动客户端 socket 执行非阻塞 `recv`；将行组装到各客户端的缓冲区中。 |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | 进行认证检查，并将一条完整的接收行加入 RX 队列。 |
| `uint clientsConnected()` | 返回当前活动客户端槽位的数量。 |
| `bool isConnected()` | 若至少有一个客户端已连接则返回 `true`。 |
| `bool isRunning()` | 任务循环处于活动状态时返回 `true`。 |
| `bool started()` | 在 `begin()` 成功后返回 `true`。 |
| `uint32_t port()` | 返回当前配置的 TCP 端口。 |
| `ESP3DSocketInfos* getClientInfos(uint index)` | 返回槽位 `index` 对应的客户端信息结构体指针；若该槽位为空则返回 `nullptr`。 |
| `void closeAllClients()` | 关闭所有活动客户端 socket（由 `end()` 调用，并在强制拆除时调用）。 |
| `void resetTaskHandle()` | 将 `_xHandle` 设为 `NULL`；由 RX 任务在 `vTaskDelete(NULL)` 之前立即调用。 |

---

## 编译期宏

| 宏 | 默认值 | 作用 |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | 最大同时 TCP 客户端数 |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *（未定义）* | 定义后可抑制客户端连接时发送的欢迎横幅 |
| `ESP3D_AUTHENTICATION_FEATURE` | 构建时 | 启用基于密码的按会话认证 |
| `KEEPALIVE_IDLE` | `5` | TCP keep-alive 空闲秒数（已定义；尚未应用 `setsockopt` 调用） |
| `KEEPALIVE_INTERVAL` | `5` | TCP keep-alive 间隔秒数（为将来使用而保留） |
| `KEEPALIVE_COUNT` | `1` | TCP keep-alive 重试次数（为将来使用而保留） |

---

## a14 变更

- **每一行都检查级别**（而不仅是会话的第一行）：有效会话会重置其不活动超时（`[ESP510]STREAM=`）；会话失效（超时、登出、密码错误）会使客户端重新变为访客，新的 `pwd=` 会开启新会话，而不是在重新连接前丢弃每一行。访客只能发送 ESP 命令（每条命令各自检查其级别；这就是它登录或读取 `[ESP500]` 的方式）；其他行会得到与 ESP3D 相同的拒绝文本。
- **出站过滤（X7）。** 广播数据（机器数据流、日志）仅发送给已通过认证且未超出流超时空闲时间的客户端；发给该客户端的应答始终会发送。过滤状态在行被处理之前设置。`revoke()` 服务于 `[ESP500]LOGOUT`。
- **自身应答立即发送**（`processRxMsg()` / `sendOwnAnswer()`）；来自 telnet 日志后端的日志行绝不会走这条直接路径，它们保持入队且非阻塞。
- **观察者丢弃。** 当 telnet 客户端跟不上时，会丢弃副本（丢弃的是观察者，绝不会是系统），并带有速率限制的警告（每秒一条并附带计数；时间戳在记录日志之前更新，因为使用 telnet 日志后端时该警告会通过 `process()` 返回），不使用 `esp3d_log_e`，也不会给调用方 CNC 任务带来额外工作。
- `socket_server_status`（`S` 客户端、`X` 无、`F` 认证失败、`.` 已停止）现已存在于值定义中，因此其更新不再失败（[values.md](values.md)）。

参见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) 和 [authentication.md](authentication.md)。

---

## 已知限制与设计说明

- **`SO_REUSEADDR` 被注释掉** —— 针对快速重启后出现“地址已在使用中”的变通方案被注释掉了，并引用了 ESP-IDF issue `#6394`。快速的 `end()` → `begin()` 循环可能会经历短暂的端口不可用窗口，具体取决于 lwIP 的 TIME_WAIT 状态。
- **TCP keep-alive 未应用** —— `KEEPALIVE_*` 常量已定义，但相应的 `setsockopt(SO_KEEPALIVE, ...)` 调用缺失。只有在 `recv()` 或 `send()` 失败或返回 0 时才能检测到失效的客户端。
- **广播语义** —— `request_id.id == 0` 的 TX 消息会发送给**所有**已连接的客户端。GCode 主机在 `request_id` 中设置正确的 socket fd，因此应答是单播的；来自 `[ESP...]` 命令的命令确认可能会根据来源进行广播。
- **RX 队列满时的队列淘汰** —— 当 RX 队列已满时，最旧的消息会被 `esp3dCommands` 立即处理而不是被丢弃，从而在背压情况下保持命令顺序，但代价是处理路径上增加了额外延迟。
- **仅支持 IPv4** —— 服务器仅绑定 `AF_INET` / `INADDR_ANY`。不支持 IPv6。
