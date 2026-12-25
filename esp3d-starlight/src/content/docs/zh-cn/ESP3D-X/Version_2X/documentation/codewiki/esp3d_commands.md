---
title: "ESP3D 命令模块"
---

# ESP3D 命令模块

## 简介

`esp3d_commands` 模块是 ESP3D 固件的核心命令调度引擎。它实现了 `ESP3DCommands` 类，负责检测、解析、鉴权、路由并响应从任意传输通道收到的所有 `[ESPxxx]` 控制命令。

所有通信路径——串口 UART、蓝牙 SPP/BLE、USB 串口、TCP Socket、WebSocket——传入的文本都会汇聚到该模块。当在一条消息中检测到 `[ESPxxx]` 命令标记时，模块便接管处理：提取参数、校验调用方的鉴权级别、执行对应的处理方法，然后以纯文本或 JSON 格式将响应回送给来源客户端。

该模块还负责通过当前活动的传输通道把非命令消息转发给 CNC 固件，并管理多段式响应流（head / core / tail 消息类型）。

---

## 架构概述

```
                    ┌─────────────────────────────────┐
                    │     Communication Transports     │
                    │  Serial │ BT │ USB │ Socket │ WS │
                    └──────────────┬──────────────────┘
                                   │ ESP3DMessage
                                   ▼
                    ┌──────────────────────────────────┐
                    │         ESP3DCommands            │
                    │  process() → is_esp_command()    │
                    │  → execute_internal_command()    │
                    └───┬──────────────────────────────┘
                        │
            ┌───────────┼──────────────────────────────┐
            ▼           ▼                              ▼
  ESP3DAuthentication  ESP3DSettings            ESP3DValues
  (auth gate)          (NVS read/write)         (runtime events)
            │
            ▼
    ┌──────────────────────────────────────────────────┐
    │               Command Handlers                   │
    │  System │ Network │ Files │ Display │ Auth │ …   │
    └──────────────────────────────────────────────────┘
            │
            ▼  dispatch() / dispatchAnswer()
                    ┌───────────────────┐
                    │  Target Transport │
                    └───────────────────┘
```

---

## 模块位置

| 项目 | 路径 |
|---|---|
| 类声明 | `main/core/includes/esp3d_commands.h` |
| 命令实现 | `main/core/commands/esp*.cpp` |
| 模块树分组 | `Core_Platform_&_Infrastructure` → `esp3d_commands` |

---

## 关键数据类型

### `ESP3DMessage`

通用消息容器，流经每一种传输方式以及本模块。

```cpp
struct ESP3DMessage {
    uint8_t              *data;                    // Raw payload bytes
    size_t                size;                    // Payload size
    ESP3DClientType       origin;                  // Sending client type
    ESP3DClientType       target;                  // Receiving client type
    ESP3DAuthenticationLevel authentication_level; // guest / user / admin
    ESP3DRequest          request_id;              // Response routing key
    ESP3DMessageType      type;                    // head | core | tail
    ESP3DMessagePriority  priority;                // normal (back) | high (front)
};
```

`ESP3DMessageType` 驱动多段式流传输：单个逻辑响应被拆分为 `head`（起始段）、零个或多个 `core` 段（正文条目）以及 `tail`（带摘要的结束段）。这样可避免为目录列表或设置转储进行大块堆内存分配。

### `ESP3DCommands`（公共 API 摘要）

