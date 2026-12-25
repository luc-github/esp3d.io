---
title: "pibot_pendant_v1_0_factory_app_tools"
---

# pibot_pendant_v1_0_factory_app_tools

## 简介

`pibot_pendant_v1_0_factory_app_tools` 模块是一组**上位机侧 Python 工具**，用于支持 **PiBot CNC Pendant v1.0** 的工厂烧录、测试与开发流程。这些工具运行在开发 PC 上，而不是运行在 ESP32 目标板上。

该模块包含四个独立脚本，位于 `boards/pibot_pendant_v1_0/Factory/tools/`：

| 脚本 | 用途 |
|---|---|
| `flash_all.py` | 多模式烧录：恢复模式、完整烧录或仅固件 |
| `flash_factory.py` | 定向烧录工厂分区 |
| `generate_font/generate_font.py` | 为工厂应用屏幕生成位图字体的 C/H 文件 |
| `raw2png/snap2png.py` | 将原始 RGB565 屏幕快照转换为 PNG 图片 |

这些工具是 [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) 中所述嵌入式工厂应用的操作端配套工具。其他受支持的开发板也有类似的工具集（参见同级模块 `esp32s3_8048s070c_factory_app`、`esp32s3_bzm_tft35_gt911_factory_app` 等）。

---

## 模块在工厂应用中的位置

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app（父级）"]
        MAIN["pibot_pendant_v1_0_factory_app_main\n(main.c - menu, OTA, SD update)"]
        DISPLAY["pibot_pendant_v1_0_factory_app_display\n(gfx.c, ili9341.c)"]
        INPUT["pibot_pendant_v1_0_factory_app_input\n(buttons.c, encoder.c, touch.c, buzzer.c)"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage\n(sdcard.c)"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools\n(host-side Python tools)"]
    end

    TOOLS -->|"烧录"| TARGET["ESP32 Target\n(PiBot Pendant v1.0)"]
    TOOLS -->|"为……生成字体"| DISPLAY
    TOOLS -->|"从……解码快照"| DISPLAY

    style TOOLS fill:#e8f5e9,stroke:#388e3c
