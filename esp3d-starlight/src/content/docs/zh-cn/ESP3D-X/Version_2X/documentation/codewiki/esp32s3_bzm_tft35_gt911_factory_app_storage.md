---
title: "esp32s3_bzm_tft35_gt911_factory_app_storage"
---

# esp32s3_bzm_tft35_gt911_factory_app_storage

用于 ESP32-S3 BZM TFT3.5" GT911 出厂/恢复应用程序的 SD 卡存储驱动。该模块提供了出厂应用访问外部存储器的唯一入口，用于通过 SPI 挂载 SD 卡、从中读取固件和 UI 资源二进制文件，并在每次操作后干净地卸载。

---

## 概述

存储模块是一个单文件子系统（`sdcard.c`），它将 ESP-IDF 的 `sdspi_host` + `esp_vfs_fat` 封装为两个简单操作：**挂载**和**卸载**。它刻意保持极简——所有业务逻辑（文件探测、OTA 写入、分区刷写）都位于出厂应用的主模块中。该模块只负责 SPI 总线生命周期和 FAT-VFS 挂载点。

### 关键特性

| 属性 | 值 |
|---|---|
| 接口 | SPI（`sdspi_host`） |
| 文件系统 | 通过 `esp_vfs_fat` 的 FAT |
| 挂载点 | 由 `hw_config.h` 中的 `SD_MOUNT_POINT` 定义 |
| 最大打开文件数 | 4 |
| 失败时自动格式化 | 禁用 |
| 磁盘状态检查 | 启用 |
| 卸载时的 SPI 总线拆除 | **否** —— 总线保持存活，以避免干扰 TFT 显示屏 |

---

## 架构

存储模块位于出厂应用层内，处于主编排逻辑之下一层、ESP-IDF SPI / FAT 驱动之上一层。

```mermaid
graph TD
    subgraph Factory_Application ["工厂应用程序 - esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["main.c\n（应用编排器）"]
        STORAGE["sdcard.c\n← 本模块 →\nsdcard_mount()\nsdcard_unmount()"]
        DISPLAY["gfx.c + st7796.c\n（显示）"]
        INPUT["buttons.c + encoder.c\ntouch.c + buzzer.c\n（输入）"]
    end

    subgraph ESP_IDF_Drivers ["ESP-IDF 驱动"]
        SPI_DRV["spi_master / sdspi_host"]
        FAT_DRV["esp_vfs_fat\nsdmmc_cmd"]
        VFS["POSIX VFS\n（fopen / fread / fclose）"]
    end

    SD_HW["SD 卡\n（SPI）"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    STORAGE --> SPI_DRV
    STORAGE --> FAT_DRV
    FAT_DRV --> VFS
    SPI_DRV --> SD_HW
    MAIN -->|"fopen / fread / fwrite\n经由 VFS"| VFS
```

### 模块在板级层次结构中的位置

```mermaid
graph LR
    BSP["esp32s3_bzm_tft35_gt911_bsp\n(board_init、LVGL、触摸)"]
    FACTORY["esp32s3_bzm_tft35_gt911\n_factory_app"]
    MAIN_MOD["_factory_app_main"]
    DISPLAY_MOD["_factory_app_display"]
    INPUT_MOD["_factory_app_input"]
    STORAGE_MOD["_factory_app_storage ◄"]
    TOOLS_MOD["_factory_app_tools"]

    FACTORY --> MAIN_MOD
    FACTORY --> DISPLAY_MOD
    FACTORY --> INPUT_MOD
    FACTORY --> STORAGE_MOD
    FACTORY --> TOOLS_MOD
    BSP -.->|"正常运行 BSP\n（独立二进制）"| FACTORY
```

---

## 组件关系

```mermaid
classDiagram
    class sdcard_storage {
        -sdmmc_card_t* card
        -bool spi_bus_inited
        +sdcard_mount() esp_err_t
        +sdcard_unmount() void
    }

    class hw_config {
        <<header>>
        +SD_MOSI : gpio_num_t
        +SD_MISO : gpio_num_t
        +SD_CLK  : gpio_num_t
        +SD_CS   : gpio_num_t
        +SD_SPI_HOST : spi_host_device_t
        +SD_FREQ_KHZ : int
        +SD_MOUNT_POINT : const char*
    }

    class factory_app_main {
        +probe_sd_files()
        +action_sd_update()
        +action_sd_update_res()
    }

    class esp_vfs_fat {
        <<ESP-IDF>>
        +esp_vfs_fat_sdspi_mount()
        +esp_vfs_fat_sdcard_unmount()
    }

    class sdspi_host {
        <<ESP-IDF>>
        +spi_bus_initialize()
        +SDSPI_HOST_DEFAULT()
        +SDSPI_DEVICE_CONFIG_DEFAULT()
    }

    sdcard_storage ..> hw_config : 读取引脚配置
    sdcard_storage --> esp_vfs_fat : 挂载 FAT 文件系统
    sdcard_storage --> sdspi_host : 初始化 SPI 总线
    factory_app_main --> sdcard_storage : 调用挂载/卸载
    factory_app_main ..> esp_vfs_fat : 使用 VFS（fopen/fread）
```

