---
title: "活动监测"
---

# 活动监测

## 简介

`activity_monitoring`（`main/display/activity_monitoring.cpp/.h`）是显示层模块，为手持控制器显示屏实现屏幕无操作超时以及唤醒/休眠行为。它将平台级的 [`esp3d_activity_manager`](esp3d_activity_manager.md) 组件与 UI 系统的其余部分衔接起来：从 NVS 设置中读取已配置的超时时间，接入背光渐暗动画，作为活动源订阅连接状态变化，并通过 LVGL 定时器驱动周期性的超时检查。

当 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 启用时，模块会在可配置的无操作时长之后逐渐将屏幕调暗至全黑，并在下一次用户触摸或系统事件时恢复至全亮度。当该功能被禁用时，模块仍会初始化其 LVGL 定时器（空实现），因此调用方无需针对该编译标志做额外保护判断。

整个模块运行在 **Core 1**（LVGL 任务）上。不进行任何跨核调用。

---

## 在 UI 层中的位置

```mermaid
graph TD
    subgraph "UI 层 - main/display/"
        ACT["activity_monitoring\n（本模块）"]
        UI["ui_core\nUIManager / LVGL 任务"]
        SCR["common_screens\n启动画面 → setup() 调用方"]
        CNC["cnc_shared\n主界面 → setup() 调用方"]
    end

    subgraph "平台组件"
        MGR["esp3d_activity_manager\nC 广播器 + ActivitySubscriber"]
    end

    subgraph "平台服务"
        SETS["ESP3DSettings\n（NVS）"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|lv_timer_create（1000 毫秒）| UI
    ACT -->|readUint32 / readByte| SETS
    ACT -->|订阅 server_status| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"BSP 触摸/按键回调\nactivity_process_event()"| BSP["BSP board_init\n（所有开发板）"]
```

有关 `esp3d_activity_manager` 的完整架构（广播器、`ActivitySubscriber` 状态机、BSP 集成模式），请参阅 [esp3d_activity_manager.md](esp3d_activity_manager.md)。

---

## 模块架构

