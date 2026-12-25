---
title: "存储与配置模块"
---

# 存储与配置模块

## 目的

`Storage_&_Configuration` 模块（`main/modules/`）为 ESP32 手持控制器上的所有持久化存储和配置数据提供统一、内存安全的访问。它将内部 flash 与 SD 卡文件系统抽象到一套单一的类 POSIX API 之后，在启动过程中处理所有源自 SD 卡的固件与资源更新操作，解析 INI 风格的配置文件，并管理可选的传感器硬件轮询。其他所有读写文件的模块——HTTP 处理器、GCode 主机、更新屏幕、翻译服务——都要经过这一层。

---

## 架构概述

```mermaid
graph TD
    subgraph Consumers
        HTTP[HTTP 处理程序]
        CMD[ESP 命令\n720 / 740 / 780]
        GH[GCode 主机]
        UI[CNC 文件界面]
        TRANS[翻译服务]
        MACRO[宏管理器]
    end

    subgraph Storage_Configuration["存储与配置"]
        direction TB

        GFS["globalFs\nESP3DGlobalFileSystem\n（路径路由器）\nmain/modules/filesystem/esp3d_globalfs.h"]

        subgraph Flash["Flash 后端"]
            FLH["flashFs · ESP3DFlash\n挂载点：/fs\nmain/modules/filesystem/esp3d_flash.h"]
            FATFS["esp_flash_fatFs.cpp\nESP3D_FATFS_FEATURE"]
            LFSF["esp_flash_littleFs.cpp\nESP3D_LITTLEFS_FEATURE"]
        end

        subgraph SD["SD 后端（ESP3D_SD_CARD_FEATURE）"]
            SDDRV["sd · ESP3DSd\n挂载点：/sd\nmain/modules/filesystem/esp3d_sd.h"]
            SPI["esp_sd_spi.cpp\nSD_INTERFACE_TYPE=0"]
            SDIO["esp_sd_sdio.cpp\nSD_INTERFACE_TYPE=1"]
        end

        UPD["ESP3DUpdateService\nmain/modules/update/"]
        CFG["ESP3DConfigFile\nmain/modules/config_file/"]
        SEN["ESP3DSensor\nmain/modules/sensors/\n（休眠中 - 无有效 SKU）"]
    end

    Consumers --> GFS
    GFS -->|"/fs/..."| FLH
    GFS -->|"/sd/..."| SDDRV
    FLH --> FATFS
    FLH --> LFSF
    SDDRV --> SPI
    SDDRV --> SDIO
    UPD --> GFS
    UPD --> CFG
    CFG --> GFS
```

---

## 子模块详解

### 1. 文件系统 —— 三层路径路由器

```mermaid
graph LR
    path([路径参数]) --> pfx{前缀？}
    pfx -->|"/fs/..."| FLASH["flashFs\n(internal flash)"]
    pfx -->|"/sd/..."| SDCARD["sd\n(SD card)"]
    pfx -->|"/"| ROOT["virtual root\nlists fs/ and sd/"]
    pfx -->|其他| ERR["NULL / false"]
```

**第 1 层 —— 路由器**（`esp3d_globalfs.h`）：检查路径前缀，并分派到正确的后端。对外提供统一的类 POSIX API（`open`、`close`、`exists`、`remove`、`rename`、`opendir`、`readdir`、`stat`、`getSpaceInfo`）。

**第 2 层 —— 后端**：
- `ESP3DFlash`（`esp3d_flash.h`）：内部闪存，挂载点 `/fs`，分区标签 `flashfs`。使用 `uint16_t` 嵌套计数器进行访问控制。
- `ESP3DSd`（`esp3d_sd.h`）：SD 卡，挂载点 `/sd`。使用 `pthread_mutex_t` 加看门狗计数器，以支持安全的并发访问和长时间访问。

**第 3 层 —— 实现**（编译时选择，每种介质一个）：
- 闪存：`esp_flash_fatFs.cpp`（`ESP3D_FATFS_FEATURE`）或 `esp_flash_littleFs.cpp`（`ESP3D_LITTLEFS_FEATURE`）
- SD：`esp_sd_spi.cpp`（`SD_INTERFACE_TYPE=0`）或 `esp_sd_sdio.cpp`（`SD_INTERFACE_TYPE=1`）

---

### 2. 更新服务

在 LVGL 启动之前**仅在启动时运行一次**。每次启动周期按优先级检测并执行一次来自 SD 卡的更新：

