---
title: "ESP32S3-8048S050C 构建脚本"
---

# ESP32S3-8048S050C 构建脚本

## 简介

`esp32s3_8048s050c_build_scripts` 模块为 **ESP32S3-8048S050C** 开发板提供基于 Python 的构建自动化流程 —— 这是一块 5 英寸 800×480 电容触摸显示屏，由 RGB 并口接口驱动（ST7262 控制器）。它是手持控制器系列中屏幕最大的开发板之一，并采用与 `boards/` 中每块开发板相同的三脚本模式：

| 文件 | 用途 |
|---|---|
| `variants.py` | 将所有可构建配置声明为具名字典 |
| `common.py` | 实现每个变体都要经过的完整构建流水线 |
| `build_one.py` | CLI 入口：选择单个变体并分派给 `common.py` |

该模块在**仓库根目录**下运行（用于生产固件），并在 `boards/esp32s3_8048s050c/Factory/` 下运行（用于出厂恢复镜像）。它生成自包含的安装目录，供刷写工具链使用。

---

## 模块架构

```mermaid
graph TD
    CLI["build_one.py\n(CLI entry point)"]
    VAR["variants.py\nVARIANTS / FACTORY_VARIANTS\nmake_variant_args()"]
    COM["common.py\nbuild_variant()\ncheck_variant()"]

    CLI -->|"导入"| VAR
    CLI -->|"导入"| COM
    COM -->|"读取配置字典"| VAR

    subgraph "common.py 内部实现"
        BV["build_variant()"]
        CV["check_variant()"]
        GR["generate_resources()"]
        RCB["run_cmake_build()"]
        CFA["copy_factory_artifacts()"]
        CUI["_copy_ui_resources_bin()"]
        PUK["_package_user_resources_kit()"]
        LFA["_log_firmware_artifacts()"]
        GFM["generate_flash_map()"]
        SSR["_show_size_report()"]
    end

    BV --> GR
    BV --> RCB
    BV --> SSR
    BV --> CFA
    BV --> CUI
    BV --> PUK
    BV --> LFA
    BV --> GFM
    CV --> RCB
```

---

## 目录结构

```
boards/esp32s3_8048s050c/
├── build_scripts/              ← this module
│   ├── build_one.py
│   ├── common.py
│   └── variants.py
│
├── Factory/                    ← see esp32s3_8048s050c_factory.md
│   ├── build/                  (factory build artefacts, git-ignored)
│   └── installer/
│       └── ESP3D-FACTORY_16MB/ (bootloader, partition table, factory .bin)
│
├── components/bsp/             ← see esp32s3_8048s050c_bsp.md
├── partitions_16mb.csv         (partition table referenced during resource gen)
└── resources/                  (optional board-specific UI overrides)

build/                          ← repo-root build tree (git-ignored)
└── esp32s3_8048s050c_<variant>/

installer/                      ← release artefacts (git-ignored)
└── ESP32S3_8048S050C_16MB_<radio>_<fw>/
    ├── bootloader_16MB.bin     (from factory)
    ├── partitions_16MB.bin     (from factory)
    ├── factory_16MB.bin        (from factory)
    ├── <firmware>.bin          (from main build)
    ├── ui_resources_<v>.bin    (from generate_resources)
    ├── ui_resources_kit/       (standalone user-customisation kit)
    ├── flash_map.json          (from flash_mgr)
    └── installer_history.log
```

---

## 组件参考

### `variants.py` — 构建变体定义

#### `make_variant_args(*on_flags) → list[str]`

这是用于生成 CMake 参数列表的工厂函数。它首先将**所有**已知的 CMake 选项设为 `OFF`（通过 `DEFAULT_OFF_CMAKE_ARGS`，由 `ROOT_CMAKE_OPTIONS` 构建而成），然后仅选择性地重新启用作为参数传入的标志。

```python
DEFAULT_OFF_CMAKE_ARGS = []
for option in ROOT_CMAKE_OPTIONS:
    DEFAULT_OFF_CMAKE_ARGS.extend(["-D", f"{option}=OFF"])

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])
    return args
```

这种“白名单”方式可以确保，来自其他开发板或其他配置的上一次构建所遗留的过期缓存值，绝不会渗入当前的构建中。

#### `ROOT_CMAKE_OPTIONS`

这是 `make_variant_args` 会重置的、互斥与可叠加的 CMake 布尔选项的完整列表。它们直接对应项目顶层 `CMakeLists.txt` 中的 `OPTION()` 声明。

