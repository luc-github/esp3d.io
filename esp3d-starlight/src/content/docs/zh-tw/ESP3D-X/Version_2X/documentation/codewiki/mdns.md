---
title: "mDNS 模組 — ESP3D-X"
---

# mDNS 模組 — ESP3D-X

mDNS 模組（`ESP3DmDNS`）讓 pendant 無需手動設定 IP 位址，即可被區域網路上的其他裝置看見。WiFi 連線後，它會以裝置的主機名稱（例如 `pendant.local`）註冊該裝置，並將所有已啟用的服務 — HTTP、WebSocket、WebDAV、socket server — 以標準 mDNS 服務記錄的形式廣播出去。它同時提供內容豐富的 `_device-info._tcp` 記錄，其中編碼了編譯時期以及來自 NVS 的裝置後設資料，可供探索工具與整合應用使用。此外，此模組還提供了掃描 API，讓韌體本身也能探索網路上的其他 ESP3D 裝置。

**Build guard：** `ESP3D_MDNS_FEATURE`

---

## 架構總覽

```mermaid
graph TD
    NW[ESP3DNetwork<br/>network.h] -->|"begin()"| NS[ESP3DNetworkServices<br/>network_services.cpp]
    NS -->|"延遲 begin()"| MDNS[ESP3DmDNS<br/>esp3d_mdns.cpp]
    NS -->|"延遲 begin() - mDNS 之後"| SSDP[ESP3Dssdp<br/>ssdp.h]

    MDNS -->|"mdns_init() / mdns_hostname_set()"| IDF_MDNS[ESP-IDF mdns 元件]
    MDNS -->|"registerAnnouncedServices()"| SVC_ESP3D["_esp3d._tcp"]
    MDNS -->|"registerDeviceInfoService()"| SVC_DEV["_device-info._tcp"]
    MDNS -->|"有條件"| SVC_HTTP["_http._tcp / _https._tcp"]
    MDNS -->|"有條件"| SVC_WS["_ws._tcp"]
    MDNS -->|"有條件"| SVC_WD["_webdav._tcp"]
    MDNS -->|"有條件"| SVC_TEL["_telnet._tcp"]

    CMD[ESP 指令<br/>ESP120/121/130/131/160/190/401] -->|"refreshAnnouncements()"| MDNS

    SCAN["servicesScan() / getRecord()"] -->|"mdns_query_ptr()"| IDF_MDNS

    style MDNS fill:#1e6ba8,color:#fff
    style IDF_MDNS fill:#444,color:#fff
```

---

## 模組相依性

```mermaid
graph LR
    subgraph mdns_module [mdns 模組]
        H("esp3d_mdns.h")
        CPP("esp3d_mdns.cpp")
    end

    CPP --> SETTINGS("esp3d_settings.h<br/>開頭時讀取 NVS")
    CPP --> NETWORK("network/esp3d_network.h<br/>getBTMac")
    CPP --> FLASH("filesystem/esp3d_flash.h<br/>flashFs - 檔案系統名稱與大小")
    CPP --> TARGET("esp3d_target.h<br/>ESP3D_TARGET_NAME")
    CPP --> VERSION("esp3d_version.h<br/>ESP3D_X_VERSION")
    CPP --> CUSTOM("customizations/mdns/customizations.h<br/>自訂 TXT 巨集")
    CPP --> IDF_MDNS("ESP-IDF mdns.h")
    CPP --> IDF_FLASH("esp_flash.h<br/>快閃記憶體大小")
    CPP --> IDF_PSRAM("esp_psram.h<br/>CONFIG_SPIRAM")

    CPP -.->|可選| WS_SVC("websocket_server/esp3d_ws_service.h<br/>WS URI 與子通訊協定")
    CPP -.->|可選| WD_SVC("webdav/esp3d_webdav_service.h<br/>WebDAV 根路徑")
    CPP -.->|可選| NOTIF("notifications/esp3d_notifications_service.h<br/>通知類型")
    CPP -.->|可選| CAMERA("camera/camera.h")
    CPP -.->|可選| SENSOR("sensors/esp3d_sensor.h")
    CPP -.->|可選| SD_CFG("filesystem/esp3d_sd_config.h<br/>SD 介面類型")

    style mdns_module fill:#1e6ba8,color:#fff
```

---

