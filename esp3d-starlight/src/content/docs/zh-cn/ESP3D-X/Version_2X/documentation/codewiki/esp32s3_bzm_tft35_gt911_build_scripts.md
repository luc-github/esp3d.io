---
title: "esp32s3_bzm_tft35_gt911_build_scripts"
---

# esp32s3_bzm_tft35_gt911_build_scripts

## 简介

`esp32s3_bzm_tft35_gt911_build_scripts` 模块包含针对 **ESP32-S3 BZM TFT35 GT911** 硬件目标的开发板专用 Python 构建自动化脚本——这是一款配备 480×320 ST7796 SPI 显示屏和 GT911 电容触摸控制器的 ESP32-S3 开发板。

这些脚本位于 `boards/esp32s3_bzm_tft35_gt911/build_scripts/`，是为该开发板编译、打包和安装任何固件变体的唯一权威入口。它们编排了完整的流水线：UI 资源生成、通过 `idf.py` 执行 ESP-IDF cmake 构建、出厂产物管理、安装包打包以及 flash-map 生成。

该模块是 BSP 层中反复出现的开发板专用构建模式的一个实例；其同级模块遵循完全相同的三文件结构。这些开发板之间的差异（显示驱动、触摸控制器、分辨率、内存）完全隔离在 `variants.py` 以及该开发板的 `CMakeLists.txt` / `sdkconfig` 文件中——`common.py` 中的流水线逻辑则按约定共享。

---

## 架构

### 模块结构

```
boards/esp32s3_bzm_tft35_gt911/
└── build_scripts/
    ├── build_one.py      # CLI entry point — builds or checks a single named variant
    ├── common.py         # Build pipeline engine and helper utilities
    └── variants.py       # Variant matrix (cmake flags + paths for every build config)
```

### 组件关系

```mermaid
graph TD
    A[build_one.py\n::main] -->|查找变体配置| B[variants.py\n::make_variant_args]
    A -->|委托给| C[common.py\n::build_variant]
    A -->|委托给| D[common.py\n::check_variant]

    B --> E[VARIANTS 字典\n8mb_wifi_fluidnc\n8mb_serial_fluidnc\n8mb_serial_grbl\n8mb_wifi_grblhal]
    B --> F[FACTORY_VARIANTS 字典\nfactory_8mb]

    C --> G[generate_resources.py\ntools/build_scripts/]
    C --> H[idf.py build\nESP-IDF v5.4.3]
    C --> I[出厂产物\nbootloader + partitions]
    C --> J[package_user_resources_kit.py\ntools/build_scripts/]
    C --> K[flash_mgr.py\ntools/flash_scripts/]

    D --> H
```

### 在更大系统中的位置

```mermaid
graph LR
    subgraph Board_BSP["boards/esp32s3_bzm_tft35_gt911/"]
        BS[build_scripts/\nbuild_one.py\ncommon.py\nvariants.py]
        BSP[components/bsp/\nboard_init.c]
        FAC[Factory/\n工厂应用 + 引导程序]
    end

    subgraph Tools["tools/build_scripts/"]
        GR[generate_resources.py]
        PK[package_user_resources_kit.py]
        FM[flash_mgr.py]
    end

    subgraph Output["installer/<variant>/"]
        BIN[固件 .bin]
        BOOT[bootloader_8MB.bin]
        PART[partitions_8MB.bin]
        UI[ui_resources_*.bin]
        KIT[ui_resources_kit/]
        MAP[variant.json]
    end

    BS -->|调用| GR
    BS -->|调用 idf.py| BSP
    BS -->|复制自| FAC
    BS -->|调用| PK
    BS -->|调用| FM
    BS -->|生成| Output
```

> 参见 [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) 了解本次构建所针对的运行时 BSP 层。  
> 参见 [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) 了解其构建产物在此处被使用的出厂应用（factory app）。  
> 参见 [tools_build_scripts.md](tools_build_scripts.md) 了解这些脚本所调用的共享资源生成工具链。

---

## 组件参考

### `variants.py` — 变体矩阵

#### `make_variant_args(*on_flags)`

变体系统的基础。它通过以下方式生成完整的 cmake `-D` 参数列表：

