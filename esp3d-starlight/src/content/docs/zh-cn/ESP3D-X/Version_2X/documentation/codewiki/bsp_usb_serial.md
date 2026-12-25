---
title: "BSP USB 串口模块"
---

# BSP USB 串口模块

`bsp_usb_serial` 模块为 Pibot CNC 手持控制器固件提供底层 USB OTG 主机驱动，用于 USB 转串口通信。它运行在 ESP32-S3 内置的 USB OTG 外设上，负责初始化 USB 主机协议栈、管理一个专用的 FreeRTOS 事件任务，并注册一组虚拟串口（Virtual COM Port，VCP）驱动，覆盖 CNC 控制器及其配件上最常见的 USB 转串口适配器芯片。

该模块位于 USB 串口传输栈的最底层。上层——`ESP3DUsbSerialClient`（参见 [serial_transports.md](Communication_Transports.md)）——在此驱动的基础上实现完整的连接生命周期、RX/TX 缓冲、波特率协商以及 GCode 主机集成。

---

## 架构概述

```mermaid
graph TB
    subgraph HAL["硬件抽象层（bsp_usb_serial）"]
        direction TB
        PHY["USB OTG PHY\n（内部，主机模式）"]
        HOST["ESP-IDF USB 主机库\nusb_host_install / usb_host_uninstall"]
        TASK["usb_lib_task\n（FreeRTOS - usb_lib）"]
        CDC["CDC-ACM 主机驱动\ncdc_acm_host_install"]
        VCP_SVC["VCP 服务\nesp_usb::VCP"]

        subgraph BUILTIN["内置 VCP 驱动（ESP-IDF）"]
            FT["FT23x（FTDI）"]
            CP["CP210x（Silicon Labs）"]
            CH34["CH34x（WCH）"]
        end

        subgraph CUSTOM["自定义 VCP 驱动（项目）"]
            PL["PL2303（Prolific）"]
            CH91["CH9102（WCH）"]
            STM["STM32 VCP\n(STMicroelectronics)"]
        end

        PHY --> HOST
        HOST --> TASK
        HOST --> CDC
        CDC --> VCP_SVC
        VCP_SVC --> BUILTIN
        VCP_SVC --> CUSTOM
    end

    subgraph APP["应用层"]
        USB_CLIENT["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    CUSTOM --> USB_CLIENT
    BUILTIN --> USB_CLIENT
    USB_CLIENT -->|"connectDevice() / VCP::open()"| VCP_SVC
```

## 模块组成

### 文件映射

| 文件 | 作用 |
|------|------|
| `hardware/drivers_usb_otg/usb_serial/usb_serial.cpp` | 主机初始化/去初始化、USB 库任务、VCP 驱动注册 |
| `hardware/drivers_usb_otg/usb_serial/ch9102/usb_host_ch9102_vcp.c` | 自定义 VCP 驱动 —— WCH CH9102(F/X) |
| `hardware/drivers_usb_otg/usb_serial/pl2303/usb_host_pl2303_vcp.c` | 自定义 VCP 驱动 —— Prolific PL2303 |
| `hardware/drivers_usb_otg/usb_serial/stm32/usb_host_stm32_vcp.c` | 自定义 VCP 驱动 —— STM32 原生 USB VCP |

---

## 核心函数

### `usb_serial.cpp` —— 主机生命周期

#### `usb_serial_init()`

以主机模式初始化内部 USB OTG PHY，然后安装 ESP-IDF USB 主机库。

```
usb_new_phy()          — USB_PHY_CTRL_OTG, USB_PHY_TARGET_INT, USB_OTG_MODE_HOST
usb_host_install()     — skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1
```

必须在 `usb_serial_create_task()` 之前调用。如果 host 无法安装，返回 `ESP_FAIL`。

#### `usb_serial_create_task()`

创建 `usb_lib` FreeRTOS 任务，并完成完整的 CDC+VCP 协议栈启动：

