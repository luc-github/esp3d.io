---
title: "esp32s3_bzm_tft35_gt911_factory_app_recovery"
---

# esp32s3_bzm_tft35_gt911_factory_app_recovery

**ESP32-S3 BZM TFT35 GT911** 开发板的恢复分区应用程序 —— 一块 320×480 竖屏面板，配备 GT911 电容触摸屏。本模块包含核心的恢复逻辑（`main.c`）以及编译期的调试日志开关（`factory_log.h`）。它是 [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) 的四个子模块之一。

恢复应用程序提供了一个可通过触摸导航的菜单，使操作员能够：
- 直接启动进入 **app0** 或 **app1**
- 从 SD 卡将新的固件镜像（`esp3dfw.bin`）刷写到 **app0** 或 **app1**
- 从 SD 卡将新的 UI 资源（`ui_resources.bin`）烧录到 **ui_resources** 分区

由于该开发板没有物理按键或编码器，导航完全通过渲染在屏幕底部栏中的三个大型**虚拟触摸区域**（↑ / ↓ / ✓）完成。

---

## 目录

1. [模块架构](#1-模块架构)
2. [硬件环境](#2-硬件上下文)
3. [入口点与启动流程](#3-入口点与启动流程)
4. [OTA 备份与恢复机制](#4-ota-备份与恢复机制)
5. [菜单系统](#5-菜单系统)
6. [UI 布局与渲染](#6-ui-布局与渲染)
7. [输入处理](#7-输入处理)
8. [SD 卡更新流程](#8-sd-卡更新流程)
9. [快照功能（调试）](#9-快照功能调试)
10. [日志系统](#10-日志系统)
11. [关键常量与配置](#11-关键常量与配置)
12. [组件依赖关系图](#12-组件依赖关系图)

---

## 1. 模块架构

本恢复模块是应用层的编排器。它依赖三个同级模块，以及共享的 ESP-IDF API：

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app["esp32s3_bzm_tft35_gt911_factory_app（父级）"]
        RECOVERY["esp32s3_bzm_tft35_gt911_factory_app_recovery\n(main.c + factory_log.h)\n← 本模块"]
        DISPLAY["esp32s3_bzm_tft35_gt911_factory_app_display\n(st7796.c + gfx.c)"]
        INPUT["esp32s3_bzm_tft35_gt911_factory_app_input\n(buttons.c + encoder.c\n + touch.c / touch.h)"]
        TOOLS["esp32s3_bzm_tft35_gt911_factory_app_flash_tools\n(flash_all.py + flash_factory.py)"]
    end

    RECOVERY -->|"st7796_init/backlight/flush\ngfx_init/draw_*/gfx_snapshot_*"| DISPLAY
    RECOVERY -->|"buttons_init / button_wait_press\nencoder_init / encoder_read\ntouch_init / touch_read"| INPUT
    RECOVERY -->|"sdcard_mount / sdcard_unmount\nesp_ota_* / esp_flash_*\nesp_partition_*"| ESPIDF["ESP-IDF OTA 与 Flash API"]
    TOOLS -->|"通过 USB/UART\n烧录工厂镜像"| RECOVERY
```

### 子模块职责

| 模块 | 文件 | 职责 |
|---|---|---|
| **recovery**（本模块） | `main.c`、`factory_log.h` | 应用入口、菜单逻辑、OTA 备份/恢复、SD 刷写、触摸虚拟按键 |
| **display** | `st7796.c`、`gfx.c` | ST7796 SPI 初始化、像素渲染、快照捕获 |
| **input** | `buttons.c`、`encoder.c`、`touch.c`、`touch.h` | 物理按键（空操作）、正交编码器（空操作）、GT911 电容触摸 |
| **flash_tools** | `flash_all.py`、`flash_factory.py` | PC 端脚本，用于通过 USB 刷写 factory 分区 |

> 有关同级模块的详细信息，请参阅 [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) 和 [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)。

---

## 2. 硬件上下文

| 特性 | 详情 |
|---|---|
| SoC | ESP32-S3 |
| 显示屏 | 3.5″ TFT，320×480 像素，竖屏 |
| 显示控制器 | ST7796，通过 SPI |
| 触摸控制器 | GT911 电容式多点触摸（I2C） |
| 物理按键 | **无** —— 全部为 `BUTTON_n_PIN = GPIO_NUM_NC` |
| 旋转编码器 | **无** —— `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鸣器 | 初始化中存在；引脚可能为 NC |
| SD 卡 | 通过 `sdcard.c` 接入的 SPI microSD 卡 |
| 屏幕坐标 | 原点位于左上角；通过 `SCREEN_ROTATION` MADCTL 字节进行旋转 |

**关键影响：** 该开发板的全部用户交互路径都通过 GT911 触摸层实现。`buttons_init()` 和 `encoder_init()` 仍会被调用，以保持跨开发板的代码兼容性，但当引脚为 `GPIO_NUM_NC` 时，两者都会静默跳过 GPIO 配置。

**布局缩放：** factory 应用的布局相对 240×320 参考开发板（pibot_pendant_v1_0 / esp32_2432s028r）按 **×4/3** 缩放。例如：
- 字体大小：8×16 → 11×21 像素
- 按钮圆半径：20 → 27 像素
- 菜单项高度：30 → 40 像素

---

## 3. 入口点与启动流程

recovery 应用存储在 **factory** OTA 分区中，由主固件通过 `[ESP444]FACTORY` 命令（`esp444.cpp`）启动。与其他开发板不同，该开发板**没有自定义引导加载程序钩子**（上电时没有需要按住的物理按键）。其 `CMakeLists.txt` 中未设置 `ENABLE_CUSTOM_BOOT_LOADER` 标志。

```mermaid
sequenceDiagram
    participant MainFW as 主固件
    participant ESP444 as esp444.cpp
    participant Boot as ESP-IDF 引导程序
    participant Recovery as app_main()

    MainFW->>ESP444: [ESP444]FACTORY 命令
    ESP444->>ESP444: 将 otadata 备份写入 0xB000
    ESP444->>Boot: esp_ota_set_boot_partition("factory")
    ESP444->>Boot: esp_restart()
    Boot->>Recovery: 启动 factory 分区
    Recovery->>Recovery: factory_log_silence_sd_stack()
    Recovery->>Recovery: restore_otadata_from_backup()
    Recovery->>Recovery: st7796_init() + st7796_backlight(true)
    Recovery->>Recovery: gfx_init()
    Recovery->>Recovery: buttons_init() [在此板上为空操作]
    Recovery->>Recovery: encoder_init() [在此板上为空操作]
    Recovery->>Recovery: touch_init() [通过 I2C 的 GT911]
    Recovery->>Recovery: buzzer_init()
    Recovery->>Recovery: 检测 app0 / app1 分区
    Recovery->>Recovery: probe_sd_files()
    Recovery->>Recovery: draw_menu()
    Recovery->>Recovery: 进入主事件循环
```

### `app_main()` 逐步说明

1. **关闭 SD 日志噪音** — 在任何 SD 挂载操作之前调用 `factory_log_silence_sd_stack()`。
2. **恢复 otadata** — 调用 `restore_otadata_from_backup()` 还原原始的启动分区元数据。这确保了在恢复应用内断电重启后会回到正确的 OTA 槽位，而不是出厂分区。
3. **显示初始化** — `st7796_init()` 配置 SPI 总线，向 ST7796 控制器发送 MADCTL / 像素格式 / gamma 初始化序列，然后 `st7796_backlight(true)` 开启背光。失败时中止（在 `abort()` 之前延时 200 ms 以刷新 UART）。
4. **GFX 初始化** — `gfx_init()`（轻量级；文件状态快照按需生成）。
5. **外设初始化** — 按键、编码器、触摸、蜂鸣器 —— 若引脚为 `GPIO_NUM_NC`，则全部安全地空操作。
6. **分区查找** — `esp_partition_find_first()` 检查是否存在 `app1`；设置 `has_app1`。
7. **菜单构建** — 构建 `menu_items[]` 数组：始终包含 `Boot app0`、`SD→app0`、`SD→resources`；存在时再添加 `app1` 变体。
8. **SD 探测** — `probe_sd_files()` 挂载/卸载 SD 卡，以检查 `esp3dfw.bin` 和 `ui_resources.bin`。
9. **绘制菜单** — `draw_menu()` 渲染整个屏幕。
10. **主循环** — 轮询编码器、按键（通过 `button_wait_press(100 ms)`）和触摸；分发给 `dispatch_button()` 处理。

---

## 4. OTA 备份与恢复机制

### 背景

当主固件执行 `[ESP444]FACTORY` 时，它会：
1. 将两条活动的 OTA 数据条目（各 32 字节）写入**位于 flash 偏移 `0xB000` 的备份扇区**。
2. 在 `backup_offset + 0x40` 处写入魔数 `0xAA55AA55`。
3. 调用 `esp_ota_set_boot_partition("factory")` 并重启。

恢复应用在**启动时**、在任何用户交互之前恢复该备份，以便：
- 在恢复过程中或恢复之后**断电重启**，都会重新引导回原始的 OTA 分区。
- 从恢复菜单中显式引导 app0/app1 时，会在重启前再次调用 `esp_ota_set_boot_partition()` —— 这是一项独立的、有意为之的操作。

### Flash 布局约束

```
0x0000  Bootloader
  ...
0xB000  ← OTADATA_BACKUP_OFFSET (must sit in this gap, 4 KB-aligned)
  ...
0xC000  Partition table (CONFIG_PARTITION_TABLE_OFFSET)
0xD000  NVS partition (first app partition)
  ...
0x10000 OTA data (OTADATA_OFFSET) — two consecutive 4 KB sectors
```

> **警告：** `esp_flash_erase_region(NULL, OTADATA_BACKUP_OFFSET, ...)` 指向的地址低于第一个分区。ESP-IDF 默认会中止此操作（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。工厂版 `sdkconfig` **必须**设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。这是有意为之的——工厂应用程序是一个特权恢复工具，它直接管理闪存。

> **移植说明：** 在适配到其他开发板时，请针对其分区布局重新计算 `OTADATA_BACKUP_OFFSET`，并用相同的值同时更新本文件和主固件的 `esp444.cpp`。

### `restore_otadata_from_backup()` 流程

```mermaid
flowchart TD
    A([开始 restore_otadata_from_backup]) --> B{读取魔数\n位于 0xB000 + 0x40}
    B -- "≠ 0xAA55AA55\n或读取错误" --> C[返回 false\n无备份]
    B -- "== 0xAA55AA55" --> D[从 0xB000 读取\n2 个 32 字节 OTA 条目]
    D --> E{两个条目\n是否全为 0xFF？}
    E -- 是 --> F[跳过恢复\n跳转到 clear_backup]
    E -- 否 --> G[擦除两个 otadata 扇区\n0x10000 和 0x11000]
    G --> H[写回非空条目]
    H --> F
    F --> I[擦除备份扇区 0xB000]
    I --> J([返回 true])
```

---

## 5. 菜单系统

### 数据结构

```c
typedef struct {
    const char *label;      // Display string
    menu_action_t action;   // One of MENU_ACTION_*
    uint16_t color;         // Foreground text color when not selected
} menu_item_t;
```

`menu_action_t` 取值：

| 常量 | 触发的动作 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | `action_boot_partition("app0")` |
| `MENU_ACTION_BOOT_APP1` | `action_boot_partition("app1")` |
| `MENU_ACTION_SD_UPDATE_APP0` | `action_sd_update("app0")` |
| `MENU_ACTION_SD_UPDATE_APP1` | `action_sd_update("app1")` |
| `MENU_ACTION_SD_UPDATE_RES` | `action_sd_update_res()` |

### 状态与导航

```mermaid
stateDiagram-v2
    [*] --> MenuIdle : draw_menu()

    MenuIdle --> MenuIdle : BTN_1 / 编码器 顺时针\nmenu_move(-1)
    MenuIdle --> MenuIdle : BTN_2 / 编码器 逆时针\nmenu_move(+1)
    MenuIdle --> ActionRunning : BTN_3 / 触摸 OK\nexecute_selected_action()

    ActionRunning --> BootAction : BOOT_APP0 / BOOT_APP1
    ActionRunning --> SDUpdate : SD_UPDATE_APP0 / SD_UPDATE_APP1
    ActionRunning --> ResUpdate : SD_UPDATE_RES

    BootAction --> [*] : esp_restart()
    BootAction --> MenuIdle : 未找到分区\ndraw_menu() + show_status()

    SDUpdate --> [*] : 烧写成功 → esp_restart()
    SDUpdate --> MenuIdle : 烧写失败 → draw_menu()

    ResUpdate --> [*] : 烧写成功 → esp_restart()
    ResUpdate --> MenuIdle : 烧写失败 → draw_menu()
```

### 导航函数

| 函数 | 行为 |
|---|---|
| `menu_move(direction)` | 以循环方式调整 `menu_selected`；清除任何状态消息；重绘旧项与新项 |
| `menu_select(index)` | 设置 `menu_selected`；若已设置状态则清除；仅重绘旧项与新项（局部更新） |
| `execute_selected_action()` | 根据 `menu_items[menu_selected].action` 通过 `switch` 分派到相应的动作函数 |
| `dispatch_button(btn)` | 将 BTN_1 映射为上、BTN_2 映射为下、BTN_3 映射为执行；物理按键与触摸事件的统一入口 |

---

## 6. UI 布局与渲染

### 屏幕区域映射（320×480）

```
┌────────────────────────────────┐  y=0
│        Double border (2 px)    │
│   "Recovery <version>"         │  y=13
│────────────────────────────────│  y=40  (separator)
│   "Active: <ota_label>"        │  y=53
│   "SD: FW RES"  (indicators)   │  y=81
│────────────────────────────────│  y=104 (separator)
│                                │
│   Menu item 0  (highlighted)   │  y=111
│   Menu item 1                  │  y=151
│   Menu item 2                  │  y=191
│   Menu item 3                  │  y=231
│   Menu item 4                  │  y=271
│                                │
│────────────────────────────────│  STATUS_Y - 7
│   Status / "Power off..."      │  STATUS_Y
│────────────────────────────────│  BTN_HINT_BASE_Y
│  [↑ BTN_1]  [↓ BTN_2]  [✓ BTN_3]│  circle cy = BTN_HINT_CY
└────────────────────────────────┘  y=480
```

`STATUS_Y = SCREEN_HEIGHT - 33 - BTN_HINT_H`

`BTN_HINT_H = 2×27 + 9 = 63 px`

### 渲染函数

| 函数 | 绘制内容 |
|---|---|
| `draw_header()` | 清屏、双边框、标题字符串、y=40 处的分隔线 |
| `draw_menu()` | 整屏：页眉 + 当前 OTA 标签 + SD 指示器 + 全部菜单项 + 页脚 + 按钮提示 |
| `draw_menu_item(index)` | 单个菜单项：填充背景、可选的高亮框、标签文本 |
| `draw_sd_indicators()` | "SD: FW RES"，各标记使用不同颜色（FW=绿色，RES=青色） |
| `draw_footer_zone()` | 当前状态消息，未设置状态时显示灰色的 "Power off to cancel" |
| `draw_button_hints()` | 灰色分隔线 + 三个带图标的圆形虚拟按钮 |
| `draw_button_hint_at(cx, cy, btn, color)` | 双轮廓圆形 + 方向箭头或对勾图标 |
| `draw_button_hint_pressed(btn)` | 以紫色重绘该按钮提示，用于按下时的瞬时反馈 |
| `draw_flashing_screen()` | 页眉 + "Flashing…" 标题 + "Do NOT power off!" 警告 |
| `draw_progress(percent)` | 绿色填充的描边进度条 + 百分比文本 |
| `draw_result(success, msg)` | "Success! Rebooting…"（绿色）或 "FAILED! Power cycle."（红色） |
| `show_status(msg, color)` | 更新 `last_status_msg` / `last_status_color` 并重绘页脚 |
| `clear_status()` | 清除 `last_status_msg` 并重绘页脚 |

### 图标绘制

图标通过原始 `gfx_hline()` 调用绘制——不使用任何字体或图片资源，因此工厂应用完全自包含，不依赖 `ui_resources` 分区：

| 按钮 | 图标 | 构造方式 |
|---|---|---|
| BTN_1 (↑) | 上箭头 | 7 行逐渐变宽的三角形箭头 + 10 行 7 px 宽的箭杆 |
| BTN_2 (↓) | 下箭头 | 10 行箭杆 + 7 行逐渐变窄的三角形箭头 |
| BTN_3 (✓) | 对勾 | 到顶点的短左臂 + 长右臂，粗细 4 px |

圆形轮廓通过 `draw_circle()` 使用整数中点（Bresenham）算法绘制。每个按钮绘制双轮廓（半径 `r` 和 `r-1`），以增强视觉分量。

### 颜色

| 符号 | RGB565 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | 选中项的背景框 |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` | 选中项的文本 |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` | 上/下按钮的圆形轮廓 |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` | 确认按钮的圆形轮廓 |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` | 按下时的瞬时反馈（紫色） |

---

## 7. 输入处理

### 输入源汇聚

三个输入源都汇聚到 `dispatch_button()`：

```mermaid
graph LR
    ENC["旋转编码器\nencoder_read()\n[在此开发板上返回 0]"]
    BTN["实体按键\nbutton_wait_press(100ms)\n[返回 BTN_NONE]"]
    TCH["GT911 触摸\ntouch_read()"]

    ENC -- "顺时针 → BTN_1\n逆时针 → BTN_2" --> DISP["dispatch_button(btn)"]
    BTN -- "BTN_1/2/3\n（或超时后为 BTN_NONE）" --> DISP
    TCH -- "touch_hint_hit_test(x,y)\n→ BTN_1 / BTN_2 / BTN_3" --> VISUAL["视觉 + 蜂鸣器反馈\n（80 ms）"]
    VISUAL --> DISP

    DISP -- "BTN_1" --> UP["menu_move(-1) ↑"]
    DISP -- "BTN_2" --> DOWN["menu_move(+1) ↓"]
    DISP -- "BTN_3" --> EXEC["execute_selected_action()"]
```

### 触摸区域布局

`touch_hint_hit_test(x, y)` 将全宽提示条划分为三个等宽的点击区域。点击区域特意比绘制的圆圈更宽，以便在小尺寸屏幕上更容易触摸：

```
┌──────────────┬──────────────┬──────────────┐
│   x < 107    │  107 ≤ x < 213│   x ≥ 213   │
│    BTN_1     │    BTN_2     │    BTN_3     │
│      ↑       │      ↓       │      ✓       │
└──────────────┴──────────────┴──────────────┘
    y ≥ BTN_HINT_BASE_Y  (entire hint-bar height)
```

任何 `y < BTN_HINT_BASE_Y` 的触摸都返回 `BTN_NONE`。

### 上升沿检测

通过在循环迭代之间跟踪 `touch_was_pressed`，可以防止触摸长按。只有**从未按下到按下的状态变化**才会派发一次动作，从而避免手指停留在屏幕上时重复触发。

### 本开发板上的物理按键与编码器行为

`buttons_init()` 检测到所有 `BUTTON_n_PIN = GPIO_NUM_NC`（引脚掩码 == 0），因此完全跳过 GPIO 配置。于是 `button_wait_press(100 ms)` 在超时后总是返回 `BTN_NONE`，仅起到 100 ms 轮询延时的作用，保证编码器检查的响应性。

`encoder_init()` 同样会检测到无效引脚（`!GPIO_IS_VALID_GPIO`）并保持 `s_initialized = false`；`encoder_read()` 无条件返回 0。在本开发板上，循环中的编码器分支没有任何硬件开销。

---

## 8. SD 卡更新流程

### 文件约定

| SD 路径 | 用途 | 刷写后重命名为 |
|---|---|---|
| `/sdcard/esp3dfw.bin` | 待刷写的固件镜像 | → `esp3dfw.ok`（成功）或 `esp3dfw.bad`（失败） |
| `/sdcard/esp3dfw.ok` | 上一次成功刷写固件的标记 | — |
| `/sdcard/ui_resources.bin` | 待刷写的 UI 资源镜像 | → `ui_resources.ok` 或 `ui_resources.bad` |

### `action_sd_update(target_label)` — 固件刷写

使用 ESP-IDF 的 OTA API（`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`）。任何一步失败都会调用 `esp_ota_abort`。

```mermaid
flowchart TD
    A([action_sd_update]) --> B{查找 APP 分区\n按标签}
    B -- 未找到 --> ERR1[show_status: 未找到分区]
    B -- 已找到 --> C{sdcard_mount}
    C -- 失败 --> ERR2[show_status: 没有 SD 卡！]
    C -- 成功 --> D{fopen esp3dfw.bin}
    D -- 失败 --> ERR3[show_status: 没有 esp3dfw.bin！]
    D -- 正常 --> E[获取文件大小\n校验 ≤ 分区大小]
    E -- 无效 --> ERR4[show_status: 固件大小无效！]
    E -- 有效 --> F[draw_flashing_screen]
    F --> G[esp_ota_begin]
    G -- 失败 --> ERR5[show_status: OTA 开始失败！]
    G -- 正常 --> H[读取 + 写入循环\n每块 1 KB\n每 % 调用 draw_progress]
    H --> I{全部写入正常？}
    I -- 否 --> J[esp_ota_abort\ndraw_result false]
    I -- 是 --> K[esp_ota_end]
    K -- 失败 --> J
    K -- 成功 --> L[esp_ota_set_boot_partition]
    L -- 失败 --> J
    L -- 成功 --> M[draw_result true\nrename .bin → .ok\nsdcard_unmount]
    M --> N([esp_restart])
    J --> O[rename .bin → .bad\nsdcard_unmount\ndelay 3 s\nprobe_sd_files\ndraw_menu]
```

### `action_sd_update_res()` — 资源刷写

直接使用 `esp_partition_erase_range()` + `esp_partition_write()`，而不是 OTA API，因为 `ui_resources` 分区是一个**数据**分区，而非应用分区。相同的文件大小校验、1 KB 分块循环、进度条以及成功/失败后重命名的模式同样适用。

**构建变体检查：** 在刷写之前会先读取 `ui_resources.bin` 的前 16 个字节。如果前 4 个字节是 `"ESP3"`，则第 4–15 字节包含构建变体字符串（由 `generate_resources.py` 写入）。该信息会通过 `FACTORY_LOGD` 记录日志，以便尽早发现资源归档不匹配的问题——错误的变体可以刷写成功且不报错，但在主固件中可能显示异常。

### 进度上报

`draw_progress(percent)` 仅在整数百分比发生变化时（`percent != last_percent`）才被调用，以尽量减少写入循环期间的 SPI 总线流量。该函数始终会重绘进度条边框，以支持由可选快照功能触发的全屏重绘。

---

## 9. 快照功能（调试）

由 `Factory/CMakeLists.txt` 中的 `ENABLE_SNAPSHOT` 在编译期控制。启用后，GPIO0（ESP32-S3 模块上的 BOOT 按键）将作为快照触发器。

### 机制

```mermaid
sequenceDiagram
    participant GPIO as GPIO0（BOOT 按键）
    participant SC as snapshot_check()
    participant ST as snapshot_take()
    participant GFX as gfx.c
    participant SD as SD 卡

    GPIO->>SC: 电平 = 0（按下）
    SC->>SC: 50 ms 消抖 + 重新检测
    SC->>ST: snapshot_take()
    ST->>SD: sdcard_mount()
    ST->>ST: snap_find_next_number() → N
    ST->>GFX: gfx_snapshot_begin("/sdcard/snapNNN.raw")
    GFX->>SD: 写入 8 字节头部（宽度、高度）
    GFX->>SD: 预填充零值（整帧）
    ST->>GFX: 完全重绘（draw_menu 或 draw_flashing_screen + draw_progress）
    Note over GFX,SD: 每次 gfx_hline/fill_rect/draw_string 调用\n都会将像素同时写入显示屏和已打开的文件
    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose()
    SC->>SC: 等待 GPIO0 释放 + 50 ms 消抖
```

### 文件格式

原始二进制，无压缩：

| 偏移 | 大小 | 内容 |
|---|---|---|
| 0 | 4 字节 | 屏幕宽度（小端 uint32） |
| 4 | 4 字节 | 屏幕高度（小端 uint32） |
| 8 | `width × height × 2` 字节 | RGB565 像素，行优先顺序 |

文件命名为 `snap000.raw`、`snap001.raw`、…… `snap_find_next_number()` 会在开始第一张快照时扫描第一个缺失的序号，以避免覆盖之前的捕获。

### 上下文感知重绘

| `s_snap_in_flash` 状态 | 重绘内容 |
|---|---|
| `false`（菜单可见） | `draw_menu()` + 当前活动状态消息（如果有） |
| `true`（SD 刷写进行中） | `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)` |

`snapshot_check()` 在 GPIO0 为高电平时是非阻塞的，因此可以在主循环和刷写循环中自由调用，在按钮未按下的情况下不会影响吞吐量。

---

## 10. 日志系统

### `factory_log.h` —— 编译期开关

两级日志开关，独立于 sdkconfig 的日志级别：

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD(tag, ...)` 展开为 |
|---|---|
| `0`（生产环境，默认） | `do {} while (0)` —— 零运行时开销 |
| `≠ 0`（调试） | `ESP_LOGI(tag, ...)` |

当 `ENABLE_FACTORY_DEBUG_LOG` 选项为 `ON` 时，`Factory/CMakeLists.txt` 中通过 `-DFACTORY_LOG_LEVEL=1` 注入 `FACTORY_LOG_LEVEL`。

`main.c` 中的 `ESP_LOGW` / `ESP_LOGE` 调用**始终**处于活动状态，从不被开关屏蔽，从而确保无论何种构建模式，意外错误都始终可见。

### `factory_log_silence_sd_stack()`

在 `app_main()` 中最先调用，位于任何 SD 操作之前。它通过 `esp_log_level_set(..., ESP_LOG_NONE)` 在运行时屏蔽以下 ESP-IDF 日志标签：

`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`

**为什么调试构建需要它：** 将 `FACTORY_LOG_LEVEL=1` 会把 sdkconfig 的编译期日志上限对所有标签提升到 `INFO`。如果没有这种运行时抑制，每次 SD 挂载/卸载都会用 SD 协议栈的内部消息淹没 UART，从而掩盖恢复应用自身的逻辑。

**补充机制：** ESP-IDF 在 *`app_main()` 之前* 发出的内部日志（SPI flash 扫描、分区表、启动横幅）无法在运行时屏蔽。在生产构建中，这些由 `sdkconfig.prod_log` 单独处理，并通过 `cmake/targets.cmake` 应用。

---

## 11. 关键常量与配置

### Flash 布局常量

| 常量 | 值 | 说明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 两个 4 KB OTA 数据扇区的基地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 一个 OTA 数据扇区的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 一个 OTA 数据条目的大小（字节） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 用作备份的扇区（必须与 `esp444.cpp` 一致） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数的字节偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于确认存在有效备份的哨兵值 |

> **关键：** `OTADATA_BACKUP_OFFSET` 必须与主固件的 `esp444.cpp` 保持**同步**。两个文件必须使用完全相同的值。

### UI 布局常量

| 常量 | 值 | 说明 |
|---|---|---|
| `MENU_START_Y` | `111` | 第一个菜单项顶边的 Y 坐标 |
| `MENU_ITEM_H` | `40` | 每个菜单项槽位的高度（像素） |
| `MENU_PAD_X` | `20` | 菜单项的左右内边距 |
| `FONT_WIDTH` | `11` | 每字符列的像素数（8×16 字体按 ×4/3 缩放） |
| `FONT_HEIGHT` | `21` | 每字符行的像素数 |
| `BTN_CIRCLE_R` | `27` | 虚拟按钮圆的半径（像素） |
| `BTN_HINT_H` | `63` | 虚拟按钮栏的总高度（2×27+9） |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - 63` | 虚拟按钮栏的顶部 Y |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 - 100` | BTN_1 圆的 X 中心 |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` | BTN_2 圆的 X 中心 |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` | BTN_3 圆的 X 中心 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | 状态 / 页脚文本的 Y |

### SD 文件路径常量

| 常量 | 值 |
|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` |

---

## 12. 组件依赖关系图

```mermaid
graph TD
    subgraph recovery_module["esp32s3_bzm_tft35_gt911_factory_app_recovery"]
        MAIN["main.c\napp_main\nrestore_otadata_from_backup\naction_boot_partition\naction_sd_update\naction_sd_update_res\nmenu_move / menu_select\ndraw_menu / draw_*\ndispatch_button\ntouch_hint_hit_test\nprobe_sd_files\nsnapshot_* / snap_find_next_number"]
        LOG["factory_log.h\nFACTORY_LOGD 宏\nfactory_log_silence_sd_stack()"]
        MAIN --> LOG
    end

    subgraph display_module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        ST7796["st7796.c\nst7796_init\nst7796_backlight\nst7796_flush\nlcd_cmd / lcd_data / lcd_data_byte"]
        GFX["gfx.c\ngfx_init / gfx_clear\ngfx_draw_string / gfx_fill_rect\ngfx_hline / gfx_rect / gfx_flush\ngfx_snapshot_begin / end / is_capturing"]
    end

    subgraph input_module["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\nbuttons_init\nbutton_wait_press\nbutton_is_pressed"]
        ENCODER["encoder.c\nencoder_init\nencoder_read"]
        TOUCH["touch.c + touch.h\ntouch_init\ntouch_read\ntouch_point_t"]
    end

    subgraph espidf["ESP-IDF API"]
        OTA["esp_ota_ops.h\nesp_ota_begin / write / end\nesp_ota_abort\nesp_ota_set_boot_partition\nesp_ota_get_boot_partition"]
        FLASH["esp_flash.h\nesp_flash_read / write\nesp_flash_erase_region"]
        PART["esp_partition.h\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"]
        SD["sdcard.c\nsdcard_mount\nsdcard_unmount"]
        BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
    end

    MAIN -->|"draw_* 调用"| GFX
    MAIN -->|"硬件初始化 + 背光"| ST7796
    GFX -->|"通过 SPI 传输像素数据"| ST7796
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> TOUCH
    MAIN --> OTA
    MAIN --> FLASH
    MAIN --> PART
    MAIN --> SD
    MAIN --> BUZZER
```

### 数据流：触摸事件 → 恢复操作

```mermaid
sequenceDiagram
    participant HW as GT911 硬件
    participant T as touch.c
    participant M as main.c（循环）
    participant D as dispatch_button()
    participant A as 动作（启动 / 闪烁）
    participant G as gfx.c / st7796.c

    HW->>T: I2C 触摸数据就绪
    T-->>M: touch_read() → {pressed=true, x, y}
    M->>M: 上升沿检测（touch_was_pressed == false）
    M->>M: touch_hint_hit_test(x, y) → BTN_3
    M->>G: draw_button_hint_pressed(BTN_3) [紫色]
    M->>M: buzzer_beep_short() + vTaskDelay(80 ms)
    M->>G: draw_button_hints() [恢复颜色]
    M->>D: dispatch_button(BTN_3)
    D->>A: execute_selected_action()
    A->>G: draw_flashing_screen()
    A->>G: draw_progress(%) [每写入 1 KB]
    A-->>M: 成功时调用 esp_restart()\n失败时调用 draw_menu()
```

---

## 相关文档

| 文档 | 说明 |
|---|---|
| [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) | 父模块 —— 完整的出厂应用概述 |
| [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 驱动 + GFX 渲染层 |
| [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 触摸、按键、编码器驱动 |
| [esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md) | PC 端刷写脚本 |
| [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) | 板级支持包（主固件上下文） |
| [factory_bootloader.md](factory_bootloader.md) | 自定义 bootloader 钩子（其他开发板 —— 此处不适用） |
