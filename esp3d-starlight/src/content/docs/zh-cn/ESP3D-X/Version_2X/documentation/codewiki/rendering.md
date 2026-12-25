---
title: "渲染模块 — 开发者文档"
---

# 渲染模块 — 开发者文档

> **范围：** `main/modules/rendering/` — 内部消息总线接收端，负责将命令分发给 CNC GCode 处理器
> **最后更新：** 2026-09-03

---

## 概述

渲染模块是一个内部的**传输客户端**，它把固件消息总线与当前生效的 CNC GCode 处理器连接起来。它遵循与所有线路传输方式（串口、BT、socket、WebSocket）相同的 `ESP3DClient` 约定，但它并不把数据转发给外部设备，而是在本地把命令投递给 `esp3dGcodeHandler`。

它是那些必须在手持控制器本身上执行的命令的最终投递点 —— 由 GCode 响应触发的界面刷新、状态轮询结果，以及类似的本地分发操作。

---

## 架构位置

```
ESP3DCommands / other clients
         │
         │  renderingClient.process(ESP3DMessage*)
         ▼
 ESP3DRenderingClient  ←── RX queue  (pthread_mutex protected)
         │
         │  FreeRTOS task  esp3d_rendering_rx_task  (10 ms poll)
         ▼
    esp3dGcodeHandler.processCommand(char*)
         │
         ▼
 Active CNC target  (FluidNC / grbl / grblHAL)
```

渲染客户端位于**通信传输层**，与其他 `ESP3DClient` 实现并列。与它们不同，它没有物理或网络端点 —— 它是一个纯粹的进程内接收端。

---

## 文件布局

```
main/modules/rendering/
├── esp3d_rendering_client.h    — class declaration, global extern
└── esp3d_rendering_client.cpp  — implementation, FreeRTOS task entry
```

---

## 核心组件

### 类 `ESP3DRenderingClient`

**文件：** `main/modules/rendering/esp3d_rendering_client.h`

继承自 `ESP3DClient`（参见 [esp3d_core.md](esp3d_core.md)、`main/core/includes/esp3d_client.h`），后者提供了 RX/TX 消息队列原语和互斥量注册功能。

```cpp
class ESP3DRenderingClient : public ESP3DClient {
 public:
  bool    begin();
  void    handle();
  void    end();
  void    process(ESP3DMessage* msg);
  void    flush();       // deprecated — no-op
  bool    started();
 private:
  TaskHandle_t      _xHandle;
  bool              _started;
  SemaphoreHandle_t _xGuiSemaphore;
  pthread_mutex_t   _rx_mutex;
};

extern ESP3DRenderingClient renderingClient;
```

`.cpp` 文件中定义了一个全局实例 `renderingClient`。固件的其余部分通过调用 `renderingClient.process(msg)` 把命令路由给它。

---

### 任务 `esp3d_rendering_rx_task`

**文件：** `main/modules/rendering/esp3d_rendering_client.cpp`

由 `begin()` 创建的 FreeRTOS 任务入口点。它以固定的 10 ms 间隔永久运行，每个周期调用 `renderingClient.handle()`。

```c
static void esp3d_rendering_rx_task(void *pvParameter) {
    while (1) {
        esp3d_hal::wait(10);
        renderingClient.handle();
    }
    vTaskDelete(NULL);  // never reached
}
```

任务参数来自 `tasks_def.h`：

| 常量 | 作用 |
|---|---|
| `ESP3D_RENDERING_RX_TASK_SIZE` | 栈大小（字节） |
| `ESP3D_RENDERING_TASK_PRIORITY` | FreeRTOS 优先级 |
| `ESP3D_RENDERING_TASK_CORE` | CPU 核心亲和性（0 或 1） |

> **LVGL 约束：** LVGL 只在核心 1 上运行。请确认 `ESP3D_RENDERING_TASK_CORE` 没有把该任务固定在核心 1 上，除非已与 LVGL 任务调度器明确协调过。参见 [screen_base_infrastructure.md](screen_base_infrastructure.md)。

---

## 生命周期

### `begin()`

1. 调用 `end()` —— 即使是重复进入也能保证干净的状态。
2. 调用 `setRxMaxSize(4096)` —— 把每条 RX 消息上限设为 4 096 字节。
3. 初始化 `_rx_mutex`（POSIX `pthread_mutex_t`），并通过 `setRxMutex()` 向基类注册。
4. 创建 `_xGuiSemaphore`（FreeRTOS 互斥信号量）—— 用于串行化 `handle()` 中的命令分发。
5. 设置 `_started = true`。
6. 通过 `esp3d_task_create_pinned()` 派生 `esp3d_rendering_rx_task`。
7. 调用 `flush()`（空操作）。

成功时返回 `true`。如果互斥量或任务创建失败，则返回 `false` 并设置 `_started = false`。

### `end()`

1. 如果已启动：调用 `flush()`（空操作），清除 `_started`，用 `clearRxQueue()` 排空 RX 队列，等待 1 000 ms 让进行中的操作完成，然后销毁 `_rx_mutex`。
2. 如果句柄已设置，则通过 `vTaskDelete()` 删除 FreeRTOS 任务句柄。

### `flush()`

已弃用。目前是空操作。保留它是为了满足其他传输方式所使用的 `ESP3DClient` 接口约定。

---

## 消息流

### `process(ESP3DMessage* msg)` —— 入站投递

由 `ESP3DCommands` 或任何其他客户端调用，把命令投递给渲染客户端。