## 生命週期與啟動順序

mDNS **不會在** `ESP3DNetworkServices::begin()` **期間立即啟動**。它會延後 `ESP3D_NETSERVICE_ANNOUNCE_DEFER_MS` 毫秒，讓 lwIP 與網路堆疊在 WiFi 關聯之後有時間穩定下來。`handle()` 迴圈會在期限到達時才觸發真正的 `begin()`。

SSDP（請參見 [ssdp.md](ssdp.md)）會在 mDNS 完成後再經過 `ESP3D_NETSERVICE_SSDP_AFTER_MDNS_MS` 毫秒才啟動，藉此安排兩種announce協定的時序，避免同時造成堆積空間（heap）的壓力。

```mermaid
sequenceDiagram
    participant NT as networkTask
    participant NS as ESP3DNetworkServices
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    NT->>NS: begin()
    NS->>NS: 啟動驗證 / 時間 / HTTP / 通知
    NS->>NS: set _mdns_defer_pending = true<br/>deadline = now + ANNOUNCE_DEFER_MS
    NS-->>NT: return（服務已啟動）

    loop handle() 以約 10 ms 進行輪詢
        NT->>NS: handle()
        alt 已達期限
            NS->>MDNS: begin()
            MDNS->>IDF: mdns_init()
            MDNS->>IDF: mdns_hostname_set(hostname)
            MDNS->>IDF: mdns_instance_name_set(hostname)
            MDNS->>MDNS: registerAnnouncedServices()
            MDNS-->>NS: true
            NS->>NS: 排程 SSDP 延後
        end
    end

    Note over NS,MDNS: 網路設定變更時（ESP 命令）
    NT->>MDNS: refreshAnnouncements()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>MDNS: registerAnnouncedServices()

    Note over NS,MDNS: 網路停止時
    NT->>NS: end()
    NS->>MDNS: end()
    MDNS->>IDF: mdns_service_remove_all()
    MDNS->>IDF: mdns_free()
```

---

## 類別 API

```mermaid
classDiagram
    class ESP3DmDNS {
        -bool _started
        -mdns_result_t* _scanResults
        -mdns_result_t* _currentresult
        -uint16_t _count

        +begin() bool
        +handle() void
        +end() void
        +refreshAnnouncements() void
        +started() bool
        +getCount() uint16_t
        +servicesScan(service_name, proto) uint16_t
        +getRecord(pos) mdns_result_t*
        +freeServiceScan() void

        -registerAnnouncedServices() bool
        -registerDeviceInfoService() bool
    }
```

### 方法參考

| 方法 | 說明 |
|---|---|
| `begin()` | 初始化 ESP-IDF 的 mDNS 堆疊，設定主機名稱與執行個體名稱，然後註冊所有服務。若已啟動，會先呼叫 `end()`。 |
| `end()` | 移除所有已註冊的服務，釋放 mDNS 堆疊，並釋放任何暫存的掃描結果。未啟動時呼叫也安全。 |
| `handle()` | 空操作（no-op）的佔位方法——保留給未來的週期性工作。由 `ESP3DNetworkServices::handle()` 呼叫。 |
| `refreshAnnouncements()` | 先呼叫 `mdns_service_remove_all()`，再重新執行 `registerAnnouncedServices()`，並重新讀取 NVS。若 `remove_all` 失敗，則退回完整的 `end()`/`begin()` 流程。 |
| `servicesScan(service, proto)` | 針對指定的服務類型（預設為 `_esp3d._tcp`）查詢網路，最多阻塞 3 000 ms，並填入內部的結果清單。傳回記錄數量。 |
| `getRecord(pos)` | 傳回索引 `pos` 上的記錄；當 `pos == -1` 時（迭代器模式）傳回依序的下一筆記錄。若超出範圍或尚未啟動，則傳回 `nullptr`。 |
| `freeServiceScan()` | 透過 `mdns_query_results_free()` 釋放所有掃描結果，並重設迭代器。 |

---

## 已註冊的 mDNS 服務

