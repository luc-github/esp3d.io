---
title: "ESP3D Activity Manager"
---

# ESP3D 活动管理器

## 概述

`esp3d_activity_manager` 模块为手持控制器固件提供了一套**集中的用户活动检测与通知系统**。它的主要职责是：

- **检测用户输入**（触摸、按键、编码器、电位器），覆盖每块开发板的 BSP 输入回调。
- **广播活动事件**，通过一个轻量级、零堆内存的广播器发送给所有感兴趣的订阅者。
- **按订阅者管理无操作超时**，触发休眠与唤醒回调，并配合相应的屏幕调暗渐变动画。
- **控制输入消费**：当屏幕从休眠中唤醒时，第一个触摸事件会被吞掉，以免误触发界面元素。

该模块是一个必需的 ESP-IDF 组件，由每块受支持开发板的 BSP `board_init()` 完成初始化，并在 UI 层通过 `ActivityMonitoring` 命名空间使用。

---

## 架构

该模块分为三层，每一层都有明确划分的职责：

```mermaid
graph TD
    subgraph "ESP-IDF Component (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>C 广播器</b><br/>4 个订阅者槽位的静态数组<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>C++ RAII 包装器</b><br/>超时状态机<br/>唤醒 / 睡眠回调<br/>淡出中断标志"]
    end

    subgraph "UI Layer (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>ActivityMonitoring 命名空间</b><br/>g_screenSubscriber<br/>LVGL 定时器（1 秒）<br/>setup()"]
    end

    subgraph "BSP Layer (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"activity_manager_init() 在启动时"| AM
    BSP -->|"activity_process_event() 在每个输入事件上"| AM
    AM -->|"向已注册的槽位广播"| AS
    AS -->|"enable() / disable() 注册/注销槽位"| AM
    AS -->|"由……拥有"| AMon
    AMon -->|"LVGL 定时器每 1 秒触发一次 handle()"| AS
    AMon -->|订阅 server_status 值| AM
```

### 组件文件

| 文件 | 语言 | 作用 |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | 公共 C API、类型、常量 |
| `components/esp3d_activity_manager/activity_manager.c` | C | 广播器实现 |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | RAII 封装声明 |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | RAII 封装实现 |
| `main/display/activity_monitoring.h` | C++ | `ActivityMonitoring` 公共 API |
| `main/display/activity_monitoring.cpp` | C++ | 屏幕订阅者 + LVGL 定时器 |

---

## C 层：`activity_manager`

### 类型与常量

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

内部订阅者表是 DRAM 中的一个**静态数组**——没有堆分配，没有碎片化风险：

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### 公共 API

| 函数 | 描述 |
|---|---|
| `activity_manager_init()` | 将订阅者表清零。由 BSP 的 `board_init()` 调用一次。 |
| `activity_manager_register(callback, user_data)` | 找到第一个空槽位并存储回调。返回槽位索引（ID）或 `ACTIVITY_SUBSCRIBER_ID_INVALID`。 |
| `activity_manager_unregister(id)` | 清空该槽位。误用时返回 `ESP_ERR_INVALID_ARG` 或 `ESP_ERR_NOT_FOUND`。 |
| `activity_process_event()` | 调用每一个非空回调。如果该事件应转发给 LVGL，则返回 **`true`**；如果某个关联 UI 的订阅者刚刚被唤醒、该事件必须被消费掉，则返回 **`false`**。 |
| `activity_manager_get_subscriber_count()` | 返回活动（非空）槽位的数量。 |
| `activity_process_system_event()` | 与 `activity_process_event()` 相同，用于**并非用户输入**的事件（连接状态变化）。在其广播期间，`activity_event_is_user_input()` 返回 `false`。 |
| `activity_event_is_user_input()` | 对于订阅者回调：当事件来自用户输入（触摸、按钮、编码器、开关、电位器）时为 `true`，在 `activity_process_system_event()` 内部为 `false`。此时若另一个任务在同一时刻广播用户事件，它会被当作系统事件（无危害）。 |

