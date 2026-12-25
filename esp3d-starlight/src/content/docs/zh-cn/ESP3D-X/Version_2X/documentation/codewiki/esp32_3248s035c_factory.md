---
title: "esp32_3248s035c — 出厂恢复应用"
---

# esp32_3248s035c — 出厂恢复应用

## 简介

`esp32_3248s035c_factory` 模块是 ESP32-3248S035C 开发板的**独立恢复固件** — 该开发板配备一块 320×480 电容触摸 TFT 屏幕。它完全位于 `boards/esp32_3248s035c/Factory/` 目录内，并作为一个独立的 ESP-IDF 工程编译，与主手持控制器固件完全独立。

与带有物理恢复按键的开发板（例如 `pibot_pendant_v1_0`）不同，ESP32-3248S035C 在 GPIO 层面**没有接入任何物理按键**（`BUTTON_n_PIN = GPIO_NUM_NC`）。恢复模式只能通过主固件发出的 **`[ESP444]FACTORY` 软件命令**进入，该命令会备份 OTA 数据并切换启动分区。随后，出厂应用会在启动时恢复该备份，然后显示可通过触摸导航的菜单。

**主要职责：**
- 恢复进入前由主固件写入的 OTA 分区数据
- 在 ST7796 显示屏上显示可通过触摸导航的恢复菜单
- 从 SD 卡刷写固件更新（`esp3dfw.bin` → `app0` / `app1`）
- 从 SD 卡刷写 UI 资源更新（`ui_resources.bin` → `ui_resources`）
- 按需重启进入所选的 OTA 分区

---

## 硬件概况

| 特性 | 详情 |
|---|---|
| SoC | ESP32（单核 PCNT，无 PSRAM） |
| 显示屏 | ST7796 SPI TFT — 320 × 480 px，竖屏 |
| 触摸 | GT911 电容触摸（I2C）— 坐标已由 IC 预先校准 |
| 物理按键 | **无** — `BUTTON_1/2/3_PIN = GPIO_NUM_NC` |
| 旋转编码器 | **无** — `ENCODER_A/B_PIN = GPIO_NUM_NC` |
| 蜂鸣器 | **无** — `BUZZER_PIN = GPIO_NUM_NC` |
| SD 卡 | SPI（与显示屏 SPI 使用独立的主机） |
| 字体 | 位图 11 × 21 px（`font11x21`） |
| 自定义 bootloader | **否** — 启动入口仅通过软件方式 `[ESP444]` 进入 |

> **外设桩模式：** 按键、编码器和蜂鸣器驱动在 `app_main` 中会被初始化并轮询，方式与那些_确实_带有这些部件的开发板完全相同。每个驱动都会对 `GPIO_NUM_NC` 做保护，从而成为安全的空操作。这使得 Factory 源码树在各开发板变体之间保持一致，只需极少的 `#ifdef` 开销。

---

## 架构概述

```mermaid
graph TD
    subgraph Factory["工厂应用 - boards/esp32_3248s035c/Factory/"]
        MAIN["main.c\napp_main · 菜单系统\nOTA 操作 · UI 绘制"]
        GFX["gfx.c\n像素渲染\n快照捕获"]
        ST7796["st7796.c\nSPI 显示驱动"]
        TOUCH["touch.c\nGT911 轮询封装"]
        SDCARD["sdcard.c\nSPI SD VFS 挂载"]
        BUTTONS["buttons.c\nGPIO 占位（NC）"]
        ENCODER["encoder.c\nPCNT 占位（NC）"]
        BUZZER["buzzer.c\nGPIO 占位（NC）"]
        FACTLOG["factory_log.h\n调试日志开关"]
    end

    subgraph Shared["共享硬件驱动"]
        GT911["touch_gt911\nhardware/common/drivers"]
        I2C["bus_i2c\nhardware/common/drivers"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        OTA["esp_ota_ops"]
        FLASH["esp_flash / esp_partition"]
        SPI["SPI 主机驱动"]
        VFS["esp_vfs_fat / sdspi"]
        PCNT["pulse_cnt"]
    end

    MAIN --> GFX
    MAIN --> TOUCH
    MAIN --> SDCARD
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> FACTLOG
    MAIN --> OTA
    MAIN --> FLASH

    GFX --> ST7796
    ST7796 --> SPI

    TOUCH --> GT911
    GT911 --> I2C

    SDCARD --> VFS
    ENCODER --> PCNT
```

