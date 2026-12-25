---
title: "factory_input_dispatch"
---

# factory_input_dispatch

## 简介

`factory_input_dispatch` 模块是工厂恢复应用的**统一输入网关**。它提供了一个轻量的抽象层，将所有物理和虚拟输入事件——硬件按键、旋转编码器和触摸屏点击——归一化为单一的、基于 `button_id_t` 的动作流，供菜单系统使用。

整个模块由两个函数构成：

| 函数 | 作用 |
|---|---|
| `dispatch_button(button_id_t)` | 将逻辑按键 ID 映射为菜单操作 |
| `touch_hint_hit_test(int x, int y)` | 将原始触摸坐标映射为逻辑按键 ID |

该模块是无状态的；它不持有任何自身数据，而是直接实现在每块开发板的 `Factory/main/main.c` 中。在工厂应用支持的全部 11 块开发板上都存在该模块。

---

## 在工厂应用中的位置

工厂恢复应用是一个独立的 ESP-IDF 应用，位于 `factory` 分区中。它不依赖 LVGL、FreeRTOS 任务或主固件栈。所有 UI 都通过 `gfx` 模块使用原始像素操作直接绘制。

```mermaid
graph TD
    subgraph 工厂应用
        APP[app_main]
        DISP[factory_input_dispatch<br/>dispatch_button · touch_hint_hit_test]
        MENU[factory_menu_system<br/>menu_move · menu_select]
        ACTIONS[factory_update_actions<br/>execute_selected_action]
        GFX[factory_graphics<br/>gfx_* · draw_*]
        VFB[factory_visual_feedback<br/>draw_button_hint_pressed<br/>draw_button_hints]
    end

    subgraph 硬件驱动
        BTN[factory_buttons<br/>button_wait_press]
        ENC[factory_encoder<br/>encoder_read]
        TCH[factory_touch<br/>touch_read]
        BUZ[factory_buzzer<br/>buzzer_beep_short]
    end

    APP -->|编码器增量| MENU
    APP -->|button_id_t| DISP
    APP -->|触摸坐标| DISP
    DISP -->|menu_move| MENU
    DISP -->|execute| ACTIONS
    ACTIONS --> GFX
    MENU --> GFX
    APP --> VFB
    BTN --> APP
    ENC --> APP
    TCH --> APP
    VFB --> BUZ

    style DISP fill:#2a4a7f,color:#fff,stroke:#4a7abf
```

关于更广泛的工厂应用上下文——包括 OTA 更新操作、SD 文件探测以及菜单绘制流水线——请参阅 [factory_app_entry.md](factory_app_entry.md)。

---

## 架构

### 输入多路复用

工厂主循环在每次迭代中轮询三个输入源。它们汇聚到 `dispatch_button()`：

```mermaid
graph LR
    ENC["旋转编码器<br/>encoder_read()"]
    BTN["物理按键<br/>button_wait_press(100ms)"]
    TCH["触摸屏<br/>touch_read()"]

    subgraph factory_input_dispatch
        HIT["touch_hint_hit_test(x,y)"]
        DISP["dispatch_button(btn)"]
    end

    MENU["menu_move(±1)"]
    ACT["execute_selected_action()"]

    ENC -- "顺时针 → -1<br/>逆时针 → +1" --> MENU
    BTN -- "button_id_t" --> DISP
    TCH -- "x, y" --> HIT
    HIT -- "button_id_t 或 BTN_NONE" --> DISP
    DISP -- "BTN_1 / BTN_2" --> MENU
    DISP -- "BTN_3" --> ACT
```

> **为什么编码器要绕过 `dispatch_button()`？**
> 编码器返回的是一个带符号的增量（正值 = 顺时针 CW，负值 = 逆时针 CCW），其中已经编码了方向。若通过 `button_id_t` 进行转换，则需要两步转换，而且没有任何好处。`menu_move()` 被直接调用，最终到达的调用点与 `dispatch_button()` 会到达的相同。

---

## 函数

### `dispatch_button`

