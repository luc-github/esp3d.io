---
title: "tools_build_scripts_utilities"
---

# tools_build_scripts_utilities

## 简介

`tools_build_scripts_utilities` 模块是一个精简的集合，包含三个独立的构建期辅助脚本，分别处理固件发布流程中特定且互不相关的关注点。它们与更大的构建管理系统（参见 [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)）以及 UI 资源流水线（参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）并存，但彼此独立。

| 脚本 | 用途 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 从主 BT/WiFi 配置派生出适用于 DLC32 MAX LCD 开发板的各传输方式 `sdkconfig` 变体 |
| `gen_ota_initial.py` | 生成 8 KB 的 `otadata` 二进制文件，用于告知 ESP-IDF 引导程序在首次上电时从 `ota_0` 启动 |
| `png_to_lvgl_c.py` | 将 PNG 图标文件转换为 LVGL v9 的 C 图片源文件（`.c`），供**静态编译**的图标集使用 |

这三个脚本都是纯 Python 3 程序，不需要固件构建环境，可以直接从命令行调用，也可以由 CI 流水线和开发板级的 `build_scripts/` 封装脚本调用（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 架构概述

```mermaid
graph TD
    subgraph Build_and_Development_Tools["构建与开发工具"]
        BM["tools_build_scripts_build_management<br/>(build_mgr.py、size_report.py 等)"]
        UIR["tools_build_scripts_ui_resources<br/>(generate_resources.py、resources_config.py 等)"]
        UTIL["tools_build_scripts_utilities<br/><b>← 本模块</b>"]
    end

    subgraph UTIL_scripts["实用工具脚本"]
        DLC["gen_dlc32_split_sdkconfig.py"]
        OTA["gen_ota_initial.py"]
        PNG["png_to_lvgl_c.py"]
    end

    UTIL --> UTIL_scripts

    DLC -->|读取/写入| SDKCFG["boards/dlc32_max_lcd/sdkconfig.*"]
    OTA -->|写入| OTABIN["ota_data_initial_*.bin"]
    PNG -->|读取| RESCFG["resources_config.py<br/>(IMAGES 列表)"]
    PNG -->|调用| LVGL_SCRIPT["components/lvgl/scripts/LVGLImage.py"]
    PNG -->|生成| C_FILES["main/display/cnc/fw/res/images/*.c<br/>main/display/res/images/*.c"]
    RESCFG -.->|共享给| UIR

    OTABIN -->|被使用于| FLASH["Flash / OTA 部署"]
    SDKCFG -->|被使用于| BM
    C_FILES -->|编译进| FW["固件二进制文件"]
```

---

## 组件关系

```mermaid
graph LR
    subgraph gen_dlc32_split_sdkconfig["gen_dlc32_split_sdkconfig.py"]
        PARSE["parse()"]
        TRANSFORM["transform()"]
        SET_OR_UNSET["set_or_unset()"]
        REMOVE_KEYS["remove_keys()"]
        BLE_KEYS["BLE_ONLY_KEYS（常量集合）"]
        CLASSIC_KEYS["CLASSIC_ONLY_KEYS（常量集合）"]
    end

    subgraph gen_ota_initial["gen_ota_initial.py"]
        CRC32["crc32()"]
        MAKE_ENTRY["make_ota_entry()"]
        GEN_OTA["generate_ota_initial()"]
        MAIN_OTA["main()"]
    end

    subgraph png_to_lvgl_c["png_to_lvgl_c.py"]
        RESIZE["resize_png()"]
        CONVERT_ONE["convert_one()"]
        LOAD_IMG_CFG["load_image_configs()"]
        FIND_SRC["find_source_png()"]
        BATCH_CNC["batch_cnc_images()"]
        BATCH_SHARED["batch_shared_images()"]
        CONVERT_DIR["_convert_dir()"]
        MAIN_PNG["main()"]
    end

    TRANSFORM --> PARSE
    TRANSFORM --> SET_OR_UNSET
    TRANSFORM --> REMOVE_KEYS
    TRANSFORM --> BLE_KEYS
    TRANSFORM --> CLASSIC_KEYS

    MAIN_OTA --> GEN_OTA
    GEN_OTA --> MAKE_ENTRY
    MAKE_ENTRY --> CRC32

    MAIN_PNG --> CONVERT_ONE
    MAIN_PNG --> BATCH_CNC
    MAIN_PNG --> BATCH_SHARED
    BATCH_CNC --> CONVERT_DIR
    BATCH_SHARED --> CONVERT_DIR
    CONVERT_DIR --> FIND_SRC
    CONVERT_DIR --> CONVERT_ONE
    FIND_SRC --> LOAD_IMG_CFG
    CONVERT_ONE --> RESIZE
```

