---
title: "通知模組"
---

# 通知模組

通知模組為 ESP3D-X pendant 韌體提供了一套**可插拔的單通道推播通知系統**。當發生顯著事件時——裝置啟動、手動指令，或 gcode 串流錯誤——模組會將簡短的標題 + 訊息派送至一個由外部所設定好的服務：Pushover、Email（SMTP/TLS）、Telegram、IFTTT、WhatsApp 或 Home Assistant。

同一時間只有一個供應商會作用。作用中的供應商是在啟動時從 NVS 設定中選出，由 `ESP3DNotificationsService` 單例（singleton）建立實體，並持續運作，直到呼叫 `end()` 或透過 `[ESP610]` 重新設定為止。

功能防護（Feature guard）：`ESP3D_NOTIFICATIONS_FEATURE`。

---

## 架構總覽

```mermaid
graph TD
    SVC["ESP3DNotificationsService\n（單例）\nesp3dNotificationsService"]
    IFACE["INotificationProvider\n（抽象介面）"]
    HTTP_BASE["HttpNotificationProvider\n（共用 HTTP/HTTPS 基底）"]
    PUSHOVER["PushoverProvider\nHTTPS POST"]
    TELEGRAM["TelegramProvider\nHTTPS POST"]
    IFTTT["IFTTTProvider\nHTTPS POST"]
    WHATSAPP["WhatsAppProvider\n透過 CallMeBot 的 HTTPS GET"]
    HA["HomeAssistantProvider\nHTTP POST（本地區域網路）"]
    EMAIL["EmailNotificationProvider\n透過 mbedTLS 的 SMTP\n（無 HTTP 基底）"]
    HTTP_CLIENT["esp_http_client\n（ESP-IDF）"]
    MBED["mbedTLS\n（ESP-IDF）"]
    SETTINGS["ESP3DSettings\n（NVS）"]

    SVC -->|"擁有 unique_ptr"| IFACE
    IFACE --> HTTP_BASE
    IFACE --> EMAIL
    HTTP_BASE --> PUSHOVER
    HTTP_BASE --> TELEGRAM
    HTTP_BASE --> IFTTT
    HTTP_BASE --> WHATSAPP
    HTTP_BASE --> HA
    HTTP_BASE -->|"sendHttpPost/Get"| HTTP_CLIENT
    EMAIL -->|"TLS 交握\nSMTP 指令"| MBED
    SVC -->|"讀取型別 + 詞元"| SETTINGS
```

---

## 元件階層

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
    ESP3DNotificationsService --> INotificationProvider : 擁有（unique_ptr）
```

---

## 供應商類型

| 列舉值 | `ESP3DNotificationType` | 傳輸方式 | token1 | token2 | token_setting (`TS`) |
|---|---|---|---|---|---|
| 0 | `none` | — | — | — | — |
| 1 | `pushover` | HTTPS POST `api.pushover.net` | 使用者金鑰 | 應用程式權杖 | *(未使用)* |
| 2 | `email` | SMTP SSL (465) / STARTTLS (587) | SMTP 使用者名稱 | SMTP 密碼 | `email#server:port[:method]` |
| ~~3~~ | ~~`line`~~ | *(已移除 — 保留空缺)* | — | — | — |
| 4 | `telegram` | HTTPS POST `api.telegram.org` | 機器人權杖 | 聊天 ID | *(未使用)* |
| 5 | `ifttt` | HTTPS POST `maker.ifttt.com` | 事件名稱 | Webhook 金鑰 | *(未使用)* |
| 6 | `whatsapp` | HTTPS GET `api.callmebot.com` | 電話號碼 | API 金鑰 | *(未使用)* |
| 7 | `homeassistant` | HTTP POST（未加密、區域 LAN） | HA 長期權杖 | *(未使用)* | `server:port` |

> ⚠️ 列舉值 `3` 已移除（LINE 供應商）。此空缺為刻意保留 —— 舊版韌體所儲存的 NVS 數值可能仍包含 `3`。請勿重複使用此數值。

---

## NVS 設定

