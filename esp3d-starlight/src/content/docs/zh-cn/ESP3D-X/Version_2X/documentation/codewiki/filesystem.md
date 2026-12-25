---
title: "文件系统模块"
---

# 文件系统模块

文件系统模块为 ESP3D 手持控制器固件提供统一的、基于路径的存储抽象层。它分为三层——全局路径路由器、按存储介质划分的后端驱动，以及平台特定实现——因此每个使用者（HTTP 处理器、ESP 命令、CNC 界面屏幕、更新服务）都通过单一、一致的类 POSIX API 来工作，无论数据是存放在内部 Flash 还是 SD 卡上。

---

## 目录

1. [架构概述](#架构概述)
2. [第 1 层 — 全局路由器（`ESP3DGlobalFileSystem`）](#第-1-层--全局路由器esp3dglobalfilesystem)
3. [第 2 层 — 后端驱动](#第-2-层--后端驱动)
   - [Flash 驱动（`ESP3DFlash`）](#flash-驱动esp3dflash)
   - [SD 卡驱动（`ESP3DSd`）](#sd-卡驱动esp3dsd)
4. [第 3 层 — 平台实现](#第-3-层--平台实现)
   - [Flash：FatFS](#flashfatfsesp_flash_fatfscpp)
   - [Flash：LittleFS](#flashlittlefsesp_flash_littlefscpp)
   - [SD：SPI](#sdspiesp_sd_spicpp)
   - [SD：SDIO](#sdsdioesp_sd_sdiocpp)
5. [路径约定](#路径约定)
6. [特性开关与构建选择](#功能开关与构建选择)
7. [SD 卡配置](#sd-卡配置)
8. [访问控制与并发](#访问控制与并发)
9. [共享 SD（可选）](#共享-sd可选)
10. [数据流图](#数据流程图)
11. [全局实例](#全局实例)
12. [API 参考](#api-参考)
13. [使用者](#使用方)
14. [相关文档](#相关文档)

---

## 架构概述

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP 服务\n处理器]
        CMD[ESP 指令\n720 / 740 / 780]
        UI[CNC 文件界面\ngrbl / fluidnc / grblhal]
        UPD[更新服务]
        TRANS[翻译服务]
    end

    GFS["globalFs\nESP3DGlobalFileSystem\n（路径路由器）"]

    subgraph Flash_Backend["Flash 后端"]
        FLH["flashFs  •  ESP3DFlash\nmount: /fs\npartition: flashfs"]
        subgraph Flash_Impl["（编译时选择）"]
            FATFS[esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE]
            LFSF[esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE]
        end
    end

    subgraph SD_Backend["SD 后端  （ESP3D_SD_CARD_FEATURE）"]
        SD["sd  •  ESP3DSd\nmount: /sd"]
        subgraph SD_Impl["（编译时选择）"]
            SPI[esp_sd_spi.cpp\nSD_INTERFACE_TYPE == 0]
            SDIO[esp_sd_sdio.cpp\nSD_INTERFACE_TYPE == 1]
        end
    end

    HTTP & CMD & UI & UPD & TRANS --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SD
    FLH --> FATFS
    FLH --> LFSF
    SD --> SPI
    SD --> SDIO
```

该模块遵循严格的关注点分离原则：

| 层级 | 类 | 文件 | 职责 |
|------|-------|------|----------------|
| 1 | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h/.cpp` | 检查路径前缀，路由到正确的后端 |
| 2a | `ESP3DFlash` | `esp3d_flash.h` | Flash 生命周期、状态、POSIX API |
| 2b | `ESP3DSd` | `esp3d_sd.h` | SD 生命周期、状态、看门狗、POSIX API |
| 3a | *（FatFS 实现）* | `flash/esp_flash_fatFs.cpp` | 通过 `esp_vfs_fat` + 磨损均衡完成挂载/卸载/操作 |
| 3a | *（LittleFS 实现）* | `flash/esp_flash_littleFs.cpp` | 通过 `esp_littlefs` 完成挂载/卸载/操作 |
| 3b | *（SPI 实现）* | `sd/esp_sd_spi.cpp` | 通过 `sdspi` + `esp_vfs_fat` 访问 SD |
| 3b | *（SDIO 实现）* | `sd/esp_sd_sdio.cpp` | 通过 `sdmmc` + `esp_vfs_fat` 访问 SD |

---

## 第 1 层 —— 全局路由器（`ESP3DGlobalFileSystem`）

**文件：** `main/modules/filesystem/esp3d_globalfs.h` / `esp3d_globalfs.cpp`  
**全局实例：** `globalFs`

`ESP3DGlobalFileSystem` 是一个轻量的路径路由层。它对外暴露与后端驱动相同的类 POSIX API，但通过检查路径前缀，把每次调用解析到正确的后端。

### 路径解析

```mermaid
flowchart LR
    path([路径参数]) --> pfx{前缀？}
    pfx -->|"/fs/..."| FLASH["flashFs\n（去掉 /fs 前缀）"]
    pfx -->|"/sd/..."| SDCARD["sd\n（去掉 /sd 前缀）"]
    pfx -->|"/"| ROOT["虚拟根目录\n（内存中的 dirent）"]
    pfx -->|其他| ERR["返回 NULL / false"]
```

`getFSType(const char *path)` 通过将该路径与 `rootDirsHeaders[]` 进行比较来实现这一逻辑：

```c
const char *rootDirsHeaders[] = { "/fs/", "/sd/" };   // ESP3D_FLASH_FS_HEADER, ESP3D_SD_FS_HEADER
```

在路由到后端时，前缀会被剥离——也就是说，`/fs/config.ini` 在转发给 `flashFs` 之前会变成 `/config.ini`。

### 虚拟根目录（`/`）

虚拟根目录将所有已挂载的子文件系统呈现为目录项，而不会触及真实存储。路由器只持有一对静态的 `DIR _rootDir` 和 `dirent _rootEntry`；对于多个同时调用根目录 `opendir` 的调用方，它并不是并发安全的，但这是可以接受的，因为固件永远不会由多个任务同时列出根目录。

```
/ (virtual root)
├── fs/    →  flashFs  (always present)
└── sd/    →  sd       (only when ESP3D_SD_CARD_FEATURE)
```

DIR 条目在内部通过唯一的标记常量来标识，以便 `closedir` / `readdir` / `rewinddir` 知道应分派给哪个后端：

| 常量 | 值 | 后端 |
|---|---|---|
| `GLOBAL_ROOT_DIR_ID` | 8888 | 虚拟根目录 |
| `GLOBAL_FLASH_DIR_ID` | 1111 | `flashFs` |
| `GLOBAL_SD_DIR_ID` | 2222 | `sd` |

---

## 第 2 层 — 后端驱动

两个后端驱动共享完全相同的公共 API 接口；区别在于它们的生命周期机制。

### Flash 驱动（`ESP3DFlash`）

**文件：** `main/modules/filesystem/esp3d_flash.h`  
**全局实例：** `flashFs`  
**挂载点：** `/fs`  
**分区标签：** `flashfs`

#### 状态机

```mermaid
stateDiagram-v2
    [*] --> idle: begin() / mount() 正常
    idle --> busy: accessFS()
    busy --> idle: releaseFS()（嵌套 = 0）
    busy --> busy: accessFS() 嵌套
    idle --> unknown: 错误
    unknown --> idle: mount() 重试
```

| 状态 | 含义 |
|---|---|
| `idle` | 已挂载，无活动访问者 |
| `busy` | 一个或多个调用方处于 `accessFS()` / `releaseFS()` 阻塞中 |
| `unknown` | 初始化失败 |

`_access_nesting` 是一个 `uint16_t` 计数器，允许来自同一子系统的嵌套 `accessFS()` 调用。`releaseFS()` 会将其递减；只有当计数器归零时，文件系统才会转换回 `idle`。

#### 关键方法

| 方法 | 说明 |
|---|---|
| `begin()` | 挂载并缓存空间信息；幂等 |
| `mount()` | 调用编译期选定的 VFS 后端 |
| `unmount()` | 先调用 `onBeforeUnmount()`，然后注销 VFS |
| `format()` | 卸载、格式化分区、重新挂载 |
| `accessFS()` | 递增 `_access_nesting`；阻塞并发卸载 |
| `releaseFS()` | 递减 `_access_nesting` |
| `getSpaceInfo()` | 返回总字节数/已用字节数/可用字节数；除非 `refreshStats=true`，否则缓存结果 |

---

### SD 卡驱动（`ESP3DSd`）

**文件：** `main/modules/filesystem/esp3d_sd.h`  
**全局实例：** `sd`  
**挂载点：** `/sd`  
**格式：** FAT（通过 `esp_vfs_fat`）

#### 状态机

```mermaid
stateDiagram-v2
    [*] --> not_present: begin() - 未找到卡
    [*] --> idle: begin() + mount() 正常
    not_present --> idle: accessFS() + mount() 成功
    idle --> busy: accessFS()
    busy --> idle: releaseFS()
    idle --> not_present: 卡已移除 / unmount()
    idle --> unknown: 严重错误
```

| 状态 | 含义 |
|---|---|
| `idle` | 已挂载，无活动访问者 |
| `not_present` | 卡不存在或未挂载 |
| `busy` | 活动访问者占用总线 |
| `unknown` | 不可恢复的错误 |

#### 看门狗

`ESP3DSd` 维护一个获取时间戳（`_acquireTimestamp`）。任何长时间保持文件打开的操作——例如作业暂停期间的 GCode 流式传输——都会调用 `refreshWatchdog()` 来重新装载定时器。如果看门狗超时且未被刷新，驱动可以强制释放 SD 卡，以便其他子系统访问。该设计在 [GCode 主机流式传输流程](gcode_host.md) 中有专门说明。

#### 互斥锁

所有状态转换——`accessFS()`、`releaseFS()`、看门狗重置以及共享 SD 卡的交接——都由 `pthread_mutex_t _state_mutex` 串行化。这使得 `ESP3DSd` 可以安全地从运行在不同核心上的不同 FreeRTOS 任务中调用。

#### 关键方法（共享 API 之外）

| 方法 | 描述 |
|---|---|
| `configure(config)` | 注入开发板专用的 `esp3d_sd_config_t` |
| `begin()` | 初始化 SPI 总线或 SDIO 主机；**不**执行挂载 |
| `getSPISpeedDivider()` | 返回当前的 SPI 速度分频值 |
| `setSPISpeedDivider()` | 在运行时调整 SPI 时钟分频系数 |
| `refreshWatchdog()` | 重新装载访问看门狗 |

---

## 第 3 层 —— 平台实现

第 3 层文件针对特定的硬件接口实现 `ESP3DFlash` 或 `ESP3DSd` 的方法。每种存储介质只有一种实现会被编译进固件，由预处理器条件编译控制。

### Flash：FatFS（`esp_flash_fatFs.cpp`）

**条件编译：** `#if ESP3D_FATFS_FEATURE`

使用 ESP-IDF 的磨损均衡 + FAT 协议栈：

```
esp_vfs_fat_spiflash_mount_rw_wl()  →  wl_handle_t  →  standard VFS calls
```

- 分区标签：`flashfs` 分区上的 `"flashfs"`
- 最大路径长度：`CONFIG_FATFS_MAX_LFN`
- 空间信息：通过 `f_getfree("0:", ...)`
- 格式化：`esp_vfs_fat_spiflash_format_rw_wl()`，随后重新挂载

### Flash：LittleFS（`esp_flash_littleFs.cpp`）

**保护条件：** `#if ESP3D_LITTLEFS_FEATURE`

使用 ESP-IDF 的 LittleFS 移植版本：

```
esp_vfs_littlefs_register()  →  standard VFS calls
```

- 相同的分区标签 `"flashfs"`，相同的挂载点 `/fs`
- `grow_on_mount = true` —— 首次启动时扩展到分区的可用空间
- 最大路径长度：`CONFIG_LITTLEFS_OBJ_NAME_LEN`
- 空间信息：通过 `esp_littlefs_info()`

两种 Flash 实现共用一个本地的 `flash_vfs_path()` 辅助函数，用于规范化传入的路径，从而避免调用方传入完整 VFS 路径（如 `/fs/config.ini`）而非相对路径时出现重复前缀的问题。

### SD：SPI（`esp_sd_spi.cpp`）

**保护条件：** `#if SD_INTERFACE_TYPE == 0`

```
spi_bus_initialize()  →  esp_vfs_fat_sdspi_mount()  →  standard VFS calls
```

- SPI 主机由 `_config->spi.host` 选择（SPI2 / SPI3）
- 速度：`_config->freq / 1000 / speed_divider` kHz — 分频系数在运行时通过 `ESP3DSettings` 从 NVS 加载
- `disk_status_check_enable = true` — 有助于检测未卸载就被拔出的存储卡
- 每次调用 `open()` 和 `readdir()` 时都会执行 `_resetWatchdog()`

### SD：SDIO（`esp_sd_sdio.cpp`）

**保护条件：** `#if SD_INTERFACE_TYPE == 1`

```
sdmmc_host (SDMMC_HOST_DEFAULT)  →  esp_vfs_fat_sdmmc_mount()  →  standard VFS calls
```

- 在带 GPIO 矩阵的芯片上（例如 ESP32-S3）：CLK/CMD/D0–D3 可通过 `_config->sdio.*` 自由分配
- 通过 `_config->sdio.bit_width` 设置 1 位或 4 位总线宽度
- 默认启用 `SDMMC_SLOT_FLAG_INTERNAL_PULLUP`

---

## 路径约定

| 路径 | 解析为 | 说明 |
|---|---|---|
| `/` | 虚拟根目录 | 列出 `fs/`，并可选列出 `sd/` |
| `/fs` | `flashFs.mount_point()` | Flash 根目录 |
| `/fs/config.ini` | Flash 文件 | 调用后端前会去掉前缀 |
| `/sd` | `sd.mount_point()` | SD 卡根目录 |
| `/sd/job.nc` | SD 文件 | 调用后端前会去掉前缀 |

**前缀去除细节：** `&path[strlen(ESP3D_FLASH_FS_HEADER) - 1]` — 其中的 `- 1` 保留了开头的 `/`，使后端收到的是像 `/config.ini` 这样的绝对 POSIX 路径，而不是单纯的 `config.ini`。

---

## 功能开关与构建选择

```mermaid
graph LR
    subgraph CMake["CMakeLists.txt / sdkconfig"]
        F1[ESP3D_FATFS_FEATURE]
        F2[ESP3D_LITTLEFS_FEATURE]
        F3[ESP3D_SD_CARD_FEATURE]
        F4[SD_INTERFACE_TYPE]
        F5[ESP3D_SD_SHARED_FEATURE]
    end

    F1 -->|ON| FATFS[FatFS 闪存实现]
    F2 -->|ON| LFS[LittleFS 闪存实现]
    F3 -->|ON| SDENA[SD 后端已编译在内]
    F4 -->|0| SPI[SPI SD 实现]
    F4 -->|1| SDIO[SDIO SD 实现]
    F5 -->|ON| SHARED[共享总线协调]
```

> ⚠️ `ESP3D_FATFS_FEATURE` 与 `ESP3D_LITTLEFS_FEATURE` 互斥 — 每次构建只能启用其中一个。构建系统通过 `cmake/sanity_check.cmake` 强制执行这一约束。

---

## SD 卡配置

`esp3d_sd_config_t`（定义于 `esp3d_sd_config.h`）是一个基于联合体的结构，用单一的内存布局同时覆盖两种接口，从而在内存受限的 ESP32 上节省 RAM：

```c
typedef struct {
    uint8_t    interface_type;   // 0 = SPI, 1 = SDIO
    gpio_num_t detect_pin;       // GPIO_NUM_NC if unused
    uint8_t    detect_value;     // 0 = active-low, 1 = active-high
    uint32_t   freq;             // Hz  (e.g. 20 000 000 for SPI)
    union {
        struct {
            gpio_num_t mosi, miso, clk, cs;
            uint8_t    host;           // SPI2_HOST / SPI3_HOST
            uint8_t    speed_divider;  // runtime-adjustable via ESP3DSettings
            int        max_transfer_sz;
            uint32_t   allocation_size;
        } spi;
        struct {
            gpio_num_t cmd, clk, d0, d1, d2, d3;
            uint8_t    bit_width;      // 1 or 4
        } sdio;
    };
} esp3d_sd_config_t;
```

每个受支持开发板的 BSP 层（`boards/<board>/components/bsp/board_init.c`）会填充该结构，并在 `board_init()` 期间调用 `sd.configure(&config)`。有关各开发板特定的引脚分配，请参阅 [bsp_board_initialization.md](bsp_board_initialization.md)。

---

## 访问控制与并发

两种后端采用与其硬件特性相适应的不同同步策略。

### Flash 访问（嵌套计数器）

```mermaid
sequenceDiagram
    participant A as 任务 A
    participant B as 任务 B（例如 HTTP 上传）
    participant F as flashFs

    A->>F: accessFS()   → _access_nesting = 1
    B->>F: accessFS()   → _access_nesting = 2
    A->>F: releaseFS()  → _access_nesting = 1
    B->>F: releaseFS()  → _access_nesting = 0（空闲）
```

Flash 使用 `uint16_t _access_nesting` 计数器而不是互斥锁。其前提是：Flash 的 VFS 操作在 POSIX 层各自是原子的，并由调用方在更高层进行协调。

### SD 访问（互斥锁 + 看门狗）

```mermaid
sequenceDiagram
    participant GH as GCode 主机任务
    participant UI as UI 任务
    participant SD as sd（ESP3DSd）

    GH->>SD: accessFS()  [互斥锁锁定 → 状态 = busy]
    GH->>SD: open("job.nc")
    loop 作业暂停期间
        GH->>SD: refreshWatchdog()
    end
    GH->>SD: close(fd)
    GH->>SD: releaseFS()  [状态 = idle，互斥锁解锁]
    UI->>SD: accessFS()  [此时成功]
```

`pthread_mutex_t _state_mutex` 确保所有状态转换、看门狗复位以及共享 SD 交接即使在位于不同核心的 FreeRTOS 任务之间也是原子的。

---

## 共享 SD（可选）

某些开发板在 ESP32 与外部 MCU（例如 CNC 控制器板）之间共享 SD 总线。当启用 `ESP3D_SD_SHARED_FEATURE` 时，`ESP3DSd` 会在标准访问模型之上增加一个三态所有权状态机：

```mermaid
stateDiagram-v2
    MCU_OWNS --> ACQUIRING: 已请求 accessFS()
    ACQUIRING --> ESP_OWNS: MCU 确认总线已释放
    ESP_OWNS --> MCU_OWNS: releaseFS() - MCU 已重新挂载
```

| 共享状态 | 描述 |
|---|---|
| `MCU_OWNS` | 外部 MCU 拥有总线所有权；ESP32 必须等待 |
| `ACQUIRING` | 交接进行中；等待 MCU 确认 |
| `ESP_OWNS` | ESP32 独占 SD 访问权 |

BSP 通过 `setMCUBusyCallback()`、`setMCUReleaseCallback()` 和 `setMCURemountCallback()` 注册三个回调，使驱动能够在访问总线之前轮询 MCU 并协调交接。

完整的协议规范请参见 [esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) 中引用的 `shared_sd_mechanism` 文档。

---

## 数据流程图

### 文件读取（例如从 SD 流式传输 GCode 作业）

```mermaid
sequenceDiagram
    participant GH as GCode 主机
    participant GFS as globalFs
    participant SD as sd（ESP3DSd）
    participant VFS as ESP-IDF VFS / FAT

    GH->>GFS: accessFS("/sd/job.nc")
    GFS->>SD: accessFS(sd, "/sd/job.nc")
    SD-->>GFS: OK（已持有互斥锁，state = busy）
    GH->>GFS: open("/sd/job.nc", "r")
    GFS->>SD: open("/job.nc", "r")
    SD->>VFS: fopen("/sd/job.nc", "r")
    VFS-->>SD: FILE*
    SD-->>GFS: FILE*
    GFS-->>GH: FILE*
    loop 读取行
        GH->>SD: refreshWatchdog()
        GH->>VFS: fgets / fread
    end
    GH->>GFS: close(fd, "/sd/job.nc")
    GFS->>SD: close(fd)
    GH->>GFS: releaseFS("/sd/job.nc")
    GFS->>SD: releaseFS()  [state = idle]
```

### 闪存挂载顺序

```mermaid
sequenceDiagram
    participant MAIN as app_main / ESP3DX::begin()
    participant FL as flashFs (ESP3DFlash)
    participant IDF as ESP-IDF VFS

    MAIN->>FL: begin()
    FL->>FL: mount()
    alt ESP3D_FATFS_FEATURE
        FL->>IDF: esp_vfs_fat_spiflash_mount_rw_wl()\n"flashfs" 分区 → /fs
        IDF-->>FL: OK + wl_handle
    else ESP3D_LITTLEFS_FEATURE
        FL->>IDF: esp_vfs_littlefs_register()\n"flashfs" 分区 → /fs
        IDF-->>FL: OK
    end
    FL->>FL: getSpaceInfo() - 缓存初始统计信息
    FL-->>MAIN: true (_mounted = true, _started = true)
```

---

## 全局实例

| 符号 | 类型 | 头文件 | 描述 |
|---|---|---|---|
| `flashFs` | `ESP3DFlash` | `esp3d_flash.h` | 内部闪存文件系统，始终存在 |
| `sd` | `ESP3DSd` | `esp3d_sd.h` | SD 卡文件系统，在启用 `ESP3D_SD_CARD_FEATURE` 时编译进固件 |
| `globalFs` | `ESP3DGlobalFileSystem` | `esp3d_globalfs.h` | 路径路由外观（façade）——所有调用方的首选入口点 |

三者都是静态分配的文件作用域对象——运行时不进行堆分配。

---

## API 参考

这三个对象（`globalFs`、`flashFs`、`sd`）都提供相同的核心类 POSIX 接口。调用方应始终优先使用 `globalFs`，这样路径路由就是透明的。

### 生命周期

| 方法 | 闪存 | SD | 说明 |
|---|---|---|---|
| `begin()` | ✅ | ✅ | 初始化并挂载 |
| `mount()` | ✅ | ✅ | （重新）挂载文件系统 |
| `unmount()` | ✅ | ✅ | 刷新并分离 VFS |
| `isMounted()` | ✅ | ✅ | 返回 `_mounted` 标志 |
| `format()` | ✅ | ❌ | 底层格式化后重新挂载（仅闪存） |
| `configure(cfg)` | ❌ | ✅ | 仅 SD——在 `begin()` 之前注入开发板引脚配置 |

### 访问控制

| 方法 | 描述 |
|---|---|
| `accessFS(path)` | 申请独占或嵌套访问；必须始终与 `releaseFS` 配对使用 |
| `releaseFS(path)` | 释放申请；当嵌套计数归零时状态转为 `idle` |
| `getState()` | 返回 `ESP3DFsState` 或 `ESP3DSdState` |
| `refreshWatchdog()` | 仅 SD——在长时间文件操作期间延长持有时间 |

### 存储信息

| 方法 | 描述 |
|---|---|
| `getSpaceInfo(total, used, free, refresh)` | 可用/已用/空闲字节数；除非 `refresh = true`，否则使用缓存 |
| `getFileSystemName()` | 人类可读的名称：`"LittleFS"`、`"FatFS"`、`"SDFat native"` |
| `maxPathLength()` | 该文件系统支持的最大文件名/路径长度 |
| `mount_point()` | 返回 `"/fs"` 或 `"/sd"` |
| `getFSType(path)` | 返回 `ESP3DFileSystemType` 枚举值 |

### 文件与目录操作

| 方法 | 描述 |
|---|---|
| `open(path, mode)` | 相当于 `fopen` → `FILE*` |
| `close(fd)` / `close(fd, path)` | 相当于 `fclose`（globalFs 需要 `path` 来路由该调用） |
| `exists(path)` | `stat` + 检查 → `bool` |
| `remove(path)` | `unlink` → `bool` |
| `rename(oldpath, newpath)` | 移动/重命名（仅限同一文件系统；跨文件系统重命名会被拒绝） |
| `mkdir(path)` | 创建目录 |
| `rmdir(path)` | 删除空目录 |
| `stat(path, &st)` | POSIX `stat` → `int` |
| `opendir(path)` | `opendir` → `DIR*` |
| `closedir(dir)` | `closedir` → `int` |
| `readdir(dir)` | `readdir` → `dirent*` |
| `rewinddir(dir)` | 将目录流重置到开头 |

---

## 使用方

| 使用方模块 | 访问内容 | 路径前缀 |
|---|---|---|
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — 闪存文件处理器 | 通过 HTTP 提供/上传/删除闪存上的文件 | `/fs/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — SD 文件处理器 | 提供/上传/删除 SD 上的 GCode 和配置 | `/sd/` |
| [Network_&_Web_Services.md](Network_and_Web_Services.md) — WebDAV 处理器 | PROPFIND 目录列表 | 两者 |
| [esp3d_commands.md](esp3d_commands.md) — ESP720 | 闪存文件列表与操作 | `/fs/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP740 | SD 文件列表与操作 | `/sd/` |
| [esp3d_commands.md](esp3d_commands.md) — ESP780 | 全局文件系统列表 | `/` |
| [Storage_&_Configuration.md](Storage_and_Configuration.md) — 更新服务 | 从 SD 读取固件镜像和 UI 资源 | `/sd/` |
| [translations.md](translations.md) — 翻译服务 | 加载 `.lng` 语言包数据块 | `/fs/` 或 `/sd/` |
| [gcode_host.md](gcode_host.md) — GCode Host | 流式传输 `.nc` 作业文件 | `/sd/` |
| [grbl_module.md](grbl_module.md)、[fluidnc_module.md](fluidnc_module.md)、[grblhal_module.md](grblhal_module.md) — 文件屏幕 | 浏览、启动、删除、重命名作业 | `/sd/` |
| [cnc_shared.md](cnc_shared.md) — 宏管理器 | 持久化保存宏定义 | `/fs/` |
| SD 日志后端 | 将日志条目写入 SD 上的文件 | `/sd/` |

---

## 相关文档

- [Storage_&_Configuration.md](Storage_and_Configuration.md) — 父模块：更新服务、配置文件、传感器
- [gcode_host.md](gcode_host.md) — GCode 主机：如何获取 SD 访问权限并流式传输作业文件
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — 暂停的流式作业期间的看门狗交互
- [bsp_board_initialization.md](bsp_board_initialization.md) — 在 `board_init.c` 中设置的各开发板 SD 引脚分配
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — SD 后端使用的底层 SPI / SDIO 总线驱动
- [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — `ESP3DSettings` NVS（存储 SPI 速度分频系数）；`ESP3DX::begin()`（调用 `flashFs.begin()`）
- [esp3d_log.md](esp3d_log.md) — 通过本模块写入的 SD 日志后端


## 设计文档（代码仓库）

- [ESP32_Flash_Conflict_Management](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md)
