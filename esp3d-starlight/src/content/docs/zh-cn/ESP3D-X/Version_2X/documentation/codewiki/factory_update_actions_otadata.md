---
title: "factory_update_actions_otadata"
---

# factory_update_actions_otadata

## 概述

`factory_update_actions_otadata` 模块实现了工厂恢复应用程序所使用的 **OTA 数据分区备份恢复机制**。它唯一的入口 `restore_otadata_from_backup()` 会作为 `app_main()` 中的**第一个操作**运行——在显示初始化之前、在任何硬件驱动之前、在任何其他恢复逻辑之前——以确保即使用户在进入恢复环境后立即断电，ESP32 的启动分区选择也能被安全地恢复。

本模块是一个双端协议的接收端，其发送端位于主固件的 `esp444.cpp` 命令处理器中。两端必须使用**完全相同的闪存地址和相同的魔数值**；任何不一致都会静默跳过恢复过程，使设备滞留在工厂分区上。

> **相关文档**
> - 父模块：[factory_update_actions.md](factory_update_actions.md) —— 依赖有效 otadata 才能执行的 SD 刷写与分区启动操作
> - 同级模块：[factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) —— SD 固件/资源刷写操作
> - 同级模块：[factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) —— 菜单操作分发
> - 引导程序对应部分：[custom_bootloader.md](factory_app.md) —— pibot 手持控制器的引导程序钩子，它在更早的阶段执行等效的备份
> - 工厂应用入口：[factory_app_entry.md](factory_app_entry.md) —— 完整的 `app_main()` 生命周期与初始化顺序
> - 工厂菜单：[factory_menu_system.md](factory_menu_system.md) —— 在此恢复操作之后运行的恢复菜单
> - 项目工厂文档：`docs/Factory/`

---

## 架构位置

```mermaid
graph TD
    FW["主固件\nesp444.cpp - ESP444 FACTORY 命令"]
    BACKUP["备份 otadata → 0xB000\n擦除 otadata → 启动工厂应用"]
    FACTORY_BOOT["工厂应用启动\napp_main()"]
    RESTORE["restore_otadata_from_backup()\n← factory_update_actions_otadata"]
    MENU["恢复菜单\nfactory_menu_system"]
    SD["SD 闪存操作\nfactory_update_actions_sd_flash"]
    BOOT_ACT["启动分区操作\nfactory_update_actions_dispatch"]

    FW --> BACKUP
    BACKUP --> FACTORY_BOOT
    FACTORY_BOOT --> RESTORE
    RESTORE --> MENU
    MENU --> SD
    MENU --> BOOT_ACT
```

恢复操作在启动时**同步且无条件地**执行。如果未找到备份（magic 不匹配或全部为 0xFF 的条目），函数返回 `false`，恢复应用程序正常继续。如果找到备份，则在任何用户交互发生之前，原始的 OTA 启动目标会被恢复。

---

## 闪存布局

要理解本模块，就需要理解它所操作的闪存地址空间：

```mermaid
block-beta
    columns 1
    A["0x0000 - 第二阶段引导程序"]
    B["~0x8000 - 引导程序结束（典型值）"]
    C["0xB000 - ⭐ OTADATA_BACKUP_OFFSET  （备份扇区 - 4 KB）"]
    D["0xC000 - 分区表  （CONFIG_PARTITION_TABLE_OFFSET）"]
    E["0xD000 - NVS 分区  （第一个用户分区）"]
    F["  ..."]
    G["0x10000 - ⭐ OTADATA_OFFSET  （OTA 数据 - 2 × 4 KB 扇区）"]
    H["0x12000 - app0 / 主固件 OTA 槽位"]
```

| 常量 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 标准 ESP-IDF OTA 数据分区（两个 4 KB 扇区） |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 一个闪存扇区 = 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 一个 OTA 状态条目的大小（字节） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份扇区——位于 bootloader 结束处与分区表之间 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内 magic 字的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于确认存在有效备份的哨兵值 |

