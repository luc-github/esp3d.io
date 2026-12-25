---
title: "ESP32_C3_BARE 开发板模块"
---

# ESP32_C3_BARE 开发板模块

**ESP32_C3_BARE** 开发板支持模块为基于 ESP32-C3 的最小化 WiFi 转串口桥接方案提供构建脚本、BSP 定义和硬件配置。与本仓库中带显示屏的开发板（参见 [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) 或 [esp32_3248s035r.md](esp32_3248s035r.md)）不同，该开发板是**无头（headless）**的：它不带 TFT、不带触摸控制器，也没有 LVGL 界面。它唯一的用途，就是通过 UART 把 CNC 控制器（Grbl / grblHAL / FluidNC）桥接到经 WiFi 连接的远程 Web 界面客户端。

---

## 目录

1. [用途与范围](#1-用途与范围)
2. [硬件概况](#2-硬件配置)
3. [模块架构](#3-模块架构)
4. [BSP 组件](#4-bsp-组件)
5. [构建系统](#5-构建系统)
6. [构建变体](#6-构建变体)
7. [Flash 布局](#7-闪存布局)
8. [FreeRTOS 任务映射](#8-freertos-任务映射)
9. [功能限制](#9-功能约束)
10. [构建流程](#10-构建流程)
11. [与其他开发板的能力对比](#11-与其他开发板的能力对比)
12. [相关文档](#12-相关文档)

---

## 1. 用途与范围

ESP32-C3-BARE 在运行 Web 界面的主机 PC 与通过 UART 串口连接的 CNC 机器之间充当**无头 WiFi 桥接器**。该架构刻意做到极简：

- **WiFi** → 提供内嵌 Web 界面，处理 HTTP + WebSocket、mDNS、SSDP 和 OTA 更新。
- **串口（UART0）** → 将 GCode 命令转发给 CNC 控制器，并把响应回传。

不存在任何形式的本地用户界面。所有用户交互都通过浏览器远程完成。

```mermaid
graph LR
    PC["PC / 浏览器\n(Web 界面)"]
    C3["ESP32-C3-BARE\n(WiFi 桥接)"]
    CNC["CNC 控制器\n(Grbl / grblHAL / FluidNC)"]

    PC <-->|"HTTP / WebSocket\n(WiFi 802.11)"| C3
    C3 <-->|"UART0(串口)\nTX=GPIO21 RX=GPIO20\n115200 波特率"| CNC
```

---

## 2. 硬件配置

| 属性 | 值 |
|---|---|
| SoC | ESP32-C3（单核 RISC-V，160 MHz） |
| 闪存 | 4 MB（DIO，80 MHz） |
| PSRAM | 无 |
| 屏幕 | 无（无头模式） |
| 触摸 | 无 |
| 蓝牙 | 未使用（仅 WiFi 版本） |
| USB | 仅 USB-JTAG/CDC（无 USB OTG） |
| UART（CNC） | UART0 — TX：GPIO21，RX：GPIO20 |
| UART 波特率 | 115200、8N1、无流控 |
| SD 卡 | 通过多路复用器接 SPI — **引脚待定，实现推迟** |
| 开发板主机名 | `ESP32-C3-BARE` |
| WiFi 回退 | 模式 1（连接失败时保持在 STA） |
| 开发板名称字符串 | `"ESP32-C3-BARE"` |
| 开发板版本 | `"v1.0"` |

---

## 3. 模块架构

### 3.1 仓库目录结构

```
boards/ESP32_C3_BARE/
├── board_config.cmake          # IDF_TARGET, sdkconfig selection, feature overrides
├── flash_params.json           # esptool flash parameters (chip, mode, freq, reset)
├── partitions_4mb.csv          # Single-OTA partition table for 4MB flash
├── sdkconfig.4mb.wifi          # Default sdkconfig for 4MB WiFi build
├── build_scripts/
│   ├── build_one.py            # CLI entry-point: build or check a single variant
│   ├── common.py               # Shared build helpers: build_variant, check_variant
│   └── variants.py             # Variant definitions and make_variant_args()
└── components/
    └── bsp/
        ├── CMakeLists.txt      # BSP IDF component registration
        ├── board_config.h      # Pin assignments and hardware constants
        ├── board_init.h / .c   # board_init(), board_get_name(), board_get_version()
        ├── serial_def.h        # Extern declaration of esp3dSerialConfig
        ├── sd_def.h            # SD card config (SPI via multiplexer, pins NC)
        └── tasks_def.h         # FreeRTOS task sizes, priorities, and buffer sizes
```

### 3.2 组件关系

```mermaid
graph TD
    subgraph Build_Scripts["构建脚本"]
        B1["build_one.py\nmain()"]
        B2["common.py\nbuild_variant()\ncheck_variant()"]
        B3["variants.py\nmake_variant_args()\nVARIANTS{}"]
        B1 --> B2
        B1 --> B3
        B2 --> B3
    end

    subgraph BSP["BSP 组件（components/bsp/）"]
        H1["board_config.h\nPin defs, UART params"]
        H2["tasks_def.h\nStack sizes, priorities"]
        H3["board_init.c\nboard_init()"]
        H4["serial_def.h\nesp3dSerialConfig"]
        H5["sd_def.h\nesp3dSdConfig"]
        H3 --> H1
        H4 --> H1
        H4 --> H2
        H5 --> H1
    end

    subgraph Config["板级配置"]
        C1["board_config.cmake\nIDF_TARGET, sdkconfig,\nforced-OFF features"]
        C2["sdkconfig.4mb.wifi\nCPU、WiFi、HTTP、RTOS\n默认值"]
        C3["partitions_4mb.csv\nFlash 布局"]
        C4["flash_params.json\nDIO 80MHz esp32c3"]
        C1 --> C2
        C1 --> C3
    end

    Build_Scripts -->|"调用 idf.py 并传入\nCMake -D 标志"| Config
    Config -->|"加载 BSP 头文件路径"| BSP
    BSP -->|"被……使用"| CORE["核心平台\n（esp3d_core、serial_client、\nnetwork、http_service）"]
```

---

## 4. BSP 组件

该开发板的 BSP 有意保持极简——没有显示屏、没有触摸控制器、没有编码器，也没有出厂恢复应用程序。

### 4.1 `board_init.c`

```c
esp_err_t board_init(void)       // logs board name and returns ESP_OK
const char* board_get_name()     // returns "ESP32-C3-BARE"
const char* board_get_version()  // returns "v1.0"
```

与带显示屏的开发板（会调用 `init_lvgl()`、`init_touch_controller()`、`lvgl_flush_cb()` 等）相比，本 BSP 在启动时不做任何外设初始化。固件所需的全部硬件（UART、WiFi、HTTP 协议栈）都由核心平台中相应的模块完成初始化。

### 4.2 `board_config.h` — 引脚分配

| 常量 | 值 | 说明 |
|---|---|---|
| `UART_TX_PIN` | `GPIO_NUM_21` | UART0 TX → CNC RX |
| `UART_RX_PIN` | `GPIO_NUM_20` | UART0 RX ← CNC TX |
| `UART_BAUD_RATE_BPS` | `115200` | 默认 CNC 波特率 |
| `UART_PORT_IDX` | `UART_NUM_0` | 硬件 UART 端口 |
| `UART_RX_BUFFER_SIZE` | `512` | UART RX 环形缓冲区 |
| `UART_RX_FLUSH_TIMEOUT` | `1500` ms | 空闲清空超时 |
| `SD_MISO/MOSI/CLK/CS` | `GPIO_NUM_NC` | **未连接——SD 已延后** |
| `SD_SPI_FREQ_KHZ` | `4000` | 实现 SD 时的 SPI 频率 |

### 4.3 `tasks_def.h` — FreeRTOS 任务规模设定

由于 ESP32-C3 是**单核**的，所有任务都使用 Core 0。这里不存在双核开发板（Xtensa / ESP32-S3）上那样的 Core 1 / Core 0 划分。

完整表格请参见 [§8 FreeRTOS 任务映射](#8-freertos-任务映射)。

### 4.4 `sd_def.h` — SD 卡（已延后）

SD 卡通过多路复用器使用 SPI。目前四个 SPI 引脚均为 `GPIO_NUM_NC`。配置结构体 `esp3dSdConfig` 已存在且类型正确，但硬件尚未接线。在确定多路复用器设计并分配引脚之前，请勿启用 `SD_CARD_SERVICE`。

### 4.5 CMake 依赖

BSP 组件声明了以下 IDF 组件依赖：

```
esp_timer  |  esp3d_log  |  nvs_flash  |  driver  |  esp3d_activity_manager
```

不存在 LVGL、显示驱动和触摸驱动的依赖。

---

## 5. 构建系统

### 5.1 脚本职责

| 脚本 | 职责 |
|---|---|
| `build_one.py` | CLI 入口：解析变体名称和标志，分派到 `build_variant()` 或 `check_variant()` |
| `common.py` | 底层构建引擎：调用 `idf.py`，强制 `IDF_TARGET=esp32c3`，管理构建目录，生成 flash map |
| `variants.py` | 数据层：定义 `VARIANTS` 字典和 `make_variant_args()` 工厂 |

### 5.2 `make_variant_args()` 模式

首先把 `ROOT_CMAKE_OPTIONS` 中列出的所有 CMake 选项设为 `OFF`，然后再把各个变体特有的标志切换为 `ON`。这种先白名单、后启用的显式模式可以防止过期或继承来的 CMake 缓存值激活非预期的特性。

```python
DEFAULT_OFF_CMAKE_ARGS = ["-D", "OPTION_A=OFF", "-D", "OPTION_B=OFF", ...]

def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()
    for flag in on_flags:          # e.g. "WIFI_SERVICE=ON"
        args.extend(["-D", flag])
    return args
```

### 5.3 构建流程

```mermaid
flowchart TD
    CLI["python build_one.py\n<variant> [--clean] [--check]"]
    PARSE["解析变体名称\n来自 VARIANTS + FACTORY_VARIANTS"]
    CHECK{"--check 标志？"}
    CLEAN{"--clean 标志？"}
    RM["删除构建目录\n和安装目录"]
    RECONF["idf.py reconfigure\n（仅 CMake 配置）"]
    BUILD["idf.py build\n（强制 IDF_TARGET=esp32c3）"]
    SIZE["idf.py size\n（打印大小报告）"]
    MAP["generate_flash_map()\n→ installer/<config>/<config>.json"]
    OK["退出码 0 - 成功"]
    FAIL["退出码非零 - 失败"]

    CLI --> PARSE --> CHECK
    CHECK -->|是| RECONF
    CHECK -->|否| CLEAN
    CLEAN -->|是| RM --> OK
    CLEAN -->|否| BUILD
    RECONF -->|"rc == 0"| OK
    RECONF -->|"rc != 0"| FAIL
    BUILD -->|"rc != 0"| FAIL
    BUILD -->|"rc == 0"| SIZE --> MAP --> OK
```

### 5.4 IDF 目标强制约束

`common.py` 会在构建目录中写入一个 `.idf_target` 标记文件。下次调用时，如果缓存的目标与 `"esp32c3"` 不同，则会在重新配置之前**删除**整个构建目录。这可以防止跨目标的 CMake 缓存出现难以察觉的损坏。

```python
EXPECTED_IDF_TARGET = "esp32c3"

def _ensure_clean_build_dir(build_dir):
    marker = os.path.join(build_dir, ".idf_target")
    if os.path.isdir(build_dir):
        cached = open(marker).read().strip() if os.path.isfile(marker) else None
        if cached != EXPECTED_IDF_TARGET:
            shutil.rmtree(build_dir)   # wipe stale build
```

### 5.5 生产构建与开发构建

| 标志 | 作用 |
|---|---|
| *（默认）* | 自动注入 `PROD_BUILD=ON` |
| 向脚本传入 `--dev` | 不添加 `PROD_BUILD` —— 调试日志和断言处于激活状态 |

### 5.6 并行构建支持

`--jobs=N` 参数通过 `CMAKE_BUILD_PARALLEL_LEVEL` 转发（而不是通过 `idf.py -j`，该方式不受支持）。`build_mgr.py` 在编排多开发板并行构建时会向下传递该参数（参见 [tools_build_scripts.md](tools_build_scripts.md)）。

### 5.7 输出目录

```
<repo_root>/
├── build/
│   ├── c3_4mb_wifi_grblhal/     ← idf.py build output
│   ├── c3_4mb_wifi_grbl/
│   └── c3_4mb_wifi_fluidnc/
└── installer/
    └── ESP32_C3_BARE_4MB_wifi_<firmware>/
        └── ESP32_C3_BARE_4MB_wifi_<firmware>.json   ← flash map
```

---

## 6. 构建变体

该开发板**没有出厂变体**（`FACTORY_VARIANTS = {}`）。它没有自定义引导程序，没有出厂恢复应用程序，启动时也没有 OTA 数据备份/恢复机制——而这些在 `pibot_pendant_v1_0` 这类完整手持控制器开发板上都是齐备的。

### 6.1 变体参考

| 变体名称 | CNC 固件 | WiFi | 串口 | mDNS | SSDP | WebUI | 时间 | 更新 | 构建目录 |
|---|---|---|---|---|---|---|---|---|---|
| `4mb_wifi_grblhal` | grblHAL | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grblhal` |
| `4mb_wifi_grbl` | Grbl | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_grbl` |
| `4mb_wifi_fluidnc` | FluidNC | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_fluidnc` |
| `4mb_wifi_marlin` | Marlin（a14 基础工作） | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | `build/c3_4mb_wifi_marlin` |

这四个变体共享完全相同的功能特性——唯一的区别是 `TARGET_FW_*` 标志，它决定编译进固件的是哪一个 CNC 响应解析器以及哪一套 GCode 流控逻辑。关于解析器层面的差异，请参阅 [cnc_grbl.md](cnc_grbl.md)、[cnc_grblhal.md](cnc_grblhal.md) 和 [cnc_fluidnc.md](cnc_fluidnc.md)。

### 6.2 已启用的功能特性（所有变体）

```mermaid
graph LR
    subgraph ON["始终开启"]
        WIFI["WIFI_SERVICE"]
        SER["SERIAL_SERVICE"]
        WEB["WEB_SERVICES\n+ WEBUI_SERVER"]
        MDNS["MDNS_SERVICE"]
        SSDP["SSDP_SERVICE"]
        TIME["TIME_SERVICE"]
        UPD["UPDATE_SERVICE"]
    end

    subgraph OFF["始终关闭（板卡限制）"]
        HTTPS["HTTPS_SERVICE\n（无 PSRAM）"]
        USB["USB_SERIAL_SERVICE\n（无 OTG）"]
        TFT["TFT_UI_SERVICE\n（无显示屏）"]
        BT["BT_SERVICE"]
        SD["SD_CARD_SERVICE\n(pins TBD)"]
    end
```

---

**a14：** 安装器目录名来自 CMake（`installer_config_name(cmake_args, build_dir)` 会读取 `<build_dir>/build_config_name.txt`，该文件带有 `_LOG_<LEVEL>` 后缀；若不存在则回退到 `build_config_name()`）。该开发板没有屏幕，因此没有 `ui_resources`，也没有 `--build-name`。

## 7. 闪存布局

分区方案采用**单个 OTA 槽位**，没有 `ota_1` 分区，以冗余更新的安全性为代价，换取更大的应用分区，以及一个用于存放 WebUI 资源和用户文件的大容量 SPIFFS 分区。

```
4MB Flash (0x000000 – 0x3FFFFF)
┌─────────────────────────────────────────────────────────────────┐
│ 0x0000  – 0x8FFF  │  Bootloader + Partition Table  (36 KB)      │
├─────────────────────────────────────────────────────────────────┤
│ 0x9000  – 0xBFFF  │  nvs          (12 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0xC000  – 0xDFFF  │  otadata      ( 8 KB)                       │
├─────────────────────────────────────────────────────────────────┤
│ 0x10000 – 0x1CFFF │  app0 / ota_0  (1.75 MB)  ← firmware image │
├─────────────────────────────────────────────────────────────────┤
│ 0x1D0000– 0x3FFFFF│  flashfs (SPIFFS)  (2.1875 MB) ← WebUI     │
└─────────────────────────────────────────────────────────────────┘
```

> **注意：** 没有 `ota_1` 分区。OTA 更新会直接覆盖 `ota_0`。如果更新过程中断，设备可能无法启动，直到通过 USB 重新刷写固件为止。

### 闪存参数（`flash_params.json`）

| 参数 | 值 |
|---|---|
| chip | `esp32c3` |
| flash_mode | `dio` |
| flash_freq | `80m` |
| before | `default_reset` |
| after | `hard_reset` |

---

## 8. FreeRTOS 任务映射

ESP32-C3 为**单核**——所有任务都固定绑定在 Core 0 上。没有 LVGL 任务（Core 1），没有 UI 渲染任务，也没有显示刷新中断。其调度模型比双核开发板更简单。

```mermaid
graph TD
    subgraph Core0["核心 0 - 所有任务"]
        T1["网络任务（tftNetwork）\n栈：4096 B | 优先级：0"]
        T2["数据流任务（tftStream）\n栈：8192 B | 优先级：0"]
        T3["UART 接收（esp3d_serial_rx_task）\n栈：4096 B | 优先级：10"]
        T4["GCode 主机（esp3d_gcode_host_task）\n栈：4096 B | 优先级：14"]
        T5["Socket 接收（esp3d_socket_rx_task）\n栈：4096 B | 优先级：5"]
        T6["WS 接收 / WS 客户端\n栈：4096-8192 B | 优先级：5"]
        T7["渲染接收\n栈：4096 B | 优先级：5"]
        T8["HTTP 守护进程（httpd）\n栈：6144 B"]
        T9["临时任务：wifi_scan、server_scan\n栈：4096 B | 优先级：1"]
    end
```

### 任务大小参考

| 任务 | 栈 | 优先级 | 核心 |
|---|---|---|---|
| 网络（`tftNetwork`） | 4096 B | 0 | 0 |
| 流（`tftStream`） | 8192 B | 0 | 0 |
| UART RX | 4096 B | 10 | 0 |
| GCode 主机 | 4096 B | 14 | 0 |
| Socket RX | 4096 B | 5 | 0 |
| WS RX | 4096 B | 5 | 0 |
| WS 客户端 | 8192 B | 5 | 0 |
| 渲染 RX | 4096 B | 5 | 0 |
| HTTP 守护进程 | 6144 B | — | 0 |
| wifi_scan / server_scan | 4096 B | 1 | 0 |

**块大小：** `STREAM_CHUNK_SIZE = 1024 B`（无 PSRAM；在配备 PSRAM 的开发板上会增大）。

**HTTP 限制（无 PSRAM）：**

| 常量 | 值 |
|---|---|
| `ESP3D_HTTP_MAX_OPEN_SOCKETS` | 4 |
| `ESP3D_HTTP_BACKLOG` | 4 |
| `ESP3D_HTTP_STACK_SIZE` | 6144 B |
| `ESP3D_HTTP_UPLOAD_READ_SIZE` | 256 B |
| `ESP3D_HTTP_UPLOAD_WRITE_SIZE` | 256 B |
| `ESP3D_HTTP_HEADER_MAX_LEN` | 300 B |

---

## 9. 功能约束

以下功能会被 `board_config.cmake` **永久禁用**，无论调用方传入什么 CMake 标志：

| 功能标志 | 强制关闭的原因 |
|---|---|
| `HTTPS_SERVICE` | TLS 缓冲区（约 50 KB/连接）需要 PSRAM——C3 没有 PSRAM |
| `USB_SERIAL_SERVICE` | ESP32-C3 只有 USB-JTAG/CDC；没有 USB OTG 外设 |
| `TFT_UI_SERVICE` | 该开发板没有显示硬件 |

以下功能**在所有变体定义中都不存在**（因未列出而关闭）：

| 功能 | 说明 |
|---|---|
| `BT_SERVICE` | 未使用；在 RAM 受限的情况下，C3 上 WiFi 与 BT 互斥 |
| `SD_CARD_SERVICE` | SD 硬件尚未接线（见 [§4.4](#44-sd_defh--sd-卡已延后)） |
| `LUA_INTERPRETER_SERVICE` | 无头桥接不需要 |
| `SOCKET_CLIENT_SERVICE` | 不适用——WiFi 是*远程*链路，而不是 *CNC* 链路 |
| `WS_CLIENT_SERVICE` | 不需要 |
| `NOTIFICATIONS_SERVICE` | 不需要 |
| `CAMERA_SERVICE` | 没有摄像头硬件 |

有关系统级约束表（WiFi 与 BT、SOCKET_CLIENT 与 WEB_SERVICES 等），请参阅 [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md)。

---

## 10. 构建流程

### 10.1 前提条件

- 已安装 ESP-IDF v5.4.3 并已 source（或已设置 `IDF_PATH` 环境变量）。
- 系统路径中可用 Python 3.x。

### 10.2 构建单个变体

```bash
# From the board's build_scripts directory:
python build_one.py 4mb_wifi_grblhal
python build_one.py 4mb_wifi_grbl
python build_one.py 4mb_wifi_fluidnc

# Clean build (remove build dir, then exit — no compilation):
python build_one.py 4mb_wifi_fluidnc --clean

# Config check only (CMake reconfigure, no compilation):
python build_one.py 4mb_wifi_grblhal --check

# Development build (PROD_BUILD=OFF, debug logging active):
python build_one.py 4mb_wifi_grbl --dev

# With parallel jobs (passed as CMAKE_BUILD_PARALLEL_LEVEL):
python build_one.py 4mb_wifi_grblhal --jobs=8
```

### 10.3 通过 Build Manager 构建

```bash
# From repo root — build all variants across all boards:
python tools/build_scripts/build_mgr.py

# Target this board specifically:
python tools/build_scripts/build_mgr.py --board ESP32_C3_BARE
```

关于 `build_mgr.py` 的文档，请参阅 [tools_build_scripts.md](tools_build_scripts.md)。

### 10.4 刷写

```bash
# Using idf.py directly:
idf.py -B build/c3_4mb_wifi_grblhal flash monitor

# Using flash_mgr (after build — uses generated flash map JSON):
python tools/flash_scripts/flash_mgr.py \
    --variant-dir installer/ESP32_C3_BARE_4MB_wifi_grblhal \
    --port /dev/ttyUSB0
```

### 10.5 sdkconfig 管理

文件 `sdkconfig.4mb.wifi` 包含该开发板的默认 `CONFIG_*` 值。它**仅应用一次**——即在 `build/<variant>/sdkconfig` 文件尚不存在时。首次构建之后，`menuconfig` 的更改会在 `cmake` 重新运行时被保留。

要重置为开发板默认值：

```bash
rm build/c3_4mb_wifi_<firmware>/sdkconfig
python build_one.py <variant>
```

> **请勿直接编辑** `build/<variant>/sdkconfig` 来做永久更改——请改为编辑 `sdkconfig.4mb.wifi`。

---

## 11. 与其他开发板的能力对比

| 能力 | ESP32_C3_BARE | pibot_pendant_v1_0 | esp32_2432s028r | esp32s3_8048s043c |
|---|---|---|---|---|
| SoC | ESP32-C3（RISC-V） | ESP32-S3 | ESP32（Xtensa） | ESP32-S3 |
| 核心数 | 1 | 2 | 2 | 2 |
| 闪存 | 4 MB | 16 MB | 4 MB | 8 MB |
| PSRAM | 无 | 8 MB | 无 | 8 MB |
| 显示屏 | 无（无头模式） | ILI9341 SPI | ILI9341 SPI | RGB 并行 |
| 触摸 | 无 | XPT2046 | XPT2046 | GT911 |
| LVGL / UI | 否 | 是 | 是 | 是 |
| WiFi | 是 | 是 | 是 | 是 |
| 蓝牙 | 未使用 | BT SPP / BLE | — | — |
| HTTPS | 否（无 PSRAM） | 是 | 否（无 PSRAM） | 是 |
| USB 串口 | 否（无 OTG） | 否 | 否 | 是 |
| 出厂应用 | 否 | 是 | 是 | 是 |
| 自定义引导程序 | 否 | 是 | 否 | 否 |
| 编码器 | 否 | 是 | 否 | 否 |
| 蜂鸣器 | 否 | 是 | 否 | 是 |

---

## 12. 相关文档

| 文档 | 相关性 |
|---|---|
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 功能兼容性、WiFi/CNC 使用模型、资源“票据” |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | 完整的硬件 × SKU 功能矩阵 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆、内存碎片、WiFi 与 BT 的 RAM 预算 |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | 通用开发板构建约定 |
| [tools_build_scripts.md](tools_build_scripts.md) | `build_mgr.py`、`generate_resources.py`、`flash_mgr.py` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | GCode 主机服务架构 |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | GCode 流式传输状态机与流控 |
| [cnc_grbl.md](cnc_grbl.md) | Grbl 目标：解析器、响应处理 |
| [cnc_grblhal.md](cnc_grblhal.md) | grblHAL 目标：解析器、流控 |
| [cnc_fluidnc.md](cnc_fluidnc.md) | FluidNC 目标：解析器、文件流式传输 |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | 传输生命周期与状态模型 |
| [mdns.md](mdns.md) | mDNS 注册服务参考 |
| [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) | 完整手持控制器 BSP（对照参考） |
| [tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 开发工具（串口桥接、WebSocket 测试、模拟器） |
