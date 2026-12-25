---
title: "ESP32-S3 HMI43V3 构建脚本"
---

# ESP32-S3 HMI43V3 构建脚本

`esp32s3_hmi43v3_build_scripts` 模块为 **ESP32-S3 HMI43V3** 面板提供面向该开发板的 Python 构建编排——这是一块 4.3 英寸、800×480 分辨率的显示板，采用 RM68120 控制器，通过 Intel 8080（i80）并行接口连接。这些脚本定义了每一种受支持的固件变体，驱动 ESP-IDF 工具链，重新生成 UI 资源分区，组装出厂产物，并生成可直接刷写的安装器目录——全部只需一条命令。

---

## 模块概述

该模块位于 `boards/esp32s3_hmi43v3/build_scripts/`，恰好由三个文件组成。这一结构与项目中每个开发板所采用的**相同模式**一致（参见 [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md)、[pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) 等）。

| 文件 | 作用 |
|---|---|
| `build_one.py` | CLI 入口——解析参数、确定变体，并委托给 `common.py` |
| `common.py` | 构建编排引擎——全部流水线逻辑、路径辅助函数、IDF 调用 |
| `variants.py` | 变体注册表——每种受支持固件配置对应的 CMake 标志矩阵 |

### 开发板标识

| 属性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 闪存 | 8 MB |
| 显示屏 | 4.3″ 800×480 RM68120，通过 Intel 8080（i80） |
| 触摸 | 电容式（I²C） |
| `IDF_TARGET` | `esp32s3` |
| 分辨率标记 | `res_800_480` |
| 分区 CSV | `partitions_8mb.csv` |

在运行时初始化该硬件的 BSP 层记录于 [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)。出厂恢复应用记录于 [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)。

---

## 架构

```mermaid
graph TD
    subgraph Developer["开发者 / CI"]
        A["build_one.py &lt;variant&gt;"]
        B["build_mgr.py"]
    end

    subgraph BuildScripts["boards/esp32s3_hmi43v3/build_scripts/"]
        C["build_one.py\n(CLI 入口点)"]
        D["common.py\n(流水线引擎)"]
        E["variants.py\n(变体注册表)"]
    end

    subgraph ExternalTools["外部工具"]
        F["tools/build_scripts/generate_resources.py"]
        G["tools/build_scripts/package_user_resources_kit.py"]
        H["tools/flash_scripts/flash_mgr.py"]
        I["ESP-IDF idf.py"]
    end

    subgraph Outputs["构建输出"]
        J["build/esp32s3_hmi43v3_&lt;variant&gt;/\n(CMake / ELF / .bin)"]
        K["installer/ESP32S3_HMI43V3_&lt;variant&gt;/\n(可烧录产物)"]
        L["Factory/installer/ESP3D-FACTORY_8MB/\n(引导程序 + 分区)"]
    end

    A --> C
    B --> C
    C --> E
    C --> D
    E --> D
    D --> F
    D --> I
    D --> G
    D --> H
    D --> L
    I --> J
    F --> J
    D --> K
    L --> K
    J --> K
```

---

## 文件说明

### `build_one.py` — 命令行入口

提供直接的单一变体构建命令。它是供人工使用的接口；自动化的多变体构建使用 `build_mgr.py`（参见 [tools_build_scripts.md](tools_build_scripts.md)）。

**函数：`main()`**

```
Usage: python build_one.py <variant_name> [--clean] [--check]
```

| 标志 | 作用 |
|---|---|
| _（无）_ | 完整构建：资源 + 固件 + 构建后步骤 |
| `--clean` | 清除构建目录和安装目录，然后退出 |
| `--check` | 仅 CMake 配置（`idf.py reconfigure`）— 不编译 |

**解析逻辑：**

```mermaid
flowchart TD
    Start([调用 build_one.py]) --> ParseArgs[解析 sys.argv]
    ParseArgs --> MergeVariants["all_variants = FACTORY_VARIANTS ∪ VARIANTS"]
    MergeVariants --> HasName{Name argument\nprovided?}
    HasName -- 否 --> PrintUsage[Print usage + variant list\nexit 1]
    HasName -- 是 --> KnownVariant{Name in\nall_variants?}
    KnownVariant -- 否 --> PrintError[Print error\nexit 1]
    KnownVariant -- 是 --> CheckFlag{--check\nin args?}
    CheckFlag -- 是 --> CheckVariant["check_variant(config)"]
    CheckFlag -- 否 --> BuildVariant["build_variant(config)"]
    CheckVariant --> Exit([以返回码退出])
    BuildVariant --> Exit
```

