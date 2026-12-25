---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — 工厂应用工具"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — 工厂应用工具

## 简介

本模块介绍随 ESP32-S3 ZX3D50CE02S USRC 4832 开发板的工厂应用一同提供的**主机端 Python 工具**。所有脚本都在开发用 PC 上运行（而不是在设备上运行），覆盖完整的生产与开发流程：刷写固件、生成内嵌位图字体，以及把设备上的屏幕快照转换为可查看的 PNG 图像。

这四个工具位于：

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py               # Multi-mode flash orchestrator
├── flash_factory.py           # Single-partition factory flash
├── generate_font/
│   └── generate_font.py       # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py            # RGB565 snapshot → PNG converter
```

它们是对 [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 中所述工厂固件的补充，并且在结构上与仓库中其他所有开发板随附的工具完全一致（例如 `pibot_pendant_v1_0`、`esp32s3_8048s070c`、`esp32s3_hmi43v3`）。

---

## 架构概述

```mermaid
graph TD
    subgraph "主机电脑"
        FA["flash_all.py\n（多模式烧写）"]
        FF["flash_factory.py\n（仅工厂分区）"]
        GF["generate_font.py\n（位图字体生成器）"]
        S2P["snap2png.py\n（RGB565 → PNG）"]
    end

    subgraph "依赖项"
        ESP["esptool\n（pip install esptool）"]
        PIL["Pillow / PIL\n（pip install Pillow）"]
        SER["pyserial\n（serial.tools.list_ports）"]
        CSV["partitions*.csv\n（分区表）"]
    end

    subgraph "目标设备（ESP32-S3）"
        BL["引导程序\n0x1000"]
        PT["分区表\n0xC000"]
        APP0["app0 / 固件\n0x20000"]
        FACT["出厂分区\n（自动检测的偏移量）"]
    end

    subgraph 输出产物
        CNH["fontWxH.c / .h\n（已嵌入固件）"]
        PNG["snap000.png …\n（视觉检查）"]
    end

    FA --> ESP
    FA --> SER
    FA --> CSV
    FF --> ESP
    FF --> SER
    FF --> CSV
    GF --> PIL
    S2P --> PIL

    FA -->|"write_flash"| BL
    FA -->|"write_flash"| PT
    FA -->|"write_flash"| FACT
    FA -->|"write_flash"| APP0
    FF -->|"write_flash"| FACT
    GF --> CNH
    S2P --> PNG
```

---

## 组件详情

### 1. `flash_all.py` — 多模式刷写编排器

主要的刷写入口。它涵盖三种互斥模式，支持从首次生产设置到日常固件迭代的全部场景。

#### 模式

| 标志 | 写入设备的内容 |
|------|-----------------|
| `--recovery` | 引导程序 + 分区表 + 出厂应用 |
| `--full --fw <bin>` | 引导程序 + 分区表 + 出厂应用 + 固件 |
| `--fw <bin>` | 仅固件 → `app0`，地址 `0x20000` |

#### 刷写地址映射

```
0x00000  ┌─────────────────────┐
0x01000  │   Bootloader        │  ← BOOTLOADER_OFFSET
         │                     │
0x0C000  ├─────────────────────┤
         │   Partition Table   │  ← PARTITIONS_OFFSET
0x20000  ├─────────────────────┤
         │   app0 (firmware)   │  ← APP0_OFFSET
         │                     │
         │       …             │
  auto   ├─────────────────────┤
         │   Factory App       │  ← from partitions*.csv
         └─────────────────────┘
```

出厂分区的偏移量**不是硬编码的**：`find_factory_offset()` 会相对于工作目录扫描 `partitions*.csv` 文件，并提取 `factory` 子类型所在的行；如果未找到 CSV 文件，则回退到 `0x7A0000`（8 MB 布局的默认值）。

#### 端口自动检测

`find_esp32_port()` 通过 `serial.tools.list_ports` 查询所有可用的 COM/串口，并与已知的 ESP32 USB-UART 芯片组关键字（`CP210x`、`CH340`、`CH910x`、`FTDI`）进行匹配。选择第一个匹配的端口；如果没有匹配的端口，则作为最后手段使用字典序最靠前的可用端口。

#### 执行流程

```mermaid
flowchart TD
    A([开始]) --> B{解析参数}
    B -->|--recovery| C[收集:\nbootloader\npartitions\nfactory]
    B -->|--full + --fw| D[收集:\nbootloader\npartitions\nfactory\nfirmware]
    B -->|--fw FILE| E[收集:\n仅 firmware]

    C --> F[从 CSV 获取 find_factory_offset]
    D --> F
    F --> G[find_esp32_port 自动检测]
    E --> G

    G --> H{check_file\n逐个检查二进制文件}
    H -->|缺失| X([退出 1])
    H -->|全部 OK| I[通过 esptool 子进程烧写]
    I -->|成功| Z([完成])
    I -->|CalledProcessError| X
    I -->|FileNotFoundError esptool| X
