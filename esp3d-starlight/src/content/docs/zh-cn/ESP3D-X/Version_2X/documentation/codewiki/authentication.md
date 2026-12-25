---
title: "认证模块"
---

# 认证模块

`main/modules/authentication/` 的参考文档。涵盖数据结构、完整的 `ESP3DAuthenticationService` API、会话机制、NVS 设置以及集成点。关于服务生命周期、由 `ESP3DNetworkServices` 进行的编排以及各服务的防御性清除，见
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 编译期特性开关

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | 作用 |
|---|---|
| **ON** | 完整的基于会话的认证处于活动状态。密码和超时时间从 NVS 加载。所有会话管理 API 都会被编译进来。 |
| **OFF** | 每次认证检查都无条件返回 `ESP3DAuthenticationLevel::admin`。没有会话、没有互斥锁、没有 NVS 读取。零运行时开销。 |

该标志在整个模块中以及每个命令处理器（`esp0.cpp`、`esp550.cpp`、`esp555.cpp`、
`esp510.cpp`、…）中都通过 `#if ESP3D_AUTHENTICATION_FEATURE` 进行检查。

---

## 认证级别

定义于 `main/modules/authentication/esp3d_authentication_types.h`：

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

命令处理器隐式使用了 `guest < user < admin` 这一顺序——要求 `admin` 的命令会拒绝任何低于它的级别。

当 `ESP3D_AUTHENTICATION_FEATURE` 为 **OFF** 时，`getAuthenticatedLevel()`
无论传入什么密码参数都始终返回 `admin`，因此所有命令无需凭据即可访问。

---

## 数据结构

### `ESP3DAuthenticationRecord`

定义于 `main/modules/authentication/esp3d_authentication_records.h`。
仅当 `ESP3D_AUTHENTICATION_FEATURE` 为 ON 时生效。

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** 用于区分共享同一列表的不同传输方式所产生的会话。当前使用的取值：

| `ESP3DClientType` | 创建该记录的服务 |
|---|---|
| `webui` | HTTP 登录处理器（`esp3d_login.cpp`），cookie `ESP3D_SESSIONID` |
| `webui_websocket` | WebSocket `/ws` 端点（`esp3dWsWebUiService`） |
| `websocket_server` | WebSocket `/wsdata` 端点（`esp3dWsServerDataService`） |
| `socket_server` | Telnet / 原始套接字服务器（`esp3d_socket_server.cpp`） |

**`last_time`** 在记录创建时被设置为 `esp3d_hal::millis()`，并在有活动时刷新，
因此两个超时都是**不活动**超时：HTTP 服务在每次已认证请求（以及 `/ws` 上的 WebUI `PING`）时刷新它，
流客户端则通过 `touchRecord()` 在每收到一行或一帧时刷新。

**内存开销**：每条记录约 50 字节（固定大小的结构体，每个字段都不做堆分配）。
在 `MAX_SESSION_RECORDS = 10` 时，会话列表最多占用约 500 字节堆内存（含 `std::list` 节点开销）——
即使在最坏情况的蓝牙配置下（约 10 KB 可用堆）也可以接受。

---

## `ESP3DAuthenticationService`

单例，在 `esp3d_authentication.h` 中以 `extern` 声明：

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

该实例定义在 `esp3d_authentication.cpp` 中。不要创建额外的实例——
互斥锁、会话列表和密码都是实例私有的。

### 生命周期 API

| 方法 | 作用 |
|---|---|
| `begin()` | 从 NVS 读取 `_admin_pwd`、`_user_pwd`、`_session_timeout` 和 `_stream_session_timeout`（a14）。**不会**触碰 `_sessions`。 |
| `handle()` | 调用 `purgeExpiredSessions()`。由 `ESP3DNetworkServices::handle()` 在每个循环周期调用。 |
| `end()` | 清除密码并调用 `clearAllSessions()`。 |

只有 `ESP3DNetworkServices` 会调用这些方法——HTTP、WebSocket 和套接字服务器
都不会直接调用。完整的编排顺序见
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

