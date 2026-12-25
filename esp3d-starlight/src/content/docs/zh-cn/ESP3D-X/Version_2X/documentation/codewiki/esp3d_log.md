---
title: "esp3d_log — 日志模块"
---

# esp3d_log — 日志模块

`esp3d_log`（`components/esp3d_log/`）是固件的日志子系统。它提供四个按严重级别门控的宏（`esp3d_log`、`esp3d_log_d`、`esp3d_log_w`、`esp3d_log_e`）、一个编译期可插拔的输出后端（串口、SD 卡、第二路 UART、Telnet、WebSocket 或 USB CDC），以及一个可选的运行时钩子机制，让其他模块能够观察日志调用，而 `esp3d_log` 无需了解它们。

---

## 架构概述

```mermaid
graph TD
    subgraph "Call Sites (任意任务)"
        M1["esp3d_log(...)"]
        M2["esp3d_log_d(...)"]
        M3["esp3d_log_w(...)"]
        M4["esp3d_log_e(...)"]
    end

    subgraph "components/esp3d_log/"
        GATE["级别门控\n（编译期 #if）"]
        CORE["esp3d_log_output()\nesp3d_log.c"]
        MUTEX["FreeRTOS 互斥量\n（串行化静态缓冲区）"]
        FORMAT["格式：\n前缀 + 时间戳\n头部 [file:line] func()\n多行拆分"]
        HOOKS["钩子分发\n（最多 2 个钩子）"]
        BACKEND_IF["esp3d_log_backend_t\nesp3d_log_backend.h"]
    end

    subgraph "Backends (编译期选择)"
        B0["串口（0）\ncomponents/esp3d_log/backends/\nesp3d_log_serial.c"]
        B1["SD 卡（1）\nmain/modules/log/sd/\nesp3d_log_sd_backend.cpp"]
        B2["第二路 UART（2）\nmain/modules/log/uart2/\nesp3d_log_uart2_backend.cpp"]
        B3["Telnet（3）\nmain/modules/log/telnet/\nesp3d_log_telnet_backend.cpp"]
        B4["WebSocket (4)\nmain/modules/log/websocket/\nesp3d_log_websocket_backend.cpp"]
    end

    subgraph "钩子消费者"
        H1["esp3d_system_message_history\n（错误 → UI 状态界面）"]
    end

    M1 & M2 & M3 & M4 --> GATE
    GATE -->|"ESP3D_LOG >= level"| CORE
    GATE -->|"级别过低"| NOOP["（编译时移除 - 零开销）"]
    CORE --> MUTEX
    MUTEX --> FORMAT
    FORMAT --> HOOKS
    FORMAT --> BACKEND_IF
    HOOKS --> H1
    BACKEND_IF --> B0 & B1 & B2 & B3 & B4
```

---

## 模块文件布局

```
components/esp3d_log/
├── esp3d_log.h                         # Public API: macros, levels, hook interface
├── esp3d_log.c                         # Core: esp3d_log_output(), mutex, hook dispatch
├── esp3d_log_backend.h                 # Backend interface (esp3d_log_backend_t)
├── CMakeLists.txt                      # Backend selection; -u linker flag for backends 1–5
└── backends/
    └── esp3d_log_serial.c              # Serial backend (built inside this component)

main/modules/log/                       # App-dependent backends (added by main/CMakeLists.txt)
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card (async, RAM buffer + writer task, 1 MB rotation)
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART (board-config gated)
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1 (a14)
```

---

## 日志宏

四个宏构成了日志功能的完整公共 API：

```c
esp3d_log(format, ...)     // verbose  — level ALL     (4)
esp3d_log_d(format, ...)   // debug    — level DEBUG   (3)
esp3d_log_w(format, ...)   // warning  — level WARNING (2)
esp3d_log_e(format, ...)   // error    — level ERROR   (1)
```

