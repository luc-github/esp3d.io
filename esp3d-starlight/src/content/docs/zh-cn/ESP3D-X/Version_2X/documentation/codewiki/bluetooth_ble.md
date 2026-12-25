---
title: "蓝牙 BLE 模块（`bluetooth_ble`）"
---

# 蓝牙 BLE 模块（`bluetooth_ble`）

`bluetooth_ble` 模块为 ESP32 CNC 手持控制器提供 **BLE GATT 客户端** 传输方式。它使手持控制器能够通过蓝牙低功耗（Bluetooth Low Energy）与 CNC 控制器（例如 BTT SKR Pico）通信，使用 UART-over-BLE 协议。它是四种独立传输选项之一，另外三种为串口、BT 串口（SPP）和 Socket 客户端 —— 关于共享的连接模型，请参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

> ⚠️ **硬件限制：** 在受支持的开发板上（无 PSRAM），蓝牙与 WiFi 互斥。同一时间只能有一个无线传输方式处于活动状态。参见 `cmake/sanity_check.cmake`。

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **源码路径** | `main/modules/bt_ble/` |
| **功能开关宏** | `ESP3D_BT_BLE_FEATURE` |
| **角色** | GATT 客户端（手持控制器侧），连接到远程 CNC BLE 服务器 |
| **协议** | 通过服务 UUID `0xFFF0` 的 UART-over-BLE |
| **无线模式枚举** | `ESP3DRadioMode::bluetooth_ble`（= 5） |
| **全局单例** | `btBleClient`（`ESP3DBTBleClient`） |
| **扫描上限** | `ESP3D_BT_MAX_SCAN_RESULTS` = 20 个设备 |
| **默认 MTU** | 247 字节（BTT 模块最大值） |

### 源文件

| 文件 | 职责 |
|---|---|
| `esp3d_bt_ble_client.h` | `ESP3DBTBleClient` 类声明、公共 API |
| `esp3d_bt_ble_client.cpp` | GAP/GATTC 回调、生命周期、TX/RX 数据路径 |
| `esp3d_bt_ble_config.h` | `esp3d_bt_ble_config_t` 配置结构 |
| `boards/*/components/bsp/bt_ble_def.h` | 开发板特定的默认配置实例 |

---

## 2. 架构

### 2.1 类层次结构与上下文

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
    ESP3DBTBleClient --> BTDevice : 通过 scan() 发现
```

### 2.2 系统集成

```mermaid
graph TD
    MAIN["main.cpp\nESP3DX::begin()"]
    NET["ESP3DNetwork\n(startBtBleMode / stopBtBleMode)"]
    BLE["ESP3DBTBleClient\n(btBleClient)"]
    STACK["ESP-IDF Bluedroid 协议栈\n（蓝牙控制器 + GAP + GATTC）"]
    CNC["远程 CNC 控制器\n（BTT SKR Pico / BLE UART 服务器\nUUID 0xFFF0）"]
    CMD["esp3dCommands.process()"]
    VALUES["ESP3DValues\n(connection_status, server_status)"]
    SETTINGS["ESP3DSettings / NVS\n(btble_address, btble_name, btble_passkey)"]
    GCODE["ESP3DGCodeHandlerService\n(getInitCommand)"]
    UI_SCAN["scan_bt_screen\n（BLE 设备发现界面）"]
    UI_SET["settings_list_screen\n（忘记蓝牙主机）"]

    MAIN --> NET
    NET --> BLE
    BLE --> STACK
    STACK <-->|"GAP / GATTC 事件"| BLE
    STACK <-->|"BLE 射频"| CNC
    BLE -->|"popRx → process"| CMD
    BLE -->|"set_value"| VALUES
    BLE <-->|"readString / writeString"| SETTINGS
    BLE -->|"getInitCommand"| GCODE
    UI_SCAN -->|"btBleClient.scan()"| BLE
    UI_SET -->|"disconnect / clearTargetDevice\nclearBondedDevices"| BLE
