---
title: "构建管理 — 构建脚本"
---

# 构建管理 — 构建脚本

## 简介

`tools_build_scripts_build_management` 模块是 Pibot CNC Pendant 项目中用于构建、清理、校验以及报告所有开发板专用固件变体的核心编排层。它同时提供命令行接口和交互式终端接口，用于管理多开发板、多变体的 ESP-IDF 固件构建，强制所有开发板构建脚本保持 CMake 选项的一致性，并收集构建后的内存与 Flash 大小报告。

本模块是更大范围的 [`tools_build_scripts`](tools_build_scripts.md) 工具集的一部分。有关 UI 资源生成，请参阅 [`tools_build_scripts_ui_resources`](tools_build_scripts_ui_resources.md)。有关其他构建工具，请参阅 [`tools_build_scripts_utilities`](tools_build_scripts_utilities.md)。

---

## 架构

该模块由四个 Python 脚本组成，它们协同工作，构成一条流水线：

```mermaid
graph TD
    A["build_mgr.py\n编排器"] -->|"在任何构建之前进行校验"| B["validate_build_scripts.py\nCMake 选项守卫"]
    A -->|"按变体分派"| C["boards/&lt;board&gt;/build_scripts/build_one.py\n单板构建器"]
    A -->|"构建后分析"| D["size_report.py\n尺寸指标辅助工具"]
    A -->|"所有构建完成后"| E["aggregate_size_summary.py\n汇总聚合器"]
    D -->|"写入"| F["installer/&lt;variant&gt;/size_report.txt"]
    E -->|"读取并合并"| F
    E -->|"写入"| G["installer/size_summary.txt"]
```

### 组件角色

| 脚本 | 角色 |
|---|---|
| `build_mgr.py` | 顶层编排器：CLI 与交互模式、变体发现、构建分发、汇总生成 |
| `validate_build_scripts.py` | 构建前守卫：校验每个开发板的 `variants.py` 中的 `ROOT_CMAKE_OPTIONS` 与根目录的 `CMakeLists.txt` 保持一致 |
| `size_report.py` | 构建后辅助工具：运行 `idf.py size`，解析结果（JSON，失败时回退为文本），为每个变体写入报告 |
| `aggregate_size_summary.py` | 独立汇总器：从磁盘重新读取所有 `size_report.txt` 文件，并写入统一的 `size_summary.txt` |

---

## 变体发现

开发板变体在 `build_mgr.py` 中**不是硬编码**的。管理器通过扫描 `boards/` 目录、查找每个开发板的 `build_scripts/variants.py` 来动态发现它们。这使编排器与开发板相关的细节解耦。

```mermaid
flowchart TD
    Start(["collect_variants()"])
    Start --> ListBoards["列出 boards/ 目录"]
    ListBoards --> ForEachBoard["对每个板卡目录"]
    ForEachBoard --> CheckFiles{"variants.py 和\nbuild_one.py 是否存在？"}
    CheckFiles -->|否| Skip["跳过该板卡"]
    Skip --> ForEachBoard
    CheckFiles -->|是| LoadMod["加载 variants.py 模块"]
    LoadMod --> MergeVars["合并 FACTORY_VARIANTS 与 VARIANTS 字典\n（工厂条目在前）"]
    MergeVars --> RegisterTargets["在 targets 字典中注册\n'board/variant' 键"]
    RegisterTargets --> AliasCheck{"简短别名是否已存在于\naliases 中？"}
    AliasCheck -->|否| AddAlias["添加简短别名 → 条目"]
    AliasCheck -->|是| MarkAmbiguous["Mark alias → None\n(ambiguous)"]
    AddAlias --> ForEachBoard
    MarkAmbiguous --> ForEachBoard
    ForEachBoard --> Return(["返回 (targets, aliases)"])
```

每个发现的目标都会以两个键存储：

