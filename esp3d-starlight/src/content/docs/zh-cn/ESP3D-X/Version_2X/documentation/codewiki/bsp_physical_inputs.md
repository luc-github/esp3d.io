---
title: "BSP 物理输入"
---

# BSP 物理输入

`bsp_physical_inputs` 模块为 PiBot CNC Pendant（`pibot_pendant_v1_0`）的物理输入设备提供底层驱动。它把四种不同的硬件外设——按键、旋转编码器、模拟电位器和 4 档旋转开关——抽象为一套统一的配置/读取 API，供 BSP 层调用。

这些驱动位于输入栈的最底层：它们负责硬件外设的生命周期（GPIO、PCNT、ADC），并对外提供简单的读取函数。BSP 的开发板初始化回调会把这些读取结果转换为 LVGL 输入设备事件，并以 `control_event_t` 结构体的形式路由到当前活动的屏幕。

---

## 模块在 HAL 中的位置

```mermaid
graph TD
    subgraph Application["应用层"]
        CNC["CNC 界面<br/>（状态、点动、宏…）"]
    end

    subgraph BSP["BSP 层 - pibot_pendant_v1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ 自定义 LVGL 事件"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - 物理输入驱动"]
        BTN["phy_buttons<br/>GPIO 消抖读取"]
        ENC["phy_encoder<br/>PCNT 正交解码"]
        POT["phy_potentiometer<br/>ADC 单次采样 + 滤波"]
        SW["phy_switch<br/>GPIO 位置解码"]
    end

    subgraph HW["ESP32 硬件外设"]
        GPIO["GPIO"]
        PCNT["PCNT 单元"]
        ADC["ADC 单次转换"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **适用开发板：** 这些驱动仅由 `pibot_pendant_v1_0` 使用。仅配备触摸屏的开发板（例如 `esp32s3_8048s043c`、`esp32_2432s028r`）不会实例化任何 `phy_*` 驱动。完整的开发板初始化上下文请参见 [bsp_board_initialization.md](bsp_board_initialization.md)，事件路由层请参见 [bsp_bsp_control_events.md](bsp_bsp_control_events.md)。

---

## 组件架构

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>配置 / 读取"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>配置 / 读取 / 反初始化"]
            EI["phy_encoder.c<br/>PCNT + ISR 队列"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>配置 / 读取"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>配置 / 读取 / 获取状态"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

每个子驱动都遵循相同的模式：

| 文件 | 作用 |
|---|---|
| `phy_<device>_config.h` | 配置结构体（引脚、时序、ADC 参数） |
| `phy_<device>.h` | 公共 API 声明 |
| `phy_<device>.c` | 实现；保存静态硬件状态 |

---

## 驱动参考

### phy_buttons — 按键

**文件：** `hardware/common/drivers/phy_buttons/`

#### 配置

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| 函数 | 说明 |
|---|---|
| `phy_buttons_configure(config)` | 按配置初始化 GPIO 引脚 |
| `phy_buttons_read(bool states[3])` | 带消抖地读取全部 3 个按键；按下时设置 `states[i] = true` |

#### 行为说明
- 三个按键在单次调用中一并读取；BSP 分两趟处理按下与释放的跳变，以避免漏掉多按键事件。
- `active_low = true` 是手持控制器上的硬件默认值（按键按下时将 GPIO 拉至 GND，并启用上拉）。

---

### phy_encoder — 旋转编码器

**文件：** `hardware/common/drivers/phy_encoder/`

#### 配置

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| 函数 | 描述 |
|---|---|
| `phy_encoder_configure(config)` | 创建 PCNT 单元、两个正交通道、毛刺滤波器、观察点回调，并开始计数 |
| `phy_encoder_read(int32_t *steps)` | 返回自上次调用以来的增量点击数；清除 PCNT 计数器 |
| `phy_encoder_get_total_steps(int32_t *total)` | 返回自初始化以来累计的绝对点击数 |
| `phy_encoder_reset_steps()` | 将累计计数器清零并清除 PCNT 单元 |
| `phy_encoder_get_config(config)` | 将当前活动配置复制到调用方提供的结构体中 |
| `phy_encoder_deinit()` | 停止、禁用并删除 PCNT 单元；释放事件队列 |

#### 内部实现：PCNT 正交解码

```mermaid
sequenceDiagram
    participant HW as "编码器引脚（A、B）"
    participant PCNT as "PCNT 单元（ESP-IDF）"
    participant ISR as "encoder_pcnt_on_reach（ISR）"
    participant Q as "FreeRTOS 队列"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: A/B 上的边沿跳变
    PCNT->>PCNT: 正交解码（每格 ±1，4X 模式）
    PCNT-->>ISR: 到达监视点（上限/下限）
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: 取出监视事件 → 若触及限位则复位
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: 增量格数
```

- **4X 模式** — A 和 B 的两侧边沿都会被计数，每个机械定位点产生 4 个脉冲。
- **限位监视点**（`pcnt_high_limit`、`pcnt_low_limit`）在计数器回绕时触发 ISR；ISR 将该事件加入队列，以便 `phy_encoder_read()` 在下一次轮询时复位累加器。
- **毛刺滤波器** — 500 ns 硬件滤波器（硬编码，覆盖 `pcnt_glitch_ns`）在 PCNT 层面抑制触点抖动。
- **中断优先级 1** 用于保持编码器 IRQ 的低延迟，同时不与更高优先级的外设冲突。

---

### phy_potentiometer — 模拟电位器

**文件：** `hardware/common/drivers/phy_potentiometer/`

#### 配置

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| 函数 | 说明 |
|---|---|
| `phy_potentiometer_configure(config)` | 使用给定的通道和衰减初始化 ADC 单次采样（oneshot）句柄 |
| `phy_potentiometer_read(uint32_t *value)` | 返回原始 ADC 读数（12 位时为 0–4095）；当 `filter_enabled = true` 时应用多采样平均 |

#### 在 BSP 中的用法

BSP 的 `potentiometer_read_cb` 将 0–4095 的原始值映射为 0–100，并应用**自适应噪声阈值**：

| 条件 | 应用的阈值 |
|---|---|
| 经过 `POT_INACTIVITY_THRESHOLD_MS` 无变化之后 | `POT_WAKE_THRESHOLD_MAPPED`（高——防止 ADC 噪声引起唤醒） |
| 检测到方向反转（使用中） | 1（超灵敏） |
| 下降方向（使用中） | 2 |
| 上升方向（使用中） | 3 |

当超过某个阈值时，BSP 会触发 `LV_EVENT_POTENTIOMETER_CHANGED`，并将 `control_event_t.steps` 设置为映射后的 0–100 值。

电位器在 CNC 状态屏幕（`status_screen.cpp`）上被用作**视图选择器**，用于在位置 / 倍率 / 规划器数据视图之间切换。屏幕级用法请参见 [cnc_common_screens.md](cnc_shared.md)。

---

### phy_switch — 4 位置旋转开关

**文件：** `hardware/common/drivers/phy_switch/`

#### 配置

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| 函数 | 描述 |
|---|---|
| `phy_switch_configure(config)` | 按配置初始化 GPIO 引脚 |
| `phy_switch_read(bool *states)` | 解码当前位置；将 `states[4]` 填充为独热编码（one-hot）（仅 `states[pos] = true`）；对非法引脚组合（切换过程中的抖动）返回 `ESP_ERR_INVALID_RESPONSE` |
| `phy_switch_get_state(uint32_t *key_code)` | 返回当前位置索引（0–3） |

#### 行为说明
- **3 个 GPIO 引脚 → 4 个位置**，采用二进制编码。非法组合（不是位置 0–3 的有效 3 位模式）返回 `ESP_ERR_INVALID_RESPONSE`。
- BSP 会忽略无效返回值，且不调用 `activity_process_event()`，从而避免在位置切换过程中出现虚假的屏幕唤醒。
- 开关事件用于点动屏幕和宏屏幕中的轴/步进大小选择。参见 [cnc_common_screens.md](cnc_shared.md)。

---

## 数据流：从物理输入到 LVGL 屏幕

```mermaid
flowchart TD
    subgraph HW["硬件"]
        BTN_HW["按键<br/>GPIO x3"]
        ENC_HW["编码器<br/>GPIO A/B → PCNT"]
        POT_HW["电位器<br/>GPIO → ADC"]
        SW_HW["旋转开关<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - LVGL 输入设备回调"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["LVGL 事件分发"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["活动 LVGL 屏幕"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|唤醒检查| ACT
    ECB -->|唤醒检查| ACT
    PCB -->|唤醒检查| ACT
    SCB -->|仅有效状态| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## 控制事件结构

四个驱动都通过 BSP 中定义的共享 `control_event_t` 类型上报：

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

自定义 LVGL 事件码在启动时由 `control_events_init()` 注册：

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

标准 LVGL 事件（`LV_EVENT_PRESSED`、`LV_EVENT_RELEASED`、`LV_EVENT_KEY`）分别复用于按钮和编码器。

完整的控制事件分类体系与注册生命周期，参见 [bsp_bsp_control_events.md](bsp_bsp_control_events.md)。

---

## 编码器自适应速度节流

BSP 编码器回调会根据用户旋转的快慢来限制输出速率，在保持快速旋转响应流畅的同时，防止 LVGL 队列饱和：

```mermaid
flowchart TD
    R["phy_encoder_read() → clicks ≠ 0"]
    T["测量 time_since_last（ms）"]
    S1{"≥ SLOW 阈值？"}
    S2{"≥ NORMAL 阈值？"}
    S3{"≥ FAST 阈值？"}

    R --> T --> S1
    S1 -- 是 --> I1["min_interval = 80 ms"]
    S1 -- 否 --> S2
    S2 -- 是 --> I2["min_interval = 40 ms"]
    S2 -- 否 --> S3
    S3 -- 是 --> I3["min_interval = 20 ms"]
    S3 -- 否 --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval？"}
    CHK -- 是 --> SEND["发送最多 5 个 LV_EVENT_KEY 事件<br/>（每次步进 = ±1，方向 = LV_KEY_LEFT/RIGHT）"]
    CHK -- 否 --> SKIP["跳过（data->state = RELEASED）"]
```

- 每次回调调用最多 5 个事件，可防止快速旋转时 LVGL 队列的级联堆积。
- `ENCODER_INVERT_ROTATION` 编译期标志会在方向映射之前对 `clicks` 取反，从而允许以任意方向物理安装而无需修改驱动。

---

## 唤醒集成

全部四个 BSP 回调都参与**活动管理器**，以支持屏幕调暗/休眠功能：

```mermaid
sequenceDiagram
    participant DRV as phy_* 驱动程序
    participant CB as BSP 读取回调
    participant AM as activity_process_event()
    participant UI as 活动 LVGL 屏幕

    CB->>DRV: 读取硬件状态
    DRV-->>CB: 状态已改变
    CB->>AM: activity_process_event()
    alt 系统之前处于休眠状态
        AM-->>CB: 返回 false（唤醒事件）
        CB->>CB: 消费输入——请勿发送至 UI
        Note over CB: 防止唤醒时误触发点动/操作
    else 系统已处于唤醒状态
        AM-->>CB: 返回 true
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**关键区别：** 对于无效的 GPIO 组合（机械切换过程中的抖动噪声），`phy_switch_read()` 会返回 `ESP_ERR_INVALID_RESPONSE`。在这种情况下，BSP 的 `switch_read_cb` 会完全跳过 `activity_process_event()`，从而避免开关在两个位置之间弹跳时造成意外唤醒。

---

## 编码器 PCNT 生命周期

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        已创建 PCNT 单元
        已安装两个正交通道
        已设置毛刺滤波器（500 ns）
        观察点：上限 + 下限
        已注册 ISR 回调
        已创建队列（深度 10）
        计数器已清零并启动
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + 清零 [每次读取]
    Counting --> LimitHit : 观察点触发 → ISR → 队列
    LimitHit --> Counting : phy_encoder_read() 读取队列 → 重置累加器
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        状态变量已清零
    end note
```

---

## 开发板支持矩阵

| 开发板 | 按键 | 编码器 | 电位器 | 开关 | 触摸 |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

所有开发板的触摸控制器驱动都在 [bsp_touch_controllers.md](bsp_touch_controllers.md) 中介绍。

---

## ESP-IDF 外设使用概览

| 驱动 | ESP-IDF 外设 | 关键 API |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`、`gpio_get_level()` |
| `phy_encoder` | PCNT（脉冲计数器单元） | `pcnt_new_unit()`、`pcnt_new_channel()`、`pcnt_unit_register_event_callbacks()`、`pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC 单次采样 | `adc_oneshot_new_unit()`、`adc_oneshot_config_channel()`、`adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`、`gpio_get_level()` |

> **内存说明：** 所有驱动状态都保存在静态变量中。在 `phy_encoder_configure()` 之后不会再发生堆内存分配（该函数会为 PCNT 事件分配一个深度为 10 的 FreeRTOS 队列）。这满足项目关于关键路径避免运行时堆分配的约束。完整的分配策略请参见 `docs/guides/esp32_memory_constraints.md`。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | 承载 BSP 的 `board_init()`，它调用 `phy_*_configure()` 并注册 LVGL indev 回调 |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | 定义 `control_event_t`、`control_family_t` 以及本模块调用方所使用的自定义 LVGL 事件 ID |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | 面向电容/电阻触摸的并行输入子系统；共用同一套 BSP `board_init` 生命周期 |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | 触摸控制器所使用的 I2C/SPI 总线驱动；`phy_*` 驱动对其没有直接依赖 |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | 通用 ADC 传感器驱动；`phy_potentiometer` 是同一 ADC 单次采样模式的特化实例 |
| [cnc_common_screens.md](cnc_shared.md) | 消费来自按键、编码器、电位器和开关的 `control_event_t` 事件的 CNC 界面屏幕 |