```

---

## 3. 生命周期

### 3.1 启动顺序

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid 协议栈
    participant CNC as CNC BLE 服务器

    NET->>BLE: begin()
    BLE->>BLE: configure(&esp3dBTBleConfig)
    BLE->>BLE: malloc(_rxBuffer, 1024 bytes)
    BLE->>BLE: pthread_mutex_init (tx, rx, rxbuf)
    BLE->>STACK: esp_bt_controller_mem_release(CLASSIC_BT)
    BLE->>STACK: esp_bt_controller_init(BLE mode)
    BLE->>STACK: esp_bt_controller_enable(BLE)
    BLE->>STACK: esp_bluedroid_init()
    BLE->>STACK: esp_bluedroid_enable()
    BLE->>STACK: esp_ble_gap_set_security_param(...) x6
    BLE->>STACK: esp_ble_gatt_set_local_mtu(247)
    BLE->>STACK: esp_ble_gap_register_callback()
    BLE->>STACK: esp_ble_gattc_register_callback()
    BLE->>STACK: esp_ble_gattc_app_register(0)
    STACK-->>BLE: ESP_GATTC_REG_EVT → 已保存 _gattc_if
    BLE->>BLE: clearBondedDevices()
    BLE->>BLE: connect()
    BLE->>STACK: esp_ble_gattc_open(_gattc_if, addr, PUBLIC, true)
    BLE->>VALUES: set_value(connection_status, "T")
    STACK->>CNC: BLE 连接请求
    CNC-->>STACK: BLE 连接响应
    STACK-->>BLE: ESP_GATTC_OPEN_EVT（状态正常）
    BLE->>STACK: esp_ble_gattc_send_mtu_req()
    STACK-->>BLE: ESP_GATTC_CFG_MTU_EVT → 已保存 _mtu
    BLE->>STACK: esp_ble_gattc_search_service(NULL)
    STACK-->>BLE: ESP_GATTC_SEARCH_RES_EVT（找到 UUID 0xFFF0）
    BLE->>BLE: _service_start/end_handle 已保存
    STACK-->>BLE: ESP_GATTC_SEARCH_CMPL_EVT
    BLE->>BLE: _tx_char_handle = start+2，_rx_char_handle = start+4
    BLE->>STACK: esp_ble_gattc_register_for_notify(_rx_char_handle)
    STACK-->>BLE: ESP_GATTC_REG_FOR_NOTIFY_EVT
    BLE->>STACK: esp_ble_gattc_write_char_descr(CCCD, notify_en=1)
    STACK-->>BLE: ESP_GATTC_WRITE_DESCR_EVT（OK）
    BLE->>BLE: _uart_ready = true
    BLE->>VALUES: set_value(connection_status, "C")
    BLE->>BLE: sendInitCommand()
```

### 3.2 关闭顺序

```mermaid
sequenceDiagram
    participant NET as ESP3DNetwork
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid 协议栈

    NET->>BLE: end()
    BLE->>BLE: flush(), clearRxQueue(), clearTxQueue()
    BLE->>STACK: esp_ble_gattc_app_unregister(_gattc_if)
    BLE->>STACK: esp_bluedroid_disable()
    BLE->>STACK: esp_bluedroid_deinit()
    BLE->>STACK: esp_bt_controller_disable()
    BLE->>STACK: esp_bt_controller_deinit()
    Note over BLE,STACK: 协议栈已完全停止——不会再触发任何回调
    BLE->>BLE: pthread_mutex_destroy (tx, rx)
    BLE->>BLE: setTxMutex(NULL), setRxMutex(NULL)
    BLE->>BLE: free(_rxBuffer)
```

> **设计说明：** Bluedroid 协议栈会在互斥量销毁*之前*关闭。这样可以避免出现竞态：正在处理中的 `ESP_GATTC_NOTIFY_EVT`（在 BTC 任务中写入 `_rxBuffer` 并锁定 `_rxbuf_mutex`）与网络任务上的互斥量销毁发生冲突。

---

## 4. 连接状态机

所有传输方式共用同一套五状态连接模型。完整的跨传输方式说明请参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

```mermaid
stateDiagram-v2
    [*] --> U : 模块未启动
    U --> T : 已调用 connect()，地址有效
    T --> C : GATT 设置完成\n（OPEN + MTU + 服务发现 + CCCD 写入）
    T --> QM : OPEN_EVT 失败
    C --> QM : DISCONNECT_EVT 或 CLOSE_EVT\n（连接丢失）
    C --> A : AUTH_CMPL_EVT 失败\n（配对密钥错误）
    A --> [*] : 自动连接已禁用\n需要手动重新配对
    QM --> T : 自动重连尝试\n指数退避（最多 5 次）
    QM --> [*] : 重试次数已用尽\n自动连接已禁用

    note right of C
        _uart_ready = true
        已触发 sendInitCommand()
    end note

    note right of A
        _conn_id = 0xFFFF
        _autoconnect = false
        状态保持为 A，不会被 QM 覆盖
    end note
```

