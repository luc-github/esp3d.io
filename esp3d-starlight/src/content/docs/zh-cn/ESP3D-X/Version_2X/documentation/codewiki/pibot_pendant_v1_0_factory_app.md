---
title: "pibot_pendant_v1_0_factory_app"
---

# pibot_pendant_v1_0_factory_app

## 概述

**PiBot Pendant v1.0 Factory App** 是一个独立的恢复固件，运行在专用的 `factory` 闪存分区上，与主应用程序的 OTA 分区完全独立。它提供了一个可通过触摸和按键导航的恢复菜单，允许用户：

- **启动**到 `app0` 或 `app1` OTA 分区
- 通过 ESP-IDF OTA API，从 SD 卡（`esp3dfw.bin`）**刷写固件**到 OTA 分区
- 从 SD 卡（`ui_resources.bin`）**刷写 UI 资源**到 `ui_resources` 分区
- 从引导程序写入的备份**恢复 otadata**，以便在恢复过程中断电时始终返回到之前处于活动状态的 OTA 分区

本模块刻意保持极简——它使用轻量、自包含的 C 驱动（不使用 LVGL，也不使用 esp3d 框架），并直接与硬件通信，以使恢复分区保持小巧可靠。

> **相关模块：**
> - [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) —— 自定义引导程序，检测进入恢复模式的按键长按，备份并擦除 `otadata`，然后跳转到本工厂应用
> - [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) —— 主固件的 BSP（基于 LVGL）；使用相同的硬件，但是一个独立的、功能完整的固件

---

## 架构概述

```mermaid
flowchart TD
    BL["自定义引导程序\n(pibot_pendant_v1_0_bootloader)"]
    FA["出厂应用 - app_main\npibot_pendant_v1_0_factory_app_main"]
    DISP["显示层\npibot_pendant_v1_0_factory_app_display"]
    INPUT["输入层\npibot_pendant_v1_0_factory_app_input"]
    STOR["存储层\npibot_pendant_v1_0_factory_app_storage"]
    TOOLS["Python 工具\npibot_pendant_v1_0_factory_app_tools"]

    BL -->|"启动时按住 BTN3：\n备份 otadata → 跳转"| FA
    FA --> DISP
    FA --> INPUT
    FA --> STOR
    TOOLS -.->|"通过 esptool 部署\n(开发 / 生产)"| FA
```

### 分区布局背景

```mermaid
block-beta
    columns 1
    block:FLASH["ESP32 SPI 闪存（8 MB）"]:1
        BL2["Bootloader  0x0001000"]
        BK["otadata 备份（原始）  0x000B000"]
        PT["分区表  0x000C000"]
        OD["otadata  0x0010000"]
        NVS["nvs"]
        APP0["app0（ota_0）  0x0020000"]
        APP1["app1（ota_1）"]
        RES["ui_resources"]
        FS["flashfs"]
        FAC["factory  0x07A0000"]
    end
```

`factory` 分区位于 8 MB 布局中的 `0x7A0000`。每次进入恢复模式时，自定义 bootloader 会：
1. 读取两个 `otadata` 条目，并将它们原样备份到 `0xB000`（所有分区之外的一个原始扇区），同时写入魔数 `0xAA55AA55`
2. 擦除 `otadata`，以防 ROM 在 factory 应用完成恢复之前加载 OTA 应用
3. 跳转到 `factory` 分区

启动时，`app_main` **会立即恢复** `otadata`，且这一操作在任何硬件初始化之前完成，因此从恢复菜单重新上电总会回到上一个已知可用的 OTA 分区。

---

## 子模块结构

```mermaid
graph LR
    subgraph pibot_pendant_v1_0_factory_app["工厂应用模块"]
        MAIN["主应用\nmain.c\n─────────────────\n菜单系统\nOTA 刷写操作\nOtadata 恢复\n快照捕获"]
        DISP["显示\ngfx.c · ili9341.c\n─────────────────\nILI9341 SPI 驱动\n软件 GFX 层\n快照管道"]
        INPUT["输入驱动\nbuttons.c · encoder.c\ntouch.c\n─────────────────\n按键消抖\nPCNT 编码器\nFT6336U I²C 触摸"]
        STOR["存储\nsdcard.c\n─────────────────\nSPI SD 挂载/卸载\nOTA 分区写入"]
        TOOLS["Python 工具\nflash_all.py · flash_factory.py\ngenerate_font.py · snap2png.py\n─────────────────\n刷写 · 字体生成\n快照转换"]
    end

    MAIN --> DISP
    MAIN --> INPUT
    MAIN --> STOR
```

