---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app

## 简介

`esp32s3_zx3d50ce02s_usrc_4832_factory_app` 是 **ESP32-S3 ZX3D50CE02S-USRC-4832** 开发板的**出厂/恢复固件**——该开发板配备 480×320 显示模块，通过 8080/i80 并行总线驱动（ST7796 面板），并在 I2C 上连接 FT5x06 电容触摸控制器。

此应用程序运行在**出厂分区**（一个专用且受保护的 OTA 槽位）中，提供一个最小化的、自包含的恢复环境。与开发板支持包（Board Support Package）集合中的大多数其他开发板不同，**此开发板没有物理按键、没有旋转编码器，也没有蜂鸣器**（这些引脚全部为 `GPIO_NUM_NC`）。导航完全通过屏幕底部绘制的三个虚拟屏幕按钮以触摸方式完成。当引脚为 `GPIO_NUM_NC` 时，所有驱动都会静默地不执行任何操作，因此代码结构与物理配备这些外设的开发板保持一致。

### 目的

| 目标 | 机制 |
|------|-----------|
| **启动时 OTA 恢复** | 读取 flash 偏移 `0xB000` 处的备份，写回 `0x10000` 处的 `otadata`，然后擦除备份，使其只运行一次 |
| **固件更新** | 使用 `esp_ota_begin/write/end` 将 SD 卡中的 `esp3dfw.bin` 刷写到 `app0` 或 `app1` |
| **资源更新** | 将 SD 卡中的 `ui_resources.bin` 直接刷写到 `ui_resources` 数据分区 |
| **启动选择** | 调用 `esp_ota_set_boot_partition()` 和 `esp_restart()` 来选择 `app0` 或 `app1` |

### 开发板特定说明

- **入口**：仅通过主固件发送的软件命令 `[ESP444]FACTORY` 进入——不存在物理的按住复位按键。
- **无自定义 bootloader**：`ENABLE_CUSTOM_BOOT_LOADER` 已禁用。主固件的 `esp444.cpp` 自行处理 `otadata` 备份和分区切换。
- **共用复位线**：`TFT_RST_PIN` 在物理上同时复位 ST7796 面板和 FT5x06 触摸控制器。`touch_init()` **必须**在 `st7796_i80_init()` 之后运行——而不是之前。
- **i80 异步传输**：与 SPI 或 RGB 并行接口的开发板不同，ST7796 i80 驱动使用类似 DMA 的传输队列。一个二进制信号量用于同步 GFX 层与面板的 flush 完成 ISR 回调。

---

## 架构概述

出厂应用是一个**裸机 ESP-IDF 应用程序**——没有 LVGL，除 FreeRTOS 原语之外没有操作系统抽象层。一个自定义的轻量级图形库（`gfx`）直接由 ST7796 i80 面板驱动支撑，用于渲染可通过触摸导航的菜单。一个 OTA 辅助模块负责从 SD 卡刷写固件和资源。

```mermaid
graph TD
    A[app_main] --> B[restore_otadata_from_backup]
    A --> C[st7796_i80_init\n显示驱动]
    A --> D[gfx_init\n图形层]
    A --> E[touch_init\n通过 I2C 的 FT5x06]
    A --> F[buttons_init / encoder_init / buzzer_init\n在本板上均为空操作]
    A --> G[probe_sd_files\n检测 SD 上的 FW + RES]
    A --> H[draw_menu\n初始渲染]
    A --> I[主事件循环]

    I --> J[encoder_read - 空操作]
    I --> K[button_wait_press - 空操作]
    I --> L[touch_read + touch_hint_hit_test]
    I --> M{dispatch_button}

    M --> N[menu_move\nUpdate selection]
    M --> O[execute_selected_action]

    O --> P[action_boot_partition\napp0 or app1]
    O --> Q[action_sd_update\nFirmware OTA flash]
    O --> R[action_sd_update_res\nResources flash]

    Q --> S[sdcard_mount]
    Q --> T[esp_ota_begin / write / end]
    R --> S
    R --> U[esp_partition_erase + write]

    P --> V[esp_ota_set_boot_partition + esp_restart]
    Q --> V
    R --> V
```

### 组件交互图

