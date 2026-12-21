---
title: "網路與 Web 服務"
---

# 網路與 Web 服務

## 目的

網路與 Web 服務模組提供 CNC 手繪器（pendant）所有的連線與遠端存取能力。它管理 WiFi 無線模組（Station 與 Access Point 模式）、在網路狀態變化時協調各項相依服务的生命週期，並在區域網路上提供內建 WebUI、檔案系統存取、即時資料串流與裝置探索協定。

**主要職責：**
- WiFi 生命週期管理（STA / AP / 關閉）
- 提供 WebUI、檔案上傳／下載與 WebDAV 的 HTTP 伺服器
- 用於即時手繪器資料與遠端指令的 WebSocket 伺服器
- 用於零設定裝置探索的 mDNS 與 SSDP
- 工作階段驗證
- 推送通知至外部服務
- NTP 時間同步（僅 STA 模式）

**產品型號限制：** WiFi 只能扮演遠端（HTTP / WebUI / 探索）角色**或** CNC 傳輸（TCP socket 用戶端）角色——絕不會同時扮演兩者。藍牙 CNC 與 WiFi  likewise 為互斥。這些限制在建置階段由 `cmake/sanity_check.cmake` 強制執行。

---

## 架構

### 服務相依性總覽

```mermaid
graph TD
    subgraph Core["核心平台"]
        ESP3DX["ESP3DX\n(app_main)"]
        Settings["ESP3DSettings\n(NVS)"]
        Values["ESP3DValues\n(可觀察)"]
    end

    subgraph NetMod["網路與 Web 服務"]
        NetMgr["ESP3DNetwork\n協調器"]
        NetTask["networkTask\nFreeRTOS"]
        WiFiClient["ESP3DWifiClient\n底層 WiFi"]

        subgraph WiFiModes["WiFi 模式"]
            STA["WiFi STA\nwifi_sta_event_handler"]
            AP["WiFi AP\nwifi_ap_event_handler"]
        end

        subgraph Services["網路服務"]
            HTTP["ESP3DHttpService\nHTTP 伺服器"]
            WS["WebSocket 伺服器\nESP3DWsService"]
            WebUI["ESP3DWebUiService\n透過 WS 的 WebUI"]
            WsData["ESP3DWsDataService\n資料串流"]
            mDNS["ESP3DmDNS"]
            SSDP["ESP3Dssdp"]
            Auth["ESP3DAuthentication\n服務"]
            Notif["ESP3DNotifications\n服務"]
            Time["TimeService\nNTP"]
        end
    end

    ESP3DX --> NetMgr
    Settings --> NetMgr
    NetMgr --> NetTask
    NetTask --> WiFiClient
    WiFiClient --> STA
    WiFiClient --> AP
    STA -->|網路就緒| HTTP
    STA -->|網路就緒| WS
    STA -->|網路就緒| mDNS
    STA -->|網路就緒| SSDP
    STA -->|網路就緒| Auth
    STA -->|網路就緒| Notif
    STA -->|僅 STA| Time
    AP -->|網路就緒| HTTP
    AP -->|網路就緒| WS
    AP -->|網路就緒| Auth
    Time -->|status_bar_label| Values
    WS --> WebUI
    WS --> WsData
```

### 服務啟動順序

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX
    participant Net as ESP3DNetwork
    participant WiFi as ESP3DWifiClient
    participant Svc as ESP3DNetworkServices

    App->>Net: begin()
    Net->>Net: 從 NVS 讀取模式
    Net->>WiFi: 啟動（STA 或 AP）
    WiFi-->>Net: CONNECTED 事件
    Net->>Svc: begin()
    Svc->>Svc: HTTP 伺服器啟動
    Svc->>Svc: WebSocket 伺服器啟動
    Svc->>Svc: mDNS 啟動
    Svc->>Svc: SSDP 啟動
    Svc->>Svc: 驗證服務啟動
    Svc->>Svc: 通知服務啟動
    Svc->>Svc: TimeService.begin() [僅 STA]

    loop networkTask 監控
        WiFi-->>Net: DISCONNECTED 事件
        Net->>Svc: end() - 停止所有服務
        Net->>WiFi: 重新連線
        WiFi-->>Net: CONNECTED 事件
        Net->>Svc: begin() - 重新啟動服務
    end
