---
title: "tools_communication_clients"
---

# tools_communication_clients

## 简介

`tools_communication_clients` 模块提供 **PC 端开发者工具**，用于测试、调试和验证 Pibot CNC Pendant 固件的通信传输层。每个工具都对应固件的一条传输通道，使开发者能够复现手持控制器所使用的确切协议序列 —— 而无需第二台实体手持控制器或 CNC 机器。

这些工具位于 `tools/` 目录树中，是可在任何台式机/笔记本电脑上运行的**独立 Python 脚本**。它们不会被编译进固件；而是根据工具不同，通过 USB、蓝牙、Telnet（TCP）或 WebSocket 与手持控制器或 CNC 控制器交互。

> **相关固件模块：** [Communication_Transports](Communication_Transports.md) —— 这些工具所测试的嵌入式实现。

---

## 架构概述

```mermaid
graph TB
    subgraph PC ["开发者工作站（Python 工具）"]
        direction TB
        SB["serial_bridge.py\nSerialBridge\n(bidirectional relay)"]
        BLE["fluidnc_ble.py\nFluidNcBle\n(BLE GATT client)"]
        BTS["fluidnc_bt.py\nFluidNcBt\n(BT SPP client)"]
        GBT["grblhal_bt.py\nGrblHalBt\n(BT SPP client)"]
        SER["fluidnc_serial.py\nFluidNcSerial\n(UART client)"]
        TEL["grblhal_telnet.py\nGrblHalTelnet\n(TCP/Telnet client)"]
        WST["ws_transfer_test.py\nWebSocket V1\n(file transfer tester)"]
    end

    subgraph FW ["手柄固件（ESP32）"]
        direction TB
        ESER["ESP3DSerialClient\nserial/"]
        EBLE["ESP3DBTBleClient\nbt_ble/"]
        EBTS["ESP3DBTSerialClient\nbt_serial/"]
        ESCK["ESP3DSocketClient\nsocket_client/"]
        EWSC["ESP3DWebsocketClient\nwebsocket_client/"]
    end

    subgraph CNC ["CNC 控制器"]
        FNC["FluidNC / grblHAL"]
    end

    SB  <-->|"UART（两个端口）"| ESER
    SER <-->|"UART"| ESER
    BLE <-->|"BLE GATT FFF0"| EBLE
    BTS <-->|"BT SPP COM 端口"| EBTS
    GBT <-->|"BT SPP COM 端口"| EBTS
    TEL <-->|"TCP :23"| ESCK
    WST <-->|"WebSocket /wsdata\nesp3d-v1"| EWSC

    ESER <-->|"GCode"| FNC
    EBLE <-->|"GCode"| FNC
    EBTS <-->|"GCode"| FNC
    ESCK <-->|"GCode"| FNC
    EWSC <-->|"GCode / 文件"| FNC
```

每个工具都连接到**一种传输方式**，并使用与固件相同的协议帧格式，因此适用于：

- 在代码变更后验证某种传输方式
- 手动重放手持控制器的启动/初始化序列
- 捕获原始数据流量以便调试
- 测试二进制文件传输（WebSocket V1 协议）

---

## 子模块

> **生成的子模块文档文件：**
> - [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md) — Serial Bridge
> - [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md) — 蓝牙客户端（BLE + BT SPP）
> - [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md) — WebSocket V1 传输测试

### 1. 串口桥接 — `tools/bridge/serial_bridge.py`

> **详细参考：** [tools_communication_clients_serial_bridge.md](tools_communication_clients_serial_bridge.md)

一个双向串口中继，可同时连接**两个**串口（USB/UART）端口，并在两者之间双向转发数据。主要用途：在手持控制器与 CNC 控制器之间插入一台 PC，从而在不修改固件的情况下观察或注入数据流量。

| 类 | 职责 |
|---|---|
| `SerialBridge` | 打开两个 `pyserial` 端口，启动三个线程（Port1→Port2、Port2→Port1、键盘），逐行处理 G-code 命令 |

主要功能：
- 彩色控制台输出（绿色 = Port1→Port2，蓝色 = Port2→Port1，黄色 = 键盘注入）
- 交互式键盘输入，带端口切换快捷键（`Ctrl+A`/`B`/`S`，或输入 `1`/`2`）
- 内置 G-code 快捷命令（`status`、`home`、`unlock`、`reset`）
- 跨平台（Windows `msvcrt`，Unix `select`）

**快速开始：**
```bash
pip install pyserial
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
python tools/bridge/serial_bridge.py --list          # enumerate available ports
```

---

### 2. 蓝牙客户端 — `tools/bt_client/`

> **详细参考：** [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)

三个 Tkinter GUI 终端，涵盖固件支持的所有蓝牙传输方式：

