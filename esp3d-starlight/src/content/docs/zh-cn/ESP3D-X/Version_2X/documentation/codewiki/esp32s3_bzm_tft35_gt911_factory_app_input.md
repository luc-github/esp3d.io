---
title: "esp32s3_bzm_tft35_gt911_factory_app_input"
---

# esp32s3_bzm_tft35_gt911_factory_app_input

## 简介

`esp32s3_bzm_tft35_gt911_factory_app_input` 模块是 ESP32-S3 BZM TFT3.5 GT911 出厂/恢复应用的**输入子系统**。它为出厂应用的恢复菜单提供全部用户交互机制，而该菜单在不使用 LVGL 或任何 GUI 框架的情况下运行。

该模块将四种不同的输入源——物理按键、旋转编码器、电容触摸屏（GT911，I2C）以及用于声音反馈的蜂鸣器——统一到 `button_id_t` 抽象之后。所有驱动都共用一种 **GPIO_NUM_NC 保护模式**：当某个开发板变体没有某个外设（引脚定义为 `GPIO_NUM_NC`）时，对应的驱动会静默地变为空操作，从而使同一份源码树既能面向带物理控制器的开发板，也能面向不带物理控制器的开发板。

在出厂应用中，该模块与显示子模块和存储子模块是同级模块。关于出厂应用整体及其 bootloader 上下文，请参阅 [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md)。关于主固件（非出厂应用）所使用的 BSP 与 LVGL 输入层，请参阅 [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md)。关于本模块所封装的共享硬件外设驱动，请参阅 [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md)。

---

## 模块架构

```mermaid
graph TD
    subgraph esp32s3_bzm_tft35_gt911_factory_app_input["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c\n物理按键驱动"]
        ENCODER["encoder.c\n旋转编码器驱动"]
        TOUCH["touch.c / touch.h\nGT911触摸驱动"]
        BUZZER["buzzer.c\n蜂鸣器反馈驱动"]
    end

    MAIN["main.c\n（工厂应用主循环）"]

    BUTTONS --> |"button_id_t"| MAIN
    ENCODER --> |"int (clicks)"| MAIN
    TOUCH   --> |"touch_point_t"| MAIN
    MAIN    --> |"buzzer_beep_short()"| BUZZER

    subgraph SharedHW["共享硬件驱动"]
        GT911["touch_gt911\n（hardware/common/drivers）"]
        I2C["bus_i2c\n(hardware/common/drivers)"]
        PCNT["ESP-IDF PCNT\n（pulse_cnt 驱动）"]
        GPIO["ESP-IDF GPIO\n（gpio 驱动）"]
    end

    TOUCH   --> I2C
    TOUCH   --> GT911
    ENCODER --> PCNT
    BUTTONS --> GPIO
    BUZZER  --> GPIO
```

---

## 组件分解

### 1. 按键驱动（`buttons.c`）

管理三个物理按键（BTN_1、BTN_2、BTN_3），它们被配置为低电平有效的 GPIO 输入，并启用内部上拉电阻。该模块同时提供非阻塞轮询和带可配置超时的阻塞式等待按下两种方式。

**关键设计选择：**
- 消抖时间为 50 ms，在初次检测到边沿后通过 `vTaskDelay` 实现。
- `button_wait_press()` 以 20 ms 为间隔轮询，并在返回前等待按键释放，从而避免产生虚假的重复事件。
- `pin_bit()` 是一个辅助函数，它在运行时调用 `GPIO_IS_VALID_GPIO()` 以安全地构造引脚位掩码——因为 `GPIO_NUM_NC` 是负值，若将其作为字面量使用会导致编译期移位错误。

| 符号 | 用途 |
|---|---|
| `buttons_init()` | 将 GPIO 引脚配置为带上拉的 INPUT；若所有引脚均为 `GPIO_NUM_NC` 则不执行任何操作 |
| `button_is_pressed(btn)` | 若指定按钮的 GPIO 读取为低电平（低电平有效）则返回 `true` |
| `button_wait_press(timeout_ms)` | 阻塞式轮询；返回 `button_id_t`，超时时返回 `BTN_NONE` |
| `pin_bit(pin)` | 内部辅助函数；返回 `1ULL << pin`，对无效引脚返回 `0` |

