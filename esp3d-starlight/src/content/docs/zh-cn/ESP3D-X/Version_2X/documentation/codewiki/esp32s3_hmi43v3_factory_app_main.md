---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## 概述

`esp32s3_hmi43v3_factory_app_main` 模块是 **ESP32S3-HMI43V3** 开发板出厂/恢复固件的**应用逻辑核心**。它运行在专用的 `factory` 刷写分区上，提供一个可通过触摸导航的恢复菜单，使开发人员和现场操作人员能够：

- 启动指定的 OTA 应用分区（`app0` 或 `app1`）
- 从 SD 卡刷写新的固件镜像（`esp3dfw.bin` → `app0` 或 `app1`）
- 从 SD 卡刷写 UI 资源镜像（`ui_resources.bin` → `ui_resources` 分区）
- 在进入恢复模式前恢复由主固件写入的 OTA 元数据备份

**开发板特有特性：**

- **没有物理按键、编码器或蜂鸣器** —— 在该开发板上它们全部为 `GPIO_NUM_NC`。导航完全通过 **GT911 电容触摸屏**完成，屏幕底部渲染了三个虚拟按钮图标。
- **RM68120 显示屏**通过 **Intel 8080（i80）并行总线**驱动，与 BSP 系列中大多数使用 SPI 的其他开发板不同。
- **TCA9554 IO 扩展器**（I²C）控制 LCD 背光使能位和 GT911 触摸复位位 —— 必须在显示驱动和触摸控制器**之前**完成初始化。
- **仅支持软件方式进入出厂模式**：只能通过主固件中的 `[ESP444]FACTORY` 软件命令进入该分区。由于复位时没有可长按的物理 BOOT 按键，因此没有自定义引导加载程序钩子（`ENABLE_CUSTOM_BOOT_LOADER = OFF`）。
- **逻辑画布**：玻璃物理尺寸为 480 × 272（横屏），但手持控制器外壳将其旋转 90° 安装，因此 `gfx` 逻辑画布为 **272 × 480 竖屏** —— 与 `esp32_3248s035r` 和 `esp32s3_bzm_tft35_gt911` 的布局拓扑相同。布局常量以 320 × 480 竖屏为基准按 ×0.85 缩放。

> 关于主固件所使用的板级 BSP，参见 [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md)。关于 RM68120 面板驱动，参见 [`display_i80_drivers`](display_i80_drivers.md)。

---

## 模块结构

本模块是 [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) 的子模块，包含两个源文件：

| 文件 | 用途 |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | 应用入口、菜单逻辑、OTA 操作、UI 渲染 |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | 编译期调试日志开关与 SD 协议栈静默处理 |

### 同级模块（同一父模块）

| 模块 | 职责 |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | 帧缓冲 GFX API（`gfx.c`）+ RM68120 flush-ready 回调（`rm68120.c`） |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | 按键（空操作）、编码器（空操作）、GT911 触摸、蜂鸣器（空操作） |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | SD 卡挂载/卸载 |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | 主机端刷写脚本、字体生成器、快照转换器 |

---

## 架构