该模块有两个具体构件：一个**全局订阅者对象**和一个**私有 LVGL 定时器**，它们由唯一的公共函数 `setup()` 连接起来。

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["LVGL 定时器\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n（仅调用一次）"]
        SRV["onServerStatusActivity()\nserver_status 监视器"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — 全局屏幕订阅者

在静态初始化阶段构造，早于 `setup()` 被调用。其超时值初始为 `0`（禁用），并在 `initialize()` 内部配置为 NVS 中的值。

**唤醒 lambda**（当 `activity_process_event()` 唤醒处于休眠状态的订阅者时触发）：

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**休眠 lambda**（当 `handle()` 检测到经过时间 ≥ 超时时触发）：

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **LVGL 说明：** `vTaskDelay()` 在休眠 lambda 内部调用，而该 lambda 在 LVGL 定时器回调中执行。该延迟是有上限的（完整淡出最多约 1.25 秒），并且可以通过 `interruptFade()` 立即中断。不要在此回调中添加更重的操作。

---

## 初始化流程

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- 否 --> C["读取 esp3d_screen_timeout\n(NVS，uint32_t 秒 → 毫秒)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- 是 --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- 否 --> Z["return"]
    H -- 是 --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- 是 --> Z
    I -- 否 --> J["g_screenSubscriber.enable()\n向 activity_manager 注册槽位\n_isActive = true"]
    J --> Z
```

`setup()` 是**幂等的**——从多个屏幕调用它是安全的：

| 调用 | 效果 |
|---|---|
| 首次调用（例如启动画面） | 执行完整初始化：读取 NVS、启动 LVGL 定时器、订阅 `server_status`、启用订阅者 |
| 后续调用（例如主屏幕） | 如果订阅者已启用则不做任何操作；如果它被显式禁用则重新启用 |

---

## 数据流

### 周期性超时检查（LVGL 定时器 → 休眠）

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务（核心 1）
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as 背光驱动

    loop 每 1000 毫秒
        LVGL->>TCB: 触发定时器
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout 且 _isActive
            GS->>GS: _isActive = false
            GS->>BL: 休眠 lambda → 淡出至 0（50 毫秒步进）
        else
            GS->>GS: 空操作 —— 仍在超时窗口内
        end
    end
```

### 连接状态事件 → 唤醒屏幕

```mermaid
sequenceDiagram
    participant NET as 网络/传输
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt 屏幕处于休眠状态
        GS->>GS: _isActive = true
        GS->>BL: 唤醒 lambda → 恢复亮度
    end
```

这可以确保只要建立或断开 CNC 连接，屏幕就会唤醒，即使没有任何物理用户输入也是如此。

### 硬件输入 → 唤醒 / 透传

此路径由 BSP 层负责，而不属于本模块。完整流程请参见 [esp3d_activity_manager.md](esp3d_activity_manager.md) 中的 *BSP Integration Pattern* 和 *Data Flow: Input Event to Screen Wake-Up*，其中包括 `activity_process_event()` 如何返回 `false` 以抑制唤醒时的第一次触摸。

---

## 亮度渐变动画

```mermaid
flowchart LR
    A["_onSleep() 被调用\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\n并且 _fading？"}
    D -- 是 --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- 否 --> F{"_fading 仍为 true？"}
    F -- 是 --> G["backlight_set(0)\n_fading = false\n（已完成）"]
    F -- 否 --> H["被唤醒中断\n不再继续写入"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

唤醒 lambda 中的 `interruptFade()` 调用会以原子方式清除 `_fading`，使渐变循环在下一次迭代时退出，而不会写入 `backlight_set(0)`。随后唤醒 lambda 会立即写入目标亮度。

---

## 运行时配置

### 初始化时读取的设置

| 设置索引 | 类型 | 用途 |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t`（秒） | 无操作阈值；`0` 表示禁用超时 |
| `esp3d_brightness_level` | `uint8_t` | 唤醒时恢复的亮度；渐变的起始点 |

两者都通过 `esp3dXsettings` 读取。关于 `ESP3DSettings` NVS API，请参见 [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md)。

### 运行时更新超时

屏幕超时设置界面（`screen_timeout_screen.cpp`）会在运行时更新超时时间，无需重启系统：

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` 会重置空闲计时器并标记 `_isActive = true`，从而避免在超时此前已到期时出现意外的立即休眠。

---

## 构建配置

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| 符号 | 关闭时 |
|---|---|
| `g_screenSubscriber` | 未编译 |
| 唤醒/休眠 lambda | 未编译 |
| `onServerStatusActivity` | 未编译 |
| LVGL 定时器 | 已创建，回调体为空操作 |
| `setup()` | 可安全调用；记录 `system_initialized`，创建定时器 |

调用方无需在 `ActivityMonitoring::setup()` 周围添加编译期保护。

---

## 公共 API

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| 属性 | 说明 |
|---|---|
| 线程 | 必须从 LVGL 任务（核心 1）调用 |
| 幂等 | 是——可从任意屏幕、以任意次数安全调用 |
| 首次调用副作用 | 读取 NVS，启动 LVGL 定时器，订阅 `server_status`，启用订阅者 |
| 后续调用副作用 | 若订阅者处于禁用状态则启用；已启用时为空操作 |
| 需要功能保护 | 否——无论 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 如何，始终安全 |

### `ActivityMonitoring::g_screenSubscriber`（受功能开关控制）

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

为以下两种使用场景提供接口：
1. **运行时超时更新** —— 在设置屏幕中调用 `g_screenSubscriber.setTimeout(ms)`。
2. **状态查询** —— 在诊断屏幕中调用 `g_screenSubscriber.isActive()`、`g_screenSubscriber.getElapsedTime()`。

对于标准的"用户执行了某个操作"通知路径，请从活动管理器调用 `activity_process_event()`（BSP 回调已经这样做了）。

---

## 关键设计决策

| 决策 | 理由 |
|---|---|
| 使用 LVGL 定时器（而非 FreeRTOS 任务） | 超时检查只是每秒一次的轻量检查。把它放在 LVGL 定时器中执行，可以避免专门的独立任务、栈分配以及各种同步开销。 |
| `_fading` 使用 `static volatile bool` | 休眠 lambda 在核心 1 上的 LVGL 定时器回调中运行。唤醒路径同样在核心 1 上运行（通过 LVGL 输入回调调用 `activity_process_event()`）。一个 `volatile` 标志就足够了；由于两条路径共享同一个核心，因此不需要互斥锁。 |
| 屏幕订阅者使用 `linkedToUI = true` | 第一次触摸必须唤醒屏幕，而不是触发某个 UI 元素。这一点由 `activity_process_event()` 向 BSP 输入回调返回 `false` 来保证，随后 BSP 上报 `LV_INDEV_STATE_RELEASED`，而不是把坐标传递给 LVGL。 |
| 订阅 `server_status` | 连接事件是有意义的界面状态切换。在连接/断开过程中，无论是否有物理操作，屏幕都应保持唤醒。 |
| 幂等的 `setup()` | 屏幕会被创建和销毁。`setup()` 的调用方（例如主屏幕）并不知道启动屏幕是否已经执行过初始化。一个幂等的入口点消除了协调的需要。 |

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | 完整的 ActivitySubscriber 状态机、C 语言广播器 API、BSP 集成模式、输入消费时序 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 屏幕生命周期；`setup()` 在启动屏幕和主屏幕 `create()` 函数中的调用位置 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 安全的 LVGL 定时器模式；适用于活动定时器的对象生命周期规则 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 唤醒/休眠 lambda 所使用的 `disp_backlight` API（`backlight_set`、`backlight_config_t`） |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `ESP3DSettings` 的 NVS 读取与 `ESP3DValues` 订阅 API |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | `activity_process_event()` 的返回值如何在 BSP 输入管线中抑制唤醒触摸 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 解释静态订阅者表设计的堆内存预算背景 |
