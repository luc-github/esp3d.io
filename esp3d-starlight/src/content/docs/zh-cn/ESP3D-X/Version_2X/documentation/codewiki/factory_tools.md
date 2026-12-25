---
title: "工厂工具"
---

# 工厂工具

**factory_tools** 模块是一组 Python 主机端脚本的集合，位于每块开发板的 `Factory/tools/` 目录中。这些脚本是制造与开发流程的最后一步：它们将构建系统生成的二进制产物通过 USB-串口使用 **esptool** 推送到物理硬件上。

该模块包含两个由所有开发板共用的标准脚本，以及一个针对特定开发板的生成器：

| 脚本 | 用途 |
|---|---|
| `flash_all.py` | 多模式刷写工具 —— 恢复、完整或仅固件 |
| `flash_factory.py` | 仅定向刷写 factory（recovery）分区 |
| `gen_ota_initial.py` | 生成有效的 `ota_data_initial.bin.bkp`（仅 ESP32-S3-WROOM-CAM） |

---

## 模块生态系统

factory_tools 脚本运行在一个三层工厂生态系统之中。在使用这些工具之前，理解这一背景至关重要。

```mermaid
graph TD
    subgraph "主机（PC）"
        BS[build_system<br/>build_one.py / build_mgr.py]
        FT[factory_tools<br/>flash_all.py / flash_factory.py]
        GEN[factory_tools<br/>gen_ota_initial.py]
    end

    subgraph "闪存内存布局"
        BL["0x1000 - 引导程序<br/>（custom_bootloader）"]
        PT["0xC000 - 分区表"]
        OD["0x10000 - OTA 数据<br/>（otadata）"]
        A0["0x20000 - App0<br/>（主固件）"]
        FF["0x660000+ - 闪存文件系统<br/>（LittleFS / FAT）"]
        FA["0x7A0000+ - 出厂应用<br/>（恢复）"]
    end

    BS -->|生成二进制文件| FT
    GEN -->|生成 ota_data_initial.bin.bkp| FT
    FT -->|esptool write_flash| BL
    FT -->|esptool write_flash| PT
    FT -->|esptool write_flash| OD
    FT -->|esptool write_flash| A0
    FT -->|esptool write_flash| FA

    style FT fill:#f0f4ff,stroke:#4a6cf7
    style GEN fill:#f0f4ff,stroke:#4a6cf7
```

- **[factory_bootloader](factory_bootloader.md)** — 自定义 bootloader 二进制文件（`bootloader.bin`），由 `flash_all.py --recovery` 刷写到 `0x1000`。它包含 OTA 数据的备份/恢复逻辑以及长按按键进行恢复的机制。
- **factory_app** — 工厂应用二进制文件（`factory.bin`），刷写到工厂分区。它提供设备端菜单，用于 SD 卡更新、分区选择和硬件自检。
- **build_system** — 生成所有 `.bin` 产物，这些产物会在调用 `flash_all.py` 之前被放到各开发板的 `Factory/installer/` 目录中。

---

## 开发板覆盖范围

每个受支持的开发板都有自己的一份工具目录副本。这些脚本在各开发板之间功能完全相同；开发板特有的差异（flash 芯片、分区布局）通过分区表 CSV 解析器以及传给 esptool 的 `--chip` 参数自动处理。

