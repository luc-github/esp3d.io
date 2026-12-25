---
title: "esp32s3_bzm_tft35_gt911_factory_app_tools"
---

# esp32s3_bzm_tft35_gt911_factory_app_tools

用于 **ESP32-S3 BZM TFT 3.5″ GT911** 工厂应用程序的主机端 Python 工具。这四个脚本涵盖完整的工厂流程：将固件刷写到设备、为工厂显示屏生成位图字体，以及把设备上的屏幕快照转换回 PC 上的标准图像。

所有脚本都运行在开发者工作站（Linux、macOS 或 Windows）上，并需要 **Python 3** 以及下文各节中列出的软件包。

---

## 概述

| 脚本 | 用途 | 主要依赖 |
|---|---|---|
| `flash_all.py` | 多模式刷写控制器（恢复 / 完整 / 仅固件） | `esptool`、`pyserial` |
| `flash_factory.py` | 仅刷写工厂分区 | `esptool`、`pyserial` |
| `generate_font/generate_font.py` | 从 TTF 文件生成位图字体的 C 源码 | `Pillow` |
| `raw2png/snap2png.py` | 将设备上的 RGB565 快照文件转换为 PNG | `Pillow` |

这些脚本是针对本仓库中所有开发板共用的工厂工具模式所做的开发板专用适配。关于其他开发板上对应的工具，请参阅 [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) 和 [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md)。

---

## 模块位置

```
boards/esp32s3_bzm_tft35_gt911/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

---

## 架构

### 在工厂生态系统中的位置

```mermaid
graph TD
    subgraph "Host (开发者工作站)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "esp32s3_bzm_tft35_gt911_factory_app"
        MAIN[factory_app_main]
        DISP[factory_app_display\ngfx.c / st7796.c]
        INPUT[factory_app_input]
        STORE[factory_app_storage\nsdcard.c]
    end

    subgraph "ESP32-S3 flash (8 MB)"
        BL[bootloader\n0x1000]
        PT[分区表\n0xC000]
        OTA[otadata\n0x10000]
        APP0[app0 固件\n0x20000]
        FAPP[factory 分区\n0x7A0000]
        FS[flash 文件系统\n0x660000]
    end

    FA -- "esptool write_flash" --> BL
    FA -- "esptool write_flash" --> PT
    FA -- "esptool write_flash" --> FAPP
    FA -- "esptool write_flash" --> APP0

    FF -- "esptool write_flash" --> FAPP

    GF -- "生成 C 源代码\nfontWxH.c / fontWxH.h" --> DISP

    DISP -- "将 snap*.raw\n保存到 SD 卡" --> STORE
    STORE -- "snap*.raw 文件\n复制到 PC" --> S2P
    S2P -- "输出 PNG" --> HOST_PNG[(PNG 图像)]
```

### 组件关系

```mermaid
graph LR
    subgraph "Tools module (本模块)"
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph "相关模块"
        DISP[esp32s3_bzm_tft35_gt911\nfactory_app_display]
        STORE[esp32s3_bzm_tft35_gt911\nfactory_app_storage]
    end

    subgraph "Parent"
        PARENT[esp32s3_bzm_tft35_gt911\nfactory_app]
    end

    PARENT --> FA
    PARENT --> FF
    PARENT --> GF
    PARENT --> S2P

    GF -- "为……生成源文件" --> DISP
    S2P -- "解码……的输出" --> DISP
    S2P -- "从……读取文件" --> STORE
