---
title: "蓝牙调试客户端工具（`tools/bt_client/`）"
---

# 蓝牙调试客户端工具（`tools/bt_client/`）

## 简介

`tools_communication_clients_bt_clients` 模块提供了三个轻量级的**开发者端桌面 GUI 工具**，可直接在主机 PC 上测试和调试手持控制器的蓝牙通信传输层。每个工具对应一种特定的 CNC 固件 × 传输技术组合，使开发者能够模拟手持控制器连接、查看原始数据流，并重放固件特定的初始化序列——无需刷写或重新构建手持控制器固件。

| 工具文件 | 传输方式 | 目标固件 | 依赖项 |
|---|---|---|---|
| `fluidnc_ble.py` | BLE (GATT) | FluidNC | `bleak` |
| `fluidnc_bt.py` | BT Classic SPP | FluidNC | `pyserial` |
| `grblhal_bt.py` | BT Classic SPP | grblHAL | `pyserial` |

这三个工具采用共同的设计模式：主线程上的 **Tkinter GUI**、一个**后台接收线程**（BLE 则使用专用的 asyncio 事件循环线程），以及按颜色区分的终端日志。

> **适用范围** —— 这些仅是主机端的开发辅助工具。它们不会在 ESP32 上运行。关于设备端的传输层实现，请参阅 [`tools_communication_clients.md`](tools_communication_clients.md) 以及 [`Communication_Transports.md`](Communication_Transports.md) 中记录的固件模块。

---

## 架构概述

```mermaid
graph TD
    subgraph "主机 PC - tools/bt_client/"
        BLE["fluidnc_ble.py\nFluidNcBle"]
        BTF["fluidnc_bt.py\nFluidNcBt"]
        BTG["grblhal_bt.py\nGrblHalBt"]
    end

    subgraph "传输库"
        BLEAK["bleak\nBLE GATT 客户端"]
        PYSERIAL_F["pyserial\n串口"]
        PYSERIAL_G["pyserial\n串口"]
    end

    subgraph "无线 / 操作系统"
        BT_RADIO["蓝牙无线电\n（BLE 广播 + GATT）"]
        COM_PORT["操作系统 COM 端口\n（BT Classic SPP 配对）"]
    end

    subgraph "手柄固件 - ESP32"
        BLE_FW["esp3d_bt_ble_client\nBLE GATT 服务器\n服务 0xFFF0"]
        SPP_FW["esp3d_bt_serial_client\nSPP 服务器"]
    end

    BLE   --> BLEAK      --> BT_RADIO --> BLE_FW
    BTF   --> PYSERIAL_F --> COM_PORT  --> SPP_FW
    BTG   --> PYSERIAL_G --> COM_PORT  --> SPP_FW
```

### 三种工具共同遵循的设计原则

- **单窗口 Tkinter 图形界面** —— 无需外部 UI 框架；只要安装了 Python 3 即可运行。
- **非阻塞 I/O** —— 接收工作在守护线程（SPP 工具）或专用的 asyncio 事件循环线程（BLE 工具）中运行；Tkinter 主线程永不被阻塞。
- **颜色区分的日志** —— 发送（TX）为青色，接收（RX）为绿色，手持控制器内部日志行（以 `[` 开头）为暗灰色，提示信息为黄色，错误为红色。
- **带时间戳的条目** —— 每条日志行都以 `HH:MM:SS` 作为前缀。
- **CLI 预置参数** —— 所有工具都接受可选的位置参数来预填连接字段，从而可以直接以已知配置启动。
- **友好的依赖检查** —— 缺失的 Python 包会在导入时被捕获，并在退出前以原生对话框显示；不会向用户展示难以理解的堆栈跟踪信息。

---

## 模块组成

### 1. `FluidNcBle` —— FluidNC 的 BLE GATT 客户端（`fluidnc_ble.py`）

#### 用途
连接手持控制器的 BLE 传输层（`ESP3DBTBleClient`），并通过 BLE 完整演练 FluidNC 的启动流程。适用于从 PC 端验证 GATT 通知的送达、无响应写入的分块处理以及服务发现。

