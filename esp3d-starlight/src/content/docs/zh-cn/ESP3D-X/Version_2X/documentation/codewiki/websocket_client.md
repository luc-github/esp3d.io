---
title: "WebSocket 客户端模块"
---

# WebSocket 客户端模块

> **范围：** `main/modules/websocket_client/` + `components/esp_websocket_client/` —— 用于 CNC 通信的出站 WebSocket 传输
> **构建标志：** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **最后更新：** 2026-09-03

---

## 概述

WebSocket 客户端模块提供出站 WebSocket（WS/WSS）传输，将手持控制器直接连接到运行 FluidNC 或 grblHAL 的 CNC 控制器。它是四种独立 CNC 传输方式（串口、蓝牙串口、蓝牙 BLE、WebSocket/TCP Socket）之一，并在构建时由 `ESP3D_WS_CLIENT_SERVICE_FEATURE` 进行开关控制。

该模块与 TCP Socket 客户端（`ESP3D_SOCKET_CLIENT_FEATURE`）**互斥** —— 二者承担相同的出站 TCP 连接 CNC 的职责；同一时间只能编译其中一个（`cmake/sanity_check.cmake` 会强制执行这一约束）。

| 传输方式 | 源文件 | CNC 链路 | 备注 |
|---|---|---|---|
| 串口 UART | `esp3d_serial_client.*` | UART | 始终可用 |
| 蓝牙串口（SPP） | `esp3d_bt_serial_client.*` | 经典蓝牙 | 与 WiFi 互斥 |
| 蓝牙 BLE（GATT） | `esp3d_bt_ble_client.*` | BLE | 与 WiFi 互斥 |
| Socket 客户端（TCP） | `esp3d_socket_client.*` | WiFi TCP | 与本模块互斥 |
| **WebSocket 客户端** | `esp3d_websocket_client.*` | **WiFi WS/WSS** | **本模块** |

关于高层连接流程和状态可观测语义，请参阅 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)；关于完整的构建互斥矩阵，请参阅 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2。

---

## 文件布局

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**全局单例**（定义于 `esp3d_websocket_client.cpp`）：

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## 类层次结构

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` 提供：
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` —— 高优先级 → 双端队列前端，普通优先级 → 后端
- `setRxMutex()` / `setTxMutex()` —— 队列线程安全钩子
- `newMsg()` / `deleteMsg()` / `setDataContent()` —— `ESP3DMessage` 生命周期

---

## 内部类型

### `WsChunk`（匿名命名空间，`.cpp`）

固定大小的结构体，通过 FreeRTOS chunk 队列从 WS 事件回调传递到 RX 任务。避免在 ISR 上下文的回调中进行动态内存分配。

```cpp
struct WsChunk {
  uint16_t len;
  uint8_t  data[ESP3D_WS_CLIENT_CHUNK_MAX];   // 128 bytes (tasks_def.h)
};
```

### `ESP3DWebsocketClientState`（`uint8_t` 枚举，`.h`）

```cpp
enum class ESP3DWebsocketClientState : uint8_t {
  disconnected = 0,
  connected,
};
```

### `ESP3DWebSocketSubprotocol`（`uint8_t` 枚举，`.h`）

```cpp
enum class ESP3DWebSocketSubprotocol : uint8_t {
  none     = 0,   // No Sec-WebSocket-Protocol header
  webui_v3 = 1,   // "webui-v3" — FluidNC WebUI v3 binary machine stream
  esp3d_v1 = 2,   // "esp3d-v1"
  arduino  = 3,   // "arduino"
};
```

### 关键私有字段

