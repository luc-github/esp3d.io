---
title: "Socket Client 模組"
---

# Socket Client 模組

## 總覽

Socket Client 模組（`main/modules/socket_client/`）為吊掛盒（pendant）與 CNC 控制器之間的連線實作了 **WiFi TCP 傳輸**。它是四種彼此獨立的 CNC 通訊傳輸方式之一——另外還有 [Serial](serial_client.md)、[BT Serial](bluetooth_serial.md) 與 [BT BLE](bluetooth_ble.md)——且僅在編譯時啟用 `SOCKET_CLIENT_SERVICE` 時才会使用。

啟用後，本模組會與執行 FluidNC、grbl 或 grblHAL 的 CNC 控制器建立一個持續性的原始 TCP 連線（Telnet 形式）。它在單一具自我修復能力的 FreeRTOS 任務中處理所有連線生命週期事件——WiFi 尚未就緒、主機無法連線、半開連線、優雅地重新連線——而不需要網路層在每次重新連線時都重新啟動它。

> **編譯上的互斥性：** `SOCKET_CLIENT_SERVICE` 與 `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS 服務彼此互斥。在變更傳輸原則之前，請先參閱 `cmake/sanity_check.cmake` 與 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架構

### 模組在系統中的位置

```mermaid
graph TD
    subgraph Network_Layer["網路層"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["Socket 用戶端模組（本模組）"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[連線狀態機]
    end

    subgraph Core_Infrastructure["核心基礎設施"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[ESP3DClient 基礎]
    end

    subgraph CNC_Integration["CNC 整合"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["硬體／作業系統"]
        LWIP[lwIP BSD Sockets]
        FREERTOS[FreeRTOS]
        CNC[CNC 控制器\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|650 毫秒延遲後執行 begin| SC
    NET -->|模式檢查| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|host、port、enabled| SC
    SC -->|繼承| CLIENT_BASE
    SC -->|產生| RX_TASK
    RX_TASK -->|驅動| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|TCP I/O| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|處理| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|處理| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|UI 更新| UI["UI / 畫面"]
```

### 元件關聯性

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        #_rx_queue deque
        #_tx_queue deque
    }

    class ESP3DSocketClient {
        +begin() bool
        +end() void
        +handle() void
        +process(msg) void
        +flush() void
        +connect() bool
        +disconnect() void
        +stopAutoConnect() void
        +connectToServer() bool
        +readSocket() void
        +sendInitCommand() void
        +isConnected() bool
        +isRunning() bool
        +canSendData() bool
        +started() bool
        +resetTaskHandle() void
        -_state ESP3DSocketClientState
        -_socket int
        -_host char[64]
        -_port uint32_t
        -_started bool
        -_isRunning bool
        -_xHandle TaskHandle_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -_data char*
        -_buffer char*
        -_bufferPos size_t
        -_rxTimeout uint64_t
        -_lastDataReceived uint64_t
        -_lastPingTime uint64_t
        -_init_command_sent bool
        -_requires_explicit_connect bool
        -_consecutive_reset_count uint8_t
        -sendToSocket(data, len) bool
        -closeSocket() void
        -isEndChar(ch) bool
        -pushMsgToRxQueue(msg, size) bool
    }

    class ESP3DSocketClientState {
        <<enumeration>>
        disconnected
        connecting
        connected
        error
    }

    class ESP3DMessage {
        +data uint8_t*
        +size size_t
        +origin ESP3DClientType
        +target ESP3DClientType
        +authentication_level
        +request_id ESP3DRequest
        +type ESP3DMessageType
        +priority ESP3DMessagePriority
    }

    ESP3DClient <|-- ESP3DSocketClient
    ESP3DSocketClient --> ESP3DSocketClientState
    ESP3DSocketClient --> ESP3DMessage
```

---

## 連線狀態機

TCP 連線的生命週期由 `ESP3DSocketClientState` 列舉型別管理。狀態轉換完全由 RX 任務迴圈驅動。

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / 任務已啟動

    disconnected --> connecting : connectToServer() 已被呼叫\n(WiFi STA 已就緒 + 已有 IP)
    disconnected --> disconnected : WiFi STA 尚未就緒\n或尚無 IP\n(等待 5 秒後重試)

    connecting --> connected : TCP 交握成功\n(select() 可寫入 + SO_ERROR == 0)
    connecting --> disconnected : TCP 交握失敗\n或逾時 (10 秒)\n或 _isRunning = false

    connected --> disconnected : recv() = 0 (正常關閉 FIN)\n或 ECONNRESET / ENOTCONN / EPIPE\n或無活動逾時 (30 秒)\n或已呼叫 end()

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        已啟用 TCP_NODELAY
        已傳送初始化命令 ($I\n)
        閒置時每 10 秒傳送一次 Ping
        30 秒無活動後關閉連線
    end note

    note right of disconnected
        ECONNRESET 退避：一般為 3 秒，
        連續 3 次重置後為 10 秒
        connectToServer() 可防止
        過早呼叫 getaddrinfo()
    end note
```

---

## 資料流

### RX 路徑：CNC 控制器 → Pendant

```mermaid
sequenceDiagram
    participant CNC as CNC 控制器
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as RX 佇列
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as UI / 數值

    loop 每約 10 ms（RX 任務迴圈）
        readSocket->>lwIP: recv(fd, _data, 1024, 0) 非阻塞
        lwIP-->>CNC: （來自 TCP 串流的資料）
        CNC-->>lwIP: GCode 回應位元組
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: 組入 _buffer\n以 \n 或 \r 分割
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: 解讀回應
        GH->>UI: 更新位置 / 狀態
    end
```

### TX 路徑：Pendant → CNC 控制器

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / 使用者介面
    participant process as process(msg)
    participant TXQueue as TX 佇列
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / BSD Socket
    participant CNC as CNC 控制器

    GH->>process: new ESP3DMessage（GCode 行）
    process->>TXQueue: enqueueTxByPriority(msg)\n高優先序 → 前端\n一般優先序 → 後端
    loop 每約 10 ms（state == connected）
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: send() 寫入迴圈\n處理部分傳送\nEAGAIN 最多 5 秒
        lwIP-->>CNC: TCP 位元組
        handle->>handle: deleteMsg(msg)
    end
```

---

## 自我修復的連線迴圈

RX 任務（`esp3d_socket_client_rx_task`）除非呼叫 `end()`，否則永遠不會結束。它在內部實作了所有重試與重新連線的邏輯，不需要外部協調。

```mermaid
flowchart TD
    START([任務開始]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- 否 --> EXIT([vTaskDelete 自身])
    CHECK_RUNNING -- 是 --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- 否 --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{成功？}
    CONNECT_OK -- 是 --> HANDLE
    CONNECT_OK -- 否 --> WAIT["等待 5 秒\n每 10 ms 一切片，檢查 _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- 是 --> READ[readSocket\nrecv + 行組裝\nping + 閒置檢查]
    READ --> HANDLE[handle\ndrain RX → cmds\ndrain TX → socket]
    HANDLE --> SLEEP[等待 10 ms]
    SLEEP --> CHECK_RUNNING
```

### connectToServer() 詳細說明

```mermaid
flowchart TD
    A([已呼叫 connectToServer]) --> B{WiFi STA 模式\n且已有本地 IP？}
    B -- 否 --> FAIL([return false])
    B -- 是 --> C[若已開啟則 closeSocket]
    C --> D{純 IPv4？\ninet_aton}
    D -- 是 --> E[跳過 getaddrinfo\n不用堆積記憶體、不用 DNS]
    D -- 否 --> F[getaddrinfo\n解析主機名稱\n立即釋放結果]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect 回傳 EINPROGRESS]
    I --> J["select 迴圈（100 ms 區段）\n最長 10 秒，檢查 _isRunning"]
    J --> K{可寫入且 SO_ERROR == 0？}
    K -- 否／逾時 --> FAIL2([closeSocket，回傳 false])
    K -- 是 --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\n重設時間戳記\n清空 TX／RX 佇列]
    M --> N[設定 server_status = T]
    N --> O[sendInitCommand\n將初始化命令排入 TX]
    O --> SUCCESS([回傳 true])
```

---

## 保持連線（Keep-Alive）與閒置偵測

本模組維護兩層式的看門狗（watchdog），用以偵測 lwIP 通訊協定堆疊本身無法偵測到的死亡 TCP 連線（例如沒有送出任何 TCP FIN/RST 的無聲斷電情形）：

```mermaid
timeline
    title Connection health timeline (normal CNC auto-report every 200 ms)
    section Data flowing normally
        t+0s   : CNC sends status report
                 _lastDataReceived = now
                 _lastPingTime = now
    section Data stops
        t+10s  : No data for SOCKET_PING_INTERVAL_MS
                 send ping character
                 _lastPingTime = now
        t+10s+ : FluidNC responds with status
                 _lastDataReceived = now - connection healthy
    section Ping unanswered
        t+20s  : Still no data
                 send second ping
        t+30s  : SOCKET_INACTIVITY_TIMEOUT_MS reached
                 closeSocket
                 state = disconnected
                 server_status = ?
                 self-healing retry
```

| 常數 | 值 | 用途 |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | 若在此期間內未收到資料，則傳送 `?` |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | 若傳送 ping 之後仍未收到資料，則關閉連線 |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | 清除未完成的行緩衝區（不含 `\n` 的提示字元） |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | 被封鎖的 `send()` 重試的最長時間（WiFi 傳送壅塞） |
| `RESET_BACKOFF_THRESHOLD` | 3 | 觸發較長退避之前的連續重設次數 |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | 延長退避時間，讓遠端 Telnet 伺服器關閉過時的連線階段 |

---

## 生命週期：begin() / end()

### begin() 流程

`begin()` 由 `ESP3DNetworkServices` 在 WiFi STA 取得 IP 之後，經過 650 ms 的延遲才呼叫。也可以由 `[ESP134] ON` 命令直接觸發。

```mermaid
flowchart TD
    A([已呼叫 begin]) --> LOCK{Atomic begin 鎖\n已設定？}
    LOCK -- 是 --> BUSY([return false])
    LOCK -- 否 --> END_PREV[end - 清除任何先前狀態]
    END_PREV --> CHK_OUTPUT{已設定輸出客戶端\n== socket_client?}
    CHK_OUTPUT -- 否 --> NOOP([return true，無動作])
    CHK_OUTPUT -- 是 --> CHK_ENABLED{esp3d_socket_client_on == ON?}
    CHK_ENABLED -- 否 --> SET_Q[設定 server_status = ?\nreturn true]
    CHK_ENABLED -- 是 --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- 是 --> SET_Q2[set server_status = ?\nreturn true]
    CHK_EXPLICIT -- 否 --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{host 是空的嗎？}
    CHK_HOST -- 是 --> SET_Q3[set server_status = ?\nreturn true]
    CHK_HOST -- 否 --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0？}
    CHK_PORT -- 是 --> SET_Q4[設定 server_status = ？\nreturn true]
    CHK_PORT -- 否 --> ALLOC_DATA[malloc _data 1025 位元組]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 位元組]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\n8192 位元組堆疊\n核心 0 / 優先權 5]
    SPAWN --> OK{pdPASS？}
    OK -- 是 --> SUCCESS([_isRunning = true，return true])
    OK -- 否 --> CLEANUP([釋放緩衝區，return false])
```

### end() 流程

`end()` 具冪等性，可從任何任務內容安全地呼叫，包括在 RX 任務本身之中（自我呼叫路徑，例如當 `[ESP134] OFF` 透過 TCP socket 送達時）。

```mermaid
flowchart TD
    A([end 已呼叫]) --> SELF{由\nRX 任務本身\n呼叫？\nselfCall}

    SELF -- 是 --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[跳過 shutdown 與等待\n無法加入自己的任務]
    SKIP_WAIT --> CLEANUP

    SELF -- 否 --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{Socket 已開啟且\nstate == connected？}
    SHUTDOWN -- 是 --> SHUT[shutdown SHUT_RDWR\n解除 RX 任務中阻塞的 recv]
    SHUTDOWN -- 否 --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["最多等待 2 秒讓 RX 任務結束\n以 10 ms 為單位切片，_xHandle 變為 NULL"]
    WAIT --> EXITED{_xHandle == NULL?}
    EXITED -- 是 --> CLOSE[closeSocket]
    EXITED -- 否 --> FORCE["log_e：強制刪除\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([釋放 _data\n釋放 _buffer\n重設 port / host / state])
```

> **Mutex 安全性：** Mutex 在建構子中**只初始化一次**，並且只在解構子中銷毀。`begin()` 與 `end()` 不得重新初始化或銷毀它們——RX 任務可能在 `end()` 於其他執行脈絡中執行時仍持有某個 mutex，而對已被持有的 mutex 呼叫 `pthread_mutex_destroy()` 會造成死結（CPU1 上的 Interrupt WDT）。

---

## 訊息路由

收到的位元組會被組裝成行、包裝進 `ESP3DMessage`，並依據 socket client 是否為所定義的输出傳輸端而路由：

| 條件 | `target` 欄位 | 效果 |
|---|---|---|
| Socket client 就是 output client | `ESP3DClientType::all_clients` | 將回應廣播給所有消費者（序列終端機、WebUI 等）——與 serial client 的行為相同 |
| Socket client 不是 output client | `ESP3DClientType::stream` | 只路由至 GCode 主機，避免重複轉發 |

- **驗證層級：**設為 `admin`——WiFi LAN 被視為可信網路。
- **`request_id.id`：**設為 socket 的檔案描述子，讓指令路由器可以比對回覆。

### RX 佇列淘汰原則

當 RX 佇列已滿時，模組會淘汰（處理）舊訊息以騰出空間，而不是默默丟棄傳入的資料：

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{addRxData 成功嗎？}
    B -- 是 --> OK([完成])
    B -- No - queue full --> C[計算所需的位元組數]
    C --> D{getRxMsgsCount > 0\n且釋放空間 < 所需？}
    D -- 是 --> E[popRx 最舊的訊息]
    E --> F[esp3dCommands.process\n被驅逐的訊息]
    F --> D
    D -- 否 --> G{addRxData 重試}
    G -- 是 --> OK
    G -- 否 --> FAIL([deleteMsg、記錄錯誤])
```

---

## 設定

### NVS 設定

| 設定索引 | 類型 | 說明 |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | 啟用旗標:`1` = ON,`0` = OFF |
| `esp3d_socket_client_address` | `string`(最多 63 字元) | 目標 CNC 控制器 IP 位址或主機名稱 |
| `esp3d_socket_client_port` | `uint32_t` | 目標 TCP 連接埠(Telnet / FluidNC 通常為 23) |

每次呼叫 `begin()` 時,都會透過 `ESP3DSettings` 從 NVS 讀取這些設定。可以在執行期間透過設定畫面(`settings_list_screen`)或 `[ESP134]` 指令來變更好,並在下次呼叫 `connect()` 時生效。

### 建置時期常數(`tasks_def.h`)

| 常數 | 典型值 | 說明 |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 bytes | RX 任務堆疊 —— 比 socket server(4096)大,因為 `getaddrinfo()`/DNS 需要約 3–4 KB 的 lwIP 堆疊深度 |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | FreeRTOS 任務優先權(與 socket server 共用) |
| `ESP3D_SOCKET_TASK_CORE` | 0 (Core 0) | 綁定至 Core 0;LVGL/UI 在 Core 1 上執行 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 bytes | TX 與 RX 佇列的位元組上限 |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 ms | WiFi STA 取得 IP 之後,延遲多久才呼叫 `begin()` |

### 建置功能旗標

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

當設為 `ON` 時，`cmake/sanity_check.cmake` 會禁止 `SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE` 與 `WS_CLIENT_SERVICE` 同時啟用。完整的相容性矩請見 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## API 參考

### 公開介面（`ESP3DSocketClient`）

| 方法 | 說明 |
|---|---|
| `begin()` | 讀取設定、配置緩衝區、建立 RX 任務。由 `ESP3DNetworkServices` 或 `[ESP134] ON` 呼叫。成功時回傳 `true`，或依設定成為無操作（no-op）。以原子旗標防止併發重入。 |
| `end()` | 拆除連線、停止 RX 任務、釋放所有緩衝區。具冪等性。可從任何任務上下文安全呼叫，包含 RX 任務本身。 |
| `handle()` | 取出一則 RX 訊息 → `esp3dCommands`；取出一則 TX 訊息 → socket。**單一呼叫者設計：**必須只在 RX 任務迴圈中呼叫。 |
| `process(msg)` | 將一則待傳訊息排入 TX 佇列（具優先順序感知）。由指令路由器呼叫，將 GCode 轉發給 CNC 控制器。 |
| `flush()` | 無操作（與 `ESP3DClient` 維持 API 相容）。TX 在 `handle()` 中送出。 |
| `connect()` | 清除 `_requires_explicit_connect` 並呼叫 `begin()`。由 `[ESP134] ON` 觸發。 |
| `disconnect()` | 呼叫 `end()` 並設定 `server_status = '?'`。由 `[ESP134] OFF` 觸發。 |
| `stopAutoConnect()` | 中斷任何作用中的連線並設定 `_requires_explicit_connect = true`。當 SSID／密碼變更時由 `wifi_scan_screen` 呼叫，以避免自動重連到錯誤的網路。 |
| `connectToServer()` | 解析主機位址（透過 `inet_aton` 的快速 IPv4 路徑，失敗時退回 `getaddrinfo`）、建立非阻塞 socket，並以 100 ms 的 select 時間片段等待 TCP 交握。內部使用 — 由 RX 任務迴圈呼叫。 |
| `readSocket()` | `recv()` → 組裝成行 → `pushMsgToRxQueue`。同時處理 ping 保活與閒置逾時。內部使用。 |
| `sendInitCommand()` | 每條 TCP 連線將 GCode handler 的初始化指令（例如 `$I\n`）排入佇列一次，以觸發韌體識別。內部使用。 |
| `isConnected()` | 當 `_state == ESP3DSocketClientState::connected` 時為 `true`。 |
| `isRunning()` | 當 RX 任務迴圈應持續執行時為 `true`。 |
| `canSendData()` | 當已啟動、已連線且 socket fd 有效時為 `true`。 |
| `started()` | 在成功的 `begin()` 與下一次 `end()` 之間為 `true`。 |
| `resetTaskHandle()` | 由 RX 任務在 `vTaskDelete(NULL)` 之前立即呼叫，將 `_xHandle` 設為空值。 |

### 全域單例

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

定義於 `esp3d_socket_client.cpp`。引用者：
- `ESP3DNetworkServices` — 在網路狀態轉換時呼叫 `begin()` / `end()`
- `[ESP134]` 命令處理常式 — 用於 `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` — 在 SSID／密碼變更時呼叫 `stopAutoConnect()`
- `settings_list_screen` — 讀取 `host()` / `port()` 以供顯示

---

## server_status 可觀察值

socket 用戶端會寫入 `ESP3DValuesIndex::server_status`，以驅動 UI 中的連線指示器：

| 數值 | 設定者 | 含義 |
|---|---|---|
| `"T"` | `connectToServer()` | **嘗試中** — TCP 連線已建立，等待韌體識別（`$I` 回覆） |
| `"C"` | GCode 處理常式 | **已連線** — 韌體已識別，可完全運作 |
| `"?"` | `begin()` / `end()` / 錯誤路徑 | **未知／已中斷** — 沒有作用中的連線，或正在等待設定 |

完整的狀態生命週期（適用於所有傳輸層）請見 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

---

## a14 變更

- **自身的回覆立即送出。** 收到的訊息會經過 `processRxMsg()`，而 `process()` 會先呼叫 `sendOwnAnswer()`：針對在此連線所收到命令的長回覆（`[ESP400]`、`[ESP0]`、`[ESP740]`…）會立即寫出，而不是溢出 TX 佇列。傳輸層的寫入動作已抽離為 `writeTxMsg()`，與 `handle()` 的 TX 排空共用。
- **低記憶體准入與遺失行。** 每一行收到的資料會先經過 `rxAdmit()`（被拒絕的行會刻意捨棄）；配置失敗時會呼叫 `esp3d_rx_line_lost()`，而未送往 CNC 的行則會呼叫 `esp3d_tx_line_lost()`（其 `ok` 永遠不會回來，S21）。請見 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，"Lost Lines, Input Overflow and Resets"。
- **裸即時 ping。** `?` 保持連線訊號以單一位元組送出，不含 `\n`：若有換行，控制器會剝掉 `?`，並對剩下的空行回覆 `ok` / `error:1`，而 gcode host 會誤認為那是自己待處理命令的回覆（S20，流程不同步）。
- 寫入錯誤不再直接設定 `_isRunning = false`：`readSocket()` 會在下一次 `recv()` 時偵測到連線已中斷。
- 除錯記錄會顯示送往 CNC 之位元組的可列印副本（不可列印位元組以 `\xNN` 表示）及其來源。
- 來自網路層的 `server_status` / `connection_status` 會遵循 `ESP3DNetwork::radioIsCncLink()`（[network.md](network.md)）；當儲存的伺服器在 20 秒內無法連上時，連線狀態畫面可退回使用伺服器掃描（[connection_status_screen.md](connection_status_screen.md)）。

---

## 與其他模組的整合

```mermaid
graph LR
    subgraph Uses["模組相依於"]
        NETSVC[ESP3DNetworkServices\nbegin / end 生命週期]
        WIFI[ESP3DWifiClient\ngetLocalIp 防護]
        NET[ESP3DNetwork\ngetMode 防護]
        SETTINGS[ESP3DSettings\nNVS 讀取]
        CMDS[esp3dCommands\n路由訊息]
        GH[GCodeHandlerService\ninit 指令]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["模組驅動"]
        GCODE_HOST[GCodeHostService\n串流任務]
        UI_SCREENS[UI 畫面\nconnection_status\nsettings_list]
    end

    NETSVC --> SC
    WIFI --> SC
    NET --> SC
    SETTINGS --> SC
    CMDS --> SC
    GH --> SC
    VALUES --> SC
    HAL --> SC

    SC --> GCODE_HOST
    SC --> VALUES
    VALUES --> UI_SCREENS
```

| 模組 | 互動 |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | 在取得 WiFi IP 後呼叫 `begin()`（延遲 650 ms）；在網路拆除時呼叫 `end()` |
| [`ESP3DWifiClient`](wifi.md) | 在 `connectToServer()` 中檢查 `getLocalIp()`，以避免在 lwIP 尚未就緒時過早呼叫 `getaddrinfo()` |
| [`ESP3DNetwork`](network.md) | 檢查 `getMode()`，確認 WiFi STA 模式已啟用後才嘗試進行 TCP 連線 |
| [`ESP3DSettings`](settings.md) | 在 `begin()` 期間從 NVS 讀取主機位址、連接埠與啟用旗標 |
| [`esp3dCommands`](esp3d_commands.md) | 透過 `process()` 接收已解析的 CNC 回應；`getOutputClient()` 決定訊息的廣播範圍 |
| [`GCodeHandlerService`](gcode_host.md) | 提供 `getInitCommand()` 作為連線後的交握指令；`resetStartupCommandsSent()` 在重新連線時重新啟動啟動指令序列 |
| [`GCodeHostService`](gcode_host.md) | 透過 `process()` 將 GCode 行傳送至 socket 用戶端；由 GCode 串流狀態機進行流量控制 |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` 驅動 UI 的連線指示器 |
| [`connection_status_screen`](connection_status_screen.md) | 訂閱 `server_status`，在 UI 中顯示傳輸狀態 |
| [`settings_list_screen`](settings_settings_list_screen.md) | 從設定中讀取主機／連接埠，並在其變更時呼叫 `stopAutoConnect()` |

---

## 記憶體考量

本模組遵循全專案的 ESP32 記憶體規則（請參見 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）：

- **動態緩衝區：** `begin()` 中有兩次 `malloc()` 呼叫，各為 1025 位元組——`_data`（`recv()` 的原始目的緩衝區）與 `_buffer`（行組裝累積緩衝區）。兩者都會檢查是否配置失敗，並記錄剩餘堆積與最大可用區塊。
- **佇列位元組上限：** TX 與 RX 佇列上限為 `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES`（2048 位元組），以限制最壞情況下的堆積佔用。
- **堆疊大小：** 8192 位元組，而 socket 伺服器為 4096 位元組。需要額外空間是因為 `getaddrinfo()`／DNS 解析會使用約 3–4 KB 的 lwIP 內部堆疊深度。
- **純 IP 位址的快速路徑：** 會先嘗試 `inet_aton()`，再呼叫 `getaddrinfo()`。對於直接的 IP 位址（最常見的 CNC Telnet 目標），這可完全避免堆積配置與 DNS 往返。
- **`getaddrinfo()` 結果：** 在複製解析後的位址即立即釋放——沒有任何堆積參照會洩漏到連線路徑之外。
- **熱路徑中不配置記憶體：** `readSocket()` 在每次 recv 迭代時都重複使用靜態配置的 `_data` 與 `_buffer`。

---

## 並行處理與執行緒安全

| 資源 | 保護機制 |
|---|---|
| `_tx_queue` | `_tx_mutex`（pthread 非遞迴互斥鎖，於建構子中初始化，於解構子中銷毀） |
| `_rx_queue` | `_rx_mutex`（相同模式） |
| `_socket` fd | 在 `close()` **之前**即失效為 `FREE_SOCKET_HANDLE`。`sendToSocket()` 在每次迴圈迭代時重新驗證 fd，以偵測 `end()` 或 WiFi 拆除所造成的並行關閉 |
| `begin()` 再入 | `std::atomic_flag` — RAII 的 `BeginLockRelease` 確保在所有結束路徑上都會清除該旗標 |
| `_isRunning` | 由 `end()` 寫入，由 RX 任務迴圈讀取 — 單位元布林值；在所有 ESP32 目標上讀取皆為原子操作 |
| `_state` | 僅由 RX 任務寫入；其他任務僅為狀態顯示而讀取（值為 8 位元，且就顯示用途而言，讀取在觀察上是安全的） |

> **單一呼叫者設計：** `handle()`、`readSocket()` 與 `sendToSocket()` 僅由 RX 任務呼叫。這消除了 TX 排空路徑上對寫入互斥鎖的需求，並保證來自兩則訊息的 GCode 位元組絕不會在線上交錯。

---

## 相關文件

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 所有傳輸方式的連線狀態生命週期、`server_status` 值
- [`gcode_host.md`](gcode_host.md) — GCode 主機服務架構與啟動順序
- [`serial_client.md`](serial_client.md) — Serial 傳輸（此處沿用相同的 ping／無活動模式）
- [`socket_server.md`](socket_server.md) — 相對應的伺服器端 TCP 傳輸（與本模組互斥）
- [`websocket_client.md`](websocket_client.md) — WebSocket 傳輸（socket client 的替代方案；同樣互斥）
- [`network.md`](network.md) — 網路協調器與無線模式管理
- [`wifi.md`](wifi.md) — WiFi STA／AP 生命週期
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — 功能相容性與 WiFi／CNC SKU 型號