```

### HTTP 服務處理常式路由

```mermaid
graph LR
    Client["HTTP 用戶端\n(瀏覽器 / 工具)"]
    HTTP["ESP3DHttpService\nesp-idf httpd"]
    Auth["ESP3DAuthentication\n服務"]

    Client -->|請求| HTTP
    HTTP -->|檢查工作階段| Auth
    HTTP -->|GET WebUI 資源| Cache["ESP3DWebUiPsramCache\nPSRAM 後端快取"]
    HTTP -->|GET/POST /files| Flash["Flash FS 處理常式\nesp3d_files.cpp"]
    HTTP -->|GET/POST /sdfiles| SD["SD FS 處理常式\nesp3d_sdfiles.cpp"]
    HTTP -->|PROPFIND / PUT / DELETE| WebDAV["WebDAV 處理常式\nesp3d_webdav_propfind.cpp"]
```

### 通知提供者

```mermaid
graph LR
    NS["ESP3DNotificationsService"]
    NS --> Email["EmailNotificationProvider"]
    NS --> HA["HomeAssistantProvider"]
    NS --> IFTTT["IFTTTProvider"]
    NS --> Pushover["PushoverProvider"]
    NS --> Telegram["TelegramProvider"]
    NS --> WhatsApp["WhatsAppProvider"]
