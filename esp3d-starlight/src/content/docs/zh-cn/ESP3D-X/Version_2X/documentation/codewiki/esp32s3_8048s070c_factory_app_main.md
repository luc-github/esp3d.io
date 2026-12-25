---
title: "esp32s3_8048s070c_factory_app_main"
---

# esp32s3_8048s070c_factory_app_main

## 概述

`esp32s3_8048s070c_factory_app_main` 模块是 ESP32-S3 8048S070C 开发板的**恢复应用入口**。它从专用的 `factory` OTA 分区运行，并提供一个可通过触摸导航的菜单，允许操作人员：

- 启动指定的 OTA 应用分区（`app0` 或 `app1`）
- 从 SD 卡刷写新的主固件（`esp3dfw.bin`）
- 从 SD 卡刷写新的 UI 资源数据（`ui_resources.bin`）
- （可选，仅用于调试）通过 GPIO0 将原始 RGB565 屏幕快照保存到 SD 卡

该模块是 [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) 的直接对应版本——两者共享相同的菜单架构、OTA 恢复机制和操作集合，但面向的是**仅支持触摸的开发板**：8048S070C **没有物理按键，也没有自定义 bootloader 钩子**。所有导航都通过渲染在屏幕底部的三个虚拟按钮完成，由 GT911 电容触摸屏点击触发。旋转编码器和物理按键在架构上受支持，但在出货的开发板上并未焊接（`GPIO_NUM_NC`）；它们的代码路径带有保护判断，在运行时成为空操作。

---

## 开发板硬件背景

| 属性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 显示屏 | 800 × 480，RGB 并口（EK9716 控制器） |
| 物理玻璃方向 | 横向 |
| 手持控制器外壳安装 | 旋转 90° |
| 逻辑画布 | 宽 480 × 高 272（纵向） |
| 触摸控制器 | GT911 电容式，I2C |
| 物理按键 | 无 — `BUTTON_n_PIN = GPIO_NUM_NC` |
| 编码器 | 无 — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鸣器 | 无 — `BUZZER_PIN = GPIO_NUM_NC` |
| SD 卡 | SPI（FATFS，挂载于 `/sdcard`） |
| 快照触发 | GPIO0（BOOT 按键）——仅在定义了 `ENABLE_SNAPSHOT` 时 |

由于该开发板没有物理启动按键，factory 应用**没有自定义 bootloader**。进入 factory 分区只能通过主固件发出的 `[ESP444]FACTORY` 软件命令（见 `esp444.cpp`）。

---

## 架构

### 模块结构

```
boards/esp32s3_8048s070c/Factory/main/
├── main.c              ← This module: app entry, menu, OTA actions
├── factory_log.h       ← Compile-time log gate (FACTORY_LOGD macro)
├── gfx.c / gfx.h       ← Pixel drawing layer, snapshot capture
├── buttons.c           ← GPIO button polling (no-op on this board)
├── encoder.c           ← PCNT quadrature decoder (no-op on this board)
├── touch.c / touch.h   ← GT911 I2C capacitive touch driver
├── buzzer.c            ← GPIO square-wave buzzer (no-op on this board)
└── sdcard.c            ← SPI FATFS SD mount / unmount
```

### 在模块树中的位置

```
esp32s3_8048s070c_factory_app
├── esp32s3_8048s070c_factory_app_main      ← THIS MODULE
├── esp32s3_8048s070c_factory_app_display   (gfx.c)
├── esp32s3_8048s070c_factory_app_input     (buttons, encoder, touch, buzzer)
├── esp32s3_8048s070c_factory_app_storage   (sdcard.c)
└── esp32s3_8048s070c_factory_app_tools     (flash scripts)
```

工厂应用**不使用** BSP（`esp32s3_8048s070c_bsp`）。工厂应用通过自身的轻量级驱动直接操作硬件，而不是使用主固件所采用的、与 LVGL 集成的 BSP 层。

---

## 组件架构