| 字段 | 类型 | 用途 |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | IDF WebSocket 传输层的句柄 |
| `_state` | `ESP3DWebsocketClientState` | 已连接 / 未连接 |
| `_host[64]` | `char[]` | CNC 主机名或 IP（已去除 scheme 前缀） |
| `_path[32]` | `char[]` | WS 路径（例如 `/ws`，默认 `/`） |
| `_uri[128]` | `char[]` | 组装后的 URI（`ws[s]://host:port/path`） |
| `_port` | `uint32_t` | CNC WebSocket 端口 |
| `_started` | `bool` | 从 `begin()` 成功到 `end()` 之间为 true |
| `_isRunning` | `bool` | 控制 RX 任务循环 |
| `_xHandle` | `TaskHandle_t` | RX 任务句柄；任务退出时置为 `nullptr` |
| `_chunk_queue` | `QueueHandle_t` | ISR 安全队列：事件回调 → RX 任务 |
| `_buffer` | `char*` | 行组装缓冲区（堆上，在 `begin()` 中分配） |
| `_buffer_pos` | `size_t` | `_buffer` 中的写入游标 |
| `_rx_timeout_ms` | `uint64_t` | 最近一次收到数据块的时间戳（驱动刷新定时器） |
| `_last_data_received_ms` | `uint64_t` | 最近一次收到 CNC 数据的时间戳（驱动空闲检查） |
| `_last_ping_time_ms` | `uint64_t` | 最近一次 ping 的时间戳（限制 `?\n` 的发送频率） |
| `_init_command_sent` | `bool` | 防止每个连接重复发送 GCode 初始化命令 |
| `_requires_explicit_connect` | `bool` | 设置后，`begin()` 跳过自动启动 |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | 当前生效的子协议选择 |

---

## 构建配置

在 `CMakeLists.txt` 中启用：

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` 将其转换为 `ESP3D_WS_CLIENT_SERVICE_FEATURE` 预处理宏。当 TCP socket 客户端**或** WebSocket 客户端**中的任意一个**被启用时，它还会设置 `ESP3D_IP_CNC_CLIENT_FEATURE`；该宏控制共享 UI（服务器扫描、设置、输出选择）。

`cmake/sanity_check.cmake` 禁止组合：
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — 两种互相竞争的 CNC-over-WiFi 传输方式。
- `WS_CLIENT_SERVICE` + 任何蓝牙传输 — 硬件互斥（目标开发板上没有 PSRAM）。

---

## 生命周期

### 连接状态机

```
[firmware start / end()]
        │
        ▼
   Unconfigured
        │
        ├── feature OFF or no addr/port ──────► Disabled   (begin() → true, no-op)
        │
        ├── _requires_explicit_connect set ───► WaitingConnect
        │                                            │
        │                                       connect() called
        │                                            │
        └── all settings present ───────────────────┤
                                                     ▼
                                                  Starting
                                                     │
                                         chunk queue + buffer allocated
                                         esp_websocket_client init + start OK
                                         RX task spawned
                                                     │
                                                     ▼
                                                  Running  ◄──────────────────────────┐
                                              (RX task loop)                           │
                                                     │                                 │
                            WEBSOCKET_EVENT_CONNECTED │                                 │
                                                     ▼                                 │
                                                 Connected                             │
                                                     │                                 │
                       DISCONNECT / ERROR / CLOSED   │                                 │
                       inactivity timeout (30 s) ────┴─────────────────────────────► Running
                                                     │
                                              end() called
                                                     ▼
                                                  Stopped ──► begin() re-called ──► Starting
```

### `begin()` — 逐步说明

1. 读取 `esp3d_socket_client_on` — 若已禁用则返回 `true`（空操作）。
2. 检查 `_requires_explicit_connect` — 若已设置则返回 `true`（等待中）。
3. 从 `ESP3DSettings` 读取 `_host`、`_port`、`_path`、`_subprotocol`。
4. 检测并去除 `_host` 中的 `wss://` / `ws://` 前缀；记录 `use_wss` 标志。
5. 确保 `_path` 以 `/` 开头；组装 `_uri = ws[s]://host:port/path`。
6. 设置 RX/TX 队列字节预算：`setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`。
7. `xQueueCreate(_chunk_queue)` — 深度 24 × `sizeof(WsChunk)`。
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE`（1 024）+ 1 字节。
9. 构建 `esp_websocket_client_config_t`（URI、`buffer_size=2048`、`network_timeout_ms=10000`、内部任务栈 4 096 / 优先级 5、WSS 时 `skip_cert_common_name_check=true`、子协议字符串）。
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`。
11. `esp_websocket_client_start()` — 异步开始 TCP + WS 握手。
12. 生成绑定到 `ESP3D_SOCKET_TASK_CORE`（核心 0）的 `esp3d_ws_client_rx_task`。

### `end()` — 自调用处理

`end()` 检测它是否在 RX 任务本身上运行（例如 `[ESP134]OFF` 通过 WebSocket 到达 → `esp3dCommands.process()` → `disconnect()` → `end()` — 全部在 RX 任务上）：

