---
title: "通信传输模块"
---

# 通信传输模块

## 用途

`Communication_Transports` 模块（`main/modules/`）为手持控制器固件提供了全部 CNC 控制器链路实现。它通过统一的 `ESP3DClient` 基类抽象出物理介质与网络介质，无论当前激活的是哪一种传输方式，都向 GCode 主机和命令分发器呈现一个统一的、带优先级感知的消息队列接口。

每种传输方式在构建时都是**相互独立且互斥**的：每个固件镜像只编译进一种 CNC 链路传输方式。该模块涵盖以下传输选项：

| 传输方式 | 子路径 | 物理介质 | 构建标志 |
|---|---|---|---|
| 串口 UART | `serial/` | UART 引脚 | 始终可用 |
| 蓝牙 SPP | `bt_serial/` | 经典蓝牙 | `ESP3D_BT_SERIAL_FEATURE` |
| 蓝牙 BLE | `bt_ble/` | BLE GATT | `ESP3D_BT_BLE_FEATURE` |
| USB 串口（OTG） | `usb_serial/` | USB 主机（VCP） | `ESP3D_USB_SERIAL_FEATURE` |
| USB CDC 设备（a14） | `usb_cdc_device/` | 原生 USB 设备（TinyUSB，CDC #0） | `ESP3D_USB_CDC_DEVICE_FEATURE` |
| Socket 客户端（TCP） | `socket_client/` | WiFi TCP | `SOCKET_CLIENT_SERVICE` |
| Socket 服务端（TCP） | `socket_server/` | WiFi TCP | `SOCKET_SERVER_SERVICE` |
| WebSocket 客户端 | `websocket_client/` | WiFi WS/WSS | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |

一个特殊的内部 `rendering` 客户端（`rendering/`）充当进程内的接收端，无需任何物理介质即可将命令直接路由到当前激活的 GCode 处理器。

---

## 架构

### 模块在固件中的位置

```mermaid
graph TD
    subgraph Core_Platform["核心平台"]
        CMD["esp3dCommands\n（命令分发器）"]
        VALUES["ESP3DValues\n（可观察状态）"]
        SETTINGS["ESP3DSettings\n（NVS）"]
        BASE["ESP3DClient\n（基类 - 队列 + 互斥量）"]
    end

    subgraph Communication_Transports["通信传输层（本模块）"]
        SER["ESP3DSerialClient\nserial/"]
        BTS["ESP3DBTSerialClient\nbt_serial/"]
        BLE["ESP3DBTBleClient\nbt_ble/"]
        USB["ESP3DUsbSerialClient\nusb_serial/"]
        SOC["ESP3DSocketClient\nsocket_client/"]
        SSRV["ESP3DSocketServer\nsocket_server/"]
        WSC["ESP3DWebsocketClient\nwebsocket_client/"]
        REND["ESP3DRenderingClient\nrendering/"]
    end

    subgraph CNC_Integration["CNC 集成"]
        HANDLER["ESP3DGCodeHandlerService\n(FluidNC / grbl / grblHAL)"]
        HOST["ESP3DGCodeHostService\n(流式传输 + 流量控制)"]
    end

    subgraph Network["网络 / 硬件"]
        UART["UART 驱动"]
        BT_STACK["Bluedroid 协议栈\n(GAP + SPP / GATTC)"]
        USB_STACK["USB 主机 + CDC-ACM\nVCP 驱动"]
        LWIP["lwIP BSD Sockets"]
        WS_LIB["esp_websocket_client\n(RFC 6455)"]
    end

    BASE --> SER & BTS & BLE & USB & SOC & SSRV & WSC & REND

    SER --> UART
    BTS --> BT_STACK
    BLE --> BT_STACK
    USB --> USB_STACK
    SOC --> LWIP
    SSRV --> LWIP
    WSC --> WS_LIB

    SER & BTS & BLE & USB & SOC & SSRV & WSC & REND -->|"popRx → process()"| CMD
    CMD -->|"route"| HANDLER
    HANDLER --> HOST
    HOST -->|"process(msg)"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    CMD -->|"set_value"| VALUES
    SETTINGS -->|"NVS 在 begin() 时读取"| SER & BTS & BLE & USB & SOC & SSRV & WSC

    style SER fill:#4a90d9,color:#fff
    style BTS fill:#4a90d9,color:#fff
    style BLE fill:#4a90d9,color:#fff
    style USB fill:#4a90d9,color:#fff
    style SOC fill:#4a90d9,color:#fff
    style SSRV fill:#4a90d9,color:#fff
    style WSC fill:#4a90d9,color:#fff
    style REND fill:#888,color:#fff
```

### 共享传输契约

所有传输都实现从 `ESP3DClient` 继承的相同生命周期接口：

