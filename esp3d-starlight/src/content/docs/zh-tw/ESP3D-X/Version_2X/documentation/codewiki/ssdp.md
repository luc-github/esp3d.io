---
title: "SSDP 服務 — ESP3D-X 參考"
---

# SSDP 服務 — ESP3D-X 參考

建置守衛：`ESP3D_SSDP_FEATURE`  
CMake 選項：`SSDP_SERVICE`（預設 **ON**）  
全域實體：`esp3d_ssdp_service`

---

## 總覽

SSDP（Simple Service Discovery Protocol，簡易服務探索通訊協定）模組採用基於 UPnP 的 SSDP 標準，透過 UDP 多點傳播來廣播裝置在區域網路上的存在。它讓 Windows 網路資料夾（Network Explorer）、支援 UPnP 的用戶端，以及任何監聽 SSDP 多點傳播位址（`239.255.255.250:1900`）的工具，都能自動探索到本裝置。

本模組是 `SSDP_IDF` 元件（FreeRTOS 原生、相容 IDF 的 SSDP 程式庫）之上的一層薄封裝。`ESP3Dssdp` 會依據 NVS 設定與韌體識別巨集來設定該程式庫，再將 UDP 多點傳播迴圈委派給獨立自主的 `SSDP_IDF` FreeRTOS 任務。應用程式不需要進行輪詢：`handle()` 什麼也不做（no-op）。

SSDP 是第二個網路公告服務，與 [mDNS](mdns.md) 相輔相成。當兩者都啟用時，SSDP 會在 mDNS 完成初始化**之後**才啟動，並可設定錯開延遲，以分散 RAM 配置的高峰。

---

## 架構

```mermaid
graph TD
    subgraph Network_Services["ESP3DNetworkServices (WiFi STA/AP)"]
        NS[ESP3DNetworkServices]
        MDNS[ESP3DmDNS]
        SSDP["ESP3Dssdp\nesp3d_ssdp_service"]
    end

    subgraph SSDP_IDF["SSDP_IDF 元件（C 程式庫）"]
        SI["ssdp_init / ssdp_start / ssdp_stop"]
        ST["ssdp_running_task\n（FreeRTOS 任務）"]
        SC[get_ssdp_schema_str]
    end

    subgraph Config_Sources["設定來源"]
        NVS["ESP3DSettings\n（NVS - http_port、hostname）"]
        EFUSE["esp3d_hal::getEfuseMac()"]
        MACROS["自訂巨集\ncustomizations/ssdp/customizations.h"]
    end

    HTTP["esp3dHttpService\n（/description.xml 處理常式）"]

    NS -->|"延遲的 begin()"| SSDP
    MDNS -->|"完成時觸發 SSDP 延遲"| NS
    SSDP -->|ssdp_init + ssdp_start| SI
    SI -->|xTaskCreate| ST
    SSDP -->|get_schema| SC
    SC -->|"XML 字串"| HTTP
    NVS -->|"port, friendly_name"| SSDP
    EFUSE -->|serial_number| SSDP
    MACROS -->|"model / manufacturer 欄位"| SSDP
    ST -->|"UDP 多點傳播\n239.255.255.250:1900"| NET(("網路\nUDP 多點傳播"))
```

---

## 元件層級

| 層級 | 檔案 | 語言 | 角色 |
|---|---|---|---|
| 應用程式包裝層 | `main/modules/ssdp/esp3d_ssdp.h` / `.cpp` | C++ | 生命週期管理、設定組裝 |
| 通訊協定函式庫 | `components/SSDP_IDF/ssdp.c` / `include/ssdp.h` | C | UDP 多重播送、NOTIFY、M-SEARCH 回應 |
| 自訂化 | `customizations/ssdp/customizations.h` | C（巨集） | 開發板／產品識別覆寫 |
| 網路協調 | `main/modules/network/esp3d_network_services.cpp` | C++ | 延遲啟動與關閉順序安排 |

---

## 啟動流程

SSDP 一律以**延遲**方式啟動，以避免與初始化較早的其他服務（HTTP、驗證、mDNS）發生 RAM 配置上的競爭。

