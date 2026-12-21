---
title: "序列用戶端模組"
---

# 序列用戶端模組

## 簡介

**Serial Client** 模組（`main/modules/serial/`）實作了以 UART 為基礎的硬體序列傳輸，用於與 CNC 工具機通訊。在預設的吊掛式控制器組態（serial/USB CNC + WiFi 遠端）中，它是主要的 CNC 連結，吊掛式控制器透過直接的 UART 連線與 CNC 控制器（FluidNC、grbl、grblHAL）通訊。

本模組提供全雙工、行導向的 UART 通道、雙向訊息佇列（使用共用的 `ESP3DClient` 基礎設施）、自動連線交握、定期 ping／未活動逾時機制，以及執行期間變更鮑率與 RX/TX 接腳互換的控制功能。

> **建置模型注意事項：** 同一時間只有一種 CNC 傳輸方式處於作用狀態。當 `SOCKET_CLIENT_SERVICE` 為 OFF（預設值）時，序列即為 CNC 連結。完整的傳輸選擇模型請見 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)，記憶體限制請見[功能資源矩陣](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 架構總覽

```mermaid
graph TB
    subgraph "序列用戶端模組"
        CFG["esp3d_serial_config_t<br/><small>esp3d_serial_config.h</small>"]
        CLIENT["ESP3DSerialClient<br/><small>esp3d_serial_client.h/.cpp</small>"]
        RXTASK["esp3d_serial_rx_task<br/><small>FreeRTOS 任務</small>"]
    end

    subgraph "核心平台"
        BASE["ESP3DClient（基礎）<br/><small>esp3d_client.h</small>"]
        CMD["ESP3DCommands<br/><small>esp3d_commands.h</small>"]
        SETTINGS["ESP3DSettings / NVS<br/><small>esp3d_settings.h</small>"]
        VALUES["ESP3DValues<br/><small>esp3d_values.h</small>"]
    end

    subgraph "CNC 整合"
        GCODEHANDLER["ESP3DGCodeHandlerService<br/><small>esp3d_gcode_handler_service.h</small>"]
        GCODEHOST["ESP3DGCodeHostService<br/><small>esp3d_gcode_host_service.h</small>"]
    end

    subgraph "ESP-IDF UART 驅動程式"
        UART["uart_driver / GPIO"]
    end

    subgraph "UI / 顯示"
        UI["ESP3DValues:<br/>connection_status<br/>server_status"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> RXTASK
    RXTASK --> CLIENT
    CLIENT --> CMD
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODEHANDLER
    GCODEHANDLER --> GCODEHOST
    CLIENT --> UART
    UART --> CLIENT
    VALUES --> UI

    style CLIENT fill:#4a90d9,color:#fff
    style RXTASK fill:#5ba85b,color:#fff
    style CFG fill:#d97a4a,color:#fff
```

---

## 檔案參考

| 檔案 | 角色 |
|---|---|
| `main/modules/serial/esp3d_serial_config.h` | 設定結構體 `esp3d_serial_config_t` |
| `main/modules/serial/esp3d_serial_client.h` | 類別宣告 `ESP3DSerialClient` |
| `main/modules/serial/esp3d_serial_client.cpp` | 實作 + FreeRTOS 任務 |

---

## 核心元件

### `esp3d_serial_config_t`

定義於 `esp3d_serial_config.h`。它將所有 UART 驅動程式參數集中在單一結構體中，讓用戶端可以在不將常數散落於程式各處的情況下（重新）進行設定。

```c
typedef struct {
    uart_port_t   port;             // UART_NUM_0 / UART_NUM_1 / UART_NUM_2
    gpio_num_t    rx_pin;           // Physical RX GPIO
    gpio_num_t    tx_pin;           // Physical TX GPIO
    gpio_num_t    rts_pin;          // RTS GPIO (GPIO_NUM_NC if unused)
    gpio_num_t    cts_pin;          // CTS GPIO (GPIO_NUM_NC if unused)
    bool          swap_rx_tx;       // Runtime pin-swap flag
    uart_config_t uart_config;      // ESP-IDF standard UART config (baud, bits, parity…)
    size_t        rx_buffer_size;   // Driver RX ring-buffer (bytes)
    size_t        tx_buffer_size;   // Driver TX ring-buffer (bytes)
    uint16_t      rx_flush_timeout; // ms — flush partial line if no new byte arrives
    uint32_t      task_priority;    // FreeRTOS priority for the RX task
    uint32_t      task_stack_size;  // RX task stack in bytes
    BaseType_t    task_core;        // Core affinity (0 or 1)
} esp3d_serial_config_t;
```

唯一的全域實體 `esp3dSerialConfig` 是在編譯時期，由透過 `serial_def.h` → `board_config.h` 所定義的開發板專屬巨集（`UART_PORT_IDX`、`UART_RX_PIN`、`UART_TX_PIN` 等）來填入。`loadSettings()` 接著會在執行時期從 NVS 覆寫 `baud_rate` 與 `swap_rx_tx`。

---

### `ESP3DSerialClient`

宣告於 `esp3d_serial_client.h`，繼承自 `ESP3DClient`（請參見 [`esp3d_core.md`](esp3d_core.md)）。

#### 類別圖

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +enqueueTxByPriority(msg) bool
        +setRxMaxSize(max)
        +setTxMaxSize(max)
        #purgeRxByOrigin()
        #purgeTxByOrigin()
    }

    class ESP3DSerialClient {
        +configure(config) bool
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +readSerial()
        +pushMsgToRxQueue(msg, size) bool
        +isEndChar(ch) bool
        +started() bool
        +canSendData() bool
        +isActive() bool
        +reconnect()
        +disconnect()
        +change_baud_rate(baud) esp_err_t
        +swap_rx_tx(swap) esp_err_t
        +resetInitCommand()
        +isInitCommandSent() bool
        +markInitCommandSent()
        +resetTaskHandle()
        #loadSettings()
        -sendInitCommand()
        -sendPingCommand()
        -_configure_uart_pins()
        -_config esp3d_serial_config_t*
        -_xHandle TaskHandle_t
        -_started bool
        -_active bool
        -_data uint8_t*
        -_buffer uint8_t*
        -_bufferPos size_t
        -_init_command_sent bool
        -_ping_command_sent bool
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
    }

    ESP3DClient <|-- ESP3DSerialClient