```mermaid
graph TD
    subgraph Factory["工厂应用 - esp32s3_8048s070c"]
        MAIN["main.c\n─────────────\napp_main()\nrestore_otadata_from_backup()\nboot_partition()\n菜单状态机\nOTA 闪存操作\n快照协调器"]

        GFX["gfx.c\n─────────────\ngfx_init / gfx_clear\ngfx_draw_string / gfx_hline\ngfx_fill_rect / gfx_rect\ngfx_flush\ngfx_snapshot_begin/end"]

        TOUCH["touch.c\n─────────────\ntouch_init() - GT911 I2C\ntouch_read() → touch_point_t"]

        BTN["buttons.c\n─────────────\nbuttons_init()\nbutton_wait_press()\n[空操作：GPIO_NUM_NC]"]

        ENC["encoder.c\n─────────────\nencoder_init()\nencoder_read()\n[空操作：GPIO_NUM_NC]"]

        BUZ["buzzer.c\n─────────────\nbuzzer_init()\nbuzzer_beep_short()\n[空操作：GPIO_NUM_NC]"]

        SD["sdcard.c\n─────────────\nsdcard_mount()\nsdcard_unmount()"]

        LOG["factory_log.h\n─────────────\nFACTORY_LOGD 宏\nfactory_log_silence_sd_stack()"]
    end

    subgraph HW["硬件 / ESP-IDF"]
        FLASH["esp_ota_ops\nesp_flash\nesp_partition"]
        GT911["GT911 触摸\nI2C"]
        EK9716_HW["EK9716 驱动\nRGB 并行"]
        SDSPI["SPI FATFS\n/sdcard"]
        GPIO0["GPIO0\n快照触发"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    MAIN --> FLASH

    GFX --> EK9716_HW
    TOUCH --> GT911
    SD --> SDSPI
```

---

## 关键数据结构

### `menu_item_t`

描述恢复菜单中的单个条目。

```c
typedef struct {
    const char *label;       // Display string
    menu_action_t action;    // Enum identifying the action to execute
    uint16_t color;          // RGB565 foreground color when not selected
} menu_item_t;
```

**菜单动作（`menu_action_t`）：**

| 枚举值 | 作用 |
|---|---|
| `MENU_ACTION_BOOT_APP0` | 将启动分区设为 `app0` 并重启 |
| `MENU_ACTION_BOOT_APP1` | 将启动分区设为 `app1` 并重启 |
| `MENU_ACTION_SD_UPDATE_APP0` | 将 SD 卡中的 `esp3dfw.bin` 刷写到 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | 将 SD 卡中的 `esp3dfw.bin` 刷写到 `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | 将 SD 卡中的 `ui_resources.bin` 刷写到 `ui_resources` 分区 |

### `touch_point_t`

由 `touch_read()` 返回，其中原始 GT911 坐标已被缩放为逻辑屏幕坐标。

```c
typedef struct {
    bool    pressed;   // True when a touch contact exists
    int16_t x;         // Scaled X in [0, SCREEN_WIDTH)
    int16_t y;         // Scaled Y in [0, SCREEN_HEIGHT)
} touch_point_t;
```

---

## 闪存地址映射（OTA 恢复）

主固件（通过 `esp444.cpp`）在把启动分区切换到 factory 之前，会先将 OTA 数据扇区的备份写入一个保留区域。启动时，本模块读取该备份并恢复原有的 OTA 配置，然后擦除备份扇区，以免重复执行。

```
Flash address map (relevant region)
────────────────────────────────────────
0x00000  Bootloader
   ...
0x0B000  OTADATA_BACKUP_OFFSET   ← 4 KB backup sector (written by main firmware)
           [entry1 — 32 bytes]
           [entry2 — 32 bytes]
           [zeros until...]
   0x40:  BACKUP_MAGIC (0xAA55AA55)
0x0C000  Partition table
0x0D000  NVS partition
   ...
0x10000  OTADATA_OFFSET          ← Live OTA data (2 × 4 KB sectors)
0x11000
   ...
