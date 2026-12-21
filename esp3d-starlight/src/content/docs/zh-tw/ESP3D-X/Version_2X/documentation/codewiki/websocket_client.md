---
title: "WebSocket Client 模組"
---

# WebSocket Client 模組

> **範圍：** `main/modules/websocket_client/` + `components/esp_websocket_client/` —— 用於 CNC 通訊的主動輸出 WebSocket 傳輸
> **建置旗標：** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **最後更新：** 2026-09-03

---

## 總覽

WebSocket client 模組提供一種主動輸出的 WebSocket（WS/WSS）傳輸，可將手持控制器直接連接到執行 FluidNC 或 grblHAL 的 CNC 控制器。它是四種彼此獨立的 CNC 傳輸方式（序列、BT 序列、BT BLE、WebSocket/TCP Socket）之一，並在建置階段由 `ESP3D_WS_CLIENT_SERVICE_FEATURE` 控制是否啟用。

本模組與 TCP Socket Client（`ESP3D_SOCKET_CLIENT_FEATURE`）為**互斥**關係 —— 兩者皆負責「輸出 TCP 連線至 CNC」的相同角色；一次只能編入其中一個（`cmake/sanity_check.cmake` 會強制執行此規則）。

| 傳輸方式 | 來源檔案 | CNC 連線 | 備註 |
|---|---|---|---|
| 序列 UART | `esp3d_serial_client.*` | UART | 一律可用 |
| BT 序列（SPP） | `esp3d_bt_serial_client.*` | 經典 BT | 與 WiFi 互斥 |
| BT BLE（GATT） | `esp3d_bt_ble_client.*` | BLE | 與 WiFi 互斥 |
| Socket Client（TCP） | `esp3d_socket_client.*` | WiFi TCP | 與本模組互斥 |
| **WebSocket Client** | `esp3d_websocket_client.*` | **WiFi WS/WSS** | **本模組** |

高階的連線流程與狀態可觀察性語意，請參見 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)；完整的建置排除矩陣請參見 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2。

---

## 檔案結構

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**全域單例**（定義於 `esp3d_websocket_client.cpp`）：

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## 類別階層

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` 提供：
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` — 高優先權 → 雙端佇列前端，一般 → 後端
- `setRxMutex()` / `setTxMutex()` — 佇列執行緒安全勾點
- `newMsg()` / `deleteMsg()` / `setDataContent()` — `ESP3DMessage` 生命週期

---

## 內部型別

### `WsChunk`（匿名命名空間，`.cpp`）

固定大小的結構，透過 FreeRTOS chunk 佇列從 WS 事件回呼傳遞到 RX 任務。可避免在 ISR 內容的回呼中進行動態記憶體配置。

```cpp
struct WsChunk {
  uint16_t len;
  uint8_t  data[ESP3D_WS_CLIENT_CHUNK_MAX];   // 128 bytes (tasks_def.h)
};
```

### `ESP3DWebsocketClientState`（`uint8_t` 列舉，`.h`）

```cpp
enum class ESP3DWebsocketClientState : uint8_t {
  disconnected = 0,
  connected,
};
```

### `ESP3DWebSocketSubprotocol`（`uint8_t` 列舉，`.h`）

```cpp
enum class ESP3DWebSocketSubprotocol : uint8_t {
  none     = 0,   // No Sec-WebSocket-Protocol header
  webui_v3 = 1,   // "webui-v3" — FluidNC WebUI v3 binary machine stream
  esp3d_v1 = 2,   // "esp3d-v1"
  arduino  = 3,   // "arduino"
};
```

### 主要的私有欄位

