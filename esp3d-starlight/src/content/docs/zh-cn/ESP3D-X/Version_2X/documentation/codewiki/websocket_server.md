---
title: "WebSocket 服务器模块"
---

# WebSocket 服务器模块

`websocket_server` 模块在同一个 HTTP 端口上为 ESP3D-X 手持控制器提供两个独立的 WebSocket 端点。它是**服务器端**传输方式 —— 与用于 CNC 连接的主动外发 [websocket_client.md](websocket_client.md) 不同。这两个端点共同使远程的基于浏览器的 WebUI 和外部工具（PC 工具、文件管理器）能够通过 WiFi 同时与手持控制器通信。

> **构建开关：** 这两个服务由编译期标志独立控制。
> - `ESP3D_WEBUI_SERVER_FEATURE` → 启用 `ESP3DWebUiService`（`/ws`）
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → 启用 `ESP3DWsDataService`（`/wsdata`）
>
> 两者都要求 WiFi 和 HTTP 服务器（`ESP3DHttpService`）正在运行。功能兼容性限制请参见 [Network\_&\_Web\_Services.md](Network_and_Web_Services.md)。

---

## 架构概述

```
ESP3DHttpService (esp_httpd)
  │
  ├── /ws    URI handler ──► ESP3DWebUiService   (subprotocol: webui-v3)
  │                                 │
  │                          inherits from
  │                                 │
  └── /wsdata URI handler ──► ESP3DWsDataService  (subprotocol: esp3d-v1)
                                    │
                             inherits from
                                    │
                            ESP3DWsService  (base class)
                                    │
                          ┌─────────┴──────────┐
                          │                    │
                   esp3dCommands        ESP3DAuthenticationService
                  (message routing)       (session management)
```

### 端点摘要

| 端点 | 类 | 子协议 | 帧模式 | 文件传输 |
|----------|-------|-------------|-------------|---------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT（命令、通知）· BINARY（原始 CNC 数据流） | 否 |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT（ESP 命令、G 代码）· BINARY（V1 上传/下载） | **是** |

---

## 类层次结构

### `ESP3DWsService` — 基类

```
class ESP3DWsService
  Public:
    begin(config)          → bool           // allocate client pool, record server handle
    handle()                                // periodic zombie purge
    end()                                   // disconnect all clients, free memory
    http_handler(req)      → esp_err_t      // single URI handler entry point
    process(msg)                            // outbound: broadcast or unicast message
    onOpen(req)            → esp_err_t      // virtual — called on WS upgrade
    onMessage(req)         → esp_err_t      // virtual — called on DATA frame
    onClose(fd)            → esp_err_t      // virtual — called on disconnect
    pushMsgToRxQueue(...)  → bool           // inbound: authenticate + dispatch to command pipeline
    pushMsgTxt(fd, msg)    → esp_err_t      // unicast text frame
    pushMsgBin(fd, msg)    → esp_err_t      // unicast binary frame
    BroadcastTxt(msg)      → esp_err_t      // text to all connected clients
    BroadcastBin(msg)      → esp_err_t      // binary to all connected clients
    clientsConnected()     → uint
    getClientSocketId(i)   → int            // fd of slot i, or -1 (mutex-protected snapshot)
    purgeZombieClients()                    // drop stale lwIP fds
    revoke(fd)                              // [ESP500]LOGOUT: stop broadcast data to fd (AUTHENTICATION)
  Protected:
    processTextFrame(fd, buf, len)          // buffer accumulation + line-flush to rx queue
    socketLevel(fd, has_session)            // per-line / per-frame level (AUTHENTICATION)
    setHttpSession(fd, id) / getHttpSession(fd, out)   // /ws: HTTP session the socket was opened with
    setAuthorized(fd, bool)                 // outbound filtering state
    checkSessions()                         // once a second from handle()
```

### `ESP3DWebUiService` — `/ws` 端点

```
class ESP3DWebUiService : public ESP3DWsService
  process(msg)              // override: broadcast/unicast to WebUI clients
  pushNotification(msg)     // wrap as NOTIFICATION:<msg> TEXT frame, send with pushText()
  pushText(msg)             // TEXT to every /ws client (session checked per recipient)
  handle()                  // base handle() + close sockets whose HTTP session is gone
  onOpen(req)               // override: check HTTP session, register client, send currentID/activeID frames
  onMessage(req)            // override: accept TEXT commands + forward raw binary stream
  Private:
    hasValidSession(fd)     // AUTHENTICATION: true if the HTTP session is valid, else closes fd
```