**自调用路径：** 设置 `_isRunning = false`，停止并销毁 `_ws_client`，然后返回。RX 任务循环看到 `_isRunning == false`，调用 `resetTaskHandle()`（`_xHandle = nullptr`），并自我删除。资源清理（`_chunk_queue`、`_buffer`）在守卫循环之后运行，一旦 `_xHandle` 为空，该循环立即退出。

**外部调用者路径：**
1. 设置 `_isRunning = false`；停止 + 销毁 `_ws_client`。
2. 清除 `_started`；刷新并清空 RX/TX 队列；重置状态字段。
3. 轮询等待 `_xHandle → nullptr`，最长 2 000 ms（10 ms 片段）。
4. 若任务仍存活，则用 `vTaskDelete()` 强制删除（最后手段，用 `esp3d_log_e` 记录日志）。
5. 释放 `_chunk_queue` 和 `_buffer`。

> **互斥量生命周期：** `_tx_mutex` 和 `_rx_mutex` 在构造函数中初始化，在析构函数中销毁 — **绝不**在 `begin()`/`end()` 中。在 RX 任务持有锁时重新初始化会导致 `pthread_mutex_destroy()` 死锁。

---

## 数据流

### 入站（CNC → 手持控制器）

```
CNC Controller
    │  WebSocket text or binary frame
    ▼
esp_websocket_client  (IDF internal task)
    │  WEBSOCKET_EVENT_DATA callback
    ▼
esp3d_ws_cnc_ws_event_handler()
    │
    ├── text frame ──► WsChunk{len, data} ──► xQueueSend(_chunk_queue) ──────────────────┐
    │                                                                                     │
    └── binary frame  (webui_v3 only) ──► feedIncomingByte() directly ──────────────────┐│
                                                                                         ││
esp3d_ws_client_rx_task  (RX task loop)                                                  ││
    │  drainIncomingChunks()                                                              ││
    │    └── xQueueReceive(_chunk_queue) ◄────────────────────────────────────────────── ┘│
    │         └── feedIncomingByte(byte) ◄───────────────────────────────────────────────┘
    │              └── _buffer[_buffer_pos++] = byte
    │                  on '\n' / '\r' / buffer full:
    │                  └── pushMsgToRxQueue(_buffer, _buffer_pos)
    │                       └── ESP3DMessage* → addRxData()
    │
    │  handle()
    │    └── popRx() → esp3dCommands.process(msg)
    ▼
esp3dCommands
```

**二进制捷径（仅 `webui_v3`）：** 二进制帧绕过分块队列，在事件回调内直接送入 `feedIncomingByte()`。这将 FluidNC 的二进制机器流视为纯文本行流，无需通过队列进行额外复制。

### 出站（手持控制器 → CNC）

```
UI Screen / GCode Host
    │  process(ESP3DMessage*)
    ▼
ESP3DWebsocketClient::process()
    │  enqueueTxByPriority(msg)
    │    high priority → addFrontTxData()  (front of deque)
    │    normal        → addTxData()       (back of deque)
    ▼
TX deque  (ESP3DClient)
    │  handle()  [called from RX task loop]
    │    └── popTx() → sendWsText(data, len)
    ▼
esp_websocket_client_send_text()
    │  WebSocket text frame
    ▼
CNC Controller
```

## 连接事件处理

`esp3d_ws_cnc_ws_event_handler` 是一个自由函数，在类中声明为 `friend`，并通过 `esp_websocket_register_events()` 注册为 WS 事件回调。它经由 `handler_args` 指针委托给 `ESP3DWebsocketClient::onWebsocketEvent()`：

| WS 事件 | 状态 | 副作用 |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"`；重置 ping/数据定时器；`_init_command_sent = false`；调用 `sendInitCommand()`；调用 `esp3dGcodeHandler.resetStartupCommandsSent()` |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | 文本 → 分块队列；二进制（webui_v3）→ 直接调用 `feedIncomingByte()` |

---

## 保活与不活跃处理

每次 RX 任务迭代中，`drainIncomingChunks()` 在清空分块队列之后会调用 `tickRxFlushAndPing()`：

