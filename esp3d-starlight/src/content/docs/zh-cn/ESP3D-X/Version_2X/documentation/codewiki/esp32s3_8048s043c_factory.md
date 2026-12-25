---
title: "esp32s3_8048s043c — 工厂 / 恢复应用程序"
---

# esp32s3_8048s043c — 工厂 / 恢复应用程序

## 简介

`esp32s3_8048s043c_factory` 模块是 **ESP32-S3 8048S043C** 开发板的独立恢复固件：这是一块 800 × 480 电容触摸 LCD 开发板，由 ST7262 RGB 并口面板和 GT911 I2C 触摸控制器驱动。

与那些在上电时按住物理按键即可进入恢复模式的开发板（例如 `pibot_pendant_v1_0`）不同，**本开发板没有焊接任何物理按键、编码器或蜂鸣器**——这三类外设都接在 `GPIO_NUM_NC` 上。进入恢复模式的唯一途径是从主固件发送软件命令 `[ESP444]FACTORY`，该命令会先备份 OTA 数据分区，再把启动分区切换为 `factory`。随后工厂应用在启动时会还原该备份，因此下一次重新上电就会回到正确的应用程序分区。

工厂应用完全自包含：它实现了自己的轻量级图形栈（不使用 LVGL）、自己的触摸驱动和自己的显示驱动——全部不依赖主固件的任何基础设施。

> **与类似工厂应用相比，本开发板的关键差异：** ST7262 是 RGB 并口面板，需要 PSRAM 帧缓冲区。而此前移植的其他所有开发板使用的都是 SPI 面板（ST7796、ILI9341、ILI9485）。这意味着 `st7262_flush()` 必须在调用 `esp_lcd_panel_draw_bitmap()` 之前反转字节序，而 SPI 面板则直接在总线上接收大端数据。

---

## 模块位置

```
boards/esp32s3_8048s043c/Factory/
├── main/
│   ├── main.c            # App entry point, recovery menu, OTA actions
│   ├── gfx.c             # Graphics primitives + optional snapshot capture
│   ├── st7262.c          # ST7262 RGB-parallel display driver wrapper
│   ├── touch.c           # GT911 I2C touch controller wrapper
│   ├── touch.h           # touch_point_t type + API declaration
│   ├── sdcard.c          # SD card mount / unmount (SPI, FAT-VFS)
│   ├── buttons.c         # Button driver (no-op on this board)
│   ├── buzzer.c          # Buzzer driver (no-op on this board)
│   ├── encoder.c         # Rotary encoder driver (no-op on this board)
│   └── factory_log.h     # Compile-time debug logging gate
├── CMakeLists.txt
└── sdkconfig             # Base sdkconfig (+ sdkconfig.prod_log overlay)
```

> **没有自定义引导加载程序目录：** 该开发板没有可在上电时检测的物理按键，因此未设置 `ENABLE_CUSTOM_BOOT_LOADER`，也不存在 `custom_bootloader/` 或 `bootloader_components/` 文件夹。OTA 数据备份/恢复约定完全在软件中实现。

---

## 架构概述

