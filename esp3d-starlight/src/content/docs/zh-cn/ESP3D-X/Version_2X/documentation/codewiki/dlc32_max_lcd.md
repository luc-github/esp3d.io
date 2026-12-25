---
title: "DLC32 MAX LCD — 开发板支持包"
---

# DLC32 MAX LCD — 开发板支持包

**DLC32 MAX LCD** BSP 面向一款紧凑型、基于 ESP32 的 CNC 手持控制器，它由一颗 8 MB 的 ESP32-WROOM-32U-N8 搭配一块 3.5 英寸 320 × 480（竖屏）电容触摸 SPI 显示屏（ST7796 控制器）组成。该开发板为 MKS ESP-TFT35 V4.1，配备 TS35 面板；显示参数已于 2026-09-30 在硬件上确认。它是一块仅具备显示与触摸功能的开发板：默认未启用 SD 卡、旋转编码器、电位器和蜂鸣器。所有用户输入均由触摸屏驱动。

该 BSP 位于 `boards/dlc32_max_lcd/` 目录下，是本文档所记录的一组开发板中的兄弟之一，与 [pibot\_pendant\_v1\_0 BSP](pibot_pendant_v1_0.md) 和 [esp32s3 显示板](esp32s3_8048s043c.md) 并列。它与共享的[硬件外设驱动](Hardware_Peripheral_Drivers.md)、[核心平台](Core_Platform_and_Infrastructure.md)以及 [UI 框架](UI_Framework_and_Screens.md)集成。

---

## 目录

