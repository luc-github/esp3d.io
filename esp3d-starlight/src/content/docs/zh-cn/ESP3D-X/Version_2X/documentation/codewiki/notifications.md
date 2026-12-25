---
title: "通知模块"
---

# 通知模块

通知模块为 ESP3D-X 手持控制器固件提供了一套**可插拔的单通道推送通知系统**。当发生值得注意的事件时——设备启动、手动命令或 Gcode 数据流错误——模块会将简短的标题 + 消息派发给一个外部配置的服务：Pushover、Email（SMTP/TLS）、Telegram、IFTTT、WhatsApp 或 Home Assistant。

同一时间只有一个服务商处于活动状态。活动服务商在启动时从 NVS 设置中选取，由 `ESP3DNotificationsService` 单例实例化，并保持活动状态，直到调用 `end()` 或通过 `[ESP610]` 重新配置设置为止。

功能开关：`ESP3D_NOTIFICATIONS_FEATURE`。

---

## 架构概述

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n（单例）\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n（抽象接口）"]
    HTTP_BASE["HttpNotificationProvider\n（共享 HTTP/HTTPS 基类）"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\n通过 CallMeBot 的 HTTPS GET"]
    HA["HomeAssistantProvider\nHTTP POST（本地局域网）"]
    EMAIL["EmailNotificationProvider\n通过 mbedTLS 的 SMTP\n（无 HTTP 基类）"]
    HTTP_CLIENT["esp_http_client\n（ESP-IDF）"]
    MBED["mbedTLS\n（ESP-IDF）"]
    SETTINGS["ESP3DSettings\n（NVS）"]

    SVC -->|"拥有 unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"TLS 握手\nSMTP 命令"| MBED
    SVC -->|"读取类型 + 令牌"| SETTINGS
```

---

## 组件层级

```mermaid
classDiagram
    class INotificationProvider {
        <<abstract interface>>
        +send(title, message) bool
        +typeName() const char*
        +getLastError() ESP3DNotificationError
    }

    class HttpNotificationProvider {
        #_lastError ESP3DNotificationError
        #sendHttpPost(url, data, host, ssl, ct, auth) bool
        #sendHttpGet(url, host, ssl, auth) bool
        #mapStatusCode(code) ESP3DNotificationError
        +getLastError() ESP3DNotificationError
    }

    class PushoverProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "pushover"
    }

    class TelegramProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "telegram"
        #mapStatusCode(code) ESP3DNotificationError
    }

    class IFTTTProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "IFTTT"
    }

    class WhatsAppProvider {
        -_token1 string
        -_token2 string
        +send(title, message) bool
        +typeName() "WhatsApp"
    }

    class HomeAssistantProvider {
        -_token1 string
        -_server string
        -_port string
        +send(title, message) bool
        +typeName() "HomeAssistant"
    }

    class EmailNotificationProvider {
        -_token1 string
        -_token2 string
        -_email string
        -_server string
        -_port string
        -_method string
        -_lastError ESP3DNotificationError
        +send(title, message) bool
        +typeName() "email"
        +getLastError() ESP3DNotificationError
        -performTlsHandshake(ssl) int
        -writeSslAndGetResponse(ssl, buf, len) int
        -writeTlsAndGetResponse(sock, buf, len) int
    }

    class ESP3DNotificationsService {
        -_started bool
        -_autonotification bool
        -_notificationType ESP3DNotificationType
        -_lastError ESP3DNotificationError
        -_provider unique_ptr~INotificationProvider~
        +begin(sendAutoNotificationMsg) bool
        +end()
        +sendMSG(title, message) bool
        +sendAutoNotification(msg) bool
        +getTypeString() const char*
        +getType() ESP3DNotificationType
        +started() bool
        +isAutonotification() bool
        +setAutonotification(value)
        +getLastError() ESP3DNotificationError
    }

    INotificationProvider <|-- HttpNotificationProvider
    INotificationProvider <|-- EmailNotificationProvider
    HttpNotificationProvider <|-- PushoverProvider
    HttpNotificationProvider <|-- TelegramProvider
    HttpNotificationProvider <|-- IFTTTProvider
    HttpNotificationProvider <|-- WhatsAppProvider
    HttpNotificationProvider <|-- HomeAssistantProvider
    ESP3DNotificationsService --> INotificationProvider : 拥有（unique_ptr）
