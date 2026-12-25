---
title: "USB 串口模块"
---

# USB 串口模块

`usb_serial` 模块为 Pibot CNC Pendant 固件提供底层的 USB OTG 主机模式串口通信。它以主机模式初始化 ESP32-S3 内置的 USB OTG 外设，安装 ESP-IDF USB Host 库和 CDC-ACM 主机驱动，并注册一组虚拟串口（VCP）芯片驱动，这些驱动共同覆盖了 CNC 控制板上最常见的 USB 转串口适配器。该模块实现于 `hardware/drivers_usb_otg/usb_serial/`，由应用层的 [`ESP3DUsbSerialClient`](Communication_Transports.md) 调用，后者负责缓冲、重连以及 GCode 流水线集成。

---

## 模块用途与范围

| 关注点 | 负责模块 |
|---|---|
| USB PHY 初始化（主机模式） | 本模块 |
| USB Host 库生命周期 | 本模块 |
| CDC-ACM 主机驱动安装 | 本模块 |
| VCP 驱动注册（6 种芯片组） | 本模块 |
| USB 主机事件循环（`usb_lib_task`） | 本模块 |
| 设备打开 / 波特率 / 控制线协商 | 本模块（VCP 驱动） |
| 连接轮询、RX 缓冲区、GCode 流水线 | [`ESP3DUsbSerialClient`](Communication_Transports.md) |
| 板级引脚绑定与 BSP 集成 | [`bsp_usb_serial`](bsp_usb_serial.md) |

---

## 架构概述

```mermaid
graph TB
    subgraph AppLayer["应用层"]
        USC["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph HWDriver["USB 串口硬件驱动（本模块）\nhardware/drivers_usb_otg/usb_serial/"]
        direction TB
        INIT["usb_serial_init()\nusb_serial_create_task()\nusb_serial_deinit()"]
        TASK["usb_lib_task()\nFreeRTOS - USB 主机事件循环"]
        CDC["CDC-ACM 主机驱动\ncdc_acm_host_install()"]
        VCPSVC["VCP 服务\nesp_usb::VCP"]

        subgraph BUILTIN["内置 VCP 驱动（ESP-IDF）"]
            FT["FT23x\n(FTDI)"]
            CP["CP210x\n(Silicon Labs)"]
            CH34["CH34x\n(WCH)"]
        end

        subgraph CUSTOM["自定义 VCP 驱动（项目）"]
            PL["PL2303\n(Prolific)\npl2303/"]
            CH91["CH9102\n(WCH)\nch9102/"]
            STM["STM32 VCP\n(STMicroelectronics)\nstm32/"]
        end

        INIT --> TASK
        INIT --> CDC
        CDC --> VCPSVC
        VCPSVC --> BUILTIN
        VCPSVC --> CUSTOM
    end

    subgraph ESPIDF["ESP-IDF USB 协议栈"]
        PHY["USB OTG PHY\n（内置，主机模式）"]
        HOSTLIB["usb_host 库"]
    end

    INIT --> PHY
    INIT --> HOSTLIB
    HOSTLIB --> TASK
    AppLayer -->|"usb_serial_init/create_task\nVCP::open()"| HWDriver
```

---

## 目录结构

```
hardware/drivers_usb_otg/usb_serial/
├── usb_serial.cpp          ← PHY init, host library install, task creation, VCP registration
├── usb_serial.h            ← Public C API declarations
├── usb_serial_def.h        ← Task stack / priority / core constants
├── ch9102/
│   ├── usb_host_ch9102_vcp.c   ← CH9102 VCP driver (baud algorithm, LCR, modem control)
│   ├── vcp_ch9102.hpp          ← C++ VCP wrapper (auto-detect + open)
│   └── vcp_ch9102.h            ← VID/PID constants
├── pl2303/
│   ├── usb_host_pl2303_vcp.c   ← PL2303 VCP driver
│   ├── vcp_pl2303.hpp
│   └── vcp_pl2303.h
└── stm32/
    ├── usb_host_stm32_vcp.c    ← STM32 native USB CDC driver
    ├── vcp_stm32.hpp
    └── vcp_stm32.h
```

> FT23x、CP210x 和 CH34x 由 ESP-IDF `usb_host` 组件内置的 VCP 驱动处理。这些芯片组不需要自定义的 `.c` 文件。