```

---

## 闪存映射参考

所有闪存偏移量都是固定的，并且必须与随开发板提供的分区表 CSV 一致。脚本会自动解析该 CSV，以确定工厂分区偏移量。

```
0x00001000  bootloader.bin          (44 KB reserved)
0x0000C000  partitions.bin          (partition table)
0x00010000  otadata                 (OTA state, 8 KB)
0x00020000  app0  ← main firmware
0x00660000  flashfs / LittleFS
0x007A0000  factory  ← recovery app  (default, CSV-derived)
```

> 工厂偏移量在脚本中**并非硬编码**。`find_factory_offset()` 会遍历从工作目录可达的任意 `partitions*.csv` 文件，并从 `factory` 行中提取偏移量。常量 `0x7A0000` 仅作为 8 MB 布局的回退值。

---

## 脚本

### `flash_all.py` — 多模式刷写控制器

它封装了 `esptool`，从单一入口支持三种互斥的刷写模式。

#### 刷写模式

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[解析参数]
    PARSE --> PORT{是否指定\n端口？}
    PORT -- 否 --> DETECT[find_esp32_port\n通过 pyserial 自动检测]
    PORT -- 是 --> OFFSET
    DETECT --> OFFSET[find_factory_offset\n解析 partitions*.csv]
    OFFSET --> MODE{模式？}

    MODE -- "--recovery" --> REC["文件：\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV 偏移"]
    MODE -- "--full" --> FULL["文件：\n bootloader @ 0x1000\n partitions @ 0xC000\n factory @ CSV 偏移\n firmware @ 0x20000"]
    MODE -- "--fw FILE" --> FW["文件：\n 固件 @ 0x20000"]

    REC --> CHECK[check_file：验证所有\n二进制文件是否存在]
    FULL --> CHECK
    FW --> CHECK

    CHECK -- OK --> FLASH["flash(port, baud, files)\nesptool write_flash"]
    CHECK -- 失败 --> EXIT1([sys.exit 1])
    FLASH -- 成功 --> EXIT0([sys.exit 0])
    FLASH -- 失败 --> EXIT2([sys.exit 1])
```

#### 关键函数

| 函数 | 签名 | 描述 |
|---|---|---|
| `main` | `() → None` | 参数解析与顶层编排 |
| `find_esp32_port` | `() → str\|None` | 遍历 `serial.tools.list_ports`；匹配 CP210x、CH340、FTDI 关键字模式 |
| `find_factory_offset` | `() → str` | 解析 `partitions*.csv` 查找 `factory` 子类型；返回十六进制偏移字符串或 `"0x7A0000"` |
| `check_file` | `(path, name) → bool` | 校验二进制文件是否存在，并打印其大小 |
| `flash` | `(port, baud, files) → bool` | 组装并运行 `esptool` 子进程 |

#### 用法

```bash
# First-time board setup — flashes bootloader + partition table + factory app
python flash_all.py --recovery

# Full production flash — all partitions plus the main firmware
python flash_all.py --full --fw-file build/firmware.bin

# Development iteration — firmware only (fastest)
python flash_all.py --fw build/firmware.bin

# Explicit port
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --recovery --port COM3
```

#### 参数

| 参数 | 默认值 | 描述 |
|---|---|---|
| `--port / -p` | 自动检测 | 串口 |
| `--baud` | `460800` | 刷写波特率 |
| `--recovery` | — | 模式：bootloader + 分区 + factory |
| `--full` | — | 模式：全部（需要 `--fw-file`） |
| `--fw FILE` | — | 模式：仅固件，写入 `APP0_OFFSET` |
| `--fw-file FILE` | — | 固件二进制文件路径（与 `--full` 配合使用） |

---

### `flash_factory.py` — factory 分区刷写

专注单一用途的脚本：将一个二进制文件刷写到 factory 分区。在迭代 factory 应用而不影响主固件或 bootloader 时非常有用。

#### 数据流

```mermaid
flowchart TD
    START([python flash_factory.py]) --> PORT{--port\n已指定？}
    PORT -- 否 --> DETECT[find_esp32_port]
    PORT -- 是 --> OFFSET
    DETECT --> OFFSET{--offset\n已指定？}
    OFFSET -- 否 --> CSV[find_factory_offset\n解析 partitions*.csv]
    OFFSET -- 是 --> FLASH
    CSV -- 已找到 --> FLASH["subprocess：esptool\nwrite_flash 偏移 二进制"]
    CSV -- 未找到 --> ERR([sys.exit 1\n提示：使用 --offset])
    FLASH -- 成功 --> DONE([完成])
    FLASH -- 失败 --> SYSEXIT([sys.exit returncode])
```

