---
title: "esp32s3_hmi43v3_factory_app_storage"
---

# esp32s3_hmi43v3_factory_app_storage

ESP32-S3 HMI43V3 工厂/恢复应用的 SD 卡存储驱动。本模块提供唯一的外部存储访问入口：它通过 SPI 挂载 SD 卡，将其暴露为一个 POSIX VFS 路径，并在每次操作之后干净地卸载。所有业务逻辑（文件探测、OTA 写入、分区刷写）都位于[工厂应用主模块](esp32s3_hmi43v3_factory_app_main.md)中；本模块只负责 SPI 总线的生命周期以及 FAT-VFS 挂载点。

---

## 概述

存储模块是一个单文件子系统（`sdcard.c`），它把 ESP-IDF 的 `sdspi_host` + `esp_vfs_fat` 封装为两个简单操作：**挂载**和**卸载**。

### 关键特性

| 属性 | 值 |
|----------|-------|
| 接口 | SPI（`sdspi_host`） |
| 文件系统 | 通过 `esp_vfs_fat` 实现的 FAT |
| 挂载点 | 由 `hw_config.h` 中的 `SD_MOUNT_POINT` 定义 |
| 最大打开文件数 | 4 |
| 失败时自动格式化 | **已禁用** —— 工厂应用绝不能重新格式化用户的卡 |
| 磁盘状态检查 | 已启用 |
| 卸载时拆除 SPI 总线 | **否** —— 总线在各次操作之间保持存活（参见[设计决策](#设计决策)） |
| RTOS 任务 | 无 —— 所有操作都在主工厂任务中同步运行 |

---

## 模块在工厂应用中的位置

该存储子模块是共同构成 [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) 的五个子模块之一：

```mermaid
graph TD
    FACTORY["esp32s3_hmi43v3_factory_app"]

    FACTORY --> MAIN["esp32s3_hmi43v3_factory_app_main\nmain.c - 菜单编排、OTA 逻辑"]
    FACTORY --> DISPLAY["esp32s3_hmi43v3_factory_app_display\ngfx.c + rm68120.c - 帧缓冲与 i80 LCD 驱动"]
    FACTORY --> INPUT["esp32s3_hmi43v3_factory_app_input\n触摸 / 按键 / 编码器 / 蜂鸣器（在此开发板上大多为空操作）"]
    FACTORY --> STORAGE["esp32s3_hmi43v3_factory_app_storage\nsdcard.c - SPI SD 卡挂载/卸载"]
    FACTORY --> TOOLS["esp32s3_hmi43v3_factory_app_tools\nflash_all.py / flash_factory.py / 字体与快照工具"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| STORAGE
    MAIN -. "fopen / fread / fwrite\n经由 POSIX VFS" .-> STORAGE

    style STORAGE fill:#d0e8ff,stroke:#2277cc,color:#000
```

> 只有 `main.c` 会调用此模块。显示与输入子模块没有存储依赖。

---

## 架构

```mermaid
graph LR
    subgraph "工厂应用程序（主任务）"
        MAIN["main.c\napp_main / probe_sd_files\naction_sd_update\naction_sd_update_res"]
    end

    subgraph "esp32s3_hmi43v3_factory_app_storage（sdcard.c）"
        SDMOUNT["sdcard_mount()"]
        SDUNMOUNT["sdcard_unmount()"]
        STATE["模块状态\nsdmmc_card_t *card\nbool spi_bus_inited"]
    end

    subgraph "ESP-IDF 驱动"
        SPIDRV["spi_bus_initialize()\nSPI_DMA_CH_AUTO"]
        VFSFAT["esp_vfs_fat_sdspi_mount()\nesp_vfs_fat_sdcard_unmount()"]
        SDSPI["driver/sdspi_host\nsdmmc_cmd"]
        POSIX["POSIX VFS\n（fopen / fread / fclose）"]
    end

    subgraph "硬件"
        SPIBUS["SPI 总线\n（SD_SPI_HOST）"]
        SDCARD["MicroSD 卡\nFAT32"]
    end

    MAIN -->|"sdcard_mount()"| SDMOUNT
    MAIN -->|"sdcard_unmount()"| SDUNMOUNT
    MAIN -. "通过 VFS 执行 fopen / fread" .-> POSIX
    SDMOUNT --> STATE
    SDUNMOUNT --> STATE
    SDMOUNT --> SPIDRV
    SDMOUNT --> VFSFAT
    SDUNMOUNT --> VFSFAT
    VFSFAT --> SDSPI
    VFSFAT --> POSIX
    SPIDRV --> SPIBUS
    SDSPI --> SPIBUS
    SPIBUS --> SDCARD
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
    factory_app_main --> sdcard_storage : 调用挂载 / 卸载
    factory_app_main ..> esp_vfs_fat : 使用 VFS（fopen / fread）
```

---

## 硬件配置

所有 GPIO 分配和时序常量都在 `hw_config.h` 中定义（该头文件与具体开发板相关，不属于此子模块）。此模块仅引用以下宏：

| 常量 | 作用 |
|----------|------|
| `SD_MOSI` | 输出到 SD 卡的 SPI 数据 |
| `SD_MISO` | 从 SD 卡输入的 SPI 数据 |
| `SD_CLK` | SPI 时钟 |
| `SD_CS` | SD 卡片选（低电平有效） |
| `SD_SPI_HOST` | ESP-IDF SPI 主机标识符（例如 `SPI2_HOST`） |
| `SD_FREQ_KHZ` | SD 访问的最大 SPI 时钟频率（kHz） |
| `SD_MOUNT_POINT` | VFS 挂载路径（例如 `"/sdcard"`） |

SPI 总线配置为 `max_transfer_sz = 4096` 字节，并使用 `SPI_DMA_CH_AUTO` 自动选择 DMA 通道。

> **开发板背景：** 在 HMI43V3 上，RM68120 显示屏使用 **16 位 i80 并行总线**，而非 SPI。因此 SD 卡是 `SD_SPI_HOST` 外设上唯一的 SPI 设备。物理引脚分配请参见 [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)。

### VFS FAT 挂载参数

| 参数 | 值 | 理由 |
|-----------|-------|-----------|
| `format_if_mount_failed` | `false` | 绝不能静默地重新格式化技术人员的卡 |
| `max_files` | `4` | 对工厂流程而言足够（固件 + 资源 + 备用句柄） |
| `allocation_unit_size` | `0` | 使用文件系统的默认簇大小 |
| `disk_status_check_enable` | `true` | 启用硬件级的卡在位检测 |

---

## API 参考

### `sdcard_mount`

```c
esp_err_t sdcard_mount(void);
```

将 SD 卡以 FAT VFS 的形式挂载到 `SD_MOUNT_POINT`。

**行为：**

1. **幂等保护** —— 如果 `card != NULL`，函数会立即返回 `ESP_OK`，不会重新初始化任何内容。
2. 首次调用时使用 `spi_bus_initialize()` 并以 `SPI_DMA_CH_AUTO` 初始化 SPI 总线。后续调用（在卸载之后）会跳过初始化步骤，因为 `spi_bus_inited` 仍为 `true`。
3. 使用 `hw_config.h` 中开发板的 CS 引脚和频率配置 SDSPI 设备。
4. 调用 `esp_vfs_fat_sdspi_mount()`，在 `SD_MOUNT_POINT` 处把该卡注册到 VFS 中。
5. 当 `FACTORY_LOG_LEVEL` 非零时，通过 `sdmmc_card_print_info()` 打印卡的几何信息。

**返回值：**

| 值 | 含义 |
|-------|---------|
| `ESP_OK` | 卡挂载成功（或此前已挂载） |
| `ESP_ERR_*`（来自 `spi_bus_initialize`） | SPI 总线初始化失败 —— 使用 `ESP_LOGE` 记录 |
| `ESP_ERR_*`（来自 `esp_vfs_fat_sdspi_mount`） | FAT 挂载失败（例如卡不存在）—— 使用 `ESP_LOGW` 记录 |

**调用方责任：** 在 `SD_MOUNT_POINT` 处执行任何文件 I/O 之前，必须始终检查返回值。

---

### `sdcard_unmount`

```c
void sdcard_unmount(void);
```

卸载 FAT VFS 并清除内部的卡句柄。

**行为：**

1. 如果 `card == NULL`（未挂载），该函数为空操作，直接静默返回。
2. 调用 `esp_vfs_fat_sdcard_unmount()` 并设置 `card = NULL`。
3. **不释放 SPI 总线。** `spi_bus_inited` 保持为 `true`，因此已初始化的总线可以在下一次 `sdcard_mount()` 调用中复用，无需承担重新初始化的开销。

---

## 静态状态

| 变量 | 类型 | 用途 |
|----------|------|---------|
| `card` | `sdmmc_card_t *` | 由 `esp_vfs_fat_sdspi_mount` 返回的句柄；未挂载时为 `NULL` |
| `spi_bus_inited` | `bool` | 防止在重复的挂载/卸载循环中重复初始化 SPI 总线 |

这两个变量都是文件静态的，使该模块成为单例——对于这种单任务工厂应用来说是合适的。

---

## 状态模型

```mermaid
stateDiagram-v2
    [*] --> UNINITIALIZED : 上电\ncard=NULL, spi_bus_inited=false

    UNINITIALIZED --> BUS_INIT_FAILED : spi_bus_initialize() != ESP_OK
    BUS_INIT_FAILED --> UNINITIALIZED : 调用方重试 sdcard_mount()

    UNINITIALIZED --> BUS_READY : spi_bus_initialize() == ESP_OK\nspi_bus_inited = true

    BUS_READY --> MOUNT_FAILED : esp_vfs_fat_sdspi_mount() != ESP_OK
    MOUNT_FAILED --> BUS_READY : 调用方重试 sdcard_mount()

    BUS_READY --> MOUNTED : esp_vfs_fat_sdspi_mount() == ESP_OK\ncard != NULL

    MOUNTED --> MOUNTED : 再次调用 sdcard_mount()\n（立即返回 ESP_OK）

    MOUNTED --> BUS_READY : sdcard_unmount()\ncard = NULL\nspi_bus_inited 保持为 true

    BUS_READY --> MOUNTED : 重试 sdcard_mount()\n（跳过 spi_bus_initialize）
```

| 状态 | `card` | `spi_bus_inited` |
|-------|--------|-----------------|
| `UNINITIALIZED` | `NULL` | `false` |
| `BUS_READY` | `NULL` | `true` |
| `MOUNTED` | 有效指针 | `true` |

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
    else 首次挂载或卸载后重新挂载
        alt SPI 总线尚未初始化
            STORE->>SPIDRV: spi_bus_initialize(SD_SPI_HOST, bus_cfg, SPI_DMA_CH_AUTO)
            SPIDRV-->>STORE: ESP_OK / 错误
            alt 错误
                STORE-->>MAIN: 返回错误（ESP_LOGE）
            end
            Note over STORE: spi_bus_inited = true
        end
        STORE->>FATDRV: esp_vfs_fat_sdspi_mount(SD_MOUNT_POINT, host, slot, mount_cfg, &card)
        FATDRV-->>STORE: ESP_OK / 错误
        alt 错误
            STORE-->>MAIN: 返回错误（ESP_LOGW）
        else 成功
            Note over STORE: card != NULL
            STORE-->>MAIN: ESP_OK
        end
    end
```

### 卸载流程

```mermaid
sequenceDiagram
    participant MAIN as main.c
    participant STORE as sdcard.c
    participant FATDRV as esp_vfs_fat

    MAIN->>STORE: sdcard_unmount()
    alt card == NULL
        Note over STORE: 空操作，静默返回
    else card 已挂载
        STORE->>FATDRV: esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)
        FATDRV-->>STORE: (void)
        Note over STORE: card = NULL\nspi_bus_inited 保持为 true
        STORE-->>MAIN: (void)
    end
