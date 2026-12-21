---
title: "網路與 Web 服務模組"
---

# 網路與 Web 服務模組

## 簡介

**網路與 Web 服務**模組是 Pibot CNC Pendant 韌體的核心連線層。它負責完整的無線生命週期——從最底層的硬體初始化，到讓手持盒能與 CNC 控制器溝通、提供 WebUI 服務，以及在區域網路上廣播自身應用的應用程式層服務。

本模組在 **Core 0** 上以單一專屬的 FreeRTOS 任務執行，並由二元互斥鎖（binary mutex）保護。所有子服務（HTTP 伺服器、WebSocket 伺服器、mDNS、SSDP、驗證、NTP、通知與 CNC 傳輸協定）都**只有在所選的無線介面完全就緒後**才會啟動，以確保在 ESP32 嚴格的記憶體限制下仍能穩定初始化。

### 主要職責

| 職責 | 負責元件 |
|---|---|
| 無線模式狀態機（WiFi / Bluetooth / 關閉） | `ESP3DNetwork` |
| FreeRTOS 任務生命週期與互斥鎖 | `ESP3DXNetwork` / `networkTask` |
| WiFi STA 連線、重新連線、靜態 IP | `ESP3DWifiClient` |
| WiFi AP 設定（provisioning）模式 | `ESP3DWifiClient` |
| Bluetooth Classic SPP（序列埠 profile） | `ESP3DBTSerialClient` |
| Bluetooth BLE（GATT client） | `ESP3DBTBleClient` |
| HTTP / HTTPS 伺服器與 REST 處理常式 | `ESP3DHttpService` |
| WebSocket 伺服器——WebUI 通道 | `ESP3DWebUiService` |
| WebSocket 伺服器——二元資料通道 | `ESP3DWsDataService` |
| mDNS / Bonjour 廣播與掃描 | `ESP3DmDNS` |
| SSDP / UPnP 裝置探索 | `ESP3Dssdp` |
| 型於工作階段的驗證 | `ESP3DAuthenticationService` |
| NTP 時間同步 | `TimeService` |
| 推播通知（Telegram、email 等） | `ESP3DNotificationsService` |
| TCP socket CNC 傳輸（Telnet 風格） | `ESP3DSocketClient` |
| WebSocket CNC 傳輸 | `ESP3DWebsocketClient` |

---

## 模組架構

```mermaid
graph TB
    subgraph "核心 0 · 網路任務"
        XNet["ESP3DXNetwork\n任務啟動器"]
        NT["networkTask\nFreeRTOS 任務"]
        SEM["xNetworkSemaphore\n二元互斥鎖"]
        NET["ESP3DNetwork\n無線協調器"]
        SVC["ESP3DNetworkServices\n服務管理員"]
    end

    subgraph "無線層"
        WIFI["ESP3DWifiClient\nSTA + AP"]
        BTS["ESP3DBTSerialClient\nBluetooth SPP"]
        BLE["ESP3DBTBleClient\nBluetooth BLE"]
    end

    subgraph "Application Services (僅 WiFi)"
        HTTP["ESP3DHttpService\nHTTP / HTTPS 伺服器"]
        WSUI["ESP3DWebUiService\nWebSocket - WebUI"]
        WSDT["ESP3DWsDataService\nWebSocket - 資料"]
        MDNS["ESP3DmDNS\nmDNS / Bonjour"]
        SSDP["ESP3Dssdp\nSSDP / UPnP"]
        AUTH["ESP3DAuthenticationService\n工作階段驗證"]
        NTP["TimeService\nNTP"]
        NOTIF["ESP3DNotificationsService\n推送通知"]
    end

    subgraph "CNC Transports (由 Services 啟動)"
        SC["ESP3DSocketClient\nTCP 原始 Socket"]
        WSC["ESP3DWebsocketClient\nWebSocket 用戶端"]
    end

    XNet -->|"esp3d_task_create_pinned\n核心 0"| NT
    NT --> SEM
    NT -->|"begin / handle"| NET
    XNet -->|"handle"| NET
    NET --> WIFI
    NET --> BTS
    NET --> BLE
    NET -->|"WiFi 就緒時"| SVC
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

## 核心元件

### `ESP3DXNetwork` — 任務啟動器

**檔案：** `main/modules/network/esp3d_x_network.h` / `esp3d_x_network.cpp`

`ESP3DXNetwork` 是韌體初始化期間由 [`ESP3DX::begin()`](Core_Platform_and_Infrastructure.md) 呼叫的進入點。它唯一的任務就是建立 `networkTask` 這個 FreeRTOS 任務，然後透過任務迴圈將所有週期性工作委派給 `ESP3DNetwork::handle()`。

```cpp
bool ESP3DXNetwork::begin() {
    // Pins networkTask to NETWORK_TASK_CORE (Core 0)
    BaseType_t res = esp3d_task_create_pinned(networkTask, "tftNetwork",
                                              STACKDEPTH, NULL,
                                              TASKPRIORITY, &xHandle, TASKCORE);
}
```

全域執行個體 `esp3dXnetwork` 由任務迴圈在內部使用。没有其他模組會直接呼叫它。

---

### `networkTask` — FreeRTOS 任務主體

**檔案：** `main/modules/network/esp3d_x_network.cpp`

這是所有網路活動的主迴圈。它在 **Core 0** 上執行，且永不返回。

```mermaid
flowchart TD
    A([任務開始]) --> B[建立 xNetworkSemaphore]
    B --> C{WIFI_FEATURE？}
    C -->|是| D[esp_netif_init\nesp_event_loop_create_default]
    C -->|否| E[esp3dNetwork.begin]
    D --> E
    E --> F{永久迴圈}
    F --> G[等待 10 ms]
    G --> H[取得互斥鎖]
    H --> I[esp3dXnetwork.handle]
    I --> J[esp3dNetwork.handle\nesp3d_sensor.handle]
    J --> K[給出互斥鎖]
    K --> F