#### 主要功能

| 功能 | 签名 | 说明 |
|---|---|---|
| `main` | `() → None` | 完整脚本入口点 |
| `find_factory_offset` | `() → str\|None` | 在 `PARTITION_CSV_PATTERNS` 中搜索 `factory` 行；失败时返回 `None`（与返回默认值的 `flash_all.py` 不同） |
| `find_esp32_port` | `() → str\|None` | 与 `flash_all.py` 相同的 USB-UART 关键字检测 |

#### 用法

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin custom_factory.bin --offset 0x7A0000

# Full explicit invocation
python flash_factory.py --port COM4 --baud 921600 --bin installer/factory.bin --offset 0x7A0000
```

#### 参数

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--port / -p` | 自动检测 | 串口 |
| `--bin / -b` | `installer/factory.bin` | 出厂二进制文件路径 |
| `--baud` | `460800` | 刷写波特率 |
| `--offset / -o` | 由 CSV 推导 | 覆盖刷写地址 |

---

### `generate_font/generate_font.py` — 位图字体生成器

将 TrueType 字体转换为一对 C 源文件（`fontWxH.c` + `fontWxH.h`），可直接编译进出厂固件。出厂显示子系统（见 [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)）通过 `gfx_draw_char` / `gfx_draw_string` 使用这些 C 数组。

#### 字符集

| 参数 | 值 |
|---|---|
| 首个字符 | `0x20`（空格） |
| 末字符 | `0x7E`（`~`） |
| 字符总数 | 95 个可打印 ASCII 字符 |
| 像素格式 | 每像素 1 位，MSB = 最左侧 |

#### 渲染流程

```mermaid
flowchart TD
    INPUT["Input: WxH target cell size\nOptional: path to TTF font"] --> FINDFT

    FINDFT{Font\nspecified?} -- 否 --> SEARCH[find_monospace_font\nsystem font search]
    FINDFT -- 是 --> VALIDATE[验证字体路径]
    SEARCH -- 已找到 --> SIZE
    VALIDATE --> SIZE[find_best_font_size\nbinary search pt size\nto fit WxH cell]

    SIZE --> METRICS[Compute global\nascent/descent range\nacross all 95 chars]

    METRICS --> RENDER["render_font loop\nFor each char 0x20-0x7E:\n  - New L-mode image WxH\n  - Center horizontally\n  - Align vertically by baseline\n  - Threshold pixel > 127\n  - Pack to bytes MSB-first"]

    RENDER --> GLYPH["glyphs[]\nbytes_per_row = ceil(W/8)\nbytes_per_glyph = bytes_per_row x H"]

    GLYPH --> GEN[generate_c_files]

    GEN --> HDR["fontWxH.h\n- FONT_WIDTH / FONT_HEIGHT\n- FONT_BYTES_PER_ROW\n- get_glyph(char) 声明"]

    GEN --> SRC["fontWxH.c\n- static font_data[95][bytes_per_glyph]\n- get_glyph(char) 实现"]
```

#### 输出文件结构

**头文件（`fontWxH.h`）**

```c
#pragma once
#include <stdint.h>

#define FONT_WIDTH          8
#define FONT_HEIGHT        16
#define FONT_BYTES_PER_ROW  1

const uint8_t *font8x16_get_glyph(char c);
```

**源文件（`fontWxH.c`）**

```c
static const uint8_t font_data[][16] = {
    { 0x00, ... },  /* 0x20 ' ' */
    { 0x00, ... },  /* 0x21 '!' */
    /* ... 95 entries total ... */
};

const uint8_t *font8x16_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];
    return font_data[c - 0x20];
}
```

