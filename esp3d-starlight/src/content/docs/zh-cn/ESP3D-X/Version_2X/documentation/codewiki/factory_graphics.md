---
title: "工厂图形模块"
---

# 工厂图形模块

`factory_graphics` 模块是一个极简、自包含的 2D 图形库，仅供 **Factory Application** 使用。它提供原始的像素级绘图图元，直接写入 LCD 控制器——完全绕过 LVGL 和主固件的 UI 栈——因此非常适合启动前的工厂测试、固件刷写界面以及生产验证过程中的快照捕获。

每块受支持的开发板都有自己的一份 `gfx.c`，负责将统一的公共 API 适配到该开发板专用的 LCD 驱动和字体大小。所有变体的 API 约定完全相同。

> **相关模块：**
> - [factory_app.md](factory_app.md) — Factory Application 的父级入口与编排
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — `gfx.c` 所封装的各开发板专用 LCD 驱动刷新函数
> - [factory_core.md](factory_core.md) — UI 层，调用 `draw_*` 辅助函数并委托给本模块
> - [factory_tools.md](factory_app.md) — `snap2png.py` 工具，用于将原始快照文件转换为 PNG 图像

---

## 架构概述

```mermaid
graph TD
    subgraph "工厂应用程序"
        MAIN["factory_core<br/>(main.c)<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["公共 API<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["gfx_flush() 封装<br/>（内部）"]
        SNAP["快照子系统<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write()（内部）"]
        LINEBUF["静态 line_buf[SCREEN_WIDTH]<br/>uint16_t - 无堆分配"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>（SPI）"]
        ILI9341["ili9341_flush()<br/>（SPI）"]
        ILI9485["ili9485_flush()<br/>（RGB）"]
        ST7262["st7262_flush()<br/>（RGB 并行）"]
        RM68120["rm68120_flush()<br/>（I80）"]
        ST7796I80["st7796_i80_flush()<br/>（I80）"]
    end

    subgraph "Fonts (编译时，按开发板)"
        F8["font8x16<br/>（480x272 开发板）"]
        F11["font11x21<br/>（320x480 开发板）"]
        F12["font12x24<br/>（800x480 开发板）"]
    end

    subgraph "快照输出"
        RAWFILE["原始 .snap 文件<br/>位于 SD 卡<br/>（RGB565，行优先）"]
        SNAP2PNG["snap2png.py<br/>（factory_tools）"]
        PNG["PNG 预览图像"]
    end

    MAIN -->|调用| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|开发板专用| ST7796
    FLUSH -->|开发板专用| ILI9341
    FLUSH -->|开发板专用| ILI9485
    FLUSH -->|板卡特定| ST7262
    FLUSH -->|板卡特定| RM68120
    FLUSH -->|板卡特定| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|字形查找| F8
    API -->|字形查找| F11
    API -->|字形查找| F12
```

---

## 开发板变体矩阵

每块开发板在 `boards/<board>/Factory/main/` 下都有自己的 `gfx.c`。各实现的结构完全相同；只有所包含的 LCD 驱动头文件和字体头文件不同。

| 开发板 | LCD 驱动（flush 函数） | 总线 | 字体 | 屏幕尺寸 |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB 并行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB 并行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB 并行 | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB 并行 | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | 开发板特定 | 开发板特定 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | 开发板特定 | 开发板特定 |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | 开发板特定 | 240 x 320 |

> **注意：** `SCREEN_WIDTH` 和 `SCREEN_HEIGHT` 在开发板本地的 `hw_config.h` 中定义。`gfx.c` 从不硬编码显示尺寸——所有尺寸引用都通过这两个宏完成。

---

## 组件关系

```mermaid
graph LR
    subgraph "每块板  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["LCD 驱动 .c/.h<br/>(st7796 / ili9341 / st7262 / ...)"]
        FONT["字体位图 .c/.h<br/>(font11x21 / font8x16 / font12x24)"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>(factory_core)"]
    end

    GFX -->|包含| LCD
    GFX -->|包含| FONT
    GFX -->|包含| HW
    MAIN_C -->|"调用 gfx_*()"| GFX
    LCD -->|"SPI / RGB / I80 传输"| DISPLAY["物理 LCD"]
```

---

## 公共 API 参考

以下所有函数都在 `gfx.h` 中声明，并且在每个开发板变体上都具有相同的签名。

### 初始化

#### `void gfx_init(void)`

初始化图形子系统。目前它是一个空操作占位函数——快照捕获通过 `gfx_snapshot_begin()` 按需开启。必须在调用任何其他 `gfx_*` 函数之前调用一次。

---

### 基本绘图