| 类别 | 选项 |
|---|---|
| **开发板选择** | `ESP32S3_8048S050C`、`ESP32S3_8048S043C`、`ESP32S3_8048S070C`、`ESP32S3_4827S043C`、`ESP32S3_8048_TOUCH_LCD_7`、`ESP32_PIBOT_CNC_PENDANT_V1`、…（全部开发板） |
| **闪存** | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| **PSRAM** | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| **固件目标** | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_MARLIN`、`TARGET_FW_REPETIER`、`TARGET_FW_SMOOTHIEWARE`、`TARGET_FW_NONE` |
| **传输** | `SERIAL_SERVICE`、`UART_EXT_SERVICE`、`USB_SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE`、`SOCKET_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE` |
| **服务** | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE`、`SD_CARD_SERVICE`、`BUZZER_SERVICE`、`LUA_INTERPRETER_SERVICE`、`MDNS_SERVICE`、`SSDP_SERVICE`、`TIME_SERVICE`、`UPDATE_SERVICE`、`NOTIFICATIONS_SERVICE`、`CAMERA_SERVICE` |
| **Web / 认证** | `WEB_SERVICES`、`HTTPS_SERVICE`、`WEBUI_SERVER`、`WEBDAV_SERVICES`、`WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE`、`ESP3D_AUTHENTICATION`、`DISABLE_SERIAL_AUTHENTICATION` |

#### `VARIANTS` — 生产固件

| 键 | 开发板 | 内存 | 无线 | CNC 固件 | 备注 |
|---|---|---|---|---|---|
| `16mb_wifi_fluidnc` | ESP32S3_8048S050C | 16 MB | WiFi | FluidNC | Socket 客户端、mDNS、Lua |
| `16mb_serial_fluidnc` | ESP32S3_8048S050C | 16 MB | 串口 | FluidNC | 最小化，无网络 |
| `16mb_serial_grbl` | ESP32S3_8048S050C | 16 MB | 串口 | GRBL | 最小化，无网络 |
| `16mb_wifi_grblhal` | ESP32S3_8048S050C | 16 MB | WiFi | grblHAL | Socket 客户端、mDNS、Lua |

所有生产变体共用：
- `cwd` = `REPO_ROOT`（主固件的 CMakeLists.txt）
- `build_dir` = `<repo_root>/build/esp32s3_8048s050c_<variant_key>/`

#### `FACTORY_VARIANTS` — 恢复固件

| 键 | 内存 | `cwd` | 构建目录 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_8048s050c/Factory/` | `Factory/build/factory_16mb/` |

出厂变体的 CMake 标志非常精简——只设置了内存大小，没有开发板选择标志或服务标志。出厂应用自身的 `CMakeLists.txt` 会处理其余所有内容。参见 [esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md)。

---

### `common.py` — 构建流水线

#### 开发板常量

```python
SCRIPT_DIR  = <build_scripts/ dir>
BOARD_ROOT  = boards/esp32s3_8048s050c/
REPO_ROOT   = <repository root>
IDF_PATH    = os.environ.get("IDF_PATH", r"C:\Users\luc\esp\v5.4.3\esp-idf")
RESOLUTION  = "res_800_480"          # must match board_config.cmake
EXPECTED_IDF_TARGET = "esp32s3"
```

`RESOLUTION` 固定为 `"res_800_480"`（800 × 480 像素），并会传给 `generate_resources.py`，以便为该屏幕选择正确的图标和字体尺寸。如果 `board_config.cmake` 修改了 `RESOLUTION_SCREEN`，就必须同步更新此常量。

#### `build_variant(config) → int`

主要的构建入口。成功时返回 `0`，失败时返回非零值。

```mermaid
flowchart TD
    A([调用了 build_variant]) --> B{--clean 标志？}
    B -->|是| C[clean_build_dir\nbuild_dir + installer_dir]
    C --> Z([返回 0])
    B -->|否| D[prepare_build_dir\n标记 .idf_target 标记文件]
    D --> E[generate_resources\nui_resources .bin + 偏移量头文件]
    E --> F{资源是否正常？}
    F -->|否| FAIL1([返回非零值])
    F -->|是| G[run_cmake_build\nidf.py build]
    G --> H{构建成功？}
    H -->|否| FAIL2([返回非零值])
    H -->|是| I[_show_size_report]
    I --> J{cwd == REPO_ROOT？}
    J -->|无 factory 步骤| OK([返回 0])
    J -->|是| K[copy_factory_artifacts\nbootloader + partitions + factory.bin]
    K --> L{产物正常？}
    L -->|否| FAIL3([return 1])
    L -->|是| M[在安装程序中验证引导程序]
    M --> N[_copy_ui_resources_bin]
    N --> O[_package_user_resources_kit]
    O --> P[_log_firmware_artifacts]
    P --> Q[generate_flash_map]
    Q --> OK2([return 0])
