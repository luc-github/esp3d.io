---
title: "Factory App Core —— 入口点（`factory_app_core_factory_app_entry`）"
---

# Factory App Core —— 入口点（`factory_app_core_factory_app_entry`）

## 简介

本模块是工厂恢复固件的 **ESP-IDF 应用程序入口点**。它在 `factory_app_core` 分组中全部五种仍在积极支持的开发板变体里，实现了 ESP-IDF 所要求的唯一导出符号 —— `app_main`。其职责是：

1. 从闪存备份恢复 OTA 分区记录（在任何其他工作之前）。
2. 按各开发板特定的正确顺序启动显示与输入硬件。
3. 检测可用的闪存分区和 SD 卡负载文件。
4. 构建并渲染恢复菜单。
5. 运行无限事件循环，接受来自物理按键、旋转编码器和触摸屏的输入。

该模块以五个几乎相同的、按开发板划分的源文件形式存在，它们各自编译为独立的二进制文件。差异仅限于 LCD 驱动调用、屏幕几何常量，以及在两款开发板上因硬件共享限制而额外增加的总线/扩展器初始化步骤。

| 开发板源文件 | 显示驱动 | 工厂入口方式 |
|---|---|---|
| `boards/esp32s3_8048s070c/Factory/main/main.c` | EK9716（RGB 并口，800 × 480） | 软件 `[ESP444]FACTORY` 命令 |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | ST7796（SPI，320 × 480） | 软件 `[ESP444]FACTORY` 命令 |
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | RM68120（i80 并口） | 软件 `[ESP444]FACTORY` 命令 |
| `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/main.c` | ST7796（i80 并口） | 软件 `[ESP444]FACTORY` 命令 |
| `boards/pibot_pendant_v1_0/Factory/main/main.c` | ILI9341（SPI，240 × 320） | 自定义 bootloader 钩子（上电时按住按键）**或**软件命令 |

---

## 模块上下文

`factory_app_core_factory_app_entry` 是 `factory_core` 子树的一个叶子节点。所有更高层的上下文见 [factory_core.md](factory_core.md) 和 [factory_app.md](factory_app.md)。`app_main` 在运行时委托给的同级子模块为：

| 同级模块文档 | 职责 |
|---|---|
| [factory_menu_system.md](factory_menu_system.md) | 菜单数据模型、导航、渲染 |
| [factory_update_actions.md](factory_update_actions.md) | 固件/资源刷写、OTA 分区选择 |
| [factory_visual_feedback.md](factory_visual_feedback.md) | 进度条、刷写屏幕、结果显示 |
| [factory_snapshot.md](factory_snapshot.md) | 调试屏幕截图到 SD 卡 |
| [factory_input_dispatch.md](factory_input_dispatch.md) | 统一的按键/触摸/编码器分发 |
| [factory_hardware_drivers.md](factory_app.md) | 开发板 LCD、触摸、按键、编码器、蜂鸣器驱动 |
| [factory_graphics.md](factory_graphics.md) | 底层像素绘制（`gfx_*`） |
| [factory_sdcard.md](factory_sdcard.md) | SD 挂载/卸载/文件存在性探测 |
| [factory_logging.md](factory_logging.md) | 日志静默工具 |

---

## 架构概述

```mermaid
graph TD
    subgraph "factory_app_core_factory_app_entry - app_main"
        A[app_main] --> B[restore_otadata_from_backup]
        A --> C[硬件初始化]
        A --> D[分区检测]
        A --> E[菜单构建]
        A --> F[主事件循环]
    end

    subgraph "硬件初始化 - 按顺序"
        C --> C1[factory_log_silence_sd_stack]
        C --> C2["I2C 总线 + TCA9554 IO 扩展器\n仅 hmi43v3"]
        C --> C3[显示驱动初始化]
        C --> C4[背光使能]
        C --> C5[gfx_init]
        C --> C6[buttons_init]
        C --> C7[encoder_init]
        C --> C8[touch_init]
        C --> C9[buzzer_init]
    end

    subgraph "主事件循环"
        F --> F1["snapshot_check()\nif ENABLE_SNAPSHOT"]
        F --> F2[encoder_read]
        F --> F3["button_wait_press(100 ms)"]
        F --> F4[touch_read]
        F2 --> G[menu_move]
        F3 --> H[dispatch_button]
        F4 --> I[touch_hint_hit_test]
        I --> H
    end

    subgraph "同级模块"
        H --> J[factory_input_dispatch]
        J --> K[factory_menu_system]
        J --> L[factory_update_actions]
    end
```