所有颜色都是 16 位 **RGB565**，采用主机（本机）字节序。模块内部会在发送给硬件之前为 SPI 显示屏处理字节交换。

#### `void gfx_clear(uint16_t color)`

用单一颜色填充整个屏幕。使用静态的 `line_buf`，每次刷新一行，以避免占用大量栈空间。

| 参数 | 说明 |
|---|---|
| `color` | RGB565 填充颜色（主机字节序） |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

在像素位置 `(x, y)` 渲染单个 ASCII 字符（0x20-0x7E）。不可打印字符会被替换为 `?`。字形先渲染到一个临时栈缓冲区（`FONT_WIDTH x FONT_HEIGHT` 像素），然后通过一次 LCD 写入调用刷出。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 字符单元格的左上角，单位为像素 |
| `c` | 要渲染的 ASCII 字符 |
| `fg` | 前景（墨迹）颜色，RGB565 |
| `bg` | 背景颜色，RGB565 |

**裁剪：** 超出右边缘或下边缘的字符会被裁剪到屏幕边界内。如果 `x < 0` 或 `y < 0`，则完全跳过该字符。

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

通过对每个字符调用 `gfx_draw_char()` 来渲染以空字符结尾的字符串，每个字符使 `x` 前进 `FONT_WIDTH`。到达屏幕右边缘时停止，不换行。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 第一个字符的基线位置，单位为像素 |
| `str` | 以空字符结尾的 ASCII 字符串 |
| `fg`、`bg` | 前景色和背景色，RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

从 `(x, y)` 开始绘制宽度为 `w` 的水平线。用该颜色填充 `line_buf` 并执行一次 LCD 刷新。裁剪到屏幕边界。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 起始位置 |
| `w` | 宽度，单位为像素 |
| `color` | RGB565 线条颜色 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

从 `(x, y)` 开始绘制高度为 `h` 的垂直线。每行执行一次单像素刷新。裁剪到屏幕边界。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 起始位置 |
| `h` | 高度，单位为像素 |
| `color` | RGB565 线条颜色 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

绘制空心矩形轮廓。内部由四次 `gfx_hline()` 和 `gfx_vline()` 调用组成：上边、下边、左边、右边。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 左上角 |
| `w`、`h` | 宽度和高度，单位为像素 |
| `color` | RGB565 轮廓颜色 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

绘制实心填充矩形。用该颜色填充 `line_buf` 一次，然后逐行刷出。裁剪到屏幕边界。

| 参数 | 说明 |
|---|---|
| `x`、`y` | 左上角 |
| `w`、`h` | 宽度和高度，单位为像素 |
| `color` | RGB565 填充颜色 |

---

### 快照 API

只有在构建时定义了 `ENABLE_SNAPSHOT`，快照子系统才会被编译进去。当该宏不存在时，`gfx_snapshot_begin()` 和 `gfx_snapshot_end()` 返回 `false`，`gfx_snapshot_is_capturing()` 也返回 `false`——所有其他绘图函数行为正常。

#### `bool gfx_snapshot_begin(const char *filepath)`

打开 `filepath` 处的原始二进制文件（必须是已挂载文件系统上的路径，通常是 SD 卡），并开始拦截所有 `gfx_flush()` 调用，以便在输出到显示器的同时把像素数据镜像写入该文件。

文件在打开时立即被预分配并清零，这样任何未被显式重绘的区域都保持黑色，而不会包含垃圾数据。

| 参数 | 说明 |
|---|---|
| `filepath` | 输出文件的完整路径，例如 `/sdcard/snap0001.snap` |

**返回值：** 成功时返回 `true`；如果已有捕获正在进行，或文件无法创建，则返回 `false`（错误通过 `ESP_LOGE` 记录）。

**写入的文件格式：**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
文件总大小：`8 + SCREEN_WIDTH x SCREEN_HEIGHT x 2` 字节。

> **调用者责任：** 调用 `gfx_snapshot_begin()` 之后，调用者必须在调用 `gfx_snapshot_end()` 之前触发一次完整的屏幕重绘。只有在该时间窗口内执行的绘制操作才会被捕获。

---

#### `bool gfx_snapshot_end(void)`

关闭快照文件并停止像素拦截。

**返回值：** 成功时返回 `true`；若没有正在进行的捕获，则返回 `false`。

---

#### `bool gfx_snapshot_is_capturing(void)`

如果当前有快照文件处于打开状态并且正在捕获像素数据，则返回 `true`。

---

## 数据流

### 常规绘制路径

