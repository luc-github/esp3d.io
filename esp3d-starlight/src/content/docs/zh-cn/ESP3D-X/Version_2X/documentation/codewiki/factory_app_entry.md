---
title: "工厂应用入口（`factory_app_entry`）"
---

# 工厂应用入口（`factory_app_entry`）

`factory_app_entry` 模块是工厂恢复固件的**应用入口点**。它为每一个受支持的开发板变体实现了 `app_main()`——即 ESP-IDF 在 RTOS 调度器启动后立即调用的函数——其唯一职责就是把所有工厂子系统连接起来，并运行交互式恢复菜单循环。

本模块是 `factory_core` 层级结构中的一个叶子节点。它依赖其他所有工厂子模块，但自身不包含任何可复用的逻辑；所有菜单、刷写、显示和输入逻辑都位于同级模块中，这些模块在 [factory_app.md](factory_app.md) 中有文档说明。

---

## 模块层级结构

```
Factory_Application_&_Bootloader
└── factory_app
    └── factory_core
        ├── factory_app_entry          ← THIS MODULE (app_main per board)
        ├── factory_menu_system
        ├── factory_update_actions
        ├── factory_visual_feedback
        ├── factory_snapshot
        └── factory_input_dispatch
```

## 支持的开发板型号

每块开发板都有自己的 `boards/<board>/Factory/main/main.c`，它会编译成一个独立的二进制文件。所有开发板的入口逻辑在结构上完全相同；差异仅限于 LCD 驱动、屏幕几何尺寸以及可选的 IO 扩展器初始化。

| 开发板 | 显示驱动 | 逻辑分辨率 | 特殊硬件 |
|---|---|---|---|
| `esp32_2432s028r` | ILI9341 (SPI) | 240 × 320 竖屏 | — |
| `esp32_3248s035c` | ST7796 (SPI) | 320 × 480 竖屏 | — |
| `esp32_3248s035r` | ST7796 (SPI) | 320 × 480 竖屏 | — |
| `esp32s3_4827s043c` | ILI9485 (SPI) | 272 × 480（玻璃旋转） | — |
| `esp32s3_8048s043c` | ST7262 (RGB) | 480 × 272（玻璃旋转） | — |
| `esp32s3_8048s050c` | ST7262 (RGB) | 480 × 272（玻璃旋转） | — |
| `esp32s3_8048s070c` | ST7262 (RGB) | 480 × 272（玻璃旋转） | — |
| `esp32s3_8048_touch_lcd_7` | ST7262 (RGB) | 800 × 480 | **CH422G IO 扩展器**（SD_CS 通过 EXIO3） |
| `esp32s3_bzm_tft35_gt911` | ST7796 (SPI) | 320 × 480 竖屏 | — |
| `esp32s3_hmi43v3` | RM68120 (I80) | 不定 | I80 并行总线 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 (I80) | 不定 | I80 并行总线 |
| `pibot_pendant_v1_0` | ILI9341 (SPI) | 240 × 320 竖屏 | 物理按键 + 编码器 + 电位器 |

---

## 工厂应用的进入方式

工厂恢复应用运行在 ESP-IDF 的**工厂分区**中——这是一个独立于 `app0`/`app1` 的专用存储区域。共有两种进入机制：

```mermaid
flowchart LR
    A([上电 / 复位])
    A --> B{存在自定义 bootloader\n吗？}

    B -- "是（pibot_pendant_v1_0）" --> C[Bootloader 钩子\n检查物理按键]
    C -- 按住按键 --> D[Bootloader 擦除 otadata\n→ factory 成为默认启动]
    C -- 未按住按键 --> E[正常启动\n→ 主固件]

    B -- "否（其他所有板子）" --> E

    E --> F[主固件运行中]
    F -- "用户发送 [ESP444]FACTORY" --> G["esp444.cpp：\n1. 备份 otadata → 0xB000\n2. 将 factory 设为启动分区\n3. esp_restart()"]
    G --> H

    D --> H([factory app_main 启动])
```