#### BLE 服务与特征映射

```mermaid
graph LR
    subgraph GATT 服务 0xFFF0
        RX["RX 特征 0xFFF1\n通知 - CNC 到 PC"]
        TX["TX 特征 0xFFF2\n写入 - PC 到 CNC"]
    end
    PC["主机 PC\nFluidNcBle"] -- "write_gatt_char\n无响应，20 字节分块" --> TX
    RX -- "BLE 通知回调\n_on_notify" --> PC
```

| UUID | 方向 | GATT 属性 | 描述 |
|---|---|---|---|
| `0000fff0-0000-1000-8000-00805f9b34fb` | — | Primary Service | FluidNC BLE 服务 |
| `0000fff1-0000-1000-8000-00805f9b34fb` | CNC → PC | Notify | RX —— 手持控制器发送 CNC 响应 |
| `0000fff2-0000-1000-8000-00805f9b34fb` | PC → CNC | Write (no-resp) | TX —— 主机发送 G 代码 / 命令 |
| `00002a00-0000-1000-8000-00805f9b34fb` | 仅扫描 | Read | 通用访问 / 设备名称（扫描期间的名称解析） |

#### 线程模型

```mermaid
sequenceDiagram
    participant UI as Tkinter 主线程
    participant BLE as BLE asyncio 循环线程
    participant Radio as BLE 无线电 / 手持终端

    UI->>BLE: 通过 run_coroutine_threadsafe 调用 _schedule(coro)
    BLE->>Radio: BleakClient.connect()
    Radio-->>BLE: 已连接
    BLE->>Radio: start_notify(RX_CHAR_UUID, _on_notify)
    BLE->>UI: root.after(0, _on_connected, addr)

    Radio-->>BLE: 通知（CNC 数据）
    BLE->>UI: root.after(0, _log, "RX: ...", tag)

    UI->>BLE: _schedule(_do_write(data))
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 0-20 bytes)
    BLE->>Radio: write_gatt_char(TX_CHAR_UUID, chunk 20-40 bytes)
```

- BLE asyncio 循环常驻运行于守护线程（`_ble_thread`）中，在构造时启动一次。
- 所有 BLE 协程都从 UI 线程通过 `_schedule()` → `asyncio.run_coroutine_threadsafe` 提交。
- 来自 BLE 线程的所有 UI 更新都使用 `root.after(0, …)` 安全地回到 Tkinter 线程。

#### MTU 感知的写入分块
BLE 无响应写入受协商后的 ATT MTU 限制。`FluidNcBle` 采用保守的 **20 字节默认值**（BLE 规范保证的最小负载），并拆分每一次写入：

```python
mtu = 20  # safe BLE default
for i in range(0, len(data), mtu):
    chunk = data[i: i + mtu]
    await self._client.write_gatt_char(TX_CHAR_UUID, chunk, response=False)
```

#### BLE 扫描流程

```mermaid
flowchart TD
    A[用户点击扫描] --> B["BleakScanner.discover\nreturn_adv=True - 8 秒超时"]
    B --> C{设备\n没有名称？}
    C -- 是 --> D["_query_device_name\n短暂 GATT 连接\n读取 0x2A00 - 每台设备 3 秒超时"]
    D --> E[合并已解析的名称]
    C -- 否 --> E
    E --> F["排序：\n1. 拥有服务 0xFFF0 的标记为星标\n2. RSSI 降序"]
    F --> G["填充组合框\n预选第一个星标设备"]
```

#### 关键方法