1. 将 `usb_lib_task` 绑定到配置的核心，使用 `ESP3D_USB_LIB_TASK_PRIORITY` / `ESP3D_USB_LIB_TASK_SIZE`。
2. 调用 `cdc_acm_host_install(NULL)`。
3. 注册全部六个 VCP 驱动（参见下文的 [VCP 驱动注册](#vcp-驱动注册)）。

如果任务无法创建或 CDC-ACM 安装失败，返回 `ESP_FAIL`。

#### `usb_lib_task(void *arg)`

常驻 FreeRTOS 任务（运行在 `ESP3D_USB_LIB_TASK_CORE` 上）。在阻塞循环中调用 `usb_host_lib_handle_events()`——用 `try/catch` 包裹，以吸收设备断开时可能出现的意外异常。响应两个事件标志：

| 标志 | 动作 |
|------|--------|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | 调用 `usb_host_device_free_all()` |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | 记录日志并继续（支持重新连接） |

#### `usb_serial_deinit()`

按相反顺序拆除协议栈：

```
usb_serial_delete_task()   →  cdc_acm_host_uninstall / vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()
usb_del_phy()
```

> **注意：** 如果设备仍处于连接状态，`usb_host_uninstall()` 会返回 `ESP_ERR_INVALID_STATE`；该错误会被记录到日志，但 deinit 会继续执行。

#### `usb_serial_delete_task()`

首先尝试 `cdc_acm_host_uninstall()`。如果失败，则强制删除任务句柄并返回 `ESP_OK`，使调用方无论如何都能继续执行拆除流程。

---

### VCP 驱动注册

全部六个驱动都在 `usb_serial_create_task()` 期间通过 `esp_usb::VCP::register_driver<T>()` 模板完成注册：

```mermaid
graph LR
    REG["VCP 服务\nesp_usb::VCP"]
    REG --> FT["FT23x - FTDI\n（ESP-IDF 内置）"]
    REG --> CP["CP210x - Silicon Labs\n（ESP-IDF 内置）"]
    REG --> CH34["CH34x - WCH\n（ESP-IDF 内置）"]
    REG --> PL["PL2303 - Prolific\n（项目自定义）"]
    REG --> CH91["CH9102 - WCH\n（项目自定义）"]
    REG --> STM["STM32VCP - STMicroelectronics\n（项目自定义）"]
```

当上层调用 `VCP::open()` 时，服务会按顺序探测已注册的驱动，并选择第一个 VID/PID 与已连接设备匹配的驱动。自定义驱动在打开时，将自己的 `line_coding_set` / `set_control_line_state`（以及可选的 `line_coding_get`）回调直接挂入 `cdc_acm_dev_hdl_t` 接口函数表。

---

## 自定义 VCP 驱动详解

### CH9102（`usb_host_ch9102_vcp.c`）

面向 WCH CH9102F 与 CH9102X 芯片（VID `0x1A86`）。这些芯片使用厂商自定义的寄存器接口（`CMD_WRITE = 0x9A`），而不是标准 CDC 类请求。

#### 支持的 PID（自动探测顺序）

| PID | 变体 |
|-----|---------|
| `CH9102F_PID` | CH9102F |
| `CH9102X_PID` | CH9102X |

#### 波特率算法

根据自定义的时钟分频公式计算出一个 16 位寄存器值。时钟源按区间选择：

| 波特率范围 | 时钟源 | 分频字节 `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 | 3 |
| > 2 941 bps | 750 000 | 2 |
| > 367 bps | 93 750 | 1 |
| ≤ 367 bps | 11 719 | 0 |

特殊情况：921 600 bps → `(0xF3, 7)`，307 200 bps → `(0xD9, 7)`。

计算结果写入寄存器 `0x1312` 并置位 bit 7：`wValue = (factor << 8) | divisor | 0x80`。

#### 线路控制寄存器（LCR — `0x2518`）

| 位字段 | 含义 |
|---|---|
| `0x80` | 使能 RX |
| `0x40` | 使能 TX |
| `0x20` | 标记/空格校验选择 |
| `0x10` | 偶校验 |
| `0x08` | 校验使能 |
| `0x04` | 2 位停止位 |
| `0x03/02/01/00` | 8/7/6/5 位数据位 |

#### 调制解调器控制（`CMD_MODEM_OUT = 0xA4`）

DTR → bit 5（`0x20`），RTS → bit 6（`0x40`）。两个信号在单个厂商请求中一并写入。

---

### PL2303（`usb_host_pl2303_vcp.c`）

面向 Prolific PL2303 及其变体（VID `0x067B`）。

#### 支持的 PID（自动探测顺序）

| PID 常量 | 变体 |
|---|---|
| `PL2303_PID` | 标准型 |
| `PL2303_PID_HXD` | HXD 变体 |
| `PL2303_PID_RSAQ2` | RSAQ2 |
| `PL2303_PID_DCU11` | DCU11 |

#### 波特率

波特率被拆分到厂商 `SET_LINE_CTL (0x20)` 请求的 `wValue`（高 16 位）与 `wIndex`（低 16 位）字段中，与 PL2303 HX 的 Linux 驱动协议保持一致。

#### 线路控制

所有线路参数（数据位、校验、停止位）都编码为一个 16 位值，并通过第二个 `SET_LINE_CTL` 请求写入：

| 参数 | 编码 |
|---|---|
| 数据位 | 5→`0x00`，6→`0x01`，7→`0x02`，8→`0x03` |
| 校验 | 无/奇/偶/标记/空格 → `0x00/0x08/0x18/0x28/0x38` |
| 停止位 | 1→`0x00`，2→`0x04` |

#### 调制解调器控制

DTR 与 RTS 通过各自独立的厂商请求置位/清除：

| 信号 | 置位请求 | 清除请求 |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP（`usb_host_stm32_vcp.c`）

面向配置为 USB VCP 的 STM32 微控制器（VID `0x0483`）。与 WCH 和 Prolific 芯片不同，STM32 固件实现的是标准 CDC 类请求——无需厂商命令。

#### 支持的 PID（自动探测顺序）

| PID 常量 | 开发板 |
|---|---|
| `STM32F4_DISCOVERY_PID` | STM32F4 Discovery |
| `STM32F1_BLUEPILL_PID` | STM32F1 Blue Pill |
| `STM32G0_NUCLEO_PID` | STM32G0 Nucleo |
| `STM32H7_NUCLEO_PID` | STM32H7 Nucleo |
| `STM32L4_NUCLEO_PID` | STM32L4 Nucleo |

#### 使用的 CDC 类请求

| 函数 | CDC 请求 | 方向 |
|---|---|---|
| `stm32_line_coding_set` | `SET_LINE_CODING` | 类，接口 OUT |
| `stm32_line_coding_get` | `GET_LINE_CODING` | 类，接口 IN |
| `stm32_set_control_line_state` | `SET_CONTROL_LINE_STATE` | 位图：DTR=bit0，RTS=bit1 |

STM32VCP 是本模块中唯一同时提供 `line_coding_get` 的驱动。

---

## 支持设备汇总

| 芯片组 | 厂商 | VID | 驱动来源 | 说明 |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | ESP-IDF 内置 | 常见的 USB-UART 桥接器 |
| CP210x | Silicon Labs | `0x10C4` | ESP-IDF 内置 | 在开发板上非常常见 |
| CH34x | WCH | `0x1A86` | ESP-IDF 内置 | CH340/CH341 系列 |
| PL2303 | Prolific | `0x067B` | 项目自定义 | PL2303、HXD、RSAQ2、DCU11 |
| CH9102F/X | WCH | `0x1A86` | 项目自定义 | 较新的 WCH 桥接器 |
| STM32 VCP | STMicroelectronics | `0x0483` | 项目自定义 | F1/F4/G0/H7/L4 开发板 |

---

## 初始化与拆除顺序

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient<br/>（应用层）
    participant Init as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB 主机库
    participant Task as usb_lib_task
    participant CDC as CDC-ACM 驱动
    participant VCP as VCP 服务

    App->>Init: usb_serial_init()
    Init->>PHY: usb_new_phy() - 主机模式
    Init->>Host: usb_host_install()
    Init-->>App: ESP_OK

    App->>Init: usb_serial_create_task()
    Init->>Task: xTaskCreatePinnedToCore(usb_lib_task)
    Init->>CDC: cdc_acm_host_install()
    Init->>VCP: 注册 FT23x、CP210x、CH34x
    Init->>VCP: 注册 PL2303、CH9102、STM32VCP
    Init-->>App: ESP_OK

    loop USB 事件循环
        Task->>Host: usb_host_lib_handle_events()
        Host-->>Task: event_flags
        alt NO_CLIENTS
            Task->>Host: usb_host_device_free_all()
        else ALL_FREE
            Task->>Task: 记录日志并继续（支持重连）
        end
    end

    App->>Init: usb_serial_deinit()
    Init->>CDC: cdc_acm_host_uninstall()
    Init->>Task: vTaskDelete(usb_serial_xHandle)
    Init->>Host: usb_host_device_free_all()
    Init->>Host: usb_host_uninstall()
    Init->>PHY: usb_del_phy()
```

---

## 设备连接流程

```mermaid
sequenceDiagram
    participant Conn as 连接任务<br/>(esp3d_usb_serial_connection_task)
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP 服务
    participant Driver as 匹配的 VCP 驱动<br/>(CH9102 / PL2303 / STM32 / …)
    participant CDC as CDC-ACM 主机

    Conn->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, interface, config)
    VCP->>Driver: xxx_vcp_open(pid, interface, config)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: 挂载 intf_func 回调\n(line_coding_set、set_control_line_state)
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice 句柄

    Client->>Driver: line_coding_set() - 波特率 / 格式
    Client->>Driver: set_control_line_state() - DTR / RTS

    loop RX 数据
        CDC-->>Client: rx_callback(data, len)
        Client->>Client: handle_rx() → 推入 RX 队列
    end

    alt 设备断开事件
        CDC-->>Client: handle_event(DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
    end
```

---

## 依赖

```mermaid
graph TD
    subgraph This["bsp_usb_serial"]
        usb_serial["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF 组件"]
        usb_host_lib["usb/usb_host.h"]
        cdc_acm["usb/cdc_acm_host.h"]
        usb_phy["esp_private/usb_phy.h"]
        cdc_common["esp_private/cdc_host_common.h"]
        usb_types["usb/usb_types_ch9.h"]
        vcp_idf["usb/vcp.hpp\nvcp_ch34x / vcp_cp210x / vcp_ftdi"]
    end

    subgraph App["应用层"]
        usb_client["ESP3DUsbSerialClient\nserial_transports"]
    end

    subgraph Log["日志"]
        esp3d_log["esp3d_log\n核心平台"]
    end

    usb_serial --> usb_host_lib
    usb_serial --> cdc_acm
    usb_serial --> usb_phy
    usb_serial --> vcp_idf
    usb_serial --> ch9102
    usb_serial --> pl2303
    usb_serial --> stm32
    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types
    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types
    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types
    usb_serial --> Log
    App --> usb_serial
```

### 外部依赖

| 依赖项 | 来源 | 用途 |
|---|---|---|
| `usb/usb_host.h` | ESP-IDF | USB 主机库（安装、事件循环、设备管理） |
| `usb/cdc_acm_host.h` | ESP-IDF | CDC-ACM 类主机驱动 |
| `esp_private/usb_phy.h` | ESP-IDF | 内部 USB OTG PHY 控制 |
| `esp_private/cdc_host_common.h` | ESP-IDF | `cdc_acm_dev_hdl_t` 内部结构，用于挂钩 `intf_func` |
| `usb/vcp.hpp` + 芯片头文件 | ESP-IDF | VCP 抽象 + 内置 FT23x、CP210x、CH34x |
| `freertos/task.h` | ESP-IDF | 任务创建、绑定核心、删除 |
| `esp3d_log` | 核心平台 | 结构化日志（参见 [logging.md](esp3d_log.md)） |

---

## FreeRTOS 任务摘要

| 任务名称 | 函数 | 栈 | 优先级 | 核心 |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

任务常量定义在 `usb_serial_def.h` 中。该任务在 USB 串口服务的整个生命周期内运行，且不得被饿死，因为它驱动所有 USB 主机事件，包括设备枚举和断开连接。

---

## 设计说明

### `usb_lib_task` 中的异常处理

对 `usb_host_lib_handle_events()` 的调用被包裹在 `try/catch(...)` 中。这是有意为之：ESP-IDF 的一个已知问题可能在设备热拔出事件中产生虚假的 C++ 异常。捕获这些异常可以防止任务崩溃，并保留重连能力。

### 延迟断开

当 `CDC_ACM_HOST_DEVICE_DISCONNECTED` 触发时，`ESP3DUsbSerialClient::handle_event()` 不会直接销毁 `CdcAcmDevice`（该事件来自 USB 主机任务上下文）。它改为设置 `_connected = false` 和 `_disconnect_pending = true`。实际的设备销毁被延迟到 `handle()` 或 `end()` 中执行，这两个函数持有 TX 互斥锁，可以安全地释放对象，而不会与阻塞的 `tx_blocking()` 路径产生竞争。

### PHY 所有权

`usb_serial_init()` 通过 `usb_new_phy()` 独占内部 USB OTG PHY 的所有权，并向 `usb_host_install()` 传入 `skip_phy_setup = true`，以防止主机库重新配置 PHY。该句柄保存在模块私有的静态变量 `phy_hdl` 中，仅在 `usb_serial_deinit()` 中释放。

### 自定义驱动挂钩模式

三个项目自定义驱动共用相同的集成模式：

1. 使用芯片特定的 VID 和 PID，通过 `cdc_acm_host_open()` 打开 CDC-ACM 设备。
2. 获取原始的 `cdc_acm_dev_hdl_t`。
3. 用芯片特定的实现覆盖 `intf_func.line_coding_set` 和 `intf_func.set_control_line_state`（对 STM32 还包括 `line_coding_get`）。

这意味着 CDC-ACM 主机层的公开调用 `cdc_acm_host_line_coding_set()` 和 `cdc_acm_host_set_control_line_state()` 会透明地分派到正确的芯片协议，上层无需做任何改动。

---

## 相关文档

- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`：使用该驱动的应用层 USB 串口客户端
- [bsp.md](bsp.md) — 完整的 BSP 模块概述及同级驱动模块
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 决定哪种传输方式生效的开发板初始化顺序
- [logging.md](esp3d_log.md) — `esp3d_log` / `esp3d_log_e` 宏参考
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — 跨传输方式的连接生命周期与状态码
