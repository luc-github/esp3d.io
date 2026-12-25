---
title: "BSP 控制事件"
---

# BSP 控制事件

## 简介

`bsp_control_events` 模块是板级支持包（Board Support Package，BSP）中的**硬件到 UI 事件桥接**层。它定义了统一的事件载荷结构（`control_event_t`）以及自定义的 LVGL 事件注册系统（`control_events_init`），用于将物理硬件输入——按键、旋转编码器、四档开关、电位器和触摸屏——转换为可供 UI 屏幕使用的 LVGL 事件。

每个受支持的开发板都带有这些文件的一份副本，但所有开发板上的结构和 API 都是相同的。这种一致性使上层屏幕代码可以独立处理控制事件，而无需关心当前使用的是哪种物理硬件或哪块开发板。

本模块是 [bsp_board_initialization](bsp_board_initialization.md)（它会调用 `control_events_init()`）的直接子模块，并且与 [bsp_physical_inputs](bsp.md)（提供原始硬件读取函数）为同级模块。它产生的事件由 [UI Framework screens](UI_Framework_and_Screens.md) 和 [CNC UI screens](cnc_shared.md) 消费。

---

## 架构概述

```mermaid
graph TD
    subgraph BSP["板级支持包（BSP）"]
        direction TB
        HW["物理硬件驱动<br/>（bsp_physical_inputs）"]
        CB["LVGL 读取回调<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["LVGL 事件系统"]
        STD["标准事件<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["自定义事件（在运行时注册）<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["UI 层"]
        SCREEN["活动屏幕<br/>（lv_screen_active()）"]
        CNC["CNC 界面<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|原始读取| CB
    CB -->|构建 control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

## 模块文件

该模块在每个开发板下都有一份副本，位于 `boards/<board>/components/bsp/`。所有开发板对 `control_event_t` 和 `control_family_t` 都使用**完全相同的结构**。

| 文件 | 作用 |
|------|------|
| `control_types.h` | 类型定义：`control_family_t` 枚举、自定义事件的 `extern` 声明、`control_events_init()` 原型 |
| `control_types.c` | `control_events_init()` 的实现——向 LVGL 注册自定义事件 ID |
| `control_event.h` | 定义统一的 `control_event_t` 载荷结构体（包含 `control_types.h`） |
| `esp3d_snapshot.h` | *（仅 `pibot_pendant_v1_0`）*线程安全的 `snapshot_state_t`，用于屏幕捕获 |

### 开发板覆盖范围

| 开发板 | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## 数据结构

### `control_family_t` —— 硬件输入族

定义于 `control_types.h`。用于对控制事件的物理来源进行分类。

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — 统一事件载荷

定义于 `control_event.h`。该结构体在 BSP 读取回调发起的每一次 `lv_obj_send_event()` 调用中，都作为 `user_data` 指针传递。接收方屏幕会将事件数据重新转换回 `control_event_t *`。

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**各控件族的字段含义：**

| `family_id` | `btn_id` | `steps` | `press_duration` | 发送的 LVGL 事件代码 |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0、1、2 | 0 | 按住时长（毫秒） | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3（位置） | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1（顺时针）/ -1（逆时针） | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100（映射后的 ADC） | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | LVGL 原生触摸事件（不使用 `control_event_t`） |

### `snapshot_state_t` — 屏幕捕获状态 *（仅 pibot_pendant_v1_0）*

定义于 `esp3d_snapshot.h`，在 `#if ESP3D_SNAPSHOT_FEATURE` 下条件编译。

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

该结构由 LVGL 渲染任务（Core 1）和快照管理代码共同访问。`mutex` 和 `volatile` 标记确保并发访问的安全性。有关快照生命周期管理，请参阅 [Factory App Snapshot 文档](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)。

---

## 自定义 LVGL 事件

该模块注册了三个事件，用于扩展 LVGL 内置的事件集合。由于它们是在运行时通过 `lv_event_register_id()` 注册的，因此获得的 ID 位于 LVGL 保留范围之外，并且**永远不会被 LVGL 原生控件的事件路由拦截**。

| 全局变量 | 注册者 | 触发时机 |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | 四位置开关切换到新位置 |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | 之前的开关位置被释放 |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | 电位器 ADC 值超过自适应变化阈值 |

这三个事件在 `control_types.h` 中均声明为 `extern`，并在 `control_types.c` 的模块作用域中初始化为 `LV_EVENT_ALL`（哨兵值）。只有在 `control_events_init()` 运行之后才会分配有效的 ID。

> ⚠️ **LVGL 约束：** 在调用 `control_events_init()` 之前，不要使用这些事件代码变量。它们的初始值 `LV_EVENT_ALL` 会匹配所有事件，从而导致错误的分发。