| 設定索引 | 大小 | 內容 |
|---|---|---|
| `esp3d_notification_type` | byte | `ESP3DNotificationType` 強制轉型值 |
| `esp3d_notification_token_1` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T1`) | 主要憑證（使用者名稱、使用者金鑰、機器人權杖、電話……） |
| `esp3d_notification_token_2` | 64 B (`SIZE_OF_SETTING_NOFIFICATION_T2`) | 次要憑證（密碼、應用程式權杖、聊天 ID、API 金鑰……） |
| `esp3d_notification_token_setting` | 128 B (`SIZE_OF_SETTING_NOFIFICATION_TS`) | 供應商專屬的額外設定（見上表） |
| `esp3d_auto_notification` | byte (bool) | 在網路啟動時自動傳送「上線」訊息 |

`T1` 與 `T2` 為**受保護金鑰** —— 它們在 `.ok` 設定匯出時會被擾碼，且 `[ESP610]` GET 查詢永遠不會將其回傳。

### 權杖設定解析

```mermaid
flowchart LR
    subgraph Email ["Email TS：email#server:port[:method]"]
        E1["email"] --> EH["#"] --> E2["server"] --> EC[":"] --> E3["port"] --> EC2["[:method]"]
    end
    subgraph HA ["HomeAssistant TS：server:port"]
        H1["server"] --> HC[":"] --> H2["port"]
    end
    subgraph Others ["所有其他供應商"]
        O1["忽略 TS 欄位"]
    end
```

---

## 資料流程 — sendMSG()

```mermaid
flowchart TD
    CALLER["呼叫端\n（ESP600 指令／gcode 主機／自動通知）"]
    EXPAND["esp3d_string::expandString()\n展開 %ESP_NAME% %ESP_IP% …"]
    EMPTY{"訊息\n是空的嗎？"}
    ERR_EMPTY["_lastError = empty_message\nreturn false"]
    WEBUI["esp3dWsWebUiService\n.pushNotification()\n守衛：ESP3D_HTTP_FEATURE"]
    STATUSBAR["esp3dXValues\n.set_value(status_bar_label)\n守衛：ESP3D_HAS_STATUS_BAR"]
    HASPROVIDER{"供應商\n已設定\n& 已啟動？"}
    PROVIDER["_provider->send(title, message)"]
    DONE_TRUE["return true"]
    DONE_RESULT["return send() result"]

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

> **關鍵不變式：** 本地 UI 回顯（WebUI 推送＋狀態列）一律會觸發，不受 provider 狀態或傳送結果影響。即使是 `type=none` 也會在本地回顯。

---

## 服務生命週期 — begin()

```mermaid
flowchart TD
    START["begin(sendAutoNotificationMsg)"]
    RESET["end()\n重設 _provider\n_started = false"]
    READ_TYPE["從 NVS 讀取\nesp3d_notification_type"]
    IS_NONE{"type == none？"}
    STARTED_TRUE["_started = true\nreturn true"]
    READ_TOKENS["從 NVS 讀取 T1、T2、TS\n（固定大小的緩衝區）"]
    SELECT{"依 provider 類型\n進行切換"}
    PARSE_EMAIL["parseEmailSettings(TS)\nemail#server:port[:method]"]
    PARSE_HA["parseServerPort(TS)\nserver:port"]
    MAKE_EMAIL["make_unique EmailNotificationProvider\n(T1, T2, email, server, port, method)"]
    MAKE_PUSHOVER["make_unique PushoverProvider(T1, T2)"]
    MAKE_TELEGRAM["make_unique TelegramProvider(T1, T2)"]
    MAKE_IFTTT["make_unique IFTTTProvider(T1, T2)"]
    MAKE_WHATSAPP["make_unique WhatsAppProvider(T1, T2)"]
    MAKE_HA["make_unique HomeAssistantProvider\n(T1, server, port)"]
    PARSE_FAIL["end()\nreturn false"]
    READ_AUTO["讀取 esp3d_auto_notification\n_autonotification = value"]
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
    SELECT -->|電子郵件| PARSE_EMAIL
    SELECT -->|homeassistant| PARSE_HA
    SELECT -->|其他| PARSE_FAIL
    PARSE_EMAIL -->|成功| MAKE_EMAIL
    PARSE_EMAIL -->|失敗| PARSE_FAIL
    PARSE_HA -->|成功| MAKE_HA
    PARSE_HA -->|失敗| PARSE_FAIL
    MAKE_EMAIL & MAKE_PUSHOVER & MAKE_TELEGRAM & MAKE_IFTTT & MAKE_WHATSAPP & MAKE_HA --> READ_AUTO
    READ_AUTO --> SET_STARTED --> SEND_AUTO
    SEND_AUTO -->|是| AUTO_MSG --> RETURN_TRUE
    SEND_AUTO -->|否| RETURN_TRUE
```

