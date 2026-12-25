---
title: "BSP 开发板初始化"
---

# BSP 开发板初始化

## 概述

**BSP 开发板初始化**模块是 ESP3D 手持控制器固件中所有受支持开发板的硬件抽象入口。每块开发板都自带 `board_init.c`，实现一套通用的 C 接口（`board_init.h`），应用程序在启动时通过 `ESP3DX::begin()` 调用一次。

该模块负责：
- 为显示面板上电并进行配置（SPI / I80 / RGB 并行）
- 建立 LVGL 绘制缓冲区、刷新流水线以及节拍定时器
- 向 LVGL 注册触摸、按键、编码器、开关和电位器等输入设备
- 初始化活动管理器（屏幕唤醒/休眠仲裁）
- 委托 `control_events_init()` 注册开发板专用的 LVGL 自定义事件

没有显示屏的开发板（例如 `fysetc_wifi_pro`）会实现一个最小化的桩函数，但同样满足该接口。

---

## 支持的开发板

| 开发板 ID | 显示屏 | 总线 | 触摸 IC | 其他输入 |
|---|---|---|---|---|
| `esp32s3_8048s070c` | EK9716 800×480 | RGB 并行 | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ST7796 480×320 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | RM68120 800×480 | I80 | FT5x06 | TCA9554 I/O 扩展器 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ST7796 480×320 | I80 | FT5x06 | — |
| `fysetc_wifi_pro` | *（无）* | — | — | — |
| `pibot_pendant_v1_0` | ILI9341 320×240 | SPI | FT6336U | 按键、编码器、4 位开关、电位器、蜂鸣器 |

---

## 架构概述

```mermaid
graph TD
    APP["app_main / ESP3DX::begin()"]
    BI["board_init()"]
    AM["activity_manager_init()"]
    BL["backlight_configure() + set(0)"]
    DISP["显示面板配置\n(SPI / I80 / RGB)"]
    TC["init_touch_controller()"]
    LVGL["init_lvgl()"]
    CE["control_events_init()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)"]

    APP --> BI
    BI --> AM
    BI --> BL
    BI --> DISP
    BI --> TC
    BI --> LVGL
    LVGL --> CE
    BI --> BL_ON

    subgraph "init_lvgl()"
        LVI["lv_init()"]
        LVD["lv_display_create()"]
        LVB["分配绘制缓冲区\nDMA / SPIRAM"]
        LVF["lv_display_set_flush_cb()"]
        LVT["esp_timer_create(increase_lvgl_tick)"]
        LVR["lv_indev_create() × N"]

        LVI --> LVD --> LVB --> LVF --> LVT --> LVR
    end
```

---

## 初始化流程

```mermaid
sequenceDiagram
    participant App as 应用程序
    participant BI as board_init()
    participant AM as ActivityManager
    participant Panel as 显示面板
    participant Touch as 触摸 IC
    participant LVGL as LVGL

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK
    BI->>Panel: 配置（SPI/I80/RGB）
    Panel-->>BI: ESP_OK + 面板句柄
    BI->>Touch: init_touch_controller()
    Touch-->>BI: ESP_OK
    BI->>LVGL: init_lvgl()
    LVGL->>LVGL: lv_init()
    LVGL->>LVGL: lv_display_create()
    LVGL->>LVGL: heap_caps_malloc(draw buf)
    LVGL->>LVGL: 注册 flush_cb / 滴答定时器
    LVGL->>LVGL: 为每个设备调用 lv_indev_create()
    LVGL-->>BI: ESP_OK
    BI->>Panel: backlight_set(DEFAULT)
    BI-->>App: ESP_OK
```

---

## 显示刷新管线的不同变体

每块开发板的 `lvgl_flush_cb()` 都会依据显示总线类型，采用三种同步策略之一，把已渲染的像素区域推送到面板：

