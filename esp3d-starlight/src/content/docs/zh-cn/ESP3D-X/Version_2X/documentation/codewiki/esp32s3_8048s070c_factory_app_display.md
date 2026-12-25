---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

ESP32-S3 8048S070C 开发板出厂应用（Factory）的显示子系统。它提供了一个轻量级的软件图形 API（`gfx.c`），底层由一个精简的 EK9716 RGB 并口屏幕驱动（`ek9716.c`）支撑，在出厂测试、固件刷写以及 SD 卡更新操作期间驱动一块 800×480 的 7 英寸电容触摸显示屏。

---

## 目录

1. [模块概述](#模块概述)
2. [架构](#架构)
3. [组件说明](#组件说明)
   - [gfx — 图形 API](#gfx--图形-api)
   - [ek9716 — RGB 屏幕驱动封装](#ek9716--rgb-面板驱动包装器)
   - [font12x24 — 位图字体](#font12x24--位图字体)
   - [hw_config — 硬件常量](#hw_config--硬件常量)
4. [数据流](#数据流)
5. [颜色处理流程与字节交换约定](#颜色管线与字节交换约定)
6. [截图功能](#快照功能)
7. [API 参考](#api-参考)
8. [关键设计决策](#关键设计决策)
9. [依赖与相关模块](#依赖与相关模块)

---

## 模块概述

本模块涵盖两个源文件及其头文件：

| 文件 | 作用 |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | 公共绘图 API：清屏、文本、直线、矩形、截图 |
| `Factory/main/ek9716.c` + `ek9716.h` | RGB 并口屏幕驱动：初始化、背光、像素刷新 |
| `Factory/main/font12x24.c` + `font12x24.h` | 自动生成的 12×24 位图字体（ASCII 0x20–0x7E） |
| `Factory/main/hw_config.h` | 开发板专用引脚定义与屏幕尺寸 |

**硬件目标：** ESP32-S3、800×480 EK9716 RGB 屏幕（原生横屏，16 位并口）、GT911 电容触摸（I²C）、SD 卡（SPI）。

**背景：** 出厂应用是一个独立的 ESP-IDF 应用，被刷写到专用的出厂分区中。它在手持控制器主固件之前运行，并提供一个恢复/更新菜单。该显示模块完全用 C 语言渲染这个菜单，不依赖 LVGL —— 调用这些函数的菜单逻辑请参见 [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md)。

---

## 架构

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c - 菜单、操作)"]
    B["gfx.c\n(绘图 API)"]
    C["ek9716.c\n(RGB 面板驱动封装)"]
    D["disp_ek9716\n(共享硬件驱动组件)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF、PSRAM 帧缓冲)"]
    F["font12x24.c\n(位图字体)"]
    G["hw_config.h\n(引脚、SCREEN_WIDTH/HEIGHT)"]
    H["SD 卡\n(快照 .raw 文件)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(内部封装)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|SCREEN_WIDTH / SCREEN_HEIGHT| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## 组件说明

### gfx — 图形 API

**文件：** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

Factory 应用程序的公共绘图接口。所有绘制调用都遵循相同的模式：

1. 应用屏幕裁剪。
2. 将一行大端 RGB565 像素构建到静态的 800 像素行缓冲区中。
3. 调用内部的 `gfx_flush()` 包装函数，它转发到 `ek9716_flush()`，并在快照捕获处于活动状态时同时调用 `snap_write()`。

**静态资源：**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` 有意留空——初始化由面板驱动（`ek9716_init()`）负责，该驱动在 `gfx_init()` 之前由 `main.c` 调用。

---

### ek9716 — RGB 面板驱动包装器

**文件：** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

对共享的 `hardware/drivers_video_rgb/disp_ek9716` 组件的轻量包装（与主手持控制器固件使用相同的驱动）。主要职责：

- 使用开发板的确切时序参数配置 `esp_lcd_rgb_panel`（HSYNC、VSYNC、DE、PCLK、16 个数据引脚）。
- 控制背光 GPIO（仅开/关——恢复菜单无需 PWM 调光）。
- 从 `gfx.c` 接收大端 RGB565 像素数据，将其字节交换为本机字节序，并通过 `esp_lcd_panel_draw_bitmap()` 写入由 PSRAM 支持的帧缓冲区。

**静态资源：**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**7 英寸 EK9716 屏幕的关键时序参数：**

| 参数 | 取值 |
|-----------|-------|
| 像素时钟 | 12 MHz |
| 分辨率 | 800 × 480 |
| HSYNC 脉冲 / 后肩 / 前肩 | 30 / 16 / 210 |
| VSYNC 脉冲 / 后肩 / 前肩 | 13 / 10 / 22 |
| PCLK 有效边沿 | 负极性 |
| 帧缓冲区位置 | PSRAM（`fb_in_psram = true`） |

> **关于像素时钟的说明：** `hw_config.h` 中的注释将 12 MHz 标为初步取值。如果初次刷写后出现“水平画面整体偏移”的症状，请降低时钟（例如降到 11 MHz 或 10 MHz）——这与在 `esp32s3_8048s050c` 上观察到的诊断模式相同。关于通用的方向/时序诊断方法，请参阅 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

### font12x24 — 位图字体

**文件：** `boards/esp32s3_8048s070c/Factory/main/font12x24.c`（自动生成）

| 属性 | 取值 |
|----------|-------|
| 字形尺寸 | 12 × 24 像素 |
| 每字形字节数 | 48（24 行 × 2 字节/行） |
| 字符范围 | ASCII 0x20（空格）– 0x7E（`~`） |
| 位序 | 每字节内 MSB 优先 |

可打印范围之外的字符由 `gfx_draw_char()` 替换为 `?`。字体数据编译进固件的 flash 中，而不是从 SD 卡加载。使用 `Factory/tools/generate_font/generate_font.py` 重新生成（参见 [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)）。

---

### hw_config — 硬件常量

**文件：** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

定义所有由 `gfx.c`、`ek9716.c`、`touch.c`、`sdcard.c`、`buttons.c` 和 `buzzer.c` 使用的开发板专用硬件配置。

**屏幕常量（由 gfx.c 使用）：**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

与 4827s043c 开发板不同（该板的面板安装旋转了 90°，需要单独的物理/逻辑尺寸常量），本面板原生即为横屏。物理尺寸与逻辑尺寸完全一致 —— `DISP_EK9716_ORIENTATION_LANDSCAPE` 是纯粹的直通，没有 `swap_xy` 或镜像变换。

**外设引脚汇总：**

| 外设 | 说明 |
|------------|-------|
| RGB 面板 | 16 个数据引脚（GPIO 1–48）、HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42)，背光 GPIO 2 |
| 触摸（GT911） | I²C0、SDA=19、SCL=20、RST=38、INT=NC（中断引脚默认未连接） |
| SD 卡 | SPI2、MISO=13、MOSI=11、CLK=12、CS=10，20 MHz |
| 按键 | 未焊接（GPIO_NUM_NC） |
| 蜂鸣器 | 未焊接（GPIO_NUM_NC） |
| 编码器 | 未焊接（GPIO_NUM_NC） |

---

## 数据流

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>（PSRAM 帧缓冲）
    participant S as SD 卡<br/>（快照）

    M->>G: gfx_clear(COLOR_BLACK)
    loop 对每一行 y = 0..479
        G->>G: 用大端字节序交换后的颜色填充 line_buf[800]
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: 将 line_buf 字节交换 → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "Update?", WHITE, BLACK)
    loop 对每个字符 c
        G->>G: font12x24_get_glyph(c) → 48 字节位图
        G->>G: 将字形展开到 char_buf[288 像素]
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: 字节交换到 scratch，调用 draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: 快照捕获（ENABLE_SNAPSHOT）
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → 写入 8 字节文件头 → 预填充 768000 字节的零
    M->>G: gfx_fill_rect(...)［完全重绘］
    G->>E: gfx_flush(...)
    G->>S: snap_write() —— 字节交换回本机字节序，每行 fseek+fwrite
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## 颜色管线与字节交换约定

整个技术栈中有两次字节交换操作。对于显示路径而言，它们相互抵消，但各自服务于不同的架构目的：

```mermaid
graph LR
    A["gfx.c - 调用方\nRGB565 原生字节序\n例如 COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\n已做大端字节交换\n（SPI 约定，所有开发板\n共用）"]
    C["ek9716.c - 暂存区\n恢复原生字节序\n（RGB 面板需要原生序）"]
    D["PSRAM 帧缓冲\n原生 RGB565"]
    E["物理 EK9716 面板\n16 位并行总线"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\n在 ek9716_flush() 中"| C
    C --> D
    D --> E
```

**为什么 `gfx.c` 采用大端序？** `gfx.c` 文件是本仓库所有开发板共用的约定。基于 SPI 的屏幕（ILI9341、ST7796 等）以 MSB 优先的方式传输字节，且屏幕控制器期望大端序的 RGB565 —— 因此 `gfx.c` 只做一次字节交换，所有基于 SPI 的开发板驱动都能透明地收到正确的字节顺序。对于这块 RGB 并口开发板，`ek9716.c` 在调用 `esp_lcd_panel_draw_bitmap()` 之前会把交换还原回来。

**为什么 `ek9716.c` 要使用独立的暂存缓冲区？** `gfx_hline()`、`gfx_fill_rect()` 和 `gfx_clear()` 只填充一次 `line_buf`，并且每行只调用一次 `gfx_flush()`，传入的是*同一个缓冲区指针*。如果 `ek9716_flush()` 就地交换字节，第二次行调用收到的将是已经交换过的数据，并再交换回去 —— 从而产生颜色错误的交替行。`ek9716.c` 中的静态 `scratch[SCREEN_WIDTH]` 写入一个独立的缓冲区，使 `line_buf` 在各行之间保持不变。这个问题最初是在 `esp32s3_4827s043c` 开发板的 `ili9485.c` 实现中发现的。

**快照字节交换：** `gfx.c` 中的 `snap_write()` 从 `gfx.c` 自己的行缓冲区接收大端序数据，并在写入文件之前把交换还原回来：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

这可以确保 `.raw` 快照文件中包含 `snap2png.py` 所期望的本机字节序 RGB565 数据。

---

## 快照功能

快照系统在全屏重绘周期期间将一张二进制截图保存到 SD 卡。它通过 `ENABLE_SNAPSHOT` 预处理标志进行条件编译。

### 文件格式

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### 捕获生命周期

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → 写入 8 字节文件头\n→ 预填充 768 000 个零字节
    Capturing --> Capturing : 每次调用 gfx_flush() 都会执行 snap_write()\n（像素按每行计算出的文件偏移写入）
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**预期使用模式**（由 `main.c` 编排）：
1. 挂载 SD 卡（通过 `sdcard_mount()`）。
2. 查找下一个可用的快照文件名（`main.c` 中的 `snap_find_next_number()`）。
3. 调用 `gfx_snapshot_begin("/sdcard/snap000.raw")`。
4. 对目标屏幕状态执行**完整重绘**——预填充的零值意味着在此窗口期间未重绘的任何区域都会显示为黑色。
5. 调用 `gfx_snapshot_end()`。
6. 文件在 SD 卡上立即可读。

`gfx_snapshot_is_capturing()` 让调用方无需访问内部的 `s_snap_file` 指针即可检查捕获状态——在 `main.c` 中用于保护 `snapshot_check()` / `snapshot_take()` 函数。

### 转换为 PNG

工具：`boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

依赖：`pip install Pillow`

该工具对每个像素将本机字节序的 RGB565 解码为 RGB888（含 5 位和 6 位通道扩展），并保存为标准 PNG。完整的工具清单请参见 [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)。

---

## API 参考

### gfx.h — 公共绘图 API

所有坐标均以像素为单位。原点 (0, 0) 位于左上角。所有函数都会静默裁剪到屏幕边界（0–799 × 0–479）内。颜色为 RGB565 值，按调用方的本机字节序自然顺序表示。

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
| `gfx_init` | `void gfx_init(void)` | 空操作占位函数。必须在 `ek9716_init()` 之后调用。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 填充整个 800×480 屏幕。发送 480 次 flush 调用（每行一次）。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 渲染一个 12×24 像素的 ASCII 字符。超出范围的 `c` 渲染为 `?`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 从左到右渲染以空字符结尾的字符串；到达屏幕右边缘时停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 从 (`x`, `y`) 开始、长度为 `w` 像素的水平线。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 长度为 `h` 像素的垂直线。**每个像素行一次 `gfx_flush()`** —— 在性能关键路径中请避免很高的线。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 空心矩形轮廓；由 2 条水平线 + 2 条垂直线组成。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 实心填充矩形；发送 `h` 次整行 flush 调用。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* 打开快照文件，写入头部，并预填充为黑色。如果文件无法创建或捕获已在进行中，返回 `false`。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* 关闭快照文件。如果当前未在捕获，返回 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* 在快照文件处于打开状态时返回 `true`。 |

### ek9716.h — 面板驱动 API

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` 必须在 `app_main()` 中、在任何 `gfx_*` 调用之前被调用。`ek9716_flush()` 是内部实现细节，只由 `gfx.c` 调用，不应从 `main.c` 直接调用。`len` 参数是**像素数量**，而不是字节数。

---

## 关键设计决策

### 原生横向 —— 无物理/逻辑拆分

EK9716 面板以其原生横向方向安装。`SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800，`SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480。`DISP_EK9716_ORIENTATION_LANDSCAPE` 不应用 `swap_xy` 或镜像 —— 它是纯粹的直通。这与 `esp32s3_4827s043c` 不同，后者的 4.3" 面板在 PCB 上旋转了 90°，需要物理/逻辑尺寸拆分。完整的方向与旋转数学模型参见 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

### PSRAM 帧缓冲区（RGB 并行接口）

`esp_lcd_rgb_panel` 需要在 PSRAM 中有一个持久化的帧缓冲区（`fb_in_psram = true`）。DMA 引擎持续扫描该缓冲区以驱动 RGB 并行总线 —— 不像 SPI 面板那样有"发送区域"命令。`esp_lcd_panel_draw_bitmap()` 将新的像素复制到 PSRAM 缓冲区中，显示器在下一帧扫描时读取这些变化。这也意味着使用单个帧缓冲区（无双重缓冲）以将 PSRAM 消耗控制在一定范围内。

### 所有开发板共用的 `gfx.c` 约定

`gfx.c` 的 API 及其大端内部约定在本仓库中每一个带有 factory app 显示模块的开发板（pibot_pendant_v1_0、esp32s3_4827s043c、esp32s3_8048s043c、esp32s3_8048s050c 等）上都逐字节完全一致。唯一与具体开发板相关的部分是 `*_flush()` 后端（这里是 `ek9716_flush()`，其他地方是 `st7262_flush()`、`ili9341_flush()` 等）。这种可移植性是有意为之的，在移植到新开发板时应予以保留。

### 无 LVGL 依赖

Factory 应用仅使用这个原生 `gfx` API 来渲染其整个菜单。这消除了 LVGL 的初始化开销，使 factory 分区的二进制体积保持最小，并避免了 FreeRTOS 任务约束（在主固件中 LVGL 在 Core 1 上是单线程的）。为配置主固件的 LVGL 而存在的 BSP 组件（`esp32s3_8048s070c_bsp`）是一个完全独立的组件，不会被链接进 Factory 应用的二进制文件中。

---

## 依赖与相关模块

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - 菜单与操作逻辑"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - SD 挂载/卸载"]
    INPUT["esp32s3_8048s070c_factory_app_input\n触摸、按键、编码器、蜂鸣器"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py、烧写脚本"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716 共享组件"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL（仅主固件）"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\n对应模块，ILI9341 SPI 面板"]

    MAIN -->|"调用所有 gfx_* 函数"| THIS
    THIS -->|"ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap"| RGBDRV
    THIS -.->|"ENABLE_SNAPSHOT：\nsnap_write 写入 /sdcard"| STOR
    TOOLS -.->|"snap2png.py 将 .raw 转换为 .png\ngenerate_font.py 重新生成字体"| THIS
    BSP -.-|"共用 EK9716 硬件驱动，但\n应用与 LVGL 上下文相互独立"| THIS
    INPUT -->|"触摸事件触发重绘\n由 main.c 统一调度"| MAIN
    PIBOT -.-|"相同的 gfx.c API 约定\n不同的 LCD 后端"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| 模块 | 关系 |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **使用者。** 调用所有 `gfx_*` 函数来渲染工厂恢复菜单、进度条和状态消息。 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **运行时依赖（有条件）。** 当 `ENABLE_SNAPSHOT` 启用时，必须在调用 `gfx_snapshot_begin()` 之前挂载 SD 卡。 |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **同级模块。** 触摸事件在 `main.c` 中驱动菜单选择和重绘请求，而不是直接在本模块中处理。 |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **开发工具。** `snap2png.py` 将 `.raw` 快照文件转换为 PNG；`generate_font.py` 重新生成 `font12x24.c`。 |
| [display_rgb_drivers](display_rgb_drivers.md) | **硬件驱动。** 提供共享的 `disp_ek9716` 组件（RGB 面板配置 + `esp_lcd_rgb_panel` 初始化），供 `ek9716.c` 使用。 |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **共享硬件，不同上下文。** BSP 将同一块 EK9716 面板配置为在主固件中与 LVGL 配合使用；工厂应用不使用该 BSP。 |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **类似模块。** PiBot Pendant v1.0 工厂显示（ILI9341 SPI，240×320）。相同的 `gfx.c` API 约定；不同的 `ili9341.c` 后端和屏幕尺寸。 |
