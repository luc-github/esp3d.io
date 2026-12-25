---
title: "pibot_pendant_v1_0_factory_app_main"
---

# pibot_pendant_v1_0_factory_app_main

## 概述

`pibot_pendant_v1_0_factory_app_main` 模块是 **PiBot Pendant v1.0 工厂恢复应用程序的核心逻辑层**。它作为一个独立的 ESP-IDF 固件镜像运行，被刷写到 `factory` OTA 分区中，并提供一个完全独立、自包含的恢复环境，其运行完全独立于手持控制器的主固件。

当用户在开机时按住 **BTN3**，自定义引导程序会检测到该按键动作，将 OTA 分区表（`otadata`）备份到一个预留的闪存扇区，擦除当前的 `otadata`（以便 ESP-IDF ROM 引导程序选择工厂分区），然后执行软件复位。随后工厂应用程序启动，从备份恢复 `otadata`，在 ILI9341 屏幕上渲染出可导航的菜单，并允许操作者启动指定的 OTA 槽位，或直接从 microSD 卡刷写新的固件 / UI 资源。

该模块是这个恢复环境的入口点和编排者。它掌握顶层控制流程、菜单状态机、所有渲染调用以及所有闪存写入序列。

> **相关模块：**
> - 显示硬件抽象 → [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)
> - 输入外设（按键、编码器、触摸、蜂鸣器） → [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)
> - SD 卡存储 → [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md)
> - 触发恢复的引导程序钩子 → [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)
> - 板级支持包（主固件） → [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md)

---

## 架构

### 模块边界

工厂恢复应用程序是与手持控制器主固件**完全分离的固件镜像**。它位于 `boards/pibot_pendant_v1_0/Factory/` 目录树中，并独立构建。在运行时，它与主固件之间没有共享的代码路径。

```mermaid
graph TD
    subgraph "Flash 布局"
        BL["Bootloader\n0x0000"]
        PT["Partition Table\n0xC000"]
        NVS["NVS\n0xD000"]
        FACTORY["factory partition\n(Factory App)"]
        APP0["app0 / ota_0\n(Main Firmware)"]
        APP1["app1 / ota_1\n(Main Firmware - 8MB only)"]
        OTADATA["otadata\n0x10000"]
        BACKUP["Backup Sector\n0xB000 (pre-partition)"]
        UIRES["ui_resources\n(Custom Data Partition)"]
    end

    BL --> PT --> NVS
    PT --> FACTORY
    PT --> APP0
    PT --> APP1
    PT --> OTADATA
    PT --> UIRES
    BL -.-> BACKUP

    style FACTORY fill:#2a4a7a,color:#fff
    style BACKUP fill:#5a3030,color:#fff
    style OTADATA fill:#3a5a3a,color:#fff
```

### 内部模块结构

```mermaid
graph TD
    MAIN["main.c\n(pibot_pendant_v1_0_factory_app_main)\n- app_main, menu FSM, OTA actions"]

    subgraph 显示层 - pibot_pendant_v1_0_factory_app_display
        GFX["gfx.c\n- framebuffer, drawing primitives,\nsnapshot capture"]
        ILI["ili9341.c\n- SPI panel driver,\nILI9341 init sequence, flush"]
    end

    subgraph 输入层 - pibot_pendant_v1_0_factory_app_input
        BTN["buttons.c\n- GPIO polling, debounce"]
        ENC["encoder.c\n- PCNT quadrature decode"]
        TCH["touch.c\n- FT6336U I2C polling"]
        BUZ["buzzer.c\n- GPIO tone generation"]
    end

    subgraph 存储层 - pibot_pendant_v1_0_factory_app_storage
        SDC["sdcard.c\n- SPI+FAT VFS mount/unmount"]
    end

    MAIN --> GFX
    GFX --> ILI
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC

    style MAIN fill:#2a4a7a,color:#fff
```

---

## 启动与恢复握手

出厂恢复生命周期涉及引导程序与出厂应用之间的三个不同阶段。在修改任一方之前，理解这一握手过程至关重要。

