---
title: "工厂菜单系统"
---

# 工厂菜单系统

`factory_menu_system` 模块实现了交互式恢复菜单，当开发板进入恢复模式时由工厂应用程序显示。它是一个**轻量级、不依赖 LVGL 的界面**，直接构建在 `gfx` 基础绘图层之上——刻意保持极简，以便能在工厂分区的受限内存环境中运行：该环境没有 LVGL，没有主固件带来的 FreeRTOS 调度器开销，并且即使主固件已损坏也必须可靠启动。

该模块负责渲染可滚动的恢复操作列表，接受来自物理按键、旋转编码器或触摸屏的导航输入，并将确认的选择路由到更新操作层。

> **上下文**：本模块位于 [工厂应用程序与引导程序](factory_app_entry.md) 的 `factory_core` / `factory_app_core` 子树中。输入事件在 [factory_input_dispatch](factory_input_dispatch.md) 中统一处理，刷写过程中的可视化进度反馈由 [factory_visual_feedback](factory_visual_feedback.md) 负责，而菜单选择所触发的操作则在 [factory_update_actions](factory_update_actions.md) 中实现。

---

## 架构概述

```mermaid
graph TD
    APP["app_main()\nfactory_app_entry"] -->|初始化硬件，然后调用| MENU_INIT["构建 menu_items[]\nprobe_sd_files()"]
    MENU_INIT --> DRAW["draw_menu()"]
    DRAW --> HEADER["draw_header()"]
    DRAW --> ITEMS["draw_menu_item() × N"]
    DRAW --> FOOTER["draw_footer_zone()"]
    DRAW --> HINTS["draw_button_hints()"]

    LOOP["主事件循环"] -->|编码器增量| MOVE["menu_move(±1)"]
    LOOP -->|按键按下| DISPATCH["dispatch_button()\n[factory_input_dispatch]"]
    LOOP -->|触摸点击| HIT["touch_hint_hit_test()"] --> DISPATCH

    DISPATCH -->|BTN_1| MOVE
    DISPATCH -->|BTN_2| MOVE2["menu_move(+1)"]
    DISPATCH -->|BTN_3| EXEC["execute_selected_action()\n[factory_update_actions]"]

    MOVE --> SELECT["menu_select(index)"]
    SELECT -->|重绘旧项 + 新项| ITEMS

    style APP fill:#2d4a6b,color:#fff
    style LOOP fill:#2d4a6b,color:#fff
    style EXEC fill:#5a3a6b,color:#fff
```

---

## 组件参考

### 数据结构 — `menu_item_t`

```c
typedef struct {
    const char    *label;   /* Display text (e.g. "Boot app0", "SD -> app0") */
    menu_action_t  action;  /* Enum: which operation to perform on confirm    */
    uint16_t       color;   /* RGB565 foreground color when NOT selected      */
} menu_item_t;
```

五种可能的 `menu_action_t` 取值，以及它们在运行时生成哪些菜单项：

