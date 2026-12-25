---
title: "PiBot Pendant v1.0 — 板级支持包（BSP）"
---

# PiBot Pendant v1.0 — 板级支持包（BSP）

`pibot_pendant_v1_0_bsp` 模块是 **PiBot CNC Pendant v1.0** 开发板的硬件抽象层。它初始化手持控制器上的每一个硬件部件——显示屏、触摸、物理按键、旋转编码器、4 位开关、模拟电位器、蜂鸣器和背光——并把每个外设接入 LVGL 输入设备子系统，使固件的其余部分只需处理纯粹的 UI 事件，而无需了解底层硬件的任何细节。

在受支持的开发板系列中，这是输入设备最丰富的 BSP：它是唯一一块同时支持电容触摸屏、物理按键、旋转编码器、多位开关和模拟电位器的开发板。

---

## 目录

1. [模块文件](#1-模块文件)
2. [硬件概述](#2-硬件概述)
3. [架构](#3-架构)
4. [组件详情](#4-组件详解)
   - 4.1 [board\_init.c — 主初始化](#41-board_initc--主初始化)
   - 4.2 [control\_event.h — 统一事件结构](#42-control_eventh--统一事件结构)
   - 4.3 [control\_types.c — 自定义 LVGL 事件注册](#43-control_typesc--自定义-lvgl-事件注册)
   - 4.4 [esp3d\_snapshot.h — 屏幕截图状态](#44-esp3d_snapshoth--屏幕捕获状态)
5. [初始化流程](#5-初始化顺序)
6. [输入子系统](#6-输入子系统)
   - 6.1 [电容触摸（FT6336U）](#61-电容触摸ft6336u)
   - 6.2 [物理按键](#62-物理按键)
   - 6.3 [旋转编码器](#63-旋转编码器)
   - 6.4 [4 位开关](#64-4-位置开关)
   - 6.5 [模拟电位器](#65-模拟电位器)
7. [显示管线](#7-显示流水线)
   - 7.1 [LVGL 刷新与 DMA 完成](#71-lvgl-刷新与-dma-完成)
   - 7.2 [屏幕快照功能](#72-屏幕快照功能)
8. [Activity Manager 集成](#8-活动管理器集成)
9. [自定义 LVGL 事件](#9-自定义-lvgl-事件)
10. [功能开关](#10-功能标志)
11. [依赖项](#11-依赖项)
12. [相关模块](#12-相关模块)

---

## 1. 模块文件

| 文件 | 用途 |
|------|---------|
| `boards/pibot_pendant_v1_0/components/bsp/board_init.c` | 板级主初始化；所有 LVGL 回调 |
| `boards/pibot_pendant_v1_0/components/bsp/control_event.h` | `control_event_t` — 所有输入事件的统一载荷 |
| `boards/pibot_pendant_v1_0/components/bsp/control_types.c` | 在运行时注册自定义 LVGL 事件码 |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | `snapshot_state_t` — 屏幕截图的状态结构体 |

---

## 2. 硬件概述

| 外设 | 型号 / 接口 | 功能开关 |
|-----------|-----------------|--------------|
| 显示屏 | ILI9341（SPI） | `ESP3D_DISPLAY_FEATURE` |
| 背光 | 通过 `disp_backlight` 的 PWM | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| 触摸 | FT6336U（I2C） | `ESP3D_TOUCH_FEATURE` |
| 物理按键 | 通过 `phy_buttons` 的 3 个 GPIO 按键 | `ESP3D_HARDWARE_BUTTONS_FEATURE` |
| 旋转编码器 | 通过 `phy_encoder` 的正交编码器（PCNT） | `ESP3D_HARDWARE_ENCODER_FEATURE` |
| 4 位开关 | 通过 `phy_switch` 的 4 个 GPIO 输入 | `ESP3D_HARDWARE_SWITCH_FEATURE` |
| 电位器 | 通过 `phy_potentiometer` 的 ADC | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` |
| 蜂鸣器 | 通过 `buzzer` 的 LEDC PWM（音量 = 占空比，`BUZZER_PWM_DUTY_PERCENT`） | `ESP3D_BUZZER_FEATURE` |

ILI9341 显示屏使用一条 SPI 总线（`disp_ili9341_spi` 驱动）。FT6336U 电容触摸控制器共享一条 I2C 总线（`bus_i2c`），该总线使用 `board_config.h` 中由 `TOUCH_SDA_PIN` / `TOUCH_SCL_PIN` 定义的引脚对进行初始化。

---

## 3. 架构

```mermaid
graph TD
    subgraph BSP["pibot_pendant_v1_0_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
        SN[esp3d_snapshot.h]
    end

    subgraph HW_Drivers["硬件驱动"]
        ILI[disp_ili9341_spi]
        BL[disp_backlight]
        FT[touch_ft6336u]
        I2C[bus_i2c]
        PENC[phy_encoder]
        PBTN[phy_buttons]
        PSWI[phy_switch]
        PPOT[phy_potentiometer]
        BUZ[buzzer]
    end

    subgraph LVGL_Layer["LVGL 层"]
        LDISP[lv_display]
        LINDEV_T[触摸输入设备]
        LINDEV_B[按键输入设备]
        LINDEV_E[编码器输入设备]
        LINDEV_S[开关输入设备]
        LINDEV_P[电位器输入设备]
    end

    subgraph App["应用层"]
        AM[activity_manager]
        UI[ESP3DXUi / UIManager]
        SCR[屏幕]
    end

    BI -->|配置| ILI
    BI -->|配置| BL
    BI -->|配置| FT
    BI -->|初始化 I2C 总线| I2C
    I2C --> FT
    BI -->|配置| PENC
    BI -->|配置| PBTN
    BI -->|配置| PSWI
    BI -->|配置| PPOT
    BI -->|配置| BUZ

    BI -->|lv_display_create| LDISP
    BI -->|lv_indev_create| LINDEV_T
    BI -->|lv_indev_create| LINDEV_B
    BI -->|lv_indev_create| LINDEV_E
    BI -->|lv_indev_create| LINDEV_S
    BI -->|lv_indev_create| LINDEV_P

    FT -.->|touch_ft6336u_read| LINDEV_T
    PBTN -.->|phy_buttons_read| LINDEV_B
    PENC -.->|phy_encoder_read| LINDEV_E
    PSWI -.->|phy_switch_read| LINDEV_S
    PPOT -.->|phy_potentiometer_read| LINDEV_P

    CE -->|有效载荷类型| LINDEV_B
    CE -->|有效载荷类型| LINDEV_E
    CE -->|有效载荷类型| LINDEV_S
    CE -->|有效载荷类型| LINDEV_P
    CT -->|注册自定义事件| LVGL_Layer

    LINDEV_T -->|LV_EVENT_PRESSED| SCR
    LINDEV_B -->|LV_EVENT_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_E -->|LV_EVENT_KEY + control_event_t| SCR
    LINDEV_S -->|LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t| SCR
    LINDEV_P -->|LV_EVENT_POTENTIOMETER_CHANGED + control_event_t| SCR

    BI -->|activity_manager_init| AM
    AM -.->|activity_process_event| LINDEV_T
    AM -.->|activity_process_event| LINDEV_B
    AM -.->|activity_process_event| LINDEV_E
    AM -.->|activity_process_event| LINDEV_S
    AM -.->|activity_process_event| LINDEV_P

    SN -.->|g_snapshot| BI

    UI -->|get_lvgl_display| BI
    UI -->|get_lvgl_lock| BI
    UI -->|get_touch_indev| BI
    UI -->|get_button_indev| BI
    UI -->|get_encoder_indev| BI
    UI -->|get_switch_indev| BI
    UI -->|get_potentiometer_indev| BI
```

---

## 4. 组件详解

### 4.1 `board_init.c` —— 主初始化

这一个文件就是手持控制器上所有硬件的入口点。它负责：

- **模块级静态变量**（全部由特性开关保护）：`lvgl_display`、`lvgl_buf1/2`、`lvgl_tick_timer`，以及每个输入设备对应一个 `lv_indev_t *`。
- **`board_init()`** —— 唯一由外层固件调用的函数（通过 `board_init.h`）。它按严格的依赖顺序执行完整的硬件初始化序列（见 §5）。
- **LVGL 刷新流水线** —— `lvgl_flush_cb()` + `notify_lvgl_flush_ready()`（见 §7）。
- **五个 LVGL 读取回调** —— 每个输入设备一个（见 §6）。
- **访问器函数** —— `get_lvgl_display()`、`get_lvgl_lock()`、`get_touch_indev()` 等，由 `ESP3DXUi` 在 UI 任务启动期间调用。

```c
// Public API exposed by board_init.c
esp_err_t      board_init(void);
const char    *board_get_name(void);
const char    *board_get_version(void);

lv_display_t  *get_lvgl_display(void);
_lock_t        *get_lvgl_lock(void);

lv_indev_t    *get_touch_indev(void);         // ESP3D_TOUCH_FEATURE
lv_indev_t    *get_button_indev(void);        // ESP3D_HARDWARE_BUTTONS_FEATURE
lv_indev_t    *get_encoder_indev(void);       // ESP3D_HARDWARE_ENCODER_FEATURE
lv_indev_t    *get_switch_indev(void);        // ESP3D_HARDWARE_SWITCH_FEATURE
lv_indev_t    *get_potentiometer_indev(void); // ESP3D_HARDWARE_POTENTIOMETER_FEATURE
```

### 4.2 `control_event.h` — 统一事件结构

所有非触摸输入设备（按键、编码器、开关、电位器）都使用统一的数据负载向当前活动的 LVGL 屏幕传递事件。该结构体的指针作为 `lv_obj_send_event()` 的 `user_data` 参数传入。

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL indev handle that originated this event
    uint32_t          btn_id;         // Button/switch channel index (0-based)
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / POINTER
    control_family_t  family_id;      // Which physical input family
    int32_t           steps;          // Encoder clicks (+-1) or potentiometer mapped value (0-100)
    uint32_t          press_duration; // Milliseconds since the corresponding PRESSED event
} control_event_t;
```

`control_family_t` 在 `control_types.h` 中声明，枚举了 `CONTROL_FAMILY_BUTTONS`、`CONTROL_FAMILY_ENCODER`、`CONTROL_FAMILY_SWITCH`、`CONTROL_FAMILY_POTENTIOMETER`。当多个输入设备（indev）共用同一个 LVGL 事件码时（例如按键和开关的 indev 都会触发 `LV_EVENT_PRESSED`），屏幕使用 `family_id` 来区分是哪个物理设备发出的事件。

### 4.3 `control_types.c` — 自定义 LVGL 事件注册

LVGL 只定义了一组固定的内置事件码。为了清晰地表示开关和电位器的状态变化，在 `lv_init()` 之后于运行时注册了三个额外的事件码：

| 全局变量 | 初始值 | 分配者 |
|----------------|---------------|-------------|
| `LV_EVENT_SWITCH_PRESSED` | `LV_EVENT_ALL`（哨兵值） | `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `LV_EVENT_ALL` | `lv_event_register_id()` |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `LV_EVENT_ALL` | `lv_event_register_id()` |

`control_events_init()` 在 `init_lvgl()` 的末尾（`board_init()` 内部）被调用。调用之后，这三个全局变量都持有唯一的 `lv_event_code_t` 值，可在应用程序中的任意位置与 `lv_obj_add_event_cb()` 和 `lv_obj_send_event()` 配合使用。用法示例见第 9 节。

### 4.4 `esp3d_snapshot.h` — 屏幕捕获状态

启用 `ESP3D_SNAPSHOT_FEATURE` 后，刷新回调会拦截 LVGL 推送到显示器的原始像素数据，并将其累积写入一个文件。整个快照子系统通过一个全局结构体进行协调：

```c
typedef struct {
    FILE                *file;             // Open file receiving pixel data
    volatile bool        error;            // Set on any write failure
    uint32_t             expected_pixels;  // Total pixels in one full frame
    volatile uint32_t    captured_pixels;  // Running count of pixels written
    SemaphoreHandle_t    mutex;            // Guards concurrent flush access
    volatile bool        initialized;      // Snapshot system ready
    volatile bool        ongoing;          // A capture is in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

`ongoing` 标志是唯一的闸门：flush 回调在尝试获取互斥锁之前会原子地检查它。像素数据以最多 120 字节为块写入，以保持在嵌入式目标的安全栈缓冲区限制之内（参见 CLAUDE.md 中的内存约束）。当 `captured_pixels >= expected_pixels` 时，`ongoing` 被清除，采集随即停止。

有关更高层的快照 API（`esp3d_snapshot_deinit`），请参阅 ``lvgl_system`` 模块。

---

## 5. 初始化顺序

`board_init()` 在 LVGL UI 任务启动之前，由应用程序入口点运行一次。其顺序由硬件依赖关系决定。

```mermaid
flowchart TD
    A([board_init]) --> AM[activity_manager_init]
    AM --> BL["backlight_configure\n+ backlight_set(0)"]
    BL --> DISP[ili9341_spi_configure]
    DISP --> TOUCH["init_touch_controller\nbus_i2c_init -> touch_ft6336u_configure"]
    TOUCH --> BTN[phy_buttons_configure]
    BTN --> ENC[phy_encoder_configure]
    ENC --> SWI[phy_switch_configure]
    SWI --> POT[phy_potentiometer_configure]
    POT --> BUZ[buzzer_configure]
    BUZ --> LVGL[init_lvgl]

    subgraph init_lvgl["init_lvgl()"]
        L1[lv_init] --> L2[lv_display_create]
        L2 --> L3["heap_caps_malloc buf1\n+/- buf2 使用 MALLOC_CAP_DMA"]
        L3 --> L4["lv_display_set_buffers\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
        L4 --> L5[lv_display_set_flush_cb --> lvgl_flush_cb]
        L5 --> L6["esp_timer_create\n在 LVGL_TICK_PERIOD_MS 调用 increase_lvgl_tick"]
        L6 --> L7["esp_lcd_panel_io_register_event_callbacks\n-> notify_lvgl_flush_ready"]
        L7 --> L8["lv_indev_create x5\n触摸 / 按键 / 编码器 / 开关 / 电位器"]
        L8 --> L9[control_events_init]
    end

    LVGL --> DONE([初始化完成])

    style AM fill:#e8f4f8
    style LVGL fill:#f0f7e6
    style init_lvgl fill:#f0f7e6
    style DONE fill:#d4edda
```

**故障处理**：每一步都检查 `ret != ESP_OK`，并立即返回错误日志。调用方（`ESP3DX::begin()`）负责在开发板初始化失败时中止启动流程。

**背光**在显示初始化之前被设为 0，这样用户在初始化过程中就不会在面板上看到乱码。之后，当第一屏渲染完成后，UI 层会将其提升到配置的亮度值。

---

## 6. 输入子系统

所有输入设备都由 LVGL 的内部定时器通过其注册的读取回调进行轮询。每个输入设备（indev）的轮询周期都使用 LVGL 的默认刷新周期，**但**触摸输入设备除外——它的定时器被显式缩短为 **10 ms**，以降低漏掉快速按下/释放循环的概率。

### 6.1 电容触摸（FT6336U）

**回调**：`touch_read_cb()`  
**LVGL 类型**：`LV_INDEV_TYPE_POINTER`  
**轮询周期**：10 ms（覆盖了默认值）

该回调实现了边沿检测，以避免大量重复的按下/释放状态切换淹没 LVGL：

```mermaid
stateDiagram-v2
    [*] --> Released

    Released --> WakeUp : 已按下 且 activity_process_event() == false
    Released --> Pressed : 已按下 且 activity_process_event() == true

    WakeUp --> ConsumedHold : 仍按下（向 LVGL 报告 RELEASED）
    ConsumedHold --> Released : 已释放 - 忽略释放

    Pressed --> Pressed : 仍按下（每次轮询都报告位置）
    Pressed --> Released : 已释放 - activity_process_event()
```

- **唤醒周期**：屏幕超时后的第一次触摸会被消耗掉（以 `RELEASED` 上报给 LVGL），因此它只用于唤醒显示屏，绝不会作为界面操作转发给应用程序。
- **位置上报**：按住期间，每个轮询周期都会把坐标转发给 LVGL。

### 6.2 物理按键

**回调**：`button_read_cb()`  
**LVGL 类型**：`LV_INDEV_TYPE_BUTTON`  
**通道**：3 个（索引 0、1、2）

一次回调调用内的处理顺序：**先处理所有释放转换，再处理按下转换**。这样可以避免一种边界情况：某个按键在同一轮询周期内从释放转换为按下时，其按下事件先于释放事件被触发。

每个按键：
- 拥有自己的 `control_event_t`，其 `family_id = CONTROL_FAMILY_BUTTONS`、`btn_id = i`。
- 累积 `press_duration`（毫秒），即从按下开始到释放之间的时长。
- 通过 `lv_obj_send_event(active_screen, LV_EVENT_PRESSED/RELEASED, &button_events[i])` 将事件直接路由到当前活动屏幕。
- 应用与触摸相同的唤醒消耗逻辑：不活动状态之后的第一次按下会被消耗掉。

每次事件分发前都会校验活动屏幕指针；如果屏幕在回调过程中被销毁，事件会被静默丢弃，并输出一条日志信息。

### 6.3 旋转编码器

**回调**：`encoder_read_cb()`  
**LVGL 类型**：`LV_INDEV_TYPE_ENCODER`  
**方向**：可通过 `ENCODER_INVERT_ROTATION` 在软件中反转

编码器采用**自适应速度算法**，在响应性与 LVGL 过载之间取得平衡：

```mermaid
flowchart LR
    R["phy_encoder_read\nclicks != 0"] --> WAKE{"activity_process_event\n每 100 ms 一次？"}
    WAKE -- "唤醒" --> IGN["忽略\ndata.state = RELEASED"]
    WAKE -- "正常" --> DELTA["测量\ntime_since_last（ms）"]

    DELTA --> TH{"与\n速度阈值比较"}
    TH -- "< 10 ms" --> SKIP["跳过，太快"]
    TH -- ">= SLOW_MS" --> I80["min_interval = 80 ms"]
    TH -- ">= NORMAL_MS" --> I40["min_interval = 40 ms"]
    TH -- ">= FAST_MS" --> I20["min_interval = 20 ms"]
    TH -- "< FAST_MS" --> I10["min_interval = 10 ms"]

    I80 --> SEND["每个回调最多发送 5 个 LV_EVENT_KEY 事件\n步长 = +-1"]
    I40 --> SEND
    I20 --> SEND
    I10 --> SEND
```

活动通知被限流为每 100 ms 最多一次，以防止编码器频繁旋转时阻塞回调。

发送给活动屏幕的每个事件都携带一个 `control_event_t`，其中包含：
- `family_id = CONTROL_FAMILY_ENCODER`
- `steps = +1`（顺时针）或 `-1`（逆时针）
- `type = LV_INDEV_TYPE_ENCODER`

### 6.4 4 位置开关

**回调**：`switch_read_cb()`  
**LVGL 类型**：`LV_INDEV_TYPE_BUTTON`（4 个虚拟通道）  
**自定义事件**：`LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_SWITCH_RELEASED`

该开关模拟的是一个互斥式旋转选择器：同一时刻只能有一个位置处于活动状态。驱动（`phy_switch_read`）对于物理上不可能出现的多位置状态会返回 `ESP_ERR_INVALID_RESPONSE`（硬件接线错误或触点抖动）。这些状态会被静默丢弃，并且**不会触发活动管理器**，从而避免虚假唤醒。

处理流程：释放转换在按下转换之前触发（与按钮相同的模式）。事件被直接派发给活动屏幕：

```c
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_PRESSED,  &switch_events[i]);
lv_obj_send_event(active_screen, LV_EVENT_SWITCH_RELEASED, &switch_events[i]);
```

`control_event_t` 负载携带 `btn_id = i`（0–3）和 `family_id = CONTROL_FAMILY_SWITCH`。

### 6.5 模拟电位器

**回调**：`potentiometer_read_cb()`  
**LVGL 类型**：`LV_INDEV_TYPE_POINTER`（复用为模拟量）  
**自定义事件**：`LV_EVENT_POTENTIOMETER_CHANGED`  
**映射范围**：0–100（来自 ADC 原始值 0–4095）

电位器 ADC 存在噪声，因此回调采用**自适应阈值**方案：

| 条件 | 阈值 |
|-----------|-----------|
| 不活跃时间超过 `POT_INACTIVITY_THRESHOLD_MS` | `POT_WAKE_THRESHOLD_MAPPED`（高值——抑制 ADC 噪声） |
| 检测到方向变化（活跃使用中） | 1（超高灵敏度） |
| 数值下降（活跃使用中） | 2 |
| 数值上升（活跃使用中） | 3 |

**最后活动时间戳**用于记录电位器上一次产生真实变化的时刻。如果在 `POT_INACTIVITY_THRESHOLD_MS` 内没有发生真实变化，阈值会回退到较高的噪声抑制值，从而避免空闲时 ADC 抖动反复唤醒屏幕。

首次调用时，`initialization_done` 会锁存当前值，因此不会出现启动跳变。

`control_event_t.steps` 字段携带的是**映射值（0–100）**，而不是增量。接收 `LV_EVENT_POTENTIOMETER_CHANGED` 的屏幕将 `.steps` 读取为电位器的绝对位置。

---

## 7. 显示流水线

### 7.1 LVGL 刷新与 DMA 完成

```mermaid
sequenceDiagram
    participant LVGL as LVGL 核心
    participant FCB as lvgl_flush_cb
    participant SNAP as 快照逻辑
    participant LCD as esp_lcd_panel_draw_bitmap
    participant DMA as SPI DMA
    participant RCMPL as notify_lvgl_flush_ready

    LVGL->>FCB: lvgl_flush_cb(disp, area, px_map)
    FCB->>SNAP: 若 g_snapshot.ongoing -> 将像素写入文件（数据块 <= 120 B）
    FCB->>FCB: lv_draw_sw_rgb565_swap（如果 DISPLAY_SWAP_COLOR_FLAG）
    FCB->>LCD: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    LCD->>DMA: SPI DMA 传输
    DMA-->>RCMPL: on_color_trans_done 中断
    RCMPL-->>LVGL: lv_display_flush_ready(disp)
```

`lv_display_flush_ready()` **仅**由 `notify_lvgl_flush_ready()` 调用（该函数是通过 `esp_lcd_panel_io_register_event_callbacks()` 注册的 SPI DMA 完成回调），绝不会由 `lvgl_flush_cb()` 直接调用。这样可以确保 LVGL 在开始下一个渲染周期之前等待硬件完成。

`DISPLAY_SWAP_COLOR_FLAG` 是 `board_config.h` 中的编译期常量。设置该常量后，RGB565 的字节顺序会在 DMA 传输之前被交换，以匹配 ILI9341 的原生字节顺序。

### 7.2 屏幕快照功能

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb()` 会在像素数据到达 SPI 总线之前将其拦截。快照会跨多次 flush 调用累积（在 `LV_DISPLAY_RENDER_MODE_PARTIAL` 模式下，LVGL 会分块刷新局部区域），直到 `captured_pixels >= expected_pixels`。

关键约束：

- **分块大小**：像素数据以最多 120 字节为一块写入，以保持在嵌入式目标平台的安全栈缓冲区限制之内。
- **互斥锁**：对 `g_snapshot.mutex` 的获取使用零超时（`xSemaphoreTake(..., 0)`）。如果互斥锁不可用，flush 会继续执行但不写入数据，从而不阻塞 LVGL。
- **错误恢复**：任何 `fwrite` 失败都会将 `g_snapshot.error` 设为 `true`、将 `g_snapshot.ongoing` 设为 `false`，干净地终止捕获而不影响显示流水线。
- **像素格式**：在运行时由 `sizeof(lv_color_t)` 推断得出 —— RGB565 为 2 字节，ARGB8888 为 4 字节。

---

## 8. 活动管理器集成

所有五个输入回调在处理任何事件之前都会查询**活动管理器**。这为所有输入类型创建了一个统一的屏幕唤醒机制。

```mermaid
flowchart TD
    INPUT["检测到输入事件\n(触摸 / 按钮 / 编码器 / 开关 / 电位器)"] --> APE["activity_process_event()"]

    APE -- "返回 true\n(系统已处于活动状态)" --> NORMAL["将事件转发给 LVGL\n作为普通 UI 事件"]
    APE -- "返回 false\n(系统正在休眠 / 刚刚唤醒)" --> CONSUME["消费该事件\n(向 LVGL 报告 RELEASED)\n不要转发给 UI"]

    CONSUME --> WAKE["屏幕唤醒\n第一个输入被静默丢弃"]
    NORMAL --> UI["活动屏幕接收事件"]
```

每种输入类型的活动检查节流方式略有不同：

| 输入 | 何时调用 `activity_process_event()` |
|-------|------------------------------------------|
| 触摸 | 每次按下状态变化时（未按下到按下） |
| 按键 | 每次按下状态变化时；释放时若按下不是唤醒则也调用 |
| 编码器 | 每 100 ms 窗口内最多一次 |
| 开关 | 每次有效的按下状态变化时；无效（多档位）状态完全跳过 |
| 电位器 | 仅在检测到超过自适应阈值的真实变化时 |

关于 `activity_manager_init()` 和 `activity_process_event()` 的实现细节，请参见 [`activity_manager`](esp3d_activity_manager.md)。

---

## 9. 自定义 LVGL 事件

本 BSP 注册了三个 LVGL 事件码，项目中其他所有开发板 BSP 都没有这些事件码：

| 事件码 | 触发条件 | 载荷（`user_data`） |
|-----------|---------|----------------------|
| `LV_EVENT_SWITCH_PRESSED` | 开关通道变为激活 | `control_event_t *`，其中 `family_id = CONTROL_FAMILY_SWITCH`、`btn_id = 0..3` |
| `LV_EVENT_SWITCH_RELEASED` | 开关通道变为非激活 | 同上 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | 电位器越过自适应阈值 | `control_event_t *`，其中 `steps = 0..100` |

这些事件码由 `control_events_init()` 使用 `lv_event_register_id()` 注册，该函数返回超出 `LV_EVENT_LAST` 的唯一整数。这些全局变量在 `control_types.h` 中以 `extern` 声明，对所有屏幕可见。

**在屏幕中的用法：**

```c
// Register in a screen's create() function
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_SWITCH_PRESSED,       NULL);
lv_obj_add_event_cb(screen_obj, my_handler, LV_EVENT_POTENTIOMETER_CHANGED, NULL);

// In the handler
void my_handler(lv_event_t *e) {
    control_event_t *ctrl = (control_event_t *)lv_event_get_user_data(e);

    if (ctrl->family_id == CONTROL_FAMILY_SWITCH) {
        uint32_t position = ctrl->btn_id;   // 0-3
    }
    if (ctrl->family_id == CONTROL_FAMILY_POTENTIOMETER) {
        int32_t value = ctrl->steps;        // 0-100
    }
}
```

这些事件的主要消费者：[`cnc_shared_screens`](cnc_shared.md)（`jog_screen`、`status_screen`、`macros_screen`）。

---

## 9b. a14 开发板变更

| 文件 | 变更 |
|---|---|
| `board_config.h` | `BUZZER_PWM_DUTY_PERCENT` = 15（提示音占空比 = 音量，1–50 %，50 = 最响）。从 50 下调：怀疑 SC8002B 功放在快速重复按键提示音时的电流峰值会导致 BROWNOUT 复位（2026-11-01，尚未在硬件上确认）。 |
| `buzzer_def.h` | 将 `.duty_percent = BUZZER_PWM_DUTY_PERCENT` 传给 `buzzer_configure()`（见 [bsp_buzzer.md](bsp_buzzer.md)）。 |
| `tasks_def.h` | `STREAM_TASK_PRIORITY` 0 → **13**。在优先级 0 时，TX 排空（每次点动和每条命令的最后一跳）只能在核心 1 上 LVGL（15）和 gcode 主机（14）剩余的时间里运行：实测每次点动有 10–40 ms 的调度延迟，当 UART 重试循环启动时还会再多出最多 500 ms。13 使其仍低于主机和 LVGL，但可以在它们之后立即被调度；该任务每次循环仍休眠 10 ms，因此不会让任何任务饿死（延迟审计 2026-10-17，风险 B2）。 |
| `lv_conf.h` | 为 LVGL 9.6 重新生成（sdkconfig 文件中设置 `CONFIG_LV_CONF_SKIP=n`，见 [Board_Support_Packages.md](Board_Support_Packages.md)）。 |

PiBot 的 8 MB 分区布局（3 MB 应用槽位，`ui_resources` 位于 0x620000，factory 位于 0x780000）在 [Board_Support_Packages.md](Board_Support_Packages.md) 中有描述。

---

## 10. 功能标志

所有可选硬件都由 `board_config.h`（或 `sdkconfig`）中定义的编译期标志控制。BSP 在任意标志组合下都能干净地编译：

| 标志 | 保护范围 |
|------|--------|
| `ESP3D_DISPLAY_FEATURE` | 整个显示与 LVGL 子系统 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 背光 PWM 初始化 |
| `ESP3D_TOUCH_FEATURE` | `init_touch_controller`、`touch_read_cb`、`touch_indev` |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | `button_read_cb`、`button_indev` |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | `encoder_read_cb`、`encoder_indev` |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | `switch_read_cb`、`switch_indev`、`LV_EVENT_SWITCH_*` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | `potentiometer_read_cb`、`potentiometer_indev`、`LV_EVENT_POTENTIOMETER_CHANGED` |
| `ESP3D_BUZZER_FEATURE` | `buzzer_configure` |
| `ESP3D_SNAPSHOT_FEATURE` | `lvgl_flush_cb` 内的快照代码块以及 `snapshot_state_t` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 分配 `lvgl_buf2`（DMA 双缓冲区） |
| `ENCODER_INVERT_ROTATION` | 交换编码器的顺时针/逆时针方向 |

构建变体的组合由 [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) 管理。

---

## 11. 依赖项

```mermaid
graph LR
    BSP[pibot_pendant_v1_0_bsp]

    BSP --> ILI9341["disp_ili9341_spi\ndisplay_drivers_spi"]
    BSP --> BACKLIGHT["disp_backlight\ndisplay_drivers_spi"]
    BSP --> FT6336["touch_ft6336u\ntouch_drivers"]
    BSP --> I2C["bus_i2c\ncommunication_bus_drivers"]
    BSP --> ENCODER["phy_encoder\nphysical_input_drivers"]
    BSP --> BUTTONS["phy_buttons\nphysical_input_drivers"]
    BSP --> SWITCH["phy_switch\nphysical_input_drivers"]
    BSP --> POTENT["phy_potentiometer\nphysical_input_drivers"]
    BSP --> BUZZER["buzzer\nbuzzer_driver"]
    BSP --> ACT[activity_manager]
    BSP --> LVGL["lvgl\nlvgl_system"]
    BSP --> ESP_LCD["esp_lcd\nESP-IDF"]
    BSP --> ESP_TIMER["esp_timer\nESP-IDF"]
    BSP --> FREERTOS["FreeRTOS\nESP-IDF"]
```

| 依赖项 | 用途 |
|-----------|---------|
| [`display_drivers_spi`](display_drivers_spi.md) | ILI9341 SPI 屏幕驱动与背光驱动 |
| [`touch_drivers`](touch_drivers.md) | FT6336U 电容触摸驱动 |
| [`communication_bus_drivers`](bus_drivers.md) | 触摸控制器共用的 I2C 总线初始化 |
| [`physical_input_drivers`](physical_input.md) | 编码器（PCNT）、GPIO 按键、4 档开关、电位器（ADC） |
| [`buzzer_driver`](buzzer.md) | 蜂鸣器音调输出 |
| [`activity_manager`](esp3d_activity_manager.md) | 屏幕超时与唤醒管理 |
| ``lvgl_system`` | LVGL 核心、显示、输入设备（indev）、事件与定时器子系统 |
| `esp_lcd` (ESP-IDF) | LCD 面板 IO 抽象与 DMA 完成回调 |
| `esp_timer` (ESP-IDF) | 驱动 `lv_tick_inc` 的高分辨率节拍定时器 |
| `FreeRTOS` (ESP-IDF) | 快照状态中使用的 `SemaphoreHandle_t` 互斥量 |

---

## 12. 相关模块

| 模块 | 关系 |
|--------|-------------|
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | 面向同一硬件的工厂测试应用；使用自己的轻量级 ILI9341 驱动（`ili9341.c`），不使用 LVGL |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | 自定义引导程序，支持按键触发的 OTA 恢复（`is_button_pressed`、`backup_and_erase_otadata`、`beep_confirm`） |
| [`pibot_pendant_v1_0_build`](pibot_pendant_v1_0_build_scripts.md) | 构建脚本（`build_one.py`、`variants.py`、`common.py`），控制编译哪些特性标志 |
| [`bsp`](bsp.md) | 其他所有开发板 BSP —— 可用于了解哪些部分是共通的（触摸、显示、按键），哪些是本开发板独有的（编码器、开关、电位器） |
| [`cnc_shared_screens`](cnc_shared.md) | `LV_EVENT_SWITCH_PRESSED`、`LV_EVENT_POTENTIOMETER_CHANGED` 以及 `control_event_t` 载荷的主要使用者 |
| ``lvgl_system`` | 拥有 `esp3d_snapshot_deinit()` 与 `lv_timer_pause_all/resume_all`，与快照捕获功能配合使用 |
| [`activity_monitoring`](activity_monitoring.md) | UI 侧的活动监控，与 BSP 侧的 `activity_manager` 集成形成补充 |


## 设计文档（仓库）

- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