### 状态值（`ESP3DValuesIndex::connection_status`）

| 值 | 含义 | 设置者 |
|---|---|---|
| `"U"` | 未知 / 未启动 | — |
| `"T"` | 尝试中——已发起 `connect()` | `connect()` |
| `"C"` | 已连接——GATT 完全就绪，通知已激活 | `WRITE_DESCR_EVT`（成功） |
| `"?"` | 已断开或连接失败 | `OPEN_EVT` 失败、`CLOSE/DISCONNECT_EVT`、达到最大重试次数 |
| `"A"` | 认证失败（密钥错误） | `AUTH_CMPL_EVT` 失败 |

---

## 5. GATT 服务布局

该模块面向 UART-over-BLE 服务，遵循 BTT CNC 模块所使用的约定：

```mermaid
graph LR
    subgraph "BLE GATT Server (CNC 控制器端)"
        SVC["服务：0xFFF0\nUART 服务"]
        TX["特征值 0xFFF2\n来自手柄的 TX\nhandle = start+2\n写入无响应"]
        RX["特征值 0xFFF1\n发往手柄的 RX\nhandle = start+4\n通知"]
        CCCD["CCCD 描述符\nhandle = start+5\n启用通知：0x0001"]
    end

    SVC --> TX
    SVC --> RX
    RX --> CCCD
```

> **句柄分配说明：** TX 和 RX 句柄根据服务发现结果（`SEARCH_RES_EVT`）估算为 `_service_start_handle + 2` 和 `_service_start_handle + 4`。这与标准 BTT 模块的 UART 服务布局一致，并避免了对每个特征值进行完整的发现遍历。

---

## 6. 数据流

### 6.1 发送路径（手持控制器 → CNC）

```mermaid
flowchart LR
    CMD["esp3dCommands\nGCode 或 ESP3D 命令"]
    PROC["btBleClient.process(msg)"]
    TXQUEUE["TX 队列\n优先级感知的双端队列"]
    HANDLE["btBleClient.handle()\n网络任务循环"]
    CHUNK["按 MTU-3 分片\n最大负载 = MTU - 3 字节"]
    GATTC["esp_ble_gattc_write_char()\nWRITE_NO_RSP"]
    CNC["CNC 控制器"]

    CMD --> PROC
    PROC -->|"enqueueTxByPriority"| TXQUEUE
    TXQUEUE --> HANDLE
    HANDLE --> CHUNK
    CHUNK --> GATTC
    GATTC -->|"BLE 射频"| CNC
```

- 消息会被拆分为 `_mtu - 3` 字节的数据块（ATT 协议开销 = 3 字节）。
- 在相邻数据块之间会插入 `ESP3D_MINIMAL_WAIT` 延迟，以避免接收方缓冲区溢出。
- 如果 `canSendData()` 返回 false（GATT 设置尚未完成），消息将被丢弃并记录一条警告日志。

### 6.2 接收路径（CNC → 手持控制器）

```mermaid
flowchart LR
    CNC["CNC 控制器"]
    NOTIFY["ESP_GATTC_NOTIFY_EVT\nBluedroid BTC 任务"]
    ACCUM["累积缓冲区\n_rxBuffer 1024 字节\n受 _rxbuf_mutex 保护"]
    LINEDET["结束字符检测\n换行符或回车符"]
    RXQUEUE["RX 队列\nESP3DMessage*"]
    HANDLE["btBleClient.handle()\n网络任务"]
    FLUSH["RX 刷新定时器\n1500 毫秒无活动"]
    CMDS["processRxMsg(msg)"]

    CNC -->|"BLE 通知数据包"| NOTIFY
    NOTIFY -->|"锁定 _rxbuf_mutex"| ACCUM
    ACCUM --> LINEDET
    LINEDET -->|"完整行"| RXQUEUE
    HANDLE -->|"popRx"| RXQUEUE
    FLUSH -->|"1500 毫秒后仍为不完整行"| RXQUEUE
    RXQUEUE --> CMDS
```

**缓冲区溢出策略：** 如果在行结束符到达之前，1024 字节的累积缓冲区已被填满，缓冲区会立即被清空（与串口客户端采用相同的策略）。如果 RX 消息队列已满，则最旧的已入队消息会被淘汰以腾出空间。淘汰操作在 BTC 任务上运行，因此它只会丢弃旧消息——从 BTC 任务调用 `esp3dCommands.process()` 可能会重入不可重入的 BT API，或使协议栈停滞。

