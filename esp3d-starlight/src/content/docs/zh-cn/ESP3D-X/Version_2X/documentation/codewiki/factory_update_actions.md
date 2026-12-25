---
title: "工厂更新操作"
---

# 工厂更新操作

## 概述

`factory_update_actions` 模块实现了由工厂分区应用程序执行的**恢复与更新操作**。它是恢复菜单的运作核心：从 SD 卡刷写新的固件或 UI 资源、在 OTA 应用分区之间切换，以及恢复 OTA 数据扇区，从而确保在恢复环境中重新上电时总能回到正确的应用槽位。

该模块会在每一个受支持的开发板变体上运行。其逻辑**在所有开发板上完全相同**；各实现之间仅有显示驱动的头文件包含和布局缩放常量（`FONT_WIDTH`、`BTN_CIRCLE_R`、`SCREEN_WIDTH`）不同。每个开发板都在 `boards/<board>/Factory/main/main.c` 中保留自己的一份副本。

### 在工厂应用程序中的位置

工厂应用程序是一个独立的 ESP-IDF 应用程序，存放在专用的 `factory` 闪存分区中，与主固件完全分离，且不依赖 LVGL。工厂应用程序内部的模块层级如下：

```
Factory_Application_&_Bootloader
└── factory_app / factory_app_core
    ├── factory_app_entry        – app_main, hardware init
    ├── factory_menu_system      – menu rendering, navigation
    ├── factory_update_actions   ← THIS MODULE
    ├── factory_visual_feedback  – draw_progress, draw_result, draw_flashing_screen
    ├── factory_snapshot         – GPIO0 screen-capture helper (optional)
    └── factory_input_dispatch   – dispatch_button, touch_hint_hit_test
```

---

## 架构

```mermaid
flowchart TD
    AppMain["app_main\n(factory_app_entry)"]
    Restore["restore_otadata_from_backup\n(startup - before anything else)"]
    Probe["probe_sd_files\n(refresh SD availability flags)"]
    Menu["factory_menu_system\n(user selection)"]
    Dispatch["execute_selected_action"]

    Boot["action_boot_partition\nboot_partition"]
    SDfw["action_sd_update\n(firmware flash)"]
    SDres["action_sd_update_res\n(resources flash)"]

    OtaAPI["ESP-IDF OTA API\nesp_ota_begin / write / end\nesp_ota_set_boot_partition"]
    FlashAPI["ESP-IDF Flash API\nesp_flash_read / write / erase\nesp_partition_write"]
    SDCard["SD Card\nesp3dfw.bin → .ok / .bad\nui_resources.bin → .ok / .bad"]
    Visual["factory_visual_feedback\ndraw_progress / draw_result\ndraw_flashing_screen"]
    Snapshot["factory_snapshot\n(ENABLE_SNAPSHOT only)"]

    AppMain -->|"首次调用"| Restore
    AppMain -->|"菜单就绪"| Probe
    Probe --> SDCard

    Menu --> Dispatch
    Dispatch --> Boot
    Dispatch --> SDfw
    Dispatch --> SDres

    Boot --> OtaAPI
    SDfw --> OtaAPI
    SDfw --> SDCard
    SDfw --> Visual
    SDfw -.->|"可选"| Snapshot
    SDres --> FlashAPI
    SDres --> SDCard
    SDres --> Visual
    SDres -.->|"可选"| Snapshot
    Restore --> FlashAPI
```

---

## 子模块

该模块分为三个功能区域，每个区域都有单独的详细文档。

### 1. [OTA 数据备份与恢复](factory_update_actions_otadata.md)

实现 **`restore_otadata_from_backup`**。它在启动时调用一次——在显示屏、SD 卡或菜单初始化之前——从分区表之前的保留 flash 地址（`0xB000`）读取 ESP32 OTA 数据扇区的备份副本，用 32 位魔数（`0xAA55AA55`）进行校验，然后将其写回真正的 OTA 数据位置（`0x10000`/`0x11000`）。这确保了在恢复环境中重新上电时，无需用户干预即可恢复到正确的主应用程序槽位。

