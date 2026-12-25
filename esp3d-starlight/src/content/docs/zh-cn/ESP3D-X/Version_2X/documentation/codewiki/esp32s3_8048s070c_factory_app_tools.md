---
title: "esp32s3_8048s070c_factory_app_tools"
---

# esp32s3_8048s070c_factory_app_tools

用于 **ESP32-S3 8048S070C** 开发板（800×480，7 英寸电容触摸屏）的生产制造、开发与素材流水线处理的宿主机端 Python 工具。这些脚本运行在开发者的 PC 上——绝不运行在嵌入式设备上——涵盖三个方面：

1. **刷写** —— 通过串口将固件和分区镜像推送到设备。
2. **字体生成** —— 将 TTF 字体编译为位图 C 数组，供出厂应用显示层使用。
3. **快照转换** —— 将运行中的出厂应用生成的 RGB565 原始捕获数据解码为可查看的 PNG 文件。

> **上级模块：** [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md)  
> **其他开发板的等效工具：** [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)

---

## 目录结构

```
boards/esp32s3_8048s070c/Factory/tools/
├── flash_all.py                  # Multi-mode full-device flash utility
├── flash_factory.py              # Single-partition factory flash utility
├── generate_font/
│   └── generate_font.py          # Bitmap font C-source generator
└── raw2png/
    └── snap2png.py               # RGB565 raw → PNG converter
```

---

## 架构概述

```mermaid
graph TD
    subgraph Host["主机 PC（Python）"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph Artifacts["构建 / 二进制产物"]
        BOOT[installer/bootloader.bin]
        PART[installer/partitions.bin]
        FACT[installer/factory.bin]
        FW[firmware.bin]
        CSV[partitions*.csv]
        TTF[TrueType 字体 .ttf]
        RAW[快照 .raw 文件]
    end

    subgraph Device["ESP32-S3 设备"]
        FLASH[(SPI Flash)]
        UART[UART / USB-UART 桥接器]
    end

    subgraph Outputs["生成的输出"]
        CSRC[fontWxH.c / .h]
        PNG[快照 .png]
    end

    FA -- 读取 --> BOOT
    FA -- 读取 --> PART
    FA -- 读取 --> FACT
    FA -- 读取 --> FW
    FA -- 读取偏移自 --> CSV
    FA -- esptool --> UART --> FLASH

    FF -- 读取 --> FACT
    FF -- 读取偏移自 --> CSV
    FF -- esptool --> UART --> FLASH

    GF -- 读取 --> TTF
    GF -- 写入 --> CSRC

    S2P -- 读取 --> RAW
    S2P -- 写入 --> PNG
```

---

## 工具参考

### 1. `flash_all.py` — 多模式刷写工具

#### 用途

统一编排各种刷写场景，从首次开发板启动到固件迭代开发。三种互斥的模式覆盖全部使用场景。

#### 刷写模式

| 标志 | 使用场景 | 写入内容 |
|---|---|---|
| `--recovery` | 首次安装、变砖后恢复 | bootloader + 分区表 + factory app |
| `--full --fw <bin>` | 全新完整安装 | bootloader + 分区表 + factory app + 主固件 |
| `--fw <bin>` | 开发迭代 | 仅主固件 → `app0`，地址 `0x20000` |

#### 刷写地址映射

```
SPI Flash (8 MB layout)
─────────────────────────────────────────────────────────────────
0x001000   bootloader.bin          (44 KB reserved space)
0x00C000   partitions.bin
0x010000   otadata
0x020000   app0   ← --fw / --full target
  ...
0x660000   filesystem partition
0x7A0000   factory.bin  ← offset auto-detected from partitions*.csv
```

> **注意：** 工厂分区偏移量是从工作目录树中找到的第一个匹配的 `partitions*.csv` 动态读取的。硬编码的回退值为 `0x7A0000`（8 MB 布局）。

#### 端口自动检测逻辑

