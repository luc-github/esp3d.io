---
title: "ESP32-S3 ZX3D50CE02S USRC 4832 — 构建脚本"
---

# ESP32-S3 ZX3D50CE02S USRC 4832 — 构建脚本

## 简介

`esp32s3_zx3d50ce02s_usrc_4832_build_scripts` 模块为 **ESP32-S3 ZX3D50CE02S USRC 4832** 开发板提供基于 Python 的构建自动化层——该开发板使用一块 480×320 显示面板，通过 Intel 8080（i80）并行总线由 ST7796 控制器驱动。这三个脚本位于 `boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts/`，它们封装了 ESP-IDF 的 `idf.py`，用于自动化完整的多步骤固件变体流水线：CMake 配置、UI 资源分区生成、工厂产物注入、安装包打包以及烧录映射表创建。

这三个文件的布局与仓库中其他所有开发板的构建脚本保持一致（例如 `esp32s3_hmi43v3`、`pibot_pendant_v1_0`、`esp32s3_8048s070c`）。共享的全局工具位于 [`tools_build_scripts`](tools_build_scripts.md)。该开发板配套的运行时模块记录在 [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) 和 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 中。

---

## 模块架构

```mermaid
graph TD
    A["build_one.py\n入口 / CLI"]
    B["common.py\n构建流程辅助函数"]
    C["variants.py\n变体目录"]

    A -->|"导入 VARIANTS、\nFACTORY_VARIANTS"| C
    A -->|"调用 build_variant()、\ncheck_variant()"| B
    C -->|"make_variant_args()\n生成 cmake 标志列表"| C
    B -->|"从配置中读取 cmake_args"| C

    B --> D["idf.py\nESP-IDF v5.4.3"]
    B --> E["generate_resources.py\nUI 分区构建器"]
    B --> F["package_user_resources_kit.py\nUI 套件组装器"]
    B --> G["flash_mgr.py\nFlash 映射生成器"]

    style A fill:#4a6da7,color:#fff
    style B fill:#4a6da7,color:#fff
    style C fill:#4a6da7,color:#fff
    style D fill:#5a5a5a,color:#fff
    style E fill:#5a5a5a,color:#fff
    style F fill:#5a5a5a,color:#fff
    style G fill:#5a5a5a,color:#fff
```

### 文件职责

| 文件 | 作用 | 关键符号 |
|---|---|---|
| `build_one.py` | CLI 入口 —— 解析变体名称，并委托给辅助函数 | `main()` |
| `common.py` | 实现完整构建流程的无状态辅助函数 | `build_variant()`、`check_variant()` |
| `variants.py` | 该开发板所有有效固件配置的声明式目录 | `VARIANTS`、`FACTORY_VARIANTS`、`make_variant_args()` |

---

## 组件参考

### `variants.py` —— 变体目录

#### `make_variant_args(*on_flags)`

为单个变体生成确定性、可复现的 CMake `-D` 参数列表。该函数从 `DEFAULT_OFF_CMAKE_ARGS` 出发 —— 即把每一个可识别的 CMake 选项都设为 `OFF`，这些选项来自完整的 `ROOT_CMAKE_OPTIONS` 列表 —— 然后为 `on_flags` 中每个明确请求的条目追加 `-D <flag>`。

这种**先全部设为 OFF、再按需设为 ON**的方式，可以防止共享同一构建目录的多个变体之间残留的缓存值相互影响，并使每个变体的配置完全自描述。

```python
# Conceptual output of make_variant_args for the wifi/FluidNC variant:
# ["-D", "ESP32_PIBOT_CNC_PENDANT_V1=OFF", "-D", "DLC32_MAX_LCD=OFF", ...,
#  "-D", "ESP32S3_ZX3D50CE02S_USRC_4832=ON", "-D", "MEMORY_8_MB=ON",
#  "-D", "TARGET_FW_FLUIDNC=ON", "-D", "WIFI_SERVICE=ON", ...]
```