---

## 工厂分区入口路径

设备进入工厂分区中 `app_main` 的方式，在 pibot 开发板与其他所有开发板之间并不相同：

```mermaid
flowchart LR
    subgraph "pibot_pendant_v1_0"
        PB1["上电时\n按住 + 按钮"] --> PB2["自定义引导程序钩子\nhooks.c 中的 bootloader_before_init"]
        PB2 --> PB3["backup_and_erase_otadata()\n在偏移 0xB000 处"]
        PB3 --> PB4["设置启动 → factory 分区"]
        PB4 --> PB5["esp_restart()"]
        PB5 --> PB6["app_main - factory 分区"]
    end

    subgraph "所有其他开发板"
        OB1["主固件正在运行"] --> OB2["用户发送\n[ESP444]FACTORY 命令"]
        OB2 --> OB3["esp444.cpp：\n1. 备份 otadata → 0xB000\n2. 擦除 otadata\n3. 设置启动 → factory\n4. esp_restart()"]
        OB3 --> OB4["app_main - factory 分区"]
    end
```

> **关键不变量：** 在两条路径中，调用方都会在把启动指针切换到工厂分区*之前*，先将当前的 `otadata` 备份到 flash 偏移 `0xB000`。`app_main` 内部的 `restore_otadata_from_backup()` 与这两条路径都是对称的。

---

## OTA 数据恢复

`app_main` 的第一个动作 —— 在显示之前、在任何用户交互之前 —— 就是 `restore_otadata_from_backup()`。它会恢复 ESP-IDF 的 OTA 槽位选择器，使得在恢复模式内重新上电时，会返回到此前正确的活动应用分区，而不是工厂分区。

### Flash 布局（备份区域）

```
0x00000  Bootloader
         ...
0x0B000  ◄── OTADATA_BACKUP_OFFSET (4 KB sector, below partition table)
         [0x00 – 0x1F]  OTA Entry 1     (32 bytes)
         [0x20 – 0x3F]  OTA Entry 2     (32 bytes)
         [0x40 – 0x43]  BACKUP_MAGIC    = 0xAA55AA55
         ...
0x0C000  Partition table
0x0D000  NVS
         ...
0x10000  ◄── OTADATA_OFFSET (active otadata — two 4 KB sectors)
0x11000
```

> **⚠ 需要 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。** 偏移量 `0xB000` 位于第一个正常分区之下。ESP-IDF 默认会中止对该区域的写入。出厂应用是一个特意设计的特权恢复工具。

### 恢复决策流程图

```mermaid
flowchart TD
    A[app_main 启动] --> B["esp_flash_read 读取 magic\n地址 0xB040"]
    B --> C{magic ==\n0xAA55AA55？}
    C -- 否 --> D[无有效备份 - 跳过恢复]
    C -- 是 --> E["从 0xB000 读取 32 字节 Entry1\n从 0xB020 读取 32 字节 Entry2"]
    E --> F{两个条目\n是否全为 0xFF？}
    F -- 是 --> G[跳过写入 - flash 已擦除]
    F -- 否 --> H["擦除 0x10000 扇区\n擦除 0x11000 扇区"]
    H --> I["Write Entry1 → 0x10000 if not empty\nWrite Entry2 → 0x11000 if not empty"]
    I --> J[OTA 数据已恢复]
    J --> K["Erase backup sector 0xB000\nprevent retrigger"]
    G --> K
    D --> L[继续硬件初始化]
    K --> L
```

### OTA 常量（五款开发板完全相同）

| 常量 | 值 | 用途 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 活动 otadata 的 flash 地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 4 KB 扇区大小 |
| `OTADATA_ENTRY_SIZE` | `32` | 每个 OTA 槽描述符的字节数 |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份扇区地址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数字的偏移量 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 用于确认存在有效备份的哨兵值 |

> 这些常量**必须完全匹配**主固件的 `esp444.cpp`（除 pibot 外的所有开发板）或 `hooks.c`（pibot）中使用的值。

---

## 硬件初始化顺序

`app_main` 按严格顺序初始化硬件。偏离此顺序会导致难以察觉的故障（屏幕空白、触摸无响应）。