### 放置约束

位于 `0xB000` 的备份扇区满足全部四项硬性要求：

1. **位于 bootloader 结束之后**——在所有受支持的开发板上，第二阶段 bootloader 都位于 `0x0000–0x8000` 范围内。
2. **位于分区表之前**——所有工厂 sdkconfig 中 `CONFIG_PARTITION_TABLE_OFFSET = 0xC000`。
3. **不与任何分区重叠**——第一个分区（NVS）从 `0xD000` 开始。
4. **4 KB 对齐**——`0xB000 % 0x1000 == 0` ✓

> ⚠️ **移植到新开发板时：** 请针对目标闪存布局重新计算 `OTADATA_BACKUP_OFFSET`。用相同的值同时更新 `boards/<board>/Factory/main/main.c` 和主固件 `esp444.cpp`。两份副本必须完全一致。

---

## 必需的构建配置

备份扇区 `0xB000` 位于**第一个已注册分区之下**。ESP-IDF 的闪存驱动默认会中止对此类地址的写入（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。工厂 sdkconfig 必须显式允许这一行为：

```
CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y
```

这是有意为之：出厂应用是一个**特权恢复工具**，它直接在常规分区表约束之外管理 Flash。任何量产主固件应用都不应复制此模式。

---

## 核心功能

### `restore_otadata_from_backup()`

**签名**（所有开发板均相同）：
```c
static bool restore_otadata_from_backup(void);
```

**返回值：** 如果找到并恢复了有效的备份，则返回 `true`；如果不存在备份或条目为空，则返回 `false`。

**调用位置：** `app_main()` —— 第一条语句，在显示屏、硬件驱动或任何其他初始化之前。

### 逐步数据流

```mermaid
flowchart TD
    START([app_main 启动]) --> READ_MAGIC

    READ_MAGIC["esp_flash_read: 魔数\n@ OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET\n= 0xB040"]
    READ_MAGIC --> MAGIC_CHECK{magic == 0xAA55AA55\n且读取成功？}

    MAGIC_CHECK -- "否" --> NO_BACKUP["日志：未找到备份\nreturn false"]
    MAGIC_CHECK -- "是" --> READ_ENTRIES

    READ_ENTRIES["esp_flash_read: entry1（32 字节 @ 0xB000）\nesp_flash_read: entry2（32 字节 @ 0xB020）"]
    READ_ENTRIES --> EMPTY_CHECK{两个条目\n是否全为 0xFF？}

    EMPTY_CHECK -- "是（空备份）" --> SKIP_WRITE["日志：空备份\n跳过写入\n跳转到 clear_backup"]
    EMPTY_CHECK -- "否（有效数据）" --> ERASE_OTADATA

    ERASE_OTADATA["esp_flash_erase_region: 扇区 0 @ 0x10000\nesp_flash_erase_region: 扇区 1 @ 0x11000"]
    ERASE_OTADATA --> WRITE_ENTRIES

    WRITE_ENTRIES["if !entry1_empty: esp_flash_write entry1 → 0x10000\nif !entry2_empty: esp_flash_write entry2 → 0x11000"]
    WRITE_ENTRIES --> CLEAR_BACKUP

    SKIP_WRITE --> CLEAR_BACKUP
    CLEAR_BACKUP["esp_flash_erase_region: 备份扇区 @ 0xB000\n（幂等保护 - 防止重复恢复）"]
    CLEAR_BACKUP --> DONE(["return true"])

    NO_BACKUP --> CONTINUE(["app_main 继续\n正常恢复流程"])
    DONE --> CONTINUE
```

### 实现说明