全局实例：`esp3dWsWebUiService`

### `ESP3DWsDataService` — `/wsdata` 端点

```
class ESP3DWsDataService : public ESP3DWsService
  onOpen(req)               // override: register client, send welcome TEXT frame
  onMessage(req)            // override: route TEXT → base processTextFrame,
                            //           BINARY → V1 opcode dispatch
  onClose(fd)               // override: abortTransfer() then base onClose
  Private:
    _transfer               // ESP3DWsTransferInfo — single in-progress transfer slot
    handleStatusRequest()
    handleUploadStart()
    handleUploadPacket()
    handleUploadEnd()
    handleDownloadStart()
    handleDownloadPacketAck()
    handleDownloadEndAck()
    handleNak()
    handleCommand()
    refuseGuestFrame()      // AUTHENTICATION: status L reply to a guest binary frame
    sendFrame()
    sendDownloadPacket()
    abortTransfer()
```

全局实例：`esp3dWsServerDataService`

---

## 核心数据结构

### `ESP3DWebSocketConfig`

传递给 `ESP3DWsService::begin()`，用于初始化一个服务实例。

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

每个已连接的客户端占用一个槽位，在 `begin()` 时以扁平数组的形式分配。

```c
struct ESP3DWebSocketInfos {
    int                     socket_id;    // lwIP fd; -1 = slot free
    struct sockaddr_storage source_addr;  // IPv4-in-IPv6 address filled on connect
    char                   *buffer;       // per-client receive accumulation buffer
    uint                    buf_position; // current write position in buffer
    // Only present when ESP3D_AUTHENTICATION_FEATURE is enabled:
    char session_id[25];       // /wsdata: session OWNED by the socket (pwd= login), cleared on close
    char http_session_id[25];  // /ws: HTTP cookie session the socket was opened with,
                               // REFERENCED (never cleared on close); the socket is
                               // closed as soon as that session is no longer valid
    bool authorized;           // /wsdata outbound filtering: broadcast data only when true
    uint32_t last_rx_ms;       // last received line / frame (stream inactivity timeout)
};
```

`authorized` 是一份缓存副本，在每收到一行或一帧数据时更新，因为发送路径（`process()`，同时被日志任务的 WebSocket 日志后端使用）绝不能调用认证服务：该服务在持有互斥锁期间会写日志，因此调用它可能导致死锁。

> **内存：** 每个槽位在 `begin()` 时会进行两次堆分配——数组元素和接收缓冲区。这些分配发生在启动阶段、堆产生碎片之前。处于蓝牙模式的 ESP32 可用内存可能仅有 10 KB；建议使用较小的 `max_clients` 值。参见项目的 `docs/guides/esp32_memory_constraints.md` 指南。

### `ESP3DWsTransferInfo`

由 `ESP3DWsDataService` 持有。跟踪单个活动的文件传输。

```c
struct ESP3DWsTransferInfo {
    ESP3DWsTransferState state;   // idle | uploading | downloading
    int      client_fd;           // fd of the transferring client (-1 = none)
    FILE    *file;                // open file handle
    uint32_t total_size;          // declared by client (upload) or from stat (download)
    uint32_t processed_bytes;     // bytes written (upload) or sent (download)
    uint32_t last_packet_id;      // last successfully handled packet id
    char full_path[512];          // ESP3D_WS_TRANSFER_PATH_MAX — path + '/' + filename
};
```

---

## 组件详情

### 基础服务 — `ESP3DWsService`

**文件：** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

该基类提供了两个端点共用的全部基础设施。

#### 生命周期

`begin()` 校验配置、分配 `_max_clients` 个槽位及其接收缓冲区，并将服务标记为已启动。`end()` 对每个已连接的客户端触发关闭，清除本实例客户端类型的认证会话，并释放所有分配的资源。`end()` 是幂等的——在已停止的服务上调用它是安全的。

#### 加锁方案（a14）

`_clients[]` 被三个任务使用：httpd 任务（`onOpen()` / `onMessage()` / `onClose()`）、网络服务任务（`handle()` → `purgeZombieClients()`、`closeClients()`）以及命令分发任务（`process()` → `BroadcastTxt()`、`pushMsgTxt()`，由 HTTP 处理器调用）。它由 `_clients_mutex` 保护，这是一个普通的非递归 pthread 互斥锁：