---

## 组件关系

```mermaid
graph LR
    subgraph "渲染管线"
        MAIN_DRAW["draw_menu()\ndraw_progress()\ndraw_result()"]
        GFX_API["gfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_string"]
        LINEBUF["静态 line_buf[320]\n（避免堆分配）"]
        GFX_FLUSH["gfx_flush()\n（内部）"]
        ST7796_FLUSH["st7796_flush()\nSPI 分块写入"]
        SNAP_WRITE["snap_write()\n文件像素镜像"]
    end

    MAIN_DRAW --> GFX_API
    GFX_API --> LINEBUF
    GFX_API --> GFX_FLUSH
    GFX_FLUSH --> ST7796_FLUSH
    GFX_FLUSH -.->|"ENABLE_SNAPSHOT"| SNAP_WRITE

    subgraph "输入管线"
        LOOP["主循环"]
        ENC["encoder_read()"]
        BTN["button_wait_press()"]
        TCH["touch_read()"]
        HIT["touch_hint_hit_test()"]
        DISPATCH["dispatch_button()"]
    end

    LOOP --> ENC
    LOOP --> BTN
    LOOP --> TCH
    TCH --> HIT
    HIT --> DISPATCH
    ENC --> DISPATCH
    BTN --> DISPATCH
```

---

## 启动与初始化顺序

`app_main` 函数遵循严格的顺序。OTA 数据必须在任何显示屏或外设初始化**之前**恢复，以确保即使设备在恢复会话期间被重新上电，分区状态依然正确。

```mermaid
sequenceDiagram
    participant FW as 主固件<br/>(esp444.cpp)
    participant BL as 引导程序
    participant APP as app_main

    FW->>FW: 备份 otadata → 0xB000
    FW->>BL: esp_ota_set_boot_partition("factory")
    FW->>FW: esp_restart()
    BL->>APP: 启动 factory 分区

    APP->>APP: factory_log_silence_sd_stack()
    APP->>APP: restore_otadata_from_backup()
    note over APP: 读取魔数 @ 0xB040<br/>恢复 → 0x10000<br/>擦除备份扇区

    APP->>APP: st7796_init() + 背光开启
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init()
    APP->>APP: touch_init() [GT911 通过 I2C]
    APP->>APP: buzzer_init()

    APP->>APP: 检测 app0/app1 分区
    APP->>APP: probe_sd_files()
    note over APP: 挂载 SD 卡，检查<br/>esp3dfw.bin 与 ui_resources.bin<br/>卸载 SD 卡

    APP->>APP: 构建 menu_items[]
    APP->>APP: draw_menu()
    APP->>APP: 进入主事件循环
```

---

## OTA 备份 / 恢复机制

该机制确保开发板即使在恢复过程中断电，也能回到正确的 OTA 应用程序。主固件写入备份；出厂应用程序读取并恢复它。

```mermaid
flowchart TD
    A["主固件接收\n[ESP444]FACTORY"] --> B["esp444.cpp：\n读取 otadata → 0x10000\n写入备份 → 0xB000\n写入 magic 0xAA55AA55 @ 0xB040"]
    B --> C["esp_ota_set_boot_partition('factory')\nesp_restart()"]
    C --> D["Factory app_main()：\nrestore_otadata_from_backup()"]
    D --> E{Magic @ 0xB040\n== 0xAA55AA55？}
    E -- 否 --> F["跳过恢复\n（无备份）"]
    E -- 是 --> G["从 0xB000 读取条目"]
    G --> H{两个条目\n全为 0xFF？}
    H -- 是 --> I["跳过写入\n（备份为空）"]
    H -- 否 --> J["擦除 0x10000（2 个扇区）\n写回条目"]
    J --> K["擦除备份扇区 0xB000\n（防止重复恢复）"]
    I --> K
    F --> L["继续初始化"]
    K --> L
```

