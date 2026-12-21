---
title: "WebSocket Server 模組"
---

# WebSocket Server 模組

`websocket_server` 模組在同一個 HTTP 連接埠上，為 ESP3D-X 手持控制器提供兩個彼此獨立的 WebSocket 端點。它屬於**伺服器端**的傳輸方式 —— 與用於 CNC 連線、對外輸出的 [websocket_client.md](websocket_client.md) 不同。這兩個端點合在一起，讓遠端以瀏覽器為基礎的 WebUI 與外部工具（PC utilities、檔案管理員）能夠同時透過 WiFi 與手持控制器溝通。

> **建置保護：** 這兩個服務由編譯時旗標各自獨立控制。
> - `ESP3D_WEBUI_SERVER_FEATURE` → 啟用 `ESP3DWebUiService`（`/ws`）
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → 啟用 `ESP3DWsDataService`（`/wsdata`）
>
> 兩者都需要 WiFi 與 HTTP 伺服器（`ESP3DHttpService`）正在執行。功能相容性的限制請參見 [Network\_&\_Web\_Services.md](Network_and_Web_Services.md)。

---

## 架構總覽

```
ESP3DHttpService (esp_httpd)
  │
  ├── /ws    URI handler ──► ESP3DWebUiService   (subprotocol: webui-v3)
  │                                 │
  │                          inherits from
  │                                 │
  └── /wsdata URI handler ──► ESP3DWsDataService  (subprotocol: esp3d-v1)
                                    │
                             inherits from
                                    │
                            ESP3DWsService  (base class)
                                    │
                          ┌─────────┴──────────┐
                          │                    │
                   esp3dCommands        ESP3DAuthenticationService
                  (message routing)       (session management)
```

### 端點總覽

| 端點 | 類別 | 子通訊協定 | 訊框模式 | 檔案傳輸 |
|----------|-------|-------------|-------------|---------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT（命令、通知）· BINARY（原始 CNC 串流） | 否 |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT（ESP 命令、G-code）· BINARY（V1 上傳／下載） | **是** |

---

## 類別階層

### `ESP3DWsService` — 基礎

```
class ESP3DWsService
  Public:
    begin(config)          → bool           // allocate client pool, record server handle
    handle()                                // periodic zombie purge
    end()                                   // disconnect all clients, free memory
    http_handler(req)      → esp_err_t      // single URI handler entry point
    process(msg)                            // outbound: broadcast or unicast message
    onOpen(req)            → esp_err_t      // virtual — called on WS upgrade
    onMessage(req)         → esp_err_t      // virtual — called on DATA frame
    onClose(fd)            → esp_err_t      // virtual — called on disconnect
    pushMsgToRxQueue(...)  → bool           // inbound: authenticate + dispatch to command pipeline
    pushMsgTxt(fd, msg)    → esp_err_t      // unicast text frame
    pushMsgBin(fd, msg)    → esp_err_t      // unicast binary frame
    BroadcastTxt(msg)      → esp_err_t      // text to all connected clients
    BroadcastBin(msg)      → esp_err_t      // binary to all connected clients
    clientsConnected()     → uint
    getClientSocketId(i)   → int            // fd of slot i, or -1 (mutex-protected snapshot)
    purgeZombieClients()                    // drop stale lwIP fds
    revoke(fd)                              // [ESP500]LOGOUT: stop broadcast data to fd (AUTHENTICATION)
  Protected:
    processTextFrame(fd, buf, len)          // buffer accumulation + line-flush to rx queue
    socketLevel(fd, has_session)            // per-line / per-frame level (AUTHENTICATION)
    setHttpSession(fd, id) / getHttpSession(fd, out)   // /ws: HTTP session the socket was opened with
    setAuthorized(fd, bool)                 // outbound filtering state
    checkSessions()                         // once a second from handle()
```

### `ESP3DWebUiService` — `/ws` 端點