```

#### `check_variant(config) → int`

运行 `idf.py reconfigure` 而不进行编译。用于快速校验 CMake 配置（标志冲突、缺失的依赖）。`build_one.py` 中的 `--check` 标志会分派到这里。

#### `build_config_name(cmake_args) → str`

从 CMake 标志推导出安装器子目录名称。格式：

```
ESP32S3_8048S050C_<MEMORY><_radio>_<firmware>
```

示例：
- `ESP32S3_8048S050C_16MB_wifi_fluidnc`
- `ESP32S3_8048S050C_16MB_serial_grbl`

#### `resource_variant_string(cmake_args) → str | None`

为 `generate_resources.py` 推导出 `--variant` 字符串。格式：

```
<mem>mb_<transport>_<fw>
```

示例：`16mb_wifi_fluidnc`、`16mb_serial_grbl`。对于无法识别的组合返回 `None`，此时会静默跳过资源生成和套件打包。

#### `generate_resources(cmake_args, build_dir) → int`

调用 `tools/build_scripts/generate_resources.py`（见 [tools_build_scripts.md](tools_build_scripts.md)）生成：
- `ui_resources_<variant>.bin` — 分区镜像
- `esp3d_ui_offsets.h` — 由固件包含的符号偏移头文件

如果存在 `boards/esp32s3_8048s050c/resources/` 目录，它会作为 `--board-resources` 传入，以便在共享默认值之前注入特定于开发板的图标/字体覆盖。参见 [ui_resources 开发指南](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

#### `copy_factory_artifacts(cmake_args) → int`

将三个工厂产物从 `Factory/installer/ESP3D-FACTORY_16MB/` 复制到安装程序输出目录：

| 文件 | 说明 |
|---|---|
| `bootloader_16MB.bin` | 自定义 bootloader（可能包含工厂钩子） |
| `partitions_16MB.bin` | 分区表二进制文件 |
| `factory_16MB.bin` | 工厂测试 + OTA 恢复应用程序 |

如果工厂产物缺失或不完整（此前构建失败留下的空目录），则会调用 `_build_missing_factory()`，在继续之前自动触发一次工厂构建。

`_factory_artifacts_complete()` 用于防范一种边界情况：cmake 在配置阶段的 `file(MAKE_DIRECTORY)` 创建了一个空目录，否则该目录看起来是存在的，却会生成损坏的刷写镜像。

#### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

向构建目录写入一个包含 `"esp32s3"` 的 `.idf_target` 标记文件。后续调用时会读回该标记并进行比较；如果目标发生了变化（例如同一个 `build/` 路径被复用于 ESP32-C3 构建），则会在继续之前自动清空该目录。

#### `_package_user_resources_kit(cmake_args, build_dir, installer_dir) → int`

调用 `tools/build_scripts/package_user_resources_kit.py`（见 [tools_build_scripts.md](tools_build_scripts.md)），在安装程序目录内组装一个自包含的 `ui_resources_kit/` 文件夹。最终用户可以使用该套件自定义图标和字体，而无需克隆仓库。

#### `_get_jobs_env_value() → str | None`

解析由 `build_mgr.py` 转发的可选 `--jobs=N` 参数。由于 `idf.py` 没有 `-j` 命令行标志，该值通过 `CMAKE_BUILD_PARALLEL_LEVEL` 环境变量注入，无论使用哪种 CMake 生成器，底层的 `cmake --build` 步骤都会遵循该变量。

---

### `build_one.py` — 命令行入口

#### `main()`

```
Usage:  python build_one.py <variant_name> [--clean] [--check]

Options:
  --clean   Wipe build_dir and installer_dir, then exit (no build)
  --check   Run CMake reconfigure only (no compile)

Available variants (FACTORY_VARIANTS + VARIANTS):
  factory_16mb
  16mb_wifi_fluidnc
  16mb_serial_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

`build_one.py` 将 `FACTORY_VARIANTS` 和 `VARIANTS` 合并为单个查找字典，使两个类别都能通过同一条命令访问。

---