```mermaid
block-beta
  columns 3

  block:hardware["硬件"]:1
    ST7262["ST7262\nRGB 并行屏\n800×480 原生横屏"]
    GT911["GT911\nI2C 电容触摸"]
    SDCARD["SD 卡\nSPI / FAT-VFS"]
    NOPHY["按键 / 编码器 / 蜂鸣器\n（GPIO_NUM_NC - 未焊接）"]
  end

  block:drivers["驱动封装"]:1
    st7262c["st7262.c\nRGB 屏初始化 + 刷新\n（PSRAM 帧缓冲）"]
    touchc["touch.c\nGT911 配置 + 读取\n+ 坐标缩放"]
    sdcardc["sdcard.c\nSPI 总线 + FAT 挂载"]
    buttonsc["buttons.c\n（屏蔽 GPIO_NUM_NC）"]
    buzzerc["buzzer.c\n（屏蔽 GPIO_NUM_NC）"]
    encoderc["encoder.c\n（屏蔽 GPIO_NUM_NC）"]
  end

  block:app["应用"]:1
    gfxc["gfx.c\n像素渲染\n+ 快照保存到 SD"]
    mainc["main.c\n恢复菜单\nOTA + SD 烧写\n触摸导航"]
    factorylog["factory_log.h\n条件日志开关"]
  end

  ST7262 --> st7262c
  GT911 --> touchc
  SDCARD --> sdcardc
  NOPHY --> buttonsc
  NOPHY --> buzzerc
  NOPHY --> encoderc

  st7262c --> gfxc
  touchc --> mainc
  sdcardc --> mainc
  buttonsc --> mainc
  buzzerc --> mainc
  encoderc --> mainc
  gfxc --> mainc
  factorylog --> mainc
```

---

## 启动与初始化流程

```mermaid
flowchart TD
    A([通过 ESP444 软件触发\n上电]) --> B[app_main]
    B --> C[factory_log_silence_sd_stack\n静默 SD/FAT ESP-IDF 标签]
    C --> D[restore_otadata_from_backup\n检查 0xB000 处的魔数 0xAA55AA55]

    D --> E{找到备份了吗？}
    E -- 否 --> F[跳过恢复]
    E -- 是 --> G[从备份 @ 0xB000\n读取两个 OTA 条目]
    G --> H{两个条目\n是否全为 0xFF？}
    H -- 是 --> I[跳过写入]
    H -- 否 --> J[擦除 otadata\n@ 0x10000 + 0x11000]
    J --> K[将条目写回\notadata 扇区]
    K --> I
    I --> L[擦除备份扇区\n位于 0xB000]

    F --> M
    L --> M[st7262_init\nGPIO 背光 + RGB 面板 + PSRAM 帧缓冲]
    M --> N{初始化成功？}
    N -- 否 --> O[在 200 ms UART 刷新后中止]
    N -- 是 --> P[st7262_backlight 开启\ngfx_init]
    P --> Q[buttons_init\nencoder_init\ntouch_init\nbuzzer_init]
    Q --> R[检测 app1 分区]
    R --> S[构建 menu_items 数组]
    S --> T[探测 SD 文件\n检测 esp3dfw.bin + ui_resources.bin]
    T --> U[draw_menu]
    U --> V([主事件循环])
```

---

## 主事件循环 — 输入分发

所有输入源都通过 `dispatch_button(button_id_t)` 统一处理，因此物理按键、编码器旋转和虚拟触摸按键产生的结果完全相同。在该开发板上，物理按键和编码器始终返回 `BTN_NONE` / 0。

```mermaid
flowchart LR
    LOOP([循环节拍]) --> SNAP

    subgraph opt ["ENABLE_SNAPSHOT（可选）"]
        SNAP[snapshot_check\nGPIO0 消抖]
    end

    SNAP --> ENC[encoder_read\nPCNT 脉冲 ÷ 4]
    ENC --> |顺时针 → menu_move −1\n逆时针 → menu_move +1| LOOP2[ ]
    ENC --> BTN[button_wait_press\n100 毫秒超时]
    BTN --> |BTN_1/2/3| DISPATCH
    BTN --> TCH[touch_read\nGT911 轮询]
    TCH --> |未按下| LOOP
    TCH --> HIT[touch_hint_hit_test\nx/y → 虚拟 BTN_1/2/3]
    HIT --> |BTN_NONE| LOOP
    HIT --> |vbtn| FB[draw_button_hint_pressed\nbuzzer_beep_short\n延时 80 毫秒\ndraw_button_hints]
    FB --> DISPATCH[dispatch_button]
    DISPATCH --> |BTN_1| UP[menu_move −1\n← 上]
    DISPATCH --> |BTN_2| DN[menu_move +1\n← 下]
    DISPATCH --> |BTN_3| EX[execute_selected_action]
    UP --> LOOP
    DN --> LOOP
    EX --> LOOP
```

