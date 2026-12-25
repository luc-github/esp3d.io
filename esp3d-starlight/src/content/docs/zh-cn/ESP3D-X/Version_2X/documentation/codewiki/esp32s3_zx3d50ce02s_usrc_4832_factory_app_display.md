---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

ESP32-S3 ZX3D50CE02S USRC 4832 工厂应用的显示子系统。本模块负责工厂测试与固件恢复过程中使用的完整渲染栈：由一个通过 8 位 Intel 8080（i80）并行总线驱动的 ST7796 控制器，前端搭配一个轻量级软件图形库。它是四个同级模块之一，这些模块共同构成本开发板的完整工厂应用 —— 调用本层的恢复/菜单逻辑请参见 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)。

---

## 目录

1. [模块概述](#1-模块概述)
2. [架构](#2-架构)
3. [组件：ST7796 I80 驱动（`st7796_i80.c`）](#3-组件st7796-i80-驱动st7796_i80c)
4. [组件：GFX 图形库（`gfx.c`）](#4-组件gfx-图形库gfxc)
5. [数据流](#5-数据流)
6. [快照子系统](#6-快照子系统)
7. [配置参考](#7-配置参考)
8. [模块间依赖](#8-模块间依赖)
9. [与其他显示模块的对比](#9-与同类显示模块的对比)

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **开发板** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **显示控制器** | ST7796 |
| **总线接口** | 8 位 Intel 8080（i80）并行 |
| **分辨率** | 480 × 320 像素（横向） |
| **颜色格式** | RGB565，BGR 元素顺序 |
| **总线字节序** | 大端（传输前进行字节交换） |
| **源文件** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **共享硬件驱动** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### 设计理念

工厂应用不使用 LVGL。它改用一套极简、自包含的图形栈，零动态内存分配，RAM 占用极小：

- `gfx.c` 中有一个**静态行缓冲区**（`line_buf[SCREEN_WIDTH]`），每次写一行时都复用它。
- `st7796_i80_flush()` 内部有一个**静态暂存缓冲区**（`scratch[SCREEN_WIDTH]`），在交给 DMA 之前保存经过字节交换的行数据。
- 一个**二进制信号量**对连续发起的异步传输进行串行化，确保 DMA 事务进行期间两个缓冲区都不会被覆写。

---

## 2. 架构

### 2.1 模块在工厂应用中的位置

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["出厂应用程序"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - 菜单、OTA、更新逻辑)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ 本模块 ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c、encoder.c、touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py、flash_factory.py)"]
    end

    RECOVERY -->|"gfx_* 绘制调用"| DISPLAY
    RECOVERY -->|"读取事件"| INPUT
    FLASH -.->|"烧录脚本"| RECOVERY
```

### 2.2 内部组件栈

```mermaid
graph TD
    GFX["gfx.c\nSoftware graphics library\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nI80 bus driver wrapper\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80 (shared hardware component)\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["ESP-IDF esp_lcd i80 bus\nesp_lcd_panel_draw_bitmap()"]

    PANEL["ST7796 Panel (hardware)\n480 × 320 · BGR · 8-bit i80"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|DMA / 并行写入| PANEL
    PANEL -.->|传输完成中断服务程序| I80
```

---

## 3. 组件：ST7796 I80 驱动（`st7796_i80.c`）

### 3.1 职责

| 关注点 | 解决方案 |
|---|---|
| 总线初始化 | 使用 `hw_config.h` 中针对开发板的引脚与时序常量封装 `disp_st7796_i80_configure()` |
| 异步传输同步 | 二值信号量——初始化时给出，每次进入 flush 时获取，由 ISR 归还 |
| 字节序 | `gfx.c` 生成大端 RGB565；本驱动在交给 DMA 之前将其交换回本机字节序 |
| 面板句柄 | 在 `disp_st7796_i80_configure()` 之后获取一次，并缓存到 `s_panel` |

### 3.2 状态变量

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` 在 `st7796_i80_init()` 成功之后才有效。`s_flush_done_sem` 是一个二值信号量，其初始状态被设为*给定*状态，因此第一次刷新永远不会阻塞。

### 3.3 公共 API

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

执行一次性初始化：

1. 创建二值信号量并预先给出（pre-give）。
2. 用开发板的硬件常量填充 `disp_st7796_i80_config_t`：
   - **8 位数据总线** —— 引脚 `TFT_DATA_PIN_0 … TFT_DATA_PIN_7`；高 8 位的 `data_gpio_nums` 槽位用 `-1` 填充。
   - **控制引脚** —— `TFT_DC_PIN`、`TFT_WR_PIN`、`TFT_CS_PIN`、`TFT_RST_PIN`。
   - **时钟** —— `TFT_PCLK_FREQ_HZ`；`trans_queue_depth = 10`。
   - **面板** —— BGR 元素顺序，16 bpp，低电平复位，横向显示方向。
   - `max_transfer_bytes = SCREEN_WIDTH * 2`（每次一行）。
3. 调用 `disp_st7796_i80_configure()`，并把 `st7796_i80_flush_ready_cb` 作为完成 ISR 传入。
4. 通过 `disp_st7796_i80_get_panel_handle()` 获取面板句柄。

成功时返回 `ESP_OK`；信号量创建失败时返回 `ESP_ERR_NO_MEM`；面板句柄为空时返回 `ESP_FAIL`。

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

向面板传输一个矩形区域（实际上总是只有一行）：

1. **获取** `s_flush_done_sem`——阻塞直到上一次 DMA 完成。
2. 将 `data` 中最多 `SCREEN_WIDTH` 个像素进行**字节交换**后写入静态 `scratch[]` 缓冲区：
   `scratch[i] = (v >> 8) | (v << 8)`——将大端 RGB565 转换为本机字节序。
3. 以 `scratch` 为源调用 `esp_lcd_panel_draw_bitmap()`。

`len` 是**像素数量**，而不是字节数。为安全起见，会被限制在 `SCREEN_WIDTH` 以内。

### 3.4 ISR 回调

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

由 i80 总线驱动在 DMA 传输完成时触发。调用 `xSemaphoreGiveFromISR()`，并在有更高优先级任务被唤醒时发出 `portYIELD_FROM_ISR()`。放置在 IRAM 中（`IRAM_ATTR`），以满足 ESP-IDF 对 ISR 放置位置的要求。

### 3.5 信号量生命周期

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as 二进制信号量

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()  [已预先给出]

    Note over FLUSH,SEM: 第一次刷新 - 立即继续
    FLUSH->>SEM: xSemaphoreTake()  [可用 → 已获取]
    FLUSH->>FLUSH: 字节交换并存入 scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: 第二次刷新 - 等待 DMA
    FLUSH->>SEM: xSemaphoreTake()  [阻塞直到 ISR 触发]
    FLUSH->>FLUSH: 字节交换并存入 scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. 组件：GFX 图形库（`gfx.c`）

### 4.1 职责

`gfx.c` 是工厂应用程序其余部分唯一可见的绘制表面。它拥有共享的行缓冲区，执行所有裁剪，在颜色填充层面处理字节交换，并可选择将每次写入镜像到 SD 卡上的快照文件。

### 4.2 内部状态

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

存储在 `line_buf` 以及每次调用的 `char_buf` 中的所有颜色值，在传递给 `gfx_flush()` 之前都已预先交换为大端字节序。

### 4.3 内部刷新封装

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

这是像素到达硬件的**唯一路径**：

- 始终调用 `st7796_i80_flush()`。
- 当定义了 `ENABLE_SNAPSHOT` 时，还会调用 `snap_write()`。

### 4.4 公共 API

所有颜色参数都是**原生 RGB565** 值（调用方不做字节交换）。该库在内部处理字节序。

#### `gfx_init()`

```c
void gfx_init(void);
```

目前为空操作。快照状态按需管理。提供此方法是为了与其他同类开发板的实现保持 API 对称性。

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

用 `color` 填充整个显示屏。先将颜色做一次字节交换，用该值填充 `line_buf`，然后将同一行发送 `SCREEN_HEIGHT` 次。

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

使用内置的 8 × 16 位图字体（`font8x16`）渲染单个字符：

1. 将 `c` 限制在可打印范围 `[0x20, 0x7E]` 内；否则替换为 `'?'`。
2. 通过 `font8x16_get_glyph(c)` 查找字形。
3. 使用预先交换好的 `fg_swap`/`bg_swap` 值，将每一位展开为 `FONT_WIDTH × FONT_HEIGHT` 的局部像素缓冲区。
4. 将 `x1`/`y1` 裁剪到屏幕边界内，并在一次调用中刷新整个字形。

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

为每个字符调用 `gfx_draw_char()`，并将 `x` 递增 `FONT_WIDTH`。当 `x + FONT_WIDTH > SCREEN_WIDTH` 时停止。

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

绘制水平线。裁剪到屏幕边界，用交换后的颜色填充 `line_buf[0..w-1]`，并作为单个行跨度刷新。

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

绘制垂直线。每个像素都是一次独立的单像素 `gfx_flush()` 调用（每次迭代一行）。

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

使用四次线条调用绘制空心矩形：

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

填充实心矩形。裁剪后，填充 `line_buf[0..w-1]` 一次，并刷新 `h` 次（每行一次调用）。

### 4.5 绘制调用流程

```mermaid
flowchart TD
    CALLER["Recovery / main.c\n(draw_header, draw_menu, draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["Primitive functions\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["Byte-swap color\nswapped = (color >> 8) | (color << 8)"]
        FILL["填充 line_buf 或 char_buf"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["将像素字节交换后写入 scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["flush_ready_cb() ISR\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n(only if ENABLE_SNAPSHOT)"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"传输完成"| ISR
```

---

## 5. 数据流

### 5.1 像素颜色在各层间的传递

每一层都会增加或移除一次字节交换。最终效果是 ST7796 始终接收到本机字节序的 RGB565 数据，元素顺序为 BGR。

```mermaid
flowchart LR
    A["调用方\nRGB565 原生字节序\n例如 0xF800 = 红色"]
    B["gfx.c\n字节交换 → 大端序\n0x00F8"]
    C["line_buf / char_buf\n大端序 RGB565\n位于 SRAM 中"]
    D["st7796_i80_flush()\n字节交换 → 原生字节序\n0xF800 位于 scratch[] 中"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → 8 位 i80 总线\n原生字节序"]
    F["ST7796 面板\nBGR 元素顺序\n显示正确"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"作为 data[] 传入"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **为什么要做两次交换？** `gfx.c` 遵循本项目中所有其他开发板 `gfx.c` 共用的大端约定（最初是为 SPI 屏幕编写的）。i80 驱动会在交给 DMA 之前把交换反转回来。这样既让图形层在所有开发板上保持一致，又能在传输层做适配。

### 5.2 静态缓冲区内存布局

```
SRAM: line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 bytes  (static in gfx.c)
SRAM: scratch[SCREEN_WIDTH]        480 × uint16_t = 960 bytes  (static local in st7796_i80_flush)

Total static RAM for render buffers: 1 920 bytes
No dynamic allocation anywhere in the render path.
```

---

## 6. 快照子系统

以 `-DENABLE_SNAPSHOT` 编译时，每一个刷新到屏幕的像素也会同时写入一个原始二进制文件。这在出厂测试中用于在没有实体相机的情况下捕获屏幕状态。

### 6.1 文件格式

```
Offset       Size      Type          Description
──────       ────      ──────────    ──────────────────────────────────────────
0            4 bytes   uint32_t LE   Width in pixels  (= SCREEN_WIDTH)
4            4 bytes   uint32_t LE   Height in pixels (= SCREEN_HEIGHT)
8            W×H×2     uint16_t[]    Raw RGB565, native endian, row-major,
                                     top-left origin
```

文件总大小：`8 + 480 × 320 × 2 = 307 208 bytes`（约 300 KB）。

### 6.2 公共快照 API

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` 会用零值预填充整个像素区域，因此任何未绘制的区域都会显示为黑色，而不是未初始化的数据。

### 6.3 内部 `snap_write()`

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

当捕获处于活动状态时，`gfx_flush()` 会为每一行调用它。它会按行定位到正确的文件偏移量，并在写入前将传入的大端像素字节序转换回本机字节序：

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 快照捕获流程

```mermaid
sequenceDiagram
    participant MAIN as main.c（恢复模块）
    participant GFX  as gfx.c
    participant FILE as 快照文件（SD 卡）
    participant HW   as ST7796 显示屏

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen()，写入 8 字节文件头
    GFX->>FILE: 零填充 307 200 字节
    Note over GFX: s_snap_file != NULL

    loop 全屏重绘
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(row pixels)
        GFX->>FILE: snap_write(row pixels, un-swapped to native)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. 配置参考

所有硬件引脚常量和显示几何参数都在 `hw_config.h` 中定义（与具体开发板相关，不属于本模块）。本模块使用的符号如下：

| 符号 | 使用位置 | 含义 |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`、`st7796_i80.c` | 水平分辨率（480） |
| `SCREEN_HEIGHT` | `gfx.c` | 垂直分辨率（320） |
| `TFT_DC_PIN` | `st7796_i80_init()` | 数据/命令选择 GPIO |
| `TFT_WR_PIN` | `st7796_i80_init()` | 写选通 GPIO |
| `TFT_CS_PIN` | `st7796_i80_init()` | 片选 GPIO |
| `TFT_RST_PIN` | `st7796_i80_init()` | 复位 GPIO |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | 8 位并行数据总线 GPIO |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | i80 像素时钟频率 |
| `FONT_WIDTH` | `gfx.c` | 字形宽度（像素）（8） |
| `FONT_HEIGHT` | `gfx.c` | 字形高度（像素）（16） |
| `FONT_BYTES_PER_ROW` | `gfx.c` | 每字形行的字节数（8 宽字体为 1） |
| `ENABLE_SNAPSHOT` | `gfx.c`（可选） | 编译期标志，用于启用 SD 快照捕获 |

---

## 8. 模块间依赖

### 8.1 依赖关系图

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80（共享硬件组件）"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["字体资源"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["板级配置"]
        HWCFG["hw_config.h\n引脚分配、分辨率"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["工厂日志"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"调用 gfx_* API"| GFX
    GFX -->|"调用 st7796_i80_flush()"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"ESP-IDF esp_lcd i80 总线"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 运行时接口概览

| 调用方 | 函数 | 用途 |
|---|---|---|
| `main.c`（恢复模块） | `gfx_init()` | 启动时的一次性初始化 |
| `main.c` | `gfx_clear()` | 状态之间清屏 |
| `main.c` | `gfx_fill_rect()` | 背景区域、进度条 |
| `main.c` | `gfx_draw_string()` | 标签、状态文本 |
| `main.c` | `gfx_rect()` | 菜单项边框 |
| `main.c` | `gfx_hline()` / `gfx_vline()` | 分隔线、指示器 |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | 出厂快照捕获 |
| `gfx.c` | `st7796_i80_init()` | 在开发板初始化期间调用一次 |
| `gfx.c` | `st7796_i80_flush()` | 逐行像素传输 |

---

## 9. 与同类显示模块的对比

本项目中所有开发板的出厂应用显示层都遵循相同的两文件模式（`gfx.c` + 面板驱动封装）。本开发板的实现以其 **8 位 i80 并行总线** 和 **异步信号量设计** 为特点，在模式上与 HMI43v3 开发板（16 位 i80 RM68120 面板）相同。

| 模块 | 控制器 | 总线 | 驱动中的字节交换 | 异步信号量 | 说明 |
|---|---|---|---|---|---|
| **本模块**（zx3d50ce02s） | ST7796 | 8 位 i80 | ✅ | ✅ 二值信号量 | 8 个数据引脚 + 8 个填充 `-1`；使用 CS 引脚；BGR 顺序 |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | 16 位 i80 | ✅ | ✅（相同的 ISR 模式） | 16 位总线；无 CS 引脚；RGB 顺序 |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | 不适用 | 不适用 | SPI 传输为同步方式 |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | 不适用 | 不适用 | 相同控制器，SPI 路径 |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | RGB 并行 | 不适用 | ✅ vsync 事件 | RGB 面板使用 vsync 回调，而非传输完成 ISR |
| `esp32s3_4827s043c` | ILI9485 | RGB 并行 | 不适用 | ✅ vsync 事件 | 与 ST7262 开发板相同的 vsync 模式 |

### 总线类型对比

```mermaid
flowchart LR
    subgraph SPI["SPI boards\n(synchronous)"]
        direction TB
        S1["gfx.c"] -->|"blocking SPI write\n(returns when done)"| S2["LCD"]
    end
    subgraph I80["i80 boards - this module\n(async DMA)"]
        direction TB
        I1["gfx.c"] -->|"排队的 DMA 写入"| I2["i80 ISR\n(semaphore give)"] -->|"下一次刷新被解除阻塞"| I3["LCD"]
    end
    subgraph RGB["RGB-parallel boards\n(async vsync)"]
        direction TB
        R1["gfx.c"] -->|"写入帧缓冲"| R2["vsync DMA\n(event callback)"] --> R3["LCD"]
    end
```

关于支撑此模块的共享硬件驱动，请参阅 [`display_drivers_i80`](display_drivers_i80.md) 模块文档。

---

*本模块属于 `esp32s3_zx3d50ce02s_usrc_4832_factory_app` 分组。相关子系统请参阅：*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — 按键、编码器和触摸输入*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — OTA 恢复逻辑与菜单系统*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — 工厂烧录脚本*
- *[`display_drivers_i80`](display_drivers_i80.md) — 共享的 ST7796 i80 与 RM68120 硬件驱动*