```

#### 用法示例

```bash
# First-time production setup
python flash_all.py --recovery

# Specify port explicitly
python flash_all.py --recovery --port COM3

# Complete flash (production + firmware)
python flash_all.py --full --fw build/pibot_pendant.bin

# Development iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin
```

---

### 2. `flash_factory.py` — 工厂分区刷写

一个专用脚本，用于**仅**更新已配置设备上的工厂恢复分区。当生产固件已更新、需要全新的工厂镜像而不影响闪存其余部分时，这个脚本非常有用。

它与 `flash_all.py` 共用相同的 `find_factory_offset()` 和 `find_esp32_port()` 逻辑，并通过 `subprocess` 直接调用 `esptool`。

#### 执行流程

```mermaid
flowchart TD
    A([开始]) --> B{检查二进制文件\n是否存在}
    B -->|缺失| X([退出 1])
    B -->|已找到| C{已提供偏移量\n还是自动检测？}
    C -->|已给出 --offset| D[使用手动偏移量]
    C -->|自动检测| E[find_factory_offset\n扫描 CSV 文件]
    E -->|已找到| D
    E -->|未找到| X
    D --> F{提供了端口\n还是自动检测？}
    F -->|--port 已指定| G[使用提供的端口]
    F -->|自动检测| H[find_esp32_port]
    H -->|已找到| G
    H -->|未找到| X
    G --> I[esptool write_flash\n偏移量 + 二进制文件]
    I -->|成功| Z([完成])
    I -->|错误| X
```

#### 用法示例

```bash
# Auto-detect everything
python flash_factory.py

# Specify port
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and manual offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

---

### 3. `generate_font/generate_font.py` — 位图字体生成器

生成**每像素 1 位的位图字体**，输出为可直接编译的 C 源文件（`.c` + `.h`），以便嵌入工厂固件。这就是工厂应用的原始显示层所使用的字体（参见 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)）。

#### 字体格式

- **覆盖范围**：ASCII 可打印字符范围 `0x20`（空格）到 `0x7E`（波浪号）——共 95 个字符
- **编码**：每像素 1 位，MSB = 最左侧像素，每行打包为 `(width + 7) / 8` 字节
- **存储**：闪存中共占用 `bytes_per_row × height × 95` 字节

```
Glyph layout for 8×16 font:
  byte 0: row 0, pixels 7-0
  byte 1: row 1, pixels 7-0
  …
  byte 15: row 15, pixels 7-0

Access: font8x16_get_glyph('A')  → const uint8_t* (16 bytes)
```

#### 渲染管线

```mermaid
flowchart LR
    A[TTF 字体\n或系统字体] --> B[Pillow\nImageFont.truetype]
    B --> C[查找最佳\n字号\n以适配 WxH]
    C --> D[测量所有\n字形度量]
    D --> E[计算全局\ny_offset\n以保持基线一致]
    E --> F[将每个\nASCII 字符\n渲染为灰度图像]
    F --> G[以 127 为阈值\n→ 1 位位图]
    G --> H[打包位\nMSB 优先\n每行字节]
    H --> I[fontWxH.c\nfontWxH.h]
```

#### 垂直对齐算法

生成器不会独立对齐每个字形（那样会造成视觉上的不一致），而是：
1. 扫描所有字符，找出全局的 `max_top`（最高的上升部）和 `max_bottom`（最低的下降部）。
2. 计算单一的 `y_offset`，使整个字形集在目标单元格高度内垂直居中。
3. 对全部 95 个字符使用同一个偏移量，确保渲染出的字体基线一致。

#### 字体搜索优先级

1. `--font path/to/font.ttf`（显式指定）
2. 按以下顺序搜索系统等宽字体：
   - Linux：DejaVu Sans Mono、Liberation Mono
   - macOS：Menlo、Monaco、Courier New
   - Windows：Consolas、Courier New、Lucida Console

