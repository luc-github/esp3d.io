---
title: "工厂可视化反馈模块"
---

# 工厂可视化反馈模块

**factory_visual_feedback** 模块是工厂恢复应用的显示渲染层。它负责每一个向操作者传达运行状态的像素："Flashing…" 警告界面、实时进度条、成功/失败结果横幅、菜单头部的 SD 卡文件指示器，以及按钮提示栏所使用的圆形/对勾图元。

它被刻意设计得很薄——自身不持有任何状态。关于*何时*绘制的所有决策都由同级模块（[factory_menu_system](factory_menu_system.md)、[factory_update_actions](factory_update_actions.md)）做出；本模块只决定*如何*绘制。

---

## 目录

1. [模块在工厂应用中的位置](#1-模块在工厂应用中的位置)
2. [组件架构](#2-组件架构)
3. [屏幕分区布局](#3-屏幕区域布局)
4. [函数参考](#4-函数参考)
5. [开发板专用缩放](#5-各开发板专用缩放)
6. [刷写操作数据流](#6-刷写操作数据流)
7. [图形层依赖](#7-图形层依赖)
8. [快照集成](#8-快照集成)
9. [移植清单](#9-移植检查清单)

---

## 1. 模块在工厂应用中的位置

工厂恢复应用（`boards/<board>/Factory/main/main.c`）被编译为一个独立的 ESP-IDF 应用，占用 `factory` OTA 分区。当主固件执行 `[ESP444]FACTORY` 时进入该应用；或者（在 PiBot Pendant 上）在通过自定义引导程序上电时按住 BOOT 按钮进入。

`factory_visual_feedback` 是位于 `main.c` 中的六个逻辑模块之一：

```mermaid
graph TD
    subgraph factory_core["工厂应用（main.c）"]
        FAE["factory_app_entry\n(app_main)"]
        FMS["factory_menu_system\n(draw_menu, menu_move …)"]
        FUA["factory_update_actions\n(action_sd_update …)"]
        FVF["factory_visual_feedback\n← 本模块 →"]
        FSN["factory_snapshot\n(snapshot_take …)"]
        FID["factory_input_dispatch\n(dispatch_button …)"]
    end

    FAE --> FMS
    FAE --> FID
    FID --> FMS
    FID --> FUA
    FUA --> FVF
    FMS --> FVF

    subgraph deps["支持模块"]
        GFX["factory_graphics\n(gfx.c)"]
        LCD["板载 LCD 驱动\n(st7796 / st7262 / ili9341 …)"]
        SD["factory_sdcard\n(sdcard.c)"]
    end

    FVF --> GFX
    GFX --> LCD
    FUA --> SD
    FSN --> GFX
```

`factory_visual_feedback` 位于业务逻辑（更新操作、菜单系统）与原始像素推送层
（factory_graphics / `gfx.c`）之间。它对 FreeRTOS 任务或 OTA API 没有向上的依赖。

---

## 2. 组件架构

```mermaid
classDiagram
    class factory_visual_feedback {
        +draw_flashing_screen()
        +draw_progress(int percent)
        +draw_result(bool success, const char* msg)
        +draw_sd_indicators()
        +draw_circle(int cx, int cy, int r, uint16_t color)
        +draw_check_mark(int cx, int cy, uint16_t color)
    }

    class factory_menu_system {
        +draw_menu()
        +draw_header()
        +draw_menu_item(int index)
        +draw_footer_zone()
        +draw_button_hints()
        +draw_button_hint_at(int cx, int cy, btn, color)
        +draw_button_hint_pressed(button_id_t btn)
        +draw_up_arrow(int cx, int cy, uint16_t color)
        +draw_down_arrow(int cx, int cy, uint16_t color)
    }

    class factory_graphics {
        +gfx_hline(x, y, w, color)
        +gfx_vline(x, y, h, color)
        +gfx_fill_rect(x, y, w, h, color)
        +gfx_rect(x, y, w, h, color)
        +gfx_draw_string(x, y, str, fg, bg)
        +gfx_clear(color)
        +gfx_flush(x0, y0, x1, y1, buf, n)
        +gfx_snapshot_begin(filepath)
        +gfx_snapshot_end()
    }

    class factory_update_actions {
        +action_sd_update(target_label)
        +action_sd_update_res()
        +action_boot_partition(label)
    }

    factory_visual_feedback --> factory_graphics : 调用 gfx_* 图元
    factory_menu_system --> factory_visual_feedback : 调用 draw_circle\ndraw_check_mark\ndraw_sd_indicators
    factory_update_actions --> factory_visual_feedback : 调用 draw_flashing_screen\ndraw_progress\ndraw_result
    factory_menu_system --> factory_graphics : 直接调用 gfx_* 图元
```

> **关键设计原则：** `draw_circle` 和 `draw_check_mark` 位于 `factory_visual_feedback` 中，
> 尽管它们由 `factory_menu_system` 的 `draw_button_hint_at` 使用。这体现了归属关系——确认标记
> 图标在概念上是一个“结果”符号。导航箭头（`draw_up_arrow`、`draw_down_arrow`）属于菜单导航，
> 因此位于 `factory_menu_system` 中。

---

## 3. 屏幕区域布局

恢复界面在所有开发板上使用一致的区域映射。绝对像素坐标因开发板而异
（参见 [各开发板的缩放](#5-各开发板专用缩放)），但区域层级始终为：

```
┌──────────────────────────────────────────────┐
│  ┌────────────────────────────────────────┐  │  ← double-border  (gfx_rect × 2)
│  │  Recovery VERSION            (CYAN)    │  │  y = 13
│  │  ─────────────────────────────────────  │  │  y = 40  (separator)
│  │  Active OTA partition label (YELLOW)   │  │  y = 53
│  │  SD: FW RES  ← draw_sd_indicators()   │  │  y = 81
│  │  ─────────────────────────────────────  │  │  y = 104 (separator)
│  │                                         │  │
│  │  ▶ Menu item 0              (WHITE)     │  │  MENU_START_Y
│  │    Menu item 1              (GRAY)      │  │  + MENU_ITEM_H
│  │    Menu item 2              (GRAY)      │  │  + MENU_ITEM_H × 2
│  │                                         │  │
│  │  ─────────────────────────────────────  │  │  STATUS_Y − 7
│  │  Status text                (YELLOW)   │  │  STATUS_Y
│  │  ─────────────────────────────────────  │  │  BTN_HINT_BASE_Y
│  │  ↑     ↓     ✓                          │  │  BTN_HINT_CY
│  └────────────────────────────────────────┘  │
└──────────────────────────────────────────────┘
```

### 闪烁屏幕区域叠加

调用 `draw_flashing_screen()` 时，页头会被保留，但其下方的所有内容都会被
替换：

```
┌──────────────────────────────────────────────┐
│  Recovery VERSION              (CYAN)         │  ← draw_header() preserved
│  ───────────────────────────────────────────  │
│                                               │
│      Flashing firmware...     (YELLOW)        │  ← SCREEN_HEIGHT/2 − 13
│      Do NOT power off!        (RED)           │  ← SCREEN_HEIGHT/2 + 7
│                                               │
│  ┌─────────────────────────────────────────┐  │  ← draw_progress()
│  │  ███████████░░░░░░░░░░░░░░░░░░░░░░░░░  │  │    y = SCREEN_HEIGHT/2 + 27
│  └─────────────────────────────────────────┘  │    height = 27 px
│                   42%                         │
│                                               │
│      Success! Rebooting...    (GREEN)         │  ← draw_result()
│      — OR —                                   │    y = SCREEN_HEIGHT/2 + 93
│      FAILED! Power cycle.     (RED)           │
└──────────────────────────────────────────────┘
```

### 颜色编码约定

| 颜色  | 语义用途 |
|---------|-------------|
| 青色    | 标题 / 版本标签 |
| 黄色  | 活动分区标签、操作标题 |
| 绿色   | `"FW"` SD 指示符、进度条填充、成功结果 |
| 青色    | `"RES"` SD 指示符 |
| 白色   | 菜单项（未选中）、进度条轮廓 |
| 灰色    | 菜单项（已取消选中） |
| 蓝色    | 导航按钮提示（↑ ↓） |
| 绿色   | 确认按钮提示（✓） |
| 紫色  | 按下按钮的视觉反馈 |
| 红色     | `"Do NOT power off!"` 警告、失败结果 |

---

## 4. 函数参考

### `draw_circle`

```c
static void draw_circle(int cx, int cy, int r, uint16_t color);
```

使用 **Bresenham 中点算法**绘制以 `(cx, cy)` 为圆心、半径为 `r` 的 1 像素宽圆形轮廓。每次迭代发出八次宽度为 1 的对称 `gfx_hline()` 调用，生成按八分象限镜像的圆形，既不需要浮点运算，也不会在 `gfx_hline` 的线缓冲区批处理已提供的开销之外，带来额外的逐像素 LCD 刷新开销。

`draw_button_hint_at()`（位于 `factory_menu_system` 中）用它来绘制**双圆**轮廓（`BTN_CIRCLE_R` 与 `BTN_CIRCLE_R − 1`），从而在每个虚拟按钮图标周围形成 2 像素厚的圆环。

| 参数 | 描述 |
|-----------|-------------|
| `cx`、`cy` | 圆心的逻辑屏幕坐标 |
| `r` | 以像素为单位的半径 |
| `color` | RGB565 前景色 |

---

### `draw_check_mark`

```c
static void draw_check_mark(int cx, int cy, uint16_t color);
```

使用一系列 `gfx_hline()` 调用绘制以 `(cx, cy)` 为中心的 ✓ 对勾标记。该标记笔画宽度为 4 像素，由两条臂构成：

- **左臂** —— 较短，从左上方向下延伸至顶点
- **右臂** —— 较长，从顶点向上延伸至右上方
- **交汇行** —— 在两臂之间干净地闭合顶点

仅由 `draw_button_hint_at()` 用于 BTN_3（OK / 确认）图标。像素坐标会按 `BTN_CIRCLE_R` 在各开发板变体之间成比例缩放。

---

### `draw_flashing_screen`

```c
static void draw_flashing_screen(void);
```

绘制工厂应用写入 flash 时显示的**全屏警告布局**：

1. 调用 `draw_header()`（由 `factory_menu_system` 提供）—— 清空画布，绘制标题行和分隔线。
2. 在 `SCREEN_HEIGHT/2 − 13` 处以**黄色**渲染操作标题字符串（`s_flash_title`，由调用方设置）。
3. 在 `SCREEN_HEIGHT/2 + 7` 处以**红色**渲染 `"Do NOT power off!"`。

调用方在调用之前设置标题：

```c
s_flash_title = "Flashing firmware...";
draw_flashing_screen();
```

> ⚠️ 清除整个屏幕。只能在破坏性刷写
> 操作开始时调用。

---

### `draw_progress`

```c
static void draw_progress(int percent);
```

绘制或更新一个绿色进度条，带白色边框和百分比标签。
条形边框**始终完整重绘**——这确保快照捕获无论何时触发，都能再现完整、一致的帧。

| 元素 | 位置 |
|---------|----------|
| 条形边框（白色） | `y = SCREEN_HEIGHT/2 + 27`, `h = 27 px`, `w = SCREEN_WIDTH − 53` |
| 绿色填充 | 在边框内缩进 3 px；宽度与 `percent` 成比例 |
| 百分比标签（白色） | `y = bar_y + bar_h + 11`，居中；重绘前清除文本区域 |

在 SD 读写循环中，每次百分比变化时调用：

```c
int percent = (int)((written * 100) / total_size);
if (percent != last_percent) {
    draw_progress(percent);
    last_percent = percent;
}
```

> **性能说明：** 每次刷写操作最多调用 100 次。每次调用都会通过 `gfx.c` 的行缓冲区批处理
> 执行 2–3 次填充矩形操作 —— 对于工厂应用来说这是可以接受的，该应用运行时没有 LVGL，
> 也没有任何并发的 UI 任务。

---

### `draw_result`

```c
static void draw_result(bool success, const char *success_msg);
```

在 `y = SCREEN_HEIGHT/2 + 93` 处绘制刷写操作的最终结果，并先清除该区域。

| `success` | 渲染文本 | 颜色 |
|-----------|---------------|--------|
| `true` | `success_msg`（例如 `"Success! Rebooting..."`） | GREEN |
| `false` | `"FAILED! Power cycle."`（硬编码） | RED |

在 OTA 或分区写入循环完成后，每次刷写尝试调用一次。

---

### `draw_sd_indicators`

```c
static void draw_sd_indicators(void);
```

在头部区域绘制 SD 卡文件可用性指示器。状态变量 `sd_has_fw` 和 `sd_has_res` 由
[factory_update_actions](factory_update_actions.md) 中的 `probe_sd_files()` 设置；
本函数只读取它们。

布局（在头部区域右对齐）：

```
SD:                      FW     RES
(DARK GRAY label)    (GREEN)  (CYAN)
```

- 当 `/sdcard/esp3dfw.bin` 存在时，以 GREEN 显示 `"FW"`。
- 当 `/sdcard/ui_resources.bin` 存在时，以 CYAN 显示 `"RES"`。
- 当对应文件不存在时，单独省略相应标签。

每次菜单重绘时由 `draw_menu()`（位于 `factory_menu_system` 中）调用。

---

## 5. 各开发板专用缩放

全部六种开发板实现共用同一套绘制逻辑，但通过编译期常量来适配像素坐标。
相对于 240×320 竖屏参考尺寸，共有三种缩放系列：

```mermaid
graph LR
    subgraph REF["参考 - 240 × 320 竖屏"]
        R["pibot_pendant_v1_0\nesp32_2432s028r\nFont 8×16 | BTN_CIRCLE_R = 20"]
    end
    subgraph MED["中等 - 320 × 480 竖屏"]
        M["esp32_3248s035c\nesp32_3248s035r\nFont 11×21 | BTN_CIRCLE_R = 27\n(× 4/3 缩放)"]
    end
    subgraph SML["紧凑 - 272 × 480 逻辑竖屏"]
        S["esp32s3_4827s043c\n(480×272 玻璃，已旋转)\nFont 8×16 | BTN_CIRCLE_R = 22\n(× 0.85 缩放)"]
    end
    subgraph LRG["大尺寸 - 800 × 480 / 480 × 272 逻辑"]
        L["esp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c\nFont 12×24 | BTN_CIRCLE_R = 30\n(× 1.5 缩放)"]
    end
    REF -->|"× 4/3"| MED
    REF -->|"× 0.85"| SML
    REF -->|"× 1.5"| LRG
```

| 常量 | 240×320 参考 | 320×480 (3248s035) | 272×480 (4827s043) | 800×480 (8048 系列) |
|----------|:-----------:|:------------------:|:------------------:|:---------------------:|
| `FONT_WIDTH` | 8 | 11 | 8 | 12 |
| `FONT_HEIGHT` | 16 | 21 | 16 | 24 |
| `BTN_CIRCLE_R` | 20 | 27 | 22 | 30 |
| `MENU_START_Y` | 83 | 111 | 94 | 94 |
| `MENU_ITEM_H` | 30 | 40 | 34 | 34 |

### 触摸命中检测策略

`touch_hint_hit_test()` 函数把一次点击的坐标映射到三个按钮区域之一。
原生竖屏开发板与旋转为横屏的开发板采用不同的策略：

```mermaid
flowchart TD
    T["touch_hint_hit_test(x, y)"]
    T --> C1{"y < BTN_HINT_BASE_Y?"}
    C1 -->|"是"| NONE["return BTN_NONE"]
    C1 -->|"否"| C2{"屏幕方向类型"}
    C2 -->|"原生竖屏\n(3248s035c/r, 4827s043c)"| P["将逻辑宽度除以 3\n第 0 列 → BTN_1  (↑)\n第 1 列 → BTN_2  (↓)\n第 2 列 → BTN_3  (✓)"]
    C2 -->|"旋转横屏\n(8048s043c, 050c, lcd7)"| L["使用图标中心的中点\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2\n可避免在较宽的逻辑画布上\n出现列映射错误"]
```

> **为何存在差异？** 在 8048 系列开发板上，逻辑画布宽度可达 800 px，
> 但三个按钮图标集中在屏幕中心 ±100 px 的范围内。若把
> 整个宽度三等分，BTN_1 和 BTN_3 就会被放到错误的列。使用
> 实际图标中心之间的中点，无论画布宽度如何都能得到正确的命中区域。

---

## 6. 刷写操作数据流

```mermaid
sequenceDiagram
    participant UA as factory_update_actions
    participant VF as factory_visual_feedback
    participant GFX as factory_graphics（gfx.c）
    participant LCD as LCD 驱动程序

    UA->>UA: 设置 s_flash_title 字符串
    UA->>VF: draw_flashing_screen()
    VF->>GFX: 通过 draw_header() 调用 gfx_clear(BLACK)
    VF->>GFX: gfx_draw_string("Flashing…", YELLOW)
    VF->>GFX: gfx_draw_string("Do NOT power off!", RED)
    GFX->>LCD: SPI / I80 / RGB 刷新

    loop 从 SD 读取 1 024 字节的数据块
        UA->>UA: esp_ota_write() 或 esp_partition_write()
        alt 百分比发生变化
            UA->>VF: draw_progress(percent)
            VF->>GFX: gfx_rect(bar outline, WHITE)
            VF->>GFX: gfx_fill_rect(fill, GREEN)
            VF->>GFX: gfx_draw_string("42%", WHITE)
            GFX->>LCD: 刷新
        end
    end

    UA->>VF: draw_result(ok, "Success! Rebooting...")
    VF->>GFX: gfx_fill_rect(clear area, BLACK)
    VF->>GFX: gfx_draw_string(msg, GREEN or RED)
    GFX->>LCD: 刷新

    UA->>UA: esp_restart()  或  draw_menu()
```

### SD 指示灯刷新流程

```mermaid
sequenceDiagram
    participant UA as 工厂更新动作
    participant MS as 工厂菜单系统
    participant VF as 工厂视觉反馈

    UA->>UA: probe_sd_files()
    Note over UA: 设置 sd_has_fw 和 sd_has_res

    UA->>MS: draw_menu()
    MS->>MS: draw_header()
    MS->>VF: draw_sd_indicators()
    Note over VF: 读取 sd_has_fw / sd_has_res\n在标题栏中绘制 FW / RES 标签
    MS->>MS: draw_menu_items()
    MS->>MS: draw_button_hints()
    Note over MS: 调用本模块中的 draw_circle() + draw_check_mark()
```

---

## 7. 图形层依赖

本模块中的所有绘制最终都通过 `gfx.c` 调用。图形层在此提供了五种原语：

| 原语 | 使用者 |
|-----------|---------|
| `gfx_hline(x, y, w, color)` | `draw_circle`、`draw_check_mark`、rect/string 辅助函数的内部渲染 |
| `gfx_fill_rect(x, y, w, h, color)` | `draw_progress`（进度条填充 + 文本擦除）、`draw_result`（区域清除） |
| `gfx_rect(x, y, w, h, color)` | `draw_progress`（进度条轮廓） |
| `gfx_draw_string(x, y, str, fg, bg)` | `draw_flashing_screen`、`draw_progress`、`draw_result`、`draw_sd_indicators` |
| `gfx_clear(color)` | 通过 `factory_menu_system` 中的 `draw_header()` |

```mermaid
graph LR
    VF["factory_visual_feedback"]
    GFX["gfx.c\n(factory_graphics)"]
    SPI["ST7796 / ILI9341\n（SPI 驱动）"]
    I80["RM68120 / ST7796-I80\n（I80 并行）"]
    RGB["ST7262 / EK9716\n（RGB 并行）"]

    VF -->|"gfx_hline\ngfx_fill_rect\ngfx_rect\ngfx_draw_string"| GFX
    GFX -->|"SPI 开发板"| SPI
    GFX -->|"I80 开发板"| I80
    GFX -->|"RGB 开发板"| RGB
```

> 出厂应用**不**使用 LVGL。所有渲染都是通过
> `gfx.c` 直接调用像素接口完成的。这样可以避免 LVGL 的堆和任务依赖，使恢复应用保持
> 轻量（代码小于 100 KB）且行为确定。驱动层面的详细信息请参见
> [`display_drivers_spi.md`](display_drivers_spi.md)、
> [`display_drivers_i80.md`](display_drivers_i80.md) 和
> [`display_drivers_rgb.md`](display_drivers_rgb.md)。

### RGB565 颜色格式

`gfx.c` 将所有颜色都作为 16 位 RGB565（`uint16_t`）接收。`gfx_hline()` 在写入
SPI/I80 行缓冲区之前会在内部进行字节交换，因此调用方始终传入原生 RGB565 值。请使用
`gfx.h` 中定义的 `GFX_RGB565(r, g, b)` 宏：

```c
#define GFX_RGB565(r, g, b) \
    (uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3))
```

---

## 8. 快照集成

当定义了 `ENABLE_SNAPSHOT` 时，factory_snapshot 模块（由 BOOT 按钮触发）可以在任意时刻
将 `.raw` 像素转储捕获到 SD 卡。由于 `gfx_snapshot_begin()` 挂载在 `gfx.c` 中所有绘图调用
都会使用的同一条 `gfx_flush()` 路径上，因此在刷写过程中拍摄的快照能够以零额外渲染代码
准确地复制当前显示状态。

```mermaid
sequenceDiagram
    participant BTN as BOOT 按钮中断服务程序
    participant FSN as factory_snapshot
    participant GFX as factory_graphics（gfx.c）
    participant SD as SD 卡
    participant VF as factory_visual_feedback

    BTN->>FSN: snapshot_take()
    FSN->>GFX: gfx_snapshot_begin("/sdcard/snap.raw")
    Note over GFX: 写入宽度 + 高度头信息\n用黑色像素预填充文件\n启用双输出模式

    FSN->>VF: draw_flashing_screen() + draw_progress(last_percent)
    Note over VF: 重新渲染完整的当前帧
    VF->>GFX: gfx_hline / gfx_fill_rect / …
    GFX->>SD: 将每次 flush 调用同时镜像到 .raw 文件
    GFX-->>LCD: （也照常发送到显示屏）

    FSN->>GFX: gfx_snapshot_end()
    Note over GFX: 关闭 .raw 文件\n禁用双输出模式
```

### 快照安全的渲染要求

`draw_progress` 的设计是**始终重绘进度条轮廓**（而不仅仅是填充部分），这样由
`snapshot_take()` 触发的完整重绘就能重现完整的进度条，而不会留下孤立的填充矩形：

```c
/* Always draw outline — required for consistent snapshot full-redraw */
gfx_rect(bar_x, bar_y, bar_w, bar_h, COLOR_WHITE);
/* Then draw proportional fill */
gfx_fill_rect(bar_x + 3, bar_y + 3, fill_w, bar_h - 6, COLOR_GREEN);
```

---

## 9. 移植检查清单

在为出厂应用添加新的开发板时：

```mermaid
flowchart TD
    A["确定逻辑屏幕尺寸\n（原生纵向还是旋转后的横向？）"] --> B
    B["在 main.c 中设置 SCREEN_WIDTH / SCREEN_HEIGHT\n（旋转后的逻辑方向）"] --> C
    C["选择缩放方案\n（见 §5 表格）"] --> D
    D["设置 FONT_WIDTH / FONT_HEIGHT\nBTN_CIRCLE_R\nMENU_START_Y / MENU_ITEM_H\nSTATUS_Y 公式"] --> E
    E{"逻辑宽度 > 约 500 px？"}
    E -->|"是 - 宽画布"| F["使用基于中点的命中检测\nboundary_1_2 = (CX1 + CX2) / 2\nboundary_2_3 = (CX2 + CX3) / 2"]
    E -->|"否 - 窄画布"| G["使用 SCREEN_WIDTH / 3 命中检测"]
    F --> H["验证 draw_check_mark\n能容纳在 BTN_CIRCLE_R 内\n（最大像素跨度 ≤ 2 × r）"]
    G --> H
    H --> I["构建出厂应用\n烧录并目视验证所有区域"]
```

**每块开发板需要验证的关键偏移量：**

| 检查项 | 检查内容 |
|-------|-----------------|
| `draw_progress` 进度条 | 完全可见；未被 `STATUS_Y` 或按钮栏裁切 |
| `draw_result` 文本 | 在 `SCREEN_HEIGHT/2 + 93` 处可见；不与按钮栏重叠 |
| `draw_sd_indicators` 右边缘 | 右对齐的标签不会超出屏幕宽度 |
| `draw_check_mark` 顶点 | 交汇行与 BTN_CIRCLE_R 的视觉中心对齐 |
| `draw_circle` 双环 | `BTN_CIRCLE_R` 与 `BTN_CIRCLE_R − 1` 处的两个圆环都完全位于屏幕内 |
