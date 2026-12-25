---
title: "ESP32S3-BZM-TFT35-GT911 Factory App"
---

# ESP32S3-BZM-TFT35-GT911 出厂应用

## 概述

`esp32s3_bzm_tft35_gt911_factory_app` 是 ESP32-S3 BZM TFT35 GT911 开发板的**恢复（工厂）分区应用程序**——该开发板配备一块 3.5 英寸、320×480 分辨率的 SPI 显示屏，以及 GT911 电容触摸控制器。

工厂应用占用一个专用的 `factory` 闪存分区，并作为**自包含的恢复环境**运行，独立于主手持控制器固件。它的职责是：

- **固件恢复**：从 SD 卡将新的主固件二进制文件（`esp3dfw.bin`）刷写到 `app0` 或 `app1`。
- **资源恢复**：从 SD 卡将新的 UI 资源二进制文件（`ui_resources.bin`）刷写到 `ui_resources` 分区。
- **分区启动切换**：手动将启动目标重定向到 `app0` 或 `app1`。
- **OTA 状态保留**：在切换到工厂模式之前，从主固件写入的备份中恢复 ESP32 的 OTA 启动指针（`otadata`），以便在恢复过程中断电后仍能回到正确的分区。

### 开发板特有特性

| 特性 | 详情 |
|---|---|
| 显示屏 | 3.5 英寸 320×480 SPI（ST7796 控制器），竖屏 |
| 触摸 | GT911 电容触摸，I2C —— **唯一的输入设备** |
| 物理按键 | 无 —— 全部为 `GPIO_NUM_NC` |
| 旋转编码器 | 未焊接 —— `GPIO_NUM_NC` |
| 蜂鸣器 | 未焊接 —— `GPIO_NUM_NC` |
| SD 卡 | SPI 接口（与显示屏使用独立总线） |
| 字体 | 11×21 位图（针对 320×480 缩放） |
| 自定义引导程序 | **未使用** —— 恢复由软件触发（`[ESP444]FACTORY`） |

由于没有焊接物理按键、编码器或蜂鸣器，用户交互**仅支持触摸**，通过绘制在屏幕底部的三个虚拟按钮完成。所有硬件抽象层的保护判断（`GPIO_IS_VALID_GPIO`）都确保即使这些可选 GPIO 不存在，代码也能正确编译并运行。

---

## 架构概述

```mermaid
graph TD
    subgraph Flash["闪存分区"]
        FACTORY["factory（此应用）"]
        APP0["app0（主固件）"]
        APP1["app1（主固件）"]
        UIRES["ui_resources"]
        OTADATA["otadata"]
        BACKUP["备份扇区 0xB000"]
    end

    subgraph FactoryApp["esp32s3_bzm_tft35_gt911_factory_app"]
        MAIN["app_main\n（main.c）"]
        RESTORE["restore_otadata_from_backup"]
        MENU["恢复菜单\n（draw_menu / menu_move / dispatch_button）"]
        FLASH_FW["action_sd_update\n（OTA 刷写固件）"]
        FLASH_RES["action_sd_update_res\n（原始写入资源）"]
        BOOT["action_boot_partition\n（esp_ota_set_boot_partition）"]

        subgraph Display["显示子系统"]
            GFX["gfx.c - GFX 层"]
            ST7796["st7796.c - SPI 驱动"]
            SNAP["快照引擎"]
        end

        subgraph InputSS["输入子系统"]
            TOUCH["touch.c（GT911 I2C）"]
            BTN["buttons.c（全部 NC）"]
            ENC["encoder.c（NC）"]
            BUZ["buzzer.c（NC）"]
        end

        SD["sdcard.c（SPI）"]
    end

    MAIN --> RESTORE
    RESTORE --> BACKUP
    RESTORE --> OTADATA
    MAIN --> Display
    MAIN --> InputSS
    MAIN --> SD
    MAIN --> MENU
    MENU --> FLASH_FW
    MENU --> FLASH_RES
    MENU --> BOOT
    FLASH_FW --> SD
    FLASH_FW --> APP0
    FLASH_RES --> SD
    FLASH_RES --> UIRES
    BOOT --> APP0
    BOOT --> APP1
    GFX --> ST7796
    GFX --> SNAP
```

### 启动顺序