```mermaid
sequenceDiagram
    participant User
    participant Bootloader as 自定义引导程序<br/>（hooks.c）
    participant ROM as ROM 引导程序
    participant Factory as 出厂应用<br/>（main.c）
    participant Flash as SPI Flash

    User->>Bootloader: 上电时按住 BTN3
    Bootloader->>Bootloader: 检测 BTN3 按下（5 次采样消抖）
    Bootloader->>Bootloader: beep_short() - 应答确认
    Bootloader->>Flash: backup_and_erase_otadata()<br/>• 读取 otadata 扇区 → 0xB000<br/>• 在 0xB040 写入魔数 0xAA55AA55<br/>• 擦除活动 otadata（0x10000）
    Bootloader->>Bootloader: beep_confirm() - 成功提示音
    Bootloader->>ROM: esp_rom_software_reset_system()
    ROM->>Factory: 启动出厂分区<br/>（otadata 为空 → 选择出厂分区）
    Factory->>Flash: restore_otadata_from_backup()<br/>• 检查 0xB040 处的魔数<br/>• 从 0xB000 读取条目<br/>• 写回 0x10000<br/>• 擦除备份扇区
    Factory->>User: 显示恢复菜单
    Note over Factory,User: 现在在任何时候断电<br/>都会回到正确的 OTA 槽位
```

> **安全保障：** `restore_otadata_from_backup()` 作为 `app_main()` 中最先执行的操作运行，在任何硬件初始化之前执行。这确保了即使进入恢复模式后立即断电，设备也会返回到先前处于活动状态的 OTA 插槽。

---

## 组件参考

### `app_main` — 入口点与主循环

**文件：** `boards/pibot_pendant_v1_0/Factory/main/main.c`

`app_main()` 是由 ESP-IDF 启动任务调用的顶层入口点。它按严格顺序执行初始化序列，构建菜单，然后驱动事件循环。

#### 初始化顺序

```mermaid
flowchart TD
    A["factory_log_silence_sd_stack()"] --> B["restore_otadata_from_backup()"]
    B --> C["ili9341_init() + ili9341_backlight(true)"]
    C --> D["gfx_init()"]
    D --> E["buttons_init()"]
    E --> F["encoder_init()"]
    F --> G["touch_init()"]
    G --> H["buzzer_init()"]
    H --> I["检测分区\n（app0 始终检测，app1 存在时检测）"]
    I --> J["探测 SD 卡文件\nprobe_sd_files()"]
    J --> K["构建 menu_items[]"]
    K --> L["draw_menu()"]
    L --> M["主事件循环"]

    style A fill:#3a3a5a,color:#fff
    style B fill:#5a3a3a,color:#fff
    style M fill:#2a4a2a,color:#fff
```

如果 `ili9341_init()` 失败，`app_main()` 会在 200 ms 的 UART 刷新延迟之后调用 `abort()`——显示屏是硬性依赖；不存在回退的渲染路径。

#### 主事件循环

该循环轮询所有输入源，各输入源之间没有 RTOS 阻塞（`button_wait_press` 上使用较短的 100 ms 超时）：

```mermaid
flowchart LR
    LOOP(["无限循环"]) --> SNAP["snapshot_check()\n仅 ENABLE_SNAPSHOT"]
    SNAP --> ENC["encoder_read()\nenc>0 → menu_move(-1)\nenc<0 → menu_move(+1)"]
    ENC --> BTN["button_wait_press(100ms)\n→ dispatch_button()"]
    BTN --> TCH["touch_read()\n命中测试 → dispatch_button()"]
    TCH --> LOOP
```

触摸事件在调用 `dispatch_button()` 之前会包含一段**视觉与听觉反馈**序列：
1. `draw_button_hint_pressed(vbtn)` —— 以紫色重绘圆形
2. `buzzer_beep_short()` —— 短促提示音
3. 80 ms 延迟
4. `draw_button_hints()` —— 恢复正常颜色
5. `dispatch_button(vbtn)` —— 执行动作

---

### OTA 数据管理

#### `restore_otadata_from_backup`

