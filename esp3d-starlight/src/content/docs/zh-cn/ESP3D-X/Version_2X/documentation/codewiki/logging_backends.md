---
title: "logging_backends — 日志输出后端实现"
---

# logging_backends — 日志输出后端实现

本模块包含 `esp3d_log` 子系统的五个依赖应用的日志输出后端：SD 卡、第二路 UART、Telnet、WebSocket 和 USB CDC（a14 中新增）。关于完整的系统概述（宏、级别过滤、格式、钩子、构建配置），请参阅 [esp3d_log.md](esp3d_log.md)。

---

## 背景

`esp3d_log` 组件（`components/esp3d_log/`）保持无外部依赖，以便能够被包含到任何构建中。依赖应用层服务（文件系统、网络、UART 驱动）的后端无法放在该组件内。它们位于此处 —— `main/modules/log/` 下每个后端一个子目录 —— 并由 `main/CMakeLists.txt` 在选中相应的 `ESP3D_LOG_BACKEND` 值时条件编译。

```
main/modules/log/
├── sd/
│   └── esp3d_log_sd_backend.cpp        # Backend 1: SD card
├── uart2/
│   └── esp3d_log_uart2_backend.cpp     # Backend 2: secondary UART
├── telnet/
│   └── esp3d_log_telnet_backend.cpp    # Backend 3: reuses esp3dSocketServer
├── websocket/
│   └── esp3d_log_websocket_backend.cpp # Backend 4: reuses esp3dWsServerDataService
└── usb_cdc/
    └── esp3d_log_usb_cdc_backend.cpp   # Backend 5: native USB CDC #1
```

无依赖的串口后端（值为 0）位于组件内的 `components/esp3d_log/backends/esp3d_log_serial.c`，并且始终可用。

---

## 共享接口

每个后端都实现定义在 `components/esp3d_log/esp3d_log_backend.h` 中的同一个四函数结构体：

```c
typedef struct {
    void (*init)(void);                       // called once from esp3d_log_init()
    void (*write)(const char *data, int len); // called per formatted line
    void (*flush)(void);                      // called after each write()
    void (*deinit)(void);                     // release resources
} esp3d_log_backend_t;

// Each backend source file provides exactly one of these:
const esp3d_log_backend_t *esp3d_log_get_backend(void);
```

核心分发器（`esp3d_log.c` 中的 `esp3d_log_output()`）会为每一行已格式化的内容调用 `backend->write()`，随后立即调用 `backend->flush()`。传给 `write()` 的 `data` 指针是一个静态缓冲区，仅在该次调用期间有效——后端必须同步消费它，或者将其复制出来。

### 编译保护

全部五个后端都由与核心部分相同的条件控制：

```cpp
#if ESP3D_LOG || ESP3D_X_BENCHMARK
// ... implementation ...
#endif
```

因此，即使通用日志功能被禁用，这些后端仍会参与基准测试构建（`ESP3D_X_BENCHMARK`）。

---

## 共同的设计原则

五个后端都遵循相同的约束：

| 原则 | 理由 |
|---|---|
| **绝不阻塞调用方任务** | `write()` 可能在核心 1 的 LVGL 任务中被调用。在那里发生任何阻塞都会延迟界面渲染。 |
| **尽力而为 / 忙时丢弃** | 在 `write()` 中重试或等待，会把一次日志调用变成可能阻塞实时任务的流控事件。SD 和 USB CDC 后端把行缓冲在一个静态 RAM 流缓冲区中，由它们自己的低优先级任务排空，缓冲区满时丢弃（并计数）这些行。 |
| **无堆分配** | 只使用静态初始化器、静态缓冲区和任务、栈上局部状态；`write()` 内部不调用 `malloc()`。 |
| **必要时使用可重入保护** | 某些后端经过的服务内部会调用 `esp3d_log_*`，从而通过 `esp3d_log_output()` 形成重入路径。`volatile bool s_in_write` 可防止无限递归。 |
| **除串口外 `flush()` 为空操作** | SD 和 USB CDC 是异步的（由它们的写入任务执行刷新）。UART2 和 WebSocket 则必须阻塞等待硬件排空。只有串口后端会刷新（`fflush(stdout)`）。 |

---

## 后端 1 —— SD 卡