| 属性 | 详情 |
|---|---|
| **幂等性保护** | 备份扇区在每次恢复尝试后**总会被擦除**，无论是否写入了数据。这样可以防止在未先写入新备份的情况下再次进入出厂应用时执行第二次恢复。 |
| **部分恢复** | 每个 OTA 条目仅在包含非 0xFF 数据时才会被单独写入。只有一个 OTA 插槽的开发板（只有 `app0`，没有 `app1`）的 `entry2` 为空——它会被跳过而不报错。 |
| **无堆分配** | 所有缓冲区（`entry1[32]`、`entry2[32]`）都在栈上分配，符合项目针对 ESP32 嵌入式目标的内存约束规则。 |
| **原始 Flash API** | `esp_flash_read` / `esp_flash_write` / `esp_flash_erase_region` 使用 `NULL` 作为芯片句柄（默认芯片），并在绝对地址上操作。这是有意绕过分区 API，因为 `0xB000` 位于所有已注册分区之外。 |
| **写入时不传播错误** | 魔数检查之后的擦除和写入返回值不会被检查。此时显示屏尚未初始化，因此无法显示错误。在健康的 Flash 上，这里的写入失败极不可能发生，并且会被隐式检测到（设备将无法从预期分区启动）。 |

---

## 备份协议——双固件序列

```mermaid
sequenceDiagram
    participant User
    participant MainFW as 主固件（esp444.cpp）
    participant Flash
    participant FactoryApp as 工厂应用（restore_otadata_from_backup）

    User->>MainFW: [ESP444]已收到 FACTORY 命令
    MainFW->>Flash: 读取 otadata 条目1 @ 0x10000（32 字节）
    MainFW->>Flash: 读取 otadata 条目2 @ 0x11000（32 字节）
    MainFW->>Flash: 写入条目1 → 0xB000
    MainFW->>Flash: 写入条目2 → 0xB020
    MainFW->>Flash: 写入 BACKUP_MAGIC（0xAA55AA55）→ 0xB040
    MainFW->>Flash: 擦除 otadata 扇区（0x10000、0x11000）
    MainFW->>Flash: esp_ota_set_boot_partition(factory)
    MainFW->>MainFW: esp_restart()
    Note over Flash: 设备重启进入工厂分区

    FactoryApp->>Flash: 读取魔数 @ 0xB040
    Flash-->>FactoryApp: 0xAA55AA55 ✓
    FactoryApp->>Flash: 读取 entry1 @ 0xB000，entry2 @ 0xB020
    FactoryApp->>Flash: 擦除原始 otadata（0x10000，0x11000）
    FactoryApp->>Flash: 写入 entry1 → 0x10000
    FactoryApp->>Flash: 写入 entry2 → 0x11000
    FactoryApp->>Flash: 擦除备份扇区 @ 0xB000
    Note over FactoryApp: otadata 已恢复至出厂前状态
    FactoryApp->>FactoryApp: 继续 → 显示初始化 → 恢复菜单
```

**设计理由：** 尽早恢复 otadata 意味着，如果用户出厂设置会话期间的任意时刻切断电源（在任何 SD 刷写操作或显式启动分区选择之前），设备将重启回先前处于活动状态的 OTA 分区。若不进行此恢复，设备在任何断电之后都会无限循环进入出厂应用。

---

## 与自定义引导程序的关系

在 **pibot_pendant_v1_0** 开发板上还存在一个额外的层次。自定义引导程序会在上电时按住物理 BOOT 按钮的情况下执行等效的备份，甚至在任何应用程序有机会运行之前：

```mermaid
graph LR
    BL["自定义引导程序\nhooks.c - backup_and_erase_otadata\n上电时按住 BOOT 按钮则运行"]
    FA["出厂应用\nrestore_otadata_from_backup\n在 app_main 启动时无条件运行"]

    BL -- "将备份写入 0xB000\n（相同常量，相同协议）" --> FA
    FA -- "从备份恢复\n清除备份扇区" --> DONE["otadata 已恢复"]
```