### 订阅者

| 订阅者 | 关联 UI | 作用 |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | 是 | 屏幕超时：休眠（淡出）与唤醒（恢复亮度）；唤醒时的触摸事件会被消费掉 |
| grblHAL MPG (`ESP3DGCodeHandlerService::_onActivityEvent`，在 `begin()` 中注册) | 否 | 仅处理用户输入：收回被归还的 MPG 令牌，或在其被按住时重新开始空闲释放延迟计时（参见 `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5）。从不消费该输入。 |

### 事件处理逻辑

```mermaid
flowchart TD
    A["activity_process_event() 被调用"] --> B["遍历所有订阅者槽位"]
    B --> C{"slot.callback\n!= NULL?"}
    C -- 否 --> B
    C -- 是 --> D["调用 callback(user_data, &is_ui_linked)"]
    D --> E{"返回 true\n（唤醒）？"}
    E -- 否 --> B
    E -- "是 + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "是 + is_ui_linked = false" --> G["记录非 UI 唤醒\n（不会阻塞输入）"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- 是 --> I["return false\n（事件已消费）"]
    H -- 否 --> J["return true\n（事件正常处理）"]
```

## C++ 层：`ActivitySubscriber`

`ActivitySubscriber` 是一个**仅可移动的 RAII 对象**，它封装了一个订阅者槽位，具备：

- 可配置的不活动**超时**（`uint64_t`，单位为毫秒，通过 FreeRTOS 的 tick 计时）。
- 一个**唤醒回调**（`std::function<void()>`），在订阅者休眠后首次检测到活动时调用。
- 一个**休眠回调**，在超时到期且期间没有活动时调用一次。
- 一个 **`linkedToUI`** 标志，用于控制唤醒时触发它的输入事件是否由 LVGL 消费。
- 一个**共享的 `_fading` 标志**（static、volatile），使休眠淡出循环可以被并发的唤醒干净地中断。

### 状态机

```mermaid
stateDiagram-v2
    [*] --> Disabled : 已构造
    Disabled --> Active : enable()\n注册槽\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() 检测到\nelapsed >= timeout\n触发 onSleep()
    Sleeping --> Active : 广播者调用 onNotify()\n触发 onWakeUp()\n返回 true（唤醒）
    Active --> Active : 调用 onNotify()\n返回 false（正常活动）\n更新 _lastActivityMs
    Active --> Disabled : disable() 或析构函数
    Sleeping --> Disabled : disable() 或析构函数
```

### 关键方法

| 方法 | 描述 |
|---|---|
| `enable()` | 向活动管理器注册；启动非活动计时器。幂等保护 —— 若已注册则返回 `false`。 |
| `disable()` | 注销该槽位。由析构函数自动调用。 |
| `handle()` | 由 LVGL 定时器每 1 秒调用一次。检查 `elapsed >= _timeoutMs`；若为真，则转入睡眠状态并触发 `_onSleep`。 |
| `onNotify(is_ui_linked*)` | 通过静态跳板函数调用的内部回调。更新 `_lastActivityMs`。在唤醒转换时返回 `true`，在普通活动时返回 `false`。将 `_linkedToUI` 的值写入 `*is_ui_linked`。 |
| `setTimeout(ms)` | 更新超时时间并重置活动计时器。在启用状态下调用是安全的。 |
| `getElapsedTime()` | 返回自上次检测到活动以来经过的毫秒数。 |
| `isActive()` | 当订阅者处于唤醒状态且超时未到时返回 `true`。 |
| `isFading()` / `setFading()` / `interruptFade()` | 用于在睡眠与唤醒回调之间协调背光淡入淡出动画的静态辅助方法。 |

### `linkedToUI` 标志

该标志用于区分两类订阅者：

| `linkedToUI` | 唤醒时的行为 |
|---|---|
| `true`（例如屏幕背光） | `activity_process_event()` 返回 `false` → BSP **抑制输入**，因此第一次触摸不会触发 UI 操作。 |
| `false`（例如 MPG 编码器） | `activity_process_event()` 返回 `true` → BSP **正常处理输入** —— 物理控制始终立即响应，即使在唤醒屏幕时也是如此。 |

---

## UI 层：`ActivityMonitoring` 命名空间

该命名空间定义于 `main/display/activity_monitoring.h/.cpp`，负责具体的屏幕订阅者，并将其与 LVGL 事件循环关联。

### 全局屏幕订阅者

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

**休眠回调**在 `vTaskDelay` 循环中执行阻塞式的淡出。每次迭代它都会检查 `ActivitySubscriber::isFading()` —— 如果并发的唤醒操作通过 `interruptFade()` 清除了该标志，循环就会提前退出，并把背光保持在当前亮度。**唤醒回调**随后将其恢复为 NVS 中保存的亮度（`esp3d_brightness_level`）。

### 初始化顺序

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: 订阅者表已清零

    UI->>UI: initialize() [仅首次调用]
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: LVGL 定时器每秒触发 handle()

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id（例如槽位 0）
```

