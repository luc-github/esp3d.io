---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

`esp32s3_4827s043c_factory` 模块是 ESP32-S3 4827S043C 开发板的**工厂/恢复分区应用**——该开发板是一块 4.3″ 电容触摸显示屏，基于 ILI9485 RGB 控制器和 GT911 I2C 触摸 IC。它提供了一个自包含、可通过触摸导航的固件恢复菜单，能够直接从 microSD 卡重新刷写主应用 OTA 分区和 `ui_resources` 数据分区。由于该板型没有实体按键、没有蜂鸣器，也没有旋转编码器（所有引脚均为 `GPIO_NUM_NC`），所有导航完全由渲染在屏幕底部的三个虚拟屏幕按钮区域驱动。

---

## 目录

1. [模块在系统中的位置](#1-模块在系统中的位置)
2. [硬件背景](#2-硬件背景)
3. [模块架构](#3-模块架构)
4. [工厂应用（`Factory/main/`）](#4-工厂应用factorymain)
   - 4.1 [初始化流程](#41-初始化顺序)
   - 4.2 [OTA 备份恢复](#42-ota-备份恢复)
   - 4.3 [菜单系统](#43-菜单系统)
   - 4.4 [触摸导航](#44-触摸导航)
   - 4.5 [固件刷写操作](#45-固件刷写动作)
   - 4.6 [资源刷写操作](#46-资源刷写动作)
   - 4.7 [快照子系统（可选）](#47-快照子系统可选)
5. [图形层（`gfx.c`）](#5-图形层gfxc)
6. [外设驱动](#6-外设驱动)
   - 6.1 [触摸 — GT911（I2C）](#61-触摸--gt911i2c)
   - 6.2 [SD 卡（SPI）](#62-sd-卡spi)
   - 6.3 [按键](#63-按键)
   - 6.4 [蜂鸣器](#64-蜂鸣器)
   - 6.5 [旋转编码器](#65-旋转编码器)
   - 6.6 [日志开关（`factory_log.h`）](#66-日志开关factory_logh)
7. [板级支持包（`components/bsp/`）](#7-板级支持包componentsbsp)
   - 7.1 [显示屏初始化 — ILI9485 RGB](#71-显示初始化--ili9485-rgb)
   - 7.2 [VSYNC 同步刷新](#72-vsync-同步刷新)
   - 7.3 [LVGL 初始化](#73-lvgl-初始化)
   - 7.4 [触摸读取回调](#74-触摸读取回调)
   - 7.5 [自定义控件事件](#75-自定义控制事件)
8. [构建系统（`build_scripts/`）](#8-构建系统build_scripts)
9. [Flash 映射与 OTA 布局](#9-flash-映射与-ota-布局)
10. [数据流图](#10-数据流图)
11. [相关模块](#11-相关模块)

---

## 1. 模块在系统中的位置

本模块是 `esp32s3_4827s043c` 板级目标的**子模块**，是构成完整板级包的三个子模块之一：

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>（板级根目录）"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>（本模块 - Factory/main/）"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>（components/bsp/）"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>（build_scripts/）"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

出厂应用与**主固件相互独立**。它位于 ESP32-S3 的 `factory` OTA 分区中，只能通过主固件发出的软件触发命令 `[ESP444]FACTORY` 进入（见 `esp444.cpp`）。该开发板没有自定义 bootloader 钩子——板上没有可在上电时按住的物理按键，因此 `CMakeLists.txt` 中 `ENABLE_CUSTOM_BOOT_LOADER` 为 `OFF`。主固件本身会在切换启动目标之前保存 OTA 分区状态。

与之相对，某些开发板**确实**带有自定义 bootloader 钩子（例如 `pibot_pendant_v1_0`、`ESP32_S3_WROOM_CAM`），用户可以在上电时按住物理按键进入恢复模式——参见 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

---

## 2. 硬件背景

| 特性 | 值 |
|---|---|
| SoC | ESP32-S3（双核 Xtensa LX7，240 MHz） |
| 显示屏面板 | ILI9485 —— 物理分辨率 480 × 272（RGB 并口） |
| 逻辑方向 | 旋转 90° → 272 × 480 竖屏画布 |
| 触摸 IC | Goodix GT911（电容式，I2C） |
| 物理按键 | **无** —— 全部为 `GPIO_NUM_NC` |
| 旋转编码器 | **无** —— 全部为 `GPIO_NUM_NC` |
| 蜂鸣器 | **无** —— `GPIO_NUM_NC` |
| SD 卡 | SPI（专用 SPI 主机） |
| PSRAM | 有 —— LVGL 绘制缓冲区分配在 SPIRAM 中 |

该面板在机壳内以 90° 物理安装。`gfx` 坐标系将屏幕视为**宽 272 px × 高 480 px**（竖屏）。`main.c` 中的所有布局常量都是以 320 × 480 为基准（其他开发板如 `esp32_3248s035r`）按 `272/320 ≈ 0.85` 的比例缩放的。边框和轮廓的像素厚度值（1–2 px 内缩）保持不缩放。

---

## 3. 模块架构

```mermaid
graph TB
    subgraph Factory["工厂应用程序 - Factory/main/"]
        main["main.c<br/>（app_main、菜单、操作）"]
        gfx["gfx.c<br/>（像素绘制、快照）"]
        touch["touch.c<br/>（GT911 轮询）"]
        sdcard["sdcard.c<br/>（SPI 挂载/卸载）"]
        buttons["buttons.c<br/>（GPIO 输入、消抖）"]
        buzzer["buzzer.c<br/>（软件模拟时序蜂鸣）"]
        encoder["encoder.c<br/>（PCNT 正交编码）"]
        flog["factory_log.h<br/>（日志开关）"]
    end

    subgraph BSP["板级支持包 - components/bsp/"]
        board_init["board_init.c<br/>（board_init、init_lvgl 等）"]
        ctrl_event["control_event.h<br/>（control_event_t）"]
        ctrl_types["control_types.c<br/>（control_events_init）"]
    end

    subgraph HW_Drivers["共享硬件驱动 - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>（RGB 并行）"]
        backlight["disp_backlight"]
    end

    subgraph ESP_IDF["ESP-IDF API"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd（RGB 面板）"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    main --> ota
    main --> flash
```

---

## 4. 工厂应用（`Factory/main/`）

### 4.1 初始化顺序

`app_main()` 在进入主事件循环之前执行以下启动顺序：

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["ili9485_init()"]
    D --> E{初始化成功？}
    E -- 否 --> ABORT["abort()"]
    E -- 是 --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["检测分区<br/>（has_app1？）"]
    K --> L["构建菜单项"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT?}
    O -- 是 --> P["gpio_config GPIO0<br/>（BOOT 按钮 = 快照触发）"]
    O -- 否 --> Q
    P --> Q["主事件循环"]
```

在此开发板上，`buttons_init()`、`buzzer_init()` 和 `encoder_init()` 都会检测到 `GPIO_NUM_NC` 引脚并立即返回，不配置任何 GPIO。屏幕和触摸是唯一处于活动状态的外设。

### 4.2 OTA 备份恢复

主固件（见 `esp444.cpp`）在将启动分区切换为 `factory` **之前**，会把两条 OTA 数据项的备份写入一个预留的 4 KB 扇区。该备份位于 `OTADATA_BACKUP_OFFSET = 0xB000`，安全地处于 bootloader 结束位置与 `0xC000` 处的分区表之间。`+0x40` 处的 32 位魔数（`0xAA55AA55`）标记备份有效。

`restore_otadata_from_backup()` 在 `app_main()` 的最开始运行，早于任何屏幕或外设初始化。算法如下：

```mermaid
flowchart TD
    R1["读取 BACKUP+0x40 处的 magic"] --> R2{magic == 0xAA55AA55?}
    R2 -- 否 --> R_SKIP["返回 false"]
    R2 -- 是 --> R3["从 OTADATA_BACKUP_OFFSET<br/>读取 2 个 32 字节条目"]
    R3 --> R4{两个条目均为 0xFF？}
    R4 -- 是 --> CLEAR["擦除备份扇区 → 返回"]
    R4 -- 否 --> R5["擦除 OTADATA 扇区<br/>（0x10000 + 0x11000）"]
    R5 --> R6["将非空条目<br/>写回 OTADATA"]
    R6 --> CLEAR
    CLEAR["清除 OTADATA_BACKUP_OFFSET<br/>（防止重复恢复）"]
```

> **关键约束：** `esp_flash_erase_region(NULL, 0xB000, …)` 指向的地址低于第一个 VFS 分区。ESP-IDF 默认的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 会拒绝该操作。出厂 `sdkconfig` 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。这是有意为之——出厂应用是一个具有直接闪存访问权限的特权恢复工具。

在将该开发板移植到新的闪存布局时，必须重新计算 `OTADATA_BACKUP_OFFSET`，并使其与主固件中的 `esp444.cpp` 保持同步。

### 4.3 菜单系统

菜单是一个在启动时构建的、静态分配的 `menu_item_t` 结构体数组：

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

可用操作（`menu_action_t`）：

| 操作 | 说明 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | 将启动分区设为 `app0` 并重启 |
| `MENU_ACTION_BOOT_APP1` | 将启动分区设为 `app1` 并重启（仅在 `app1` 存在时显示） |
| `MENU_ACTION_SD_UPDATE_APP0` | 从 SD 卡刷写 `esp3dfw.bin` → `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | 从 SD 卡刷写 `esp3dfw.bin` → `app1`（若 `app1` 存在） |
| `MENU_ACTION_SD_UPDATE_RES` | 从 SD 卡刷写 `ui_resources.bin` → `ui_resources` 分区 |

SD 卡在启动时进行探测，并在任何刷写操作失败后重新探测（`probe_sd_files()`）。当在卡上检测到对应的 `.bin` 文件时，标题区域会显示 SD 指示标签 `FW`（绿色）和 `RES`（青色）。

菜单导航函数：

- `menu_select(index)` — 移动选中项，重绘新旧两个高亮项，清除任何活动状态消息。
- `menu_move(direction)` — 循环导航（`+1` / `-1`），调用 `menu_select`。
- `execute_selected_action()` — 派发当前高亮的操作。

布局常量按 272 × 480 逻辑画布缩放（相对 320 × 480 参考开发板为 × 0.85）：

| 常量 | 值 | 作用 |
|---|---|---|
| `MENU_START_Y` | 94 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 34 | 每项高度 |
| `MENU_PAD_X` | 20 | 水平内边距 |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | 状态文本 Y 坐标 |
| `BTN_HINT_H` | `2×22 + 9 = 53` | 虚拟按钮栏高度 |

屏幕布局自上而下为：

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 触摸导航

由于没有物理按键，屏幕底部绘制了三个**虚拟按钮区域**。每个区域占据整个按钮栏高度和屏幕宽度的三分之一，使实际点击目标远大于绘制的圆形图标。

```mermaid
flowchart LR
    subgraph Bar["虚拟按钮栏 - BTN_HINT_BASE_Y 到 SCREEN_HEIGHT"]
        B1["第 0 .. col_w-1 列<br/>▲ 上  (BTN_1)"]
        B2["第 col_w .. 2×col_w-1 列<br/>▼ 下 (BTN_2)"]
        B3["第 2×col_w .. SCREEN_WIDTH 列<br/>✓ 确定   (BTN_3)"]
    end
```

`touch_hint_hit_test(x, y)` 将触摸坐标映射为 `BTN_1 / BTN_2 / BTN_3 / BTN_NONE`。位于 `BTN_HINT_BASE_Y` 之上的触摸始终返回 `BTN_NONE`。

主循环中的触摸输入使用边沿检测（`touch_was_pressed` 标志），只在按下的前沿触发一次：

```mermaid
sequenceDiagram
    participant ML as 主循环
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / 蜂鸣器
    participant Dispatch as dispatch_button()

    ML->>Touch: 轮询
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: 命中检测（x, y）
    HitTest-->>ML: vbtn（BTN_1/2/3）
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short()——在此开发板上为空操作
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()——恢复颜色
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` 是物理按键（在其他开发板上存在时）与虚拟触摸按键共用的唯一统一处理函数：

| 按钮 | 动作 |
|---|---|
| `BTN_1` | `menu_move(-1)` — 向上滚动 |
| `BTN_2` | `menu_move(+1)` — 向下滚动 |
| `BTN_3` | `execute_selected_action()` — 确认 |

### 4.5 固件刷写动作

`action_sd_update(target_label)` 使用标准 ESP-IDF OTA API，将 `esp3dfw.bin` 从 SD 卡刷写到指定的 OTA 分区：

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{找到了吗？}
    C -- 否 --> ERR1["show_status: 未找到分区"]
    C -- 是 --> D["sdcard_mount()"]
    D --> E{正常吗？}
    E -- 否 --> ERR2["show_status: 没有 SD 卡！"]
    E -- 是 --> F["fopen(FW_FILENAME)"]
    F --> G{文件存在吗？}
    G -- 否 --> ERR3["show_status: 没有 esp3dfw.bin"]
    G -- 是 --> H["fseek → 获取文件大小并校验"]
    H --> I{大小是否有效？}
    I -- 否 --> ERR4["show_status：大小无效"]
    I -- 是 --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["读写循环（1 KB 数据块）<br/>百分比变化时调用 draw_progress()"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["重命名 esp3dfw.bin → esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 秒 → esp_restart()"]
    L -- 读/写错误 --> FAIL["esp_ota_abort()<br/>重命名 → esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

刷写成功后，源文件在 SD 卡上会被重命名为 `esp3dfw.ok`；失败时则变为 `esp3dfw.bad`。这样操作者无需取出 SD 卡即可区分刷写成功与刷写失败。

### 4.6 资源刷写动作

`action_sd_update_res()` 将 `ui_resources.bin` 从 SD 卡写入 `ui_resources` 数据分区。与固件刷写不同，它直接使用 `esp_partition_erase_range` + `esp_partition_write`（不使用 OTA 句柄），因为 `ui_resources` 是原始数据分区，而非 OTA 应用槽位。

该二进制文件以一个 16 字节的构建头开始（`"ESP3"` + 12 字符的 variant 字符串），由 `generate_resources.py` 生成。工厂应用会读取并记录该头部信息，以帮助诊断 variant 不匹配的问题，但不会因不匹配而阻止刷写——操作者应事先确认二进制文件是否正确。

刷写完成后，文件会按照与固件刷写相同的约定被重命名为 `ui_resources.ok` 或 `ui_resources.bad`。

### 4.7 快照子系统（可选）

如果在编译时定义了 `ENABLE_SNAPSHOT`，那么按下 `GPIO0`（ESP32-S3 的 `BOOT` 按钮，模块上始终物理存在）会触发一次完整的屏幕捕获并保存到 SD 卡：

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 为低电平？}
    B -- 否 --> SKIP["立即返回"]
    B -- 是 --> C["vTaskDelay 50 ms 消抖"]
    C --> D{仍为低电平？}
    D -- 否 --> SKIP
    D -- 是 --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>（扫描 snap000.raw .. snap999.raw）"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{处于烧写操作中？}
    I -- 是 --> J["draw_flashing_screen() + draw_progress()"]
    I -- 否 --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["等待 GPIO0 释放 + 消抖"]
```

原始文件格式为：`uint32_t width` + `uint32_t height`（小端序），随后是按行优先顺序排列的原生 RGB565 像素数据。配套的 Python 工具 `snap2png.py`（位于其他开发板的 `Factory/tools/raw2png/` 中）可将这些文件转换为 PNG。该开发板的出厂应用目前未附带该工具，但文件格式完全相同。

快照检查被放置在刷写循环中的关键位置（每 1% 进度一次）以及结果屏幕上，因此可以通过图像完整记录整个刷写过程。

---

## 5. 图形层（`gfx.c`）

GFX 层是一个轻量级、无状态的绘图 API，它仅基于单个 `uint16_t line_buf[SCREEN_WIDTH]` 静态行缓冲区进行工作。所有绘图都逐行完成，以尽量减少在内存受限的 ESP32-S3 上的栈和堆占用。

```mermaid
graph LR
    caller["main.c<br/>draw_* 函数"]
    gfx_api["gfx.c API<br/>gfx_clear、gfx_hline、gfx_vline、<br/>gfx_rect、gfx_fill_rect、<br/>gfx_draw_char、gfx_draw_string"]
    gfx_flush_int["gfx_flush() - 内部封装"]
    ili9485_flush["ili9485_flush()<br/>（SPI → 面板）"]
    snap_write["snap_write()<br/>（SD 卡像素写入器）"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"仅启用 ENABLE_SNAPSHOT"| snap_write
```

所有像素数据在传输前都会进行字节交换（ILI9485 期望通过 SPI 接收大端 RGB565 数据）。`snap_write()` 在写入 SD 卡快照文件时会将字节交换回本机 RGB565 格式，并为每一行定位到正确的文件偏移量。

**GFX API 摘要：**

| 函数 | 说明 |
|---|---|
| `gfx_init()` | 在此开发板上为空操作（预留钩子） |
| `gfx_clear(color)` | 逐行用单一颜色填充整个屏幕 |
| `gfx_hline(x, y, w, color)` | 水平线，裁剪到屏幕边界内 |
| `gfx_vline(x, y, h, color)` | 垂直线（每行单像素刷新） |
| `gfx_rect(x, y, w, h, color)` | 矩形轮廓（四次调用水平/垂直线） |
| `gfx_fill_rect(x, y, w, h, color)` | 填充矩形，逐行绘制 |
| `gfx_draw_char(x, y, c, fg, bg)` | 从 `font8x16` 绘制 8 × 16 位图字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 通过重复调用 `gfx_draw_char` 渲染字符串 |
| `gfx_snapshot_begin(filepath)` | 打开 `.raw` 文件，写入 8 字节头，预填充为黑色 |
| `gfx_snapshot_end()` | 刷新并关闭快照文件 |
| `gfx_snapshot_is_capturing()` | 在捕获进行中返回 `true` |

---

## 6. 外设驱动

### 6.1 触摸 — GT911（I2C）

`touch.c` 是对共享组件 `hardware/common/drivers/touch_gt911` 的一层薄封装——与主固件 BSP 使用的是同一个驱动。此处没有重新实现；共享驱动负责 I2C 通信、来自 `hw_config.h` 的坐标交换/翻转标志，以及从 GT911 设备寄存器自动检测屏幕的原生最大坐标。

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` 调用 `touch_gt911_read()` 并直接复制其结果。由于 GT911 驱动在内部应用了交换/翻转标志，因此无需额外的坐标缩放。

### 6.2 SD 卡（SPI）

`sdcard.c` 通过 `esp_vfs_fat_sdspi_mount()` 将 SD 卡挂载到 `/sdcard`。它在卸载/重新挂载的各个周期之间保持 SPI 总线处于已初始化状态，以避免与 TFT 的 SPI 外设发生冲突——`sdcard_unmount()` 中特意不调用 `spi_bus_free()`。该总线只初始化一次（由 `spi_bus_inited` 标志保护）。

SD 卡根目录下预期的文件：

| 文件名 | 作用 | 刷写后重命名 |
|---|---|---|
| `esp3dfw.bin` | 主固件二进制文件 | → `esp3dfw.ok`（成功）/ `esp3dfw.bad`（失败） |
| `ui_resources.bin` | UI 资源分区镜像 | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 按键

`buttons.c` 实现了带 50 ms 去抖的 GPIO 轮询。在这块开发板上，三个按键引脚都是 `GPIO_NUM_NC`，因此 `buttons_init()` 会检测到 `pin_mask` 全为零并完全跳过 `gpio_config()`。`button_wait_press(timeout_ms)` 每 20 ms 轮询一次，超时则返回 `BTN_NONE`。该代码在结构上与 `pibot_pendant_v1_0` 完全相同，因此如果这块开发板变体日后焊上了实体按键，代码无需改动即可工作。

### 6.4 蜂鸣器

`buzzer.c` 使用位操作方式生成 2700 Hz 的方波，持续 40 ms（`buzzer_beep_short()`）。在这块开发板上 `BUZZER_PIN == GPIO_NUM_NC`；`buzzer_init()` 和 `buzzer_beep_short()` 在 `GPIO_IS_VALID_GPIO()` 判断之后都会立即返回。`main.c` 中的调用点没有做条件化处理——无论开发板是否具备该能力，它们都保持不变。

### 6.5 旋转编码器

`encoder.c` 使用 ESP32-S3 的 PCNT 外设进行正交解码（每档 4 个脉冲，1000 ns 毛刺滤波）。`encoder_init()` 会对 `ENCODER_A_PIN` 和 `ENCODER_B_PIN` 都检查 `GPIO_IS_VALID_GPIO()`，当它们为 `GPIO_NUM_NC` 时完全跳过 PCNT 的配置。当 `s_initialized` 为 false 时，`encoder_read()` 返回 `0`。主循环大约每 100 ms 轮询一次编码器（由 `button_wait_press(100)` 控制）。

### 6.6 日志开关（`factory_log.h`）

factory 应用使用一个编译期的日志开关，独立于主 sdkconfig 的日志级别：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 选项设置。警告（`ESP_LOGW`）和错误（`ESP_LOGE`）始终处于启用状态，不受该开关控制。

`factory_log_silence_sd_stack()` —— 在 `app_main()` 的最开始处调用 —— 通过 `esp_log_level_set()` 抑制来自 `sdmmc`、`vfs_fat_sdmmc`、`sdspi`、`fatfs` 及相关标签的冗长运行时日志。这与在 sdkconfig 层面针对早期启动 IDF 消息（在 `app_main()` 运行之前发出，因此无法在运行时抑制）所做的抑制是相互独立的。

---

## 7. 板级支持包（`components/bsp/`）

BSP 由**主固件**使用，而不是由工厂应用使用（工厂应用使用 §6 中描述的自有最小外设驱动）。之所以在此记录，是因为它定义了该开发板的规范硬件配置。

### 7.1 显示初始化 —— ILI9485 RGB

`board_init()` 按以下顺序初始化系统：

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

ILI9485 通过 ESP-IDF 的 `esp_lcd_rgb_panel` API 驱动，使用来自 `hardware/drivers_video_rgb/` 的共享驱动 `disp_ili9485`。驱动层面的细节请参见 [display_rgb_drivers.md](display_rgb_drivers.md)。

### 7.2 VSYNC 同步刷新

RGB 面板在 CPU 与显示控制器之间共享同一个帧缓冲区。为消除画面撕裂，LVGL 的 flush 回调使用一对 FreeRTOS 二进制信号量与面板的 VSYNC 中断进行同步：

```mermaid
sequenceDiagram
    participant LVGL as LVGL 渲染任务（核心 1）
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: 刷新回调被调用
    Flush->>Flush: 可选的快照写入（ENABLE_SNAPSHOT）
    Flush->>Flush: RGB565 字节交换（DISPLAY_SWAP_COLOR_FLAG）
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end) - 在 VSYNC 时触发
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` 通知 ISR CPU 渲染已完成；`sem_vsync_end` 通知 flush 回调 VSYNC 已触发，此时可以安全地将缓冲区推送到面板。

### 7.3 LVGL 初始化

`init_lvgl()` 执行以下设置：

1. 调用 `lv_init()`
2. 创建 `sem_vsync_end` 和 `sem_gui_ready` 信号量
3. 将 `disp_on_vsync_event` 注册为 RGB 屏幕的 VSYNC 回调
4. 在 `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX` 尺寸处创建 LVGL 显示对象
5. 从 **SPIRAM**（`MALLOC_CAP_SPIRAM`）分配一个或两个绘图缓冲区
6. 配置 `LV_COLOR_FORMAT_RGB565`、部分渲染模式以及 `lvgl_flush_cb`
7. 启动 LVGL tick 的 `esp_timer`（周期：`LVGL_TICK_PERIOD_MS`）
8. 创建并注册 GT911 触摸输入设备，轮询周期为 10 ms

### 7.4 触摸读取回调

`touch_read_cb()` 使用相对于 `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` 的比例，将 GT911 的原生坐标映射为屏幕像素坐标，然后把结果以 `LV_INDEV_STATE_PRESSED` 或 `LV_INDEV_STATE_RELEASED` 转发给 LVGL。

它还与**活动管理器**集成：第一次将屏幕从屏幕超时休眠中唤醒的触摸会被用于唤醒事件，不会转发给 LVGL，从而避免误触发界面操作。

### 7.5 自定义控制事件

`control_events_init()` 使用 `lv_event_register_id()` 注册三个与开发板相关的 LVGL 事件代码：

| 符号 | 作用 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | 物理开关按下（此开发板上未填充） |
| `LV_EVENT_SWITCH_RELEASED` | 物理开关释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 模拟电位器变化（未填充） |

这些事件通过 LVGL 事件系统承载在 `control_event_t` 负载中。在此开发板上，只有触摸事件处于活动状态；开关和电位器事件为将来可能装配这些元件的硬件版本预留。

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. 构建系统（`build_scripts/`）

构建脚本负责编排该开发板各固件变体的全部 ESP-IDF 构建。它们是 `idf.py` 的 Python 封装，用于注入各变体对应的 CMake 参数。

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["解析 argv<br/>(变体名称、--clean、--check)"]
    parse --> lookup["在<br/>VARIANTS | FACTORY_VARIANTS 字典中查找名称"]
    lookup --> dispatch{--check 标志？}
    dispatch -- 是 --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- 否 --> build_variant["build_variant(config)"]

    build_variant --> clean{--clean 标志？}
    clean -- 是 --> clean_dirs["clean_build_dir()<br/>清理 installer_dir"]
    clean -- 否 --> gen_res["generate_resources()<br/>(ui_resources 分区)"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`variants.py` 中的 `make_variant_args()` 会根据 `DEFAULT_OFF_CMAKE_ARGS`（默认关闭所有功能）以及为该变体显式启用的功能标志（例如 `ENABLE_SNAPSHOT`、`ENABLE_FACTORY_DEBUG_LOG`，或传输方式选择标志）来构造 CMake `-D` 标志列表。

---

## 9. Flash 映射与 OTA 布局

factory 应用与主固件共用同一套 flash 映射。关键地址如下：

| 区域 | 偏移 | 备注 |
|---|---|---|
| Bootloader | `0x0000` | 标准 IDF bootloader —— 该开发板上没有自定义钩子 |
| OTA 数据备份 | `0xB000` | 由主固件在切换到 factory 之前写入 |
| 分区表 | `0xC000` | 标准 IDF 分区表 |
| NVS | `0xD000` | 第一个分区，VFS 管理区域的起始处 |
| OTA 数据（`otadata`） | `0x10000` | 两个 4 KB 扇区（条目位于 `+0x0000` 和 `+0x1000`） |
| `factory` 分区 | 依分区表而定 | 此恢复应用位于此处 |
| `app0` 分区 | 依分区表而定 | 主固件的主要 OTA 槽位 |
| `app1` 分区 | 依分区表而定 | 次要槽位（如果分区表中存在） |
| `ui_resources` | 依分区表而定 | 用于 UI 图片、字体和主题的原始数据分区 |

`0xB000` 处的 OTA 备份扇区满足所有约束条件：
- 位于 bootloader 结束位置之后
- 位于分区表（`0xC000`）之前
- 不与任何分区重叠（NVS 从 `0xD000` 开始）
- 4 KB 对齐

> **移植说明：** 如果 bootloader 大小发生变化（例如在派生开发板上启用自定义 bootloader），则必须重新计算 `OTADATA_BACKUP_OFFSET`，并在 `Factory/main/main.c`（factory 应用）和 `esp444.cpp`（主固件）中以完全相同的方式应用新值。

---

## 10. 数据流图

### 整体恢复进入与退出流程

```mermaid
flowchart TD
    MFW["主固件<br/>（从 app0 或 app1 运行）"]
    ESP444["用户发送 ESP444 FACTORY 命令"]
    Backup["主固件：备份 otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["工厂应用启动<br/>（本模块）"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["显示恢复菜单"]

    UserBoot["用户选择：启动 appX"]
    UserFlash["用户选择：SD → appX"]
    UserRes["用户选择：SD → 资源"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + 写入<br/>（ui_resources 分区）"]

    Reboot2["esp_restart() → 主固件"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### SD 更新数据流（固件）

```mermaid
flowchart LR
    SD["SD 卡<br/>esp3dfw.bin"] -->|"fread - 1 KB 数据块"| Buf["uint8_t buf[1024]<br/>（栈缓冲区）"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>app0 / app1 分区"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata 已更新"]
    OTA -->|"esp_restart()"| Boot["下次启动：更新后的固件"]
```

---

## 11. 相关模块

| 模块 | 关系 |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | 本开发板上主固件使用的 BSP —— 定义 ILI9485 / GT911 / LVGL 集成 |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | 本开发板所有固件变体的构建系统编排 |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 相同工厂模式的参考实现，使用物理按键、蜂鸣器、编码器和 ILI9341 SPI 屏幕 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 提供长按按键进入恢复模式的自定义 bootloader 钩子 —— 本开发板未使用 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | BSP 使用的共享 `disp_ili9485` RGB 驱动 |
| [touch_drivers.md](touch_drivers.md) | 工厂应用（`touch.c`）与 BSP（`board_init.c`）共同使用的共享 `touch_gt911` 驱动 |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | 采用 800 × 480 RGB 屏幕（ST7262）的同类开发板 —— 相同的工厂模式，不同的屏幕 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | 7 英寸 RGB 屏幕变体 —— 相同的工厂模式 |