---

## Email SMTP 時序（mbedTLS）

與以 HTTP 為基礎的供應商不同，`EmailNotificationProvider` 直接透過 mbedTLS 實作完整的 SMTP 交談，繞過 `esp_http_client`。

**TLS 修正（a14）：**

- **憑證包確實被使用。** 現在會**先**呼叫 `mbedtls_ssl_config_defaults()`，**再**呼叫 `esp_crt_bundle_attach()`（ESP-IDF 的標準順序）。`esp_crt_bundle_attach()` 會將其 CA 驗證回呼安裝到設定中，而之後的 `mbedtls_ssl_config_defaults()` 呼叫過去會重設設定並無聲地清除該憑證包。已移除未使用的空 `cacert` 憑證鏈。
- **驗證失敗視為致命錯誤。** 在 `VERIFY_REQUIRED` 下，非零的驗證結果表示無法驗證伺服器身分：工作階段會直接中止（`MBEDTLS_ERR_X509_CERT_VERIFY_FAILED`，並記錄含驗證資訊的錯誤日誌），而不是僅發出警告後繼續進行，否則會無聲地將 SMTP 憑證暴露給中間人攻擊。

```mermaid
sequenceDiagram
    participant APP as EmailNotificationProvider
    participant MBEDTLS as mbedTLS（net + ssl）
    participant SMTP as SMTP 伺服器

    APP->>MBEDTLS: mbedtls_net_connect(server, port)

    alt method == "SSL"（隱式 TLS，例如連接埠 465）
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificate
        MBEDTLS-->>APP: 交握成功
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 功能列表
    else method == "TLS"（STARTTLS，例如連接埠 587）
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 功能列表
        APP->>SMTP: STARTTLS
        SMTP-->>APP: 220 就緒
        APP->>MBEDTLS: performTlsHandshake()
        MBEDTLS-->>SMTP: TLS ClientHello
        SMTP-->>MBEDTLS: TLS ServerHello + Certificate
        MBEDTLS-->>APP: 交握成功
        APP->>SMTP: EHLO [hostname]
        SMTP-->>APP: 250 功能
    end

    APP->>SMTP: AUTH LOGIN
    SMTP-->>APP: 334（使用者名稱提示）
    APP->>SMTP: base64(username)
    SMTP-->>APP: 334（密碼提示）
    APP->>SMTP: base64(password)
    SMTP-->>APP: 235 驗證成功

    APP->>SMTP: MAIL FROM:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: RCPT TO:<email>
    SMTP-->>APP: 250 OK
    APP->>SMTP: DATA
    SMTP-->>APP: 354 開始輸入
    APP->>SMTP: Subject: [title]\r\n\r\n[message]\r\n.
    SMTP-->>APP: 250 OK
    APP->>SMTP: QUIT
    SMTP-->>APP: 221 再見
```

> **緩衝區限制：**所有 SMTP I/O 一律使用固定的 512 B（`BUF_SIZE`），base64 編碼使用 128 B。不使用 VLAs。`calloc()` 失敗的情形都會被檢查並記錄。連線逾時：5000 ms。

---

## HTTP Provider 時序（共用基底）

除了 Email 之外，所有 provider 都會透過 `HttpNotificationProvider` 走這條路徑。