---

## 菜单系统

### 菜单项类型

```c
typedef struct {
    const char *label;      // Text shown in the menu list
    menu_action_t action;   // Action executed on BTN_3 / touch OK
    uint16_t color;         // Foreground color when not selected
} menu_item_t;
```

### 可用的菜单操作

| 操作 | 显示条件 | 说明 |
|---|---|---|
| `MENU_ACTION_BOOT_APP0` | 始终 | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| `MENU_ACTION_BOOT_APP1` | `app1` 分区存在 | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| `MENU_ACTION_SD_UPDATE_APP0` | 始终 | 通过 OTA API 将 `/sdcard/esp3dfw.bin` 刷写到 `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | `app1` 存在 | 通过 OTA API 将 `/sdcard/esp3dfw.bin` 刷写到 `app1` |
| `MENU_ACTION_SD_UPDATE_RES` | 始终 | 通过 OTA API 将 `/sdcard/ui_resources.bin` 刷写到 `ui_resources` 分区 |

> 该开发板出厂时仅包含 `app0`；`app1` 分支虽已编译进固件，但如果该分区不存在，其对应的菜单项会在运行时被隐藏。

---

## OTA 数据备份与恢复

该开发板不使用自定义 bootloader。主固件的 `esp444.cpp` 在切换到 factory 分区之前会写入 otadata 备份；`restore_otadata_from_backup()` 是 `app_main()` 中最先执行的操作。

通用的备份/恢复设计请参见 [factory_update_actions_otadata.md](factory_update_actions_otadata.md)。该开发板专用的常量如下：

| 常量 | 值 | 约束 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | ESP32-S3 标准的 otadata 位置 |
| `OTADATA_SECTOR_SIZE` | `0x1000`（4 KB） | 两个扇区（每个 OTA 槽位一个） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位于 bootloader 结束之后、分区表（`0xC000`）之前 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 与 `esp444.cpp` 完全一致的哨兵值 |

> ⚠️ **必须启用 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`。** factory 应用会写入 `0xB000`，该地址低于第一个分区。ESP-IDF 默认的 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` 会中止这次写入。factory 的 sdkconfig 必须启用 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。这是有意为之——factory 应用是一个具有特权的恢复工具。

```mermaid
sequenceDiagram
    participant MF as 主固件\nesp444.cpp
    participant Flash as SPI 闪存
    participant FA as 工厂应用\nmain.c

    MF->>Flash: 读取 otadata 条目 @ 0x10000
    MF->>Flash: 将条目写入备份 @ 0xB000
    MF->>Flash: 写入魔数 0xAA55AA55 @ 0xB040
    MF->>Flash: esp_ota_set_boot_partition(factory)
    MF->>MF: esp_restart()

    Note over FA: 工厂应用启动（app_main）

    FA->>Flash: 读取魔数 @ 0xB040
    alt 魔数有效（0xAA55AA55）
        FA->>Flash: 从 0xB000 读取 entry1、entry2
        FA->>Flash: 擦除 otadata @ 0x10000 和 0x11000
        FA->>Flash: 将条目写回 otadata 扇区
        FA->>Flash: 擦除备份扇区 @ 0xB000
    else 没有有效的备份
        FA->>FA: 跳过恢复 - 继续正常执行
    end
    FA->>FA: 继续进行显示屏初始化和菜单
