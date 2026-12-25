---
title: "USB CDC 设备模块"
---

# USB CDC 设备模块

## 模块用途与范围

**USB CDC 设备**模块让 PC 通过开发板的原生 USB 端口与其通信（仅 ESP32-S2 / S3）。此时开发板是 USB **设备**：PC 会看到两个 CDC-ACM 串口。它与 [USB 串口](usb_serial.md) 模块正好相反，在后者中开发板是 CNC 控制器 USB-串口芯片的 USB **主机**。

两个层次：

| 层次 | 路径 | 角色 |
|---|---|---|
| 驱动 | `hardware/drivers_usb_device/usb_cdc_device/` | TinyUSB（`espressif/esp_tinyusb ^1`）的唯一所有者：安装、描述符、两个 CDC 接口、RX 回调、底层读 / 写 |
| 客户端 | `main/modules/usb_cdc_device/` | `ESP3DUsbCdcDeviceClient`（`usbCdcDeviceClient`）：一个位于 CDC #0 上的 `ESP3DClient`，拥有自己的任务 |

| CDC 端口 | 常量 | 使用者 |
|---|---|---|
| CDC #0 | `USB_CDC_DEVICE_PORT_COMMAND` | `ESP3DUsbCdcDeviceClient`（本页） |
| CDC #1 | `USB_CDC_DEVICE_PORT_LOG` | 日志后端 5（`main/modules/log/usb_cdc/`，见 [logging_backends](logging_backends.md)） |

客户端有两种角色，由所选的 CNC 输出客户端决定：

| 角色 | 何时 | 行为 |
|---|---|---|
| **命令通道**（默认） | 输出客户端不是 `usb_cdc_device` | PC 终端发送 ESP3D 命令和 G-code，在保持端口打开（DTR）期间获得直接应答，以及 `all_clients` 广播的监视副本。与 telnet `socket_server` 客户端模型相同 |
| **CNC 链路** | `[ESP950]USB-CDC`（输出客户端 `usb_cdc_device`） | USB 主机位于机器一侧。与 `usb_serial` 客户端的契约相同：每次连接发送一次初始化命令、ping / 不活动周期、连接状态、每条 G-code 行都入队（不丢弃观察者副本）。主机必须置起 DTR |

功能标志：`ESP3D_USB_CDC_DEVICE_FEATURE`（来自根选项 `USB_CDC_DEVICE_SERVICE`）。目前使用它的开发板：[ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) 和 [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)。

---

## 架构概述

```mermaid
graph TD
    PC["PC：终端或上位机软件\n两个 CDC-ACM 端口"]

    subgraph DRV["hardware/drivers_usb_device/usb_cdc_device"]
        TUSB["TinyUSB 任务\nesp_tinyusb"]
        RXCB["usb_cdc_device_rx_cb\n仅复制"]
        RING["静态流缓冲区\n1 KB，仅 CDC #0"]
        API["usb_cdc_device_read / write\nusb_cdc_device_connected"]
    end

    subgraph CLI["main/modules/usb_cdc_device"]
        TASK["esp3d_usb_cdc_task\nreadData + handle"]
        CLIENT["ESP3DUsbCdcDeviceClient\nRX / TX 队列"]
    end

    LOG["日志后端 5\nCDC #1"]
    CMD["esp3dCommands"]
    STREAM["ESP3DXStream\ngcode 主机"]

    PC <--> TUSB
    TUSB --> RXCB --> RING
    RING --> API
    API --> TASK
    TASK --> CLIENT
    CLIENT -->|"命令通道：目标流"| CMD
    CLIENT -->|"CNC 链路：目标 all_clients"| STREAM
    CMD -->|"应答 + 监视副本"| CLIENT
    STREAM -->|"G-code，CNC 链路角色"| CLIENT
    CLIENT -->|"writeTxMsg"| API
    LOG --> API
```

---

## 目录结构

```
hardware/drivers_usb_device/usb_cdc_device/
├── CMakeLists.txt          # REQUIRES esp3d_log, PRIV_REQUIRES esp_tinyusb
├── idf_component.yml       # espressif/esp_tinyusb: "^1", idf >= 5.0
├── usb_cdc_device.c
└── usb_cdc_device.h

main/modules/usb_cdc_device/
├── esp3d_usb_cdc_device_client.cpp
└── esp3d_usb_cdc_device_client.h
```

仅当 `USB_CDC_DEVICE_SERVICE=ON` 时，开发板的 `board_config.cmake` 才会将 `hardware/drivers_usb_device` 添加到 `EXTRA_COMPONENT_DIRS`；`main/CMakeLists.txt` 在同一选项下添加 `modules/usb_cdc_device`。

---

## 驱动层（`usb_cdc_device.c`）

