---
title: "factory_encoder"
---

# factory_encoder

## 概述

`factory_encoder` 是仅在 factory 应用中使用的旋转编码器驱动。它通过 ESP-IDF 的 **PCNT**（脉冲计数器）外设，提供了一个极简的、无中断的正交解码实现。

该驱动只暴露两个函数 —— `encoder_init()` 和 `encoder_read()` —— 并由 factory 应用的主循环直接轮询。没有 ISR、没有 FreeRTOS 队列、也没有回调；针对 factory 场景，约 100 ms 的轮询间隔已经完全够用，因此设计上刻意保持尽可能简单。

同一份实现在所有受支持的开发板上原样共用。编译期保护（`GPIO_IS_VALID_GPIO`）使得同一个二进制文件也能运行在没有物理编码器的开发板上：`encoder_init()` 会立即返回 `ESP_OK`，而 `encoder_read()` 始终返回 0。

---

## 在系统中的位置

`factory_encoder` 位于 [Factory 应用与 Bootloader](factory_app.md) 层内。它是一个硬件输入驱动，与 [factory_buttons](factory_buttons.md) 和 [factory_touch](factory_touch.md) 处于同一层级。这三者都由 `main.c` 中的 `factory_input_dispatch` 调用，为菜单系统生成统一的导航事件。

```mermaid
graph TD
    FA["factory_app<br/>(main.c)"]
    FID["factory_input_dispatch<br/>(dispatch_button / touch_hint_hit_test)"]
    FMS["factory_menu_system<br/>(menu_move / menu_select)"]
    FE["factory_encoder<br/>encoder_init / encoder_read"]
    FB["factory_buttons<br/>button_is_pressed / button_wait_press"]
    FT["factory_touch<br/>touch_init / touch_read"]

    FA --> FID
    FID --> FMS
    FE -->|点击次数| FID
    FB -->|已按下| FID
    FT -->|x,y| FID
```

在硬件层面，出厂编码器驱动是量产版 [bsp_physical_inputs](bsp_physical_inputs.md) `phy_encoder` 驱动的精简版本。量产驱动增加了回调支持（`encoder_pcnt_on_reach`）和累计步数跟踪（`phy_encoder_get_total_steps`）；而出厂驱动省略了这些特性，以使出厂固件保持小巧和简洁。

---

## 支持的开发板

`factory_encoder` 模块为以下开发板实例化（每个开发板目录中各有一个 `encoder.c`）。所有文件的实现完全相同；只有 `hw_config.h` 中的引脚常量不同。

| 开发板 | 源文件 |
|---|---|
| esp32_3248s035c | `boards/esp32_3248s035c/Factory/main/encoder.c` |
| esp32_3248s035r | `boards/esp32_3248s035r/Factory/main/encoder.c` |
| esp32s3_4827s043c | `boards/esp32s3_4827s043c/Factory/main/encoder.c` |
| esp32s3_8048_touch_lcd_7 | `boards/esp32s3_8048_touch_lcd_7/Factory/main/encoder.c` |
| esp32s3_8048s043c | `boards/esp32s3_8048s043c/Factory/main/encoder.c` |
| esp32s3_8048s050c | `boards/esp32s3_8048s050c/Factory/main/encoder.c` |

各开发板特有的引脚分配通过 `hw_config.h`（`ENCODER_A_PIN`、`ENCODER_B_PIN`）注入。没有物理编码器的开发板将这些常量定义为 `GPIO_NUM_NC`。

---

## 架构

### 静态状态

```c
static pcnt_unit_handle_t s_pcnt_unit = NULL;  // PCNT unit handle
static bool s_initialized = false;              // guard for encoder_read()
```

所有状态均为文件静态且模块局部。不存在共享数据结构，也没有同步开销——这非常适合单线程的工厂应用。

### PCNT 配置

该驱动配置一个 PCNT 单元，使用两个通道来执行标准的正交解码：

```mermaid
flowchart LR
    subgraph Encoder_Hardware["编码器硬件"]
        A["信号 A<br/>（ENCODER_A_PIN）"]
        B["信号 B<br/>（ENCODER_B_PIN）"]
    end

    subgraph PCNT_Unit["PCNT 单元（限制 ±1000）"]
        CHA["通道 A<br/>边沿=A_PIN，电平=B_PIN"]
        CHB["通道 B<br/>边沿=B_PIN，电平=A_PIN"]
        CTR["计数器寄存器"]
    end

    A -->|边沿信号| CHA
    B -->|电平信号| CHA
    B -->|边沿信号| CHB
    A -->|电平信号| CHB
    CHA -->|±1| CTR
    CHB -->|±1| CTR
```

**通道 A 边沿动作：**
- A 上升沿 → DECREASE（顺时针（CW）运动）
- A 下降沿 → INCREASE

**通道 A 电平动作：**
- B 为高 → KEEP 当前动作
- B 为低 → INVERSE 当前动作

**通道 B 边沿动作：**
- B 上升沿 → INCREASE
- B 下降沿 → DECREASE

**通道 B 电平动作：**
- A 为高 → KEEP 当前动作
- A 为低 → INVERSE 当前动作

