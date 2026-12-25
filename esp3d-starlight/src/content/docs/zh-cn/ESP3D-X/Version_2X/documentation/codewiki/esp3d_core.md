---
title: "esp3d_core"
---

# esp3d_core

`esp3d_core` 模块是 ESP3D-X 固件的基础层。它负责固件的引导启动生命周期、全部持久化设置、模块间消息总线、`[ESP...]` 命令分发器、硬件抽象层、LVGL 显示工具（包括屏幕快照）、系统级诊断消息历史，以及一组内存安全的字符串辅助函数。其他所有模块都依赖在此定义的服务。

---

## 目录

1. [架构概述](#架构概述)
2. [组件](#组件)
   - [ESP3DX — 引导启动](#esp3dx--引导)
   - [ESP3DSettings — NVS 持久化设置](#esp3dsettings--nvs-持久化设置)
   - [ESP3DJsonSettings — INI / JSON 配置解析器](#esp3djsonsettings--ini--json-配置解析器)
   - [ESP3DClient 与 ESP3DMessage — 消息总线](#esp3dclient-与-esp3dmessage--消息总线)
   - [ESP3DCommands — 命令分发器](#esp3dcommands--命令分发器)
   - [esp3d_hal / Esp3dTimout — 硬件抽象](#esp3d_hal--esp3dtimout--硬件抽象)
   - [LVGL 工具 — 快照与定时器控制](#lvgl-工具--快照与定时器控制)
   - [系统消息历史](#系统消息历史)
   - [esp3d_string — 字符串工具](#esp3d_string--字符串工具)
3. [组件依赖关系图](#组件依赖关系图)
4. [初始化顺序](#初始化顺序)
5. [消息总线数据流](#消息总线数据流)
6. [设置系统流程](#设置系统流程)
7. [快照捕获流程](#快照捕获流程)
8. [内存与线程安全约束](#内存与线程安全约束)
9. [关键类型参考](#关键类型参考)
10. [相关文档](#相关文档)

---

## 架构概述

```mermaid
graph TB
    subgraph esp3d_core["esp3d_core - 核心平台与基础设施"]
        direction TB
        ESP3DX["ESP3DX\n启动生命周期"]
        Settings["ESP3DSettings\n基于 NVS 的设置"]
        JsonSettings["ESP3DJsonSettings\nINI / JSON 配置解析器"]
        Client["ESP3DClient\n消息队列（RX/TX）"]
        Message["ESP3DMessage\n消息载体结构体"]
        Commands["ESP3DCommands\n[ESP...] 命令分发器"]
        HAL["esp3d_hal\nHAL · 时序 · Esp3dTimout"]
        LvglUtils["esp3d_lvgl\n快照 · 定时器暂停/恢复"]
        SysMsg["系统消息历史\n环形缓冲区 + 日志钩子"]
        StringUtils["esp3d_string\n字符串辅助函数（线程局部）"]
    end

    entry_point["entry_point\nmain/main.cpp"] -->|"ESP3DX::begin()"| ESP3DX
    ESP3DX --> Settings
    ESP3DX --> Client
    ESP3DX --> Commands

    Commands --> Settings
    Commands --> Client
    Client --> Message

    LvglUtils -->|"快照 → sd"| Storage["存储与配置\n(esp3d_sd)"]
    SysMsg -->|"set_value()"| Values["values\nESP3DValues"]
    SysMsg -->|"日志钩子"| Log["esp3d_log"]

    Commands -->|"ESP900/ESP901/..."| CNCModules["CNC / 传输模块"]
    Settings -->|"读/写 NVS"| NVS[("NVS 闪存")]
    JsonSettings -->|"INI 文件"| FlashFS[("闪存文件系统 / SD")]
```

---

## 组件

### ESP3DX — 引导

**文件：** `main/core/includes/esp3d_x.h`

`ESP3DX` 是整个固件唯一的顶层生命周期管理者。它只被实例化一次（`main/main.cpp → app_main`），并且仅暴露两个方法：

| 方法 | 描述 |
|--------|-------------|
| `begin()` | 按依赖顺序初始化所有子系统（见下文） |
| `end()` | 存根，返回 `true`（不会关闭任何内容） |

该类被标记为 `final`——它不打算被子类化。它充当组合根：关于内部启动顺序的任何细节都不会泄漏到其他模块。

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX
    participant S as ESP3DSettings
    participant V as ESP3DValues
    participant UI as UI（esp3dXui / esp3dSmallUi）
    participant ST as esp3dXstream
    participant N as esp3dXnetwork

    main->>X: begin()
    X->>X: 记录复位原因，nvs_flash_init()，board_init()
    X->>S: 校验 NVS 结构（若无效则重置为默认值）
    X->>X: 可选服务：声音、Lua、传感器、USB 串口、摄像头
    X->>X: 闪存文件系统 + SD，检测待处理的更新（暂不执行）
    X->>V: initialize()
    X->>UI: 翻译 + UI 任务（或 Small UI 仪表盘）
    X->>X: 以无界面方式或由界面驱动执行更新，然后重启
    X->>ST: begin() - CNC 输出客户端与 gcode 主机
    X->>X: USB CDC 设备客户端（PC 命令，启用时）
    X->>N: begin() - WiFi / BT
    X-->>main: 成功
```

关于当前顺序的说明：

- **复位原因**会故意以错误级别记录日志（在任何日志级别下都可见）。
- 在有显示屏的情况下，**意外的**复位原因还会作为错误添加到屏幕系统消息历史中，即 `Unexpected reboot: <reason>`（`UIManager::initialize()`），以便在 `esp3d_log` 被编译移除的生产版本中也能读取。正常启动不会上报：上电、复位引脚、`esp_restart()`、深度睡眠唤醒、USB / JTAG 复位（刷写或调试工具）。典型情况：`BROWNOUT` = 供电电压下降（USB 集线器/线缆供电不足、电池电量低），而非固件缺陷。
- 待处理的更新（固件、配置、资源、资源补丁）仅在 UI 启动前被**检测**到；在有显示屏的情况下，更新界面会在第一帧渲染后运行它（`waitFirstFrameRendered()`）；在没有显示屏的情况下，它仅以日志方式运行。Small UI 层级没有更新界面：它通过 `update_progress` / `update_status` 值显示进度。
- **USB CDC 设备**（`ESP3D_USB_CDC_DEVICE_FEATURE`）：当它不是 CNC 输出时，CDC #0 上的 PC 命令客户端会在流之后启动；失败不会导致启动失败。`[ESP935]DISABLE` 会让客户端保持停止，但驱动仍保持安装（CDC #1 上的日志端口仍可工作）。当它是 CNC 输出时（`[ESP950]USB-CDC`），流已经启动了它。
- `esp3d_heap_milestone()` 在每个阶段之后记录堆内存（`after_nvs_board`、`after_fs`、`after_lvgl_ui`、`after_gcode_stream`、`before_network_task`、`boot_complete`）。

> 有关 `app_main` 的上下文，请参阅 [entry_point.md](entry_point.md)。

---

### ESP3DSettings — NVS 持久化设置

**文件：** `main/core/includes/esp3d_settings.h`

`ESP3DSettings` 将所有固件配置存储在 ESP-IDF 的非易失性存储器（NVS）中。它是所有持久化状态的**唯一真实来源**——没有其他模块直接写入 NVS。

#### 设计原则

- **类型安全访问**——每种类型（`byte`、`uint32`、`string`、`IP`）都有独立的读/写方法。
- **线程安全写入**——`pthread_mutex_t` 对 NVS 的写入+提交序列以及 `reset()` 进行串行化。读取是无锁的，因为 NVS 本身内部是线程安全的，返回的要么是已提交的旧值，要么是已提交的新值，绝不会读到撕裂的值。
- **架构版本控制**——`checkSchemaVersion()` 在固件升级后检测过时的 NVS 布局，并触发重置为默认值。`reset()` 本身会在默认值存储后写入架构版本：如果没有它，下一次启动会看到版本 0（主版本不匹配）并再次重置，从而丢失自首次重置以来更改的每一项设置（例如在闪存擦除后首次启动时选择的输出客户端）。
- **校验**——每个公共写入在触及 NVS 之前都会先经过校验方法把关。与构建相关的规则示例：
  - `esp3d_radio_mode` 仅接受构建中编译进去的无线模式（off、WiFi STA / AP / setup AP、BT 串口、BLE）；`esp3d_fallback_mode`（WiFi 构建）仅接受 off、STA、setup AP、limited AP 和 BT 串口；
  - 点动步长/进给速度列表（`esp3d_<axis>_jog_steps` / `_jog_feedrates`）除数字外还接受 `mm` / `in` 分段标签（不区分大小写），参见 [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)；
  - `esp3d_jog_wheel_sensitivity`（编码器构建、CNC 目标）接受 0–100（0 = 经典点动步长）。
- **IP 设置**——`readUint32()` 在 WiFi 构建中也会读取 `ip_t` 设置（并在失败时返回默认 IP）；设置 API 过去对它们会返回错误的值。

#### 设置索引

设置在 `ESP3DSettingIndex` 中枚举（由 `.inc` X-macro 文件生成）。这使得头文件保持简短，同时允许特定于开发板的目标设置扩展该枚举，而无需修改共享代码。

```mermaid
classDiagram
    class ESP3DSettingDescription {
        +ESP3DSettingIndex index
        +const char* nvs_key
        +ESP3DSettingType type
        +uint16_t size
        +const char* default_val
        +const char* ini_section
        +const char* ini_key
    }

    class ESP3DSettings {
        +bool begin()
        +uint8_t readByte(index)
        +uint32_t readUint32(index)
        +const char* readString(index, buf, len)
        +bool writeByte(index, value)
        +bool writeUint32(index, value)
        +bool writeString(index, value)
        +bool isValidStringSetting(value, index)
        +bool reset()
        -pthread_mutex_t _mutex
        -bool writeByte_nolock(index, value)
        -bool writeUint32_nolock(index, value)
    }

    ESP3DSettings --> ESP3DSettingDescription : 使用表
    ESP3DSettings --> NVS : 读/写
```

#### 设置类型

| `ESP3DSettingType` | 存储 | 说明 |
|--------------------|---------|-------|
| `byte_t`           | 1 字节  | 枚举、标志位 |
| `integer_t`        | 4 字节 | 端口号、波特率 |
| `string_t`         | 可变| SSID、主机名、密码 |
| `ip_t`             | 4 字节 | IP 以 `uint32_t` 存储 |
| `float_t`          | ≤15 字符 | 以 ASCII 字符串存储 |
| `mask` / `bitsfield` | 可变 | 功能标志位 |

#### 全局实例

```cpp
extern ESP3DSettings esp3dXsettings;
```

---

### ESP3DJsonSettings — INI / JSON 配置解析器

**文件：** `main/core/includes/esp3d_json_settings.h`

`ESP3DJsonSettings` 从 INI 风格的配置文件（存储在 flash 或 SD 上）中读写 section/key 值。它由**更新服务**使用，以便在不进行完整刷写的情况下，应用用户提供的配置文件中的设置。

| 方法 | 说明 |
|--------|-------------|
| `readString(section, key)` | 返回 `[section] key =` 对应的字符串值 |
| `writeString(section, key, value)` | 将值持久化写入文件 |

`pthread_mutex_t` 在 `readString` 和 `writeString` 的整个执行期间保护内部解析状态（`_value`、`_valueIndex`）——遍历文件时必须持有该互斥锁，否则两个任务可能会破坏共享的解析器状态。

`ESP3DParseError` 向调用方返回结构化的失败原因，而不是简单的布尔值。

```cpp
extern ESP3DJsonSettings esp3dXJsonSettings;
```

> 相关内容：[存储与配置模块](Storage_and_Configuration.md)（更新服务使用它来应用来自 SD 的 INI 补丁）。

---

### ESP3DClient 与 ESP3DMessage — 消息总线

**文件：** `main/core/includes/esp3d_client.h`

这两个类型是固件中所有模块间通信的骨干。每一种传输方式（串口、BT、USB、Socket、WebSocket）以及每一个产生或消费数据的服务都继承自 `ESP3DClient`。

#### ESP3DMessage

在组件之间传递的单个携带数据的报文：

```cpp
struct ESP3DMessage {
    uint8_t*                 data;
    size_t                   size;
    ESP3DClientType          origin;       // Sender identity
    ESP3DClientType          target;       // Intended receiver
    ESP3DAuthenticationLevel authentication_level;
    ESP3DRequest             request_id;   // HTTP request handle or numeric ID
    ESP3DMessageType         type;         // head | core | tail | unique
    ESP3DMessagePriority     priority;     // normal → back of queue; high → front
};
```

- `origin` / `target` 使用 `ESP3DClientType`（一个包含所有传输方式/服务类型的枚举）。
- `type` 支持多段流式传输：`head` 开启一个响应，`core` 承载负载数据块，`tail` 结束该响应，`unique` 是一条自包含的消息。
- **优先级**：`high` 消息会通过 `addFrontTxData()` 被推入 TX 队列的**最前端**，使它们先于队列中的普通消息立即被分发。

#### ESP3DClient

双向队列管理器。每个具体的传输层都继承自它：

```mermaid
classDiagram
    class ESP3DClient {
        +bool addRxData(msg)
        +bool addTxData(msg)
        +bool addFrontTxData(msg)
        +bool enqueueTxByPriority(msg)
        +ESP3DMessage* popRx()
        +ESP3DMessage* popTx()
        +bool clearRxQueue()
        +bool clearTxQueue()
        +size_t getRxMsgsCount()
        +size_t getTxMsgsCount()
        +static ESP3DMessage* newMsg(...)
        +static void deleteMsg(msg)
        +static ESP3DMessage* copyMsg(msg)
        -deque~ESP3DMessage*~ _rx_queue
        -deque~ESP3DMessage*~ _tx_queue
        -pthread_mutex_t* _rx_mutex
        -pthread_mutex_t* _tx_mutex
        -size_t _rx_max_size
        -size_t _tx_max_size
    }

    class ESP3DSerialClient { }
    class ESP3DBTSerialClient { }
    class ESP3DSocketClient { }
    class ESP3DWebsocketClient { }

    ESP3DClient <|-- ESP3DSerialClient
    ESP3DClient <|-- ESP3DBTSerialClient
    ESP3DClient <|-- ESP3DSocketClient
    ESP3DClient <|-- ESP3DWebsocketClient
```

> 传输层实现请参见 [Communication_Transports.md](Communication_Transports.md)。

#### 队列调度规则

```mermaid
flowchart LR
    Producer -->|"普通优先级"| BackOfQueue["TX 队列\n（后）"]
    Producer -->|"高优先级"| FrontOfQueue["TX 队列\n（前）"]
    FrontOfQueue --> Dispatcher
    BackOfQueue --> Dispatcher
    Dispatcher -->|"popTx()"| Transport
```

- 每个客户端的最大队列大小通过 `setRxMaxSize()` / `setTxMaxSize()` 设置（默认为 1024 字节）。
- `purgeRxByOrigin()` / `purgeTxByOrigin()` 允许在某个传输层断开连接时进行选择性清除。
- `addRxData()` / `addTxData()` 捕获 deque 抛出的 `std::bad_alloc`，并记录总空闲内存与最大块。

#### 低内存准入保护

每个传输层都会在其 `pushMsgToRxQueue()` 中调用 `ESP3DClient::rxAdmit(origin, data, size)`，**且在任何内存分配之前**。阈值（`main/core/esp3d_client.cpp`）：预留 6144 B 空闲 / 最大块 2048 B；CNC 链路的硬性下限为 3072 / 1024 B。

| 来源 | 堆内存高于预留值 | 低于预留值 | 低于 CNC 硬性下限 |
|---|---|---|---|
| CNC 链路（输出客户端） | 准入 | 仅准入关键行（`ok`、`error`、`ALARM:`、`Grbl…` 横幅、`<…>` 状态报告）；回显、`[MSG:…]`、`[GC:…]` 被跳过 | 关键行也被拒绝：内存饱和（溢出） |
| 其他任何输入 | 准入 | 拒绝；若处于突发中（前一行 < 500 ms）或 1 秒内第 3 次拒绝 → 溢出，否则仅丢弃该行（孤立丢弃） | — |

溢出（`esp3d_rx_overflow_raise()`）会**关闭输入**：除 CNC 链路外的所有输入都会被拒绝，直到 Restart / Recover（`esp3d_rx_input_reopen()`）为止，单条安全实时命令（`! ~ ? 0x18 0x85`，`esp3d_rx_is_safety_realtime()`）除外。同一文件中还包含由 gcode 主机任务读取的其他免分配丢行标志：`esp3d_rx_line_lost()` / `esp3d_rx_buffer_lost()`（准入后丢行，按来源区分）、`esp3d_tx_line_lost()`（发给控制器的行未发送）。主机端的响应：[CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) "Lost Lines, Input Overflow and Resets"；设计文档：[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3。

---

### ESP3DCommands — 命令分发器

**文件：** `main/core/includes/esp3d_commands.h`

`ESP3DCommands` 解析并路由从任意传输层收到的 `[ESPNNN]` 命令。它是通过 ESP3D 命令集进行所有固件配置与控制的统一入口。

#### 分发流程

```mermaid
flowchart TD
    RX["来自任意传输层的\nESP3DMessage"] --> Check{"is_esp_command()"}
    Check -->|"否"| GCode["转发至 GCode 主机"]
    Check -->|"是"| Auth{"认证\n级别检查"}
    Auth -->|"失败"| AuthErr["dispatchAuthenticationError()"]
    Auth -->|"通过"| Exec["execute_internal_command(cmd, pos, msg)"]
    Exec --> Handler["ESP0 … ESP950\n专用处理程序"]
    Handler --> Dispatch["dispatch() → 目标客户端 TX 队列"]
```

- `is_esp_command()` 扫描消息缓冲区以查找 `[ESP` 前缀。
- `get_param()` / `hasTag()` 从命令字符串中提取命名参数。
- `dispatch()` 被重载，可接受原始缓冲区、C 字符串或完整的 `ESP3DMessage*`。
- `dispatchAnswer()` 格式化 JSON 或纯文本响应消息。
- `_lastESP3DCmdOrigin` 仅在发送该命令的**同一传输通道**上吞掉末尾的 `\n`/`\r`——防止串口上多出的换行符因为一条 BT 命令而被静默丢弃。
- `checkCommandChannelLine(level, msg, size)`（认证版本构建）为没有会话记录的命令通道把关——UART0 控制台和 USB CDC 设备客户端保留各自的 `level`。ESP 命令上的 `pwd=` 会设置级别（密码错误则为 guest）；在其他行上它只能以 guest 身份登录。当级别为 guest 且该行不是 ESP 命令时，该行会被拒绝。参见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) §2.2。
- **CNC 行的串口调试回显**（当串口不是输出客户端时）：来自 socket / WebSocket 客户端的状态报告 `<…>` 不会回显（它们大约每 200 ms 到达一次），除非它是对最近一秒内在串口控制台上输入的 `?` 的应答；只有当空行结尾出现在一条被跳过的行之后时才会被跳过（FluidNC 发送 `\r\n`，被传输层拆成了两部分）。
- `ESP3DClientType::usb_cdc_device`（18）是原生 USB CDC 设备客户端（`ESP3D_USB_CDC_DEVICE_FEATURE`）：`dispatch()` 将其路由到 `usbCdcDeviceClient.process()`，并在该客户端未启动时拒绝该消息。

#### 命令范围概述

| 范围 | 区域 |
|-------|------|
| ESP0 | 帮助 / 命令列表 |
| ESP100–ESP115 | 无线电与网络设置（STA / AP、IP、主机名、无线电模式、`[ESP109]` 从设置回退模式重新加入 STA） |
| ESP120–ESP135 | HTTP、socket 服务器、CNC-over-IP 客户端（TCP socket / WebSocket） |
| ESP140 | 时间 / NTP |
| ESP160–ESP190 | WebSocket 服务器、摄像头、WebDAV |
| ESP200–ESP216 | SD 卡、传感器、屏幕状态输出、显示快照 |
| ESP250–ESP290 | 声音、亮度、方向、主题、延时 |
| ESP300–ESP301 | Lua 脚本（运行、状态 / 控制） |
| ESP400–ESP460 | 设置、AP 扫描、状态（`[ESP420]`，含构建变体）、LVGL 内存池、`[ESP444]` RESET / RESTART / FACTORY（启动到出厂应用）、ESP3D 与 CNC-over-IP 发现（mDNS）、界面语言 |
| ESP500–ESP555 | 认证 / 密码 |
| ESP600–ESP610 | 推送通知 |
| ESP700–ESP800 | Flash / SD / 全局文件系统、文件流及其脚本、固件版本 |
| ESP900–ESP950 | 串口与 USB 串口、蜂鸣器、原生 USB CDC 设备客户端（`[ESP935]`）、默认输出客户端（`[ESP950]`，含 `USB-OTG` / `USB-CDC`） |

> 单个命令的实现位于 [esp3d_commands.md](esp3d_commands.md)。

#### 全局实例

```cpp
extern ESP3DCommands esp3dCommands;
```

### esp3d_hal / Esp3dTimout —— 硬件抽象

**文件：** `main/core/includes/esp3d_hal.h`

`esp3d_hal` 命名空间封装了 FreeRTOS 的时序原语，使固件的其余部分不必直接调用 ESP-IDF 的 tick API。

| 函数 / 类 | 说明 |
|-----------------|-------------|
| `esp3d_hal::millis()` | 自启动以来的毫秒数（`int64_t`） |
| `esp3d_hal::micros()` | 自启动以来的微秒数（`int64_t`） |
| `esp3d_hal::seconds()` | 自启动以来的秒数（`int64_t`） |
| `esp3d_hal::getEfuseMac()` | 唯一的 64 位芯片 MAC 地址 |
| `esp3d_hal::wait(ms)` | 阻塞延时 —— 最小值为 `ESP3D_MINIMAL_WAIT`（10 ms = 100 Hz 下的 1 个 FreeRTOS tick）。`wait(0)` = 纯 `taskYIELD()`。小于一个 tick 的值只会让出执行权并记录一条错误日志（tripwire） |
| `esp3d_hal::resetReason()` | 上一次复位的可读原因（上电、外部引脚、软件重启、PANIC、中断 / 任务 / 其他看门狗、深度睡眠、BROWNOUT、SDIO）。在启动时记录，并由 `[ESP420]` 调试命令报告，用于区分线缆 / 供电问题与崩溃或看门狗 |
| `Esp3dTimout` | RAII 超时对象 |

#### `Esp3dTimout`

```cpp
class Esp3dTimout final {
public:
    Esp3dTimout(int64_t timeout);   // timeout in milliseconds
    bool isTimeout();               // true if elapsed > timeout
    void reset();                   // restart the timer
};
```

**典型用法：**

```cpp
Esp3dTimout t(5000); // 5-second timeout
while (!t.isTimeout()) {
    if (done()) { break; }
    esp3d_hal::wait(ESP3D_MINIMAL_WAIT);
}
```

#### 等待常量

| 常量 | 值 | 含义 |
|----------|-------|---------|
| `ESP3D_MINIMAL_WAIT` | 10 ms | 最短的真实休眠（1 个 FreeRTOS tick） |
| `ESP3D_ONLY_YIELD` | 0 ms | 纯让出 — 无延迟，不喂 IDLE 任务 |

---

### LVGL 工具 — 快照与定时器控制

**文件：** `main/core/esp3d_lvgl.cpp`、`main/core/includes/esp3d_lvgl.h`

这些工具将 LVGL 显示引擎与固件的其余部分连接起来，用于两个特定需求：在截图前**暂停所有 LVGL 定时器**，以及**捕获全屏快照**并保存为 SD 卡文件。

> ⚠️ 所有 LVGL 操作都在 **Core 1** 上的 LVGL 任务中运行。这些工具绝不能在没有适当同步的情况下，从高频 ISR 或非 LVGL 任务中调用。

#### 定时器管理

| 函数 | 描述 |
|----------|-------------|
| `lv_timer_pause_all()` | 遍历所有活动的 LVGL 定时器并逐个暂停；保存它们的句柄（最多 `MAX_TRACKED_TIMERS = 32` 个）。幂等 — 在已暂停的状态下调用也是安全的。 |
| `lv_timer_resume_all()` | 仅恢复上一次调用所暂停的定时器；恢复前用 `lv_timer_is_valid()` 校验每个句柄。 |
| `lv_timer_is_valid(timer)` | 扫描 LVGL 定时器列表，以验证某个句柄是否仍然有效。 |

#### 快照功能（`ESP3D_SNAPSHOT_FEATURE`）

一个受互斥锁保护的状态机，把每个 LVGL flush 回调的像素捕获为 SD 卡上的二进制文件：

```mermaid
stateDiagram-v2
    [*] --> Uninitialised
    Uninitialised --> Ready: esp3d_snapshot_init()
    Ready --> Capturing: esp3d_snapshot(filename)
    Capturing --> Ready: capture complete / error / abort
    Ready --> [*]: esp3d_snapshot_deinit()

    state Capturing {
        [*] --> Phase1_Prepare: open SD file, write header
        Phase1_Prepare --> Phase2_Config: set expected_pixels, ongoing=true
        Phase2_Config --> Phase3_Capture: lv_obj_invalidate + lv_refr_now
        Phase3_Capture --> Phase4_Finalise: all pixels captured or timeout (5 s)
        Phase4_Finalise --> [*]: close file, clear state
    }
```

**文件格式（`raw_header_t`）：**

```c
typedef struct {
    char     signature[4];  // "E3D\0"
    uint32_t width;         // horizontal resolution
    uint32_t height;        // vertical resolution
    uint32_t format;        // 0 = RGB565, 1 = RGB888
    uint32_t reserved;
} __attribute__((packed)) raw_header_t;
```

头部之后是像素数据，以原始打包像素形式存放（RGB565 为每像素 2 字节，RGB888 为每像素 4 字节）。`tools/images_converter/` 中的转换工具可以将其转换为 PNG。

> **已知的 LVGL 问题：** 使用 ILI9341 驱动且 `LV_COLOR_DEPTH == 16` 时，`sizeof(lv_color_t)` 报告为 3 字节（错误）。快照代码对 RGB565 强制设置 `bytes_per_pixel = 2`。任何 LVGL 升级后都需重新检查。

| API | 描述 |
|-----|-------------|
| `esp3d_snapshot_init()` | 一次性创建互斥量 |
| `esp3d_snapshot(filename)` | 触发捕获；阻塞直到完成或超时 |
| `esp3d_snapshot_is_active()` | 供其他任务轮询 |
| `esp3d_snapshot_abort()` | 取消进行中的捕获 |
| `esp3d_snapshot_deinit()` | 释放互斥量 |
| `esp3d_snapshot_estimate_size()` | 在捕获前计算预期文件大小 |

---

### 系统消息历史

**文件：** `main/core/esp3d_system_message_history.cpp`、`main/core/includes/esp3d_system_message_history.h`

一个线程安全的环形缓冲区（最多 20 条），存放手持控制器本地的诊断消息——与 CNC 固件消息不同。UI 用它来显示启动警告、资源加载失败以及主题自定义错误。

#### 消息类型

```cpp
enum class ESP3DSystemMessageType : uint8_t {
    info    = 0,
    warning = 1,
    error   = 2
};

struct ESP3DSystemMessage {
    ESP3DSystemMessageType type;
    std::string content;
};
```

#### API

| 函数 | 说明 |
|----------|-------------|
| `esp3d_system_message_add(type, content)` | 追加到环形缓冲区；通过 `ESP3DValues` 通知 Web 界面 |
| `esp3d_system_message_clear()` | 清空缓冲区；清除界面上的值 |
| `esp3d_system_message_get_history()` | 在加锁状态下返回**快照副本**——切勿直接遍历正在使用的 deque |
| `esp3d_system_message_hook_log_errors()` | 注册一个 `esp3d_log` 钩子：固件中任何位置的每次 `esp3d_log_e()` 调用都会自动作为 `error` 消息转发到这里 |

内存分配失败会被吸收：`push_back` 或快照副本上的 `std::bad_alloc` 会被捕获，并且只做计数（`s_drop_count`）。添加路径本身不记录任何日志——它在持有日志互斥锁期间由日志错误钩子调用，因此在那里调用 `esp3d_log` 会导致自死锁。

#### 与 ESP3DValues 的集成

每次 `add` / `clear` 操作都会调用：

```cpp
esp3dXValues.set_value(ESP3DValuesIndex::local_message_history, content);
```

这会触发任何 UI 订阅者（例如固件状态屏幕），而无需轮询。保护环形缓冲区的互斥锁在 `set_value()` 调用期间**从不被持有** —— Values 系统有自己的锁，嵌套加锁会导致死锁。

```mermaid
flowchart LR
    AnyModule -->|"esp3d_log_e(...)"| LogEngine["esp3d_log"]
    LogEngine -->|"onLogHook(ERROR, msg)"| SysHistory["系统消息历史\n（环形缓冲区，最多 20 条）"]
    SysHistory -->|"set_value(local_message_history)"| Values["ESP3DValues\n（可观察对象）"]
    Values -->|"订阅者回调"| UIScreen["固件状态界面\n/ 任意订阅者"]
```

> 钩子注册 API 请参阅 [esp3d_log.md](esp3d_log.md)。可观察系统请参阅 [values.md](values.md)。

---

### esp3d_string — 字符串工具

**文件：** `main/core/esp3d_string.cpp`

一系列在整个固件中用于字符串格式化和处理的辅助函数。所有返回指针的函数都使用 **`thread_local` 静态缓冲区** —— 返回的指针保持有效，直到**从同一线程**再次调用同一函数为止。切勿跨任务保存这些指针，也不要在第二次调用之后保存它们。

#### 函数

| 函数 | 描述 |
|----------|-------------|
| `set_precision(str, precision)` | 将浮点数字符串格式化为 `N` 位小数 |
| `str_replace(str, old, new)` | 替换子字符串的所有出现位置 |
| `str_trim(str)` | 去除首尾空白字符 |
| `str_toUpperCase(str*)` | 原地转为大写（`std::string`） |
| `str_toLowerCase(str*)` | 原地转为小写（`std::string`） |
| `formatBytes(bytes)` | 人类可读的大小字符串（`B`、`KB`、`MB`、`GB`） |
| `urlDecode(text)` | 对 URL 字符串进行百分号解码 |
| `urlEncode(text)` | 对 URL 字符串进行百分号编码 |
| `endsWith(str, endpart)` | 后缀检查 |
| `startsWith(str, startPart)` | 前缀检查 |
| `getContentType(filename)` | 将文件扩展名映射为 MIME 类型 |
| `find(str, sub, start)` | 正向子字符串搜索 |
| `rfind(str, sub, start)` | 反向子字符串搜索 |
| `getPathFromString(str)` | 提取目录路径（去掉文件名） |
| `getFilenameFromString(str)` | 提取文件名（处理结尾的 `/`） |
| `getTimeString(time, isGMT)` | 将 `time_t` 格式化为 RFC 1123（GMT）或 ISO 8601（本地时间） |
| `generateUUID(seed)` | 生成伪随机的 36 字符 UUID |
| `expandString(s, formatspace)` | 展开 `%ESP_IP%`、`%ESP_NAME%`、`%ESP_DATETIME%` 宏 |
| `char_toUpperCase(char*)` | 原地转为大写（C 字符串） |

#### 线程安全模型

```mermaid
flowchart TD
    TaskA["任务 A\n调用 str_trim()"] --> TLSA["thread_local 缓冲区 A"]
    TaskB["任务 B\n调用 str_trim()"] --> TLSB["thread_local 缓冲区 B"]
    TLSA -.->|"独立"| TLSB
```

每个 FreeRTOS 任务都拥有每个 `thread_local` 缓冲区自己的副本。两个任务可以并发调用同一个辅助函数而不会产生竞争。在同一个任务内部，第二次调用会**覆盖**之前的结果。

> ⚠️ 这些工具函数中的 `std::string` 操作在堆内存耗尽时可能抛出 `std::bad_alloc`。所有函数都会捕获该异常并返回一个安全的回退值（通常是原始输入），以符合项目的[内存约束](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 组件依赖关系图

```mermaid
graph TD
    ESP3DX --> ESP3DSettings
    ESP3DX --> ESP3DClient
    ESP3DX --> ESP3DCommands
    ESP3DX --> LvglUtils["esp3d_lvgl 实用工具"]
    ESP3DX --> SysMsg["系统消息历史"]

    ESP3DCommands --> ESP3DSettings
    ESP3DCommands --> ESP3DClient
    ESP3DCommands --> StringUtils["esp3d_string"]

    ESP3DClient --> ESP3DMessage

    SysMsg --> Values["ESP3DValues\n（values 模块）"]
    SysMsg --> LogEngine["esp3d_log"]

    LvglUtils --> HAL["esp3d_hal"]
    LvglUtils --> SDCard["esp3d_sd\n（快照写入）"]

    ESP3DJsonSettings --> FlashFS["Flash 文件系统"]
    ESP3DSettings --> NVS[("NVS Flash")]

    StringUtils --> HAL
    StringUtils -.->|“可选”| WiFi["ESP3DWifiClient\n（IP/主机名展开）"]
    StringUtils -.->|“可选”| Time["TimeService\n（日期时间展开）"]

    subgraph External
        NVS
        FlashFS
        SDCard
        Values
        LogEngine
        WiFi
        Time
    end
```

---

## 初始化顺序

```mermaid
sequenceDiagram
    participant main as app_main
    participant X as ESP3DX::begin()
    participant S as ESP3DSettings
    participant J as ESP3DJsonSettings
    participant V as ESP3DValues
    participant C as ESP3DCommands
    participant T as 传输层
    participant UI as LVGL / UIManager
    participant H as 系统消息历史

    main->>X: begin()
    X->>S: isValidSettingsNvs() / checkSchemaVersion()
    alt Schema 无效或首次启动
        S->>S: reset() → 写入所有默认值 + Schema 版本
    end
    X->>J: （就绪 - 首次使用时延迟初始化）
    X->>V: 初始化数值槽
    X->>UI: 启动 LVGL 任务（核心 1）
    UI->>H: esp3d_system_message_hook_log_errors()（位于 UIManager::initialize 中）
    X->>T: esp3dXstream.begin() - 输出客户端 + gcode 主机
    X->>T: esp3dXnetwork.begin() - WiFi / BT 传输
    X-->>main: 成功
```

`ESP3DCommands` 是一个全局实例，没有显式的启动步骤。包含可选服务的完整顺序见 [ESP3DX — 引导启动](#esp3dx--引导)。

---

## 消息总线数据流

```mermaid
flowchart TD
    Serial["串口接收任务\n（核心 0）"] -->|"ESP3DMessage*"| SerialClient["ESP3DSerialClient\n接收队列"]
    BT["蓝牙串口接收任务\n（核心 0）"] -->|"ESP3DMessage*"| BTClient["ESP3DBTSerialClient\n接收队列"]
    HTTP["HTTP 处理程序\n（httpd 任务）"] -->|"ESP3DMessage*"| Commands

    SerialClient -->|"popRx()"| Commands["ESP3DCommands::process()"]
    BTClient -->|"popRx()"| Commands

    Commands -->|"is_esp_command → execute"| Handler["ESPxxx 处理程序"]
    Commands -->|"非 esp 命令 → 转发"| GCodeHost["GCode 主机服务"]

    Handler -->|"dispatch() → 普通优先级"| TargetTX["目标客户端\nTX 队列（队尾）"]
    Handler -->|"dispatch() → 高优先级"| TargetTXFront["目标客户端\nTX 队列（队首）"]

    TargetTX --> TX["传输 TX 任务\n→ 物理输出"]
    TargetTXFront --> TX
```

---

## 设置系统流程

```mermaid
flowchart TD
    Boot["启动 / ESP3DX::begin()"] -->|"isValidSettingsNvs()"| NVS[("NVS 闪存")]
    NVS -->|"schema 正确"| Ready["设置就绪"]
    NVS -->|"schema 不匹配\n或缺失"| Reset["reset()\n写入所有默认值"]
    Reset --> NVS

    UIScreen["LVGL 设置界面"] -->|"[ESP401] key=... val=..."| Commands["ESP3DCommands\nESP401 处理程序"]
    Commands -->|"isValidXxxSetting()"| Validate{"有效？"}
    Validate -->|"否"| ErrResp["错误响应"]
    Validate -->|"是"| Write["writeXxx(index, value)"]
    Write -->|"互斥锁锁定 → nvs_set + nvs_commit → 互斥锁解锁"| NVS

    SD["SD 更新文件\n(esp3d.ini)"] -->|"解析 INI"| JsonSettings["ESP3DJsonSettings"]
    JsonSettings -->|"findSettingByIni(section, key)"| Settings["ESP3DSettings"]
    Settings -->|"writeXxx()"| NVS
```

---

## 快照捕获流程

```mermaid
sequenceDiagram
    participant CMD as ESP216 处理程序
    participant Snap as esp3d_snapshot()
    participant LVGL as LVGL 刷新回调
    participant SD as SD 卡

    CMD->>Snap: esp3d_snapshot("/sd/snap.raw")
    Snap->>Snap: 获取互斥锁
    Snap->>SD: 打开文件，写入 raw_header_t
    Snap->>Snap: 设置 ongoing=true，释放互斥锁
    Snap->>LVGL: lv_obj_invalidate + lv_refr_now
    loop 每次刷新调用（像素行）
        LVGL->>SD: fwrite 像素数据
        LVGL->>Snap: 递增 captured_pixels
    end
    Snap->>Snap: 轮询直到 captured_pixels == expected（超时 5 秒）
    Snap->>Snap: 获取互斥锁，ongoing=false
    Snap->>SD: fclose
    Snap->>Snap: 释放互斥锁
    Snap-->>CMD: true（成功）/ false（错误/超时）
```

---

## 内存与线程安全约束

| 关注点 | 实现 |
|---------|----------------|
| NVS 写入原子性 | `ESP3DSettings` 中的 `pthread_mutex_t` —— 非递归，仅在 `set + commit` 或 `reset()` 期间持有 |
| 消息队列访问 | 每个客户端各自的 `pthread_mutex_t*`，用于 RX 和 TX 队列 |
| 系统消息历史 | `pthread_mutex_t` —— 调用 `esp3dXValues.set_value()` 时绝不持有 |
| JSON 设置解析状态 | `pthread_mutex_t`，在 `readString` / `writeString` 的整个期间持有 |
| 快照状态 | `SemaphoreHandle_t` FreeRTOS 互斥量 —— 获取时 1 秒超时 |
| 字符串工具 | `thread_local` 静态缓冲区 —— 每个 FreeRTOS 任务一份副本，不共享 |
| 热路径中的 `std::string` | 避免使用，或包裹在 `try/catch(std::bad_alloc)` 中并提供安全回退 |
| LVGL 操作 | 必须仅在 **Core 1** LVGL 任务上运行；绝不从 Core 0 或 ISR 调用 |
| 动态分配 | 需要堆检查 —— 最坏情况下 BT 模式可用约 10 KB |

> 有关完整的堆碎片化应对方案，请参阅 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 关键类型参考

| 类型 | 头文件 | 用途 |
|------|--------|---------|
| `ESP3DX` | `esp3d_x.h` | 固件生命周期根 |
| `ESP3DSettings` | `esp3d_settings.h` | NVS 设置访问 |
| `ESP3DSettingIndex` | `esp3d_settings.h` | 类型化设置标识符 |
| `ESP3DSettingDescription` | `esp3d_settings.h` | 每项设置的元数据 |
| `ESP3DJsonSettings` | `esp3d_json_settings.h` | INI/JSON 配置解析器 |
| `ESP3DClient` | `esp3d_client.h` | 消息队列基类 |
| `ESP3DMessage` | `esp3d_client.h` | 消息载体 |
| `ESP3DMessageType` | `esp3d_client.h` | `head/core/tail/unique` |
| `ESP3DMessagePriority` | （客户端类型） | `normal/high` |
| `ESP3DCommands` | `esp3d_commands.h` | `[ESP...]` 命令路由器 |
| `Esp3dTimout` | `esp3d_hal.h` | RAII 超时工具 |
| `raw_header_t` | `esp3d_lvgl.h` | 快照文件头 |
| `ESP3DSystemMessage` | `esp3d_system_message_history.h` | 诊断消息记录 |
| `ESP3DSystemMessageType` | `esp3d_system_message_history.h` | `info/warning/error` |
| `ESP3DParseError` | `esp3d_json_settings.h` | JSON 解析错误码 |

---

## 相关文档

| 文档 | 关系 |
|----------|-------------|
| [entry_point.md](entry_point.md) | 调用 `ESP3DX::begin()` —— 固件启动 |
| [esp3d_commands.md](esp3d_commands.md) | 实现 `ESP0`–`ESP950` 命令处理器 |
| [esp3d_log.md](esp3d_log.md) | 日志基础设施；`esp3d_core` 注册错误钩子 |
| [values.md](values.md) | `ESP3DValues` 可观察系统 —— 接收系统消息通知 |
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | 活动跟踪，使用 `ESP3DClient` 消息流 |
| [translations.md](translations.md) | 翻译服务，由 UI 使用 `esp3d_string` 辅助函数调用 |
| [Communication_Transports.md](Communication_Transports.md) | 所有传输都继承自 `ESP3DClient` |
| [ui_core.md](ui_core.md) | LVGL UI 使用本模块的快照和定时器工具 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 约束此处分配规则的堆 / 碎片化限制 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | `esp3d_log` 宏级别、后端、钩子注册 |