```mermaid
graph LR
    subgraph 工厂应用
        MAIN[main.c\nMenu & OTA orchestration]
        GFX[gfx.c\nGraphics primitives]
        ST7796[st7796_i80.c\nDisplay driver wrapper]
        TOUCH[touch.c\nFT5x06 wrapper]
        BUTTONS[buttons.c\nGPIO buttons - no-op]
        ENCODER[encoder.c\nPCNT encoder - no-op]
        BUZZER[buzzer.c\nBit-bang buzzer - no-op]
        SDCARD[sdcard.c\nSPI SD card]
        FLOG[factory_log.h\nDebug log gate]
    end

    subgraph 共享硬件驱动
        DRV_ST7796[disp_st7796_i80\nhardware/drivers_video_i80]
        DRV_TOUCH[touch_ft5x06\nhardware/common/drivers]
        DRV_I2C[bus_i2c\nhardware/common/drivers]
    end

    subgraph ESP-IDF API
        OTA[esp_ota_ops]
        PART[esp_partition]
        FLASH[esp_flash]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> FLOG
    MAIN --> OTA
    MAIN --> PART
    MAIN --> FLASH
    GFX --> ST7796
    ST7796 --> DRV_ST7796
    TOUCH --> DRV_TOUCH
    TOUCH --> DRV_I2C
```

---

## 子模块

### 1. 主应用逻辑
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)**

协调整个恢复会话：
- `app_main()` —— 初始化序列、分区检测、菜单构建、事件循环
- `restore_otadata_from_backup()` —— 启动时从 flash 备份恢复 OTA 状态
- `action_boot_partition()` / `action_sd_update()` / `action_sd_update_res()` —— 带进度显示的菜单操作处理函数
- 完整的菜单渲染：`draw_menu`、`draw_menu_item`、`draw_header`、`draw_footer_zone`、像素风虚拟按钮图标
- 虚拟按钮栏的触摸命中检测：`touch_hint_hit_test()`
- 可选的快照子系统（`snapshot_take`、`snapshot_check`），由 `ENABLE_SNAPSHOT` 控制
- `factory_log.h` —— 编译期 `FACTORY_LOGD` 开关以及 SD 堆栈静默器（`factory_log_silence_sd_stack`）

### 2. 显示
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)**

所有图形图元以及 ST7796 i80 硬件接口：
- `gfx.c` —— 无帧缓冲的行缓冲渲染器：清屏、填充、水平/垂直线、矩形、8×16 位图文本、可选的 `.raw` 快照捕获到 SD 卡
- `st7796_i80.c` —— 对共享 `disp_st7796_i80` 组件的轻量封装；使用二进制信号量同步异步传输；逐行字节交换（GFX 大端 → 面板原生顺序）写入静态 `scratch[]` 缓冲区

### 3. 输入
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md)**

所有物理与虚拟输入源——在本开发板上均优雅地不做任何操作：
- `buttons.c` —— GPIO 轮询，带 50 ms 去抖；若所有引脚均为 `GPIO_NUM_NC` 则跳过 `gpio_config()`
- `encoder.c` —— 基于 PCNT 的正交解码器（每档 4 个脉冲，±1000 限值，1000 ns 毛刺滤波）；当编码器引脚为 `GPIO_NUM_NC` 时跳过 PCNT 初始化
- `touch.c` / `touch.h` —— FT5x06 I2C 轮询封装；固定 `TOUCH_X_MAX`/`TOUCH_Y_MAX`；坐标按屏幕像素重新缩放；无独立复位（共用 `TFT_RST_PIN`）
- `buzzer.c` —— 使用 `esp_rom_delay_us` 以 2700 Hz / 40 ms 进行位操作方波驱动；当蜂鸣器引脚为 `GPIO_NUM_NC` 时跳过 `gpio_config()`

### 4. 存储
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage.md)**

用于固件与资源文件的 SPI SD 卡访问：
- `sdcard.c` —— 通过 `esp_vfs_fat_sdspi_mount()` 将 SD 卡挂载到 `/sdcard`；在卸载周期之间保留 SPI 总线；幂等挂载（若已挂载则返回 `ESP_OK`）

### 5. 开发工具
**→ [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools.md)**

