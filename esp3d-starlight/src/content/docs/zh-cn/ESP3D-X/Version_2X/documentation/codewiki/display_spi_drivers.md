---
title: "显示驱动 — SPI（`display_drivers_spi`）"
---

# 显示驱动 — SPI（`display_drivers_spi`）

## 简介

`display_drivers_spi` 模块是硬件抽象层（HAL）中的 SPI 面板控制器驱动层。它提供了两个兼容 ESP-IDF 的自定义 LCD 面板驱动——一个用于 **ILI9341**，一个用于 **ST7796S** 控制器——以及一个共享的背光配置类型。自 a14 起，它还包含 1.47 英寸开发板的两款驱动：**JD9853**（自有面板驱动 + 包装器）和 **ST7789**（对 ESP-IDF 面板驱动的包装），参见 [JD9853 与 ST7789](#jd9853-与-st7789--单次调用封装a14)。这两款驱动都实现了标准的 `esp_lcd_panel_t` 虚函数接口，使所有上层代码（BSP、LVGL）都能通过同一套统一 API 驱动任一款显示控制器。

**本模块负责的部分：**

- 为每个受支持的 SPI 控制器分配、初始化并持有 `esp_lcd_panel_t` 句柄
- 管理 SPI 总线以及用于像素传输的 DMA 流水线
- 实现基于 MADCTL 的方向设置（0°/90°/180°/270°），且不产生任何逐帧 CPU 开销
- 提供 `on_color_trans_done` ISR 回调钩子，在 DMA 传输完成后释放 LVGL 的渲染缓冲区
- 暴露 `backlight_config_t` 类型，用于基于 GPIO 或 PWM 的背光控制

**本模块不负责的部分：**

- RGB 并行面板驱动 → 参见 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Intel 8080（i80）并行面板驱动 → 参见 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- 触摸控制器配置 → 参见 [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- 各开发板的引脚分配与 LVGL 刷新回调连接 → 参见 [`bsp_board_initialization.md`](bsp_board_initialization.md)
- 方向计算、SPI 与 RGB 面板系列对比、`gfx.c` 像素计数约定 → 参见 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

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

    BOARD_INIT -->|"calls configure / get_panel_handle\nwires lvgl_flush_cb"| CURRENT
    CURRENT -->|"可能与……共享 SPI 总线"| TOUCH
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
├── disp_jd9853/                 (a14, 1.47" boards)
│   ├── disp_jd9853_config.h     spi_jd9853_config_t, spi_jd9853_orientation_t
│   ├── disp_jd9853_spi.c/.h     jd9853_spi_configure() wrapper + handle getters
│   └── jd9853.c/.h              JD9853 panel driver + esp_lcd_new_panel_jd9853()
├── disp_st7789/                 (a14, 1.47" boards)
│   ├── disp_st7789_config.h     spi_st7789_config_t, spi_st7789_orientation_t
│   └── disp_st7789_spi.c/.h     st7789_spi_configure() wrapper around ESP-IDF esp_lcd_new_panel_st7789()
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
            ILI_CMD["ili9341_init_cmd_t\n（初始化命令表）"]
            ILI_PANEL["ili9341_panel_t\n（内部状态）"]
            ILI_CONF["ili9341_spi_configure()\n（公共入口点）"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n（内部状态）"]
            ST_NEW["esp_lcd_new_panel_st7796()\n（公共入口点）"]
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

`ili9341_panel_t` 和 `lcd_panel_t`（ST7796 的内部结构体）都是私有的堆分配对象，它们把 `esp_lcd_panel_t` 作为第一个成员进行扩展，因此可以安全地通过 `__containerof` 进行转换。所有面板操作都经由 `esp_lcd_panel_t` 虚表分发，从不直接调用。

---

## 支持的控制器与开发板映射

| 控制器 | 典型分辨率 | 开发板 |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`、`esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911` |
| **JD9853**（a14） | 172 × 320 | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **ST7789**（a14） | 172 × 320 | [`ESP32_S3_LCD_1_47B`](esp32_s3_lcd_1_47b.md) |

关键开发板说明：

- **`pibot_pendant_v1_0`** —— 主要的手持控制器目标。ILI9341 采用纵向方向。此外，`boards/pibot_pendant_v1_0/Factory/main/ili9341.c` 中还有一个独立的 ILI9341 驱动，供出厂应用使用（与本模块无关）。
- **`esp32_2432s028r`** —— ILI9341 与 XPT2046 触摸控制器共享 SPI 总线（`spi_bus.is_master = false`）。
- **`esp32_3248s035r` / `esp32_3248s035c`** —— ST7796S 带有 MADCTL 特殊处理（`0x88`），绕过方向枚举。已在 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) 中记录。
- **`esp32s3_bzm_tft35_gt911`** —— ST7796S 搭配 GT911 触摸（I²C）；方向尚未经硬件验证。
- **`ESP32_S3_TOUCH_LCD_1_47` / `ESP32_S3_LCD_1_47B`** —— 1.47" IPS 屏，172 个可见列居中于 240 列的控制器 RAM（`col_offset = 34`），开启颜色反转，纵向模式已在硬件上验证。小型 UI 层级（LVGL 部分缓冲区，RGB565 在 BSP 刷新回调中做字节交换）。

---

## 初始化流程

### ILI9341 —— 单次调用配置模式

`ili9341_spi_configure()` 负责完整的生命周期：SPI 总线、面板 IO、面板创建、复位、初始化、方向和背光。

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - 背光 GPIO\n初始为 OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- 是 --> BUS["spi_bus_initialize()"]
    IS_MASTER -- 否 --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\n分配 ili9341_panel_t\n挂接 vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\n硬件 GPIO 脉冲或软件 SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\n电源/时序/gamma 表\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\n按方向枚举值"]
    ORIENT --> INV{invert_colors?}
    INV -- 是 --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- 否 --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - 背光开启"]
    BL_ON --> DONE["return ESP_OK\npanel_handle 存储在静态变量中"]
```

此调用之后，BSP 通过 `ili9341_spi_get_panel_handle()` 获取面板句柄，并将其传递给 `init_lvgl()`。

### ST7796S —— 调用方管理总线 + 工厂创建模式

BSP 必须先初始化 SPI 总线并创建面板 IO 句柄，然后再调用 `esp_lcd_new_panel_st7796()`，该函数随后会原子地完成复位、初始化和方向设置。

```mermaid
flowchart TD
    BSP_WORK["BSP（board_init.c）：\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\n绑定 vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma 扩展命令 cmd2 → DISPON"]
    INIT --> SWAP{横向或\nlandscape_invert？}
    SWAP -- 是 --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- 否 --> MIR
    SXY --> MIR{portrait_invert 或\nlandscape_invert？}
    MIR -- 是 --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- 否 --> RET
    MIRXY --> RET["return ESP_OK\n通过 *disp_panel 处理"]
```

### JD9853 与 ST7789 —— 单次调用封装（a14）

两者都遵循 ILI9341 的模式：一次 `*_spi_configure(&config)` 调用负责背光 GPIO（先关闭）、SPI 总线（`is_master`）、面板 IO（SPI 模式 0，队列深度 10）、面板创建、方向、列偏移、反色以及打开背光。句柄通过 `jd9853_spi_get_panel_handle()` / `jd9853_spi_get_io_handle()`（分别是 `st7789_spi_*`）读回；BSP 在 IO 句柄上注册自己的 `on_color_trans_done` 回调。除前缀之外，配置结构体完全相同；额外的字段是 `display.col_offset`（沿短边的可视区域偏移，172 × 320 时为 34）。

| | JD9853 (`disp_jd9853`) | ST7789 (`disp_st7789`) |
|---|---|---|
| 面板驱动 | 自带的 `jd9853.c`（`esp_lcd_new_panel_jd9853()`），基于 Espressif 模板修改 | ESP-IDF 的 `esp_lcd_new_panel_st7789()`，组件仅对其做封装 |
| 复位 / 初始化 | 位于 `esp_lcd_new_panel_jd9853()` 内部：硬件复位脉冲（或 SWRESET）、SLPOUT、MADCTL、COLMOD，然后是 Waveshare 厂商序列（未改动，以 DISPON 结束） | 封装依次调用 `esp_lcd_panel_reset()`、`esp_lcd_panel_init()`，最后调用 `esp_lcd_panel_disp_on_off(true)` |
| 像素格式 | 仅 RGB565（`bits_per_pixel` 必须为 16：厂商序列强制 COLMOD `0x05`） | RGB565（16 bpp） |
| 反色 | 当 `invert_colors` 时调用 `esp_lcd_panel_invert_color()`（失败仅记录日志） | 始终按配置值应用 |

方向表（两者相同；来自 Waveshare 参考实现 —— 不是 ST7796 驱动的 4 种组合表）。当交换 X/Y 时，列偏移会移到另一个轴上：

| 枚举值 | swap_xy | mirror_x | mirror_y | 间隙 (x, y) |
|---|---|---|---|---|
| `PORTRAIT` | ✗ | ✗ | ✗ | (`col_offset`, 0) |
| `LANDSCAPE` | ✓ | ✓ | ✗ | (0, `col_offset`) |
| `PORTRAIT_INVERTED` | ✗ | ✓ | ✓ | (`col_offset`, 0) |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✓ | (0, `col_offset`) |

只有 `PORTRAIT` 在硬件上经过验证（两块开发板都是如此）。JD9853 的 `draw_bitmap` 会把间隙加到窗口上，并像其他驱动一样发送 CASET / RASET / RAMWR。

---

## MADCTL 方向参考

两个驱动都使用 MADCTL 寄存器（0x36），通过三个位来设置方向：

| 位 | 掩码 | 含义 |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | 交换行/列（轴转置） |
| MX | `LCD_CMD_MX_BIT` | X 镜像（列地址方向） |
| MY | `LCD_CMD_MY_BIT` | Y 镜像（行地址方向） |

**ILI9341 方向表**（由 `ili9341_spi_configure()` 应用）：

| 枚举值 | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**ST7796 方向表**（在 `esp_lcd_new_panel_st7796()` 内部应用）：

| 枚举值 | swap_xy | 镜像 (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ 不带任何镜像的 `swap_xy` 是**反射**，而不是旋转 —— `landscape` 的 ST7796 情况可能需要针对具体开发板的 MADCTL 覆盖。证明以及各开发板的变通取值见 [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)。

---

## LVGL 刷新流水线

SPI 面板控制器自带 GRAM，因此 MCU 只需通过 DMA 推送发生变化的像素矩形区域。之后面板会自主把 GRAM 扫描输出到玻璃面板，与 SPI 活动无关。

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
    Note over LVGL: 渲染缓冲区已释放 - 下一帧可以开始
```

**各 SPI 开发板的刷新信号模型：**

| 模型 | 开发板 | 机制 |
|---|---|---|
| **异步（推荐）** | 本仓库中的所有 SPI 开发板 | 面板 IO 配置中的 `on_color_trans_done` 回调 → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **同步** | 旧版 / 简单开发板 | 在 `lvgl_flush_cb()` 末尾直接调用 `lv_disp_flush_ready()`，阻塞直到 SPI 传输完成 |

> 异步模型让 LVGL 在 DMA 排空当前缓冲区的同时准备下一个渲染缓冲区——在受限的 SPI 时钟下保持流畅的 30+ FPS 至关重要。

**⚠️ LVGL 线程约束：** `lv_disp_flush_ready()` 只能从 LVGL 任务（Core 1）调用，或通过 ISR 安全的包装函数调用。切勿在没有 `notify_lvgl_flush_ready()` 间接层的情况下直接从 SPI ISR 中调用它。

---

## 背光配置

`backlight_config_t`（来自 `disp_backlight_config.h`）是所有 SPI 开发板共用的背光控制类型。它同时支持简单的 GPIO 控制和通过 LEDC 实现的 PWM 调光。

| 字段 | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ 使用 | ✓ 使用 |
| `output_invert` | ✓ 使用 | ✓ 使用 |
| `timer_idx`、`channel_idx` | 忽略 | ✓ 使用 |
| `duty`、`freq_hz`、`resolution_bits` | 忽略 | ✓ 使用 |

ILI9341 驱动使用 `spi_ili9341_config_t` 的 `backlight` 子结构，以内联方式（简单的 `gpio_set_level()`）管理自己的背光。对于独立于面板驱动来管理背光的 BSP，可以使用 `backlight_config_t`。

---

## 面板操作汇总

两个驱动都实现了完全相同的 `esp_lcd_panel_t` 虚函数表：

| 操作 | ILI9341 函数 | ST7796 函数 | SPI 命令 |
|---|---|---|---|
| 删除 | `panel_ili9341_del` | `lcd_panel_del` | —（仅释放内存） |
| 复位 | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01`（SW） |
| 初始化 | `panel_ili9341_init` | `lcd_panel_init` | `0x11`、`0x36`、`0x3A`、`0xE0`、`0xE1`、`0x29` |
| 绘制位图 | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`、`0x2B`、`0x2C` |
| 镜像 | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| 交换 XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| 颜色反转 | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| 设置间隙 | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | —（保存，绘制时使用） |
| 显示开/关 | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## 详细组件参考

有关各函数的文档、配置字段说明、初始化命令表详解以及公共 API 签名，请参见：

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** —— 本模块中全部三个驱动的完整组件参考

---

## 相关文档

| 文档 | 内容 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 与 RGB 面板系列对比；方向/旋转计算；`swap_xy` 的 PCLK 开销；`gfx.c` 像素计数约定；`ESP3D_DYNAMIC_ROTATION_FEATURE`；完整开发板参考表 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 各驱动的组件参考：配置结构体、面板结构体、操作表、初始化流程图、公共 API |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | I80 并行总线驱动（RM68120、ST7796 i80） |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 并行驱动（EK9716、ILI9485、ST7262） |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 各开发板的 `board_init.c`——调用这些驱动并接入 `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | 显示相关的 BSP 初始化：刷新回调、vsync 事件、刷新完成信号 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 触摸控制器——方向必须独立于显示器进行校准 |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 新 SPI 开发板的移植步骤 |