```

互斥鎖（`xNetworkSemaphore`）會序列化並行存取。任何其他呼叫網路 API 的工作（task）都必須先取得這個號誌（semaphore）。

---

### `ESP3DNetwork` — 無線電協調器

**檔案：** `main/modules/network/esp3d_network.h`

`ESP3DNetwork` 是一個**最終類別的單例**（`esp3dNetwork`），擁有無線電模式狀態機。它會選擇哪一個無線電後端為作用中狀態，並管理所有模式轉換。

#### 無線電模式列舉

```mermaid
stateDiagram-v2
    [*] --> off : begin()／預設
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

    wifi_sta --> wifi_ap : 模式變更
    bluetooth_serial --> bluetooth_ble : 模式變更
```

| `ESP3DRadioMode` | 數值 | 說明 |
|---|---|---|
| `off` | 0 | 無線功能已停用 |
| `wifi_sta` | 1 | WiFi Station——連接到既有的 AP |
| `wifi_ap` | 2 | WiFi Access Point——自行建立網路 |
| `wifi_ap_config` | 3 | WiFi AP 設定／captive portal |
| `bluetooth_serial` | 4 | Bluetooth Classic（SPP profile） |
| `bluetooth_ble` | 5 | Bluetooth Low Energy（GATT） |
| `wifi_ap_limited` | 6 | 功能受限的 WiFi AP |
| `none` | 7 | 無線已初始化但處於閒置狀態 |

**開機驗證（a14）：** 從 NVS 讀取到的無線模式若不是有效值（例如 255，是在該設定通過驗證之前由 `[ESP110]WIFI-STA` 存入的），就會被預設值取代，而不是讓無線維持在未定義的狀態。

**從設定用 AP 備援重新加入 STA（`[ESP109]`、a14）：** 當 `wifi_sta` 啟動失敗，而以設定用 AP（`wifi_ap_config`）作為備援啟動時，會設定 `_in_sta_fallback`（且當設定 `esp3d_sta_fallback_retry` 開啟時，會向所有用戶端傳送 `"Waiting for STA network"`）。每 2 分鐘（`STA_FALLBACK_RETRY_INTERVAL_MS`）`handleStaFallbackRetry()` 會在網路任務上掃描已設定的 STA SSID（阻塞式、約 2 秒，並依該 SSID 過濾，因此不會在 RAM 中保留 AP 清單），且以 APSTA 模式進行，讓 AP 持續運作。當該 SSID 可見時，會傳送 `"STA network found, reconnecting"` 並呼叫 `setMode(wifi_sta)`；若此次嘗試失敗，`setMode()` 會如同開機時一樣回退到設定用 AP。在下列情況下會跳過重試：有用戶端正在使用設定用 AP（掃描會變更頻道）、另有掃描正在進行（WiFi Scan 畫面與 `[ESP410]` 會自行切換為 APSTA）、該設定為關閉，或儲存的無線模式不是 `wifi_sta`。任何其他模式變更都會清除 `_in_sta_fallback`。

> ⚠️ **互斥：** 在此硬體上（無 PSRAM）WiFi 與 Bluetooth 無法同時運作。`cmake/sanity_check.cmake` 會在建置時強制執行此限制。請參見 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

#### 主要方法

| 方法 | 說明 |
|---|---|
| `begin()` | 從 NVS 設定讀取模式，並啟動已設定的無線後端 |
| `handle()` | 每 10 ms 呼叫一次——輪詢作用中的傳輸層並觸發服務更新 |
| `end()` | 停止所有作用中的服務與無線功能 |
| `setMode(mode, restart)` | 同步的模式切換；停止目前模式並啟動新模式 |
| `setModeAsync(mode)` | 提交模式變更，於下一次 `handle()` tick 執行（可安全地在回呼中使用）。`_async_radio_mode` 是 `std::atomic`，以 `exchange(none)` 讀取，因此在 `handle()` 讀取前一個請求期間所提交的請求絕不會遺失（a14） |
| `radioIsCncLink()`（static，a14） | 當 CNC 輸出用戶端是透過無線傳輸時（socket / WebSocket 用戶端、BT serial / BLE）為 `true`。只有在這種情況下，無線各層（WiFi、網路、網路服務）才可以寫入 `connection_status` / `server_status`；若輸出為 serial / UART Ext / USB，則無線僅供遠端或除錯存取，這些數值屬於 CNC 傳輸層。無線層的寫入一律透過 `setCncLinkStatus()` 進行 |
| `getLocalIp()` | 回傳作用中 STA 介面的 `ESP3DIpInfos`（IP + DNS） |
| `getBTMac()` | 回傳 Bluetooth MAC 位址字串 |

---

### `ESP3DNetworkServices` — 服務管理員

**檔案：** `main/modules/network/esp3d_network_services.h`

`ESP3DNetworkServices` 會在 WiFi 堆疊就緒後啟動所有應用層服務。它採用**延遲啟動**並搭配絕對期限，以吸收 WiFi 取得 IP 的延遲並避免密集輪詢。

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant SVC as ESP3DNetworkServices
    participant AUTH as 驗證
    participant HTTP as HTTP 服務
    participant WS as WebSocket 服務
    participant MDNS as mDNS
    participant SSDP as SSDP
    participant NTP as 時間服務
    participant NOTIF as 通知

    NET->>SVC: begin() [取得 IP 後]
    SVC->>AUTH: begin()
    SVC->>HTTP: begin()
    HTTP->>WS: 註冊 WebSocket 處理常式
    SVC->>NTP: begin()
    SVC->>NOTIF: begin()
    Note over SVC,MDNS: 延遲約 500 毫秒（避免 lwIP 競爭）
    SVC-->>MDNS: begin() [期限後]
    Note over SVC,SSDP: 延遲約 500 ms
    SVC-->>SSDP: begin() [期限後]
    Note over SVC: Socket / WS 用戶端已啟動\n若 SOCKET_CLIENT / WS_CLIENT 功能為開啟
    SVC-->>SVC: SocketClient / WsClient begin()
```