```c
// Active-LOW detection: pressed = level 0
return gpio_get_level(btn_pins[btn]) == 0;
```

---

### 2. 旋转编码器驱动（`encoder.c`）

使用 ESP32-S3 的硬件 **PCNT（脉冲计数器）** 外设实现正交解码。两个通道（A 和 B）被配置为在两个相位上统计上升沿和下降沿，从而无需软件中断即可准确判断方向。

**关键设计选择：**
- PCNT 计数器的限值设为 ±1000，以避免在单个轮询周期内发生回绕。
- 应用 1000 ns 毛刺滤波器（与主固件的 BSP 设置相同）。
- `encoder_read()` 使用 `PULSES_PER_DETENT = 4` 将原始 PCNT 计数转换为“定位咔哒数”（detent clicks），读取后清零计数器，并返回带符号整数（正数 = 顺时针 CW，负数 = 逆时针 CCW）。
- 该驱动完全采用轮询方式——不使用 FreeRTOS 队列或 ISR 回调。

| 符号 | 用途 |
|---|---|
| `encoder_init()` | 创建 PCNT 单元和两个通道；若编码器引脚为 `GPIO_NUM_NC` 则不执行任何操作 |
| `encoder_read()` | 返回自上次调用以来累计的带符号点击数；若未初始化则始终返回 `0` |

```c
// Quadrature: edge on A, level on B (and vice versa for channel B)
pcnt_channel_set_edge_action(chan_a,
    PCNT_CHANNEL_EDGE_ACTION_DECREASE, PCNT_CHANNEL_EDGE_ACTION_INCREASE);
pcnt_channel_set_level_action(chan_a,
    PCNT_CHANNEL_LEVEL_ACTION_KEEP, PCNT_CHANNEL_LEVEL_ACTION_INVERSE);
```

---

### 3. 触摸驱动（`touch.c` / `touch.h`）

对共享的 `touch_gt911` 硬件驱动（来自 `hardware/common/drivers/touch_gt911`）的一层轻量轮询封装。GT911 是通过 I2C 连接的电容式触摸控制器；它内部使用自身配置中保存的交换/反转标志，将坐标校准到屏幕的原生分辨率，因此在这个出厂应用封装中无需额外的缩放处理。

**关键设计选择：**
- 与主固件 BSP 完全复用同一个 `touch_gt911` 组件，降低维护负担。
- `bus_i2c` 共享驱动负责 I2C 总线初始化。
- 坐标变换标志（`swap_xy`、`invert_x`、`invert_y`）取自 `hw_config.h` 中的宏，使本文件与具体开发板无关。
- 未初始化或未触摸时返回 `pressed=false, x=-1, y=-1`。

| 符号 | 用途 |
|---|---|
| `touch_point_t` | 结构体：`bool pressed`、`int16_t x`、`int16_t y` |
| `touch_init()` | 初始化 I2C 总线和 GT911；失败时静默降级 |
| `touch_read()` | 轮询 GT911 并返回一个 `touch_point_t`；非阻塞 |

```c
typedef struct {
    bool    pressed;
    int16_t x;
    int16_t y;
} touch_point_t;
```

---

### 4. 蜂鸣器驱动（`buzzer.c`）

通过在蜂鸣器 GPIO 上以位操作方式（bit-banging）产生方波来提供短促的声音反馈。未使用 LEDC 或 PWM 外设——驱动仅在一个紧凑循环中使用 `esp_rom_delay_us()` 翻转 GPIO。

