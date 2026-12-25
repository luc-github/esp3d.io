---
title: "factory_snapshot"
---

# factory_snapshot

## 简介

`factory_snapshot` 模块提供了一个**开发者调试工具**，内置于工厂恢复应用之中。当编译期标志 `ENABLE_SNAPSHOT` 被设置时，在恢复会话期间的任意时刻按下 **BOOT 按钮（GPIO0）**，都会捕获当前屏幕的全分辨率截图，并将其保存为 SD 卡上的原始 RGB565 文件。

该机制对工厂应用的其余部分是透明的：它挂接到现有的 GFX 层，而不是直接读取帧缓冲区。当触发一次捕获时，模块会执行一次**完整的屏幕重绘** —— 所有 `gfx_*` 绘图调用在同时绘制屏幕的同时，把像素写入已打开的快照文件。这样就能保证得到像素精确、无缺口的图像，而无需第二块帧缓冲区或 DMA 回读能力。

该模块仅作为工厂 / 开发工具存在。它不存在于主固件中，并且只要不定义 `ENABLE_SNAPSHOT`，它就不会被编译进量产的工厂固件二进制文件中。

---

## 架构概述

```mermaid
graph TD
    subgraph factory_app["工厂应用（main.c - 按开发板）"]
        A[app_main] --> B[主循环]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|烧写期间| SC2[snapshot_check\n在每次 % 之后调用]
    end

    subgraph snapshot_module["factory_snapshot 模块"]
        SC --> SC_POLL{GPIO0 为低电平？}
        SC_POLL -->|否| SC_RET[立即返回]
        SC_POLL -->|是 - 去抖动 50 毫秒| ST[snapshot_take]
        ST --> SN[snap_find_next_number\n仅首次调用]
        SN -->|探测 snap000..999.raw| SD1[(SD 卡)]
        ST --> GB[gfx_snapshot_begin\n打开文件 + 写入文件头]
        GB --> RD{s_snap_in_flash?}
        RD -->|否| DM[draw_menu]
        RD -->|是| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\n关闭文件]
        GE --> INC[s_snapshot_count++]
        ST -->|等待释放| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nseek + 写入 RGB565\n逐段进行]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

该模块完全位于工厂应用（factory app）的主任务中（没有独立的 FreeRTOS 任务）。`snapshot_check` 是主循环中的一个**非阻塞轮询**：如果 GPIO0 未被置为有效，它只需几条指令就会返回。只有真正按下按钮时，才会经由完整的捕获路径串行执行。

---

## 模块在工厂应用树中的位置

`factory_snapshot` 模块是 `factory_core`（ESP32 开发板）和 `factory_app_core`（ESP32-S3 开发板）的叶子子模块。这两组都是顶层 [工厂应用与引导程序](factory_app_entry.md) 模块的子模块。

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - 本模块"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - 本模块"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[出厂SD卡]
    FA --> FL[出厂日志]
```

> 该模块在两棵树中逻辑上完全相同；唯一的区别是哪一个开发板的 `main.c` 包含实现。

---

## 核心组件

这三个函数都以 `static` 定义在特定开发板的 `main.c` 中，并且**只有在定义了 `ENABLE_SNAPSHOT` 时才会被编译**。

### 静态状态变量

| 变量 | 类型 | 初始值 | 用途 |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | 运行中的文件计数器；`0` 会通过 `snap_find_next_number` 触发延迟初始化 |
| `s_snap_in_flash` | `bool` | `false` | 在固件写入进行时由刷写操作设置为 `true` |
| `s_flash_last_percent` | `int` | `0` | 传给 `draw_progress()` 的上一个进度百分比 |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

扫描 SD 卡上的 `snap000.raw` 到 `snap999.raw`，返回第一个文件**不**存在的编号。它在一个会话中只被调用**一次**，即首次调用 `snapshot_take()` 时（`s_snapshot_count == 0`），这样同一恢复会话中的多次快照就会连续编号，而无需每次按下时都重新扫描卡。

| 行为 | 详情 |
|---|---|
| 最大文件数 | 999（`snap000.raw` … `snap998.raw`；到 999 时停止） |
| SD 状态 | SD 必须已由调用方挂载 |
| 开销 | 逐个槽位顺序执行 `fopen/fclose`，直到发现空缺 |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

编排单次全屏捕获。流程如下：

1. 挂载 SD 卡（`sdcard_mount`）。失败时静默中止。
2. 首次调用时，通过 `snap_find_next_number()` 确定起始文件编号。
3. 构造路径 `"/sdcard/snap%03d.raw"` 并调用 `gfx_snapshot_begin(path)`。
   - GFX 层打开该文件，写入 8 字节文件头（`width` + `height`，以小端 `uint32_t` 存储），并将文件其余部分预填充为零。
