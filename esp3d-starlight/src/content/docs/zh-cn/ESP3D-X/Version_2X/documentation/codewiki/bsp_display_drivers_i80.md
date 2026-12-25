---
title: "BSP 显示驱动 — Intel 8080（i80）并行总线"
---

# BSP 显示驱动 — Intel 8080（i80）并行总线

## 简介

`bsp_display_drivers_i80` 模块为通过 **Intel 8080（i80）8 位或 16 位并行总线**（也称为 8080 并行接口）连接的显示屏提供厂商专用的 LCD 面板驱动。这些驱动用于 ESP32-S3 开发板，其显示带宽需求超出 SPI 所能提供的范围，但又没有或不需要要求更高的 RGB 并行接口。

支持两个控制器系列：

| 驱动 | 控制器 | 开发板 |
|--------|-----------|-------|
| `disp_rm68120` | RM68120（16 位 i80 命令编码） | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796（标准 8 位 i80） | `esp32s3_zx3d50ce02s_usrc_4832` |

这两个驱动都位于 [BSP 硬件抽象层](bsp_bsp_board_initialization.md) 中，并封装了 ESP-IDF 的 `esp_lcd` 框架。这些驱动基于 SPI 的对应版本记录在 [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) 中。RGB 并行面板驱动位于 [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md)。

---

## 架构

### 分层模型

每个 i80 驱动都分为两层：

```mermaid
graph TD
    subgraph BSP["BSP 层（board_init.c）"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[面板句柄]
    end

    subgraph WRAPPER["封装层（disp_rm68120.c / disp_st7796_i80.c）"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[on_color_trans_done 中断服务程序] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["面板层（rm68120_panel.c / st7796_i80_panel.c）"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **封装层** — 创建 i80 总线、面板 IO 和面板对象。安装 ISR 回调，把 DMA 传输完成中断路由到 LVGL 的 flush-ready 信号。为 BSP 的 `init_lvgl` 函数提供 `_get_panel_handle()` 和 `_get_io_handle()` 访问器。
- **面板层** — 实现标准的 `esp_lcd_panel_t` 虚拟分派接口（`init`、`reset`、`draw_bitmap`、`mirror`、`swap_xy`、`set_gap`、`invert_color`、`disp_on_off`、`del`）。每个函数都通过 i80 IO 句柄发送相应的控制器命令。

---

### 组件映射

```mermaid
graph LR
    subgraph RM68120
        RM_CFG["disp_rm68120_config.h\ndisp_rm68120_config_t\ndisp_rm68120_orientation_t\ndisp_rm68120_flush_ready_cb_t"]
        RM_WRAP["disp_rm68120.c\ndisp_rm68120_configure()\ndisp_rm68120_get_io_handle()\ndisp_rm68120_get_panel_handle()"]
        RM_PANEL["rm68120_panel.c\nrm68120_panel_t\nesp_lcd_new_panel_rm68120()\npanel_rm68120_*()"]
        RM_CFG --> RM_WRAP
        RM_CFG --> RM_PANEL
        RM_WRAP --> RM_PANEL
    end

    subgraph ST7796_I80
        ST_CFG["disp_st7796_i80_config.h\ndisp_st7796_i80_config_t\ndisp_st7796_i80_orientation_t\ndisp_st7796_i80_flush_ready_cb_t"]
        ST_WRAP["disp_st7796_i80.c\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_io_handle()\ndisp_st7796_i80_get_panel_handle()"]
        ST_PANEL["st7796_i80_panel.c\nst7796_i80_panel_t\nesp_lcd_new_panel_st7796_i80()\npanel_st7796_i80_*()"]
        ST_CFG --> ST_WRAP
        ST_CFG --> ST_PANEL
        ST_WRAP --> ST_PANEL
    end

    HMI["esp32s3_hmi43v3\nboard_init.c"] --> RM_WRAP
    ZX["esp32s3_zx3d50ce02s_usrc_4832\nboard_init.c"] --> ST_WRAP
```

---

## 配置结构体

两个驱动都使用配置结构体，把三个原生 ESP-IDF `esp_lcd` 配置子结构体打包在一起。引脚分配**不会**存储在这里——它们来自 `board_init.c` 中定义的、特定于开发板的常量，并在初始化时传入。

### `disp_rm68120_config_t`

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data pins, clock frequency, data width
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC, command bits, color space
    esp_lcd_panel_dev_config_t    panel_config;  // Reset GPIO, RGB order, bits-per-pixel
    disp_rm68120_orientation_t    orientation;   // PORTRAIT / LANDSCAPE / *_INVERTED
    uint16_t                      hor_res;       // Horizontal resolution (pixels)
    uint16_t                      ver_res;       // Vertical resolution (pixels)
} disp_rm68120_config_t;

typedef void (*disp_rm68120_flush_ready_cb_t)(void);  // ISR-safe flush-complete signal
```