```

#### 關鍵成員角色

| 成員 | 類型 | 用途 |
|---|---|---|
| `_started` | `bool` | UART 驅動程式已安裝，且 RX 任務正在執行 |
| `_active` | `bool` | 已啟用處理功能。`disconnect()` 之後為 `false`，`reconnect()` 之後為 `true` |
| `_init_command_sent` | `bool` | 已向 CNC 傳送初始化交握；在逾時／重連／中斷連線時重設 |
| `_ping_command_sent` | `bool` | 已派遣 Ping（僅供資訊參考；用於保護 ping 追蹤） |
| `_data` | `uint8_t*` | 原始讀取緩衝區 — `uart_read_bytes()` 的直接輸出 |
| `_buffer` | `uint8_t*` | 行組裝緩衝區 — 累積位元組直到遇到 `\n`/`\r` 或緩衝區額滿 |
| `_bufferPos` | `size_t` | `_buffer` 中目前寫入的位置 |
| `_config` | ptr | 指向使用中設定結構的指標（指向 `esp3dSerialConfig`） |
| `_xHandle` | `TaskHandle_t` | `esp3d_serial_rx_task` 的控代（handle）；由該任務在自行刪除前清除 |

---

## 生命週期管理

```mermaid
sequenceDiagram
    participant System as ESP3DX::begin()
    participant Client as ESP3DSerialClient
    participant UART as ESP-IDF UART 驅動程式
    participant Task as esp3d_serial_rx_task
    participant CNC as CNC 控制器

    System->>Client: begin()
    Note over Client: 若 BT 未使用則釋放 BT 記憶體
    Client->>Client: loadSettings() → NVS 鮑率／交換
    Client->>Client: malloc(_data, _buffer)
    Client->>Client: pthread_mutex_init(rx, tx)
    Client->>UART: uart_driver_install()
    Client->>UART: uart_param_config()
    Client->>Client: _configure_uart_pins()
    Client->>Client: _started=true, _active=true
    Client->>Task: esp3d_task_create_pinned()

    loop while started()
        Task->>Client: readSerial()
        alt isActive()
            Client->>UART: uart_read_bytes()
            UART-->>Client: 原始位元組
            Client->>Client: 組裝成行 → pushMsgToRxQueue()
        else
            Client->>Client: wait(ESP3D_MINIMAL_WAIT)
        end
    end

    System->>Client: end()
    Client->>Client: _started=false
    Client->>Client: clearRxQueue(), clearTxQueue()
    Note over Client: 等待最多 500 ms 讓任務結束
    Client->>UART: uart_driver_delete()
    Client->>Client: free(_data, _buffer)、銷毀互斥鎖