---

## API 参考

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

使用 SPI 将 SD 卡挂载到 `SD_MOUNT_POINT`。

**行为：**

1. 若已挂载则立即返回 `ESP_OK` —— 通过 `card != NULL` 实现幂等保护。
2. 仅初始化一次 SPI 总线（`spi_bus_initialize`）—— 由 `spi_bus_inited` 保护；后续调用会跳过此步骤。
3. 使用 `SD_CS` 和 `SD_SPI_HOST` 配置 SDSPI 设备。
4. 通过 `esp_vfs_fat_sdspi_mount` 挂载，采用以下策略：
   - `format_if_mount_failed = false` —— 绝不以破坏性方式格式化卡
   - `max_files = 4`
   - `disk_status_check_enable = true`
5. 当 `FACTORY_LOG_LEVEL` 非零时，将卡信息打印到 `stdout`。

**返回值：** 成功时返回 `ESP_OK`，否则返回 SPI 总线初始化或 FAT 挂载中出现的第一个 `esp_err_t` 错误。

**错误处理：** 错误通过 `ESP_LOGE` 记录（始终可见）。调用方检查返回值，并通过显示模块向用户显示状态信息。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

卸载 SD 卡并释放 FAT 层，但**有意保留 SPI 总线**。

**行为：**

1. 若 `card == NULL`，则不执行任何操作。
2. 调用 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)` 并将 `card` 重置为 `NULL`。
3. **不会**调用 `spi_bus_free`——这是有意为之，以避免与共用或依赖同一 SPI 外设状态的 ST7796 TFT 显示屏驱动发生冲突。该总线在下次调用 `sdcard_mount` 时仍可重新使用。

---

## 静态状态

| 变量 | 类型 | 用途 |
|---|---|---|
| `card` | `sdmmc_card_t *` | 由 `esp_vfs_fat_sdspi_mount` 返回的句柄；卸载时为 `NULL` |
| `spi_bus_inited` | `bool` | 防止在重复的挂载/卸载周期中重复初始化 SPI 总线 |

这两个变量都是文件静态的，使整个模块成为单例——对于这种单任务工厂应用来说是合适的。

---

## 数据流

### 挂载流程

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant SPIDRV as spi_master
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_mount()
    alt 已挂载（card != NULL）
        STORE-->>MAIN: ESP_OK（无操作）
    else 首次挂载 / 卸载后重新挂载
        alt SPI 总线尚未初始化
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / 错误
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / 错误
        STORE-->>MAIN: ESP_OK / 错误
    end
```

### 卸载流程

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card != NULL
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        STORE->>STORE: card = NULL
        Note over STORE: spi_bus_inited 保持为 true\nSPI 总线仍处于活动状态
    end
    STORE-->>MAIN: (void)