| 脚本 | 类 | 协议 | 目标固件 |
|---|---|---|---|
| `fluidnc_ble.py` | `FluidNcBle` | BLE GATT（服务 `0xFFF0`） | `ESP3DBTBleClient` — FluidNC |
| `fluidnc_bt.py` | `FluidNcBt` | BT Classic SPP（COM 端口） | `ESP3DBTSerialClient` — FluidNC |
| `grblhal_bt.py` | `GrblHalBt` | BT Classic SPP（COM 端口） | `ESP3DBTSerialClient` — grblHAL |

三者共用相同的界面模式：连接栏、滚动日志（按颜色区分 RX/TX/INFO/ERR）、实时单字节命令按钮、手动命令输入框，以及原始十六进制发送器。

BLE 客户端（`FluidNcBle`）另外提供：
- 通过 `bleak` 实现的异步 BLE 扫描，支持 RSSI 排序和服务 UUID 过滤
- 对未命名设备进行 GATT Device Name 查询
- 感知 MTU 的分块写入（BLE 默认 20 字节）
- 按顺序重放初始化流程，与手持控制器的启动行为保持一致

**快速开始：**
```bash
pip install pyserial bleak
python tools/bt_client/fluidnc_ble.py        # BLE
python tools/bt_client/fluidnc_bt.py COM5    # BT SPP — FluidNC
python tools/bt_client/grblhal_bt.py COM5    # BT SPP — grblHAL
```

---

### 3. 串口客户端 — `tools/serial_client/fluidnc_serial.py`

一个基于 Tkinter 的图形界面终端，用于通过 USB/UART 端口观察并重放手持控制器的 FluidNC 串口连接。手持控制器的 UART0（`GPIO1/GPIO3`）与刷写固件所用的端口相同，在主机上显示为标准的 COM 设备。

| 类 | 关键方法 |
|---|---|
| `FluidNcSerial` | `_connect()`、`_recv_loop()`、`_send_raw()`、`_send_text_direct()`、`_send_full_sequence()` |

其界面结构与蓝牙串口客户端完全相同。它面向固件中的 `ESP3DSerialClient`。

**重放的初始化序列**（与手持控制器启动时一致）：

| 按钮 | 发送的命令 |
|---|---|
| `$I（识别）` | `$I\n` |
| `$Report/Interval=100` | `$Report/Interval=100\n` |
| `$planner_blocks` | `$planner_blocks\n` |
| `$10=3（完整报告）` | `$10=3\n` |

**实时单字节命令：** `?`、`!`、`~`、`0x18`（复位）、`0x85`（点动取消）

**快速开始：**
```bash
pip install pyserial
python tools/serial_client/fluidnc_serial.py /dev/ttyUSB0 115200
```

---

### 4. Telnet 客户端 — `tools/telnet_client/grblhal_telnet.py`

一个基于 Tkinter 图形界面的终端，通过原始 TCP 套接字连接到 grblHAL 控制器（默认端口 23 —— telnet）。它验证了固件在启用 `SOCKET_CLIENT_SERVICE` 时所使用的同一条 TCP 路径（`ESP3DSocketClient`）。

| 类 | 关键方法 |
|---|---|
| `GrblHalTelnet` | `_connect()`、`_recv_loop()`、`_send_raw()`、`_send_text()`、`_send_hex()` |

**公开的 grblHAL 专用实时字节：**

| 按钮 | 字节 |
|---|---|
| 全部状态报告 | `0x87` |
| MPG 切换 | `0x8B` |
| AR 切换 | `0x8C` |
| 软复位 | `0x18` |
| 进给保持 / 循环启动 / 点动取消 | `!` / `~` / `0x85` |

**快速开始：**
```bash
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23
python tools/telnet_client/grblhal_telnet.py 192.168.1.100 23 admin   # ESP3D-X with authentication
```

**ESP3D-X telnet 服务器（a14）：** 启用身份验证后，每个连接都以访客身份开始。填写 **Password**（用户或管理员，或作为第三个参数给出），即可在连接后立即发送 `[ESP500] pwd=<password>`（日志中显示为 `pwd=***`），或使用 **Login** 按钮；**Logout** 会发送 `[ESP500]LOGOUT`（连接保持打开，回到访客身份）。

---

### 5. WebSocket 传输测试 — `tools/websocket/ws_transfer_test.py`

> **详细参考：** [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)

一个命令行工具，在 `/wsdata` 端点（子协议 `esp3d-v1`）上实现了完整的 **ESP3D WebSocket Protocol V1** 二进制文件传输层。它用于测试 `ESP3DWebsocketClient` 和 `ESP3DWsDataService`。

| 操作 | CLI 子命令 | 说明 |
|---|---|---|
| 探测二进制支持 | `status` | 发送 `SR`，等待 `RS` —— 确认 V1 能力 |
| 列出文件 | `list <path>` | 发送 `[ESP720]`/`[ESP740]` 命令，接收 JSON 或文本 |
| 上传 | `upload <local> <remote_dir>` | `SU → US → UP/PU × N → EU → UE` |
| 下载 | `download <remote_dir> <name>` | `SD → DS → DP/PD × N → ED → DE` |
| 往返测试 | `roundtrip <local> <remote_dir>` | 上传 + 下载 + MD5 比较 |