```mermaid
graph LR
    subgraph always [一律註冊]
        S1["_esp3d._tcp<br/>連接埠：ESP3D_MDNS_ESP3D_TCP_PORT 預設為 8080<br/>TXT：韌體、版本"]
        S2["_device-info._tcp<br/>連接埠：ESP3D_MDNS_ESP3D_TCP_PORT<br/>TXT：10 至 21 筆記錄"]
    end
    subgraph conditional [有條件式 - 功能 + 執行期 NVS]
        S3["_http._tcp 或 _https._tcp<br/>連接埠：NVS 中的 http_port<br/>條件：ESP3D_HTTP_FEATURE + http_on"]
        S4["_ws._tcp<br/>連接埠：http_port<br/>TXT：uri、子通訊協定<br/>條件：ESP3D_WS_SERVER_SERVICE_FEATURE + ws_on"]
        S5["_webdav._tcp<br/>連接埠：http_port<br/>TXT：path<br/>條件：ESP3D_WEBDAV_SERVICES_FEATURE + webdav_on"]
        S6["_telnet._tcp<br/>連接埠：NVS 中的 socket_port<br/>條件：ESP3D_SOCKET_SERVER_FEATURE + socket_on"]
    end
```

### 註冊呼叫時序

```mermaid
flowchart TD
    A[registerAnnouncedServices] --> B["mdns_service_add _esp3d._tcp<br/>TXT：韌體 + 版本 + 自訂"]
    B --> C[registerDeviceInfoService]
    C --> D["mdns_service_add _device-info._tcp<br/>TXT：固定 + 條件式記錄"]
    D --> E{ESP3D_HTTP_FEATURE AND http_on?}
    E -->|是| F["mdns_service_add _http._tcp 或 _https._tcp"]
    F --> G{ESP3D_WS_SERVER_SERVICE_FEATURE AND ws_on?}
    G -->|是| H["mdns_service_add _ws._tcp"]
    G -->|否| I{ESP3D_WEBDAV_SERVICES_FEATURE AND webdav_on?}
    H --> I
    I -->|是| J["mdns_service_add _webdav._tcp"]
    I -->|否| K{ESP3D_SOCKET_SERVER_FEATURE AND socket_on?}
    J --> K
    E -->|否| K
    K -->|是| L["mdns_service_add _telnet._tcp"]
    K -->|否| M[return true]
    L --> M
```

---

## `_device-info._tcp` TXT 記錄

### 固定記錄（永遠存在）

| 鍵 | 值 | 來源 |
|---|---|---|
| `name` | 裝置主機名稱 | `esp3dWifiClient.getHostName()` |
| `board` | 晶片架構 | `CONFIG_IDF_TARGET`（例如 `"esp32"`、`"esp32s3"`） |
| `fw` | 韌體基底 | `ESP3D_CODE_BASE`（`"ESP3D-X"`） |
| `ver` | 韌體版本 | `ESP3D_X_VERSION`（例如 `"2.0.0.a14"`） |
| `target` | CNC 韌體目標 | `ESP3D_TARGET_NAME`（例如 `"FluidNC"`、`"grblHAL"`） |
| `sdk` | ESP-IDF 版本 | `IDF_VER`（例如 `"v5.4.3"`） |
| `flash` | Flash 晶片容量 | `esp_flash_get_size()`（例如 `"16.00 MB"`） |
| `auth` | 驗證狀態 | `"enabled"` / `"disabled"` — 編譯期 `ESP3D_AUTHENTICATION_FEATURE` |
| `log` | 記錄後端／層級 | 編譯期 `ESP3D_LOG_BACKEND` + `ESP3D_LOG`（例如 `"serial/debug"`、`"none"`） |
| `fs` | Flash FS 名稱＋總容量 | `flashFs.getFileSystemName()` + `getSpaceInfo()`（例如 `"LittleFS/1.44 MB"`） |

#### `log` 值格式

格式：`"<backend>/<level>"`，或當日誌完全停用時為 `"none"`（`ESP3D_LOG == 0`）。

| 後端代碼 | 編譯條件 |
|---|---|
| `serial` | `ESP3D_LOG_BACKEND_SERIAL`（預設） |
| `sd` | `ESP3D_LOG_BACKEND_SD` |
| `uart2` | `ESP3D_LOG_BACKEND_UART2` |
| `telnet` | `ESP3D_LOG_BACKEND_TELNET` |
| `websocket` | `ESP3D_LOG_BACKEND_WEBSOCKET` |

