---
title: "SSDP 服務"
---

# SSDP 服務

SSDP Service 模組為 ESP-IDF 提供了完整且獨立自主的 **Simple Service Discovery Protocol（SSDP）** 實作。SSDP 是 UPnP 通訊協定堆疊中的探索層。它讓吊掛控制器（pendant）能在區域網路上廣播自身，使上位端工具、瀏覽器與控制面板可以自動探索裝置的 HTTP 端點，而無需手動輸入 IP 位址。

本模組分為兩個層次：

- **`components/SSDP_IDF/`** — 可攜式、純 C 語言的 ESP-IDF 元件，使用 lwIP socket、FreeRTOS 任務與號誌（semaphore）實作 SSDP 線路協定（wire protocol）。
- **`main/modules/ssdp/esp3d_ssdp.h`**（`ESP3Dssdp`）— 輕量的 C++ 封裝層，將該元件整合至應用程式的服務生命週期，從 ESP3DSettings 讀取裝置身分，並透過 `ESP3DNetworkServices` 協調啟動流程。

> **建置限制：** 在 serial/USB CNC + WiFi 遠端組態中，`SSDP_SERVICE` 預設為啟用。它與 `SOCKET_CLIENT_SERVICE` **互斥** — 請參見 `cmake/sanity_check.cmake`。請勿同時啟用兩者。變更傳輸原則前，請先參考 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架構總覽

```mermaid
graph TD
    subgraph Application["應用層"]
        NS["ESP3DNetworkServices\n(esp3d_network_services.h)"]
        SSDP_CPP["ESP3Dssdp\n(esp3d_ssdp.h)"]
    end

    subgraph Component["SSDP_IDF 元件（C）"]
        API["公開 API\nssdp_init / ssdp_start / ssdp_stop\nget_ssdp_schema_str"]
        TASK["ssdp_running_task\n（FreeRTOS 任務）"]
        CFG["ssdp_task_config_t\n（內部執行期狀態）"]
        SOCK["IPv4 UDP 多播 Socket\n239.255.255.250:1900"]
        SEM["號誌\nssdp_send / ssdp_on_packet"]
    end

    subgraph Network["網路層"]
        NETIF["esp_netif（lwIP）\nWIFI_STA / WIFI_AP / ETH"]
    end

    subgraph Callers["外部呼叫者"]
        HTTP["HTTP Service\n(esp3d_http_service)"]
        BROWSER["UPnP Client\n(Browser / Host Tool)"]
    end

    NS -->|"deferred begin()"| SSDP_CPP
    SSDP_CPP -->|"ssdp_init() + ssdp_start()"| API
    API --> TASK
    API --> CFG
    TASK --> SOCK
    TASK --> SEM
    SOCK <-->|"UDP 多播"| NETIF
    NETIF <-.->|"M-SEARCH / NOTIFY"| BROWSER
    HTTP -->|"GET /description.xml"| BROWSER
    SSDP_CPP -->|"get_schema()"| HTTP
```

---

## 元件結構

```mermaid
graph LR
    subgraph Header["ssdp.h（公開介面）"]
        CONFIG["ssdp_config_t"]
        DEFAULT["SDDP_DEFAULT_CONFIG()"]
        FN1["ssdp_init()"]
        FN2["ssdp_start()"]
        FN3["ssdp_stop()"]
        FN4["get_ssdp_schema_str()"]
    end

    subgraph Impl["ssdp.c（實作）"]
        RTCFG["ssdp_task_config_t\n（內部執行期結構）"]
        RTASK["ssdp_running_task()"]
        ONPKT["onPacket()"]
        SEND["ssdp_send()"]
        UUID["ssdp_set_UUID()"]
        IP["ssdp_get_LocalIP()"]
    end

    FN1 --> SEM_INIT["建立二值號誌"]
    FN2 --> RTCFG
    FN2 --> RTASK
    FN3 --> BYEBYE["傳送 BYEBYE\n+ 釋放所有堆積記憶體"]
    FN4 --> SCHEMA_BUILD["依需求建置 XML\n透過 sprintf 寫入 calloc 緩衝區"]

    RTASK --> ONPKT
    RTASK --> SEND
    ONPKT --> SEND
    FN2 --> UUID
    UUID --> IP
```