```

### `begin()`

1. **BT 記憶體釋放** — 若未選取 `ESP3D_BT_SERIAL_FEATURE` 與 `ESP3D_BT_BLE_FEATURE`，則釋放 BT 控制器記憶體（可回收約 70 KB DRAM）。
2. **佇列大小** — RX 最大 4 KB（非 CNC 輸出為 2 KB），TX 最大 4 KB（可在 115 200 鮑率下一次緩衝完整的 `[ESP0]` 說明輸出）。
3. **`loadSettings()`** — 從 NVS 讀取 `esp3d_baud_rate` 與 `esp3d_swap_rx_tx`；數值無效時改用預設值。
4. **緩衝區配置** — 兩塊各為 `rx_buffer_size` 位元組的 `malloc()` 配置；配置失敗即中止，並記錄可用堆積與最大可用區塊。
5. **互斥鎖初始化** — RX 佇列與 TX 佇列各自使用一個 `pthread_mutex_t`。
6. **UART 驅動程式安裝** — 呼叫 `uart_driver_install()`，環形緩衝區設為兩倍以保留餘裕。
7. **引腳設定** — 由 `_configure_uart_pins()` 處理選擇性的接腳交換。
8. **任務建立** — 在設定的核心上呼叫 `esp3d_task_create_pinned()`。
9. **初始狀態** — 若序列埠為輸出端用戶端，則透過 `ESP3DValues` 設定 `connection_status = "T"`（連線中）。

### `end()`

以相反順序優雅地關閉：透過清除 `_started` 通知任務，最多等待 500 ms 讓任務自行刪除（任務會在 `vTaskDelete(NULL)` 之前呼叫 `resetTaskHandle()`），若卡住則強制刪除，接著銷毀互斥鎖（將基底類別的指標設為 null，避免再次進入時因殘留互斥鎖而出現未定義行為）、解除安裝 UART 驅動程式，最後釋放緩衝區。

### `disconnect()` / `reconnect()`

| 動作 | `disconnect()` | `reconnect()` |
|---|---|---|
| `_active` | `false` | `true` |
| `_init_command_sent` | `true`（抑制重新初始化） | `false`（允許重新初始化） |
| UART RX 環形緩衝區 | 已清空 | 已清空 |
| Client RX 佇列 | 已清空 | 已清空 |
| Client TX 佇列 | **已清空** | 未清空 |
| `connection_status` | `"?"` | `"T"`（連線中） |
| 立即 ping | — | 是（透過 `sendPingCommand()`） |

`disconnect()` 會清空 TX 佇列，避免殘留的串流／指令碼流量在無人值守的目標上逾時。`reconnect()` 由 UI 的重試按鈕呼叫——它會先清除殘留的 RX 資料，然後立即送出 ping，讓 CNC 不必等待最長 10 秒的週期性 ping 計時器即可回應。

---

## 連線狀態機

```mermaid
stateDiagram-v2
    [*] --> Stopped

    Stopped --> Connecting : begin()
    note right of Connecting : connection_status = 'T'

    Connecting --> Connected : 收到有效資料\nsendInitCommand() 觸發\nGCode 處理常式確認身分
    note right of Connected : connection_status = 'C'

    Connected --> Connecting : 30 秒無活動逾時\n重設 _init_command_sent
    Connected --> Disconnected : 呼叫 disconnect()
    note right of Disconnected : connection_status = '?'

    Connecting --> Disconnected : 30 秒逾時且未傳送初始化\n卡在 T 狀態並強制變為問號

    Disconnected --> Connecting : 呼叫 reconnect()
    note right of Connecting : connection_status = 'T'\n立即傳送 ping

    Connected --> Stopped : end()
    Connecting --> Stopped : end()
    Disconnected --> Stopped : end()