#### 关键函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `main` | `() → None` | 解析命令行参数、校验、流程编排 |
| `find_monospace_font` | `() → str\|None` | 在已知的系统字体路径中查找（Linux / macOS / Windows） |
| `find_best_font_size` | `(font_path, w, h) → int` | 遍历字号 6–(h+10)，返回能在目标单元格内容纳 `M` 字形的最大字号 |
| `render_font` | `(font_path, w, h) → list[list[int]]` | 渲染全部 95 个字符；返回字节数组列表 |
| `generate_c_files` | `(glyphs, w, h, output_dir) → None` | 将 `.h` 和 `.c` 文件写入 `output_dir` |

#### 用法

```bash
# Minimum: 8x16 font, output to current directory, auto-detect system font
python generate_font.py 8x16

# Specify output directory
python generate_font.py 8x16 ./main

# Use a specific TTF (recommended for CP437/DOS aesthetic)
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller font for compact UI areas
python generate_font.py 6x12 ./main

# Larger font
python generate_font.py 10x20 ./main --font /path/to/CustomMono.ttf
```

#### 单元格尺寸限制

| 尺寸 | 最小 | 最大 |
|---|---|---|
| 宽度 | 4 px | 32 px |
| 高度 | 6 px | 64 px |

#### 存储器占用估算

对于常见的 `8x16` 单元格：
- `bytes_per_row` = ⌈8/8⌉ = 1
- `bytes_per_glyph` = 1 × 16 = 16 字节
- 95 个字符总计 = **1 520 字节**（约 1.5 KB）

---

### `raw2png/snap2png.py` — RGB565 快照转换器

解码由工厂应用程序的 `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write` 子系统保存的快照文件（参见 [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md)），并在主机上将其转换为标准 PNG 图像。

#### 文件格式

```
Offset  Size   Content
------  ----   -----------------------------------------------
0       4 B    Image width  (uint32_t, little-endian)
4       4 B    Image height (uint32_t, little-endian)
8       W×H×2  Raw RGB565 pixels, row-major, no padding
```

#### RGB565 → RGB888 转换

每个 16 位字的拆分方式如下：

```
Bit 15..11  → Red   (5 bits) → scale to 8 bits: (r << 3) | (r >> 2)
Bit 10..5   → Green (6 bits) → scale to 8 bits: (g << 2) | (g >> 4)
Bit 4..0    → Blue  (5 bits) → scale to 8 bits: (b << 3) | (b >> 2)
```

#### 转换流程

```mermaid
flowchart TD
    RAW["snap*.raw\n（在 SD 卡上 / 复制到 PC）"] --> OPEN[打开文件]
    OPEN --> HDR["读取头部：\nwidth  = uint32 LE\nheight = uint32 LE"]
    HDR --> DATA["读取 width x height x 2 字节\n原始 RGB565 像素数据"]
    DATA --> WARN{实际大小\n== 预期大小？}
    WARN -- 否 --> WARNMSG[打印警告\n继续]
    WARN -- 是 --> CONV
    WARNMSG --> CONV

    CONV["像素循环 x,y：\noffset = y x W + x x 2\npixel  = uint16 LE\nrgb565_to_rgb888 pixel"]
    CONV --> IMG[Pillow Image RGB\nW x H]
    IMG --> SAVE["img.save output_path\n.png 格式"]
    SAVE --> DONE([完成])
```

#### 关键函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `main` | `() → None` | 解析命令行参数；遍历输入文件 |
| `convert_raw_to_png` | `(raw_path, output_path=None) → None` | 读取头部、解码像素并保存 PNG |
| `rgb565_to_rgb888` | `(pixel: int) → tuple[int,int,int]` | 将一个 16 位 RGB565 值转换为 8 位 R/G/B 元组 |

#### 用法