> **Flash 地址约束（未经重新计算请勿更改）：**
>
> | 符号 | 值 | 作用 |
> |---|---|---|
> | `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份存储位置 |
> | `OTADATA_OFFSET` | `0x10000` | 真实 OTA 数据位置 |
> | `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数偏移 |
> | `BACKUP_MAGIC` | `0xAA55AA55` | 用于检测有效备份的哨兵值 |
>
> 备份扇区位于 bootloader 结束处与分区表（`0xC000`）之间。出厂 `sdkconfig` 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 ESP-IDF 通常会阻止擦除第一个分区以下的区域。这些值必须与主固件中的 `esp444.cpp` 完全一致。

---

## 菜单系统

### 结构

菜单是一个简单的 `menu_item_t` 条目索引列表，在启动时根据检测到的分区和 SD 卡内容动态构建。

```c
typedef struct {
    const char *label;     // display text
    menu_action_t action;  // enum: BOOT_APP0 | BOOT_APP1 | SD_UPDATE_APP0 | ...
    uint16_t color;        // RGB565 text color (when not selected)
} menu_item_t;
```

### 运行时构建的条目

| 条件 | 添加的条目 |
|---|---|
| 始终 | `Boot app0` |
| `app1` 分区存在 | `Boot app1` |
| 始终 | `SD -> app0` |
| `app1` 分区存在 | `SD -> app1` |
| 始终 | `SD -> resources` |

### 屏幕布局（320 × 480 像素）

```
┌──────────────────────────────┐  ← y=0
│  Recovery v1.x.x             │  y=13  (title, cyan)
│──────────────────────────────│  y=40  (separator)
│  Active: app0                │  y=53  (yellow)
│  SD: FW RES                  │  y=81  (SD indicators)
│──────────────────────────────│  y=104 (separator)
│ ▶ Boot app0                  │  y=111 (menu item 0, highlighted)
│   Boot app1                  │  y=151 (menu item 1)
│   SD -> app0                 │  y=191 (menu item 2)
│   SD -> app1                 │  y=231 (menu item 3)
│   SD -> resources            │  y=271 (menu item 4)
│                              │
│──────────────────────────────│  y=377 (separator before status)
│  Power off to cancel         │  y=384 (status / footer zone)
│──────────────────────────────│  y=417 (button bar separator)
│   [↑]      [↓]      [✓]    │  y=449 (circle icon centers)
└──────────────────────────────┘  ← y=480
```

### 触摸导航

由于该开发板没有物理按键，三个虚拟按钮区域横跨整个底部栏（`y ≥ 417`）。可点击的列比绘制的圆形宽得多，以确保触摸定位可靠。

```mermaid
flowchart LR
    subgraph "底栏（y ≥ 417）"
        Z1["列 0..106\nBTN_1 = 上 ↑"]
        Z2["列 107..213\nBTN_2 = 下 ↓"]
        Z3["列 214..320\nBTN_3 = 确定 ✓"]
    end

    touch_read --> touch_hint_hit_test
    touch_hint_hit_test --> Z1 & Z2 & Z3
    Z1 & Z2 & Z3 --> dispatch_button
    dispatch_button --> menu_move & execute_selected_action
```

**触摸按下反馈序列：**
1. 以 `BTN_PRESSED_COLOR`（紫色）重绘按下的圆形
2. 调用 `buzzer_beep_short()` — 在该开发板上无声（蜂鸣器为常闭 NC）
3. 延迟 80 ms 以获得感知确认
4. 将提示栏恢复为正常颜色
5. 调用 `dispatch_button(vbtn)`

---

## SD 卡刷写操作

两种操作遵循相同的模式：挂载 → 校验 → 以 1 KB 块刷写 → 重命名结果文件 → 重启。