```mermaid
flowchart LR
    Start([开始]) --> Check{--port 已指定？}
    Check -- 是 --> Use[使用指定的端口]
    Check -- 否 --> Scan[list_ports.comports]
    Scan --> Keyword{CP210x / CH340 /\nCH910 / FTDI keyword\nin description?}
    Keyword -- 是 --> First[第一个匹配的端口]
    Keyword -- 否 --> Fallback[列表中的第一个端口]
    First --> Use
    Fallback --> Use
    Use --> Flash[esptool write_flash]
```

#### 关键参数

| 参数 | 默认值 | 描述 |
|---|---|---|
| `--port / -p` | 自动检测 | 串口（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | 刷写波特率 |
| `--fw / --firmware` | — | 主固件二进制文件的路径（使用 `--full` 时必需） |
| `--fw-file` | — | 与 `--full` 一起使用时 `--fw` 的别名 |

#### 用法示例

```bash
# Restore a bricked device (no firmware needed)
python flash_all.py --recovery

# Complete clean install
python flash_all.py --full --fw build/pibot_pendant.bin

# Dev iteration: firmware only
python flash_all.py --fw build/pibot_pendant.bin

# Specify port explicitly
python flash_all.py --recovery --port /dev/ttyUSB0
python flash_all.py --full --fw build/pibot_pendant.bin --port COM3
```

---

### 2. `flash_factory.py` — 工厂分区刷写工具

#### 用途

一个专注于**仅**重新刷写工厂恢复分区的工具。当工厂应用在主固件之外被独立更新时，或需要在不干扰 `app0` 中正在运行的固件的情况下快速刷新恢复镜像时，该工具非常有用。

#### 偏移量发现

按顺序搜索三种 CSV glob 模式：

```
partitions*.csv
boards/*/partitions*.csv
boards/*/*/partitions*.csv
```

解析每一行 CSV，查找 subtype 字段等于 `factory`（不区分大小写）的列，并返回对应的偏移值。

#### 关键参数

| 参数 | 默认值 | 描述 |
|---|---|---|
| `--port / -p` | 自动检测 | 串口 |
| `--bin / -b` | `installer/factory.bin` | 要刷写的二进制文件 |
| `--baud` | `460800` | 刷写波特率 |
| `--offset / -o` | 由 CSV 自动确定 | 手动覆盖分区偏移 |

#### 用法示例

```bash
# Auto-detect everything
python flash_factory.py

# Specify port only
python flash_factory.py --port /dev/ttyUSB0

# Custom binary and offset
python flash_factory.py --bin my_factory.bin --offset 0x7A0000

# Override offset without a custom binary
python flash_factory.py --port COM4 --offset 0x7A0000
```

---

### 3. `generate_font/generate_font.py` — 位图字体生成器

#### 用途

将 TrueType 字体转换为 C 源文件（`fontWxH.c` / `fontWxH.h`），供工厂应用的显示层（`gfx.c`）用于文本渲染。有关这些数组如何被 `gfx_draw_char` 和 `gfx_draw_string` 使用，请参阅 [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md)。

#### 字符覆盖范围

ASCII 可打印范围 **0x20（空格）至 0x7E（波浪号）**——共 95 个字符。不可打印字符在运行时回退为空格字形。

#### 生成流程

```mermaid
flowchart TD
    A([开始：WxH + font.ttf]) --> B[find_best_font_size\n遍历字号 6 到 H+10\n使字形适配 W x H 单元格]
    B --> C[render_font\n逐字符使用 Pillow ImageDraw]
    C --> D[测量全局上升部与下降部\n覆盖全部 95 个字符]
    D --> E[在目标单元格高度内\n对整套字形做垂直居中]
    E --> F[在目标单元格宽度内\n对每个字形做水平居中]
    F --> G[阈值：像素值大于 127\n每像素得到 1 位]
    G --> H[按 MSB 优先打包位\nbytes_per_row = W 除以 8 向上取整]
    H --> I[generate_c_files\nfontWxH.h + fontWxH.c]
    I --> J([完成])
```

#### 输出文件结构

**头文件（`fontWxH.h`）**
```c
#define FONT_WIDTH          W
#define FONT_HEIGHT         H
#define FONT_BYTES_PER_ROW  /* ceil(W / 8) */

const uint8_t *fontWxH_get_glyph(char c);
```