`ROOT_CMAKE_OPTIONS` 涵盖固件构建系统已知的所有开关：开发板选择、Flash 存储器大小、PSRAM 大小、固件目标、传输服务以及功能标志。任何未显式设置为 ON 的选项都会被强制设为 OFF。

#### `VARIANTS` — 生产固件目录

| 键 | Flash 存储器 | 传输 | 固件 | 值得注意的额外标志 |
|---|---|---|---|---|
| `8mb_wifi_fluidnc` | 8 MB | WiFi（Socket Client） | FluidNC | `MDNS_SERVICE`、`LUA_INTERPRETER_SERVICE` |
| `8mb_serial_fluidnc` | 8 MB | 串口 | FluidNC | _（最小功能集）_ |
| `8mb_serial_grbl` | 8 MB | 串口 | GRBL | _（最小功能集）_ |
| `8mb_wifi_grblhal` | 8 MB | WiFi（Socket Client） | GrblHAL | `MDNS_SERVICE` |

所有生产变体都启用 `SERIAL_SERVICE`、`TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` 和 `UPDATE_SERVICE`。

> **WiFi 变体**使用 `SOCKET_CLIENT_SERVICE=ON`（通过 TCP socket 连接 CNC 控制器），不包含 WebUI 组件栈 —— 这与将 WiFi 作为 CNC 传输层的模型一致。`cmake/sanity_check.cmake` 强制 `SOCKET_CLIENT_SERVICE` 与 WebUI 服务（`SSDP_SERVICE`、`WEBUI_SERVER`、`WS_SERVER_SERVICE`）之间互斥。

#### `FACTORY_VARIANTS` — 工厂固件目录

| 键 | Flash 存储器 | 工作目录 |
|---|---|---|
| `factory_8mb` | 8 MB | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` |

工厂变体使用专用的工作目录（`Factory/`）和构建基目录（`Factory/build/`）。其输出会被收集到 `Factory/installer/ESP3D-FACTORY_8MB/` 下，并在每次生产构建期间由 `copy_factory_artifacts()` 注入到生产安装包目录中。

---

### `build_one.py` — 命令行入口

#### `main()`

提供一个极简的命令行接口，用于触发单个指定名称的变体构建。它将 `FACTORY_VARIANTS` 和 `VARIANTS` 合并为一个查找字典，解析所请求的名称，然后完全委托给 `common.py` 中的 `build_variant()` 或 `check_variant()`。

**用法：**
```bash
python build_one.py <variant_name> [--clean] [--check]

# Examples
python build_one.py 8mb_wifi_fluidnc
python build_one.py 8mb_serial_grbl --clean
python build_one.py 8mb_wifi_grblhal --check

