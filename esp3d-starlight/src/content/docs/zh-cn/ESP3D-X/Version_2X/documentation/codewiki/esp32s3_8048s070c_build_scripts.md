---
title: "esp32s3_8048s070c 构建脚本"
---

# esp32s3_8048s070c 构建脚本

为 **ESP32S3-8048S070C** 开发板提供的构建自动化——该开发板采用一块 ESP32-S3 模块，配备 800 × 480 RGB 并口显示屏和电容触摸。`boards/esp32s3_8048s070c/build_scripts/` 中的三个脚本构成了一个自包含的小型构建系统，负责为该开发板发布的每个固件变体编排 ESP-IDF 编译、UI 资源分区生成、出厂产物暂存以及安装包打包。

---

## 模块结构

```
boards/esp32s3_8048s070c/
├── build_scripts/
│   ├── build_one.py    ← CLI entry point: build or check a single named variant
│   ├── common.py       ← Build orchestration helpers (variant-agnostic logic)
│   └── variants.py     ← Variant registry: CMake flag sets + directory layout
├── board_config.cmake  ← Board-level CMake config (RESOLUTION_SCREEN, …)
├── partitions_16mb.csv ← Flash partition table (used by generate_resources.py)
├── flash_params.json   ← Flash parameters for flash_mgr.py
├── components/bsp/     ← Board Support Package (see esp32s3_8048s070c_bsp.md)
└── Factory/            ← Factory application project (see esp32s3_8048s070c_factory_app.md)
```

---

## 架构

```mermaid
graph TD
    subgraph "esp32s3_8048s070c_build_scripts"
        B1["build_one.py<br/><i>CLI 入口</i>"]
        CM["common.py<br/><i>build_variant / check_variant</i>"]
        VR["variants.py<br/><i>VARIANTS + FACTORY_VARIANTS</i>"]
    end

    subgraph "共享工具（tools/build_scripts/）"
        GR["generate_resources.py<br/><i>UI 分区二进制 + 头文件</i>"]
        PK["package_user_resources_kit.py<br/><i>独立 SD 卡更新套件</i>"]
        FM["flash_mgr.py<br/><i>Flash 映射 JSON</i>"]
        BM["build_mgr.py<br/><i>多板批量运行器</i>"]
    end

    subgraph "ESP-IDF"
        IDF["idf.py build / reconfigure"]
    end

    subgraph "输出产物（installer/<variant>/）"
        OUT1["*.bin 固件产物"]
        OUT2["bootloader_16MB.bin<br/>partitions_16MB.bin<br/>（来自 Factory 构建）"]
        OUT3["ui_resources_16MB_*.bin"]
        OUT4["ui_resources_kit/"]
        OUT5["flash_map.json"]
        OUT6["installer_history.log"]
    end

    B1 -->|导入| VR
    B1 -->|调用| CM
    BM -->|委托给| B1
    CM -->|读取| VR
    CM -->|调用| GR
    CM -->|调用| IDF
    CM -->|复制| OUT2
    CM -->|调用| PK
    CM -->|调用| FM
    GR --> OUT3
    PK --> OUT4
    FM --> OUT5
    IDF --> OUT1
    CM --> OUT6
```

---

## 组件职责

### `build_one.py` — CLI 入口

单一变体的入口，既可由开发者直接使用，也可在针对该特定开发板时由 [`build_mgr.py`](tools_build_scripts.md) 调用。

```
python build_one.py <variant_name> [--clean] [--check]
```

| 标志 | 行为 |
|---|---|
| *（无）* | 端到端构建指定的变体 |
| `--clean` | 清空构建目录和安装目录；**不**重新构建 |
| `--check` | 仅运行 CMake `reconfigure` —— 不编译 |

该脚本将 `variants.py` 中的 `FACTORY_VARIANTS` 和 `VARIANTS` 合并为一张统一的查找表，使工厂变体和固件变体共用同一套 CLI 接口。

**退出码：** `0` = 成功，`1` = 错误 —— 适用于 CI 流水线以及 `build_mgr.py` 的错误汇总。

---

### `variants.py` —— 变体注册表

定义该开发板的每一种构建配置。导出两个字典：

| 字典 | 用途 |
|---|---|
| `VARIANTS` | 可发布的固件镜像 |
| `FACTORY_VARIANTS` | 恢复/恢复出厂设置镜像（`cwd` 不同） |