---

## 组件关系

```mermaid
graph LR
    subgraph BSP["硬件抽象层"]
        BSP_USB["bsp_usb_serial\n（BSP 组件组）"]
    end

    subgraph MOD["usb_serial 模块"]
        CORE["usb_serial.cpp\n初始化 / 任务 / 注册"]
        CH9102["ch9102/\nusb_host_ch9102_vcp.c"]
        PL2303["pl2303/\nusb_host_pl2303_vcp.c"]
        STM32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph TRANS["通信传输层"]
        CLIENT["ESP3DUsbSerialClient\nmain/modules/usb_serial/"]
    end

    subgraph GCODE["CNC 协议与 GCode 引擎"]
        HOST["ESP3DGCodeHostService"]
    end

    BSP_USB --> MOD
    CORE --> CH9102
    CORE --> PL2303
    CORE --> STM32
    CLIENT --> CORE
    CLIENT --> HOST
```

---

## 核心功能

### `usb_serial_init()`

引导启动 USB 主机协议栈。在打开任何 VCP 设备之前必须调用一次。

```c
esp_err_t usb_serial_init();
```

内部执行顺序：
```
usb_new_phy()         ← USB_PHY_CTRL_OTG / USB_PHY_TARGET_INT / USB_OTG_MODE_HOST / speed auto
usb_host_install()    ← skip_phy_setup=true, ESP_INTR_FLAG_LEVEL1, no enum filter
```

PHY 句柄保存在模块私有的 `phy_hdl` 静态变量中；`skip_phy_setup = true` 可防止主机库重新配置已初始化的 PHY。

---

### `usb_serial_create_task()`

创建 `usb_lib` FreeRTOS 任务并完成协议栈的启动。

```c
esp_err_t usb_serial_create_task();
```

执行的步骤：
1. `xTaskCreatePinnedToCore(usb_lib_task, "usb_lib", ...)` — 绑定到 `ESP3D_USB_LIB_TASK_CORE`
2. `cdc_acm_host_install(NULL)`
3. 六次 `VCP::register_driver<T>()` 调用（顺序为：FT23x、CP210x、CH34x、PL2303、CH9102、STM32VCP）

如果任务无法创建或 CDC-ACM 安装失败，则返回 `ESP_FAIL`。

---

### `usb_lib_task(void *arg)`

常驻的 FreeRTOS 任务。阻塞在 `usb_host_lib_handle_events(portMAX_DELAY, &event_flags)` 上，并响应库事件：

| 事件标志 | 动作 |
|---|---|
| `USB_HOST_LIB_EVENT_FLAGS_NO_CLIENTS` | 当没有客户端持有已打开的句柄时，调用 `usb_host_device_free_all()` 释放设备内存 |
| `USB_HOST_LIB_EVENT_FLAGS_ALL_FREE` | 记录该事件；继续循环，以支持无需重启的热重连 |

`usb_host_lib_handle_events()` 调用被包裹在 `try/catch(...)` 块中，用于吸收 IDF USB 协议栈在某些热插拔竞态条件下产生的意外 C++ 异常。捕获该异常可防止任务崩溃，并保留重连能力。

---

### `usb_serial_deinit()`

按相反顺序拆除整个 USB 协议栈：

```c
esp_err_t usb_serial_deinit();
```

```
usb_serial_delete_task()    → cdc_acm_host_uninstall() then vTaskDelete
usb_host_device_free_all()
usb_host_uninstall()        ← may return ESP_ERR_INVALID_STATE if device still connected (logged, not fatal)
usb_del_phy(phy_hdl)
phy_hdl = NULL
```

### `usb_serial_delete_task()`

首先尝试调用 `cdc_acm_host_uninstall()`。如果失败（例如设备仍处于活动状态），则强制删除任务句柄，并返回 `ESP_OK`，以便调用方继续执行拆除流程。

---

## 初始化流程

