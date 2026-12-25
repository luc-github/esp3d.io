---
title: "esp32_3248s035c_build_scripts"
---

# esp32\_3248s035c\_build\_scripts

为 **ESP32-3248S035C** 开发板（ESP32、4 MB 闪存、480 × 320 ST7796 SPI 屏幕，带电容式 GT911 触摸）编写的构建自动化脚本。这三个 Python 脚本定义了该开发板的每一个具名固件*变体*，并编排完整的构建流水线：UI 资源生成、ESP-IDF 编译、工厂产物注入、安装包组装以及 flash map 生成。

---

## 目录

1. [模块定位](#1-模块定位)
2. [文件概述](#2-文件概述)
3. [变体系统](#3-变体系统)
4. [构建流水线](#4-构建流水线)
5. [目录与路径约定](#5-目录与路径约定)
6. [组件参考](#6-组件参考)
   - 6.1 [variants.py](#61-variantspy)
   - 6.2 [common.py](#62-commonpy)
   - 6.3 [build\_one.py](#63-build_onepy)
7. [环境与前提条件](#7-环境与前提条件)
8. [用法](#8-用法)
9. [跨模块依赖](#9-跨模块依赖)

---

## 1. 模块定位

本模块是三个同级子模块之一，它们共同构成完整的 `esp32_3248s035c` 开发板包。另外两个同级模块分别有各自的文档：

- **[esp32\_3248s035c\_factory](esp32_3248s035c_factory.md)** —— Factory 应用的源码，本模块会将其构建产物复制到每个常规变体的安装包目录中。
- **[esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md)** —— 编译进每个固件变体的板级支持包（Board Support Package）。

构建脚本还会调用 **[tools\_build\_scripts](tools_build_scripts.md)** 中的工具，用于 UI 资源生成和安装包套件打包。

```mermaid
graph TD
    BSP["esp32_3248s035c_bsp<br/>（board_init、LVGL、触摸）"]
    FACTORY["esp32_3248s035c_factory<br/>（出厂应用、bootloader）"]
    BUILD["esp32_3248s035c_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>（idf.py）"]
    INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]

    BUILD -->|"cmake -D 标志"| IDF
    BUILD -->|"调用"| TOOLS
    FACTORY -->|"bootloader + 分区表<br/>+ factory.bin"| INSTALLER
    BSP -->|"编译进固件"| IDF
    IDF -->|"firmware.bin + OTA 数据"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

---

## 2. 文件概述

| 文件 | 作用 |
|------|------|
| `variants.py` | 将每个具名构建变体声明为一个 Python 字典，包含 cmake 标志、工作目录和构建目录。它是关于*可以构建什么*的唯一权威来源。 |
| `common.py` | 实现完整的构建流水线——清理、调用 cmake、资源生成、工厂产物注入、安装包组装以及 flash-map 生成。 |
| `build_one.py` | 轻量的 CLI 入口点。从 `sys.argv` 解析变体名称，然后委托给 `common.py` 中的 `check_variant()` 或 `build_variant()`。 |

```mermaid
graph LR
    CLI["build_one.py<br/>（CLI 入口）"]
    COMMON["common.py<br/>（流水线逻辑）"]
    VARIANTS["variants.py<br/>（变体注册表）"]

    CLI -->|"导入 VARIANTS、FACTORY_VARIANTS"| VARIANTS
    CLI -->|"调用 build_variant() / check_variant()"| COMMON
    COMMON -->|"读取 cmake / cwd / build_dir"| VARIANTS
```

---

## 3. 变体系统

### 3.1 设计原则

每个变体都是一个普通的 Python `dict`，包含四个键：

| 键 | 类型 | 说明 |
|-----|------|------|
| `name` | `str` | 人类可读的标识符，同时用作构建目录后缀 |
| `cmake` | `list[str]` | 按顺序排列的 `-D KEY=VALUE` 参数列表，原样传递给 `idf.py` |
| `cwd` | `str` | `idf.py` 的工作目录（常规变体为 `REPO_ROOT`，工厂变体为 `FACTORY_DIR`） |
| `build_dir` | `str` | 构建产物目录的绝对路径 |

### 3.2 变体注册表（`VARIANTS` + `FACTORY_VARIANTS`）

```mermaid
graph TD
    subgraph FACTORY_VARIANTS
        FV1["factory_4mb<br/>cwd: Factory/<br/>MEMORY_4_MB=ON"]
    end
    subgraph VARIANTS ["变体（常规固件）"]
        V1["4mb_wifi_fluidnc<br/>WIFI · SOCKET_CLIENT · FluidNC"]
        V2["4mb_serial_fluidnc<br/>SERIAL · FluidNC"]
        V3["4mb_serial_grbl<br/>SERIAL · GRBL"]
        V4["4mb_wifi_grblhal<br/>WIFI · SOCKET_CLIENT · grblHAL"]
    end
    FV1 -->|"所需的构建产物"| V1
    FV1 -->|"所需的构建产物"| V2
    FV1 -->|"所需的构建产物"| V3
    FV1 -->|"所需的构建产物"| V4
```

#### 功能矩阵

| 变体 | 内存 | 传输 | 固件 | MDNS | Socket 客户端 | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + 串口 | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | 串口 | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | 串口 | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + 串口 | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | 串口 | Marlin（a14 基础工作） | — | — | — |
| `factory_4mb` *（特殊）* | 4 MB | — | Factory App | — | — | — |

> **注意：** `SOCKET_CLIENT_SERVICE=ON` 用于 WiFi CNC 控制（到机器的 TCP socket）。`WEBUI_SERVER` 和 `WS_SERVER_SERVICE` 有意设为 OFF —— WiFi 射频专用于 CNC 链路。相关理由请参见[功能资源矩阵](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

### 3.3 `make_variant_args()` —— 标志生成

`make_variant_args()` 首先将**所有**已知的 cmake 选项设为 `OFF`（`DEFAULT_OFF_CMAKE_ARGS`），然后有针对性地把特定标志覆盖为 `ON`。这样可以避免上一次使用不同 profile 构建时残留的 cmake 缓存值泄漏到当前构建中。

```python
# Example output fragment:
make_variant_args("ESP32_3248S035C=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035C=OFF', …,
#      '-D', 'ESP32_3248S035C=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["ROOT_CMAKE_OPTIONS 列表<br/>（所有板型 / 内存 / 传输 /<br/>固件 / 功能开关）"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035C=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["cmake 参数列表<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035C=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

最终列表会追加到 `idf.py` 命令行末尾，因此对于要启用的标志，后面的 `-D` 项会覆盖前面的项。

---

## 4. 构建流水线

**a14 构建变更：**

- 安装器目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在执行任何 configure 之前回退到 `build_config_name()`。`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既适用于带日志的变体，也适用于不带日志的变体（构建尾部信息，参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `4mb_serial_marlin` 变体（Marlin 前期基础工作，`TARGET_FW_MARLIN=ON`）。


### 4.1 `build_variant()` —— 完整构建

```mermaid
flowchart TD
    START(["build_variant(config)"])
    CLEAN{"--clean 标志？"}
    WIPE["clean_build_dir(build_dir)\nclean installer_dir"]
    RETURN_CLEAN(["返回 0"])
    PREPARE["prepare_build_dir(build_dir)\n• _ensure_clean_build_dir → wipe if IDF_TARGET mismatch\n• write .idf_target marker = 'esp32'"]
    GEN_RES["generate_resources(cmake_args, build_dir)\n• derive variant string (e.g. '4mb_wifi_fluidnc')\n• call generate_resources.py --variant … --resolution res_480_320\n• output: ui_resources_*.bin + esp3d_ui_offsets.h"]
    GEN_FAIL{"rc != 0？"}
    FAIL_RES(["失败：ui_resources 生成"])
    CMAKE["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags -D PROD_BUILD=ON build\n• IDF_TARGET=esp32 forced in env\n• CMAKE_BUILD_PARALLEL_LEVEL from --jobs=N"]
    CMAKE_FAIL{"rc != 0？"}
    FAIL_BUILD(["失败：cmake 构建"])
    SIZE["_show_size_report(build_dir, cwd)\n• idf.py size"]
    FACTORY_CHECK{"cwd == REPO_ROOT?\n(regular variant)"}
    COPY_FACTORY["copy_factory_artifacts(cmake_args)\n• 来源：Factory/installer/ESP3D-FACTORY_4MB/\n• 若产物缺失则自动构建 factory\n• 复制 bootloader_4MB.bin、partitions_4mb.bin、factory_4MB.bin\n• 记录到 installer_history.log"]
    FACTORY_FAIL{"rc != 0？"}
    FAIL_FACTORY(["失败：factory 产物"])
    COPY_UI["_copy_ui_resources_bin(build_dir, installer_dir)\n• 将 ui_resources_*.bin 复制到 installer/<config>/"]
    PKG_KIT["_package_user_resources_kit(cmake_args, build_dir, installer_dir)\n• 调用 package_user_resources_kit.py\n• 输出：installer/<config>/ui_resources_kit/"]
    LOG["_log_firmware_artifacts(name, build_dir, installer_dir, cmake_args)\n• 将 FIRMWARE 部分追加到 installer_history.log"]
    FLASHMAP["generate_flash_map(config)\n• 调用 flash_mgr.py --variant-dir … --generate\n• 输出：installer/<config>/<config>.json"]
    OK(["返回 0 - 正常"])

    START --> CLEAN
    CLEAN -- 是 --> WIPE --> RETURN_CLEAN
    CLEAN -- 否 --> PREPARE --> GEN_RES
    GEN_RES --> GEN_FAIL
    GEN_FAIL -- 是 --> FAIL_RES
    GEN_FAIL -- 否 --> CMAKE
    CMAKE --> CMAKE_FAIL
    CMAKE_FAIL -- 是 --> FAIL_BUILD
    CMAKE_FAIL -- 否 --> SIZE --> FACTORY_CHECK
    FACTORY_CHECK -- 是 --> COPY_FACTORY --> FACTORY_FAIL
    FACTORY_FAIL -- 是 --> FAIL_FACTORY
    FACTORY_FAIL -- 否 --> COPY_UI --> PKG_KIT --> LOG --> FLASHMAP --> OK
    FACTORY_CHECK -- 否 --> OK
```

### 4.2 `check_variant()` — 仅配置校验

这是一条轻量级路径，它运行 `idf.py reconfigure`（仅执行 cmake 配置阶段，不进行编译），在不生成任何二进制文件的情况下校验 cmake 标志。

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags reconfigure"]
    FAIL{"rc != 0?"}
    FAIL_OUT(["FAILED：打印错误，返回 rc"])
    OK(["OK：返回 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- 是 --> FAIL_OUT
    FAIL -- 否 --> OK
```

### 4.3 工厂产物自动引导

常规变体依赖由工厂变体编译的 bootloader 和分区表二进制文件。`copy_factory_artifacts()` 实现了一种自愈式依赖：

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["ERROR：无法生成工厂产物"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["返回 0"])

    CHECK --> PRESENT
    PRESENT -- 是 --> COPY --> DONE
    PRESENT -- 否 --> BUILD_FACTORY --> VERIFY
    VERIFY -- 是 --> COPY
    VERIFY -- 否 --> ERROR
```

### 4.4 IDF_TARGET 防护

为防止来自其他芯片目标（例如 ESP32-S3 构建）的陈旧构建目录导致静默的错误编译，`prepare_build_dir()` 会写入一个 `.idf_target` 标记文件，并在缓存的目标与 `"esp32"` 不匹配时清空该目录。

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir 存在吗？"}
    READ_MARKER["读取 .idf_target"]
    MATCH{"cached == 'esp32'？"}
    WIPE["shutil.rmtree(build_dir)\n(mismatch: wipe)"]
    MKDIR["os.makedirs(build_dir)"]
    WRITE["写入 .idf_target = 'esp32'"]

    DIR_EXISTS -- 是 --> READ_MARKER --> MATCH
    MATCH -- 否 --> WIPE --> MKDIR --> WRITE
    MATCH -- 是 --> WRITE
    DIR_EXISTS -- 否 --> MKDIR --> WRITE
```

---

## 5. 目录与路径约定

```
<REPO_ROOT>/
├── build/
│   └── esp32_3248s035c_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest used by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035C_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory (factory_4mb variant)
│       ├── partitions_4mb.bin             ← from Factory
│       ├── factory_4MB.bin                ← from Factory
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone customization kit
│       │   └── …                          ← see tools_build_scripts
│       ├── ESP32_3248S035C_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035c/
    ├── build_scripts/
    │   ├── build_one.py
    │   ├── common.py
    │   └── variants.py
    ├── Factory/
    │   ├── build/factory_4mb/             ← factory app build artifacts
    │   └── installer/
    │       └── ESP3D-FACTORY_4MB/         ← factory installer output (source for copy)
    ├── resources/                         ← (optional) board-specific UI overrides
    ├── partitions_4mb.csv
    └── flash_params.json                  ← (optional) board flash parameters for flash_mgr
```

### 安装包目录命名

`build_config_name()` 根据 cmake 标志推导安装包子目录名：

```
ESP32_3248S035C_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035C_4MB_wifi_fluidnc
  ESP32_3248S035C_4MB_serial_grbl
  ESP32_3248S035C_4MB_wifi_grblhal
```

对于工厂变体（`cwd == FACTORY_DIR`），则改用固定名称 `ESP3D-FACTORY_4MB`。

---

## 6. 组件参考

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

为某个变体生成 cmake 参数列表。以 `DEFAULT_OFF_CMAKE_ARGS`（`ROOT_CMAKE_OPTIONS` 中所有标志均设为 `OFF`）为起点，并将 `on_flags` 中的每一项以 `-D <flag>` 的形式追加，从而将其覆盖为 `ON`。

#### `ROOT_CMAKE_OPTIONS`

整个项目中所有可切换 cmake 选项的主列表，按类别分组：

| 类别 | 示例 |
|----------|---------|
| 开发板选择 | `ESP32_3248S035C`、`ESP32_3248S035R`、`ESP32S3_4827S043C`、… |
| 内存 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 固件目标 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、… |
| 传输方式 | `SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、… |
| 功能特性 | `TFT_UI_SERVICE`、`SD_CARD_SERVICE`、`MDNS_SERVICE`、`SOCKET_CLIENT_SERVICE`、… |

#### `VARIANTS`

| 键 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035c_4mb_serial_marlin` |

#### `FACTORY_VARIANTS`

| 键 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035c/Factory` | `Factory/build/factory_4mb` |

---

### 6.2 `common.py`

#### 常量

| 名称 | 值 / 来源 |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035c/` |
| `REPO_ROOT` | `build_scripts/` 的上两级 |
| `IDF_PATH` | `$IDF_PATH` 环境变量，默认 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"`（针对该开发板硬编码） |
| `EXPECTED_IDF_TARGET` | `"esp32"` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |

#### 公共函数

| 函数 | 签名 | 用途 |
|----------|-----------|---------|
| `build_variant` | `(config: dict) → int` | 为单个变体执行完整的构建流程 |
| `check_variant` | `(config: dict) → int` | 仅运行 cmake 重新配置（不编译） |
| `installer_dir_for` | `(config: dict) → str \| None` | 计算安装包输出目录路径 |
| `generate_flash_map` | `(config: dict)` | 在构建成功后调用 `flash_mgr.py --generate` |

#### 内部函数

| 函数 | 用途 |
|----------|---------|
| `parse_cmake_flags(cmake_args)` | 从 cmake 参数列表中解析 `-D KEY=VALUE` 键值对，生成 `dict` |
| `build_config_name(cmake_args)` | 推导人类可读的配置名（用作安装包目录名） |
| `resource_variant_string(cmake_args)` | 推导 `generate_resources.py` 的 `--variant` 字符串（例如 `"4mb_wifi_fluidnc"`）；对工厂变体返回 `None` |
| `generate_resources(cmake_args, build_dir)` | 调用 `generate_resources.py`；若无资源变体则静默跳过 |
| `copy_factory_artifacts(cmake_args)` | 将工厂二进制文件复制到安装包目录；若缺失则自动构建工厂变体 |
| `_factory_artifacts_complete(source_dir)` | 仅当 `source_dir` 中至少包含一个 `bootloader_*.bin` 时返回 `True` |
| `_build_missing_factory(source_dir)` | 通过比较安装包目录，识别并构建匹配的工厂变体 |
| `prepare_build_dir(build_dir)` | 创建构建目录并写入 `.idf_target`；若目标不匹配则先清空 |
| `_ensure_clean_build_dir(build_dir)` | 若 `.idf_target` 标记与 `EXPECTED_IDF_TARGET` 不匹配，则清空构建目录 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 执行 `idf.py … build`，并在环境中强制设置 `IDF_TARGET=esp32` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 执行 `idf.py … reconfigure` |
| `clean_build_dir(build_dir)` | 带存在性检查的 `shutil.rmtree` |
| `_show_size_report(build_dir, cwd)` | 运行 `idf.py size`（仅供参考，非致命） |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 将 `ui_resources_*.bin` 从构建目录复制到安装包目录 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 调用 `package_user_resources_kit.py`；失败为非致命（WARN） |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | 向 `installer_history.log` 追加一个 `FIRMWARE` 段 |
| `ensure_idf_py()` | 若 `IDF_PY` 路径不存在，则以明确的错误信息中止 |
| `_get_jobs_env_value()` | 从 `sys.argv` 中提取 `--jobs=N`，用作 `CMAKE_BUILD_PARALLEL_LEVEL` |

---

### 6.3 `build_one.py`

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build_dir and installer_dir, then exit (no compilation)
  --check   Run cmake reconfigure only (no compilation)
  (none)    Full build pipeline

Exit codes:
  0   Success (or --clean completed)
  1   Unknown variant or missing argument
  N   Propagated subprocess exit code from idf.py / cmake
```

合并后的注册表（`{**FACTORY_VARIANTS, **VARIANTS}`）意味着 `factory_4mb` 和所有常规变体都可以通过同一个 CLI 访问，而无需区分这两个字典。

---

## 7. 环境与前提条件

| 要求 | 说明 |
|------------|---------|
| ESP-IDF | v5.4.3，需在当前 shell 中激活（`idf.py` 在 PATH 中，或已设置 `IDF_PATH`） |
| Python | 3.x（脚本通过 `sys.executable` 重新调用自身） |
| `IDF_PATH` | 必须指向 ESP-IDF 根目录；回退默认值为 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| 开发板 IDF 目标 | `esp32`（通过 `IDF_TARGET` 环境变量和 `.idf_target` 标记文件强制指定） |
| `tools/build_scripts/generate_resources.py` | 生成 UI 资源分区时必需 |
| `tools/build_scripts/package_user_resources_kit.py` | kit 打包时必需（失败时不会导致致命错误） |
| `tools/flash_scripts/flash_mgr.py` | 生成 flash map JSON 时必需（在构建之后调用） |

> **并行构建：** 通过 `build_mgr.py` 传入 `--jobs=N`。该值会作为 `CMAKE_BUILD_PARALLEL_LEVEL` 转发到环境变量中；`idf.py` 不直接接受 `-j`。

> **生产构建与开发构建：** 默认情况下（未指定 `--dev` 时）会自动注入 cmake 标志 `-D PROD_BUILD=ON`。在命令行上传入 `--dev` 即可抑制该行为。

---

## 8. 用法

### 构建单个变体

```bash
# From the repo root, with ESP-IDF activated:
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl
python boards/esp32_3248s035c/build_scripts/build_one.py factory_4mb
```

### 清理某个变体的构建目录和安装程序目录

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_wifi_fluidnc --clean
```

### 在不编译的情况下校验 cmake 配置

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py 4mb_serial_grbl --check
```

### 列出所有可用的变体

```bash
python boards/esp32_3248s035c/build_scripts/build_one.py
# Prints: Available variants: factory_4mb, 4mb_wifi_fluidnc, …
```

### 通过 build\_mgr 构建所有变体

顶层的 `tools/build_scripts/build_mgr.py` 负责编排多开发板、多变体的构建，并转发 `--jobs=N` 以实现并行。详情参见 [tools\_build\_scripts](tools_build_scripts.md)。

---

## 9. 跨模块依赖

```mermaid
graph TD
    BS["esp32_3248s035c_build_scripts<br/>(build_one.py · common.py · variants.py)"]

    subgraph 外部工具
        GENRES["tools/build_scripts/generate_resources.py<br/>UI 资源分区二进制"]
        PKGKIT["tools/build_scripts/package_user_resources_kit.py<br/>独立的 ui_resources_kit/"]
        FLASHMGR["tools/flash_scripts/flash_mgr.py<br/>烧录映射 JSON"]
        IDFY["idf.py (ESP-IDF v5.4.3)<br/>cmake + ninja 构建"]
    end

    subgraph 同级模块
        BSP["esp32_3248s035c_bsp<br/>编译进固件"]
        FACTORYMOD["esp32_3248s035c_factory<br/>(出厂产物的来源)"]
    end

    subgraph 安装程序输出
        INSTALLER["installer/<br/>ESP32_3248S035C_4MB_…/"]
    end

    BS -->|"subprocess"| GENRES
    BS -->|"subprocess"| PKGKIT
    BS -->|"subprocess"| FLASHMGR
    BS -->|"subprocess"| IDFY
    IDFY -->|"firmware.bin"| INSTALLER
    GENRES -->|"ui_resources_*.bin"| INSTALLER
    PKGKIT -->|"ui_resources_kit/"| INSTALLER
    FLASHMGR -->|"*.json 闪存映射"| INSTALLER
    FACTORYMOD -->|"shutil.copy2<br/>bootloader · partitions · factory.bin"| INSTALLER
    BSP -.->|"cmake 组件"| IDFY

    classDef ext fill:#e8f4f8,stroke:#2980b9
    classDef sib fill:#fef9e7,stroke:#f39c12
    classDef art fill:#eafaf1,stroke:#27ae60
    class GENRES,PKGKIT,FLASHMGR,IDFY ext
    class BSP,FACTORYMOD sib
    class INSTALLER art
```

### 依赖关系汇总

| 依赖项 | 方向 | 性质 |
|-----------|-----------|--------|
| [esp32\_3248s035c\_factory](esp32_3248s035c_factory.md) | 使用构建输出 | 通过 `shutil.copy2` 从 `Factory/installer/ESP3D-FACTORY_4MB/` 复制 `bootloader_4MB.bin`、`partitions_4mb.bin`、`factory_4MB.bin` |
| [esp32\_3248s035c\_bsp](esp32_3248s035c_bsp.md) | 编译进固件 | ESP-IDF cmake 组件 —— 没有直接的 Python 依赖 |
| [tools\_build\_scripts](tools_build_scripts.md) — `generate_resources.py` | 子进程调用 | 为显示分区生成 `ui_resources_*.bin` 和 `esp3d_ui_offsets.h` |
| [tools\_build\_scripts](tools_build_scripts.md) — `package_user_resources_kit.py` | 子进程调用（非致命） | 组装独立的用户自定义套件 |
| `tools/flash_scripts/flash_mgr.py` | 子进程调用 | 生成每个变体的烧录映射 JSON，供 Web 安装程序使用 |
| [pibot\_pendant\_v1\_0\_build\_scripts](pibot_pendant_v1_0_build_scripts.md) | 结构上的对等项 | 相同的三文件模式；可作为不同开发板上的对照参考 |