```

---

## SD 固件更新流程

另请参阅 [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md)，其中说明了该模式在各开发板之间的通用做法。

```mermaid
flowchart TD
    START([action_sd_update\ntarget_label]) --> FIND[esp_partition_find_first\n按标签查找 APP]
    FIND --> |未找到| E1[show_status：未找到分区]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |失败| E2[show_status：没有 SD 卡]
    MOUNT --> OPEN[fopen /sdcard/esp3dfw.bin]
    OPEN --> |失败| E3[show_status：SD 上没有 esp3dfw.bin]
    OPEN --> SIZE[fseek SEEK_END\n检查大小 ≤ 分区大小]
    SIZE --> |无效| E4[show_status：固件大小无效]
    SIZE --> FLASH[draw_flashing_screen\nesp_ota_begin]
    FLASH --> LOOP["循环：fread 1 KB\nesp_ota_write\ndraw_progress(%)"]
    LOOP --> |读/写错误| FAIL
    LOOP --> |所有字节已写入| OTAEND[esp_ota_end\nesp_ota_set_boot_partition]
    OTAEND --> |失败| FAIL
    OTAEND --> OK[draw_result：成功\nrename → esp3dfw.ok\nsdcard_unmount\n2 s\nesp_restart]
    FAIL[draw_result：失败\nrename → esp3dfw.bad\nsdcard_unmount\n3 s\ndraw_menu]
```

---

## SD 资源更新流程

```mermaid
flowchart TD
    START([action_sd_update_res]) --> FIND[esp_partition_find_first\nDATA: ui_resources]
    FIND --> |未找到| E1[show_status: 没有 ui_resources 分区]
    FIND --> MOUNT[sdcard_mount]
    MOUNT --> |失败| E2[show_status: 没有 SD 卡]
    MOUNT --> OPEN[fopen /sdcard/ui_resources.bin]
    OPEN --> |失败| E3[show_status: 没有 ui_resources.bin]
    OPEN --> HDR["读取 16 字节的构建头\n如果 magic == 'ESP3' 则记录变体字符串"]
    HDR --> SIZE[检查文件大小 ≤ 分区大小]
    SIZE --> |无效| E4[show_status：无效的资源大小]
    SIZE --> ERASE[esp_partition_erase_range\n整个 ui_resources 分区]
    ERASE --> |失败| FAIL
    ERASE --> LOOP["循环：fread 1 KB\nesp_partition_write\ndraw_progress(%)"]
    LOOP --> |错误| FAIL
    LOOP --> |完成| OK[draw_result：完成\nrename → ui_resources.ok\nsdcard_unmount\n2 秒\nesp_restart]
    FAIL[draw_result：失败\nrename → ui_resources.bad\nsdcard_unmount\n3 秒\ndraw_menu]
