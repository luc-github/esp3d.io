---
title: "esp32s3_8048_touch_lcd_7_build_scripts"
---

# esp32s3_8048_touch_lcd_7_build_scripts

**ESP32-S3 8048 Touch LCD 7** 开发板的构建自动化脚本。本模块是为该开发板生成可刷写固件产物的唯一入口：它配置 CMake 功能开关、生成 UI 资源分区、调用 ESP-IDF、复制出厂 bootloader 产物，并组装最终的 installer 目录——全部通过一条 Python 命令完成。

---

## 模块概述

```
boards/esp32s3_8048_touch_lcd_7/build_scripts/
├── variants.py     # Variant definitions: cmake flags, build/output paths
├── common.py       # Build orchestration, helper functions
└── build_one.py    # CLI entry point — build or check a single variant by name
```

本模块是仓库中众多采用相同模式的开发板构建脚本模块之一。它的同级模块（`esp32s3_8048s043c_build_scripts`、`esp32s3_8048s050c_build_scripts` 等）遵循完全相同的三文件布局。顶层的 [`tools_build_scripts`](Build_and_Development_Tools.md) 模块（`tools/build_scripts/build_mgr.py`）在构建整个固件矩阵时统一编排所有开发板。

---

## 架构

### 组件图

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7_build_scripts
        V[variants.py\nmake_variant_args\nVARIANTS / FACTORY_VARIANTS]
        C[common.py\nbuild_variant\ncheck_variant\n+ 辅助函数]
        BO[build_one.py\nmain]
    end

    BO -->|导入| V
    BO -->|导入| C
    C  -->|导入| V

    subgraph External_Tools
        BMgr[tools/build_scripts/build_mgr.py]
        GR[tools/build_scripts/generate_resources.py]
        PK[tools/build_scripts/package_user_resources_kit.py]
        FM[tools/flash_scripts/flash_mgr.py]
        IDF[idf.py - ESP-IDF v5.x]
    end

    BMgr -->|subprocess: build_one.py| BO
    C    -->|subprocess| GR
    C    -->|subprocess| PK
    C    -->|subprocess| FM
    C    -->|subprocess| IDF

    subgraph Inputs
        BCMAKE[board_config.cmake\npartitions_8mb.csv]
        FINSTALLER[Factory/installer/\nESP3D-FACTORY_8MB/]
        BRESOURCES[boards/esp32s3_8048_touch_lcd_7/\nresources/ - 可选]
    end

    V -->|路径| BCMAKE
    C -->|读取| FINSTALLER
    C -->|读取| BRESOURCES

    subgraph Outputs
        BUILDDIR[build/esp32s3_8048_touch_lcd_7_variant/\nfirmware.bin + .elf]
        INSTALLER[installer/CONFIG_NAME/\n  bootloader_8MB.bin\n  partitions_8MB.bin\n  firmware.bin\n  ui_resources_8MB_x.bin\n  flash_map.json\n  installer_history.log\n  ui_resources_kit/]
    end

    C --> BUILDDIR
    C --> INSTALLER
```

### 构建流程（`build_variant`）

```mermaid
flowchart TD
    START([build_variant 被调用]) --> CLEAN{--clean 标志？}
    CLEAN -->|是| WIPE[rm build_dir\nrm installer_dir]
    WIPE --> EXIT0([return 0])

    CLEAN -->|否| PREP[prepare_build_dir\ncreate + write .idf_target marker]
    PREP --> GENRES[generate_resources\nui_resources_8MB_x.bin\nesp3d_ui_offsets.h\nesp3d_theme_palettes.h]
    GENRES -->|失败| FAILRES([FAILED])
    GENRES -->|成功| BUILD[run_cmake_build\nidf.py -B build_dir build]
    BUILD -->|失败| FAILBUILD([失败])
    BUILD -->|成功| SIZE[_show_size_report\nidf.py size]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？\n固件变体？}
    FACTCHECK -->|否 - 出厂构建| DONE([正常])

    FACTCHECK -->|是 - 固件构建| COPYF[copy_factory_artifacts\nbootloader + 分区\n来自 Factory/installer/]
    COPYF -->|缺失 - 自动重新构建| AUTOBUILD[_build_missing_factory\n先构建 factory_8mb]
    AUTOBUILD --> COPYF
    COPYF -->|失败| FAILFACT([失败])
    COPYF -->|成功| COPYUI[_copy_ui_resources_bin\nui_resources_8MB_x.bin to installer/]
    COPYUI --> KITPKG[_package_user_resources_kit\nassemble standalone SD-update kit]
    KITPKG --> LOG[_log_firmware_artifacts\ninstaller_history.log]
    LOG --> FMAP[generate_flash_map\nflash_map.json via flash_mgr.py]
    FMAP --> DONE2([OK])
