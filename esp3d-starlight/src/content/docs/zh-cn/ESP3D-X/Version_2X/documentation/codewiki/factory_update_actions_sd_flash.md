---
title: "Factory — SD 卡刷写更新操作"
---

# Factory — SD 卡刷写更新操作

## 简介

`factory_update_actions_sd_flash` 是工厂恢复应用的子模块，负责**将固件和 UI
资源从 SD 卡刷写到内部闪存**。它提供三个函数，构成了基于 SD 卡的更新路径的
核心：

| 函数 | 用途 |
|---|---|
| `probe_sd_files` | 非破坏性 SD 扫描——检测存在哪些更新文件 |
| `action_sd_update` | 将 `esp3dfw.bin` 从 SD 卡刷写到指定的 OTA 应用分区 |
| `action_sd_update_res` | 将 `ui_resources.bin` 从 SD 卡刷写到 `ui_resources` 数据分区 |

这些函数是跨开发板的：同样的逻辑在每块开发板的 `Factory/main/main.c` 中都有
一份，各变体之间只有显示驱动的头文件包含以及少量与开发板相关的布局常量不同。

---

## 工厂应用中的上下文

工厂恢复应用是一个独立的 ESP-IDF 应用，存放在专用的 `factory` 分区中。进入
它有两种方式：从自定义 bootloader 进入（带物理恢复按键的开发板），或通过主
固件的 `[ESP444]FACTORY` 软件触发。工厂应用的完整入口说明见
[factory_app_entry.md](factory_app_entry.md)，而在显示菜单之前执行的
OTA 数据恢复步骤见 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。

```mermaid
graph TD
    subgraph "工厂应用"
        A[app_main] --> B[restore_otadata_from_backup]
        B --> C[draw_menu]
        C --> D{用户选择操作}
        D --> E[execute_selected_action]
        E --> F[action_boot_partition]
        E --> G["action_sd_update(label)"]
        E --> H[action_sd_update_res]
    end

    subgraph "factory_update_actions_sd_flash - 此模块"
        I[probe_sd_files]
        G
        H
    end

    C --> I
    G --> I
    H --> I

    style G fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style H fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
    style I fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

### 模块在工厂层级中的位置

```mermaid
graph TD
    FA["工厂应用与引导加载程序"]
    APP["factory_app / factory_app_core"]
    CORE["factory_core"]
    UA["factory_update_actions"]
    OTAD["factory_update_actions_otadata"]
    FLASH["factory_update_actions_sd_flash ◀ 本模块"]
    DISP["factory_update_actions_dispatch"]

    FA --> APP --> CORE --> UA
    UA --> OTAD
    UA --> FLASH
    UA --> DISP

    style FLASH fill:#1e3a5f,color:#cce5ff,stroke:#4a90d9
```

同级模块：

- [`factory_update_actions_otadata.md`](factory_update_actions_otadata.md) —
  在启动时恢复 OTA 数据备份，使从恢复模式断电后能返回到正确的应用程序分区。
- [`factory_update_actions.md`](factory_update_actions.md) — 父模块
  概述，统一涵盖全部三个更新操作子模块。

---

## 组件概述

### `probe_sd_files`

挂载 SD 卡，尝试打开每个预期的更新文件，并设置全局
`sd_has_fw` / `sd_has_res` 标志。这些标志由
`draw_sd_indicators()`（属于 [factory_visual_feedback](factory_menu_system.md)
）读取，用于在菜单标题栏中显示或隐藏 "FW" 和 "RES" 标签。

```mermaid
flowchart LR
    A([probe_sd_files]) --> B{sdcard_mount}
    B -- 失败 --> Z([return —— 标志保持为 false])
    B -- 成功 --> C{fopen esp3dfw.bin}
    C -- 已找到 --> D[sd_has_fw = true\nfclose]
    C -- 未找到 --> E[sd_has_fw = false]
    D --> F{fopen ui_resources.bin}
    E --> F
    F -- 已找到 --> G[sd_has_res = true\nfclose]
    F -- 未找到 --> H[sd_has_res = false]
    G --> I([sdcard_unmount])
    H --> I