```

**狀態碼**用於 `ESP3DValuesIndex::connection_status`：

| Code | 意義 |
|---|---|
| `"T"` | 連線中／嘗試連線 |
| `"C"` | 已連線並已完成識別 |
| `"?"` | 已中斷連線／未知 |
| `"U"` | 未初始化（在 `begin()` 之前） |

---

## 資料流

### RX 路徑（CNC → 手持盒）

```mermaid
flowchart TD
    UART_HW["UART 硬體接收"] -->|ISR 填入環形緩衝區| DRIVER["ESP-IDF UART 驅動程式"]
    DRIVER -->|uart_read_bytes 10 ms 逾時| RXTASK["esp3d_serial_rx_task"]
    RXTASK --> READSERIAL["readSerial()"]

    READSERIAL -->|位元組迴圈| ASSEMBLE["_buffer 中的行組裝\n累積直到換行或緩衝區滿"]
    ASSEMBLE -->|完整行| FILTER{"BT 雜訊過濾\n僅限 ESP3D_DISPLAY_FEATURE"}
    FILTER -->|以 DISCONNECT 開頭| VALUPDATE["connection_status = 問號\n重設初始化旗標"]
    FILTER -->|以 SCANNING 開頭| DROP["靜默捨棄"]
    FILTER -->|有效行| PUSH["pushMsgToRxQueue()"]
    PUSH -->|ESP3DMessage| RXQUEUE["RX Queue\nESP3DClient 佇列\n上限 4 KB"]
    RXQUEUE -->|在 LVGL 任務上處理| CMD["esp3dCommands.process(msg)"]
    CMD --> GCODEHANDLER["ESP3DGCodeHandlerService\n解析回應\n更新顯示數值"]
    CMD --> RENDER["ESP3DRenderingClient\n若 target = all_clients"]
```

### TX 路徑（Pendant → CNC）

```mermaid
flowchart TD
    GCODEHOST["GCode 主機 / UI 指令"] -->|處理訊息| TXENQUEUE["enqueueTxByPriority\n高優先度排到佇列最前面"]
    TXENQUEUE --> TXQUEUE["TX 佇列\nESP3DClient deque\n最大 4 KB"]
    TXQUEUE -->|在 LVGL 任務中處理| GATE{"canSendData\n_started 且 _active"}
    GATE -->|斷線後為 false| HOLD["TX 暫停\n等待重新連線"]
    GATE -->|true| WRITE["uart_write_bytes()"]
    WRITE --> UART_HW["UART 硬體 TX"]