```
class ESP3DWebUiService : public ESP3DWsService
  process(msg)              // override: broadcast/unicast to WebUI clients
  pushNotification(msg)     // wrap as NOTIFICATION:<msg> TEXT frame, send with pushText()
  pushText(msg)             // TEXT to every /ws client (session checked per recipient)
  handle()                  // base handle() + close sockets whose HTTP session is gone
  onOpen(req)               // override: check HTTP session, register client, send currentID/activeID frames
  onMessage(req)            // override: accept TEXT commands + forward raw binary stream
  Private:
    hasValidSession(fd)     // AUTHENTICATION: true if the HTTP session is valid, else closes fd
```

全域實體：`esp3dWsWebUiService`

### `ESP3DWsDataService` — `/wsdata` 端點

```
class ESP3DWsDataService : public ESP3DWsService
  onOpen(req)               // override: register client, send welcome TEXT frame
  onMessage(req)            // override: route TEXT → base processTextFrame,
                            //           BINARY → V1 opcode dispatch
  onClose(fd)               // override: abortTransfer() then base onClose
  Private:
    _transfer               // ESP3DWsTransferInfo — single in-progress transfer slot
    handleStatusRequest()
    handleUploadStart()
    handleUploadPacket()
    handleUploadEnd()
    handleDownloadStart()
    handleDownloadPacketAck()
    handleDownloadEndAck()
    handleNak()
    handleCommand()
    refuseGuestFrame()      // AUTHENTICATION: status L reply to a guest binary frame
    sendFrame()
    sendDownloadPacket()
    abortTransfer()
```

全域實體：`esp3dWsServerDataService`

---

## 核心資料結構

### `ESP3DWebSocketConfig`

傳遞給 `ESP3DWsService::begin()`，用於初始化一個服務實體。

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

每個已連線的用戶端佔用一個插槽，在 `begin()` 時以平坦陣列配置。

```c
struct ESP3DWebSocketInfos {
    int                     socket_id;    // lwIP fd; -1 = slot free
    struct sockaddr_storage source_addr;  // IPv4-in-IPv6 address filled on connect
    char                   *buffer;       // per-client receive accumulation buffer
    uint                    buf_position; // current write position in buffer
    // Only present when ESP3D_AUTHENTICATION_FEATURE is enabled:
    char session_id[25];       // /wsdata: session OWNED by the socket (pwd= login), cleared on close
    char http_session_id[25];  // /ws: HTTP cookie session the socket was opened with,
                               // REFERENCED (never cleared on close); the socket is
                               // closed as soon as that session is no longer valid
    bool authorized;           // /wsdata outbound filtering: broadcast data only when true
    uint32_t last_rx_ms;       // last received line / frame (stream inactivity timeout)
};
```

`authorized` 是快取副本，每收到一行或一個訊框就會更新，因為傳送路徑（`process()`，也由記錄任務中的 WebSocket 記錄後端使用）絕不可呼叫驗證服務：該服務在持有互斥鎖時會寫入記錄，因此這個呼叫可能導致死結。

> **記憶體：**每個插槽在 `begin()` 時會進行兩次堆積配置——陣列元素與接收緩衝區。這些都發生在啟動階段，Heap 碎片化之前。處於藍牙模式的 ESP32 可能只剩少至 10 KB 的可用記憶體；建議使用較小的 `max_clients` 值。請參照專案的 `docs/guides/esp32_memory_constraints.md` 指南。

### `ESP3DWsTransferInfo`

由 `ESP3DWsDataService` 擁有。追蹤單一作用中的檔案傳輸。

```c
struct ESP3DWsTransferInfo {
    ESP3DWsTransferState state;   // idle | uploading | downloading
    int      client_fd;           // fd of the transferring client (-1 = none)
    FILE    *file;                // open file handle
    uint32_t total_size;          // declared by client (upload) or from stat (download)
    uint32_t processed_bytes;     // bytes written (upload) or sent (download)
    uint32_t last_packet_id;      // last successfully handled packet id
    char full_path[512];          // ESP3D_WS_TRANSFER_PATH_MAX — path + '/' + filename
};
```