- **完整键**：`"board_name/variant_name"` —— 始终唯一，可直接在 CLI 上使用。
- **别名键**：`"variant_name"` —— 简短形式的别名。如果同一个变体名称出现在多个开发板上，则设为 `None`（存在歧义）；此时用户必须使用完整的 `board/variant` 形式。

各开发板的 `variants.py` 文件定义了两个在发现过程中使用的字典：

| 字典 | 用途 |
|---|---|
| `FACTORY_VARIANTS` | 工厂固件变体（引导程序、分区、OTA 初始镜像） |
| `VARIANTS` | 常规应用固件变体 |

有关每块开发板的 `variants.py`、`common.py` 和 `build_one.py` 的结构，请参阅[板级支持包](Board_Support_Packages.md)文档。

---

## 构建流水线

### 完整编排流程

```mermaid
sequenceDiagram
    participant User
    participant build_mgr as build_mgr.py
    participant validate as validate_build_scripts.py
    participant build_one as build_one.py（按开发板）
    participant idf as idf.py（ESP-IDF）
    participant size_report as size_report.py
    participant aggregate as aggregate_size_summary.py

    User->>build_mgr: --build_all / --build_board / --build_variant
    build_mgr->>validate: run_validation()
    validate->>validate: 从所有 variants.py 文件中解析 ROOT_CMAKE_OPTIONS
    validate->>validate: 从 CMakeLists.txt 中解析 OPTION() 声明
    validate-->>build_mgr: OK（返回 0）或不匹配时 exit(1)

    build_mgr->>build_mgr: 先执行 collect_variants()，再解析选定的目标
    build_mgr->>build_mgr: 排序：FACTORY_VARIANTS 优先，然后按开发板／变体名称排序

    loop 对于每个选定的变体
        build_mgr->>build_one: subprocess 调用 python build_one.py variant [--dev] [--jobs=N]
        build_one->>idf: idf.py build（CMake 配置 + 编译 + 链接）
        idf-->>build_one: ELF 和二进制产物
        build_one-->>build_mgr: returncode 0 = 成功

        alt 构建成功
            build_mgr->>size_report: run_idf_size_json(build_dir, cwd)
            size_report->>idf: idf.py -B build_dir size --format json --output-file tmp.json
            idf-->>size_report: JSON 指标（或文本回退）
            size_report-->>build_mgr: Dict[str, Optional[int]] metrics
            build_mgr->>size_report: write_variant_report(installer_dir, label, metrics)
            size_report-->>size_report: 已写入 installer/variant/size_report.txt
            Note over build_mgr: 仅适用于常规变体：重新调用 copy_factory_artifacts()<br/>以恢复被 idf.py size 的 cmake 重新运行所覆盖的文件
        else 构建失败
            build_mgr->>build_mgr: _write_failed_variant_report(installer_dir, label)
            Note over build_mgr: 写入 FAILED 标记，以便汇总程序检测到失败
        end
    end

    build_mgr->>aggregate: aggregate_size_summary.main()
    aggregate->>aggregate: 遍历 installer/ 并解析所有 size_report.txt 文件
    aggregate->>size_report: write_summary(repo_root, reports)
    aggregate-->>build_mgr: installer/size_summary.txt 路径

    build_mgr-->>User: 构建汇总表并处理退出代码
```

### 变体排序顺序

`run_all()` 会对选定的目标进行排序，以确保**工厂变体始终在普通变体之前构建**。这样可以保证 bootloader、分区表和 OTA 初始镜像产物在任何普通安装程序尝试打包它们之前就已存在。

```python
# Sort key in run_all(): factory variants → 0, others → 1; then board name, then variant name
selected = sorted(selected, key=lambda e: (0 if "factory" in e[2] else 1, e[1], e[2]))
```

---

## CMake 选项校验

在任何构建或检查之前，`build_mgr.py` 都会无条件运行 `validate_build_scripts.py`（仅在使用 `--list` 时跳过）。当构建脚本引用了 `CMakeLists.txt` 中并不存在的 CMake 选项时，这可以避免浪费编译时间，否则将静默生成配置错误的固件。