```cpp
class ESP3DCommands {
public:
    // Command detection and dispatch
    bool is_esp_command(uint8_t *sbuf, size_t len);
    void process(ESP3DMessage *msg);
    void execute_internal_command(int cmd, int cmd_params_pos, ESP3DMessage *msg);

    // Structured response helpers
    bool dispatchAnswer(ESP3DMessage *msg, uint cmdid, bool json,
                        bool hasError, const char *answerMsg);
    bool dispatchIdValue(bool json, const char *Id, const char *value,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchKeyValue(bool json, const char *key, const char *value,
                          ESP3DClientType target, ESP3DRequest requestId,
                          bool nested = false, bool isFirst = false);
    bool dispatchSetting(bool json, const char *filter,
                         ESP3DSettingIndex index, const char *help,
                         const char **optionValues, const char **optionLabels,
                         uint32_t maxsize, uint32_t minsize, uint32_t minsize2,
                         uint8_t precision, const char *unit, bool needRestart,
                         ESP3DClientType target, ESP3DRequest requestId,
                         bool isFirst = false);
    bool dispatchAuthenticationError(ESP3DMessage *msg, uint cmdid, bool json);

    // Command channels without a session record (UART0 console, USB CDC
    // device): pwd= handling and guest refusal per line (AUTHENTICATION builds)
    bool checkCommandChannelLine(ESP3DAuthenticationLevel &level,
                                 const uint8_t *msg, size_t size);

    // FACTORY builds: point the next boot to the factory partition
    bool rebootToFactory();

    // Low-level dispatch overloads
    bool dispatch(ESP3DMessage *msg);
    bool dispatch(ESP3DMessage *msg, const char *sbuf);
    bool dispatch(ESP3DMessage *msg, uint8_t *sbuf, size_t len);
    bool dispatch(const char *sbuf, ESP3DClientType target,
                  ESP3DRequest requestId,
                  ESP3DMessageType type = ESP3DMessageType::head,
                  ESP3DClientType origin = ESP3DClientType::command,
                  ESP3DAuthenticationLevel authentication_level =
                      ESP3DAuthenticationLevel::guest);

    // Parameter extraction
    const char *get_param(ESP3DMessage *msg, uint start,
                          const char *label, bool *found = nullptr);
    const char *get_clean_param(ESP3DMessage *msg, uint start);
    bool        hasTag(ESP3DMessage *msg, uint start, const char *label);
    bool        has_param(ESP3DMessage *msg, uint start);

    // Output client management
    ESP3DClientType getOutputClient(bool fromSettings = false);
    void            setOutputClient(ESP3DClientType output_client);
    bool            canSendData();
    void            flush();
};
```

---

## 命令处理流程

```
Transport RX task
      │
      │  ESP3DMessage (raw bytes from wire)
      ▼
ESP3DCommands::process(msg)
      │
      ├── is_esp_command() ─── No ──► forward to CNC transport (GCode path)
      │
      └── Yes: extract cmd number + params_pos
                │
                ▼
      execute_internal_command(cmd, params_pos, msg)
                │
                ├── [ESP3D_AUTHENTICATION_FEATURE]
                │   check msg->authentication_level
                │   insufficient? ──► dispatchAuthenticationError()
                │
                └── route to ESPxxx(cmd_params_pos, msg)
                            │
                            ├── get_param() / hasTag() / get_clean_param()
                            ├── business logic (FS, settings, network…)
                            │
                            ├── dispatch(msg, head_payload)       [type=head]
                            ├── dispatch(newMsg, entry_payload)   [type=core] ×N
                            └── dispatch(newMsg, tail_payload)    [type=tail]
                                        │
                                        ▼
                               Target client TX queue
```

---

## 响应格式

每个处理器都会遵循命令参数中可选的 `json` 标记。没有该标记时，输出为人类可读的文本；带有 `json` 时，输出为与 WebUI 兼容的结构化 JSON。

**纯文本示例（ESP720 目录列表）：**
```
Directory on Flash : /
[config]
boot.txt            2024-01-15 10:23:01   512 B
Files: 1, Dirs: 1
Total: 1.00 MB, Used: 24.00 KB, Available: 1.00 MB
```

**JSON 示例（ESP720 目录列表）：**
```json
{
  "cmd": "720",
  "status": "ok",
  "data": {
    "path": "/",
    "files": [
      {"name": "config", "size": "-1"},
      {"name": "boot.txt", "size": "512 B", "time": "2024-01-15 10:23:01"}
    ],
    "total": "1.00 MB",
    "used": "24.00 KB",
    "occupation": "2"
  }
}
```

---

## 身份验证模型

所有命令在执行前都会检查 `msg->authentication_level`。该模型有三个级别：

| 级别 | 符号 | 访问权限 |
|---|---|---|
| 无需身份验证 | `guest` | 仅只读的公共命令 |
| 普通用户 | `user` | 大多数读取 + 有限的写入命令 |
| 管理员 | `admin` | 所有命令，包括写入设置 |

当访问被拒绝时，`dispatchAuthenticationError()` 会发送一个结构化错误，而不泄露系统状态。每个处理器中使用的标准守卫模式：

```cpp
#if ESP3D_AUTHENTICATION_FEATURE
if (msg->authentication_level == ESP3DAuthenticationLevel::guest) {
    dispatchAuthenticationError(msg, COMMAND_ID, json);
    return;
}
#endif
```