1. 从 `DEFAULT_OFF_CMAKE_ARGS` 开始——每个已知的 cmake 选项（开发板选择器、内存、PSRAM、传输方式、固件目标、功能特性）都显式设置为 `OFF`。
2. 再用每个 `on_flags` 参数扩展该列表，格式为 `-D <flag>`（其中已包含 `=ON`）。

**为什么先全部设为 OFF？**  
ESP-IDF 的 cmake 会在多次构建之间缓存取值。如果不显式地把每个选项置零，上一个变体遗留的过期缓存可能会在新构建中静默地启用某些功能。全 OFF 的基线可防止变体之间的相互污染。

```python
# Example: produce cmake args for the 8mb_wifi_fluidnc variant
make_variant_args(
    "ESP32S3_BZM_TFT35_GT911=ON",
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
# → [..., "-D", "ESP32S3_BZM_TFT35_GT911=OFF", ..., "-D", "ESP32S3_BZM_TFT35_GT911=ON", ...]
```

#### 变体注册表

所有变体都以 Python 字典的形式定义在 `VARIANTS` 和 `FACTORY_VARIANTS` 中。每个条目包含：

| 键 | 说明 |
|-----|-------------|
| `name` | 规范标识符字符串 |
| `cmake` | 由 `make_variant_args` 生成的 `-D` 参数列表 |
| `cwd` | `idf.py` 的工作目录（固件为 `REPO_ROOT`，工厂为 `FACTORY_DIR`） |
| `build_dir` | cmake 构建目录的绝对路径 |

**固件变体（`VARIANTS`）**

| 变体名称 | 存储器 | 传输方式 | 固件 | 主要特性 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi（套接字客户端） | FluidNC | mDNS、LUA、TFT 界面、触摸 |
| `8mb_serial_fluidnc` | 8 MB | UART 串口 | FluidNC | TFT 界面、触摸 |
| `8mb_serial_grbl` | 8 MB | UART 串口 | GRBL | TFT 界面、触摸 |
| `8mb_wifi_grblhal` | 8 MB | WiFi（套接字客户端） | grblHAL | mDNS、TFT 界面、触摸 |

**工厂变体（`FACTORY_VARIANTS`）**

| 变体名称 | 存储器 | 用途 |
|---|---|---|
| `factory_8mb` | 8 MB | 初始刷写：自定义 bootloader + 分区表 + 工厂应用 |

> **注意**：工厂变体将 `cwd` 设为 `FACTORY_DIR`（即 `Factory/` 子目录），并与主固件分开构建。它们生成所有常规变体所依赖的 bootloader 和分区二进制文件。

#### 开发板专用常量

| 常量 | 值 | 用途 |
|---|---|---|
| `RESOLUTION` | `"res_480_320"` | 传递给 `generate_resources.py`，用于为 480×320 ST7796 显示屏选择正确的图标/字体尺寸 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` | 强制写入构建环境，防止 VSCode 或 shell 设置导致 IDF 目标不匹配 |

---

### `common.py` — 构建流水线引擎

#### `build_variant(config)`

主构建函数。为给定的变体配置字典执行完整的流水线。

```mermaid
flowchart TD
    Start([调用了 build_variant]) --> Clean{--clean 标志？}
    Clean -->|是| Wipe[wipe build_dir\nwipe installer_dir\nreturn 0]
    Clean -->|否| Prep[prepare_build_dir\n为目录标记 .idf_target]

    Prep --> GenRes[generate_resources\nui_resources 分区 .bin\nesp3d_ui_offsets.h]
    GenRes --> ResFail{失败？}
    ResFail -->|是| Fail([失败])
    ResFail -->|否| CMake[run_cmake_build\nidf.py -B build_dir build]

    CMake --> CMakeFail{失败？}
    CMakeFail -->|是| Fail
    CMakeFail -->|否| Size[_show_size_report\nidf.py size]

    Size --> IsMain{cwd == REPO_ROOT?\n固件变体}
    IsMain -->|否 - 出厂变体| Done([OK])
    IsMain -->|是| CopyFac[copy_factory_artifacts\n引导程序 + 分区]
    CopyFac --> FacFail{失败？}
    FacFail -->|是| Fail
    FacFail -->|否| CopyUI[_copy_ui_resources_bin\nui_resources_*.bin]
    CopyUI --> Kit[_package_user_resources_kit\nui_resources_kit/]
    Kit --> Log[_log_firmware_artifacts\ninstaller_history.log]
    Log --> Map[generate_flash_map\nvariant.json]
    Map --> Done