> **关键不变量：** 主固件在将启动分区切换到 factory 之前，总是会把当前的 `otadata` 备份到 flash 偏移 `0xB000`。这确保了从恢复模式内部重新上电时会返回到正确的 OTA 槽位，而不仅仅是 `app0`。

---

## OTA 数据备份 / 恢复

`app_main()` 最早执行的操作之一 —— 在显示之前、在任何用户交互之前 —— 就是 `restore_otadata_from_backup()`。该函数使用 `esp_flash_*` API 直接读写原始 flash。

### Flash 布局

```
0x0000  ┌──────────────────────────────┐
        │ Bootloader                   │
        │     ...                      │
0xB000  ├──────────────────────────────┤  ← OTADATA_BACKUP_OFFSET (4 KB sector)
        │ [0x00 – 0x1F] OTA Entry 1   │  (32 bytes)
        │ [0x20 – 0x3F] OTA Entry 2   │  (32 bytes)
        │ [0x40 – 0x43] BACKUP_MAGIC  │  = 0xAA55AA55
        │     ...                      │
0xC000  ├──────────────────────────────┤  Partition table
0xD000  ├──────────────────────────────┤  NVS
        │     ...                      │
0x10000 ├──────────────────────────────┤  ← OTADATA_OFFSET
        │ OTA data sector 0 (4 KB)     │  slot 0 descriptor
0x11000 ├──────────────────────────────┤
        │ OTA data sector 1 (4 KB)     │  slot 1 descriptor
        │     ...                      │
```

### 恢复决策逻辑

```mermaid
flowchart TD
    A([restore_otadata_from_backup]) --> B{读取魔数\n0xB040 处}
    B -- "≠ 0xAA55AA55" --> C([无有效备份，返回 false])
    B -- "== 0xAA55AA55" --> D[从 0xB000 读取 Entry1\n从 0xB020 读取 Entry2]
    D --> E{两个条目\n是否全为 0xFF？}
    E -- 是 --> F[跳过写入，闪存已为空白]
    E -- 否 --> G[擦除 otadata 扇区\n0x10000 和 0x11000]
    G --> H[写入 Entry1 → 0x10000\n写入 Entry2 → 0x11000]
    H --> F
    F --> I[擦除备份扇区 0xB000\n以免再次触发]
    I --> J([返回 true])
```

> **⚠ 移植说明：** `OTADATA_BACKUP_OFFSET`（`0xB000`）必须按 4 KB 对齐，位于 bootloader 之后、分区表之前。该值**必须与**主固件 `esp444.cpp` 中使用的常量**完全一致**。factory 的 `sdkconfig` 必须包含 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`，因为该扇区位于第一个用户分区之下。

### OTA 常量参考

所有开发板共用相同的值。这些值必须与 `esp444.cpp` 保持同步：

| 常量 | 值 | 说明 |
|---|---|---|
| `OTADATA_OFFSET` | `0x10000` | 活动 OTA 数据分区的 flash 地址 |
| `OTADATA_SECTOR_SIZE` | `0x1000` | 一个 OTA 数据扇区的大小（4 KB） |
| `OTADATA_ENTRY_SIZE` | `32` | 一个 OTA 槽位描述符的大小（字节） |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 备份扇区的 flash 地址 |
| `BACKUP_MAGIC_OFFSET` | `0x40` | 备份扇区内魔数所在的偏移 |
| `BACKUP_MAGIC` | `0xAA55AA55` | 确认存在有效备份的魔数 |

---

## 初始化顺序

`app_main()` 执行严格的、按序进行的初始化。该顺序在所有开发板上结构完全相同；与开发板相关的驱动调用出现在显示初始化步骤中。

```mermaid
sequenceDiagram
    participant RTOS as FreeRTOS
    participant Entry as app_main()
    participant Flash as esp_flash / OTA API
    participant LCD as 板级 LCD 驱动
    participant GFX as gfx 层
    participant HW as 按键 / 编码器 / 触摸 / 蜂鸣器
    participant IO as CH422G IO 扩展器
    participant SD as SD 卡 / 菜单

    RTOS->>Entry: app_main() 被调用
    Entry->>Entry: factory_log_silence_sd_stack()
    Note over Entry,Flash: 必须最先执行——在执行任何其他操作之前保护 otadata
    Entry->>Flash: restore_otadata_from_backup()
    Flash-->>Entry: 备份已恢复(或不存在——两者都安全)
    Entry->>LCD: <board>_init()
    Note over Entry,LCD: 若返回值 != ESP_OK 则调用 abort()
    Entry->>LCD: <board>_backlight(true)
    Entry->>GFX: gfx_init()
    Entry->>HW: buttons_init()
    Entry->>HW: encoder_init()
    Entry->>HW: touch_init()
    opt 开发板需要 IO 扩展器（esp32s3_8048_touch_lcd_7）
        Entry->>IO: io_ch422g_configure()
        Note over Entry,IO: 必须在 touch_init()（I2C 总线）之后、SD 访问之前运行
    end
    Entry->>HW: buzzer_init()
    Entry->>Flash: esp_partition_find_first(APP, "app1")
    Entry->>SD: probe_sd_files()
    Entry->>SD: draw_menu()
    opt 已定义 ENABLE_SNAPSHOT
        Entry->>HW: gpio_config(GPIO_NUM_0) - 将 BOOT 按键作为快照触发器
    end
    Entry->>Entry: 进入无限事件循环