读取写入到 `0xB000` 的 bootloader 备份，校验偏移 `0x40` 处的魔数 `0xAA55AA55`，将两条 `otadata` 条目写回 `0x10000` / `0x11000`，然后擦除备份扇区，这样在此工厂分区上后续任何一次启动都不会重复执行该恢复操作。

```c
// Flash layout used by this function — must match bootloader hooks.c EXACTLY
#define OTADATA_OFFSET          0x10000   // Live otadata sector 1
#define OTADATA_SECTOR_SIZE     0x1000    // 4 KB per sector
#define OTADATA_ENTRY_SIZE      32        // Bytes per otadata entry
#define OTADATA_BACKUP_OFFSET   0xB000    // Reserved backup sector (pre-partition)
#define BACKUP_MAGIC_OFFSET     0x40      // Magic word offset within backup sector
#define BACKUP_MAGIC            0xAA55AA55
```

> ⚠️ **移植说明：** `OTADATA_BACKUP_OFFSET` 必须同时满足三个约束条件：
> 1. 位于 bootloader 结束位置之后（本开发板约为 0x5980）
> 2. 位于分区表之前（`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`）
> 3. 按 4 KB 对齐
>
> 必须在 factory `sdkconfig` 中设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 `esp_flash_erase_region()` 操作的地址低于第一个分区。

#### `boot_partition`

使用 `esp_partition_find_first()` 查找所请求的分区标签，通过 `esp_ota_set_boot_partition()` 将其设为启动分区，然后调用 `esp_restart()`。若失败，则带错误状态重新绘制菜单。

---

### 菜单系统

#### 数据模型

```c
typedef struct {
    const char   *label;      // Display text
    menu_action_t action;     // BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | SD_UPDATE_APP1 | SD_UPDATE_RES
    uint16_t      color;      // RGB565 text colour when not selected
} menu_item_t;

static menu_item_t menu_items[MENU_MAX_ITEMS];  // Up to 8 entries
static int menu_count    = 0;                   // Populated entries
static int menu_selected = 0;                   // Highlighted index
```

菜单项始终由同一组构成;只有检测到分区时才会出现 `app1` 相关条目:

| 菜单项标签 | 动作枚举 | 显示条件 |
|---|---|---|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 始终显示 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | `has_app1 == true` |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 始终显示 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | `has_app1 == true` |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 始终显示 |

#### 菜单导航函数

| 函数 | 说明 |
|---|---|
| `menu_move(direction)` | 将选中项移动 `±1`,在边界处回绕 |
| `menu_select(index)` | 设置 `menu_selected`,清除状态,仅重绘旧项和新项 |
| `dispatch_button(btn)` | BTN1 → `menu_move(-1)`,BTN2 → `menu_move(+1)`,BTN3 → `execute_selected_action()` |
| `execute_selected_action()` | 根据 `menu_items[menu_selected].action` 分支,并调用相应的动作 |

---

### 渲染系统

渲染系统采用**直接扫描行推送**方式:图元把像素数据计算到小的栈缓冲区中,并立即通过 SPI 写入 ILI9341。RAM 中不保留 LVGL 场景图,也没有全屏帧缓冲区。

#### 屏幕布局