| `menu_action_t`              | 标签（示例）          | 默认颜色 | 条件               |
|------------------------------|-----------------------|---------------|--------------------|
| `MENU_ACTION_BOOT_APP0`      | `"Boot app0"`         | WHITE         | 始终               |
| `MENU_ACTION_BOOT_APP1`      | `"Boot app1"`         | WHITE         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_APP0` | `"SD -> app0"`        | GREEN         | 始终               |
| `MENU_ACTION_SD_UPDATE_APP1` | `"SD -> app1"`        | GREEN         | `has_app1 == true` |
| `MENU_ACTION_SD_UPDATE_RES`  | `"SD -> resources"`   | CYAN          | 始终               |

最多 8 个菜单项（`MENU_MAX_ITEMS`）。菜单项在启动时于 `app_main` 中根据分区检测一次性构建，并在整个会话期间保持不变。

---

### 菜单状态

```c
static menu_item_t menu_items[MENU_MAX_ITEMS]; /* item array           */
static int menu_count    = 0;                  /* populated item count  */
static int menu_selected = 0;                  /* 0-based cursor index  */
```

这三者都是模块级静态变量——没有堆分配。这是有意为之：出厂应用针对最坏情况下的堆碎片进行设计（参见 [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)）。

---

### 导航函数

#### `menu_move(int direction)`

按 `direction` 步移动光标（通常为 ±1），并具有**回绕**特性：

```
new_index = (menu_selected + direction + menu_count) % menu_count
```

然后委托给 `menu_select()`。

**调用来源**：编码器增量事件（`enc > 0` → `menu_move(-1)` 表示顺时针=向上，`enc < 0` → `menu_move(+1)` 表示逆时针=向下）以及 `dispatch_button(BTN_1 / BTN_2)`。

#### `menu_select(int index)`

设置 `menu_selected = index`，然后：

1. 如果当前正在显示状态消息，则调用 `clear_status()`（避免导航后残留的消息让用户困惑）。
2. 重绘**旧**项（移除高亮）。
3. 重绘**新**项（带高亮）。

这种局部重绘策略避免了每次按键都进行全屏重绘，这一点很重要，因为 `gfx_flush()` 是同步的 SPI / I80 / RGB 传输。

---

### 渲染函数

```mermaid
graph LR
    DM["draw_menu()"] --> DH["draw_header()\n- 标题、版本、边框"]
    DM --> DI["活动分区标签\ndraw_sd_indicators()"]
    DM --> DItemLoop["draw_menu_item(i)\nfor i 从 0..menu_count"]
    DM --> DFZ["draw_footer_zone()\n- 状态或默认文本"]
    DM --> DBH["draw_button_hints()\n- 分隔符 + 3 个图标"]

    DBH --> DBA1["draw_button_hint_at(CX1, BTN_1)\n↑ 箭头，蓝色"]
    DBH --> DBA2["draw_button_hint_at(CX2, BTN_2)\n↓ 箭头，蓝色"]
    DBH --> DBA3["draw_button_hint_at(CX3, BTN_3)\n✓ 对勾，绿色"]

    DBA1 --> DC["draw_circle(cx, cy, r)\n- 中点算法"]
    DBA1 --> DAU["draw_up_arrow(cx, cy)"]
    DBA2 --> DC
    DBA2 --> DAD["draw_down_arrow(cx, cy)"]
    DBA3 --> DC
    DBA3 --> DCK["draw_check_mark(cx, cy)"]
```

#### `draw_header()`

将屏幕清为黑色，在整个画布四周绘制一圈双像素宽的白色边框，然后以青色居中显示标题 `"Recovery <VERSION>"`，其后是一条灰色的水平分隔线。

#### `draw_menu_item(int index)`

在 `y = MENU_START_Y + index * MENU_ITEM_H` 处渲染单行列表项。对于被选中的项，先绘制一个**双边框高亮框**（`MENU_HIGHLIGHT` = 深蓝色），然后以 `MENU_HIGHLIGHT_TXT`（亮蓝色）渲染标签。未选中的项使用 `menu_items[index].color`。

#### `draw_footer_zone()`

在按钮提示栏上方渲染状态/页脚区域。若已设置则显示 `last_status_msg`（使用 `last_status_color`），否则显示暗灰色的回退文本 `"Power off to cancel"`。

#### `show_status(const char *msg, uint16_t color)` / `clear_status()`

更新 `last_status_msg` 和 `last_status_color`，然后直接调用 `draw_footer_zone()`。`clear_status()` 将消息缓冲区清零，并以默认文本重新绘制页脚。

---

### 按钮提示栏

屏幕底部的横条显示三个可触摸的圆形图标，它们充当虚拟按钮，供没有实体按键的开发板使用。

```
┌──────────────────────────────────────────────────┐
│  ── gray separator line ──────────────────────── │
│                                                  │
│      ○         ○         ○                       │
│      ↑         ↓         ✓                       │
│   (blue)    (blue)    (green)                    │
│   BTN_1    BTN_2     BTN_3                       │
└──────────────────────────────────────────────────┘
```

**几何常量**（与开发板相关，参见[各开发板布局适配](#各开发板的布局适配)）：

| 常量               | 作用                                               |
|--------------------|----------------------------------------------------|
| `BTN_CIRCLE_R`     | 圆形半径（像素）                                   |
| `BTN_HINT_H`       | 提示条总高度（2·R + 9 像素内边距）                 |
| `BTN_HINT_BASE_Y`  | 提示条起始处的 Y 坐标                              |
| `BTN_HINT_CY`      | 三个圆形的共同 Y 中心                              |
| `BTN_HINT_CX1/2/3` | 三个圆形的 X 中心                                  |

#### `draw_button_hint_at(cx, cy, btn, color)`

使用 Bresenham 中点算法绘制两个同心圆轮廓（半径为 `R` 和 `R-1`，形成 2 像素厚的圆环），然后通过 `gfx` 层的水平扫描线调用叠加相应的图标 —— `draw_up_arrow()`、`draw_down_arrow()` 或 `draw_check_mark()`。

#### `draw_button_hint_pressed(btn)`

以 `BTN_PRESSED_COLOR`（紫色）重绘单个按钮图标，以提供即时的视觉按压反馈。调用方随后不久通过调用 `draw_button_hints()` 恢复正常颜色。

---

### 触摸命中检测 —— `touch_hint_hit_test(x, y)`

如果 `y < BTN_HINT_BASE_Y`，返回 `BTN_NONE`（点击位于菜单区域，而不是按钮条）。

对于按钮条内的点击，该函数判断命中的是三个虚拟按钮中的哪一个。**根据显示屏的形态，采用两种策略**：

**竖屏显示屏**（窄画布，例如 240×320、320×480）：

三个图标在整个宽度上均匀分布，因此屏幕被等分为三份：

```
x < SCREEN_WIDTH / 3             → BTN_1
SCREEN_WIDTH/3 ≤ x < 2W/3       → BTN_2
x ≥ 2W/3                          → BTN_3
```

**宽屏／横向旋转的显示屏**（例如 800×480 的玻璃旋转为 480×800 的逻辑画布）：

图标聚集在水平中心附近（`BTN_HINT_CX1/2/3` 都位于 `SCREEN_WIDTH/2` 附近），因此按三等分划分会把外侧的按钮映射到中间列。为此，列边界改用相邻图标中心之间的中点：

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2

x < boundary_1_2                  → BTN_1
boundary_1_2 ≤ x < boundary_2_3  → BTN_2
x ≥ boundary_2_3                  → BTN_3
```