---

## 元件詳細資訊

### 基礎服務 — `ESP3DWsService`

**檔案：** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

基礎類別提供兩個端點共用的所有基礎設施。

#### 生命週期

`begin()` 會驗證設定、配置 `_max_clients` 個槽位及其接收緩衝區，並將服務標記為已啟動。`end()` 會對每個已連線的客戶端觸發關閉、清除此執行個體所屬客戶端類型的驗證工作階段，並釋放所有配置的資源。`end()` 具冪等性——在已停止的服務上呼叫是安全的。

#### 鎖定機制（a14）

`_clients[]` 由三個任務使用：httpd 任務（`onOpen()` / `onMessage()` / `onClose()`）、網路服務任務（`handle()` → `purgeZombieClients()`、`closeClients()`）以及命令派送任務（`process()` → `BroadcastTxt()`、`pushMsgTxt()`，由 HTTP 處理常式呼叫）。它由 `_clients_mutex` 保護，這是一個一般的非遞迴 pthread 互斥鎖：

- 每個槽位的讀取或變更都在互斥鎖保護下進行；
- 網路呼叫（`httpd_ws_send_frame_async`、`httpd_sess_trigger_close`、`httpd_ws_get_fd_info`、`getpeername`）絕不在持有鎖時進行：槽位狀態（fd）會在鎖下複製，傳送或關閉在鎖外進行，之後再重新取得鎖以重新驗證或釋放；
- 廣播在鎖下取得每個槽位的 fd，並在鎖外傳送；`onClose()` 在釋放槽位前會在鎖下檢查 `socket_id == fd`，因此被回收的 fd 絕不會釋放錯誤的工作階段；
- 在互斥鎖下呼叫的回呼不會再進入此類別。

只需要 fd 時請使用 `getClientSocketId(index)`：從 `getClientInfos()` 取得的原始 `ESP3DWebSocketInfos*` 在鎖釋放後就不安全了。驗證服務一律在不持有此鎖的情況下呼叫（它有自己專屬的鎖）。

#### 客戶端池

`ESP3DWebSocketInfos` 的平坦陣列，socket id 初始值為 `-1`（空閒）。`addClient()` 會佔用第一個空閒槽位，並透過 `getpeername()` 記錄對端的 IP 位址。`onClose()` 會將槽位重設為空閒。當 `getFreeClientIndex()` 找不到空閒槽位時，新連線會立即透過 `httpd_sess_trigger_close()` 被拒絕。

#### 清除殭屍連線

`purgeZombieClients()` 會針對每個已佔用的槽位呼叫 `httpd_ws_get_fd_info()`。任何不再標記為 `HTTPD_WS_CLIENT_WEBSOCKET` 的 fd 都會透過 `onClose()` 移除。此函式會由 `handle()` 週期性呼叫，也會在每次單播或廣播傳送前視情況呼叫，避免過期的 fd 在池中累積。

#### HTTP 處理常式

`http_handler()` 是註冊給 `esp_httpd` 的唯一 URI 回呼。派送邏輯：

- 帶有有效 `Upgrade: websocket` 標頭的 `HTTP_GET` → `onOpen()`
- 缺少該標頭的 `HTTP_GET` → `400 Bad Request`（拒絕以一般 HTTP 存取 WS URI）
- 任何其他方法（已建立連線的 IDF DATA 事件）→ `onMessage()`

#### 訊框接收

`onMessage()` 會以長度 0 呼叫 `httpd_ws_recv_frame()` 來探查待處理的訊框類型，依序重試：TEXT、BINARY、PING、PONG、CLOSE。在 IDF 5.4 上，當探查的類型不符時會回傳 `ESP_ERR_INVALID_STATE`——迴圈會逐一嘗試各種類型直到成功為止。空的 `content_len` 會以 `ESP_FAIL` 拒絕，以避免 IDF 5.4 上出現的緊密回呼迴圈。超過 `ESP3D_WS_RECV_FRAME_BUF_SIZE` 的訊框會改用堆積配置，若配置失敗則記錄 OOM 訊息。