```

**關鍵設計要點：**
- RX 任務會呼叫 `readSerial()`，它會在 `uart_read_bytes()` 內部阻塞最長 10 ms。為了在 GCode 串流傳輸期間將 ACK 延遲降到最低，沒有加入額外的 `vTaskDelay`。
- TX 的資料排空（drain）在 LVGL 任務（Core 1）的 `handle()` 中執行，並由 `canSendData()` 把關。這可避免在 `_active == false` 時排空 TX。
- `handle()` 中 RX 的資料排空**刻意**不受 `_active` 把關，如此在斷線事件發生期間，送進來的韌體回應仍會被處理。
- 當 RX 佇額已滿時，`pushMsgToRxQueue()` 會立即處理舊訊息（`esp3dCommands.process()`）來騰出空間，而不是默默丟棄新進來的訊息。

---

## Ping 與閒置逾時

此機制只有在啟用 `ESP3D_DISPLAY_FEATURE` 時才會被編譯，且只有在 serial（或 `uart_ext`）為作用中的輸出用戶端時才會執行。

```mermaid
sequenceDiagram
    participant Task as readSerial() 迴圈
    participant GCode as esp3dGcodeHandler
    participant Values as ESP3DValues

    Note over Task: lastActivity 在首次呼叫時初始化為 millis()
    Note over Task: lastPing 在首次呼叫時初始化為 millis()

    loop 每次呼叫 readSerial() 時
        Task->>Task: age = now - lastActivity
        Task->>Task: pingAge = now - lastPing

        alt age > 10 000 ms 且 pingAge > 10 000 ms
            Task->>GCode: sendPingCommand()
            Task->>Task: lastPing = now
        end

        alt age > 30 000 ms 閒置逾時
            alt _init_command_sent == true 表示已連線
                Task->>Values: connection_status = "?"
                Task->>Values: server_status = "?"
                Task->>Task: _init_command_sent = false
            else init 從未送出，卡在 T
                Task->>Values: connection_status = "?"
            end
            Task->>Task: lastActivity = now，為下一個週期重新啟用
        end
    end

    Note over Task: 收到有效資料會更新 lastActivity
    Note over Task: BT DISCONNECT 的雜訊會重設 init 旗標與狀態
```

**常數：**

| 常數 | 數值 | 用途 |
|---|---|---|
| `ESP3D_PING_INTERVAL` | 10 000 ms | 閒置時自動 ping 之間的間隔 |
| `ESP3D_INACTIVITY_TIMEOUT` | 30 000 ms | 在多少 ms 內沒有有效資料就判定為斷線。透過 `gcodeHostService.linkSilenceTimeoutMs()`：grblHAL 回原點循環（`firmware_status` `HOME`）→ 若該設定較長則採用回原點逾時設定（grblHAL 在回原點期間保持靜默） |

BT 模組的 `SCANNING` 行不會更新 `lastActivity`，因此即使接上了會週期性輸出資料的藍牙橋接模組，ping／逾時循環仍能正常運作。

---

## 初始化交握

```mermaid
sequenceDiagram
    participant Client as ESP3DSerialClient
    participant Handler as ESP3DGCodeHandlerService
    participant CNC as CNC 控制器

    Note over Client: 首次收到來自 CNC 的有效資料

    Client->>Client: sendInitCommand()
    alt _init_command_sent == false
        Client->>Handler: getInitCommand()
        Handler-->>Client: 例如 FluidNC 為 dollar-I 加換行，無目標時則留空
        alt 指令非空
            Client->>Client: 建立 ESP3DMessage\norigin=serial type=unique
            Client->>Client: addTxData(msg)
            Client->>Client: _init_command_sent = true
            Client->>Handler: resetStartupCommandsSent()
            Client->>CNC: 透過 UART TX 傳送指令
            CNC-->>Client: 身分識別回應
            Note over Client: GCode 處理程式解析回應\n設定 connection_status = 'C'
        else 命令是空的
            Client->>Client: _init_command_sent = true
            Note over Client: TARGET_IS_NONE 建置已略過交握
        end
    else 已傳送
        Client->>Client: 無動作
    end
```

---

## 執行階段設定

### 鮑率變更（`change_baud_rate`）

```mermaid
sequenceDiagram
    participant UI as 設定畫面
    participant Client as ESP3DSerialClient
    participant UART as UART 驅動程式

    UI->>Client: change_baud_rate(new_baud)
    Client->>Client: 重設 _init_command_sent 與 _ping_command_sent
    Client->>Client: pthread_mutex_lock rx_mutex 與 tx_mutex
    Client->>Client: flush()
    Client->>UART: uart_set_baudrate(port, new_baud)
    Client->>Client: _config.uart_config.baud_rate = new_baud
    Client->>Client: pthread_mutex_unlock tx_mutex 與 rx_mutex
    Client->>UART: uart_get_baudrate() 驗證實際速率