---

## 雙層設計

| 層級 | 檔案 | 語言 | 角色 |
|---|---|---|---|
| **應用層封裝** | `main/modules/ssdp/esp3d_ssdp.h` | C++ | 讀取設定、與 `ESP3DNetworkServices` 整合、管理延遲啟動 |
| **協定元件** | `components/SSDP_IDF/ssdp.c/.h` | C | 實作 SSDP 線上協定，擁有 FreeRTOS 任務與 socket |

封裝層在韌體啟動時呼叫一次 `ssdp_init()`，並在網路就緒時呼叫 `ssdp_start()`，同時傳入已填妥的 `ssdp_config_t`。從封裝層的角度來看，此元件是無狀態的——所有執行期狀態都存放在內部的 `ssdp_task_config_t` heap 配置中，而該配置會由 `ssdp_stop()` 完全釋放。

---

## 設定參考 — `ssdp_config_t`

定義於 `components/SSDP_IDF/include/ssdp.h`。所有字串欄位在 `ssdp_start()` 期間都會被**複製**到內部的 heap 緩衝區，因此呼叫者持有的字串可以在呼叫返回後立即釋放。

### 任務參數

| 欄位 | 類型 | 預設值 | 說明 |
|---|---|---|---|
| `task_priority` | `unsigned` | `tskIDLE_PRIORITY + 5` | FreeRTOS 任務優先權 |
| `stack_size` | `size_t` | `4096` | SSDP 任務的堆疊大小（位元組） |
| `core_id` | `BaseType_t` | `tskNO_AFFINITY` | CPU 核心親和性（`0`、`1` 或 `tskNO_AFFINITY`） |

### 協定參數

| 欄位 | 類型 | 預設值 | 說明 |
|---|---|---|---|
| `ttl` | `uint8_t` | `2` | UDP 多重icast TTL（跳數） |
| `port` | `uint16_t` | `80` | SSDP LOCATION 標頭中公告的 HTTP 連接埠 |
| `interval` | `uint32_t` | `1200` | 週期性 NOTIFY 間隔（秒） |
| `mx_max_delay` | `uint16_t` | `10000` | MX 回應的最大延遲（毫秒） |

### 裝置識別

| 欄位 | 類型 | 最大長度 | 說明 |
|---|---|---|---|
| `uuid_root` | `const char*` | 27 個字元 | 由 MAC 位址推導 UUID 所用的根前綴（長度必須與 `SSDP_UUID_ROOT` 完全相符） |
| `uuid` | `const char*` | 36 個字元 | 完整 UUID 的覆寫值；若有設定，則忽略 `uuid_root` |
| `device_type` | `const char*` | 64 個字元 | UPnP 裝置類型（例如 `"Basic"`） |
| `friendly_name` | `const char*` | 64 個字元 | 在探索結果中顯示的可讀裝置名稱 |
| `serial_number` | `const char*` | 32 個字元 | 裝置序號 |

### URL

| 欄位 | 類型 | 最大長度 | 說明 |
|---|---|---|---|
| `schema_url` | `const char*` | 64 個字元 | UPnP XML schema 的路徑（例如 `"description.xml"`） |
| `presentation_url` | `const char*` | 128 個字元 | 瀏覽器進位頁面 URL |
| `manufacturer_url` | `const char*` | 128 個字元 | 製造商網站 |
| `model_url` | `const char*` | 128 個字元 | 型號資訊 URL |

### 裝置詳細資訊

| 欄位 | 類型 | 最大長度 | 說明 |
|---|---|---|---|
| `manufacturer_name` | `const char*` | 64 個字元 | 製造商顯示名稱 |
| `model_name` | `const char*` | 64 個字元 | 型號名稱 |
| `model_number` | `const char*` | 32 個字元 | 型號／韌體版本 |
| `model_description` | `const char*` | 64 個字元 | 簡短裝置說明 |
| `server_name` | `const char*` | 64 個字元 | SERVER 標頭字串（例如 `"SSDPServer/1.0"`） |
| `services_description` | `const char*` | 256 個字元 | 原始 XML `<serviceList>` 內容 |
| `icons_description` | `const char*` | 256 個字元 | 原始 XML `<iconList>` 內容 |