```mermaid
sequenceDiagram
    participant PROV as ConcreteProvider
    participant BASE as HttpNotificationProvider
    participant HTTPC as esp_http_client
    participant SRV as 遠端服務

    PROV->>BASE: sendHttpPost(url, data, host, ssl, ct, auth)
    BASE->>HTTPC: esp_http_client_init(config)\ncrt_bundle_attach（ssl=true 時）
    BASE->>HTTPC: set_header(Host, Content-Type, User-Agent …)
    BASE->>HTTPC: set_post_field(data)
    BASE->>HTTPC: esp_http_client_perform()
    HTTPC-->>SRV: HTTPS/HTTP POST
    SRV-->>HTTPC: HTTP 回應
    HTTPC-->>BASE: 狀態碼
    alt status == 200
        BASE-->>PROV: _lastError = no_error，回傳 true
    else status != 200
        BASE->>PROV: mapStatusCode(code) → 錯誤列舉
        BASE-->>PROV: _lastError 已設定，傳回 false
    end
    BASE->>HTTPC: esp_http_client_cleanup()
```

> `TelegramProvider` 會覆寫 `mapStatusCode()`：HTTP 401 → `invalid_token1`、400 → `invalid_token2`、404 → `invalid_url`。所有其他 provider 皆使用預設對應（非 200 → `invalid_data`）。

---

## 整合點

```mermaid
graph LR
    subgraph Network_Boot ["網路啟動\nesp3d_network_services.cpp:143"]
        NET["esp3dNetworkServices.begin()"]
    end
    subgraph Commands ["ESP-Commands"]
        ESP600["ESP600\n立即發送通知\nauth: user"]
        ESP610["ESP610\n取得／設定通知組態\nset auth: admin"]
        ESP420["ESP420\n韌體資訊回報"]
        ESP401["ESP401\n寫入設定 → 重新啟動服務"]
    end
    subgraph GcodeHost ["Gcode 主機\nesp3d_gcode_host_service.cpp:2096"]
        GH["串流錯誤處理常式"]
    end
    SVC["esp3dNotificationsService"]
    subgraph SideChannels ["旁路輸出（一律觸發）"]
        WS["WebUI WebSocket\npushNotification()\nESP3D_HTTP_FEATURE"]
        SB["狀態列標籤\nstatus_bar_label\nESP3D_HAS_STATUS_BAR"]
    end
    PROV["已啟用的 INotificationProvider\n（若已設定）"]

    NET -->|"begin(sendAutoMsg=true)"| SVC
    ESP600 -->|"sendMSG()"| SVC
    ESP610 -->|"begin() / end()"| SVC
    ESP420 -->|"getType() / started()"| SVC
    ESP401 -->|"begin()"| SVC
    GH -->|"sendMSG()"| SVC
    SVC --> WS
    SVC --> SB
    SVC -->|"若已設定提供者"| PROV
```

---

## 錯誤模型

```mermaid
graph TD
    E0["no_error - 操作成功"]
    E1["empty_message - 以空字串呼叫 sendMSG"]
    E2["invalid_message - 供應商層級的訊息驗證失敗"]
    E3["invalid_data - HTTP 非 200（預設對應）"]
    E4["invalid_url - URL 組建失敗或 HTTP 404"]
    E5["invalid_token1 - HTTP 401（Telegram）或主要憑證無效"]
    E6["invalid_token2 - HTTP 400（Telegram）或次要憑證無效"]
    E7["error - 網路或 TLS 失敗"]
```

`ESP3DNotificationsService::getLastError()` 在有 provider 作用中時會委派給 `_provider->getLastError()`；當不存在 provider 時，則退回使用自身的 `_lastError`（例如 `empty_message`）。`[ESP600]` 會在傳送失敗時回報數值型的錯誤值。

---

## 自訂設定

自動通知訊息範本依開發板定義於 `customizations/notifications/customizations.h`（可在 `boards/<board>/customizations/notifications/` 下依開發板覆寫）：