```
┌──────────────────────────────────────┐  y=0
│  PiBot Recovery vX.X.X              │  y=10  (title, centered)
│  ─────────────────────────────────  │  y=30  (separator line)
│  Active: app0                        │  y=40  (active OTA slot)
│  SD: FW RES                          │  y=61  (SD file indicators)
│  ─────────────────────────────────  │  y=78  (separator line)
│  [ Boot app0             ]           │  y=83  (menu item 0, MENU_START_Y)
│  > SD -> app0            <           │  y=113 (selected item, highlighted)
│  [ SD -> resources       ]           │  y=143 (menu item 2)
│  ─────────────────────────────────  │  STATUS_Y-5
│  Power off to cancel                 │  STATUS_Y  (footer / status message)
│══════════════════════════════════════│  BTN_HINT_BASE_Y (separator line)
│   ↑          ↓          ✓           │  BTN_HINT_CY  (button circles)
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

#### 绘图函数

| 函数 | 绘制内容 |
|---|---|
| `draw_header()` | 将屏幕清为黑色、白色边框、标题字符串、第一条分隔线 |
| `draw_menu()` | 全屏重绘：页眉 + OTA 信息 + SD 指示器 + 所有条目 + 页脚 + 提示栏 |
| `draw_menu_item(index)` | 单个条目：清除区域，若被选中则绘制高亮框，并以正确的颜色绘制标签 |
| `draw_sd_indicators()` | `SD:` 标签 + 若在 SD 上检测到文件，则显示 `FW`（绿色）和/或 `RES`（青色） |
| `draw_footer_zone()` | 状态消息或默认文本 "Power off to cancel"，居中显示 |
| `draw_flashing_screen()` | 页眉 + "Flashing…" 标题 + "Do NOT power off!" 警告 |
| `draw_progress(percent)` | 居中的进度条外框 + 按比例填充 + 百分比文本 |
| `draw_result(success, msg)` | 在下方区域显示成功（绿色 `msg`）或失败（红色 "FAILED! Power cycle."） |
| `draw_button_hints()` | 分隔线 + 提示栏中的三个圆形图标按钮 |
| `draw_button_hint_at(cx, cy, btn, color)` | 在给定像素位置绘制一个双描边圆 + 居中图标 |
| `draw_button_hint_pressed(btn)` | 将某个按钮重新着色为 `BTN_PRESSED_COLOR`（紫色），以提供按下反馈 |

#### 基础图标绘制

图标通过直接调用 `gfx_hline()` 绘制（不使用字体或位图查找）。所有图标函数都以 `(cx, cy)` 作为图标中心，设计为可容纳在半径 20 的圆内：

```mermaid
graph LR
    CIRCLE["draw_circle(cx,cy,r,color)\n中点算法\n双描边轮廓"]
    UP["draw_up_arrow(cx,cy,color)\n7 行箭头 + 10 行箭杆"]
    DOWN["draw_down_arrow(cx,cy,color)\n10 行箭杆 + 7 行箭头"]
    CHECK["draw_check_mark(cx,cy,color)\n×2 缩放，3px 粗，转折行"]
    HINT["draw_button_hint_at()\n圆形 + 图标组合"]

    CIRCLE --> HINT
    UP --> HINT
    DOWN --> HINT
    CHECK --> HINT
