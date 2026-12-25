---
title: "esp32s3_8048s070c_factory_app_storage"
---

# esp32s3_8048s070c_factory_app_storage

## 简介

`esp32s3_8048s070c_factory_app_storage` 模块是 **ESP32-S3 8048S070C** 开发板（800×480，7.0 英寸电容触摸屏）上工厂恢复应用的 SD 卡存储层。它将 ESP-IDF 中基于 SDSPI 的 VFS FAT 封装为一个仅含两个函数的最小 API —— `sdcard_mount` / `sdcard_unmount` —— 供工厂应用的主逻辑在需要从 SD 卡读取固件二进制文件或 UI 资源图片时调用。

本模块的作用范围被有意收窄。它只负责 SPI 总线配置、卡句柄生命周期以及 VFS 注册。文件 I/O、OTA 刷写和进度上报完全由父模块 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) 处理。

---

## 模块在工厂应用中的位置

工厂应用由父模块 `esp32s3_8048s070c_factory_app` 下的五个同级子模块组成。存储模块是唯一负责持久化大容量存储的模块：

```mermaid
graph TD
    FAP["esp32s3_8048s070c_factory_app"]

    FAP --> MAIN["esp32s3_8048s070c_factory_app_main<br/>(main.c - 流程编排、OTA、菜单)"]
    FAP --> DISP["esp32s3_8048s070c_factory_app_display<br/>(gfx.c - 帧缓冲、绘图基元)"]
    FAP --> INPUT["esp32s3_8048s070c_factory_app_input<br/>(按键、编码器、触摸、蜂鸣器)"]
    FAP --> STORE["esp32s3_8048s070c_factory_app_storage<br/>(sdcard.c - SPI SD 挂载/卸载) ◀ 当前模块"]
    FAP --> TOOLS["esp32s3_8048s070c_factory_app_tools<br/>(flash_all.py、flash_factory.py、…)"]

    style STORE fill:#2d5a27,color:#fff,stroke:#5a9e50
```

**main** 固件所使用的 BSP 层（LVGL 任务、触摸、显示刷新）位于同级模块 [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) 中；该部分代码在 factory app 执行期间**不会**被激活。

---

## 源文件

| 文件 | 作用 |
|---|---|
| `boards/esp32s3_8048s070c/Factory/main/sdcard.c` | 实现 —— SPI 总线初始化、VFS FAT 挂载、卡句柄生命周期 |
| `boards/esp32s3_8048s070c/Factory/main/sdcard.h` | 公共头文件 —— 声明 `sdcard_mount()` 和 `sdcard_unmount()` |
| `boards/esp32s3_8048s070c/Factory/main/hw_config.h` | 供 `sdcard.c` 使用的引脚与总线常量 |
| `boards/esp32s3_8048s070c/Factory/main/factory_log.h` | `FACTORY_LOGD` 宏 + `factory_log_silence_sd_stack()` |

---

## 硬件配置

所有与 SD 相关的常量都定义在 `hw_config.h` 中，并在编译期被 `sdcard.c` 使用。不存在运行时的引脚选择。

### SPI 引脚分配

| 信号 | GPIO | 方向 |
|---|---|---|
| `SD_MOSI` | GPIO 11 | 主机 → 卡 |
| `SD_MISO` | GPIO 13 | 卡 → 主机 |
| `SD_CLK`  | GPIO 12 | 时钟 |
| `SD_CS`   | GPIO 10 | 片选（低电平有效） |

### 总线与挂载常量

| 常量 | 值 | 说明 |
|---|---|---|
| `SD_SPI_HOST` | `SPI2_HOST` | ESP-IDF SPI 外设标识符 |
| `SD_FREQ_KHZ` | `20000`（20 MHz） | SD 传输的最大 SPI 时钟 |
| `SD_MOUNT_POINT` | `"/sdcard"` | 用于 POSIX 文件访问的 VFS 挂载路径 |

> **SPI 总线共享说明：** 在 factory app 中，SPI 总线（`SPI2_HOST`）专用于 SD 卡。7 英寸屏幕使用**16 位并行 RGB 接口**（EK9716 驱动），而非 SPI —— 因此在这块开发板上，显示屏与 SD 卡之间不存在总线冲突。EK9716 并行总线配置请参见 [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)。

---

## 架构：分层与依赖关系