```

---

## 提供方类型

| 枚举值 | `ESP3DNotificationType` | 传输方式 | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | 用户密钥 | 应用令牌 | *(未使用)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | SMTP 用户名 | SMTP 密码 | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(已移除——保留空缺)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | 机器人令牌 | 聊天 ID | *(未使用)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | 事件名称 | Webhook 密钥 | *(未使用)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | 电话号码 | API 密钥 | *(未使用)* |
| 7 | `homeassistant` | HTTP POST（明文，本地局域网） | HA 长期令牌 | *(未使用)* | `server:port` |

> ⚠️ 枚举值 `3` 已被移除（LINE 提供方）。该空缺是有意保留的——旧版固件持久化的 NVS 值中可能仍包含 `3`。请勿重复使用该值。

---

## NVS 设置

| 设置索引 | 大小 | 内容 |
|---|---|---|
| `esp3d_notification_type` | 字节 | `ESP3DNotificationType` 强制转换值 |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | 主凭据（用户名、用户密钥、机器人令牌、电话号码……） |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | 次要凭据（密码、应用令牌、聊天 ID、API 密钥……） |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | 提供方专属的额外配置（见上表） |
| `esp3d_auto_notification` | 字节（bool） | 在网络启动时自动发送“在线”消息 |

`T1` 和 `T2` 是**受保护的密钥**——它们在 `.ok` 配置导出中会被打乱，且 `[ESP610]` GET 查询永远不会回显它们。

### 令牌设置解析

```mermaid
flowchart LR
    subgraph Email ["Email TS: email#server:port[:method]"]
        E1["email"] --> EH["#"] --> E2["server"] --> EC[":"] --> E3["port"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS: server:port"]
        H1["server"] --> HC[":"] --> H2["port"]
    end
    subgraph Others ["所有其他提供商"]
        O1["忽略 TS 字段"]
    end
```

---

## 数据流 — sendMSG()

```mermaid
flowchart TD
    CALLER["调用方\n(ESP600 命令 / gcode 主机 / 自动通知)"]
    EXPAND["esp3d_string::expandString()\n展开 %ESP_NAME% %ESP_IP% …"]
    EMPTY{"message\n为空？"}
    ERR_EMPTY["_lastError = empty_message\n返回 false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\n条件：ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\n条件：ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"provider\n已配置\n且已启动？"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["返回 true"]
    DONE_RESULT["返回 send() 的结果"]

    CALLER --> EXPAND
    EXPAND --> EMPTY
    EMPTY -->|是| ERR_EMPTY
    EMPTY -->|否| WEBUI
    WEBUI --> STATUSBAR
    STATUSBAR --> HASPROVIDER
    HASPROVIDER -->|否| DONE_TRUE
    HASPROVIDER -->|是| PROVIDER
    PROVIDER --> DONE_RESULT
```

> **关键不变量：** 本地 UI 回显（WebUI 推送 + 状态栏）始终会触发，与 provider 状态或发送结果无关。即使 `type=none` 也会在本地回显。

---

## 服务生命周期 — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\n重置 _provider\n_started = false"]
    READ_TYPE["从 NVS 读取\nesp3d_notification_type"]
    IS_NONE{"type == none？"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["从 NVS 读取 T1、T2、TS\n（固定大小的缓冲区）"]
    SELECT{"对\nprovider 类型进行 switch 分支"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n（T1、T2、email、server、port、method）"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["读取 esp3d_auto_notification\n_autonotification = value"]
    SET_STARTED["_started = true"]
    SEND_AUTO{"sendAutoNotificationMsg\n&& _autonotification?"}
    AUTO_MSG["sendAutoNotification\n(ESP3D_NOTIFICATION_ONLINE)"]
    RETURN_TRUE["return true"]

    START --> RESET --> READ_TYPE --> IS_NONE
    IS_NONE -->|是| STARTED_TRUE
    IS_NONE -->|否| READ_TOKENS --> SELECT
    SELECT -->|pushover| MAKE_PUSHOVER
    SELECT -->|telegram| MAKE_TELEGRAM
    SELECT -->|ifttt| MAKE_IFTTT
    SELECT -->|whatsapp| MAKE_WHATSAPP
    SELECT -->|电子邮件| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|其他| PARSE_FAIL
    PARSE_EMAIL -->|成功| MAKE_EMAIL
    PARSE_EMAIL -->|失败| PARSE_FAIL
    PARSE_HA -->|成功| MAKE_HA
    PARSE_HA -->|失败| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|是| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|否| RETURN_TRUE
```

---

## 邮件 SMTP 时序（mbedTLS）

与基于 HTTP 的 provider 不同，`EmailNotificationProvider` 直接在 mbedTLS 之上实现了完整的 SMTP 会话，绕过了 `esp_http_client`。

**TLS 修复（a14）：**

- **证书包真正被使用。** 现在 `mbedtls_ssl_config_defaults()` 在 `esp_crt_bundle_attach()` **之前**调用（ESP-IDF 的标准顺序）。`esp_crt_bundle_attach()` 会将其 CA 验证回调安装到配置中，而之后调用的 `mbedtls_ssl_config_defaults()` 过去会重置配置并悄悄清除该证书包。未使用的空 `cacert` 链已被移除。
- **验证失败是致命的。** 在 `VERIFY_REQUIRED` 下，非零的验证结果意味着无法认证服务器：会话会被中止（`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`，并输出带有验证信息的错误日志），而不是仅给出警告后继续，那样会悄悄地将 SMTP 凭据暴露给中间人攻击者。

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS（net + ssl）
    participant SMTP as SMTP 服务器

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL"（隐式 TLS，例如端口 465）
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificate
        MBEDTLS-->>APP: 握手成功
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 功能列表
    else method == "TLS"（STARTTLS，例如端口 587）
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 功能列表
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 就绪
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + 证书
        MBEDTLS-->>APP: 握手成功
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 支持的功能
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334（用户名提示）
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334（密码提示）
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 身份验证成功

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 开始输入
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 再见
```

> **缓冲区约束：** 所有 SMTP I/O 固定使用 512 B（`BUF_SIZE`），base64 编码使用 128 B。不使用 VLA。`calloc()` 失败会被检查并记录日志。连接超时：5000 ms。

---

## HTTP Provider 时序（共享基类）

除 Email 外，所有 Provider 都通过 `HttpNotificationProvider` 共用这条路径。

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as 远程服务

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach（ssl=true 时）
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: HTTP 响应
    HTTPC-->>BASE: 状态码
    alt status == 200
        BASE-->>PROV: _lastError = no_error，返回 true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → 错误枚举
        BASE-->>PROV: _lastError 已设置，返回 false
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` 重写了 `mapStatusCode()`：HTTP 401 → `invalid_token1`，400 → `invalid_token2`，404 → `invalid_url`。所有其他 Provider 使用默认映射（非 200 → `invalid_data`）。

---

## 集成点

```mermaid
graph LR
    subgraph Network_Boot ["网络启动\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP 命令"]
        ESP600["ESP600\n立即发送通知\nauth: user"]
        ESP610["ESP610\n获取/设置通知配置\nset auth: admin"]
        ESP420["ESP420\n固件信息报告"]
        ESP401["ESP401\n设置写入 → 重启服务"]
    end
    subgraph GcodeHost ["Gcode 主机\nesp3d_gcode_host_service.cpp:2096"]
        GH["流错误处理程序"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["旁路输出（始终触发）"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["状态栏标签\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["已启用的 INotificationProvider\n（如果已配置）"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"如果已设置提供程序"| PROV
```

---

## 错误模型

```mermaid
graph TD
    E0["no_error - 操作成功"]
    E1["empty_message - 以空字符串调用 sendMSG"]
    E2["invalid_message - 提供方级别的消息验证失败"]
    E3["invalid_data - HTTP 非 200（默认映射）"]
    E4["invalid_url - URL 构建失败或 HTTP 404"]
    E5["invalid_token1 - HTTP 401（Telegram）或主凭据无效"]
    E6["invalid_token2 - HTTP 400（Telegram）或辅助凭据无效"]
    E7["error - 网络或 TLS 失败"]
```

当有 Provider 处于活动状态时，`ESP3DNotificationsService::getLastError()` 会委托给 `_provider->getLastError()`；当不存在 Provider 时，则回退到它自己的 `_lastError`（例如 `empty_message`）。`[ESP600]` 在发送失败时报告数值错误码。

---

## 自定义

自动通知消息模板按开发板定义在 `customizations/notifications/customizations.h` 中（可在 `boards/<board>/customizations/notifications/` 下按开发板覆盖）：

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

`%ESP_NAME%` 和 `%ESP_IP%` 占位符（以及 `esp3d_string::expandString()` 支持的其他任何占位符）会在每次发送之前，同时在标题和消息中被展开。

---

## 命令参考

| 命令 | 方向 | 权限级别 | 说明 |
|---|---|---|---|
| `[ESP600]<message>` | 写入 | 用户 | 使用当前生效的提供方立即发送一条通知 |
| `[ESP610]` | 读取 | — | 返回当前的 `type`、`AUTO`、`TS`（绝不返回 T1/T2） |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | 写入 | 管理员 | 更新通知设置并在线重启服务（无需重启设备） |
| `[ESP420]` | 读取 | — | 固件信息报告 —— 包含当前生效的通知类型字符串 |

---

## 关键文件

| 文件 | 作用 |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | 单例编排器 —— 设置解析、提供方生命周期、`sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | `INotificationProvider` 抽象接口 + `ESP3DNotificationError` 枚举 |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | 所有 HTTP 提供方共用的 HTTP/HTTPS POST+GET 基类（`esp_http_client`） |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | 邮件：原生 mbedTLS SMTP 客户端（隐式 SSL + STARTTLS） |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | Pushover HTTPS POST |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | Telegram HTTPS POST + 自定义 `mapStatusCode()` |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | IFTTT webhooks HTTPS POST |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | 通过 CallMeBot 的 WhatsApp HTTPS GET |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | Home Assistant 本地 HTTP POST |
| `main/core/commands/esp600.cpp` | `[ESP600]` —— 立即发送通知 |
| `main/core/commands/esp610.cpp` | `[ESP610]` —— 获取/设置配置，无需重启即可重启服务 |
| `main/modules/network/esp3d_network_services.cpp:143` | 网络就绪时触发自动通知 |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | 流错误时触发自动通知 |
| `customizations/notifications/customizations.h` | 标题 + 在线消息模板 |

---

## 相关文档

- [authentication.md](authentication.md) —— ESP600（用户）和 ESP610 SET（管理员）所需的认证级别
- [network.md](network.md) —— 通过 `esp3dNetworkServices.begin()` 触发“在线”自动通知的网络生命周期
- [gcode_host.md](gcode_host.md) —— 触发错误通知的 gcode 流式传输层
- [mdns.md](mdns.md) —— 在 `_device-info._tcp` 上通告当前生效提供方类型的 `notification` TXT 记录
- [websocket_server.md](websocket_server.md) —— 接收旁路 `pushNotification()` 调用的 WebUI WebSocket 服务
- [values.md](values.md) —— 在每次 `sendMSG()` 时接收 `status_bar_label` 更新的 `ESP3DValues` 可观察对象


## 设计文档（仓库）

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