### `disp_st7796_i80_config_t`

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;
    esp_lcd_panel_io_i80_config_t io_config;
    esp_lcd_panel_dev_config_t    panel_config;
    disp_st7796_i80_orientation_t orientation;
    uint16_t                      hor_res;
    uint16_t                      ver_res;
} disp_st7796_i80_config_t;

typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

两个结构体在**形状上完全相同**，仅在方向枚举类型上有所不同，因此开发板作者在移植到新的 i80 开发板时可以遵循相同的模式。

### 支持的方向

| 枚举值 | 旋转 | MADCTL `MV` | 备注 |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | 面板原生方向 |
| `*_ORIENTATION_LANDSCAPE` | 90° | 已设置 | 宽度 ↔ 高度交换 |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | 设置 MY + MX |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | 已设置 | MY + MX + MV |

---

## 包装层 API

两个包装层都提供遵循相同约定的三函数公共 API。

### RM68120

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120.c

esp_err_t disp_rm68120_configure(
    const disp_rm68120_config_t *config,
    disp_rm68120_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_rm68120_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### ST7796 i80

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80.c

esp_err_t disp_st7796_i80_configure(
    const disp_st7796_i80_config_t *config,
    disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_st7796_i80_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

`configure` 函数在 `board_init` 期间只会被调用**一次**。第二次调用会立即返回 `ESP_FAIL` —— 两个封装函数都持有静态的 `_panel_handle` 指针，并会阻止重复初始化。两个 `get_*` 函数返回静态保存的句柄，如果在 `configure` 之前调用则会记录一条错误。

---

## 面板层 — 内部结构

### `rm68120_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;          // Must be first — vtable pointer
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    uint16_t                  width;         // Logical width after orientation mapping
    uint16_t                  height;        // Logical height after orientation mapping
    uint8_t                   dir;           // scr_dir_t — one of 8 scan directions
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (0x3600)
    uint8_t                   colmod_cal;    // COLMOD register (0x3A00)
} rm68120_panel_t;
```

`dir` 字段记录八种 `scr_dir_t` 扫描方向之一（例如 `SCR_DIR_LRTB`、`SCR_DIR_TBLR`），它在构造时根据所选方向推导得出。这是 RM68120 特有的概念：控制器的扫描方向与 MADCTL 寄存器一起设置，从而为每种旋转产生正确的像素顺序，横向显示时会交换 `width` 和 `height`。

### `st7796_i80_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (LCD_CMD_MADCTL)
    uint8_t                   colmod_cal;    // COLMOD register (LCD_CMD_COLMOD)
} st7796_i80_panel_t;
```

ST7796 的结构更简单——方向由包装层在 `panel_init` 之后通过 `esp_lcd_panel_swap_xy` 应用，而不是在构造时编码进 panel 结构体内部。

---

## 数据流：LVGL 刷新到显示屏

刷新周期是关键的实时路径。它必须及时完成，以免 LVGL 的 tick 定时器阻塞 Core 1 上的 UI 任务。

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant BSP  as lvgl_flush_cb（BSP）
    participant DRV  as panel_draw_bitmap
    participant DMA  as I80 DMA 引擎
    participant ISR  as on_color_trans_done（ISR）
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: 渲染完成，标记脏区 lv_area_t
    BSP->>BSP: 可选的 RGB565 字节交换（DISPLAY_SWAP_COLOR_FLAG）
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: 发送 CASET / RASET 窗口寄存器
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: DMA 传输完成中断
    ISR->>CB: 通过 user_ctx 调用 flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: 标记显示器就绪，可开始下一帧
```

**要点：**
- `on_color_trans_done` 在 **ISR 上下文**（i80 总线 DMA 中断）中触发。保存的 `flush_ready_cb` 必须是 ISR 安全的。`lv_display_flush_ready` 在 LVGL v9 中是 ISR 安全的。
- `esp_lcd_panel_draw_bitmap` 在发送 CASET/RASET 命令参数期间会阻塞，随后异步启动 DMA 像素传输并返回。
- 在收到 `lv_display_flush_ready` 之前，LVGL **不得**修改 `px_map`。
- 启用快照功能时，`lvgl_flush_cb` 会在绘制调用之前拦截 `px_map`，把原始像素数据捕获到文件系统上的文件中。

---

## 命令编码差异

两款控制器在 i80 总线上对命令寻址的方式存在根本差异：

### RM68120 — 16 位地址编码

RM68120 使用 **16 位命令字**，其中高字节是寄存器地址，低字节是多字节寄存器的子索引。命令通过 `<< 8` 移位模式构造：

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

