---
title: "工厂触摸模块"
---

# 工厂触摸模块

`factory_touch` 模块为工厂应用程序提供**极简的、基于轮询的触摸输入**。它对外只暴露一套统一的 API（`touch_init` / `touch_read`），返回经过校准的屏幕像素坐标，并将所有硬件差异隐藏在按开发板划分的 `.c` 实现之后。这里没有 FreeRTOS 任务、没有中断，也不依赖 LVGL —— 工厂应用直接在其主循环中通过 [`factory_input_dispatch`](factory_input_dispatch.md) 轮询触摸输入。

这一部分刻意与主手持控制器固件的 BSP 触摸栈相互独立（参见 [`bsp_touch_controllers`](bsp_touch_controllers.md)）：工厂应用是一个独立的 ESP-IDF 应用，被刷写到自己的 OTA 分区中，即使主固件分区损坏或不存在，它也必须能够启动。

---

## 架构概述

```mermaid
graph TD
    FA["Factory Application\n(app_main)"]
    FID["factory_input_dispatch\ndispatch_button / touch_hint_hit_test"]
    FT["factory_touch\ntouch_init / touch_read"]

    subgraph "板级特定实现"
        GT_SIMPLE["GT911 - direct\nesp32_3248s035c\nesp32s3_4827s043c"]
        GT_RESCALE["GT911 - rescaled\nesp32s3_8048_touch_lcd_7\nesp32s3_8048s043c\nesp32s3_8048s050c"]
        XPT_BB["XPT2046 - bit-bang SPI\nesp32_2432s028r"]
        XPT_HW["XPT2046 - shared HW SPI\nesp32_3248s035r"]
    end

    subgraph "Shared hardware drivers (BSP)"
        GT911["touch_gt911\nhardware/common/drivers/touch_gt911"]
        I2C["bus_i2c\nhardware/common/drivers/bus_i2c"]
        SPIDRV["ESP-IDF spi_master"]
    end

    FA --> FID
    FID --> FT
    FT --> GT_SIMPLE
    FT --> GT_RESCALE
    FT --> XPT_BB
    FT --> XPT_HW

    GT_SIMPLE --> GT911
    GT_RESCALE --> GT911
    GT911 --> I2C
    XPT_HW --> SPIDRV
```

---

## 模块在工厂应用中的位置

`factory_touch` 是由 [`factory_app`](factory_app.md) 组装的多个硬件驱动子模块之一。它仅由 [`factory_input_dispatch`](factory_input_dispatch.md) 使用，后者将触摸坐标映射到屏幕上的按钮命中区域，并将菜单事件分发给 [`factory_core`](factory_core.md)。

```mermaid
graph LR
    subgraph 工厂应用程序
        FC["factory_core\n(menu, update actions,\nvisual feedback, snapshot)"]
        FID["factory_input_dispatch"]
        FT["factory_touch"]
        FB["factory_buttons"]
        FENC["factory_encoder"]
        FBUZ["factory_buzzer"]
        FLCD["factory_lcd_drivers"]
        FGFX["factory_graphics"]
        FSDCARD["factory_sdcard"]
    end

    FID --> FT
    FID --> FB
    FC --> FID
    FC --> FGFX
    FC --> FLCD
    FC --> FSDCARD
    FC --> FBUZ
```

---

## 公共 API

每个开发板变体都通过其 `touch.h` / `touch.c` 文件对提供相同的 C 接口。

### `touch_point_t`

```c
typedef struct {
    bool    pressed;   // true when a touch is actively detected
    int16_t x;         // screen X coordinate in pixels, or -1 if not pressed
    int16_t y;         // screen Y coordinate in pixels, or -1 if not pressed
} touch_point_t;
```

所有坐标都已映射到最终的屏幕像素空间（原点位于左上角，向右和向下递增）。调用者无需进行额外的缩放。

### `touch_init(void)`

初始化当前开发板上触摸控制器的硬件。必须在 `app_main` 期间调用一次，通常是在 LCD 驱动初始化之后（在触摸与显示共用 SPI 总线的开发板上为必须）。

- 失败时（例如 I2C 总线错误、SPI 设备注册错误），函数会静默返回并设置内部 `s_initialized = false` 标志。随后的 `touch_read()` 调用返回 `{ .pressed = false, .x = -1, .y = -1 }`。
- 在 GT911 开发板上，该函数还会通过 `bus_i2c_init()` 初始化 I2C 总线。

### `touch_read(void) → touch_point_t`