### 共用顺序（所有开发板）

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant AM as app_main
    participant LOG as factory_log
    participant FL as esp_flash / OTA API
    participant DISP as 板级显示驱动
    participant GFX as gfx 层
    participant HW as 按键 / 编码器 / 触摸 / 蜂鸣器

    RTOS->>AM: 调用 app_main()
    AM->>LOG: factory_log_silence_sd_stack()
    AM->>FL: restore_otadata_from_backup()
    FL-->>AM: 完成（找到备份或没有备份——两者都安全）
    Note over AM,DISP: 板级特定的附加操作可能在此运行——见下一节
    AM->>DISP: <board>_init()
    DISP-->>AM: ESP_OK 或 abort()
    AM->>DISP: <board>_backlight(true)
    AM->>GFX: gfx_init()
    AM->>HW: buttons_init()
    AM->>HW: encoder_init()
    AM->>HW: touch_init()
    AM->>HW: buzzer_init()
    AM->>AM: 分区检测 + 菜单构建 + draw_menu()
    AM->>AM: 进入无限事件循环
```

### 特定开发板的顺序约束

由于硬件共享，有两个开发板会施加额外的顺序约束：

```mermaid
graph LR
    subgraph "esp32s3_hmi43v3"
        H1["bus_i2c_init()\n共享 I2C 总线"] --> H2["io_tca9554_configure()\nTCA9554 控制：\n• LCD 背光位\n• 触摸控制器复位位"]
        H2 --> H3["rm68120_init()\n显示屏初始化"]
        H3 --> H4["touch_init()\nI2C 总线已启动"]
    end

    subgraph "esp32s3_zx3d50ce02s_usrc_4832"
        Z1["st7796_i80_init()\n面板复位脉冲在此发出"] --> Z2["GPIO TFT_LED 置高\n纯 GPIO 背光"]
        Z2 --> Z3["touch_init()\n必须在显示屏之后：\n共用 TFT_RST_PIN"]
    end

    subgraph "其他所有开发板"
        O1["<board>_init()\n显示屏初始化"] --> O2["<board>_backlight(true)"]
        O2 --> O3["touch_init()"]
    end
```

**hmi43v3 的设计理由：** TCA9554 IO 扩展器同时控制 LCD 背光使能位和触摸控制器的硬件复位线。必须在显示初始化之前配置该扩展器（否则显示不可见），也必须在 `touch_init()` 之前配置（否则触摸 IC 会一直处于复位状态）。

**zx3d50ce02s_usrc_4832 的设计理由：** 显示面板与 FT6336U 触摸控制器共用同一个物理 `TFT_RST_PIN`。`st7796_i80_init()` 例程会发出一个复位脉冲，同时解除触摸 IC 的复位状态。如果在显示初始化之前调用 `touch_init()`，就会与该复位时序冲突。

---

## 启动流程

```mermaid
flowchart TD
    Start([ESP-IDF 调用 app_main]) --> SilenceLog[factory_log_silence_sd_stack]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> BoardInit["板级显示屏初始化\n板级背光开启"]
    BoardInit --> Abort{初始化返回\nESP_OK？}
    Abort -- 否 --> Die["esp3d_log_e 错误\nvTaskDelay 200 毫秒\nabort()"]
    Abort -- 是 --> GFX[gfx_init]
    GFX --> Input["buttons_init\nencoder_init\ntouch_init"]
    Input --> Buzzer[buzzer_init]
    Buzzer --> Parts["esp_partition_find_first app1\n→ has_app1 标志"]
    Parts --> BuildMenu[构建 menu_items 数组]
    BuildMenu --> ProbeSD["probe_sd_files()\n→ sd_has_fw / sd_has_res"]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config GPIO_NUM_0\nif ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([主事件循环])
```

---

## 分区检测与菜单构建

硬件初始化完成后，`app_main` 会检测闪存布局，并据此构建菜单：

```mermaid
flowchart TD
    A[开始菜单构建] --> B["添加：从 app0 启动 - 始终"]
    B --> C{app1 partition\nexists?}
    C -- 是 --> D["添加：从 app1 启动"]
    C -- 否 --> E
    D --> E["添加：将 SD 固件刷入 app0 - 始终"]
    E --> F{app1 是否存在？}
    F -- 是 --> G["添加：将 SD 固件刷入 app1"]
    F -- 否 --> H
    G --> H["添加：刷入 SD 中的 UI 资源 - 始终"]
    H --> I["probe_sd_files()\n挂载 SD 卡，检查 esp3dfw.bin\n和 ui_resources.bin，然后卸载"]
    I --> J[draw_menu\n在页眉中显示 FW / RES 指示]