延遲啟動狀態會以 Each service 為單位，使用布林旗標與 `int64_t` 期限時間戳記來追蹤：

Wait — I should not leave English. Let me produce correct output.

延遲啟動狀態會針對每個服務，以布林旗標與 `int64_t` 期限時間戳記來追蹤：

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

> ℹ️ 只有在啟用 `ESP3D_WIFI_FEATURE` 時，才會實體化 `esp3dNetworkServices`。

---

## WiFi 子模組

**檔案：** `main/modules/wifi/esp3d_wifi_client.h`、`esp3d_wifi_sta.cpp`、`esp3d_wifi_ap.cpp`

`ESP3DWifiClient`（全域物件 `esp3dWifiClient`）透過 ESP-IDF 的 WiFi 驅動程式管理 STA 與 AP 兩種網路介面（netif）。單一的 FreeRTOS 事件群組（`_s_wifi_event_group`）負責讓網路任務與連線狀態保持同步。

### WiFi STA 連線流程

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
    alt 已取得 IP（IP_EVENT_STA_GOT_IP）
        EVT-->>VAL: connection_status = "C"
        EVT->>WC: 設定 WIFI_CONNECTED_BIT
        WC-->>NW: connect() 傳回 true
        NW->>NW: esp3dNetworkServices.begin()
    else 驗證失敗（密碼錯誤）
        EVT-->>VAL: connection_status = "A"
        EVT->>WC: disableAutoReconnect()
        EVT->>WC: 設定 WIFI_FAIL_BIT
        WC-->>NW: connect() 傳回 false
    else 中斷連線／重試
        EVT-->>VAL: connection_status = "?"
        EVT->>WC: esp_wifi_connect() [重試迴圈]
    else 超過最大重試次數
        EVT->>WC: 設定 WIFI_FAIL_BIT
        WC-->>NW: connect() 傳回 false
    end
