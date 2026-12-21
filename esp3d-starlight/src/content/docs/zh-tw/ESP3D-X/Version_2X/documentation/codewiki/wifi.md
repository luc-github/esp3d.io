---
title: "WiFi 模組"
---

# WiFi 模組

WiFi 模組（`main/modules/wifi/`）提供 Pibot CNC pendant 韌體的低階 WiFi 驅動程式生命週期。它封裝了 **Station (STA)** 模式——手持控制器加入現有的存取點——以及 **Access Point (AP)** 模式——手持控制器本身成為 AP，供用戶端直接連線。所有較高階的網路服務（HTTP、mDNS、SSDP、WebSocket）都會因為連線事件而由這個模組啟動與停止。

> **另請參見：**
> - [網路模組](network.md) — 協調哪一種無線模式處於作用中，並呼叫本模組
> - [連線管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 所有傳輸方式的整體連線生命週期
> - [功能／資源矩陣](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — WiFi 與 CNC 傳輸的使用模型與建置限制
> - [ESP32 記憶體限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 執行 WiFi 對堆積記憶體的影響

---

## 架構總覽

```mermaid
graph TD
    subgraph Core_Platform
        ESP3DX["ESP3DX\n(main.cpp)"]
        ESP3DSettings["ESP3DSettings\n（以 NVS 為基礎的設定）"]
        ESP3DValues["ESP3DValues\n（可觀察狀態）"]
        ESP3DCommands["ESP3DCommands\n（訊息分派）"]
    end

    subgraph Network_Layer
        ESP3DNetwork["ESP3DNetwork\n協調器"]
        ESP3DXNetwork["ESP3DXNetwork\n(networkTask / FreeRTOS)"]
        ESP3DNetworkServices["ESP3DNetworkServices\n(HTTP、mDNS、SSDP……)"]
    end

    subgraph WiFi_Module["WiFi 模組（目前）"]
        ESP3DWifiClient["ESP3DWifiClient\n（單例 esp3dWifiClient）"]
        STA["STA 實作\nesp3d_wifi_sta.cpp"]
        AP["AP 實作\nesp3d_wifi_ap.cpp"]
    end

    subgraph ESP_IDF
        esp_wifi["esp_wifi_*\n（無線驅動程式）"]
        esp_netif["esp_netif_*\n（TCP/IP 堆疊）"]
        esp_event["esp_event\n（事件迴圈）"]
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

## 關鍵檔案

| 檔案 | 用途 |
|------|------|
| `main/modules/wifi/esp3d_wifi_client.h` | 類別宣告：`ESP3DWifiClient`、`ESP3DIpInfos`、`ESP3DIpMode` |
| `main/modules/wifi/esp3d_wifi_sta.cpp` | STA 事件處理常式、`connect()`、`disconnect()`、`deinit()` |
| `main/modules/wifi/esp3d_wifi_ap.cpp` | AP 事件處理常式、`startAP()`、`stopAP()` |

這三個檔案只有在建置設定中啟用 `ESP3D_WIFI_FEATURE` 時才會編譯。

---

## 類別參考：`ESP3DWifiClient`

一個以 `extern ESP3DWifiClient esp3dWifiClient` 形式对外提供的 `final` 單例類別。它管理 STA 與 AP 兩種 netif，以及底層的 ESP-IDF WiFi 驅動程式。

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

    ESP3DWifiClient --> ESP3DIpInfos : 透過 getLocalIp() 傳回
    ESP3DWifiClient --> ESP3DIpMode : 從 NVS 讀取
```

### 狀態旗標

| 旗標 | 意義 |
|------|---------|
| `_wifi_sta_active` | STA 已完全連線，且網路服務正在執行 |
| `_wifi_driver_started` | 已呼叫 `esp_wifi_start()`，且尚未接著呼叫 `esp_wifi_stop()` |
| `_auto_reconnect_disabled` | 使用者已明確中斷連線；自動重連已被抑制 |
| `_need_services_restart` | 自動重連期間重新取得 IP；網路服務必須由下一個 `handle()` 週期重新啟動 |

---

## STA 模式：連線生命週期

### `connect()` 流程

```mermaid
flowchart TD
    A([已呼叫 connect]) --> B{已設定 SSID？}
    B -->|否| Z([return false])
    B -->|是| C[建立 FreeRTOS EventGroup]
    C --> D{_wifiStaPtr 存在？}
    D -->|否| E[esp_netif_create_default_wifi_sta]
    D -->|是| F{WiFi 驅動程式已初始化？}
    E --> F
    F -->|否| G[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    F -->|是| H[沿用現有的驅動程式]
    G --> I[註冊事件處理常式\nWIFI_EVENT + IP_EVENT]
    H --> I
    I --> J[讀取 NVS：SSID、密碼、IP 模式]
    J --> K{靜態 IP 模式？}
    K -->|是| L[停止 DHCP 用戶端\n設定靜態 IP / GW / 遮罩 / DNS]
    K -->|否| M[啟動 DHCP 用戶端]
    L --> N[設定 wifi_config_t\nSSID、密碼、掃描方式]
    M --> N
    N --> O[設定主機名稱 + NetBIOS 初始化]
    O --> P[esp_wifi_start]
    P --> Q[xEventGroupWaitBits\n最多 45 秒]
    Q --> R{收到位元了嗎？}
    R -->|WIFI_CONNECTED_BIT| S[從 netif 讀取 IP]
    R -->|WIFI_FAIL_BIT| T[記錄失敗]
    R -->|逾時| U[記錄逾時\n將狀態設為 '?']
    S --> V[派送 IP 訊息\n設定狀態為 'C'\n啟動 NetworkServices]
    T --> W([return false])
    U --> W
    V --> X([return true])
```

### 重試與重連狀態機

STA 事件處理程式（`wifi_sta_event_handler`）實作了分層的重試策略，並透過 FreeRTOS 的 `EventGroupHandle_t` 進行協調。

```mermaid
stateDiagram-v2
    [*] --> Connecting : WIFI_EVENT_STA_START\nclearAutoReconnectDisabled()\nstatus = T

    Connecting --> Associated : esp_wifi_connect() 成功
    Associated --> GotIP : IP_EVENT_STA_GOT_IP\nWIFI_CONNECTED_BIT 已設定
    GotIP --> Active : connect() 已解除阻塞\nstatus = C\nNetworkServices.begin()

    Connecting --> ConnectFailed : esp_wifi_connect() 錯誤\nWIFI_FAIL_BIT 已設定

    Active --> LostIP : IP_EVENT_STA_LOST_IP\nstatus = ?
    LostIP --> Reconnected : IP_EVENT_STA_GOT_IP\nstatus = C\nneedServicesRestart = true
    Reconnected --> Active : NetworkServices 已重新啟動\n由 networkTask handle() 處理

    Active --> Disconnected : WIFI_EVENT_STA_DISCONNECTED

    Disconnected --> AuthFailed : reason == AUTH_FAIL\n或 4WAY_HANDSHAKE_TIMEOUT\nstatus = A\nauto_reconnect_disabled = true\nWIFI_FAIL_BIT 已設定

    Disconnected --> Retrying : retry_num < 10\nstatus = ?\nesp_wifi_connect()
    Retrying --> Associated : connect 成功
    Retrying --> RetryFailed : retry_num >= 10\nWIFI_FAIL_BIT 已設定

    Disconnected --> Stopped : isAutoReconnectDisabled()\n不要重試

    ConnectFailed --> [*]
    AuthFailed --> [*]
    RetryFailed --> [*]
```

**已明確處理的中斷原因代碼：**

| 原因 | 代碼 | 行為 |
|--------|------|-----------|
| `WIFI_REASON_AUTH_FAIL` | 202 | 立即停止重試；狀態 → `"A"` |
| `WIFI_REASON_4WAY_HANDSHAKE_TIMEOUT` | 204 | 與 AUTH_FAIL 相同（典型的密碼錯誤指標） |
| 任何其他原因 | — | 最多重試 `ESP3D_STA_MAXIMUM_RETRY`（10）次 |

**逾時：** `connect()` 等待 `WIFI_CONNECTED_BIT` 或 `WIFI_FAIL_BIT` 的時間上限為 `ESP3D_WIFI_CONNECT_TIMEOUT_MS`（45 000 ms）。這可避免當 AP 已完成關聯卻從未回應 DHCP 時，網路任務永久阻塞。

---

## 安全性修正 (a14)

- **SSID／密碼複製：** 先將 `wifi_config` 歸零，再以 `memcpy(…, strnlen(…, sizeof(field)))` 而非 `strcpy()` 複製 SSID 與密碼：這些欄位是固定大小的陣列而非 C 字串，因此 32 位元組的 SSID 或 64 位元組的密碼不再可能使其溢位（STA 與 AP）。
- **AP：** 密碼緩衝區為 65 位元組（原本為 32 位元組，對 64 字元的 WPA2 密碼組來說太小），且 `ap.ssid_len` 是由 SSID 計算而得（原本是由密碼計算）。
- **`getLocalIp()`：** netif 依目前作用的無線模式選擇（`wifi_sta` → STA netif；`wifi_ap`、`wifi_ap_config`、`wifi_ap_limited` → AP netif）。STA netif 會被 `disconnect()` 保持存活（例如 STA 連線失敗而退回設定用 AP），因此它存在並不代表 STA 就是作用中的角色，而在設定 AP 模式下讀取到的反而是（沒有位址的）STA netif，而非 AP 的 netif。

---

## AP 模式：啟動與拆除

### `startAP()` 流程

```mermaid
flowchart TD
    A([已呼叫 startAP]) --> B{_wifiApPtr 已設定？}
    B -->|是| C[先執行 stopAP]
    C --> D{WiFi 驅動程式已初始化？}
    B -->|否| D
    D -->|否| E[esp_wifi_init\n+ WIFI_STORAGE_RAM]
    D -->|是| F[沿用現有的驅動程式]
    E --> G[註冊 wifi_ap_event_handler]
    F --> G
    G --> H[讀取 NVS：SSID、密碼、\n頻道、靜態 IP]
    H --> I[esp_netif_create_default_wifi_ap]
    I --> J[停止 DHCP 伺服器\n設定 IP 資訊\n重新啟動 DHCP 伺服器]
    J --> K[esp_wifi_set_mode WIFI_MODE_AP]
    K --> L[esp_wifi_set_config]
    L --> M[esp_wifi_start]
    M --> N[設定主機名稱]
    N --> O[esp_netif_get_ip_info]
    O --> P{IP 資訊正常嗎？}
    P -->|是| Q[建立成功訊息]
    P -->|否| R[建立失敗訊息]
    Q --> S[將訊息派發給所有用戶端]
    R --> S
    S --> T{成功且未被限制？}
    T -->|是| U[NetworkServices.begin]
    T -->|否| V([傳回成功旗標])
    U --> V
```

**`configMode` 與一般 AP：**

| 旗標 | netif 中的閘道 | 使用情境 |
|------|-----------------|---------|
| `configMode = true` | 與 AP IP 相同 | 設定入口網站——AP 作為預設閘道 |
| `configMode = false` | `0`（無） | 標準 AP——用戶端取得 IP，但沒有路由 |

**`limited = true`：** AP 會啟動，但會抑制 `NetworkServices.begin()`。僅需要 WiFi PHY、而不啟動完整 HTTP/mDNS/SSDP 堆疊時使用。

**開放式 AP 與加密 AP：**

| 密碼 | 驗證模式 |
|----------|-----------|
| 空字串 | `WIFI_AUTH_OPEN` |
| 非空 | `WIFI_AUTH_WPA_WPA2_PSK` |

---

## 驅動程式生命週期：軟性拆除與完整拆除

WiFi 驅動程式（`esp_wifi_init` / `esp_wifi_deinit`）**並不會**在每次 `disconnect()` 或 `stopAP()` 時被呼叫。重複使用已初始化的驅動程式，可避免在多次重連週期中反覆發生堆積區碎片化與啟動延遲。

```mermaid
sequenceDiagram
    participant Network as ESP3DNetwork
    participant WifiClient as ESP3DWifiClient
    participant EspWifi as esp_wifi_*
    participant EspNetif as esp_netif_*

    Note over Network,EspNetif: 軟體中斷連線（STA）－驅動程式保持存活
    Network->>WifiClient: disconnect()
    WifiClient->>EspWifi: esp_wifi_disconnect()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_netif_dhcpc_stop()
    Note right of WifiClient: _wifiStaPtr 保留\n驅動程式未去初始化\n_wifi_driver_started = false

    Note over Network,EspNetif: Soft AP 停止－驅動程式保持存活
    Network->>WifiClient: stopAP()
    WifiClient->>EspWifi: esp_wifi_stop()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiApPtr)
    Note right of WifiClient: _wifiApPtr = nullptr\n驅動程式未去初始化

    Note over Network,EspNetif: 完全去初始化－當完全離開 WiFi 時
    Network->>WifiClient: deinit()
    WifiClient->>WifiClient: 若 AP 正在運作則執行 stopAP()
    WifiClient->>WifiClient: 若事件群組已設定則執行 disconnect()
    WifiClient->>EspNetif: esp_wifi_clear_default_wifi_driver_and_handlers(_wifiStaPtr)
    WifiClient->>EspNetif: esp_netif_destroy_default_wifi(_wifiStaPtr)
    WifiClient->>EspWifi: esp_wifi_deinit()
    Note right of WifiClient: 所有網路介面已釋放\n驅動程式已完全釋放
```

| 方法 | 之後的 Driver | 之後的 STA netif | 之後的 AP netif |
|--------|-------------|-----------------|----------------|
| `disconnect()` | 已停止（未 deinit） | 保留 | 不變 |
| `stopAP()` | 未 deinit | 不變 | 已銷毀 |
| `deinit()` | 完全 deinit | 已銷毀 | 已銷毀 |

---

## 使用的 NVS 設定

模組會從 `ESP3DSettings`（由 NVS 支援）讀取下列設定。

### STA 設定

| 設定索引 | 類型 | 說明 |
|---------------|------|-------------|
| `esp3d_sta_ssid` | string (32) | 目標 AP SSID |
| `esp3d_sta_password` | string (64) | WPA2 密語 |
| `esp3d_sta_ip_mode` | byte | `0` = DHCP，`1` = 靜態 |
| `esp3d_sta_ip_static` | uint32 | 靜態 IP（打包的 IPv4） |
| `esp3d_sta_gw_static` | uint32 | 靜態閘道 |
| `esp3d_sta_mask_static` | uint32 | 靜態子網路遮罩 |
| `esp3d_sta_dns_static` | uint32 | 靜態主要 DNS |

### AP 設定

| 設定索引 | 類型 | 說明 |
|---------------|------|-------------|
| `esp3d_ap_ssid` | string (32) | 要廣播的 AP SSID |
| `esp3d_ap_password` | string (64) | WPA2 密語（空白 = 開放網路） |
| `esp3d_ap_channel` | byte | WiFi 頻道（1–13） |
| `esp3d_ap_ip_static` | uint32 | AP IP 位址（DHCP 位址池基底） |

### 共用

| 設定索引 | 類型 | 說明 |
|---------------|------|-------------|
| `esp3d_hostname` | string (32) | mDNS / NetBIOS 主機名稱（NetBIOS 截斷為 15 個字元） |

---

## 連線狀態可觀察值

WiFi 模組會寫入 `ESP3DValuesIndex::connection_status`（並在條件成立時寫入 `server_status`）。這些值透過 `ESP3DValues` 可觀察／訂閱系統來驅動網頁介面。

| 值 | 意義 | 寫入時機 |
|-------|---------|-------------|
| `"U"` | 未初始化 | 系統啟動時 |
| `"T"` | 嘗試連線 | `WIFI_EVENT_STA_START` 觸發時 |
| `"C"` | 已連線（已取得 IP） | `IP_EVENT_STA_GOT_IP` / `connect()` 成功路徑 |
| `"?"` | 已中斷連線 / IP 遺失 | `STA_DISCONNECTED`、`STA_LOST_IP`、連線逾時 |
| `"A"` | 驗證失敗 | `AUTH_FAIL` / `4WAY_HANDSHAKE_TIMEOUT` 原因 |

**Radio CNC 連線護衛（a14）：**`connection_status` 與 `server_status` 都只在 `ESP3DNetwork::radioIsCncLink()` 為 true 時才寫入（CNC 輸出端為 WiFi socket 或 WebSocket 客戶端，或為 BT）。STA 事件處理常式會透過 `wifi_sta_set_connection_status()` 進行。對於序列、UART Ext 或 USB 的 CNC 組態，WiFi 僅作為遠端／除錯存取；在此寫入這些值會在每個 WiFi 事件時覆寫 CNC 傳輸狀態（在 a14 之前只有 `server_status` 受到保護，且僅限 `socket_client`）。請參閱 [network.md](network.md)。

---

## 資料流程：STA 連線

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
    WIFI->>WIFI: 建立 EventGroup\n註冊 WIFI 與 IP 處理常式

    WIFI->>WIFI: esp_wifi_set_mode(STA)\nesp_wifi_set_config\nesp_wifi_start()

    Note over EVT: WIFI_EVENT_STA_START 觸發
    EVT->>VAL: connection_status = "T"
    EVT->>WIFI: esp_wifi_connect()

    Note over EVT: IP_EVENT_STA_GOT_IP 觸發
    EVT->>WIFI: xEventGroupSetBits(WIFI_CONNECTED_BIT)

    WIFI->>WIFI: xEventGroupWaitBits 解除阻塞
    WIFI->>CMD: dispatch("Connected to SSID\n")
    WIFI->>VAL: connection_status = "C"
    WIFI->>SVC: begin()

    Note over SVC: 依設定啟動 HTTP、mDNS、SSDP、\nsocket 用戶端/伺服器
```

## 資料流：AP 啟動

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant WIFI as ESP3DWifiClient
    participant SVC as ESP3DNetworkServices
    participant CMD as ESP3DCommands

    NET->>WIFI: startAP()
    WIFI->>WIFI: 若尚未執行則執行 esp_wifi_init
    WIFI->>WIFI: 註冊 wifi_ap_event_handler
    WIFI->>WIFI: esp_netif_create_default_wifi_ap()
    WIFI->>WIFI: 設定 IP + DHCP 伺服器
    WIFI->>WIFI: esp_wifi_set_mode(AP)\nesp_wifi_set_config\nesp_wifi_start()
    WIFI->>WIFI: 設定主機名稱
    WIFI->>CMD: dispatch("Access Point SSID started…\n")
    WIFI->>SVC: begin()
```

---

## 與 ESP3DNetwork 的互動

`ESP3DWifiClient` 不會由應用程式畫面或 CNC 邏輯直接呼叫。所有模式切換都是透過 `ESP3DNetwork::setMode()` 或 `ESP3DNetwork::setModeAsync()` 提出要求。`networkTask`（Core 0、`ESP3DXNetwork`）會透過 `ESP3DXNetwork::handle()` 每 10 ms 輪詢一次模組。

```mermaid
graph LR
    settings["ESP3DSettings\nesp3d_radio_mode"]
    network["ESP3DNetwork\n.setMode()"]
    wificlient["ESP3DWifiClient"]
    sta["STA 模式\n.connect()"]
    ap["AP 模式\n.startAP()"]
    noradio["無無線電\n.startNoRadioMode()"]

    settings -->|開機時| network
    network -->|WIFI_STA| wificlient
    network -->|WIFI_AP| wificlient
    network -->|NO_RADIO| noradio
    wificlient --> sta
    wificlient --> ap
```

`ESP3DXNetwork::handle()` 也會監控：
- `ESP3DWifiClient::hasLostIp()` — 在已設定時觸發 AP 回退
- `ESP3DWifiClient::needServicesRestart()` — 在自動重連期間重新取得 IP 後重新啟動網路服務

---

## ESP 指令整合

WiFi 設定透過由 `ESP3DCommands` 分派的 `[ESP...]` 指令系統對外提供。

| 指令 | 動作 |
|---------|--------|
| `ESP100` | 取得／設定 STA SSID |
| `ESP101` | 取得／設定 STA 密碼 |
| `ESP102` | 取得／設定 STA IP 模式（DHCP／靜態） |
| `ESP103` | 取得／設定 STA 靜態 IP |
| `ESP104` | 取得／設定 STA 靜態閘道 |
| `ESP105` | 取得／設定 STA 靜態子網路遮罩 |
| `ESP106` | 取得／設定 STA 靜態 DNS |
| `ESP107` | 取得／設定 AP SSID |
| `ESP108` | 取得／設定 AP 密碼 |
| `ESP111` | 取得目前本機 IP 位址 |
| `ESP410` | 掃描可用的 WiFi 網路（供 WiFi 掃描畫面使用） |

---

## 建置限制

```mermaid
graph TB
    subgraph Mutually_Exclusive["互斥 - 硬體限制，無 PSRAM"]
        WIFI["ESP3D_WIFI_FEATURE\n（WiFi 無線模組）"]
        BT["ESP3D_BT_SERIAL_FEATURE\n或 ESP3D_BT_BLE_FEATURE\n（藍牙無線模組）"]
    end

    WIFI -.->|無法共存| BT

    subgraph WiFi_Role["WiFi 傳輸角色"]
        WIFI --> REMOTE["預設建置\nSERIAL 或 USB CNC + WiFi 遠端\nWebUI + SSDP 開啟"]
        WIFI --> SOCKET["SOCKET_CLIENT_SERVICE 開啟\nWiFi CNC 透過 TCP\nWebUI + SSDP 關閉"]
    end

    SOCKET -.->|sanity_check.cmake 禁止| FORBIDDEN["SSDP_SERVICE\nWEBUI_SERVER\nWS_SERVER_SERVICE\nWS_CLIENT_SERVICE"]
```

**由 `cmake/sanity_check.cmake` 強制執行的關鍵規則：**

- `ESP3D_WIFI_FEATURE` 與任何藍牙功能為**互斥**——沒有 PSRAM 時，兩組無線通訊協定堆疊無法共存。
- 當 `SOCKET_CLIENT_SERVICE` 為 ON（WiFi 作為 CNC 傳輸）時，`SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE` 與 `WS_CLIENT_SERVICE` 為**禁止使用**。
- **預設的 `CMakeLists.txt`** 將 `SOCKET_CLIENT_SERVICE` 設為 OFF，WebUI 與 SSDP 設為 ON——WiFi 是遠端存取的傳輸方式，而 CNC 則透過序列或 USB 序列運作。

完整相容性矩陣請見 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2–§4。

---

## 記憶體考量

WiFi 堆疊是本平台上 DRAM 的最大消耗者。

| 組態 | 可用 heap（約略） |
|---------------|--------------------------|
| WiFi 啟用 | 約 75 KB |
| 藍牙模式 | 約 10 KB（WiFi 必須為 OFF） |
| WiFi + 重量級服務（高負載時） | 可能降至 1 KB 以下的連續區塊 |

為降低配置壓力所做的設計決策：

- `esp_wifi_init()` 在首次使用時**只呼叫一次**，驅動程式在軟體斷線循環之間**重複使用**。`esp_wifi_deinit()` 僅在完全離開 WiFi 模式時由 `deinit()` 呼叫。
- AP 與 STA 的 `esp_netif_t` 指標只建立一次並重複使用；只有 `_wifiApPtr` 會在 `stopAP()` 時被銷毀。`_wifiStaPtr` 則持續存在直到 `deinit()`。
- WiFi 設定會讀入**堆疊上配置**的固定大小字元緩衝區（最多 65 位元組），在熱路徑中絕不使用 heap 配置的 `std::string`。
- `WIFI_STORAGE_RAM` 会在 `esp_wifi_init()` 之後立即設定，以防止 WiFi 驅動程式將組態寫入快閃記憶體（減少寫入磨損與初始化延遲）。

碎片化分析請見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 中的小節 *Serial CNC + WiFi remote — fragmentation playbook*，其內容為混合工作負載下的碎片化情形。

---

## 總結

```mermaid
mindmap
  root((WiFi 模組))
    STA 模式
      connect
        FreeRTOS EventGroup
        45 秒上限逾時
        最多重試 10 次
        驗證失敗即停止重試
        靜態 IP 或 DHCP
      disconnect
        軟性停止，驅動程式仍存活
      deinit
        完整卸載驅動程式
      userDisconnect
        停用自動重連
    AP 模式
      startAP
        configMode 閘道器變體
        精簡模式會跳過服務
        由 DHCP 伺服器管理
      stopAP
        Netif 已銷毀，驅動程式保留
    狀態回報
      connection_status 可觀察值
      數值 U T C ? A
      server_status 由輸出端用戶端把守
    整合
      ESP3DNetwork 協調模式
      ESP3DNetworkServices 於連線時
      ESP3DValues UI 可觀察值
      ESP3DCommands ESP1xx
      ESP3DSettings 讀取 NVS
    建置限制
      WiFi 與 Bluetooth 互斥
      SOCKET_CLIENT 與 WebUI 互斥
      驅動程式可跨重連重複使用
      WIFI_STORAGE_RAM 一律設定
```
