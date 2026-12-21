---
title: "HTTP 服務模組"
---

# HTTP 服務模組

## 簡介

HTTP 服務模組（`main/modules/http/`）是韌體的主要遠端存取閘道。它託管單一 ESP-IDF `httpd` 伺服器執行個體，同時提供內嵌 WebUI 服務、公開類 REST 的命令／檔案 API、處理 multipart 檔案上傳、將連線升級為 WebSocket，並可選擇性實作 WebDAV 通訊協定——全部在單一 TCP 連接埠上，透過純 HTTP 或 TLS（HTTPS）運作。

本模組**依賴網路**：它由 [`ESP3DNetworkServices`](network.md) 在 WiFi 堆疊就緒之後才啟動，並在網路中斷時乾淨地關閉。本模組為**有條件編譯**：多數子系統（HTTPS、SD 卡、WebDAV、WebSocket、驗證、PSRAM 快取、攝影機、SSDP）都由 `CMakeLists.txt` 中的功能旗標控制，並由 `cmake/sanity_check.cmake` 進行驗證。

> ⚠️ **SKU 限制** —— 在預設建置中，HTTP 服務與 `SOCKET_CLIENT_SERVICE` 為互斥（CNC-over-WiFi TCP 會佔用 WebUI）。請參見 `cmake/sanity_check.cmake` 與 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架構總覽

```mermaid
graph TD
    subgraph Network_Layer["網路層"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["HTTP 服務（連接埠 80 / 443）"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\n僅限 PSRAM_FEATURE]
    end

    subgraph URI_Handlers["URI 處理常式（於 begin() 註冊）"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(快閃檔案系統)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 種方法\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["404 處理常式"]
    end

    subgraph Downstream_Services["下游服務"]
        WS_UI[ESP3DWebUiService\nWebUI WebSocket]
        WS_DATA[ESP3DWsDataService\nData WebSocket]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin() 當 WiFi 就緒時"| HS
    HS --> CACHE
    HS --> H_ROOT & H_CMD & H_CFG & H_FAV & H_LOGIN
    HS --> H_FILES & H_SD & H_UPD
    HS --> H_WS_UI & H_WS_DATA & H_WEBDAV
    HS --> H_SSDP & H_SNAP & H_404

    H_WS_UI --> WS_UI
    H_WS_DATA --> WS_DATA
    H_FILES & H_SD & H_WEBDAV --> GFS
    H_FILES --> FLASH
    H_SD --> SD
    H_LOGIN & H_CMD & H_FILES & H_SD --> AUTH
    HS -->|"isStreamingActive()"| GCODE
```

---

## 元件關聯性

```mermaid
classDiagram
    class ESP3DHttpService {
        -bool _started
        -httpd_handle_t _server
        -uint32_t _port
        -bool _webdav_active
        -bool _is_https
        -char* _chunk
        -list~pair~ _sockets_list
        -PostUploadContext _post_files_upload_ctx$
        -PostUploadContext _post_sdfiles_upload_ctx$
        -PostUploadContext _post_updatefw_upload_ctx$
        -PostUploadContext _post_login_ctx$
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +streamFile(path, req) esp_err_t
        +getAuthenticationLevel(req)$ ESP3DAuthenticationLevel
        +isStreamingActive() bool
        +webdavActive(fromSettings) bool
        +sendStringChunk(req, str, autoClose) esp_err_t
        +sendBinaryChunk(req, data, len, autoClose) esp_err_t
        +sendBufferChunked(req, data, len) esp_err_t
        +pushError(errcode, st)
        +push(type, fd)
        +pop(type, fd)
    }

    class PostUploadContext {
        +writeFn fn_ptr
        +nextHandler fn_ptr
        +uint packetReadSize
        +uint packetWriteSize
        +list~pair~ args
    }

    class ESP3DWebUiPsramCache {
        -vector~CacheEntry~ _entries
        -size_t _total_bytes
        +rebuild()
        +tryServe(path, req) bool
        +entryCount() size_t
        +totalBytes() size_t
        -_clear()
        -_loadFile(fsPath)
        -_scanDir(dirPath, prefix, recurse)
    }

    class CacheEntry {
        +string path
        +char* data
        +size_t size
    }

    class StreamFileGlobalFsGuard {
        -const char* path_
        -bool acquired_
        +access() bool
    }

    ESP3DHttpService "1" --> "4" PostUploadContext : 擁有（static）
    ESP3DHttpService ..> ESP3DWebUiPsramCache : 使用（PSRAM_FEATURE）
    ESP3DHttpService ..> StreamFileGlobalFsGuard : 在 streamFile() 中建立
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : 持有
```

---

## 模組檔案結構