由此得到标准的正交解码表：每个完整机械周期产生四次计数转换，两个信号中的每个边沿各一次。结合 `PULSES_PER_DETENT = 4`，所得的整数除法对于标准的每周期 4 脉冲编码器，恰好能在每个机械定位点产生一次点击。

### 毛刺滤波器

在 PCNT 单元上应用了 1000 ns 的硬件毛刺滤波器：

```c
pcnt_glitch_filter_config_t filt = { .max_glitch_ns = 1000 };
pcnt_unit_set_glitch_filter(s_pcnt_unit, &filt);
```

此值有意与生产环境 `phy_encoder` 驱动所使用的设置保持一致，以确保在整个固件生命周期中都具有相同的消抖行为。

---

## API

### `encoder_init()`

```c
esp_err_t encoder_init(void);
```

**职责**：配置 PCNT 单元、应用毛刺滤波器、配置两个通道上的正交解码动作、启用内部上拉电阻，并启动计数器。

**流程**：

```mermaid
flowchart TD
    START([已调用 encoder_init]) --> CHK{"GPIO_IS_VALID_GPIO\nA_PIN 和 B_PIN？"}
    CHK -- 否 --> SKIP["日志：此板没有编码器\n返回 ESP_OK\ns_initialized 保持为 false"]
    CHK -- 是 --> UNIT["pcnt_new_unit\n（限值 ±1000）"]
    UNIT --> FILT["pcnt_unit_set_glitch_filter\n（1000 ns）"]
    FILT --> CHA["pcnt_new_channel A\nedge=A_PIN，level=B_PIN"]
    CHA --> CHB["pcnt_new_channel B\nedge=B_PIN，level=A_PIN"]
    CHB --> EDGE["设置边沿和电平动作\n（正交解码表）"]
    EDGE --> PULL["gpio_set_pull_mode\n对 A 和 B 使用 PULLUP_ONLY"]
    PULL --> EN["pcnt_unit_enable\npcnt_unit_clear_count\npcnt_unit_start"]
    EN --> DONE["s_initialized = true\nreturn ESP_OK"]
```

**说明**：
- 所有 ESP-IDF 调用都使用 `ESP_ERROR_CHECK` —— 任何硬件故障都会以 panic 中止。这适用于工厂测试环境，在该环境中配置错误的开发板必须立即暴露出来。
- 启用内部上拉电阻，因为所有受支持的开发板都没有在编码器信号线上提供外部上拉电阻。
- `s_initialized` 标志可防止 `encoder_read()` 在没有编码器的开发板上对 NULL 句柄调用 `pcnt_unit_get_count()`。

**返回值**：`esp_err_t` —— 正常运行时始终为 `ESP_OK`（硬件错误会通过 `ESP_ERROR_CHECK` 触发 panic）。

---

### `encoder_read()`

```c
int encoder_read(void);
```

**职责**：返回自上次调用以来累计的档位咔嗒数，然后重置计数器。

**流程**：

```mermaid
flowchart TD
    START([调用了 encoder_read]) --> CHK{s_initialized？}
    CHK -- 否 --> RET0[返回 0]
    CHK -- 是 --> GET["pcnt_unit_get_count → count"]
    GET --> DIV["clicks = count / PULSES_PER_DETENT"]
    DIV --> NZ{clicks != 0？}
    NZ -- 否 --> RETC[返回 0]
    NZ -- 是 --> CLR["pcnt_unit_clear_count\n（丢弃剩余脉冲）"]
    CLR --> LOG["ESP_LOGV: pulses=X clicks=Y"]
    LOG --> RETV[return clicks]
```

**返回值**：自上次非零读取以来的档位咔嗒数（整数）。
- 正值 → 顺时针旋转
- 负值 → 逆时针旋转
- 0 → 未检测到移动，或该开发板上没有编码器

**余数处理**：将原始脉冲数除以 `PULSES_PER_DETENT` 后，计数器清零时任何余下的脉冲都会被丢弃。这样可以防止随时间产生的累积漂移。在 100 ms 轮询下，漏掉一个余数脉冲导致可见导航错误的概率可以忽略不计——在正常的手动旋转速度下，两次轮询之间机械档位永远不会走完半个行程。

---

## 数据流

```mermaid
sequenceDiagram
    participant HW as 编码器硬件
    participant PCNT as ESP-IDF PCNT 驱动
    participant ENC as factory_encoder
    participant ML as 工厂主循环

    HW->>PCNT: A/B 信号边沿（硬件，连续）
    PCNT->>PCNT: 递增/递减计数器寄存器

    ML->>ENC: encoder_read()
    ENC->>PCNT: pcnt_unit_get_count()
    PCNT-->>ENC: 原始计数（例如 8）
    ENC->>ENC: 点击数 = 8 / 4 = 2
    ENC->>PCNT: pcnt_unit_clear_count()
    ENC-->>ML: 2（两个顺时针定位卡点）

    ML->>ML: dispatch_button / menu_move(+2)
```

---

## 与出厂应用的集成