```

---

## 文件

### `variants.py` — 变体定义

声明该开发板所有可构建的配置。导出两个字典：

- **`VARIANTS`** — 常规固件变体（刷写到主应用程序分区）
- **`FACTORY_VARIANTS`** — 工厂测试固件变体（`Factory/` 下的独立 ESP-IDF 工程）

#### `make_variant_args(*on_flags)`

构建 CMake 参数列表的核心辅助函数。它首先将所有已知的 CMake 选项设为 `OFF`（使用 `ROOT_CMAKE_OPTIONS`），然后仅启用作为参数传入的标志。这种“全部拒绝、白名单”模式确保上一次构建遗留的 CMake 缓存值不会渗入新配置。

```python
# Internally builds DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPT1=OFF", "-D", "OPT2=OFF", ...]
# Then for each on_flag: extends with ["-D", "FLAG=ON"]
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

#### 路径常量

| 常量 | 解析值 |
|---|---|
| `SCRIPT_DIR` | `boards/esp32s3_8048_touch_lcd_7/build_scripts/` |
| `BOARD_ROOT` | `boards/esp32s3_8048_touch_lcd_7/` |
| `REPO_ROOT` | 仓库根目录 |
| `FACTORY_DIR` | `boards/esp32s3_8048_touch_lcd_7/Factory/` |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| `FACTORY_BUILD_BASE` | `<FACTORY_DIR>/build/` |

#### 已定义的变体

##### 固件变体（`VARIANTS`）

| 键 | 闪存 | CNC 传输 | 固件目标 | 附加特性 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi（socket 客户端 TCP） | FluidNC | MDNS、Lua 解释器 |
| `8mb_serial_fluidnc` | 8 MB | UART 串口 | FluidNC | — |
| `8mb_serial_grbl` | 8 MB | UART 串口 | GRBL | — |
| `8mb_wifi_grblhal` | 8 MB | WiFi（socket 客户端 TCP） | grblHAL | MDNS |