```

**调用点：**
- `app_main` —— 在初始化期间调用一次，位于首次
  `draw_menu` 之前。
- `action_sd_update`（失败路径）—— 在刷写尝试失败后调用，
  以便重新绘制的菜单反映当前 SD 卡状态（`.bad` 重命名已将原来的 `.bin` 移除）。
- `action_sd_update_res`（失败路径）—— 原因相同。

---

### `action_sd_update`

使用 ESP-IDF 的 OTA API，将 SD 卡中的固件二进制文件刷写到指定的 OTA 应用
分区。目标分区标签由调用方传入（`"app0"` 或 `"app1"`），使同一个函数
能够同时服务于两个菜单项。

#### 固件刷写 —— 正常流程

```mermaid
sequenceDiagram
    participant M as 菜单分发
    participant U as action_sd_update
    participant SD as SD 卡
    participant OTA as ESP-IDF OTA API
    participant DISP as 显示（visual_feedback）
    participant SNAP as 快照（ENABLE_SNAPSHOT）

    M->>U: action_sd_update("app0")
    U->>OTA: esp_partition_find_first(APP, label)
    OTA-->>U: update_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/esp3dfw.bin")
    SD-->>U: fw_file
    U->>SD: fseek/ftell - 获取 fw_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>OTA: esp_ota_begin(update_part, fw_size)
    OTA-->>U: ota_handle

    loop 每个 1024 字节的数据块，直到已写入 == fw_size
        U->>SD: fread(buf, 1, 1024, fw_file)
        SD-->>U: read_len 字节
        U->>OTA: esp_ota_write(ota_handle, buf, read_len)
        U->>DISP: draw_progress(percent)[百分比变化时]
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(fw_file)
    U->>OTA: esp_ota_end(ota_handle)
    U->>OTA: esp_ota_set_boot_partition(update_part)
    U->>DISP: draw_result(true, "Success! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: 重命名 esp3dfw.bin → esp3dfw.ok
    U->>SD: sdcard_unmount()
    U->>OTA: esp_restart()
```

#### 固件刷写 — 失败路径

```mermaid
flowchart TD
    A([action_sd_update]) --> B{找到分区了吗？}
    B -- 否 --> ERR1[show_status\n未找到分区！]
    B -- 是 --> C{sdcard_mount 成功吗？}
    C -- 否 --> ERR2[show_status\n没有 SD 卡！]
    C -- 是 --> D{fopen esp3dfw.bin 成功吗？}
    D -- 否 --> ERR3[show_status\nSD 卡上没有 esp3dfw.bin！]
    D -- 是 --> E{0 < fw_size ≤ 分区大小？}
    E -- 否 --> ERR4[show_status\n固件大小无效！]
    E -- 是 --> F{esp_ota_begin 成功？}
    F -- 否 --> ERR5[show_status\nOTA 启动失败！]
    F -- 是 --> G[数据块循环]
    G --> H{所有数据块均已写入？}
    H -- 读取错误 --> FAIL
    H -- 写入错误 --> FAIL
    H -- 是 --> I{esp_ota_end 正常？}
    I -- 否 --> FAIL
    I -- 是 --> J{set_boot_partition 正常？}
    J -- 否 --> FAIL
    J -- 是 --> K["重命名 → .ok\nesp_restart()"]

    FAIL[ok = false] --> L[esp_ota_abort\ndraw_result false]
    L --> N["重命名 → .bad\nsdcard_unmount"]
    N --> O[probe_sd_files]
    O --> P[draw_menu]

    ERR1 & ERR2 & ERR3 & ERR4 & ERR5 --> Q([return])
```

---

### `action_sd_update_res`

从 SD 卡将 UI 资源二进制文件刷写到 `ui_resources` DATA 分区。此路径使用原始分区 API（`esp_partition_erase_range` + `esp_partition_write`），因为 `ui_resources` 是 DATA 分区，而不是 OTA 应用分区，并且没有 OTA 完整性元数据。

#### 资源刷写 — 正常路径

```mermaid
sequenceDiagram
    participant M as 菜单分发
    participant U as action_sd_update_res
    participant SD as SD 卡
    participant PART as ESP-IDF 分区 API
    participant DISP as 显示（visual_feedback）
    participant SNAP as 快照（ENABLE_SNAPSHOT）

    M->>U: action_sd_update_res()
    U->>PART: esp_partition_find_first(DATA, "ui_resources")
    PART-->>U: res_part
    U->>SD: sdcard_mount()
    SD-->>U: ESP_OK
    U->>SD: fopen("/sdcard/ui_resources.bin")
    SD-->>U: res_file
    U->>SD: fread(bin_hdr, 16) - 读取构建头
    Note over U: 校验 'ESP3' 魔数 + 记录变体字符串<br/>（仅警告，不匹配时不会中止）
    U->>SD: fseek(0, SEEK_END) / ftell - 获取 res_size
    U->>DISP: draw_flashing_screen()
    U->>SNAP: snapshot_check()
    U->>PART: esp_partition_erase_range(res_part, 0, res_part->size)

    loop 每个 1024 字节的数据块，直到 written == res_size
        U->>SD: fread(buf, 1, 1024, res_file)
        SD-->>U: read_len 字节
        U->>PART: esp_partition_write(res_part, offset, buf, read_len)
        U->>DISP: draw_progress(percent)［百分比变化时］
        U->>SNAP: snapshot_check()
    end

    U->>SD: fclose(res_file)
    U->>DISP: draw_result(ok, "Done! Rebooting...")
    U->>SNAP: snapshot_check()
    U->>SD: 重命名 ui_resources.bin → ui_resources.ok
    U->>SD: sdcard_unmount()
    U->>PART: esp_restart()
```

---

## SD 文件协议

该模块定义了一个确定性的重命名协议，作为在后续任何重启之后仍然保留的持久结果标记：

```mermaid
stateDiagram-v2
    [*] --> Present : 文件已放入 SD 卡

    state "存在 esp3dfw.bin" as Present
    state "正在刷写" as InProgress
    state "esp3dfw.ok - 成功" as OK
    state "esp3dfw.bad - 失败" as BAD

    Present --> InProgress : 已调用 action_sd_update
    InProgress --> OK : 刷写成功\n将 .bin 重命名为 .ok
    InProgress --> BAD : 刷写失败\n将 .bin 重命名为 .bad

    OK --> Present : 用户将 .ok 重命名为 .bin\n（手动重试）
    BAD --> Present : 用户将 .bad 重命名为 .bin\n（手动重试）
```

相同的状态机同样适用于 `ui_resources.bin / .ok / .bad`。

### 已定义的文件名

```c
#define FW_FILENAME      "/sdcard/esp3dfw.bin"
#define FW_OK_FILENAME   "/sdcard/esp3dfw.ok"
#define FW_BAD_FILENAME  "/sdcard/esp3dfw.bad"

#define RES_FILENAME     "/sdcard/ui_resources.bin"
#define RES_OK_FILENAME  "/sdcard/ui_resources.ok"
#define RES_BAD_FILENAME "/sdcard/ui_resources.bad"
```

### 协议设计依据

| 属性 | 优势 |
|---|---|
| **重入安全性** | 重启回到出厂应用后，`.bin` 文件不存在，因此不会自动重新刷写 |
| **事后可见性** | 技术人员可以检查 SD 卡，无需 UART 日志即可确定上一次刷写的结果 |
| **手动重试** | 在主机上把 `.bad` 重命名为 `.bin` 即可排队重试，无需重新复制原始二进制文件 |

---

## 构建头校验（仅资源）

`action_sd_update_res` 会在执行任何擦除之前，先读取 `ui_resources.bin` 的前 16 个字节：

```
Offset  Size  Content
0       4     Magic bytes: 'E' 'S' 'P' '3'
4       12    Variant string (null-padded, e.g. "fluidnc_ser")
```

变体字符串（自引入该头以来由 `generate_resources.py` 写入）编码了固件类型与传输方式的组合。如果二进制变体与目标开发板的配置不匹配，只会记录一条警告，**不会**中止刷写——这样可以保持与早于该头的旧版二进制文件的兼容性。

> 完整的二进制格式规范以及 `generate_resources.py` 流程，请参见
> [`ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)。