**源文件（`fontWxH.c`）**
```c
static const uint8_t font_data[][bytes_per_glyph] = {
    { 0x00, 0x00, ... },  /* 0x20 ' ' */
    { 0x00, 0x18, ... },  /* 0x21 '!' */
    ...                   /* 0x7E '~' */
};

const uint8_t *fontWxH_get_glyph(char c) {
    if (c < 0x20 || c > 0x7E) return font_data[0];  /* fallback: space */
    return font_data[c - 0x20];
}
```

#### 字形内存占用

| 单元格尺寸 | 字节/行 | 字节/字形 | 总计（95 个字符） |
|---|---|---|---|
| 6×12 | 1 | 12 | 1,140 字节 |
| 8×16 | 1 | 16 | 1,520 字节 |
| 10×20 | 2 | 40 | 3,800 字节 |
| 16×32 | 2 | 64 | 6,080 字节 |

这些尺寸在 ESP32 的 flash 中占用空间很小，并且可以放在 DRAM 中以加快访问速度。

#### 字体发现（不使用 `--font` 标志）

在特定于操作系统的路径中搜索等宽 TTF 字体（DejaVu Sans Mono、Liberation Mono、Menlo、Consolas、Courier New、Lucida Console）。如果未找到，则退出并给出可操作的错误提示。

#### 推荐字体

**Perfect DOS VGA 437**（作者 Zeh Fernando，免费）与出厂界面中使用的 CP437/DOS 外观最为接近。最适合以 8 的倍数使用：`8x16`、`16x32`、`24x48`。  
下载：https://www.dafont.com/perfect-dos-vga-437.font

#### 关键参数

| 位置参数 / 标志 | 说明 |
|---|---|
| `<WxH>` | 单元格尺寸，例如 `8x16`、`10x20`（范围：宽 4–32，高 6–64） |
| `[output_dir]` | `.h` / `.c` 输出文件的目录（默认：`.`） |
| `--font <path.ttf>` | 覆盖字体文件；省略时自动检测系统等宽字体 |

#### 用法示例

```bash
# 8×16 with auto-detected font, output to current directory
python generate_font.py 8x16 .

# 8×16 with CP437 DOS font, output into ./main
python generate_font.py 8x16 ./main --font "Perfect DOS VGA 437.ttf"

# Smaller 6×12 font into ./main
python generate_font.py 6x12 ./main

# Large font with an explicit system path
python generate_font.py 10x20 ./main --font /usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf
```

---

### 4. `raw2png/snap2png.py` — RGB565 快照转换器

#### 用途

解码由运行中的工厂应用捕获的二进制快照文件（[esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) 中的 `gfx_snapshot_begin` / `gfx_snapshot_end` / `snap_write`），并写出标准 PNG 图像。支持单文件与批量转换，便于在工厂测试期间进行可视化质检、文档截图以及界面布局调试。

#### 原始文件格式

```
Offset    Size       Field
───────   ────────   ────────────────────────────────────────────
0         4 bytes    Width  (uint32, little-endian)
4         4 bytes    Height (uint32, little-endian)
8         W×H×2 B    Pixel data (RGB565, row-major, little-endian)
```

#### RGB565 → RGB888 转换

```mermaid
flowchart LR
    IN["16 位 RGB565 像素"] --> R["R5 = bits 15:11\nR8 = R5 shl 3 OR R5 shr 2"]
    IN --> G["G6 = bits 10:5\nG8 = G6 shl 2 OR G6 shr 4"]
    IN --> B["B5 = bits 4:0\nB8 = B5 shl 3 OR B5 shr 2"]
    R --> OUT["PIL RGB tuple\n(R8, G8, B8)"]
    G --> OUT
    B --> OUT
```

`(channel << upshift) | (channel >> downshift)` 公式将高位复制到低位空出的位置上，无需查找表即可得到最接近的 8 位近似值。

#### 关键参数

| 参数 | 说明 |
|---|---|
| `files`（位置参数） | 一个或多个 `.raw` 文件；支持 shell 通配符展开 |
| `-o / --output` | 自定义输出文件名（仅单文件模式） |