```mermaid
sequenceDiagram
    participant BL as Bootloader
    participant FA as factory 分区 app_main
    participant OTAB as otadata 备份扇区
    participant DISP as ST7796 显示屏
    participant IN as 触摸（GT911）
    participant SD as SD 卡

    BL->>FA: 启动 factory 分区
    FA->>OTAB: restore_otadata_from_backup()
    Note over FA,OTAB: 恢复主固件 OTA 指针，<br/>因此断电后会回到正确的分区

    FA->>DISP: st7796_init() + 背光开启
    FA->>FA: gfx_init() / buttons_init() / encoder_init()
    FA->>IN: touch_init() - 通过 I2C 的 GT911
    FA->>SD: probe_sd_files() - 检测 esp3dfw.bin / ui_resources.bin
    FA->>FA: 构建菜单项（app0 / app1 / SD→app0 / SD→res）
    FA->>DISP: draw_menu()

    loop 主事件循环
        FA->>IN: touch_read()
        FA->>FA: touch_hint_hit_test() → BTN_1/2/3
        FA->>FA: encoder_read() - 在此板上为空操作
        FA->>FA: button_wait_press() - 在此板上为空操作
        FA->>FA: dispatch_button() → execute_selected_action()
    end
```

---

## 文件结构

```
boards/esp32s3_bzm_tft35_gt911/Factory/
├── main/
│   ├── main.c            ← Recovery menu, OTA flash, boot switching, snapshot
│   ├── factory_log.h     ← Compile-time log gate (FACTORY_LOGD macro)
│   ├── gfx.c / gfx.h     ← Software graphics layer + snapshot capture
│   ├── st7796.c / st7796.h ← Standalone SPI ST7796 display driver
│   ├── buttons.c / .h    ← GPIO button driver (all NC on this board)
│   ├── encoder.c / .h    ← PCNT rotary encoder driver (NC on this board)
│   ├── touch.c / touch.h ← GT911 capacitive touch — primary input
│   ├── buzzer.c / .h     ← Bit-bang buzzer (NC on this board)
│   └── sdcard.c / .h     ← SPI SD card mount / unmount
└── tools/
    ├── flash_all.py           ← Full-board flash helper (esptool wrapper)
    ├── flash_factory.py       ← Factory-partition-only flash helper
    ├── generate_font/
    │   └── generate_font.py   ← Bitmap font C-source generator (Pillow)
    └── raw2png/
        └── snap2png.py        ← Raw RGB565 snapshot → PNG converter
```

---

## 子模块说明

### 主应用逻辑
*→ [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md)*

工厂应用的核心。包含：

- **`app_main`** — 入口点：恢复 OTA 状态、初始化所有外设、构建菜单并运行主事件循环。
- **OTA 状态管理** — `restore_otadata_from_backup()` 从保留的 flash 扇区读取 otadata 备份（由主固件的 `esp444.cpp` 在切换到工厂应用之前写入）并将其写回。这确保了即使用户在恢复过程中断电，也能恢复正确的 app 分区。
- **恢复菜单** — 带高亮框选择的 `menu_item_t` 列表，`menu_move()`、`menu_select()`，由 `draw_menu()` 及其一系列 `draw_*` 辅助函数渲染（页眉、页脚、SD 指示器、按键提示、进度条、结果）。
- **虚拟按键栏** — 由于不存在物理按键，屏幕底部绘制了三个触摸目标（▲ ▼ ✓）。`touch_hint_hit_test()` 将点击坐标映射为 `BTN_1`/`BTN_2`/`BTN_3`。`dispatch_button()` 将其转换为菜单导航或动作执行。
- **SD 固件刷写**（`action_sd_update`）— 基于 OTA API 的分块写入，带进度条，完成后自动重命名为 `.ok` / `.bad`。
- **SD 资源刷写**（`action_sd_update_res`）— 直接调用 `esp_partition_write` 写入 `ui_resources` 分区，带进度跟踪和构建头变体日志记录。
- **快照子系统**（取决于 `ENABLE_SNAPSHOT`）— GPIO0 / BOOT 按键触发全屏捕获并保存为 SD 上的 `.raw` 文件；`snapshot_check()` 在整个事件循环中以及刷写操作期间都会被调用。
- **`factory_log.h`** — 提供 `FACTORY_LOGD`（当 `ENABLE_FACTORY_DEBUG_LOG` 关闭时在编译期静默）和 `factory_log_silence_sd_stack()`（在运行时静音 SD/FAT 驱动标签，以避免调试构建中的日志噪音）。

---

### 显示子系统
*→ [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md)*

位于工厂应用图形调用之下的两层显示栈，不依赖 LVGL 或 BSP：

**`st7796.c`** — 面向 ST7796 控制器的独立 SPI 显示驱动，直接基于 ESP-IDF 的 `spi_master` 驱动重新实现（与 `pibot_pendant_v1_0` 中的 `ili9341.c` 采用相同方式）。负责硬件复位、初始化命令序列（sleep-out、MADCTL 旋转、像素格式、gamma 表）以及分块像素传输。