```

---

## 显示驱动 — `st7262.c`

对共享组件 `hardware/drivers_video_rgb/disp_st7262` 的轻量封装。共享驱动参考请见 [display_drivers_rgb.md](display_drivers_rgb.md)。

### 本开发板与 SPI 面板开发板的差异

| 方面 | SPI 开发板（ST7796 / ILI9341 / ILI9485） | 本开发板 — ST7262 RGB |
|---|---|---|
| 帧缓冲区 | 无（像素通过 SPI DMA 流式传输） | 必须使用 PSRAM（`fb_in_psram=true`） |
| 绘制 API | `lcd_panel_draw_bitmap` → SPI 事务 | `esp_lcd_panel_draw_bitmap` → PSRAM 复制 |
| 字节序 | 线路上为大端序（SPI 约定） | PSRAM 中为本机字节序 |
| 背光 | 通常为 PWM / LEDC | 简单的 GPIO 翻转（`TFT_LED`） |
| 方向 | 通常旋转 90°（竖屏外壳） | 原生横屏 — `DISP_ST7262_ORIENTATION_LANDSCAPE`（纯直通，无 `swap_xy/mirror`） |

### `st7262_flush()` 中的字节交换

`gfx.c` 以**大端 RGB565** 写入像素（所有开发板共用的约定）。`st7262_flush()` 必须将其反转为本机字节序，以适配 PSRAM 帧缓冲区：

```c
for (size_t i = 0; i < count; i++) {
    uint16_t v = data[i];
    scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
}
esp_lcd_panel_draw_bitmap(s_panel, x0, y0, x1 + 1, y1 + 1, scratch);
```

这里使用局部的 `scratch[SCREEN_WIDTH]` 缓冲区，而不是就地交换，因为 `gfx_hline()` / `gfx_fill_rect()` / `gfx_clear()` 只填充一次 `line_buf`，并且每行都以**同一个指针**调用一次 `gfx_flush()` —— 就地交换会导致每隔一次调用就出现颜色错误的交替行。

---

## 图形层 —— `gfx.c`

一个极简的、不依赖 LVGL 的像素渲染器。跨开发板的设计说明见 [factory_graphics.md](factory_graphics.md)。

### 渲染流水线

```mermaid
flowchart LR
    APP["应用程序\ngfx_clear / gfx_fill_rect\ngfx_draw_string / gfx_rect\ngfx_hline / gfx_vline"] --> PREP["gfx.c\n字节交换颜色 → 大端序\n填充静态 line_buf[SCREEN_WIDTH]"]
    PREP --> FLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    FLUSH --> ST7262["st7262_flush()\n取消交换 → 本机字节序\n写入 scratch[SCREEN_WIDTH]\nesp_lcd_panel_draw_bitmap"]
    FLUSH --> |ENABLE_SNAPSHOT| SNAP["snap_write()\nfseek 到像素偏移\nfwrite 本机 RGB565"]
    ST7262 --> PANEL["ST7262 面板\nPSRAM 帧缓冲区\n→ 显示屏"]
    SNAP --> FILE["/sdcard/snap###.raw"]
```

### 快照文件格式（`ENABLE_SNAPSHOT`）

| 偏移 | 大小 | 内容 |
|---|---|---|
| 0 | 4 B | 宽度，单位像素（小端 `uint32`） |
| 4 | 4 B | 高度，单位像素（小端 `uint32`） |
| 8 | W × H × 2 B | 原始 RGB565 像素，本机字节序，按行排列 |

使用 `tools/images_converter/raw2png.py` 转换为 PNG。完整的快照设计请参见 [factory_snapshot.md](factory_snapshot.md)。

---

## 触摸驱动 — `touch.c`

对共享组件 `hardware/common/drivers/touch_gt911` 的封装。跨开发板的触摸驱动模式请参见 [factory_touch.md](factory_touch.md)，共享的 GT911 硬件驱动请参见 [touch_controllers.md](touch_controllers.md)。

### GT911 坐标重新缩放

GT911 内部的 `x_max` / `y_max` 寄存器与该开发板上物理 800 × 480 屏幕分辨率**不**匹配（在真实硬件上实测约为 468 × 253）。原始坐标必须重新缩放：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

这与主固件的 `board_init.c` 处理同一控制器的做法完全相同（参见 [esp32s3_8048s043c.md](esp32s3_8048s043c.md)）。

### 虚拟按钮命中检测

底栏区域绘制了三个虚拟按钮图标（上箭头 / 下箭头 / 对勾）。`touch_hint_hit_test()` 使用实际图标中心之间的列中点，将原始触摸坐标映射为 `button_id_t` —— **不是**简单的屏幕宽度 ÷ 3 划分，那样会在 800 px 宽的画布上错误映射这些聚集在一起的图标：

```
SCREEN_WIDTH = 800 px

BTN_HINT_CX1 = 400 − 100 = 300   (BTN_1 — Up)
BTN_HINT_CX2 = 400               (BTN_2 — Down)
BTN_HINT_CX3 = 400 + 100 = 500   (BTN_3 — OK)

boundary_1_2 = (300 + 400) / 2 = 350
boundary_2_3 = (400 + 500) / 2 = 450