| 开发板目录 | flash_all | flash_factory | gen_ota_initial |
|---|:---:|:---:|:---:|
| `boards/ESP32_S3_WROOM_CAM/Factory/tools/` | — | — | ✓ |
| `boards/esp32_2432s028r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32_3248s035r/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_4827s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048_touch_lcd_7/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s043c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s050c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_8048s070c/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_bzm_tft35_gt911/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_hmi43v3/Factory/tools/` | ✓ | ✓ | — |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/tools/` | ✓ | ✓ | — |
| `boards/pibot_pendant_v1_0/Factory/tools/` | ✓ | ✓ | — |

> **注意：** `ESP32_S3_WROOM_CAM` 只提供 `gen_ota_initial.py`；它的刷写操作通过全局的 `tools/flash_scripts/flash_mgr.py` 处理。

---

## 刷写地址布局

所有脚本都必须与分区表保持一致。固定地址以常量的形式定义在每个 `flash_all.py` 的开头：

| 符号 | 地址 | 二进制文件 |
|---|---|---|
| `BOOTLOADER_OFFSET` | `0x1000` | `bootloader.bin` |
| `PARTITIONS_OFFSET` | `0xC000` | `partitions.bin` |
| OTA 数据 | `0x10000` | `ota_data_initial.bin` |
| `APP0_OFFSET` | `0x20000` | 主固件 |
| 工厂偏移 | 自动检测 | `factory.bin` —— 从 CSV 解析，默认 `0x7A0000` |

```mermaid
block-beta
    columns 1
    block:flash["SPI Flash - 典型 8 MB 布局"]
        b1["0x1000   引导程序（bootloader.bin）"]
        b2["0xC000   分区表（partitions.bin）"]
        b3["0x10000  OTA 数据（ota_data_initial.bin）"]
        b4["0x20000  App0 / 主固件"]
        b5["0x660000 Flash 文件系统（LittleFS / FAT）"]
        b6["0x7A0000 出厂应用（factory.bin）"]
    end
```

---

## `flash_all.py` — 多模式刷写工具

### 概述

`flash_all.py` 是主要的生产与开发刷写工具。它支持三种互斥的模式，通过必需的命令行参数来选择。

### 模式

| 模式 | 刷写内容 | 典型用途 |
|---|---|---|
| `--recovery` | 引导程序 + 分区 + 出厂设置 | 首次开发板配置；恢复 recovery 基础设施 |
| `--full --fw <bin>` | 引导程序 + 分区 + 出厂设置 + 固件 | 对新设备进行完整的出厂烧录 |
| `--fw <bin>` | 仅将固件烧写到 app0 | 开发用途：快速迭代，不影响 recovery |

```mermaid
flowchart LR
    CLI["flash_all.py 命令行"] --> MG{模式？}

    MG -->|"--recovery"| REC["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset"]
    MG -->|"--full --fw bin"| FULL["bootloader.bin @ 0x1000\npartitions.bin @ 0xC000\nfactory.bin @ factory_offset\nfirmware.bin @ 0x20000"]
    MG -->|"--fw bin"| FW["firmware.bin @ 0x20000"]

    REC --> ESP["esptool write_flash"]
    FULL --> ESP
    FW --> ESP
```

### 命令行参考

```
flash_all.py --recovery [--port PORT] [--baud RATE]
flash_all.py --full --fw FIRMWARE.bin [--port PORT] [--baud RATE]
flash_all.py --fw FIRMWARE.bin [--port PORT] [--baud RATE]
```

| 参数 | 默认值 | 描述 |
|---|---|---|
| `--recovery` | — | 刷写 bootloader + 分区 + 出厂固件 |
| `--full` | — | 刷写全部内容（需要 `--fw`） |
| `--fw FILE` / `--firmware FILE` | — | 仅将固件刷写到 app0 |
| `--fw-file FILE` | — | 与 `--full` 搭配使用的备用固件路径 |
| `--port`、`-p` | 自动检测 | 串口（例如 `/dev/ttyUSB0`、`COM3`） |
| `--baud` | `460800` | esptool 使用的波特率 |

### 执行流程

```mermaid
flowchart TD
    Start([开始]) --> Parse[解析 CLI 参数]
    Parse --> ValidateMode{模式有效？}
    ValidateMode -->|否| Err1[打印错误，退出码 1]
    ValidateMode -->|是| DetectPort{是否指定端口？}

    DetectPort -->|否| AutoPort["通过 pyserial 自动检测\n关键字：CP210x / CH340\nCH9102 / FTDI / USB 串口"]
    DetectPort -->|是| UsePort[使用指定端口]
    AutoPort --> PortFound{找到？}
    PortFound -->|否| Err2[打印错误，退出 1]
    PortFound -->|是| UsePort

    UsePort --> BuildList[构建文件列表]

    BuildList --> RecFull{recovery 还是 full？}
    RecFull -->|是| FindOffset[find_factory_offset\nparse partitions CSV]
    FindOffset --> CheckBins[check_file for\nbootloader / partitions / factory]
    CheckBins --> CheckOK{全部存在？}
    CheckOK -->|否| Err3[打印错误，退出 1]
    CheckOK -->|是| AppendBase[将基本文件追加到列表]
    RecFull -->|否| NeedFW

    AppendBase --> NeedFW{完整模式还是固件模式？}
    NeedFW -->|是| CheckFW[check_file 固件]
    CheckFW --> FWok{存在？}
    FWok -->|否| Err4[打印错误，退出 1]
    FWok -->|是| AppendFW[将固件追加到列表]
    NeedFW -->|否| Flash

    AppendFW --> Flash[flash：调用 esptool 子进程]
    Flash --> FlashOK{成功？}
    FlashOK -->|是| Done([退出 0])
    FlashOK -->|否| Err5[退出 1]