```mermaid
flowchart TD
    A(["validate_build_scripts.main()"])
    A --> B["collect_root_option_table()\nParse ROOT_CMAKE_OPTIONS = [...]\nfrom every boards/*/build_scripts/variants.py"]
    B --> C["collect_cmake_options()\nParse OPTION(NAME ...) lines\nfrom root CMakeLists.txt"]
    C --> D{"ROOT_CMAKE_OPTIONS\nmatches CMakeLists.txt?"}
    D -->|"Missing options\nin CMake but not in list"| E["报告：ROOT_CMAKE_OPTIONS 中缺失的项"]
    D -->|"Stale options\nin list but not in CMake"| F["报告：过期条目"]
    E --> Z["return 1 → build_mgr 在任何构建之前退出"]
    F --> Z
    D -->|"集合匹配"| G["collect_build_script_paths()\nAll *.py in boards/*/build_scripts/\nexcluding common.py"]
    G --> H["extract_used_options(path)\nRegex: -DOPTION= patterns\nin each build script"]
    H --> I{"ROOT_CMAKE_OPTIONS 中\n包含所有 -D 选项吗？"}
    I -->|发现无效选项| J["按脚本文件报告\n不支持的 CMake 选项"]
    J --> Z
    I -->|全部有效| K["打印：OK - 一致"]
    K --> Return(["return 0"])
```

**校验排除项**：`PROD_BUILD` 不在检查范围内。它由 `build_mgr.py` 自身直接管理（在调度时注入，而非通过开发板的 `ROOT_CMAKE_OPTIONS`）。

### 校验内容

| 检查项 | 来源 A | 来源 B | 错误条件 |
|---|---|---|---|
| 选项完整性 | `CMakeLists.txt` 中的 `OPTION(...)` 名称 | 所有 `variants.py` 中的 `ROOT_CMAKE_OPTIONS` 列表 | 选项存在于 CMake 中，但不在任何开发板列表中 |
| 选项过期 | `variants.py` 中的 `ROOT_CMAKE_OPTIONS` | `CMakeLists.txt` 中的 `OPTION(...)` 名称 | 选项存在于开发板列表中，但已从 CMake 中移除 |
| 脚本正确性 | 任意 `*.py` 构建脚本中使用的 `-D<OPTION>=` | `ROOT_CMAKE_OPTIONS` 并集 | 脚本使用了 CMake 中未声明的选项 |

---

## 大小报告

每次成功构建后，`build_mgr.py` 都会通过 `size_report.py` 收集内存和 Flash 使用指标，并生成一份便于阅读的报告。

### 指标收集流程

```mermaid
flowchart TD
    A["run_idf_size_json(build_dir, cwd)"]
    A --> B["从 build_dir 中的\nCMakeCache.txt 读取 IDF_TARGET"]
    B --> C["在子进程环境中设置 IDF_TARGET\n覆盖任何过期的 shell 变量"]
    C --> D["运行：idf.py -B build_dir size\n--format json --output-file tmp.json"]
    D --> E{"JSON 输出\n是否成功写入？"}
    E -->|是| F["_extract_from_json(data)\n解析扁平 JSON 字典"]
    E -->|"无 / returncode != 0"| G["回退方案：idf.py -B build_dir size\n纯文本输出"]
    G --> H["_parse_text_size_output(stdout)\n对 ASCII 或 Unicode 表格使用正则表达式"]
    F --> I["字典：dram_used、dram_total、dram_free\niram_used、iram_total、iram_free\nflash_code、flash_data"]
    H --> I
    I --> J["write_variant_report(installer_dir, label, metrics)\n写入 installer/variant/size_report.txt"]
```

### 芯片架构处理

尺寸报告程序透明地处理两种 ESP32 RAM 架构：