```

#### 状态 / 页脚管理

```c
static char     last_status_msg[40] = "";
static uint16_t last_status_color   = 0;
```

- `show_status(msg, color)` — 保存消息，仅重绘页脚区域
- `clear_status()` — 清除消息，恢复 "Power off to cancel" 默认值
- `draw_footer_zone()` — 幂等重绘，由 `last_status_msg` 驱动

---

### SD 文件检测

`probe_sd_files()` 挂载 SD 卡，检查 `esp3dfw.bin` 和 `ui_resources.bin`，然后卸载。结果（`sd_has_fw`、`sd_has_res`）是模块级布尔值，供 `draw_sd_indicators()` 使用。

```
/sdcard/
├── esp3dfw.bin          ← detected → sd_has_fw = true
├── esp3dfw.ok           ← renamed from esp3dfw.bin on successful flash
├── esp3dfw.bad          ← renamed from esp3dfw.bin on failed flash
├── ui_resources.bin     ← detected → sd_has_res = true
├── ui_resources.ok      ← renamed on successful flash
└── ui_resources.bad     ← renamed on failed flash
```

SD 更新菜单项**始终显示**，与文件检测无关。检测仅决定 `y=61` 处的指示行。操作者可以在进入恢复模式后插入 SD 卡并立即使用这些菜单项。

---

### 固件刷写操作 — `action_sd_update`

使用 ESP-IDF OTA API（`esp_ota_begin` / `esp_ota_write` / `esp_ota_end`）将 `esp3dfw.bin` 从 SD 卡刷写到目标 OTA 分区。

```mermaid
flowchart TD
    A["查找目标分区\nesp_partition_find_first()"] --> B["挂载 SD 卡\nsdcard_mount()"]
    B --> C["fopen('/sdcard/esp3dfw.bin')"]
    C --> D["校验大小\n0 < size <= 分区大小"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_ota_begin(update_part, fw_size)"]
    F --> G{{"读取 1KB 数据块\nfread(buf, 1024)"}}
    G --> H["esp_ota_write(ota_handle, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|还有更多数据| G
    I -->|全部写入完成| J["esp_ota_end(ota_handle)"]
    J --> K["esp_ota_set_boot_partition(update_part)"]
    K --> L["draw_result(true, 'Success! Rebooting...')"]
    L --> M["重命名 → esp3dfw.ok\nsdcard_unmount()\n延迟 2 秒\nesp_restart()"]

    B -->|失败| ERR["show_status 出错\n返回"]
    C -->|失败| ERR
    D -->|失败| ERR
    F -->|失败| ERR2["show_status 错误\nreturn"]
    H -->|失败| FAIL_FLAG["ok = false\nbreak"]
    J -->|失败| FAIL_FLAG
    K -->|失败| FAIL_FLAG
    FAIL_FLAG --> FAIL["esp_ota_abort()\ndraw_result(false)\n重命名 → esp3dfw.bad\n3 秒延迟\ndraw_menu()"]
```

1 KB 的读写块是栈上的缓冲区——热路径中不需要堆分配。

---

### 资源刷写操作 — `action_sd_update_res`

使用直接的分区 API（`esp_partition_erase_range` + `esp_partition_write`）将 `ui_resources.bin` 从 SD 卡刷写到 `ui_resources` 自定义数据分区。此处不使用 OTA API，因为它不是应用分区。

与 `action_sd_update` 的主要区别：
- 在文件偏移 0 处读取 16 字节的构建头（`ESP3` 魔数 + 12 字符变体字符串），并在刷写前记录日志，从而能够尽早发现变体不匹配的问题。
- 写入前使用 `esp_partition_erase_range()`（整分区擦除）。
- 目标分区通过名称 `"ui_resources"` 和类型 `ESP_PARTITION_TYPE_DATA` 查找。

```mermaid
flowchart TD
    A["查找 'ui_resources' 数据分区"] --> B["Mount SD\nfopen('/sdcard/ui_resources.bin')"]
    B --> C["Read 16-byte header\nLog variant string if 'ESP3' magic present"]
    C --> D["Validate size\n0 < size <= partition size"]
    D --> E["draw_flashing_screen()"]
    E --> F["esp_partition_erase_range(res_part, 0, res_part->size)"]
    F --> G{{"读取 1KB 数据块"}}
    G --> H["esp_partition_write(res_part, offset, buf, len)"]
    H --> I["draw_progress(percent)"]
    I -->|更多数据| G
    I -->|全部写入完成| J["draw_result(ok, 'Done! Rebooting...')"]
    J -->|成功| K["rename → ui_resources.ok\nesp_restart()"]
    J -->|失败| L["rename → ui_resources.bad\n3s delay\ndraw_menu()"]
```

---

### 触摸命中检测

虚拟按键栏占据屏幕底部 `BTN_HINT_H` 像素。命中检测区域有意做得比绘制的圆圈更大：整个屏幕宽度被划分为三个等宽的列，因此在屏幕下三分之一区域内的任意点击都能被正确识别。

```
Screen width (240 px)
┌──────────┬──────────┬──────────┐
│  x < 80  │ 80–159   │ x ≥ 160  │
│  BTN_1   │  BTN_2   │  BTN_3   │
│   (↑)    │   (↓)    │   (✓)    │
└──────────┴──────────┴──────────┘
  y ≥ BTN_HINT_BASE_Y only
```

`touch_hint_hit_test(x, y)` 在 `y < BTN_HINT_BASE_Y` 时返回 `BTN_NONE`（提示栏上方的触摸会被该函数忽略，并返回菜单流程，以便将来支持触摸选择）。

---

### 快照系统 —— `ENABLE_SNAPSHOT`（可选）

以 `ENABLE_SNAPSHOT` 编译时，在执行过程中的任意时刻按下 **BOOT 按钮（GPIO0）**，都会将原始截图保存到 SD 卡。

```mermaid
flowchart TD
    POLL["snapshot_check()\n在主循环和烧写操作内部调用"] --> CHK{"GPIO0 == 0？"}
    CHK -->|否| DONE["返回（非阻塞）"]
    CHK -->|是| DEB["50ms 消抖\n重新检查 GPIO0"]
    DEB -->|已释放| DONE
    DEB -->|仍为 0| MOUNT["sdcard_mount()\n查找下一个 snap###.raw\n（首次调用时扫描已有文件）"]
    MOUNT --> BEGIN["gfx_snapshot_begin('/sdcard/snap000.raw')\n• 写入 8 字节头部：宽度 + 高度\n• 用零预填充文件主体"]
    BEGIN --> REDRAW["全屏重绘\ns_snap_in_flash==false → draw_menu()\ns_snap_in_flash==true  → draw_flashing_screen()\n                         + draw_progress(s_flash_last_percent)"]
    REDRAW --> END["gfx_snapshot_end()\nfclose，s_snap_file = NULL"]
    END --> WAIT["等待 GPIO0 释放 + 50ms 消抖"]
    WAIT --> DONE
```

快照流水线是透明的：`gfx_flush()` 通过 `snap_write()` 把每一次 SPI 像素写入镜像到已打开的快照文件中，`snap_write()` 会为每个矩形区域（`x0,y0` → `x1,y1`）定位到正确的文件偏移，并写入本机字节序的 RGB565 像素。

**原始文件格式：**
- 字节 0–3：屏幕宽度（小端 `uint32_t`）
- 字节 4–7：屏幕高度（小端 `uint32_t`）
- 字节 8 起：按行主序排列的 RGB565 像素（本机字节序），共 `width × height × 2` 字节

使用 `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` 可将 `.raw` 文件转换为 PNG，便于查看。

---

### 日志 — `factory_log.h`

`FACTORY_LOGD` 宏是一个编译期开关，由 `ENABLE_FACTORY_DEBUG_LOG` CMake 选项控制：

```c
#if FACTORY_LOG_LEVEL        // 1 when ENABLE_FACTORY_DEBUG_LOG=ON, 0 otherwise
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)  // Zero overhead in production
#endif
```

`factory_log_silence_sd_stack()` 在 `app_main()` 中作为**第一条语句**被调用。它在运行时将八个 ESP-IDF 内部驱动标签（`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`）静音，以防止 SD 协议栈的大量输出污染串口输出，尤其是在 sdkconfig 日志级别上限被提升到 INFO 的调试构建中。

`ESP_LOGW` 和 `ESP_LOGE` **从不被屏蔽**——无论 `FACTORY_LOG_LEVEL` 如何，它们始终会输出。

---

## 数据流概述

```mermaid
flowchart LR
    subgraph Inputs
        BTN_HW["物理按键\nBTN1 / BTN2 / BTN3\nGPIO，低电平有效"]
        ENC_HW["旋转编码器\nPCNT 正交编码"]
        TCH_HW["电容触摸\nFT6336U 通过 I2C"]
        SD_HW["SD 卡\nSPI + FAT VFS"]
        SNAP_BTN["GPIO0（BOOT）\n快照触发"]
    end

    subgraph "Factory App Main (本模块)"
        RESTORE["restore_otadata_from_backup()\napp_main 中的第一个操作"]
        DISPATCH["dispatch_button()\n统一输入处理程序"]
        MENU_FSM["菜单状态机\nmenu_move / menu_select\nexecute_selected_action"]
        OTA_FLASH["OTA 刷写操作\naction_sd_update()\naction_sd_update_res()"]
        RENDER["渲染\ndraw_menu / draw_flashing_screen\ndraw_progress / draw_result"]
    end

    subgraph Outputs
        DISPLAY["ILI9341 显示屏\n240×320 RGB565 通过 SPI"]
        FLASH_OUT["SPI Flash\nOTA partitions\nui_resources partition\notadata sector"]
        BUZZER_OUT["Buzzer\nFeedback tone on touch"]
        SNAP_FILE["SD: snap###.raw\nScreenshot files"]
    end

    BTN_HW --> DISPATCH
    TCH_HW --> DISPATCH
    ENC_HW --> MENU_FSM
    DISPATCH --> MENU_FSM
    MENU_FSM --> OTA_FLASH
    MENU_FSM --> RENDER
    OTA_FLASH --> RENDER
    SD_HW --> OTA_FLASH
    RESTORE --> FLASH_OUT
    OTA_FLASH --> FLASH_OUT
    RENDER --> DISPLAY
    SNAP_BTN --> SNAP_FILE
    DISPATCH --> BUZZER_OUT
```

---

## 关键常量参考

| 常量 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 在线 OTA 数据的闪存地址（扇区 1） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Bootloader 备份扇区地址 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于校验备份是否存在的哨兵值 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 固件更新源文件 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | 资源更新源文件 |
| `MENU_START_Y` | `83` | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | `30` | 每个菜单项的高度（像素） |
| `STATUS_Y` | `SCREEN_HEIGHT − 25 − BTN_HINT_H` | 底部状态消息的 Y 位置 |
| `BTN_CIRCLE_R` | `20` | 按钮提示圆的半径 |
| `BTN_HINT_H` | `49` | 按钮提示栏的总高度（像素） |
| `MENU_MAX_ITEMS` | `8` | 最大菜单条目数 |
| `BTN_HINT_CX1/CX2/CX3` | `45 / 120 / 195` | BTN1 / BTN2 / BTN3 的圆心 X 坐标 |

---

## 构建与刷写

出厂应用与主固件分开构建。刷写工具位于 [pibot_pendant_v1_0_factory_app_tools](pibot_pendant_v1_0_factory_app_tools.md)。

```bash
# Build the factory app
idf.py -C boards/pibot_pendant_v1_0/Factory build

# Flash only factory partition + custom bootloader + partition table
python boards/pibot_pendant_v1_0/Factory/tools/flash_factory.py

# Flash everything (factory + main firmware + resources)
python boards/pibot_pendant_v1_0/Factory/tools/flash_all.py
```

**CMake 功能开关**（在 `Factory/CMakeLists.txt` 中设置）：

| 开关 | 作用 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | 启用 `FACTORY_LOGD` → `ESP_LOGI` 输出（`FACTORY_LOG_LEVEL=1`） |
| `ENABLE_SNAPSHOT` | 通过 `snapshot_check()` 编译进 GPIO0 截图捕获功能 |

---

## 设计决策与约束

| 决策 | 理由 |
|---|---|
| `restore_otadata_from_backup()` 在任何硬件初始化之前运行 | 即使显示屏初始化失败，也能保证安全的断电状态 |
| 刷写读/写数据块使用 1 KB 栈缓冲区 | 无堆分配；在工厂场景下即使 ESP32 堆碎片化最严重时也安全 |
| 无论文件探测结果如何，SD 项始终可见 | 操作员进入恢复模式后可插入 SD 卡，无需重新运行检测 |
| 触摸命中区域为整列宽度（80 px），而非绘制的圆形（40 px） | 在紧张情况下或手指未精确对位时更易准确点击 |
| `button_wait_press(100ms)` 非阻塞超时 | 保持编码器轮询的响应性——更长的阻塞会丢失编码器脉冲 |
| 刷写后将源文件重命名为 `.ok` / `.bad` | 让操作员无需 PC 即可区分已使用的更新文件与新文件 |
| 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` | 工厂应用有意写入分区之前的区域；这是一个特权恢复工具 |
| 运行时通过 `factory_log_silence_sd_stack()` 静默 SD 日志输出 | 调试构建将 sdkconfig 日志上限提升到 INFO，导致 SD 协议栈输出变得冗长——静默处理使工厂日志输出聚焦于恢复逻辑 |