这种 16 位编码要求 `bus_config` 配置为 16 位数据宽度，并且 `io_config.lcd_cmd_bits` 与控制器的寻址模型相匹配。

### ST7796 i80 — 标准 8 位命令

ST7796 使用标准的单字节 LCD 命令，与同一控制器的 SPI 版本一致。列地址和行地址被打包进单次 4 字节参数传输中：

```c
// CASET as a single 4-byte parameter block
esp_lcd_panel_io_tx_param(io, LCD_CMD_CASET,
    (uint8_t[]){
        (x_start >> 8) & 0xFF, x_start & 0xFF,
        ((x_end - 1) >> 8) & 0xFF, (x_end - 1) & 0xFF,
    }, 4);
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR, color_data, len);
```

---

## 初始化序列

### RM68120 初始化

RM68120 需要在 `rm68120_reg_config()` 中执行大量厂商特定的寄存器序列，面板才能使用：

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[分配 rm68120_panel_t]
    B --> C[配置复位 GPIO]
    C --> D[将方向映射为 dir + madctl_val + 宽/高交换]
    D --> E[根据 bits_per_pixel 设置 colmod_cal]
    E --> F[连接 vtable 函数指针]
    F --> G[返回 panel 句柄]
    G --> H[panel_rm68120_reset]
    H --> I[GPIO 每个边沿翻转 20ms\n或软件 SWRESET + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\n页使能 + gamma 表\n+ 电源 + VCOM + 时序]
    K --> L[SLPOUT + 100ms 延时]
    L --> M[MADCTL - 扫描方向]
    M --> N[COLMOD - 像素格式]
    N --> O[DISPON]
```

`rm68120_reg_config` 会跨多个厂商页面发送约 200 次寄存器写入：

| 寄存器范围 | 用途 |
|---|---|
| `F000–F004` | 页面启用（解锁厂商寄存器） |
| `D1xx–D6xx` | 6 通道伽马校正曲线（各 52 个点，R/G/B 正负极性） |
| `B0xx–B2xx` | AVDD 电压设置 |
| `B1xx` | AVEE 电压设置 |
| `B6xx–B9xx` | AVDD / AVEE / VCL 升压 |
| `BAxx` | VGLX 电压 |
| `BCxx–BDxx` | 伽马参考电压（VGMP / VGMN） |
| `BE01` | VCOM 电平 |
| `B700, C80x` | 门极 EQ 控制与显示时序 |
| `3500` | TE（撕裂效应）信号启用 |
| `3A00` | COLMOD（像素格式） |
| `3600` | 存储器数据访问控制（MADCTL） |

### ST7796 i80 初始化

ST7796 使用一个极简序列，其结构与其 SPI 版本相同：

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[分配 st7796_i80_panel_t]
    B --> C[配置复位 GPIO]
    C --> D[将 RGB 顺序映射到 madctl_val]
    D --> E[根据 bits_per_pixel 设置 colmod_cal]
    E --> F[连接 vtable 函数指针]
    F --> G[返回面板句柄]
    G --> H[panel_st7796_i80_reset]
    H --> I[GPIO 每个电平翻转 10ms\n或软件 SWRESET + 20ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[封装：invert_color true]
    O --> P[封装：横屏时 swap_xy]
```

## 面板操作参考

所有操作都遵循 `esp_lcd_panel_t` vtable 约定。两个驱动都实现了完整的功能集：

| 操作 | RM68120 函数 | ST7796 i80 函数 | 说明 |
|-----------|-----------------|---------------------|-------|
| 删除 | `panel_rm68120_del` | `panel_st7796_i80_del` | 释放复位 GPIO，释放结构体 |
| 复位 | `panel_rm68120_reset` | `panel_st7796_i80_reset` | 硬件（GPIO）或软件（SWRESET） |
| 初始化 | `panel_rm68120_init` | `panel_st7796_i80_init` | 发送厂商初始化序列 |
| 绘制位图 | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| 颜色反转 | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| 镜像 | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | MADCTL 中的 MX / MY 位 |
| 交换 XY | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | MADCTL 中的 MV 位 |
| 设置间隙 | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | 坐标偏移（x_gap、y_gap） |
| 显示开/关 | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### 绘制位图 —— 窗口地址计算

两个驱动在发送窗口地址之前都会应用 `x_gap`/`y_gap` 偏移：

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

当面板的有效显示区域并非从控制器地址 0,0 开始时，间隙（gap）机制用于处理物理分辨率与逻辑分辨率之间的偏移。关于方向与间隙设计的更广泛背景，请参阅 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 开发板集成

### `esp32s3_hmi43v3` — RM68120