#### 输出命名

未使用 `-o` 时，输出文件名与输入文件名相同，仅将扩展名替换为 `.png`（例如 `snap000.raw` → `snap000.png`）。

#### 用法示例

```bash
# Single file
python snap2png.py snap000.raw

# Batch convert all snapshots in current directory
python snap2png.py snap*.raw

# Custom output name (single file only)
python snap2png.py snap000.raw -o screenshot.png
```

---

## 组件交互图

```mermaid
flowchart TD
    subgraph Factory_App["工厂应用 - 设备上"]
        GFX["gfx.c\ngfx_snapshot_begin / end\nsnap_write"]
        SD["sdcard.c\nsdcard_mount / unmount"]
    end

    subgraph Tools["esp32s3_8048s070c_factory_app_tools - 主机"]
        FA[flash_all.py]
        FF[flash_factory.py]
        GF[generate_font.py]
        S2P[snap2png.py]
    end

    subgraph BuildOutput["构建产物"]
        BINS["installer/bootloader.bin\ninstaller/partitions.bin\ninstaller/factory.bin"]
        CSV["partitions*.csv"]
        FNT["fontWxH.c / fontWxH.h"]
    end

    subgraph SnapshotFlow["快照工作流程"]
        RAW["SD 卡上的 snap*.raw"]
        PNG["主机上的 snap*.png"]
    end

    BINS --> FA
    BINS --> FF
    CSV --> FA
    CSV --> FF

    FA -- "esptool 通过 UART" --> Device[(ESP32-S3\nSPI Flash)]
    FF -- "esptool 通过 UART" --> Device

    GF -- 生成 --> FNT
    FNT -- "编译进工厂应用程序" --> Factory_App

    GFX -- "写入原始像素" --> SD --> RAW
    RAW -- "复制到主机" --> S2P
    S2P -- 转换 --> PNG
```

---

## Python 依赖

| 工具 | 包 | 安装 |
|---|---|---|
| `flash_all.py` | `esptool`、`pyserial` | `pip install esptool pyserial` |
| `flash_factory.py` | `esptool`、`pyserial` | `pip install esptool pyserial` |
| `generate_font.py` | `Pillow` | `pip install pillow` |
| `snap2png.py` | `Pillow` | `pip install pillow` |

所有工具都需要 **Python 3.6+**，并且仅在主机上运行 —— 生成字模和转换快照无需 ESP-IDF，也无需连接设备。

---

## 端到端工作流程

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant GF as generate_font.py
    participant Build as idf.py build
    participant FA as flash_all.py
    participant FF as flash_factory.py
    participant S2P as snap2png.py

    Note over Dev,S2P: 开发板初始点亮调试
    Dev->>GF: python generate_font.py 8x16 ./main
    GF-->>Build: font8x16.c / font8x16.h
    Dev->>Build: idf.py build（工厂应用 + 固件）
    Build-->>FA: installer/*.bin + partitions.csv
    Dev->>FA: python flash_all.py --full --fw firmware.bin
    FA-->>Dev: 设备运行工厂应用 + 固件

    Note over Dev,S2P: 仅刷新工厂分区
    Dev->>Build: 仅重新构建工厂应用
    Dev->>FF: python flash_factory.py
    FF-->>Dev: 出厂分区已更新，固件未改动

    Note over Dev,S2P: 快照视觉质检
    Dev->>Dev: 在设备触摸界面上触发快照
    Dev->>S2P: python snap2png.py snap*.raw
    S2P-->>Dev: snap*.png 已就绪，可供检查
```

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) | 父模块 —— 该开发板的完整工厂应用 |
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | 主循环 —— 驱动菜单，触发快照操作 |
| [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | GFX 层 —— 生成 `.raw` 快照文件；使用来自 `generate_font.py` 的字模数组 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | SD 卡 —— `.raw` 快照文件的物理存储介质 |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | BSP —— 主固件使用的板级硬件初始化 |
| [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md) | PiBot Pendant v1.0 开发板的相同工具集 |
| [tools_build_scripts](tools_build_scripts.md) | 项目级资源与构建工具链（作用范围不同） |
