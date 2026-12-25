---
title: "工厂应用核心 — 工厂菜单系统"
---

# 工厂应用核心 — 工厂菜单系统

## 简介

**工厂菜单系统**是恢复分区中核心的交互式 UI 引擎。它在裸机屏幕上渲染一个可滚动、
可通过触摸导航的菜单（不使用 LVGL，也不使用 RTOS UI 层），接受来自物理按键、
旋转编码器以及虚拟触摸屏按钮的输入，并在某个操作正在执行时提供视觉反馈。

该模块运行在工厂应用分区内，可通过自定义 bootloader 钩子（PiBot 手持控制器）
进入，也可通过主固件的 `[ESP444]FACTORY` 软件触发进入（所有其他开发板）。
它完全自包含：没有 FreeRTOS 任务同步，没有事件循环 —— 只有一个轮询式的
`while(1)`，在单个线程中驱动显示、输入与操作。

---

## 模块在工厂应用中的位置

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA["factory_app"]
    FAB --> FAC["factory_app_core ◀ 此集群"]
    FAB --> FHW["factory_hardware_drivers"]
    FAB --> FGR["factory_graphics (gfx.c)"]
    FAB --> FSD["factory_sdcard"]

    FAC --> ENTRY["factory_app_core_factory_app_entry\n(app_main)"]
    FAC --> MENU["factory_app_core_factory_menu_system\n★ 本模块"]
    FAC --> UPD["factory_app_core_factory_update_actions"]
    FAC --> VFB["factory_app_core_factory_visual_feedback"]
    FAC --> SNAP["factory_app_core_factory_snapshot"]
    FAC --> INP["factory_app_core_factory_input_dispatch"]