```
board_init()
 ├── activity_manager_init()
 ├── init_io_expander()                    ← TCA9554/CH422G: reset/power-enable lines
 ├── disp_rm68120_configure(               ← create i80 bus + RM68120 panel
 │       &disp_rm68120_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()               ← see bsp_touch_controllers.md
 └── init_lvgl()
      ├── lv_init()
      ├── disp_rm68120_get_panel_handle()  ← retrieve handle for LVGL user_data
      ├── lv_display_create(WIDTH, HEIGHT)
      ├── heap_caps_malloc(DMA) × 1 or 2  ← DMA-capable SRAM draw buffers
      ├── lv_display_set_flush_cb(lvgl_flush_cb)
      └── esp_timer periodic (LVGL tick)
```

该开发板上的 IO 扩展器（`init_io_expander`）控制 RM68120 的电源使能与复位线。i80 数据总线引脚直接连接到 ESP32-S3 的 GPIO 矩阵。IO 扩展器驱动请参见 [bsp_io_expanders.md](bsp_io_expanders.md)。

### `esp32s3_zx3d50ce02s_usrc_4832` — ST7796 i80

```
board_init()
 ├── activity_manager_init()
 ├── backlight_configure()                     ← PWM backlight (optional)
 │   backlight_set(0)                          ← start dark, avoid flash on boot
 ├── disp_st7796_i80_configure(                ← create i80 bus + ST7796 panel
 │       &disp_st7796_i80_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()
 └── init_lvgl()
      ├── lv_init()
      ├── disp_st7796_i80_get_panel_handle()
      └── ... (identical LVGL setup pattern)
```

---

## 依赖关系图

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|调用 configure| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|IO 线 / 复位| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|背光 PWM| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|触摸读取| TOUCH[bsp_touch_controllers]
```

---

## 内存与时序方面的考虑

### DMA 缓冲区

LVGL 的绘制缓冲区必须使用 `MALLOC_CAP_DMA` 分配，因为 i80 的 DMA 引擎直接从这些缓冲区读取数据：

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

在 ESP32-S3 上，可用于 DMA 的存储器是内部 SRAM。考虑到 ESP32 的 SRAM 限制，两款开发板都使用部分渲染模式（`LV_DISPLAY_RENDER_MODE_PARTIAL`），以便将缓冲区大小控制在可管理的范围内。可以启用双缓冲（`DISPLAY_USE_DOUBLE_BUFFER_FLAG`），让 LVGL 在一个缓冲区中渲染的同时，由 DMA 引擎传输另一个缓冲区。

### ISR 约束

`i80_flush_ready_cb` 在**中断上下文**中执行：

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

内部的 `disp_*_notify_flush_ready` shim 在 `esp_lcd_panel_io_i80_config_t.user_ctx` 中注册为 `on_color_trans_done`，它把上下文指针重新转换回 `disp_*_flush_ready_cb_t` 并调用它。该函数不得调用任何阻塞式的 FreeRTOS API（不得使用 `xQueueSend`、`vTaskDelay`、`xSemaphoreTake` 等）。

### 颜色字节交换

两块开发板都会在调用 `esp_lcd_panel_draw_bitmap` 之前，有条件地对 RGB565 像素数据执行字节交换：

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

这是为了补偿 LVGL 内部颜色表示与 i80 控制器所期望的字节序之间的差异。是否需要交换取决于开发板的接线方式和控制器配置。

---

## 驱动对比总结

| 方面 | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| 命令字宽度 | 16 位（`cmd << 8`） | 8 位（标准） |
| 初始化序列长度 | 约 200 次寄存器写入（gamma 表 + 电源） | 约 5 条命令 |
| 方向处理 | 内部处理（`dir` 字段，8 个扫描方向，按方向设置 MADCTL） | 初始化后由封装层应用 `swap_xy` / `mirror` |
| 颜色反转 | 显式 INVON / INVOFF | 封装层在初始化后调用 `invert_color(true)` |
| 每像素位数 | 16 / 18 / 24 | 16 / 18 / 24 |
| RGB 元素顺序 | 通过 `madctl_val` 选择 RGB 或 BGR | 通过 `madctl_val` 选择 RGB 或 BGR |
| 复位脉冲宽度 | 每个边沿 20 ms | 每个边沿 10 ms |
| 使用的开发板 | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## 相关文档

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — SPI 面板驱动（ILI9341、ST7796 SPI）
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — RGB 并行面板驱动（EK9716、ILI9485、ST7262）
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — 完整的开发板初始化序列与显示功能标志
- [bsp_io_expanders.md](bsp_io_expanders.md) — HMI43v3 上用于面板复位/电源的 TCA9554 / CH422G IO 扩展器
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — 与这些显示屏配对的触摸控制器驱动
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — 高层显示驱动架构：SPI、i80 与 RGB 的对比，物理/逻辑分辨率，旋转计算