```

`probe_sd_files()` 会挂载 SD 卡、检测文件是否存在，然后立即卸载。其结果（`sd_has_fw`、`sd_has_res`）用于驱动菜单标题行中的“FW”和“RES”视觉指示器。SD 文件命名约定在 [factory_sdcard.md](factory_sdcard.md) 中有说明。

---

## 主事件循环

初始化完成后，`app_main` 进入无限轮询循环。不会创建额外的 RTOS 任务；整个 factory 应用都在单个 `app_main` 任务中运行。

```mermaid
flowchart TD
    LOOP["while (1)"] --> SNAP{"ENABLE_SNAPSHOT\n已定义？"}
    SNAP -- 是 --> SC["snapshot_check()\nGPIO0 / BOOT 按键消抖\n+ 捕获到 SD"]
    SNAP -- 否 --> ENC
    SC --> ENC

    ENC["encoder_read()\n非阻塞"] --> ENC_UP{enc > 0?}
    ENC_UP -- 是 --> MU["menu_move(-1)  向上滚动"]
    ENC_UP -- 否 --> ENC_DN{enc < 0?}
    ENC_DN -- 是 --> MD["menu_move(+1)  向下滚动"]
    ENC_DN -- 否 --> BTN
    MU --> BTN
    MD --> BTN

    BTN["button_wait_press(100 ms)\n带超时的阻塞"] --> DB["dispatch_button(btn)"]
    DB --> TCH

    TCH["touch_read()\n非阻塞"] --> TP{"pressed &&\n!touch_was_pressed?"}
    TP -- 否 --> TWP
    TP -- 是 --> HT["touch_hint_hit_test(x, y)"]
    HT --> VB{vbtn != BTN_NONE?}
    VB -- 否 --> TWP
    VB -- 是 --> VFDB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay 80 ms\ndraw_button_hints()"]
    VFDB --> DB2["dispatch_button(vbtn)"]
    DB2 --> TWP
    TWP["touch_was_pressed = touch.pressed"] --> LOOP
```

### 由 `dispatch_button` 统一的输入源

所有三种输入源都归结为 `dispatch_button(button_id_t)`：

| 输入源 | 条件 | 映射到 |
|---|---|---|
| 物理 `BTN_1` | 按下 | `menu_move(-1)` — 向上滚动 |
| 物理 `BTN_2` | 按下 | `menu_move(+1)` — 向下滚动 |
| 物理 `BTN_3` | 按下 | `execute_selected_action()` — 确认 |
| 编码器 CW 步进 | `encoder_read() > 0` | `menu_move(-1)` |
| 编码器 CCW 步进 | `encoder_read() < 0` | `menu_move(+1)` |
| 触摸 BTN_1 区域 | 点击 | `menu_move(-1)` |
| 触摸 BTN_2 区域 | 点击 | `menu_move(+1)` |
| 触摸 BTN_3 区域 | 点击 | `execute_selected_action()` |

在没有物理硬件的 ESP32-S3 开发板上，`BUTTON_n_PIN` 和 `ENCODER_n_PIN` 为 `GPIO_NUM_NC`。相应的初始化与读取调用会静默地不执行任何操作；触摸是唯一可用的输入方式。

有关分发实现的细节，请参见 [factory_input_dispatch.md](factory_input_dispatch.md)。

### 触摸去抖

上升沿检测器可防止手指按住时重复触发：

```c
touch_point_t touch = touch_read();
if (touch.pressed && !touch_was_pressed) {
    /* rising edge only — handle once per press */
    button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
    if (vbtn != BTN_NONE) {
        draw_button_hint_pressed(vbtn);
        buzzer_beep_short();
        vTaskDelay(pdMS_TO_TICKS(80));
        draw_button_hints();
        dispatch_button(vbtn);
    }
}
touch_was_pressed = touch.pressed;
```

`draw_button_hint_pressed` 与 `dispatch_button` 之间的 80 毫秒停顿在执行动作之前提供可见的按下反馈。

### 触摸命中检测策略

三个虚拟按钮区域覆盖屏幕底部。命中检测根据画布宽度采用不同的列边界策略：

| 画布宽度 | 策略 |
|---|---|
| ≤ 320 px（竖屏） | 简单三等分：`x < W/3` → BTN_1，`x < 2W/3` → BTN_2，否则 BTN_3 |
| ≥ 480 px（横屏 / 大尺寸） | 以实际渲染出的圆心 X 坐标之间的中点作为边界——在宽屏上可避免区域映射错误，因为简单的三等分与渲染出的图标位置并不对齐 |

---

## 可选的快照子系统

当定义了 `ENABLE_SNAPSHOT` 时，`app_main` 会将 `GPIO_NUM_0`（BOOT 按钮）配置为一个额外的输入。在任意时刻按下它，都会把整屏内容捕获为 SD 卡上一个带编号的 `.raw` 文件。这是一个 QA/调试功能；生产构建中 `ENABLE_SNAPSHOT` 保持未定义。

```mermaid
flowchart LR
    GPIO0["已按下 GPIO_NUM_0"] --> SC["snapshot_check()"]
    SC --> ST["snapshot_take()"]
    ST --> MNT["sdcard_mount()"]
    MNT --> FN["snap_find_next_number()\nscan snap000.raw … snap999.raw"]
    FN --> GB["gfx_snapshot_begin(filepath)"]
    GB --> RD{"Currently\nflashing?"}
    RD -- 是 --> RF["draw_flashing_screen()\ndraw_progress(last %)"]
    RD -- 否 --> RM["draw_menu()"]
    RF --> GE["gfx_snapshot_end()\nclose file, unmount"]
    RM --> GE