```

---

## 工厂应用中的使用模式

SD 卡从不永久保持挂载状态。`main.c` 中的每个使用者都遵循相同的**挂载 → 使用 → 卸载**模式：

```mermaid
flowchart TD
    START([用户操作或启动])
    PROBE["probe_sd_files()"]
    FW_UPDATE["action_sd_update()"]
    RES_UPDATE["action_sd_update_res()"]

    MOUNT["sdcard_mount()"]
    CHECK{挂载成功？}
    USE["fopen / fread / fwrite\n（通过 VFS 使用 POSIX，位于 SD_MOUNT_POINT）"]
    UNMOUNT["sdcard_unmount()"]
    ERR["在显示屏上显示错误状态\n（红色文字）"]

    START --> PROBE & FW_UPDATE & RES_UPDATE
    PROBE & FW_UPDATE & RES_UPDATE --> MOUNT
    MOUNT --> CHECK
    CHECK -- 否 --> ERR
    CHECK -- 是 --> USE
    USE --> UNMOUNT
```

### 调用方汇总

| `main.c` 中的调用方 | 调用时机 | SD 卡用途 |
|--------------------|--------------|-----------------|
| `probe_sd_files()` | 启动时以及某些故障恢复路径之后 | 检测 `esp3dfw.bin` / `ui_resources.bin` 是否存在，以启用或置灰菜单项；扫描完成后立即卸载 |
| `action_sd_update()` | 用户在 "SD → app0" 或 "SD → app1" 上触摸确认（✓） | 通过 `fread` 以 1 KB 为单位读取 `esp3dfw.bin`，并通过 `esp_ota_write` 写入 OTA 分区；完成后重命名为 `.ok` / `.bad` |
| `action_sd_update_res()` | 用户在 "SD → resources" 上触摸确认（✓） | 读取 `ui_resources.bin`，校验 16 字节构建头，并通过 `esp_partition_write` 直接写入 `ui_resources` 数据分区 |

---

## 刷写操作流程

此图展示了存储模块如何参与从用户菜单选择到重启的完整固件更新流程：

```mermaid
flowchart TD
    A([用户选择 SD 固件更新]) --> B["sdcard_mount()"]
    B --> C{挂载成功？}
    C -- 否 --> D["显示 'No SD card!' 状态\n(sdcard_unmount 为空操作)"]
    C -- 是 --> E["fopen(esp3dfw.bin)"]
    E --> F{找到文件？}
    F -- 否 --> G["显示 'No esp3dfw.bin!'\nfclose\nsdcard_unmount()"]
    F -- 是 --> I["校验文件大小\n与目标分区大小对比"]
    I --> J{大小是否有效？}
    J -- 否 --> K["显示 'Invalid size!'\nfclose\nsdcard_unmount()"]
    J -- 是 --> L["esp_ota_begin()"]
    L --> M["循环：fread 读取 1 KB 数据块\n-> esp_ota_write\n-> draw_progress()"]
    M --> N{所有字节都已写入？}
    N -- 错误 --> O["esp_ota_abort()\nfclose\nsdcard_unmount()"]
    N -- 是 --> P["esp_ota_end()\nesp_ota_set_boot_partition()"]
    P --> Q["fclose\n重命名为 esp3dfw.ok\nsdcard_unmount()"]
    Q --> R["esp_restart()"]