| 欄位 | 類型 | 用途 |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | IDF WebSocket 傳輸層的控制代碼 |
| `_state` | `ESP3DWebsocketClientState` | 已連線 / 未連線 |
| `_host[64]` | `char[]` | CNC 主機名稱或 IP（已移除通訊協定前綴） |
| `_path[32]` | `char[]` | WS 路徑（例如 `/ws`，預設為 `/`） |
| `_uri[128]` | `char[]` | 組裝後的 URI（`ws[s]://host:port/path`） |
| `_port` | `uint32_t` | CNC WebSocket 連接埠 |
| `_started` | `bool` | 從 `begin()` 成功到 `end()` 之間為 true |
| `_isRunning` | `bool` | 控制 RX 任務迴圈 |
| `_xHandle` | `TaskHandle_t` | RX 任務控制代碼；任務結束時設為 `nullptr` |
| `_chunk_queue` | `QueueHandle_t` | ISR 安全佇列：事件回呼 → RX 任務 |
| `_buffer` | `char*` | 行組裝緩衝區（堆積記憶體，於 `begin()` 中配置） |
| `_buffer_pos` | `size_t` | `_buffer` 中的寫入游標 |
| `_rx_timeout_ms` | `uint64_t` | 最後收到資料區塊的時間戳記（驅動 flush 計時器） |
| `_last_data_received_ms` | `uint64_t` | 最後收到 CNC 資料的時間戳記（驅動閒置檢查） |
| `_last_ping_time_ms` | `uint64_t` | 最後一次 ping 的時間戳記（限制 `?\n` 的傳送頻率） |
| `_init_command_sent` | `bool` | 防止同一連線重複傳送 GCode 初始化命令 |
| `_requires_explicit_connect` | `bool` | 設定時，`begin()` 會跳過自動啟動 |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | 作用中的子通訊協定選擇 |

---

## 建置設定

在 `CMakeLists.txt` 中啟用：

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` 會將其轉換為 `ESP3D_WS_CLIENT_SERVICE_FEATURE` 前置處理器巨集。它也會在**任一**（TCP socket 用戶端**或** WebSocket 用戶端）啟用時設定 `ESP3D_IP_CNC_CLIENT_FEATURE`；該巨集會控管共用的網頁介面（伺服器掃描、設定、輸出選擇）。

`cmake/sanity_check.cmake` 禁止以下組合：
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — 兩種互相衝突的 CNC-over-WiFi 傳輸方式。
- `WS_CLIENT_SERVICE` + 任何藍牙傳輸方式 — 硬體層級的互斥（目標開發板上沒有 PSRAM）。

---

## 生命週期

### 連線狀態機

```
[firmware start / end()]
        │
        ▼
   Unconfigured
        │
        ├── feature OFF or no addr/port ──────► Disabled   (begin() → true, no-op)
        │
        ├── _requires_explicit_connect set ───► WaitingConnect
        │                                            │
        │                                       connect() called
        │                                            │
        └── all settings present ───────────────────┤
                                                     ▼
                                                  Starting
                                                     │
                                         chunk queue + buffer allocated
                                         esp_websocket_client init + start OK
                                         RX task spawned
                                                     │
                                                     ▼
                                                  Running  ◄──────────────────────────┐
                                              (RX task loop)                           │
                                                     │                                 │
                            WEBSOCKET_EVENT_CONNECTED │                                 │
                                                     ▼                                 │
                                                 Connected                             │
                                                     │                                 │
                       DISCONNECT / ERROR / CLOSED   │                                 │
                       inactivity timeout (30 s) ────┴─────────────────────────────► Running
                                                     │
                                              end() called
                                                     ▼
                                                  Stopped ──► begin() re-called ──► Starting
```

### `begin()` — 逐步說明

1. 讀取 `esp3d_socket_client_on` — 若已停用則回傳 `true`（無操作）。
2. 檢查 `_requires_explicit_connect` — 若有設定則回傳 `true`（等待中）。
3. 從 `ESP3DSettings` 讀取 `_host`、`_port`、`_path`、`_subprotocol`。
4. 偵測並移除 `_host` 的 `wss://` / `ws://` 前綴；記錄 `use_wss` 旗標。
5. 確保 `_path` 以 `/` 開頭；組出 `_uri = ws[s]://host:port/path`。
6. 設定 RX/TX 佇列的位元組預算：`setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`。
7. `xQueueCreate(_chunk_queue)` — 深度 24 × `sizeof(WsChunk)`。
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE`（1 024）+ 1 位元組。
9. 建立 `esp_websocket_client_config_t`（URI、`buffer_size=2048`、`network_timeout_ms=10000`、內部任務堆疊 4 096 / 優先權 5、WSS 時 `skip_cert_common_name_check=true`、子協定字串）。
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`。
11. `esp_websocket_client_start()` — 非同步起始 TCP + WS 交握。
12. 產生綁定至 `ESP3D_SOCKET_TASK_CORE`（核心 0）的 `esp3d_ws_client_rx_task`。

### `end()` — 自我呼叫處理

`end()` 會偵測自己是否正在 RX 任務上執行（例如 `[ESP134]OFF` 透過 WebSocket 送達 → `esp3dCommands.process()` → `disconnect()` → `end()` — 全部都在 RX 任務上）：