**`gfx.c`** — 基于 `st7796_flush` 的轻量级无帧缓冲 2D 图形库：

| 函数 | 用途 |
|---|---|
| `gfx_init()` | 占位初始化函数 |
| `gfx_clear(color)` | 使用静态行缓冲区逐行填充整个屏幕 |
| `gfx_draw_char(x,y,c,fg,bg)` | 从内嵌的 `font11x21` 位图渲染一个字符 |
| `gfx_draw_string(x,y,str,fg,bg)` | 通过 `gfx_draw_char` 渲染以 null 结尾的字符串 |
| `gfx_hline / gfx_vline` | 水平线 / 垂直线 |
| `gfx_rect / gfx_fill_rect` | 轮廓矩形 / 填充矩形 |
| `gfx_flush(x0,y0,x1,y1,data,n)` | 内部函数 — 将像素发送到 `st7796_flush`，并可选地写入快照文件 |

**快照引擎**（取决于 `ENABLE_SNAPSHOT`）：调用 `gfx_snapshot_begin(filepath)` 后，后续每次 `gfx_flush` 都会同时按正确的字节偏移把像素写入已打开的 `.raw` 文件。一次全屏重绘即可完整填充该文件；`gfx_snapshot_end()` 将其关闭。格式：8 字节头（宽度 + 高度，`uint32_t LE`），后接原始 RGB565 像素，本机字节序（已从 SPI 大端字节序做字节交换还原）。

---

### 输入子系统
*→ [esp32s3_bzm_tft35_gt911_factory_app_input.md](esp32s3_bzm_tft35_gt911_factory_app_input.md)*

四个硬件输入驱动，均带有 `GPIO_IS_VALID_GPIO` 保护，因此当引脚为 `GPIO_NUM_NC` 时它们不执行任何操作：

| 驱动 | 芯片 / 方式 | 在此开发板上的状态 |
|---|---|---|
| `buttons.c` | GPIO 低电平有效，50 ms 消抖 | 全部 NC — 无操作 |
| `encoder.c` | ESP-IDF PCNT，正交编码，每档位 4 个脉冲 | NC — 无操作 |
| `touch.c` | 通过共享的 `touch_gt911` 组件使用 GT911 I2C | **启用 — 主要输入** |
| `buzzer.c` | 位操作方波，2700 Hz，40 ms | NC — 无操作 |

与 8048s070c 开发板的触摸驱动不同，本开发板的 `touch_read()` **不会**对坐标重新缩放 — GT911 会自动检测其原生面板分辨率并直接报告已校准的像素坐标（通过在 `touch_gt911_config_t` 中设置 `x_max = 0` / `y_max = 0` 实现）。方向变换（swap_xy、invert_x/y）通过传入驱动的 `hw_config.h` 标志进行配置。

---

### 存储子系统
*→ [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md)*

一个极简的 SPI SD 卡驱动，使用 `esp_vfs_fat_sdspi_mount` 访问 FAT 文件系统。对外提供 `sdcard_mount()` 和 `sdcard_unmount()`。SPI 总线在首次挂载时初始化一次，并在后续的挂载/卸载周期中复用，从而避免与 TFT 显示屏（使用独立的 SPI host）产生干扰。挂载点：`/sdcard`。

---

### 开发者工具
*→ [esp32s3_bzm_tft35_gt911_factory_app_tools.md](esp32s3_bzm_tft35_gt911_factory_app_tools.md)*

四个用于部署和开发的 Python 工具脚本：

| 脚本 | 用途 |
|---|---|
| `flash_all.py` | `esptool` 封装 — 刷写 bootloader + 分区 + factory ± 固件；模式：`--recovery`、`--full`、`--fw` |
| `flash_factory.py` | 仅刷写 factory 分区；从分区表 CSV 自动检测偏移 |
| `generate_font/generate_font.py` | 将 TTF 字体渲染为位图 `font_WxH.c/.h` 文件对，供工厂应用内嵌使用（使用 Pillow） |
| `raw2png/snap2png.py` | 将 `.raw` RGB565 快照文件转换为 PNG 图片（使用 Pillow） |

---

## 关键数据流

### SD 固件刷写