```mermaid
flowchart TD
    subgraph "固件刷写 - action_sd_update(标签)"
        A1["sdcard_mount()"] --> B1{esp3dfw.bin\n存在？}
        B1 -- 否 --> ERR1["show_status：无 esp3dfw.bin"]
        B1 -- 是 --> C1["校验大小 ≤ 分区大小"]
        C1 --> D1["draw_flashing_screen()"]
        D1 --> E1["esp_ota_begin()"]
        E1 --> F1["循环：fread 1 KB\n→ esp_ota_write()\n→ draw_progress()"]
        F1 --> G1["esp_ota_end()"]
        G1 --> H1["esp_ota_set_boot_partition(label)"]
        H1 --> I1["rename → esp3dfw.ok\nesp_restart()"]
        G1 -- 失败 --> J1["esp_ota_abort()\nrename → esp3dfw.bad\ndraw_menu()"]
    end

    subgraph "资源刷写 - action_sd_update_res()"
        A2["sdcard_mount()"] --> B2{ui_resources.bin\n存在？}
        B2 -- 否 --> ERR2["show_status：无 ui_resources.bin"]
        B2 -- 是 --> B2H["读取并记录 16 字节\n构建头\n（'ESP3' + 变体字符串）"]
        B2H --> C2["校验大小 ≤ 分区大小"]
        C2 --> D2["draw_flashing_screen()"]
        D2 --> E2["esp_partition_erase_range()\n（整个 ui_resources 分区）"]
        E2 --> F2["循环：fread 1 KB\n→ esp_partition_write()\n→ draw_progress()"]
        F2 --> I2["重命名 → ui_resources.ok\nesp_restart()"]
        F2 -- 失败 --> J2["重命名 → ui_resources.bad\ndraw_menu()"]
    end
```

**SD 文件生命周期：**

| SD 文件 | 成功时 | 失败时 |
|---|---|---|
| `esp3dfw.bin` | 重命名为 → `esp3dfw.ok` | 重命名为 → `esp3dfw.bad` |
| `ui_resources.bin` | 重命名为 → `ui_resources.ok` | 重命名为 → `ui_resources.bad` |

这种按结果重命名的模式可以防止在下一次恢复会话中意外重新刷写，同时保留二进制文件以供事后检查。

**`ui_resources.bin` 构建头：** 资源刷写操作在刷写前会读取文件的前 16 个字节。如果文件以 `ESP3` 开头，则接下来的 12 个字节会作为变体字符串记录到日志中（`FACTORY_LOGD`）。这样就能在不中止刷写的情况下尽早发现变体错误的二进制文件（错误的 CNC 固件类型或传输方式）——目前它只是一条仅记录日志的警告。

---

## 图形子系统

### 渲染模型

所有绘图都通过单个静态 `line_buf[320]` 缓冲区完成——不做动态内存分配。每个绘图图元先填充该缓冲区，然后调用 `gfx_flush()`，由它通过 SPI 序列化传输到 ST7796，并可选择镜像到快照文件。

```mermaid
flowchart LR
    Primitive["gfx_hline / gfx_fill_rect\ngfx_draw_char / gfx_rect"] --> LineBuf["line_buf[320]\n大端序 RGB565"]
    LineBuf --> gfx_flush["gfx_flush(x0,y0,x1,y1,data,count)"]
    gfx_flush --> SPI["st7796_flush()\nSPI DMA 分块"]
    gfx_flush -.->|"s_snap_file != NULL"| snap_write["snap_write()\nfseek + fwrite\n逐像素字节序还原"]
```

**字节交换说明：** RGB565 像素在 SPI 线路上以大端序存储（`(color >> 8) | (color << 8)`）。`snap_write` 在写入文件之前会反转这一交换，因此原始捕获文件中保存的是原生小端序的 RGB565 像素。

### 快照系统（`ENABLE_SNAPSHOT`）

快照功能是一个仅用于调试的构建选项。启用后，按下 **GPIO0**（物理 BOOT 按钮，与屏幕上的虚拟按钮相互独立）会触发一次整屏捕获并保存到 SD 卡。

