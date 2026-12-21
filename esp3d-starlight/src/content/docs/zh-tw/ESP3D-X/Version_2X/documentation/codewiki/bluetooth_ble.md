---
title: "Bluetooth BLE 模組（`bluetooth_ble`）"
---

# Bluetooth BLE 模組（`bluetooth_ble`）

`bluetooth_ble` 模組為 ESP32 CNC pendant 提供 **BLE GATT Client** 傳輸方式。它讓 pendant 能透過 Bluetooth Low Energy，以 UART-over-BLE 協定與 CNC 控制器（例如 BTT SKR Pico）溝通。這是四種彼此獨立的傳輸選項之一，其他還包括 Serial、BT Serial（SPP）與 Socket Client——關於共用的連線模型，請參見 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

> ⚠️ **硬體限制：**在支援的開發板（無 PSRAM）上，Bluetooth 與 WiFi 互斥。同一時間只能啟用一種無線傳輸方式。請參見 `cmake/sanity_check.cmake`。

---

## 1. 模組總覽

| 屬性 | 值 |
|---|---|
| **原始碼路徑** | `main/modules/bt_ble/` |
| **功能開關** | `ESP3D_BT_BLE_FEATURE` |
| **角色** | GATT Client（pendant 端），連線至遠端的 CNC BLE 伺服器 |
| **協定** | 透過 service UUID `0xFFF0` 的 UART-over-BLE |
| **無線模式列舉值** | `ESP3DRadioMode::bluetooth_ble`（= 5） |
| **全域單例** | `btBleClient`（`ESP3DBTBleClient`） |
| **掃描上限** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 個裝置 |
| **預設 MTU** | 247 位元組（BTT 模組最大值） |

### 原始碼檔案

| 檔案 | 職責 |
|---|---|
| `esp3d_bt_ble_client.h` | `ESP3DBTBleClient` 類別宣告、公開 API |
| `esp3d_bt_ble_client.cpp` | GAP/GATTC 回呼、生命週期、TX/RX 資料路徑 |
| `esp3d_bt_ble_config.h` | `esp3d_bt_ble_config_t` 設定結構 |
| `boards/*/components/bsp/bt_ble_def.h` | 各開發板專用的預設設定實體 |

---

## 2. 架構

### 2.1 類別階層與上下文

```mermaid
classDiagram
    class ESP3DClient {
        +begin()
        +handle()
        +end()
        +flush()
        +process(msg)
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage
        +popTx() ESP3DMessage
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        -_rx_queue deque
        -_tx_queue deque
        -_rx_mutex pthread_mutex_t*
        -_tx_mutex pthread_mutex_t*
    }

    class ESP3DBTBleClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +scan(devices) bool
        +connect() bool
        +disconnect() bool
        +isConnected() bool
        +canSendData() bool
        +clearTargetDevice() bool
        +clearBondedDevices() bool
        +pushMsgToRxQueue(msg, size) bool
        +esp_ble_gap_cb(event, param)
        +esp_ble_gattc_cb(event, gattc_if, param)
        -_config esp3d_bt_ble_config_t*
        -_gattc_if esp_gatt_if_t
        -_conn_id uint16_t
        -_mtu uint16_t
        -_uart_ready bool
        -_rxBuffer uint8_t*
        -_rxbuf_mutex pthread_mutex_t
        -_autoconnect bool
        -_reconnect_attempts uint8_t
        -_init_command_sent bool
    }

    class esp3d_bt_ble_config_t {
        +device_name char[32]
        +scan_duration uint16_t
        +rx_buffer_size size_t
        +tx_buffer_size size_t
        +mtu uint16_t
        +service_uuid esp_bt_uuid_t
        +char_uuid esp_bt_uuid_t
    }

    class BTDevice {
        +addr esp_bd_addr_t
        +name string
        +rssi int8_t
    }

    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DBTBleClient --> esp3d_bt_ble_config_t : 使用
    ESP3DBTBleClient --> BTDevice : 透過 scan() 探索
```