`encoder_init()` 在 `app_main()` 启动期间被调用一次，与 `buttons_init()`、`buzzer_init()` 和 `touch_init()` 一同调用。从那时起，出厂应用的主循环在每次迭代（约 100 ms）中轮询 `encoder_read()`，并将结果传递给 `factory_input_dispatch` 中的 `dispatch_button()`。

```mermaid
sequenceDiagram
    participant AM as app_main
    participant ENC as encoder_init
    participant BT as buttons_init
    participant ML as 主循环
    participant ER as encoder_read
    participant DB as dispatch_button
    participant MM as menu_move

    AM->>ENC: encoder_init()
    AM->>BT: buttons_init()
    AM->>ML: 进入轮询循环

    loop 每 100 毫秒
        ML->>ER: encoder_read()
        ER-->>ML: 点击次数
        ML->>DB: dispatch_button(clicks, ...)
        DB->>MM: menu_move(clicks)
    end
```

在带有物理旋钮的控制器的开发板上，编码器提供主要的导航输入。在没有旋钮的开发板上（例如仅支持触摸的面板），`encoder_read()` 会静默返回 0，所有导航都仅通过触摸和按键来处理。

---

## 关键常量与可调参数

| 常量 | 值 | 定义于 | 用途 |
|---|---|---|---|
| `PULSES_PER_DETENT` | `4` | `encoder.c` | 每个机械定位档位的原始 PCNT 脉冲数。如果旋转感觉过于灵敏则增大；如果过于迟钝则减小。 |
| `high_limit` | `1000` | `encoder_init()` | PCNT 计数器上限——防止轮询之间的硬件回绕。 |
| `low_limit` | `-1000` | `encoder_init()` | PCNT 计数器下限。 |
| `max_glitch_ns` | `1000` | `encoder_init()` | 以纳秒为单位的硬件去抖窗口。与量产固件的设置一致。 |
| `ENCODER_A_PIN` | 依开发板而定 | `hw_config.h` | 编码器信号 A 的 GPIO 编号。如果开发板上没有编码器，则设为 `GPIO_NUM_NC`。 |
| `ENCODER_B_PIN` | 依开发板而定 | `hw_config.h` | 编码器信号 B 的 GPIO 编号。如果开发板上没有编码器，则设为 `GPIO_NUM_NC`。 |

---

## 与量产编码器驱动的关系

出厂编码器驱动与量产 BSP 编码器驱动（`phy_encoder`）是并行但相互独立的实现，二者都由同一个 ESP-IDF PCNT 外设支撑：

| 特性 | `factory_encoder` | `bsp_physical_inputs` / `phy_encoder` |
|---|---|---|
| 外设 | PCNT | PCNT |
| 正交解码（双通道） | ✅ | ✅ |
| 毛刺滤波器（1000 ns） | ✅ | ✅ |
| 开发板缺失保护（`GPIO_NUM_NC`） | ✅ | ✅ |
| ISR / 到达回调 | ❌ | ✅ `encoder_pcnt_on_reach` |
| 累计步数跟踪 | ❌ | ✅ `phy_encoder_get_total_steps` |
| 配置结构体（`phy_encoder_config_t`） | ❌（仅引脚常量） | ✅ |
| 反初始化 | ❌ | ✅ `phy_encoder_deinit` |

出厂驱动有意省略了它并不需要的特性。出厂应用是短生命周期的（仅为硬件验证和刷写运行一次），因此反初始化和中断驱动的累加只会增加复杂度而没有任何好处。

---

## 日志

本模块遵循 [factory_logging](factory_logging.md)（`factory_log.h`）提供的出厂日志约定：

| 宏 | 级别 | 触发条件 |
|---|---|---|
| `FACTORY_LOGD` | 调试 | `encoder_init()`：开发板缺失时的跳过消息，以及包含引脚编号和脉冲速率的成功初始化摘要。 |
| `ESP_LOGV` | 详细 | `encoder_read()`：每次读取的跟踪信息，显示原始脉冲计数和计算出的点击值。 |

详细输出（`ESP_LOGV`）在正常构建中会被抑制。若要在新的开发板上调试编码器灵敏度时观察原始脉冲数据，请使用 `CONFIG_LOG_DEFAULT_LEVEL_VERBOSE` 构建，或临时将该日志调用提升为 `ESP_LOGD`。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [factory_app](factory_app.md) | 父级应用程序；拥有 `app_main()` 以及调用这两个 API 函数的轮询主循环。 |
| [factory_buttons](factory_buttons.md) | 同级输入驱动；物理按键被送入同一个 `dispatch_button()` 路径。 |
| [factory_touch](factory_touch.md) | 同级输入驱动；电容/电阻触摸面板同样在 `dispatch_button()` 中合并处理。 |
| [factory_logging](factory_logging.md) | 提供 `FACTORY_LOGD` 宏，以及所有 factory 驱动共用的 SD 栈静默辅助函数。 |
| [bsp_physical_inputs](bsp_physical_inputs.md) | 量产固件中的对应模块（`phy_encoder`）；功能完整的编码器驱动，带回调与反初始化。 |