| 層級代碼 | 編譯條件 |
|---|---|
| `all` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ALL` (4) |
| `debug` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_DEBUG` (3) |
| `warning` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_WARNING` (2) |
| `error` | `ESP3D_LOG >= ESP3D_LOG_LEVEL_ERROR` (1) |

完整的日誌參考請見 [esp3d_log.md](esp3d_log.md)。

### 條件式記錄

當該功能未編入，或 NVS 設定回報其為未啟用時，該記錄便不存在。

| 鍵 | 範例值 | 啟用條件 | 來源 |
|---|---|---|---|
| `psram` | `"8.00 MB"` | `CONFIG_SPIRAM` | `esp_psram_get_size()` |
| `notification` | `"telegram"` / `"email"` / `"pushover"` / `"ifttt"` / `"whatsapp"` / `"homeassistant"` | `ESP3D_NOTIFICATIONS_FEATURE` **且**類型 ≠ none（NVS） | `esp3d_notification_type` 設定 |
| `camera` | `"ESP32 Cam"` | `ESP3D_CAMERA_FEATURE` | `esp3d_camera.GetModelString()` |
| `bt` | `"pendant/AA:BB:CC:DD:EE:FF"` | `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | 主機名稱 + `esp3dNetwork.getBTMac()` |
| `sensor` | `"DHT22"` / `"BMP280"` / `"BME280"` / `"ANALOG"` | `ESP3D_SENSOR_FEATURE` | `ESP3DSensor::getModelString()` |
| `sd-update` | `"ON"` / `"OFF"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE`（NVS） | `esp3d_check_update_on_sd` |
| `web-update` | `"enabled"` | `ESP3D_UPDATE_FEATURE` + `ESP3D_HTTP_FEATURE`（編譯期） | — |
| `time` | `"ntp"` / `"manual"` | `ESP3D_TIMESTAMP_FEATURE`（NVS） | `esp3d_use_internet_time` |
| `sd` | `"SPI"` / `"SDIO"` | `ESP3D_SD_CARD_FEATURE`（編譯期，依開發板設定） | `esp3dSdConfig.interface_type` |
| `usb` | `"enabled"` | `ESP3D_USB_SERIAL_FEATURE`（編譯期） | — |
| `usb-cdc`（a14） | `"enabled"` | `ESP3D_USB_CDC_DEVICE_FEATURE`（編譯期） | — |

> `usb-cdc` 與 `usb` 使用相同的位置：`USB_CDC_DEVICE_SERVICE` 與 `USB_SERIAL_SERVICE` 為互斥（`cmake/sanity_check.cmake`），因此 21 個內建位置仍然成立。
| `ssdp` | `"enabled"` | `ESP3D_SSDP_FEATURE`（編譯期） | — |

> **`notification`**：當類型為 `none` 時不存在。缺少該記錄代表沒有作用中的通知通道，而非該功能不存在。

> **`bt`**：在沒有 PSRAM 的開發板上，Bluetooth 與 WiFi 為互斥。當 BT 啟用時，WiFi 會關閉且 mDNS 不會執行；此記錄是為未來可支援雙無線的開發板保留。功能資源模型請見 [Network_&_Web_Services.md](Network_and_Web_Services.md)。

---

## TXT 記錄建置流程

```mermaid
flowchart TD
    A[已呼叫 registerDeviceInfoService] --> B[在堆疊上配置值緩衝區<br/>flash_val fs_val log_val ...]
    B --> C[透過 esp_flash_get_size 計算 flash 大小]
    C --> D[由 flashFs 計算 fs_val]
    D --> E[由編譯時期常數計算 log_val]
    E --> F[宣告 txt 陣列 - mdns_txt_item_t txt 21 + CUSTOM_MAX]
    F --> G[填入固定記錄<br/>name board fw ver target sdk flash auth log fs]
    G --> H{功能防護}
    H -->|CONFIG_SPIRAM| I[附加 psram]
    H -->|ESP3D_NOTIFICATIONS_FEATURE| J[讀取 NVS - 附加通知]
    H -->|ESP3D_CAMERA_FEATURE| K[附加攝影機]
    H -->|ESP3D_BT_FEATURE| L[附加 bt]
    H -->|ESP3D_SENSOR_FEATURE| M[附加感測器]
    H -->|UPDATE_FEATURE + SD| N[讀取 NVS - 附加 sd-update]
    H -->|UPDATE_FEATURE + HTTP| O[附加 web-update]
    H -->|ESP3D_TIMESTAMP_FEATURE| P[讀取 NVS - 附加時間]
    H -->|ESP3D_SD_CARD_FEATURE| Q[附加 sd]
    H -->|ESP3D_USB_SERIAL_FEATURE| R[附加 usb]
    H -->|ESP3D_SSDP_FEATURE| S[附加 ssdp]
    I & J & K & L & M & N & O & P & Q & R & S --> T{有定義 ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT 嗎？}
    T -->|是| U[合併自訂記錄<br/>覆寫現有的鍵或附加新的]
    T -->|否| V[以 n 筆記錄執行 mdns_service_add _device-info._tcp]
    U --> V
```