关键要点：
- 该备份由**主固件**（在 `esp444.cpp` 中）在将启动分区切换为 `factory` 之前写入。
- 需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 `0xB000` 位于第一个分区表项之下。
- 恢复成功后，备份扇区会立即被擦除，以防止后续启动时重复执行恢复。
- 当不存在有效备份时返回 `false`（不执行任何操作）——正常的冷启动会静默跳过。

### 2. [SD 卡刷写操作](factory_update_actions_sd_flash.md)

实现 **`probe_sd_files`**、**`action_sd_update`** 和 **`action_sd_update_res`**。

- **`probe_sd_files`** —— 挂载 SD 卡并检查 `esp3dfw.bin` 和 `ui_resources.bin`。它设置 `sd_has_fw` 和 `sd_has_res` 布尔标志，菜单用其显示/隐藏 SD 卡可用性指示。在启动时以及从任何失败的更新返回后调用。

- **`action_sd_update(target_label)`** —— 完整的 OTA 固件刷写：打开 `esp3dfw.bin`，根据目标分区校验文件大小，调用 `esp_ota_begin` → 以 1 KB 为单位循环调用 `esp_ota_write`（每次迭代更新 `draw_progress`）→ 调用 `esp_ota_end`，设置启动分区，将文件重命名为 `esp3dfw.ok`，然后重启。任何失败都会通过 `esp_ota_abort` 中止，并将文件重命名为 `esp3dfw.bad`。

- **`action_sd_update_res`** —— 资源分区刷写：打开 `ui_resources.bin`，读取其 16 字节的构建头（`"ESP3"` + 12 字符的变体字符串）以记录变体不匹配的日志，擦除整个 `ui_resources` 数据分区，然后通过 `esp_partition_write` 以 1 KB 为单位写入。成功后重命名为 `ui_resources.ok` 并重启；失败则重命名为 `ui_resources.bad`。

### 3. [启动分区与动作分发](factory_update_actions_dispatch.md)

实现 **`boot_partition`**、**`action_boot_partition`** 和 **`execute_selected_action`**。

- **`boot_partition(label)`** —— 底层辅助函数：使用 `esp_partition_find_first` 按标签定位分区，调用 `esp_ota_set_boot_partition`，然后调用 `esp_restart`。

- **`action_boot_partition(label)`** —— UI 封装：显示一行状态信息（例如 "Booting app0…"），调用 `boot_partition`，如果未找到分区则通过 `show_status` 显示错误。

- **`execute_selected_action`** —— 中央分发开关：读取所选菜单项的 `menu_action_t` 值，并路由到正确的动作函数。

---

## `menu_action_t` 枚举

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,         // Switch boot partition → app0, restart
    MENU_ACTION_BOOT_APP1,         // Switch boot partition → app1, restart
    MENU_ACTION_SD_UPDATE_APP0,    // Flash esp3dfw.bin → app0, restart
    MENU_ACTION_SD_UPDATE_APP1,    // Flash esp3dfw.bin → app1, restart
    MENU_ACTION_SD_UPDATE_RES,     // Flash ui_resources.bin → ui_resources partition, restart
} menu_action_t;
```

`MENU_ACTION_BOOT_APP1` 和 `MENU_ACTION_SD_UPDATE_APP1` 仅在运行时由 `esp_partition_find_first` 检测到 `app1` 分区时才会显示。

---

## 关键常量

| 常量 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 真实 OTA 数据扇区地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000`（4 KB） | 闪存擦除单位 |
| `OTADATA_ENTRY_SIZE` | `32` 字节 | 单条 OTA 数据条目的大小 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 分区表之前的备份地址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数字的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于验证是否存在真实备份 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上的固件二进制文件 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 成功时的重命名目标 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 失败时的重命名目标 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上的资源二进制文件 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 成功时的重命名目标 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 失败时的重命名目标 |

> ⚠️ `OTADATA_BACKUP_OFFSET` 必须与主固件（`esp444.cpp`）中使用的值完全一致。若不一致，恢复功能会静默失效。

### 必需的 sdkconfig 条目

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

工厂应用会故意写入分区表以下的 flash 地址（`0xB000`）。此标志是 OTA 数据恢复功能正常工作所必需的。

---

## 更新流程图

### 固件刷写（`action_sd_update`）

