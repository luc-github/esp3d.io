---
title: "显示驱动 — Intel 8080（i80）并行总线"
---

# 显示驱动 — Intel 8080（i80）并行总线

## 简介

`display_drivers_i80` 模块为 **Intel 8080（i80）并行总线**提供兼容 ESP-IDF 的 LCD 面板驱动，该总线也被称为 "8080-compatible MCU interface" 或 "8-bit/16-bit parallel" 接口。与 SPI（串行）或 RGB 流式接口不同，i80 总线通过一条较宽的并行数据总线（8 条或 16 条数据线）传输像素数据，因此带宽显著高于 SPI，同时又保留了由 MCU 控制的时序 —— 这对于 ESP32-S3 上的中大型显示屏是一项关键优势。

该模块位于硬件抽象层（HAL）中，与 [display_drivers_spi.md](display_drivers_spi.md) 和 [display_drivers_rgb.md](display_drivers_rgb.md) 处于同一层级。它只被特定开发板的 BSP 代码调用；应用层（LVGL、UI Manager）从不直接调用它。

目前支持两个控制器系列：

| 子驱动 | 控制器 | 总线 | 典型开发板 |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 16 位 | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796（i80 模式） | i80 8/16 位 | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## 架构概述

每个子驱动由三个文件组成，构成两个不同的层次：

```
┌─────────────────────────────────────────────────┐
│              BSP  (board_init.c)                │  ← board-specific pin config + lifecycle
├─────────────────────────────────────────────────┤
│  WRAPPER LAYER   disp_<ic>.c / disp_<ic>.h      │  ← bus/IO init, flush-ready plumbing
├─────────────────────────────────────────────────┤
│  PANEL LAYER     <ic>_panel.c / <ic>_panel.h    │  ← esp_lcd_panel_t vtable implementation
├─────────────────────────────────────────────────┤
│  ESP-IDF esp_lcd  (esp_lcd_panel_io / ops)      │  ← IDF i80 bus + DMA engine
└─────────────────────────────────────────────────┘
```

### 各层职责

| 层 | 文件 | 职责 |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | 引脚映射、配置结构体、调用 `disp_<ic>_configure()`、连接 LVGL 刷新链 |
| Wrapper | `disp_<ic>.c`、`disp_<ic>.h` | 创建 i80 总线与面板 IO 句柄，保存静态句柄，注入 `on_color_trans_done` 中断服务钩子，提供 `get_panel_handle()` / `get_io_handle()` |
| Panel | `<ic>_panel.c`、`<ic>_panel.h` | 实现完整的 `esp_lcd_panel_t` 虚函数表：`init`、`reset`、`draw_bitmap`、`mirror`、`swap_xy`、`invert_color`、`set_gap`、`disp_on_off`、`del` |

---