| 方法 | 说明 |
|---|---|
| `_start_scan` / `_do_scan` | 被动 + 主动 BLE 扫描、名称解析、服务过滤 |
| `_query_device_name` | 对未命名设备短暂连接并读取 GATT 设备名称（0x2A00） |
| `_toggle_connect` / `_do_connect` | 使用 `disconnected_callback` 进行连接；在 RX 特征上启动通知 |
| `_do_disconnect` | 优雅断开；清除 `_client` 引用 |
| `_on_notify` | BLE 通知处理程序；将字节累积到 `_rx_buf` 中，遇到 `\n` 时刷新 |
| `_do_write` | 异步写入，按 20 字节 MTU 分块 |
| `_send_raw` | 发送预先构建好的 `bytes`（用于实时单字节命令） |
| `_send_text_direct` | 发送指定的 UTF-8 文本命令并追加 `\n` |
| `_send_text` | 读取命令输入框内容，并以文本 + `\n` 发送 |
| `_send_full_sequence` | 在守护线程中以 300 毫秒的间隔重放 `INIT_COMMANDS` |
| `_send_hex` | 解析以空格分隔的十六进制标记并调用 `_send_raw` |

---

### 2. `FluidNcBt` — FluidNC 的蓝牙经典 SPP 客户端（`fluidnc_bt.py`）

#### 用途
通过经典蓝牙 SPP 设备配对时由操作系统创建的 COM 端口，连接到手持控制器的蓝牙串口传输层（`ESP3DBTSerialClient`）。重现手持控制器的启动序列，以验证 SPP 上完整的 FluidNC 握手过程。

#### 线程模型

```mermaid
sequenceDiagram
    participant UI as Tkinter 主线程
    participant RX as recv_thread 守护线程
    participant Port as serial.Serial

    UI->>Port: serial.Serial(port, baud, timeout=1)
    UI->>RX: threading.Thread(_recv_loop).start()

    loop 接收循环
        RX->>Port: ser.read(256) 阻塞，1 秒超时
        Port-->>RX: 来自手持盒的字节
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    UI->>Port: ser.write(data) - UI 线程，小的非阻塞写入
```

- `_recv_loop` 在守护线程中运行；每次最多读取 256 字节，按 `\n` 进行行缓冲，并通过 `root.after` 分派到界面。
- 所有写入都在界面线程上同步执行。串口写入量很小（单条命令行），不会让用户明显感觉到界面被阻塞。

#### FluidNC 初始化序列
该工具复现手持控制器在启动时发送的确切命令序列：

| 顺序 | 命令 | 用途 |
|---|---|---|
| 1 | `$I` | 查询固件构建信息 |
| 2 | `$Report/Interval=100` | 将自动报告间隔设为 100 ms |
| 3 | `$planner_blocks` | 查询规划器缓冲区大小 |
| 4 | `$10=3` | 启用完整状态报告 |

**▶ 完整序列** 按钮会在守护线程中以 200 ms 的命令间隔运行这些命令，以避免阻塞界面。

#### 关键方法

| 方法 | 说明 |
|---|---|
| `_refresh_ports` | 通过 `serial.tools.list_ports` 枚举可用串口 |
| `_connect` | 打开 `serial.Serial`，启动 `_recv_loop` 线程 |
| `_disconnect` | 停止接收循环，关闭端口，重置界面状态 |
| `_recv_loop` | 守护线程：读取、行缓冲、分派到界面 |
| `_send_raw` | 写入原始字节（用于实时单字节命令） |
| `_send_text_direct` | 写入指定的 UTF-8 文本命令 + `\n` |
| `_send_text` | 读取命令输入框，以文本 + `\n` 发送 |
| `_send_hex` | 解析以空格分隔的十六进制记号，调用 `_send_raw` |
| `_send_full_sequence` | 在守护线程中以 200 ms 间隔重放 `INIT_COMMANDS` |

---

### 3. `GrblHalBt` — grblHAL（`grblhal_bt.py`）的 BT 经典 SPP 客户端

#### 用途
当手持控制器面向 **grblHAL** 固件时，连接到手持控制器的 BT 串口传输。grblHAL 在标准 grbl 命令集之外还使用了额外的单字节实时命令——尤其是 MPG 与自动报告模式的切换。该工具通过专用按钮直接提供这些 grblHAL 特有的命令。

#### grblHAL 实时命令集

