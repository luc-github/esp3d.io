---
title: "factory_buzzer"
---

# factory_buzzer

`factory_buzzer` 模块是一个极简的同步蜂鸣器驱动，仅在**工厂应用**中使用。它在工厂测试、固件刷写和 OTA 操作期间提供简单的音频反馈——一声短促的提示音——采用位控方波技术实现，无需 LEDC/PWM 外设，也无需 FreeRTOS 基础设施。

> **适用范围：** 本模块仅涵盖工厂应用层的蜂鸣器。关于手持控制器主固件中功能完整的蜂鸣器（LEDC PWM + FreeRTOS 任务 + 音调序列），请参见 [bsp_buzzer](bsp_buzzer.md)。

---

## 架构概述

`factory_buzzer` 是构成工厂应用轻量硬件抽象层的多个按开发板划分的硬件驱动之一。它与 `factory_buttons`、`factory_encoder`、`factory_touch` 和 `factory_lcd_drivers` 并列，同为 `factory_app` 的直接子模块。

```mermaid
graph TD
    FA[工厂应用]
    FA --> FC[factory_core<br/><i>app_main · 菜单 · 更新操作</i>]
    FA --> FG[factory_graphics<br/><i>gfx_* · snap_*</i>]
    FA --> FB[factory_buttons<br/><i>buttons_init · button_is_pressed</i>]
    FA --> FBZ[factory_buzzer<br/><i>buzzer_init · buzzer_beep_short</i>]
    FA --> FE[factory_encoder<br/><i>encoder_init · encoder_read</i>]
    FA --> FT[factory_touch<br/><i>touch_init · touch_read</i>]
    FA --> FL[factory_lcd_drivers<br/><i>st7796_* · st7262_* · ili9341_*</i>]
    FA --> FS[factory_sdcard<br/><i>sdcard_mount · sdcard_unmount</i>]
    FA --> FBT[custom_bootloader<br/><i>仅 pibot · 应用启动前的提示音</i>]

    style FBZ fill:#f0a040,stroke:#c07010,color:#000
```

## 设计理念

工厂蜂鸣器被有意设计得极为精简。工厂应用在主动固件生效之前运行，必须在精简的环境中工作 —— 不依赖 RTOS 调度器、不占用堆内存、不配置 LEDC 定时器。位操作（bit-bang）方式在零外设配置开销的情况下满足了所有这些约束。

下表将它与主手持控制器固件中使用的完整 `bsp_buzzer` 进行对比：

| 方面 | `factory_buzzer` | [`bsp_buzzer`](bsp_buzzer.md)（主应用） |
|---|---|---|
| 信号生成 | GPIO 位操作翻转（bit-bang） | LEDC 硬件 PWM |
| 执行模型 | 同步 / 阻塞 | FreeRTOS 任务 + 队列 |
| 接口 | 纯 C 函数 | C++ `Buzzer` 类 |
| 音调控制 | 固定 —— 2700 Hz / 40 ms | `buzzer_tone_t[]` 序列 |
| 频率范围 | 单一固定值 | 每个音调可任意设置 `freq_hz` |
| ESP-IDF 依赖 | `driver/gpio.h`、`esp_rom_sys.h` | LEDC、FreeRTOS、信号量 |
| 动态分配 | 无 | 为音调数组使用 `malloc` |
| 上下文 | 工厂 `app_main` 任务 | 任意 FreeRTOS 任务 |

---

## 开发板支持

每个受支持的开发板都会实例化一次该模块。每个开发板的 `hw_config.h` 将 `BUZZER_PIN` 定义为分配给蜂鸣器换能器的 GPIO 编号。

没有物理蜂鸣器的开发板将 `BUZZER_PIN` 设为 `GPIO_NUM_NC`。所有 ESP32-S3 系列开发板和较新的 ESP32 变体都包含 `GPIO_IS_VALID_GPIO()` 保护判断，在这类开发板上它会静默地不执行任何操作。`pibot_pendant_v1_0` 是较早的变体，早于该保护模式出现 —— 它的 `BUZZER_PIN` 始终是一个真实的 GPIO，因此不需要保护判断。

| 开发板 | 物理蜂鸣器 | `GPIO_IS_VALID_GPIO` 保护判断 |
|---|:---:|:---:|
| `esp32_3248s035c` | ✓ | ✓ |
| `esp32_3248s035r` | ✓ | ✓ |
| `esp32s3_4827s043c` | ✓ | ✓ |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ |
| `esp32s3_8048s043c` | ✓ | ✓ |
| `esp32s3_8048s050c` | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ |
| `esp32s3_hmi43v3` | ✓ | ✓ |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ |
| `pibot_pendant_v1_0` | ✓ | ✗（引脚始终有效） |