**关键设计选择：**
- 频率：2700 Hz，持续时间：40 ms（108 个周期）。
- 为保持一致性，自定义 bootloader 的 `hooks.c` 中也使用了相同的位操作技术。
- `buzzer_beep_short()` 在其约 40 ms 的持续时间内是阻塞调用；这在 factory app 的主循环中是可以接受的，因为它只在收到明确的用户输入时才触发。
- `pin_bit()` 在本地定义（与 `buttons.c` 相同的模式），用于引脚掩码校验保护。

| 符号 | 用途 |
|---|---|
| `buzzer_init()` | 将蜂鸣器 GPIO 配置为 OUTPUT 并驱动为 LOW；若 `BUZZER_PIN = GPIO_NUM_NC` 则为空操作 |
| `buzzer_beep_short()` | 发出 40 ms / 2700 Hz 的方波；若引脚无效则为空操作 |
| `pin_bit(pin)` | 用于安全构造 GPIO 掩码的内部辅助函数 |

---

## 数据流

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN["Physical Buttons\n(GPIO, Active-LOW)"]
        HW_ENC["Rotary Encoder\n(PCNT, Quadrature)"]
        HW_TCH["GT911 Touch IC\n(I2C)"]
        HW_BUZ["Buzzer\n(GPIO, Bit-bang)"]
    end

    subgraph Input_Module["工厂应用输入模块"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c"]
        BUZZER["buzzer.c"]
    end

    subgraph Main_Loop["main.c - 恢复菜单循环"]
        DISPATCH["dispatch_button()\nbtn_id → menu action"]
        HIT_TEST["touch_hint_hit_test()\n(x,y) → btn_id"]
        MENU_MOVE["menu_move()\nscroll menu"]
    end

    HW_BTN --> |"gpio_get_level()"| BUTTONS
    HW_ENC --> |"pcnt_unit_get_count()"| ENCODER
    HW_TCH --> |"touch_gt911_read()"| TOUCH
    BUTTONS --> |"button_id_t"| DISPATCH
    ENCODER --> |"±点击次数"| MENU_MOVE
    TOUCH   --> |"touch_point_t"| HIT_TEST
    HIT_TEST --> |"button_id_t"| DISPATCH
    DISPATCH --> |"菜单动作"| MENU_MOVE
    DISPATCH --> |"execute_selected_action()"| MENU_MOVE
    DISPATCH -.-> |"buzzer_beep_short()"| BUZZER
    BUZZER  --> |"GPIO 翻转"| HW_BUZ
```

---

## 统一的 `button_id_t` 抽象

所有三种物理输入机制（按键、编码器、触摸）在到达 `dispatch_button()` 之前都会被归一化为同一个 `button_id_t` 枚举：

```mermaid
graph LR
    subgraph Sources
        B1["BTN_1 引脚\n（物理）"]
        B2["BTN_2 引脚\n（物理）"]
        B3["BTN_3 引脚\n（物理）"]
        ENC_CW["编码器顺时针"]
        ENC_CCW["编码器逆时针"]
        TCH_LEFT["触摸：左侧区域"]
        TCH_MID["触摸：中间区域"]
        TCH_RIGHT["触摸：右侧区域"]
    end

    subgraph Abstraction["button_id_t"]
        ID1["BTN_1 → 菜单向上"]
        ID2["BTN_2 → 菜单向下"]
        ID3["BTN_3 → 确认/选择"]
        NONE["BTN_NONE → 空操作"]
    end

    B1        --> ID1
    ENC_CW    --> ID1
    TCH_LEFT  --> ID1
    B2        --> ID2
    ENC_CCW   --> ID2
    TCH_MID   --> ID2
    B3        --> ID3
    TCH_RIGHT --> ID3
```

`touch_hint_hit_test()` 函数将屏幕底部区域划分为三个等宽的列，每列映射到一个虚拟按键：

```c
// Columns: screen width / 3 each
if      (x < col_w)     // → BTN_1 (Up)
else if (x < 2 * col_w) // → BTN_2 (Down)
else                    // → BTN_3 (Select/OK)
```

---

## 初始化顺序

```mermaid
sequenceDiagram
    participant AppMain as app_main()
    participant BTN as buttons.c
    participant ENC as encoder.c
    participant TCH as touch.c
    participant BUZ as buzzer.c
    participant I2C as bus_i2c
    participant GT911 as touch_gt911 驱动
    participant PCNT as ESP-IDF PCNT
    participant GPIO as ESP-IDF GPIO

    AppMain->>BTN: buttons_init()
    BTN->>GPIO: gpio_config(btn_mask, INPUT, PULLUP)
    Note over BTN: 如果所有引脚均为 GPIO_NUM_NC，则完全跳过

    AppMain->>ENC: encoder_init()
    ENC->>PCNT: pcnt_new_unit(±1000 limits)
    ENC->>PCNT: pcnt_unit_set_glitch_filter(1000 ns)
    ENC->>PCNT: pcnt_new_channel(chan_a: edge=A, level=B)
    ENC->>PCNT: pcnt_new_channel(chan_b: edge=B, level=A)
    ENC->>PCNT: set_edge_action / set_level_action（正交解码）
    ENC->>GPIO: gpio_set_pull_mode(A, B → PULLUP_ONLY)
    ENC->>PCNT: pcnt_unit_enable / clear / start
    Note over ENC: 如果引脚为 GPIO_NUM_NC，则完全跳过

    AppMain->>TCH: touch_init()
    TCH->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    TCH->>GT911: touch_gt911_configure(config)
    Note over TCH: I2C 或 GT911 失败时静默返回

    AppMain->>BUZ: buzzer_init()
    BUZ->>GPIO: gpio_config(BUZZER_PIN, OUTPUT)
    BUZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
    Note over BUZ: 如果 BUZZER_PIN 为 GPIO_NUM_NC，则完全跳过
```

---

## 主循环轮询流程

```mermaid
flowchart TD
    START([主循环迭代])
    SNAP{Snapshot\n已启用？}
    SNAP_CHK["snapshot_check()"]
    ENC_READ["encoder_read()"]
    ENC_ACT{clicks != 0？}
    MENU_UP["menu_move(-1) - 上"]
    MENU_DOWN["menu_move(+1) - 下"]
    BTN_WAIT["button_wait_press(100 ms)"]
    DISPATCH["dispatch_button(btn_id)"]
    TCH_READ["touch_read()"]
    TCH_NEW{已按下 AND\n非 prev？}
    HIT_TEST["touch_hint_hit_test(x, y)"]
    VBTN{vbtn !=\nBTN_NONE？}
    FEEDBACK["draw_button_hint_pressed(vbtn)\nbuzzer_beep_short()\nvTaskDelay(80 ms)\ndraw_button_hints()"]
    DISPATCH2["dispatch_button(vbtn)"]
    UPDATE_PREV["touch_was_pressed = touch.pressed"]

    START --> SNAP
    SNAP -- 是 --> SNAP_CHK --> ENC_READ
    SNAP -- 否  --> ENC_READ
    ENC_READ --> ENC_ACT
    ENC_ACT -- CW / 正向 --> MENU_UP --> BTN_WAIT
    ENC_ACT -- 逆时针 / 负 --> MENU_DOWN --> BTN_WAIT
    ENC_ACT -- 零 --> BTN_WAIT
    BTN_WAIT --> DISPATCH --> TCH_READ
    TCH_READ --> TCH_NEW
    TCH_NEW -- 是 --> HIT_TEST --> VBTN
    VBTN -- 是 --> FEEDBACK --> DISPATCH2 --> UPDATE_PREV
    VBTN -- 否  --> UPDATE_PREV
    TCH_NEW -- 否 --> UPDATE_PREV
    UPDATE_PREV --> START
```

---

## GPIO 防护模式

这四个驱动共用一套完全相同的安全惯例，用于处理某些外设未贴装的开发板。当某个引脚在 `hw_config.h` 中被定义为 `GPIO_NUM_NC`（−1）时，该防护机制可防止无效的 GPIO 掩码被传递给 ESP-IDF 驱动。

```c
// Safe pin-to-bitmask conversion (avoids negative shift count at compile time)
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}

