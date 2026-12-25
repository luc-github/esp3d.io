---
title: "BSP 开发板初始化——物理输入"
---

# BSP 开发板初始化——物理输入

## 概述

`bsp_board_initialization_inputs` 模块包含四个 LVGL 输入设备（indev）读取回调，它们在 **PiBot CNC Pendant v1.0** 开发板上把原始物理硬件接入 LVGL 的事件系统。在多板固件中，它是唯一包含该模块的开发板，因为只有该目标设备在触摸屏之外还配备了完整的物理控制面板。

此处定义的四个回调为：

| 回调 | 守卫宏 | 物理设备 | LVGL indev 类型 |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 个按键 | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | 旋转正交编码器 | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | 4 位选择开关 | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 模拟电位器（ADC） | `LV_INDEV_TYPE_POINTER` |

这四个回调遵循相同的设计约定：

1. **读取**底层物理驱动的原始硬件状态（见 [bsp_physical_inputs.md](bsp_physical_inputs.md)）。
2. 通过边沿检测**校验**状态变化——只有跳变才触发事件，持续电平不会触发。
3. 通过 `activity_manager` 对事件进行**门控**，使显示超时后的第一个输入只唤醒屏幕，而不触发功能动作。
4. 通过 `lv_obj_send_event()` 把带类型的 `control_event_t` 载荷**分发**给当前活动的 LVGL 屏幕。

这些回调在 `init_lvgl()` 内部*注册*（见 [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)），它们使用的自定义 LVGL 事件码由 `control_events_init()` 注册（见 [bsp_bsp_control_events.md](bsp_bsp_control_events.md)）。

---

## 模块位置