这样在宽画布上既能给出宽裕、互不重叠的命中区域，又不会把图标映射错位。

---

## 数据与控制流

```mermaid
sequenceDiagram
    participant EL as 主循环
    participant Enc as 编码器
    participant Btn as 按键
    participant Tch as 触摸
    participant Menu as 菜单系统
    participant GFX as GFX 图层

    EL->>Enc: encoder_read()
    Enc-->>EL: delta
    alt delta != 0
        EL->>Menu: menu_move(dir)
        Menu->>Menu: menu_select(new_idx)
        Menu->>GFX: draw_menu_item(old)
        Menu->>GFX: draw_menu_item(new)
    end

    EL->>Btn: button_wait_press(100 ms)
    Btn-->>EL: button_id_t
    EL->>Menu: dispatch_button(btn)
    alt BTN_1 或 BTN_2
        Menu->>Menu: menu_move(dir)
    else BTN_3
        Menu->>Menu: execute_selected_action()
    end

    EL->>Tch: touch_read()
    Tch-->>EL: touch_point_t
    alt touch.pressed and not was_pressed
        EL->>Menu: touch_hint_hit_test(x, y)
        Menu-->>EL: virtual button_id_t
        EL->>GFX: draw_button_hint_pressed(vbtn)
        EL->>EL: buzzer_beep_short() 然后延时 80 毫秒
        EL->>GFX: draw_button_hints()
        EL->>Menu: dispatch_button(vbtn)
    end
```

---

## 各开发板的布局适配

所有布局常量都是各开发板 `Factory/main/main.c` 中的 `#define` 字面量，其尺寸按对应显示屏的逻辑画布设定。下表列出各开发板组的参考缩放值：

| 开发板                                                                                                          | 逻辑画布 | `FONT_W×H` | `MENU_ITEM_H` | `BTN_CIRCLE_R` | 命中测试策略 |
|------------------------------------------------------------------------------------------------------------------|----------------|------------|---------------|----------------|-------------------|
| `esp32_2432s028r`                                                                                                | 240×320        | 8×16       | 30            | 20             | 三等分            |
| `esp32_3248s035c`, `esp32_3248s035r`, `bzm_tft35_gt911`                                                         | 320×480        | 11×21      | 40            | 27             | 三等分            |
| `esp32s3_4827s043c`                                                                                              | 272×480 ¹      | 8×16       | 34            | 22             | 三等分            |
| `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7`, `hmi43v3`, `zx3d50ce02s_usrc_4832`, `pibot_pendant_v1_0` | 480×800 ²      | 12×24      | 34            | 30             | 中点              |