---

## 自訂設定

開發板層級與專案層級的自訂 TXT 記錄是在編譯時透過 `customizations/mdns/customizations.h` 注入。同一個標頭檔也存在於每個開發板的 `customizations/` 目錄中，因此開發板專屬的覆寫值優先於專案層級的預設值。

### 巨集

| 巨集 | 套用對象 | 效果 |
|---|---|---|
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT` | `_esp3d._tcp` | `{ "key", "value" }` 項目清單。已存在於內建清單中的索引鍵會覆寫其值；新的索引鍵則會附加在後面。 |
| `ESP3D_MDNS_CUSTOM_ESP3D_TXT_MAX` | `_esp3d._tcp` | 自訂項目的堆疊配置大小。必須等於 `ESP3D_MDNS_CUSTOM_ESP3D_TXT` 中的項目數量。預設值：`0`。 |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT` | `_device-info._tcp` | 相同的合併行為——覆寫或附加。可被覆寫的內建索引鍵：`name`、`board`、`fw`、`ver`、`target`、`sdk`、`flash`、`auth`、`log`、`fs`、`psram`、`notification`、`camera`、`bt`、`sensor`、`sd-update`、`web-update`、`time`、`sd`、`usb`、`ssdp`。 |
| `ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX` | `_device-info._tcp` | 堆疊配置上限。每個項目在 ESP32 上佔用 8 位元組（兩個指標）。預設值：`0`。 |
| `ESP3D_MDNS_ESP3D_TCP_PORT` | 兩種服務 | `_esp3d._tcp` 與 `_device-info._tcp` 的探索連接埠。預設值：`8080`。如有需要可在編譯時覆寫；它與 HTTP 監聽連接埠無關。 |

### 範例：新增 `vendor` 記錄

```c
// customizations/mdns/customizations.h
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT_MAX 2
#define ESP3D_MDNS_CUSTOM_DEVICE_INFO_TXT \
    { "vendor", "MyCompany" },            \
    { "model",  "My Custom Board" },
```

> 所有字串值**都必須是編譯時期的字串常數**。TXT 註冊期間不會配置任何堆積記憶體；所有緩衝區都是 `registerDeviceInfoService()` 內的區域堆疊變數，並且會在函式返回前由 `mdns_service_add()` 使用完畢。

---

## 掃描 API：探索其他 ESP3D 裝置

`ESP3DmDNS` 同時也可作為用戶端掃描器。任何程式碼都能查詢區域網路中的其他 ESP3D 裝置，並走訪其結果。

```mermaid
sequenceDiagram
    participant Caller
    participant MDNS as ESP3DmDNS
    participant IDF as ESP-IDF mdns

    Caller->>MDNS: servicesScan("_esp3d", "_tcp")
    MDNS->>MDNS: freeServiceScan() - 釋放先前的結果
    MDNS->>IDF: mdns_query_ptr(service, proto, 3000 ms, MAX_RESULTS)
    IDF-->>MDNS: mdns_result_t* 串列或 NULL
    MDNS->>MDNS: 計算結果 - 重設 _currentresult
    MDNS-->>Caller: 計數

    loop 當 count > 0 時
        Caller->>MDNS: getRecord(-1) - 迭代器模式
        MDNS-->>Caller: mdns_result_t* - 推進內部指標
    end

    Caller->>MDNS: freeServiceScan()
    MDNS->>IDF: mdns_query_results_free()
```

`getRecord(pos)` 也支援直接的索引存取：傳入非負的 `pos`，即可依索引走訪此串列。