```
main/modules/http/
├── esp3d_http_service.h            # Class declaration, enums, PostUploadContext
├── esp3d_http_service.cpp          # Lifecycle + core utilities
├── esp3d_webui_psram_cache.h       # PSRAM cache declaration (PSRAM_FEATURE)
├── esp3d_webui_psram_cache.cpp     # PSRAM cache implementation
└── handlers/
    ├── flash/
    │   ├── esp3d_files.cpp         # GET|POST /files — flash FS browser
    │   └── esp3d_upload_files.cpp  # Multipart upload → flash write
    ├── sd/
    │   ├── esp3d_sdfiles.cpp       # GET|POST /sdfiles — SD card browser
    │   └── esp3d_upload_sdfiles.cpp
    ├── updatefw/
    │   └── esp3d_updatefw.cpp      # POST /updatefw — OTA / partition raw write
    ├── webdav/
    │   ├── esp3d_webdav_propfind.cpp
    │   └── ...                     # One file per WebDAV method
    └── ...                         # command, config, root, login, ws handlers
```

---

## 生命週期

### 啟動（`begin()`）

```mermaid
flowchart TD
    A([begin 由\nESP3DNetworkServices 呼叫]) --> B{NVS 中已啟用\nHTTP？}
    B -- 否 --> Z([return true - 不做任何事])
    B -- 是 --> C{PSRAM_FEATURE？\n在 SPIRAM 中配置 _chunk}
    C --> D[從 NVS 設定讀取 HTTP 連接埠]
    D --> E[依功能旗標\n計算 URI 處理常式數量]
    E --> RB{PSRAM_FEATURE？}
    RB -- 是 --> R[webUiPsramCache.rebuild\n於 httpd_start 之前]
    RB -- 否 --> F{HTTPS_FEATURE？}
    R --> F
    F -- 是 --> G[_loadCerts 從\n/fs/cert/server.crt + .key]
    G --> H{憑證已載入？}
    H -- 是 --> I[httpd_ssl_start\n在已設定連接埠上啟用 HTTPS]
    H -- 否 --> J[httpd_start\nHTTP 備援 - 允許上傳憑證]
    F -- 否 --> J
    I & J --> K{伺服器啟動成功？}
    K -- 否 --> ERR([記錄錯誤、釋放憑證、return false])
    K -- 是 --> L[依功能旗標\n註冊 URI 處理常式]
    L --> M{WEBUI_SERVER\n功能？}
    M -- 是 --> N[esp3dWsWebUiService.begin]
    M -- 否 --> O{WS_SERVER\n功能？}
    N --> O
    O -- 是 --> P[esp3dWsServerDataService.begin]
    O -- 否 --> S([_started = true, return true])
    P --> S
```

PSRAM 快取會在 `httpd_start()` 與處理常式註冊**之前**重建：此時尚無法處理任何請求，因此 `tryServe()` 不會在 `rebuild()` 修改串列的同時走訪該串列。重建只需要快閃檔案系統；即使伺服器之後啟動失敗，重建仍會完成（快取只是先準備好供下一次 `begin()` 使用）。

### 關閉（`end()`）

1. 停止 `esp3dWsWebUiService` 與 `esp3dWsServerDataService`。
2. 取消註冊所有 URI 處理常式。
3. 呼叫 `httpd_ssl_stop`（HTTPS）或 `httpd_stop`（HTTP），並釋放 TLS 憑證／金鑰緩衝區。
4. 清除所有作用中的 WebUI 驗證工作階段（`clearSessions(ESP3DClientType::webui)`）。
5. 將 `_server = nullptr` 與 `_started = false` 重設。

### 定期維護（`handle()`）

由 `ESP3DNetworkServices::handle()` 在計時器滴答時呼叫。會委派給 `esp3dWsWebUiService.handle()` 與 `esp3dWsServerDataService.handle()`，以清理僵屍用戶端。

---

## URI 路由對照表

| URI | 方法 | 功能開關 | 處理常式 | 需要驗證 |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | 一律 | `root_get_handler` | 否 |
| `/favicon.ico` | GET | 一律 | `favicon_ico_handler` | 否 |
| `/command` | GET | 一律 | `command_handler` | 是 |
| `/config` | GET | 一律 | `config_handler` | 否 |
| `/files` | GET | 一律 | `files_handler` | 是 |
| `/files` | POST | 一律 | `post_multipart_handler` → 快閃上傳 | 是 |
| `/login` | POST | 一律 | `post_multipart_handler` → `login_handler` | 否 |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | 是 |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → SD 上傳 | 是 |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → 韌體／分割區寫入 | 管理員 |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | 否 |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | 否 |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | 是 |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | 否 |
| `/webdav/?*` | GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS, HEAD, MOVE, COPY, LOCK, UNLOCK, PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | 是 |
| *（全部比對）* | 任何 | 一律 | `file_not_found_handler`（404） | 否 |