**預設設定巨集：**

```c
ssdp_config_t cfg = SDDP_DEFAULT_CONFIG();
// Override as needed:
cfg.port          = 80;
cfg.friendly_name = "Pibot Pendant";
cfg.model_name    = "PibotCNC";
ssdp_start(&cfg);
```

---

## 生命週期與程序流程

```mermaid
sequenceDiagram
    participant NET as ESP3DNetworkServices
    participant CPP as ESP3Dssdp
    participant API as ssdp_init / ssdp_start / ssdp_stop
    participant TASK as ssdp_running_task
    participant SOCK as 多點傳播 Socket

    NET->>CPP: begin() 延後至網路就緒後執行
    CPP->>API: ssdp_init()
    note over API: 建立兩個二元號誌燈：\nssdp_send + ssdp_on_packet
    API-->>CPP: ESP_OK
    CPP->>API: ssdp_start(&config)
    note over API: 配置 ssdp_task_config_t\n複製所有字串欄位\n由 MAC 產生 UUID
    API->>TASK: xTaskCreatePinnedToCore()
    TASK->>SOCK: create_multicast_ipv4_socket()\nbind(:1900), IP_ADD_MEMBERSHIP
    note over TASK: select() 迴圈，逾時 2 秒

    loop 每隔 interval 秒執行一次
        TASK->>SOCK: ssdp_send(NOTIFY)
        SOCK-->>TASK: 已將 SSDP NOTIFY 傳送至 239.255.255.250:1900
    end

    note over NET: 網路關閉時
    NET->>CPP: end()
    CPP->>API: ssdp_stop()
    API->>SOCK: ssdp_send(BYEBYE)
    API->>TASK: ssdp_running = false
    note over TASK: 迴圈結束 -> vTaskDelete(NULL)
    API->>SOCK: shutdown + 關閉 socket
    note over API: 釋放 ssdp_task_config_t\n及所有字串緩衝區
```

---

## 內部任務架構

> a14：socket 重試延遲為 `vTaskDelay(pdMS_TO_TICKS(10))`（一個 tick）。先前的 `vTaskDelay(5 / portTICK_PERIOD_MS)` 在 `FREERTOS_HZ=100` 時只有 0 個 tick，等於純粹的 yield，因此重試迴圈會一直處於忙碌狀態。

`ssdp_running_task` 是這個元件的核心。它以 2 秒逾時執行**基於 select 的 socket 迴圈**，同時處理傳入的探索封包與對外發送的週期性通知。若 socket 失敗（例如網路中斷），迴圈會將其關閉，並從頭重新建立 socket。

```mermaid
flowchart TD
    START([ssdp_running_task 啟動])
    CREATE["create_multicast_ipv4_socket()\nPF_INET / SOCK_DGRAM\nbind :1900\nIP_MULTICAST_TTL\nIP_ADD_MEMBERSHIP"]
    FAIL_CHECK{socket < 0？}
    DELAY5[vTaskDelay 10 ms]
    SELECT["select()\n2 s 逾時"]
    RECV_CHECK{資料已就緒？}
    RECV["recvfrom()\n緩衝區最多 1401 位元組"]
    ONPKT["onPacket()\n狀態機解析＋回覆"]
    NOTIFY_CHECK{"notify_time\n已過期？"}
    SEND_NOTIFY["ssdp_send(NOTIFY)\n傳送至多重播群組"]
    ERR_CHECK{select 錯誤？}
    RESTART["shutdown + close socket\n重新啟動外層迴圈"]
    STOP_CHECK{ssdp_running\n== false?}
    DELETE([vTaskDelete NULL])

    START --> CREATE
    CREATE --> FAIL_CHECK
    FAIL_CHECK -->|是| DELAY5 --> CREATE
    FAIL_CHECK -->|否| SELECT
    SELECT --> RECV_CHECK
    RECV_CHECK -->|是| RECV --> ONPKT --> NOTIFY_CHECK
    RECV_CHECK -->|否| NOTIFY_CHECK
    NOTIFY_CHECK -->|是| SEND_NOTIFY --> ERR_CHECK
    NOTIFY_CHECK -->|否| ERR_CHECK
    ERR_CHECK -->|錯誤| RESTART --> STOP_CHECK
    ERR_CHECK -->|成功| SELECT
    STOP_CHECK -->|true| DELETE
    STOP_CHECK -->|false| CREATE
```