```

**关键行为**：

- `--clean` 会跳过整个构建过程，仅删除产物——清理完成后立即返回 `0`。
- 对于工厂变体（`cwd != REPO_ROOT`），只有直到 `_show_size_report` 的步骤会执行。产物打包步骤会被跳过。
- 如果 `copy_factory_artifacts` 发现缺少工厂二进制文件，它会在继续之前**自动触发一次工厂构建**。这确保了 bootloader 和分区表始终可用。

#### `check_variant(config)`

一种轻量级的检查模式，只运行 `idf.py reconfigure`（仅 cmake 配置）而不进行编译。在 `build_one.py` 中与 `--check` 标志配合使用。适用于在不付出完整构建代价的情况下校验 cmake 标志和 sdkconfig。

#### 资源生成辅助函数

| 函数 | 用途 |
|---|---|
| `resource_variant_string(cmake_args)` | 将 cmake 标志转换为 `generate_resources.py` 的变体字符串（例如 `8mb_wifi_fluidnc`）。对于没有 UI 资源分区的工厂变体返回 `None`。 |
| `generate_resources(cmake_args, build_dir)` | 使用正确的 `--variant`、`--resolution`、`--partition-csv` 和 `--out` 参数调用 `tools/build_scripts/generate_resources.py`。如果开发板根目录下存在 `resources/` 目录，则可选地传入 `--board-resources`。 |

#### 构建目录管理

| 函数 | 用途 |
|---|---|
| `prepare_build_dir(build_dir)` | 确保 `build_dir` 存在并写入 `.idf_target` 标记文件。首先调用 `_ensure_clean_build_dir`，如果缓存的目标不匹配 `esp32s3`，则清空该目录。 |
| `_ensure_clean_build_dir(build_dir)` | 从已有的构建目录中读取 `.idf_target`。如果该值与 `EXPECTED_IDF_TARGET` 不匹配，则使用 `shutil.rmtree` 删除该目录，以防止跨目标损坏。 |

#### 工厂产物管理

| 函数 | 用途 |
|---|---|
| `copy_factory_artifacts(cmake_args)` | 将 bootloader 和分区二进制文件从 `Factory/installer/ESP3D-FACTORY_8MB/` 复制到 `installer/<variant>/`。跳过 `size_report.txt`，以免覆盖固件变体自己的报告。 |
| `_factory_artifacts_complete(source_dir)` | 仅当 `source_dir` 存在且至少包含一个 `bootloader_*.bin` 文件时才返回 `True`。空目录（已 cmake 配置但从未构建）与目录缺失同等对待。 |
| `_build_missing_factory(source_dir)` | 定位其 installer 输出与 `source_dir` 匹配的工厂变体，并对其调用 `build_variant`。用于自动重建工厂版本。 |

#### Installer 打包

| 函数 | 用途 |
|---|---|
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 将构建目录中的 `ui_resources_*.bin` 文件复制到 installer 目录。 |
| `_package_user_resources_kit(cmake_args, build_dir, installer_dir)` | 调用 `tools/build_scripts/package_user_resources_kit.py` 来组装独立的 `ui_resources_kit/` 目录——这是一个自包含的打包内容，最终用户无需完整检出仓库即可用它自定义图标、字体和主题颜色。需要 `generate_resources.py` 生成的 manifest JSON。 |
| `generate_flash_map(config)` | 调用 `tools/flash_scripts/flash_mgr.py --generate` 生成该变体的 flash map JSON，Web installer 和刷写工具用它来确切知道在哪些地址刷写什么内容。 |
| `_log_firmware_artifacts(...)` | 向 `installer_history.log` 追加一个带时间戳的段落，将每个文件归类为 `FACTORY` 或 `FIRMWARE`，以供审计使用。 |

#### cmake 命名工具函数

| 函数 | 用途 |
|---|---|
| `build_config_name(cmake_args)` | 从 cmake 标志推导出人类可读的变体输出目录名（例如 `ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc`）。同时用于 `installer/<subdir>` 和日志条目。 |
| `installer_dir_for(config)` | 返回任意变体配置的 installer 输出绝对路径。常规变体映射为 `REPO_ROOT/installer/<build_config_name>`。工厂变体映射为 `Factory/installer/ESP3D-FACTORY_8MB`。 |
| `parse_cmake_flags(cmake_args)` | 将 cmake `-D` 参数列表解析为 `{name: value}` 字典。同时处理 `-D NAME=VALUE`（两个 token）和 `-DNAME=VALUE`（单个 token）两种形式。 |

#### 环境与 IDF 管理

| 函数 | 用途 |
|---|---|
| `ensure_idf_py()` | 确认 `idf.py` 存在于 `IDF_PATH/tools/idf.py`。若未找到则打印清晰的错误信息并退出。`IDF_PATH` 从环境中读取（默认 `C:\Users\luc\esp\v5.4.3\esp-idf`）。 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 组装并运行 `python idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`。在子进程环境中强制设置 `IDF_TARGET=esp32s3`。如果传入了 `--jobs=N`，则传递 `CMAKE_BUILD_PARALLEL_LEVEL`。 |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 与 `run_cmake_build` 相同，但运行 `reconfigure` 而非 `build`。 |
| `_get_jobs_env_value()` | 扫描 `sys.argv`，查找由 `build_mgr.py` 转发的 `--jobs=N` 参数。该值通过 `CMAKE_BUILD_PARALLEL_LEVEL` 传递，因为 `idf.py` 不接受 `-j` 命令行标志。 |

---

### `build_one.py` — 命令行入口

#### `main()`

用于针对单个指定变体的独立命令行接口。

**用法**：
```bash
python build_one.py <variant_name> [--clean] [--check]
```

**行为**：
1. 解析 `sys.argv`，提取变体名称和选项标志。
2. 将 `FACTORY_VARIANTS` 和 `VARIANTS` 合并为单个查找字典。
3. 如果未给出名称，则打印可用变体列表并以代码 1 退出。
4. 如果名称未知，则打印错误并以代码 1 退出。
5. `--check`：调用 `check_variant()`（仅执行 cmake 重新配置）。
6. 默认：调用 `build_variant()`（完整构建流程）。

**示例**：
```bash
# Full build
python build_one.py 8mb_wifi_fluidnc

