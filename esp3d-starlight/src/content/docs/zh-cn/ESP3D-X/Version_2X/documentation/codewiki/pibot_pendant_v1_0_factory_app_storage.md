---
title: "pibot_pendant_v1_0_factory_app_storage"
---

# pibot\_pendant\_v1\_0\_factory\_app\_storage

PiBot Pendant v1.0 工厂应用的 SD 卡存储模块。它提供双函数接口（`sdcard_mount` /
`sdcard_unmount`），工厂应用借助该接口从 SD 卡读取固件与资源二进制文件，并通过 ESP-IDF VFS FAT
层将它们流式写入 flash 分区。

> **跨开发板说明：** 每一块受支持的开发板都有自己的 `sdcard.c`，并提供相同的
> `sdcard_mount` / `sdcard_unmount` API。所有开发板共有的通用行为与设计思路记录在
> [factory\_sdcard.md](factory_sdcard.md) 中。本文档只介绍 PiBot Pendant v1.0 特有的细节：
> 确切的硬件接线、引脚分配、双总线拓扑，以及该模块在 PiBot 工厂应用子模块树中的位置。

---

## 目录

1. [模块用途](#1-模块用途)
2. [在工厂应用中的位置](#2-在工厂应用中的位置)
3. [架构与组件](#3-架构与组件)
4. [公共 API](#4-公共-api)
5. [硬件配置](#5-硬件配置)
6. [SPI 总线生命周期](#6-spi-总线生命周期)
7. [挂载 / 卸载状态机](#7-挂载--卸载状态机)
8. [数据流 —— 工厂应用中的 SD 操作](#8-数据流--工厂应用中的-sd-操作)
9. [日志控制](#9-日志控制)
10. [设计决策与约束](#10-设计决策与约束)
11. [文件清单](#11-文件清单)

---

## 1. 模块用途

PiBot Pendant v1.0 的工厂应用是一个自包含的极简 ESP-IDF 应用，存放在专用的 `factory`
分区中。它的主要任务是支持现场刷写手持控制器主固件和 UI 资源二进制文件，而无需 USB 数据线或
OTA 服务器 —— 操作者只需把二进制文件复制到 SD 卡上，再从工厂应用菜单中选择相应的更新操作。

本存储模块负责整个 SD 卡层：

- 每次上电时初始化 SPI 总线一次。
- 按需挂载和卸载 FAT 文件系统。
- 对外提供简洁的 `mount` / `unmount` 函数对，使工厂应用的其余部分可以通过标准 POSIX 调用打开
  文件，而无需了解任何 SPI 或 VFS 配置细节。

该模块有意将自身职责保持得很窄。它**不**读写文件 —— 这项职责属于 `main.c` 中的调用方
（`action_sd_update`、`action_sd_update_res`、`probe_sd_files`），它们针对 VFS 挂载点
`/sdcard` 使用标准的 `fopen` / `fread` / `fclose` 调用。

---

## 2. 在工厂应用中的位置

工厂应用被划分为五个职责明确的子模块。本存储模块是唯一直接操作 SD 卡硬件的地方。

```mermaid
graph TD
    FACTORY["pibot_pendant_v1_0_factory_app"]

    MAIN["pibot_pendant_v1_0_factory_app_main<br/>(main.c - 菜单、OTA 烧写逻辑)"]
    DISPLAY["pibot_pendant_v1_0_factory_app_display<br/>(gfx.c + ili9341.c - 原始帧缓冲)"]
    INPUT["pibot_pendant_v1_0_factory_app_input<br/>(按键、编码器、触摸、蜂鸣器)"]
    STORAGE["⬛ pibot_pendant_v1_0_factory_app_storage<br/>(sdcard.c - 本模块)"]
    TOOLS["pibot_pendant_v1_0_factory_app_tools<br/>(主机端烧写 + 字体脚本)"]

    FACTORY --> MAIN
    FACTORY --> DISPLAY
    FACTORY --> INPUT
    FACTORY --> STORAGE
    FACTORY --> TOOLS

    MAIN -->|sdcard_mount / sdcard_unmount| STORAGE
    MAIN -->|gfx_* 绘制调用| DISPLAY
    MAIN -->|按键 / 编码器 / 触摸读取| INPUT
```

决定启动出厂应用还是主固件的引导程序，已在
[pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) 中说明。

---

## 3. 架构与组件

### 3.1 组件依赖关系图

```mermaid
graph LR
    subgraph "工厂应用存储模块"
        sdcard_c["sdcard.c"]
    end

    subgraph "ESP-IDF 框架"
        VFS["esp_vfs_fat<br/>VFS 之上的 FAT"]
        SDSPI["sdspi_host<br/>SPI ↔ SDMMC 桥接"]
        SPIDRV["spi_common<br/>SPI 总线驱动"]
        SDMMC["sdmmc_cmd<br/>卡信息辅助"]
    end

    subgraph "板级支持"
        HWCFG["hw_config.h<br/>引脚 + 频率常量"]
        FACTLOG["factory_log.h<br/>FACTORY_LOGD 宏<br/>+ 静默辅助"]
    end

    sdcard_c --> VFS
    sdcard_c --> SDSPI
    sdcard_c --> SPIDRV
    sdcard_c --> SDMMC
    sdcard_c --> HWCFG
    sdcard_c --> FACTLOG
```

### 3.2 模块内部符号

| 符号 | 类型 | 可见性 | 用途 |
|---|---|---|---|
| `card` | `static sdmmc_card_t *` | 文件私有 | 指向已挂载的卡描述符；未挂载时为 `NULL` |
| `spi_bus_inited` | `static bool` | 文件私有 | 保证 SPI 总线只初始化一次 |
| `sdcard_mount()` | 函数 | **公共** | 初始化 SPI 总线（仅一次）并挂载 FAT 卷 |
| `sdcard_unmount()` | 函数 | **公共** | 卸载 FAT 卷；保持 SPI 总线继续运行 |

---

## 4. 公共 API

在 `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` 中声明。

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

**操作顺序：**

1. 如果 `card != NULL`，立即返回 `ESP_OK` —— 调用方可以尝试性地调用它，而无需承担重新挂载的开销。
2. 如果 `spi_bus_inited == false`，则使用 `hw_config.h` 中的引脚配置和 `max_transfer_sz = 4096` 调用 `spi_bus_initialize(SD_SPI_HOST, …)`。成功时设置 `spi_bus_inited = true`。
3. 构建 `sdspi_device_config_t`，其中 `gpio_cs = SD_CS`、`host_id = SD_SPI_HOST`。
4. 构建 `sdmmc_host_t`，其中 `slot = SD_SPI_HOST`、`max_freq_khz = SD_FREQ_KHZ`。
5. 调用 `esp_vfs_fat_sdspi_mount()`，其挂载配置为：
   - 设置 `format_if_mount_failed = false` —— 出厂工具绝不能静默擦除用户数据
   - 将打开文件数限制为 `max_files = 4`
   - 启用 `disk_status_check_enable = true`，以便检测操作之间的卡拔出情况
6. 成功后，将卡指针存入 `card`；如果 `FACTORY_LOG_LEVEL` 非零，则通过 `sdmmc_card_print_info` 打印卡信息。

**返回值：**

| 值 | 含义 |
|---|---|
| `ESP_OK` | 卡已挂载（或此前已挂载） |
| 来自 `spi_bus_initialize` 的 `ESP_ERR_*` | SPI 总线初始化失败 |
| 来自 `esp_vfs_fat_sdspi_mount` 的 `ESP_ERR_*` | 未插入卡、卡有问题或 VFS 错误 |

调用方在任何非 `ESP_OK` 返回时都会显示错误状态，并且不会继续执行文件 I/O。
该模块内部不会重试。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

如果 `card != NULL`，则调用 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` 并设置
`card = NULL`。卸载时**不会**释放 SPI 总线（`SD_SPI_HOST`）。
原因请参见 [§6](#6-spi-总线生命周期)。

---

## 5. 硬件配置

所有常量都定义在 `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` 中。

### SD 卡 SPI 总线（`SPI3_HOST` / VSPI）

| 常量 | 值 | 作用 |
|---|---|---|
| `SD_SPI_HOST` | `SPI3_HOST` | ESP32 VSPI 外设 |
| `SD_MOSI` | `GPIO_NUM_23` | SPI MOSI |
| `SD_MISO` | `GPIO_NUM_19` | SPI MISO |
| `SD_CLK` | `GPIO_NUM_18` | SPI 时钟 |
| `SD_CS` | `GPIO_NUM_5` | SD 片选（低电平有效） |
| `SD_FREQ_KHZ` | `20000` | 最高 20 MHz 时钟 |
| `SD_MOUNT_POINT` | `"/sdcard"` | 所有文件 I/O 的 VFS 路径前缀 |

### TFT 显示屏 SPI 总线（`SPI2_HOST` / HSPI）——仅供参考

| 常量 | 值 |
|---|---|
| `TFT_HOST` | `SPI2_HOST` |
| `TFT_MOSI` | `GPIO_NUM_13` |
| `TFT_CLK` | `GPIO_NUM_14` |
| `TFT_MISO` | `GPIO_NUM_12` |
| `TFT_CS` | `GPIO_NUM_15` |

PiBot Pendant v1.0 将 SD 卡和 TFT 分别接到**不同的 ESP32 SPI 外设**
（`SPI3_HOST` 与 `SPI2_HOST`），并使用**不同的 GPIO 引脚**——二者在电气上是相互独立的。
这一点把 PiBot 与两个设备共用同一个 SPI 主机的开发板区分开来。关于卸载后为什么仍然保持
`SPI3_HOST` 存活，请参见 [§6](#6-spi-总线生命周期)。

---

## 6. SPI 总线生命周期

```mermaid
sequenceDiagram
    participant APP as 出厂应用（main.c）
    participant STORE as sdcard.c
    participant SPI3 as SPI3_HOST - SD（VSPI）
    participant SPI2 as SPI2_HOST - TFT（HSPI）

    Note over SPI2: 启动时由 ili9341_init() 初始化 - 完全独立

    APP->>STORE: sdcard_mount()
    STORE->>SPI3: spi_bus_initialize() [仅首次调用]
    Note right of SPI3: spi_bus_inited = true
    STORE->>SPI3: esp_vfs_fat_sdspi_mount()
    SPI3-->>STORE: 卡句柄
    STORE-->>APP: ESP_OK

    APP->>APP: 通过 VFS 调用 fopen / fread / fclose

    APP->>STORE: sdcard_unmount()
    STORE->>SPI3: esp_vfs_fat_sdcard_unmount()
    Note right of SPI3: VFS + SDMMC 主机层已移除<br/>SPI3 总线驱动保持存活<br/>spi_bus_inited 保持为 true

    APP->>STORE: sdcard_mount() [第二次调用，例如在 probe_sd_files 之后]
    STORE->>SPI3: esp_vfs_fat_sdspi_mount() [跳过 spi_bus_initialize]
    SPI3-->>STORE: 卡片手柄
    STORE-->>APP: ESP_OK
```

**为什么 SPI 总线从不释放：**

尽管在此开发板上 `SPI3_HOST` 和 `SPI2_HOST` 是彼此独立的外设，但在每次挂载/卸载周期中都调用
`spi_bus_free()` 然后再调用 `spi_bus_initialize()` 会带来不必要的开销，并可能干扰 ESP-IDF 内部
DMA 通道的记账管理。保持 `SPI3_HOST` 处于活动状态意味着后续的 `sdcard_mount` 调用会跳过总线
初始化，直接进入 `esp_vfs_fat_sdspi_mount`，这样更快，也避免了 IDF 内部状态被破坏的任何风险。
`spi_bus_inited` 标志确保无论发生多少次挂载/卸载周期，`spi_bus_initialize` 在每次上电后最多
只被调用一次。

同样的代码模式也运行在 TFT 和 SD **确实**共用单个 SPI 主机的开发板上——在这些开发板上释放
总线会立即使显示屏失效。PiBot 的双总线布局使这一约束不那么严重，但为了可移植性和安全性，
仍然保留了这种保守的设计。

---

## 7. 挂载 / 卸载状态机

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 上电\nspi_bus_inited = false\ncard = NULL

    Uninitialized --> BusReady : sdcard_mount()\nspi_bus_initialize() 成功\nspi_bus_inited = true

    Uninitialized --> Uninitialized : sdcard_mount()\nspi_bus_initialize() 失败\n（状态不变）

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() 成功\ncard != NULL

    BusReady --> BusReady : sdcard_mount()\n挂载失败（无卡 / 卡损坏）\ncard 保持 NULL

    Mounted --> Mounted : 再次调用 sdcard_mount()\ncard != NULL → 返回 ESP_OK\n（空操作）

    Mounted --> BusReady : sdcard_unmount()\nesp_vfs_fat_sdcard_unmount()\ncard = NULL\nSPI3 总线保持存活

    BusReady --> Mounted : sdcard_mount()\nesp_vfs_fat_sdspi_mount() 成功\n（跳过 spi_bus_initialize）
```

**关键不变量：** `spi_bus_inited` 永远不会被重置为 `false`。一旦 SPI 总线建立起来，它就在工厂
应用会话的整个生命周期内保持建立状态。

---

## 8. 数据流 —— 工厂应用中的 SD 操作

`main.c` 中有三个函数使用此模块。它们都遵循相同的获取 → 使用 → 释放模式，由 `sdcard_mount`
和 `sdcard_unmount` 包裹每一次文件 I/O 会话。

```mermaid
sequenceDiagram
    participant MENU as main.c 菜单
    participant STORE as sdcard.c
    participant VFS as VFS / FAT（/sdcard）
    participant FLASH as esp_partition / esp_ota

    rect rgb(230, 245, 255)
        Note over MENU,VFS: probe_sd_files() - 在启动时以及更新失败后调用
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin")
        VFS-->>MENU: FILE* 或 NULL → 设置 sd_has_fw
        MENU->>VFS: fopen("/sdcard/ui_resources.bin")
        VFS-->>MENU: FILE* 或 NULL → 设置 sd_has_res
        MENU->>STORE: sdcard_unmount()
    end

    rect rgb(230, 255, 230)
        Note over MENU,FLASH: action_sd_update() - “Flash firmware”菜单操作
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK（总线已就绪）
        MENU->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
        MENU->>FLASH: esp_ota_begin(update_part, fw_size)
        loop 以 1 KiB 数据块读取，直至 EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_ota_write(ota_handle, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>FLASH: esp_ota_end() → esp_ota_set_boot_partition()
        MENU->>VFS: 重命名 esp3dfw.bin → esp3dfw.ok  [成功时]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end

    rect rgb(255, 245, 220)
        Note over MENU,FLASH: action_sd_update_res() - '刷新 UI 资源'菜单操作
        MENU->>STORE: sdcard_mount()
        STORE-->>MENU: ESP_OK
        MENU->>VFS: fopen("/sdcard/ui_resources.bin", "rb")
        MENU->>FLASH: esp_partition_erase_range(ui_resources, 0, size)
        loop 按 1 KiB 数据块读取直至 EOF
            MENU->>VFS: fread(buf, 1, 1024, file)
            MENU->>FLASH: esp_partition_write(ui_resources, offset, buf, len)
            MENU->>MENU: draw_progress(percent)
        end
        MENU->>VFS: fclose(file)
        MENU->>VFS: 重命名 ui_resources.bin → ui_resources.ok  [成功时]
        MENU->>STORE: sdcard_unmount()
        MENU->>MENU: esp_restart()
    end
```

### SD 卡文件约定

文件必须放在 SD 卡 FAT 文件系统的根目录下：

| 文件名 | 用途 | 成功时重命名为 | 失败时重命名为 |
|---|---|---|---|
| `esp3dfw.bin` | 主手持控制器固件（OTA 二进制文件） | `esp3dfw.ok` | `esp3dfw.bad` |
| `ui_resources.bin` | UI 图标 / 字体资源分区镜像 | `ui_resources.ok` | `ui_resources.bad` |

每次操作后重命名源文件，可防止下次启动时意外重新刷写，同时在卡上留下诊断痕迹。`.ok` / `.bad`
扩展名让操作人员无需 UART 监视器，即可区分此前成功的运行与失败的运行。

> 关于 `ui_resources.bin` 的二进制格式以及生成方法，请参阅
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) 指南。

---

## 9. 日志控制

### `FACTORY_LOGD` 宏

`sdcard.c` 通过 `FACTORY_LOGD(TAG, ...)` 输出跟踪消息，标签为 `"SDCARD"`。当
`FACTORY_LOG_LEVEL` 非零时，该宏展开为 `ESP_LOGI`；在生产版本中则展开为零开销的空操作：

```c
/* factory_log.h */
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)   /* compiled out */
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 在编译时设定。`sdcard.c` 中的严重错误（`ESP_LOGE`）和警告（`ESP_LOGW`）**不**受该宏控制——它们在所有构建版本中始终处于活动状态。卡信息输出（`sdmmc_card_print_info`）则额外受 `#if FACTORY_LOG_LEVEL` 保护。

### `factory_log_silence_sd_stack()`

ESP-IDF 的 SD/FAT 驱动栈在 `INFO` 级别下输出非常冗长。在调试构建中（`FACTORY_LOG_LEVEL = 1`），sdkconfig 的日志上限会提升到 `INFO`，作用于所有标签，导致 SD 子系统的杂讯大量出现，而这些内容对调试工厂应用自身的逻辑并无价值。`factory_log_silence_sd_stack()` 在运行时应用动态级别覆盖，以抑制八个特定的内部驱动标签：

| 被抑制的标签 | 层级 |
|---|---|
| `sdmmc` | SDMMC 协议层 |
| `vfs_fat_sdmmc` | VFS FAT ↔ SDMMC 桥接层 |
| `sdmmc_periph` | SPI 外设初始化 |
| `sdmmc_req` | SDMMC 请求处理器 |
| `sdmmc_common` | SDMMC 共享辅助函数 |
| `fatfs` | FatFs 库 |
| `sdspi` | SPI ↔ SDMMC 主机驱动 |
| `sd_diskio` | 磁盘 I/O 层 |

该函数在 `main.c` 中首次调用 `sdcard_mount()` 之前被调用。它对 `sdcard.c` 自身使用的 `"SDCARD"` 标签没有任何影响。

> 在 `app_main()` 之前发出的 IDF 内部日志（SPI 闪存初始化、分区表、启动横幅）无法在运行时加以控制。它们由 `sdkconfig.prod_log` 单独抑制，该配置在 `ENABLE_FACTORY_DEBUG_LOG` 为 OFF 时由 `cmake/targets.cmake` 应用。

---

## 10. 设计决策与约束

| 决策 | 理由 |
|---|---|
| `format_if_mount_failed = false` | 工厂工具绝不能静默擦除用户数据。挂载失败会表现为可见的显示错误；SD 卡永远不会被重新格式化。 |
| `max_files = 4` | 工厂应用最多同时打开两个文件。较小的上限可以缩减 FAT 层的内部文件描述符表，从而在内存受限的设备上节省 RAM。 |
| `disk_status_check_enable = true` | 可在 `probe_sd_files` 调用与随后的 `action_sd_update` 调用之间检测到卡的移除，使挂载正确失败，而不是基于过期状态继续操作。 |
| `max_transfer_sz = 4096` | 与闪存循环中的 1 KiB 读取缓冲区相匹配，并为 DMA 引擎留出余量。`SPI_DMA_CH_AUTO` 会自动选择通道。 |
| `SD_FREQ_KHZ = 20000`（20 MHz） | 保守的时钟频率，处于典型 SD 卡的可靠范围之内。一次性固件刷写不需要更高的速度。 |
| SPI 总线永不释放 | 避免每次挂载/卸载周期都产生 `spi_bus_free` / `spi_bus_initialize` 的开销，并消除 IDF 内部 DMA 状态被扰乱的潜在风险。该模式在 TFT 与 SD 共用同一个 SPI 主机的开发板上同样安全。参见 [§6](#6-spi-总线生命周期)。 |
| 可重入挂载保护（`card != NULL`） | 调用者可以在不追踪卡是否已挂载的情况下调用 `sdcard_mount`——当 `probe_sd_files` 与 `action_sd_update*` 连续运行时这很有用。 |
| 一次性 SPI 初始化保护（`spi_bus_inited`） | `spi_bus_initialize` 不是幂等的：在同一主机上调用两次会返回错误。该布尔标志确保它在每次上电时只被调用一次。 |

---

## 11. 文件清单

| 文件 | 作用 |
|---|---|
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` | 模块实现——`sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/sdcard.h` | 公共头文件——声明 `sdcard_mount` / `sdcard_unmount` |
| `boards/pibot_pendant_v1_0/Factory/main/hw_config.h` | 板级引脚与频率常量（`SD_*` 组、`TFT_*` 组） |
| `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` | `FACTORY_LOGD` 宏 + `factory_log_silence_sd_stack()` |

### 相关文档

| 文档 | 关系 |
|---|---|
| [factory\_sdcard.md](factory_sdcard.md) | 同一 `sdcard_mount` / `sdcard_unmount` 模式的跨开发板参考——涵盖所有受支持的开发板、通用设计理由以及 `hw_config.h` 的符号约定 |
| [pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md) | `sdcard_mount` / `sdcard_unmount` 的唯一调用者；实现 `probe_sd_files`、`action_sd_update`、`action_sd_update_res` |
| [pibot\_pendant\_v1\_0\_factory\_app\_display.md](pibot_pendant_v1_0_factory_app_display.md) | 拥有 `SPI2_HOST` 的 ILI9341 显示驱动；§5 与 §6 中所述双总线拓扑的背景 |
| [pibot\_pendant\_v1\_0\_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 在按键按下时启动工厂应用的自定义引导程序；记录 otadata 备份/恢复流程 |
| [pibot\_pendant\_v1\_0\_factory\_app\_tools.md](pibot_pendant_v1_0_factory_app_tools.md) | 用于在无需 SD 卡的情况下进行首次生产刷写的主机端 Python 工具（`flash_all.py`、`flash_factory.py`） |
