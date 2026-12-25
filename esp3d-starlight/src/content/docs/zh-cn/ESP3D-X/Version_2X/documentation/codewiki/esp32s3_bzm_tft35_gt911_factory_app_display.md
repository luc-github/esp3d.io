---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

**ESP32-S3 BZM TFT 3.5"** 开发板（GT911 电容触摸版本）上出厂恢复应用的显示子系统。它提供了一个双层结构 —— 一个绘图 API（`gfx.c`）构建在一个极简的独立 ST7796 SPI 驱动（`st7796.c`）之上 —— 出厂应用借助它渲染其交互式菜单界面、进度指示器和诊断画面。可选的快照子系统（在定义了 `ENABLE_SNAPSHOT` 时编译进来）会把每一帧已渲染的画面复制到 SD 卡上的一个原始文件中，以便 `snap2png.py` 工具生成 PNG 审计记录。

---

## 目录

1. [架构概述](#架构概述)
2. [组件说明](#组件说明)
   - [gfx.c —— 图形抽象层](#gfxc--图形抽象层)
   - [st7796.c —— ST7796 SPI 显示驱动](#st7796c--st7796-spi-显示屏驱动)
3. [API 参考](#api-参考)
   - [绘图 API（gfx.h）](#绘图-apigfxh)
   - [驱动 API（st7796.h）](#驱动-apist7796h)
4. [数据流](#数据流)
   - [常规渲染路径](#常规渲染路径)
   - [快照捕获路径](#快照捕获路径)
5. [快照文件格式](#快照文件格式)
6. [ST7796 初始化序列](#st7796-初始化序列)
7. [内存设计](#内存设计)
8. [硬件配置](#硬件配置)
9. [颜色编码与字节序](#颜色编码与字节序)
10. [模块关系](#模块关系)

---

## 架构概述

该模块是一个自包含的显示栈，与主固件中基于 LVGL 的 UI 系统相互隔离。它完全运行在出厂应用的单个任务上下文中 —— 没有 LVGL，没有 DMA 回调，也没有 FreeRTOS 队列。所有 SPI 传输都使用同步轮询（`spi_device_polling_transmit`）。

```mermaid
graph TD
    subgraph Factory_App["工厂应用程序（esp32s3_bzm_tft35_gt911_factory_app）"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\n图形抽象层\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["快照子系统\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nST7796 SPI 驱动\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["硬件"]
        SPI["ESP-IDF SPI 主机\n（轮询模式，SPI3_HOST）"]
        TFT["ST7796 TFT\n320×480 RGB565\n（竖屏模式）"]
        SD["SD 卡\n（快照文件）"]
        FONT["font11x21\n11×21 位图字体"]
    end

    MAIN -->|"gfx_* 调用"| GFX
    GFX -->|"gfx_flush() 包装函数"| ST77
    GFX -.->|"snap_write()\n[如果正在捕获]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|spi_device_polling_transmit| SPI
    SPI -->|MOSI/CLK/CS/DC| TFT
```

### 各层职责

| 层 | 文件 | 作用 |
|-------|------|------|
| **绘图 API** | `gfx.c` | 像素级图元；字节序交换管理；快照分流 |
| **硬件驱动** | `st7796.c` | SPI 总线初始化；ST7796 寄存器序列；分块 DMA 传输 |
| **字体数据** | `font11x21.h` | 通过 `font11x21_get_glyph()` 访问的内置 11×21 位图字体 |
| **引脚配置** | `hw_config.h` | `TFT_*` GPIO/SPI 宏；`SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## 组件说明

### gfx.c — 图形抽象层

`gfx.c` 提供了工厂应用程序 UI 渲染器所使用的完整绘图词汇。其设计优先级为：

- **热路径中零动态分配** —— 一个 `static uint16_t line_buf[SCREEN_WIDTH]`（竖屏模式下 640 字节）在所有画线、填充和清屏操作之间复用。
- **统一的字节序交换** —— 每个颜色值在写入 `line_buf` 或 `char_buf` 之前，都恰好从主机字节序做一次字节序交换，转换为 SPI 大端序（ST7796 的线路格式）。
- **透明的快照分流** —— 唯一的内部 `gfx_flush()` 封装会同时调用 `st7796_flush()` 和（在采集快照时的）`snap_write()`，因此任何绘图调用点都无需感知快照功能。

`gfx_init()` 有意留空。ST7796 驱动必须在任何绘图调用之前，通过 `st7796_init()` 单独完成初始化。

#### 快照子系统（`ENABLE_SNAPSHOT`）

当在编译期定义了 `ENABLE_SNAPSHOT` 时，`gfx.c` 会获得一个基于文件的帧缓冲分流：

- `gfx_snapshot_begin(filepath)` 打开一个文件，写入 8 字节头部（宽度 + 高度，以 `uint32_t` 小端序存储），并将像素区域预填充为零（黑色）。随后调用方需要执行一次**整屏重绘**来填充该文件。
- 之后每次 `gfx_flush()` 调用都会通过 `snap_write()` 将像素数据写入已打开的文件，并把字节从 SPI 大端序换回原生的 RGB565。
- `gfx_snapshot_end()` 关闭该文件。
- `snap_write()` 使用 `fseek` 将每一行定位到正确的文件偏移（`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`），从而让局部区域更新能落到正确的行上，而无需完整的暂存缓冲区。

原始快照文件由 [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 中的 `snap2png.py` 脚本离线处理，该脚本读取头部中的尺寸信息，并将 RGB565 像素流转换为标准 PNG。

---

### st7796.c — ST7796 SPI 显示屏驱动

`st7796.c` 是一个极简的、仅供工厂应用使用的 ST7796 TFT 控制器 SPI 驱动。它**不**使用 [`display_spi_drivers`](display_spi_drivers.md) 中的共享硬件驱动（`hardware/common/drivers/disp_st7796/`）；而是提供了一个精简、自包含的实现，适合工厂环境（无 LVGL、无 `esp_lcd` 面板 API 抽象、无 ESP3D-X 日志依赖）。

**关键设计选择：**

- 使用 `spi_device_polling_transmit` —— 同步方式，无 DMA 回调依赖，在非 RTOS 敏感的单任务上下文中延迟可预测。
- 在 `spi_bus_initialize()` 之前先调用 `spi_bus_free()`，以处理主固件软件复位进入工厂分区后 SPI3 外设仍保留状态的情况。
- 像素数据以 **4096 字节分块**发送，以符合 SPI DMA 传输大小限制。
- 在 `st7796_init()` 期间背光保持关闭（`gpio_set_level(TFT_LED, 0)`），以避免用户看到部分初始化的画面；调用方随后通过 `st7796_backlight(true)` 开启背光。
- gamma 调校字节（命令 `0xE0`/`0xE1`）与 `hardware/common/drivers/disp_st7796/st7796.c` 中量产 ST7796 驱动所用的取值保持一致，确保工厂应用与主固件之间的视觉一致性。
- DC（数据/命令）GPIO 在每次 SPI 传输之前由 `lcd_cmd()`（DC=0）和 `lcd_data()`（DC=1）直接驱动。

---

## API 参考

### 绘图 API（gfx.h）

所有坐标均以像素为单位，相对于左上角 `(0, 0)`。所有函数都会静默裁剪到屏幕边界之内 —— 没有任何调用会导致越界的 SPI 传输。颜色以原生主机字节序的 RGB565 表示；内部的 `gfx_flush()` 封装会透明地处理 SPI 字节序交换。

**颜色辅助函数：**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**函数参考：**

| 函数 | 签名 | 描述 |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | 占位函数；当前为空操作。绘制前需单独调用 `st7796_init()`。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 用单一 RGB565 颜色填充整个屏幕。每行发送一次整行刷新（竖屏模式下为 480 次调用）。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 在 `(x, y)` 处以前景色和背景色渲染单个 11×21 字符。不可打印字符会被替换为 `?`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 从左到右渲染以空字符结尾的字符串。当下一个字符将超出 `SCREEN_WIDTH` 时停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 从 `(x, y)` 开始绘制宽度为 `w` 的水平线。仅一次 `gfx_flush()` 调用。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 从 `(x, y)` 开始绘制高度为 `h` 的垂直线。每次刷新调用只发送**一个像素** — 在性能敏感路径中请避免很高的线。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 使用 2 条水平线 + 2 条垂直线绘制空心矩形边框。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 绘制实心填充矩形，每行一次整行刷新。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *（需要 `ENABLE_SNAPSHOT`）* 打开一个原始捕获文件。如果已在捕获中或文件无法创建，则返回 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *（需要 `ENABLE_SNAPSHOT`）* 关闭捕获文件。如果当前未在捕获，则返回 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *（需要 `ENABLE_SNAPSHOT`）* 如果当前已打开快照文件，则返回 `true`。 |

### 驱动 API（st7796.h）

| 函数 | 签名 | 描述 |
|----------|-----------|-------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | 配置 GPIO 引脚，初始化 SPI3_HOST 上的 SPI 总线与设备，执行 ST7796 启动序列。成功时返回 `ESP_OK`。 |
| `st7796_backlight` | `void st7796_backlight(bool on)` | 启用（`true`）或禁用（`false`）TFT 背光 GPIO（GPIO 48）。 |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 设置 CASET/RASET 地址窗口，并以 4096 字节的 DMA 块传输 `len` 个 RGB565 像素。数据必须已按 SPI 大端字节序排列。 |

静态函数 `lcd_cmd()`、`lcd_data()` 和 `lcd_data_byte()` 属于 `st7796.c` 的内部实现，不是公共接口的一部分。

---

## 数据流

### 常规渲染路径

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop 对每一行
        G->>G: 将颜色字节交换后写入 line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET（列地址）
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET（行地址）
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR（写入存储器）
        loop 每次 4096 字节的数据块
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### 快照捕获路径

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as SD 卡文件

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → 写入 8 字节头部（width=320、height=480 小端）→ 预填充 307,200 个零字节
    G-->>M: true

    note over M: 整屏重绘开始

    loop 每次绘制调用
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - 显示已更新
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek 到行偏移 → 还原字节顺序 → fwrite 像素
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: 原始文件已就绪，可供 snap2png.py 使用
```

---

## 快照文件格式

由 `gfx_snapshot_begin` / `gfx_snapshot_end` 生成的原始快照文件具有以下二进制布局：

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**文件总大小**（320×480 竖屏）：`8 + 320 × 480 × 2 = 307,208 bytes`

`snap_write()` 函数会在写入文件之前，撤销 `gfx.c` 绘图函数所施加的 SPI 大端字节交换，因此存储的数值是标准图像工具可直接使用的本机字节序 RGB565：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

[`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 中的 `snap2png.py` 脚本会读取该格式并生成标准 PNG 文件。

---

## ST7796 初始化序列

`st7796_init()` 先配置 GPIO 和 SPI，然后执行 ST7796 的上电寄存器初始化序列：

```mermaid
flowchart TD
    A["GPIO 配置\nDC(40) + LED(48) + RST(45) 设为 OUTPUT\n初始化期间背光关闭"] --> B
    B["spi_bus_free(SPI3_HOST)\n清除上一版固件遗留的 SPI 状态"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = 20 MHz, CS = GPIO 41"] --> E
    E["RST 拉低 10 ms → RST 拉高\n⏱ 延时 120 ms"] --> F
    F["CMD 0x11 - 退出睡眠\n⏱ 延时 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - 设置显示方向（默认：0x48 竖屏）"] --> H
    H["CMD 0x3A + 0x55\n像素格式 = 16 位 RGB565"] --> I
    I["CMD 0xF0 + 0xC3\n解锁扩展命令集 2"] --> J
    J["CMD 0xE0 - 正伽马（14 字节）"] --> K
    K["CMD 0xE1 - 负伽马（14 字节）"] --> L
    L["CMD 0xF0 + 0x3C\n锁定扩展命令集 2"] --> M
    M["CMD 0x29 - 开启显示\n⏱ 延时 50 ms"] --> N
    N["初始化完成\n调用者调用 st7796_backlight(true)"]
```

**旋转映射（`SCREEN_ROTATION` → MADCTL 字节）：**

| `SCREEN_ROTATION` | MADCTL | 逻辑尺寸 | 方向 |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | 横向 |
| `1`（**默认**） | `0x48` | **320 × 480** | **纵向** |
| `2` | `0xE8` | 480 × 320 | 横向翻转 |
| `3` | `0x88` | 320 × 480 | 纵向翻转 |

> ⚠️ 纵向默认值（`SCREEN_ROTATION = 1`）与主固件使用的 `res_480_320` UI 资源集方向一致。该取值源自同一 GT911+ST7796 组合在 `esp32_3248s035c` 上经硬件确认的数值，**尚未在该开发板的具体硬件上独立确认**。

---

## 内存设计

本模块的设计目标是在工厂应用的 DRAM 预算约束内运行（不含 WiFi 协议栈，不含蓝牙）。

```mermaid
graph LR
    subgraph Static_BSS["静态区 / BSS —— 零堆开销"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 字节\n在所有绘图调用中重复使用"]
        SF["s_snap_file  FILE*\n仅 ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["栈 —— 每次调用时分配，返回时释放"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 字节\n仅 gfx_draw_char"]
        TX["spi_transaction_t  约 32 字节\nst7796_flush 的内层循环"]
    end
```

**已遵守的关键约束：**

- 任何绘制路径中都不使用 `malloc()` / `new`。
- `char_buf`（462 字节）是每次调用中最大的栈分配；它在项目 [内存约束指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 所定义的 512 字节安全限制之内。
- `line_buf` 是模块级静态变量 —— 同一个缓冲区被复用于每次填充或清除操作的每一行，从而消除了分配开销和碎片化风险。
- `snap_write()` 在紧凑的逐像素循环中使用 `fseek`/`fwrite`，没有中间堆缓冲区；SD 卡的内部缓冲负责保证 I/O 效率。

---

## 硬件配置

所有引脚分配和显示几何参数都在编译时由 `hw_config.h` 解析确定。出厂应用不支持运行时重新配置。

### ST7796 SPI 显示屏（SPI3_HOST）

| 宏 | GPIO | 用途 |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | SPI 外设 |
| `TFT_CS` | 41 | 片选（低电平有效） |
| `TFT_DC` | 40 | 数据/命令选择（低 = 命令，高 = 数据） |
| `TFT_MOSI` | 38 | 输出到显示屏的 SPI 数据 |
| `TFT_CLK` | 39 | SPI 时钟 |
| `TFT_MISO` | NC | 未连接 —— 面板仅支持写入 |
| `TFT_RST` | 45 | 硬件复位（也与 GT911 触摸的 RST 共用） |
| `TFT_LED` | 48 | 背光使能（高电平有效） |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz（保守值；40 MHz 是主固件的目标值） |

### 屏幕尺寸

| 宏 | 竖屏（默认） | 横屏 |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 或 2 |

### 触摸控制器（GT911，I2C）—— 供参考

GT911 触摸控制器与 `TFT_RST` 线（GPIO 45）共用。由于 `st7796_init()` 已经将 RST 由低拉高以复位 ST7796 面板，因此不需要单独的 GT911 硬件复位。触摸由 [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) 处理，不属于本显示模块的一部分。

### 未贴装的外设

按钮（`BUTTON_1/2/3_PIN`）、蜂鸣器（`BUZZER_PIN`）和编码器（`ENCODER_A/B_PIN`）均为 `GPIO_NUM_NC` —— 该开发板仅支持触摸。

---

## 颜色编码与字节序

在阅读或修改渲染代码时，理解字节交换流程很重要：

```mermaid
flowchart LR
    APP["应用程序颜色\nRGB565 主机字节序\n例如 COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\n每种颜色只应用一次，在填充 line_buf 之前"| LBUF
    LBUF["line_buf[]\n大端 RGB565\n（ST7796 传输格式）"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["ST7796 TFT\n从 SPI MOSI 接收大端 RGB565"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["SD 卡文件\n本机字节序 RGB565\n（可被图像工具直接读取）"]
```

`gfx.c` 中的字节交换只在填充 `line_buf` 或 `char_buf` 之前执行一次。由于 `line_buf` 会在多次行调用之间复用（例如 `gfx_fill_rect` 会用同一个缓冲区调用 `gfx_flush` H 次），因此交换仅在缓冲区初始化时发生，而不是每次 flush 时都发生——这避免了驱动原地再次交换所导致的双重交换 bug。与某些 RGB 并口开发板驱动（例如 `esp32s3_8048s043c`）不同，`st7796_flush()` 将像素数据直接发送到 SPI，不做任何额外的字节处理。

---

## 模块关系

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - 菜单、操作、快照触发)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + esp_lcd 运行时)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"gfx_* API"| Display
    Main -->|"sdcard_mount() 先执行\n快照文件路径才有效"| Storage
    Main --> Input
    Tools -.->|"snap2png.py 读取\n来自 SD 的 .raw 文件"| Storage

    Display -.->|"同一块物理面板，\n不同的驱动栈"| BSP
    BSP -.->|"量产运行时\n使用 esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| 模块 | 关系 |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **使用者** —— 调用所有 `gfx_*` 函数来渲染工厂 UI；编排快照生命周期（`gfx_snapshot_begin` → 完整重绘 → `gfx_snapshot_end`） |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **同级模块** —— 挂载 SD 卡（`/sdcard`），使快照文件路径（例如 `/sdcard/snap000.raw`）在调用 `gfx_snapshot_begin()` 之前就已有效 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **同级模块** —— 处理 GT911 电容触摸、按键、编码器和蜂鸣器；与 ST7796 显示屏复位共用 `TFT_RST` GPIO（GPIO 45） |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **工具** —— `snap2png.py` 将本模块写入的 `.raw` 快照转换为 PNG 文件 |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **并行模块** —— BSP 在主手持控制器固件中使用 `esp_lcd` 框架 + LVGL 驱动同一块物理 ST7796 屏幕；本工厂模块提供了一个完全独立、更简单的驱动 |
| [`display_spi_drivers`](display_spi_drivers.md) | **生产版本对应模块** —— `hardware/common/drivers/disp_st7796/st7796.c` 是 BSP 使用的生产版 ST7796 驱动；本模块中的 `st7796.c` 重新实现了相同的初始化序列，不依赖 `esp_lcd`/ESP3D-X 依赖链 |

### 与其他工厂显示模块的对比

在本仓库中，所有基于 SPI 的工厂显示模块，其 `gfx.c` API 完全相同（相同的函数名、相同的 `GFX_RGB565` 宏、相同的 `COLOR_*` 常量、相同的快照协议）。只有底层硬件驱动文件不同：

| 开发板模块 | 显示 IC | 接口 | 驱动文件 |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *（本模块）* | ST7796 | SPI3，20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c`（只写） |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB 并口 | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB 并口 | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB 并口 | `ek9716.c` |

字模尺寸因开发板而异：本开发板使用 **11×21** 字体（比 `pibot_pendant_v1_0` 使用的 8×16 和 `esp32s3_8048s070c` 使用的 12×24 更宽），针对 320 像素的竖屏宽度做了调优。

---

## 关键设计决策

### 不依赖 `esp_lcd`

工厂应用必须保持精简，不引入主固件的组件树。`st7796.c` 只使用普通的 ESP-IDF SPI 主机驱动（`driver/spi_master.h`）和标准 GPIO API —— 不使用 `esp_lcd`、不使用 `esp3d_log`、不使用 LVGL。

### 静态行缓冲区避免堆碎片化

`line_buf[SCREEN_WIDTH]` 在模块作用域静态分配。所有填充操作（`gfx_clear`、`gfx_fill_rect`、`gfx_hline`）都只预填充缓冲区一次，并在多次行 flush 调用之间复用。这在资源受限的环境中防止了堆碎片化，也避免了重复的颜色/交换计算。

### 轮询发送优于中断驱动 SPI

全程使用 `spi_device_polling_transmit()`。工厂应用是单线程的，无法从队列式/异步 SPI 中获益 —— 对于短传输，轮询避免了 FreeRTOS 任务开销，并使传输序列完全可预测。

### SPI 总线重新初始化保护

在 `spi_bus_initialize()` 之前会无条件调用 `spi_bus_free(SPI3_HOST)`。这处理了一种常见情况：软件复位进入工厂分区后，SPI3 仍保留着主固件 `disp_st7796` 驱动留下的状态。

### 4096 字节 DMA 分块

`st7796_flush()` 将较大的像素数据拆分为 4096 字节的分块。无论写入的像素区域有多大，这样都能保持在 SPI DMA 硬件传输尺寸限制之内。

### 快照预填充策略

快照文件在 `gfx_snapshot_begin()` 时会预先填充 307,200 个零字节（黑色）。这确保了在捕获窗口内未被显式重绘的任何屏幕区域显示为黑色，而不是残留陈旧或未初始化的数据——这一点至关重要，因为没有可供复制的 RAM 帧缓冲区。

### 与触摸控制器共用 RST 引脚

GPIO 45 是 ST7796 屏幕面板和 GT911 触摸控制器共用的硬件复位线。`st7796_init()` 中的翻转操作（RST 低电平 → 高电平）会同时复位这两个 IC。不会单独发出触摸复位信号，这简化了初始化流程，并与 `esp32_3248s035c`/`esp32_3248s035r` 开发板所采用的模式一致。
