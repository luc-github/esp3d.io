---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## 概述

`esp32s3_bzm_tft35_gt911_factory_app_main` 模块是 **ESP32S3-BZM-TFT35-GT911** 开发板出厂/恢复固件的**应用逻辑核心**。它运行在专用的 `factory` 刷写分区上，并提供一个可通过触摸导航的恢复菜单，使现场操作人员和开发者能够：

- 启动指定的 OTA 应用分区（`app0` 或 `app1`）
- 从 SD 卡刷写新的固件镜像（`esp3dfw.bin` → `app0` 或 `app1`）
- 从 SD 卡刷写 UI 资源镜像（`ui_resources.bin` → `ui_resources` 分区）
- 在进入恢复模式前恢复由主固件写入的 OTA 元数据备份

与 BSP 系列中的大多数其他开发板不同，**ESP32S3-BZM-TFT35-GT911 没有物理按键、编码器或蜂鸣器**（它们全部为 `GPIO_NUM_NC`）。导航完全通过 **GT911 电容触摸屏**完成，即在屏幕底部渲染虚拟按钮。所有硬件空操作路径都在驱动层做了保护，因此代码与参考设计 `pibot_pendant_v1_0` 保持一致，一旦实际装配了物理控制元件即可自动工作。

> **入口路径**：只能通过主固件中的 `[ESP444]FACTORY` 软件命令进入出厂分区。由于该开发板没有可在复位时按住的物理 BOOT 按键，因此没有自定义 bootloader 钩子。有关主固件所使用的板级 BSP，请参阅 [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md)。

---

## 模块结构

本模块是 [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) 的子模块，包含两个源文件：

| 文件 | 用途 |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | 应用入口、菜单逻辑、OTA 操作、UI 渲染 |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | 编译期调试日志开关与 SD 栈静音 |

### 同级模块（同一父模块）

| 模块 | 职责 |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | 帧缓冲 GFX API + ST7796 SPI 显示驱动 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | 按键（空操作）、编码器（空操作）、GT911 触摸、蜂鸣器（空操作） |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | SD 卡挂载/卸载 |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | 主机端刷写与字体生成脚本 |

---

## 架构

### 高层组件关系

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main（本模块）"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / UI 渲染函数]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_*（draw、clear、flush、snapshot）"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - 空操作]
        ENC[encoder_init / encoder_read - 空操作]
        BUZ[buzzer_init / buzzer_beep_short - 空操作]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

## 启动与入口流程

工厂分区由主固件的 `ESP444` 命令（`esp444.cpp`）激活。在切换启动分区之前，主固件会：

1. 从闪存偏移 `0x10000` 读取当前的 OTA 数据扇区
2. 将它们写入位于 `0xB000` 的备份扇区
3. 在备份偏移 `0x40` 处为备份写入魔数 `0xAA55AA55`
4. 将启动分区设置为 `factory` 并重启

在紧接着的下一次 `app_main` 调用中，`restore_otadata_from_backup()` 会检测并恢复该备份，**且在任何其他初始化之前完成**，从而确保恢复过程中即使断电，下次启动仍会回到正确的 OTA 分区。

```mermaid
sequenceDiagram
    participant Main as 主固件（esp444.cpp）
    participant Boot as ESP-IDF 引导程序
    participant Factory as 出厂 app_main

    Main->>Main: 备份 otadata → 0xB000 + 魔数标记
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: 启动出厂分区
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: 检测 0xB000 + 0x40 处的魔数
    Factory->>Factory: 擦除 0x10000，回写 OTA 条目
    Factory->>Factory: 擦除备份扇区（0xB000）
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: 按键 / 编码器 / 触摸 / 蜂鸣器初始化
    Factory->>Factory: 构建菜单项，probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: 进入主事件循环
```

---

## OTA 备份 / 恢复架构