- 对槽位的每次读取或修改都在互斥锁保护下进行；
- 网络调用（`httpd_ws_send_frame_async`、`httpd_sess_trigger_close`、`httpd_ws_get_fd_info`、`getpeername`）绝不会在持有该锁时进行：槽位状态（fd）在锁内复制，发送或关闭操作在锁外进行，然后再次加锁以重新校验或释放；
- 广播时在锁内取出每个槽位的 fd，在锁外发送；`onClose()` 在释放槽位前会在锁内检查 `socket_id == fd`，因此被复用的 fd 绝不会释放错误的会话；
- 在互斥锁下调用的回调都不会重入该类。

当只需要 fd 时，请使用 `getClientSocketId(index)`：一旦锁被释放，从 `getClientInfos()` 取得的原始 `ESP3DWebSocketInfos*` 就不再安全。认证服务始终在不持有该锁的情况下调用（它有自己的锁）。

#### 客户端池

一个扁平的 `ESP3DWebSocketInfos` 数组，socket id 初始化为 `-1`（空闲）。`addClient()` 占用第一个空闲槽位，并通过 `getpeername()` 记录对端 IP 地址。`onClose()` 将槽位重置为空闲。当 `getFreeClientIndex()` 找不到空闲槽位时，新连接会立即通过 `httpd_sess_trigger_close()` 被拒绝。

#### 僵尸连接清理

`purgeZombieClients()` 对每个已占用的槽位调用 `httpd_ws_get_fd_info()`。任何不再标记为 `HTTPD_WS_CLIENT_WEBSOCKET` 的 fd 都会通过 `onClose()` 被移除。该函数由 `handle()` 周期性调用，并在每次单播或广播发送前顺带调用，防止过期 fd 在池中累积。

#### HTTP 处理器

`http_handler()` 是注册到 `esp_httpd` 的唯一 URI 回调。分发逻辑：

- 带有有效 `Upgrade: websocket` 头的 `HTTP_GET` → `onOpen()`
- 不带该头的 `HTTP_GET` → `400 Bad Request`（拒绝对 WS URI 的普通 HTTP 访问）
- 其他任何方法（已建立连接的 IDF DATA 事件）→ `onMessage()`

#### 帧接收

`onMessage()` 通过以长度 0 调用 `httpd_ws_recv_frame()` 来探测待接收帧的类型，按顺序重试：TEXT、BINARY、PING、PONG、CLOSE。在 IDF 5.4 上，当探测的类型不匹配时会返回 `ESP_ERR_INVALID_STATE`——循环会逐个尝试各类型直到某个成功。空的 `content_len` 会以 `ESP_FAIL` 拒绝，以避免在 IDF 5.4 上出现的回调紧密循环问题。大于 `ESP3D_WS_RECV_FRAME_BUF_SIZE` 的帧会回退到堆分配，若分配失败则记录 OOM 日志。

#### 文本帧累积

`processTextFrame()` 在客户端互斥锁保护下，逐字节将数据复制到每个客户端各自的缓冲区中。遇到 `\n`、`\r` 或缓冲区写满时，它会把已累积的内容刷新到 `pushMsgToRxQueue()` 并重置位置。只要每一行都有结束符，就允许命令跨多个 WebSocket 帧。`ESP3DWebUiService::onMessage()` 现在使用同一个函数，而不再使用它自己那份循环副本。

**实时命令（a14）。** 实时判定在此处、即在接收时完成，gcode 主机绝不会重新推导。在一行的开头（缓冲区为空）时，若某个字节使 `esp3d_rx_is_line_start_realtime()` 为真（`?`、`!`、`~`、`0x18`，以及在 CNC 目标上还包括扩展范围 `0x80`–`0xFF`，但排除 UTF-8 前导字节 `0xC2`–`0xF4`），它会以 `realtime = true` 立即单独推送，而不等待结束字符；在一行内部，它则仍属于数据。文本帧是 UTF-8 编码，因此浏览器会把实时字节 `0x80`–`0xA4` 发送为 `C2 xx` 这样的字节对：当缓冲区中只有 `0xC2`，且 `xx` 是**其所在帧的最后一个字节**时（`esp3d_rx_is_utf8_realtime_pair()`，同一帧或下一帧），`0xC2` 会被丢弃，而 `xx` 作为实时字节推送。若该帧中 `xx` 之后还有其他内容，则这一对字节属于文本（`¡Hola`、`£5`）。与 ESP3D 共用的规则：WebSocket 规范 V1，“Realtime commands”（[websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)）。

