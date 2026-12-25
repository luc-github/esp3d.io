---
title: "BSP 显示驱动 —— RGB 并行（DPI）面板模块"
---

# BSP 显示驱动 —— RGB 并行（DPI）面板模块

> **模块：** `bsp_display_drivers_rgb`
> **路径：** `hardware/drivers_video_rgb/`
> **范围：** 本固件支持的所有 RGB 并行（DPI）显示控制器的配置结构与面板标识。
> **相关：** 关于权威的跨系列架构参考（SPI 与 RGB 与 i80 对比、方向计算、PCLK 开销、`gfx.c` 约定），
> 参见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 目录

1. [用途与范围](#1-用途与范围)
2. [架构概述](#2-架构概述)
3. [RGB 并行与其他显示系列对比](#3-rgb-并行与其他显示驱动家族)
4. [支持的面板驱动](#4-支持的面板驱动)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [配置结构剖析](#5-配置结构剖析)
6. [方向枚举](#6-方向枚举)
7. [物理分辨率与逻辑分辨率](#7-物理分辨率与逻辑分辨率)
8. [BSP 集成 —— flush 与 vsync 流程](#8-bsp-集成--刷新与-vsync-流程)
9. [开发板兼容性矩阵](#9-开发板兼容性矩阵)
10. [移植新的 RGB 面板](#10-移植新的-rgb-面板)
11. [关键约束与陷阱](#11-关键约束与陷阱)
12. [相关模块](#12-相关模块)

---

## 1. 用途与范围

`bsp_display_drivers_rgb` 模块为 RGB 并行（DPI）显示面板提供**配置层**。它不包含运行时的面板控制
代码；其作用是定义带类型的配置结构，由各开发板的 BSP（`board_init.c`）填写，并传给底层的
`disp_<panel>_configure()` 初始化函数。

每个受支持的面板都提供：

| 文件 | 内容 |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`、`disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`、`disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`、`disp_ili9485_orientation_t` |

这三个结构的内存布局完全相同：内嵌一个 `esp_lcd_rgb_panel_config_t`（ESP-IDF 的 RGB 总线/时序
描述符），随后是一个方向枚举、一个逻辑水平分辨率和一个逻辑垂直分辨率。

---

## 2. 架构概述

```mermaid
graph TD
    subgraph BSP["BSP 层 - board_init.c"]
        BI[board_init]
        FLUSH[lvgl_flush_cb]
        VSYNC[disp_on_vsync_event 中断服务程序]
    end

    subgraph RGB_MODULE["bsp_display_drivers_rgb"]
        ST7262_CFG["disp_st7262_config.h\n(disp_st7262_config_t)"]
        EK9716_CFG["disp_ek9716_config.h\n(disp_ek9716_config_t)"]
        ILI9485_CFG["disp_ili9485_config.h\n(disp_ili9485_config_t)"]
    end

    subgraph ESPIDF["ESP-IDF - esp_lcd"]
        RGB_PANEL["esp_lcd_rgb_panel\n(esp_lcd_panel_rgb.h)"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SWAP_XY["esp_lcd_panel_swap_xy()"]
        MIRROR["esp_lcd_panel_mirror()"]
    end

    subgraph MEMORY["内存"]
        PSRAM["PSRAM 帧缓冲\n（通过 DMA 流式传输至屏幕玻璃）"]
    end

    subgraph LVGL_LAYER["UI 层 - LVGL（核心 1）"]
        LVGL["lv_display_t"]
    end

    BI -->|"disp_st7262_configure(&cfg)"| ST7262_CFG
    BI -->|"disp_ek9716_configure(&cfg)"| EK9716_CFG
    BI -->|"disp_ili9485_configure(&cfg)"| ILI9485_CFG

    ST7262_CFG -->|"panel_config"| RGB_PANEL
    EK9716_CFG -->|"panel_config"| RGB_PANEL
    ILI9485_CFG -->|"panel_config"| RGB_PANEL

    RGB_PANEL --> DRAW_BMP
    RGB_PANEL --> SWAP_XY
    RGB_PANEL --> MIRROR
    DRAW_BMP --> PSRAM

    LVGL -->|"刷新回调"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"RGB VSYNC 中断"| FLUSH
```

---

## 3. RGB 并行与其他显示驱动家族

RGB 并行面板在架构上与其他开发板上使用的 SPI 和 i80 面板截然不同。
在修改任何 RGB 驱动之前，理解这一差异至关重要。

| 属性 | SPI 面板控制器 | i80 并行 | **RGB 并行（本模块）** |
|---|---|---|---|
| 示例芯片 | ILI9341、ST7796 | RM68120、ST7796-i80 | **ST7262、EK9716、ILI9485** |
| 片上帧缓冲区（GRAM）？ | **是** —— 控制器保存完整帧 | **是** | **否** —— ESP32-S3 PSRAM 就是帧缓冲区 |
| 像素传输 | 每个脏区域一次 SPI DMA | 每个脏区域一次 i80 DMA | 连续 GDMA 流 HSYNC/VSYNC/PCLK |
| 方向切换开销 | 无开销 —— 单次 MADCTL 寄存器写入 | 无开销 —— 单次寄存器写入 | **CPU 侧软件像素变换**（见 §6 和 §11） |
| ESP-IDF 驱动 | `esp_lcd_panel_io_spi` + 厂商驱动 | `esp_lcd_panel_io_i80` + 厂商驱动 | **`esp_lcd_rgb_panel`** |
| 刷新同步机制 | `notify_lvgl_flush_ready` 回调 | `i80_flush_ready_cb` 回调 | **`disp_on_vsync_event` VSYNC 中断服务程序 + 信号量对** |
| 是否需要 PSRAM？ | 否 | 否 | **是**（帧缓冲区位于 PSRAM 中） |

关于这两个家族的完整架构讨论，见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 4. 支持的面板驱动

### 4.1 ST7262

| 属性 | 值 |
|---|---|
| 配置头文件 | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| 配置类型 | `disp_st7262_config_t` |
| 方向枚举 | `disp_st7262_orientation_t` |
| 原生基准方向 | `PORTRAIT` = 0° |
| 典型玻璃尺寸 | 800×480（4.3" 和 5.0"） |
| 使用该芯片的开发板 | `esp32s3_8048s043c`、`esp32s3_8048s050c` |

ST7262 是 800×480 开发板上常见的 RGB 接口桥接芯片。它以极少的初始化就把时序信号
直接传给 LCD 玻璃。其方向枚举从 `PORTRAIT` = 0°（恒等）开始，因此四向映射与 EK9716 保持一致。

### 4.2 EK9716

| 属性 | 值 |
|---|---|
| 配置头文件 | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| 配置类型 | `disp_ek9716_config_t` |
| 方向枚举 | `disp_ek9716_orientation_t` |
| 原生基准方向 | `PORTRAIT` = 0° |
| 典型玻璃尺寸 | 800×480（7.0"） |
| 使用该芯片的开发板 | `esp32s3_8048s070c`、`esp32s3_8048_touch_lcd_7` |

EK9716 驱动更大的 7" RGB 面板。与 ST7262 一样，它的 `PORTRAIT` 方向定义为
0°（不交换、不镜像）。这两颗芯片在配置结构层面可以互换。

### 4.3 ILI9485

| 属性 | 值 |
|---|---|
| 配置头文件 | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| 配置类型 | `disp_ili9485_config_t` |
| 方向枚举 | `disp_ili9485_orientation_t` |
| 原生基准方向 | **`LANDSCAPE` = 0°**（与 ST7262/EK9716 不同 —— 见 §6） |
| 典型玻璃尺寸 | 480×272（4.3"）—— 物理上为横屏 |
| 使用该芯片的开发板 | `esp32s3_4827s043c` |

ILI9485 的方向枚举被有意与前两者错开：由于它的玻璃原生就是横屏形态（宽 480 × 高 272），
`LANDSCAPE` 映射为 0° / 恒等，而 `PORTRAIT` 映射为竖装应用所需的 90° 旋转。这与
`PORTRAIT` 为恒等的 ST7262/EK9716 不同。完整的方向换算见 §6。

---

## 5. 配置结构剖析

这三种配置结构共用同一种布局模式：

```c
typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; // RGB panel bus/timing — feeds esp_lcd_rgb_panel
    disp_<panel>_orientation_t orientation;  // Logical orientation (drives swap_xy/mirror)
    uint16_t hor_res;                        // Logical horizontal resolution (LVGL-facing)
    uint16_t ver_res;                        // Logical vertical resolution (LVGL-facing)
} disp_<panel>_config_t;
```

```mermaid
classDiagram
    class disp_st7262_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_st7262_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ek9716_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ek9716_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ili9485_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ili9485_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class esp_lcd_rgb_panel_config_t {
        +esp_lcd_rgb_timing_t timings
        +size_t data_width
        +int hsync_gpio_num
        +int vsync_gpio_num
        +int de_gpio_num
        +int pclk_gpio_num
        +int data_gpio_nums[]
        +on_frame_trans_done callback
    }

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : 包含
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : 包含
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : 包含
```

### `esp_lcd_rgb_panel_config_t` 中的关键字段

| 字段 | 用途 |
|---|---|
| `timings.h_res` / `timings.v_res` | **物理**扫描分辨率 —— 必须与玻璃基板的接线完全一致 |
| `timings.pclk_hz` | 像素时钟频率 —— 若旋转后的面板出现漂移则调低（见 §11） |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | 来自面板数据手册的、针对具体玻璃基板的时序参数 |
| `data_width` | 并行总线上的每像素位数（RGB565 通常为 16） |
| `hsync_gpio_num`、`vsync_gpio_num`、`de_gpio_num`、`pclk_gpio_num` | 时序信号的 GPIO 分配 |
| `data_gpio_nums[]` | 16 位并行数据 GPIO 分配 |
| `on_frame_trans_done` | VSYNC 结束回调 —— 由 BSP 连接到 `disp_on_vsync_event` |

---

## 6. 方向枚举

### ST7262 与 EK9716（语义相同）

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485（优先横屏，因为玻璃物理上宽大于高）

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### 旋转 → transform 映射（三种面板通用）

| 旋转 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 | 是否为有效旋转？ |
|---|---|---|---|---|---|
| 0°（恒等） | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| 仅 `swap_xy` *(无效)* | true | false | false | **−1** | ❌ 反射，不是旋转 |
| `swap_xy` + 两个轴都镜像 *(无效)* | true | true | true | **−1** | ❌ 反射，不是旋转 |

> ⚠️ **关键规则：** 仅使用 `swap_xy` 时矩阵行列式为 −1 —— 它是沿对角线的反射，
> **不是旋转**。文字会反向渲染。`swap_xy` **必须**恰好搭配一个镜像轴，
> 才能构成真正的 90° 或 270° 旋转。
>
> 这是在 `esp32s3_4827s043c` 点亮调试过程中（2026-08-05）于 `disp_ili9485.c` 中发现并修复的
> 一个真实 bug。完整的数学证明与修正历史见
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5。

### 与 `ESP3D_DEFAULT_ORIENTATION` 的关联

BSP 中每块开发板的 `disp_<panel>_def.h` 通过一条 4 分支 `#if` 链，把 CMake 层的
`ESP3D_ORIENTATION_*` 宏直接映射到驱动的方向枚举。这确保了物理驱动方向始终跟随
UI 层的方向设置，不会悄悄发生偏移。完整的 `ESP3D_DEFAULT_ORIENTATION` 统一架构
见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9。

## 7. 物理分辨率与逻辑分辨率

RGB 面板无法像 SPI 的 MADCTL 寄存器那样重新映射其物理扫描分辨率。物理分辨率由玻璃的列数/行数决定，**必须**原样提供给 `esp_lcd_rgb_panel_config_t.timings.h_res/v_res`。

对于面板以旋转方式安装的开发板（例如 `esp32s3_4827s043c` 的 480×272 玻璃旋转 90° 安装，以呈现竖屏界面），需要在 `board_config.h` 中提供两组独立的分辨率：

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

`disp_<panel>_config_t` 同时承载这两者：
- **`panel_config.timings.h_res / v_res`** —— 物理分辨率（玻璃走线，即 GDMA 实际传输的数据）
- **`hor_res / ver_res`** —— 逻辑分辨率（传递给 LVGL 的显示驱动注册）

```mermaid
flowchart LR
    subgraph HW["硬件（由玻璃接线固定）"]
        GLASS["玻璃：480 x 272 像素\n（物理横向）"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n（逻辑纵向）"]
    end

    subgraph SW["软件"]
        LVGL_D["LVGL 显示\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n（PORTRAIT_INVERTED = 270 度）"]
    end

    GLASS -- "扫描时序" --> PC
    PC -- "物理尺寸" --> SW_ROT
    LR -- "逻辑尺寸" --> LVGL_D
    SW_ROT -- "将像素坐标重新映射到 PSRAM" --> GLASS
```

> 对于未旋转的开发板（例如 `esp32s3_8048s043c`，ST7262 原生 800×480 横向），
> 物理分辨率与逻辑分辨率是相同的。仍然要定义这两组宏，以便自行说明该开发板是否采用
> 旋转安装，并避免日后添加旋转时需要重新审查调用点。

---

## 8. BSP 集成 —— 刷新与 VSYNC 流程

RGB 并口面板采用**VSYNC 同步刷新**模式，这与 SPI 和 i80 面板使用的
`notify_lvgl_flush_ready` 回调有本质区别。原因在于：PSRAM 帧缓冲区是持续通过 DMA
流式传输的，在帧中间写入它会造成可见的撕裂。VSYNC 中断用于标示可安全写入的时间窗口。

### 同步组件

| 符号 | 位置 | 作用 |
|---|---|---|
| `sem_gui_ready` | `board_init.c`（static） | 二值信号量：LVGL 在有一帧准备好可以推送时发出信号 |
| `sem_vsync_end` | `board_init.c`（static） | 二值信号量：VSYNC ISR 在上一帧扫描结束时发出信号 |
| `disp_on_vsync_event` | `board_init.c` | 注册为 `panel_config.on_frame_trans_done`；在 ISR 上下文中运行 |
| `lvgl_flush_cb` | `board_init.c` | 注册为 LVGL 的 `flush_cb`；在 LVGL 任务（Core 1）中运行 |

### 刷新时序

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务（核心 1）
    participant FLUSH as lvgl_flush_cb
    participant SEM as 信号量
    participant ISR as disp_on_vsync_event（ISR）
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as PSRAM 帧缓冲
    participant GDMA as GDMA 到玻璃面板

    LVGL->>FLUSH: 脏区域就绪（px_map）
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: VSYNC 中断触发 —— 帧扫描结束
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: 写入像素（若 swap_xy 启用则进行软件旋转／镜像）
    PSRAM-->>GDMA: 连续的 DMA 数据流传输到玻璃面板
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### 为什么这与 SPI/i80 不同

SPI 和 i80 面板控制器拥有自己的 GRAM。来自这些控制器的 flush-ready 信号
（`notify_lvgl_flush_ready` / `i80_flush_ready_cb`）表示"到控制器内部 GRAM 的 DMA 传输已完成"——
之后控制器会独立驱动屏幕。而对于 RGB 面板，不存在控制器 GRAM：`disp_on_vsync_event`
表示屏幕已经从 PSRAM 完成上一帧的扫描，此时覆盖缓冲区是安全的，不会出现撕裂。CPU
必须**等待**该信号才能写入，而 SPI/i80 开发板则是启动一次 DMA 并收到"完成"中断。

---

## 9. 开发板兼容性矩阵

| 开发板 | 面板驱动 | 物理分辨率 | 逻辑分辨率 | 安装方式 | 方向枚举值 |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272（横向） | 272×480（纵向） | 旋转 90° | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` (swap_xy + mirror_y = 270°) |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | 原生横向 | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | 原生横向 | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | 原生横向 | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | 原生横向 | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ 800×480 开发板的方向值是根据其原生横向屏幕列出的预期值。**出货前须经硬件确认。**
> 在任何显示方向变更之后，触摸方向都必须在真实硬件上独立重新推导。
> 硬件确认状态表请参见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11。

---

## 10. 移植新的 RGB 面板

```mermaid
flowchart TD
    A["1. 在\nhardware/drivers_video_rgb/disp_panel/ 下创建 disp_panel_config.h"]
    B["2. 定义方向枚举\n将 0 度映射为与玻璃原生形状一致：\n若玻璃高大于宽则 PORTRAIT=0\n若玻璃宽大于高则 LANDSCAPE=0"]
    C["3. 定义配置结构体\n包含 panel_config、orientation、hor_res、ver_res"]
    D["4. 在 .c 文件中实现 disp_panel_configure()\n- esp_lcd_new_rgb_panel\n- 根据 orientation 应用 swap_xy/mirror\n- 将 disp_on_vsync_event 注册为\n  panel_config.on_frame_trans_done"]
    E["5. 在 board_init.c 中：\n- 实例化配置结构体\n- 通过 4 路 #if 链将 orientation 关联到\n  ESP3D_DEFAULT_ORIENTATION\n- 将 panel_config.timings 设置为物理分辨率\n- 将 hor_res/ver_res 设置为逻辑（LVGL）分辨率"]
    F["6. 在 board_config.h 中：\n若安装方向被旋转则定义 DISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX\n（两组都要定义）"]
    G["7. 硬件验证：\n- 烧录并检查文字显示是否正确\n- 若出现镜像：翻转 orientation 枚举值\n- 独立重新推导触摸校准"]
    H["8. 若旋转后出现撕裂或漂移：\n降低 DISPLAY_PCLK_FREQ_HZ\n（swap_xy 在 RGB DMA 像素拷贝路径上\n有可测量的 CPU 开销）"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### 方向枚举编写规则

1. 确定**玻璃的原生形状**：宽大于高（横向原生）或高大于宽
   （纵向原生）。
2. 将 `LANDSCAPE`（更宽）或 `PORTRAIT`（更高）映射为 **0° / 恒等** —— 不交换、不镜像。
3. 对于 90° 和 270° 取值：**`swap_xy` 必须与恰好一个镜像轴配对。** 绝不
   单独使用 `swap_xy`。
4. 180° 始终是 `mirror_x + mirror_y`，不交换。
5. 对于旋转安装的屏幕，`PORTRAIT` 与 `PORTRAIT_INVERTED`（90° 与 270°）中哪一个
   在物理上正确无法计算得出 —— 每一块新的旋转安装开发板都要预留一次硬件迭代。

---

## 11. 关键约束与陷阱

### PSRAM 是必需的

本模块中的所有开发板都搭载带 8 MB 或 16 MB 八线 SPI PSRAM 的 ESP32-S3。
`esp_lcd_rgb_panel` 在初始化时从 PSRAM 分配帧缓冲区。不要试图把
RGB 面板驱动移植到普通 ESP32（无 PSRAM）上 —— 分配会在运行时失败，且不会有
编译期警告。

### `swap_xy` 有可测量的 CPU 开销

当 `swap_xy=true` 生效时，`esp_lcd_rgb_panel` 会从快速的逐行 `memcpy` 路径
切换为逐像素计算索引的拷贝（ESP-IDF 中的
`components/esp_lcd/rgb/rgb_lcd_rotation_sw.h`）。这会在 `esp_lcd_panel_draw_bitmap()` 期间明显变慢，
并且即使在 0°/180° 方向下面板稳定的情况下，也可能在时序余量不足的面板上重新引入
撕裂或漂移。
**如果某块旋转安装的 RGB 开发板出现了未旋转的同型号板子没有的漂移，请首先降低
`DISPLAY_PCLK_FREQ_HZ`。** `esp32s3_4827s043c` 之所以需要从 14 MHz 降到 8 MHz，正是
因为这项开销。

### 不要对会被多次刷新的缓冲区做字节交换

`lvgl_flush_cb()` 中的 `DISPLAY_SWAP_COLOR_FLAG` 会触发 `lv_draw_sw_rgb565_swap()`。
Factory 应用的 `gfx.c` 可能会用同一个缓冲区多次调用 `_flush()`（为提升效率，
每行调用一次）。原地交换会在第一次调用时反转字节序，并在第二次调用时又反转回来，
从而静默地破坏每隔一行/一行的内容。如果确实需要字节交换，请始终交换到一个
**独立的临时缓冲区**。关于 `gfx.c` 的像素计数约定和临时缓冲区规则，
参见 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8。

### 触摸方向始终独立调校

与 RGB 面板开发板配对的触摸控制器（GT911、FT6336U、FT5x06）有自己独立的
`swap_xy`、`invert_x`、`invert_y` 设置，与显示屏的
`swap_xy`/镜像配置完全无关。**在修改显示方向枚举之后，必须在真实硬件上重新推导
触摸校准** —— 不存在把显示交换/镜像位与触摸轴映射联系起来的公式。
触摸驱动 API 请参见 [bsp_touch_controllers.md](bsp_touch_controllers.md)。

### `hor_res` / `ver_res` 是逻辑值，不是物理值

`disp_<panel>_config_t.hor_res` / `ver_res` 是传给 LVGL 的值，必须反映
**逻辑上的**（旋转后的）坐标空间。对于使用 90° 旋转的 480×272 玻璃的开发板，
`hor_res=272`、`ver_res=480`。对于旋转安装的开发板，**不要**把物理的
`panel_config.timings.h_res` / `v_res` 值复制到这些字段中 —— 结果会是 LVGL 显示
以错误的宽高比注册，而且不会有编译期错误。

---

## 12. 相关模块

| 模块 / 文档 | 关系 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **主要架构参考**：SPI、RGB 与 i80 系列，方向数学（swap_xy 行列式证明），PCLK 开销，`gfx.c` 像素计数约定，物理分辨率与逻辑分辨率，`ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI` 架构，开发板硬件确认状态表 |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | SPI 面板驱动（ILI9341、ST7796）—— 相同的配置结构模式，SPI 传输；基于 MADCTL 的方向调整是免费的（无 CPU 开销） |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | i80 并行面板驱动（RM68120、ST7796-i80）—— DMA 传输；用 `notify_flush_ready` 同步代替 VSYNC 信号量 |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | `disp_<panel>_configure()` 在哪里被调用、信号量在哪里创建，以及 `disp_on_vsync_event` / `lvgl_flush_cb` 如何接入 LVGL |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 与 RGB 面板开发板配对的触摸驱动（GT911、FT6336U、FT5x06）—— 方向独立于显示屏调校 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 消费本模块配置产出的逻辑分辨率的 LVGL UI 层 |