轮询触摸控制器并返回当前触摸状态。

| 返回字段 | 未按下 | 按下 |
|---|---|---|
| `pressed` | `false` | `true` |
| `x` | `-1` | 像素列 [0, SCREEN_WIDTH − 1] |
| `y` | `-1` | 像素行 [0, SCREEN_HEIGHT − 1] |

该函数是**非阻塞**的，并且**可以在主循环中以任意频率安全调用**。它在每次调用时执行一次同步硬件事务（无缓存）。

---

## 开发板与实现对应矩阵

| 开发板 | 控制器 | 总线 | 坐标策略 |
|---|---|---|---|
| `esp32_2432s028r` | XPT2046 | 位操作 SPI（专用） | 校准在 `touch.c` 内部处理 |
| `esp32_3248s035c` | GT911 | I2C | 驱动内部处理（自动检测 x/y 最大值，无需重新缩放） |
| `esp32_3248s035r` | XPT2046 | 共享硬件 SPI（与 ST7796 共用） | 通过 `TOUCH_CALIBRATION_X/Y_MIN/MAX` 线性校准 + 压力阈值 |
| `esp32s3_4827s043c` | GT911 | I2C | 驱动内部处理（自动检测 x/y 最大值，无需重新缩放） |
| `esp32s3_8048_touch_lcd_7` | GT911 | I2C | 重新缩放：`raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s043c` | GT911 | I2C | 重新缩放：`raw * SCREEN_W / touch_gt911_get_x_max()` |
| `esp32s3_8048s050c` | GT911 | I2C | 重新缩放：`raw * SCREEN_H / touch_gt911_get_y_max()` |

> **其他开发板**（`esp32s3_8048s070c`、`esp32s3_bzm_tft35_gt911`、`esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832`、`pibot_pendant_v1_0`）遵循相同的模式，并在模块树中归入 [`factory_hardware_drivers`](factory_app.md) 之下。

---

## 实现变体

### 变体 A — GT911 / I2C，直接透传

**开发板：** `esp32_3248s035c`、`esp32s3_4827s043c`

```mermaid
sequenceDiagram
    participant App as app_main
    participant TH as touch.c
    participant GT as touch_gt911（共享）
    participant HW as GT911 芯片（I2C）

    App->>TH: touch_init()
    TH->>GT: bus_i2c_init(port, sda, scl, freq)
    TH->>GT: touch_gt911_configure(&config)
    GT->>HW: I2C 探测 + 配置寄存器写入
    HW-->>GT: ACK
    GT-->>TH: ESP_OK

    loop 主循环轮询
        App->>TH: touch_read()
        TH->>GT: touch_gt911_read()
        GT->>HW: I2C 读取状态 + 坐标点寄存器
        HW-->>GT: 原始 x、y、按下状态
        GT-->>TH: touch_gt911_data_t
        TH-->>App: touch_point_t（x、y 已是屏幕像素）
    end
```

GT911 驱动在内部应用 `swap_xy`、`invert_x` 和 `invert_y` 标志（来源于 `hw_config.h`）。上报的坐标与面板的原生分辨率一致，因此无需后处理。

初始化时使用的 `touch_gt911_config_t`：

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
    .x_max         = 0,  // auto-detected from device registers
    .y_max         = 0,  // auto-detected from device registers
};
```

---

### 变体 B — GT911 / I2C，重新缩放的坐标

**开发板：** `esp32s3_8048_touch_lcd_7`、`esp32s3_8048s043c`、`esp32s3_8048s050c`

初始化与变体 A 完全相同。区别在于 `touch_read()`：

```c
// GT911 config registers report ~468x253 for an 800x480 physical panel.
// Rescale to actual SCREEN_WIDTH / SCREEN_HEIGHT at read time.
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

```mermaid
flowchart TD
    A["调用了 touch_read()"] --> B{s_initialized?}
    B -- 否 --> C["return\n{pressed=false, x=-1, y=-1}"]
    B -- 是 --> D["touch_gt911_read()"]
    D --> E{is_pressed?}
    E -- 否 --> C
    E -- 是 --> F["pt.x = data.x * SCREEN_WIDTH / get_x_max()\npt.y = data.y * SCREEN_HEIGHT / get_y_max()"]
    F --> G["return {pressed=true, x, y}"]
```

