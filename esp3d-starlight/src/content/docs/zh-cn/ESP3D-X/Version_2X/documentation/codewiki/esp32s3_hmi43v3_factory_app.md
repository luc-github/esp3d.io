---
title: "esp32s3_hmi43v3_factory_app —— 工厂 / 恢复应用程序"
---

# esp32s3_hmi43v3_factory_app —— 工厂 / 恢复应用程序

## 简介

`esp32s3_hmi43v3_factory_app` 是一个自包含的恢复固件，用于 ESP32-S3 HMI 4.3" v3
开发板。它占用 `factory` OTA 分区，并在主手持控制器固件通过
`[ESP444]FACTORY` 软件命令触发恢复启动时运行。该应用程序提供了一个可通过触摸
导航的菜单，能够启动任意 OTA 槽位、从 SD 卡刷写新固件，以及更新 UI 资源分区
—— 全部无需连接 PC。

该开发板**没有物理按键、没有旋转编码器，也没有蜂鸣器**。所有导航操作都通过
三个屏幕上的虚拟图标完成，这些图标渲染在屏幕底部固定的提示栏中，并由 FT5x06
电容触摸控制器驱动。按键、编码器和蜂鸣器的硬件驱动代码从姊妹开发板原样保留
（见 [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md)），
当所有引脚均为 `GPIO_NUM_NC` 时会优雅地空操作。

---

## 模块概述

| 属性 | 值 |
|---|---|
| 目标 MCU | ESP32-S3 |
| 显示控制器 | RM68120，16 位 i80（8080 并行）总线 |
| 物理面板方向 | 480 × 272 横屏 |
| 逻辑画布（在外壳中旋转 90°） | 272 × 480 竖屏 |
| 触摸控制器 | FT5x06（I2C） |
| IO 扩展器 | TCA9554（I2C）—— 背光使能、触摸复位 |
| 物理按键 | **无**（全部为 `GPIO_NUM_NC`） |
| 旋转编码器 | **无**（全部为 `GPIO_NUM_NC`） |
| 蜂鸣器 | **无**（`GPIO_NUM_NC`） |
| SD 卡接口 | SPI（`SD_SPI_HOST`） |
| 恢复入口 | 仅软件触发（主固件 `[ESP444]FACTORY` 命令） |
| 自定义引导加载程序钩子 | **无** —— `ENABLE_CUSTOM_BOOT_LOADER` 处于关闭状态 |
| OTA 备份写入方 | 主固件（`esp444.cpp`） |
| 快照调试功能 | 可选（`ENABLE_SNAPSHOT`），GPIO0 触发 |

---

## 架构

```mermaid
graph TD
    subgraph "Main Firmware (任意目标)"
        ESP444["[ESP444]FACTORY 命令\n(esp444.cpp)"]
        BACKUP["备份 otadata → 0xB000\n(esp_flash_write)"]
        SETBOOT["设置启动分区 → factory\n(esp_ota_set_boot_partition)"]
    end

    subgraph "工厂分区 - esp32s3_hmi43v3_factory_app"
        APPMAIN["app_main()"]
        RESTORE["restore_otadata_from_backup()\n读取 0xB000，重新写入 0x10000\n清除备份扇区"]
        HW_INIT["硬件初始化\n(I2C → TCA9554 → RM68120 → GFX → 触摸)"]
        MENU["恢复菜单\ndraw_menu()"]
        INPUT["输入循环\n(触摸 / 编码器 / 按键)"]

        subgraph "Actions"
            BOOT["action_boot_partition(label)\nesp_ota_set_boot_partition + 重启"]
            FWFLASH["action_sd_update(label)\nSD → OTA API → 重启"]
            RESFLASH["action_sd_update_res()\nSD → esp_partition_write → 重启"]
        end
    end

    ESP444 --> BACKUP --> SETBOOT --> APPMAIN
    APPMAIN --> RESTORE
    RESTORE --> HW_INIT
    HW_INIT --> MENU
    MENU --> INPUT
    INPUT --> BOOT
    INPUT --> FWFLASH
    INPUT --> RESFLASH
```

---

## 组件参考

