---
title: "ESP32-S3-WROOM-CAM 板级支持包"
---

# ESP32-S3-WROOM-CAM 板级支持包

`esp32_s3_wroom_cam` 模块是针对 **ESP32-S3-WROOM-CAM** 目标的板级支持包（BSP）。它是一个**无屏**（无显示屏、无蜂鸣器）手持控制器节点，基于 ESP32-S3 构建，配备 16 MB 闪存、8 MB PSRAM、集成摄像头和 USB OTG。与以显示屏为核心的同类开发板（如 [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md)）不同，该开发板将所有诊断与状态输出仅通过 UART/USB-CDC 提供，定位为通过 WiFi 连接的 CNC 桥接器，并可选支持摄像头视频流。

---

## 目录

1. [硬件配置](#硬件配置)
2. [模块架构](#模块架构)
3. [子模块](#子模块)
   - [自定义引导程序](#自定义-bootloader)
   - [出厂恢复应用](#工厂恢复应用)
   - [板级支持包（BSP）](#开发板支持包bsp)
   - [构建脚本与变体](#构建脚本与变体)
4. [闪存布局](#闪存布局)
5. [启动与恢复流程](#启动与恢复流程)
6. [构建变体](#构建变体)
7. [构建说明](#构建说明)
8. [与带显示屏开发板的主要差异](#与显示类开发板的主要差异)
9. [硬件限制](#硬件限制)

---

## 硬件配置

| 属性 | 值 |
|---|---|
| MCU | ESP32-S3（双核 Xtensa LX7） |
| 闪存 | 16 MB SPI |
| PSRAM | 8 MB（八线 SPI） |
| 连接性 | WiFi 802.11 b/g/n（蓝牙**排除** —— S3 上存在 PSRAM 冲突） |
| 显示屏 | **无** |
| 触摸 | **无** |
| 蜂鸣器 | **无** |
| 摄像头 | 有（`CAMERA_SERVICE` —— OV2640 或兼容型号，通过 `esp32_camera`） |
| USB | USB OTG（USB 串口，通过 `USB_SERIAL_SERVICE`） |
| 恢复按钮 | GPIO0 —— BOOT 按钮（低电平有效、内部上拉、启动配置引脚） |

> **PSRAM/蓝牙排除：** 由于射频共享，ESP32-S3 无法同时运行 8 MB PSRAM 和蓝牙。该开发板在设计上**仅支持 WiFi**；构建系统禁止 BT 变体。强制执行规则见 [`cmake/sanity_check.cmake`](Build_and_Development_Tools.md)。

---

## 模块架构

```mermaid
graph TD
    subgraph ESP32_S3_WROOM_CAM["ESP32-S3-WROOM-CAM 开发板"]
        BTL["自定义引导程序\n(hooks.c)"]
        FAC["出厂恢复应用\n(main.c)"]
        BSP["BSP 组件\n(board_init.c)"]
        FW["主 OTA 固件\n(ota_0 / ota_1)"]
    end

    subgraph Build["构建系统"]
        V["variants.py\n(VARIANTS + FACTORY_VARIANTS)"]
        C["common.py\n(build_variant / check_variant)"]
        BO["build_one.py\n(CLI 入口)"]
        BO --> C
        C --> V
    end

    subgraph Hardware["硬件外设"]
        CAM["摄像头\n(esp32_camera)"]
        USB["USB 转串口 OTG\n(usb_serial)"]
        SD["SD 卡"]
        GPIO0["GPIO0\nBOOT 按键"]
    end

    BTL -->|"按住 GPIO0 → 恢复模式"| FAC
    BTL -->|"正常启动"| FW
    FAC -->|"找到 esp3dfw.bin"| SD
    FAC -->|"OTA 写入 + set_boot"| FW
    BSP --> CAM
    BSP --> USB
    FW --> BSP

    Build -->|"idf.py build"| FW
    Build -->|"idf.py build（Factory 目录）"| FAC
```

---

## 子模块

### 自定义 Bootloader

**路径：**
- `boards/ESP32_S3_WROOM_CAM/Factory/bootloader_components/custom_bootloader/hooks.c` — ESP-IDF bootloader 组件（用于 factory 项目构建）
- `boards/ESP3D-X/Version_2X/documentation/codewiki/esp32_s3_wroom_cam.md` — 包含完整函数集的源码副本

自定义 bootloader 使用 ESP-IDF 的 bootloader hooks API 实现**硬件恢复触发**。没有显示或音频反馈；所有日志都输出到 ROM 调试 UART。

#### 关键函数

| 函数 | 可见性 | 用途 |
|---|---|---|
| `bootloader_hooks_include()` | 公开（链接器锚点） | 强制将钩子对象链接进 bootloader |
| `bootloader_before_init()` | 公开 | 保留；当前为空 |
| `bootloader_after_init()` | 公开 | GPIO0 检测与恢复分发（主逻辑） |
| `is_button_pressed(pin)` | 静态 | 去抖动 GPIO 读取——在 25 ms 内采样 5 次，若 ≥ 3 次读取为 LOW 则返回 true |
| `backup_and_erase_otadata()` | 静态 | 将两个 otadata 扇区复制到备份闪存扇区，然后擦除 otadata |

#### 恢复触发时序

```mermaid
sequenceDiagram
    participant ROM as ROM 引导程序
    participant HOOK as hooks.c (bootloader_after_init)
    participant FLASH as SPI Flash

    ROM->>HOOK: bootloader_after_init()
    HOOK->>HOOK: 配置 GPIO0（输入 + 上拉），等待 100 ms
    HOOK->>HOOK: is_button_pressed(0)?

    alt GPIO0 未按下 - 正常启动
        HOOK-->>ROM: 立即返回
    else GPIO0 已按下 - 轮询等待释放
        HOOK->>HOOK: 每 10 ms 轮询一次，直到释放或 5 s 超时
        alt 按钮按住超过 5 s
            HOOK-->>ROM: 返回（中止恢复，正常启动）
        else 按钮在 5 s 内释放
            HOOK->>FLASH: 读取 otadata 扇区 1（0x10000，32 B）
            HOOK->>FLASH: 读取 otadata 扇区 2（0x11000，32 B）
            HOOK->>FLASH: 擦除备份扇区（0xF000）
            HOOK->>FLASH: 在 0xF000 写入 entry1，在 0xF020 写入 entry2，magic 0xAA55AA55 写入 0xF040
            HOOK->>FLASH: 擦除 otadata 扇区 1（0x10000）
            HOOK->>FLASH: 擦除 otadata 扇区 2（0x11000）
            HOOK->>ROM: esp_rom_software_reset_system()
            Note over ROM: otadata 为空时的第二次启动 - 选择 factory 分区
        end
    end
```

#### 闪存常量（bootloader 作用域）

```
BOOT_BUTTON_PIN       = GPIO0
OTADATA_OFFSET        = 0x10000   (size 0x2000 — 2 × 4 KB sectors)
OTADATA_BACKUP_OFFSET = 0xF000    (last sector of the NVS region)
BACKUP_MAGIC          = 0xAA55AA55
RELEASE_TIMEOUT_US    = 5,000,000 (5 s)
POLL_INTERVAL_US      = 10,000    (10 ms)
```

> **为什么没有显示屏/蜂鸣器？** ESP32-S3-WROOM-CAM 开发板没有面板或音频硬件。对比 [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md)，它在相同的恢复流程中添加了 `beep_confirm()` / `beep_short()` 调用。

---

### 工厂恢复应用

**路径：** `boards/ESP32_S3_WROOM_CAM/Factory/main/main.c`

这是一个占用 `factory` 分区的极简 C 应用程序。它仅在 bootloader 选择工厂模式时运行（即在恢复流程触发 otadata 擦除之后）。输出**仅通过 UART/USB-CDC** —— 没有 LVGL，没有显示驱动。

#### 入口点：`app_main()`

```mermaid
flowchart TD
    A([app_main]) --> B[restore_otadata_from_backup]
    B --> C{Backup magic\n0xAA55AA55\nfound?}
    C -- 是 --> D[Erase otadata partition\nWrite entry1 at offset 0\nWrite entry2 at offset 0x1000\nInvalidate magic to 0]
    C -- 否 --> E[跳过恢复]
    D --> F
    E --> F[sdcard_mount]
    F --> G{SD 已挂载？}
    G -- 否 --> H[记录警告]
    H --> R
    G -- 是 --> I{/sdcard/esp3dfw.bin\nexists?}
    I -- 否 --> J[ESP_ERR_NOT_FOUND]
    J --> S[sdcard_unmount]
    S --> R
    I -- 是 --> K[对 next_update_partition 执行 esp_ota_begin]
    K --> L[用 fread 流式写入 esp_ota_write\n4 KB 数据块]
    L --> M[esp_ota_end]
    M --> N[esp_ota_set_boot_partition]
    N --> O[重命名为 /sdcard/esp3dfw.ok]
    O --> P[延迟 3 秒]
    P --> Q([esp_restart - 启动新固件])
    N -- 失败 --> ERR[重命名为 /sdcard/esp3dfw.bad\n记录错误]
    ERR --> R
    R[延迟 10 秒] --> T([esp_restart - 返回上一个有效的 OTA 槽位])
```

#### 关键行为

| 行为 | 说明 |
|---|---|
| otadata 恢复 | 最先调用，在 NVS 初始化之前，防止备份分区被覆盖 |
| 固件文件名 | `/sdcard/esp3dfw.bin` |
| 成功标记 | 重命名为 `/sdcard/esp3dfw.ok` |
| 失败标记 | 重命名为 `/sdcard/esp3dfw.bad`（仅刷写出错路径） |
| 块大小 | 4 096 字节（栈上分配的 `static uint8_t buf[4096]`） |
| 进度日志 | 每 64 KB 通过 `ESP_LOGI` 记录一次 |
| 无更新时重启 | 延迟 10 秒后调用 `esp_restart()`（返回到上一个有效的 OTA 槽位） |

#### 依赖项（Factory App）

```mermaid
graph LR
    MAIN["main.c"] --> SDCARD["sdcard.h / sdcard.c\n(sdcard_mount / sdcard_unmount)"]
    MAIN --> HW["hw_config.h\n(开发板引脚常量)"]
    MAIN --> VER["version.h\n(VERSION_BOOTLOADER 字符串)"]
    MAIN --> OTA["esp_ota_ops\n(IDF - OTA write/end/set_boot)"]
    MAIN --> FLASH["esp_flash\n(IDF - 原始闪存读写)"]
    MAIN --> PART["esp_partition\n(IDF - 分区查找/擦除/写入)"]
```

---

### 开发板支持包（BSP）

**路径：** `boards/ESP32_S3_WROOM_CAM/components/bsp/board_init.c`

BSP 有意保持极简，因为该开发板没有显示屏、触摸或编码器。它对外提供标准的 `board_init.h` API，固件的平台层在启动时调用它。

#### API 接口

| 符号 | 返回类型 | 说明 |
|---|---|---|
| `board_init()` | `esp_err_t` | 顶层硬件初始化 —— 摄像头（可选），无显示屏 |
| `board_get_name()` | `const char *` | 返回 `board_config.h` 中的 `BOARD_NAME_STR` |
| `board_get_version()` | `const char *` | 返回 `board_config.h` 中的 `BOARD_VERSION_STR` |
| `board_init_usb()` | `esp_err_t` | 启动 USB 串口任务（`usb_serial_create_task`）—— 受 `ESP3D_USB_SERIAL_FEATURE` 保护 |
| `board_deinit_usb()` | `esp_err_t` | 销毁 USB 串口任务 —— 受 `ESP3D_USB_SERIAL_FEATURE` 保护 |

#### `board_init()` 逻辑

```mermaid
flowchart LR
    A([board_init]) --> B[esp3d_log 板卡名称]
    B --> C{ESP3D_CAMERA_FEATURE\n已启用？}
    C -- 是 --> D[esp32_camera_init\n使用 esp3dCameraConfig]
    D --> E{初始化成功？}
    E -- 否 --> F[esp3d_log_e\n非阻塞，继续]
    E -- 是 --> G
    F --> G
    C -- 否 --> G([返回 ESP_OK])
```

> **摄像头为非阻塞式：** 摄像头初始化失败不会中止固件启动。这使得在传感器缺失或故障时，固件仍能以降级模式运行。

#### 编译期特性开关

```c
#if ESP3D_USB_SERIAL_FEATURE   // USB serial task management
#if ESP3D_CAMERA_FEATURE       // Camera sensor init
```

这些通过 `cmake/features.cmake` 映射到 CMake 的 `OPTION()` 标志（`USB_SERIAL_SERVICE`、`CAMERA_SERVICE`）。有关特性流水线，请参阅 [Build_Development_Tools](Build_and_Development_Tools.md)。

#### 与带显示屏开发板的 BSP 对比

该开发板的 BSP 比带显示屏的同系列开发板简单得多：

| BSP 函数 | ESP32-S3-WROOM-CAM | pibot_pendant_v1_0 | esp32_3248s035c |
|---|---|---|---|
| `board_init` | 仅摄像头 | 显示屏 + 触摸 + 编码器 + 蜂鸣器 + 电位器 | 显示屏 + 触摸 |
| `increase_lvgl_tick` | **缺失** | ✓ | ✓ |
| `lvgl_flush_cb` | **缺失** | ✓ | ✓ |
| `touch_read_cb` | **缺失** | ✓ | ✓ |
| `encoder_read_cb` | **缺失** | ✓ | ✗ |
| `board_init_usb` | ✓ | **缺失** | **缺失** |
| 摄像头初始化 | ✓ | **缺失** | **缺失** |

---

### 构建脚本与变体

**路径：** `boards/ESP32_S3_WROOM_CAM/build_scripts/`

三个 Python 文件沿用了本仓库中所有开发板所使用的模式。

#### `build_one.py`

CLI 入口点。接受单个变体名称以及可选的标志。

```
python build_one.py <variant_name> [--clean] [--check]
```

- `--clean` — 删除构建目录和安装程序输出，然后退出
- `--check` — 运行 `idf.py reconfigure`（仅 CMake），不执行完整构建

#### `common.py`

共享辅助函数。主要职责：

| 函数 | 用途 |
|---|---|
| `build_variant(config)` | 协调清理 → CMake 构建 → 大小报告 → 工厂产物复制 → flash map 生成 |
| `check_variant(config)` | 仅运行 CMake 重新配置（快速健全性检查） |
| `copy_factory_artifacts(cmake_args)` | 将 bootloader/分区二进制文件从 `Factory/installer/ESP3D-FACTORY_16MB/` 复制到该变体的安装程序目录 |
| `build_config_name(cmake_args)` | 从 CMake 标志推导出 `ESP32_S3_WROOM_CAM_16MB_<radio>_<firmware>` |
| `generate_flash_map(config)` | 为安装程序目录调用 `tools/flash_scripts/flash_mgr.py --generate` |
| `_ensure_clean_build_dir(build_dir)` | 如果之前为不同的 `IDF_TARGET` 构建过，则清空构建目录 |
| `_build_missing_factory(source_dir)` | 当工厂产物缺失时自动触发工厂构建 |

**IDF_TARGET 强制执行：** 所有构建和检查命令都硬编码设置 `env["IDF_TARGET"] = "esp32s3"`。即使 shell 环境不同，这也能防止选中错误的芯片。

**并行构建支持：** `CMAKE_BUILD_PARALLEL_LEVEL` 由 `build_mgr.py` 传入的 `--jobs=N` 参数转发而来（idf.py 没有 `-j` 命令行选项）。

#### `variants.py`

定义 `VARIANTS`（主固件）和 `FACTORY_VARIANTS`（工厂恢复）字典，供 `build_one.py` 和顶层 `build_mgr.py` 使用。

```mermaid
graph LR
    subgraph FACTORY_VARIANTS
        FV["factory_16mb\ncwd=Factory/\nbuild_dir=Factory/build/factory_16mb"]
    end
    subgraph VARIANTS
        V1["16mb_wifi_grbl\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grbl_cam"]
        V2["16mb_wifi_fluidnc\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_fluidnc_cam"]
        V3["16mb_wifi_grblhal\ncwd=REPO_ROOT\nbuild_dir=build/16mb_wifi_grblhal_cam"]
    end
    FV -->|"bootloader + 分区产物\n复制到 variant installer/"| V1
    FV --> V2
    FV --> V3
```

##### `make_variant_args(*on_flags)`

为某个变体生成 CMake 参数列表。它首先将**所有**已知的开发板/功能选项设为 OFF（以防止过期的 CMake 缓存值在增量构建之间泄漏），然后仅打开明确列出的标志：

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

这确保了无论本地 CMake 缓存状态如何，构建都是确定且可复现的。

---

## 闪存布局

以下布局源自 `Factory/partitions/partitions_16mb.csv` 以及嵌入在 `hooks.c` / `main.c` 中的常量。

```
Address        Size     Label / Purpose
─────────────────────────────────────────────────────────────
0x0000_0000    varies   Bootloader (custom hooks compiled in)
0x000D_000     12 KB    NVS region (0xD000–0xFFFF)
  └─ 0x000F_000  4 KB  ← Bootloader backup sector for otadata
0x0001_0000    8 KB     otadata (2 × 4 KB sectors)
  ├─ 0x0001_0000  4 KB  otadata sector 1
  └─ 0x0001_1000  4 KB  otadata sector 2
  ...
  factory partition      Factory recovery app (this module)
  ota_0 partition        Main firmware slot A
  ota_1 partition        Main firmware slot B (OTA target)
```

### 备份扇区布局（位于 0xF000）

```
Offset   Size     Content
──────────────────────────────────────
0x000    32 B     otadata entry 1 (copy of sector 1)
0x020    32 B     otadata entry 2 (copy of sector 2)
0x040     4 B     Magic: 0xAA55AA55 (valid backup marker)
0x044    rest     0xFF (erased flash)
```

`0xF040` 处的魔数是 bootloader 与出厂应用之间的握手信号：
- **Bootloader** 在完成备份后写入魔数 → 通知出厂应用进行恢复
- **出厂应用** 读取魔数，恢复条目，然后写入 `0x00000000` 使其失效

---

## 启动与恢复流程

```mermaid
stateDiagram-v2
    [*] --> PowerOn

    PowerOn --> BootloaderInit : ROM 加载自定义引导程序

    BootloaderInit --> CheckButton : bootloader_after_init()\nGPIO0 configured, 100 ms settle

    CheckButton --> NormalBoot : GPIO0 高电平（未按下）
    CheckButton --> WaitRelease : GPIO0 低电平（按下）

    WaitRelease --> AbortRecovery : 按住超过 5 秒
    WaitRelease --> BackupOtadata : 在 5 秒内释放

    AbortRecovery --> NormalBoot : 继续正常启动

    BackupOtadata --> EraseOtadata : 备份已写入 0xF000
    EraseOtadata --> SoftwareReset : otadata 扇区已擦除

    SoftwareReset --> BootloaderInit : 第二次启动，otadata 为空

    NormalBoot --> SelectPartition : 引导程序读取 otadata
    SelectPartition --> FactoryApp : otadata 为空 → 选择工厂固件
    SelectPartition --> MainFirmware : otadata 有效 → 已选择 OTA 槽位

    FactoryApp --> RestoreOtadata : 读取 0xF040 处的魔数
    RestoreOtadata --> MountSD : otadata 已恢复，魔数已失效
    MountSD --> FlashFirmware : 在 SD 卡上找到 esp3dfw.bin
    MountSD --> Reboot10s : SD 卡不可用或没有文件
    FlashFirmware --> RebootApp : OTA 写入 + set_boot_partition
    Reboot10s --> MainFirmware : 返回上一个有效的 OTA 槽位
    RebootApp --> MainFirmware : 启动新刷入的固件

    MainFirmware --> Running : board_init() → 摄像头 + USB 串口
    Running --> [*]
```

---

## 构建变体

所有变体共享以下基础配置：

| CMake 标志 | 值 |
|---|---|
| `ESP32_S3_WROOM_CAM` | ON |
| `MEMORY_16_MB` | ON |
| `PSRAM_8_MB` | ON |
| `USB_SERIAL_SERVICE` | ON |
| `WIFI_SERVICE` | ON |
| `ESP3D_AUTHENTICATION` | ON |
| `SD_CARD_SERVICE` | ON |
| `CAMERA_SERVICE` | ON |
| `MDNS_SERVICE` | ON |
| `WEB_SERVICES` | ON |
| `WEBUI_SERVER` | ON |
| `TIME_SERVICE` | ON |
| `UPDATE_SERVICE` | ON |

### 变体矩阵

| 变体名称 | `TARGET_FW_*` | 构建目录 | 安装程序目录 |
|---|---|---|---|
| `16mb_wifi_grbl` | `GRBL` | `build/16mb_wifi_grbl_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grbl/` |
| `16mb_wifi_fluidnc` | `FLUIDNC` | `build/16mb_wifi_fluidnc_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_fluidnc/` |
| `16mb_wifi_grblhal` | `GRBLHAL` | `build/16mb_wifi_grblhal_cam` | `installer/ESP32_S3_WROOM_CAM_16MB_wifi_grblhal/` |
| `factory_16mb` | N/A | `Factory/build/factory_16mb` | `Factory/installer/ESP3D-FACTORY_16MB/` |

> **出厂产物依赖：** 三个主变体都需要先构建出厂变体。如果 `factory_16mb` 的输出目录不存在，`common.py::copy_factory_artifacts()` 会自动触发它。

### 功能交互说明

- **摄像头 + WiFi：** 两者同时运行。摄像头帧缓冲区从 PSRAM 分配（`MALLOC_CAP_SPIRAM`），以避免耗尽 DRAM。
- **不支持蓝牙：** `cmake/sanity_check.cmake` 无条件排除 BT。
- **WebUI 可用：** `WEBUI_SERVER=ON` 通过 WiFi 启用内置 Web 界面。此开发板的 SSDP 为 OFF。
- **CNC 链路为 USB 串口：** `USB_SERIAL_SERVICE=ON`。Socket 客户端/服务端均为 OFF。有关 WiFi 角色/CNC 传输模型，请参见[架构概述](Core_Platform_and_Infrastructure.md)。

---

## a14 构建变更

- 安装程序目录名来自 CMake（`cmake/build_config_name.cmake`，它会追加日志级别 `_LOG_<LEVEL>`）：`installer_config_name(cmake_args, build_dir)` 读取 `<build_dir>/build_config_name.txt`，并在任何 configure 之前回退到 `build_config_name()`；`copy_factory_artifacts(cmake_args, build_dir)` 也会使用它。
- 新增 `16mb_wifi_marlin` 变体（Marlin 基础支持，`TARGET_FW_MARLIN=ON`，USB 串口 CNC 链路，WiFi + WebUI，摄像头，SD）。

---

## 构建说明

### 前提条件

- 已安装 ESP-IDF v5.4.3 并已 source 其环境
- 已设置 `IDF_PATH` 环境变量（或在 `common.py` 中更新）
- Python 3.x

### 构建单个变体

```bash
cd boards/ESP32_S3_WROOM_CAM/build_scripts

# Build FluidNC variant
python build_one.py 16mb_wifi_fluidnc

# Build GRBL variant with a clean first
python build_one.py 16mb_wifi_grbl --clean

# CMake-only sanity check (no compile)
python build_one.py 16mb_wifi_grblhal --check

# Build factory recovery app
python build_one.py factory_16mb
```

### 刷写

```bash
idf.py -B build/16mb_wifi_fluidnc_cam flash monitor
```

### 通过 SD 卡进行出厂恢复

1. 将主固件二进制文件复制到 SD 卡根目录，命名为 `esp3dfw.bin`
2. 上电时按住 GPIO0（BOOT 按钮）
3. 在开发板复位时松开（按下后 5 秒内）
4. 出厂应用将 `esp3dfw.bin` 刷写到 `ota_0` 并重启
5. 成功时，SD 卡上的 `esp3dfw.bin` 会被重命名为 `esp3dfw.ok`
6. 失败时，`esp3dfw.bin` 会被重命名为 `esp3dfw.bad`，以便诊断

---

## 与显示类开发板的主要差异

本开发板有意省略了所有基于显示器的开发板都具备的子系统：

| 子系统 | 显示类开发板 | ESP32-S3-WROOM-CAM |
|---|---|---|
| 显示驱动（SPI/RGB/I80） | 必需 | **无** |
| LVGL 初始化 + tick 定时器 | 必需 | **无** |
| 触摸控制器 | 必需 | **无** |
| 引导程序中的蜂鸣器反馈 | pibot_pendant_v1_0 具备 | **无** |
| 出厂应用图形界面 | 完整菜单 + GFX | **仅 UART/USB-CDC** |
| 编码器 / 电位器 | pibot_pendant_v1_0 | **无** |
| 摄像头 | 所有显示类开发板上均无 | **有** |
| USB 串口作为主要 CNC 链路 | 少见 | **标准配置** |
| PSRAM | 其他板为 0–4 MB | **8 MB** |

由于没有 LVGL，[UI 框架与屏幕](UI_Framework_and_Screens.md) 子系统的任何部分都不会为该目标编译。`board_init.c` 不会调用 `init_lvgl()`、`increase_lvgl_tick()`，也不会调用任何显示刷新回调。

---

## 硬件限制

### 内存

| 模式 | 可用 DRAM 大致容量 |
|---|---|
| WiFi 处于活动状态 | 约 75 KB（PSRAM 分配之前） |
| 蓝牙 | **不支持** |

摄像头帧缓冲区分配在 PSRAM 中（`MALLOC_CAP_SPIRAM`）。8 MB 的 PSRAM 余量使本开发板在摄像头和 Web 工作负载方面，比仅有 DRAM 的目标宽松得多。

### GPIO0 Strapping 注意事项

GPIO0 是 ESP32-S3 的一个 strapping 引脚。内部上拉由引导程序钩子（`gpio_ll_pullup_en`）启用。连接到 GPIO0 的外部电路在上电时不得将其拉低，除非有意执行出厂恢复。

### USB OTG 初始化顺序

`board_init_usb()` 与 `board_init()` 分开调用。平台层必须按顺序调用两者：

```c
board_init();       // Camera init (non-blocking on failure)
board_init_usb();   // USB serial task start
```

USB OTG 与标准 UART 可以同时记录日志。

### 构建系统强制约束

- 在每次 `subprocess.run()` 调用中，`IDF_TARGET` 都被硬性设置为 `esp32s3`——外部环境变量覆盖会被忽略。
- `_ensure_clean_build_dir()` 辅助函数会写入一个 `.idf_target` 标记文件，并在目标不匹配时清空构建目录，从而防止跨目标的静默污染。

---

## 相关文档

- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — 带完整 LVGL 栈的显示功能 BSP 参考实现
- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — 带蜂鸣器恢复反馈的 Bootloader（对比参考）
- [Build_Development_Tools.md](Build_and_Development_Tools.md) — `build_mgr.py`、变体约定、`sanity_check.cmake`
- [Communication_Transports.md](Communication_Transports.md) — USB 串口、WiFi socket 与 WebSocket 传输
- [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — GCode 主机、FluidNC / GRBL / grblHAL 目标
- [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — 堆内存与碎片化指南
- [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — 功能兼容性矩阵


## 设计文档（仓库）

- [camera](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/camera.md)