```mermaid
sequenceDiagram
    participant NS   as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant SSDP as ESP3Dssdp
    participant LIB  as "SSDP_IDF (ssdp.c)"
    participant TASK as ssdp_running_task

    NS->>NS: begin()
    NS->>NS: 開始驗證、HTTP、通知...

    alt 已啟用 mDNS（ESP3D_MDNS_FEATURE）
        NS->>NS: 排程 mDNS 延遲啟動
        Note over NS: handle() 於<br/>ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS 之後觸發
        NS->>MDNS: begin()
        MDNS-->>NS: 已成功啟動
        NS->>NS: 排程 SSDP：<br/>+ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
    else mDNS 已停用
        NS->>NS: 排程 SSDP：<br/>+ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS
    end

    Note over NS: 期限到達時觸發 handle()
    NS->>SSDP: begin()
    SSDP->>LIB: ssdp_init()
    SSDP->>SSDP: 建立 ssdp_config_t<br/>（NVS + 巨集 + eFuse MAC）
    SSDP->>LIB: ssdp_start(&config)
    LIB->>TASK: xTaskCreate(ssdp_running_task)
    TASK-->>NET: 加入 239.255.255.250 多點傳播群組
    TASK-->>NET: 傳送初始 NOTIFY
    SSDP-->>NS: _started = true

    loop 每隔一個間隔（預設 1200 秒）
        TASK-->>NET: NOTIFY（週期性重新公告）
    end

    NET-->>TASK: 收到 M-SEARCH
    TASK-->>NET: HTTP/1.1 200 OK（單播回覆）
```

---

## SSDP_IDF 任務行為

`ssdp_running_task` 在 SSDP 服務的整個生命週期內，都以獨立的 FreeRTOS 任務執行。它会：

1. 建立 UDP 群播 socket，並加入 SSDP 群播群組（`239.255.255.250:1900`）。
2. 進入具 2 秒逾時的 `select()` 迴圈。
3. 收到資料包時，呼叫 `onPacket()`：
   - 解析 `M-SEARCH` 請求（用戶端發出的裝置探索）。
   - 以單播的 `HTTP/1.1 200 OK` 回應回覆，內含 UPnP 裝置說明欄位。
   - 遵守 `MX` 標頭，套用不超過 `mx_max_delay`（預設 10 000 ms）的隨機延遲。
4. 每 `interval` 秒（預設 1 200 s = 20 分鐘）週期性傳送 `NOTIFY` 資料包，讓裝置在用戶端快取中保持可見。
5. 發生 socket 錯誤時，自動關閉並重新開啟 socket（自我修復迴圈）。

---

## 設定欄位

`ssdp_config_t` 結構直接對應 UPnP 裝置說明欄位。`SDDP_DEFAULT_CONFIG()` 會設定安全的預設值；`ESP3Dssdp::begin()` 則會覆寫以下欄位。

### 由 `begin()` 在執行階段覆寫的欄位

| 欄位 | 來源 | 範例 |
|---|---|---|
| `friendly_name` | `esp3dWifiClient.getHostName()`（NVS 主機名稱） | `"pendant-001"` |
| `serial_number` | `esp3d_hal::getEfuseMac()` 轉為十進位字串 | `"3927502938"` |
| `port` | NVS 設定 `esp3d_http_port` | `80` |
| `model_name` | `ESP3D_MODEL_NAME` 巨集 **或** `TFT_TARGET` | `"pibot_pendant_v1_0"` |
| `model_number` | `ESP3D_MODEL_NUMBER` 巨集 **或** `ESP3D_X_VERSION` | `"2.0.0.a14"` |
| `model_url` | `ESP3D_MODEL_URL` 巨集 **或** `ESP3D_X_FW_URL` | GitHub 韌體 URL |
| `model_description` | `ESP3D_MODEL_DESCRIPTION` 巨集（選填） | `"ESP32 CNC Pendant"` |
| `manufacturer_name` | `ESP3D_MANUFACTURER_NAME` 巨集 | `"Espressif Systems"` |
| `manufacturer_url` | `ESP3D_MANUFACTURER_URL` 巨集 | `"https://www.espressif.com"` |
| `device_type` | 寫死為 `"rootdevice"` | `"rootdevice"` |

### 維持預設值的欄位

| 欄位 | 預設值 | 備註 |
|---|---|---|
| `task_priority` | `tskIDLE_PRIORITY + 5` | FreeRTOS 任務優先權 |
| `stack_size` | `4096` bytes | 任務堆疊大小 |
| `core_id` | `tskNO_AFFINITY` | 在 Core 0 與 Core 1 之間浮動 |
| `ttl` | `2` | 群播封包的 IP TTL |
| `interval` | `1200` s | NOTIFY 重新通告間隔 |
| `mx_max_delay` | `10000` ms | M-SEARCH 回應的最大隨機延遲 |
| `schema_url` | `"description.xml"` | 由 HTTP 服務提供的 URL 路徑 |
| `presentation_url` | `"/"` | 裝置 UI URL |
| `server_name` | `"SSDPServer/1.0"` | HTTP Server 標頭值 |
| `uuid_root` / `uuid` | `NULL` | 由 SSDP_IDF 依 MAC 自動產生 |
| `services_description` | `NULL` | UPnP 服務清單（未使用） |
| `icons_description` | `NULL` | UPnP 圖示清單（未使用） |