> **为什么需要重新缩放：** GT911 将其自身的最大分辨率存储在片上配置寄存器中。在这些面板上，编程值（约 468 / 约 253）与物理 RGB 面板分辨率（800 × 480）不匹配。`touch_gt911_get_x_max()` / `get_y_max()` 读回的是 IC 实际上报的值，因此无论配置值是多少，重新缩放始终准确。

---

### 变体 C — XPT2046 / 共享硬件 SPI

**开发板：** `esp32_3248s035r`

XPT2046 作为第二个 SPI 设备，添加在 ST7796 LCD 所使用的同一条 `TFT_HOST` 总线上。因此，必须在 `st7796_init()` 已经配置好总线**之后**再调用 `touch_init()`。

```mermaid
sequenceDiagram
    participant App as app_main
    participant ST as st7796_init() [最先调用]
    participant TH as touch.c
    participant SPI as ESP-IDF spi_master
    participant HW as XPT2046 芯片

    App->>ST: st7796_init() - 配置 TFT_HOST 总线
    App->>TH: touch_init()
    TH->>SPI: spi_bus_add_device(TFT_HOST, &dev_cfg, &s_spi_dev)
    SPI-->>TH: s_spi_dev 句柄

    loop 主循环轮询
        App->>TH: touch_read()
        TH->>SPI: read_reg12(CMD_Z1_READ)
        TH->>SPI: read_reg12(CMD_Z2_READ)
        TH->>TH: z = z1 + 4095 - z2
        alt z < TOUCH_PRESSURE_THRESHOLD
            TH-->>App: {pressed=false, x=-1, y=-1}
        else touched
            TH->>SPI: read_reg12(CMD_X_READ)
            TH->>SPI: read_reg12(CMD_Y_READ)
            TH->>TH: 应用 swap_xy / mirror_x / mirror_y 标志
            TH->>TH: calibrate(raw, cal_min, cal_max, screen_range)
            TH-->>App: {pressed=true, x, y}
        end
    end
```

#### XPT2046 原始读取协议（`read_reg12`）

每次 SPI 传输都是一次 3 字节的全双工交换。12 位 ADC 结果位于 16 位响应的高位部分：

```
TX: [ CMD ][ 0x00 ][ 0x00 ]
RX: [ --- ][ MSB  ][ LSB  ]
result = (MSB << 8 | LSB) >> 3   // 12-bit ADC value [0..4095]
```

使用的 XPT2046 命令字节：

| 常量 | 值 | 测量内容 |
|---|---|---|
| `CMD_X_READ` | `0xD0` | X 位置 |
| `CMD_Y_READ` | `0x90` | Y 位置 |
| `CMD_Z1_READ` | `0xB0` | 压力 Z1 |
| `CMD_Z2_READ` | `0xC0` | 压力 Z2 |

#### 压力检测

```c
int16_t z = z1 + 4095 - z2;
if (z < TOUCH_PRESSURE_THRESHOLD) { return; }  // TOUCH_PRESSURE_THRESHOLD = 300
```

这里使用的并不是 XPT2046 数据手册中的阻抗公式，但在实践中它能可靠地区分真实按压与面板噪声。

#### 线性校准（`calibrate`）

```c
static int16_t calibrate(int16_t raw, int16_t cal_min, int16_t cal_max, int16_t range)
{
    int32_t clamped = (raw > cal_min) ? (raw - cal_min) : 0;
    return (int16_t)(clamped * range / (cal_max - cal_min));
}
```

`TOUCH_CALIBRATION_X_MIN`、`TOUCH_CALIBRATION_X_MAX`、`TOUCH_CALIBRATION_Y_MIN`、`TOUCH_CALIBRATION_Y_MAX` 在每块开发板的 `hw_config.h` 中定义。

#### 轴变换顺序

在原始读取之后、校准之前应用：

```
1. TOUCH_SWAP_XY_FLAG  → swap raw_x ↔ raw_y
2. TOUCH_MIRROR_X_FLAG → raw_x = 4095 - raw_x
3. TOUCH_MIRROR_Y_FLAG → raw_y = 4095 - raw_y
4. calibrate() to pixel coordinates
```

---

### 变体 D — XPT2046 / 软件模拟 SPI

**开发板：** `esp32_2432s028r`

使用专用的 GPIO 软件模拟 SPI 总线（与显示总线相互独立）。引脚分配与校准常量位于 `hw_config.h` 中。其结构与变体 C 相当，只是没有 `spi_bus_add_device` 这一步。共享驱动参考请见 [`bsp_touch_controllers`](bsp_touch_controllers.md) → `touch_xpt2046`。

---

## 数据流：从触摸到工厂菜单

