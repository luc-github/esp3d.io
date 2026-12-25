---
title: "RGB 并行显示屏驱动 — 技术文档"
---

# RGB 并行显示屏驱动 — 技术文档

> **模块：** `bsp_display_drivers_rgb`
> **源码路径：** `hardware/drivers_video_rgb/`
> **组件：** `disp_ek9716_config_t`、`disp_ili9485_config_t`、`disp_st7262_config_t`
> **用途：** 为固件支持的三种 RGB 并行（DPI）面板控制器提供配置层。每个驱动都对外暴露一个带类型的配置结构体和一个方向枚举，把 ESP-IDF 原始的 `esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror` 调用封装在面向开发板的 API 之后。

---

## 目录

1. [简介](#简介)
2. [架构概述](#架构概述)
3. [驱动清单](#驱动清单)
4. [配置结构体](#配置结构体)
   - [公共字段](#公共字段)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [方向枚举](#方向枚举)
   - [ST7262 与 EK9716（原生竖屏）](#st7262-与-ek9716原生纵向)
   - [ILI9485（原生横屏 — 方向映射不同）](#ili9485原生横向--方向映射不同)
6. [RGB 并行与 SPI/I80 驱动对比](#rgb-并行接口与-spii80-驱动对比)
7. [物理分辨率与逻辑分辨率](#物理分辨率与逻辑分辨率)
8. [VSync 同步与 LVGL 刷新路径](#vsync-同步与-lvgl-刷新路径)
9. [SD 卡共享总线约束](#sd-卡共享总线约束)
10. [开发板兼容性矩阵](#开发板兼容性矩阵)
11. [与 BSP 层的集成](#与-bsp-层的集成)
12. [数据流图](#数据流图)
13. [组件交互图](#组件交互图)
14. [关键约束与陷阱](#关键约束与陷阱)
15. [相关文档](#相关文档)

---

## 简介

`display_drivers_rgb` 模块为通过 **RGB 并行（DPI）** 接口驱动的显示屏提供硬件配置层。与 SPI 或 Intel 8080（i80）面板控制器不同——后者自带片上帧缓冲 RAM（GRAM），并通过串行总线或 8/16 位数据总线接收像素数据——RGB 并行面板**没有片上帧缓冲**。ESP32-S3 自身的 PSRAM 就是帧缓冲；一个 GDMA 引擎持续把它流式传输到屏幕，并与硬件 HSYNC/VSYNC/DE/PCLK 信号保持同步。

这一结构差异使 RGB 驱动模块在 C API 层面简单得多（它*仅负责配置*，而不是面板命令驱动），但同时要求更谨慎的系统集成：PSRAM 分配、BSP 内部的 VSync 信号量同步以及 PCLK 频率预算，都是 SPI 面板不存在的关键正确性问题。

本模块中的三个驱动具有完全相同的结构体布局：

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

关于方向计算、校验状态以及这些选择在 UI 层带来的影响，请参阅 [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)，它是跨系列的权威参考文档。

---

## 架构概述

```mermaid
graph TD
    subgraph "Application Layer (核心 1)"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "BSP 层 - 每块开发板的 board_init.c"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(中断服务程序)"]
        SEM["VSync 信号量\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "ESP-IDF RGB 驱动"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["GDMA 引擎\n(连续流式传输)"]
    end

    subgraph "display_drivers_rgb 模块"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "Hardware"
        PSRAM["ESP32-S3 PSRAM\n（帧缓冲）"]
        GLASS["RGB 面板玻璃\n（HSYNC/VSYNC/DE/PCLK\n+ 16 条数据线）"]
    end

    LVGL -->|"刷新请求"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"ISR 信号量交换"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"像素变换\n（swap_xy/mirror）"| PSRAM
    GDMA -->|"连续 DMA 流"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"注册 on_vsync"| RGB
    ST7262 -->|"panel_config 传递给\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config 传递给\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config 传递给\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## 驱动清单

| 驱动 | 配置头文件 | 方向枚举 | 典型开发板 / 面板尺寸 |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c、esp32s3_8048s050c（800×480） |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c、esp32s3_8048_touch_lcd_7（800×480 / 1024×600） |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c（原生 480×272，安装时旋转 90°） |

这三个驱动都将面板初始化完全委托给 ESP-IDF 的 `esp_lcd_rgb_panel` 组件（`esp_lcd_new_rgb_panel()`）。配置结构体是本模块唯一的输出——它提供给 BSP 层的 `board_init.c`，由后者调用 ESP-IDF API。

---

## 配置结构体

### 公共字段

每个 RGB 配置结构体都包含相同的三个字段：

| 字段 | 类型 | 描述 |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | ESP-IDF RGB 面板配置：PSRAM 句柄、GDMA 设置、PCLK 频率、HSYNC/VSYNC/DE 极性、后沿/前沿时序、16 个并行数据引脚分配，以及**物理** `h_res`/`v_res`（玻璃像素数量——由接线决定，绝非虚拟值）。 |
| `orientation` | `disp_<panel>_orientation_t` | 所安装开发板的逻辑方向。在初始化时直接映射为一次 `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` 调用序列。 |
| `hor_res` | `uint16_t` | **逻辑**水平分辨率（像素），面向 LVGL。等于 `DISPLAY_WIDTH_PX`。当开发板旋转 90°/270° 时，它可能与 `panel_config.timings.h_res` 不同。 |
| `ver_res` | `uint16_t` | **逻辑**垂直分辨率（像素），面向 LVGL。等于 `DISPLAY_HEIGHT_PX`。当开发板旋转 90°/270° 时，它可能与 `panel_config.timings.v_res` 不同。 |

> **重要：** `panel_config.timings.h_res` 和 `v_res` **必须始终**等于物理玻璃像素矩阵的尺寸。它们由硬件接线决定，无法虚拟。逻辑字段 `hor_res`/`ver_res` 承载经方向校正后的开发板形状，LVGL 即基于此工作。

---

### disp_st7262_config_t

```c
/* hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_st7262_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_st7262_config_t;
```

ST7262 是一款原生横向的 800×480 RGB 控制器。它的方向枚举采用直接的 0°/90°/180°/270° 映射（见下文[方向枚举](#方向枚举)）。

---

### disp_ek9716_config_t

```c
/* hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ek9716_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ek9716_config_t;
```

EK9716 是另一款原生横向的 RGB 控制器。它的方向枚举遵循与 ST7262 相同的 0°/90°/180°/270° 映射。

---

### disp_ili9485_config_t

```c
/* hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ili9485_orientation_t orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ili9485_config_t;
```

本代码库中使用的 ILI9485 采用 **RGB565 并行模式**接线（而非其 SPI 命令接口模式）。其原生玻璃方向为**横向**（480×272），但参考开发板（`esp32s3_4827s043c`）将其安装在旋转 90° 的外壳中。因此，它的方向枚举值与另外两个驱动具有不同的 `swap_xy`/`mirror` 语义 —— 见下文。

---

## 方向枚举

### ST7262 与 EK9716（原生纵向）

ST7262 与 EK9716 的方向枚举都遵循同样的直接映射：

| 枚举值 | 旋转角度 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **注意：** 对于这些面板，`PORTRAIT` 变体对应其原生玻璃方向的 0°。

---

### ILI9485（原生横向 —— 方向映射不同）

ILI9485 的原生玻璃布局为**横向**（480×272）。`esp32s3_4827s043c` 开发板将其旋转 90° 安装在手持控制器外壳内，因此它的 `PORTRAIT` 枚举值**并不**表示 0°，而是表示旋转 90° 后的显示。该映射已在 2026-08 修正，以修复一个反射缺陷（见 [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)）：

| 枚举值 | 逻辑方向 | `swap_xy` | `mirror_x` | `mirror_y` | 行列式 | 说明 |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0°（原生） | — | — | — | +1 ✅ | 无变换 |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | 点对称 |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | swap + 镜像 X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | swap + 镜像 Y |

> ⚠️ **关键规则：** 单独使用 `swap_xy` 时，其变换矩阵的行列式为 −1（这是反射而非旋转 —— 在硬件上文字会呈镜像/反向显示）。`swap_xy` 必须且只能搭配**一个**镜像轴，才能得到真正的旋转（行列式 +1）。这在早期的修订版本中是一个已确认的硬件缺陷。完整推导见 [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## RGB 并行接口与 SPI/I80 驱动对比

```mermaid
graph LR
    subgraph "SPI / I80 面板控制器"
        S1["ILI9341、ST7796\nILI9488"]
        S2["自带 GRAM\n（帧缓冲区位于\n控制器芯片内）"]
        S3["MADCTL 寄存器 0x36\n硬件重映射\n零 CPU 开销"]
        S4["esp_lcd_panel_io_spi\n或 esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

    subgraph "RGB 并行面板 - 本模块"
        R1["ILI9485、ST7262\nEK9716"]
        R2["无 GRAM - ESP32-S3\nPSRAM 即帧缓冲区"]
        R3["swap_xy + mirror\nCPU 端像素变换\n实际代价：出现撕裂时\n需降低 PCLK"]
        R4["esp_lcd_rgb_panel\n+ GDMA 连续流"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "I80 并行 - 独立模块"
        I1["RM68120、ST7796-i80"]
        I2["Own GRAM + 8/16-bit\ndata bus (not DPI)"]
        I3["notify_flush_ready()\nor i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

有关 SPI 驱动的详细信息，请参见 [display_drivers_spi.md](display_drivers_spi.md)。有关 I80 驱动的详细信息，请参见 [display_drivers_i80.md](display_drivers_i80.md)。

| 特性 | SPI（MADCTL） | RGB 并行（本模块） | I80 并行 |
|---|---|---|---|
| 帧缓冲区位置 | 控制器 GRAM | ESP32 PSRAM | 控制器 GRAM |
| 方向切换开销 | 无开销（写寄存器） | CPU 像素变换（真实开销） | 无开销（写寄存器） |
| 是否需要 VSync | 否 | **是**（信号量对） | 否 —— `notify_flush_ready` 回调 |
| 刷新回调方式 | `notify_lvgl_flush_ready()` | VSync 信号量门控 | `i80_flush_ready_cb()` |
| PCLK / 像素时钟 | 不适用（SPI 时钟） | 关键 —— 若出现画面撕裂则需降低 | 不适用（i80 WR 选通） |
| 是否需要 PSRAM | 否 | **是**（绘制缓冲区） | 否 |

---

## 物理分辨率与逻辑分辨率

由于 RGB 并行屏无法重新映射其物理扫描分辨率，对于任何采用旋转安装的**开发板**，都存在**两组独立的分辨率**：

```
┌──────────────────────────────────────────────────────────┐
│  board_config.h (main firmware)                          │
│                                                          │
│  // Logical (LVGL-facing, portrait terms)                │
│  #define DISPLAY_WIDTH_PX              272               │
│  #define DISPLAY_HEIGHT_PX             480               │
│                                                          │
│  // Physical (glass wiring, feeds panel_config.timings)  │
│  #define DISPLAY_PANEL_PHYSICAL_WIDTH_PX    480          │
│  #define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX   272          │
└──────────────────────────────────────────────────────────┘
```

```mermaid
graph TD
    subgraph "安装方向已旋转的开发板 - 例如 esp32s3_4827s043c"
        P["物理玻璃矩阵\n480 列 x 272 行\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\n在物理与逻辑之间进行转换"]
        L["逻辑 LVGL 画布\n宽 272 x 高 480\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"物理扫描"| T
        T -->|"逻辑画布"| L
    end

    subgraph "原生方向的开发板 - 例如 esp32s3_8048s043c"
        P2["物理玻璃\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["逻辑画布\n800 x 480\nhor_res = 800  ver_res = 480\n无需变换"]
        P2 -->|"恒等"| L2
    end
```

> **为每一块 RGB 开发板都定义两组宏**，即使物理分辨率与逻辑分辨率完全相同。这样可以使旋转安装的屏幕自带说明，并避免日后更改方向时出现不易察觉的偏差。

Factory 应用采用相同的约定，只是宏名称不同：
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` —— 逻辑分辨率
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` —— 物理分辨率

---

## VSync 同步与 LVGL 刷新路径

RGB 并口屏幕需要显式的 VSync 同步来防止画面撕裂。由于 GDMA 引擎会持续将帧缓冲区推送到玻璃面板上，在任意时刻写入像素会产生半帧的显示瑕疵。BSP 层实现了一套双信号量协议：

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: 刷新请求（脏区域）
    Note over FLUSH: 可选：lv_draw_sw_rgb565_swap()<br/>（如果 DISPLAY_SWAP_COLOR_FLAG）
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: 在下一个 VSync 脉冲时执行 sem_give(sem_vsync_end)
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: 像素变换（swap_xy/镜像）<br/>写入 PSRAM 帧缓冲区
    FLUSH->>LVGL: lv_display_flush_ready()
```

**要点：**
- `sem_gui_ready` 和 `sem_vsync_end` 是在 `init_lvgl()` 中创建的二值 FreeRTOS 信号量。
- VSync 中断服务程序（`disp_on_vsync_event`）通过 `esp_lcd_rgb_panel_register_event_callbacks()` 注册。
- flush 回调会在 `sem_vsync_end` 上**阻塞**——绝不能从 ISR 上下文中调用它，也不能从无法承受阻塞的高优先级任务中调用。
- LVGL 绘制缓冲区从 PSRAM 分配（`MALLOC_CAP_SPIRAM`），因为内部 SRAM 不足以容纳 RGB 面板所需的缓冲区大小。
- 可选的 `DISPLAY_SWAP_COLOR_FLAG` 会在等待 VSync **之前**对像素缓冲区做字节交换——如果该缓冲区会在多次 flush 调用之间复用，则绝不能原地交换（参见 [Key Constraints](#关键约束与陷阱)）。

---

## SD 卡共享总线约束

若干 RGB 开发板在 RGB 并行数据总线与 SD 卡 SPI/SDIO 总线之间共用 GPIO 引脚。受影响开发板上的 BSP 层会暴露：

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

这些保护条件出现在 `board_init.c` 中，适用于：`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c` 和 `esp32s3_8048_touch_lcd_7`。

```mermaid
sequenceDiagram
    participant APP as 应用程序
    participant BSP as BSP board_init.c
    participant SD as SD 卡驱动程序
    participant RGB as RGB 面板 DMA

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: 暂停／挂起 DMA
    BSP->>SD: 为 SD 重新配置共享 GPIO 引脚
    APP->>SD: SD 读写操作
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: 释放共享 GPIO 引脚
    BSP->>RGB: 恢复 DMA，还原 RGB 引脚配置
```

> **并非所有 RGB 开发板都有这一限制。** `esp32s3_4827s043c` 没有提供 `bsp_accessFs`/`bsp_releaseFs`，因为它的 SD 卡使用专用引脚。在 RGB 开发板上访问文件系统之前，请先检查该开发板的 `board_init.c`。

完整的 SD 共享协议请参见 [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## 开发板兼容性矩阵

| 开发板 | 驱动配置结构体 | 物理分辨率 | 逻辑分辨率 | 默认方向 | `bsp_accessFs`？ |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480（竖屏） | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | 否 |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480（横屏） | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **是** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480（横屏） | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **是** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480（横屏） | 待定 —— 尚未移植 | **是** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600（横屏） | 待定 —— 尚未移植 | **是** |

> **“尚未移植”**条目：方向、PCLK 频率和触摸校准必须在每块开发板上经硬件确认后才能标记为完成。不要假定这些数值可以直接沿用到同系列的其他开发板 —— 参见 [display_drivers.md §Common pitfalls](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls)。

---

## 与 BSP 层的集成

RGB 配置结构体仅由各开发板在 BSP 组件内的 `board_init.c` 中使用。启动时的典型调用链如下：

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["Populate disp_panel_config_t\npin assignments, timings, orientation"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config, disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"方向 != 0 度？"}
    G -->|是| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|否| I["跳过变换调用"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["Create sem_gui_ready\nsem_vsync_end"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res, ver_res"]
    M --> N["Allocate PSRAM draw buffer(s)\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["启动 LVGL 滴答定时器"]
```

配置结构体中的 `orientation` 字段决定 `swap_xy`/`mirror` 的调用顺序——它是物理屏幕方向的**唯一权威来源**。`hor_res`/`ver_res` 字段会直接传递给 `lv_display_create()`，作为 LVGL 的逻辑画布尺寸。

在那些从 CMake 链接 `DEFAULT_ORIENTATION` 的开发板上（例如 `esp32s3_4827s043c`），`orientation` 字段由 CMake 层的 `ESP3D_ORIENTATION_*` 宏派生而来——物理驱动的方向与 UI 层的方向选择共享同一个唯一可信来源。完整的统一设计请参见 [display_drivers.md §UI 层方向](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation)。

---

## 数据流图

```mermaid
flowchart LR
    subgraph "LVGL 核心 1"
        LV1["lv_timer_handler()"]
        LV2["将脏区域渲染\n到绘制缓冲区\nPSRAM"]
        LV3["lvgl_flush_cb()\n每个脏区域调用一次"]
    end

    subgraph "BSP 刷新路径"
        F1["可选的 RGB565 字节交换\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\n阻塞直到 VSync 中断服务程序触发"]
        F4["esp_lcd_panel_draw_bitmap()\n像素转换到\nPSRAM 帧缓冲区"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "硬件路径"
        H1["VSync 中断服务程序\ndisp_on_vsync_event()"]
        H2["GDMA：将 PSRAM\n帧缓冲区流式传输到屏幕"]
        H3["RGB 面板屏幕\n连续光栅扫描"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"写入 PSRAM 帧缓冲区"| H2
    H2 --> H3
    H3 -->|"VSYNC 脉冲"| H1
```

---

## 组件交互图

```mermaid
graph TD
    subgraph "display_drivers_rgb 模块"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "BSP 层 - 各开发板的 board_init.c"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "Factory 应用 - 各开发板"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph "触摸控制器 - 同级模块"
        T1["touch_gt911 GT911\nI2C - 大型 RGB 面板"]
        T2["touch_ft5x06 / ft6336u\nI2C 替代方案"]
    end

    C1 -->|"被使用于"| B1
    C1 -->|"被使用于"| B2
    C2 -->|"被使用于"| B3
    C2 -->|"被使用于"| B4
    C3 -->|"被使用于"| B5
    C1 -->|"嵌入"| E1
    C2 -->|"嵌入"| E1
    C3 -->|"嵌入"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"独立驱动程序\n不使用配置结构体"| E1
    FA2 -->|"独立驱动程序\n不使用配置结构体"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Factory 应用说明：** Factory 应用（`boards/*/Factory/main/st7262.c`）实现了自己最简化的 `st7262_init()` / `st7262_flush()`，并未使用 `disp_st7262_config_t` 结构体。它直接以硬编码的配置值调用 `esp_lcd_new_rgb_panel()`。这两条代码路径是**相互独立**的——对 BSP 驱动配置结构体的修改不会自动传递到 Factory 应用。

## 关键约束与陷阱

### PCLK 频率与 `swap_xy` 的 CPU 开销

ESP-IDF 的 `esp_lcd_rgb_panel` 将 `swap_xy` 实现为逐像素的索引计算（`rgb_lcd_rotation_sw.h`），而不是未旋转面板所使用的简单 `memcpy`。这会在每次 `draw_bitmap()` 调用时明显增加 CPU 负载。

> **如果某块旋转后的 RGB 开发板出现屏幕撕裂或漂移，而同系列的未旋转开发板却没有：** 请先降低 `DISPLAY_PCLK_FREQ_HZ`（例如 `esp32s3_4827s043c` 需要从 14 MHz 降到 8 MHz）。不要想当然地认为这与 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 中记录的 flash/PSRAM 带宽问题是同一回事——两者的表现相似，但根本原因不同。

### 触摸校准是独立的

触摸控制器（GT911、FT5x06、FT6336U）拥有自己的 `swap_xy`/`invert_x`/`invert_y` 设置，它们与显示驱动的显示方向在物理上并无关联。每次显示方向发生变化时，包括在 `PORTRAIT` 与 `PORTRAIT_INVERTED` 变体之间切换时，这些设置都**必须在真实硬件上重新推导**。不存在能把显示的 `swap_xy`/`mirror` 位映射到触摸配置位的公式。参见 [display_drivers.md §Touch axis tuning](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning)。

### 切勿就地字节交换被复用的缓冲区

如果设置了 `DISPLAY_SWAP_COLOR_FLAG`，字节交换操作必须针对一个**独立的临时缓冲区**，而不是调用方的像素映射。BSP 会在 VSync 等待之前对 `px_map` 指针调用 `lv_draw_sw_rgb565_swap()`；如果 LVGL 在多次 `lvgl_flush_cb()` 调用之间复用同一个缓冲区（例如用于多行填充），就地交换会破坏除第一次之外的每一次调用。关于相关的 `gfx.c` 字节序注意事项，参见 [display_drivers.md §gfx.c pixel-count convention](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention)。

### 方向隔离：CMake → 驱动 → UI 必须保持同步

在通过 CMake 传递 `DEFAULT_ORIENTATION` 的开发板上（例如 `esp32s3_4827s043c`），配置结构体的 `orientation` 字段由一条 CMake 宏链推导而来。如果 CMake 层的值与硬编码的 C 值出现分歧，面板就会朝错误方向扫描，而 LVGL 却按另一个方向渲染——这是一种能静默通过编译的故障模式。务必让方向始终由唯一的 CMake 真值来源驱动。参见 [display_drivers.md §UI-layer orientation](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation)。

### `panel_config.timings` 中的物理分辨率必须与玻璃面板匹配

`panel_config.timings.h_res` 和 `v_res` 不是软件可配置的窗口尺寸——它们是物理玻璃的硬件像素矩阵数量。将它们设置为*逻辑*（旋转后的）分辨率会产生错误的 GDMA 时序和损坏的图像。对于旋转 90° 的安装方式，`timings.h_res` = 物理宽度（列），`timings.v_res` = 物理高度（行）——它们相对于逻辑的 `hor_res`/`ver_res` 是互换的。

### PSRAM 分配可能因碎片化而失败

RGB 面板的绘制缓冲区很大（800×480 的 RGB565 缓冲区约为 768 KB）。它们必须从 PSRAM 分配（`MALLOC_CAP_SPIRAM`）。该分配在 `init_lvgl()` 中执行，并带有记录日志的失败路径——在得出"内存足够"的结论之前，务必检查日志以及最大的空闲 PSRAM 块。参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相关文档

| 文档 | 相关性 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **主要的跨系列参考：** SPI 与 RGB 与 I80 的对比、方向数学（行列式证明）、物理分辨率与逻辑分辨率、PCLK 开销、触摸调优、`gfx.c` 像素计数约定、UI 层方向（`ESP3D_DYNAMIC_ROTATION_FEATURE`）、开发板参考表 |
| [display_drivers_spi.md](display_drivers_spi.md) | SPI 面板驱动细节（ILI9341、ST7796）——MADCTL、GRAM、零开销方向切换 |
| [display_drivers_i80.md](display_drivers_i80.md) | Intel 8080 并行驱动细节（RM68120、ST7796-i80）——`notify_flush_ready`、`i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | 采用引脚复用 SD 的 RGB 开发板所用的 SD 卡共享总线协议（`bsp_accessFs`/`bsp_releaseFs`） |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 使用本模块所初始化显示的 LVGL 屏幕系统 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | PSRAM 碎片化、堆约束、绘制缓冲区分配策略 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 如何移植新的开发板，包括 RGB 面板方向的启动调试清单 |