> **`/command` 即時命令（a14）。** 是否為即時的判斷是在接收時、於 `command_handler`（`handlers/esp3d_command.cpp`）中進行的。瀏覽器以 UTF-8 編碼該參數，因此即時位元組 `0x80`–`0xA4` 會以 `%C2%xx` 的形式送達：當整個命令剛好就是這一對位元組時（`esp3d_rx_is_utf8_realtime_pair()`），會移除 `0xC2`。若命令剛好只有一個位元組，且 `esp3d_rx_is_line_start_realtime()` 為真，則會以裸訊息（無 `\n`）的形式、作為高優先序的即時訊息送出，並繞過 gcode 主機佇列。長度更長者則視為一般行。與 WebSocket 路徑的規則相同（[websocket_server.md](websocket_server.md)，「Text frame accumulation」）。

> WebDAV 使用 `httpd_uri_match_wildcard` 進行 URI 比對。當 `ESP3D_WEBDAV_SERVICES_FEATURE` 停用時，會改用精確比對模式，以避免在某些 IDF 版本上干擾 WebSocket 的路由選擇。

---

## 驗證流程

驗證在編譯時期完全是選用的（`ESP3D_AUTHENTICATION_FEATURE`）。停用時，每個請求都會被視為 `admin`。

`esp3d_authentication_types.h` 中定義了三種層級：
- `guest` — 未驗證
- `user` — 受密碼保護，權限受限
- `admin` — 完整存取權限

### 層級解析順序

```mermaid
flowchart TD
    A([getAuthenticationLevel called]) --> B{POST args present?\nSUBMIT + USER + PASSWORD}
    B -- Found and SUBMIT=YES --> C{USER == admin?}
    C -- Yes and password OK --> ADMIN([admin])
    C -- No: user and password OK --> USER([user])
    B -- Missing or SUBMIT not YES --> D{Authorization header?\nBasic auth}
    D -- admin creds match --> ADMIN
    D -- user creds match --> USER
    D -- No match --> E{ESPSESSIONID cookie\npresent?}
    E -- Valid cookie and record found --> F{Session timeout\nconfigured?}
    F -- No timeout --> G[Refresh last_time]
    G --> SESS([return record.level])
    F -- Within timeout --> G
    F -- Expired --> H[Clear session record\nSet-Cookie Max-Age=0]
    H --> GUEST([guest])
    E -- No cookie or no record --> GUEST

    ADMIN --> I{Level != guest:\ncreate/update session}
    USER --> I
    I -- No existing session --> J[create_session_id\ncreateRecord\nSet-Cookie: ESPSESSIONID=...]
    I -- Existing session --> K[Update record.level\nand last_time]
```

會話儲存於 `ESP3DAuthenticationService`（請參閱 [authentication.md](authentication.md)）。Session ID 為由用戶端 IP 與 socket ID 衍生的 24 字元字串。Cookie 使用 `HttpOnly; SameSite=Strict` 屬性。

> ⚠️ **HTTPS 安全標頭** — 以 TLS 執行時，每個回應都會加上 `Strict-Transport-Security`（`max-age=31536000`）與 `Content-Security-Policy: upgrade-insecure-requests`。CSP 標頭會讓瀏覽器將 WebUI JS 所發出的所有子請求（包括未帶 scheme 前置詞、由主機 IP 建構的 WebSocket 連線）透明地升級為 `ws://` → `wss://`。

---

## 上傳流程

所有檔案上傳（flash、SD、韌體）都共用同一個 `post_multipart_handler` 進入點。上傳目標由存放在 `httpd_uri_t::user_ctx` 中的 `PostUploadContext` 決定。

```mermaid
flowchart TD
    C([POST 請求抵達]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\nPostUploadContext 指標}
    CTX --> BS[getBoundaryString 取自\nContent-Type 標頭]
    BS --> LOOP[讀取 multipart 區塊\n透過 httpd_req_recv]
    LOOP --> PARSE[解析邊界、\n標頭與內文區段]
    PARSE --> ARGS[非檔案欄位存入\nctx.args 清單]
    PARSE --> WRITE{檔案區段：\n呼叫 ctx.writeFn}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA 或 raw 分割區]
    FLASH_W & SD_W & FW_W --> NEXT[呼叫 ctx.nextHandler\n例如 files_handler]
    NEXT --> RESP([用戶端的 JSON 回應])
```

### 上傳狀態（`ESP3DUploadState`）

| 狀態 | 意義 |
|-------|---------|
| `upload_start` | 此檔案的第一個資料區塊 — 開啟／建立目標 |
| `file_write` | 中間資料區塊 — 附加資料 |
| `upload_end` | 最後一個資料區塊 — 關閉／提交目標 |
| `upload_aborted` | 傳輸錯誤 — 捨棄並清理 |

### 上傳錯誤碼（`ESP3DUploadError`）

| 錯誤碼 | 意義 |
|------|---------|
| `no_error` | 成功 |
| `authentication_failed` | 驗證檢查拒絕了請求 |
| `file_create_failed` | 無法建立目標檔案 |
| `write_failed` | 寫入 I/O 錯誤 |
| `not_enough_space` | 檔案系統已滿 |
| `start_update_failed` | OTA `esp_ota_begin` 失敗 |
| `mount_sd_failed` | 無法存取 SD 卡 |
| `memory_allocation` | `malloc` 傳回 null |
| `access_denied` | 串流進行中 — 寫入被封鎖 |
| `wrong_size` | 上傳大小不符 |
| `update_failed` | OTA `esp_ota_end` 或驗證失敗 |

