---
title: "物理输入模块"
---

# 物理输入模块

## 简介

**physical_inputs** 模块为 CNC 手持控制器开发板上使用的独立非触摸输入设备提供底层硬件驱动。它是 BSP 层中唯一专门处理人工操作机械控件的子模块：按键、正交旋转编码器、多档位选择开关和模拟电位器。

每个驱动都是自包含的：它对外暴露 **configure / read / deinit** 生命周期，并且与具体开发板无关。开发板特定的接线（GPIO 编号、ADC 通道、上拉策略、消抖时序等）在运行时通过类型化的配置结构体注入，使驱动代码在所有受支持的开发板变体之间保持共用。

该模块位于：

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## 架构概述

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + 去抖\n3 个按键"]
        ENC["phy_encoder\nESP-IDF PCNT\n正交解码"]
        POT["phy_potentiometer\nADC 单次采样\n滑动端位置"]
        SWT["phy_switch\nGPIO + 去抖\n4 档选择开关"]
    end

    subgraph bsp["BSP 层 - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["LVGL 输入设备层"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n（按键）"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n（电位器）"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n（开关）"]
    end

    subgraph events["控制事件系统"]
        CE["control_event_t\n统一事件描述符"]
        CEI["control_events_init()\n自定义 LVGL 事件码"]
    end

    SCR["活动屏幕\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## 组件说明

### 1. `phy_buttons` — 物理按键

**文件：** `phy_buttons_config.h`、`phy_buttons.h`、`phy_buttons.c`

管理最多 **3 个独立的按键**，它们连接到 GPIO 引脚。该驱动在内部处理去抖和有效电平极性，对外提供一个简单的布尔数组读取接口。

#### 配置结构

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| 字段               | 类型         | 说明                                                   |
|--------------------|--------------|--------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | GPIO 编号，每个按键一个（索引 0–2）                    |
| `pullups_enabled`  | `bool`       | 启用 ESP-IDF 内部上拉电阻                              |
| `debounce_ms`      | `uint32_t`   | 触点抖动滤波，通常为 20–50 ms                          |
| `active_low`       | `bool`       | 按键接 GND 时为 `true`；接 VCC 一侧时为 `false`        |

#### API

| 函数 | 说明 |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | 初始化 GPIO 引脚和去抖状态 |
| `phy_buttons_read(bool states[3])` | 将当前按下/释放状态填入 `states[]` |
| `phy_buttons_deinit(void)` | 释放 GPIO 资源 |

---

### 2. `phy_encoder` — 正交旋转编码器

**文件：** `phy_encoder_config.h`、`phy_encoder.h`、`phy_encoder.c`

使用 ESP-IDF 的 **PCNT（脉冲计数器）** 外设实现硬件加速的正交解码。两个 PCNT 通道对两路相位信号的上升沿和下降沿都进行解码（**4× 分辨率**）。自 a14 起，计数器由一个 10 ms 采样定时器读取为绝对位置（见下文），因此快速旋转不会丢失。

#### 配置结构

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| 字段 | 说明 |
|---|---|
| `pin_a` / `pin_b` | A 相与 B 相的 GPIO 连接（正交信号对） |
| `steps_per_rev` | 供上层将原始点击数换算为圈数 |
| `pcnt_high_limit` / `pcnt_low_limit` | 硬件计数器限值；发生回绕时，驱动的累加器（`accum_count`）会加上该限值，因此上报的位置始终保持绝对值 |
| `pcnt_glitch_ns` | 硬件去抖；默认 500 ns 在抗噪能力与灵敏度之间取得平衡 |

#### 采样模型（a14）

该驱动为手轮点动而重写（[handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)）：

- **绝对位置，永不清零。** PCNT 单元创建时带有 `accum_count`：当硬件计数器回绕时，驱动会把高／低限值加到内部累加器上，因此 `pcnt_unit_get_count()` 返回的是绝对位置，计数器无需清零（清零会丢失其间到达的脉冲）。限值处的监测点只是为了让 `accum_count` 能感知回绕；原先的 ISR + FreeRTOS 队列已被移除。
- **由 `esp_timer` 每 10 ms 采样一次**（`SAMPLE_PERIOD_US`），与 LVGL 循环相互独立——屏幕重绘时 LVGL 循环可能延迟 100–300 ms。定时器以向下取整除法（四舍五入到最近的定位齿）将脉冲换算为定位齿（`PULSES_PER_DETENT` = 4，4× 解码），因此静止时 ±1 个脉冲的抖动绝不会改变计数。
- **速度** = 10 次采样（100 ms）滑动窗口内的定位齿数量，单位为定位齿／秒。
- 定时器写入的值为 32 位对齐（在 Xtensa 上是原子的），其他任务读取时无需加锁。

#### API

| 函数 | 说明 |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | 初始化 PCNT 单元（两个通道、`accum_count`、限值监测点），复位位置与速度窗口，启动采样定时器 |
| `phy_encoder_read(int32_t *steps)` | 自上次调用以来的定位齿数（当前绝对位置 − 上次调用返回的位置）：两次调用之间不会丢失任何计数。由 LVGL 输入设备使用 |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | 自初始化以来的绝对定位齿位置（永不清零） |
| `phy_encoder_get_read_position(int32_t *position)` | 最近一次 `phy_encoder_read()` 调用时的绝对位置（a14） |
| `phy_encoder_get_speed(uint32_t *speed)` | 100 ms 窗口内的旋转速度，单位为定位齿／秒（a14） |
| `phy_encoder_reset_steps(void)` | 丢弃尚未由 `phy_encoder_read()` 返回的定位齿；绝对位置保留（其他使用者会自行跟踪） |
| `phy_encoder_get_config(phy_encoder_config_t *)` | 将当前配置拷贝到外部 |
| `phy_encoder_deinit(void)` | 先停止采样定时器，然后停止、禁用并删除 PCNT 单元 |

#### 4× 正交解码 —— 通道配置

```mermaid
graph LR
    subgraph ChanA["PCNT 通道 A（在 pin_a 上检测边沿，在 pin_b 上检测电平）"]
        A1["上升沿 → +1\n当 pin_b = LOW 时"]
        A2["下降沿 → −1\n当 pin_b = LOW 时"]
        A3["反向动作\n当 pin_b = HIGH 时"]
    end
    subgraph ChanB["PCNT 通道 B（在 pin_b 上检测边沿，在 pin_a 上检测电平）"]
        B1["上升沿 → +1\n当 pin_a = HIGH 时"]
        B2["下降沿 → −1\n当 pin_a = HIGH 时"]
        B3["反向动作\n当 pin_a = LOW 时"]
    end
    formula["4 个 PCNT 计数 = 1 次逻辑点击\n定位格数 = pulses_to_detents（绝对计数）"]
```

任一通道的每个边沿都会计入计数。10 ms 采样定时器将 PCNT 的绝对计数转换为档位（`pulses_to_detents()`：每个档位 4 个脉冲，四舍五入到最接近的档位），`phy_encoder_read()` 返回与上次返回位置之间的差值：

```c
*steps        = position - read_position;  // detents since the last read
read_position = position;
```

---

### 3. `phy_potentiometer` — 模拟电位器

**文件：** `phy_potentiometer_config.h`、`phy_potentiometer.h`、`phy_potentiometer.c`

通过 ESP-IDF 的 **ADC 单次采样（ADC oneshot）** API 从电阻式电位器读取连续位置信号。原始 12 位 ADC 值可选择对多个采样取平均以降低噪声，然后再返回给调用者。

#### 配置结构

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| 字段 | 描述 |
|---|---|
| `channel` | 依据开发板特定的 ADC 通道分配，由 `pin` 映射得到 |
| `width` | `ADC_BITWIDTH_12` → 原始范围 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → 满量程 ≈ 3.3 V（最常见） |
| `filter_enabled` / `filter_samples` | 多采样平均；以降低延迟为代价减少 ADC 噪声 |

#### API

| 函数 | 描述 |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | 初始化 ADC 单次转换句柄并进行通道校准 |
| `phy_potentiometer_read(uint32_t *value)` | 读取原始 ADC 值（0–4095）；若变化量低于驱动阈值则返回 `ESP_ERR_INVALID_RESPONSE` |
| `phy_potentiometer_deinit(void)` | 删除 ADC 单次转换句柄 |

---

### 4. `phy_switch` — 4 位置选择开关

**文件：** `phy_switch_config.h`、`phy_switch.h`、`phy_switch.c`

解码**三线、4 位置旋转选择开关**，每个开关位置会激活 3 个 GPIO 输入的一种唯一组合。驱动在上报位置之前会先校验 GPIO 位模式是否为已知的有效状态，并在机械切换的过渡状态下返回 `ESP_ERR_INVALID_RESPONSE`。

#### 配置结构

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| 字段 | 描述 |
|---|---|
| `pins[3]` | 每个引脚编码 4 位置状态中的一位 |
| `pullups_enabled` | 启用 GPIO 上拉（在每个位置，滑动触点将某个引脚拉至 GND） |
| `debounce_ms` | 防止机械触点切换过程中出现虚假跳变 |

#### API

| 函数 | 描述 |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | 初始化 GPIO 引脚 |
| `phy_switch_read(bool states[4])` | 用解码后的 4 位置状态填充 `states[]`；对无效的引脚组合返回 `ESP_ERR_INVALID_RESPONSE` |
| `phy_switch_deinit(void)` | 释放 GPIO 资源 |

> **重要：** BSP 的 `switch_read_cb` 将 `ESP_ERR_INVALID_RESPONSE` 视为静默空操作，对无效状态**不**调用 `activity_process_event()`。这可以防止机械触点在位置之间抖动时引起屏幕的虚假唤醒。

---

## 数据流

```mermaid
sequenceDiagram
    participant HW as 硬件（GPIO / ADC / PCNT）
    participant DRV as phy_* 驱动
    participant CB as *_read_cb（BSP）
    participant ACT as activity_manager
    participant LVGL as LVGL indev 定时器（约 10 ms）
    participant SCR as 活动屏幕

    LVGL->>CB: 轮询节拍
    CB->>DRV: phy_*_read()
    DRV->>HW: 读取 GPIO / PCNT 计数器 / ADC
    HW-->>DRV: 原始值
    DRV-->>CB: 处理后的状态 / 增量

    alt 输入发生变化（超过阈值）
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = 正常 / false = 唤醒
        alt 正常运行
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else 唤醒周期（屏幕此前处于休眠状态）
            CB-->>LVGL: 静默消费事件，不派发到 UI
        end
    else 无变化或状态无效
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## 控制事件系统

所有四种物理输入类型共用一个统一的事件描述符，它在 LVGL 事件回调中作为 `user_data` 传递：

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

静态 `control_event_t` 实例按回调声明（而不是每个事件都在堆上分配），从而避免在轮询热路径中进行任何动态分配。

### 自定义 LVGL 事件代码

另有两种 LVGL 事件代码在启动时由 `control_events_init()` 注册（该函数在 `board_init()` 末尾被调用）：

| 事件代码 | 来源回调 | 含义 |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | 开关移动到一个新的有效位置 |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | 开关离开某个位置（过渡中） |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | 电位器滑动端值变化超过自适应阈值 |

其余输入使用的标准 LVGL 事件代码：

| 事件代码 | 来源回调 | 含义 |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | 按钮按下 |
| `LV_EVENT_RELEASED` | `button_read_cb` | 按钮释放（携带 `press_duration`） |
| `LV_EVENT_KEY` | `encoder_read_cb` | 编码器旋转：`LV_KEY_LEFT` 或 `LV_KEY_RIGHT` |

---

## LVGL 集成

每个物理输入都在 `init_lvgl()` 内部注册为 **LVGL 输入设备**（`lv_indev_t`），并由编译期特性开关保护：

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - 条件性 indev 注册"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (10 毫秒轮询)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 个虚拟点)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 个虚拟点)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **LVGL 线程安全性：** 所有 `*_read_cb` 函数都在 **核心 1** 的 LVGL 定时器任务中运行。它们绝不能阻塞，在热路径中绝不能进行动态内存分配，并且必须快速完成。LVGL 任务必须始终保持响应 —— 关于全局 LVGL 约束，请参见 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

### 编码器：自适应速率限制

编码器回调在向 LVGL 派发 `LV_EVENT_KEY` 之前会应用速度自适应节流，以防止快速旋转时 LVGL 被压垮：

| 距上次派发事件的时间 | 最小派发间隔 |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < 快速阈值 | 10 ms |

此外，每个轮询周期的事件数上限为 `max_events_per_call = 5`。旋转方向可通过 `ENCODER_INVERT_ROTATION` 编译期标志可选地反转。

### 电位器：自适应阈值

电位器回调使用滞回策略来区分真实用户输入与 ADC 噪声。原始 ADC 值（0–4095）在应用阈值之前会线性映射到 0–100：

| 条件 | 映射后的变化阈值 |
|---|---|
| 静默超过 `POT_INACTIVITY_THRESHOLD_MS` 之后 | `POT_WAKE_THRESHOLD_MAPPED`（高） |
| 活跃使用期间方向反转 | 1 个单位 |
| 活跃使用期间数值下降 | 2 个单位 |
| 活跃使用期间数值上升 | 3 个单位 |

### 按键：唤醒消耗

当按键按下使系统从显示休眠中唤醒时，该次按下-释放周期会被完全消耗（不会转发给当前活动屏幕）：

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## 初始化序列

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Display driver init\n(ILI9341 SPI + backlight)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|是| E["init_touch_controller()"]
    D -->|否| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|是| G["phy_buttons_configure()"]
    F -->|否| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|是| I["phy_encoder_configure()\nPCNT unit + 10 ms sampling timer"]
    H -->|否| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|是| K["phy_switch_configure()"]
    J -->|否| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|是| M["phy_potentiometer_configure()\nADC 单次转换句柄"]
    L -->|否| N
    M --> N["init_lvgl()\n按已启用的功能创建 lv_indev"]
    N --> O["control_events_init()\n注册自定义 LVGL 事件 ID"]
    O --> P["开发板就绪"]
```

---

## 开发板支持矩阵

物理输入驱动代码通过 `hardware/common/drivers/` 在所有开发板之间共享。目前只有 `pibot_pendant_v1_0` 通过其特性标志启用了全部四种物理输入类型：

| 开发板 | 按钮（3×） | 编码器 | 开关（4 位） | 电位器 |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*`（触摸面板） | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

没有物理输入的开发板遵循相同的 `board_init` 模式；由于对应的特性标志在其 `CMakeLists.txt` 中被设置为 `OFF`，因此不存在 `phy_*_configure()` 调用。

---

## 内存与实时性约束

| 驱动 | 堆分配 | 中断使用 |
|---|---|---|
| `phy_buttons` | 无 —— 仅静态 GPIO 状态 | 无 |
| `phy_encoder` | 在 `configure` 时一次性调用 `xQueueCreate(10)` | `encoder_pcnt_on_reach` 在 ISR 中运行；仅使用 `xQueueSendFromISR` |
| `phy_potentiometer` | 在 `configure` 时一次性创建 ADC 单次（oneshot）句柄 | 无 |
| `phy_switch` | 无 —— 仅静态 GPIO 状态 | 无 |

正常运行期间（`board_init` 完成后）**不会发生动态分配**。编码器 ISR 只使用 `xQueueSendFromISR` —— 这是 ISR 上下文中唯一安全的 FreeRTOS 调用。所有 BSP 读取回调仅使用栈上分配的局部变量和 `static` 变量，以避免堆碎片化。有关全平台的分配策略，请参阅 [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## 依赖关系图

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\n按钮 + 开关"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\n仅编码器"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\n仅电位器"]
    physical_inputs --> FREERTOS["FreeRTOS 队列\nPCNT ISR → 读取任务"]
    physical_inputs --> ESP3D_LOG["esp3d_log\n日志宏"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["LVGL lv_indev API"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **ESP-IDF GPIO 驱动** —— 由 `phy_buttons` 和 `phy_switch` 用于数字 I/O。
- **ESP-IDF PCNT 驱动** —— 仅由 `phy_encoder` 用于硬件正交解码。
- **ESP-IDF ADC oneshot** —— 仅由 `phy_potentiometer` 使用。
- **FreeRTOS Queue** —— 将 PCNT 中断服务程序桥接到任务上下文中的 `phy_encoder_read()`。
- **`esp3d_log`** —— 宏用法与日志级别请参见 [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md)。
- **`activity_manager`** —— 由 BSP 回调（而非驱动）调用，用于维护显示活动状态并检测唤醒周期。
- **LVGL** —— 输入设备由 BSP 层注册，而非由驱动本身注册。关于屏幕如何消费 `control_event_t` 数据，请参见 [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) 和 [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

---

## 相关文档

| 文档 | 主题 |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | LVGL 输入设备如何被 UI 屏幕使用 |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | 屏幕事件处理模式与 LVGL 线程规则 |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | 物理输入如何触发屏幕切换 |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | 在 `board_init` 中共同初始化的 SPI/RGB/i80 显示驱动 |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | GPIO 引脚分配、原理图和电路板布局 |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | ESP32 堆内存限制与分配规则 |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | 日志宏用法、级别与调试流程 |