```

### 連線狀態值

發布至 [`ESP3DValues`](Core_Platform_and_Infrastructure.md)（`ESP3DValuesIndex::connection_status`），並由 UI 層消費（請參見 [UI Framework & Screens](UI_Framework_and_Screens.md)）。自 a14 起，WiFi 與網路層僅在無線模組為 CNC 連線時才寫入此值（以及 `server_status`）（`ESP3DNetwork::radioIsCncLink()`）；否則由 CNC 傳輸層擁有這兩個值。

| 值 | 意義 | 觸發條件 |
|---|---|---|
| `"U"` | 未連線——沒有作用的無線模組 | `ESP3DNetwork::startNoRadioMode()` |
| `"T"` | 嘗試中——STA 連線進行中 | `WIFI_EVENT_STA_START` 處理常式 |
| `"C"` | 已連線——已取得 IP，服務正在執行 | `IP_EVENT_STA_GOT_IP` 處理常式 |
| `"?"` | 未知／遺失——正在重試或已逾時 | `WIFI_EVENT_STA_DISCONNECTED` / `IP_EVENT_STA_LOST_IP` |
| `"A"` | 驗證失敗——密碼錯誤，不再重試 | `WIFI_REASON_AUTH_FAIL` / `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` |

### 自動重連邏輯

```mermaid
flowchart LR
    A[DISCONNECTED 事件] --> B{原因？}
    B -->|AUTH_FAIL 或\n4WAY_TIMEOUT| C[disableAutoReconnect\nstatus = A\n設定 FAIL_BIT]
    B -->|其他| D{autoReconnect\n已停用？}
    D -->|是| E[保持斷線\nstatus = ?]
    D -->|否| F{retry_num <\nMAX_RETRY?}
    F -->|是| G[esp_wifi_connect\nretry_num++]
    F -->|否| H[設定 FAIL_BIT\nstatus = ?\nretry_num = 0]
```

`disableAutoReconnect()` 也會由 `userDisconnect()`（使用者透過 UI 主動中斷連線）設定。每當收到 `WIFI_EVENT_STA_START` 事件時便會清除它，讓明確的模式變更與重新啟動能正常運作。

### `ESP3DIpInfos` 結構

```cpp
struct ESP3DIpInfos {
    esp_netif_ip_info_t ip_info;    // IP / netmask / gateway
    esp_netif_dns_info_t dns_info;  // Primary DNS
};
```

由 `ESP3DWifiClient::getLocalIp()` 填入，並由 HTTP 服務、mDNS 與 SSDP 使用。

---

## 藍牙子模組

> ⚠️ 在此平台上，WiFi 與藍牙**互斥**。CMake 建置系統禁止同時啟用兩者。

### Bluetooth Classic SPP — `ESP3DBTSerialClient`

**檔案：** `main/modules/bt_serial/`  
完整的傳輸細節請參見[通訊傳輸](Communication_Transports.md)。

此用戶端實作了四狀態的連線狀態機，並共用所有 CNC 傳輸層通用的初始化指令／自動重連模式：

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED
    DISCONNECTED --> CONNECTING : connect()
    CONNECTING --> STABILIZING : SPP_OPEN_EVT
    STABILIZING --> CONNECTED : 穩定延遲（500 ms）
    CONNECTED --> DISCONNECTED : SPP_CLOSE_EVT / 錯誤
    CONNECTING --> DISCONNECTED : AUTH_FAIL / 逾時
```

- `sendInitCommand()` 於 `STABILIZING → CONNECTED` 狀態轉換後傳送一次
- RX 行組裝緩衝區，具 1 500 ms 的清除逾時（與 UART 序列相同）
- 初始化命令重試具 5 000 ms 節流
- 以 `pthread_mutex_t` 保護 TX 佇列、RX 佇列、RX 緩衝區與連線狀態

### Bluetooth BLE — `ESP3DBTBleClient`

**檔案：** `main/modules/bt_ble/`  
完整傳輸層細節請參見 [Communication Transports](Communication_Transports.md)。

- 實作 GATTC（用戶端），可連線至廣播 UART-over-BLE 服務的 CNC 控制器
- MTU 協商（預設 23 位元組，BTT 模組上限為 247 位元組）
- 與 BT Serial 完全相同的自動重連模式與初始化命令協定

---

## HTTP Service

**檔案：** `main/modules/http/`

`ESP3DHttpService`（全域物件 `esp3dHttpService`）是基於 ESP-IDF `httpd` 的伺服器，提供內嵌 WebUI、開放 REST 命令介面，並同時為 UI 與資料通道代管 WebSocket 升級。

### 已註冊的 URL 處理常式

| 路徑 | 方法 | 說明 |
|---|---|---|
| `/` | GET | 根路徑重新導向至 WebUI 首頁 |
| `/command` | GET / POST | ESP3D 命令執行 |
| `/config` | GET | JSON 設定匯出 |
| `/login` | POST | 工作階段登入（已啟用驗證時） |
| `/files` | GET / POST | Flash 檔案系統瀏覽與上傳 |
| `/sdfiles` | GET / POST | SD 卡瀏覽與上傳 |
| `/updatefw` | POST | OTA 韌體／原始分割區更新 |
| `/description.xml` | GET | SSDP UPnP 結構描述（已啟用 SSDP 時） |
| `/favicon.ico` | GET | 瀏覽器 favicon |
| `/ws` | WS 升級 | WebSocket — WebUI 通道 |
| `/wsdata` | WS 升級 | WebSocket — 二進位資料通道 |
| `/webdav/*` | DAV 方法 | WebDAV 檔案存取（已啟用 WebDAV 時） |
| `/snap` | GET | 相機快照（已啟用相機時） |

