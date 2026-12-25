---
title: "Serial Bridge 工具"
---

# Serial Bridge 工具

**Serial Bridge** 是一个运行在 PC 端的开发与调试工具，它在两个串口/USB 端口之间建立一条透明的双向数据通道。它的主要用途是同时连接两台 FluidNC（或兼容的 CNC 固件）设备，使工程师能够在集成测试期间观察、转发和注入 G 代码数据流，而无需部署固件改动。

它是项目中多个通信客户端工具之一；关于蓝牙对应的工具，请参阅 [tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)，关于基于 WebSocket 的测试，请参阅 [tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)。

---

## 目录

1. [模块用途](#1-模块用途)
2. [架构概述](#2-架构概述)
3. [组件参考](#3-组件参考)
4. [线程模型](#4-线程模型)
5. [数据流](#5-数据流)
6. [键盘输入与命令处理](#6-键盘输入与命令处理)
7. [配置与 CLI](#7-配置与命令行)
8. [平台注意事项](#8-平台注意事项)
9. [串口线路设置](#9-串口线路设置)
10. [用法示例](#10-用法示例)
11. [与固件的关系](#11-与固件的关系)

---

## 1. 模块用途

| 方面 | 详情 |
|---|---|
| **文件** | `tools/bridge/serial_bridge.py` |
| **语言** | Python 3 |
| **外部依赖** | `pyserial` |
| **主要用途** | 在开发者 PC 上，于两个连接 CNC 的串口之间进行双向转发 |
| **次要用途** | 无需单独的终端模拟器，即可向运行中的设备手动注入 G 代码 |

该工具被有意设计为一个独立脚本，不依赖固件构建系统。开发者在硬件启动调试、集成测试或协议调试时直接调用它。

---

## 2. 架构概述

```mermaid
graph TB
    subgraph PC["开发者 PC"]
        subgraph Bridge["SerialBridge 进程"]
            KB["键盘输入线程"]
            T1["桥接线程\nPort1 → Port2"]
            T2["桥接线程\nPort2 → Port1"]

            Q1["queue1to2"]
            Q2["queue2to1"]
            QK1["keyboard_queue_port1"]
            QK2["keyboard_queue_port2"]

            KB -->|"target=1"| QK1
            KB -->|"target=2"| QK2
            T1 --- Q1
            T1 --- QK1
            T2 --- Q2
            T2 --- QK2
        end

        S1["ser1\n(pyserial)"]
        S2["ser2\n(pyserial)"]

        T1 -->|"读取 / 写入"| S1
        T1 -->|"写入"| S2
        T2 -->|"读取 / 写入"| S2
        T2 -->|"写入"| S1
    end

    subgraph HW1["设备 A（例如 FluidNC）"]
        UART1["USB-Serial\n(CH340 / CP210x...)"]
    end
    subgraph HW2["设备 B（例如 Pendant）"]
        UART2["USB-Serial\n(CH340 / CP210x...)"]
    end

    S1 <-->|"USB 线缆"| UART1
    S2 <-->|"USB 线缆"| UART2
```

该桥接程序在单个 Python 进程中运行三个并发线程。所有线程间协调都使用 `queue.Queue` 对象——不存在绕过队列隐式同步而访问共享可变状态的情况。

---

## 3. 组件参考

### `SerialBridge` 类

中央编排器。由 `main()` 实例化一次，并通过 `start()` 驱动。

| 成员 | 类型 | 用途 |
|---|---|---|
| `port1_name` / `port2_name` | `str` | 操作系统端口标识符（`COM3`、`/dev/ttyUSB0` 等） |
| `baudrate` | `int` | 应用于两个端口的波特率（默认 `115200`） |
| `timeout` | `float` | 单次读取的超时时间，单位为秒（默认 `0.1`） |
| `keyboard_input` | `bool` | 是否启动键盘线程 |
| `running` | `bool` | 共享停止标志；设为 `False` 可优雅地终止所有线程 |
| `ser1` / `ser2` | `serial.Serial` | 两个端口对应的 pyserial 句柄 |
| `queue1to2` / `queue2to1` | `Queue` | 在桥接线程之间传递数据 |
| `keyboard_queue_port1` / `keyboard_queue_port2` | `Queue` | 用户键入的命令，路由到相应的端口 |
| `target_port` | `int`（1 或 2） | 哪个端口接收键盘注入的命令 |
| `command_history` | `list[str]` | 累积已发送的命令，供本次会话参考 |

#### 关键方法

| 方法 | 职责 |
|---|---|
| `connect()` | 以 8N1、无流控方式打开两个串口。失败时返回 `False`。 |
| `disconnect()` | 关闭两个端口；在部分连接的状态下调用也是安全的。 |
| `bridge_data(source, dest, ..., keyboard_queue)` | 一个桥接线程的主循环；从 `source` 读取，写入 `dest`，并清空对应的键盘队列。 |
| `keyboard_input_thread()` | 读取用户输入，分派给 `process_command()`。跨平台实现。 |
| `process_command(command)` | 路由特殊关键字（`help`、`exit`、`switch`、`status`、`home`、`unlock`、`reset`），或将原始文本传给 `send_command()`。 |
| `send_command(command, target_port)` | 追加 `\n`，编码为 UTF-8 字节，并放入相应的键盘队列。 |
| `start()` | 启动线程并阻塞，直到 `running` 变为 `False`。 |

---

### `main()` 函数

入口点。使用 `argparse` 解析命令行参数，显示配置横幅，并调用 `bridge.start()`。

```mermaid
flowchart LR
    A([python serial_bridge.py]) --> B{"--list 或未提供端口？"}
    B -->|"--list"| C[list_serial_ports\n并以 0 退出]
    B -->|"无端口"| D[list_serial_ports\n并以 1 退出]
    B -->|"已提供端口"| E[打印横幅\n实例化 SerialBridge]
    E --> F[bridge.start]
    F --> G([进程退出])
```

---

### `list_serial_ports()` 辅助函数

使用 `serial.tools.list_ports.comports()` 枚举可用端口，并打印设备名称、描述、制造商和序列号。返回设备路径组成的 `list[str]`。

---

## 4. 线程模型

```mermaid
sequenceDiagram
    participant M as 主线程
    participant T1 as 线程：Port1→Port2
    participant T2 as 线程：Port2→Port1
    participant KB as 线程：keyboard

    M->>T1: start() [daemon=True]
    M->>T2: start() [daemon=True]
    M->>KB: start() [daemon=True]
    M->>M: 运行时休眠循环

    loop 运行中
        T1->>T1: 读取 ser1（in_waiting）
        T1->>T1: 逐行解析
        T1->>T1: 写入 ser2
        T1->>T1: 清空 keyboard_queue_port1 → ser1

        T2->>T2: 读取 ser2（in_waiting）
        T2->>T2: 逐行解析
        T2->>T2: 写入 ser1
        T2->>T2: 清空 keyboard_queue_port2 → ser2

        KB->>KB: 读取 stdin
        KB->>KB: process_command()
        KB-->>T1: keyboard_queue_port1.put(cmd)
        KB-->>T2: keyboard_queue_port2.put(cmd)
    end

    M->>M: KeyboardInterrupt / running=False
    M->>M: disconnect()
```

这三个线程都是守护线程。如果主线程因任何原因退出（例如未处理的异常），操作系统会自动销毁守护线程——无需显式调用 `join()`。

---

## 5. 数据流

### 端口到端口转发

```mermaid
flowchart TD
    A["ser1.read(in_waiting)"] --> B["扩展 bytearray 缓冲区"]
    B --> C{"'\\n' 在缓冲区中吗？"}
    C -->|是| D["切出完整行"]
    D --> E["ser2.write(line)"]
    E --> F["ser2.flush()"]
    F --> G["解码并打印\n[Port1→Port2]"]
    G --> C
    C -->|否| H{"缓冲区超过 100 字节？"}
    H -->|是| I["ser2.write(buffer)\n清空缓冲区"]
    H -->|否| J["休眠 1 ms\n下一次迭代"]
    I --> J
```

> **设计说明——逐行缓冲。** FluidNC 逐行响应并发送 G 代码（以 LF 结尾）。桥接器会累积字节，直到找到换行符才转发，这样可以保持日志输出连贯。100 字节溢出保护可防止设备发送不带结尾换行符的超长行时缓冲区无限增长。

### 键盘注入

```mermaid
flowchart LR
    KB["键盘线程"] -->|"put(bytes)"| KQ["keyboard_queue_portN"]
    BT["bridge_data 循环\n(source=portN)"] -->|"get_nowait()"| KQ
    BT --> W["source.write(cmd)\nsource.flush()"]
    W --> LOG["print [Keyboard→PortN]"]
```

键盘命令始终写入拥有该键盘队列的线程的**源**端口，从而保持方向性明确无歧义。

---

## 6. 键盘输入与命令处理

### 端口选择模型

```mermaid
stateDiagram-v2
    [*] --> Port1 : 默认目标
    Port1 --> Port2 : 输入 '2' / 端口2 / Ctrl+B / Ctrl+S / 切换
    Port2 --> Port1 : 输入 '1' / 端口1 / Ctrl+A / Ctrl+S / 切换
```

### 内置命令分发

| 输入 | 发送到设备 | 说明 |
|---|---|---|
| `status` | `?` + `\n` | FluidNC/grbl 实时状态请求 |
| `home` | `$H` + `\n` | 回零循环 |
| `unlock` | `$X` + `\n` | 报警解锁 |
| `reset` | `0x18` (Ctrl+X) | 软复位 — 不追加换行符 |
| `switch` / `1` / `2` | — | 仅更改 `target_port` |
| `help` | — | 将命令参考打印到 stdout |
| `exit` | — | 设置 `running = False` |
| *（其他任意输入）* | 原始文本 + `\n` | 作为 G-code 命令转发 |

### 跨平台键盘处理

```mermaid
flowchart TD
    A{平台？}
    A -->|win32| B["msvcrt.kbhit()\nmsvcrt.getch()"]
    A -->|Unix/Mac| C["select.select(stdin)\nstdin.readline()"]
    B --> D["逐字符读取\n按行累积\nCtrl+A / Ctrl+B / Ctrl+S 快捷键"]
    C --> E["逐行读取\n完整 readline（100 毫秒 select 超时）"]
    D --> F[process_command]
    E --> F
```

Windows 路径通过手动累积字符来支持 Ctrl 键检测和退格处理。Unix 路径则使用带 100 毫秒超时的 `select`，采用更简单的 readline 方式。因此，在 Unix 上所有端口切换都必须通过文本命令（`1`、`2`、`switch`）完成，而不能使用 Ctrl 快捷键。

---

## 7. 配置与命令行

### 参数

| 参数 | 默认值 | 描述 |
|---|---|---|
| `port1` | *（必需）* | 第一个串口路径 |
| `port2` | *（必需）* | 第二个串口路径 |
| `-b` / `--baudrate` | `115200` | 波特率（必须与设备固件设置一致） |
| `-t` / `--timeout` | `0.1` | 读取超时时间（秒） |
| `--no-keyboard` | `False` | 禁用键盘输入线程；纯中继模式 |
| `--list` | `False` | 枚举可用端口并退出 |

### 依赖

```bash
pip install pyserial
```

除 Python 标准库之外没有其他运行时依赖。

---

## 8. 平台注意事项

| 特性 | Windows | Linux / macOS |
|---|---|---|
| 键盘字符捕获 | `msvcrt.kbhit()` + `msvcrt.getch()` | `select.select([sys.stdin], ...)` + `readline()` |
| Ctrl+按键快捷键 | `Ctrl+A`（Port1）、`Ctrl+B`（Port2）、`Ctrl+S`（切换） | 不支持；请使用 `1`、`2`、`switch` 文本命令 |
| 端口路径格式 | `COM3`、`COM10`、…… | `/dev/ttyUSB0`、`/dev/ttyACM0`、…… |
| 终端原始模式 | 不需要 | 不需要 |

---

## 9. 串口线路设置

两个端口都以相同的固定设置打开，与 FluidNC / ESP32 UART 的默认设置一致：

| 参数 | 值 |
|---|---|
| 数据位 | 8 位 |
| 校验位 | 无 |
| 停止位 | 1 |
| XON/XOFF 流控 | 禁用 |
| RTS/CTS 流控 | 禁用 |
| DTR/DSR 流控 | 禁用 |

这些设置与 `main/modules/serial/esp3d_serial_config.h` 中配置的固件端串口传输一致。波特率是唯一可能需要通过 `-b` 调整的字段，以匹配非默认的固件配置。

---

## 10. 用法示例

### 列出可用端口

```bash
python tools/bridge/serial_bridge.py --list
```

### 基本桥接（Linux）

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1
```

### 基本桥接（Windows）

```bash
python tools/bridge/serial_bridge.py COM3 COM4
```

### 自定义波特率

```bash
python tools/bridge/serial_bridge.py /dev/ttyUSB0 /dev/ttyUSB1 -b 250000
```

### 静默桥接 —— 无键盘，适合脚本化管道

```bash
python tools/bridge/serial_bridge.py COM3 COM4 --no-keyboard
```

### 交互式会话 —— 典型工作流程

```
╔════════════════════════════════════════════╗
║   FluidNC Serial Bridge - Bidirectional    ║
╚════════════════════════════════════════════╝

✓ Connected to /dev/ttyUSB0
✓ Connected to /dev/ttyUSB1
Bridge active!

G-code [Port1]> status          <- sends '?' to Port1
[Port1→Port2] <Idle|MPos:0.000,0.000,0.000|FS:0,0>

G-code [Port1]> 2               <- switch target to Port2
   -> Switched to Port2 (/dev/ttyUSB1)

G-code [Port2]> $I              <- send info request to Port2
[Port2→Port1] [VER:3.7.8 FluidNC]

G-code [Port2]> exit
✓ Serial bridge closed.
```

---

## 11. 与固件的关系

串口桥完全在 PC 端运行——它对 ESP-IDF 固件没有构建期依赖。它在开发工作流中的角色是：

```mermaid
graph LR
    subgraph Firmware["ESP32 固件（设备）"]
        SC["ESP3DSerialClient\nmain/modules/serial/\nesp3d_serial_client.cpp"]
    end

    subgraph PC["开发者 PC"]
        SB["serial_bridge.py\n（本模块）"]
        SIM["fw_simulator.py\n（tools_firmware_simulator）"]
        BT["fluidnc_bt.py / fluidnc_ble.py\n（tools_communication_clients_bt_clients）"]
    end

    SC <-->|"USB / UART"| SB
    SB <-->|"回环 / 第二个端口"| SIM
    SC <-->|"Bluetooth SPP/BLE"| BT
```

- **`ESP3DSerialClient`**（`main/modules/serial/esp3d_serial_client.cpp`）——嵌入式对应端，负责持有 ESP32 上的 UART，并在其独立的 FreeRTOS 任务中运行 `esp3d_serial_rx_task`。串口桥通过 USB 连接到该设备。
- **`fw_simulator.py`**（[tools_firmware_simulator.md](tools_firmware_simulator.md)）——可以用作串口桥的第二个端点，替代物理设备，从而能够使用模拟的 FluidNC、grbl 或其他固件响应进行完全虚拟化的集成测试。
- **BT 客户端**（[tools_communication_clients_bt_clients.md](tools_communication_clients_bt_clients.md)）——当通过蓝牙 SPP（`fluidnc_bt.py`、`grblhal_bt.py`）或 BLE（`fluidnc_ble.py`）而非 UART 进行测试时使用的替代传输客户端。
- **WebSocket 测试**（[tools_communication_clients_websocket.md](tools_communication_clients_websocket.md)）——当 CNC 传输走 WiFi TCP/WebSocket 而非串口时使用。

> **传输互斥提醒：** 在默认固件构建中，串口（UART）是 CNC 传输方式，WiFi 则为 WebUI/远程界面提供服务。`SOCKET_CLIENT_SERVICE` 与串口在构建层面互斥，由 `cmake/sanity_check.cmake` 强制执行。有关完整的连接模型，请参阅 `docs/architecture/connection_management.md`。