```

---

## 日志

| 宏 | 可见性 | 用途 |
|-------|-----------|---------|
| `FACTORY_LOGD(TAG, ...)` | 仅当 `FACTORY_LOG_LEVEL != 0` 时 | 详细进度信息：开始挂载、已挂载路径、已挂载保护、已卸载 |
| `ESP_LOGE(TAG, ...)` | 始终 | 致命错误：SPI 总线初始化失败 |
| `ESP_LOGW(TAG, ...)` | 始终 | 非致命警告：FAT 挂载失败（卡不存在或不可读） |
| `sdmmc_card_print_info(stdout, card)` | 仅当 `FACTORY_LOG_LEVEL != 0` 时 | 挂载成功时打印卡的几何信息（容量、速度等级、总线宽度） |

### SD 堆栈静默

在应用程序启动时，`factory_log_silence_sd_stack()`（来自 `factory_log.h`）将所有 ESP-IDF SD 子系统的日志标签设置为 `ESP_LOG_NONE`：

```
sdmmc, vfs_fat_sdmmc, sdmmc_periph, sdmmc_req,
sdmmc_common, fatfs, sdspi, sd_diskio
```

这可以避免 ESP-IDF SD 协议栈冗长的初始化输出干扰工厂应用的控制台。`sdcard.c` 自身的错误仍然始终可见，因为它们直接使用 `ESP_LOGE` / `ESP_LOGW` —— 这些日志会绕过应用于 SDK 驱动程序的按标签过滤器。

---

## 设计决策

### 卸载后保留 SPI 总线

SPI 总线在首次调用 `sdcard_mount()` 时初始化一次，并且**从不释放**，即使在 `sdcard_unmount()` 之后也是如此。源码中的行内注释写道：

> *"保持 SPI 总线处于已初始化状态 —— 释放它可能干扰 TFT SPI。总线将在下次挂载时复用。"*

**开发板相关说明：** 在 HMI43V3 上，RM68120 显示屏使用 **i80 并行总线**（而非 SPI），因此没有 TFT 设备与 `SD_SPI_HOST` 争用。该行内注释沿用了 BSP 集合中所有开发板共用的工厂应用通用模板中的写法（在诸如 `esp32s3_bzm_tft35_gt911` 这样的开发板上，ST7796 显示屏确实会共用该 SPI 外设 —— 参见 [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md)）。在这块开发板上，保留总线仍然是正确的做法，原因是：

1. 它避免了在每次挂载/卸载周期中都执行 `spi_bus_initialize()` 的开销（在单次工厂会话中该函数会被多次调用）。
2. 它在所有开发板之间保持一致、可预测的代码模式，无需在这个共用模板文件中加入开发板专用的 `#ifdef` 分支。