錯誤會透過 `pushError()` 以 `ERROR:<code>:<message>\n` 的形式經由 WebUI WebSocket 傳送，而 `pushError()` 會呼叫 `esp3dWsWebUiService.pushText()`：與串流輸出相同，每個接收者的 session 都會在其收到文字之前先被檢查（請參閱 [websocket_server.md](websocket_server.md)）。

### 靜態上傳 Context

`ESP3DHttpService` 中宣告了四個 `PostUploadContext` 執行個體，作為 `static` 成員：

| Context | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

login context 中的 `writeFn = NULL` 表示不會寫入任何檔案資料；只會填入 `args` 清單（SUBMIT、USER、PASSWORD 欄位），供 `getAuthenticationLevel()` 取用。

---

## 檔案服務（`streamFile`）

由 `root_get_handler` 與 `files_handler` 使用，用於提供 flash 中的靜態內容。

```mermaid
flowchart TD
    SF([streamFile 被呼叫]) --> PATH{是否提供\npath 參數？}
    PATH -- 是 --> DIRECT[直接使用 path]
    PATH -- 否 --> QS[將 URL 查詢字串\n解碼為檔案名稱]
    DIRECT & QS --> PSRAM{PSRAM_FEATURE？\n嘗試從快取提供}
    PSRAM -- 快取命中 --> CACHED([從 SPIRAM 傳送\n並回傳 ESP_OK])
    PSRAM -- 未命中 --> GUARD[StreamFileGlobalFsGuard\n呼叫 globalFs.accessFS]
    GUARD --> EXISTS{偵測壓縮變體}
    EXISTS -- .br 存在且為 HTTPS --> BR[開啟 .br 檔案\nContent-Encoding: br]
    EXISTS -- .gz 存在 --> GZ[開啟 .gz 檔案\nContent-Encoding: gzip]
    EXISTS -- 僅純文字 --> PLAIN[開啟純文字檔案]
    BR & GZ & PLAIN --> MIME[依檔案副檔名\n設定 Content-Type]
    MIME --> STREAM[以 STREAM_CHUNK_SIZE 大小進行 fread 迴圈\nhttpd_resp_send_chunk\n+ 各區塊之間執行 taskYIELD]
    STREAM --> DONE([傳送結尾的空區塊])
    GUARD -->|解構子| REL[globalFs.releaseFS]
```

`StreamFileGlobalFsGuard` 是一個 RAII 包裝類別（匿名命名空間），可確保在每一條離開路徑上都會呼叫 `globalFs.releaseFS()`，包括在分塊傳送迴圈中提前 return 的情況。

**壓縮版本優先順序：**
1. `.br`（Brotli）——僅在 HTTPS 下提供（`_is_https` 旗標），因為瀏覽器只會在安全連線下才宣告 `Accept-Encoding: br`。
2. `.gz`（Gzip）——在 HTTP 與 HTTPS 上，只要檔案存在就會提供。
3. 原始檔案——作為備援。

> **PSRAM 主機板** —— `_chunk` 會透過 `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)` 配置於 SPIRAM 中。在非 PSRAM 主機板上，它則是靜態的 `.bss` 陣列。`STREAM_CHUNK_SIZE` 是在 `boards/*/components/bsp/tasks_def.h` 中依主機板分別定義。

---

## PSRAM WebUI 快取（`ESP3DWebUiPsramCache`）

只有在定義了 `ESP3D_PSRAM_FEATURE` 時才會啟用。它會在 HTTP 服務啟動時，先將讀取為主（read-mostly）的 WebUI 資源從 flash 預載到 SPIRAM，如此在 G-code 串流執行期間即可提供這些資源，而無需存取 flash 匯流排（請參見 [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)）。

### 快取資源模式

| 資源類型 | 掃描位置 | 名稱篩選 |
|------------|-------------------|-------------|
| 主頁面 | `<mp>/` | `index.html[.gz]` |
| 偏好設定 | `<mp>/` | `preferences.json[.gz]` |
| 主題 | `<mp>/themes/` 與 `<mp>/` | `theme-*` |
| 擴充功能 | `<mp>/extensions/` 與 `<mp>/` | `esp3dext-*/`（完整子樹，不過濾） |
| 語言套件 | `<mp>/languages/` 與 `<mp>/` | `lang-*.json[.gz]` |

擴充功能子目錄（`esp3dext-<name>/`）會以完整方式快取——包括巢狀的 `assets/` 資料夾——透過 `_scanDir(..., recurse=true)` 達成。