#### 文字訊框累積

`processTextFrame()` 在客戶端互斥鎖的保護下，逐位元組將資料複製到各客戶端的緩衝區。遇到 `\n`、`\r` 或緩衝區已滿時，會將累積的內容輸出到 `pushMsgToRxQueue()` 並重設位置。只要每一行都有終止字元，命令就能跨多個 WebSocket 訊框。`ESP3DWebUiService::onMessage()` 現在使用同一個函式，而非自己複製的迴圈。

**即時命令（a4）。** 即時命令的判定就是在這裡、在接收的當下完成的，gcode 主機端永遠不會重新推導。在一行的開頭（緩衝區為空）時，若某個位元組使 `esp3d_rx_is_line_start_realtime()` 為真（`?`、`!`、`~`、`0x18`，以及在 CNC 目標上還包含延伸範圍 `0x80`–`0xFF`，但排除 UTF-8 前導位元組 `0xC2`–`0xF4`），它會立刻單獨被推送出去並帶有 `realtime = true`，不必等待結束字元；在一行之內它則屬於資料。文字訊框是 UTF-8，因此瀏覽器會把即時位元組 `0x80`–`0xA4` 以 `C2 xx` 配對的形式送出：當緩衝區中只有 `0xC2`，且 `xx` 是**其訊框的最後一個位元組**時（`esp3d_rx_is_utf8_realtime_pair()`，同一個訊框或下一個訊框），`0xC2` 會被丟棄，而 `xx` 會以 realtime 推送出去。若此配對之後在同一個訊框中還有其他內容，該配對就屬於文字（`¡Hola`、`£5`）。與 ESP3D 共用的規則：WebSocket 規格 V1，「Realtime commands」（[websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)）。

#### 傳送輔助函式

`pushMsgTxt()` 與 `pushMsgBin()` 使用 `httpd_ws_send_frame_async()`。傳送失敗會記錄一則警告，但**不會**關閉 socket —— 在並行 HTTP 上傳負載下發生的暫時性傳送失敗，不可以中斷 WebUI 連線。

#### 廣播

`BroadcastTxt()` / `BroadcastBin()` 會走訪所有已佔用的 slot，並呼叫對應的單播傳送函式。`ignore` fd 參數（預設為 `-1`）會排除某一個連線，通常用來避免把訊息再回傳給它的傳送者。

---

#### `pushMsgToRxQueue()` — 傳入訊息路由

這是 WebSocket 傳輸與韌體命令管線之間的邊界。

```
Incoming TEXT line (flushed from processTextFrame)
  │
  ▼
ESP3DClient::rxAdmit()  — low-memory admission; a refused line is dropped
  │
  ▼
[ESP3D_AUTHENTICATION_FEATURE enabled]  — checked on EVERY line
  socketLevel(fd) → session valid? level (inactivity timer restarted)
                    session gone?  guest, slot session cleared
  no session → extract pwd= param → getAuthenticatedLevel()
  guest?
    not an ESP command → send AUTH_REQUIRED_MSG, return false
    ESP command        → dispatched (each command checks its own level;
                         this is how a guest logs in or reads [ESP500])
  not guest and no session → create session id + createRecord()
                             (ERROR_MSG if it fails), setAuthorized(true)
  pwd= on an ESP command with a session → authorized follows that level
[no auth feature] → authentication_level = admin
  │
  ▼
ESP3DClient::newMsg()
  Set:  origin         = authClientType()
                          webui_websocket  (for /ws)
                          websocket_server (for /wsdata)
        target         = stream
        type           = unique
        request_id.id  = socket fd
  │
  is_esp_command(msg)?
    yes → target = command
  │
  ▼
esp3dCommands.process(msg)
```

