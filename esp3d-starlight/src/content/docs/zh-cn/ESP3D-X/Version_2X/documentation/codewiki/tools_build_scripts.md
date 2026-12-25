---
title: "工具 —— 构建脚本"
---

# 工具 —— 构建脚本

## 简介

`tools/build_scripts/` 模块是用于构建、校验、体积统计和打包 Pibot CNC 手持控制器固件的核心 Python 工具链。它协调多开发板、多配置的 ESP-IDF 构建；强制保证 CMake 配置的一致性；测量并报告二进制文件大小；并驱动整个 UI 资源生成流水线，产出由 LVGL 在运行时使用的 `ui_resources` 烧录分区。

该模块设计为在宿主机上由开发者运行 —— 绝不在目标 ESP32 上运行。所有脚本均为 Python 3，并通过子进程调用 `idf.py`（ESP-IDF 5.x）和 LVGL 工具来工作。

---

## 架构概述

该模块划分为三个功能层，它们通过定义明确的文件接口和数据接口协同工作：

```mermaid
graph TD
    subgraph Build_Management["构建管理层"]
        BM[build_mgr.py\n构建编排器]
        VBS[validate_build_scripts.py\nCMake 选项防护]
        SR[size_report.py\n各变体指标]
        ASS[aggregate_size_summary.py\n跨变体汇总]
    end

    subgraph UI_Resources["UI 资源流水线"]
        RC[resources_config.py\n图像 + 字体注册表]
        GR[generate_resources.py\n固件构建资源生成器]
        GUR[generate_user_resources.py\nSD 卡覆盖资源生成器]
        GSR[generate_single_resource.py\n单资源补丁文件]
        BUM[build_ui_resources_from_manifest.py\n清单驱动的独立构建器]
        PUK[package_user_resources_kit.py\n可分发套件打包器]
    end

    subgraph Utilities["实用脚本"]
        GDS[gen_dlc32_split_sdkconfig.py\nsdkconfig splitter]
        GOI[gen_ota_initial.py\nOTA data generator]
        PLV[png_to_lvgl_c.py\nPNG to LVGL .c converter]
    end

    BM -->|预检查| VBS
    BM -->|各开发板的 build_one.py| BoardScripts[开发板 build_scripts/]
    BM -->|构建之后| SR
    SR -->|指标| ASS
    BM -->|触发条件| GR
    GR -->|读取| RC
    GR -->|生成| Manifest[ui_resources_manifest_*.json]
    GR -->|生成| BIN[ui_resources_*.bin]
    GR -->|生成| Headers[esp3d_ui_offsets.h\nesp3d_theme_palettes.h\nesp3d_lang_packs.h]
    Manifest -->|被……使用| BUM
    Manifest -->|被……使用| GSR
    Manifest -->|被……使用| PUK
    GUR -->|读取| RC
    GUR -->|读取| UserOverrides[用户覆盖文件]
    GUR -->|生成| SDBin[ui_resources.bin\nSD 卡根目录]
    PUK -->|捆绑包| Kit[ui_resources_kit/\ndefaults/ + 脚本 + README]
    PLV -->|包装| LVGL[LVGLImage.py]
    GR -->|包装| LVGL
```

### 关键数据流

```mermaid
flowchart LR
    VPY[variants.py\n每个开发板] -->|发现| BM[build_mgr.py]
    BM -->|build_one.py variant| ESP[idf.py build\nESP-IDF]
    ESP -->|ELF + map 文件| SR[size_report.py]
    SR -->|size_report.txt| INST[installer/variant/]
    INST -->|聚合| SUM[installer/size_summary.txt]

    RC[resources_config.py] --> GR[generate_resources.py]
    PNG[resources/res/*.png] --> GR
    FC[resources/fonts/res/*.c] --> GR
    GR --> BIN[ui_resources_*.bin\n烧录]
    GR --> MAN[清单 JSON]
    GR --> HDR[C 头文件\n固件源码]
    MAN --> PUK[package_user_resources_kit.py]
    PUK --> KIT[ui_resources_kit/\n面向最终用户的 zip]
```

---

## 子模块

### 1. 构建管理

核心构建编排与质量强制执行脚本。