### 快取生命週期

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as SPIRAM 堆積區

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear()：heap_caps_free 釋放所有項目
    CACHE->>FS: accessFS(mount_point)
    loop 針對每個候選路徑／樣式
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: 每當對已快取的路徑收到 GET 請求時：
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: 搜尋 _entries（優先使用 .gz，而非未壓縮檔案）
    alt 快取命中
        CACHE->>HS: httpd_resp_send 來自 SPIRAM
        CACHE-->>HS: return true
    else 快取未命中
        CACHE-->>HS: return false - 呼叫端退回使用 flash
    end
```

當快取命中時，會使用 `httpd_resp_send()` 一次送出，該函式會根據緩衝區大小設定 `Content-Length`。此處不會使用 `sendBufferChunked()`：在同一個回應中同時使用分塊框架（chunk framing）與 `Content-Length` 標頭是不合法的（RFC 9112）。

### 執行緒安全

快取由 httpd 任務與寫入 flash 檔案系統的任務共用，因此其項目串列由 `pthread_mutex_t` 保護（在建構子中初始化，也就是於靜態初始化階段、`app_main()` 之前）：

- `tryServe()` 在鎖內查詢項目、將其 `in_use` 計數器加 1，並複製資料指標與大小，然後**在網路送出之前先釋放鎖**。送出之後再重新取得鎖，透過資料指標找到該項目並將 `in_use` 減 1。
- `rebuild()`、`_clear()` 與 `invalidate()` 只有在 `in_use == 0` 時才會釋放緩衝區。正在送出的項目只會被分離（`removed = true`、路徑清空）；`tryServe()` 會在送出結束時釋放該緩衝區。接著 `_purgeDetached()` 會移除緩衝區已释放的項目。
- `entryCount()` / `totalBytes()` 讀取時不加鎖（僅供遙測使用）。

### 保持快取為最新

| 觸發時機 | 呼叫 |
|---------|------|
| `begin()` | `rebuild()`（在 `httpd_start()` 之前） |
| 上傳至 flash（`/files` POST、`upload_end`） | `rebuild()` |
| 對 flash 的 WebDAV PUT、DELETE、MKCOL、MOVE、COPY（成功時） | `rebuild()` |
| WebSocket 檔案上傳結束（`esp3d_ws_data_service.cpp`） | `invalidate(full_path)` |
| 由 `ESP3DJsonSettings` 寫入或建立 `preferences.json` | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` 會移除單一項目，並使用與 `tryServe()` 相同的路徑慣例（例如 `/fs/preferences.json`）。當該路徑未被快取或快取為空時（功能關閉、無 PSRAM），它是一個安全的空操作（no-op），且可從任何任務呼叫。

---

## Flash 檔案處理常式（`/files`）

實作於 `handlers/flash/esp3d_files.cpp`。回應 GET（目錄清單＋檔案操作）與 POST（透過 `post_multipart_handler` 上傳檔案）。

### GET `/files` — JSON 回應格式

查詢參數：`path`（已進行 URL 解碼）、`action`（`delete` / `deletedir` / `createdir`）、`filename`。

```json
{
  "files": [
    {"name": "index.html.gz", "size": "142 KB", "time": "2024-01-15 10:30:00"},
    {"name": "themes", "size": "-1"}
  ],
  "path": "/",
  "occupation": "42",
  "status": "ok",
  "total": "1.50 MB",
  "used": "630 KB"
}
```

- 目錄一律使用 `"size": "-1"`。
- `time` 欄位僅在定義了 `ESP3D_TIMESTAMP_FEATURE` 時才會包含。
- **掛載前綴移除**：處理常式會先正規化路徑（例如 `/fs/fs/…`，某些 WebUI 版本會產生重複的掛載前綴），才進行任何檔案系統呼叫。快閃記憶體掛載點前綴所有重複出現的部分都會被剝除，直到完全不剩為止。

---

## SD 卡檔案處理常式（`/sdfiles`）

實作於 `handlers/sd/esp3d_sdfiles.cpp`。結構上與快閃記憶體處理常式完全相同，但操作的是 `sd` 單例（`ESP3DSD`）而非 `flashFs`。由 `ESP3D_SD_CARD_FEATURE` 保護。

空間回報使用 `uint64_t` 而非 `size_t`，以支援超過 4 GB 的大容量 SD 卡。

---

## WebDAV 處理常式（`/webdav/?*`）

實作於 `handlers/webdav/` 目錄下。由 `ESP3D_WEBDAV_SERVICES_FEATURE` 保護。它操作 `globalFs`，因此透過全域檔案系統抽象層同時涵蓋快閃記憶體與 SD 卡（請參見 [filesystem.md](filesystem.md)）。

### 支援的方法