> ¹ 物理玻璃为 480×272 横屏；手持控制器外壳将其旋转 90° 安装，因此逻辑画布为 272×480 竖屏。  
> ² 具体宽度因面板而异（480 或 800），但本组内的字体与圆形尺寸计算方式是共用的。

`MENU_START_Y`（首项顶部）、`STATUS_Y`（页脚条顶部）以及分隔线的 Y 坐标遵循相同的缩放原则，因此无论显示尺寸如何，各区域的比例始终保持一致。

关于显示驱动的细节以及方向/旋转语义，请参见 [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 屏幕布局（示意图）

```
┌──────────────────────────────────────┐  ← double-pixel white border
│  Recovery v1.x.x                     │  ← draw_header() — title in CYAN
│ ────────────────────────────────── │  ← gray separator
│  Active: app0                        │  ← active OTA label in YELLOW
│  SD: FW RES                          │  ← draw_sd_indicators() in GREEN/CYAN
│ ────────────────────────────────── │  ← gray separator
│  ▌Boot app0                ▌         │  ← selected — highlight box + bright text
│   Boot app1                          │  ← unselected — COLOR_WHITE
│   SD -> app0                         │  ← COLOR_GREEN
│   SD -> app1                         │  ← COLOR_GREEN (if has_app1)
│   SD -> resources                    │  ← COLOR_CYAN
│                                      │
│ ────────────────────────────────── │  ← gray separator
│  Power off to cancel                 │  ← draw_footer_zone() — dim gray default
│ ────────────────────────────────── │  ← BTN_HINT_BASE_Y separator
│      ○         ○         ○           │
│      ↑         ↓         ✓           │
└──────────────────────────────────────┘
```

## 配色方案

| 标记                 | 大致 RGB 值                | 用途                                |
|----------------------|-----------------------------|--------------------------------------|
| `MENU_HIGHLIGHT`     | `GFX_RGB565(0,80,160)`      | 选中项背景框                        |
| `MENU_HIGHLIGHT_TXT` | `GFX_RGB565(80,160,255)`    | 选中项文本                          |
| `BTN_NAV_COLOR`      | `GFX_RGB565(100,160,255)`   | 上/下按钮圆圈（蓝色）               |
| `BTN_OK_COLOR`       | `GFX_RGB565(100,220,100)`   | OK 按钮圆圈（绿色）                 |
| `BTN_PRESSED_COLOR`  | `GFX_RGB565(180,80,220)`    | 按下时的任意按钮（紫色）            |
| `COLOR_CYAN`         | system                      | 标题、"SD:" 有资源标记              |
| `COLOR_GREEN`        | system                      | SD 固件更新项、成功                 |
| `COLOR_RED`          | system                      | 错误状态消息                        |
| `COLOR_YELLOW`       | system                      | 活动分区信息标签                    |
| `COLOR_DARKGRAY`     | system                      | SD 前缀标签、默认页脚文本           |

---

## 依赖项

```mermaid
graph LR
    FMS["factory 菜单系统"] --> GFX["factory_graphics\n(gfx.c)"]
    FMS --> FID["factory_input_dispatch\n(dispatch_button,\ntouch_hint_hit_test)"]
    FMS --> FVF["factory_visual_feedback\n(draw_flashing_screen,\ndraw_progress, draw_result)"]
    FMS --> FUA["factory_update_actions\n(execute_selected_action)"]
    FMS --> FSD["factory_sdcard\n(probe_sd_files)"]

    FAE["factory_app_entry\n(app_main)"] --> FMS

    GFX --> LCD["factory_lcd_drivers\n(board LCD init)"]
    FID --> FBTN["factory 按键"]
    FID --> FTCH["factory 触摸"]
    FID --> FENC["factory 编码器"]
    FID --> FBUZ["factory 蜂鸣器"]
```

| 依赖项                                            | 使用内容                                                                       |
|-----------------------------------------------------|--------------------------------------------------------------------------------|
| [factory_graphics](factory_graphics.md)             | 全部像素输出：`gfx_clear`, `gfx_rect`, `gfx_fill_rect`, `gfx_hline`, `gfx_draw_string` |
| [factory_input_dispatch](factory_input_dispatch.md) | `dispatch_button()`，将物理 BTN / 编码器 / 触摸统一路由                          |
| [factory_visual_feedback](factory_visual_feedback.md)| OTA 刷写期间的 `draw_flashing_screen()`、`draw_progress()`、`draw_result()`    |
| [factory_update_actions](factory_update_actions.md) | `execute_selected_action()`、`probe_sd_files()`、`boot_partition()`             |
| [factory_sdcard](factory_sdcard.md)                 | 由 `probe_sd_files()` 调用的 `sdcard_mount()` / `sdcard_unmount()`              |
| [factory_buttons](factory_buttons.md)               | `button_wait_press()` — 物理按键轮询                                            |
| [factory_touch](factory_touch.md)                   | `touch_read()` — 原始触摸点轮询                                                 |
| [factory_encoder](factory_encoder.md)               | `encoder_read()` — 旋转编码器增量                                               |
| [factory_buzzer](factory_buzzer.md)                 | `buzzer_beep_short()` — 虚拟按键点击时的触觉反馈                                |

---

## 在工厂应用中的集成

工厂菜单系统由 [factory_app_entry](factory_app_entry.md) 中的 `app_main()` 直接初始化并驱动：

```mermaid
flowchart TD
    START["app_main()"] --> RESTORE["restore_otadata_from_backup()"]
    RESTORE --> DISP["显示屏初始化 + gfx_init()"]
    DISP --> PERIPH["buttons_init()\nencoder_init()\ntouch_init()\nbuzzer_init()"]
    PERIPH --> DETECT["检测 has_app1\n（分区扫描）"]
    DETECT --> BUILD["构建 menu_items[]\n（3-5 项）"]
    BUILD --> PROBE["probe_sd_files()\nsd_has_fw / sd_has_res"]
    PROBE --> DRAW["draw_menu()  ← 菜单系统"]
    DRAW --> LOOP["事件循环\n（编码器 + 按键 + 触摸）"]
    LOOP -->|导航| MENU["menu_move() / menu_select()\n← 菜单系统"]
    LOOP -->|确认| ACTION["execute_selected_action()"]
    ACTION -->|启动动作| REBOOT["esp_restart()"]
    ACTION -->|烧写动作| FLASH["OTA flash sequence\n+ visual feedback"]
    FLASH --> REBOOT
```

`probe_sd_files()` 在启动时调用一次，用于填充 `sd_has_fw` / `sd_has_res`，随后由 `draw_sd_indicators()` 显示。在刷写失败之后会再次调用它，以便在重绘菜单之前更新 SD 指示器。

---

## 各开发板专属说明

### `esp32_2432s028r`

最简单的变体。没有物理按键，也没有旋转编码器（全部为 `GPIO_NUM_NC`）。所有导航只能通过触摸完成。触摸命中检测在 240×320 画布上使用竖屏三分策略。

### `esp32_3248s035r`

布局与 `esp32_3248s035c` 完全相同（同为 ST7796 SPI 面板，320×480）。在进入事件循环之前，为电阻式 XPT2046 触摸控制器增加了 `touch_calibrate()`。

### `esp32s3_8048_touch_lcd_7`

以竖屏方向安装的 7 英寸横屏大显示屏。它是唯一在启动时初始化 **CH422G IO 扩展器**的变体，以便在任何 SD 卡访问之前先拉起 `SD_CS` 引脚。使用基于中点的触摸命中检测。

---

## 移植说明

在添加新的开发板变体时：

1. **复制**最接近的现有开发板的 `Factory/main/main.c` 作为起点。
2. **重新计算布局常量**（`MENU_START_Y`、`MENU_ITEM_H`、`FONT_WIDTH`、`FONT_HEIGHT`、`BTN_CIRCLE_R`、`BTN_HINT_H`、`STATUS_Y`），依据目标逻辑画布尺寸。竖屏开发板共用 240×320 或 320×480 的参考值；宽屏横屏旋转的开发板共用 `r=30` 那一组。
3. **确认命中检测策略**：如果 `BTN_HINT_CX1` 不接近 `SCREEN_WIDTH/3`，则使用中点算法——即对于图标聚集在中心附近的宽画布。
4. 如果分区表布局不同，则**重新计算 `OTADATA_BACKUP_OFFSET`**。该值必须与主固件中的 `esp444.cpp` 完全一致（参见每个开发板 `main.c` 中的注释）。
5. 在工厂模式的 `sdkconfig` 中**设置 `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`**。这是直接写入第一个分区之前的原始 flash 区域所必需的。

关于显示驱动配置和方向映射，请参见 [display_drivers](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。  
关于完整的工厂应用入口和启动流程，请参见 [factory_app_entry](factory_app_entry.md)。
