---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

`esp32s3_8048_touch_lcd_7_factory` 模块是 ESP32-S3 8048 Touch LCD 7" 开发板的**出厂/恢复分区应用程序**——这是一块 7 英寸 800×480 RGB 并口显示屏开发板，配备 Goodix GT911 电容触摸屏。它作为一个独立的 ESP-IDF C 应用程序运行，不依赖 LVGL，占用 flash 中的 `factory` OTA 分区槽，并提供可通过触摸操作的恢复菜单。

恢复应用只能通过主固件的**软件触发**方式进入（`[ESP444]FACTORY` 命令）。该开发板没有物理按键，因此没有自定义 bootloader 钩子。主固件在切换分区之前会备份 `otadata`，出厂应用在启动时会将其恢复。

它有四项核心职责：

1. **恢复 OTA 启动状态** —— 恢复主固件在切换到出厂分区之前写入的 `otadata` 备份。
2. **启动分区选择** —— 让操作者切换当前生效的 OTA 分区槽（`app0` / `app1`）并重启。
3. **固件刷写** —— 使用 ESP-IDF OTA API，将 `esp3dfw.bin` 从 SD 卡刷写到 `app0` 或 `app1`。
4. **UI 资源刷写** —— 擦除 `ui_resources.bin` 并将它从 SD 卡写入 `ui_resources` 数据分区。

---

## 目录