#### `make_variant_args(*on_flags)` —— 标志规范

构建系统所了解的每一个 CMake 选项都会列在 `ROOT_CMAKE_OPTIONS` 中，并**先被强制设为 `OFF`**。只有显式传给 `make_variant_args` 的标志才会被设为 `ON`。这样可以防止上一次 CMakeCache 中的陈旧值泄漏到另一个变体的构建目录中。

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:
        args.extend(["-D", flag])   # e.g. "WIFI_SERVICE=ON"
    return args
```

#### 已定义的变体

| 变体键 | 存储器 | 传输方式 | 固件 | 附加服务 |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + 串口 | FluidNC | mDNS、Socket Client、Update、Lua |
| `16mb_serial_fluidnc` | 16 MB | 仅串口 | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | 仅串口 | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + 串口 | GrblHAL | mDNS、Socket Client、Update、Lua |
| `factory_16mb` *(出厂)* | 16 MB | — | 出厂应用 | — |

> **WiFi + Socket Client 约束：** `SOCKET_CLIENT_SERVICE=ON` 是该开发板上正确的 WiFi CNC 传输方式。  
> 当 `SOCKET_CLIENT_SERVICE` 为 ON 时，构建系统（`cmake/sanity_check.cmake`）禁止使用 `WEBUI_SERVER`、`SSDP_SERVICE`、`WS_SERVER_SERVICE` 和 `WS_CLIENT_SERVICE`。  
> 详见 [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) 以及功能资源矩阵。

#### 目录结构

```
build/
└── esp32s3_8048s070c_<variant>/          ← build_dir (idf.py -B target)

installer/
└── ESP32S3_8048S070C_16MB_<radio>_<fw>/  ← firmware installer dir
    └── (under Factory/ for factory variants)
        ESP3D-FACTORY_16MB/
```

辅助函数 `build_config_name(cmake_args)` 会根据 CMake 标志确定性地推导出安装程序目录名，从而保证各次构建之间始终一致。

---

### `common.py` — 构建编排器

所有与变体无关的构建逻辑都放在这里。由 `build_one.py` 调用的两个公开函数是：

#### `build_variant(config)` — 完整构建流水线

```mermaid
flowchart TD
    A([调用了 build_variant]) --> B{--clean 标志？}
    B -- 是 --> C[clean_build_dir<br/>build_dir + installer_dir]
    C --> Z([返回 0])
    B -- 否 --> D[prepare_build_dir<br/>创建 + 为 esp32s3 打标签]
    D --> E[generate_resources<br/>ui_resources 二进制文件 + 头文件]
    E --> F{资源正常吗？}
    F -- 否 --> FAIL1([失败：ui_resources])
    F -- 是 --> G["idf.py build<br/>-B build_dir -D 标志"]
    G --> H{构建成功吗？}
    H -- 否 --> FAIL2([失败：cmake/ninja])
    H -- 是 --> I[idf.py size report]
    I --> J{cwd == REPO_ROOT？<br/>即固件变体}
    J -- 否 --> OK([正常：出厂版构建完成])
    J -- 是 --> K[copy_factory_artifacts<br/>从 Factory/installer 复制 bootloader + partitions/]
    K --> L{产物是否完整？}
    L -- 否 --> FAIL3([失败：工厂产物])
    L -- 是 --> M[_copy_ui_resources_bin<br/>ui_resources_*.bin 复制到 installer/]
    M --> N[_package_user_resources_kit<br/>manifest 复制到 installer/ui_resources_kit/]
    N --> O[_log_firmware_artifacts<br/>installer_history.log]
    O --> P[generate_flash_map<br/>flash_map.json]
    P --> OK2([成功：固件构建完成])