```mermaid
flowchart TD
    A([用户在 SD 上点击对勾选择 app0]) --> B[sdcard_mount]
    B --> C{esp3dfw.bin 是否存在？}
    C -- 否 --> D[show_status：SD 上没有 esp3dfw.bin]
    C -- 是 --> E[在目标分区上执行 esp_ota_begin]
    E --> F[draw_flashing_screen]
    F --> G[分块 fread 进入 esp_ota_write 循环\n并更新 draw_progress]
    G --> H{写入是否成功？}
    H -- 否 --> I[esp_ota_abort\n将 .bin 重命名为 .bad\ndraw_result FAILED\nvTaskDelay 3 秒后进入 draw_menu]
    H -- 是 --> J[esp_ota_end\nesp_ota_set_boot_partition]
    J --> K[将 .bin 重命名为 .ok\nsdcard_unmount]
    K --> L[draw_result 成功\nvTaskDelay 2s\nesp_restart]
```

### OTA 备份恢复

```mermaid
flowchart TD
    A([app_main 启动]) --> B[在 OTADATA_BACKUP_OFFSET + 0x40 处执行 esp_flash_read]
    B --> C{magic == 0xAA55AA55？}
    C -- 否 --> D[跳过恢复 - 不存在备份]
    C -- 是 --> E[从备份扇区读取两个 32 字节的 OTA 条目]
    E --> F{两个条目是否全为 0xFF？}
    F -- 是 --> G[跳过写入 - 转到清除备份]
    F -- 否 --> H[esp_flash_erase_region：两个 otadata 扇区]
    H --> I[使用 esp_flash_write 将有效条目写回 otadata]
    I --> G
    G --> J[esp_flash_erase_region 备份扇区\n防止下次启动时重复恢复]
```

## 关键常量与地址

| 常量 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | ESP32 OTA 数据分区起始地址 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 预留备份扇区（位于分区表之下） |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于检测有效备份的哨兵值 |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | SD 卡上的固件二进制源文件 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | SD 卡上的资源二进制源文件 |
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` | 选中框背景色 |
| `BTN_HINT_CX1/2/3` | `W/2−100`, `W/2`, `W/2+100` | 虚拟按钮 X 轴中心 |
| `BTN_CIRCLE_R` | `27` | 虚拟按钮圆形半径（px） |
| `FONT_WIDTH / FONT_HEIGHT` | `11 / 21` | 内嵌点阵字体单元格尺寸 |
| `PULSES_PER_DETENT` | `4` | 每个档位咔哒对应的编码器正交边沿数 |
| `BEEP_FREQ_HZ` | `2700` | 蜂鸣器方波频率 |
| `BEEP_DURATION_MS` | `40` | 蜂鸣器鸣叫时长 |

> **⚠ 配置要求**：出厂 `sdkconfig` 必须设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为 `esp_flash_erase_region` 操作的地址低于第一个已声明的分区（`0xB000` 处的 otadata 备份扇区）。这是有意为之——出厂应用是一个具有特权的恢复工具。

> **⚠ 移植说明**：`OTADATA_BACKUP_OFFSET`（0xB000）以及确切的 OTA 条目偏移必须与主固件中的 `esp444.cpp` **完全一致**。当移植到 bootloader 大小或分区表偏移不同的开发板时，必须重新计算并同时更新这两个文件。

---

## 与其他模块的关系

- **[esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md)** —— 该 BSP 仅由**主固件**使用。出厂应用通过自带的独立 `st7796.c` 驱动直接驱动显示屏，不使用 LVGL，也不使用 BSP 抽象层，但复用了共享的 `touch_gt911` 和 `bus_i2c` 硬件驱动组件。
- **[Hardware_Peripheral_Drivers / touch_drivers](touch_drivers.md)** —— 出厂应用复用了硬件驱动库中共享的 `touch_gt911` 和 `bus_i2c` 驱动，避免重新实现 GT911 的 I2C 协议。这与显示屏不同，显示屏是被独立重新实现的。
- **[esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)** —— 开发板级的 `build_scripts/`（`build_one.py`、`common.py`、`variants.py`）负责编排各固件变体的出厂二进制编译过程。
- **同类的出厂应用** —— 在架构上与 [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) 和 [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md) 完全相同。与 pibot_pendant_v1_0 的主要差异：ST7796 SPI 显示屏（而非 ILI9341 SPI）、GT911 I2C 电容触摸（而非 XPT2046 SPI 电阻触摸）、无物理按键、无自定义 bootloader、更大的 320×480 屏幕配 11×21 字体。与 8048s070c 的主要差异：SPI 显示屏（而非 RGB 并口 EK9716）、320×480 竖屏（而非 800×480）、GT911 无需坐标缩放。


## 相关文档（深入解析）

- [esp32s3_bzm_tft35_gt911_factory_app_flash_tools](esp32s3_bzm_tft35_gt911_factory_app_flash_tools.md)
- [esp32s3_bzm_tft35_gt911_factory_app_recovery](esp32s3_bzm_tft35_gt911_factory_app_recovery.md)


## 设计文档（代码仓库）

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
