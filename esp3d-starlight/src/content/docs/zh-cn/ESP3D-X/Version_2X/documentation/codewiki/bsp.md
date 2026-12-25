---
title: "BSP — 板级支持包"
---

# BSP — 板级支持包

## 概述

BSP（Board Support Package，板级支持包）是 Pibot CNC 手持控制器固件的**硬件抽象层**。它在应用层（LVGL 界面、CNC 屏幕）与每个受支持开发板变体的物理硬件之间架起桥梁。每个开发板目标都有自己的 BSP 组件，实现统一一致的初始化约定（`board_init()`），使固件的其余部分与具体开发板无关。

BSP 负责：
- 显示控制器初始化与 LVGL 集成（刷新回调、节拍定时器、颜色交换）
- 触摸屏控制器初始化与 LVGL 输入设备连接
- 物理控制件：旋转编码器、按键、四档开关、电位器
- 背光（PWM）控制
- 蜂鸣器驱动与音调序列器
- IO 扩展芯片（通过 I²C 连接的 GPIO 扩展器）
- 多个外设共享的通信总线（I²C、软件 SPI）
- USB OTG 串口主机协议栈（虚拟串口适配器）
- 模拟传感器读取（ADC）
- 用于硬件控制的自定义 LVGL 事件 ID
- 屏幕快照捕获（在 LVGL 刷新期间将像素数据转储到文件）
- 活动管理器集成（首次触摸/输入时唤醒显示屏）

---

## 支持的开发板

| 开发板 | MCU | 显示屏 | 接口 | 触摸 IC | 额外输入 |
|---|---|---|---|---|---|
| `dlc32_max_lcd` | ESP32 | ST7796 | SPI | FT6336U (I²C) | — |
| `esp32_2432s028r` | ESP32 | ILI9341 | SPI | XPT2046 (SW SPI) | — |
| `esp32_3248s035c` | ESP32 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32_3248s035r` | ESP32 | ST7796 | SPI | XPT2046 (shared SPI) | — |
| `esp32s3_4827s043c` | ESP32-S3 | ILI9485 | RGB | GT911 (I²C) | — |
| `esp32s3_8048_touch_lcd_7` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | CH422G 扩展器 (SD-CS) |
| `esp32s3_8048s043c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s050c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_8048s070c` | ESP32-S3 | ST7262 | RGB | GT911 (I²C) | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 (I²C) | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 | GT911 (I²C) | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 | FT5x06 (I²C) | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | 无屏幕（仅 WiFi+SD） |
| `pibot_pendant_v1_0` | ESP32-S3 | ILI9341 | SPI | XPT2046 (SW SPI) | 编码器、按键、开关、电位器、蜂鸣器 |

---

## 架构概述

```mermaid
graph TD
    APP["应用层\n（LVGL UI / CNC 界面）"]

    subgraph BSP["BSP - 板级支持包"]
        BI["board_init()"]
        LVGL_INT["LVGL 集成\n（flush_cb / tick / indev）"]
        CE["控制事件\n（自定义 LVGL 事件 ID）"]
        AM["活动管理器\n（显示屏唤醒）"]

        subgraph DISP["显示驱动"]
            SPI_D["SPI：ILI9341 / ST7796"]
            I80_D["I80：RM68120 / ST7796-i80"]
            RGB_D["RGB：ILI9485 / ST7262 / EK9716"]
        end

        subgraph TOUCH["触摸控制器"]
            T1["GT911（I²C）"]
            T2["FT5x06 / FT6336U（I²C）"]
            T3["XPT2046 (SPI)"]
        end

        subgraph PHY["物理输入 (pibot)"]
            ENC["旋转编码器 (PCNT)"]
            BTN["按键 (GPIO)"]
            SW["4 位开关"]
            POT["电位器 (ADC)"]
        end

        subgraph BUS["总线"]
            I2C["I²C 总线"]
            SWSPI["软件 SPI 总线"]
        end

        subgraph IO["IO 扩展器"]
            CH422G_C["CH422G (I²C)"]
            TCA9554_C["TCA9554 (I²C)"]
        end

        BUZZER["蜂鸣器 / 音调序列器"]
        USB_S["USB 串口主机\n（CH9102 / PL2303 / STM32）"]
        SENSOR["模拟传感器（ADC）"]
        SNAP["快照（像素转储）"]
        BL["背光（PWM）"]
    end

    APP -- "get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()" --> BSP
    BI --> BL
    BI --> DISP
    BI --> TOUCH
    BI --> PHY
    BI --> LVGL_INT
    BI --> CE
    BI --> AM
    TOUCH --> BUS
    IO --> BUS
    LVGL_INT --> SNAP
