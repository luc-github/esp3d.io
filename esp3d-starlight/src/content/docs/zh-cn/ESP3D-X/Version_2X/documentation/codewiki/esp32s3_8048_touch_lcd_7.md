---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8048_touch_lcd_7

## 简介

`esp32s3_8048_touch_lcd_7` 模块是基于 ESP32-S3 的 7 英寸 800×480 电容触摸 LCD 开发板的板级支持包（BSP）。它提供了在这一特定硬件变体上运行 ESP3D-TFT 手持控制器固件所需的全部硬件级初始化与恢复工具。

与使用 SPI 显示屏的开发板不同，本开发板通过**并行 RGB 接口**（兼容 ST7262）驱动其面板，因此需要专门的 VSYNC 同步路径来防止画面撕裂。该开发板还将 SD 卡片选信号经**CH422G I2C IO 扩展器**引出，而不是直接接到 GPIO，并且**没有物理按键、旋转编码器或蜂鸣器**——工厂恢复应用中的用户交互完全通过电容触摸完成。

该模块由三个子模块组成：

| 子模块 | 路径 | 用途 |
|---|---|---|
| [BSP 组件](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | 硬件初始化：RGB 显示屏、GT911 触摸、LVGL 集成、文件系统访问像素时钟补丁 |
| [工厂应用](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | 恢复分区：OTA 刷写、UI 资源更新、可触摸导航的菜单 |
| [构建脚本](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | 变体矩阵、构建自动化、资源生成、安装包打包 |

---

## 硬件概述

| 属性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| 闪存 | 8 MB |
| PSRAM | 有（SPIRAM，用于 LVGL 绘制缓冲区） |
| 显示屏 | 7 英寸，800×480，RGB 并行（ST7262） |
| 触摸 | GT911 电容式，I2C |
| IO 扩展器 | CH422G（I2C）—— SD 卡 CS + LCD/触摸复位线 |
| SD 卡 | SPI（片选经 CH422G EXIO3） |
| 物理按键 | 无（所有 BTN/ENCODER/BUZZER 引脚均为 GPIO_NUM_NC） |
| 恢复触发方式 | 仅软件——来自主固件的 `[ESP444]FACTORY` 命令 |

---

## 架构概述

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["BSP 组件\n(board_init.c)"]
        FACTORY["工厂应用\n(main.c)"]
        BUILD["构建脚本\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["7 英寸 RGB LCD\n800x480 ST7262"]
        TOUCH["GT911\nI2C 触摸"]
        EXPANDER["CH422G\nI2C IO 扩展器"]
        SD["SD 卡\n(SPI 经 CH422G CS)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(Core 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["主固件\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"EXIO3 CS 置位"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"VSYNC 同步刷新"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## 子模块说明

### BSP Component — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

BSP 是主固件所使用的硬件抽象层。其入口点为 `board_init()`，它负责协调以下工作：

1. **显示初始化** 通过 `disp_st7262_configure()` 完成 —— 配置并行 RGB 面板并返回 `esp_lcd_panel_handle_t`。
2. **VSYNC 同步** —— 在 RGB 面板驱动上注册 `disp_on_vsync_event()`；`lvgl_flush_cb` 使用一对二值信号量（`sem_gui_ready` / `sem_vsync_end`），确保每个 LVGL 帧都在安全的消隐窗口内传输。
3. **触摸控制器** —— `init_touch_controller()` 初始化共享的 I2C 总线，配置 CH422G IO 扩展器（拉低 SD_CS），然后配置 GT911。`touch_read_cb` 使用 `touch_gt911_get_x_max()`/`get_y_max()` 将 GT911 的原始坐标映射为 LVGL 显示坐标，因为 GT911 报告的分辨率与面板的物理分辨率 800×480 不同。
4. **LVGL 初始化** —— `init_lvgl()` 从 SPIRAM 分配绘制缓冲区，注册刷新回调，并启动节拍定时器。
5. **文件系统访问像素时钟补丁** —— `bsp_accessFs()` / `bsp_releaseFs()` 在 SD/闪存访问期间限制 RGB 像素时钟，以避免存储器总线争用导致 RGB 帧缓冲区数据损坏。
6. **控制事件** —— 通过 `control_events_init()` 注册自定义 LVGL 事件 ID。

与 SPI 显示类开发板的关键区别：RGB 驱动持续进行 DMA 扫描输出，因此刷新回调不能在任意时刻写入像素 —— 它必须等待 VSYNC。

---

### 工厂应用 — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

当主固件发出 `[ESP444]FACTORY` 命令时，会运行出厂/恢复分区。由于该开发板没有硬件启动按钮，**因此没有自定义引导程序钩子** —— 主固件在将启动分区切换到出厂分区之前，先把 `otadata` 备份到一个保留的闪存扇区（位于 `0xB000`）；出厂应用在启动时通过 `restore_otadata_from_backup()` 将其恢复。

出厂应用实现了一个**可通过触摸操作的菜单**，使用裸机图形层（`gfx.c` 基于 `st7262.c`）绘制屏幕上的虚拟按钮（上 ↑ / 下 ↓ / 确认 ✓）。导航也可以通过旋转编码器和实体按键完成，但在这块开发板上它们连接到 `GPIO_NUM_NC` —— 代码对于安装了这些器件的硬件变体仍然可移植。

Recovery actions:
- **启动 app0 / app1** —— 设置 OTA 启动分区并重启。
- **SD → app0 / app1** — 使用 `esp_ota_begin/write/end` 将 `esp3dfw.bin` 从 SD 卡流式刷写到闪存。
- **SD → resources** — 擦除并将 `ui_resources.bin` 写入 `ui_resources` 分区。

可选的**快照功能**（`ENABLE_SNAPSHOT`）可将原始 RGB565 帧缓冲区数据捕获到 SD 卡，用于可视化调试。

---

### 构建脚本 — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

构建脚本定义了该开发板的完整变体矩阵，并编排整个构建流程：

- **`variants.py`** — 定义 `VARIANTS`（常规固件）和 `FACTORY_VARIANTS`（恢复分区），每一项都指定 CMake 标志、工作目录和构建输出路径。该开发板仅支持 8 MB 闪存；传输方式包括 WiFi + socket-client 和串口（不支持蓝牙 — 该变体上没有可安全用于 PSRAM 的蓝牙）。
- **`common.py`** — 实现 `build_variant()`，其功能为：生成 UI 资源（`generate_resources.py`）、运行 `idf.py build`、复制出厂产物（bootloader、分区表）、将 `ui_resources_*.bin` 复制到安装程序目录、打包面向用户的 `ui_resources_kit`，并生成闪存映射图。
- **`build_one.py`** — 用于构建单个指定变体的 CLI 入口点。

`bsp_accessFs` / `bsp_releaseFs` 像素时钟补丁以及缺少自定义 bootloader 钩子，都体现在 CMake 标志中：该开发板的 `ENABLE_CUSTOM_BOOT_LOADER` 为 **OFF**。

---

## 组件交互图

```mermaid
sequenceDiagram
    participant MainFW as 主固件
    participant BSP as board_init.c
    participant ST7262 as RGB 显示屏
    participant I2C as I2C 总线
    participant GT911 as GT911 触摸
    participant CH422G as CH422G 扩展器
    participant LVGL as LVGL 引擎
    participant SD as SD 卡

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [拉低 SD_CS]
    CH422G-->>SD: CS 为低电平 - 选中 SD 卡
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: 注册 VSYNC 回调

    loop 每个 LVGL 帧
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [中断]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop 每 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: 原始坐标 (x, y)
        BSP->>BSP: 换算为显示坐标
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [文件系统 I/O]
    BSP->>ST7262: set_pclk(LOW) + delay
    MainFW->>SD: 读/写
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## 关键设计决策

### RGB 并行接口 + VSYNC 同步

ST7262 面板使用并行 RGB 接口，由 ESP32-S3 的 LCD 外设以连续 DMA 模式驱动。与传输完全由软件控制的 SPI 面板不同，RGB DMA 是独立运行的。相对于扫描输出而言，在不合适的时间写入像素会造成可见的画面撕裂。BSP 使用一对二值信号量：`lvgl_flush_cb` 在面板驱动锁存写入窗口之前发出 `sem_gui_ready` 信号，而 `disp_on_vsync_event`（ISR）在安全窗口打开后发出 `sem_vsync_end` 信号以释放刷新。

### 用于 SD_CS 的 CH422G IO 扩展器

在本开发板上，SD 卡的片选并不是一个空闲 GPIO——它经板载 CH422G I2C 扩展器的 `EXIO3` 引出。BSP 和工厂应用都必须在任何 SD 访问之前初始化该扩展器，并将 `EXIO3` 置为低电平。常量 `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` 是已验证可用的厂商状态，其中 EXIO3 被强制置低。该值在 `board_init.c` 与工厂应用的 `main.c` 之间**必须保持完全一致**。

### 文件系统访问的像素时钟补丁

SD/闪存 DMA 与 RGB DMA 同时进行时会争用 ESP32-S3 的存储器总线。为防止 RGB 帧缓冲区损坏，`bsp_accessFs()` 在任何文件系统调用之前将像素时钟降到一个安全的较低频率，`bsp_releaseFs()` 在调用之后将其恢复。该延时（`DISPLAY_PATCH_FS_DELAY_MS`）让面板在新的时钟下重新同步。使用 SPI 显示屏的开发板没有这一机制。

### 仅触摸的工厂菜单导航

所有物理输入引脚（按键、编码器、蜂鸣器）都是 `GPIO_NUM_NC`。工厂应用的输入驱动（`buttons.c`、`encoder.c`、`buzzer.c`）对每个 GPIO 操作都用 `GPIO_IS_VALID_GPIO()` 进行检查，并在引脚无效时静默地不执行任何操作。工厂菜单只能通过点击屏幕上的虚拟按键图标来导航——它们的触摸目标使用图标中心之间的中点作为边界，而不是把屏幕宽度三等分，因此横屏下聚集排列的图标能正确映射。

### 无自定义 Bootloader 钩子

带物理按键的开发板（例如 `pibot_pendant_v1_0`）会在自定义 bootloader 钩子中检测开机时被按住的按键，从而进入恢复模式。本开发板没有按键，因此恢复只能通过主固件的 `[ESP444]FACTORY` 命令触发。主固件在重启进入工厂模式之前，会将 `otadata` 备份写入扇区 `0xB000`；工厂应用在启动时将其恢复，这样从恢复菜单关机后仍能回到正确的 OTA 槽位。

---

## 与其他开发板模块的关系

本开发板与仓库中其他采用 ESP32-S3 RGB 并行接口的开发板共用 BSP 架构：

| 开发板 | 显示屏接口 | bsp_accessFs | CH422G | 自定义 Bootloader |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | RGB 并行 | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | RGB 并行 | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | RGB 并行 | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | RGB 并行 | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI（ILI9341） | ❌ | ❌ | ✅ |

硬件驱动层（`disp_st7262`、`touch_gt911`、`io_ch422g`、`bus_i2c`）通过 `hardware/common/drivers/` 和 `hardware/drivers_video_rgb/` 在各开发板之间共享——参见 [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) 模块文档。

主固件的构建系统、核心平台和 UI 框架分别记录在 [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)、[UI_Framework_&_Screens](UI_Framework_and_Screens.md) 和 [Build_&_Development_Tools](Build_and_Development_Tools.md) 中。