# Build with clean
python build_one.py 8mb_serial_grbl --clean

# CMake check only (no compilation)
python build_one.py 8mb_wifi_grblhal --check

# Build factory app
python build_one.py factory_8mb
```

> `build_one.py` 通常由 `build_mgr.py` 调用（参见 [tools_build_scripts.md](tools_build_scripts.md)）来构建完整的变体矩阵，但也可以手动运行，用于单个变体的开发周期。

---

## 数据流

### 完整固件构建流程

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant B1 as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py（ESP-IDF）
    participant FS as 文件系统

    Dev->>B1: python build_one.py 8mb_wifi_fluidnc
    B1->>CM: build_variant(config)

    CM->>FS: prepare_build_dir()\n写入 .idf_target 标记

    CM->>GR: generate_resources(cmake_args, build_dir)\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320\n--partition-csv partitions_8mb.csv
    GR-->>FS: ui_resources_8mb_wifi_fluidnc.bin\nesp3d_ui_offsets.h\nui_resources_manifest_*.json

    CM->>IDF: idf.py -B build_dir cmake_args build\n环境变量：IDF_TARGET=esp32s3
    IDF-->>FS: firmware.bin、firmware.elf、map

    CM->>IDF: idf.py -B build_dir size
    IDF-->>Dev: 大小报告（stdout）

    CM->>FS: copy_factory_artifacts()\n将 Factory/installer/ESP3D-FACTORY_8MB/ 复制到 installer/<variant>/
    CM->>FS: _copy_ui_resources_bin()\nbuild_dir/*.bin 至 installer/<variant>/
    CM->>FS: _package_user_resources_kit()\ninstaller/<variant>/ui_resources_kit/
    CM->>FS: _log_firmware_artifacts()\ninstaller/<variant>/installer_history.log
    CM->>FS: generate_flash_map()\ninstaller/<variant>/<variant>.json

    CM-->>B1: return 0
    B1-->>Dev: OK
```

