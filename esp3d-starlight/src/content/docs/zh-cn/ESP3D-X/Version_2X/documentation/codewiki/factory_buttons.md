---
title: "工厂按键模块"
---

# 工厂按键模块

## 概述

`factory_buttons` 模块是一个轻量、可移植的 GPIO 按键驱动，仅在 [Factory Application](factory_app.md) 内部使用。它提供了一个极简的、基于轮询的 API，用于在工厂测试和固件刷写操作期间，在受支持的 ESP32 开发板上初始化、查询并等待最多三个物理按键。

该实现在**所有受支持的开发板上完全相同**。与具体开发板相关的引脚分配被隔离在各开发板的 `hw_config.h` 中，使驱动逻辑保持完全通用。对于没有物理按键的开发板（引脚定义为 `GPIO_NUM_NC`），也能安全处理：初始化会静默地不执行任何操作，所有查询都返回 `false`/`BTN_NONE`。

---

## 架构及其在 Factory Application 中的位置

`factory_buttons` 模块是若干硬件输入驱动之一，负责将输入事件送入工厂应用的核心逻辑。它与 [Factory Encoder](factory_encoder.md) 和 [Factory Touch](factory_touch.md) 驱动一起，提供了由 Factory Input Dispatch 子系统使用的物理导航输入层。

```mermaid
graph TD
    subgraph Factory_Application["工厂应用（factory_app）"]
        CORE["factory_core<br/>（app_main、菜单系统）"]
        DISPATCH["factory_input_dispatch<br/>（dispatch_button、touch_hint_hit_test）"]
        FEEDBACK["factory_visual_feedback<br/>（draw_progress、draw_result…）"]
        ACTIONS["factory_update_actions<br/>（action_sd_update、action_boot_partition…）"]

        subgraph Hardware_Drivers["硬件输入驱动"]
            BUTTONS["📦 factory_buttons<br/>（buttons_init、button_is_pressed、<br/>button_wait_press）"]
            ENCODER["factory_encoder<br/>（encoder_init、encoder_read）"]
            TOUCH["factory_touch<br/>（touch_init、touch_read）"]
        end
    end

    BUTTONS --> DISPATCH
    ENCODER --> DISPATCH
    TOUCH --> DISPATCH
    DISPATCH --> CORE
    CORE --> FEEDBACK
    CORE --> ACTIONS

    subgraph Support_Drivers["支持驱动"]
        GFX["factory_graphics<br/>（gfx_*）"]
        BUZZER["factory_buzzer<br/>（buzzer_beep_short）"]
        SDCARD["factory_sdcard<br/>（sdcard_mount/unmount）"]
    end

    FEEDBACK --> GFX
    ACTIONS --> SDCARD
    DISPATCH --> BUZZER
```

---

## 模块组成部分

该模块提供了一个包含四个函数的 API。其中一个函数（`pin_bit`）是 `static` 内部辅助函数，在翻译单元之外不可见；其余三个函数构成 `buttons.h` 中声明的公共接口。

```mermaid
classDiagram
    class factory_buttons {
        -gpio_num_t btn_pins[3]
        -uint64_t pin_bit(gpio_num_t pin)
        +void buttons_init()
        +bool button_is_pressed(button_id_t btn)
        +button_id_t button_wait_press(uint32_t timeout_ms)
    }

    class buttons_h {
        <<header>>
        +BTN_NONE
        +BTN_1
        +BTN_2
        +BTN_3
        +button_id_t
    }

    class hw_config_h {
        <<board config>>
        +BUTTON_1_PIN
        +BUTTON_2_PIN
        +BUTTON_3_PIN
    }

    class esp_idf_gpio {
        <<ESP-IDF>>
        +gpio_config()
        +gpio_get_level()
        +GPIO_IS_VALID_GPIO()
    }

    class freertos {
        <<FreeRTOS>>
        +vTaskDelay()
        +pdMS_TO_TICKS()
    }

    factory_buttons --> buttons_h : 声明类型与 API
    factory_buttons --> hw_config_h : 读取引脚分配
    factory_buttons --> esp_idf_gpio : 配置并读取 GPIO
    factory_buttons --> freertos : 延时用于消抖与轮询
```

---

## API 参考

### `static uint64_t pin_bit(gpio_num_t pin)` *（内部）*

将 GPIO 编号安全地转换为与 `gpio_config_t.pin_bit_mask` 兼容的 64 位位掩码。对于任何未通过 `GPIO_IS_VALID_GPIO()` 校验的引脚（包括 `GPIO_NUM_NC = -1`），返回 `0ULL`。这样可以避免编译器在那些把未使用的按键引脚定义为 `GPIO_NUM_NC` 的开发板上，对负数左移操作发出告警。

```c
static uint64_t pin_bit(gpio_num_t pin)
{
    return GPIO_IS_VALID_GPIO(pin) ? (1ULL << pin) : 0ULL;
}
```