| 架构 | 代表芯片 | JSON 键 | 映射为 |
|---|---|---|---|
| 分离式 DRAM + IRAM | ESP32 | `dram_total`、`iram_total` | `dram_*` 与 `iram_*` 分别处理 |
| 合并式 DIRAM | ESP32-S3、ESP32-C3 | `diram_total` | 映射为 `dram_*`（受限的堆内存预算） |

### IDF_TARGET 隔离

`run_idf_size_json()` 直接从 `CMakeCache.txt` 读取目标芯片，并将其作为 `IDF_TARGET` 注入子进程环境。这样可以避免在单次会话中构建多个开发板（它们可能面向不同的芯片）时，由于未在各开发板之间清除 shell 变量而产生的交叉污染。

### 各变体报告格式

写入 `installer/<variant>/size_report.txt`：

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
DRAM         used=      80,596  total=     180,736  free=     100,140 (44.59%)
IRAM         used=      65,400  total=     131,072  free=      65,672 (49.90%)
Flash Code         648,880
Flash Data          72,400
======================================================================
```

当构建失败时，会改为写入一个 `FAILED` 标记，以便聚合器能够检测到：

```
Size report for pibot_pendant_v1_0/8mb_wifi_fluidnc
======================================================================
FAILED
======================================================================
```

### 聚合汇总

`aggregate_size_summary.py` 完全基于磁盘上的 `size_report.txt` 文件运行。在部分完成或被中断的批量构建之后，可以单独运行它来重新生成 `installer/size_summary.txt`，而无需重新构建。

```mermaid
flowchart TD
    A(["aggregate_size_summary.main()"])
    A --> B["Walk installer/ directory\nfor all size_report.txt files"]
    B --> C["parse_size_report(path)\nExtract label + DRAM/IRAM/Flash metrics\nvia regex on report text"]
    C --> D{"Report contains\n'FAILED'?"}
    D -->|是| E["Store (label, None)\nFAILED row in table"]
    D -->|否| F["Store (label, metrics dict)\nData row in table"]
    E --> G["size_report.write_summary(repo_root, all_reports)"]
    F --> G
    G --> H["Sort: successful variants first,\nfailed last; both alphabetical"]
    H --> I["Format padded table:\nVariant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data"]
    I --> J["写入 installer/size_summary.txt"]
    J --> K(["返回摘要路径"])
```

聚合输出示例：

```
Firmware size summary
================================================================
              Variant | DRAM used | DRAM free | DRAM % | IRAM free | Flash code | Flash data
----------------------------------------------------------------
pibot_pendant.../8mb_wifi_fluidnc |    80,596 |   100,140 |  44.6% |    65,672 |    648,880 |     72,400
esp32_3248s035c/4mb_wifi_grbl     |    75,200 |   105,536 |  41.6% |    70,144 |    601,200 |     68,800
================================================================
Generated: 2 ok, 0 failed
```

---

## 交互模式

在不带任何 CLI 参数调用时，`build_mgr.py` 会显示一个带编号的交互提示。上一次会话的选择会被恢复为默认值（在对应选项旁以 `<-- last` 标示，并在提示中用方括号给出默认索引）。

```mermaid
flowchart TD
    A(["No CLI args\ninteractive_select()"])
    A --> B["Load .build_mgr_prefs.json\nDefaults to empty dict if missing"]
    B --> C["Numbered prompt:\nSelect action\nBuild / Clean / Check\nLast choice highlighted"]
    C --> D["Numbered prompt:\nSelect board\nAll boards or specific board\nLast choice highlighted"]
    D --> E{"All boards\nselected?"}
    E -->|是| F["selected = 全部已发现的目标"]
    E -->|否| G["Numbered prompt:\nSelect variant for that board\nAll variants or specific variant\nLast choice highlighted"]
    G --> H["selected = 匹配的目标子集"]
    F --> I{"action == build？"}
    H --> I
    I -->|是| J["是/否提示：开发模式？\n保持日志和快照启用"]
    I -->|否| K["是/否提示：遇到第一个错误时停止？"]
    J --> K
    K --> L["将偏好设置保存到 .build_mgr_prefs.json\n键：action、scope、variant、dev、stop_on_error"]
    L --> M(["run_all(selected, do_clean, do_check,\ndev_mode, stop_on_error)"])