**文件：** `main/modules/log/sd/esp3d_log_sd_backend.cpp`
**需要：** `SD_CARD_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查）
**依赖：** 通过 `filesystem/esp3d_sd.h` 使用 `ESP3DSd`、FreeRTOS 静态流缓冲区和任务

在 a14 中，围绕 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) 中的一条规则进行了重写：日志客户端是一个观察者，它绝不能干扰被观察的系统。

```mermaid
sequenceDiagram
    participant Task as 日志记录任务
    participant W as sd_log_write()
    participant BUF as 流缓冲区（4 KB，静态）
    participant WT as sd_log 任务（核心 0，idle+1）
    participant SD as ESP3DSd

    Task->>W: 在 esp3d_log_output() 互斥锁下执行 write(line, len)
    alt 没有足够空间容纳整行
        W->>W: s_dropped++（该行被丢弃）
    else
        W->>BUF: xStreamBufferSend(line, 0 timeout)
    end
    loop 每 200 毫秒（或有数据到达时）
        WT->>BUF: 最多接收 512 B
        alt SD 未挂载或 accessFS() 忙
            WT->>WT: 保留该数据块，稍后重试
        else SD 可用
            WT->>SD: open("/esp3dlog.txt", "a")
            WT->>SD: 启动标记（首次刷新）或 "日志继续"（轮转之后）
            WT->>SD: 写入该数据块 + 最多再写 8 个数据块
            WT->>SD: 如有则输出 "[log] N line(s) dropped"，位于行末
            WT->>SD: 关闭，若超过 1 MB 则轮转，releaseFS()
        end
    end
```

### 行为

- **`write()` 永不阻塞，也从不直接操作 SD。** 它把整行内容复制到一个静态的 4 KB RAM 流缓冲区（`SD_LOG_BUF_SIZE`）中；当缓冲区已满时则丢弃该行并计数（要么整行写入，要么什么都不写：只写半行会损坏文件）。丢失的是观察者的数据，绝不会是系统的数据。
- **一个专用的写入任务负责排空缓冲区**（`sd_log`，4 KB 静态栈，优先级 `tskIDLE_PRIORITY + 1`，绑定到核心 0，避开 LVGL 所在核心）。它每 200 ms 唤醒一次（`SD_LOG_FLUSH_MS`），并以 512 字节为块写入：每次刷新只做一次打开 / 追加 / 关闭，而不是每行一次；额外块数上限为 8 个（`SD_LOG_MAX_CHUNKS_PER_FLUSH`），以便缩短 SD 被占用对其他 SD 使用者的时间。记录日志的任务（串口 RX、gcode 主机、LVGL）从不等待 SD I/O。
- **启动阶段的日志行会被保留。** 在 SD 挂载之前记录的日志行会留在缓冲区中（最多到其容量上限），并在 SD 可用后立即写入。
- **启动标记。** 文件会累积多次启动记录（追加模式）：第一次刷新写入 `===== boot (reset reason: <reason>) =====`（`esp3d_hal::resetReason()`）。轮转之后，新文件以 `===== log continued (boot reset reason: <reason>) =====` 开头。
- **被丢弃的行会被上报**为 `[log] N line(s) dropped (log buffer full)`，且仅在已写入的数据正好结束一行时才写入，这样提示绝不会出现在某行的中间。
- **轮转而非截断。** 超过 `SD_LOG_MAX_SIZE`（1 MB）后，`/esp3dlog.txt` 被重命名为 `/esp3dlog.old.txt`（此前的旧文件被替换），并新建一个文件。
- **共享 SD。** 写入任务只在一次刷新的几毫秒内占用 SD；当 `accessFS()` 报告其忙时（任务正在运行、共享 SD 的 MCU），稍后简单重试即可。
- **`flush()` 是空操作**（设计上即为异步）。`init()` 创建流缓冲区和任务，全部为静态分配（仅用于调试的后端）。如果缓冲区无法创建，则每次 `write()` 都会被丢弃。
- **单写入者 / 单读取者**，这是 FreeRTOS 流缓冲区的要求：`write()` 始终在 `esp3d_log_output()` 的互斥锁下调用，而写入任务是唯一的读取者。

### 后果

在活动作业期间，或当 SD 卡被其他方占用时，各行会留在缓冲区中等待而不会被丢弃，只要它们能容纳在 4 KB 内。SD 仲裁模型参见 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## 后端 2 — 辅助 UART

**文件：** `main/modules/log/uart2/esp3d_log_uart2_backend.cpp`  
**要求：** 开发板的 `board_config.h` 必须定义三个宏（见下文）。**本仓库中目前没有开发板定义它们。**  
**依赖：** ESP-IDF `driver/uart.h`、`driver/gpio.h`

### 必需的开发板宏定义

```c
// Must be a UART port genuinely separate from UART_PORT_IDX (the CNC serial link).
#define ESP3D_LOG_UART_PORT_IDX   UART_NUM_1    // e.g. UART_NUM_1 or UART_NUM_2
#define ESP3D_LOG_UART_TX_PIN     GPIO_NUM_xx
#define ESP3D_LOG_UART_RX_PIN     GPIO_NUM_xx
// Optional — defaults to 115200 if omitted:
#define ESP3D_LOG_UART_BAUD_RATE_BPS  115200
```

如果前三者中有任何一个缺失，编译时会触发 `#error` 并给出说明信息。不存在静默回退。静默复用主 UART 的引脚会破坏 CNC 通信。

