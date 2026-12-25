---
title: "显示驱动 — SPI（`display_drivers_spi`）"
---

# 显示驱动 — SPI（`display_drivers_spi`）

## 简介

`display_drivers_spi` 模块是硬件抽象层（HAL）中的 SPI 面板控制器驱动层。它提供了两个兼容 ESP-IDF 的自定义 LCD 面板驱动——一个用于 **ILI9341**，另一个用于 **ST7796S** 控制器——以及一个共享的背光配置类型。两个驱动都实现了标准的 `esp_lcd_panel_t` 虚函数接口，使所有上层代码（BSP、LVGL）都能通过同一套统一的 API 驱动这两种显示控制器。

**本模块负责的部分：**

- 为每个受支持的 SPI 控制器分配、初始化并持有 `esp_lcd_panel_t` 句柄
- 管理 SPI 总线以及用于像素传输的 DMA 流水线
- 实现基于 MADCTL 的方向设置（0°/90°/180°/270°），且每帧的 CPU 开销为零
- 提供 `on_color_trans_done` ISR 回调钩子，在 DMA 传输完成后释放 LVGL 的渲染缓冲区
- 暴露 `backlight_config_t` 类型，用于基于 GPIO 或 PWM 的背光控制

**本模块不负责的部分：**

- RGB 并行面板驱动 → 参见 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel 8080（i80）并行面板驱动 → 参见 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- 触摸控制器配置 → 参见 [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- 各开发板的引脚分配以及 LVGL 刷新回调的连接 → 参见 [`bsp_board_initialization.md`](bsp_board_initialization.md)
- 方向计算、SPI 与 RGB 面板系列的对比、`gfx.c` 的像素计数约定 → 参见 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## 模块在 HAL 中的位置

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← 当前模块"]
    I80["display_drivers_i80"]
    RGB["display_drivers_rgb"]
    TOUCH["touch_controllers"]
    BOARD_INIT["bsp_board_initialization"]
    IO_EXP["io_expanders"]
    BUS["bus_drivers"]
    PHYS["physical_inputs"]

    HAL --> BSP
    HAL --> CURRENT
    HAL --> I80
    HAL --> RGB
    HAL --> TOUCH
    HAL --> BOARD_INIT
    HAL --> IO_EXP
    HAL --> BUS
    HAL --> PHYS

    BOARD_INIT -->|"调用 configure / get_panel_handle\n连接 lvgl_flush_cb"| CURRENT
    CURRENT -->|"可能与……共用 SPI 总线"| TOUCH
```

---

## 文件映射

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
└── disp_backlight/
    └── disp_backlight_config.h  backlight_config_t (GPIO or LEDC PWM)
```

---

## 组件架构

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n(初始化命令表)"]
            ILI_PANEL["ili9341_panel_t\n(内部状态)"]
            ILI_CONF["ili9341_spi_configure()\n(公共入口点)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(内部状态)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(公共入口点)"]
        end

        BL_CFG["backlight_config_t\n(disp_backlight_config.h)"]
    end

    ILI_CFG --> ILI_CONF
    ILI_CMD --> ILI_CONF
    ILI_CONF --> ILI_PANEL
    ILI_CONF --> ILI_GET

    ST_CFG1 --> ST_NEW
    ST_CFG2 --> ST_NEW
    ST_NEW --> ST_PANEL
```

`ili9341_panel_t` 和 `lcd_panel_t`（ST7796 的内部结构体）都是私有的堆分配对象，它们把 `esp_lcd_panel_t` 作为第一个成员，因此可以安全地通过 `__containerof` 进行转换。所有面板操作都通过 `esp_lcd_panel_t` 虚表分发，从不直接调用。

---

## 支持的控制器与开发板映射

| 控制器 | 典型分辨率 | 开发板 |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`、`esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911` |

关键开发板说明：

- **`pibot_pendant_v1_0`** — 主要的手持控制器目标。ILI9341 采用纵向方向。另外在 `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` 中还有一个独立的 ILI9341 驱动，供出厂应用使用（独立于本模块）。
- **`esp32_2432s028r`** — ILI9341 与 XPT2046 触摸控制器共享 SPI 总线（`spi_bus.is_master = false`）。
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S 带有 MADCTL 特殊处理（`0x88`），绕过方向枚举。已在 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) 中记录。
- **`esp32s3_bzm_tft35_gt911`** — ST7796S 搭配 GT911 触摸（I²C）；方向尚未经硬件验证。

---

## 初始化流程

### ILI9341 — 单次调用配置模式

`ili9341_spi_configure()` 负责完整的生命周期：SPI 总线、panel IO、面板创建、复位、初始化、方向和背光。

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - backlight GPIO\ninitially OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- 是 --> BUS["spi_bus_initialize()"]
    IS_MASTER -- 否 --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\nalloc ili9341_panel_t\nwire vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\nHW GPIO pulse or SW SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\npower/timing/gamma table\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\nper orientation enum"]
    ORIENT --> INV{反色?}
    INV -- 是 --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- 否 --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - 背光开启"]
    BL_ON --> DONE["return ESP_OK\npanel_handle 存储在静态变量中"]