---

## 自訂裝置身分

在 `customizations/ssdp/customizations.h` 中覆寫巨集，即可變更裝置向探索用戶端自我識別的方式。所有巨集皆為選填；未定義時會使用其備援值。

```c
// #define ESP3D_MODEL_NAME        "My CNC Pendant"       // fallback: TFT_TARGET
// #define ESP3D_MODEL_NUMBER      "v2.0"                 // fallback: ESP3D_X_VERSION
// #define ESP3D_MODEL_URL         "https://example.com"  // fallback: ESP3D_X_FW_URL
// #define ESP3D_MODEL_DESCRIPTION "ESP32 Pendant"        // optional, Windows ignores it

#define ESP3D_MANUFACTURER_NAME  "Espressif Systems"   // already set in default customizations
#define ESP3D_MANUFACTURER_URL   "https://www.espressif.com"
```

Board-specific overrides (e.g. for `pibot_pendant_v1_0`) are placed in that board's own `customizations/ssdp/customizations.h`.

---

## 結構描述 XML

SSDP_IDF 函式庫會在執行 `ssdp_start()` 時，依據 `ssdp_config_t` 的欄位建立 XML 裝置描述字串（UPnP 結構描述）。`ESP3Dssdp::get_schema()` 會提供這個字串，讓 HTTP 服務能在探索用戶端要求 SSDP 回應中 `LOCATION` 標頭所帶的 URL 時，於 `/description.xml` 提供該內容。

```
ESP3Dssdp::get_schema()
  └── get_ssdp_schema_str()        ← C function from SSDP_IDF
        └── returns pre-built XML string stored in task config buffer
```

URL 路徑（`"description.xml"`）會透過 `schema_url` 設定欄位嵌入 SSDP 回應中，並與 `esp3dHttpService` 中註冊的處理常式相符。

---

## 建置整合

### CMake 選項

定義於 `CMakeLists.txt`：

```cmake
OPTION(SSDP_SERVICE "SSDP service" ON)
```

### 編譯巨集定義

當 `WIFI_SERVICE` 與 `SSDP_SERVICE` 皆為 ON 時，由 `cmake/features.cmake` 設定：

```cmake
if(WIFI_SERVICE)
    if(SSDP_SERVICE)
        add_compile_options(-DESP3D_SSDP_FEATURE=1)
    endif()
endif()
```

SSDP 需要 WiFi 存在——此巨集定義巢狀於 `WIFI_SERVICE` 區塊內,當 WiFi 被停用時**不會**被設定。

### 與 `SOCKET_CLIENT_SERVICE` 的互斥

`cmake/sanity_check.cmake` 會強制產生建置錯誤,若兩者同時啟用:

```cmake
if(WIFI_SERVICE AND SOCKET_CLIENT_SERVICE)
    if(SSDP_SERVICE)
        message(FATAL_ERROR "SSDP_SERVICE cannot be enabled with SOCKET_CLIENT_SERVICE. ...")
    endif()
endif()
```

**理由：**當 `SOCKET_CLIENT_SERVICE` 為 ON 時，WiFi STA 會專門保留給與 CNC 控制器（FluidNC / grblHAL over TCP）的对外 TCP 連線使用。若同時執行 SSDP 多點廣播，會造成 lwIP 堆疊競爭，並提高最小可用堆積（minimum-free-heap）的風險。完整分析請參見 [Network_&_Web_Services.md](Network_and_Web_Services.md) 與功能資源矩陣（`docs/features/feature_resource_matrix.md`）§2.1。

### 預設建置設定檔

| 設定檔 | `SOCKET_CLIENT_SERVICE` | `SSDP_SERVICE` |
|---|---|---|
| Serial/USB CNC + WiFi 遠端（**預設**） | OFF | **ON** |
| WiFi TCP CNC（socket client） | ON | OFF（被健全性檢查封鎖） |

---

## 資料流程 — 探索順序

