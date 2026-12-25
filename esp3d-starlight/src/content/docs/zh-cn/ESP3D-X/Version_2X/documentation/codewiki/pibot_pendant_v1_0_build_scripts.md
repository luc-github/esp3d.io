---
title: "pibot_pendant_v1_0_build"
---

# pibot_pendant_v1_0_build

**PiBot CNC Pendant v1.0** 开发板的构建系统脚本。本模块是定义该开发板存在哪些固件配置、如何编译这些配置，以及如何将所有输出产物组装成可直接用于安装程序的目录的唯一权威位置。它用开发板专用逻辑封装了 ESP-IDF 的 `idf.py`：变体标志解析、UI 资源生成、出厂产物注入、用户套件打包以及 flash 映射生成。

---

## 目录

1. [模块位置与文件映射](#1-模块位置与文件映射)
2. [架构概述](#2-架构概述)
3. [变体系统](#3-变体系统)
4. [构建流水线](#4-构建流程)
5. [出厂产物管理](#5-工厂产物管理)
6. [安装程序输出结构](#6-安装包输出结构)
7. [分区布局参考](#7-分区布局参考)
8. [开发板配置常量](#8-开发板配置常量)
9. [工具集成](#9-工具集成)
10. [用法参考](#10-用法参考)
11. [组件关系](#11-组件关系)

---

## 1. 模块位置与文件映射

```
boards/pibot_pendant_v1_0/
├── build_scripts/
│   ├── build_one.py     ← CLI entry point for single-variant builds
│   ├── common.py        ← Build orchestration: pipeline, helpers, naming
│   └── variants.py      ← All variant definitions (flags + paths)
├── board_config.cmake   ← CMake board profile (IDF_TARGET, sdkconfig selection, hw flags)
├── flash_params.json    ← Chip/flash protocol parameters for flash_mgr
├── partitions_4mb.csv   ← Flash partition table for 4 MB builds
├── partitions_8mb.csv   ← Flash partition table for 8 MB builds
├── sdkconfig.<mem>.<radio>  ← Per-radio sdkconfig defaults (applied once at first configure)
├── resources/           ← Board-specific UI resource overrides (boot logo, etc.)
├── Factory/             ← Factory test app (see pibot_pendant_v1_0_factory_app)
└── components/bsp/      ← Board support package (see pibot_pendant_v1_0_bsp)
```

---

## 2. 架构概述

构建模块是一个纯 Python 层，位于开发者与 ESP-IDF 之间。它从不直接编译代码——而是使用正确的标志驱动 `idf.py`，协调构建前与构建后的各个步骤，并确保所有输出都落到正确的安装包目录中。

```mermaid
graph TD
    Dev["开发者 / build_mgr.py"]

    subgraph pibot_pendant_v1_0_build["pibot_pendant_v1_0_build 模块"]
        BO["build_one.py\nmain()"]
        COM["common.py\nbuild_variant()"]
        VAR["variants.py\nVARIANTS / FACTORY_VARIANTS"]
    end

    subgraph ESP_IDF["ESP-IDF 5.4.3"]
        IDF["idf.py build"]
        IDF_RECONF["idf.py reconfigure"]
        IDF_SIZE["idf.py size"]
    end

    subgraph RepoTools["仓库工具"]
        GR["generate_resources.py\nUI resources partition"]
        PKG["package_user_resources_kit.py\nstandalone kit"]
        FM["flash_mgr.py\nflash map JSON"]
    end

    subgraph Outputs["installer/<config_name>/"]
        APP[".bin / .elf\nfirmware"]
        FACT["bootloader_*.bin\npartitions_*.bin\nfactory artifacts"]
        UIRES["ui_resources_*.bin"]
        KIT["ui_resources_kit/"]
        MAP["config_name.json\nflash map"]
        LOG["installer_history.log"]
    end

    Dev -->|"variant name\n--clean / --check"| BO
    BO -->|"配置字典"| COM
    VAR -->|"cmake 标志 + 路径"| COM
    COM -->|"--variant --resolution\n--partition-csv --board-resources"| GR
    COM -->|idf.py -B build_dir + cmake 标志| IDF
    COM -->|idf.py -B build_dir| IDF_SIZE
    COM -->|--variant --manifest| PKG
    COM -->|--variant-dir --generate| FM
    IDF --> APP
    GR --> UIRES
    COM -->|复制出厂产物| FACT
    PKG --> KIT
    FM --> MAP
    COM --> LOG
```

---

## 3. 变体系统

### 3.1 变体结构

每个变体都是一个包含四个键的 Python 字典：

| 键 | 类型 | 说明 |
|-----|------|-------------|
| `name` | `str` | 唯一的变体标识符（同时也是 CLI 参数） |
| `cmake` | `list[str]` | 传递给 `idf.py` 的 `-D flag=value` 参数的扁平列表 |
| `cwd` | `str` | `idf.py` 的工作目录（常规构建为 `REPO_ROOT`，工厂构建为 `FACTORY_DIR`） |
| `build_dir` | `str` | 指向隔离构建目录的绝对路径 |

### 3.2 标志组合 — `make_variant_args()`

`variants.py` 定义了 `ROOT_CMAKE_OPTIONS`：项目可识别的所有 CMake 选项的总列表。`DEFAULT_OFF_CMAKE_ARGS` 由该列表生成，其中每个标志都设为 `OFF`。`make_variant_args(*on_flags)` 会复制该基线，并仅启用列出的标志：

```python
# Result is a clean, deterministic cmake arg list with no stale options
make_variant_args("ESP32_PIBOT_CNC_PENDANT_V1=ON", "MEMORY_8_MB=ON", "WIFI_SERVICE=ON", ...)
# → [..., "-D", "ESP32_PIBOT_CNC_PENDANT_V1=ON", ..., "-D", "MEMORY_8_MB=ON",
#    ..., "-D", "WIFI_SERVICE=ON", ...]
```

这种“默认拒绝、按需允许”的模式可以防止上一次构建遗留的过期标志泄漏到其他变体的配置中。

### 3.3 完整变体矩阵

```mermaid
graph LR
    subgraph MEM4["4 MB 闪存"]
        F4W["4mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F4S["4mb_serial_fluidnc\n仅串口"]
        F4BS["4mb_bt_serial_fluidnc\n蓝牙 SPP"]
        F4BB["4mb_bt_ble_fluidnc\n蓝牙 BLE"]
    end

    subgraph MEM8F["8 MB 闪存 - FluidNC"]
        F8W["8mb_wifi_fluidnc\nWiFi + MDNS + SocketClient"]
        F8S["8mb_serial_fluidnc\n仅串口"]
        F8BS["8mb_bt_serial_fluidnc"]
        F8BB["8mb_bt_ble_fluidnc"]
    end

    subgraph MEM8G["8 MB 闪存 - grbl"]
        G8S["8mb_serial_grbl"]
        G8BS["8mb_bt_serial_grbl"]
        G8BB["8mb_bt_ble_grbl"]
    end

    subgraph MEM8H["8 MB 闪存 - grblHAL"]
        H8W["8mb_wifi_grblhal\n+ MDNS + SocketClient"]
        H8S["8mb_serial_grblhal"]
        H8BS["8mb_bt_serial_grblhal"]
        H8BB["8mb_bt_ble_grblhal"]
    end

    subgraph FAC["工厂版"]
        FAC4["factory_4mb"]
        FAC8["factory_8mb"]
    end
```

#### 各变体类别的功能标志

| 标志 | 4MB WiFi | 4MB 串口 | 4MB BT-SPP | 4MB BT-BLE | 8MB WiFi | 8MB 串口 | 8MB BT |
|------|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `SERIAL_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UART_EXT_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_UI_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `TFT_TOUCH_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `SD_CARD_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `BUZZER_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `UPDATE_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `FACTORY_SERVICE` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `WIFI_SERVICE` | ✓ | — | — | — | ✓ | — | — |
| `MDNS_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `SOCKET_CLIENT_SERVICE` | ✓ | — | — | — | ✓¹ | — | — |
| `BT_SERVICE` | — | — | ✓ | ✓ | — | — | ✓ |
| `BT_SERIAL_SERVICE` | — | — | ✓ | — | — | — | ✓² |
| `BT_BLE_SERVICE` | — | — | — | ✓ | — | — | ✓² |

> ¹ WiFi 变体使用 `SOCKET_CLIENT_SERVICE`（基于 TCP 的 CNC）+ `MDNS_SERVICE`。这与 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) 中描述的“WiFi 作为 CNC 传输通道”模型一致。  
> ² `BT_SERIAL_SERVICE` 与 `BT_BLE_SERVICE` 互斥——绝不能同时为 `ON`。

### 3.4 变体命名约定

安装器的输出目录名由 `build_config_name()` 生成：

```
ESP32_PIBOT_CNC_PENDANT_V1_{MEMORY}{radio}_{firmware}
```

| 组件 | 取值 |
|-----------|--------|
| `{MEMORY}` | `4MB`、`8MB` |
| `{radio}` | `_wifi`、`_serial`、`_bt_serial`、`_bt_ble`、`_bt` |
| `{firmware}` | `fluidnc`、`grblhal`、`grbl` |

示例：

```
ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_4MB_bt_serial_fluidnc
ESP32_PIBOT_CNC_PENDANT_V1_8MB_serial_grblhal
```

**资源变体字符串**（由 `generate_resources.py` 使用）采用更简短的形式：

```
{N}mb_{transport}_{firmware}          e.g.  8mb_wifi_fluidnc
```

出厂变体不生成资源变体字符串——它们不包含 `ui_resources` 分区。

---

## 4. 构建流程

### 4.1 完整流程 —— `build_variant(config)`

```mermaid
flowchart TD
    START([调用了 build_variant]) --> CLEAN{--clean 标志？}
    CLEAN -->|是| WIPE["clean_build_dir\nclean installer_dir\nclean parent build if factory"]
    WIPE --> EXIT0([返回 0])

    CLEAN -->|否| PREP["prepare_build_dir\n_ensure_clean_build_dir: clear if IDF_TARGET changed\nos.makedirs\nwrite .idf_target marker"]

    PREP --> RESGEN["generate_resources\ngenerate_resources.py\n  --variant Nmb_transport_fw\n  --resolution res_320_240\n  --partition-csv partitions_Nmb.csv\n  --out build_dir\n  --board-resources if overrides exist"]

    RESGEN -->|失败| FAIL1([返回非零值])
    RESGEN -->|成功| BUILD["run_cmake_build\nidf.py -B build_dir\n  cmake flags\n  -D PROD_BUILD=ON\n  IDF_TARGET=esp32\n  CMAKE_BUILD_PARALLEL_LEVEL=N"]

    BUILD -->|失败| FAIL2([返回非零值])
    BUILD -->|正常| SIZE["_show_size_report\nidf.py -B build_dir size"]

    SIZE --> FACTCHECK{cwd == REPO_ROOT？\n常规变体？}

    FACTCHECK -->|否 - 工厂变体| OK([返回 0])

    FACTCHECK -->|是| COPYF["copy_factory_artifacts\n查找 ESP3D-FACTORY_4MB 或 _8MB\n若缺失则自动构建工厂变体\n复制 bootloader 和分区 bin 文件\n将 FACTORY 行追加到 installer_history.log"]

    COPYF -->|失败| FAIL3([返回 1])

    COPYF -->|正常| VERIFY["检查 bootloader_mem.bin 是否存在\n打印其大小"]

    VERIFY --> UIRES["_copy_ui_resources_bin\n复制 ui_resources_*.bin\n从 build_dir 到 installer_dir"]

    UIRES --> KIT["_package_user_resources_kit\npackage_user_resources_kit.py\n  --variant --manifest --out\n失败时不视为致命错误"]

    KIT --> LOGF["_log_firmware_artifacts\n将 FIRMWARE 部分追加\n到 installer_history.log"]

    LOGF --> FMAP["generate_flash_map\nflash_mgr.py\n  --variant-dir installer_dir\n  --generate\n  --flash-params flash_params.json"]

    FMAP --> DONE([返回 0])
```

### 4.2 仅检查路径 —— `check_variant(config)`

由 `build_one.py --check` 和 `build_mgr.py --check_*` 使用。仅运行 CMake 配置步骤——不进行编译——因此可以快速校验标志的合法性以及 `sanity_check.cmake` 规则：

```
idf.py -B build_dir [cmake flags] -D PROD_BUILD=ON reconfigure
```

### 4.3 IDF 目标防护 — `prepare_build_dir()`

每个构建目录都会存储一个 `.idf_target` 标记文件。每次调用时，`_ensure_clean_build_dir()` 都会读取该文件，如果其中存储的值与 `EXPECTED_IDF_TARGET`（`"esp32"`）不同，就会清空该目录。这可以防止同一个仓库同时构建 `esp32` 和 `esp32s3` 开发板时发生跨目标污染。

### 4.4 sdkconfig 选择（CMake 端）

`board_config.cmake` 在 CMake 配置阶段选择正确的 sdkconfig 默认文件。该选择**仅执行一次**，即在 `build/<variant>/sdkconfig` 尚不存在时进行，从而保留后续 `menuconfig` 的修改：

```mermaid
graph LR
    MEM{内存？} -->|4MB| M4["_SDK_MEM = 4mb"]
    MEM -->|8MB| M8["_SDK_MEM = 8mb"]
    M4 --> RADIO
    M8 --> RADIO
    RADIO{无线？} -->|仅 BT_SERIAL| BS["sdkconfig.Nmb.bt_serial"]
    RADIO -->|仅 BT_BLE| BB["sdkconfig.Nmb.bt_ble"]
    RADIO -->|两个 BT 标志都启用| BT["sdkconfig.Nmb.bt"]
    RADIO -->|WiFi| WF["sdkconfig.Nmb.wifi"]
    RADIO -->|无| SR["sdkconfig.Nmb.serial"]
```

### 4.5 并行构建

并行编译通过 `CMAKE_BUILD_PARALLEL_LEVEL` 环境变量控制（`idf.py` 没有 `-j` 命令行选项）。通过 `build_mgr.py` 传入 `--jobs=N`：

```bash
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

`common.py` 从 `sys.argv` 中提取 `--jobs=N`，并将该值注入子进程环境。

---

## 5. 工厂产物管理

常规固件版本依赖工厂构建产生的 factory-app 产物（自定义 bootloader 二进制文件、分区表二进制文件）。这些产物由 `copy_factory_artifacts()` 管理。

```mermaid
sequenceDiagram
    participant BV as build_variant()
    participant CAF as copy_factory_artifacts()
    participant FAD as Factory/installer/ESP3D-FACTORY_4or8MB/
    participant FBV as build_variant(factory_4/8mb)
    participant INST as installer/<config_name>/

    BV->>CAF: cmake_args
    CAF->>FAD: _factory_artifacts_complete()\n目录存在且 bootloader_*.bin 存在？
    alt 产物已存在
        CAF->>INST: 复制 bootloader_*.bin、partitions_*.bin、otadata_*.bin
        CAF->>INST: 将 FACTORY 条目追加到 installer_history.log
    else 目录缺失或为空
        CAF->>FBV: _build_missing_factory()
        FBV-->>FAD: 生成产物
        CAF->>INST: 复制产物
    end
```

**完整性检查**：`_factory_artifacts_complete()` 会验证该目录中至少存在一个 `bootloader_*.bin`。CMake 的 `file(MAKE_DIRECTORY)` 在工厂构建失败时可能留下一个空目录——仅凭目录存在并不足够。

工厂安装包的 `size_report.txt` **不会**被复制，以避免覆盖常规变体自己的大小报告。

> 关于工厂应用本身的详细信息，请参见 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)。  
> 关于自定义 bootloader 钩子，请参见 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

---

## 6. 安装包输出结构

常规变体构建成功后，安装包目录是自包含的，可直接用于刷写：

```
installer/
└── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
    ├── bootloader_8MB.bin                                ← FACTORY
    ├── partitions_8MB.bin                                ← FACTORY
    ├── otadata_initial_8MB.bin                           ← FACTORY
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.bin  ← FIRMWARE — main app
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.elf  ← FIRMWARE — debug symbols
    ├── ui_resources_8mb_wifi_fluidnc.bin                 ← FIRMWARE — UI partition image
    ├── ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc.json ← flash map (addresses + files)
    ├── installer_history.log                             ← timestamped audit log
    ├── size_report.txt                                   ← ROM/RAM usage summary
    └── ui_resources_kit/
        ├── README.md                                     ← end-user customisation guide
        ├── build_ui_resources_from_manifest.py           ← standalone builder script
        ├── ui_resources_manifest_8mb_wifi_fluidnc.json   ← source file list + offsets
        └── res_320_240/                                  ← default PNG/font sources
```

`installer_history.log` 在每次构建运行时将每个文件标记为 `FACTORY` 或 `FIRMWARE`，从而生成带时间戳的审计记录，便于诊断部分构建或不匹配的构建。

```mermaid
graph LR
    FA["Factory/installer/\nESP3D-FACTORY_8MB/"]
    BD["build/8mb_wifi_fluidnc/\nidf.py output"]
    GR["generate_resources.py\nui_resources binary"]
    PKG["package_user_resources_kit.py\nui_resources_kit/"]
    FM["flash_mgr.py\nflash map JSON"]

    FA -->|"copy_factory_artifacts"| INST
    BD -->|"cmake 构建后步骤"| INST
    GR -->|"_copy_ui_resources_bin"| INST
    PKG -->|"_package_user_resources_kit"| INST
    FM -->|"generate_flash_map"| INST

    INST["installer/\nESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/"]
```

---

## 7. 分区布局参考

两种布局都使用自定义 bootloader，需要 `CONFIG_PARTITION_TABLE_OFFSET=0xC000`（44 KB bootloader，而 ESP-IDF 默认为 32 KB）。`ui_resources` 分区（自定义子类型 `0x42`）是 UI 资源存储区——参见 [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

### 4 MB 布局——单个 OTA 槽位

| 分区 | 类型 | 偏移 | 大小 | 说明 |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | 基于 NVS 的设置（`ESP3DSettings`） |
| `otadata` | data/ota | `0x10000` | 8 KB | OTA 槽位选择器 |
| `app0` | app/ota_0 | `0x20000` | 2,560 KB | 单个 app 槽位——OTA 就地覆盖 |
| `ui_resources` | data/`0x42` | `0x2A0000` | 256 KB | UI 图标、字体、主题颜色、语言包、声音 |
| `flashfs` | data/spiffs | `0x2E0000` | 768 KB | LittleFS 用户文件存储 |
| *(factory)* | app/factory | `0x3A0000` | 384 KB | 在 CSV 中被注释掉；出厂镜像刷写到该位置 |

### 8 MB 布局——双 OTA（A/B）

| 分区 | 类型 | 偏移 | 大小 | 说明 |
|-----------|------|--------|------|-------|
| `nvs` | data/nvs | `0xD000` | 12 KB | 基于 NVS 的设置 |
| `otadata` | data/ota | `0x10000` | 8 KB | OTA 槽位选择器 |
| `app0` | app/ota_0 | `0x20000` | 3,072 KB | OTA 槽位 A |
| `app1` | app/ota_1 | `0x320000` | 3,072 KB | OTA 槽位 B |
| `ui_resources` | data/`0x42` | `0x620000` | 256 KB | UI 图标、字体、主题颜色、语言包、声音 |
| `flashfs` | data/spiffs | `0x660000` | 1,152 KB | LittleFS 用户文件存储 |
| *(factory)* | app/factory | `0x780000` | 512 KB | 在 CSV 中被注释掉；出厂镜像刷写到该位置 |

> **4 MB 与 8 MB 对比**：4 MB 布局只有一个 app 槽位——OTA 就地覆盖它。8 MB 布局增加了一个完整的 `app1` 槽位，以实现真正的原子化 A/B OTA。两者都为 `ui_resources` 分配 256 KB（布局于 2026-10-21 重新设计；预计会有完整的 `ui_resources`，因为字体槽位会吸收剩余空间）。两个 CSV 中 factory 分区行都被注释掉了：factory app 位于 flash 末端、分区表之外。

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退使用 `build_config_name()`。
- `build_config_name()`（不带日志后缀）作为 `--build-name` 传给 `generate_resources.py`（构建尾注，参见 [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md)）；`copy_factory_artifacts(cmake_args, build_dir)` 使用 CMake 的安装程序名称。

---

## 8. 开发板配置常量

定义在 `common.py` 和 `board_config.cmake` 中：

| 常量 | 值 | 设置位置 |
|----------|-------|-----------|
| `EXPECTED_IDF_TARGET` | `esp32` | `common.py` |
| `RESOLUTION` | `res_320_240` | `common.py` → `board_config.cmake` |
| `IDF_PATH` 默认值 | `C:\Users\luc\esp\v5.4.3\esp-idf` | `common.py`（通过 `IDF_PATH` 环境变量覆盖） |
| `TFT_TARGET` | `ESP32_PIBOT_CNC_PENDANT_V1` | `board_config.cmake` |
| `DEFAULT_ORIENTATION` | `PORTRAIT` | `board_config.cmake` |
| `DYNAMIC_ROTATION_FEATURE` | `OFF` | `board_config.cmake` |
| `FIXED_UI` | `ON` | `board_config.cmake` |
| `HARDWARE_BUTTONS` | `ON` | `board_config.cmake` |
| `HARDWARE_ENCODER` | `ON` | `board_config.cmake` |
| `HARDWARE_SWITCH` | `ON` | `board_config.cmake` |
| `HARDWARE_POTENTIOMETER` | `ON` | `board_config.cmake` |
| `TFT_BRIGHTNESS_CONTROL` | `ON` | `board_config.cmake` |
| `SHOW_MENU_FACTORY` | `OFF` | `board_config.cmake` |
| `ESP3D_HOSTNAME` | `PIBOT-CNC-PENDANT` | `board_config.cmake` |
| `ESP3D_FALLBACK_MODE` | `1`（失败时保持在 WiFi STA） | `board_config.cmake` |
| Flash 芯片 | `esp32`, `dio`, `80 MHz` | `flash_params.json` |

**为什么 `FIXED_UI=ON`？**  
物理按钮、编码器、选择开关和电位计都固定在 PCB 外壳上的特定位置。与仅支持触摸、可自由旋转 UI 布局的开发板不同，屏幕上的虚拟控件必须与物理控件的位置一一对应，因此禁用了运行时方向切换。

**为什么 `SHOW_MENU_FACTORY=OFF`？**  
出厂模式可通过 `[ESP400]FACTORY` 命令和长按物理 boot 按钮进入。其他开发板所依赖的屏幕上的设置菜单项在这里是多余的，因此被隐藏。

**为什么 `ESP3D_FALLBACK_MODE=1`？**  
当 WiFi STA 连接失败时，开发板会保持在 `wifi_sta` 模式，而不是回退到 AP 模式。这让用户可以通过连接状态屏幕手动重新连接——对于始终处于机器自身网络范围内的手持控制器来说很合适。

---

## 9. 工具集成

### 9.1 `generate_resources.py`

在 `idf.py build` **之前**调用，以便固件编译时 `ui_resources` 分区二进制文件和 `esp3d_ui_offsets.h` 头文件已经可用。这保证了编译出的固件的偏移常量始终与要刷写的分区相匹配。

```bash
generate_resources.py
  --variant       8mb_wifi_fluidnc
  --resolution    res_320_240
  --partition-csv boards/pibot_pendant_v1_0/partitions_8mb.csv
  --out           build/8mb_wifi_fluidnc/
  [--board-resources  boards/pibot_pendant_v1_0/resources/]  # only when dir exists
```

`--board-resources` 标志在共享的 `resources/` 默认资源之上叠加针对特定开发板的覆盖内容（PiBot 品牌启动画面，每个固件目标各一份）。覆盖机制详见 [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

### 9.2 `package_user_resources_kit.py`

组装一个自包含的工具包，最终用户无需克隆完整仓库即可自定义图标、字体或主题颜色，并通过 SD 卡重新构建 `ui_resources` 分区。

```bash
package_user_resources_kit.py
  --variant   8mb_wifi_fluidnc
  --manifest  build/8mb_wifi_fluidnc/ui_resources_manifest_8mb_wifi_fluidnc.json
  --out       installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ui_resources_kit/
```

失败**并非致命错误**——构建会记录 `WARN` 日志并继续执行。

### 9.3 `flash_mgr.py`

生成 `<config_name>.json`，描述完整的刷写映射（地址 + 二进制文件路径）。该文件由 Web 安装程序和 `flash_mgr.py --flash` 使用。

```bash
flash_mgr.py
  --variant-dir  installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/
  --generate
  --flash-params boards/pibot_pendant_v1_0/flash_params.json
```

### 9.4 `build_mgr.py`

仓库级构建管理器（`tools/build_scripts/build_mgr.py`）通过扫描 `boards/*/build_scripts/variants.py` 自动发现本模块，并将单个变体的构建委托给 `build_one.py`。多变量体或多开发板的批量操作请使用 `build_mgr.py`；针对单个变体的定向构建请使用 `build_one.py`。

---

## 10. 用法参考

### 构建单个变体

```bash
# Activate the ESP-IDF environment first
. $IDF_PATH/export.sh           # Linux/macOS
# $IDF_PATH/export.ps1          # Windows PowerShell

cd boards/pibot_pendant_v1_0/build_scripts

# Build one variant
python build_one.py 8mb_wifi_fluidnc

# Build with a fresh build directory
python build_one.py 8mb_wifi_fluidnc --clean

# Validate cmake flags only (no compilation)
python build_one.py 8mb_wifi_fluidnc --check

# List all available variants
python build_one.py
```

### 通过 `build_mgr.py` 构建

```bash
# Build all variants for this board
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0

# Build a specific variant (board-qualified to avoid ambiguity)
python tools/build_scripts/build_mgr.py --build_variant pibot_pendant_v1_0/8mb_wifi_fluidnc

# Check all pibot variants — cmake configure only, fast
python tools/build_scripts/build_mgr.py --check_board pibot_pendant_v1_0

# Clean all pibot build + installer directories
python tools/build_scripts/build_mgr.py --clean_board pibot_pendant_v1_0

# Parallel build with 8 threads
python tools/build_scripts/build_mgr.py --build_board pibot_pendant_v1_0 --jobs=8
```

### 刷写

```bash
# Full flash via flash map (factory + firmware + ui_resources)
python tools/flash_scripts/flash_mgr.py \
  --variant-dir installer/ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc/ \
  --port /dev/ttyUSB0

# Flash factory app only
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash complete image (factory + firmware) in one step
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

### 开发构建（详细日志）

添加 `--dev` 以跳过 `PROD_BUILD=ON` cmake 标志，使固件中保持启用详细日志：

```bash
python build_one.py 8mb_serial_grblhal --dev
```

### 覆盖 IDF 路径

```bash
export IDF_PATH=/opt/esp-idf-v5.4.3
python build_one.py 8mb_wifi_fluidnc
```

---

## 11. 组件关系

本构建模块位于多个同级模块的交汇处。它使用来自工厂子模块的产物，并驱动 BSP 和主固件的编译。

```mermaid
graph TB
    subgraph BUILD["pibot_pendant_v1_0_build（本模块）"]
        BS["build_scripts\nbuild_one.py · common.py · variants.py"]
    end

    subgraph BOARD["板级支持"]
        BSP["pibot_pendant_v1_0_bsp\nboard_init.c · control_event.h\ncontrol_types.c · esp3d_snapshot.h\n编码器 / 按键 / 触摸 / 开关 / 电位器 / LVGL 初始化"]
    end

    subgraph FACTORY["Factory 子模块"]
        FACT["pibot_pendant_v1_0_factory_app\nFactory/main\nil9341 · touch · buttons\nbuzzer · sdcard · gfx · encoder"]
        BOOT["pibot_pendant_v1_0_bootloader\nFactory/custom_bootloader/hooks.c\nOTA 备份 · 蜂鸣器提示音\n物理按键检测"]
    end

    subgraph TOOLS["仓库级工具"]
        BMGR["tools/build_scripts/build_mgr.py\n多板编排"]
        GENR["tools/build_scripts/generate_resources.py\nUI 分区二进制"]
        PKGR["tools/build_scripts/package_user_resources_kit.py\n独立用户资源包"]
        FMGR["tools/flash_scripts/flash_mgr.py\n烧录映射 + 烧录"]
    end

    subgraph MAIN["主固件"]
        MAINF["main\nentry_point · core_application\nui_core · cnc_shared_screens\nfluidnc_screens · grbl_screens · grblhal_screens"]
    end

    BMGR -->|"--build_board / --build_variant"| BS
    BS -->|"idf.py compiles"| BSP
    BS -->|"idf.py compiles"| MAINF
    BS -->|"构建 factory_4/8mb 变体"| FACT
    BS -->|"构建 factory_4/8mb 变体"| BOOT
    BS -->|"调用预构建"| GENR
    BS -->|"调用构建后处理"| PKGR
    BS -->|"调用构建后处理"| FMGR
    BOOT -.->|"bootloader_*.bin 产物"| BS
    FACT -.->|"factory 应用产物"| BS
```

### 交叉引用

| 相关模块 | 文档 | 关系 |
|---------------|---------------|--------------|
| `pibot_pendant_v1_0_bsp` | [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | BSP 组件（编码器、按键、开关、电位器、LVGL 初始化、触摸），由本构建模块编译进固件 |
| `pibot_pendant_v1_0_factory_app` | [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 由 `factory_4mb`/`factory_8mb` 变体构建的工厂测试应用；其 bootloader 产物会自动注入到常规变体中 |
| `pibot_pendant_v1_0_bootloader` | [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自定义 bootloader 钩子：`backup_and_erase_otadata`、蜂鸣器确认提示音、启动时的物理按键检测 |
| `build_system` | [build_system.md](tools_build_scripts.md) | 所有开发板共用的同一套三文件模式（`build_one.py`、`common.py`、`variants.py`）；pibot 增加了特有步骤（物理输入标志、板级资源覆盖、工厂自动重建保护） |
| `factory_tools` | [factory_tools.md](factory_tools.md) | `Factory/tools/` 中的 `flash_all.py` 与 `flash_factory.py` —— 用于直接烧录芯片的底层刷写脚本，绕过 `flash_mgr` |
| UI 资源 | [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 分区在构建前生成；板级覆盖位于 `boards/pibot_pendant_v1_0/resources/`（按固件目标区分的 PiBot 启动 logo） |
| 功能矩阵 | [features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 记录 WiFi 作为 CNC 传输通道与 WiFi 作为远程控制的区别；pibot 的 WiFi 变体使用 `SOCKET_CLIENT_SERVICE=ON`（CNC over TCP） |
| 内存限制 | [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 无 PSRAM 的 ESP32；由此产生仅支持 4 MB FluidNC 的限制 |