---

## API 参考

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**注册三个自定义 LVGL 事件码。** 必须在 `lv_init()` **之后**、并且**在任何读取回调可能触发之前**调用。

- 在每一块带显示屏的开发板上，都由 `board_init()` 无条件调用（`#if ESP3D_DISPLAY_FEATURE`）。
- 内部调用 `lv_event_register_id()` 三次，并把返回的码保存到全局 `lv_event_code_t` 变量中。
- 每次启动只调用一次是安全的；重复调用会重复注册并浪费事件 ID。

---

## 初始化流程

```mermaid
sequenceDiagram
    participant App as 应用程序（main.cpp）
    participant BI as board_init()
    participant HW as 物理硬件初始化
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [若启用 BUTTONS 功能]
    BI->>HW: phy_encoder_configure() [若启用 ENCODER 功能]
    BI->>HW: phy_switch_configure() [若启用 SWITCH 功能]
    BI->>HW: phy_potentiometer_configure() [若启用 POTENTIOMETER 功能]
    BI->>LVGL: init_lvgl() → lv_init() + 注册 indev 回调
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>分配 LV_EVENT_SWITCH_PRESSED<br/>分配 LV_EVENT_SWITCH_RELEASED<br/>分配 LV_EVENT_POTENTIOMETER_CHANGED
    CEI-->>BI: 返回
    BI-->>App: ESP_OK
```

> ⚠️ **关键顺序约束：** `control_events_init()` 必须在 `lv_init()` 之后执行。这一点由 `board_init()` 的调用顺序来保证。若在 `lv_init()` 之前调用，将产生未定义的事件 ID。

---

## 数据流：硬件输入 → LVGL 屏幕

```mermaid
flowchart LR
    subgraph HW["硬件层"]
        PHY["物理输入<br/>（GPIO / ADC / PCNT）"]
    end

    subgraph BSP_CB["BSP 回调（核心 1 - LVGL 任务）"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["事件构建"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["LVGL 发送"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["UI 屏幕处理程序"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|触摸驱动| TCB

    BCB -->|按下 / 释放| CET
    ECB -->|按键 + 步数| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### 事件代码映射

| 读取回调 | 事件触发 | 发送的 LVGL 事件代码 |
|---------------|--------------|----------------------|
| `button_read_cb` | 检测到按下（上升沿） | `LV_EVENT_PRESSED` |
| `button_read_cb` | 检测到释放（下降沿） | `LV_EVENT_RELEASED`（附带 `press_duration`） |
| `encoder_read_cb` | 检测到旋转（自适应节流） | `LV_EVENT_KEY`（每个定位刻度一个事件，每次调用最多 5 个） |
| `switch_read_cb` | 原位置释放 | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | 新位置按下 | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | ADC 变化超过自适应阈值 | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## 活动管理器集成

所有读取回调在分发事件之前，都会通过 `activity_process_event()` 与活动管理器交互（参见 [核心平台与应用服务](Core_Platform_and_Infrastructure.md)）。这实现了**屏幕唤醒逻辑**：

- 如果 `activity_process_event()` 返回 `false`，说明该输入已被作为**唤醒事件**消耗——不会为这次按下/旋转分发 LVGL 事件。
- 如果返回 `true`，则按正常流程分发 LVGL 事件。
- 编码器回调对 `activity_process_event()` 的调用施加了 **100 ms 节流**，以防止在持续旋转期间进行过多的唤醒检查。

```mermaid
flowchart TD
    A["检测到输入"] --> B{"activity_process_event()"}
    B -->|"返回 false\n（唤醒已消耗）"| C["抑制 LVGL 事件\n标记按钮已消耗"]
    B -->|"返回 true\n（系统已处于活动状态）"| D["构造 control_event_t\nlv_obj_send_event()"]