#### 发送辅助函数

`pushMsgTxt()` 和 `pushMsgBin()` 使用 `httpd_ws_send_frame_async()`。发送失败会记录一条警告，但**不会**关闭套接字——在并发 HTTP 上传负载下出现的瞬时发送失败，不得中断 WebUI 连接。

#### 广播

`BroadcastTxt()` / `BroadcastBin()` 会遍历所有已占用的槽位，并调用对应的单播发送函数。`ignore` fd 参数（默认 `-1`）用于排除某一个连接，通常用来避免把消息回显给它的发送方。

---

#### `pushMsgToRxQueue()` — 入站消息路由

这是 WebSocket 传输层与固件命令处理流水线之间的分界线。

```
Incoming TEXT line (flushed from processTextFrame)
  │
  ▼
ESP3DClient::rxAdmit()  — low-memory admission; a refused line is dropped
  │
  ▼
[ESP3D_AUTHENTICATION_FEATURE enabled]  — checked on EVERY line
  socketLevel(fd) → session valid? level (inactivity timer restarted)
                    session gone?  guest, slot session cleared
  no session → extract pwd= param → getAuthenticatedLevel()
  guest?
    not an ESP command → send AUTH_REQUIRED_MSG, return false
    ESP command        → dispatched (each command checks its own level;
                         this is how a guest logs in or reads [ESP500])
  not guest and no session → create session id + createRecord()
                             (ERROR_MSG if it fails), setAuthorized(true)
  pwd= on an ESP command with a session → authorized follows that level
[no auth feature] → authentication_level = admin
  │
  ▼
ESP3DClient::newMsg()
  Set:  origin         = authClientType()
                          webui_websocket  (for /ws)
                          websocket_server (for /wsdata)
        target         = stream
        type           = unique
        request_id.id  = socket fd
  │
  is_esp_command(msg)?
    yes → target = command
  │
  ▼
esp3dCommands.process(msg)
```

响应通过 `process()` 异步返回。发送给单个 fd 的消息（`msg->request_id.id`，即对其自身命令的应答）总是发送到该 fd。广播（`request_id.id == 0`）在启用认证时，只发送给处于 `authorized` 状态且在流超时时间内收到过数据的套接字（`getStreamSessionTimeout()`、`[ESP510]STREAM=`，0 = 不过期）；未启用认证时则为 `BroadcastTxt()`。该过滤器只获取槽位锁，绝不会调用认证服务。

`handle()` 每秒调用一次 `checkSessions()`：记录已消失的套接字（被逐出、或在别处被清除）会失去 `authorized`。`revoke(fd)`（由 `[ESP500]LOGOUT` 调用）会立即将其丢弃。

完整模型请参见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

### WebUI 服务 — `ESP3DWebUiService`

**文件：** `main/modules/websocket_server/esp3d_webui_service.h`
**编译开关：** `ESP3D_WEBUI_SERVER_FEATURE`

在基类基础上扩展，用于面向浏览器的端点。

| 方法 | 用途 |
|--------|---------|
| `onOpen()` | 启用认证时，首先要求来自 `ESPSESSIONID` cookie 的有效且非访客的 HTTP 会话（`/ws` 承载机器流）；否则拒绝升级。该检查在替换上一个客户端**之前**执行，因此访客永远无法把已认证的页面挤下线。随后注册该客户端，用 `setHttpSession()` 保存 cookie 会话，并发送 `currentID` 与 `activeID` 同步帧，以便浏览器协调哪个标签页持有活动会话。 |
| `onMessage()` | 接受来自浏览器的 TEXT 命令（委托给 `processTextFrame()`）；将传入的 BINARY 帧原样作为 CNC 流字节转发，不做任何修改。`PING` 检查的是该套接字**打开时**使用的会话（而不是 PING 中指定的 id）；若该会话已不存在则关闭套接字，否则该 PING 计为一次活动，应答中给出剩余时间。 |
| `process(msg)` | 接收来自固件流水线的响应；当 `msg->request_id.id == 0` 时广播，否则单播给指定的 fd。启用认证时，在数据发出的那一刻按接收方检查会话（`hasValidSession()`），因此登出或会话过期与流结束之间不存在时间窗口。 |
| `pushText(msg)` | 向每个 `/ws` 客户端发送 TEXT，采用相同的按接收方会话检查（未启用认证时为 `BroadcastTxt()`）。由 `pushNotification()` 和 HTTP 上传错误路径（`pushError()`）使用。 |
| `pushNotification(msg)` | 将 `msg` 包装为 `NOTIFICATION:<msg>` TEXT 帧并用 `pushText()` 发送。由 `[ESP600]` 命令处理器调用。 |
| `handle()` | 先执行基类的 `handle()`，然后（启用认证时）每秒关闭所有 HTTP 会话已消失的套接字：WebUI 登出、`[ESP510]HTTP=` 超时到达。`hasValidSession()` 是只读的：发送数据和本检查都不会让会话保持存活。 |

