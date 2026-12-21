---
title: "Socket Server 模組"
---

# Socket Server 模組

## 簡介

**socket_server** 模組（`main/modules/socket_server/`）實作了一個被動式 TCP socket 伺服器，可接受來自外部工具的連入連線——通常是 PC 端的終端機、上位機腳本或除錯客戶端——並將 GCode 命令轉送給 CNC 韌體，同時把韌體的回應串流回傳給每一個已連線的客戶端。

它是 [socket_client](socket_client.md) 模組的**完全相反鏡像**：socket client 會透過 WiFi 主動撥接至遠端的 CNC 控制器，而 socket server 則是*監聽*，讓遠端客戶端撥接進來。在同一個韌體建置版本中，這兩種傳輸方式只能有一種處於啟用狀態；請參閱[建置限制](#建置限制)。

伺服器提供經典的 **telnet 風格 TCP 介面**：輸入為純文字行，輸出為純文字回應。它最多支援**兩個同時上線的客戶端**、非阻塞 I/O、可選的單一工作階段驗證，以及專為 ESP32 壅塞的 WiFi TX 緩衝區所設計的有上限 EAGAIN 重試原則。

---

## 架構總覽

```mermaid
graph TD
    subgraph "WiFi Stack (lwIP)"
        LS[監聽 Socket<br/>SOCK_STREAM / O_NONBLOCK]
        C0[用戶端 Socket 0<br/>TCP_NODELAY]
        C1[用戶端 Socket 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [FreeRTOS 任務]"
        GC[getClient<br/>accept 迴圈]
        RS[readSockets<br/>recv 迴圈]
        HL[handle<br/>清空 RX / TX 佇列]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(RX 佇列)]
        TXQ[(TX 佇列)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "核心平台"
        CMD[esp3dCommands<br/>指令分派]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>埠／開關]
        AUTH[esp3dAuthenthicationService<br/>工作階段管理]
    end

    LS -->|accept| GC
    GC --> C0
    GC --> C1
    C0 -->|recv| RS
    C1 -->|recv| RS
    RS -->|pushMsgToRxQueue| RXQ
    RXQ -->|popRx| HL
    HL -->|process| CMD
    CMD -->|process| TXQ
    TXQ -->|popTx| HL
    HL -->|sendToSocket| C0
    HL -->|sendToSocket| C1
    GC <--> CI
    RS <--> CI
    HL <--> CI
    CMD --> VAL
    HL --> VAL
    SET -->|begin| ESP3DSocketServer
    AUTH <-->|session| CI
```

---

## 元件結構

### `ESP3DSocketInfos` (struct)

定義於 `esp3d_socket_server.h`。在 `_clients[]` 陣列中，**每個用戶端插槽**各有一個執行個體。

| 欄位 | 型別 | 說明 |
|---|---|---|
| `socket_id` | `int` | lwIP socket 檔案描述子；插槽為空時為 `FREE_SOCKET_HANDLE`（-1） |
| `source_addr` | `struct sockaddr_storage` | 於 `accept()` 時擷取的用戶端 IP 位址與連接埠 |
| `session_id` | `char[25]` | 驗證工作階段權杖*（僅在啟用 `ESP3D_AUTHENTICATION_FEATURE` 時存在）* |

### `ESP3DSocketServer` (class)

繼承自 [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)，該類別提供雙端佇列（RX/TX）的訊息佇列基礎設施。

**容量常數：**

| 常數 | 值 | 意義 |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | 同時存在的 TCP 用戶端上限 |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | 若在此時間範圍內未收到換行字元，則強制輸出未完整的行 |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | 被封鎖的 `send()` 重試至放棄前的最長時間 |

**主要私有成員：**

| 成員 | 型別 | 說明 |
|---|---|---|
| `_listen_socket` | `int` | 主伺服器 socket（非阻塞）；關閉時為 -1 |
| `_clients[2]` | `ESP3DSocketInfos[]` | 用戶端插槽陣列 |
| `_data` | `char*` | 共用的原始接收緩衝區（`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` 位元組） |
| `_buffer` | `char**` | 各用戶端的行組裝緩衝區（2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`） |
| `_port` | `uint32_t` | 於 `begin()` 時從 NVS 設定讀取的 TCP 連接埠 |
| `_started` | `bool` | `begin()` 成功且任務正在執行後為 true |
| `_isRunning` | `bool` | 控制 RX 任務的主迴圈；由 `end()` 設為 `false` |
| `_xHandle` | `TaskHandle_t` | FreeRTOS 任務控代；任務已結束時為 `NULL` |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | 佇列保護用的互斥鎖（於 `begin()` 建立，於 `end()` 銷毀） |

---

## 生命週期

```mermaid
stateDiagram-v2
    [*] --> Idle : 建構子 / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : 任務已產生、socket 已綁定
    Starting --> Idle : 配置或綁定失敗(回滾)
    Running --> Running : getClient / readSockets / handle [每 10 ms 迴圈一次]
    Running --> Stopping : 已呼叫 end()
    Stopping --> Idle : 互斥鎖已銷毀、緩衝區已釋放
    Idle --> Starting : 再次執行 begin()
```

### `begin()`

1. 從 NVS 讀取 `esp3d_socket_on`；若為 **OFF**，則立即返回 `true`（`_started` 維持 `false`）。
2. 將 RX 佇列的最大大小設為 **4096 bytes**。
3. 建立 `_rx_mutex` 與 `_tx_mutex`（pthreads）。
4. 從 NVS 讀取 `esp3d_socket_port` 至 `_port`。
5. 配置 `_data`（原始讀取緩衝區）與 `_buffer[0..1]`（行組裝緩衝區）。任何配置失敗時，都會將整個配置復原。
6. 產生綁定至 `ESP3D_SOCKET_TASK_CORE` 的 `esp3d_socket_rx_task`。
7. 將 `esp3dXValues` 狀態設為 `"X"`（監聽中，無用戶端）。

### `end()`

會處理正常的外部呼叫路徑，以及來自 RX 任務內部的自我呼叫（啟動失敗路徑）：

1. 將 `_isRunning` 設為 `false`，以通知任務迴圈結束。
2. 關閉所有用戶端 socket（`closeAllClients()`），這會立即解除任何阻塞中的 `sendToSocket()` EAGAIN 重試迴圈。
3. 清空 RX 與 TX 佇列。
4. 清除所有 `socket_server` 驗證工作階段（若有啟用此功能）。
5. 最多等待 **1000 ms**，讓 RX 任務控制代碼變為 `NULL`；若未變則強制刪除。
6. 銷毀兩個 mutex，並在基底類別中將其指標設為 NULL。
7. 關閉監聽用的 socket。
8. 釋放 `_data` 與 `_buffer`。
9. 將狀態設為 `"."`（已停止）。

---

## FreeRTOS 任務

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

綁定至 `ESP3D_SOCKET_TASK_CORE`，堆疊大小 `ESP3D_SOCKET_TASK_SIZE`，優先權 `ESP3D_SOCKET_TASK_PRIORITY`。

```mermaid
flowchart TD
    A[esp3d_socket_rx_task 啟動] --> B[startSocketServer]
    B -->|失敗| Z[結束 + vTaskDelete]
    B -->|成功| C{isRunning?}
    C -->|是| D[getClient]
    D --> E[readSockets]
    E --> F[處理]
    F --> G[等待 10 ms]
    G --> C
    C -->|否| Z
```

**`startSocketServer()`** 會執行以下動作：
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — 建立 TCP socket
- `fcntl(O_NONBLOCK)` — 設為非阻塞，讓 `accept()` 不會卡住迴圈
- `bind()` 至 `INADDR_ANY : _port`
- `listen()`，backlog 為 1

---

## 用戶端連線流程

```mermaid
sequenceDiagram
    participant Remote as 遠端 TCP 用戶端
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN（連線）
    Server->>Server: accept()－新的 socket fd
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: 設定 socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv()－行組裝緩衝區
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: 回應資料

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: 設定 socket_server_status = "X"（若為最後一個用戶端）
```

### 驗證（選填）

當啟用 `ESP3D_AUTHENTICATION_FEATURE` 時：

- 新用戶端的**第一則訊息**必須包含 `pwd=<password>` 參數。
- 密碼由 `esp3dAuthenthicationService.getAuthenticatedLevel()` 進行評估。
- 成功時：會建立一個 24 字元的 session ID，存入 `client->session_id`，並在工作階段服務中插入一筆工作階段紀錄。
- 失敗時：會回傳 `ERROR_MSG`，該則訊息會被**丟棄**（socket 保持開啟以便重試）。
- 後續訊息使用已快取的工作階段紀錄；不再重複檢查密碼。
- 工作階段會在 `closeSocket()` 與 `end()` 時被清除。

當 `ESP3D_AUTHENTICATION_FEATURE` **停用**時，每則訊息都會自動取得 `ESP3DAuthenticationLevel::admin`。

完整的驗證生命週期請參閱 [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。

---

## 資料流

### RX 路徑（接收至指令派送）

```mermaid
flowchart LR
    subgraph "lwIP / WiFi"
        NET[網路位元組]
    end
    subgraph "readSockets()"
        RECV["recv() 存入 _data"]
        LA["組裝成行後存入 _buffer[s]"]
        FLUSH["逾時輸出（1500 毫秒）"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[權限檢查／工作階段查詢]
        BUILD["建立 ESP3DMessage<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - RX 佇列]
        EVICT["已滿時移除舊訊息<br/>（先處理再重試）"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar 或緩衝區已滿| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|佇列已滿| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**行框處理：**字元會不斷累積在 `_buffer[s]` 中，直到偵測到 `'\n'` 或 `'\r'`（`isEndChar()`）或緩衝區已滿（`ESP3D_SOCKET_RX_BUFFER_SIZE`）為止。1500 ms 的空閒逾時同樣會觸發 flush，確保未完成的指令不會遺失。

### TX 路徑（回應傳送）

```mermaid
flowchart LR
    CMD2[esp3dCommands / GCode 主機]
    TXQ2[TX 佇列]
    ROUTE{request_id.id}
    ALL[廣播給所有用戶端]
    ONE[單播至符合的 socket]
    SEND[sendToSocket]

    CMD2 -->|處理訊息| TXQ2
    TXQ2 -->|handle 中的 popTx| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**`sendToSocket()` 內部實作：**
- 迴圈執行，直到所有 `len` 位元組都寫入完成。
- 當發生 `EAGAIN`/`EWOULDBLOCK`（WiFi TX 緩衝區已滿）時：每次重試會 Sleep `ESP3D_MINIMAL_WAIT` 毫秒，並受 **5000 毫秒期限** 限制。超過期限後，會放棄此次傳送並回傳 `false`。
- 在每次重試之前，會再次驗證該 socket fd 是否仍由某個用戶端插槽持有——避免在並行的 `closeAllClients()` 之後，寫入已被回收的檔案描述項。
- `send()` 回傳 0 會被視為串流的致命錯誤。

---

## 狀態值

伺服器透過 `ESP3DValuesIndex::socket_server_status` 可觀察值（observable）回報其狀態（參見 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)）：

| 狀態代碼 | 意義 |
|---|---|
| `"."` | 伺服器未啟動（已停用，或位於 `end()` 之後） |
| `"X"` | 監聽中，沒有用戶端連線 |
| `"S"` | 至少有一個用戶端已連線 |
| `"F"` | 上一次連線嘗試驗證失敗 |

[connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 會訂閱此值，以便在 UI 中顯示伺服器狀態。

---

## 設定

這兩個設定都由 `ESP3DSettings` 管理，並儲存在 NVS 中。

| 設定索引 | 類型 | 說明 |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | 使用 `ESP3DState::on` 可啟用伺服器；任何其他值都會跳過 `begin()` |
| `esp3d_socket_port` | `uint32_t` | 伺服器綁定的 TCP 連接埠（通常為 23，供 telnet 風格的存取使用） |

這些設定可從 UI 透過設定清單畫面（`onServerPortClick` / `onServerAddressClick`）進行編輯。UI 流程請參閱 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 建置限制

socket 伺服器受 `SOCKET_SERVER_SERVICE` CMake 選項控管，並遵循 `cmake/sanity_check.cmake` 中強制執行的互斥規則。

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|禁止使用| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|禁止使用| SSDP[SSDP_SERVICE]
    SSrv -->|禁止使用| WEB[WEBUI_SERVER]
    SSrv -->|禁止使用| WSS[WS_SERVER_SERVICE]
    SSrv -->|禁止使用| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|與…互斥| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — 在此開發板上，兩個並行的 WiFi TCP 傳輸會超出可用的 DRAM。
- **WiFi + Bluetooth** — 硬體限制；目標開發板上沒有 PSRAM。

對於預設的 PiBot CNC 手持控制器（pendant）建置，`SOCKET_SERVER_SERVICE` 為 **OFF**（改為啟用 WebUI + SSDP）。只有在將手持控制器作為 telnet 端點使用、且不使用網頁介面時，才啟用此選項。

完整相容性矩請參見 `docs/features/feature_resource_matrix.md`。

---

## 記憶體佈局

所有緩衝區都在 `begin()` 中以堆積方式配置，並在 `end()` 中釋放；任何一部分失敗時都會進行完整的回滾。

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` 是專為了 `_buffer` 指標陣列而使用，這樣 `begin()` 中的回滾迴圈就能安全地對尚未初始化的槽位呼叫 `free(_buffer[s])`（這些槽位必定為 `NULL`）。關於 ESP32 記憶體限制的指引，請參閱 `docs/guides/esp32_memory_constraints.md`。

---

## 並行模型

```mermaid
graph TD
    subgraph "核心 1 - LVGL 任務"
        UI[UI 回呼 / 設定寫入]
    end
    subgraph "核心 ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph "共用資源"
        RXQ_S[(RX 佇列 - _rx_mutex)]
        TXQ_S[(TX 佇列 - _tx_mutex)]
        SESS[驗證工作階段清單 - _sessions_mutex]
        VALS[esp3dXValues - 內部互斥鎖]
    end

    UI -->|讀取/寫入設定| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[命令分派環境] --> TXQ_S
    CMD_CTX --> SESS
```

- **RX 與 TX 佇列**由專屬的 pthread mutex 保護，這些 mutex 透過 `setRxMutex()` / `setTxMutex()` 註冊至基底類別。
- **驗證工作階段串列**由 `esp3dAuthenthicationService` 內部的 `_sessions_mutex` 保護。
- **`esp3dXValues`** 有自己的內部 mutex；`set_value()` 可安全地從任何任務呼叫。
- `_clients[]`、`_data` 與 `_buffer` **僅由 RX 任務存取**；它們不需要外部鎖。
- `end()` 會**先**等待 RX 任務結束（最長 1000 ms），**再**銷毀 mutex 並釋放緩衝區，以避免 use-after-free。

---

## 與其他模組的關係

| 模組 | 關係 |
|---|---|
| [socket_client.md](socket_client.md) | 同層的傳輸模組——在編譯時互斥；client 主動向外撥接，server 則接受連線 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | `ESP3DClient` 基底類別提供雙端佇列（dual-deque）訊息佇列與 mutex 輔助函式 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 最終透過 `esp3dCommands` 接收由 server 的 RX 佇列路由而來的指令 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 串流流程，會產生導向特定 socket fd 的 TX 訊息 |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 每個已連線 client 的工作階段建立、查詢與拆除 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` 訂閱 `socket_server_status`；`settings_list_screen` 編輯連接埠／啟用設定 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | 另一種基於 WebSocket 的傳輸方式；無法與 socket server 共存於同一個建置中 |
| `docs/features/feature_resource_matrix.md` | 完整的 WiFi / CNC 傳輸相容性矩陣與資源 ticket 計算 |
| `docs/guides/esp32_memory_constraints.md` | 與多緩衝區配置策略相關的堆積碎片化指引 |

---

## API 參考

### 公開方法

| 方法 | 說明 |
|---|---|
| `bool begin()` | 讀取設定、配置資源、建立任務。成功時或 server 被刻意停用時回傳 `true`。 |
| `void end()` | 通知任務結束、關閉所有 socket、銷毀 mutex、釋放緩衝區。可安全地從任何任務呼叫，包括 RX 任務本身。 |
| `void handle()` | 處理一則 RX 訊息（送至 `esp3dCommands`）與一則 TX 訊息（送至 sockets）。由 RX 任務每 10 ms 呼叫一次。 |
| `void process(ESP3DMessage* msg)` | 依優先順序將一則輸出訊息排入佇列；入列後呼叫 `flush()`。 |
| `void flush()` | 無動作（保留以維持與 `ESP3DClient` 的 API 相容性）。 |
| `bool startSocketServer()` | 建立、綁定並監聽 TCP socket。由 RX 任務呼叫一次。 |
| `bool getClient()` | 接受一個待處理的連線、進行設定（非阻塞、TCP_NODELAY），並傳送歡迎訊息。 |
| `void readSockets()` | 在所有已啟用的 client socket 上進行非阻塞 `recv`；將行組裝進各 client 的緩衝區。 |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | 進行權限檢查，並將完整的一行接收資料排入 RX 佇列。 |
| `uint clientsConnected()` | 回傳目前已啟用的 client 槽位數量。 |
| `bool isConnected()` | 若至少有一個 client 已連線則回傳 `true`。 |
| `bool isRunning()` | 任務迴圈仍在運作時回傳 `true`。 |
| `bool started()` | 在 `begin()` 成功後回傳 `true`。 |
| `uint32_t port()` | 回傳目前設定的 TCP 連接埠。 |
| `ESP3DSocketInfos* getClientInfos(uint index)` | 回傳槽位 `index` 的 client 資訊結構指標，若該槽位為空則回傳 `nullptr`。 |
| `void closeAllClients()` | 關閉所有已啟用的 client socket（由 `end()` 及強制拆除時呼叫）。 |
| `void resetTaskHandle()` | 設定 `_xHandle = NULL`；由 RX 任務在 `vTaskDelete(NULL)` 之前立即呼叫。 |

---

## 編譯期巨集

| 巨集 | 預設值 | 效果 |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | 同時存在的 TCP client 上限 |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *(未定義)* | 定義後可抑制 client 連線時傳送的歡迎橫幅 |
| `ESP3D_AUTHENTICATION_FEATURE` | 建置期 | 啟用基於密碼的逐工作階段驗證 |
| `KEEPALIVE_IDLE` | `5` | TCP keep-alive 閒置秒數（已定義；`setsockopt` 呼叫尚未套用） |
| `KEEPALIVE_INTERVAL` | `5` | TCP keep-alive 間隔秒數（保留供未來使用） |
| `KEEPALIVE_COUNT` | `1` | TCP keep-alive 重試次數（保留供未來使用） |

---

## a14 變更

- **每一行都檢查層級**（而非僅检查工作階段的第一行）：有效的工作階段會重設計其閒置逾時（`[ESP510]STREAM=`）；工作階段已失效（逾時、登出、密碼錯誤）時，client 會再度變成訪客，且新的 `pwd=` 會開啟一個新工作階段，而不是在重新連線前丟棄每一行。訪客只能傳送 ESP 指令（每則指令會檢查自己的層級；登入或讀取 `[ESP500]` 即由此進行）；其他行則得到與 ESP3D 相同的拒絕文字。
- **輸出過濾（X7）。** 廣播資料（機器串流、記錄）只傳給已驗證且閒置未超過串流逾時的 client；導向該 client 的回應一律會送出。過濾狀態在該行被處理前即已設定。`revoke()` 服務於 `[ESP500]LOGOUT`。
- **自身的回應立即送出**（`processRxMsg()` / `sendOwnAnswer()`）；來自 telnet 記錄後端的記錄行永不走該直接路徑，而是留在佇列中以非阻塞方式處理。
- **觀察者丟棄。** 當 telnet client 來不及處理時，會丟棄複本（犧牲觀察者，絕不犧牲系統），並_with_ 速率限制發出警告（每秒一次並附計數；時間戳記在記錄前更新，因為使用 telnet 記錄後端時，警告會再經由 `process()` 回來），不使用 `esp3d_log_e`，也不為呼叫端的 CNC 任務增加額外工作。
- `socket_server_status`（`S` client、`X` 無、`F` 驗證失敗、`.` 已停止）現在存在於數值定義中，因此其更新不再失敗（[values.md](values.md)）。

另請參見 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) 與 [authentication.md](authentication.md)。

---

## 已知限制與設計備註

- **`SO_REUSEADDR` 被註解掉** — 用於解決快速重啟後出現「address already in use」的變通做法已被註解掉，並參照 ESP-IDF issue `#6394`。快速的 `end()` → `begin()` 循環，依 lwIP 的 TIME_WAIT 狀態而定，可能會經歷短暫的連接埠不可用期間。
- **TCP keep-alive 未套用** — `KEEPALIVE_*` 常數已定義，但對應的 `setsockopt(SO_KEEPALIVE, ...)` 呼叫並不存在。只有在 `recv()` 或 `send()` 失敗或回傳 0 時，才會偵測到失效的 client。
- **廣播語意** — `request_id.id == 0` 的 TX 訊息會傳給**所有**已連線的 client。GCode host 會在 `request_id` 中設定正確的 socket fd，使回應為單播；而來自 `[ESP...]` 指令的確認訊息則依來源而定，可能是廣播。
- **RX 滿時的佇列淘汰** — 當 RX 佇列已滿時，最舊的訊息會被 `esp3dCommands` 盡速處理而非丟棄，在背壓下維持指令順序，代價是處理路徑上增加延遲。
- **僅支援 IPv4** — server 只綁定 `AF_INET` / `INADDR_ANY`。不支援 IPv6。