```mermaid
sequenceDiagram
    participant GPIO0 as GPIO0（BOOT 按键）
    participant snap as snapshot_check()
    participant gfx as gfx_snapshot_begin/end
    participant draw as 完全重绘
    participant SD as SD 卡文件

    GPIO0->>snap: 检测到低电平
    snap->>snap: 50ms 去抖
    snap->>SD: sdcard_mount()
    snap->>snap: snap_find_next_number()
    snap->>gfx: gfx_snapshot_begin("/sdcard/snap001.raw")
    gfx->>SD: 写入文件头：[width:u32][height:u32]
    gfx->>SD: 用 0x00 预填充 SCREEN_W×SCREEN_H×2 字节
    snap->>draw: draw_menu() 或 draw_flashing_screen()+draw_progress()
    draw-->>gfx: 所有 gfx_flush() 调用同时调用 snap_write()
    snap->>gfx: gfx_snapshot_end()
    gfx->>SD: fclose()
    snap->>GPIO0: 等待释放 + 50ms 去抖
```

**原始文件格式：**

```
Offset   Size      Content
0        4 bytes   width  (uint32_t, little-endian) = 320
4        4 bytes   height (uint32_t, little-endian) = 480
8        307200 B  Raw RGB565 pixels, native endian, row-major
                   Total: 8 + 320×480×2 = 307,208 bytes
```

> 文件可以使用 `boards/pibot_pendant_v1_0/Factory/tools/raw2png/snap2png.py` 工具（各开发板共用）转换为 PNG。

在刷写过程中，`s_snap_in_flash = true` 和 `s_flash_last_percent` 会记录当前状态，因此在刷写中途截取的快照能够呈现有意义的进度视图，而不是过时的菜单画面。

---

## ST7796 显示驱动

`st7796.c` 中的驱动是独立重新实现的——不依赖 `esp_lcd` 或 `esp3d_log`——以尽量减小 factory 应用的占用空间。其初始化序列与主固件使用的共享组件 `hardware/common/drivers/disp_st7796` 保持一致。主固件中的对应内容请参见 [display_spi_drivers](display_spi_drivers.md)。

```mermaid
sequenceDiagram
    participant APP as st7796_init()
    participant SPI as ESP-IDF SPI 主机
    participant LCD as ST7796 面板

    APP->>SPI: spi_bus_free() [清除主固件遗留状态]
    APP->>SPI: spi_bus_initialize(TFT_HOST)
    APP->>SPI: spi_bus_add_device(freq=TFT_SPI_FREQ_HZ)

    alt TFT_RST 是有效的 GPIO
        APP->>LCD: RST 低电平 10ms → 高电平 120ms
    else TFT_RST == GPIO_NUM_NC
        APP->>LCD: CMD 0x01（软件复位）+ 150ms
    end

    APP->>LCD: CMD 0x11（退出睡眠）+ 120ms
    APP->>LCD: CMD 0x36 MADCTL = 0x48（竖屏，BGR）
    APP->>LCD: CMD 0x3A 像素格式 = 0x55（RGB565）
    APP->>LCD: CMD 0xF0 / 0xE0 / 0xE1（伽马调节）
    APP->>LCD: CMD 0x29（开启显示）+ 50ms
```

**像素写入（st7796_flush）：**
- 设置列地址范围（0x2A）和行地址范围（0x2B）
- 发送存储器写入命令（0x2C）
- 以不超过 4096 字节的 SPI 轮询块传输像素数据

**复位处理：** 在该开发板变体上，`TFT_RST` 可能为 `GPIO_NUM_NC`。驱动会在运行时通过 `GPIO_IS_VALID_GPIO()` 检测到这一点，并回退到 ST7796 软件复位命令（0x01），与主固件的共享驱动行为保持一致。

---

## GT911 触摸驱动

`touch.c` 是对共享组件 `hardware/common/drivers/touch_gt911` 的一层轻量轮询封装。与需要运行时校准（通过 `calibrate()`）和原始 `read_reg12()` 读取的电阻式版本（`esp32_3248s035r`）不同，GT911 直接报告已校准、像素级精确的坐标。完整的驱动 API 请参见 [touch_drivers](touch_drivers.md)。

