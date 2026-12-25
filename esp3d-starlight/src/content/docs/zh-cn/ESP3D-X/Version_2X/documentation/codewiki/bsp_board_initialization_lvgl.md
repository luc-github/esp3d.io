---
title: "BSP 开发板初始化 — LVGL 子系统"
---

# BSP 开发板初始化 — LVGL 子系统

本文档介绍开发板支持包（BSP）中的 **LVGL 初始化层**。它描述了各受支持的开发板如何启动 LVGL 图形库：帧缓冲区分配、节拍定时器设置、显示刷新（flush）连接以及输入设备注册。它是 [`bsp_board_initialization.md`](bsp_board_initialization.md) 的一个子模块。

---

## 目录

1. [用途](#1-用途)
2. [在 BSP 层级中的位置](#2-在-bsp-层级中的位置)
3. [受支持的开发板](#3-支持的开发板)
4. [核心函数](#4-核心函数)
   - [`init_lvgl()`](#41-init_lvgl)
   - [`increase_lvgl_tick()`](#42-increase_lvgl_tick)
5. [LVGL 初始化流程](#5-lvgl-初始化流程)
6. [显示接口变体](#6-显示接口变体)
   - [SPI 面板](#61-spi-屏幕)
   - [Intel 8080（i80）面板](#62-intel-8080i80面板)
   - [RGB 并行面板](#63-rgb-并口屏)
7. [帧缓冲区分配策略](#7-帧缓冲区分配策略)
8. [节拍定时器](#8-节拍定时器)
9. [输入设备注册](#9-输入设备注册)
10. [与 Activity Manager 的集成](#10-活动管理器集成)
11. [与 Snapshot 功能的集成](#11-快照功能集成)
12. [导出的访问器](#12-导出的访问接口)
13. [与 LVGL 任务循环的集成](#13-与-lvgl-任务循环的集成)
14. [开发板对比矩阵](#14-开发板对比矩阵)
15. [并发与线程安全](#15-并发与线程安全)
16. [相关模块](#16-相关模块)

---

## 1. 用途

`bsp_board_initialization_lvgl` 模块只负责一件事：在物理显示硬件完成初始化之后，将 LVGL 带入**可渲染状态**。具体来说，它会：

- 调用 `lv_init()` 来初始化 LVGL 库。
- 创建 LVGL 逻辑对象 `lv_display_t`，并将其与硬件面板句柄关联。
- 从最合适的存储区域（支持 DMA 的 IRAM/PSRAM 或 SPIRAM）分配绘制缓冲区，并配置 LVGL 的部分渲染流水线。
- 安装一个周期性 `esp_timer`，调用 `lv_tick_inc()` 来推进 LVGL 内部的毫秒时钟。
- 连接与开发板相匹配的刷新完成机制（SPI 回调、i80 ISR 回调或 RGB VSYNC 信号量），以便在正确的时机调用 LVGL 的 `lv_display_flush_ready()`。
- 根据开发板的特性标志，注册所有逻辑输入设备（`lv_indev_t`）——触摸、按键、编码器、开关和电位器。

它**不**管理显示硬件驱动（由 [`bsp_board_initialization.md`](bsp_board_initialization.md) 的显示部分处理），也不管理触摸控制器驱动。这些层先运行；`init_lvgl()` 使用它们已经初始化好的句柄。

---

## 2. 在 BSP 层级中的位置

```mermaid
graph TD
    HAL["硬件抽象层（BSP）"]
    BI["bsp_board_initialization"]
    LVGL["bsp_board_initialization_lvgl ← 当前模块"]
    DISP["bsp_board_initialization_display"]
    TOUCH["bsp_board_initialization_touch"]
    INPUTS["bsp_board_initialization_inputs"]
    CTRL["bsp_control_events"]
    DRV_SPI["display_drivers_spi"]
    DRV_I80["display_drivers_i80"]
    DRV_RGB["display_drivers_rgb"]
    TC["bsp_touch_controllers"]

    HAL --> BI
    BI --> LVGL
    BI --> DISP
    BI --> TOUCH
    BI --> INPUTS
    BI --> CTRL
    DISP --> DRV_SPI
    DISP --> DRV_I80
    DISP --> DRV_RGB
    TOUCH --> TC

    style LVGL fill:#4a90d9,color:#fff,stroke:#2c5f8a
```

`board_init()`（位于 [`bsp_board_initialization.md`](bsp_board_initialization.md)）负责协调调用顺序：

```
activity_manager_init()
→ backlight_configure()          [optional, ESP3D_BRIGHTNESS_CONTROL_FEATURE]
→ <display driver configure>     (display driver layer)
→ init_touch_controller()        (touch layer)
→ init_lvgl()                    ← THIS MODULE
→ control_events_init()          (control events layer)
→ backlight_set(default level)   [optional]
```

`init_lvgl()` 必须在显示驱动和触摸控制器初始化完成**之后**运行，因为它会查询它们的句柄。

---

## 3. 支持的开发板

| 开发板 ID | 显示驱动 | 接口 | 触摸 IC | 额外输入 |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 | RGB 并行 | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 | Intel 8080 | FT5x06 | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 i80 | Intel 8080 | FT5x06 | — |
| `pibot_pendant_v1_0` | ILI9341 | SPI | FT6336U | 按键（3 个）、编码器、开关（4 档）、电位器 |

---

## 4. 核心函数

### 4.1 `init_lvgl()`

**签名：** `static esp_err_t init_lvgl(void)`  
**作用域：** `static` —— 各开发板 `board_init.c` 内部。

该函数执行完整的 LVGL 初始化流程。它在 `board_init()` 过程中被调用一次，成功时返回 `ESP_OK`，失败时返回特定的 `esp_err_t` 错误码。任何失败都是致命的：`board_init()` 会向上传递该错误，固件将不会启动。

**职责：**

| 步骤 | LVGL / ESP-IDF API | 说明 |
|---|---|---|
| 1. 库初始化 | `lv_init()` | 必须是第一个 LVGL 调用 |
| 2. 获取面板句柄 | 开发板特定的获取函数 | 例如 `ili9341_spi_get_panel_handle()` |
| 3. 创建显示器 | `lv_display_create(W, H)` | 逻辑显示对象 |
| 4. 分配缓冲区 | `heap_caps_malloc()` | 视开发板而定，使用 DMA 或 SPIRAM |
| 5. 配置缓冲区 | `lv_display_set_buffers()` | 部分渲染模式 |
| 6. 设置颜色格式 | `lv_display_set_color_format()` | 始终为 `LV_COLOR_FORMAT_RGB565` |
| 7. 设置刷新回调 | `lv_display_set_flush_cb()` | 指向 `lvgl_flush_cb` |
| 8. 创建 tick 定时器 | `esp_timer_create()` + `esp_timer_start_periodic()` | 每 `LVGL_TICK_PERIOD_MS` 毫秒触发一次 |
| 9. 注册刷新完成机制 | 与接口相关 | SPI 回调 / i80 中断服务程序 / RGB VSYNC 信号量 |
| 10. 注册输入设备 | 每个设备调用一次 `lv_indev_create()` | 若定义了 `ESP3D_TOUCH_FEATURE`，则触摸设备始终存在 |

### 4.2 `increase_lvgl_tick()`

**签名：** `static void increase_lvgl_tick(void *arg)`  
**调用方：** `esp_timer` 周期回调 —— 运行在高优先级定时器任务中，**而非** LVGL 任务。

```c
static void increase_lvgl_tick(void *arg)
{
    lv_tick_inc(LVGL_TICK_PERIOD_MS);
}
```

这是该模块中最简单的函数。它推进 LVGL 的单调递增毫秒计数器。LVGL 内部使用它来实现动画、消抖和定时器调度。定时器周期（`LVGL_TICK_PERIOD_MS`）在 `tasks_def.h` 中定义，通常为 **5 ms**。

> ⚠️ **关键约束：** `lv_tick_inc()` 是唯一可以从 LVGL 任务之外安全调用的 LVGL API。所有其他 LVGL 调用都需要持有 `lvgl_api_lock`。本函数有意不获取该锁。

---

## 5. LVGL 初始化流程

```mermaid
flowchart TD
    START([已调用 board_init]) --> ACT[activity_manager_init]
    ACT --> BL[backlight_configure\n将亮度设置为 0]
    BL --> DRVCFG[显示驱动配置\n例如 ili9341_spi_configure]
    DRVCFG --> TCH[init_touch_controller]
    TCH --> INIT_LVGL

    subgraph INIT_LVGL["init_lvgl()"]
        direction TB
        LI[lv_init]
        LI --> PH[从显示驱动\n获取面板句柄]
        PH --> CD[lv_display_create 宽 x 高 像素]
        CD --> ALLOC

        subgraph ALLOC["缓冲区分配"]
            direction LR
            SB[单缓冲区\nheap_caps_malloc buf1]
            DB[双缓冲区\nheap_caps_malloc buf1 和 buf2]
            SB -.->|DISPLAY_USE_DOUBLE_BUFFER_FLAG| DB
        end

        ALLOC --> SBF[lv_display_set_buffers\nPARTIAL 渲染模式]
        SBF --> SCF[lv_display_set_color_format RGB565]
        SCF --> SFC[lv_display_set_flush_cb lvgl_flush_cb]
        SFC --> TIMER[esp_timer_create 加 start\n每 N ms 调用 increase_lvgl_tick]
        TIMER --> FLUSH_DONE

        subgraph FLUSH_DONE["刷新完成机制"]
            direction TB
            SPI_CB["SPI：注册 on_color_trans_done\n→ notify_lvgl_flush_ready"]
            I80_CB["i80：注册 i80_flush_ready_cb\n→ lv_display_flush_ready"]
            RGB_SEM["RGB：注册 on_vsync\n→ VSYNC 信号量对"]
        end

        FLUSH_DONE --> INDEV[注册 lv_indev_t\n触摸 / 按键 / 编码器 / 开关 / 旋钮]
        INDEV --> DONE([返回 ESP_OK])
    end

    INIT_LVGL --> CEI[control_events_init]
    CEI --> BL2[backlight_set 设为默认亮度]
    BL2 --> FINISH([board_init 完成])
```

---

## 6. 显示接口变体

三种显示总线类型都在 `init_lvgl()` 内部处理，但刷新完成的信号方式差异很大。

### 6.1 SPI 屏幕

**开发板：** `esp32s3_bzm_tft35_gt911`（ST7796）、`pibot_pendant_v1_0`（ILI9341）

对于 SPI，ESP-IDF 的 `esp_lcd` 层提供了一个 `on_color_trans_done` 回调，当 DMA 传输完成时由 SPI 中断服务程序（ISR）触发。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务
    participant FCB as lvgl_flush_cb
    participant HW as SPI DMA 硬件
    participant ISR as on_color_trans_done 中断服务程序
    participant NLF as notify_lvgl_flush_ready

    LVGL->>FCB: lv_timer_handler 触发刷新
    FCB->>HW: esp_lcd_panel_draw_bitmap()
    Note over HW: DMA 传输进行中
    HW-->>ISR: 传输完成中断
    ISR->>NLF: 回调被触发
    NLF->>LVGL: lv_display_flush_ready(disp)
    Note over LVGL: 下一个渲染周期可以开始
```

回调在 `init_lvgl()` 中注册：

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

回调本身非常简洁——它只是使用作为 `user_ctx` 传入的显示句柄，将刷新就绪通知转发给 LVGL：

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);
    return false;
}
```

### 6.2 Intel 8080（i80）面板

**开发板：** `esp32s3_hmi43v3`（RM68120）、`esp32s3_zx3d50ce02s_usrc_4832`（ST7796 i80）

i80 总线驱动通过一个直接的 void 回调指针（而不是 `esp_lcd_panel_io_callbacks_t`）通知 BSP，BSP 在配置显示驱动时注册该指针。显示驱动模块在其 ISR 上下文中调用 `i80_flush_ready_cb()`。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务
    participant FCB as lvgl_flush_cb
    participant DRV as i80 显示驱动
    participant ISR as DMA 完成中断服务程序
    participant CB as i80_flush_ready_cb

    LVGL->>FCB: lv_timer_handler 触发刷新
    FCB->>DRV: esp_lcd_panel_draw_bitmap()
    Note over DRV: i80 DMA 传输
    DRV-->>ISR: 传输完成
    ISR->>CB: i80_flush_ready_cb()
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
```

该回调直接使用模块级的静态 `lvgl_display` 指针（它没有 `user_ctx`）：

```c
static void i80_flush_ready_cb(void)
{
    lv_display_flush_ready(lvgl_display);
}
```

> 这就是为什么 `lvgl_display` 必须在显示驱动发出任何传输之前完成初始化。实际上，`i80_flush_ready_cb` 只会在 `init_lvgl()` 设置好 `lvgl_display` 之后才触发。

### 6.3 RGB 并口屏

**开发板：** `esp32s3_8048s070c`（EK9716）

RGB 屏由单个共享帧缓冲区持续输出像素数据。LVGL 将渲染好的图块写入该缓冲区，而此时屏幕正在主动扫描——若没有同步机制，就会出现可见的画面撕裂。解决方案是使用一对 **VSYNC 信号量**：

| 信号量 | 方向 | 含义 |
|---|---|---|
| `sem_gui_ready` | LVGL → ISR | LVGL 表示已完成图块写入 |
| `sem_vsync_end` | ISR → LVGL | ISR 表示 VSYNC 消隐期已到 |

```mermaid
sequenceDiagram
    participant LVGL as LVGL 任务（核心 1）
    participant FCB as lvgl_flush_cb
    participant PANEL as RGB 面板 DMA
    participant ISR as disp_on_vsync_event（ISR）

    Note over PANEL: 持续扫描帧缓冲区
    LVGL->>FCB: 渲染图块就绪，触发刷新
    FCB->>FCB: 可选：lv_draw_sw_rgb565_swap
    FCB->>sem_gui_ready: xSemaphoreGive（图块就绪）
    ISR-->>sem_gui_ready: xSemaphoreTakeFromISR（等待图块）
    Note over ISR: VSYNC 消隐间隔开始
    ISR->>sem_vsync_end: xSemaphoreGiveFromISR
    FCB->>sem_vsync_end: xSemaphoreTake（阻塞直到 VSYNC）
    FCB->>PANEL: esp_lcd_panel_draw_bitmap（安全窗口）
    FCB->>LVGL: lv_display_flush_ready
```

两个信号量都在 `init_lvgl()` 中创建为二值信号量：

```c
sem_vsync_end = xSemaphoreCreateBinary();
sem_gui_ready = xSemaphoreCreateBinary();
```

VSYNC 回调注册在 RGB 面板上：

```c
esp_lcd_rgb_panel_event_callbacks_t cbs = {
    .on_vsync = disp_on_vsync_event,
};
esp_lcd_rgb_panel_register_event_callbacks(disp_panel, &cbs, NULL);
```

> ⚠️ **内存说明：** 在 `esp32s3_8048s070c` 上，绘制缓冲区从 **SPIRAM**（`MALLOC_CAP_SPIRAM`）分配，因为大型 RGB 帧缓冲区耗尽了具备 DMA 能力的 IRAM。其他所有开发板都使用 `MALLOC_CAP_DMA`。

---

## 7. 帧缓冲区分配策略

LVGL 以**部分渲染模式**（`LV_DISPLAY_RENDER_MODE_PARTIAL`）运行。它每次将一个矩形图块渲染到绘制缓冲区中，然后将其刷新到硬件。因此，缓冲区大小的设定是在内存占用与刷新频率之间进行权衡。

```mermaid
graph LR
    subgraph "缓冲区大小计算"
        direction TB
        W["DISPLAY_WIDTH_PX"]
        L["DISPLAY_BUFFER_LINES_NB\n或 DISP_BUF_SIZE_BYTES"]
        C["sizeof(lv_color16_t) = 2 字节"]
        W --> SIZE["draw_buf_size\n= W x 行数 x 2"]
        L --> SIZE
        C --> SIZE
    end

    subgraph "内存区域选择"
        direction TB
        DMA["MALLOC_CAP_DMA\nSPI 和 i80 开发板"]
        PSRAM["MALLOC_CAP_SPIRAM\nRGB 开发板：仅 8048s070c"]
    end

    subgraph "缓冲区数量"
        direction TB
        SINGLE["单缓冲区\nbuf2 = NULL"]
        DOUBLE["双缓冲区\nDISPLAY_USE_DOUBLE_BUFFER_FLAG"]
    end

    SIZE --> DMA
    SIZE --> PSRAM
    DMA --> SINGLE
    DMA --> DOUBLE
    PSRAM --> SINGLE
    PSRAM --> DOUBLE
```

**双缓冲**（`DISPLAY_USE_DOUBLE_BUFFER_FLAG`）允许 LVGL 在一个缓冲区中渲染，同时由 DMA 传输另一个缓冲区，从而以绘制缓冲区内存消耗翻倍为代价提升吞吐量。

所有分配失败都会被检查并记录日志：

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
if (!lvgl_buf1) {
    esp3d_log_e("Failed to allocate draw buffer 1");
    return ESP_ERR_NO_MEM;
}
```

如果启用双缓冲时第二个缓冲区分配失败，会在返回前释放 `lvgl_buf1`，以防止内存泄漏。

---

## 8. 节拍定时器

LVGL 需要一个单调递增的毫秒计数器来驱动定时器、动画和输入消抖。

```mermaid
sequenceDiagram
    participant ET as esp_timer（高优先级任务）
    participant TK as increase_lvgl_tick
    participant LV as LVGL 内部机制
    participant UIT as tft_ui_task
    participant LH as lv_timer_handler

    loop 每 LVGL_TICK_PERIOD_MS（通常为 5 ms）
        ET->>TK: 触发回调
        TK->>LV: lv_tick_inc(LVGL_TICK_PERIOD_MS)
    end

    loop UI 任务循环（约 5-100 ms 自适应延迟）
        UIT->>LH: lv_timer_handler()
        LH->>LV: 检查 lv_tick_get() 是否有到期的定时器
        LH-->>UIT: 返回距下一个到期定时器的毫秒数
    end
```

该定时器在 `init_lvgl()` 中创建并启动一次：

```c
const esp_timer_create_args_t lvgl_tick_timer_args = {
    .callback = &increase_lvgl_tick,
    .name     = "lvgl_tick"
};
esp_timer_create(&lvgl_tick_timer_args, &lvgl_tick_timer);
esp_timer_start_periodic(lvgl_tick_timer, LVGL_TICK_PERIOD_MS * 1000); // period in µs
```

`LVGL_TICK_PERIOD_MS` 在 `tasks_def.h` 中定义。`esp_timer` 由一个专用的 FreeRTOS 任务以高优先级触发，独立于 LVGL 任务。这保证了即使 `lv_timer_handler()` 被延迟，LVGL 的时钟仍能继续推进。

---

## 9. 输入设备注册

输入设备在 `init_lvgl()` 的末尾注册。每个 LVGL 输入设备（`lv_indev_t`）都会被创建，设置其类型和读取回调，并绑定到逻辑显示屏。

```mermaid
graph TD
    INIT[init_lvgl 结束]

    subgraph "所有带 ESP3D_TOUCH_FEATURE 的板卡"
        T["lv_indev_create\nlv_indev_set_type → LV_INDEV_TYPE_POINTER\nlv_indev_set_read_cb → touch_read_cb\nread timer period = 10 ms"]
    end

    subgraph "仅 pibot_pendant_v1_0"
        B["LV_INDEV_TYPE_BUTTON\nbutton_read_cb\n3 virtual points at -1,-1"]
        E["LV_INDEV_TYPE_ENCODER\nencoder_read_cb\nAdaptive speed throttle"]
        SW["LV_INDEV_TYPE_BUTTON\nswitch_read_cb\n4 virtual points at -1,-1"]
        P["LV_INDEV_TYPE_POINTER\npotentiometer_read_cb\nAdaptive ADC threshold"]
    end

    INIT --> T
    INIT --> B
    INIT --> E
    INIT --> SW
    INIT --> P
```

**触摸轮询速率**明确设置为 10 ms（覆盖 LVGL 的默认刷新周期），以避免遗漏快速的按下/释放周期：

```c
lv_timer_set_period(lv_indev_get_read_timer(touch_indev), 10);
```

**按键与开关设备**使用 `LV_INDEV_TYPE_BUTTON`，虚拟点坐标为 `{-1, -1}` —— 事件通过 `lv_obj_send_event()` 直接派发到当前活动屏幕，绕过 LVGL 的命中测试机制。读取回调的实现位于 [`bsp_board_initialization_inputs.md`](bsp_board_initialization_inputs.md)。

**编码器**采用自适应速度模型：测量事件之间的间隔，并与三个速度阈值（`ENCODER_SPEED_THRESHOLD_SLOW/NORMAL/FAST_MS`）比较，从而选择 80 / 40 / 20 / 10 ms 的最小间隔。每次读取回调调用最多派发 5 个事件，以防 LVGL 过载。

**电位器**采用自适应 ADC 阈值：在可配置的不活动时段（`POT_INACTIVITY_THRESHOLD_MS`）之后应用更高的阈值（`POT_WAKE_THRESHOLD_MAPPED`），以在旋钮未被转动时抑制 ADC 噪声振荡。方向变化检测会在活跃使用期间降低阈值，以实现快速响应。

---

## 10. 活动管理器集成

每个输入读取回调都与 `activity_manager` 集成，以实现屏幕调暗 / 唤醒流程。该模式在所有输入类型中保持一致：

```mermaid
flowchart TD
    READ[读取原始硬件状态]
    TRANSITION{检测到状态\n转换？}
    PROCESS[activity_process_event]
    WAKEUP{返回 false？\n系统处于休眠状态}
    CONSUME[消费事件\ndata.state = RELEASED\n设置 consumed_for_wakeup = true]
    NORMAL[正常上报事件\ndata.state = PRESSED 或 KEY]
    RELEASE_CHECK{释放已被\n消费的按下？}
    IGNORE[忽略释放\n清除 consumed_for_wakeup]
    REPORT_RELEASE[正常上报释放\n调用 activity_process_event]
    NOOP[仅上报当前状态\n不发送活动通知]

    READ --> TRANSITION
    TRANSITION -->|无状态转换| NOOP
    TRANSITION -->|新的按下或按键| PROCESS
    PROCESS --> WAKEUP
    WAKEUP -->|是 - 唤醒按下| CONSUME
    WAKEUP -->|否 - 普通按下| NORMAL
    TRANSITION -->|释放| RELEASE_CHECK
    RELEASE_CHECK -->|是 - 已被消耗| IGNORE
    RELEASE_CHECK -->|否 - 普通释放| REPORT_RELEASE
```

关键不变量：**唤醒后的第一次触摸/按下会被消耗掉，绝不会转发给 LVGL**。这样可以避免用户只想唤醒屏幕时发生误操作。静态变量 `touch_consumed_for_wakeup`（多按键开发板则使用 `button_consumed_for_wakeup[]`）会在多次读取回调调用之间跟踪这一状态。

---

## 11. 快照功能集成

当在编译时启用 `ESP3D_SNAPSHOT_FEATURE` 时，`lvgl_flush_cb` 会在像素数据被刷新时将其拦截并写入文件。这样可以在不执行单独 DMA 回读操作的情况下捕获原始帧缓冲区内容。

```mermaid
flowchart LR
    FCB[lvgl_flush_cb 被调用] --> SNP{g_snapshot.ongoing？}
    SNP -->|否| SKIP[Proceed with\nnormal flush]
    SNP -->|是| MUTEX[xSemaphoreTake\ng_snapshot.mutex timeout=0]
    MUTEX -->|未获取| SKIP
    MUTEX -->|已获取| WRITE[Write pixel data in\n120-byte chunks to\ng_snapshot.file]
    WRITE --> CHECK{bytes_written\n== total_bytes?}
    CHECK -->|出错或 ferror| ERR[Set error flag\nClear ongoing flag]
    CHECK -->|OK| COUNT[递增 captured_pixels]
    COUNT --> COMPLETE{captured_pixels\n>= expected_pixels?}
    COMPLETE -->|是| DONE[清除进行中标志\n快照完成]
    COMPLETE -->|否| REL[xSemaphoreGive\n继续捕获]
    DONE --> REL
    ERR --> REL
    REL --> SKIP
```

快照以 **120 字节块** 的方式写入，以避免在刷新回调中产生较大的栈分配。互斥锁以非阻塞方式获取（`timeout = 0`），这样一次未完成的刷新就不会阻塞 LVGL 任务；在这种情况下，该数据块会被静默跳过。

关于快照状态机（`g_snapshot`、`snapshot_state_t`）的更多细节，请参见 BSP 快照头文件 `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`。

---

## 12. 导出的访问接口

每块开发板的 `board_init.c` 都对外暴露了一组 `extern` C 函数，使上层 UI 层（`ESP3DXUi`、`tft_ui_task`）能够在不依赖内部静态变量的情况下与 LVGL 交互：

| 函数 | 返回值 | 保护条件 | 用途 |
|---|---|---|---|
| `get_lvgl_display()` | `lv_display_t *` | `ESP3D_DISPLAY_FEATURE` | LVGL 的逻辑显示对象 |
| `get_lvgl_lock()` | `_lock_t *` | `ESP3D_DISPLAY_FEATURE` | 用于所有 LVGL API 调用的互斥锁 |
| `get_touch_indev()` | `lv_indev_t *` | `ESP3D_TOUCH_FEATURE` | 触摸输入设备句柄 |
| `get_button_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 按键输入设备（仅 pibot） |
| `get_encoder_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 编码器输入设备（仅 pibot） |
| `get_switch_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_SWITCH_FEATURE` | 开关输入设备（仅 pibot） |
| `get_potentiometer_indev()` | `lv_indev_t *` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 电位器输入设备（仅 pibot） |

当 `ESP3D_DISPLAY_FEATURE` 被禁用或相应的特性标志未设置时，所有访问接口都返回 `NULL`，从而让调用方可以在运行时检查硬件是否可用。

---

## 13. 与 LVGL 任务循环的集成

在 `board_init()` 返回之后，`ESP3DXUi` 会创建 `tft_ui_task`（定义于 `main/display/esp3d_x_ui.cpp`）。该任务是**唯一**调用 `lv_timer_handler()` 的上下文。

```mermaid
sequenceDiagram
    participant BI as board_init()
    participant XUI as ESP3DXUi
    participant UIT as tft_ui_task（核心 1）
    participant LOCK as lvgl_api_lock
    participant LH as lv_timer_handler
    participant TICK as increase_lvgl_tick（定时器 ISR）

    BI->>BI: init_lvgl() 完成
    Note over BI: LVGL 就绪，tick 定时器运行中
    BI-->>XUI: board_init 返回 ESP_OK
    XUI->>UIT: xTaskCreatePinnedToCore（核心 1）

    loop 每 5-100 毫秒（自适应）
        TICK->>TICK: lv_tick_inc(LVGL_TICK_PERIOD_MS)
        UIT->>LOCK: _lock_acquire(lvgl_lock)
        UIT->>UIT: esp3dXValues.handle()
        UIT->>LH: lv_timer_handler()
        LH-->>UIT: 距下次定时器的毫秒数
        UIT->>LOCK: _lock_release(lvgl_lock)
        UIT->>UIT: vTaskDelay(clamped 5-100 ms)
    end
```

`tft_ui_task` 还会在首次完整渲染完成后通过 `notifyFirstFrameRendered()` 通知启动流程，从而解除那些必须等待屏幕可见的启动逻辑的阻塞。

---

## 14. 开发板对比矩阵

| 属性 | `8048s070c` | `bzm_tft35_gt911` | `hmi43v3` | `zx3d50ce02s` | `pibot_pendant_v1_0` |
|---|---|---|---|---|---|
| 显示接口 | RGB | SPI | i80 | i80 | SPI |
| 显示驱动 | EK9716 | ST7796 | RM68120 | ST7796 i80 | ILI9341 |
| 刷新完成机制 | VSYNC 信号量 | SPI DMA 回调 | i80 ISR 回调 | i80 ISR 回调 | SPI DMA 回调 |
| 缓冲区内存 | SPIRAM | DMA IRAM | DMA IRAM | DMA IRAM | DMA IRAM |
| 双缓冲区 | 可配置 | 可配置 | 可配置 | 可配置 | 可配置 |
| 触摸 IC | GT911 | GT911 | FT5x06 | FT5x06 | FT6336U |
| 触摸坐标缩放 | 缩放到 DISPLAY_W/H | 直接 | 直接 | 直接 | 直接 |
| 已注册按键 | — | — | — | — | 3 |
| 已注册编码器 | — | — | — | — | ✓ |
| 已注册四档开关 | — | — | — | — | ✓ |
| 已注册电位器 | — | — | — | — | ✓ |
| 需要 IO 扩展器 | — | — | TCA9554 | — | — |
| `bsp_accessFs/releaseFs` | ✓ PCLK 节流 | — | — | — | — |

### `bsp_accessFs` / `bsp_releaseFs`（仅 RGB 面板）

在 `esp32s3_8048s070c` 上启用 `ESP3D_PATCH_FS_ACCESS_RELEASE` 后，SD 卡访问会将 RGB 面板的像素时钟降至 `DISPLAY_PATCH_FS_FREQ_HZ`，以避免总线冲突，并在释放时恢复到 `DISPLAY_PCLK_FREQ_HZ`。每次切换之后都会执行一次短暂的 `vTaskDelay`。这些函数由文件系统层调用，并不属于 `init_lvgl()` 本身。

---

## 15. 并发与线程安全

```mermaid
graph TD
    subgraph 核心 0
        C0["Network / BT / Serial tasks\n(no LVGL access)"]
    end

    subgraph 核心 1
        UIT["tft_ui_task\nlv_timer_handler - requires lock\nesp3dXValues.handle - requires lock"]
    end

    subgraph "Timer task (高优先级)"
        TK["increase_lvgl_tick\nlv_tick_inc - no lock needed\nISR-safe by LVGL design"]
    end

    subgraph ISR 上下文
        ISR1["SPI on_color_trans_done\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR2["i80_flush_ready_cb\n→ lv_display_flush_ready\nISR-safe LVGL call"]
        ISR3["disp_on_vsync_event\n→ xSemaphoreGiveFromISR\nFreeRTOS ISR API only"]
    end

    LOCK["lvgl_api_lock\n_lock_t (C11 mutex)"]

    UIT -->|之前获取 / 之后释放| LOCK
    TK -.->|无需加锁| LOCK
    ISR1 -.->|ISR 安全的 LVGL 调用| LOCK
    ISR2 -.->|ISR 安全的 LVGL 调用| LOCK
    ISR3 -.->|未进行 LVGL 调用| LOCK
```

**开发者规则：**

1. **`lv_tick_inc()`** —— 可在任何上下文中安全调用，包括 ISR，无需加锁。
2. **`lv_display_flush_ready()`** —— LVGL 文档说明在 ISR 上下文中调用它是安全的。
3. **所有其他 `lv_*` API** —— 必须在持有 `lvgl_api_lock` 的情况下调用（`_lock_acquire` / `_lock_release`）。
4. **切勿在 `board_init()` 中直接调用 LVGL** —— `init_lvgl()` 只负责建立相关结构，不会启动渲染循环。此时 `tft_ui_task` 尚未启动，因此初始化期间不需要加锁。
5. **不要在输入读取回调中执行重量级操作** —— 它们会在持有 LVGL 锁的情况下于 `lv_timer_handler()` 内执行，直接影响帧率。参见 `CLAUDE.md` 中的 LVGL 约束说明。

---

## 16. 相关模块

| 模块 | 关系 |
|---|---|
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | 父级 —— 在 `board_init()` 中统筹调用 `init_lvgl()` |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | 依赖 —— 提供 ILI9341 / ST7796 面板与 IO 句柄，供 `init_lvgl()` 使用 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | 依赖 —— 提供 RM68120 / ST7796-i80 面板句柄以及 flush-ready 通知 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | 依赖 —— 提供 EK9716 RGB 面板句柄 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | 依赖 —— GT911、FT5x06、FT6336U 驱动在 `init_lvgl()` 之前完成初始化 |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | 依赖 —— `phy_buttons`、`phy_encoder`、`phy_switch`、`phy_potentiometer` 驱动 |
| [`bsp_control_events.md`](bsp_control_events.md) | 同级 —— 定义 `control_event_t`，即输入回调中使用的自定义 LVGL 事件码 |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | 依赖 —— `hmi43v3` 上的 TCA9554 扩展器必须在触摸与显示之前就绪 |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | 依赖 —— 触摸控制器初始化所使用的 I2C 总线驱动（`bus_i2c_init`） |
| [`bsp.md`](bsp.md) | 顶层 BSP 概述 —— 完整的硬件抽象层地图 |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 架构参考 —— SPI 与 RGB 驱动模型、方向计算、`gfx.c` 像素约定 |