### 行为

- **`init()`** 安装 UART 驱动，配置如下：
  - TX 环形缓冲区：512 字节（由 ISR 排空 —— `write()` 复制数据后立即返回）
  - RX 环形缓冲区：256 字节（ESP-IDF 驱动 API 要求；从不读取 —— 这是一个单向日志通道）
  - 如果任何 ESP-IDF 初始化调用失败，`s_initialized` 保持为 `false`，之后所有 `write()` 调用都是空操作。
- **`write()`** 调用 `uart_write_bytes()`。可安全地从任何任务调用，包括 LVGL。
- **`flush()`** 是空操作 —— 阻塞在 `uart_wait_tx_done()` 上会卡住调用它的任务。
- **`deinit()`** 调用 `uart_driver_delete()` 释放端口。

### 测试

由于目前没有任何开发板定义了所需的引脚，要验证该后端能否编译，需要临时把这三个宏定义以任意的 `GPIO_NUM_*` 值添加到某个开发板的 `board_config.h` 中，构建，然后再撤销。

---

## 后端 3 —— Telnet

**文件：** `main/modules/log/telnet/esp3d_log_telnet_backend.cpp`  
**需要：** `SOCKET_SERVER_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制要求）  
**依赖：** `ESP3DSocketServer`（通过 `socket_server/esp3d_socket_server.h`）、`ESP3DClient`（通过 `esp3d_client.h`）

```mermaid
sequenceDiagram
    participant Task
    participant Backend as telnet_log_write()
    participant Server as esp3dSocketServer

    Task->>Backend: write(line, len)
    alt s_in_write == true
        Backend-->>Task: （可重入保护 - 丢弃）
    else
        Backend->>Server: isConnected()?
        alt 没有客户端连接
            Server-->>Backend: false
            Backend-->>Task: （静默丢弃）
        else 客户端已连接
            Server-->>Backend: true
            Backend->>Backend: s_in_write = true
            Backend->>Backend: ESP3DClient::newMsg(system, socket_server, data, len)
            Backend->>Server: process(msg)
            note over Server: 仅入队（互斥锁保护），<br>实际发送在套接字服务器自身的任务中
            Backend->>Backend: s_in_write = false
        end
    end