`ActivityMonitoring::setup()` 是**幂等的**：可以从多个屏幕安全地调用。内部的 `system_initialized` 标志确保 `initialize()` 只运行一次。之后的调用只会在订阅者尚未注册时调用 `enable()`。

调用位置：`main/display/cnc/screens/main_screen.cpp`（`create()` 函数）。

### 服务器状态作为活动来源

除直接的硬件输入之外，`server_status` 可观察值的任何变化（见 [values](values.md)）都会触发一个活动事件：

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

这可以防止屏幕在 CNC 连接状态变化（正在连接、已连接、正在断开）期间变暗。这是一个**系统**事件，而不是用户输入：MPG 订阅者会忽略它（归还 MPG 令牌会改变状态；如果把它当作用户输入，它会立刻再次获取令牌）。

### 超时配置

超时值在初始化时从 NVS 读取：

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

可以在运行时通过屏幕超时设置界面（`main/display/screens/screen_timeout_screen.cpp`）进行更新：

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

当订阅者处于启用状态时调用 `setTimeout()` 会重置不活动计时器，并将 `_isActive` 标记为 `true`，从而防止立即触发虚假的休眠。

---

## 数据流：输入事件到屏幕唤醒

```mermaid
sequenceDiagram
    participant HW as 硬件（触摸 / 按键 / 编码器）
    participant BSP as BSP 输入回调
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as LVGL 引擎

    HW->>BSP: 检测到原始输入
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now（FreeRTOS 节拍）

    alt 屏幕处于休眠状态（_isActive == false）
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - 恢复亮度
        Sub-->>AM: return true（唤醒），*is_ui_linked = true
        AM-->>BSP: return false（事件已消费）
        BSP->>LVGL: 抑制输入（state = RELEASED）
    else 屏幕已处于活动状态（_isActive == true）
        Sub-->>AM: return false（正常活动），*is_ui_linked = true
        AM-->>BSP: return true（正常处理）
        BSP->>LVGL: 转发输入坐标
    end
```

---

## 数据流：不活动超时 → 屏幕休眠

```mermaid
sequenceDiagram
    participant Timer as LVGL 定时器（1 秒）
    participant Sub as g_screenSubscriber
    participant BL as 背光驱动

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep() - 开始淡出
        Sub->>BL: setFading(true)
        loop 每 50 ms，亮度步进 -10
            Sub->>BL: backlight_set(brightness--)
            alt 淡出过程中的唤醒事件
                Note over Sub,BL: interruptFade() 清除 _fading 标志
                Sub->>Sub: 提前退出循环
            end
        end
        Sub->>BL: 若未被中断则执行 backlight_set(0)
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: 屏幕保持活动状态，无需任何操作
    end
```

---

## BSP 集成模式

每个受支持开发板的 `board_init()` 都遵循相同的模式：

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