```c
static void dispatch_button(button_id_t btn);
```

将逻辑按钮标识符映射到菜单操作。这是从物理按键和虚拟按键路径到达 `menu_move()` 与 `execute_selected_action()` 的唯一调用点。

**参数**

| 参数 | 类型 | 描述 |
|---|---|---|
| `btn` | `button_id_t` | 逻辑按钮标识符。取值：`BTN_1`、`BTN_2`、`BTN_3`、`BTN_NONE` |

**分派表**

| `btn` 取值 | 操作 | 效果 |
|---|---|---|
| `BTN_1` | `menu_move(-1)` | 将选中项上移（循环到最后一项） |
| `BTN_2` | `menu_move(+1)` | 将选中项下移（循环到第一项） |
| `BTN_3` | `execute_selected_action()` | 确认当前选中项 |
| `BTN_NONE` | *（空操作）* | 静默忽略 |

**实现（所有开发板完全相同）**

```c
static void dispatch_button(button_id_t btn)
{
    switch (btn) {
        case BTN_1:
            menu_move(-1);  /* Up */
            break;
        case BTN_2:
            menu_move(+1);  /* Down */
            break;
        case BTN_3:
            execute_selected_action();
            break;
        default:
            break;
    }
}
```

**调用点**

1. **物理按键路径** — 每次主循环迭代调用一次，超时时间为 100 ms：
   ```c
   dispatch_button(button_wait_press(100));
   ```
2. **触摸路径** — 在命中测试以及视觉/音频反馈之后调用：
   ```c
   button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
   if (vbtn != BTN_NONE) {
       draw_button_hint_pressed(vbtn);
       buzzer_beep_short();
       vTaskDelay(pdMS_TO_TICKS(80));
       draw_button_hints();
       dispatch_button(vbtn);
   }
   ```

---

### `touch_hint_hit_test`

```c
static button_id_t touch_hint_hit_test(int x, int y);
```

通过检测点击是否落在屏幕底部三个虚拟按钮区域之一内，将原始触摸屏坐标对转换为逻辑 `button_id_t`。

**参数**

| 参数 | 类型 | 描述 |
|---|---|---|
| `x` | `int` | 逻辑画布像素中的水平触摸坐标 |
| `y` | `int` | 逻辑画布像素中的垂直触摸坐标 |

**返回值**

| 返回值 | 条件 |
|---|---|
| `BTN_NONE` | `y < BTN_HINT_BASE_Y` — 点击位于按钮提示栏上方 |
| `BTN_1` | 点击落在左侧按钮区域 |
| `BTN_2` | 点击落在中间按钮区域 |
| `BTN_3` | 点击落在右侧按钮区域 |

命中区域有意覆盖**提示栏的整个高度**，而不仅仅是绘制的圆形，以便在小屏幕上提供可靠的触摸目标。

---

## 命中测试算法：两种变体

`touch_hint_hit_test` 函数有两种不同的边界计算策略，在编译时根据各开发板的屏幕几何结构选择。两者共用相同的 `BTN_HINT_BASE_Y` Y 轴门限。

### 变体 A — 三等分划分（竖屏 / 窄屏）