#### 生成的 API

```c
/* fontWxH.h */
#define FONT_WIDTH           W
#define FONT_HEIGHT          H
#define FONT_BYTES_PER_ROW   ((W + 7) / 8)

const uint8_t *fontWxH_get_glyph(char c);
/* Returns FONT_BYTES_PER_ROW * FONT_HEIGHT bytes.
   Characters outside 0x20-0x7E return the space glyph. */
```

#### 用法示例

```bash
# 8×16 font, output to current directory
python generate_font.py 8x16 .

# 8×16 with DOS-style CP437 font
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# 6×12 compact font
python generate_font.py 6x12 ./main

# 10×20 larger font with custom TTF
python generate_font.py 10x20 ./main --font /path/to/MyFont.ttf
```

#### 刷写用量参考

| 尺寸 | 字节/字形 | 总计（95 个字符） |
|------|-------------|------------------|
| 6×12 | 12 | 1,140 字节 |
| 8×16 | 16 | 1,520 字节 |
| 10×20 | 30 | 2,850 字节 |
| 12×24 | 36 | 3,420 字节 |

---

### 4. `raw2png/snap2png.py` — RGB565 快照转换器

将工厂应用捕获的原始显示快照（参见 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_display](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) 中的 `gfx_snapshot_begin` / `gfx_snapshot_end`）转换为标准 PNG 图像，便于目视检查和调试。

#### 原始文件格式

```
Offset  Size  Description
──────  ────  ─────────────────────────────────────
0x00    4     Width  (uint32_t, little-endian)
0x04    4     Height (uint32_t, little-endian)
0x08    W×H×2 Raw RGB565 pixels, row-major order
```

#### RGB565 → RGB888 转换

```
RGB565 bit layout:  RRRRR GGGGGG BBBBB

R8 = (R5 << 3) | (R5 >> 2)   — scale 0-31 → 0-255
G8 = (G6 << 2) | (G6 >> 4)   — scale 0-63 → 0-255
B8 = (B5 << 3) | (B5 >> 2)   — scale 0-31 → 0-255
```

位扩展会把最高有效位复制到腾出的低位中，从而在整个 8 位范围内实现精确的亮度缩放。

#### 转换流程

```mermaid
flowchart LR
    A[snap000.raw\n…snapNNN.raw] --> B[读取 8 字节头部\n宽度 × 高度]
    B --> C[读取 W×H×2 字节\n像素数据]
    C --> D[对每个像素：\nRGB565 → RGB888]
    D --> E[PIL Image.new RGB\n逐个设置像素]
    E --> F[img.save .png]
    F --> G[snap000.png\n…snapNNN.png]
```

#### 用法示例

```bash
# Convert single file (output: snap000.png)
python snap2png.py snap000.raw

# Convert all raw files in directory
python snap2png.py snap*.raw

# Convert single file with custom output name
python snap2png.py snap000.raw -o screenshot.png

# Process specific range
python snap2png.py snap00?.raw
```

---

## 模块依赖

```mermaid
graph LR
    subgraph "本模块 - 工厂工具"
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font.py"]
        S2P["snap2png.py"]
    end

    subgraph "Python 包（pip）"
        ESP["esptool"]
        PIL["Pillow"]
        PSer["pyserial"]
    end

    subgraph "文件输入"
        CSV["partitions*.csv"]
        INST["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
        RAW["*.raw 快照\n（来自设备）"]
        TTF["*.ttf 字体文件\n（可选）"]
    end

    subgraph "同级模块"
        DISP["[显示模块]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display"]
        STOR["[存储模块]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_storage"]
        MAIN["[主模块]\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_main"]
    end

    FA --> ESP
    FA --> PSer
    FA --> CSV
    FA --> INST
    FF --> ESP
    FF --> PSer
    FF --> CSV
    GF --> PIL
    GF --> TTF
    S2P --> PIL
    S2P --> RAW

    DISP -.->|"gfx_snapshot_begin/end\n生成 .raw 文件"| S2P
    DISP -.->|"使用由……生成的字体数据"| GF
    STOR -.->|"SD 卡存储 .raw\n快照"| S2P
    MAIN -.->|"出厂固件\n由……刷写"| FA
```

---

## 工作流集成