```

### 行为

- **复用 `esp3dSocketServer`**，而不是再开启第二个 TCP 服务器。一行日志变成一个 `ESP3DMessage`，通过 `ESP3DClientType::socket_server` 路由，与其他任何发往套接字的文本走同一条路径。
- **`process()` 仅入队。** 实际的套接字写入稍后在套接字服务器自己的任务上执行（其直发路径只保留给命令应答，绝不用于这些系统来源的行）。因此 `write()` 可以从任何任务安全调用，包括 LVGL。
- **广播 id（a14 修复）。** `ESP3DClient::newMsg()` 用时间戳填充 `request_id`，而套接字服务器只发送 id 为 0 或与某个客户端套接字匹配的消息，因此这些日志行被丢弃。现在后端设置 `msg->request_id.id = 0`（广播给每个已连接的客户端）。
- **无启动早期依赖。** 在 telnet 客户端真正连接之前，`isConnected()` 守卫返回 false。在此之前后端不做任何事。
- **重入守卫（`s_in_write`）。** 当发送队列已满时，`ESP3DSocketServer::process()` 会调用 `esp3d_log_e()`。没有该守卫，这条错误日志会通过 `esp3d_log_output()` 重新进入 `telnet_log_write()`，在队列持续满的情况下无限递归。

### 构建约束

`SOCKET_SERVER_SERVICE` 与 `SOCKET_CLIENT_SERVICE`（CNC-over-WiFi TCP）互斥。Telnet 后端不能与 CNC-over-WiFi 变体一起使用。兼容性表见 [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 后端 4 — WebSocket

**文件：** `main/modules/log/websocket/esp3d_log_websocket_backend.cpp`  
**需要：** `WIFI_SERVICE=ON`、`WEB_SERVICES=ON` 和 `WS_SERVER_SERVICE=ON` 同时开启（由 `cmake/sanity_check.cmake` 强制检查）  
**依赖：** 通过 `websocket_server/esp3d_ws_data_service.h` 引入的 `ESP3DWsDataService`，通过 `esp3d_client.h` 引入的 `ESP3DClient`

### 行为

- **复用 `esp3dWsServerDataService`**，方式与 Telnet 后端复用 `esp3dSocketServer` 相同。一行日志变成一个 `ESP3DMessage`，通过 `ESP3DClientType::websocket_server` 路由。
- **调用路径：`process()` → `BroadcastTxt()` → `pushMsgTxt()` → `httpd_ws_send_frame_async()`。** 最后这个调用是 ESP-IDF 的 `httpd` API，它被设计为可以从任何任务安全调用——它会把该帧排入 httpd 服务器自己的工作线程队列。`write()` 可以从任何任务安全调用，包括 LVGL。
- **无启动早期依赖。** 在 WS 客户端接入之前，`isConnected()` 守卫返回 false。
- **广播 id（a14 修复）。** 与 Telnet 相同，`msg->request_id.id = 0`：非零 id 会让 `process()` 向那个（并不存在的）套接字推送。启用认证时，广播数据只会发给已授权的 `/wsdata` 套接字（见 [websocket_server.md](websocket_server.md)）；`process()` 从不调用认证服务，因此日志任务不可能在它上面死锁。
- **重入守卫（`s_in_write`），比 Telnet 的更严格。** `process()` 在*每一次*调用时都会无条件调用 `esp3d_log()`（不只是在失败时）。没有该守卫，后端的第一次调用就会立即通过 `esp3d_log_output()` 重新进入 `ws_log_write()` 并无限递归。

### 构建约束

没有任何 PiBot 变体默认启用 `WS_SERVER_SERVICE=ON`——所有 WiFi 变体都使用 `SOCKET_CLIENT_SERVICE`，而它与 `WS_SERVER_SERVICE` 互斥。测试此后端需要一个临时的自定义变体。构建此类变体时，还应启用 `WEBUI_SERVER=ON`，以避免在 `WS_SERVER_SERVICE=ON` + `WEBUI_SERVER=OFF` 时 `esp3d_http_service.cpp` 中出现的无关编译缺口。

---

## 后端 5 —— USB CDC #1（a14）

**文件：** `main/modules/log/usb_cdc/esp3d_log_usb_cdc_backend.cpp`
**需要：** `USB_CDC_DEVICE_SERVICE=ON`（由 `cmake/sanity_check.cmake` 强制检查；带原生 USB 的 ESP32-S2 / S3 开发板）
**依赖：** `usb_cdc_device` 驱动（`usb_cdc_device_connected()`、`USB_CDC_DEVICE_PORT_LOG`）、FreeRTOS 静态流缓冲区与任务

原生 USB 设备提供两个 CDC 端口：CDC #0 承载命令（USB CDC 命令客户端），CDC #1 承载日志。两者的会话相互独立。设计与 SD 后端相同：

- **`write()` 永不阻塞，也永不触碰 USB。** 它把该行复制到静态 4 KB 流缓冲区中，缓冲区满时则丢弃并计数。
- **一个低优先级写入任务**（`usb_log`，3 KB 静态栈，`tskIDLE_PRIORITY + 1`，核心 0）以 256 字节为单位把缓冲区排空到 CDC #1，每 50 ms 唤醒一次，**且仅在有终端保持打开该端口（DTR）时运行**。对于不读取数据的主机，每次写入最多等待 100 ms。
- **启动阶段的日志行会被保留。** 在端口被打开之前记录的日志行（启动阶段、TinyUSB 尚未安装）会留在缓冲区中直到缓冲区满；更新的行会被丢弃并计数，直到有终端读取它们。当终端打开端口时，会收到一个 `===== log (reset reason: <reason>) =====` 标记；被丢弃的行会报告为 `[log] N line(s) dropped (log buffer full)`。
- **此后端永不安装 TinyUSB。** 全局驱动由 USB CDC 命令客户端安装，这就是为什么需要 `USB_CDC_DEVICE_SERVICE`。ROM / 引导程序输出和 panic 消息无法获取。
- **无递归：** `write()` 和 USB 写入路径都不会调用 `esp3d_log`，因此没有重入保护。

参见 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) 中的“原生 USB 设备”。

---

## 重入保护对比

| 后端 | 是否有保护 | 重入触发条件 |
|---|---|---|
| 串口（0） | 否 | `esp_log_write()` 不会回调到 `esp3d_log` |
| SD 卡（1） | 否 | SD 文件系统操作不会回调到 `esp3d_log` |
| 辅助 UART（2） | 否 | `uart_write_bytes()` 不会回调到 `esp3d_log` |
| Telnet（3） | 是（`s_in_write`） | `esp3dSocketServer::process()` 在队列满时调用 `esp3d_log_e()` |
| WebSocket（4） | 是（`s_in_write`） | `esp3dWsServerDataService::process()` 每次调用都会调用 `esp3d_log()` |
| USB CDC（5） | 否 | `write()` 和 USB 写入路径都不会调用 `esp3d_log` |

---

## `-u esp3d_log_get_backend` 链接器标志

`components/esp3d_log/CMakeLists.txt` 添加了：

```cmake
target_link_libraries(${COMPONENT_LIB} INTERFACE "-u esp3d_log_get_backend")
```

whenever `ESP3D_LOG_BACKEND != 0`。**请勿删除此项。** 没有它，即使后端的 `.cpp` 能干净编译，后端 1–5 仍会链接失败，报出 “undefined reference” 错误。根本原因：ESP-IDF 会先扫描 `libmain.a`（这些后端所在的库），再扫描本组件的库，因此当看到 `esp3d_log.c.obj` 中的引用时，链接器已经越过了 `libmain.a`，不会再回头处理它。`-u` 标志强制该符号从链接一开始就被视为“所需”，从而无论扫描顺序如何，都能把后端目标文件从 `libmain.a` 中取出——这正是 ESP-IDF 自身组件所使用的同一种惯用做法。

> **切换 `ESP3D_LOG_BACKEND` 时务必使用全新的构建目录。** 增量构建可能会静默保留之前编译的后端，并在没有任何错误的情况下报告成功。

---

## 添加新后端

1. **在 `main/modules/log/` 下创建一个子目录**（例如 `main/modules/log/mybackend/`）。

2. **实现四个函数**和工厂函数，遵循现有后端的模式：

```cpp
#include "esp3d_log_backend.h"

