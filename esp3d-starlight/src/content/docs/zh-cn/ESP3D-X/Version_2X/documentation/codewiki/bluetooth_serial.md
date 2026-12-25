---
title: "蓝牙串口（BT SPP）传输模块"
---

# 蓝牙串口（BT SPP）传输模块

`bluetooth_serial` 模块为 ESP3D 手持控制器固件实现了一种**蓝牙经典串口profile（SPP）**传输方式。它在没有任何连接线的情况下，为 CNC 机床控制器（FluidNC、grbl、grblHAL）提供一条无线串口链路，并使用与 [Serial](serial_client.md) 和 [Socket Client](socket_client.md) 传输方式相同的消息处理管线。

> **构建门控：** 整个模块仅在定义了 `ESP3D_BT_SERIAL_FEATURE` 时才会被编译。在 ESP32（无 PSRAM）上，蓝牙与 WiFi 互斥；参见 [构建约束](#构建约束)。

---

## 目录

1. [架构概述](#架构概述)
2. [组件结构](#组件结构)
3. [连接状态机](#连接状态机)
4. [数据流](#数据流)
5. [初始化时序](#初始化时序)
6. [重连逻辑](#重连逻辑)
7. [设备发现（扫描）](#设备发现扫描)
8. [认证与 PIN 处理](#身份验证与-pin-处理)
9. [配置](#配置)
10. [NVS 设置](#nvs-设置)
11. [连接状态值](#连接状态值)
12. [API 参考](#api-参考)
13. [线程安全模型](#线程安全模型)
14. [内存约束](#内存约束)
15. [构建约束](#构建约束)
16. [相关模块](#相关模块)

---

## 架构概述

该模块位于**通信传输层**，与串口、BLE、USB 串口、socket 和 WebSocket 客户端并列。所有传输方式共用同一个 `ESP3DClient` 基类，并汇入同一条 GCode 处理管线。

```mermaid
graph TD
    subgraph 核心平台
        CMD["esp3dCommands\n（命令分发器）"]
        VAL["esp3dXValues\n（可观察值）"]
        SET["esp3dXSettings\n（NVS 设置）"]
        GCH["esp3dGcodeHandler\n（CNC 协议）"]
    end

    subgraph 通信传输层
        SER["串口客户端\n（UART）"]
        BTS["ESP3DBTSerialClient\n（蓝牙 SPP）← 当前模块"]
        BLE["蓝牙 BLE 客户端\n（GATT）"]
        SOC["套接字客户端\n（WiFi TCP）"]
    end

    subgraph "蓝牙协议栈（ESP-IDF）"
        GAP["GAP 层\nesp_bt_gap_*"]
        SPP["SPP 层\nesp_spp_*"]
        BTC["蓝牙控制器\nesp_bt_controller_*"]
        BDR["Bluedroid 协议栈\nesp_bluedroid_*"]
    end

    subgraph "UI 层"
        SCN["scan_bt_screen\n（设备选择器）"]
        SET_SCN["settings_list_screen\n（地址 / PIN 配置）"]
        CON_SCN["connection_status_screen\n（实时状态）"]
    end

    BTS -->|"process() / handle()"| CMD
    BTS -->|"set_value(connection_status)"| VAL
    BTS -->|"readString / writeString"| SET
    BTS -->|"getInitCommand()"| GCH

    BTS -->|"esp_bt_gap_register_callback"| GAP
    BTS -->|"esp_spp_enhanced_init\nesp_spp_connect\nesp_spp_write"| SPP
    GAP -->|GAP 回调| BTS
    SPP -->|SPP 回调| BTS

    SPP --> BTC
    GAP --> BDR
    BTC --> BDR

    SCN -->|"btSerialClient.scan()"| BTS
    SET_SCN -->|setCurrentAddress/Name| BTS
    CON_SCN -->|订阅 connection_status| VAL

    style BTS fill:#4a90d9,color:#fff,stroke:#2c6fad
```

---

## 组件结构

```mermaid
classDiagram
    class ESP3DClient {
        <<抽象基类>>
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
        <<枚举>>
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

    ESP3DBTSerialClient --|> ESP3DClient : 继承
    ESP3DBTSerialClient --> ConnectionState : 使用
    ESP3DBTSerialClient --> BTDevice : 发现 / 存储
    ESP3DBTSerialClient --> esp3d_bt_serial_config_t : 由其配置
```

### 关键文件

| 文件 | 用途 |
|---|---|
| `esp3d_bt_serial_client.h` | `ESP3DBTSerialClient` 类声明 |
| `esp3d_bt_serial_client.cpp` | 完整实现 – 生命周期、GAP/SPP 回调、队列管理 |
| `esp3d_bt_serial_config.h` | `esp3d_bt_serial_config_t` 结构体 + extern `esp3dBTSerialConfig` |
| `esp3d_bt_device.h` | `BTDevice` 结构体（扫描结果：地址、名称、RSSI） |

---

## 连接状态机

客户端通过四个状态跟踪链路。状态转换由到达 Bluedroid BTC 任务的 SPP 和 GAP 回调驱动。

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED : begin() / end()

    DISCONNECTED --> CONNECTING : 调用 connect()\nNVS 中的地址有效

    CONNECTING --> STABILIZING : ESP_SPP_OPEN_EVT 成功\nhandle = 有效
    CONNECTING --> DISCONNECTED : ESP_SPP_OPEN_EVT 失败\n或在 CONNECTING 期间收到 ESP_SPP_CLOSE_EVT\n（已清除失效的配对）

    STABILIZING --> CONNECTED : CONNECTION_STABILIZATION_DELAY_MS 已到期（500 ms）\ncanSendData() 触发 sendInitCommand()
    STABILIZING --> DISCONNECTED : ESP_SPP_CLOSE_EVT

    CONNECTED --> DISCONNECTED : ESP_SPP_CLOSE_EVT\n或 ESP_SPP_WRITE_EVT 失败（无连接）\n或认证失败（ESP_BT_GAP_AUTH_CMPL_EVT）

    DISCONNECTED --> CONNECTING : 自动重连\n（最多 5 次尝试，指数退避）
```

**状态效果：**

| 转换 | 副作用 |
|---|---|
| `→ DISCONNECTED` | 立即清空 TX 队列；`_spp_handle = -1` |
| `→ CONNECTING` | 时间戳归零；`connection_status = "T"` |
| `→ STABILIZING` | 保存连接时间戳；`connection_status = "C"` |
| `→ CONNECTED` | 调用 `sendInitCommand()`（GCode 处理器初始化字符串） |
| 认证失败 `→ DISCONNECTED` | `autoconnect = false`；`connection_status = "A"` |

---

## 数据流

### 接收路径（CNC → 手持控制器）

```mermaid
sequenceDiagram
    participant CNC as CNC 机床
    participant SPP as ESP-IDF SPP 协议栈<br/>（BTC 任务）
    participant CB as sppCallback()<br/>ESP_SPP_DATA_IND_EVT
    participant BUF as _rxBuffer<br/>（累积）
    participant RXQ as RX 队列<br/>（ESP3DClient）
    participant HDL as handle()<br/>（主循环任务）
    participant CMD as esp3dCommands

    CNC->>SPP: 蓝牙数据帧
    SPP->>CB: DATA_IND_EVT 回调
    CB->>BUF: 锁定 _rxbuf_mutex<br/>逐字节追加
    alt 检测到结束字符（\n 或 \r）
        BUF->>RXQ: pushMsgToRxQueue()
        Note over BUF: _rxBufferPos 重置
    else 缓冲区已满（溢出）
        BUF->>RXQ: 将部分缓冲区刷新到 pushMsgToRxQueue()
    end
    CB-->>SPP: 解锁 _rxbuf_mutex

    loop handle() 轮询
        HDL->>HDL: 检查 RX_FLUSH_TIMEOUT_MS（1500 毫秒）<br/>刷新过期的不完整行
        HDL->>RXQ: getRxMsgsCount() > 0？
        RXQ-->>HDL: msg
        HDL->>CMD: esp3dCommands.process(msg)
    end
```

> **RX 队列淘汰策略：** 当队列已满时，最旧的消息会被丢弃以腾出空间——绝不会在 BTC 回调内部处理，这样可以避免可重入的 BT API 调用，以及重量级 `[ESP]` 命令造成的栈停滞。

### 发送路径（手持控制器 → CNC）

```mermaid
sequenceDiagram
    participant CMD as esp3dCommands<br/>/ GCode 主机
    participant PROC as process()
    participant TXQ as 发送队列<br/>（ESP3DClient）
    participant HDL as handle()<br/>（主循环任务）
    participant SPP as sppWriteSafe()<br/>esp_spp_write()
    participant CNC as CNC 机床

    CMD->>PROC: ESP3DMessage（普通或高优先级）
    PROC->>PROC: canSendData()？
    alt 未就绪
        PROC->>PROC: deleteMsg() - 丢弃
    else 就绪
        PROC->>TXQ: enqueueTxByPriority()<br/>高优先级 → 队首，普通 → 队尾
    end

    loop handle() 主循环
        HDL->>HDL: canSendData()？
        HDL->>TXQ: popTx()
        TXQ-->>HDL: msg
        HDL->>SPP: sppWriteSafe(data, size)
        Note over SPP: 持有 _connection_mutex<br/>以原子方式校验状态
        SPP->>CNC: Bluetooth SPP 帧
    end
```

---

### a14 传输层变更（与其他客户端共用）

- **自身应答立即发送。** 在此链路上收到的命令（`[ESP400]`、`[ESP0]`、`[ESP740]`…）会在同时负责排空该客户端 TX 队列的任务中运行，因此它的长应答逐行入队后会超出 TX 大小限制并被截断。现在收到的消息会经过 `processRxMsg()`（而不是 `esp3dCommands.process()`），而 `process()` 会先调用 `sendOwnAnswer()`：在该上下文中产生的应答会立即写出（排在已入队的消息之后，顺序保持不变）。日志和其他任务的消息仍走队列路径。传输层写入被抽取为 `writeTxMsg()`，由 `handle()` 的 TX 排空和这条直接路径共用。
- **低内存准入。** 每条收到的行首先经过 `rxAdmit()`；被拒绝的行会被有意丢弃（报告为已处理，不记录错误日志）。RX 路径中的分配失败会调用 `esp3d_rx_line_lost()`。
- **TX 行丢失。** 写入错误（或 TX 队列已满）会调用 `esp3d_tx_line_lost()`：在 CNC 链路上，该行的 `ok` 永远不会到来（S21），因此 gcode 主机会重置其流程并停止数据流。

参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的“丢失的行、输入溢出与重置”，以及 [esp3d_core.md](esp3d_core.md)（低内存准入保护）。

---

## 初始化时序

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant CLI as btSerialClient.begin()
    participant ESP as ESP-IDF BT API
    participant GAP as GAP 回调
    participant SPP as SPP 回调
    participant GCH as esp3dGcodeHandler

    APP->>CLI: begin()
    CLI->>CLI: configure(esp3dBTSerialConfig)
    CLI->>CLI: malloc(_rxBuffer)
    CLI->>CLI: pthread_mutex_init x4
    CLI->>ESP: esp_bt_controller_mem_release(BLE)<br/>释放 BLE 内存 - 不需要
    CLI->>ESP: esp_bt_controller_init(CLASSIC_BT)
    CLI->>ESP: esp_bt_controller_enable(CLASSIC_BT)
    CLI->>ESP: esp_bluedroid_init_with_cfg(ssp_en=false)
    CLI->>ESP: esp_bluedroid_enable()
    CLI->>ESP: esp_bt_gap_register_callback()
    CLI->>ESP: esp_bt_gap_set_device_name(hostname)
    CLI->>ESP: esp_spp_register_callback()
    CLI->>ESP: esp_spp_enhanced_init(MODE_CB)
    CLI->>CLI: connect() 调用 esp_spp_connect()
    Note over CLI: connection_status = 'T'

    ESP-->>SPP: ESP_SPP_OPEN_EVT 成功
    SPP->>CLI: setConnectionState(STABILIZING)
    Note over CLI: connection_status = 'C'

    Note over CLI: 在 STABILIZING 状态下等待 500 毫秒
    CLI->>CLI: canSendData() 触发 CONNECTED
    CLI->>GCH: getInitCommand()
    CLI->>ESP: esp_spp_write(initCmd)
    Note over CLI: _init_command_sent = true
    GCH->>GCH: resetStartupCommandsSent()
```

---

## 重连逻辑

该模块实现了**指数退避**重连策略，完全由 `handle()` 轮询驱动——没有后台重连任务。

```mermaid
flowchart TD
    A([调用句柄]) --> B{_started?}
    B -- 否 --> Z([return])
    B -- 是 --> C{canSendData?}
    C -- 是 --> D[处理 RX 和 TX 队列]
    D --> E{_autoconnect?}
    C -- 否 --> E

    E -- 否 --> Z
    E -- 是 --> F{state == DISCONNECTED?}
    F -- 否 --> Z
    F -- 是 --> G{_reconnect_active?}

    G -- 否 --> H[初始化：attempts=0<br/>delay=5000 ms<br/>记录时间戳]
    H --> I{attempts 小于 5<br/>且 delay 已到期？}
    G -- 是 --> I

    I -- 否 --> Z
    I -- 是 --> J["connect()<br/>attempts++<br/>delay 乘以 2"]
    J --> K{attempts >= 5？}
    K -- 否 --> Z
    K -- 是 --> L[重置计数器<br/>autoconnect = false<br/>connection_status = '?']
    L --> Z
```

**退避时间表：**

| 尝试次数 | 尝试前延迟 |
|---|---|
| 1 | 5 s |
| 2 | 10 s |
| 3 | 20 s |
| 4 | 40 s |
| 5 | 80 s |
| — | 禁用自动重连，`connection_status = "?"` |

> 在**认证失败**（`ESP_BT_GAP_AUTH_CMPL_EVT` 非成功状态）之后，`_autoconnect` 会被永久禁用。用户必须重新配置 PIN 并手动发起新的连接。

---

## 设备发现（扫描）

`scan()` 方法由 [`scan_bt_screen`](UI_Framework_and_Screens.md) 界面调用。它在整个查询期间是**阻塞的**（扫描时长 + 10 秒安全余量）。

```mermaid
sequenceDiagram
    participant UI as scan_bt_screen<br/>bt_scan_task
    participant CLI as btSerialClient.scan()
    participant GAP as esp_bt_gap_*
    participant CB as esp_bt_gap_callback

    UI->>CLI: scan(devices)
    CLI->>CLI: 清空 discovered_devices
    CLI->>GAP: esp_bt_gap_register_callback()
    CLI->>GAP: esp_bt_gap_start_discovery(GENERAL_INQUIRY, duration)

    loop 直到 scan_completed 或超时
        CLI->>CLI: 等待 100 毫秒
        GAP-->>CB: DISC_RES_EVT（发现设备）
        CB->>CB: 解析 EIR 获取名称和 RSSI
        CB->>CB: 更新或追加到 discovered_devices[]
        alt EIR 中没有名称
            CB->>GAP: esp_bt_gap_read_remote_name()
            GAP-->>CB: READ_REMOTE_NAME_EVT
            CB->>CB: 更新 discovered_devices[] 中的名称
        end
        GAP-->>CB: DISC_STATE_CHANGED_EVT STOPPED
        CB->>CLI: _scan_completed = true
    end

    CLI-->>UI: 通过移动语义传递设备
```

**扫描结果去重：** 设备通过 `esp_bd_addr_t` 进行匹配。重复上报会更新已有条目的名称和 RSSI。列表上限为 `ESP3D_BT_MAX_SCAN_RESULTS` 个条目。

---

## 身份验证与 PIN 处理

模块使用**旧版 PIN 码身份验证**（SSP 已禁用：Bluedroid 配置中 `ssp_en = false`）：

```mermaid
sequenceDiagram
    participant BT as 蓝牙控制器
    participant GAP as esp_bt_gap_callback
    participant NVS as esp3dXSettings

    BT->>GAP: ESP_BT_GAP_PIN_REQ_EVT
    GAP->>NVS: readString(esp3d_btserial_pin)
    alt PIN 为空或未设置
        NVS-->>GAP: 空字符串
        GAP->>GAP: 默认为 "1234"
    else PIN 已配置
        NVS-->>GAP: 已配置的 PIN 字符串
    end
    GAP->>BT: esp_bt_gap_pin_reply(bda, true, len, pin_code)

    BT->>GAP: ESP_BT_GAP_AUTH_CMPL_EVT
    alt 成功
        GAP->>GAP: 记录认证成功日志
    else 失败
        GAP->>GAP: _auth_failed_ = true<br/>_autoconnect = false<br/>connection_status = "A"
        GAP->>GAP: setConnectionState(DISCONNECTED)
    end
```

> **身份验证失败 / CLOSE_EVT 竞态：** `_auth_failed_` 是一个 `volatile bool`，由 GAP 任务在 BTC 任务触发 `ESP_SPP_CLOSE_EVT` 之前写入。`sppCallback()` 读取它，用于抑制重复的 `"?"` 状态更新，并在身份验证失败已被处理时跳过清除绑定。

---

## 配置

模块通过 `esp3d_bt_serial_config_t` 结构体进行配置。开发板特定的默认实例 `esp3dBTSerialConfig` 定义在该开发板的 `bt_services_def.h` 中。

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

**在 `begin()` 中应用的运行时覆盖：**
- `device_name` 会被 NVS 设置 `esp3d_hostname` 覆盖（例如 `"PibotCNC"`）。
- `rx_buffer_size` 决定 `_rxBuffer` 的堆分配；RX 队列最大值通过 `setRxMaxSize(4096)` 硬编码为 4096 字节。

---

## NVS 设置

该模块通过 [`ESP3DSettings`](Core_Platform_and_Infrastructure.md) 读写以下由 NVS 支撑的设置：

| 设置索引 | 用途 | 读取方 | 写入方 |
|---|---|---|---|
| `esp3d_btserial_address` | 目标设备 MAC（`"AA:BB:CC:DD:EE:FF"`） | `connect()` | `setCurrentAddress()` |
| `esp3d_btserial_name` | 目标设备友好名称 | `connect()` | `setCurrentName()`、`clearTargetDevice()` |
| `esp3d_btserial_pin` | 用于身份验证的 PIN 码 | `esp_bt_gap_cb()` PIN_REQ_EVT | UI 设置屏幕 |
| `esp3d_hostname` | 手持控制器自身的蓝牙广播名称 | `begin()` | — |

MAC 地址解析可容忍三种格式：`AA:BB:CC:DD:EE:FF`、`AA-BB-CC-DD-EE-FF` 和 `AABBCCDDEEFF`。

---

## 连接状态值

该模块通过 `esp3dXValues.set_value()` 设置 `ESP3DValuesIndex::connection_status`。这些值由 UI 的 [`connection_status_screen`](UI_Framework_and_Screens.md) 和 `ConnectionStatusComponent` 消费。

| 值 | 含义 |
|---|---|
| `"T"` | **正在尝试** —— 已发起 SPP 连接（调用了 `connect()` 或收到 `SPP_CL_INIT_EVT`） |
| `"C"` | **已连接** —— SPP 链路已打开（`ESP_SPP_OPEN_EVT` 成功） |
| `"?"` | **已断开** —— 链路断开（`ESP_SPP_CLOSE_EVT`）或重连次数已达上限 |
| `"A"` | **验证失败** —— PIN 错误（`ESP_BT_GAP_AUTH_CMPL_EVT` 失败） |

`server_status`（断开时设为 `"?"`，随后在初始化命令被确认后由 GCode 处理器设为 `"C"`）遵循与串口和套接字传输相同的模型 —— 参见 [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md)。

---

## API 参考

### 生命周期

| 方法 | 说明 |
|---|---|
| `begin()` | 初始化 BT 协议栈（控制器 → Bluedroid → GAP → SPP），分配缓冲区，启动连接。任一协议栈初始化失败时返回 `false`。 |
| `handle()` | 清空 RX/TX 队列，在超时时刷新不完整的行，驱动重连状态机。必须由主循环任务频繁调用。 |
| `end()` | 有序关闭：反初始化 SPP → Bluedroid → BT 控制器，然后销毁互斥量并释放 `_rxBuffer`。即使未启动也可安全调用。 |
| `flush()` | 空操作（已弃用）。TX 完全由 `handle()` 驱动。 |

### 连接控制

| 方法 | 说明 |
|---|---|
| `connect()` | 从 NVS 读取 MAC 地址，调用 `esp_spp_connect()`。若已连接则先断开。 |
| `disconnect()` | 禁用自动重连，调用 `esp_spp_disconnect()`。 |
| `isConnected()` | 当 `_spp_handle != -1` 时返回 `true`（该句柄由 `ESP_SPP_OPEN_EVT` 分配）。 |
| `canSendData()` | 线程安全检查：仅在 CONNECTED 状态，或 STABILIZING 延迟已结束时返回 `true`。延迟结束后触发到 CONNECTED 的状态转换。 |
| `clearTargetDevice()` | 清除 NVS 中的地址和名称，禁用自动重连。供 "Forget BT host" 设置操作使用。 |
| `clearBondedDevices()` | 从 BT 控制器的配对列表中移除所有已配对设备。在 CONNECTING 状态下收到 CLOSE 而无 OPEN 时自动调用（陈旧配对恢复）。 |

### 设备发现

| 方法 | 说明 |
|---|---|
| `scan(devices)` | 阻塞式查询扫描。用 `BTDevice` 条目填充 `devices` 向量。超时或协议栈错误时返回 `false`。 |
| `getScanMaxDuration()` | 返回 `scan()` 的总超时时间（毫秒）：`(scan_duration + 10) * 1000`。 |

### 消息处理

| 方法 | 说明 |
|---|---|
| `process(msg)` | 来自 `esp3dCommands` 的入口。检查 `canSendData()`，按优先级入队到 TX。未就绪时丢弃消息。 |
| `pushMsgToRxQueue(buf, size)` | 将原始缓冲区包装为 `ESP3DMessage` 并入队到 RX 队列。溢出时淘汰最旧的条目。 |
| `isEndChar(ch)` | 对 `'\n'` 或 `'\r'` 返回 `true` —— 用于消息分帧的行结束符检测。 |

### 工具方法

| 方法 | 说明 |
|---|---|
| `bda2str(bda, str, size)` | 将二进制 BT 地址转换为 `"XX:XX:XX:XX:XX:XX"` 字符串。 |
| `str2bda(str, bda)` | 将 MAC 字符串（冒号、短横线或纯十六进制格式）解析为二进制 `esp_bd_addr_t`。 |
| `rssi_to_percentage(rssi)` | 将 RSSI dBm（−100 至 −30）映射为 0–100 % 的信号强度。 |
| `setCurrentName(name)` | 将友好名称持久化到 NVS 并更新 `_current_name`。 |
| `setCurrentAddress(addr)` | 将 MAC 地址持久化到 NVS 并更新 `_current_address`。 |

---

## 线程安全模型

该模块同时在两个执行上下文中运行：

| 上下文 | 运行于 | 访问内容 |
|---|---|---|
| **主循环任务** | `handle()`、`process()` | TX/RX 队列、重连状态、`_rxBuffer` 刷新 |
| **Bluedroid BTC 任务** | GAP 与 SPP 回调 | `_spp_handle`、`_rxBuffer`、`_connection_state`、队列 |

四个 pthread 互斥量协调并发访问：

```mermaid
graph LR
    subgraph 互斥量
        TXM["_tx_mutex\n基类 TX 队列"]
        RXM["_rx_mutex\n基类 RX 队列"]
        CNX["_connection_mutex\n_spp_handle, _connection_state\n_connection_closing, 时间戳"]
        RXB["_rxbuf_mutex\n_rxBuffer 与 _rxBufferPos\n仅用于累积"]
    end

    subgraph 主循环任务
        HDL["handle()"]
        SND["sppWriteSafe()"]
    end

    subgraph "BTC 任务（回调）"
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

> **关闭顺序（`end()`）：** BT 协议栈（`esp_spp_deinit()` → `esp_bluedroid_disable()` → `esp_bt_controller_deinit()`）会在互斥量被销毁、`_rxBuffer` 被释放**之前**拆除。这可以防止仍在执行中的回调写入已释放的内存——取代了此前那种既不能停止回调、也不等待回调完成的盲目 1000 ms 等待。

---

## 内存约束

> 本模块运行在**内存受限的 ESP32** 上，在蓝牙模式下可用堆内存约为 **10 KB**。

| 资源 | 大小 / 说明 |
|---|---|
| `_rxBuffer` | `rx_buffer_size` 字节——在 `begin()` 中由堆分配，在 `end()` 中释放 |
| RX 队列最大值 | 4096 字节，通过 `setRxMaxSize(4096)` 设置 |
| `discovered_devices` | `std::vector<BTDevice>`，上限为 `ESP3D_BT_MAX_SCAN_RESULTS`；扫描结束后通过移动语义和 `shrink_to_fit()` 释放 |
| 配对列表缓冲区 | 在 `clearBondedDevices()` 中临时 `malloc(sizeof(esp_bd_addr_t) * N)`，使用后立即释放 |
| BLE 内存回收 | `begin()` 中的 `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` 可回收约 60 KB |

**分配保护模式（全程强制执行）：**
```c
uint8_t* buf = (uint8_t*)malloc(size);
if (!buf) {
    esp3d_log_e("alloc failed (free=%u largest=%u)",
                heap_caps_get_free_size(MALLOC_CAP_INTERNAL),
                heap_caps_get_largest_free_block(MALLOC_CAP_INTERNAL));
    return false;
}
```

有关通用的内存碎片化处理方案，参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 构建约束

```mermaid
graph TD
    F1["ESP3D_BT_SERIAL_FEATURE 开启"]
    F2["ESP3D_BT_BLE_FEATURE 开启"]
    F3["ESP3D_WIFI_FEATURE 开启"]
    F4["SOCKET_CLIENT_SERVICE 开启"]

    F1 -- "互斥\n无 PSRAM 共享射频" --> F3
    F2 -- "互斥\n无 PSRAM 共享射频" --> F3
    F1 -- "互斥\n两者都需要 BT 射频" --> F2
    F4 -- "互斥\nTCP 需要 WiFi" --> F1

    style F1 fill:#4a90d9,color:#fff
    style F3 fill:#e07040,color:#fff
    style F2 fill:#888,color:#fff
    style F4 fill:#888,color:#fff
```

- **BT 串口 + WiFi：** 在标准 ESP32（无 PSRAM）上无法同时启用。由 `cmake/sanity_check.cmake` 强制执行。
- **BT 串口 + BT BLE：** 同一时间只能启用一种 BT 模式。BLE 内存会在 `begin()` 中通过 `esp_bt_controller_mem_release(ESP_BT_MODE_BLE)` 显式释放。
- **BT 串口 + Socket Client：** Socket Client 需要 WiFi，而 WiFi 与 BT 不兼容。
- **在 `begin()` 中回收的内存：** 释放 BLE 模式的 RAM 是让经典 BT 协议栈装入可用 DRAM 的前提条件。

完整的功能兼容性矩阵和资源工单核算，请参阅 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [`serial_client`](serial_client.md) | 同级 UART 传输方式 —— 相同的 `ESP3DClient` 基类、相同的队列与初始化命令模型 |
| [`bluetooth_ble`](bluetooth_ble.md) | 同级 BLE/GATT 传输方式 —— 在构建期与本模块互斥 |
| [`socket_client`](socket_client.md) | 同级 WiFi TCP 传输方式 —— 在构建期与本模块互斥 |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DClient` 基类、`ESP3DMessage`、`ESP3DSettings`、`ESP3DValues` |
| [`CNC_Firmware_Integration`](CNC_Firmware_Integration.md) | `esp3dGcodeHandler.getInitCommand()` 与 `resetStartupCommandsSent()`，由 `sendInitCommand()` 使用 |
| [`UI_Framework_&_Screens`](UI_Framework_and_Screens.md) | `scan_bt_screen`（设备选择器）、`settings_list_screen`（PIN/地址）、`connection_status_screen`（实时状态） |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | BT 与 WiFi 之间的资源权衡及功能开关组合 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | BT 模式下的堆碎片整理指引（可用堆约 10 KB） |
| [`docs/architecture/connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 所有传输方式共用的初始化流程以及 `"U"/"T"/"C"/"?"` 状态模型 |
