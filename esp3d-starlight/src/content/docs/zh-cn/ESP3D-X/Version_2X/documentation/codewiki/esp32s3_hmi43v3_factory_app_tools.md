---
title: "esp32s3_hmi43v3_factory_app_tools"
---

# esp32s3_hmi43v3_factory_app_tools

面向 **ESP32-S3 HMI 4.3" V3** 工厂应用的主机端 Python 开发工具。本模块提供四个脚本，覆盖完整的工厂工作流程：初始开发板配置、固件更新、显示屏字体生成以及截图调试。所有脚本都在开发者的 PC 上运行——没有一个会被编译进固件。

---

## 目录

1. [模块上下文](#1-模块上下文)
2. [工具概述](#2-工具概述)
3. [架构与组件关系](#3-架构与组件关系)
4. [工具参考](#4-工具参考)
   - [flash_all.py — 完整刷写编排](#41-flash_allpy--完整刷写编排)
   - [flash_factory.py — 工厂分区刷写](#42-flash_factorypy--工厂分区刷写)
   - [generate_font.py — 位图字体生成器](#43-generate_fontpy--位图字体生成器)
   - [snap2png.py — 快照转换器](#44-snap2pngpy--快照转换器)
5. [数据与流程](#5-数据与流程)
   - [刷写工作流程](#51-刷写工作流)
   - [字体生成流水线](#52-字体生成流水线)
   - [快照调试工作流程](#53-快照调试工作流)
6. [前提条件与安装](#6-前提条件与安装)
7. [用法示例](#7-用法示例)
8. [跨开发板模式](#8-跨开发板通用模式)

---

## 1. 模块上下文

本模块位于 `esp32s3_hmi43v3` 开发板层级的叶子层级，处于工厂应用子树之内：

```
Board_Support_Packages
└── esp32s3_hmi43v3
    ├── esp32s3_hmi43v3_bsp              ← LVGL BSP, RM68120 i80 display, GT911 touch
    ├── esp32s3_hmi43v3_build_scripts    ← build_one.py, variants, common
    └── esp32s3_hmi43v3_factory_app
        ├── esp32s3_hmi43v3_factory_app_main     ← app_main, menu, OTA restore
        ├── esp32s3_hmi43v3_factory_app_display  ← gfx.c, rm68120.c (raw renderer)
        ├── esp32s3_hmi43v3_factory_app_input    ← buttons, encoder, touch, buzzer
        ├── esp32s3_hmi43v3_factory_app_storage  ← sdcard mount/unmount
        └── esp32s3_hmi43v3_factory_app_tools    ← THIS MODULE (host-side tools)
```

**与同级模块的关键关系：**

| 同级模块 | 与本模块的关系 |
|---|---|
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | `snap2png.py` 转换 `gfx_snapshot_begin`、`gfx_snapshot_end` 和 `snap_write` 在开发板上生成的原始文件 |
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | `flash_all.py` 为 `app_main` 提供完整的固件栈；`snap_find_next_number` 为 `snap2png.py` 所消费的原始文件命名 |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | 快照写入由 `sdcard_mount/unmount` 管理的 SD 卡；刷写脚本引用与固件放在一起的分区 CSV 文件 |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | `generate_font.py` 生成 C 语言字体表，供基于该 BSP 构建的工厂固件中的 `gfx_draw_char/string` 使用 |

---

## 2. 工具概述

| 脚本 | 位置 | 用途 | 关键依赖 |
|---|---|---|---|
| `flash_all.py` | `Factory/tools/` | 完整的开发板初始化——恢复、全量或仅固件刷写 | `esptool`、`pyserial` |
| `flash_factory.py` | `Factory/tools/` | 单一用途的工厂分区刷写，自动检测偏移 | `esptool`、`pyserial` |
| `generate_font.py` | `Factory/tools/generate_font/` | 将 TTF 或系统字体渲染为供工厂应用使用的 C 位图数组 | `Pillow` |
| `snap2png.py` | `Factory/tools/raw2png/` | 将在开发板上捕获的 RGB565 原始快照文件转换为 PNG | `Pillow` |

所有脚本都是独立的可执行文件（`#!/usr/bin/env python3`），并支持 `--help`。

---

## 3. 架构与组件关系

### 3.1 模块依赖图

```mermaid
graph TD
    subgraph HOST["开发者主机 PC"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]

        FA -->|调用| ET[esptool]
        FA -->|端口扫描| PS[pyserial]
        FF -->|调用| ET
        FF -->|端口扫描| PS
        GF -->|图像渲染| PIL[Pillow / PIL]
        S2P -->|图像输出| PIL

        FA -->|解析| CSV[partitions*.csv]
        FF -->|解析| CSV
    end

    subgraph BOARD["ESP32-S3 HMI 4.3 V3"]
        BL[bootloader.bin]
        PT[partitions.bin]
        FCT[factory.bin]
        FW[firmware.bin]
        SNAP[SD 卡：snapXXX.raw]
    end

    subgraph FW_SRC["出厂固件源代码"]
        GFX[gfx.c - gfx_draw_char / gfx_draw_string]
        SNAP_SRC[gfx.c - gfx_snapshot_begin / snap_write]
    end

    FA -->|write_flash| BL
    FA -->|write_flash| PT
    FA -->|write_flash| FCT
    FA -->|write_flash| FW
    FF -->|write_flash| FCT

    GF -->|生成| FONT_C[fontWxH.c / fontWxH.h]
    FONT_C -->|编译进| FCT
    FONT_C -.->|由……使用| GFX

    SNAP_SRC -.->|将原始像素写入 SD| SNAP
    SNAP -->|主机读取| S2P
    S2P -->|生成| PNG[screenshot.png]
```

### 3.2 Flash 地址映射

factory 分区偏移量在脚本中**并非硬编码**——它是通过解析 `partitions*.csv` 得出的。常量 `0x7A0000` 仅作为最后的回退方案使用。

```
ESP32-S3 Flash (8 MB layout)
────────────────────────────────────────────────────
0x0000_0000   Reserved
0x0000_1000   Bootloader          ← bootloader.bin
0x0000_C000   Partition Table     ← partitions.bin
0x0001_0000   OTA Data (otadata)
0x0002_0000   OTA app0 slot       ← firmware.bin
0x0066_0000   Flash FS (LittleFS / FAT)
0x007A_0000+  Factory Recovery    ← factory.bin  (auto-detected)
────────────────────────────────────────────────────
```

### 3.3 组件交互概述

```mermaid
graph LR
    subgraph tools["esp32s3_hmi43v3_factory_app_tools  （仅主机端）"]
        direction TB
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    DEV((开发者)) --> FA
    DEV --> FF
    DEV --> GF
    DEV --> S2P

    FA -->|串口 UART| CHIP[ESP32-S3 芯片]
    FF -->|串口 UART| CHIP

    GF -->|C 源文件| BUILD[idf.py build]
    BUILD -->|嵌入字体表| FCT[factory.bin]
    FA -->|烧写 factory.bin| FCT

    CHIP -->|gfx_snapshot 写入 .raw| SD[SD 卡]
    SD -->|开发者复制到 PC| S2P
    S2P -->|PNG| DEV
```

---

## 4. 工具参考

### 4.1 `flash_all.py` — 完整刷写编排

**路径：** `boards/esp32s3_hmi43v3/Factory/tools/flash_all.py`

主要的烧录配置脚本。它处理三种互斥的刷写模式，通过一个必需的参数组来选择。所有二进制文件在任何刷写操作开始之前都会先经过校验，以防止部分写入。

#### 模式

| 标志 | 写入的二进制文件 | 使用场景 |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | 首次开发板设置，或从损坏的 OTA 状态恢复 |
| `--full --fw FILE` | bootloader + partitions + factory + firmware | 使用 factory 镜像和生产固件进行完整的干净安装 |
| `--fw FILE` | 仅固件 → `app0` 位于 `0x20000` | 开发迭代期间仅快速重新刷写固件 |

#### 关键函数

| 函数 | 说明 |
|---|---|
| `main()` | 参数解析、模式分发、预检文件检查、端口解析、退出码传递 |
| `flash(port, baud, files)` | 根据 `(offset, path)` 元组列表构建 `esptool write_flash` 命令；通过 `subprocess.run(check=True)` 运行 |
| `find_factory_offset()` | 解析 `partitions*.csv` 通配符以定位 factory 条目；若未找到 CSV 则返回 `"0x7A0000"` |
| `find_esp32_port()` | 扫描 `serial.tools.list_ports` 查找 CP210x / CH340 / FTDI 适配器；回退到第一个可用端口 |
| `check_file(path, name)` | 校验文件是否存在并打印大小；在任何刷写开始前对所有二进制文件调用 |

#### 固定刷写地址

```python
BOOTLOADER_OFFSET = "0x1000"   # Custom bootloader (44 KB reserved)
PARTITIONS_OFFSET = "0xC000"   # Compiled partition table
APP0_OFFSET       = "0x20000"  # OTA app0 slot (firmware)
# Factory offset is read dynamically from partitions*.csv
```

#### 安装程序目录结构

```
Factory/tools/installer/
├── bootloader.bin     # Pre-built custom bootloader binary
├── partitions.bin     # Compiled partition table binary
└── factory.bin        # Factory recovery application binary
```

#### CLI 参考

```
flash_all.py [--port PORT] [--baud BAUD]
             { --recovery | --full | --fw FILE }
             [--fw-file FILE]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --recovery      Flash bootloader + partitions + factory
  --full          Flash all four binaries (requires --fw-file or --fw)
  --fw FILE       Flash firmware binary only (to app0)
  --fw-file FILE  Firmware path for use alongside --full
```

---

### 4.2 `flash_factory.py` — 工厂分区刷写

**路径：** `boards/esp32s3_hmi43v3/Factory/tools/flash_factory.py`

一个专用脚本，仅重新刷写工厂恢复分区。当 bootloader 和主固件已经安装、只需要更新恢复镜像时，这个脚本非常有用。

#### 关键函数

| 函数 | 说明 |
|---|---|
| `main()` | 参数解析、二进制文件存在性检查、偏移量解析、调用 esptool |
| `find_factory_offset()` | 与 `flash_all.py` 相同的 CSV 解析逻辑；探测 `PARTITION_CSV_PATTERNS` glob 列表 |
| `find_esp32_port()` | 与 `flash_all.py` 完全相同的自动检测 |

#### 与 `flash_all.py` 的对比

| 方面 | `flash_all.py` | `flash_factory.py` |
|---|---|---|
| 范围 | 多个二进制文件、多种模式 | 单个二进制文件（仅工厂分区） |
| 模式选择 | 必须指定模式标志 | 始终刷写工厂分区 |
| 偏移量覆盖 | 不支持 | 提供 `--offset` 标志 |
| 二进制文件路径覆盖 | 不支持 | 提供 `--bin` 标志 |

#### CLI 参考

```
flash_factory.py [--port PORT] [--baud BAUD] [--bin FILE] [--offset OFFSET]

  --port, -p      Serial port (auto-detected if omitted)
  --baud          Baud rate (default: 460800)
  --bin, -b       Factory binary path (default: installer/factory.bin)
  --offset, -o    Flash offset (auto-detected from CSV if omitted)
```

---

### 4.3 `generate_font.py` — 位图字体生成器

**路径：** `boards/esp32s3_hmi43v3/Factory/tools/generate_font/generate_font.py`

将等宽 TrueType 字体按目标像素单元格尺寸渲染为两个 C 源文件。输出会直接编译进工厂固件，提供由 [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) 中的 `gfx_draw_char()` 和 `gfx_draw_string()` 使用的字符位图。

#### 字符覆盖范围

- ASCII 可打印范围：`0x20`（空格）至 `0x7E`（波浪号）—— 共 95 个字符
- 每像素 1 位，**MSB = 最左侧像素**
- 行优先顺序：`bytes_per_row = (width + 7) / 8`
- 总 Flash 占用：`95 × bytes_per_row × height` 字节

#### 关键函数

| 函数 | 说明 |
|---|---|
| `main()` | 解析 `WxH [output_dir] [--font path]` 命令行参数；校验尺寸范围（宽 4–32，高 6–64）；编排整个处理流程 |
| `find_monospace_font()` | 在 Linux、macOS 和 Windows 上探测已知的系统字体路径 |
| `find_best_font_size(font_path, w, h)` | 自下向上迭代字号，返回不发生裁剪且适配目标单元格的最大字号 |
| `render_font(font_path, w, h)` | 将全部 95 个字形渲染为 Pillow 图像；在整个字符集范围内全局对齐基线；以 127 为阈值对像素进行二值化；按 MSB 优先将位打包进字节数组 |
| `generate_c_files(glyphs, w, h, output_dir)` | 写入 `fontWxH.h`（常量 + `get_glyph` 声明）和 `fontWxH.c`（静态二维数组 + 访问器实现） |

#### 生成的 API

```c
/* fontWxH.h --------------------------------------------------------- */
#pragma once
#include <stdint.h>

#define FONT_WIDTH          W           /* cell width in pixels            */
#define FONT_HEIGHT         H           /* cell height in pixels           */
#define FONT_BYTES_PER_ROW  ((W+7)/8)   /* bytes per pixel row             */

/**
 * Get glyph data for an ASCII character.
 * @param c  ASCII character in [0x20, 0x7E]
 * @return   Pointer to FONT_BYTES_PER_ROW * FONT_HEIGHT bytes (read-only).
 *           For c outside the range, returns the space glyph (index 0).
 */
const uint8_t *fontWxH_get_glyph(char c);
```

#### 推荐字体

若要与出厂应用视觉风格相匹配的 CP437/DOS 观感，请使用 **Perfect DOS VGA 437**（免费，零宽度许可）：
- 下载：https://www.dafont.com/perfect-dos-vga-437.font
- 在 8 的倍数下效果最佳：`8x16`、`16x32`、`24x48`

#### CLI 参考

```
generate_font.py <WxH> [output_dir] [--font path/to/font.ttf]

  WxH          Cell size (e.g. 8x16); width 4–32, height 6–64
  output_dir   Destination for .c/.h output (default: current directory)
  --font       Path to TrueType font file (system font auto-detected if omitted)
```

---

### 4.4 `snap2png.py` — 快照转换器

**路径：** `boards/esp32s3_hmi43v3/Factory/tools/raw2png/snap2png.py`

将开发板出厂应用生成的原始 RGB565 二进制快照文件转换为标准 PNG 文件，便于可视化调试。

#### 原始文件格式

```
Offset   Size      Type       Description
─────────────────────────────────────────────────────────────
0        4 bytes   uint32_t   Image width  (little-endian)
4        4 bytes   uint32_t   Image height (little-endian)
8        W×H×2     uint16_t[] Pixel data, RGB565, row-major, little-endian
```

快照文件由 [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) 中的 `gfx_snapshot_begin()`、`gfx_snapshot_is_capturing()` 和 `snap_write()` 写入 SD 卡。文件命名（`snap000.raw`、`snap001.raw`、……）由 [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) 中的 `snap_find_next_number()` 管理。

#### RGB565 → RGB888 转换

```python
r = (pixel >> 11) & 0x1F        # extract 5-bit red
g = (pixel >>  5) & 0x3F        # extract 6-bit green
b =  pixel        & 0x1F        # extract 5-bit blue

r = (r << 3) | (r >> 2)         # scale 5-bit → 8-bit
g = (g << 2) | (g >> 4)         # scale 6-bit → 8-bit
b = (b << 3) | (b >> 2)         # scale 5-bit → 8-bit
```

#### 主要功能

| 功能 | 说明 |
|---|---|
| `main()` | 参数解析；使用 `-o` 时强制单文件约束；遍历文件列表 |
| `convert_raw_to_png(raw_path, output_path)` | 读取 8 字节头部，分配 `PIL.Image`，对每个像素调用 `rgb565_to_rgb888`，保存 PNG |
| `rgb565_to_rgb888(pixel)` | 通过位移提取通道并进行 5/6→8 位缩放 |

#### CLI 参考

```
snap2png.py FILE [FILE ...] [-o OUTPUT]

  FILE        One or more .raw snapshot files (glob-friendly)
  -o OUTPUT   Output PNG filename (only valid with a single input file)
```

---

## 5. 数据与流程

### 5.1 刷写工作流

```mermaid
flowchart TD
    START([开发者运行 flash_all.py]) --> MODE{模式？}

    MODE -->|--recovery| R1[检查 installer/\nbootloader + 分区 + 出厂分区]
    MODE -->|--full| F1[检查全部 4 个二进制文件]
    MODE -->|--fw FILE| FW1[仅检查固件 FILE]

    R1 --> PORT[解析串口\n自动检测或使用 --port]
    F1 --> PORT
    FW1 --> PORT

    PORT --> CSV{partitions*.csv\n是否存在？}
    CSV -->|是| PARSE[解析 CSV 以获取\n出厂分区偏移量]
    CSV -->|否| FALLBACK[使用备用偏移量\n0x7A0000]

    PARSE --> BUILD_CMD[构建 esptool\nwrite_flash 命令]
    FALLBACK --> BUILD_CMD

    BUILD_CMD --> FLASH[子进程：esptool write_flash]
    FLASH -->|退出 0| RESET[硬复位开发板]
    FLASH -->|退出非零值| ERR([退出非零值])

    RESET --> END([开发板运行新固件])
```

### 5.2 字体生成流水线

```mermaid
flowchart LR
    DEV([开发者]) -->|python generate_font.py 8x16 ./main| PARSE[解析 WxH 与参数]

    PARSE --> FONT_Q{--font\nprovided?}
    FONT_Q -->|是| LOAD_TTF[加载指定的 TTF]
    FONT_Q -->|否| SCAN[find_monospace_font\nSystem path scan]

    LOAD_TTF --> SIZE[find_best_font_size\nIterate pt sizes until cell overflows]
    SCAN --> SIZE

    SIZE --> RENDER["render_font\nPillow: render 95 glyphs\nGlobal baseline alignment\nThreshold at 127\nBit-pack MSB-first"]

    RENDER --> GEN_C[generate_c_files]
    GEN_C --> H[font8x16.h\nconstants + get_glyph decl]
    GEN_C --> C[font8x16.c\n静态二维 uint8_t 数组\nget_glyph 访问器]

    H --> BUILD[idf.py build 出厂固件]
    C --> BUILD

    BUILD --> BIN[factory.bin]
    BIN --> FLASH[flash_all.py --recovery]
    FLASH --> BOARD([开发板：gfx_draw_char\n调用 fontWxH_get_glyph])
```

### 5.3 快照调试工作流

```mermaid
sequenceDiagram
    participant Developer
    participant FactoryApp as 出厂应用（板载）
    participant SD as SD 卡
    participant PC as 主机 PC
    participant snap2png as snap2png.py

    Developer->>FactoryApp: 进入快照菜单项
    FactoryApp->>FactoryApp: snap_find_next_number() → "snap003"
    FactoryApp->>FactoryApp: gfx_snapshot_begin()
    Note over FactoryApp: gfx_snapshot_is_capturing() == true<br/>每次调用 gfx_flush() 都会执行 snap_write()
    FactoryApp->>SD: 写入 snap003.raw<br/>[4B 宽度][4B 高度][RGB565 像素]
    FactoryApp->>FactoryApp: gfx_snapshot_end()

    Developer->>SD: 取出 SD 卡 / 用读卡器挂载
    SD->>PC: 将 snap003.raw 复制到主机

    Developer->>snap2png: python snap2png.py snap003.raw
    snap2png->>snap2png: 读取 8 字节头部 → 宽度、高度
    snap2png->>snap2png: 读取宽度 × 高度 × 2 字节的像素数据
    snap2png->>snap2png: 每个像素的 rgb565_to_rgb888()
    snap2png->>PC: 保存 snap003.png（标准 RGB888 PNG）
    PC->>Developer: 在任意图像查看器中查看截图
```

---

## 6. 前提条件与安装

所有工具都需要 **Python 3.7+**。安装所需的软件包：

```bash
pip install esptool pyserial Pillow
```

| 包 | 最低版本 | 使用方 |
|---|---|---|
| `esptool` | ≥ 4.x | `flash_all.py`、`flash_factory.py` |
| `pyserial` | ≥ 3.x | `flash_all.py`、`flash_factory.py`（端口自动检测） |
| `Pillow` | ≥ 9.x | `generate_font.py`、`snap2png.py` |

> **ESP-IDF 虚拟环境：** 两个烧录脚本都以 `sys.executable -m esptool` 的方式调用 esptool，因此当 `idf.py` 已完成配置时，它们可以直接在 ESP-IDF 的 Python 虚拟环境中运行，无需单独安装。

---

## 7. 用法示例

### 首次开发板配置

```bash
cd boards/esp32s3_hmi43v3/Factory/tools

# Auto-detect port — flash bootloader + partition table + factory recovery
python flash_all.py --recovery

# Specify port explicitly (Linux / Windows)
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

### 完整量产烧录

```bash
# Flash all four binaries in one operation
python flash_all.py --full --fw ../../../../build/firmware.bin --port COM5
```

### 开发迭代——仅固件

```bash
# Re-flash only the application after idf.py build (fastest path)
python flash_all.py --fw ../../../../build/firmware.bin
```

### 仅刷新出厂恢复分区

```bash
# Update factory.bin without touching the bootloader or OTA firmware
python flash_factory.py --bin installer/factory.bin --port /dev/ttyACM0

# Manual offset override (bypasses CSV parsing)
python flash_factory.py --offset 0x7A0000
```

### 为工厂应用界面生成点阵字体

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/generate_font

# Auto-detect a system monospace font, write C files to ../main/
python generate_font.py 8x16 ../main

# Use Perfect DOS VGA 437 for a CP437 DOS look
python generate_font.py 8x16 ../main --font "Perfect DOS VGA 437.ttf"

# Generate a larger cell for higher-resolution panels
python generate_font.py 12x24 ../main --font /path/to/MyMono.ttf
```

> 生成的 `font8x16.c` 和 `font8x16.h` 必须在重新构建之前添加到工厂应用的 `CMakeLists.txt` 源文件列表中。

### 将开发板截图转换为 PNG

```bash
cd boards/esp32s3_hmi43v3/Factory/tools/raw2png

# Single file (produces snap000.png in the same directory)
python snap2png.py snap000.raw

# Batch convert all snapshots copied from the SD card
python snap2png.py snap*.raw

# Save to a custom filename
python snap2png.py snap001.raw -o before_update.png
```

---

## 8. 跨开发板通用模式

四脚本的工具布局是本仓库中所有具备工厂功能开发板的**标准化模式**。这些脚本在各开发板之间功能完全相同；只有分区表 CSV（决定自动检测的工厂分区偏移）和链接的显示驱动有所不同。

| 开发板 | 工具模块 |
|---|---|
| `pibot_pendant_v1_0` | [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) |
| `esp32s3_8048s070c` | [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) |
| `esp32s3_bzm_tft35_gt911` | [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) |
| `esp32s3_zx3d50ce02s_usrc_4832` | [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) |

**各开发板的差异仅限于：**
- 工厂应用链接的显示驱动（本开发板为 RM68120 i80，其他开发板为 ST7796 SPI、ST7262 RGB 或 ILI9341 SPI）
- 分区表 CSV，它决定自动检测的工厂分区偏移
- 固件运行时使用的 BSP 开发板支持层

---

*另请参阅：*
- [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) —— 原始显示渲染器与快照捕获（`snap2png.py` 在开发板一侧的对应实现）
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) —— 工厂应用主循环、菜单系统、OTA 恢复
- [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) —— 按键、编码器、触摸、蜂鸣器驱动
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) —— SD 卡挂载/卸载（快照存储）
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) —— 开发板支持：RM68120 i80 驱动、LVGL 集成