用于显示画布**宽度 ≤ 320 px** 的开发板（竖屏方向）。

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    int col_w = SCREEN_WIDTH / 3;
    if (x < col_w)          { return BTN_1; }
    else if (x < 2 * col_w) { return BTN_2; }
    else                    { return BTN_3; }
}
```

在宽度为 320 px 的画布上，三个图标中心（`BTN_HINT_CX1/2/3`）位于 x = 60、160、260 px。三等分列（0–106、107–213、214–320）恰好紧密地框住每个图标——这种简单的划分已经足够精确。

### 变体 B —— 中心点中分法（宽屏 / 横屏）

用于显示画布宽度 **> 400 px** 的开发板（横屏玻璃屏或宽幅旋转面板）。

```c
static button_id_t touch_hint_hit_test(int x, int y)
{
    if (y < BTN_HINT_BASE_Y) {
        return BTN_NONE;
    }

    /* Column boundaries are the midpoints between the actual button centres.
     * On wide landscape canvases the icons cluster around screen centre
     * (BTN_HINT_CX1/2/3), so splitting the full screen width into thirds
     * maps BTN_1 and BTN_3 into the wrong (middle) column. */
    int boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2;
    int boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2;
    if (x < boundary_1_2)       { return BTN_1; }
    else if (x < boundary_2_3)  { return BTN_2; }
    else                        { return BTN_3; }
}
```

在宽度为 800 px 的画布上，图标中心位于 x = 300、400、500 px——全部落在屏幕中间 25 % 的区域内。若采用简单的 1/3 划分（边界在 267 和 533 px），BTN_1 和 BTN_3 就会被挤进中间列。而中点边界（350 和 450 px）能让每个区域都以各自的图标为中心。

### 为什么固定的 ±100 px 偏移决定了算法的选择

所有开发板都用同一个公式定义图标中心：

```c
#define BTN_HINT_CX1  (SCREEN_WIDTH / 2 - 100)
#define BTN_HINT_CX2  (SCREEN_WIDTH / 2)
#define BTN_HINT_CX3  (SCREEN_WIDTH / 2 + 100)
```

200 px 的总跨度是固定的，与屏幕宽度无关。在 272 px 的竖屏画布（Variant A 开发板）上，图标几乎占满整个宽度；而在 800 px 的横屏画布（Variant B 开发板）上，它们只占据中间 25 %，使得 1/3 分割在几何上是错误的。

### 按开发板选择变体

```mermaid
graph TD
    W{屏幕宽度}
    W -->|"≤ 320 px（竖屏）"| VA["变体 A<br/>SCREEN_WIDTH / 3"]
    W -->|"> 400 px（宽屏/横屏）"| VB["变体 B<br/>图标中心之间的中点"]

    VA --> BA[esp32_3248s035c<br/>320 × 480]
    VA --> BB[esp32_3248s035r<br/>320 × 480]
    VA --> BC[esp32s3_4827s043c<br/>272 × 480]

    VB --> BD[esp32s3_8048s043c]
    VB --> BE[esp32s3_8048s050c]
    VB --> BF[esp32s3_8048_touch_lcd_7]
    VB --> BG[esp32s3_8048s070c]
    VB --> BH[esp32s3_bzm_tft35_gt911]
    VB --> BI[esp32s3_hmi43v3]
    VB --> BJ[esp32s3_zx3d50ce02s_usrc_4832]
    VB --> BK[pibot_pendant_v1_0]
```

---

## 按钮提示栏几何结构

三个虚拟按钮区域共用同一套布局。这些常量按开发板缩放（圆形半径和字号不同），但拓扑关系在所有开发板上完全相同。

```
┌─────────────────────────────────────────────┐  ← y = 0 (screen top)
│                                             │
│               Menu items                   │
│                                             │
├─────────────────────────────────────────────┤  ← STATUS_Y - 7 (separator)
│              Status message                 │
├─────────────────────────────────────────────┤  ← BTN_HINT_BASE_Y (separator)
│                                             │
│   [↑ BTN_1]       [↓ BTN_2]       [✓ BTN_3]│
│                                             │
└─────────────────────────────────────────────┘  ← y = SCREEN_HEIGHT
      CX1               CX2              CX3
 (WIDTH/2 - 100)    (WIDTH/2)     (WIDTH/2 + 100)