### `void buttons_init(void)`

将 `BTN_1`、`BTN_2` 和 `BTN_3` 对应的 GPIO 引脚配置为带内部上拉的输入。使用 `pin_bit()` 构建合并后的掩码；如果计算出的掩码为零（所有引脚均为 `GPIO_NUM_NC`），则**静默返回而不调用 `gpio_config()`**，从而使该函数在没有实体按键的开发板上也能安全运行。

| GPIO 参数              | 值                    | 理由                                |
|----------------------|-------------------------|-------------------------------------|
| `mode`               | `GPIO_MODE_INPUT`       | 只读                                |
| `pull_up_en`         | `GPIO_PULLUP_ENABLE`    | 低电平有效接线；空闲状态为高电平     |
| `pull_down_en`       | `GPIO_PULLDOWN_DISABLE` | 使用上拉时无需下拉                   |
| `intr_type`          | `GPIO_INTR_DISABLE`     | 纯轮询，无中断服务程序               |

**调用方：** [factory_core](factory_app.md) 中的 `app_main` 在硬件初始化期间调用。

---

### `bool button_is_pressed(button_id_t btn)`

瞬时的、非阻塞的 GPIO 电平读取。如果指定按键当前处于按下状态，则返回 `true`。

| 条件                               | 返回值 |
|------------------------------------|--------------|
| `btn` 超出 `[BTN_1, BTN_3]` 范围   | `false`      |
| 引脚不是有效的 GPIO                 | `false`      |
| `gpio_get_level(pin) == 0`        | `true`       |
| `gpio_get_level(pin) == 1`        | `false`      |

低电平有效约定：按键按下时将该 GPIO 线拉到 GND；松开时由上拉电阻保持为高电平。

**调用方：** `button_wait_press()`（内部调用），以及需要立即轮询状态的输入分发层直接调用（例如 `dispatch_button`）。

---

### `button_id_t button_wait_press(uint32_t timeout_ms)`

阻塞式轮询，以 20 ms 的间隔按顺序扫描所有按键（`BTN_1` → `BTN_3`）。当检测到某个按键被按下时，施加 50 ms 的消抖延时并重新检查电平。在按键完全释放后再等待 50 ms 的释放后稳定延时，然后返回该按键的标识符。超时时返回 `BTN_NONE`。

| 参数       | 值 | 说明                                          |
|----------------|-------|---------------------------------------------|
| 轮询间隔       | 20 ms | 决定最坏情况下的响应延迟                       |
| 消抖延时       | 50 ms | 在按下检测和释放后稳定阶段均会施加              |
| 超时 = 0      | —     | 无限等待；循环一直运行直到有按键被按下          |

**调用方：** [factory_core](factory_app.md) 中的 `app_main`（初始启动时的按键检查）和 `dispatch_button`（菜单导航）。

---

## 按键按下检测流程

```mermaid
flowchart TD
    START([调用了 button_wait_press]) --> TIMEOUT_CHECK{timeout_ms == 0\n或 elapsed < timeout？}
    TIMEOUT_CHECK -- 否 --> RETURN_NONE([返回 BTN_NONE])
    TIMEOUT_CHECK -- 是 --> SCAN[扫描 BTN_1 至 BTN_3]
    SCAN --> PRESSED{button_is_pressed?}
    PRESSED -- 否 --> DELAY1[vTaskDelay 20 ms\nelapsed += 20]
    DELAY1 --> TIMEOUT_CHECK
    PRESSED -- 是 --> DEBOUNCE1[vTaskDelay 50 ms\n消抖]
    DEBOUNCE1 --> RECHECK{button_is_pressed\n再次按下？}
    RECHECK -- 无 / 抖动 --> DELAY1
    RECHECK -- 是 --> WAIT_RELEASE[轮询直至释放\n每 20 ms]
    WAIT_RELEASE --> DEBOUNCE2[vTaskDelay 50 ms\n释放后稳定]
    DEBOUNCE2 --> RETURN_BTN([返回 button_id_t])
```

---

## 开发板支持矩阵

驱动实现在所有开发板上都完全相同。只有各开发板的 `hw_config.h` 中的引脚分配不同。没有物理按键的开发板会将未使用的引脚常量设为 `GPIO_NUM_NC`，从而使 `buttons_init()` 完全跳过 GPIO 配置。

| 开发板 | 按钮文件路径 | 备注 |
|---|---|---|
| `esp32_3248s035c` | `boards/esp32_3248s035c/Factory/main/buttons.c` | 最多 3 个物理按钮 |
| `esp32_3248s035r` | `boards/esp32_3248s035r/Factory/main/buttons.c` | 最多 3 个物理按钮 |
| `esp32s3_4827s043c` | `boards/esp32s3_4827s043c/Factory/main/buttons.c` | 最多 3 个物理按钮 |
| `esp32s3_8048_touch_lcd_7` | `boards/esp32s3_8048_touch_lcd_7/Factory/main/buttons.c` | 最多 3 个物理按钮 |
| `esp32s3_8048s043c` | `boards/esp32s3_8048s043c/Factory/main/buttons.c` | 最多 3 个物理按钮 |
| `esp32s3_8048s050c` | `boards/esp32s3_8048s050c/Factory/main/buttons.c` | 最多 3 个物理按钮 |