```bash
# Single file (output name derived automatically: snap000.raw → snap000.png)
python snap2png.py snap000.raw

# Wildcard batch conversion
python snap2png.py snap*.raw

# Custom output filename (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## 依赖矩阵

| 脚本 | Python 标准库 | 第三方 |
|---|---|---|
| `flash_all.py` | `argparse`, `glob`, `os`, `sys`, `subprocess` | `pyserial` (`serial.tools.list_ports`), `esptool` (subprocess) |
| `flash_factory.py` | `argparse`, `csv`, `glob`, `os`, `sys`, `subprocess` | `pyserial`, `esptool` |
| `generate_font.py` | `sys`, `os`, `pathlib` | `Pillow` (`PIL.Image`, `PIL.ImageDraw`, `PIL.ImageFont`) |
| `snap2png.py` | `argparse`, `struct`, `sys`, `pathlib` | `Pillow` (`PIL.Image`) |

一次性安装全部依赖：

```bash
pip install esptool pyserial Pillow
```

---

## 典型工厂生产流程

```mermaid
sequenceDiagram
    participant DEV as 开发者（主机）
    participant TOOL as tools/
    participant BOARD as ESP32-S3 开发板

    Note over DEV, BOARD: 步骤 1 - 首次开发板设置
    DEV->>TOOL: python flash_all.py --recovery
    TOOL->>BOARD: esptool：引导程序 + 分区表 + factory.bin
    BOARD-->>DEV: 烧录成功

    Note over DEV, BOARD: 步骤 2 - 构建并烧录主固件
    DEV->>TOOL: python flash_all.py --fw build/firmware.bin
    TOOL->>BOARD: esptool：固件 @ 0x20000
    BOARD-->>DEV: 烧录成功

    Note over DEV, BOARD: 步骤 3 - 仅迭代出厂应用
    DEV->>TOOL: python flash_factory.py
    TOOL->>BOARD: esptool：factory.bin @ CSV 偏移
    BOARD-->>DEV: 烧录成功

    Note over DEV, BOARD: 步骤 4 - 捕获并检查显示快照
    BOARD->>BOARD: gfx_snapshot_begin / snap_write 将 snap000.raw 保存到 SD 卡
    DEV->>TOOL: python snap2png.py snap000.raw
    TOOL-->>DEV: snap000.png（PNG 图像）

    Note over DEV, BOARD: 步骤 5 - 重新生成显示字体
    DEV->>TOOL: python generate_font.py 8x16 ./main
    TOOL-->>DEV: font8x16.c / font8x16.h
    DEV->>DEV: 重新构建固件
```

---

## 端口自动检测逻辑

两个刷写脚本使用相同的检测启发式方法：

```mermaid
flowchart TD
    LIST[List all serial ports\nserial.tools.list_ports.comports] --> ITER
    ITER[遍历端口] --> KW{description or manufacturer\ncontains CP210x / CH340 / CH910 /\nFTDI / USB Serial?}
    KW -- 是 --> RETURN[返回此端口]
    KW -- 否 --> NEXT{还有其它端口？}
    NEXT -- 是 --> ITER
    NEXT -- 否 --> FALLBACK[如果存在，返回列表中的第一个端口]
    FALLBACK --> NONE{有端口吗？}
    NONE -- 否 --> NULL[Return None\nerror: use --port]
```

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | 父级工厂应用程序 |
| [`esp32s3_bzm_tft35_gt911_factory_app_display.md`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 使用字体 C 源文件；生成 `.raw` 快照文件 |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage.md`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | 快照捕获所用的 SD 卡挂载/卸载 |
| [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) | 量产固件的 BSP 开发板支持包 |
| [`esp32s3_bzm_tft35_gt911_build_scripts.md`](esp32s3_bzm_tft35_gt911_build_scripts.md) | 构建变体脚本（与刷写工具分开） |
| [`pibot_pendant_v1_0_factory_app_tools.md`](pibot_pendant_v1_0_factory_app_tools.md) | PiBot Pendant v1.0 开发板的等效工具 |
| [`esp32s3_8048s070c_factory_app_tools.md`](esp32s3_8048s070c_factory_app_tools.md) | 800×480 7 英寸开发板的等效工具 |