1. **正常路径：** `addRxData(msg)` 把消息入队。完成。
2. **队列满恢复：** 如果 `addRxData` 失败、`_started` 为 true 且队列非空，该方法会出队并立即分发旧消息（`esp3dGcodeHandler.processCommand()` + `deleteMsg()`），直到腾出足够的字节，然后重试 `addRxData`。
3. **失败：** 如果恢复失败或客户端未启动，消息会被 `deleteMsg()` 删除，并通过 `esp3d_log_e` 记录错误。

这种恢复策略优先保证新消息的投递，而不是维持背压，这符合手持控制器的实时命令模型。

### `handle()` —— 分发（由任务调用，每 10 ms 一次）

1. 如果 `_started` 为 false 或 RX 队列为空，则立即返回。
2. 获取 `_xGuiSemaphore`（阻塞式，`portMAX_DELAY`）。
3. 用 `popRx()` 从队列中弹出一条消息。
4. 调用 `esp3dGcodeHandler.processCommand((char*)msg->data)`。
5. 用 `deleteMsg(msg)` 释放该消息。
6. 归还 `_xGuiSemaphore`。

**每个周期只处理一条消息**是有意为之。它限定了每个周期的 CPU 预算，防止命令处理饿死其他任务。除非重新评估任务优先级预算，否则不要在每次 `handle()` 调用中批量处理多条消息。

---

## 线程安全

使用了两个独立的上锁原语，分别作用于不同范围：

| 原语 | 保护对象 | 说明 |
|---|---|---|
| `pthread_mutex_t _rx_mutex` | RX 队列的入队 / 出队 | 通过 `setRxMutex()` 向 `ESP3DClient` 基类注册 |
| `SemaphoreHandle_t _xGuiSemaphore` | `handle()` 中的 `esp3dGcodeHandler.processCommand()` 调用 | 防止重入分发 |

信号量始终是在消息从（受互斥量保护的）队列中弹出*之后*才获取，因此这两个原语不会死锁 —— RX 互斥量在获取信号量之前就已释放。

---

## 依赖

| 依赖 | 符号 | 定义位置 |
|---|---|---|
| `ESP3DClient`（基类） | `addRxData`、`popRx`、`getRxMsgsCount`、`setRxMaxSize`、`setRxMutex`、`clearRxQueue`、`deleteMsg` | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_client.h` |
| `esp3dGcodeHandler` | `processCommand(char*)` | [cnc_fluidnc.md](cnc_fluidnc.md) / [cnc_grbl.md](cnc_grbl.md) / [cnc_grblhal.md](cnc_grblhal.md) — `main/target/cnc/*/esp3d_gcode_handler_service.h` |
| `esp3d_hal::wait()` | 10 ms 任务延时 | [esp3d_core.md](esp3d_core.md) — `main/core/includes/esp3d_hal.h` |
| `esp3d_task_create_pinned` | 核心绑定任务创建辅助函数 | `esp3d_task_create.h` |
| `ESP3DCommands` | 把消息路由到本客户端 | [esp3d_commands.md](esp3d_commands.md) — `main/core/includes/esp3d_commands.h` |
| `esp3d_log` / `esp3d_log_e` / `esp3d_log_w` | 结构化日志宏 | [esp3d_log.md](esp3d_log.md) — `components/esp3d_log/` |
| FreeRTOS | `TaskHandle_t`、`xSemaphoreCreateMutex`、`xSemaphoreTake`、`xSemaphoreGive`、`vTaskDelete` | ESP-IDF |
| `pthread_mutex_t` | 用于 RX 队列的 POSIX 互斥量 | ESP-IDF POSIX 层 |

---

## 与其他传输方式的关系

所有传输方式都实现 `ESP3DClient`。渲染客户端是唯一没有外部端点的：

| 传输方式 | 外部端点 | 文档 |
|---|---|---|
| `ESP3DSerialClient` | UART | [serial_client.md](serial_client.md) |
| `ESP3DBTSerialClient` | 蓝牙 SPP | [bluetooth_serial.md](bluetooth_serial.md) |
| `ESP3DBTBleClient` | 蓝牙 BLE GATT | [bluetooth_ble.md](bluetooth_ble.md) |
| `ESP3DUsbSerialClient` | USB OTG 串口 | [usb_serial.md](usb_serial.md) |
| `ESP3DSocketClient` | WiFi TCP | [socket_server.md](socket_server.md) |
| `ESP3DSocketServer` | WiFi TCP（服务端） | [socket_server.md](socket_server.md) |
| `ESP3DWebsocketClient` | WebSocket | [websocket_client.md](websocket_client.md) |
| **`ESP3DRenderingClient`** | **本地 GCode 处理器（进程内）** | **本文件** |

关于哪些传输方式可以共存的构建期排除规则，在 `cmake/sanity_check.cmake` 中强制执行，并在主项目文档 `docs/features/feature_resource_matrix.md` 中说明。

---

## 约束

- **本模块内不得调用 LVGL。** 渲染客户端把命令路由给 GCode 处理器，而不是 UI 层。任何由此产生的 LVGL 交互都必须在正确的核心上、在 GCode 处理器内部进行。
- **`handle()` 中除信号量等待外不得有阻塞操作。** 繁重的处理应放在 GCode 处理器任务中，而不是这里。
- **内存：** `ESP3DMessage` 对象在堆上分配。负载需保持在 4 096 字节的 RX 限制之内。在资源受限的构建（蓝牙模式，可用堆约 10 KB）中，分配压力最大。参见主项目文档 `docs/guides/esp32_memory_constraints.md`。
- **每个周期只处理一条消息**是设计上用于限制负载的做法。除非重新评估所有活动传输方式的任务时序，否则不要更改这一点。
