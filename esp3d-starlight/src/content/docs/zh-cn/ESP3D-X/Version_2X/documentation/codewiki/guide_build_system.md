---
title: "构建系统与功能标志"
---

# 构建系统与功能标志
相关源文件

- [CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt)
- [boards/ESP32_C3_BARE/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_C3_BARE/build_scripts/common.py)
- [boards/ESP32_S3_WROOM_CAM/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/ESP32_S3_WROOM_CAM/build_scripts/common.py)
- [boards/fysetc_wifi_pro/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/fysetc_wifi_pro/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/board_config.cmake](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake)
- [boards/pibot_pendant_v1_0/build_scripts/common.py](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.4mb.wifi)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_ble)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.bt_serial)
- [boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/sdkconfig.8mb.wifi)
- [cmake/features.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake)
- [cmake/postbuild.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake)
- [cmake/sanity_check.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake)
- [dependencies.lock](https://github.com/luc-github/ESP3D-X/blob/main/dependencies.lock)
- [main/CMakeLists.txt](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt)
- [tools/build_scripts/build_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py)
- [tools/build_scripts/gen_ota_initial.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/gen_ota_initial.py)
- [tools/flash_scripts/flash_mgr.py](https://github.com/luc-github/ESP3D-X/blob/main/tools/flash_scripts/flash_mgr.py)

## 目的与范围

本文档介绍 PiBot CNC Pendant 固件中基于 CMake 的构建系统以及编译期功能标志。内容涵盖多层级配置策略（开发板、内存、无线与目标固件）、组件依赖模型，以及如何利用预处理器标志针对特定硬件能力和内存限制来优化二进制文件。

---

## 构建系统架构

该固件在 ESP-IDF 构建系统之上使用了一套较为完善的 CMake 结构，可自动选择开发板配置、内存大小以及目标 CNC 固件。

### 配置层级

构建过程遵循根目录 `CMakeLists.txt` 中定义的解析顺序：

1. 硬件选择：定义物理开发板（例如 `ESP32_PIBOT_CNC_PENDANT_V1`）。[CMakeLists.txt#6](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L6-L6)
2. Flash 与 PSRAM 大小：配置分区表和应用层缓冲区尺寸。[CMakeLists.txt#30-44](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L30-L44)
3. 目标固件：设定 G-code 方言与界面布局（FluidNC、grblHAL、Marlin 等）。[CMakeLists.txt#49-55](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L49-L55)
4. 通信服务：启用或禁用串口、USB、WiFi 或蓝牙。[CMakeLists.txt#62-68](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L62-L68)

### 开发板专属配置

每个开发板都有独立的目录（例如 `boards/pibot_pendant_v1_0/`），其中包含一个 `board_config.cmake` 文件。该文件会强制设定硬件相关的默认值：

- SDK 配置选择：根据内存大小和无线协议栈动态选择 `sdkconfig` 变体。对于 PiBot 开发板，由于缺少 PSRAM，WiFi 与 BT 互斥。[boards/pibot_pendant_v1_0/board_config.cmake#11-32](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L11-L32)
- 硬件默认值：强制将 `TFT_UI_SERVICE`、`SD_CARD_SERVICE` 以及硬件输入标志（`HARDWARE_ENCODER`、`HARDWARE_BUTTONS`、`HARDWARE_SWITCH`、`HARDWARE_POTENTIOMETER`）设为 `ON`。[boards/pibot_pendant_v1_0/board_config.cmake#49-101](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L49-L101)
- 分辨率与布局：设定 `RESOLUTION_SCREEN`（例如 `res_320_240`）并禁用动态旋转，以优化 LVGL 性能。[boards/pibot_pendant_v1_0/board_config.cmake#63-72](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L63-L72)

来源：[CMakeLists.txt#1-135](https://github.com/luc-github/ESP3D-X/blob/main/CMakeLists.txt#L1-L135)[boards/pibot_pendant_v1_0/board_config.cmake#1-112](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/board_config.cmake#L1-L112)

---

## 功能标志与预处理器宏

功能标志在 `cmake/features.cmake` 中由 CMake 的 `OPTION` 变量映射为 C++ 预处理器宏。这些标志使编译器能够剔除未使用的代码，从而减少 Flash 与 RAM 占用。

### 映射逻辑（代码实体空间）

| CMake 选项 | 预处理器宏 | 受影响的功能 |
| --- | --- | --- |
| `TFT_UI_SERVICE` | `ESP3D_DISPLAY_FEATURE` | 启用 LVGL、UIManager 与 Screen 相关组件栈。[cmake/features.cmake#189](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L189-L189) |
| `TFT_TOUCH_SERVICE` | `ESP3D_TOUCH_FEATURE` | 启用触摸控制器驱动。[cmake/features.cmake#191](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L191-L191) |
| `HARDWARE_ENCODER` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 启用基于 PCNT 的旋转编码器支持。[cmake/features.cmake#208](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L208-L208) |
| `WIFI_SERVICE` | `ESP3D_WIFI_FEATURE` | 启用网络协议栈以及基于 WiFi 的客户端。[cmake/features.cmake#141](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L141-L141) |
| `BT_SERVICE` | `ESP3D_BT_FEATURE` | 启用蓝牙经典（SPP）与 BLE。[cmake/features.cmake#132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L132-L132) |
| `SOCKET_CLIENT_SERVICE` | `ESP3D_SOCKET_CLIENT_FEATURE` | 启用用于 CNC-over-IP 的 TCP 客户端。[cmake/features.cmake#177](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L177-L177) |
| `PROD_BUILD` | `ESP3D_LOG=0` | 关闭所有开发日志与快照输出。[cmake/dev_tools.cmake#17-27](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L17-L27) |

### 目标固件专门化

`cmake/features.cmake` 文件根据 `TARGET_FW_*` 标志处理头文件包含路径的注入。这样可以确保只有与所选 CNC 控制器（例如 FluidNC）相关的 G-code 解析器和界面组件对编译器可见。[cmake/features.cmake#6-64](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L6-L64)

来源：[cmake/features.cmake#1-213](https://github.com/luc-github/ESP3D-X/blob/main/cmake/features.cmake#L1-L213)[cmake/dev_tools.cmake#1-90](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake#L1-L90)

---

## 组件依赖与源码管理

`main/CMakeLists.txt` 文件充当动态清单的角色：仅当对应的功能标志启用时，才会把相应源码目录追加到 `SOURCES` 列表中。

### 动态源码包含示意图

```mermaid
flowchart LR
    ROOT["main/CMakeLists.txt"]
    CORE["核心源码 (core, core/commands, modules/gcode_host, modules/values)"]
    subgraph subGraph0 ["条件模块"]
        SERIAL["modules/serial"]
        WIFI["modules/wifi"]
        BT["modules/bt_serial / modules/bt_ble"]
        TFT["display/cnc/fluidnc"]
        LOG_BACKEND["modules/log/sd 或 telnet"]
    end
    ROOT --> CORE
    ROOT --> SERIAL
    ROOT --> WIFI
    ROOT --> BT
    ROOT --> TFT
    ROOT --> LOG_BACKEND
```

来源：[main/CMakeLists.txt#1-200](https://github.com/luc-github/ESP3D-X/blob/main/main/CMakeLists.txt#L1-L200)

---

## 构建合理性检查

为避免出现无效的硬件/软件组合，`cmake/sanity_check.cmake` 会在生成阶段执行校验。

### 不兼容规则

- WiFi 与蓝牙：在没有 PSRAM 的开发板（如 PiBot Pendant）上互斥，因为 ESP32 无法同时在 RAM 中容纳两个协议栈。[cmake/sanity_check.cmake#71-77](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L71-L77)
- Socket 服务端与客户端：单台设备不能在同一端口范围内同时充当 TCP 服务端（传入）和 TCP 客户端（发往 CNC）。[cmake/sanity_check.cmake#87-93](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L87-L93)
- CNC over IP 资源锁定：如果启用了 `SOCKET_CLIENT_SERVICE`，则禁止使用 `SSDP_SERVICE` 和 `WEBUI_SERVER` 等功能，以确保 WiFi station 专用于 CNC 链路。[cmake/sanity_check.cmake#98-125](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L98-L125)
- 日志后端：后端 1（SD）要求 `SD_CARD_SERVICE=ON`，后端 3（Telnet）要求 `SOCKET_SERVER_SERVICE=ON`。[cmake/sanity_check.cmake#144-156](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L144-L156)

来源：[cmake/sanity_check.cmake#1-160](https://github.com/luc-github/ESP3D-X/blob/main/cmake/sanity_check.cmake#L1-L160)

---

## 构建后处理与安装程序生成

构建系统在 `cmake/postbuild.cmake` 中包含一个构建后步骤，用于将生成的二进制文件打包成标准化的目录结构。

### 构建产物工作流

1. 检测：根据内存、无线方式和固件检测配置名称（例如 `ESP32_PIBOT_CNC_PENDANT_V1_8MB_wifi_fluidnc`）。[cmake/postbuild.cmake#11-68](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L11-L68)
2. 打包：创建 `installer/` 目录。[cmake/postbuild.cmake#73-86](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L73-L86)
3. 二进制命名：复制并重命名固件二进制文件，使其包含配置信息。[cmake/postbuild.cmake#89-96](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L89-L96)
4. OTA 与分区：生成 `ota_data_initial.bin`，并复制 `partition-table.bin` 用于刷写。[cmake/postbuild.cmake#98-115](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L98-L115)
5. 刷写管理器：为该变体生成刷写映射 JSON，并包含 `flash_mgr.py`，便于分发。[cmake/postbuild.cmake#122-132](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L122-L132)

来源：[cmake/postbuild.cmake#1-148](https://github.com/luc-github/ESP3D-X/blob/main/cmake/postbuild.cmake#L1-L148)

---

## 构建变体自动化

该固件支持通过传入特定 CMake 参数的 Python 脚本来自动构建多个变体。变体从各开发板的 `build_scripts/variants.py` 中获取。[tools/build_scripts/build_mgr.py#125-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L125-L164)

### 变体映射图

```mermaid
flowchart LR
    CM["cmake .. && idf.py build"]
    subgraph subGraph1 ["CMake 参数"]
        ARG1["-DMEMORY_4_MB=ON -DWIFI_SERVICE=ON"]
        ARG2["-DMEMORY_8_MB=ON -DBT_SERVICE=ON"]
    end
    subgraph variants_py ["variants.py"]
        V1["4mb_wifi_fluidnc"]
        V2["8mb_bt_serial_fluidnc"]
    end
    V1 --> ARG1
    V2 --> ARG2
    ARG1 --> CM
    ARG2 --> CM
```

### 资源生成

每个开发板的 `common.py` 脚本负责生成 `ui_resources` 分区的二进制文件。这样可以确保开机 logo、图标和字体与具体变体的分辨率以及目标固件相匹配。[boards/pibot_pendant_v1_0/build_scripts/common.py#142-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L142-L168)

Sources:[tools/build_scripts/build_mgr.py#1-164](https://github.com/luc-github/ESP3D-X/blob/main/tools/build_scripts/build_mgr.py#L1-L164)[boards/pibot_pendant_v1_0/build_scripts/common.py#1-168](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/build_scripts/common.py#L1-L168)