4. **上下文感知重绘**，使用 `s_snap_in_flash` 标志：
   - `false` → 调用 `draw_menu()`（并重新应用任何处于活动状态的状态消息）。
   - `true`  → 调用 `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)`。

   在重绘过程中，每个 `gfx_*` 图元还会在 GFX 层内部调用 `snap_write()`，它按字节定位到正确的像素偏移并写入 RGB565 数据。
5. 调用 `gfx_snapshot_end()` 关闭文件。
6. 递增 `s_snapshot_count`。

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

轻量级、非阻塞的 GPIO 轮询。调用位置：
- **主循环**，每次迭代调用一次。
- 在 `action_sd_update()` 和 `action_sd_update_res()` 内部，每次 1 % 进度更新之后调用。

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0?}
    B -- 否 --> Z[return]
    B -- 是 --> C[vTaskDelay 50 ms\n消抖]
    C --> D{仍为低电平？}
    D -- 否 --> Z
    D -- 是 --> E[snapshot_take]
    E --> F{等待：gpio_level != 0}
    F -- 轮询 20 ms --> F
    F --> G[vTaskDelay 50 ms\ndebounce release]
    G --> Z
```

在最初 50 ms 延时之后的二次确认可以防止电气噪声造成的误捕获。释放等待则确保单次物理按下不会触发多次捕获。

---

## GFX 集成 — 双写渲染

快照系统**不会**回读帧缓冲区。相反，它利用工厂 GFX 层的逐 span 写入路径（`snap_write`），在每个像素被发送到显示屏时将其截获。完整的 GFX 层文档请参见 [factory_graphics](factory_graphics.md)。

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as LCD 驱动
    participant SD as SD 卡

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen、写入 8B 文件头、主体填零
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() 或 draw_flashing_screen + draw_progress

    loop 每次 gfx_hline / gfx_fill_rect / gfx_draw_string 调用
        GFX->>LCD: SPI / RGB 向显示屏写入像素
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek 到像素偏移位置，fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### `snap_write()` 详情

`snap_write` 接收一个矩形区域 `(x0, y0, x1, y1)` 以及一个指向字节交换后 RGB565 数据的指针（与发送给 SPI 控制器的缓冲区相同）。它会：

1. 遍历该区域中的每一行。
2. 定位到 `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` —— 一次随机访问写入。
3. 在写入之前对每个像素进行字节序还原（`native = (sw >> 8) | (sw << 8)`），从而在文件中生成**小端序原生 RGB565** 数据。

这种随机访问定位的方式意味着，部分绘制或乱序绘制（例如在背景之后叠加绘制的文字）也能在文件中生成正确的合成图像，与捕获瞬间屏幕上所显示的内容完全一致。

---

## 原始文件格式

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

文件总大小 = `8 + width × height × 2` 字节。

文件在 SD 根目录（`/sdcard/`）中命名为 `snap000.raw`、`snap001.raw`、……`snap999.raw`。

### 示例 — 320 × 240 屏幕

| 字段 | 字节数 | 值（十六进制） |
|---|---|---|
| width  | 4 | `40 01 00 00`（320 LE） |
| height | 4 | `F0 00 00 00`（240 LE） |
| pixel[0,0] | 2 | RGB565，例如 `00 F8` = 纯红色 |
| … | … | … |
| pixel[319,239] | 2 | 最后一个像素 |
| **总计** | **153 608 B** | `8 + 320×240×2` |

---

## 将快照转换为 PNG

每个开发板的 `Factory/tools/raw2png/snap2png.py` 可将一个或多个 `.raw` 文件转换为 PNG：

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

该脚本读取 8 字节头部，逐像素将 RGB565 解码为 RGB888，并通过 Pillow 保存结果：

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## 构建时配置

整个模块——包括 GPIO 配置——都包裹在 `#ifdef ENABLE_SNAPSHOT` 中。当该标志**未**设置时，工厂固件二进制文件保持不变：不配置任何 GPIO，不进行 SD 访问，主循环运行时也不执行快照轮询。

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**GPIO0 配置**（仅在 `ENABLE_SNAPSHOT` 生效时应用，位于 `app_main` 内部）：

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 是标准的 ESP32 / ESP32-S3 BOOT 按键，在所有受支持的开发板上都可用。该按键为低电平有效：按下 = 电平 0。

---

## 数据流 — 完整快照会话

