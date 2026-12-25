---
title: "ESP32S3 8048 Touch LCD 7 — 开发板支持包（BSP）"
---

# ESP32S3 8048 Touch LCD 7 — 开发板支持包（BSP）

`esp32s3_8048_touch_lcd_7_bsp` 模块是 **ESP32-S3 8048 Touch LCD 7"** 开发板的硬件抽象层——这是一块 7 英寸 800 × 480 电容触摸显示屏开发板，由一块兼容 ST7262 的控制器通过 16 位 RGB 并行接口驱动。它初始化手持控制器固件所需的全部硬件外设，将 LVGL 与 RGB 面板以及 GT911 触摸控制器对接，管理提供 SD 卡片选信号的 CH422G I²C IO 扩展器，实现用于安全文件系统访问的像素时钟限流补丁，并注册由 UI 层使用的开发板专用自定义 LVGL 控件事件。

本开发板与 4.3 英寸和 5 英寸的同系列型号的区别在于：它采用 **7 英寸显示屏面板**、使用 **CH422G IO 扩展器来路由 SD 卡 CS**（没有可用的直接 GPIO），以及同时承载触摸与扩展器通信的 I²C 共享总线。上级开发板模块见 [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md)。

---

## 目录

1. [模块概述](#1-模块概述)
2. [硬件规格](#2-硬件规格)
3. [架构](#3-架构)
4. [组件详解](#4-组件分解)
   - [board_init.c](#41-board_initc)
   - [control_event.h](#42-control_eventh)
   - [control_types.c](#43-control_typesc)
   - [配置头文件](#44-配置头文件)
5. [初始化流程](#5-初始化流程)
6. [显示子系统](#6-显示子系统)
   - [RGB 并行流水线](#61-rgb-并行流水线)
   - [VSYNC 同步](#62-vsync-同步)
   - [LVGL 绘制缓冲区](#63-lvgl-绘制缓冲区)
   - [快照支持](#64-快照支持)
7. [触摸子系统](#7-触摸子系统)
   - [GT911 配置](#71-gt911-配置)
   - [触摸回调与活动管理器](#72-触摸回调与活动管理器)
8. [SD 卡与 IO 扩展器集成](#8-sd-卡与-io-扩展器集成)
9. [文件系统访问像素时钟补丁](#9-文件系统访问像素时钟补丁)
10. [自定义控制事件](#10-自定义控制事件)
11. [公共 API](#11-公共-api)
12. [编译期特性开关](#12-编译时功能标志)
13. [同级模块与参考资料](#13-同级模块与参考)

---

## 1. 模块概述

| 项目 | 值 |
|------|-------|
| **开发板名称** | `ESP32S3-8048-TOUCH-LCD-7` |
| **MCU** | ESP32-S3 |
| **显示屏** | ST7262，16 位 RGB565 并行，800 × 480 px，7 英寸 |
| **触摸** | Goodix GT911，电容式，I²C |
| **IO 扩展器** | CH422G（I²C，与触摸共享总线）— SD 卡 CS |
| **存储** | 通过 SPI2_HOST 的 SD 卡，CS 经 CH422G EXIO3 拉低有效 |
| **物理控制** | 无（编码器、按键、开关、电位器均为 NC） |
| **源码目录** | `boards/esp32s3_8048_touch_lcd_7/components/bsp/` |
| **关键源文件** | `board_init.c`、`control_types.c` |
| **关键头文件** | `board_init.h`、`board_config.h`、`control_event.h`、`control_types.h`、`tasks_def.h`、`disp_st7262_def.h`、`touch_gt911_def.h`、`disp_backlight_def.h` |

BSP 是固件中**唯一**存放本开发板硬件 I/O 细节的地方。固件的其余部分（UI、GCode 主机、通信传输层）与硬件无关，仅通过 `board_init.h` 暴露的公共 API 以及本模块返回的 LVGL 句柄来访问开发板。

---

## 2. 硬件规格

### 显示屏

| 参数 | 值 |
|-----------|-------|
| 控制器 | ST7262（RGB 并行） |
| 接口 | 16 位 RGB565 并行（非 SPI） |
| 物理尺寸 | 7 英寸 |
| 分辨率 | 800 × 480 px |
| 像素时钟（正常） | `DISPLAY_PCLK_FREQ_HZ`（定义于 `board_config.h`） |
| 像素时钟（FS 访问） | `DISPLAY_PATCH_FS_FREQ_HZ`（为 SD/刷写安全而降低） |
| 颜色格式 | RGB565 |
| 字节交换 | 由 `DISPLAY_SWAP_COLOR_FLAG` 控制 |
| 帧缓冲位置 | PSRAM（`fb_in_psram = true`） |
| LVGL 绘制缓冲区 | 单缓冲或双缓冲，分配在 SPIRAM（`MALLOC_CAP_SPIRAM`） |
| LVGL 渲染模式 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

### 背光

| 参数 | 值 |
|-----------|-------|
| 控制方式 | PWM（LEDC） |
| 默认亮度 | `BACKLIGHT_DEFAULT_LEVEL_PCT`（定义于 `board_config.h`） |

### 触摸控制器

| 参数 | 值 |
|-----------|-------|
| 控制器 | GT911（电容式） |
| 接口 | I²C |
| 共享总线 | 是 — 与 CH422G 扩展器共用同一条 I²C 总线 |
| 读取间隔 | 10 ms（LVGL indev 定时器周期） |
| 坐标映射 | `raw_x × DISPLAY_WIDTH_PX / gt911_get_x_max()` |

### IO 扩展器（CH422G）

| 参数 | 值 |
|-----------|-------|
| 接口 | I²C（与 GT911 共享） |
| 用途 | 路由 SD 卡 CS（EXIO3）— 没有可用的直接 GPIO |
| 初始输出 | `0x2E & ~(1<<3)` = `0x26` — EXIO3 为低电平，CS 有效 |
| 是否需要切换 CS | 否 — SPI2_HOST 仅连接 SD 卡 |

### SD 卡

| 参数 | 值 |
|-----------|-------|
| SPI 主机 | SPI2_HOST |
| CS 信号 | CH422G EXIO3（低电平有效，初始化时拉低一次） |
| CLK / MOSI / MISO | 直接 GPIO（定义于 `board_config.h`） |

### 物理控制

所有物理控制 GPIO 均设为 `GPIO_NUM_NC`。本开发板上没有物理按键、编码器、开关、蜂鸣器或电位器。控制事件框架仍然保留，以便上层 UI（在所有开发板之间共享）无需修改即可编译和运行。

---

## 3. 架构

### 高层模块关系

```mermaid
graph TD
    subgraph BSP["esp32s3_8048_touch_lcd_7_bsp"]
        BI[board_init.c]
        CT[control_types.c]
        CE[control_event.h]
    end

    subgraph HW_Drivers["Hardware_Peripheral_Drivers"]
        D_ST["disp_st7262\n(RGB panel driver)"]
        D_BL["disp_backlight\n(PWM backlight)"]
        T_GT["touch_gt911\n(I2C touch)"]
        B_I2C["bus_i2c\n(shared I2C bus)"]
        IO_CH["io_ch422g\n(I2C IO expander)"]
    end

    subgraph Platform["ESP-IDF / FreeRTOS"]
        LCD["esp_lcd_rgb_panel"]
        TIMER["esp_timer"]
        LEDC["LEDC / PWM"]
        I2C["I2C 驱动"]
        SPIRAM["heap_caps (SPIRAM)"]
    end

    subgraph Framework["Core_Platform"]
        AM["activity_manager"]
        LOG["esp3d_log"]
        SNAP["esp3d_snapshot（可选）"]
    end

    subgraph UI["UI_Framework"]
        LVGL["LVGL"]
        UIManager["UIManager / tft_ui_task"]
    end

    BI -->|配置| D_ST
    BI -->|配置| D_BL
    BI -->|使用| B_I2C
    BI -->|配置| IO_CH
    BI -->|配置| T_GT
    BI -->|注册 VSYNC 回调| LCD
    BI -->|创建滴答定时器| TIMER
    BI -->|从……分配缓冲区| SPIRAM
    BI -->|调用| AM
    BI -->|通过……记录日志| LOG
    BI -->|flush 中的快照钩子| SNAP

    D_ST --> LCD
    D_BL --> LEDC
    T_GT --> I2C
    IO_CH --> I2C
    B_I2C --> I2C

    BI -->|创建 lv_display_t| LVGL
    BI -->|创建 lv_indev_t| LVGL
    CT -->|注册自定义事件| LVGL
    UIManager -->|获取锁，调用 lv_timer_handler| LVGL
    UIManager -->|调用 board_init| BI
```

### BSP 内部数据流

```mermaid
graph LR
    subgraph ISR["中断上下文（VSYNC）"]
        VSYNC_ISR[disp_on_vsync_event]
    end
    subgraph LVGL_Task["LVGL 任务 - 核心 1"]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
        TOUCH[touch_read_cb]
    end
    subgraph Semaphores
        SEM_GUI[sem_gui_ready]
        SEM_VSYNC[sem_vsync_end]
    end

    VSYNC_ISR -- "获取 sem_gui_ready\n释放 sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "释放 sem_gui_ready" --> SEM_GUI
    FLUSH -- "等待 sem_vsync_end" --> SEM_VSYNC
    FLUSH -- "esp_lcd_panel_draw_bitmap" --> PANEL[RGB 面板 DMA]
    TICK -- "每 LVGL_TICK_PERIOD_MS 调用一次 lv_tick_inc" --> LVGL_CORE[LVGL 核心定时器]
    TOUCH -- "touch_gt911_read" --> GT911[GT911 驱动]
    TOUCH -- "activity_process_event" --> AM_TOUCH[activity_manager]
```

---

## 4. 组件分解

### 4.1 `board_init.c`

核心初始化源文件。包含驱动本开发板上 LVGL 所需的全部内部状态变量和全部回调函数。

#### 模块级状态

| 变量 | 类型 | 用途 |
|----------|------|---------|
| `lvgl_api_lock` | `_lock_t` | 互斥锁，防止 LVGL API 调用被并发访问 |
| `lvgl_display` | `lv_display_t *` | LVGL 显示器句柄 |
| `lvgl_buf1` | `lv_color16_t *` | LVGL 主绘制缓冲区（SPIRAM） |
| `lvgl_buf2` | `lv_color16_t *` | 次绘制缓冲区（SPIRAM，仅双缓冲模式） |
| `lvgl_tick_timer` | `esp_timer_handle_t` | 驱动 `lv_tick_inc()` 的周期性定时器 |
| `touch_indev` | `lv_indev_t *` | GT911 的 LVGL 输入设备句柄 |
| `disp_panel` | `esp_lcd_panel_handle_t` | ESP-LCD RGB 面板句柄 |
| `sem_vsync_end` | `SemaphoreHandle_t` | 二值信号量：VSYNC 中断服务程序释放刷新流水线 |
| `sem_gui_ready` | `SemaphoreHandle_t` | 二值信号量：刷新向 VSYNC 中断服务程序发出就绪信号 |

#### 函数

| 函数 | 作用域 | 说明 |
|----------|-------|-------------|
| `board_init()` | 公共 | 顶层入口：初始化活动管理器、背光、ST7262、I²C 总线、CH422G、GT911、LVGL 以及控制事件 |
| `init_lvgl()` | 静态 | 创建 LVGL 显示器，分配 SPIRAM 绘制缓冲区，注册刷新回调，启动节拍定时器，创建触摸 `indev` |
| `init_touch_controller()` | 静态 | 初始化共享 I²C 总线，可选地配置 CH422G（SD CS），然后配置 GT911 |
| `lvgl_flush_cb()` | 静态 | LVGL 刷新回调：可选的快照写入 → 颜色交换 → VSYNC 同步 → `draw_bitmap` → `flush_ready` |
| `disp_on_vsync_event()` | 静态（ISR） | RGB 面板 VSYNC 中断服务程序 —— 通过信号量对与 `lvgl_flush_cb` 同步 |
| `touch_read_cb()` | 静态 | LVGL `indev` 读取回调 —— 读取 GT911，映射坐标，处理唤醒触摸抑制 |
| `increase_lvgl_tick()` | 静态 | `esp_timer` 回调 —— 调用 `lv_tick_inc(LVGL_TICK_PERIOD_MS)` |
| `bsp_accessFs()` | 公共（条件性） | 在 flash/SD I/O 之前将像素时钟降至 `DISPLAY_PATCH_FS_FREQ_HZ` |
| `bsp_releaseFs()` | 公共（条件性） | 在 flash/SD I/O 之后将像素时钟恢复为 `DISPLAY_PCLK_FREQ_HZ` |
| `get_lvgl_display()` | 公共 | 返回 `lvgl_display` 句柄，供 `ESP3DXUi` 使用 |
| `get_lvgl_lock()` | 公共 | 返回 `&lvgl_api_lock`，用于线程安全的 LVGL 访问 |
| `get_touch_indev()` | 公共 | 返回 `touch_indev` 句柄 |
| `board_get_name()` | 公共 | 返回开发板名称字符串（`BOARD_NAME_STR`） |
| `board_get_version()` | 公共 | 返回开发板版本字符串（`BOARD_VERSION_STR`） |

### 4.2 `control_event.h`

定义 `control_event_t` 结构 —— 所有硬件事件通过 LVGL 事件系统分发的通用载荷。

```c
typedef struct {
    lv_indev_t        *indev;           // LVGL input device that generated the event
    uint32_t           btn_id;          // Button / control index
    lv_indev_type_t    type;            // LVGL indev type (pointer, button, encoder…)
    control_family_t   family_id;       // Which hardware family generated the event
    int32_t            steps;           // Encoder step count (signed)
    uint32_t           press_duration;  // How long the control was held (ms)
} control_event_t;
```

由于该开发板上所有物理控制 GPIO 均为 `GPIO_NUM_NC`，因此 `CONTROL_FAMILY_BUTTONS`、`CONTROL_FAMILY_SWITCH`、`CONTROL_FAMILY_ENCODER` 和 `CONTROL_FAMILY_POTENTIOMETER` 的 `control_event_t` 事件仅由上层 UI 中模拟的虚拟控件产生。

### 4.3 `control_types.c`

声明并注册了三个自定义 LVGL 事件码，它们超出内置事件集合。这些事件码在 `control_events_init()` 中通过 `lv_event_register_id()` 分配真实 ID，而 `control_events_init()` 由 `board_init()` 在其流程末尾调用 —— 即 `lv_init()` 运行之后。

| 事件 | 用途 |
|-------|---------|
| `LV_EVENT_SWITCH_PRESSED` | 物理 4 档开关被拨到新的档位 |
| `LV_EVENT_SWITCH_RELEASED` | 物理 4 档开关被释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 模拟电位器的值发生变化 |

三者均初始化为哨兵值 `LV_EVENT_ALL`，只有在 `control_events_init()` 运行之后才会收到有效的 ID。发送或接收这些事件的代码不得在 `board_init()` 完成之前调用。

### 4.4 配置头文件

所有硬件常量都被拆分到专门的 `*_def.h` 头文件中，使 `board_init.c` 不含任何魔数。

| 头文件 | 内容 |
|--------|---------|
| `board_config.h` | 所有 GPIO 分配、像素时钟频率、显示分辨率、I²C 引脚与频率、SD 引脚 —— 本开发板唯一权威的引脚映射 |
| `tasks_def.h` | FreeRTOS 任务栈大小、核心亲和性、优先级、`LVGL_TICK_PERIOD_MS` |
| `disp_st7262_def.h` | 由 `board_config.h` 接线的完整 `disp_st7262_config_t`，包括 RGB 时序参数 |
| `touch_gt911_def.h` | 由 `board_config.h` 接线的完整 `touch_gt911_config_t`，包括轴交换/镜像标志 |
| `disp_backlight_def.h` | 由 `board_config.h` 接线的 `backlight_config_t`，PWM 定时器/通道/频率/分辨率 |

---

## 5. 初始化流程

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BSP as board_init()
    participant AM  as activity_manager
    participant BL  as 背光
    participant DSP as disp_st7262_configure()
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c_init()
    participant CH4 as io_ch422g_configure()
    participant GT9 as touch_gt911_configure()
    participant LVG as init_lvgl()
    participant CTRL as control_events_init()

    App->>BSP: board_init()
    BSP->>AM: activity_manager_init()
    AM-->>BSP: ESP_OK

    BSP->>BL: backlight_configure(&backlight_cfg)
    BL-->>BSP: ESP_OK
    BSP->>BL: backlight_set(0)   ← 初始化期间关闭屏幕

    BSP->>DSP: disp_st7262_configure(&config, &disp_panel)
    DSP-->>BSP: disp_panel 句柄

    BSP->>TC: init_touch_controller()
    TC->>I2C: bus_i2c_init(I2C_PORT_IDX, SDA, SCL, freq)
    I2C-->>TC: ESP_OK
    TC->>CH4: io_ch422g_configure() ← EXIO3 低电平：SD 片选有效
    CH4-->>TC: ESP_OK
    TC->>GT9: touch_gt911_configure(&config)
    GT9-->>TC: ESP_OK
    TC-->>BSP: ESP_OK

    BSP->>LVG: init_lvgl()
    LVG->>LVG: lv_init()
    LVG->>LVG: xSemaphoreCreateBinary × 2
    LVG->>LVG: 注册 disp_on_vsync_event 回调
    LVG->>LVG: lv_display_create(800, 480)
    LVG->>LVG: heap_caps_malloc(SPIRAM) - buf1 [+ buf2]
    LVG->>LVG: lv_display_set_buffers / flush_cb / color_format
    LVG->>LVG: esp_timer_start_periodic (lvgl_tick)
    LVG->>LVG: lv_indev_create(POINTER) → touch_read_cb，10 毫秒周期
    LVG-->>BSP: ESP_OK

    BSP->>BL: backlight_set(DEFAULT_LEVEL_PCT) ← 点亮屏幕
    BSP->>CTRL: control_events_init()
    CTRL-->>BSP: 事件 ID 已注册
    BSP-->>App: ESP_OK
```

---

## 6. 显示子系统

### 6.1 RGB 并行流水线

ST7262 面板通过 ESP32-S3 的 RGB 并行接口驱动。与像素传输完全由软件控制的 SPI 面板不同，RGB DMA 引擎从帧缓冲区中连续扫描输出像素数据。从 LVGL 到面板的 BSP 流水线为：

```mermaid
flowchart TD
    A["LVGL 渲染局部区域\n（核心 1 - LVGL 任务）"]
    B["调用 lvgl_flush_cb()\n传入区域矩形 + px_map"]
    C{"ESP3D_SNAPSHOT_FEATURE？"}
    D["将像素写入快照文件\n（通过 fwrite 按 120 字节块写入）"]
    E{"DISPLAY_SWAP_COLOR_FLAG？"}
    F["lv_draw_sw_rgb565_swap()\n就地交换 R/B 字节顺序"]
    G["xSemaphoreGive(sem_gui_ready)\n向 VSYNC 中断服务程序发出就绪信号"]
    H["xSemaphoreTake(sem_vsync_end, MAX)\n阻塞直到 VSYNC 触发"]
    I["esp_lcd_panel_draw_bitmap()\n将缓冲区推送到面板 DMA"]
    J["lv_display_flush_ready()\n通知 LVGL - 渲染下一个区域"]
    K["disp_on_vsync_event() [ISR]\nxSemaphoreTake(sem_gui_ready)\nxSemaphoreGive(sem_vsync_end)"]

    A --> B --> C
    C -- 是 --> D --> E
    C -- 否  --> E
    E -- 是 --> F --> G
    E -- 否  --> G
    G --> H
    K -.->|在安全的 VSYNC 边界处解除阻塞| H
    H --> I --> J
```

### 6.2 VSYNC 同步

ESP32-S3 上的 RGB 面板从单个共享帧缓冲区中流式输出像素数据。如果 LVGL 在某条扫描线正在输出时写入新的像素，就会出现画面撕裂。BSP 通过一对二值信号量来避免这个问题：

| 信号量 | 方向 | 作用 |
|-----------|-----------|------|
| `sem_gui_ready` | flush → ISR | 表示 LVGL 缓冲区中已有新数据，准备好进行 DMA 传输 |
| `sem_vsync_end` | ISR → flush | 表示 VSYNC 消隐窗口已打开——此时可以安全传输 |

`lvgl_flush_cb` 释放 `sem_gui_ready`，然后阻塞等待 `sem_vsync_end`。VSYNC 中断服务程序（`disp_on_vsync_event`）获取 `sem_gui_ready` 并释放 `sem_vsync_end`，恰好在消隐窗口期间放行 flush 操作。这样可以确保每次 DMA 传输都在扫描线边界处开始。

> **ISR 约束：** `disp_on_vsync_event` 在中断上下文中运行。它使用 `xSemaphoreTakeFromISR` / `xSemaphoreGiveFromISR`，并返回 `high_task_awoken` 标志，以便 FreeRTOS 在有更高优先级任务被解除阻塞时重新调度。

### 6.3 LVGL 绘制缓冲区

两个绘制缓冲区都从 SPIRAM 分配（`MALLOC_CAP_SPIRAM`），以便把稀缺的内部 DRAM 留给 FreeRTOS 栈和 LVGL 对象堆。

| 构建标志 | 缓冲区数量 | 行为 |
|------------|-------------|-----------|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × `DISP_BUF_SIZE_BYTES` | 单缓冲区——更简单，PSRAM 占用更低 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × `DISP_BUF_SIZE_BYTES` | 双缓冲区——DMA 活动进行时 LVGL 可以渲染下一个区域 |

两个缓冲区都使用 `LV_DISPLAY_RENDER_MODE_PARTIAL`。LVGL 将屏幕划分为若干水平条带，并为每个条带调用一次 `lvgl_flush_cb`。

### 6.4 快照支持

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb` 会为每个已渲染的条带把像素数据写入已打开的文件（`g_snapshot.file`），从而累积成一幅全屏的原始 RGB565 截图。截图使用 120 字节的数据块，以符合 ESP32-S3 的 DMA 与栈限制。当 `captured_pixels >= expected_pixels` 时，快照被标记为完成。

---

## 7. 触摸子系统

### 7.1 GT911 配置

GT911 通过 `touch_gt911_configure()` 初始化，使用 `touch_gt911_def.h` 中针对该开发板的配置。GT911 的原生坐标范围可能与 800 × 480 面板不同；`touch_read_cb` 在读取时进行归一化：

```c
x_px = raw_x × DISPLAY_WIDTH_PX  / touch_gt911_get_x_max();
y_px = raw_y × DISPLAY_HEIGHT_PX / touch_gt911_get_y_max();
```

LVGL 的 indev 读取定时器周期设为 **10 ms**，以保证触摸跟踪的响应性。

### 7.2 触摸回调与活动管理器

```mermaid
flowchart TD
    T1["LVGL indev 定时器触发（10 ms）"]
    T2["调用 touch_read_cb()"]
    T3["touch_gt911_read() → touch_data"]
    T4{"是否按下？"}
    T5{"首次按下（last_pressed_state == false）？"}
    T6["activity_process_event()"]
    T7{"屏幕此前处于空闲？\n（唤醒时返回 false）"}
    T8["将 touch_consumed_for_wakeup 标记为 true\n向 LVGL 报告 RELEASED\n（抑制唤醒触摸）"]
    T9["保存映射后的 x/y\n向 LVGL 报告 PRESSED"]
    T10{"touch_consumed_for_wakeup？"}
    T11["报告 RELEASED（唤醒周期内\n忽略拖动）"]
    T12["更新 x/y，报告 PRESSED\n（继续拖动）"]
    T13["释放：activity_process_event()\n向 LVGL 报告 RELEASED"]
    T14["释放：唤醒周期结束\n重置 touch_consumed_for_wakeup"]

    T1 --> T2 --> T3 --> T4
    T4 -- 否 --> T13 & T14
    T4 -- 是 --> T5
    T5 -- yes (新按下) --> T6
    T5 -- no (按住) --> T10
    T6 --> T7
    T7 -- yes (唤醒屏幕) --> T8
    T7 -- no (屏幕已激活) --> T9
    T10 -- 是 --> T11
    T10 -- 否 --> T12
```

**唤醒隔离：** 空闲之后的第一次触摸会唤醒屏幕，但不会传递给 LVGL 控件。`touch_consumed_for_wakeup` 标志可防止唤醒屏幕的那次手势意外触发按钮或菜单项。在同一次按下-释放周期内的后续触摸事件也会被抑制，直到手指抬起。

---

## 8. SD 卡与 IO 扩展器集成

本开发板上 SD 卡的片选信号（`SD_CS`）没有直接连接到 ESP32-S3 的 GPIO，而是接到 CH422G I²C IO 扩展器的 **EXIO3** 上。当启用 `ESP3D_SD_CARD_FEATURE` 时，该扩展器会在 `init_touch_controller()` 中完成初始化，并与刚为 GT911 打开的 I²C 总线共用同一条总线。

```mermaid
sequenceDiagram
    participant TC  as init_touch_controller()
    participant I2C as bus_i2c
    participant CH4 as io_ch422g
    participant GT9 as touch_gt911
    participant SD  as SD 卡（SPI）

    TC->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>TC: ESP_OK  ← 共享总线已就绪

    TC->>CH4: io_ch422g_configure(CH422G_INITIAL_OUTPUT = 0x26)
    Note over CH4: EXIO3 = LOW  →  SD CS 已置为有效（卡已选中）
    CH4-->>TC: ESP_OK

    TC->>GT9: touch_gt911_configure()
    GT9-->>TC: ESP_OK

    Note over SD: SD 卡通过 EXIO3 被永久选中
    Note over SD: SPI2_HOST 上没有其他设备 - CS 永远不需要翻转
```

### CH422G 输出映射

```
CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)  →  0x26

Bit 1 (EXIO1) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 2 (EXIO2) = 1  → Touch/LCD reset — HIGH  (no active reset pulse)
Bit 3 (EXIO3) = 0  → SD CS           — LOW   (card permanently selected)
Bit 5 (EXIO5) = 1  → Reserved        — HIGH
```

> **重要：** 该常量必须在 `board_init.c` 与工厂应用的 `main.c` 之间保持一致。任何不一致都会使 SD 卡始终处于未选中状态，SD 挂载将失败。

---

## 9. 文件系统访问像素时钟补丁

在配备 RGB 并行显示屏的开发板上，SD/flash SPI DMA 与 RGB 像素时钟信号同时工作可能产生电气干扰，从而破坏 RGB 帧缓冲区或产生 SPI 错误。BSP 通过 `ESP3D_PATCH_FS_ACCESS_RELEASE` 门控实现了一个像素时钟节流机制。

```mermaid
sequenceDiagram
    participant FS  as Filesystem Layer\n(ESP3DFlash::accessFS / ESP3DSd::accessFS)
    participant BSP as BSP
    participant RGB as esp_lcd_rgb_panel

    FS->>BSP: bsp_accessFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← 面板在较低时钟下重新同步
    BSP-->>FS: ESP_OK

    FS->>FS: SD / 闪存读取或写入

    FS->>BSP: bsp_releaseFs()
    BSP->>RGB: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)  ← 面板在正常时钟下重新同步
    BSP-->>FS: ESP_OK
```

两个函数都会对 `NULL` 面板句柄做保护——如果显示屏尚未初始化，它们会立即返回 `ESP_OK`，因此文件系统层可以无条件地调用它们。

> 有关底层 RGB 驱动架构以及文件系统时钟补丁原理的完整说明，请参阅 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 10. 自定义控制事件

`control_types.c` 注册了三个板级自定义 LVGL 事件码。它们使上层应用能够通过标准的 LVGL `lv_event_send()` / `lv_obj_add_event_cb()` API 分发硬件输入事件，即使这些输入类型在 LVGL 中没有对应的内置事件。

| 全局变量 | 用途 |
|----------------|---------|
| `LV_EVENT_SWITCH_PRESSED` | 当 4 档开关切换到新位置时分发 |
| `LV_EVENT_SWITCH_RELEASED` | 当开关释放时分发 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 当模拟电位器的数值变化时分发 |

这三个事件在文件作用域内均初始化为 `LV_EVENT_ALL`（无效哨兵值），并在调用 `control_events_init()` 时通过 `lv_event_register_id()` 获得有效 ID。该函数在 `board_init()` 的末尾调用，此时 `init_lvgl()` 内部的 `lv_init()` 已经运行完毕。

由于该开发板没有物理开关、编码器或电位器，这些事件仅为与共享的上层代码保持 API 兼容性而定义，不会由任何硬件中断产生。

---

## 11. 公共 API

以下所有符号均在 `board_init.h` 中声明。

### `board_init()`

```c
esp_err_t board_init(void);
```

顶层板级初始化。按依赖顺序编排完整的硬件启动流程。在使用任何 LVGL 或硬件 API 之前必须调用一次。

成功时返回 `ESP_OK`，否则返回第一个失败子系统的错误码。

---

### `bsp_accessFs()`

```c
esp_err_t bsp_accessFs(void);
```

将 RGB 像素时钟限流到 `DISPLAY_PATCH_FS_FREQ_HZ`，并在文件系统操作前等待 `DISPLAY_PATCH_FS_DELAY_MS`。由 `ESP3DFlash::accessFS()` 和 `ESP3DSd::accessFS()` 调用。

仅在启用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 时编译。如果 `disp_panel` 为 `NULL`，则立即返回 `ESP_OK`。

---

### `bsp_releaseFs()`

```c
esp_err_t bsp_releaseFs(void);
```

在文件系统操作完成后，将 RGB 像素时钟恢复为 `DISPLAY_PCLK_FREQ_HZ`。必须与每一次 `bsp_accessFs()` 调用配对使用。

仅在启用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 时才会编译。

---

### `get_lvgl_display()`

```c
lv_display_t *get_lvgl_display(void);
```

返回在 `board_init()` 期间创建的 LVGL 显示句柄。供 [UI 框架](UI_Framework_and_Screens.md) 中的 `tft_ui_task` 使用。当 `ESP3D_DISPLAY_FEATURE` 被禁用时返回 `NULL`。

---

### `get_lvgl_lock()`

```c
_lock_t *get_lvgl_lock(void);
```

返回指向 LVGL API 互斥锁的指针。UI 任务会在所有 `lv_*` API 调用前后获取该锁，以防其他任务并发访问。当 `ESP3D_DISPLAY_FEATURE` 被禁用时返回 `NULL`。

---

### `get_touch_indev()`

```c
lv_indev_t *get_touch_indev(void);
```

返回 LVGL 触摸输入设备句柄。仅在启用 `ESP3D_TOUCH_FEATURE` 时编译。

---

### `board_get_name()` / `board_get_version()`

```c
const char *board_get_name(void);
const char *board_get_version(void);
```

返回 `board_config.h` 中定义的开发板标识字符串。用于日志输出和系统信息屏幕。

---

### `control_events_init()`

```c
void control_events_init(void);
```

注册三个自定义 LVGL 事件 ID。由 `board_init()` 自动调用——请勿直接调用。

---

## 12. 编译时功能标志

| 标志 | 启用时的效果 |
|------|---------------------|
| `ESP3D_DISPLAY_FEATURE` | 启用完整的显示 + LVGL 管线 |
| `ESP3D_TOUCH_FEATURE` | 启用 GT911 初始化、`lv_indev` 注册和 `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 启用通过 `disp_backlight` 的 PWM 背光控制 |
| `ESP3D_SD_CARD_FEATURE` | 启用 CH422G 初始化和 SD CS 置位（EXIO3 低电平） |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 启用文件系统 I/O 期间的像素时钟节流 |
| `ESP3D_SNAPSHOT_FEATURE` | 启用在刷新期间将像素捕获到 SD 文件 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 为 LVGL 分配第二个 SPIRAM 绘制缓冲区 |
| `DISPLAY_SWAP_COLOR_FLAG` | 在 `lvgl_flush_cb` 中增加一次 RGB565 字节交换处理 |

---

## 13. 同级模块与参考

### 本开发板的其他 BSP 子模块

| 子模块 | 文档 | 用途 |
|------------|--------------|---------|
| 工厂应用 | [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) | 恢复分区：OTA 刷写、UI 资源更新、触摸导航菜单 |
| 构建脚本 | [esp32s3_8048_touch_lcd_7_build_scripts](esp32s3_8048_touch_lcd_7_build_scripts.md) | 变体矩阵、构建自动化、资源生成 |

### 相关 BSP 模块（相同 RGB 管线）

| 开发板 | 显示屏 | 面板 | CH422G | FS 补丁 | 文档 |
|-------|---------|-------|--------|----------|-----|
| **esp32s3_8048_touch_lcd_7** | 7" 800×480 | ST7262 | **是** | 是 | *（本文档）* |
| esp32s3_8048s043c | 4.3" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s043c](esp32s3_8048s043c.md) |
| esp32s3_8048s050c | 5" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s050c](esp32s3_8048s050c.md) |
| esp32s3_8048s070c | 7" 800×480 | ST7262 | 是 | 是 | [esp32s3_8048s070c](esp32s3_8048s070c.md) |
| esp32s3_4827s043c | 4.3" 480×272 | ILI9485 | 否 | 是 | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) |

> **与 `esp32s3_8048s043c/050c/070c` 的关键区别：** 那些开发板通过直接 GPIO 路由 SD CS。本开发板通过 CH422G EXIO3 路由，因此需要在任何 SD 访问之前初始化 I²C 扩展器，并在应用程序的整个生命周期内保持 CS 置位。

### 上游使用者

| 使用者 | 使用本 BSP 的 |
|----------|-------------------|
| [UI 框架](UI_Framework_and_Screens.md) — `esp3d_x_ui.cpp` | `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` |
| [存储层](Storage_and_Configuration.md) — `ESP3DFlash`、`ESP3DSd` | `bsp_accessFs()`、`bsp_releaseFs()` |
| [核心平台](Core_Platform_and_Infrastructure.md) — `main.cpp` | `board_init()`、`board_get_name()`、`board_get_version()` |

### 交叉引用

- 本 BSP 使用的**硬件驱动**：[Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md)
- **显示驱动架构**（RGB 并行、方向、FS 补丁原理）：[`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- **LVGL 约束与 UI 任务模型**：[`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- **内存约束**（SPIRAM 使用、DRAM 预算）：[`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)

---

## a14：LVGL 9.6 的 `lv_conf.h`

`components/bsp/lv_conf.h` 已从 LVGL 9.6.0 模板（`Configuration file for v9.6.0`）重新生成，且 sdkconfig 文件设置了 `CONFIG_LV_CONF_SKIP=n`，因此该文件实际被使用（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。项目值被保留（`LV_MEM_SIZE` 48 KB、监视器位置），`LV_USE_COLOR_FILTER` 为 0（未使用颜色滤镜：按下反馈使用更深的局部样式，见 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 不再在文件中设置：LVGL 采用 `CONFIG_LV_COLOR_DEPTH`，默认为 16。