[app partitions]
```

> **移植说明：** `OTADATA_BACKUP_OFFSET`（0xB000）必须位于 bootloader 结束位置之后、分区表（0xC000）之前，并且必须按 4 KB 对齐。移植到不同的开发板时，请重新计算该值，并在 `factory/main/main.c` 与主固件的 `esp444.cpp` 中保持完全一致。

> **构建要求：** factory 的 `sdkconfig` 中必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为备份偏移量低于第一个分区的边界。这是有意为之——factory 应用是一个特权恢复工具，直接管理闪存。

---

## 启动顺序

```mermaid
sequenceDiagram
    participant POR as 上电 / 复位
    participant BL as 引导程序
    participant FM as 主固件（app0/app1）
    participant FA as 工厂应用（app_main）
    participant Flash as SPI 闪存

    POR->>BL: 启动
    BL->>BL: 读取 otadata，选择活动分区
    BL->>FM: 启动主固件

    note over FM: [ESP444]收到 FACTORY 命令
    FM->>Flash: 将 otadata 备份写入 0xB000
    FM->>Flash: esp_ota_set_boot_partition("factory")
    FM->>FM: esp_restart()

    BL->>FA: 启动工厂应用

    FA->>Flash: restore_otadata_from_backup()
    note over FA: 读取 0xB040 处的魔数，<br/>将条目恢复到 0x10000，<br/>擦除备份扇区

    FA->>FA: factory_log_silence_sd_stack()
    FA->>FA: ek9716_init() + gfx_init()
    FA->>FA: buttons_init() [空操作]
    FA->>FA: encoder_init() [空操作]
    FA->>FA: touch_init() [GT911 通过 I2C]
    FA->>FA: buzzer_init() [空操作]
    FA->>FA: 探测 app1 分区是否存在
    FA->>FA: probe_sd_files()
    FA->>FA: draw_menu()
    FA->>FA: 进入主输入循环
```

---

## 主循环 — 输入分发

所有三种输入源（物理按键、编码器和触摸）都通过单一的 `dispatch_button()` 函数统一处理。由于该开发板上并未焊接物理按键和编码器，触摸路径是**运行时唯一有效的输入机制**。

```mermaid
flowchart TD
    LOOP([主循环节拍])

    LOOP --> SNAP{{"ifdef ENABLE_SNAPSHOT\nsnapshot_check()"}}
    SNAP --> ENC_READ["encoder_read()\n返回 0 - 无编码器"]
    ENC_READ --> ENC_ACT{enc != 0?}
    ENC_ACT -- "CW：正值" --> UP["menu_move(-1)\n向上滚动"]
    ENC_ACT -- "CCW：负值" --> DOWN["menu_move(+1)\n向下滚动"]
    ENC_ACT -- "0" --> BTN_WAIT["button_wait_press(100 ms)\n返回 BTN_NONE"]
    UP --> BTN_WAIT
    DOWN --> BTN_WAIT
    BTN_WAIT --> DISPATCH1["dispatch_button(BTN_NONE)\n空操作"]
    DISPATCH1 --> TOUCH_READ["touch_read() - GT911 已激活"]
    TOUCH_READ --> TOUCH_PRESS{"已按下且\n此前未\n按下？"}
    TOUCH_PRESS -- 是 --> HIT["touch_hint_hit_test(x, y)"]
    HIT --> VBTN{vbtn != BTN_NONE？}
    VBTN -- 是 --> FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - 空操作\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FEEDBACK --> DISPATCH2["dispatch_button(vbtn)"]
    DISPATCH2 --> ACTION{按钮}
    ACTION -- BTN_1 --> MU["menu_move(-1)"]
    ACTION -- BTN_2 --> MD["menu_move(+1)"]
    ACTION -- BTN_3 --> EXE["execute_selected_action()"]
    VBTN -- 否 --> LOOP
    TOUCH_PRESS -- 否 --> LOOP
    MU --> LOOP
    MD --> LOOP
    EXE --> LOOP