---

### a14 传输层变更（与其他客户端共享）

- **自身应答立即发送。** 在此链路上收到的命令（`[ESP400]`、`[ESP0]`、`[ESP740]`……）会在同时负责排空该客户端 TX 队列的任务中运行，因此它的长应答会逐行入队，超出 TX 大小限制并被截断。现在收到的消息会经过 `processRxMsg()`（而不是 `esp3dCommands.process()`），而 `process()` 会先调用 `sendOwnAnswer()`：在该上下文中产生的应答会立即写出（排在已入队消息之后，顺序保持不变）。日志和其他任务的消息仍走队列路径。传输层的写入被抽取到 `writeTxMsg()` 中，由 `handle()` 的 TX 排空逻辑和这条直接路径共享。
- **低内存准入。** 每条收到的行首先经过 `rxAdmit()`；被拒绝的行会被有意丢弃（报告为已处理，不记录错误日志）。RX 路径中的分配失败会调用 `esp3d_rx_line_lost()`。
- **TX 行丢失。** 写入错误（或 TX 队列已满）会调用 `esp3d_tx_line_lost()`：在 CNC 链路上，该行的 `ok` 将永远不会返回（S21），因此 gcode 主机会重置其流控并停止数据流。

参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的“丢行、输入溢出与复位”一节，以及 [esp3d_core.md](esp3d_core.md)（低内存准入保护）。

---

## 7. 安全模型

该模块实现了安全连接（Secure Connections）配对，具备 MITM 保护与自动绑定功能：

```mermaid
sequenceDiagram
    participant PENDANT as ESP32 挂件\nIO 能力：NONE
    participant CNC as CNC BLE 服务器

    PENDANT->>CNC: 通过 esp_ble_gattc_open 发起连接请求
    CNC->>PENDANT: 配对请求
    PENDANT-->>CNC: 配对响应

    alt 请求通行密钥（ESP_GAP_BLE_PASSKEY_REQ_EVT）
        CNC->>PENDANT: 需要通行密钥
        PENDANT->>PENDANT: 从 NVS 读取（esp3d_btble_passkey）\n默认值：123456
        PENDANT-->>CNC: esp_ble_passkey_reply(passkey, true)
    end

    alt 认证成功（ESP_GAP_BLE_AUTH_CMPL_EVT）
        CNC-->>PENDANT: 认证完成，成功
        Note over PENDANT: GATT 流程正常继续
    else 认证失败
        CNC-->>PENDANT: 认证完成 失败
        PENDANT->>PENDANT: connection_status = "A"
        PENDANT->>PENDANT: _autoconnect = false
        PENDANT->>PENDANT: _conn_id = 0xFFFF
        PENDANT->>PENDANT: esp_ble_gattc_close()
        Note over PENDANT: 后续的 CLOSE_EVT 被抑制\n状态 A 不会被 ? 覆盖
    end
```

**安全参数摘要：**

| 参数 | 值 | 说明 |
|---|---|---|
| 认证要求 | `ESP_LE_AUTH_REQ_SC_MITM_BOND` | 安全连接 + MITM + 绑定 |
| IO 能力 | `ESP_IO_CAP_NONE` | 手持控制器没有显示屏或键盘 |
| 密钥长度 | 16 字节 | 128 位 AES 加密 |
| 发起方 / 响应方密钥掩码 | `ENC_KEY_MASK \| ID_KEY_MASK` | 双方都交换加密密钥和身份密钥 |
| 绑定持久化 | 每次 `begin()` 时清除 | 确保每次启动时配对状态干净 |
| 配对码存储 | NVS `esp3d_btble_passkey` | 6 位数字（000000–999999），默认 `123456` |

> **`ESP_IO_CAP_NONE` 说明：** 手持控制器没有能够显示配对码的显示屏，也没有数字输入。使用 `NONE` 时，默认会尝试“Just Works”模式。如果 CNC 模块需要配对码（触发 `PASSKEY_REQ_EVT`），固件会自动读取 NVS 中存储的值并作出回复——在初始设置完成后的重连过程中无需用户交互。

---

## 8. 自动重连策略