完整的 `/ws` 文本帧词汇（`currentID`、`activeID`、`PING`/`PONG`、`NOTIFICATION`、`ERROR`、`SENSOR`）请参见 `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1。

---

### 数据服务 — `ESP3DWsDataService`

**文件：** `main/modules/websocket_server/esp3d_ws_data_service.h`
**编译开关：** `ESP3D_WS_SERVER_SERVICE_FEATURE`

在基类基础上扩展，增加用于文件上传和下载的 **ESP3D Binary Protocol V1**。该套接字上的 TEXT 帧仍通过继承的 `processTextFrame()` 路径承载 ESP 命令和 G 代码——两种帧类型在同一条连接上复用。

#### 关键常量

| 常量 | 值 | 说明 |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | 每个二进制帧的最大数据负载字节数 |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | 传输帧中文件路径的最大长度 |
| `WS_BINARY_PROTOCOL_V1` | 1 | 在 RS 空闲响应中返回的协议版本字节 |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | 注册的 URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | 在此端点上协商的 WebSocket 子协议 |

#### 二进制帧头

所有 V1 二进制帧共用一个固定的 4 字节帧头：

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### 二进制协议操作码

| 操作码 | 方向 | 含义 |
|--------|-----------|---------|
| `SR` | 客户端 → ESP | 状态请求 |
| `RS` | ESP → 客户端 | 状态响应 |
| `SU` | 客户端 → ESP | 开始上传（路径 + 文件名 + 总大小） |
| `US` | ESP → 客户端 | 上传开始 ACK |
| `UP` | 客户端 → ESP | 上传数据包（4 字节包 id + 数据） |
| `PU` | ESP → 客户端 | 上传包 ACK（状态字节 + 4 字节包 id） |
| `EU` | 客户端 → ESP | 上传结束 |
| `UE` | ESP → 客户端 | 上传结束 ACK |
| `SD` | 客户端 → ESP | 开始下载（路径 + 文件名） |
| `DS` | ESP → 客户端 | 下载开始 ACK + 文件大小 |
| `DP` | ESP → 客户端 | 下载数据包（4 字节包 id + 数据） |
| `PD` | 客户端 → ESP | 下载包 ACK |
| `ED` | ESP → 客户端 | 下载结束 |
| `DE` | 客户端 → ESP | 下载结束 ACK |
| `NK` | 任意一方 | NAK / 重传请求 |
| `CM` | 客户端 → ESP | 命令字节 —— `A`（0x41）= 中止 |

#### 负载中使用的状态字节

| 字节 | 十六进制 | 使用于 | 含义 |
|------|-----|---------|---------|
| `O` | 0x4F | US、PU、UE、DS、RS | 空闲 / 正常 |
| `E` | 0x45 | US、PU、UE、DS、RS | 错误 |
| `B` | 0x42 | US、DS、RS | 忙（另有传输正在进行） |
| `A` | 0x41 | UE、RS | 已中止 |
| `U` | 0x55 | RS 负载 | 上传进行中 |
| `D` | 0x44 | RS 负载 | 下载进行中 |
| `L` | 0x4C | RS、US、UE、DS、PU | 需要登录（已启用身份验证，套接字未通过验证），与 ESP3D 相同 |

#### 二进制帧与身份验证（a14）

启用身份验证后，每个二进制帧在任何分发之前都要经过与 TEXT 相同的会话校验（`socketLevel()`），因此访客永远不会到达处理函数。被接受的帧会重置会话不活动超时，因此长时间上传或下载不会中途过期。访客帧由 `refuseGuestFrame()` 应答，映射关系与 ESP3D 相同：

| 请求 | 应答 |
|---|---|
| `SR` | `RS` `L`（无版本字节：这是拒绝，而非能力探测） |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + 包 id（缺失时为 `0xFFFFFFFF`） |
| `PD`、`DE`、`NK`、`CM`、未知 | 不应答，忽略 |

如果该访客正是正在进行的传输的所有者（它失去了会话：登出、密码错误、超时），则传输会被中止，而不是保留文件和忙状态。

#### 传输状态机

同一时刻只有一个传输处于活动状态。当一个传输正在进行时，第二个客户端尝试启动会在 ACK 中收到 `B`（忙）。

```
               ┌─────────────────────────────────────┐
               │              idle                   │
               │  SR → RS(O + version byte = 1)      │
               └──────┬───────────────┬──────────────┘
                      │               │
              SU received         SD received
              send US(O)          send DS(O) + file size
                      │               │
             ┌────────▼──┐    ┌───────▼────────┐
             │ uploading │    │  downloading   │
             │           │    │                │
             │ UP → PU   │    │  PD → send DP  │
             │  (O or E) │    │                │
             └─────┬─────┘    └──────┬─────────┘
                   │                 │
    EU / CM(A) / error / disconnect  │
    ────────────────────────────►    │
                                     │
             ED / CM(A) / error / disconnect
             ──────────────────────────────►
                                           idle