### 號誌保護

兩個二元號誌（semaphore）可防止併傳送的發送作業或併行的封包處理：

| 號誌 | 保護對象 | 持有期間 |
|---|---|---|
| `ssdp_send_xSemaphore` | `ssdp_send()` | 整個資料標（datagram）建構 + `sendto()` |
| `ssdp_on_packet_xSemaphore` | `onPacket()` | 完整的 M-SEARCH 解析 + 回應派送 |

兩者均以 10 個 tick 的逾時時間來取得。若無法取得，會記錄為錯誤，並在該週期內默默跳過該作業。

---

## SSDP 訊息流程

### M-SEARCH 探索（傳入）

當 UPnP 用戶端將 M-SEARCH 資料標傳送至 `239.255.255.250:1900` 時，`onPacket()` 會使用逐字元的狀態機（`METHOD -> URI -> PROTO -> KEY -> VALUE`）加以解析，並派送一則單播（unicast）的 HTTP/1.1 回應給提問的主機。

```mermaid
sequenceDiagram
    participant CLIENT as UPnP 用戶端
    participant SOCK as 多播 Socket :1900
    participant PARSER as onPacket() 狀態機
    participant SEND as ssdp_send()

    CLIENT->>SOCK: M-SEARCH * HTTP/1.1\nHOST: 239.255.255.250:1900\nMAN: "ssdp:discover"\nST: ssdp:all\nMX: 3

    SOCK->>PARSER: 原始資料包＋遠端位址/連接埠

    alt ST = "ssdp:all" 或 "upnp:rootdevice"
        PARSER->>PARSER: stmatch=true, usn_suffix="::upnp:rootdevice"
    else ST 符合已設定的 device_type
        PARSER->>PARSER: stmatch=true, usn_suffix="::<device_type>"
    else 無符合
        PARSER->>PARSER: state=ABORT,丟棄封包
    end

    PARSER->>SEND: ssdp_send(sock, NONE, remote_addr, remote_port)
    SEND->>CLIENT: HTTP/1.1 200 OK\nEXT:\nCACHE-CONTROL: max-age=1200\nSERVER: <server_name> UPNP/1.1 <model>/<version>\nUSN: uuid:<uuid>::upnp:rootdevice\nST: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### 定期 NOTIFY（輸出）

每隔 `interval` 秒，此任務便會主動向 SSDP 多點傳播群組傳送一則未經請求的 `ssdp:alive` 通告，讓子網路上的所有 UPnP 用戶端無需輪詢即可更新其裝置清單。

```mermaid
sequenceDiagram
    participant TASK as ssdp_running_task
    participant SEND as ssdp_send(NOTIFY)
    participant MCAST as 239.255.255.250:1900

    note over TASK: notify_time 已過期（已超過間隔秒數）
    TASK->>SEND: ssdp_send(sock, NOTIFY, 0, 0)
    note over SEND: 設定 respond_type = 'upnp:rootdevice'\nusn_suffix = '::upnp:rootdevice'
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:alive\nCACHE-CONTROL: max-age=1200\nSERVER: ...\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice\nLOCATION: http://<ip>:<port>/description.xml
```

### BYEBYE（關機）

在 `ssdp_stop()` 期間傳送一次，用於在 socket 關閉之前通知網路該裝置即將移除。這讓 UPnP 用戶端可以立即將裝置從其清單中移除，而不必等待快取過期。

```mermaid
sequenceDiagram
    participant APP as ssdp_stop()
    participant SEND as ssdp_send(BYEBYE)
    participant MCAST as 239.255.255.250:1900

    APP->>SEND: ssdp_send(sock, BYEBYE, 0, 0)
    SEND->>MCAST: NOTIFY * HTTP/1.1\nHOST: 239.255.255.250:1900\nNTS: ssdp:byebye\nUSN: uuid:<uuid>::upnp:rootdevice\nNT: upnp:rootdevice
    APP->>APP: ssdp_running = false\nvTaskDelay(100 ms)\n釋放所有緩衝區