```mermaid
flowchart TD
    DISC["连接丢失或 OPEN_EVT 失败"]
    CHK{_autoconnect 已启用？}
    INIT["初始化重连状态：\nattempts = 0，delay = 5000 ms"]
    WAIT["等待 _reconnect_delay_ms"]
    ATTEMPT["connect()"]
    SUCCESS["已连接\nstatus C"]
    INC["attempts++\ndelay x= 2"]
    MAX{attempts >= 5？}
    STOP["停止重连：\nautoconnect = false\nstatus = ?"]

    DISC --> CHK
    CHK -->|是| INIT
    CHK -->|否| STOP
    INIT --> WAIT
    WAIT --> ATTEMPT
    ATTEMPT -->|成功| SUCCESS
    ATTEMPT -->|失败| INC
    INC --> MAX
    MAX -->|否| WAIT
    MAX -->|是| STOP
```

| 尝试次数 | 尝试前延迟 |
|---|---|
| 1 | 5 000 ms |
| 2 | 10 000 ms |
| 3 | 20 000 ms |
| 4 | 40 000 ms |
| 5 | 80 000 ms |
| — | 自动重连已禁用，状态 → `"?"` |

重连循环完全在网络任务的 `handle()` 中运行——没有专门的重连任务。它在每次调用 `handle()` 时，都会将已经过时间与 `_last_reconnect_attempt_ms` 进行比较。

---

## 9. NVS 设置

所有 BLE 相关设置都通过 `ESP3DSettings` 持久化保存在 NVS 中。长度包含空终止符。

| 设置索引 | 最大长度 | 默认值 | 描述 |
|---|---|---|---|
| `esp3d_btble_address` | 18 字节 | `""` | 目标 MAC 地址（`AA:BB:CC:DD:EE:FF`） |
| `esp3d_btble_name` | 32 字节 | `""` | 人类可读的设备名称（仅用于显示） |
| `esp3d_btble_passkey` | 16 字节 | `"123456"` | 6 位 BLE 配对码（000000–999999） |

**地址解析：**`str2bda()` 接受三种格式——`AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 和 `AABBCCDDEEFF`（不区分大小写）。如果 `esp3d_btble_address` 为空或无法解析，`connect()` 会立即将 `_autoconnect = false` 并直接返回，不尝试连接。

---

## 10. 构建配置

整个模块由一个编译期特性开关控制：

```cmake
# CMakeLists.txt
option(BT_BLE_SERVICE "Enable Bluetooth BLE service" OFF)
```

该内容会被 `cmake/features.cmake` 转换为 `ESP3D_BT_BLE_FEATURE`，并由 `cmake/sanity_check.cmake` 校验，后者强制其与 WiFi 传输方式互斥（无 PSRAM 的开发板无法同时运行两套射频协议栈）。

### 默认开发板配置（`bt_ble_def.h`）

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

## 11. 设备扫描

`scan()` 执行主动 BLE 扫描，并阻塞调用它的任务，直到扫描完成或超时。它始终由 `scan_bt_screen` 派生的专用 `bt_scan_task` FreeRTOS 任务调用，从而保持 LVGL 线程不被阻塞。

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen\nbt_scan_task
    participant BLE as ESP3DBTBleClient
    participant STACK as Bluedroid GAP

    UI->>BLE: btBleClient.scan(devices)
    BLE->>STACK: esp_ble_gap_set_scan_params\nACTIVE、PUBLIC、interval=0x50、window=0x30
    BLE->>STACK: esp_ble_gap_start_scanning(10 s)
    STACK-->>BLE: SCAN_START_COMPLETE_EVT\n_discovery_started = true
    loop 对于收到的每个广播数据包
        STACK-->>BLE: SCAN_RESULT_EVT\naddr + name 取自 AD 数据 + RSSI
        BLE->>BLE: 添加或更新 discovered_ble_devices[]\n最多 20 条
    end
    STACK-->>BLE: SEARCH_INQ_CMPL_EVT\n_scan_completed = true
    BLE->>UI: devices = move(discovered_ble_devices)
```

**`scan_bt_screen` 中的后处理：**

- 仅包含有名称的设备（空名称条目会被过滤掉）。
- 结果按 RSSI 降序排序（信号最强者优先）。
- 当前已连接的设备（来自 `btBleClient.getCurrentAddress()`）始终被置于列表首位，即使它未出现在扫描结果中。
- RSSI → 信号百分比：`(rssi + 100) × 1.43`，并限制在 [0, 100] 范围内。

---

## 12. 界面集成