所有固件变体均包含：`SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`UPDATE_SERVICE`。

> **WiFi + socket 客户端约束：** 当 `SOCKET_CLIENT_SERVICE=ON` 时，`cmake/sanity_check.cmake` 禁止同时启用 `WEBUI_SERVER`、`SSDP_SERVICE`、`WS_SERVER_SERVICE` 和 `WS_CLIENT_SERVICE`。完整的兼容性矩阵参见 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

##### 工厂变体（`FACTORY_VARIANTS`）

| 键 | 闪存 | 用途 |
|---|---|---|
| `factory_8mb` | 8 MB | 工厂测试 + OTA 恢复固件 |

工厂变体使用 `FACTORY_DIR` 作为工作目录（一个独立的 ESP-IDF 工程）。其输出位于 `Factory/installer/ESP3D-FACTORY_8MB/`，并在 `build_variant` 过程中自动复制到每个常规固件的安装目录。关于工厂应用本身的细节，参见 [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md)。

#### CMake 选项分类（`ROOT_CMAKE_OPTIONS`）

此处列出的所有选项均被强制设为 `OFF`，除非在变体定义中显式启用：

| 分类 | 选项 |
|---|---|
| 开发板选择 | `ESP32S3_8048_TOUCH_LCD_7`、`ESP32_PIBOT_CNC_PENDANT_V1` 以及其余全部 14 个开发板目标 |
| 闪存 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 固件目标 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_REPETIER`、`TARGET_FW_MARLIN`、`TARGET_FW_NONE` |
| 传输方式 | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE` |
| 界面 / 硬件 | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`CAMERA_SERVICE` |
| 网络服务 | `MDNS_SERVICE`、`SSDP_SERVICE`、`WEBUI_SERVER`、`WEB_SERVICES`、`HTTPS_SERVICE`、`WEBDAV_SERVICES`、`WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE`、`SOCKET_CLIENT_SERVICE` |
| 其他 | `ESP3D_AUTHENTICATION`、`DISABLE_SERIAL_AUTHENTICATION`、`LUA_INTERPRETER_SERVICE`、`TIME_SERVICE`、`NOTIFICATIONS_SERVICE`、`UPDATE_SERVICE`、`USE_FAT_INSTEAD_OF_LITTLEFS` |

---

### `common.py` — 构建编排

包含所有可复用的构建逻辑。两个主要的公开函数是 `build_variant` 和 `check_variant`，其余均为内部辅助函数。

#### `build_variant(config)`

针对单个变体配置字典的完整构建流水线。

**配置字典结构：**

| 键 | 类型 | 说明 |
|---|---|---|
| `name` | `str` | 用于日志输出的可读变体名称 |
| `cmake` | `list[str]` | 由 `make_variant_args()` 生成的 CMake 参数 |
| `cwd` | `str` | `idf.py` 的工作目录：固件为 `REPO_ROOT`，工厂为 `FACTORY_DIR` |
| `build_dir` | `str` | 编译产物的专用输出目录 |

**按顺序执行的步骤：**

1. **`--clean` 模式** — 清除 `build_dir`、任何残留的上层 cmake 产物（`CMakeCache.txt`）以及 `installer_dir`，随后立即以退出码 0 返回。

2. **`prepare_build_dir`** — 创建 `build_dir` 并写入 `.idf_target` 标记文件（`esp32s3`）。如果该目录此前保存的是其他 IDF 目标的构建，则先清空整个目录，以防止跨目标污染。

3. **`generate_resources`** — 调用 `tools/build_scripts/generate_resources.py`，生成 `ui_resources_*.bin` 分区二进制文件、`esp3d_ui_offsets.h`、`esp3d_theme_palettes.h` 和 `esp3d_lang_packs.h`。变体字符串（例如 `8mb_wifi_fluidnc`）和分区 CSV（`partitions_8mb.csv`）会根据 cmake 标志自动推导。当 `boards/esp32s3_8048_touch_lcd_7/resources/` 目录存在时，会传入该目录下的开发板专属 UI 覆盖资源。

4. **`run_cmake_build`** — 以 `IDF_TARGET=esp32s3` 运行 `idf.py -B <build_dir> <cmake_args> [-D PROD_BUILD=ON] build`。在生产模式（不带 `--dev` 标志）下，所有开发工具都会通过 `PROD_BUILD=ON` 禁用。可选地根据 `build_mgr.py` 转发的 `--jobs=N` 参数设置 `CMAKE_BUILD_PARALLEL_LEVEL`。

5. **`_show_size_report`** — 编译成功后运行 `idf.py size`，输出便于阅读的内存占用明细。

6. **工厂产物**（仅固件变体，即 `cwd == REPO_ROOT` 时）：
   - `copy_factory_artifacts` 将 `bootloader_8MB.bin`、分区表和工厂应用二进制文件从 `Factory/installer/ESP3D-FACTORY_8MB/` 复制到安装目录。
   - `_factory_artifacts_complete` 校验源目录**既**存在**又**包含 `bootloader_*.bin` 文件——空目录（由 `file(MAKE_DIRECTORY)` 在 cmake 配置阶段创建）被视为不完整。
   - 若产物缺失，`_build_missing_factory` 会先自动构建 `factory_8mb` 变体，然后重试复制。

7. **`_copy_ui_resources_bin`** — 将步骤 3 生成的 `ui_resources_*.bin` 从 `build_dir` 复制到安装目录。

8. **`_package_user_resources_kit`** — 调用 `tools/build_scripts/package_user_resources_kit.py`，在 `installer/<config>/ui_resources_kit/` 下组装一个独立套件。该自包含套件使最终用户无需克隆完整仓库，即可通过 SD 卡自定义图片、字体和主题颜色。参见 [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

9. **`_log_firmware_artifacts`** — 向 `installer_history.log` 追加一条带时间戳的记录，并将每个文件标记为 `FACTORY`（来自工厂构建）或 `FIRMWARE`（来自本次构建）。

10. **`generate_flash_map`** — 调用 `tools/flash_scripts/flash_mgr.py --generate`，由 `flash_params.json` 生成 `flash_map.json`，为刷写工具提供安装目录的完整地址映射。

#### `check_variant(config)`

在不编译的情况下校验配置。仅运行 `idf.py reconfigure`（cmake 配置阶段 + `cmake/sanity_check.cmake`）。供 `build_mgr.py --check_*` 命令使用，无需等待编译即可快速校验完整的变体矩阵。

#### 主要内部辅助函数

| 函数 | 用途 |
|---|---|
| `parse_cmake_flags(cmake_args)` | 将 `["-D", "KEY=VAL", ...]` 解析为 `{KEY: VAL}` 字典，便于程序化检查 |
| `build_config_name(cmake_args)` | 根据标志推导安装子目录名，例如 `ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | 推导 `generate_resources.py --variant` 字符串，例如 `8mb_wifi_fluidnc`；对无法识别的组合返回 `None` |
| `installer_dir_for(config)` | 返回 `installer/<subdir>` 的绝对路径（工厂变体与固件变体的计算方式不同） |
| `_factory_artifacts_complete(source_dir)` | 仅当 `source_dir` 存在且包含 `bootloader_*.bin` 文件时返回 `True` |
| `_build_missing_factory(source_dir)` | 按安装路径将 `source_dir` 匹配到某个工厂变体，并对其调用 `build_variant` |
| `prepare_build_dir(build_dir)` | 创建目录并写入 `.idf_target` 标记；目标不匹配时清空目录 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | 以 `IDF_TARGET=esp32s3` 运行 `idf.py build`，可选设置 `CMAKE_BUILD_PARALLEL_LEVEL` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | 以 `IDF_TARGET=esp32s3` 运行 `idf.py reconfigure` |
| `generate_resources(cmake_args, build_dir)` | 构造并运行 `generate_resources.py` 子进程 |
| `_package_user_resources_kit(...)` | 构造并运行 `package_user_resources_kit.py` 子进程 |
| `generate_flash_map(config)` | 构造并运行 `flash_mgr.py --generate` 子进程 |
| `clean_build_dir(build_dir)` | 执行 `shutil.rmtree` 并输出一条日志信息 |
| `_show_size_report(build_dir, cwd)` | 运行 `idf.py size` |
| `_log_firmware_artifacts(...)` | 将带 `FACTORY`/`FIRMWARE` 标记的文件列表追加到 `installer_history.log` |
| `_copy_ui_resources_bin(...)` | 将 `ui_resources_*.bin` 从构建目录复制到安装目录 |
| `_get_jobs_env_value()` | 从 `sys.argv` 解析 `--jobs=N`，用于 `CMAKE_BUILD_PARALLEL_LEVEL` |

