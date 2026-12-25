---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools

## 简介

本模块提供用于 ESP32-S3 ZX3D50CE02S USRC 4832 开发板出厂配置与恢复流程的**上位机 Python 刷写工具**。它包含两个在开发机或生产用 PC 上运行的脚本，通过 USB-UART 与目标设备通信，使用 `esptool` 将固件镜像直接写入 ESP32-S3 的闪存。

这些工具支持三种不同的部署场景：

| 场景 | 脚本 | 说明 |
|----------|--------|-------------|
| **首次配置** | `flash_all.py --recovery` | 写入 bootloader + 分区表 + 出厂恢复应用 |
| **完整刷写** | `flash_all.py --full` | 一次操作写入所有分区 + 主固件 |
| **固件更新（开发）** | `flash_all.py --fw` | 仅将主固件二进制写入 `app0` |
| **出厂重新刷写** | `flash_factory.py` | 仅恢复出厂恢复分区 |

这些工具是**生产流程的入口** —— 在新开发板上或需要恢复时，它们都是最先运行的程序。它们与 [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) 中介绍的出厂恢复应用配合工作，后者提供了这些脚本最初安装的、基于 SD 卡的文件内更新流程。

---

## 本模块在出厂应用层级中的位置

本模块是该开发板整套出厂应用模块族中的一个叶子子模块。

```mermaid
graph TD
    ROOT["esp32s3_zx3d50ce02s_usrc_4832_factory_app<br/>（父级）"]
    DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display<br/>ST7796 i80 驱动 + GFX 层"]
    INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input<br/>按键、编码器、触摸"]
    RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery<br/>恢复菜单、SD 更新、OTA 管理"]
    TOOLS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools<br/>主机端烧录脚本 —— 本模块"]

    ROOT --> DISPLAY
    ROOT --> INPUT
    ROOT --> RECOVERY
    ROOT --> TOOLS

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

刷写工具是其他同级模块所产出内容的**部署机制**。来自显示、输入和恢复子模块的编译后二进制文件会被打包进 `factory.bin`，并由这些脚本写入设备。

---

## 文件结构

```
boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/
├── flash_all.py        # Multi-mode flash: recovery / full / firmware-only
├── flash_factory.py    # Single-purpose: re-flash factory partition only
└── installer/          # Pre-built binaries (populated by build pipeline)
    ├── bootloader.bin
    ├── partitions.bin
    └── factory.bin
```

> **`installer/` 目录**：该目录未提交到仓库。它由构建流水线填充（参见 [esp32s3_zx3d50ce02s_usrc_4832_build.md](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md)），并在调用刷写工具之前完成填充。

---

## 闪存映射

这些脚本写入固定地址，这些地址必须与 `partitions.bin` 中内置的分区表对齐。该布局面向 8 MB 闪存：

```mermaid
block-beta
  columns 1
  block:FLASH["ESP32-S3 Flash（共 8 MB）"]
    A["0x0000 - 0x0FFF  (4 KB)  ROM / 保留区"]
    B["0x1000 - 0xBFFF  (44 KB)  二级引导程序  ← bootloader.bin"]
    C["0xC000 - 0x1FFFF  (80 KB)  分区表 + OTA 数据  ← partitions.bin"]
    D["0x20000 - 0x65FFFF  (~6 MB)  app0 主固件  ← firmware.bin"]
    E["0x660000 - 0x76FFFF  (~1 MB)  Flash 文件系统 / LittleFS"]
    F["0x770000 - 0x7FFFFF  (~576 KB)  出厂恢复应用  ← factory.bin  （偏移自动检测）"]
  end
```

### 地址常量（`flash_all.py`）

| 常量 | 值 | 目标 |
|----------|-------|--------|
| `BOOTLOADER_OFFSET` | `0x1000` | 二级引导程序 |
| `PARTITIONS_OFFSET` | `0xC000` | 分区表（位于引导程序之上 44 KB 处） |
| `APP0_OFFSET` | `0x20000` | 主应用程序（`app0` OTA 槽位） |
| 出厂偏移量 | 从 CSV 自动检测 | 出厂恢复分区（8 MB 时默认为 `0x7A0000`） |

出厂分区偏移量**并非硬编码** —— 两个脚本都会在运行时解析项目的 `partitions*.csv` 文件来定位正确的地址，因此这些工具能够适应不同开发板变体的布局变化。

---

## 脚本架构

### `flash_all.py` — 多模式刷写工具

#### 功能分解

```mermaid
graph TD
    MAIN["main()"]

    MAIN -->|解析参数| AP["argparse\n--recovery / --full / --fw\n--port / --baud / --fw-file"]
    MAIN -->|没有 --port| FP["find_esp32_port()\n自动检测，使用\nserial.tools.list_ports"]
    MAIN -->|--recovery 或 --full| FFO["find_factory_offset()\n解析 partitions*.csv\n查找 factory 子类型"]
    MAIN -->|校验每个二进制文件| CF["check_file(path, name)\n断言存在 + 打印大小"]
    MAIN -->|组装文件列表| FL["根据所选模式\n构建 (offset, path)\n元组列表"]
    MAIN -->|执行| FLASH["flash(port, baud, files)\n通过 subprocess 调用 esptool"]

    FLASH -->|"成功"| OK["打印成功 + exit 0"]
    FLASH -->|"CalledProcessError"| ERR["打印错误 + exit 1"]
    FLASH -->|"FileNotFoundError"| NOESP["未安装 esptool\n打印 pip install 提示 + 退出"]

    style MAIN fill:#e8f4fd,stroke:#2196F3
    style FLASH fill:#e8f4fd,stroke:#2196F3