| HTTP 方法 | 處理常式 | 語意 |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | 下載檔案 |
| `PUT` | `webdav_put_handler` | 上傳／覆寫檔案 |
| `DELETE` | `webdav_delete_handler` | 刪除檔案或空目錄 |
| `MKCOL` | `webdav_mkcol_handler` | 建立目錄 |
| `PROPFIND` | `webdav_propfind_handler` | 列出屬性（`Depth: 0` 或 `Depth: 1`） |
| `PROPPATCH` | `webdav_proppatch_handler` | 屬性更新佔位實作（回傳 200） |
| `OPTIONS` | `webdav_options_handler` | 公告允許的方法 |
| `HEAD` | `webdav_head_handler` | 僅檔案後設資料、不含內文 |
| `MOVE` | `webdav_move_handler` | 重新命名／移動 |
| `COPY` | `webdav_copy_handler` | 複製檔案 |
| `LOCK` | `webdav_lock_handler` | 建議性鎖定（供需要此功能的用戶端使用的佔位實作） |
| `UNLOCK` | `webdav_unlock_handler` | 解除建議性鎖定 |

### 通訊協定強化（a14）

| 處理常式 | 行為 |
|---------|----------|
| `GET` | 不手動設定 `Content-Length`：檔案是以 `httpd_resp_send_chunk()` 串流輸出，因此 httpd 會將回應框成 `Transfer-Encoding: chunked`。兩個標頭同時出現是不合法的（RFC 9112），嚴格的 WebDAV 用戶端會截斷或拒收檔案。 |
| `HEAD` | 成功時：`httpd_resp_send(req, NULL, file_size)`，讓 httpd 發出 `Content-Length` 並附空內文（RFC 9110）。錯誤則以空訊息送出，因為 HEAD 回應不得帶有內文。 |
| `PUT` | `Content-Length` 以 `strtoull()` 解析並完整驗證（不使用 `atoi()`，它會接受垃圾值，且在超過 `INT_MAX` 時溢位）。缺少或無效的值會以 **411 Length Required** 回應，而不是默默建立空檔案。內文不會被排空；WebDAV 標頭帶有 `Connection: close`，因此回應後即關閉連線。 |
| `COPY` | 當來源與目的路徑相同時以 **403** 拒絕（若為 `Overwrite: T`，以 `w` 開啟的目的檔會截斷正在被讀取的來源）。可用空間是在**目的**磁碟區上檢查，該處可能是另一個檔案系統（快閃記憶體 vs SD）。 |
| `MOVE` | 當來源與目的路徑相同時以 **403** 拒絕（覆寫步驟會在重新命名之前先刪除來源）。 |
| `PROPFIND` | 請求路徑會像其他處理常式一樣，經過共用的 `esp3d_webdav_vfs_path_from_req_uri()` 輔助函式：它會解碼 URI，並透過回傳空路徑來拒絕路徑遍歷（`..`、反斜線），此情況以 400 回應。 |

相同路徑的檢查使用 `strcasecmp()`，因為 FAT 不區分大小寫。`http_send_response()` 現在認識 411 狀態碼。

### PROPFIND Depth 處理

在目錄上使用 `Depth: 1` 時，會透過 `globalFs.readdir()` 取得直接子項，並為每個直接子項產生一個 `<D:response>` XML 元素。Infinity depth 或任何不是 `0` / `1` 的值都會被限制為 `1`。每個元素都帶有 `getlastmodified`、`creationdate`、`resourcetype`、`getcontentlength`（僅限檔案）以及 `displayname`。

WebDAV 可以在不重新啟動伺服器的情況下於執行階段切換，方式是呼叫 `webdavActive(fromSettings=true)`，它會重新讀取 `esp3d_webdav_on` 這個 NVS 金鑰。

### PROPFIND 回應流程

```mermaid
sequenceDiagram
    participant Client as WebDAV 用戶端
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: webdavActive() 檢查
    HS->>HS: getAuthenticationLevel 檢查
    HS->>HS: _clearPayload（捨棄 PROPFIND XML 內文）
    HS->>HS: 解析 Depth 標頭，將 infinity 上限設為 1
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat（目錄）
    HS->>Client: 207 Multi-Status + XML 標頭
    HS->>Client: /themes/ 本身的回應元素
    HS->>GFS: opendir("/themes/")
    loop 每個目錄項目
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: 回應元素（分段傳送）
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: XML 頁尾 + 終止用的空值區塊
```

---

## HTTPS / TLS 支援

由 `ESP3D_HTTPS_FEATURE` 控管。在 mbedTLS 之上使用 `esp_https_server`。

### 憑證載入(`_loadCerts`)

```mermaid
flowchart TD
    LC([_loadCerts 被呼叫]) --> FREE[_freeCerts - 釋放任何\n先前載入的緩衝區]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- 失敗 --> NHTTP([return false → 改用 HTTP 備援])
    ACC -- 成功 --> ST{stat server.crt\n與 server.key}
    ST -- 缺少 --> REL[releaseFS] --> NHTTP
    ST -- 找到 --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(size + 1 作為空字串終止字元)"]
    ALLOC -- 失敗 --> FERR[_freeCerts, releaseFS] --> NHTTP
    ALLOC -- 成功 --> READ[fread 憑證緩衝區\nfread 金鑰緩衝區]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([return true → HTTPS 伺服器])
```

