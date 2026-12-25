---
title: "FYSETC WiFi Pro — 构建脚本"
---

# FYSETC WiFi Pro — 构建脚本

## 简介

`fysetc_wifi_pro_build_scripts` 模块包含针对 **FYSETC WiFi Pro** 开发板的、基于 Python 的构建自动化脚本。它遵循项目中其他所有开发板都采用的同一套三文件模式（`build_one.py` / `common.py` / `variants.py`），但体现了该开发板的独特定位：一个**无屏的 WiFi + SD 桥接器**，没有显示屏、没有触摸、没有蓝牙，也不直接连接 CNC 固件。

与 `pibot_pendant_v1_0` 这类手持控制器型开发板或大屏的 `esp32s3_8048s070c` 不同，FYSETC WiFi Pro **没有 Factory 应用**，也**没有 UI 层**。它唯一的固件变体通过 WiFi 提供内置的 WebUI，使主机上的浏览器能够经由手持控制器的串口链路访问 CNC 控制器。

---

## 开发板标识

| 属性 | 值 |
|---|---|
| SoC | ESP32（Xtensa LX6，双核） |
| Flash | 4 MB |
| PSRAM | 无 |
| 显示屏 / 触摸 | 无（无屏） |
| IDF 目标 | `esp32` |
| CNC 传输 | 串口（UART）→ CNC 控制器 |
| WiFi 角色 | 远程（WebUI + WebDAV + mDNS + SSDP） |
| 蓝牙 | 未使用（在该开发板上 WiFi 与 BT 互斥） |
| Factory 应用 | 无 |

> **架构说明：** 关于 WiFi 角色与 CNC 传输模型以及内存限制，请参阅 `CLAUDE.md` 和 `docs/guides/esp32_memory_constraints.md` 中的项目级说明。

---

## 模块结构

```
boards/fysetc_wifi_pro/build_scripts/
├── build_one.py   ← CLI entry point: build or check a single named variant
├── common.py      ← Shared helpers: idf.py orchestration, paths, flash-map generation
└── variants.py    ← Variant matrix: CMake flag sets and build directories
```

```mermaid
graph TD
    CLI["build_one.py\n(CLI 入口)"]
    CMN["common.py\n(构建编排)"]
    VAR["variants.py\n(变体定义)"]
    IDF["idf.py\n(ESP-IDF 构建工具)"]
    FM["tools/flash_scripts/flash_mgr.py\n(烧写映射生成器)"]
    OUT["build/fysetc_4mb_wifi_generic/\n(构建产物)"]
    INST["installer/FYSETC_WIFI_PRO_4MB_wifi_generic/\n(可烧写二进制文件 + JSON 映射)"]

    CLI -->|"导入 VARIANTS、FACTORY_VARIANTS"| VAR
    CLI -->|"调用 build_variant / check_variant"| CMN
    CMN -->|"子进程：idf.py build / reconfigure / size"| IDF
    CMN -->|"子进程：--generate"| FM
    IDF --> OUT
    FM --> INST
```

---

## 组件参考

### `build_one.py` — CLI 入口

**导出符号：** `main()`

`main()` 是脚本的入口点。它会：

1. 将 `FACTORY_VARIANTS` 和 `VARIANTS` 合并为单个查找字典。
2. 将第一个非标志的位置参数读取为变体名称。
3. 若未提供名称，则退出并显示用法帮助（列出所有变体名称）。
4. 当传入 `--check` 时分派到 `check_variant`，否则分派到 `build_variant`。

`--clean` 标志不在此处解析——它通过 `sys.argv` 透明地转发给 `build_variant`，由 `common.py` 直接检查。

```
python build_one.py <variant_name> [--clean] [--check]
```

| 标志 | 作用 |
|---|---|
| *（无）* | 完整增量构建 |
| `--clean` | 删除构建目录和安装包目录，然后退出 |
| `--check` | 仅重新配置 CMake（校验配置，不编译） |

---

### `common.py` — 构建编排

**导出符号：** `build_variant(config)`、`check_variant(config)`