---

## 脚本参考

### 1. `gen_dlc32_split_sdkconfig.py`

**位置：** `tools/build_scripts/gen_dlc32_split_sdkconfig.py`

#### 用途

DLC32 MAX LCD 开发板支持三种不同的无线传输模式——经典蓝牙串口、BT BLE 以及普通串口/WiFi。每种模式都需要不同的 ESP-IDF `sdkconfig`，因为蓝牙控制器协议栈的选项之间互斥，并且会带来可观的 RAM 开销。分别手工维护三份 `sdkconfig` 文件会导致内容漂移；该脚本以单一权威源文件为基础，以程序方式派生出 `bt_serial`、`bt_ble` 和 `serial` 三种变体。

#### 输入与输出

| 源文件 | 模式参数 | 输出文件 |
|---|---|---|
| `sdkconfig.8mb.bt` | `bt_serial` | `sdkconfig.8mb.bt_serial` |
| `sdkconfig.8mb.bt` | `bt_ble` | `sdkconfig.8mb.bt_ble` |
| `sdkconfig.8mb.wifi` | `serial` | `sdkconfig.8mb.serial` |

所有路径都相对于 `boards/dlc32_max_lcd/`。

#### 转换模式

```mermaid
flowchart TD
    SRC["源 sdkconfig<br/>（解析为 lines + keys 字典）"]
    SRC --> MODE{模式？}
    MODE -->|bt_serial| BS["禁用 BLE 键<br/>设置控制器：仅 BR/EDR<br/>移除 BLE_ONLY_KEYS 行"]
    MODE -->|bt_ble| BB["禁用经典蓝牙键<br/>设置控制器：仅 BLE<br/>移除 CLASSIC_ONLY_KEYS 行"]
    MODE -->|serial| SER["完全禁用蓝牙<br/>禁用 WiFi<br/>禁用共存协议栈"]
    BS --> OUT["写出 sdkconfig"]
    BB --> OUT
    SER --> OUT
```

#### 关键函数

**`parse(path: Path) → (lines, keys)`**
读取 sdkconfig 文件，返回原始行列表以及一个字典，将每个 `CONFIG_*` 键映射到其 `(state, value, line_index)` 元组。可识别 `KEY=value` 和 `# CONFIG_KEY is not set` 两种形式。

**`transform(source, mode, out)`**
顶层入口。调用 `parse`，通过 `set_or_unset` 和 `remove_keys` 应用与模式相关的变更，然后将结果写入 `out`。

**`set_or_unset(lines, keys, key, enable)`**
就地修改单行：当 `enable=True` 时将其设为 `KEY=y`，为 `False` 时设为 `# KEY is not set`。若该键不存在则不做任何操作——对于在较旧 IDF 版本中可能不存在的配置项，这样做是安全的。

**`remove_keys(lines, keys, key_set)`**
返回过滤后的行列表，其中与 `key_set` 成员对应的行已被移除。用于剔除对所选控制器模式完全无意义的键（例如 Classic BT 关闭时的 `CONFIG_BT_GATTS_ENABLE`）。

#### 常量键集合

| 常量 | 内容 |
|---|---|
| `BLE_ONLY_KEYS` | 约 50 个 `CONFIG_BT_*` / `CONFIG_BTDM_BLE_*` / `CONFIG_GATTS_*` 键，仅在 BLE 启用时才适用 |
| `CLASSIC_ONLY_KEYS` | 约 40 个 `CONFIG_BT_SPP_*` / `CONFIG_BT_A2DP_*` / `CONFIG_BTDM_CTRL_BR_EDR_*` 键，仅在 Classic BT 启用时才适用 |