回應會透過 `process()` 非同步返回。傳給單一 fd 的訊息（`msg->request_id.id`，也就是其自身命令的回應）一律會傳給該 fd。廣播（`request_id.id == 0`）在有驗證的情況下，只會傳給處於 `authorized` 狀態、且在串流逾時內曾收到資料的 socket（`getStreamSessionTimeout()`、`[ESP510]STREAM=`，0 = 永不過期）；沒有驗證時則為 `BroadcastTxt()`。此篩選只會取得 slots 鎖，絕不會取得驗證服務。

`handle()` 每秒呼叫一次 `checkSessions()`：記錄已消失的 socket（被移出、或在他處被清除）會失去 `authorized`。`revoke(fd)`（由 `[ESP500]LOGOUT` 呼叫）會立即中斷它。

完整模型請參見 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

### WebUI 服務 — `ESP3DWebUiService`

**檔案：** `main/modules/websocket_server/esp3d_webui_service.h`
**編譯守衛：** `ESP3D_WEBUI_SERVER_FEATURE`

延伸基底類別，供面向瀏覽器的端點使用。

| 方法 | 用途 |
|--------|---------|
| `onOpen()` | 在有驗證的情況下，會先要求來自 `ESPSESSIONID` cookie 的有效且非訪客的 HTTP 工作階段（`/ws` 承載的是機器串流），否則拒絕升級。此檢查會在取代先前客戶端**之前**執行，因此訪客永遠無法把已驗證的頁面踢掉。接著註冊該客戶端、以 `setHttpSession()` 儲存 cookie 工作階段，並傳送 `currentID` 與 `activeID` 同步訊框，讓瀏覽器能協調哪個分頁持有作用中的工作階段。 |
| `onMessage()` | 接受來自瀏覽器的 TEXT 命令（委派給 `processTextFrame()`）；將傳入的 BINARY 訊框以原始 CNC 串流位元組原樣轉送，不做任何修改。`PING` 檢查的是該 socket **開啟時**所用的工作階段（而非 PING 中指定的 id）；若該工作階段已不存在就關閉 socket，否則此 PING 算為一次活動，且回應會給出剩餘時間。 |
| `process(msg)` | 接收來自韌體流程的回應；當 `msg->request_id.id == 0` 時廣播，否則單播給特定的 fd。在有驗證的情況下，工作階段是在資料離開的當下依每個接收者檢查（`hasValidSession()`），因此在登出或逾時與串流結束之間不存在空窗期。 |
| `pushText(msg)` | 將 TEXT 傳給每個 `/ws` 客戶端，並套用相同的依接收者工作階段檢查（無驗證時為 `BroadcastTxt()`）。由 `pushNotification()` 與 HTTP 上傳錯誤路徑（`pushError()`）使用。 |
| `pushNotification(msg)` | 將 `msg` 包裝為 `NOTIFICATION:<msg>` TEXT 訊框，並用 `pushText()` 傳送。由 `[ESP600]` 命令處理常式呼叫。 |
| `handle()` | 先執行基底 `handle()`，然後（在有驗證時）每秒關閉每個 HTTP 工作階段已消失的 socket：WebUI 登出、`[ESP510]HTTP=` 逾時到達。`hasValidSession()` 為唯讀：傳出的資料與此檢查都不會讓工作階段保持存活。 |

