---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

PiBot Pendant V1.0 出厂应用的显示子系统。它提供一套两层结构——绘图 API（`gfx.c`）构建在一个极简的 ILI9341 SPI 驱动（`ili9341.c`）之上——出厂应用借助它来渲染交互式菜单界面、进度指示器和诊断屏幕。可选的快照子系统（在定义 `ENABLE_SNAPSHOT` 时编译进固件）会把每一帧渲染结果同时转存为 SD 卡上的原始文件，以便 `snap2png.py` 工具生成出厂测试结果的 PNG 审计记录。

---

## 目录

1. [架构概述](#架构概述)
2. [组件说明](#组件说明)
   - [gfx.c —— 图形抽象层](#gfxc--图形抽象层)
   - [ili9341.c —— ILI9341 SPI 显示驱动](#ili9341c--ili9341-spi-显示屏驱动)
3. [API 参考](#api-参考)
   - [绘图 API（gfx.h）](#绘图-apigfxh)
   - [驱动 API（ili9341.h）](#驱动-apiili9341h)
4. [数据流](#数据流)
   - [正常渲染路径](#正常渲染路径)
   - [快照捕获路径](#快照捕获路径)
5. [快照文件格式](#快照文件格式)
6. [ILI9341 初始化序列](#ili9341-初始化序列)
7. [内存设计](#内存设计)
8. [硬件配置](#硬件配置)
9. [颜色编码与字节序](#颜色编码与字节序)
10. [模块关系](#模块关系)

---

## 架构概述

该模块是一个自包含的显示栈，与主固件中基于 LVGL 的 UI 系统相互隔离。它完全运行在出厂应用的单一任务上下文中——不使用 LVGL、不使用 DMA 回调、不使用 FreeRTOS 队列。所有 SPI 传输都采用同步轮询（`spi_device_polling_transmit`）。

```mermaid
graph TD
    subgraph Factory_App["出厂应用（pibot_pendant_v1_0_factory_app）"]
        MAIN["main.c\n（draw_header、draw_menu、\ndraw_progress、…）"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\n图形抽象层\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["快照子系统\n（ENABLE_SNAPSHOT）\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nILI9341 SPI 驱动\n───────────────────────\nilI9341_init / ili9341_flush\nilI9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["硬件"]
        SPI["ESP-IDF SPI 主机\n（轮询模式）"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["SD 卡\n（快照文件）"]
    end

    MAIN -->|"gfx_* 调用"| GFX
    GFX -->|"gfx_flush() 包装器"| ILI
    GFX -.->|"snap_write()\n[如果正在捕获]"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### 各层职责

| 层 | 文件 | 作用 |
|-------|------|------|
| **绘图 API** | `gfx.c` | 像素级图元；字节序交换管理；快照分流 |
| **硬件驱动** | `ili9341.c` | SPI 总线配置；ILI9341 寄存器序列；分块传输 |
| **字体数据** | `font8x16.h` | 通过 `font8x16_get_glyph()` 访问的内置 8×16 点阵字体 |
| **引脚配置** | `hw_config.h` | `TFT_*` GPIO/SPI 宏；`SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## 组件说明

### gfx.c — 图形抽象层

`gfx.c` 提供了出厂应用程序 UI 渲染器所使用的完整绘图词汇。其设计优先级为：

- **热绘图路径中零动态分配** —— 一个 `static uint16_t line_buf[SCREEN_WIDTH]` 在所有画线、填充和清屏操作之间复用。
- **统一的字节序交换** —— 每个颜色值都从主机字节序一次性交换为 SPI 大端字节序（ILI9341 的线路格式），然后才写入 `line_buf` 或 `char_buf`。
- **透明的快照分流** —— 唯一的内部 `gfx_flush()` 封装会同时调用 `ili9341_flush()` 和（在捕获时的）`snap_write()`，因此没有任何绘图调用点需要感知快照功能。

`gfx_init()` 有意留空。在任何绘图调用之前，必须通过 `ili9341_init()` 单独初始化 ILI9341 驱动。

#### 快照子系统（`ENABLE_SNAPSHOT`）

当在编译期定义了 `ENABLE_SNAPSHOT` 时，`gfx.c` 会获得一个基于文件的帧缓冲分流：

- `gfx_snapshot_begin(filepath)` 打开一个文件，写入 8 字节的头部，并将像素区域预填充为零（黑色）。随后调用方需要执行一次**整屏重绘**来填充该文件。
- 之后每次 `gfx_flush()` 调用都会通过 `snap_write()` 将像素数据写入已打开的文件，并把字节从 SPI 大端序换回原生的 RGB565。
- `gfx_snapshot_end()` 关闭该文件。
- `snap_write()` 使用 `fseek` 将每一行定位到正确的文件偏移（`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`），从而让局部区域更新能落到正确的行上，而无需完整的暂存缓冲区。

原始快照文件由 [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) 的 `snap2png.py` 脚本离线处理，该脚本读取头部中的尺寸信息，并将 RGB565 像素流转换为标准 PNG。

---

### ili9341.c — ILI9341 SPI 显示屏驱动

`ili9341.c` 是一个极简的、仅供出厂应用使用的 ILI9341 TFT 控制器 SPI 驱动。它不使用 [`display_spi_drivers`](display_drivers_spi.md) 中的共享硬件驱动，而是提供了一个精简、自包含的实现，适合出厂环境（无 LVGL，无 ESP LCD 面板 API 抽象）。

**关键设计选择：**

- 使用 `spi_device_polling_transmit` —— 同步方式，不依赖 DMA 回调，在非 RTOS 敏感的单任务上下文中延迟可预测。
- 在 `spi_bus_initialize()` 之前先调用 `spi_bus_free()`，以处理上一版固件软件复位后 SPI2 外设仍保留状态的情况。
- 像素数据以 **4096 字节块**发送，以符合 SPI DMA 传输大小限制。
- 在 `ili9341_init()` 期间背光保持关闭（`gpio_set_level(TFT_LED, 0)`），以避免用户看到部分初始化的画面；调用方随后通过 `ili9341_backlight(true)` 开启背光。
- 显示反转（`0x21`）默认启用，因为大多数 ILI9341 面板都需要它才能正确渲染颜色。源码中的注释为遇到颜色反转问题的硬件移植者提供了指引。
- DC（数据/命令）GPIO 在每次 SPI 传输前由 `lcd_cmd()`（DC=0）和 `lcd_data()`（DC=1）直接驱动。

---

## API 参考

### 绘图 API（gfx.h）

所有坐标都是相对于左上角 `(0, 0)` 的像素值。所有函数都会静默裁剪到屏幕边界内 —— 没有任何调用会导致越界的 SPI 传输。

| 函数 | 签名 | 说明 |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | 占位函数；目前为空操作。绘图前需单独调用 `ili9341_init()`。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 用单一 RGB565 颜色填充整个屏幕。使用 `line_buf` 逐行渲染。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 在 `(x, y)` 处以前景色和背景色渲染单个 8×16 字符。不可打印字符会被替换为 `?`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 从左到右渲染一个以空字符结尾的字符串。当下一个字符将超出 `SCREEN_WIDTH` 时停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 从 `(x, y)` 开始绘制宽度为 `w` 的水平线。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 从 `(x, y)` 开始绘制高度为 `h` 的垂直线。每次 flush 调用发送一个像素。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 使用四次画线调用绘制空心矩形轮廓。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 使用 `line_buf` 逐行绘制实心填充矩形。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *（需要 `ENABLE_SNAPSHOT`）* 打开一个原始捕获文件。如果已在捕获中或文件无法创建，则返回 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *（需要 `ENABLE_SNAPSHOT`）* 关闭捕获文件。如果当前未在捕获，则返回 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *（需要 `ENABLE_SNAPSHOT`）* 如果当前已打开快照文件，则返回 `true`。 |

### 驱动 API（ili9341.h）

| 函数 | 签名 | 说明 |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | 配置 GPIO 引脚，初始化 SPI 总线和设备，执行 ILI9341 启动序列。成功时返回 `ESP_OK`。 |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | 启用（`true`）或禁用（`false`）TFT 背光 GPIO。 |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 设置列/行地址窗口，并以 4096 字节块发送 `len` 个 RGB565 像素。数据必须已经是 SPI 大端字节序。 |

静态函数 `lcd_cmd()`、`lcd_data()` 和 `lcd_data_byte()` 是 `ili9341.c` 的内部实现，不属于公共接口。

---

## 数据流

### 正常渲染路径

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop 对每一行
        G->>G: 将颜色字节交换后写入 line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - 列地址
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - 行地址
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - 写入显存
        loop 每次 4096 字节的数据块
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### 快照捕获路径

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as SD 卡文件

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → 写入 8 字节头 → 预填充零（黑色）
    G-->>M: true

    note over M: 开始全屏重绘

    loop 每次绘制调用
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - 显示器已更新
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
0        4        uint32 LE     Screen width  (e.g. 240)
4        4        uint32 LE     Screen height (e.g. 320)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**文件总大小**（240×320 屏幕）：`8 + 240 × 320 × 2 = 153,608 bytes`

`snap_write()` 函数在写入文件之前会撤销 `gfx.c` 绘图函数施加的 SPI 大端字节交换，因此存储的值为原生字节序的 RGB565，可被标准图像工具直接使用。

[`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) 中的 `snap2png.py` 脚本可读取此格式并生成标准 PNG 文件。

---

## ILI9341 初始化序列

`ili9341_init()` 在运行 ILI9341 启动寄存器序列之前配置 GPIO 和 SPI：

```mermaid
flowchart TD
    A["GPIO 配置\nDC 引脚 + LED 引脚设为 OUTPUT\n初始化期间背光关闭"] --> B
    B["spi_bus_free(TFT_HOST)\n清除上一版固件遗留的 SPI 状态"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ, CS = TFT_CS"] --> E
    E["CMD 0x01 - 软件复位\n⏱ 延时 150 ms"] --> F
    F["CMD 0x11 - 退出睡眠\n⏱ 延时 120 ms"] --> G
    G["CMD 0x3A + 0x55\n像素格式 = 16 位 RGB565"] --> H
    H["CMD 0x21 - 开启显示反转\n大多数 ILI9341 面板需要此项才能正确显示颜色\n若颜色显示为反色，请改为 0x20"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\n内存访问控制 - 设置显示方向"] --> J
    J["CMD 0x29 - 开启显示\n⏱ 延时 50 ms"] --> K
    K["初始化完成\n调用方调用 ili9341_backlight(true)"]
```

**旋转映射（通过 `SCREEN_ROTATION` 设置 MADCTL 字节）：**

| `SCREEN_ROTATION` | MADCTL | 方向 |
|:-----------------:|--------|-------------|
| 0 | `0x28` | 横屏 |
| 1 | `0x48` | 竖屏 |
| 2 | `0xE8` | 横屏反转 |
| 3 | `0x88` | 竖屏反转 |

---

## 内存设计

本模块的设计目标是在出厂应用受限的 DRAM 预算内运行（没有 WiFi 协议栈、没有蓝牙，但仍是一个资源受限的 ESP32）。

```mermaid
graph LR
    subgraph Static_BSS["静态区 / BSS - 零堆开销"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 字节\n在所有绘图调用中复用"]
        SF["s_snap_file  FILE*\n仅 ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["栈 - 每次调用时分配，返回时释放"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 字节\n仅 gfx_draw_char"]
        TX["spi_transaction_t  约 32 字节\nil9341_flush 的内层循环"]
    end
```

**遵守的关键约束：**

- 任何绘制路径中都不使用 `malloc()` / `new`。
- `char_buf`（256 字节）是每次调用中最大的栈分配；它在项目内存指南定义的 512 字节安全限制之内。
- `line_buf` 是模块级静态变量——同一段缓冲区被复用于每次填充或清除操作的每一行，既消除了分配开销，也消除了碎片风险。
- `snap_write()` 在紧凑的逐像素循环中使用 `fseek`/`fwrite`，没有中间堆缓冲区；SD 卡的内部缓冲负责处理 I/O 效率。

---

## 硬件配置

所有引脚分配和显示几何参数都在编译时从 `hw_config.h` 解析确定。出厂应用不支持运行时重新配置。

| 宏 | 用途 |
|-------|---------|
| `TFT_HOST` | ESP32 SPI 主机（`SPI2_HOST` / `SPI3_HOST`） |
| `TFT_MOSI` | GPIO：SPI 主输出（向显示屏发送数据） |
| `TFT_MISO` | GPIO：SPI 主输入（通常为 `-1`；显示屏只写） |
| `TFT_CLK` | GPIO：SPI 时钟 |
| `TFT_CS` | GPIO：片选（低电平有效） |
| `TFT_DC` | GPIO：数据/命令选择（低 = 命令，高 = 数据） |
| `TFT_LED` | GPIO：背光使能 |
| `TFT_SPI_FREQ_HZ` | SPI 时钟频率（Hz） |
| `SCREEN_WIDTH` | 显示宽度（像素，例如 240） |
| `SCREEN_HEIGHT` | 显示高度（像素，例如 320） |
| `SCREEN_ROTATION` | 旋转索引 0–3（见上面的旋转映射） |
| `FONT_WIDTH` | 字符单元宽度（像素，8） |
| `FONT_HEIGHT` | 字符单元高度（像素，16） |
| `FONT_BYTES_PER_ROW` | `font8x16` 位图中每行字形的字节数 |

完整的硬件原理图和引脚映射，请参见 [PiBot CNC Pendant 硬件文档](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)。

---

## 颜色编码与字节序

在阅读或修改渲染代码时，理解字节交换流水线很重要：

```mermaid
flowchart LR
    APP["应用程序颜色\nRGB565 主机字节序\n例如 0xF800 = 红色"]
    -->|"(c >> 8) | (c << 8)\ngfx.c 中字节交换"| BUF
    BUF["SPI 缓冲区 / line_buf\nRGB565 大端字节序\n例如 0x00F8 = 传输线上的红色"]
    -->|"ili9341_flush()\nMOSI 线路"| PANEL
    PANEL["ILI9341 面板\n正确解码 RGB565\n显示红色像素"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\n取消交换"| FILE
    FILE["原始快照文件\nRGB565 本机字节序\n已为 snap2png.py 准备就绪"]
```

- **每种颜色在 `gfx.c` 内部都只进行一次字节交换**，之后才进入 `line_buf` 或 `char_buf`。
- `ili9341_flush()` 接收已经交换过的数据，并通过 SPI 原样发送。
- `snap_write()` 从 `gfx_flush()` 接收交换后的数据，并在写入文件之前**取消交换**，恢复为适合离线处理工具使用的本机字节序 RGB565。

---

## 模块关系

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n（本模块）"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"gfx_* 绘图调用"| DISP
    DISP -.->|"快照 .raw 文件\n（ENABLE_SNAPSHOT）"| STORAGE
    TOOLS -.->|"snap2png.py 读取\n原始快照文件"| STORAGE
    INPUT -->|"按钮/触摸事件\n触发 UI 重绘"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\n启动工厂应用"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\n共享 ILI9341 驱动\n用于主固件"]
    end

    DISP -.->|并行实现\n仅工厂使用，不使用 LVGL| SHARED_ILI
```

**关系摘要：**

| 相关模块 | 关系 |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | 主要使用者 —— `main.c` 中的所有 `draw_*` 函数都会调用本模块的 `gfx_*` API |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | 同级模块 —— 按键/触摸/编码器事件通过 `main.c` 触发屏幕重绘 |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | 快照输出目标 —— 调用 `gfx_snapshot_begin()` 之前必须通过 `sdcard_mount()` 挂载 SD 卡 |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | 离线使用者 —— `snap2png.py` 将本模块生成的原始 `.raw` 文件转换为 PNG 图像 |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | 启动初始化本显示子系统的出厂应用程序 |
| [`display_spi_drivers`](display_drivers_spi.md) | 并行实现 —— 主固件使用共享的 ESP LCD 面板 API ILI9341 驱动；出厂应用程序使用自己的精简版本，不依赖 LVGL |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | BSP 层在主固件中使用 LVGL 驱动同一块物理屏幕 —— 代码路径不同，硬件相同 |

> **重要：** 本模块仅属于**出厂固件**。它**不会**被链接进主手持控制器固件。主固件的显示栈使用 LVGL，并通过 [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) 开发板支持包使用 [`display_spi_drivers`](display_drivers_spi.md) 面板驱动。有关出厂固件与主固件之间完整的显示驱动架构对比，请参阅 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。