# List all available variants
python build_one.py
```

**支持的模式：**

| 标志 | 行为 |
|---|---|
| _(none)_ | 完整流水线——配置、生成资源、编译、打包 |
| `--clean` | 清空构建目录和安装包目录，然后退出（不重新构建） |
| `--check` | 仅执行 CMake `reconfigure`——在不编译的情况下校验所有标志 |

进程退出码即被委托函数的返回值（0 = 成功）。

---

### `common.py` — 构建流水线辅助函数

#### `check_variant(config)`

运行 `idf.py reconfigure`（仅执行 CMake 配置阶段），以校验某个变体的 CMake 标志是否一致，以及所有 ESP-IDF 健全性检查是否通过——不生成任何二进制文件。成功时返回 0。

#### `build_variant(config)`

编排单个变体的完整构建流水线。成功时返回 0，任何失败时返回非零值。

```mermaid
flowchart TD
    START([已调用 build_variant])
    CLEAN{--clean 标志？}
    CLEAN_OP["clean_build_dir()\n删除 build_dir + installer_dir"]
    PREP["prepare_build_dir()\n写入 .idf_target 标记\n若目标错误则清空目录"]
    GENRES["generate_resources()\n生成 ui_resources_*.bin\n+ esp3d_ui_offsets.h"]
    BUILD["run_cmake_build()\nidf.py build\nIDF_TARGET=esp32s3"]
    SIZE["_show_size_report()\nidf.py size"]
    PROD{"是生产版本吗？\n(cwd == REPO_ROOT)"}
    FACTORY_COPY["copy_factory_artifacts()\nBootloader + 分区表\n来自 Factory/installer/"]
    UI_COPY["_copy_ui_resources_bin()\n将 *.bin 复制到 installer/"]
    KIT["_package_user_resources_kit()\n组装 ui_resources_kit/"]
    LOG["_log_firmware_artifacts()\n追加 installer_history.log"]
    FLASHMAP["generate_flash_map()\nflash_mgr.py --generate"]
    END([返回 0])
    FAIL([返回非零值])

    START --> CLEAN
    CLEAN -->|是| CLEAN_OP --> END
    CLEAN -->|否| PREP --> GENRES
    GENRES -->|失败| FAIL
    GENRES -->|成功| BUILD
    BUILD -->|失败| FAIL
    BUILD -->|成功| SIZE --> PROD
    PROD -->|工厂变体| END
    PROD -->|生产变体| FACTORY_COPY
    FACTORY_COPY -->|失败| FAIL
    FACTORY_COPY -->|好的| UI_COPY --> KIT --> LOG --> FLASHMAP --> END

    style FAIL fill:#b03030,color:#fff
    style END fill:#27863a,color:#fff