### 工厂自动构建依赖

```mermaid
flowchart TD
    FW[构建固件变体\ne.g. 8mb_wifi_fluidnc] --> Check{工厂产物\n是否存在于\nFactory/installer/ESP3D-FACTORY_8MB/?}
    Check -->|是 - 找到 bootloader_8MB.bin| Copy[复制到 installer/<variant>/]
    Check -->|否或目录为空| AutoBuild[_build_missing_factory\n先构建 factory_8mb]
    AutoBuild --> Check2{构建成功？}
    Check2 -->|是| Copy
    Check2 -->|否| Fail[失败：工厂产物不可用]
    Copy --> Continue[继续固件流水线]
```

### 资源变体字符串映射

```mermaid
flowchart LR
    CMake["cmake 标志\nMEMORY_8_MB=ON\nWIFI_SERVICE=ON\nTARGET_FW_FLUIDNC=ON"] --> RVS["resource_variant_string()\n'8mb_wifi_fluidnc'"]
    RVS --> GR["generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_480_320"]
    GR --> BIN["ui_resources_8mb_wifi_fluidnc.bin"]

    CMake2["cmake 标志\nMEMORY_8_MB=ON\nWIFI_SERVICE=OFF\nTARGET_FW_GRBL=ON"] --> RVS2["resource_variant_string()\n'8mb_serial_grbl'"]
    RVS2 --> GR2["generate_resources.py\n--variant 8mb_serial_grbl"]
    GR2 --> BIN2["ui_resources_8mb_serial_grbl.bin"]

    CMake3["出厂变体\n无 WIFI/BT/FW 标志"] --> RVS3["resource_variant_string()\nNone"]
    RVS3 --> Skip["generate_resources() 已跳过\n出厂版本没有 UI 分区"]
```

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 在任何 configure 之前读取 `<build_dir>/build_config_name.txt`，并在其不存在时回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件可适配带日志或不带日志的变体（构建尾部信息，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 安装程序输出布局

成功构建 `8mb_wifi_fluidnc` 后，`installer/` 目录包含：

```
installer/
└── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── partitions_8MB.bin                     ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── ota_data_initial_8MB.bin               ← from Factory/installer/ESP3D-FACTORY_8MB/
    ├── firmware.bin                           ← main application image
    ├── ui_resources_8mb_wifi_fluidnc.bin      ← UI partition
    ├── ESP32S3_BZM_TFT35_GT911_8MB_wifi_fluidnc.json  ← flash map
    ├── installer_history.log                  ← timestamped audit log
    └── ui_resources_kit/                      ← standalone customization bundle
        ├── build_ui_resources_from_manifest.py
        ├── ui_resources_manifest_*.json
        └── resources/                         ← default PNG/font sources
```

工厂应用单独构建，并存储于：

```
boards/esp32s3_bzm_tft35_gt911/Factory/installer/
└── ESP3D-FACTORY_8MB/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── ota_data_initial_8MB.bin
    └── factory.bin
```

---

## 变体功能矩阵

| 变体 | 闪存 | CNC 传输 | 固件 | WiFi | mDNS | LUA | 更新 |
|---|---|---|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | Socket 客户端（TCP） | FluidNC | ✓ | ✓ | ✓ | ✓ |
| `8mb_serial_fluidnc` | 8 MB | UART 串口 | FluidNC | ✗ | ✗ | ✗ | ✓ |
| `8mb_serial_grbl` | 8 MB | UART 串口 | GRBL | ✗ | ✗ | ✗ | ✓ |
| `8mb_wifi_grblhal` | 8 MB | Socket 客户端（TCP） | grblHAL | ✓ | ✓ | ✗ | ✓ |
| `factory_8mb` | 8 MB | — | — | ✗ | ✗ | ✗ | ✗ |

