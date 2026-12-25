---
title: "工厂日志模块"
---

# 工厂日志模块

`factory_logging` 模块为 Factory 应用提供了一个极简、自包含的调试日志开关。它定义了一个编译期门控的日志宏（`FACTORY_LOGD`）和一个运行时辅助函数（`factory_log_silence_sd_stack`），用于抑制冗长的 SD/FAT 驱动输出。这两个原语共同作用，使生产环境中的 UART 输出保持干净，同时在开发期间仍允许定向的调试输出——且不依赖主固件的 `esp3d_log` 基础设施。

---

## 架构概述

```mermaid
graph TD
    A["Factory/CMakeLists.txt<br/>ENABLE_FACTORY_DEBUG_LOG"] -->|定义| B["FACTORY_LOG_LEVEL<br/>0 或 1"]

    B -->|"0 - 生产环境默认"| C["FACTORY_LOGD<br/>→ 空操作 do{}while(0)"]
    B -->|"1 - 调试构建"| D["FACTORY_LOGD<br/>→ ESP_LOGI"]

    E["sdkconfig.prod_log<br/>构建时覆盖"] -->|"严格的日志上限<br/>位于 app_main 之前"| F["ESP-IDF 启动日志<br/>在静态层面被屏蔽"]

    D -->|"将 sdkconfig 上限提升至 INFO"| G["SD 栈在运行时<br/>变为详细输出"]
    G -->|运行时修复| H["factory_log_silence_sd_stack()"]
    H -->|"esp_log_level_set(NONE)"| I["sdmmc / vfs_fat_sdmmc<br/>sdmmc_periph / sdmmc_req<br/>sdmmc_common / fatfs<br/>sdspi / sd_diskio"]

    J["app_main()"] -->|"仅在启动时调用一次"| H
    J -->|"全程使用"| MACRO["FACTORY_LOGD"]
    J -->|"始终启用"| K["ESP_LOGW / ESP_LOGE<br/>警告与错误"]
```

该模块有意采用**单头文件设计**：每个开发板都将 `factory_log.h` 复制到自己的 `Factory/main/` 目录中。不存在共享组件依赖——工厂应用是一个独立的 ESP-IDF 项目，与主固件的组件树完全隔离。

---

## 模块上下文

`factory_logging` 模块是 [Factory 应用与引导程序](factory_app.md) 的子模块。它仅在工厂应用内部使用，且**不依赖主固件的 `esp3d_log` 系统**（记录于 `docs/guides/esp3d_log_guide.md`）。

```mermaid
graph LR
    subgraph Factory_Application["工厂应用程序"]
        FL["factory_logging<br/>factory_log.h"]
        CORE["factory_core<br/>main.c"]
        GFX["factory_graphics<br/>gfx.c"]
        SD["factory_sdcard<br/>sdcard.c"]
        BTN["factory_buttons<br/>buttons.c"]
        BUZ["factory_buzzer<br/>buzzer.c"]
        ENC["factory_encoder<br/>encoder.c"]
        FL --> CORE
        FL --> GFX
        FL --> SD
        FL --> BTN
        FL --> BUZ
        FL --> ENC
    end

    subgraph Build_System["构建系统"]
        CMAKE["Factory/CMakeLists.txt"]
        SDKCFG["sdkconfig.prod_log"]
        CMAKE -->|"ENABLE_FACTORY_DEBUG_LOG"| FL
        SDKCFG -->|"静态日志上限覆盖"| FL
    end

    subgraph ESP_IDF["ESP-IDF 运行时"]
        ESPLOG["esp_log.h<br/>ESP_LOGI / esp_log_level_set"]
        FL -->|封装| ESPLOG
    end
```

---

## 文件布局

每个开发板的头文件都在各自的 `Factory/main/` 目录下有一份副本。所有副本都是**完全相同**的 —— 该文件没有通过 CMake 组件共享，目的是让每个 factory 工程都保持自包含并可独立构建。