**自我呼叫路徑：** 設定 `_isRunning = false`，停止並銷毀 `_ws_client`，然後回傳。RX 任務迴圈看到 `_isRunning == false`，會呼叫 `resetTaskHandle()`（`_xHandle = nullptr`）並自我刪除。資源清理（`_chunk_queue`、`_buffer`）在守衛迴圈之後執行，而當 `_xHandle` 為 null 時該迴圈會立即結束。

**外部呼叫者路徑：**
1. 設定 `_isRunning = false`；停止並銷毀 `_ws_client`。
2. 清除 `_started`；排空並清空 RX/TX 佇列；重設狀態欄位。
3. 輪詢等待 `_xHandle → nullptr`，最多 2 000 ms（每次 10 ms 的區間）。
4. 若任務仍存活，則以 `vTaskDelete()` 強制刪除（最後手段，會以 `esp3d_log_e` 記錄）。
5. 釋放 `_chunk_queue` 與 `_buffer`。

> **Mutex 生命週期：** `_tx_mutex` 與 `_rx_mutex` 在建構子中初始化、在解構子中銷毀 — **絕不**在 `begin()`/`end()` 中進行。若在 RX 任務持有鎖時重新初始化，會導致 `pthread_mutex_destroy()` 死結。

---

## 資料流

### 傳入（CNC → 手持控制器）

```
CNC Controller
    │  WebSocket text or binary frame
    ▼
esp_websocket_client  (IDF internal task)
    │  WEBSOCKET_EVENT_DATA callback
    ▼
esp3d_ws_cnc_ws_event_handler()
    │
    ├── text frame ──► WsChunk{len, data} ──► xQueueSend(_chunk_queue) ──────────────────┐
    │                                                                                     │
    └── binary frame  (webui_v3 only) ──► feedIncomingByte() directly ──────────────────┐│
                                                                                         ││
esp3d_ws_client_rx_task  (RX task loop)                                                  ││
    │  drainIncomingChunks()                                                              ││
    │    └── xQueueReceive(_chunk_queue) ◄────────────────────────────────────────────── ┘│
    │         └── feedIncomingByte(byte) ◄───────────────────────────────────────────────┘
    │              └── _buffer[_buffer_pos++] = byte
    │                  on '\n' / '\r' / buffer full:
    │                  └── pushMsgToRxQueue(_buffer, _buffer_pos)
    │                       └── ESP3DMessage* → addRxData()
    │
    │  handle()
    │    └── popRx() → esp3dCommands.process(msg)
    ▼
esp3dCommands
```

**二進位捷徑（僅限 `webui_v3`）：** 二進位訊框會繞過區塊佇列，直接在事件回呼中送入 `feedIncomingByte()`。這會將 FluidNC 的二進位機械串流視為純文字行串流，無需經過佇列的額外複製。

### 傳出（手持控制器 → CNC）

```
UI Screen / GCode Host
    │  process(ESP3DMessage*)
    ▼
ESP3DWebsocketClient::process()
    │  enqueueTxByPriority(msg)
    │    high priority → addFrontTxData()  (front of deque)
    │    normal        → addTxData()       (back of deque)
    ▼
TX deque  (ESP3DClient)
    │  handle()  [called from RX task loop]
    │    └── popTx() → sendWsText(data, len)
    ▼
esp_websocket_client_send_text()
    │  WebSocket text frame
    ▼
CNC Controller
```

## 連線事件處理

`esp3d_ws_cnc_ws_event_handler` 是一個自由函式，在類別中以 `friend` 宣告，並透過 `esp_websocket_register_events()` 註冊為 WS 事件回呼。它透過 `handler_args` 指標委派給 `ESP3DWebsocketClient::onWebsocketEvent()`：

| WS 事件 | 狀態 | 副作用 |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"`；重設 ping／資料計時器；`_init_command_sent = false`；呼叫 `sendInitCommand()`；呼叫 `esp3dGcodeHandler.resetStartupCommandsSent()` |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"`；`_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | 文字 → 區塊佇列；二進位（webui_v3）→ 直接呼叫 `feedIncomingByte()` |

---

## Keepalive 與閒置

`tickRxFlushAndPing()` 會在每次 RX 任務迴圈中，於 `drainIncomingChunks()` 清空區塊佇列之後被呼叫：