- 憑證會儲存在 SPIRAM 中，並在整个伺服器實體的生命週期內持續存在。
- `+1` 的空字元終止符是 mbedTLS PEM 解析器所要求的。
- 若啟動時找不到憑證，伺服器會退回使用純 HTTP，讓使用者可以透過 WebUI 上傳憑證，而不需要序列連線。
- 在 `end()` 或啟動失敗時，`_freeCerts()` 一律會釋放兩個緩衝區，以防止在 `begin()` 重試時發生記憶體洩漏。

### HTTPS 回應標頭

| 標頭 | 值 | 用途 |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS——瀏覽器會自動將日後的 HTTP 請求升級 |
| `Content-Security-Policy` | `upgrade-insecure-requests` | WebUI 的子請求（XHR、WebSocket）會靜默升級為 TLS |

---

## WebSocket 整合

HTTP 服務作為 WebSocket 連線的**傳輸層**。它持有 `httpd` 伺服器控制代碼；WebSocket 服務（請參閱 [websocket_server.md](websocket_server.md)）則持有用戶端狀態。

```mermaid
sequenceDiagram
    participant Browser
    participant HS as ESP3DHttpService (httpd)
    participant WS_UI as esp3dWsWebUiService
    participant WS_DATA as esp3dWsServerDataService

    Browser->>HS: GET /ws\nUpgrade: websocket\nSec-WebSocket-Protocol: webui-v3
    HS->>WS_UI: websocket_webui_handler(req)
    WS_UI-->>Browser: 101 Switching Protocols

    Browser->>HS: GET /wsdata Upgrade: websocket
    HS->>WS_DATA: websocket_data_handler(req)
    WS_DATA-->>Browser: 101 Switching Protocols

    Browser->>HS: TCP 關閉（socketFd N）
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → 分類 socket
    HS->>WS_UI: 若為 WS 或 webui 服務已知的連線，則觸發 onClose(N)
    HS->>WS_DATA: 若為 WS 或 wsdata 服務已知的連線，則觸發 onClose(N)
    Note right of HS: 純 HTTP 的關閉不會被轉發。\n檔案描述符回收防護機制可避免\n誤判為工作階段中斷。
```

Socket 類型分類（`httpd_ws_get_fd_info` 加上檢查各服務的用戶端註冊表）可避免將一般 HTTP 的 `close_fn` 事件轉發給 WebSocket 服務。這點很重要，因為 `httpd` 會重複使用檔案描述子：新的 HTTP 連線可能取得與最近關閉的 WebSocket 相同的 fd。

---

## 串流作用中防護

`isStreamingActive()` 會查詢 `gcodeHostService.getState()`，並在 G-code 串流處於 `processing` 狀態時回傳 `true`。

**對 HTTP 處理器的影響：**
- Flash 與 SD 的**檔案寫入會被立即拒絕**（不會排隊或延後），方式是回傳 `ESP3DUploadError::access_denied`。這可避免 HTTP 上傳 I/O 與 G-code 串流任務在共用的 flash/SD 匯流排上產生爭用。
- 靜態 WebUI 內容的**檔案讀取**會由 PSRAM 快取提供（當 `ESP3D_PSRAM_FEATURE` 啟用時），完全繞過 flash 匯流排。

---

## 常見回應工具函式

所有處理常式都共用 `ESP3DHttpService` 上的這些輔助函式：

| 方法 | 說明 |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | 設定 `User-Agent` 與 `Host` 回應標頭；在 HTTPS 上額外加 HSTS + CSP |
| `sendStringChunk(req, str, autoClose)` | 將以 null 結尾的字串作為單一 chunked 回應區段傳送 |
| `sendBinaryChunk(req, data, len, autoClose)` | 將原始二進位緩衝區作為單一 chunked 區段傳送 |
| `sendBufferChunked(req, data, len)` | 將大型緩衝區切成 `STREAM_CHUNK_SIZE` 大小的區塊，並在每塊之間呼叫 `taskYIELD` |
| `hasArg(req, name)` / `getArg(req, name)` | 讀取已解析至作用中 `PostUploadContext::args` 清單的表單欄位 |
| `pushError(errcode, msg)` | 透過 WebUI WebSocket 廣播 `ERROR:<code>:<msg>\n` |
| `getBoundaryString(req)` | 使用靜態固定大小緩衝區，從 `Content-Type` 標頭中取出 MIME boundary |
| `streamFile(path, req)` | 從 flash 提供檔案，優先順序為 PSRAM 快取、`.br`、`.gz`，最後為未壓縮檔案 |

---

## 完整請求處理範例