---

## 关键设计决策

### 固定 1024 字节栈缓冲区——不使用堆分配

```c
uint8_t buf[1024];
```

两个刷写函数都使用固定栈分配的 1024 字节块缓冲区。这是有意为之：

- 出厂恢复应用在没有 LVGL、WiFi 或 BT 协议栈的情况下运行——堆比量产固件中更大，但仍然受限，并且在挂载 SD 卡后可能出现碎片。
- 刷写过程中 `malloc` 失败会让分区处于半写入状态，且没有优雅的恢复路径。
- 1024 字节在项目范围的安全栈缓冲区限制之内（参见
  [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。

### OTA API 与原始分区写入

| 目标分区 | 使用的 API | 原因 |
|---|---|---|
| `app0` / `app1` | `esp_ota_begin` / `esp_ota_write` / `esp_ota_end` | 应用分区需要 OTA 完整性元数据，供 ESP-IDF 回滚跟踪使用 |
| `ui_resources` | `esp_partition_erase_range` + `esp_partition_write` | DATA 分区——没有 OTA 元数据，直接写入是正确的做法，也更简单 |

### 快照集成

当以 `ENABLE_SNAPSHOT` 编译时，两个刷写函数都会在以下三个位置调用
`snapshot_check()`：

1. 紧随 `draw_flashing_screen()` 之后——捕获初始屏幕状态。
2. 在块循环内，每变化一个百分点调用一次（`s_flash_last_percent`
   缓存上一次的值，这样快照之后的完整重绘与快照时的实际进度保持一致）。
3. 在 `draw_result()` 之后——捕获最终的成功或失败屏幕。

`s_snap_in_flash` 标志告诉快照子系统在捕获期间要重绘哪一种屏幕布局
（`draw_flashing_screen` + `draw_progress` 还是 `draw_menu`）。

> 有关完整的快照机制，请参阅 [factory_snapshot.md](factory_snapshot.md)。

---

## 依赖项

```mermaid
graph LR
    subgraph THIS["factory_update_actions_sd_flash"]
        PSF[probe_sd_files]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
    end

    subgraph SDMOD["factory_sdcard"]
        MOUNT[sdcard_mount]
        UMOUNT[sdcard_unmount]
    end

    subgraph VF["factory_visual_feedback"]
        DFS[draw_flashing_screen]
        DP[draw_progress]
        DR[draw_result]
        DM[draw_menu]
        SS[show_status]
    end

    subgraph SNAP["出厂快照（ENABLE_SNAPSHOT）"]
        SC[snapshot_check]
    end

    subgraph IDF["ESP-IDF"]
        OTAAPI["esp_ota_begin / write / end / abort\nesp_ota_set_boot_partition"]
        PAPI["esp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SYS["esp_restart\nesp_get_free_heap_size"]
    end

    PSF --> MOUNT & UMOUNT
    ASU --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & OTAAPI & PAPI & SYS
    ASUR --> MOUNT & UMOUNT & DFS & DP & DR & DM & SS & SC & PAPI & SYS
```

---

## 各开发板特定说明

这三个函数在所有开发板上的**逻辑完全相同**。开发板之间的差异仅限于：

- 显示驱动的 `#include`（`st7796.h`、`st7262.h`、`ili9341.h` 等）
- 布局常量（`MENU_START_Y`、`FONT_WIDTH`、`BTN_CIRCLE_R` 等），它们只控制
  视觉反馈辅助函数，不影响刷写逻辑。

本模块之外存在一个特定于开发板的前提条件：在
**`esp32s3_8048_touch_lcd_7`** 上，必须在任何 `sdcard_mount()` 调用**之前**
初始化 CH422G IO 扩展器并置位其 SD_CS 线（`EXIO3`）。这在 `app_main` 中通过
`io_ch422g_configure()` 处理，该函数在 `touch_init()` 建立共享 I2C 总线之后
运行。本模块中的函数直接调用 `sdcard_mount()`，并依赖该初始化已经完成。

### 支持的开发板

| 开发板 | 固件刷写 | 资源刷写 |
|---|---|---|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✓ |

---

## 刷写安全约束

### 危险写入许可

工厂版 `sdkconfig` 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
`action_sd_update_res` 会调用 `esp_partition_erase_range`，其目标 flash 地址
可能会被 ESP-IDF 默认的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 策略拒绝。
这是有意为之——工厂应用是一个特权恢复工具，拥有明确的 flash 管理权限。

### `OTADATA_BACKUP_OFFSET` 与分区边界

OTA 数据备份扇区（由主固件的 `esp444.cpp` 写入）位于分区表下方的区域。
固件刷写路径不得与该区域重叠。`OTADATA_BACKUP_OFFSET`（0xB000）和
`OTADATA_OFFSET`（0x10000）被定义在第一个应用分区之下很靠后的位置，并在本
工厂应用与主固件之间保持同步。移植到新开发板时，请验证这两个值对目标 flash
布局仍然有效。

### 刷写期间的日志

工厂版日志使用来自 `factory_log.h` 的 `FACTORY_LOGD` 宏。SD 协议栈
（FatFS/SDMMC）通过 `app_main` 中调用的 `factory_log_silence_sd_stack()`
静默，以减少刷写进度显示期间的 UART 噪声。为便于诊断，在进入刷写时和 SD
挂载之后都会通过 `esp_get_free_heap_size()` 记录调试堆内存值。

> 有关通用的日志约定，请参阅
> [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。
> `FACTORY_LOGD` 是主固件中同一模式在纯 C 中的改编版本。

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [factory_app_entry.md](factory_app_entry.md) | 工厂应用入口（`app_main`）——硬件初始化与菜单引导 |
| [factory_update_actions.md](factory_update_actions.md) | 父模块——所有更新操作汇总 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | 菜单之前的 OTA 数据备份恢复 |
| [factory_menu_system.md](factory_menu_system.md) | 菜单绘制、导航、SD 指示器 |
| [factory_sdcard.md](factory_sdcard.md) | SD 卡挂载/卸载实现 |
| [factory_snapshot.md](factory_snapshot.md) | 屏幕快照捕获到 SD（调试功能） |
| [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | `ui_resources` 二进制格式与构建流程 |
| [guides/tools.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/tools.md) | 主机端刷写辅助工具（`flash_factory.py`、`flash_all.py`） |
| [guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆内存与碎片约束 |
