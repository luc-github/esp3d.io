---
title: "网络与 Web 服务模块"
---

# 网络与 Web 服务模块

## 简介

**网络与 Web 服务**模块是 Pibot CNC Pendant 固件的核心连接层。它负责整个无线生命周期——从底层硬件启动，一直到让手持控制器与 CNC 控制器通信、提供 WebUI 服务并在本地网络上公告自身的应用层服务。

该模块运行在 **Core 0** 上的单个专用 FreeRTOS 任务中，并由一个二值互斥锁保护。所有子服务（HTTP 服务器、WebSocket 服务器、mDNS、SSDP、身份验证、NTP、通知以及 CNC 传输）**仅在所选无线接口完全就绪后**才启动，从而在 ESP32 紧张的内存约束下确保初始化过程稳定。

### 关键职责

| 职责 | 所有者 |
|---|---|
| 无线模式状态机（WiFi / 蓝牙 / 关闭） | `ESP3DNetwork` |
| FreeRTOS 任务生命周期与互斥锁 | `ESP3DXNetwork` / `networkTask` |
| WiFi STA 连接、重连、静态 IP | `ESP3DWifiClient` |
| WiFi AP 配网模式 | `ESP3DWifiClient` |
| 蓝牙经典 SPP（串口配置文件） | `ESP3DBTSerialClient` |
| 蓝牙 BLE（GATT 客户端） | `ESP3DBTBleClient` |
| HTTP / HTTPS 服务器与 REST 处理程序 | `ESP3DHttpService` |
| WebSocket 服务器 —— WebUI 通道 | `ESP3DWebUiService` |
| WebSocket 服务器 —— 二进制数据通道 | `ESP3DWsDataService` |
| mDNS / Bonjour 公告与扫描 | `ESP3DmDNS` |
| SSDP / UPnP 设备发现 | `ESP3Dssdp` |
| 基于会话的身份验证 | `ESP3DAuthenticationService` |
| NTP 时间同步 | `TimeService` |
| 推送通知（Telegram、电子邮件等） | `ESP3DNotificationsService` |
| TCP 套接字 CNC 传输（Telnet 风格） | `ESP3DSocketClient` |
| WebSocket CNC 传输 | `ESP3DWebsocketClient` |

---

## 模块架构

```mermaid
graph TB
    subgraph "核心 0 · 网络任务"
        XNet["ESP3DXNetwork\n任务启动器"]
        NT["networkTask\nFreeRTOS 任务"]
        SEM["xNetworkSemaphore\n二值互斥锁"]
        NET["ESP3DNetwork\n无线编排器"]
        SVC["ESP3DNetworkServices\n服务管理器"]
    end

    subgraph "无线层"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\n蓝牙 SPP"]
        BLE["ESP3DBTBleClient\n蓝牙 BLE"]
    end

    subgraph "Application Services (仅 WiFi)"
        HTTP["ESP3DHttpService\nHTTP / HTTPS 服务器"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - 数据"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\n会话认证"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\n推送通知"]
    end

    subgraph "CNC Transports (由 Services 启动)"
        SC["ESP3DSocketClient\nTCP 原始套接字"]
        WSC["ESP3DWebsocketClient\nWebSocket 客户端"]
    end

    XNet -->|"esp3d_task_create_pinned\n核心 0"| NT
    NT --> SEM
    NT -->|"开始 / 处理"| NET
    XNet -->|处理| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|WiFi 就绪时| SVC
    SVC --> HTTP
    SVC --> WSUI
    SVC --> WSDT
    SVC --> MDNS
    SVC --> SSDP
    SVC --> AUTH
    SVC --> NTP
    SVC --> NOTIF
    SVC --> SC
    SVC --> WSC
```

---

## 核心组件

### `ESP3DXNetwork` — 任务启动器