各级别在不同传输方式下如何分配：[connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)、[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md)。在命令通道（telnet、`/wsdata`、USB CDC 设备、UART0 控制台）上，**每一行**都会检查级别：访客行除 ESP 命令外一律拒绝，密码错误则降级为访客。Telnet 和 `/wsdata` 会话在 `[ESP510]` 的 `STREAM=` 空闲超时后过期（0 = 不超时，默认值）；USB CDC 设备和 UART0 控制台没有会话记录，通过 `checkCommandChannelLine()` 保持各自的级别。`DISABLE_SERIAL_AUTHENTICATION`（默认 ON）为每条串口类命令赋予 `admin`，并在 USB CDC 设备通道上也关闭认证（物理访问视为可信）。`[ESP500]LOGOUT` 关闭会话。参见 [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md)。

---

## 命令参考

命令按功能区域分组。每个分组通过 `CMakeLists.txt` 中定义的 CMake 特性开关决定编译进去还是排除，并由 `cmake/features.cmake` 转换为 C 预处理器宏定义。互斥关系在 `cmake/sanity_check.cmake` 中强制检查。

下文的描述和守卫条件来自各处理函数的头部注释（`main/core/commands/espNNN.cpp`）以及 `ESP3DCommands::execute_internal_command()` 中其 `case` 周围的 `#if` 块。特性名称省略 `ESP3D_` 前缀和 `_FEATURE` 后缀。

### 系统命令

| 命令 | 守卫 | 描述 |
|---|---|---|
| `[ESP0]` | — | 帮助：列出所有命令，或使用 `[ESP0]<command>` 查看单个命令 |
| `[ESP290]` | `DISPLAY` | 延时 / 暂停（毫秒） |
| `[ESP400]` | — | 获取所有 ESP3D 设置（JSON，管理员） |
| `[ESP401]` | — | 设置单个设置项：`P=<position> T=<type> V=<value>` |
| `[ESP402]` | `SD_CARD` + `UPDATE` | 获取 / 设置“启动时检查更新”（ON / OFF） |
| `[ESP420]` | — | 当前状态，包括“NVS 使用情况”（`used / total entries (free, namespaces)`，默认 NVS 分区；当空闲条目约剩一页即 126 条时即为满）；`debug` 会附加诊断信息（堆、`dbg:reset_reason`、构建变体……） |
| `[ESP421]` | `DISPLAY` | LVGL 内部内存池统计（总量 / 已用 / 峰值 / 空闲） |
| `[ESP444]` | — | `RESET`（设置）、`RESTART`、`FACTORY`（启动到出厂应用，`FACTORY` 构建版本；otadata 备份与 PiBot 自定义引导程序共用） |
| `[ESP800]` | — | 固件 / 目标信息；同时接收来自 WebUI 的 `time=`、`version=`、`setup=` |

### 无线电与网络

| 命令 | 守卫 | 描述 |
|---|---|---|
| `[ESP100]` | `WIFI` 或 BT | 获取 / 设置 STA SSID，或蓝牙设备名称（`WIFI=` / `BTSERIAL=` / `BTBLE=`） |
| `[ESP101]` | `WIFI` 或 BT | 设置 STA 密码，或蓝牙密码（`WIFI=` / `BTSERIAL=` / `BTBLE=`） |
| `[ESP102]` | `WIFI` | STA IP 模式（DHCP / STATIC） |
| `[ESP103]` | `WIFI` | STA 静态 IP / 子网掩码 / 网关 / DNS |
| `[ESP104]` | `WIFI` | 启动时 STA 回退模式：`BT`、`WIFI-SETUP`（原为 `CONFIG`）、`OFF`、`STA` |
| `[ESP105]` / `[ESP106]` | `WIFI` | AP SSID / AP 密码 |
| `[ESP107]` / `[ESP108]` | `WIFI` | AP IP / AP 信道 |
| `[ESP109]` | `WIFI` | 从 setup 回退模式重新加入 STA（ON / OFF）：当没有站点使用 setup AP 时，网络任务每 2 分钟搜索一次 STA SSID |
| `[ESP110]` | — | 启动时的无线电模式：`BT`、`WIFI-SETUP`（原为 `CONFIG`）、`STA`、`AP`、`OFF`。保存到 NVS 并由网络任务异步应用：`ok` 表示已接受，请用 `[ESP111]` 或连接状态屏幕确认 |
| `[ESP111]` | `WIFI` | 当前 IP（`ALL` 显示详情） |
| `[ESP112]` | — | 主机名 |
| `[ESP114]` | — | 启动时的无线电状态（ON / OFF） |
| `[ESP115]` | — | 立即生效的网络状态（ON / OFF），与 `[ESP110]` 一样异步应用 |
| `[ESP410]` | `WIFI` 或 BT | 扫描：WiFi AP 或蓝牙设备（`WIFI` / `BTSERIAL` / `BTBLE`） |