### 密码校验

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` 先检查 admin，再检查 user，若都不匹配则返回 `guest`。
`isAdmin()` 和 `isUser()` 在参数为 `nullptr` 时都返回 `false`。当该特性为 OFF 时，
它们始终返回 `true` / `admin`。

密码使用 `std::string::operator==` 比较——与 NVS 中存储的值进行精确、区分大小写的
二进制匹配。

### 会话 ID 生成

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

使用**硬件随机数发生器的 12 字节**（`esp_fill_random()`，96 个随机位）生成 24 个字符的大写十六进制字符串。
自 a14 起不再混入任何可预测的内容：没有 `millis()`、IP 或套接字（之前的 ID 是把 8 个随机字节与 4 字节的 `millis()` 混合）。
长度仍为 24，因为 cookie 解析器、`clearSession()` 和 `/ws` 握手都会检查该长度。只要 WiFi 或蓝牙开启，`esp_random()` 就是真正的随机数发生器，而在可以创建网络会话时它们总是开启的。

结果写入一个 `static char[25]` 缓冲区——**非线程安全且不可重入**。
调用方必须在任何其他调用之前复制返回的指针。
`source_addr` 和 `socketId` 参数仅为 API 兼容性而接受，但不会被使用。

### 会话管理 API

当 `ESP3D_AUTHENTICATION_FEATURE` 为 OFF 时，所有方法都是空操作或返回安全的默认值。

#### 创建

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

如果 `sessionId` 为 null、为空或超过 24 个字符，则返回 `false`。
获取 `_sessions_mutex` 后：

1. 调用 `purgeExpiredSessions_nolock()`，在插入前收缩列表。
2. 如果 `_sessions.size() >= MAX_SESSION_RECORDS`（10），则淘汰所有客户端类型中
   `last_time` 最小的记录。
3. 将新记录推入 `_sessions` 的末尾。

#### 读取

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

两者都返回指向列表中记录的原始指针，未命中时返回 `NULL`。只有在没有并发的
`clearSession()` 或 `clearAllSessions()` 运行时该指针才有效。
请在同一请求处理器的作用域内立即使用。
当 `socketId == -1` 时，`getRecord(-1, client_type)` 匹配任意套接字。

#### 更新

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

更新第一条匹配记录的 `level` 字段。如果未找到匹配项则返回 `false`。

#### 清除——单个会话

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` 要求字符串恰好为 24 个字符，否则返回 `false`。
`clearSession(socketId, client_type)` 会移除与该组合匹配的**所有**记录，
并在至少移除一条时返回 `true`。

#### 清除——批量

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` 由各服务在自己的 `end()` 中调用，用于清除其对应的分组。
`clearAllSessions()` 由 `ESP3DNetworkServices::end()` 调用。

#### 流安全检查（a14）

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()`：查找、过期检查和刷新**在同一把锁下**完成，因此不会有记录指针离开该服务。当会话有效时返回 `true` 和级别（其不活动计时器会重启；`idle_ms` 给出本次刷新前的空闲时间，用于 WebUI `PING` 应答）。尚未被 `handle()` 清除的过期记录会被清除并返回 `false`。WebSocket 和 telnet 服务在每收到一行 / 一帧时都会使用它。
- `isValidSession()`：对该客户端类型的会话进行只读检查；**不会**重启计时器（用于周期性的 `/ws` 检查：发送数据和检查都不能让会话保持存活）。
- `timeoutFor()`：为 `socket_server`（telnet）和 `websocket_server`（`/wsdata`）返回流超时——它们没有像 WebUI `PING` 这样的保活机制；对其他客户端类型则返回 HTTP 超时。

逐行模型见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

#### 计数

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

返回给定客户端类型的记录数量。不区分已过期但尚未清除的记录与活跃记录。

### 会话过期与淘汰

两条独立的策略限制会话列表：

| 策略 | 触发条件 | 规则 |
|---|---|---|
| **基于时间的过期** | 通过 `handle()` → `purgeExpiredSessions()` 周期性执行 | 移除所有满足 `millis() − last_time ≥ timeoutFor(client_type)` 的记录。超时值为 `0` 时仅禁用该类会话的过期。 |
| **容量淘汰** | 在 `createRecord()` 时当 `size >= 10` | 淘汰 `last_time` 最小的记录，不区分客户端类型。 |

超时获取函数将存储的分钟转换为毫秒：

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

两者都通过 `[ESP510]` 设置（`HTTP=` / `STREAM=`，单位为分钟，0–255）。自 a14 起，
当 HTTP 超时为 0 时清除操作不再提前返回：每条记录都按自己的超时进行检查。

### 线程安全

`_sessions_mutex`（一个 POSIX `pthread_mutex_t`）将 `_sessions` 上的每次读写串行化。