---

### `variants.py` — 变体注册表

以 Python 字典的形式定义所有支持的固件配置。每个条目都是一个由 `build_variant()` 使用的**变体配置**。

#### `make_variant_args(*on_flags)`

用于构造干净、可复现的 CMake 参数列表的核心辅助函数。它遵循**先全部 OFF 再开启 ON**的原则：

1. `ROOT_CMAKE_OPTIONS` 列举整个项目的所有已知 CMake 选项（开发板、内存大小、传输方式、固件目标、服务）。
2. `DEFAULT_OFF_CMAKE_ARGS` 将每一项展开为 `-D <OPTION>=OFF`，将所有选项重置为已知基线。
3. `make_variant_args(*on_flags)` 复制 `DEFAULT_OFF_CMAKE_ARGS`，并将每个请求的标志作为 `-D <FLAG>` 追加（该标志必须自带 `=ON` 后缀）。

```python
# Example internal expansion for 8mb_wifi_fluidnc:
make_variant_args(
    "ESP32S3_HMI43V3=ON",
    "MEMORY_8_MB=ON",
    "TARGET_FW_FLUIDNC=ON",
    "SERIAL_SERVICE=ON",
    "WIFI_SERVICE=ON",
    "TFT_UI_SERVICE=ON",
    "TFT_TOUCH_SERVICE=ON",
    "MDNS_SERVICE=ON",
    "SOCKET_CLIENT_SERVICE=ON",
    "UPDATE_SERVICE=ON",
    "LUA_INTERPRETER_SERVICE=ON",
)
# Result: [..., -D ESP32S3_HMI43V3=OFF, ..., -D ESP32S3_HMI43V3=ON, ...]
#   All 60+ options forced OFF first, then only the 11 above set ON.
```

这可以确保上一次构建遗留的 CMakeCache 值不会混入新的配置。

#### 变体配置结构

`VARIANTS` 和 `FACTORY_VARIANTS` 中的每个条目都是一个包含四个键的 dict：

| 键 | 类型 | 描述 |
|---|---|---|
| `name` | `str` | 人类可读的标识符，同时用作构建目录后缀 |
| `cmake` | `list[str]` | 由 `make_variant_args()` 生成的完整 cmake 参数列表 |
| `cwd` | `str` | `idf.py` 的工作目录 —— 常规变体为 `REPO_ROOT`，工厂变体为 `FACTORY_DIR` |
| `build_dir` | `str` | 专用 CMake 构建目录的绝对路径 |

#### 已定义的变体

##### 固件变体（`VARIANTS`）

| 变体名称 | 内存 | 传输方式 | CNC 固件 | 附加服务 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | 串口 + WiFi | FluidNC | mDNS、Socket Client、Lua |
| `8mb_serial_fluidnc` | 8 MB | 串口 | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | 串口 | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | 串口 + WiFi | grblHAL | mDNS、Socket Client |

所有固件变体共用：`ESP32S3_HMI43V3=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`UPDATE_SERVICE=ON`。

##### 工厂变体（`FACTORY_VARIANTS`）

| 变体名称 | 用途 | `cwd` |
|---|---|---|
| `factory_8mb` | 刷写到工厂分区的恢复/测试应用程序 | `boards/esp32s3_hmi43v3/Factory/` |

工厂构建会生成 `bootloader_8MB.bin` 和分区表二进制文件，它们是所有常规固件变体的**必要前提**（见 [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md)）。

#### 变体命名约定

```
{memory_mb}mb_{transport}_{firmware}

Examples:
  8mb_wifi_fluidnc
  8mb_serial_grbl
  8mb_wifi_grblhal