```

`abortTransfer()` 会关闭已打开的文件句柄，将 `_transfer.state` 重置为 `idle`，并清除 `_transfer.client_fd`。它在以下情况被调用：
- `onClose()` —— 传输进行中客户端断开连接
- `handleCommand()` —— 客户端发送 `CM A`（中止命令）
- 二进制会话闸门 —— 传输所有者失去了其会话

上传结束时，如果文件由 WebUI PSRAM 缓存提供，`webUiPsramCache.invalidate(full_path)` 会丢弃过期的缓存副本（其他情况下为空操作，参见 [http_service.md](http_service.md)）。

关于完整的逐帧时序、RS 载荷布局、能力探测握手以及测试说明，请参见 `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2。

---

## 连接生命周期

```
Client                        ESP3DHttpService / ESP3DWsService
  │                                       │
  │── HTTP GET /ws (Upgrade: websocket) ──►│
  │                                        │ http_handler() → onOpen()
  │                                        │   addClient(fd)
  │                                        │   getpeername() → record peer IP
  │◄── 101 Switching Protocols ────────────│
  │◄── TEXT: welcome frame ────────────────│  WebUiService: currentID + activeID
  │                                        │  DataService:  "Welcome to ESP3D-X V…"
  │                                        │
  │── TEXT: [ESP720]\n ────────────────────►│
  │                                        │ onMessage() → processTextFrame()
  │                                        │   buffer → flush on \n
  │                                        │   pushMsgToRxQueue()
  │                                        │     authenticate / look up session
  │                                        │     esp3dCommands.process(msg)
  │◄── TEXT: response ─────────────────────│ process(response_msg) → pushMsgTxt(fd)
  │                                        │
  │── BINARY: SR (DataService only) ───────►│
  │◄── BINARY: RS(O, version=1) ───────────│
  │                                        │
  │── WS CLOSE ────────────────────────────►│
  │                                        │ onClose(fd)
  │                                        │   abortTransfer() if uploading/downloading
  │                                        │   clearSession(session_id)  [if auth enabled]
  │                                        │   free slot (_clients[i].socket_id = -1)
```

---

## 认证集成

启用 `ESP3D_AUTHENTICATION_FEATURE` 时：