```mermaid
sequenceDiagram
    participant App as ESP3DUsbSerialClient
    participant Mod as usb_serial.cpp
    participant PHY as USB OTG PHY
    participant Host as USB 主机库
    participant CDC as CDC-ACM 驱动
    participant VCP as VCP 服务

    App->>Mod: usb_serial_init()
    Mod->>PHY: usb_new_phy() [主机模式]
    Mod->>Host: usb_host_install()
    Mod-->>App: ESP_OK

    App->>Mod: usb_serial_create_task()
    Mod->>Host: xTaskCreatePinnedToCore(usb_lib_task)
    Mod->>CDC: cdc_acm_host_install()
    Mod->>VCP: register_driver<FT23x, CP210x, CH34x>()
    Mod->>VCP: register_driver<PL2303, CH9102, STM32VCP>()
    Mod-->>App: ESP_OK

    loop USB 主机事件循环 (usb_lib_task)
        Host-->>Mod: event_flags
        alt 无客户端
            Mod->>Host: usb_host_device_free_all()
        else 全部空闲
            Mod->>Mod: 记录日志并继续
        end
    end
```

---

## VCP 驱动接口

每个 VCP 驱动在成功调用 `cdc_acm_host_open()` 之后，通过覆写 `cdc_acm_dev_hdl_t` 句柄上的三个函数指针接入 CDC-ACM 框架：

```c
cdc_hdl->intf_func.line_coding_set        = <driver>_line_coding_set;
cdc_hdl->intf_func.set_control_line_state = <driver>_set_control_line_state;
cdc_hdl->intf_func.line_coding_get        = <driver>_line_coding_get; // STM32 only
```

这种钩子模式意味着上层对 `cdc_acm_host_line_coding_set()` 和 `cdc_acm_host_set_control_line_state()` 的调用会透明地分发到对应芯片专用的协议，而无需修改 `ESP3DUsbSerialClient`。

### VCP 打开流程（通用模式）

```mermaid
flowchart TD
    OPEN["xxx_vcp_open(pid, iface_idx, dev_config, &hdl)"]
    AUTO{"pid == PID_AUTO?"}
    LOOP["遍历 supported_pids[]\n对每一项调用 cdc_acm_host_open()"]
    DIRECT["cdc_acm_host_open(VID, pid, ...)"]
    OK{"ESP_OK?"}
    HOOK["写入 intf_func 回调：\nline_coding_set\nset_control_line_state\n[line_coding_get - 仅 STM32]"]
    RET_OK["返回 ESP_OK + handle"]
    RET_FAIL["返回 ESP_ERR_NOT_FOUND"]

    OPEN --> AUTO
    AUTO -->|是| LOOP
    AUTO -->|否| DIRECT
    LOOP --> OK
    DIRECT --> OK
    OK -->|是| HOOK --> RET_OK
    OK -->|否 - 所有 PID 已用尽| RET_FAIL
```

## 自定义 VCP 驱动

### CH9102（WCH CH9102F / CH9102X）

**文件：** `ch9102/usb_host_ch9102_vcp.c`  
**VID：** `0x1A86` | **自动探测 PID：** `CH9102F_PID`、`CH9102X_PID`

使用面向寄存器接口的厂商专用请求（`CMD_WRITE = 0x9A`），而非标准 CDC 类请求。

#### 波特率编码

先按波特率区间选择时钟预分频器 `b`，再以最近整数取整的方式计算 8 位因子 `a`：

| 波特率范围 | 时钟源 | 预分频器 `b` |
|---|---|---|
| > 23 529 bps | 6 000 000 Hz | 3 |
| > 2 941 bps | 750 000 Hz | 2 |
| > 367 bps | 93 750 Hz | 1 |
| ≤ 367 bps | 11 719 Hz | 0 |

两个硬编码的特殊情况：`921 600 bps → (0xF3, 7)`、`307 200 bps → (0xD9, 7)`。

结果通过 `CH9102_CMD_WRITE` 厂商请求，以 `(factor << 8) | divisor | 0x80` 的形式写入寄存器 `0x1312`。

#### 线路控制寄存器（`0x2518`）

| 位 | 含义 |
|---|---|
| `0x80` | 启用 RX |
| `0x40` | 启用 TX |
| `0x20` | 标记/空间校验选择 |
| `0x10` | 偶校验 |
| `0x08` | 校验启用 |
| `0x04` | 2 位停止位（清除时为 1 位停止位） |
| `0x03/02/01/00` | 8/7/6/5 位数据位 |

#### 调制解调器控制

`CMD_MODEM_OUT (0xA4)` —— DTR → 位 5（`0x20`），RTS → 位 6（`0x40`）。两者通过单个厂商请求写入。