```mermaid
flowchart LR
    P1["① firmware\nesp3dfw.bin\n→ OTA 分区"]
    P2["② config\nesp3dcnf.ini\n→ NVS"]
    P3["③ resources\nui_resources.bin\n→ ui_resources 分区"]
    P4["④ theme_colors\nesp3dtheme.ini\n→ ui_resources 分区"]
    P5["⑤ language_packs\n/ui_*.lng\n→ ui_resources 分区"]
    P6["⑥ resource_patches\n/esp3dres/*.bin|*.fnt\n→ ui_resources 分区"]
    P1 --> P2 --> P3 --> P4 --> P5 --> P6
```

每次更新后，源文件会被重命名为 `.ok`（成功，配置中的机密信息已被打乱）或 `.bad`（失败），随后设备重启。更新进度通过 `ESP3DValues` 推送到 LVGL 更新屏幕。

---

### 3. 配置文件 — INI 解析器

`ESP3DConfigFile`（`esp3d_config_file.h`）是一个轻量级 INI 解析器，完全在固定大小的栈缓冲区上运行（不进行堆分配）。使用方：

| 调用方 | 文件 | 操作 |
|---|---|---|
| 更新服务 | `/sd/esp3dcnf.ini` | 解析全部设置 → NVS；撤销时对机密信息打码 |
| 翻译服务 | `/fs/*.lng` | 解析语言键值对 |
| UIManager | `/sd/esp3dtheme.ini` | 解析主题标记覆盖 |
| 宏管理器 | `/fs/macros.ini` | 解析已存储的 GCode 宏列表 |

两种模式：**带回调的全量扫描**（`processingFunction_t`）或**单键查找**（`processFile(section, key, buf, size)`）。`revokeFile()` 会用一份经过净化的副本原子性地替换原文件，副本中对受保护的键（密码、令牌、PIN）进行打码。

---

### 4. 传感器（休眠）

`ESP3DSensor`（`esp3d_sensor.h`）负责周期性轮询一个在编译期选定的硬件传感器 — DHT11/22、BMP280/BME280 或 ADC 模拟量。结果被规范化为 `ESP3DSensorData`，并通过 `[ESP210]` 命令和 mDNS 暴露。**目前没有开发板启用 `SENSOR_SERVICE`**；这是为未来 SKU 预留的基础工作。

---

## 依赖关系图

```mermaid
graph TD
    GFS["globalFs\nESP3DGlobalFileSystem"]
    FLH["flashFs\nESP3DFlash"]
    SDDRV["sd\nESP3DSd"]
    UPD["ESP3DUpdateService"]
    CFG["ESP3DConfigFile"]
    SET["ESP3DSettings\n（NVS）"]
    RES["esp3d_resources\n（ui_resources 分区）"]
    VAL["ESP3DValues\n（可观察对象）"]
    TRANS["ESP3DTranslationService"]
    UI_SCR["更新屏幕\n（LVGL）"]

    UPD --> GFS
    UPD --> CFG
    UPD --> SET
    UPD --> RES
    UPD --> VAL
    CFG --> GFS
    TRANS --> CFG
    GFS --> FLH
    GFS --> SDDRV
    VAL --> UI_SCR
```

---

## 核心组件参考

| 组件 | 文件 | 说明 |
|---|---|---|
| `ESP3DGlobalFileSystem` | `main/modules/filesystem/esp3d_globalfs.h` | 路径路由外观层 —— 所有调用方的首选入口 |
| `ESP3DFlash` | `main/modules/filesystem/esp3d_flash.h` | 内部闪存文件系统驱动 |
| `ESP3DSd` | `main/modules/filesystem/esp3d_sd.h` | 带看门狗和互斥锁的 SD 卡文件系统驱动 |
| `esp3d_sd_config_t` | `main/modules/filesystem/esp3d_sd_config.h` | 开发板级 SD 引脚/接口配置结构体 |
| `ESP3DUpdateService` | `main/modules/update/esp3d_update_service.h` | 启动阶段的 SD 更新编排器 |
| `ESP3DConfigFile` | `main/modules/config_file/esp3d_config_file.h` | INI 风格文件解析器与撤销器 |
| `ESP3DSensor` / `ESP3DSensorData` | `main/modules/sensors/esp3d_sensor.h` | 传感器轮询外观（当前处于休眠状态） |

## 相关文档

- `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` — 共享 SD 总线协议（ESP32 ↔ MCU 所有权交接）
- `docs/guides/esp32_memory_constraints.md` — 堆内存预算；SD/闪存分配规则
- `docs/guides/ui_resources_guide.md` — 由更新服务校验的 UI 资源分区格式
- `docs/ui_resources/development.md` — 二进制格式、分区结构与补丁机制
- `main/core/includes/esp3d_settings.h` — 更新服务与传感器模块读取的 NVS 设置
- `main/modules/values/esp3d_values.h` — 用于向 LVGL 反馈更新进度的可观察系统

## 相关模块

- [sensors](sensors.md)


## 设计文档（代码仓库）

- [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md)
- [update_ota.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