```

---

## 屏幕布局

逻辑画布为 480 px 宽 × 272 px 高（在外壳中为竖屏方向）。所有 Y 坐标常量都相对于 320 px 宽的竖屏参考开发板按 ×0.85 缩放（例如 `esp32_3248s035r`）。

```
┌─────────────────────────────────────────────────────────────────────────┐  y=0
│  ╔═══════════════════════════════════════════════════════════════════╗   │
│  ║         Recovery v1.2.3              (title, cyan)               ║   │  y=13
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=40
│  ║  Active: app0                        (yellow)                    ║   │  y=45
│  ║  SD: FW RES             (gray label / green FW / cyan RES)       ║   │  y=68
│  ║  ───────────────────────────────────────────────────────────     ║   │  y=88
│  ║                                                                  ║   │
│  ║  ██████████████████  Boot app0  (selected — blue highlight box)  ║   │  y=94
│  ║                       SD → app0                (green)           ║   │  y=128
│  ║                       SD → resources           (cyan)            ║   │  y=162
│  ║                                                                  ║   │
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║       Power off to cancel   (or transient status message)        ║   │  STATUS_Y
│  ║  ───────────────────────────────────────────────────────────     ║   │
│  ║                                                                  ║   │
│  ║    ◎ Up         ◎ Down       ✓ OK                               ║   │  BTN_HINT_CY
│  ╚═══════════════════════════════════════════════════════════════════╝   │  y=271
└─────────────────────────────────────────────────────────────────────────┘
```

### 虚拟按键栏几何结构

屏幕底部绘制了三个圆形触摸目标。命中检测在**图标中心之间的中点**处划分屏幕，而不是按屏幕宽度的三分之一划分，因为在这块较宽的画布上，图标集中在屏幕中部附近。

| 虚拟按键 | 中心 X 常量 | 图标 | 动作 |
|---|---|---|---|
| BTN_1（上） | `SCREEN_WIDTH/2 − 100` | ↑ 箭头 | `menu_move(-1)` |
| BTN_2（下） | `SCREEN_WIDTH/2` | ↓ 箭头 | `menu_move(+1)` |
| BTN_3（确定） | `SCREEN_WIDTH/2 + 100` | ✓ 对勾 | `execute_selected_action()` |

---

## 函数参考

### `app_main()`

ESP-IDF 应用程序入口点。协调完整的启动流程，并无限期运行主输入循环。永不返回。

### `restore_otadata_from_backup()`

```c
static bool restore_otadata_from_backup(void);
```

作为 `app_main()` 中的第一个操作调用，在任何硬件初始化之前。读取 `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET` 处的 4 字节魔数。如果魔数匹配 `0xAA55AA55`：

1. 从备份扇区读取两个 32 字节的 OTA 数据条目。
2. 擦除当前使用的 OTA 数据区域（`OTADATA_OFFSET` 处的两个 4 KB 扇区）。
3. 回写任何非空的条目。
4. 擦除备份扇区，以免下次重启时重复执行恢复。

如果找到备份并执行了操作，则返回 `true`。

### `boot_partition(const char *label)`

查找指定的应用程序分区，调用 `esp_ota_set_boot_partition()`，然后调用 `esp_restart()`。如果未找到分区或 OTA 调用失败，则记录错误并返回，不重启。

### `probe_sd_files()`

挂载 SD 卡，探测 `esp3dfw.bin` 和 `ui_resources.bin`，然后卸载。设置模块级标志 `sd_has_fw` 和 `sd_has_res`，供 `draw_sd_indicators()` 在菜单标题中显示 SD 内容提示。

### `touch_hint_hit_test(int x, int y)`

返回触摸坐标对应的虚拟 `button_id_t`（`BTN_1` / `BTN_2` / `BTN_3` / `BTN_NONE`）。仅当 `y >= BTN_HINT_BASE_Y` 时触发。列边界计算为 `BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3` 之间的中点。

### `dispatch_button(button_id_t btn)`

所有输入源的统一处理程序。将 `BTN_1` 映射为 `menu_move(-1)`，`BTN_2` 映射为 `menu_move(+1)`，`BTN_3` 映射为 `execute_selected_action()`。忽略 `BTN_NONE`。

### `execute_selected_action()`

读取 `menu_items[menu_selected].action` 并调用相应的操作函数（`action_boot_partition`、`action_sd_update` 或 `action_sd_update_res`）。

---

## SD 卡更新操作

### `action_sd_update(const char *target_label)`

使用 ESP-IDF OTA API（`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`）将 `esp3dfw.bin` 从 SD 卡流式写入指定的 OTA 应用程序分区。以 1 KB 块进行读写；在百分比每次变化时调用 `draw_progress()`。成功时：

- 将启动分区设置为更新后的目标。
- 将 `esp3dfw.bin` 重命名为 `esp3dfw.ok`。
- 2 秒后重启。

失败时：
- 将 `esp3dfw.bin` 重命名为 `esp3dfw.bad`。
- 3 秒后返回恢复菜单。
- 重新探测 SD 文件以刷新标题指示器。

### `action_sd_update_res()`

使用 `esp_partition_erase_range` + `esp_partition_write` 将 `ui_resources.bin` 从 SD 卡直接流式写入 `ui_resources` 数据分区。读取并记录 16 字节的构建头（`"ESP3"` + 12 字符变体字符串），以便在刷写前检测变体不匹配。成功时：

- 将 `ui_resources.bin` 重命名为 `ui_resources.ok`。
- 2 秒后重启。

失败时：
- 将 `ui_resources.bin` 重命名为 `ui_resources.bad`。
- 返回恢复菜单。

---

## SD 文件命名约定

| 路径 | 用途 |
|---|---|
| `/sdcard/esp3dfw.bin` | 要刷写的主固件镜像 |
| `/sdcard/esp3dfw.ok` | 刷写成功后由 `.bin` 重命名而来 |
| `/sdcard/esp3dfw.bad` | 刷写失败后由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bin` | UI 资源分区镜像 |
| `/sdcard/ui_resources.ok` | 刷写成功后重命名 |
| `/sdcard/ui_resources.bad` | 刷写失败后重命名 |
| `/sdcard/snap%03d.raw` | 调试快照（如果定义了 `ENABLE_SNAPSHOT`） |