用于生产与开发的 Python 工具：
- `flash_all.py` —— 整板刷写（`--recovery` / `--full` / `--fw` 模式）；从 CSV 自动检测端口与工厂偏移
- `flash_factory.py` —— 单分区工厂刷写，支持 CSV 自动检测
- `generate_font/generate_font.py` —— 点阵字体 C 源码生成器（基于 Pillow，TTF → `font8x16.c/.h`）
- `raw2png/snap2png.py` —— 将 `.raw` RGB565 快照文件转换为 PNG，便于目视检查

---

## 启动与 OTA 流程

```mermaid
sequenceDiagram
    participant MF as 主固件
    participant Flash as 闪存
    participant FA as 出厂应用
    participant SD as SD 卡

    MF->>Flash: 将 otadata 备份写入 0xB000
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    note over FA: ESP32-S3 启动出厂分区
    FA->>Flash: restore_otadata_from_backup()
    note over Flash: 从 0xB000 读取 2 个 32 字节条目，<br/>写入 0x10000 处的 otadata 扇区，<br/>擦除 0xB000 处的备份
    FA->>FA: st7796_i80_init() - 显示屏 + 共用触摸复位
    FA->>FA: gfx_init() + touch_init()
    FA->>SD: probe_sd_files() - 检测 esp3dfw.bin + ui_resources.bin
    FA->>FA: draw_menu()

    loop 事件循环
        alt 触摸：点击虚拟的上/下/OK 按钮
            FA->>FA: draw_button_hint_pressed() + buzzer_beep_short()
            FA->>FA: dispatch_button(vbtn)
        else 编码器已旋转
            FA->>FA: menu_move()
        end

        alt 已选择 SD 更新（固件）
            FA->>SD: sdcard_mount() + fopen(esp3dfw.bin)
            FA->>FA: draw_flashing_screen()
            FA->>Flash: esp_ota_begin/write（1 KB 分块）/end
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>SD: rename esp3dfw.bin → esp3dfw.ok
            FA->>FA: esp_restart()
        else 已选择 SD 更新（资源）
            FA->>SD: sdcard_mount() + fopen(ui_resources.bin)
            FA->>Flash: esp_partition_erase_range + esp_partition_write
            FA->>SD: rename ui_resources.bin → ui_resources.ok
            FA->>FA: esp_restart()
        else 已选择启动分区
            FA->>Flash: esp_ota_set_boot_partition(app0 or app1)
            FA->>FA: esp_restart()
        end
    end
```

---

## 屏幕布局

出厂应用使用内嵌的 8×16 位图字体，绘制在划分为固定区域的 480×320 画布上：

```
┌──────────────────────────────────────────────────────┐  y=0
│             Recovery v<VERSION>  (CYAN)              │  y=13
│  ──────────────────────────────────────────────────  │  y=40
│  Active: app0 (default)           (YELLOW)           │  y=45
│  SD: FW RES                       (indicators)       │  y=68
│  ──────────────────────────────────────────────────  │  y=88
│                                                      │
│  ┌──────────────────────────────────────────────┐   │  y=94
│  │  Boot app0                   (WHITE)         │   │
│  │► SD -> app0     ◄ selected   (BLUE BOX)      │   │  +34 px each
│  │  SD -> app1                  (GREEN)         │   │
│  │  SD -> resources             (CYAN)          │   │
│  └──────────────────────────────────────────────┘   │
│                                                      │
│  ──────────────────────────────────────────────────  │  STATUS_Y-7
│         Power off to cancel                          │  STATUS_Y
│  ──────────────────────────────────────────────────  │  BTN_HINT_BASE_Y
│      ○↑ (BLUE)    ○↓ (BLUE)    ○✓ (GREEN)           │  y = BTN_HINT_CY
└──────────────────────────────────────────────────────┘  y=320
```

虚拟按钮的命中区域按三个图标中心之间的中点划分（`BTN_HINT_CX1` = center−100、`BTN_HINT_CX2` = center、`BTN_HINT_CX3` = center+100），而不是按屏幕宽度三等分。

---

## 闪存映射（本开发板）