```

---

## 建置期功能旗標

功能透過 `CMakeLists.txt` 的 OPTION() 宣告選取，在 `cmake/features.cmake` 中轉換為巨集定義，並在 `cmake/sanity_check.cmake` 中進行驗證。

| 功能 | CMake 選項 | 預設值 | 備註 |
|---|---|---|---|
| HTTP 伺服器 + WebUI | `WEBUI_SERVER` | ON | 當 `SOCKET_CLIENT_SERVICE` 為 ON 時停用 |
| WebSocket 伺服器 | `WS_SERVER_SERVICE` | ON | 當 `SOCKET_CLIENT_SERVICE` 為 ON 時停用 |
| mDNS | `MDNS_SERVICE` | ON | 需要 WiFi |
| SSDP | `SSDP_SERVICE` | ON | 當 `SOCKET_CLIENT_SERVICE` 為 ON 時停用 |
| WiFi CNC socket 用戶端 | `SOCKET_CLIENT_SERVICE` | OFF | 與 WebUI / SSDP / WS 互斥 |
| 通知 | `NOTIFICATION_SERVICE` | — | — |
| NTP 時間 | `ESP3D_TIMESTAMP_FEATURE` | — | 執行時期僅限 STA 模式 |

---

## 核心元件

| 類別 / 檔案 | 路徑 | 角色 |
|---|---|---|
| `ESP3DNetwork` | `main/modules/network/esp3d_network.h` | 最上層協調器——擁有服務生命週期 |
| `ESP3DXNetwork` / `networkTask` | `main/modules/network/esp3d_x_network.h/.cpp` | 網路迴圈的 FreeRTOS 任務封裝 |
| `ESP3DNetworkServices` | `main/modules/network/esp3d_network_services.h` | 以原子方式啟動／停止所有相依服務 |
| `ESP3DWifiClient` / `ESP3DIpInfos` | `main/modules/wifi/esp3d_wifi_client.h` | 底層 WiFi 驅動程式；提供 IP 資訊 |
| `ESP3DHttpService` | `main/modules/http/esp3d_http_service.h` | esp-idf HTTP 伺服器；檔案與 WebUI 服務 |
| `PostUploadContext` | `main/modules/http/esp3d_http_service.h` | multipart POST 處理常式的上傳狀態 |
| `ESP3DWebUiPsramCache` | `main/modules/http/esp3d_webui_psram_cache.h` | WebUI 檔案的 PSRAM 後端資源快取 |
| `ESP3DWebSocketConfig` / `ESP3DWebSocketInfos` | `main/modules/websocket_server/esp3d_ws_service.h` | WebSocket 伺服器基礎（設定 + 各用戶端狀態） |
| `ESP3DWebUiService` | `main/modules/websocket_server/esp3d_webui_service.h` | 透過 WebSocket 的 WebUI 通道 |
| `ESP3DWsDataService` / `ESP3DWsTransferInfo` | `main/modules/websocket_server/esp3d_ws_data_service.h` | 即時手繪器資料串流 |
| `ESP3DmDNS` | `main/modules/mdns/esp3d_mdns.h` | mDNS 裝置公告 |
| `ESP3Dssdp` | `main/modules/ssdp/esp3d_ssdp.h` | SSDP / UPnP 裝置探索（封裝 `SSDP_IDF`） |
| `ESP3DAuthenticationService` | `main/modules/authentication/esp3d_authentication.h` | HTTP 與 WS 的工作階段型驗證 |
| `ESP3DAuthenticationRecord` | `main/modules/authentication/esp3d_authentication_records.h` | 各工作階段的憑證記錄 |
| `ESP3DNotificationsService` | `main/modules/notifications/esp3d_notifications_service.h` | 推送通知派送至外部供應商 |
| `TimeService` | `main/modules/time/esp3d_time_service.h` | NTP 同步（僅 STA）與手動 `settimeofday` |

### a14 在此領域的變更

- **無線模組 vs CNC 連結：** WiFi、網路與網路服務各層只在無線模組作為 CNC 連結時（`ESP3DNetwork::radioIsCncLink()`）才寫入 `connection_status` / `server_status`；[ESP109] 允許設定用 AP 回退時重新加入 STA 網路。參見 [network.md](network.md)、[wifi.md](wifi.md)。
- **HTTP：** 具互斥鎖保護的 WebUI PSRAM 快取，提供 `invalidate()`；WebDAV 協定強化（411、拒絕相同路徑的 COPY / MOVE、chunked 回應不得附帶 `Content-Length`）。參見 [http_service.md](http_service.md)。
- **WebSocket / 驗證：** 每一行與二進位框架都會檢查層級、`/ws` 綁定至有效的 HTTP 工作階段、僅將廣播資料傳送至已授權的 socket、`[ESP510]` HTTP / STREAM 逾時、`[ESP500]LOGOUT`。參見 [websocket_server.md](websocket_server.md)、[authentication.md](authentication.md)、[esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。
- 原生 USB CDC 裝置用戶端（`main/modules/usb_cdc_device/`）並非網路服務：其文件歸於傳輸層，見 [Communication_Transports.md](Communication_Transports.md)。

---

## 文件參考

- `docs/architecture/connection_management.md` — 連線生命週期、狀態碼（`U`、`T`、`C`、`?`、`A`）
- `docs/features/feature_resource_matrix.md` — WiFi/CNC 傳輸互斥表、資源預算（§2–§4）
- `docs/features/mdns.md` — mDNS 註冊服務與 `_device-info._tcp` TXT 記錄參考
- `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` — WebSocket 端點、V1 二進位協定、伺服器指南
- `docs/guides/esp32_memory_constraints.md` — 序列 CNC + WiFi 遠端的堆積 fragmentation（fragmentation playbook 章節）
- `docs/features/features.md` — 硬體 / 連線 / 服務 × SKU 矩陣；§9 待辦（HTTPS、WSS）

## 相關模組

- [http_service](http_service.md)
- [network](network.md)、[wifi](wifi.md)、[websocket_server](websocket_server.md)、[authentication](authentication.md)
- [notifications](notifications.md)
- [ssdp_service](ssdp_service.md)
- [time_service](time_service.md)
- [embedded_webui](embedded_webui.md)


## 設計文件（儲存庫）

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [notifications_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/notifications_system.md)