**快速开始：**
```bash
pip install websockets
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python tools/websocket/ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.nc /fs
```

---

## 工具对比矩阵

| 工具 | 传输方式 | 图形界面 | 目标固件 | 固件配置标志 |
|---|---|---|---|---|
| `serial_bridge.py` | UART（两个端口） | CLI | `ESP3DSerialClient` | 始终可用 |
| `fluidnc_serial.py` | UART（单个端口） | Tkinter | `ESP3DSerialClient` | 始终可用 |
| `fluidnc_ble.py` | BLE GATT `0xFFF0` | Tkinter | `ESP3DBTBleClient` | `BT_BLE_SERVICE` |
| `fluidnc_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_bt.py` | BT Classic SPP | Tkinter | `ESP3DBTSerialClient` | `BT_SERIAL_SERVICE` |
| `grblhal_telnet.py` | TCP（Telnet） | Tkinter | `ESP3DSocketClient` | `SOCKET_CLIENT_SERVICE` |
| `ws_transfer_test.py` | WebSocket `/wsdata` | CLI | `ESP3DWebsocketClient` + `ESP3DWsDataService` | `WS_CLIENT_SERVICE` |

> ⚠️ **互斥：** 固件的 `cmake/sanity_check.cmake` 禁止同时启用 `SOCKET_CLIENT_SERVICE` 和 WebUI/SSDP 服务。在没有 PSRAM 的开发板上，蓝牙（BLE/SPP）与 WiFi 也是互斥的。选择传输方式之前，请参阅 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 协议时序

### 固件启动初始化（串口 / 蓝牙客户端）

所有串口和蓝牙客户端都提供一个 “Full sequence” 按钮，用于重放手持控制器的启动 G-code 握手流程：

```mermaid
sequenceDiagram
    participant PC as 调试客户端（PC）
    participant FW as 手持终端固件
    participant CNC as CNC 控制器

    FW->>CNC: $I
    CNC-->>FW: 固件信息字符串
    FW->>CNC: $Report/Interval=100
    FW->>CNC: $planner_blocks
    FW->>CNC: $10=3

    Note over PC,FW: 调试客户端会重放这相同的序列
    PC->>FW: $I\n
    FW->>CNC: （已转发）
    CNC-->>FW: 信息
    FW-->>PC: RX: 信息行
```

### WebSocket V1 二进制探测（SR/RS）

```mermaid
sequenceDiagram
    participant PC as ws_transfer_test.py
    participant ESP as ESP WebSocket Server

    PC->>ESP: WebSocket 连接 /wsdata（esp3d-v1）
    ESP-->>PC: TEXT 欢迎帧
    PC->>ESP: BINARY 帧 [SR][len=0]
    alt 支持二进制
        ESP-->>PC: BINARY 帧 [RS][len>=1][status_byte ...]
        Note right of PC: binary_capable = True
    else 不支持二进制 / 超时
        Note right of PC: binary_capable = False
    end
```

---

## 依赖

| 工具 | Python 包 |
|---|---|
| `serial_bridge.py` | `pyserial` |
| `fluidnc_serial.py` | `pyserial` |
| `fluidnc_bt.py` | `pyserial` |
| `grblhal_bt.py` | `pyserial` |
| `fluidnc_ble.py` | `bleak` |
| `grblhal_telnet.py` | 仅标准库（`socket`、`threading`、`tkinter`） |
| `ws_transfer_test.py` | `websockets` |

所有工具都需要 **Python 3.9+**，并且跨平台（Windows / Linux / macOS）。

---

## 目录结构

```
tools/
├── bridge/
│   └── serial_bridge.py          # Bidirectional serial relay
├── bt_client/
│   ├── fluidnc_ble.py            # BLE GATT debug terminal
│   ├── fluidnc_bt.py             # BT Serial debug terminal (FluidNC)
│   └── grblhal_bt.py             # BT Serial debug terminal (grblHAL)
├── serial_client/
│   └── fluidnc_serial.py         # UART debug terminal (FluidNC)
├── telnet_client/
│   └── grblhal_telnet.py         # TCP/Telnet debug terminal (grblHAL)
└── websocket/
    └── ws_transfer_test.py       # WebSocket V1 file transfer tester
```

## 另见

- [Communication_Transports](Communication_Transports.md) —— 这些工具所调用的固件实现
- [Network_&_Web_Services](Network_and_Web_Services.md) —— WebSocket 服务器、HTTP 与 mDNS 服务
- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) —— `tools/` 目录通用指南（来自 `docs/guides/tools.md`）
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) —— WebSocket V1 二进制协议参考
- [tools_build_scripts](tools_build_scripts.md) —— 构建自动化脚本（同级模块）