#### 直接调用

```bash
# Regenerate all three dlc32_max_lcd variants from their sources
python tools/build_scripts/gen_dlc32_split_sdkconfig.py
```

直接运行该脚本会执行上表中给出的三个标准转换（即文件底部的 `if __name__ == "__main__"` 代码块）。

---

### 2. `gen_ota_initial.py`

**位置：** `tools/build_scripts/gen_ota_initial.py`

#### 用途

当开发板没有 factory 分区时（本项目分区表中的常见情况），ESP-IDF 引导程序必须找到一个有效的 `otadata` 扇区，才能知道应从哪个应用槽启动。该脚本会合成一个最小且正确的 8 KB `otadata` 二进制文件，指向 `ota_0`（`app0`）。若没有该文件，引导程序将回退到未定义状态。

#### OTA 数据二进制格式

ESP-IDF 的 `otadata` 区域由两个 4 KB 扇区组成，每个扇区存放一个 `esp_ota_select_entry_t`（32 字节，小端序）：

```
Offset  Size  Field          Notes
------  ----  -----------    -----------------------------------------------
 0       4    ota_seq        Sequence number. 1 → ota_0 (odd = slot 0)
 4      20    seq_label      Unused, filled 0xFF
24       4    ota_state      OTA_IMG_VALID = 0xFFFFFFFF
28       4    crc            CRC32 of bytes [0:28], Ethernet polynomial
```

只有扇区 1（偏移 0）会收到有效条目（`seq=1`）；扇区 2 保持为 `0xFF`。

#### 数据流

```mermaid
sequenceDiagram
    participant CLI as 命令行
    participant main as main()
    participant gen as generate_ota_initial()
    participant entry as make_ota_entry()
    participant crc as crc32()
    participant fs as 文件系统

    CLI->>main: --output path [--template path]
    alt 已提供模板且模板存在
        main->>fs: shutil.copyfile(template, output)
    else 生成全新文件
        main->>gen: generate_ota_initial(output_path)
        gen->>entry: make_ota_entry(seq=1)
        entry->>crc: crc32(entry[0:28])
        crc-->>entry: uint32 校验和
        entry-->>gen: 32 字节条目数据
        gen->>gen: 构建 4096 字节的 sector1（条目位于偏移 0 处）
        gen->>gen: 构建 4096 字节的 sector2（全部为 0xFF）
        gen->>fs: 写入 sector1 + sector2（8192 字节）
    end
```

#### 关键函数

**`crc32(data: bytes) → int`**
实现 ESP-IDF 的 OTA 完整性校验所使用的标准以太网 CRC32（多项式 `0xEDB88320`）。纯 Python 实现，无外部依赖。

**`make_ota_entry(seq: int) → bytes`**
构建 32 字节的 `esp_ota_select_entry_t` 结构体。将 `ota_state` 设为 `0xFFFFFFFF`（`OTA_IMG_VALID`），并追加前 28 字节的 CRC。

**`generate_ota_initial(output_path: str)`**
组装两个 4 KB 扇区，并写出最终得到的 8192 字节二进制文件。自动创建缺失的父目录。

**`main()`**
CLI 入口点。接受 `--output`/`-o`（必需）以及可选的 `--template`/`-t` 路径。当开发板厂商提供经过预先验证的 `otadata` 镜像、需要原样使用该镜像而不是使用生成的镜像时，模板路径就会很有用。

#### 用法

```bash
# Generate a fresh otadata binary
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin

# Use a board-specific template if present, fall back to generation otherwise
python tools/build_scripts/gen_ota_initial.py \
    --output build/ota_data_initial_8MB.bin \
    --template boards/esp32_3248s035r/ota_data_template.bin
```

#### 槽位选择逻辑

| `seq` 值 | 启动槽位 |
|---|---|
| 奇数（1、3、…） | `ota_0` / `app0` |
| 偶数（2、4、…） | `ota_1` / `app1` |

设置 `seq=1` 将始终启动 `ota_0`，这是出厂刷写后预期的默认值。

---

### 3. `png_to_lvgl_c.py`

**位置：** `tools/build_scripts/png_to_lvgl_c.py`