```mermaid
graph LR
    subgraph 工厂应用源码  boards/esp32s3_hmi43v3/Factory/main/
        MAIN["main.c\nRecovery menu, UI, actions"]
        GFX["gfx.c\nSimple graphics library"]
        RM68120C["rm68120.c\nRM68120 driver wrapper"]
        TOUCH["touch.c / touch.h\nFT5x06 polling driver"]
        BTN["buttons.c\nGPIO button driver - NC on this board"]
        ENC["encoder.c\nPCNT encoder driver - NC on this board"]
        BUZ["buzzer.c\nBit-bang buzzer - NC on this board"]
        SD["sdcard.c\nSPI SD mount/unmount"]
        LOG["factory_log.h\nCompile-time log gate"]
    end

    subgraph 共享硬件驱动
        RM68120_DRV["disp_rm68120\nsee display_drivers_i80.md"]
        FT5X06_DRV["touch_ft5x06\n见 touch_drivers.md"]
        TCA9554_DRV["io_tca9554\n见 io_expander_drivers.md"]
        I2C_BUS["bus_i2c\n见 communication_bus_drivers.md"]
    end

    subgraph "工具  Factory/tools/"
        FLASH_ALL["flash_all.py\n--recovery / --full / --fw"]
        FLASH_FACT["flash_factory.py\n仅 Factory 分区"]
    end

    MAIN --> GFX
    MAIN --> RM68120C
    MAIN --> TOUCH
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> BUZ
    MAIN --> SD
    MAIN --> LOG
    GFX --> RM68120C
    RM68120C --> RM68120_DRV
    TOUCH --> FT5X06_DRV
    TOUCH --> I2C_BUS
    MAIN --> TCA9554_DRV
    MAIN --> I2C_BUS
```

### `main.c` — 恢复应用核心

入口点与调度核心。职责：

- 在执行任何其他操作之前先调用 `restore_otadata_from_backup()`。
- 按正确顺序初始化外设：I2C 总线 → TCA9554 → RM68120 → GFX → 按键 → 编码器 → 触摸 → 蜂鸣器。
- 探测 SD 卡上的 `esp3dfw.bin` / `ui_resources.bin`，并据此构建菜单。
- 运行输入循环：编码器点击、物理按键（空操作）和触摸事件全部经由 `dispatch_button()` 分发。
- 在 BTN_3（虚拟 OK 按键）上执行选中的菜单动作。

关键类型与函数：

| 符号 | 说明 |
|---|---|
| `menu_item_t` | `{ label, action, color }` —— 一个菜单项 |
| `restore_otadata_from_backup()` | 读取 `0xB000` 处的备份，重新写入 `0x10000`，清除备份扇区 |
| `boot_partition(label)` | 调用 `esp_ota_set_boot_partition`，随后调用 `esp_restart` |
| `probe_sd_files()` | 挂载 SD 卡，检查 `esp3dfw.bin` 与 `ui_resources.bin`，然后卸载 |
| `draw_menu()` | 全屏重绘：标题栏、活动分区信息、SD 指示、全部菜单项、页脚、提示栏 |
| `draw_menu_item(index)` | 重绘单个菜单项；选中时绘制高亮框 |
| `menu_move(direction)` | 循环移动选择索引，并重绘受影响的两个菜单项 |
| `dispatch_button(btn)` | 将 BTN_1→上移、BTN_2→下移、BTN_3→执行 进行分发 |
| `touch_hint_hit_test(x, y)` | 以图标中心的中点（而非屏幕三等分）将触摸点分配给 BTN_1/2/3 |
| `draw_button_hints()` | 在底部提示栏绘制三个圆形图标 |
| `draw_button_hint_pressed(btn)` | 短暂改变某个图标的颜色，提供触摸按下的视觉反馈 |
| `show_status(msg, color)` | 在页脚区域写入一条消息 |
| `clear_status()` | 恢复默认的 "Power off to cancel" 页脚 |
| `draw_progress(percent)` | 在刷写过程中绘制进度条和百分比标签 |
| `action_boot_partition(label)` | 启动指定分区；未找到时显示错误 |
| `action_sd_update(label)` | 将 `esp3dfw.bin` 刷写到指定的 OTA 分区 |
| `action_sd_update_res()` | 将 `ui_resources.bin` 刷写到 `ui_resources` 数据分区 |
| `snapshot_take()` | 调试：将一次全屏重绘捕获为 SD 卡上的 `.raw` 文件 |
| `snapshot_check()` | 轮询 GPIO0，按下时调用 `snapshot_take()` |

---

### `gfx.c` — 图形库

一个极简的软件渲染绘图层，使用静态 `line_buf[SCREEN_WIDTH]` 数组，每次只处理一条**水平扫描线**。不进行堆分配；所有操作都写入 `line_buf`，并通过 `gfx_flush()` 刷新。

**像素编码**：每个像素都以**大端 RGB565** 存储（SPI 约定：`swapped = (color >> 8) | (color << 8)`）。`rm68120.c` 封装层在发送给显示控制器之前会做字节交换，恢复为本机字节序。该约定由每块开发板的 `gfx.c` 共用；各开发板的显示封装层负责撤销这次交换。