此文件包含所有与正在构建的具体变体无关的逻辑。其内部调用关系图为：

```mermaid
graph TD
    BV["build_variant(config)"]
    CV["check_variant(config)"]
    RCB["run_cmake_build(cmake_args, cwd, build_dir)"]
    RCC["run_cmake_check(cmake_args, cwd, build_dir)"]
    ECD["_ensure_clean_build_dir(build_dir)"]
    EI["ensure_idf_py()"]
    SR["_show_size_report(build_dir, cwd)"]
    GFM["generate_flash_map(config)"]
    CBD["clean_build_dir(build_dir)"]

    BV -->|"--clean"| CBD
    BV --> RCB
    BV --> SR
    BV --> GFM
    CV --> RCC
    RCB --> EI
    RCB --> ECD
    RCC --> EI
    RCC --> ECD
```

#### `build_variant(config)`

单个变体的完整构建流程：

1. **清理**（`--clean` 标志）：删除构建目录和安装包目录，然后立即返回。
2. **CMake 构建**（`run_cmake_build`）：调用 `idf.py -B <build_dir> <cmake_args> -D PROD_BUILD=ON build`。
3. **体积报告**：运行 `idf.py size` 打印内存占用摘要。
4. **Flash 映射**：调用 `generate_flash_map`，通过 `flash_mgr.py`（重新）写入 `installer/<config>/<config>.json`。

#### `check_variant(config)`

轻量级配置校验——运行 `idf.py reconfigure`（仅 CMake，不进行 C 编译）。适用于 CI 预检查，或在无需等待完整构建的情况下验证某个 CMake 标志组合是否自洽。

#### IDF 目标防护

每个构建目录都带有一个 `.idf_target` 标记文件。在每次构建或检查之前，`_ensure_clean_build_dir` 会读取该标记。如果缓存的目标与 `EXPECTED_IDF_TARGET`（`"esp32"`）不同，则整个构建目录会被删除，以避免跨目标污染。

#### `PROD_BUILD` 标志

除非 `sys.argv` 中存在 `--dev`，否则 `-D PROD_BUILD=ON` 会自动追加到每次构建或检查的调用中。这会启用仅用于生产环境的 CMake 分支（例如剥离调试符号、冻结日志级别）。

#### 并行构建

`common.py` 会识别从 [`tools_build_scripts`](tools_build_scripts.md)（`build_mgr.py`）转发而来的 `--jobs=N` 参数。由于 `idf.py` 没有 `-j` 命令行标志，并行度是通过子进程环境中的 `CMAKE_BUILD_PARALLEL_LEVEL` 来实现的。

#### `build_config_name(cmake_args)`

从 CMake 标志推导出规范化的配置字符串，与 `cmake/postbuild.cmake` 生成的 `BUILD_CONFIG_NAME` 变量保持一致。对于本开发板，结果始终为：

```
FYSETC_WIFI_PRO_4MB_wifi_generic
```

此字符串用作安装程序子目录名称。

#### `generate_flash_map(config)`

构建成功后，该函数会调用 `tools/flash_scripts/flash_mgr.py --variant-dir <installer_dir> --generate`（如果 `boards/fysetc_wifi_pro/flash_params.json` 文件存在，则可选地附加 `--flash-params boards/fysetc_wifi_pro/flash_params.json`），生成供基于 Web 的刷写工具使用的 JSON 刷写布局。

---

### `variants.py` — 变体定义

**导出的符号：** `make_variant_args(*on_flags)`、`VARIANTS`、`FACTORY_VARIANTS`

#### `make_variant_args(*on_flags)`

实现了本项目中所有开发板共用的*全部关闭（all-OFF）基线*模式：

1. `ROOT_CMAKE_OPTIONS` 中所有已知的 CMake 选项都以 `-D OPTION=OFF` 的形式传入。
2. 随后将 `*on_flags` 中的每个标志以 `-D FLAG` 的形式追加（由调用方提供 `=ON` 后缀）。

这确保了切换开发板时，CMake 缓存中永远不会残留上一次配置的 `ON` 值，因为每个选项都会被显式重置。