| 子模块 | 源文件 | 文档 |
|---|---|---|
| **主应用程序** | `main.c`, `factory_log.h` | [pibot_pendant_v1_0_factory_app_main.md](pibot_pendant_v1_0_factory_app_main.md) |
| **显示** | `gfx.c`, `ili9341.c` | [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md) |
| **输入驱动** | `buttons.c`, `encoder.c`, `touch.c/h` | [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) |
| **存储** | `sdcard.c` | [pibot_pendant_v1_0_factory_app_storage.md](pibot_pendant_v1_0_factory_app_storage.md) |
| **Python 工具** | `flash_all.py`, `flash_factory.py`, `generate_font.py`, `snap2png.py` | [pibot_pendant_v1_0_factory_app_tools.md](pibot_pendant_v1_0_factory_app_tools.md) |

---

## 应用程序启动流程

```mermaid
sequenceDiagram
    participant BL as 自定义 Bootloader
    participant APP as app_main
    participant FLASH as ESP Flash
    participant DISP as ILI9341 显示屏
    participant SD as SD 卡

    BL->>FLASH: 读取 otadata，将备份写入 0xB000 + 魔数 0xAA55AA55
    BL->>FLASH: 擦除 otadata（两个扇区）
    BL->>APP: 跳转到 factory 分区

    APP->>APP: factory_log_silence_sd_stack()
    APP->>FLASH: restore_otadata_from_backup()
    note right of FLASH: 读取 0xB000，检查魔数，<br/>恢复条目，擦除备份
    APP->>DISP: ili9341_init() → 背光开启
    APP->>APP: gfx_init()
    APP->>APP: buttons_init()
    APP->>APP: encoder_init() [PCNT]
    APP->>APP: touch_init() [FT6336U I²C]
    APP->>APP: buzzer_init()
    APP->>SD: sdcard_mount() → 探测 FW + RES 文件
    APP->>DISP: draw_menu()

    loop 主事件循环
        APP->>APP: encoder_read() → menu_move()
        APP->>APP: button_wait_press(100ms) → dispatch_button()
        APP->>APP: touch_read() → touch_hint_hit_test() → dispatch_button()
    end
```

---

## 恢复菜单

该菜单在启动时根据检测到的 flash 分区和 SD 卡内容动态构建：

| 菜单项 | 显示条件 | 动作 |
|---|---|---|
| **Boot app0** | 始终 | `esp_ota_set_boot_partition("app0")` → `esp_restart()` |
| **Boot app1** | `app1` 分区存在 | `esp_ota_set_boot_partition("app1")` → `esp_restart()` |
| **SD → app0** | 始终 | 通过 OTA API 将 SD 卡中的 `esp3dfw.bin` 刷写到 `app0` |
| **SD → app1** | `app1` 分区存在 | 通过 OTA API 将 SD 卡中的 `esp3dfw.bin` 刷写到 `app1` |
| **SD → resources** | 始终 | 将 SD 卡中的 `ui_resources.bin` 刷写到 `ui_resources` 分区 |

### 导航模型

```mermaid
flowchart LR
    BTN1["BTN1 ▲ 上"] --> MoveUp["menu_move(-1)"]
    BTN2["BTN2 ▼ 下"] --> MoveDown["menu_move(+1)"]
    BTN3["BTN3 ✓ 选择"] --> Execute["execute_selected_action()"]
    ENC_CW["编码器 顺时针"] --> MoveUp
    ENC_CCW["编码器 逆时针"] --> MoveDown
    TOUCH["在虚拟按键栏上触摸点击"] --> HitTest["touch_hint_hit_test(x,y)"] --> Dispatch["dispatch_button(vbtn)"]
```

### SD 文件生命周期

| SD 文件 | 用途 | 成功时 | 失败时 |
|---|---|---|---|
| `esp3dfw.bin` | 固件二进制文件 | 重命名为 `esp3dfw.ok` | 重命名为 `esp3dfw.bad` |
| `ui_resources.bin` | UI 资源包 | 重命名为 `ui_resources.ok` | 重命名为 `ui_resources.bad` |

重命名方式提供了清晰的审计追踪：成功刷写后，原始文件会以 `.ok` 扩展名保留，因此重新插入同一张 SD 卡不会意外触发另一次刷写。

---

## 关键设计决策

### 不使用 LVGL / 不使用 esp3d 框架
出厂应用使用自包含的软件 GFX 层（`gfx.c`），通过 SPI 轮询将像素行直接写入 ILI9341。这使出厂分区保持小巧，并避免依赖占用大量堆内存的 LVGL 任务基础设施。