---

### PL2303（Prolific PL2303 系列）

**文件：** `pl2303/usb_host_pl2303_vcp.c`  
**VID：** `0x067B` | **自动探测 PID：** `PL2303_PID`、`PL2303_PID_HXD`、`PL2303_PID_RSAQ2`、`PL2303_PID_DCU11`

使用与 Linux PL2303 HX 驱动协议一致的厂商类请求（请求类型 `0x40`）。

#### 波特率

32 位波特率被拆分到厂商 `SET_LINE_CTL (0x20)` 请求的两个字段中：
- `wValue` = 波特率高 16 位
- `wIndex` = 波特率低 16 位

#### 线路控制字

数据位、校验位和停止位按位或合成一个 16 位值，并通过第二个 `SET_LINE_CTL` 请求写入：

| 参数 | 取值编码 |
|---|---|
| 数据位 | 5→`0x00`、6→`0x01`、7→`0x02`、8→`0x03` |
| 校验 | 无/奇/偶/标记/空间 → `0x00/0x08/0x18/0x28/0x38` |
| 停止位 | 1→`0x00`、2→`0x04` |

#### 调制解调器控制

DTR 和 RTS 通过四个独立的厂商写请求进行置位与清除：

| 信号 | 置位 | 清除 |
|---|---|---|
| DTR | `0x12` | `0x11` |
| RTS | `0x14` | `0x13` |

---

### STM32 VCP (STMicroelectronics)

**文件：** `stm32/usb_host_stm32_vcp.c`  
**VID：** `0x0483` | **自动探测 PID：** F4 Discovery、F1 Bluepill、G0/H7/L4 Nucleo

启用 USB VCP 外设的 STM32 固件呈现为标准 CDC 设备。所有控制都使用 `USB_BM_REQUEST_TYPE_TYPE_CLASS | USB_BM_REQUEST_TYPE_RECIP_INTERFACE` —— 没有厂商命令。

| 函数 | CDC 请求 | 方向 |
|---|---|---|
| `stm32_line_coding_set` | `USB_CDC_REQ_SET_LINE_CODING` | 类，接口 OUT |
| `stm32_line_coding_get` | `USB_CDC_REQ_GET_LINE_CODING` | 类，接口 IN |
| `stm32_set_control_line_state` | `USB_CDC_REQ_SET_CONTROL_LINE_STATE` | 位图：DTR = 位 0，RTS = 位 1 |

> STM32VCP 是**本模块中唯一实现了 `line_coding_get` 的驱动**，使主机能够读回设备的实时配置。

## 支持的芯片组汇总

| 芯片组 | 厂商 | VID | 驱动来源 | 自动探测 PID |
|---|---|---|---|---|
| FT23x | FTDI | `0x0403` | ESP-IDF 内置 | 是 |
| CP210x | Silicon Labs | `0x10C4` | ESP-IDF 内置 | 是 |
| CH34x | WCH | `0x1A86` | ESP-IDF 内置 | 是 |
| PL2303 | Prolific | `0x067B` | 项目自定义 | PL2303、HXD、RSAQ2、DCU11 |
| CH9102F/X | WCH | `0x1A86` | 项目自定义 | CH9102F、CH9102X |
| STM32 VCP | STMicroelectronics | `0x0483` | 项目自定义 | F1/F4/G0/H7/L4 开发板 |

---

## 设备连接数据流

```mermaid
sequenceDiagram
    participant ConnTask as esp3d_usb_serial_connection_task
    participant Client as ESP3DUsbSerialClient
    participant VCP as VCP 服务
    participant Driver as 已匹配的 VCP 驱动
    participant CDC as CDC-ACM 主机

    ConnTask->>Client: connectDevice()
    Client->>VCP: VCP::open(pid, iface, config, rx_callback, handle_event)
    VCP->>Driver: xxx_vcp_open(pid, iface, dev_config, &hdl)
    Driver->>CDC: cdc_acm_host_open(VID, PID, ...)
    CDC-->>Driver: cdc_hdl
    Driver->>Driver: hook intf_func.line_coding_set\nhook intf_func.set_control_line_state
    Driver-->>VCP: ESP_OK + cdc_hdl
    VCP-->>Client: CdcAcmDevice 句柄 (_vcp_ptr)

    Client->>Driver: line_coding_set() - 波特率 / 数据位 / 校验位 / 停止位
    Client->>Driver: set_control_line_state() - DTR=true，RTS=true
    Client->>Client: sendInitCommand()

    loop RX 数据接收
        CDC-->>Client: rx_callback(data, data_len)
        Client->>Client: handle_rx() → 推入 RX 队列 → GCode 主机
    end

    alt 热断开
        CDC-->>Client: handle_event(CDC_ACM_HOST_DEVICE_DISCONNECTED)
        Client->>Client: setConnected(false)\n_disconnect_pending = true
        Note over Client: 在 handle() / end() 中延迟拆除\n以避免与 tx_blocking() 竞争
    end
```