```

### 端口自动检测

该脚本使用 `serial.tools.list_ports`（pyserial），并将 USB 转串口适配器的描述与已知的 ESP32 芯片标识字符串进行匹配：

```
CP210x  •  CH340  •  CH9102  •  FTDI  •  USB Serial  •  USB-SERIAL
```

如果没有找到匹配的关键字，则回退使用第一个可用的 COM 端口。如果根本不存在任何端口，脚本会退出，并提示用户显式传入 `--port`。

### 出厂偏移自动检测

`find_factory_offset()` 使用以下 glob 模式搜索 `partitions*.csv` 文件：

```
partitions*.csv
boards/*/partitions*.csv
```

它逐行读取每个 CSV 文件，查找第三列（subtype）等于 `factory`（不区分大小写）的行，然后返回第四列（偏移字符串）。如果所有 CSV 中都没有匹配项，则返回硬编码的默认值 `0x7A0000` —— 这是 8 MB 闪存布局的标准出厂偏移。

### 安装目录结构

这些脚本期望相对于开发板的 `Factory/` 目录存在如下目录结构：

```
boards/<board>/Factory/
├── installer/
│   ├── bootloader.bin       ← Custom bootloader binary
│   ├── partitions.bin       ← Compiled partition table
│   └── factory.bin          ← Factory recovery app binary
└── tools/
    ├── flash_all.py
    └── flash_factory.py
```

---

## `flash_factory.py` — 工厂分区刷写工具

### 概述

`flash_factory.py` 是一个专注的单一用途工具，仅用于刷写工厂（恢复）分区。它在以下场景很有用：

- 需要更新工厂应用，而不影响 bootloader 或主固件槽。
- 在制造 QA 过程中，需要单独替换有缺陷的恢复镜像。

### 命令行参考

```
flash_factory.py [--port PORT] [--bin FILE] [--baud RATE] [--offset HEX]
```

| 参数 | 默认值 | 说明 |
|---|---|---|
| `--port`, `-p` | 自动检测 | 串口 |
| `--bin`, `-b` | `installer/factory.bin` | 工厂二进制文件路径 |
| `--baud` | `460800` | 波特率 |
| `--offset`, `-o` | 自动检测 | 手动指定工厂分区偏移；覆盖 CSV 查找结果 |

### 执行流程

```mermaid
flowchart TD
    Start([开始]) --> CheckBin{factory.bin 存在吗？}
    CheckBin -->|否| Err1[退出 1]
    CheckBin -->|是| CheckOffset{是否指定了 --offset？}

    CheckOffset -->|是| UseOffset[使用手动偏移量]
    CheckOffset -->|否| FindCSV["find_factory_offset\n匹配模式：\n  partitions*.csv\n  boards/*/partitions*.csv\n  boards/*/*/partitions*.csv"]
    FindCSV --> OffsetFound{找到了吗？}
    OffsetFound -->|否| Err2["打印错误，建议 --offset\n退出 1"]
    OffsetFound -->|是| UseOffset

    UseOffset --> DetectPort{已指定端口？}
    DetectPort -->|否| AutoPort[通过 pyserial 自动检测]
    DetectPort -->|是| UsePort[使用指定端口]
    AutoPort --> UsePort

    UsePort --> Print[打印烧写摘要\n二进制 / 偏移量 / 端口 / 波特率]
    Print --> Run["esptool write_flash offset factory.bin"]
    Run --> OK{成功？}
    OK -->|是| Done([退出 0])
    OK -->|否| Err3[以 esptool 返回码退出]