```

同样的约定也驱动 `common.py` 中的 `build_config_name()` 来推导安装包输出目录名（`ESP32S3_HMI43V3_8MB_wifi_fluidnc` 等），并驱动 `resource_variant_string()` 来选择正确的 UI 分区配置。

---

### `common.py` — 构建编排引擎

包含全部流水线逻辑。它同时被 `build_one.py` 和项目级的 `build_mgr.py` 导入。

#### 路径常量

| 常量 | 值 | 用途 |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_hmi43v3/build_scripts/` | 这些脚本所在位置 |
| `BOARD_ROOT` | `boards/esp32s3_hmi43v3/` | 该开发板目录树的根目录 |
| `REPO_ROOT` | 仓库根目录 | 常规固件变体的 `cwd` |
| `IDF_PATH` | `$IDF_PATH` 环境变量或 Windows 默认值 | ESP-IDF 安装目录 |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` | ESP-IDF 构建入口 |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` | UI 分区生成器 |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` | 工具包打包器 |
| `RESOLUTION` | `"res_800_480"` | 开发板显示分辨率标记 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | 该开发板强制要求的 IDF 目标 |

#### `build_variant(config)` — 完整构建流水线

主要的公开函数。执行完整流程，生成可刷写的安装包目录：

```mermaid
flowchart TD
    Start([调用了 build_variant]) --> CleanCheck{--clean\nin argv?}
    CleanCheck -- 是 --> CleanBuildDir[clean_build_dir\nbuild_dir]
    CleanBuildDir --> CleanFactory{cwd !=\nREPO_ROOT?}
    CleanFactory -- 是 --> CleanParent[Also clean parent\nbuild dir if CMakeCache present]
    CleanFactory -- 否 --> CleanInstaller[清理 installer_dir]
    CleanParent --> CleanInstaller
    CleanInstaller --> ReturnZero([return 0])

    CleanCheck -- 否 --> PrepareDir["prepare_build_dir(build_dir)\n→ create dir + write .idf_target marker"]
    PrepareDir --> GenResources["generate_resources(cmake_args, build_dir)\n→ ui_resources_*.bin + esp3d_ui_offsets.h"]
    GenResources --> ResourceOK{result == 0?}
    ResourceOK -- 否 --> FailResources([FAILED: resources\nreturn rc])
    ResourceOK -- 是 --> CMakeBuild["run_cmake_build(cmake_args, cwd, build_dir)\n→ idf.py -B build_dir &lt;cmake_args&gt; build"]
    CMakeBuild --> BuildOK{result == 0?}
    BuildOK -- 否 --> FailBuild([FAILED: cmake\nreturn rc])
    BuildOK -- 是 --> SizeReport["_show_size_report()\n→ idf.py size"]
    SizeReport --> IsRegular{cwd ==\nREPO_ROOT?}
    IsRegular -- 否 --> SuccessFactory([OK：工厂变体])
    IsRegular -- 是 --> CopyFactory["copy_factory_artifacts(cmake_args)\n→ 引导程序 + 分区"]
    CopyFactory --> FactoryOK{result == 0?}
    FactoryOK -- 否 --> FailFactory([失败：工厂产物\nreturn 1])
    FactoryOK -- 是 --> CopyUI["_copy_ui_resources_bin()\n→ ui_resources_*.bin → installer_dir"]
    CopyUI --> PackageKit["_package_user_resources_kit()\n→ installer_dir/ui_resources_kit/"]
    PackageKit --> LogArtifacts["_log_firmware_artifacts()\n→ installer_history.log"]
    LogArtifacts --> FlashMap["generate_flash_map()\n→ flash_map.json"]
    FlashMap --> SuccessRegular([OK：常规变体])
```

#### `check_variant(config)` — 配置校验

运行 `idf.py reconfigure`（仅执行 CMake 配置步骤，不编译）。用于在不进行完整编译的情况下快速校验 CMake 标志。

```mermaid
sequenceDiagram
    participant CLI as build_one.py --check
    participant CV as check_variant()
    participant IDF as idf.py reconfigure

    CLI->>CV: 配置字典
    CV->>CV: prepare_build_dir()
    CV->>IDF: subprocess(idf.py -B build_dir cmake_args reconfigure)
    IDF-->>CV: 退出码
    CV-->>CLI: 退出码（0 = 正常）
