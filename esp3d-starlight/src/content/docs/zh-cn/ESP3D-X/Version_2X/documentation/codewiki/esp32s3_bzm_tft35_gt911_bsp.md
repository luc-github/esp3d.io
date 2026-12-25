---
title: "esp32s3_bzm_tft35_gt911_bsp"
---

# esp32s3_bzm_tft35_gt911_bsp

**ESP32-S3 BZM TFT 3.5″** 开发板的板级支持包（BSP），它将 ST7796 驱动的 SPI 显示屏与 GT911 电容触摸控制器组合在一起。该 BSP 把底层硬件驱动与 LVGL 及 ESP3D 应用层衔接起来，并附带一个独立的出厂应用和一套基于 Python 的构建变体系统。

---

## 目录

1. [硬件概述](#1-硬件概述)
2. [模块结构](#2-模块结构)
3. [架构](#3-架构)
4. [BSP 组件参考](#4-bsp-组件参考)
   - 4.1 [board_init()](#41-board_init)
   - 4.2 [显示子系统](#42-显示子系统)
   - 4.3 [触摸子系统](#43-触摸子系统)
   - 4.4 [控制事件系统](#44-控制事件系统)
5. [初始化流程](#5-初始化流程)
6. [数据流](#6-数据流)
7. [出厂应用](#7-工厂应用)
8. [构建系统](#8-构建系统)
9. [配置参考](#9-配置参考)
10. [与应用层的集成](#10-与应用层的集成)
11. [相关模块](#11-相关模块)

---

## 1. 硬件概述

| 属性 | 取值 |
|---|---|
| MCU | ESP32-S3（WROOM 模块） |
| 显示控制器 | ST7796 |
| 显示接口 | SPI（带 DMA 的硬件 SPI） |
| 显示色彩格式 | RGB565（16 位） |
| 触摸控制器 | GT911 |
| 触摸接口 | I2C |
| SD 卡接口 | SPI |
| 背光控制 | GPIO（可选：通过 LEDC 实现 PWM） |
| 编码器 | 通过 ESP32-S3 PCNT 的正交编码（可选） |
| 按键 | 最多 3 个，低电平有效 |
| 蜂鸣器 | GPIO 驱动的无源蜂鸣器 |

该开发板配备一块 3.5″ TFT 屏幕，支持电容多点触摸。与同系列中的电阻触摸开发板不同（参见 [esp32_3248s035r](esp32_3248s035r_bsp.md)），GT911 无需校准——坐标可直接通过 I2C 从控制器读取。

---

## 2. 模块结构

```
boards/esp32s3_bzm_tft35_gt911/
├── components/
│   └── bsp/                          ← BSP component (runtime firmware)
│       ├── board_init.c              ← Master HW + LVGL initialization
│       ├── board_init.h
│       ├── board_config.h            ← Pin assignments & display constants
│       ├── control_event.h           ← control_event_t definition
│       ├── control_types.c           ← Custom LVGL event registration
│       ├── control_types.h
│       ├── tasks_def.h               ← FreeRTOS task priorities/stack sizes
│       ├── disp_st7796_spi_def.h     ← ST7796 SPI config instance
│       ├── touch_gt911_def.h         ← GT911 I2C config instance
│       └── disp_backlight_def.h      ← Backlight config instance
├── Factory/
│   ├── bootloader_components/
│   │   └── custom_bootloader/
│   │       └── hooks.c               ← Factory bootloader hooks
│   ├── custom_bootloader/
│   │   └── hooks.c                   ← OTA-backup bootloader hooks
│   ├── main/
│   │   ├── main.c                    ← Factory app entry point
│   │   ├── st7796.c / .h             ← Bare-metal ST7796 driver
│   │   ├── touch.c / touch.h         ← GT911 wrapper (factory context)
│   │   ├── gfx.c / .h               ← Software framebuffer & primitives
│   │   ├── buttons.c / .h            ← GPIO button driver
│   │   ├── buzzer.c / .h             ← Passive buzzer driver
│   │   ├── encoder.c / .h            ← Quadrature encoder (PCNT)
│   │   ├── sdcard.c / .h             ← SPI SD card (FAT)
│   │   └── factory_log.h             ← Factory logging control
│   └── tools/
│       ├── flash_all.py              ← Flash complete image set
│       └── flash_factory.py          ← Flash factory app only
└── build_scripts/
    ├── build_one.py                  ← Single-variant build entry
    ├── common.py                     ← Shared build helpers
    └── variants.py                   ← Firmware variant definitions
```

---

## 3. 架构

### 3.1 组件依赖关系图

```mermaid
graph TD
    subgraph Application["应用层"]
        APP["ESP3DX / UIManager<br/>（主固件）"]
    end

    subgraph BSP["BSP 组件<br/>boards/esp32s3_bzm_tft35_gt911/components/bsp"]
        BI["board_init.c<br/>board_init()"]
        CE["control_event.h<br/>control_event_t"]
        CT["control_types.c<br/>control_events_init()"]
    end

    subgraph HW_Drivers["硬件驱动<br/>hardware/common/drivers"]
        ST7796["disp_st7796_spi<br/>ST7796 SPI 面板"]
        GT911["touch_gt911<br/>GT911 I2C 触摸"]
        BL["disp_backlight<br/>背光控制"]
        I2C["bus_i2c<br/>共享 I2C 总线"]
    end

    subgraph LVGL_Stack["LVGL 技术栈"]
        LVGL["LVGL 核心<br/>lv_init / lv_display"]
        INDEV["lv_indev<br/>触摸输入设备"]
    end

    subgraph System["ESP3D 服务"]
        ACT["activity_manager<br/>唤醒检测"]
        SNAP["esp3d_snapshot<br/>屏幕截图"]
    end

    APP -->|board_init| BI
    APP -->|get_lvgl_display| BI
    APP -->|get_lvgl_lock| BI
    BI -->|st7796_spi_configure| ST7796
    BI -->|bus_i2c_init| I2C
    BI -->|touch_gt911_configure| GT911
    BI -->|backlight_configure| BL
    I2C --> GT911
    BI -->|lv_init, lv_display_create| LVGL
    BI -->|lv_indev_create| INDEV
    INDEV -->|touch_read_cb| GT911
    LVGL -->|lvgl_flush_cb| ST7796
    ST7796 -->|notify_lvgl_flush_ready| LVGL
    BI --> ACT
    BI --> SNAP
    BI -->|control_events_init| CT
    CT --> CE
```

### 3.2 运行时任务模型

```mermaid
graph LR
    subgraph Core0["核心 0 - 网络与 CNC"]
        NET["网络 / 串口任务"]
        GH["GCode 主机任务"]
    end

    subgraph Core1["核心 1 - UI（LVGL）"]
        UI["tft_ui_task<br/>lv_task_handler()"]
        TICK["esp_timer<br/>increase_lvgl_tick()"]
    end

    TICK -- "lv_tick_inc() 每 LVGL_TICK_PERIOD_MS 执行一次" --> UI
    UI -- "lvgl_flush_cb" --> DISP["ST7796 显示屏<br/>（SPI + DMA）"]
    DISP -- "notify_lvgl_flush_ready<br/>（中断回调）" --> UI
    UI -- "touch_read_cb<br/>（10 毫秒轮询）" --> TOUCH["GT911 触摸<br/>（I2C）"]
```

LVGL **必须**完全运行在 Core 1 上。任何调用 LVGL API 的 Core 0 代码都必须持有 `_lock_t lvgl_api_lock` 互斥锁（由 `get_lvgl_lock()` 返回）。

---

## 4. BSP 组件参考

### 4.1 `board_init()`

**文件：** `boards/esp32s3_bzm_tft35_gt911/components/bsp/board_init.c`

顶层硬件初始化。在 UI 任务启动前由 `ESP3DX::begin()` 调用一次。

```c
esp_err_t board_init(void);
```

**操作顺序：**

1. `activity_manager_init()` — 初始化无活动/唤醒跟踪器
2. *（如果定义了 `ESP3D_BRIGHTNESS_CONTROL_FEATURE`）* `backlight_configure()` + `backlight_set(0)` — 初始化期间关闭背光
3. `st7796_spi_configure()` — 配置 SPI 总线和 ST7796 面板
4. `init_touch_controller()` — 配置 I2C 总线和 GT911
5. `init_lvgl()` — 创建 LVGL 显示器、分配绘制缓冲区、启动 tick 定时器、注册 flush 和 indev 回调
6. `control_events_init()` — 注册自定义 LVGL 事件 ID

成功时返回 `ESP_OK`；第一个失败的步骤会立即返回其 `esp_err_t`。

**访问函数**（由 `ESP3DXUi` 使用）：

| 函数 | 返回值 |
|---|---|
| `get_lvgl_display()` | `lv_display_t*` — 当前活动的 LVGL 显示器句柄 |
| `get_lvgl_lock()` | `_lock_t*` — 用于从其他核心访问 LVGL API 的互斥锁 |
| `get_touch_indev()` | `lv_indev_t*` — LVGL 触摸输入设备 |

---

### 4.2 显示子系统

#### 驱动：SPI 上的 ST7796

ST7796 面板由共享的 `disp_st7796_spi` 驱动初始化（见 [display_drivers_spi](display_drivers_spi.md)）。配置由 `disp_st7796_spi_def.h` 提供（`spi_st7796_config_t` 的开发板专用引脚/时序实例）。

| 参数 | 说明 |
|---|---|
| `spi_bus.host` | SPI 主机索引（`SPI2_HOST` 或 `SPI3_HOST`） |
| `spi_bus.mosi/miso/sclk/cs/dc/rst` | GPIO 引脚分配 |
| `spi_bus.clock_speed_hz` | SPI 时钟（通常为 40–80 MHz） |
| `display.width / height` | 面板分辨率 |
| `display.orientation` | 映射到 MADCTL 寄存器的旋转方向 |
| `interface.swap_color_bytes` | 用于 DMA 对齐的 RGB565 字节交换 |

#### LVGL 绘制缓冲区

缓冲区从**支持 DMA 的 DRAM**（`MALLOC_CAP_DMA`）分配：

```
draw_buf_size = DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × sizeof(lv_color16_t)
```

双缓冲由 `DISPLAY_USE_DOUBLE_BUFFER_FLAG` 控制。启用后，会在 `lvgl_buf1` 之外再分配 `lvgl_buf2`，使 DMA 传输可以与下一次渲染过程重叠进行。

#### `lvgl_flush_cb()`

当有脏区需要推送到屏幕时，由 LVGL 调用：

```c
static void lvgl_flush_cb(lv_display_t *disp, const lv_area_t *area, uint8_t *px_map);
```

1. *（若启用 `ESP3D_SNAPSHOT_FEATURE`）* 以 120 字节为单位，将像素数据捕获到 `g_snapshot` 中已打开的 `FILE*`
2. *（若启用 `DISPLAY_SWAP_COLOR_FLAG`）* 通过 `lv_draw_sw_rgb565_swap()` 就地交换 RGB565 缓冲区的字节序
3. 调用 `esp_lcd_panel_draw_bitmap()`，通过 SPI/DMA 推送该矩形区域

#### `notify_lvgl_flush_ready()`

注册为 `esp_lcd_panel_io_callbacks_t.on_color_trans_done`。在 SPI DMA 传输完成时触发，并调用 `lv_display_flush_ready()` 解除 LVGL 的阻塞。

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx);
```

#### `increase_lvgl_tick()`

周期性的 `esp_timer` 回调，用于推进 LVGL 时间基准：

```c
static void increase_lvgl_tick(void *arg);  // calls lv_tick_inc(LVGL_TICK_PERIOD_MS)
```

周期：`LVGL_TICK_PERIOD_MS` 毫秒（在 `tasks_def.h` 中定义）。

---

### 4.3 触摸子系统

由 `ESP3D_TOUCH_FEATURE` 控制。禁用时，所有触摸相关符号都会被省略。

#### 驱动：基于 I2C 的 GT911

GT911 是一款电容式多点触摸控制器。LVGL 只使用第一个触摸点。配置由 `touch_gt911_def.h` 提供（`touch_gt911_config_t` 的开发板专用实例）。

| 字段 | 说明 |
|---|---|
| `i2c_addr[3]` | 候选 I2C 地址（0x5D / 0x14），以 0 结尾 |
| `i2c_port` | I2C 端口索引 |
| `i2c_clk_speed` | I2C 频率（通常为 400 kHz） |
| `rst_pin / int_pin` | 复位和中断 GPIO 引脚 |
| `swap_xy / invert_x / invert_y` | 坐标方向校正 |
| `x_max / y_max` | 0 = 从设备寄存器自动检测 |

#### `init_touch_controller()`

```c
static esp_err_t init_touch_controller(void);
```

1. `bus_i2c_init()` —— 初始化共享的 I2C 总线
2. `touch_gt911_configure()` —— 配置 GT911 并验证 I2C 通信

#### `touch_read_cb()`

注册为 LVGL 输入设备的读取回调。每 **10 ms** 调用一次（通过 `lv_timer_set_period` 配置）。

```c
static void touch_read_cb(lv_indev_t *indev, lv_indev_data_t *data);
```

**唤醒逻辑：** 屏幕空闲之后的第一个触摸事件会被转发给 `activity_process_event()`。如果活动管理器指示发生了唤醒转换，该触摸就会被*消耗*——它会重置空闲计时器，但**不会**向 LVGL 派发按下事件。这样可以防止屏幕唤醒后一次误触触发界面操作。

```mermaid
flowchart TD
    A["调用了 touch_read_cb"] --> B{"touch_data.is_pressed?"}
    B -- 否 --> C{"之前是否已按下？"}
    C -- 是 --> D{"是否已消费\n用于唤醒？"}
    D -- 是 --> E["清除唤醒标志\n日志：忽略释放"]
    D -- 否 --> F["activity_process_event()\n日志：已释放"]
    E --> G["data->state = RELEASED"]
    F --> G
    C -- 否 --> G
    B -- 是 --> H{"首次按下\n（之前未按下）？"}
    H -- 是 --> I["activity_process_event()"]
    I --> J{"返回 true\n（已处于活动状态）？"}
    J -- 是 --> K["data->state = PRESSED\n转发坐标"]
    J -- 否 --> L["consumed_for_wakeup = true\ndata->state = RELEASED\n日志：consumed"]
    H -- 否 --> M{"consumed_for_wakeup？"}
    M -- 否 --> K
    M -- 是 --> G
```

---

### 4.4 控制事件系统

**文件：**
- `control_event.h` —— `control_event_t` 结构体
- `control_types.c` —— `control_events_init()` 与自定义事件 ID

#### `control_event_t`

统一的自定义 LVGL 控件事件所传递的结构体：

```c
typedef struct {
    lv_indev_t      *indev;          // Source input device
    uint32_t         btn_id;         // Button / switch ID
    lv_indev_type_t  type;           // POINTER, ENCODER, BUTTON, …
    control_family_t family_id;      // SWITCH, ENCODER, POTENTIOMETER, …
    int32_t          steps;          // Encoder step delta
    uint32_t         press_duration; // Duration in ms (buttons)
} control_event_t;
```

#### 自定义 LVGL 事件

在 `lv_init()` 之后注册了三个自定义 LVGL 事件码：

| 全局变量 | 含义 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 物理开关被按下 |
| `LV_EVENT_SWITCH_RELEASED` | 物理开关被释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 模拟电位器数值发生变化 |

这些 ID 由 `lv_event_register_id()` 动态分配，并保存在模块级的 `lv_event_code_t` 全局变量中。本开发板在主 BSP 中未使用编码器或电位器相关路径（这些功能可供将来扩展），但这些事件已预先注册，以便应用层在所有受支持的开发板上都能统一订阅它们。

> **注意：** `control_events_init()` **必须**在 `lv_init()` 之后调用。`board_init()` 保证了这一顺序。

---

## 5. 初始化流程

```mermaid
sequenceDiagram
    participant APP as ESP3DX::begin()
    participant BI as board_init()
    participant ACT as activity_manager
    participant BL as backlight
    participant SPI as ST7796 SPI 驱动程序
    participant I2C as bus_i2c
    participant GT911 as touch_gt911
    participant LVGL as LVGL
    participant TIMER as esp_timer

    APP->>BI: board_init()
    BI->>ACT: activity_manager_init()
    ACT-->>BI: ESP_OK

    BI->>BL: backlight_configure() + backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>SPI: st7796_spi_configure(st7796_default_config)
    SPI-->>BI: ESP_OK + panel_handle + io_handle

    BI->>I2C: bus_i2c_init(port, sda, scl, freq)
    I2C-->>BI: ESP_OK

    BI->>GT911: touch_gt911_configure(config)
    GT911-->>BI: ESP_OK

    BI->>LVGL: lv_init()
    BI->>LVGL: lv_display_create(WIDTH, HEIGHT)
    LVGL-->>BI: lvgl_display

    BI->>BI: heap_caps_malloc(buf1, MALLOC_CAP_DMA)
    BI->>BI: heap_caps_malloc(buf2, MALLOC_CAP_DMA) [如果是双缓冲]

    BI->>LVGL: lv_display_set_buffers(buf1, buf2, size, PARTIAL)
    BI->>LVGL: lv_display_set_flush_cb(lvgl_flush_cb)
    BI->>LVGL: lv_display_set_color_format(RGB565)

    BI->>TIMER: esp_timer_create(increase_lvgl_tick)
    TIMER-->>BI: lvgl_tick_timer
    BI->>TIMER: esp_timer_start_periodic(LVGL_TICK_PERIOD_MS * 1000)

    BI->>SPI: esp_lcd_panel_io_register_event_callbacks(notify_lvgl_flush_ready)
    SPI-->>BI: ESP_OK

    BI->>LVGL: lv_indev_create() + set_type(POINTER) + set_read_cb(touch_read_cb)
    BI->>LVGL: lv_timer_set_period(indev_timer, 10ms)

    BI->>BI: control_events_init()
    BI-->>APP: ESP_OK
```

---

## 6. 数据流

### 6.1 渲染路径（LVGL → 显示屏）

```mermaid
flowchart LR
    subgraph Core1["核心 1"]
        LV["LVGL\nlv_task_handler()"] -- "脏区域" --> FC["lvgl_flush_cb()"]
        FC -- "可选\nRGB565 字节交换" --> FC
        FC -- "可选\n快照写入\n(120 字节块)" --> FILE["闪存/SD 上的 FILE*"]
        FC -- "esp_lcd_panel_draw_bitmap()" --> DMA["SPI DMA 传输"]
    end
    DMA -- "on_color_trans_done 中断服务程序" --> READY["notify_lvgl_flush_ready()\nlv_display_flush_ready()"]
    READY --> LV
    DMA --> PANEL["ST7796 面板\n3.5 英寸 TFT"]
```

### 6.2 触摸输入路径（硬件 → LVGL）

```mermaid
flowchart LR
    FINGER["手指放在玻璃上"] --> GT911["GT911 (I2C)\ntouch_gt911_read()"]
    GT911 --> CB["touch_read_cb()\n每 10 ms"]
    CB -- "活动状态检查" --> ACT["activity_manager\nactivity_process_event()"]
    ACT -- "唤醒：消耗" --> DROP["抑制按下事件"]
    ACT -- "已处于活动状态：传递" --> INDEV["lv_indev_data_t\nstate=PRESSED, x, y"]
    INDEV --> LVGL["LVGL 手势\n与路由"]
```

---

## 7. 工厂应用

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/`

工厂应用是一个**独立的 ESP-IDF 项目**，与主固件分开编译。它直接在硬件上运行，不使用 LVGL，而是通过裸机 SPI 写入驱动显示屏，并使用软件帧缓冲区（`gfx.c`）。

### 7.1 用途

- PCB 组装后的硬件验收测试
- 基于 SD 卡的固件更新流程
- OTA 分区管理（备份/恢复 `otadata`）
- 屏幕快照捕获，用于可视化验证

### 7.2 关键模块

| 模块 | 文件 | 描述 |
|---|---|---|
| 显示 | `st7796.c` | 裸机 SPI 初始化 + 刷新（无 LVGL） |
| 触摸 | `touch.c` / `touch.h` | 返回 `touch_point_t` 的 GT911 封装 |
| 图形 | `gfx.c` | 软件帧缓冲区、图元、快照 |
| 按键 | `buttons.c` | GPIO 低电平有效，`button_is_pressed()` / `button_wait_press()` |
| 编码器 | `encoder.c` | PCNT 正交解码器，GPIO_NUM_NC 保护 |
| 蜂鸣器 | `buzzer.c` | GPIO 无源蜂鸣器，`buzzer_beep_short()` |
| SD 卡 | `sdcard.c` | SPI FAT 挂载/卸载 |
| 主程序 | `main.c` | 菜单系统、OTA、SD 更新、快照 |

### 7.3 工厂显示初始化

`st7796_init()` 执行完整的硬件序列：

1. 配置 DC / RST / 背光 GPIO 输出
2. 初始化 SPI2 总线并在 `TFT_SPI_FREQ_HZ` 挂载设备
3. 通过 RST 引脚硬件复位（低电平 10 ms → 恢复 120 ms）
4. SLPOUT (0x11) + 120 ms
5. MADCTL (0x36) —— 方向取自 `rotation_map[]`
6. COLMOD (0x3A) —— 像素格式 0x55 (RGB565)
7. 正/负伽马曲线 (0xE0 / 0xE1)
8. DISPON (0x29)

`st7796_flush()` 通过轮询式 SPI 以 **4096 字节块**传输像素数据，以遵守 DMA 大小限制。

### 7.4 工厂 bootloader 钩子

存在两层 bootloader 覆盖机制：

| 路径 | 钩子 | 用途 |
|---|---|---|
| `Factory/bootloader_components/custom_bootloader/hooks.c` | `bootloader_before_init` / `bootloader_after_init` | 轻量级钩子框架 |
| `Factory/custom_bootloader/hooks.c` | `backup_and_erase_otadata` + `is_button_pressed` | 检测启动时的按键长按；备份 `otadata` 并将其擦除，以便下次复位时强制进入工厂应用 |

### 7.5 烧录工具

| 脚本 | 描述 |
|---|---|
| `tools/flash_all.py` | 烧录 bootloader + 分区表 + 工厂应用 + 完整固件 |
| `tools/flash_factory.py` | 仅烧录工厂应用分区 |

---

## 8. 构建系统

**位置：** `boards/esp32s3_bzm_tft35_gt911/build_scripts/`

构建系统遵循项目中所有其他开发板的相同模式。

### 8.1 入口点

| 脚本 | 命令行用法 | 描述 |
|---|---|---|
| `build_one.py` | `python build_one.py [--clean]` | 构建单个变体 |
| `build_one.py` | `python build_one.py --check` | CMake 试运行（不编译） |

### 8.2 变体流水线

```mermaid
flowchart TD
    V["variants.py\nmake_variant_args()"] --> CFG["构建配置字典\n{name, cwd, build_dir, cmake}"]
    CFG --> BV["common.py\nbuild_variant()"]
    BV --> CLEAN{"--clean 标志？"}
    CLEAN -- 是 --> RM["clean_build_dir()\nclean installer dir"]
    CLEAN -- 否 --> RES["generate_resources()\nui_resources 分区"]
    RES --> CMAKE["run_cmake_build()"]
    CMAKE --> SIZE["_show_size_report()"]
    SIZE --> ART["copy_factory_artifacts()"]
    ART --> PKG["_package_user_resources_kit()"]
    PKG --> MAP["generate_flash_map()"]
```

`make_variant_args()` 从 `DEFAULT_OFF_CMAKE_ARGS`（所有可选功能均为 OFF）出发，按需启用相应的标志：

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

`check_variant()` 函数执行一次 CMake 配置流程（`run_cmake_check`）而不进行编译——用于在 CI 中无需完整构建即可验证 sdkconfig 与 CMake 逻辑。

---

## 9. 配置参考

### 9.1 显示常量 (`board_config.h`)

| 宏 | 说明 |
|---|---|
| `BOARD_NAME_STR` | 人类可读的开发板名称 |
| `BOARD_VERSION_STR` | 开发板版本字符串 |
| `DISPLAY_WIDTH_PX` | 水平分辨率 |
| `DISPLAY_HEIGHT_PX` | 垂直分辨率 |
| `DISPLAY_BUFFER_LINES_NB` | 每个 LVGL 绘制缓冲区的扫描线数量 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` = 分配两个缓冲区以实现 DMA 重叠 |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` = 在 SPI 传输前对 RGB565 做字节交换 |
| `LVGL_TICK_PERIOD_MS` | LVGL tick 间隔（毫秒） |

### 9.2 触摸常量

| 宏 | 说明 |
|---|---|
| `TOUCH_I2C_PORT_IDX` | I2C 外设索引 |
| `TOUCH_I2C_SDA_PIN` | SDA GPIO |
| `TOUCH_I2C_SCL_PIN` | SCL GPIO |
| `TOUCH_I2C_FREQ_HZ` | I2C 时钟（例如 400000） |
| `TOUCH_RST_PIN` | GT911 复位 GPIO |
| `TOUCH_IRQ_PIN` | GT911 中断 GPIO |
| `TOUCH_SWAP_XY_FLAG` | 在 GT911 配置中镜像 X/Y 轴 |
| `TOUCH_MIRROR_X_FLAG` | 反转 X 坐标 |
| `TOUCH_MIRROR_Y_FLAG` | 反转 Y 坐标 |

### 9.3 功能开关

| 功能宏定义 | 启用后的效果 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 编译显示与 LVGL 初始化路径 |
| `ESP3D_TOUCH_FEATURE` | 编译 GT911 初始化与 `touch_read_cb` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 编译背光配置调用 |
| `ESP3D_SNAPSHOT_FEATURE` | 编译 `lvgl_flush_cb` 中的像素捕获代码块 |

### 9.4 GT911 驱动 (`touch_gt911_config_t`)

完整的字段文档请参见 [touch_drivers](touch_drivers.md)。

BSP 在 `touch_gt911_def.h` 中提供了一个针对该开发板的默认配置实例，引用名为 `touch_gt911_default_config`。

### 9.5 ST7796 SPI 驱动 (`spi_st7796_config_t`)

完整的字段文档请参见 [display_drivers_spi](display_drivers_spi.md)。

BSP 在 `disp_st7796_spi_def.h` 中提供了一个针对该开发板的默认配置实例，引用名为 `st7796_default_config`。

### 9.6 背光驱动 (`backlight_config_t`)

完整的字段文档请参见 [display_drivers_spi](display_drivers_spi.md)。

BSP 在 `disp_backlight_def.h` 中提供了一个针对该开发板的默认配置实例，引用名为 `backlight_cfg`。

---

## 10. 与应用层的集成

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main()"] --> ESP3DX["ESP3DX::begin()"]
    ESP3DX --> BI["board_init()"]
    BI --> DONE["硬件就绪"]
    DONE --> UI_TASK["esp3d_x_ui.cpp\ntft_ui_task() 运行于核心 1"]
    UI_TASK --> ACQ["_lock_acquire(get_lvgl_lock())"]
    ACQ --> LVH["lv_task_handler()"]
    LVH --> REL["_lock_release()"]
    REL --> ACQ
    UI_TASK --> DISPLAY["get_lvgl_display()\n主题初始化、屏幕创建"]
```

UI 任务在每次调用 `lv_task_handler()` 前后都会获取 `get_lvgl_lock()`。Core 0 上任何需要调用 LVGL API 的代码（例如数值观察者）也必须获取同一把锁。这把互斥锁保护了整个 LVGL 调用图。

参见：
- `lvgl_system` — `esp3d_lvgl.cpp`、`lv_timer_pause_all` / `lv_timer_resume_all`
- [ui_core](ui_core.md) — `UIManager`、屏幕管理、主题系统
- [activity_manager](esp3d_activity_manager.md) — 无操作超时、唤醒策略

---

## 11. 相关模块

| 模块 | 文档 | 关系 |
|---|---|---|
| ST7796 / ILI9341 SPI 驱动 | [display_drivers_spi](display_drivers_spi.md) | 本 BSP 使用的硬件显示驱动 |
| GT911 / FT5x06 / XPT2046 触摸驱动 | [touch_drivers](touch_drivers.md) | 本 BSP 使用的硬件触摸驱动 |
| 背光驱动 | [display_drivers_spi](display_drivers_spi.md) | PWM/GPIO 背光控制 |
| I2C 总线驱动 | [communication_bus_drivers](bus_drivers.md) | GT911 共用的 I2C 总线 |
| 活动管理器 | [activity_manager](esp3d_activity_manager.md) | 唤醒 / 无操作检测 |
| LVGL 核心 | `lvgl_system` | 本 BSP 集成的图形引擎 |
| LVGL 显示 | `lvgl_display` | `lv_display_t` 生命周期 |
| LVGL 输入设备 | [input_device](physical_input.md) | `lv_indev_t` 及读取回调 |
| LVGL 事件系统 | `lvgl_event_system` | `control_events_init()` 使用的 `lv_event_register_id()` |
| UI 核心 / UIManager | [ui_core](ui_core.md) | 使用 `get_lvgl_display()` 和 `get_lvgl_lock()` |
| Pibot Pendant v1.0 BSP | [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) | 带编码器和按键的参考 SPI 显示 BSP |
| ESP32 3248S035R BSP | [esp32_3248s035r_bsp](esp32_3248s035r_bsp.md) | 类似的 SPI + ST7796 开发板，配电阻式触摸（XPT2046） |
| ESP32S3 4827S043C BSP | [esp32s3_4827s043c_bsp](esp32s3_4827s043c_bsp.md) | 类似的 ESP32-S3 开发板，配 RGB 并口显示屏和 FT5x06 触摸 |
| 出厂文档 | [docs/Factory](docs/Factory/) | 出厂应用架构和 OTA 引导程序 |
| 显示驱动架构 | [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 与 RGB 面板驱动模式对比 |

## a14：适用于 LVGL 9.6 的 `lv_conf.h`

`components/bsp/lv_conf.h` 已根据 LVGL 9.6.0 模板（`Configuration file for v9.6.0`）重新生成，并且 sdkconfig 文件设置了 `CONFIG_LV_CONF_SKIP=n`，因此该文件确实会被使用（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。项目原有的取值被保留（`LV_MEM_SIZE` 为 48 KB、显示器位置），`LV_USE_COLOR_FILTER` 为 0（未使用颜色滤镜：按下时的反馈效果是一种更深的局部样式，参见 [ui_components.md](ui_components.md)）。`LV_COLOR_DEPTH` 不再在该文件中设置：LVGL 会采用 `CONFIG_LV_COLOR_DEPTH`，默认为 16。