完整的 `/ws` 文字訊框詞彙（`currentID`、`activeID`、`PING`/`PONG`、`NOTIFICATION`、`ERROR`、`SENSOR`）請參見 `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1。

---

### 資料服務 — `ESP3DWsDataService`

**檔案：** `main/modules/websocket_server/esp3d_ws_data_service.h`
**編譯守衛：** `ESP3D_WS_SERVER_SERVICE_FEATURE`

延伸基底類別，加入用於檔案上傳與下載的 **ESP3D Binary Protocol V1**。此 socket 上的 TEXT 訊框仍透過繼承而來的 `processTextFrame()` 路徑承載 ESP 命令與 G 程式碼 —— 兩種訊框類型在同一條連線上了多工傳輸。

#### 主要常數

| 常數 | 值 | 說明 |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | 每個二進位訊框的最大資料酬載位元組數 |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | 傳輸訊框中檔案路徑的最大長度 |
| `WS_BINARY_PROTOCOL_V1` | 1 | 在 RS 閒置回應中傳回的通訊協定版本位元 |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | 註冊的 URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | 在此端點協商的 WebSocket 子通訊協定 |

#### 二進位訊框標頭

所有 V1 二進位訊框共用固定的 4 位元組標頭：

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### 二進位協定操作碼

| 操作碼 | 方向 | 意義 |
|--------|-----------|---------|
| `SR` | 客戶端 → ESP | 狀態請求 |
| `RS` | ESP → 客戶端 | 狀態回應 |
| `SU` | 客戶端 → ESP | 開始上傳（路徑 + 檔案名稱 + 總大小） |
| `US` | ESP → 客戶端 | 上傳開始 ACK |
| `UP` | 客戶端 → ESP | 上傳資料封包（4 位元組封包 id + 資料） |
| `PU` | ESP → 客戶端 | 上傳封包 ACK（狀態位元組 + 4 位元組封包 id） |
| `EU` | 客戶端 → ESP | 上傳結束 |
| `UE` | ESP → 客戶端 | 上傳結束 ACK |
| `SD` | 客戶端 → ESP | 開始下載（路徑 + 檔案名稱） |
| `DS` | ESP → 客戶端 | 下載開始 ACK + 檔案大小 |
| `DP` | ESP → 客戶端 | 下載資料封包（4 位元組封包 id + 資料） |
| `PD` | 客戶端 → ESP | 下載封包 ACK |
| `ED` | ESP → 客戶端 | 下載結束 |
| `DE` | 客戶端 → ESP | 下載結束 ACK |
| `NK` | 兩者皆可 | NAK / 重傳請求 |
| `CM` | 客戶端 → ESP | 命令位元組 — `A`（0x41）= 中止 |

#### 負載中使用的狀態位元組

| 位元組 | 十六進位 | 使用於 | 意義 |
|------|-----|---------|---------|
| `O` | 0x4F | US、PU、UE、DS、RS | 閒置 / 正常 |
| `E` | 0x45 | US、PU、UE、DS、RS | 錯誤 |
| `B` | 0x42 | US、DS、RS | 忙碌（另一個傳輸進行中） |
| `A` | 0x41 | UE、RS | 已中止 |
| `U` | 0x55 | RS 負載 | 上傳進行中 |
| `D` | 0x44 | RS 負載 | 下載進行中 |
| `L` | 0x4C | RS、US、UE、DS、PU | 需要登入（已啟用驗證、socket 未通過驗證），與 ESP3D 相同 |

#### 二進位訊框與身分驗證（a14）

啟用驗證時，每個二進位訊框在任何分派之前，都會先經過與 TEXT 相同的工作階段門檻（`socketLevel()`），因此訪客永遠無法觸及處理常式。被接受的訊框會重新起算工作階段的不活動逾時，因此長時間的上傳或下載不會在中途逾時。訪客訊框會由 `refuseGuestFrame()` 回覆，其對應方式與 ESP3D 相同：

| 請求 | 回覆 |
|---|---|
| `SR` | `RS` `L`（沒有版本位元組：這是拒絕，而非能力探索） |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + 封包 id（缺少時為 `0xFFFFFFFF`） |
| `PD`、`DE`、`NK`、`CM`、未知 | 不回覆，忽略 |

如果該訪客是進行中傳輸的擁有者（它失去了工作階段：登出、密碼錯誤、逾時），則會中止該傳輸，而不是保留檔案與忙碌狀態。

#### 傳輸狀態機

同一時間只有一個傳輸處於作用中。當已有傳輸進行時，第二個客戶端嘗試啟動會在 ACK 中收到 `B`（忙碌）。

```
               ┌─────────────────────────────────────┐
               │              idle                   │
               │  SR → RS(O + version byte = 1)      │
               └──────┬───────────────┬──────────────┘
                      │               │
              SU received         SD received
              send US(O)          send DS(O) + file size
                      │               │
             ┌────────▼──┐    ┌───────▼────────┐
             │ uploading │    │  downloading   │
             │           │    │                │
             │ UP → PU   │    │  PD → send DP  │
             │  (O or E) │    │                │
             └─────┬─────┘    └──────┬─────────┘
                   │                 │
    EU / CM(A) / error / disconnect  │
    ────────────────────────────►    │
                                     │
             ED / CM(A) / error / disconnect
             ──────────────────────────────►
                                           idle