// Usage in buttons_init():
uint64_t pin_mask = pin_bit(BUTTON_1_PIN) | pin_bit(BUTTON_2_PIN) | pin_bit(BUTTON_3_PIN);
if (pin_mask == 0) { return; }  // no buttons on this board — skip entirely
```

这种模式确保工厂应用的 `app_main()` 可以无条件地调用全部四个 `*_init()` 函数，同时每个驱动在对应硬件缺失时会自动进入静默状态。

---

## 依赖

```mermaid
graph TD
    subgraph ThisModule["esp32s3_bzm_tft35_gt911_factory_app_input"]
        BUTTONS["buttons.c"]
        ENCODER["encoder.c"]
        TOUCH["touch.c / touch.h"]
        BUZZER["buzzer.c"]
    end

    subgraph BoardConfig["板级配置"]
        HWCFG["hw_config.h\n引脚分配、I2C 参数、\n触摸方向标志"]
    end

    subgraph SharedDrivers["hardware/common/drivers"]
        GT911_DRV["touch_gt911\nGT911 I2C 驱动"]
        I2C_DRV["bus_i2c\nI2C 总线抽象"]
    end

    subgraph ESPIDF["ESP-IDF"]
        PCNT_DRV["pulse_cnt\nPCNT 硬件计数器"]
        GPIO_DRV["driver/gpio\nGPIO 驱动"]
        ROM["esp_rom_sys\nesp_rom_delay_us"]
        RTOS["FreeRTOS\nvTaskDelay"]
    end

    subgraph SiblingModules["同级工厂应用模块"]
        MAIN_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_main"]
        DISP_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_display"]
        STOR_MOD["esp32s3_bzm_tft35_gt911\n_factory_app_storage"]
    end

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER

    BUTTONS --> GPIO_DRV
    BUTTONS --> RTOS
    ENCODER --> PCNT_DRV
    ENCODER --> GPIO_DRV
    TOUCH   --> GT911_DRV
    TOUCH   --> I2C_DRV
    BUZZER  --> GPIO_DRV
    BUZZER  --> ROM

    MAIN_MOD --> BUTTONS
    MAIN_MOD --> ENCODER
    MAIN_MOD --> TOUCH
    MAIN_MOD --> BUZZER
    MAIN_MOD --> DISP_MOD
    MAIN_MOD --> STOR_MOD