所有宏都使用相同的 `printf` 签名，声明于 `esp3d_log.h` 中，并统一经由 `esp3d_log_output()` 输出。旧版别名 `esp3d_log_error()` 和 `esp3d_log_warning()` 分别是 `esp3d_log_e` 和 `esp3d_log_w` 的轻量封装。

> nanolib printf 默认**不支持 `%llu` / `%llx`**（参见 ESP-IDF 链接说明）。请使用 `U64_STR(x)` 辅助宏将 `uint64_t` 格式化为字符串：
> ```c
> esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
> ```

### 级别门控（编译期）

每个宏只有在构建时的 `ESP3D_LOG` 常量达到或超过其所需级别时才会被编译；否则它会展开为空——格式字符串不会被保留，运行时开销为零。

| `ESP3D_LOG` 值 | 生效的宏 |
|---|---|
| `0`（`NONE`） | 无——四个宏全部编译为空 |
| `1`（`ERROR`） | 仅 `esp3d_log_e` |
| `2`（`WARNING`） | `esp3d_log_e`、`esp3d_log_w` |
| `3`（`DEBUG`） | `esp3d_log_e`、`esp3d_log_w`、`esp3d_log_d` |
| `4`（`ALL`） | 全部四个，包括 `esp3d_log`（详细输出） |

```mermaid
graph LR
    L4["ESP3D_LOG=4 (ALL)"]    --> A["esp3d_log ✓"]    & B["esp3d_log_d ✓"]    & C["esp3d_log_w ✓"]    & D["esp3d_log_e ✓"]
    L3["ESP3D_LOG=3 (DEBUG)"]  --> A2["esp3d_log ✗"]   & B2["esp3d_log_d ✓"]   & C2["esp3d_log_w ✓"]   & D2["esp3d_log_e ✓"]
    L1["ESP3D_LOG=1 (ERROR)"]  --> A3["esp3d_log ✗"]   & B3["esp3d_log_d ✗"]   & C3["esp3d_log_w ✗"]   & D3["esp3d_log_e ✓"]
    L0["ESP3D_LOG=0（NONE）"]   --> A4["esp3d_log ✗"]   & B4["esp3d_log_d ✗"]   & C4["esp3d_log_w ✗"]   & D4["esp3d_log_e ✗"]
```

### 项目约定（另见 `CLAUDE.md`）

- **`esp3d_log(...)`** —— 始终保留在代码库中，用于长期追踪，但在 `ESP3D_LOG=4` 之前处于休眠状态。不要移除这些调用。
- **`esp3d_log_d(...)`** —— 仅用于调试，临时性的。在排查某个特定区域时，将相关的 `esp3d_log(` 调用改名为 `esp3d_log_d(`（或新增 `_d` 调用），使其出现在级别 3。完成后改回 `esp3d_log(`。
- **`esp3d_log_w` / `esp3d_log_e`** —— 真正的警告/故障，在两个发布配置中始终编译进去。

### 大括号规则（关键）

由于这些宏可能被编译为空，在条件语句中不带大括号使用它们会在日志被剥离时产生悬空的 `if`：

```c
// WRONG — becomes "if (cond) ;" in production
if (cond)
    esp3d_log("value=%d", x);

// CORRECT
if (cond) {
    esp3d_log("value=%d", x);
}
```

## 配置选项