```

偏好设置保存在 `tools/build_scripts/.build_mgr_prefs.json`。该文件会在首次交互式运行时自动创建，并已加入 gitignore。

**向导（a14）：** 这些提示现在是 `_run_wizard()` 的各个步骤，与 `flash_mgr.py` 类似：第一个之后的每一步都有 `B) Back` 选项，并且最后总会显示摘要（Enter 开始，输入数字仅更改该步骤，`B` 返回上一步，`Q` 退出）。更改某个步骤会重新询问因它而失效的后续步骤（例如更换开发板后重新询问型号变体）。对于构建，还有一个 **Clean first** 步骤（是 / 否，保存为 `clean_first`），会在构建前先清理，也就是不使用缓存进行构建。

---

## CLI 参考

```bash
python tools/build_scripts/build_mgr.py [MODE FLAG] [MODIFIERS]
```

### 模式标志（互斥）

| 标志 | 说明 |
|---|---|
| *（无标志）* | 启动交互模式 |
| `--list` / `--list-all` | 列出所有已发现的开发板和变体 |
| `--build_all` | 构建所有开发板上的所有变体 |
| `--build_board BOARD` | 为某个开发板构建所有变体 |
| `--build_variant VARIANT` | 构建一个变体；如有歧义则使用 `board/variant` |
| `--clean_all` | 删除所有变体的构建目录和安装包目录（不重新构建） |
| `--clean_board BOARD` | 清理某个开发板的所有变体 |
| `--clean_variant VARIANT` | 清理一个变体 |
| `--check_all` | 为所有变体校验脚本并执行 `idf.py reconfigure`（不编译） |
| `--check_board BOARD` | 检查某个开发板的所有变体 |
| `--check_variant VARIANT` | 检查一个变体 |

### 修饰标志

| 标志 | 说明 |
|---|---|
| `--dev` | 开发模式：保持开发工具启用（日志、快照）。默认情况下 `PROD_BUILD=ON` 会禁用所有开发工具 |
| `--stop_on_error` | 首次构建失败后立即退出 |
| `--jobs N` | 将 `-j N` 传递给 `idf.py`/ninja。当内存紧张导致 GCC 内部编译器错误崩溃时，请调小该值 |
| `--clean_first`（a14） | 与 `--build_*` 一起使用时：在首次构建**之前**清理所有选定的变体（构建目录和安装包目录），然后再构建它们（不使用缓存）。所有清理工作都先完成：如果在出厂构建之后再清理某个变体，会清除出厂构建已经复制走的安装包产物 |

### 用法示例

```bash
# List all available boards and variants
python tools/build_scripts/build_mgr.py --list

# Build all variants in production mode across all boards
python tools/build_scripts/build_mgr.py --build_all

# Build one board, stop immediately if any variant fails
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --stop_on_error

# Build a variant by short name (only works if unique across all boards)
python tools/build_scripts/build_mgr.py --build_variant 8mb_wifi_fluidnc

# Build a variant on a specific board using the unambiguous full form
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Build with dev tools enabled and 4 parallel compile jobs
python tools/build_scripts/build_mgr.py --build_all --dev --jobs 4

# Clean all boards (removes build + installer dirs; does NOT rebuild)
python tools/build_scripts/build_mgr.py --clean_all

# CMake-only check: validate scripts and reconfigure without compiling
python tools/build_scripts/build_mgr.py --check_all