x < 350  →  BTN_1 (Up)
x < 450  →  BTN_2 (Down)
x ≥ 450  →  BTN_3 (OK)
```

---

## 屏幕布局

```
y=  0  ┌────────────────────────────────────────────────────────────────────────────┐
       │ ╔══════════════════════════════════════════════════════════════════════════╗ │
       │ ║                Recovery <version>               ← title, cyan           ║ │
       │ ╚══════════════════════════════════════════════════════════════════════════╝ │
y= 40  │────────────────────────────────────────────────────────────────────────────│ hline
y= 45  │             Active: <partition label>             ← yellow                  │
y= 68  │ SD:   FW (green)   RES (cyan)                   ← right-aligned SD status  │
y= 88  │────────────────────────────────────────────────────────────────────────────│ hline
y= 94  │ ┌──────────────────────────────────────────────────────────────────────┐    │ ← MENU_START_Y
       │ │ ▶ Boot app0          ← highlight box (dark blue) + bright-blue text  │    │   item 0, h=34
       │ └──────────────────────────────────────────────────────────────────────┘    │
       │   SD -> app0           ← green                                              │   item 1
       │   SD -> app1           ← green  (if app1 exists)                           │   item 2
       │   SD -> resources      ← cyan                                               │   item 3
       │                                                                              │
       │────────────────────────────────────────────────────────────────────────────│ STATUS_Y−7 hline
STATUS_Y  │   Power off to cancel   OR   <status message>  ← footer zone            │
BTN_BASE  │━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━ │ separator
       │       ⬆ blue (CX1=300)      ⬇ blue (CX2=400)      ✓ green (CX3=500)       │ virtual btns
y=480  └────────────────────────────────────────────────────────────────────────────┘
```

### 布局常量

| 常量 | 值 | 推导方式 |
|---|---|---|
| `MENU_START_Y` | `94` | 以 320×480 竖屏参考开发板为基础缩放 ×0.85 |
| `MENU_ITEM_H` | `34` | 条目行高（含 2 px 间距） |
| `MENU_PAD_X` | `20` | 水平边距 |
| `FONT_WIDTH` | `12` | 等宽字体列宽（`font12x24`） |
| `FONT_HEIGHT` | `24` | 等宽字体行高 |
| `BTN_CIRCLE_R` | `30` | 虚拟按钮圆形半径 |
| `BTN_HINT_CX1/2/3` | `300 / 400 / 500` | 图标中心（聚集在 `SCREEN_WIDTH/2 = 400` 周围） |

---

## SD 卡驱动 — `sdcard.c`

SD 卡使用 SPI（而非 SDIO），配合 ESP-IDF 的 FAT-VFS 层，挂载在 `/sdcard`。跨开发板的通用模式请参见 [factory_sdcard.md](factory_sdcard.md)。

### SD 文件生命周期

| 文件 | 刷写成功后的状态 | 刷写失败后的状态 |
|---|---|---|
| `/sdcard/esp3dfw.bin` | 重命名为 `esp3dfw.ok` | 重命名为 `esp3dfw.bad` |
| `/sdcard/ui_resources.bin` | 重命名为 `ui_resources.ok` | 重命名为 `ui_resources.bad` |
| `/sdcard/snap###.raw` | 由快照功能创建 | — |

> SPI 总线只初始化一次，在挂载/卸载周期之间从不释放，以避免干扰其他 SPI 外设（该模式被所有 factory SD 驱动共用）。

---

## 物理外设驱动

这三个外设驱动都遵循相同的保护模式 —— 它们检查 `GPIO_NUM_NC`，在本开发板上成为空操作。代码与其他开发板完全相同，因此如果这些元件日后被焊上，无需修改即可工作。

跨开发板的驱动设计请参见 [factory_buttons.md](factory_buttons.md)、[factory_encoder.md](factory_encoder.md) 和 [factory_buzzer.md](factory_buzzer.md)。