```

---

## 工厂应用中的使用模式

SD 卡不会永久保持挂载状态。`main.c` 中的每个使用者都遵循相同的**挂载 → 使用 → 卸载**模式：

```mermaid
flowchart TD
    START([用户操作 / 启动])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{挂载成功？}
    USE["fopen / fread / fwrite\n（通过 VFS 的 POSIX）"]
    UNMOUNT["sdcard_unmount()"]
    ERR["在显示屏上显示错误\n颜色为红色"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- 否 --> ERR
    CHECK -- 是 --> USE
    USE --> UNMOUNT
```

### 调用方汇总

| `main.c` 中的调用方 | 调用时机 | 用途 |
|---|---|---|
| `probe_sd_files()` | 启动时以及任何刷写操作失败之后 | 检测 `esp3dfw.bin` / `ui_resources.bin` 是否存在，以启用或置灰菜单项 |
| `action_sd_update()` | 用户选择 "SD → app0" 或 "SD → app1" | 读取 `esp3dfw.bin`，并通过 `esp_ota_write` 以 1 KB 为单位写入目标 OTA 分区；成功或失败后都会调用 `sdcard_unmount` |
| `action_sd_update_res()` | 用户选择 "SD → resources" | 读取 `ui_resources.bin`，并通过 `esp_partition_write` 直接写入 `ui_resources` 数据分区；刷写前校验 16 字节的构建头 |

---

## 刷写操作流程

此图展示了存储模块如何参与完整的固件更新流程：

```mermaid
flowchart TD
    A([用户选择 SD 更新]) --> B["sdcard_mount()"]
    B --> C{挂载成功？}
    C -- 否 --> D["显示 'No SD card!' 状态"]
    C -- 是 --> E["fopen(esp3dfw.bin)"]
    E --> F{找到文件？}
    F -- 否 --> G["显示 'No esp3dfw.bin!' 状态"]
    G --> H["sdcard_unmount()"]
    F -- 是 --> I["校验文件大小\n与分区大小"]
    I --> J{大小有效？}
    J -- 否 --> K["显示 'Invalid size!' 状态\nsdcard_unmount()"]
    J -- 是 --> L["esp_ota_begin()"]
    L --> M["循环：fread 读取 1 KB 数据块\n→ esp_ota_write\n→ draw_progress()"]
    M --> N{所有字节都已写入？}
    N -- 错误 --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- 是 --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\n重命名为 esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## 日志记录

本模块中的日志记录遵循 factory-app 约定：

| 宏 | 可见性 | 用途 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | 仅在 `FACTORY_LOG_LEVEL != 0` 时 | 详细进度：开始挂载、已挂载路径、已卸载 |
| `ESP_LOGE(TAG, ...)` | 始终 | 致命错误：SPI 总线初始化失败、挂载失败 |
| `ESP_LOGW(TAG, ...)` | 始终 | 非致命警告：挂载失败（卡不存在） |

### SD 堆栈静默

在应用程序启动时，`factory_log_silence_sd_stack()`（来自 `factory_log.h`）会将所有 ESP-IDF SD 子系统的日志标签设置为 `ESP_LOG_NONE`：

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

这样可以防止 ESP-IDF SD 堆栈冗长的初始化输出干扰 factory app 的控制台。`sdcard.c` 自身的错误仍会输出，因为它们直接使用 `ESP_LOGE` / `ESP_LOGW`——这些错误不会被应用于 SDK 驱动的按标签过滤器所抑制。

---

## 设计决策

### 卸载后保留 SPI 总线

为 SD 卡初始化的 SPI 总线永远不会被释放，即使在 `sdcard_unmount` 之后也是如此。这一点在源代码中有直接说明：

> *"保持 SPI 总线已初始化——释放它可能干扰 TFT SPI。该总线将在下次挂载时被复用。"*

同一个 factory app 中的 ST7796 显示驱动（`st7796.c`）也使用 SPI。在 SD 访问之间调用 `spi_bus_free` 有可能干扰显示外设。在这种受限的、单任务的 factory 场景中没有外部资源仲裁层，保留总线是正确的取舍。

### 不自动格式化

`format_if_mount_failed = false` 确保 factory app 绝不会意外破坏 SD 卡的内容。这一点至关重要：SD 卡通常是技术人员的卡，可能存有用于不同开发板的多个固件二进制文件。

### 按需挂载 / 卸载

SD 卡仅在每次操作期间挂载，操作完成后立即卸载。这使得 FAT 层在显示密集型渲染期间保持非活动状态，并避免开发板在操作中途断电时使卡处于不一致状态。

### 幂等的挂载保护

`sdcard_mount` 开头的 `card != NULL` 检查使该函数可以安全地多次调用，而不会重复初始化 FAT 层。这一点很重要，因为 `probe_sd_files` 既在启动时调用，也在某些故障恢复路径之后调用——调用者无需自行跟踪挂载状态。

---

## 硬件配置

所有引脚分配和总线参数都集中在 `hw_config.h` 中。存储模块读取以下常量：

| 常量 | 作用 |
|---|---|
| `SD_MOSI` | 输出到 SD 卡的 SPI 数据 |
| `SD_MISO` | 从 SD 卡输入的 SPI 数据 |
| `SD_CLK` | SPI 时钟 |
| `SD_CS` | SD 卡片选（低电平有效） |
| `SD_SPI_HOST` | ESP-IDF SPI 主机标识符（例如 `SPI2_HOST`） |
| `SD_FREQ_KHZ` | SD 访问的最大 SPI 时钟频率 |
| `SD_MOUNT_POINT` | VFS 挂载路径（例如 `"/sdcard"`） |

SPI 总线配置为 `max_transfer_sz = 4096` 字节，并使用 `SPI_DMA_CH_AUTO` 自动选择 DMA 通道。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app_main](esp32s3_bzm_tft35_gt911_factory_app_main.md) | 直接调用方——调用 `sdcard_mount` / `sdcard_unmount`，并通过 VFS 执行所有 POSIX 文件 I/O |
| [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 共用 SPI 外设（ST7796）；之所以有意保留 SPI 总线，正是因为这种共同依赖关系 |
| [esp32s3_bzm_tft35_gt911_factory_app_input](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 无直接依赖；输入事件通过 `main.c` 间接触发 SD 操作 |
| [esp32s3_bzm_tft35_gt911_factory_app_tools](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | 主机侧刷写脚本，用于最初烧录基于 SD 的二进制文件；运行时不依赖本模块 |
| [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) | 正常运行固件的开发板支持包；在工厂应用执行期间不生效 |

对于采用相同工厂应用模式的其他开发板上的类似存储模块，参见：
- [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md)
- [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md)

关于更广泛的工厂应用背景（分区布局、bootloader 交互、OTA 流程），参见 [`factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)。