```mermaid
sequenceDiagram
    participant APP as factory_core（main.c）
    participant GFX as gfx.c
    participant LCD as LCD 驱动（st7796 / st7262 / ...）
    participant HW as 物理显示屏

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop 逐字符
        GFX->>GFX: gfx_draw_char() - 在栈上构建 char_buf
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: SPI / RGB / I80 像素传输
    end
```

### 快照捕获路径

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as LCD 驱动
    participant FILE as SD 卡上的 .snap 文件

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - 写入 8 字节头部，预填充零值

    note over APP,FILE: 调用者触发整屏重绘

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: 每行调用一次 gfx_flush()
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek 到行偏移，fwrite 原生 RGB565

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: 每个字符调用一次 gfx_flush()
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek 到字符区域，fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: SD 卡上的 .snap 文件写入完成
    note over FILE: factory_tools 的 snap2png.py 转换为 PNG
```

### 颜色编码流程

```mermaid
flowchart LR
    A["API 调用<br/>color = 本机 RGB565<br/>（主机字节序）"]
    B["为 SPI 传输做字节交换<br/>swapped = (color >> 8) | (color << 8)"]
    C["存储在 line_buf / char_buf 中"]
    D["gfx_flush() 传给 LCD 驱动<br/>（SPI 线上为大端序）"]
    E["snap_write()<br/>交换回本机格式<br/>native = (sw >> 8) | (sw << 8)"]
    F["写入 .snap 文件<br/>（本机 RGB565 小端序）"]

    A --> B --> C --> D
    C --> E --> F
```

> **为什么要做两次字节交换？** SPI LCD 控制器在传输线上期望大端的 RGB565 数据。渲染缓冲区中保存的是已经预先交换过、可直接供 LCD 驱动使用的数据。快照写入程序收到的正是这些预先交换过的缓冲区，它会在写入磁盘前把交换还原回来，从而生成原生的小端 RGB565 数据，`snap2png.py` 无需任何额外转换即可直接读取。

---

## 内部设计说明

### 静态行缓冲区

单个 `static uint16_t line_buf[SCREEN_WIDTH]` 由 `gfx_clear()`、`gfx_hline()` 和 `gfx_fill_rect()` 共用。这消除了热点渲染路径上的所有堆内存分配，并在受限的工厂应用环境中保证了可预测的内存占用。

字符绘制路径使用一个大小为 `FONT_WIDTH x FONT_HEIGHT` 像素的局部**栈**缓冲区（对 font12x24 而言最多 288 字节）。所有缓冲区都保持在 ESP32 工厂环境的安全分配限制之内。

### 不依赖 LVGL

`gfx.c` 对 LVGL 零依赖。这是有意为之：工厂应用在主动作程序之前启动，不会初始化 LVGL 的调度器或任务，并且只需要简单、确定的像素输出以及极小的初始化开销。关于主动作固件的 UI 系统，参见 [display_core.md](ui_core.md)。

### 裁剪

每个绘图图元在调用 `gfx_flush()` 之前都会校验并裁剪坐标。完全落在 `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` 之外的坐标不会产生任何输出，也不会导致崩溃。

### 快照字节偏移量计算

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

在绘制区域内，每更新一行就会调用一次 `fseek()`。这种随机访问写入模型使各个绘制调用（字符、矩形）只需更新文件中属于自己的那部分区域，而无需在 RAM 中保存完整的帧缓冲区。

### 快照预分配

`gfx_snapshot_begin()` 以 512 字节为一块进行写入，把整个 `SCREEN_WIDTH x SCREEN_HEIGHT x 2` 像素区域全部写为零值。这样即使调用方没有重绘每一个像素，也能保证得到一幅完整有效的图像，并避免未使用的屏幕区域出现未定义数据。

---

## 文件位置

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## 依赖项汇总

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>公共 API 声明"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["板级 LCD 驱动头文件<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["字体头文件<br/>font11x21.h / font8x16.h / font12x24.h<br/>提供 font_get_glyph()"]
    GFX -->|"仅 ENABLE_SNAPSHOT"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - 用于快照预填充的 memset"]
```

| 头文件 / 库 | 作用 |
|---|---|
| `gfx.h` | 公共 API 声明（由 `main.c` 及其他调用方包含） |
| `hw_config.h` | 屏幕与字体尺寸宏（与开发板相关的取值） |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | LCD 驱动刷新（flush）函数声明 |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | 字形位图表与 `font*_get_glyph()` 查找 |
| `<string.h>` | 用于快照文件预填充的 `memset()` |
| `<stdio.h>`、`<errno.h>` | 快照文件 I/O（`fopen`、`fwrite`、`fseek`、`fclose`） |
| `esp_log.h` | 快照状态消息 `ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW` |