## FreeRTOS 任务汇总

| 任务名称 | 功能 | 栈常量 | 优先级常量 | 核心常量 |
|---|---|---|---|---|
| `usb_lib` | `usb_lib_task` | `ESP3D_USB_LIB_TASK_SIZE` | `ESP3D_USB_LIB_TASK_PRIORITY` | `ESP3D_USB_LIB_TASK_CORE` |

这三个常量都在 `usb_serial_def.h` 中定义。该任务在 USB 串口服务的整个生命周期内持续运行。它绝不能被饿死——一旦被阻塞，就会延迟设备枚举、断开连接检测和资源清理。

有关并发任务拓扑的完整视图，请参见 [通信传输](Communication_Transports.md)。

---

## 依赖关系图

```mermaid
graph TD
    subgraph This["usb_serial（硬件驱动）"]
        core["usb_serial.cpp"]
        ch9102["ch9102/\nusb_host_ch9102_vcp.c"]
        pl2303["pl2303/\nusb_host_pl2303_vcp.c"]
        stm32["stm32/\nusb_host_stm32_vcp.c"]
    end

    subgraph IDF["ESP-IDF 组件"]
        usb_host["usb/usb_host.h\n（安装/卸载/事件）"]
        cdc_acm["usb/cdc_acm_host.h\n（安装/打开/发送）"]
        usb_phy["esp_private/usb_phy.h\n（PHY 控制）"]
        cdc_common["esp_private/cdc_host_common.h\n（intf_func 钩子）"]
        usb_types["usb/usb_types_ch9.h\n（请求类型掩码）"]
        vcp_builtin["usb/vcp.hpp + vcp_ftdi / vcp_cp210x / vcp_ch34x"]
        freertos["freertos/task.h"]
    end

    subgraph App["应用"]
        client["ESP3DUsbSerialClient\n(serial_transports)"]
    end

    subgraph Log["日志记录"]
        esp3d_log["esp3d_log / esp3d_log_e\n(core_platform)"]
    end

    core --> usb_host
    core --> cdc_acm
    core --> usb_phy
    core --> vcp_builtin
    core --> freertos
    core --> esp3d_log
    core --> ch9102
    core --> pl2303
    core --> stm32

    ch9102 --> cdc_acm
    ch9102 --> cdc_common
    ch9102 --> usb_types

    pl2303 --> cdc_acm
    pl2303 --> cdc_common
    pl2303 --> usb_types

    stm32 --> cdc_acm
    stm32 --> cdc_common
    stm32 --> usb_types

    client --> core
```

### 关键外部依赖

| 头文件 | ESP-IDF 组件 | 用途 |
|---|---|---|
| `usb/usb_host.h` | `usb_host` | 主机库安装、事件分发、设备释放 |
| `usb/cdc_acm_host.h` | `usb_host` | CDC-ACM 类驱动、自定义请求 API |
| `esp_private/usb_phy.h` | `usb_host` | 内部 OTG PHY 生命周期 |
| `esp_private/cdc_host_common.h` | `usb_host` | `cdc_acm_dev_hdl_t` 内部结构，用于 `intf_func` 挂钩 |
| `usb/vcp.hpp` + 各芯片头文件 | `usb_host` | VCP 服务注册表 + FT23x / CP210x / CH34x 驱动 |
| `freertos/task.h` | FreeRTOS | 任务创建、核心绑定、删除 |
| `esp3d_log` | `esp3d_log` 组件 | 结构化日志 — 参见 [logging](esp3d_log.md) |

---

## a14 变更（`main/modules/usb_serial/`）