| 函数 | 说明 |
|---|---|
| `gfx_init()` | 空操作；为扩展预留 |
| `gfx_clear(color)` | 逐行填充屏幕 |
| `gfx_hline(x, y, w, color)` | 水平线；裁剪到屏幕边界内 |
| `gfx_vline(x, y, h, color)` | 垂直线；每个像素调用一次 `gfx_flush()` |
| `gfx_rect(x, y, w, h, color)` | 通过四次画线调用绘制四边边框 |
| `gfx_fill_rect(x, y, w, h, color)` | 填充矩形，逐行绘制 |
| `gfx_draw_char(x, y, c, fg, bg)` | 从内置 `font12x24` 表绘制 12×24 位图字形 |
| `gfx_draw_string(x, y, str, fg, bg)` | 逐字符调用 `gfx_draw_char`；到达屏幕边缘时停止 |
| `gfx_flush(x0,y0,x1,y1,data,count)` | **内部函数**：调用 `rm68120_flush`，并可选调用 `snap_write` |
| `gfx_snapshot_begin(filepath)` | 打开 `.raw` 文件，写入 8 字节头，并预填充为黑色 |
| `gfx_snapshot_end()` | 关闭 `.raw` 文件 |
| `gfx_snapshot_is_capturing()` | 当快照文件处于打开状态时返回 `true` |
| `snap_write(...)` | 将大端像素字节交换回本机字节序，定位到像素偏移后写入 |

---

### `rm68120.c` — RM68120 显示驱动封装

封装共享的 `disp_rm68120` 组件（参见
[display_drivers_i80.md](display_drivers_i80.md)），并加入出厂应用同步绘图模型所需的同步逻辑。

RM68120 的 i80 总线使用**异步传输**：`esp_lcd_panel_draw_bitmap()` 将传输加入队列后立即返回；传输完成时触发 ISR 回调。在上一次传输完成之前，出厂应用不得覆盖共享的 `scratch[]` 缓冲区。

**同步机制**使用一个预先给定的二值信号量：

```
Init:             xSemaphoreGive(s_flush_done_sem)      ← pre-given; first flush proceeds immediately
rm68120_flush():
  1.              xSemaphoreTake(s_flush_done_sem)       ← block until previous done
  2.              byte-swap pixels into scratch[]
  3.              esp_lcd_panel_draw_bitmap(...)          ← queue new transfer
rm68120_flush_ready_cb() [ISR, IRAM_ATTR]:
                  xSemaphoreGiveFromISR(s_flush_done_sem) ← unblock next flush
```

这是出厂应用中等价于 BSP 中面向 LVGL 的
`i80_flush_ready_cb()` → `lv_display_flush_ready()` 模式（参见
[esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md)）。

ISR 回调链：

```
ESP-LCD i80 transfer done
  → disp_rm68120_notify_flush_ready()   (internal, registered with esp-lcd)
    → rm68120_flush_ready_cb()          (factory app, passed as user_ctx)
      → xSemaphoreGiveFromISR()
```

**字节交换**：`gfx.c` 生成大端 RGB565；i80 面板需要本机字节序。
`rm68120_flush()` 在调用 `esp_lcd_panel_draw_bitmap()` 之前，先将其反转字节序到静态的
`scratch[SCREEN_WIDTH]` 缓冲区（无堆分配）。像素数量被限制在 `SCREEN_WIDTH` 以内，作为安全保护。

| 符号 | 描述 |
|---|---|
| `rm68120_init()` | 创建信号量（预先给出），调用 `disp_rm68120_configure()`，获取面板句柄 |
| `rm68120_flush_ready_cb()`（IRAM_ATTR） | ISR：使用 `portYIELD_FROM_ISR` 给出 `s_flush_done_sem` |
| `rm68120_flush(x0,y0,x1,y1,data,len)` | 获取信号量，交换字节序到 `scratch[]`，调用 `esp_lcd_panel_draw_bitmap()` |

---

### `touch.c` / `touch.h` — FT5x06 触摸驱动

对共享 `touch_ft5x06` 组件的轻量封装（参见
[touch_drivers.md](touch_drivers.md)）。

**此开发板的值得注意的特性**：

- FT5x06 自动检测到的 x/y 最大值在此硬件上**不可靠**。
  改为使用 `hw_config.h` 中硬编码的 `TOUCH_X_MAX` 和 `TOUCH_Y_MAX`。
- `touch_init()` 运行时 I2C 总线已经启动（`app_main()` 中的 TCA9554 初始化先将其启动）。
  `touch_init()` 内部的 `bus_i2c_init()` 是幂等的，不会重新初始化并返回 `ESP_OK`。
- 触摸复位引脚通过 TCA9554 IO 扩展器路由。TCA9554 的 `initial_output` 掩码在调用
  `touch_init()` 之前释放复位，因此当驱动配置 FT5x06 时，它已经脱离复位状态。