```mermaid
classDiagram
    class ESP3DClient {
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +flush()
        +addRxData(msg) bool
        +addTxData(msg) bool
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +enqueueTxByPriority(msg) bool
        +clearRxQueue()
        +clearTxQueue()
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        +setRxMutex(m)
        +setTxMutex(m)
        -_rx_queue deque
        -_tx_queue deque
    }

    class ESP3DSerialClient { +change_baud_rate() +swap_rx_tx() }
    class ESP3DBTSerialClient { +scan(devices) +connect() +disconnect() }
    class ESP3DBTBleClient { +scan(devices) +connect() +disconnect() }
    class ESP3DUsbSerialClient { +connectDevice() }
    class ESP3DSocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DSocketServer { +getClient() +readSockets() +clientsConnected() }
    class ESP3DWebsocketClient { +connect() +disconnect() +stopAutoConnect() }
    class ESP3DRenderingClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DBTBleClient
    ESP3DClient <|-- ESP3DUsbSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DSocketServer
    ESP3DClient <|-- ESP3DWebsocketClient
    ESP3DClient <|-- ESP3DRenderingClient
```

### 数据流（所有传输，相同模式）

```mermaid
sequenceDiagram
    participant CNC as CNC 控制器
    participant Transport as 活动传输层<br/>（RX 任务 / 回调）
    participant RXQueue as RX 队列<br/>（ESP3DClient）
    participant Handle as handle()<br/>（主循环）
    participant CMD as esp3dCommands
    participant TXQueue as TX 队列<br/>（ESP3DClient）

    CNC->>Transport: 原始字节 / 帧
    Transport->>Transport: 按行组装到缓冲区
    Transport->>RXQueue: pushMsgToRxQueue(line)
    Handle->>RXQueue: popRx()
    RXQueue-->>Handle: ESP3DMessage*
    Handle->>CMD: process(msg)
    CMD->>TXQueue: enqueueTxByPriority(gcode_line)
    Handle->>TXQueue: popTx()
    TXQueue-->>Handle: ESP3DMessage*
    Handle->>CNC: 发送字节 / 帧
```

### 连接状态状态机（所有传输共享）

```mermaid
stateDiagram-v2
    [*] --> U : 未启动
    U --> T : 已调用 begin() / connect()
    T --> C : 固件已识别\n（已收到初始化命令响应）
    T --> QM : 连接失败 / 超时
    C --> QM : 链路断开 / 无活动超时
    C --> A : 身份验证失败（BT/BLE）
    QM --> T : 尝试自动重连
    QM --> [*] : 已调用 end()
    C --> [*] : 已调用 end()

    note right of T : connection_status = 'T'
    note right of C : connection_status = 'C'
    note right of QM : connection_status = '?'
    note right of A : connection_status = 'A'
```

### 构建期互斥

```mermaid
graph LR
    SERIAL["串口 UART\n（默认 CNC 连接）"]
    BTS["蓝牙串口 SPP"]
    BLE["蓝牙 BLE GATT"]
    USB["USB 串口"]
    CDC["USB CDC 设备"]
    SOCLIENT["套接字客户端\n（WiFi CNC）"]
    SOSERVER["套接字服务端\n（WiFi 监听）"]
    WSC["WebSocket 客户端\n（WiFi WS CNC）"]

    BTS -- "无 PSRAM：\n互斥" --> WIFI["WiFi 传输方式\n（SOC / SOSERVER / WSC）"]
    BLE -- "无 PSRAM：\n互斥" --> WIFI
    BTS -- "同一个蓝牙射频" --- BLE
    SOCLIENT -- "相同的 CNC-over-WiFi 角色" --- SOSERVER
    SOCLIENT -- "相同的 CNC-over-WiFi 角色" --- WSC
    SOSERVER -- "相同的 WiFi CNC 角色" --- WSC
    USB -- "单个 OTG 控制器\n（主机与设备）" --- CDC
```

> 互斥项在构建期由 `cmake/sanity_check.cmake` 强制执行。完整的兼容性矩阵请参见 `docs/features/feature_resource_matrix.md`。

---

## 核心组件

### `ESP3DSerialClient` — `main/modules/serial/`

UART 传输（默认的 CNC 链路）。运行专用的 FreeRTOS RX 任务（`esp3d_serial_rx_task`）。支持运行时波特率更改（`change_baud_rate()`）以及 RX/TX 引脚交换（`swap_rx_tx()`）。实现 10 秒 ping / 30 秒不活动超时看门狗。当没有 BT 功能处于活动状态时，在 `begin()` 时释放蓝牙控制器内存（可回收约 70 KB DRAM）。