**文件：** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` 是在固件初始化期间由 [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) 调用的入口点。它唯一的工作就是创建 `networkTask` 这个 FreeRTOS 任务，然后通过任务循环把所有周期性工作交给 `ESP3DNetwork::handle()` 处理。

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

全局实例 `esp3dXnetwork` 由任务循环在内部使用，没有其他模块会直接调用它。

---

### `networkTask` — FreeRTOS 任务主体

**文件：** `main/modules/network/esp3d_x_network.cpp`

这是所有网络活动的主循环。它运行在 **Core 0** 上，且永不返回。

```mermaid
flowchart TD
    A([任务开始]) --> B[创建 xNetworkSemaphore]
    B --> C{WIFI_FEATURE？}
    C -->|是| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|否| E[esp3dNetwork.begin]
    D --> E
    E --> F{无限循环}
    F --> G[等待 10 毫秒]
    G --> H[获取互斥锁]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[释放互斥锁]
    K --> F
```

互斥锁（`xNetworkSemaphore`）用于串行化并发访问。任何调用网络 API 的其他任务都必须先获取该信号量。

---

### `ESP3DNetwork` — 无线电编排器

**文件：** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` 是一个 **final 单例**（`esp3dNetwork`），持有无线电模式状态机。它选择哪个无线电后端处于活动状态，并管理所有模式切换。

#### 无线电模式枚举

```mermaid
stateDiagram-v2
    [*] --> off : begin() / 默认
    off --> wifi_sta : setMode(wifi_sta)
    off --> wifi_ap : setMode(wifi_ap)
    off --> wifi_ap_config : setMode(wifi_ap_config)
    off --> wifi_ap_limited : setMode(wifi_ap_limited)
    off --> bluetooth_serial : setMode(bluetooth_serial)
    off --> bluetooth_ble : setMode(bluetooth_ble)
    off --> none : setMode(none)

    wifi_sta --> off : setMode(off)
    wifi_ap --> off : setMode(off)
    wifi_ap_config --> off : setMode(off)
    wifi_ap_limited --> off : setMode(off)
    bluetooth_serial --> off : setMode(off)
    bluetooth_ble --> off : setMode(off)
    none --> off : setMode(off)

    wifi_sta --> wifi_ap : 模式切换
    bluetooth_serial --> bluetooth_ble : 模式切换
```

| `ESP3DRadioMode` | 值 | 说明 |
|---|---|---|
| `off` | 0 | 无线电已禁用 |
| `wifi_sta` | 1 | WiFi 站点 —— 连接到已有的 AP |
| `wifi_ap` | 2 | WiFi 接入点 —— 自建网络 |
| `wifi_ap_config` | 3 | WiFi AP 配置 / 强制门户（captive portal） |
| `bluetooth_serial` | 4 | 蓝牙经典（SPP 配置文件） |
| `bluetooth_ble` | 5 | 低功耗蓝牙（GATT） |
| `wifi_ap_limited` | 6 | 功能受限的 WiFi AP |
| `none` | 7 | 无线电已初始化但空闲 |

**启动校验（a14）：** 从 NVS 读取到的无线电模式如果不是有效值（例如 255，由 `[ESP110]WIFI-STA` 在该设置被校验之前写入），则会被默认值替换，而不是让无线电处于未定义状态。

**从配置回退模式重新加入 STA（`[ESP109]`，a14）：** 当 `wifi_sta` 启动失败并回退启动配置 AP（`wifi_ap_config`）时，会设置 `_in_sta_fallback`（并且当设置 `esp3d_sta_fallback_retry` 开启时，会向所有客户端发送 `"Waiting for STA network"`）。每 2 分钟（`STA_FALLBACK_RETRY_INTERVAL_MS`），网络任务上的 `handleStaFallbackRetry()` 会扫描已配置的 STA SSID（阻塞式，约 2 秒，按该 SSID 过滤，因此不会在 RAM 中保留 AP 列表），工作在 APSTA 模式下以便 AP 继续运行。当该 SSID 可见时，它会发送 `"STA network found, reconnecting"` 并调用 `setMode(wifi_sta)`；如果该次尝试失败，`setMode()` 会像启动时一样回退到配置 AP。在以下情况下会跳过重试：有站点正在使用配置 AP（扫描会改变信道）、另一次扫描正在进行中（WiFi 扫描屏幕和 `[ESP410]` 会自行切换到 APSTA）、该设置已关闭，或保存的无线电模式不是 `wifi_sta`。任何其他模式切换都会清除 `_in_sta_fallback`。