```

---

## UUID 產生

裝置的 UUID 是由 ESP32 的熔絲（fuse）MAC 位址以決定性方式推導而來。`ssdp_set_UUID()` 會透過 `esp_efuse_mac_get_default()` 讀取 MAC 位址，並將其中較低的三個位元組（索引 2、1、0）以十六進位數字附加到可設定的根前置碼之後。

```
Default root:  "38323636-4558-4dda-9188-cda0e6"
MAC bytes 2-0:  XX  YY  ZZ
Result UUID:   "38323636-4558-4dda-9188-cda0e6XXYYZZ"
```

這可確保每台實體裝置都具備獨一無二且穩定的 UUID，而無需使用 NVS 儲存空間。UUID 選取優先順序：

1. 已設定 `configuration->uuid`（恰好 36 個字元）——原樣直接使用。
2. 已設定 `configuration->uuid_root`（恰好 27 個字元）——與 MAC 後綴結合成。
3. 兩者皆未設定——使用 `SSDP_UUID_ROOT` 預設前置字元 + MAC 後綴。

---

## UPnP XML 結構描述

`get_ssdp_schema_str()` 會動態建立 UPnP 裝置描述 XML，供 HTTP 用戶端從 LOCATION URL 擷取（通常為 `GET /description.xml`）。該 XML 遵循 UPnP 1.1 裝置結構描述：

```xml
<?xml version="1.0"?>
<root xmlns="urn:schemas-upnp-org:device-1-0">
  <specVersion><major>1</major><minor>0</minor></specVersion>
  <URLBase>http://<ip>:<port>/</URLBase>
  <device>
    <deviceType>urn:schemas-upnp-org:device:<device_type>:1</deviceType>
    <friendlyName>...</friendlyName>
    <presentationURL>...</presentationURL>
    <serialNumber>...</serialNumber>
    <modelName>...</modelName>
    <modelDescription>...</modelDescription>
    <modelNumber>...</modelNumber>
    <modelURL>...</modelURL>
    <manufacturer>...</manufacturer>
    <manufacturerURL>...</manufacturerURL>
    <UDN>uuid:...</UDN>
    <serviceList>...</serviceList>
    <iconList>...</iconList>
  </device>
</root>
```

> **記憶體注意事項：** schema 緩衝區會在每次呼叫時重新配置，並會先釋放先前配置的記憶體。呼叫者**不可**釋放所傳回的指標，也不得跨呼叫快取它。在記憶體不足的狀態下，呼叫前請先確認可用的堆積空間。

---

## 與網路服務的整合

`ESP3DNetworkServices` 擁有所有的探索服務（mDNS 與 SSDP），並管理其延遲啟動。兩者會在 `begin()` 時被標記為待處理，只有在網路介面確認就緒後才會實際啟動。

```mermaid
flowchart LR
    subgraph begin["ESP3DNetworkServices::begin()"]
        MDNS_D["_mdns_defer_pending = true"]
        SSDP_D["_ssdp_defer_pending = true"]
    end

    subgraph handle["ESP3DNetworkServices::handle()\n由 networkTask 呼叫"]
        MDNS_CHECK{"mDNS 期限\n已到？"}
        SSDP_CHECK{"SSDP 期限\n已到？"}
        MDNS_START["ESP3DmDNS::begin()"]
        SSDP_START["ESP3Dssdp::begin()\nssdp_init() + ssdp_start()"]
    end

    MDNS_D --> MDNS_CHECK
    SSDP_D --> SSDP_CHECK
    MDNS_CHECK -->|是| MDNS_START
    SSDP_CHECK -->|是| SSDP_START