所有选项都是 C 预处理器宏定义。它们通过 `cmake/dev_tools.cmake` 中的 `add_compile_options()` 进行设置（见[构建配置](#构建配置)），并在 `esp3d_log.h` 中带有 `#ifndef` 保护的默认值。

| 定义 | 默认值 | 说明 |
|---|---|---|
| `ESP3D_LOG` | *（必须设置）* | 活动日志级别：0–4。 |
| `ESP3D_LOG_BACKEND` | `0`（串口） | 输出目标。见[后端](#后端)。 |
| `ESP3D_LOG_PREFIX` | `";"` | 添加到每一输出行开头的字符串。默认的 `";"` 使各行看起来像 G 代码注释——如果同一个 UART 与 CNC 控制器共用，目标固件会忽略它们。设为 `""` 可禁用。 |
| `ESP3D_LOG_TIMESTAMP` | `0` | 为 `1` 时，在每一行前添加 `[+SSSSs.MMM]`（自启动以来的秒.毫秒）。 |
| `ESP3D_LOG_BUFFER_SIZE` | `512` | 单条格式化日志行的最大字节数（静态缓冲区）。如果消息被截断则增大该值；注意 DRAM 预算——见 [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。 |
| `DISABLE_COLOR_LOG` | *（未设置 = 启用颜色）* | 为 `1` 时，将 ANSI 颜色转义序列替换为纯文本的 `[LOG]`/`[ERR]`/`[WNG]`/`[DBG]` 标签，用于不支持 ANSI 颜色的终端。 |

---

## 构建配置

`cmake/dev_tools.cmake` 通过 `PROD_BUILD` CMake 选项控制活动配置：

```bash
python tools/build_scripts/build_mgr.py <variant>        # PROD_BUILD=ON (default)
python tools/build_scripts/build_mgr.py <variant> --dev  # PROD_BUILD=OFF
```

| 设置 | `PROD_BUILD=ON`（默认） | `PROD_BUILD=OFF`（`--dev`） |
|---|---|---|
| `ESP3D_LOG` | **0**（已禁用） | **3**（debug + warning + error） |
| `DISABLE_COLOR_LOG` | 1 | 1 |
| `ESP3D_LOG_TIMESTAMP` | *（头文件默认值：0）* | **1** |
| `ESP3D_LOG_BACKEND` | *（头文件默认值：0/serial）* | 0（serial） |
| `ESP3D_LOG_BUFFER_SIZE` | *（头文件默认值：512）* | 512 |

> **生产构建**（`PROD_BUILD=ON`）会设置 `ESP3D_LOG=0`——四个宏全部编译为空，零运行时开销。若要在开发期间启用详细的 `esp3d_log()` 输出，请在 `cmake/dev_tools.cmake` 的 `else()` 分支中，把 `set(ESP3D_LOG_LEVEL 3)` 改为 `set(ESP3D_LOG_LEVEL 4)`（仅影响 `--dev` 构建）。

---

## 输出格式

每次调用 `esp3d_log_output()` 都会按以下顺序拼装该行：

```
<PREFIX><TIMESTAMP><COLOR>[filename:line] function(): <message><COLOR_RESET>\n
```

**示例**（`ESP3D_LOG_PREFIX=";"`、`ESP3D_LOG_TIMESTAMP=1`、`DISABLE_COLOR_LOG=1`）：

```
;[+0042.318] [esp3d_serial_client.cpp:127] begin(): Serial transport initialized
```

### 颜色标签

| 级别 | ANSI 颜色 | 纯文本标签（`DISABLE_COLOR_LOG=1`） |
|---|---|---|
| ALL（详细） | 青色 `\e[0;36m` | `[LOG]` |
| ERROR | 红色 `\e[0;31m` | `[ERR]` |
| WARNING | 粗体黄色 `\e[1;33m` | `[WNG]` |
| DEBUG | 粗体洋红色 `\e[1;95m` | `[DBG]` |

### 多行消息

如果格式字符串中包含 `\n` 或 `\r`，`esp3d_log_output()` 会在这些字符处进行拆分。第一个子行会带上完整的 `[file:line] func():` 头部；后续子行则缩进到相同的宽度，以便在视觉上对齐：

```
;[+0042.319] [esp3d_socket_client.cpp:88] connect(): Resolving host: 192.168.1.100
;                                                      port: 8080
;                                                      timeout: 5000 ms
```

### 线程安全

`esp3d_log_output()` 使用由 `esp3d_log_init()` 创建的 FreeRTOS 互斥量（`s_log_mutex`）。所有静态格式化缓冲区（`msg_buf`、`header_buf`、`indent_buf`、`line_buf`）都在该互斥量的保护之下，因此来自多个任务的并发日志调用（例如核心 1 上的 LVGL 任务与核心 0 上的 `esp3d_serial_rx_task`）会被安全地串行化。如果在 200 ms 内无法获取该互斥量，则该行会被**静默丢弃**，而不会造成阻塞。

在 `esp3d_log_init()` 之前发出的调用（早期启动阶段，调度器尚未运行）不存在竞争——当 `s_log_mutex` 仍为 `NULL` 时会跳过互斥量检查。

---

## 后端

每次构建只有一个后端处于活动状态，由编译期的 `ESP3D_LOG_BACKEND` 选择。每个后端都实现 `esp3d_log_backend.h` 中定义的相同四函数接口：

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Provided by exactly one backend source file (linked at compile time):
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

### 后端选择概述

```mermaid
graph TD
    subgraph "components/esp3d_log/ (组件库)"
        CORE2["esp3d_log.c\nesp3d_log_init() 调用\nesp3d_log_get_backend()"]
    end

    subgraph "Compile-time selection (ESP3D_LOG_BACKEND 值)"
        S0{"0 - 串口"}
        S1{"1 - SD 卡"}
        S2{"2 - UART2"}
        S3{"3 - Telnet"}
        S4{"4 - WebSocket"}
        S5{"5 - USB CDC"}
    end

    subgraph "后端目标文件"
        F0["backends/esp3d_log_serial.c\n在此组件中\n（无 app 依赖）"]
        F1["main/modules/log/sd/\nesp3d_log_sd_backend.cpp\n（在 libmain.a 中）"]
        F2["main/modules/log/uart2/\nesp3d_log_uart2_backend.cpp\n在 libmain.a 中"]
        F3["main/modules/log/telnet/\nesp3d_log_telnet_backend.cpp\n在 libmain.a 中"]
        F4["main/modules/log/websocket/\nesp3d_log_websocket_backend.cpp\n在 libmain.a 中"]
        F5["main/modules/log/usb_cdc/\nesp3d_log_usb_cdc_backend.cpp\n在 libmain.a 中"]
    end

    CORE2 --> S0 & S1 & S2 & S3 & S4 & S5
    S0 --> F0
    S1 --> F1
    S2 --> F2
    S3 --> F3
    S4 --> F4
    S5 --> F5
```

### 为什么后端 1–5 位于 `main/`

`esp3d_log` 组件必须保持无依赖，这样才能被包含进任何构建中。后端 1–5 依赖应用层服务（`ESP3DSd`、网络服务等），而组件完全不需要了解它们。因此它们位于 `main/modules/log/`，并由 `main/CMakeLists.txt` 有条件地加入构建——同一时间绝不会存在多于一个，因为每个后端都提供自己的 `esp3d_log_get_backend()`，两个会在链接时发生冲突。在 `components/esp3d_log/CMakeLists.txt` 中，只有一个分支（`ESP3D_LOG_BACKEND` 取值 1 到 5）不会在组件中编译任何内容；其他任何值都会回退到串口并给出警告。新增一个后端 = 扩展该取值范围以及 `main/CMakeLists.txt`。

### `-u esp3d_log_get_backend` 链接器标志

`components/esp3d_log/CMakeLists.txt` 会在 `ESP3D_LOG_BACKEND != 0` 时添加以下内容：

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

**此标志为必需项。** 缺少它时，后端 1–5 将无法链接，并报出 "undefined reference to `esp3d_log_get_backend`" 错误，即使后端的 `.cpp` 能干净编译。根本原因：ESP-IDF 只链接一次 `libmain.a`，而且发生在本组件的库*之前*。等到链接器看到 `esp3d_log.c.obj` 的引用时，它已经越过了 `libmain.a`，不会再回头处理。`-u` 标志强制该符号从链接一开始就被视为“需要”，从而无论扫描顺序如何，都能把该目标文件从 `libmain.a` 中取出——ESP-IDF 自身的组件也采用同样的做法（例如 `components/esp_timer/CMakeLists.txt`）。

> **更改 `ESP3D_LOG_BACKEND` 时务必使用全新的构建目录。** 已有的 `build/` 目录可能会静默保留旧后端，且不报任何错误或警告。

---

### 后端详情

#### 后端 0 — 串口（默认）

**文件：** `components/esp3d_log/backends/esp3d_log_serial.c`  
**状态：** 已实现。始终可用，无应用层依赖。

- 通过 `esp_log_write(ESP_LOG_ERROR, "[ESP3D-X]", ...)` 写入，使输出不受 ESP-IDF 自身日志级别过滤的影响。
- `init()` 通过 `esp_log_level_set("*", ESP_LOG_NONE)` 屏蔽所有其他 ESP-IDF 日志标签（`wifi`、`sdmmc`、`vfs_fat_sdmmc` 等），以保持控制台整洁——除非定义了 `SHOW_ESP_LOG`。
- `flush()` 调用 `fflush(stdout)`。

#### 后端 1 — SD 卡

**文件：** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**状态：** 已实现。需要 `SD_CARD_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查）。
**依赖：** `ESP3DSd`（`main/modules/filesystem/esp3d_sd.h`）

自 a14 起为异步（日志客户端是观察者，绝不能干扰被观察的系统）：

- `write()` 永不阻塞，也从不直接操作 SD：它把整行复制到静态的 4 KB 流缓冲区中，缓冲区满时则丢弃并计数。
- 一个低优先级写入任务（核心 0）每 200 ms 清空一次缓冲区：每次刷新执行一次 open / append / close，并对每次刷新的操作量设上限，以缩短对共享 SD 的占用时间；当 `accessFS()` 报告 SD 忙时，稍后重试。
- SD 挂载之前记录的日志行会被保留（最多到缓冲区大小）；每次启动都以 `===== boot (reset reason: …) =====` 标记开头；被丢弃的行会在文件中报告。
- 达到 1 MB 时轮转：`/esp3dlog.txt` 被重命名为 `/esp3dlog.old.txt`（原有的旧文件被替换）。

详情与时序图：[logging_backends.md](logging_backends.md#backend-1--sd-card)。

#### 后端 2 — 副 UART

**文件：** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**状态：** 已实现。**本仓库中目前没有开发板定义了所需的引脚。**

该后端要求目标开发板的 `board_config.h` 定义一个与主 CNC 串口链路（`UART_PORT_IDX`）**真正独立**的 UART：

```c
#define ESP3D_LOG_UART_PORT_IDX  UART_NUM_1   // not UART_PORT_IDX
#define ESP3D_LOG_UART_TX_PIN    GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN    GPIO_NUM_xx
// optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS 115200
```

如果前三个宏定义中有任何一个缺失，编译时会触发 `#error` —— 不会回退到其他端口的引脚。

- `init()` 安装 UART 驱动，配备 512 字节的 TX 环形缓冲区（由 ISR 排空，因此 `write()` 只是拷入数据并立即返回）以及 256 字节的 RX 缓冲区（驱动要求必须有，但从不读取 —— 这是一个仅用于日志的单向通道）。
- `write()` 调用 `uart_write_bytes()`。可以从任何任务中安全调用，包括 LVGL。
- `flush()` 是空操作 —— 在这里阻塞等待 `uart_wait_tx_done()` 会卡住调用它的任务。

#### 后端 3 — Telnet

**文件：** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**状态：** 已实现。需要 `SOCKET_SERVER_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查）。  
**依赖：** `ESP3DSocketServer`（`main/modules/socket_server/esp3d_socket_server.h`）

复用项目中已有的 telnet/原始 TCP 控制台服务器，而不是再搭建第二个：

- `write()` 创建一个 `ESP3DMessage`（`ESP3DClient::newMsg(..., ESP3DClientType::socket_server, ...)`）并交给 `esp3dSocketServer.process()` —— 与其他所有面向 socket 的文本走同一条路径。`process()` 只是入队（有互斥锁保护）并立即返回，从任何任务调用都安全，包括 LVGL。
- 在真正有 telnet 客户端连接之前不做任何事（`isConnected()` 检查）—— 启动早期不依赖网络。
- **重入保护**（`s_in_write`）：`process()` 自身在队列满时会调用 `esp3d_log_e()`。若没有该保护，就会通过 `esp3d_log_output()` 重新进入 `write()`，在队列持续满的情况下无限递归。

> `SOCKET_SERVER_SERVICE` 与 `SOCKET_CLIENT_SERVICE`（CNC-over-WiFi）互斥 —— Telnet 后端不能与 CNC-over-WiFi-TCP 变体一起使用。

#### 后端 4 — WebSocket

**文件：** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**状态：** 已实现。需要同时启用 `WIFI_SERVICE=ON`、`WEB_SERVICES=ON` 和 `WS_SERVER_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查）。  
**依赖：** `ESP3DWsDataService`（`main/modules/websocket_server/esp3d_ws_data_service.h`）

以 Telnet 后端复用 `esp3dSocketServer` 的同样方式，复用已有的 WS 数据服务器：

- `write()` 创建一个 `ESP3DMessage`（`ESP3DClient::newMsg(..., ESP3DClientType::websocket_server, ...)`）并交给 `esp3dWsServerDataService.process()`，最终调用 `httpd_ws_send_frame_async()` —— 这是 ESP-IDF 的 `httpd` API，明确设计为可以从任何任务安全调用。
- 在 WS 客户端接入之前不做任何事（`isConnected()` 检查）。
- **重入保护**（`s_in_write`）：比 Telnet 更需要严格 —— `process()` 在每次调用时都无条件调用 `esp3d_log()`（不只是出错时）。若没有该保护，第一次调用就会立即重新进入 `write()` 并无休止地递归下去。

- 广播 id（a14 修复）：消息以 `request_id.id = 0` 发送；`newMsg()` 设置的时间戳会让 `process()` 推送到一个不存在的 socket。Telnet 后端也做了同样的修复。

> 没有任何 PiBot 变体默认发布这种组合 —— 所有 WiFi 变体都使用 `SOCKET_CLIENT_SERVICE`，它与 `WS_SERVER_SERVICE` 互斥。要测试这个后端，需要一个临时的自定义变体并设置 `WS_SERVER_SERVICE=ON`（以及 `WEBUI_SERVER=ON`，以绕过 `esp3d_http_service.cpp` 中一个无关的编译缺口）。

#### 后端 5 — USB CDC（a14）

**文件：** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**状态：** 已实现。需要 `USB_CDC_DEVICE_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查）。常量 `ESP3D_LOG_BACKEND_USB_CDC` = 5。
**依赖：** `usb_cdc_device` 驱动（CDC #1 = 日志，CDC #0 = 命令）

与 SD 后端设计相同：静态 4 KB 流缓冲区，一个低优先级写入任务，仅在终端持有端口打开（DTR）时向 CDC #1 写入。它从不安装 TinyUSB（由 USB CDC 命令客户端安装）。详见：[logging_backends.md](logging_backends.md#backend-5--usb-cdc-1-a14)。

---

## 运行时钩子

自 2026-07 起，`esp3d_log_output()` 在正常写入后端的同时，**还会**把每次日志调用分发给已注册的钩子。`esp3d_log` 完全不知道钩子会对消息做什么。

```c
// esp3d_log.h
typedef void (*esp3d_log_hook_t)(int level, const char *message);

#define ESP3D_LOG_HOOKS_MAX 2   // fixed-size slots — no dynamic allocation

bool esp3d_log_register_hook(esp3d_log_hook_t hook);   // false if full or NULL
void esp3d_log_unregister_hook(esp3d_log_hook_t hook); // no-op if not found
```

- **`level`** —— 取值为 `ESP3D_LOG_LEVEL_ERROR / WARNING / DEBUG / ALL` 之一。
- **`message`** —— 纯格式化消息（不带文件/行号/时间戳装饰），仅在调用期间有效。如有需要请自行复制。
- **级别过滤由钩子自身负责** —— `esp3d_log` 会传递每一次调用，不做筛选。
- 当 `ESP3D_LOG == 0`（生产环境）时，`register_hook` 和 `unregister_hook` 会编译为空操作存根 —— 注册调用周围无需再加 `#if ESP3D_LOG` 保护。
- 第三次调用 `register_hook()`（超出 `ESP3D_LOG_HOOKS_MAX = 2`）会返回 `false`。
- **在日志互斥锁释放之后才进行分发（a14）。** 消息会被复制到本地缓冲区（`msg_buf` 是共享的静态缓冲区，可能被其他任务覆写），然后交还互斥锁，再运行钩子。在互斥锁（非递归）保护下分发，会导致每当某个钩子再次记录日志时出现 200 ms 的阻塞并丢失一行日志。
- **可重入保护（`s_hook_dispatch_active`，a14）。** 在一次分发运行期间，嵌套的分发会被跳过，因此再次记录日志的钩子不会造成递归；嵌套的那一行日志仍会写入后端。

```mermaid
sequenceDiagram
    participant Caller
    participant Core as esp3d_log_output()
    participant Backend as 活动后端
    participant Hook as onLogHook
    participant Hist as esp3d_system_message_history

    Caller->>Core: esp3d_log_e("message")
    Core->>Core: 格式化 + 多行拆分
    Core->>Backend: write(formatted_line)
    Core->>Core: 复制消息，释放日志互斥锁
    Core->>Hook: hook(ESP3D_LOG_LEVEL_ERROR, "message")（若已有分发正在运行则跳过）
    Hook->>Hook: level == ERROR？
    Hook->>Hist: esp3d_system_message_add(error, "message")
    Hist->>Hist: 推入双端队列（上限 20 条）
    Hist->>Values: esp3dXValues.set_value(local_message_history, ...)
```

### 参考消费者：`esp3d_system_message_history`

`main/core/esp3d_system_message_history.cpp` 注册了一个钩子，把错误级别的消息捕获到一个小型的易失性历史记录中（仅存于 RAM，最多 20 条，重启后清空），并显示在固件状态屏幕的 **Local** 消息列表中：

```c
// main/core/esp3d_system_message_history.cpp
static void onLogHook(int level, const char *message) {
    if (level == ESP3D_LOG_LEVEL_ERROR) {
        esp3d_system_message_add(ESP3DSystemMessageType::error, message);
    }
}

void esp3d_system_message_hook_log_errors() {
    esp3d_log_register_hook(onLogHook);
}
```

仅从 `main/display/esp3d_ui.cpp` 中的 `UIManager::initialize()` 注册一次——只有在确实存在用于显示错误的屏幕时才注册。此后固件中所有现有的 `esp3d_log_e(...)` 调用都会自动显示在该屏幕上，无需逐个修改调用点。

### 何时使用钩子，何时直接调用

| 情形 | 推荐做法 |
|---|---|
| 希望现有的 `esp3d_log_e(...)` 同时向一个消费者提供数据 | **注册钩子**——无需修改调用点 |
| 该事件本身并不是错误（例如 UI 警告） | **直接调用消费者**——`esp3d_system_message_add(warning, ...)` 完全绕过钩子 |

---

## 初始化顺序

`esp3d_log_init()` 由 `main/main.cpp` 中的 `ESP3DX::begin()` 调用一次：

```mermaid
flowchart LR
    A["esp3d_log_init()"]
    B["创建 FreeRTOS 互斥量\ns_log_mutex"]
    C["屏蔽杂乱的 ESP-IDF\n日志标签（wifi、sdmmc 等）\n除非设置了 SHOW_ESP_LOG"]
    D["esp3d_log_get_backend()\n→ 当前活动后端描述符"]
    E["backend->init()"]

    A --> B --> C --> D --> E
```

---

## 数据流

```mermaid
flowchart TD
    A["esp3d_log_e('Failed: %d', err)"]
    B{{"级别门限：\nESP3D_LOG >= 1？"}}
    C["esp3d_log_output(\n  ESP3D_LOG_LEVEL_ERROR, LOG_COLOR_ERROR,\n  __FILE__, __LINE__, __FUNCTION__,\n  'Failed: %d', err\n)"]
    D["获取互斥锁（200 毫秒，否则丢弃）"]
    E["vsnprintf → msg_buf\n例如 'Failed: 5'"]
    F{{"s_hooks[i] != NULL？\n（最多 2 个）"}}
    G["hook(ERROR, 'Failed: 5')"]
    H["构建头部字符串：\n'[esp3d_serial_client.cpp:127] begin(): '"]
    I["构建续行缩进\n（与头部同宽）"]
    J["按 \n / \r 分割"]
    K["write_line(color, header|indent, segment)"]
    L["组装该行：\nprefix + timestamp + color\n+ header + text + reset + \n"]
    M["backend->write(line_buf, len)"]
    N["backend->flush()"]
    O["释放互斥锁"]

    A --> B
    B -->|"是"| C
    B -->|否| Z["（无 - 零开销）"]
    P["将 msg_buf 复制到本地缓冲区"]
    C --> D --> E --> H --> I --> J --> K --> L --> M --> N --> P --> O --> F
    F -->|是，没有调度在运行| G --> F
    F -->|完成| END["return"]
```

钩子最后运行，即在互斥锁释放之后（a14）。

---

## 集成点

| 模块 | 关系 |
|---|---|
| `main/main.cpp` → `ESP3DX::begin()` | 启动时调用 `esp3d_log_init()` |
| `main/display/esp3d_ui.cpp` → `UIManager::initialize()` | 调用 `esp3d_system_message_hook_log_errors()` 以注册 UI 错误钩子 |
| `main/core/esp3d_system_message_history.cpp` | 实现 `onLogHook`；将错误转发给 `esp3dXValues`（`local_message_history`）和固件状态屏幕 |
| `main/modules/socket_server/` | Telnet 后端（3）依赖 `esp3dSocketServer` |
| `main/modules/websocket_server/` | WebSocket 后端（4）依赖 `esp3dWsServerDataService` |
| `main/modules/filesystem/esp3d_sd.h` | SD 后端（1）依赖共享的 SD 访问器 —— 参见 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| `cmake/dev_tools.cmake` | 设置 `ESP3D_LOG`、`ESP3D_LOG_BACKEND`、`ESP3D_LOG_TIMESTAMP`、`DISABLE_COLOR_LOG`、`ESP3D_LOG_BUFFER_SIZE` |
| `cmake/sanity_check.cmake` | 若在未选择其所需服务的情况下选择了 SD/Telnet/WebSocket 后端，则报致命错误 |

---

## 用法示例

**常规跟踪 —— 长期保留，除非 `ESP3D_LOG=4`，否则处于休眠状态：**
```c
esp3d_log("Connection state: %d -> %d", old_state, new_state);
```

**定向调试会话** —— 临时提升为 `_d`，完成后改回：
```c
esp3d_log_d("Parsed value=%d from '%s'", value, raw);
```

**可恢复 / 降级状态：**
```c
esp3d_log_w("MTU negotiation failed (status %d), using default: %d", status, mtu);
```

**用户可能需要知晓的故障** —— 同时通过钩子显示在固件状态屏幕上：
```c
esp3d_log_e("Failed to connect to %s:%d", host, port);
```

**`uint64_t` 格式化（nanolib 的 printf 不支持 `%llu`）：**
```c
esp3d_log("Free heap: %s bytes", U64_STR(esp_get_free_heap_size()));
```

**多行消息 —— 自动拆分并缩进对齐：**
```c
esp3d_log("Connecting:\n  host=%s\n  port=%d\n  timeout=%dms", host, port, timeout_ms);
```