### Web 服务

| 命令 | 守卫 | 描述 |
|---|---|---|
| `[ESP120]` / `[ESP121]` | `HTTP` | HTTP 状态 / 端口（`HTTP=` / `HTTPS=` 端口） |
| `[ESP160]` | `HTTP` + `WS_SERVER_SERVICE` | WebSocket 服务器状态：ON / OFF / CLOSE |
| `[ESP190]` | `HTTP` + `WEBDAV_SERVICES` | WebDAV 状态 |

### CNC-over-IP 传输

| 命令 | 守卫 | 描述 |
|---|---|---|
| `[ESP130]` / `[ESP131]` | `SOCKET_SERVER` | Socket（telnet）服务器状态 / 端口 |
| `[ESP132]` / `[ESP133]` | `SOCKET_CLIENT` 或 `WS_CLIENT_SERVICE` | 客户端目标地址（IP 或主机名）/ 端口 |
| `[ESP134]` | `SOCKET_CLIENT` 或 `WS_CLIENT_SERVICE` | CNC-over-IP 客户端状态（ON / OFF），与 `[ESP130]` 对称 |
| `[ESP135]` | `WS_CLIENT_SERVICE` | WebSocket 客户端子协议（0 无，1 webui-v3，2 esp3d-v1，3 arduino） |
| `[ESP455]` | `IP_CNC_CLIENT` + `MDNS` | 通过 mDNS 发现 CNC-over-IP 服务（`_telnet._tcp`、`_ws._tcp`） |

传输生命周期模型参见 [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)。

### 时间 `[TIMESTAMP]`

| 命令 | 描述 |
|---|---|
| `[ESP140]` | 同步 / 设置 / 获取时间：NTP 服务器 `srv1..3`、时区、`sync` |

### 摄像头 `[HTTP + CAMERA]`

| 命令 | 描述 |
|---|---|
| `[ESP170]` | 设置摄像头参数 / 列出所有值 |
| `[ESP171]` | 将一帧保存到路径 / 文件名 |

#### ESP171 — 摄像头快照

```
[ESP171] path=<target_path> filename=<target_filename> pwd=<password>
```

- 两个参数都是可选的。默认值：path = 当天日期（`YYYY-MM-DD`），filename = Unix 时间戳 + `.jpg`。
- 日期通过 `localtime_r()` 计算得出——需要 `ESP3D_TIMESTAMP_FEATURE` 或有效的系统时钟。
- 如果 `esp3d_camera.started()` 返回 false，则失败并返回 `"No camera initialized"`。
- 将实际抓拍操作委托给 `esp3d_camera.handle_snap()`。
- 最低权限要求：`user`。

### SD 卡 `[SD_CARD]`

| 命令 | 启用条件 | 说明 |
|---|---|---|
| `[ESP200]` | — | SD 卡状态；`RELEASE`、`REFRESH` |
| `[ESP202]` | `SD_INTERFACE_TYPE == 0`（SPI） | SD 速度因子（1 2 4 6 8 16 32） |

### 传感器 `[SENSOR]`

| 命令 | 说明 |
|---|---|
| `[ESP210]` | 传感器类型、间隔和当前值 |

### 显示 / 界面 `[DISPLAY]`

| 命令 | 启用条件 | 说明 |
|---|---|---|
| `[ESP214]` | `HAS_STATUS_BAR` | 向屏幕状态栏写入文本 |
| `[ESP216]` | `SNAPSHOT` | 屏幕快照：`SNAP [name=<file>]`（`/screenshots/<file>.raw`，否则为 `/snapshot<millis>.raw`） |
| `[ESP250]` | `BUZZER` | 播放声音：`F=<frequency> D=<duration>` |
| `[ESP270]` | `BRIGHTNESS_CONTROL` | 亮度（0–100） |
| `[ESP280]` | — | 方向（0 / 90 / 180 / 270） |
| `[ESP281]` | — | 主题（1..THEME_COUNT） |
| `[ESP460]` | — | 界面语言；`DUMP` 输出翻译包模板（所有标签） |

