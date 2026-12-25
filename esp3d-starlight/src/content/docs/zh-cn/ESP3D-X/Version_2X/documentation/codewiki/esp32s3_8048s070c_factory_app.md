---
title: "esp32s3_8048s070c Factory App"
---

# esp32s3_8048s070c 工厂应用

## 简介

`esp32s3_8048s070c_factory_app` 是 **ESP32-S3 8048S070C** 开发板的恢复分区应用程序 —— 该开发板配备 800×480 RGB 屏的手持控制器显示屏，并带电容触摸（GT911）。它运行在专用的 `factory` 刷写分区上，提供一个可通过触摸导航的恢复菜单，用于：

- 选择从哪个 OTA 分区（`app0` / `app1`）启动
- 将更新后的固件（`esp3dfw.bin`）从 SD 卡刷写到 `app0` 或 `app1`
- 将更新后的 UI 资源（`ui_resources.bin`）从 SD 卡刷写到 `ui_resources` 分区
- 恢复主固件在进入恢复模式前备份的 OTA 启动选择元数据（otadata）

本模块遵循与本仓库中所有其他 factory app 相同的源码架构（例如 [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md)、[`factory_app`](factory_app.md)），但针对该开发板做了几项专门适配：

- **仅触摸导航**：所有物理按键、编码器和蜂鸣器引脚均为 `GPIO_NUM_NC` —— 它们的驱动会被编译进来且空操作安全，但在运行时不产生任何动作。
- **EK9716 RGB 并口显示屏驱动**（不同于其他开发板使用的 `st7796` 或 `ili9341` 的 SPI 方式）。
- **GT911 I2C 电容触摸屏**（不同于某些其他开发板使用的 XPT2046 电阻触摸屏）。
- **无自定义 bootloader 钩子**：`ENABLE_CUSTOM_BOOT_LOADER` 为 OFF。恢复模式仅通过主固件中的 `[ESP444]FACTORY` 命令触发，该命令会写入 OTA 备份，并在重启前以程序方式切换启动分区。

---