```

---

## 启动流程概述

```mermaid
flowchart TD
    Start([ESP-IDF 调用 app_main]) --> SilenceLog[关闭 SD 协议栈日志]
    SilenceLog --> Restore[restore_otadata_from_backup]
    Restore --> InitLCD[board_init - LCD 初始化 + 背光开启]
    InitLCD --> Abort{初始化成功？}
    Abort -- 否 --> Die["延时 200 ms → abort()"]
    Abort -- 是 --> InitGFX[gfx_init]
    InitGFX --> InitInput["buttons_init\nencoder_init\ntouch_init"]
    InitInput --> InitIO["io_ch422g_configure()\n如果开发板需要"]
    InitIO --> InitBuzz[buzzer_init]
    InitBuzz --> DetectParts["esp_partition_find_first('app1')\n→ has_app1 标志"]
    DetectParts --> BuildMenu[构建 menu_items 数组]
    BuildMenu --> ProbeSD[probe_sd_files]
    ProbeSD --> DrawMenu[draw_menu]
    DrawMenu --> SnapCfg["gpio_config(GPIO_NUM_0)\n如果 ENABLE_SNAPSHOT"]
    SnapCfg --> Loop([主事件循环 - 无限])
```

---

## 主事件循环

初始化完成后，`app_main()` 进入无限轮询循环。不会创建额外的 RTOS 任务；整个 factory app 都在单个 `app_main` 任务中运行。

```mermaid
flowchart TD
    L([循环开始]) --> S{ENABLE_SNAPSHOT?}
    S -- 是 --> SC["snapshot_check()\nGPIO0 消抖 + 原始数据捕获到 SD"]
    S -- 否 --> ENC
    SC --> ENC["encoder_read() - 非阻塞"]
    ENC -- CW > 0 --> MU["menu_move(-1)  ↑"]
    ENC -- CCW < 0 --> MD["menu_move(+1)  ↓"]
    ENC -- 0 --> BTN
    MU --> BTN
    MD --> BTN
    BTN["button_wait_press(100 ms)"] -- "BTN_1 / BTN_2 / BTN_3" --> DISP["dispatch_button(btn)"]
    BTN -- BTN_NONE --> TCH
    DISP --> TCH
    TCH["touch_read() - 非阻塞"] -- "pressed && !was_pressed" --> HIT["touch_hint_hit_test(x, y)"]
    TCH -- 没有新的按下 --> DONE
    HIT -- BTN_NONE --> DONE
    HIT -- vbtn --> FB["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    FB --> VD["dispatch_button(vbtn)"]
    VD --> DONE[更新 touch_was_pressed]
    DONE --> L
```

### 输入源与时序

| 来源 | 轮询方式 | 最大延迟 |
|---|---|---|
| BOOT 按键（仅快照） | GPIO 直接读取 + 软件消抖 | ~50 ms |
| 旋转编码器 | `encoder_read()` 非阻塞 | < 1 ms |
| 物理按键 | `button_wait_press(100 ms)` 阻塞 | 100 ms |
| 触摸屏（虚拟按键） | `touch_read()` 非阻塞 + 命中检测 | < 1 ms |

> 没有物理按键或编码器的开发板仍会调用 `buttons_init()` / `encoder_init()`，所有引脚均配置为 `GPIO_NUM_NC`，因此这些调用是安全的空操作。这使 `app_main()` 在各开发板系列之间保持结构一致。

---

## 按键分发

所有输入源都汇聚到一次 `dispatch_button()` 调用，由它把逻辑按键 ID 映射为菜单操作：

```mermaid
flowchart LR
    EncCW["编码器顺时针 → BTN_1"] --> DB["dispatch_button(btn)"]
    EncCCW["编码器逆时针 → BTN_2"] --> DB
    PhysBtns["物理按键 BTN_1 / BTN_2 / BTN_3"] --> DB
    Touch["触摸 → 命中测试 → vbtn"] --> DB

    DB -- BTN_1 --> MU["menu_move(-1)  ↑"]
    DB -- BTN_2 --> MD["menu_move(+1)  ↓"]
    DB -- BTN_3 --> EA["execute_selected_action()"]
    EA --> UpdateActions["factory_update_actions"]
```

有关下游动作逻辑，请参阅 [factory_app.md](factory_app.md) → `factory_input_dispatch` 和 `factory_update_actions`。

---

## 菜单构建

菜单项列表在 `app_main()` 中根据检测到的硬件（双槽与单槽 OTA）以及 SD 卡探测结果动态构建：

```mermaid
flowchart TD
    A([开始菜单构建]) --> B["始终添加：启动 app0"]
    B --> C{app1 分区\n存在？}
    C -- 是 --> D["添加：启动 app1"]
    C -- 否 --> E
    D --> E["始终添加：从 SD 刷写固件 → app0"]
    E --> F{app1 存在？}
    F -- 是 --> G["添加：从 SD 刷写固件 → app1"]
    F -- 否 --> H
    G --> H["始终添加：从 SD 刷写 UI 资源"]
    H --> I["probe_sd_files()\n→ 设置 fw_found / res_found 标志"]
    I --> J["draw_menu() - 渲染整个屏幕"]
```

SD 文件存在指示符（`FW` / `RES`）显示在菜单标题中。每次 SD 卡重新挂载时（例如刷写失败之后）都会重新评估它们。

---

## 各开发板差异

### LCD 驱动初始化

每个开发板在启动时调用不同的驱动对：

| 开发板分组 | `_init()` 调用 | 总线类型 |
|---|---|---|
| `esp32_2432s028r`, `pibot_pendant_v1_0` | `ili9341_init()` | SPI |
| `esp32_3248s035c/r`, `esp32s3_bzm_tft35_gt911` | `st7796_init()` | SPI |
| `esp32s3_4827s043c` | `ili9485_init()` | SPI |
| `esp32s3_8048s043c/050c/070c`, `esp32s3_8048_touch_lcd_7` | `st7262_init()` | RGB 并行 |
| `esp32s3_hmi43v3` | RM68120 初始化 | I80 并行 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 I80 初始化 | I80 并行 |

如果 `<board>_init()` 返回除 `ESP_OK` 以外的值，`app_main()` 会记录该错误，等待 200 ms 让 UART 缓冲区刷新，然后调用 `abort()`。在出厂应用中，显示失败没有恢复路径。

### CH422G IO 扩展器（仅 `esp32s3_8048_touch_lcd_7`）

该开发板通过 CH422G I2C IO 扩展器（EXIO3）引出 SD_CS。出厂应用的 `app_main()` 必须在 `touch_init()`（它会启动共享的 I2C 总线）**之后**、在通过 `probe_sd_files()` 进行首次 SD 访问**之前**调用 `io_ch422g_configure()`。`CH422G_INITIAL_OUTPUT` 位掩码（`0x2E & ~(1<<3)`）必须与主固件中的 `board_init.c` 完全一致，以避免总线冲突。

### 触摸命中检测策略

三个虚拟按钮圆形（BTN_1 = ↑、BTN_2 = ↓、BTN_3 = ✓）绘制在屏幕底部。命中检测将触摸区域划分为若干区域：

| 屏幕宽度 | 策略 |
|---|---|
| ≤ 320 px（竖屏） | 简单三等分：`x < W/3` → BTN_1，`x < 2W/3` → BTN_2，否则 BTN_3 |
| ≥ 480 px（横屏 / 大屏） | 以实际按钮中心 X 坐标之间的中点作为边界——避免在宽屏上简单三等分与绘制的圆形按钮不对齐而导致的区域误判 |

### 布局缩放常量

渲染常量按开发板进行缩放，以在不同屏幕尺寸下保持一致的比例：

| 开发板 / 逻辑分辨率 | 字号 | `BTN_CIRCLE_R` | `MENU_START_Y` | `MENU_ITEM_H` |
|---|---|---|---|---|
| 240 × 320（ILI9341） | 8 × 16 | 20 | 默认 | 默认 |
| 320 × 480（ST7796 SPI） | 11 × 21（×4/3） | 27 | 111 | 40 |
| 272 × 480（ILI9485） | 8 × 16 | 22 | 94 | 34 |
| 480 × 272 / 800 × 480（ST7262） | 12 × 24 | 30 | 开发板特定 | 开发板特定 |

---

## SD 文件路径常量

| 常量 | 路径 | 状态 |
|---|---|---|
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | 输入：待刷写的固件二进制文件 |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | 刷写成功后重命名 |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | 刷写失败后重命名 |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | 输入：UI 资源二进制文件 |
| `RES_OK_FILENAME` | `/sdcard/ui_resources.ok` | 刷写成功后重命名 |
| `RES_BAD_FILENAME` | `/sdcard/ui_resources.bad` | 刷写失败后重命名 |

---

## 组件依赖关系图

```mermaid
graph TD
    Entry["factory_app_entry\napp_main()"]

    Entry --> FLog["factory_logging\nfactory_log_silence_sd_stack"]
    Entry --> OTA["ESP-IDF esp_flash / esp_ota_ops\nrestore_otadata_from_backup"]
    Entry --> LCD["板级 LCD 驱动\nboard_init / board_backlight"]
    Entry --> GFX["factory_graphics\ngfx_init"]
    Entry --> Btn["factory_buttons\nbuttons_init / button_wait_press"]
    Entry --> Enc["factory_encoder\nencoder_init / encoder_read"]
    Entry --> Tch["factory_touch\ntouch_init / touch_read"]
    Entry --> Buz["factory_buzzer\nbuzzer_init / buzzer_beep_short"]
    Entry --> IOExp["CH422G BSP 驱动\nio_ch422g_configure\n仅限板级使用"]

    Entry --> Menu["factory_menu_system\ndraw_menu / menu_move"]
    Entry --> Upd["factory_update_actions\nexecute_selected_action"]
    Entry --> Vis["factory_visual_feedback\ndraw_flashing_screen / draw_progress"]
    Entry --> Snap["factory_snapshot\nsnapshot_check"]
    Entry --> Inp["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]

    Menu --> GFX
    Upd --> OTA
    Snap --> GFX
    Inp --> Menu
    Inp --> Upd
```

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [factory_app.md](factory_app.md) | 父模块——描述完整的 factory app 范围以及所有同级子模块 |
| [docs/Factory/](Factory/) | 补充的 factory app 设计说明与 bootloader 集成 |
| [docs/architecture/screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 与主固件的 LVGL 屏幕模型相对照；factory 使用不带 LVGL 的裸机 GFX |
| [docs/features/feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | 备份/恢复机制所依赖的分区布局与 OTA 槽位策略 |
| [docs/hardware/pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | `pibot_pendant_v1_0` 的物理按键与编码器接线 |