```

> **另请参阅：**
> - [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md) — 菜单启动前的硬件初始化流程
> - [`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) — 由菜单调用的 OTA 刷写与分区切换逻辑
> - [`factory_app_core_factory_visual_feedback.md`](factory_graphics.md) — 刷写过程中显示的进度条与结果覆盖层
> - [`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md) — `dispatch_button()` 与 `touch_hint_hit_test()` 统一输入路由
> - [`Factory_Application_&_Bootloader_factory_graphics.md`](factory_graphics.md) — 所有绘图函数使用的 `gfx_*` 图元层

---

## 实现此模块的开发板

菜单系统逻辑在**所有开发板上完全相同**；只有布局常量会根据各屏幕的分辨率和字号
进行调整。

| 开发板 | 逻辑画布 | 字体（宽×高） | 圆形半径 R | 触摸列 |
|---|---|---|---|---|
| `pibot_pendant_v1_0` | 240×320 竖屏 | 8×16 | 20 px | 屏幕 ÷ 3 |
| `esp32s3_bzm_tft35_gt911` | 320×480 竖屏 | 11×21 | 27 px | 屏幕 ÷ 3 |
| `esp32s3_8048s070c` | 800×480 → 272×480¹ | 12×24 | 30 px | 中点² |
| `esp32s3_hmi43v3` | 800×480 → 272×480¹ | 12×24 | 30 px | 中点² |
| `esp32s3_zx3d50ce02s_usrc_4832` | 480×320 横屏 | 8×16 | 22 px | 中点² |

¹ 物理玻璃为 480×272 横屏；手持控制器外壳将其旋转 90° 安装，因此 LVGL/gfx 逻辑画布
  为 272×480 竖屏——与 bzm 开发板的拓扑相同。

² 在宽横屏画布上，三个按键提示圆圈聚集在水平中心附近。若按 `SCREEN_WIDTH / 3`
  划分，BTN_1 和 BTN_3 会落到错误的（中间）列。这些开发板改用相邻圆圈中心之间的
  中点作为列边界。

---

## 架构概述

```mermaid
graph LR
    subgraph 菜单数据模型
        MIT["menu_item_t\nlabel · action · color"]
        ITEMS["menu_items[MENU_MAX_ITEMS]"]
        IDX["menu_selected\nmenu_count"]
        MIT --> ITEMS
        IDX --> ITEMS
    end

    subgraph "Navigation"
        MV["menu_move(direction)\n±1, wraps"]
        MS["menu_select(index)\nclears status\nredraws old+new"]
        MV --> MS
    end

    subgraph 完全重绘
        DM["draw_menu()"]
        DH["draw_header()"]
        DMI["draw_menu_item(i)"]
        DSD["draw_sd_indicators()"]
        DFZ["draw_footer_zone()"]
        DBH["draw_button_hints()"]
        DM --> DH
        DM --> DMI
        DM --> DSD
        DM --> DFZ
        DM --> DBH
    end

    subgraph "Status"
        SS["show_status(msg, color)"]
        CS["clear_status()"]
        SS --> DFZ
        CS --> DFZ
    end

    subgraph 按键提示
        DBA["draw_button_hint_at(cx,cy,btn,color)"]
        DBP["draw_button_hint_pressed(btn)"]
        DC["draw_circle()"]
        DUA["draw_up_arrow()"]
        DDA["draw_down_arrow()"]
        DCK["draw_check_mark()"]
        DBH --> DBA
        DBP --> DBA
        DBA --> DC
        DBA --> DUA
        DBA --> DDA
        DBA --> DCK
    end

    subgraph "Input (来自 factory_input_dispatch)"
        DB["dispatch_button(btn)"]
        DB --> MV
    end

    MS --> DMI
    ITEMS --> DM
    IDX --> MS
```

---

## 屏幕结构解析

每块开发板都渲染相同的逻辑屏幕结构。下面的像素值以 PiBot 手持控制器
（240×320）为参考；其他开发板按比例缩放。

```
┌──────────────────────────────────────┐  y=0
│  ╔══════════════════════════════════╗│  double-border outline
│  ║  Recovery v1.x.y (cyan)         ║│  y≈10–13  draw_header()
│  ╚══════════════════════════════════╝│
│  ─────────────────────────── (gray) │  y≈30–40  separator
│  Active: app0 (yellow)              │  y≈40–53  OTA label
│  SD: FW RES (green/cyan)            │  y≈61–81  SD indicators
│  ─────────────────────────── (gray) │  y≈78–104 separator
│                                     │
│ ┌ menu item 0 (highlight box) ──── ┐│  MENU_START_Y
│ │  Boot app0 ◀ selected (bright)  ││  MENU_ITEM_H per row
│ └────────────────────────────────── ┘│
│   SD -> app0 (green)                │  draw_menu_item()
│   SD -> app1 (green)                │
│   SD -> resources (cyan)            │
│                                     │
│  ─────────────────────────── (gray) │  STATUS_Y - 5
│  Power off to cancel (dark gray)    │  STATUS_Y  draw_footer_zone()
│  ─────────────────────────── (gray) │  BTN_HINT_BASE_Y - 1
│                                     │
│   ╭───╮      ╭───╮      ╭───╮      │  draw_button_hints()
│   │ ↑ │(blu) │ ↓ │(blu) │ ✓ │(grn) │  BTN_HINT_CY
│   ╰───╯      ╰───╯      ╰───╯      │
└──────────────────────────────────────┘  y=SCREEN_HEIGHT
```

---

## 数据结构

### `menu_item_t`

在每块开发板的 `main.c` 中定义完全相同：

```c
typedef struct {
    const char *label;    /* Display string (e.g. "Boot app0", "SD -> app0") */
    menu_action_t action; /* Which action execute_selected_action() will run  */
    uint16_t color;       /* RGB565 text color when the item is NOT selected  */
} menu_item_t;
```

### `menu_action_t`（枚举）

```c
typedef enum {
    MENU_ACTION_BOOT_APP0,        /* esp_ota_set_boot_partition("app0") + restart  */
    MENU_ACTION_BOOT_APP1,        /* same for "app1" (only on 8 MB boards)          */
    MENU_ACTION_SD_UPDATE_APP0,   /* OTA flash esp3dfw.bin → app0                  */
    MENU_ACTION_SD_UPDATE_APP1,   /* OTA flash esp3dfw.bin → app1                  */
    MENU_ACTION_SD_UPDATE_RES,    /* Raw-write ui_resources.bin → ui_resources part */
} menu_action_t;
```

### 全局菜单状态（文件内静态）

| 变量 | 类型 | 用途 |
|---|---|---|
| `menu_items[]` | `menu_item_t[MENU_MAX_ITEMS]` | 由 `app_main` 在启动时填充 |
| `menu_count` | `int` | 有效条目数量（取决于分区 / SD，为 2–5） |
| `menu_selected` | `int` | 当前高亮项的索引 |
| `last_status_msg[]` | `char[40]` | 供 `draw_footer_zone` 使用的持久状态字符串 |
| `last_status_color` | `uint16_t` | 与 `last_status_msg` 配对的 RGB565 颜色 |

---

## 布局常量（各开发板专用）

每块开发板的 `main.c` 都定义自己的一组布局常量。这些是各开发板实现之间
唯一的差异。

| 常量 | 用途 | pibot（240 px） | bzm（320 px） | hmi/070c（272 px） | zx3d（480 px） |
|---|---|---|---|---|---|
| `MENU_START_Y` | 第一个菜单项的 Y 坐标 | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 行高（px） | 30 | 40 | 34 | 34 |
| `MENU_PAD_X` | 左/右内边距 | 15 | 20 | 20 | 20 |
| `FONT_WIDTH` | 每字符像素数 | 8 | 11 | 12 | 8 |
| `FONT_HEIGHT` | 每行像素数 | 16 | 21 | 24 | 16 |
| `BTN_CIRCLE_R` | 圆形图标半径 | 20 | 27 | 30 | 22 |
| `BTN_HINT_H` | 提示栏总高度 | 49 | 63 | 69 | 53 |
| `BTN_HINT_CX1/2/3` | 图标 X 中心 | 距中心 ±75 | ±100 | ±100 | ±100 |

> `STATUS_Y = SCREEN_HEIGHT - <margin> - BTN_HINT_H`  
> `BTN_HINT_H = 2 * BTN_CIRCLE_R + 9`（分隔线 + 内边距 + 直径 + 内边距 + 边框）

### 调色板（所有开发板相同）

| 常量 | RGB565 值 | 用途 |
|---|---|---|
| `MENU_HIGHLIGHT` | `RGB(0, 80, 160)` 深蓝色 | 选中项的背景框 |
| `MENU_HIGHLIGHT_TXT` | `RGB(80, 160, 255)` 亮蓝色 | 选中项的标签文字 |
| `BTN_NAV_COLOR` | `RGB(100, 160, 255)` 蓝色 | 上 / 下按钮提示圆圈 |
| `BTN_OK_COLOR` | `RGB(100, 220, 100)` 绿色 | OK / 选择按钮提示圆圈 |
| `BTN_PRESSED_COLOR` | `RGB(180, 80, 220)` 紫色 | 触摸按下的视觉反馈 |

---

## 函数参考

### 导航

#### `menu_select(int index)`

将 `menu_selected` 设为 `index`，清除任何待处理的状态消息，并执行
**局部重绘** —— 只重绘之前选中的行和新选中的行。这样避免了每次按键
都进行全屏刷新。

```
menu_select(index)
  ├── clear_status()        if a status message is pending
  ├── draw_menu_item(old)   repaint the deselected row
  └── draw_menu_item(new)   repaint the newly selected row
```

#### `menu_move(int direction)`

将选择项移动 `+1`（向下）或 `-1`（向上），并在列表边界处循环回绕。

```c
target = menu_selected + direction;
if (target < 0)             target = menu_count - 1;   /* wrap to bottom */
if (target >= menu_count)   target = 0;                /* wrap to top    */
menu_select(target);
```

---

### 渲染

#### `draw_menu()`

全屏重绘。在启动时、刷写操作失败后，以及快照系统捕获原始截图时调用。

```
draw_menu()
  ├── draw_header()              clear + title + top separator
  ├── gfx_draw_string(…)        "Active: <ota_label>" in yellow
  ├── draw_sd_indicators()      "SD: FW RES" availability badges
  ├── gfx_hline(…)              section separator
  ├── draw_menu_item(0..N-1)    all visible items
  ├── gfx_hline(…)              footer separator
  ├── draw_footer_zone()        status message or "Power off to cancel"
  └── draw_button_hints()       virtual button icon bar
```

#### `draw_header()`

1. `gfx_clear(COLOR_BLACK)` — 全屏清除
2. 两次 `gfx_rect()` 调用 — 装饰性的白色双线边框轮廓
3. `gfx_draw_string()` — 以青色居中显示 "Recovery `VERSION_BOOTLOADER`"
4. `gfx_hline()` — 标题下方的灰色水平分隔线

#### `draw_menu_item(int index)`

重绘单行。被选中的项会获得双线边框高亮框（`MENU_HIGHLIGHT`）和亮色文字（`MENU_HIGHLIGHT_TXT`）；未选中的项使用该项自身的 `.color` 字段。

```
draw_menu_item(index)
  ├── gfx_fill_rect(…)     clear the row background
  ├── if selected:
  │   ├── gfx_rect(…)      outer highlight border (MENU_HIGHLIGHT)
  │   └── gfx_rect(…)      inner highlight border, 1 px inset
  └── gfx_draw_string(…)   label text (MENU_HIGHLIGHT_TXT or item.color)
```

#### `draw_sd_indicators()`

读取文件静态标志 `sd_has_fw` 和 `sd_has_res`（由
[`factory_app_core_factory_update_actions.md`](factory_update_actions_dispatch.md) 中的
`probe_sd_files()` 设置），并在标题区域内右对齐渲染 "FW"（绿色）和/或 "RES"（青色）标签。

#### `draw_footer_zone()`

渲染以下内容之一：
- 当已设置状态时，以 `last_status_color` 显示当前的 `last_status_msg`；或
- 当没有活动状态时，显示默认的暗化提示 "Power off to cancel"。

该函数既由 `show_status()` / `clear_status()` 调用以进行即时更新，**也**由
`draw_menu()` 在完全重绘时调用，因此状态行始终保持一致。

### 状态管理

#### `show_status(const char *msg, uint16_t color)`

将 `msg` 和 `color` 存入文件静态缓冲区，然后立即调用
`draw_footer_zone()`。更新操作使用它来报告进度或错误，而不会
触发整屏重绘。

#### `clear_status()`

将 `last_status_msg[0]` 清零并重绘底部区域。当用户在错误信息出现后移动
光标时，`menu_select()` 会自动调用它。

---

### 按钮提示绘制

按钮提示栏是屏幕底部的横条。它始终显示三个圆形
图标：**↑**（BTN_1，蓝色）、**↓**（BTN_2，蓝色）、**✓**（BTN_3，绿色）。

#### `draw_button_hints()`

在 `BTN_HINT_BASE_Y` 处绘制分隔线，然后为三个固定位置
（`BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`）分别调用
`draw_button_hint_at()`。

#### `draw_button_hint_at(int cx, int cy, button_id_t btn, uint16_t color)`

绘制一个完整的图标：
1. 在半径 R 和 R-1 处绘制两个同心圆 —— 双线描边轮廓
2. 分派到 `draw_up_arrow`、`draw_down_arrow` 或 `draw_check_mark`

所有图元都使用 `gfx_hline()` 调用，坐标按开发板的 `BTN_CIRCLE_R`
精确缩放到像素级。坐标表是针对每个开发板变体手工调校的
（相对于 pibot r=20 基准有不同的缩放系数）。

#### `draw_button_hint_pressed(button_id_t btn)`

在按下瞬间将单个提示重新着色为 `BTN_PRESSED_COLOR`（紫色）。
调用方在短暂延时后用 `draw_button_hints()` 恢复正常颜色：

```
touch press detected
  ├── draw_button_hint_pressed(vbtn)   violet flash (instant)
  ├── buzzer_beep_short()              audible click
  ├── vTaskDelay(80 ms)               hold feedback visible
  ├── draw_button_hints()             restore blue/green colors
  └── dispatch_button(vbtn)           execute the action
```

---

### 图标图元

三个图标函数都接受 `(cx, cy)` 作为外接圆的**圆心**。

#### `draw_up_arrow(int cx, int cy, uint16_t color)`

逐像素绘制的向上箭头：一个 7 行的箭头头部（从尖端向下逐渐变宽）位于一个 10 行的
箭杆上方。坐标以 r=20 的 pibot 参考值为基准，按 ×4/3（bzm）或 ×1.5（hmi / 070c）
进行缩放。

#### `draw_down_arrow(int cx, int cy, uint16_t color)`

向上箭头的镜像：10 行箭杆在上，7 行箭头头部向下收窄至尖端。

#### `draw_check_mark(int cx, int cy, uint16_t color)`

双臂对勾（✓）：一条较短的左臂向右下延伸到顶点，加上一条较长的右臂向右上延伸。
以 3–4 px 厚的水平扫描线绘制，并在顶点处加一行连接行，以保证视觉上的连续性。

#### `draw_circle(int cx, int cy, int r, uint16_t color)`

标准的正中点画圆算法——利用 8 方向八分圆对称性绘制单像素扫描线。每个按钮提示
调用两次（半径 R 和 R-1），以生成两像素宽的轮廓。

---

## 触摸命中检测

`touch_hint_hit_test(int x, int y)`（定义于
[`factory_app_core_factory_input_dispatch.md`](factory_menu_system.md)）
将原始触摸坐标转换为 `button_id_t`。对于位于 `BTN_HINT_BASE_Y` 之上的任何触摸，
它都返回 `BTN_NONE`。

根据画布几何形状，会采用两种列边界策略：

### 屏幕三分策略（竖屏开发板：pibot、bzm）

```c
int col_w = SCREEN_WIDTH / 3;
if (x < col_w)       return BTN_1;
if (x < 2 * col_w)   return BTN_2;
return BTN_3;
```

当图标在整个屏幕宽度上均匀分布时，此方法可正常工作。

### 中点策略（宽屏横向开发板：hmi、070c、zx3d）

```c
int b12 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
int b23 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
if (x < b12)   return BTN_1;
if (x < b23)   return BTN_2;
return BTN_3;
```

之所以必须如此，是因为在宽度为 480–800 px 的画布上，三个图标聚集在水平中心附近（±100 px）。若按屏幕三等分划分，BTN_1 和 BTN_3 会被映射到狭窄的中间区域。

---

## 数据流：主事件循环

```mermaid
sequenceDiagram
    participant Main as app_main 循环
    participant ENC as encoder_read()
    participant BTN as button_wait_press()
    participant TCH as touch_read()
    participant MENU as 菜单系统
    participant ACT as factory_update_actions

    Main->>ENC: 轮询（非阻塞）
    alt 顺时针旋转
        ENC-->>Main: +1
        Main->>MENU: menu_move(-1)  [上]
    else 逆时针旋转
        ENC-->>Main: -1
        Main->>MENU: menu_move(+1)  [下]
    end

    Main->>BTN: button_wait_press(100 ms timeout)
    alt 按下物理按键
        BTN-->>Main: BTN_1 / BTN_2 / BTN_3
        Main->>MENU: dispatch_button(btn)
    end

    Main->>TCH: touch_read()（非阻塞）
    alt 新的触摸按下事件
        TCH-->>Main: touch_point_t {x, y, pressed=true}
        Main->>MENU: touch_hint_hit_test(x, y)
        alt 触摸位置在按钮栏内
            MENU-->>Main: BTN_1 / BTN_2 / BTN_3
            Main->>MENU: draw_button_hint_pressed()
            Main->>Main: vTaskDelay(80 ms)
            Main->>MENU: draw_button_hints()
            Main->>MENU: dispatch_button(vbtn)
        end
    end

    MENU->>ACT: execute_selected_action()
    ACT-->>MENU: show_status() 或 draw_menu()
```

---

## 组件交互图

```mermaid
graph LR
    subgraph "factory_menu_system"
        MENU["draw_menu()\ndraw_menu_item()\nmenu_move()\nmenu_select()\nshow_status()\nclear_status()"]
        BTNH["draw_button_hints()\ndraw_button_hint_at()\ndraw_button_hint_pressed()"]
        ICONS["draw_up_arrow()\ndraw_down_arrow()\ndraw_check_mark()\ndraw_circle()"]
        BTNH --> ICONS
    end

    subgraph "factory_graphics"
        GFX["gfx_clear()\ngfx_draw_string()\ngfx_fill_rect()\ngfx_rect()\ngfx_hline()"]
    end

    subgraph "factory_input_dispatch"
        DISP["dispatch_button()\ntouch_hint_hit_test()"]
    end

    subgraph "factory_update_actions"
        UPD["execute_selected_action()\naction_boot_partition()\naction_sd_update()\naction_sd_update_res()\nprobe_sd_files()"]
    end

    subgraph "factory_visual_feedback"
        VFB["draw_flashing_screen()\ndraw_progress()\ndraw_result()"]
    end

    subgraph "factory_snapshot"
        SNAP["snapshot_take()\nsnapshot_check()"]
    end

    MENU -- gfx_* 图元 --> GFX
    BTNH -- gfx_hline --> GFX
    ICONS -- gfx_hline --> GFX
    DISP -- "menu_move()\nexecute_selected_action()" --> MENU
    UPD -- "show_status()\ndraw_menu() 失败时" --> MENU
    UPD -- "sd_has_fw / sd_has_res 标志" --> MENU
    SNAP -- "snapshot_take() 内部的 draw_menu()" --> MENU
    UPD --> VFB
```

---

## 启动顺序：菜单构建

`app_main()`（见 [`factory_app_core_factory_app_entry.md`](factory_app_core_factory_app_entry.md)）
会先初始化硬件，然后根据可用分区动态构建菜单：

```mermaid
flowchart TD
    A["restore_otadata_from_backup()"]
    B["hardware init\n(display · buttons · encoder · touch · buzzer)"]
    C{"app1 partition\npresent?"}
    D["menu_items:\n+ Boot app0 (white)"]
    E["+ 启动 app1（白色）"]
    F["+ SD → app1（绿色）"]
    G["+ SD → app0（绿色）"]
    H["+ SD → resources (cyan)\nalways last"]
    I["probe_sd_files()\nsets sd_has_fw / sd_has_res"]
    J["draw_menu()  ← 初始完整渲染"]
    K["进入主轮询循环"]

    A --> B --> C
    C -- 是 --> D --> E --> G --> F --> H --> I --> J --> K
    C -- 否  --> D --> G --> H --> I --> J --> K
```

菜单项颜色可以一目了然地传达每个操作的风险等级：

| 颜色 | 含义 |
|---|---|
| **白色** | 启动分区 —— 安全，不会写入 Flash |
| **绿色** | 从 SD 卡刷写固件 —— 替换 app 分区 |
| **青色** | 从 SD 卡刷写资源 —— 替换 `ui_resources` 分区 |

---

## 快照集成

当编译时启用 `ENABLE_SNAPSHOT` 时，`snapshot_take()`（参见
[`factory_app_core_factory_snapshot.md`](factory_sdcard.md)）
会通过 `draw_menu()` 或刷写界面函数对触发一次全屏重绘。
由于所有绘制都使用相同的 `gfx_*` 图元，快照文件能够精确捕获屏幕上的内容，
包括当前的选中高亮和状态信息。

```mermaid
sequenceDiagram
    participant GPIO as GPIO0（BOOT 按键）
    participant SNAP as factory_snapshot
    participant MENU as 菜单系统
    participant GFX as factory_graphics
    participant LCD as LCD 面板
    participant FILE as sdcard snap.raw

    GPIO->>SNAP: 低电平（去抖 50 毫秒）
    SNAP->>GFX: gfx_snapshot_begin(filepath)
    Note over GFX: 打开 FILE 并拦截所有 gfx_* 调用
    SNAP->>MENU: draw_menu()
    MENU->>GFX: gfx_clear / gfx_draw_string / gfx_hline
    GFX->>FILE: 写入原始 RGB565 像素
    GFX->>LCD: 发送到面板（正常显示路径）
    SNAP->>GFX: gfx_snapshot_end()
    Note over GFX: 关闭 FILE 并恢复正常模式
```

每个开发板的 `Factory/tools/raw2png/` 中的 `snap2png.py` 工具会把 `.raw`
文件转换为可查看的 PNG 图片。

---

## 错误处理与恢复

| 场景 | 菜单系统的响应 |
|---|---|
| 更新操作调用 `show_status("…", COLOR_RED)` | 页脚以红色重绘；下一次光标移动时通过 `clear_status()` 自动清除 |
| 刷写操作失败 | `draw_menu()` 全量重绘 + `show_status("FAILED! …", COLOR_RED)` |
| `app_main` 中显示屏初始化失败 | `abort()` —— 菜单永不启动 |
| 启动时没有 SD 卡 | `probe_sd_files()` 使 `sd_has_fw/res = false`；SD 行不显示任何内容 |
| 启动后拔出 SD 卡 | 更新操作通过 `show_status()` 报告 `"No SD card!"` |
| 未找到目标分区 | 更新操作通过 `show_status()` 报告 `"Partition not found!"` |

页脚状态行是更新操作与菜单之间唯一的反馈通道。每条失败路径最终都会调用
`draw_menu()`，恢复为干净、可交互的状态，为下一次用户操作做好准备。

---

## 关键设计决策

1. **不使用 LVGL / 不使用 RTOS 任务** —— 工厂应用是一个特权恢复工具，
   即使主固件损坏也必须能工作。它直接使用底层 `gfx_*` 层，并把所有工作
   放在单个 FreeRTOS 任务中运行。

2. **导航时局部重绘** —— `menu_select()` 只重绘受影响的两行。完整的
   `draw_menu()` 仅保留给初始化、操作后的恢复以及快照采集，从而在较慢的
   SPI 屏幕上保持界面响应。

3. **统一的输入路径** —— `dispatch_button()` 同时接受物理按键 ID 和由
   `touch_hint_hit_test()` 解析出的虚拟按键 ID。无论输入来源如何（物理按键、
   编码器还是触摸），响应都完全相同。

4. **通过常量而非 `#ifdef` 实现开发板可移植性** —— 整套菜单逻辑按开发板
   分别复制，只有布局常量块不同。这使得各开发板特有的布局问题极易定位，
   并避免了绘图函数内部复杂的条件编译。

5. **触摸命中区域大于绘制的圆形** —— `touch_hint_hit_test()` 覆盖提示条的
   整个高度以及每个图标周围较宽的横向区域，使用户在小尺寸触摸屏上无需精确
   对准即可轻松点按。

6. **状态在局部重绘之间保持** —— `last_status_msg[]` 和 `last_status_color`
   是文件静态变量。`draw_footer_zone()` 始终从它们读取，因此状态行能在
   `draw_menu_item()` 的局部重绘中存活下来，并在 `snapshot_take()` 中被正确
   重现。
