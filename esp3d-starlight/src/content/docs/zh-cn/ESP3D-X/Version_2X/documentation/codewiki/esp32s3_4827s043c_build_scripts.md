---
title: "esp32s3_4827s043c_build_scripts"
---

# esp32s3_4827s043c_build_scripts

为 **ESP32-S3 4827S043C** 开发板（一块 480×272 电容触摸 LCD 面板）编写的构建自动化脚本。本模块负责完整的固件构建流水线：CMake 标志组合、ESP-IDF 调用、UI 资源生成、出厂产物暂存，以及为每个受支持的固件变体打包安装程序。

---

## 目录

1. [模块概述](#1-模块概述)
2. [文件结构](#2-文件结构)
3. [架构图](#3-架构图)
4. [组件参考](#4-组件参考)
   - [variants.py](#41-variantspy)
   - [common.py](#42-commonpy)
   - [build_one.py](#43-build_onepy)
5. [变体目录](#5-变体目录)
6. [构建流水线](#6-构建流水线)
7. [CMake 标志系统](#7-cmake-标志系统)
8. [安装程序输出布局](#8-安装程序输出布局)
9. [依赖关系图](#9-依赖关系图)
10. [用法](#10-用法)
11. [相关模块](#11-相关模块)

---

## 1. 模块概述

| 属性 | 值 |
|---|---|
| **开发板** | ESP32-S3 4827S043C |
| **显示屏** | 480 × 272 px，RGB 并口，电容触摸（GT911） |
| **分辨率常量** | `res_480_272` |
| **IDF 目标** | `esp32s3` |
| **Flash 变体** | 仅 16 MB |
| **支持的 CNC 固件** | FluidNC、grblHAL、GRBL |
| **传输方式** | 串口、WiFi（socket 客户端） |
| **出厂应用** | `boards/esp32s3_4827s043c/Factory/` |

这些脚本位于 `boards/esp32s3_4827s043c/build_scripts/`，遵循本仓库中所有开发板目标所使用的相同三文件模式。它们是面向该开发板的开发者的主要构建入口，同时也会由仓库级构建管理器（`tools/build_scripts/build_mgr.py`）以编程方式调用。

> **另请参阅：** [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md)（这些脚本所编译的板级支持包（BSP）），以及 [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md)（其产物在此暂存的出厂应用）。

---

## 2. 文件结构

```
boards/esp32s3_4827s043c/build_scripts/
├── variants.py      # Variant definitions and CMake flag composition
├── common.py        # Build orchestration, IDF invocation, artifact management
└── build_one.py     # CLI entry point — build or check a single named variant
```

---

## 3. 架构图

```mermaid
graph TD
    subgraph build_scripts["boards/esp32s3_4827s043c/build_scripts/"]
        V["variants.py\n─────────────\nROOT_CMAKE_OPTIONS\nmake_variant_args()\nVARIANTS{}\nFACTORY_VARIANTS{}"]
        C["common.py\n─────────────\nbuild_variant()\ncheck_variant()\ngenerate_resources()\ncopy_factory_artifacts()\ngenerate_flash_map()\nrun_cmake_build()\nprepare_build_dir()"]
        B["build_one.py\n─────────────\nmain()"]
    end

    B -->|导入| V
    B -->|导入| C
    C -->|从…读取 cmake 参数| V

    C -->|"子进程：idf.py build"| IDF["ESP-IDF 5.x\n(idf.py)"]
    C -->|"子进程：generate_resources.py"| GR["tools/build_scripts/\ngenerate_resources.py"]
    C -->|"子进程：package_user_resources_kit.py"| PK["tools/build_scripts/\npackage_user_resources_kit.py"]
    C -->|"子进程：flash_mgr.py --generate"| FM["tools/flash_scripts/\nflash_mgr.py"]

    IDF -->|生成| BIN["build/variant/\n*.elf, *.bin, *.map"]
    GR -->|生成| UIBIN["build/variant/\nui_resources_*.bin\nui_resources_manifest_*.json"]
    BIN -->|构建后复制| INST["installer/config_name/\n*.bin, *.elf, size_report.txt"]
    UIBIN -->|由 build_variant 暂存| INST
    PK -->|生成| KIT["installer/config_name/\nui_resources_kit/"]
    FM -->|生成| FMAP["installer/config_name/\nconfig_name.json"]

    subgraph factory["Factory（若不存在则自动构建）"]
        FA["boards/esp32s3_4827s043c/Factory/\ninstaller/ESP3D-FACTORY_16MB/\n  bootloader_16MB.bin\n  partitions_16MB.bin\n  ..."]
    end
    C -->|copy_factory_artifacts| FA
    FA -->|合并到| INST

    BMgr["tools/build_scripts/\nbuild_mgr.py\n（多变体编排器）"] -->|"python build_one.py name"| B
```

---

## 4. 组件参考

### 4.1 `variants.py`

定义**要构建什么**。这里不包含任何构建逻辑——它只是纯数据。

#### `ROOT_CMAKE_OPTIONS`

根 `CMakeLists.txt` 暴露的每一个 CMake `OPTION()` 的总列表，涵盖：

| 类别 | 选项 |
|---|---|
| 开发板选择 | `ESP32S3_4827S043C`、`ESP32S3_8048S043C`、`ESP32_PIBOT_CNC_PENDANT_V1`、…（共 16 块开发板） |
| 内存 | `MEMORY_4_MB`、`MEMORY_8_MB`、`MEMORY_16_MB` |
| PSRAM | `PSRAM_NONE`、`PSRAM_2_MB`、`PSRAM_4_MB`、`PSRAM_8_MB` |
| 固件目标 | `TARGET_FW_FLUIDNC`、`TARGET_FW_GRBLHAL`、`TARGET_FW_GRBL`、`TARGET_FW_MARLIN`、… |
| 传输方式 | `SERIAL_SERVICE`、`WIFI_SERVICE`、`BT_SERVICE`、`BT_SERIAL_SERVICE`、`BT_BLE_SERVICE`、`SOCKET_CLIENT_SERVICE`、… |
| 功能特性 | `TFT_UI_SERVICE`、`MDNS_SERVICE`、`UPDATE_SERVICE`、`LUA_INTERPRETER_SERVICE`、`SD_CARD_SERVICE`、… |

#### `DEFAULT_OFF_CMAKE_ARGS`

由 `ROOT_CMAKE_OPTIONS` 自动生成：一个扁平的 `-D OPTION=OFF` 配对列表，覆盖**每一个**选项。这确保了同一目录中上一次构建遗留的过期 CMake 缓存值不会意外启用当前变体并不需要的功能。

#### `make_variant_args(*on_flags)`

```python
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # all options → OFF
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable
    return args
```

返回某个变体完整的 `-D KEY=VALUE` 列表。每个 `on_flag` 都是形如 `"ESP32S3_4827S043C=ON"` 的字符串，它会追加在统一关闭的默认值之后并覆盖这些默认值。CMake 按从左到右的顺序处理 `-D` 标志，因此后面的值生效。

#### `VARIANTS` 字典

| 键 | 传输方式 | CNC 固件 | 主要附加特性 |
|---|---|---|---|
| `16mb_wifi_fluidnc` | WiFi + 串口 | FluidNC | MDNS、SOCKET_CLIENT、LUA |
| `16mb_serial_fluidnc` | 仅串口 | FluidNC | UPDATE |
| `16mb_serial_grbl` | 仅串口 | GRBL | UPDATE |
| `16mb_wifi_grblhal` | WiFi + 串口 | grblHAL | MDNS、SOCKET_CLIENT、LUA |

每个条目都是一个包含四个键的字典：

```python
{
    "name":      "16mb_wifi_fluidnc",         # human label and log identifier
    "cmake":     make_variant_args(...),       # full CMake arg list
    "cwd":       REPO_ROOT,                   # idf.py working directory
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_wifi_fluidnc"),
}
```

#### `FACTORY_VARIANTS` 字典

| 键 | 内存 | CWD | 用途 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | 出厂应用 —— 为所有常规变体提供 bootloader 和分区表 |

出厂变体使用最简的 CMake 标志集（仅内存），因为出厂应用有自己的 `CMakeLists.txt`，不与根部的功能标志系统共用。

---

### 4.2 `common.py`

实现**如何**构建。所有子进程调用和文件管理都集中在这里。

#### 路径常量

| 常量 | 值 |
|---|---|
| `SCRIPT_DIR` | `build_scripts/` 的绝对路径 |
| `BOARD_ROOT` | `boards/esp32s3_4827s043c/` |
| `REPO_ROOT` | 仓库根目录 |
| `IDF_PATH` | 取自环境变量 `IDF_PATH`，默认为本地 Windows 路径 |
| `IDF_PY` | `$IDF_PATH/tools/idf.py` |
| `GENERATE_RESOURCES` | `tools/build_scripts/generate_resources.py` |
| `PACKAGE_USER_KIT` | `tools/build_scripts/package_user_resources_kit.py` |
| `RESOLUTION` | `"res_480_272"` —— 必须与 `board_config.cmake` 一致 |
| `EXPECTED_IDF_TARGET` | `"esp32s3"` |

#### 函数概览

| 函数 | 用途 |
|---|---|
| `ensure_idf_py()` | 校验 `idf.py` 是否可用；若不可用则退出并给出提示信息 |
| `prepare_build_dir(build_dir)` | 创建目录；写入 `.idf_target` 标记；若标记与 `EXPECTED_IDF_TARGET` 不匹配则清空目录 |
| `clean_build_dir(build_dir)` | 用 `shutil.rmtree` 删除构建目录或安装包目录 |
| `parse_cmake_flags(cmake_args)` | 将 `-D KEY=VALUE` 列表解析为 `dict` |
| `build_config_name(cmake_args)` | 推导安装包子目录名，例如 `ESP32S3_4827S043C_16MB_wifi_fluidnc` |
| `resource_variant_string(cmake_args)` | 推导 `generate_resources.py --variant` 字符串，例如 `16mb_wifi_fluidnc`；出厂变体返回 `None` |
| `generate_resources(cmake_args, build_dir)` | 调用 `generate_resources.py` 生成 `ui_resources_*.bin` 和清单文件 |
| `run_cmake_build(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> build` |
| `run_cmake_check(cmake_args, cwd, build_dir)` | `idf.py -B <build_dir> <cmake_args> reconfigure` |
| `check_variant(config)` | 运行 `run_cmake_check` 并报告通过/失败 |
| `build_variant(config)` | 完整构建流程（见 §6） |
| `copy_factory_artifacts(cmake_args)` | 将出厂安装包目录合并到变体安装包目录；若不存在则自动构建出厂版本 |
| `installer_dir_for(config)` | 解析给定变体配置的输出安装包路径 |
| `generate_flash_map(config)` | 运行 `flash_mgr.py --generate` 生成 `<config>.json` |
| `_get_jobs_env_value()` | 从 `sys.argv` 中提取 `--jobs=N`，用于 `CMAKE_BUILD_PARALLEL_LEVEL` |
| `_show_size_report(build_dir, cwd)` | `idf.py size` —— 仅打印到 stdout，不阻塞 |
| `_copy_ui_resources_bin(build_dir, installer_dir)` | 将 `ui_resources_*.bin` 暂存到安装包目录 |
| `_package_user_resources_kit(...)` | 运行 `package_user_resources_kit.py` 创建 `ui_resources_kit/` |
| `_log_firmware_artifacts(...)` | 将构建来源信息追加到 `installer_history.log` |
| `_factory_artifacts_complete(source_dir)` | 检查出厂安装包目录中是否存在 `bootloader_*.bin` |
| `_build_missing_factory(source_dir)` | 递归调用 `build_variant` 构建匹配的出厂变体 |
| `_ensure_clean_build_dir(build_dir)` | 内部使用：当 IDF_TARGET 不匹配时清空构建目录 |

#### IDF_TARGET 保护

`prepare_build_dir` 会在每个构建目录中写入一个 `.idf_target` 标记文件，内容为字符串 `esp32s3`。如果标记文件已存在但包含不同的目标字符串（例如从其他开发板遗留下来的 `esp32`），则会在写入任何新文件**之前**自动清空该目录。这可以防止构建目录在不同开发板之间复用时发生静默的跨目标污染。

#### 生产构建与开发构建

除非 `sys.argv` 中存在 `--dev`，否则每次调用 CMake 时都会自动追加 `-D PROD_BUILD=ON` 标志。这样无需调用者记住该标志，也能将调试/日志符号排除在发布镜像之外。

#### 并行构建支持

`_get_jobs_env_value()` 会扫描 `sys.argv` 中的 `--jobs=N`（由 `build_mgr.py` 注入），并在子进程环境中设置 `CMAKE_BUILD_PARALLEL_LEVEL`。`idf.py` 命令行不直接接受 `-j`/`--jobs`，因此环境变量才是正确的机制。

---

### 4.3 `build_one.py`

对 `common.build_variant` 和 `common.check_variant` 的轻量 CLI 封装。

```
Usage: python build_one.py <variant_name> [--clean] [--check]

Flags:
  --clean   Wipe build dir + installer dir before building.
  --check   Run cmake reconfigure only (no compilation — fast).
```

`main()` 控制流程：

```mermaid
flowchart TD
    A([开始]) --> B{是否存在位置参数？}
    B -- 否 --> C["打印用法 + 可用的变体名称\n退出 1"]
    B -- 是 --> D["合并 FACTORY_VARIANTS + VARIANTS\n到 all_variants 字典"]
    D --> E{名称是否在 all_variants 中？}
    E -- 否 --> F["打印错误 + 可用名称\n退出 1"]
    E -- 是 --> G{参数中是否包含 --check？}
    G -- 是 --> H["check_variant(all_variants[name])\n以返回码退出"]
    G -- 否 --> I["build_variant(all_variants[name])\n以返回代码退出"]
```

合并后的查找（`{**FACTORY_VARIANTS, **VARIANTS}`）确保出厂变体和常规变体共用同一个 CLI 命名空间 —— `python build_one.py factory_16mb` 的用法与 `python build_one.py 16mb_wifi_fluidnc` 完全相同。

---

## 5. 变体目录

### 常规固件变体

```mermaid
graph LR
    subgraph ESP32S3_4827S043C["ESP32S3-4827S043C - 16 MB 闪存"]
        V1["16mb_wifi_fluidnc\nFluidNC · WiFi + 串口\nMDNS · SocketClient · Lua"]
        V2["16mb_serial_fluidnc\nFluidNC · 串口\n更新"]
        V3["16mb_serial_grbl\nGRBL · 串口\n更新"]
        V4["16mb_wifi_grblhal\ngrblHAL · WiFi + 串口\nMDNS · SocketClient · Lua"]
    end
```

| 变体键 | 存储器 | 传输方式 | CNC 目标 | 值得注意的附加特性 |
|---|---|---|---|---|
| `16mb_wifi_fluidnc` | 16 MB | WiFi + 串口 | FluidNC | MDNS、SocketClient、Lua |
| `16mb_serial_fluidnc` | 16 MB | 串口 | FluidNC | Update |
| `16mb_serial_grbl` | 16 MB | 串口 | GRBL | Update |
| `16mb_wifi_grblhal` | 16 MB | WiFi + 串口 | grblHAL | MDNS、SocketClient、Lua |

这四个变体共用：`ESP32S3_4827S043C=ON`、`MEMORY_16_MB=ON`、`TFT_UI_SERVICE=ON`、`TFT_TOUCH_SERVICE=ON`、`SERIAL_SERVICE=ON`。

### 出厂变体

| 变体键 | 存储器 | CWD | 生成的产物 |
|---|---|---|---|
| `factory_16mb` | 16 MB | `boards/esp32s3_4827s043c/Factory/` | `bootloader_16MB.bin`、`partitions_16MB.bin`、出厂应用二进制文件 |

如果出厂变体的产物缺失或不完整（没有 `bootloader_*.bin`），常规变体的构建会自动调用出厂构建。

---

## 6. 构建流水线

`build_variant(config)` 执行的完整顺序：

```mermaid
flowchart TD
    Start([调用了 build_variant]) --> Clean{--clean 标志？}

    Clean -- 是 --> WipeBuild["clean_build_dir(build_dir)\nclean_build_dir(installer_dir)\n若 cwd 为 factory：则同时清空父级 build 目录"]
    WipeBuild --> Exit0([返回 0])

    Clean -- 否 --> PrepDir["prepare_build_dir(build_dir)\n• 检查 .idf_target 标记\n• 若 IDF_TARGET 不匹配则清空\n• 创建目录\n• 写入标记"]
    PrepDir --> GenRes["generate_resources(cmake_args, build_dir)\n• 解析 resource_variant_string()\n• 运行 generate_resources.py\n  --variant --resolution --partition-csv --out\n  [若存在 boards/.../resources/ 则加 --board-resources]"]
    GenRes --> ResOK{returncode == 0？}
    ResOK -- 否 --> FailRes([失败：ui_resources 生成\n返回非零])
    ResOK -- 是 --> CMake["run_cmake_build(cmake_args, cwd, build_dir)\n• idf.py -B build_dir cmake_args [-D PROD_BUILD=ON] build\n• env IDF_TARGET=esp32s3\n• env CMAKE_BUILD_PARALLEL_LEVEL=N（若 --jobs=N）"]
    CMake --> CMakeOK{returncode == 0？}
    CMakeOK -- 否 --> FailCMake([失败：固件构建\n返回非零])
    CMakeOK -- 是 --> Size["_show_size_report()\nidf.py size（仅供参考）"]

    Size --> IsRoot{cwd == REPO_ROOT?\n即不是 factory 变体}
    IsRoot -- 否 --> PrintOK_Factory([成功：factory 变体完成\n返回 0])

    IsRoot -- 是 --> CopyFactory["copy_factory_artifacts(cmake_args)\n• 定位 Factory/installer/ESP3D-FACTORY_16MB/\n• 若缺失或不完整：_build_missing_factory()\n• 将 bootloader、partitions、factory bin\n  复制到 installer/config_name/"]
    CopyFactory --> FactoryOK{returncode == 0？}
    FactoryOK -- 否 --> FailFactory([失败：factory 产物不可用\n返回 1])
    FactoryOK -- 是 --> VerifyBL["校验 installer 目录中的 bootloader_16MB.bin\n（打印文件大小以确认）"]

    VerifyBL --> CopyUI["_copy_ui_resources_bin(build_dir, installer_dir)\n将 ui_resources_*.bin 复制到 installer/config_name/"]
    CopyUI --> PkgKit["_package_user_resources_kit()\n• 在 build_dir 中查找 ui_resources_manifest_*.json\n• 运行 package_user_resources_kit.py\n  输出到 installer/config_name/ui_resources_kit/\n失败时不致命"]
    PkgKit --> Log["_log_firmware_artifacts()\n将 FIRMWARE 和 FACTORY 条目\n追加到 installer_history.log"]
    Log --> FlashMap["generate_flash_map(config)\nflash_mgr.py --variant-dir ... --generate\n输出到 installer/config_name/config_name.json"]
    FlashMap --> PrintOK([成功：返回 0])
```

### 步骤摘要

| 步骤 | 调用的工具 | 主要输出 |
|---|---|---|
| UI 资源生成 | `tools/build_scripts/generate_resources.py` | `ui_resources_<variant>.bin`、`ui_resources_manifest_<variant>.json`、`esp3d_ui_offsets.h` |
| 固件编译 | `idf.py build` | `<variant>.elf`、`<variant>.bin`、`bootloader.bin`、`partitions.bin` |
| 大小报告 | `idf.py size` | 仅标准输出 |
| 工厂产物暂存 | 内部 `shutil.copy2` | `bootloader_16MB.bin`、`partitions_16MB.bin`、factory bin → `installer/<config>/` |
| UI 资源暂存 | 内部 `shutil.copy2` | `ui_resources_<variant>.bin` → `installer/<config>/` |
| 用户套件打包 | `tools/build_scripts/package_user_resources_kit.py` | `installer/<config>/ui_resources_kit/` |
| 溯源日志记录 | 内部 | `installer/<config>/installer_history.log`（追加） |
| 刷写映射生成 | `tools/flash_scripts/flash_mgr.py --generate` | `installer/<config>/<config>.json` |

---

## a14 构建变更

- 安装器目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也使用它。
- `build_config_name()`（不带日志后缀）作为 `--build-name` 传给 `generate_resources.py`，因此资源二进制文件无论是否带日志都能匹配对应变体（构建尾部信息，见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）。
- 新增 `16mb_serial_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`）。
- `components/bsp/lv_conf.h` 已针对 LVGL 9.6 重新生成（见 [Board_Support_Packages.md](Board_Support_Packages.md)）。

---

## 7. CMake 标志系统

### 标志如何组合

```mermaid
flowchart LR
    A["ROOT_CMAKE_OPTIONS\n40+ 个选项名称"] --> B["DEFAULT_OFF_CMAKE_ARGS\n-D BOARD_A=OFF\n-D BOARD_B=OFF\n-D MEMORY_4_MB=OFF\n... 所有选项均为 OFF"]
    B --> C["make_variant_args\n'ESP32S3_4827S043C=ON'\n'MEMORY_16_MB=ON'\n'TARGET_FW_FLUIDNC=ON'\n..."]
    C --> D["最终传递给 idf.py 的 cmake 参数列表\n...-D ESP32S3_4827S043C=ON\n...-D MEMORY_16_MB=ON\n...-D TARGET_FW_FLUIDNC=ON\n + -D PROD_BUILD=ON（由 common.py 添加）"]
```

“全部关闭，再按需启用”的策略可确保配置可复现，不受构建目录中缓存内容的影响。

### 配置名称推导

`build_config_name()` 将 CMake 标志映射为规范的安装程序目录名称：

```
Pattern:  ESP32S3_4827S043C_{MEMORY}{_radio}_{firmware}

Examples:
  ESP32S3_4827S043C_16MB_wifi_fluidnc
  ESP32S3_4827S043C_16MB_serial_grbl
  ESP32S3_4827S043C_16MB_wifi_grblhal
```

`resource_variant_string()` 将相同的标志映射为 `generate_resources.py` 所使用的更短的资源变体标识符：

```
Pattern:  {mem}mb_{transport}_{firmware}

Examples:
  16mb_wifi_fluidnc
  16mb_serial_grbl
  16mb_wifi_grblhal
```

对于出厂变体返回 `None`——它们没有 UI 资源分区。

### 标志类别与互斥规则

| 类别 | 规则 |
|---|---|
| 开发板选择 | 恰好一个开发板标志 `=ON` |
| 内存 | 恰好一个内存标志 `=ON` |
| 固件目标 | 恰好一个 `TARGET_FW_*=ON` |
| WiFi 与蓝牙 | 互斥——该开发板没有 PSRAM。`cmake/sanity_check.cmake` 在配置阶段强制执行此规则。 |
| `SOCKET_CLIENT_SERVICE` | 仅在 `WIFI_SERVICE=ON` 时有效。当其为 ON 时，禁止使用 `WEBUI_SERVER`、`SSDP_SERVICE` 和 `WS_SERVER_SERVICE`。 |

---

## 8. 安装程序输出布局

对于常规变体，`build_variant` 成功执行后：

```
installer/ESP32S3_4827S043C_16MB_wifi_fluidnc/
├── bootloader_16MB.bin                              ← factory artifact
├── partitions_16MB.bin                              ← factory artifact
├── ESP3D-FACTORY_16MB.bin                           ← factory artifact
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.bin          ← main firmware
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.elf          ← debug symbols
├── ui_resources_16mb_wifi_fluidnc.bin               ← UI partition
├── ESP32S3_4827S043C_16MB_wifi_fluidnc.json         ← flash map
├── size_report.txt                                  ← memory usage summary
├── installer_history.log                            ← provenance audit trail
└── ui_resources_kit/                                ← standalone customization kit
    ├── README.md
    ├── ui_resources_manifest_16mb_wifi_fluidnc.json
    ├── build_ui_resources_from_manifest.py
    └── resources/
        └── (default PNG + font sources)
```

工厂变体输出：

```
boards/esp32s3_4827s043c/Factory/installer/ESP3D-FACTORY_16MB/
├── bootloader_16MB.bin
├── partitions_16MB.bin
└── ESP3D-FACTORY_16MB.bin
```

`installer_history.log` 按类型分隔条目，以跟踪哪些文件来自工厂构建，哪些来自固件构建：

```
[2026-08-18 10:30:00] factory artifacts from .../Factory/installer/ESP3D-FACTORY_16MB
  FACTORY  bootloader_16MB.bin
  FACTORY  partitions_16MB.bin
  FACTORY  ESP3D-FACTORY_16MB.bin

[2026-08-18 10:35:42] firmware build: 16mb_wifi_fluidnc
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.bin
  FIRMWARE ESP32S3_4827S043C_16MB_wifi_fluidnc.elf
  FIRMWARE ui_resources_16mb_wifi_fluidnc.bin
```

---

## 9. 依赖关系图

```mermaid
graph TD
    subgraph this_module["esp32s3_4827s043c_build_scripts"]
        BO["build_one.py"]
        CM["common.py"]
        VR["variants.py"]
        BO --> CM
        BO --> VR
        CM --> VR
    end

    subgraph tools_external["tools/（外部脚本）"]
        GR["build_scripts/generate_resources.py"]
        PK["build_scripts/package_user_resources_kit.py"]
        FM["flash_scripts/flash_mgr.py"]
        BM["build_scripts/build_mgr.py\n为每个变体调用 build_one.py"]
    end

    subgraph firmware_src["固件源码"]
        RL["CMakeLists.txt\ncmake/features.cmake\ncmake/sanity_check.cmake"]
        BSP["boards/esp32s3_4827s043c/\ncomponents/bsp/\nboard_config.cmake"]
    end

    subgraph factory_src["Factory 源码"]
        FA["boards/esp32s3_4827s043c/Factory/\nCMakeLists.txt 和 main/*.c"]
    end

    subgraph idf["ESP-IDF 5.4.3"]
        IDF["idf.py"]
    end

    CM -->|子进程| GR
    CM -->|子进程| PK
    CM -->|子进程| FM
    CM -->|子进程| IDF
    BM -->|子进程| BO

    IDF -->|读取| RL
    IDF -->|读取| BSP
    IDF -->|读取| FA

    GR -->|从……读取板卡配置| BSP
    GR -->|使用来自……的 RESOLUTION 常量| CM
```

---

## 10. 用法

### 构建单个变体

```bash
# Navigate to the build scripts directory
cd boards/esp32s3_4827s043c/build_scripts

# Standard firmware build
python build_one.py 16mb_wifi_fluidnc

# Factory application build
python build_one.py factory_16mb

# Clean build — wipes build dir + installer dir first
python build_one.py 16mb_serial_grbl --clean

# CMake reconfigure only — fast config check, no compilation
python build_one.py 16mb_wifi_grblhal --check

# List all available variant names
python build_one.py
```

### 通过 build_mgr 构建所有变体

```bash
# From repository root
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c

# Parallel build with 8 jobs
python tools/build_scripts/build_mgr.py --board esp32s3_4827s043c --jobs=8
```

### 环境前提条件

| 要求 | 说明 |
|---|---|
| `IDF_PATH` 环境变量 | 必须指向 ESP-IDF 5.4.3 的安装位置 |
| 已激活 ESP-IDF 的 shell | 构建前运行 `. $IDF_PATH/export.sh`（Linux/Mac）或 `export.bat`（Windows） |
| Python 3.8+ | 通过 `sys.executable` 用于所有子进程调用，确保版本一致性 |
| `--dev` 标志 | 省略 `PROD_BUILD=ON` 可在固件中保留调试/详细日志宏 |

### 添加新变体

1. 打开 `boards/esp32s3_4827s043c/build_scripts/variants.py`。
2. 使用 `make_variant_args()` 向 `VARIANTS` 添加一个条目：

```python
"16mb_serial_grblhal": {
    "name": "16mb_serial_grblhal",
    "cmake": make_variant_args(
        "ESP32S3_4827S043C=ON",
        "MEMORY_16_MB=ON",
        "TARGET_FW_GRBLHAL=ON",
        "SERIAL_SERVICE=ON",
        "TFT_UI_SERVICE=ON",
        "TFT_TOUCH_SERVICE=ON",
        "UPDATE_SERVICE=ON",
    ),
    "cwd": REPO_ROOT,
    "build_dir": os.path.join(BUILD_BASE, "esp32s3_4827s043c_16mb_serial_grblhal"),
},
```

3. 验证 CMake 配置：`python build_one.py 16mb_serial_grblhal --check`。
4. 执行完整构建：`python build_one.py 16mb_serial_grblhal`。

> **约束提示：** 在此开发板上，WiFi（`WIFI_SERVICE`）与蓝牙（`BT_SERVICE`）互斥（无 PSRAM）。`cmake/sanity_check.cmake` 会在配置阶段强制执行这一约束。在添加新的服务组合之前，请参阅 [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)；关于 RAM 预算的影响，请参阅 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

## 11. 相关模块

| 模块 | 关系 |
|---|---|
| [`esp32s3_4827s043c_bsp.md`](esp32s3_4827s043c_bsp.md) | 由这些脚本编译的 BSP —— `board_init`、LVGL 配置、RGB 显示屏驱动、GT911 触摸 |
| [`esp32s3_4827s043c_factory.md`](esp32s3_4827s043c_factory.md) | 出厂应用，其安装器产物在常规变体构建过程中被归集暂存 |
| [`tools_build_scripts.md`](tools_build_scripts.md) | 仓库级构建工具：`build_mgr.py`、`generate_resources.py`、`package_user_resources_kit.py` |
| [`esp32_3248s035c_build_scripts.md`](esp32_3248s035c_build_scripts.md) | 同级开发板的构建脚本 —— 相同的三文件模式，SPI 显示屏 |
| [`esp32_3248s035r_build_scripts.md`](esp32_3248s035r_build_scripts.md) | 同级开发板的构建脚本 —— SPI 显示屏，电阻式触摸 |
| [`esp32s3_8048s043c.md`](esp32s3_8048s043c.md) | 同级 ESP32-S3 开发板 —— 800×480 RGB 显示屏，相同的构建脚本模式 |
| [`esp32s3_8048s070c_build_scripts.md`](esp32s3_8048s070c_build_scripts.md) | 同级 ESP32-S3 开发板 —— 800×480 7 英寸显示屏 |
| [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 跨开发板的构建约定与指南 |
| [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性矩阵 —— 在更改传输或服务开关前请先查阅 |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | UI 资源分区格式；说明 `generate_resources.py` 的输入与输出 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 与变体选择相关的 ESP32-S3 堆内存限制 |