```

#### 运行模式判定流程

```mermaid
flowchart TD
    START([启动 flash_all.py]) --> PARSE[解析 CLI 参数]
    PARSE --> PORT{--port\n已指定？}
    PORT -->|否| AUTOPORT[find_esp32_port\n自动检测 USB-UART]
    PORT -->|是| USEPORT[使用指定端口]
    AUTOPORT --> PORTOK{找到端口？}
    PORTOK -->|否| EXIT1([exit 1 - 未检测到端口])
    PORTOK -->|是| USEPORT

    USEPORT --> MODE{模式？}

    MODE -->|--recovery| RECOV["加载：\nbootloader.bin\npartitions.bin\nfactory.bin"]
    MODE -->|--full| FULL["加载：\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    MODE -->|--fw FILE| FW["加载：\n仅 firmware.bin"]

    RECOV --> OFFSET[find_factory_offset\n解析 partitions*.csv]
    FULL --> OFFSET

    OFFSET --> CHECK[check_file 检查每个二进制文件]
    FW --> CHECK

    CHECK --> VALID{所有文件\n都存在？}
    VALID -->|否| EXIT2([exit 1 - 缺少文件])
    VALID -->|是| FLASHCMD["flash()\nesptool write_flash\n偏移 二进制 ..."]

    FLASHCMD --> RESULT{esptool\n结果？}
    RESULT -->|成功| SUCCESS([烧写成功 - exit 0])
    RESULT -->|错误| EXIT3([exit 1 - 烧写失败])
```

#### `flash()` — esptool 调用

`flash()` 函数会构造并执行以下实际命令：

```sh
python -m esptool \
    --chip esp32 \
    --port <port> \
    --baud 460800 \
    --before default_reset \
    --after hard_reset \
    write_flash \
    <offset1> <binary1> [<offset2> <binary2> ...]
```

> **⚠️ 芯片参数说明**：`flash_all.py` 传入 `--chip esp32`。对于 ESP32-S3 目标，严格来说正确的值是 `--chip esp32s3`。较新版本的 `esptool` 无论该标志如何都会自动检测芯片，但为严格正确起见，建议显式传入 `esp32s3`。`flash_factory.py` 完全省略 `--chip`，依赖 esptool 的自动检测。

---

### `flash_factory.py` — 工厂分区重新刷写工具

一个更简单的单一用途脚本，仅用于恢复工厂恢复分区。当恢复应用已损坏，或需要在不重新配置整个设备的情况下更新它时，该脚本会很有用。

#### 函数分解

```mermaid
graph TD
    MAIN2["main()"]

    MAIN2 -->|"解析参数"| AP2["argparse\n--port / --bin / --baud / --offset"]
    MAIN2 -->|"校验二进制文件"| CHECK2["os.path.isfile(args.bin)\n检查 installer/factory.bin"]
    MAIN2 -->|"无 --offset"| FFO2["find_factory_offset()\n搜索多种 CSV 模式"]
    MAIN2 -->|"无 --port"| FP2["find_esp32_port()\n自动检测端口"]
    MAIN2 -->|"执行"| CMD2["subprocess.run esptool\nwrite_flash offset factory.bin"]

    FFO2 --> PATTERNS["搜索模式：\npartitions*.csv\nboards/*/partitions*.csv\nboards/*/*/partitions*.csv"]
    PATTERNS --> PARSE2["解析 CSV 行\n查找 subtype == 'factory'\n返回偏移量字符串"]

    style MAIN2 fill:#e8f4fd,stroke:#2196F3
```

#### 与 `flash_all.py` 的主要区别

| 特性 | `flash_all.py` | `flash_factory.py` |
|---------|----------------|-------------------|
| **模式** | `--recovery` / `--full` / `--fw` | 单一模式（仅工厂模式） |
| **芯片标志** | `--chip esp32`（硬编码） | 无（esptool 自动检测） |
| **复位序列** | `--before default_reset --after hard_reset` | 未指定（esptool 默认值） |
| **手动偏移** | 不支持 | 支持 `--offset` 覆盖 |
| **CSV 搜索深度** | 2 级 glob | 3 级 glob（搜索范围更广） |
| **多文件** | 支持 N 组偏移+二进制文件对 | 仅支持单个文件 |
| **回退偏移** | 返回 `0x7A0000` | 返回 `None` → 以错误退出 |

---

## 端口自动检测

两个脚本共用相同的 `find_esp32_port()` 逻辑来发现设备的串口：

```mermaid
flowchart LR
    LIST["serial.tools.list_ports\n.comports()"] --> SCAN["扫描每个端口的\n描述 + 制造商"]
    SCAN --> MATCH{"匹配任意\n关键字？"}

    MATCH -->|"CP210x"| RET[返回 port.device]
    MATCH -->|"CH340"| RET
    MATCH -->|"CH910x"| RET
    MATCH -->|"FTDI"| RET
    MATCH -->|"USB Serial"| RET
    MATCH -->|"USB-SERIAL"| RET
    MATCH -->|无关键字匹配| FALLBACK["返回第一个\n可用端口"]
    FALLBACK --> NONE{有可用端口\n吗？}
    NONE -->|无| NULL[返回 None - exit 1]
    NONE -->|是| RET
```

关键字列表涵盖了 ESP32 开发板上最常见的 USB 转串口桥接芯片。匹配不区分大小写，并作用于 `port.description` 与 `port.manufacturer` 拼接后的字符串。

---

## 工厂偏移量发现

两个脚本都会在运行时解析 CSV 分区表，以确定工厂分区的闪存地址。CSV 格式遵循 ESP-IDF 的标准分区表结构：

```csv
# Name,   Type, SubType,  Offset,   Size,    Flags
factory,   app,  factory, 0x7A0000, 0x60000,
```

解析器会跳过注释行（`#`）和空行，按逗号分割，并匹配 `SubType == "factory"`（不区分大小写）。如果找不到 CSV，`flash_all.py` 会回退到 `0x7A0000`（8 MB 闪存布局的默认值）。`flash_factory.py` 没有回退值，会以错误退出，此时需要手动提供 `--offset`。

```mermaid
flowchart TD
    GLOB["glob(pattern)"] --> FILES["遍历匹配的\nCSV 文件"]
    FILES --> READLINE["读取每一行"]
    READLINE --> SKIP{"注释 '#'\n或空行？"}
    SKIP -->|是| READLINE
    SKIP -->|否| SPLIT["按逗号分割\nparts[0..n]"]
    SPLIT --> MATCH3{"parts[2] ==\n'factory'？"}
    MATCH3 -->|否| READLINE
    MATCH3 -->|是| RETURN["返回 parts[3]\n偏移字符串"]
    RETURN --> DONE([找到偏移量])
    FILES -->|遍历完毕| DEFAULT["flash_all.py: return '0x7A0000'\nflash_factory.py: return None - exit"]
```

---

## 外部依赖

```mermaid
graph LR
    SCRIPTS["flash_all.py\nflash_factory.py"]

    SCRIPTS -->|"pip install"| ESPTOOL["esptool\nEspressif 烧录工具"]
    SCRIPTS -->|"pip install"| PYSERIAL["pyserial\nserial.tools.list_ports"]
    SCRIPTS -->|"标准库"| STDLIB["argparse · glob · os\nsys · subprocess · csv"]

    ESPTOOL -->|"USB-UART"| DEVICE["ESP32-S3\n目标设备"]
    SCRIPTS -->|"读取"| CSV["partitions*.csv\n分区表布局"]
    SCRIPTS -->|"读取"| INSTALLER["installer/\nbootloader.bin\npartitions.bin\nfactory.bin"]
```

**安装运行时依赖：**

```sh
pip install esptool pyserial
```

两个包都必须在运行脚本所用的 Python 环境中可用。`esptool` 是作为 Python 模块调用的（`python -m esptool`），而不是直接作为 shell 命令调用，这样可以确保始终使用当前虚拟环境中的版本。

---

## 用法参考

### `flash_all.py`

```sh
# First-time board provisioning (recovery mode)
python flash_all.py --recovery

# Provisioning with an explicit port
python flash_all.py --recovery --port COM3           # Windows
python flash_all.py --recovery --port /dev/ttyUSB0   # Linux/macOS

# Full flash: recovery partitions + main firmware in one pass
python flash_all.py --full --fw path/to/firmware.bin
python flash_all.py --full --fw-file path/to/firmware.bin   # alternate flag

# Development: update main firmware only (leaves factory app intact)
python flash_all.py --fw path/to/firmware.bin

# Custom baud rate
python flash_all.py --recovery --port /dev/ttyUSB0 --baud 115200
```

### `flash_factory.py`

```sh
# Auto-detect port and offset from CSV
python flash_factory.py

# Specify port only
python flash_factory.py --port COM3

# Custom binary path
python flash_factory.py --port /dev/ttyUSB0 --bin my_factory.bin

# Manual offset override (skip CSV parsing)
python flash_factory.py --offset 0x7A0000

# Custom baud rate
python flash_factory.py --port COM3 --baud 115200
```

### 参数参考

**`flash_all.py`**

| 参数 | 默认值 | 描述 |
|----------|---------|-------------|
| `--recovery` | — | 模式：刷写 bootloader + 分区 + factory |
| `--full` | — | 模式：刷写全部内容，包括固件 |
| `--fw FILE` / `--firmware FILE` | — | 模式：仅将固件刷写到 `app0` |
| `--fw-file FILE` | — | 固件二进制文件路径（与 `--full` 配合使用） |
| `--port` / `-p` | 自动检测 | 串口 |
| `--baud` | `460800` | 波特率 |

**`flash_factory.py`**

| 参数 | 默认值 | 描述 |
|----------|---------|-------------|
| `--port` / `-p` | 自动检测 | 串口 |
| `--bin` / `-b` | `installer/factory.bin` | factory 二进制文件路径 |
| `--baud` | `460800` | 波特率 |
| `--offset` / `-o` | 从 CSV 自动检测 | factory 分区的刷写偏移地址 |

---

## 完整配置流程

下面的时序图展示了刷写工具如何融入新开发板的端到端配置流程：

```mermaid
sequenceDiagram
    participant PC as 开发 PC
    participant TOOL as flash_all.py
    participant ESP as ESP32-S3 设备
    participant FLASH as SPI 闪存

    Note over PC: 构建流程生成：<br/>bootloader.bin、partitions.bin、<br/>factory.bin → installer/

    PC->>TOOL: python flash_all.py --recovery

    TOOL->>TOOL: find_esp32_port() - 自动检测
    TOOL->>TOOL: find_factory_offset() - 解析 CSV
    TOOL->>TOOL: check_file() × 3 - 校验二进制文件

    TOOL->>ESP: esptool --before default_reset（进入下载模式）
    TOOL->>FLASH: 写入 0x1000 ← bootloader.bin
    TOOL->>FLASH: 写入 0xC000 ← partitions.bin
    TOOL->>FLASH: 写入 0x7A0000 ← factory.bin
    TOOL->>ESP: --after hard_reset（启动到出厂应用）

    ESP->>ESP: 启动 → 出厂恢复应用开始运行
    Note over ESP: 屏幕上提供菜单：<br/>SD 更新、OTA 启动选择

    Note over PC: 之后：部署主固件
    PC->>TOOL: python flash_all.py --fw firmware.bin
    TOOL->>FLASH: 写入 0x20000 ← firmware.bin
    TOOL->>ESP: hard_reset → 启动主固件
```

## 跨开发板通用模式

本模块遵循项目中所有开发板通用的一种相同模式。同样的双脚本结构（`flash_all.py` + `flash_factory.py`）出现在：

- [`factory_tools.md`](factory_tools.md) —— 涵盖 `esp32_2432s028r`、`esp32_3248s035c/r`、`esp32s3_4827s043c`、`esp32s3_8048s043c/050c/070c`、`esp32s3_8048_touch_lcd_7`
- [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) —— PiBot Pendant V1.0 变体
- [`esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md`](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) —— BZM TFT35 GT911 变体

各开发板之间的差异仅限于分区布局（CSV）以及由此产生的 factory 分区偏移量——除此之外，脚本逻辑在所有开发板上完全相同。对刷写工具模式的任何修复或增强，都应在所有开发板上保持一致地应用。

---

## 另请参阅

| 文档 | 关系 |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 父模块——factory app 完整概述 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) | 这些脚本所安装的 factory app 二进制文件 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | factory app 中使用的 ST7796 i80 显示驱动 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | factory app 中使用的按键、编码器和触摸输入 |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 开发板支持包——硬件引脚定义与 LVGL 集成 |
| [`factory_tools.md`](factory_tools.md) | 项目中所有其他开发板采用的相同刷写工具模式 |
