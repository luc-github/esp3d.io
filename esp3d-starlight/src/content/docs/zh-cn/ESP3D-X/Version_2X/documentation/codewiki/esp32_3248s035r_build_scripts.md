---
title: "esp32_3248s035r_build_scripts"
---

# esp32\_3248s035r\_build\_scripts

为 **ESP32-3248S035R** 开发板（ESP32、4 MB 闪存、480 × 320 ST7796 SPI 屏幕，配备**电阻式 XPT2046 触摸**）编写的构建自动化脚本。这三个 Python 脚本为该开发板定义了每一个具名的固件*变体*，并编排完整的构建流水线：UI 资源生成、ESP-IDF 编译、工厂产物注入、安装包组装以及 flash-map 生成。

`esp32_3248s035r` 开发板是 `esp32_3248s035c` 的电阻触摸姊妹型号。两款开发板共用相同的 ST7796 屏幕和完全一致的三文件构建脚本模式，但触摸子系统不同（电阻式 XPT2046 与电容式 GT911），并且 `touch_calibrate()` 步骤是该变体独有的。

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
9. [添加新变体](#9-添加新变体)
10. [跨模块依赖](#10-跨模块依赖)

---

## 1. 模块定位

本模块是共同构成完整 `esp32_3248s035r` 开发板软件包的三个同级子模块之一。另外两个同级模块在各自的文档中单独说明：

- **[esp32\_3248s035r\_factory](esp32_3248s035r_factory.md)** —— Factory 应用源码，本模块会将其构建产物（bootloader、分区表、工厂二进制文件）复制到每个常规变体的安装包目录中。
- **[esp32\_3248s035r\_bsp](esp32_3248s035r_bsp.md)** —— 板级支持包（开发板初始化、LVGL 接线、XPT2046 校准、控制事件），会被编译进每一个固件变体。

构建脚本还会调用 **[构建、资源与开发工具链](Build_and_Development_Tools.md)** 中的工具，用于 UI 资源生成和安装包套件打包。

```mermaid
graph TD
    BSP["esp32_3248s035r_bsp<br/>（board_init、LVGL、XPT2046 触摸校准）"]
    FACTORY["esp32_3248s035r_factory<br/>（工厂应用、bootloader）"]
    BUILD["esp32_3248s035r_build_scripts<br/>build_one.py · common.py · variants.py"]
    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py"]
    IDF["ESP-IDF v5.4.3<br/>（idf.py）"]
    INSTALLER["installer/<br/>ESP32_3248S035R_4MB_…/"]

    BUILD -->|"cmake -D 参数"| IDF
    BUILD -->|"调用"| TOOLS
    FACTORY -->|"bootloader + 分区表<br/>+ factory.bin"| INSTALLER
    BSP -->|"编译进固件"| IDF
    IDF -->|"firmware.bin + OTA 数据"| INSTALLER
    TOOLS -->|"ui_resources_*.bin"| INSTALLER
    BUILD -->|"flash_mgr.py --generate"| INSTALLER
```

姊妹开发板 `esp32_3248s035c` 采用完全相同的三文件结构；对比内容请参见 **[esp32\_3248s035c\_build\_scripts](esp32_3248s035c_build_scripts.md)**。

---

## 2. 文件概述

| 文件 | 角色 |
|------|------|
| `variants.py` | 将每个具名构建变体声明为一个 Python 字典，包含 cmake 标志、工作目录和构建目录。它是*可以*构建哪些内容的唯一权威来源。 |
| `common.py` | 实现完整的构建流水线——清理、调用 cmake、生成资源、注入工厂产物、组装安装包以及生成 flash-map。 |
| `build_one.py` | 精简的 CLI 入口点。从 `sys.argv` 解析变体名称，然后委托给 `common.py` 中的 `check_variant()` 或 `build_variant()`。 |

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
|-----|------|-------------|
| `name` | `str` | 人类可读的标识符，同时用作构建目录的后缀 |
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
    FV1 -->|"所需构件的目标"| V1
    FV1 -->|"所需构件的目标"| V2
    FV1 -->|"所需构件的目标"| V3
    FV1 -->|"所需构件的目标"| V4
```

#### 功能矩阵

| 变体 | 存储器 | 传输 | 固件 | MDNS | Socket 客户端 | WebUI |
|---------|--------|-----------|----------|------|---------------|-------|
| `4mb_wifi_fluidnc` | 4 MB | WiFi + 串口 | FluidNC | ✓ | ✓ | — |
| `4mb_serial_fluidnc` | 4 MB | 串口 | FluidNC | — | — | — |
| `4mb_serial_grbl` | 4 MB | 串口 | GRBL | — | — | — |
| `4mb_wifi_grblhal` | 4 MB | WiFi + 串口 | grblHAL | ✓ | ✓ | — |
| `4mb_serial_marlin` | 4 MB | 串口 | Marlin（a14 基础工作，SD + Factory） | — | — | — |
| `factory_4mb` *（特殊）* | 4 MB | — | Factory App | — | — | — |

> **注意：** `SOCKET_CLIENT_SERVICE=ON` 会将 WiFi 射频专用于 CNC 的 TCP 链路。`WEBUI_SERVER` 和 `WS_SERVER_SERVICE` 是有意设为 OFF 的——当 `SOCKET_CLIENT_SERVICE` 为 ON 时，`cmake/sanity_check.cmake` 会强制执行这一约束。

> **关于蓝牙的说明：** 目前该开发板尚未定义任何 BT 变体。`ROOT_CMAKE_OPTIONS` 中包含 `BT_SERVICE`、`BT_SERIAL_SERVICE` 和 `BT_BLE_SERVICE`，是为了在各开发板之间保持标志位的一致性，但禁止同时启用 BT 和 WiFi（该开发板没有 PSRAM；`sanity_check.cmake` 会强制执行互斥）。

### 3.3 `make_variant_args()` —— 标志生成

`make_variant_args()` 首先把**每一个**已知的 cmake 选项设为 `OFF`（`DEFAULT_OFF_CMAKE_ARGS`），然后有选择地将特定标志覆盖为 `ON`。这样可以避免上一次构建配置遗留的 cmake 缓存值泄漏到当前配置中。

```python
# Example output fragment:
make_variant_args("ESP32_3248S035R=ON", "MEMORY_4_MB=ON", "WIFI_SERVICE=ON")
# → [ '-D', 'ESP32_PIBOT_CNC_PENDANT_V1=OFF', …, '-D', 'ESP32_3248S035R=OFF', …,
#      '-D', 'ESP32_3248S035R=ON', '-D', 'MEMORY_4_MB=ON', '-D', 'WIFI_SERVICE=ON' ]
```

```mermaid
flowchart LR
    ALL["ROOT_CMAKE_OPTIONS 列表<br/>（所有板型 / 内存 / 传输 /<br/>固件 / 功能开关）"]
    DEFAULT["DEFAULT_OFF_CMAKE_ARGS<br/>[ '-D', 'FLAG=OFF', … ]"]
    CALL["make_variant_args('ESP32_3248S035R=ON', 'MEMORY_4_MB=ON', …)"]
    RESULT["cmake 参数列表<br/>[ '-D', 'FLAG=OFF', …, '-D', 'ESP32_3248S035R=ON', … ]"]

    ALL --> DEFAULT
    DEFAULT --> CALL
    CALL --> RESULT
```

最终列表会追加到 `idf.py` 命令行末尾，因此对于要启用的标志，后面的 `-D` 项会覆盖前面的项。

`ROOT_CMAKE_OPTIONS` 涵盖六个类别：

| 类别 | 示例 |
|----------|---------|
| 开发板选择 | `ESP32_3248S035R`、`ESP32_3248S035C`、`ESP32S3_4827S043C`、… |
| 内存 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 固件目标 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、… |
| 传输方式 | `SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、… |
| 功能特性 | `TFT_UI_SERVICE`、`SD_CARD_SERVICE`、`MDNS_SERVICE`、`SOCKET_CLIENT_SERVICE`、… |

---

## 4. 构建流水线

**a14 构建变更：**

- 安装器目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`。`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- `build_config_name()`（不带日志后缀）作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既适用于带日志的变体，也适用于不带日志的变体（构建尾注，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `4mb_serial_marlin` 变体（Marlin 的基础准备工作，`TARGET_FW_MARLIN=ON`）。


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
    OK(["返回 0 - OK"])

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

这是一条轻量路径，它运行 `idf.py reconfigure`（仅执行 cmake 配置阶段，不进行编译），在不生成任何二进制文件的情况下校验 cmake 标志。适合在完整构建之前快速发现配置错误。

```mermaid
flowchart TD
    START(["check_variant(config)"])
    PREPARE["prepare_build_dir(build_dir)"]
    CMAKE["run_cmake_check(cmake_args, cwd, build_dir)\n• idf.py -B build_dir flags 重新配置"]
    FAIL{"rc != 0？"}
    FAIL_OUT(["失败：打印错误，返回 rc"])
    OK(["成功：返回 0"])

    START --> PREPARE --> CMAKE --> FAIL
    FAIL -- 是 --> FAIL_OUT
    FAIL -- 否 --> OK
```

### 4.3 工厂产物自动引导

常规变体依赖由工厂变体编译的 bootloader 和分区表二进制文件。`copy_factory_artifacts()` 实现了一种自愈式依赖：如果 `Factory/installer/ESP3D-FACTORY_4MB/` 不存在或不完整（没有 `bootloader_*.bin`），它会在继续之前自动触发 `build_variant(factory_4mb)`。

```mermaid
flowchart TD
    CHECK["_factory_artifacts_complete(Factory/installer/ESP3D-FACTORY_4MB/)"]
    PRESENT{"bootloader_*.bin\nfound?"}
    BUILD_FACTORY["_build_missing_factory(source_dir)\n→ build_variant(factory_4mb config)"]
    VERIFY{"artifacts\ncomplete now?"}
    ERROR(["错误：无法生成出厂产物"])
    COPY["copy all files except size_report.txt\n→ installer/<config_name>/\nappend to installer_history.log"]
    DONE(["返回 0"])

    CHECK --> PRESENT
    PRESENT -- 是 --> COPY --> DONE
    PRESENT -- 否 --> BUILD_FACTORY --> VERIFY
    VERIFY -- 是 --> COPY
    VERIFY -- 否 --> ERROR
```

> **为什么排除 `size_report.txt`：** 出厂构建会写入它自己的 `size_report.txt`。复制它会覆盖常规变体自己的尺寸报告，而该报告由 `build_mgr.py` 单独写入。

### 4.4 IDF\_TARGET 防护

`prepare_build_dir()` 会写入一个 `.idf_target` 标记文件，并在缓存的目标与 `"esp32"` 不匹配时清空构建目录。这可以防止过期的 ESP32-S3 构建目录导致静默的错误编译。

```mermaid
flowchart LR
    DIR_EXISTS{"build_dir 是否存在？"}
    READ_MARKER["读取 .idf_target"]
    MATCH{"cached == 'esp32'？"}
    WIPE["shutil.rmtree(build_dir)\n（不匹配：清除）"]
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
│   └── esp32_3248s035r_<variant>/          ← idf.py build artifacts (.elf, .bin, .map, …)
│       ├── .idf_target                     ← IDF_TARGET guard marker ("esp32")
│       ├── ui_resources_<variant>.bin      ← generated by generate_resources.py
│       ├── ui_resources_manifest_<v>.json  ← manifest consumed by kit packager
│       └── esp3d_ui_offsets.h              ← generated offsets header
│
├── installer/
│   └── ESP32_3248S035R_4MB_<radio>_<fw>/  ← assembled installer directory
│       ├── bootloader_4MB.bin             ← from Factory build
│       ├── partitions_4mb.bin             ← from Factory build
│       ├── factory_4MB.bin                ← from Factory build
│       ├── firmware.bin                   ← main pendant firmware
│       ├── ota_data_initial.bin           ← OTA partition initial state
│       ├── ui_resources_<variant>.bin     ← UI resources partition
│       ├── ui_resources_kit/              ← standalone user customization kit
│       ├── ESP32_3248S035R_4MB_….json     ← flash map (flash_mgr output)
│       └── installer_history.log          ← append-only audit log
│
└── boards/esp32_3248s035r/
    ├── build_scripts/                     ← this module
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

### 安装器目录命名

`build_config_name()` 根据 cmake 标志推导安装器子目录的名称：

```
ESP32_3248S035R_<memory>_<radio>_<firmware>

Examples:
  ESP32_3248S035R_4MB_wifi_fluidnc
  ESP32_3248S035R_4MB_serial_grbl
  ESP32_3248S035R_4MB_wifi_grblhal
```

Radio 标记：`wifi`、`serial`、`bt`、`bt_serial`、`bt_ble`。

对于工厂变体（`cwd == FACTORY_DIR`），则改用固定名称 `ESP3D-FACTORY_4MB`。

### 资源变体字符串

`resource_variant_string()` 为 `generate_resources.py` 推导 `--variant` 参数：

```
<N>mb_<transport>_<firmware>

Examples:
  4mb_wifi_fluidnc
  4mb_serial_grbl
  4mb_wifi_grblhal
```

对于工厂变体返回 `None`（不会为其生成 UI 资源分区）。

---

## 6. 组件参考

### 6.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

为某个变体生成 cmake 参数列表。从 `DEFAULT_OFF_CMAKE_ARGS`（`ROOT_CMAKE_OPTIONS` 中所有标志均设为 `OFF`）开始，并把 `on_flags` 中的每一项以 `-D <flag>` 形式追加，从而将其覆盖为 `ON`。

#### `VARIANTS`

| 键 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `4mb_wifi_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_fluidnc` |
| `4mb_serial_fluidnc` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_fluidnc` |
| `4mb_serial_grbl` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_grbl` |
| `4mb_wifi_grblhal` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_wifi_grblhal` |
| `4mb_serial_marlin` | `REPO_ROOT` | `build/esp32_3248s035r_4mb_serial_marlin` |

所有常规变体共用：`ESP32_3248S035R=ON`、`MEMORY_4_MB=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`SD_CARD_SERVICE=ON`、`UPDATE_SERVICE=ON`、`FACTORY_SERVICE=ON`。

#### `FACTORY_VARIANTS`

| 键 | `cwd` | `build_dir` |
|-----|-------|-------------|
| `factory_4mb` | `boards/esp32_3248s035r/Factory` | `Factory/build/factory_4mb` |

工厂变体仅设置 `MEMORY_4_MB=ON` 与 `MEMORY_8_MB=OFF`；所有功能标志都由 Factory 的 CMakeLists 控制。

#### 路径常量

| 常量 | 值 |
|----------|-------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | 仓库根目录（`build_scripts/` 的上两级） |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<BOARD_ROOT>/Factory/build/` |

---

### 6.2 `common.py`

#### 常量

| 名称 | 值 / 来源 |
|------|---------------|
| `BOARD_ROOT` | `boards/esp32_3248s035r/` |
| `REPO_ROOT` | `build_scripts/` 的上两级 |
| `IDF_PATH` | `$IDF_PATH` 环境变量；默认 `C:\Users\luc\esp\v5.4.3\esp-idf` |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `RESOLUTION` | `"res_480_320"`（针对该开发板的 480 × 320 屏幕硬编码） |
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
| `parse_cmake_flags(cmake_args)` | 从 cmake 参数列表中解析 `-D KEY=VALUE` 键值对，组成 `dict` |
| `build_config_name(cmake_args)` | 从 cmake 标志推导安装包子目录名 |
| `resource_variant_string(cmake_args)` | 推导 `generate_resources.py --variant` 字符串；工厂变体为 `None` |
| `generate_resources(cmake_args, build_dir)` | 调用 `generate_resources.py` 生成 UI 资源分区二进制文件 |
| `copy_factory_artifacts(cmake_args)` | 从工厂安装包复制 bootloader/partition 二进制文件；若不存在则自动触发工厂构建 |
| `_factory_artifacts_complete(source_dir)` | 仅当 `source_dir` 中存在 `bootloader_*.bin` 文件时返回 `True` |
| `_build_missing_factory(source_dir)` | 定位并构建输出目录为 `source_dir` 的工厂变体 |
| `prepare_build_dir(build_dir)` | 确保构建目录存在；写入 `.idf_target` 标记；若目标不匹配则清空 |
| `_ensure_clean_build_dir(build_dir)` | 读取 `.idf_target` 标记；若与 `"esp32"` 不匹配则调用 `shutil.rmtree` |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 在环境变量中强制 `IDF_TARGET=esp32` 的情况下调用 `idf.py … build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 在环境变量中强制 `IDF_TARGET=esp32` 的情况下调用 `idf.py … reconfigure` |
| `_show_size_report(build_dir, cwd)` | 构建成功后打印 `idf.py size` 输出 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 将 `ui_resources_*.bin` 从构建目录复制到安装包目录 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 调用 `package_user_resources_kit.py` 组装独立的最终用户套件 |
| `_log_firmware_artifacts(variant_name, build_dir, installer_dir, cmake_args)` | 将带时间戳的 `FACTORY`/`FIRMWARE` 条目追加到 `installer_history.log` |
| `clean_build_dir(build_dir)` | 通过 `shutil.rmtree` 删除构建目录 |
| `ensure_idf_py()` | 校验 `IDF_PY` 是否存在；若不存在则以明确提示中止 |
| `_get_jobs_env_value()` | 从 `sys.argv` 解析 `--jobs=N`；通过 `CMAKE_BUILD_PARALLEL_LEVEL` 传递 |

#### 并行度说明 —— `_get_jobs_env_value()`

`idf.py` 没有 `-j` / `--jobs` 命令行选项。作业数改为通过 `CMAKE_BUILD_PARALLEL_LEVEL` 环境变量设置，底层的 `cmake --build` 步骤无论使用哪种构建生成器（Ninja 或 Make）都会遵循该变量。

---

### 6.3 `build_one.py`

#### `main()`

`build_one.py` 中唯一的函数。合并 `FACTORY_VARIANTS` 与 `VARIANTS`，查找所请求的变体名称，并分派到 `check_variant()` 或 `build_variant()`。

```mermaid
flowchart TD
    ARGV["sys.argv[1:]"]
    NAMES["过滤非标志参数 → 名称"]
    EMPTY{"名称为空？"}
    LISTALL["打印用法 + 所有变体名称\nsys.exit(1)"]
    LOOKUP{"名称在\nall_variants 中？"}
    ERROR["打印错误 + 可用名称\nsys.exit(1)"]
    CHECKFLAG{"--check\n在参数中？"}
    CV["check_variant(all_variants[name])\nsys.exit(rc)"]
    BV["build_variant(all_variants[name])\nsys.exit(rc)"]

    ARGV --> NAMES --> EMPTY
    EMPTY -- 是 --> LISTALL
    EMPTY -- 否 --> LOOKUP
    LOOKUP -- 否 --> ERROR
    LOOKUP -- 是 --> CHECKFLAG
    CHECKFLAG -- 是 --> CV
    CHECKFLAG -- 否 --> BV
```

`--clean` 不是在 `build_one.py` 中解析的——它在 `common.py` 的 `build_variant()` 内部直接从 `sys.argv` 读取。

---

## 7. 环境与前提条件

| 要求 | 详情 |
|-------------|---------|
| Python | 3.x（以 `sys.executable` 调用） |
| ESP-IDF | v5.4.3，在 shell 中激活（必须设置 `IDF_PATH`，或默认的 Windows 路径必须存在） |
| CMake | 随 ESP-IDF 一同提供 |
| Ninja / Make | 随 ESP-IDF 一同提供 |
| `--jobs=N` | 可选；通过 `CMAKE_BUILD_PARALLEL_LEVEL` 转发给底层的 cmake 构建 |

设置 `IDF_PATH` 可覆盖默认的安装路径：

```bash
export IDF_PATH=/path/to/esp-idf
python build_one.py 4mb_wifi_fluidnc
```

---

## 8. 用法

```bash
# Navigate to the board's build_scripts directory
cd boards/esp32_3248s035r/build_scripts

# List all available variants
python build_one.py

# Build a specific variant
python build_one.py 4mb_wifi_fluidnc
python build_one.py 4mb_serial_grbl
python build_one.py 4mb_serial_fluidnc
python build_one.py 4mb_wifi_grblhal

# Build the factory variant
python build_one.py factory_4mb

# Validate cmake configuration only (no compilation)
python build_one.py 4mb_wifi_grblhal --check

# Clean build artifacts and installer output, then exit (no rebuild)
python build_one.py 4mb_wifi_fluidnc --clean

# Build with parallel jobs (forwarded to cmake via CMAKE_BUILD_PARALLEL_LEVEL)
python build_one.py 4mb_serial_fluidnc --jobs=8

# Development build (skips -D PROD_BUILD=ON)
python build_one.py 4mb_wifi_fluidnc --dev
```

退出码：`0` = 成功，非零 = 失败（直接由 `build_variant` / `check_variant` 传递）。

---

## 9. 添加新变体

1. 打开 `boards/esp32_3248s035r/build_scripts/variants.py`。
2. 使用所需的标志调用 `make_variant_args()`，并将该条目添加到 `VARIANTS`：

    ```python
    "4mb_bt_ble_grblhal": {
        "name": "4mb_bt_ble_grblhal",
        "cmake": make_variant_args(
            "ESP32_3248S035R=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBLHAL=ON",
            "SERIAL_SERVICE=ON",
            "BT_SERVICE=ON",
            "BT_BLE_SERVICE=ON",
            "TFT_UI_SERVICE=ON",
            "TFT_TOUCH_SERVICE=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
            "FACTORY_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "esp32_3248s035r_4mb_bt_ble_grblhal"),
    },
    ```

3. 校验 cmake 配置：`python build_one.py 4mb_bt_ble_grblhal --check`
4. 构建：`python build_one.py 4mb_bt_ble_grblhal`

> ⚠️ **蓝牙与 WiFi 互斥：** 该开发板没有 PSRAM。`cmake/sanity_check.cmake` 会拒绝 `BT_SERVICE` 与 `WIFI_SERVICE` 的组合。

---

## 10. 跨模块依赖

```mermaid
graph TD
    THIS["esp32_3248s035r_build_scripts"]

    FACTORY["esp32_3248s035r_factory<br/>工厂应用 - bootloader_4MB.bin、<br/>partitions_4mb.bin、factory_4MB.bin"]

    BSP["esp32_3248s035r_bsp<br/>board_init、LVGL、XPT2046 校准、<br/>control_events - 编译进固件"]

    TOOLS["tools_build_scripts<br/>generate_resources.py<br/>package_user_resources_kit.py<br/>build_mgr.py（调用 build_one.py）"]

    IDF["ESP-IDF v5.4.3<br/>idf.py"]

    FLASH["tools/flash_scripts/flash_mgr.py<br/>生成 flash 映射表"]

    SANITY["cmake/sanity_check.cmake<br/>强制排除 BT/WiFi、<br/>SOCKET_CLIENT 与 WebUI 互斥"]

    THIS -->|"copy_factory_artifacts()\n若产物缺失则自动触发"| FACTORY
    THIS -->|"idf.py 将 BSP 作为组件编译"| BSP
    THIS -->|"子进程：generate_resources.py\n子进程：package_user_resources_kit.py"| TOOLS
    THIS -->|"子进程：idf.py build / reconfigure"| IDF
    THIS -->|"子进程：flash_mgr.py --generate"| FLASH
    IDF -->|"在配置时求值"| SANITY
```

| 依赖项 | 方向 | 性质 |
|------------|-----------|--------|
| `esp32_3248s035r_factory` | 构建时 | `copy_factory_artifacts()` 复制其输出；若不存在则自动构建 |
| `esp32_3248s035r_bsp` | 构建时 | 由 `idf.py` 作为主固件的 ESP-IDF 组件编译 |
| `tools_build_scripts` (generate_resources) | 运行端子进程 | 在 `idf.py` 运行之前生成 `ui_resources_*.bin` 和 `esp3d_ui_offsets.h` |
| `tools_build_scripts` (package_user_resources_kit) | 运行端子进程 | 组装独立的最终用户 UI 定制工具包 |
| `tools_build_scripts` (build_mgr) | 调用方 | 将 `build_one.py` 作为子进程调用，用于多开发板批量构建 |
| `tools/flash_scripts/flash_mgr.py` | 运行端子进程 | 为该变体生成供 Web 安装器使用的 flash map JSON |
| `cmake/sanity_check.cmake` | 构建时 | 强制传输方式互斥（蓝牙与 WiFi、SOCKET_CLIENT 与 WebUI/WS） |