---

## SD 固件刷写 —— 时序图

```mermaid
sequenceDiagram
    participant User as 用户（触摸）
    participant MAIN as main.c
    participant GFX as gfx.c
    participant SD as sdcard.c
    participant OTA as esp_ota_ops

    User->>MAIN: 选中“SD 转 app0”后点按 OK（BTN_3）
    MAIN->>GFX: draw_flashing_screen()
    MAIN->>SD: sdcard_mount()
    SD-->>MAIN: ESP_OK
    MAIN->>SD: fopen("/sdcard/esp3dfw.bin", "rb")
    SD-->>MAIN: FILE*
    MAIN->>OTA: esp_ota_begin(app0_part, fw_size, &handle)
    OTA-->>MAIN: ESP_OK

    loop 每 1 KB 数据块
        MAIN->>SD: fread(buf, 1, 1024, file)
        MAIN->>OTA: esp_ota_write(handle, buf, read_len)
        MAIN->>GFX: draw_progress(percent)
    end

    MAIN->>OTA: esp_ota_end(handle)
    MAIN->>OTA: esp_ota_set_boot_partition(app0_part)
    MAIN->>GFX: draw_result(true, "Success! Rebooting...")
    MAIN->>SD: 将 esp3dfw.bin 重命名为 esp3dfw.ok
    MAIN->>SD: sdcard_unmount()
    MAIN->>MAIN: vTaskDelay(2000 ms) + esp_restart()
```

---

## 快照子系统（可选 — `ENABLE_SNAPSHOT`）

使用 `ENABLE_SNAPSHOT` 编译时，按下 GPIO0（ESP32-S3 模块上的 BOOT 按钮）会触发一次全屏捕获并保存到 SD 卡。

```mermaid
flowchart LR
    GPIO0["GPIO0 BOOT 按钮\n被按下"] --> SC["snapshot_check()\n50 毫秒消抖"]
    SC --> SN["snap_find_next_number()\n查找下一个空闲的\nSD 卡上的 snap###.raw"]
    SN --> MT["sdcard_mount()"]
    MT --> BEG["gfx_snapshot_begin(path)\n打开 .raw 文件\n写入头部：宽+高，u32 小端\n用黑色预填充帧"]
    BEG --> RD["全屏重绘：\ndraw_menu() 或\ndraw_flashing_screen() + draw_progress()"]
    RD --> SW["重绘期间每个 gfx 图元\n都会调用 snap_write()，像素\n按正确的行×列偏移写入 .raw"]
    SW --> END["gfx_snapshot_end()\n关闭文件，计数器加一"]
    END --> WAIT["等待 GPIO0 释放\n+ 50 毫秒消抖"]
```

**原始文件格式：** `[width: u32 LE][height: u32 LE][RGB565 pixels, row-major, native byte order]`

使用 `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py` 将 `.raw` 文件转换为 PNG。

状态变量 `s_snap_in_flash` 和 `s_flash_last_percent` 确保即使在更新过程中触发，快照也能重绘正确的屏幕（刷写进行中或空闲菜单）。

---

## 日志系统

### `FACTORY_LOGD` 宏（`factory_log.h`）

一个**编译期日志开关**，独立于主 `sdkconfig` 日志级别：