```

---

#### 流水线步骤详情

##### `prepare_build_dir(build_dir)` / `_ensure_clean_build_dir(build_dir)`

在构建目录中写入一个 `.idf_target` 标记文件（`esp32s3`）。每次调用时，它都会将缓存的目标与 `EXPECTED_IDF_TARGET = "esp32s3"` 进行比对；如果该目录此前被用于其他目标，则会在刷新标记文件之前自动清空该目录。这可以防止在 monorepo 中同一个 `build/` 路径被多个开发板目标共用时，出现难以察觉的 CMake 缓存损坏问题。

##### `generate_resources(cmake_args, build_dir)`

调用 `tools/build_scripts/generate_resources.py`，并传入：
- `--variant` 设置为资源变体字符串（例如 `8mb_wifi_fluidnc`），由 `resource_variant_string()` 推导得出
- `--resolution res_480_320` —— 固定的开发板常量，与开发板 CMake 配置中的 `RESOLUTION_SCREEN` 一致
- `--partition-csv partitions_8mb.csv`
- `--out <build_dir>`
- `--board-resources boards/esp32s3_zx3d50ce02s_usrc_4832/resources/`（仅当该目录存在时才添加）

此步骤在固件编译**之前**运行，以便 C++ 编译器能够找到 `esp3d_ui_offsets.h`。关于底层显示硬件，请参阅 [display_i80_drivers](display_i80_drivers.md)；关于 SD 卡资源更新流程，请参阅 [factory_update_actions_sd_flash](factory_update_actions_sd_flash.md)。

##### `run_cmake_build(cmake_args, cwd, build_dir)`

调用：
```
python idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build
```
在环境中注入了 `IDF_TARGET=esp32s3`。除非在命令行上传入 `--dev`，否则都会添加 `PROD_BUILD=ON`。当 `build_mgr.py` 转发 `--jobs=N` 时，并行度通过 `CMAKE_BUILD_PARALLEL_LEVEL` 控制（idf.py 没有原生的 `-j` 参数）。

##### `copy_factory_artifacts(cmake_args)`

对于 8 MB 的生产版本，将工厂构建的二进制文件（bootloader、分区表、factory app）从 `Factory/installer/ESP3D-FACTORY_8MB/` 复制到该版本的 installer 目录。

**完整性检查**：空的 installer 目录（CMake 的 `file(MAKE_DIRECTORY)` 在配置阶段可能会创建这样的目录）与缺失目录同等对待——只有包含至少一个 `bootloader_*.bin` 的目录才被视为完整。如果这些产物缺失或不完整，`_build_missing_factory()` 会在继续之前触发工厂版本的进程内自动重建。

> `size_report.txt` 被明确排除在复制之外：工厂 app 的大小报告不得覆盖生产版本自己的报告，后者由 `build_mgr.py` 单独写入。

##### `_copy_ui_resources_bin(build_dir, installer_dir)`

将 `generate_resources()` 生成的每个 `ui_resources_*.bin` 从构建目录复制到 installer 目录，使其与固件一同提供以便刷写。

##### `_package_user_resources_kit(cmake_args, build_dir, installer_dir)`

调用 `tools/build_scripts/package_user_resources_kit.py`，在 installer 内组装一个独立的 `ui_resources_kit/` 目录。这个自包含的工具包让最终用户无需完整仓库即可自定义图标、字体和主题颜色。

##### `generate_flash_map(config)`

针对 installer 目录调用 `tools/flash_scripts/flash_mgr.py --generate`，并可选地从板级根目录提供 `flash_params.json`。生成的 flash 布局 JSON 由刷写工具链使用。

---

#### 辅助函数

| 函数 | 用途 |
|---|---|
| `build_config_name(cmake_args)` | 从 CMake 标志推导 installer 子目录名（例如 `ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc`） |
| `resource_variant_string(cmake_args)` | 推导 `generate_resources.py` 使用的 `--variant` 字符串（例如 `8mb_wifi_fluidnc`） |
| `installer_dir_for(config)` | 返回某个 config 字典对应的 installer 输出绝对路径 |
| `parse_cmake_flags(cmake_args)` | 将 cmake 参数列表中的 `-D KEY=VAL` 键值对解析为 `{KEY: VAL}` 字典 |
| `clean_build_dir(build_dir)` | 递归删除构建目录，并打印被删除的内容 |
| `ensure_idf_py()` | 如果在 `IDF_PATH` 处找不到 `idf.py`，则以明确的信息中止 |
| `_show_size_report(build_dir, cwd)` | 在构建成功后运行 `idf.py size`，输出人类可读的 ELF 段大小 |
| `_log_firmware_artifacts(...)` | 向 `installer_history.log` 追加带时间戳的 `FACTORY` / `FIRMWARE` 条目 |
| `_build_missing_factory(source_dir)` | 自动重建其输出供给 `source_dir` 的工厂版本 |
| `_factory_artifacts_complete(source_dir)` | 仅当 `source_dir` 包含至少一个 `bootloader_*.bin` 时返回 `True` |

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在执行任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既能适配带日志的变体，也能适配不带日志的变体（构建尾注，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `8mb_serial_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 变体命名约定

所有标识符——`VARIANTS` 中的变体键、安装程序子目录名、资源变体字符串以及构建目录名——都遵循同一套结构化命名模式：

```
8mb_wifi_fluidnc
│   │    └── CNC firmware:  fluidnc | grblhal | grbl
│   └──────── Transport:    wifi | serial | bt_serial | bt_ble | bt
└──────────── Flash size:   8mb
```

`build_config_name()` 和 `resource_variant_string()` 都从相同的 CMake 标志推导出各自的输出，从而自动保持全部四个标识符同步。

---

## 数据流：标志 → 安装程序产物

```mermaid
flowchart LR
    subgraph variants.py
        V["VARIANTS / FACTORY_VARIANTS\n(cmake arg lists)"]
    end

    subgraph common.py
        PC["parse_cmake_flags()"]
        RVS["resource_variant_string()\n→ 8mb_wifi_fluidnc"]
        BCN["build_config_name()\n→ ESP32S3_ZX3D50CE02S_..._8MB_wifi_fluidnc"]
        GR["generate_resources.py\n(subprocess)"]
        IDF["idf.py build\n(subprocess)"]
    end

    subgraph "installer/<config_name>/"
        BOOT["bootloader_8MB.bin\n← from Factory"]
        PART["partitions_8MB.bin\n← from Factory"]
        FAC["factory_8MB.bin\n← from Factory"]
        FW["firmware.bin\n← from idf.py"]
        UI["ui_resources_*.bin\n← from generate_resources"]
        KIT["ui_resources_kit/\n← from package_user_kit"]
        MAP["flash_map.json\n← from flash_mgr"]
        LOG["installer_history.log\n← 累积审计"]
    end

    V --> PC
    PC --> RVS --> GR --> UI
    PC --> BCN
    PC --> IDF --> FW
    GR --> KIT
    BCN -.->|"名称"| BOOT & PART & FAC & FW & UI & KIT & MAP & LOG
```