```

| 常量 | 公式 | 说明 |
|---|---|---|
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | 分隔线的 Y 坐标 |
| `BTN_HINT_H` | `2 * BTN_CIRCLE_R + 9` | 提示栏总高度 |
| `BTN_HINT_CY` | `BTN_HINT_BASE_Y + 5 + BTN_CIRCLE_R` | 三个图标圆形的垂直中心 |
| `BTN_HINT_CX1` | `SCREEN_WIDTH / 2 - 100` | BTN_1（上箭头）的中心 X |
| `BTN_HINT_CX2` | `SCREEN_WIDTH / 2` | BTN_2（下箭头）的中心 X |
| `BTN_HINT_CX3` | `SCREEN_WIDTH / 2 + 100` | BTN_3（对勾）的中心 X |

**各开发板的圆形半径（`BTN_CIRCLE_R`）**

| 开发板分组 | `BTN_CIRCLE_R` | `FONT_WIDTH` × `FONT_HEIGHT` |
|---|---|---|
| esp32_3248s035c / esp32_3248s035r | 27 px | 11 × 21 |
| esp32s3_4827s043c | 22 px | 8 × 16 |
| esp32s3_8048* / pibot_pendant_v1_0 | 30 px | 12 × 24 |

---

## 数据流

### 完整的输入流水线

```mermaid
sequenceDiagram
    participant HW as 硬件（编码器/按键/触摸）
    participant MAIN as app_main 轮询周期
    participant HIT as touch_hint_hit_test
    participant DISP as dispatch_button
    participant NAV as menu_move
    participant ACT as execute_selected_action
    participant VFB as 视觉 + 音频反馈

    Note over MAIN: 每次轮询迭代

    HW->>MAIN: encoder_read() 返回带符号的增量
    alt delta != 0
        MAIN->>NAV: menu_move(±1) - 直接调用，绕过 dispatch_button
    end

    HW->>MAIN: button_wait_press(100ms) 返回 btn
    MAIN->>DISP: dispatch_button(btn)
    alt BTN_1 or BTN_2
        DISP->>NAV: menu_move(±1)
    else BTN_3
        DISP->>ACT: execute_selected_action()
    end

    HW->>MAIN: touch_read() 返回 (x, y, pressed)
    alt pressed and not touch_was_pressed
        MAIN->>HIT: touch_hint_hit_test(x, y)
        HIT-->>MAIN: button_id_t
        alt vbtn != BTN_NONE
            MAIN->>VFB: draw_button_hint_pressed(vbtn)
            MAIN->>VFB: buzzer_beep_short()
            MAIN->>MAIN: vTaskDelay(80ms)
            MAIN->>VFB: draw_button_hints()
            MAIN->>DISP: dispatch_button(vbtn)
        end
    end
    MAIN->>MAIN: touch_was_pressed = touch.pressed
```

### 触摸按下反馈时序

当触摸事件产生有效的 `button_id_t` 时，主循环会在分发之前插入视觉和音频反馈。这确保了即使用户后续的操作（例如刷写固件）需要数秒时间，用户也能看到并听到确认提示。

```mermaid
sequenceDiagram
    participant APP as 主循环
    participant VFB as 视觉 + 蜂鸣器
    participant DISP as dispatch_button

    APP->>VFB: draw_button_hint_pressed(vbtn)
    Note right of VFB: 将圆圈重新着色为 BTN_PRESSED_COLOR
    APP->>VFB: buzzer_beep_short()
    Note right of VFB: 短促的可听咔嗒声
    APP->>APP: vTaskDelay(80ms)
    Note right of APP: 保持按下颜色可见
    APP->>VFB: draw_button_hints()
    Note right of VFB: 恢复正常颜色
    APP->>DISP: dispatch_button(vbtn)
    Note right of DISP: 执行操作
