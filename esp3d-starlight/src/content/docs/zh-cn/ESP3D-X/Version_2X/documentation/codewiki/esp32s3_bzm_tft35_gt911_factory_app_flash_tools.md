---
title: "ESP32-S3 BZM TFT35 GT911 — 出厂应用刷写工具"
---

# ESP32-S3 BZM TFT35 GT911 — 出厂应用刷写工具

**esp32s3_bzm_tft35_gt911** 出厂应用的 flash-tools 子模块。  
两个 Python 脚本负责该开发板所有生产与开发刷写流程：一个功能齐全的多模式编排器（`flash_all.py`）和一个专注于单一分区的工具（`flash_factory.py`）。

---

## 目录

1. [用途与范围](#1-用途与范围)
2. [模块架构](#2-模块架构)
3. [脚本参考](#3-脚本参考)
   - 3.1 [`flash_all.py` — 多模式编排器](#31-flash_allpy--多模式编排器)
   - 3.2 [`flash_factory.py` — 出厂分区工具](#32-flash_factorypy--工厂分区工具)
4. [刷写模式参考](#4-刷写模式参考)
5. [ESP32-S3 Flash 存储器布局](#5-esp32-s3-flash-存储器布局)
6. [端口与偏移自动检测](#6-端口与偏移量自动检测)
7. [数据流](#7-数据流)
8. [依赖项](#8-依赖项)
9. [用法示例](#9-用法示例)
10. [跨开发板一致性](#10-跨开发板一致性)
11. [相关模块](#11-相关模块)

---

## 1. 用途与范围

flash-tools 子模块提供在生产和固件开发过程中使用的上位机 Python 脚本，用于通过 USB-UART 对 **ESP32-S3 BZM TFT35 GT911** 开发板进行烧录。

这两个脚本覆盖三个不同的生命周期阶段：

| 阶段 | 脚本 | 写入 flash 的内容 |
|---|---|---|
| **初始配置** | `flash_all.py --recovery` | 自定义 bootloader + 分区表 + 出厂恢复应用 |
| **完整重新刷写** | `flash_all.py --full --fw <bin>` | Bootloader + 分区表 + 出厂恢复应用 + 主固件 |
| **固件更新（开发）** | `flash_all.py --fw <bin>` | 仅主固件二进制文件（app0 槽位） |
| **仅出厂分区重新刷写** | `flash_factory.py` | 仅出厂恢复分区 |

两个脚本都依赖 **esptool**（以 `python -m esptool` 方式调用），并在可能的情况下自动检测串口和出厂分区偏移，在常见场景下无需手工构造命令。

---

## 2. 模块架构

### 2.1 在出厂应用模块树中的位置

```mermaid
graph TD
    FAP["esp32s3_bzm_tft35_gt911_factory_app<br/>（父模块）"]

    FAP --> DISP["esp32s3_bzm_tft35_gt911_factory_app_display<br/>ST7796 驱动 · GFX 渲染器"]
    FAP --> INPUT["esp32s3_bzm_tft35_gt911_factory_app_input<br/>按键 · 编码器 · GT911 触摸"]
    FAP --> REC["esp32s3_bzm_tft35_gt911_factory_app_recovery<br/>恢复界面 · OTA 还原 · SD 更新"]
    FAP --> TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools<br/>flash_all.py · flash_factory.py"]

    BUILD["esp32s3_bzm_tft35_gt911_build<br/>build_one.py · common.py · variants.py"]
    BSP["esp32s3_bzm_tft35_gt911_bsp<br/>board_init · LVGL 刷新 · 触摸回调"]

    BUILD --> FAP
    BSP --> FAP

    style TOOLS fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

### 2.2 组件关系

```mermaid
graph LR
    subgraph HOST ["上位机（Python 3）"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        CSV["partitions*.csv"]
        BOOT["installer/bootloader.bin"]
        PART["installer/partitions.bin"]
        FACT["installer/factory.bin"]
        FW["firmware.bin"]
    end

    subgraph TOOLS_LIB ["Python 库"]
        ESPTOOL["esptool (pip)"]
        SERIAL["pyserial"]
    end

    subgraph TARGET ["ESP32-S3 闪存（8 MB）"]
        F_BOOT["0x001000 - 引导程序"]
        F_PART["0x00C000 - 分区表"]
        F_APP0["0x020000 - app0（主固件）"]
        F_FACTORY["0x7A0000 - factory（恢复）"]
    end

    FA -- 读取 --> CSV
    FA -- 读取 --> BOOT
    FA -- 读取 --> PART
    FA -- 读取 --> FACT
    FA -- 读取 --> FW
    FF -- 读取 --> CSV
    FF -- 读取 --> FACT
    FA -- 调用 --> ESPTOOL
    FF -- 调用 --> ESPTOOL
    FA -- 使用 --> SERIAL
    FF -- 使用 --> SERIAL

    BOOT --> F_BOOT
    PART --> F_PART
    FACT --> F_FACTORY
    FW  --> F_APP0

    ESPTOOL -- "USB-UART 460800 波特率" --> TARGET
```

---

## 3. 脚本参考

### 3.1 `flash_all.py` — 多模式编排器

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_all.py`

主要的刷写工具，通过互斥的模式覆盖所有部署场景。

#### 命令行接口

```
flash_all.py [--port PORT] [--baud BAUD] <MODE> [--fw-file FILE]

Modes (mutually exclusive, one required):
  --recovery                           Bootloader + partitions + factory
  --full                               Bootloader + partitions + factory + firmware
  --fw FILE / --firmware FILE          Firmware only (app0)
```

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--port` / `-p` | 自动检测 | 串口（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | 传给 esptool 的 UART 波特率 |
| `--recovery` | — | 生产初始设置模式 |
| `--full` | — | 完整重刷模式；需要 `--fw-file` 或 `--fw` |
| `--fw FILE` / `--firmware FILE` | — | 仅开发固件模式 |
| `--fw-file FILE` | — | 固件二进制文件路径（`--full` 的替代形式） |

#### 关键内部函数

| 函数 | 用途 |
|---|---|
| `main()` | 参数解析、模式分派、编排 |
| `find_factory_offset()` | 解析 `partitions*.csv` 中 `factory` 条目的偏移量 |
| `find_esp32_port()` | 扫描串口；匹配 CP210x、CH340、CH910、FTDI 描述符 |
| `check_file(path, name)` | 校验所需二进制文件是否存在并打印其大小 |
| `flash(port, baud, files)` | 构建并运行 `esptool write_flash` 命令 |

#### 硬编码刷写常量

```python
BAUD_RATE         = "460800"
BOOTLOADER_BIN    = "installer/bootloader.bin"
PARTITIONS_BIN    = "installer/partitions.bin"
FACTORY_BIN       = "installer/factory.bin"
BOOTLOADER_OFFSET = "0x1000"
PARTITIONS_OFFSET = "0xC000"
APP0_OFFSET       = "0x20000"
```

工厂分区偏移量**不是**为 flash 命令硬编码的；它始终在运行时由 `find_factory_offset()` 解析，对于 8 MB flash 布局的回退值为 `0x7A0000`。

---

### 3.2 `flash_factory.py` — 工厂分区工具

**位置：** `boards/esp32s3_bzm_tft35_gt911/Factory/tools/flash_factory.py`

一个用途单一的专用脚本，仅刷写工厂（恢复）分区。适用于：
- 在不影响主固件的情况下重新烧录恢复分区。
- 仅更新了恢复镜像的产线生产流程。

#### 命令行接口

```
flash_factory.py [--port PORT] [--bin FILE] [--baud BAUD] [--offset OFFSET]
```

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--port` / `-p` | 自动检测 | 串口 |
| `--bin` / `-b` | `installer/factory.bin` | 要刷写的二进制文件 |
| `--baud` | `460800` | UART 波特率 |
| `--offset` / `-o` | 从 CSV 自动检测 | 出厂分区偏移 |

#### 关键内部函数

| 函数 | 用途 |
|---|---|
| `main()` | 参数解析、文件校验、调用 esptool |
| `find_factory_offset()` | 在 `partitions*.csv` 和 `boards/*/partitions*.csv` 中查找 `factory` 子类型 |
| `find_esp32_port()` | 与 `flash_all.py` 相同的端口检测启发式方法 |

> **与 `flash_all.py` 的区别：** 当 `find_factory_offset()` 未找到匹配的 CSV 时，`flash_factory.py` 会返回 `None` 并给出可操作的错误信息后退出，要求用户手动传入 `--offset`。而 `flash_all.py` 会静默回退到 `0x7A0000`。

---

## 4. 刷写模式参考

```mermaid
flowchart TD
    START([python flash_all.py]) --> PARSE[解析参数]
    PARSE --> PORT{指定了端口？}
    PORT -- 否 --> AUTOPORT[自动检测 USB-UART 端口]
    PORT -- 是 --> MODE
    AUTOPORT --> MODE

    MODE{模式？}

    MODE -- "--recovery" --> REC_OFFSET[find_factory_offset]
    REC_OFFSET --> REC_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin"]
    REC_CHECK -- 确定 --> REC_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory"]

    MODE -- "--full" --> FULL_OFFSET[find_factory_offset]
    FULL_OFFSET --> FULL_CHECK["Verify:\nbootloader.bin\npartitions.bin\nfactory.bin\nfirmware.bin"]
    FULL_CHECK -- OK --> FULL_FLASH["Flash:\n0x1000  bootloader\n0xC000  partitions\nauto    factory\n0x20000 firmware"]

    MODE -- "--fw FILE" --> FW_CHECK["Verify:\nfirmware.bin"]
    FW_CHECK -- OK --> FW_FLASH["Flash:\n0x20000 firmware"]

    REC_CHECK -- 失败 --> ERR([退出 1])
    FULL_CHECK -- 失败 --> ERR
    FW_CHECK -- 失败 --> ERR

    REC_FLASH --> DONE([完成 / Exit 0])
    FULL_FLASH --> DONE
    FW_FLASH --> DONE
```

## 5. ESP32-S3 Flash 存储器布局

这些脚本所使用的地址常量，对应于 bootloader 与分区 CSV 之间约定的固定分区布局。

```
┌──────────────────────────────────────────────────────────────┐
│  Address     Region                       Script constant     │
├──────────────────────────────────────────────────────────────┤
│  0x000000    (unused by these scripts)                        │
│  0x001000    Bootloader               ← BOOTLOADER_OFFSET     │
│  0x00C000    Partition table          ← PARTITIONS_OFFSET     │
│  0x010000    OTA data (otadata)                               │
│  0x020000    app0 / main firmware     ← APP0_OFFSET           │
│  ...         Filesystem partitions                            │
│  0x7A0000    factory / recovery       ← find_factory_offset() │
│              (8 MB layout default)                            │
└──────────────────────────────────────────────────────────────┘
```

> **注意：** 出厂分区偏移量在运行时从 `partitions*.csv` 动态读取。数值 `0x7A0000` 是 8 MB 闪存布局的回退值。在使用 `--offset` 覆盖之前，务必对照构建版本附带的 CSV 文件核实正确的偏移量，尤其是当开发板使用 4 MB 闪存时（典型回退值：`0x320000`）。

---

## 6. 端口与偏移量自动检测

### 6.1 串口检测

两个脚本采用相同的启发式方法：遍历 `serial.tools.list_ports.comports()`，并与已知的 ESP32 USB-UART 芯片描述符进行匹配。

**匹配关键字：** `CP210`、`CH340`、`CH910`、`FTDI`、`USB Serial`、`USB-SERIAL`

```mermaid
flowchart LR
    LP[list_ports.comports] --> MATCH{Description matches\nknown ESP32 chip?}
    MATCH -- 是 --> RETURN[返回 port.device]
    MATCH -- 否 --> NEXT[下一个端口]
    NEXT --> MATCH
    NEXT -- "没有更多端口" --> FALLBACK{是否列出了任何端口？}
    FALLBACK -- 是 --> FIRST["Return ports[0].device\n(first available fallback)"]
    FALLBACK -- 否 --> ERR["Exit 1:\nno port detected\nUse --port to specify"]
```

### 6.2 工厂分区偏移检测

`find_factory_offset()` 遍历由 glob 模式匹配到的 CSV 文件，将每一行非注释内容解析为逗号分隔的分区描述符，并返回第一个 **子类型** 列等于 `factory`（不区分大小写）的条目的偏移字段。

**搜索模式（按顺序）：**
1. `partitions*.csv`
2. `boards/*/partitions*.csv`
3. `boards/*/*/partitions*.csv` *(仅 flash_factory.py)*

```mermaid
flowchart TD
    GLOBS["Glob 模式：\npartitions*.csv\nboards/*/partitions*.csv"] --> ITER[遍历匹配的文件]
    ITER --> OPEN[打开 CSV 文件]
    OPEN --> LINE[读取一行]
    LINE --> SKIP{是注释行或空行？}
    SKIP -- 是 --> LINE
    SKIP -- 否 --> SPLIT["按逗号分割 → parts[]"]
    SPLIT --> CHECK{"parts[2].lower()\n== 'factory'？"}
    CHECK -- 是 --> RETURN["返回 parts[3]\n（偏移字符串）"]
    CHECK -- 否 --> LINE
    ITER -- "任何文件中都没有匹配项" --> DEFAULT["flash_all.py → '0x7A0000' (fallback)\nflash_factory.py → None → Exit 1"]
```

---

## 7. 数据流

### 7.1 端到端刷写流程（`--full` 模式）

```mermaid
sequenceDiagram
    participant Dev as 开发者 / CI
    participant FA as flash_all.py
    participant FS as installer/ 目录
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 开发板

    Dev->>FA: python flash_all.py --full --fw firmware.bin

    FA->>FA: 解析参数并校验模式
    FA->>FA: 自动检测串口
    FA->>CSV: find_factory_offset()
    CSV-->>FA: 偏移量（例如 "0x7A0000"）

    FA->>FS: check_file(bootloader.bin)
    FA->>FS: check_file(partitions.bin)
    FA->>FS: check_file(factory.bin)
    FA->>FS: check_file(firmware.bin)
    FS-->>FA: 所有文件均已校验

    FA->>EST: esptool --chip esp32 --port <port> --baud 460800<br/>write_flash 0x1000 bootloader.bin<br/>0xC000 partitions.bin<br/>0x7A0000 factory.bin  0x20000 firmware.bin

    EST->>HW: USB-UART @ 460800 波特率
    HW-->>EST: 烧录 ACK
    EST-->>FA: 子进程退出 0
    FA-->>Dev: "烧录成功！"
```

### 7.2 仅出厂烧录流程（`flash_factory.py`）

```mermaid
sequenceDiagram
    participant Op as 操作员
    participant FF as flash_factory.py
    participant CSV as partitions*.csv
    participant EST as esptool
    participant HW as ESP32-S3 开发板

    Op->>FF: python flash_factory.py

    FF->>FF: 自动检测串口
    FF->>CSV: find_factory_offset()
    CSV-->>FF: 偏移地址

    FF->>FF: 验证 factory.bin 是否存在并打印大小
    FF->>EST: esptool --port <port> --baud 460800<br/>write_flash <offset> factory.bin

    EST->>HW: USB-UART @ 460800 波特率
    HW-->>EST: 烧写 ACK
    EST-->>FF: subprocess 退出码 0
    FF-->>Op: "工厂分区烧写成功！"
```

---

## 8. 依赖项

### 8.1 运行时（主机端）

| 依赖项 | 版本 | 用途 |
|---|---|---|
| Python 3 | ≥ 3.7 | 脚本解释器 |
| `esptool` | ≥ 4.x | 通过 `python -m esptool` 执行刷写 |
| `pyserial` | ≥ 3.x | 串口枚举（`serial.tools.list_ports`） |

安装命令：

```bash
pip install esptool pyserial
```

### 8.2 输入文件

除非通过命令行参数覆盖，所有二进制输入文件都位于相对于脚本所在位置的 `installer/` 目录中。

| 文件 | 生成来源 | 说明 |
|---|---|---|
| `installer/bootloader.bin` | ESP-IDF factory app 构建 | 带 OTA 数据备份钩子的自定义引导程序 |
| `installer/partitions.bin` | ESP-IDF factory app 构建 | 已编译的二进制分区表 |
| `installer/factory.bin` | ESP-IDF factory app 构建 | 恢复／出厂应用程序二进制文件 |
| `<firmware>.bin` | 主手持控制器固件构建 | 主手持控制器应用程序；路径由调用方提供 |

> `installer/` 目录及其中的二进制文件由 [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) 中描述的构建流水线生成。

### 8.3 分区表 CSV

两个脚本都会搜索 `partitions*.csv`，以动态解析出厂分区的偏移量。该 CSV 是开发板 ESP-IDF 工程的一部分，同时也被构建系统使用。如果手动提供 `--offset`，则刷写时不需要 CSV。

---

## 9. 用法示例

### 9.1 首次开发板配置（恢复模式）

烧写引导程序、分区表和出厂恢复应用。主固件槽位保持未烧写状态；开发板首次上电时将启动进入恢复界面。

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect port
python flash_all.py --recovery

# Specify port explicitly (Linux / macOS)
python flash_all.py --recovery --port /dev/ttyUSB0

# Specify port explicitly (Windows)
python flash_all.py --recovery --port COM3
```

### 9.2 完整出厂刷写（完整模式）

对所有分区进行烧录，包括主固件。用于生产阶段的最终编程，或整块开发板的完整恢复。

```bash
# Using --fw-file
python flash_all.py --full --fw-file ../../build/esp32s3_bzm_tft35_gt911.bin

# Using short alias --fw with explicit port
python flash_all.py --full --fw ../../build/esp32s3_bzm_tft35_gt911.bin --port COM4
```

### 9.3 开发固件更新

仅将主固件二进制文件刷写到 `app0` 槽位（`0x20000`）。这是开发过程中最快的迭代方式；出厂分区、分区表和引导程序保持不变。

```bash
python flash_all.py --fw build/output/firmware.bin
```

### 9.4 仅刷新出厂分区

只重新烧录恢复/出厂分区——例如在恢复界面或出厂应用的行为更新之后。

```bash
cd boards/esp32s3_bzm_tft35_gt911/Factory/tools

# Auto-detect everything
python flash_factory.py

# Override offset for a non-standard layout
python flash_factory.py --offset 0x320000

# Specify a custom binary and port
python flash_factory.py --bin /path/to/new_factory.bin --port COM5
```

### 9.5 波特率覆盖

当 USB 适配器或线缆在 460800 波特率下不可靠时：

```bash
python flash_all.py --recovery --baud 115200
python flash_factory.py --baud 230400
```

---

## 10. 跨开发板一致性

刷写工具模式（`flash_all.py` + `flash_factory.py`）在本仓库的每个开发板变体中都以完全相同的方式复制。所有变体共享相同的函数签名、芯片检测启发式方法以及 `installer/` 目录约定。

```mermaid
graph TD
    TMPL["共用烧录工具模式\nflash_all.py + flash_factory.py"]

    TMPL --> B1["esp32_2432s028r/Factory/tools/"]
    TMPL --> B2["esp32_3248s035c/Factory/tools/"]
    TMPL --> B3["esp32_3248s035r/Factory/tools/"]
    TMPL --> B4["esp32s3_4827s043c/Factory/tools/"]
    TMPL --> B5["esp32s3_8048s043c/Factory/tools/"]
    TMPL --> B6["esp32s3_8048s050c/Factory/tools/"]
    TMPL --> B7["esp32s3_8048s070c/Factory/tools/"]
    TMPL --> B8["esp32s3_8048_touch_lcd_7/Factory/tools/"]
    TMPL --> B9["esp32s3_hmi43v3/Factory/tools/"]
    TMPL --> B10["esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/"]
    TMPL --> B11["pibot_pendant_v1_0/Factory/tools/"]
    TMPL --> CURRENT["esp32s3_bzm_tft35_gt911/Factory/tools/\n← 本模块"]

    style CURRENT fill:#f0f4ff,stroke:#4a6cf7,stroke-width:2px
```

与具体开发板相关的差异仅限于：
- **工厂分区偏移** —— 从各开发板自身的 `partitions*.csv` 中解析得到。
- **芯片目标字符串** —— `flash_all.py` 传入 `--chip esp32`；esptool 的自动检测可以透明地处理 ESP32-S3，无需针对特定开发板的覆盖设置。

---

## 11. 相关模块

| 模块 | 文档 | 关系 |
|---|---|---|
| 工厂恢复应用程序 | [esp32s3_bzm_tft35_gt911_factory_app_recovery.md](esp32s3_bzm_tft35_gt911_factory_app_recovery.md) | 生成这些脚本所刷写的 `installer/factory.bin`；实现 OTA 恢复与 SD 更新界面 |
| 工厂显示子系统 | [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 链接进 `factory.bin` 的 ST7796 SPI 屏幕驱动与 GFX 渲染器 |
| 工厂输入子系统 | [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 链接进 `factory.bin` 的按键、旋转编码器与 GT911 触摸 |
| 开发板构建系统 | [esp32s3_bzm_tft35_gt911_build.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | 生成这些脚本所使用的全部 `installer/` 二进制文件 |
| 开发板支持包 | [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | 主固件二进制文件所使用的 BSP，`--fw` / `--full` 模式将其写入 `app0` |
| 工厂引导程序 | [factory_bootloader.md](factory_bootloader.md) | 写入 `0x1000` 的自定义引导程序；实现开机时按键触发的 OTA 数据备份 |
| 通用工具指南 | [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 项目级工具参考，包含刷写辅助工具、WebSocket 测试与桥接脚本 |
| 工厂文档 | [docs/Factory/](docs/Factory/) | 高层级的工厂流程与量产配置工作流文档 |