> ⚠️ **互斥：** 在此硬件上 WiFi 和蓝牙不能同时运行（没有 PSRAM）。`cmake/sanity_check.cmake` 在构建时强制执行这一点。参见 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

#### 关键方法

| 方法 | 说明 |
|---|---|
| `begin()` | 从 NVS 设置读取模式，启动已配置的无线电后端 |
| `handle()` | 每 10 ms 调用一次 —— 轮询活动传输层并触发服务更新 |
| `end()` | 停止所有活动服务和无线电 |
| `setMode(mode, restart)` | 同步模式切换；停止当前模式，启动新模式 |
| `setModeAsync(mode)` | 提交一次模式变更，在下一次 `handle()` 周期执行（在回调中调用是安全的）。`_async_radio_mode` 是 `std::atomic`，通过 `exchange(none)` 消费，因此在 `handle()` 消费上一个请求期间提交的请求永远不会丢失（a14） |
| `radioIsCncLink()`（静态，a14） | 当 CNC 输出客户端经由无线电传输时为 `true`（socket / WebSocket 客户端、蓝牙串口 / BLE）。只有在这种情况下，无线电各层（WiFi、网络、网络服务）才可以写入 `connection_status` / `server_status`；使用串口 / UART Ext / USB 输出时，无线电仅用于远程或调试访问，这些值属于 CNC 传输层。无线电层的写入通过 `setCncLinkStatus()` 进行 |
| `getLocalIp()` | 返回活动 STA 接口的 `ESP3DIpInfos`（IP + DNS） |
| `getBTMac()` | 返回蓝牙 MAC 地址字符串 |

---

### `ESP3DNetworkServices` — 服务管理器

**文件：** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` 在 WiFi 协议栈就绪后启动所有应用层服务。它使用带绝对截止时间的**延迟启动**，以吸收 WiFi IP 获取的延迟并避免密集轮询。

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as 身份验证
    participant HTTP as HTTP 服务
    participant WS as WebSocket 服务
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as 时间服务
    participant NOTIF as 通知

    NET->>SVC: begin() [获取 IP 后]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: 注册 WebSocket 处理程序
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: 延迟约 500 毫秒（避免 lwIP 竞态）
    SVC-->>MDNS: begin() [截止期限之后]
    Note over SVC,SSDP: 延迟约 500 毫秒
    SVC-->>SSDP: begin() [截止期限之后]
    Note over SVC: Socket / WS client started\nif SOCKET_CLIENT / WS_CLIENT feature ON
    SVC-->>SVC: SocketClient / WsClient begin()
```

延迟启动状态按服务分别跟踪，使用布尔标志和 `int64_t` 截止时间戳：

```cpp
// Excerpt from ESP3DNetworkServices private members
bool _mdns_defer_pending;
std::int64_t _mdns_defer_deadline_ms;
bool _ssdp_defer_pending;
std::int64_t _ssdp_defer_deadline_ms;
#if ESP3D_SOCKET_CLIENT_FEATURE
bool _socket_client_defer_pending;
std::int64_t _socket_client_defer_deadline_ms;
#endif
```

> ℹ️ 只有在启用 `ESP3D_WIFI_FEATURE` 时才会实例化 `esp3dNetworkServices`。

---

## WiFi 子模块

**文件：** `main/modules/wifi/esp3d_wifi_client.h`、`esp3d_wifi_sta.cpp`、`esp3d_wifi_ap.cpp`