## 构建流水线 — 数据流

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant BO as build_one.py
    participant CM as common.py
    participant GR as generate_resources.py
    participant IDF as idf.py (ESP-IDF)
    participant FS as 文件系统

    Dev->>BO: python build_one.py 16mb_wifi_fluidnc
    BO->>CM: build_variant(config)
    CM->>FS: prepare_build_dir() - 写入 .idf_target 标记
    CM->>GR: generate_resources(cmake_args, build_dir)
    GR-->>FS: 写入 ui_resources_16mb_wifi_fluidnc.bin
    GR-->>FS: 写入 esp3d_ui_offsets.h
    CM->>IDF: idf.py -B build_dir [cmake 标志] build
    IDF-->>FS: 写入固件 .bin、.elf、.map
    CM->>IDF: idf.py size（大小报告）
    CM->>FS: 复制 Factory/installer/ESP3D-FACTORY_16MB/ → installer/
    CM->>FS: 复制 ui_resources_*.bin → installer/
    CM->>CM: _package_user_resources_kit()
    CM-->>FS: 写入 installer/ui_resources_kit/
    CM->>CM: _log_firmware_artifacts()
    CM-->>FS: 追加 installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>FS: 写入 installer/flash_map.json
    CM-->>BO: return 0
    BO-->>Dev: exit 0
```

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既适用于带日志的变体，也适用于不带日志的变体（构建尾注，参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 变体（Marlin 前期支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（参见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 变体配置详情

### WiFi 变体（`16mb_wifi_fluidnc`、`16mb_wifi_grblhal`）

```mermaid
graph LR
    subgraph "已启用的标志"
        B[ESP32S3_8048S050C]
        C[MEMORY_16_MB]
        D[TARGET_FW_FLUIDNC\nor GRBLHAL]
        E[SERIAL_SERVICE]
        F[WIFI_SERVICE]
        G[TFT_UI_SERVICE]
        H[TFT_TOUCH_SERVICE]
        I[MDNS_SERVICE]
        J[SOCKET_CLIENT_SERVICE]
        K[UPDATE_SERVICE]
        L[LUA_INTERPRETER_SERVICE]
    end
```

WiFi 变体使用 `SOCKET_CLIENT_SERVICE`（用于连接 CNC 控制器的 TCP socket），而不是 `WEBUI_SERVER`。这就是项目架构中描述的“WiFi CNC”产品模型 —— WiFi 被专门保留给 CNC 传输链路使用。`SSDP_SERVICE` 和 `WEBUI_SERVER` **未**启用（根据 `cmake/sanity_check.cmake`，它们与 `SOCKET_CLIENT_SERVICE` 冲突）。参见 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

### 串口变体（`16mb_serial_fluidnc`、`16mb_serial_grbl`）

占用最小：仅启用 `SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 和 `UPDATE_SERVICE`。不初始化任何网络协议栈，从而为 UI 和 GCode 主机留出最多的可用 DRAM。同样也不包含 Lua 引擎。

---

## 环境要求

| 要求 | 说明 |
|---|---|
| **Python ≥ 3.8** | `subprocess`、f-字符串、`os.path` |
| **ESP-IDF v5.4.3** | 路径取自 `IDF_PATH` 环境变量；回退默认值为 Windows 路径 |
| **`IDF_TARGET`** | 脚本会自动设置为 `esp32s3`；请勿覆盖 |
| **`CMAKE_BUILD_PARALLEL_LEVEL`** | 可选；由 `--jobs=N` 传入 |

---

## 输出安装包目录

在生产变体构建成功之后，安装包目录包含从零开始刷写设备所需的全部内容：

```
installer/ESP32S3_8048S050C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin          ← factory bootloader (custom hooks)
├── partitions_16MB.bin          ← partition table
├── factory_16MB.bin             ← factory recovery / test app
├── ESP32S3_8048S050C_16MB_wifi_fluidnc.bin   ← main firmware
├── ui_resources_16mb_wifi_fluidnc.bin         ← UI assets partition
├── ui_resources_kit/            ← standalone customisation kit
│   ├── README.md
│   ├── build_ui_resources_from_manifest.py
│   ├── ui_resources_manifest_*.json
│   └── sources/                 (PNG images, font files)
├── flash_map.json               ← address map for flash_mgr
└── installer_history.log        ← timestamped build audit trail
```

### `installer_history.log` 格式

