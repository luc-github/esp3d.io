---
title: "ESP32S3_8048S043C 构建脚本"
---

# ESP32S3_8048S043C 构建脚本

`esp32s3_8048s043c_build_scripts` 模块是针对 **ESP32S3-8048S043C** 硬件目标的开发板专用构建自动化层 —— 这是一款配备 800×480 RGB 并口显示屏和 16 MB 闪存的 ESP32-S3 开发板。它的三个 Python 脚本封装了 ESP-IDF 的 `idf.py`，用于生成完全自洽的固件安装包：UI 资源分区、固件二进制文件、出厂 bootloader 与分区表、flash map JSON，以及一个独立的用户自定义套件，全部由一条可复现的流水线完成。

---

## 目录

1. [模块概述](#1-模块概述)
2. [架构](#2-架构)
3. [文件结构](#3-文件结构)
4. [核心概念](#4-核心概念)
5. [组件参考](#5-组件参考)
   - [variants.py](#51-variantspy)
   - [build\_one.py](#52-build_onepy)
   - [common.py](#53-commonpy)
6. [变体目录](#6-变体目录)
7. [构建流程](#7-构建流程)
8. [数据流：产物组装](#8-数据流产物组装)
9. [模块间依赖](#9-模块间依赖)
10. [用法](#10-用法)
11. [开发板常量与环境](#11-开发板常量与环境)

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **位置** | `boards/esp32s3_8048s043c/build_scripts/` |
| **语言** | Python 3 |
| **ESP-IDF 版本** | 5.4.3 |
| **IDF 目标** | `esp32s3` |
| **开发板分辨率** | 800 × 480（`res_800_480`） |
| **支持的闪存容量** | 仅 16 MB |
| **同级模块** | 参见 [esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)、[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) |

本模块遵循 `boards/` 下所有其他开发板都采用的相同三文件模式：

| 文件 | 作用 |
|---|---|
| `variants.py` | 将每个可构建的变体声明为一个普通的 Python 字典 |
| `build_one.py` | CLI 入口 —— 指定一个变体并分派给 `common.py` |
| `common.py` | 构建引擎 —— 协调 ESP-IDF、资源生成与产物打包 |

关于与开发板无关的共享构建工具（资源生成器、套件打包器、大小报告器、构建管理器），请参见 [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)。

---

## 2. 架构

### 2.1 高层组件关系

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts"
        BO["build_one.py\n（命令行入口）"]
        CM["common.py\n（构建引擎）"]
        VA["variants.py\n（变体注册表）"]
    end

    subgraph "Shared tools (tools/build_scripts/)"
        GR["generate_resources.py"]
        PK["package_user_resources_kit.py"]
        FM["flash_mgr.py"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py"]
    end

    subgraph "同级板卡模块"
        FAC["esp32s3_8048s043c_factory\n（出厂变体构建）"]
    end

    subgraph "Output (installer/)"
        INS["installer/ESP32S3_8048S043C_16MB_*/\n  firmware.bin\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ui_resources_*.bin\n  flash_map.json\n  ui_resources_kit/\n  installer_history.log"]
    end

    BO -->|"查找变体字典"| VA
    BO -->|"build_variant / check_variant"| CM
    CM -->|"idf.py build / reconfigure"| IDF
    CM -->|"generate_resources.py --variant"| GR
    CM -->|package_user_resources_kit.py| PK
    CM -->|"flash_mgr.py --generate"| FM
    CM -->|缺少构建产物时自动构建| FAC
    IDF -->|固件二进制文件| INS
    GR -->|ui_resources_*.bin| INS
    FAC -->|引导程序 + 分区表| INS
    FM -->|*.json 烧写映射表| INS
    PK -->|ui_resources_kit/| INS
```

### 2.2 脚本级依赖

```mermaid
graph LR
    BO["build_one.py"] -->|"from common import build_variant, check_variant"| CM["common.py"]
    BO -->|"from variants import VARIANTS, FACTORY_VARIANTS"| VA["variants.py"]
    CM -->|"from variants import FACTORY_VARIANTS\n（自动重建出厂路径）"| VA
```

---

## 3. 文件结构

```
boards/esp32s3_8048s043c/
└── build_scripts/
    ├── build_one.py   # CLI: build or validate one named variant
    ├── common.py      # Build engine: ESP-IDF wrapper + artefact pipeline
    └── variants.py    # Variant registry: cmake flag sets + build directories
```

`common.py` 和 `variants.py` 中的所有路径都以下列内容为基准：

| 锚点 | 值 | 派生自 |
|---|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048s043c/build_scripts` | `__file__` |
| `BOARD_ROOT` | `boards/esp32s3_8048s043c` | `SCRIPT_DIR/..` |
| `REPO_ROOT` | 仓库根目录 | `SCRIPT_DIR/../../..` |
| `IDF_PATH` | ESP-IDF 安装目录 | `$IDF_PATH` 环境变量（默认：`C:\Users\luc\esp\v5.4.3\esp-idf`） |

---

## 4. 核心概念

### 4.1 变体字典

每个可构建的配置都表示为一个包含四个键的普通 Python 字典：

```python
{
    "name":      str,        # Human-readable identifier used in logging and directory names
    "cmake":     list[str],  # Flat list of -D KEY=VALUE arguments forwarded to idf.py
    "cwd":       str,        # Working directory for idf.py (REPO_ROOT or FACTORY_DIR)
    "build_dir": str,        # Absolute path to the per-variant build output directory
}
```

存在两个注册表：
- **`VARIANTS`** —— 常规固件变体；`cwd` 为 `REPO_ROOT`。
- **`FACTORY_VARIANTS`** —— 出厂应用变体；`cwd` 为 `boards/esp32s3_8048s043c/Factory/`。

`build_one.py` 使用 `{**FACTORY_VARIANTS, **VARIANTS}` 将两者合并，因此每个名称都可以从单次 CLI 调用中访问到。

### 4.2 确定性默认值（全部关闭的基线）

`variants.py` 定义了 `ROOT_CMAKE_OPTIONS` —— 整个项目中所有可切换 CMake 选项的完整列表（开发板选择、内存大小、PSRAM、固件目标、传输方式、功能特性）。`make_variant_args()` 预先生成 `DEFAULT_OFF_CMAKE_ARGS`，将每个选项都设为 `OFF`，然后仅选择性地覆盖属于所请求变体的那些标志：

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # Every option = OFF
    for flag in on_flags:
        args.extend(["-D", flag])          # Override specific options to ON
    return args
```

这可以确保来自不同变体先前构建的陈旧 CMake 缓存值不会泄漏到当前构建中。

### 4.3 IDF_TARGET 防护

`common.py` 中的 `prepare_build_dir()` 会在构建目录内写入一个 `.idf_target` 标记文件。在任何构建之前，`_ensure_clean_build_dir()` 会读取该标记，如果构建目录是为不同的目标芯片生成的，则清空整个构建目录。这样可以防止同一台主机最近为不同的 ESP32 变体构建过时，出现 MCU 静默交叉污染的问题。

### 4.4 工厂产物自动重建

常规固件变体依赖于由 `factory_16mb` 变体生成的工厂产物（自定义 bootloader 二进制文件、分区表）。`copy_factory_artifacts()` 会检查 `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` 中是否包含 `bootloader_*.bin` 文件。如果没有——或者该目录为空，因为 `cmake/targets.cmake` 重建了它但尚未完成构建——则会自动运行 `build_variant(factory_16mb_config)`，然后再继续常规构建。

### 4.5 资源变体字符串

`resource_variant_string(cmake_args)` 将 CMake 标志解码回 `generate_resources.py` 所使用的字符串格式（例如 `16mb_wifi_grblhal`）。对于 Factory 变体（它没有 UI 资源分区），该函数返回 `None`，从而使 `generate_resources()` 静默跳过该变体的资源生成。

---

## 5. 组件参考

### 5.1 `variants.py`

#### `make_variant_args(*on_flags) → list[str]`

为某个变体创建完整的 cmake 参数列表。

| 方面 | 详情 |
|---|---|
| **输入** | 一个或多个 `"KEY=VALUE"` 字符串（要启用的标志） |
| **输出** | 扁平的 `list[str]`，由 `-D KEY=VALUE` 键值对组成：先列出所有选项为 OFF，再追加所请求的覆盖项 |
| **副作用** | 无——纯函数 |

```python
make_variant_args("ESP32S3_8048S043C=ON", "MEMORY_16_MB=ON", "WIFI_SERVICE=ON")
# → ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", ..., "-D", "ESP32S3_8048S043C=ON",
#    "-D", "MEMORY_16_MB=ON", "-D", "WIFI_SERVICE=ON"]
```

#### `ROOT_CMAKE_OPTIONS`

所有项目级 CMake 选项的总列表。按类别分组：

| 类别 | 选项 |
|---|---|
| 开发板选择 | `ESP32S3_8048S043C`、`ESP32S3_4827S043C`、`ESP32S3_8048S050C`、…（共 15 款开发板） |
| 内存大小 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 固件目标 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_MARLIN`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_REPETIER`、`TARGET_FW_NONE` |
| 传输方式 | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE` |
| 功能特性 | `TFT_UI_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`LUA_INTERPRETER_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`WEBUI_SERVER`、`SOCKET_CLIENT_SERVICE`、`UPDATE_SERVICE`、… |

#### `VARIANTS` 与 `FACTORY_VARIANTS`

完整表格请参见[第 6 节](#6-变体目录)。

---

### 5.2 `build_one.py`

#### `main()`

CLI 入口点。接受一个位置参数形式的变体名称，以及可选的模式标志。

```
python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]
```

| 标志 | 行为 |
|---|---|
| *（无）* | 通过 `build_variant()` 完整构建指定的变体 |
| `--clean` | 清理构建目录和安装包目录，然后退出 |
| `--check` | 通过 `check_variant()` 校验 cmake 配置，不进行编译 |
| `--dev` | 抑制 `PROD_BUILD=ON`（开发构建） |
| `--jobs=N` | 设置 `CMAKE_BUILD_PARALLEL_LEVEL=N` 以进行并行 ninja 编译 |

**错误处理**：
- 未指定变体名称 → 打印用法和可用名称，并以退出码 1 退出。
- 名称未知 → 打印错误信息和有效名称列表，并以退出码 1 退出。
- 构建/检查失败 → 转发来自 `common.py` 的非零退出码。

---

### 5.3 `common.py`

#### `build_variant(config) → int`

主构建编排器。成功时返回 0，任何失败时返回非零值。

**流水线**（按顺序）：

```
1. If --clean: wipe build dir + installer dir → return 0
2. prepare_build_dir()           — IDF_TARGET guard, create dir, write marker
3. generate_resources()          — produce ui_resources_*.bin + esp3d_ui_offsets.h
4. run_cmake_build()             — idf.py build
5. _show_size_report()           — idf.py size (informational, non-gating)
6. copy_factory_artifacts()      — auto-build factory_16mb if missing, copy to installer/
7. _copy_ui_resources_bin()      — copy ui_resources_*.bin to installer/
8. _package_user_resources_kit() — assemble standalone end-user kit
9. _log_firmware_artifacts()     — append timestamped record to installer_history.log
10. generate_flash_map()         — run flash_mgr.py --generate → *.json flash map
```

如果 `cwd != REPO_ROOT`（即工厂变体自身），则跳过步骤 6–10，因为工厂构建会独立生成自己的安装包目录。

---

#### `check_variant(config) → int`

试运行校验。运行 `idf.py reconfigure`（仅执行 CMake 配置阶段），以便在不编译任何内容的情况下捕获 cmake 错误。适用于 CI 的预检，或快速校验新的变体定义。

---

#### `prepare_build_dir(build_dir)`

确保 `build_dir` 存在，并且属于预期的 IDF 目标（`esp32s3`）。该函数委托给 `_ensure_clean_build_dir()`，后者读取 `.idf_target`，并在存储的目标与 `EXPECTED_IDF_TARGET` 不匹配时清空该目录。必须在 `generate_resources()` 向 `build_dir` 写入任何文件**之前**调用，这样 cmake 启动时标记文件就已存在。

---

#### `generate_resources(cmake_args, build_dir) → int`

通过 `resource_variant_string()` 将 `cmake_args` 解码为资源变体字符串，然后调用：

```bash
python tools/build_scripts/generate_resources.py \
    --variant <variant>          \
    --resolution res_800_480     \
    --partition-csv boards/esp32s3_8048s043c/partitions_16mb.csv \
    --out <build_dir>            \
    [--board-resources boards/esp32s3_8048s043c/resources/]
```

仅当 `boards/esp32s3_8048s043c/resources/` 存在时才会追加 `--board-resources` 参数，从而允许在共享资源默认值之上按开发板可选地覆盖图标/字体/主题。对于没有可识别资源变体的变体（例如 Factory），返回 0（静默跳过）。

---

#### `copy_factory_artifacts(cmake_args) → int`

1. 检查 `boards/esp32s3_8048s043c/Factory/installer/ESP3D-FACTORY_16MB/` 中是否存在 `bootloader_*.bin`（`_factory_artifacts_complete()`）。
2. 如果不存在或目录为空：调用 `_build_missing_factory()`，它从 `FACTORY_VARIANTS` 中查找匹配的 factory 配置，并对其运行完整的 `build_variant()`。
3. 将所有产物（不包括 `size_report.txt`）复制到 `installer/<config_name>/`。
4. 向 `installer_history.log` 追加一个 `FACTORY` 日志段。

---

#### `build_config_name(cmake_args) → str`

从 cmake 标志推导安装程序子目录名称。格式：
```
ESP32S3_8048S043C_<memory>_<radio>_<firmware>
```

示例：
- `ESP32S3_8048S043C_16MB_wifi_fluidnc`
- `ESP32S3_8048S043C_16MB_serial_grbl`
- `ESP32S3_8048S043C_16MB_bt_serial_grblhal`

---

#### `resource_variant_string(cmake_args) → str | None`

将 cmake 标志映射为 `generate_resources.py` 的变体字符串。格式：`<mem>mb_<transport>_<firmware>`。

| 设为 ON 的 cmake 标志 | 资源变体字符串 |
|---|---|
| `MEMORY_16_MB`、`WIFI_SERVICE`、`TARGET_FW_FLUIDNC` | `16mb_wifi_fluidnc` |
| `MEMORY_16_MB`、`TARGET_FW_GRBL`（未显式指定无线方式） | `16mb_serial_grbl` |
| `MEMORY_16_MB`、`BT_SERIAL_SERVICE`、`TARGET_FW_GRBLHAL` | `16mb_bt_serial_grblhal` |
| `MEMORY_16_MB`、`BT_BLE_SERVICE`、`TARGET_FW_FLUIDNC` | `16mb_bt_ble_fluidnc` |
| 出厂变体（无可识别的内存/固件组合） | `None` —— 跳过资源生成 |

---

#### `run_cmake_build(cmake_args, cwd, build_dir) → int`

组装并运行：
```bash
python $IDF_PATH/tools/idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build
```

对子进程应用的环境变量覆盖：
- `IDF_TARGET=esp32s3` —— 无论 VS Code / shell 中作何设置，都强制指定正确的目标。
- `CMAKE_BUILD_PARALLEL_LEVEL=N` —— 当 `sys.argv` 中存在 `--jobs=N` 时设置（由 `build_mgr.py` 传递）。

除非 `sys.argv` 中存在 `--dev`，否则都会追加 `PROD_BUILD=ON`。

---

#### `generate_flash_map(config)`

调用 `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate`（可选附带 `--flash-params boards/esp32s3_8048s043c/flash_params.json`）。生成该变体的 JSON 烧录映射表，供 Web 安装程序和 `flash_mgr` 使用。

---

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

查找由 `generate_resources.py` 写入的 `ui_resources_manifest_*.json`，并调用：
```bash
python tools/build_scripts/package_user_resources_kit.py \
    --variant <variant>         \
    --manifest <manifest_path>  \
    --out installer/<config>/ui_resources_kit/
```

生成一个独立目录（无需克隆仓库），最终用户可通过 SD 卡自定义图标、字体和主题颜色。参见 [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)。

---

#### 辅助支持函数

| 函数 | 用途 |
|---|---|
| `ensure_idf_py()` | 校验 `idf.py` 是否存在于 `IDF_PATH`；若缺失则报错退出 |
| `clean_build_dir(build_dir)` | 对 `build_dir` 执行 `shutil.rmtree` |
| `parse_cmake_flags(cmake_args)` | 将扁平的 `-D KEY=VALUE` 列表解析为 `{KEY: VALUE}` 字典 |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 为 `check_variant()` 运行 `idf.py reconfigure` |
| `_show_size_report(build_dir, cwd)` | 运行 `idf.py size` —— 仅供参考，不作为门禁 |
| `installer_dir_for(config)` | 返回配置字典对应的安装程序输出目录路径 |
| `_factory_artifacts_complete(source_dir)` | 仅当目录存在**且**包含 `bootloader_*.bin` 时返回 `True` |
| `_build_missing_factory(source_dir)` | 解析并构建安装目录与 `source_dir` 匹配的工厂变体 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 将 `ui_resources_*.bin` 从构建目录复制到安装目录 |
| `_log_firmware_artifacts(...)` | 向 `installer_history.log` 追加带时间戳的 `FIRMWARE` 段 |
| `_get_jobs_env_value()` | 从 `sys.argv` 解析 `--jobs=N` 以获取 `CMAKE_BUILD_PARALLEL_LEVEL` |

---

## 6. 变体目录

### 常规固件变体（`VARIANTS`）

| 名称 | 内存 | 无线电 | CNC 固件 | 附加服务 | 构建目录 |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi | FluidNC | 串口、mDNS、Socket Client、Lua、更新 | `build/esp32s3_8048s043c_16mb_wifi_fluidnc/` |
| `16mb_serial_fluidnc` | 16 MB | 串口 | FluidNC | 更新 | `build/esp32s3_8048s043c_16mb_serial_fluidnc/` |
| `16mb_serial_grbl` | 16 MB | 串口 | GRBL | 更新 | `build/esp32s3_8048s043c_16mb_serial_grbl/` |
| `16mb_wifi_grblhal` | 16 MB | WiFi | grblHAL | 串口、mDNS、Socket Client、Lua、更新 | `build/esp32s3_8048s043c_16mb_wifi_grblhal/` |

所有常规变体都启用 `TFT_UI_SERVICE=ON` 和 `TFT_TOUCH_SERVICE=ON`。

### 工厂变体（`FACTORY_VARIANTS`）

| 名称 | 内存 | CWD | 构建目录 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s043c/Factory/` | `boards/esp32s3_8048s043c/Factory/build/factory_16mb/` |

工厂变体生成所有常规变体所依赖的自定义 bootloader 和分区表产物。它在 `Factory/` 子目录中运行，并在 `Factory/installer/ESP3D-FACTORY_16MB/` 下生成自己的安装程序输出。工厂应用的详细信息请参见 [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)。

---

## a14 构建变更

- 安装目录名称来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不带日志后缀）作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既适用于带日志的变体，也适用于不带日志的变体（构建尾部信息，参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 7. 构建流程

```mermaid
flowchart TD
    CLI(["python build_one.py variant_name [flags]"])
    CLI --> LOOKUP["从 VARIANTS + FACTORY_VARIANTS 查找变体字典\n"]
    LOOKUP --> MODE{标志？}

    MODE -- "--check" --> CHECK["check_variant()\nidf.py 重新配置\n仅验证 cmake"]
    CHECK --> CHKRES{结果}
    CHKRES -- 0 --> CHKOK(["OK"])
    CHKRES -- "非 0" --> CHKFAIL(["FAILED"])

    MODE -- "--clean" --> CLEAN["清理 build_dir\n清理 installer_dir\n如果 cwd 是 factory：同时清理上级构建目录"]
    CLEAN --> CLEANOK(["完成 - 未构建任何产物"])

    MODE -- "构建" --> PREP["prepare_build_dir()\nIDF_TARGET 保护判断\n创建目录并写入 .idf_target 标记文件"]
    PREP --> GENRES["generate_resources()\n解析 resource_variant_string()\n运行 generate_resources.py\n--variant --resolution --partition-csv --out"]
    GENRES --> RESOK{rc == 0?}
    RESOK -- 否 --> FAILRES(["失败\nUI 资源生成"])
    RESOK -- 是 --> BUILD["run_cmake_build()\nidf.py -B build_dir ... build\n环境变量：IDF_TARGET=esp32s3、PROD_BUILD=ON"]
    BUILD --> BUILDOK{rc == 0?}
    BUILDOK -- 否 --> FAILBUILD(["失败\ncmake/ninja 构建"])
    BUILDOK -- 是 --> SIZE["_show_size_report()\nidf.py size（仅供参考）"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？}
    FACTCHECK -- "factory variant\ncwd = Factory/" --> DONE

    FACTCHECK -- "常规变体" --> COPYFACT["copy_factory_artifacts()\nCheck Factory/installer/ESP3D-FACTORY_16MB/\n_factory_artifacts_complete()"]
    COPYFACT --> FACTPRES{bootloader_*.bin\npresent?}
    FACTPRES -- 否 --> AUTOBUILD["_build_missing_factory()\nLookup factory config\nRun build_variant(factory_16mb)"]
    AUTOBUILD --> COPYFACT2["Copy bootloader, partitions, ota_data\nto installer/config_name/ dir"]
    FACTPRES -- 是 --> COPYFACT2
    COPYFACT2 --> VERIFYBL["Verify bootloader in installer/\nPrint file size to console"]
    VERIFYBL --> COPYUI["_copy_ui_resources_bin()\nCopy ui_resources_*.bin\nfrom build_dir to installer/"]
    COPYUI --> KITPACK["_package_user_resources_kit()\n查找 ui_resources_manifest_*.json\n运行 package_user_resources_kit.py\n--out installer/config/ui_resources_kit/"]
    KITPACK --> LOGARTS["_log_firmware_artifacts()\n将 FIRMWARE 部分追加\n到 installer_history.log"]
    LOGARTS --> FLASHMAP["generate_flash_map()\nflash_mgr.py --generate\n生成 *.json 闪存映射图"]
    FLASHMAP --> DONE(["OK"])
```

---

## 8. 数据流：产物组装

```mermaid
flowchart LR
    subgraph "cmake 标志来源"
        FLAGS["VARIANTS / FACTORY_VARIANTS\ndicts in variants.py"]
    end

    subgraph "generate_resources.py"
        RESGEN["ui_resources_*.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json"]
    end

    subgraph idf.py build
        IDFBUILD["firmware.bin\nfirmware.elf\n*.map"]
    end

    subgraph "Factory build (factory_16mb)"
        FACTBUILD["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin"]
    end

    subgraph "package_user_resources_kit.py"
        KITBUILD["ui_resources_kit/\n  build_ui_resources_from_manifest.py\n  resources_config.py\n  *.png  *.ttf  *.fnt"]
    end

    subgraph "flash_mgr.py --generate"
        FLASHMAP["ESP32S3_8048S043C_16MB_*.json\nflash address map"]
    end

    subgraph "installer/ESP32S3_8048S043C_16MB_radio_fw/"
        INSTALLER["bootloader_16MB.bin\npartitions_16MB.bin\nota_data_initial.bin\nfirmware.bin\nui_resources_*.bin\n*.json flash map\nui_resources_kit/\ninstaller_history.log"]
    end

    FLAGS -->|"cmake 参数"| RESGEN
    FLAGS -->|"cmake 参数"| IDFBUILD
    FLAGS -->|"make_variant_args"| FACTBUILD
    RESGEN --> INSTALLER
    IDFBUILD --> INSTALLER
    FACTBUILD --> INSTALLER
    KITBUILD --> INSTALLER
    FLASHMAP --> INSTALLER
    RESGEN -->|"清单 JSON"| KITBUILD
    INSTALLER -->|"变体目录路径"| FLASHMAP
```

---

## 9. 模块间依赖

```mermaid
graph TD
    subgraph "esp32s3_8048s043c_build_scripts (本模块)"
        BO["build_one.py"]
        CM["common.py"]
        VA["variants.py"]
    end

    subgraph "同级开发板"
        FAC["esp32s3_8048s043c_factory\n出厂应用 + 自定义引导程序"]
        BSP["esp32s3_8048s043c_bsp\n板级支持包"]
    end

    subgraph "共享构建工具"
        GENRES["generate_resources.py\n(tools/build_scripts)"]
        KITPKG["package_user_resources_kit.py\n(tools/build_scripts)"]
        BLDMGR["build_mgr.py\n(tools/build_scripts)"]
    end

    subgraph "运行时工具"
        ESPIDF["idf.py  (ESP-IDF v5.4.3)"]
        FLASHMGR["flash_mgr.py\n(tools/flash_scripts)"]
    end

    BO --> CM
    BO --> VA
    CM --> VA
    CM --> GENRES
    CM --> KITPKG
    CM --> FLASHMGR
    CM --> ESPIDF
    CM -->|"缺少产物时自动触发"| FAC
    BLDMGR -->|子进程：python build_one.py| BO
    FAC -->|bootloader + 分区表二进制文件| CM
    BSP -->|由 idf.py 编译进固件| ESPIDF
```

**与 `build_mgr.py` 的关系**：更上层的 [Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md) `build_mgr.py` 脚本通过将各开发板的 `build_one.py` 作为子进程调用，来协调多开发板、多变体的批量构建，并传递 `--jobs=N` 以进行并行编译。本模块既可由开发者直接调用，也可作为 `build_mgr.py` 的子进程调用。

---

## 10. 用法

### 构建单个变体

```bash
cd boards/esp32s3_8048s043c/build_scripts

python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py factory_16mb
```

### 列出所有可用变体

```bash
python build_one.py
```

输出：
```
Usage: build_one.py <variant_name> [--clean] [--check]
Available variants:
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

### 重新构建前清理

```bash
python build_one.py 16mb_wifi_fluidnc --clean   # wipe artifacts only
python build_one.py 16mb_wifi_fluidnc            # then build fresh
```

### 在不编译的情况下验证 cmake 配置

```bash
python build_one.py 16mb_wifi_grblhal --check
```

### 开发者构建（跳过 `PROD_BUILD=ON`）

```bash
python build_one.py 16mb_serial_fluidnc --dev
```

### 并行编译

```bash
python build_one.py 16mb_wifi_fluidnc --jobs=8
```

### 所需环境

```bash
# ESP-IDF must be activated before running any build
. $IDF_PATH/export.sh          # Linux / macOS
%IDF_PATH%\export.bat          # Windows

# IDF_PATH must point to ESP-IDF v5.4.3
export IDF_PATH=/path/to/esp-idf
```

如果未设置 `IDF_PATH`，`common.py` 会回退到 `C:\Users\luc\esp\v5.4.3\esp-idf`，若在该路径下找不到 `idf.py`，则给出明确的错误并退出。

---

## 11. 开发板常量与环境

| 常量 | 值 | 用途 |
|---|---|---|
| `RESOLUTION` | `res_800_480` | 传递给 `generate_resources.py` —— 为 800×480 屏幕选择图片/字体缩放比例 |
| `EXPECTED_IDF_TARGET` | `esp32s3` | 写入 `.idf_target` 标记文件；不匹配时会触发对构建目录的完全清理 |
| `_TARGET_MARKER` | `.idf_target` | 每个构建目录的 IDF 目标校验文件的文件名 |
| `PROD_BUILD=ON` | CMake 定义 | 除非存在 `--dev` 标志，否则一律应用；启用 `cmake/` 中的生产环境优化 |
| 工厂安装程序子目录 | `ESP3D-FACTORY_16MB` | 硬编码的名称，与 `cmake/targets.cmake` 中工厂构建的输出路径一致 |

### 构建目录结构

```
<REPO_ROOT>/
├── build/
│   ├── esp32s3_8048s043c_16mb_wifi_fluidnc/       ← idf.py -B target
│   │   ├── .idf_target                             ← "esp32s3"
│   │   ├── esp3d_ui_offsets.h                      ← generate_resources output
│   │   ├── ui_resources_16mb_wifi_fluidnc.bin
│   │   ├── ui_resources_manifest_16mb_wifi_fluidnc.json
│   │   └── ... (cmake / ninja artifacts)
│   └── esp32s3_8048s043c_16mb_serial_grbl/
│       └── ...
│
├── installer/
│   └── ESP32S3_8048S043C_16MB_wifi_fluidnc/
│       ├── firmware.bin                             ← from idf.py build
│       ├── bootloader_16MB.bin                      ← from factory_16mb build
│       ├── partitions_16MB.bin                      ← from factory_16mb build
│       ├── ota_data_initial.bin                     ← from factory_16mb build
│       ├── ui_resources_16mb_wifi_fluidnc.bin       ← from generate_resources
│       ├── ESP32S3_8048S043C_16MB_wifi_fluidnc.json ← from flash_mgr
│       ├── ui_resources_kit/                        ← from package_user_resources_kit
│       └── installer_history.log
│
└── boards/esp32s3_8048s043c/
    └── Factory/
        └── installer/
            └── ESP3D-FACTORY_16MB/                  ← factory build output (source)
                ├── bootloader_16MB.bin
                ├── partitions_16MB.bin
                └── ota_data_initial.bin
```

---

## 另见

- **[esp32s3_8048s043c_bsp.md](esp32s3_8048s043c_bsp.md)** — 开发板支持包：ST7262 RGB 显示屏驱动、GT911 触摸、LVGL 初始化、基于 vsync 的刷新回调、`bsp_accessFs`/`bsp_releaseFs` SD 卡仲裁
- **[esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md)** — 出厂应用：触摸校准界面、SD 卡升级流程、OTA 分区管理、自定义 bootloader 钩子
- **[Build,_Resource_&_Development_Toolchain.md](Build_and_Development_Tools.md)** — 共享构建工具：`build_mgr.py`（批量构建）、`generate_resources.py`（UI 资源分区）、`package_user_resources_kit.py`、体积报告脚本
- **[esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md)** — 同系列开发板的构建脚本（同样的三文件模式，不同的屏幕分辨率和变体）
- **[esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md)** — 同系列的 800×480 开发板，RGB 屏类型相同但 BSP 不同
- **[docs/guides/board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)** — 项目级构建指南：IDF 配置、功能开关、分区策略
- **[docs/ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — UI 资源分区格式、`generate_resources.py` API、SD 卡升级工作流程