```

---

## 初始化顺序

每个 `board_init()` 都按以下顺序执行，其中可选步骤由 CMake 特性标志控制：

```mermaid
sequenceDiagram
    participant APP as 应用程序
    participant BI as board_init()
    participant BL as 背光
    participant DISP as 显示驱动
    participant TOUCH as 触摸控制器
    participant PHY as 物理输入
    participant LVGL as LVGL

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>BL: backlight_configure() → set(0%)
    BI->>DISP: [spi/i80/rgb]_configure()
    BI->>TOUCH: bus_i2c_init() / bus_sw_spi_init()
    BI->>TOUCH: touch_xxx_configure()
    BI->>PHY: phy_encoder / phy_buttons / phy_switch / phy_potentiometer
    note over PHY: 仅 pibot_pendant_v1_0
    BI->>LVGL: lv_init() + lv_display_create()
    BI->>LVGL: 注册 flush_cb / 节拍定时器 / indev
    BI->>LVGL: control_events_init()
    BI->>BL: backlight_set(default %)
    BI-->>APP: ESP_OK
```

---

## 显示接口架构

目前使用了三种不同的显示总线类型，每种类型采用不同的 LVGL 刷新（flush）策略：

### SPI 显示屏（ESP32 开发板）

开发板：`dlc32_max_lcd`、`esp32_2432s028r`、`esp32_3248s035c`、`esp32_3248s035r`、`esp32s3_bzm_tft35_gt911`、`pibot_pendant_v1_0`

SPI 传输**通过 DMA 异步进行**。`notify_lvgl_flush_ready` 被注册为面板 IO 的 `on_color_trans_done` 回调，并在 SPI 中断中触发，以通知 LVGL 帧缓冲区已释放。

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb
    participant LCD_PANEL as esp_lcd 面板（SPI）

    LVGL->>flush_cb: lvgl_flush_cb(area, px_map)
    flush_cb-->>flush_cb: 可选的快照采集
    flush_cb-->>flush_cb: 可选的 RGB565 字节交换
    flush_cb->>LCD_PANEL: esp_lcd_panel_draw_bitmap()
    Note over LCD_PANEL: DMA 传输（异步）
    LCD_PANEL-->>flush_cb: on_color_trans_done 中断服务程序
    flush_cb->>LVGL: lv_display_flush_ready()
```

### Intel 8080（I80）显示屏（ESP32-S3）

开发板：`esp32s3_hmi43v3`（RM68120）、`esp32s3_zx3d50ce02s_usrc_4832`（ST7796-i80）

使用 ESP-IDF 的 I80 并口总线驱动。这里注册的是专用的 `i80_flush_ready_cb`，而不是 SPI 传输完成回调。刷新在通知 LVGL 之前已同步完成。面板专用 API 请参阅 [display_drivers_i80.md](display_drivers_i80.md)。

### RGB 并口显示屏（ESP32-S3）

开发板：`esp32s3_4827s043c`、`esp32s3_8048_touch_lcd_7`、`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c`

RGB 面板从共享帧缓冲区持续输出数据。通过使用两个二值信号量，将 LVGL 的刷新与面板的 VSYNC 信号同步，从而防止画面撕裂：

```mermaid
sequenceDiagram
    participant LVGL
    participant flush_cb as lvgl_flush_cb
    participant VSYNC_ISR as disp_on_vsync_event（ISR）
    participant RGB as RGB 面板 DMA

    LVGL->>flush_cb: 渲染完成 → 调用 flush_cb
    flush_cb-->>flush_cb: 快照 / 字节交换
    flush_cb->>flush_cb: xSemaphoreGive(sem_gui_ready)
    VSYNC_ISR->>VSYNC_ISR: 面板 VSYNC 脉冲触发
    VSYNC_ISR->>VSYNC_ISR: xSemaphoreTake(sem_gui_ready)
    VSYNC_ISR->>flush_cb: xSemaphoreGive(sem_vsync_end)
    flush_cb->>flush_cb: xSemaphoreTake(sem_vsync_end) 解除阻塞
    flush_cb->>RGB: esp_lcd_panel_draw_bitmap()
    flush_cb->>LVGL: lv_display_flush_ready()
```

> **RGB 与 SD 卡冲突（`ESP3D_PATCH_FS_ACCESS_RELEASE`）：** 在 SPI 数据引脚与 RGB 像素时钟路径重叠的开发板上，当 RGB 面板全速运行时访问 SD 卡会导致花屏或数据损坏。BSP 提供了 `bsp_accessFs()` 和 `bsp_releaseFs()`，用于在 SD 操作期间临时降低像素时钟频率（`DISPLAY_PATCH_FS_FREQ_HZ`）。参见 [display_drivers_rgb.md](display_drivers_rgb.md)。

---

## 触摸唤醒模式