`ESP3DWifiClient`（全局 `esp3dWifiClient`）通过 ESP-IDF WiFi 驱动管理 STA 和 AP 两个 netif。单个 FreeRTOS 事件组（`_s_wifi_event_group`）将连接状态与网络任务同步。

### WiFi STA 连接流程

```mermaid
sequenceDiagram
    participant NW as ESP3DNetwork
    participant WC as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues

    NW->>WC: connect()
    WC->>WC: esp_wifi_start()
    EVT-->>VAL: connection_status = "T"
    EVT->>WC: esp_wifi_connect()
    alt 已获取 IP（IP_EVENT_STA_GOT_IP）
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: 设置 WIFI_CONNECTED_BIT
        WC-->>NW: connect() 返回 true
        NW->>NW: esp3dNetworkServices.begin()
    else 认证失败（密码错误）
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: 设置 WIFI_FAIL_BIT
        WC-->>NW: connect() 返回 false
    else 断开／重试
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [重试循环]
    else 超过最大重试次数
        EVT->>WC: 设置 WIFI_FAIL_BIT
        WC-->>NW: connect() 返回 false
    end
```

### 连接状态值

发布到 [`ESP3DValues`](Core_Platform_and_Infrastructure.md)（`ESP3DValuesIndex::connection_status`），并由 UI 层消费（参见 [UI 框架与屏幕](UI_Framework_and_Screens.md)）。自 a14 起，WiFi 层和网络层仅在无线电为 CNC 链路时（`ESP3DNetwork::radioIsCncLink()`）才写入该值（以及 `server_status`）；否则这两个值由 CNC 传输层负责。

| 值 | 含义 | 触发条件 |
|---|---|---|
| `"U"` | 未连接 —— 没有无线电处于活动状态 | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | 尝试中 —— STA 连接正在进行 | `WIFI_EVENT_STA_START` handler |
| `"C"` | 已连接 —— 已获取 IP，服务正在运行 | `IP_EVENT_STA_GOT_IP` handler |
| `"?"` | 未知 / 丢失 —— 正在重试或已超时 | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | 认证失败 —— 密码错误，不再重试 | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### 自动重连逻辑

```mermaid
flowchart LR
    A[DISCONNECTED 事件] --> B{原因？}
    B -->|AUTH_FAIL 或\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\n设置 FAIL_BIT]
    B -->|其他| D{autoReconnect\n已禁用？}
    D -->|是| E[保持断开\nstatus = ？]
    D -->|否| F{retry_num <\nMAX_RETRY？}
    F -->|是| G[esp_wifi_connect\nretry_num++]
    F -->|否| H[设置 FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` 也会由 `userDisconnect()`（用户通过界面发起的断开连接）设置。它会在每个 `WIFI_EVENT_STA_START` 事件时被清除，以便显式的模式切换和重启能正常工作。

### `ESP3DIpInfos` 结构

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

由 `ESP3DWifiClient::getLocalIp()` 填充，供 HTTP 服务、mDNS 和 SSDP 使用。

---

## 蓝牙子模块

> ⚠️ 在此平台上，WiFi 和蓝牙是**互斥**的。CMake 构建系统禁止同时启用两者。

### 蓝牙经典 SPP — `ESP3DBTSerialClient`

**文件：** `main/modules/bt_serial/`  
有关完整的传输层细节，请参阅[通信传输层](Communication_Transports.md)。

该客户端实现了一个四状态连接状态机，并采用了所有 CNC 传输层共有的初始化命令 / 自动重连模式：

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : 稳定延迟（500 毫秒）
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / 错误
    CONNECTING --> DISCONNECTED : AUTH_FAIL / 超时