1. **`/ws`（WebUI）：** 只有在携带有效的、非访客的 HTTP cookie 会话时才会接受该套接字。它引用该会话（`http_session_id`），并在会话不再有效时立即关闭（每次发送时检查，并且每秒检查一次）。因此，从 WebUI 注销或执行 `[ESP510]HTTP=` 都会关闭该数据流。
2. **`/wsdata`：** 客户端在一行中用 `pwd=<password>` 登录。`pushMsgToRxQueue()` 通过 `getAuthenticatedLevel()` 获取级别，成功后调用 `createRecord()`；会话 id 存储在 `ESP3DWebSocketInfos::session_id` 中。
3. 级别会在**每一**行和每个二进制帧上检查（`socketLevel()`），而不仅在第一个上。会话一旦消失（不活动超时 `[ESP510]STREAM=`、注销、密码错误），套接字会重新变为访客，新的 `pwd=` 会开启新会话。访客只能发送 ESP 命令。
4. 广播数据只发给已授权的套接字（`authorized` 标志、数据流超时）；对某个套接字自身命令的应答则始终发送。`[ESP500]LOGOUT` 会调用 `revoke(fd)`。
5. `onClose()` 为其拥有的会话调用 `clearSession(session_id)`。`end()` 调用 `clearSessions(authClientType())`，在服务停止时清除残留记录，而不影响另一个服务的会话。`/ws` 的 HTTP 会话在那里永远不会被清除（它属于 WebUI 页面）。
6. 两个服务在不同的 `ESP3DClientType` 值下注册会话 —— `/ws` 使用 `webui_websocket`，`/wsdata` 使用 `websocket_server` —— 因此它们的记录彼此独立，绝不会冲突。

完整模型：[esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

## 与 HTTP 服务的集成

`ESP3DWsService` **不会**打开自己的 TCP 套接字。它从 `ESP3DHttpService` 借用 `httpd_handle_t`，并在其上注册 URI 处理程序。`ESP3DHttpService::begin()` 构造 `ESP3DWebSocketConfig` 结构体，并在 HTTP 服务器启动后对每个 WebSocket 服务调用 `begin()`。

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

实际影响：

- 两个 WebSocket 端点与 HTTP 共享同一个 TCP 端口（默认 80）。
- 停止 `ESP3DHttpService` 会隐式终止所有 WebSocket 连接。
- WebSocket 连接会计入 `esp_httpd` 的 `max_open_sockets`，与 HTTP 客户端共享。

---

## 构建配置

| CMake 选项 | C 宏定义 | 作用 |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | 编译 `ESP3DWebUiService`，注册 `/ws` 处理器 |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | 编译 `ESP3DWsDataService`，注册 `/wsdata` 处理器 |
| `SOCKET_CLIENT_SERVICE` ON | — | 与任一 WS 服务器选项**互斥**——`cmake/sanity_check.cmake` 将报错 |

> `sanity_check.cmake` 会拒绝将 `WS_SERVER_SERVICE` 或 `WEBUI_SERVER` 与 `SOCKET_CLIENT_SERVICE` 组合的构建。两种 CNC-over-WiFi 传输模型（TCP socket 客户端与 WebSocket 服务器）在无 PSRAM 的开发板上无法安全共享 lwIP 协议栈。

---

## 关键常量

| 符号 | 默认值 | 说明 |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | 每客户端文本累积缓冲区，在 `begin()` 时按槽位分配一次 |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | 静态接收帧缓冲区；超过此大小的帧将回退到堆分配 |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | 每个二进制上传/下载数据包的有效载荷字节数 |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | 传输帧中文件路径的最大长度 |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | 为数据端点注册的 URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | 在 `/wsdata` 上协商的 WebSocket 子协议 |

---

## 相关文档

| 文档 | 关系 |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | 出站 WebSocket 客户端——将手持控制器连接到远程 CNC WebSocket 服务器；同级传输模块 |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | 父模块概述，涵盖所有网络传输和功能标志兼容性 |
| [network.md](network.md) | `ESP3DNetwork` 编排器，启动 HTTP 服务，从而启动这些 WS 端点 |
| [wifi.md](wifi.md) | WiFi 客户端/AP——任何 WebSocket 服务器操作的前提条件 |
| [socket_server.md](socket_server.md) | 原始 TCP socket 服务器——在无 HTTP 开销的情况下连接工具，作为 WebSocket 的替代方案 |
| [esp3d_core.md](esp3d_core.md) | 在整个入站路由路径中使用的 `ESP3DClient` / `ESP3DMessage` 类型 |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()`——从 `pushMsgToRxQueue()` 调用的命令分发器 |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | **权威**的逐帧 V1 二进制协议参考、`/ws` 文本词汇、能力探测序列和测试说明——实现客户端前请先阅读 |


## 设计文档（仓库）

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