> **注意：** 开发板 `esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` 和 `pibot_pendant_v1_0` 也带有 `buttons.c`，但在模块树中被归入 `factory_hardware_drivers` / `factory_app_core`。它们的实现遵循完全相同的模式。

---

## 依赖

```mermaid
graph LR
    subgraph factory_buttons_mod["factory_buttons（buttons.c）"]
        IMPL[实现]
    end

    subgraph Internal_Headers["板级本地头文件"]
        BTN_H["buttons.h\n（button_id_t、API 声明）"]
        HW_H["hw_config.h\n（BUTTON_1/2/3_PIN）"]
    end

    subgraph ESP_IDF["ESP-IDF"]
        GPIO["driver/gpio.h\n（gpio_config、gpio_get_level、\nGPIO_IS_VALID_GPIO）"]
    end

    subgraph FreeRTOS_mod["FreeRTOS"]
        TASK["freertos/task.h\n（vTaskDelay、pdMS_TO_TICKS）"]
    end

    IMPL --> BTN_H
    IMPL --> HW_H
    IMPL --> GPIO
    IMPL --> TASK
```

| 依赖项 | 类型 | 用途 |
|---|---|---|
| `buttons.h` | 本地头文件 | 声明 `button_id_t` 枚举（`BTN_NONE`、`BTN_1`–`BTN_3`）和函数原型 |
| `hw_config.h` | 开发板专用头文件 | 提供 `BUTTON_1_PIN`、`BUTTON_2_PIN`、`BUTTON_3_PIN` GPIO 编号常量 |
| `driver/gpio.h`（ESP-IDF） | 系统 | `gpio_config_t`、`gpio_config()`、`gpio_get_level()`、`GPIO_IS_VALID_GPIO()` |
| `freertos/FreeRTOS.h` + `freertos/task.h` | 系统 | `vTaskDelay()`、`pdMS_TO_TICKS()`，用于消抖和轮询延时 |

---

## 设计说明

**不使用中断。**
该驱动采用纯轮询方式（`GPIO_INTR_DISABLE`）。这在工厂应用场景中是有意为之的：在该场景下，简洁性和可预测性比中断驱动输入带来的效率提升更为重要。工厂应用不受实时 UI 约束。

**低电平有效约定。**
所有按钮都接成按下时将 GPIO 拉低的形式。启用了内部上拉电阻，因此空闲状态为高电平，无需外部元件。

**`GPIO_NUM_NC` 保护。**
`pin_bit()` 辅助函数集中处理无效引脚检查。这种设计使 `buttons_init()` 能够为三个按钮引脚组装一个合并的位掩码，并在开发板没有物理按钮时完全跳过 `gpio_config()`，而不必在初始化代码中到处散布逐引脚的条件判断。

**带释放检测的阻塞等待。**
`button_wait_press()` 会等待按钮完全释放后才返回。这可以防止同一次按下被消费两次（一次在 `button_wait_press()` 内部，一次由调用方后续的 `button_is_pressed()` 轮询完成），也免去了调用方自行实现释放跟踪的需要。

**仅限工厂应用的适用范围。**
本模块仅用于工厂应用。量产固件使用独立的输入系统。有关主应用中按钮处理的运行时逻辑，请参阅 BSP 的[物理输入层](Hardware_Peripheral_Drivers.md)（`phy_buttons_config_t`）以及主固件的[控制事件](Hardware_Peripheral_Drivers.md)流水线。

---

## 相关模块

| 模块 | 关系 |
|---|---|
| [工厂应用（factory_app）](factory_app.md) | 父模块；负责初始化顺序，并调用 `buttons_init()` 和 `button_wait_press()` |
| [工厂编码器](factory_encoder.md) | 同级输入驱动；提供旋转编码器导航，作为按键的替代方案 |
| [工厂触摸](factory_touch.md) | 同级输入驱动；在配备电容屏的开发板上提供触摸屏导航 |
| [工厂蜂鸣器](factory_buzzer.md) | 同级模块；提供由输入分发层在按钮事件时触发的音频反馈 |
| [工厂图形界面](factory_graphics.md) | 同级模块；渲染按钮提示覆盖层（`draw_button_hint_at`、`draw_button_hints`），与这里处理的物理按钮相对应 |
| [硬件抽象层](Hardware_Peripheral_Drivers.md) | 提供量产固件中使用的等效运行时按钮驱动（`phy_buttons_config_t`）——工厂应用不使用它 |