```c
typedef struct {
    bool     pressed;
    int16_t  x;   /* screen pixel column  (0 … SCREEN_WIDTH-1)  */
    int16_t  y;   /* screen pixel row     (0 … SCREEN_HEIGHT-1) */
} touch_point_t;
```

在 `touch_read()` 中应用的坐标映射：

```
x_screen = data.x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
y_screen = data.y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

---

### `buttons.c` — 按键驱动

实现 `buttons_init()`、`button_is_pressed()` 和 `button_wait_press()`。
在此开发板上，每个按键引脚都是 `GPIO_NUM_NC`；`buttons_init()` 计算出一个零引脚掩码并返回，
不触及 GPIO 硬件。每次主循环迭代都会调用 `button_wait_press(100 ms)`，它始终返回
`BTN_NONE`，因此 `dispatch_button` 不执行任何操作。为了可移植性，代码与姊妹开发板保持一致，未作更改。

`pin_bit()` 辅助函数在运行时使用 `GPIO_IS_VALID_GPIO()` 转换 `gpio_num_t`，
以避免对 `GPIO_NUM_NC`（其值为 `-1`）进行负数移位而产生未定义行为。

---

### `buzzer.c` — 蜂鸣器驱动

位控（bit-bang）方波蜂鸣器（2 700 Hz，40 ms）。与 pibot_pendant_v1_0 自定义引导程序中的
`beep_short()` 采用相同技术（见
[pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)）。在此开发板上
`BUZZER_PIN` 为 `GPIO_NUM_NC`；`buzzer_init()` 和 `buzzer_beep_short()` 都会用
`GPIO_IS_VALID_GPIO(BUZZER_PIN)` 做保护并立即返回。

---

### `encoder.c` — 旋转编码器驱动

基于 PCNT 的正交解码器（100 个定位卡点，`PULSES_PER_DETENT = 4`，毛刺滤波
1 000 ns）。在此开发板上 `ENCODER_A_PIN` 和 `ENCODER_B_PIN` 为 `GPIO_NUM_NC`；
`encoder_init()` 会检测到这一点并返回 `ESP_OK`，不触碰 PCNT 外设。`encoder_read()`
检查 `s_initialized` 并始终返回 `0`。在主循环中：顺时针（CW）→ `menu_move(-1)`（向上），
逆时针（CCW）→ `menu_move(+1)`（向下）。

---

### `sdcard.c` — SD 卡驱动

通过 ESP-IDF 的 `esp_vfs_fat_sdspi_mount()` 以 SPI 模式访问 SD 卡。

| 设计决策 | 详情 |
|---|---|
| 幂等挂载 | `card != NULL` 保护可避免重复挂载 |
| SPI 总线生命周期 | 仅初始化一次（`spi_bus_inited` 保护）；卸载时**从不释放**——释放可能干扰 TFT 的 SPI；重新挂载时复用 |
| 挂载点 | `/sdcard` |
| 最大打开文件数 | 4 |
| 失败时格式化 | `false`——出厂应用从不格式化卡 |

---

### `factory_log.h` — 日志门控

独立于 `sdkconfig` 的编译期日志级别门控：

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` 由 `Factory/CMakeLists.txt` 中的
`ENABLE_FACTORY_DEBUG_LOG` 设置。警告和错误（`ESP_LOGW` / `ESP_LOGE`）
始终处于启用状态，不受此开关影响。

`factory_log_silence_sd_stack()` 在运行时静默八个 ESP-IDF SD/FAT 驱动日志标签
（`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、
`fatfs`、`sdspi`、`sd_diskio`）。这在调试构建中是必要的，因为 sdkconfig 的日志级别上限被提高到了
`INFO`——否则 SD 协议栈会用大量对调试工厂应用毫无帮助的内部信息刷屏 UART。

---

## 显示系统

```mermaid
flowchart TD
    APP["main.c\ndraw_menu / draw_progress / draw_flashing_screen"]
    GFX["gfx.c\ngfx_hline / gfx_fill_rect / gfx_draw_string\nbig-endian RGB565 in line_buf"]
    RM["rm68120.c  rm68120_flush()\n1. xSemaphoreTake\n2. byte-swap big-endian → native in scratch[]\n3. esp_lcd_panel_draw_bitmap()"]
    ISR["rm68120_flush_ready_cb()  ISR\nxSemaphoreGiveFromISR"]
    DRV["disp_rm68120 component\n(display_drivers_i80)"]
    HW["RM68120 Panel\n16-bit i80 parallel bus\nnative RGB565"]

    APP --> GFX
    GFX -->|"gfx_flush()"| RM
    RM --> DRV
    DRV --> HW
    HW -->|"传输完成中断"| DRV
    DRV -->|"disp_rm68120_notify_flush_ready()"| ISR
    ISR -->|"信号量释放"| RM