```mermaid
sequenceDiagram
    participant Client as 瀏覽器／工具
    participant httpd as ESP-IDF httpd
    participant HS as ESP3DHttpService
    participant AUTH as AuthService
    participant FS as flashFs

    Client->>httpd: GET /files?path=/&action=delete&filename=old.gcode
    httpd->>HS: files_handler(req)
    HS->>HS: httpd_resp_set_http_hdr(req)
    HS->>AUTH: getAuthenticationLevel(req)
    AUTH-->>HS: admin
    HS->>HS: 解析查詢字串（path、action、filename）
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → total、used
    HS->>FS: opendir("/")
    loop 每個目錄項目
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(JSON 片段)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(JSON 尾端)
    httpd->>httpd: send_chunk(NULL, 0)－結束分段傳輸
    httpd-->>Client: 200 OK + JSON 主體
```

---

## 建置設定

### 功能旗標

| CMake 選項 | 啟用時 |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | 註冊 `/ws`；啟動 `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | 註冊 `/wsdata`；啟動 `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | 註冊 12 個 WebDAV 處理函式；啟用萬用字元 URI 比對 |
| `ESP3D_SD_CARD_FEATURE` | 註冊 `/sdfiles`（GET + POST） |
| `ESP3D_UPDATE_FEATURE` | 註冊 POST `/updatefw`；公開 `setUpdateTargetPartition()` |
| `ESP3D_HTTPS_FEATURE` | 使用 `esp_https_server`；啟用憑證載入與安全性標頭 |
| `ESP3D_SSDP_FEATURE` | 註冊 GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | 註冊 GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | 啟用 SPIRAM `_chunk` 緩衝區與 `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | 啟用 session 管理、Basic Auth 與 cookie 處理 |
| `ESP3D_TIMESTAMP_FEATURE` | 在檔案清單的 JSON 回應中加入 `"time"` 欄位 |

### sdkconfig 需求

| 設定鍵 | 最低要求 | 原因 |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | 啟用 WebUI 或 WS 資料時必須為 `y` | `httpd` 中的 WebSocket 升級支援 |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | 啟用 `WEBUI_SERVER_FEATURE` 時 ≥ 1024 | WS 升級標頭（Origin、Sec-WebSocket-Key 等） |

這兩項限制會在編譯時期以 `#error` 指示強制執行。

### 在 `begin()` 時讀取的 NVS 設定

| 設定索引 | 類型 | 用途 |
|---------------|------|---------|
| `esp3d_http_on` | byte（`ESP3DState`） | 啟用／停用 HTTP 服務 |
| `esp3d_http_port` | uint32 | HTTP 監聽連接埠（預設 80） |
| `esp3d_https_port` | uint32 | HTTPS 監聽連接埠（預設 443） |
| `esp3d_webdav_on` | byte（`ESP3DState`） | 啟用／停用 WebDAV（可在執行期透過 `webdavActive(true)` 讀取） |
| `esp3d_ws_on` | byte（`ESP3DState`） | 啟用／停用資料 WebSocket 伺服器 |

---

## 記憶體考量

> 完整的記憶體碎片化處理指南請見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

| 資源 | 大小／配置策略 |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` 位元組 — 靜態 `.bss`（非 PSRAM）或 SPIRAM（PSRAM）。單一緩衝區供所有檔案串流共用，運作期間永不重新配置。 |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` — 依請求填入，於各次上傳之間清空。只包含小型文字欄位。 |
| TLS 憑證與金鑰緩衝區 | 於 SPIRAM 配置，大小為檔案內容 `+1` 位元組。在 `_loadCerts()` 中配置，在 `_freeCerts()` 中釋放（由 `end()` 與任何啟動失敗時呼叫）。 |
| PSRAM 快取項目 | 每個 `CacheEntry::data` 都是獨立的一次 SPIRAM 配置。單一檔案配置失敗時會記錄並跳過；快取會平穩降級而非中止。 |
| WebDAV `response_body` | 每個 PROPFIND 項目以 `std::string` 建置，並立即作為一個區塊輸出。尖峰配置量與單一目錄項目成正比，而非整個清單。 |

---

## 相依性

| 模組 | 關係 |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` 在 WiFi 上線／離線時啟動與停止 HTTP 服務 |
| [wifi.md](wifi.md) | 使用 `esp3dWifiClient.getLocalIpString()` 填入 `Host` 回應標頭 |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` 與 `esp3dWsServerDataService` 共用本模組持有的 `httpd` 伺服器控制代碼 |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` 為所有需驗證的端點管理 session 記錄與憑證驗證 |
| [filesystem.md](filesystem.md) | `globalFs`、`flashFs` 與 `sd` 為各處理函式與 PSRAM 快取提供所有檔案 I/O |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` 提供串流進行中的保護檢查，避免 flash/SD 寫入受到干擾 |
| [ssdp.md](ssdp.md) | `description_xml_handler` 產生 SSDP 裝置描述 XML |
| [mdns.md](mdns.md) | 在網路層獨立註冊；HTTP 服務不直接與 mDNS 互動 |
| [settings.md](settings.md) | 以 NVS 為基礎的連接埠編號、啟用旗標與執行期切換（WebDAV、WS） |


## 設計文件（儲存庫）

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