```

重設 `_init_command_sent` 可確保在 CNC 回應後，交握程序會以新的鮑率重新執行一次。

### RX/TX 引腳對調（`swap_rx_tx`）

某些線材配置在實體上將 RX 與 TX 交叉連接。`swap_rx_tx(bool)` 會透過 `esp_rom_gpio_connect_out/in_signal()` 重新指派 GPIO 訊號，而無需重新安裝 UART 驅動程式。此設定會由 Settings 畫面寫入並保存至 NVS。

```mermaid
flowchart LR
    A["swap_rx_tx == false"] -->|正常| B["TX 訊號接到 tx_pin\nRX 訊號接到 rx_pin"]
    C["swap_rx_tx == true"] -->|已交換| D["TX 訊號接到 rx_pin\nRX 訊號接到 tx_pin"]
    B --> E["gpio_reset_pin 兩個實體引腳\nesp_rom_gpio_connect 連接訊號\n對邏輯 RX 使用 gpio_set_pull_mode PULLUP\n_bufferPos 重設為 0"]
    D --> E
```

`_configure_uart_pins()` 會同時被 `begin()` 和 `swap_rx_tx()` 呼叫，因此接腳設定永遠保持一致。

---

## 記憶體佈局

```mermaid
graph LR
    subgraph "堆積 DRAM"
        D1["_data\nrx_buffer_size 位元組\n原始 uart_read_bytes 輸出"]
        D2["_buffer\nrx_buffer_size 位元組\n行組裝工作區"]
        MRX["_rx_mutex\npthread_mutex_t"]
        MTX["_tx_mutex\npthread_mutex_t"]
        RXQ["RX 佇列 deque\n最大 4 KB 總負載"]
        TXQ["TX 佇列 deque\n最大 4 KB 總負載"]
    end

    subgraph "UART 驅動程式緩衝區"
        URX["UART RX 環形緩衝區\nrx_buffer_size x 2"]
        UTX["UART TX 環形緩衝區\ntx_buffer_size"]
    end