### 高层组件关系

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main（本模块）"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu / UI 渲染函数"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take / snapshot_check（可选）"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_*（绘制、清屏、刷新、快照）"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - 空操作"]
        ENC["encoder_init / encoder_read - 空操作"]
        BUZ["buzzer_init / buzzer_beep_short - 空操作"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["板级硬件（I2C 链路）"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## 启动与入口流程

出厂分区由主固件的 `ESP444` 命令（`esp444.cpp`）激活。在切换启动分区之前，主固件会：

1. 从 flash 偏移 `0x10000` 读取当前的 OTA 数据扇区
2. 将它们写入位于 `0xB000` 的备份扇区
3. 在备份偏移 `0x40` 处写入魔术值 `0xAA55AA55` 作为备份标记
4. 将启动分区设置为 `factory` 并重启

在紧接着的下一次 `app_main` 调用中，`restore_otadata_from_backup()` 会检测并恢复该备份，且这一过程**先于任何其他初始化**执行，从而确保恢复过程中断电后，下次启动仍能回到正确的 OTA 分区。

```mermaid
sequenceDiagram
    participant Main as 主固件（esp444.cpp）
    participant Boot as ESP-IDF 引导加载程序
    participant Factory as 出厂 app_main

    Main->>Main: 将 otadata 备份到 0xB000 并写入 magic 标记
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: 启动出厂分区
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: 检测 0xB040 处的 magic 标记
    Factory->>Factory: 擦除 0x10000，回写 OTA 条目
    Factory->>Factory: 擦除备份扇区（0xB000）
    Factory->>Factory: bus_i2c_init() - 共享 I2C 总线
    Factory->>Factory: io_tca9554_configure() - 背光开启 + 释放触摸复位
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: 按键 / 编码器 / 触摸 / 蜂鸣器初始化
    Factory->>Factory: 检测分区，构建菜单项
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: 进入主事件循环
```

> **在此开发板上，I2C 初始化顺序至关重要**：TCA9554 IO 扩展器控制着 LCD 背光使能位和 GT911 触摸复位位。在 `rm68120_init()` 之前初始化它，可确保绘制第一帧时背光已点亮，并且在 `touch_init()` 之前触摸 IC 已解除复位状态。

---

## OTA 备份 / 恢复架构

```mermaid
graph LR
    subgraph flash_map["Flash 映射（相关区域）"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  备份扇区（4 KB）"]
        PT["0xC000  分区表"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata（2 x 4 KB）"]
    end

    OTADATA -- "由主固件备份\n（magic + entry1 + entry2）" --> BACKUP
    BACKUP -- "由 factory app_main\n在启动时恢复" --> OTADATA
```

### 约束

| 约束 | 值 | 原因 |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位于 bootloader 结束之后、分区表（`0xC000`）之前，4 KB 对齐 |
| `OTADATA_OFFSET` | `0x10000` | ESP-IDF otadata 的固定位置 |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | 一条 ESP-IDF OTA 状态记录 |
| `BACKUP_MAGIC` | `0xAA55AA55` at `+0x40` | 恢复前的存在性检查 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | 必须为 `y` | `esp_flash_erase_region` 的目标地址在第一个分区之下 |

> **移植说明**：将此 factory app 适配到 flash 布局不同的开发板时，请重新计算 `OTADATA_BACKUP_OFFSET`，并用相同的值同时更新本文件和主固件的 `esp444.cpp`。

---

## 菜单系统

### 数据模型

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

菜单项在启动时根据检测到的分区动态构建：

| 标签 | 动作 | 显示条件 |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 始终 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | 检测到 `app1` 分区 |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 始终 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | 检测到 `app1` 分区 |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 始终 |

### 屏幕布局（272 x 480 竖屏逻辑画布）

布局常量以 320 x 480 竖屏参考（`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`）为基准按 x0.85 缩放。边框和轮廓厚度的字面量（1-2 px 内缩）保持不缩放。

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### 虚拟按钮触摸区域

物理按钮未焊接（`GPIO_NUM_NC`）。三个虚拟按钮以双圆图标（半径 30 px）绘制，箭头/对勾图标居中，位于屏幕底部。

触摸命中区域使用**图标中心之间的中点**作为列边界——而不是屏幕宽度的三等分。这是必要的，因为在 272 px 宽的画布上，三个图标（位于 `W/2-100`、`W/2`、`W/2+100`，即 x=36、x=136、x=236）集中在中间。若按屏幕宽度三等分，会将 BTN_1 和 BTN_3 错误映射到错误的列：

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` 对任何 `y < BTN_HINT_BASE_Y` 都返回 `BTN_NONE`，因此点击菜单项永远不会被误解为按钮按下。

---

## 输入事件处理

```mermaid
flowchart TD
    LOOP([主循环]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check GPIO0]
    SNAP -- 否 --> ENC_RD
    SC --> ENC_RD["encoder_read - 在此开发板上为空操作"]
    ENC_RD -->|clicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|clicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - 空操作"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|按下 且 非 was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|否则| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\n80ms 延时\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **循环时序**：`button_wait_press(100)` 会阻塞最多 100 ms。在此开发板上，物理按钮会立即返回 `BTN_NONE`，因此循环以约 100 ms 的节奏运行——足以灵敏地响应触摸轮询。触摸处理器使用前沿检测（`pressed && !touch_was_pressed`），确保每次点击只触发一次。

---

## 动作流程

### 启动分区动作

```mermaid
sequenceDiagram
    participant UI as 菜单界面
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: 分区句柄或 NULL
    alt 已找到分区
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else 未找到
        UI->>UI: show_status("label not found!", RED)
        UI->>UI: 重绘菜单
    end
```

### SD 固件刷写动作（`action_sd_update`）

```mermaid
sequenceDiagram
    participant UI as 菜单界面
    participant SD as SD 卡
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: 使用 fseek 获取文件大小，校验 <= 分区大小
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 以 1 KB 为单位读取直到 EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt 成功
        UI->>SD: 将 esp3dfw.bin 重命名为 esp3dfw.ok
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else 失败
        UI->>SD: 将 esp3dfw.bin 重命名为 esp3dfw.bad
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### SD 资源刷写动作（`action_sd_update_res`）

遵循相同的 SD 挂载 → 打开 → 校验 → 擦除 → 写入 → 重命名流程，但目标是 `ui_resources` DATA 分区，直接使用 `esp_partition_erase_range()` + `esp_partition_write()`（无需 OTA 句柄）。

还有一个额外步骤：在刷写之前，从 `ui_resources.bin` 的开头读取一个 **16 字节的构建头** 并记录日志。头部格式为 `"ESP3"`（4 字节）+ 12 字符的变体字符串。这样可以尽早发现变体不匹配的问题（固件类型错误或屏幕分辨率不符）。不含该头部的旧二进制文件会发出警告并继续执行。

---

## 屏幕渲染函数

所有绘图调用都通过 [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) 中定义的 GFX API 进行。

### 布局常量

| 常量 | 值 | 说明 |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | 逻辑竖屏宽度（像素） |
| `SCREEN_HEIGHT` | 480 | 逻辑竖屏高度（像素） |
| `FONT_WIDTH` | 12 | 每字符列的像素数 |
| `FONT_HEIGHT` | 24 | 每字符行的像素数 |
| `MENU_START_Y` | 94 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 34 | 每个菜单项行的高度 |
| `MENU_PAD_X` | 20 | 菜单项的水平内边距 |
| `BTN_CIRCLE_R` | 30 | 虚拟按钮圆形半径 |
| `BTN_HINT_H` | 69 | 按钮提示栏总高度 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 按钮提示栏顶边 |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | 按钮图标中心 X 坐标 |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | 底部消息的 Y 坐标 |

### UI 函数参考

| 函数 | 说明 |
|----------|-------------|
| `draw_header()` | 清屏、双线边框、版本标题（青色）、水平分隔线 |
| `draw_menu()` | 完整重绘菜单：标题栏 + 活动分区（黄色）+ SD 指示器 + 所有菜单项 + 底部区域 + 按钮提示 |
| `draw_menu_item(index)` | 重绘单个菜单项，带或不带深蓝色选中高亮和亮蓝色文字 |
| `draw_sd_indicators()` | 若检测到 SD 卡上有文件，显示 `FW`（绿色）和/或 `RES`（青色）徽标 |
| `draw_footer_zone()` | 渲染当前状态消息，若无则显示 `"Power off to cancel"`（深灰色） |
| `draw_flashing_screen()` | 全屏刷写进行中覆盖层：标题（黄色）+ `"Do NOT power off!"`（红色） |
| `draw_progress(percent)` | 白色描边进度条，内部填充绿色，下方显示百分比文字 |
| `draw_result(success, msg)` | 绿色成功字符串，或红色 `"FAILED! Power cycle."` 结果行 |
| `draw_button_hints()` | 水平分隔线 + 三个双圆图标，分别含上/下/对勾图标 |
| `draw_button_hint_pressed(btn)` | 以紫色重绘单个按钮，提供触摸按下的视觉反馈 |
| `draw_circle(cx, cy, r, color)` | 中点画圆算法，仅绘制轮廓 |
| `draw_up_arrow(cx, cy, color)` | 以 (cx, cy) 为中心的上箭头，按 r=30 缩放 |
| `draw_down_arrow(cx, cy, color)` | 以 (cx, cy) 为中心的下箭头，按 r=30 缩放 |
| `draw_check_mark(cx, cy, color)` | 对勾，笔画粗 4 像素，按 r=30 缩放 |

### 配色方案

| 常量 | RGB | 用途 |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | 深蓝色（0, 80, 160） | 选中高亮框背景 |
| `MENU_HIGHLIGHT_TXT` | 亮蓝色（80, 160, 255） | 选中项文字 |
| `BTN_NAV_COLOR` | 蓝色（100, 160, 255） | 静止状态的上/下按钮图标 |
| `BTN_OK_COLOR` | 绿色（100, 220, 100） | 静止状态的 OK/选择按钮图标 |
| `BTN_PRESSED_COLOR` | 紫色（180, 80, 220） | 按下反馈期间的任意按钮 |

---

## 快照系统（可选）

当以 `ENABLE_SNAPSHOT` 编译时，按下 **GPIO0**（评估扩展板上的 BOOT 按钮）会触发一次整屏截图，并以原始像素文件的形式保存到 SD 卡。用于开发和 QA 阶段，无需 USB 连接即可捕获出厂 UI 状态。

```mermaid
flowchart TD
    GPIO0["snapshot_check 中检测到 GPIO0 为低电平"]
    DEBOUNCE["50ms 消抖后重新检查"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n扫描 snap000.raw 至 snap999.raw\n返回第一个缺失的编号"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{正在\n烧录？}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status（如有）"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["等待 GPIO0 释放 + 50ms 消抖"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- 是 --> FLASH --> END
    REDRAW -- 否 --> MENU --> END
    END --> INCR --> WAIT
```

原始文件可以使用 [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) 中的 `snap2png.py` 转换为 PNG。

---

## 日志开关（`factory_log.h`）

### `FACTORY_LOGD` 宏

由 `FACTORY_LOG_LEVEL` 控制（通过 `CMakeLists.txt` 中的 `ENABLE_FACTORY_DEBUG_LOG` 设置），独立于 sdkconfig 的日志上限：

| `FACTORY_LOG_LEVEL` | `FACTORY_LOGD` 行为 |
|---------------------|------------------------|
| `0`（默认 / 生产环境） | 展开为空操作；仅保留 `ESP_LOGW` / `ESP_LOGE` 处于活动状态 |
| `1`（调试构建） | 展开为 `ESP_LOGI`；所有日志级别均处于活动状态 |

ESP-IDF 内部日志（启动横幅、spi_flash、sdmmc 等）在生产环境中通过在构建时应用单独的 `sdkconfig.prod_log` 覆盖配置来静默——它们在 `app_main()` 之前就会输出，无法在运行时进行开关控制。

### `factory_log_silence_sd_stack()`

在 `app_main()` 中最先被调用。它在运行时使用 `esp_log_level_set(..., ESP_LOG_NONE)` 动态静音 SD/FAT 驱动的日志标签，涉及：`sdmmc`、`vfs_fat_sdmmc`、`sdmmc_periph`、`sdmmc_req`、`sdmmc_common`、`fatfs`、`sdspi`、`sd_diskio`。这可以防止在 `FACTORY_LOG_LEVEL=1` 将 sdkconfig 上限对所有内容提升到 INFO 的调试构建中，SD 协议栈变得过于冗长。

---

## 与参考开发板（`pibot_pendant_v1_0`）的主要差异

| 方面 | `pibot_pendant_v1_0` | `esp32s3_hmi43v3`（本模块） |
|--------|---------------------|----------------------------------|
| 显示总线 | SPI（ILI9341） | Intel 8080 并行接口（RM68120） |
| IO 扩展器 | 无 | TCA9554（背光 + 触摸复位） |
| I2C 初始化 | 仅在 `touch_init()` 中 | 在显示之前显式调用 `bus_i2c_init()` |
| 物理按键 | 有（已焊接） | 无（`GPIO_NUM_NC`） |
| 自定义引导程序 | 有 | 无 |
| 工厂模式入口 | 按住 BOOT 按键或 ESP444 | 仅 ESP444 软件命令 |
| 画布尺寸 | 240 x 320 竖屏 | 272 x 480 竖屏（旋转 90 度） |
| 布局缩放 | 参考值（x1.0） | 基于 320 px 参考值，水平方向 x0.85 |
| 触摸命中区域 | 按列三等分 | 图标中心中点 |
| 快照 GPIO | GPIO0 | GPIO0（相同） |

对于采用相同工厂逻辑模式的开发板，另请参阅 [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) 和 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)。