### 檔案上傳內容物件

多分段上傳會透過 `PostUploadContext` 結構體進行路由 — 每個上傳目的地各一個 — 讓每個目的地都能提供自己的寫入器與完成處理常式：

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

上傳目的地：flash 檔案系統、SD 卡、OTA 韌體、原始分割區（`ui_resources` 等）。

### WebUI PSRAM 快取

當 PSRAM 可用時，`ESP3DWebUiPsramCache` 會將 WebUI 檔案從 flash 預先載入 PSRAM，以加快 HTTP 服務的速度。當兩者都存在時，會優先使用 `.gz` 壓縮版本而非未壓縮的檔案。自 a14 起，它受到 mutex 保護，會在 `httpd_start()` 之前重建，且可用 `invalidate(path)` 移除單一項目；請參閱 [http_service.md](http_service.md)。

```mermaid
flowchart LR
    A["HTTP GET /index.html"] --> B{PSRAM 中\n命中快取？}
    B -->|是| C[直接\n從 PSRAM 提供]
    B -->|否| D[從\n快閃檔案系統串流]
```

The cache will be rebuilt when the service starts and after flash writes (uploads, WebDAV); `invalidate()` discards one stale entry (WebSocket upload, `preferences.json`).

---

## WebSocket Services

**Files:** `main/modules/websocket_server/`

Two WebSocket services are registered as handlers on the HTTP server, distinguished by path.

### `ESP3DWebUiService` — WebUI Channel (`/ws`)

Inherits `ESP3DWsService`. Handles the real-time command/status channel used by the embedded browser interface:
- Pushes JSON notifications to connected WebUI clients via `pushNotification()`
- Processes text-format ESP3D commands from the browser → CNC pipeline
- Validates authentication sessions when the WebSocket is opened

### `ESP3DWsDataService` — 二進位資料通道（`/wsdata`）

Inherits `ESP3DWsService`. Implements the V1 binary wire protocol for file transfers:

```mermaid
sequenceDiagram
    participant C as WS 用戶端
    participant S as ESP3DWsDataService

    C->>S: STATUS_REQUEST（二進位訊框）
    S->>C: 狀態訊框

    C->>S: UPLOAD_START + 檔案名稱 + 大小
    loop 每個封包
        S->>C: UPLOAD_PACKET_ACK（packet_id）
        C->>S: UPLOAD_PACKET（負載）
    end
    C->>S: UPLOAD_END
    S->>C: UPLOAD_ACK

    C->>S: DOWNLOAD_START + 路徑
    loop 每個封包
        S->>C: DOWNLOAD_PACKET（負載）
        C->>S: DOWNLOAD_PACKET_ACK
    end
    S->>C: DOWNLOAD_END
    C->>S: DOWNLOAD_END_ACK
```

每個已連線的用戶端都會由 `ESP3DWebSocketInfos` 追蹤：

```cpp
struct ESP3DWebSocketInfos {
    int socket_id;
    struct sockaddr_storage source_addr;
    char *buffer;
    uint buf_position;
    char session_id[25];   // populated when ESP3D_AUTHENTICATION_FEATURE is ON
};
```

