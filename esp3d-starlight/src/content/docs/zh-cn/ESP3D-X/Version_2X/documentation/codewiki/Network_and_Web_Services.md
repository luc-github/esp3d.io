---
title: "网络与 Web 服务"
---

# 网络与 Web 服务

## 目的

网络与 Web 服务模块为 CNC 手持控制器提供全部的连接与远程访问能力。它管理 WiFi 无线电（Station 与 Access Point 模式），在网络状态变化时协调相关服务的生命周期，并在本地网络上提供内嵌 WebUI、文件系统访问、实时数据流以及设备发现协议。

**主要职责：**
- WiFi 生命周期管理（STA / AP / 关闭）
- 提供 WebUI 服务、文件上传/下载以及 WebDAV 的 HTTP 服务器
- 用于实时手持控制器数据与远程命令的 WebSocket 服务器
- 用于零配置设备发现的 mDNS 与 SSDP
- 会话认证
- 向外部服务推送通知
- NTP 时间同步（仅 STA 模式）

**产品型号约束：** WiFi 要么承担远程（HTTP / WebUI / 发现）角色，**或**承担 CNC 传输（TCP socket 客户端）角色——绝不会同时承担两者。蓝牙 CNC 与 WiFi 也是互斥的。这些约束在构建时由 `cmake/sanity_check.cmake` 强制执行。

---

## 架构

### 服务依赖概述

```mermaid
graph TD
    subgraph Core["核心平台"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(observable)"]
    end

    subgraph NetMod["网络与 Web 服务"]
        NetMgr["ESP3DNetwork\norchestrator"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\nlow-level WiFi"]

        subgraph WiFiModes["WiFi 模式"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["网络服务"]
            HTTP["ESP3DHttpService\nHTTP 服务器"]
            WS["WebSocket 服务器\nESP3DWsService"]
            WebUI["ESP3DWebUiService\n基于 WS 的 WebUI"]
            WsData["ESP3DWsDataService\n数据流传输"]
            mDNS["ESP3DmDNS"]
            SSDP["ESP3Dssdp"]
            Auth["ESP3DAuthentication\n服务"]
            Notif["ESP3DNotifications\n服务"]
            Time["TimeService\nNTP"]
        end
    end

    ESP3DX --> NetMgr
    Settings --> NetMgr
    NetMgr --> NetTask
    NetTask --> WiFiClient
    WiFiClient --> STA
    WiFiClient --> AP
    STA -->|网络已就绪| HTTP
    STA -->|网络已就绪| WS
    STA -->|网络已就绪| mDNS
    STA -->|网络就绪| SSDP
    STA -->|网络就绪| Auth
    STA -->|网络就绪| Notif
    STA -->|仅 STA| Time
    AP -->|网络就绪| HTTP
    AP -->|网络就绪| WS
    AP -->|网络就绪| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### 服务启动顺序

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: 从 NVS 读取模式
    Net->>WiFi: 启动（STA 或 AP）
    WiFi-->>Net: CONNECTED 事件
    Net->>Svc: begin()
    Svc->>Svc: HTTP 服务器启动
    Svc->>Svc: WebSocket 服务器启动
    Svc->>Svc: mDNS 启动
    Svc->>Svc: SSDP 启动
    Svc->>Svc: 身份验证服务启动
    Svc->>Svc: 通知开始
    Svc->>Svc: TimeService.begin() [仅 STA]

    loop networkTask 监控
        WiFi-->>Net: DISCONNECTED 事件
        Net->>Svc: end() - 停止所有服务
        Net->>WiFi: 重新连接
        WiFi-->>Net: CONNECTED 事件
        Net->>Svc: begin() - 重启服务
    end
```

### HTTP 服务处理程序路由

```mermaid
graph LR
    Client["HTTP Client\n(browser / tool)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\nService"]

    Client -->|请求| HTTP
    HTTP -->|检查会话| Auth
    HTTP -->|GET WebUI 资源| Cache["ESP3DWebUiPsramCache\nPSRAM-backed cache"]
    HTTP -->|GET/POST /files| Flash["Flash FS handler\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["SD FS handler\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["WebDAV 处理程序\nesp3d_webdav_propfind.cpp"]
```

### 通知提供方

```mermaid
graph LR
    NS["ESP3D通知服务"]
    NS --> Email["电子邮件通知提供商"]
    NS --> HA["HomeAssistant提供商"]
    NS --> IFTTT["IFTTT提供商"]
    NS --> Pushover["Pushover提供商"]
    NS --> Telegram["Telegram提供商"]
    NS --> WhatsApp["WhatsApp提供商"]
```

