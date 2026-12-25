---
title: "esp32s3_hmi43v3_factory_app_input"
---

# esp32s3_hmi43v3_factory_app_input

## 简介

`esp32s3_hmi43v3_factory_app_input` 模块为 **ESP32-S3 HMI 4.3" V3** 出厂应用提供了完整的人机输入层。它将四个独立的硬件输入驱动——物理按键、正交旋转编码器、电容触摸屏以及反馈蜂鸣器——聚合为一个统一的、基于轮询的子系统，供出厂应用的主循环调用。

本模块是 [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) 的子模块，后者是一个独立的诊断与配网固件，与主手持控制器固件一同刷写。它在架构上与同级开发板中的 `_factory_app_input` 模块完全一致（例如 [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md)、[`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md)）——每块开发板都有自己的副本，并连接到该开发板特有的 `hw_config.h` 常量。

---

## 模块在出厂应用中的位置

```mermaid
graph TD
    FA["esp32s3_hmi43v3_factory_app"]
    MAIN["esp32s3_hmi43v3_factory_app_main\n(main.c - 菜单、OTA、SD、快照)"]
    DISP["esp32s3_hmi43v3_factory_app_display\n(gfx.c, rm68120.c)"]
    INPUT["esp32s3_hmi43v3_factory_app_input\n▶ buttons.c  encoder.c  touch.c  buzzer.c ◀"]
    STORE["esp32s3_hmi43v3_factory_app_storage\n(sdcard.c)"]
    TOOLS["esp32s3_hmi43v3_factory_app_tools\n(flash_all.py, generate_font.py …)"]

    FA --> MAIN
    FA --> DISP
    FA --> INPUT
    FA --> STORE
    FA --> TOOLS

    MAIN -->|"读取按钮 / 编码器 / 触摸\n触发 buzzer_beep_short()"| INPUT

    style INPUT fill:#d0e8ff,stroke:#3070b0,stroke-width:2px
```

输入模块**不依赖 factory-app 的其他子模块**。它由 [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) 子模块中的 `main.c` 单向调用。

---

## 源文件

| 文件 | 角色 |
|---|---|
| `boards/esp32s3_hmi43v3/Factory/main/buttons.c` | 物理按键驱动（最多 3 个按键、GPIO、去抖） |
| `boards/esp32s3_hmi43v3/Factory/main/encoder.c` | 正交旋转编码器驱动（ESP-IDF PCNT） |
| `boards/esp32s3_hmi43v3/Factory/main/touch.c` | 电容触摸驱动（FT5x06、I2C、坐标缩放） |
| `boards/esp32s3_hmi43v3/Factory/main/touch.h` | 公共 API 与 `touch_point_t` 类型 |
| `boards/esp32s3_hmi43v3/Factory/main/buzzer.c` | 软件模拟方波蜂鸣器（仅提供触觉反馈） |

---

## 架构

### 组件架构

```mermaid
graph TB
    subgraph INPUT_MODULE["esp32s3_hmi43v3_factory_app_input"]
        BUTTONS["buttons.c\nGPIO 轮询 + 消抖\nBTN_1 / BTN_2 / BTN_3"]
        ENCODER["encoder.c\nPCNT 正交解码器\n自上次读取以来的点击数"]
        TOUCH["touch.c / touch.h\n通过 I2C 的 FT5x06\n屏幕像素坐标"]
        BUZZER["buzzer.c\n位操作模拟方波\n2700 Hz / 40 ms 蜂鸣"]
    end

    subgraph ESPIDF["ESP-IDF 驱动"]
        GPIO["driver/gpio"]
        PCNT["driver/pulse_cnt"]
        I2C["bus_i2c（共享组件）"]
    end

    subgraph SHARED_HW["共享硬件驱动"]
        FT5["touch_ft5x06\n（hardware/common/drivers）"]
    end

    subgraph CONFIG["板级配置"]
        HWCFG["hw_config.h\nBUTTON_n_PIN、ENCODER_A/B_PIN\nBUZZER_PIN、TOUCH_* 常量"]
    end

    BUTTONS -->|"gpio_config / gpio_get_level"| GPIO
    ENCODER -->|"pcnt_new_unit / pcnt_unit_get_count"| PCNT
    BUZZER  -->|"gpio_set_level / esp_rom_delay_us"| GPIO
    TOUCH   -->|"bus_i2c_init"| I2C
    TOUCH   -->|"touch_ft5x06_configure / read"| FT5

    HWCFG --> BUTTONS
    HWCFG --> ENCODER
    HWCFG --> TOUCH
    HWCFG --> BUZZER
```

### 硬件到驱动的映射

```mermaid
graph LR
    HW1["物理按键 1 至 3\n(低电平有效 GPIO)"]
    HW2["旋转编码器\n(正交 A+B)"]
    HW3["FT5x06 触摸芯片\n(I2C)"]
    HW4["压电蜂鸣器\n(GPIO)"]

    DRV1["buttons.c"]
    DRV2["encoder.c"]
    DRV3["touch.c"]
    DRV4["buzzer.c"]

    HW1 -->|"BUTTON_n_PIN"| DRV1
    HW2 -->|"ENCODER_A/B_PIN"| DRV2
    HW3 -->|"TOUCH_I2C_* / TOUCH_RST_PIN"| DRV3
    HW4 -->|"BUZZER_PIN"| DRV4

    DRV1 --> MAIN["main.c\n(出厂应用循环)"]
    DRV2 --> MAIN
    DRV3 --> MAIN
    DRV4 --> MAIN
```

---

## 组件详情

### buttons.c — 物理按键驱动

为最多三个物理按键（BTN_1、BTN_2、BTN_3）提供消抖轮询。所有按键均配置为**低电平有效**的 GPIO 输入，并启用内部上拉。

#### 关键设计决策

| 决策 | 说明 |
|---|---|
| **轮询而非中断驱动** | 简化出厂应用：无需队列，无需 ISR |
| **通过 `pin_bit()` 进行 `GPIO_NUM_NC` 保护** | 没有某个按键的开发板会将其引脚定义为 `GPIO_NUM_NC`；计算出的位掩码会变为零，从而完全跳过 `gpio_config()` |
| **50 ms 消抖** | 50 ms 后再次确认按下；释放时也会等待 50 ms 才返回 |
| **`button_wait_press()` 会阻塞** | 有意为之——出厂菜单是顺序执行的，而非并发 |

#### 函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `buttons_init` | `void buttons_init(void)` | 将所有有效的按键引脚 GPIO 配置为上拉输入。如果所有引脚均为 `GPIO_NUM_NC`，则不执行任何操作。 |
| `button_is_pressed` | `bool button_is_pressed(button_id_t btn)` | 如果按键的 GPIO 读取为低电平则返回 `true`。会对无效的 `btn` ID 和 `GPIO_NUM_NC` 引脚进行保护。 |
| `button_wait_press` | `button_id_t button_wait_press(uint32_t timeout_ms)` | 阻塞直到某个按键被按下并释放，或超时时间结束。传入 `0` 表示无限等待。超时时返回 `BTN_NONE`。 |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | 对有效的 GPIO 编号返回 `(1ULL << pin)`，对 `GPIO_NUM_NC` 返回 `0ULL`，避免编译时出现负位移警告。 |

#### 按键等待按下流程

```mermaid
flowchart TD
    A([调用 button_wait_press]) --> B{timeout_ms == 0\n或 elapsed < timeout？}
    B -- 否 --> Z([return BTN_NONE])
    B -- 是 --> C{有按键为 LOW？}
    C -- 否 --> D[等待 20 ms\nelapsed += 20]
    D --> B
    C -- 是 --> E[等待 50 ms 消抖]
    E --> F{仍为 LOW？}
    F -- 否 --> D
    F -- 是 --> G[等待按键释放\n每 20 ms 轮询]
    G --> H[等待 50 ms 释放消抖]
    H --> I([返回 button_id_t])
```

---

### encoder.c — 旋转编码器驱动

使用 ESP32-S3 的 PCNT（脉冲计数器）外设实现**硬件正交解码器**。计数器累加原始边沿计数；`encoder_read()` 将其转换为**带符号的档位点击数**并清除计数器。

#### 关键设计决策

| 决策 | 详情 |
|---|---|
| **使用 PCNT，而非 GPIO-IRQ** | 在硬件中统计正交编码边沿；旋转期间不占用 CPU |
| **每个档位 4 个脉冲** | 100 档位编码器的典型值；若步进感觉不对，请调整 `PULSES_PER_DETENT` |
| **±1000 计数限值** | 防止在两次轮询之间计数器回绕 |
| **1000 ns 毛刺滤波器** | 与主固件的 BSP 设置一致；抑制触点抖动 |
| **内部上拉** | 该开发板上没有外部上拉电阻 |
| **轮询方式，无回调** | `encoder_read()` 在主循环中调用；不足一个档位的剩余脉冲会被丢弃 |
| **`GPIO_NUM_NC` 保护** | 若任一编码器引脚无效，`s_initialized` 保持 `false`，`encoder_read()` 始终返回 0 |

#### 函数

| 函数 | 签名 | 描述 |
|---|---|---|
| `encoder_init` | `esp_err_t encoder_init(void)` | 创建带两个正交通道（A 边沿计数 B、B 边沿计数 A）的 PCNT 单元。若编码器引脚为 `GPIO_NUM_NC`，则不配置 PCNT 并直接返回 `ESP_OK`。 |
| `encoder_read` | `int encoder_read(void)` | 返回自上次调用以来的带符号点击计数（正数 = 顺时针，负数 = 逆时针）。每次非零读取后清除计数器。若未初始化则返回 0。 |

#### PCNT 正交解码矩阵

```mermaid
graph LR
    subgraph "通道 A (边沿=A，电平=B)"
        A_UP["A 上升沿"] -->|"B=LOW：增加\nB=HIGH：减少"| CA["PCNT 计数"]
        A_DN["A 下降沿"] -->|"B=LOW：减少\nB=HIGH：增加"| CA
    end
    subgraph "通道 B (边沿=B，电平=A)"
        B_UP["B 上升沿"] -->|"A=LOW：增加\nA=HIGH：减少"| CB["PCNT 计数"]
        B_DN["B 下降沿"] -->|"A=LOW：减少\nA=HIGH：增加"| CB
    end
    CA & CB --> TOT["累计计数\n（读取后清零）"]
    TOT -->|"除以 PULSES_PER_DETENT（4）"| CLICKS["有符号的点击数"]
```

---

### touch.c / touch.h —— 电容触摸驱动

对共享的 [`touch_ft5x06`](touch_drivers.md) 硬件驱动组件的一层薄封装。它负责 I2C 总线初始化（幂等——即使 `main.c` 已经为 TCA9554 I/O 扩展器启动了总线，也可以安全调用），使用与具体开发板相关的几何参数配置 FT5x06 触摸控制器，并把原始触摸坐标重新缩放到屏幕像素坐标系。

#### 关键设计决策

| 决策 | 详情 |
|---|---|
| **固定 `x_max` / `y_max`** | FT5x06 的自动检测在此开发板上会返回错误值；因此改用 `hw_config.h` 中的 `TOUCH_X_MAX` / `TOUCH_Y_MAX` |
| **坐标重新缩放** | `raw_x * SCREEN_WIDTH / x_max` —— 与其他所有开发板的触摸封装使用相同的公式 |
| **幂等的 `bus_i2c_init`** | 如果 I2C 端口已经安装，则返回 `ESP_OK`；不会因重复初始化而崩溃 |
| **仅轮询** | 不处理中断引脚；`touch_read()` 在主循环中调用 |
| **`[[maybe_unused]]` TAG** | 在 `FACTORY_LOGD` 被编译为空操作的发布版本中，抑制日志标签 |

#### 数据类型

```c
typedef struct {
    bool    pressed;   // true if the screen is currently being touched
    int16_t x;         // screen X coordinate in pixels, -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, -1 if not pressed
} touch_point_t;
```

#### 函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `touch_init` | `void touch_init(void)` | 初始化 I2C 总线（幂等），并使用开发板特定的几何参数配置 FT5x06。成功时设置内部 `s_initialized` 标志。 |
| `touch_read` | `touch_point_t touch_read(void)` | 轮询 FT5x06 并返回按屏幕像素缩放后的坐标。未按下或未初始化时返回 `{false, -1, -1}`。 |

#### 触摸坐标处理流程

```mermaid
flowchart LR
    HW["FT5x06 IC\n原始 X 和 Y\n(0 到 TOUCH_X/Y_MAX)"] -->|"I2C 轮询"| DRV["touch_ft5x06_read()"]
    DRV -->|"data.x / data.y"| SCALE["重新缩放\nx = raw_x x SCREEN_WIDTH / x_max\ny = raw_y x SCREEN_HEIGHT / y_max"]
    SCALE --> PT["touch_point_t\n{ pressed, x, y }"]
    PT --> MAIN["main.c\ntouch_hint_hit_test()"]
```

---

### buzzer.c — 反馈蜂鸣器驱动

一个极简的**位操作方波**发生器，用于产生简短的触觉反馈提示音。不使用 PWM 硬件或 LEDC 定时器 —— GPIO 通过 `esp_rom_delay_us()` 在紧凑循环中翻转。

#### 关键设计决策

| 决策 | 说明 |
|---|---|
| **位操作而非 LEDC** | 出厂应用对性能不敏感；避免 LEDC 定时器与主固件冲突 |
| **2700 Hz / 40 ms** | 可听、短暂且辨识度高 —— 与 `hooks.c` 中引导程序的 `beep_short()` 频率/时长相同 |
| **`GPIO_NUM_NC` 保护** | 没有蜂鸣器的开发板将 `BUZZER_PIN` 定义为 `GPIO_NUM_NC`；初始化和发声函数都会立即返回 |
| **`pin_bit()` 辅助函数** | 与 `buttons.c` 相同的模式 —— 避免在无效引脚值上产生编译期负位移警告 |

#### 函数

| 函数 | 签名 | 说明 |
|---|---|---|
| `buzzer_init` | `void buzzer_init(void)` | 将 `BUZZER_PIN` 配置为 GPIO 输出，初始为低电平。若引脚为 `GPIO_NUM_NC` 则不执行任何操作。 |
| `buzzer_beep_short` | `void buzzer_beep_short(void)` | 发出 2700 Hz 方波持续 40 ms（108 个周期）。会阻塞调用方约 40 ms。若引脚为 `GPIO_NUM_NC` 则不执行任何操作。 |
| `pin_bit` *(static)* | `uint64_t pin_bit(gpio_num_t pin)` | 安全的 GPIO 位掩码辅助函数 —— 与 `buttons.c` 中的完全相同。 |

#### 提示音时序分解

```
BEEP_FREQ_HZ    = 2700
BEEP_DURATION   = 40 ms
cycles          = 2700 x 40 / 1000  = 108 square-wave cycles
half_period_us  = 1 000 000 / (2 x 2700)  = 185 us (approx)

Per cycle:   GPIO HIGH  ->  delay 185 us  ->  GPIO LOW  ->  delay 185 us
Total time:  108 x 370 us  =  40 ms  (blocks the calling task)
```

---

## 依赖关系图

```mermaid
graph TD
    subgraph input ["esp32s3_hmi43v3_factory_app_input"]
        B[buttons.c]
        E[encoder.c]
        T[touch.c]
        BZ[buzzer.c]
    end

    subgraph board ["开发板专用"]
        HW["hw_config.h\n引脚分配与显示几何参数"]
        FLH["factory_log.h\nFACTORY_LOGD 宏"]
    end

    subgraph idf ["ESP-IDF"]
        GPIO["driver/gpio.h"]
        PCNT["driver/pulse_cnt.h"]
        ROM["esp_rom_sys.h\nesp_rom_delay_us"]
        RTOS["freertos/task.h\nvTaskDelay"]
    end

    subgraph shared ["共享组件"]
        FT5["touch_ft5x06\nhardware/common/drivers/touch_ft5x06"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
    end

    B -->|"gpio_config / gpio_get_level"| GPIO
    B -->|"vTaskDelay（消抖）"| RTOS
    B -->|BUTTON_n_PIN| HW

    E -->|pcnt_new_unit / pcnt_unit_get_count| PCNT
    E -->|ENCODER_A/B_PIN| HW
    E -->|FACTORY_LOGD| FLH

    T -->|bus_i2c_init| I2C
    T -->|touch_ft5x06_configure / read| FT5
    T -->|TOUCH_* 常量| HW
    T -->|FACTORY_LOGD| FLH

    BZ -->|gpio_config / gpio_set_level| GPIO
    BZ -->|esp_rom_delay_us| ROM
    BZ -->|BUZZER_PIN| HW
```

---

## 初始化顺序

四个驱动都在菜单循环开始前，由 [`esp32s3_hmi43v3_factory_app_main`](esp32s3_hmi43v3_factory_app_main.md) 中的 `app_main()` 统一初始化一次：

```mermaid
sequenceDiagram
    participant MAIN as main.c（app_main）
    participant BZ as buzzer.c
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant ESP as ESP-IDF / 硬件

    MAIN->>BZ: buzzer_init()
    BZ->>ESP: gpio_config(BUZZER_PIN, OUTPUT)

    MAIN->>B: buttons_init()
    B->>B: pin_bit() x3 -> pin_mask
    alt pin_mask != 0
        B->>ESP: gpio_config(pin_mask, INPUT, PULLUP)
    end

    MAIN->>E: encoder_init()
    alt ENCODER_A/B_PIN 有效
        E->>ESP: pcnt_new_unit() + 通道 A+B
        E->>ESP: pcnt_unit_enable / clear / start
    end

    MAIN->>T: touch_init()
    T->>ESP: bus_i2c_init(TOUCH_I2C_PORT_IDX, ...)
    T->>ESP: touch_ft5x06_configure(&config)

    MAIN->>BZ: buzzer_beep_short()
    Note over MAIN,BZ: 启动确认蜂鸣声
```

---

## 运行时轮询循环

在工厂应用菜单循环内部，`main.c` 会轮询所有输入驱动并分发动作：

```mermaid
sequenceDiagram
    participant MAIN as main.c（菜单循环）
    participant B as buttons.c
    participant E as encoder.c
    participant T as touch.c
    participant BZ as buzzer.c

    loop 每约 20 ms（由 button_wait_press 轮询间隔驱动）
        MAIN->>B: button_wait_press(timeout_ms)
        alt 按钮按下且已消抖
            B-->>MAIN: button_id_t（BTN_1/2/3）
            MAIN->>BZ: buzzer_beep_short()
            MAIN->>MAIN: dispatch_button(btn)
        else 超时
            B-->>MAIN: BTN_NONE
        end

        MAIN->>E: encoder_read()
        E-->>MAIN: int clicks（正值顺时针 / 负值逆时针 / 0）
        alt clicks != 0
            MAIN->>MAIN: menu_move(clicks)
        end

        MAIN->>T: touch_read()
        T-->>MAIN: touch_point_t
        alt 按下
            MAIN->>MAIN: touch_hint_hit_test(pt)
            MAIN->>BZ: buzzer_beep_short()
        end
    end
```

---

## `GPIO_NUM_NC` 防护模式

四个驱动共用一种**防御性初始化模式**，使该模块在缺少某些外设的开发板上也能安全运行。这是整个工厂应用代码库中跨开发板的通用约定：

```mermaid
flowchart LR
    subgraph "构建时（hw_config.h）"
        HW["外设不存在时\n引脚定义为 GPIO_NUM_NC"]
    end
    subgraph 运行时 - 驱动初始化
        CHECK{"GPIO_IS_VALID_GPIO？\n或 pin_mask == 0？"}
        SKIP["立即返回\n不调用 ESP-IDF"]
        INIT["正常配置 GPIO / PCNT / I2C"]
    end
    HW --> CHECK
    CHECK -- 无效 --> SKIP
    CHECK -- 有效 --> INIT
```

这确保了同一个工厂二进制文件只需修改 `hw_config.h` 即可为任何开发板变体编译，而无需在驱动代码中散布 `#ifdef` 保护。

---

## 配置常量（hw_config.h）

`hw_config.h` 中的以下常量控制着本模块的所有运行时行为。它们**并未在输入模块自身中定义**：

| 常量 | 使用方 | 用途 |
|---|---|---|
| `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` | buttons.c | 物理按键的 GPIO 编号 |
| `ENCODER_A_PIN`、`ENCODER_B_PIN` | encoder.c | 正交编码器通道的 GPIO 编号 |
| `BUZZER_PIN` | buzzer.c | 蜂鸣器输出的 GPIO 编号 |
| `TOUCH_I2C_ADDR_LIST` | touch.c | FT5x06 的 I2C 设备地址 |
| `TOUCH_I2C_PORT_IDX` | touch.c | ESP-IDF I2C 端口编号 |
| `TOUCH_I2C_SDA_PIN`、`TOUCH_I2C_SCL_PIN` | touch.c | I2C 总线 GPIO 引脚 |
| `TOUCH_I2C_FREQ_HZ` | touch.c | I2C 时钟频率 |
| `TOUCH_RST_PIN`、`TOUCH_IRQ_PIN` | touch.c | FT5x06 复位与中断引脚 |
| `TOUCH_SWAP_XY_FLAG`、`TOUCH_MIRROR_X_FLAG`、`TOUCH_MIRROR_Y_FLAG` | touch.c | 方向校正标志 |
| `TOUCH_X_MAX`、`TOUCH_Y_MAX` | touch.c | 固定触摸分辨率（覆盖 FT5x06 自动检测） |
| `SCREEN_WIDTH`、`SCREEN_HEIGHT` | touch.c | 用于坐标缩放的显示分辨率 |

---

## 与其他开发板输入模块的关系

BSP 中每个带有工厂应用的开发板都有自己的 `_factory_app_input` 模块。它们共用相同的 API 接口（`buttons_init`、`button_is_pressed`、`button_wait_press`、`encoder_init`、`encoder_read`、`touch_init`、`touch_read`、`buzzer_init`、`buzzer_beep_short`），仅在所选触摸 IC 和 `hw_config.h` 引脚分配上有所不同。

| 开发板输入模块 | 触摸 IC | 显示接口 | 说明 |
|---|---|---|---|
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | 电阻式（定制） | SPI (ILI9341) | 不同的触摸封装 |
| [`esp32s3_8048s070c_factory_app_input`](esp32s3_8048s070c_factory_app_input.md) | GT911 (I2C) | RGB 并行 | 7 英寸屏幕 |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | GT911 (I2C) | SPI (ST7796) | 3.5 英寸屏幕 |
| **esp32s3_hmi43v3_factory_app_input** *（本模块）* | **FT5x06 (I2C)** | **I80 (RM68120)** | **固定 x/y 最大值；共享 I2C 总线** |

有关共享硬件驱动的详细信息，请参阅硬件外设驱动文档中的 [`touch_drivers`](touch_drivers.md)、[`physical_input`](physical_input.md) 和 [`buzzer`](buzzer.md)。