```
[2026-08-19 14:23:05] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  factory_16MB.bin

[2026-08-19 14:25:41] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_8048S050C_16MB_wifi_fluidnc.bin
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 与其他开发板构建脚本的关系

所有开发板构建脚本模块都遵循相同的三文件模式。ESP32S3-8048S050C 的脚本与其同类 RGB 面板开发板的脚本最为相似：

| 模块 | 显示屏 | 分辨率 | 主要区别 |
|---|---|---|---|
| [esp32s3_8048s043c_build_scripts.md](esp32s3_8048s043c_build_scripts.md) | 4.3" RGB | 800×480 | 屏幕更小，其他流程完全相同 |
| [esp32s3_8048s070c_build_scripts.md](esp32s3_8048s070c_build_scripts.md) | 7" RGB | 800×480 | 屏幕更大，流程完全相同 |
| [esp32s3_8048_touch_lcd_7_build_scripts.md](esp32s3_8048_touch_lcd_7_build_scripts.md) | 7" RGB | 800×480 | 另一家 7 英寸面板供应商 |
| [pibot_pendant_v1_0_build_scripts.md](pibot_pendant_v1_0_build_scripts.md) | 2.8" SPI | 320×240 | SPI 显示屏，ILI9341，额外的 Factory 工具 |

这些模块都调用 [tools_build_scripts.md](tools_build_scripts.md) 中相同的共享工具（`generate_resources.py`、`package_user_resources_kit.py`）以及相同的 `flash_mgr.py`。

---

## 用法

### 构建单个变体

```bash
# From the board's build_scripts directory
cd boards/esp32s3_8048s050c/build_scripts

# Production variants
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_serial_fluidnc
python build_one.py 16mb_serial_grbl
python build_one.py 16mb_wifi_grblhal

# Factory recovery image
python build_one.py factory_16mb

# Clean artefacts for a variant (does not rebuild)
python build_one.py 16mb_wifi_fluidnc --clean

# Validate CMake configuration only (no compile)
python build_one.py 16mb_wifi_fluidnc --check

# Force full rebuild from scratch
python build_one.py 16mb_wifi_fluidnc --clean && python build_one.py 16mb_wifi_fluidnc
```

### 构建所有变体（通过构建管理器）

`tools/build_scripts/build_mgr.py` 脚本（见 [tools_build_scripts.md](tools_build_scripts.md)）负责编排多开发板、多变体的构建，并为每个条目调用 `build_one.py`。它会把 `--jobs=N` 转发下去以实现并行编译。

### 覆盖 IDF 路径

```bash
# Linux / macOS
export IDF_PATH=/home/user/esp/v5.4.3/esp-idf
python build_one.py 16mb_wifi_fluidnc

# Windows (PowerShell)
$env:IDF_PATH = "C:\Users\user\esp\v5.4.3\esp-idf"
python build_one.py 16mb_wifi_fluidnc
```

---

## 添加新变体

1. 打开 `variants.py`。
2. 用所需的标志调用 `make_variant_args(...)`，并在 `VARIANTS` 中添加一个条目：

```python
"16mb_bt_ble_grblhal": {
    "name": "16mb_bt_ble_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_8048S050C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "BT_SERVICE=ON",
        "BT_BLE_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_8048s050c_16mb_bt_ble_grblhal"),
},
```

3. 确认新变体键能被 `common.py` 中的 `resource_variant_string()` 识别——如有需要，在其中添加传输层映射。
4. 在启用服务组合之前，先用 `cmake/sanity_check.cmake` 检查构建约束的兼容性（例如 BT 与 WiFi 不能共存；`SOCKET_CLIENT_SERVICE` 会排除 `WEBUI_SERVER`）。参见 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 相关文档

- **BSP 层**：[esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) —— `board_init()`、LVGL 刷新、触摸驱动、vsync、SD 访问保护
- **出厂应用**：[esp32s3_8048s050c_factory.md](esp32s3_8048s050c_factory.md) —— 引导程序钩子、OTA 恢复、SD 更新菜单
- **共享工具**：[tools_build_scripts.md](tools_build_scripts.md) —— `generate_resources.py`、`build_mgr.py`、`package_user_resources_kit.py`
- **UI 资源**：[ui_resources_development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) —— 分区格式、开发板专用覆盖、SD 卡更新
- **功能矩阵**：[feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) —— WiFi/CNC 使用模型、服务互斥
- **内存约束**：[esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) —— 各传输配置的堆内存预算
- **显示架构**：[display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) —— RGB 并行屏、ST7262 特性
