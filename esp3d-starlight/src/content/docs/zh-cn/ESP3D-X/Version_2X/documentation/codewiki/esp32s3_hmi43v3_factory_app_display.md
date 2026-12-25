---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

**ESP32-S3 HMI43V3** 开发板出厂测试应用的显示子系统。它提供了一个轻量级、无需帧缓冲区的图形 API（`gfx.c`），以及针对该开发板、封装共享 RM68120 i80 并口 LCD 驱动的薄封装层（`rm68120.c`）。

本模块是构成 [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) 的五个子系统之一：

| 同级模块 | 职责 |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | 菜单逻辑、OTA 操作，以及所有 `gfx_*` 函数的调用方 |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | 按键、编码器、触摸、蜂鸣器 |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | SD 卡挂载/卸载（快照文件存放于此） |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | 主机端工具，包括用于快照转换的 `snap2png.py` |

---

## 架构

### 模块在出厂应用中的位置

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\n图形抽象层"]
        RM["rm68120.c\n驱动封装层"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\n共享 RM68120 组件"]:::external
    PANEL["RM68120 液晶面板\n（480×272 - i80 16 位）"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["SD 卡\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### 内部组件架构

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - 公共图形 API"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitives\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Text Rendering\ngfx_draw_char\ngfx_draw_string\nfont12x24 bitmap"]
        SNAP["Snapshot Subsystem\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy to RM68120 + snapshot file"]
    end

    subgraph RM_LAYER["rm68120.c - 显示驱动封装"]
        direction TB
        RM_INIT["rm68120_init()\nConfigures i80 bus, semaphore"]
        RM_FLUSH["rm68120_flush()\nByte-swap + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - gives semaphore"]
        SEM["Binary Semaphore\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## 硬件接口 — i80（Intel 8080）并行总线

HMI43V3 开发板通过 **Intel 8080（i80）16 位并行总线**驱动其 LCD，这在架构上不同于其他开发板使用的 SPI 显示屏（例如 pibot 手持控制器上的 ILI9341），也不同于 8048s/8048_touch 系列使用的 RGB 并行面板。

| 属性 | 值 |
|---|---|
| 控制器 | Raydium RM68120 |
| 总线类型 | Intel 8080（i80）— 16 位宽 |
| 传输模式 | 异步 / DMA 队列化 |
| 像素格式 | RGB565（16 bpp） |
| 方向 | 横向（`DISP_RM68120_ORIENTATION_LANDSCAPE`） |
| 分辨率 | `SCREEN_WIDTH` × `SCREEN_HEIGHT`（来自 `hw_config.h`） |
| 时钟 | `TFT_PCLK_FREQ_HZ`（来自 `hw_config.h`） |
| CS 引脚 | `TFT_CS_PIN` |
| DC 引脚 | `TFT_DC_PIN` |
| WR 引脚 | `TFT_WR_PIN` |
| RST 引脚 | `TFT_RST_PIN` |
| 数据引脚 | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15`（16 条线） |

### 为什么异步传输需要信号量

与 SPI（会阻塞直到传输完成）不同，i80 DMA 传输是**即发即忘**的——CPU 立即返回，完成中断稍后才触发。如果在第一次传输完成之前就发出第二次刷新，DMA 可能仍在读取暂存缓冲区时它就被覆盖了。

驱动通过**二值信号量**（`s_flush_done_sem`）解决了这个问题：

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd（DMA）
    participant ISR as i80 ISR

    Note over RM: 初始化：信号量已预先给予（可用）

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N)
    RM->>RM: xSemaphoreTake() - 首次调用立即通过
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: 返回（DMA 已入队）

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N+1)
    RM->>RM: xSemaphoreTake() - 阻塞直到 DMA 完成

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: 解除阻塞，写入暂存缓冲区
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### 字节序约定

所有开发板共用相同的 `gfx.c` 结构，按约定 `gfx.c` 始终以**大端 RGB565**（网络/SPI 顺序）写入。RM68120 的 i80 总线期望**本机（小端）RGB565**。`rm68120_flush()` 在调用 `esp_lcd_panel_draw_bitmap()` 之前，会先在本地临时缓冲区中完成逐像素的字节交换：

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

这使得 `gfx.c` 在不同开发板系列之间保持可移植性，同时将硬件相关的修正隔离在驱动封装层中。

---

## 组件参考

### `gfx.c` — 图形抽象层

`gfx.c` 持有静态行缓冲区（`line_buf[SCREEN_WIDTH]`），并提供全部公共绘图接口。它不进行任何堆内存分配；所有渲染都逐行完成。

#### 公共 API

| 函数 | 签名 | 描述 |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | 空操作占位函数。快照按需生成；显示初始化由 `rm68120_init()` 完成。 |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | 用 `color` 填充整个屏幕。通过 `line_buf` 逐行发送。 |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | 使用内置的 12×24 像素 `font12x24` 位图渲染单个字符。`0x20–0x7E` 之外的字符会被替换为 `'?'`。 |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | 从左到右渲染以空字符结尾的字符串。到达屏幕右边缘时停止。 |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | 水平线。裁剪到屏幕边界内。 |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | 垂直线。裁剪到屏幕边界内。每次 flush 调用发送一个像素。 |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | 空心矩形（四条线）。 |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | 实心填充矩形。裁剪到屏幕边界内。通过 `line_buf` 逐行发送。 |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | 打开一个原始文件并写入 8 字节头。如果已有捕获正在进行，或文件无法创建，则返回 `false`。仅在定义了 `ENABLE_SNAPSHOT` 时才编译。 |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | 关闭快照文件。如果没有正在进行的捕获，则返回 `false`。 |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | 在快照文件处于打开状态期间返回 `true`。 |

#### 内部函数

| 函数 | 描述 |
|---|---|
| `static gfx_flush()` | 轻量代理：调用 `rm68120_flush()`，然后在定义了 `ENABLE_SNAPSHOT` 且有捕获正在进行时调用 `snap_write()`。 |
| `static snap_write()` | 定位到快照文件中该边界矩形对应的正确偏移并写入像素。为文件执行反向字节交换（大端 → 本机字节序）。 |

#### 颜色编码流程

所有公共 API 函数都以**本机 RGB565**（主机字节序）接受颜色。`gfx.c` 在写入 `line_buf` 或字符位图缓冲区之前、紧接在调用 `gfx_flush()` 之前执行大端字节交换。

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

---

### `rm68120.c` — 显示驱动封装

对共享组件 `hardware/drivers_video_i80/disp_rm68120` 的一层轻量封装（参见 [display_i80_drivers](display_i80_drivers.md)）。它不会重新实现面板协议，只提供初始化粘合代码、信号量以及暂存缓冲区的字节交换。

#### 函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | 创建刷新信号量（预先处于已给出状态），使用 `disp_rm68120_configure()` 配置 i80 总线，并保存面板句柄。 |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | 获取信号量（若上一次 DMA 仍在进行中则阻塞），将字节交换到静态 `scratch[SCREEN_WIDTH]` 缓冲区中，然后调用 `esp_lcd_panel_draw_bitmap()`。`len` 是**像素数量**，而不是字节数。 |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | 由 i80 总线驱动在传输完成时调用的 ISR 上下文回调。给出信号量，并在有更高优先级任务被解除阻塞时让出 CPU。 |

#### 初始化配置

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

回调 `rm68120_flush_ready_cb` 作为 `user_ctx` 传递给 `disp_rm68120_configure()`，后者通过共享驱动的 `disp_rm68120_notify_flush_ready()` 将其注册到 i80 面板 IO 的 `on_color_trans_done` 事件上。

---

## 快照系统

快照功能会在工厂测试期间将整屏原始图像捕获到 SD 卡。它需要在编译时通过 `ENABLE_SNAPSHOT` **显式启用**。

### 捕获流程

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 被按下\nsnapshot_check() 检测到边沿"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\n查找第一个未使用的 snapXXX.raw"]
    BEGIN["gfx_snapshot_begin(filepath)\n打开文件，写入 8 字节头部\n预填充黑色（512 字节块）"]
    REDRAW["全屏重绘\ndraw_menu() 或 draw_flashing_screen()\n所有 gfx_* 调用现在都双写"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[主机] snap2png.py snapXXX.raw\n转换为 PNG 以便进行可视化验证"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### 原始文件格式

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

文件总大小：`8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` 字节。

### snap_write() 像素映射

对于捕获期间拦截到的每一次 flush 调用，`snap_write()` 都会为边界矩形的每一行计算其在文件中的目标偏移量：

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

由于 `gfx.c` 在绘制缓冲区中以大端序存储像素，`snap_write()` 会在 `fwrite()` 之前将其交换回本机字节序：

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### BSP 与工厂应用快照对比

主固件的 BSP（`board_init.c`）在 `lvgl_flush_cb()` 内部实现了自己的快照机制。这两套系统彼此独立：

| 属性 | 工厂应用快照 | BSP / LVGL 快照 |
|---|---|---|
| 位置 | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| 挂钩点 | 静态 `gfx_flush()` 代理 | `lvgl_flush_cb()` 中 `draw_bitmap` 之前 |
| 触发方式 | `GPIO_NUM_0` 按下 | UI 层 / `esp3d_snapshot_*` API |
| 同步 | 无需同步（单任务） | 互斥锁（`g_snapshot.mutex`） |
| 文件格式 | `width(4) + height(4) + raw RGB565` | 原始像素流（无文件头） |

---

## 数据流程图

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["byte-swap\nnative to big-endian"]
        FLUSH_PROXY["gfx_flush()\nProxy function"]
        SNAP_WRITE["snap_write()\n(if capturing)"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n(block if DMA busy)"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["byte-swap\nbig-endian to native"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["SD Card\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "if ENABLE_SNAPSHOT\nand capturing" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "DMA 完成中断" --> SEM_GIVE
```

---

## 依赖项

### 编译期依赖

| 依赖项 | 路径 | 用途 |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | 公共 GFX API 头文件 |
| `rm68120.h` | `Factory/main/rm68120.h` | RM68120 封装 API 头文件 |
| `font12x24.h` | `Factory/main/font12x24.h` | 内置 12×24 像素位图字体 |
| `hw_config.h` | `Factory/main/hw_config.h` | 引脚定义、`SCREEN_WIDTH`、`SCREEN_HEIGHT`、`TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | 共享 i80 驱动组件（参见 [display_i80_drivers](display_i80_drivers.md)） |
| `factory_log.h` | `Factory/main/factory_log.h` | `FACTORY_LOGD` 宏（屏蔽 SD 协议栈噪声） |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`、`xSemaphoreTake`、`xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`、`esp_lcd_panel_draw_bitmap` |

### 运行时依赖关系图

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n（共用硬件组件）"]
    FREERTOS["FreeRTOS\n二进制信号量"]
    ESP_LCD["esp_lcd\n面板绘制位图"]
    SD_CARD["SD 卡\n（可选，仅用于快照）"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## 与 BSP 的关系

BSP（[esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)）与出厂应用显示共用同一个底层 `disp_rm68120` 硬件组件。它们**绝不会同时处于活动状态**——出厂应用独立于主固件运行。它们的 `i80_flush_ready_cb` / `rm68120_flush_ready_cb` 模式遵循相同的信号量使用规范，其底层原因也相同（异步 DMA 顺序）。

```mermaid
graph TB
    subgraph FACTORY["Factory App（本模块）"]
        FA_GFX["gfx.c\n简单像素 API"]
        FA_RM["rm68120.c\n封装 + 信号量"]
    end

    subgraph BSP["Board BSP（主固件）"]
        BSP_LVGL["lvgl_flush_cb()\nLVGL 局部渲染"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\n共享组件"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"表示 LVGL 刷新完成"| BSP_LVGL

    PANEL["RM68120 LCD 面板"]
    SHARED --> PANEL
```

---

## 与其他开发板显示模块的对比

出厂应用显示子系统在每个受支持的开发板上都以平行结构存在。该开发板是该系列中两块使用 i80 并行总线的开发板之一：

| 开发板 | 模块 | 控制器 | 总线类型 | 驱动文件 |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 16 位** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (display) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (display) | ST7262 | RGB 并行 | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | RGB 并行 | — |

所有开发板共用相同的 `gfx.c` API 接口和相同的 `snap_write()` / 快照文件格式。只有显示驱动文件和总线接口不同。

---

## 关键设计决策

1. **无帧缓冲区**：渲染是即时且逐行进行的，通过 `line_buf[SCREEN_WIDTH]` 实现。这在 DRAM 受限的 ESP32-S3 上把内存占用降到最低，代价是不保留场景状态。

2. **gfx.c 中的大端约定**：由于 `gfx.c` 始终以大端方式写入，该文件可在 SPI 与 i80 开发板之间移植。每个驱动封装层负责按其总线进行相应的字节交换。

3. **初始化时预先给出信号量**：第一次 `rm68120_flush()` 调用保证不会阻塞地继续执行。后续调用则等待正在进行的 DMA，而不是再增加一帧的延迟。

4. **ISR 回调上的 `IRAM_ATTR`**：`rm68120_flush_ready_cb()` 由 i80 总线 ISR 调用，必须驻留在 IRAM 中，以避免在读取 flash 时因缓存未命中而停顿。

5. **`snap_write()` 使用 seek 而非追加**：快照文件在 `gfx_snapshot_begin()` 时预先填充为黑色，因此部分捕获（例如应用在绘制过程中崩溃）会生成一个带有黑色区域的有效文件，而不是被截断的文件。

---

## 相关文档

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — 上级出厂应用
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — 菜单逻辑以及所有 `gfx_*` 的调用方
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — 开发板支持包（LVGL + 同一个 RM68120 驱动）
- [display_i80_drivers](display_i80_drivers.md) — 共用的 RM68120 与 ST7796-i80 硬件组件
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — SD 卡（快照文件的目标位置）
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — 用于快照转换的主机工具 `snap2png.py`
- `docs/architecture/display_drivers.md` — 显示驱动架构概述（SPI 与 RGB 并行与 i80 对比）
- `docs/Factory/` — 出厂应用概述与刷写流程