| 开发板 | 路径 |
|---|---|
| esp32\_3248s035c | `boards/esp32_3248s035c/Factory/main/factory_log.h` |
| esp32\_3248s035r | `boards/esp32_3248s035r/Factory/main/factory_log.h` |
| esp32s3\_4827s043c | `boards/esp32s3_4827s043c/Factory/main/factory_log.h` |
| esp32s3\_8048\_touch\_lcd\_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/factory_log.h` |
| esp32s3\_8048s043c | `boards/esp32s3_8048s043c/Factory/main/factory_log.h` |
| esp32s3\_8048s050c | `boards/esp32s3_8048s050c/Factory/main/factory_log.h` |
| esp32s3\_8048s070c | `boards/esp32s3_8048s070c/Factory/main/factory_log.h` |
| esp32s3\_bzm\_tft35\_gt911 | `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` |
| esp32s3\_hmi43v3 | `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` |
| esp32s3\_zx3d50ce02s\_usrc\_4832 | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` |
| pibot\_pendant\_v1\_0 | `boards/pibot_pendant_v1_0/Factory/main/factory_log.h` |

---

## API 参考

### 编译期常量：`FACTORY_LOG_LEVEL`

```c
#ifndef FACTORY_LOG_LEVEL
#define FACTORY_LOG_LEVEL 0
#endif
```

| 属性 | 值 |
|---|---|
| **默认** | `0` — 生产模式；所有 `FACTORY_LOGD` 调用都变为空操作 |
| **设置方** | `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 选项 |
| **作用范围** | 独立于 sdkconfig 中的全局 `CONFIG_LOG_DEFAULT_LEVEL` |

> ⚠️ 该常量**仅**控制 `FACTORY_LOGD` 调用。无论此值为何，`ESP_LOGW` 和 `ESP_LOGE` 始终处于活动状态。

---

### 宏：`FACTORY_LOGD`

```c
// When FACTORY_LOG_LEVEL = 1 (debug build):
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)

// When FACTORY_LOG_LEVEL = 0 (production build):
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
```

**参数**

| 参数 | 类型 | 描述 |
|---|---|---|
| `tag` | `const char *` | ESP-IDF 日志标签字符串（例如 `"factory_sdcard"`） |
| `fmt` | `const char *` | `printf` 风格的格式化字符串 |
| `...` | 可变参数 | 格式化参数 |

**行为**

| 模式 | 展开 | 运行时开销 |
|---|---|---|
| 生产模式（`FACTORY_LOG_LEVEL=0`） | `do {} while (0)` — 空语句 | 零 — 被编译器消除 |
| 调试模式（`FACTORY_LOG_LEVEL=1`） | `ESP_LOGI(tag, fmt, ...)` | 正常的 ESP-IDF 日志路径 |

**用法示例**

```c
#include "factory_log.h"

static const char *TAG = "factory_sdcard";