`touch_consumed_for_wakeup` 局部标志确保在唤醒时抑制**整个按下-拖动-释放序列**，而不仅仅是初始的触摸按下。

---

## 内存与约束

| 属性 | 值 |
|---|---|
| 最大订阅者数 | 4（编译时 `ACTIVITY_MANAGER_MAX_SUBSCRIBERS`） |
| DRAM 占用 | `4 × sizeof(subscriber_entry_t)` ≈ 32 字节 |
| 堆分配 | **无** — 仅静态数组 |
| FreeRTOS 依赖 | `xTaskGetTickCount()` 用于通过 `pdTICKS_TO_MS()` 获取毫秒时间戳 |
| 线程安全 | 所有调用都源自 LVGL 任务（核心 1）。对于当前的订阅者集合，无需跨核心同步。 |
| `_fading` 标志 | `volatile bool` — 在休眠淡出与唤醒回调之间任何潜在的任务边界上都可见。 |

> ⚠️ **LVGL 线程规则**：`ActivitySubscriber::handle()` 和所有 `ActivityMonitoring` 调用都在核心 1（LVGL 任务）上运行。从核心 0 的任务调用 `activity_process_event()` 将需要在订阅者表周围加上互斥锁。

---

## 依赖项

```mermaid
graph LR
    AM["esp3d_activity_manager\n（组件）"] --> LOG["esp3d_log\n（组件）"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nserver_status 订阅"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["disp_backlight BSP 驱动\nbacklight_set()"]
    BSP["BSP board_init.c\n（所有开发板）"] --> AM
```

- **[esp3d_log](esp3d_log.md)**：各处使用的 `esp3d_log()` / `esp3d_log_e()` 宏。
- **[values](values.md)**：可观察值系统；`server_status` 订阅在连接事件发生时保持屏幕处于唤醒状态。
- **ESP3DSettings**：基于 NVS 的设置；`esp3d_screen_timeout` 和 `esp3d_brightness_level` 分别在初始化和每次唤醒时读取。
- **[bsp_board_initialization](bsp_board_initialization.md)**：每块开发板的 `board_init()` 都会将 `activity_manager_init()` 作为第一步调用，并通过 `activity_process_event()` 来约束后续所有输入回调。
- **BSP 屏幕背光驱动**：`disp_backlight.h` / `backlight_set()` —— 硬件亮度控制，受 `ESP3D_BRIGHTNESS_CONTROL_FEATURE` 编译标志保护。
- **LVGL**：`lv_timer_create()` 驱动周期为 1 秒的 `handle()` 调用。

---

## 构建配置

该组件在每块开发板的 BSP `CMakeLists.txt` 中被声明为依赖项：

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

该组件本身仅需要 `esp3d_log`：

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

`ESP3D_BRIGHTNESS_CONTROL_FEATURE` 这一 CMake 选项控制着 `activity_monitoring.cpp` 中所有的背光渐变逻辑。禁用时，LVGL 定时器仍会被创建（为便于扩展），但不会实例化 `g_screenSubscriber`，也不会进行任何背光调用。

---

## 添加新的订阅者

要添加第二个订阅者（例如 MPG 唤醒指示器）：

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

订阅者表最多支持 `ACTIVITY_MANAGER_MAX_SUBSCRIBERS`（默认 4）个并发槽位。如果需要更多订阅者，可以增大该常量——每增加一个槽位会多占用 8 字节 DRAM。

---

## 相关文档

- [bsp_board_initialization](bsp_board_initialization.md) —— 每块开发板的 `board_init()` 都会集成该模块。
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) —— BSP 输入回调模式，其中 `activity_process_event()` 受其门控。
- [bsp_board_initialization_display](bsp_board_initialization_display.md) —— 显示与背光初始化，由睡眠/唤醒回调控制。
- [values](values.md) —— 可观测值系统；`server_status` 会触发活动事件。
- [esp3d_log](esp3d_log.md) —— 本模块各处使用的日志宏。