### `scan_bt_screen` — BLE 设备发现

- 派生 `bt_scan_task` 来调用 `btBleClient.scan()`，不阻塞 LVGL。
- 根据 `esp3dNetwork.getMode()` 分派到 `btBleClient` 或 `btSerialClient`。
- 选择设备时：通过 `setCurrentAddress()` / `setCurrentName()` 将地址和名称保存到 NVS，然后返回设置界面。

### `settings_list_screen` — 忘记蓝牙主机

**Forget BT Host** 设置操作（仅在 BLE 模式激活时显示）：

```cpp
btBleClient.disconnect();
btBleClient.clearTargetDevice();    // clears NVS address + name, disables autoconnect
btBleClient.clearBondedDevices();   // removes all Bluedroid bonding records from NVS
esp3dXsettings.writeString(ESP3DSettingIndex::esp3d_btble_passkey, "");
```

这会将手持控制器恢复到干净的未配对状态——用户下次必须重新扫描并重新选择设备。

---

## 13. 并发设计

三个互斥锁在两个执行上下文（网络任务和 BTC 任务）之间保护三个不同的数据结构：

| 互斥锁 | 保护对象 | 写入方 | 读取方 |
|---|---|---|---|
| `_tx_mutex` | TX 消息 deque（基类） | `process()` 任意任务 | `handle()` 网络任务 |
| `_rx_mutex` | RX 消息 deque（基类） | `pushMsgToRxQueue()` BTC 任务 | `handle()` 网络任务 |
| `_rxbuf_mutex` | `_rxBuffer[]` 累积缓冲区 | `NOTIFY_EVT` 回调 BTC 任务 | `handle()` RX 刷新路径 网络任务 |

**关键执行路径（BTC 任务 → 网络任务）：**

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

**UAF 防护：**`end()` 在触碰任何互斥量或缓冲区之前，会同步调用 `esp_bluedroid_disable()` 和 `esp_bt_controller_deinit()`。这些调用返回后，BTC 任务不会再触发任何回调，因此可以安全地销毁互斥量并释放 `_rxBuffer`。

**`handle()` 中的重入保护：**在 `esp3dCommands.process(msg)` 之后，`handle()` 会在继续执行前检查 `_started`。某个命令（例如用于更改传输模式的 `[ESP110]`）可能在处理过程中调用 `end()`，导致 BLE 协议栈已被拆除。该保护可防止后续的 TX 排空或重连逻辑在被销毁的协议栈上运行。

---

## 14. 开发者测试工具

Python 参考客户端位于 `tools/bt_client/fluidnc_ble.py`：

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

完整的通信测试客户端列表请参见 [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)。

---

## 15. 组件交互总结

```mermaid
graph LR
    subgraph "bluetooth_ble 模块"
        CFG["esp3d_bt_ble_config_t\nbt_ble_def.h"]
        CLIENT["ESP3DBTBleClient\nbtBleClient"]
    end

    subgraph "核心平台"
        BASE["ESP3DClient\n基类"]
        SETTINGS["ESP3DSettings\nNVS"]
        VALUES["ESP3DValues\n可观察对象"]
        CMDS["ESP3DCommands"]
    end

    subgraph "CNC 集成"
        GCODE["ESP3DGCodeHandlerService\ngetInitCommand"]
    end

    subgraph "网络"
        NET["ESP3DNetwork\n协调器"]
    end

    subgraph "用户界面"
        SCAN_SCR["scan_bt_screen"]
        SET_SCR["settings_list_screen"]
    end

    subgraph "ESP-IDF"
        BLUEDROID["Bluedroid 协议栈\nGAP + GATTC"]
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

## 16. 相关文档

| 主题 | 文件 |
|---|---|
| 共享连接模型（状态码、初始化顺序、所有传输方式） | [architecture/connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| BT 串口（SPP 替代传输方式） | [bluetooth_serial.md](bluetooth_serial.md) |
| 串口传输 | [serial_client.md](serial_client.md) |
| Socket 客户端传输（WiFi TCP） | [socket_client.md](socket_client.md) |
| 网络编排器（`ESP3DNetwork`） | [network.md](network.md) |
| GCode 主机与初始化命令 | [architecture/gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| 内存限制（BLE 模式：约 10 KB 可用堆） | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |
| 功能兼容性矩阵（BT 与 WiFi 的互斥项） | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| 构建系统与功能开关 | [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) |
| 通信测试工具 | [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) |