1. [架构概述](#1-架构概述)
2. [硬件规格](#2-硬件规格)
3. [BSP 组件结构](#3-bsp-组件结构)
4. [开发板初始化流程](#4-开发板初始化流程)
5. [显示子系统](#5-显示子系统)
6. [触摸子系统](#6-触摸子系统)
7. [控制事件](#7-控制事件)
8. [FreeRTOS 任务布局](#8-freertos-任务布局)
9. [闪存分区布局](#9-闪存分区布局)
10. [构建系统](#10-构建系统)
11. [固件变体](#11-固件变体)
12. [sdkconfig 变体](#12-sdkconfig-变体)
13. [与其他开发板的主要差异](#13-与其他开发板的主要差异)

---

## 1. 架构概述

```mermaid
graph TD
    subgraph BSP["BSP - boards/dlc32_max_lcd/"]
        BC[board_config.h\n引脚与时序常量]
        BI[board_init.c\n硬件初始化]
        CT[control_types.h/.c\nLVGL 自定义事件]
        CE[control_event.h\ncontrol_event_t]
        LVGL_CONF[lv_conf.h\nLVGL 编译配置]
        TASKS[tasks_def.h\n任务大小与优先级]
        DEFS[disp_st7796_spi_def.h\ntouch_ft6336u_def.h\nserial_def.h ...\n驱动实例]
    end

    subgraph HW_DRIVERS["硬件外设驱动"]
        ST7796[disp_st7796_spi\nSPI 显示驱动]
        FT6336[touch_ft6336u\nI2C 触摸驱动]
        BL[disp_backlight\nGPIO 背光]
        I2C[bus_i2c\n共享 I2C 总线]
    end

    subgraph CORE["核心平台"]
        ACT[activity_manager\n唤醒 / 空闲管理]
        SNAP[esp3d_snapshot\n屏幕截图]
        LOG[esp3d_log]
    end

    subgraph UI["UI 框架（核心 1）"]
        LVGL[LVGL]
        UIMan[UIManager / ESP3DXUi]
        SCREENS[界面]
    end

    BI --> BC
    BI --> ST7796
    BI --> FT6336
    BI --> BL
    BI --> I2C
    BI --> ACT
    BI --> LVGL
    BI --> CT
    FT6336 --> I2C
    LVGL --> UIMan --> SCREENS
    BI --> SNAP
    BI --> LOG
```

BSP 是唯一与具体开发板相关的层。它之上的所有内容（UIManager、屏幕、GCode 主机、通信传输层）在所有开发板之间共享。`board_init()` 是由 `ESP3DX::begin()` 在 UI 任务启动之前调用的唯一入口点。

---

## 2. 硬件规格

| 组件 | 详情 |
|---|---|
| **SoC** | ESP32-WROOM-32U-N8（Xtensa LX6 双核，240 MHz） |
| **闪存** | 8 MB（无 PSRAM） |
| **显示屏** | 3.5″ 320 × 480 SPI TFT，固定竖屏使用 — ST7796 |
| **触摸** | FT6336U 电容触摸控制器，I2C |
| **背光** | GPIO 5，低电平有效（反相），PWM 调光 |
| **CNC 串口** | UART2（硬件） |
| **物理输入** | 1 个物理按键（GPIO 35）；通过触摸界面的 3 个虚拟按键 |
| **SD 卡** | 无（在板级配置中禁用） |
| **蜂鸣器** | GPIO 22 焊盘位置 — 默认禁用 |
| **编码器** | 未装配 |
| **电位器** | 未装配 |

### GPIO 引脚分配

| 功能 | GPIO | 说明 |
|---|---|---|
| LCD MOSI (SDA) | 23 | SPI3_HOST |
| LCD MISO (SDO) | 19 | SPI3_HOST |
| LCD SCLK | 18 | SPI3_HOST |
| LCD CS | 25 | |
| LCD DC/RS | 33 | |
| LCD RST | 27 | |
| 背光 | 5 | 低电平有效（反相），LEDC PWM 5 kHz |
| 触摸 SDA | 0 | I2C0 |
| 触摸 SCL | 4 | I2C0 |
| 触摸 INT | 21 | |
| 触摸 RST | 14 | |
| UART2 RX | 16 | CNC 串口输入 |
| UART2 TX | 17 | CNC 串口输出 |
| 物理按键 | 35 | 仅输入，无上拉 |
| 蜂鸣器 | 22 | GPIO 占位，未启用 |

---

## 3. BSP 组件结构

```
boards/dlc32_max_lcd/
├── board_config.cmake          # CMake board selection & capabilities
├── partitions_8mb.csv          # Custom partition table (dual OTA, no factory)
├── flash_params.json           # Flash parameters for esptool
├── README.md                   # Quick-start reference
├── sdkconfig.8mb.wifi          # SDK defaults — WiFi transport
├── sdkconfig.8mb.bt            # SDK defaults — BT Serial + BLE
├── sdkconfig.8mb.bt_serial     # SDK defaults — BT Serial only
├── sdkconfig.8mb.bt_ble        # SDK defaults — BLE only
├── sdkconfig.8mb.serial        # SDK defaults — Serial only
├── build_scripts/
│   ├── build_one.py            # Build a single named variant
│   ├── common.py               # Build helpers (build_variant, check_variant, ...)
│   └── variants.py             # All 12 variant definitions (VARIANTS dict)
└── components/
    └── bsp/
        ├── board_config.h          # All pin/timing constants
        ├── board_init.h/.c         # board_init() and LVGL callbacks
        ├── control_event.h         # control_event_t struct
        ├── control_types.h/.c      # control_family_t + custom LVGL events
        ├── tasks_def.h             # FreeRTOS task sizes and priorities
        ├── lv_conf.h               # Board-level LVGL configuration
        ├── disp_st7796_spi_def.h   # ST7796 driver instance config
        ├── disp_backlight_def.h    # Backlight config instance
        ├── touch_ft6336u_def.h     # FT6336U driver instance config
        ├── serial_def.h            # UART2 config instance
        ├── bt_serial_def.h         # BT Serial config instance
        └── bt_ble_def.h            # BLE config instance
```

`*_def.h` 文件保存 `const` 驱动配置结构体，这些结构体直接由 `board_config.h` 中的常量实例化。这种模式避免了动态配置，并将所有硬件常量集中在一处。

---

## 4. 开发板初始化流程

`board_init()` 在 LVGL 任务创建之前于 Core 0 上运行一次。它按严格的依赖顺序初始化硬件。

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant BI  as board_init()
    participant ACT as activity_manager
    participant BL  as disp_backlight
    participant ST  as st7796_spi
    participant FT  as touch_ft6336u（I2C）
    participant LV  as LVGL
    participant CT  as control_events

    App->>BI: board_init()
    BI->>ACT: activity_manager_init()
    Note over ACT: 空闲／唤醒跟踪开始

    alt ESP3D_DISPLAY_FEATURE
        alt ESP3D_BRIGHTNESS_CONTROL_FEATURE
            BI->>BL: backlight_configure()，然后 backlight_set(0)
            Note over BL: 初始化期间背光关闭
        end

        BI->>ST: st7796_spi_configure()
        Note over ST: SPI3 @ 20 MHz，320x480 竖屏
        BI->>ST: esp_lcd_panel_mirror(panel, true, false)
        Note over ST: 仅镜像 X（特定开发板）

        alt ESP3D_TOUCH_FEATURE
            BI->>FT: bus_i2c_init() 然后 touch_ft6336u_configure()
            Note over FT: I2C0 @ 400 kHz，地址 0x38
        end

        BI->>LV: lv_init() 然后 lv_display_create(320,480)
        LV-->>BI: lvgl_display
        BI->>LV: 分配 DMA 绘制缓冲区（单个，8 行）
        BI->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
        BI->>LV: esp_timer_start_periodic（LVGL tick，20 ms）
        BI->>ST: 注册 on_color_trans_done 以调用 notify_lvgl_flush_ready
        alt ESP3D_TOUCH_FEATURE
            BI->>LV: lv_indev_create(POINTER) 配合 touch_read_cb
            Note over LV: 触摸轮询周期：10 ms
        end
        BI->>CT: control_events_init()
        Note over CT: 注册自定义 LVGL 事件代码
    end

    BI-->>App: ESP_OK
```

### 失败行为

每个步骤返回 `ESP_OK`，或者记录错误并立即返回。如果任何步骤失败，应用程序将无法到达 UI 任务；在显示屏激活之前，该失败就会出现在串口日志中。

---

## 5. 显示子系统

### 驱动配置

| 参数 | 值 |
|---|---|
| 控制器 | ST7796（SPI 模式） |
| SPI 主机 | SPI3_HOST |
| 时钟速度 | 20 MHz（40 MHz 时背光点亮但屏幕全黑，且日志中没有错误；10 MHz 也可正常工作） |
| 分辨率 | 320 × 480 px（竖屏） |
| 色彩深度 | 16 位 RGB565 |
| 字节交换 | 启用（`DISPLAY_SWAP_COLOR_FLAG = 1`） |
| 方向 | 竖屏（`DISPLAY_ORIENTATION = 0`），固定：`DYNAMIC_ROTATION_FEATURE` OFF、`DEFAULT_ORIENTATION` `PORTRAIT`、`FIXED_UI` OFF |
| 镜像 | 仅 Mirror-X，在 `board_init()` 中通过 `esp_lcd_panel_mirror(st7796_spi_get_panel_handle(), true, false)` 应用 |
| 颜色反转 | 开启（`DISPLAY_INVERT_FLAG = 1`） |
| 背光控制 | GPIO 5，低电平有效，PWM（`BACKLIGHT_PWM_ENABLED_FLAG = 1`，5 kHz，8 位，LEDC 定时器 0 / 通道 0） |

共享的 ST7796 驱动的方向枚举只有四种组合，无法单独表示 Mirror-X，因此 `DISPLAY_ORIENTATION` 保持为普通竖屏，由开发板自行应用镜像，就像 `esp32_3248s035c` 那样。UI 使用 `res_480_320` 资源集，其布局是按竖屏绘制的（参见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)）。

> **新的 SPI 开发板出现黑屏：** 在背光已点亮且没有报错的情况下，先尝试较低的 SPI 时钟（10 MHz）；在这块开发板上，症状看起来像是控制器错误或接线错误，实际原因是 SPI 频率。

### LVGL 缓冲区策略

```mermaid
graph LR
    LVGL["LVGL\n(核心 1)"] -->|"部分渲染\n(8 行 x 320 px = 5120 B)"| BUF["DMA 缓冲区\n(MALLOC_CAP_DMA)"]
    BUF -->|SPI DMA| ST7796["ST7796\n面板"]
    ST7796 -->|"on_color_trans_done\nISR"| READY["notify_lvgl_flush_ready()\n→ lv_display_flush_ready()"]
    READY --> LVGL
```

该开发板使用**单个**局部渲染缓冲区（8 条 320 像素的扫描线，5 120 字节）。双缓冲被显式禁用（`DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0`），以便在没有 PSRAM 的 ESP32 上节省堆内存。`notify_lvgl_flush_ready` 回调由 SPI DMA 完成中断服务程序（ISR）触发，释放 LVGL 以开始下一个渲染周期。

### 快照集成

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb` 会拦截每一次 DMA 传输，并在把原始像素数据转发给屏幕之前先将其以数据流形式写入文件，从而无需单独的帧缓冲区即可实现全屏截图。

---

## 6. 触摸子系统

### 驱动配置

| 参数 | 值 |
|---|---|
| 控制器 | FT6336U |
| 接口 | I2C0 |
| I2C 地址 | `0x38` |
| I2C 速度 | 400 kHz |
| SDA / SCL | GPIO 0 / GPIO 4 |
| INT | GPIO 21 |
| RST | GPIO 14 |
| 交换 XY | 否 |
| X/Y 镜像 | 否 |
| 轮询周期 | 10 ms |

### 唤醒触摸消耗

`touch_read_cb` 实现了一种**为唤醒而消耗触摸**的模式，防止屏幕闲置后的第一次按压意外触发界面操作：

```mermaid
stateDiagram-v2
    [*] --> IDLE: 屏幕空闲 / 触摸释放
    IDLE --> FIRST_PRESS: 触摸按下
    FIRST_PRESS --> WAKEUP_CONSUMED: activity_process_event() 返回 false\n（屏幕处于休眠状态）
    FIRST_PRESS --> NORMAL_PRESS: activity_process_event() 返回 true\n（屏幕已处于活动状态）
    WAKEUP_CONSUMED --> IDLE: 触摸释放（已忽略）
    NORMAL_PRESS --> IDLE: 触摸释放\n（已通知 activity_process_event）
    NORMAL_PRESS --> NORMAL_PRESS: 触摸保持
    WAKEUP_CONSUMED --> WAKEUP_CONSUMED: 触摸保持（已向 LVGL 发送 state=RELEASED）
```

`activity_process_event()` 由 [Activity Manager](Core_Platform_and_Infrastructure.md) 组件调用，该组件负责驱动屏幕超时与调暗/唤醒的生命周期。

---

## 7. 控制事件

### `control_event_t`

本开发板上的所有硬件输入事件都通过一个统一的结构体传递：

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle
    uint32_t         btn_id;         // Button / control index
    lv_indev_type_t  type;           // LV_INDEV_TYPE_POINTER, etc.
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS / TOUCH / ...
    int32_t          steps;          // Encoder steps (unused on this board)
    uint32_t         press_duration; // Press duration in milliseconds
} control_event_t;
```

### `control_family_t` 枚举

| 值 | 含义 | 在本开发板上使用 |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 物理按键 | ✓（GPIO 35 + 2 个虚拟按键） |
| `CONTROL_FAMILY_SWITCH` | 四档开关 | ✗ |
| `CONTROL_FAMILY_TOUCH` | 触摸屏 | ✓（主要输入方式） |
| `CONTROL_FAMILY_ENCODER` | 旋转编码器 | ✗ |
| `CONTROL_FAMILY_POTENTIOMETER` | 模拟电位器 | ✗ |

### 自定义 LVGL 事件

`control_events_init()` 在 `lv_init()` 之后注册三个自定义事件码：

| 事件码 | 触发条件 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 档位开关按下（未装配） |
| `LV_EVENT_SWITCH_RELEASED` | 档位开关释放（未装配） |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 模拟值变化（未装配） |

这些槽位是为 BSP 接口兼容性而声明的。它们在本开发板上不会触发任何硬件事件，但必须保留，这样共享的 UI 代码无需 `#ifdef` 保护即可编译。关于屏幕如何消费控制事件，请参阅 [输入系统架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)。

---

## 8. FreeRTOS 任务布局

```mermaid
graph LR
    subgraph CORE0["核心 0"]
        NET["tftNetwork\n优先级 0 / 4 KB"]
        UART["esp3d_serial_rx_task\n优先级 10 / 4 KB"]
        SOCK["esp3d_socket_*\n优先级 5 / 4-8 KB"]
    end
    subgraph CORE1["核心 1"]
        UI["tftUI (LVGL)\n优先级 15 / 12 KB"]
        STREAM["tftStream\n优先级 0 / 8 KB"]
        GCODE["esp3d_gcode_host_task\n优先级 14 / 4 KB"]
        RENDER["esp3d_rendering_rx_task\n优先级 5 / 4 KB"]
    end
    subgraph TIMERS["esp_timer (任意核心)"]
        TICK["lvgl_tick\n20 毫秒周期"]
    end
```

| 任务 | 核心 | 优先级 | 栈 |
|---|---|---|---|
| 网络（`tftNetwork`） | 0 | 0 | 4 096 B |
| 串口 RX | 0 | 10 | 4 096 B |
| Socket 客户端 RX | 0 | 5 | 8 192 B |
| Socket 服务端 RX | 0 | 5 | 4 096 B |
| LVGL UI（`tftUI`） | 1 | 15 | 12 288 B |
| GCode 主机 | 1 | 14 | 4 096 B |
| 渲染 RX | 1 | 5 | 4 096 B |
| 数据流（`tftStream`） | 1 | 0 | 8 192 B |

> **重要：** LVGL 仅运行在核心 1 上，且使用最高优先级。所有 `lv_obj_*` 调用都必须源自 UI 任务（或在 `lvgl_api_lock` 保护下）。关于安全的编码模式，请参阅 [Screens Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) 文档。

板上未安装 PSRAM；`STREAM_CHUNK_SIZE` 降为 1 024 B（即 `tasks_def.h` 中 `< 2 MB` 的分支）。

---

## 9. 闪存分区布局

分区表为自定义分区表，其本身被重新定位到 `0xC000`（标准位置为 `0x8000`），以便容纳更大的 bootloader 区域（约 44 KB，标准版为 32 KB）。

```
Address    Name          Type   SubType   Size        Notes
─────────────────────────────────────────────────────────────
0x01000    [bootloader]  —      —         ~44 KB      Standard ESP32 bootloader
0x0C000    [pt table]   —      —         —           Partition table (custom offset)
0x0D000    nvs           data   nvs       12 KB       NVS key-value store
0x10000    otadata       data   ota        8 KB       OTA selection metadata
0x20000    app0          app    ota_0      3.1 MB     Active firmware slot
0x340000   app1          app    ota_1      3.1 MB     OTA update slot
0x660000   ui_resources  data   0x42       212 KB     LVGL icon/font/theme assets
0x695000   flashfs       data   spiffs     1.42 MB    LittleFS user filesystem
```

> **无出厂分区** —— 没有 SD 卡，因此对于刷坏的固件没有任何恢复机制。双 OTA（`app0` / `app1`）是唯一的恢复途径。请使用完整的 esptool 命令刷写初始固件；后续更新通过 OTA 机制进行。

`ui_resources` 分区由 [UI Resources 构建流水线](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)管理。`flashfs` 分区存储用户配置、宏和语言包。

---

## 10. 构建系统

```mermaid
flowchart TD
    BOM["build_one.py\nmain()"] -->|"校验变体名称\n来自 VARIANTS 字典"| BV["common.py\nbuild_variant()"]
    BV -->|"--clean 标志"| CLEAN["clean_build_dir()\nclean installer_dir()"]
    BV -->|正常构建| PREP["prepare_build_dir()\n(IDF_TARGET marker check)"]
    PREP --> GEN["generate_resources()\ngenerate_resources.py\n--variant  --resolution res_480_320\n--partition-csv partitions_8mb.csv\n--build-name"]
    GEN -->|"变体二进制文件 + 偏移量头文件"| BUILD["run_cmake_build()\nidf.py -B build_dir ...cmake_args... build"]
    BUILD --> SIZE["_show_size_report()\nidf.py size"]
    SIZE --> COPY["_copy_ui_resources_bin()\ninstaller/<variant>/"]
    COPY --> KIT["_package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/"]
    KIT --> MAP["generate_flash_map()\nflash_mgr.py --generate"]
```

### 关键 `common.py` 函数

| 函数 | 用途 |
|---|---|
| `build_variant(config)` | 完整构建流水线：清理 → 资源 → cmake → 大小报告 → 安装包复制 |
| `check_variant(config)` | 仅执行 CMake `reconfigure` —— 在不编译的情况下校验标志 |
| `generate_resources(cmake_args, build_dir)` | 从 cmake 标志推导 `--variant` 字符串并调用 `generate_resources.py` |
| `resource_variant_string(cmake_args)` | 将 cmake 标志映射为 `{mem}mb_{transport}_{fw}` 字符串（例如 `8mb_wifi_fluidnc`） |
| `build_config_name(cmake_args)` | 推导配置名（不带日志后缀）；同时作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件无论是否带日志都能匹配对应变体 |
| `installer_config_name(cmake_args, build_dir)` | 由 CMake 计算出的安装包目录名（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`），从 `<build_dir>/build_config_name.txt` 读取；在任何 configure 之前回退到 `build_config_name()` |
| `prepare_build_dir(build_dir)` | 写入 `.idf_target` 标记；若目标发生变更则清空构建目录 |
| `installer_dir_for(config)` | 当 `cwd == REPO_ROOT` 时返回 `installer/<installer_config_name>/` 路径 |

### 调用方式

```bash
# From the board build-scripts directory:
cd boards/dlc32_max_lcd/build_scripts

# Build a single variant
python build_one.py 8mb_wifi_fluidnc

# Build and clean first
python build_one.py 8mb_bt_grblhal --clean

# Validate cmake flags only (no compile)
python build_one.py 8mb_serial_grbl --check

# List available variants (no args)
python build_one.py
```

若要一次性构建所有变体，请使用仓库级的 `tools/build_scripts/build_mgr.py`，它会遍历各开发板，并为每个变体调用 `build_one.py`。

---

## 11. 固件变体

所有变体都要求 `MEMORY_8_MB=ON`。开发板在 `board_config.cmake` 中强制执行这一点——任何其他内存设置都会触发 `FATAL_ERROR`。

WiFi 与蓝牙互斥（没有 PSRAM；两套协议栈无法共存）。`cmake/sanity_check.cmake` 在配置阶段强制执行这一限制。

```mermaid
graph TD
    ROOT["DLC32_MAX_LCD\nMEMORY_8_MB"] --> FLUIDNC["FluidNC"]
    ROOT --> GRBLHAL["grblHAL"]
    ROOT --> GRBL["grbl"]
    ROOT --> MARLIN["Marlin（前期准备工作）"]

    FLUIDNC --> FW["8mb_wifi_fluidnc\nWiFi + 套接字客户端 + MDNS + Lua"]
    FLUIDNC --> FB["8mb_bt_fluidnc\n蓝牙串口 + BLE"]
    FLUIDNC --> FBS["8mb_bt_serial_fluidnc\n仅蓝牙串口"]
    FLUIDNC --> FBLE["8mb_bt_ble_fluidnc\n仅 BLE"]
    FLUIDNC --> FS["8mb_serial_fluidnc\n仅 UART2"]

    GRBLHAL --> GW["8mb_wifi_grblhal\nWiFi + 套接字客户端 + MDNS"]
    GRBLHAL --> GB["8mb_bt_grblhal\n蓝牙串口 + BLE"]
    GRBLHAL --> GBS["8mb_bt_serial_grblhal\n仅 BT 串口"]
    GRBLHAL --> GBLE["8mb_bt_ble_grblhal\n仅 BLE"]
    GRBLHAL --> GS["8mb_serial_grblhal\n仅 UART2"]

    GRBL --> GRBLSERIAL["8mb_serial_grbl\n仅 UART2"]
    MARLIN --> MS["8mb_serial_marlin\n仅 UART2"]
```

### 变体功能矩阵

| 变体 | 固件 | 无线 | UART2 | Socket 客户端 | MDNS | Lua |
|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | FluidNC | WiFi | ✓ | ✓ | ✓ | ✓ |
| `8mb_bt_fluidnc` | FluidNC | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_fluidnc` | FluidNC | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_fluidnc` | FluidNC | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_fluidnc` | FluidNC | 无 | ✓ | ✗ | ✗ | ✗ |
| `8mb_wifi_grblhal` | grblHAL | WiFi | ✓ | ✓ | ✓ | ✗ |
| `8mb_bt_grblhal` | grblHAL | BT+BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_serial_grblhal` | grblHAL | BT SPP | ✓ | ✗ | ✗ | ✗ |
| `8mb_bt_ble_grblhal` | grblHAL | BLE | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grblhal` | grblHAL | 无 | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_grbl` | grbl | 无 | ✓ | ✗ | ✗ | ✗ |
| `8mb_serial_marlin` | Marlin | 无 | ✓ | ✗ | ✗ | ✗ |

`8mb_serial_marlin`（`TARGET_FW_MARLIN=ON`、`SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`UPDATE_SERVICE`）是 a14 中加入的 3D 打印机 / Marlin 基础工作的构建目标（参见 [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) 和 [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md)）。

> **没有出厂变体。** `variants.py` 中为 `FACTORY_VARIANTS = {}`。该开发板没有 SD 卡，因此未实现出厂应用恢复。

---

## 12. sdkconfig 变体

五个 sdkconfig 默认文件覆盖了五种无线组合。构建系统在 `board_config.cmake` 中根据启用的 `BT_SERVICE` / `WIFI_SERVICE` 标志选择合适的文件。该文件仅在**首次**配置时应用（当构建目录中不存在 `sdkconfig` 文件时）；后续配置会保留 `menuconfig` 所做的任何更改。

| 文件 | 应用条件 |
|---|---|
| `sdkconfig.8mb.wifi` | `WIFI_SERVICE=ON` |
| `sdkconfig.8mb.bt` | `BT_SERVICE=ON`，且 `BT_SERIAL_SERVICE` 与 `BT_BLE_SERVICE` 均为 ON |
| `sdkconfig.8mb.bt_serial` | `BT_SERVICE=ON`、`BT_SERIAL_SERVICE=ON`、`BT_BLE_SERVICE=OFF` |
| `sdkconfig.8mb.bt_ble` | `BT_SERVICE=ON`、`BT_BLE_SERVICE=ON`、`BT_SERIAL_SERVICE=OFF` |
| `sdkconfig.8mb.serial` | WiFi 与 BT 均未启用 |

所有 sdkconfig 共享以下关键设置：

| 设置 | 值 |
|---|---|
| `IDF_TARGET` | `esp32` |
| `CONFIG_ESPTOOLPY_FLASHSIZE` | `8MB` |
| `CONFIG_ESPTOOLPY_FLASHFREQ` | `80m` |
| `CONFIG_ESPTOOLPY_FLASHMODE` | `dio` |
| `CONFIG_PARTITION_TABLE_CUSTOM_FILENAME` | `boards/dlc32_max_lcd/partitions_8mb.csv` |
| `CONFIG_PARTITION_TABLE_OFFSET` | `0xC000` |
| `CONFIG_COMPILER_OPTIMIZATION_SIZE` | `y` |

---

## 13. 与其他开发板的主要差异

| 特性 | DLC32 MAX LCD | PiBot Pendant v1.0 | ESP32-3248S035C |
|---|---|---|---|
| SoC | ESP32（Xtensa） | ESP32（Xtensa） | ESP32 |
| Flash | 8 MB（无 PSRAM） | 4 MB 或 8 MB（无 PSRAM） | 4 MB |
| 显示屏 | 320×480 SPI ST7796，竖屏 | 240×320 SPI ILI9341 | 320×480 SPI ST7796，竖屏 |
| 触摸 | FT6336U（电容式） | FT6336U（电容式） | GT911（电容式） |
| 实体按键 | 1 | 3 | ✗（仅触摸） |
| 编码器 | ✗ | ✓ | ✗ |
| 电位器 | ✗ | ✓ | ✗ |
| SD 卡 | ✗ | ✓ | ✓ |
| 出厂应用 | ✗ | ✓ | ✓ |
| 蜂鸣器 | ✗（仅有焊盘） | ✓ | ✗ |
| BT 与 WiFi 共存 | ✗ | ✗（无 PSRAM） | ✗ |
| WiFi 回退模式 | 仅 STA（无 AP） | STA 并回退到 AP | STA 并回退到 AP |
| 主机名 | `DLC32-MAX-LCD` | `ESP3D-TFT` | 各开发板特定 |
| LVGL 缓冲区 | 单缓冲 / 8 行 | 单缓冲 / 可配置 | 单缓冲 / 可配置 |

### WiFi 回退行为

该开发板设置了 `ESP3D_FALLBACK_MODE="1"`（连接失败时保持在 `wifi_sta`），而不是默认的 AP 回退。这意味着 WiFi 连接失败时，手持控制器会保持在 STA 模式，用户需通过[连接状态屏幕](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)手动重新连接。

---

## 相关文档

- [硬件 — PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
- [显示驱动架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [屏幕架构](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [屏幕切换流程](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
- [输入系统](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
- [连接管理](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)
- [UI 资源开发](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [UI 资源指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [内存限制](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
- [功能资源矩阵](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)
- [esp3d\_log 指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)