### Lua `[LUA_INTERPRETER]`

| 命令 | 说明 |
|---|---|
| `[ESP300]` | 异步运行 Lua 脚本（管理员） |
| `[ESP301]` | 脚本状态；`action=PAUSE` / `RESUME` / `ABORT` |

### 发现 `[MDNS]`

| 命令 | 说明 |
|---|---|
| `[ESP450]` | 列出网络上发现的 ESP3D 设备 |

### 身份验证 `[AUTHENTICATION]`

| 命令 | 说明 |
|---|---|
| `[ESP500]` | 身份验证状态 / 登录（`pwd=`）；`[ESP500]LOGOUT` 关闭会话 |
| `[ESP510]` | 会话空闲超时时间，单位为分钟（0–255，0 = 不过期）：`HTTP=`（Web 会话）和 `STREAM=`（telnet、`/wsdata`） |
| `[ESP550]` | 修改管理员密码 |
| `[ESP555]` | 修改用户密码 |

### 通知 `[NOTIFICATIONS]`

| 命令 | 说明 |
|---|---|
| `[ESP600]` | 发送通知 |
| `[ESP610]` | 通知设置：`type=` NONE / PUSHOVER / EMAIL / IFTTT / WHATSAPP / HOMEASSISTANT、令牌、设置 |

### 文件与流式传输

| 命令 | 启用条件 | 说明 |
|---|---|---|
| `[ESP700]` | — | 读取 / 流式传输 / 处理文件（gcode 主机流） |
| `[ESP701]` | — | 查询并控制 `[ESP700]` 流：`action=PAUSE` / `RESUME` / `ABORT` / `ABORT_ALL` |
| `[ESP702]` | — | 流被暂停 / 停止 / 恢复时运行的脚本 |
| `[ESP710]` | — | 格式化闪存文件系统（`FORMATFS`） |
| `[ESP720]` | — | **列出闪存文件系统** |
| `[ESP730]` | — | 对闪存文件系统执行操作（`<Action>=<path>`） |
| `[ESP740]` | `SD_CARD` | **列出 SD 文件系统** |
| `[ESP750]` | `SD_CARD` | 对 SD 文件系统执行操作 |
| `[ESP780]` | — | **列出全局文件系统** |
| `[ESP790]` | — | 对全局文件系统执行操作 |

#### ESP720 — 闪存文件系统列表

```
[ESP720] <path> json=<no> pwd=<password>
```

- 默认路径：`/`（flash 分区根目录）。
- 需要 `flashFs.accessFS()` —— 若其他任务持有互斥锁，则会阻塞。
- 两遍 `readdir` 循环：先输出目录，再输出文件。
- 报告内容：文件数、目录数、总空间 / 已用空间 / 可用空间。
- 启用 `ESP3D_TIMESTAMP_FEATURE` 时，可选输出每个文件的时间戳。
- 响应以 `head` → N × `core` → `tail` 的方式流式发送，避免单次大块内存分配。
- 空间数值由 `esp3d_string::formatBytes()` 格式化。

#### ESP740 — SD 文件系统列表

```
[ESP740] <path> json=<no> pwd=<password>
```

- 与 ESP720 相同的两遍流式模式，使用 `sd.accessFS()` / `sd.readdir()`。
- 空间以 `uint64_t` 报告（SD 卡容量可超过 4 GB）。
- 不同的错误字符串：当 `sd.getState() == ESP3DSdState::busy` 时为 `"SD busy"`，否则为 `"No SD"`。

#### ESP780 — 全局文件系统列表

```
[ESP780] <path> json=<no> pwd=<password>
```

- 基于 `ESP3DGlobalFileSystem` 运行 —— 统一的 VFS，根据挂载前缀将路径路由到 Flash 或 SD。
- 使用路径感知的锁：`globalFs.accessFS(path)` / `globalFs.releaseFS(path)`。
- 输出格式与 ESP720/ESP740 相同；空间查询会传入路径，以便按挂载点解析。
- 失败时返回错误字符串：`"Filesystem not available"`。

### 串口、USB 与输出客户端