```

### 像素字节序约定

```
gfx.c layer     big-endian     (color >> 8) | (color << 8)
rm68120.c        un-swap        (v >> 8) | (v << 8)  into scratch[]
Panel            native RGB565  transmitted on i80 bus
```

### 物理分辨率与逻辑分辨率

RM68120 面板的物理分辨率为 480 × 272（横向）。手持控制器外壳将其旋转
90° 安装，因此出厂应用的逻辑画布为**宽 272 × 高 480**（纵向）。
`hw_config.h` 中的所有布局常量（`SCREEN_WIDTH`、`SCREEN_HEIGHT`、
`MENU_START_Y` 等）反映的都是**逻辑**纵向尺寸。RM68120 驱动配置为
`DISP_RM68120_ORIENTATION_LANDSCAPE`，由它处理物理旋转。

---

## 输入系统

该开发板**仅支持触摸**。底部提示栏中渲染的三个虚拟导航图标分别充当
BTN_1（▲ 上）、BTN_2（▼ 下）和 BTN_3（✔ 确认）。

```mermaid
flowchart LR
    TC["FT5x06\nI2C 通过共享总线"]
    TR["touch_read()\n重新缩放 → 屏幕像素"]
    EDGE{"前沿？\ntouch_was_pressed 标志"}
    HT["touch_hint_hit_test(x, y)\nBTN_1 / BTN_2 / BTN_3 / BTN_NONE"]
    FB["视觉反馈\ndraw_button_hint_pressed(vbtn)\n80 毫秒延迟\ndraw_button_hints()"]
    DB["dispatch_button(vbtn)\nBTN_1 → menu_move(-1)\nBTN_2 → menu_move(+1)\nBTN_3 → execute_selected_action()"]

    TC --> TR --> EDGE
    EDGE -->|"新的按下"| HT --> FB --> DB
    EDGE -->|"按住 / 释放"| TC
```

### 触摸命中检测

三个图标中心位于固定的水平位置：

```
BTN_HINT_CX1 = SCREEN_WIDTH/2 - 100    ▲  Up
BTN_HINT_CX2 = SCREEN_WIDTH/2          ▼  Down
BTN_HINT_CX3 = SCREEN_WIDTH/2 + 100    ✔  OK / Select
```

命中区域使用**图标中心之间的中点**，而不是屏幕宽度的三等分。
在 272 px 宽的画布上，图标大致占据中间的 200 px；
若按三等分划分，会给 BTN_1 和 BTN_3 分配错误的区域。

```
x < (CX1+CX2)/2   →  BTN_1
x < (CX2+CX3)/2   →  BTN_2
x ≥ (CX2+CX3)/2   →  BTN_3
```

`touch_was_pressed` 标志可防止按住触摸时重复触发；
`dispatch_button` 仅在每次按下的**前缘**触发。

---

## 恢复入口与 OTA 备份 / 恢复

### 入口路径对比

| 带物理按键的开发板 | esp32s3_hmi43v3 |
|---|---|
| 自定义 bootloader（`hooks.c`）在开机时若按键被按住，则备份并擦除 otadata | 无自定义 bootloader |
| otadata 被擦除时启动恢复分区 | 由主固件 `[ESP444]FACTORY` 命令触发恢复 |
| 备份由 bootloader 写入（`esp_rom_spiflash_write`） | 备份由主固件写入（`esp444.cpp`、`esp_flash_write`） |

有关 bootloader 侧的备份细节，参见 [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md)。

### 备份扇区布局（flash 偏移 `0xB000`，4 KB 扇区）

```
Offset  Size  Content
0x00    32    entry1 — first OTA data record
0x20    32    entry2 — second OTA data record
0x40     4    magic  — 0xAA55AA55 (confirms valid backup)
0x44    …    0xFF padding
```

备份扇区位于 bootloader 结束位置与分区表（`0xC000`）之间，在所有受支持的 flash 布局中，这部分空间都没有划分分区。

### `restore_otadata_from_backup()` 流程

```mermaid
flowchart TD
    A["从 0xB040 读取 magic"]
    B{magic == 0xAA55AA55？}
    C["未找到备份\nreturn false"]
    D["从 0xB000 读取 entry1\n从 0xB020 读取 entry2"]
    E{"两个条目\n是否全为 0xFF？"}
    F["otadata 为空 - 跳过恢复"]
    G["擦除 otadata 扇区 0x10000\n擦除 otadata 扇区 0x11000"]
    H["写入 entry1 → 0x10000\n写入 entry2 → 0x11000"]
    I["擦除备份扇区 0xB000\n（防止下次启动时重复恢复）"]
    J["return true"]

    A --> B
    B -->|否| C
    B -->|是| D --> E
    E -->|是| F --> I
    E -->|否| G --> H --> I
    I --> J