```mermaid
sequenceDiagram
    participant User
    participant D as execute_selected_action
    participant SD as SD 卡（sdcard_mount / fopen）
    participant OTA as ESP-IDF OTA API
    participant V as factory_visual_feedback

    User->>D: 选择 "SD → app0" 或 "SD → app1"
    D->>SD: sdcard_mount()
    SD-->>D: ESP_OK
    D->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>D: FILE* fw_file
    D->>V: draw_flashing_screen()
    D->>OTA: esp_ota_begin(partition, fw_size, &handle)
    loop 每次读取 1 KB 数据块，直到文件末尾（EOF）
        D->>SD: fread(buf, 1, 1024, fw_file)
        D->>OTA: esp_ota_write(handle, buf, len)
        D->>V: draw_progress(written * 100 / fw_size)
    end
    D->>OTA: esp_ota_end(handle)
    D->>OTA: esp_ota_set_boot_partition(app0/app1)
    D->>SD: rename("esp3dfw.bin" → "esp3dfw.ok")
    D->>V: draw_result(true)
    D->>OTA: esp_restart()
```

### 资源刷写（`action_sd_update_res`）

```mermaid
sequenceDiagram
    participant D as action_sd_update_res
    participant SD as SD 卡
    participant P as ui_resources 分区
    participant V as factory_visual_feedback

    D->>SD: sdcard_mount()
    D->>SD: fopen("/sdcard/ui_resources.bin", "rb")
    D->>SD: fread(bin_hdr, 1, 16) - 记录日志 "ESP3" + 变体标签
    D->>V: draw_flashing_screen()
    D->>P: esp_partition_erase_range(0, partition→size)
    loop 按 1 KB 分块读取直到 EOF
        D->>SD: fread(buf, 1, 1024)
        D->>P: esp_partition_write(offset, buf, len)
        D->>V: draw_progress(written * 100 / res_size)
    end
    D->>SD: rename("ui_resources.bin" → "ui_resources.ok")
    D->>V: draw_result(true)
    D->>P: esp_restart()
```

### OTA 数据恢复（`restore_otadata_from_backup`）

```mermaid
flowchart TD
    A[app_main 开始] --> B["esp_flash_read(NULL, &magic,\n0xB040, 4)"]
    B --> C{magic ==\n0xAA55AA55？}
    C -->|否 / 读取错误| Z[return false - 跳过恢复]
    C -->|是| D["读取 entry1 @ 0xB000\n读取 entry2 @ 0xB020\n（每项 32 字节）"]
    D --> E{两个条目\n是否全为 0xFF？}
    E -->|是 - OTA 为出厂默认值| F[跳过分区写入]
    E -->|否| G["esp_flash_erase_region\n(0x10000, 0x1000)\n(0x11000, 0x1000)"]
    G --> H["esp_flash_write entry1 → 0x10000\nesp_flash_write entry2 → 0x11000"]
    H --> I
    F --> I["esp_flash_erase_region\n(0xB000, 0x1000)\nClear backup"]
    I --> J[return true]
```

---

## 开发板变体

所有受支持的开发板共用相同的更新逻辑，差异仅在于显示驱动的 include 以及 SD 卡片选所需的一次 IO 扩展器初始化调用：

| 开发板 | LCD 驱动 | SD 片选 | 说明 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | GPIO | 核心功能齐全；隐藏 `app1` 槽位项（单槽位） |
| `esp32_3248s035c` | ST7796 | GPIO | 完整模块 |
| `esp32_3248s035r` | ST7796 | GPIO | 完整模块 |
| `esp32s3_4827s043c` | ILI9485 | GPIO | 完整模块 |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | CH422G EXIO3 | 在任何 SD 访问之前必须先初始化 CH422G I²C IO 扩展器 |
| `esp32s3_8048s043c` | ST7262 (RGB) | GPIO | 完整模块 |
| `esp32s3_8048s050c` | ST7262 (RGB) | GPIO | 完整模块 |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GPIO | 完整模块 |
| `esp32s3_hmi43v3` | RM68120 (i80) | GPIO | 完整模块 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | GPIO | 完整模块 |
| `pibot_pendant_v1_0` | ILI9341 | GPIO | 完整模块 + 自定义 bootloader 钩子 |

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | 子模块：OTA 数据备份与恢复 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | 子模块：SD 卡固件与资源刷写操作 |
| [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | 子模块：启动分区管理与动作分发 |