**开发板专用常量：**

```python
RESOLUTION = "res_800_480"       # Must match RESOLUTION_SCREEN in board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"  # Used for .idf_target marker and IDF_TARGET env var
```

---

### `build_one.py` — 命令行入口

一个供开发者直接使用的最小化命令行包装器，从 `variants.py` 和 `common.py` 导入。

#### `main()`

```
Usage: python build_one.py <variant_name> [--clean] [--check] [--dev] [--jobs=N]

Arguments:
  variant_name    Key from VARIANTS or FACTORY_VARIANTS in variants.py
  --clean         Wipe build + installer directories, do not rebuild
  --check         Run cmake reconfigure only, no compilation
  --dev           Keep dev tools enabled (no PROD_BUILD=ON)
  --jobs=N        Parallel compile jobs forwarded to cmake/ninja

No positional argument: prints all available variant names and exits.
```

`build_one.py` 将 `FACTORY_VARIANTS` 和 `VARIANTS` 合并到同一个命名空间中，因此无论类型如何，任何变体键都可以通过名称来寻址。

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不带日志后缀）作为 `--build-name` 传递给 `generate_resources.py`，因此资源二进制文件无论是否带日志都能匹配该变体（构建尾部信息，参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 变体（Marlin 基础工作，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 数据流