```

**配置規則（依 ESP32 記憶體限制）：**
- `_data` 與 `_buffer` 都在 `begin()` 中以 `malloc()` 配置。若任一失敗，`begin()` 會記錄總可用 heap 與最大可用區塊，然後回傳 `false`。
- 緩衝區會在 `end()` 中於函式回傳前以 `free()` 釋放。
- `rx_buffer_size` 來自 `UART_RX_BUFFER_SIZE * 2`（板級設定）；UART 驅動的環形緩衝區會再加倍一次（`rx_buffer_size * 2`），以保留驅動程式餘量。
- TX 佇列上限為 4 KB，讓完整的 `[ESP0]` 說明輸出（約 2700 位元組）能一次通過。在 115 200 鮑率下，UART 每 10 ms tick 約排空 115 位元組；1 KB 的上限會造成 livelock，每個排空週期釋放的量少於下一筆項目新增的量。
- 關於 heap、碎片化，以及影響容量決策的 WiFi 與 BT RAM 取捨，請見 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## a14 變更

- **自身回覆一次送出。** 收到的訊息會經過 `processRxMsg()`，而 `process()` 會先呼叫 `sendOwnAnswer()`：對在此連結上收到的指令所做的長回覆（`[ESP400]`、`[ESP0]`、`[ESP740]`…）會一次寫入，而不是讓 TX 佇列溢位。傳輸層的寫入已抽 into `writeTxMsg()`，與 `handle()` 的 TX 排空共用。
- **低記憶體准入與遺失行。** 每一行收到的資料先經過 `rxAdmit()`（被拒絕的行會刻意丟棄）；配置失敗會呼叫 `esp3d_rx_line_lost()`，未送往 CNC 的行會呼叫 `esp3d_tx_line_lost()`（其 `ok` 永遠不會來，S21）。請見 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)，「Lost Lines, Input Overflow and Resets」。
- **兩種角色。** 當 serial / UART Ext 是 CNC 輸出時，`isCncLink()` 為 true：控制器回應、無驗證。否則 UART0 是**指令主控台**：在有驗證的情況下（且 serial 驗證未被停用），其層級由用戶端保存，並透過 `checkCommandChannelLine()` 在**每一**行檢查；guest 只能送出 ESP 指令，只會收到自己指令的回覆（沒有機台資料流），其他情況則收到拒絕文字；`logout()` 處理 `[ESP500]LOGOUT`。（重）啟動的主控台以 guest 身分開始。請見 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)，第 2.2 節。
- **UART 溢位偵測（輸入溢位 S7）。** 在沒有流量控制的情況下，當 RX 環形緩衝區已滿時，驅動程式會遺失行內的位元組，這可能以被截斷但仍有效的 G-code 形式送到 CNC。只有為了觀察 `UART_FIFO_OVF` / `UART_BUFFER_FULL` 才安裝 UART 事件佇列（`UART_EVENT_QUEUE_SIZE` = 20）；`readSerial()` 在不阻塞每次迴圈的情況下排空它，而 `checkUartOverflow()` 也會偵測到事件已被丟棄時發現已滿的環形緩衝區。反應：緩衝的資料會被清除，目前這行以及該殘行的其餘部分直到下一個結束字元都會被丟棄，且此損失會回報為來源的本地緩衝區溢位（在 CNC 連結上會重設流程，資料流以錯誤停止）。暫停期間的事件屬於已清除的資料，不算損失。
- **完整寫入。** 當 TX 環形緩衝區已滿時，`uart_write_bytes()` 可能回傳部分計數；剩餘部分過去會被丟棄，導致 G-code 在中間被截斷（`S1000` → `S1`）。用戶端現在會迴圈直到整則訊息寫入完成，在沒有進展時睡眠一個實際 tick，並在 TX 緩衝區停滯約 500 ms 後放棄。
- **開機 ping。** gcode host 任務一執行就會送出 ping（如同 `reconnect()`），因此已經在運行的控制器會立刻回覆，而等待 `server_status` `C` 的啟動序列就不必等待第一次 10 秒 ping。初始化指令（`$I`）直接寫入 TX 佇列，不經過 gcode host，因為它是在 host 指令可能卡在等待 `ok` 時送出的；其 `ok` 對 host 而言是未預期的，host 絕不會讓這類 ack 結束尚未送出的指令。
- **穩健的 `begin()`。** 不使用 `ESP_ERROR_CHECK`（失敗不得 `abort()`）；驅動程式安裝後的任何失敗都會透過 `end()` 回滾，讓之後的 `begin()` 從乾淨狀態開始。
- **限速的丟棄回報。** 由 `pushMsgToRxQueue()` 丟棄的 RX 訊息每秒回報一次並附上計數（在資料洪流下每行一則錯誤記錄會讓核心 0 的任務忙碌到任務看門狗觸發，2026-10-20）。
- 回報的用戶端類型在它是輸出用戶端時為 `uart_ext`，否則為 `serial`。

---

## 建置期功能旗標

| 旗標 | 對本模組的影響 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 啟用 BT 雜訊過濾、ping/逾時迴圈，以及透過 `ESP3DValues` 更新 `connection_status` / `server_status` |
| `ESP3D_BT_SERIAL_FEATURE` / `ESP3D_BT_BLE_FEATURE` | 兩者皆不存在時，`begin()` 會呼叫 `esp_bt_controller_mem_release(ESP_BT_MODE_BTDM)` 以回收 BT RAM |
| `ESP3D_UART_EXT_FEATURE` | 當該用戶端為作用中的輸出用戶端時，RX 訊息的 `origin` / `target` 設為 `uart_ext` |
| `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` | 強制所有傳入 RX 訊息的 `authentication_level = admin` |
| `TARGET_IS_NONE` | 跳過 `swap_rx_tx` 的 NVS 讀取；`getInitCommand()` 回傳 `""`（跳過交握） |
| `CONFIG_UART_ISR_IN_IRAM` | 為 UART 驅動程式 ISR 設定 `ESP_INTR_FLAG_IRAM`，避免 flash 操作期間因 cache miss 而停滯 |

---

## 與其他模組的整合

```mermaid
graph TD
    SC["ESP3DSerialClient"] -->|"process(msg)"| CMD["esp3dCommands\nRX 分派"]
    SC -->|uart_write_bytes| CNC["CNC 控制器\nFluidNC / grbl / grblHAL"]
    CNC -->|UART RX| SC

    SC -->|set_value| VAL["ESP3DValues\nconnection_status\nserver_status"]
    VAL --> UI["UIManager / Screen 回呼\n連線狀態顯示"]

    SC -->|getInitCommand\nresetStartupCommandsSent\nsendPingCommand| GCODEHANDLER["ESP3DGCodeHandlerService"]
    GCODEHANDLER -->|已解析的回應| GCODEHOST["ESP3DGCodeHostService\n串流／流量控制"]

    SETTINGS["ESP3DSettings NVS"] -->|baud_rate\nswap_rx_tx| SC

    CMD -->|分派| RENDER["ESP3DRenderingClient"]
    CMD -->|分派| GCODEHANDLER

    style SC fill:#4a90d9,color:#fff