```mermaid
graph LR
    subgraph flash_map["Flash 映射（相关区域）"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  备份扇区（4 KB）"]
        PT["0xC000  分区表"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata（2 × 4 KB）"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### 约束

| 约束 | 值 | 原因 |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | 位于 bootloader 结束之后、分区表（`0xC000`）之前，4 KB 对齐 |
| `OTADATA_OFFSET` | `0x10000` | ESP-IDF otadata 的固定位置 |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | 一条 ESP-IDF OTA 状态记录 |
| `BACKUP_MAGIC` | `0xAA55AA55` at `+0x40` | 恢复前的存在性检查 |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | 必须为 `y` | `esp_flash_erase_region` 的目标地址低于第一个分区 |

> ⚠️ **移植说明**：将此 factory app 适配到 flash 布局不同的开发板时，请重新计算 `OTADATA_BACKUP_OFFSET`，并用相同的值同时更新本文件和主固件的 `esp444.cpp`。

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

菜单项在启动时根据检测到的分区和 SD 卡内容动态构建：

| 标签 | 动作 | 显示条件 |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | 始终显示 |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | 检测到 `app1` 分区 |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | 始终显示 |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | 检测到 `app1` 分区 |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | 始终显示 |

### 屏幕布局（320 × 480 竖屏）

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### 虚拟按钮触摸区域

物理按钮未焊接（`GPIO_NUM_NC`）。三个虚拟按钮以圆圈轮廓图标的形式绘制在屏幕底部。**触摸命中区域是整个屏幕宽度的三分之一列**——比绘制的圆圈大得多——便于点击。

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

对于任何 `y < BTN_HINT_BASE_Y`，`touch_hint_hit_test(x, y)` 都返回 `BTN_NONE`，确保点击菜单项永远不会被误判为按钮按下。

---

## 输入事件处理

```mermaid
flowchart TD
    LOOP([主循环]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- 是 --> SC[snapshot_check GPIO0]
    SNAP -- 否 --> ENC_RD
    SC --> ENC_RD[encoder_read - 在此开发板上为空操作]
    ENC_RD -->|clicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|clicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - 空操作]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|已按下 且 之前未按下| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|否则| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\n80ms delay\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[菜单移动 +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **循环时序**：`button_wait_press(100)` 每次迭代最多阻塞 100 ms。在此开发板上，由于物理按钮会立即返回 `BTN_NONE`，循环以约 100 ms 的节奏运行，从而提供灵敏的触摸轮询。

---

## 动作流程

### 启动分区动作

```mermaid
sequenceDiagram
    participant UI as 菜单界面
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: 分区句柄或 NULL
    alt 已找到分区
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else 未找到
        UI->>UI: show_status("<label> not found!", RED)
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
    UI->>UI: fseek → 获取文件大小
    UI->>UI: 校验大小 ≤ 分区大小
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop 读取 1 KB 数据块直到 EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: 重命名 esp3dfw.bin → esp3dfw.ok
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "Success! Rebooting...")
    alt 成功
        UI->>UI: esp_restart()
    else 失败
        UI->>SD: 重命名 esp3dfw.bin → esp3dfw.bad
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### SD 资源刷写动作（`action_sd_update_res`）

遵循与固件刷写相同的模式，但直接使用 `esp_partition_erase_range()` + `esp_partition_write()` 操作 `ui_resources` DATA 分区（不使用 OTA 句柄）。刷写前会读取并记录二进制文件头（`ESP3` 魔数 + 12 字符变体字符串），以便尽早发现变体不匹配（固件类型或传输方式错误）。

---

## 显示渲染函数

所有绘制调用都通过 [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) 中定义的 GFX API 进行。

### 布局常量

| 常量 | 值 | 说明 |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | 竖屏显示宽度（像素） |
| `SCREEN_HEIGHT` | 480 | 竖屏显示高度（像素） |
| `FONT_WIDTH` | 11 | 每字符列的像素数 |
| `FONT_HEIGHT` | 21 | 每字符行的像素数 |
| `MENU_START_Y` | 111 | 第一个菜单项的 Y 坐标 |
| `MENU_ITEM_H` | 40 | 每个菜单项行的高度 |
| `MENU_PAD_X` | 20 | 菜单项的水平内边距 |
| `BTN_CIRCLE_R` | 27 | 虚拟按钮圆形半径 |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | 页脚消息的 Y 坐标 |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 按钮提示栏的上边缘 |

> 布局常量相对于 240×320 参考（`pibot_pendant_v1_0`）按 ×4/3 缩放，以匹配 320×480 屏幕以及按比例放大的 11×21 字体。

### UI 函数参考

| 函数 | 说明 |
|----------|-------------|
| `draw_header()` | 清屏、双边框、标题、分隔线 |
| `draw_menu()` | 完整重绘菜单：页头 + 活动分区 + SD 指示器 + 全部条目 + 页脚 + 按钮提示 |
| `draw_menu_item(index)` | 重绘单个菜单条目，带或不带选中高亮 |
| `draw_sd_indicators()` | 若在 SD 上检测到文件，显示 `FW`（绿色）和/或 `RES`（青色）徽标 |
| `draw_footer_zone()` | 状态消息；若无待显示的消息，则显示“断电以取消” |
| `draw_flashing_screen()` | 全屏刷写进行中覆盖层，带“切勿断电！”警告 |
| `draw_progress(percent)` | 带边框的进度条 + 百分比文本 |
| `draw_result(success, msg)` | 绿色成功或红色失败的结果消息 |
| `draw_button_hints()` | 水平分隔线 + 三个圆形图标（↑ ↓ ✓） |
| `draw_button_hint_pressed(btn)` | 以紫色重绘单个按钮，提供触摸按下的视觉反馈 |
| `draw_circle(cx,cy,r,color)` | 中点圆算法，仅绘制轮廓 |
| `draw_up_arrow(cx,cy,color)` | 以 (cx, cy) 为中心的向上箭头图标，适配 r=27 |
| `draw_down_arrow(cx,cy,color)` | 以 (cx, cy) 为中心的向下箭头图标，适配 r=27 |
| `draw_check_mark(cx,cy,color)` | 以 (cx, cy) 为中心的对勾图标，笔画粗 4 px |

### 调色板

| 常量 | RGB565 值 | 用途 |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | 深蓝色 | 选中高亮框 |
| `MENU_HIGHLIGHT_TXT` | 亮蓝色 | 选中条目的文本 |
| `BTN_NAV_COLOR` | 蓝色 | 上/下按钮图标 |
| `BTN_OK_COLOR` | 绿色 | 确定/选择按钮图标 |
| `BTN_PRESSED_COLOR` | 紫色 | 触摸按下反馈 |

---

## 快照系统（可选）

使用 `-DENABLE_SNAPSHOT` 编译时，按下 **GPIO0**（评估转接板上的 BOOT 按钮）会触发一次全屏截图，并以原始像素文件的形式保存到 SD 卡。

```mermaid
flowchart TD
    GPIO0["snapshot_check 中检测到 GPIO0 为低电平"]
    DEBOUNCE["50ms 去抖后重新检查"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ 第一个空闲的 snap###.raw"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["写入宽度 + 高度头\n（2 × uint32 小端 = 8 字节）"]
    PREFILL["用零预填充像素区域"]
    REDRAW{闪烁\n进行中？}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status（如有）"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["等待 GPIO0 变为高电平 + 50ms 去抖"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- 是 --> FLASH --> END
    REDRAW -- 否 --> MENU --> END
    END --> INCR --> RELEASE
```

快照文件命名为 `snap000.raw` 至 `snap999.raw`。`snap_find_next_number()` 会扫描 SD 上的现有文件，找出第一个未被占用的索引。raw 格式（宽度 + 高度的 `uint32` 小端（LE）头，后接按行优先排列的 RGB565 像素数据）可以使用 [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) 中的主机端工具转换为 PNG。

---

## 日志（`factory_log.h`）

该模块采用两级日志方案，完全独立于主固件的 `esp3d_log` 系统（参见 [`factory_logging`](factory_logging.md)）：

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\nin CMakeLists.txt}
    FLAG -- 关闭 --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → no-op\nsdkconfig.prod_log applied\n(silences ESP-IDF boot chatter)"]
    FLAG -- 开启  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\nbase sdkconfig only"]
    BOTH["factory_log_silence_sd_stack()\ncalled at start of app_main\n→ mutes sdmmc / fatfs / sdspi\ntags at runtime (both modes)"]
    PROD --> BOTH
    DEV  --> BOTH
```

| 宏 / 函数 | 行为 |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → 当 `FACTORY_LOG_LEVEL=1` 时为 `ESP_LOGI`，否则为空操作 |
| `ESP_LOGW` / `ESP_LOGE` | 无论日志级别如何，始终启用 |
| `factory_log_silence_sd_stack()` | 在运行时对 8 个 SD/FAT 驱动标签调用 `esp_log_level_set(ESP_LOG_NONE)` |

SD 栈静默函数在 `app_main` 中作为第一条语句被调用，以便即使在调试版本中也能抑制 SD 驱动的内部噪声干扰串口监视器。

---

## 硬件配置汇总

| 外设 | 接口 | 说明 |
|------------|-----------|-------|
| ST7796 显示屏 | SPI（`TFT_HOST`） | 320×480 竖屏，RGB565，SPI DMA 分块传输 |
| 显示屏 DC | GPIO `TFT_DC` | 数据/命令选择 |
| 显示屏 RST | GPIO `TFT_RST` | 低电平有效，10 ms 脉冲，随后 120 ms 休眠 |
| 显示屏 CS | GPIO `TFT_CS` | SPI 片选 |
| 显示屏背光 | GPIO `TFT_LED` | 高电平有效；在 `st7796_init` 期间关闭，`gfx_init` 之后开启 |
| GT911 触摸 | I2C（`TOUCH_I2C_PORT_IDX`） | SDA = `TOUCH_I2C_SDA_PIN`，SCL = `TOUCH_I2C_SCL_PIN` |
| GT911 RST | GPIO `TOUCH_RST_PIN` | 触摸控制器复位 |
| GT911 INT | GPIO `TOUCH_IRQ_PIN` | 中断线（在工厂应用中采用轮询，无 ISR） |
| 实体按键 | `GPIO_NUM_NC` | 未焊接 —— `buttons_init` 跳过 GPIO 配置，`button_wait_press` 返回 `BTN_NONE` |
| 旋转编码器 | `GPIO_NUM_NC` | 未焊接 —— `encoder_init` 提前返回，`encoder_read` 返回 `0` |
| 蜂鸣器 | `GPIO_NUM_NC` | 未焊接 —— `buzzer_beep_short` 为空操作 |
| 快照触发 | GPIO0 | 仅在编译时启用 `ENABLE_SNAPSHOT` 时可用 |
| SD 卡 | SPI 或 SDIO | 通过 `sdcard_mount()` / `sdcard_unmount()` |

---

## SD 卡文件约定

| 路径 | 用途 | 成功后 | 失败后 |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | 待刷写的固件镜像 | 重命名 → `esp3dfw.ok` | 重命名 → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | 上一次固件刷写成功的记录 | — | — |
| `/sdcard/esp3dfw.bad` | 上一次固件刷写失败的记录 | — | — |
| `/sdcard/ui_resources.bin` | 待刷写的 UI 资源镜像 | 重命名 → `ui_resources.ok` | 重命名 → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | 上一次资源刷写成功的记录 | — | — |
| `/sdcard/ui_resources.bad` | 上一次资源刷写失败的记录 | — | — |
| `/sdcard/snap###.raw` | 屏幕快照（可选，`ENABLE_SNAPSHOT`） | — | — |

`probe_sd_files()` 会挂载 SD 卡，检查 `esp3dfw.bin` 和 `ui_resources.bin` 是否存在，然后卸载。它在启动时以及任何一次刷写失败之后被调用，用于刷新菜单头部的 `FW`/`RES` 指示徽标。

---

## 与其他开发板工厂应用的对比

该模块在架构上与参考实现 [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) 完全相同。开发板特有的差异仅限于：

| 方面 | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| 显示驱动 | ST7796 SPI | ILI9341 SPI |
| 屏幕分辨率 | 320 × 480 | 240 × 320 |
| 触摸控制器 | GT911（I2C，电容式） | XPT2046（SPI，电阻式） |
| 实体按键 | 无（`GPIO_NUM_NC`） | 3× GPIO（已焊接） |
| 旋转编码器 | 无（`GPIO_NUM_NC`） | 正交 PCNT 编码器（已焊接） |
| 蜂鸣器 | 无（`GPIO_NUM_NC`） | GPIO PWM 蜂鸣器（已焊接） |
| Bootloader 钩子 | 未使用（仅软件入口） | 启动时的 `is_button_pressed` |
| 字体尺寸 | 11 × 21 px（×4/3 缩放） | 8 × 16 px（参考） |
| UI 布局缩放 | 相对参考实现 ×4/3 | 参考实现 |
| 自定义 bootloader | 不存在 | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## 相关文档

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — 父模块：完整的工厂应用、所有同级模块、构建脚本
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — GFX API 与 ST7796 SPI 驱动
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — GT911 触摸、按键（空操作）、编码器（空操作）、蜂鸣器（空操作）
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — SD 卡挂载/卸载
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — 主机端刷写工具与 raw→PNG 转换器
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — 主固件使用的开发板支持包（BSP）
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — 本模块所依据的参考实现
- [`factory_logging`](factory_logging.md) — 工厂应用共用的日志约定
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — 各开发板共用的 OTA 数据备份/恢复设计
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — 基于 SD 卡的固件与资源刷写模式
