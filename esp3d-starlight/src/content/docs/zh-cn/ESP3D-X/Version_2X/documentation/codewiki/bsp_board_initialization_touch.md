---
title: "BSP 板级初始化 — 触摸子系统"
---

# BSP 板级初始化 — 触摸子系统

`bsp_board_initialization_touch` 模块为每一款配备电容触摸屏的板卡提供触摸控制器初始化以及 LVGL 输入设备集成层。它位于板级 BSP 内部，作为 `board_init()` 的一部分被调用，通过一个共享状态机把硬件触摸 IC 接入 LVGL 的指针输入设备模型，该状态机同时负责处理活动管理器（activity-manager）的唤醒事件。

---

## 目录

1. [概述](#概述)
2. [模块在 BSP 层级中的位置](#模块在-bsp-层级中的位置)
3. [支持的板卡与触摸控制器](#支持的开发板与触摸控制器)
4. [架构](#架构)
5. [组件说明](#组件说明)
   - [init_touch_controller](#init_touch_controller)
   - [touch_read_cb](#touch_read_cb)
6. [唤醒状态机](#唤醒状态机)
7. [数据流](#数据流)
8. [各板卡差异](#开发板特定差异)
9. [LVGL 集成](#lvgl-集成)
10. [初始化时序](#初始化流程)
11. [依赖](#依赖)
12. [关键约束](#关键约束)

---

## 概述

本模块支持的每款板卡都使用通过 I2C 连接的电容触摸 IC。该模块负责两项任务：

- **硬件初始化**（`init_touch_controller`）：启动 I2C 总线并配置触摸 IC 驱动，使其开始输出原始触摸坐标。
- **LVGL 桥接**（`touch_read_cb`）：充当 LVGL 输入设备的读取回调，把原始触摸数据转换为 LVGL 指针事件，同时执行活动管理器的唤醒协议。

该模块受编译期标志 `ESP3D_TOUCH_FEATURE` 保护；在未启用该标志的板卡上，这些函数会被完全编译掉。

---

## 模块在 BSP 层级中的位置

```mermaid
graph TD
    board_init["board_init()"]
    init_touch["init_touch_controller()"]
    init_lvgl["init_lvgl() - [bsp_board_initialization_lvgl]"]
    touch_cb["touch_read_cb() - 注册为 lv_indev"]
    display_cb["lvgl_flush_cb() - [bsp_board_initialization_display]"]
    activity["activity_manager - [核心平台]"]
    touch_drv["触摸 IC 驱动 - [bsp_touch_controllers]"]
    i2c_bus["bus_i2c - [bsp_bus_drivers]"]

    board_init --> init_touch
    board_init --> init_lvgl
    init_touch --> i2c_bus
    init_touch --> touch_drv
    init_lvgl --> touch_cb
    init_lvgl --> display_cb
    touch_cb --> touch_drv
    touch_cb --> activity
```

`bsp_board_initialization_touch` 是 [`bsp_board_initialization`](bsp_board_initialization.md) 的子模块。它的同级子模块有：

| 同级模块 | 职责 |
|---|---|
| [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) | LVGL 库初始化、tick 定时器、绘制缓冲区 |
| [`bsp_board_initialization_display`](bsp_board_initialization_display.md) | `lvgl_flush_cb`、VSYNC/i80 刷新就绪回调 |
| [`bsp_board_initialization_inputs`](bsp_board_initialization_inputs.md) | 按键、编码器、开关、电位器（仅 pibot） |

---

## 支持的开发板与触摸控制器

| 开发板 | 源文件 | 触摸 IC | I2C 总线配置 | 坐标缩放 |
|---|---|---|---|---|
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/components/bsp/board_init.c` | **GT911** | 专用端口 | **是** — GT911 原生分辨率 → 显示像素 |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c` | **GT911** | 专用端口 | 否 |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/components/bsp/board_init.c` | **FT5x06** | 与 TCA9554 IO 扩展器共用 | 否 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c` | **FT5x06** | 专用端口 | 否 |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | **FT6336U** | 专用端口 | 否 |

GT911、FT5x06 和 FT6336U 的驱动细节记录在 [`bsp_touch_controllers`](bsp_touch_controllers.md) 中。

---

## 架构

```mermaid
graph LR
    subgraph Hardware
        IC_GT911["GT911\n(I2C)"]
        IC_FT5X06["FT5x06\n(I2C)"]
        IC_FT6336U["FT6336U\n(I2C)"]
    end

    subgraph bsp_touch_controllers
        drv_gt911["touch_gt911_read()\ntouch_gt911_configure()"]
        drv_ft5x06["touch_ft5x06_read()\ntouch_ft5x06_configure()"]
        drv_ft6336u["touch_ft6336u_read()\ntouch_ft6336u_configure()"]
    end

    subgraph bsp_board_initialization_touch
        init_touch["init_touch_controller()"]
        read_cb["touch_read_cb()"]
        state["静态状态\nlast_pressed_state\ntouch_consumed_for_wakeup"]
    end

    subgraph activity_manager
        activity["activity_process_event()"]
    end

    subgraph LVGL
        indev["lv_indev_t POINTER\nlv_indev_data_t"]
    end

    IC_GT911 -->|I2C| drv_gt911
    IC_FT5X06 -->|I2C| drv_ft5x06
    IC_FT6336U -->|I2C| drv_ft6336u

    drv_gt911 --> init_touch
    drv_ft5x06 --> init_touch
    drv_ft6336u --> init_touch

    drv_gt911 --> read_cb
    drv_ft5x06 --> read_cb
    drv_ft6336u --> read_cb

    read_cb <--> state
    read_cb --> activity
    read_cb --> indev
```

---

## 组件说明

### `init_touch_controller`

```c
static esp_err_t init_touch_controller(void);
```

**用途：** 初始化 I2C 总线并配置开发板专用的触摸 IC。

**行为（除 hmi43v3 之外的所有开发板）：**

```mermaid
flowchart TD
    A([init_touch_controller 被调用]) --> B["bus_i2c_init\n(port, SDA, SCL, freq)"]
    B --> C{I2C 正常？}
    C -- 否 --> D[esp3d_log_e\nreturn ESP_FAIL]
    C -- 是 --> E["touch_xxx_configure\n(default_config)"]
    E --> F{配置正常？}
    F -- 否 --> G[esp3d_log_e\nreturn ESP_FAIL]
    F -- 是 --> H([return ESP_OK])
```

**特殊情况 —— `esp32s3_hmi43v3`：**

在该开发板上，I2C 总线由 TCA9554 IO 扩展器（背光使能、触摸复位）与 FT5x06 共享。因此总线在 `init_io_expander()` 中完成初始化，而该函数在 `board_init()` 中先于 `init_touch_controller()` 执行。因此，hmi43v3 上的 `init_touch_controller()` **仅**调用 `touch_ft5x06_configure()`——不会调用 `bus_i2c_init()`。

```mermaid
sequenceDiagram
    participant board_init
    participant init_io_expander
    participant bus_i2c
    participant io_tca9554
    participant init_touch_controller
    participant touch_ft5x06

    board_init->>init_io_expander: call
    init_io_expander->>bus_i2c: bus_i2c_init(shared port)
    init_io_expander->>io_tca9554: io_tca9554_configure()
    board_init->>init_touch_controller: call
    Note over init_touch_controller: I2C 已启动 - 跳过 bus_i2c_init
    init_touch_controller->>touch_ft5x06: touch_ft5x06_configure()
```

**各开发板的 I2C 配置：**

| 开发板 | 端口常量 | SDA | SCL | 频率 |
|---|---|---|---|---|
| esp32s3_8048s070c | `I2C_PORT_IDX` | `I2C_SDA_PIN` | `I2C_SCL_PIN` | `I2C_FREQ_HZ` |
| esp32s3_bzm_tft35_gt911 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_hmi43v3 | `TOUCH_I2C_PORT_IDX` *（通过 io_expander）* | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| esp32s3_zx3d50ce02s_usrc_4832 | `TOUCH_I2C_PORT_IDX` | `TOUCH_I2C_SDA_PIN` | `TOUCH_I2C_SCL_PIN` | `TOUCH_I2C_FREQ_HZ` |
| pibot_pendant_v1_0 | 来自 `touch_ft6336u_default_config.i2c_port` | `TOUCH_SDA_PIN` | `TOUCH_SCL_PIN` | 来自配置结构体 |

所有引脚和端口常量都按开发板分别定义在 `board_config.h` 中（不属于本模块）。

---

### `touch_read_cb`

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**用途：** LVGL 输入设备读取回调，用于触摸指针。由 LVGL 的输入任务每 **10 ms** 调用一次（周期通过 `lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10)` 显式设置）。

**职责：**
1. 从开发板专用驱动读取原始触摸数据。
2. 如有需要则进行坐标缩放（仅 esp32s3_8048s070c）。
3. 运行活动管理器唤醒状态机。
4. 为 LVGL 填充 `data->state` 和 `data->point`。

**静态状态变量（每个回调实例）：**

| 变量 | 类型 | 用途 |
|---|---|---|
| `last_pressed_state` | `bool` | 记录上一次轮询是否报告了按下——用于检测边沿变化 |
| `touch_consumed_for_wakeup` | `bool` | 当初始按下仅用于唤醒系统时置位；抑制对应的释放事件 |
| `last_x`, `last_y` | `uint16_t` | 保存缩放后的坐标——仅 esp32s3_8048s070c 使用，用于稳定地报告持续按下 |

---

## 唤醒状态机

所有开发板都实现相同的唤醒协议。`activity_process_event()` **仅在按下和释放的变化时**调用，在持续按下期间从不调用。

```mermaid
stateDiagram-v2
    [*] --> Idle : 系统启动

    Idle --> PressTransition : 触摸按下且此前已释放

    PressTransition --> ActivePress : activity_process_event 返回 true\ndeliver PRESSED\ntouch_consumed_for_wakeup = false
    PressTransition --> SuppressedPress : activity_process_event 返回 false\ndeliver RELEASED\ntouch_consumed_for_wakeup = true

    ActivePress --> ActivePress : 仍处于按下状态\ndeliver PRESSED\n更新 point.x 和 point.y
    SuppressedPress --> SuppressedPress : 仍处于按下状态\ndeliver RELEASED

    ActivePress --> ReleaseTransition : 触摸释放且此前已按下
    SuppressedPress --> SuppressedRelease : 触摸释放且此前已按下

    ReleaseTransition --> Idle : activity_process_event\ndeliver RELEASED
    SuppressedRelease --> Idle : 清除 touch_consumed_for_wakeup\n释放被 LVGL 静默忽略
```

**规则摘要：**

| 条件 | 传递给 LVGL 的 `data->state` | 是否通知活动 |
|---|---|---|
| 松开→按下 的转换，系统处于活动状态 | `LV_INDEV_STATE_PRESSED` | 是（返回 `true`） |
| 松开→按下 的转换，系统处于睡眠状态 | `LV_INDEV_STATE_RELEASED` | 是（返回 `false`，系统被唤醒） |
| 持续按下，非唤醒按下 | `LV_INDEV_STATE_PRESSED` | 否 |
| 持续按下，属于唤醒按下 | `LV_INDEV_STATE_RELEASED` | 否 |
| 按下→松开 的转换，正常情况 | `LV_INDEV_STATE_RELEASED` | 是 |
| 按下→松开 的转换，属于唤醒 | `LV_INDEV_STATE_RELEASED` | 否（松开被静默忽略） |

---

## 数据流

```mermaid
sequenceDiagram
    participant LVGL_Timer as LVGL 定时器 10 ms
    participant touch_read_cb
    participant touch_driver as 触摸 IC 驱动
    participant activity as activity_manager
    participant LVGL_Core as LVGL 核心

    LVGL_Timer->>touch_read_cb: poll
    touch_read_cb->>touch_driver: touch_xxx_read()
    touch_driver-->>touch_read_cb: touch_xxx_data_t {is_pressed, x, y}

    alt 触摸按下,以及从释放到按下的状态转换
        touch_read_cb->>activity: activity_process_event()
        activity-->>touch_read_cb: true 表示活动,false 表示唤醒

        alt 系统活动
            touch_read_cb->>LVGL_Core: state=PRESSED, point={x,y}
        else 唤醒
            touch_read_cb->>LVGL_Core: state=RELEASED, press consumed
        end

    else 触摸仍处于按下状态
        touch_read_cb->>LVGL_Core: 非唤醒时 state=PRESSED，否则为 RELEASED

    else 触摸释放，并从按下转换为释放
        alt 正常释放
            touch_read_cb->>activity: activity_process_event()
            touch_read_cb->>LVGL_Core: state=RELEASED
        else 唤醒释放
            touch_read_cb->>LVGL_Core: state=RELEASED 被静默忽略
        end
    end
```

---

## 开发板特定差异

### 坐标缩放 — `esp32s3_8048s070c`（GT911）

GT911 的内部触摸分辨率与面板的像素网格无关。在该开发板上，触摸区域可能大于显示屏，因此必须对原始坐标进行映射：

```c
uint16_t x = touch_data.x * DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
uint16_t y = touch_data.y * DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

`touch_gt911_get_x_max()` 和 `touch_gt911_get_y_max()` 由 GT911 驱动提供（见 [`bsp_touch_controllers`](bsp_touch_controllers.md)）。缩放后的结果缓存在 `last_x`/`last_y` 静态变量中，因此即使后续原始读取返回略有不同的中间值，持续按下的报告仍能保持稳定。

### 共享 I2C 总线 — `esp32s3_hmi43v3`（FT5x06 + TCA9554）

该开发板通过 TCA9554 IO 扩展器来传递背光使能和触摸复位信号，该扩展器与 FT5x06 触摸 IC 共享 I2C 总线。在配置 IO 扩展器之前，总线必须已经启动；在触摸 IC 解除复位之前，IO 扩展器必须已完成配置。`board_init()` 强制执行这一严格顺序：

```
activity_manager_init()
→ init_io_expander()        ← bus_i2c_init() + io_tca9554_configure()
→ disp_rm68120_configure()
→ init_touch_controller()   ← touch_ft5x06_configure() only (bus already up)
→ init_lvgl()
```

TCA9554 驱动的详细信息请参见 [`bsp_io_expanders`](bsp_io_expanders.md)。

### 持续按压位置缓存 — 仅 `esp32s3_8048s070c`

由于每次读取都会应用坐标缩放，8048s070c 变体将最近一次有效的缩放后位置存储在 `last_x`/`last_y` 中，并在报告持续按压时复用该位置。其他四块开发板直接传递 `touch_data.x`/`touch_data.y`，不做缓存，因为它们不需要映射。

---

## LVGL 集成

触摸注册发生在 `init_lvgl()` 内部（由 [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) 负责），就在 LVGL 初始化完成之后：

```c
touch_indev = lv_indev_create();
lv_indev_set_type(touch_indev, LV_INDEV_TYPE_POINTER);
lv_indev_set_read_cb(touch_indev, touch_read_cb);
lv_indev_set_display(touch_indev, lvgl_display);
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);  // 10 ms
```

`touch_indev` 句柄通过 `get_touch_indev()` 对外提供，供 UI 层使用。

**关键 LVGL 约束：**
- `touch_read_cb` 在 LVGL 任务内的 **Core 1** 上执行——不得有阻塞调用、不得进行堆内存分配、不得创建 FreeRTOS 任务。
- 该回调必须快速返回；LVGL 的输入定时器会无条件地每 10 ms 调用它一次。
- `LV_INDEV_TYPE_POINTER` 表示 LVGL 将其视为绝对指针（触摸屏），而不是相对编码器或键盘设备。

---

## 初始化流程

```mermaid
flowchart TD
    A([board_init 被调用]) --> B[activity_manager_init]
    B --> C{ESP3D_DISPLAY_FEATURE？}
    C -- 否 --> Z([返回 ESP_OK])
    C -- 是 --> D[backlight_configure\nbacklight_set 0]
    D --> E["显示 IC 配置\n例如 disp_ek9716_configure"]
    E --> F{ESP3D_TOUCH_FEATURE？}
    F -- 否 --> G[init_lvgl]
    F -- 是 --> H[init_touch_controller]
    H --> H1["bus_i2c_init\n除 hmi43v3 外 - 已完成"]
    H1 --> H2[touch_xxx_configure]
    H2 --> G
    G --> I1[lv_init]
    I1 --> I2[lv_display_create / 设置缓冲区]
    I2 --> I3[lv_display_set_flush_cb → lvgl_flush_cb]
    I3 --> I4[esp_timer 启动 → increase_lvgl_tick]
    I4 --> I5{ESP3D_TOUCH_FEATURE?}
    I5 -- 是 --> I6["lv_indev_create POINTER\nlv_indev_set_read_cb → touch_read_cb\n定时器周期 = 10 ms"]
    I6 --> J[backlight_set DEFAULT_LEVEL]
    I5 -- 否 --> J
    J --> K[control_events_init]
    K --> Z
```

---

## 依赖

### 内部依赖

| 依赖项 | 作用 | 文档 |
|---|---|---|
| `bus_i2c` | I2C 总线初始化（`bus_i2c_init`） | [`bsp_bus_drivers`](bsp_bus_drivers.md) |
| 触摸 IC 驱动（GT911、FT5x06、FT6336U） | 读取原始触摸数据、驱动配置、查询最大分辨率 | [`bsp_touch_controllers`](bsp_touch_controllers.md) |
| `io_tca9554` | hmi43v3 上的 IO 扩展器；共享的 I2C 总线必须在触摸之前初始化 | [`bsp_io_expanders`](bsp_io_expanders.md) |
| `activity_manager` | 通过 `activity_process_event()` 跟踪唤醒事件 | [`bsp_board_initialization`](bsp_board_initialization.md) |
| `bsp_board_initialization_lvgl` | 负责 `init_lvgl()`，LVGL 输入设备在其中创建并注册 | [`bsp_board_initialization_lvgl`](bsp_board_initialization_lvgl.md) |
| `bsp_board_initialization_display` | 负责显示刷新路径；触摸与显示共用 `init_lvgl()` 调用 | [`bsp_board_initialization_display`](bsp_board_initialization_display.md) |

### 使用的外部 ESP-IDF / LVGL API

| API | 用途 |
|---|---|
| `lv_indev_create()` | 创建 LVGL 输入设备 |
| `lv_indev_set_type(…, LV_INDEV_TYPE_POINTER)` | 声明为绝对指针（触摸屏） |
| `lv_indev_set_read_cb(…, touch_read_cb)` | 注册读取回调 |
| `lv_indev_set_display()` | 将输入设备绑定到显示器 |
| `lv_timer_set_period(lv_indev_get_read_timer(…), 10)` | 将默认轮询周期覆盖为 10 ms |
| `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` | 查询 GT911 原生分辨率以进行坐标缩放 |

---

## 关键约束

| 约束 | 详情 |
|---|---|
| **单线程 LVGL** | `touch_read_cb` 在 LVGL 任务内的 Core 1 上运行。它不得阻塞、不得动态分配内存，也不得调用在此优先级下非任务安全的任何 API。 |
| **活动管理器协议** | `activity_process_event()` **仅在按下/释放的状态切换时调用**，绝不在持续按住期间调用。每次轮询都调用它会导致虚假的活动重置和错误的唤醒检测。 |
| **唤醒按下抑制** | 唤醒后的第一次按下会故意对 LVGL 隐藏，以防止在唤醒屏幕时因误触而触发 UI 操作。 |
| **坐标缩放可用性（8048s070c）** | `touch_gt911_get_x_max()` 和 `touch_gt911_get_y_max()` 必须在 `init_touch_controller()` 返回后返回有效值。这些值由 GT911 驱动在 `touch_gt911_configure()` 期间填充。 |
| **I2C 总线顺序（hmi43v3）** | 在 hmi43v3 上，`init_io_expander()` **必须**在 `init_touch_controller()` 之前运行。TCA9554 扩展器控制 FT5x06 的复位线；如果在扩展器就绪之前调用 `touch_ft5x06_configure()`，触摸 IC 会一直处于复位状态并导致初始化失败。 |
| **10 ms 轮询周期** | LVGL 默认的输入轮询周期是 `LV_DEF_REFR_PERIOD`（约 30 ms）。本模块将其覆盖为 10 ms，以降低触摸到事件的延迟，并避免在所有受支持的开发板上漏掉快速的按下/释放周期。 |
| **回调中不进行堆内存分配** | 触摸数据结构在 `touch_read_cb` 内部声明为局部栈变量——每个轮询周期都不进行动态分配。 |