```mermaid
flowchart LR
    RC["ROOT_CMAKE_OPTIONS\n（完整选项列表）"]
    DEF["DEFAULT_OFF_CMAKE_ARGS\n[-D OPT=OFF, ...]"]
    MVA["make_variant_args(\n  'FYSETC_WIFI_PRO=ON',\n  'MEMORY_4_MB=ON', ...)"]
    OUT["最终 CMake 参数列表\n[-D ALL=OFF ... -D FYSETC_WIFI_PRO=ON ...]"]

    RC --> DEF
    DEF -->|"基础"| MVA
    MVA --> OUT
```

#### `VARIANTS`

该开发板提供**一个固件变体**：

| 键 | `4mb_wifi_generic` |
|---|---|
| 开发板 | `FYSETC_WIFI_PRO=ON` |
| 内存 | `MEMORY_4_MB=ON` |
| CNC 目标 | `TARGET_FW_NONE=ON` |
| CNC 传输 | `SERIAL_SERVICE=ON` |
| 网络 | `WIFI_SERVICE=ON` |
| 发现 | `MDNS_SERVICE=ON`、`SSDP_SERVICE=ON` |
| 时间 | `TIME_SERVICE=ON` |
| Web | `WEB_SERVICES=ON`、`WEBUI_SERVER=ON`、`WEBDAV_SERVICES=ON` |
| 存储 | `SD_CARD_SERVICE=ON`、`SD_SHARED_SERVICE=ON` |
| 维护 | `UPDATE_SERVICE=ON` |
| 构建目录 | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| 工作目录 | `REPO_ROOT`（主固件工程） |

**值得注意的省略项**（均显式设为 `OFF`）：

| 类别 | 已禁用的选项 |
|---|---|
| UI | `TFT_UI_SERVICE`、`TFT_TOUCH_SERVICE` |
| 蓝牙 | `BT_SERVICE` |
| 扩展串口 | `UART_EXT_SERVICE`、`USB_SERIAL_SERVICE` |
| Socket | `SOCKET_CLIENT_SERVICE`、`SOCKET_SERVER_SERVICE` |
| WebSocket | `WS_SERVER_SERVICE`、`WS_CLIENT_SERVICE` |
| 脚本 | `LUA_INTERPRETER_SERVICE` |
| 通知 | `NOTIFICATIONS_SERVICE` |
| 认证 | `ESP3D_AUTHENTICATION` |
| 摄像头 | `CAMERA_SERVICE` |
| HTTPS | `HTTPS_SERVICE` |

#### `FACTORY_VARIANTS`

空字典 `{}`。FYSETC WiFi Pro **没有工厂应用**——该开发板没有 bootloader 定制、没有恢复菜单，也没有量产前的测试固件。可对比 [`pibot_pendant_v1_0_build_scripts`](pibot_pendant_v1_0_build_scripts.md) 或 [`esp32s3_8048s070c_build_scripts`](esp32s3_8048s070c_build_scripts.md)，它们在主固件之外都带有完整的工厂应用。

---

## 完整构建流程

```mermaid
sequenceDiagram
    participant Dev as 开发者
    participant B1 as build_one.py
    participant CM as common.py
    participant VR as variants.py
    participant IDF as idf.py（ESP-IDF）
    participant FM as flash_mgr.py

    Dev->>B1: python build_one.py 4mb_wifi_generic [--clean|--check]
    B1->>VR: 查找 VARIANTS["4mb_wifi_generic"]
    VR-->>B1: config {name, cmake, cwd, build_dir}

    alt --check
        B1->>CM: check_variant(config)
        CM->>IDF: idf.py reconfigure（仅 CMake）
        IDF-->>CM: 退出码
        CM-->>Dev: OK / FAILED
    else --clean
        B1->>CM: build_variant(config) 使用 --clean
        CM->>CM: clean_build_dir(build_dir)
        CM-->>Dev: 完成
    else 常规构建
        B1->>CM: build_variant(config)
        CM->>CM: _ensure_clean_build_dir（IDF_TARGET 保护）
        CM->>IDF: idf.py -B build_dir <cmake_args> -D PROD_BUILD=ON build
        IDF-->>CM: 退出码
        CM->>IDF: idf.py size（内存报告）
        CM->>FM: flash_mgr.py --variant-dir installer/... --generate
        FM-->>CM: 已写入 JSON 闪存映射表
        CM-->>Dev: OK / FAILED
    end
```