## 组件示意图

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\n或 disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["封装 - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ ISR 上下文"]
    end

    subgraph PNL_RM["面板 - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t 虚函数表]
    end

    subgraph WRP_ST["封装 - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ ISR context"]
    end

    subgraph PNL_ST["面板 - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t 虚函数表]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[DMA 引擎 / 中断服务程序]
    end

    subgraph LVGL["LVGL"]
        LVD[lv_display_t]
        LFR[lv_display_flush_ready]
    end

    BI --> ILCD
    BI --> ILVGL
    ILVGL --> LVD
    ILVGL --> LCB
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_RM
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_ST

    ILCD --> WCfg_RM
    ILCD --> WCfg_ST

    WCfg_RM --> BUS
    WCfg_RM --> PIO
    WCfg_RM --> PNEW_RM
    PNEW_RM --> PT_RM
    PT_RM --> DMA
    DMA -- on_color_trans_done --> WISR_RM
    WISR_RM --> IRCB
    IRCB --> LFR

    WCfg_ST --> BUS
    WCfg_ST --> PIO
    WCfg_ST --> PNEW_ST
    PNEW_ST --> PT_ST
    PT_ST --> DMA
    DMA -- on_color_trans_done --> WISR_ST
    WISR_ST --> IRCB
    IRCB --> LFR

    WIO_RM -.-> PIO
    WPH_RM -.-> PT_RM
    WIO_ST -.-> PIO
    WPH_ST -.-> PT_ST
```

---

## 文件结构

```
hardware/drivers_video_i80/
├── disp_rm68120/
│   ├── disp_rm68120.h          # Public API — configure, get_panel/io_handle
│   ├── disp_rm68120.c          # Wrapper: bus/IO creation, ISR routing
│   ├── disp_rm68120_config.h   # disp_rm68120_config_t, orientation enum, callback typedef
│   ├── rm68120_panel.h         # esp_lcd_new_panel_rm68120() declaration
│   └── rm68120_panel.c         # Panel vtable implementation + init register sequence
└── disp_st7796_i80/
    ├── disp_st7796_i80.h       # Public API — configure, get_panel/io_handle
    ├── disp_st7796_i80.c       # Wrapper: bus/IO creation, ISR routing
    ├── disp_st7796_i80_config.h# disp_st7796_i80_config_t, orientation enum, callback typedef
    ├── st7796_i80_panel.h      # esp_lcd_new_panel_st7796_i80() declaration
    └── st7796_i80_panel.c      # Panel vtable implementation + init register sequence
```

---

## 子驱动：RM68120（`disp_rm68120`）

### 概述

RM68120 是 Raydium 的 TFT LCD 控制器，在 i80 16 位并行总线上最高支持 480×800 分辨率。它用于 **ESP32-S3 HMI 4.3″ 开发板**（`esp32s3_hmi43v3`）。

RM68120 的初始化序列非常庞大：它会编程三组完整的逐通道 gamma 曲线（红色 D100h–D134h、绿色 D200h–D234h、蓝色 D300h–D334h，以及用于第二组通道的 D400h–D634h）、AVDD/AVEE/VCL/VGLX 稳压器（B000h–BA02h）、显示时序控制（C80xh）以及防撕裂输出，然后才发出 SLEEP OUT、MADCTL、COLMOD 和 DISPON 命令。

### 配置结构

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h

typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC/RS, pclk_hz, lcd_cmd_bits (16-bit)
    esp_lcd_panel_dev_config_t    panel_config;  // RST GPIO, bits_per_pixel, RGB element order
    disp_rm68120_orientation_t    orientation;   // Portrait / Landscape / inverted variants
    uint16_t                      hor_res;       // Native horizontal resolution (pixels)
    uint16_t                      ver_res;       // Native vertical resolution (pixels)
} disp_rm68120_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_rm68120_flush_ready_cb_t)(void);
```

#### 方向枚举

| 值 | 角度 | MADCTL 字节 | 宽/高交换 |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | 否 |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | 是 |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | 否 |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | 是 |

面板结构体还会保存一个由方向推导出的 `scr_dir_t` 方向值（`SCR_DIR_LRTB`、`SCR_DIR_TBLR` 等），用于编码物理帧缓冲区的扫描方向。

### 公共 API

```c
// Initialize the i80 bus, panel IO, and RM68120 panel.
// flush_ready_cb is called from the DMA ISR when a pixel transfer completes.
esp_err_t disp_rm68120_configure(const disp_rm68120_config_t *config,
                                  disp_rm68120_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for use with esp_lcd_panel_* ops and LVGL user data.
esp_lcd_panel_handle_t disp_rm68120_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### 内部面板结构体（`rm68120_panel_t`）

```c
typedef struct {
    esp_lcd_panel_t          base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                      reset_gpio_num;
    bool                     reset_level;
    uint16_t                 width;          // effective after orientation swap
    uint16_t                 height;
    uint8_t                  dir;            // scr_dir_t scan direction
    int                      x_gap;
    int                      y_gap;
    unsigned int             bits_per_pixel;
    uint8_t                  madctl_val;     // current MADCTL register value (3600h)
    uint8_t                  colmod_cal;     // current COLMOD register value (3A00h)
} rm68120_panel_t;
```

### 面板 Vtable 操作

| 功能 | 说明 |
|---|---|
| `panel_rm68120_reset` | 硬件 GPIO 复位（20 ms 置位 + 20 ms 释放）或软件 `SWRESET` |
| `panel_rm68120_init` | 运行 `rm68120_reg_config()`，然后 SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | 通过 4 次独立的 8 位寄存器写入设置列窗口（CASET），通过 4 次写入设置行窗口（RASET），然后 `RAMWR` + DMA 颜色突发传输 |
| `panel_rm68120_mirror` | 更新实时 MADCTL 寄存器的 `MX` / `MY` 位 |
| `panel_rm68120_swap_xy` | 更新实时 MADCTL 寄存器的 `MV` 位 |
| `panel_rm68120_invert_color` | 发送 `INVON` 或 `INVOFF` |
| `panel_rm68120_set_gap` | 保存每次 `draw_bitmap` 时应用的 x/y 像素偏移 |
| `panel_rm68120_disp_off` | 发送 `DISPOFF` 或 `DISPON` |
| `panel_rm68120_del` | 复位 RST GPIO 并释放面板结构体 |

> **RM68120 寄存器协议说明：** 与标准 MIPI DCS 中一条命令后跟数据载荷在单次事务中完成不同，RM68120 在 i80 总线上把每个命令字节及其顺序字节索引编码为一个 16 位字。例如，CASET 的第一个字节以 `(LCD_CMD_CASET << 8) + 0` 发送，第二个以 `(LCD_CMD_CASET << 8) + 1` 发送，依此类推。这就是 `draw_bitmap` 发出**八次独立的 `tx_param` 调用**（四次用于 CASET，四次用于 RASET）而不是两个 4 字节载荷的原因。

---

## 子驱动：ST7796 i80（`disp_st7796_i80`）

### 概述

ST7796 是 Sitronix 的 TFT LCD 控制器，同时具备 SPI 和并行接口两种模式。本子驱动介绍 **ZX3D50CE02S 开发板**（`esp32s3_zx3d50ce02s_usrc_4832`）上使用的 **i80（并行）版本**。同一控制器的 SPI 版本在 [display_drivers_spi.md](display_drivers_spi.md) 中介绍。

与 RM68120 不同，ST7796 i80 面板使用标准 MIPI DCS 命令帧格式：CASET/RASET 作为单个 4 字节载荷事务发送。颜色反转（`INVON`）在 `disp_st7796_i80_configure()` 中于 `panel.init()` 之后立即默认应用。如果方向为横向，配置时还会自动应用 `swap_xy`。

### 配置结构体

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h

typedef struct {
    esp_lcd_i80_bus_config_t       bus_config;   // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t  io_config;    // CS, DC, pclk_hz, lcd_cmd_bits
    esp_lcd_panel_dev_config_t     panel_config; // RST GPIO, bits_per_pixel, RGB element order
    disp_st7796_i80_orientation_t  orientation;  // Portrait / Landscape / inverted
    uint16_t                       hor_res;      // Horizontal resolution (pixels)
    uint16_t                       ver_res;      // Vertical resolution (pixels)
} disp_st7796_i80_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

#### 方向枚举

| 取值 | 角度 |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### 公共 API

```c
// Initialize the i80 bus, panel IO, and ST7796 panel.
// Also applies invert_color and swap_xy post-init when landscape orientation is selected.
esp_err_t disp_st7796_i80_configure(const disp_st7796_i80_config_t *config,
                                     disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for LVGL / esp_lcd_panel_* calls.
esp_lcd_panel_handle_t disp_st7796_i80_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

### 内部面板结构体（`st7796_i80_panel_t`）

```c
typedef struct {
    esp_lcd_panel_t           base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;     // current MADCTL register value
    uint8_t                   colmod_cal;     // current COLMOD register value
} st7796_i80_panel_t;
```

### 面板 Vtable 操作

| 函数 | 描述 |
|---|---|
| `panel_st7796_i80_reset` | 硬件 GPIO 复位（10 ms 脉冲）或软件 `SWRESET`（20 ms 延时） |
| `panel_st7796_i80_init` | SLEEP OUT（100 ms）→ MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET（4 字节载荷）、RASET（4 字节载荷）、`RAMWR` + DMA 颜色突发传输 |
| `panel_st7796_i80_mirror` | 更新当前 MADCTL 寄存器的 `MX` / `MY` 位 |
| `panel_st7796_i80_swap_xy` | 更新当前 MADCTL 寄存器的 `MV` 位 |
| `panel_st7796_i80_invert_color` | 发送 `INVON` 或 `INVOFF` |
| `panel_st7796_i80_set_gap` | 存储 x/y 像素偏移 |
| `panel_st7796_i80_disp_off` | 发送 `DISPOFF` 或 `DISPON` |
| `panel_st7796_i80_del` | 复位 RST GPIO 并释放面板结构体 |

---

## 数据流：LVGL → DMA → Flush Ready

i80 的刷新路径完全是异步的，并由 DMA 驱动。LVGL 任务提交一个像素缓冲区后立即返回；只有在 ISR 发出完成信号之后，LVGL 才能渲染下一帧。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务（核心 1）
    participant BSP as lvgl_flush_cb（BSP）
    participant Panel as 面板 draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as DMA 完成 ISR
    participant Wrapper as notify_flush_ready（ISR 上下文）
    participant CB as i80_flush_ready_cb（BSP）

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: 可选颜色交换（lv_draw_sw_rgb565_swap）
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - 设置列窗口
    Panel->>IDF: tx_param(RASET) - 设置行窗口
    Panel->>IDF: tx_color(RAMWR, px_map, len) - 启动 DMA 突发传输
    note over IDF: DMA 传输进行中（非阻塞）
    IDF-->>ISR: on_color_trans_done 回调被触发
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb()[即 BSP 中的 i80_flush_ready_cb]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: 渲染下一个脏区域(如果有)
```

### 本流程的关键规则

- **`notify_flush_ready` 在 ISR 上下文中运行。** 它通过配置时存储的 `user_ctx` 指针调用用户回调 —— 零堆分配、不阻塞、不调用 FreeRTOS API。
- **`i80_flush_ready_cb` 必须只有一行。** 在所有 i80 开发板 BSP 中，它的内容恰好是：`lv_display_flush_ready(lvgl_display);`。
- **`lvgl_flush_cb` 在提交位图之后不得阻塞。** 它调用 `esp_lcd_panel_draw_bitmap()` 然后返回；只有在 ISR 触发之后，LVGL 才会继续。
- **`on_color_trans_done` 字段始终由包装器注入** —— BSP 从不设置 `io_config` 上的该字段。包装器在调用 `esp_lcd_new_panel_io_i80` 之前会覆盖该字段，通过 `user_ctx` 传递回调。

---

## 开发板初始化时序

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{Backlight\nControl?}
    OPT_BL -- 是 --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- 否 --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{IO Expander\nNeeded?}
    OPT_IO -- 是 --> IOINIT[init_io_expander\ne.g. CH422G on hmi43v3]
    OPT_IO -- 否 --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\nor disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\nAllocate i80 bus handle]
    BUS --> PIO["esp_lcd_new_panel_io_i80\n注入 on_color_trans_done → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\n分配面板结构体，填充 vtable"]
    PNEW --> RST["panel.reset()\n硬件或软件复位"]
    RST --> INIT["panel.init()\n写入寄存器、伽马表、时序"]
    INIT --> OPT_POST{初始化后\n需要调整吗？}
    OPT_POST -- "ST7796：invert_color + 横屏 swap_xy" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120：方向在 init 中处理 --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{触摸功能\n已启用？}
    TOUCH -- 是 --> TCHINI[init_touch_controller]
    TOUCH -- 否 --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\n单缓冲或双缓冲绘制缓冲区"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{触摸输入设备\n已注册？}
    LVTOUCH -- 是 --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- 否 --> DONE
    LTINDEV --> DONE([开发板已就绪])
```

---

## BSP 集成模式

两块 i80 开发板遵循相同的三部分集成模式。以下是标准形式：

```c
// ── 1. Static board config (pin numbers are board-specific) ──────────────
static const disp_rm68120_config_t disp_rm68120_default_config = {
    .bus_config = {
        .dc_gpio_num     = PIN_DC,
        .wr_gpio_num     = PIN_WR,
        .clk_src         = LCD_CLK_SRC_DEFAULT,
        .data_gpio_nums  = { PIN_D0, PIN_D1, ... PIN_D15 },
        .bus_width       = 16,
        .max_transfer_bytes = DISPLAY_WIDTH_PX * DISPLAY_HEIGHT_PX * 2 + 8,
    },
    .io_config = {
        .cs_gpio_num     = PIN_CS,
        .pclk_hz         = 10 * 1000 * 1000,
        .lcd_cmd_bits    = 16,
        .lcd_param_bits  = 16,
        /* on_color_trans_done is left 0 here — wrapper injects it */
    },
    .panel_config = {
        .reset_gpio_num  = PIN_RST,
        .bits_per_pixel  = 16,
        .rgb_ele_order   = LCD_RGB_ELEMENT_ORDER_RGB,
    },
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
    .hor_res = 480,
    .ver_res = 800,
};

// ── 2. ISR-context flush-ready callback — must stay minimal ─────────────
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // single safe call, no blocking
}

// ── 3. LVGL flush callback — runs on LVGL task (Core 1) ─────────────────
static void lvgl_flush_cb(lv_display_t *disp,
                           const lv_area_t *area,
                           uint8_t *px_map) {
    esp_lcd_panel_handle_t panel = lv_display_get_user_data(disp);
    if (DISPLAY_SWAP_COLOR_FLAG) {
        lv_draw_sw_rgb565_swap(
            px_map,
            (area->x2 + 1 - area->x1) * (area->y2 + 1 - area->y1));
    }
    // Submit to DMA — returns immediately, ISR fires lv_display_flush_ready later
    esp_lcd_panel_draw_bitmap(panel,
                              area->x1, area->y1,
                              area->x2 + 1, area->y2 + 1,
                              px_map);
}

// ── 4. board_init wires everything together ──────────────────────────────
ret = disp_rm68120_configure(&disp_rm68120_default_config, i80_flush_ready_cb);
// init_lvgl() retrieves the panel handle via disp_rm68120_get_panel_handle()
```

---

## 开发板支持矩阵

| 开发板 | 驱动 | 控制器 | 位/像素 | 方向 | IO 扩展器 | 触摸 |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | 横向 | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | 横向 | — | FT6336U |

两块开发板还随附工厂测试应用程序，其中包含一个精简的独立 flush-ready 回调：
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> `esp32s3_hmi43v3` 开发板需要 CH422G I/O 扩展器来驱动 RM68120 的复位线并控制背光 GPIO。IO 扩展器驱动的详细信息请参见 [bsp.md](bsp.md)。

---

## RM68120 与 ST7796-i80 的差异

| 方面 | RM68120 | ST7796 i80 |
|---|---|---|
| 寄存器协议 | 扩展式：每个 16 位字使用 `(cmd << 8) + byte_index` | 标准 MIPI DCS：`cmd` + 连续数据负载 |
| CASET / RASET | 8 次独立的 `tx_param` 调用（每次一个字节） | 2 次 `tx_param` 调用（每次 4 字节负载） |
| Gamma 表 | 启动时在 `rm68120_reg_config()` 中完整编程 | 使用芯片默认 gamma；启动时不使用自定义 gamma |
| 页解锁序列 | 必需：在寄存器组之前执行 F000h–F004h 序列 | 不需要 |
| 反色默认值 | 不反色（驱动仅应用方向 MADCTL） | 默认反色——`configure()` 中始终应用 `INVON` |
| 方向处理 | 在 `esp_lcd_new_panel_rm68120()` 内部使用 `scr_dir_t` 完全解析 | 横向模式下由 `disp_st7796_i80_configure()` 中的封装层应用 `swap_xy` |
| 颜色顺序 | 可通过 `rgb_ele_order` 配置（`LCD_RGB_ELEMENT_ORDER_RGB/BGR`） | 可通过 `rgb_ele_order` 配置 |
| 像素颜色格式 | 通过 COLMOD 设置 16/18/24 bpp（0x55/0x66/0x77） | 通过 COLMOD 设置 16/18/24 bpp（0x55/0x66/0x77） |

---

## 与其他显示总线类型的比较

```mermaid
graph LR
    subgraph i80["i80 - 本模块"]
        I1[8 或 16 条并行数据线]
        I2[MCU 控制的 WR / CS / DC]
        I3[DMA 突发 → ISR 刷新就绪]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 条串行 MOSI 线]
        S2[CS / DC GPIO]
        S3[SPI ISR 刷新就绪]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[RGB565 流式传输 · 16 条线]
        R2[VSYNC / HSYNC / DE 时序]
        R3[VSync 事件触发刷新]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| 属性 | i80（本模块） | SPI | RGB |
|---|---|---|---|
| 数据线 | 8 或 16 | 1（MOSI） | 16（RGB565） |
| 时序控制 | MCU（WR 脉冲） | MCU（CLK 边沿） | 面板（VSYNC/HSYNC） |
| 刷新触发 | `on_color_trans_done` DMA ISR | DMA ISR / `notify_flush_ready` | `disp_on_vsync_event` |
| 帧缓冲区 | 部分——位于 MCU 可 DMA 访问的 RAM 中 | 部分——位于 MCU RAM 中 | 整帧——通常在 PSRAM 中 |
| 典型屏幕尺寸 | 3.5–5″ | ≤ 3.5″ | 4.3–7″ |
| GPIO 数量 | 多（8–16 根数据线 + 控制线） | 少（≤ 4） | 非常多（16 根数据线 + 同步线） |

---

## 内存考量

i80 驱动本身每块屏幕只分配一个很小的结构体（`calloc(1, sizeof(<panel>_t))`）。所有较大的内存都由 BSP 持有：

- **绘制缓冲区：** 在 `init_lvgl()` 中通过 `heap_caps_malloc(..., MALLOC_CAP_DMA)` 分配。**必须使用支持 DMA 的内部 DRAM**——在没有特殊配置的情况下，ESP32-S3 的 i80 DMA 引擎无法访问 PSRAM。
- **单缓冲与双缓冲：** 由编译期标志 `DISPLAY_USE_DOUBLE_BUFFER_FLAG` 按开发板进行控制。双缓冲可以消除画面撕裂，代价是 DMA 缓冲区的分配量翻倍。
- **刷新路径无需分配内存：** `notify_flush_ready` 中断处理程序不执行任何堆操作。
- **快照功能：** 启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb` 会在刷新过程中把像素块写入文件。块大小固定为 120 字节，以避免给栈带来压力。

有关各种显示配置的堆内存预算分析，请参阅 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 顶层架构：SPI、i80 与 RGB 的对比，物理/逻辑分辨率，方向计算 |
| [display_drivers_spi.md](display_drivers_spi.md) | SPI 总线驱动：ILI9341、ST7796 的 SPI 变体 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | RGB 并行流式驱动：EK9716、ILI9485、ST7262 |
| [bsp.md](bsp.md) | 开发板支持包：board_init、触摸控制器、IO 扩展器、控制事件 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆内存预算、DMA 缓冲区大小设定、碎片化指南 |