---

## 目录结构

```
boards/esp32s3_zx3d50ce02s_usrc_4832/
├── build_scripts/
│   ├── build_one.py              ← CLI entry point
│   ├── common.py                 ← Build pipeline helpers
│   └── variants.py               ← Variant catalog
├── Factory/
│   ├── build/
│   │   └── factory_8mb/          ← Factory build artifacts (idf.py output)
│   └── installer/
│       └── ESP3D-FACTORY_8MB/    ← bootloader_8MB.bin, partitions_8MB.bin,
│                                    factory_8MB.bin  (consumed by production builds)
└── resources/                    ← (optional) Board-specific UI icon/font overrides

build/                            ← Repo-root build tree (gitignored)
└── esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/
    ├── .idf_target               ← "esp32s3" target marker
    ├── ui_resources_*.bin
    └── ui_resources_manifest_*.json

installer/                        ← Repo-root installer packages (gitignored)
└── ESP32S3_ZX3D50CE02S_USRC_4832_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin
    ├── partitions_8MB.bin
    ├── factory_8MB.bin
    ├── firmware.bin
    ├── ui_resources_*.bin
    ├── ui_resources_kit/
    ├── flash_map.json
    └── installer_history.log
```

---

## 用法指南

### 前提条件

- 已安装 ESP-IDF v5.4.3；`IDF_PATH` 环境变量指向它（默认 `C:\Users\luc\esp\v5.4.3\esp-idf`）。
- Python 3.x 可通过 `python` 或 `python3` 使用。
- 在构建任何生产变体之前，必须先至少构建过一次 factory 变体，否则 `build_variant()` 会自动触发它。

### 构建单个变体

```bash
cd boards/esp32s3_zx3d50ce02s_usrc_4832/build_scripts

# Full build
python build_one.py 8mb_wifi_fluidnc

# Wipe build and installer dirs, then exit (no rebuild)
python build_one.py 8mb_wifi_fluidnc --clean

# CMake configure check only — no binary output
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### 通过全局管理器构建所有变体

```bash
# From repo root
python tools/build_scripts/build_mgr.py --board esp32s3_zx3d50ce02s_usrc_4832
```

### 并行编译

传入 `--jobs=N`（由 `build_mgr.py` 转发）来控制 `CMAKE_BUILD_PARALLEL_LEVEL`：

```bash
python build_one.py 8mb_wifi_fluidnc --jobs=8
```

### 开发构建（跳过 PROD_BUILD）

```bash
python build_one.py 8mb_serial_fluidnc --dev
```

---

## 与其他模块的关系

```mermaid
graph TD
    BS["esp32s3_zx3d50ce02s_usrc_4832\nbuild_scripts\n（本模块）"]

    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp\nboard_init · LVGL · i80 刷新 · 触摸"]
    FAC["esp32s3_zx3d50ce02s_usrc_4832\nfactory_app\n出厂固件"]
    TBS["tools_build_scripts\ngenerate_resources · build_mgr\n打包用户资源包"]
    HIDI80["display_i80_drivers\nST7796 i80 驱动\ndisp_st7796_i80"]

    BS -->|"触发固件构建"| BSP
    BS -->|"触发出厂固件构建"| FAC
    BS -->|"调用其中的脚本"| TBS
    BSP -->|"使用硬件层"| HIDI80

    style BS fill:#4a6da7,color:#fff
    style BSP fill:#2c7a4b,color:#fff
    style FAC fill:#2c7a4b,color:#fff
    style TBS fill:#7a5c2c,color:#fff
    style HIDI80 fill:#7a2c2c,color:#fff