### 生产 / 首次刷写

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant Script as flash_all.py
    participant Tool as esptool
    participant Board as ESP32-S3 开发板

    Dev->>Script: python flash_all.py --recovery
    Script->>Script: find_factory_offset() → 扫描 CSV
    Script->>Script: find_esp32_port() → 扫描 USB 端口
    Script->>Script: check_file() × 3（bootloader、partitions、factory）
    Script->>Tool: esptool write_flash\n0x1000 bootloader.bin\n0xC000 partitions.bin\n<offset> factory.bin
    Tool->>Board: 擦除 + 烧写闪存扇区
    Board-->>Tool: ACK
    Tool-->>Script: exit 0
    Script-->>Dev: 烧写成功！
```

### 固件开发周期

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant Build as idf.py build
    participant Script as flash_all.py
    participant Board as ESP32-S3 开发板

    Dev->>Build: idf.py build
    Build-->>Dev: build/app.bin
    Dev->>Script: python flash_all.py --fw build/app.bin
    Script->>Script: find_esp32_port()
    Script->>Script: check_file(app.bin)
    Script->>Board: esptool write_flash 0x20000 app.bin
    Board-->>Script: 完成
    Script-->>Dev: 烧录成功！
```

### 快照调试工作流

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant Board as ESP32-S3 开发板
    participant SD as SD 卡
    participant Script as snap2png.py

    note over Board: Factory 应用运行中\n由菜单触发快照
    Board->>SD: 写入 snap000.raw\n（4B 宽度 + 4B 高度 + RGB565 像素）
    Dev->>SD: 将 snap*.raw 复制到 PC
    Dev->>Script: python snap2png.py snap*.raw
    Script->>Script: 解析文件头 → W×H
    Script->>Script: 逐像素将 RGB565 转换为 RGB888
    Script-->>Dev: snap000.png …（可直接查看的图像）
```

### 字体生成工作流

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant Script as generate_font.py
    participant Firmware as 出厂固件（gfx.c）

    Dev->>Script: python generate_font.py 8x16 ./main
    Script->>Script: 查找系统等宽字体
    Script->>Script: find_best_font_size() → 磅值字号
    Script->>Script: 计算全局 y_offset（基线对齐）
    Script->>Script: 将 95 个 ASCII 字形渲染为\n1 位位图
    Script-->>Dev: font8x16.c + font8x16.h
    Dev->>Firmware: 在 gfx.c 中包含 font8x16.h\n调用 font8x16_get_glyph(c)
    Firmware->>Firmware: 使用位图数据渲染文本
```

---

## 跨开发板适用性

该工具模块在实践中是**与开发板无关**的。每一块开发板的工厂工具目录中都存在完全相同的脚本（相同的函数、相同的逻辑）：

| 开发板 | 工具模块 |
|-------|-------------|
| pibot_pendant_v1_0 | `pibot_pendant_v1_0_factory_app_tools` |
| esp32s3_8048s070c | `esp32s3_8048s070c_factory_app_tools` |
| esp32s3_bzm_tft35_gt911 | `esp32s3_bzm_tft35_gt911_factory_app_tools` |
| esp32s3_hmi43v3 | `esp32s3_hmi43v3_factory_app_tools` |
| esp32s3_zx3d50ce02s_usrc_4832 | **本模块** |

唯一与开发板相关的元素是**工厂分区偏移**，它始终在运行时从该开发板的 `partitions*.csv` 中推导得出——无需硬编码。

---

## 前提条件

在运行任何工具之前，请先安装所有必需的 Python 包：

```bash
pip install esptool pillow pyserial
```

| 软件包 | 使用者 | 用途 |
|---------|---------|---------|
| `esptool` | `flash_all.py`、`flash_factory.py` | ESP32 固件刷写 |
| `Pillow` | `generate_font.py`、`snap2png.py` | 图像/字体渲染 |
| `pyserial` | `flash_all.py`、`flash_factory.py` | 串口枚举 |

---

## 相关文档

- [工厂应用（父模块）](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) — 工厂应用的整体结构
- [显示子系统](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — `gfx.c` 的快照捕获与字体渲染（`generate_font.py` 输出的使用者，`.raw` 文件的生成者）
- [存储子系统](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) — 用于获取 `.raw` 快照的 SD 卡挂载/卸载
- [主应用](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) — 菜单、SD 更新操作以及快照编排
- [构建与开发工具](Build_and_Development_Tools.md) — 面向主固件的主机端资源生成工具（`generate_resources.py`、`png_to_lvgl_c.py` 等）