```
tick
 │
 ├── rx_timeout_ms != 0  AND  elapsed > 1 500 ms  AND  buffer_pos > 0?
 │     YES → pushMsgToRxQueue(partial buffer); reset _buffer_pos, _rx_timeout_ms
 │
 ├── connected  AND  last_data_received > 10 000 ms  AND  last_ping > 10 000 ms?
 │     YES → sendWsText("?\n", 2);  update _last_ping_time_ms
 │
 └── connected  AND  last_data_received > 30 000 ms?
       YES → esp_websocket_client_stop()
             state = disconnected;  server_status = "?";
             reset _last_data_received_ms, _last_ping_time_ms
```

| 定时器 | 阈值 | 动作 |
|---|---|---|
| RX 刷新 | 1 500 ms | 刷新部分行缓冲区，防止残留的不完整消息 |
| CNC ping | 10 000 ms | 发送 `?\n` GCode 状态轮询以保持链路活跃 |
| 不活动截止 | 30 000 ms | 停止 WS 客户端；转为断开连接状态 |

---

## 子协议支持

通过 `ESP3DSettingIndex::esp3d_ws_client_subprotocol` 配置；影响 HTTP Upgrade 握手头以及 `onWebsocketEvent()` 内部的帧处理路径：

| 值 | `Sec-WebSocket-Protocol` | 二进制帧处理 |
|---|---|---|
| `none` (0) | 不发送 | 忽略 |
| `webui_v3` (1) | `webui-v3` | 解码为字节流 → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | 忽略（仅文本帧） |
| `arduino` (3) | `arduino` | 忽略（仅文本帧） |