```

> **sdkconfig 要求**：factory sdkconfig 必须设置
> `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。`esp_flash_erase_region(NULL,
> 0xB000, …)` 指向的地址低于第一个分区；对于这类地址，ESP-IDF 默认会中止操作。
> 这是有意为之——factory app 是一个特权恢复工具，直接管理 flash。

---

## 恢复菜单

```mermaid
stateDiagram-v2
    [*] --> DrawMenu : app_main() 完成
    DrawMenu --> Idle : draw_menu() - 全屏渲染

    state Idle {
        [*] --> WaitInput
        WaitInput --> MoveUp   : BTN_1 或编码器顺时针
        WaitInput --> MoveDown : BTN_2 或编码器逆时针
        WaitInput --> Execute  : BTN_3
        MoveUp   --> WaitInput : menu_move(-1) + 重绘两项
        MoveDown --> WaitInput : menu_move(+1) + 重绘两项
    }

    Execute --> BootPartition  : "启动 app0/app1" 已选中
    Execute --> FlashFirmware  : "SD → app0/app1" 已选中
    Execute --> FlashResources : "SD → 资源" 已选中

    BootPartition  --> [*]      : esp_restart()
    FlashFirmware  --> [*]      : 成功 → 2 秒后 esp_restart()
    FlashFirmware  --> DrawMenu : 失败 → 延时 3 秒，重绘
    FlashResources --> [*]      : 成功 → 2 秒后 esp_restart()
    FlashResources --> DrawMenu : 失败 → 延迟 3 秒，重绘
```

### 菜单项

菜单项在启动时根据检测到的分区和 SD 卡内容动态生成：

| 标签 | 动作枚举 | 颜色 | 条件 |
|---|---|---|---|
| 启动 app0 | `MENU_ACTION_BOOT_APP0` | 白色 | 始终 |
| 启动 app1 | `MENU_ACTION_BOOT_APP1` | 白色 | 仅当 `app1` 分区存在时 |
| SD → app0 | `MENU_ACTION_SD_UPDATE_APP0` | 绿色 | 始终（运行时探测 SD 卡） |
| SD → app1 | `MENU_ACTION_SD_UPDATE_APP1` | 绿色 | 仅当 `app1` 分区存在时 |
| SD → 资源 | `MENU_ACTION_SD_UPDATE_RES` | 青色 | 始终 |

选中项以深蓝色框（`MENU_HIGHLIGHT`）和亮蓝色文字（`MENU_HIGHLIGHT_TXT`）高亮显示。
其他所有项使用其指定的 `color`。

### 屏幕布局（272 × 480 竖屏逻辑画布）

```
┌──────────────────────────────────────────┐  y=0
│  Recovery vX.Y.Z              (header)   │  y=13
├──────────────────────────────────────────┤  y=40
│  Active: app0 (default)  SD: FW RES      │  y=45–68
├──────────────────────────────────────────┤  y=88
│  ┌──────────────────────────────────┐    │  MENU_START_Y=94
│  │  Boot app0    ← selected, blue  │    │  MENU_ITEM_H=34
│  ├──────────────────────────────────┤    │
│  │  SD → app0                      │    │
│  ├──────────────────────────────────┤    │
│  │  SD → resources                 │    │
│  └──────────────────────────────────┘    │
├──────────────────────────────────────────┤  STATUS_Y
│  Power off to cancel  (or status msg)    │  footer zone
├──────────────────────────────────────────┤  BTN_HINT_BASE_Y
│   (▲ BTN_1)  (▼ BTN_2)  (✔ BTN_3)      │  hint bar (BTN_HINT_H px)
└──────────────────────────────────────────┘  SCREEN_HEIGHT=480
     CX1=36      CX2=136     CX3=236        (SCREEN_WIDTH=272)
```

---

## 刷写操作

### 固件刷写 — `action_sd_update(label)`

```mermaid
sequenceDiagram
    participant APP as app_main
    participant SD  as sdcard
    participant OTA as ESP-IDF OTA API
    participant GFX as gfx / rm68120

    APP->>SD:  sdcard_mount()
    SD-->>APP: ESP_OK
    APP->>SD:  fopen("/sdcard/esp3dfw.bin")
    APP->>GFX: draw_flashing_screen()
    APP->>OTA: esp_ota_begin(update_part, fw_size, &handle)
    loop 读取 1 KB 数据块直到 EOF
        APP->>SD:  fread(buf, 1, 1024, fw_file)
        APP->>OTA: esp_ota_write(handle, buf, read_len)
        APP->>GFX: draw_progress(percent)
    end
    APP->>OTA: esp_ota_end(handle)
    APP->>OTA: esp_ota_set_boot_partition(update_part)
    APP->>SD:  rename("esp3dfw.bin" → "esp3dfw.ok")
    APP->>SD:  sdcard_unmount()
    APP->>GFX: draw_result(true, "Success! Rebooting...")
    APP->>APP: vTaskDelay(2 s) → esp_restart()
```