## 架构概述

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["EK9716 显示初始化\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\n软件图形库"]
    MENU["恢复菜单\n绘制与事件循环"]
    INPUT["输入层"]
    TOUCH["touch.c\nGT911 / I2C（已启用）"]
    BTN["buttons.c\nGPIO_NUM_NC 保护 - 空操作"]
    ENC["encoder.c\nGPIO_NUM_NC 保护 - 空操作"]
    BUZZ["buzzer.c\nGPIO_NUM_NC 保护 - 空操作"]
    SDCARD["sdcard.c\nSPI SD 挂载 / 卸载"]
    ACTIONS["菜单操作"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\n从 SD 进行 OTA 刷写"]
    RES["action_sd_update_res()\n从 SD 写入分区"]
    OTA["ESP OTA API\nesp_ota_begin / write / end"]
    PART["esp_partition API\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"虚拟按钮\n命中测试"| MENU
    BTN -.->|"无操作 - NC 引脚"| MENU
    ENC -.->|"无操作 - NC 引脚"| MENU
    BUZZ -.->|"触摸按下时蜂鸣\n（无操作 - NC 引脚）"| MENU
```

---

## 模块结构

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — Recovery menu, OTA logic, input dispatch, main loop
│   ├── gfx.c / gfx.h       — Lightweight software graphics primitives
│   ├── touch.c / touch.h   — GT911 capacitive touch polling driver
│   ├── buttons.c / buttons.h  — GPIO button driver (null-safe for NC pins)
│   ├── buzzer.c / buzzer.h    — Bit-bang buzzer driver (null-safe for NC pin)
│   ├── encoder.c / encoder.h  — PCNT rotary encoder driver (null-safe for NC pins)
│   ├── sdcard.c / sdcard.h    — SPI SD card mount / unmount (FAT over VFS)
│   └── factory_log.h       — Compile-time-gated debug logging macros
└── tools/
    ├── flash_all.py        — Complete board flash (bootloader + partitions + factory ± firmware)
    └── flash_factory.py    — Flash factory partition only
```

---

## 组件详解

### `main.c` — 恢复应用入口

`app_main()` 是 FreeRTOS 应用入口。其启动流程先初始化硬件和恢复菜单，然后运行主输入/分发循环。

#### 启动流程

```mermaid
sequenceDiagram
    participant PM as 上电 / 重启
    participant FA as app_main()
    participant OTA as OTA 恢复
    participant HW as 硬件初始化
    participant UI as 菜单循环

    PM->>FA: FreeRTOS 调度 app_main
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: 读取 0xB000+0x40 处的魔数<br/>若有效则恢复 otadata 条目<br/>完成后擦除备份扇区
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [提前退出，全部未连接]
    FA->>HW: encoder_init()  [提前退出，全部未连接]
    FA->>HW: touch_init()    [GT911 通过 I2C - 已启用]
    FA->>HW: buzzer_init()   [提前退出，未连接]
    FA->>UI: 探测 SD 分区 + probe_sd_files()
    FA->>UI: draw_menu()
    loop 主事件循环
        UI->>UI: snapshot_check() [如果 ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [返回 0 - NC]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### 菜单系统

恢复菜单在启动时通过探测可用的 flash 分区和 SD 卡内容动态构建：

| 菜单项 | 动作 | 显示条件 |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + 重启 | 始终 |
| `Boot app1` | `esp_ota_set_boot_partition` + 重启 | 仅当存储器中存在 `app1` 时 |
| `SD -> app0` | 通过 OTA API 将 `esp3dfw.bin` 刷写到 `app0` | 始终 |
| `SD -> app1` | 通过 OTA API 将 `esp3dfw.bin` 刷写到 `app1` | 仅当 `app1` 存在时 |
| `SD -> resources` | 将 `ui_resources.bin` 刷写到 `ui_resources` 分区 | 始终 |

选中项以蓝色边框框和亮蓝色文本高亮显示。导航通过屏幕底部栏中绘制的三个虚拟按钮图标完成。

#### 屏幕布局

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **方向说明**：物理屏幕为 800×480 横屏，但手持控制器的外壳将其旋转了 90° 安装。因此 gfx/LVGL 的逻辑画布在内部按竖屏处理（与其他 480 宽度开发板所用的参考设计一致）。布局常量在参考开发板的基础上按 ×0.85 缩放，以匹配本开发板更宽的物理画布。

---

### `gfx.c` — 图形库

一个轻量级软件渲染器，通过 `ek9716_flush()` 直接写入 EK9716 显示屏。RAM 中不保留完整的帧缓冲区；每次绘图调用都会立即将像素推送到屏幕。单个静态的 `line_buf[SCREEN_WIDTH]` 提供行级临时缓冲区，用于批量处理水平连续像素。

```mermaid
graph LR
    APP["main.c\n绘制调用"]
    GFX["gfx.c\n图元\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - 内部封装函数"]
    EK["ek9716_flush()\nRGB565 大端序转 RGB 面板"]
    SNAP["snap_write()\nRGB565 本机字节序写入 SD 文件"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"if ENABLE_SNAPSHOT\nand s_snap_file != NULL"| SNAP
```

所有像素数据在发送到 `ek9716_flush()`（面板的传输格式）之前，都会从本机字节序转换为大端 RGB565 字节序。`snap_write()` 会将其转换回本机字节序，以符合文件格式。

#### 快照功能（`ENABLE_SNAPSHOT`）

当以 `ENABLE_SNAPSHOT` 编译时，每次调用 `gfx_flush()` 还会同时写入 SD 卡上一个已打开的快照文件：

- `gfx_snapshot_begin(filepath)` —— 打开文件，写入 8 字节文件头（`uint32_t width LE` + `uint32_t height LE`），然后用零预填充像素区域。
- 之后每次调用 `gfx_flush()` 都会定位到正确的文件偏移量并写入该区域。
- `gfx_snapshot_end()` —— 关闭并完成文件的收尾工作。
- `gfx_snapshot_is_capturing()` —— 在采集进行中返回 `true`。
- 在主循环中，`snapshot_check()` 对 GPIO0（BOOT 按键）进行去抖动轮询，并在按下时调用 `snapshot_take()`。`snapshot_take()` 会触发一次完整的屏幕重绘，使采集文件包含完整的一帧画面。
- 文件命名为 `snap000.raw`、`snap001.raw`……计数器在同一次启动内的多次按键之间持续累加。

**快照文件格式**：
```
Offset  Size    Content
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   RGB565 pixels, native endian, row-major
```

---

### `touch.c` / `touch.h` — 触摸驱动

对共享的 [`touch_drivers`](touch_drivers.md) `touch_gt911` 组件的一层轻量轮询封装，使用与主固件 `board_init.c` 相同的硬件路径。

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**坐标缩放**：从设备寄存器读回的 GT911 `x_max` / `y_max` 与该硬件上物理 800×480 屏幕的分辨率不一致。原始坐标会在 `touch_read()` 中重新缩放：

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### 虚拟按钮命中检测

`touch_hint_hit_test(x, y)` 把一个触摸坐标映射为三个虚拟导航按钮之一。列的边界取实际图标中心位置（`BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`）之间的中点，而不是把屏幕宽度三等分——这些图标聚集在宽屏横屏画布的水平中心附近，因此等宽的三等分会使点击区域错位。

```mermaid
graph LR
    T["touch_read()\nx、y、pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny 位于 BTN_HINT_BASE_Y 上方"]
    B1["BTN_1  上箭头\nx 位于 boundary_1_2 左侧"]
    B2["BTN_2  下箭头\n位于 boundary_1_2 与 boundary_2_3 之间"]
    B3["BTN_3  对勾\nx 位于 boundary_2_3 右侧"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

在提示栏中确认触摸时：
1. `draw_button_hint_pressed(vbtn)` 用 `BTN_PRESSED_COLOR`（紫色）重绘图标。
2. 调用 `buzzer_beep_short()`（在该开发板上为空操作）。
3. 延时 80 ms 以提供视觉反馈。
4. `draw_button_hints()` 用正常颜色重绘提示栏。
5. `dispatch_button(vbtn)` 执行映射的动作。

---

### `buttons.c` — 按钮驱动

标准的低电平有效 GPIO 输入驱动，带 50 ms 软件去抖和释放检测。`pin_bit()` 辅助函数对任何 `GPIO_NUM_NC` 引脚返回 `0ULL`，从而避免构造出无效的位掩码。当复合引脚掩码为零时（在该开发板上三个按钮均为 NC），`buttons_init()` 会立即退出，因此不会错误配置任何 GPIO。

`button_wait_press(timeout_ms)`：
- 以 20 ms 为增量轮询，直到 `timeout_ms`。
- 检测到按下时，额外等待 50 ms 去抖，重新检查，然后等待释放 + 50 ms 释放去抖。
- 在主循环中以 `timeout_ms = 100` 调用，以便在不阻塞的情况下保持对编码器的响应。

---

### `encoder.c` — 旋转编码器驱动

使用 ESP32 的 PCNT（脉冲计数器）外设实现全四倍频解码。在该开发板上，`ENCODER_A_PIN` 和 `ENCODER_B_PIN` 均为 `GPIO_NUM_NC`；`encoder_init()` 会跳过 PCNT 配置，`encoder_read()` 无条件返回 `0`。

在其他开发板上焊接了这些引脚时：
- PCNT 的高/低限值为 ±1000，防止计数器回绕。
- 1000 ns 毛刺滤波器与主固件的设置一致。
- 四倍频解码：通道 A 的边沿取自引脚 A，电平取自引脚 B；通道 B 的边沿取自引脚 B，电平取自引脚 A。
- 每个定位段 4 个脉冲（`PULSES_PER_DETENT`）。
- 每次非零读取后清零计数器；任何不足一个定位段的余量都会被丢弃（在约 100 ms 的轮询间隔下可以接受）。
- 顺时针旋转 → `menu_move(-1)`（向上）；逆时针 → `menu_move(+1)`（向下）。

---

### `buzzer.c` — 蜂鸣器驱动

使用 `esp_rom_delay_us()` 以软件位操作方式输出 2700 Hz、持续 40 ms 的方波。在该开发板上 `BUZZER_PIN` 为 `GPIO_NUM_NC`；`buzzer_init()` 和 `buzzer_beep_short()` 都会提前返回，不触碰 GPIO。在其他开发板上焊接了蜂鸣器时，它可在虚拟按钮点击时提供可听的确认反馈。

---

### `sdcard.c` — SD 卡驱动

基于 SPI 的 SD 卡，使用 ESP-IDF 的 `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()`。静态的 `spi_bus_inited` 标志确保 SPI 总线只初始化一次，即使在重复的挂载/卸载循环中也是如此。`sdcard_unmount()` 之后会故意保持 SPI 总线处于已初始化状态，以避免干扰 TFT 显示屏的 SPI 总线。

挂载配置要点：
- `format_if_mount_failed = false` — 绝不格式化无法识别的卡。
- `max_files = 4` — 足以支持固件读取 + 重命名操作。
- `disk_status_check_enable = true` — 检测卡的移除。

---

### `factory_log.h` — 调试日志开关

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD 映射为 ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD 编译为空"]
    SIL["factory_log_silence_sd_stack()\n对每个标签调用 esp_log_level_set 设为 NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|开启| ON
    CFG -->|关闭| OFF
    ON -.->|"无论何种情况都会在 app_main 中调用"| SIL
    OFF -.->|"无论何种情况都会在 app_main 中调用"| SIL
```

`ESP_LOGW` / `ESP_LOGE` 始终处于活动状态，不受 `FACTORY_LOG_LEVEL` 影响。ESP-IDF 内部启动日志（在 `app_main()` 之前输出）会在 `ENABLE_FACTORY_DEBUG_LOG` 为 OFF 时，由构建时应用的独立 `sdkconfig.prod_log` 覆盖层静默处理。`factory_log_silence_sd_stack()` 在运行时屏蔽 SD/FAT 驱动标签；在调试构建（`FACTORY_LOG_LEVEL=1`）中，sdkconfig 的上限会对所有内容提升到 INFO，否则输出会被 SD 协议栈的内部信息淹没。

---

## OTA 备份 / 恢复机制

该开发板不使用自定义的 bootloader 钩子。当主固件执行 `[ESP444]FACTORY` 命令（`esp444.cpp`）时进入恢复模式，该命令会：

1. 将两个 32 字节的 otadata 条目备份到 `OTADATA_BACKUP_OFFSET`（0xB000）。
2. 在 `OTADATA_BACKUP_OFFSET + 0x40` 处写入魔数 `0xAA55AA55`。
3. 调用 `esp_ota_set_boot_partition(factory)` 并重启。

每次启动时，工厂应用都会在操作屏幕之前检查并处理该备份：

```mermaid
sequenceDiagram
    participant F as factory app_main
    participant BK as Flash 地址 0xB000（备份扇区）
    participant OD as Flash 地址 0x10000（otadata）

    F->>BK: esp_flash_read(magic at offset +0x40, 4 bytes)
    alt magic == 0xAA55AA55
        BK-->>F: 存在有效的备份
        F->>BK: 读取 entry1（+0x00 处的 32 字节）
        F->>BK: 读取 entry2（+0x20 处的 32 字节）
        alt 两个条目均非空（并非全为 0xFF）
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 to 0x10000)
            F->>OD: esp_flash_write(entry2 to 0x11000)
        else 条目为空
            Note over F: 跳过写入 - otadata 保持擦除状态
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) 以清除 magic
        F-->>F: 返回 true
    else 无有效魔数
        F-->>F: 跳过恢复，返回 false
    end
```

> �️ **`OTADATA_BACKUP_OFFSET`（0xB000）的关键约束**：
> - 必须位于 bootloader 结束位置之后。
> - 必须位于分区表（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）之前。
> - 必须按 4 KB 对齐。
> - 不得与任何分区重叠。
>
> 出厂版 `sdkconfig` **必须**设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 `esp_flash_erase_region(NULL, 0xB000, …)` 指向的地址低于第一个数据分区，而 ESP-IDF 默认会拒绝此类操作。这是有意为之：出厂应用是一个特权恢复工具。
>
> 移植到新开发板时，请重新计算 `OTADATA_BACKUP_OFFSET`，并用同一个值同时更新本文件和 `main/core/commands/esp444.cpp`。

---

## SD 卡固件 / 资源刷写流程

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen esp3dfw.bin 或 ui_resources.bin"]
    SIZE_CHECK["校验：0 < size <= 分区大小"]
    SCREEN["draw_flashing_screen()\n切勿断电！"]
    BEGIN["固件使用 esp_ota_begin()\n资源使用 esp_partition_erase_range()"]
    LOOP["按 1024 B 分块读取\nfread 之后调用 esp_ota_write 或 esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\n仅固件路径"]
    RESULT_OK["draw_result 成功\n重命名为 .ok\nvTaskDelay 2s\nesp_restart()"]
    RESULT_FAIL["draw_result 失败\n重命名为 .bad\nvTaskDelay 3s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|失败| RESULT_FAIL
    MOUNT -->|成功| FOPEN
    FOPEN -->|失败| RESULT_FAIL
    FOPEN -->|成功| SIZE_CHECK
    SIZE_CHECK -->|无效| RESULT_FAIL
    SIZE_CHECK -->|有效| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|失败| RESULT_FAIL
    BEGIN -->|正常| LOOP
    LOOP -->|读取或写入错误| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|所有字节已写入| FINISH
    FINISH -->|失败| RESULT_FAIL
    FINISH -->|正常| RESULT_OK
```

**SD 探测**：`probe_sd_files()` 挂载 SD 卡，检查 `esp3dfw.bin` 和 `ui_resources.bin`，设置 `sd_has_fw` / `sd_has_res` 标志，然后卸载。这些标志驱动 SD 指示行（`draw_sd_indicators()`），但**不会**决定 SD 菜单项是否出现——无论卡内内容如何，这些菜单项始终存在。

**资源变体检查**：刷写 `ui_resources.bin` 时，会检查前 16 个字节中的 `ESP3` 魔数。如果存在，则记录内嵌的 12 字节变体字符串，以便在刷写完成前发现固件与资源不匹配的问题。

---

## 输入分发流程

```mermaid
flowchart TD
    LOOP["主循环迭代"]
    SNAP["snapshot_check()\nGPIO0 去抖轮询 - 仅 ENABLE_SNAPSHOT"]
    ENC["encoder_read()\n在此开发板上返回 0 - NC 引脚"]
    BTN["button_wait_press(100ms)\n在此开发板上返回 BTN_NONE - NC 引脚"]
    TOUCH["touch_read()\nGT911 轮询 - 在此开发板上启用"]
    HITTEST["touch_hint_hit_test(x, y)\n虚拟按键列映射"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() 空操作\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 或顺时针编码器"]
    DOWN["menu_move(+1)\nBTN_2 或逆时针编码器"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc 大于 0| UP
    ENC -->|enc 小于 0| DOWN
    ENC -->|enc 等于 0| BTN
    BTN --> TOUCH
    TOUCH -->|未按下或在提示栏之外| LOOP
    TOUCH -->|在提示栏中按下| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## 构建系统

出厂应用是一个独立的 ESP-IDF 工程，根目录为 `boards/esp32s3_8048s070c/Factory/`。它与该开发板上的主固件目标共用构建脚本基础设施；完整的变体列表和构建流程请参阅 [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md)。

### 构建命令

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### 关键 CMake 构建标志

| 标志 | 作用 |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | 设置 `FACTORY_LOG_LEVEL=1`；启用 `FACTORY_LOGD` → `ESP_LOGI` 输出 |
| `ENABLE_SNAPSHOT` | 增加 GPIO0 快照捕获；使用时需要 SD 卡可访问 |
| `ENABLE_CUSTOM_BOOT_LOADER` | 在此开发板上**始终为 OFF**——无需引导加载程序钩子 |

---

## 刷写工具

### `tools/flash_all.py` — 完整开发板刷写

通过 `subprocess` 调用 `esptool`，编排完整或部分刷写。三种互斥模式：

| 模式 | 命令 | 刷写的文件 |
|------|---------|---------------|
| `--recovery` | 首次安装 / 更换设备时的设置 | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | 包含固件的完整镜像 | `--recovery` 的全部内容 + 位于 `app0` 的固件 |
| `--fw <bin>` | 开发迭代：仅固件 | 位于 `0x20000` 的 `esp3dfw.bin` |

固定刷写地址映射：

| 偏移 | 内容 |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin`（44 KB 引导加载程序区域——大于 ESP-IDF 默认的 `0x8000`） |
| `0x20000` | `app0` 固件 |
| 自动检测 | `factory.bin`（从 `partitions*.csv` 解析；8 MB 布局默认为 `0x7A0000`） |

端口通过扫描 CP210x、CH340、CH910、FTDI USB-UART 描述自动检测；`--port` 可覆盖该结果。

### `tools/flash_factory.py` — 仅工厂分区

适用于在不影响主固件的情况下更新恢复应用。它会自动从分区表 CSV 中读取工厂分区的偏移量。

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## 与其他模块的关系

| 模块 | 关系 |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | 共用同一套物理硬件（EK9716 屏幕、GT911 触摸、`hw_config.h` 引脚定义），但出厂应用不使用 LVGL，而是直接驱动外设 |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | 主要参考设计——菜单架构与 OTA 备份机制完全相同；区别在于 ILI9341 SPI 显示屏、电阻式 XPT2046 触摸，以及物理按键 / 编码器 / 蜂鸣器 |
| [`factory_app`](factory_app.md) | 跨开发板的通用模式文档——介绍所有出厂应用共用的源码组织方式 |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | 该出厂应用与此开发板所有主固件版本共用的构建脚本 |
| [`touch_drivers`](touch_drivers.md) | 原样复用来自 `hardware/common/drivers/touch_gt911` 的 `touch_gt911` 组件 |
| [`display_drivers_rgb`](display_drivers_rgb.md) | 由 `gfx.c` 通过 `ek9716_flush()` 调用的 EK9716 RGB 并口屏幕驱动 |

## 关键常量参考

| 常量 | 值 | 说明 |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | OTA 数据分区在闪存中的地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每个 otadata 扇区的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 一条 otadata 条目的大小（字节） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份扇区地址（位于 bootloader 与分区表之间） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 确认存在有效备份的魔数 |
| `SCREEN_WIDTH` | `800` | 逻辑屏幕宽度（像素） |
| `SCREEN_HEIGHT` | `480` | 逻辑屏幕高度（像素） |
| `FONT_WIDTH` | `12` | 字形宽度（像素）（font12x24） |
| `FONT_HEIGHT` | `24` | 字形高度（像素）（font12x24） |
| `MENU_START_Y` | `94` | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | `34` | 每个菜单项行的高度（像素） |
| `BTN_CIRCLE_R` | `30` | 虚拟按钮圆形图标的半径 |
| `BEEP_FREQ_HZ` | `2700` | 蜂鸣器输出频率 |
| `BEEP_DURATION_MS` | `40` | 蜂鸣器鸣叫时长 |
| `DEBOUNCE_MS` | `50` | 按键按下／释放的去抖时间 |
| `PULSES_PER_DETENT` | `4` | 每个编码器档位的 PCNT 原始脉冲数 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上预期的固件二进制文件 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上预期的 UI 资源二进制文件 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 刷写成功后固件二进制文件被改名的结果 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 刷写失败后固件二进制文件被改名的结果 |


## 设计文档（仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