```c
// Default (customizations/notifications/customizations.h)
#define ESP3D_NOTIFICATION_TITLE  "Hi from ESP3D"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"

// PiBot board override (boards/pibot_pendant_v1_0/customizations/notifications/)
#define ESP3D_NOTIFICATION_TITLE  "PiBot CNC Pendant"
#define ESP3D_NOTIFICATION_ONLINE "Hi, %ESP_NAME% is now online at %ESP_IP%"
```

`%ESP_NAME%` 與 `%ESP_IP%` 佔位符（以及 `esp3d_string::expandString()` 所支援的任何其他佔位符）在每次傳送之前，都會在標題與訊息中一併展開。

---

## 指令參考

| 指令 | 方向 | 驗證層級 | 說明 |
|---|---|---|---|
| `[ESP600]<message>` | 寫入 | user | 使用目前啟用的提供者立即傳送通知 |
| `[ESP610]` | 讀取 | — | 傳回目前的 `type`、`AUTO`、`TS`（永不傳回 T1/T2） |
| `[ESP610] type=… T1=… T2=… TS=… AUTO=…` | 寫入 | admin | 更新通知設定並立即重新啟動服務（無需重新開機） |
| `[ESP420]` | 讀取 | — | 韌體資訊報告 — 包含目前啟用的通知類型字串 |

---

## 關鍵檔案

| 檔案 | 角色 |
|---|---|
| `main/modules/notifications/esp3d_notifications_service.h/.cpp` | 單例協調器 — 設定解析、提供者生命週期、`sendMSG()` |
| `main/modules/notifications/esp3d_notification_provider.h` | `INotificationProvider` 抽象介面 + `ESP3DNotificationError` 列舉 |
| `main/modules/notifications/esp3d_http_notification_provider.h/.cpp` | 所有 HTTP 提供者共用的 HTTP/HTTPS POST+GET 基底（`esp_http_client`） |
| `main/modules/notifications/esp3d_email_notification.h/.cpp` | 電子郵件：原始 mbedTLS SMTP 用戶端（隱式 SSL + STARTTLS） |
| `main/modules/notifications/esp3d_pushover_notification.h/.cpp` | Pushover HTTPS POST |
| `main/modules/notifications/esp3d_telegram_notification.h/.cpp` | Telegram HTTPS POST + 自訂 `mapStatusCode()` |
| `main/modules/notifications/esp3d_ifttt_notification.h/.cpp` | IFTTT webhooks HTTPS POST |
| `main/modules/notifications/esp3d_whatsapp_notification.h/.cpp` | 透過 CallMeBot 的 WhatsApp HTTPS GET |
| `main/modules/notifications/esp3d_homeassistant_notification.h/.cpp` | Home Assistant 本機 HTTP POST |
| `main/core/commands/esp600.cpp` | `[ESP600]` — 立即傳送通知 |
| `main/core/commands/esp610.cpp` | `[ESP610]` — 取得／設定組態、不重新開機即重新啟動服務 |
| `main/modules/network/esp3d_network_services.cpp:143` | 網路就緒時觸發自動通知 |
| `main/modules/gcode_host/esp3d_gcode_host_service.cpp:2096` | 串流錯誤時觸發自動通知 |
| `customizations/notifications/customizations.h` | 標題 + 上線訊息範本 |

---

## 相關文件

- [authentication.md](authentication.md) — ESP600（user）與 ESP610 SET（admin）所需的驗證層級
- [network.md](network.md) — 透過 `esp3dNetworkServices.begin()` 觸發「上線」自動通知的網路生命週期
- [gcode_host.md](gcode_host.md) — 觸發錯誤通知的 gcode 串流層
- [mdns.md](mdns.md) — 在 `_device-info._tcp` 上廣告目前啟用提供者類型的 `notification` TXT 記錄
- [websocket_server.md](websocket_server.md) — 接收 side-channel `pushNotification()` 呼叫的 WebUI WebSocket 服務
- [values.md](values.md) — 在每次 `sendMSG()` 時接收 `status_bar_label` 更新的 `ESP3DValues` 可觀察值


## 設計文件（儲存庫）

- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
