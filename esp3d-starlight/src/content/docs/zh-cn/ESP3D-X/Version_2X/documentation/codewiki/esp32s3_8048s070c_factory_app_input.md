---
title: "ESP32S3-8048S070C 工厂应用 — 输入模块"
---

# ESP32S3-8048S070C 工厂应用 — 输入模块

`esp32s3_8048s070c_factory_app_input` 模块为 ESP32-S3 8048S070C 开发板的工厂/恢复应用程序提供全部人机接口输入处理。它把四路彼此独立的输入通道——物理按键、旋转编码器、电容触摸和蜂鸣器反馈——整合为一个轮询式、非阻塞的接口，供主恢复循环调用。

> **开发板背景：** ESP32-S3 8048S070C 是一块 7 英寸 800×480 RGB 屏幕开发板，配备 GT911 电容触摸屏。在这一特定硬件变体上，`BUTTON_n_PIN`、`ENCODER_A/B_PIN` 和 `BUZZER_PIN` 全部被定义为 `GPIO_NUM_NC`——按键、编码器和蜂鸣器在**电气上并不存在**。触摸是唯一有效的输入。所有驱动都带有 `GPIO_NUM_NC` 保护，因此它们会优雅地降级为空操作而不会出错，代码在确实带有这些外设的开发板变体之间也保持可移植性。

---

## 目录

