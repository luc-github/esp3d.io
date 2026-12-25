---
title: "Factory SD 卡模块（`factory_sdcard`）"
---

# Factory SD 卡模块（`factory_sdcard`）

`factory_sdcard` 模块为 Factory 应用提供 SD 卡的挂载与卸载操作。它是工厂模式固件更新过程中唯一的存储访问层——工厂应用挂载 SD 卡，从卡中读取二进制文件（固件、UI 资源），将其刷写到相应的分区，完成后卸载。

每款受支持的开发板都有自己的 `sdcard.c`，但所有实现在**功能上完全相同**：通过 ESP-IDF 的 `esp_vfs_fat` 进行基于 SPI 的访问，板级引脚编号则通过 `hw_config.h` 注入。

---

## 目录

1. [架构概述](#架构概述)
2. [模块在 Factory 应用中的位置](#模块在工厂应用中的位置)
3. [支持的开发板](#支持的开发板)
4. [公共 API](#公共-api)
5. [内部状态](#内部状态)
6. [挂载流程](#挂载流程)
7. [SPI 总线共享设计](#spi-总线共享设计)
8. [配置参考（`hw_config.h`）](#配置参考hw_configh)
9. [日志](#日志)
10. [依赖](#依赖)
11. [相关模块](#相关模块)

---

## 架构概述

```mermaid
graph TD
    subgraph "工厂应用"
        FM[factory_core / main.c<br/>app_main]
        FUA[factory_update_actions<br/>action_sd_update<br/>action_sd_update_res<br/>probe_sd_files]
        FSD[factory_sdcard<br/>sdcard_mount / sdcard_unmount]
        FGX[factory_graphics<br/>gfx_*]
    end

    subgraph "ESP-IDF 栈"
        SDSPI[driver/sdspi_host<br/>SDSPI_HOST_DEFAULT]
        SPIBUS[driver/spi_common<br/>spi_bus_initialize]
        VFSFAT[esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount]
        SDMMC[sdmmc_cmd<br/>sdmmc_card_t]
    end

    subgraph "Hardware"
        SPI_HW[SPI 总线<br/>MOSI / MISO / CLK]
        CS[CS 引脚]
        SD_CARD[SD 卡<br/>FAT 文件系统]
    end

    FM --> FUA
    FUA -->|sdcard_mount / sdcard_unmount| FSD
    FUA -->|draw_progress / draw_result| FGX
    FSD --> VFSFAT
    FSD --> SDSPI
    FSD --> SPIBUS
    FSD --> SDMMC
    VFSFAT --> SPI_HW
    SDSPI --> CS
    SPI_HW --> SD_CARD
```

---

## 模块在工厂应用中的位置

工厂应用作为独立的 ESP-IDF 应用运行（与主手持控制器固件分开）。`factory_sdcard` 位于存储调用栈的底部——它并不关心读取了哪些文件；该职责属于 [`factory_update_actions`](factory_app.md)。

```mermaid
graph LR
    A[app_main] --> B[factory_menu_system]
    B --> C[factory_input_dispatch]
    C --> D[factory_update_actions]
    D -->|"sdcard_mount()"| E[factory_sdcard]
    D -->|"action_sd_update / probe_sd_files"| F[通过 esp_ota_* 烧写分区]
    D -->|"sdcard_unmount()"| E
    E -->|"SD_MOUNT_POINT 例如 /sdcard"| F
```

`factory_sdcard` 被 `factory_update_actions` 为以下三种操作调用：

| 调用方函数 | `factory_sdcard` 调用 |
|---|---|
| `probe_sd_files` | `sdcard_mount()` → scan files → `sdcard_unmount()` |
| `action_sd_update` | `sdcard_mount()` → stream firmware binary → `sdcard_unmount()` |
| `action_sd_update_res` | `sdcard_mount()` → stream resources binary → `sdcard_unmount()` |

---

## 支持的开发板

下列所有开发板都使用完全相同的 `sdcard_mount` / `sdcard_unmount` 实现。引脚分配各不相同，并且完全通过各开发板的 `hw_config.h` 进行控制。

| 开发板 | 文件路径 |
|---|---|
| `esp32_2432s028r` | `boards/esp32_2432s028r/Factory/main/sdcard.c` |
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/sdcard.c` |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/sdcard.c` |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/sdcard.c` |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/sdcard.c` |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/sdcard.c` |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/sdcard.c` |
| `esp32s3_8048s070c` | `boards/esp32s3_8048s070c/Factory/main/sdcard.c` |
| `esp32s3_bzm_tft35_gt911` | `boards/esp32s3_bzm_tft35_gt911/Factory/main/sdcard.c` |
| `esp32s3_hmi43v3` | `boards/esp32s3_hmi43v3/Factory/main/sdcard.c` |
| `esp32s3_zx3d50ce02s_usrc_4832` | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/sdcard.c` |
| `pibot_pendant_v1_0` | `boards/pibot_pendant_v1_0/Factory/main/sdcard.c` |

---

## 公共 API

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

通过 FAT VFS 将 SD 卡挂载到 `SD_MOUNT_POINT`。

**行为：**
- **幂等**：如果卡已经挂载（`card != NULL`），则立即返回 `ESP_OK`。
- 仅在首次调用时初始化 SPI 总线（由 `spi_bus_inited` 保护）。
- 使用 `esp_vfs_fat_sdspi_mount()` 挂载，其中 `format_if_mount_failed = false` —— 工厂应用**绝不会重新格式化**该卡。
- 启用磁盘状态检查（`disk_status_check_enable = true`）。
- 允许最多 4 个文件同时打开。
- 当 `FACTORY_LOG_LEVEL` 非零时，将卡信息打印到 stdout。

**返回值：**

| 值 | 含义 |
|---|---|
| `ESP_OK` | 卡挂载成功（或此前已挂载） |
| `ESP_ERR_*`（来自 `spi_bus_initialize`） | SPI 总线初始化失败 |
| `ESP_ERR_*`（来自 `esp_vfs_fat_sdspi_mount`） | 挂载失败（卡不存在、格式错误等） |

调用方可以安全地多次调用 `sdcard_mount()` —— 重复调用不会产生任何操作。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

从 VFS 卸载 SD 卡。卸载后 SPI 总线外设会**有意保持已初始化**状态（参见 [SPI 总线共享设计](#spi-总线共享设计)）。

**行为：**
- 若 `card == NULL`（当前未挂载）则不执行任何操作。
- 调用 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`。
- 将 `card` 重置为 `NULL`。
- **不会**调用 `spi_bus_free()`。

---

## 内部状态

该模块使用两个文件作用域的静态变量，因此实现不可重入（可以接受——工厂应用是单任务的）：

```c
static sdmmc_card_t *card = NULL;    // NULL = not mounted
static bool spi_bus_inited = false;  // true once spi_bus_initialize() succeeds
```

```mermaid
stateDiagram-v2
    [*] --> Unmounted : 上电

    Unmounted --> BusInit : sdcard_mount()\n[spi_bus_inited == false]
    BusInit --> Mounted : esp_vfs_fat_sdspi_mount() 成功
    BusInit --> Unmounted : spi_bus_initialize() 失败

    Unmounted --> Mounted : sdcard_mount()\n[spi_bus_inited == true]
    Mounted --> Mounted : sdcard_mount()\n[card != NULL - 空操作]
    Mounted --> Unmounted : sdcard_unmount()
    Unmounted --> Unmounted : sdcard_unmount()\n[card == NULL - 空操作]

    note right of Mounted
        spi_bus_inited 保持为 true
        即使在卸载之后
    end note
```

---

## 挂载流程

```mermaid
flowchart TD
    A([调用了 sdcard_mount]) --> B{card != NULL?}
    B -- 是 --> C([return ESP_OK\n已挂载])
    B -- 否 --> D{spi_bus_inited?}

    D -- 否 --> E["spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)"]
    E --> F{ret == ESP_OK?}
    F -- 否 --> G([return ret\nSPI 初始化失败])
    F -- 是 --> H[spi_bus_inited = true]

    D -- 是 --> I
    H --> I["esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, &host, &slot_config, &mount_config, &card)"]

    I --> J{ret == ESP_OK?}
    J -- 否 --> K([return ret\n挂载失败])
    J -- 是 --> L{FACTORY_LOG_LEVEL != 0?}
    L -- 是 --> M[sdmmc_card_print_info stdout]
    L -- 否 --> N
    M --> N([return ESP_OK])
```

---

## SPI 总线共享设计

许多开发板在 TFT 显示屏驱动与 SD 卡之间共用同一条 SPI 总线。工厂应用在访问 SD 卡之前会先初始化显示屏。

**关键约束**：在卸载 SD 卡之后调用 `spi_bus_free()` 会销毁共享的 SPI 总线，导致显示屏驱动在后续任何重绘（进度条、结果屏幕等）时出现故障。

**解决方案**：`sdcard_unmount()` 从不调用 `spi_bus_free()`。`spi_bus_inited` 标志确保每个电源周期内总线只初始化一次。总线在工厂应用的整个生命周期内保持存活。

```mermaid
sequenceDiagram
    participant App as 工厂应用（主程序）
    participant LCD as LCD 驱动（SPI）
    participant SDCard as factory_sdcard
    participant SPI as SPI 总线硬件

    App->>LCD: lcd_init() - 获取 SPI 总线
    App->>SDCard: sdcard_mount()
    SDCard->>SPI: spi_bus_initialize() [仅首次调用]
    SDCard-->>App: ESP_OK

    App->>SDCard: [通过 FAT VFS 读取固件文件]
    App->>SDCard: sdcard_unmount()
    Note over SDCard,SPI: spi_bus_free() 故意不调用
    SDCard-->>App: 完成

    App->>LCD: draw_progress(), draw_result()
    Note over LCD,SPI: LCD 仍正常工作 - 总线完好
```

> **注意**：此设计仅适用于 factory 应用上下文。主手持控制器固件通过另一种仲裁机制管理 SD 卡共享——参见 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)。

---

## 配置参考（`hw_config.h`）

每块开发板都提供一个 `hw_config.h`，其中定义了 `sdcard.c` 所使用的常量。以下所有符号都必须存在：

| 符号 | 类型 | 说明 |
|---|---|---|
| `SD_MOSI` | `int` / `gpio_num_t` | SPI MOSI GPIO 编号 |
| `SD_MISO` | `int` / `gpio_num_t` | SPI MISO GPIO 编号 |
| `SD_CLK` | `int` / `gpio_num_t` | SPI 时钟 GPIO 编号 |
| `SD_CS` | `int` / `gpio_num_t` | SD 卡片选 GPIO 编号 |
| `SD_SPI_HOST` | `spi_host_device_t` | SPI 外设（例如 `SPI2_HOST`、`SPI3_HOST`） |
| `SD_FREQ_KHZ` | `int` | 最大 SPI 时钟频率，单位 kHz（例如 `4000`） |
| `SD_MOUNT_POINT` | `const char *` | VFS 挂载路径字符串（例如 `"/sdcard"`） |

这些是**唯一**与具体开发板相关的差异——`sdcard.c` 的实现完全与开发板无关。

---

## 日志

| 宏 / 调用 | 生效条件 | 用途 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `FACTORY_LOG_LEVEL != 0` | 调试信息：挂载尝试、挂载成功、卸载确认。在生产版本中由 `factory_log_silence_sd_stack` 屏蔽。 |
| `ESP_LOGE(TAG, ...)` | 始终生效 | 严重错误：SPI 总线初始化失败——无论 `FACTORY_LOG_LEVEL` 如何都始终可见。 |
| `ESP_LOGW(TAG, ...)` | 始终生效 | 警告：挂载失败（卡未插入、文件系统错误等）。 |
| `sdmmc_card_print_info(stdout, card)` | `#if FACTORY_LOG_LEVEL` | 挂载成功时打印卡容量、速度等级和 CID。 |

参见 [`factory_logging`](factory_app.md)，了解 `FACTORY_LOGD` 与 `factory_log_silence_sd_stack` 如何定义，以及它们如何在正常 factory 运行期间抑制冗长的 ESP-IDF SD 协议栈输出。

---

## 依赖

```mermaid
graph LR
    subgraph "factory_sdcard"
        SC["sdcard.c<br/>sdcard_mount()<br/>sdcard_unmount()"]
    end

    subgraph "ESP-IDF"
        VF["esp_vfs_fat<br/>esp_vfs_fat_sdspi_mount<br/>esp_vfs_fat_sdcard_unmount"]
        SH["driver/sdspi_host<br/>sdspi_device_config_t<br/>SDSPI_HOST_DEFAULT"]
        SB["driver/spi_common<br/>spi_bus_initialize<br/>spi_bus_config_t"]
        SM["sdmmc_cmd<br/>sdmmc_card_t<br/>sdmmc_card_print_info"]
        EL["esp_log<br/>ESP_LOGE / ESP_LOGW"]
    end

    subgraph "板级层"
        HW["hw_config.h<br/>SD_MOSI, SD_MISO, SD_CLK<br/>SD_CS, SD_SPI_HOST<br/>SD_FREQ_KHZ, SD_MOUNT_POINT"]
    end

    subgraph "工厂应用"
        FL["factory_log.h<br/>FACTORY_LOGD<br/>FACTORY_LOG_LEVEL"]
    end

    SC --> VF
    SC --> SH
    SC --> SB
    SC --> SM
    SC --> EL
    SC --> HW
    SC --> FL
```

**使用的 ESP-IDF API：**

| API | 头文件 | 用途 |
|---|---|---|
| `spi_bus_initialize()` | `driver/spi_common.h` | 初始化 SPI 总线外设（每个上电周期一次） |
| `SDSPI_DEVICE_CONFIG_DEFAULT()` | `driver/sdspi_host.h` | 将 SD SPI 插槽配置初始化为安全默认值 |
| `SDSPI_HOST_DEFAULT()` | `driver/sdspi_host.h` | 将 SDSPI 主机配置初始化为安全默认值 |
| `esp_vfs_fat_sdspi_mount()` | `esp_vfs_fat.h` | 通过 SPI 将 FAT 文件系统挂载到 VFS |
| `esp_vfs_fat_sdcard_unmount()` | `esp_vfs_fat.h` | 从 VFS 正常卸载 FAT 文件系统 |
| `sdmmc_card_print_info()` | `sdmmc_cmd.h` | 将卡信息打印到标准输出（仅调试构建版本） |

## 相关模块

| 模块 | 关系 |
|---|---|
| [`factory_update_actions`](factory_app.md) | **主要调用方** —— 用 `sdcard_mount()` / `sdcard_unmount()` 包装每一次基于 SD 的刷写操作 |
| [`factory_logging`](factory_app.md) | 提供 `FACTORY_LOGD` 宏以及 `sdcard.c` 内部使用的 `factory_log_silence_sd_stack` |
| [`factory_lcd_drivers`](factory_app.md) | 在许多开发板上与 LCD 驱动共用 SPI 总线 —— 这也是卸载时从不调用 `spi_bus_free()` 的原因 |
| [`factory_core`](factory_app.md) | 顶层 factory 应用入口；驱动整体的挂载 → 刷写 → 卸载生命周期 |
| [`bsp_bus_drivers`](Hardware_Peripheral_Drivers.md) | 主固件的 SPI/I2C 总线抽象层 —— factory 应用**不使用**它；factory 直接管理 SPI |
| [`filesystem`（主固件）](Core_Platform_and_Infrastructure.md) | 主固件的 SD 抽象层（`esp3d_sd.h`、`esp_sd_spi.cpp`）—— 代码路径与生命周期不同；共存细节参见 [`shared_sd_mechanism_V2.md`](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) |