#if ESP3D_LOG || ESP3D_X_BENCHMARK

namespace {

void mybackend_init(void)   { /* open resources — or no-op */ }
void mybackend_flush(void)  { /* flush if buffered — or no-op */ }
void mybackend_deinit(void) { /* close/release — or no-op */ }

void mybackend_write(const char *data, int len) {
    if (!data || len <= 0) { return; }
    // Must never block. Drop on any busy condition.
    // Add a reentrancy guard (volatile bool s_in_write) if the
    // destination service internally calls any esp3d_log_* macro.
}

const esp3d_log_backend_t my_backend = {
    .init   = mybackend_init,
    .write  = mybackend_write,
    .flush  = mybackend_flush,
    .deinit = mybackend_deinit,
};

}  // namespace

extern "C" const esp3d_log_backend_t *esp3d_log_get_backend(void) {
    return &my_backend;
}

#endif
```

3. **分配一个数值**（例如 `6`），并在 `cmake/sanity_check.cmake` 中为所需的 CMake 服务标志添加前提条件检查。

4. **在 `main/CMakeLists.txt` 中注册**，放在 `ESP3D_LOG_BACKEND` 条件块下，确保构建时只会添加一个后端子目录。

5. **编写文档**：在 `cmake/dev_tools.cmake` 中（列出各后端的注释里）以及在 [esp3d_log.md](esp3d_log.md) 中（§4 的后端表格）。

---

## 集成点

| 模块 | 关系 |
|---|---|
| [esp3d_log.md](esp3d_log.md) | 父系统：调用这些后端的宏、格式化流水线、互斥锁和钩子机制 |
| `components/esp3d_log/esp3d_log_backend.h` | 定义 `esp3d_log_backend_t`——所有后端实现的接口 |
| `components/esp3d_log/esp3d_log.c` | 在初始化时调用 `esp3d_log_get_backend()`；在每个日志事件上调用 `write()` 和 `flush()` |
| `main/modules/filesystem/esp3d_sd.h` | SD 后端（1）使用 `ESP3DSd::accessFS()` / `releaseFS()`——参见 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
| [socket_server.md](socket_server.md) | Telnet 后端（3）依赖 `esp3dSocketServer` |
| [websocket_server.md](websocket_server.md) | WebSocket 后端（4）依赖 `esp3dWsServerDataService` |
| `cmake/dev_tools.cmake` | 设置 `ESP3D_LOG_BACKEND`（默认：`0`）；注释中列举了所有有效值 |
| `cmake/sanity_check.cmake` | 为后端 1、3、4 和 5 强制执行服务前提条件 |
| `usb_cdc_device` 驱动 | USB CDC 后端（5）写入 CDC #1；参见 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) |
| `main/CMakeLists.txt` | 根据 `ESP3D_LOG_BACKEND` 添加恰好一个后端子目录 |