失败时，通过 `esp_ota_abort()` 中止 OTA 句柄，文件被重命名为
`esp3dfw.bad`，并在 3 秒延迟后重新绘制菜单。

### 资源刷写 — `action_sd_update_res()`

使用 `esp_partition_erase_range()` + `esp_partition_write()` 而非 OTA
API（`ui_resources` 分区的类型为 `DATA`，而非 `APP`）。

| 步骤 | 详情 |
|---|---|
| 定位分区 | `esp_partition_find_first(TYPE_DATA, ANY, "ui_resources")` |
| 变体检查 | 读取并记录前 16 字节：`ESP3` 魔数 + 12 字符的变体字符串 |
| 擦除 | `esp_partition_erase_range(res_part, 0, res_part->size)` |
| 写入 | 以 1 KB 为单位调用 `esp_partition_write(res_part, offset, buf, len)` |
| 成功时重命名 | `ui_resources.bin` → `ui_resources.ok` |
| 失败时重命名 | `ui_resources.bin` → `ui_resources.bad` |

---

## 快照系统（调试，`ENABLE_SNAPSHOT`）

编译启用后，GPIO0（板载 BOOT 按键）作为快照触发器。
`snapshot_check()` 在每次主循环迭代的开头以及刷写进度更新期间被轮询。

```mermaid
flowchart TD
    POLL["snapshot_check()\n在主循环中调用 + 烧写期间调用"]
    GPIO{"GPIO0 == 0?"}
    DEB["vTaskDelay(50 ms) + 重新检查"]
    STILL{"仍为 0?"}
    MOUNT["sdcard_mount()"]
    NUM["snap_find_next_number()\n扫描 /sdcard/snap000.raw … snap999.raw"]
    OPEN["gfx_snapshot_begin('/sdcard/snapNNN.raw')\n写入 8 字节头 + 预填充黑色"]
    REDRAW["全屏重绘\ndraw_menu()  或  draw_flashing_screen + draw_progress()"]
    CLOSE["gfx_snapshot_end()\nfclose + 计数器加一"]
    WAIT["等待 GPIO0 释放 + 50 ms 消抖"]

    POLL --> GPIO
    GPIO -->|否| POLL
    GPIO -->|是| DEB --> STILL
    STILL -->|否| POLL
    STILL -->|是| MOUNT --> NUM --> OPEN --> REDRAW --> CLOSE --> WAIT --> POLL
```

### 原始文件格式

```
Offset   Size      Content
0        4 bytes   uint32_t width  (little-endian) = SCREEN_WIDTH
4        4 bytes   uint32_t height (little-endian) = SCREEN_HEIGHT
8        W×H×2     Native RGB565 pixels, row-major
```

272 × 480 的总大小：`8 + 272 × 480 × 2 = 261,128 bytes`。

`snap_write()` 在写入前会从大端序（`gfx.c` 使用的 SPI 约定）转换回本机字节序，
因此文件中包含真正的 RGB565 数据，无需进一步处理即可解码。

完整的快照流水线参考请参见
[docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)。

---

## 初始化顺序

```mermaid
flowchart TD
    START["app_main()"]
    SILENCE["factory_log_silence_sd_stack()"]
    RESTORE["restore_otadata_from_backup()"]
    I2C["bus_i2c_init(TOUCH_I2C_PORT_IDX, SDA, SCL, freq)"]
    TCA["io_tca9554_configure()\ndirection_mask + initial_output\n→ 背光开启，触摸 RST 释放"]
    DISP["rm68120_init()\n创建信号量 → disp_rm68120_configure()\n→ 获取面板句柄"]
    GFX["gfx_init()  （空操作）"]
    BTN["buttons_init()  - 空操作（所有引脚 NC）"]
    ENC["encoder_init()  - 空操作（所有引脚 NC）"]
    TOUCH["touch_init()\nbus_i2c_init（幂等）→ touch_ft5x06_configure()"]
    BUZ["buzzer_init()   - 空操作（引脚 NC）"]
    PART["检测 app1 分区\n(esp_partition_find_first)"]
    PROBE["probe_sd_files()\n挂载 SD，检查 esp3dfw.bin + ui_resources.bin"]
    BUILD["构建 menu_items[]"]
    MENU["draw_menu()"]
    SNAP["（ENABLE_SNAPSHOT）\ngpio_config(GPIO_NUM_0)"]
    LOOP["主输入循环"]

    START --> SILENCE --> RESTORE --> I2C --> TCA --> DISP --> GFX
    GFX --> BTN --> ENC --> TOUCH --> BUZ --> PART --> PROBE --> BUILD --> MENU --> SNAP --> LOOP
```