---

## 构建期特性开关

特性通过 `CMakeLists.txt` 中的 OPTION() 声明选择，在 `cmake/features.cmake` 中转换为宏定义，并在 `cmake/sanity_check.cmake` 中校验。

| 特性 | CMake 选项 | 默认值 | 备注 |
|---|---|---|---|
| HTTP 服务器 + WebUI | `WEBUI_SERVER` | ON | 当 `SOCKET_CLIENT_SERVICE` 为 ON 时禁用 |
| WebSocket 服务器 | `WS_SERVER_SERVICE` | ON | 当 `SOCKET_CLIENT_SERVICE` 为 ON 时禁用 |
| mDNS | `MDNS_SERVICE` | ON | 需要 WiFi |
| SSDP | `SSDP_SERVICE` | ON | 当 `SOCKET_CLIENT_SERVICE` 为 ON 时禁用 |
| WiFi CNC socket 客户端 | `SOCKET_CLIENT_SERVICE` | OFF | 与 WebUI / SSDP / WS 互斥 |
| 通知 | `NOTIFICATION_SERVICE` | — | — |
| NTP 时间 | `ESP3D_TIMESTAMP_FEATURE` | — | 运行时仅支持 STA 模式 |

---

## 核心组件

| 类 / 文件 | 路径 | 作用 |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | 顶层编排器 —— 管理服务生命周期 |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | 网络循环的 FreeRTOS 任务封装 |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | 原子性地启动/停止所有依赖服务 |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | 底层 WiFi 驱动；提供 IP 信息 |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | esp-idf HTTP 服务器；文件与 WebUI 服务 |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | multipart POST 处理程序的上传状态 |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | 基于 PSRAM 的 WebUI 文件资源缓存 |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | WebSocket 服务器基类（配置 + 每客户端状态） |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | 基于 WebSocket 的 WebUI 通道 |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | 手持控制器实时数据流 |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | mDNS 设备通告 |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | SSDP / UPnP 设备发现（封装 `SSDP_IDF`） |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | 面向 HTTP 与 WS 的基于会话的认证 |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | 每会话凭据记录 |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | 向外部提供方分发推送通知 |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | NTP 同步（仅 STA）与手动 `settimeofday` |

### 本区域的 a14 变更

- **无线电与 CNC 链路：** WiFi、网络与网络服务层仅在无线电为 CNC 链路时写入 `connection_status` / `server_status`（`ESP3DNetwork::radioIsCncLink()`）；[ESP109] 允许配置 AP 回退重新加入 STA 网络。参见 [network.md](network.md)、[wifi.md](wifi.md)。
- **HTTP：** 带 `invalidate()` 的互斥保护 WebUI PSRAM 缓存，WebDAV 协议加固（411、拒绝同路径 COPY / MOVE、分块响应不带 `Content-Length`）。参见 [http_service.md](http_service.md)。
- **WebSocket / 认证：** 每一行与每个二进制帧都检查级别，`/ws` 绑定到有效的 HTTP 会话，仅向已授权的 socket 广播数据，`[ESP510]` HTTP / STREAM 超时，`[ESP500]LOGOUT`。参见 [websocket_server.md](websocket_server.md)、[authentication.md](authentication.md)、[esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。
- 原生 USB CDC 设备客户端（`main/modules/usb_cdc_device/`）不是网络服务：它与各传输层一起在 [Communication_Transports.md](Communication_Transports.md) 中说明。

---

## 文档参考

- `docs/architecture/connection_management.md` —— 连接生命周期、状态码（`U`、`T`、`C`、`?`、`A`）
- `docs/features/feature_resource_matrix.md` —— WiFi/CNC 传输互斥表、资源预算（§2–§4）
- `docs/features/mdns.md` —— mDNS 注册服务与 `_device-info._tcp` TXT 记录参考
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` —— WebSocket 端点、V1 二进制协议、服务器指南
- `docs/guides/esp32_memory_constraints.md` —— 串口 CNC + WiFi 远程下的堆碎片（碎片处理手册章节）
- `docs/features/features.md` —— 硬件 / 连接性 / 服务 × SKU 矩阵；§9 待办（HTTPS、WSS）

## 相关模块

- [http_service](http_service.md)
- [network](network.md)、[wifi](wifi.md)、[websocket_server](websocket_server.md)、[authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## 设计文档（仓库）

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
