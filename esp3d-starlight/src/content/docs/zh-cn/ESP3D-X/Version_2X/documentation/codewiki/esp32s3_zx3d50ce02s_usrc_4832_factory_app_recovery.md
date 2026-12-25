---
title: "ESP32S3-ZX3D50CE02S-USRC-4832 工厂恢复模块"
---

# ESP32S3-ZX3D50CE02S-USRC-4832 工厂恢复模块

## 概述

`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery` 模块是嵌入在 ESP32S3-ZX3D50CE02S-USRC-4832 开发板工厂分区中的**恢复应用程序逻辑**。它提供了一个极简的、可通过触摸导航的菜单，独立于主固件运行，从而可以在现场通过基于 SD 卡的固件与资源更新来恢复设备，并支持手动选择启动分区。

本模块是上级 [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 的恢复子模块，由两个文件实现：

| 文件 | 用途 |
|---|---|
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | 恢复应用程序：菜单、OTA 恢复、SD 刷写、界面渲染 |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/factory_log.h` | 编译期调试日志开关控制与 SD 栈静音 |

---

## 开发板特定限制

该开发板**没有实体按键、没有编码器，也没有蜂鸣器**——对应的 GPIO 引脚均为 `GPIO_NUM_NC`。导航完全**基于触摸**，使用渲染在屏幕底部的三个虚拟屏幕按钮。

| 硬件 | 是否存在 | 详情 |
|---|---|---|
| 显示屏 | ✅ | ST7796、480×320、Intel 8080（I80）并行总线 |
| 触摸 | ✅ | FT5x06、I2C |
| 实体按键 | ❌ | 全部为 `GPIO_NUM_NC` |
| 旋转编码器 | ❌ | 全部为 `GPIO_NUM_NC` |
| 蜂鸣器 | ❌ | `GPIO_NUM_NC` |
| SD 卡 | ✅ | SPI 总线、FAT 文件系统、挂载于 `/sdcard` |
| 快照（GPIO0） | 可选 | `ENABLE_SNAPSHOT` 编译标志 |

> **共用复位线**：`TFT_RST_PIN` 会同时复位 ST7796 显示屏面板和 FT5x06 触摸控制器。`st7796_i80_init()` 必须始终在 `touch_init()` **之前**运行。驱动详情请参见[显示子模块](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md)。

按键/编码器/蜂鸣器的驱动代码**与其他开发板完全相同**（例如 `pibot_pendant_v1_0`），当 GPIO 为 `GPIO_NUM_NC` 时仅执行空操作，因此同一份固件源码可以为所有变体顺利编译。

---

## 模块架构

```mermaid
graph TD
    subgraph Recovery["恢复模块（main.c + factory_log.h）"]
        APP["app_main()"]
        OTA["restore_otadata_from_backup()"]
        MENU["菜单系统\ndraw_menu / draw_menu_item\nmenu_move / menu_select"]
        DISPATCH["dispatch_button()"]
        ACTIONS["操作\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()"]
        TOUCH_HIT["touch_hint_hit_test()"]
        STATUS["show_status() / clear_status()"]
        PROGRESS["draw_progress() / draw_result()"]
        SNAP["快照系统\nsnapshot_take() / snapshot_check()\nsnap_find_next_number()"]
        LOG["factory_log_silence_sd_stack()"]
    end

    subgraph Display["显示子模块"]
        GFX["gfx.c\ngfx_clear / fill_rect / draw_string\ngfx_hline / vline / rect\ngfx_snapshot_begin / end"]
        ST7796["st7796_i80.c\nst7796_i80_init()\nst7796_i80_flush()"]
    end

    subgraph Input["输入子模块"]
        BTN["buttons.c\nbuttons_init()\nbutton_wait_press()"]
        ENC["encoder.c\nencoder_init()\nencoder_read()"]
        TCH["touch.c\ntouch_init()\ntouch_read()"]
        BUZ["buzzer.c\nbuzzer_init()\nbuzzer_beep_short()"]
    end

    subgraph Storage["存储"]
        SD["sdcard.c\nsdcard_mount()\nsdcard_unmount()"]
        FLASH["ESP-IDF 闪存\nesp_ota_begin/write/end\nesp_partition_write\nesp_flash_read/write"]
    end

    APP --> LOG
    APP --> OTA
    APP --> ST7796
    APP --> GFX
    APP --> BTN
    APP --> ENC
    APP --> TCH
    APP --> BUZ
    APP --> MENU
    APP --> DISPATCH

    MENU --> GFX
    MENU --> STATUS
    MENU --> PROGRESS

    DISPATCH --> MENU
    DISPATCH --> ACTIONS

    TOUCH_HIT --> DISPATCH

    ACTIONS --> SD
    ACTIONS --> FLASH
    ACTIONS --> GFX

    OTA --> FLASH
    SNAP --> SD
    SNAP --> GFX
```

---

## 启动顺序

`app_main()` 执行严格的初始化序列。由于显示与触摸共用复位线，该顺序至关重要。

```mermaid
sequenceDiagram
    participant OS as FreeRTOS / ESP-IDF
    participant APP as app_main()
    participant LOG as factory_log.h
    participant OTA as OTA 恢复
    participant DISP as ST7796 I80
    participant GFX as gfx.c
    participant IN as 按键 / 编码器 / 触摸 / 蜂鸣器
    participant SD as sdcard.c

    OS->>APP: app_main() 被调用
    APP->>LOG: factory_log_silence_sd_stack()
    Note over LOG: 在运行时屏蔽 sdmmc / vfs_fat / sdspi 标签
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: 读取 0xB040 处的魔数<br/>恢复 0x10000 处的 otadata<br/>清除备份扇区
    APP->>DISP: st7796_i80_init()
    Note over DISP: 同时复位显示屏和触摸控制器<br/>（共用 TFT_RST_PIN）
    APP->>APP: gpio_config(TFT_LED) + gpio_set_level HIGH
    APP->>GFX: gfx_init()
    APP->>IN: buttons_init() - 空操作（GPIO_NUM_NC）
    APP->>IN: encoder_init() - 空操作（GPIO_NUM_NC）
    APP->>IN: touch_init()
    Note over IN: FT5x06 通过 I2C<br/>必须在 st7796_i80_init() 之后运行
    APP->>IN: buzzer_init() - 空操作（GPIO_NUM_NC）
    APP->>APP: 检测分区（app1 是否存在？）
    APP->>APP: 构建 menu_items[]
    APP->>SD: probe_sd_files()
    Note over SD: 检查 /sdcard/esp3dfw.bin<br/>和 /sdcard/ui_resources.bin
    APP->>GFX: draw_menu()
    APP->>APP: 进入主事件循环
```

---

## OTA 数据备份与恢复

这是启动时执行的第一项关键操作。主固件（`esp444.cpp`）在切换到工厂分区之前，会先将 OTA 分区表条目备份到一个保留的 flash 区域。恢复应用在启动时还原该备份，从而确保从恢复模式重新上电后，设备总能回到正确的固件槽位。

```mermaid
flowchart TD
    START([app_main 开始])
    READ_MAGIC["在 0xB000 + 0x40\nOTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET 处读取 4 字节"]
    CHECK_MAGIC{magic == 0xAA55AA55？}
    NO_BACKUP["日志：未找到备份\n返回 false"]
    READ_ENTRIES["从 0xB000 读取 entry1[32]\n从 0xB020 读取 entry2[32]"]
    CHECK_EMPTY{两个条目\n是否都填充为 0xFF？}
    SKIP["跳过恢复 → 转到 clear_backup"]
    ERASE_OTA["擦除位于 0x10000 的 otadata 扇区 1\n擦除位于 0x11000 的 otadata 扇区 2"]
    WRITE_OTA["将 entry1 写入 0x10000\n将 entry2 写入 0x11000\n（如果非空）"]
    CLEAR_BACKUP["擦除位于 0xB000 的备份扇区"]
    DONE([继续启动])

    START --> READ_MAGIC --> CHECK_MAGIC
    CHECK_MAGIC -- 否 --> NO_BACKUP --> DONE
    CHECK_MAGIC -- 是 --> READ_ENTRIES --> CHECK_EMPTY
    CHECK_EMPTY -- 是 --> SKIP --> CLEAR_BACKUP
    CHECK_EMPTY -- 否 --> ERASE_OTA --> WRITE_OTA --> CLEAR_BACKUP
    CLEAR_BACKUP --> DONE
```

**Flash 布局常量** —— 必须与主固件中的 `esp444.cpp` 完全一致：

| 常量 | 值 | 说明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 活动 OTA 数据区起始位置 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每个 OTA 条目扇区 4 KB |
| `OTADATA_ENTRY_SIZE` | `32` | 每个 OTA 条目的字节数 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份区（分区前空间，位于 `0xC000` 之下） |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数的字节偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 存在性标记值 |

> ⚠️ **工厂 sdkconfig 中必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。默认情况下，擦除 `0xB000`（位于 `0xD000` 处第一个分区之下）会被中止。工厂应用是直接管理 flash 的特权恢复工具，因此这一需要显式启用的设置是有意为之。

---

## 恢复菜单系统

该菜单是一个简单的索引列表，带选中高亮，直接通过 GFX 层渲染 —— 不使用 LVGL，除 `vTaskDelay` 之外也不依赖 FreeRTOS 调度器。所有菜单状态都保存在模块级全局变量中。

### 菜单数据模型

```c
typedef struct {
    const char   *label;    // Display text
    menu_action_t action;   // Action identifier (enum)
    uint16_t      color;    // Text color when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Max 8 items
static int menu_count    = 0;
static int menu_selected = 0;
```

### 动态构建的菜单项

| 菜单项标签 | 条件 | 动作枚举 |
|---|---|---|
| `Boot app0` | 始终 | `MENU_ACTION_BOOT_APP0` |
| `Boot app1` | 仅在找到 `app1` 分区时 | `MENU_ACTION_BOOT_APP1` |
| `SD -> app0` | 始终 | `MENU_ACTION_SD_UPDATE_APP0` |
| `SD -> app1` | 仅在找到 `app1` 分区时 | `MENU_ACTION_SD_UPDATE_APP1` |
| `SD -> resources` | 始终 | `MENU_ACTION_SD_UPDATE_RES` |

> 该开发板出厂时只有 `app0`。只有分区表中包含 `app1` 时，才会出现 `app1` 相关项。

### 屏幕布局

```
┌──────────────────────────────────────────────────────────────┐  y=0
│              Recovery vX.Y.Z                                  │
│                                                               │  y=40
├───────────────────────────────────────────────────────────────┤
│              Active: app0                                     │  y=45
│ SD: FW RES                                                    │  y=68
├───────────────────────────────────────────────────────────────┤  y=88
│ ▌ Boot app0           (selected - highlight box)             │  y=94
│   Boot app1                                                   │  y=128
│   SD -> app0                                                  │  y=162
│   SD -> app1                                                  │  y=196
│   SD -> resources                                             │  y=230
├───────────────────────────────────────────────────────────────┤  STATUS_Y-7
│              Power off to cancel                              │  STATUS_Y
├───────────────────────────────────────────────────────────────┤  BTN_HINT_BASE_Y
│           (▲)          (▼)          (✓)                      │
└──────────────────────────────────────────────────────────────┘  y=320
```

**布局常量**（480×320 画布，8×16 字体）：

| 常量 | 值 | 说明 |
|---|---|---|
| `SCREEN_WIDTH` | 480 | 来自 `hw_config.h` |
| `SCREEN_HEIGHT` | 320 | 来自 `hw_config.h` |
| `MENU_START_Y` | 94 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 34 | 每个菜单项行的像素数 |
| `MENU_PAD_X` | 20 | 左右内边距 |
| `FONT_WIDTH` | 8 | 字形宽度（像素） |
| `FONT_HEIGHT` | 16 | 字形高度（像素） |
| `BTN_CIRCLE_R` | 22 | 虚拟按钮圆形半径 |
| `BTN_HINT_H` | `2*R+9` | 按钮提示栏总高度 |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 页脚 / 状态文本的 Y 坐标 |
| `MENU_HIGHLIGHT` | `RGB565(0,80,160)` | 深蓝色选中框填充色 |
| `MENU_HIGHLIGHT_TXT` | `RGB565(80,160,255)` | 亮蓝色选中标签 |

---

## 输入处理与事件循环

主循环同时轮询三种输入源：编码器、物理按钮和触摸屏。三者最终都以 `button_id_t` 汇聚到 `dispatch_button()`，因此无论输入源是什么，动作逻辑都保持统一。

```mermaid
flowchart TD
    LOOP([主循环迭代])
    SNAP_CHK["snapshot_check()\n#ifdef ENABLE_SNAPSHOT"]
    ENC["encoder_read()"]
    ENC_UP{enc > 0？}
    ENC_DN{enc < 0？}
    BTN["button_wait_press(100ms)"]
    TCH["touch_read()"]
    TCH_PRESS{pressed &&\n之前未按下？}
    HIT["touch_hint_hit_test(x, y)"]
    HIT_VALID{vbtn != BTN_NONE？}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short() - 空操作\nvTaskDelay(80ms)\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn / vbtn)"]
    MENU_UP["menu_move(-1) → 上"]
    MENU_DN["menu_move(+1) → 下"]
    EXEC["execute_selected_action()"]

    LOOP --> SNAP_CHK --> ENC
    ENC --> ENC_UP
    ENC_UP -- 是 --> MENU_UP --> BTN
    ENC_UP -- 否 --> ENC_DN
    ENC_DN -- 是 --> MENU_DN --> BTN
    ENC_DN -- 否 --> BTN
    BTN -->|BTN_1| DISPATCH
    BTN -->|BTN_2| DISPATCH
    BTN -->|BTN_3| DISPATCH
    BTN -->|BTN_NONE| TCH
    TCH --> TCH_PRESS
    TCH_PRESS -- 否 --> LOOP
    TCH_PRESS -- 是 --> HIT --> HIT_VALID
    HIT_VALID -- 否 --> LOOP
    HIT_VALID -- 是 --> FEEDBACK --> DISPATCH
    DISPATCH -->|BTN_1| MENU_UP
    DISPATCH -->|BTN_2| MENU_DN
    DISPATCH -->|BTN_3| EXEC
    EXEC --> LOOP
    MENU_UP --> LOOP
    MENU_DN --> LOOP
```

### 虚拟按钮触摸命中检测

三个虚拟按钮（上 / 下 / 确定）在屏幕上水平居中。命中检测使用**图标中心之间的中点**来划分屏幕，而不是按屏幕宽度三等分，以正确处理图标间距不均匀的情况。

```
Screen width: 480 px

  BTN_HINT_CX1 = 240 - 100 = 140   (▲ up)
  BTN_HINT_CX2 = 240             = 240   (▼ down)
  BTN_HINT_CX3 = 240 + 100 = 340   (✓ ok)

  boundary_1_2 = (140 + 240) / 2 = 190
  boundary_2_3 = (240 + 340) / 2 = 290

  Touch zones (y >= BTN_HINT_BASE_Y only):
    x < 190         -> BTN_1 (up)
    190 <= x < 290  -> BTN_2 (down)
    x >= 290        -> BTN_3 (ok)
```

---

## SD 卡固件刷写流程

`action_sd_update(target_label)` 使用 ESP-IDF OTA API 将 `/sdcard/esp3dfw.bin` 刷写到指定的 OTA 应用程序分区。

```mermaid
sequenceDiagram
    participant U as 用户（BTN_3）
    participant M as main.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA API
    participant FLASH as SPI Flash

    U->>M: execute_selected_action() -> action_sd_update("app0")
    M->>M: esp_partition_find_first(TYPE_APP, ANY, "app0")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/esp3dfw.bin", "rb")
    M->>M: 校验大小：> 0 且 <= 分区大小
    M->>M: draw_flashing_screen()
    M->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 1 KB 数据块
        M->>M: fread(buf, 1, 1024, file)
        M->>OTA: esp_ota_write(handle, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>OTA: esp_ota_end(handle)
    M->>OTA: esp_ota_set_boot_partition(update_part)
    M->>M: 将 esp3dfw.bin 重命名为 esp3dfw.ok（失败时改为 .bad）
    M->>SD: sdcard_unmount()
    alt 成功
        M->>M: draw_result(true, "Success! Rebooting...")
        M->>FLASH: esp_restart()
    else 失败
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

**SD 文件命名约定：**

| 文件 | 作用 |
|---|---|
| `/sdcard/esp3dfw.bin` | 输入 —— 待刷写的固件二进制文件 |
| `/sdcard/esp3dfw.ok` | 输出 —— 成功时由 `.bin` 重命名而来 |
| `/sdcard/esp3dfw.bad` | 输出 —— 失败时由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bin` | 输入 —— 待刷写的 UI 资源二进制文件 |
| `/sdcard/ui_resources.ok` | 输出 —— 成功时由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bad` | 输出 —— 失败时由 `.bin` 重命名而来 |

---

## SD 卡资源刷写流程

`action_sd_update_res()` 通过直接擦除并写入分区的方式，将 `/sdcard/ui_resources.bin` 刷写到 `ui_resources` 数据分区（不使用 OTA API，因为这是数据分区）。

```mermaid
sequenceDiagram
    participant M as main.c
    participant SD as sdcard.c
    participant PART as ESP-IDF 分区 API

    M->>PART: esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")
    M->>SD: sdcard_mount()
    M->>M: fopen("/sdcard/ui_resources.bin", "rb")
    M->>M: 读取 16 字节构建头
    Note over M: 字节 0-3：'ESP3' 魔数<br/>字节 4-15：12 字符变体字符串<br/>记录变体，若无头则告警
    M->>M: 校验文件大小：> 0 且 <= 分区大小
    M->>M: draw_flashing_screen()
    M->>PART: esp_partition_erase_range(res_part, 0, res_part->size)
    loop 1 KB 块
        M->>M: fread(buf, 1, 1024, file)
        M->>PART: esp_partition_write(res_part, offset, buf, read_len)
        M->>M: draw_progress(percent)
    end
    M->>M: 将 ui_resources.bin 重命名为 .ok 或 .bad
    M->>SD: sdcard_unmount()
    alt 成功
        M->>M: draw_result(true, "Done! Rebooting...")
        M->>M: esp_restart()
    else 失败
        M->>M: draw_result(false, "FAILED! Power cycle.")
        M->>M: probe_sd_files() + draw_menu()
    end
```

> **构建头**：`generate_resources.py` 生成的 `ui_resources.bin` 文件带有 16 字节前缀：字节 0–3 为 `"ESP3"`，字节 4–15 为 12 个字符的空字符填充变体字符串，用于标识固件类型和传输方式。这使得可以尽早发现变体错误的二进制文件。没有该头的旧版二进制文件仍会被接受，但会记录一条日志警告。

---

## 启动分区选择流程

`action_boot_partition(label)` 使用 `esp_ota_set_boot_partition()` 将下一次启动重定向到指定分区，然后立即重启。

```mermaid
flowchart LR
    A["User selects\nBoot app0 or Boot app1"] --> B["show_status('Booting appX...')"]
    B --> C["vTaskDelay(500 ms)"]
    C --> D["esp_partition_find_first(label)"]
    D -- 找到 --> E["esp_ota_set_boot_partition()"]
    E -- 正常 --> F["esp_restart()"]
    D -- 未找到 --> G["show_status('appX not found!', RED)"]
    E -- 失败 --> G
    G --> H[返回菜单]
```

---

## SD 探测与状态指示

在渲染初始菜单之前，`probe_sd_files()` 会挂载 SD 卡，检查固件二进制文件和资源二进制文件是否都存在，然后卸载。两个全局标志保存该结果：

```c
static bool sd_has_fw  = false;   // /sdcard/esp3dfw.bin exists
static bool sd_has_res = false;   // /sdcard/ui_resources.bin exists
```

`draw_sd_indicators()` 在 y=68 处渲染一行状态信息——固件存在时 `FW` 显示为绿色，资源存在时 `RES` 显示为青色——让用户在选择更新操作之前立即获得可视确认。

---

## 快照系统（可选）

编译时启用 `ENABLE_SNAPSHOT` 后，按下物理 BOOT 按钮（GPIO0）会将原始截图保存到 SD 卡。这是一项开发与诊断辅助功能——它在菜单显示期间和刷写进度界面期间都能工作。

```mermaid
flowchart TD
    CHK["snapshot_check()\n每次循环迭代时调用"]
    GPIO{GPIO0 为低电平？}
    DEB1["vTaskDelay(50 ms) 消抖"]
    STILL{仍为低电平？}
    TAKE["snapshot_take()"]
    WAIT["等待 GPIO0 释放\n+ 50 ms 消抖"]
    SKIP([返回])

    CHK --> GPIO
    GPIO -- 否 --> SKIP
    GPIO -- 是 --> DEB1 --> STILL
    STILL -- 否 --> SKIP
    STILL -- 是 --> TAKE --> WAIT --> SKIP

    subgraph TAKE_DETAIL["snapshot_take() 内部逻辑"]
        SD_MOUNT["sdcard_mount()"]
        FIND_N["snap_find_next_number()\n扫描 snap000.raw 至 snap999.raw"]
        GFX_BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\n写入文件头：width(u32-LE) + height(u32-LE)\n将剩余字节预填充为零"]
        REDRAW["全屏重绘\ndraw_menu() 或 draw_flashing_screen()\n若处于闪烁过程中则调用 draw_progress()\n所有 gfx_* 调用也会通过 snap_write() 写入"]
        GFX_END["gfx_snapshot_end() - 关闭文件"]
    end

    TAKE --> SD_MOUNT --> FIND_N --> GFX_BEGIN --> REDRAW --> GFX_END
```

**原始文件格式**：4 字节小端宽度 + 4 字节小端高度 + `width × height × 2` 字节的 RGB565 像素数据，按行主序排列（无压缩；480×320 = 每个文件 300 KB）。

---

## 调试日志系统

`factory_log.h` 提供了一个两级日志系统，具有独立的编译期与运行时控制。

```mermaid
flowchart LR
    COMPILE{"ENABLE_FACTORY_DEBUG_LOG\n在 CMakeLists.txt 中设置"}
    LEVEL1["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD 映射为 ESP_LOGI\nsdkconfig 上限提升至 INFO"]
    LEVEL0["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD 为空操作\nsdkconfig.prod_log 抑制\nIDF 启动横幅"]
    RUNTIME["运行时调用 factory_log_silence_sd_stack()\n将 esp_log_level_set 设为 NONE，适用于：\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common / fatfs\nsdspi / sd_diskio"]

    COMPILE -- 开启 --> LEVEL1 --> RUNTIME
    COMPILE -- 关闭 --> LEVEL0 --> RUNTIME
```

> `ESP_LOGW` 和 `ESP_LOGE` **始终处于活动状态**，不受 `FACTORY_LOG_LEVEL` 影响。只有常规信息/进度日志（`FACTORY_LOGD`）受该设置控制。SD 协议栈静音函数始终会被调用，因为调试构建会在全局范围内提高 sdkconfig 上限——这会让 IDF 内部的 SD 日志重新变得可见——而工厂应用只关心自身的逻辑。

---

## 组件关系

```mermaid
graph LR
    THIS["esp32s3_zx3d50ce02s_usrc_4832\n_factory_app_recovery\nmain.c + factory_log.h"]

    DISPLAY["显示子模块\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_display\nst7796_i80.c + gfx.c"]

    INPUT["输入子模块\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_input\nbuttons.c + encoder.c\ntouch.c + buzzer.c"]

    FLASH_TOOLS["Flash Tools 子模块\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app_flash_tools\nflash_all.py + flash_factory.py"]

    PARENT["父模块\nesp32s3_zx3d50ce02s_usrc_4832\n_factory_app\nsdcard.c + 所有子模块"]

    ESPIDF["ESP-IDF API\nesp_ota_ops\nesp_partition\nesp_flash\nesp_vfs_fat / sdmmc"]

    THIS -->|"通过其渲染"| DISPLAY
    THIS -->|"通过其读取输入"| INPUT
    THIS -->|"读取 / 写入 SD"| ESPIDF
    THIS -->|"管理分区"| ESPIDF
    THIS -.->|"由其部署"| FLASH_TOOLS
    THIS -->|"是……的一部分"| PARENT
```

另请参阅：
- [显示子模块](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) — ST7796 I80 驱动与 GFX 绘图基元
- [输入子模块](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — 按键、编码器、触摸和蜂鸣器驱动
- [刷写工具](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — 用于将工厂分区刷写到设备上的 Python 脚本

---

## 关键函数参考

| 函数 | 文件 | 说明 |
|---|---|---|
| `app_main()` | `main.c` | 恢复入口点；完整的硬件初始化 + 事件循环 |
| `restore_otadata_from_backup()` | `main.c` | 从 flash 备份恢复 OTA 表；在 `app_main` 中首次调用 |
| `boot_partition(label)` | `main.c` | 按标签设置 OTA 启动目标并触发 `esp_restart()` |
| `action_boot_partition(label)` | `main.c` | UI 封装：显示状态消息，调用 `boot_partition()` |
| `action_sd_update(label)` | `main.c` | 应用分区的完整 SD → OTA 刷写流程 |
| `action_sd_update_res()` | `main.c` | `ui_resources` 数据分区的完整 SD → 直接写入刷写流程 |
| `probe_sd_files()` | `main.c` | 挂载 SD，检查 `esp3dfw.bin` / `ui_resources.bin`，然后卸载 |
| `draw_menu()` | `main.c` | 全屏重绘：页眉 + 分区信息 + 条目 + 页脚 + 按键栏 |
| `draw_menu_item(index)` | `main.c` | 渲染一行菜单，可选绘制选中高亮框 |
| `draw_header()` | `main.c` | 清屏，绘制双线边框、标题字符串和分隔线 |
| `draw_footer_zone()` | `main.c` | 渲染状态消息，或默认的 "Power off to cancel" 文本 |
| `draw_sd_indicators()` | `main.c` | 根据 SD 探测状态渲染 `FW`（绿色）/ `RES`（青色）标签 |
| `draw_button_hints()` | `main.c` | 渲染 3 个带图标和分隔线的虚拟按键圆圈 |
| `draw_button_hint_at(cx,cy,btn,color)` | `main.c` | 在给定中心坐标处绘制一个按键圆圈 + 图标 |
| `draw_button_hint_pressed(btn)` | `main.c` | 短暂改变一个虚拟按键的颜色，提供按下反馈 |
| `draw_progress(percent)` | `main.c` | 在刷写操作期间更新进度条 |
| `draw_result(ok, msg)` | `main.c` | 在刷写操作后显示成功或失败结果 |
| `draw_flashing_screen()` | `main.c` | 显示 "Flashing... Do NOT power off!" 全屏警告 |
| `menu_move(direction)` | `main.c` | 以 ±1 移动选择并循环回绕；清除状态 |
| `menu_select(index)` | `main.c` | 设置选择索引，清除状态，重绘受影响的行 |
| `dispatch_button(btn)` | `main.c` | 将 BTN_1→上、BTN_2→下、BTN_3→执行 进行映射；单一分发点 |
| `execute_selected_action()` | `main.c` | 调用当前高亮菜单项对应的动作 |
| `touch_hint_hit_test(x, y)` | `main.c` | 将触摸坐标映射为虚拟 BTN_1/2/3 或 BTN_NONE |
| `show_status(msg, color)` | `main.c` | 存储状态消息并在页脚区域渲染 |
| `clear_status()` | `main.c` | 清除状态消息；页脚恢复为 "Power off to cancel" |
| `snapshot_take()` | `main.c` | 将原始 RGB565 截图保存到 SD（`#ifdef ENABLE_SNAPSHOT`） |
| `snapshot_check()` | `main.c` | 非阻塞 GPIO0 轮询；按下时触发 `snapshot_take()` |
| `snap_find_next_number()` | `main.c` | 扫描 SD，查找下一个可用的 `snapNNN.raw` 文件名 |
| `factory_log_silence_sd_stack()` | `factory_log.h` | 在运行时通过 `esp_log_level_set` 静音 ESP-IDF 的 SD/FAT 日志标签 |

## 入口点触发

与带有物理 boot-hold 按键的开发板（例如 `pibot_pendant_v1_0` 及其自定义 bootloader 钩子）不同，本开发板**没有自定义 bootloader**。进入恢复分区完全由**主固件的 `[ESP444]FACTORY` 命令**（`esp444.cpp`）触发，该命令会：

1. 将当前 OTA 分区表条目备份到 flash 的 `0xB000` 地址
2. 调用 `esp_ota_set_boot_partition()`，指向 factory 分区
3. 重启设备

下次启动时，ESP-IDF bootloader 会加载 factory app，随后 `app_main()` 在渲染恢复菜单之前先还原 OTA 表备份。因此，从恢复模式断电重启后，设备会回到其原始的固件槽位，无需用户进行任何进一步操作。