```

在此调用之后，BSP 使用 `ili9341_spi_get_panel_handle()` 获取面板句柄，并将其传递给 `init_lvgl()`。

### ST7796S — 调用方管理总线 + 工厂创建模式

BSP 必须在调用 `esp_lcd_new_panel_st7796()` 之前初始化 SPI 总线并创建面板 IO 句柄，该函数随后会原子地执行复位、初始化和方向设置。

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\nwire vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma ext cmd2 → DISPON"]
    INIT --> SWAP{landscape or\nlandscape_invert?}
    SWAP -- 是 --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- 否 --> MIR
    SXY --> MIR{portrait_invert or\nlandscape_invert?}
    MIR -- 是 --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- 否 --> RET
    MIRXY --> RET["return ESP_OK\nhandle via *disp_panel"]
```

---

## MADCTL 方向参考

两个驱动都使用 MADCTL 寄存器（0x36），通过三个位来设置方向：

| 位 | 掩码 | 含义 |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | 交换行/列（轴转置） |
| MX | `LCD_CMD_MX_BIT` | X 镜像（列地址方向） |
| MY | `LCD_CMD_MY_BIT` | Y 镜像（行地址方向） |

**ILI9341 方向表**（由 `ili9341_spi_configure()` 应用）：

| 枚举 | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**ST7796 方向表**（在 `esp_lcd_new_panel_st7796()` 内部应用）：

| 枚举 | swap_xy | 镜像 (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ 不带任何镜像的 `swap_xy` 是一次**反射**，而不是旋转——`landscape` 的 ST7796 情况可能需要针对特定开发板的 MADCTL 覆盖。有关证明以及各开发板的变通取值，请参阅 [`display_drivers.md § 方向计算`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## LVGL 刷新流水线

SPI 面板控制器自带 GRAM，因此 MCU 只需通过 DMA 推送发生变化的像素矩形区域。随后面板会自主把其 GRAM 扫描输出到玻璃上，与 SPI 活动无关。

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant BSP as lvgl_flush_cb（BSP）
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done（ISR）
    participant NOTIFY as notify_lvgl_flush_ready（BSP）

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET（0x2A）+ RASET（0x2B）+ RAMWR（0x2C）+ 像素数据
    Note over DMA: 异步 DMA 传输进行中
    DMA->>ISR: 传输完成中断
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: 渲染缓冲区已释放 —— 下一帧可以开始
```

**各 SPI 开发板的刷新信号模型：**

| 模型 | 开发板 | 机制 |
|---|---|---|
| **异步（推荐）** | 本仓库中的所有 SPI 开发板 | 面板 IO 配置中的 `on_color_trans_done` 回调 → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **同步** | 旧版 / 简单开发板 | 在 `lvgl_flush_cb()` 结束时直接调用 `lv_disp_flush_ready()`，阻塞直到 SPI 传输完成 |

> 异步模型让 LVGL 在 DMA 排空当前缓冲区的同时准备下一个渲染缓冲区——这在受限的 SPI 时钟下对保持流畅的 30+ FPS 至关重要。

**⚠️ LVGL 线程约束：** `lv_disp_flush_ready()` 只能从 LVGL 任务（Core 1）中调用，或通过 ISR 安全的包装函数调用。切勿在 SPI 中断服务程序中直接调用它而不经过 `notify_lvgl_flush_ready()` 这一间接层。

---

## 背光配置

`backlight_config_t`（来自 `disp_backlight_config.h`）是所有 SPI 开发板共用的背光控制类型。它同时支持简单的 GPIO 控制和通过 LEDC 实现的 PWM 调光。

| 字段 | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ 使用 | ✓ 使用 |
| `output_invert` | ✓ 使用 | ✓ 使用 |
| `timer_idx`, `channel_idx` | 忽略 | ✓ 使用 |
| `duty`, `freq_hz`, `resolution_bits` | 忽略 | ✓ 使用 |

ILI9341 驱动使用 `spi_ili9341_config_t` 的 `backlight` 子结构，以内联方式管理自己的背光（简单的 `gpio_set_level()`）。对于独立于面板驱动来管理背光的 BSP，可使用 `backlight_config_t`。

---

## 面板操作汇总

两个驱动都实现了完全相同的 `esp_lcd_panel_t` 虚函数表：

| 操作 | ILI9341 函数 | ST7796 函数 | SPI 命令 |
|---|---|---|---|
| 删除 | `panel_ili9341_del` | `lcd_panel_del` | —（仅释放） |
| 复位 | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01`（SW） |
| 初始化 | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| 绘制位图 | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| 镜像 | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| 交换 XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| 颜色反转 | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| 设置间隙 | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | —（保存，绘制时使用） |
| 显示开/关 | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

## 详细组件参考

关于逐函数的文档、配置字段说明、初始化命令表详解以及公共 API 签名，请参见：

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** —— 本模块中全部三个驱动的完整组件参考

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 与 RGB 面板系列对比；方向/旋转计算；`swap_xy` 的 PCLK 开销；`gfx.c` 的像素计数约定；`ESP3D_DYNAMIC_ROTATION_FEATURE`；完整的开发板参考表 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 各驱动的组件参考：配置结构体、面板结构体、操作表、初始化流程图、公共 API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80 并行总线驱动（RM68120、ST7796 i80） |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 并行驱动（EK9716、ILI9485、ST7262） |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 各开发板的 `board_init.c` —— 调用这些驱动并接入 `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | 显示相关的 BSP 初始化：刷新回调、vsync 事件、刷新就绪信号 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 触摸控制器 —— 方向必须与显示屏独立校准 |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 新 SPI 开发板的移植步骤 |