| 按钮标签 | 字节值 | grblHAL 含义 |
|---|---|---|
| `0x87 — Status report all` | `\x87` | 扩展状态报告（所有字段） |
| `0x8B — MPG toggle` | `\x8B` | 切换 MPG（手动脉冲发生器）模式 |
| `0x8C — AR toggle` | `\x8C` | 切换自动报告模式 |
| `0x18 — Soft reset` | `\x18` | 软复位（与标准 grbl 相同） |
| `! — Feed hold` | `!` | 进给保持 |
| `~ — Cycle start` | `~` | 循环启动 / 继续 |
| `0x85 — Jog cancel` | `\x85` | 取消点动 |
| `? — Status query` | `?` | 内联状态查询 |

> **注意：** `0x8B`（MPG 切换）对手持控制器的工作流程尤为重要。grblHAL 要求先认领 MPG 记号，才会接受来自外部手持控制器的点动命令。有了这个按钮，开发者无需实际连接手持控制器即可确认该记号握手。

#### 线程模型
与 `FluidNcBt` 相同：由一个守护接收线程从串口读取数据，并通过 `root.after` 将各行分派到界面线程。所有写入都在界面线程上同步执行。

#### 关键方法

| 方法 | 说明 |
|---|---|
| `_refresh_ports` | 通过 `serial.tools.list_ports` 枚举 COM 端口 |
| `_connect` / `_disconnect` | 打开/关闭 `serial.Serial`，管理接收线程 |
| `_recv_loop` | 守护线程：读取、行缓冲、分派（所有 RX 都以亮绿色显示——不区分暗色日志） |
| `_send_raw` | 写入原始字节，并输出十六进制格式的日志行 |
| `_send_text` | 读取输入框，以 UTF-8 文本 + `\n` 发送 |
| `_send_hex` | 解析以空格分隔的十六进制记号，调用 `_send_raw` |

---

## 跨工具功能对比

| 功能 | `fluidnc_ble.py` | `fluidnc_bt.py` | `grblhal_bt.py` |
|---|:---:|:---:|:---:|
| Tkinter 图形界面 | ✓ | ✓ | ✓ |
| 带颜色编码的时间戳日志 | ✓ | ✓ | ✓ |
| 手动文本命令输入 | ✓ | ✓ | ✓ |
| 十六进制字节发送器 | ✓ | ✓ | ✓ |
| 单字节实时命令 | ✓ | ✓ | ✓ |
| 清空日志按钮 | ✓ | ✓ | ✓ |
| CLI 参数预填充 | ✓ | ✓ | ✓ |
| 缺失依赖提示框 | ✓ | ✓ | ✓ |
| BLE 设备扫描器（RSSI + 服务过滤） | ✓ | — | — |
| GATT 设备名称解析（0x2A00） | ✓ | — | — |
| asyncio 事件循环线程 | ✓ | — | — |
| 依据 MTU 的 20 字节写入分块 | ✓ | — | — |
| 在 RX 特征值上订阅 Notify | ✓ | — | — |
| COM 端口枚举 | — | ✓ | ✓ |
| 波特率选择器（9600–921600） | — | ✓ | ✓ |
| FluidNC 初始化序列重放 | ✓ | ✓ | — |
| 手持控制器 `[…]` 行的暗色日志样式 | ✓ | ✓ | — |
| grblHAL MPG / AR 切换按钮 | — | — | ✓ |

---

## 数据流图

### BLE 客户端（`fluidnc_ble.py`）

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter 界面
    participant BLE as BLE asyncio 线程
    participant Pendant as ESP32 Pendant BLE GATT 服务器

    User->>UI: 点击扫描
    UI->>BLE: _schedule(_do_scan)
    BLE->>Pendant: BleakScanner.discover 8 秒
    Pendant-->>BLE: 广播 - 服务 0xFFF0
    BLE->>UI: _on_scan_done - 组合框中带星标的设备被预选

    User->>UI: 点击连接
    UI->>BLE: _schedule(_do_connect(addr))
    BLE->>Pendant: BleakClient.connect()
    Pendant-->>BLE: 已连接
    BLE->>Pendant: start_notify(0xFFF1, _on_notify)
    BLE->>UI: _on_connected - 状态 "已连接" 亮绿色

    User->>UI: 点击“? 状态查询”
    UI->>BLE: _schedule(_do_write(b"?"))
    BLE->>Pendant: write_gatt_char(0xFFF2, b"?")
    Pendant-->>BLE: notify(0xFFF1, b"<Idle|MPos:...>\n")
    BLE->>UI: root.after(0, _log, "RX: <Idle|...>", "rx")
    UI->>User: 日志中的绿色行