---

## 路径与环境

| 符号 | 值 |
|---|---|
| `SCRIPT_DIR` | `boards/fysetc_wifi_pro/build_scripts/` |
| `BOARD_ROOT` | `boards/fysetc_wifi_pro/` |
| `REPO_ROOT` | 项目根目录（从 `build_scripts/` 向上两级） |
| `BUILD_BASE` | `<REPO_ROOT>/build/` |
| 构建目录 | `<REPO_ROOT>/build/fysetc_4mb_wifi_generic/` |
| 安装程序目录 | `<REPO_ROOT>/installer/FYSETC_WIFI_PRO_4MB_wifi_generic/` |
| `IDF_PATH` | `$IDF_PATH` 环境变量（回退到 `C:\Users\luc\esp\v5.4.3\esp-idf`） |
| `IDF_TARGET` | `esp32`（硬编码；通过 `.idf_target` 标记文件强制指定） |

---

## 已启用的功能集

下图展示了 `4mb_wifi_generic` 变体中哪些固件子系统处于活动状态，以及它们与更广泛的架构模块之间的关系：

```mermaid
graph TB
    subgraph "FYSETC WiFi Pro 固件（4mb_wifi_generic）"
        SER["串口客户端\n（SERIAL_SERVICE）"]
        WIFI["WiFi 协议栈\n（WIFI_SERVICE）"]
        SD["SD 卡\n（SD_CARD_SERVICE\nSD_SHARED_SERVICE）"]
        WEB["Web 服务\n（WEB_SERVICES）"]
        WUI["WebUI 服务器\n（WEBUI_SERVER）"]
        WDA["WebDAV\n（WEBDAV_SERVICES）"]
        MDNS["mDNS\n（MDNS_SERVICE）"]
        SSDP["SSDP\n（SSDP_SERVICE）"]
        TIME["时间服务\n（TIME_SERVICE）"]
        UPD["更新服务\n（UPDATE_SERVICE）"]
        TARGET["TARGET_FW_NONE\n（通用 CNC 主机）"]
    end

    subgraph "已禁用 - 无头板卡"
        direction LR
        D1["TFT_UI / 触摸"]
        D2["BT / BLE"]
        D3["套接字 客户端/服务器"]
        D4["WebSocket 服务器/客户端"]
        D5["Lua / 摄像头 / HTTPS"]
        D6["通知 / 认证"]
    end

    SER -->|"UART ↔ CNC 控制器"| TARGET
    WIFI --> WEB
    WEB --> WUI
    WEB --> WDA
    WEB --> MDNS
    WEB --> SSDP
    WIFI --> TIME
    SD --> WDA
    SD --> UPD
```

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`。
- 此开发板没有屏幕：没有 `ui_resources`，没有 `--build-name`。

---

## 本模块如何融入整体构建系统

各开发板的 `build_scripts/` 模块是构建系统层级中的**叶节点**。顶层编排器是 [`tools_build_scripts`](tools_build_scripts.md)（`build_mgr.py`），它会发现所有开发板的构建脚本并驱动多开发板并行构建。每个开发板的 `build_one.py` 也可以单独调用，用于单一变体的开发构建。

```mermaid
graph TD
    BM["tools/build_scripts/build_mgr.py\n（顶层编排器）"]
    BO["boards/fysetc_wifi_pro/build_scripts/build_one.py\n（本模块）"]
    CM["common.py"]
    VR["variants.py"]
    BSP["fysetc_wifi_pro_bsp\n(board_init.c)"]
    MAIN["主固件\n（main/main.cpp → ESP3DX::begin()）"]

    BM -->|"子进程 / 导入"| BO
    BO --> CM
    BO --> VR
    CM -->|"idf.py build"| MAIN
    MAIN -->|"#include 板级 BSP"| BSP