### 变体配置解析

```mermaid
flowchart LR
    A["cmake 标志列表\nmake_variant_args(\n  ESP32S3_8048_TOUCH_LCD_7=ON\n  MEMORY_8_MB=ON\n  TARGET_FW_FLUIDNC=ON\n  WIFI_SERVICE=ON\n  SOCKET_CLIENT_SERVICE=ON\n  ...)"] --> B[parse_cmake_flags\n字典：键到值]
    B --> C1[build_config_name\n安装程序目录名]
    B --> C2[resource_variant_string\n8mb_wifi_fluidnc]
    B --> C3[copy_factory_artifacts\nESP3D-FACTORY_8MB]
    C1 --> D[installer/\nESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/]
    C2 --> E[generate_resources.py\n--variant 8mb_wifi_fluidnc\n--resolution res_800_480\n--partition-csv partitions_8mb.csv]
    C3 --> F[Factory/installer/\nESP3D-FACTORY_8MB/]
```

### 安装目录内容

固件构建成功后，安装目录中包含：

```
installer/ESP32S3_8048_TOUCH_LCD_7_8MB_wifi_fluidnc/
├── bootloader_8MB.bin                   ← FACTORY: custom bootloader binary
├── partitions_8MB.bin                   ← FACTORY: partition table
├── factory_8MB.bin                      ← FACTORY: factory test/restore firmware
├── firmware.bin                         ← FIRMWARE: main application image
├── ui_resources_8MB_wifi_fluidnc.bin    ← FIRMWARE: UI partition (images + fonts + palettes + lang)
├── flash_map.json                       ← FIRMWARE: flash address map for flash_mgr.py
├── installer_history.log                ← audit log with FACTORY/FIRMWARE tags per file
└── ui_resources_kit/                    ← FIRMWARE: standalone SD-card customization kit
    ├── ui_resources_manifest_8MB_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    ├── defaults/                        ← default PNG, font .c, theme .ini source files
    └── README.md
```

### Factory 产物依赖

```mermaid
sequenceDiagram
    participant BV as build_variant（固件）
    participant CA as copy_factory_artifacts
    participant FA as _factory_artifacts_complete
    participant FB as _build_missing_factory
    participant FAC as build_variant（factory_8mb）
    participant FDIR as Factory/installer/ESP3D-FACTORY_8MB/

    BV->>CA: copy_factory_artifacts(cmake_args)
    CA->>FA: _factory_artifacts_complete(source_dir)？
    alt 存在 bootloader_*.bin
        FA-->>CA: True
        CA->>BV: 将文件复制到 installer/
    else 目录缺失或为空
        FA-->>CA: False
        CA->>FB: _build_missing_factory(source_dir)
        FB->>FAC: build_variant(factory_8mb config)
        FAC->>FDIR: 生成 bootloader_8MB.bin 等文件
        FB-->>CA: 返回代码 0
        CA->>FA: _factory_artifacts_complete(source_dir)?
        FA-->>CA: True
        CA->>BV: 将文件复制到 installer/
    end
```

---

## 用法

### 构建单个变体（直接方式）

