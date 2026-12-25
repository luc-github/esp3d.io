---
title: "pibot_pendant_v1_0_factory_app_input"
---

# pibot\_pendant\_v1\_0\_factory\_app\_input

PiBot Pendant v1.0 出厂/恢复应用的输入子系统。它为所有物理输入外设提供基于轮询的驱动——三个
按键、一个正交旋转编码器、一个电容式触摸屏，以及一个用于触觉反馈的蜂鸣器——直接构建在
ESP-IDF 基础组件之上，不使用任何 RTOS 队列、ISR，也不使用量产 BSP 所采用的抽象层。

---

## 目录

1. [用途与范围](#1-用途与范围)
2. [在出厂应用中的位置](#2-在出厂应用中的位置)
3. [模块架构](#3-模块架构)
4. [组件参考](#4-组件参考)
   - 4.1 [按键](#41-按键)
   - 4.2 [旋转编码器](#42-旋转编码器)
   - 4.3 [触摸控制器](#43-触摸控制器)
   - 4.4 [蜂鸣器](#44-蜂鸣器)
5. [数据类型](#5-数据类型)
6. [输入事件流程](#6-输入事件流程)
7. [硬件映射](#7-硬件映射)
8. [设计决策](#8-设计决策)
9. [相关模块](#9-相关模块)

---

## 1. 用途与范围

出厂/恢复应用独立于手持控制器的主固件运行。它的用途是硬件验证、OTA 分区管理，以及基于
SD 卡的固件更新。由于它必须在主固件缺失或损坏的情况下仍能工作，因此不能依赖主固件的高层
BSP 或驱动栈。

本输入模块提供了在出厂会话期间驱动手持控制器物理控件所需的绝对最小集合：

| 外设 | 文件 | 用途 |
|---|---|---|
| 按键（×3） | `buttons.c` | 菜单导航、确认操作 |
| 旋转编码器 | `encoder.c` | 列表滚动、数值调整 |
| FT6336U 触摸面板 | `touch.c / touch.h` | 基于触摸的菜单交互 |
| 无源蜂鸣器 | `buzzer.c` | 用户操作时的可听反馈 |

这四个驱动都**仅使用轮询**。不使用中断服务程序、不使用 FreeRTOS 事件组，也不使用环形缓冲区。
[`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) 中的主应用循环
直接调用每个驱动。

---

## 2. 在出厂应用中的位置

```mermaid
graph TD
    subgraph pibot_pendant_v1_0_factory_app["pibot_pendant_v1_0_factory_app"]
        MAIN["main.c\n(app_main / 菜单循环)"]
        INPUT["**输入模块** ← 你在这里\n按键 · 编码器 · 触摸 · 蜂鸣器"]
        DISPLAY["显示模块\ngfx · ili9341"]
        STORAGE["存储模块\nsdcard"]
        TOOLS["工具\nflash_all · flash_factory\ngenerate_font · snap2png"]
    end

    MAIN -->|调用| INPUT
    MAIN -->|调用| DISPLAY
    MAIN -->|调用| STORAGE

    subgraph Hardware
        BTN["按键\n（GPIO，低电平有效）"]
        ENC["编码器\n（PCNT 正交编码）"]
        TCH["触摸\n（FT6336U / I2C）"]
        BZR["蜂鸣器\n（GPIO 位模拟时序）"]
        LCD["ILI9341 液晶屏\n（SPI）"]
        SD["SD 卡\n（SPI）"]
    end

    INPUT -->|GPIO 轮询| BTN
    INPUT -->|PCNT 读取| ENC
    INPUT -->|I2C 读取| TCH
    INPUT -->|GPIO 翻转| BZR
    DISPLAY --> LCD
    STORAGE --> SD

    subgraph BOOTLOADER["自定义引导程序\n（pibot_pendant_v1_0_bootloader）"]
        BL_HOOKS["hooks.c\nbeep_short / beep_confirm\nbackup_and_erase_otadata"]
    end

    BL_HOOKS -.->|相同的位模拟时序技术| BZR
```

工厂应用本身位于 `boards/pibot_pendant_v1_0/Factory/`，是作为与主手持控制器固件完全独立的
ESP-IDF 项目构建的。它与 bootloader 钩子共享**硬件引脚定义**（`hw_config.h`），但对主固件源码树
没有编译期依赖。

---

## 3. 模块架构

### 3.1 静态结构

```mermaid
classDiagram
    class buttons {
        -gpio_num_t btn_pins[3]
        +buttons_init() void
        +button_is_pressed(button_id_t) bool
        +button_wait_press(timeout_ms) button_id_t
    }

    class encoder {
        -pcnt_unit_handle_t s_pcnt_unit
        -bool s_initialized
        +encoder_init() esp_err_t
        +encoder_read() int
    }

    class touch {
        -bool s_initialized
        -touch_write_byte(reg, data) esp_err_t
        -touch_read_registers(reg, data, len) esp_err_t
        +touch_init() void
        +touch_read() touch_point_t
    }

    class touch_point_t {
        +bool pressed
        +int16_t x
        +int16_t y
    }

    class buzzer {
        +buzzer_init() void
        +buzzer_beep_short() void
    }

    touch --> touch_point_t : 返回
    buttons --> button_id_t : 使用枚举
```

### 3.2 外设依赖关系图

```mermaid
graph LR
    subgraph "ESP-IDF 外设"
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["driver/i2c"]
        ROM["esp_rom_sys"]
    end

    subgraph "FreeRTOS"
        TASK["freertos/task\n(vTaskDelay)"]
    end

    subgraph "板级配置"
        HW["hw_config.h\n(引脚分配)"]
        LOG["factory_log.h\n(FACTORY_LOGD 宏)"]
    end

    buttons --> GPIO
    buttons --> TASK
    buttons --> HW

    encoder --> PCNT
    encoder --> GPIO
    encoder --> HW
    encoder --> LOG

    touch --> I2C
    touch --> TASK
    touch --> HW
    touch --> LOG

    buzzer --> GPIO
    buzzer --> ROM
    buzzer --> HW
```

---

## 4. 组件参考

### 4.1 按键

**文件：** `boards/pibot_pendant_v1_0/Factory/main/buttons.c`

#### 概述

管理三个轻触按键（BTN_1、BTN_2、BTN_3）。按键采用**低电平有效**接线：按下时 GPIO 读到 `0`，
松开时读到 `1`。已启用内部上拉电阻，无需外部电阻。

#### 初始化

```c
void buttons_init(void);
```

将 `BUTTON_1_PIN`、`BUTTON_2_PIN` 和 `BUTTON_3_PIN`（来自 `hw_config.h`）配置为输入，
启用上拉，不使用中断。

**已应用的 GPIO 配置：**

| 字段 | 值 |
|---|---|
| mode | `GPIO_MODE_INPUT` |
| pull_up_en | `GPIO_PULLUP_ENABLE` |
| pull_down_en | `GPIO_PULLDOWN_DISABLE` |
| intr_type | `GPIO_INTR_DISABLE` |

#### API

```c
bool button_is_pressed(button_id_t btn);
```

如果 `btn` 对应的 GPIO 读取值为 `0`（低电平有效），则返回 `true`。如果 `btn` 超出有效范围
（`BTN_1`–`BTN_3`），则立即返回 `false`。

---

```c
button_id_t button_wait_press(uint32_t timeout_ms);
```

阻塞式调用。以 20 ms 的间隔轮询全部三个按钮，检测到时应用 50 ms 消抖。等待按钮**释放**后才返回，
然后在释放之后再加入第二次 50 ms 消抖。

| `timeout_ms` | 行为 |
|---|---|
| `0` | 无限期等待 |
| `> 0` | 若未发生按下，则在经过该毫秒数后返回 `BTN_NONE` |

#### 按钮时序图

```mermaid
sequenceDiagram
    participant Caller
    participant Poller as 轮询任务
    participant GPIO as GPIO 引脚

    Caller->>Poller: button_wait_press(timeout_ms)
    loop 每 20 ms 轮询一次
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: HIGH（未按下）
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW（检测到按下）
    Poller->>Poller: vTaskDelay 50 ms 消抖
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: LOW（已确认）
    loop 等待释放，每 20 ms 轮询一次
        Poller->>GPIO: gpio_get_level()
        GPIO-->>Poller: LOW（仍按住）
    end
    Poller->>GPIO: gpio_get_level()
    GPIO-->>Poller: HIGH（已释放）
    Poller->>Poller: vTaskDelay 50 ms 释放后消抖
    Poller-->>Caller: button_id_t BTN_1 / BTN_2 / BTN_3
```

### 4.2 旋转编码器

**文件：** `boards/pibot_pendant_v1_0/Factory/main/encoder.c`

#### 概述

使用 ESP32 的 **PCNT**（脉冲计数器）外设实现手持控制器旋转编码器的正交解码。
该实现完全采用轮询方式：硬件自主累计计数，应用程序按需读取累计的点击数。

#### 配置常量

| 常量 | 值 | 说明 |
|---|---|---|
| `PULSES_PER_DETENT` | `4` | 如果旋转感觉过于灵敏或过于迟缓，可调整此值 |
| 上限 | `1000` | PCNT 饱和限值 |
| 下限 | `-1000` | PCNT 饱和限值 |
| 毛刺滤波器 | `1000 ns` | 与量产 BSP 中主固件的设置一致 |

#### 初始化

```c
esp_err_t encoder_init(void);
```

使用两个通道配置 PCNT 单元，实现完整的正交解码：

- **通道 A** —— 检测 `ENCODER_A_PIN` 上的边沿，使用 `ENCODER_B_PIN` 作为电平
- **通道 B** —— 检测 `ENCODER_B_PIN` 上的边沿，使用 `ENCODER_A_PIN` 作为电平

两个通道均配置为标准正交动作（在一个边沿方向上递增，在相反方向上递减，并由另一引脚的电平进行反转）。已启用 GPIO 内部上拉；开发板上没有外部上拉电阻。

成功时返回 `ESP_OK`；任何 PCNT API 调用失败时，内部会调用 `ESP_ERROR_CHECK`。

#### 读取点击数

```c
int encoder_read(void);
```

读取 PCNT 计数值，除以 `PULSES_PER_DETENT` 得到整数**档位点击数**，清除计数器并返回点击数。如果尚未初始化，或自上次调用以来没有发生移动，则返回 `0`。

> **注意：** 每次读取时，剩余的脉冲（不足一个完整档位）都会被丢弃。
> 这可以防止在典型的 100 ms 轮询速率下产生漂移累积。考虑到编码器本身的物理档位分辨率，这一取舍的影响可以忽略不计。

#### 正交解码示意图

```mermaid
stateDiagram-v2
    direction LR
    [*] --> Idle

    Idle --> CW_Step : A 上升沿，B 为高电平
    CW_Step --> Idle : PCNT 计数递增

    Idle --> CCW_Step : A 上升沿，B 为低电平
    CCW_Step --> Idle : PCNT 计数递减

    note right of CW_Step
        一个完整定位格 = 4 个 PCNT 边沿
        encoder_read() 返回
        累计计数除以 4
        然后清除计数器
    end note
```

---

### 4.3 触摸控制器

**文件：** `boards/pibot_pendant_v1_0/Factory/main/touch.c`、  
`boards/pibot_pendant_v1_0/Factory/main/touch.h`

#### 概述

通过 I2C 为 **FT6336U** 电容触摸控制器提供一个极简的轮询接口。中断模式被有意禁用，
以使工厂应用保持自包含且无中断。坐标以屏幕像素空间返回，此开发板无需进行交换或
反转变换。

#### 初始化

```c
void touch_init(void);
```

在 `TOUCH_I2C_PORT_IDX` 上配置 I2C 主机总线，使用 `TOUCH_SDA_PIN` 和
`TOUCH_SCL_PIN`，速率设为 `TOUCH_I2C_FREQ_HZ`（均来自 `hw_config.h`）。
SDA 与 SCL 线上都启用了内部上拉电阻。

总线安装完成后，会配置四个 FT6336U 寄存器：

| 寄存器 | 地址 | 写入值 | 作用 |
|---|---|---|---|
| `FT6336U_DEVICE_MODE` | `0x00` | `0x00` | 正常工作模式 |
| `FT6336U_THRESHHOLD` | `0x80` | `40` | 触摸检测阈值 |
| `FT6336U_TOUCHRATE_ACTIVE` | `0x88` | `0x0E` | 活动上报速率 |
| `FT6336U_INTERRUPT_MODE` | `0xA4` | `0` | **轮询模式**（禁用中断） |

#### 读取触摸状态

```c
touch_point_t touch_read(void);
```

从寄存器 `0x02` 开始读取 5 个字节（触摸点数量 + 第一个触摸点坐标）。
在以下情况下返回 `pressed = false` 且 `x = y = -1` 的 `touch_point_t`：

- 驱动未初始化
- I2C 事务失败（50 ms 超时）
- 未检测到触摸（`touch_points == 0`）
- 触摸点数量 ≥ 6（表示读取错误或数据为垃圾数据）

在触摸有效时，坐标按如下方式提取：

```
x = ((buf[1] & 0x0F) << 8) | buf[2]   // high nibble of byte 1 + full byte 2
y = ((buf[3] & 0x0F) << 8) | buf[4]   // high nibble of byte 3 + full byte 4
```

#### I2C 通信时序

```mermaid
sequenceDiagram
    participant APP as touch_read()
    participant I2C as I2C 主机
    participant FT as FT6336U

    APP->>I2C: 从寄存器 0x02 开始写入+读取
    I2C->>FT: START + 设备地址（W）+ 0x02
    FT-->>I2C: ACK
    I2C->>FT: REPEATED START + 设备地址（R）
    FT-->>I2C: buf[0] touch_count
    FT-->>I2C: buf[1] xH + event_flag
    FT-->>I2C: buf[2] xL
    FT-->>I2C: buf[3] yH + touch_id
    FT-->>I2C: buf[4] yL
    I2C-->>APP: 5 字节（50 毫秒超时）
    APP->>APP: 如果 touch_count 在 [1..5] 范围内，则 decode x、y
    APP-->>APP: 返回 touch_point_t
```

### 4.4 蜂鸣器

**文件：** `boards/pibot_pendant_v1_0/Factory/main/buzzer.c`

#### 概述

通过 **GPIO 位操作（bit-banging）** 驱动无源压电蜂鸣器。未使用 PWM（LEDC）外设，
使实现保持精简，并可兼容任意空闲 GPIO。自定义 bootloader 的钩子函数中
（[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md)：`beep_short`
/ `beep_confirm`）也使用了同样的技术。

#### 配置

| 常量 | 值 | 说明 |
|---|---|---|
| `BEEP_FREQ_HZ` | `2700 Hz` | 适用于小型压电片的可听中频频率 |
| `BEEP_DURATION_MS` | `40 ms` | 足够短，不会造成干扰 |
| 半周期 | `~185 µs` | `1 000 000 / (2 × 2700)` |
| 总周期数 | `108` | `2700 Hz × 0.040 s` |

#### 初始化

```c
void buzzer_init(void);
```

将 `BUZZER_PIN`（来自 `hw_config.h`）配置为推挽 GPIO 输出，并将其拉低（静音状态）。

#### 蜂鸣

```c
void buzzer_beep_short(void);
```

通过翻转 GPIO 引脚并在每次翻转之间调用 `esp_rom_delay_us()`，生成 40 ms、2700 Hz 的方波。
这是一个**阻塞式忙等待**调用。

在出厂应用中这是可以接受的，原因是：
1. 应用是单线程的——在反馈期间不会有并发的 LVGL 或关键 FreeRTOS 任务运行。
2. 按钮/编码器反馈的 40 ms 延迟对操作者来说察觉不到。

#### 蜂鸣器信号图

```mermaid
sequenceDiagram
    participant Caller
    participant GPIO as BUZZER_PIN

    Caller->>GPIO: buzzer_beep_short()
    loop 108 个周期（共 40ms）
        GPIO->>GPIO: gpio_set_level HIGH
        Note over GPIO: esp_rom_delay_us(185µs)
        GPIO->>GPIO: gpio_set_level LOW
        Note over GPIO: esp_rom_delay_us(185µs)
    end
    GPIO-->>Caller: 返回（引脚保持 LOW／静音）
```

---

## 5. 数据类型

### `touch_point_t`

定义在 `touch.h` 中：

```c
typedef struct {
    bool    pressed;   // true if a touch is currently detected
    int16_t x;         // x-coordinate in screen pixels (-1 if not pressed)
    int16_t y;         // y-coordinate in screen pixels (-1 if not pressed)
} touch_point_t;
```

### `button_id_t`（枚举，定义在 `buttons.h` 中）

| 值 | 含义 |
|---|---|
| `BTN_NONE` | 未按下按钮 / 超时已到期 |
| `BTN_1` | 第一个物理按钮 |
| `BTN_2` | 第二个物理按钮 |
| `BTN_3` | 第三个物理按钮 |

---

## 6. 输入事件流程

`main.c` 中的主循环（`app_main`）在每次迭代时轮询输入模块。
下图展示了这四个子系统如何为出厂应用的菜单与动作分发提供输入：

```mermaid
flowchart TD
    START([app_main 循环迭代])

    START --> RD_ENC[encoder_read\n返回点击计数]
    START --> RD_TCH[touch_read\n返回 touch_point_t]
    START --> BTN_CHK[button_is_pressed / button_wait_press]

    RD_ENC -->|clicks != 0| MENU_MOVE[menu_move\n上下滚动选择]
    RD_TCH -->|pressed = true| HIT_TEST[touch_hint_hit_test\n将屏幕坐标映射到按钮区域]
    BTN_CHK -->|BTN_1/2/3| DISPATCH[dispatch_button\n将按钮 ID 映射到动作]

    HIT_TEST -->|虚拟按钮 ID| DISPATCH
    MENU_MOVE --> DRAW[draw_menu\n刷新显示]
    DISPATCH --> EXECUTE[execute_selected_action\nSD 更新 / OTA 启动 / 等]

    EXECUTE --> BUZZ[buzzer_beep_short\n声音确认]
    EXECUTE --> DRAW

    DRAW --> START
```

---

## 7. 硬件映射

所有引脚分配都集中在 `hw_config.h` 中。下表列出了本模块引用的逻辑名称：

| 驱动 | `hw_config.h` 符号 | 外设 |
|---|---|---|
| `buttons.c` | `BUTTON_1_PIN` | GPIO 输入，内部上拉 |
| `buttons.c` | `BUTTON_2_PIN` | GPIO 输入，内部上拉 |
| `buttons.c` | `BUTTON_3_PIN` | GPIO 输入，内部上拉 |
| `encoder.c` | `ENCODER_A_PIN` | PCNT 边沿输入 + GPIO 上拉 |
| `encoder.c` | `ENCODER_B_PIN` | PCNT 电平输入 + GPIO 上拉 |
| `touch.c` | `TOUCH_SDA_PIN` | I2C SDA，内部上拉 |
| `touch.c` | `TOUCH_SCL_PIN` | I2C SCL，内部上拉 |
| `touch.c` | `TOUCH_I2C_PORT_IDX` | I2C 总线编号（0 或 1） |
| `touch.c` | `TOUCH_I2C_ADDR_HEX` | FT6336U 的 7 位 I2C 地址 |
| `touch.c` | `TOUCH_I2C_FREQ_HZ` | I2C 时钟速度 |
| `buzzer.c` | `BUZZER_PIN` | GPIO 推挽输出 |

> 关于权威的引脚数值和开发板原理图，请参见
> [`docs/hardware/pibot-cnc-pendant-hardware-documentation.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)。

---

## 8. 设计决策

### 轮询与中断

所有输入都是有意采用轮询方式的。出厂应用运行一个简单的协作式循环；
无需采用量产 BSP（[`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md)）所使用的中断驱动、
事件队列架构。轮询消除了 ISR 的复杂性，并降低了可能使恢复环境失稳的
栈或优先级问题的风险。

### 不使用 LVGL，不使用高层驱动

量产 BSP 通过 `button_read_cb`、`encoder_read_cb`、`potentiometer_read_cb`、
`switch_read_cb` 和 `touch_read_cb` 这些回调，把按键、编码器和触摸接入 LVGL 的
`indev` 系统。出厂应用绕过了所有这些内容，直接驱动原始外设，从而完全去除了
对 LVGL 的依赖。

### 编码器使用 PCNT —— 而非纯软件

尽管整体思路是轮询，但编码器仍然使用 **PCNT 外设**，因为在 20–100 ms 的轮询
间隔下，基于软件的正交计数会漏掉快速旋转。PCNT 在硬件中连续计数，应用需要时
只需读取计数值 —— 对于轮询架构来说这是两者兼备的最佳选择。毛刺滤波器
（1 µs）刻意保持与量产 BSP 的设置完全一致。

### 位操作蜂鸣器

使用 `esp_rom_delay_us` 忙等循环而非 LEDC/PWM，可以避免占用一个 PWM 定时器
通道，并使蜂鸣器在出厂阶段完全不依赖任何定时器资源是否可用。40 ms 的阻塞
时长是可以接受的，因为不存在并发的 UI 任务。  
另请参见
[`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) 中完全相同的做法
（`hooks.c` 中的 `beep_short` / `beep_confirm` / `buzzer_tone`）。

### 触摸坐标直通

本开发板上的 FT6336U 在物理安装方向上经过安排，使原始 I2C 坐标直接对应屏幕
像素坐标，无需交换或翻转。这一点在 `touch.c` 中有明确说明，以防未来的维护者
添加不必要的变换。本开发板量产用的 `touch_ft6336u_def.h` 出于同样的原因使用
相同的默认值。

### 最小消抖

`button_wait_press` 中 50 ms 的双采样消抖（按下确认 + 释放后稳定）已针对手持
控制器的机械按键做过验证。编码器不需要软件消抖，因为 PCNT 的 1 µs 毛刺滤波器
已在硬件层面处理了电气噪声。

---

## 9. 相关模块

| 模块 | 关系 |
|---|---|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | **使用者** —— 在 `app_main` 事件循环中调用全部四个驱动；通过 `dispatch_button`、`touch_hint_hit_test` 和 `encoder_read` 分发事件 |
| [`pibot_pendant_v1_0_factory_app_display`](pibot_pendant_v1_0_factory_app_display.md) | **同级模块** —— 输入事件处理完毕后更新显示（`draw_menu`、`show_status`） |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | **同级模块** —— SD 卡的挂载/卸载动作由按键和触摸事件触发 |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | **并行实现** —— bootloader 的 `hooks.c` 使用相同的位操作蜂鸣器技术，并读取相同的按键 GPIO，以决定是否在启动时擦除 OTA 数据 |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | **量产对应实现** —— 通过 `button_read_cb`、`encoder_read_cb`、`touch_read_cb`、`potentiometer_read_cb` 和 `switch_read_cb` 把相同的硬件外设接入 LVGL 的 `indev` |
| [`physical_inputs`](physical_inputs.md) | **底层硬件抽象** —— 量产 BSP 使用的 `phy_encoder`、`phy_buttons`、`phy_switch` 和 `phy_potentiometer` 配置（出厂应用不使用） |
| [`buzzer`](buzzer.md) | **量产蜂鸣器栈** —— 主固件使用的 `hardware/common/drivers/buzzer/` + `esp3d_sound.h`（声音模块）；出厂应用使用自己更简单、自包含的实现 |