```

| 協作者 | 互動 |
|---|---|
| [`esp3d_core.md`](esp3d_core.md) — `ESP3DClient` | 基底類別——雙端佇列（deque）訊息佇列、訊息工廠（`newMsg`、`setDataContent`、`deleteMsg`）、mutex 輔助函式、優先順序入列 |
| [`esp3d_commands.md`](esp3d_commands.md) — `ESP3DCommands` | 每則自佇列取出的 RX 訊息都會呼叫 `process(msg)`；檢查 `getOutputClient()` 以決定路由與雜訊過濾 |
| [`gcode_host.md`](gcode_host.md) — `ESP3DGCodeHandlerService` | `getInitCommand()`、`sendPingCommand()`、`resetStartupCommandsSent()`——針對目標韌體的專屬 hook |
| [`values.md`](values.md) — `ESP3DValues` | 以 `set_value(connection_status / server_status)` 提供 UI 回饋；執行緒安全的 `get_value()` 多載由 RX 任務呼叫 |
| `ESP3DSettings` | 在 `loadSettings()` 時從 NVS 讀取 `readUint32(esp3d_baud_rate)`、`readByte(esp3d_swap_rx_tx)` |
| `ESP3DRenderingClient` | 當序列埠為輸出端用戶端時接收 CNC 回應（訊息目標 = `all_clients`） |
| [`bluetooth_serial`](bluetooth_serial.md) | 兄弟傳輸模組——相同的 `ESP3DClient` 基底與連線狀態模型 |
| [`socket_client.md`](socket_client.md) | 兄弟傳輸模組——相同的 `ESP3DClient` 基底與連線狀態模型 |
| [`usb_serial.md`](usb_serial.md) | 兄弟傳輸模組——相同的 `ESP3DClient` 基底與連線狀態模型 |
| [`gcode_host.md`](gcode_host.md) | 串流流量控制細節、進行中（in-flight）上限機制，以及啟動命令序列 |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | 整體 CNC 韌體整合總覽 |
| [`Communication_Transports.md`](Communication_Transports.md) | 上層模組——四種傳輸模組的完整脈絡 |

---

## 全域實體

```cpp
// esp3d_serial_client.cpp — definition
ESP3DSerialClient serialClient;

// esp3d_serial_client.h — declaration for other translation units
extern ESP3DSerialClient serialClient;
```

`serialClient` 是檔案層級（file-scope）的單例（singleton）。其他模組（GCode 主機、命令派發器、UI 設定畫面）皆透過 `extern` 宣告來參照它。板子設定單例 `esp3dSerialConfig` 定義在同一個 `.cpp` 檔案中，並在 `loadSettings()` 內透過 `configure(&esp3dSerialConfig)` 交給該 client。
