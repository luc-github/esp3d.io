---
title: "WiFi 模块"
---

# WiFi 模块

WiFi 模块（`main/modules/wifi/`）为 Pibot CNC 手持控制器固件提供底层 WiFi 驱动的生命周期管理。它封装了两种模式：**Station (STA)** 模式——手持控制器加入已有的无线接入点；以及 **Access Point (AP)** 模式——手持控制器自身成为 AP，供客户端直接连接。所有更高层的网络服务（HTTP、mDNS、SSDP、WebSocket）都由该模块根据连接事件来启动和停止。

> **参见：**
> - [网络模块](network.md) —— 协调当前处于活动状态的射频模式，并调用本模块
> - [连接管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) —— 所有传输方式的整体连接生命周期
> - [功能 / 资源矩阵](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) —— WiFi 与 CNC 传输的使用模型及构建约束
> - [ESP32 内存约束](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) —— 运行 WiFi 对堆内存的影响

---

## 架构概述

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n（main.cpp）"]
        ESP3DSettings["ESP3DSettings\n（基于 NVS 的配置）"]
        ESP3DValues["ESP3DValues\n（可观察状态）"]
        ESP3DCommands["ESP3DCommands\n（消息分发）"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\n编排器"]
        ESP3DXNetwork["ESP3DXNetwork\n（networkTask / FreeRTOS）"]
        ESP3DNetworkServices["ESP3DNetworkServices\n（HTTP、mDNS、SSDP…）"]
    end

    subgraph WiFi_Module["WiFi 模块（当前）"]
        ESP3DWifiClient["ESP3DWifiClient\n（单例 esp3dWifiClient）"]
        STA["STA 实现\nesp3d_wifi_sta.cpp"]
        AP["AP 实现\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n（射频驱动）"]
        esp_netif["esp_netif_*\n(TCP/IP 协议栈)"]
        esp_event["esp_event\n(事件循环)"]
        freertos_eg["FreeRTOS EventGroup"]
    end

    ESP3DX --> ESP3DXNetwork
    ESP3DXNetwork --> ESP3DNetwork
    ESP3DNetwork --> ESP3DWifiClient

    ESP3DWifiClient --> STA
    ESP3DWifiClient --> AP

    STA --> esp_wifi
    STA --> esp_netif
    STA --> esp_event
    STA --> freertos_eg

    AP --> esp_wifi
    AP --> esp_netif
    AP --> esp_event

    STA --> ESP3DValues
    STA --> ESP3DSettings
    STA --> ESP3DNetworkServices
    STA --> ESP3DCommands
    AP  --> ESP3DSettings
    AP  --> ESP3DNetworkServices
    AP  --> ESP3DCommands

    style WiFi_Module fill:#d4edff,stroke:#0077cc
```

---

## 关键文件

| 文件 | 用途 |
|------|---------|
| `main/modules/wifi/esp3d_wifi_client.h` | 类声明：`ESP3DWifiClient`、`ESP3DIpInfos`、`ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | STA 事件处理程序、`connect()`、`disconnect()`、`deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | AP 事件处理程序、`startAP()`、`stopAP()` |

只有在构建配置中启用 `ESP3D_WIFI_FEATURE` 时，这三个文件才会被编译。

---

## 类参考：`ESP3DWifiClient`

一个 `final` 单例类，以 `extern ESP3DWifiClient esp3dWifiClient` 的形式对外提供。它同时管理 STA 和 AP 两个 netif，以及底层的 ESP-IDF WiFi 驱动。

```mermaid
classDiagram
    class ESP3DWifiClient {
        -bool _useStaticIp
        -bool _auto_reconnect_disabled
        -bool _wifi_sta_active
        -bool _wifi_driver_started
        -bool _need_services_restart
        -esp_netif_t* _wifiApPtr
        -esp_netif_t* _wifiStaPtr
        -EventGroupHandle_t _s_wifi_event_group
        -string _hostname

        +connect() bool
        +disconnect() bool
        +deinit() bool
        +isConnected() bool
        +userDisconnect() void

        +startAP(configMode, limited) bool
        +stopAP() bool

        +hasLostIp() bool
        +getLocalIp(ipInfo) bool
        +getLocalIpString() const char*
        +getSignal(RSSI, filter) int32_t
        +getAPMac() const char*
        +getSTAMac() const char*

        +disableAutoReconnect() void
        +clearAutoReconnectDisabled() void
        +isAutoReconnectDisabled() bool
        +isWifiDriverStarted() bool
        +setNeedServicesRestart(v) void
        +needServicesRestart() bool
        +useStaticIp() bool
        +getEventGroup() EventGroupHandle_t
        +getHostName() const char*
    }

    class ESP3DIpInfos {
        +esp_netif_ip_info_t ip_info
        +esp_netif_dns_info_t dns_info
    }

    class ESP3DIpMode {
        <<enumeration>>
        dhcp = 0
        staticIp = 1
    }

    ESP3DWifiClient --> ESP3DIpInfos : 通过 getLocalIp() 返回
    ESP3DWifiClient --> ESP3DIpMode : 从 NVS 读取
```

### 状态标志

| 标志 | 含义 |
|------|---------|
| `_wifi_sta_active` | STA 已完全连接，网络服务正在运行 |
| `_wifi_driver_started` | 已调用 `esp_wifi_start()`，且尚未调用 `esp_wifi_stop()` |
| `_auto_reconnect_disabled` | 用户主动断开连接；自动重连已被抑制 |
| `_need_services_restart` | 自动重连过程中重新获取到 IP；网络服务必须由下一次 `handle()` 周期重启 |

---

## STA 模式：连接生命周期

### `connect()` 流程

```mermaid
flowchart TD
    A([调用了 connect]) --> B{已配置 SSID？}
    B -->|否| Z([返回 false])
    B -->|是| C[创建 FreeRTOS EventGroup]
    C --> D{_wifiStaPtr 存在？}
    D -->|否| E[esp_netif_create_default_wifi_sta]
    D -->|是| F{WiFi 驱动已初始化？}
    E --> F
    F -->|否| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|是| H[复用现有驱动]
    G --> I[注册事件处理程序\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[读取 NVS：SSID、密码、IP 模式]
    J --> K{静态 IP 模式？}
    K -->|是| L[停止 DHCP 客户端\n设置静态 IP / 网关 / 掩码 / DNS]
    K -->|否| M[启动 DHCP 客户端]
    L --> N[配置 wifi_config_t\nSSID、密码、扫描方式]
    M --> N
    N --> O[设置主机名 + NetBIOS 初始化]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\n最多 45 秒]
    Q --> R{收到标志位了吗？}
    R -->|WIFI_CONNECTED_BIT| S[从 netif 读取 IP]
    R -->|WIFI_FAIL_BIT| T[记录失败日志]
    R -->|超时| U[记录超时日志\n将状态设为 '?']
    S --> V[分发 IP 消息\n设置状态 'C'\n启动 NetworkServices]
    T --> W([return false])
    U --> W
    V --> X([return true])
```

### 重试与重连状态机

STA 事件处理器（`wifi_sta_event_handler`）通过 FreeRTOS 的 `EventGroupHandle_t` 实现了一套分层的重试策略。

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() 成功
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT 已置位
    GotIP --> Active : connect() 解除阻塞\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : esp_wifi_connect() 出错\nWIFI_FAIL_BIT 已置位

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices 已重启\n由 networkTask handle() 执行

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\n或 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT 已置位

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect 成功
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT 已置位

    Disconnected --> Stopped : isAutoReconnectDisabled()\n不再重试

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**明确处理断开连接原因码：**

| 原因 | 代码 | 行为 |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | 立即停止重试；状态 → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | 与 AUTH_FAIL 相同（典型的密码错误指示） |
| 任何其他原因 | — | 最多重试 `ESP3D_STA_MAXIMUM_RETRY`（10）次 |

**超时：** `connect()` 最多等待 `ESP3D_WIFI_CONNECT_TIMEOUT_MS`（45 000 ms）以获得 `WIFI_CONNECTED_BIT` 或 `WIFI_FAIL_BIT`。这样可以防止当某个 AP 已关联但始终不响应 DHCP 时，网络任务被永久阻塞。

---

## 安全修复（a14）

- **SSID / 密码复制：** `wifi_config` 先被清零，然后 SSID 和密码使用 `memcpy(…, strnlen(…, sizeof(field)))` 复制，而不是 `strcpy()`：这些字段是固定大小的数组，而不是 C 字符串，因此 32 字节的 SSID 或 64 字节的密码不再可能使它们溢出（STA 和 AP）。
- **AP：** 密码缓冲区为 65 字节（原来是 32 字节，对于 64 个字符的 WPA2 口令来说太小），并且 `ap.ssid_len` 由 SSID 计算得出（此前是由密码计算的）。
- **`getLocalIp()`：** netif 根据当前的无线工作模式选择（`wifi_sta` → STA netif；`wifi_ap`、`wifi_ap_config`、`wifi_ap_limited` → AP netif）。STA netif 会由 `disconnect()` 保持存活（例如 STA 连接失败后回退到设置 AP），因此它的存在本身并不意味着 STA 是当前的工作角色，而在设置 AP 模式下读取到的却是 STA netif（没有地址）而不是 AP 的 netif。

---

## AP 模式：启动与拆除

### `startAP()` 流程

```mermaid
flowchart TD
    A([调用了 startAP]) --> B{_wifiApPtr 已设置？}
    B -->|是| C[先执行 stopAP]
    C --> D{WiFi 驱动已初始化？}
    B -->|否| D
    D -->|否| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|是| F[复用现有驱动]
    E --> G[注册 wifi_ap_event_handler]
    F --> G
    G --> H[读取 NVS：SSID、密码、\n信道、静态 IP]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[停止 DHCP 服务器\n设置 IP 信息\n重启 DHCP 服务器]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[设置主机名]
    N --> O[esp_netif_get_ip_info]
    O --> P{IP 信息正常吗？}
    P -->|是| Q[生成成功提示信息]
    P -->|否| R[生成失败提示信息]
    Q --> S[将消息分发给所有客户端]
    R --> S
    S --> T{成功且未受限？}
    T -->|是| U[NetworkServices.begin]
    T -->|否| V([返回成功标志])
    U --> V
```

**`configMode` 与普通 AP：**

| 标志 | netif 中的网关 | 使用场景 |
|------|-----------------|---------|
| `configMode = true` | 与 AP IP 相同 | 配置门户——AP 充当默认网关 |
| `configMode = false` | `0`（无） | 标准 AP——客户端获得 IP 但没有路由 |

**`limited = true`：** AP 会启动，但 `NetworkServices.begin()` 被抑制。仅在只需要 WiFi PHY、而无需启动完整 HTTP/mDNS/SSDP 协议栈时使用。

**开放 AP 与受保护 AP：**

| 密码 | 认证模式 |
|----------|-----------|
| 空字符串 | `WIFI_AUTH_OPEN` |
| 非空 | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## 驱动生命周期：软式卸载与完全卸载

WiFi 驱动（`esp_wifi_init` / `esp_wifi_deinit`）**不会**在每次 `disconnect()` 或 `stopAP()` 时被调用。复用已初始化的驱动可以避免在多次重连周期中反复出现堆内存碎片和启动延迟。

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: 软断开（STA）——驱动保持存活
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr 保留\n驱动未去初始化\n_wifi_driver_started = false

    Note over Network,EspNetif: 软 AP 停止——驱动保持存活
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\n驱动未去初始化

    Note over Network,EspNetif: 完全去初始化——彻底退出 WiFi 时
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: 若 AP 正在运行则调用 stopAP()
    WifiClient->>WifiClient: 若事件组已设置则调用 disconnect()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: 所有网络接口已释放\n驱动已完全释放
```

| 方法 | 调用后的驱动 | 调用后的 STA netif | 调用后的 AP netif |
|--------|-------------|-----------------|----------------|
| `disconnect()` | 已停止（未反初始化） | 保留 | 不变 |
| `stopAP()` | 未反初始化 | 不变 | 已销毁 |
| `deinit()` | 完全反初始化 | 已销毁 | 已销毁 |

---

## 使用的 NVS 设置

该模块从 `ESP3DSettings`（由 NVS 存储）中读取以下设置。

### STA 设置

| 设置索引 | 类型 | 说明 |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | 目标 AP SSID |
| `esp3d_sta_password` | string (64) | WPA2 密码短语 |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP，`1` = 静态 |
| `esp3d_sta_ip_static` | uint32 | 静态 IP（打包的 IPv4） |
| `esp3d_sta_gw_static` | uint32 | 静态网关 |
| `esp3d_sta_mask_static` | uint32 | 静态子网掩码 |
| `esp3d_sta_dns_static` | uint32 | 静态首选 DNS |

### AP 设置

| 设置索引 | 类型 | 说明 |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | 要广播的 AP SSID |
| `esp3d_ap_password` | string (64) | WPA2 密码短语（空 = 开放网络） |
| `esp3d_ap_channel` | byte | WiFi 信道（1–13） |
| `esp3d_ap_ip_static` | uint32 | AP IP 地址（DHCP 地址池基址） |

### 通用

| 设置索引 | 类型 | 说明 |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | mDNS / NetBIOS 主机名（NetBIOS 截断为 15 个字符） |

---

## 连接状态可观察值

WiFi 模块会写入 `ESP3DValuesIndex::connection_status`（并在满足条件时写入 `server_status`）。这些值通过 `ESP3DValues` 可观察/订阅系统驱动界面。

| 值 | 含义 | 写入时机 |
|-------|---------|-------------|
| `"U"` | 未初始化 | 系统启动 |
| `"T"` | 正在尝试连接 | 触发 `WIFI_EVENT_STA_START` |
| `"C"` | 已连接（已获取 IP） | `IP_EVENT_STA_GOT_IP` / `connect()` 成功路径 |
| `"?"` | 已断开 / IP 丢失 | `STA_DISCONNECTED`、`STA_LOST_IP`、连接超时 |
| `"A"` | 认证失败 | 原因为 `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` |

**Radio CNC 链路保护（a14）：** 只有当 `ESP3DNetwork::radioIsCncLink()` 为真时（即 CNC 输出客户端是 WiFi socket 或 WebSocket 客户端，或者是 BT），才会写入 `connection_status` 和 `server_status`。STA 事件处理器通过 `wifi_sta_set_connection_status()` 处理。对于串口、UART Ext 或 USB CNC 配置，WiFi 仅用于远程 / 调试访问；在这些位置写入这些值会在每次 WiFi 事件时覆盖 CNC 传输状态（在 a14 之前只有 `server_status` 受保护，且仅针对 `socket_client`）。参见 [network.md](network.md)。

---

## 数据流：STA 连接

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant EVT as wifi_sta_event_handler
    participant VAL as ESP3DValues
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: connect()
    WIFI->>VAL: connection_status = "?"
    WIFI->>WIFI: 创建 EventGroup\n注册 WIFI + IP 处理程序

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: WIFI_EVENT_STA_START 触发
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: IP_EVENT_STA_GOT_IP 触发
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits 解除阻塞
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: 按配置启动 HTTP、mDNS、SSDP、\n套接字客户端/服务端
```

## 数据流：AP 启动

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: 如果尚未执行 esp_wifi_init
    WIFI->>WIFI: 注册 wifi_ap_event_handler
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: 配置 IP + DHCP 服务器
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: 设置主机名
    WIFI->>CMD: dispatch("接入点 SSID 已启动…\n")
    WIFI->>SVC: begin()
```

---

## 与 ESP3DNetwork 的交互

`ESP3DWifiClient` 不会由应用界面或 CNC 逻辑直接调用。所有模式切换都通过 `ESP3DNetwork::setMode()` 或 `ESP3DNetwork::setModeAsync()` 发起请求。`networkTask`（Core 0，`ESP3DXNetwork`）通过 `ESP3DXNetwork::handle()` 每 10 ms 轮询该模块一次。

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["STA 模式\n.connect()"]
    ap["AP 模式\n.startAP()"]
    noradio["无无线电\n.startNoRadioMode()"]

    settings -->|启动时| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` 还会监控：
- `ESP3DWifiClient::hasLostIp()` —— 在已配置时触发 AP 回退
- `ESP3DWifiClient::needServicesRestart()` —— 在自动重连过程中重新获取到 IP 后重启网络服务

---

## ESP 命令集成

WiFi 设置通过由 `ESP3DCommands` 分发的 `[ESP...]` 命令系统对外提供。

| 命令 | 操作 |
|---------|--------|
| `ESP100` | 获取/设置 STA SSID |
| `ESP101` | 获取/设置 STA 密码 |
| `ESP102` | 获取/设置 STA IP 模式（DHCP / 静态） |
| `ESP103` | 获取/设置 STA 静态 IP |
| `ESP104` | 获取/设置 STA 静态网关 |
| `ESP105` | 获取/设置 STA 静态子网掩码 |
| `ESP106` | 获取/设置 STA 静态 DNS |
| `ESP107` | 获取/设置 AP SSID |
| `ESP108` | 获取/设置 AP 密码 |
| `ESP111` | 获取当前本地 IP 地址 |
| `ESP410` | 扫描可用的 WiFi 网络（供 WiFi 扫描界面使用） |

---

## 构建约束

```mermaid
graph TB
    subgraph Mutually_Exclusive["互斥 - 硬件限制，无 PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n（WiFi 射频）"]
        BT["ESP3D_BT_SERIAL_FEATURE\n或 ESP3D_BT_BLE_FEATURE\n（蓝牙射频）"]
    end

    WIFI -.->|不能共存| BT

    subgraph WiFi_Role["WiFi 传输角色"]
        WIFI --> REMOTE["默认构建\nSERIAL 或 USB CNC + WiFi 远程\nWebUI + SSDP 开启"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE 开启\n通过 TCP 的 WiFi CNC\nWebUI + SSDP 关闭"]
    end

    SOCKET -.->|sanity_check.cmake 禁止| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**关键规则（由 `cmake/sanity_check.cmake` 强制执行）：**

- `ESP3D_WIFI_FEATURE` 与任何蓝牙功能**互斥**——没有 PSRAM 意味着两套无线协议栈无法共存。
- 当 `SOCKET_CLIENT_SERVICE` 为 ON（WiFi 作为 CNC 传输通道）时，`SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE` 和 `WS_CLIENT_SERVICE` 均**被禁止**。
- **默认的 `CMakeLists.txt`** 中 `SOCKET_CLIENT_SERVICE` 为 OFF，WebUI 和 SSDP 为 ON——WiFi 是远程访问的传输通道，而 CNC 通过串口或 USB 串口运行。

完整的兼容性矩阵请参见 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4。

---

## 内存方面的考虑

WiFi 协议栈是该平台上 DRAM 的最大消耗者。

| 配置 | 可用堆内存（约） |
|---------------|--------------------------|
| WiFi 启用 | ~75 KB |
| 蓝牙模式 | ~10 KB（WiFi 必须为 OFF） |
| WiFi + 重载服务在负载下 | 可能降至 1 KB 以下的连续块 |

为尽量减少分配压力所做的架构决策：

- `esp_wifi_init()` 在首次使用时**只调用一次**，驱动在多次软断开周期中被**复用**。`esp_wifi_deinit()` 仅在完全退出 WiFi 模式时由 `deinit()` 调用。
- AP 和 STA 的 `esp_netif_t` 指针只创建一次并复用；只有 `_wifiApPtr` 会在 `stopAP()` 时被销毁。`_wifiStaPtr` 会一直保留到 `deinit()`。
- WiFi 设置被读入**栈上分配的**固定大小 char 缓冲区（最大 65 字节），在热点路径中绝不使用堆分配的 `std::string`。
- `WIFI_STORAGE_RAM` 在 `esp_wifi_init()` 之后立即设置，以防止 WiFi 驱动把配置持久化到 flash（减少写入磨损和初始化延迟）。

关于混合负载下的碎片分析，请参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 中的 *Serial CNC + WiFi remote — fragmentation playbook* 小节。

---

## 总结

```mermaid
mindmap
  root((WiFi 模块))
    STA 模式
      connect
        FreeRTOS EventGroup
        45 秒有界超时
        最多重试 10 次
        认证失败停止重试
        静态 IP 或 DHCP
      disconnect
        软停止，驱动保留
      deinit
        完全卸载驱动
      userDisconnect
        禁用自动重连
    AP 模式
      startAP
        configMode 网关变体
        受限模式跳过服务
        DHCP 服务器托管
      stopAP
        Netif 销毁，驱动保留
    状态上报
      connection_status 可观察
      值 U T C ? A
      server_status 由输出客户端保护
    集成
      ESP3DNetwork 协调模式
      ESP3DNetworkServices 连接时触发
      ESP3DValues UI 可观察值
      ESP3DCommands ESP1xx
      ESP3DSettings 读取 NVS
    构建约束
      WiFi 与蓝牙互斥
      SOCKET_CLIENT 与 WebUI 互斥
      驱动在重连之间复用
      始终设置 WIFI_STORAGE_RAM
```