1. [模块在系统中的位置](#1-模块在系统中的位置)
2. [硬件背景](#2-硬件背景)
3. [模块架构](#3-模块架构)
4. [出厂应用（`Factory/main/`）](#4-工厂应用factorymain)
   - 4.1 [初始化流程](#41-初始化顺序)
   - 4.2 [OTA 备份恢复](#42-ota-备份恢复)
   - 4.3 [菜单系统](#43-菜单系统)
   - 4.4 [触摸导航](#44-触摸导航)
   - 4.5 [固件刷写操作](#45-固件刷写操作)
   - 4.6 [资源刷写操作](#46-资源刷写操作)
   - 4.7 [快照子系统（可选）](#47-快照子系统可选)
5. [图形层（`gfx.c`）](#5-图形层gfxc)
6. [外设驱动](#6-外设驱动)
   - 6.1 [触摸 — GT911（I2C）](#61-触摸--gt911i2c)
   - 6.2 [SD 卡（SPI）](#62-sd-卡spi)
   - 6.3 [按键](#63-按键)
   - 6.4 [蜂鸣器](#64-蜂鸣器)
   - 6.5 [旋转编码器](#65-旋转编码器)
   - 6.6 [日志开关（`factory_log.h`）](#66-日志开关factory_logh)
7. [CH422G IO 扩展器集成](#7-ch422g-io-扩展器集成)
8. [构建系统（`build_scripts/`）](#8-构建系统build_scripts)
9. [Flash 映射与 OTA 布局](#9-flash-映射与-ota-布局)
10. [数据流图](#10-数据流图)
11. [相关模块](#11-相关模块)

---

## 1. 模块在系统中的位置

本模块是 `esp32s3_8048_touch_lcd_7` 开发板目标的一个**子模块**，也是构成完整开发板软件包的三个子模块之一：

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>(板级根目录)"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>(本模块 - Factory/main/)"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>(components/bsp/)"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>(build_scripts/)"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

工厂应用与**主固件相互独立**。它位于 ESP32-S3 的 `factory` OTA 分区中，只能通过主固件发出的软件 `[ESP444]FACTORY` 触发进入（见 `esp444.cpp`）。该开发板没有自定义 bootloader 钩子——板上没有可在上电时按住的物理按键，因此 `CMakeLists.txt` 中 `ENABLE_CUSTOM_BOOT_LOADER` 为 `OFF`。

相比之下，某些开发板**确实**带有自定义 bootloader 钩子（例如 `pibot_pendant_v1_0`、`ESP32_S3_WROOM_CAM`），用户可以在上电时按住物理按键进入恢复模式——见 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

---

## 2. 硬件背景

| 特性 | 值 |
|---------|-------|
| SoC | ESP32-S3（双核 Xtensa LX7，240 MHz） |
| 显示屏面板 | 兼容 ST7262，800×480，16 位 RGB565 并行，7 英寸 |
| 逻辑画布 | **800×480 横屏**（原生，工厂应用中不旋转） |
| 触摸 IC | Goodix GT911（电容式，I2C 地址 0x5D 或 0x14） |
| IO 扩展器 | CH422G（I2C，与 GT911 共用总线）——SD 卡 CS 与背光 |
| 物理按键 | **无** —— `BUTTON_1/2/3_PIN` 均为 `GPIO_NUM_NC` |
| 旋转编码器 | **无** —— `ENCODER_A/B_PIN` 均为 `GPIO_NUM_NC` |
| 蜂鸣器 | **无** —— `BUZZER_PIN` 为 `GPIO_NUM_NC` |
| SD 卡 CS | **不是原始 GPIO** —— 通过 CH422G EXIO3 置为有效 |
| PSRAM | 有（仅主固件的 LVGL 缓冲区使用，工厂应用不使用） |

工厂应用以**原生 800×480 横屏方向**使用面板——未设置 `swap_xy` / `mirror` 标志，也无需区分物理/逻辑分辨率。这与某些在同系列手持控制器外壳中以旋转方式安装的开发板（例如 `esp32s3_bzm_tft35_gt911`）不同。

> **关于 GT911 坐标上报的说明：** 该开发板上的 GT911 自行上报的 `x_max` / `y_max` 值与物理 800×480 面板分辨率**不**匹配。原始坐标必须使用 `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()` 重新缩放——共享的 `touch_gt911` 驱动的内部标志不会自动处理这一步骤。详见 §6.1。

---

## 3. 模块架构

```mermaid
graph TB
    subgraph Factory["工厂应用程序 - Factory/main/"]
        main["main.c<br/>（app_main、菜单、操作）"]
        gfx["gfx.c<br/>（像素绘制、快照）"]
        touch["touch.c<br/>（GT911 轮询封装）"]
        sdcard["sdcard.c<br/>（SPI 挂载/卸载）"]
        buttons["buttons.c<br/>（GPIO 消抖，NC 时为空操作）"]
        buzzer["buzzer.c<br/>（软件时序蜂鸣，NC 时为空操作）"]
        encoder["encoder.c<br/>（PCNT 正交编码，NC 时为空操作）"]
        flog["factory_log.h<br/>（编译期日志开关）"]
    end

    subgraph SharedHW["共用硬件驱动"]
        gt911["touch_gt911<br/>（hardware/common/drivers/）"]
        bus_i2c["bus_i2c<br/>（hardware/common/drivers/）"]
        ch422g["io_ch422g<br/>(hardware/common/drivers/)"]
        st7262_drv["st7262<br/>(Factory/main/st7262.c)"]
        font["font12x24<br/>(Factory/main/)"]
    end

    subgraph ESP_IDF["ESP-IDF API"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd (RGB 面板)"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
    main --> ota
    main --> flash
```

---

## 4. 工厂应用（`Factory/main/`）

### 4.1 初始化顺序

`app_main()` 在进入主事件循环之前会执行以下启动顺序：

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["st7262_init()"]
    D --> E{初始化是否成功？}
    E -- 否 --> ABORT["abort()  （先延时 200ms 以清空 UART）"]
    E -- 是 --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()  （空操作：所有引脚均为 NC）"]
    G --> H["encoder_init()  （空操作：所有引脚均为 NC）"]
    H --> I["touch_init()  ← 启动 I2C 总线"]
    I --> J["io_ch422g_configure()  ← 使用同一 I2C 总线"]
    J --> K["buzzer_init()  （空操作：该引脚为 NC）"]
    K --> L["检测分区（has_app1？）"]
    L --> M["构建菜单项"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT?}
    P -- 是 --> Q["gpio_config GPIO0（BOOT 按钮）"]
    P -- 否 --> R
    Q --> R["主事件循环"]
```

**关键顺序约束：** `touch_init()` 会作为副作用初始化共享的 I2C 总线（`bus_i2c_init()`）。`io_ch422g_configure()` **必须位于** `touch_init()` 之后——它使用同一条 I2C 总线，如果在总线就绪之前调用就会失败。同样，`probe_sd_files()` 必须位于 `io_ch422g_configure()` 之后，后者通过 CH422G EXIO3 将 SD 卡 CS 永久拉低。

### 4.2 OTA 备份恢复

主固件（见 `esp444.cpp`）在把启动分区切换为 `factory` **之前**，会先把两个 OTA 数据项的备份写入一个预留的 4 KB 扇区。该备份位于 `OTADATA_BACKUP_OFFSET = 0xB000`，安全地处于 bootloader 结束位置与 `0xC000` 处的分区表之间。备份扇区内 `+0x40` 处的 32 位魔数（`0xAA55AA55`）用于标记一份有效备份。

`restore_otadata_from_backup()` 在 `app_main()` 的最开始运行，早于任何显示屏或外设的初始化。算法如下：

```mermaid
flowchart TD
    R1["读取 0xB000 + 0x40 处的魔数"] --> R2{magic == 0xAA55AA55？}
    R2 -- 否 --> R_SKIP["返回 false（无备份）"]
    R2 -- 是 --> R3["读取 2 个 32 字节的 OTA 条目<br/>地址 0xB000"]
    R3 --> R4{两个条目是否全为 0xFF？}
    R4 -- 是 --> CLEAR["goto clear_backup"]
    R4 -- 否 --> R5["擦除 OTADATA 扇区<br/>（0x10000 + 0x11000，各 4 KB）"]
    R5 --> R6["将非空条目写回<br/>OTADATA"]
    R6 --> CLEAR
    CLEAR["擦除备份扇区 0xB000<br/>（防止下次启动时重复恢复）"]
    CLEAR --> DONE["返回 true"]
```

> **需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`：** `esp_flash_erase_region(NULL, 0xB000, …)` 指向的地址低于 ESP-IDF 的第一个分区。ESP-IDF 的默认配置（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）会拒绝这一操作。工厂版 `sdkconfig` 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。这是有意为之——工厂应用是一个具有直接 flash 访问权限的特权恢复工具。

关于该机制的跨开发板设计，请参见 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。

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

| 操作 | 标签 | 描述 |
|--------|-------|-------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | 将启动分区设置为 `app0` 并重启 |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | 将启动分区设置为 `app1` 并重启（仅当 `app1` 存在时） |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | 将 `esp3dfw.bin` 从 SD 卡刷写到 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | 将 `esp3dfw.bin` 从 SD 卡刷写到 `app1`（仅当 `app1` 存在时） |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | 将 `ui_resources.bin` 从 SD 卡刷写到 `ui_resources` 分区 |

SD 卡在启动时进行探测（`probe_sd_files()`），并在任何刷写操作失败后重新探测。当在卡上检测到对应的 `.bin` 文件时，头部区域会显示 SD 指示标签 **FW**（绿色）和 **RES**（青色）。

菜单导航函数：

- `menu_select(index)` — 移动选中高亮，重绘旧项和新项，清除任何活动状态消息。
- `menu_move(direction)` — 循环回绕（`+1` / `-1`），调用 `menu_select`。
- `execute_selected_action()` — 派发当前高亮的操作。
- `show_status(msg, color)` — 在页脚区域显示一条临时状态消息。
- `clear_status()` — 清除状态并恢复 "Power off to cancel"。

800×480 横屏画布上的屏幕布局：

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

布局常量（800×480 横屏画布，font12x24）：

| 常量 | 值 | 作用 |
|----------|-------|------|
| `MENU_START_Y` | 94 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 34 | 每个菜单项行的高度 |
| `MENU_PAD_X` | 20 | 距边框的水平内边距 |
| `FONT_WIDTH` | 12 | 字形列宽（font12x24） |
| `FONT_HEIGHT` | 24 | 字形行高（font12x24） |
| `BTN_CIRCLE_R` | 30 | 虚拟按钮图标半径 |
| `BTN_HINT_H` | 69 | 虚拟按钮栏高度（2×30+9） |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | ↑ 按钮中心 X |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | ↓ 按钮中心 X |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | ✓ 按钮中心 X |

### 4.4 触摸导航

所有物理输入引脚均为 `GPIO_NUM_NC`——导航完全由触摸驱动。屏幕底部绘制了三个**虚拟按钮区域**，以圆形轮廓图标呈现。有效触摸目标由图标中心之间的中点确定：

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

使用中间点作为边界，而不是把 800 px 屏幕宽度等分为三份，这一点至关重要：图标集中在屏幕中央 200 px 的带状区域内。如果采用三等分列（0–267、267–534、534–800），则 BTN_1（x=300）和 BTN_3（x=500）都会被映射到同一个中间列。

主循环中的触摸输入使用边沿检测（`touch_was_pressed` 标志），只在按下的前沿触发：

```mermaid
sequenceDiagram
    participant ML as 主循环
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / 蜂鸣器
    participant Dispatch as dispatch_button()

    ML->>Touch: 轮询（非阻塞）
    Touch-->>ML: pressed=true、x、y（新的按下沿）
    ML->>HitTest: 命中测试（x, y）
    HitTest-->>ML: vbtn（BTN_1/2/3）
    ML->>GFX: draw_button_hint_pressed(vbtn)  [紫色]
    ML->>GFX: buzzer_beep_short()  [空操作：引脚 NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [恢复常规颜色]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` 是物理输入和虚拟输入唯一的统一处理函数：

| 按钮 | 操作 |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — 向上滚动 |
| `BTN_2` | `menu_move(+1)` — 向下滚动 |
| `BTN_3` | `execute_selected_action()` — 确认 |

编码器在每次循环迭代中也会被轮询：顺时针（CW）旋转 → `menu_move(-1)`，逆时针（CCW）→ `menu_move(+1)`。在该开发板上编码器为 NC，因此 `encoder_read()` 始终返回 0。

### 4.5 固件刷写操作

`action_sd_update(target_label)` 使用标准 ESP-IDF OTA API，将 `esp3dfw.bin` 从 SD 卡刷写到指定的 OTA 分区：

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{找到了吗？}
    C -- 否 --> ERR1["show_status：未找到分区！"]
    C -- 是 --> D["sdcard_mount()"]
    D --> E{正常吗？}
    E -- 否 --> ERR2["show_status：没有 SD 卡！"]
    E -- 是 --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{文件存在吗？}
    G -- 否 --> ERR3["show_status：SD 上没有 esp3dfw.bin！"]
    G -- 是 --> H["fseek SEEK_END → fw_size，校验"]
    H --> I{0 < size ≤ part.size？}
    I -- 否 --> ERR4["show_status：固件大小无效！"]
    I -- 是 --> J["draw_flashing_screen()<br/>s_flash_title = '正在刷写固件...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{OK？}
    L -- 否 --> ERR5["show_status：OTA 开始失败！"]
    L -- 是 --> M["读写循环（栈上的 buf[1024]）<br/>每变化 1% 调用 draw_progress()"]
    M --> N{所有分块都正常吗？}
    N -- 错误 --> FAIL["ok=false，break"]
    N -- 完成 --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["重命名 esp3dfw.bin → esp3dfw.ok"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, 'Success! Rebooting...')"]
    S --> T["vTaskDelay 2 秒 → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>重命名 → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 秒<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 资源刷写操作

`action_sd_update_res()` 将 SD 卡中的 `ui_resources.bin` 写入 `ui_resources` 数据分区。它使用 `esp_partition_erase_range` + `esp_partition_write`（直接调用分区 API）而非 OTA API，因为 `ui_resources` 是原始数据分区，不是 OTA 应用槽位。

刷写前会读取并记录由 `generate_resources.py` 生成的 16 字节构建头（`"ESP3"` + 12 字符变体字符串）。这样可以尽早发现变体不匹配的问题（固件类型或传输方式错误）。无论是否匹配，刷写都会继续——操作者应事先自行核实该二进制文件。

刷写完成后，文件会被重命名为 `ui_resources.ok`（成功）或 `ui_resources.bad`（失败），与固件刷写的约定保持一致。

### 4.7 快照子系统（可选）

如果在编译时定义了 `ENABLE_SNAPSHOT`，那么按下 `GPIO0`（ESP32-S3 的 BOOT 按键，开发模块上始终物理存在）会触发一次完整的屏幕截图并保存到 SD 卡。

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{GPIO0 为低电平？}
    B -- 否 --> SKIP["立即返回（非阻塞）"]
    B -- 是 --> C["vTaskDelay 50 ms 消抖"]
    C --> D{仍为低电平？}
    D -- 否 --> SKIP
    D -- 是 --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>（在 SD 上扫描 snap000..snap999.raw）"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash？}
    I -- 是 --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- 否 --> K["draw_menu() + show_status() 如果处于活动状态"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["等待 GPIO0 释放 + 50 毫秒去抖"]
```

调用 `snapshot_check()` 的时机：
- 每次主循环迭代一次（菜单状态）
- 每次刷写动作开始时一次（进度循环之前）
- 刷写循环内进度百分比每次变化时一次（`s_snap_in_flash = true`）
- `draw_result()` 之后一次（最终状态）

所有支持该功能的开发板，其原始文件格式都完全相同：

```
Offset    Size    Content
0x0000    4       SCREEN_WIDTH  (uint32_t, little-endian)
0x0004    4       SCREEN_HEIGHT (uint32_t, little-endian)
0x0008    W×H×2  RGB565 pixels, row-major, native endian
```

对于本开发板：`8 + 800 × 480 × 2 = 768 008` 字节/快照。

> 使用 `tools/images_converter/raw2png.py` 将 `.raw` 文件转换为 PNG。同级开发板（`esp32s3_8048s070c`、`pibot_pendant_v1_0`）使用的配套工具 `snap2png.py` 目前未随本开发板的 `Factory/tools/` 目录一起提供，但它接受相同的文件格式。

---

## 5. 图形层（`gfx.c`）

GFX 层是一个轻量级、无状态的绘图 API，它只操作单个 `uint16_t line_buf[SCREEN_WIDTH]` 静态缓冲区（在 800 px 宽度下为 1600 字节）。所有绘图都逐行完成，以尽量减少内存受限的 ESP32-S3 上的栈和堆占用。不存在内存帧缓冲区。

```mermaid
graph LR
    caller["main.c<br/>draw_* 函数"]
    gfx_api["gfx.c API<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  内部封装"]
    st7262_flush["st7262_flush()<br/>（RGB 并行 → 面板）"]
    snap_write["snap_write()<br/>（SD 卡像素写入器）"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"仅 ENABLE_SNAPSHOT<br/>（s_snap_file != NULL）"| snap_write
```

所有像素数据在传输前都会进行字节序交换（RGB 并行接口要求大端 RGB565）。`snap_write()` 在写入 SD 卡快照文件时会将字节交换回本机 RGB565 格式，并为每一行定位到正确的文件偏移。

**GFX API 摘要：**

| 函数 | 描述 |
|----------|-------------|
| `gfx_init()` | 空操作（预留钩子 —— 快照为按需生成） |
| `gfx_clear(color)` | 用单一颜色逐行填充整个屏幕 |
| `gfx_hline(x, y, w, color)` | 水平线，裁剪到屏幕边界内 |
| `gfx_vline(x, y, h, color)` | 垂直线（每行单像素刷新） |
| `gfx_rect(x, y, w, h, color)` | 轮廓矩形（四次调用水平/垂直线） |
| `gfx_fill_rect(x, y, w, h, color)` | 填充矩形，每行一条线 |
| `gfx_draw_char(x, y, c, fg, bg)` | 来自 `font12x24` 的 12×24 位图字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 通过重复调用 `gfx_draw_char` 绘制字符串；到达屏幕边缘时停止 |
| `gfx_snapshot_begin(filepath)` | 打开 `.raw` 文件，写入 8 字节头部，并预填充为黑色 |
| `gfx_snapshot_end()` | 刷新并关闭快照文件 |
| `gfx_snapshot_is_capturing()` | 在捕获进行中返回 `true` |

菜单系统绘制的辅助图标（圆形轮廓、上/下箭头、对勾）全部由 `gfx_hline` 调用组合而成，并按 800×480 画布上 30 px 的圆形半径进行缩放。

---

## 6. 外设驱动

### 6.1 触摸 — GT911（I2C）

`touch.c` 是对共享组件 `hardware/common/drivers/touch_gt911` 的一层薄封装 —— 与主固件 BSP 使用的是同一个驱动。此处没有重新实现；共享驱动负责处理 I2C 通信，并在内部应用来自 `hw_config.h` 的 `swap_xy` / `invert_x` / `invert_y` 标志。

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**在此开发板上，坐标重新缩放是显式且必需的。** GT911 自行上报的 `x_max` / `y_max` 值与物理 800×480 面板分辨率不匹配（在真实硬件上实测约为 468×253）。`touch_read()` 应用了：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

这将 GT911 的原始坐标映射到完整的 800×480 逻辑画布。BSP（`board_init.c`）在其 `touch_read_cb` 中应用了相同的重新缩放。在使用相同 GT911 驱动且硬件配置正确的同级开发板（例如 `esp32s3_4827s043c`）上，无需此步骤。

`touch_init()` 会作为副作用启动 I2C 总线（使用 `TOUCH_I2C_PORT_IDX`、`TOUCH_I2C_SDA_PIN=8`、`TOUCH_I2C_SCL_PIN=9`、`TOUCH_I2C_FREQ_HZ=400000` 调用 `bus_i2c_init()`）。CH422G IO 扩展器使用同一条 I2C 总线，这就是为什么 `io_ch422g_configure()` 必须在 `touch_init()` **之后**调用。

### 6.2 SD 卡（SPI）

`sdcard.c` 通过 `esp_vfs_fat_sdspi_mount()` 使用 `SPI2_HOST` 将 SD 卡挂载到 `/sdcard`。

**在此开发板上，SD_CS 不是原始 GPIO。** `hw_config.h` 将 `SD_CS` 定义为 `GPIO_NUM_NC`——SPI 主机不驱动 CS 引脚。取而代之的是，CH422G IO 扩展器通过 EXIO3 永久将 SD 卡 CS 拉低（由 `app_main` 中的 `io_ch422g_configure()` 初始化一次）。由于此 SPI 总线上没有其他设备，因此无需在每次事务时切换 CS。

在 `sdcard_unmount()` 之后，SPI 总线**从不被释放**，以避免干扰同一 ESP32-S3 子系统上显示屏的并行 RGB 总线。`spi_bus_inited` 标志用于保护首次初始化。

SD 卡根目录下的预期文件：

| 文件名 | 作用 | 刷写后重命名 |
|----------|------|-------------------|
| `esp3dfw.bin` | 主固件二进制文件 | → `esp3dfw.ok`（成功）/ `esp3dfw.bad`（失败） |
| `ui_resources.bin` | UI 资源分区镜像 | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 按键

`buttons.c` 实现了带 50 ms 去抖的 GPIO 轮询。在此开发板上，三个按键引脚（`BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）均为 `GPIO_NUM_NC`。`buttons_init()` 通过内部的 `pin_bit()` 辅助函数（它对无效引脚通过 `GPIO_IS_VALID_GPIO()` 返回 0）计算出为零的 `pin_mask`，并完全跳过 `gpio_config()`。`button_wait_press(timeout_ms)` 在超时时始终返回 `BTN_NONE`。

### 6.4 蜂鸣器

`buzzer.c` 采用位模拟（bit-bang）方式生成 2700 Hz 方波，持续 40 ms，通过 `buzzer_beep_short()` 发出一声短促的提示音。在该开发板上 `BUZZER_PIN == GPIO_NUM_NC`；`buzzer_init()` 和 `buzzer_beep_short()` 在通过 `GPIO_IS_VALID_GPIO()` 检查后都会立即返回。`main.c` 中的调用点（触摸按压反馈）**没有**做条件判断——无论开发板是否具备蜂鸣器，这些调用都是正确的。

### 6.5 旋转编码器

`encoder.c` 使用 ESP32-S3 的 PCNT 外设进行正交解码（4 个脉冲/档位，1000 ns 毛刺滤波）。`encoder_init()` 会检查 `ENCODER_A_PIN` 和 `ENCODER_B_PIN` 的 `GPIO_IS_VALID_GPIO()`——两者均为 `GPIO_NUM_NC`——并立即返回 `ESP_OK`，不触碰 PCNT。当 `s_initialized == false` 时，`encoder_read()` 返回 `0`。主循环大约每 100 ms 轮询一次（由 `button_wait_press(100)` 控制），但在该开发板上不会收到任何事件。

### 6.6 日志开关（`factory_log.h`）

factory 应用使用一个编译期的日志开关，独立于主 sdkconfig 的日志级别：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 设置。警告（`ESP_LOGW`）和错误（`ESP_LOGE`）始终处于启用状态。

`factory_log_silence_sd_stack()` —— `app_main()` 中的首次调用 —— 通过 `esp_log_level_set()` 抑制来自 `sdmmc`、`vfs_fat_sdmmc`、`sdspi`、`fatfs` 以及相关 ESP-IDF 标签的运行时日志。早期启动阶段的 IDF 消息（在 `app_main()` 之前发出）则由 `cmake/targets.cmake` 在 `ENABLE_FACTORY_DEBUG_LOG` 为 OFF 时所应用的生产环境 `sdkconfig` 覆盖层单独静默处理。

---

## 7. CH422G IO 扩展器集成

CH422G 是一款 I2C IO 扩展器，在此开发板上提供 SD 卡片选和显示屏背光控制。工厂应用在 `app_main()` 中初始化它一次，时机紧跟在 `touch_init()` 启动 I2C 总线之后：

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

`initial_output` 值 `0x2E & ~(1 << 3)` 与主固件的 `board_init.c` 中使用的值相同。**这两个值必须保持一致** —— 如果工厂应用中使用不同的值，可能会使 CH422G 处于主固件在工厂应用重启后未预期的状态，从而可能破坏 SD 访问。

`CH422G_INITIAL_OUTPUT` 位映射（EXIO3 = SD_CS）：

| 位 | EXIO | 作用 | 值 |
|-----|------|------|-------|
| 3 | EXIO3 | SD 卡 CS（低电平有效） | **0**（有效 = 选中 CS） |
| 其他 | — | 厂商默认 / 其他外设 | 来自 `0x2E` |

在整个工厂应用的生命周期中，SD 卡 CS 始终保持有效状态 —— 不存在逐次事务的翻转，因为同一条总线上没有其他 SPI 设备。

有关 CH422G 驱动 API（`io_ch422g_configure`、`io_ch422g_write_output_pins`），请参见 [io_expanders.md](io_expanders.md)。

---

## 8. 构建系统（`build_scripts/`）

构建脚本负责编排该开发板固件各个变体的所有 ESP-IDF 构建。它们是 `idf.py` 的 Python 封装，用于注入各个变体的 CMake 参数。

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["解析 argv<br/>（变体名称、--clean、--check）"]
    parse --> lookup["在<br/>VARIANTS | FACTORY_VARIANTS 字典中查找名称<br/>（variants.py）"]
    lookup --> dispatch{--check 标志？}
    dispatch -- 是 --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- 否 --> build_variant["build_variant(config)<br/>（common.py）"]

    build_variant --> clean{--clean 标志？}
    clean -- 是 --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- 否 --> gen_res["generate_resources()<br/>（ui_resources 分区二进制文件）"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`variants.py` 中的 `make_variant_args()` 从 `DEFAULT_OFF_CMAKE_ARGS`（默认禁用所有功能）以及各变体特有的功能标志（例如 `ENABLE_SNAPSHOT`、`ENABLE_FACTORY_DEBUG_LOG` 或传输方式选择标志）构建 CMake `-D` 标志列表。

factory 变体的关键 CMake 标志：

| 标志 | 值 | 作用 |
|------|-------|--------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | 无引导程序钩子 —— 开发板没有物理按键 |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF（默认） | 启用时开启 `FACTORY_LOGD` |
| `ENABLE_SNAPSHOT` | OFF（默认） | 启用时开启 GPIO0 快照触发 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y（sdkconfig） | OTA 备份恢复所需 |

---

## 9. Flash 映射与 OTA 布局

factory 应用与主固件共用同一份 Flash 映射。关键地址：

| 区域 | 偏移 | 说明 |
|--------|--------|-------|
| 引导程序 | `0x0000` | 标准 IDF 引导程序 —— 无自定义钩子 |
| OTA 数据备份 | `0xB000` | 由主固件在切换到 factory 之前写入 |
| 分区表 | `0xC000` | 标准 IDF 分区表 |
| NVS | `0xD000` | 第一个分区 |
| OTA 数据（`otadata`） | `0x10000` | 两个 4 KB 扇区（条目位于 `+0x0000` 和 `+0x1000`） |
| `factory` 分区 | 按分区表 | 此恢复应用 |
| `app0` 分区 | 按分区表 | 主固件的主要 OTA 槽位 |
| `app1` 分区 | 按分区表 | 次要槽位（如存在） |
| `ui_resources` | 按分区表 | 用于 UI 图片、字体和主题的原始数据分区 |

位于 `0xB000` 的 OTA 备份扇区满足所有约束条件：
- 位于引导程序结束之后
- 位于分区表（`0xC000`）之前
- 不与任何分区重叠（NVS 从 `0xD000` 开始）
- 4 KB 对齐

> **移植说明：** 如果引导程序大小发生变化（例如在派生开发板上启用自定义引导程序时），必须重新计算 `OTADATA_BACKUP_OFFSET`，并在 `Factory/main/main.c`（factory 应用）和 `esp444.cpp`（主固件）中**完全一致地**应用新值。

---

## 10. 数据流图

### 恢复流程的总体进入与退出流程

```mermaid
flowchart TD
    MFW["主固件<br/>（从 app0 或 app1 运行）"]
    ESP444["用户发送 ESP444 FACTORY 命令"]
    Backup["主固件：备份 otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["Factory App 启动（本模块）"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["显示恢复菜单"]

    UserBoot["用户选择：启动 appX"]
    UserFlash["用户选择：SD → appX"]
    UserRes["用户选择：SD → 资源"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>（ui_resources 分区）<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### SD 固件更新数据流

```mermaid
flowchart LR
    SD["SD 卡<br/>（SPI2_HOST，CS 经 CH422G）"] -->|"fread 按 1 KB 分块读取<br/>buf[1024] 位于栈上"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["NOR Flash<br/>app0 / app1 分区"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata 已更新"]
    OTA -->|"esp_restart()"| Boot["下次启动：更新后的固件"]
```

### I2C 总线共享

```mermaid
flowchart LR
    I2C["I2C 总线 0<br/>SDA=GPIO8, SCL=GPIO9<br/>400 kHz"]
    GT911["GT911 触摸<br/>0x5D 或 0x14"]
    CH422G_HW["CH422G IO 扩展器<br/>（SD_CS + 背光）"]

    I2C --> GT911
    I2C --> CH422G_HW
```

两个设备共享 I2C 总线 0。工厂应用只初始化一次总线（`touch_init()` → `bus_i2c_init()`），然后依次配置两个设备。在工厂应用运行期间，总线不会被拆除。

---

## 11. 相关模块

| 模块 | 关系 |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | 该开发板上主固件使用的 BSP —— 相同的 ST7262、GT911 和 CH422G 硬件；参见 §8–9 了解主固件的 VSYNC 同步与 FS 像素时钟补丁，工厂应用并不需要它们 |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | 上级开发板模块概述 |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | 最接近的姊妹开发板 —— 相同的 800×480 RGB 屏幕、相同的 CH422G SD_CS 模式；工厂应用结构几乎完全相同 |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | 姊妹工厂应用 —— 相同的菜单/操作结构；480×272 RGB 屏幕，无 GT911 重缩放，无 CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 本模块所源自的参考实现；增加了 ILI9341 SPI 显示屏和自定义引导加载程序钩子 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自定义引导加载程序钩子（长按按键进入工厂模式）—— 该开发板未使用 |
| [factory_app.md](factory_app.md) | 跨开发板的工厂应用概述与共用模式 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | OTA 备份/恢复机制设计 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | 各开发板共用的 SD 刷写操作设计 |
| [factory_graphics.md](factory_graphics.md) | GFX 库与快照捕获设计 |
| [factory_touch.md](factory_touch.md) | 触摸驱动封装模式与 GT911 相关细节 |
| [factory_logging.md](factory_logging.md) | `factory_log.h` 日志开关设计 |
| [io_expanders.md](io_expanders.md) | CH422G 与 TCA9554 IO 扩展器驱动参考 |
| [touch_controllers.md](touch_controllers.md) | GT911 及其他触摸控制器硬件驱动 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | 共用的 RGB 并行显示屏驱动架构 |