### 不自动格式化

`format_if_mount_failed = false` 确保工厂应用绝不会意外销毁 SD 卡的内容。该卡通常是技术人员使用的卡，可能存有多个开发板变体的固件二进制文件。

### 按需挂载 / 卸载

SD 卡仅在每次单独操作期间挂载，操作完成后立即卸载。这样可以：

- 在显示密集型渲染过程中保持 FAT 层处于非活动状态（工厂菜单重绘由 i80 DMA 驱动，与 SD 无关）。
- 避免开发板在操作过程中断电时使卡处于不一致状态。
- 使 VFS 路径能够干净地反映卡的存在状态：收到挂载错误的调用方可知卡不存在，而不是在读取过程中才发现。

### 幂等的挂载保护

`sdcard_mount()` 开头的 `card != NULL` 检查使该函数可以安全地多次调用，而不会重复初始化 FAT 层。`probe_sd_files()` 在启动时以及某些故障恢复路径之后被调用 —— 调用方无需自行跟踪挂载状态。

---

## 相关模块

| 模块 | 关系 |
|--------|-------------|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | 唯一调用方 —— 调用 `sdcard_mount()` / `sdcard_unmount()`，并通过 VFS 执行所有 POSIX 文件 I/O（`probe_sd_files`、`action_sd_update`、`action_sd_update_res`） |
| [esp32s3_hmi43v3_factory_app_display](esp32s3_hmi43v3_factory_app_display.md) | 使用 i80 并行总线（而非 SPI）；运行时不依赖本模块的 SPI 总线 |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | 无直接依赖；`main.c` 中的触摸事件间接触发 SD 操作 |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | 主机侧刷写脚本，用于最初烧录存放在 SD 卡上的二进制文件；无运行时依赖 |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | 提供 `hw_config.h`，其中包含此处使用的 `SD_*` 引脚和频率宏 |
| [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) | 父模块 —— 完整的工厂应用上下文，包括分区布局、bootloader 交互、i80 显示设计以及 OTA 工作流程 |
| [pibot_pendant_v1_0_factory_app_storage](pibot_pendant_v1_0_factory_app_storage.md) | PiBot 手持控制器上的同类模块（相同的 SPI-FAT 模式；该开发板配有实体蜂鸣器/编码器/按键） |
| [esp32s3_bzm_tft35_gt911_factory_app_storage](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | 最接近的姊妹模块 —— 相同的实现模板；显示屏共用该 SPI 总线，这正是保留总线注释中提及 TFT SPI 的原因 |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | 7 英寸 RGB 显示屏开发板上的同类模块 |