所有触摸 `touch_read_cb` 实现都遵循同一套活动管理器唤醒协议：**屏幕空闲后的第一次按下事件会被静默消耗** —— 它会唤醒屏幕，但不会转发给 LVGL，从而避免唤醒时误触发界面操作。

```mermaid
stateDiagram-v2
    [*] --> Released
    Released --> FirstPress: touch_data.is_pressed\n（屏幕处于空闲状态）
    FirstPress --> WakeUpConsumed: activity_process_event() == false\n（处于休眠状态）
    FirstPress --> NormalPress: activity_process_event() == true\n（已处于活动状态）
    WakeUpConsumed --> Released: 手指抬起\n（事件被屏蔽，未传给 LVGL）
    NormalPress --> Released: 手指抬起\n（事件已转发给 LVGL）
    Released --> NormalPress: touch_data.is_pressed\n（屏幕已处于活动状态）
```

---

## 屏幕快照功能

启用 `ESP3D_SNAPSHOT_FEATURE` 后，`lvgl_flush_cb` 会在每次刷新时拦截像素缓冲区，并以 120 字节为单位将其写入文件。`snapshot_state_t` 结构用于协调 LVGL 任务（写入方）与任何发起快照的任务之间的访问：

```c
typedef struct {
    FILE*             file;              // Open output file
    volatile bool     error;            // Write error flag
    uint32_t          expected_pixels;  // Full-frame pixel count
    volatile uint32_t captured_pixels;  // Pixels flushed so far
    SemaphoreHandle_t mutex;            // Guards concurrent flush access
    volatile bool     initialized;      // Snapshot system ready
    volatile bool     ongoing;          // Capture in progress
} snapshot_state_t;
```

当 `captured_pixels >= expected_pixels` 时，快照即被视为完成。

---

## 子模块文档

| 子模块 | 描述 | 文件 |
|---|---|---|
| **开发板初始化** | 各开发板的 `board_init()`、LVGL 缓冲区分配、刷新策略 | [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) |
| **控制事件** | 为开关和电位器注册自定义 LVGL 事件码 | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |
| **SPI 显示驱动** | ILI9341 与 ST7796 SPI 面板驱动 + PWM 背光控制器 | [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) |
| **Intel 8080 显示驱动** | RM68120 与 ST7796-i80 并行总线面板驱动 | [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) |
| **RGB 显示驱动** | ILI9485、ST7262、EK9716 RGB 并行面板配置 | [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) |
| **触摸控制器** | GT911、FT5x06、FT6336U、XPT2046 触摸 IC 驱动 | [bsp_touch_controllers.md](bsp_touch_controllers.md) |
| **IO 扩展器** | CH422G 与 TCA9554 I²C GPIO 扩展器 | [bsp_io_expanders.md](bsp_io_expanders.md) |
| **总线驱动** | 共享 I²C 总线与软件（位模拟）SPI 总线驱动 | [bsp_bus_drivers.md](bsp_bus_drivers.md) |
| **物理输入** | 旋转编码器（PCNT）、按键、四档开关、电位器 | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **USB 串口主机** | USB OTG 主机协议栈以及 CH9102 / PL2303 / STM32 VCP 实现 | [bsp_usb_serial.md](bsp_usb_serial.md) |
| **蜂鸣器** | PWM 蜂鸣器驱动与 FreeRTOS 音调序列任务 | [bsp_buzzer.md](bsp_buzzer.md) |
| **模拟传感器** | 基于 ADC 的模拟传感器驱动 | [bsp_sensor_analog.md](bsp_sensor_analog.md) |

---

## 与其他模块的关系

- **[UI 框架](ui_core.md)**（`ESP3DXUi` / `tft_ui_task`）：在 `board_init()` 完成后调用 `get_lvgl_display()`、`get_lvgl_lock()` 和 `get_touch_indev()`，以在 Core 1 上驱动 LVGL 事件循环。
- **[核心平台](esp3d_core.md)**（`esp3d_lvgl.cpp`）：使用 `lv_timer_pause_all()` / `lv_timer_resume_all()`，并集成了快照 deinit 钩子。
- **[文件系统](filesystem.md)**（`ESP3DFlash`、`ESP3DSd`）：在存在像素时钟 / SPI 总线争用的开发板上（RGB 显示屏 + SD 卡）调用 `bsp_accessFs()` / `bsp_releaseFs()`。
- **[声音模块](buzzer.md)**（`main/modules/buzzer/esp3d_sound.h`）：应用层的 `ESP3DSound`（`esp3d_sound`）通过其音调后端驱动 `hardware/common/drivers/buzzer/` 中的 BSP 蜂鸣器驱动。
- **[活动管理器](esp3d_core.md)**：由 `board_init()` 初始化，并在每次触摸或物理输入事件时被查询，用于管理屏幕的空闲/唤醒状态。