```

#### `check_variant(config)` — 仅 CMake 校验

运行 `idf.py reconfigure`（CMake 配置步骤，不编译）。供 `build_mgr.py --check_*` 命令和 `build_one.py --check` 使用，以便在 CI 中无需完整编译即可发现 CMake 错误。

---

## 关键辅助函数

| 函数 | 文件 | 用途 |
|---|---|---|
| `make_variant_args(*on_flags)` | variants.py | 以安全的“全部关闭”基线构建 CMake 标志列表 |
| `build_config_name(cmake_args)` | common.py | 从标志确定性地推导安装程序目录名 |
| `resource_variant_string(cmake_args)` | common.py | 将 CMake 标志映射为 `generate_resources.py --variant` 字符串（例如 `16mb_wifi_fluidnc`） |
| `installer_dir_for(config)` | common.py | 计算任意变体的安装程序输出路径 |
| `generate_resources(cmake_args, build_dir)` | common.py | 调用 `generate_resources.py` 生成 UI 分区二进制文件 |
| `copy_factory_artifacts(cmake_args)` | common.py | 将 bootloader/分区文件从 `Factory/installer/` 暂存到固件安装程序目录；若产物缺失或不完整，则触发 factory 变体的自动重新构建 |
| `prepare_build_dir(build_dir)` | common.py | 创建构建目录并写入 `.idf_target` 标记；若标记显示的是不同目标，则清空该目录（防止跨目标的 CMakeCache 损坏） |
| `run_cmake_build(cmake_args, cwd, build_dir)` | common.py | 执行 `idf.py build`；通过 `CMAKE_BUILD_PARALLEL_LEVEL` 遵循 `--jobs=N` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | common.py | 仅执行 `idf.py reconfigure`（不构建） |
| `_package_user_resources_kit(...)` | common.py | 在 `installer/<variant>/ui_resources_kit/` 下组装 SD 卡自包含 UI 资源包 |
| `generate_flash_map(config)` | common.py | 调用 `flash_mgr.py --generate` 写入 `flash_map.json` |
| `_log_firmware_artifacts(...)` | common.py | 将带时间戳的记录追加到 `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | common.py | 检查 `Factory/installer/` 中是否至少包含一个 `bootloader_*.bin`（空目录 = 不完整） |

---

## 构建流水线 — 数据流

```mermaid
flowchart LR
    subgraph Inputs
        CSV["partitions_16mb.csv"]
        RES["resources/res_800_480/"]
        SRC["main/ + components/"]
        FC["Factory/installer/\nESP3D-FACTORY_16MB/"]
    end

    subgraph "common.py 流水线"
        GR2["generate_resources.py"]
        IDF2["idf.py build"]
        CP["复制构建产物"]
        PKT["打包套件"]
        FLM["flash_mgr.py"]
    end

    subgraph "installer/<variant>/"
        BL["bootloader_16MB.bin"]
        PT["partitions_16MB.bin"]
        FW["firmware.bin"]
        UI["ui_resources_16MB_*.bin"]
        KIT["ui_resources_kit/"]
        FM2["flash_map.json"]
        LOG["installer_history.log"]
        HDR["esp3d_ui_offsets.h\nesp3d_theme_palettes.h"]
    end

    CSV --> GR2
    RES --> GR2
    GR2 --> UI
    GR2 --> HDR
    HDR --> IDF2
    SRC --> IDF2
    IDF2 --> FW
    FC --> CP
    CP --> BL
    CP --> PT
    UI --> PKT
    PKT --> KIT
    FW --> FLM
    FLM --> FM2
    CP --> LOG
    IDF2 --> LOG
```

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别后缀 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 会读取 `<build_dir>/build_config_name.txt`，并在任何配置之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不带日志后缀）会作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件既能匹配带日志的变体，也能匹配不带日志的变体（构建尾标，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 变体（Marlin 前期支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## CMake 标志分类

`ROOT_CMAKE_OPTIONS` 会在每个变体应用自己的选择之前重置所有已知标志。这些标志按关注点分组：

```mermaid
mindmap
  root((CMake 编译选项))
    开发板选择
      ESP32S3_8048S070C
      ESP32S3_8048S043C
      ESP32S3_8048S050C
      "... 所有列出的开发板"
    内存
      MEMORY_4_MB
      MEMORY_8_MB
      MEMORY_16_MB
    PSRAM
      PSRAM_NONE
      PSRAM_2_MB
      PSRAM_4_MB
      PSRAM_8_MB
    固件目标
      TARGET_FW_FLUIDNC
      TARGET_FW_GRBLHAL
      TARGET_FW_GRBL
      TARGET_FW_SMOOTHIEWARE
      TARGET_FW_NONE
    传输方式
      SERIAL_SERVICE
      WIFI_SERVICE
      BT_SERVICE
      BT_SERIAL_SERVICE
      BT_BLE_SERVICE
      USB_SERIAL_SERVICE
    用户界面 / 外设
      TFT_UI_SERVICE
      TFT_TOUCH_SERVICE
      SD_CARD_SERVICE
      BUZZER_SERVICE
    网络服务
      MDNS_SERVICE
      SSDP_SERVICE
      WEBUI_SERVER
      WS_SERVER_SERVICE
      WS_CLIENT_SERVICE
      SOCKET_CLIENT_SERVICE
      SOCKET_SERVER_SERVICE
    可选功能
      LUA_INTERPRETER_SERVICE
      ESP3D_AUTHENTICATION
      TIME_SERVICE
      UPDATE_SERVICE
      NOTIFICATIONS_SERVICE
```