```bash
cd boards/esp32s3_8048_touch_lcd_7/build_scripts

# Build the WiFi + FluidNC variant
python build_one.py 8mb_wifi_fluidnc

# Build with parallel compilation jobs
python build_one.py 8mb_serial_grbl --jobs=8

# Build in dev mode (logging and snapshot enabled)
python build_one.py 8mb_wifi_grblhal --dev

# Validate cmake configuration only — fast, no compilation
python build_one.py 8mb_wifi_fluidnc --check

# Wipe build and installer directories
python build_one.py 8mb_wifi_fluidnc --clean

# Build the factory variant
python build_one.py factory_8mb

# List all available variant names
python build_one.py
```

### 通过 `build_mgr.py` 构建（推荐用于 CI / 完整矩阵）

```bash
cd <repo_root>

# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048_touch_lcd_7

# Build a single variant by board/name
python tools/build_scripts/build_mgr.py --build_variant esp32s3_8048_touch_lcd_7/8mb_wifi_fluidnc

# Check all board variants without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048_touch_lcd_7

# Clean all build + installer directories for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048_touch_lcd_7

# List all available boards and variants
python tools/build_scripts/build_mgr.py --list
```

### 前提条件

| 需求 | 详情 |
|---|---|
| Python 3.9+ | 所有脚本都需要 |
| ESP-IDF v5.4.3 | 必须已安装；`IDF_PATH` 环境变量必须指向它 |
| `idf.py` 可访问 | 如果在 `$IDF_PATH/tools/idf.py` 找不到 `idf.py`，`ensure_idf_py()` 会提前退出并给出明确的错误提示 |

---

## 添加或修改变体

要添加新的固件变体：

1. **打开 `variants.py`**，并在 `VARIANTS` 字典中添加一个新条目：

```python
"8mb_serial_grblhal": {
    "name": "8mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048_TOUCH_LCD_7=ON",
        "MEMORY_8_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048_touch_lcd_7_8mb_serial_grblhal"),
},
```

2. **检查合理性规则** — 验证该标志组合不会违反 `cmake/sanity_check.cmake`（例如 `SOCKET_CLIENT_SERVICE` 与 `WEBUI_SERVER` 不能共存）。

3. **在构建前进行校验**，以便快速捕获 cmake 错误：

```bash
python build_one.py 8mb_serial_grblhal --check
```

> **注意：** `build_config_name()` 和 `resource_variant_string()` 会根据 cmake 标志自动推导名称。除非引入全新的内存大小或传输类别，且现有解析逻辑无法处理，否则无需修改 `common.py`。

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| [`esp32s3_8048_touch_lcd_7_bsp`](esp32s3_8048_touch_lcd_7_bsp.md) | 由这些脚本编译的 BSP 组件；提供 `board_init`、`init_lvgl`、`lvgl_flush_cb`、`disp_on_vsync_event` 以及 `bsp_accessFs`/`bsp_releaseFs` |
| [`esp32s3_8048_touch_lcd_7_factory`](esp32s3_8048_touch_lcd_7_factory.md) | 由 `factory_8mb` 变体构建的工厂固件；其 bootloader 与分区产物会自动复制到每个常规固件安装目录中 |
| [`构建、资源与开发工具链`](Build_and_Development_Tools.md) | `build_mgr.py` 在统筹所有开发板时一并处理此开发板；`generate_resources.py` 和 `package_user_resources_kit.py` 在 `build_variant` 期间作为子进程被调用 |
| [`esp32s3_8048s043c`](esp32s3_8048s043c.md) | 同级开发板，脚本结构同为三个文件；采用相同的 RGB 并口屏幕架构和 `bsp_accessFs`/`bsp_releaseFs` 模式 |
| [`esp32s3_8048s050c`](esp32s3_8048s050c.md) | 同级开发板；相同的构建模式，5 英寸屏幕 |
| [`esp32s3_8048s070c`](esp32s3_8048s070c.md) | 同级开发板；相同的构建模式，7 英寸屏幕 |