| 脚本 | 作用 |
|---|---|
| `build_mgr.py` | 顶层入口。从 `boards/*/build_scripts/variants.py` 中发现所有开发板/变体组合，提供交互式和 CLI 模式，将构建任务委派给各开发板的 `build_one.py`，并收集尺寸指标。 |
| `validate_build_scripts.py` | 在每次构建前自动运行。交叉检查开发板构建脚本中使用的所有 CMake 选项都存在于 `CMakeLists.txt` 中，并且 `ROOT_CMAKE_OPTIONS` 列出了其中声明的每一个选项。 |
| `size_report.py` | 在每次成功构建后调用 `idf.py size --format json`，解析 JSON（并以纯文本作为回退），并在 `installer/` 下为每个变体写入人类可读的 `size_report.txt`。 |
| `aggregate_size_summary.py` | 在完整运行后遍历所有 `installer/<variant>/size_report.txt` 文件，生成对齐的表格 `installer/size_summary.txt`，比较所有变体的 DRAM/IRAM/Flash。 |

→ 完整细节请参阅 **[tools_build_scripts_build_management.md](tools_build_scripts_build_management.md)**。

---

### 2. UI 资源流水线

用于构建、定制和分发 `ui_resources` 闪存分区的脚本。该分区存放 LVGL 格式的图像、序列化字体数据块、主题调色板数据和语言包 —— 它们在运行时从闪存加载，无需 LVGL 将其包含为 C 数组。

| 脚本 | 作用 |
|---|---|
| `resources_config.py` | 唯一数据源：声明每一个 `ImageConfig` 和 `FontConfig` 条目及其源文件、LVGL 颜色格式和变体组过滤器（`shared`、`cnc`、`fluidnc`、`wifi`、`bt` 等）。 |
| `generate_resources.py` | 固件构建时的生成器。通过 `LVGLImage.py` 转换 PNG，将字体 `.c` 文件序列化为数据块，用 ESP3 头 + 目录 + 数据组装二进制分区，并输出三个 C 头文件。同时为下游工具生成 JSON 清单。 |
| `generate_user_resources.py` | 面向用户的 SD 卡更新生成器。使用 `--overrides` 文件夹中叠加在仓库默认资源之上的自定义 PNG/字体，重建完整的 `ui_resources.bin`。输出始终命名为 `ui_resources.bin`，以便固件更新服务识别。 |
| `generate_single_resource.py` | 生成单个资源的 SD 卡补丁文件（图像为 `.bin`，字体为 `.fnt`）。固件的 `/esp3dres/` 更新路径会对其进行校验、就地写入，并将文件重命名为 `.ok` 或 `.bad`。 |
| `build_ui_resources_from_manifest.py` | 与仓库无关的独立构建器。只需要一个清单 JSON + 一个默认资源文件夹（+ 可选的 overrides 文件夹）—— 无需 `resources_config.py`。为收到套件的最终用户设计。 |
| `package_user_resources_kit.py` | 组装一个自包含的可分发套件：清单、所有默认资源的扁平副本、独立构建脚本、转换器，以及从 `docs/user documentation/` 复制的 README。 |

→ 完整细节请参阅 **[tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)**。

---

### 3. 实用工具脚本

处理特定一次性构建任务的独立辅助工具。

| 脚本 | 作用 |
|---|---|
| `gen_dlc32_split_sdkconfig.py` | 通过基于正则表达式的键操作启用/禁用蓝牙子协议栈和 Wi-Fi，将 DLC32 MAX LCD 共享的 `sdkconfig.8mb.bt` / `.wifi` 基础配置转换为三种传输方式专用变体（`bt_serial`、`bt_ble`、`serial`）。 |
| `gen_ota_initial.py` | 生成 8 KB 的 `ota_data_initial.bin`，告诉 ESP-IDF 引导程序在首次上电时启动 `ota_0`（app0）分区，并在 `esp_ota_select_entry_t` 中带有有效的 CRC32。 |
| `png_to_lvgl_c.py` | 将一个或多个 PNG 转换为 LVGL v9 的 `.c` 图像源文件（不是 `ui_resources` 分区路径 —— 而是 `main/display/cnc/<fw>/<resolution>/images/` 下静态编译的图标集）。支持针对新的显示分辨率批量重新生成，并可选择缩放。 |

→ 完整细节请参阅 **[tools_build_scripts_utilities.md](tools_build_scripts_utilities.md)**。

---

## 分区二进制格式

所有资源生成器（`generate_resources.py`、`generate_user_resources.py`、`build_ui_resources_from_manifest.py`）都生成布局完全相同的二进制文件，因此固件的 `esp3d_resources_init()` 可以接受其中任何一个：