关键文件：
- `main/modules/serial/esp3d_serial_client.h` — `ESP3DSerialClient` 类
- `main/modules/serial/esp3d_serial_client.cpp` — 实现 + FreeRTOS 任务
- `main/modules/serial/esp3d_serial_config.h` — `esp3d_serial_config_t`

### `ESP3DBTSerialClient` — `main/modules/bt_serial/`

蓝牙 Classic SPP 传输。管理 Bluedroid 协议栈生命周期（控制器 → Bluedroid → GAP → SPP）。支持设备扫描（`scan()`）、旧版 PIN 认证、配对信息清除以及指数退避自动重连（5 次尝试，5 秒 → 80 秒）。在 `begin()` 时释放 BLE 内存。

关键文件：
- `main/modules/bt_serial/esp3d_bt_serial_client.h` — `ESP3DBTSerialClient` 类
- `main/modules/bt_serial/esp3d_bt_serial_client.cpp` — GAP/SPP 回调 + 生命周期
- `main/modules/bt_serial/esp3d_bt_device.h` — `BTDevice`（扫描结果）
- `main/modules/bt_serial/esp3d_bt_serial_config.h` — `esp3d_bt_serial_config_t`

### `ESP3DBTBleClient` — `main/modules/bt_ble/`

BLE GATT Client 传输，面向 UART-over-BLE 服务 UUID `0xFFF0`（BTT 模块协议）。协商 MTU（默认 247 字节），发现服务/特征句柄，通过 CCCD 启用通知，并按 MTU−3 对 TX 帧进行分片。实现支持 MITM 保护和 passkey 的 Secure Connections 配对。

关键文件：
- `main/modules/bt_ble/esp3d_bt_ble_client.h` — `ESP3DBTBleClient` 类
- `main/modules/bt_ble/esp3d_bt_ble_client.cpp` — GAP/GATTC 回调 + 生命周期
- `main/modules/bt_ble/esp3d_bt_ble_config.h` — `esp3d_bt_ble_config_t`

### `ESP3DUsbSerialClient` — `main/modules/usb_serial/` + `hardware/drivers_usb_otg/usb_serial/`

两层 USB 串口传输。硬件驱动层（`hardware/drivers_usb_otg/usb_serial/`）以主机模式管理 ESP32-S3 USB OTG PHY，安装 CDC-ACM 主机驱动，并注册六种 VCP 芯片组驱动（FT23x、CP210x、CH34x 内置；PL2303、CH9102、STM32 自定义）。应用层（`main/modules/usb_serial/`）负责连接轮询、RX 缓冲以及 GCode 流水线集成。

关键文件：
- `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` — PHY 初始化、任务、VCP 注册
- `main/modules/usb_serial/esp3d_usb_serial_client.h` — `ESP3DUsbSerialClient` 类
- `main/modules/usb_serial/esp3d_usb_serial_client.cpp` — 连接任务 + 回调

### `ESP3DUsbCdcDeviceClient` — `main/modules/usb_cdc_device/` + `hardware/drivers_usb_device/usb_cdc_device/` (a14)

TinyUSB 双 CDC 驱动中 CDC #0 上的客户端（CDC #1 承载日志，参见 [logging_backends.md](logging_backends.md)）。此处开发板是 USB **设备**；而在 USB Serial 中它是主机。根据所选输出客户端的不同，有两种角色：

| 角色 | 何时 | 行为 |
|---|---|---|
| 命令通道（默认） | 输出客户端不是 `usb_cdc_device` | PC 终端发送 ESP3D 命令和 G 代码，在其保持端口打开（DTR）期间获得直接应答以及 `all_clients` 广播的监控副本。与 telnet `socket_server` 客户端模型相同。通过 `[ESP935]` 启用（ENABLE / DISABLE 于下次启动生效，CLOSE 直到启动或 ENABLE） |
| CNC 链路 | `[ESP950]USB-CDC`（输出客户端 `usb_cdc_device`） | USB 主机是机器侧；与 `usb_serial` 客户端契约相同：每次连接一次初始化命令（`$I…`）、ping / 不活动周期、连接状态、每条 G 代码行都入队（无观察者丢弃）。由 `ESP3DXStream` 启动，无论 `[ESP935]` 如何设置。主机必须置位 DTR |

- `isConnected()`：已枚举、未挂起且 DTR 已置位；`canSendData()` = 已启动且已连接。
- 自有 FreeRTOS 任务（`readData()`：会话跟踪，最多等待 10 ms 获取数据）；静态行组装缓冲区（`ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`，在 1.47" 开发板上为 512），RX 路径中无内存分配；驱动溢出会上报。
- 认证（当串口认证未被禁用时）：通过 `esp3dCommands.checkCommandChannelLine()` 逐行处理 `pwd=`；`[ESP500]LOGOUT` 对应 `logout()`。
- 构建规则（`cmake/sanity_check.cmake`）：仅支持 ESP32-S2 / S3；开发板必须显式启用（`BOARD_USB_CDC_DEVICE_SUPPORTED`，USB 连接器位于原生 GPIO19/20 且这些引脚空闲）；与 `USB_SERIAL_SERVICE` 互斥（主机和设备共用一个 OTG 控制器）。目前只有两款 1.47" 开发板显式启用（`sdkconfig.usb_cdc_device`）。