```

- **[`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)**：由生产变体编译的板级支持包。提供 `board_init()`、LVGL 集成、i80 刷新就绪回调（`i80_flush_ready_cb`）以及触摸控制器初始化（`init_touch_controller`）。

- **[`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)**：由 `FACTORY_VARIANTS` 编译的工厂固件。其安装包输出（`ESP3D-FACTORY_8MB/`）会在每次生产构建期间被 `copy_factory_artifacts()` 使用。

- **[`tools_build_scripts`](tools_build_scripts.md)** *（同级模块）*：托管 `generate_resources.py`、`package_user_resources_kit.py`、`build_mgr.py`，以及 `common.py` 作为子进程调用的刷写工具。其他开发板的构建脚本（例如 [`esp32s3_hmi43v3_build_scripts`](esp32s3_hmi43v3_build_scripts.md)、[`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)）遵循相同的模式。

- **[`display_i80_drivers`](display_i80_drivers.md)**：提供 `disp_st7796_i80` 硬件驱动——这是本开发板与 SPI 总线屏幕（例如 [`esp32_3248s035r`](esp32_3248s035r_build_scripts.md)，使用 SPI ST7796）或 RGB 并行屏幕（例如 [`esp32s3_8048s043c`](esp32s3_8048s043c_build_scripts.md)，使用 ST7262）相比的关键差异所在。

---

## 关键设计决策

### 全部关闭（All-OFF）标志基线

`make_variant_args()` 在启用所需的子集之前，会强制将每个已知的 CMake 选项设为 `OFF`。因此每个变体字典都是完全自描述的：添加或删除全局选项永远不会悄悄改变现有变体的行为，而最终生成的 `cmake_args` 列表是决定哪些内容被编译进二进制文件的唯一依据。

### 自动重建工厂固件

`copy_factory_artifacts()` 在复制之前会检查产物的完整性。空的安装包目录（CMake 的 `file(MAKE_DIRECTORY)` 在配置阶段可能会创建这样的目录）会被视为不存在——没有 `bootloader_*.bin` 的目录被认为是不完整的。如果工厂构建缺失或不完整，它会在生产构建继续之前于同一进程内重建，从而使全新检出和清理后的构建完全自愈，无需任何手动步骤。

### 通过 `.idf_target` 标记实现 IDF_TARGET 隔离

每个构建目录中的 `.idf_target` 文件可防止针对错误的 `IDF_TARGET` 运行构建。如果缓存的值与 `esp32s3` 不同，该目录会被自动清空。这一点在托管面向 `esp32`、`esp32s3` 和 `esp32c3` 开发板的 monorepo 中尤为重要——否则不匹配会产生静默错误的二进制文件。

### 在固件编译之前生成 UI 资源

`generate_resources()` 在 `run_cmake_build()` 之前运行。这确保了 `esp3d_ui_offsets.h`（包含 UI 资源数据的 Flash 分区偏移量）在 C++ 编译器处理任何包含它的源文件之前就已存在，从而避免在干净构建时出现找不到头文件的错误。

### 复制工厂产物时排除 `size_report.txt`

当 `copy_factory_artifacts()` 从工厂安装包目录复制时，它会显式跳过 `size_report.txt`。工厂应用的体积报告不得覆盖生产变体自己的报告，后者由 `build_mgr.py` 在主构建完成后单独写入。

### 每个变体独立的构建目录

每个变体都有自己的构建目录（例如 `build/esp32s3_zx3d50ce02s_usrc_4832_8mb_wifi_fluidnc/`）。这使得所有变体可以共存并独立重建，而不会产生 CMake 缓存冲突，代价是与共享构建目录相比需要额外的磁盘空间。