```

---

## 开发板能力矩阵

并非所有开发板都装配了全部输入外设。输入分发代码在各处都完全相同；未装配的外设在 `hw_config.h` 中被赋值为 `GPIO_NUM_NC`，并在驱动层成为静默的空操作。

| 开发板 | 物理按键 | 编码器 | 蜂鸣器 | 触摸 | 命中测试变体 |
|---|---|---|---|---|---|
| `esp32_3248s035c` | — | — | — | ✓ XPT2046 | A |
| `esp32_3248s035r` | — | — | — | ✓ XPT2046 | A |
| `esp32s3_4827s043c` | — | — | — | ✓ | A |
| `esp32s3_8048s043c` | — | — | — | ✓ | B |
| `esp32s3_8048s050c` | — | — | — | ✓ | B |
| `esp32s3_8048_touch_lcd_7` | — | — | — | ✓ | B |
| `esp32s3_8048s070c` | — | — | — | ✓ | B |
| `esp32s3_bzm_tft35_gt911` | — | — | — | ✓ GT911 | B |
| `esp32s3_hmi43v3` | — | — | — | ✓ | B |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | ✓ | B |
| `pibot_pendant_v1_0` | ✓ GPIO | ✓ GPIO | ✓ GPIO | ✓ | B |

`pibot_pendant_v1_0` 是唯一出厂即装配全部输入外设的开发板。在所有其他开发板上，虚拟触摸按键是唯一的导航方式。

---

## 触摸去抖

主循环维护一个单独的 `bool touch_was_pressed` 状态变量。`dispatch_button()` 仅在触摸信号的**上升沿**触发——即从未按下到按下的转变——从而防止在按住或持续触摸期间重复分发。

```c
bool touch_was_pressed = false;

while (1) {
    /* ... encoder and button polling ... */

    touch_point_t touch = touch_read();
    if (touch.pressed && !touch_was_pressed) {
        button_id_t vbtn = touch_hint_hit_test(touch.x, touch.y);
        if (vbtn != BTN_NONE) {
            /* feedback + dispatch */
        }
    }
    touch_was_pressed = touch.pressed;  /* update edge-detect state */
}
```

## 与同级模块的集成

`factory_input_dispatch` 是一个纯粹的**桥接层**。除分发表和命中测试几何计算之外，它不引入任何业务逻辑。所有工作都委托给下列模块。

| 被调用函数 | 模块 | 用途 |
|---|---|---|
| `menu_move(direction)` | [factory_menu_system.md](factory_menu_system.md) | 前进或后退选择光标并重绘 |
| `execute_selected_action()` | [factory_update_actions_dispatch.md](factory_update_actions_dispatch.md) | 执行当前选中菜单项对应的动作 |
| `draw_button_hint_pressed(btn)` | [factory_visual_feedback.md](factory_visual_feedback.md) | 改变虚拟按钮圆圈的颜色以表示按下 |
| `draw_button_hints()` | [factory_visual_feedback.md](factory_visual_feedback.md) | 以正常颜色重绘全部三个虚拟按钮圆圈 |
| `buzzer_beep_short()` | [factory_snapshot.md](factory_snapshot.md) | 发出简短的确认提示音 |
| `button_wait_press(ms)` | [physical_inputs.md](physical_inputs.md) | 短暂阻塞并从物理 GPIO 按钮返回 `button_id_t` |
| `encoder_read()` | [physical_inputs.md](physical_inputs.md) | 非阻塞读取旋转编码器位置增量 |
| `touch_read()` | [bsp_touch_controllers.md](bsp_touch_controllers.md) | 非阻塞读取当前触摸点 |

---

## 设计约束

- **单线程**：整个工厂应用运行在 `app_main` 中的单个 FreeRTOS 任务上。没有 ISR 或后台任务分发输入；一切都在主循环中轮询。
- **100 ms 按钮轮询窗口**：`button_wait_press(100)` 每次迭代最多阻塞 100 ms。这样既能为物理按钮消抖，又不会让编码器和触摸的轮询变得迟钝。
- **上升沿触摸检测**：借助 `touch_was_pressed` 边沿检测变量，`dispatch_button()` 只在按下瞬间被调用，按住期间不会重复调用。
- **无 LVGL 依赖**：工厂应用直接通过 `gfx_*` 图元绘制。没有 LVGL 事件回调、任务同步要求或定时器约束。
- **无状态模块**：`dispatch_button` 和 `touch_hint_hit_test` 都不持有静态变量。所有菜单状态都归 `factory_menu_system` 所有。
- **先反馈后动作**：视觉和音频反馈先发出，并等待 80 ms 延时结束后才调用 `dispatch_button()`。这样即使后续动作阻塞较长时间，用户也能收到确认。