```
tick
 │
 ├── rx_timeout_ms != 0  AND  elapsed > 1 500 ms  AND  buffer_pos > 0?
 │     YES → pushMsgToRxQueue(partial buffer); reset _buffer_pos, _rx_timeout_ms
 │
 ├── connected  AND  last_data_received > 10 000 ms  AND  last_ping > 10 000 ms?
 │     YES → sendWsText("?\n", 2);  update _last_ping_time_ms
 │
 └── connected  AND  last_data_received > 30 000 ms?
       YES → esp_websocket_client_stop()
             state = disconnected;  server_status = "?";
             reset _last_data_received_ms, _last_ping_time_ms
```

| 計時器 | 閾值 | 動作 |
|---|---|---|
| RX 清空 | 1 500 ms | 清空部分行緩衝區，避免殘留的不完整訊息 |
| CNC ping | 10 000 ms | 傳送 `?\n` GCode 狀態輪詢以維持連線 |
| 閒置中斷 | 30 000 ms | 停止 WS 客戶端；轉為中斷連線 |

---

## 子通訊協定支援

透過 `ESP3DSettingIndex::esp3d_ws_client_subprotocol` 設定；影響 HTTP Upgrade 交握標頭以及 `onWebsocketEvent()` 內的訊框處理路徑：

| 值 | `Sec-WebSocket-Protocol` | 二進位訊框處理 |
|---|---|---|
| `none` (0) | 不傳送 | 忽略 |
| `webui_v3` (1) | `webui-v3` | 解碼為位元組串流 → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | 忽略（僅文字訊框） |
| `arduino` (3) | `arduino` | 忽略（僅文字訊框） |

`webui_v3` 路徑可相容於 FluidNC 的 WebUI v3 二進位機器串流。完整的二進位訊框規格（V1 操作碼、訊息配置）請參見 [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)。

---

## TLS / WSS 支援

設定中的主機欄位可接受選擇性的 scheme 前綴：

| 儲存值 | 傳輸方式 | 憑證驗證 |
|---|---|---|
| `192.168.1.100` | 一般 `ws://` | — |
| `ws://192.168.1.100` | 一般 `ws://`（已移除前綴） | — |
| `wss://192.168.1.100` | 加密 `wss://` | 跳過（`skip_cert_common_name_check = true`） |

憑證驗證是刻意跳過的——LAN 上的 CNC 控制器通常使用自我簽章憑證。完整的 CA 驗證仍在待辦清單中（[features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)）。

---

## 記憶體配置

數值來自 `tasks_def.h`（pibot_pendant_v1_0 變體；其他開發板使用相同的預設值）：

| 資源 | 大小 | 配置 |
|---|---|---|
| `_buffer`（行組裝） | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `begin()` 中的 `malloc()` |
| `_chunk_queue` | 24 個槽位 × `sizeof(WsChunk)` ≈ 3 120 B | `begin()` 中的 `xQueueCreate()` |
| `WsChunk.data` | 每槽位 `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B | 位於 FreeRTOS 佇列緩衝區內 |
| RX / TX 雙端佇列 | 各最多 `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B | `ESP3DClient` 雙端佇列（堆積） |
| RX 任務堆疊 | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | FreeRTOS 任務 |
| IDF WS 內部緩衝區 | 2 048 B（`cfg.buffer_size`） | IDF 元件內部 |

**RX 佇列淘汰：** 當 `addRxData()` 失敗（佇列已滿）時，會捨棄最舊的訊息以騰出空間；新進的訊息會重試一次。若重試也失敗，則以 `esp3d_log_e` 捨棄新進的訊息。這與 `bt_serial`、`bt_ble` 和 `usb_serial` 採用相同的背壓模式。淘汰迴圈會呼叫 `ESP3DClient::deleteMsg()` 而不呼叫 `esp3dCommands.process()`——在事件回呼與 RX 任務的上下文中皆安全。

整體堆積碎片化的預算請參見 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 整合點

### `begin()` 時讀取的設定鍵

| `ESP3DSettingIndex` | 內容 |
|---|---|
| `esp3d_socket_client_on` | 功能啟用/停用位元組 |
| `esp3d_socket_client_address` | CNC 主機字串（可選 `ws://`/`wss://` 前綴） |
| `esp3d_socket_client_port` | CNC 連接埠（uint32） |
| `esp3d_ws_client_path` | WS 路徑字串（預設 `/`） |
| `esp3d_ws_client_subprotocol` | `ESP3DWebSocketSubprotocol` 位元組 |

### 客戶端類型、探索與啟動