```

> `flash_factory.py` 使用的 CSV 搜索模式比 `flash_all.py` 更宽泛 —— 它增加了第三层深度（`boards/*/*/partitions*.csv`），以适配那些把分区表放在子目录下的开发板。

---

## `gen_ota_initial.py` —— OTA 数据生成器

> **开发板专用：** 该脚本仅存在于 `boards/ESP32_S3_WROOM_CAM/`。所有其他开发板都依赖 [factory_bootloader](factory_bootloader.md) 在启动时管理 OTA 数据（备份、擦除和恢复）。

### 用途

ESP-IDF 的 OTA 系统使用一个特殊的 `otadata` 分区（8 KB = 位于 `0x10000` 的两个 4 KB 扇区）来跟踪应该启动哪个应用槽位（`ota_0` / `ota_1`）。刚被擦除的分区全部是 `0xFF`，ESP-IDF 会将其解释为"没有有效的 OTA 条目 —— 回退到 factory"。为了在初次烧写程序后引导设备启动 `ota_0`（主固件槽位），必须预先写入一个有效条目。

`gen_ota_initial.py` 生成 `ota_data_initial.bin.bkp`，其中恰好包含一个指向 `ota_0` 的有效 OTA 条目。`postbuild.cmake` 脚本会把该文件复制进安装包，命名为 `ota_data_initial_16MB.bin`，并在 `0x10000` 处刷写。

### OTA 条目二进制格式（`esp_ota_select_entry_t`，32 字节）

| 字节 | 字段 | 值 | 含义 |
|---|---|---|---|
| 0–3 | `ota_seq` | `1`（uint32 小端） | 奇数序列 → 槽位 0 = `ota_0` |
| 4–23 | `seq_label[20]` | `0xFF × 20` | 未使用 |
| 24–27 | `ota_state` | `0xFFFFFFFF` | `OTA_IMG_VALID` |
| 28–31 | `crc32` | 计算得出 | 对字节 0–27 计算的 CRC32（以太网多项式 `0xEDB88320`） |

> **布局说明：** ESP-IDF 5.x 将 `ota_state` 放在偏移 24 处，与旧版 SDK 文档中标记为 `unused[4]` 的字段重叠。脚本注释明确反映了这一差异。

### OTA 分区槽选择规则

| `ota_seq` 值 | 选中的分区槽 |
|---|---|
| `1`（奇数） | `ota_0` — app0 位于 `0x20000` |
| `2`（偶数） | `ota_1` |
| `0xFFFFFFFF`（已擦除） | 回退到 factory 分区 |

### 输出文件结构

```
ota_data_initial.bin.bkp  (8192 bytes total)
├── Sector 1  (4096 bytes)
│   ├── Bytes  0–31    valid esp_ota_select_entry_t  (seq=1 → ota_0)
│   └── Bytes 32–4095  0xFF padding
└── Sector 2  (4096 bytes)
    └── Bytes 0–4095   0xFF  (no second entry required)
```

### 生成流程

```mermaid
flowchart TD
    Start(["python tools/gen_ota_initial.py"]) --> Dirs["解析路径：\nscript_dir / factory_dir\noutput = factory_dir/ota_data_initial.bin.bkp"]
    Dirs --> Entry["make_ota_entry(seq=1)"]
    Entry --> Pack["struct.pack_into：\n  ota_seq=1 位于偏移 0\n  ota_state=0xFFFFFFFF 位于偏移 24\n  CRC32(bytes[0:28]) 位于偏移 28"]
    Pack --> Sectors["构建扇区：\n  sector1[0:32] = entry\n  sector1[32:] = 0xFF\n  sector2 = 0xFF x 4096"]
    Sectors --> Write["将 8192 字节写入\nota_data_initial.bin.bkp"]
    Write --> Print["打印路径、大小、槽位、CRC"]
    Print --> Done([退出])
```

### CRC32 实现

脚本以内联方式实现了标准的以太网 CRC32（多项式 `0xEDB88320`），除 Python 标准库外不依赖任何外部组件：

```python
def crc32(data: bytes) -> int:
    crc = 0xFFFFFFFF
    for byte in data:
        crc ^= byte
        for _ in range(8):
            if crc & 1:
                crc = (crc >> 1) ^ 0xEDB88320
            else:
                crc >>= 1
    return crc ^ 0xFFFFFFFF
