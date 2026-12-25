---
title: "esp32s3_8048s050c_factory"
---

# esp32s3_8048s050c_factory

## 简介

`esp32s3_8048s050c_factory` 模块是 ESP32S3-8048S050C 开发板的**恢复/出厂分区应用程序**。它作为独立的固件镜像运行在专用的 `factory` 分区上，与主手持控制器应用程序完全分离。它的主要目的是提供一个最小化的安全环境，用于：

- 恢复主固件在将控制权移交给出厂分区之前备份的 OTA 启动数据
- 从 SD 卡刷写更新后的固件（`esp3dfw.bin`）或 UI 资源（`ui_resources.bin`）
- 选择当前活动的启动分区（`app0` / `app1`）

该开发板在默认配置下**没有物理按键、没有蜂鸣器，也没有旋转编码器** —— 这三者均被定义为 `GPIO_NUM_NC`。导航完全通过三个屏幕上的虚拟按钮以触摸方式完成。该代码在结构上与 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) 中的参考实现完全相同，因此如果该开发板变体日后装配了这些物理部件，代码无需修改即可工作。

出厂应用只能通过主固件中的软件触发命令 `[ESP444]FACTORY` 进入。与 `pibot_pendant_v1_0` 等开发板不同，这里**没有自定义 bootloader 钩子**，因为在启动时没有可用的物理按键可供检测。关于出厂分区设计的一般背景，请参阅 [`docs/Factory/factory_app_technical_doc.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)。

---

## 模块概述

| 属性 | 值 |
|---|---|
| **开发板** | ESP32S3-8048S050C（5.0 英寸 RGB 并口屏幕，电容触摸） |
| **MCU** | ESP32-S3 |
| **分区** | `factory`（专用恢复镜像） |
| **屏幕驱动** | ST7262，16 位 RGB 并口，PSRAM 帧缓冲区 |
| **触摸控制器** | GT911，I²C |
| **物理按键** | 无（`GPIO_NUM_NC`） |
| **旋转编码器** | 无（`GPIO_NUM_NC`） |
| **蜂鸣器** | 无（`GPIO_NUM_NC`） |
| **SD 卡** | SPI 接口 |
| **自定义 Bootloader** | 未使用（该开发板没有用于按住启动的物理按键） |
| **源码路径** | `boards/esp32s3_8048s050c/Factory/main/` |

### 文件对照表

| 文件 | 用途 |
|---|---|
| `main.c` | 应用入口、OTA 恢复、菜单系统、所有操作、主循环 |
| `gfx.c` | 软件绘图图元（静态线条缓冲区 + 可选的快照路由） |
| `st7262.c` | 对共享 RGB 并口屏幕驱动的轻量封装 |
| `touch.c` | GT911 电容触摸驱动封装，带坐标重新缩放 |
| `touch.h` | `touch_point_t` 结构与 API |
| `sdcard.c` | 通过 SPI VFS 挂载/卸载 SD 卡 |
| `buttons.c` | GPIO 按键驱动（当所有引脚均为 `GPIO_NUM_NC` 时空操作，优雅降级） |
| `buzzer.c` | 位操作蜂鸣器驱动（当 `BUZZER_PIN` 为 `GPIO_NUM_NC` 时空操作，优雅降级） |
| `encoder.c` | 基于 PCNT 的旋转编码器（当引脚为 `GPIO_NUM_NC` 时空操作，优雅降级） |
| `factory_log.h` | 编译期日志开关（`FACTORY_LOGD`）与 SD 栈静默处理 |

---

## 架构概述

```mermaid
graph TD
    subgraph Factory_App["工厂应用  ·  factory 分区"]
        MAIN["main.c · app_main()"]
        GFX["gfx.c · 图形图元"]
        MENU["菜单系统\ndraw_menu / dispatch_button"]
        OTA["OTA 管理器\nrestore_otadata / action_boot_partition"]
        SD_ACT["SD 操作\naction_sd_update / action_sd_update_res"]
        SNAP["快照系统\nENABLE_SNAPSHOT  （可选）"]
    end

    subgraph Board_Drivers["板级驱动"]
        ST7262["st7262.c · RGB 并口显示屏"]
        TOUCH["touch.c · GT911 I²C 触摸"]
        SDCARD["sdcard.c · SPI SD 卡"]
        BTN["buttons.c · （此开发板上为 GPIO_NUM_NC）"]
        BUZ["buzzer.c ·（本开发板上的 GPIO_NUM_NC）"]
        ENC["encoder.c ·（本开发板上的 GPIO_NUM_NC）"]
    end

    subgraph Shared_HW["共用硬件组件"]
        DISP_ST7262["hardware/drivers_video_rgb/\ndisp_st7262"]
        TOUCH_GT911["hardware/common/drivers/\ntouch_gt911"]
        BUS_I2C["hardware/common/drivers/\nbus_i2c"]
    end

    subgraph ESP_IDF["ESP-IDF / 闪存层"]
        OTA_OPS["esp_ota_ops\nesp_partition"]
        FLASH["esp_flash\n（直接扇区读写）"]
        VFS_FAT["esp_vfs_fat\nSD VFS 层"]
    end

    MAIN --> GFX
    MAIN --> MENU
    MAIN --> OTA
    MAIN --> SD_ACT
    MAIN --> SNAP
    MAIN --> ST7262
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BTN
    MAIN --> BUZ
    MAIN --> ENC

    GFX --> ST7262
    SNAP --> GFX
    SD_ACT --> SDCARD
    OTA --> OTA_OPS
    OTA --> FLASH

    ST7262 --> DISP_ST7262
    TOUCH --> TOUCH_GT911
    TOUCH --> BUS_I2C
    SDCARD --> VFS_FAT
```

---

## 启动顺序

启动顺序是有意设计的：OTA 数据会在显示屏初始化**之前**恢复，因此即使显示屏出现故障，启动链也不会中断。

```mermaid
sequenceDiagram
    participant ROM as ESP-IDF 引导程序
    participant APP as app_main()
    participant OTA as OTA / 闪存
    participant DISP as ST7262 显示屏
    participant GFX as gfx.c
    participant HW as 触摸 / 按键 / 编码器 / 蜂鸣器
    participant SD as SD 卡（探测）
    participant MENU as 菜单系统

    ROM->>APP: 将控制权转交给 factory 分区
    APP->>APP: factory_log_silence_sd_stack()
    APP->>OTA: restore_otadata_from_backup()
    Note over OTA: 读取 OTADATA_BACKUP_OFFSET+0x40 处的魔数<br/>若有效：将条目复制回 0x10000<br/>无论如何都擦除备份扇区
    OTA-->>APP: true（已恢复）/ false（无备份）

    APP->>DISP: st7262_init()
    DISP-->>APP: ESP_OK（失败时 abort()）
    APP->>DISP: st7262_backlight(true)
    APP->>GFX: gfx_init()

    APP->>HW: buttons_init()  [空操作 - GPIO_NUM_NC]
    APP->>HW: encoder_init()  [空操作 - GPIO_NUM_NC]
    APP->>HW: touch_init()    [GT911 通过 I²C]
    APP->>HW: buzzer_init()   [空操作 - GPIO_NUM_NC]

    APP->>APP: 检测 app1 分区是否存在
    APP->>SD: probe_sd_files()
    Note over SD: 挂载 → fopen esp3dfw.bin / ui_resources.bin → 卸载
    APP->>MENU: draw_menu()
    APP->>APP: 进入主事件循环
```

---

## 组件详解

### `app_main()` — 入口点与主循环

`app_main()` 是唯一的入口点。硬件初始化完成后，它进入一个裸 `while(1)` 循环，轮询全部三个输入源并调用统一的 `dispatch_button(button_id_t)`：

```
[optional] snapshot_check()          — GPIO0 (BOOT button), ENABLE_SNAPSHOT
encoder_read()     → menu_move(±1)
button_wait_press(100 ms timeout)   → dispatch_button()
touch_read()
  → touch_hint_hit_test(x, y)
  → draw_button_hint_pressed(vbtn)  — visual feedback
  → buzzer_beep_short()             — audible feedback (no-op here)
  → 80 ms delay
  → draw_button_hints()             — restore hint bar
  → dispatch_button(vbtn)
```

`dispatch_button()` 将按钮 ID 映射为菜单操作：

| 按钮 | 操作 |
|---|---|
| `BTN_1` | `menu_move(-1)` — 向上滚动 |
| `BTN_2` | `menu_move(+1)` — 向下滚动 |
| `BTN_3` | `execute_selected_action()` — 确认 |

---

### OTA / 启动管理

#### `restore_otadata_from_backup()`

在渲染任何内容之前，应用会检查由主固件的 `esp444.cpp` 写入的备份。该备份在 `OTADATA_BACKUP_OFFSET + BACKUP_MAGIC_OFFSET` 处使用 4 字节的魔数哨兵值（`0xAA55AA55`）。

```mermaid
flowchart TD
    A["读取 0xB040 处的 magic"] --> B{"magic == 0xAA55AA55？"}
    B -- 否 --> Z["返回 false - 无备份"]
    B -- 是 --> C["从 0xB000 读取 entry1\n从 0xB020 读取 entry2"]
    C --> E{"两个条目是否全为 0xFF？"}
    E -- 是 --> F["跳过写入 → 转到清除"]
    E -- 否 --> G["擦除 0x10000（4 KB）"]
    G --> H["擦除 0x11000（4 KB）"]
    H --> I{"entry1 不为空？"}
    I -- 是 --> J["将 entry1 写入 0x10000"]
    I -- 否 --> K
    J --> K{"entry2 不为空？"}
    K -- 是 --> L["将 entry2 写入 0x11000"]
    K -- 否 --> F
    L --> F["擦除 0xB000 处的备份扇区"]
    F --> M["返回 true - 已恢复"]
```

**Flash 偏移表** — 必须与主固件中的 `esp444.cpp` 完全一致：

| 符号 | 偏移 | 约束 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 标准 ESP-IDF OTA 数据分区 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 每个 OTA 条目槽 4 KB |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位于 bootloader 结束之后、分区表（`0xC000`）之前 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 存储在 `OTADATA_BACKUP_OFFSET + 0x40` 处 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 哨兵值 |

> ⚠️ 工厂版 `sdkconfig` 中必须设置 **`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。`esp_flash_erase_region()` 的目标地址是 `0xB000`，位于第一个分区之前。ESP-IDF 默认会中止此类调用（`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`）。工厂应用是一个有意具备特权的恢复工具。

#### `boot_partition(label)` 与 `action_boot_partition(label)`

`boot_partition()` 依次调用 `esp_partition_find_first()` → `esp_ota_set_boot_partition()` → `esp_restart()`。`action_boot_partition()` 在其外层封装了状态显示，并处理找不到分区时的错误情况。

---

### 显示系统

#### `st7262.c` — RGB 并口显示驱动

`st7262.c` 是对共享组件 `hardware/drivers_video_rgb/disp_st7262` 的一层薄封装（参见 [display_rgb_drivers.md](display_rgb_drivers.md)）。此集成的关键特性如下：

- **16 位 RGB 并行总线** — 16 条数据 GPIO 线 + HSYNC / VSYNC / DE / PCLK / 背光
- **必须使用 PSRAM 帧缓冲区**（`fb_in_psram = true`）— RGB 面板控制器会持续从 PSRAM 通过 DMA 取像素数据；`esp_lcd_panel_draw_bitmap()` 将数据复制到该缓冲区中
- **原生横向显示方向** — `DISP_ST7262_ORIENTATION_LANDSCAPE` 是纯直通，不做 `swap_xy` / `mirror`。这与 `esp32s3_4827s043c` 不同，后者的面板物理上旋转了 90° 安装，需要在驱动中做方向校正
- **`st7262_flush()` 中的字节交换** — `gfx.c` 以 SPI 大端 RGB565 存储像素（所有开发板共用的约定）。而 RGB 并行总线要求原生 RGB565。`st7262_flush()` 会先把每个像素交换后写入本地的 `scratch[SCREEN_WIDTH]` 缓冲区，再调用 `esp_lcd_panel_draw_bitmap()`。使用临时缓冲区——而不是就地交换——可以避免在多行填充操作中出现数据损坏，因为 `gfx_hline()` / `gfx_fill_rect()` 会在多次连续调用 `st7262_flush()` 之间复用同一行缓冲区

```mermaid
sequenceDiagram
    participant GFX as gfx.c（调用方）
    participant FLUSH as st7262_flush()
    participant SCRATCH as scratch[SCREEN_WIDTH]
    participant DRAW as esp_lcd_panel_draw_bitmap()
    participant PSRAM as PSRAM 帧缓冲

    GFX->>FLUSH: data[] 大端 RGB565，像素数量
    FLUSH->>SCRATCH: 将每个像素交换为本机 RGB565 字节序
    FLUSH->>DRAW: (x0, y0, x1+1, y1+1, scratch)
    DRAW->>PSRAM: 将像素复制到帧缓冲区域
    Note over PSRAM: RGB 面板 DMA 持续读取 → 显示屏
```

#### `gfx.c` — 软件图形层

`gfx.c` 在面板驱动之上提供了全部绘图原语。所有水平填充操作都复用同一个静态的 `line_buf[SCREEN_WIDTH]`，以避免逐行分配内存。

| 函数 | 描述 |
|---|---|
| `gfx_init()` | 空操作（快照完全按需生成） |
| `gfx_clear(color)` | 使用行缓冲区水平扫描进行全屏填充 |
| `gfx_draw_char(x,y,c,fg,bg)` | 12×24 位图字体字符（裁剪到屏幕边界内） |
| `gfx_draw_string(x,y,str,fg,bg)` | 通过重复调用 `gfx_draw_char()` 绘制以空字符结尾的字符串 |
| `gfx_hline(x,y,w,color)` | 水平线 — 一次 `gfx_flush()` 调用 |
| `gfx_vline(x,y,h,color)` | 垂直线 — 每行一次 `gfx_flush()` |
| `gfx_rect(x,y,w,h,color)` | 通过四次画线调用绘制矩形轮廓 |
| `gfx_fill_rect(x,y,w,h,color)` | 通过水平线扫描绘制填充矩形 |
| `gfx_snapshot_begin(path)` | 打开快照文件，写入 8 字节头部，并预填充零 |
| `gfx_snapshot_end()` | 关闭快照文件 |
| `snap_write(...)` | 将像素数据写入快照文件中正确的字节偏移位置 |

所有绘制调用都汇聚到内部的 `gfx_flush()` 封装函数，它会调用 `st7262_flush()`，并且在快照处于活动状态时还会调用 `snap_write()`。

---

### 输入系统

三种输入源最终都汇聚到同一个 `dispatch_button(button_id_t)` 调用：

```mermaid
flowchart LR
    ENC["旋转编码器\nencoder_read()"]
    PHY["物理按键\nbutton_wait_press(100 ms)"]
    TCH["触摸\ntouch_read()"]
    HIT["touch_hint_hit_test(x, y)"]
    DISP["dispatch_button()"]
    UP["menu_move(-1)"]
    DOWN["menu_move(+1)"]
    EXEC["execute_selected_action()"]

    ENC -->|"clicks > 0 → BTN_1"| DISP
    ENC -->|"clicks < 0 → BTN_2"| DISP
    PHY --> DISP
    TCH --> HIT
    HIT -->|"BTN_1 / BTN_2 / BTN_3"| DISP
    DISP -->|BTN_1| UP
    DISP -->|BTN_2| DOWN
    DISP -->|BTN_3| EXEC
```

#### `touch.c` — GT911 电容触摸

封装了共享的 `touch_gt911` 组件（见 [touch_drivers.md](touch_drivers.md)）和 `bus_i2c`。GT911 会从内部配置寄存器报告它自己的 `x_max` / `y_max`。在这块开发板上，这些值与物理屏幕分辨率**不**匹配（在真实硬件上实测约为 468×253）。原始坐标会在 `touch_read()` 中重新缩放：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### `touch_hint_hit_test(x, y)` — 虚拟按钮触摸区域

三个虚拟按钮绘制在 `BTN_HINT_CX1`、`BTN_HINT_CX2` 和 `BTN_HINT_CX3` 处（集中在屏幕水平中心附近）。命中区域覆盖整个提示条的高度。列边界使用**相邻按钮中心之间的中点**——而不是把屏幕宽度三等分——因为如果三等分，在图标都集中在中心附近的宽屏横屏画布上，会把错误的触摸列映射到每个按钮：

```c
int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
```

#### `buttons.c` — 物理按键驱动

在运行时使用 `GPIO_IS_VALID_GPIO()` 计算合并后的 GPIO 引脚掩码。如果三个按键引脚都是 `GPIO_NUM_NC`，则掩码为 `0`，`buttons_init()` 会立即返回，不配置任何 GPIO。此后 `button_wait_press()` 在每个轮询周期都会超时，仅向主循环增加所配置的超时延迟。

#### `encoder.c` — PCNT 旋转编码器

在创建 PCNT 单元之前，先对两个编码器引脚做 `GPIO_NUM_NC` 防护检查。当引脚有效时，使用 `PULSES_PER_DETENT = 4` 的完整正交解码，并在每次读取后清除硬件计数器。主循环中 100 ms 的 `button_wait_press()` 超时决定了实际的编码器轮询间隔。

#### `buzzer.c` — 位操作蜂鸣器

在 `buzzer_init()` 和 `buzzer_beep_short()` 中都做了 `GPIO_NUM_NC` 防护检查。当引脚有效时，使用 `esp_rom_delay_us()` 生成 40 ms 的 2700 Hz 方波——无需 LEDC/PWM 外设。

---

### SD 卡管理

#### `sdcard.c` — SPI SD 卡

通过 `esp_vfs_fat_sdspi_mount()` 挂载到 `/sdcard`。SPI 总线只初始化一次，并在挂载/卸载周期之间保持活动状态——释放并重新初始化它可能会在共享总线的开发板上干扰显示屏的 SPI 总线。卸载时 `card` 指针被置为 `NULL`，以便在换卡后能够干净地重新挂载。

**工厂应用管理的文件：**

| 路径 | 作用 |
|---|---|
| `/sdcard/esp3dfw.bin` | 待刷写的主固件镜像 |
| `/sdcard/esp3dfw.ok` | 固件刷写成功后由 `.bin` 重命名而来 |
| `/sdcard/esp3dfw.bad` | 固件刷写失败后由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bin` | UI 资源分区镜像 |
| `/sdcard/ui_resources.ok` | 资源刷写成功后由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bad` | 资源刷写失败后由 `.bin` 重命名而来 |
| `/sdcard/snap###.raw` | 屏幕快照（可选，`ENABLE_SNAPSHOT`） |

`probe_sd_files()` 执行挂载、检查这两个文件，然后卸载。得到的 `sd_has_fw` 和 `sd_has_res` 标志用于驱动菜单头部的 SD 指示行。

---

### 菜单系统

菜单是 `menu_item_t` 条目的扁平列表，带有即时模式的高亮光标。不保留任何控件状态。

```mermaid
classDiagram
    class menu_item_t {
        +const char* label
        +menu_action_t action
        +uint16_t color
    }

    class menu_action_t {
        <<enumeration>>
        MENU_ACTION_BOOT_APP0
        MENU_ACTION_BOOT_APP1
        MENU_ACTION_SD_UPDATE_APP0
        MENU_ACTION_SD_UPDATE_APP1
        MENU_ACTION_SD_UPDATE_RES
    }

    menu_item_t --> menu_action_t
```

#### 屏幕布局（逻辑画布，在手持控制器外壳中为竖屏方向）

```
┌──────────────────────────────────────┐  y=0
│       Recovery vX.Y.Z                │  Title  (CYAN)
│  ────────────────────────────────    │  y=40  separator
│  Active: app0                        │  y=45  active partition (YELLOW)
│  SD: FW  RES                         │  y=68  SD file indicators
│  ────────────────────────────────    │  y=88  separator
│  ┌──────────────────────────────┐    │  y=94  MENU_START_Y
│  │  Boot app0                   │    │        34 px per item
│  ├──────────────────────────────┤    │
│  │  SD -> app0   ◀ HIGHLIGHTED  │    │        selected item
│  ├──────────────────────────────┤    │
│  │  SD -> resources             │    │
│  └──────────────────────────────┘    │
│  ────────────────────────────────    │  STATUS_Y − 7  separator
│      Power off to cancel             │  STATUS_Y  footer / status message
│  ────────────────────────────────    │  BTN_HINT_BASE_Y  separator
│  [↑ circle]  [↓ circle]  [✓ circle] │  Virtual button hints
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

菜单项根据分区检测结果动态生成：

| 项目标签 | 条件 |
|---|---|
| `Boot app0` | 始终存在 |
| `Boot app1` | 仅当 flash 中存在 `app1` 分区时 |
| `SD -> app0` | 始终存在 |
| `SD -> app1` | 仅当 flash 中存在 `app1` 分区时 |
| `SD -> resources` | 始终存在 |

---

### SD 更新操作

#### `action_sd_update(target_label)` — 固件刷写流程

```mermaid
flowchart TD
    A["按标签查找分区"] --> B{"找到分区了吗？"}
    B -- 否 --> ERR1["show_status：未找到分区"]
    B -- 是 --> C["sdcard_mount()"]
    C --> D{"已挂载？"}
    D -- 否 --> ERR2["show_status：没有 SD 卡！"]
    D -- 是 --> E["fopen /sdcard/esp3dfw.bin"]
    E --> F{"文件存在吗？"}
    F -- 否 --> ERR3["show_status：SD 上没有 esp3dfw.bin！"]
    F -- 是 --> G["fseek → 获取文件大小"]
    G --> H{"大小有效\n> 0 且 ≤ 分区大小？"}
    H -- 否 --> ERR4["show_status：固件大小无效！"]
    H -- 是 --> I["draw_flashing_screen()"]
    I --> J["esp_ota_begin()"]
    J --> K{"OTA 开始成功？"}
    K -- 否 --> ERR5["show_status：OTA 开始失败！"]
    K -- 是 --> L["读/写循环：1 KB 数据块\ndraw_progress(percent)"]
    L --> M{"所有字节都已写入？"}
    M -- 否 --> L
    M -- 是 --> N["esp_ota_end()"]
    N --> O["esp_ota_set_boot_partition()"]
    O --> P{"全部正常？"}
    P -- 否 --> FAIL["rename → .bad\ndraw_result(false)\nprobe_sd_files / draw_menu"]
    P -- 是 --> OK["rename → .ok\ndraw_result(true)\nesp_restart()"]
```

#### `action_sd_update_res()` — 资源刷写

结构相同，但目标是 `ui_resources` 数据分区，使用 `esp_partition_erase_range()` + `esp_partition_write()` 而非 OTA API。在擦除之前，它会读取并记录可选的 16 字节构建头（魔数 `ESP3` + 由 `generate_resources.py` 写入的 12 字符变体字符串），以便在没有破坏性副作用的情况下尽早检测出变体不匹配。

---

### 快照系统（可选 — `ENABLE_SNAPSHOT`）

启用后，**GPIO0（BOOT 按钮）** 充当快照触发器。无论开发板的外设是否贴装，该引脚在 ESP32-S3 模块上始终可用。

**原始文件格式：**

| 字节 | 内容 |
|---|---|
| 0–3 | 以小端 `uint32_t` 表示的 `SCREEN_WIDTH` |
| 4–7 | 以小端 `uint32_t` 表示的 `SCREEN_HEIGHT` |
| 8 … 末尾 | 原始 RGB565 像素，本机字节序，行优先 |

**捕获机制：** `gfx_snapshot_begin()` 打开输出文件，写入 8 字节头，并用零预填充像素区域。随后调用方执行**整屏重绘** —— 每次 `gfx_flush()` 调用都会把像素数据同时送往显示屏和 `snap_write()`。`snap_write()` 在写入前把 `gfx.c` 内部使用的大端字节序约定转换回本机 RGB565，并按每一行正确的文件偏移写入。

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0（BOOT 按键）
    participant CHECK as snapshot_check()
    participant SNAP as snapshot_take()
    participant SD as SD 卡
    participant GFX as gfx.c（所有绘图调用）
    participant DISP as 显示屏

    GPIO0->>CHECK: level == 0（按下）
    CHECK->>CHECK: 50 毫秒去抖
    CHECK->>SNAP: 调用 snapshot_take()
    SNAP->>SD: sdcard_mount()
    SNAP->>GFX: gfx_snapshot_begin("/sdcard/snap###.raw")
    Note over GFX: 文件已打开，写入 8 字节文件头，并预填充零
    SNAP->>GFX: 完全重绘（draw_menu 或 draw_flashing_screen + draw_progress）
    GFX->>DISP: 每个区域调用 st7262_flush()
    GFX->>SD: 每个区域调用 snap_write()（还原字节序、fseek 到行偏移、fwrite）
    SNAP->>GFX: gfx_snapshot_end()
    Note over SD: 文件已关闭 - s_snapshot_count++
    CHECK->>CHECK: 等待 GPIO0 释放 + 50 毫秒消抖
```

快照可以使用随附该工具的开发板中的 `snap2png.py` 转换为 PNG（例如 `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`）。

---

### 日志系统

`factory_log.h` 提供了一个独立于 `sdkconfig` 日志级别的两级日志开关：

| 宏 / 调用 | `FACTORY_LOG_LEVEL == 1` | `FACTORY_LOG_LEVEL == 0` |
|---|---|---|
| `FACTORY_LOGD(tag, fmt, …)` | → `ESP_LOGI()` | → 空的 `do {} while(0)` |
| `ESP_LOGE` / `ESP_LOGW` | 始终启用 | 始终启用 |
| `factory_log_silence_sd_stack()` | 在运行时静默 8 个 SD/FAT 标签 | 在运行时静默 8 个 SD/FAT 标签 |

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 在编译时设置。在 `app_main()` 之前发出的 ESP-IDF 内部日志（启动横幅、分区扫描、flash 驱动初始化）通过 `sdkconfig.prod_log` 单独静默，由 `cmake/targets.cmake` 在调试日志关闭时应用——由于它们在 `app_main()` 执行之前就已触发，因此无法在运行时进行开关控制。

主要固件日志模式请参见 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。

---

## 数据流图

### 固件刷写数据路径

```mermaid
flowchart LR
    subgraph SD_Card["SD 卡（SPI VFS）"]
        BIN["/sdcard/esp3dfw.bin\n二进制读取 · 每次 1 KB"]
    end
    subgraph CPU_Buf["CPU（栈缓冲区）"]
        BUF["uint8_t buf[1024]"]
    end
    subgraph Flash["内部 Flash"]
        OTA_PART["app0 / app1\nOTA 分区"]
    end
    BIN -->|fread| BUF
    BUF -->|esp_ota_write| OTA_PART
    OTA_PART -.->|"esp_ota_set_boot_partition + esp_restart()"| OTA_PART
```

### 显示像素数据路径

```mermaid
flowchart LR
    subgraph GFX_Layer["gfx.c"]
        LB["line_buf[SCREEN_WIDTH]\n静态 · 大端 RGB565"]
    end
    subgraph ST7262_Layer["st7262.c · st7262_flush()"]
        SCR["scratch[SCREEN_WIDTH]\n字节交换后的本机 RGB565"]
        DRAW["esp_lcd_panel_draw_bitmap()"]
    end
    subgraph PSRAM_FB["PSRAM"]
        FB["RGB 面板帧缓冲区\n持续 DMA 到 LCD"]
    end
    LB -->|"gfx_flush() 传递指针"| SCR
    SCR -->|"(v >> 8) | (v << 8) 逐像素"| SCR
    SCR --> DRAW
    DRAW --> FB
```

### 触摸坐标映射

```mermaid
flowchart LR
    subgraph GT911_HW["GT911 硬件"]
        RAW["原始 x / y\n0..x_max / 0..y_max\n（设备报告约为 468 × 253）"]
    end
    subgraph TOUCH_C["touch.c"]
        SCALE["x = raw_x × SCREEN_WIDTH  / x_max\ny = raw_y × SCREEN_HEIGHT / y_max"]
    end
    subgraph MAIN_C["main.c"]
        HIT["touch_hint_hit_test(x, y)\n→ BTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    end
    RAW --> SCALE
    SCALE --> HIT
```

---

## 构建与配置

### CMake 功能开关（`Factory/CMakeLists.txt`）

| 标志 | 作用 |
|---|---|
| `ENABLE_FACTORY_DEBUG_LOG` | `FACTORY_LOG_LEVEL=1`；将 sdkconfig 的日志上限提升至 `INFO` |
| `ENABLE_SNAPSHOT` | 添加由 GPIO0 触发的屏幕截图并保存到 SD |
| `ENABLE_CUSTOM_BOOT_LOADER` | 在本开发板上**未使用** |

### `sdkconfig` 要求

| 键 | 必需值 | 原因 |
|---|---|---|
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | `y` | `esp_flash_erase_region()` 的目标地址低于第一个分区（`0xB000`） |
| `CONFIG_SPIRAM` | `y` | ST7262 RGB 屏幕要求使用 PSRAM 帧缓冲区（`fb_in_psram = true`） |

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| [esp32s3_8048s050c_bsp.md](esp32s3_8048s050c_bsp.md) | **同级模块** —— 同一开发板上主固件的 BSP；共用 `hw_config.h`、`disp_st7262` 和 `touch_gt911`，但占用不同的闪存分区 |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | **几乎相同的同级模块** —— 面向 4.3 英寸变体的相同工厂架构（ST7262 + GT911，原生横屏） |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | **参考实现** —— 结构完全相同；仅在屏幕驱动（ILI9341 与 ST7262）、触摸控制器（XPT2046 与 GT911）以及外设配置上有差异 |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | **同级模块** —— 面向 7 英寸变体的相同工厂模式 |
| [display_rgb_drivers.md](display_rgb_drivers.md) | **依赖** —— `disp_st7262` 组件由 `st7262.c` 封装 |
| [touch_drivers.md](touch_drivers.md) | **依赖** —— `touch_gt911` 和 `bus_i2c` 组件由 `touch.c` 封装 |
| [esp32s3_8048s050c_build_scripts.md](esp32s3_8048s050c_build_scripts.md) | **同级模块** —— 本开发板固件变体的 Python 构建脚本 |

---

## 关键设计决策

### 不使用自定义引导加载程序

带有物理 BOOT/RESET 按键的开发板（例如 `pibot_pendant_v1_0`）会在自定义引导加载程序钩子中检测长按，从而自动切换到工厂分区。ESP32S3-8048S050C 没有这样的按键，因此工厂分区**只能**通过主固件的 `[ESP444]FACTORY` 命令进入，该命令会：

1. 将当前 OTA 数据备份到 `OTADATA_BACKUP_OFFSET`
2. 调用 `esp_ota_set_boot_partition("factory")` + `esp_restart()`

`restore_otadata_from_backup()` 的逻辑在所有开发板上都相同，无论它们以何种方式进入工厂分区。

### `gfx.c` 与 `st7262.c` 之间的双重字节交换

`gfx.c` 在本项目的所有工厂应用中共享。它只执行一次 SPI 大端字节交换，以匹配所有 SPI 连接屏幕（ILI9341、ST7796 等）的原生像素顺序。ST7262 RGB 并行总线是唯一需要原生小端 RGB565 的屏幕类型，因此 `st7262.c` 在 `st7262_flush()` 中局部反转该交换 —— 使 `gfx.c` 在所有开发板变体中保持不变。

### SD 菜单项始终存在

无论 `probe_sd_files()` 在启动时是否找到文件，SD 更新菜单项始终会被编译进去。SD 探测只是一项尽力而为的检查；用户可能在启动之后才插入 SD 卡。当执行操作时文件不存在，`action_sd_update()` 和 `action_sd_update_res()` 会显示明确的错误状态并返回，不会产生任何破坏性副作用。
