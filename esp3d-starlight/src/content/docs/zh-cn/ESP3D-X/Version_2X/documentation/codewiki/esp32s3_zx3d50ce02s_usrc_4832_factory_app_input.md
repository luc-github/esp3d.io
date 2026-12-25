---
title: "esp32s3_zx3d50ce02s_usrc_4832 工厂应用 — 输入子系统"
---

# esp32s3\_zx3d50ce02s\_usrc\_4832 工厂应用 — 输入子系统

`esp32s3_zx3d50ce02s_usrc_4832` 工厂应用的**输入子系统**汇集了制造测试与现场恢复过程中使用的所有人机接口设备驱动：三个物理 GPIO 按键、一个正交旋转编码器、一个 FT5x06 电容触摸控制器，以及一个以位操作方式驱动、用于听觉反馈的蜂鸣器。每个驱动都刻意做到极简——不使用 RTOS 队列、不使用中断、不做动态内存分配——因此工厂应用保持确定性，并且易于审计。

---

## 目录

1. [模块上下文](#1-模块上下文)
2. [架构概述](#2-架构概述)
3. [组件参考](#3-组件参考)
   - 3.1 [按键（`buttons.c`）](#31-按键buttonsc)
   - 3.2 [旋转编码器（`encoder.c`）](#32-旋转编码器encoderc)
   - 3.3 [触摸屏（`touch.c` / `touch.h`）](#33-触摸屏touchc--touchh)
   - 3.4 [蜂鸣器（`buzzer.c`）](#34-蜂鸣器buzzerc)
4. [硬件配置](#4-硬件配置)
5. [数据流与交互图](#5-数据流与交互图)
6. [流程](#6-处理流程)
7. [设计约束与不变量](#7-设计约束与不变量)
8. [跨开发板模式](#8-跨开发板模式)
9. [相关模块](#9-相关模块)

---

## 1. 模块上下文

本模块是 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) 的子模块，后者是独立的工厂/恢复应用，在刷写主手持控制器固件之前被烧录到 ESP32-S3 ZX3D50CE02S-USRC-4832 开发板上。

```
esp32s3_zx3d50ce02s_usrc_4832_factory_app
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_main     ← orchestration
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_display  ← gfx + ST7796 I80
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_input    ◄ THIS MODULE
├── esp32s3_zx3d50ce02s_usrc_4832_factory_app_storage  ← SD card
└── esp32s3_zx3d50ce02s_usrc_4832_factory_app_tools    ← flash helpers
```

主应用程序循环（参见 [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md)）会轮询每一个输入源；本模块提供了它所调用的四个轮询 API。

---

## 2. 架构概述

```mermaid
graph TD
    subgraph Factory_App_Input["工厂应用 - 输入子系统"]
        direction TB
        BTN["buttons.c\nGPIO 轮询 + 消抖"]
        ENC["encoder.c\nPCNT 正交解码"]
        TCH["touch.c\nFT5x06 经 I2C"]
        BUZ["buzzer.c\n位模拟方波"]
    end

    subgraph ESP_IDF["ESP-IDF 驱动"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c\n（共享组件）"]
        FT5["touch_ft5x06\n（共享组件）"]
        ROM["esp_rom_sys\n（延时）"]
    end

    subgraph Hardware["物理硬件"]
        HW_BTN["3 个轻触按键\n（低电平有效）"]
        HW_ENC["旋转编码器\n（A/B 正交信号）"]
        HW_TCH["FT5x06 触摸控制 IC\n（I2C）"]
        HW_BUZ["蜂鸣器\n（无源）"]
    end

    subgraph Config["hw_config.h"]
        PINS["引脚分配\nBUTTON_n_PIN\nENCODER_A/B_PIN\nTOUCH_*\nBUZZER_PIN"]
    end

    MAIN["main.c\n（出厂应用主循环）"]

    Config --> BTN & ENC & TCH & BUZ

    BTN  --> GPIO --> HW_BTN
    ENC  --> PCNT --> HW_ENC
    TCH  --> I2C  --> FT5 --> HW_TCH
    BUZ  --> GPIO & ROM --> HW_BUZ

    MAIN -->|"buttons_init / button_is_pressed\nbutton_wait_press"| BTN
    MAIN -->|"encoder_init / encoder_read"| ENC
    MAIN -->|"touch_init / touch_read"| TCH
    MAIN -->|"buzzer_init / buzzer_beep_short"| BUZ
```

所有驱动都遵循相同的两阶段生命周期：启动时执行一次 **init**，随后在主循环中执行 **poll**。没有回调，没有 ISR，没有队列。

---

## 3. 组件参考

### 3.1 按键（`buttons.c`）

**用途：** 提供对三个物理按键的阻塞式与非阻塞式访问，并内置 50 ms 软件去抖。

#### 类型

| 标识符 | 描述 |
|---|---|
| `button_id_t` | 枚举：`BTN_1`、`BTN_2`、`BTN_3`、`BTN_NONE`（定义于 `buttons.h`） |

#### 函数

---

##### `pin_bit` *（本地辅助函数）*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

内部辅助函数。当 `pin` 是有效的 GPIO 时返回 `1ULL << pin`，否则返回 `0`。这样可以避免在位掩码表达式中直接对 `GPIO_NUM_NC`（负值）移位时产生的编译期负数移位警告。

---

##### `buttons_init`

```c
void buttons_init(void)
```

将三个按钮 GPIO 全部配置为输入，并启用内部上拉。按钮引脚取自 `hw_config.h`（`BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）。

**保护判断：** 如果三个引脚都解析为 `GPIO_NUM_NC`（该开发板变体上没有实体按钮），函数会构造一个零掩码并立即返回，不会触碰 GPIO 驱动。

**应用的 GPIO 配置：**

| 字段 | 值 |
|---|---|
| 模式 | `GPIO_MODE_INPUT` |
| 上拉 | `GPIO_PULLUP_ENABLE` |
| 下拉 | `GPIO_PULLDOWN_DISABLE` |
| 中断 | `GPIO_INTR_DISABLE` |

---

##### `button_is_pressed`

```c
bool button_is_pressed(button_id_t btn)
```

如果指定按钮当前处于按下状态，则返回 `true`（低电平有效逻辑——`0` 电平表示按下）。如果按钮 ID 超出范围或引脚无效（`GPIO_NUM_NC`），则立即返回 `false`。

---

##### `button_wait_press`

```c
button_id_t button_wait_press(uint32_t timeout_ms)
```

阻塞式轮询。以 20 ms 为周期循环扫描所有按钮，直到检测到按下或 `timeout_ms` 毫秒超时。将 `timeout_ms` 传入 `0` 表示无限等待。

**去抖序列：**
1. 检测下降沿（GPIO 电平 → 0）。
2. 等待 50 ms（`DEBOUNCE_MS`）。
3. 确认仍处于按下状态。
4. 等待释放（电平 → 1）。
5. 释放后再等待 50 ms 去抖。
6. 返回 `button_id_t`。

超时时返回 `BTN_NONE`。

---

#### 按钮状态机

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Detected : GPIO 电平 = 0
    Detected --> Debounce_Wait : 等待 50 ms
    Debounce_Wait --> Confirmed : 仍处于按下状态
    Debounce_Wait --> Idle : 已释放（毛刺）
    Confirmed --> Wait_Release : 记录按键
    Wait_Release --> Release_Debounce : GPIO 电平 = 1
    Release_Debounce --> Return_ID : 等待 50 ms
    Return_ID --> [*]
    Idle --> Timeout : elapsed >= timeout_ms 并且 timeout_ms != 0
    Timeout --> [*] : 返回 BTN_NONE
```

---

### 3.2 旋转编码器（`encoder.c`）

**用途：** 使用 ESP32-S3 的硬件脉冲计数器（PCNT）外设解码正交旋转编码器。返回自上次调用以来的档位点击次数；不使用队列或中断。

#### 常量

| 宏 | 值 | 说明 |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | 每个物理档位对应的原始 PCNT 边沿数。如果旋转感觉过于灵敏或过于迟钝，可调整此值。 |

#### 函数

---

##### `encoder_init`

```c
esp_err_t encoder_init(void)
```

配置两个 PCNT 通道以实现完整的正交解码（`ENCODER_A_PIN`、`ENCODER_B_PIN` 来自 `hw_config.h`）。

**保护：** 如果任一引脚为 `GPIO_NUM_NC`，则立即返回 `ESP_OK`。在这种情况下，`encoder_read()` 会安全地返回 `0`。

**应用的配置：**

| 设置 | 值 |
|---|---|
| PCNT 高限 | `+1000` |
| PCNT 低限 | `-1000` |
| 毛刺滤波器 | `max_glitch_ns = 1000`（与主固件一致） |
| 上拉 | A 和 B 引脚均启用内部上拉 |
| 通道 A 边沿 | ENCODER_A_PIN：上升沿 `DECREASE`，下降沿 `INCREASE` |
| 通道 A 电平 | ENCODER_B_PIN：高 → KEEP，低 → INVERSE |
| 通道 B 边沿 | ENCODER_B_PIN：上升沿 `INCREASE`，下降沿 `DECREASE` |
| 通道 B 电平 | ENCODER_A_PIN：高 → KEEP，低 → INVERSE |

---

##### `encoder_read`

```c
int encoder_read(void)
```

读取累积的 PCNT 计数值，将其转换为档位点击数（`count / PULSES_PER_DETENT`），清除计数器，并返回点击数。如果编码器尚未初始化，或自上次调用以来尚未完成一个完整的档位，则返回 `0`。

**注意：** 每次读取后计数器都会被清除。不足一个完整档位的余数脉冲将被丢弃。这样做牺牲了不足一档的精度，以避免累积漂移，对于工厂菜单导航而言这是可以接受的。

返回值：正值 = 顺时针，负值 = 逆时针（符号取决于实际接线；如果方向相反，请交换 `PCNT_CHANNEL_EDGE_ACTION_INCREASE` / `DECREASE`）。

---

#### PCNT 通道接线

```mermaid
graph LR
    subgraph Channel_A["通道 A"]
        A_EDGE["边沿：ENCODER_A_PIN\n上升=DECREASE / 下降=INCREASE"]
        B_LEVEL["电平：ENCODER_B_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    subgraph Channel_B["通道 B"]
        B_EDGE["边沿：ENCODER_B_PIN\n上升=INCREASE / 下降=DECREASE"]
        A_LEVEL["电平：ENCODER_A_PIN\nHIGH=KEEP / LOW=INVERSE"]
    end
    A_EDGE --> PCNT_UNIT["PCNT 计数器\n范围：-1000..+1000\n毛刺滤波：1000 ns"]
    B_LEVEL --> PCNT_UNIT
    B_EDGE --> PCNT_UNIT
    A_LEVEL --> PCNT_UNIT
    PCNT_UNIT --> encoder_read["encoder_read()\ncount / 4 = 点击数"]
```

---

### 3.3 触摸屏（`touch.c` / `touch.h`）

**用途：** 对共享的 `touch_ft5x06` 硬件驱动组件的轻量封装。通过 I2C 初始化 FT5x06 电容触摸 IC，并返回已重新缩放为屏幕像素的触摸坐标。

#### 类型

```c
/* touch.h */
typedef struct {
    bool    pressed;   /* true if a finger is detected */
    int16_t x;         /* screen X pixel [0 .. SCREEN_WIDTH-1], or -1 if not pressed */
    int16_t y;         /* screen Y pixel [0 .. SCREEN_HEIGHT-1], or -1 if not pressed */
} touch_point_t;
```

#### 函数

---

##### `touch_init`

```c
void touch_init(void)
```

初始化 I2C 总线（`bus_i2c_init`），并使用来自 `hw_config.h` 的编译期常量配置 FT5x06 控制器（`touch_ft5x06_configure`）。

**关键设计决策（记录在文件头部）：**

- **固定 `x_max` / `y_max`：** 自动检测被有意禁用。在另一块开发板（esp32s3_hmi43v3）上发现 FT5x06 报告的自动检测值不可靠；因此主动采用 `hw_config.h` 中的固定值，以避免再次出现该问题。
- **没有独立的触摸复位：** `TOUCH_RST_PIN` 为 `GPIO_NUM_NC`。触摸 IC 与显示屏共用物理复位线（`TFT_RST_PIN`）。显示驱动（`st7796_i80_init()`，在 `main.c` 中于 `touch_init()` 之前调用）已经发出复位脉冲，其副作用是使 FT5x06 退出复位状态。因此 `touch_init()` 必须在显示初始化**之后**调用。
- 出现任何初始化错误时，`s_initialized` 保持为 `false`，后续的 `touch_read()` 调用会返回安全的“未按下”值，而不会导致崩溃。

**所应用的 FT5x06 配置字段：**

| 字段 | `hw_config.h` 中的来源 |
|---|---|
| `i2c_addr` | `TOUCH_I2C_ADDR_LIST` |
| `i2c_port` | `TOUCH_I2C_PORT_IDX` |
| `i2c_clk_speed` | `TOUCH_I2C_FREQ_HZ` |
| `rst_pin` | `TOUCH_RST_PIN`（`GPIO_NUM_NC`） |
| `int_pin` | `TOUCH_IRQ_PIN` |
| `swap_xy` | `TOUCH_SWAP_XY_FLAG` |
| `invert_x` | `TOUCH_MIRROR_X_FLAG` |
| `invert_y` | `TOUCH_MIRROR_Y_FLAG` |
| `x_max` | `TOUCH_X_MAX`（固定值，非自动检测） |
| `y_max` | `TOUCH_Y_MAX`（固定值，非自动检测） |

---

##### `touch_read`

```c
touch_point_t touch_read(void)
```

调用 `touch_ft5x06_read()`，并将控制器的原始坐标映射为屏幕像素：

```
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max()
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max()
```

如果驱动未初始化或未检测到手指，则返回 `{ .pressed = false, .x = -1, .y = -1 }`。

---

#### 触摸坐标处理流程

```mermaid
flowchart LR
    HW["FT5x06 芯片\n（原始 I2C 数据）"]
    DRV["touch_ft5x06_read()\n共用硬件驱动"]
    SCALE["坐标重新缩放\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    APP["touch_point_t\n{pressed, x, y}\n以屏幕像素为单位"]

    HW -->|"I2C 轮询"| DRV --> SCALE --> APP
```

---

### 3.4 蜂鸣器（`buzzer.c`）

**用途：** 通过在 GPIO 上进行软件位操作（bit-banging），发出简短的确认提示音（40 ms，约 2700 Hz）。无需 PWM 或 LEDC 外设。

#### 常量

| 宏 | 值 | 说明 |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700` | 方波翻转频率，单位 Hz |
| `BEEP_DURATION_MS` | `40` | 蜂鸣总时长，单位毫秒 |

#### 函数

---

##### `pin_bit` *（本地辅助函数）*

```c
static uint64_t pin_bit(gpio_num_t pin)
```

与 `buttons.c` 中相同的保护辅助函数。返回有效的 GPIO 位掩码，若为 `GPIO_NUM_NC` 则返回 `0`。可避免在构造 `gpio_config.pin_bit_mask` 时出现编译期的负位移告警。

---

##### `buzzer_init`

```c
void buzzer_init(void)
```

将 `BUZZER_PIN` 配置为推挽输出并驱动为低电平。如果 `BUZZER_PIN` 为 `GPIO_NUM_NC`（该开发板变体上没有蜂鸣器），则立即返回。

---

##### `buzzer_beep_short`

```c
void buzzer_beep_short(void)
```

通过在目标频率上翻转 GPIO 并使用忙等待延时（`esp_rom_delay_us`）产生一次短促的蜂鸣声。

**时序计算：**

```
half_period_us = 1 000 000 / (2 x 2700) = ~185 us
cycles         = (2700 x 40) / 1000     = 108 full square-wave cycles
```

该函数会阻塞调用它的任务约 40 ms。这在工厂测试场景中是有意为之的——主循环并非时间敏感，而听觉反馈必须与用户操作（按键确认、菜单选择）保持同步。此函数**不得**在 ISR 上下文中调用。

---

## 4. 硬件配置

本开发板的所有引脚分配与调优常量都集中在 `hw_config.h`（板级专属）中。下表汇总了本模块所使用的逻辑常量。

| 常量 | 驱动 | 说明 |
|---|---|---|
| `BUTTON_1_PIN` | buttons.c | 物理按键 1 的 GPIO |
| `BUTTON_2_PIN` | buttons.c | 物理按键 2 的 GPIO |
| `BUTTON_3_PIN` | buttons.c | 物理按键 3 的 GPIO |
| `ENCODER_A_PIN` | encoder.c | PCNT 正交编码器通道 A 的 GPIO |
| `ENCODER_B_PIN` | encoder.c | PCNT 正交编码器通道 B 的 GPIO |
| `TOUCH_I2C_PORT_IDX` | touch.c | I2C 外设端口编号 |
| `TOUCH_I2C_SDA_PIN` | touch.c | I2C SDA 的 GPIO |
| `TOUCH_I2C_SCL_PIN` | touch.c | I2C SCL 的 GPIO |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C 时钟速率 |
| `TOUCH_I2C_ADDR_LIST` | touch.c | FT5x06 的 I2C 地址 |
| `TOUCH_IRQ_PIN` | touch.c | 触摸中断 GPIO（可选，未使用轮询方式） |
| `TOUCH_RST_PIN` | touch.c | `GPIO_NUM_NC`——与 `TFT_RST_PIN` 共用 |
| `TOUCH_SWAP_XY_FLAG` | touch.c | 轴交换标志 |
| `TOUCH_MIRROR_X_FLAG` | touch.c | X 轴镜像标志 |
| `TOUCH_MIRROR_Y_FLAG` | touch.c | Y 轴镜像标志 |
| `TOUCH_X_MAX` | touch.c | 固定的原始 X 轴满量程（不自动检测） |
| `TOUCH_Y_MAX` | touch.c | 固定的原始 Y 轴满量程（不自动检测） |
| `SCREEN_WIDTH` | touch.c | 目标显示屏像素宽度 |
| `SCREEN_HEIGHT` | touch.c | 目标显示屏像素高度 |
| `BUZZER_PIN` | buzzer.c | 驱动无源蜂鸣器的 GPIO |

任何定义为 `GPIO_NUM_NC` 的引脚都会使相应驱动静默跳过初始化。这使得同一组源文件可以在可能省略某些外设的不同板型变体上编译并正常工作。

---

## 5. 数据流与交互图

### 5.1 模块依赖关系图

```mermaid
graph TD
    subgraph This_Module["输入子系统（本模块）"]
        BTN["buttons.c"]
        ENC["encoder.c"]
        TCH["touch.c / touch.h"]
        BUZ["buzzer.c"]
    end

    subgraph Shared_HW["共享硬件驱动"]
        FT5X06["touch_ft5x06\nhardware/common/drivers/touch_ft5x06/"]
        BUS_I2C["bus_i2c\nhardware/common/drivers/bus_i2c/"]
    end

    subgraph ESPIDF["ESP-IDF"]
        GPIO_DRV["driver/gpio"]
        PCNT_DRV["driver/pulse_cnt"]
        ROM_DRV["esp_rom_sys"]
    end

    HW_CONFIG["hw_config.h\n（板级引脚映射）"]
    MAIN_APP["工厂应用主程序\n(factory_app_main)"]

    HW_CONFIG --> BTN & ENC & TCH & BUZ

    BTN --> GPIO_DRV
    ENC --> PCNT_DRV
    TCH --> BUS_I2C --> FT5X06
    BUZ --> GPIO_DRV
    BUZ --> ROM_DRV

    MAIN_APP --> BTN & ENC & TCH & BUZ
```

### 5.2 初始化流程

显示驱动必须在 `touch_init()` 之前运行，因为 FT5x06 与 TFT 共用复位线。

```mermaid
sequenceDiagram
    participant main  as main.c（app_main）
    participant disp  as gfx / 显示驱动
    participant btn   as buttons.c
    participant enc   as encoder.c
    participant tch   as touch.c
    participant buz   as buzzer.c
    participant idf   as ESP-IDF 驱动

    Note over main: 开发板上电 / app_main()

    main ->> disp: st7796_i80_init()
    Note over disp: 显示屏复位脉冲同时使 FT5x06 退出复位状态

    main ->> btn: buttons_init()
    btn  ->> idf: gpio_config(BTN_1..3, INPUT + PULLUP)

    main ->> enc: encoder_init()
    enc  ->> idf: pcnt_new_unit() + 2x pcnt_new_channel()
    enc  ->> idf: pcnt_unit_start()

    main ->> tch: touch_init()
    tch  ->> idf: bus_i2c_init(port, SDA, SCL)
    tch  ->> idf: touch_ft5x06_configure(config)

    main ->> buz: buzzer_init()
    buz  ->> idf: gpio_config(BUZZER_PIN, OUTPUT)

    Note over main: 所有输入就绪，进入工厂菜单循环
```

### 5.3 运行时轮询周期

```mermaid
sequenceDiagram
    participant poll as 主循环（约 20 毫秒）
    participant btn  as button_is_pressed()
    participant enc  as encoder_read()
    participant tch  as touch_read()
    participant buz  as buzzer_beep_short()

    loop 每约 20 毫秒
        poll  ->> btn: 扫描 BTN_1、BTN_2、BTN_3
        btn  -->> poll: 按下 / 未按下

        poll  ->> enc: 获取自上次轮询以来的点击数
        enc  -->> poll: int（正数=CW，负数=CCW，0=无变化）

        poll  ->> tch: 读取触摸状态
        tch  -->> poll: touch_point_t {pressed, x, y}

        alt 用户操作已确认（例如菜单选择）
            poll ->> buz: buzzer_beep_short()
            Note over buz: 阻塞约 40 毫秒（bit-bang 忙等待）
        end
    end
```

---

## 6. 处理流程

### 6.1 按键检测与消抖（`button_wait_press`）

```mermaid
flowchart TD
    START([进入 button_wait_press]) --> POLL_LOOP

    POLL_LOOP["每 20 ms 扫描 BTN_1 至 BTN_3"]
    POLL_LOOP --> TIMEOUT_CHK{"elapsed >= timeout_ms\n且 timeout_ms != 0？"}
    TIMEOUT_CHK -->|是| RETURN_NONE([返回 BTN_NONE])
    TIMEOUT_CHK -->|否| LEVEL_CHK{"GPIO 电平 = 0\n（按键按下）？"}
    LEVEL_CHK -->|否| DELAY["vTaskDelay(20 ms)\nelapsed += 20"]
    DELAY --> POLL_LOOP

    LEVEL_CHK -->|是| DEBOUNCE1["vTaskDelay(50 ms)"]
    DEBOUNCE1 --> CONFIRM{"仍然按下？"}
    CONFIRM -->|否 - 毛刺| POLL_LOOP
    CONFIRM -->|是| WAIT_REL["轮询直到 GPIO = 1\n（按钮已释放）"]
    WAIT_REL --> DEBOUNCE2["vTaskDelay(50 ms)"]
    DEBOUNCE2 --> RETURN_ID([返回 button_id_t])
```

### 6.2 编码器读取与点击转换

```mermaid
flowchart TD
    START([调用了 encoder_read]) --> INIT_CHK{"s_initialized？"}
    INIT_CHK -->|否| RET0([返回 0])
    INIT_CHK -->|是| GET_COUNT["pcnt_unit_get_count()\ncount = 原始 PCNT 值"]
    GET_COUNT --> DIVIDE["clicks = count / PULSES_PER_DETENT\n（整数除法，余数丢弃）"]
    DIVIDE --> ANY{"clicks != 0？"}
    ANY -->|否| RET0B([返回 0])
    ANY -->|是| CLEAR["pcnt_unit_clear_count()\n（避免累积漂移）"]
    CLEAR --> RETCLICKS([返回点击])
```

### 6.3 触摸读取与坐标缩放

```mermaid
flowchart TD
    START([调用 touch_read]) --> INIT_CHK{"s_initialized？"}
    INIT_CHK -->|否| SAFE([返回 pressed=false, x=-1, y=-1])
    INIT_CHK -->|是| READ["touch_ft5x06_read()\n原始 x、y、is_pressed"]
    READ --> PRESSED{"is_pressed？"}
    PRESSED -->|否| SAFE2([返回 pressed=false, x=-1, y=-1])
    PRESSED -->|是| SCALE["x = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> RETPT([返回 touch_point_t])
```

---

## 7. 设计约束与不变量

| 约束 | 详情 |
|---|---|
| **禁止动态分配** | 所有状态都保存在 `static` 变量（`s_pcnt_unit`、`s_initialized`）中。本模块任何地方都不使用 `malloc`。 |
| **不使用 ISR 或队列** | 按键和触摸完全由调用方轮询。编码器使用硬件 PCNT 计数（由硬件累加计数值）；结果是轮询获取的，而非通过回调推送。 |
| **阻塞式蜂鸣** | `buzzer_beep_short()` 使用 `esp_rom_delay_us` 忙等待，会阻塞调用方约 40 ms。**不得**在 ISR 上下文中调用。在工厂菜单上下文中可以接受，因为该循环不是时间关键的。 |
| **每个驱动都有 GPIO_NUM_NC 保护** | 每个初始化函数都会在运行时检查引脚有效性。无效引脚会产生全零的位掩码或提前 `return`。对于省略了某些外设的开发板变体，构建仍然有效。 |
| **触摸复位与显示共用** | `TOUCH_RST_PIN = GPIO_NUM_NC`。FT5x06 必须在显示驱动发出复位脉冲**之后**初始化。违反此顺序会使触摸 IC 保持在复位状态，`touch_ft5x06_configure` 将会失败。 |
| **固定触摸缩放** | 已禁用 `x_max`/`y_max` 的自动检测。如果 IC 报告的范围与 `hw_config.h` 中指定的不同，坐标映射就会出错。如果 IC 发生变化，请手动更新 `hw_config.h`。 |
| **每次轮询都清除 PCNT 计数器** | 每次调用 `encoder_read()` 时，不足一个刻度的脉冲都会被丢弃。在轮询间隔小于或等于 100 ms、每个刻度 4 个脉冲的情况下，用户无法察觉这一点。 |
| **所有条件语句都使用大括号** | 按项目规则：`FACTORY_LOGD` 宏可能编译为空语句；每个 `if`/`else`/`for`/`while` 都使用 `{}`，以便在宏体消失后仍然保持正确。 |

---

## 8. 跨开发板模式

该输入子系统是同一模式在每块拥有工厂应用程序的开发板上的一个实例。同级实现遵循相同的公共 API 和文件结构，仅在硬件细节上有所不同：

| 开发板 | 触摸 IC | 显示总线 | 与本开发板的显著差异 |
|---|---|---|---|
| `esp32s3_zx3d50ce02s_usrc_4832`（本板） | FT5x06（I2C） | Intel 8080（ST7796） | RST 与 TFT 共用；x/y 最大值固定 |
| [`esp32s3_hmi43v3`](esp32s3_hmi43v3_factory_app_input.md) | FT5x06（I2C） | Intel 8080（RM68120） | 独立的 RST 引脚 |
| [`esp32s3_bzm_tft35_gt911`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911（I2C） | SPI（ST7796） | 不同的触摸驱动 |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_input.md) | 无 | RGB 并行 | 工厂应用中无触摸 |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_input.md) | XPT2046（SPI） | SPI（ILI9341） | 带校准的电阻式触摸 |

公共 API（`buttons_init`、`button_is_pressed`、`button_wait_press`、`encoder_init`、`encoder_read`、`touch_init`、`touch_read`、`touch_point_t`、`buzzer_init`、`buzzer_beep_short`）在所有开发板上完全相同，使 `main.c` 无需修改即可为每个目标编译。

---

## 9. 相关模块

| 模块 | 关系 |
|---|---|
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app`](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | 父级：本开发板的完整工厂应用程序 |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_main`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_main.md) | 直接调用方：在工厂菜单循环中轮询全部四个输入 API |
| [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_esp32s3_zx3d50ce02s_usrc_4832_factory_app_display`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_display.md) | 同级显示模块：必须最先初始化——它的复位脉冲会唤醒 FT5x06 触摸 IC |
| [`touch_drivers`](touch_drivers.md) | 共享的 `touch_ft5x06` 驱动组件，供 `touch.c` 使用 |
| [`bus_drivers`](bus_drivers.md) | 共享的 `bus_i2c` 组件，用于初始化 FT5x06 的 I2C 总线 |
| [`physical_input`](physical_input.md) | 共享的 `phy_encoder` 和 `phy_buttons` 驱动组件，供主固件 BSP 层使用 |
| [`esp32s3_zx3d50ce02s_usrc_4832_bsp`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | 本开发板主固件的 BSP；使用相同的 `touch_ft5x06` 驱动和 PCNT 编码器模式 |
| [`buzzer`](buzzer.md) | 主固件的声音模块（`esp3d_sound.h`）；工厂应用改用这个更简单的独立位操作（bit-bang）实现 |
