---
title: "固件模拟器（`tools/fw_simulator`）"
---

# 固件模拟器（`tools/fw_simulator`）

固件模拟器是一款 **PC 端开发工具**，它通过物理或虚拟串口模拟 CNC 和 3D 打印机固件的行为。它让开发者可以对手持控制器固件进行端到端的验证——包括 GCode 分发、位置更新、温度反馈和状态轮询——而无需连接真实的 CNC 硬件。

它是 [构建与开发工具](tools_build_scripts.md) 家族的一部分，并且与可在同一台工作站上使用的 [通信客户端](tools_communication_clients.md)（BT、串口、telnet、WebSocket）天然配套。

---

## 目录

1. [用途与范围](#1-用途与范围)
2. [模块架构](#2-模块架构)
3. [文件概述](#3-文件概述)
4. [入口点 – `fw_simulator.py`](#4-入口点--fw_simulatorpy)
5. [通用工具 – `esp3d_common.py`](#5-通用工具--esp3d_commonpy)
6. [固件模块](#6-固件模块)
   - 6.1 [FluidNC（`fluidnc.py`）](#61-fluidnc-fluidncpy)
   - 6.2 [Marlin（`marlin.py`）](#62-marlinmarlinpy)
   - 6.3 [Repetier（`repetier.py`）](#63-repetierrepetierpy)
   - 6.4 [Smoothieware（`smoothieware.py`）](#64-smoothiewaresmoothiewarepy)
7. [GCode 命令覆盖范围](#7-gcode-命令覆盖范围)
8. [数据流](#8-数据流)
9. [状态管理](#9-状态管理)
10. [温度仿真模型](#10-温度仿真模型)
11. [FluidNC 状态报告轮换](#11-fluidnc-状态报告轮换)
12. [添加新的固件模块](#12-添加新的固件模块)
13. [用法](#13-用法)
14. [与其他模块的关系](#14-与其他模块的关系)

---

## 1. 用途与范围

运行在 ESP32 上的手持控制器固件通过多种传输方式之一（串口、USB 转串口、蓝牙、套接字）与 CNC/3D 打印机控制器通信。在开发过程中，让每台工作站都连接真实的 CNC 硬件并不现实。固件模拟器正好填补了这一空白：

- 接受与真实固件相同的 GCode 和专有命令集。
- 跟踪机器状态（位置、运动模式、温度）并生成符合协议的真实响应。
- 将来自手持控制器的日志行镜像输出到控制台，便于开发者同时监控通信的双方。
- 既支持手持控制器基于行的串口协议，也支持 Grbl 系列固件使用的实时单字节命令模型。

**范围：** 仅用于开发和测试。模拟器运行在工作站上（Python 3），并通过一对真实或虚拟串口与 ESP32 手持控制器通信（例如 Linux 上使用 `socat`）。

---

## 2. 模块架构

```mermaid
graph TD
    subgraph "tools/fw_simulator/"
        FWS["fw_simulator.py\n(入口点 / 调度器)"]
        CMN["esp3d_common.py\n(共享工具)"]
        FLU["fluidnc.py\n(FluidNC CNC)"]
        MAR["marlin.py\n(Marlin 3D)"]
        REP["repetier.py\n(Repetier 3D)"]
        SMO["smoothieware.py\n(Smoothieware 3D)"]
    end

    FWS -->|导入| CMN
    FWS -->|选择并调用 processLine| FLU
    FWS -->|选择并调用 processLine| MAR
    FWS -->|选择并调用 processLine| REP
    FWS -->|选择并调用 processLine| SMO

    FLU -->|导入| CMN
    MAR -->|导入| CMN
    REP -->|导入| CMN
    SMO -->|导入| CMN

    SERIAL["串口\n（115200 波特率）"] <-->|读/写| FWS
    ESP32["ESP32 手持终端\n(serial_client / usb_serial_client)"] <-->|UART| SERIAL
```

每个**固件模块**都是一个独立的插件。调度器（`fw_simulator.py`）负责持有串口和读取循环；固件模块只需实现命令处理和状态逻辑。

---

## 3. 文件概述

| 文件 | 作用 |
|---|---|
| `fw_simulator.py` | CLI 入口点。扫描串口、打开连接、选择固件插件并运行主读取循环。 |
| `esp3d_common.py` | 供所有固件模块使用的共享 ANSI 颜色辅助函数、毫秒计时器以及 `send_echo()` / `wait()` 工具函数。 |
| `fluidnc.py` | 模拟 **FluidNC**（CNC，6 轴）。实现 `processLine()` 以及完整的 Grbl 兼容状态报告格式。 |
| `marlin.py` | 模拟 **Marlin**（3D 打印）。实现 `processLine()` 以及挤出头和热床的温度物理模型。 |
| `repetier.py` | 模拟 **Repetier**（3D 打印）。结构与 `marlin.py` 完全相同；GCode 接口也相同。 |
| `smoothieware.py` | 模拟 **Smoothieware**（3D 打印）。结构与 `marlin.py` 完全相同；GCode 接口也相同。 |

---

## 4. 入口点 – `fw_simulator.py`

### `main()`

```
python fw_simulator.py <firmware>
```

其中 `<firmware>` 为以下之一：`marlin`、`repetier`、`smoothieware`、`grbl`、`fluidnc`。

**启动顺序：**

```mermaid
flowchart TD
    A([开始]) --> B{argc >= 2?}
    B -- 否 --> USAGE[打印用法并退出]
    B -- 是 --> C[将 fw_name 转换为小写]
    C --> D{已知固件？}
    D -- 否 --> ERR[打印错误并退出]
    D -- 是 --> E[加载固件模块]
    E --> F[枚举串口]
    F --> G{描述中带 SERIAL\n 的端口？}
    G -- 否 --> NOPORT[打印错误并退出]
    G -- 是 --> H[以 115200 波特率打开端口]
    H --> I{fw 有 run 方法吗？}
    I -- 是 --> J[调用 fw.run - 字节级循环]
    I -- 否 --> K[基于 readline 的主循环]
    K --> L{ser.in_waiting？}
    L -- 否 --> L
    L -- 是 --> M[readline + 解码 UTF-8]
    M --> N{以方括号开头？}
    N -- 是 --> L
    N -- 否 --> O[fw.processLine line ser]
    O --> P{响应不为空？}
    P -- 是 --> Q[common.send_echo ser response]
    Q --> L
    P -- 否 --> L
    J --> END([KeyboardInterrupt - 退出])
    K --> END
```

### 端口检测

调度器遍历 `serial.tools.list_ports.comports()`，选择第一个**描述**中包含字符串 `"SERIAL"`（区分大小写）的端口。在 Linux 上，这通常是一个 USB 转串口适配器；在 Windows 上，它匹配手持控制器的 USB 桥接所暴露的 COM 端口。该端口以固定的 **115 200** 波特率打开。

### 日志行过滤

以 `[` 开头的行会被静默忽略。这包括：
- ESP3D 日志行：`[esp...]`
- ANSI 转义序列：`[0;...`、`[1;...`

这样可以防止手持控制器自身的调试输出被回灌到 GCode 处理器中。

### 可选的 `run()` 协议

如果所选的固件模块导出了 `run(ser)` 函数，调度器就会把整个事件循环委托给它。这支持那些需要按字节而非按行读取的固件（例如 Grbl 的实时命令）。

---

## 5. 通用工具 – `esp3d_common.py`

### `bcolors`

所有模块在控制台输出中使用的 ANSI 终端颜色常量：

| 常量 | 颜色 | 用途 |
|---|---|---|
| `COL_BLUE` | 蓝色 | 从手持控制器接收到的行 |
| `COL_GREEN` | 绿色 | 来自模拟器的状态/信息消息 |
| `COL_RED` | 红色 | 错误消息 |
| `COL_PURPLE` | 紫色 | 在 `wait()` 延迟期间接收到的行 |
| `COL_ORANGE` | 橙色 | （可用，当前未分配） |
| `COL_CYAN` | 青色 | （可用，当前未分配） |
| `BOLD` / `UNDERLINE` | — | 文本装饰 |
| `END_COL` | 重置 | 结束颜色序列 |

### `current_milli_time()`

返回 `round(time.time() * 1000)` —— 一个毫秒精度的时间戳，供 `wait()` 自旋循环以及 Marlin 系列固件的温度模拟使用。

### `wait(durationms, ser)`

自旋 `durationms` 毫秒，同时清空所有传入的串口数据，并以紫色打印每一接收到的行。固件模块用它来模拟命令执行延迟，而不会阻塞串口 RX 路径。

### `send_echo(ser, msg)`

将 `msg + "\n"` 写入串口（UTF-8 编码），执行刷新，并把该消息打印到 stdout，不带颜色标记。

---

## 6. 固件模块

### 6.1 FluidNC (`fluidnc.py`)

模拟 **FluidNC v3.x** —— 与手持控制器搭配使用的基于 Grbl 的 CNC 固件。与 3D 打印机模块不同，FluidNC：
- 跟踪**六个轴**：X、Y、Z、A、B、C。
- 以 Grbl 实时格式上报状态（`<Status|MPos:...|FS:...|Bf:...|WCO:...|...>`）。
- 响应以 `$` 开头的命令（`$H`、`$J=`、`$I`）。
- 使用轮转的**报告计数器**，在连续的 `?` 查询之间循环切换可选状态字段。

#### 支持的命令

| 命令前缀 | 处理函数 | 说明 |
|---|---|---|
| `G0` | `G0_G1_response()` | 快速移动（6 轴） |
| `G1` | `G0_G1_response()` | 直线移动（6 轴） |
| `G90` | `G90_response()` | 绝对定位模式 |
| `G91` | `G91_response()` | 相对定位模式 |
| `$H` | `Home_response()` | 回零全部或指定轴 |
| `$J=` | `Jog_response()` | 点动移动（去除 G90/G91/G21 前缀） |
| `$I` | `info_response()` | 返回固件版本字符串 |
| `?` | `status_response()` | 实时状态报告 |
| 任意 `M`、`G`、`N`、`$` | — | 通用的 `ok (cmd)` 应答 |

#### 状态报告格式

```
<Idle|MPos:X,Y,Z,A,B,C|FS:0,0|Bf:15,128|[WCO|Ov|A:S|Pn]>
```

可选字段按 10 次报告为一个周期轮换（见 [§11](#11-fluidnc-状态报告轮换)）。

#### `ok()` 辅助函数

在存在时去掉 `N<num>` 行号前缀和 `*<checksum>` 校验和后缀，然后返回 `ok <N>` 或 `ok (cmd)`。

---

### 6.2 Marlin（`marlin.py`）

模拟 **Marlin**——最主流的 3D 打印机固件。跟踪三轴位置（X、Y、Z）和两个温度通道（E0 挤出机、B 热床），并带有基于物理学的加热/冷却模拟。

#### 支持的命令

| 命令前缀 | 处理函数 | 说明 |
|---|---|---|
| `G0` / `G1` | `G0_G1_response()` | 移动（三轴，绝对或相对） |
| `G28` | `G28_response()` | 归零（带 3 秒忙碌模拟） |
| `G29 V4` | `G29_V4_response()` | 自动调平（4×4 网格，共约 48 秒） |
| `G90` | `G90_response()` | 绝对模式 |
| `G91` | `G91_response()` | 相对模式 |
| `M104` | `M104_response()` | 设置挤出机温度（非阻塞） |
| `M105` | `M105_response()` | 查询温度 |
| `M106` | `M106_response()` | 风扇开 |
| `M107` | `M107_response()` | 风扇关 |
| `M109` | `M109_response()` | 设置挤出机温度并**等待** |
| `M114` | `M114_response()` | 查询当前位置 |
| `M140` | `M140_response()` | 设置热床温度（非阻塞） |
| `M190` | `M190_response()` | 设置热床温度并**等待** |
| `M220` | `M220_response()` | 设置进给速率百分比 |
| `M108` | （循环内检测） | 取消加热等待（在 M109/M190 期间） |

#### 温度响应格式

```
ok T:210.25 /215.00 B:59.80 /60.00 @:127 B@:0
```

---

### 6.3 Repetier（`repetier.py`）

模拟 **Repetier** 固件。其实现与 `marlin.py` **结构完全相同** —— 相同的 GCode 覆盖范围、相同的温度模拟、相同的命令分发表。这一区分很重要，因为手持控制器固件可能会应用 Repetier 特定的响应解析。拥有独立模块为 Repetier 特有的差异留出了空间，而无需改动 Marlin 模块。

---

### 6.4 Smoothieware（`smoothieware.py`）

模拟 **Smoothieware**。同样与 `marlin.py` 结构完全相同。Smoothieware 曾是一款流行的 3D 打印机 / CNC 混合固件；该模拟提供与 Marlin 兼容的相同 GCode 接口，因此可以测试相同的手持控制器界面流程。

---

## 7. GCode 命令覆盖范围

| 命令 | FluidNC | Marlin | Repetier | Smoothieware |
|---|:---:|:---:|:---:|:---:|
| G0 / G1（移动） | ✓（6 轴） | ✓（3 轴） | ✓（3 轴） | ✓（3 轴） |
| G28（回零） | `$H` 变体 | ✓ | ✓ | ✓ |
| G29 V4（热床调平） | — | ✓ | ✓ | ✓ |
| G90（绝对模式） | ✓ | ✓ | ✓ | ✓ |
| G91（相对模式） | ✓ | ✓ | ✓ | ✓ |
| M104（设置挤出机温度） | — | ✓ | ✓ | ✓ |
| M105（查询温度） | — | ✓ | ✓ | ✓ |
| M106 / M107（风扇） | — | ✓ | ✓ | ✓ |
| M108（取消等待） | — | ✓ | ✓ | ✓ |
| M109（等待挤出机温度） | — | ✓ | ✓ | ✓ |
| M114（查询位置） | — | ✓ | ✓ | ✓ |
| M140（设置热床温度） | — | ✓ | ✓ | ✓ |
| M190（等待热床温度） | — | ✓ | ✓ | ✓ |
| M220（进给速度 %） | — | ✓ | ✓ | ✓ |
| ?（状态报告） | ✓ | — | — | — |
| $H（回零） | ✓ | — | — | — |
| $J=（点动） | ✓ | — | — | — |
| $I（固件信息） | ✓ | — | — | — |
| 其他任意 M / G / N / $ | 通用支持 | 通用支持 | 通用支持 | 通用支持 |

---

## 8. 数据流

```mermaid
sequenceDiagram
    participant P as ESP32 手持控制器
    participant S as 串口
    participant FWS as fw_simulator.py
    participant FW as 固件模块
    participant CMN as esp3d_common

    P->>S: GCode 行，例如 G0 X10 Y20
    S->>FWS: ser.readline()
    FWS->>FWS: 解码 UTF-8 并去除空白字符
    alt 行以方括号开头
        FWS->>FWS: 忽略 - 手持控制器日志行
    else 正常 GCode
        FWS->>FW: processLine(line, ser)
        FW->>FW: 去除 N 前缀和校验和后缀
        FW->>FW: 与方法列表匹配
        alt 命令匹配
            FW->>FW: 更新内部状态
            FW-->>FWS: 返回响应字符串
        else 未知命令
            FW-->>FWS: echo:未知命令 ... ok
        end
        FWS->>CMN: send_echo(ser, response)
        CMN->>S: 写入响应 + 换行
        S->>P: 固件响应
    end
```

### 忙碌 / 阻塞命令

某些命令（归位、热床调平、等待温度）会阻塞，直到满足某个条件。在等待循环期间，该模块会：
1. 调用 `send_busy(ser, n)`，周期性发送 `echo:busy: processing` 消息。
2. 清空传入的串口字节，以免错过手持控制器的心跳。
3. 对于 M109/M190：检查在等待期间收到的 `M108` 取消命令。

```mermaid
sequenceDiagram
    participant P as ESP32 手持控制器
    participant FW as 固件模块

    P->>FW: M109 S215
    loop 直到 T 与目标温度相差 2 度以内
        FW->>P: echo:busy: processing
        FW->>FW: updateTemperatures()
        FW->>P: T:195.20 /215.00 B:59.10 /0.00 @:127 B@:0
        alt 等待期间收到 M108
            P->>FW: M108
            FW->>FW: stop_heating = True - 跳出循环
        end
    end
    FW->>P: ok（M109 S215）
```

---

## 9. 状态管理

每个固件模块都维护模块级的全局状态，这些状态在同一会话内的多次命令调用之间持续存在：

```mermaid
classDiagram
    class FluidNCState {
        +dict positions: X Y Z A B C
        +dict modes: absolute
        +int report_counter
        +G0_G1_response() 更新位置
        +Home_response() 将所选轴归零
        +Jog_response() 委托给 G0_G1
        +status_response() 读取位置和 report_counter
    }

    class Marlin3DState {
        +dict positions: X Y Z
        +dict modes: absolute
        +bool stop_heating
        +G0_G1_response() 更新位置
        +G28_response() 将所选轴归零
        +M104_response() 更新 E0 目标
        +M109_response() 阻塞直到 E0 接近目标
        +M140_response() 更新 B 目标
        +M190_response() 阻塞直到 B 接近目标
    }

    class TemperatureChannel {
        +float value
        +float target
        +int lastTime
        +float heatspeed
        +float coolspeed
        +float variation
    }

    Marlin3DState "1" *-- "2" TemperatureChannel : E0 挤出机 + B 热床
```

> **注意：** 状态是每个 Python 进程全局的。重启模拟器会将所有位置重置为 0，温度重置为室温。

---

## 10. 温度仿真模型

三个 3D 打印机模块（Marlin、Repetier、Smoothieware）共用相同的温度物理模型，由 `updateTemperatures(entry, timestp)` 实现：

```mermaid
flowchart LR
    subgraph Physics["updateTemperatures()"]
        direction TB
        T["当前值"] --> D1{value + 5 < target？}
        D1 -- 是 快速加热 --> INC["value += heatspeed x delta_t / 1000"]
        D1 -- 否 --> D2{value - 5 > target？}
        D2 -- 是 快速冷却 --> DEC["value -= coolspeed x delta_t / 1000"]
        D2 -- 否 --> D3{value 与 target 相差在 2 以内？}
        D3 -- 是 到达设定点 --> RAND["value = target + variation x random -0.5 至 0.5"]
        D3 -- 否 --> D4{value < target？}
        D4 -- 是，加热缓慢 --> INC2["value += heatspeed/3 x delta_t / 1000"]
        D4 -- 否，冷却缓慢 --> DEC2["value -= coolspeed/3 x delta_t / 1000"]
    end
```

### 默认通道参数

| 通道 | heatspeed | coolspeed | variation |
|---|---|---|---|
| E0（挤出机） | 0.6 °C/s | 0.8 °C/s | ± 0.25 °C |
| B（热床） | 0.2 °C/s | 0.8 °C/s | ± 0.25 °C |

- 热床的升温速度比挤出机更慢（热质量更大）。
- 当温度处于目标值 ± 2 °C 范围内时，会叠加一个随机变化量，以模拟真实的传感器噪声。
- 当目标值为 0 时，该通道会向室温（20 °C）降温。

---

## 11. FluidNC 状态报告轮换

FluidNC 的 `?` 命令响应在连续查询之间会发生变化，以便覆盖手持控制器界面的不同代码路径。`report_counter` 变量在 1 → 10 之间循环，并决定每次响应中附加哪些可选的状态字段：

```mermaid
stateDiagram-v2
    [*] --> Count1 : 第一个问号查询
    Count1 --> Count2 : 下一个查询
    Count2 --> Count3 : 下一个查询
    Count3 --> Count4to10 : 下一个查询
    Count4to10 --> Count4to10 : 重复至 10
    Count4to10 --> Count1 : 计数器达到 11 后重置为 1

    Count1 : report_counter = 1\n追加 WCO 字段\nWCO 0.000 0.000 0.000 1.000 1.000 1.000
    Count2 : report_counter = 2\n追加 Ov 和 Pn 字段\nOv 100 100 100 和 Pn XYZ
    Count3 : report_counter = 3\n追加 A 和 Pn 字段\nA S 和 Pn P
    Count4to10 : report_counter = 4 至 10\n追加 A 和 Pn 字段\nA S 和 Pn P
```

**完整状态响应结构解析：**

```
<Idle|MPos:0.000,0.000,0.000,0.000,0.000,0.000|FS:0,0|Bf:15,128|WCO:...|Ov:...|A:S|Pn:P>
  ^    ^                                          ^      ^          ^       ^      ^    ^
  |    6-axis machine position (X Y Z A B C)      |      |          |       |      |    Pin state
  |                                          Feed+Speed  |          |       |      Accessory state
  Machine status                           Planner buffer     WCO offset  Overrides
```

---

## 12. 添加新的固件模块

要为新的固件（例如 `grblhal`）添加支持：

**1.** 创建 `tools/fw_simulator/grblhal.py` 并导入公共模块：

```python
import esp3d_common as common
```

**2.** 定义模块级状态：

```python
positions = {"X": 0.0, "Y": 0.0, "Z": 0.0}
modes = {"absolute": True}
```

**3.** 使用标准签名实现处理函数：

```python
def my_cmd_response(cmd, line, ser):
    # cmd  = stripped command string (no N-prefix, no checksum)
    # line = raw original line (used for N-number extraction in ok())
    # ser  = serial.Serial instance (for blocking commands that need to read/write)
    return "response string\n"
```

**4.** 定义 `methods` 分发列表：

```python
methods = [
    {"str": "G0", "fn": G0_G1_response},
    {"str": "G1", "fn": G0_G1_response},
    # ...
]
```

**5.** 按照标准模式实现 `processLine(line, ser)`：

```python
def processLine(line, ser):
    time.sleep(0.01)
    cmd = line
    if line.startswith("N"):
        p = line.find(' ')
        cmd = line[p+1:]
        p = cmd.rfind('*')
        cmd = cmd[:p]
    for method in methods:
        if cmd.startswith(method["str"]):
            return method["fn"](cmd, line, ser)
    if line.startswith(("M", "G", "N", "$")):
        return ok(line)
    if "[esp" in line or "[0;" in line or "[1;" in line:
        return ""
    return 'echo:Unknown command: "' + line + '"\nok'
```

**6.** 在 `fw_simulator.py` 中注册该名称：

```python
elif fw_name == "grblhal":
    fw = grblhal
```

> 如果固件需要字节级（非行）读取（例如用于实时单字节命令），请实现 `run(ser)` 而不是 `processLine()`。如果 `run()` 存在，分发器会优先调用它。

---

## 13. 用法

### 前提条件

```bash
pip install pyserial
```

### 运行

```bash
cd tools/fw_simulator
python fw_simulator.py <firmware>
```

| 参数 | 模拟对象 |
|---|---|
| `fluidnc` | FluidNC CNC（6 轴，兼容 Grbl） |
| `marlin` | Marlin 3D 打印机 |
| `repetier` | Repetier 3D 打印机 |
| `smoothieware` | Smoothieware |
| `grbl` | Grbl（在 dispatcher 中有引用，但此代码树中未包含该模块） |

### 会话示例（FluidNC）

```
Serial ports detected:
 - /dev/ttyUSB0: USB SERIAL converter
Found /dev/ttyUSB0 for TFT
Open port /dev/ttyUSB0
Now Simulating: fluidnc
```

### 控制台颜色说明

| 颜色 | 含义 |
|---|---|
| 蓝色 | 从 ESP32 手持控制器接收到的行 |
| 紫色 | 在阻塞等待循环期间接收到的行 |
| （默认） | 发送回手持控制器的响应 |
| 绿色 | 模拟器状态消息 |
| 红色 | 错误情况 |

### 虚拟串口对（无需硬件）

在 Linux 上，可以使用 `socat` 创建一对空 modem（null-modem），从而在没有物理硬件的情况下运行模拟器：

```bash
# Create the pair
socat -d -d pty,raw,echo=0,link=/tmp/ttyFW pty,raw,echo=0,link=/tmp/ttyPendant

# Terminal 1: start the simulator (auto-detects /tmp/ttyFW if description matches)
python fw_simulator.py fluidnc

# Terminal 2: connect the pendant or a test client to /tmp/ttyPendant
```

---

## 14. 与其他模块的关系

```mermaid
graph LR
    SIM["tools_firmware_simulator\n此模块"]

    subgraph "ESP32 手持控制器固件"
        SC["serial_client\nmain/modules/serial/"]
        USC["usb_serial_client\nmain/modules/usb_serial/"]
        GCH["CNC_Firmware_Integration\nGCode 主机 + 处理程序"]
    end

    subgraph "其他开发工具"
        CC["tools_communication_clients\nbt_client serial_client telnet"]
        BS["tools_build_scripts\nbuild_mgr size_report"]
    end

    SIM <-->|UART 115200 波特率| SC
    SIM <-->|USB 转串口桥接| USC
    SC --> GCH
    USC --> GCH
    CC -.->|备用测试路径| SIM
    BS -.->|构建上下文| SIM
```

| 相关模块 | 关系 |
|---|---|
| [serial_client](serial_client.md) | 手持控制器侧的主要传输方式，连接到模拟器的串口。从该模块的视角来看，模拟器替代了物理 CNC 控制器。 |
| [CNC Firmware Integration](CNC_Firmware_Integration.md) | 运行在 ESP32 上的 GCode 主机服务以及各固件的响应解析器（`cnc_fluidnc`、`cnc_grbl`、`cnc_grblhal`），模拟器对它们进行端到端的测试。 |
| [usb_serial](usb_serial.md) | 备用传输方式；也可以通过连接到手持控制器 USB OTG 端口的 USB 转串口 VCP 适配器来访问模拟器。 |
| [tools_communication_clients](tools_build_scripts.md) | 备用测试客户端（BT、telnet、WebSocket），它们可以独立于串口模拟器，将 GCode 注入到同一条手持控制器处理链路中。 |
| [tools_build_scripts](tools_build_scripts.md) | 构建管理相关背景；模拟器是开发期的辅助工具，不是构建产物，也不是需要刷写的组件。 |

> **范围边界：** 模拟器仅测试**通信与 GCode 解析**路径。LVGL 界面渲染、特定硬件的 BSP 初始化以及 FreeRTOS 调度都不会被该工具覆盖。关于 UI 层面的测试，请参阅 [UI 框架与屏幕](UI_Framework_and_Screens.md) 文档以及[板级支持包](bsp.md)中的出厂测试应用程序。


## 设计文档（仓库）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