```

关键实现细节：
- `sendInitCommand()` 在 `STABILIZING → CONNECTED` 转换后发送一次
- RX 行组装缓冲区，刷新超时 1 500 ms（与 UART 串口相同）
- 初始化命令重试有 5 000 ms 的节流
- 使用 `pthread_mutex_t` 保护 TX 队列、RX 队列、RX 缓冲区和连接状态

### 蓝牙 BLE — `ESP3DBTBleClient`

**文件：** `main/modules/bt_ble/`  
完整传输细节请参见 [通信传输层](Communication_Transports.md)。

- 实现 GATTC（客户端），用于连接通告 UART-over-BLE 服务的 CNC 控制器
- MTU 协商（默认 23 字节，BTT 模块最大 247 字节）
- 与 BT 串口采用完全相同的自动重连模式和初始化命令协议

---

## HTTP 服务

**文件：** `main/modules/http/`

`ESP3DHttpService`（全局对象 `esp3dHttpService`）是一个基于 ESP-IDF `httpd` 的服务器，它提供内嵌 WebUI 服务、暴露 REST 命令接口，并为界面通道和数据通道承载 WebSocket 升级。

### 已注册的 URL 处理程序

| 路径 | 方法 | 描述 |
|---|---|---|
| `/` | GET | 重定向到 WebUI 首页 |
| `/command` | GET / POST | ESP3D 命令执行 |
| `/config` | GET | JSON 配置导出 |
| `/login` | POST | 会话登录（已启用认证） |
| `/files` | GET / POST | 闪存文件系统浏览与上传 |
| `/sdfiles` | GET / POST | SD 卡浏览与上传 |
| `/updatefw` | POST | OTA 固件 / 原始分区更新 |
| `/description.xml` | GET | SSDP UPnP 描述文件（已启用 SSDP） |
| `/favicon.ico` | GET | 浏览器图标 |
| `/ws` | WS 升级 | WebSocket — WebUI 通道 |
| `/wsdata` | WS 升级 | WebSocket — 二进制数据通道 |
| `/webdav/*` | DAV 动词 | WebDAV 文件访问（已启用 WebDAV） |
| `/snap` | GET | 摄像头快照（已启用摄像头） |

### 文件上传上下文

多部分上传通过 `PostUploadContext` 结构体进行路由——每个上传目标对应一个——使每个目标都能提供自己的写入器和完成处理程序：

```cpp
struct PostUploadContext {
    esp_err_t (*writeFn)(const uint8_t *data, size_t datasize,
                         ESP3DUploadState state, const char *filename,
                         size_t filesize);
    esp_err_t (*nextHandler)(httpd_req_t *req);
    uint packetReadSize;
    uint packetWriteSize;
    std::list<std::pair<std::string, std::string>> args;
};
```

上传目标：闪存文件系统、SD 卡、OTA 固件、原始分区（`ui_resources` 等）。

### WebUI PSRAM 缓存

当 PSRAM 可用时，`ESP3DWebUiPsramCache` 会预先将 WebUI 文件从闪存加载到 PSRAM 中，以加快 HTTP 服务速度。当两者都存在时，优先使用 `.gz` 压缩版本而非原始文件。自 a14 起，它受互斥锁保护，在 `httpd_start()` 之前重建，并可通过 `invalidate(path)` 丢弃单个条目；参见 [http_service.md](http_service.md)。

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{PSRAM 中\n缓存命中？}
    B -->|是| C[直接\n从 PSRAM 提供]
    B -->|否| D[从\n闪存文件系统流式传输]
```

缓存会在服务启动时以及闪存写入（上传、WebDAV）之后重建；`invalidate()` 会丢弃一个过期条目（WebSocket 上传、`preferences.json`）。

---

## WebSocket 服务

**文件：** `main/modules/websocket_server/`

两个 WebSocket 服务作为处理程序注册在 HTTP 服务器上，通过路径加以区分。

### `ESP3DWebUiService` — WebUI 通道（`/ws`）

继承 `ESP3DWsService`。处理由内嵌浏览器界面使用的实时命令/状态通道：
- 通过 `pushNotification()` 向已连接的 WebUI 客户端推送 JSON 通知
- 处理来自浏览器 → CNC 管道的文本格式 ESP3D 命令
- 在 WebSocket 打开时验证认证会话

### `ESP3DWsDataService` — 二进制数据通道（`/wsdata`）

继承 `ESP3DWsService`。实现用于文件传输的 V1 二进制线路协议：

```mermaid
sequenceDiagram
    participant C as WS 客户端
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST（二进制帧）
    S->>C: 状态帧

    C->>S: UPLOAD_START + 文件名 + 大小
    loop 每个数据包
        S->>C: UPLOAD_PACKET_ACK（packet_id）
        C->>S: UPLOAD_PACKET（有效载荷）
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + 路径
    loop 每个数据包
        S->>C: DOWNLOAD_PACKET (payload)
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

每个已连接的客户端都由 `ESP3DWebSocketInfos` 跟踪：

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

完整的二进制协议规范，请参阅 [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

---

## 发现服务

### mDNS — `ESP3DmDNS`

**文件：** `main/modules/mdns/esp3d_mdns.h`

以配置的主机名将手持控制器注册到本地网络，并将所有活动服务作为 mDNS TXT 记录进行公告。同时提供扫描 API，供 [`server_scan_screen`](UI_Framework_and_Screens.md) 用于发现附近的 ESP3D 设备。

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as 本地网络

    SVC->>DNS: begin() [在获取 IP 后延迟约 500 毫秒]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: 通告 _http._tcp、_esp3d._tcp、_device-info._tcp
    loop handle() 每个周期
        DNS->>DNS: refreshAnnouncements() [如有需要]
    end
```

关键方法：

| 方法 | 描述 |
|---|---|
| `begin()` | 初始化 mDNS 并注册所有服务 |
| `refreshAnnouncements()` | 在服务重启后重新注册 |
| `servicesScan(service, proto)` | 扫描 `_esp3d._tcp` 对端 |
| `getRecord(pos)` | 按索引返回一条扫描结果 |
| `freeServiceScan()` | 释放扫描结果占用的内存 |

完整的 TXT 记录说明，请参见 [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)。

### SSDP — `ESP3Dssdp`

**文件：** `main/modules/ssdp/esp3d_ssdp.h`、`components/SSDP_IDF/`

实现 UPnP 简单服务发现协议（Simple Service Discovery Protocol）。响应发往 `239.255.255.255:1900` 的 M-SEARCH 组播 UDP 数据包，并通过 HTTP `/description.xml` 端点提供设备描述 XML。

SSDP 任务通过 `ssdp_config_t` 配置，其中包含 UPnP UUID、友好名称、型号、制造商、演示 URL 以及服务描述等字段。

> ⚠️ **构建限制：** 当 `SOCKET_CLIENT_SERVICE` 开启时，**禁止**使用 `SSDP_SERVICE`。参见 `cmake/sanity_check.cmake` 和 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 认证服务

**文件：** `main/modules/authentication/`

`ESP3DAuthenticationService` 在所有已连接的客户端（HTTP、WebSocket、socket 服务器）之间管理基于会话的认证。

### 会话记录

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### 会话生命周期

```mermaid
flowchart TD
    A[客户端连接] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlevel = guest]
    C --> D{"登录 POST\n带密码"}
    D -->|管理员密码| E[updateRecord\nlevel = admin]
    D -->|用户密码| F[updateRecord\nlevel = user]
    D -->|错误| G[返回 403 / 未认证]
    E & F --> H{"周期性 handle()"}
    H --> I[purgeExpiredSessions\n基于 session_timeout 设置]
    H --> J[客户端断开连接]
    J --> K["clearSession\n(socket_id + client_type)"]
```

会话由 `pthread_mutex_t _sessions_mutex` 保护，因为该列表会被 httpd 工作线程、socket 服务器任务、WebSocket 服务以及 `handle()` 并发访问。

有关详细的认证流程，请参阅 [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 时间服务

**文件：** `main/modules/time/esp3d_time_service.h`

`TimeService`（全局变量 `esp3dTimeService`）配置 lwIP SNTP 同步并管理设备时钟。最多支持 `CONFIG_LWIP_SNTP_MAX_SERVERS` 个 NTP 服务器，以及可配置的 POSIX 时区字符串。

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() + 服务器列表
    SNTP-->>TS: 时间已同步（异步回调）
    loop 定期执行 handle()
        TS->>TS: getCurrentTime()
    end
```

---

## 通知服务

**文件：** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` 将多个推送通知后端抽象到统一的 `sendMSG(title, message)` 接口之后。当前生效的服务提供方在 `begin()` 期间根据设置选定。

| 提供方类 | 通道 |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | SMTP 邮件 |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

连接时的自动通知由 `_autonotification` 标志控制，可通过 HTTP 命令处理器进行设置。

有关架构详情，请参阅 [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)。

---

## CNC 网络传输方式

当手持控制器被配置为通过 WiFi 访问 CNC 控制器时，这些传输方式由 `ESP3DNetworkServices` 启动。同一时间只能有一个处于活动状态。

### TCP Socket 客户端 — `ESP3DSocketClient`

**文件：** `main/modules/socket_client/esp3d_socket_client.h`  
完整详情请参阅[通信传输方式](Communication_Transports.md)。另请参阅 [`docs/architecture/socket_client.md`](socket_client.md)。

```mermaid
flowchart LR
    A[begin] --> B[创建 RX 任务]
    B --> C{已连接？}
    C -->|否| D["connectToServer()\n非阻塞"]
    D --> E[5 秒重试退避]
    E --> C
    C -->|是| F["sendInitCommand()\n$I + 换行"]
    F --> G[readSocket 循环]
    G --> H{收到数据？}
    H -->|是| I[pushMsgToRxQueue]
    H -->|否| J{"Idle > ping\ninterval?"}
    J -->|是| K["发送 ? ping"]
    K --> G
    J -->|否| G
```

主要特性：
- RX 任务内部的自愈重试循环（无需外部监控）
- `stopAutoConnect()` 在 WiFi SSID/密码变化时阻止重连
- 针对连续出现的 ECONNRESET 错误设置退避计数器，给 Telnet 服务器留出清理失效会话的时间
- `_requires_explicit_connect` 标志用于控制是否自动启动

### WebSocket CNC 客户端 —— `ESP3DWebsocketClient`

**文件：** `main/modules/websocket_client/esp3d_websocket_client.h`  
完整细节请参见[通信传输层](Communication_Transports.md)。

- 连接到 CNC 控制器上的 WebSocket 端点（主机、端口、路径均可配置）
- 使用 `esp_websocket_client` IDF 组件，子协议可配置
- 内部的 `_chunk_queue` 安全地将 IDF 事件回调桥接到 RX 任务
- 与 socket 客户端使用相同的初始化命令（`$I\n`）和非活动 ping 模式
- `stopAutoConnect()` / `_requires_explicit_connect` 标志与 socket 客户端的 API 保持一致

> ⚠️ **构建约束：** `WS_CLIENT_SERVICE` 与 `SOCKET_CLIENT_SERVICE` 不能与 `WEBUI_SERVER`、`WS_SERVER_SERVICE` 或 `SSDP_SERVICE` 共存。参见 `cmake/sanity_check.cmake`。

---

## 数据流

### UI → 网络 → CNC（命令路径）

```mermaid
sequenceDiagram
    participant UI as UI 界面\n（LVGL · 核心 1）
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n（核心 0）
    participant TR as 当前传输通道\n（串口 / 蓝牙 / Socket / WS）
    participant CNC as CNC 控制器

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: 入队（普通 / 高优先级）
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: 通过传输通道发送原始字节
    CNC-->>TR: 响应行
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: 更新 ESP3DValues\n（位置、状态、…）
```

有关完整的 GCode 主机状态机与流量控制细节，请参见：
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### 网络服务启动顺序

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask（核心 0）
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as 各个服务

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned（核心 0）
    NT->>NT: 创建 xNetworkSemaphore
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: 从 NVS 读取模式
    NET->>NET: startWifiStaMode() [或 BT / AP …]
    Note over NET: WiFi STA 连接成功，已获取 IP
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: 通知 begin()
    Note over NSVC: 约 500 毫秒后延迟执行
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: 若启用 SOCKET/WS CLIENT 功能则延迟执行
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop 每 10 毫秒
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: 对每个活动服务调用 handle()
    end
```

---

## 组件交互图

```mermaid
graph LR
    subgraph "核心平台"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "网络模块"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (核心 1)"
        UI["UIManager\nScreens"]
        SSCAN["WiFi / BT / 服务器\n扫描界面"]
        SSET["设置界面"]
    end

    subgraph "CNC 集成"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"读取模式 / SSID / 凭据"| NET
    NET -->|"写入 connection_status"| VALUES
    VALUES -->|"通知"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"传输层"| GH
    GH <-->|"解析后的响应"| HANDLER
    HANDLER -->|"写入位置 / 状态"| VALUES
```

---

## 构建配置

网络模块完全由功能开关控制。相关选项在 `CMakeLists.txt` 中设置，并在 `cmake/sanity_check.cmake` 中校验。

### 功能开关

| CMake 选项 | 守卫宏 | 作用 |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi、HTTP、WebSocket 服务器、mDNS、SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | 蓝牙经典 SPP 传输 |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | 蓝牙 BLE（GATT）传输 |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | TCP socket CNC 传输 |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | WebSocket CNC 传输 |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | 内置 WebUI WebSocket 通道 |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | 二进制数据 WebSocket 通道 |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | SSDP / UPnP 发现 |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | 基于会话的认证 |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS（需要证书 + 密钥） |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | 推送通知 |

### SKU 兼容性矩阵

| 场景 | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| 串口 / USB CNC + WiFi 远程（**默认**） | OFF | ✅ ON | ✅ ON | ✅ ON |
| 仅 WiFi CNC（socket 客户端） | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| 蓝牙 CNC | OFF | OFF | OFF | OFF |

> 🔴 如果检测到被禁止的组合，`sanity_check.cmake` 会中止构建。  
> 完整兼容性表：[`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

### 内存预算

WiFi 在运行时大约需要 **~200 KB DRAM**，留给系统其余部分的空间非常少：

| 配置 | 可用堆（约） |
|---|---|
| WiFi 活动（STA + 服务） | ~75 KB |
| 蓝牙活动 | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

启用新服务后，务必在启动日志中检查 `esp_get_minimum_free_heap_size()`。  
完整的内存碎片化处理方案见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)，尤其是其中的 *Serial CNC + WiFi remote — fragmentation playbook* 小节。

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [通信传输](Communication_Transports.md) | 串口、USB 串口、BT 串口、BT BLE、Socket、WebSocket 传输 |
| [CNC 固件集成](CNC_Firmware_Integration.md) | GCode 主机服务、流量控制、固件专用解析器 |
| [核心平台与基础设施](Core_Platform_and_Infrastructure.md) | ESP3DValues、ESP3DSettings、ESP3DCommands |
| [UI 框架与屏幕](UI_Framework_and_Screens.md) | UIManager、屏幕切换、WiFi/BT/服务器扫描屏幕 |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 连接生命周期以及各传输方式共用的初始化序列 |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | WebSocket V1 二进制协议参考 |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 会话认证的详细生命周期 |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | 通知服务架构 |
| [`docs/architecture/socket_client.md`](socket_client.md) | TCP socket 客户端实现细节 |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性、WiFi/BT/CNC 使用模型、网络“票据” |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | mDNS 注册的服务以及 `_device-info._tcp` TXT 记录参考 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆、碎片化、WiFi 与 BT 的 RAM 预算 |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | HTTPS 的 TLS 证书配置 |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | WebSocket 测试客户端、串口桥接、BT 客户端工具 |