```

See [mdns.md](mdns.md) for the companion mDNS service that runs alongside SSDP. For the full network lifecycle, see [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

---

## 建置限制

| 條件 | SSDP 狀態 | 備註 |
|---|---|---|
| `SOCKET_CLIENT_SERVICE=OFF`（預設） | **啟用** | Serial/USB CNC + WiFi 遠端設定 |
| `SOCKET_CLIENT_SERVICE=ON` | **禁止** | `sanity_check.cmake` 會硬性封鎖此組合 |
| Bluetooth 模式作用中 | **不適用** | WiFi stack 不存在；SSDP 不會編譯或啟動 |

當 `SOCKET_CLIENT_SERVICE` 為 ON 時，WiFi stack 已完全投入 TCP CNC 連線。在同一個介面上執行 SSDP multicast 會增加碎片化的風險，並可能導致 lwIP stack 出現 `EAGAIN` 錯誤。See [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) for the fragmentation playbook and [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) for the full feature compatibility matrix.

---

## 記憶體考量

SSDP 元件在 `ssdp_start()` 期間會執行多次 `calloc()` 配置——`ssdp_config_t` 中的每個字串欄位各一次，外加一個 1401 位元組的 UDP 接收緩衝區。這些全都會由 `ssdp_stop()` 釋放。

| 配置項目 | 大約大小 |
|---|---|
| `ssdp_task_config_t` 結構 | 約 200 位元組 |
| UDP datagram 接收緩衝區 | 1401 位元組 |
| UUID 緩衝區 | 37 位元組 |
| 所有字串欄位合計（典型值） | 約 600 位元組 |
| FreeRTOS 任務堆疊 | 4096 位元組（可透過 `stack_size` 設定） |
| Schema 緩衝區（按需、每次呼叫） | 約 500–800 位元組 |
| 每次 send 的 datagram 緩衝區 | 動態；在 `sendto()` 之後立即釋放 |

**關鍵規則：**

- 若 `ssdp_start()` 內部有任何配置失敗，`err_start` 會變成 `ESP_ERR_NO_MEM` 且函式會返回——但 **部分已完成的配置不會由 `ssdp_start()` 本身釋放**。在 `ssdp_start()` 失敗時務必呼叫 `ssdp_stop()`，以釋放部分的狀態。
- Schema 緩衝區在每次呼叫 `get_ssdp_schema_str()` 時都會被釋放並重新配置。不要跨呼叫快取所返回的指標。

---

## API 摘要

### 底層 C API（`components/SSDP_IDF/`）

| 函式 | 回傳值 | 說明 |
|---|---|---|
| `ssdp_init()` | `esp_err_t` | 建立兩個二元號誌（semaphore）。在 `ssdp_start()` 之前呼叫一次。配置失敗時回傳 `ESP_ERR_NO_MEM`。 |
| `ssdp_start(config)` | `esp_err_t` | 驗證並複製所有設定欄位、配置執行期狀態、產生 FreeRTOS 任務。若已在執行中或尚未初始化，則回傳 `ESP_ERR_INVALID_STATE`。 |
| `ssdp_stop()` | `esp_err_t` | 發送 BYEBYE、通知任務迴圈結束、關閉 socket、釋放所有已配置的記憶體。在 `ssdp_start()` 部分失敗後呼叫是安全的。 |
| `get_ssdp_schema_str()` | `const char*` | 回傳動態建置的 UPnP XML 描述。若 SSDP 尚未啟動或配置失敗則回傳 `NULL`。呼叫者不可釋放此指標。 |

### 應用層 C++ 包裝（`ESP3Dssdp`）

| 方法 | 說明 |
|---|---|
| `begin()` | 使用來自 ESP3DSettings 的設定呼叫 `ssdp_init()` + `ssdp_start()` |
| `handle()` | 無動作（no-op）——協定完全由內部的 FreeRTOS 任務驅動 |
| `end()` | 呼叫 `ssdp_stop()` |
| `get_schema()` | 委派給 `get_ssdp_schema_str()` |
| `started()` | 回傳 `_started` 旗標 |

---

## 相關文件

| 文件 | 關係 |
|---|---|
| [mdns.md](mdns.md) | 由 `ESP3DNetworkServices` 與 SSDP 一同管理的 peer discovery 服務 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 控制 SSDP 啟動時機的網路生命週期 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能相容性矩陣；WiFi/CNC 使用模式與網路「ticket」設計 |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 硬體／連線／服務 × SKU 矩陣 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap 碎片化處理手冊；Serial CNC + WiFi 遠端的碎片化章節 |