编译期保护：若没有 USB OTG 控制器（`SOC_USB_OTG_SUPPORTED`）或 `CONFIG_TINYUSB_CDC_COUNT < 2`，则触发 `#error`。

| 函数 | 行为 |
|---|---|
| `usb_cdc_device_init()` | 幂等。创建静态 RX 流缓冲区（`USB_CDC_DEVICE_RX_BUFFER_SIZE` 1024 字节），使用 NULL 描述符安装 TinyUSB（Kconfig 默认值：乐鑫 VID、TinyUSB PID 方案、来自开发板 sdkconfig 的字符串），总线供电，不监测 VBUS，然后以相同的 RX 回调初始化 CDC #0 和 CDC #1。运行时从不卸载 |
| `usb_cdc_device_connected(port)` | `tud_ready()`（已枚举，未挂起）**且** `tud_cdc_n_connected(port)`（DTR 已置位） |
| `usb_cdc_device_read(port, buf, len, timeout_ms)` | 仅 CDC #0：读取流缓冲区，最多等待 `timeout_ms` 以获取第一个字节。其他端口返回 0 |
| `usb_cdc_device_write(port, data, len, timeout_ms)` | 若端口未连接则立即返回 0。使用 `tinyusb_cdcacm_write_queue()` 入队，通过非阻塞的 `tinyusb_cdcacm_write_flush(itf, 0)` 推送；当 TX FIFO 已满时，等待一个 tick 并重试，直到 `timeout_ms` 超时或断开连接。返回已入队的字节数（可能发生部分写入） |
| `usb_cdc_device_rx_overruns()` | CDC #0 上因流缓冲区已满而丢失的字节数 |

RX 回调（TinyUSB 任务上下文）：以 64 字节为单位读取，直到接口为空；CDC #0 的字节以非阻塞方式写入流缓冲区（超出部分计为溢出）；CDC #1 的输入被读取并丢弃，以免主机停滞。回调中不分配内存、不阻塞、不记录日志。

**USB PHY 归属。** 一旦安装 TinyUSB，它便独占 USB PHY：USB-Serial-JTAG 和 esptool 自动复位失效，刷写需要 BOOT + RESET。因此开发板的 `sdkconfig.usb_cdc_device` 设置了 `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`（主控制台仍位于 UART0；控制台绝不会路由到 TinyUSB 端口）。

---

## 客户端层（`ESP3DUsbCdcDeviceClient`）

### Lifecycle

| 调用方 | 时机 | 调用 |
|---|---|---|
| `ESP3DX::begin()`（`main/core/esp3d_x.cpp`） | 在 `esp3dXstream.begin()` 之后，若客户端尚未启动 | 将 `esp3d_usb_cdc_on` 设为 ON → `usbCdcDeviceClient.begin()`；OFF → 仅执行 `usb_cdc_device_init()`（日志端口 CDC #1 继续工作）。失败不会导致启动失败 |
| `ESP3DXStream`（`main/modules/gcode_host/esp3d_x_stream.cpp`） | 输出客户端为 `usb_cdc_device` | 无论 `[ESP935]` 如何设置都调用 `begin()`；输出客户端变更时调用 `end()` |
| `[ESP935]ENABLE` | 客户端未启动 | 先存储 ON，然后调用 `begin()` |
| `[ESP935]CLOSE` | | 在应答发送之后调用 `end()`（这样 USB 端口上的终端也能收到它） |

`begin()`：先调用 `end()`，接着 `usb_cdc_device_init()`、RX 队列上限 4096 字节、RX / TX 互斥量，然后创建任务 `esp3d_usb_cdc_task`（`ESP3D_USB_CDC_DEVICE_TASK_SIZE`、`_PRIORITY`、`_CORE` 取自开发板的 `tasks_def.h`：4096 字节、5，在 1.47" 开发板上为核心 0）。每条失败路径都会销毁已创建的内容。

`end()`：停止任务循环，清空两个队列，最多等待 1 秒让任务退出（超时后强制删除），然后销毁互斥量。若由客户端自身的任务调用（即由该任务自己处理的命令），则不会等待：循环会看到 `_isRunning == false` 并退出。TinyUSB 驱动仍保持安装状态。

### 任务循环

```mermaid
flowchart TD
    LOOP["esp3d_usb_cdc_task"] --> RD["readData()"]
    RD --> SES{"connected != _session?"}
    SES -->|是| SC["sessionChanged()"]
    SES -->|否| READ
    SC --> READ["usb_cdc_device_read\n64 字节，等待 10 毫秒"]
    READ --> OVR{"有新的溢出？"}
    OVR -->|是| LOST["警告 + esp3d_rx_buffer_lost()"]
    OVR -->|否| CON
    LOST --> CON{"已连接？"}
    CON -->|否| HD
    CON -->|是| LINE["组装数据行\n推入 RX 队列"]
    LINE --> HD["handle()\n1 条 RX 消息，最多 8 条 TX 消息\nCNC 链路保活"]
    HD --> LOOP
```