掃描作業在等待 PTR 回應期間最多會阻塞 3 000 ms。呼叫端不可在 LVGL 任務中執行此操作——請改用背景的 FreeRTOS 任務。

---

## 與 ESP 指令的整合

數個 ESP 指令在保存網路設定變更後，會立即呼叫 `refreshAnnouncements()`，因此 mDNS 通告無需完整重開機即可保持一致。

| 指令 | 觸發時機 |
|---|---|
| `[ESP120]` | WiFi 模式變更 |
| `[ESP121]` | HTTP 連接埠或 HTTP 開關變更 |
| `[ESP130]` | WiFi SSID／連線資訊變更 |
| `[ESP131]` | WiFi 密碼變更 |
| `[ESP160]` | 通知類型變更 |
| `[ESP190]` | 恢復出廠設定／主機名稱變更 |
| `[ESP401]` | 一般設定寫入（主機名稱、WS、HTTP 等） |

每個呼叫點都以 `if (esp3dmDNS.started())` 進行防護——當 mDNS 未執行時（例如初始開機期間、延遲啟動尚未觸發之前），此呼叫不會產生任何作用。

---

## 記憶體設計

所有 TXT 數值緩衝區都是在 `registerDeviceInfoService()` 內部**以堆疊配置**：

| 緩衝區 | 大小 | 用途 |
|---|---|---|
| `flash_val[16]` | 16 B | Flash 晶片容量字串 |
| `fs_val[32]` | 32 B | FS 名稱＋容量字串 |
| `log_val[20]` | 20 B | Log 後端／層級字串 |
| `psram_val[16]` | 16 B | PSRAM 容量（有條件） |
| `bt_val[52]` | 52 B | BT 主機名稱＋MAC（有條件） |
| `txt[21 + CUSTOM_MAX]` | 視情況而定 | `mdns_txt_item_t` 指標配對 |

所有緩衝區都在同一個堆疊框架內由 `mdns_service_add()` 使用完畢。ESP-IDF 的 mDNS 通訊堆疊會在函式返回之前於內部複製這些字串，因此不需要堆積配置，也不存在懸空指標的風險。

內建 TXT 欄位數的上限為 **21**。新增內建記錄時，必須在陣列宣告中調高此數值。

---

## 與 SSDP 的關係

mDNS 與 SSDP 服務於相同的裝置探索目的，但對應不同的通訊協定（mDNS/DNS-SD 供 Bonjour/Avahi 用戶端使用；SSDP/UPnP 供 Windows 及其他 UPnP 用戶端使用）。兩者一律依序啟動——先 mDNS，再 SSDP——以避免兩個大型網路初始化同時造成堆積壓力。網路服務模組的總請參見 [Network_&_Web_Services.md](Network_and_Web_Services.md)。

```mermaid
timeline
    title Service startup sequence (approximate)
    section Network ready
        WiFi STA connected : netif up
    section ESP3DNetworkServices begin()
        Authentication : started
        HTTP server : started
        Notifications : started
    section Deferred via handle() loop
        mDNS : ANNOUNCE_DEFER_MS after begin()
        SSDP : SSDP_AFTER_MDNS_MS after mDNS
        Socket client : SOCKET_CLIENT_DEFER_MS after begin()
```

---

## 檔案

| 檔案 | 用途 |
|---|---|
| `main/modules/mdns/esp3d_mdns.h` | `ESP3DmDNS` 類別宣告；`ESP3D_MDNS_ESP3D_TCP_PORT` 預設值 |
| `main/modules/mdns/esp3d_mdns.cpp` | `begin()`、`end()`、`refreshAnnouncements()`、`registerAnnouncedServices()`、`registerDeviceInfoService()`、掃描 API |
| `customizations/mdns/customizations.h` | 專案層級的自訂 TXT 記錄巨集（預設：全部停用） |
| `boards/<board>/customizations/mdns/customizations.h` | 開發板專屬的覆寫設定 — 優先於專案層級 |
| `main/modules/network/esp3d_network_services.cpp` | 延遲啟動的協調流程；呼叫 `esp3dmDNS.begin()` / `end()` |
| `main/core/commands/esp120.cpp` … `esp401.cpp` | 設定變更後呼叫 `refreshAnnouncements()` 的位置 |


## 設計文件（儲存庫）

- [mdns](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/mdns.md)