| 驱动 | 引脚 | 在本开发板上的行为 |
|---|---|---|
| `buttons.c` — `buttons_init()` | `BUTTON_1/2/3_PIN = GPIO_NUM_NC` | `pin_mask == 0` → 提前返回；`button_wait_press()` 超时后始终返回 `BTN_NONE` |
| `encoder.c` — `encoder_init()` | `ENCODER_A/B_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → 跳过 PCNT；`encoder_read()` 始终返回 `0` |
| `buzzer.c` — `buzzer_beep_short()` | `BUZZER_PIN = GPIO_NUM_NC` | `!GPIO_IS_VALID_GPIO()` → 提前返回 |

---

## 快照功能（`ENABLE_SNAPSHOT`）

一个可选的屏幕截图机制，通过按下 BOOT 按钮（`GPIO_NUM_0`）触发。完整设计请参见 [factory_snapshot.md](factory_snapshot.md)。

```mermaid
flowchart TD
    CHK[snapshot_check] --> G0{GPIO0 == 0?}
    G0 -- 否 --> RET([return])
    G0 -- 是 --> DEB1[50 毫秒去抖动]
    DEB1 --> G0B{仍按住吗？}
    G0B -- 否 --> RET
    G0B -- 是 --> MT[sdcard_mount]
    MT --> NUM[snap_find_next_number\nSD 卡上第一个不存在的 snap###.raw]
    NUM --> BEGIN[gfx_snapshot_begin\n创建文件、写入文件头、\n预填充零]
    BEGIN --> RDR{s_snap_in_flash?}
    RDR -- 是 --> FP[draw_flashing_screen\ndraw_progress 最后 %]
    RDR -- 否 --> MP[draw_menu\n若有待处理项则 show_status]
    FP --> END[gfx_snapshot_end\n关闭文件]
    MP --> END
    END --> WAIT[等待 GPIO0 释放 + 50 毫秒]
    WAIT --> RET
```

`snapshot_check()` 的调用时机：
- 每次主循环 tick 时
- 在 `action_sd_update()` 开始时（OTA 开始之前）
- 在固件 / 资源刷写过程中的每次进度更新时
- 在 `draw_result()` 完成之后

---

## 日志 — `factory_log.h`

跨开发板的日志设计请参见 [factory_logging.md](factory_logging.md)。此开发板遵循标准模式。

| 宏 | 生效条件 | 映射为 |
|---|---|---|
| `ESP_LOGE` / `ESP_LOGW` | 始终 | ESP-IDF 错误 / 警告 |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL != 0` | `ESP_LOGI` |
| `FACTORY_LOGD(tag, fmt, ...)` | `FACTORY_LOG_LEVEL == 0` | 空操作 |

`factory_log_silence_sd_stack()` 在运行时静音以下 ESP-IDF 标签：`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`。

---

## 构建配置

| CMake 选项 | 效果 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1` → `FACTORY_LOGD` 生效；sdkconfig 日志上限提升至 INFO |
| `ENABLE_SNAPSHOT` | 编译 GPIO0 快照触发器以及 `gfx_snapshot_begin/end/snap_write` |
| `ENABLE_CUSTOM_BOOT_LOADER` | 在此开发板上**未设置** —— 无 bootloader 钩子 |

当 `ENABLE_FACTORY_DEBUG_LOG` 为 OFF 时，会在基础 `sdkconfig` 之上叠加应用 `sdkconfig.prod_log`，以屏蔽 `app_main()` 之前输出的 ESP-IDF 启动日志。

---

## 组件交互时序

```mermaid
sequenceDiagram
    participant ML as 主循环
    participant ENC as encoder.c
    participant BTN as buttons.c
    participant TCH as touch.c / GT911
    participant GFX as gfx.c
    participant DSP as st7262.c
    participant SD as sdcard.c
    participant OTA as ESP-IDF OTA

    ML->>ENC: encoder_read() → 0（无编码器）
    ML->>BTN: button_wait_press(100 ms) → BTN_NONE
    ML->>TCH: touch_read()
    TCH-->>ML: {pressed=true, x=410, y=440}
    ML->>ML: touch_hint_hit_test(410, 440) → BTN_3
    ML->>GFX: draw_button_hint_pressed(BTN_3)
    GFX->>DSP: st7262_flush(pixels)
    ML->>ML: execute_selected_action → action_sd_update("app0")
    ML->>SD: sdcard_mount()
    SD-->>ML: ESP_OK
    ML->>GFX: draw_flashing_screen()
    loop 每 1 KB 数据块
        ML->>SD: fread(buf, 1, 1024, fw_file)
        ML->>OTA: esp_ota_write(handle, buf, len)
        ML->>GFX: draw_progress(percent)
        GFX->>DSP: st7262_flush(进度条像素)
    end
    ML->>OTA: esp_ota_end()
    ML->>OTA: esp_ota_set_boot_partition("app0")
    ML->>GFX: draw_result(true, "成功！正在重启……")
    ML->>SD: sdcard_unmount()
    ML->>ML: vTaskDelay(2000 ms) → esp_restart()
```

## 开发板硬件参考

| 属性 | 值 |
|---|---|
| MCU | ESP32-S3 |
| 显示控制器 | ST7262 RGB 并行 |
| 面板分辨率 | 800 × 480（物理横向，不旋转） |
| 数据总线 | 16 位 RGB 并行 |
| 帧缓冲区 | PSRAM，1 帧（`fb_in_psram=true`） |
| 方向设置 | `DISP_ST7262_ORIENTATION_LANDSCAPE`（直通） |
| 触摸控制器 | GT911 |
| 触摸总线 | I2C |
| 触摸坐标缩放 | 必需（GT911 上报约 468 × 253，而非 800 × 480） |
| 物理按键 | 无 — `GPIO_NUM_NC` |
| 旋转编码器 | 无 — `GPIO_NUM_NC` |
| 蜂鸣器 | 无 — `GPIO_NUM_NC` |
| SD 卡接口 | SPI |
| 恢复入口 | 仅软件（主固件中的 ESP444） |
| 自定义引导程序 | 未使用 |
| 快照触发 | GPIO0（BOOT 按键），当 `ENABLE_SNAPSHOT` 时 |

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | 开发板概述；该开发板的主固件 BSP |
| [Factory_Application_&_Bootloader.md](factory_app.md) | 所有开发板的工厂应用顶层概述 |
| [factory_app_core.md](factory_app.md) | 工厂应用核心设计（菜单、OTA、共享模式） |
| [factory_graphics.md](factory_graphics.md) | 跨开发板的 `gfx.c` 图形层设计 |
| [factory_touch.md](factory_touch.md) | 跨开发板的触摸驱动模式 |
| [factory_sdcard.md](factory_sdcard.md) | 跨开发板的 SD 卡驱动模式 |
| [factory_buttons.md](factory_buttons.md) | 跨开发板的按键驱动模式 |
| [factory_encoder.md](factory_encoder.md) | 跨开发板的编码器驱动模式 |
| [factory_buzzer.md](factory_buzzer.md) | 跨开发板的蜂鸣器驱动模式 |
| [factory_snapshot.md](factory_snapshot.md) | 快照功能设计 |
| [factory_logging.md](factory_logging.md) | `factory_log.h` 条件日志 |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | OTA 数据备份/恢复设计 |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | SD 卡固件刷写流程设计 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | 共享的 `disp_st7262` 硬件驱动 |
| [touch_controllers.md](touch_controllers.md) | 共享的 `touch_gt911` 硬件驱动 |
| [bus_drivers.md](bus_drivers.md) | `touch.c` 中使用的共享 `bus_i2c` |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | 类似的 ESP32-S3 工厂应用（RGB 面板、GT911） |
| [esp32s3_8048_touch_lcd_7_factory.md](esp32s3_8048_touch_lcd_7_factory.md) | 类似的 ESP32-S3 工厂应用（RGB 面板、GT911、7 英寸） |