| 命令 | 守卫条件 | 说明 |
|---|---|---|
| `[ESP900]` | `SERIAL` | 串口通信状态：ENABLE / DISABLE |
| `[ESP901]` | — | 串口波特率（UART0；`UART0=` 显式指定） |
| `[ESP902]` | `USB_SERIAL` | USB 串口（OTG 主机）波特率 |
| `[ESP935]` | `USB_CDC_DEVICE` | 原生 USB CDC 设备客户端：ENABLE / DISABLE（下次启动时生效）/ CLOSE（停止，直到启动或 ENABLE） |
| `[ESP950]` | BT、USB 串口、socket… | 默认输出客户端：`SERIAL`、`USB-OTG`（原为 `USB`，仍然兼容）、`USB-CDC`、`BTSERIAL`、`BTBLE`、`SOCKET`、`WSOCK`、`UARTEXT` |

### 声音 `[BUZZER]`

| 命令 | 说明 |
|---|---|
| `[ESP910]` | 声音状态：ENABLE / DISABLE |

---

## 目录列表 —— 流式数据流

ESP720、ESP740 和 ESP780 采用完全相同的内部模式。以下是以 ESP720 为例的标准流程：

```
ESP720 called
      │
      ▼
flashFs.accessFS() ─── fail ──► dispatchAnswer(error)
      │
      ▼
flashFs.opendir(path) ── fail ──► dispatchAnswer("Cannot open")
      │
      ▼
dispatch(msg, head)
    "Directory on Flash : /\n"  or  JSON header with path
      │
      ▼
flashFs.getSpaceInfo()
      │
      ▼
readdir pass 1 — directories only
  for each DT_DIR entry:
      dispatch(newMsg, core)
          "[dirname]\n"  or  JSON dir object  {"name":"…","size":"-1"}
      │
      ▼
flashFs.rewinddir()
      │
      ▼
readdir pass 2 — files only
  for each non-DT_DIR entry:
      flashFs.stat()   ← size + mtime
      dispatch(newMsg, core)
          "name  date  size\n"  or  JSON file object
      │
      ▼
dispatch(newMsg, tail)
    totals + space summary  or  JSON closing with total/used/occupation
      │
      ▼
flashFs.closedir()
flashFs.releaseFS()
```

---

## 按传输通道区分的命令状态

本模块维护 `_lastESP3DCmdOrigin`（一个 `ESP3DClientType`），用于跟踪是哪条传输通道发送了最近的 `[ESPxxx]` 命令。这样可以避免某条传输通道（例如串口）上到达的结尾换行符，因为另一条传输通道（例如 BT）刚刚完成一条命令而被吞掉。

每条传输通道的 RX 处理程序都在单一专用任务中运行，因此按来源区分的状态消除了跨传输通道的交错问题。该枚举为字节大小，因此读写无需显式锁也不会出现撕裂。

---

## 消息优先级

由手持控制器 UI（LVGL 任务）注入的命令使用 `ESP3DMessagePriority::high`，并通过 `addFrontTxData()` 放到 TX 队列的前端。来自远程终端的命令使用普通优先级，并通过 `addTxData()` 追加到队列尾部。

完整的优先级模型请参见 [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md)。

---

## 组件依赖

| 依赖项 | 用途 |
|---|---|
| `ESP3DClient` / `ESP3DMessage`（`esp3d_core.md`） | 基础消息队列管理、`copyMsgInfos()`、`newMsg()` |
| `ESP3DAuthentication` | 级别强制执行、会话令牌 |
| `ESP3DSettings`（`esp3d_core.md`） | 基于 NVS 的 ESP400/ESP401 设置读写以及各命令的设置 |
| `ESP3DValues`（`values.md`） | 发布 UI 可观察的运行时数值更新 |
| `ESP3DFlash` | 内部 flash 文件系统操作（ESP700–ESP730） |
| `ESP3DSD` | SD 卡文件系统操作（ESP740、ESP750） |
| `ESP3DGlobalFileSystem` | 统一 VFS（ESP780、ESP790） |
| `esp3d_camera` | 摄像头快照（ESP171） |
| `ESP3DSound`（`esp3d_sound`、[buzzer.md](buzzer.md)） | 声音播放与启用状态（ESP250、ESP910） |
| `UIManager` / LVGL | 状态栏、主题、语言（ESP214、ESP280、ESP281） |
| `ESP3DmDNS` | 服务发现（ESP450、ESP455） |
| `ESP3DNotificationsService` | 推送通知（ESP600、ESP610） |
| `TimeService` | NTP 同步、时间戳（ESP140、文件列表） |
| `EspLuaEngine`（`lua_engine.md`） | Lua 脚本执行（ESP300、ESP301） |
| `esp3d_log` | 所有处理程序中的 `esp3d_log()` / `esp3d_log_e()` |