### 行组装（`readData()`）

- 静态缓冲区 `_line[ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE + 1]`（在 1.47" 开发板上为 512）：RX 路径中不做任何分配。
- 一行以 `\n` 或 `\r` 结束，或在缓冲区满时结束。单独的结束字符（`\r\n` 的后半部分、空行）会被跳过。
- 没有结束字符的不完整行在空闲 1500 ms 后（`RX_FLUSH_TIME_OUT`）被推送，与 telnet 的做法相同。
- **仅命令通道：**位于行**开头**的实时字节（见 `esp3d_rx_is_line_start_realtime()`：`?` `!` `~` `0x18`、任何 ≥ `0x80` 的字节、目标列表）会立即作为单字节的实时 + 高优先级消息推送（绕过 gcode host 队列，见 `docs/architecture/esp3d_message_priority_system.md`）。在行内部它仍作为数据处理（命令或密码可能包含 `!` 或 `?`）。在 CNC 链路角色中，这些字节是控制器输出，绝不是命令。
- 只有在会话中（DTR 已置起）才接受命令。
- 驱动溢出（静态环形缓冲区已满而堆可能仍有余量）属于溢出模型的 B 类（[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）：`esp3d_rx_buffer_lost(usb_cdc_device)` 会清除该来源已入队的命令；在 CNC 链路上会复位流程并停止数据流（丢失的应答可能是一个 `ok`）。

### RX 消息路由（`pushMsgToRxQueue()`）

1. 在任何分配之前先做低内存准入检查（`rxAdmit()`）：被拒绝的行会被有意丢弃。
2. 身份验证（仅当 `ESP3D_AUTHENTICATION_FEATURE` 且未设置 `ESP3D_DISABLE_SERIAL_AUTHENTICATION_FEATURE` 时，且仅命令通道）：每一行都会经过 `esp3dCommands.checkCommandChannelLine(_authLevel, ...)`。访客只能发送 ESP 命令；被拒绝的行会得到 `error: authentication required, use [ESP500] pwd=<password>`。该级别会一直保持，直到端口关闭、`[ESP500]LOGOUT`（`logout()`）或密码错误为止。
3. 消息目标：命令通道上为 `stream`；CNC 链路上为 `all_clients`（像串口客户端一样广播控制器输出，因此 gcode host 和各控制台都能收到）。来源 `usb_cdc_device`，类型 `unique`。
4. RX 队列已满：立即处理较早的消息直到有空间，然后重试一次；最终失败会调用 `esp3d_rx_line_lost()`。

### TX 路径

- `process(msg)`：
  - 对在此端口输入的命令的应答会立即发送（`sendOwnAnswer()`），较长的应答会溢出队列；
  - **CNC 链路**：按优先级入队，绝不因长度而丢弃（gcode host 的流控限制了数据量）；队列失败会调用 `esp3d_tx_line_lost()`；
  - **命令通道，访客**：只接受来自 `command` 来源的应答，没有机器数据流或其他监视副本；
  - **命令通道**：当监视副本会超出 TX 队列上限时被丢弃（观察者策略，与 telnet 相同），并计数，最多每秒报告一次（`USB CDC terminal too slow: N message(s) dropped`）。
- `writeTxMsg()`：`usb_cdc_device_write(CDC #0, ..., 100 ms)`。在 CNC 链路上，部分写入（主机停止读取、端口关闭）会调用 `esp3d_tx_line_lost()`：流程复位、数据流停止，绝不会静默截断 G-code 行。
- `esp3dCommands`（`main/core/esp3d_commands.cpp`）：当有终端连接时，`all_clients` 广播会被复制给此客户端，绝不复制回其来源，且当 `usb_cdc_device` 是 CNC 输出时绝不复制（否则副本会作为 G-code 到达控制器）。

### 会话（`sessionChanged()`）

`usb_cdc_device_connected(CDC #0)` 的变化（DTR 置起 / 取消、拔出、挂起）会启动一个干净的会话：丢弃不完整的行，身份验证恢复为访客。

| 角色 | 端口打开 | 端口关闭 |
|---|---|---|
| 命令通道 | 欢迎文本**仅在开发版本中**（`ESP3D_LOG`）：打开端口的主机软件不应收到未经请求的文本 | TX 队列清空 |
| CNC 链路 | 活动定时器复位，发送初始化命令，`connection_status` = `"C"`（当控制器应答初始化命令时 `server_status` 变为 `"C"`）。无欢迎文本 | TX 队列清空，`connection_status` 和 `server_status` = `"?"` |

### CNC 链路保活（`handle()`，仅显示版本）

取值与 `usb_serial` 客户端相同，因为 USB 主机可能在其后方的机器已经失效时仍保持端口打开：

| 常量 | 取值 | 动作 |
|---|---|---|
| `CNC_PING_INTERVAL` | 10 s 未收到数据 | `esp3dGcodeHandler.sendPingCommand()` |
| `CNC_INACTIVITY_TIMEOUT` | 30 s 未收到数据（grblHAL 归零周期：若归零超时设置更长则以其为准，`gcodeHostService.linkSilenceTimeoutMs()`） | `connection_status` 和 `server_status` = `"?"`，重新武装初始化命令；下一次收到数据时再次发送 |

`sendInitCommand()` 在每次连接时把 `esp3dGcodeHandler.getInitCommand()` 直接写入 TX 队列（不经过 gcode 主机）；空的初始化命令会被跳过。

---

## 配置

| 项目 | 位置 | 值 / 规则 |
|---|---|---|
| `USB_CDC_DEVICE_SERVICE` | 根目录 `CMakeLists.txt` | 默认为 `OFF`；在 1.47" 开发板变体中为 ON |
| 构建规则 | `cmake/sanity_check.cmake` | 仅支持 ESP32-S2 / S3 目标；开发板必须显式启用（`BOARD_USB_CDC_DEVICE_SUPPORTED`，USB 连接器接在原生 GPIO19/20 上且这些引脚空闲）；与 `USB_SERIAL_SERVICE` 互斥（主机与设备共用一个 OTG 控制器）；`ESP3D_LOG_BACKEND=5` 需要它 |
| sdkconfig | 开发板的 `sdkconfig.usb_cdc_device` | 在首次配置时追加（要切换需清空构建目录）；`TINYUSB_CDC_COUNT=2`，CDC RX / TX 缓冲区 512，任务运行在核心 0，secondary console 为 NONE |
| `esp3d_usb_cdc_on` | NVS 设置，默认 `1`（ON） | 开机时启用命令通道；`[ESP935]`，也可用 `[ESP400]` / `[ESP401]` 编辑 |
| `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE`、`_TASK_SIZE`、`_TASK_PRIORITY`、`_TASK_CORE` | 开发板的 `tasks_def.h` | 在 1.47" 开发板上为 512 / 4096 / 5 / 0 |

---

## 命令与状态

| 命令 / 输出 | 作用 |
|---|---|
| `[ESP935]` | 显示 `ENABLED` / `DISABLED` 以及 `Connected` / `Not connected` |
| `[ESP935]ENABLE` | 存储 ON 并立即启动客户端 |
| `[ESP935]DISABLE` | 存储 OFF：从下次开机起客户端保持停止（驱动仍为日志端口安装） |
| `[ESP935]CLOSE` | 停止客户端，直到下次开机或执行 `ENABLE` |
| `[ESP950]USB-CDC` | 选择 USB CDC 设备作为 CNC 输出客户端 |
| `[ESP420]` | `usb_cdc`：`ON (connected)`、`ON (not connected)` 或 `OFF` |
| `[ESP500]LOGOUT` | 调用 `usbCdcDeviceClient.logout()` |
| mDNS TXT | `usb-cdc=enabled`（与 `usb` 相同的槽位，参见 [mdns](mdns.md)） |
| Small UI | 当没有 WiFi / BT 链路活动且已连接终端时，远程链路图标显示 **USB**（`ESP3DSmallUi`） |

命令参考请参见 [esp3d_commands](esp3d_commands.md)。

---

## 设计说明

- **RX 路径中不分配内存**：驱动环形缓冲区和行缓冲区都是静态的；只有在通过低内存准入检查之后才分配 `ESP3DMessage`。
- **写入有上限**：即使某个终端保持端口打开却不读取，客户端任务每条消息的阻塞时间也不会超过 `TX_TIMEOUT_MS`（100 ms），并且每次循环最多发送 8 条 TX 消息，以便继续处理 RX。
- **1 KB 驱动环形缓冲区**：可容纳多行键入或粘贴的命令。从 PC 批量传输 G-code 不是该命令通道的目标。
- **全局驱动生命周期**：TinyUSB 只安装一次并保持安装状态；`end()` 仅停止客户端。

---

## 相关文档

- [Communication_Transports](Communication_Transports.md) — 所有传输方式，共享约定
- [usb_serial](usb_serial.md) — USB 主机（OTG）传输
- [logging_backends](logging_backends.md) — CDC #1 上的日志后端 5
- [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — "Native USB Device"
- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md)、[esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md) — 使用它的开发板

## 设计文档（仓库）

- [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