```mermaid
graph TD
    MAIN["Factory App Main\n(main.c)"]

    subgraph StorageModule["esp32s3_8048s070c_factory_app_storage"]
        SDAPI["sdcard_mount() / sdcard_unmount()"]
        STATE["Static State\ncard: sdmmc_card_t*\nspi_bus_inited: bool"]
    end

    subgraph ESPIDF["ESP-IDF 驱动"]
        SDSPI["driver/sdspi_host\n(SPI↔SD protocol)"]
        SPIDRV["driver/spi_common\n(SPI2_HOST bus)"]
        VFS["esp_vfs_fat\n(FAT over SD → POSIX VFS)"]
        SDMMC["sdmmc_cmd\n(card info / sdmmc_card_t)"]
    end

    HW["SD Card Hardware\nGPIO 10/11/12/13"]
    HWCFG["hw_config.h\nPin + frequency constants"]

    MAIN -->|"sdcard_mount()\nsdcard_unmount()"| SDAPI
    SDAPI --> STATE
    SDAPI --> SDSPI
    SDAPI --> SPIDRV
    SDAPI --> VFS
    SDAPI --> SDMMC
    SPIDRV --> HW
    HWCFG -.->|编译时常量| SDAPI
```

---

## API 参考

### `sdcard_mount()`

```c
esp_err_t sdcard_mount(void);
```

通过 SPI 将 SD 卡挂载到 VFS 路径 `/sdcard`。

**行为：**
- 如果卡已经挂载（`card != NULL`），则立即返回 `ESP_OK`——该操作是幂等的，可以多次安全调用。
- 如果本次会话尚未初始化 SPI 总线（`SPI2_HOST`），则使用 `hw_config.h` 中的引脚常量调用 `spi_bus_initialize()`，并设置内部的 `spi_bus_inited` 标志。
- 使用 `SD_CS` 和 `SD_SPI_HOST` 配置 SDSPI 设备插槽。
- 使用 `SD_FREQ_KHZ`（最高 20 MHz）配置主机。
- 通过 `esp_vfs_fat_sdspi_mount()` 挂载，参数如下：
  - `format_if_mount_failed = false`——出厂应用绝不会格式化 SD 卡。
  - `max_files = 4`——保守的上限；在刷写操作期间一次只会打开一个文件。
  - `disk_status_check_enable = true`——启用卡是否在位检测。
- 成功时记录卡信息（仅当设置了 `FACTORY_LOG_LEVEL` 时）。

**返回值：** 成功时返回 `ESP_OK`，否则返回失败的 ESP-IDF 调用对应的 `esp_err_t` 错误码。

---

### `sdcard_unmount()`

```c
void sdcard_unmount(void);
```

从 VFS 卸载 SD 卡。