---

## 工厂变体关系

工厂变体（`factory_16mb`）使用位于 `boards/esp32s3_8048s070c/Factory/` 的**独立 `CMakeLists.txt`**，而不是仓库根目录的。它的构建会生成恢复应用程序（参见 [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md)），并将其二进制文件暂存到 `Factory/installer/ESP3D-FACTORY_16MB/` 下。

固件变体依赖这些工厂产物：

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant B1 as build_one.py
    participant CM as common.py
    participant FA as 工厂构建
    participant INS as installer/<variant>/

    Dev->>B1: python build_one.py 16mb_wifi_fluidnc
    B1->>CM: build_variant(config)
    CM->>CM: generate_resources()
    CM->>CM: idf.py build（固件）
    CM->>CM: copy_factory_artifacts()
    CM->>CM: 检查 Factory/installer/ESP3D-FACTORY_16MB/
    alt 产物缺失或不完整
        CM->>FA: build_variant(factory_16mb)
        FA-->>CM: Factory/installer/ 已填充
    end
    CM->>INS: 复制 bootloader_16MB.bin
    CM->>INS: 复制 partitions_16MB.bin
    CM->>INS: 复制 ota_data_initial.bin
    CM->>INS: 复制 ui_resources_16MB_*.bin
    CM->>INS: 写入 installer_history.log
    CM->>CM: generate_flash_map()
    CM-->>Dev: OK