```mermaid
sequenceDiagram
    participant Client as "UPnP 用戶端\n（例如 Windows Explorer）"
    participant MCAST  as "239.255.255.250:1900\n（多點傳播）"
    participant TASK   as ssdp_running_task
    participant HTTP   as esp3dHttpService

    Client->>MCAST: "M-SEARCH * HTTP/1.1\nST: ssdp:all  MX: 3"

    TASK->>TASK: 在多點傳播通訊端上接收 M-SEARCH
    TASK->>TASK: "隨機延遲（0..MX 秒，上限 mx_max_delay）"
    TASK-->>Client: "HTTP/1.1 200 OK（單點傳播）\nUSN / ST / LOCATION: http://device-ip/description.xml"

    Client->>HTTP: "GET /description.xml HTTP/1.1"
    HTTP-->>Client: "200 OK\n（來自 get_ssdp_schema_str() 的 UPnP XML）"

    Note over TASK: 'Every interval (1200 s default):'
    TASK->>MCAST: "NOTIFY * HTTP/1.1 ssdp:alive（多點傳播）"
```

---

## 與網路服務整合

`esp3d_ssdp_service` 由 `ESP3DNetworkServices` 擁有並驅動。`esp3d_network_services.cpp` 中相关的控制流程如下：

```
ESP3DNetworkServices::begin()
  ├─ ESP3D_MDNS_FEATURE ON  → defers mDNS; after mDNS done, defers SSDP by ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS
  └─ ESP3D_MDNS_FEATURE OFF → defers SSDP by ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS

ESP3DNetworkServices::handle()   ← called every 10 ms from networkTask
  └─ _ssdp_defer_pending && millis() >= deadline → esp3d_ssdp_service.begin()

ESP3DNetworkServices::end()
  └─ _ssdp_defer_pending = false        ← cancels any pending deferred start
     esp3d_ssdp_service.end()           ← stops running service if started
```

defer 機制可避免 RAM 配置出現峰值。Auth、HTTP、mDNS 與 SSDP 各自會配置任務堆疊與堆積緩衝區。錯開它們的啟動時間，可讓配置器在碎片化程度較低的堆積上處理每個請求。一般性的碎片化模型請參見 `docs/guides/esp32_memory_constraints.md`。

---

## `ESP3Dssdp` 類別 API

宣告於 `main/modules/ssdp/esp3d_ssdp.h`。

| 方法 | 說明 |
|---|---|
| `bool begin()` | 初始化 SSDP_IDF、組裝 `ssdp_config_t`，並啟動多重icast 任務。成功時回傳 `true`。若已啟動，會先呼叫 `end()`。 |
| `void handle()` | **無動作（No-op）。** SSDP_IDF 任務為獨立自主；不需要應用程式層級的輪詢。 |
| `void end()` | 呼叫 `ssdp_stop()`，並將 `_started = false`。由解構子與 `ESP3DNetworkServices::end()` 呼叫。 |
| `const char* get_schema()` | 回傳由 SSDP_IDF 產生、已預先建置的 UPnP XML schema 字串。HTTP 服務會用它來回應 `GET /description.xml`。 |
| `bool started()` | 回傳 `_started`。行內存取子。 |

---

## 相關文件

| 文件 | 相關性 |
|---|---|
| [mdns.md](mdns.md) | 並行的探索服務；當兩者皆啟用時，SSDP 會在 mDNS 之後啟動 |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) | 上層模組總覽；網路服務的協調管理 |
| [network.md](network.md) | `ESP3DNetwork` — SSDP 啟動前必須先就緒的 WiFi 生命週期 |
| [wifi.md](wifi.md) | WiFi STA/AP 驅動層；提供 SSDP 所使用的網路介面 |

---

## 檔案

| 檔案 | 角色 |
|---|---|
| `main/modules/ssdp/esp3d_ssdp.h` | `ESP3Dssdp` 類別宣告；全域的 `esp3d_ssdp_service` |
| `main/modules/ssdp/esp3d_ssdp.cpp` | `begin()` / `end()` / `get_schema()` 的實作 |
| `customizations/ssdp/customizations.h` | 選擇性的產品識別巨集（`ESP3D_MODEL_NAME` 等） |
| `components/SSDP_IDF/include/ssdp.h` | `ssdp_config_t`、`SDDP_DEFAULT_CONFIG()`、C API 宣告 |
| `components/SSDP_IDF/ssdp.c` | `ssdp_running_task`、multicast socket、NOTIFY / M-SEARCH 邏輯 |
| `main/modules/network/esp3d_network_services.cpp` | 延遲啟動／停止的時序安排 |
| `cmake/features.cmake` | `ESP3D_SSDP_FEATURE` 編譯巨集定義 |
| `cmake/sanity_check.cmake` | 與 `SOCKET_CLIENT_SERVICE` 的互斥檢查 |
