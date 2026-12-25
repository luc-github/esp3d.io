---
title: "BSP 显示驱动 —— SPI（`bsp_display_drivers_spi`）"
---

# BSP 显示驱动 —— SPI（`bsp_display_drivers_spi`）

## 简介

`bsp_display_drivers_spi` 模块为所有通过 4 线 SPI 总线连接 TFT LCD 显示屏的 ESP32 开发板提供硬件层面的 SPI 面板控制器驱动。它是显示栈的最底层：负责管理 SPI 总线、配置面板 IC，并对外提供一个 `esp_lcd_panel_handle_t`，供 BSP 开发板初始化层用来对接 LVGL 的刷新回调。

目前支持两种显示控制器：

| 驱动 | IC | 典型分辨率 | 开发板 |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

本模块还包含一个共用的背光配置结构（`disp_backlight`），两个驱动都会引用它。

> **范围说明：** 本模块仅涵盖 SPI 面板控制器。Intel 8080（i80）并行总线驱动请参见 [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)。RGB 并行驱动请参见 [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)。关于方向/旋转的数学计算，以及所有显示类型共用的物理分辨率与逻辑分辨率模型，请参见 [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 架构概述

```mermaid
graph TD
    subgraph LVGL["LVGL（核心 1）"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["BSP 板级初始化（board_init.c）"]
        BINIT[board_init]
        ILVGL[init_lvgl]
        NOTIFY[notify_lvgl_flush_ready]
    end

    subgraph SPI_DRIVERS["bsp_display_drivers_spi"]
        subgraph ILI9341["disp_ili9341"]
            ILI_CFG[spi_ili9341_config_t]
            ILI_CONF[ili9341_spi_configure]
            ILI_PANEL[ili9341_panel_t]
            ILI_IO[ili9341_spi_get_io_handle]
            ILI_PH[ili9341_spi_get_panel_handle]
        end

        subgraph ST7796["disp_st7796"]
            ST_CFG[spi_st7796_config_t\nesp_spi_st7796_config_t]
            ST_CONF[esp_lcd_new_panel_st7796]
            ST_PANEL[lcd_panel_t]
            ST_IO[st7796_spi_get_io_handle]
            ST_PH[st7796_spi_get_panel_handle]
        end

        subgraph BL["disp_backlight"]
            BL_CFG[backlight_config_t]
        end
    end

    subgraph ESP_LCD["ESP-IDF esp_lcd"]
        LCD_IO[esp_lcd_panel_io_handle_t]
        LCD_PANEL[esp_lcd_panel_handle_t]
        SPI_BUS[spi_bus_initialize]
        LCD_OPS[esp_lcd_panel_ops\ndraw_bitmap / mirror / swap_xy / ...]
    end

    BINIT --> ILI_CFG
    BINIT --> ST_CFG
    BINIT --> BL_CFG
    ILI_CFG --> ILI_CONF
    ST_CFG --> ST_CONF
    ILI_CONF --> SPI_BUS
    ST_CONF --> SPI_BUS
    ILI_CONF --> LCD_IO
    ILI_CONF --> LCD_PANEL
    ST_CONF --> LCD_IO
    ST_CONF --> LCD_PANEL
    ILI_PANEL --> LCD_OPS
    ST_PANEL --> LCD_OPS
    ILVGL --> ILI_IO
    ILVGL --> ILI_PH
    ILVGL --> ST_IO
    ILVGL --> ST_PH
    LCD_PANEL --> LV
    LCD_IO --> NOTIFY
    FLUSH --> LCD_OPS
    NOTIFY --> LV
```

---

## 模块在 HAL 中的位置

```mermaid
graph LR
    HAL[Hardware_Abstraction_Layer]
    BSP[bsp]
    SPI[bsp_display_drivers_spi]
    I80[bsp_display_drivers_i80]
    RGB[bsp_display_drivers_rgb]
    TOUCH[bsp_touch_controllers]
    BOARD[bsp_bsp_board_initialization]
    BUS[bsp_bus_drivers]

    HAL --> BSP
    BSP --> SPI
    BSP --> I80
    BSP --> RGB
    BSP --> TOUCH
    BSP --> BOARD
    BSP --> BUS

    BOARD -->|调用 configure + get_handles| SPI
    BOARD -->|调用 configure + get_handles| I80
    BOARD -->|引用配置结构体| RGB
    SPI -->|可能与……共享 SPI 总线| TOUCH
```

---

## 文件映射

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h   — spi_ili9341_config_t, orientation enum
│   └── disp_ili9341_spi.c      — full ILI9341 panel driver + configure entry point
├── disp_st7796/
│   ├── disp_st7796_config.h    — spi_st7796_config_t, orientation enum (modern API)
│   ├── st7796.h                — esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                — full ST7796 panel driver
└── disp_backlight/
    └── disp_backlight_config.h — backlight_config_t (GPIO or PWM/LEDC)
```

---

## 组件参考

### 1. ILI9341 SPI 驱动（`disp_ili9341`）

#### 1.1 配置 — `spi_ili9341_config_t`

**文件：** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

这是一个扁平的单一结构体，按命名子结构体分组，涵盖 ILI9341 显示屏的所有可调参数：

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_ili9341_orientation_t orientation;
             bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_ili9341_config_t;
```

**方向取值**（`spi_ili9341_orientation_t`）：

| 取值 | 设置的 MADCTL 位 | 物理结果 |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT` (0) | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE` (1) | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED` (2) | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED` (3) | MV | 270° — 320 × 240 |

**关键字段：**

| 字段 | 用途 |
|---|---|
| `spi_bus.is_master` | 设为 `true` 时，驱动会调用 `spi_bus_initialize()`。当总线被共享时（例如与触摸 XPT2046 共享）设为 `false`。 |
| `spi_bus.clock_speed_hz` | 典型值：ILI9341 为 40 MHz。 |
| `interface.swap_color_bytes` | 为 `true` 时选择 `LCD_RGB_ELEMENT_ORDER_BGR`，并对 LVGL 输出的 RGB565 做字节交换，以匹配面板的原生字节顺序。 |
| `lvgl.enable_callbacks` | 必须为 `true`，才能将 `on_color_trans_done` 连接到 `notify_lvgl_flush_ready`。 |
| `backlight.pin` | 若背光由独立驱动通过 PWM 控制，或不存在背光，则设为 `-1`。 |

#### 1.2 内部面板结构 — `ili9341_panel_t`

**文件：** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

```c
typedef struct {
    esp_lcd_panel_t base;           // must be first — cast target for esp_lcd ops
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap;                      // pixel offset applied to every draw_bitmap call
    int y_gap;
    uint8_t fb_bits_per_pixel;      // 16 (RGB565) or 24 (RGB666)
    uint8_t madctl_val;             // live MADCTL register shadow
    uint8_t colmod_val;             // live COLMOD register shadow
    const ili9341_init_cmd_t *init_cmds;
    uint16_t init_cmds_size;
} ili9341_panel_t;
```

`madctl_val` 字段是 ILI9341 MADCTL 寄存器（0x36）的运行时影子副本。所有方向操作（`mirror`、`swap_xy`）都会更新该字段，并立即将其写回面板。

#### 1.3 初始化命令表 — `ili9341_init_commands[]`

驱动内置了一个 `ili9341_init_cmd_t` 表，涵盖：

- 电源控制 A/B（0xCB、0xCF）
- 驱动时序控制 A/B（0xE8、0xEA）
- 上电序列控制（0xED）
- 泵比例控制（0xF7）
- 电源控制 1 和 2（0xC0、0xC1）
- VCOM 控制 1（0xC5）——经过调校以修复启动时的白边光晕；有意省略 VCOM 控制 2，以保留 NVM 出厂值
- 帧率控制，70 Hz（0xB1）
- 显示功能控制（0xB6）
- 禁用 3-Gamma（0xF2）
- 正负极性 Gamma 校正（0xE0、0xE1）

该表以一个 `data_bytes == 0xFF` 的哨兵条目结束。MADCTL、COLMOD、SLPOUT 和 DISPON 在表之后按受控顺序发送。

#### 1.4 面板操作

所有操作都实现了 `esp_lcd_panel_t` 虚函数表：

| 函数 | 命令 | 说明 |
|---|---|---|
| `panel_ili9341_reset` | 硬件：GPIO 翻转；软件：`SWRESET`（0x01） | 硬件翻转前后各有 10 ms 延时；软件复位后 20 ms |
| `panel_ili9341_init` | 电源/时序/Gamma 表 → `MADCTL` → `COLMOD` → `SLPOUT` | `SLPOUT` 之后延时 120 ms 再发送 `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET`（0x2A）→ `RASET`（0x2B）→ `RAMWR`（0x2C） | 应用 `x_gap`/`y_gap` 偏移；字节数 = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL`（0x36） | 设置/清除 `madctl_val` 中的 `MX_BIT` 和 `MY_BIT` |
| `panel_ili9341_swap_xy` | `MADCTL`（0x36） | 设置/清除 `madctl_val` 中的 `MV_BIT` |
| `panel_ili9341_invert_color` | `INVON`（0x21）/ `INVOFF`（0x20） | |
| `panel_ili9341_set_gap` | —（仅存储） | 偏移在 `draw_bitmap` 中应用 |
| `panel_ili9341_disp_on_off` | `DISPON`（0x29）/ `DISPOFF`（0x28） | |
| `panel_ili9341_del` | — | 复位 RST GPIO，释放 `ili9341_panel_t` |

#### 1.5 初始化序列

`ili9341_spi_configure()` 是唯一的公共入口点。它执行完整的初始化序列：

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[Configure backlight GPIO\ninitially OFF]
    B --> C{spi_bus.is_master?}
    C -- 是 --> D[spi_bus_initialize]
    C -- 否 --> E[skip bus init\nbus already shared]
    D --> F[esp_lcd_new_panel_io_spi\ncreates io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\ncreates panel_handle\nmaps vtable]
    G --> H[esp_lcd_panel_reset\nhardware or software reset]
    H --> I[esp_lcd_panel_init\npower/timing/gamma cmds\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\nper orientation]
    J --> K[esp_lcd_panel_mirror\n按方向]
    K --> L{反转颜色？}
    L -- 是 --> M[esp_lcd_panel_invert_color]
    L -- 否 --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[GPIO 背光开启]
    O --> P[return ESP_OK\n_is_initialized = true]
```

#### 1.6 公共 API

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. ST7796 SPI 驱动（`disp_st7796`）

#### 2.1 配置结构体

ST7796 驱动提供两套并行的配置 API：

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — 定义于 `st7796.h`，供直接调用 `esp_lcd_new_panel_st7796()` 的开发板使用：

```c
typedef struct {
    uint32_t spi_host_index;
    int16_t pin_miso, pin_mosi, pin_clk;
    bool is_master;
    int16_t max_transfer_sz, dma_channel;
    int16_t quadwp_io_num, quadhd_io_num;
} esp_spi_bus_st7796_config_t;

typedef struct {
    esp_lcd_panel_dev_config_t    panel_dev_config;
    esp_spi_bus_st7796_config_t   spi_bus_config;
    esp_lcd_panel_io_spi_config_t disp_spi_cfg;
    esp_spi_st7796_orientation_t  orientation;
    uint16_t hor_res, ver_res;
} esp_spi_st7796_config_t;
```

**`spi_st7796_config_t`** — 定义于 `disp_st7796_config.h`，是较新的分组子结构体 API，其结构与 `spi_ili9341_config_t` 相对应：

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_st7796_orientation_t orientation; bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_st7796_config_t;
```

**方向值**（`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`）：

| 值 | 物理结果 |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 内部面板结构 — `lcd_panel_t`

**文件：** `hardware/common/drivers/disp_st7796/st7796.c`

```c
typedef struct {
    esp_lcd_panel_t base;
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap, y_gap;
    unsigned int bits_per_pixel;  // 16 or 18
    uint8_t madctl_val;           // live MADCTL shadow
    uint8_t colmod_cal;           // live COLMOD shadow
} lcd_panel_t;
```

#### 2.3 面板操作

| 函数 | 命令 | 说明 |
|---|---|---|
| `lcd_panel_reset` | 硬件：GPIO 翻转；软件：`SWRESET` | 时序与 ILI9341 相同 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → 扩展命令 2 使能 (0xF0=0xC3) → 正/负 Gamma (0xE0, 0xE1) → 扩展命令 2 禁用 (0xF0=0x3C) → `DISPON` | `DISPON` 在 `init` 内部发出；与 ILI9341 不同，它不会在 `_configure` 中单独发出 |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | 像素流编码与 ILI9341 完全相同 |
| `lcd_panel_mirror` | `MADCTL` | MX/MY 位 |
| `lcd_panel_swap_xy` | `MADCTL` | MV 位 |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | 仅存储，在 `draw_bitmap` 中应用 |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | GPIO 复位 + `free` |

#### 2.4 通过 `esp_lcd_new_panel_st7796` 初始化

与拥有独立 `_configure` 门面的 ILI9341 驱动不同，ST7796 驱动使用 `esp_lcd_new_panel_st7796()` 作为唯一的工厂函数，它在内部调用 `reset` 和 `init`：

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[Allocate lcd_panel_t\nconfigure GPIO for RST pin]
    B --> C[Populate vtable:\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\nHW or SW reset]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{方向？}
    F -- landscape or\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait or\nportrait_invert --> H[跳过 swap_xy]
    G --> I{方向？}
    H --> I
    I -- portrait_invert 或\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- 纵向或\n横向 --> K[跳过镜像]
    J --> L[返回 disp_panel 句柄]
    K --> L
```

#### 2.5 公共 API

```c
// Factory — creates, resets, and inits the ST7796 panel in one call.
// io must be created by the board-init layer before calling this.
esp_err_t esp_lcd_new_panel_st7796(const esp_lcd_panel_io_handle_t io,
                                   const esp_spi_st7796_config_t *panel_cfg,
                                   esp_lcd_panel_handle_t *disp_panel);

// Handle accessors used by init_lvgl() (board-specific wrappers)
esp_lcd_panel_handle_t    st7796_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t st7796_spi_get_io_handle(void);
```

---

### 3. 背光配置（`disp_backlight`）

**文件：** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

```c
typedef struct {
    bool pwm_control;        // true → LEDC PWM; false → simple GPIO on/off
    bool output_invert;      // invert the logic level
    gpio_num_t gpio_num;
    // PWM-only fields (ignored when pwm_control = false):
    int     timer_idx;       // ledc_timer_t
    int     channel_idx;     // ledc_channel_t
    uint8_t duty;            // 0–255
    uint16_t freq_hz;
    uint8_t resolution_bits;
} backlight_config_t;
```

当 `pwm_control = false` 时，仅使用 `gpio_num` 和 `output_invert`；驱动会输出一个固定的逻辑电平。这是 SPI TFT 开发板的常见情况，其亮度只有全亮或关闭两种状态。

> **注意：** 对于这两个 SPI 驱动，基本的背光 GPIO 控制（开/关）直接内嵌在 `spi_ili9341_config_t.backlight` 和 `spi_st7796_config_t.backlight` 中，并完全在驱动的 configure 函数内部处理。`backlight_config_t` 供那些独立于面板驱动来管理背光的开发板使用（例如通过 LEDC 实现 PWM 调光）。

---

## LVGL 集成

SPI 驱动不直接调用任何 LVGL API。板级初始化层（[`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)）通过三个函数承担集成桥梁的职责：`init_lvgl`、`lvgl_flush_cb` 和 `notify_lvgl_flush_ready`。

### 数据流：从 LVGL 刷新到 SPI 传输

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>（核心 1）
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as SPI 面板驱动<br/>（ili9341 / st7796）
    participant HW as LCD 硬件<br/>（SPI 总线 + 面板 IC）

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: 可选：为快照功能进行拦截<br/>（将 px_map 分块写入 SD 文件，每块 120 字节）
    BSP->>BSP: 可选的 RGB565 字节交换<br/>lv_draw_sw_rgb565_swap()<br/>如果设置了 DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET - 设置列窗口
    DRV->>HW: RASET - 设置行窗口
    DRV->>HW: RAMWR + DMA 像素突发传输
    HW-->>BSP: on_color_trans_done 中断<br/>（SPI DMA 传输完成）
    BSP->>LV: lv_display_flush_ready(disp)<br/>通过 notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — 刷新完成回调

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);   // unblocks LVGL's render cycle
    return false;
}
```

该回调在 `init_lvgl()` 中通过以下方式注册：

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

`user_ctx` 就是 `lv_display_t *` 指针，因此该回调不依赖全局状态。`notify_lvgl_flush_ready` 必须通过驱动配置中的 `lvgl.enable_callbacks = true` 启用；当回调被禁用时，`lvgl_flush_cb` 必须直接调用 `lv_display_flush_ready()`（同步模式）。

> ⚠️ **LVGL 线程约束：** `lv_display_flush_ready()` 必须从 LVGL 任务之外或 ISR 安全的上下文中调用。SPI DMA 完成回调在 ESP-IDF 的 ISR 上下文中执行，满足这一要求。使用 DMA 回调时，切勿在 `lvgl_flush_cb` 内部调用它——否则会造成重复通知并破坏 LVGL 渲染管线。

### `init_lvgl` — 将显示器接入 LVGL

每个开发板的 `board_init.c` 中的 `init_lvgl()` 函数按以下顺序执行这些步骤：

1. `lv_init()` — 初始化 LVGL 内部机制
2. 从驱动获取 `panel_handle` 和 `io_handle`（`ili9341_spi_get_*` / `st7796_spi_get_*`）
3. `lv_display_create(width, height)` — 创建 LVGL 显示对象
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — 分配一个或两个支持 DMA 的绘制缓冲区
5. `lv_display_set_buffers(...)` — 以 `LV_DISPLAY_RENDER_MODE_PARTIAL` 模式注册缓冲区
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — 保存 panel handle 供 `lvgl_flush_cb` 使用
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. 创建并启动周期性调用 `increase_lvgl_tick` 的 `esp_timer`
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — 接入 `notify_lvgl_flush_ready`
11. 按需注册触摸 / 按键 / 编码器 / 开关 / 电位器输入设备

### 缓冲区策略

| 配置 | 缓冲区 | 渲染模式 |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × (`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`) 字节 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × 相同大小 | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

两个缓冲区都使用 `MALLOC_CAP_DMA` 分配，以实现零拷贝的 SPI DMA 传输。`init_lvgl` 期间分配失败会返回 `ESP_ERR_NO_MEM`，并作为致命的开发板初始化错误向上传递。

### 与快照功能的交互

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb` 会拦截每一次部分刷新，通过 `g_snapshot.mutex` 进行同步，将原始像素数据（以 120 字节为一块）写入已打开的 SD 文件。这一操作发生在 SPI 传输之前，不影响正常的显示输出。`snapshot_state_t` 结构请参见 `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`。

---

## 开发板与驱动映射

```mermaid
graph LR
    subgraph Boards["使用 SPI 驱动的开发板"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["SPI 驱动"]
        ILI[disp_ili9341]
        ST[disp_st7796]
    end

    P1 --> ILI
    P2 --> ILI
    P3 --> ST
    P4 --> ST
    P5 --> ST
    P6 --> ST
```

### 各开发板说明

| 开发板 | 驱动 | 触摸 IC | SPI 总线共享 |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | 共享 SPI 总线——显示与触摸在同一主机上 |
| `esp32_2432s028r` | ILI9341 | XPT2046 | 共享 SPI 总线 |
| `esp32_3248s035c` | ST7796 | 电容式（I²C） | 显示使用专用 SPI 总线 |
| `esp32_3248s035r` | ST7796 | XPT2046 | 共享 SPI 总线 |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911（I²C） | 显示使用专用 SPI 总线 |
| `dlc32_max_lcd` | ST7796 | — | — |

当 XPT2046（电阻式触摸）与显示屏共享 SPI 总线时，第一个设备的 `spi_bus.is_master` 必须为 `true`，以便初始化总线；同一主机上后续设备的该值必须为 `false`。XPT2046 的 SPI 细节参见 [`bsp_touch_controllers.md`](bsp_touch_controllers.md)。

---

## ILI9341 与 ST7796 对比

| 方面 | ILI9341 | ST7796 |
|---|---|---|
| **分辨率** | 最高 240 × 320 | 最高 320 × 480 |
| **初始化入口点** | 独立的 `ili9341_spi_configure()` 门面 | 单一的 `esp_lcd_new_panel_st7796()` 工厂函数 |
| **`DISPON` 位置** | 在 `init` 之后，于 `_configure` 中通过 `disp_on_off(true)` 调用 | 在 `lcd_panel_init` 内部 |
| **Gamma 初始化** | 完整的正、负 gamma（0xE0、0xE1）+ 大量电源调优 | 通过 Extension Cmd2 块实现正、负 gamma（由 0xF0 门控） |
| **色深** | 16 位 RGB565 或 18 位 RGB666 | 16 位或 18 位 |
| **方向 API** | `spi_ili9341_orientation_t`——具名的 Portrait/Landscape | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **配置结构体风格** | `spi_ili9341_config_t`（嵌套子结构体） | `esp_spi_st7796_config_t`（扁平 + `esp_lcd` 类型）**或** `spi_st7796_config_t`（嵌套，较新） |
| **VCOM Control 2** | 有意省略——保留 NVM 出厂值 | 不适用 |
| **句柄访问函数** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## 显示方向与 MADCTL

两个驱动都使用 MADCTL 寄存器（0x36）在运行时控制显示方向。两款 IC 的位语义相同：

```
MADCTL bit layout (D7–D0):
  MY  MX  MV  ML  BGR MH  —   —
  |   |   |   |   |
  |   |   |   |   └── Color order (0=RGB, 1=BGR)
  |   |   |   └────── LCD vertical refresh direction
  |   |   └────────── Row/Column exchange (swap XY axes)
  |   └────────────── Column address order (mirror X)
  └────────────────── Row address order (mirror Y)
```

**方向 → MADCTL 映射（ILI9341 实现）：**

| 方向 | swap_xy | mirror_x | mirror_y | 净 MADCTL 位 |
|---|---|---|---|---|
| 竖屏（0°） | false | true | false | MX |
| 横屏（90°） | true | true | true | MX + MY + MV |
| 竖屏翻转（180°） | false | false | true | MY |
| 横屏翻转（270°） | true | false | false | MV |

`mirror` 和 `swap_xy` 操作会更新实时的 `madctl_val` 影子值，并立即发出一次 MADCTL 写入——没有延迟应用步骤。

> 关于 `swap_xy` + `mirror` 语义以及所有显示驱动类型中使用的物理分辨率与逻辑分辨率约定，请参阅系统层面的讨论：[`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 内存限制

所有内存分配都遵循项目的嵌入式内存规则（ESP32，DRAM 受限）：

- `ili9341_panel_t` 和 `lcd_panel_t` 使用 `calloc(1, sizeof(...))` 分配——始终检查是否为 `NULL`；失败时返回 `ESP_ERR_NO_MEM`。
- GPIO 配置（`gpio_config()`）使用栈上的局部 `io_conf` 结构体。
- 正常渲染路径（`draw_bitmap`）期间没有动态分配——SPI 事务使用由 ESP-IDF `spi_master` 驱动管理的静态描述符。
- LVGL 的 DMA 绘制缓冲区在 `init_lvgl()` 中以 `MALLOC_CAP_DMA` 分配；双缓冲会使需求翻倍，必须权衡可用堆空间。
- `ili9341_init_commands[]` 表是 `static const`，放置在 flash（rodata）中——运行时 DRAM 占用为零。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 系统级显示驱动架构；物理分辨率与逻辑分辨率；所有驱动类型的方向/旋转计算 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Intel 8080 并行总线显示驱动（RM68120、ST7796 i80） |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | RGB 并行总线显示驱动（EK9716、ILI9485、ST7262） |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | 调用这些驱动并接入 LVGL 的开发板初始化层 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 触摸驱动——XPT2046 可能与显示屏共用 SPI 总线 |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | TFT / LVGL UI × SKU 矩阵，说明哪些开发板使用哪种显示驱动 |