```mermaid
sequenceDiagram
    participant User as 开发者
    participant GPIO as GPIO0
    participant ML as main-loop
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as gfx 图层
    participant SD as SD 卡

    loop 每次 main-loop 迭代
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 未按下
        SC-->>ML: 返回
    end

    User->>GPIO: 按下 BOOT 按钮

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level 返回 0
    SC->>SC: vTaskDelay 50 ms 消抖
    SC->>GPIO: gpio_get_level 仍为 0，已确认
    SC->>ST: snapshot_take()

    alt 本次会话的首次捕获
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: 探测 snap000.raw 到 snapN.raw
        SD-->>SN: 首个缺口位于索引 N
        SN-->>ST: N e.g. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: 打开文件，写入 8 字节头部，将主体填充为零

    ST->>GFX: draw_menu() 或 draw_flashing_screen + draw_progress
    Note over GFX,SD: 每个图元都调用 snap_write 写入 SD

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ 现在为 4

    SC->>GPIO: 每 20 ms 轮询直到释放
    SC->>SC: vTaskDelay 50 ms 释放去抖
    SC-->>ML: 返回
```

---

## 与刷写操作的交互

在 `action_sd_update()` 和 `action_sd_update_res()` 执行期间，每更新 1 % 进度就会调用一次 `snapshot_check()`。为确保快照捕获到正确的屏幕状态（进度条而不是菜单），有两个静态标志来协调渲染上下文：

```mermaid
stateDiagram-v2
    [*] --> MenuContext : 启动 / 显示菜单
    MenuContext --> FlashContext : action_sd_update 开始\ns_snap_in_flash = true
    FlashContext --> MenuContext : 刷写完成 / 失败\ns_snap_in_flash = false
    MenuContext --> Capturing : 按下 GPIO0
    FlashContext --> Capturing : 按下 GPIO0
    Capturing --> MenuContext : 捕获完成（原来是菜单）
    Capturing --> FlashContext : 捕获完成（原来是刷写中）

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` 会在刷写操作期间每次调用 `draw_progress()` 时更新，因此在刷写过程中捕获的快照会显示该时刻正确的进度百分比。

---

## 开发板支持矩阵

| 开发板 | 支持快照 | 显示驱动 | 物理 BOOT 按钮 |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗（无 ENABLE_SNAPSHOT） | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> 所有支持快照的开发板都将 GPIO0 引出为 ESP 标准 BOOT 按钮，并带有板载上拉电阻。

---

## BSP 快照状态（`esp3d_snapshot.h`）

`pibot_pendant_v1_0` BSP 还在
`boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` 中定义了 `snapshot_state_t`。该结构体属于**主固件**（而非工厂应用），由该开发板上的 LVGL 显示管线使用：

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

该结构体**未被**工厂快照模块使用。工厂模块采用 `gfx.c` 中更简单的单线程方式（`s_snap_file`）。

---

## 依赖项

| 依赖项 | 作用 |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`、`gfx_snapshot_end`、`snap_write` —— 双写入 GFX 层 |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` —— 用于创建文件的 SD 访问 |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`、`draw_progress` —— 在刷写截图期间重新绘制 |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` —— 在菜单截图期间重新绘制 |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` —— 诊断输出 |
| ESP-IDF `driver/gpio` | `gpio_config`、`gpio_get_level` —— BOOT 按钮输入 |
| ESP-IDF `freertos/task` | `vTaskDelay` —— 消抖时序 |

---

## 关键约束

- **仅限单任务。** `snapshot_check` 始终由工厂应用的主任务调用。没有 ISR，没有 DMA 回调，也不需要 FreeRTOS 同步。
- **SD 卡共享。** SD 卡同时被固件刷写操作和快照模块使用。两者各自独立调用 `sdcard_mount()`；工厂应用在各操作之间从不保持 SD 卡处于打开状态。
- **无 LVGL 依赖。** 工厂应用不使用 LVGL。GFX 层是一个专门构建的、不使用帧缓冲区的绘图库，它通过开发板的 SPI / i80 / RGB 驱动直接写入 LCD。
- **栈使用。** `snapshot_take` 在栈上使用一个 40 字节的路径缓冲区，不进行动态分配。`snap_find_next_number` 使用一个 40 字节的文件名缓冲区。两者都远在工厂应用 4 KB 任务栈的容量之内。
- **每张 SD 卡最多 1000 个快照**（`snap000.raw` … `snap999.raw`）。当 `snap_find_next_number` 达到 999 时，它会停止扫描并返回 999，这将在后续截图时覆盖 `snap999.raw`。


## 设计文档（代码仓库）

- [Snapshot system](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