```mermaid
graph LR
    LVGL["LVGL 渲染引擎"]

    subgraph "SPI (ILI9341 / ST7796)"
        SPI_CB["lvgl_flush_cb()"]
        SPI_DMA["esp_lcd_panel_draw_bitmap()"]
        SPI_DONE["notify_lvgl_flush_ready()\n(on_color_trans_done ISR)"]
        SPI_CB --> SPI_DMA --> SPI_DONE
    end

    subgraph "I80 (RM68120 / ST7796-I80)"
        I80_CB["lvgl_flush_cb()"]
        I80_DMA["esp_lcd_panel_draw_bitmap()"]
        I80_ISR["i80_flush_ready_cb()\n(I80 bus done ISR)"]
        I80_CB --> I80_DMA --> I80_ISR
    end

    subgraph "RGB parallel (EK9716)"
        RGB_CB["lvgl_flush_cb()"]
        RGB_SEM1["xSemaphoreGive(sem_gui_ready)"]
        RGB_SEM2["xSemaphoreTake(sem_vsync_end)"]
        RGB_DMA["esp_lcd_panel_draw_bitmap()"]
        RGB_VSYNC["disp_on_vsync_event()\n(VSYNC ISR)"]
        RGB_CB --> RGB_SEM1
        RGB_VSYNC --> RGB_SEM2
        RGB_SEM1 --> RGB_SEM2 --> RGB_DMA
    end

    LVGL --> SPI_CB
    LVGL --> I80_CB
    LVGL --> RGB_CB
```

---

## 组件交互图

```mermaid
graph TD
    BSP["bsp_board_initialization\n(board_init.c)"]

    BSP -->|"配置"| DISP_DRV["显示驱动\n(SPI / I80 / RGB)"]
    BSP -->|"配置"| TOUCH_DRV["触摸控制器\n(GT911 / FT5x06 / FT6336U)"]
    BSP -->|"配置"| PHY_IN["物理输入\n(按键 / 编码器 / 开关 / 电位器)"]
    BSP -->|"馈送"| LVGL_INT["LVGL 集成\n(显示 + indev 注册)"]
    BSP -->|"初始化"| ACT_MGR["活动管理器\n(唤醒/睡眠仲裁)"]
    BSP -->|"委派"| CE["控制事件\n（开发板特定的 LVGL 事件）"]
    BSP -->|"使用"| BUS_DRV["总线驱动\n（I2C / SPI）"]
    BSP -->|"使用"| IO_EXP["IO 扩展器\n（hmi43v3 上的 TCA9554）"]
    BSP -->|"使用（PiBot）"| BUZZ["蜂鸣器"]

    LVGL_INT -->|"运行于"| LVGL_CORE["LVGL（核心 1）"]
    DISP_DRV -->|"面板句柄 →"| LVGL_INT
    TOUCH_DRV -->|"触摸数据 →"| LVGL_INT
    PHY_IN -->|"输入事件 →"| LVGL_INT
```

---

## 子模块文档

`bsp_board_initialization` 模块进一步拆分为四个子模块文件进行说明。每个文件都是自包含的，聚焦于各开发板变体共用（或专用）的一个功能领域。

| 子模块文件 | 范围 | 覆盖的开发板 |
|---|---|---|
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | `init_lvgl()`、`increase_lvgl_tick()`、绘制缓冲区分配（DMA 与 SPIRAM）、LVGL 显示/输入设备注册、访问函数（`get_lvgl_display`、`get_lvgl_lock`、`get_touch_indev`） | 所有带显示的开发板 |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | 按总线类型划分的 `lvgl_flush_cb()`、`notify_lvgl_flush_ready`（SPI）、`i80_flush_ready_cb`（I80）、`disp_on_vsync_event` + 双信号量同步（RGB）、`bsp_accessFs` / `bsp_releaseFs` 像素时钟补丁 | 所有带显示的开发板 |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | `init_touch_controller()`、`touch_read_cb()` 唤醒状态机（状态转换检测、唤醒用已消费标志）、GT911 原生坐标到面板坐标的映射 | 所有带触摸的开发板 |
| [bsp_board_initialization_inputs.md](bsp_board_initialization_inputs.md) | `button_read_cb()`（3 按键、逐按键唤醒、`LV_EVENT_PRESSED/RELEASED`）、`encoder_read_cb()`（自适应速度、±1 步进归一化）、`switch_read_cb()`（4 档位置、无效状态防护）、`potentiometer_read_cb()`（ADC→0–100 映射、自适应阈值、不活动超时） | 仅 `pibot_pendant_v1_0` |

---

## 无显示开发板 — fysetc_wifi_pro