```

按钮回调还会为每个按钮索引跟踪一个 `button_consumed_for_wakeup[]` 标志，以便在按下被用于唤醒时抑制相应的**释放**事件。

---

## PiBot 手持控制器：完整控制矩阵

`pibot_pendant_v1_0` 开发板是输入最丰富的配置，会同时用到所有 `control_family_t` 取值：

```mermaid
graph LR
    subgraph Inputs["物理输入（pibot_pendant_v1_0）"]
        B0["按钮 0"] & B1["按钮 1"] & B2["按钮 2"]
        ENC["旋转编码器"]
        SW0["开关位置 0"] & SW1["开关位置 1"] & SW2["开关位置 2"] & SW3["开关位置 3"]
        POT["电位器（ADC）"]
        TS["触摸屏（XPT2046）"]
    end

    subgraph LVGL_I["LVGL indev 句柄"]
        ID_B["button indev\n(CONTROL_FAMILY_BUTTONS)"]
        ID_E["encoder indev\n(CONTROL_FAMILY_ENCODER)"]
        ID_S["switch indev\n(CONTROL_FAMILY_SWITCH)"]
        ID_P["pointer indev\n(CONTROL_FAMILY_POTENTIOMETER)"]
        ID_T["touch indev\n(CONTROL_FAMILY_TOUCH)"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### 编码器自适应速度

编码器回调实现了**4 级自适应节流**，以在 Core 1 上平衡响应性与 CPU 负载：

| 距上次事件的时间 | 强制的最小间隔 | 使用场景 |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | 缓慢的有意旋转 |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | 正常旋转 |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | 快速旋转 |
| < 快速阈值 | 10 ms | 极快旋转 |

每次回调调用**最多 5 个事件**的硬性上限可防止快速旋转时 LVGL 任务过载。

### 电位器自适应阈值

电位器回调使用**方向感知的自适应阈值**（ADC 值映射到 0–100），以区分有意的变化与 ADC 噪声：

| 条件 | 阈值 | 原因 |
|-----------|-----------|--------|
| 静默超过 `POT_INACTIVITY_THRESHOLD_MS` 之后 | `POT_WAKE_THRESHOLD_MAPPED` | 在空闲期间过滤 ADC 噪声，防止误唤醒 |
| 检测到方向反转 | 1 | 反转时超灵敏（正在使用） |
| 数值下降（100→0） | 2 | 对 CNC 进给速率覆盖减小的响应更灵敏 |
| 数值上升（0→100） | 3 | 正常灵敏度 |

---

## 组件交互图

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events（本模块）"]
        CTH["control_types.h\ncontrol_family_t enum\nLV_EVENT_xxx extern declarations\ncontrol_events_init() prototype"]
        CTC["control_types.c\ncontrol_events_init() implementation\nlv_event_register_id() × 3"]
        CEH["control_event.h\ncontrol_event_t struct"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n(pibot_pendant_v1_0 only)"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\ncalls control_events_init()\nafter lv_init()"]
        CB["Read callbacks\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["UI 界面"]
        GENERIC["通用界面\n(UI 框架)"]
        CNC_SCR["CNC 界面\n(CNC 固件 UI)"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|必须先于| CTC
    CTC -->|注册自定义 ID| LVGL_REG

    BI -->|在 lv_init 之后调用| CTC
    CB -->|通过……读取硬件| PHY_DRV
    CB -->|构建| CEH
    CB -->|通过……发送事件| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## 关键设计决策

### 为什么采用统一的 `control_event_t`？

与其为每种输入类型使用各自独立的結構，不如使用单一载荷，让屏幕只需注册**一个 LVGL 事件处理器**，再根据 `family_id` 进行分发。这样可以让 UI 层与硬件细节解耦，并避免各开发板的屏幕代码出现分化。

### 为什么为 Switch 和 Potentiometer 使用自定义 LVGL 事件？

`LV_EVENT_PRESSED` 和 `LV_EVENT_RELEASED` 在传播到屏幕对象之前，会先被 LVGL 的控件系统（按钮、列表等）拦截并消耗。通过 `lv_event_register_id()` 注册的自定义事件编码可以绕过控件拦截——它们会直接到达屏幕对象，使开关和电位器事件能够在不受干扰的情况下驱动屏幕级逻辑。

### 为什么按开发板分别复制，而不是使用共享组件？

每块开发板的 BSP 组件都是有意设计为自包含的。`control_types.h` / `control_event.h` 这一对文件很小（不含开发板专属逻辑），因此重复维护的成本很低。构建系统也保持简单——每块开发板的 `CMakeLists.txt` 只配置自己的 BSP 组件，不存在跨开发板的依赖。

---

## 相关文档

| 文档 | 关系 |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | 在 LVGL 初始化之后，由 `board_init()` 调用 `control_events_init()`；实现读取回调 |
| [bsp (bsp_physical_inputs)](bsp.md) | 提供 `phy_xxx_read()` 函数，供读取回调调用 |
| [UI Framework & Generic Screens](UI_Framework_and_Screens.md) | 屏幕通过 LVGL 事件处理器接收并处理 `control_event_t` |
| [CNC Firmware UI Screens](cnc_shared.md) | `switch_event_cb`、`encoder_event_handler`、`potentiometer_event_cb` 处理控制事件 |
| [Core Platform & Application Services](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` 集成在所有读取回调中 |
| [Input System Architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | 对输入处理策略的更高层级说明 |
| [Factory App — Snapshot System](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | `snapshot_state_t` 的生命周期与用法细节 |