- 自定义 bootloader 路径用于处理**主固件无法启动**的情况（例如 OTA 刷写失败之后）：备份在 bootloader 阶段写入，此时任何 app 都还没有运行。
- 出厂 app 恢复流程仍会被调用，并能找到 bootloader 写入的备份 —— 无论哪种方式，协议都是相同的。
- 在所有其他开发板上（没有物理按键 / 没有自定义 bootloader），唯一的入口路径是 `[ESP444]FACTORY` 软件命令，并由主固件写入备份。

关于 bootloader 钩子的完整细节，请参阅 [custom_bootloader.md](factory_app.md)。

---

## 与 `app_main()` 的集成

`app_main()` 中的调用顺序是按设计固定的。`restore_otadata_from_backup()` 必须保持为**第一个调用**：

```c
void app_main(void)
{
    factory_log_silence_sd_stack();           /* silence noisy SD stack logs */

    /* ① Restore otadata — MUST be first, before any hardware init */
    restore_otadata_from_backup();

    /* ② Display driver + GFX layer */
    st7796_init();          /* board-specific: ili9341_init / ili9485_init / st7262_init / ... */
    st7796_backlight(true);
    gfx_init();

    /* ③ Input devices */
    buttons_init();
    encoder_init();
    touch_init();
    buzzer_init();

    /* ④ Probe SD and build recovery menu */
    probe_sd_files();
    draw_menu();

    /* ⑤ Main input loop */
    while (1) { /* ... encoder / button / touch polling ... */ }
}
```

如果将恢复操作推迟到显示屏或 SD 卡初始化之后，那么在这些阶段发生断电会使 otadata 处于已擦除状态（此后每次上电都会启动到出厂 app）。

---

## 开发板覆盖范围

同一个 `restore_otadata_from_backup()` 实现（在各开发板上源码完全相同）会被编译进每个受支持开发板的出厂分区。目前 flash 布局常量在所有开发板之间是共用的：

| 开发板 | 芯片 | 出厂显示屏 | 自定义引导程序 |
|---|---|---|---|
| `esp32_2432s028r` | ESP32 | ILI9341 (SPI) | 否 |
| `esp32_3248s035c` | ESP32 | ST7796 (SPI) | 否 |
| `esp32_3248s035r` | ESP32 | ST7796 (SPI) | 否 |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 (RGB) | 否 |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 (RGB) | 否 |
| `esp32s3_8048s070c` | ESP32-S3 | RGB 面板 | 否 |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 (SPI) | 否 |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 (i80) | 否 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 (i80) | 否 |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 (SPI) | **是** |

---

## 错误处理摘要

| 条件 | 行为 |
|---|---|
| `esp_flash_read` 读取魔数失败 | 记录警告日志，返回 `false`，正常继续运行应用 |
| 魔数不匹配（无备份） | 记录调试日志，返回 `false`，正常继续运行应用 |
| 两个条目全为 0xFF（空备份） | 记录警告日志，跳过写入阶段，仍然擦除备份扇区，`goto clear_backup` |
| 一个条目全为 0xFF，另一个有效 | 仅写入非空条目；跳过另一个 |
| `esp_flash_erase_region` / `esp_flash_write` 失败 | 未检查返回值（此时显示屏尚不可用，无法显示错误） |

---

## 移植检查清单

添加新开发板或更改闪存布局时：

- [ ] 重新计算 `OTADATA_BACKUP_OFFSET` —— 验证全部四项放置约束（位于引导程序之后、分区表之前、不与任何分区重叠、4 KB 对齐）。
- [ ] 用新的偏移量更新 `boards/<board>/Factory/main/main.c`。
- [ ] 在主固件中用**相同**的偏移量更新 `main/core/commands/esp444.cpp`。
- [ ] 确认该开发板的出厂 `sdkconfig` 中设置了 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
- [ ] 如果该开发板使用自定义引导程序，用相同的偏移量更新 `boards/<board>/Factory/custom_bootloader/hooks.c`。
- [ ] 测试完整的往返流程：主固件 → `[ESP444]FACTORY` → 会话中途断电重启 → 设备重启到原先激活的 OTA 分区（而非出厂分区）。