```

### 用法

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py
# Generated: .../ota_data_initial.bin.bkp  (8192 bytes)
# Entry: seq=1 -> ota_0 (app0)
# CRC32: 0xXXXXXXXX
```

> 该文件必须在运行 `idf.py build` **之前**存在。如果文件缺失，`postbuild.cmake` 钩子将会失败。

---

## 依赖项

| 包 | 作用 |
|---|---|
| `esptool` | 通过 `subprocess` 以 `python -m esptool` 的方式调用。必须安装在当前使用的 Python 环境中。 |
| `pyserial` | 使用 `serial.tools.list_ports` 自动检测 COM 端口。 |
| `argparse` | 标准库 —— CLI 参数解析。 |
| `struct` | 标准库 —— 二进制打包（仅 `gen_ota_initial.py` 使用）。 |
| `glob`、`csv`、`os`、`sys`、`subprocess` | 标准库 —— 文件查找、进程调用。 |

### 安装

```bash
pip install esptool pyserial
```

---

## 典型工作流程

### 1. 首次开发板编程（生产）

```bash
cd boards/esp32s3_8048s043c/Factory
# Binaries must be in installer/ first (see build_system docs)
python tools/flash_all.py --full --fw ../../build/firmware.bin
```

### 2. 仅恢复基础设施

当主固件槽位将单独烧录时使用（例如在现场通过 OTA）：

```bash
python tools/flash_all.py --recovery
```

### 3. 开发固件迭代

仅更新应用槽位；保持恢复基础设施不变：

```bash
python tools/flash_all.py --fw build/firmware.bin --port /dev/ttyUSB0
```

### 4. 仅重新烧录出厂应用

```bash
python tools/flash_factory.py --bin installer/factory.bin --port COM5
```

### 5. 手动偏移覆盖

当使用非标准分区布局时：

```bash
python tools/flash_factory.py --offset 0x780000 --port /dev/ttyUSB0
```

### 6. 生成 OTA 数据（仅 ESP32-S3-WROOM-CAM）

```bash
cd boards/ESP32_S3_WROOM_CAM/Factory
python tools/gen_ota_initial.py   # must run before idf.py build
```

---

## 错误处理参考

| 条件 | 脚本行为 |
|---|---|
| 未找到二进制文件 | 打印 `Error: <name> not found at <path>` 并以 1 退出 |
| 未检测到串口 | 打印检测错误，提示用户使用 `--port`；以 1 退出 |
| 出厂偏移不在任何 CSV 中 | `flash_factory.py` 以 1 退出并给出 `--offset` 提示；`flash_all.py` 回退到默认 `0x7A0000` |
| `--full` 未带 `--fw` | 参数解析器立即捕获并以 2 退出 |
| 未安装 `esptool` | 捕获 `FileNotFoundError`；打印 `pip install esptool` 提示；以 1 退出 |
| esptool 写入失败 | 捕获 `CalledProcessError`；以 esptool 的返回码退出 |

---

## 与其他出厂模块的关系

```mermaid
flowchart LR
    BS["build_system\nbuild_one.py / variants.py"] -->|"生成 installer/*.bin"| FT

    subgraph FT["factory_tools（本模块）"]
        FA2["flash_all.py\n恢复 / 完整 / 固件"]
        FF["flash_factory.py\n仅工厂分区"]
        GEN["gen_ota_initial.py\nOTA 数据生成器"]
    end

    FT -->|"bootloader @ 0x1000\n分区 @ 0xC000\n工厂 @ 0x7A0000+\n固件 @ 0x20000"| HW["ESP32 硬件\nSPI Flash"]

    GEN -->|"ota_data_initial.bin.bkp\n通过 postbuild.cmake"| FT

    subgraph DEVICE["设备端工厂生态"]
        FB["factory_bootloader\nOTA 备份 / 恢复\n长按按键恢复"]
        APP["factory_app\nSD 更新菜单\n硬件自检\n快照"]
    end

    HW --> DEVICE
```

| 相关模块 | 文档 |
|---|---|
| 自定义 bootloader（OTA 备份、按键长按恢复） | [factory_bootloader.md](factory_bootloader.md) |
| 出厂应用（设备端菜单、GFX、SD 更新） | factory_app.md |


## 设计文档（仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