esp_err_t sdcard_mount(void) {
    FACTORY_LOGD(TAG, "Mounting SD card...");
    // ... mount logic ...
    FACTORY_LOGD(TAG, "SD card mounted at /sdcard");
    return ESP_OK;
}
```

---

### 函数：`factory_log_silence_sd_stack`

```c
static inline void factory_log_silence_sd_stack(void);
```

通过将各个相关驱动标签经 `esp_log_level_set()` 设置为 `ESP_LOG_NONE`，抑制 ESP-IDF SD/FAT 驱动子系统产生的详细运行时输出。

**已静默的标签**

| 标签 | 驱动组件 |
|---|---|
| `sdmmc` | SD/MMC 核心驱动 |
| `vfs_fat_sdmmc` | SD 上 FAT 之上的 VFS 层 |
| `sdmmc_periph` | SD 外设 HAL |
| `sdmmc_req` | SD 请求队列 |
| `sdmmc_common` | SD 通用工具 |
| `fatfs` | FatFS 文件系统 |
| `sdspi` | SD over SPI 驱动 |
| `sd_diskio` | SD 磁盘 I/O 层 |

**调用位置**：在 `app_main()` 开头调用一次，位于首次调用 `sdcard_mount()` 之前。

```c
void app_main(void) {
    factory_log_silence_sd_stack();  // suppress SD stack chatter first
    // ...
    sdcard_mount();
}
```

> **为什么调试构建需要这样做**：当 `FACTORY_LOG_LEVEL=1` 时，构建使用基础 `sdkconfig`，它把全局日志上限提升到 `INFO`。这会导致 SD/FAT 驱动栈输出其自身的内部进度消息——与工厂逻辑无关——使 UART 输出难以阅读。`factory_log_silence_sd_stack()` 会在初始化之后于运行时重新静音这些特定标签。

---

## 双层静默策略

该模块使用两种互补的机制来控制日志输出，每种机制针对启动过程的不同阶段：

```mermaid
sequenceDiagram
    participant BUILD as 构建系统
    participant BOOT  as ESP-IDF 启动（app_main 之前）
    participant APP   as app_main()
    participant UART  as UART 输出

    BUILD->>BUILD: 应用 sdkconfig.prod_log 覆盖配置<br/>（仅在 ENABLE_FACTORY_DEBUG_LOG=OFF 时）
    Note over BUILD: 静默 spi_flash、esp_partition、<br/>fatfs/sdmmc 启动横幅及启动日志
    BOOT->>UART: ESP-IDF 内部启动日志<br/>（由 sdkconfig 上限过滤）
    APP->>APP: factory_log_silence_sd_stack()
    Note over APP: 动态 esp_log_level_set(NONE)<br/>适用于全部 8 个 SD/FAT 驱动标签
    APP->>UART: FACTORY_LOGD → ESP_LOGI<br/>（仅在 FACTORY_LOG_LEVEL=1 时）
    APP->>UART: ESP_LOGW / ESP_LOGE<br/>（始终启用，两种模式均生效）
```

| 层 | 机制 | 阶段 | 控制内容 |
|---|---|---|---|
| **静态** | `sdkconfig.prod_log` 构建覆盖配置 | `app_main()` 之前 | ESP-IDF 启动横幅、`spi_flash`、`esp_partition`、早期 FAT/SD 启动日志 |
| **动态** | `factory_log_silence_sd_stack()` | `app_main()` 内部 | 全部 8 个驱动标签的 SD/FAT 驱动运行时输出 |

---

## 构建配置

### 启用调试日志

每个开发板的 `Factory/CMakeLists.txt` 都提供了一个控制日志的选项。启用后，它会：
1. 定义 `FACTORY_LOG_LEVEL=1`，使 `FACTORY_LOGD` 展开为 `ESP_LOGI`
2. 选择基础 `sdkconfig`（INFO 上限），而不是 `sdkconfig.prod_log` 覆盖配置

```cmake
option(ENABLE_FACTORY_DEBUG_LOG "Enable factory debug logging" OFF)

if(ENABLE_FACTORY_DEBUG_LOG)
    add_compile_definitions(FACTORY_LOG_LEVEL=1)
    # Build uses base sdkconfig (INFO-level ceiling)
else()
    # Build applies sdkconfig.prod_log overlay (strict / silent)
endif()
```

构建时启用调试日志：

```bash
idf.py -DENABLE_FACTORY_DEBUG_LOG=ON build
```

### 日志级别矩阵

| 构建模式 | `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 输出 | 使用的 sdkconfig | 运行时的 SD 栈 |
|---|---|---|---|---|
| **生产环境** | `0` | 无（空操作） | `sdkconfig.prod_log`（严格上限） | 在构建阶段即被屏蔽 |
| **调试** | `1` | `ESP_LOGI(...)` | 基础 `sdkconfig`（INFO 上限） | 运行时通过 `factory_log_silence_sd_stack()` 屏蔽 |

---

## 数据流

```mermaid
flowchart TD
    A["开发者调用<br/>FACTORY_LOGD(TAG, msg)"] --> B{"FACTORY_LOG_LEVEL?"}
    B -->|"0 - 生产环境"| C["宏 → do{}while(0)<br/>零开销，无输出"]
    B -->|"1 - 调试"| D["宏 → ESP_LOGI(TAG, msg)"]
    D --> E{"该 TAG 的<br/>ESP-IDF 日志级别？"}
    E -->|"> ESP_LOG_NONE"| F["消息输出<br/>到 UART"]
    E -->|"== ESP_LOG_NONE<br/>（由 factory_log_silence_sd_stack 设置）"| G["消息被抑制"]

    H["ESP_LOGW / ESP_LOGE 调用"] --> I["始终输出<br/>不受 FACTORY_LOG_LEVEL 影响"]
```