```
Offset  Size   Content
------  -----  -------
0       4      Magic: 'ESP3'
4       12     Variant key (ASCII, NUL-padded): e.g. 'wifi_grblhal\0'
16      2      num_images  (uint16_t LE)
18      2      num_fonts   (uint16_t LE, includes palettes + lang slots)
20      4      data_section_offset (uint32_t LE)
24      N×20   Image directory entries (id, cf, flags, w, h, stride, reserved, offset, size)
...     M×16   Font directory entries (id, reserved, offset, size, slot_size)
...     pad    Alignment to 4 bytes
[dso]   ...    Image pixel blobs (4-byte aligned, tightly packed)
...     ...    Font blobs (equal padded slots)
...     ...    Language pack slots (LANG_SLOT_SIZE each, 3 total)
...     ...    Theme palette slots (PALETTE_BLOB_SIZE + THEME_NAME_SIZE each)
```

资源在运行时通过 **16 位 djb2 ID**（由资源名称哈希得到）解析，而不是通过字节偏移量——即使资源大小发生变化，也能保证布局升级安全。

---

## 构建工作流

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant BM as build_mgr.py
    participant VBS as validate_build_scripts.py
    participant BO as build_one.py（每块开发板）
    participant IDF as idf.py（ESP-IDF）
    participant SR as size_report.py
    participant GR as generate_resources.py
    participant ASS as aggregate_size_summary.py

    Dev->>BM: python build_mgr.py --build_all
    BM->>VBS: 运行验证
    VBS-->>BM: 通过 / 失败
    loop 针对每块开发板/变体
        BM->>BO: python build_one.py variant
        BO->>IDF: idf.py build（cmake + ninja）
        IDF-->>BO: 固件产物
        BO->>GR: generate_resources.py（通过 postbuild）
        GR-->>BO: ui_resources_*.bin + 头文件
        BO-->>BM: 返回码
        BM->>SR: idf.py size --format json
        SR-->>BM: metrics 字典
        BM->>BM: 写入 installer/variant/size_report.txt
    end
    BM->>ASS: 汇总所有报告
    ASS-->>BM: installer/size_summary.txt
    BM-->>Dev: 汇总表 + 退出码
```

---

## 与其他模块的关系

- **开发板支持包**：`boards/*/build_scripts/` 下的每个开发板都提供 `variants.py`、`common.py` 和 `build_one.py`——由 `build_mgr.py` 调用并统一调度。各开发板的变体定义请参见对应开发板的文档。
- **UI 框架与屏幕**：`generate_resources.py` 生成的 C 头文件（`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h`、`esp3d_lang_packs.h`）直接编译进固件，并由 `main/display/esp3d_resources.cpp` 使用。关于这些资源在运行时如何加载，请参见 [UI 框架与屏幕](UI_Framework_and_Screens.md) 模块。
- **存储与配置**：当触发 SD 卡更新时，`ui_resources` 分区二进制文件由 `ESP3DUpdateService` 刷写（参见 `main/modules/update/esp3d_update_service.cpp`）。关于更新服务，请参见 [存储与配置](Storage_and_Configuration.md) 模块。
- **[工具 — UI Studio](tools_ui_studio.md)**：UI Studio 使用相同的 `resources_config.py` 和资源管线进行实时预览与导出。

---

## 常见调用方式

```bash
# Interactive build (prompts for board, variant, action)
python tools/build_scripts/build_mgr.py

# Build all variants across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build one specific variant (disambiguate with board/variant if needed)
python tools/build_scripts/build_mgr.py --build_variant 4mb_bt_fluidnc

# List all available targets
python tools/build_scripts/build_mgr.py --list

# Validate CMake options without building
python tools/build_scripts/validate_build_scripts.py

# Generate UI resources for a specific variant + board
python tools/build_scripts/generate_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv

# Build a customized ui_resources.bin for SD-card flashing
python tools/build_scripts/generate_user_resources.py \
    --variant 4mb_bt_fluidnc \
    --resolution res_320_240 \
    --partition-csv boards/pibot_pendant_v1_0/partitions_4mb.csv \
    --overrides my_custom_icons/ \
    --out ui_resources.bin

# Generate a single-asset SD patch file
python tools/build_scripts/generate_single_resource.py image \
    --name wifi_client \
    --png my_wifi_client.png \
    --manifest build/4mb_bt_fluidnc/ui_resources_manifest_4MB_bt_fluidnc.json

# Generate OTA data initial binary
python tools/build_scripts/gen_ota_initial.py --output ota_data_initial_4MB.bin
```


## 设计文档（代码仓库）

- [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md)
- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
