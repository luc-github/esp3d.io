---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_main

**ESP32S3-ZX3D50CE02S-USRC-4832** 开发板（480×320，ST7796 通过 Intel 8080 接口）工厂恢复应用的入口与编排逻辑。本模块实现了完整的恢复菜单：硬件初始化、OTA 备份恢复、触摸导航菜单、SD 卡固件刷写、UI 资源刷写，以及可选的屏幕快照捕获。

---

## 目录

1. [模块职责与范围](#1-模块职责与范围)
2. [开发板背景](#2-开发板背景)
3. [架构概述](#3-架构概述)
4. [模块分解](#4-模块分解)
5. [硬件初始化时序](#5-硬件初始化顺序)
6. [OTA 备份恢复机制](#6-ota-备份恢复机制)
7. [菜单系统](#7-菜单系统)
8. [刷写操作](#8-刷写操作)
9. [显示布局](#9-显示布局)
10. [虚拟按键与触摸系统](#10-虚拟按钮与触摸系统)
11. [快照系统](#11-快照系统)
12. [日志系统](#12-日志系统)
13. [关键常量与配置](#13-关键常量与配置)
14. [数据流](#14-数据流)
15. [相关模块](#15-相关模块)

---

## 1. 模块职责与范围

本模块是 ZX3D50CE02S-USRC-4832 开发板工厂恢复应用的**顶层编排器**。它运行在 ESP32-S3 的 `factory` OTA 分区中，只能通过主手持控制器固件发出的软件命令 `[ESP444]FACTORY` 进入，**而不是**通过在启动时按住某个物理按键进入（该开发板没有物理按键）。

**本模块负责的部分：**

| 职责 | 函数 |
|---|---|
| 应用入口 | `app_main()` |
| 硬件初始化编排 | 按顺序初始化 显示屏 → 背光 → gfx → 按键 → 编码器 → 触摸 → 蜂鸣器 |
| OTA 备份恢复 | `restore_otadata_from_backup()` |
| 菜单渲染与导航 | `draw_menu()`、`menu_move()`、`menu_select()` |
| 分区启动切换 | `boot_partition()`、`action_boot_partition()` |
| 从 SD 卡刷写固件 OTA | `action_sd_update()` |
| 从 SD 卡刷写 UI 资源 | `action_sd_update_res()` |
| 输入分发（触摸 + 物理） | `dispatch_button()`、`touch_hint_hit_test()` |
| 进度与结果渲染 | `draw_progress()`、`draw_result()` |
| 屏幕快照（可选） | `snapshot_take()`、`snapshot_check()` |

**本模块不负责的部分**（委托给同级模块）：

- 底层显示屏驱动与像素级绘图原语 → 参见 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)
- 按键、编码器、触摸、蜂鸣器驱动 → 参见 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)
- SD 卡挂载/卸载 → 参见 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)
- 刷写与工厂部署工具 → 参见 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)

---

## 2. 开发板背景

| 属性 | 值 |
|---|---|
| SoC | ESP32-S3 |
| 开发板 ID | ESP32S3-ZX3D50CE02S-USRC-4832 |
| 显示屏 | 480×320，ST7796 控制器，通过 Intel 8080（I80）并行总线 |
| 显示屏驱动 | `st7796_i80`（参见 [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)） |
| 触摸控制器 | 电容式（与显示屏共用 RESET GPIO） |
| 物理按键 | **无** — 全部为 `GPIO_NUM_NC` |
| 物理编码器 | **无** — `GPIO_NUM_NC` |
| 蜂鸣器 | **无** — `GPIO_NUM_NC` |
| IO 扩展器 | **无**（与使用 TCA9554 的 esp32s3\_hmi43v3 不同） |
| 背光 | 普通高电平有效 GPIO（`TFT_LED`） |
| 自定义引导程序 | **无** — 不存在物理触发机制 |
| 工厂模式入口路径 | 仅软件方式：主固件 `[ESP444]FACTORY` 命令 |

缺少物理输入是与 `pibot_pendant_v1_0` 或 `esp32s3_hmi43v3` 等开发板相比最主要的设计差异。所有用户交互都通过触摸屏底部渲染的**虚拟按键提示**完成。

---

## 3. 架构概述

```mermaid
graph TB
    subgraph "主固件 (手持盒应用)"
        ESP444["[ESP444]FACTORY 命令"]
    end

    subgraph "工厂恢复分区"
        AppMain["app_main()\nmain.c"]
    end

    subgraph "硬件点亮"
        DisplayInit["st7796_i80_init()\n（同时复位触摸）"]
        BacklightGPIO["gpio_config / gpio_set_level\n（TFT_LED，高电平有效）"]
        GFXInit["gfx_init()"]
        InputInit["buttons_init() / encoder_init()\ntouch_init() / buzzer_init()"]
    end

    subgraph "恢复逻辑 (main.c)"
        OtaRestore["restore_otadata_from_backup()"]
        MenuBuild["构建 menu_items[]"]
        ProbeSD["probe_sd_files()"]
        DrawMenu["draw_menu()"]
        MainLoop["主事件循环"]
    end

    subgraph "用户输入源"
        TouchInput["touch_read()"]
        ButtonInput["button_wait_press()"]
        EncoderInput["encoder_read()"]
    end

    subgraph "操作"
        BootAction["action_boot_partition()\nboot_partition()"]
        FWFlash["action_sd_update()\nOTA API 刷写"]
        ResFlash["action_sd_update_res()\n分区直接写入"]
    end

    subgraph 同级模块
        DisplayMod["factory_app_display\ngfx + st7796_i80"]
        InputMod["factory_app_input\n按键/编码器/触摸/蜂鸣器"]
        StorageMod["factory_app_storage\nsdcard_mount/unmount"]
    end

    ESP444 -->|将启动分区设为 factory\n备份 otadata| AppMain
    AppMain --> DisplayInit
    DisplayInit --> BacklightGPIO
    BacklightGPIO --> GFXInit
    GFXInit --> InputInit
    InputInit --> OtaRestore
    OtaRestore --> MenuBuild
    MenuBuild --> ProbeSD
    ProbeSD --> DrawMenu
    DrawMenu --> MainLoop

    MainLoop --> TouchInput
    MainLoop --> ButtonInput
    MainLoop --> EncoderInput

    TouchInput -->|"touch_hint_hit_test()"| MainLoop
    ButtonInput --> MainLoop
    EncoderInput --> MainLoop

    MainLoop -->|"dispatch_button()"| BootAction
    MainLoop -->|"dispatch_button()"| FWFlash
    MainLoop -->|"dispatch_button()"| ResFlash

    AppMain -.->|"gfx_*() 调用"| DisplayMod
    AppMain -.->|buttons_*, touch_*, encoder_*| InputMod
    AppMain -.->|sdcard_mount/unmount| StorageMod
```

---

## 4. 模块分解

`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main` 模块恰好由两个源文件组成：

```mermaid
graph LR
    subgraph "esp32s3_zx3d50ce02s_usrc_4832_factory_app_main"
        MainC["main.c\n所有恢复逻辑\nUI 绘制、OTA、SD 闪存"]
        FactoryLog["factory_log.h\n条件调试日志\nSD 堆栈静默"]
    end

    MainC -->|"#include"| FactoryLog
```

### `main.c` — 功能分组

```mermaid
graph TB
    subgraph main.c 功能分组
        G1["OTA 备份/恢复\nrestore_otadata_from_backup()"]
        G2["分区辅助函数\nboot_partition()\nget_active_ota_label()"]
        G3["SD 探测\nprobe_sd_files()"]
        G4["菜单系统\nmenu_item_t, menu_move()\nmenu_select(), draw_menu_item()"]
        G5["UI 绘制\ndraw_header(), draw_menu()\ndraw_footer_zone(), draw_progress()\ndraw_flashing_screen(), draw_result()\ndraw_sd_indicators()"]
        G6["按键提示图标\ndraw_circle(), draw_up_arrow()\ndraw_down_arrow(), draw_check_mark()\ndraw_button_hint_at(), draw_button_hints()\ndraw_button_hint_pressed()"]
        G7["触摸导航\ntouch_hint_hit_test()"]
        G8["操作动作\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        G9["输入分发\ndispatch_button()\nexecute_selected_action()"]
        G10["快照（可选）\nsnap_find_next_number()\nsnapshot_take()\nsnapshot_check()"]
        G11["入口点\napp_main()"]
        G12["状态栏\nshow_status(), clear_status()"]
    end
```

### `factory_log.h` — 编译期日志门控

| 符号 | 行为 |
|---|---|
| `FACTORY_LOGD(tag, fmt, ...)` | 若 `FACTORY_LOG_LEVEL != 0` 则展开为 `ESP_LOGI`，否则展开为 `do {} while (0)` |
| `FACTORY_LOG_LEVEL` | 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 设置；默认为 `0`（静默） |
| `factory_log_silence_sd_stack()` | 对 8 个 SD/FAT 驱动标签调用 `esp_log_level_set()`，以抑制运行时的日志噪音 |

无论 `FACTORY_LOG_LEVEL` 取何值，`ESP_LOGW` 和 `ESP_LOGE` 始终保持启用。

---

## 5. 硬件初始化顺序

`app_main()` 中的初始化顺序受共享硬件线路的**严格约束**：

```mermaid
sequenceDiagram
    participant App as app_main()
    participant Display as st7796_i80_init()
    participant BL as 背光 GPIO
    participant GFX as gfx_init()
    participant Btn as buttons_init()
    participant Enc as encoder_init()
    participant Touch as touch_init()
    participant Buzz as buzzer_init()

    App->>Display: st7796_i80_init()
    Note over Display,Touch: 重要：显示屏 RESET GPIO 在物理上<br/>与触摸控制器的 RESET 共用。<br/>st7796_i80_init() 发出的面板复位<br/>脉冲也会使触摸控制器退出复位状态。
    Display-->>App: ESP_OK 或 abort()

    App->>BL: gpio_config(TFT_LED, OUTPUT)
    App->>BL: gpio_set_level(TFT_LED, 1)
    Note over BL: 高电平有效，无 IO 扩展器，<br/>本板无 PWM

    App->>GFX: gfx_init()
    Note over GFX: 帧缓冲区和字体设置

    App->>Btn: buttons_init()
    Note over Btn: 空操作 - BUTTON_n_PIN 全部未连接

    App->>Enc: encoder_init()
    Note over Enc: 空操作 - ENCODER_n_PIN 全部未连接

    App->>Touch: touch_init()
    Note over Touch: 必须在 st7796_i80_init() 之后运行。<br/>touch.c 的 rst_pin 未连接。

    App->>Buzz: buzzer_init()
    Note over Buzz: 空操作 - BUZZER_PIN 未连接
```

> **关键约束：** 在此开发板上，必须在 `st7796_i80_init()` 之后调用 `touch_init()`。显示屏与触摸控制器共用同一个 `TFT_RST_PIN` GPIO。如果 `touch_init()` 在显示屏初始化之前尝试独立翻转复位信号，可能会破坏屏幕面板的状态。这与带 IO 扩展器的开发板（例如使用 TCA9554 的 `esp32s3_hmi43v3`）不同，后者的这些线路可以独立控制。

---

## 6. OTA 备份恢复机制

### 目的

主手持控制器固件在将启动分区切换到 `factory` **之前**，会先把 ESP32 的 OTA 元数据（`otadata` 分区）备份到一个预留的闪存扇区。这样可以确保设备在恢复过程中断电后，下一次启动仍然指向正确的主固件分区（`app0`），而不是无限次地回退到 factory。

### 闪存布局

```
Flash address space
┌────────────────────┬──────────┐
│ 0x0000  Bootloader │          │
├────────────────────┤          │
│ 0x8000  ... (gap)  │          │
├────────────────────┤          │
│ 0xB000  BACKUP     │ ← OTADATA_BACKUP_OFFSET (4 KB sector)
│         sector     │   Written by main firmware (esp444.cpp)
│  +0x00  entry1[32] │   Magic at +0x40 = 0xAA55AA55
│  +0x20  entry2[32] │
│  +0x40  MAGIC[4]   │
├────────────────────┤          │
│ 0xC000  Partition  │          │
│         table      │          │
├────────────────────┤          │
│ 0xD000  NVS part.  │          │
├────────────────────┤          │
│ 0x10000 otadata    │ ← OTADATA_OFFSET (2×4 KB)
│  entry1[32]        │   Restored to here from backup
│  entry2[32]        │
├────────────────────┤          │
│ ...     app0       │          │
│ ...     app1       │          │
│ ...     factory    │ ← We are here
│ ...     ui_res     │          │
└────────────────────┘
```

### 恢复流程

```mermaid
flowchart TD
    Start["restore_otadata_from_backup()"]
    ReadMagic["esp_flash_read(NULL, &magic,\nOTADATA_BACKUP_OFFSET + 0x40, 4)"]
    CheckMagic{magic == 0xAA55AA55？}
    LogNoBackup["FACTORY_LOGD: 未找到备份\nreturn false"]
    ReadEntries["读取 entry1[32] 和 entry2[32]\n来自 OTADATA_BACKUP_OFFSET"]
    CheckEmpty{两个条目\n是否全为 0xFF？}
    LogEmpty["ESP_LOGW: 备份为空\ngoto clear_backup"]
    EraseOtadata["esp_flash_erase_region(NULL,\n0x10000, 0x1000)\nesp_flash_erase_region(NULL,\n0x11000, 0x1000)"]
    WriteEntry1{entry1 不为空？}
    WriteE1["esp_flash_write(NULL, entry1, 0x10000, 32)"]
    WriteEntry2{entry2 不为空？}
    WriteE2["esp_flash_write(NULL, entry2, 0x11000, 32)"]
    ClearBackup["esp_flash_erase_region(NULL,\n0xB000, 0x1000)\n（防止下次启动时重复恢复）"]
    ReturnTrue["return true"]

    Start --> ReadMagic
    ReadMagic --> CheckMagic
    CheckMagic -->|否| LogNoBackup
    CheckMagic -->|是| ReadEntries
    ReadEntries --> CheckEmpty
    CheckEmpty -->|是| LogEmpty
    LogEmpty --> ClearBackup
    CheckEmpty -->|否| EraseOtadata
    EraseOtadata --> WriteEntry1
    WriteEntry1 -->|是| WriteE1
    WriteE1 --> WriteEntry2
    WriteEntry1 -->|否| WriteEntry2
    WriteEntry2 -->|是| WriteE2
    WriteE2 --> ClearBackup
    WriteEntry2 -->|否| ClearBackup
    ClearBackup --> ReturnTrue
```

### 重要约束

| 约束 | 详情 |
|---|---|
| `OTADATA_BACKUP_OFFSET` 对齐 | 必须按 4 KB 对齐 |
| `OTADATA_BACKUP_OFFSET` 范围 | 位于 bootloader 结束之后、`0xC000` 处的分区表之前 |
| 分区不得重叠 | 第一个分区（NVS）从 `0xD000` 开始 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | 在 factory 的 `sdkconfig` 中必须启用——低于第一个分区的地址会被直接写入。factory 应用是一个具有特权的恢复工具；这是有意为之的。 |
| 必须与主固件一致 | `OTADATA_BACKUP_OFFSET` 和 `BACKUP_MAGIC` 的值在 `main.c` 与主固件的 `esp444.cpp` 中**必须完全相同**。 |

---

## 7. 菜单系统

### 菜单项

菜单项在启动时根据检测到的分区和静态的 `menu_item_t` 结构体动态构建：

```c
typedef struct {
    const char *label;      // Display label
    menu_action_t action;   // Action enum
    uint16_t color;         // Text color when not selected
} menu_item_t;
```

| 条件 | 新增项 |
|---|---|
| 始终 | `"Boot app0"` (MENU_ACTION_BOOT_APP0) |
| `has_app1 == true` | `"Boot app1"` (MENU_ACTION_BOOT_APP1) |
| 始终 | `"SD -> app0"` (MENU_ACTION_SD_UPDATE_APP0) |
| `has_app1 == true` | `"SD -> app1"` (MENU_ACTION_SD_UPDATE_APP1) |
| 始终 | `"SD -> resources"` (MENU_ACTION_SD_UPDATE_RES) |

`has_app1` 在启动时通过 `esp_partition_find_first(APP, ANY, "app1")` 检测。在该开发板变体上，默认只附带 `app0`。

### 菜单状态

```
Static state:
  menu_items[]      — array of up to MENU_MAX_ITEMS (8) items
  menu_count        — actual item count (3 without app1, 5 with app1)
  menu_selected     — index of currently highlighted item
  last_status_msg   — footer status text (or "" for default message)
  last_status_color — footer text color
  sd_has_fw         — true if /sdcard/esp3dfw.bin exists
  sd_has_res        — true if /sdcard/ui_resources.bin exists
  has_app1          — true if app1 partition found
```

### 导航逻辑

```mermaid
flowchart LR
    subgraph "导航（menu_move）"
        MoveUp["menu_move(-1)\ndirection = -1"]
        MoveDown["menu_move(+1)\ndirection = +1"]
        CalcTarget["target = selected + direction"]
        WrapTop{target < 0?}
        WrapBot{target >= count?}
        SetBottom["target = count - 1"]
        SetTop["target = 0"]
        MenuSelect["menu_select(target)"]
    end

    MoveUp --> CalcTarget
    MoveDown --> CalcTarget
    CalcTarget --> WrapTop
    WrapTop -->|是| SetBottom
    WrapTop -->|否| WrapBot
    WrapBot -->|是| SetTop
    WrapBot -->|否| MenuSelect
    SetBottom --> MenuSelect
    SetTop --> MenuSelect
```

如果有状态消息正在显示，`menu_select()` 还会额外调用 `clear_status()`，然后只重绘受影响的两个菜单项（旧选中项和新选中项），而不是整个屏幕。

---

## 8. 刷写操作

### 8.1 固件刷写（`action_sd_update`）

使用 ESP-IDF 的 OTA API，将 `esp3dfw.bin` 从 SD 卡刷写到目标 OTA 分区。

```mermaid
sequenceDiagram
    participant Main as action_sd_update()
    participant Part as esp_partition_find_first()
    participant SD as sdcard_mount()
    participant File as fopen(FW_FILENAME)
    participant OTA as esp_ota_begin/write/end
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: 按标签查找目标分区
    Part-->>Main: update_part 或 NULL → show_status 报错

    Main->>SD: sdcard_mount()
    SD-->>Main: ESP_OK 或 → show_status 报错

    Main->>File: fopen("/sdcard/esp3dfw.bin", "rb")
    File-->>Main: fw_file 或 NULL → show_status 报错

    Main->>Main: 校验 fw_size (>0，≤分区大小)

    Main->>Display: draw_flashing_screen()

    Main->>OTA: esp_ota_begin(update_part, fw_size, &handle)

    loop 按 1 KB 分块写入，直至写完 fw_size
        Main->>File: fread(buf, 1, 1024, fw_file)
        File-->>Main: read_len 字节
        Main->>OTA: esp_ota_write(handle, buf, read_len)
        Main->>Display: 有变化时执行 draw_progress(percent)
    end

    Main->>OTA: esp_ota_end(handle)
    Main->>OTA: esp_ota_set_boot_partition(update_part)
    Main->>Main: 重命名 esp3dfw.bin → esp3dfw.ok (或 .bad)
    Main->>SD: sdcard_unmount()
    Main->>Main: draw_result(ok, ...) 然后 esp_restart() 或 draw_menu()
```

**错误处理：** 如果任何步骤失败，将调用 `esp_ota_abort()`，文件被重命名为 `.bad`，并重新绘制恢复菜单。在 SD 卡挂载前后都会记录堆大小，以便在资源受限的构建版本中帮助诊断分配失败问题。

### 8.2 资源刷写（`action_sd_update_res`）

使用直接分区写入方式（而非 OTA API，因为它是数据分区）将 `ui_resources.bin` 从 SD 卡刷写到 `ui_resources` 分区。

```mermaid
sequenceDiagram
    participant Main as action_sd_update_res()
    participant Part as esp_partition_find_first(DATA, ANY, "ui_resources")
    participant SD as sdcard_mount()
    participant File as fopen(RES_FILENAME)
    participant Flash as esp_partition_erase_range + 写入
    participant Display as draw_flashing_screen() + draw_progress()

    Main->>Part: 查找 "ui_resources" 数据分区
    Main->>SD: sdcard_mount()
    Main->>File: fopen("/sdcard/ui_resources.bin", "rb")

    Note over File: 读取前 16 个字节以检查构建头：<br/>'ESP3' 魔数 + 12 个字符的变体字符串。<br/>记录变体，用于检测不匹配。

    Main->>Main: 校验 res_size（>0，≤分区大小）
    Main->>Display: draw_flashing_screen()
    Main->>Flash: esp_partition_erase_range(res_part, 0, res_part->size)

    loop 按 1 KB 分块写入，直到 res_size 全部写完
        Main->>File: fread(buf, 1, 1024, res_file)
        Main->>Flash: esp_partition_write(res_part, offset, buf, read_len)
        Main->>Display: 数值变化时调用 draw_progress(percent)
    end

    Main->>Main: 将 ui_resources.bin 重命名为 .ok 或 .bad
    Main->>SD: sdcard_unmount()
    Main->>Main: 成功时执行 esp_restart()，失败时执行 draw_menu()
```

**构建头检查：** `ui_resources.bin` 的前 16 字节包含 `"ESP3"` 加一个 12 字符的变体字符串（由 `generate_resources.py` 生成）。记录该信息可用于尽早检测开发板/传输方式不匹配的问题——不匹配不会阻止刷写，只会记录一条警告。

### 文件命名约定

| 阶段 | 固件文件名 | 资源文件名 |
|---|---|---|
| 刷写前 | `esp3dfw.bin` | `ui_resources.bin` |
| 成功后 | `esp3dfw.ok` | `ui_resources.ok` |
| 失败后 | `esp3dfw.bad` | `ui_resources.bad` |

如果在重启之前重命名成功，这可以防止在后续进入时重新刷写已损坏的二进制文件。

---

## 9. 显示布局

恢复界面使用 **font8×16**（而非 font12×24），因为 480 px 画布比使用更宽字体的开发板（例如 800 px 的 `esp32s3_hmi43v3`）更窄。320 px 的高度比其他一些开发板（例如 272 px 的 `esp32s3_4827s043c`）提供了更多垂直空间，在使用相同布局常量的情况下留出了额外的余量。

```
┌──────────────────────────────────────────────────┐ y=0
│          Recovery v1.x.x   (COLOR_CYAN)          │ y=13
│──────────────────────────────────────── y=40 ────│
│        Active: app0 (default)  (YELLOW)           │ y=45
│ SD:  FW  RES  (right-aligned, GREEN/CYAN)         │ y=68
│──────────────────────────────────────── y=88 ────│
│ ┌────────────────────────────────────┐            │ y=94  MENU_START_Y
│ │  Boot app0   ← highlight box      │ item 0     │       MENU_ITEM_H=34
│ └────────────────────────────────────┘            │
│   Boot app1                                       │ item 1
│   SD -> app0                                      │ item 2
│   SD -> app1                                      │ item 3
│   SD -> resources                                 │ item 4
│                                                   │
│─────────────────────────────── STATUS_Y-7 ───────│
│    Power off to cancel  (or status message)       │ STATUS_Y
│─────────────────────────────── BTN_HINT_BASE_Y ──│
│     ↑              ↓              ✓               │ BTN_HINT_CY
│  (BTN_1/blue)  (BTN_2/blue)  (BTN_3/green)       │
└──────────────────────────────────────────────────┘ y=319
 x=0                                            x=479
```

### 布局常量

| 常量 | 值 | 说明 |
|---|---|---|
| `MENU_START_Y` | 94 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 34 | 每个菜单项的高度（含间距） |
| `MENU_PAD_X` | 20 | 菜单项的左右内边距 |
| `FONT_WIDTH` | 8 | 单个字符的像素宽度 |
| `FONT_HEIGHT` | 16 | 单个字符的像素高度 |
| `BTN_CIRCLE_R` | 22 | 虚拟按钮圆形的半径 |
| `BTN_HINT_H` | 53 | 按钮提示栏总高度（2×22+9） |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 状态/页脚行的 Y 坐标 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 提示栏顶部分隔线的 Y 坐标 |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | 所有提示圆的中心 Y 坐标 |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` = 140 | 中心 X：上按钮 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 240 | 中心 X：下按钮 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 340 | 中心 X：OK 按钮 |

### 配色方案

| 常量 | RGB 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `GFX_RGB565(0,80,160)` | 选择框填充 |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)` | 选中项文本 |
| `BTN_NAV_COLOR` | `GFX_RGB565(100,160,255)` | 上/下按钮图标 |
| `BTN_OK_COLOR` | `GFX_RGB565(100,220,100)` | OK/选择按钮图标 |
| `BTN_PRESSED_COLOR` | `GFX_RGB565(180,80,220)` | 触摸按压反馈闪烁 |

---

## 10. 虚拟按钮与触摸系统

由于该开发板没有物理按键，唯一的真实输入是电容触摸屏。恢复程序在屏幕底部渲染三个**虚拟按钮提示**，并把触摸坐标映射到它们。

### 虚拟按钮映射

| 虚拟按钮 | 图标 | 动作 | 圆心 X |
|---|---|---|---|
| `BTN_1` | ↑ 上箭头 | `menu_move(-1)` | 140（`SCREEN_WIDTH/2 - 100`） |
| `BTN_2` | ↓ 下箭头 | `menu_move(+1)` | 240（`SCREEN_WIDTH/2`） |
| `BTN_3` | ✓ 对勾 | `execute_selected_action()` | 340（`SCREEN_WIDTH/2 + 100`） |

### 触摸命中检测

命中检测使用**按钮中心之间的列中点**，而不是把屏幕三等分，因为这些图标集中在屏幕中部附近。若使用屏幕三等分，BTN_1 和 BTN_3 会被映射到错误的列。

```mermaid
flowchart TD
    Touch["touch_hint_hit_test(x, y)"]
    CheckY{y < BTN_HINT_BASE_Y?}
    ReturnNone["return BTN_NONE"]
    Boundary12["boundary_1_2 = (CX1 + CX2) / 2\n= (140 + 240) / 2 = 190"]
    Boundary23["boundary_2_3 = (CX2 + CX3) / 2\n= (240 + 340) / 2 = 290"]
    CheckX1{x < 190?}
    CheckX2{x < 290?}
    RetBtn1["return BTN_1（上）"]
    RetBtn2["return BTN_2（下）"]
    RetBtn3["return BTN_3（确定）"]

    Touch --> CheckY
    CheckY -->|是| ReturnNone
    CheckY -->|否| Boundary12
    Boundary12 --> Boundary23
    Boundary23 --> CheckX1
    CheckX1 -->|是| RetBtn1
    CheckX1 -->|否| CheckX2
    CheckX2 -->|是| RetBtn2
    CheckX2 -->|否| RetBtn3
```

### 触摸事件处理（主循环）

```mermaid
flowchart TD
    ReadTouch["touch = touch_read()"]
    WasPressed{touch.pressed &&\n!touch_was_pressed?}
    HitTest["vbtn = touch_hint_hit_test(touch.x, touch.y)"]
    ValidBtn{vbtn != BTN_NONE?}
    PressFeedback["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80ms)"]
    RedrawHints["draw_button_hints()"]
    Dispatch["dispatch_button(vbtn)"]
    UpdateState["touch_was_pressed = touch.pressed"]

    ReadTouch --> WasPressed
    WasPressed -->|是| HitTest
    WasPressed -->|否| UpdateState
    HitTest --> ValidBtn
    ValidBtn -->|是| PressFeedback
    ValidBtn -->|否| UpdateState
    PressFeedback --> RedrawHints
    RedrawHints --> Dispatch
    Dispatch --> UpdateState
```

`touch_was_pressed` 的边沿检测（`pressed && !was_pressed`）可防止手指按住时重复触发。紫色闪烁（`BTN_PRESSED_COLOR`）与 80 ms 延时在动作执行前提供等效于触觉的视觉反馈。

### 图标绘制图元

所有图标图元仅由 `gfx_hline()` 水平线段构成（无需支持斜线）：

| 函数 | 图标 | 几何形状 |
|---|---|---|
| `draw_circle(cx,cy,r,color)` | 圆形轮廓 | 中点算法，8 向对称 |
| `draw_up_arrow(cx,cy,color)` | ↑ 箭头 | 7 行头部 + 10 行箭杆；可容纳于 r=22 内 |
| `draw_down_arrow(cx,cy,color)` | ↓ 箭头 | 10 行箭杆 + 7 行头部；可容纳于 r=22 内 |
| `draw_check_mark(cx,cy,color)` | ✓ 对勾 | 4 像素粗，两条臂带交汇行 |

每个按钮圆形绘制两次（半径 `r` 和 `r-1`），以获得更粗的轮廓且不填充。

---

## 11. 快照系统

快照系统通过 `#ifdef ENABLE_SNAPSHOT` **条件编译**。启用后，按下 GPIO0（开发板封装上的 ESP32-S3 BOOT 按钮）会将当前屏幕状态捕获为 SD 卡上的 `.raw` 文件。这主要是一个开发与文档辅助功能。

```mermaid
flowchart TD
    Check["snapshot_check()\n每次主循环迭代时调用\n并在关键的闪存写入节点调用"]
    GPIO0{"gpio_get_level(GPIO_NUM_0) == 0?"}
    Debounce["vTaskDelay(50ms)"]
    Recheck{仍然按下？}
    Take["snapshot_take()"]
    WaitRelease["等待 GPIO0 释放\n+ 50ms 去抖"]
    Return["返回（不生成快照）"]

    Check --> GPIO0
    GPIO0 -->|否| Return
    GPIO0 -->|是| Debounce
    Debounce --> Recheck
    Recheck -->|否| Return
    Recheck -->|是| Take
    Take --> WaitRelease
    WaitRelease --> Return
```

### 快照捕获时序

```mermaid
sequenceDiagram
    participant Snap as snapshot_take()
    participant SD as sdcard_mount()
    participant GFX as gfx_snapshot_begin/end()
    participant Draw as 全屏重绘

    Snap->>SD: sdcard_mount()
    Snap->>Snap: 首次调用 snap_find_next_number()\n（扫描 /sdcard/snap000.raw .. snap999.raw）
    Snap->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: 所有后续的 gfx_* 调用<br/>将像素同时写入显示屏和文件
    Snap->>Draw: draw_menu() - 或 - draw_flashing_screen() + draw_progress()
    Snap->>GFX: gfx_snapshot_end()
    Snap->>Snap: s_snapshot_count++
```

### 快照状态变量

| 变量 | 用途 |
|---|---|
| `s_snap_in_flash` | OTA/资源刷写期间为 `true`；此时快照重绘刷写进度屏幕，而不是菜单 |
| `s_flash_last_percent` | 上一次的进度百分比；在刷写快照期间重绘时传给 `draw_progress()` |
| `s_snapshot_count` | 每次捕获后单调递增；首次快照时通过扫描已有文件完成初始化 |

`snapshot_check()` 还会在这些关键的刷写检查点被调用：`draw_flashing_screen()` 之后、每次进度百分比更新时，以及 `draw_result()` 之后。

---

## 12. 日志系统

### `factory_log.h` 设计

```mermaid
graph LR
    ENABLE_FLAG["ENABLE_FACTORY_DEBUG_LOG\n（Factory/CMakeLists.txt 选项）"]
    LOG_LEVEL["FACTORY_LOG_LEVEL\n（编译期宏定义：\n0=静默，1=启用）"]
    LOGD_MACRO["FACTORY_LOGD(tag, fmt, ...)\n→ level≠0 时调用 ESP_LOGI\n→ level=0 时展开为 do {} while(0)"]
    SILENCE_FN["factory_log_silence_sd_stack()\n→ 对 8 个 tag 调用 esp_log_level_set()\n→ 运行时设为 ESP_LOG_NONE"]

    ENABLE_FLAG -->|开启 → =1| LOG_LEVEL
    ENABLE_FLAG -->|关闭 → =0| LOG_LEVEL
    LOG_LEVEL --> LOGD_MACRO
```

### 运行时静默 SD 协议栈标签

`factory_log_silence_sd_stack()`（在 `app_main` 中首次调用）将这些标签设置为 `ESP_LOG_NONE`：

```
"sdmmc"         "vfs_fat_sdmmc"   "sdmmc_periph"   "sdmmc_req"
"sdmmc_common"  "fatfs"           "sdspi"          "sd_diskio"
```

这些标签被静默的原因是：
- **生产版本（级别 0）：** `sdkconfig.prod_log` 已经抑制了它们，但运行时静默可确保在 sdkconfig 基线发生变化时依然正确。
- **调试版本（级别 1）：** `sdkconfig` 的上限被提升到 `INFO`，这会使 SD 协议栈输出大量信息，掩盖工厂应用自身的逻辑。

在 `app_main()` 之前发出的 ESP-IDF 内部启动日志由 `sdkconfig.prod_log` 单独处理，而非此运行时机制。

---

## 13. 关键常量与配置

### 闪存布局常量

| 常量 | 值 | 说明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 标准 ESP32-S3 otadata 地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 每个 OTA 条目的字节数 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | **必须与主固件中的 `esp444.cpp` 一致** |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数的字节偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 哨兵值；**必须与主固件一致** |

### SD 文件路径

| 常量 | 路径 | 描述 |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 主固件二进制文件 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 成功时重命名的目标 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 失败时重命名的目标 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | UI 资源二进制文件 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 成功时重命名的目标 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 失败时重命名的目标 |

### 闪存缓冲区

```c
uint8_t buf[1024];   // 1 KB static read buffer — shared by both flash operations
```

1 KB 的静态缓冲区可避免恢复过程中的堆碎片化。`action_sd_update()` 与 `action_sd_update_res()` 都以各自独立的局部声明复用这一模式。

### 菜单限制

| 常量 | 值 | 说明 |
|---|---|---|
| `MENU_MAX_ITEMS` | 8 | 菜单条目总数上限（数组大小） |
| 典型数量（无 app1） | 3 | 启动 app0、SD→app0、SD→resources |
| 典型数量（含 app1） | 5 | + 启动 app1、SD→app1 |

---

## 14. 数据流

### 主事件循环

```mermaid
flowchart TD
    Start["app_main() - 初始化完成\n绘制菜单"]
    Loop["主循环（无限）"]

    Snap["snapshot_check()\n若 ENABLE_SNAPSHOT"]
    Enc["encoder_read()"]
    EncUp{enc > 0?}
    EncDown{enc < 0?}
    MoveUp["menu_move(-1)\nCW = 向上"]
    MoveDown["menu_move(+1)\nCCW = 向下"]

    Btn["button_wait_press(100ms 超时)"]
    DispBtn["dispatch_button(btn)"]

    Touch["touch_read()"]
    EdgeDetect{pressed &&\n!was_pressed?}
    HitTest["touch_hint_hit_test(x,y)"]
    ValidBtn{BTN_NONE?}
    Feedback["draw_button_hint_pressed\nbuzzer_beep_short\nvTaskDelay(80ms)\ndraw_button_hints"]
    DispTouch["dispatch_button(vbtn)"]
    UpdateWas["touch_was_pressed = touch.pressed"]

    Start --> Loop
    Loop --> Snap
    Snap --> Enc
    Enc --> EncUp
    EncUp -->|是| MoveUp
    EncUp -->|否| EncDown
    EncDown -->|是| MoveDown
    EncDown -->|否| Btn
    MoveUp --> Btn
    MoveDown --> Btn
    Btn --> DispBtn
    DispBtn --> Touch
    Touch --> EdgeDetect
    EdgeDetect -->|否| UpdateWas
    EdgeDetect -->|是| HitTest
    HitTest --> ValidBtn
    ValidBtn -->|是，无| UpdateWas
    ValidBtn -->|否，未发现| Feedback
    Feedback --> DispTouch
    DispTouch --> UpdateWas
    UpdateWas --> Loop
```

### 动作执行路径

```mermaid
flowchart TD
    Dispatch["dispatch_button(btn)"]
    BTN1{BTN_1?}
    BTN2{BTN_2?}
    BTN3{BTN_3?}
    MenuUp["menu_move(-1)"]
    MenuDown["menu_move(+1)"]
    Execute["execute_selected_action()"]
    GetAction["switch(menu_items[selected].action)"]
    BootApp0["action_boot_partition('app0')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    BootApp1["action_boot_partition('app1')\n→ esp_ota_set_boot_partition\n→ esp_restart()"]
    SDApp0["action_sd_update('app0')\n→ OTA API 写入\n→ 成功后 esp_restart()"]
    SDApp1["action_sd_update('app1')\n→ OTA API 写入\n→ 成功后 esp_restart()"]
    SDRes["action_sd_update_res()\n→ 直接写入分区\n→ 成功后 esp_restart()"]

    Dispatch --> BTN1
    BTN1 -->|是| MenuUp
    BTN1 -->|否| BTN2
    BTN2 -->|是| MenuDown
    BTN2 -->|否| BTN3
    BTN3 -->|是| Execute
    Execute --> GetAction
    GetAction --> BootApp0
    GetAction --> BootApp1
    GetAction --> SDApp0
    GetAction --> SDApp1
    GetAction --> SDRes
```

---

## 15. 相关模块

本模块通过调用 `esp32s3_zx3d50ce02s_usrc_4832_factory_app` 的所有同级模块来编排恢复应用。各子系统的文档：

| 模块 | 文档 | 职责 |
|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_display` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_display.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | GFX 抽象层（`gfx_*`）与 ST7796 I80 驱动（`st7796_i80_init`、`st7796_i80_flush_ready_cb`） |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_input` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_input.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) | 物理输入驱动：按键、编码器、触摸（`touch_read`、`touch_point_t`）、蜂鸣器——在本开发板上均为空操作 |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_storage.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md) | SD 卡挂载/卸载（`sdcard_mount`、`sdcard_unmount`） |
| `esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_factory\_app\_tools.md](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md) | 上位机工具：`flash_all.py`、`flash_factory.py`、字体生成器、raw 转 PNG 转换器 |
| `esp32s3_zx3d50ce02s_usrc_4832_bsp` | [esp32s3\_zx3d50ce02s\_usrc\_4832\_bsp.md](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 主手持控制器固件的开发板支持包（LVGL 集成、`board_init`、I80 垂直同步回调）——与工厂应用相互独立 |

其他开发板上类似的工厂应用：

- **PiBot Pendant v1.0**（带物理按键、编码器、蜂鸣器、ILI9341 SPI 屏幕）：[pibot\_pendant\_v1\_0\_factory\_app\_main.md](pibot_pendant_v1_0_factory_app_main.md)
- **esp32s3\_hmi43v3**（与本开发板一样使用 I80 屏幕，但采用 TCA9554 IO 扩展器实现独立的屏幕/触摸复位，并使用 RM68120 控制器）：[esp32s3\_hmi43v3\_factory\_app\_main.md](esp32s3_hmi43v3_factory_app_main.md)

项目级参考文档：

- `docs/Factory/` —— 工厂应用与 bootloader 文档
- `docs/guides/esp32_memory_constraints.md` —— 堆内存与碎片化参考
- `docs/guides/board_build_guidelines.md` —— 各开发板的构建配置
- `docs/ui_resources/development.md` —— `ui_resources` 分区的二进制格式与更新机制