- 輸出客戶端類型：`ESP3DClientType::websocket_client`（值 `15`，`esp3d_client_types.h`）。`[ESP950]` 標籤：`WSOCK`。
- mDNS 探索（伺服器掃描螢幕 / `[ESP455]`）：掃描 **`_ws._tcp`**（短服務名稱；不使用 `_websocket._tcp`）。控制器必須廣播 `_ws._tcp`（連接埠 = 其 WebSocket 監聽連接埠）才能被發現。TCP socket 客戶端建置則改為掃描 `_telnet._tcp`。
- 延遲啟動：與 TCP 客戶端相同的延遲，`ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS`（`tasks_def.h`），套用於 `esp3d_network_services.cpp`。
- CNC 對等端必須提供一個**文字** WebSocket 端點，承載與原始 TCP 相同的行導向 G-code 串流（視 FluidNC / 控制器而定）。

### 更新的可觀察值

| `ESP3DValuesIndex` | 值 | 時機 |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | 中斷連線 / 錯誤 / 閒置 / `disconnect()` / `stopAutoConnect()` |

完整的語意（`"U"`、`"T"`、`"C"`、`"?"`、`"A"`）記錄於 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

### GCode 處理程式

在 `WEBSOCKET_EVENT_CONNECTED` 時：
- `esp3dGcodeHandler.getInitCommand()` — 韌體特定的初始化字串（例如 grbl/grblHAL 的 `$I\n`）。
- `esp3dGcodeHandler.resetStartupCommandsSent()` — 為新連線重新啟動啟動序列。

`sendInitCommand()` 會將初始化字串以 `ESP3DMessage` 的形式加入 TX 佇列。它受 `_init_command_sent` 保護，以確保每個 WS 連線只觸發一次。

---

## 公開 API

```cpp
// Lifecycle — called by ESP3DNetworkServices
bool begin();              // Read settings, allocate resources, start WS client + RX task
void end();                // Stop WS client, wait for RX task exit, free all resources

// Explicit connection control ([ESP134] ON / OFF)
bool connect();            // Clear _requires_explicit_connect, then call begin()
void disconnect();         // end() + server_status = "?"
void stopAutoConnect();    // end() + set _requires_explicit_connect = true

// Init command — sent once per connection
void sendInitCommand();    // Enqueue GCode init string in TX queue (guarded by _init_command_sent)

// Called from the RX task loop
void drainIncomingChunks(); // Dequeue WsChunks → feedIncomingByte() → RX queue
void handle();              // Dispatch one RX msg to commands; send one TX msg over WS

// GCode / command pipeline
void process(ESP3DMessage* msg); // Priority-aware enqueue into TX queue
void flush();                    // No-op — satisfies ESP3DClient interface contract

// State accessors
bool started();         // true after begin() succeeds, before end()
bool canSendData();     // started && state == connected && _ws_client != nullptr
bool isConnected();     // state == ESP3DWebsocketClientState::connected
bool isRunning();       // RX task loop is active
void resetTaskHandle(); // RX task calls this on exit: _xHandle = nullptr

const char* host();     // Configured CNC host (scheme-prefix stripped)
uint32_t    port();     // Configured CNC port
```

---

## 工作與並行模型

```
Core 0                              ESP3D_SOCKET_TASK_CORE (core 0)          IDF internal task
────────────────────────────        ──────────────────────────────────────    ──────────────────────────────────
networkTask                         esp3d_ws_client_rx_task                   esp_websocket_client_task
 └── ESP3DNetworkServices            └── drainIncomingChunks()                 └── TCP + RFC 6455 framing
       ├── begin()                         └── xQueueReceive(_chunk_queue)           └── WEBSOCKET_EVENT_*
       └── end()                           └── feedIncomingByte()                         └── esp3d_ws_cnc_ws_event_handler
                                     └── tickRxFlushAndPing()                                 ├── xQueueSend(WsChunk)
                                     └── handle()                                             └── feedIncomingByte()
                                           └── esp3dCommands.process(msg)                         (webui_v3 binary only)

Core 1 (LVGL)
──────────────────────────
tft_ui_task
 └── ESP3DValues::handle()
      └── UI callbacks on server_status change
```

**執行緒安全機制：**