```
Offset     Size      Contents
─────────  ────────  ─────────────────────────────────────────────────────
0x00000    48 KB     Bootloader (standard ESP-IDF, no custom hooks)
0x0B000     4 KB     otadata BACKUP  ← written by main fw, restored+erased here
0x0C000     4 KB     Partition table
0x10000     8 KB     otadata (2 × 4 KB sectors, one per OTA slot)
0x20000    ~6.5 MB   app0  (main firmware, primary OTA slot)
  ...
0x7A0000   ~384 KB   factory  (this recovery application)
  ...                ui_resources  (data partition, size board-specific)
```

> **关键**：`OTADATA_BACKUP_OFFSET`（`0xB000`）必须与主固件 `esp444.cpp` 中的值一致。在分区表（`0x0C000`）以下直接访问闪存，需要在出厂 `sdkconfig` 中设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`——对于这款特权恢复工具而言，这是有意为之的设计。

## 构建配置

| CMake 选项 | 默认值 | 作用 |
|---|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | OFF | ON 将 `FACTORY_LOGD` 映射为 `ESP_LOGI`；OFF 则应用 `sdkconfig.prod_log`，以抑制在 `app_main()` 之前触发的 ESP-IDF 内部日志 |
| `ENABLE_SNAPSHOT` | OFF | ON 启用由 GPIO0 触发的原始 RGB565 屏幕抓取并保存到 SD（仅用于开发 / QA） |
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | **保持 OFF** —— 该开发板上没有物理启动按钮 |

---

## 关键设计决策

| 设计决策 | 理由 |
|----------|-----------|
| 不使用 LVGL | 使 factory 分区保持小巧且自包含；避免完整的 LVGL 初始化链 |
| 自定义 `gfx` 层 | 行缓冲区渲染器，每帧无堆内存分配；与 BSP 中所有其他 factory app 采用相同模式 |
| 仅触摸导航 | `BUTTON_n_PIN`、`ENCODER_A/B_PIN`、`BUZZER_PIN` 均为 `GPIO_NUM_NC`；底部栏中绘制的三个虚拟按钮取代物理控件 |
| 仅软件方式进入 factory | 没有自定义 bootloader 钩子（`ENABLE_CUSTOM_BOOT_LOADER=OFF`）；主固件的 `esp444.cpp` 处理备份 + 分区切换 |
| SPI 总线在卸载后保留 | `sdcard_unmount()` 不释放 SPI 总线，以避免干扰其他 SPI 外设；下次挂载时透明复用 |
| 固定触摸最大坐标 | `TOUCH_X_MAX`/`TOUCH_Y_MAX` 为固定常量而非自动检测；FT5x06 的自动检测在姊妹板 `esp32s3_hmi43v3` 上会返回错误值 |
| 用于 i80 异步同步的信号量 | 二值信号量初始为已给定状态；首次刷新立即执行；此后每次刷新都等待先前的 DMA 回调完成，再覆盖静态 `scratch[]` 缓冲区 |

---

## 相关文档

| 文档 | 关系 |
|----------|-------------|
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 该开发板的主固件 BSP（LVGL、`board_init`、控制事件） |
| [`esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md`](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | 变体构建自动化脚本 |
| [`display_i80_drivers.md`](display_i80_drivers.md) | 由 `st7796_i80.c` 调用的共享 `disp_st7796_i80` 硬件组件 |
| [`touch_drivers.md`](touch_drivers.md) | 由 `touch.c` 调用的共享 `touch_ft5x06` 硬件组件 |
| [`pibot_pendant_v1_0_factory_app.md`](pibot_pendant_v1_0_factory_app.md) | 本 factory app 所依据的参考设计（ILI9341 SPI、物理按钮/编码器/蜂鸣器） |
| [`esp32s3_hmi43v3_factory_app.md`](esp32s3_hmi43v3_factory_app.md) | 姊妹板：相同的 i80 总线拓扑，不同的屏幕面板（RM68120）和独立复位（TCA9554 IO 扩展器） |
| [`esp32s3_bzm_tft35_gt911_factory_app.md`](esp32s3_bzm_tft35_gt911_factory_app.md) | 布局相似：ST7796 面板、GT911 触摸 |


## 关联文档（深入详解）

- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md)
- [esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md)


## 设计文档（代码仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