- **自身应答立即发送。** 收到的消息会经过 `processRxMsg()`，而 `process()` 会先调用 `sendOwnAnswer()`：对本链路上收到的命令给出的长应答（`[ESP400]`、`[ESP0]`、`[ESP740]`……）会立即写出，而不是让 TX 队列溢出。传输层的写入被抽取到 `writeTxMsg()` 中，与 `handle()` 的 TX 排空共用。
- **低内存准入与丢失的行。** 每条收到的行首先经过 `rxAdmit()`（被拒绝的行会被有意丢弃）；分配失败会调用 `esp3d_rx_line_lost()`，未发送给 CNC 的行会调用 `esp3d_tx_line_lost()`（它的 `ok` 永远不会到来，S21）。参见 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) 中的 "Lost Lines, Input Overflow and Resets"。
- 大于传输缓冲区（`ESP3D_USB_SERIAL_TX_BUFFER_SIZE`）的消息会分块发送；写入在拥有 TX 路径的任务上执行（`handle()` 或直接应答路径）。
- 主机（本 OTG 客户端）与设备（新的 USB CDC 设备客户端）共用一个 OTG 控制器，并在构建期互斥；参见 [Communication_Transports.md](Communication_Transports.md)。

---

## 设计说明

### `usb_lib_task` 中的异常处理

`usb_host_lib_handle_events()` 调用被有意包裹在 `try/catch(...)` 中。ESP-IDF USB 协议栈的一个已知问题可能在设备热拔出期间抛出虚假的 C++ 异常。吸收这些异常可以让任务存活下来以便重新连接，而无需重启固件。

### 延迟断开销毁

当 `CDC_ACM_HOST_DEVICE_DISCONNECTED` 触发时，事件到达的是 USB 主机任务上下文 — 而不是拥有 TX 互斥量的应用任务。因此 `handle_event()` 只设置 `_connected = false` 和 `_disconnect_pending = true`。`CdcAcmDevice` 的析构函数稍后由持有 `_tx_mutex` 的 `handle()` 或 `end()` 调用，从而避免与进行中的 `tx_blocking()` 调用产生竞态。

### PHY 所有权

`usb_serial_init()` 通过 `usb_new_phy()` 独占拥有内部 OTG PHY。该句柄保存在模块私有的静态变量 `phy_hdl` 中，直到 `usb_serial_deinit()` 才会释放。向 `usb_host_install()` 传入 `skip_phy_setup = true` 可确保主机库不会重新配置已初始化的 PHY。

### 单实例约束

`usb_host_install()` 在 ESP-IDF 中是全局单例。若未先调用 `usb_serial_deinit()` 就第二次调用 `usb_serial_init()`，将返回 `ESP_ERR_INVALID_STATE`。该模块没有对此做防护；调用方负责正确的生命周期管理。

---

## 构建期启用

USB 串口驱动通过特性标志系统条件编译（参见 [`Build Toolchain`](Build_and_Development_Tools.md)）。控制选项通常是开发板 `CMakeLists.txt` 中的 `USB_SERIAL_SERVICE`。

**平台限制：** USB OTG 主机模式需要 ESP32-S3 内置的 OTG PHY。原版 ESP32 上不可用。在不支持的开发板上启用此特性会导致启动时 PHY 初始化失败。

**与蓝牙互斥：** 在没有 PSRAM 的变体上，由于 RAM 压力，USB 主机协议栈与蓝牙协议栈无法共存。`cmake/sanity_check.cmake` 在构建期强制执行该互斥（完整的约束矩阵参见 [`Hardware Abstraction Layer`](bsp.md)）。

---

## 相关文档

- [bsp_usb_serial.md](bsp_usb_serial.md) — 本模块的 BSP 级组件组视图（同级驱动、开发板初始化钩子）
- [serial_transports.md](Communication_Transports.md) — `ESP3DUsbSerialClient`：消费此驱动的应用层；涵盖连接任务、RX/TX 缓冲、初始化命令序列以及 ping 保活
- [bsp.md](bsp.md) — 完整的硬件抽象层概述与同级驱动组
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 开发板初始化序列与传输选择
- [logging.md](esp3d_log.md) — 本模块各处使用的 `esp3d_log` / `esp3d_log_e` 宏约定


## 设计文档（代码仓库）

- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