### 2.2 系統整合

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["ESP-IDF Bluedroid 堆疊\n(BT Controller + GAP + GATTC)"]
    CNC["遠端 CNC 控制器\n(BTT SKR Pico / BLE UART 伺服器\nUUID 0xFFF0)"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n(BLE 裝置探索 UI)"]
    UI_SET["settings_list_screen\n(忘記藍牙主機)"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"GAP / GATTC 事件"| BLE
    STACK <-->|"BLE 射頻"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. 生命週期

### 3.1 啟動順序

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid 堆疊
    participant CNC as CNC BLE 伺服器

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 位元組)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(BLE 模式)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → 已儲存 _gattc_if
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: BLE 連線請求
    CNC-->>STACK: BLE 連線回應
    STACK-->>BLE: ESP_GATTC_OPEN_EVT（狀態 OK）
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → 已儲存 _mtu
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT（找到 UUID 0xFFF0）
    BLE->>BLE: 已儲存 _service_start/end_handle
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2, _rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT（OK）
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 關機順序

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid 堆疊

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: 堆疊已完全停止，不再有任何回呼被觸發
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **設計備註：**Bluedroid 堆疊會在*銷毀 mutex 之前*先關閉。這樣可以避免一種競態：仍在處理中的 `ESP_GATTC_NOTIFY_EVT`（在 BTC 任務上寫入 `_rxBuffer` 並鎖定 `_rxbuf_mutex`）與網路任務上的 mutex 銷動作發生競態。

---

## 4. 連線狀態機

所有傳輸方式都共用相同的五狀態連線模型。完整的跨傳輸說明請參見 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

```mermaid
stateDiagram-v2
    [*] --> U : 模組尚未啟動
    U --> T : 已呼叫 connect()，位址有效
    T --> C : GATT 設定完成\n（OPEN + MTU + 探索 + CCCD 寫入）
    T --> QM : OPEN_EVT 失敗
    C --> QM : DISCONNECT_EVT 或 CLOSE_EVT\n（連線遺失）
    C --> A : AUTH_CMPL_EVT 失敗\n（passkey 錯誤）
    A --> [*] : 已停用自動連線\n需手動重新配對
    QM --> T : 嘗試自動重連\n指數退避（最多 5 次）
    QM --> [*] : 重試次數已用盡\n自動連線已停用

    note right of C
        _uart_ready = true
        已觸發 sendInitCommand()
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        狀態維持 A，不會被 QM 覆寫
    end note
```

### 狀態值（`ESP3DValuesIndex::connection_status`）

| Value | Meaning | Set by |
|---|---|---|
| `"U"` | Unknown / not started | — |
| `"T"` | Trying — `connect()` initiated | `connect()` |
| `"C"` | Connected — GATT fully ready, notifications active | `WRITE_DESCR_EVT` (success) |
| `"?"` | Disconnected or connection failed | `OPEN_EVT` failure, `CLOSE/DISCONNECT_EVT`, max retries |
| `"A"` | Authentication failed (wrong passkey) | `AUTH_CMPL_EVT` failure |

---

## 5. GATT 服務配置

The module targets a UART-over-BLE service following the convention used by BTT CNC modules:

```mermaid
graph LR
    subgraph "BLE GATT 伺服器（CNC 控制器端）"
        SVC["服務：0xFFF0\nUART 服務"]
        TX["特徵值 0xFFF2\nTX 來自吊掛手把\nhandle = start+2\nWrite No Response"]
        RX["特徵值 0xFFF1\nRX 傳至吊掛手把\nhandle = start+4\nNotify"]
        CCCD["CCCD 描述器\nhandle = start+5\n啟用通知：0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **Handle 指派備註：**TX 與 RX handle 是依據服務探索結果（`SEARCH_RES_EVT`）估算為 `_service_start_handle + 2` 與 `_service_start_handle + 4`。這符合 BTT 模組標準的 UART 服務佈局，並可避免逐一探索每個 characteristic 的完整流程。

---

## 6. 資料流

### 6.1 傳輸路徑（pendant → CNC）

```mermaid
flowchart LR
    CMD["esp3dCommands\nGCode 或 ESP3D 命令"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["TX 佇列\n具優先順序的 deque"]
    HANDLE["btBleClient.handle()\n網路任務迴圈"]
    CHUNK["依 MTU-3 分段\n最大 payload = MTU - 3 位元組"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["CNC 控制器"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE 射頻"| CNC
```

- Messages are fragmented into chunks of `_mtu - 3` bytes (ATT protocol overhead = 3 bytes).
- A `ESP3D_MINIMAL_WAIT` delay is inserted between consecutive chunks to avoid receiver buffer overflow.
- If `canSendData()` returns false (GATT setup not complete), the message is discarded with a warning log.

### 6.2 接收路徑（CNC → 手持控制器）

```mermaid
flowchart LR
    CNC["CNC 控制器"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nBluedroid BTC 任務"]
    ACCUM["累積緩衝區\n_rxBuffer 1024 位元組\n由 _rxbuf_mutex 保護"]
    LINEDET["結尾字元偵測\n換行或回車"]
    RXQUEUE["RX 佇列\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\n網路任務"]
    FLUSH["RX 清除計時器\n1500 ms 無活動"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"BLE 通知封包"| NOTIFY
    NOTIFY -->|"鎖定 _rxbuf_mutex"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"完整行"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"1500 ms 後仍不完整的行"| RXQUEUE
    RXQUEUE --> CMDS
```

**緩衝區溢位處理原則：**若在行終止字元到達之前，1024 位元組的累積緩衝區就已額滿，便會立即將緩衝區清空（與 serial client 的原則相同）。若 RX 訊息佇列已滿，則會淘汰最早上佇列的訊息以騰出空間。淘汰動作是在 BTC 任務上執行，因此只會丟棄舊訊息——若在 BTC 任務中呼叫 `esp3dCommands.process()`，可能會重入不可重入的 BT API，或使堆疊停滯。

---

### a14 傳輸層變更（與其他用戶端共用）

- **自身回覆立即送出。**在此連線收到的命令（`[ESP400]`、`[ESP0]`、`[ESP740]`……）是在同時負責清空此用戶端 TX 佇列的任務中執行，因此其較長的回覆會逐行上佇列，並超出 TX 大小上限而被截斷。現在收到的訊息會改經 `processRxMsg()`（而非 `esp3dCommands.process()`），且 `process()` 會先呼叫 `sendOwnAnswer()`：在該內容中產生的回覆會立即寫出（排在已上佇列的訊息之後，順序維持不變）。記錄以及來自其他任務的訊息仍走佇列路徑。傳輸層的寫入已抽出為 `writeTxMsg()`，由 `handle()` 的 TX 清空流程與這條直接路徑共用。
- **低記憶體准入機制。**每一行收到的內容都會先經過 `rxAdmit()`；被拒絕的行會刻意丟棄（回報為已處理，不記錄錯誤）。RX 路徑中的配置失敗會呼叫 `esp3d_rx_line_lost()`。
- **遺失的 TX 行。**寫入錯誤（或 TX 佇列已滿）會呼叫 `esp3d_tx_line_lost()`：在 CNC 連線上的那一行永遠不會收到 `ok`（S21），因此 gcode 主機會重設其流程並停止串流。

See [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 的「遺失行、輸入溢位與重置」，以及 [esp3d_core.md](esp3d_core.md)（低記憶體准入防護）。

---

## 7. 安全模型

本模組實作 Secure Connections 配對，具備 MITM 防護與自動綁定（bonding）：

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 手持端\nIO 能力：NONE
    participant CNC as CNC BLE 伺服器

    PENDANT->>CNC: 透過 esp_ble_gattc_open 發起連線請求
    CNC->>PENDANT: 配對請求
    PENDANT-->>CNC: 配對回應

    alt 要求 Passkey（ESP_GAP_BLE_PASSKEY_REQ_EVT）
        CNC->>PENDANT: 需要 Passkey
        PENDANT->>PENDANT: 從 NVS 讀取（esp3d_btble_passkey）\n預設值：123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt 驗證成功（ESP_GAP_BLE_AUTH_CMPL_EVT）
        CNC-->>PENDANT: 驗證完成 OK
        Note over PENDANT: GATT 序列正常繼續
    else 驗證失敗
        CNC-->>PENDANT: 驗證完成 FAILED
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: 後續的 CLOSE_EVT 被抑制\nstatus A 不會被 ? 覆寫
    end
```

**Security parameters summary:**

| Parameter | Value | Notes |
|---|---|---|
| Auth requirement | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | Secure Connections + MITM + Bonding |
| IO capability | `ESP_IO_CAP_NONE` | Pendant has no display or keyboard |
| Key size | 16 bytes | 128-bit AES encryption |
| Init / Rsp key masks | `ENC_KEY_MASK \| ID_KEY_MASK` | Both sides exchange encryption and identity keys |
| Bonding persistence | Cleared on every `begin()` | Ensures clean pairing state on each start |
| Passkey storage | NVS `esp3d_btble_passkey` | 6 digits (000000–999999), default `123456` |

> **`ESP_IO_CAP_NONE` explained:** The pendant has no display capable of showing a passkey and no numeric input. With `NONE`, "Just Works" mode is attempted by default. If the CNC module requires a passkey (fires `PASSKEY_REQ_EVT`), the firmware automatically reads and replies with the value stored in NVS — no user interaction is needed during reconnects after the initial setup.

---

## 8. Auto-Reconnect Strategy

```mermaid
flowchart TD
    DISC["連線中斷或 OPEN_EVT 失敗"]
    CHK{_autoconnect 已啟用？}
    INIT["初始化重連狀態：\nattempts = 0、delay = 5000 ms"]
    WAIT["等待 _reconnect_delay_ms"]
    ATTEMPT["connect()"]
    SUCCESS["已連線\nstatus C"]
    INC["attempts++\ndelay x= 2"]
    MAX{attempts >= 5？}
    STOP["停止重連：\nautoconnect = false\nstatus = ?"]

    DISC --> CHK
    CHK -->|是| INIT
    CHK -->|否| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|成功| SUCCESS
    ATTEMPT -->|失敗| INC
    INC --> MAX
    MAX -->|否| WAIT
    MAX -->|是| STOP
```

| 嘗試次數 | 嘗試前的延遲 |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | 自動重連停用，狀態 → `"?"` |

重連迴圈完全在網路任務（network task）的 `handle()` 中執行——沒有專用的重連任務。它會在每次呼叫 `handle()` 時，將經過的時間與 `_last_reconnect_attempt_ms` 進行比較。

---

## 9. NVS 設定

所有 BLE 專屬設定都透過 `ESP3DSettings` 持久化儲存於 NVS。大小已包含結端的 null 字元。

| 設定索引 | 最大大小 | 預設值 | 說明 |
|---|---|---|---|
| `esp3d_btble_address` | 18 bytes | `""` | 目標 MAC 位址（`AA:BB:CC:DD:EE:FF`） |
| `esp3d_btble_name` | 32 bytes | `""` | 可讀的裝置名稱（僅供顯示） |
| `esp3d_btble_passkey` | 16 bytes | `"123456"` | 6 位數 BLE passkey（000000–999999） |

**位址解析：** `str2bda()` 接受三種格式——`AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 與 `AABBCCDDEEFF`（不分大小寫）。若 `esp3d_btble_address` 為空或無法解析，`connect()` 會立即設定 `_autoconnect = false` 並直接返回，不嘗試連線。

---

## 10. 建置設定

整個模組由編譯時期的功能旗標控制：

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

它會由 `cmake/features.cmake` 轉換為 `ESP3D_BT_BLE_FEATURE`，並由 `cmake/sanity_check.cmake` 驗證；該檔案強制其與 WiFi 傳輸方式互斥（無 PSRAM 的開發板無法同時執行兩組無線堆疊）。

### 預設開發板設定（`bt_ble_def.h`）

```c
esp3d_bt_ble_config_t esp3dBTBleConfig = {
    .device_name    = "PibotCNC",   // Pendant's own BLE device name
    .discoverable   = true,
    .connectable    = true,
    .scan_duration  = 10,           // Active scan duration in seconds
    .service_uuid   = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x1800 } },
    .char_uuid      = { .len = ESP_UUID_LEN_16, .uuid = { .uuid16 = 0x2A00 } },
    .advertise      = true,
    .rx_buffer_size = 1024,         // Accumulation buffer (bytes)
    .tx_buffer_size = 1024,         // TX buffer (bytes)
    .mtu            = 247           // Requested MTU (BTT module maximum)
};
```

---

## 11. 裝置掃描

`scan()` 會執行主動式 BLE 掃描，並封鎖呼叫它的任務，直到掃描完成或逾時。它一律由 `scan_bt_screen` 所建立的專用 `bt_scan_task` FreeRTOS 任務呼叫，因此不會阻塞 LVGL 執行緒。

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE, PUBLIC, interval=0x50, window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop 每收到一個廣播封包
        STACK-->>BLE: SCAN_RESULT_EVT\n位址 + 名稱（來自 AD 資料）+ RSSI
        BLE->>BLE: 新增或更新 discovered_ble_devices[]\n最多 20 筆
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**Post-processing in `scan_bt_screen`:**

- Only named devices are included (empty-name entries are filtered out).
- Results sorted by RSSI descending (strongest signal first).
- The currently connected device (from `btBleClient.getCurrentAddress()`) is always prepended even if absent from the scan.
- RSSI → signal percentage: `(rssi + 100) × 1.43`, clamped to [0, 100].

---

## 12. UI Integration

### `scan_bt_screen` — BLE 裝置探索

- Spawns `bt_scan_task` to call `btBleClient.scan()` without blocking LVGL.
- Dispatches to `btBleClient` or `btSerialClient` based on `esp3dNetwork.getMode()`.
- On device selection: saves address and name to NVS via `setCurrentAddress()` / `setCurrentName()`, then navigates back to settings.

### `settings_list_screen` — 移除 BT 主機

The **Forget BT Host** settings action (only shown when BLE mode is active):

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

這會將手持端恢復為乾淨、未配對的狀態——使用者下次必須重新掃描並重新選擇裝置。

---

## 13. 並行設計

三個互斥鎖在兩種執行環境（網路任務與 BTC 任務）之間保護三個不同的資料結構：

| 互斥鎖 | 保護對象 | 寫入者 | 讀取者 |
|---|---|---|---|
| `_tx_mutex` | TX 訊息雙端佇列（基底類別） | `process()` 任何任務 | `handle()` 網路任務 |
| `_rx_mutex` | RX 訊息雙端佇列（基底類別） | `pushMsgToRxQueue()` BTC 任務 | `handle()` 網路任務 |
| `_rxbuf_mutex` | `_rxBuffer[]` 累積緩衝區 | `NOTIFY_EVT` 回呼 BTC 任務 | `handle()` RX 清空路徑 網路任務 |

**關鍵執行路徑（BTC 任務 → 網路任務）：**

```
NOTIFY_EVT (BTC task)
  → lock _rxbuf_mutex
  → append bytes to _rxBuffer
  → if end-char: lock _rx_mutex → pushMsgToRxQueue → unlock _rx_mutex
  → unlock _rxbuf_mutex

handle() (network task)
  → lock _rxbuf_mutex → check 1500 ms flush → unlock _rxbuf_mutex
  → lock _rx_mutex → popRx → unlock _rx_mutex
  → esp3dCommands.process(msg)
```

**UAF（使用後釋放）防護：** `end()` 在觸碰任何互斥鎖或緩衝區之前，會同步呼叫 `esp_bluedroid_disable()` 與 `esp_bt_controller_deinit()`。這些呼叫返回後，BTC 任務就不會再觸發任何回呼，因此可安全地銷毀互斥鎖並釋放 `_rxBuffer`。

**`handle()` 中的再入防護：** 在 `esp3dCommands.process(msg)` 之後，`handle()` 會先檢查 `_started` 再繼續執行。某些命令（例如用於變更傳輸模式的 `[ESP110]`）可能在處理期間呼叫 `end()`，導致 BLE 堆疊已被拆除。此防護可避免後續的 TX 清空或重連邏輯在已銷毀的堆疊上執行。

---

## 14. 開發者測試工具

`tools/bt_client/fluidnc_ble.py` 提供了一個 Python 參考客戶端：

```bash
# Connect to a CNC controller by MAC address and send commands interactively
python tools/bt_client/fluidnc_ble.py --address AA:BB:CC:DD:EE:FF
```

```python
class FluidNcBle:
    # BLE GATT client targeting UUID 0xFFF0 — same service as the firmware.
    # Useful for verifying the CNC controller's BLE advertising and
    # GCode command/response behaviour independently of the pendant.
```

完整的通訊測試客戶端清單請參閱 [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)。

---

## 15. 元件互動總覽

```mermaid
graph LR
    subgraph "bluetooth_ble 模組"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "核心平台"
        BASE["ESP3DClient\n基底類別"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\n可觀察物件"]
        CMDS["ESP3DCommands"]
    end

    subgraph "CNC 整合"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "網路"
        NET["ESP3DNetwork\n協調器"]
    end

    subgraph "UI"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Bluedroid 堆疊\nGAP + GATTC"]
    end

    CFG --> CLIENT
    CLIENT --> BASE
    CLIENT --> SETTINGS
    CLIENT --> VALUES
    CLIENT --> GCODE
    CLIENT --> BLUEDROID
    NET --> CLIENT
    SCAN_SCR --> CLIENT
    SET_SCR --> CLIENT
    CLIENT --> CMDS
```

---

## 16. 相關文件

| 主題 | 檔案 |
|---|---|
| 共用連線模型（狀態碼、初始化序列、所有傳輸方式） | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| BT Serial（SPP 替代傳輸方式） | [bluetooth_serial.md](bluetooth_serial.md) |
| 序列傳輸 | [serial_client.md](serial_client.md) |
| Socket 客戶端傳輸（WiFi TCP） | [socket_client.md](socket_client.md) |
| 網路協調器（`ESP3DNetwork`） | [network.md](network.md) |
| GCode 主機與初始化命令 | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| 記憶體限制（BLE 模式：約 10 KB 可用堆積記憶體） | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| 功能相容性矩陣（BT 與 WiFi 的互斥項目） | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| 建置系統與功能旗標 | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| 通訊測試工具 | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