```

---

## 组件 API 参考

### buttons.c

| 函数 | 签名 | 说明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 将按键 GPIO 配置为带上拉的 INPUT。若所有引脚均为 `GPIO_NUM_NC`，则不执行任何操作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 若按键 GPIO 读数为 LOW（低电平有效逻辑），返回 `true`。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 带消抖地轮询按键。返回被按下按键的 `button_id_t`，超时时返回 `BTN_NONE`。传入 `0` 表示无限等待。 |

**常量：**
- `DEBOUNCE_MS = 50` — 按下后的消抖窗口，单位为毫秒
- `BTN_1`、`BTN_2`、`BTN_3` — 有效的按键 ID（映射到 `hw_config.h` 中的 `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN`）
- `BTN_NONE` — 超时或无按键按下时返回的哨兵值

---

### encoder.c

| 函数 | 签名 | 说明 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 创建用于正交解码的 PCNT 单元和通道。若引脚为 `GPIO_NUM_NC`，则不执行任何操作（返回 `ESP_OK`）。 |
| `encoder_read` | `int encoder_read(void)` | 返回自上次调用以来的有符号点击计数（正值 = 顺时针 CW，负值 = 逆时针 CCW）。读取后清零 PCNT 计数器。未初始化时返回 `0`。 |

**常量：**
- `PULSES_PER_DETENT = 4` — 每个机械定位点击对应的正交脉冲数

---

### touch.c / touch.h

| 符号 | 类型 | 说明 |
|---|---|---|
| `touch_point_t` | `struct` | `bool pressed`、`int16_t x`、`int16_t y` — 当前触摸状态 |
| `touch_init` | `void touch_init(void)` | 初始化 I2C 总线和 GT911 控制器。任何失败都会静默返回（优雅降级）。 |
| `touch_read` | `touch_point_t touch_read(void)` | 返回当前触摸状态。非阻塞。未初始化或未触摸时返回 `{false, -1, -1}`。 |

---

### buzzer.c

| 函数 | 签名 | 说明 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 将蜂鸣器 GPIO 配置为 OUTPUT，并驱动为 LOW。若 `BUZZER_PIN = GPIO_NUM_NC`，则不执行任何操作。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 阻塞式：通过位操作（bit-bang）发出 40 ms、2700 Hz 的方波。若引脚无效，则不执行任何操作。 |

**常量：**
- `BEEP_FREQ_HZ = 2700` — 蜂鸣器方波频率
- `BEEP_DURATION_MS = 40` — 蜂鸣时长，单位为毫秒

---

## 与其他开发板变体的关系

该模块的结构在 BSP 仓库中所有工厂应用开发板之间保持一致（仅外设存在细微差异）：

| 开发板 | 触摸控制器 | 编码器 | 按键 | 蜂鸣器 |
|---|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** | GT911（I2C，电容式） | PCNT 正交解码 | 3× GPIO + `pin_bit` 防护 | 位操作 GPIO |
| pibot_pendant_v1_0 | 电阻式（定制） | PCNT 正交解码 | 3× GPIO（无 `pin_bit` 防护） | 位操作 GPIO |
| esp32s3_8048s070c | GT911（I2C，电容式） | PCNT 正交解码 | 3× GPIO + `pin_bit` 防护 | 位操作 GPIO |
| esp32_3248s035r | XPT2046（SPI，电阻式） | PCNT 正交解码 | 3× GPIO + `pin_bit` 防护 | 位操作 GPIO |
| esp32_3248s035c | FT5x06（I2C，电容式） | PCNT 正交解码 | 3× GPIO + `pin_bit` 防护 | 位操作 GPIO |

`bzm_tft35_gt911` 开发板的关键差异点在于由 `touch.c` 封装的 **GT911 电容触摸控制器**，它委托给主固件 BSP 所使用的同一个 `hardware/common/drivers/touch_gt911` 组件。这使得 `touch.c` 成为一个零开销的垫片——无需重新映射坐标，因为 GT911 驱动在内部处理了所有方向变换。

关于参考 pibot 手持控制器开发板上对应的输入模块，请参见 [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md)。

---

## 相关文档

- [esp32s3_bzm_tft35_gt911_factory_app.md](esp32s3_bzm_tft35_gt911_factory_app.md) — 上级工厂应用（bootloader、main 及所有子模块）
- [esp32s3_bzm_tft35_gt911_factory_app_main.md](esp32s3_bzm_tft35_gt911_factory_app_main.md) — 主恢复菜单逻辑与操作处理器
- [esp32s3_bzm_tft35_gt911_factory_app_display.md](esp32s3_bzm_tft35_gt911_factory_app_display.md) — 显示子系统（ST7796 SPI、gfx 层）
- [esp32s3_bzm_tft35_gt911_factory_app_storage.md](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — SD 卡挂载/卸载子系统
- [esp32s3_bzm_tft35_gt911_bsp.md](esp32s3_bzm_tft35_gt911_bsp.md) — 主固件的 BSP（LVGL、通过 `touch_read_cb` 的量产触摸路径）
- [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) — 共享硬件驱动：`touch_gt911`、`bus_i2c`、`phy_encoder`、`phy_buttons`、`buzzer`
- [pibot_pendant_v1_0_factory_app_input.md](pibot_pendant_v1_0_factory_app_input.md) — pibot 手持控制器参考开发板的对应输入模块