---

## 功能开关参考

| C 预处理器宏定义 | 启用的命令 |
|---|---|
| `ESP3D_WIFI_FEATURE` | ESP100–109、ESP111、ESP410（ESP110、ESP112、ESP114、ESP115 始终编译） |
| `ESP3D_BT_SERIAL_FEATURE` 或 `ESP3D_BT_BLE_FEATURE` | ESP100、ESP101、ESP410、ESP950 |
| `ESP3D_HTTP_FEATURE` | ESP120、ESP121、ESP160、ESP170、ESP171、ESP190 |
| `ESP3D_SOCKET_SERVER_FEATURE` | ESP130、ESP131 |
| `ESP3D_SOCKET_CLIENT_FEATURE` 或 `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP132–134 |
| `ESP3D_WS_CLIENT_SERVICE_FEATURE` | ESP135 |
| `ESP3D_TIMESTAMP_FEATURE` | ESP140；ESP720/ESP740/ESP780 中的文件时间戳 |
| `ESP3D_CAMERA_FEATURE` | ESP170、ESP171 |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | ESP190 |
| `ESP3D_SD_CARD_FEATURE` | ESP200、ESP202、ESP402、ESP740、ESP750 |
| `ESP3D_SENSOR_FEATURE` | ESP210 |
| `ESP3D_DISPLAY_FEATURE` | ESP214、ESP216、ESP250、ESP270、ESP280、ESP281、ESP290、ESP421、ESP460 |
| `ESP3D_HAS_STATUS_BAR` | ESP214 |
| `ESP3D_SNAPSHOT_FEATURE` | ESP216 |
| `ESP3D_BUZZER_FEATURE` | ESP250、ESP910 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | ESP270 |
| `ESP3D_AUTHENTICATION_FEATURE` | ESP500、ESP510、ESP550、ESP555；所有处理程序中的身份验证保护 |
| `ESP3D_NOTIFICATIONS_FEATURE` | ESP600、ESP610 |
| `ESP3D_USB_SERIAL_FEATURE` | ESP902、ESP950 |
| `ESP3D_USB_CDC_DEVICE_FEATURE` | ESP935；ESP950 的 `USB-CDC` 取值 |
| `ESP3D_SERIAL_FEATURE` | ESP900 |
| `ESP3D_UPDATE_FEATURE` + `ESP3D_SD_CARD_FEATURE` | ESP402 |
| `ESP3D_MDNS_FEATURE` | ESP450 |
| `ESP3D_IP_CNC_CLIENT_FEATURE` + `ESP3D_MDNS_FEATURE` | ESP455 |
| `ESP3D_LUA_INTERPRETER_FEATURE` | ESP300、ESP301 |
| `ESP3D_FACTORY_FEATURE` | ESP444 的 `FACTORY` 取值（`rebootToFactory()`） |
| `SD_INTERFACE_TYPE == 0` | ESP202 |
| `ESP3D_UART_EXT_FEATURE` | ESP950 |

构建约束规则在 `cmake/sanity_check.cmake` 中强制执行——例如，`SOCKET_CLIENT_SERVICE` 与 `WEBUI_SERVER` 互斥。完整的 SKU × 功能矩阵请参见 `docs/features/feature_resource_matrix.md` 和 `docs/features/features.md`。

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [esp3d_core.md](esp3d_core.md) | `ESP3DClient`、`ESP3DMessage`、`ESP3DSettings`、`ESP3DX`——本模块所依赖的核心平台类型 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输通道生命周期、状态码、各传输通道的身份验证级别分配 |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | 高优先级与普通命令入队的细节 |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | 命令处理器如何转发非 ESP 消息（GCode） |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | 与命令分发并行运行的 GCode 流式传输状态机 |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | ESP740/ESP750 使用的 SD 访问锁 |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | WebSocket 命令分帧以及本模块输出的 JSON 协议 |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | 完整的身份验证服务生命周期 |
