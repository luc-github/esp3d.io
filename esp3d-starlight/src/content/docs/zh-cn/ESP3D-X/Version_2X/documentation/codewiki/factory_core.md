---
title: "`factory_core` 模块概述"
---

# `factory_core` 模块概述

## 用途

`factory_core` 是工厂恢复固件的应用逻辑层。它作为独立的 ESP-IDF 应用，从专用的 `factory` 闪存分区运行——与主固件完全分离，且不依赖 LVGL。其职责包括：

- 在恢复模式下上电后，立即在屏幕上显示交互式恢复菜单。
- 从 SD 卡将新固件（`esp3dfw.bin`）或 UI 资源（`ui_resources.bin`）刷写到 OTA 分区。
- 切换活动启动分区（`app0` / `app1`）并重启。
- 从主固件在移交给恢复模式之前写入的备份中，恢复 ESP32 的 OTA 数据扇区。

该模块刻意保持极简：不使用基于堆的 UI 框架，没有后台任务，只有一个 `app_main` FreeRTOS 任务，全程使用静态缓冲区。

---

## 架构

### 在代码库中的位置

```
Factory_Application_&_Bootloader
└── factory_app  (ESP32 boards)  /  factory_app_core  (ESP32-S3 boards)
    └── factory_core  ◄── this module
        ├── factory_app_entry
        ├── factory_menu_system
        ├── factory_update_actions
        │   ├── factory_update_actions_otadata
        │   ├── factory_update_actions_sd_flash
        │   └── factory_update_actions_dispatch
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

`factory_core` 使用但位于其外部的支持模块：

```
factory_graphics  ·  factory_buttons  ·  factory_touch
factory_encoder   ·  factory_buzzer   ·  factory_sdcard
factory_lcd_drivers  ·  factory_logging
```

### 模块交互

```mermaid
graph TD
    BSP["板级 BSP\n（LCD 驱动、GPIO）"]
    GFX["factory_graphics\n（gfx.c - 原始像素层）"]
    HW["factory_buttons\nfactory_encoder\nfactory_touch\nfactory_buzzer"]
    SD["factory_sdcard\nsdcard_mount/unmount"]

    ENTRY["factory_app_entry\napp_main()"]
    MENU["factory_menu_system\ndraw_menu, menu_move"]
    UPDATE["factory_update_actions\naction_sd_update\nrestore_otadata_from_backup"]
    VFB["factory_visual_feedback\ndraw_progress, draw_result"]
    SNAP["factory_snapshot\nsnapshot_check"]
    DISP["factory_input_dispatch\ndispatch_button\ntouch_hint_hit_test"]

    ENTRY --> MENU
    ENTRY --> DISP
    ENTRY --> UPDATE
    DISP --> MENU
    DISP --> UPDATE
    UPDATE --> VFB
    UPDATE --> SD
    MENU --> VFB
    MENU --> GFX
    VFB --> GFX
    SNAP --> GFX
    GFX --> BSP
    DISP --> HW
```

### 启动顺序

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant E as app_main
    participant F as esp_flash OTA API
    participant LCD as 开发板 LCD 驱动
    participant HW as 按键/编码器/触摸/蜂鸣器
    participant SD as SD 卡 / 菜单

    RTOS->>E: 调用 app_main()
    E->>E: factory_log_silence_sd_stack()
    E->>F: restore_otadata_from_backup()
    E->>LCD: <board>_init() + 背光开启
    E->>E: gfx_init()
    E->>HW: buttons_init(), encoder_init(), touch_init()
    E->>HW: buzzer_init()
    E->>F: esp_partition_find_first("app1") → has_app1 标志
    E->>SD: probe_sd_files()
    E->>SD: draw_menu()
    E->>E: 进入无限事件循环
```

### 主事件循环