```

工具模块在**运行时与嵌入式代码解耦** —— 它仅在构建阶段以及主机上的工厂/开发工作流程中运行。

---

## 架构概述

```mermaid
graph LR
    subgraph Host["主机 PC（Python 3）"]
        FA["flash_all.py\n─────────────\n恢复 / 完整 / 固件"]
        FF["flash_factory.py\n─────────────\n仅工厂分区"]
        GF["generate_font.py\n─────────────\n位图字体生成器"]
        S2P["snap2png.py\n─────────────\nRGB565 → PNG 转换器"]
    end

    subgraph Deps["Python 依赖项"]
        ESPTool["esptool\n（pip install esptool）"]
        Pillow["Pillow / PIL\n（pip install pillow）"]
        PySerial["pyserial\n（serial.tools.list_ports）"]
    end

    subgraph Artifacts["构建产物 / 输入"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin（app0）"]
        TTF["*.ttf（系统或自定义字体）"]
        RAW[".raw 快照文件（来自 SD 卡）"]
    end

    subgraph Outputs["生成的输出"]
        PNG[".png 图像文件"]
        FONT_H["fontWxH.h"]
        FONT_C["fontWxH.c"]
    end

    FA --> ESPTool
    FA --> PySerial
    FA --> CSV
    FA --> BOOT
    FA --> PART
    FA --> FACT
    FA --> FW

    FF --> ESPTool
    FF --> PySerial
    FF --> CSV
    FF --> FACT

    GF --> Pillow
    GF --> TTF
    GF --> FONT_H
    GF --> FONT_C

    S2P --> Pillow
    S2P --> RAW
    S2P --> PNG
```

---

## 工具 1：`flash_all.py` —— 多模式刷写脚本

### 用途

为工厂设置和固件开发过程中的所有刷写场景提供统一入口。它封装了 `esptool`，具备模式感知逻辑、自动端口检测以及分区表感知的偏移量解析。

### 工作模式

```mermaid
flowchart TD
    Start([开始]) --> ParseArgs["解析参数"]
    ParseArgs --> ModeCheck{模式？}

    ModeCheck -->|"--recovery"| Recovery["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset"]
    ModeCheck -->|"--full --fw-file fw.bin"| Full["Flash:\n• bootloader @ 0x1000\n• partitions @ 0xC000\n• factory @ auto-offset\n• firmware @ 0x20000"]
    ModeCheck -->|"--fw fw.bin"| FwOnly["Flash:\n• firmware @ 0x20000 only"]

    Recovery --> PortDetect["自动检测或使用 --port"]
    Full --> PortDetect
    FwOnly --> PortDetect

    PortDetect --> FileCheck["验证所有文件是否存在"]
    FileCheck --> FlashCmd["esptool write_flash"]
    FlashCmd --> Done([完成])

    style Recovery fill:#fff3e0
    style Full fill:#e3f2fd
    style FwOnly fill:#f3e5f5
```

### 刷写地址映射

| 区域 | 偏移量 | 文件 |
|---|---|---|
| Bootloader | `0x1000` | `installer/bootloader.bin` |
| 分区表 | `0xC000` | `installer/partitions.bin` |
| OTA 数据 | `0x10000` | _（此工具不直接刷写）_ |
| app0（主固件） | `0x20000` | 用户提供的 `fw.bin` |
| 出厂应用 | 自动检测 | `installer/factory.bin`（自 a14 起，8 MB 布局通常为 `0x780000`） |

> 出厂分区偏移量**并非硬编码**。`find_factory_offset()` 会读取项目目录树中第一个匹配的 `partitions*.csv`，并从 subtype 列等于 `factory` 的那一行中提取偏移量。默认回退值为 `0x780000`（8 MB 布局；a14 之前的脚本使用 `0x7A0000`）。`flash_all.py` 中的参考注释给出 `FLASHFS_OFFSET` 为 0x660000（8 MB）/ 0x2E0000（4 MB），`FACTORY_OFFSET` 为 0x780000（8 MB）。

### 端口自动检测逻辑

`find_esp32_port()` 会遍历 `serial.tools.list_ports.comports()`，并将描述字符串与已知的 USB-UART 芯片关键字进行匹配：`CP210`、`CH340`、`CH910`、`FTDI`、`USB Serial`、`USB-SERIAL`。如果没有匹配的关键字，则回退到第一个可用端口。

### 用法示例

```bash
# First-time factory setup (bootloader + partitions + factory only)
python flash_all.py --recovery

# Complete flash: all partitions + main firmware
python flash_all.py --full --fw-file build/pibot_pendant_v1_0.bin

# Development iteration: update firmware only
python flash_all.py --fw build/pibot_pendant_v1_0.bin

# Specify port explicitly
python flash_all.py --recovery --port COM3
python flash_all.py --recovery --port /dev/ttyUSB0

# Custom baud rate
python flash_all.py --fw build/app.bin --port /dev/ttyUSB0 --baud 115200
```

### 主要功能

| 函数 | 描述 |
|---|---|
| `main()` | 参数解析、模式分发、文件校验，调用 `flash()` |
| `find_factory_offset()` | 解析 `partitions*.csv` 以定位工厂分区偏移量 |
| `find_esp32_port()` | 自动检测 ESP32 的 USB 串口 |
| `check_file(path, name)` | 校验所需的二进制文件是否存在，并打印其大小 |
| `flash(port, baud, files)` | 构造 `esptool write_flash` 命令并通过 subprocess 执行 |

---

## 工具 2：`flash_factory.py` — 工厂分区刷写

### 目的

`flash_all.py` 的一个专注的单一任务变体，**仅刷写工厂/恢复分区**。当引导程序和分区表已经存在，只需要刷新工厂固件时很有用（例如，在不改变分区布局的情况下更新工厂应用之后）。

### 流程

```mermaid
flowchart TD
    Start([开始]) --> ParseArgs["解析 --port、--bin、--offset、--baud"]
    ParseArgs --> BinCheck{"installer/factory.bin\n存在吗？"}
    BinCheck -->|否| Err1(["退出：未找到文件"])
    BinCheck -->|是| OffsetCheck{"--offset\n已指定？"}
    OffsetCheck -->|是| UseManual["使用手动偏移量"]
    OffsetCheck -->|否| FindCSV["find_factory_offset()\n搜索 partitions*.csv"]
    FindCSV --> Found{"找到？"}
    Found -->|否| Err2(["退出：无法确定偏移量\n提示：请使用 --offset"])
    Found -->|是| UseAuto["使用 CSV 中的偏移量"]
    UseManual --> PortDetect["若未指定 --port 则使用 find_esp32_port()"]
    UseAuto --> PortDetect
    PortDetect --> Flash["esptool write_flash\n<offset> factory.bin"]
    Flash --> Done([完成])
```

### CSV 搜索模式

`flash_factory.py` 使用比 `flash_all.py` 更广泛的模式集合来搜索分区 CSV：

```python
PARTITION_CSV_PATTERNS = [
    "partitions*.csv",
    "boards/*/partitions*.csv",
    "boards/*/*/partitions*.csv",
]
```

### 用法示例

```bash
# Auto-detect everything (port and offset)
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Override offset (e.g., for a 4 MB flash layout)
python flash_factory.py --offset 0x3A0000

# Custom binary path and explicit port
python flash_factory.py --bin path/to/my_factory.bin --port COM4
```

### 关键函数

| 函数 | 说明 |
|---|---|
| `main()` | 入口点：解析偏移量、端口，调用 `esptool` 子进程 |
| `find_factory_offset()` | 在 `PARTITION_CSV_PATTERNS` 中搜索 factory 子类型行 |
| `find_esp32_port()` | USB-UART 芯片自动检测（与 `flash_all.py` 逻辑相同） |

---

## 工具 3：`generate_font/generate_font.py` — 位图字体生成器

### 用途

生成包含光栅化位图字体的 **C 源文件和头文件**，供出厂应用的软件帧缓冲区渲染器使用（`gfx.c` / `ili9341.c` — 参见 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)）。出厂应用不使用 LVGL；它使用自定义像素渲染器直接驱动 ILI9341 显示屏，该渲染器会消费这些位图字形。

### 字体数据格式

每个字符占据一个固定的 `W × H` 像素单元格，按 **每像素 1 位、MSB = 最左侧像素** 打包。字形数据按行优先顺序存储：

```
bytes_per_row   = ceil(W / 8)
bytes_per_glyph = bytes_per_row × H
```

覆盖范围：ASCII 可打印字符范围 `0x20`（空格）到 `0x7E`（波浪号）——共 95 个字符。

### 生成流程

```mermaid
flowchart LR
    TTF["TTF font file\n(system or --font)"] --> FindSize["find_best_font_size()\nlargest pt that fits in W×H"]
    FindSize --> Render["render_font()\nPillow ImageDraw per glyph\nASCII 0x20-0x7E"]
    Render --> Align["Global vertical alignment:\ncenter all glyphs in cell\nusing bounding-box scan"]
    Align --> Threshold["阈值：像素 > 127 → 位为 1"]
    Threshold --> Pack["Pack rows MSB-first\n1 bit / pixel → bytes"]
    Pack --> GenC["generate_c_files()\nWrite fontWxH.c\nWrite fontWxH.h"]

    subgraph Output["输出文件"]
        HC["fontWxH.h\n──────────────\n#define FONT_WIDTH W\n#define FONT_HEIGHT H\n#define FONT_BYTES_PER_ROW\nconst uint8_t *fontWxH_get_glyph(char c)"]
        CC["fontWxH.c\n──────────────\nstatic const uint8_t font_data[][B]\nfontWxH_get_glyph() implementation"]
    end

    GenC --> HC
    GenC --> CC
```

### 垂直对齐策略

该工具不使用硬编码的基线常量，而是扫描全部 95 个字形以确定全局边界框，然后将整个字形集在目标单元格内垂直居中：

```
max_top    = min(bbox.top)    across all glyphs   (most negative y)
max_bottom = max(bbox.bottom) across all glyphs
total_height = max_bottom - max_top
y_offset = max(0, (target_h - total_height) / 2) - max_top
```

这可在不同的 TTF 文件和字号下产生一致的基线。

### 生成的 API

```c
// fontWxH.h
#define FONT_WIDTH         W
#define FONT_HEIGHT        H
#define FONT_BYTES_PER_ROW ceil(W/8)

// Returns pointer to (FONT_BYTES_PER_ROW × FONT_HEIGHT) bytes of glyph bitmap.
// Characters outside [0x20, 0x7E] map to the space glyph (font_data[0]).
const uint8_t *fontWxH_get_glyph(char c);
```

### 字体搜索优先级

```mermaid
flowchart TD
    CLI{"--font 是否指定了\npath.ttf？"}
    CLI -->|是| Validate["验证路径是否存在"]
    CLI -->|否| Search["find_monospace_font()\n搜索系统路径"]
    Search --> Linux["Linux：\nDejaVuSansMono.ttf\nLiberationMono-Regular.ttf"]
    Search --> Mac["macOS：\nMenlo.ttc、Monaco.dfont\nCourier New.ttf"]
    Search --> Win["Windows：\nconsola.ttf、cour.ttf\nlucon.ttf"]
    Validate --> Use["使用所选字体渲染"]
    Linux --> Use
    Mac --> Use
    Win --> Use
    Search -->|“未找到任何字体”| Error(["退出并给出安装提示\n和下载地址"])
```

### 用法示例

```bash
# 8×16 cell, current directory, system monospace font
python generate_font.py 8x16

# Output to factory main source directory
python generate_font.py 8x16 boards/pibot_pendant_v1_0/Factory/main

# Use a specific DOS-style font (recommended for readability)
python generate_font.py 8x16 . --font "Perfect DOS VGA 437.ttf"

# Smaller font for dense info display
python generate_font.py 6x12 ./main

# Larger font with explicit path
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

### 刷写尺寸估算

| 单元格尺寸 | 字节/字形 | 总计（95 个字符） |
|---|---|---|
| 6×12 | 12 | ~1.1 KB |
| 8×16 | 16 | ~1.5 KB |
| 10×20 | 30 | ~2.8 KB |
| 16×32 | 64 | ~6.1 KB |

### 关键函数

| 函数 | 说明 |
|---|---|
| `main()` | CLI 解析，协调整个流水线 |
| `find_monospace_font()` | 根据操作系统搜索合适的 TTF 字体 |
| `find_best_font_size(font_path, w, h)` | 找到渲染字形能容纳在 `W×H` 内的最大字号 |
| `render_font(font_path, w, h)` | 使用 Pillow 渲染全部 95 个字形，并保持一致的垂直对齐 |
| `generate_c_files(glyphs, w, h, output_dir)` | 写入包含位图数据的 `.c` 和 `.h` 输出文件 |

---

## 工具 4：`raw2png/snap2png.py` — 快照转换器

### 用途

将由工厂应用捕获的原始显示快照文件（`.raw`）转换为可查看的 `.png` 图像。工厂应用的 `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `snap_write()` 函数（见 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)）以紧凑的二进制格式将帧缓冲区内容写入 SD 卡。该工具在主机上解码这些文件，以便检查和调试。

### 原始文件格式

```
Offset    Size       Type        Field
────────────────────────────────────────────
0x00      4 bytes    uint32_le   Image width  (pixels)
0x04      4 bytes    uint32_le   Image height (pixels)
0x08      W×H×2      uint16_le[] RGB565 pixels, row-major order
```

总文件大小：`8 + width × height × 2` 字节。

### RGB565 → RGB888 转换

每个 16 位 RGB565 像素都会通过**位复制**（而非零填充）扩展为 24 位 RGB888，从而在整个取值范围内保持亮度精度：

```python
r = (r5 << 3) | (r5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
g = (g6 << 2) | (g6 >> 4)   # 6-bit → 8-bit  (0x3F → 0xFF)
b = (b5 << 3) | (b5 >> 2)   # 5-bit → 8-bit  (0x1F → 0xFF)
```

### 转换流程

```mermaid
flowchart LR
    RAW[".raw 文件\n（SD 卡输出）"] --> Header["读取 uint32_le 宽度\n读取 uint32_le 高度"]
    Header --> ReadPixels["读取 W × H × 2 字节\n（RGB565 像素数据）"]
    ReadPixels --> Loop["对每个像素：\nrgb565_to_rgb888()"]
    Loop --> PillowImg["构建 PIL Image RGB\nW × H 像素"]
    PillowImg --> SavePNG[".png 输出\n（相同主干名或 -o 覆盖）"]
```

### 用法示例

```bash
# Single file — output: snap000.png
python snap2png.py snap000.raw

# Batch conversion of all snapshots from the SD card
python snap2png.py snap*.raw

# Custom output filename (single input only)
python snap2png.py snap000.raw -o before_update.png

# Convert from a mounted SD card path
python snap2png.py /media/sdcard/snap*.raw
```

### 关键函数

| 函数 | 描述 |
|---|---|
| `main()` | 参数解析、遍历文件、调度 `convert_raw_to_png()` |
| `convert_raw_to_png(raw_path, output_path)` | 读取头部、解码像素数据、通过 Pillow 保存 PNG |
| `rgb565_to_rgb888(pixel)` | 对单个 RGB565 像素进行位复制色深扩展 |

---

## 工具关系与工作流集成

```mermaid
sequenceDiagram
    participant Dev as 开发人员 / 工厂产线
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant GF as generate_font.py
    participant S2P as snap2png.py
    participant ESP as ESP32 目标
    participant SD as SD 卡

    Note over Dev,ESP: 初始板卡设置（工厂产线）
    Dev->>FA: python flash_all.py --recovery
    FA->>ESP: esptool：引导程序（0x1000）+ 分区表（0xC000）+ 工厂程序（自动偏移）

    Note over Dev,ESP: 固件开发周期
    Dev->>FA: python flash_all.py --fw firmware.bin
    FA->>ESP: esptool：固件 → app0 @ 0x20000

    Note over Dev,ESP: 仅更新工厂应用程序
    Dev->>FF: python flash_factory.py
    FF->>ESP: esptool：factory.bin → CSV 检测到的偏移

    Note over Dev,GF: 显示字体准备（构建时）
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Dev: font8x16.c + font8x16.h
    Note over Dev: 使用新字体重新构建 factory 应用 → factory.bin

    Note over Dev,S2P: 调试／截图工作流程
    ESP->>SD: factory 应用写入 snap000.raw、snap001.raw……
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap000.png、snap001.png（可查看的截图）
```

---

## 依赖项与前提条件

| 依赖项 | 需要它的工具 | 安装 |
|---|---|---|
| Python ≥ 3.8 | 所有工具 | 系统 Python 或虚拟环境 |
| `esptool` | `flash_all.py`、`flash_factory.py` | `pip install esptool` |
| `pyserial` | `flash_all.py`、`flash_factory.py` | `pip install pyserial` |
| `Pillow` | `generate_font.py`、`snap2png.py` | `pip install pillow` |
| 一款 TTF 等宽字体 | `generate_font.py` | 系统自带或手动下载 |

> **推荐字体**（用于 `generate_font.py`）：Zeh Fernando 制作的 *Perfect DOS VGA 437*（免费，完整覆盖 CP437）。  
> 下载地址：https://www.dafont.com/perfect-dos-vga-437.font  
> 在 8 px 高度的整数倍下效果最佳：`8x16`、`16x32`。

---

## 安装程序目录结构

刷写脚本期望在相对于脚本所在位置的 `installer/` 子目录中放置预先构建好的二进制文件：

```
boards/pibot_pendant_v1_0/Factory/tools/
├── flash_all.py
├── flash_factory.py
├── installer/
│   ├── bootloader.bin     ← custom bootloader (see pibot_pendant_v1_0_bootloader.md)
│   ├── partitions.bin     ← compiled partition table binary
│   └── factory.bin        ← compiled factory app binary
├── generate_font/
│   └── generate_font.py
└── raw2png/
    └── snap2png.py
```

`installer/` 中的二进制文件是构建产物：
- `bootloader.bin` 和 `factory.bin` —— 由 `boards/pibot_pendant_v1_0/Factory/` 内的 `idf.py build` 生成
- `partitions.bin` —— 由 `gen_esp32part.py` 根据项目的 `partitions*.csv` 生成
- 主固件二进制文件 —— 通过 `idf.py build` 从根项目单独构建

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) | 运行在目标设备上的嵌入式工厂应用；这些工具为其刷写固件并提供支持 |
| [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) | `gfx.c` / `ili9341.c` —— 使用 `generate_font.py` 生成的字体；产出 `.raw` 快照，由 `snap2png.py` 解码 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 由 `flash_all.py --recovery` 刷写的自定义 bootloader 二进制文件 |
| [Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | 整个工厂应用系统的深入技术参考 |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 全项目主机工具指南（WebSocket 测试、桥接、模拟器、构建脚本） |
| [guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 构建系统背景：分区表布局、二进制文件路径、变体系统 |