```

### SPP 客户端（`fluidnc_bt.py` / `grblhal_bt.py`）

```mermaid
sequenceDiagram
    participant User
    participant UI as Tkinter 界面
    participant RX as recv_thread
    participant Port as serial.Serial
    participant Pendant as ESP32 Pendant BT SPP 服务器

    User->>UI: 点击 Connect - COM5,波特率 115200
    UI->>Port: serial.Serial("COM5", 115200, timeout=1)
    UI->>RX: 启动 recv_thread 守护线程

    loop 接收循环
        RX->>Port: ser.read(256)
        Port-->>RX: 来自手柄的字节
        RX->>UI: root.after(0, _log, "RX: ...", tag)
    end

    User->>UI: 点击 "! Feed hold"
    UI->>Port: ser.write(b"!")
    UI->>UI: _log("TX: [! Feed hold]  bytes: 21", "tx")

    User->>UI: 点击完整序列
    UI->>UI: 启动守护线程
    loop INIT_COMMANDS 间隔 200 毫秒
        UI->>Port: ser.write("$I\n")
        UI->>Port: ser.write("$Report/Interval=100\n")
        UI->>Port: ser.write("$planner_blocks\n")
        UI->>Port: ser.write("$10=3\n")
    end
```

---

## 固件传输对应模块

这些桌面工具调用的是设备端对应的固件模块：

| 桌面工具 | 固件模块 | 源码路径 |
|---|---|---|
| `fluidnc_ble.py` | `ESP3DBTBleClient` | `main/modules/bt_ble/esp3d_bt_ble_client.cpp` |
| `fluidnc_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |
| `grblhal_bt.py` | `ESP3DBTSerialClient` | `main/modules/bt_serial/esp3d_bt_serial_client.cpp` |

固件侧的 BLE GATT 服务器注册的服务（`0xFFF0`）与特征值（`0xFFF1` notify、`0xFFF2` write）与 `fluidnc_ble.py` 所连接的完全相同。`ESP3DBTSerialClient` 暴露的 SPP 服务器就是操作系统用来配对、并以 COM 端口形式呈现给 `fluidnc_bt.py` 和 `grblhal_bt.py` 的服务端。

关于设备端的生命周期、FreeRTOS 任务细节以及连接状态机，请参阅 [`bluetooth_ble.md`](bluetooth_ble.md) 和 [`bluetooth_serial.md`](bluetooth_serial.md)。

> **构建约束提醒** —— 在此开发板上，Bluetooth 与 WiFi 互斥（无 PSRAM）。启用了 BT 传输的手持控制器构建将禁用 WiFi。参见 `cmake/sanity_check.cmake` 以及项目文档中的功能资源矩阵。

---

## 依赖与安装

```mermaid
graph LR
    BLE_TOOL["fluidnc_ble.py"] --> BLEAK["bleak\npip install bleak"]
    BT_TOOL1["fluidnc_bt.py"] --> PYSERIAL["pyserial\npip install pyserial"]
    BT_TOOL2["grblhal_bt.py"] --> PYSERIAL
    BLEAK --> TKINTER["tkinter\nPython 标准库 - 无需安装"]
    PYSERIAL --> TKINTER
```

| 工具 | 安装命令 | 最低 Python 版本 |
|---|---|---|
| `fluidnc_ble.py` | `pip install bleak` | 3.8 |
| `fluidnc_bt.py` | `pip install pyserial` | 3.6 |
| `grblhal_bt.py` | `pip install pyserial` | 3.6 |

`tkinter` 是 Python 标准库的一部分。在 Debian/Ubuntu Linux 上可能需要单独安装软件包：`sudo apt install python3-tk`。

---

## 用法

### `fluidnc_ble.py`