#### 用途

固件内嵌了两组彼此独立的图标图像：

- **静态（编译内置）图标** —— 直接编译进固件镜像的小型图标集，存放在 `main/display/cnc/<fw>/<resolution>/images/` 和 `main/display/<resolution>/images/` 下。它们在 C++ 源文件中以 `extern const lv_image_dsc_t icon_name;` 的形式被引用。
- **动态（分区）资源** —— 由 `ui_resources` 分区流水线（`generate_resources.py` / `resources_config.py`）管理的大型资源集。

该脚本**仅**处理静态图标集。它是对官方 LVGL 工具 `components/lvgl/scripts/LVGLImage.py` 的一层轻量封装，增加了可识别分辨率的批量转换，以及可选的基于 PIL 的缩放。

> ⚠️ **请勿**使用该脚本向 `ui_resources` 分区添加图标。该操作请使用 `generate_resources.py` / `resources_config.py`（参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。

#### 支持的模式

```mermaid
flowchart LR
    CLI["main()"] --> SINGLE["--png + --out-dir<br/>（单个文件）"]
    CLI --> BATCH_CNC["--batch-cnc-images<br/>+ --from-resolution<br/>+ --to-resolution"]
    CLI --> BATCH_SHARED["--batch-shared-images<br/>+ --from-resolution<br/>+ --to-resolution"]

    SINGLE --> CONV["convert_one()"]
    BATCH_CNC --> BCNC["batch_cnc_images()"]
    BATCH_SHARED --> BSHARED["batch_shared_images()"]
    BCNC --> CDIR["_convert_dir()"]
    BSHARED --> CDIR
    CDIR --> FIND["find_source_png()"]
    CDIR --> CONV
    FIND --> LOAD["load_image_configs()<br/>（resources_config.IMAGES）"]
    CONV --> RESIZE["resize_png() - Pillow<br/>（仅当 --scale != 1.0 时）"]
    CONV --> LVGL["LVGLImage.py<br/>（子进程）"]
```

#### 生成的目录结构

```
main/display/
├── <to_resolution>/images/           ← --batch-shared-images target
│   ├── icon_a.c
│   ├── icon_b.c
│   └── conditionals/<group>/
│       └── icon_c.c
└── cnc/
    ├── <to_resolution>/images/       ← shared CNC icons
    │   └── alarm_off_b.c
    ├── fluidnc/<to_resolution>/images/
    ├── grbl/<to_resolution>/images/
    └── grblhal/<to_resolution>/images/
```

#### 关键函数

**`convert_one(png_path, out_dir, cf, scale) → Path`**
核心转换步骤。可选择在临时目录中调整 PNG 尺寸（通过 `resize_png`），然后在子进程中以 `--ofmt C --cf <cf>` 调用 `LVGLImage.py`。返回生成的 `.c` 文件的路径。如果找不到 LVGL 脚本或转换失败，则以错误退出。

**`resize_png(src, dst, scale)`**
以 RGBA 方式打开源 PNG，使用 `Image.LANCZOS` 按 `scale` 进行缩放，并将结果写入 `dst`。需要 `Pillow`。

**`load_image_configs() → list[ImageConfig]`**
从同级的 `resources_config.py` 导入 `resources_config.IMAGES`。返回与 `ui_resources` 流水线共用的图片配置列表。仅用于解析 PNG 源文件路径——它不会写入分区。

**`find_source_png(stem, from_resolution, image_configs) → Path | None`**
通过匹配 `image_configs` 中的 `output_name` 或 `source_file` 文件名主干，将 `.c` 文件的文件名主干（例如 `alarm_off_b`）映射到 `resources/<from_resolution>/` 下的原始 PNG。不区分大小写。如果未找到匹配项，则返回 `None`（并给出警告）。

**`batch_cnc_images(from_resolution, to_resolution, scale)`**
遍历源分辨率下 CNC 图片目录中的所有 `*.c` 文件，解析它们的 PNG 源文件，并为目标分辨率重新生成。会跳过 `logo` 这个文件名主干（它是单独处理的固定尺寸启动画面图片）。