```mermaid
flowchart LR
    touch_init --> bus_i2c_init
    touch_init --> touch_gt911_configure
    touch_read --> touch_gt911_read
    touch_gt911_read --> pt["touch_point_t\n{pressed, x, y}"]
```

`touch_gt911_config_t` 将来自 `hw_config.h` 的 `TOUCH_SWAP_XY_FLAG`、`TOUCH_MIRROR_X_FLAG` 和 `TOUCH_MIRROR_Y_FLAG` 直接传递给共享驱动——无需在 factory-app 层进行坐标重映射。

---

## 外设桩实现

ESP32-3248S035C 出厂时不带物理按键、编码器或蜂鸣器。这三个驱动都采用整个代码库中一致的 `pin_bit()` 保护模式来防范 `GPIO_NUM_NC`：

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

当该值被用于 `1ULL << pin` 表达式时，这样可以避免针对 `GPIO_NUM_NC`（= -1）产生编译期负数移位警告。如果日后焊接了这些引脚，驱动仍可完全正常工作。

| 行为 | `buttons_init()` | `encoder_init()` | `buzzer_init()` |
|---|---|---|---|
| 引脚掩码 = 0 | 提前返回，不调用 `gpio_config` | 提前返回（`!GPIO_IS_VALID_GPIO`） | 提前返回 |
| 读取调用 | `button_wait_press()` → 超时后返回 `BTN_NONE` | `encoder_read()` → `0` | `buzzer_beep_short()` → 立即返回 |

---

## 工厂日志系统

`factory_log.h` 提供了一个独立于 `sdkconfig` 日志级别的编译期调试开关，由 `ENABLE_FACTORY_DEBUG_LOG` CMake 选项控制。

| 构建模式 | `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 行为 |
|---|---|---|
| 生产版（`OFF`） | `0` | 编译时被移除（零开销） |
| 调试版（`ON`） | `1` | 展开为 `ESP_LOGI` |

`factory_log_silence_sd_stack()` 是 `app_main` 中最先执行的调用。它在运行时屏蔽话多的 ESP-IDF SD 子系统标签，即使 `FACTORY_LOG_LEVEL=1` 把 sdkconfig 的日志上限全局提升到 INFO，也能防止它们污染 UART 输出。

| 被屏蔽的标签 | 子系统 |
|---|---|
| `sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common` | SD 主机驱动 |
| `sdspi`、`sd_diskio` | SPI SD 接口 |
| `vfs_fat_sdmmc`、`fatfs` | FAT VFS 层 |

---

## 主事件循环

```mermaid
flowchart TD
    START["进入主循环"]
    SNAP{"ENABLE_SNAPSHOT：\nGPIO0 被按下？"}
    ENC["encoder_read()\n返回 ±1 个脉冲"]
    BTN["button_wait_press(100ms)\n在此开发板上返回 BTN_NONE"]
    TCH["touch_read() - 非阻塞"]
    HIT["touch_hint_hit_test(x, y)"]
    FEEDBACK["绘制按下状态的圆圈\nbuzzer_beep_short()\n延时 80ms\n恢复提示"]
    DISPATCH["dispatch_button(btn)"]
    MENU_UP["menu_move(-1)"]
    MENU_DN["menu_move(+1)"]
    ACTION["execute_selected_action()"]

    START --> SNAP
    SNAP -- 是 --> snapshot_take --> ENC
    SNAP -- 否 --> ENC
    ENC -- enc 大于 0 --> MENU_UP --> BTN
    ENC -- enc 小于 0 --> MENU_DN --> BTN
    ENC -- enc 等于 0 --> BTN
    BTN -- BTN_NONE --> TCH
    BTN -- BTN_1 或 BTN_2 或 BTN_3 --> DISPATCH
    TCH -- 已按下且为新按下 --> HIT
    HIT -- BTN_NONE --> START
    HIT -- BTN_1 或 BTN_2 或 BTN_3 --> FEEDBACK --> DISPATCH
    TCH -- 未按下或持续按住 --> START
    DISPATCH -- BTN_1 --> MENU_UP --> START
    DISPATCH -- BTN_2 --> MENU_DN --> START
    DISPATCH -- BTN_3 --> ACTION --> START