# Re-aggregate size reports from disk without rebuilding
python tools/build_scripts/aggregate_size_summary.py
```

---

## 目录与文件约定

```
tools/build_scripts/
├── build_mgr.py                    # Orchestrator (this module)
├── validate_build_scripts.py       # CMake option guard (runs before every build)
├── size_report.py                  # Size reporting helpers (idf.py size wrapper)
├── aggregate_size_summary.py       # Standalone disk-based report aggregator
└── .build_mgr_prefs.json           # Interactive mode preferences (auto-created, gitignored)

boards/
└── <board_name>/
    └── build_scripts/
        ├── variants.py             # Defines FACTORY_VARIANTS, VARIANTS, ROOT_CMAKE_OPTIONS
        ├── common.py               # Board helpers: build_variant, check_variant, installer_dir_for
        └── build_one.py            # Entry point invoked by build_mgr per variant

installer/                          # Generated artifacts (gitignored)
├── <variant_name>/
│   ├── size_report.txt             # Per-variant memory/flash report (or FAILED marker)
│   └── *.bin, *.json, ...          # Flashable firmware files produced by CMake
└── size_summary.txt                # Aggregated table across all variants
```

---

## 关键设计决策

### 每次构建前的校验

`validate_build_scripts.py` 会在派发任何构建或检查操作之前无条件调用（但在 `--list` 之前不会）。这样可以尽早发现 `ROOT_CMAKE_OPTIONS` 的偏差——在任何变体被编译之前——而不是在 `CMakeLists.txt` 选项被重命名之后，静默地使用错误的功能标志进行构建。

### 工厂固件优先的构建顺序

`run_all()` 会对选中的目标进行排序，使所有工厂变体在任何普通固件变体之前完成。工厂构建会生成固件安装程序所打包的 bootloader 二进制文件、分区表和 OTA 初始镜像。如果没有这个顺序，普通安装程序可能会打包过期或缺失的工厂组件。

### 尺寸报告后的工厂产物恢复

运行 `idf.py size` 会在内部重新触发 CMake，这可能会重新执行固件构建后钩子，并覆盖已复制到普通固件安装程序目录中的工厂产物。仅对**普通**变体（即 `cwd` 为仓库根目录的变体），`build_mgr.py` 会在尺寸收集之后重新调用开发板 `common.py` 中的 `copy_factory_artifacts()` 来恢复它们。工厂变体自身绝不能调用此函数——它们自己的安装程序目录不存在跨开发板的工厂产物关系。

### 尺寸报告中的 IDF_TARGET 隔离

多开发板会话会依次构建不同的芯片（ESP32、ESP32-S3、ESP32-C3）。如果 shell 中因上一块开发板而设置了 `IDF_TARGET`，`idf.py size` 会因目标不匹配而拒绝执行并失败。`size_report.py` 会从 `CMakeCache.txt` 读取实际目标，并在子进程环境中强制设置它，使尺寸收集不受开发板之间 shell 状态的影响。

### 基于磁盘的聚合

`aggregate_size_summary.py` 从磁盘读取 `size_report.txt` 文件，而不是收集实时指标。这使得在部分完成或被中断的批量构建之后，无需重新构建即可重新运行聚合，并允许只刷新部分变体、而其他变体保留其最后一次写入报告的部分构建。

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| [开发板支持包](Board_Support_Packages.md) | 每个开发板的 `build_scripts/` 目录是 `collect_variants()` 的发现来源。`variants.py`、`common.py` 和 `build_one.py` 文件定义了该构建系统中各开发板的部分。 |
| [tools_build_scripts_ui_resources](tools_build_scripts_ui_resources.md) | 用于生成 UI 资源分区（图片、字体、主题）的兄弟模块。它与固件构建独立运行，但按相同的 `installer/` 约定写入产物。 |
| [tools_build_scripts_utilities](tools_build_scripts_utilities.md) | 包含辅助工具的兄弟模块：OTA 初始镜像生成、sdkconfig 拆分以及 PNG 到 LVGL 的转换。 |