---

## 文件结构

每个开发板都在 `boards/<board>/Factory/main/` 下自带一份 `buzzer.c` 副本。在所有带保护判断的开发板上，这些实现在功能上完全相同；pibot 变体只是省略了保护判断。

```
boards/
├── esp32_3248s035c/Factory/main/buzzer.c
├── esp32_3248s035r/Factory/main/buzzer.c
├── esp32s3_4827s043c/Factory/main/buzzer.c
├── esp32s3_8048_touch_lcd_7/Factory/main/buzzer.c
├── esp32s3_8048s043c/Factory/main/buzzer.c
├── esp32s3_8048s050c/Factory/main/buzzer.c
├── esp32s3_8048s070c/Factory/main/buzzer.c
├── esp32s3_bzm_tft35_gt911/Factory/main/buzzer.c
├── esp32s3_hmi43v3/Factory/main/buzzer.c
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/buzzer.c
└── pibot_pendant_v1_0/
    ├── Factory/main/buzzer.c                       ← factory app (no guard)
    └── Factory/custom_bootloader/hooks.c           ← bootloader-stage beeps
```

---

## API 参考

### `void buzzer_init(void)`

将 `BUZZER_PIN` 配置为推挽输出，并输出低电平（静音）。

- 如果 `BUZZER_PIN == GPIO_NUM_NC`，则立即返回，不触碰任何寄存器。
- 必须在 `app_main` 中调用一次，且需在任何 `buzzer_beep_short` 调用之前完成。
- 通过 `gpio_config_t` 结构体使用 `gpio_config()`；内部的 `pin_bit()` 辅助函数可安全地构造位掩码。

### `void buzzer_beep_short(void)`

使用位控（bit-banged）方波发出一次短鸣。

| 参数 | 值 | 推导 |
|---|---|---|
| 频率 | 2700 Hz | `BEEP_FREQ_HZ` |
| 持续时间 | 40 ms | `BEEP_DURATION_MS` |
| 半周期 | ≈ 185 µs | `1 000 000 / (2 × 2700)` |
| 周期数 | 108 | `(2700 × 40) / 1000` |

- 如果 `BUZZER_PIN == GPIO_NUM_NC`，则立即返回。
- **阻塞式**：占用调用任务约 40 ms。在出厂应用中这是可以接受的——该调用在 `app_main` 中、任何 LVGL 调度器启动之前执行，此时不存在实时性约束。

### `static uint64_t pin_bit(gpio_num_t pin)` *(内部)*

返回 `gpio_config_t.pin_bit_mask` 所需的 64 位 GPIO 位掩码。对于无效（负值）引脚返回 `0`，从而避免 `gpio_config()` 内部因负的移位计数而产生未定义行为。

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

> 该辅助函数不会出现在 `pibot_pendant_v1_0` 变体中，因为该开发板会无条件地对一个已知有效的 GPIO 编号进行偏移。

---

## 信号时序

### 方波波形（一个周期）

```
          ← 185 µs →← 185 µs →
GPIO  ____|  HIGH   |   LOW   | HIGH ...
                                        × 108 cycles ≈ 40 ms total
```

### 调用顺序

```mermaid
sequenceDiagram
    participant App  as 工厂 app_main
    participant BZ   as buzzer_beep_short()
    participant GPIO as ESP32 GPIO 驱动程序

    App->>BZ: buzzer_beep_short()
    activate BZ
    loop 108 个周期（总计约 40 毫秒）
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 1)
        Note over BZ: esp_rom_delay_us(185 µs)
        BZ->>GPIO: gpio_set_level(BUZZER_PIN, 0)
        Note over BZ: esp_rom_delay_us(185 µs)
    end
    BZ-->>App: 返回
    deactivate BZ
```

## 初始化与使用流程