```c
#if FACTORY_LOG_LEVEL          // Controlled by ENABLE_FACTORY_DEBUG_LOG in CMakeLists.txt
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`ESP_LOGW` 和 `ESP_LOGE` 始终处于活动状态，不受 `FACTORY_LOG_LEVEL` 影响。

### `factory_log_silence_sd_stack()`

作为 `app_main()` 中的第一条语句调用。它在运行时屏蔽 ESP-IDF SD/FATFS 内部的详细日志标签，防止 SD 栈的冗余输出在调试构建中掩盖工厂应用的逻辑：

```
sdmmc  vfs_fat_sdmmc  sdmmc_periph  sdmmc_req
sdmmc_common  fatfs  sdspi  sd_diskio
```

---

## 与同类开发板模块的对比

本模块在架构上与同类开发板的工厂应用主模块完全相同。与参考实现相比的主要差异：

| 特性 | pibot_pendant_v1_0 | esp32s3_8048s070c |
|---|---|---|
| 显示驱动 | ILI9341（SPI） | EK9716（RGB 并口） |
| 触摸控制器 | 电阻式 / 无 | GT911 电容式（I2C） |
| 物理按键 | 有（GPIO） | 无 — `GPIO_NUM_NC` |
| 编码器 | 有（PCNT） | 无 — `GPIO_NUM_NC` |
| 蜂鸣器 | 有（GPIO） | 无 — `GPIO_NUM_NC` |
| 自定义引导程序 | 有（长按物理按键） | 无 — 仅软件触发 |
| 虚拟按键栏 | 有（触摸回退） | 有（主要且唯一的输入方式） |
| 屏幕逻辑分辨率 | 320 × 480 竖屏 | 480 × 272 竖屏（已旋转） |
| 布局 Y 缩放 | 1.0×（参考） | 约为参考的 0.85× |

具有类似配置的开发板（RGB 面板、仅触摸、无引导程序钩子）包括 `esp32s3_8048s043c`、`esp32s3_8048s050c` 和 `esp32s3_8048_touch_lcd_7`。它们的工厂应用主模块遵循相同的模式。

---

## 构建配置

### 功能开关（CMakeLists.txt）

| 开关 | 作用 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | 设置 `FACTORY_LOG_LEVEL=1`；启用 `FACTORY_LOGD` 输出 |
| `ENABLE_SNAPSHOT` | 启用 GPIO0 快照捕获；在主循环和刷写操作各处添加 `snapshot_check()` 调用 |
| `ENABLE_CUSTOM_BOOT_LOADER` | 本板**未设置** — 工厂入口仅由软件触发 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | 工厂 sdkconfig 中**必需**，以允许直接向 OTA 备份恢复所使用的预分区区域写入闪存 |

### 关键编译期常量（`main.c`）

| 常量 | 值 | 说明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 活动 OTA 数据闪存地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每扇区 4 KB |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 由主固件写入的备份扇区地址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内的魔数偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 确认存在有效备份的哨兵值 |
| `MENU_START_Y` | `94` | 第一个菜单项的 Y 像素位置 |
| `MENU_ITEM_H` | `34` | 每个菜单项的高度（像素） |
| `BTN_CIRCLE_R` | `30` | 虚拟按钮圆的半径 |
| `BTN_HINT_CX1/2/3` | `SW/2−100`、`SW/2`、`SW/2+100` | 三个虚拟按钮的 X 中心 |

---

## 相关文档

- [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md) — GFX 绘制层与快照文件写入器（`gfx.c`）
- [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) — 触摸（GT911）、按键、编码器、蜂鸣器驱动
- [`esp32s3_8048s070c_factory_app_storage`](esp32s3_8048s070c_factory_app_storage.md) — SD 卡 SPI FATFS 挂载/卸载（`sdcard.c`）
- [`esp32s3_8048s070c_factory_app_tools`](esp32s3_8048s070c_factory_app_tools.md) — 闪存辅助脚本与快照转换器
- [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) — 开发板支持包（仅由主固件使用，本工厂应用不使用）
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — 参考实现（物理按键、ILI9341 SPI 显示屏）
- `docs/Factory/` — 工厂应用与引导程序设计文档
- `docs/architecture/display_drivers.md` — EK9716 RGB 面板驱动、方向与旋转语义