> **顺序约束**：TCA9554 必须在 `rm68120_init()` 之前初始化（背光使能位于扩展器的
> `initial_output` 寄存器中），也必须在 `touch_init()` 之前初始化（触摸复位同样通过
> 扩展器路由）。因此，共享的 I2C 总线必须在这两者之前就绪。

---

## 刷写工具

### `flash_all.py`

多模式刷写工具，通过 Python 子进程使用 `esptool`。

| 模式 | 刷写的文件 | 使用场景 |
|---|---|---|
| `--recovery` | bootloader + partitions + factory | 首次开发板配置 |
| `--full --fw <bin>` | bootloader + partitions + factory + firmware | 完整的出厂设置 |
| `--fw <bin>` | 仅固件（app0 位于 `0x20000`） | 开发迭代 |

所有模式：
- 从 `CP210x`、`CH340`、`CH910`、`FTDI` 或 `USB Serial` 描述符自动检测串口；失败时回退到第一个可用端口。
- 从 `partitions*.csv` 自动检测出厂分区偏移（回退到 `0x7A0000`）。
- 默认情况下，文件来自 `installer/` 子目录。
- 固定偏移：bootloader `0x1000`、分区表 `0xC000`、app0 `0x20000`。

### `flash_factory.py`

单一用途工具，仅刷写出厂分区，适用于在迭代恢复应用时无需重新刷写 bootloader
或固件的场景。

- 从分区 CSV 自动检测出厂偏移（与 `flash_all.py` 相同的 CSV 搜索逻辑）。
- `--offset` 覆盖自动检测结果。
- 默认为 `installer/factory.bin`。
- `--port`、`--baud`、`--bin` 覆盖自动检测的默认值。

---

## 与其他出厂应用的主要差异

| 特性 | **esp32s3_hmi43v3** | pibot_pendant_v1_0 | esp32_3248s035r |
|---|---|---|---|
| 显示总线 | 16 位 i80 并行（RM68120） | SPI（ILI9341） | SPI（ST7796） |
| 显示驱动文件 | `rm68120.c` | `ili9341.c` | `st7796.c` |
| 刷新同步 | 二进制信号量 — 异步 i80 | 同步 SPI | 同步 SPI |
| 触摸控制器 | FT5x06（I2C，电容式） | XPT2046（SPI，电阻式） | XPT2046（SPI，电阻式） |
| 触摸 x/y 最大值 | **固定**（自动检测会得到错误值） | 从芯片读取 | 已校准 |
| IO 扩展器 | TCA9554 — 背光 + 触摸 RST | 无 | 无 |
| 物理按键 | **无**（全部为 `GPIO_NUM_NC`） | 3 × GPIO | 3 × GPIO |
| 旋转编码器 | **无**（全部为 `GPIO_NUM_NC`） | PCNT 编码器 | PCNT 编码器 |
| 蜂鸣器 | **无**（`GPIO_NUM_NC`） | 位操作 GPIO | 位操作 GPIO |
| 自定义 bootloader | **否** | 是 — 备份并擦除 otadata | 是 |
| 恢复入口 | 仅软件 `[ESP444]FACTORY` | 启动时按住按键 | 启动时按住按键 |
| OTA 备份执行者 | 主固件（`esp444.cpp`） | 自定义 bootloader（`hooks.c`） | 自定义 bootloader（`hooks.c`） |

---

## 相关文档

| 文档 | 相关性 |
|---|---|
| [esp32s3_hmi43v3_bsp.md](esp32s3_hmi43v3_bsp.md) | BSP `board_init.c` — 主固件使用的相同 RM68120 + FT5x06 + TCA9554 组合 |
| [esp32s3_hmi43v3_build.md](esp32s3_hmi43v3_build_scripts.md) | 该开发板的变体构建脚本 |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | 姊妹实现，带物理按键、编码器、蜂鸣器和自定义 bootloader |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | 自定义 bootloader 钩子，执行该开发板跳过的 otadata 备份 |
| [display_drivers_i80.md](display_drivers_i80.md) | 共享的 `disp_rm68120` 组件，由 `rm68120.c` 封装 |
| [touch_drivers.md](touch_drivers.md) | 共享的 `touch_ft5x06` 组件，由 `touch.c` 封装 |
| [io_expander_drivers.md](io_expanders.md) | `io_tca9554` 组件，用于背光使能和触摸复位 |
| [docs/Factory/factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md) | 通用出厂应用设计；所有开发板共用的模式 |
| [docs/Factory/Snapshot system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | 快照捕获流水线参考 |
| [docs/architecture/display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 与 RGB/i80 并行驱动架构；旋转与方向计算 |