```mermaid
flowchart TD
    L([循环]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check\nGPIO0 去抖]
    SNAP -- 否 --> ENC
    SC --> ENC[encoder_read]
    ENC -- delta --> MV[menu_move ±1]
    ENC -- 0 --> BTN
    MV --> BTN
    BTN[button_wait_press 100ms] -- BTN_1/2/3 --> DB[dispatch_button]
    BTN -- 无 --> TCH
    DB --> TCH
    TCH[touch_read] -- 新的按下 --> HIT[touch_hint_hit_test]
    HIT -- vbtn --> FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms 延时\ndraw_button_hints]
    FB --> DB2[dispatch_button vbtn]
    DB2 --> DONE
    TCH -- 未按下 --> DONE
    DONE --> L
```

### OTA 数据备份 / 恢复流程

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{魔数 @ 0xB040\n== 0xAA55AA55？}
    B -- 否 --> Z([return false - 跳过])
    B -- 是 --> D[从 0xB000 和 0xB020 读取条目]
    D --> E{两者是否全为 0xFF？}
    E -- 是 --> I
    E -- 否 --> G[擦除 0x10000 + 0x11000\n写回条目]
    G --> I[擦除备份扇区 0xB000]
    I --> J([return true])
```

---

## 子模块

| 子模块 | 路径 | 职责 |
|---|---|---|
| `factory_app_entry` | `boards/*/Factory/main/main.c::app_main` | 硬件初始化、OTA 恢复、菜单引导、无限事件循环 |
| `factory_menu_system` | `main.c::draw_menu, menu_move, menu_select, …` | 渲染可滚动的恢复菜单；处理导航；显示状态 |
| `factory_update_actions` | `main.c::action_sd_update, action_sd_update_res, boot_partition, …` | 从 SD 刷写固件/资源；切换启动分区；OTA 数据恢复 |
| `factory_visual_feedback` | `main.c::draw_flashing_screen, draw_progress, draw_result, …` | 进度条、刷写警告屏幕、成功/失败横幅、SD 指示 |
| `factory_snapshot` | `main.c::snapshot_check, snapshot_take, snap_find_next_number` | 开发工具：GPIO0 触发的全屏原始 RGB565 捕获到 SD（编译时可选启用） |
| `factory_input_dispatch` | `main.c::dispatch_button, touch_hint_hit_test` | 将编码器 / 物理按键 / 触摸屏归一化为 `button_id_t`；路由到菜单或更新操作 |

---

## 支持的开发板变体

该模块按开发板分别复制。所有开发板共享相同的逻辑；差异仅限于 LCD 驱动、屏幕尺寸和 IO 扩展器初始化。

| 开发板 | 显示屏 | 总线 | 特殊之处 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 | SPI | — |
| `esp32_3248s035c/r` | ST7796 | SPI | — |
| `esp32s3_4827s043c` | ILI9485 | SPI | — |
| `esp32s3_8048s043c/050c/070c` | ST7262 | RGB | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 | RGB | CH422G IO 扩展器用于 SD_CS |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | — |
| `esp32s3_hmi43v3` | RM68120 | I80 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 | I80 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | 物理按键 + 编码器 + 电位器 |

---

## 关键常量（所有开发板，必须与 `esp444.cpp` 匹配）

| 常量 | 值 | 描述 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 活动 OTA 数据分区地址 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 分区表之前的备份扇区 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 验证真实备份是否存在 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 固件二进制输入 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | UI 资源二进制输入 |

> 工厂 `sdkconfig` 中需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 `0xB000` 处的备份扇区位于第一个分区表条目之下。

---

## 参考文档

| 文档 | 主题 |
|---|---|
| `docs/Factory/factory_app_technical_doc.md` | 工厂应用设计、bootloader 集成 |
| `docs/features/feature_resource_matrix.md` | 分区布局与 OTA 槽位策略 |
| `docs/architecture/display_drivers.md` | SPI / I80 / RGB 驱动架构、方向/旋转 |
| `docs/guides/esp32_memory_constraints.md` | 影响静态缓冲区方案的堆内存约束 |
| `docs/hardware/pibot-cnc-pendant-hardware-documentation.md` | `pibot_pendant_v1_0` 的物理按键与编码器接线 |