```

> **完整性检查：** `_factory_artifacts_complete` 会验证工厂安装程序目录中至少包含一个 `bootloader_*.bin` 文件。存在但为空的目录（在配置阶段由 CMake 的 `file(MAKE_DIRECTORY)` 创建，但从未成功构建）与缺失目录同等对待，并会触发自动的工厂重建。

> **`--clean` 深度：** 当对工厂变体应用 `--clean` 时，`build_variant` 还会清除 `build_dir` 的*父目录*中发现的任何旧版 `CMakeCache.txt`（例如 `Factory/build/`），以覆盖那些在未使用 `-B <subdir>` 标志的情况下运行 `idf.py`、并将产物留在错误位置的旧构建。

---

## IDF 目标隔离

`prepare_build_dir` 会在每个构建目录内写入一个 `.idf_target` 标记文件，以记录该目录是为 `esp32s3` 配置的。如果后续构建检测到不匹配——例如该目录之前被用于不同的芯片——它会在继续之前完全清空该目录，防止 CMakeCache 交叉污染。

```
build/esp32s3_8048s070c_16mb_wifi_fluidnc/
└── .idf_target   ← contents: "esp32s3"
```

---

## 开发板特定上下文

| 属性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 显示屏 | 800 × 480，RGB 并行接口 |
| 触摸 | 电容式（开发板名称中带 `c` 后缀） |
| 闪存 | 16 MB（所有变体） |
| IDF 目标 | `esp32s3`（通过 `.idf_target` 标记强制指定） |
| 分区表 | `boards/esp32s3_8048s070c/partitions_16mb.csv` |
| UI 分辨率字符串 | `res_800_480`（必须与 `board_config.cmake` 中的 `RESOLUTION_SCREEN` 一致） |
| sdkconfig 覆盖配置 | `sdkconfig.16mb.wifi`、`sdkconfig.16mb.serial` |
| BSP 组件 | `boards/esp32s3_8048s070c/components/bsp/` |

`RESOLUTION` 常量（`res_800_480`）由 `generate_resources.py` 用于从共享的 `resources/` 目录树中选择正确的图片和字体资源。

---

## 与 `build_mgr.py` 的集成

[`build_mgr.py`](tools_build_scripts.md) 通过扫描仓库中所有 `boards/*/build_scripts/variants.py` 文件来发现该开发板的各个变体。它通过子进程把单个变体的构建执行委托给 `build_one.py`，并透传 `--clean`、`--check`、`--dev` 和 `--jobs=N` 标志。

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board esp32s3_8048s070c

# Build a single named variant
python tools/build_scripts/build_mgr.py --build_variant 16mb_wifi_fluidnc

# Validate CMake configuration without compiling
python tools/build_scripts/build_mgr.py --check_board esp32s3_8048s070c

# Clean all build and installer artifacts for this board
python tools/build_scripts/build_mgr.py --clean_board esp32s3_8048s070c
```

或者，直接调用 `build_one.py`，以获得更快的单一变体工作流程：

```bash
cd boards/esp32s3_8048s070c/build_scripts
python build_one.py 16mb_wifi_fluidnc
python build_one.py 16mb_wifi_fluidnc --clean
python build_one.py factory_16mb
```

---

## UI 资源集成

每个固件变体都需要一个匹配的 `ui_resources` 闪存分区二进制文件。`common.py` 会在编译固件*之前*，通过调用 `generate_resources.py` 并传入从 CMake 标志推导出的变体特定参数，自动生成它：

```
resource_variant_string(cmake_args)  →  "16mb_wifi_fluidnc"
                                              ↓
generate_resources.py
    --variant      16mb_wifi_fluidnc
    --resolution   res_800_480
    --partition-csv boards/esp32s3_8048s070c/partitions_16mb.csv
    --out          build/esp32s3_8048s070c_16mb_wifi_fluidnc/
```

**注入到构建中的输出：**

| 文件 | 目标位置 | 用途 |
|---|---|---|
| `ui_resources_16MB_wifi_fluidnc.bin` | `installer/<variant>/` | 与固件一起刷写的分区二进制文件 |
| `esp3d_ui_offsets.h` | `main/display/` | 编译进固件的图像/字体 ID |
| `esp3d_theme_palettes.h` | `main/display/` | 编译进固件的主题颜色回退值 |
| `esp3d_lang_packs.h` | `main/display/` | 编译进固件的语言槽位 ID |
| `ui_resources_manifest_*.json` | `build/<variant>/` | `package_user_resources_kit.py` 的输入 |

有关 UI 分区二进制文件格式，请参阅 [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。  
有关通过 SD 卡套件自定义图标和字体，请参阅 [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)。

---

## 并行同系列开发板

本模块与其他 ESP32-S3 开发板采用完全相同的三文件模式。各开发板之间的差异位于 BSP 中，而不在于构建脚本：

| 开发板构建脚本模块 | 分辨率 | 显示接口 |
|---|---|---|
| [`esp32s3_8048s043c_build_scripts`](esp32s3_8048s043c_build_scripts.md) | 800 × 480 | RGB 并行（ST7262） |
| [`esp32s3_8048s050c_build_scripts`](esp32s3_8048s050c_build_scripts.md) | 800 × 480 | RGB 并行（ST7262） |
| **`esp32s3_8048s070c_build_scripts`**（本文档） | **800 × 480** | **RGB 并行** |
| [`esp32s3_8048_touch_lcd_7_build_scripts`](esp32s3_8048_touch_lcd_7_build_scripts.md) | 800 × 480 | RGB 并行 |
| [`esp32s3_4827s043c_build_scripts`](esp32s3_4827s043c_build_scripts.md) | 480 × 272 | RGB 并行 |

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [esp32s3_8048s070c_bsp.md](esp32s3_8048s070c_bsp.md) | BSP：本开发板的显示初始化、触摸、LVGL 集成 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | 由 `factory_16mb` 构建的工厂恢复应用程序 |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`、`generate_resources.py`、`package_user_resources_kit.py` |
| [development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分区格式、二进制布局、SD 卡更新机制 |
| [ui_resources_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | 如何添加/替换图标和字体；SD 卡套件工作流程 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 跨开发板构建约定以及新开发板的接入 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | RGB 并行驱动架构、旋转/方向计算 |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性；WiFi + Socket Client 传输策略 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 串口 + WiFi 配置下的堆碎片指南 |