完整说明：[usb_cdc_device.md](usb_cdc_device.md)。驱动：另见 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) 中的 "Native USB Device"。

### `ESP3DSocketClient` — `main/modules/socket_client/`

WiFi TCP 客户端传输（Telnet 风格）。实现了一个自愈式 RX 任务，无需外部编排即可执行非阻塞的 `connect()` / `recv()` / `send()` 循环。可防止过早调用 `getaddrinfo()`（对纯 IP 地址走快速的 `inet_aton()` 路径）。在 WiFi TX 拥塞时应用 5 秒的 EAGAIN 重试预算，并设有 30 秒的不活动超时。

关键文件：
- `main/modules/socket_client/esp3d_socket_client.h` — `ESP3DSocketClient` 类
- `main/modules/socket_client/esp3d_socket_client.cpp` — RX 任务 + 状态机

### `ESP3DSocketServer` — `main/modules/socket_server/`

WiFi TCP 服务端传输。最多接受两个同时接入的 telnet 风格客户端。按会话执行可选的身份验证（`ESP3D_AUTHENTICATION_FEATURE`）。在已连接的客户端之间路由单播回复（按 socket fd）和广播消息。

关键文件：
- `main/modules/socket_server/esp3d_socket_server.h` — `ESP3DSocketServer` + `ESP3DSocketInfos`
- `main/modules/socket_server/esp3d_socket_server.cpp` — accept 循环 + RX/TX 分发

### `ESP3DWebsocketClient` — `main/modules/websocket_client/`

WiFi WebSocket（WS/WSS）客户端传输。基于随仓库内置的 `components/esp_websocket_client/`（RFC 6455）构建。支持用于 FluidNC 兼容性的 `webui-v3` 二进制子协议。使用 FreeRTOS 分块队列（`WsChunk`，每槽 128 字节，深度 24）将 IDF 事件回调上下文与 RX 任务解耦。

关键文件：
- `main/modules/websocket_client/esp3d_websocket_client.h` — `ESP3DWebsocketClient` 类
- `main/modules/websocket_client/esp3d_websocket_client.cpp` — 事件处理器 + RX 任务
- `components/esp_websocket_client/esp_websocket_client.c` — 内置的 WS 传输实现

### `ESP3DRenderingClient` — `main/modules/rendering/`

进程内部的接收端。从 `esp3dCommands` 接收消息，并通过一个以 10 ms 间隔轮询的 FreeRTOS 任务，将消息直接投递给 `esp3dGcodeHandler.processCommand()`。没有外部端点——用于在手持控制器本机上路由本地分发的 GCode 命令。

关键文件：
- `main/modules/rendering/esp3d_rendering_client.h` — `ESP3DRenderingClient` 类
- `main/modules/rendering/esp3d_rendering_client.cpp` — FreeRTOS 任务 + 分发

---

## 参考资料

### 架构文档

- `docs/architecture/connection_management.md` — 共享的初始化序列、`"U"/"T"/"C"/"?"/"A"` 状态码以及跨传输的连接模型
- `docs/architecture/gcode_host_architecture.md` — GCode 主机集成，以及所有传输共用的初始化命令序列
- `docs/architecture/gcode_host_streaming_flow.md` — 与各传输的 TX 相关的流控与在途数据上限机制

### 功能与资源约束

- `docs/features/feature_resource_matrix.md` — 完整的传输兼容性矩阵、WiFi/CNC SKU 模型、资源票据核算
- `docs/guides/esp32_memory_constraints.md` — 堆碎片、WiFi 与 BT 的 RAM 预算、分配规则

### 关键源文件

| 文件 | 作用 |
|---|---|
| `main/core/includes/esp3d_client.h` | `ESP3DClient` 基类——双端队列、消息生命周期 |
| `main/core/includes/esp3d_commands.h` | `ESP3DCommands`——将收到的消息路由到处理器 |
| `main/core/includes/esp3d_settings.h` | `ESP3DSettings`——在 `begin()` 时读取 NVS |
| `main/modules/values/esp3d_values.h` | `ESP3DValues`——`connection_status` / `server_status` 可观察值 |
| `cmake/sanity_check.cmake` | 构建期的互斥约束检查 |

## 相关模块

- [rendering](rendering.md)
- [usb_cdc_device](usb_cdc_device.md)


## 设计文档（仓库）

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