如需完整的二進位通訊協定規格，請參見 [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

---

## 探索服務

### mDNS — `ESP3DmDNS`

**檔案：** `main/modules/mdns/esp3d_mdns.h`

以設定的主機名稱將隨行終端註冊到區域網路上，並以 mDNS TXT 記錄廣播所有已啟用的服務。同時提供掃描 API，供 [`server_scan_screen`](UI_Framework_and_Screens.md) 用來探索附近的 ESP3D 裝置。

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant DNS as ESP3DmDNS
    participant NET as 區域網路

    SVC->>DNS: begin() [延後至 IP 之後約 500 ms]
    DNS->>DNS: mdns_init()
    DNS->>DNS: registerDeviceInfoService()
    DNS->>DNS: registerAnnouncedServices()
    DNS->>NET: 公告 _http._tcp、_esp3d._tcp、_device-info._tcp
    loop handle() 於每次迴圈
        DNS->>DNS: refreshAnnouncements() [如有需要]
    end
```

主要方法：

| 方法 | 說明 |
|---|---|
| `begin()` | 初始化 mDNS 並註冊所有服務 |
| `refreshAnnouncements()` | 服務重新啟動後重新註冊 |
| `servicesScan(service, proto)` | 掃描 `_esp3d._tcp` 對等節點 |
| `getRecord(pos)` | 依索引傳回一筆掃描結果 |
| `freeServiceScan()` | 釋放掃描結果所佔用的記憶體 |

完整的 TXT 記錄請參見 [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)。

### SSDP — `ESP3Dssdp`

**檔案：** `main/modules/ssdp/esp3d_ssdp.h`、`components/SSDP_IDF/`

實作 UPnP 簡單服務探索通訊協定（Simple Service Discovery Protocol）。會回應位在 `239.255.255.255:1900` 上的 M-SEARCH 多播 UDP 封包，並透過 HTTP `/description.xml` 端點提供裝置描述 XML。

SSDP 任務透過 `ssdp_config_t` 進行設定，其欄位包含 UPnP UUID、友善名稱、型號、製造商、presentation URL 以及服務描述。

> ⚠️ **建置限制：** 當 `SOCKET_CLIENT_SERVICE` 為 ON 時，**禁止**使用 `SSDP_SERVICE`。請參見 `cmake/sanity_check.cmake` 與 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 驗證服務

**檔案：** `main/modules/authentication/`

`ESP3DAuthenticationService` 負責管理所有已連線用戶端（HTTP、WebSocket、socket server）的連線工作階段驗證。

### 工作階段記錄

```cpp
struct ESP3DAuthenticationRecord {
    ESP3DAuthenticationLevel level;  // guest | user | admin
    int socket_id;
    ESP3DClientType client_type;     // http | ws_webui | ws_data | socket_server
    char session_id[25];
    int64_t last_time;               // last activity timestamp (ms)
};
```

### 工作階段生命週期

```mermaid
flowchart TD
    A[客戶端連線] --> B["create_session_id\n(source_addr + socket_id)"]
    B --> C[createRecord\nlevel = guest]
    C --> D{"登入 POST\n附上密碼"}
    D -->|管理員密碼| E[updateRecord\nlevel = admin]
    D -->|使用者密碼| F[updateRecord\nlevel = user]
    D -->|錯誤| G[回傳 403／未通過驗證]
    E & F --> H{"定期執行 handle()"}
    H --> I[purgeExpiredSessions\n依 session_timeout 設定]
    H --> J[用戶端中斷連線]
    J --> K["clearSession\n(socket_id + client_type)"]
```

工作階段由 `pthread_mutex_t _sessions_mutex` 保護，因為該清單會同時被 httpd 工作執行緒、socket 伺服器任務、WebSocket 服務以及 `handle()` 存取。

如需詳細的驗證流程，請參閱 [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 時間服務

**檔案：** `main/modules/time/esp3d_time_service.h`

`TimeService`（全域變數 `esp3dTimeService`）會設定 lwIP SNTP 同步並管理裝置時鐘。最多支援 `CONFIG_LWIP_SNTP_MAX_SERVERS` 台 NTP 伺服器，以及可設定的 POSIX 時區字串。

```mermaid
sequenceDiagram
    participant SVC as ESP3DNetworkServices
    participant TS as TimeService
    participant SNTP as lwIP SNTP

    SVC->>TS: begin()
    TS->>TS: updateTimeZone(fromsettings=true)
    TS->>SNTP: esp_sntp_init() ＋ 伺服器清單
    SNTP-->>TS: 時間已同步（非同步回呼）
    loop handle() 週期性執行
        TS->>TS: getCurrentTime()
    end
```

---

## 通知服務

**檔案：** `main/modules/notifications/esp3d_notifications_service.h`

`ESP3DNotificationsService` 將多個推播通知後端抽象化為單一的 `sendMSG(title, message)` 介面。實際使用的供應商是在 `begin()` 期間由設定中選定。

| Provider 類別 | 通道 |
|---|---|
| `TelegramProvider` | Telegram Bot API |
| `EmailNotificationProvider` | SMTP 電子郵件 |
| `IFTTTProvider` | IFTTT Webhooks |
| `PushoverProvider` | Pushover |
| `HomeAssistantProvider` | Home Assistant REST |
| `WhatsAppProvider` | WhatsApp Business API |

連線時的自動通知由 `_autonotification` 旗標控制，可透過 HTTP command handler 設定。

關於架構細節，請參見 [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)。

---

## CNC 網路傳輸

這些傳輸方式由 `ESP3DNetworkServices` 啟動，適用於吊掛盒（pendant）設定為透過 WiFi 連線至 CNC 控制器的情況。同一時間只能啟用一種。

### TCP Socket 用戶端 — `ESP3DSocketClient`

**檔案：** `main/modules/socket_client/esp3d_socket_client.h`  
完整細節請參見[通訊傳輸](Communication_Transports.md)。另請參見 [`docs/architecture/socket_client.md`](socket_client.md)。

```mermaid
flowchart LR
    A[begin] --> B[建立 RX 任務]
    B --> C{已連線？}
    C -->|否| D["connectToServer()\n非阻塞"]
    D --> E[5 秒重試退避]
    E --> C
    C -->|是| F["sendInitCommand()\n$I + 換行"]
    F --> G[readSocket 迴圈]
    G --> H{收到資料？}
    H -->|是| I[pushMsgToRxQueue]
    H -->|否| J{"Idle > ping\n間隔？"}
    J -->|是| K["傳送 ? ping"]
    K --> G
    J -->|否| G
```

主要特色：
- RX 任務內部具自我修復的重試迴圈（不需外部監控）
- 當 WiFi SSID/密碼變更時，`stopAutoConnect()` 會防止重新連線
- 針對連續的 ECONNRESET 錯誤使用遞退計數器，讓 Telnet 伺服器有時間清除殘留的工作階段
- 以 `_requires_explicit_connect` 旗標控制是否自動啟動

### WebSocket CNC 用戶端 — `ESP3DWebsocketClient`

**檔案：** `main/modules/websocket_client/esp3d_websocket_client.h`  
完整細節請參閱 [通訊傳輸](Communication_Transports.md)。

- 連線至 CNC 控制器上的 WebSocket 端點（主機、連接埠、路徑皆可設定）
- 使用 `esp_websocket_client` IDF 元件，並可設定子通訊協定
- 內部的 `_chunk_queue` 安全地將 IDF 事件回呼橋接到 RX 任務
- 與 socket 用戶端共用相同的初始化命令（`$I\n`）與閒置 ping 模式
- `stopAutoConnect()` / `_requires_explicit_connect` 旗標與 socket 用戶端的 API 一致

> ⚠️ **建置限制：** `WS_CLIENT_SERVICE` 與 `SOCKET_CLIENT_SERVICE` 無法與 `WEBUI_SERVER`、`WS_SERVER_SERVICE` 或 `SSDP_SERVICE` 並存。請參見 `cmake/sanity_check.cmake`。

---

## 資料流

### UI → 網路 → CNC（命令路徑）

```mermaid
sequenceDiagram
    participant UI as UI 畫面\n(LVGL · Core 1)
    participant CMD as ESP3DCommands
    participant GH as GCodeHostService\n(Core 0)
    participant TR as 作用中的傳輸通道\n(Serial / BT / Socket / WS)
    participant CNC as CNC 控制器

    UI->>CMD: dispatchCommand(gcode)
    CMD->>GH: 加入佇列（一般／高優先權）
    GH->>TR: process(ESP3DMessage)
    TR->>CNC: 透過傳輸通道傳送原始位元組
    CNC-->>TR: 回應行
    TR->>CMD: pushMsgToRxQueue → dispatchResponse
    CMD->>UI: 更新 ESP3DValues\n(position、status、…)
```

如需完整的 GCode host 狀態機與流量控制細節，請參見：
- [`docs/architecture/gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [`docs/architecture/gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)

### 網路服務啟動順序

```mermaid
sequenceDiagram
    participant MAIN as main.cpp / app_main
    participant XN as ESP3DXNetwork
    participant NT as networkTask（核心 0）
    participant NET as ESP3DNetwork
    participant NSVC as ESP3DNetworkServices
    participant SVC as 各個服務

    MAIN->>XN: begin()
    XN->>NT: esp3d_task_create_pinned（核心 0）
    NT->>NT: 建立 xNetworkSemaphore
    NT->>NT: esp_netif_init + event_loop_create
    NT->>NET: begin()
    NET->>NET: 從 NVS 讀取模式
    NET->>NET: startWifiStaMode() [或 BT / AP …]
    Note over NET: WiFi STA 完成連線，已取得 IP
    NET->>NSVC: begin()
    NSVC->>SVC: AUTH begin()
    NSVC->>SVC: HTTP begin()
    NSVC->>SVC: NTP begin()
    NSVC->>SVC: Notifications begin()
    Note over NSVC: 延後約 500 毫秒
    NSVC-->>SVC: mDNS begin()
    NSVC-->>SVC: SSDP begin()
    Note over NSVC: 若啟用 SOCKET/WS CLIENT 功能則延後
    NSVC-->>SVC: SocketClient / WsClient begin()
    loop 每 10 毫秒
        NT->>NET: handle()
        NET->>NSVC: handle()
        NSVC->>SVC: handle() 每個作用中的服務
    end
```

---

## 元件互動圖

```mermaid
graph LR
    subgraph "核心平台"
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\nObservable"]
        CMDS["ESP3DCommands\nDispatcher"]
    end

    subgraph "網路模組"
        NET["ESP3DNetwork"]
        NSVC["ESP3DNetworkServices"]
    end

    subgraph "UI Layer (核心 1)"
        UI["UIManager\nScreens"]
        SSCAN["WiFi / BT / 伺服器\n掃描畫面"]
        SSET["設定畫面"]
    end

    subgraph "CNC 整合"
        GH["GCodeHostService"]
        HANDLER["GCodeHandlerService\nFluidNC / grbl / grblHAL"]
    end

    SETTINGS -->|"讀取模式 / SSID / 憑證"| NET
    NET -->|"寫入 connection_status"| VALUES
    VALUES -->|"通知"| UI
    SSCAN -->|"setModeAsync()"| NET
    SSET -->|"setModeAsync()"| NET
    CMDS <-->|"ESP3DMessage"| NET
    NET <-->|"傳輸"| GH
    GH <-->|"已解析的回應"| HANDLER
    HANDLER -->|"寫入位置 / 狀態"| VALUES
```

---

## 建置設定

網路模組完全採用功能閘門（feature-gated）設計。選項在 `CMakeLists.txt` 中設定，並在 `cmake/sanity_check.cmake` 中進行驗證。

### 功能旗標

| CMake 選項 | 守衛巨集 | 效果 |
|---|---|---|
| `WIFI_FEATURE` | `ESP3D_WIFI_FEATURE` | WiFi、HTTP、WebSocket 伺服器、mDNS、SSDP |
| `BT_SERIAL_FEATURE` | `ESP3D_BT_SERIAL_FEATURE` | Bluetooth Classic SPP 傳輸 |
| `BT_BLE_FEATURE` | `ESP3D_BT_BLE_FEATURE` | Bluetooth BLE（GATT）傳輸 |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | TCP socket CNC 傳輸 |
| `WS_CLIENT_SERVICE` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | WebSocket CNC 傳輸 |
| `WEBUI_SERVER` | `ESP3D_WEBUI_SERVER_FEATURE` | 內嵌 WebUI 的 WebSocket 通道 |
| `WS_SERVER_SERVICE` | `ESP3D_WS_SERVER_SERVICE_FEATURE` | 二元資料的 WebSocket 通道 |
| `SSDP_SERVICE` | `ESP3D_SSDP_FEATURE` | SSDP / UPnP 探索 |
| `MDNS_FEATURE` | `ESP3D_MDNS_FEATURE` | mDNS / Bonjour |
| `AUTHENTICATION_FEATURE` | `ESP3D_AUTHENTICATION_FEATURE` | 型於工作階段的驗證 |
| `HTTPS_FEATURE` | `ESP3D_HTTPS_FEATURE` | TLS / HTTPS（需要憑證 + 金鑰） |
| `NOTIFICATIONS_FEATURE` | `ESP3D_NOTIFICATIONS_FEATURE` | 推播通知 |

### SKU 相容性矩陣

| 情境 | `SOCKET_CLIENT` | `WEBUI_SERVER` | `SSDP` | `WS_SERVER` |
|---|:---:|:---:|:---:|:---:|
| 序列埠 / USB CNC + WiFi 遠端（**預設**） | OFF | ✅ ON | ✅ ON | ✅ ON |
| 僅 WiFi CNC（socket client） | ✅ ON | ❌ OFF | ❌ OFF | ❌ OFF |
| Bluetooth CNC | OFF | OFF | OFF | OFF |

> 🔴 若偵測到被禁止的組合，`sanity_check.cmake` 會中止建置。  
> 完整相容性表格：[`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

### 記憶體預算

WiFi 在執行時大約需要 **~200 KB DRAM**，剩給系統其餘部分的空間非常少：

| 組態 | 可用堆積（約略） |
|---|---|
| WiFi 啟用（STA + 各項服務） | ~75 KB |
| Bluetooth 啟用 | ~10 KB |
| WiFi + HTTP + WebSocket + mDNS | < 50 KB |

啟用新服務後，務必在啟動記錄中檢查 `esp_get_minimum_free_heap_size()`。  
完整的碎片化處理手冊請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)，尤其是其中的〈序列埠 CNC + WiFi 遠端——碎片化處理手冊〉小節。

---

## 相關文件

| 文件 | 說明 |
|---|---|
| [Communication Transports](Communication_Transports.md) | 序列埠、USB 序列埠、BT Serial、BT BLE、Socket、WebSocket 傳輸 |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | GCode 主機服務、流量控制、特定韌體的解析器 |
| [Core Platform & Infrastructure](Core_Platform_and_Infrastructure.md) | ESP3DValues、ESP3DSettings、ESP3DCommands |
| [UI Framework & Screens](UI_Framework_and_Screens.md) | UIManager、畫面轉場、WiFi/BT/伺服器掃描畫面 |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 各傳輸方式共用的連線生命週期與初始化順序 |
| [`esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | WebSocket V1 二元通訊協定參考 |
| [`docs/architecture/authentication_lifecycle.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 工作階段驗證的詳細生命週期 |
| [`docs/architecture/notifications_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md) | 通知服務架構 |
| [`docs/architecture/socket_client.md`](socket_client.md) | TCP socket client 的實作細節 |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性、WiFi/BT/CNC 使用模型、網路「ticket」 |
| [`docs/features/mdns.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md) | mDNS 註冊的服務與 `_device-info._tcp` TXT 記錄參考 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆積、碎片化、WiFi 與 BT 的 RAM 預算 |
| [`docs/guides/https_tls_setup.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/https_tls_setup.md) | HTTPS 的 TLS 憑證設定 |
| [`docs/guides/tools.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | WebSocket 測試用戶端、序列橋接器、BT 用戶端工具 |