| 資源 | 保護方式 |
|---|---|
| `_rx_queue`（RX deque） | `pthread_mutex_t _rx_mutex`（透過 `ESP3DClient::setRxMutex()`） |
| `_tx_queue`（TX deque） | `pthread_mutex_t _tx_mutex`（透過 `ESP3DClient::setTxMutex()`） |
| `_chunk_queue` | FreeRTOS 佇列 — 設計上即為 ISR 安全 |
| `_buffer` / `_buffer_pos` | 單一邏輯寫入者（RX 任務＋二進位資料的事件回呼）— 不需額外的 mutex |
| `_ws_client` 指標 | 每次使用前都先檢查是否為 null；只在 `_started` 的保護下寫入 |
| `_state` 列舉 | 由 WS 事件回呼（IDF 任務）寫入；由 RX 任務讀取 — 單一工作字組載入，在 Xtensa 上不會出現撕裂讀取 |

> **LVGL 限制：** `esp3dCommands.process()` 在 RX 任務上執行，而不是在 LVGL 任務上。會更新 UI 的命令必須使用 `esp3dXValues.set_value()`。可觀察系統（observable system）會透過 `ESP3DValues::handle()` 將結果派發給 LVGL 任務。禁止從 RX 任務直接呼叫 `lv_obj_*`。請參閱 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## a14 變更

- **自身回覆立即送出。** 收到的訊息會經過 `processRxMsg()`，而 `process()` 會先呼叫 `sendOwnAnswer()`：針對在此連線收到的命令（`[ESP400]`、`[ESP0]`、`[ESP740]`…）所產生的長回覆會一次寫出，而不是讓 TX 佇列溢位。傳輸層的寫入動作抽出為 `writeTxMsg()`，與 `handle()` 的 TX 排空共用。
- **低記憶體准入與遺失行。** 每行收到的資料會先經過 `rxAdmit()`（被拒絕的行會刻意丟棄）；配置失敗時會呼叫 `esp3d_rx_line_lost()`，而未送給 CNC 的行會呼叫 `esp3d_tx_line_lost()`（其 `ok` 永遠不會回來，S21）。請參閱 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。
- **行緩衝區只由一個 RX 任務處理（H3）。** 二進位訊框（只對 `webui-v3` 子協定有意義，其他情況一律忽略）現在與文字訊框一樣經過 `_chunk_queue`，因此 `feedIncomingByte()` 與行緩衝區只會被 RX 任務存取（`drainIncomingChunks`）。直接在 `esp_websocket` 堆疊任務上餵入二進位位元組會與排空動作產生競態，並可能破壞緩衝區。`xQueueSend(..., 0)` 為非阻塞且不做配置；佇額已滿時，訊框的其餘部分會被丟棄並記錄日誌。
- **裸即時 ping**（無 `\n`），與 socket 用戶端相同（S20）。
- 當 RX 佇列已滿時，最舊的訊息會被丟棄，絕不會由這個任務處理（與其他用戶端相同的模式）。

## 錯誤處理

| 條件 | 回應 |
|---|---|
| 功能已停用（`esp3d_socket_client_on` OFF） | `begin()` → `true`（刻意不做任何事）；`server_status = "?"` |
| 未設定主機或連接埠 | `begin()` → `true`（不做任何事）；`server_status = "?"` |
| 已設定 `_requires_explicit_connect` | `begin()` → `true`（等待 `connect()`）；`server_status = "?"` |
| 讀取設定時發生錯誤 | `begin()` → `false`；以 `esp3d_log_e` 記錄錯誤 |
| `xQueueCreate()` 失敗 | `begin()` → `false`；不會洩漏資源 |
| `malloc(_buffer)` 失敗 | 釋放佇列；`begin()` → `false` |
| `esp_websocket_client_init()` 回傳 null | 釋放資源；`begin()` → `false` |
| `esp_websocket_client_start()` 回傳錯誤 | 銷毀客戶端並釋放資源；`begin()` → `false` |
| 建立執行緒失敗 | 停止並銷毀客戶端、釋放資源；`begin()` → `false` |
| `addRxData()` 佇列已滿 | 移除最舊的訊息；重試一次；若仍額滿，則丟棄收到的訊息（`esp3d_log_e`） |
| 未連線時呼叫 `sendWsText()` | 回傳 `false`；`handle()` 會刪除該 TX 訊息 |
| 事件回呼中分塊佇列已滿 | 目前的 WS 訊框被截斷；發出 `esp3d_log_e`；丟棄部分資料 |
| 30 秒內沒有 CNC 資料 | `esp_websocket_client_stop()`；狀態 → 已中斷連線；`server_status = "?"` |
| `end()` 中 RX 執行緒在 2 秒後仍存活 | `vTaskDelete(_xHandle)`；發出 `esp3d_log_e` —— 僅為最後手段 |