```

`abortTransfer()` 會關閉已開啟的檔案控制代碼、將 `_transfer.state` 重設為 `idle`，並清除 `_transfer.client_fd`。它會在以下情況被呼叫：
- `onClose()` — 傳輸進行中時中斷連線的客戶端
- `handleCommand()` — 客戶端傳送 `CM A`（中止命令）
- 二進位工作階段閘門 — 傳輸擁有者遺失了它的工作階段

在上傳結束時，若檔案是由 WebUI PSRAM 快取提供，`webUiPsramCache.invalidate(full_path)` 會丟棄已過期的快取副本（其他情況則不做任何事，請參見 [http_service.md](http_service.md)）。

若要檢視完整的逐影格時序、RS 負載配置、能力探索交握以及測試說明，請參閱 `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2。

---

## 連線生命週期

```
Client                        ESP3DHttpService / ESP3DWsService
  │                                       │
  │── HTTP GET /ws (Upgrade: websocket) ──►│
  │                                        │ http_handler() → onOpen()
  │                                        │   addClient(fd)
  │                                        │   getpeername() → record peer IP
  │◄── 101 Switching Protocols ────────────│
  │◄── TEXT: welcome frame ────────────────│  WebUiService: currentID + activeID
  │                                        │  DataService:  "Welcome to ESP3D-X V…"
  │                                        │
  │── TEXT: [ESP720]\n ────────────────────►│
  │                                        │ onMessage() → processTextFrame()
  │                                        │   buffer → flush on \n
  │                                        │   pushMsgToRxQueue()
  │                                        │     authenticate / look up session
  │                                        │     esp3dCommands.process(msg)
  │◄── TEXT: response ─────────────────────│ process(response_msg) → pushMsgTxt(fd)
  │                                        │
  │── BINARY: SR (DataService only) ───────►│
  │◄── BINARY: RS(O, version=1) ───────────│
  │                                        │
  │── WS CLOSE ────────────────────────────►│
  │                                        │ onClose(fd)
  │                                        │   abortTransfer() if uploading/downloading
  │                                        │   clearSession(session_id)  [if auth enabled]
  │                                        │   free slot (_clients[i].socket_id = -1)
```

## 驗證整合

啟用 `ESP3D_AUTHENTICATION_FEATURE` 時：

1. **`/ws`（WebUI）：** 只有在具備有效且非訪客的 HTTP cookie 工作階段時，才會接受該通訊端。它會參照該工作階段（`http_session_id`），並在工作階段不再有效時立即關閉（每次傳送時檢查，以及每秒檢查一次）。因此，登出 WebUI 或執行 `[ESP510]HTTP=` 都會關閉資料流。
2. **`/wsdata`：** 用戶端以一行 `pwd=<password>` 登入。`pushMsgToRxQueue()` 會透過 `getAuthenticatedLevel()` 取得層級，成功時呼叫 `createRecord()`；工作階段 id 會儲存於 `ESP3DWebSocketInfos::session_id`。
3. 層級會在**每一**行與二進位框架（`socketLevel()`）上檢查，而不只檢查第一行。工作階段已消失（不活動逾時 `[ESP510]STREAM=`、登出、密碼錯誤）會使該通訊端變回訪客，而新的 `pwd=` 會開啟一個新的工作階段。訪客只能傳送 ESP 命令。
4. 廣播資料只會傳送到已授權的通訊端（`authorized` 旗標、資料流逾時）；針對某個通訊端本身命令的回應一律會傳送。`[ESP500]LOGOUT` 會呼叫 `revoke(fd)`。
5. `onClose()` 會為其持有的工作階段呼叫 `clearSession(session_id)`。`end()` 會呼叫 `clearSessions(authClientType())`，在服務停止時清除殘留記錄，而不影響其他服務的工作階段。`/ws` 的 HTTP 工作階段絕不會在此被清除（它屬於 WebUI 頁面）。
6. 這兩個服務會註冊在不同的 `ESP3DClientType` 值之下 — `/ws` 使用 `webui_websocket`，`/wsdata` 使用 `websocket_server` — 因此它們的記錄彼此獨立，永不衝突。