### Otadata 备份/恢复协议
bootloader 将 `otadata` 备份到位于 `0xB000` 的原始 flash 扇区（在 bootloader 结束位置与分区表之间，处于所有分区条目之外），并用魔数 `0xAA55AA55` 加以标记。出厂应用在启动时读取该备份，并在执行任何其他操作之前恢复 `otadata`。此处维护两项不变量：
- **断电安全性：** 恢复过程中的断电重启仍会回到正确的 OTA 分区，因为 `otadata` 在 `app_main` 的最前面几行就被恢复
- **单次恢复：** 恢复完成后，备份扇区会立即被擦除，因此随后冷启动进入出厂应用时不会重复恢复

> ⚠️ `OTADATA_BACKUP_OFFSET`（`0xB000`）在 `main.c` 和 `hooks.c` 中必须**完全一致**。移植到新开发板时，请针对新的 bootloader 大小重新计算该值，并同时更新这两个文件。

### Flash 安全标志
必须在出厂 `sdkconfig` 中设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。出厂应用会擦除 `0xB000` 备份扇区——一个低于第一个分区条目的地址——而 ESP-IDF 默认会拒绝此类操作。这是有意为之：出厂应用是一个直接管理 flash 的特权恢复工具。

### 快照捕获（`ENABLE_SNAPSHOT`）
使用 `ENABLE_SNAPSHOT` 编译时，按下 GPIO0（物理 BOOT 按键）会将当前屏幕状态捕获为 SD 卡上的 `.raw` 文件。`gfx.c` 层将所有绘制调用同时写入显示屏和已打开的捕获文件（随绘制过程逐行写入），因此可以在刷写操作进行过程中捕获屏幕。配套的 Python 工具 `snap2png.py` 可将 `.raw` 转换为 `.png` 以便查看。文件格式详情请参见 [pibot_pendant_v1_0_factory_app_display.md](pibot_pendant_v1_0_factory_app_display.md)。

### 以 1 KB 分块刷写固件
flash 的读写以 1024 字节的静态块进行（`uint8_t buf[1024]`）。这限制了栈占用，避免触及 SPI DMA 单次传输上限，并支持增量式进度显示。

---

## 硬件引脚映射参考

所有引脚分配都定义在 `hw_config.h` 中（与具体开发板相关，被每个驱动引用）。PiBot Pendant v1.0 的关键分配如下：

| 信号组 | 引脚 | 驱动 |
|---|---|---|
| TFT SPI（ILI9341） | `TFT_MOSI`、`TFT_CLK`、`TFT_CS`、`TFT_DC`、`TFT_LED` | `ili9341.c` |
| SD 卡 SPI | `SD_MOSI`、`SD_MISO`、`SD_CLK`、`SD_CS` | `sdcard.c` |
| 旋转编码器 | `ENCODER_A_PIN`、`ENCODER_B_PIN` | `encoder.c`（PCNT） |
| 按键 | `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` | `buttons.c`（低电平有效，上拉） |
| 触摸 I²C | `TOUCH_SDA_PIN`、`TOUCH_SCL_PIN` | `touch.c`（FT6336U，轮询） |
| 蜂鸣器 | `BUZZER_PIN` | `buzzer.c`（位控方波） |
| 快照触发 | `GPIO_NUM_0`（BOOT 按键） | `main.c`（仅 `ENABLE_SNAPSHOT`） |

---

## 组件依赖关系图

```mermaid
graph TD
    MAIN["main.c - app_main"]
    ILI["ili9341.c\nSPI 显示驱动"]
    GFX["gfx.c\n软件 GFX + 快照"]
    BTN["buttons.c\n消抖 GPIO"]
    ENC["encoder.c\nPCNT 正交编码"]
    TCH["touch.c\nFT6336U I²C 轮询"]
    BUZ["buzzer.c\n位操作方波"]
    SDC["sdcard.c\nSPI VFS FAT 挂载"]
    LOG["factory_log.h\n编译期日志开关"]
    HW["hw_config.h\n引脚定义"]

    MAIN --> GFX
    MAIN --> BTN
    MAIN --> ENC
    MAIN --> TCH
    MAIN --> BUZ
    MAIN --> SDC
    MAIN --> LOG
    GFX --> ILI
    ILI --> HW
    BTN --> HW
    ENC --> HW
    TCH --> HW
    BUZ --> HW
    SDC --> HW
```

---

## 相关文档

- [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) — 自定义 bootloader 钩子：`is_button_pressed`、`backup_and_erase_otadata`、`beep_confirm`
- [pibot_pendant_v1_0_bsp.md](pibot_pendant_v1_0_bsp.md) — 主固件 BSP：LVGL、完整的控制事件系统、生产级驱动栈
- [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) — 出厂设计说明与分区布局细节
