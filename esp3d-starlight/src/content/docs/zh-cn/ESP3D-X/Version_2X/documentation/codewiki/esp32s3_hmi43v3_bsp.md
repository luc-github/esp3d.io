---
title: "ESP32-S3 HMI43V3 开发板支持包（BSP）"
---

# ESP32-S3 HMI43V3 开发板支持包（BSP）

`esp32s3_hmi43v3_bsp` 模块是 **ESP32-S3 HMI43V3** 的开发板支持包 —— 一块以 ESP32-S3 SoC 为核心的 4.3 英寸电容触摸显示屏开发板。它初始化所有硬件子系统（显示、触摸、IO 扩展器、LVGL），并向主固件提供统一的 BSP 接口。由于所有硬件访问都封装在此处，应用固件的其余部分与具体开发板无关。

---

## 目录

1. [模块概述](#1-模块概述)
2. [硬件拓扑](#2-硬件拓扑)
3. [软件架构](#3-软件架构)
4. [初始化流程](#4-初始化顺序)
5. [组件参考](#5-组件参考)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [LVGL 集成](#6-lvgl-集成)
7. [显示流水线](#7-显示管线)
8. [触摸流水线](#8-触摸流水线)
9. [控制事件系统](#9-控制事件系统)
10. [快照功能](#10-快照功能)
11. [构建系统](#11-构建系统)
12. [工厂应用](#12-工厂应用)
13. [依赖项](#13-依赖项)
14. [配置常量（快速参考）](#14-配置常量快速参考)

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **开发板标识符** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **显示控制器** | RM68120（4.3 ″，Intel 8080 / I80 并行总线） |
| **触摸控制器** | FT5x06 电容式（I²C） |
| **IO 扩展器** | TCA9554（I²C，与触摸共用总线） |
| **共享 I²C 总线** | 背光使能与触摸复位经 TCA9554 引出 |
| **颜色格式** | RGB 565 |
| **LVGL 渲染模式** | 部分刷新，单缓冲区或双 DMA 缓冲区 |
| **触摸输入设备轮询** | 10 ms |
| **LVGL tick 周期** | `LVGL_TICK_PERIOD_MS`（来自 `tasks_def.h`） |

### 模块目录位置

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. 硬件拓扑

```mermaid
graph TD
    subgraph ESP32-S3 SoC
        I80["Intel 8080（I80）\n并行总线"]
        I2C["I²C 总线\n（共享）"]
        DMA["DMA 引擎"]
        TIMER["esp_timer\n（LVGL 节拍）"]
        CPU["CPU 核心"]
    end

    subgraph 显示子系统
        RM68120["RM68120\n显示控制器\n4.3 英寸 TFT 面板"]
    end

    subgraph 触摸子系统
        FT5x06["FT5x06\n电容触摸\n控制器"]
    end

    subgraph IO 扩展器
        TCA9554["TCA9554\n8 位 GPIO 扩展器\n（背光 + 触摸复位）"]
    end

    I80 -->|"16 位并行数据\n+ 控制信号"| RM68120
    DMA -->|"像素数据"| I80
    I2C -->|"命令/状态"| TCA9554
    I2C -->|"触摸坐标"| FT5x06
    TCA9554 -->|"GPIO：BL_EN"| RM68120
    TCA9554 -->|"GPIO：RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **关键约束**：TCA9554 IO 扩展器**必须在** RM68120 显示屏和 FT5x06 触摸控制器**之前完成初始化**，因为背光使能和触摸复位信号都经由它路由。

---

## 3. 软件架构

```mermaid
graph TD
    subgraph 应用层
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(LVGL task handler)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph BSP 层  -  esp32s3_hmi43v3_bsp
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [中断服务程序]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph 硬件驱动层
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(io_expander_drivers)"]
        BUS_I2C_DRV["bus_i2c\n(communication_bus_drivers)"]
    end

    subgraph "LVGL 技术栈"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "Cross-cutting"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(logging_system)"]
        SNAPSHOT["esp3d_snapshot\n(可选)"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"可选"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. 初始化顺序

`board_init()` 强制执行严格的顺序。每一步都是下一步的前提条件：

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as LVGL 栈

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: 将 BL_EN 输出置为高电平，<br/>将触摸 RST 输出置为高电平
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: 创建 I80 总线，<br/>面板 IO、RM68120 面板，<br/>发送初始化序列
    DISP-->>BSP: ESP_OK（panel_handle 在内部保存）

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: 检测 I²C 地址，<br/>应用交换/反转配置
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: 注册自定义 LVGL 事件 ID
    BSP-->>APP: ESP_OK
```

---

## 5. 组件参考

### 5.1 `board_init.c`

主文件：`boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### 公共 API

| 符号 | 签名 | 描述 |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | 顶层开发板初始化。成功时返回 `ESP_OK`；任何子步骤失败都会立即向上传播（快速失败）。 |
| `board_get_name` | `const char *board_get_name(void)` | 返回 `BOARD_NAME_STR`（来自 `board_config.h` 的编译期常量）。 |
| `board_get_version` | `const char *board_get_version(void)` | 返回 `BOARD_VERSION_STR`。 |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | 访问 LVGL 显示句柄（供 `ESP3DXUi` 使用）。当 `ESP3D_DISPLAY_FEATURE` 被禁用时返回 `NULL`。 |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | 访问 LVGL API 互斥锁（供 `ESP3DXUi` 使用）。当显示功能被禁用时返回 `NULL`。 |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | 访问触摸输入设备句柄（受 `ESP3D_TOUCH_FEATURE` 保护）。 |

#### 私有 / 静态函数

| 符号 | 描述 |
|---|---|
| `i80_flush_ready_cb` | 注册为 RM68120 驱动的 DMA 完成 ISR 回调。调用 `lv_display_flush_ready()` 解除 LVGL 渲染阻塞。在 ISR 上下文中执行。 |
| `lvgl_flush_cb` | LVGL flush 回调。可选地将像素写入快照文件（`ESP3D_SNAPSHOT_FEATURE`），可选地对 RGB565 缓冲区做字节交换（`DISPLAY_SWAP_COLOR_FLAG`），然后调用 `esp_lcd_panel_draw_bitmap()`。 |
| `touch_read_cb` | LVGL 输入设备读取回调（10 ms 周期）。读取 `touch_ft5x06_data_t`，实现唤醒抑制（首次触摸唤醒屏幕但不转发给 LVGL），并调用 `activity_process_event()`。 |
| `increase_lvgl_tick` | `esp_timer` 周期回调。调用 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` 推进 LVGL 内部时钟。 |
| `init_io_expander` | 通过 `bus_i2c_init()` 初始化共享 I²C 总线，然后配置 TCA9554。必须是第一个与显示相关的调用。 |
| `init_touch_controller` | 在共享 I²C 总线上初始化 FT5x06（该总线已由 `init_io_expander` 建立）。 |
| `init_lvgl` | 分配 DMA 像素缓冲区，创建 LVGL 显示与触摸输入设备，启动周期 tick 定时器。 |

#### 关键文件作用域状态变量

| 变量 | 类型 | 用途 |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | 对来自 LVGL 任务之外的所有 `lv_*` API 调用进行互斥保护 |
| `lvgl_display` | `lv_display_t *` | 封装 RM68120 面板的 LVGL 显示对象 |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | 支持 DMA 的像素缓冲区（从 `MALLOC_CAP_DMA` 分配） |
| `lvgl_tick_timer` | `esp_timer_handle_t` | 驱动 `lv_tick_inc()` 的周期高精度定时器 |
| `touch_indev` | `lv_indev_t *` | 由 FT5x06 支撑的 LVGL 指针输入设备 |

---

### 5.2 `control_event.h`

文件：`boards/esp32s3_hmi43v3/components/bsp/control_event.h`

定义每种控制输入（触摸、编码器、开关、电位器）在作为 LVGL 自定义事件分发时所携带的统一事件负载。

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

该结构体在整个 UI 层中作为 `event_data` 传递给 `lv_event_send()` 调用。UI 界面通过以下方式获取它：

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

完整的产品家族设计参见 [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md)——手持控制器 BSP 使用相同的 `control_event_t` 模式，并增加了其他物理输入类型（编码器、电位器、开关）。

---

### 5.3 `control_types.c`

文件：`boards/esp32s3_hmi43v3/components/bsp/control_types.c`

在 `lv_init()` 运行之后注册三个自定义 LVGL 事件 ID：

| 全局变量 | 已注册的事件 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 物理开关被按下 |
| `LV_EVENT_SWITCH_RELEASED` | 物理开关被释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 电位器数值发生变化 |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

这三个变量在编译时均被初始化为 `LV_EVENT_ALL`，并在运行时由 `lv_event_register_id()` 分配唯一的 ID。

> **LVGL 线程规则**：`control_events_init()` 必须从 LVGL 任务（Core 1）中调用，且严格位于 `lv_init()` 之后、任何 UI 屏幕订阅这些事件之前。

---

## 6. LVGL 集成

```mermaid
graph LR
    subgraph "LVGL Task  (核心 1)"
        TH["lv_task_handler()"]
        RENDER["渲染引擎\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(10 毫秒定时器)"]
    end

    subgraph "ISR / 定时器上下文"
        TICK["increase_lvgl_tick()\n(esp_timer 周期性)"]
        I80ISR["i80_flush_ready_cb()\n(I80 DMA 完成 ISR)"]
    end

    subgraph "Hardware"
        DMA_BUF["DMA 缓冲区\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"DMA 完成 ISR"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**双缓冲模式**（`DISPLAY_USE_DOUBLE_BUFFER_FLAG`）：启用后会分配第二个 DMA 缓冲区，使 LVGL 能在上一帧通过 I80 总线传输的同时准备下一帧，从而消除刷新停顿。

**颜色字节交换**（`DISPLAY_SWAP_COLOR_FLAG`）：某些 RM68120 面板变体要求 RGB565 字节按交换后的顺序排列。设置该标志后，会在 `lvgl_flush_cb()` 内部、`esp_lcd_panel_draw_bitmap()` 之前调用 `lv_draw_sw_rgb565_swap()`。该操作由软件完成，CPU 开销很小，且与脏矩形大小成正比。

**Tick 精度**：`increase_lvgl_tick` 通过 `esp_timer`（硬件定时器，而非 FreeRTOS tick）触发，因此无论 FreeRTOS tick 频率如何，LVGL 动画时序都能获得亚毫秒级精度。

---

## 7. 显示管线

```mermaid
flowchart LR
    A["LVGL 渲染\n像素 → buf1"] --> B{快照\n进行中？}
    B -->|"是（ESP3D_SNAPSHOT_FEATURE）"| C["将图块写入\ng_snapshot.file\n每次 120 字节"]
    B -->|"否"| D{交换颜色？}
    C --> D
    D -->|"是（DISPLAY_SWAP_COLOR_FLAG）"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"否"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"I80 并行\n16 位总线"| G["RM68120\n显示控制器"]
    G -->|"DMA 完成 ISR"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL unblocks\nnext frame"]
```

RM68120 驱动（`display_drivers_i80` → `disp_rm68120`）负责：
- 使用 `esp_lcd_new_i80_bus()` 创建 I80 总线
- 使用 `esp_lcd_new_panel_io_i80()` 创建面板 IO 句柄
- 面板初始化序列：SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- 内部的 `disp_rm68120_notify_flush_ready` 中断服务程序（ISR），它会调用 BSP 提供的 `i80_flush_ready_cb`

完整的驱动参考请参见 [`display_drivers_i80.md`](display_drivers_i80.md)。

---

## 8. 触摸流水线

```mermaid
flowchart TD
    A["FT5x06 HW\n（电容式传感器）"] -->|"I²C 读取"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_read_cb()\n（LVGL indev，10 ms）"]
    C --> D{本次会话\n首次按下？}
    D -->|"是"| E["activity_process_event()"]
    E --> F{屏幕之前\n处于休眠？}
    F -->|"是 → 唤醒"| G["设置 touch_consumed_for_wakeup = true\n转发：LV_INDEV_STATE_RELEASED"]
    F -->|"否 → 已处于唤醒状态"| H["设置 touch_consumed_for_wakeup = false\n转发：LV_INDEV_STATE_PRESSED（x,y）"]
    D -->|"后续按下"| I{Wake-up\ncycle active?}
    I -->|"是"| J["Forward: LV_INDEV_STATE_RELEASED\n(suppress)"]
    I -->|"否"| K["转发：LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{Release\ndetected?}
    L -->|"是 + 唤醒周期"| M["Clear flag\nSuppress release event"]
    L -->|"是 + 正常"| N["activity_process_event()\nForward: LV_INDEV_STATE_RELEASED"]
```

**唤醒抑制**通过两个静态布尔值实现：
- `last_pressed_state` —— 记录上一次的触摸状态，用于检测边沿
- `touch_consumed_for_wakeup` —— 为 `true` 时，抑制按下事件及与之对应的释放事件到达 LVGL

这确保了屏幕唤醒时不会误触发 UI 点击。

FT5x06 驱动配置（`touch_ft5x06_config_t`）支持：
- 最多 3 个候选 I²C 地址（初始化时自动检测）
- 用于旋转面板安装的坐标交换（`swap_xy`）与反转（`invert_x`、`invert_y`）
- 可选的硬件复位（`rst_pin`）与中断（`int_pin`）GPIO 引脚
- 可配置的坐标范围（`x_max`、`y_max`；0 = 从设备读取）

完整的驱动 API 请参见 [`touch_drivers.md`](touch_drivers.md)。

---

## 9. 控制事件系统

HMI43V3 BSP 为物理控件注册了三个自定义 LVGL 事件。事件载荷（`control_event_t`）携带了 UI 界面所需的全部信息，而 UI 界面无需了解其来源硬件。

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["UI screen\nevent handlers"]
    E2 --> UI
    E3 --> UI

    subgraph "control_event_t 负载"
        P1["indev → 来源的 lv_indev_t*"]
        P2["btn_id → 控件标识符"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["steps → 有符号编码器增量"]
        P6["press_duration → 按住时长毫秒数"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**注册时机**：ID 在运行时由 `control_events_init()` 中的 `lv_event_register_id()` 分配，该函数在 `init_lvgl()` 完成后由 `board_init()` 调用。三个全局变量（`LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_SWITCH_RELEASED`、`LV_EVENT_POTENTIOMETER_CHANGED`）保存分配到的数字编码，在 `board_init()` 返回之后，从任何任务中使用它们都是安全的。

---

## 10. 快照功能

当定义了 `ESP3D_SNAPSHOT_FEATURE` 时，`lvgl_flush_cb()` 会在像素被发送到屏幕之前，把每一个渲染好的图块捕获到一个已打开的文件句柄中。快照会累积多次 flush 调用，直到完整的逻辑帧被捕获完毕。

**捕获流程**（位于 `lvgl_flush_cb` 内部，由 `ESP3D_SNAPSHOT_FEATURE` 保护）：

1. 检查 `g_snapshot.ongoing`（非原子读取——之所以安全，是因为此处只有 LVGL 任务会写入它）。
2. 获取 `g_snapshot.mutex`（非阻塞的 `xSemaphoreTake(... , 0)`）——如果互斥量正忙则跳过该图块，而不是阻塞渲染流水线。
3. 通过 `fwrite()` 以 `CHUNK_SIZE = 120` 字节为单位写入像素，避免占用大量栈空间。
4. 累加 `g_snapshot.captured_pixels`；当 `>= g_snapshot.expected_pixels` 时，清除 `g_snapshot.ongoing`。
5. 出现任何 `fwrite` 错误时：设置 `g_snapshot.error = true`，清除 `ongoing`，并停止。

该功能与 ``lvgl_system.md`` 中记录的更高层快照 API 相集成。

---

## 11. 构建系统

模块：`esp32s3_hmi43v3_build`
路径：`boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"CMake -D 参数列表"| D["build_variant(config)\ncommon.py"]
    D --> E{"--clean\nflag?"}
    E -->|"是"| F["clean_build_dir()\n+ installer dir"]
    E -->|"否"| G["generate_resources()\nui_resources partition"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`**（`variants.py`）：从 `DEFAULT_OFF_CMAKE_ARGS`（所有功能均关闭）出发，仅启用传入的标志位，从而生成确定性的 CMake 参数列表。它控制哪些功能会被编译（WiFi、BT、WebUI、传输方式选择等）。

**构建流水线步骤**：
1. 在任何编译之前，先生成 `ui_resources` 二进制分区（图标、字体、主题调色板）。
2. 在开发板专属的构建目录中通过 CMake 运行 `idf.py`。
3. 打印体积报告，以便尽早发现内存回退问题。
4. 将 factory app 产物复制到安装包目录。
5. 将 `ui_resources.bin` 复制到安装包中。
6. 打包 `ui_resources_kit/`，供最终用户进行 SD 卡更新（失败时不视为致命错误）。
7. 写入 flash 地址映射表。

完整的跨开发板构建流程见 [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)，`ui_resources` 分区格式见 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 12. 工厂应用

模块：`esp32s3_hmi43v3_factory_app`
路径：`boards/esp32s3_hmi43v3/Factory/`

factory application 是一个独立的 ESP-IDF 项目，用于量产烧录和开发板验证。它**不**使用 LVGL，而是通过一个极简的帧缓冲区层直接驱动 RM68120，以减小二进制体积，并使其完全独立于主固件。

```mermaid
graph TD
    subgraph "工厂应用  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "Display"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(IRAM_ATTR ISR → semaphore)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "Input"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "Storage"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "恢复操作"
            BOOT["action_boot_partition()\nselect OTA slot"]
            SD_UPD["action_sd_update()\nflash firmware from SD"]
            SD_RES["action_sd_update_res()\n从 SD 刷写 ui_resources"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "Menu UI (帧缓冲区)"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph "刷写工具"
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|"esptool"| MAIN
    FLASH_FAC -->|"esptool"| MAIN
```

**与主 BSP 的关键区别**：出厂固件中的 `rm68120_flush_ready_cb` 带有 `IRAM_ATTR`，并在 ISR 上下文中向 FreeRTOS 信号量投递（`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`）。这种同步的信号量等待模式适用于单一用途的出厂应用，但与主固件中使用的 LVGL 异步流水线不兼容。

有关所有开发板共用的出厂应用架构细节，请参阅 [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/)。

---

## 13. 依赖项

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["活动管理器"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["LVGL 对象核心"]
    BSP --> D8["LVGL 显示器"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["LVGL 事件系统"]
    BSP -.->|"可选"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| 依赖项 | 在此 BSP 中的作用 |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | 基于 I80 总线的 RM68120 面板驱动；提供 `disp_rm68120_configure()`、`disp_rm68120_get_panel_handle()` 以及内部的 flush-ready ISR 钩子 |
| [`touch_drivers`](touch_drivers.md) | FT5x06 电容触摸；提供 `touch_ft5x06_configure()` 和 `touch_ft5x06_read()` |
| [`io_expander_drivers`](io_expanders.md) | TCA9554 8 位 IO 扩展器；提供 `io_tca9554_configure()`，用于背光使能和触摸复位 GPIO |
| [`communication_bus_drivers`](bus_drivers.md) | 共享 I²C 总线辅助模块；`bus_i2c_init()` 是幂等的，可安全地为共享总线调用一次 |
| [`activity_manager`](esp3d_activity_manager.md) | 屏幕空闲 / 唤醒逻辑；在 `board_init()`（初始化）和 `touch_read_cb()`（事件）中调用 |
| [`logging_system`](esp3d_log.md) | 在整个初始化和回调中使用 `esp3d_log` / `esp3d_log_e` 宏 |
| LVGL 核心 | `lv_display_t`、`lv_indev_t`、`lv_event_register_id()`、`lv_tick_inc()` —— 见 ``lvgl_object_core``、``lvgl_display``、[`input_device`](physical_input.md) |
| ``lvgl_system`` | 快照功能集成（`g_snapshot`、`esp3d_snapshot.h`） |

**使用相同 I80 接口的其他 BSP**（供交叉参考）：
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — ST7796 通过 I80，采用相同的 `i80_flush_ready_cb` 模式
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — ST7796 通过 SPI，搭配 GT911 触摸

**使用 RGB 并行总线的开发板**（不同的显示架构）：
- [`esp32s3_8048s043c`](bsp.md)、[`esp32s3_8048s050c`](bsp.md)、[`esp32s3_8048s070c`](bsp.md) — 使用 `disp_on_vsync_event` 而非 `i80_flush_ready_cb`

---

## 14. 配置常量（快速参考）

所有与开发板相关的常量都定义在 `board_config.h` 和 `tasks_def.h` 中。下表列出了 `board_init.c` 中引用的每一个符号：

| 常量 | 使用位置 | 含义 |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`、`board_get_name` | 人类可读的开发板名称字符串 |
| `BOARD_VERSION_STR` | `board_init`、`board_get_version` | 硬件版本字符串 |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | 逻辑屏幕宽度（像素） |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | 逻辑屏幕高度（像素） |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | 每个 DMA 绘制缓冲区的字节大小 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = 为双缓冲渲染分配 `buf2` |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = 在写入面板前交换 RGB565 字节顺序 |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`、`increase_lvgl_tick` | LVGL tick 递增周期（毫秒） |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | 共享总线使用的 ESP-IDF I²C 端口编号 |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | I²C SDA 的 GPIO 编号 |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | I²C SCL 的 GPIO 编号 |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | I²C 时钟频率（Hz） |

### 编译期功能标志

| 标志 | 定义时的作用 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 在 `board_init()` 中启用 IO 扩展器 + 显示屏 + 触摸 + LVGL 初始化 |
| `ESP3D_TOUCH_FEATURE` | 在 `init_lvgl()` 中启用 `init_touch_controller()` 和 `lv_indev_t` 注册 |
| `ESP3D_SNAPSHOT_FEATURE` | 在 `lvgl_flush_cb()` 内启用像素捕获路径 |

---

*关于通用的显示驱动架构（SPI 与 I80 与 RGB 并行），见 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。关于与 DMA 缓冲区大小相关的内存限制，见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。*

---

## a14：适用于 LVGL 9.6 的 `lv_conf.h`

`components/bsp/lv_conf.h` 已根据 LVGL 9.6.0 模板（`Configuration file for v9.6.0`）重新生成，并且 sdkconfig 文件设置了 `CONFIG_LV_CONF_SKIP=n`，因此该文件确实会被使用（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。项目中的取值保持不变（`LV_MEM_SIZE` 48 KB、显示器位置），`LV_USE_COLOR_FILTER` 为 0（未使用颜色滤镜：按下反馈采用一个更深的局部样式，见 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 已不再在该文件中设置：LVGL 会读取 `CONFIG_LV_COLOR_DEPTH`，默认值为 16。