**`batch_shared_images(from_resolution, to_resolution, scale)`**
与 `batch_cnc_images` 相同，但作用于根级的 `main/display/<resolution>/images/` 目录树，包括 `conditionals/<group>/` 子文件夹（递归扫描）。

**`_convert_dir(src_dir, dst_dir, from_resolution, image_configs, scale, skip_stems, recursive)`**
内部辅助函数。枚举 `src_dir` 中的 `.c` 文件（当 `recursive=True` 时递归枚举），为每个文件解析 PNG 源文件，并调用 `convert_one`。保留相对于 `src_dir` 的子文件夹结构。

#### CLI 参考

```bash
# Single file, no resize
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out

# Single file, scale 2x before conversion
python tools/build_scripts/png_to_lvgl_c.py \
    --png resources/res_320_240/Ok_b/ok_b.png \
    --out-dir /tmp/out \
    --scale 2

# Batch: regenerate CNC static icons for a new resolution
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-cnc-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2

# Batch: regenerate shared (non-CNC) static icons
python tools/build_scripts/png_to_lvgl_c.py \
    --batch-shared-images \
    --from-resolution res_320_240 \
    --to-resolution res_800_480 \
    --scale 2
```

#### 依赖项

| 依赖项 | 必需用途 | 说明 |
|---|---|---|
| `Pillow` (PIL) | `--scale != 1.0` | 在原始尺寸下进行普通转换时不需要 |
| `components/lvgl/scripts/LVGLImage.py` | 所有转换 | 必须存在于克隆的仓库中 |
| `resources_config.py` | 批处理模式 | 只读；与 UI 资源流水线共享 `IMAGES` 列表 |

---

## 模块依赖关系图

```mermaid
graph TD
    UTIL["构建脚本工具与实用程序"]

    UTIL --> DLC["gen_dlc32_split_sdkconfig.py"]
    UTIL --> OTA["gen_ota_initial.py"]
    UTIL --> PNG["png_to_lvgl_c.py"]

    DLC -- "读取/写入" --> DLC_CFG["boards/dlc32_max_lcd/sdkconfig.*"]
    DLC_CFG --> BSP["板级支持包<br/>(build_scripts/build_one.py)"]
    BSP --> BUILD_MGR["构建脚本工具与构建管理"]

    OTA -- "写入" --> OTA_BIN["ota_data_initial_*.bin"]
    OTA_BIN --> BUILD_MGR

    PNG -- "导入" --> RES_CFG["resources_config.py<br/>(tools_build_scripts_ui_resources)"]
    PNG -- "subprocess" --> LVGL_PY["components/lvgl/scripts/LVGLImage.py"]
    PNG -- "生成" --> C_ICONS["main/display/**/*.c<br/>(UI 框架与屏幕)"]
```

---

## 流程

### DLC32 配置拆分流程

```mermaid
sequenceDiagram
    participant DEV as 开发者 / CI
    participant SCRIPT as gen_dlc32_split_sdkconfig.py
    participant FS as boards/dlc32_max_lcd/

    DEV->>SCRIPT: python gen_dlc32_split_sdkconfig.py
    SCRIPT->>FS: parse(sdkconfig.8mb.bt)
    FS-->>SCRIPT: lines[]，keys{}

    SCRIPT->>SCRIPT: transform(..., "bt_serial", ...)
    note right of SCRIPT: 禁用 BLE，仅设置 BR/EDR，<br/>移除 BLE_ONLY_KEYS
    SCRIPT->>FS: 写入 sdkconfig.8mb.bt_serial

    SCRIPT->>SCRIPT: transform(..., "bt_ble", ...)
    note right of SCRIPT: 禁用经典蓝牙，仅设置 BLE，<br/>移除 CLASSIC_ONLY_KEYS
    SCRIPT->>FS: 写入 sdkconfig.8mb.bt_ble

    SCRIPT->>FS: parse(sdkconfig.8mb.wifi)
    FS-->>SCRIPT: lines[]，keys{}
    SCRIPT->>SCRIPT: transform(..., "serial", ...)
    note right of SCRIPT: 禁用蓝牙 + WiFi，<br/>禁用共存协议栈
    SCRIPT->>FS: 写入 sdkconfig.8mb.serial
```

### OTA 二进制文件生成流程