```

#### 辅助函数参考

| 函数 | 返回值 | 用途 |
|---|---|---|
| `parse_cmake_flags(cmake_args)` | `dict` | 从 cmake 参数列表中提取 `-D KEY=VALUE` 键值对 |
| `build_config_name(cmake_args)` | `str` | 派生出 `ESP32S3_HMI43V3_8MB_wifi_fluidnc` 风格的安装器目录名 |
| `resource_variant_string(cmake_args)` | `str or None` | 为 `generate_resources.py --variant` 派生出 `8mb_wifi_fluidnc` 风格的字符串 |
| `installer_dir_for(config)` | `str or None` | 返回某个配置对应的安装器输出目录的绝对路径 |
| `prepare_build_dir(build_dir)` | — | 创建构建目录并写入 `.idf_target`；若目标发生变更则清空该目录 |
| `_ensure_clean_build_dir(build_dir)` | — | 若 `.idf_target` 与 `EXPECTED_IDF_TARGET` 不一致，则清空 build_dir |
| `clean_build_dir(build_dir)` | — | 带日志记录的 `shutil.rmtree` 封装 |
| `ensure_idf_py()` | — | 校验 `IDF_PY` 是否存在；若不存在则以退出码 1 退出并给出说明 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `int` | 在正确的环境下调用 `idf.py -B build_dir … build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `int` | 调用 `idf.py -B build_dir … reconfigure` |
| `generate_resources(cmake_args, build_dir)` | `int` | 调用 `generate_resources.py` 生成 UI 分区二进制文件 |
| `copy_factory_artifacts(cmake_args)` | `int` | 从出厂安装器目录复制 bootloader/partition 二进制文件；若缺失则自动构建出厂版本 |
| `_factory_artifacts_complete(source_dir)` | `bool` | 仅当出厂安装器目录中存在 `bootloader_*.bin` 时返回 True |
| `_build_missing_factory(source_dir)` | `int` | 查找并重新构建与给定安装器目录匹配的出厂变体 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | — | 将 `ui_resources_*.bin` 从 build_dir 复制到 installer_dir |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | `int` | 运行 `package_user_resources_kit.py` 以组装独立的自定义资源包 |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | — | 向 `installer_history.log` 追加带时间戳的 FIRMWARE 段落 |
| `_show_size_report(build_dir, cwd)` | — | 在构建成功后运行 `idf.py size` |
| `generate_flash_map(config)` | — | 调用 `flash_mgr.py --generate` 生成 `flash_map.json` |
| `_get_jobs_env_value()` | `str or None` | 从 argv 中读取 `--jobs=N`，用于 `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 数据流

```mermaid
flowchart LR
    subgraph Inputs
        V["variants.py\n（cmake 标志）"]
        ENV["环境\nIDF_PATH、--jobs=N"]
        CSV["partitions_8mb.csv"]
        BR["boards/esp32s3_hmi43v3/\nresources/（可选）"]
    end

    subgraph Pipeline["common.py 流水线"]
        GR["generate_resources.py\n--variant --resolution\n--partition-csv"]
        IDF["idf.py build\n（CMake + ninja）"]
        FA["copy_factory_artifacts\nbootloader_8MB.bin\npartitions_8MB.bin"]
        KIT["package_user_resources_kit.py"]
        FM["flash_mgr.py --generate"]
    end

    subgraph BuildDir["build/esp32s3_hmi43v3_&lt;variant&gt;/"]
        UB["ui_resources_8mb_*.bin"]
        OH["esp3d_ui_offsets.h"]
        ELF[".elf"]
        BIN["firmware.bin"]
        UM["ui_resources_manifest_*.json"]
    end

    subgraph InstallerDir["installer/ESP32S3_HMI43V3_8MB_&lt;transport&gt;_&lt;fw&gt;/"]
        BL["bootloader_8MB.bin"]
        PT["partitions_8MB.bin"]
        FW["firmware_8MB.bin"]
        UIB["ui_resources_8mb_*.bin"]
        KD["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
    end

    V --> GR
    CSV --> GR
    BR --> GR
    GR --> UB
    GR --> OH
    GR --> UM
    V --> IDF
    OH --> IDF
    ENV --> IDF
    IDF --> ELF
    IDF --> BIN
    FA --> BL
    FA --> PT
    UB --> UIB
    UM --> KIT
    KIT --> KD
    BIN --> FW
    FM --> FM2
```

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在执行任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件可适配带日志或不带日志的变体（构建尾部信息，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 组件交互

```mermaid
graph TD
    subgraph build_one["build_one.py"]
        BO_main["main()"]
    end

    subgraph variants["variants.py"]
        MV["make_variant_args()"]
        VDICT["VARIANTS 字典"]
        FDICT["FACTORY_VARIANTS 字典"]
        MV --> VDICT
        MV --> FDICT
    end

    subgraph common["common.py"]
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        RCC["run_cmake_check()"]
        PBD["prepare_build_dir()"]
        CFA["copy_factory_artifacts()"]
        BMF["_build_missing_factory()"]
        FAC["_factory_artifacts_complete()"]
        CUB["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        GFM["generate_flash_map()"]
        LFA["_log_firmware_artifacts()"]
        BCN["build_config_name()"]
        RVS["resource_variant_string()"]
        PCF["parse_cmake_flags()"]

        BV --> PBD
        BV --> GR
        BV --> RCB
        BV --> CFA
        BV --> CUB
        BV --> PUK
        BV --> LFA
        BV --> GFM
        CV --> PBD
        CV --> RCC
        CFA --> FAC
        CFA --> BMF
        BMF --> BV
        GR --> RVS
        RVS --> PCF
        BCN --> PCF
    end

    BO_main --> VDICT
    BO_main --> FDICT
    BO_main --> BV
    BO_main --> CV
```

---

## 工厂构件依赖

常规固件变体需要由工厂变体生成的 bootloader 和分区二进制文件。`common.py` 会自动强制执行这一依赖关系：

```mermaid
sequenceDiagram
    participant BV as build_variant(regular)
    participant CFA as copy_factory_artifacts()
    participant FAC as _factory_artifacts_complete()
    participant BMF as _build_missing_factory()
    participant BVF as build_variant(factory_8mb)
    participant FS as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CFA: cmake_args（MEMORY_8_MB=ON）
    CFA->>FAC: 检查 source_dir
    FAC-->>CFA: False（缺失或为空）
    CFA->>BMF: source_dir
    BMF->>BVF: 构建出厂版本
    BVF->>FS: 写入 bootloader_8MB.bin + partitions_8MB.bin
    BMF-->>CFA: 0（成功）
    CFA->>FAC: 再次检查 source_dir
    FAC-->>CFA: True
    CFA->>CFA: 将文件复制到 installer_dir
    CFA-->>BV: 0（成功）
```

`_factory_artifacts_complete()` 会校验 `bootloader_*.bin` 文件是否存在（而不仅仅是目录是否存在），因为 CMake 在配置阶段就会创建目标目录，但只有在工厂构建成功之后才会填充该目录。

---

## IDF 目标防护

为防止在不同 `IDF_TARGET` 值之间切换时产生损坏的构建，`prepare_build_dir()` 会写入一个 `.idf_target` 标记文件，并在每次调用时对其进行校验：

```mermaid
flowchart TD
    A["prepare_build_dir(build_dir)"] --> B{build_dir\n存在？}
    B -- 否 --> Create[mkdir + 写入 .idf_target = 'esp32s3']
    B -- 是 --> C{.idf_target\n文件存在？}
    C -- 否 --> D[cached = None]
    C -- 是 --> E[读取缓存的目标字符串]
    D --> F{cached ==\n'esp32s3'？}
    E --> F
    F -- 否 --> G["shutil.rmtree(build_dir)\n然后 mkdir + 写入标记"]
    F -- 是 --> H[build_dir 保持原样即可]
```

---

## 构建输出布局

完成一次完整的常规变体构建后，会生成以下目录结构：

```
build/
└── esp32s3_hmi43v3_8mb_wifi_fluidnc/        # CMake build artifacts
    ├── .idf_target                            # Target marker ('esp32s3')
    ├── esp3d_ui_offsets.h                     # Generated UI offset header
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI resources partition binary
    ├── ui_resources_manifest_8mb_wifi_fluidnc.json
    ├── firmware.elf
    └── ...

installer/
└── ESP32S3_HMI43V3_8MB_wifi_fluidnc/         # Flashable artifacts
    ├── bootloader_8MB.bin                     # From factory build
    ├── partitions_8MB.bin                     # From factory build
    ├── firmware_8MB.bin                       # Main application binary
    ├── ui_resources_8mb_wifi_fluidnc.bin      # UI partition binary
    ├── flash_map.json                         # Flash addresses + offsets
    ├── installer_history.log                  # Timestamped build provenance
    └── ui_resources_kit/                      # Standalone customization kit
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── ...

boards/esp32s3_hmi43v3/Factory/installer/
└── ESP3D-FACTORY_8MB/                         # Factory variant outputs
    ├── bootloader_8MB.bin
    └── partitions_8MB.bin
```

---

## CMake 标志分类

`variants.py` 中的 `ROOT_CMAKE_OPTIONS` 列举了所有项目级选项。与本开发板相关的类别如下：

| 类别 | 本开发板使用的选项 |
|---|---|
| **开发板选择** | `ESP32S3_HMI43V3` |
| **闪存** | `MEMORY_8_MB` |
| **PSRAM** | _（当前变体中未使用）_ |
| **CNC 固件目标** | `TARGET_FW_FLUIDNC`, `TARGET_FW_GRBLHAL`, `TARGET_FW_GRBL` |
| **通信** | `SERIAL_SERVICE`, `WIFI_SERVICE`, `SOCKET_CLIENT_SERVICE` |
| **显示 / 触摸** | `TFT_UI_SERVICE`, `TFT_TOUCH_SERVICE` |
| **发现** | `MDNS_SERVICE` |
| **脚本** | `LUA_INTERPRETER_SERVICE` |
| **OTA** | `UPDATE_SERVICE` |

`ROOT_CMAKE_OPTIONS` 中的所有其他选项都会被 `make_variant_args()` 强制设为 `OFF`，以防止任何残留的 CMakeCache 状态影响输出。

有关完整的选项列表及其相互关系（合理性检查、互斥关系），请参阅 [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)。

---

## 并行构建支持

`idf.py` 没有原生的 `-j` / `--jobs` 选项。并行度通过 `CMAKE_BUILD_PARALLEL_LEVEL` 环境变量传递，底层的 `cmake --build` 步骤无论使用哪种生成器（Ninja 或 Make）都会遵循该变量：

```python
# _get_jobs_env_value() reads --jobs=N injected by build_mgr.py,
# then sets env["CMAKE_BUILD_PARALLEL_LEVEL"] = N before subprocess.run().
```

`build_mgr.py`（参见 [tools_build_scripts.md](tools_build_scripts.md)）在并行调用各开发板的构建脚本时会注入 `--jobs=N`。

---

## UI 资源集成

在任何固件编译之前，`generate_resources()` 都会使用完全相同的变体标志调用 `generate_resources.py`，从而确保：

1. `ui_resources` 分区二进制文件与 `partitions_8mb.csv` 定义的 flash 布局一致。
2. 生成的 `esp3d_ui_offsets.h` 头文件在 C++ 编译器读取它之前已存在于构建目录中。
3. 当 `boards/esp32s3_hmi43v3/resources/` 目录存在时，会应用其中针对特定开发板的 UI 覆盖内容（图标、字体、主题颜色）。

`resource_variant_string()` 函数把 CMake 标志域转换为 `generate_resources.py` 所采用的命名约定：

```
cmake flags                    →    resource variant string
MEMORY_8_MB=ON                 →    "8"  → "8mb"
WIFI_SERVICE=ON                →    "wifi"
TARGET_FW_FLUIDNC=ON           →    "fluidnc"
──────────────────────────────      ──────────────────────────
combined                       →    "8mb_wifi_fluidnc"
```

有关 UI 资源系统、分区二进制格式以及 `ui_resources_kit/` 的完整细节，请参见 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 完整常规变体构建：时序图

```mermaid
sequenceDiagram
    participant User
    participant BO as build_one.py
    participant VR as variants.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py（ESP-IDF）
    participant FK as 出厂固件构建（如有需要）
    participant KT as package_user_resources_kit.py
    participant FM as flash_mgr.py

    User->>BO: python build_one.py 8mb_wifi_fluidnc
    BO->>VR: 查找变体配置
    VR-->>BO: 配置字典（cmake 参数、build_dir、cwd=REPO_ROOT）
    BO->>CM: build_variant(config)

    CM->>CM: prepare_build_dir() - mkdir + 写入 .idf_target
    CM->>GR: generate_resources --variant 8mb_wifi_fluidnc --resolution res_800_480
    GR-->>CM: ui_resources_8mb_wifi_fluidnc.bin + esp3d_ui_offsets.h

    CM->>IDF: idf.py -B build_dir -D ESP32S3_HMI43V3=ON ... build
    IDF-->>CM: 固件 ELF + BIN

    CM->>CM: _show_size_report() - idf.py size

    CM->>CM: copy_factory_artifacts()
    Note over CM,FK: 检查 Factory/installer/ESP3D-FACTORY_8MB/bootloader_8MB.bin
    alt 产物缺失或不完整
        CM->>FK: build_variant(factory_8mb)
        FK-->>CM: bootloader_8MB.bin + partitions_8MB.bin
    end
    CM->>CM: 复制 bootloader + partitions → installer_dir

    CM->>CM: _copy_ui_resources_bin() - 将 .bin 复制到 installer_dir
    CM->>KT: package_user_resources_kit --variant 8mb_wifi_fluidnc
    KT-->>CM: installer_dir/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts() - 追加到 installer_history.log
    CM->>FM: flash_mgr.py --generate --variant-dir installer_dir
    FM-->>CM: flash_map.json

    CM-->>BO: 返回 0
    BO-->>User: 退出 0（正常）
```

---

## 快速用法参考

```bash
# Activate ESP-IDF environment first
. $IDF_PATH/export.sh          # Linux / macOS
# or: %IDF_PATH%\export.bat   (Windows)

cd boards/esp32s3_hmi43v3/build_scripts/

# List all available variants
python build_one.py

# Build specific firmware variants
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_fluidnc
python build_one.py 8mb_serial_grbl
python build_one.py 8mb_wifi_grblhal

# Build the factory recovery app
python build_one.py factory_8mb

# Validate CMake configuration without compiling
python build_one.py 8mb_wifi_fluidnc --check

# Full clean then rebuild
python build_one.py 8mb_wifi_fluidnc --clean
python build_one.py 8mb_wifi_fluidnc

# Development build (skips -DPROD_BUILD=ON)
python build_one.py 8mb_wifi_fluidnc --dev

# Build all variants via build manager (parallel)
python tools/build_scripts/build_mgr.py --board esp32s3_hmi43v3 --jobs=4
```

## 相关模块

| 模块 | 关系 |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | 运行时 BSP：`board_init()`、LVGL 初始化、i80 刷新回调 —— 由本文档定义的固件变体所构建 |
| [esp32s3_hmi43v3_factory_app.md](esp32s3_hmi43v3_factory_app.md) | 由 `factory_8mb` 构建的工厂恢复应用；提供所有常规变体所需的 bootloader 与分区二进制文件 |
| [tools_build_scripts.md](tools_build_scripts.md) | 共享构建工具：`build_mgr.py`（多开发板编排器）、`generate_resources.py`（UI 分区生成器）、`package_user_resources_kit.py`（套件打包器）、`flash_mgr.py`（烧录映射生成器） |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | UI 资源分区：二进制格式、`esp3d_ui_offsets.h` API、资源变体命名、开发板专属覆盖 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 开发板层面的构建约定、CMake 选项交互，以及所有 BSP 共有的合理性检查 |
| [esp32s3_bzm_tft35_gt911_build_scripts.md](esp32s3_bzm_tft35_gt911_build_scripts.md) | 同级开发板构建脚本 —— 同样的三文件模式，不同的显示屏（SPI ST7796 + GT911 触摸） |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 同级开发板构建脚本 —— 同样的三文件模式，采用 ILI9341 的手持控制器硬件 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 同级开发板构建脚本 —— RGB 面板（ST7262），更大的 7″ 屏幕 |