```

完整细节请参见 [factory_snapshot.md](factory_snapshot.md)。

---

## SD 文件命名约定

| 路径 | 含义 |
|---|---|
| `/sdcard/esp3dfw.bin` | 待刷写的固件镜像 |
| `/sdcard/esp3dfw.ok` | 刷写成功后由 `.bin` 重命名而来 |
| `/sdcard/esp3dfw.bad` | 刷写失败后由 `.bin` 重命名而来 |
| `/sdcard/ui_resources.bin` | UI 资源分区镜像 |
| `/sdcard/ui_resources.ok` | 刷写成功后重命名 |
| `/sdcard/ui_resources.bad` | 刷写失败后重命名 |
| `/sdcard/snap000.raw` … | 调试屏幕快照（仅 `ENABLE_SNAPSHOT` 构建版本） |

---

## 移植到新的开发板

添加新开发板时：

1. **复制**最接近的现有 `main.c`（按显示总线类型匹配：SPI、i80 或 RGB）。
2. **替换**显示相关的头文件和初始化调用（`<board>_init()`、`<board>_backlight()`）。
3. **检查复位共享：** 如果显示屏和触摸共用一个复位引脚，`touch_init()` **必须**在显示初始化之后进行（参见 `zx3d50ce02s_usrc_4832`）。
4. **检查 IO 扩展器：** 如果任何扩展器控制背光或触摸复位，请在显示初始化之前添加总线 + 扩展器初始化（参见 `hmi43v3`）。
5. **保持 `OTADATA_BACKUP_OFFSET` 同步**，与主固件 `esp444.cpp` 中的值一致（对于基于 bootloader 的开发板则为 `hooks.c`）。如果新开发板的 bootloader 延伸到 `0xB000` 之后，请重新计算。
6. **确保**出厂 `sdkconfig` 设置了 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`。
7. **按目标分辨率缩放布局常量**（`MENU_START_Y`、`MENU_ITEM_H`、`FONT_WIDTH`、`BTN_CIRCLE_R`、触摸列边界）。现有文件中的源码注释记录了所使用的缩放比例。

---

## 组件依赖关系图

```mermaid
graph TD
    AM["factory_app_core_factory_app_entry\napp_main()"]

    AM --> ESPAPI["ESP-IDF\nesp_flash · esp_ota_ops\nesp_partition · esp_system"]
    AM --> FLOG["factory_logging\nfactory_log_silence_sd_stack"]
    AM --> DISP["Board display driver\nfactory_hardware_drivers"]
    AM --> GFX["factory_graphics\ngfx_init"]
    AM --> BTN["factory_buttons\nbuttons_init / button_wait_press"]
    AM --> ENC["factory_encoder\nencoder_init / encoder_read"]
    AM --> TCH["factory_touch\ntouch_init / touch_read"]
    AM --> BUZ["factory_buzzer\nbuzzer_init / buzzer_beep_short"]

    AM --> MENU["factory_menu_system\ndraw_menu / menu_move"]
    AM --> UPD["factory_update_actions\nexecute_selected_action"]
    AM --> VIS["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    AM --> SNAP["factory_snapshot\nsnapshot_check"]
    AM --> INP["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    MENU --> GFX
    UPD --> ESPAPI
    SNAP --> GFX
    INP --> MENU
    INP --> UPD

    subgraph "仅支持 hmi43v3"
        AM --> I2C["esp_lcd I2C bus\nbus_i2c_init"]
        AM --> EXPR["TCA9554 IO expander\nio_tca9554_configure"]
    end
```