```mermaid
flowchart TD
    AM[app_main] --> BI[buzzer_init]
    AM --> OI[其他硬件初始化\n按键 · 触摸 · 显示屏 · 编码器]

    BI --> GC{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC -- 否  --> NOP1[return - 空操作]
    GC -- 是 --> GP[gpio_config 推挽输出\n电平置为 LOW]
    GP --> RDY[蜂鸣器就绪]

    RDY --> EV[用户操作 / 更新事件]
    EV --> BS[buzzer_beep_short]
    BS --> GC2{GPIO_IS_VALID_GPIO\nBUZZER_PIN ?}
    GC2 -- 否  --> NOP2[返回 - 无操作]
    GC2 -- 是 --> WV[生成 108 个方波周期\n2700 Hz 时 ≈ 40 ms]
    WV --> DONE[返回调用者]
```

---

## 自定义引导程序变体（仅 `pibot_pendant_v1_0`）

`pibot_pendant_v1_0` 开发板自带一个自定义的 ESP-IDF 引导程序组件（`Factory/custom_bootloader/hooks.c`），其中包含独立的蜂鸣器基础操作。这些操作在引导程序阶段执行——早于 IDF 应用框架初始化——因此无法与 factory 应用层共享代码或外设。

该实现使用 `gpio_ll_set_level()`（直接寄存器访问）而非 `gpio_set_level()`，以避免任何驱动框架依赖。

### 引导程序阶段的蜂鸣器函数

| 函数 | 频率 | 时长 | 用途 |
|---|---|---|---|
| `buzzer_tone(freq_hz, duration_ms)` | 可配置 | 可配置 | 通用位操作（bit-bang）原语 |
| `beep_short()` | 2700 Hz | 100 ms | 在恢复模式下确认 BTN3 按下 |
| `beep_confirm()` | 2700 Hz + 3200 Hz | 150 ms + 150 ms | 确认 OTA 重置成功 |

### 带蜂鸣器反馈的恢复启动流程

```mermaid
flowchart TD
    BAI[bootloader_after_init] --> GI[Init GPIO:\nbuzzer → output\nBTN3 → input + pull-up]
    GI --> W[等待 100 毫秒 - 上拉稳定]
    W --> BP{BTN3 已按下？}
    BP -- 否  --> NB[正常启动 - 不发声]
    BP -- 是 --> BS[beep_short\n2700 Hz / 100 ms\nacknowledge]
    BS --> WR{Wait for BTN3 release\nmax 5 s}
    WR -- 超时 --> NB
    WR -- 已释放 --> BOE[backup_and_erase_otadata]
    BOE --> BC[beep_confirm\n2700 Hz + 3200 Hz\n成功]
    BC --> RST[软件复位\n出厂分区启动]
```

> 引导程序变体是刻意设计为自包含的。它通过 `hw_config.h` 共享同一个 `BUZZER_PIN` 定义，但被编译为独立的 ESP-IDF 引导程序组件，并链接到引导程序镜像中，而不是链接到工厂应用程序二进制文件中。

---

## 组件依赖

```mermaid
graph LR
    FBZ[factory_buzzer]
    HW[hw_config.h<br/><i>BUZZER_PIN</i>]
    GPIO[driver/gpio.h<br/><i>gpio_config · gpio_set_level</i>]
    ROM[esp_rom_sys.h<br/><i>esp_rom_delay_us</i>]

    FBZ --> HW
    FBZ --> GPIO
    FBZ --> ROM

    BSP[bsp_buzzer<br/><i>主应用程序 - 工厂固件未使用</i>]
    style BSP fill:#cccccc,stroke:#999,color:#333,stroke-dasharray: 5 5
```

`factory_buzzer` 是一个叶子驱动，没有模块间的运行时依赖。唯一的运行时关系是 `factory_core` 在 `app_main` 中的动作确认点调用 `buzzer_beep_short()`。

---

## 与其他模块的关系

| 模块 | 关系 |
|---|---|
| [bsp_buzzer](bsp_buzzer.md) | 主应用程序蜂鸣器 —— LEDC + FreeRTOS；完全独立的子系统，不用于工厂场景 |
| [factory_app](factory_app.md) | 父模块；`app_main` 在启动时调用 `buzzer_init()`，并调用 `buzzer_beep_short()` 来确认动作 |
| [factory_buttons](factory_buttons.md) | 同级输入驱动；两者在 `app_main` 中一起初始化 |
| [factory_hardware_drivers](factory_app.md) | 同级模块组，包含适用于 ESP32-S3 开发板系列的等效蜂鸣器、按键、编码器和触摸 |
| [custom_bootloader](factory_app.md) | 仅 `pibot_pendant_v1_0` —— 提供一个独立的寄存器级蜂鸣器，用于应用程序启动前的恢复提示信号 |