---

## 与主固件日志的关系

工厂应用的日志系统与主固件的 `esp3d_log` 基础设施**完全分离**。它们仅共用底层的 ESP-IDF `esp_log.h` 层。

| 方面 | 工厂应用（`factory_log.h`） | 主固件（`esp3d_log`） |
|---|---|---|
| 主要宏 | `FACTORY_LOGD` | `esp3d_log` / `esp3d_log_d` |
| 后端 | `ESP_LOGI`——直接调用 ESP-IDF | 可插拔：串口、SD、telnet、WebSocket、UART2 |
| 运行时钩子 | 无 | `esp3d_log_register_hook` |
| 详细程度控制 | 编译期（`FACTORY_LOG_LEVEL`） | 两级：`esp3d_log`（始终）/ `esp3d_log_d`（仅调试） |
| 作用范围 | 仅工厂独立应用 | 完整的主固件栈 |
| 是否与主固件共用代码 | 否 | 是——`components/esp3d_log/` |

有关主固件日志的详细信息，请参阅 `docs/guides/esp3d_log_guide.md`。

---

## 依赖项

```mermaid
graph LR
    FL["factory_log.h<br/>factory_logging"] -->|包含| ESPLOG["esp_log.h<br/>ESP-IDF 内置"]
    FL -.->|被使用于| CORE["factory_core<br/>main.c"]
    FL -.->|被使用于| GFX["factory_graphics<br/>gfx.c"]
    FL -.->|被使用于| SD["factory_sdcard<br/>sdcard.c"]
    FL -.->|被使用于| BTN["factory_buttons<br/>buttons.c"]
    FL -.->|被使用于| BUZ["factory_buzzer<br/>buzzer.c"]
    FL -.->|被以下项使用| ENC["factory_encoder<br/>encoder.c"]
```

**外部依赖**：仅使用 ESP-IDF 的 `esp_log.h`。  
**内部依赖**：无 —— 在链接时不依赖任何主固件组件。

---

## 设计说明

- **仅头文件**：整个模块就是一个单独的 `#pragma once` 头文件，没有 `.c` 文件，也没有 CMake 组件注册。引入成本为零。
- **生产环境零开销**：`FACTORY_LOGD` 展开为 `do {} while (0)`。所有优化编译器都会将其完全消除 —— 不会生成任何指令，也不会有字符串字面量进入生产二进制文件。
- **生产环境中没有字符串表**：由于当 `FACTORY_LOG_LEVEL=0` 时 `FACTORY_LOGD` 是空操作，`tag` 和 `fmt` 字符串字面量永远不会被写入生产固件镜像。
- **警告与错误始终启用**：直接使用 `ESP_LOGW` 和 `ESP_LOGE` —— 它们绕过 `FACTORY_LOGD`，从不被屏蔽。关键问题在生产构建和调试构建中都保持可见。
- **每块开发板一份副本是有意为之**：该头文件被复制多份，而不是放在共享组件中。每块开发板的 `Factory/` 目录都是一个独立的 ESP-IDF 工程；共享组件将需要一个公共注册表或 `EXTRA_COMPONENT_DIRS` 配置，这与工厂应用的隔离模型相矛盾。
- **`static inline` 函数**：`factory_log_silence_sd_stack()` 被声明为 `static inline`，以避免在同一工厂构建中该头文件被多个编译单元包含时出现重复符号的链接错误。

## 相关文档

- [Factory Application & Bootloader](factory_app.md) —— 上级模块；包含工厂应用入口（`app_main`）以及所有工厂子模块
- [Factory SD Card](factory_sdcard.md) —— SD 卡模块，`factory_log_silence_sd_stack()` 会屏蔽该模块驱动的冗余输出
- `docs/guides/esp3d_log_guide.md` —— 固件主日志系统（`esp3d_log` 宏、后端、hook API）；与本模块不同
- `docs/Factory/` —— 工厂应用与自定义 bootloader 的概述文档