所有固件变体都包含：`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 和 `SERIAL_SERVICE`（即使是 WiFi 变体也保留串口，用于调试/回退）。

> ⚠️ 在此开发板上，WiFi 与蓝牙互斥（无 PSRAM）。BZM TFT35 GT911 未定义任何 BT 变体——只有 WiFi 或串口版本。相关底层限制请参见 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) 和 `cmake/sanity_check.cmake`。

---

## 开发者指南

### 前提条件

- 已安装 ESP-IDF v5.4.3 并在环境中设置了 `IDF_PATH`（或者默认的 Windows 路径 `C:\Users\luc\esp\v5.4.3\esp-idf` 必须有效）。
- Python 3.x，仅使用标准库（这些脚本不依赖第三方库）。
- `boards/esp32s3_bzm_tft35_gt911/` 中存在针对该开发板的 sdkconfig 和 CMakeLists.txt。

### 构建单个变体

```bash
cd boards/esp32s3_bzm_tft35_gt911/build_scripts

# Standard build
python build_one.py 8mb_wifi_fluidnc

# Clean then build
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# Build factory app first (required before any firmware variant)
python build_one.py factory_8mb
```

### 通过 build_mgr 构建

共享的 `tools/build_scripts/build_mgr.py` 可以驱动所有开发板变体。它会针对每个变体调用 `build_one.py`，并转发 `--jobs=N` 以实现并行 cmake：

```bash
python tools/build_scripts/build_mgr.py --board esp32s3_bzm_tft35_gt911 --jobs=8
```

完整的 `build_mgr.py` 文档请参见 [tools_build_scripts.md](tools_build_scripts.md)。

### 添加新变体

1. 打开 `boards/esp32s3_bzm_tft35_gt911/build_scripts/variants.py`。
2. 使用 `make_variant_args()` 向 `VARIANTS` 添加一个新条目：

```python
VARIANTS["8mb_bt_serial_fluidnc"] = {
    "name": "8mb_bt_serial_fluidnc",
    "cmake": make_variant_args(
        "ESP32S3_BZM_TFT35_GT911=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_FLUIDNC=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_bzm_tft35_gt911_8mb_bt_serial_fluidnc"),
}
```

3. 通过检查 `resource_variant_string()` 验证该变体解析为可识别的资源字符串——传输方式必须是 `wifi`、`bt`、`bt_serial`、`bt_ble` 或 `serial` 之一。
4. 确认约束条件：此开发板上 BT 和 WiFi 不能同时使用（无 PSRAM）。参见 `cmake/sanity_check.cmake`。

### 并行任务数

将 `--jobs=N` 作为命令行参数传入；`common.py` 会拦截它并设置 `CMAKE_BUILD_PARALLEL_LEVEL`：

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### 开发版与生产版构建

默认情况下，会将 `PROD_BUILD=ON` 传递给 cmake（去除调试符号等）。传入 `--dev` 可禁用：

```bash
python build_one.py 8mb_serial_grbl --dev
```

### 特定开发板的界面覆盖

将自定义图标 PNG、字体或主题颜色文件放入 `boards/esp32s3_bzm_tft35_gt911/resources/`。构建脚本会自动检测该目录，并向 `generate_resources.py` 传递 `--board-resources`，仅针对该开发板覆盖共享的默认值。

完整工作流程参见 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)（ui_resources）和 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

## 与同级开发板的关系

BSP 层中的所有开发板都采用相同的三文件构建脚本模式。`esp32s3_bzm_tft35_gt911` 的脚本与同级开发板在结构上完全相同——各开发板的差异在于：

| 方面 | esp32s3_bzm_tft35_gt911 | 示例：esp32s3_8048s070c |
|---|---|---|
| `RESOLUTION` 常量 | `res_480_320` | `res_800_480` |
| 开发板 cmake 标志 | `ESP32S3_BZM_TFT35_GT911=ON` | `ESP32S3_8048S070C=ON` |
| 显示驱动 | ST7796 SPI | ST7262 RGB 并口 |
| 触摸控制器 | GT911（I2C 电容式） | GT911（I2C 电容式） |
| 已定义的变体 | 4 个固件 + 1 个出厂 | 不同的变体集合 |

关于同级开发板的文档，请参见它们各自的 `*_build_scripts.md` 文件（例如 [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md)）。