```mermaid
flowchart LR
    HW["Touch IC\n(GT911 / XPT2046)"] -->|I2C 或 SPI 轮询| TR["touch_read()\ntouch_point_t"]
    TR -->|按下 + x,y| THT["touch_hint_hit_test()\nfactory_input_dispatch"]
    THT -->|命中按钮索引| DB["dispatch_button()\nfactory_input_dispatch"]
    DB -->|MENU_UP / MENU_DOWN\n/ SELECT| MS["menu_move() / menu_select()\nfactory_menu_system"]
    MS --> EA["execute_selected_action()\nfactory_update_actions"]
```

`touch_hint_hit_test()` 将 `(x, y)` 坐标与 [`factory_graphics`](factory_graphics.md) 绘制（`draw_button_hint_at`）的屏幕按钮提示矩形进行比较。命中时，`dispatch_button()` 会触发与 [`factory_buttons`](factory_buttons.md) 中物理按键按下相同的代码路径。

---

## 初始化保护模式

所有实现都使用相同的保护惯用法，使 `touch_read()` 在 `touch_init()` 成功之前也能安全调用：

```c
static bool s_initialized = false;

void touch_init(void) {
    // ... hardware setup ...
    if (error) { return; }   // s_initialized stays false
    s_initialized = true;
}

touch_point_t touch_read(void) {
    touch_point_t pt = { .pressed = false, .x = -1, .y = -1 };
    if (!s_initialized) {
        return pt;
    }
    // ... hardware poll ...
}
```

这意味着即使触摸控制器初始化失败，工厂菜单仍可通过物理按键继续操作。

---

## 依赖项

| 依赖项 | 类型 | 使用的变体 |
|---|---|---|
| `touch_gt911` (`hardware/common/drivers/touch_gt911`) | 共享 BSP 驱动 | A, B |
| `bus_i2c` (`hardware/common/drivers/bus_i2c`) | 共享 BSP 驱动 | A, B |
| `ESP-IDF spi_master` | ESP-IDF 组件 | C, D |
| `hw_config.h` | 开发板本地头文件（引脚/校准常量） | 全部 |
| `factory_log.h` | 工厂日志宏 | 全部 |

有关完整的共享驱动 API，请参阅 [`bsp_touch_controllers`](bsp_touch_controllers.md) 和 [`bsp_bus_drivers`](bsp_bus_drivers.md)。

---

## 文件布局

```
boards/
├── esp32_2432s028r/Factory/main/
│   └── touch.h                     # touch_point_t; XPT2046 bit-banged SPI
├── esp32_3248s035c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32_3248s035r/Factory/main/
│   ├── touch.h                     # touch_point_t; XPT2046 shared HW SPI
│   └── touch.c                     # Variant C — XPT2046 shared SPI + calibration
├── esp32s3_4827s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant A — GT911 direct pass-through
├── esp32s3_8048_touch_lcd_7/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
├── esp32s3_8048s043c/Factory/main/
│   ├── touch.h                     # touch_point_t; GT911 I2C
│   └── touch.c                     # Variant B — GT911 rescaled
└── esp32s3_8048s050c/Factory/main/
    ├── touch.h                     # touch_point_t; GT911 I2C
    └── touch.c                     # Variant B — GT911 rescaled
```

## 相关模块

| 模块 | 关系 |
|---|---|
| [`factory_app`](factory_app.md) | 父模块 —— 组装所有 factory 硬件子模块 |
| [`factory_input_dispatch`](factory_input_dispatch.md) | 消费者 —— 调用 `touch_read()` 并把坐标映射为菜单事件 |
| [`factory_buttons`](factory_buttons.md) | 同级输入源 —— 物理 GPIO 按键，走相同的分发路径 |
| [`factory_encoder`](factory_encoder.md) | 同级输入源 —— 用于菜单导航的旋转编码器 |
| [`factory_lcd_drivers`](factory_lcd_drivers.md) | 在共享 SPI 的开发板（`esp32_3248s035r`）上必须最先初始化 |
| [`factory_graphics`](factory_graphics.md) | 渲染按钮提示区域，`touch_hint_hit_test()` 检查其坐标 |
| [`bsp_touch_controllers`](bsp_touch_controllers.md) | 提供共享的 `touch_gt911` 和 `touch_xpt2046` 硬件驱动 |
| [`bsp_bus_drivers`](bsp_bus_drivers.md) | 提供 GT911 变体所使用的 `bus_i2c_init()` |