1. [模块结构](#1-模块结构)
2. [架构概述](#2-架构概述)
3. [组件参考](#3-组件参考)
   - 3.1 [按键（`buttons.c`）](#31-按键buttonsc)
   - 3.2 [旋转编码器（`encoder.c`）](#32-旋转编码器encoderc)
   - 3.3 [电容触摸（`touch.c` / `touch.h`）](#33-电容触摸touchc--touchh)
   - 3.4 [蜂鸣器（`buzzer.c`）](#34-蜂鸣器buzzerc)
4. [数据流](#4-数据流)
5. [流程](#5-处理流程)
   - 5.1 [按键消抖与释放流程](#51-按键消抖与释放流程)
   - 5.2 [触摸到虚拟按键的映射](#52-触摸到虚拟按键的映射)
   - 5.3 [编码器读取流程](#53-编码器读取流程)
6. [跨开发板兼容性（GPIO_NUM_NC 保护）](#6-跨开发板兼容性gpio_num_nc-保护)
7. [与工厂应用的集成](#7-与工厂应用的集成)
8. [硬件配置参考](#8-硬件配置参考)

---

## 1. 模块结构

```
boards/esp32s3_8048s070c/Factory/main/
├── buttons.c        # GPIO-based 3-button driver with debounce
├── encoder.c        # Hardware PCNT rotary encoder (quadrature)
├── touch.c          # GT911 I2C capacitive touch (polling, rescaled)
├── touch.h          # touch_point_t type + public API
└── buzzer.c         # Bit-bang square-wave buzzer feedback
```

本模块是 [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md) 的子模块。它的输出仅流向 [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md) 中所述的主恢复菜单循环。PiBot 手持控制器开发板上对应的模块是 [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)——驱动代码在架构上完全相同；只有 `hw_config.h` 中的引脚分配不同。

---

## 2. 架构概述

```mermaid
graph TD
    subgraph INPUT["esp32s3_8048s070c_factory_app_input"]
        BTN["buttons.c<br/>GPIO 轮询 + 消抖<br/>(BTN_1 / BTN_2 / BTN_3)"]
        ENC["encoder.c<br/>PCNT 正交解码器<br/>(顺时针 / 逆时针 点击)"]
        TCH["touch.c<br/>GT911 I2C 轮询<br/>+ 坐标缩放"]
        BUZ["buzzer.c<br/>位操作蜂鸣<br/>2700 Hz / 40 ms"]
    end

    subgraph HW_DRIVERS["硬件外设驱动"]
        GT911["touch_gt911 组件<br/>hardware/common/drivers/touch_gt911"]
        I2C["bus_i2c 组件<br/>hardware/common/drivers/bus_i2c"]
        PCNT["ESP-IDF PCNT 驱动<br/>driver/pulse_cnt.h"]
        GPIO["ESP-IDF GPIO 驱动<br/>driver/gpio.h"]
    end

    subgraph MAIN["esp32s3_8048s070c_factory_app_main"]
        LOOP["app_main() 循环<br/>100 ms 轮询周期"]
        DISPATCH["dispatch_button()<br/>menu_move() / execute()"]
        HITTEST["touch_hint_hit_test()<br/>区域到 button_id_t"]
    end

    subgraph DISPLAY["esp32s3_8048s070c_factory_app_display"]
        HINTS["draw_button_hints()<br/>draw_button_hint_pressed()"]
    end

    TCH --> GT911
    TCH --> I2C
    ENC --> PCNT
    BTN --> GPIO
    BUZ --> GPIO

    BTN -->|"button_id_t"| LOOP
    ENC -->|"int clicks"| LOOP
    TCH -->|"touch_point_t"| LOOP
    LOOP --> HITTEST
    HITTEST -->|"button_id_t"| DISPATCH
    DISPATCH -->|"视觉反馈"| HINTS
    DISPATCH -->|"听觉反馈"| BUZ
```

---

## 3. 组件参考

### 3.1 按键（`buttons.c`）

一个轻量级的 GPIO 输入驱动，最多支持三个物理按键。所有按键均为低电平有效，并启用内部上拉。

#### API

| 函数 | 签名 | 说明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 将 GPIO 引脚配置为启用上拉的输入。若所有引脚均为 `GPIO_NUM_NC`，则不执行任何操作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 瞬时的非阻塞电平检测。当 GPIO 读到低电平时返回 `true`。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 阻塞轮询：等待一次按下+释放周期，并进行去抖。超时时返回 `BTN_NONE`。传入 `0` 表示无限等待。 |
| `pin_bit` *(内部)* | `static uint64_t pin_bit(gpio_num_t pin)` | 安全的位掩码辅助函数——对 `GPIO_NUM_NC` 返回 `0`，避免在负数引脚编号上产生未定义的移位行为。 |

#### 按键 ID

```c
typedef enum { BTN_NONE = -1, BTN_1 = 0, BTN_2 = 1, BTN_3 = 2 } button_id_t;
```

| 按钮 | 恢复菜单操作 |
|---|---|
| `BTN_1` | 向**上**导航（`menu_move(-1)`） |
| `BTN_2` | 向**下**导航（`menu_move(+1)`） |
| `BTN_3` | **执行**所选项目 |

#### 时序常量

| 常量 | 值 | 用途 |
|---|---|---|
| `DEBOUNCE_MS` | 50 ms | 应用两次：按下检测时以及释放之后 |
| `poll_ms` | 20 ms | `button_wait_press` 内的扫描间隔 |

#### GPIO 配置

```c
gpio_config_t io_conf = {
    .pin_bit_mask = /* union of valid pin bits */,
    .mode         = GPIO_MODE_INPUT,
    .pull_up_en   = GPIO_PULLUP_ENABLE,
    .pull_down_en = GPIO_PULLDOWN_DISABLE,
    .intr_type    = GPIO_INTR_DISABLE,   // polling, no ISR
};
```

---

### 3.2 旋转编码器（`encoder.c`）

使用 ESP32-S3 硬件 **PCNT**（脉冲计数器）外设实现抗噪声的正交解码。不使用 FreeRTOS 队列或 ISR 回调——计数器由主循环轮询读取。

#### API

| 函数 | 签名 | 描述 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 配置 PCNT 单元、两个正交通道、毛刺滤波器和上拉电阻。若引脚为 `GPIO_NUM_NC` 则不执行任何操作。 |
| `encoder_read` | `int encoder_read(void)` | 返回自上次调用以来累积的点击数。正数 = 顺时针，负数 = 逆时针，0 = 无移动。读取后清除计数器。 |

#### PCNT 配置

| 参数 | 值 | 说明 |
|---|---|---|
| 上限 | +1000 | 防止在 100 ms 轮询间隔之间发生回绕 |
| 下限 | −1000 | 对称 |
| 毛刺滤波器 | 1000 ns | 与主固件的 `board_init.c` 设置一致 |
| 每档脉冲数 | 4 | 标准正交编码器（每个物理点击 4 个边沿） |

#### 正交通道接线

```
Channel A: edge_gpio = ENCODER_A_PIN,  level_gpio = ENCODER_B_PIN
Channel B: edge_gpio = ENCODER_B_PIN,  level_gpio = ENCODER_A_PIN

Edge actions   (Channel A): DECREASE on rising, INCREASE on falling
Level actions  (Channel A): KEEP on HIGH level, INVERSE on LOW level
Edge actions   (Channel B): INCREASE on rising, DECREASE on falling
Level actions  (Channel B): KEEP on HIGH level, INVERSE on LOW level
```

此配置每个物理档位产生 4 个 PCNT 脉冲，因此 `clicks = raw_count / 4`。

#### 主循环用法

```c
int enc = encoder_read();
if      (enc > 0) menu_move(-1);  // CW  → up
else if (enc < 0) menu_move(+1);  // CCW → down
```

---

### 3.3 电容触摸（`touch.c` / `touch.h`）

这是对共享 `touch_gt911` 硬件组件的一层轻量轮询封装——主固件通过 `board_init.c` 为该开发板使用的正是同一驱动。未实现任何自定义的 GT911 寄存器访问；该组件按原样复用。

#### 公共类型

```c
typedef struct {
    bool    pressed;  // true when screen is touched
    int16_t x;        // pixel X, scaled to [0, SCREEN_WIDTH)
    int16_t y;        // pixel Y, scaled to [0, SCREEN_HEIGHT)
} touch_point_t;
```

当 `pressed == false` 时，`x` 和 `y` 为 `-1`。

#### API

| 函数 | 签名 | 描述 |
|---|---|---|
| `touch_init` | `void touch_init(void)` | 初始化 I2C 总线并配置 GT911 控制器。 |
| `touch_read` | `touch_point_t touch_read(void)` | 非阻塞：读取 GT911 状态并返回重新缩放后的坐标。若未初始化则返回 `{false, -1, -1}`。 |

#### 坐标重新缩放

该屏幕上的 GT911 报告的内部原始坐标与物理 800×480 分辨率**不**匹配（在真实硬件上实测约为 468×253）。驱动会读回芯片的实际最大值并重新缩放：

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

这与主固件的 `board_init.c` 所做的完全相同。

#### GT911 初始化参数

```c
static const touch_gt911_config_t config = {
    .i2c_addr      = TOUCH_I2C_ADDR_LIST,
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .rst_pin       = TOUCH_RST_PIN,
    .int_pin       = TOUCH_IRQ_PIN,
    .swap_xy       = TOUCH_SWAP_XY_FLAG,
    .invert_x      = TOUCH_MIRROR_X_FLAG,
    .invert_y      = TOUCH_MIRROR_Y_FLAG,
    .x_max         = 0,   // auto-detected from GT911 config registers
    .y_max         = 0,   // auto-detected from GT911 config registers
};
```

所有 `TOUCH_*` 宏都在 `hw_config.h` 中定义。有关共享的 GT911 组件接口，请参阅 [`touch_drivers`](touch_drivers.md)。

---

### 3.4 蜂鸣器（`buzzer.c`）

一个极简的位操作（bit-bang）驱动，通过生成短促的方波蜂鸣声，为触摸按键按下提供可听见的确认反馈。它使用与自定义引导程序 `hooks.c` 相同的技术——无需 PWM/LEDC 外设。

#### API

| 函数 | 签名 | 描述 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 将 `BUZZER_PIN` 配置为 GPIO 输出并驱动为低电平。若引脚为 `GPIO_NUM_NC`，则不执行任何操作。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 通过翻转 GPIO 发出一次 40 ms、2700 Hz 的蜂鸣。会阻塞整个时长。 |
| `pin_bit` *(内部)* | `static uint64_t pin_bit(gpio_num_t pin)` | 与 `buttons.c` 中相同的安全位掩码辅助函数。 |

#### 时序

| 常量 | 值 | 公式 |
|---|---|---|
| `BEEP_FREQ_HZ` | 2700 Hz | 固定 |
| `BEEP_DURATION_MS` | 40 ms | 固定 |
| `half_period_us` | ~185 µs | `1 000 000 / (2 × 2700)` |
| `cycles` | 108 | `2700 × 40 / 1000` |

> **⚠ 阻塞调用：** `buzzer_beep_short()` 在紧密循环中调用 `esp_rom_delay_us()`，并阻塞约 40 ms。它只在主任务处理完触摸事件之后才被调用。工厂应用中 LVGL 并未处于活动状态，因此这不会带来任何界面响应性问题。

---

## 4. 数据流

```mermaid
flowchart LR
    subgraph HARDWARE["物理硬件"]
        PB["物理按键\n（此板上为 GPIO_NUM_NC）"]
        RE["旋转编码器\n（此板上为 GPIO_NUM_NC）"]
        TS["GT911 触摸屏\n（此板上已启用）"]
        BZ["蜂鸣器\n（此板上为 GPIO_NUM_NC）"]
    end

    subgraph DRIVERS["输入驱动 - 本模块"]
        BTN_DRV["button_wait_press(100)\n返回 button_id_t"]
        ENC_DRV["encoder_read()\n返回 int 点击数"]
        TCH_DRV["touch_read()\n返回 touch_point_t"]
        BUZ_DRV["buzzer_beep_short()"]
    end

    subgraph MAIN_LOOP["主恢复循环（app_main）"]
        ENC_CHECK{"enc 不为 0？"}
        BTN_CHECK{"btn 不是 BTN_NONE？"}
        TCH_CHECK{"touch.pressed\nand not was_pressed?"}
        HITTEST["touch_hint_hit_test(x, y)"]
        DISPATCH["dispatch_button(btn)"]
        MENU["menu_move() or\nexecute_selected_action()"]
        FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short()"]
    end

    PB --> BTN_DRV
    RE --> ENC_DRV
    TS --> TCH_DRV
    BUZ_DRV --> BZ

    BTN_DRV --> BTN_CHECK
    ENC_DRV --> ENC_CHECK
    TCH_DRV --> TCH_CHECK

    ENC_CHECK -->|"是"| MENU
    BTN_CHECK -->|"是"| DISPATCH
    TCH_CHECK -->|"是"| HITTEST
    HITTEST -->|"button_id_t"| FEEDBACK
    FEEDBACK --> BUZ_DRV
    FEEDBACK --> DISPATCH
    DISPATCH --> MENU
```

---

## 5. 处理流程

### 5.1 按键消抖与释放流程

```mermaid
flowchart TD
    A["调用 button_wait_press(timeout_ms)"] --> B["每 20 ms 轮询全部 3 个按键"]
    B --> C{"有按键为低电平吗？"}
    C -->|否| D{"超时了吗？"}
    D -->|否| B
    D -->|是| E["返回 BTN_NONE"]
    C -->|"是 - BTN_n"| F["vTaskDelay 50 ms 消抖"]
    F --> G{"BTN_n 仍为低电平？"}
    G -->|"否 - 毛刺"| B
    G -->|"是——已确认"| H["等待 BTN_n 变为高电平（释放）"]
    H --> I["vTaskDelay 50 毫秒，用于释放后消抖"]
    I --> J["返回 BTN_n"]
```

双重消抖（按下 + 释放）可确保：
- 按下行程期间的触点抖动尖峰被拒绝。
- 只有在用户完全释放按键后，返回的按键 ID 才可用，从而防止单次按下时重复触发。

---

### 5.2 触摸到虚拟按键的映射

显示模块在 800×480 屏幕底部渲染三个虚拟按键图标（`UP`、`DOWN`、`OK`），其水平中心固定为 `BTN_HINT_CX1`、`BTN_HINT_CX2`、`BTN_HINT_CX3`。命中测试函数使用中间点边界而非三等分，将原始点击坐标映射到最近的图标，因为这些图标聚集在屏幕中央附近，而不是均匀分布在整个宽度上。

```mermaid
flowchart TD
    A["touch_read() 返回 touch_point_t"] --> B{"touch.pressed\n且非 touch_was_pressed？"}
    B -->|否| C["更新 touch_was_pressed - 继续循环"]
    B -->|是| D["touch_hint_hit_test(touch.x, touch.y)"]
    D --> E{"y 小于 BTN_HINT_BASE_Y？"}
    E -->|"是 - 在页脚上方"| F["return BTN_NONE"]
    E -->|"否 - 在页脚区域内"| G{"x 小于 (CX1+CX2)/2？"}
    G -->|是| H["return BTN_1 (Up)"]
    G -->|否| I{"x 小于 (CX2+CX3)/2？"}
    I -->|是| J["返回 BTN_2（下）"]
    I -->|否| K["返回 BTN_3（确定 / 执行）"]
    H --> L["draw_button_hint_pressed(vbtn)"]
    J --> L
    K --> L
    L --> M["buzzer_beep_short()"]
    M --> N["vTaskDelay 80 毫秒 - 视觉保持"]
    N --> O["draw_button_hints() - 恢复正常状态"]
    O --> P["dispatch_button(vbtn)"]
```

前缘检测（`touch.pressed && !touch_was_pressed`）确保只有最初的触摸帧触发动作，从而避免手指停留在屏幕上时持续重复触发。

---

### 5.3 编码器读取流程

```mermaid
flowchart TD
    A["调用 encoder_read()"] --> B{"s_initialized?"}
    B -->|否| C["return 0"]
    B -->|是| D["pcnt_unit_get_count() 返回原始计数"]
    D --> E["clicks = raw_count / PULSES_PER_DETENT"]
    E --> F{"clicks 不为 0？"}
    F -->|否| G["return 0"]
    F -->|是| H["pcnt_unit_clear_count()"]
    H --> I["return clicks"]
    I --> J{"主循环：clicks > 0？"}
    J -->|是 - CW| K["menu_move(-1) - 向上"]
    J -->|否 - CCW（clicks < 0）| L["menu_move(+1) - 向下"]
```

> **剩余量丢失：** 清零计数器会丢弃尚未累积成一次完整档位咔嗒的脉冲。在 100 ms 的轮询间隔下，对于正常的用户交互速度而言，这种影响可以忽略不计。

---

## 6. 跨开发板兼容性（GPIO_NUM_NC 保护）

本模块中的每个驱动都包含针对 `GPIO_NUM_NC`（−1）的显式保护。这使得同一份源代码可以在 BSP 系列的所有开发板上使用，而无论实际安装了哪些外设。

```mermaid
flowchart LR
    subgraph BOARDS["使用相同驱动代码的板型变体"]
        B1["pibot_pendant_v1_0\n按键：有  编码器：有\n蜂鸣器：有  触摸：有"]
        B2["esp32s3_8048s070c\n按键：无  编码器：无\n蜂鸣器：无  触摸：有"]
        B3["未来变体\n（部分贴装）"]
    end

    subgraph GUARD["GPIO_NUM_NC 防护模式"]
        G1["pin_bit(pin)\n对无效引脚返回 0"]
        G2["buttons_init\npin_mask == 0 → 提前返回"]
        G3["encoder_init\nGPIO_IS_VALID 为 false → 提前返回"]
        G4["buzzer_init\nGPIO_IS_VALID 为 false → 提前返回"]
        G5["buzzer_beep_short\nGPIO_IS_VALID 为 false → 提前返回"]
    end

    B1 -->|"所有引脚均有效"| G1
    B2 -->|"NC 引脚返回 0 或 false"| G1
    B3 --> G1
    G1 --> G2
    G1 --> G3
    G1 --> G4
    G1 --> G5
```

**`pin_bit()` — 共享的安全位掩码辅助函数（在 `buttons.c` 和 `buzzer.c` 中重复实现）：**

```c
static uint64_t pin_bit(gpio_num_t pin) {
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

这避免了当 `pin` 为 `GPIO_NUM_NC`（−1）时因负数左移而产生的未定义行为。

---

## 7. 与工厂应用的集成

本模块位于原始硬件与恢复菜单逻辑之间。它本身并不感知菜单状态——只上报输入事件。

```mermaid
graph TB
    subgraph FACTORY_APP["esp32s3_8048s070c_factory_app"]
        subgraph INPUT_MOD["esp32s3_8048s070c_factory_app_input - 本模块"]
            BTN2["buttons.c"]
            ENC2["encoder.c"]
            TCH2["touch.c"]
            BUZ2["buzzer.c"]
        end

        subgraph MAIN_MOD["esp32s3_8048s070c_factory_app_main"]
            AM["app_main()"]
            DM["dispatch_button()"]
            MV["menu_move()"]
            EA["execute_selected_action()"]
        end

        subgraph DISP_MOD["esp32s3_8048s070c_factory_app_display"]
            DBH["draw_button_hints()"]
            DBHP["draw_button_hint_pressed()"]
        end

        subgraph STOR_MOD["esp32s3_8048s070c_factory_app_storage"]
            SD["sdcard_mount / sdcard_unmount"]
        end
    end

    AM -->|"初始化顺序"| INPUT_MOD
    BTN2 -->|"button_id_t"| AM
    ENC2 -->|"int clicks"| AM
    TCH2 -->|"touch_point_t"| AM
    AM --> DM
    DM --> MV
    DM --> EA
    EA --> SD
    AM -->|"恢复正常"| DBH
    AM -->|"按下反馈"| DBHP
    AM -->|声音反馈| BUZ2
```

**`app_main()` 中的初始化顺序：**

1. `restore_otadata_from_backup()` — 分区管理
2. 显示初始化（`ek9716_init`、`gfx_init`）
3. `buttons_init()`
4. `encoder_init()`
5. `touch_init()`
6. `buzzer_init()`
7. 菜单构建 + `draw_menu()`
8. 进入主轮询循环

**主循环轮询周期（约 100 ms）：**

| 步骤 | 调用 | 是否阻塞？ | 备注 |
|---|---|---|---|
| 1 | `encoder_read()` | 否 | 最先检查，以保持编码器响应 |
| 2 | `button_wait_press(100)` | 是，最多 100 ms | 全程通过 `vTaskDelay` 让出 CPU |
| 3 | `touch_read()` | 否 | 通过 `touch_was_pressed` 进行前沿检测 |

---

## 8. 硬件配置参考

所有引脚分配都在 `hw_config.h` 中定义（不属于本模块）。下表反映的是本开发板上生效的取值：

| 宏 | 本开发板上的取值 | 驱动 |
|---|---|---|
| `BUTTON_1_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_2_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `BUTTON_3_PIN` | `GPIO_NUM_NC` | `buttons.c` |
| `ENCODER_A_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `ENCODER_B_PIN` | `GPIO_NUM_NC` | `encoder.c` |
| `BUZZER_PIN` | `GPIO_NUM_NC` | `buzzer.c` |
| `TOUCH_I2C_PORT_IDX` | 由开发板定义 | `touch.c` |
| `TOUCH_I2C_SDA_PIN` | 由开发板定义 | `touch.c` |
| `TOUCH_I2C_SCL_PIN` | 由开发板定义 | `touch.c` |
| `TOUCH_I2C_FREQ_HZ` | 由开发板定义 | `touch.c` |
| `TOUCH_I2C_ADDR_LIST` | 由开发板定义 | `touch.c` |
| `TOUCH_RST_PIN` | 由开发板定义 | `touch.c` |
| `TOUCH_IRQ_PIN` | 由开发板定义 | `touch.c` |
| `SCREEN_WIDTH` | 800 | `touch.c` — 缩放目标 |
| `SCREEN_HEIGHT` | 480 | `touch.c` — 缩放目标 |

**相关文档：**

- 共享的 GT911 与 I2C 组件接口 → [`touch_drivers`](touch_drivers.md)、[`bus_drivers`](bus_drivers.md)
- 使用本模块输出的恢复菜单 → [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md)
- 用于渲染按钮提示覆盖层的显示图元 → [`esp32s3_8048s070c_factory_app_display`](esp32s3_8048s070c_factory_app_display.md)
- 上级工厂应用模块 → [`esp32s3_8048s070c_factory_app`](esp32s3_8048s070c_factory_app.md)
- PiBot 手持控制器开发板上的等效输入模块 → [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)