```mermaid
flowchart TD
    START([gen_ota_initial.py --output 路径]) --> HAS_TPL{--template<br/>已提供？}
    HAS_TPL -->|是，文件存在| COPY["shutil.copyfile(template, output)"]
    HAS_TPL -->|否 / 文件缺失| GEN["generate_ota_initial(output)"]
    GEN --> S1["分配 4096 字节的 sector1（0xFF）"]
    S1 --> ENTRY["make_ota_entry(seq=1)"]
    ENTRY --> CRC["crc32(entry[0:28])"]
    CRC --> PACK["将条目打包到 sector1[0:32]"]
    PACK --> S2["分配 4096 字节的 sector2（0xFF）"]
    S2 --> WRITE["将 sector1 + sector2 写入 8192 字节"]
    WRITE --> DONE([输出：ota_data_initial_*.bin])
    COPY --> DONE
```

### PNG 转 LVGL 批量转换流程

```mermaid
flowchart TD
    START([png_to_lvgl_c.py --batch-cnc-images]) --> LOAD_CFG["load_image_configs()<br/>(resources_config.IMAGES)"]
    LOAD_CFG --> ENUM["枚举<br/>main/display/cnc/from_res/... 中的 *.c"]
    ENUM --> NEXT{下一个 .c 文件}
    NEXT -->|stem 在 skip_stems 中| SKIP[跳过]
    SKIP --> NEXT
    NEXT -->|未跳过| FIND["find_source_png(stem, from_res, configs)"]
    FIND -->|未找到| WARN[记录警告并跳过]
    WARN --> NEXT
    FIND -->|已找到| MAYBE_RESIZE{scale != 1.0?}
    MAYBE_RESIZE -->|是| RESIZE["通过 Pillow 调用 resize_png()<br/>输出到临时目录"]
    MAYBE_RESIZE -->|否| PASS[使用原始 PNG]
    RESIZE --> CONV
    PASS --> CONV["子进程：LVGLImage.py<br/>--ofmt C --cf I4"]
    CONV --> PLACE[".c 文件已写入<br/>main/display/cnc/to_res/..."]
    PLACE --> NEXT
    NEXT -->|完成| END([所有图标均已转换])
```

---

## 与构建流水线的集成

这些工具会在整体构建生命周期中特定且不常出现的节点被调用：

```mermaid
timeline
    title Firmware Build Lifecycle - Utility Script Touch Points
    section Preparation (per master-config change)
        Developer or CI : run gen_dlc32_split_sdkconfig.py
    section Asset Generation (per new resolution)
        Developer : run png_to_lvgl_c.py --batch-cnc-images
    section Per-Variant Build
        build_mgr.py : invokes board build_scripts/build_one.py
                     : build_one.py calls idf.py build
    section Flash Bundle Assembly (per variant)
        build_mgr.py / CI : run gen_ota_initial.py --output ota_data_initial.bin
        esptool : flashes firmware + otadata binary
```

`gen_dlc32_split_sdkconfig.py` 和 `png_to_lvgl_c.py` **运行频率较低**（仅在其权威源发生变化时才运行）。`gen_ota_initial.py` 则**针对每个构建变体**运行，作为组装刷写包的一部分，由 `build_mgr.py` 驱动（参见 [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)）。

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [tools_build_scripts_build_management.md](tools_build_scripts_build_management.md) | 编排多变体构建；使用 `gen_ota_initial.py` 生成的 OTA 二进制文件以及 `gen_dlc32_split_sdkconfig.py` 生成的 sdkconfig |
| [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md) | 管理 `ui_resources` 分区流水线；共享 `png_to_lvgl_c.py` 读取的 `resources_config.IMAGES` |
| [Board_Support_Packages.md](Board_Support_Packages.md) | 每个开发板的 `build_scripts/` 封装脚本都会触发依赖这些工具输出的构建链 |
| [dlc32_max_lcd.md](dlc32_max_lcd.md) | DLC32 MAX LCD 开发板——唯一使用 `gen_dlc32_split_sdkconfig.py` 的开发板 |
| [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) | 使用 `png_to_lvgl_c.py` 生成的静态 `.c` 图标文件 |