- 获取、操作、释放——在持有互斥锁期间不会调用外部服务。锁内的 `esp3d_log` 调用是可以接受的。
- `purgeExpiredSessions_nolock()` 是不加锁的版本，只在已经持有互斥锁的 `createRecord()` 内部调用。
- `getRecord()` 在释放互斥锁后返回原始指针。这是一个已知并被接受的 TOCTOU 残留风险：
  调用方在同一请求处理器内立即使用该指针，此处预期不会有并发的清除操作。流路径
  则改用 `touchRecord()` / `isValidSession()`（不会有指针离开该服务）。

---

## NVS 设置

仅当 `ESP3D_AUTHENTICATION_FEATURE` 为 ON 时生效。
定义于 `main/core/includes/esp3d_settings_defs.inc`：

| 设置索引 | 类型 | 默认值 | 说明 |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | admin 级别密码 |
| `esp3d_user_password` | string | `"user"` | user 级别密码 |
| `esp3d_session_timeout` | uint8 | `0` | HTTP 会话不活动超时（分钟）；`0` = 永不过期 |
| `esp3d_stream_session_timeout`（a14） | uint8 | `0` | 流（telnet、`/wsdata`）不活动超时（分钟），NVS 键 `auth_stream_to`，INI `[services] Stream_session_timeout`；`0` = 永不过期 |

**读写这些设置的 ESP 命令：**

| 命令 | 涉及的设置 |
|---|---|
| `ESP550` | 管理员密码（读/写） |
| `ESP555` | 用户密码（读/写） |
| `ESP510` | 会话超时（读/写） |
| `ESP400` / `ESP401` | 批量设置导出 / 写入（包含以上三项） |

在任何密码或超时变更后都必须调用 `begin()`，以从 NVS 重新加载内存中的值。
目前只有完整的网络重启（`ESP3DNetworkServices::end()` + `begin()`）这一条代码路径
会触发它。

## 集成点

### HTTP 服务（`ESP3DHttpService`）

- 登录成功时通过 `createRecord()` 创建会话；会话 ID 以 `ESP3D_SESSIONID`
  cookie 的形式发送。
- 在每个经过身份验证的请求中通过 `getRecord(sessionId)` 查找会话。
- 在显式登出时调用 `clearSession(sessionId)`。
- 在其自身的 `end()` 中调用 `clearSessions(ESP3DClientType::webui)`。

HTTP 会话基于 cookie，其生命周期长于底层的 TCP socket，因此除了针对单个
socket 的清理之外，还必须在 `ESP3DHttpService::end()` 中进行批量清理。

### WebSocket 服务（`ESP3DWsService`）

两个实例共用 `ESP3DWsService`，通过 `authClientType()` 区分：
`webui_websocket` 对应 `/ws`，`websocket_server` 对应 `/wsdata`。
`pushMsgToRxQueue()` 调用 `createRecord()`，并将所产生消息的 `origin`
标记为相同的 `ESP3DClientType`，从而确保命令回复被路由回正确的端点，
而不是错误的广播池。每个实例都在其自身的 `end()` 中调用
`clearSessions(authClientType())`。

关于完整的路由说明，请参阅
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
中的 §"Client types sharing the session list" 以及
[websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

### Socket 服务器 / Telnet（`ESP3DSocketServer`）

- 在连接时通过 `createRecord()` 创建会话（`ESP3DClientType::socket_server`）。
- 通过 `getRecord(socketId, socket_server)` 查找会话。
- 在断开连接时调用 `clearSession(socketId, socket_server)`。
- 在其自身的 `end()` 中调用 `clearSessions(ESP3DClientType::socket_server)`。

### 设置界面

`main/display/cnc/screens/settings_list_screen.cpp` 中的 `onNetworkAuthClick`
会启动 PIN 输入屏幕，用于修改管理员密码。保存后，该值通过 `ESP550`
写入 NVS；需要完整重启网络服务才会生效。

---

## 相关文档

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — 服务
  编排、`begin()`/`end()` 的时序、各服务的防御性清理，以及客户端类型路由修复。
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — WebSocket 端点
  路由，以及 `authClientType()` 如何将身份验证与消息分发连接起来。
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — 计划中的
  WebSocket 身份验证改进（`esp3d-v2` 草案）。
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 更广泛的网络
  服务生命周期，它驱动着 `ESP3DNetworkServices::begin()`/`end()`。
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 与会话列表容量
  相关的堆内存预算与碎片化指导。