```

在没有物理按键的开发板上，100 ms 的 `button_wait_press` 超时是有意设置的——它提供了一个非阻塞的轮询间隔，使编码器保持响应，同时按键驱动在每次调用时立即返回 `BTN_NONE`。

---

## 与同系列开发板的对比

| 特性 | `esp32_3248s035c`（本开发板） | `esp32_3248s035r` | `pibot_pendant_v1_0` |
|---|---|---|---|
| 显示屏 | ST7796 SPI 320×480 | ST7796 SPI 320×480 | ILI9341 SPI 240×320 |
| 触摸 | GT911 电容式（无需校准） | XPT2046 电阻式 + `calibrate()` | FT5x06 电容式 |
| 物理按键 | 无（NC） | 无（NC） | 物理 GPIO |
| 旋转编码器 | 无（NC） | 无（NC） | 物理 PCNT |
| 蜂鸣器 | 无（NC） | 无（NC） | 物理 GPIO |
| 自定义 bootloader | **否** | **否** | **是** |
| 恢复入口 | 仅 `[ESP444]` 软件方式 | 仅 `[ESP444]` 软件方式 | 开机时按住按键或 `[ESP444]` |
| 字体大小 | 11 × 21 px | 11 × 21 px | 8 × 16 px（参考比例） |
| 快照触发 | GPIO0（BOOT 按键） | GPIO0（BOOT 按键） | GPIO0（BOOT 按键） |

---

## 文件参考

| 文件 | 用途 |
|---|---|
| `Factory/main/main.c` | 入口、菜单系统、OTA 操作、全部 UI 绘制 |
| `Factory/main/gfx.c` | 图形基元、字体渲染、快照捕获 |
| `Factory/main/st7796.c` | 独立的 ST7796 SPI 驱动（初始化、刷新、背光） |
| `Factory/main/touch.c` | GT911 I2C 轮询封装 |
| `Factory/main/touch.h` | `touch_point_t` 类型定义 |
| `Factory/main/sdcard.c` | 通过 VFS FAT 以 SPI 方式挂载/卸载 SD 卡 |
| `Factory/main/buttons.c` | GPIO 按键驱动（在本开发板上为空操作桩） |
| `Factory/main/buzzer.c` | 位操作（bit-bang）蜂鸣器驱动（在本开发板上为空操作桩） |
| `Factory/main/encoder.c` | PCNT 正交解码器（在本开发板上为空操作桩） |
| `Factory/main/factory_log.h` | 编译期调试开关 + SD 栈信息抑制器 |
| `Factory/main/hw_config.h` | 开发板专用的 GPIO/SPI/I2C 引脚定义 |
| `Factory/main/version.h` | 固件版本字符串 |

---

## 相关文档

- [esp32_3248s035c_bsp](esp32_3248s035c_bsp.md) — 本开发板上主手持控制器固件的 BSP（LVGL、GT911 触摸、控制事件）
- [esp32_3248s035c_build_scripts](esp32_3248s035c_build_scripts.md) — 本开发板的构建变体脚本
- [esp32_3248s035r_factory](esp32_3248s035r_factory.md) — 采用 XPT2046 校准的电阻触摸同系列开发板
- [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) — 参考实现，包含自定义 bootloader、ILI9341 和物理按键
- [display_spi_drivers](display_spi_drivers.md) — 主固件共用的 ST7796 / ILI9341 驱动
- [touch_drivers](touch_drivers.md) — 共用的 GT911 / XPT2046 驱动组件
- `docs/Factory/` — Factory 应用与 bootloader 设计说明
- `docs/guides/board_build_guidelines.md` — 开发板构建与刷写流程
- `docs/guides/ui_resources_guide.md` — 如何构建并刷写 `ui_resources.bin`