完整模型：[esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

## 與 HTTP 服務的整合

`ESP3DWsService` 並**不會**開啟自己的 TCP 通訊端。它向 `ESP3DHttpService` 借用 `httpd_handle_t`，並針對其註冊 URI 處理常式。`ESP3DHttpService::begin()` 會建構 `ESP3DWebSocketConfig` 結構，並在 HTTP 伺服器啟動之後，對每個 WebSocket 服務呼叫 `begin()`。

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

實際影響：

- 兩個 WebSocket 端點都與 HTTP 共用相同的 TCP 連接埠（預設為 80）。
- 停止 `ESP3DHttpService` 會隱式終止所有 WebSocket 連線。
- WebSocket 連線會占用 `esp_httpd` 的 `max_open_sockets`，與 HTTP 用戶端共用。

---

## 建置設定

| CMake 選項 | C 巨集定義 | 影響 |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | 編譯 `ESP3DWebUiService`，註冊 `/ws` 處理常式 |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | 編譯 `ESP3DWsDataService`，註冊 `/wsdata` 處理常式 |
| `SOCKET_CLIENT_SERVICE` ON | — | 與任一 WS 伺服器選項**互斥** — `cmake/sanity_check.cmake` 會報錯 |

> `sanity_check.cmake` 會拒絕同時使用 `WS_SERVER_SERVICE` 或 `WEBUI_SERVER` 與 `SOCKET_CLIENT_SERVICE` 的建置。這兩種 CNC-over-WiFi 傳輸模型（TCP socket 用戶端與 WebSocket 伺服器）在無 PSRAM 的開發板上無法安全地共用 lwIP 堆疊。

---

## 重要常數

| 符號 | 預設值 | 說明 |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | 每個用戶端的文字累積緩衝區，在 `begin()` 時依插槽配置一次 |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | 靜態接收訊框緩衝區；超過此大小的訊框會改用堆積配置 |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | 每個封包的二進位上傳／下載載入位元組數 |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | 傳輸訊框中檔案路徑的最大長度 |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | 為資料端點註冊的 URI |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | 在 `/wsdata` 上协商的 WebSocket 子通訊協定 |

---

## 相關文件

| 文件 | 關係 |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | 對外輸出的 WebSocket 用戶端 — 將手持控制器連接到遠端 CNC WebSocket 伺服器；同層的傳輸模組 |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | 上層模組總覽，涵蓋所有網路傳輸方式與功能旗標的相容性 |
| [network.md](network.md) | `ESP3DNetwork` 協調器，負責啟動 HTTP 服務，因而啟動這些 WS 端點 |
| [wifi.md](wifi.md) | WiFi 用戶端／AP — 任何 WebSocket 伺服器運作的先決條件 |
| [socket_server.md](socket_server.md) | 原始 TCP socket 伺服器 — 在不需要 HTTP 額外開銷的情況下連接工具的另一種 WebSocket 替代方案 |
| [esp3d_core.md](esp3d_core.md) | 整個傳入路由路徑中所使用的 `ESP3DClient` / `ESP3DMessage` 型別 |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()` — 由 `pushMsgToRxQueue()` 呼叫的命令分派器 |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | **權威**的逐訊框 V1 二進位通訊協定參考、`/ws` 文字詞彙、能力探索時序與測試說明 — 在實作用戶端之前請先閱讀 |


## 設計文件（儲存庫）

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