`webui_v3` 路径实现了对 FluidNC 的 WebUI v3 二进制机器数据流的兼容。完整的二进制分帧规范（V1 操作码、消息布局）请参见 [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

---

## TLS / WSS 支持

设置中的主机字段接受可选的 scheme 前缀：

| 存储值 | 传输方式 | 证书验证 |
|---|---|---|
| `192.168.1.100` | 明文 `ws://` | — |
| `ws://192.168.1.100` | 明文 `ws://`（前缀已去除） | — |
| `wss://192.168.1.100` | 加密 `wss://` | 跳过（`skip_cert_common_name_check = true`） |

证书验证被有意跳过——局域网中的 CNC 控制器通常使用自签名证书。完整的 CA 验证在待实现清单中（[features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)）。

---

## 内存布局

数值来自 `tasks_def.h`（pibot_pendant_v1_0 变体；其他开发板使用相同的默认值）：

| 资源 | 大小 | 分配 |
|---|---|---|
| `_buffer`（行组装） | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `begin()` 中的 `malloc()` |
| `_chunk_queue` | 24 个槽位 × `sizeof(WsChunk)` ≈ 3 120 B | `begin()` 中的 `xQueueCreate()` |
| `WsChunk.data` | `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B，每个槽位 | FreeRTOS 队列缓冲区内部 |
| RX / TX 双端队列 | 各最多 `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B | `ESP3DClient` 双端队列（堆） |
| RX 任务栈 | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | FreeRTOS 任务 |
| IDF WS 内部缓冲区 | 2 048 B（`cfg.buffer_size`） | IDF 组件内部 |

**RX 队列淘汰：** 当 `addRxData()` 失败（队列已满）时，会丢弃最旧的消息以腾出空间；新传入的消息会重试一次。如果重试仍然失败，则通过 `esp3d_log_e` 丢弃传入的消息。这与 `bt_serial`、`bt_ble` 和 `usb_serial` 采用相同的背压模式。淘汰循环调用 `ESP3DClient::deleteMsg()` 而不调用 `esp3dCommands.process()`——在事件回调和 RX 任务两种上下文中都是安全的。

有关整体堆碎片化的预算，请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 集成点

### `begin()` 时读取的设置键

| `ESP3DSettingIndex` | 内容 |
|---|---|
| `esp3d_socket_client_on` | 功能启用/禁用字节 |
| `esp3d_socket_client_address` | CNC 主机字符串（可选 `ws://`/`wss://` 前缀） |
| `esp3d_socket_client_port` | CNC 端口（uint32） |
| `esp3d_ws_client_path` | WS 路径字符串（默认 `/`） |
| `esp3d_ws_client_subprotocol` | `ESP3DWebSocketSubprotocol` 字节 |

### 客户端类型、发现与启动

- 输出的客户端类型：`ESP3DClientType::websocket_client`（值 `15`，`esp3d_client_types.h`）。`[ESP950]` 标签：`WSOCK`。
- mDNS 发现（服务器扫描屏幕 / `[ESP455]`）：扫描 **`_ws._tcp`**（短服务名；不使用 `_websocket._tcp`）。控制器必须通告 `_ws._tcp`（端口 = 其 WebSocket 监听端口）才能被发现。TCP socket 客户端构建则扫描 `_telnet._tcp`。
- 延迟启动：与 TCP 客户端相同的延迟，`ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS`（`tasks_def.h`），在 `esp3d_network_services.cpp` 中应用。
- CNC 对端必须暴露一个**文本** WebSocket 端点，承载与原始 TCP 相同的面向行的 G-code 流（取决于 FluidNC / 控制器）。

### 更新的可观测值

| `ESP3DValuesIndex` | 值 | 时机 |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | 断开连接 / 错误 / 不活动 / `disconnect()` / `stopAutoConnect()` |

完整的令牌语义（`"U"`、`"T"`、`"C"`、`"?"`、`"A"`）记录在 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 中。

### GCode 处理器

在 `WEBSOCKET_EVENT_CONNECTED` 时：
- `esp3dGcodeHandler.getInitCommand()` —— 特定固件的初始化字符串（例如 grbl/grblHAL 的 `$I\n`）。
- `esp3dGcodeHandler.resetStartupCommandsSent()` —— 为新连接重新启动启动命令序列。

`sendInitCommand()` 将初始化字符串作为 `ESP3DMessage` 加入 TX 队列。它由 `_init_command_sent` 保护，以确保每个 WS 连接只触发一次。

---

## 公共 API

```cpp
// Lifecycle — called by ESP3DNetworkServices
bool begin();              // Read settings, allocate resources, start WS client + RX task
void end();                // Stop WS client, wait for RX task exit, free all resources

// Explicit connection control ([ESP134] ON / OFF)
bool connect();            // Clear _requires_explicit_connect, then call begin()
void disconnect();         // end() + server_status = "?"
void stopAutoConnect();    // end() + set _requires_explicit_connect = true

// Init command — sent once per connection
void sendInitCommand();    // Enqueue GCode init string in TX queue (guarded by _init_command_sent)

// Called from the RX task loop
void drainIncomingChunks(); // Dequeue WsChunks → feedIncomingByte() → RX queue
void handle();              // Dispatch one RX msg to commands; send one TX msg over WS

// GCode / command pipeline
void process(ESP3DMessage* msg); // Priority-aware enqueue into TX queue
void flush();                    // No-op — satisfies ESP3DClient interface contract

// State accessors
bool started();         // true after begin() succeeds, before end()
bool canSendData();     // started && state == connected && _ws_client != nullptr
bool isConnected();     // state == ESP3DWebsocketClientState::connected
bool isRunning();       // RX task loop is active
void resetTaskHandle(); // RX task calls this on exit: _xHandle = nullptr

const char* host();     // Configured CNC host (scheme-prefix stripped)
uint32_t    port();     // Configured CNC port
```

---

## 任务与并发模型

```
Core 0                              ESP3D_SOCKET_TASK_CORE (core 0)          IDF internal task
────────────────────────────        ──────────────────────────────────────    ──────────────────────────────────
networkTask                         esp3d_ws_client_rx_task                   esp_websocket_client_task
 └── ESP3DNetworkServices            └── drainIncomingChunks()                 └── TCP + RFC 6455 framing
       ├── begin()                         └── xQueueReceive(_chunk_queue)           └── WEBSOCKET_EVENT_*
       └── end()                           └── feedIncomingByte()                         └── esp3d_ws_cnc_ws_event_handler
                                     └── tickRxFlushAndPing()                                 ├── xQueueSend(WsChunk)
                                     └── handle()                                             └── feedIncomingByte()
                                           └── esp3dCommands.process(msg)                         (webui_v3 binary only)

Core 1 (LVGL)
──────────────────────────
tft_ui_task
 └── ESP3DValues::handle()
      └── UI callbacks on server_status change
```

**线程安全机制：**

| 资源 | 保护方式 |
|---|---|
| `_rx_queue`（RX 双端队列） | `pthread_mutex_t _rx_mutex`（通过 `ESP3DClient::setRxMutex()`） |
| `_tx_queue`（TX 双端队列） | `pthread_mutex_t _tx_mutex`（通过 `ESP3DClient::setTxMutex()`） |
| `_chunk_queue` | FreeRTOS 队列——设计上即为 ISR 安全 |
| `_buffer` / `_buffer_pos` | 单一逻辑写入者（RX 任务 + 用于二进制数据的事件回调）——无需额外的互斥锁 |
| `_ws_client` 指针 | 每次使用前都做判空检查；仅在 `_started` 保护下写入 |
| `_state` 枚举 | 由 WS 事件回调（IDF 任务）写入；由 RX 任务读取——单字加载，在 Xtensa 上不会出现撕裂读取 |

> **LVGL 约束：** `esp3dCommands.process()` 运行在 RX 任务上，而不是在 LVGL 任务上。需要更新 UI 的命令必须使用 `esp3dXValues.set_value()`。Observable 系统通过 `ESP3DValues::handle()` 把结果分派到 LVGL 任务。禁止从 RX 任务直接调用 `lv_obj_*`。参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## a14 变更

- **自身应答立即发送。** 收到的消息会经过 `processRxMsg()`，而 `process()` 会先调用 `sendOwnAnswer()`：对在本链路上收到的命令作出的较长应答（`[ESP400]`、`[ESP0]`、`[ESP740]`…）会被立即写出，而不是让 TX 队列溢出。传输层的写入被抽取到 `writeTxMsg()` 中，与 `handle()` 的 TX 排空共用。
- **低内存准入与丢失的行。** 每条收到的行首先经过 `rxAdmit()`（被拒绝的行会被有意丢弃）；分配失败会调用 `esp3d_rx_line_lost()`，而未发送给 CNC 的行会调用 `esp3d_tx_line_lost()`（它的 `ok` 永远不会到来，S21）。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的“Lost Lines, Input Overflow and Resets”。
- **行缓冲区由单个 RX 任务处理（H3）。** 二进制帧（仅对 `webui-v3` 子协议有意义，其他情况会被忽略）现在与文本帧一样经过 `_chunk_queue`，因此 `feedIncomingByte()` 和行缓冲区只会被 RX 任务访问（`drainIncomingChunks`）。直接在 `esp_websocket` 协议栈任务上喂入二进制字节会与排空操作产生竞争，并可能破坏缓冲区。`xQueueSend(..., 0)` 是非阻塞且不做内存分配的；队列已满时，帧的剩余部分会被丢弃并记录日志。
- **裸实时 ping**（不带 `\n`），与 socket 客户端一致（S20）。
- 在 RX 队列已满时，最旧的消息会被丢弃，绝不会由本任务处理（与其他客户端相同的模式）。

## 错误处理

| 条件 | 响应 |
|---|---|
| 功能已禁用（`esp3d_socket_client_on` OFF） | `begin()` → `true`（有意为之的空操作）；`server_status = "?"` |
| 未配置主机或端口 | `begin()` → `true`（空操作）；`server_status = "?"` |
| 已设置 `_requires_explicit_connect` | `begin()` → `true`（等待 `connect()`）；`server_status = "?"` |
| 读取设置出错 | `begin()` → `false`；通过 `esp3d_log_e` 记录错误 |
| `xQueueCreate()` 失败 | `begin()` → `false`；无资源泄漏 |
| `malloc(_buffer)` 失败 | 释放队列；`begin()` → `false` |
| `esp_websocket_client_init()` 返回 null | 释放资源；`begin()` → `false` |
| `esp_websocket_client_start()` 返回错误 | 销毁客户端，释放资源；`begin()` → `false` |
| 任务创建失败 | 停止并销毁客户端，释放资源；`begin()` → `false` |
| `addRxData()` 队列已满 | 淘汰最旧的消息；重试一次；若仍然已满，则丢弃传入的消息（`esp3d_log_e`） |
| 未连接时调用 `sendWsText()` | 返回 `false`；`handle()` 删除该 TX 消息 |
| 事件回调中分块队列已满 | 当前 WS 帧被截断；发出 `esp3d_log_e`；部分数据被丢弃 |
| 30 秒内没有 CNC 数据 | `esp_websocket_client_stop()`；状态 → 已断开连接；`server_status = "?"` |
| `end()` 中 RX 任务在 2 秒后仍存活 | `vTaskDelete(_xHandle)`；发出 `esp3d_log_e` —— 仅作为最后手段 |