```bash
# Interactive — open GUI, scan for devices manually
python tools/bt_client/fluidnc_ble.py

# Pre-seed with a known MAC address (skips the scan step)
python tools/bt_client/fluidnc_ble.py AA:BB:CC:DD:EE:FF

# Pre-seed with a device label as shown in the scan combobox
python tools/bt_client/fluidnc_ble.py "FluidNC BLE  [AA:BB:CC:DD:EE:FF]"
```

**典型工作流程：**
1. 点击 **Scan** —— 收集 BLE 广播 8 秒，并对未命名设备通过 GATT 解析名称。
2. 广播服务 `0xFFF0` 的设备会标记为 **★** 并排在最前面；选择其中一个。
3. 点击 **Connect** —— 订阅 `0xFFF1`（RX 特征值）上的通知。
4. 使用 **Real-time commands** 进行即时单字节控制（`?`、`!`、`~`、软复位、点动取消）。
5. 使用各个 **Init sequence** 按钮或 **▶ Full sequence** 重放手持控制器的启动流程。
6. 在 **Command** 字段中输入任意 G 代码或 `$` 命令，然后按 Enter 或点击 **Send**。
7. 使用 **Hex** 字段注入原始字节（例如 `18` 对应 `\x18` 软复位）。

### `fluidnc_bt.py`

```bash
# Interactive
python tools/bt_client/fluidnc_bt.py

# Pre-seed COM port only (baud defaults to 115200)
python tools/bt_client/fluidnc_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/fluidnc_bt.py COM5 115200
```

**平台说明：** 在 Windows 上，通过 *Bluetooth & devices → Add device* 与手持控制器配对。配对完成后，设备管理器中会在 *Ports (COM & LPT)* 下出现一个新的 COM 端口。在 Linux/macOS 上，使用 BlueZ 协议栈（`rfcomm bind`）或 BlueZ 的 D-Bus API 创建 `/dev/rfcomm*` 设备，并在下拉列表中选择它。

### `grblhal_bt.py`

```bash
# Interactive
python tools/bt_client/grblhal_bt.py

# Pre-seed COM port
python tools/bt_client/grblhal_bt.py COM5

# Pre-seed COM port and baud rate
python tools/bt_client/grblhal_bt.py COM5 115200
```

**grblHAL MPG 令牌工作流程：**
1. 连接到手持控制器的 SPP COM 端口。
2. 点击 **0x8B — MPG 切换** 以获取 MPG 手持控制器令牌。
3. 固件返回一条状态报告，确认 MPG 模式已激活。
4. 发送点动命令，或使用 `?` 查询状态。
5. 完成后再次点击 **0x8B** 以释放令牌。

---

## 日志配色方案

这三个工具使用相同的颜色约定：

| 颜色 | 标签 | 含义 |
|---|---|---|
| 青色 | `tx` | PC 发送给手持控制器的数据 |
| 亮绿色 | `rx` | 从手持控制器收到的 CNC 固件响应 |
| 暗灰色 `#606060` | `rx_log` | 以 `[` 开头的手持控制器内部日志行 — 仅 FluidNC 工具 |
| 黄色 | `info` | 连接事件、扫描结果、序列标题 |
| 红色 | `err` | 错误、连接丢失、无效输入 |

---

## 相关文档

- [`tools_communication_clients.md`](tools_communication_clients.md) — 父级模块；所有通信客户端工具概述
- [`tools_communication_clients_serial_bridge.md`](tools_communication_clients_serial_bridge.md) — `tools/bridge/serial_bridge.py`
- [`bluetooth_ble.md`](bluetooth_ble.md) — 设备端 `ESP3DBTBleClient` 固件模块（GATT 服务器生命周期、FreeRTOS 任务）
- [`bluetooth_serial.md`](bluetooth_serial.md) — 设备端 `ESP3DBTSerialClient` 固件模块（SPP 服务器生命周期、GAP/SPP 回调）
- [`Communication_Transports.md`](Communication_Transports.md) — 所有传输模块概述
- [`tools_firmware_simulator.md`](tools_firmware_simulator.md) — PC 端 CNC 固件模拟器（串口，互补工具）