**行为：**
- 调用 `esp_vfs_fat_sdcard_unmount(SD_MOUNT_POINT, card)`，并将 `card` 句柄设为 `NULL`。
- **不会反初始化 SPI 总线。** 总线句柄被有意保留，以跨越挂载/卸载周期，防止干扰其他 SPI 外设。详见下方的 [设计决策](#设计决策)。

---

## 内部状态

该模块使用两个文件作用域（static）变量：

| 变量 | 类型 | 初始值 | 说明 |
|---|---|---|---|
| `card` | `sdmmc_card_t *` | `NULL` | 已挂载 SD 卡的句柄。`NULL` = 未挂载。 |
| `spi_bus_inited` | `bool` | `false` | 记录 `spi_bus_initialize()` 是否已被调用。防止后续挂载调用时重复初始化。 |

---

## 数据流：挂载与文件操作时序

此图展示了从 factory-app 菜单操作出发，经过本模块到达 SD 卡硬件，再返回到 OTA 写入路径的完整流程：

```mermaid
sequenceDiagram
    participant MAIN as main.c<br/>（工厂应用主程序）
    participant SD as sdcard.c<br/>（本模块）
    participant SPIDRV as SPI 驱动<br/>（SPI2_HOST）
    participant VFS as ESP-IDF VFS FAT
    participant CARD as SD 卡硬件

    Note over MAIN: 用户选择 'SD → app0'

    MAIN->>SD: sdcard_mount()
    alt 卡已挂载
        SD-->>MAIN: ESP_OK（立即返回）
    else 首次挂载
        SD->>SPIDRV: spi_bus_initialize(SPI2_HOST, bus_cfg)
        SPIDRV-->>SD: ESP_OK
        SD->>VFS: esp_vfs_fat_sdspi_mount("/sdcard", ...)
        VFS->>CARD: SPI 初始化 + CMD0/CMD8/ACMD41 序列
        CARD-->>VFS: 卡已就绪
        VFS-->>SD: ESP_OK + sdmmc_card_t*
        SD-->>MAIN: ESP_OK
    end

    MAIN->>VFS: fopen("/sdcard/esp3dfw.bin", "rb")
    VFS-->>MAIN: FILE*

    loop 读取 1 KB 数据块
        MAIN->>VFS: fread(buf, 1, 1024, fw_file)
        VFS->>CARD: SPI 读取
        CARD-->>VFS: 数据
        VFS-->>MAIN: 已读取字节数
        MAIN->>MAIN: esp_ota_write(ota_handle, buf, len)
        MAIN->>MAIN: draw_progress(percent)
    end

    MAIN->>VFS: fclose(fw_file)
    MAIN->>SD: sdcard_unmount()
    SD->>VFS: esp_vfs_fat_sdcard_unmount("/sdcard", card)
    VFS-->>SD: 完成
    SD->>SD: card = NULL
    Note over SD: SPI 总线保持存活（spi_bus_inited=true）
    SD-->>MAIN: (void)
```

---

## 状态机

```mermaid
stateDiagram-v2
    [*] --> Uninitialized : 上电 / 复位

    Uninitialized --> BusReady : spi_bus_initialize() OK\n(spi_bus_inited = true)
    Uninitialized --> Uninitialized : spi_bus_initialize() FAIL\n(returns error to caller)

    BusReady --> Mounted : esp_vfs_fat_sdspi_mount() OK\n(card != NULL)
    BusReady --> BusReady : mount FAIL\n(card stays NULL, returns error)

    Mounted --> Mounted : sdcard_mount() called again\n(idempotent, returns ESP_OK)
    Mounted --> BusReady : sdcard_unmount()\n(card = NULL, bus stays alive)

    note right of BusReady
        SPI 总线已初始化，但
        没有卡注册到 VFS。
        重新挂载时跳过总线初始化。
    end note

    note right of Mounted
        /sdcard 可通过
        标准 POSIX 调用访问
        （fopen、fread、rename、remove）。
    end note
```

---

## 集成：工厂应用主程序如何使用本模块

工厂应用主程序（`main.c`）在三种不同的场景中调用本模块：

### 1. 启动探测（`probe_sd_files`）

在启动时调用一次，用于检测 SD 卡上存在哪些更新文件。其结果决定菜单项的颜色编码（绿色 = 有可用固件，青色 = 有可用资源）：

```
app_main()
  └─ probe_sd_files()
       ├─ sdcard_mount()          ← storage module
       ├─ fopen(FW_FILENAME)      → sd_has_fw  = true/false
       ├─ fopen(RES_FILENAME)     → sd_has_res = true/false
       └─ sdcard_unmount()        ← storage module
```

### 2. 固件刷写（`action_sd_update`）

挂载 SD 卡，打开 `esp3dfw.bin`，以 1 KB 为单位通过 `esp_ota_write` 流式写入，然后卸载。成功时源文件被重命名为 `esp3dfw.ok`；失败时重命名为 `esp3dfw.bad`：

```
action_sd_update(target_label)
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/esp3dfw.bin")
  ├─ [OTA write loop with progress]
  ├─ fclose()
  ├─ rename(FW_FILENAME → FW_OK_FILENAME or FW_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### 3. UI 资源刷写（`action_sd_update_res`）

挂载存储卡，校验 `ui_resources.bin` 的构建头（4 字节 `"ESP3"` 魔数 + 12 字符变体标签），擦除 `ui_resources` flash 分区，并直接写入镜像。完成后文件会被重命名为 `ui_resources.ok` 或 `ui_resources.bad`：

```
action_sd_update_res()
  ├─ sdcard_mount()               ← storage module
  ├─ fopen("/sdcard/ui_resources.bin")
  ├─ fread(16-byte header) → variant validation
  ├─ esp_partition_erase_range(ui_resources)
  ├─ [partition write loop with progress]
  ├─ fclose()
  ├─ rename(RES_FILENAME → RES_OK_FILENAME or RES_BAD_FILENAME)
  └─ sdcard_unmount()             ← storage module
```

### SD 文件命名约定

| SD 上的文件名 | 作用 |
|---|---|
| `esp3dfw.bin` | 要刷写的固件镜像（输入） |
| `esp3dfw.ok` | 固件刷写成功后重命名 |
| `esp3dfw.bad` | 固件刷写失败后重命名 |
| `ui_resources.bin` | 要刷写的 UI 资源镜像（输入） |
| `ui_resources.ok` | 资源刷写成功后重命名 |
| `ui_resources.bad` | 资源刷写失败后重命名 |

---

## 日志

该模块使用两种日志机制：

| 宏 / 函数 | 来源 | 生效条件 |
|---|---|---|
| `FACTORY_LOGD(TAG, ...)` | `factory_log.h` | `FACTORY_LOG_LEVEL > 0`（编译期） |
| `ESP_LOGE(TAG, ...)` | ESP-IDF `esp_log.h` | 始终（错误从不被抑制） |
| `sdmmc_card_print_info(stdout, card)` | `sdmmc_cmd.h` | `FACTORY_LOG_LEVEL > 0` |

在 `app_main()` 启动时，`factory_log_silence_sd_stack()` 将所有与 SD 相关的 ESP-IDF 日志标签（`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`）设置为 `ESP_LOG_NONE`。这可以防止 ESP-IDF SD 协议栈在正常恢复菜单运行期间淹没 UART 控制台。本模块的错误仍然会显示出来，因为 `ESP_LOGE` 在 `ERROR` 严重级别上绕过了按标签的抑制。

---

## 设计决策

### SPI 总线从不取消初始化

`sdcard_unmount()` 有意省略了 `spi_bus_free()` 调用。源码中的注释写道：
> *"保持 SPI 总线已初始化——释放它可能会干扰 TFT SPI。下次挂载时会复用该总线。"*

在该开发板上，TFT 使用 16 位并行 RGB 总线（而非 SPI），因此冲突风险低于采用 SPI 屏幕的开发板。不过，不释放总线的这一有意选择仍然保留，原因有两点：
1. **一致性** —— BSP 家族中所有开发板保持一致：`pibot_pendant_v1_0`、`esp32s3_8048s043c`、`esp32s3_8048s050c` 等型号中都出现了相同的 `sdcard.c` 模式。
2. **安全性** —— 未来的开发板变体或额外的 SPI 外设不会因拆除总线而被意外干扰。

实际好处是：反复执行 `mount → unmount → mount` 循环（例如启动时探测，之后再刷写）可以避免重复调用 `spi_bus_initialize()` 的开销。

### `format_if_mount_failed = false`

工厂应用绝不能静默格式化操作者的 SD 卡。如果挂载失败（卡未插入、格式错误、文件系统损坏），会向调用方返回错误并在屏幕上显示。操作者需要在外部准备好 SD 卡。

### `max_files = 4`

保守的上限。工厂操作期间同一时刻只打开一个文件。预留的余量用于防范 ESP-IDF 内部文件描述符的意外分配。

### 幂等挂载

`sdcard_mount()` 在执行任何工作之前会检查 `card != NULL`。这使调用方可以无条件地调用挂载而无需额外记录状态，并使该 API 在未来任何可能从多个代码路径调用挂载的重构下依然安全。

---

## 跨开发板对应模块

本 BSP 家族中的其他开发板使用了**完全相同**的存储模块模式。`pibot_pendant_v1_0` 中的同类模块记录于 [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md)。各开发板之间唯一的差异是各自 `hw_config.h` 中的引脚常量和 SPI 主机标识符 —— `sdcard.c` 的逻辑本身在所有开发板上功能完全一致。

---

## 相关文档

| 文档 | 相关性 |
|---|---|
| [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) | 主编排器 —— 调用 `sdcard_mount`/`sdcard_unmount`，负责 OTA 与分区写入逻辑 |
| [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) | GFX 层 —— 在 SD 更新操作期间绘制刷写进度条 |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | 输入层 —— 提供触发 SD 操作的按键/编码器/触摸事件 |
| [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) | 用于初始工厂编程的 PC 端刷写脚本 |
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | BSP 层 —— 仅由主固件使用，工厂应用期间不活动 |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | PiBot Pendant 开发板上的对应模块（相同模式，不同引脚） |
| `docs/Factory/` | 工厂应用与 bootloader 架构概述 |
| `docs/ui_resources/development.md` | 在 `action_sd_update_res` 期间校验的 `ui_resources` 分区二进制格式 |