| 属性 | 值 |
|---|---|
| **源文件** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **开发板** | 仅 `pibot_pendant_v1_0` |
| **父模块** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **同级模块** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md), [bsp_board_initialization_display.md](bsp_board_initialization_display.md), [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **物理驱动** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **事件类型** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## 架构概述

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["输入回调（本模块）"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["物理输入驱动\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["LVGL Indev 框架"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["应用层"]
        AM["activity_manager\nactivity_process_event()"]
        AS["活动 LVGL 屏幕\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "read_cb 轮询" --> BRC
    EINDEV -- "read_cb 轮询" --> ERC
    SINDEV -- "read_cb 轮询" --> SRC
    PINDEV -- "read_cb 轮询" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## 数据流

```mermaid
flowchart LR
    HW["物理硬件\nGPIO / PCNT / ADC"]

    subgraph PHY["phy_* 驱动"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["BSP 回调 (本模块)"]
        BRC["button_read_cb\n边沿检测 x3\n唤醒门控\npress_duration 跟踪"]
        ERC["encoder_read_cb\n自适应速度节流\n旋转方向反转选项\n每次轮询最多 5 个事件"]
        SRC["switch_read_cb\n边沿检测 x4\n拒绝无效状态"]
        PRC["potentiometer_read_cb\nADC 映射到 0..100\n自适应阈值\n方向跟踪"]
    end

    subgraph EVENTS["分发到当前活动屏幕的 LVGL 事件"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\n唤醒仲裁"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## `control_event_t` 载荷

这四个回调都会填充一个 `control_event_t` 结构体，并将其作为 LVGL 事件的用户数据指针传递。当多种 indev 类型同时处于活动状态时，接收方屏幕通过检查 `family_id` 来区分输入源。

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| 回调 | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | 按下起计的毫秒数 |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 或 -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## 回调详情

### `button_read_cb`

**守卫条件：** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**管理对象：** 3 个按键（索引 0、1、2）  
**LVGL indev 类型：** `LV_INDEV_TYPE_BUTTON`

该回调在单次 LVGL 轮询中对全部三个按键进行完整的边沿检测。它有意**先处理所有释放边沿，再处理所有按下边沿**，以避免当两者出现在同一轮询窗口内时丢失状态变化。

#### 状态变量

| 变量 | 用途 |
|---|---|
| `last_states[3]` | 每个按键的上一次状态（用于边沿检测） |
| `button_consumed_for_wakeup[3]` | 标记引发唤醒的按下事件——与之配对的释放事件同样被抑制 |
| `press_start_time[3]` | 每次按下的起始时间戳（ms），用于在释放时计算 `press_duration` |
| `button_events[3]` | 每个按键预分配的 `control_event_t`；`btn_id` = 0/1/2，`family_id` = `CONTROL_FAMILY_BUTTONS` |

#### 处理流程

```mermaid
flowchart TD
    A["调用 button_read_cb"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["返回 - 无事件"]
    B -- "ESP_OK" --> C

    C["第 1 遍：扫描所有按钮的释放事件\nlast=pressed 且 current=released"] --> D{{"发现按钮 i 的\n状态跳变？"}}
    D -- "是" --> E{"consumed_for_wakeup[i]？"}
    E -- "是" --> F["清除标志\n跳过释放事件"]
    E -- "否" --> G["activity_process_event()\n计算 press_duration\n发送带 control_event_t 的 LV_EVENT_RELEASED"]
    D -- "否" --> H["继续第 2 遍"]
    F --> H
    G --> H

    H["第 2 遍：扫描所有按钮的按下事件\nlast=released 且 current=pressed"] --> I{{"发现按钮 i 的\n状态跳变？"}}
    I -- "是" --> J{"activity_process_event()\n返回 true？"}
    J -- "true（活动）" --> K["记录 press_start_time\n发送带 control_event_t 的 LV_EVENT_PRESSED"]
    J -- "false（唤醒）" --> L["设置 consumed_for_wakeup[i]=true\n抑制该事件"]
    I -- "否" --> M["结束"]
    K --> M
    L --> M
```

#### 派发的事件

| LVGL 事件 | 条件 |
|---|---|
| `LV_EVENT_PRESSED` | 上升沿，系统此前已处于活动状态 |
| `LV_EVENT_RELEASED` | 下降沿，此次按下不是唤醒操作 |

---

### `encoder_read_cb`

**守卫条件：** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**管理对象：** 单个正交旋转编码器（基于 ESP32 PCNT）  
**LVGL indev 类型：** `LV_INDEV_TYPE_ENCODER`

编码器驱动会在两次轮询之间累计脉冲计数。该回调将累计计数转换为经过限流的 `LV_EVENT_KEY` 事件，采用自适应速度机制：快速旋转时降低延迟，同时在低速时仍能过滤噪声。

#### 自适应速度阈值

| `time_since_last` | 应用的 `min_interval` | 效果 |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | 缓慢旋转 —— 放宽门控 |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | 正常旋转 |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | 快速旋转 |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | 极快 —— 最小抑制 |

每个轮询周期最多生成 **5 个事件**，以防止 LVGL 队列在快速旋转时被填满。

#### 处理流程

```mermaid
flowchart TD
    A["encoder_read_cb 被调用"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED，返回"]
    B -- "clicks != 0" --> C

    C["活动节流：100 毫秒窗口"] --> D{"activity_process_event()\n唤醒？"}
    D -- "唤醒（false）" --> Z2["忽略所有编码器事件\ndata->RELEASED，返回"]
    D -- "活动（true）" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 毫秒？"}
    F -- "是" --> Z3["跳过：太快\ndata->RELEASED，return"]
    F -- "否" --> G

    G["根据 time_since_last\n选择 min_interval"] --> H{"time_since_last\n>= min_interval？"}
    H -- "否" --> Z4["跳过\ndata->RELEASED，return"]
    H -- "是" --> I

    I["应用 ENCODER_INVERT_ROTATION 标志\nstep = +/-1，key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["循环：发送 N 次 LV_EVENT_KEY\ncontrol_event_t.steps = step"]
    J --> K["在每个事件之后更新 last_output_time"]
```

#### 分派的事件

| LVGL 事件 | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY`（顺时针） | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY`（逆时针） | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**守卫宏：** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**管理对象：** 4 位选择开关（索引 0、1、2、3）  
**LVGL indev 类型：** `LV_INDEV_TYPE_BUTTON`

选择开关用一个四选一的有效 GPIO 来编码物理位置。该回调会校验读取结果，拒绝无效状态（例如机械抖动期间多个位置同时有效），并在位置变化时触发一次按下事件，在旧位置失效时触发一次释放事件。

> **重要：** 无效状态（`ESP_ERR_INVALID_RESPONSE`）会被静默丢弃，*不会*调用 `activity_process_event()`。这样可以防止机械开关切换过程中出现误触发的屏幕唤醒。

#### 处理流程

```mermaid
flowchart TD
    A["switch_read_cb 被调用"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["记录警告\n请勿触发活动\n返回"]
    B -- "其他 ESP_ERR" --> E2["记录错误并返回"]
    B -- "ESP_OK" --> C

    C["扫描 RELEASE\nlast=true 且 current=false"] --> D{{"位置 i 已释放？"}}
    D -- "是" --> F["发送 LV_EVENT_SWITCH_RELEASED\nlast_states[i]=false\n返回"]
    D -- "无匹配" --> G

    G["扫描 PRESS\nlast=false 且 current=true"] --> H{{"位置 i 被按下？"}}
    H -- "是" --> I["activity_process_event()\n发送 LV_EVENT_SWITCH_PRESSED\nlast_states[i]=true\nreturn"]
    H -- "无匹配" --> Z["无变化"]
```

#### 派发的事件（运行时注册的自定义事件码）

| LVGL 事件 | 注册方 |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` 通过 `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` 通过 `lv_event_register_id()` |

---

### `potentiometer_read_cb`

**守卫宏：** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**管理：** ESP32 ADC 通道上的单个模拟电位器  
**LVGL 输入设备类型：** `LV_INDEV_TYPE_POINTER`

电位器提供连续的 12 位 ADC 读数（0–4095），并映射到 0–100 的整数范围。ADC 读数包含热噪声和电气噪声，即使在稳定的机械位置上也会波动。该回调使用自适应阈值：活跃使用时收紧阈值，空闲时放宽阈值，从而把真实移动与噪声区分开。

#### 自适应阈值逻辑

| 条件 | 阈值 | 依据 |
|---|---|---|
| 空闲超过 `POT_INACTIVITY_THRESHOLD_MS` 后 | `POT_WAKE_THRESHOLD_MAPPED`（高） | 静止时的噪声不得唤醒屏幕 |
| 方向反转（活跃使用时） | 1 | 立即捕获反转，保证界面响应及时 |
| 活跃使用期间下降（100 到 0） | 2 | 下降方向略微更灵敏 |
| 活跃使用期间上升（0 到 100） | 3 | 上升方向使用标准阈值 |

#### 处理流程

```mermaid
flowchart TD
    A["potentiometer_read_cb 被调用"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\n无驱动层变更" --> Z["data->RELEASED，返回"]
    B -- "其他 ESP_ERR" --> E2["记录错误\ndata->RELEASED，返回"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"首次读取\n初始化？"}
    D -- "是" --> INIT["保存 last_mapped_value = mapped\n保存 last_activity_time = now\n返回 RELEASED"]
    D -- "否" --> E

    E["delta = mapped - last_mapped_value\n检测方向变化"] --> F

    F{"不活跃 > POT_INACTIVITY_THRESHOLD_MS？"}
    F -- "是" --> G["threshold = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "否" --> H{"方向已改变？"}
    H -- "是" --> I["threshold = 1"]
    H -- "否，delta < 0" --> J["threshold = 2"]
    H -- "否，delta >= 0" --> K["threshold = 3"]

    G & I & J & K --> L{"abs(delta) >= threshold？"}
    L -- "否" --> Z2["data->RELEASED"]
    L -- "是" --> M["更新 last_activity_time\nactivity_process_event()\ncontrol_event_t.steps = mapped\n发送 LV_EVENT_POTENTIOMETER_CHANGED\n更新 last_mapped_value + 方向"]
```

#### 派发的事件（运行时注册的自定义代码）

| LVGL 事件 | 注册者 | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` 通过 `lv_event_register_id()` | 映射值 0–100 |

---

## 活动管理器集成

每个回调都与 `esp3d_activity_manager` 组件中的 `activity_process_event()` 集成。该函数在重置空闲计时器的同时，**还会**返回一个布尔值，指示系统此前是否已经处于唤醒状态：

- `true` —— 系统原本处于活动状态；正常处理该事件并将其转发给 UI。
- `false` —— 正是该事件*导致*了唤醒；静默消费它，不要转发给 UI。

```mermaid
sequenceDiagram
    participant LVGL as LVGL 时钟节拍
    participant CB as 输入回调
    participant AM as 活动管理器
    participant SCR as 活动屏幕

    Note over LVGL,SCR: 显示超时 - 屏幕进入休眠
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false（原本休眠，现已唤醒）
    CB->>CB: 将事件标记为 consumed_for_wakeup
    CB-->>LVGL: data->RELEASED（事件被抑制）

    Note over LVGL,SCR: 正常活跃使用
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true（已处于活动状态）
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

开关回调在无效状态下**不会**调用 `activity_process_event()`，从而避免机械抖动期间由噪声引起的唤醒。

---

## LVGL Indev 注册总结

下表总结了每个 indev 在 `init_lvgl()` 内部的配置方式。按钮和开关 indev 使用虚拟点坐标 `{-1, -1}`，因为事件路由是通过 `lv_obj_send_event()` 手动完成的，从而绕过了 LVGL 内部的按钮到点的命中检测。

| Indev 句柄 | `lv_indev_type_t` | `read_cb` | 额外配置 |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` 全部设为 `{-1, -1}` |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` 全部设为 `{-1, -1}` |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## 编译期功能保护

每个回调及其对应的 indev 注册都单独包裹在功能保护中，使得 `pibot_pendant_v1_0` 目标可以只启用任意一部分物理输入进行构建。

```mermaid
graph LR
    subgraph Guards["功能开关 - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ button_indev 注册"]
    F2 --> ERC["encoder_read_cb\n+ encoder_indev 注册"]
    F3 --> SRC["switch_read_cb\n+ switch_indev 注册"]
    F4 --> PRC["potentiometer_read_cb\n+ potentiometer_indev 注册"]
```

---

## 初始化时序上下文

这些回调作为 `init_lvgl()` 内部最后一步硬件初始化步骤进行注册，而 `init_lvgl()` 本身在 `board_init()` 接近末尾处被调用。`control_events_init()` 必须在 *init_lvgl()* 之后运行，因为 `lv_event_register_id()` 要求先完成 LVGL 的初始化。

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as 显示驱动
    participant PHY as phy_* 驱动
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [若 TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [若 BUTTONS]
    BI->>PHY: phy_encoder_configure()        [若 ENCODER]
    BI->>PHY: phy_switch_configure()         [若 SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [若 POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [若 BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: 注册 button_read_cb、<br/>encoder_read_cb、<br/>switch_read_cb、<br/>potentiometer_read_cb<br/>作为 LVGL indev 读取回调
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() 用于<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: 完成
    BI-->>APP: ESP_OK
```

---

## 相关文档

| 文档 | 关系 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 父模块 —— `board_init()` 编排、所有开发板概述 |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | 同级模块 —— `init_lvgl()` 实现；这些回调注册的位置 |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | 同级模块 —— `lvgl_flush_cb`、`notify_lvgl_flush_ready`、显示流水线 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | 同级模块 —— `touch_read_cb`、`init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | 物理驱动层：`phy_buttons`、`phy_encoder`、`phy_potentiometer`、`phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | `control_event_t` 类型、`control_events_init()`、自定义 LVGL 事件 ID |