`fysetc_wifi_pro` 开发板没有显示屏、没有触摸面板，也没有硬件控制按键。它的 `board_init()` 只是一个最小化的桩函数：

```c
esp_err_t board_init(void)
{
    esp3d_log("Initializing %s %s", BOARD_NAME_STR, BOARD_VERSION_STR);
    esp3d_log("Headless WiFi+SD board — no display, no touch, no hardware controls");
    return ESP_OK;
}
```

这块开发板仅充当网络与 SD 网关；所有 UI 都运行在由 [Network, Web Services & Discovery](Network_and_Web_Services.md) 层提供的 WebUI 之上。

---

## 与其他模块的关系

| 相关模块 | 关系 |
|---|---|
| [BSP Control Events](bsp_control_events.md) | `control_events_init()` 在 `board_init()` 末尾被调用，用于注册开发板专用的 LVGL 自定义事件和输入设备组绑定 |
| [Display Drivers — SPI](display_drivers_spi.md) | `board_init` 调用 `ili9341_spi_configure()` / `st7796_spi_configure()`，以获取 `init_lvgl()` 中使用的屏幕面板和 IO 句柄 |
| [Display Drivers — I80](display_drivers_i80.md) | `board_init` 调用 `disp_rm68120_configure()` / `disp_st7796_i80_configure()`，并传入 `i80_flush_ready_cb` 中断服务程序 |
| [Display Drivers — RGB](display_drivers_rgb.md) | `board_init` 调用 `disp_ek9716_configure()`，并通过 `esp_lcd_rgb_panel_register_event_callbacks()` 注册 `disp_on_vsync_event` |
| [Touch Controllers](touch_controllers.md) | `init_touch_controller()` 委托给 `touch_gt911_configure()`、`touch_ft5x06_configure()` 或 `touch_ft6336u_configure()` |
| [IO Expanders](io_expanders.md) | `esp32s3_hmi43v3` 在屏幕或触摸初始化之前调用 `io_tca9554_configure()`，以控制共享的 I2C 总线 |
| [Bus Drivers](bus_drivers.md) | 所有触摸驱动共用一条 I2C 总线，该总线由 `init_touch_controller()` 中的 `bus_i2c_init()` 初始化 |
| [Physical Inputs](physical_inputs.md) | PiBot 手持控制器在 `board_init()` 中配置 `phy_buttons`、`phy_encoder`、`phy_switch`、`phy_potentiometer` |
| [Buzzer](buzzer.md) | PiBot 手持控制器在 `board_init()` 中调用 `buzzer_configure()` |
| [UI Framework — display_core](ui_core.md) | LVGL 任务（`tft_ui_task`）获取 `get_lvgl_display()` / `get_lvgl_lock()` 返回的显示句柄和锁 |
| [Core Platform — activity_manager](esp3d_activity_manager.md) | `activity_manager_init()` 是每个 `board_init()` 中的第一个调用；`activity_process_event()` 用于每个输入读取回调中 |

---

## 关键编译期功能标志

| 标志 | 作用 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 保护所有显示和 LVGL 初始化；没有它，`board_init()` 只调用 `activity_manager_init()` |
| `ESP3D_TOUCH_FEATURE` | 启用 `init_touch_controller()`，并在 LVGL 中注册 `touch_indev` |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 启用 `backlight_configure()`，以及在显示初始化前后将亮度设为 0 / 恢复默认值的处理 |
| `ESP3D_SNAPSHOT_FEATURE` | 在 `lvgl_flush_cb` 中启用像素捕获并保存到文件（截图到 SD 卡） |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 启用 `bsp_accessFs()` / `bsp_releaseFs()`，在访问 SD 卡期间限制 RGB 像素时钟 |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | 启用 `button_read_cb()` 和 `button_indev`（仅 PiBot） |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 启用 `encoder_read_cb()` 和 `encoder_indev`（仅 PiBot） |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 启用 `switch_read_cb()` 和 `switch_indev`（仅 PiBot） |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 启用 `potentiometer_read_cb()` 和 `potentiometer_indev`（仅 PiBot） |
| `ESP3D_BUZZER_FEATURE` | 启用 `buzzer_configure()`（仅 PiBot） |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 分配第二个绘制缓冲区，以减少 SPI/I80 开发板上的画面撕裂 |