```

### 相关模块

| 模块 | 关系 |
|---|---|
| [`fysetc_wifi_pro_bsp`](fysetc_wifi_pro_bsp.md) | 配套 BSP（`board_init.c`）；由这些脚本触发编译进固件 |
| [`tools_build_scripts`](tools_build_scripts.md) | 提供 `build_mgr.py`（多开发板编排）和 `flash_mgr.py`（由 `generate_flash_map` 调用） |
| [`Network_&_Web_Services`](Network_and_Web_Services.md) | WiFi、HTTP、WebDAV、mDNS、SSDP 和 Time 模块，构成所编译固件的主体 |
| [`Communication_Transports`](Communication_Transports.md) | `serial_client` 传输层（`SERIAL_SERVICE`），将 WiFi 桥接到 CNC 控制器的 UART |
| [`Core_Platform_&_Infrastructure`](Core_Platform_and_Infrastructure.md) | `ESP3DX`、`ESP3DSettings` 和 `ESP3DValues` —— `idf.py build` 所编译的固件核心 |

---

## 开发者指南

### 前提条件

- 已安装 ESP-IDF v5.4.3 并设置 `IDF_PATH` 环境变量。
- Python 3 位于 `PATH` 中。

### 构建变体

```bash
cd boards/fysetc_wifi_pro/build_scripts

# Full incremental build
python build_one.py 4mb_wifi_generic

# Clean then rebuild
python build_one.py 4mb_wifi_generic --clean
python build_one.py 4mb_wifi_generic

# CMake config validation only (no compilation)
python build_one.py 4mb_wifi_generic --check

# List all available variants
python build_one.py
```

### 刷写

构建成功后，可用于刷写的二进制文件和 JSON 刷写映射表会写入到：

```
installer/FYSETC_WIFI_PRO_4MB_wifi_generic/
```

使用 `tools/flash_scripts/flash_mgr.py` 或基于 Web 的刷写工具将固件烧录到设备中。

### 添加新变体

1. 打开 `variants.py`。
2. 通过调用 `make_variant_args(...)` 并传入所需的 `ON` 开关来定义新配置。
3. 在 `VARIANTS` 中添加一条条目（如果是出厂模式构建，则添加到 `FACTORY_VARIANTS` —— 目前该开发板还没有任何出厂模式构建）。
4. 在 `BUILD_BASE` 下选择一个唯一的 `build_dir` 路径。

```python
VARIANTS = {
    "4mb_wifi_generic": { ... },          # existing
    "4mb_wifi_grbl": {                     # new example
        "name": "4mb_wifi_grbl",
        "cmake": make_variant_args(
            "FYSETC_WIFI_PRO=ON",
            "MEMORY_4_MB=ON",
            "TARGET_FW_GRBL=ON",
            "SERIAL_SERVICE=ON",
            "WIFI_SERVICE=ON",
            "MDNS_SERVICE=ON",
            "WEB_SERVICES=ON",
            "WEBUI_SERVER=ON",
            "SD_CARD_SERVICE=ON",
            "UPDATE_SERVICE=ON",
        ),
        "cwd": REPO_ROOT,
        "build_dir": os.path.join(BUILD_BASE, "fysetc_4mb_wifi_grbl"),
    },
}
```

> **约束提示：** 不要在此开发板上同时启用 `BT_SERVICE` 和 `WIFI_SERVICE` —— ESP32 没有 PSRAM，无法同时支撑两套无线协议栈。强制执行的互斥规则请参见 `cmake/sanity_check.cmake`。

### 通过顶层构建管理器运行

```bash
# From the project root — builds all boards in parallel
python tools/build_scripts/build_mgr.py --jobs=4
```

`build_mgr.py` 会在每个开发板的 `build_scripts/` 目录中查找 `build_one.py` 并将其作为子进程调用，因此该开发板会自动参与构建。
