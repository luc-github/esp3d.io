---
title: "Bluetooth Serial (BT SPP) 傳輸模組"
---

# Bluetooth Serial (BT SPP) 傳輸模組

`bluetooth_serial` 模組為 ESP3D pendant 韌體實作了 **Bluetooth Classic Serial Port Profile（SPP）** 傳輸層。它提供到 CNC 機台控制器（FluidNC、grbl、grblHAL）的無線序列連結，無需任何線材，並使用與 [Serial](serial_client.md) 及 [Socket Client](socket_client.md) 傳輸層相同的訊息管線。

> **建置門檻：** 整個模組僅在定義了 `ESP3D_BT_SERIAL_FEATURE` 時才會編譯。在 ESP32（無 PSRAM）上 Bluetooth 與 WiFi 互斥；請參閱[建置限制](#建置限制)。

---

## 目錄

1. [架構總覽](#架構總覽)
2. [元件結構](#元件結構)
3. [連線狀態機](#連線狀態機)
4. [資料流](#資料流程)
5. [初始化時序](#初始化順序)
6. [重新連線邏輯](#重新連線邏輯)
7. [裝置探索（掃描）](#裝置探索掃描)
8. [驗證與 PIN 處理](#驗證與-pin-處理)
9. [組態](#configuration)
10. [NVS 設定](#nvs-設定)
11. [連線狀態值](#連線狀態值)
12. [API 參考](#api-參考)
13. [執行緒安全模型](#執行緒安全模型)
14. [記憶體限制](#記憶體限制)
15. [建置限制](#建置限制)
16. [相關模組](#相關模組)

---

## 架構總覽

此模組位於**通訊傳輸層（Communication Transports）**，與 serial、BLE、USB-serial、socket 及 WebSocket 等用戶端並列。所有傳輸層共用相同的 `ESP3DClient` 基底類別，並匯入相同的 GCode 管線。

```mermaid
graph TD
    subgraph "核心平台"
        CMD["esp3dCommands\n（指令分派器）"]
        VAL["esp3dXValues\n（可觀察值）"]
        SET["esp3dXSettings\n（NVS 設定）"]
        GCH["esp3dGcodeHandler\n（CNC 通訊協定）"]
    end

    subgraph "通訊傳輸層"
        SER["Serial Client\n（UART）"]
        BTS["ESP3DBTSerialClient\n（BT SPP）← 本模組"]
        BLE["BT BLE Client\n（GATT）"]
        SOC["Socket Client\n（WiFi TCP）"]
    end

    subgraph "Bluetooth 堆疊（ESP-IDF）"
        GAP["GAP 層\nesp_bt_gap_*"]
        SPP["SPP 層\nesp_spp_*"]
        BTC["BT 控制器\nesp_bt_controller_*"]
        BDR["Bluedroid 堆疊\nesp_bluedroid_*"]
    end

    subgraph "UI 層"
        SCN["scan_bt_screen\n（裝置選取）"]
        SET_SCN["settings_list_screen\n（位址 / PIN 設定）"]
        CON_SCN["connection_status_screen\n（即時狀態）"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|"GAP 回呼"| BTS
    SPP -->|"SPP 回呼"| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|"setCurrentAddress/Name"| BTS
    CON_SCN -->|"訂閱 connection_status"| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## 元件結構

```mermaid
classDiagram
    class ESP3DClient {
        <<抽象基底類別>>
        +begin() bool
        +handle()
        +end()
        +flush()
        +process(msg) void
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue() bool
        +clearTxQueue() bool
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTSerialClient {
        +begin() bool
        +handle()
        +end()
        +process(msg) void
        +flush()
        +connect() bool
        +disconnect() bool
        +scan(devices) bool
        +isConnected() bool
        +canSendData() bool
        +clearBondedDevices() bool
        +clearTargetDevice() bool
        +setCurrentName(name) bool
        +setCurrentAddress(addr) bool
        +getCurrentName() const char*
        +getCurrentAddress() const char*
        +sppWriteSafe(data, size) esp_err_t
        +resetInitCommand()
        +isReconnectActive() bool
        -_connection_state ConnectionState
        -_spp_handle int
        -_rxBuffer uint8_t*
        -_rxBufferPos size_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_reconnect_delay_ms uint32_t
        -_init_command_sent bool
        -_auth_failed_ volatile bool
        -_connection_closing volatile bool
        -_connection_mutex pthread_mutex_t
        -_rxbuf_mutex pthread_mutex_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -sendInitCommand()
        -setConnectionState(state)
        -sppCallback(event, param)
        -esp_bt_gap_cb(event, param)
    }

    class ConnectionState {
        <<列舉>>
        DISCONNECTED
        CONNECTING
        STABILIZING
        CONNECTED
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name std::string
        +rssi int8_t
    }

    class esp3d_bt_serial_config_t {
        +spp_channel uint32_t
        +device_name char[32]
        +discoverable bool
        +connectable bool
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
    }

    ESP3DBTSerialClient --|> ESP3DClient : 繼承
    ESP3DBTSerialClient --> ConnectionState : 使用
    ESP3DBTSerialClient --> BTDevice : 探索 / 儲存
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : 由其設定
```

### 主要檔案

| 檔案 | 用途 |
|---|---|
| `esp3d_bt_serial_client.h` | `ESP3DBTSerialClient` 類別宣告 |
| `esp3d_bt_serial_client.cpp` | 完整實作 – 生命週期、GAP/SPP 回呼、佇列管理 |
| `esp3d_bt_serial_config.h` | `esp3d_bt_serial_config_t` 結構體 + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | `BTDevice` 結構體（掃描結果：位址、名稱、RSSI） |

---

## 連線狀態機

用戶端透過四種狀態追蹤連結。狀態轉換由送達 Bluedroid BTC 任務的 SPP 與 GAP 回呼所驅動。

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : 呼叫 connect()\nNVS 中的位址有效

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT 成功\nhandle = 有效
    CONNECTING --> DISCONNECTED : ESP_SPP_OPEN_EVT 失敗\n或在 CONNECTING 期間收到 ESP_SPP_CLOSE_EVT\n（清除過期配對）

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS 已逾時（500 ms）\ncanSendData() 觸發 sendInitCommand()
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\n或 ESP_SPP_WRITE_EVT 失敗（無連線）\n或驗證失敗（ESP_BT_GAP_AUTH_CMPL_EVT）

    DISCONNECTED --> CONNECTING : 自動重新連線\n（最多 5 次嘗試，指數退避）
```

**State effects:**

| Transition | Side effect |
|---|---|
| `→ DISCONNECTED` | TX queue cleared immediately; `_spp_handle = -1` |
| `→ CONNECTING` | Timestamps zeroed; `connection_status = "T"` |
| `→ STABILIZING` | Connection timestamp saved; `connection_status = "C"` |
| `→ CONNECTED` | `sendInitCommand()` called (GCode handler init string) |
| Auth fail `→ DISCONNECTED` | `autoconnect = false`; `connection_status = "A"` |

---

## 資料流程

### 接收路徑（CNC → 吊掛盒）

```mermaid
sequenceDiagram
    participant CNC as CNC 機器
    participant SPP as ESP-IDF SPP 協定堆疊<br/>（BTC 任務）
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>（累積）
    participant RXQ as RX 佇列<br/>（ESP3DClient）
    participant HDL as handle()<br/>（主迴圈任務）
    participant CMD as esp3dCommands

    CNC->>SPP: 藍牙訊框
    SPP->>CB: DATA_IND_EVT 回呼
    CB->>BUF: 鎖定 _rxbuf_mutex<br/>逐位元附加
    alt 偵測到結尾字元（\n 或 \r）
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: _rxBufferPos 重設
    else 緩衝區已滿（溢位）
        BUF->>RXQ: 將部分緩衝區沖刷至 pushMsgToRxQueue()
    end
    CB-->>SPP: 解除鎖定 _rxbuf_mutex

    loop handle() 輪詢
        HDL->>HDL: 檢查 RX_FLUSH_TIMEOUT_MS（1500 ms）<br/>清除過期的不完整行
        HDL->>RXQ: getRxMsgsCount() > 0?
        RXQ-->>HDL: 訊息
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **RX 佇列淘汰策略：** 當佇列額滿時，會丟棄最舊的訊息以騰出空間——絕不會在 BTC 回呼內部處理，如此可避免可重入的 BT API 呼叫，以及大量 `[ESP]` 指令造成的堆疊停滯。

### 傳輸路徑（Pendant → CNC）

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ GCode 主機
    participant PROC as process()
    participant TXQ as TX 佇列<br/>（ESP3DClient）
    participant HDL as handle()<br/>（主迴圈任務）
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as CNC 機台

    CMD->>PROC: ESP3DMessage（一般或高優先權）
    PROC->>PROC: canSendData()?
    alt 尚未就緒
        PROC->>PROC: deleteMsg() - 丟棄
    else 已就緒
        PROC->>TXQ: enqueueTxByPriority()<br/>高優先權 → 前端，一般 → 後端
    end

    loop handle() 主迴圈
        HDL->>HDL: canSendData()?
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: 持有 _connection_mutex<br/>以原子方式驗證狀態
        SPP->>CNC: Bluetooth SPP 訊框
    end
```

---

### a14 傳輸層變更（與其他用戶端共用）

- **Own answers sent at once.** A command received on this link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) runs in the task that also drains this client's TX queue, so its long answer, queued line after line, overflowed the TX size limit and was cut. Received messages now go through `processRxMsg()` (instead of `esp3dCommands.process()`), and `process()` first calls `sendOwnAnswer()`: an answer produced in that context is written at once (after the queued messages, order kept). Logs and messages from other tasks keep the queued path. The transport write is factored into `writeTxMsg()`, shared by the `handle()` TX drain and this direct path.
- **Low-memory admission.** Each received line first goes through `rxAdmit()`; a refused line is dropped on purpose (reported as handled, no error log). Allocation failures in the RX path call `esp3d_rx_line_lost()`.
- **Lost TX lines.** A write error (or a full TX queue) calls `esp3d_tx_line_lost()`: on the CNC link the `ok` of that line will never come (S21), so the gcode host resets its flow and stops the streams.

See [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets", and [esp3d_core.md](esp3d_core.md) (low-memory admission guard).

---

## 初始化順序

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as ESP-IDF BT API
    participant GAP as GAP 回呼
    participant SPP as SPP 回呼
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>釋放 BLE RAM（不需要）
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() 會呼叫 esp_spp_connect()
    Note over CLI: connection_status = 'T'

    ESP-->>SPP: ESP_SPP_OPEN_EVT 成功
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: 在 STABILIZING 狀態下等待 500 ms
    CLI->>CLI: canSendData() 觸發 CONNECTED
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## 重新連線邏輯

模組實作了**指數退避**（exponential back-off）的重新連線策略，完全由 `handle()` 輪詢驅動——沒有背景重新連線任務。

```mermaid
flowchart TD
    A([呼叫 handle]) --> B{_started?}
    B -- 否 --> Z([返回])
    B -- 是 --> C{canSendData?}
    C -- 是 --> D[處理 RX 與 TX 佇列]
    D --> E{_autoconnect?}
    C -- 否 --> E

    E -- 否 --> Z
    E -- 是 --> F{state == DISCONNECTED?}
    F -- 否 --> Z
    F -- 是 --> G{_reconnect_active?}

    G -- 否 --> H[初始化：attempts=0<br/>delay=5000 ms<br/>記錄時間戳記]
    H --> I{attempts 小於 5<br/>且 delay 已逾時？}
    G -- 是 --> I

    I -- 否 --> Z
    I -- 是 --> J["connect()<br/>attempts++<br/>delay 乘以 2"]
    J --> K{attempts >= 5?}
    K -- 否 --> Z
    K -- 是 --> L[重設計數器<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**Back-off schedule:**

| Attempt | Delay before attempt |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | Auto-reconnect disabled, `connection_status = "?"` |

> `_autoconnect` is permanently disabled after an **authentication failure** (`ESP_BT_GAP_AUTH_CMPL_EVT` non-success). The user must reconfigure the PIN and manually initiate a new connection.

---

## 裝置探索（掃描）

The `scan()` method is called by the [`scan_bt_screen`](UI_Framework_and_Screens.md) UI screen. It is **blocking** for the duration of the inquiry (scan duration + 10 s safety margin).

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: 清除 discovered_devices
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop 直到 scan_completed 或逾時
        CLI->>CLI: 等待 100 ms
        GAP-->>CB: DISC_RES_EVT（找到裝置）
        CB->>CB: 解析 EIR 中的名稱與 RSSI
        CB->>CB: 更新或附加至 discovered_devices[]
        alt EIR 中無名稱
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: 更新 discovered_devices[] 中的名稱
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: 以 move 語意傳遞裝置清單
```

**掃描結果去重：**裝置以 `esp_bd_addr_t` 進行比對。重複的報告會更新既有條目的名稱與 RSSI。清單上限為 `ESP3D_BT_MAX_SCAN_RESULTS` 個條目。

---

## 驗證與 PIN 處理

模組使用**舊型 PIN 驗證**（SSP 已停用：Bluedroid 設定中 `ssp_en = false`）：

```mermaid
sequenceDiagram
    participant BT as BT 控制器
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN 為空或未設定
        NVS-->>GAP: 空字串
        GAP->>GAP: 預設為 "1234"
    else 已設定 PIN
        NVS-->>GAP: 已設定的 PIN 字串
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt 成功
        GAP->>GAP: 記錄驗證成功
    else 失敗
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **Auth-fail / CLOSE_EVT race:** `_auth_failed_` is a `volatile bool` written by the GAP task before `ESP_SPP_CLOSE_EVT` fires on the BTC task. `sppCallback()` reads it to suppress the duplicate `"?"` status update and to skip bond-clearing when the auth failure was already handled.

---

## Configuration

The module is configured via the `esp3d_bt_serial_config_t` struct. The board-specific default instance `esp3dBTSerialConfig` is defined in the board's `bt_services_def.h`.

```c
typedef struct {
    uint32_t spp_channel;      // SPP channel number (typically 1)
    char     device_name[32];  // Pendant's own BT name (overridden by NVS hostname at begin())
    bool     discoverable;     // Whether the pendant is visible to other devices
    bool     connectable;      // Whether the pendant accepts incoming connections
    uint16_t scan_duration;    // Inquiry scan length in seconds
    size_t   rx_buffer_size;   // Line accumulation buffer in bytes
    size_t   tx_buffer_size;   // TX buffer size in bytes (reference only)
} esp3d_bt_serial_config_t;
```

**在 `begin()` 中套用的執行期覆寫：**
- `device_name` 會由 NVS 設定 `esp3d_hostname` 覆寫（例如 `"PibotCNC"`）。
- `rx_buffer_size` 決定 `_rxBuffer` 的堆積配置大小；RX 佇列最大值透過 `setRxMaxSize(4096)` 硬編碼為 4096 位元組。

---

## NVS 設定

模組透過 [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) 讀取與寫入下列以 NVS 為後端的設定：

| 設定索引 | 用途 | 讀取方 | 寫入方 |
|---|---|---|---|
| `esp3d_btserial_address` | 目標裝置 MAC（`"AA:BB:CC:DD:EE:FF"`） | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | 目標裝置的友善名稱 | `connect()` | `setCurrentName()`、`clearTargetDevice()` |
| `esp3d_btserial_pin` | 驗證用的 PIN 碼 | `esp_bt_gap_cb()` PIN_REQ_EVT | UI 設定畫面 |
| `esp3d_hostname` | 手持器（Pendant）自身的藍牙廣播名稱 | `begin()` | — |

MAC 位址解析可容納三種格式：`AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 與 `AABBCCDDEEFF`。

---

## 連線狀態值

模組透過 `esp3dXValues.set_value()` 設定 `ESP3DValuesIndex::connection_status`。這些值由 UI 的 [`connection_status_screen`](UI_Framework_and_Screens.md) 與 `ConnectionStatusComponent` 使用。

| 值 | 意義 |
|---|---|
| `"T"` | **嘗試中**——已啟動 SPP 連線（已呼叫 `connect()` 或收到 `SPP_CL_INIT_EVT`） |
| `"C"` | **已連線**——SPP 連結已開啟（`ESP_SPP_OPEN_EVT` 成功） |
| `"?"` | **已中斷**——連結中斷（`ESP_SPP_CLOSE_EVT`）或重新連線次數已達上限 |
| `"A"` | **驗證失敗**——PIN 錯誤（`ESP_BT_GAP_AUTH_CMPL_EVT` 失敗） |

`server_status`（中斷時設為 `"?"`，之後在初始化命令被確認後由 GCode 處理常式設為 `"C"`）與序列及 socket 傳輸採用相同的模型——請參見 [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md)。

---

## API 參考

### 生命週期

| 方法 | 說明 |
|---|---|
| `begin()` | 初始化 BT 通訊協定堆疊（controller → Bluedroid → GAP → SPP）、配置緩衝區並啟動連線。堆疊初始化任一階段失敗時回傳 `false`。 |
| `handle()` | 清空 RX/TX 佇列、在逾時時輸出未完整的行，並驅動重新連線狀態機。必須由主迴圈任務頻繁呼叫。 |
| `end()` | 有序關閉：反初始化 SPP → Bluedroid → BT controller，接著銷毀互斥鎖並釋放 `_rxBuffer`。即使尚未啟動也可安全呼叫。 |
| `flush()` | 無動作（已棄用）。TX 完全由 `handle()` 驅動。 |

### 連線控制

| 方法 | 說明 |
|---|---|
| `connect()` | 從 NVS 讀取 MAC 位址並呼叫 `esp_spp_connect()`。若已連線則先中斷連線。 |
| `disconnect()` | 停用自動重新連線，並呼叫 `esp_spp_disconnect()`。 |
| `isConnected()` | 當 `_spp_handle != -1` 時回傳 `true`（handle 由 `ESP_SPP_OPEN_EVT` 指派）。 |
| `canSendData()` | 執行緒安全的檢查：僅在 CONNECTED 狀態、或 STABILIZING 延遲已結束時回傳 `true`。延遲通過時會觸發進入 CONNECTED 的轉換。 |
| `clearTargetDevice()` | 清除 NVS 中的位址與名稱，並停用自動重新連線。供設定中的 "Forget BT host" 動作使用。 |
| `clearBondedDevices()` | 從 BT controller 的配對清單中移除所有已配對裝置。在 CONNECTING 狀態下收到未伴隨 OPEN 的 CLOSE 時會自動呼叫（殘留配對的復原）。 |

### 裝置探索

| 方法 | 說明 |
|---|---|
| `scan(devices)` | 阻塞式 inquiry 掃描。將 `devices` 向量填入 `BTDevice` 條目。逾時或堆疊錯誤時回傳 `false`。 |
| `getScanMaxDuration()` | 回傳 `scan()` 的總逾時時間（ms）：`(scan_duration + 10) * 1000`。 |

### 訊息處理

| 方法 | 說明 |
|---|---|
| `process(msg)` | 由 `esp3dCommands` 進入的進入點。檢查 `canSendData()`，並依優先權排入 TX 佇列。若尚未就緒則丟棄訊息。 |
| `pushMsgToRxQueue(buf, size)` | 將原始緩衝區包裝為 `ESP3DMessage` 並排入 RX 佇列。溢位時會移除最舊的條目。 |
| `isEndChar(ch)` | 當字元為 `'\n'` 或 `'\r'` 時回傳 `true`——用於訊息框架的行終止字元偵測。 |

### 公用工具

| 方法 | 說明 |
|---|---|
| `bda2str(bda, str, size)` | 將二進位 BT 位址轉換為 `"XX:XX:XX:XX:XX:XX"` 字串。 |
| `str2bda(str, bda)` | 將 MAC 字串（冒號、連字號或純十六進位格式）解析為二進位 `esp_bd_addr_t`。 |
| `rssi_to_percentage(rssi)` | 將 RSSI dBm（−100 至 −30）對應為 0–100% 的訊號強度。 |
| `setCurrentName(name)` | 將友善名稱寫入 NVS 並更新 `_current_name`。 |
| `setCurrentAddress(addr)` | 將 MAC 位址寫入 NVS 並更新 `_current_address`。 |

---

## 執行緒安全模型

模組同時在兩種執行環境中運作：

| 環境 | 執行於 | 存取內容 |
|---|---|---|
| **主迴圈任務** | `handle()`、`process()` | TX/RX 佇列、重新連線狀態、`_rxBuffer` 輸出 |
| **Bluedroid BTC 任務** | GAP 與 SPP 回呼 | `_spp_handle`、`_rxBuffer`、`_connection_state`、佇列 |

四個 pthread 互斥鎖協調並行存取：

```mermaid
graph LR
    subgraph 互斥鎖
        TXM["_tx_mutex\n基類 TX 佇列"]
        RXM["_rx_mutex\n基類 RX 佇列"]
        CNX["_connection_mutex\n_spp_handle、_connection_state\n_connection_closing、時間戳記"]
        RXB["_rxbuf_mutex\n_rxBuffer 與 _rxBufferPos\n僅供累加"]
    end

    subgraph "主迴圈任務"
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "BTC 任務（回呼）"
        SPP_CB["sppCallback()"]
        GAP_CB["esp_bt_gap_cb()"]
    end

    HDL --- TXM
    HDL --- RXM
    HDL --- RXB
    SND --- CNX
    SPP_CB --- CNX
    SPP_CB --- RXB
    GAP_CB --- CNX
```

> **Shutdown ordering (`end()`):** the BT stack (`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`) is torn down **before** mutexes are destroyed and `_rxBuffer` is freed. This prevents in-flight callbacks from writing to freed memory — replacing the previous blind 1000 ms wait that neither stopped callbacks nor waited for their completion.

---

## 記憶體限制

> This module runs on a **memory-constrained ESP32** with approximately **10 KB usable heap** in Bluetooth mode.

| Resource | Size / Notes |
|---|---|
| `_rxBuffer` | `rx_buffer_size` bytes — heap-allocated in `begin()`, freed in `end()` |
| RX queue max | 4096 bytes, set via `setRxMaxSize(4096)` |
| `discovered_devices` | `std::vector<BTDevice>`, capped at `ESP3D_BT_MAX_SCAN_RESULTS`; released after scan via move semantics and `shrink_to_fit()` |
| Bond-list buffer | Temporary `malloc(sizeof(esp_bd_addr_t) * N)` in `clearBondedDevices()`, freed immediately after use |
| BLE memory reclaim | `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` in `begin()` recovers approximately 60 KB |

**Allocation guard pattern (enforced throughout):**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

一般性的記憶體碎片處理指南請參見 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 建置限制

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE ON"]
    F2["ESP3D_BT_BLE_FEATURE ON"]
    F3["ESP3D_WIFI_FEATURE ON"]
    F4["SOCKET_CLIENT_SERVICE ON"]

    F1 -- "互斥\n無 PSRAM 共用無線電" --> F3
    F2 -- "互斥\n無 PSRAM 共用無線電" --> F3
    F1 -- "互斥\n兩者皆需要 BT 無線電" --> F2
    F4 -- "互斥\nTCP 需要 WiFi" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT Serial + WiFi：** 在標準 ESP32（無 PSRAM）上無法同時啟用。由 `cmake/sanity_check.cmake` 強制檢查。
- **BT Serial + BT BLE：** 一次只能啟用一種 BT 模式。BLE 記憶體會在 `begin()` 中透過 `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` 明確釋放。
- **BT Serial + Socket Client：** Socket Client 需要 WiFi，而 WiFi 與 BT 不相容。
- **在 `begin()` 時回收記憶體：** 釋放 BLE 模式的 RAM，是讓 Classic BT 通訊端能放入可用 DRAM 的前提。

完整的功能相容性矩陣與資源 ticket 計算方式，請參見 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 相關模組

| 模組 | 關係 |
|---|---|
| [`serial_client`](serial_client.md) | 同為 UART 傳輸模組——共用相同的 `ESP3DClient` 基底類別、佇列與初始化指令模型 |
| [`bluetooth_ble`](bluetooth_ble.md) | 同為 BLE/GATT 傳輸模組——在編譯時期與本模組互斥 |
| [`socket_client`](socket_client.md) | 同為 WiFi TCP 傳輸模組——在編譯時期與本模組互斥 |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DClient` 基底類別、`ESP3DMessage`、`ESP3DSettings`、`ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` 與 `resetStartupCommandsSent()`，由 `sendInitCommand()` 使用 |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen`（裝置選擇）、`settings_list_screen`（PIN／位址）、`connection_status_screen`（即時狀態） |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | BT 與 WiFi 的資源取捨及功能旗標組合 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | BT 模式的堆積碎片化（heap fragmentation）指引（可用堆積約 10 KB） |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 所有傳輸模組共用的初始化流程與 `"U"/"T"/"C"/"?"` 狀態模型 |
