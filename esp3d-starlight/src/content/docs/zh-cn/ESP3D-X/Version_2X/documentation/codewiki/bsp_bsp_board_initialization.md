---
title: "BSP 开发板初始化模块"
---

# BSP 开发板初始化模块

## 概述

`bsp_bsp_board_initialization` 模块是 ESP32/ESP32-S3 手持控制器固件中第二梯队受支持开发板的**开发板专用硬件初始化层**。本模块中的每个开发板变体都提供了一个具体的 `board_init.c` 实现，用于按正确的顺序启动其特有的显示控制器、触摸控制器、物理输入组合以及 LVGL 框架。

本模块是更广义的 [`bsp`](bsp.md) 模块的子模块，作为底层硬件驱动与基于 LVGL 的 UI 系统之间最低层的集成点运行。它负责管理 **LVGL 节拍定时器**、**显示刷新流水线**、**输入设备注册**，以及面向 RGB 面板开发板的**可选文件系统访问 PCLK 补丁**。

---

## 覆盖的开发板

| 开发板 | SoC | 显示屏 | 总线 | 触摸 | 额外输入 |
|---|---|---|---|---|---|
| `esp32s3_8048s070c` | ESP32-S3 | EK9716 | RGB 并行 | GT911 | — |
| `esp32s3_bzm_tft35_gt911` | ESP32-S3 | ST7796 | SPI | GT911 | — |
| `esp32s3_hmi43v3` | ESP32-S3 | RM68120 | Intel 8080 (i80) | FT5x06 | TCA9554 IO 扩展器 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ESP32-S3 | ST7796 | Intel 8080 (i80) | FT5x06 | — |
| `fysetc_wifi_pro` | ESP32-S3 | — | — | — | 无显示 WiFi+SD |
| `pibot_pendant_v1_0` | ESP32 | ILI9341 | SPI | FT6336U | 按键、编码器、4 位开关、电位器、蜂鸣器 |

---

## 架构

### 模块在 BSP 层级中的位置

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp（父模块）"]
    THIS["bsp_bsp_board_initialization\n（本模块）"]
    CTRL["bsp_bsp_control_events"]
    DISP_SPI["bsp_display_drivers_spi"]
    DISP_I80["bsp_display_drivers_i80"]
    DISP_RGB["bsp_display_drivers_rgb"]
    TOUCH["bsp_touch_controllers"]
    IO_EXP["bsp_io_expanders"]
    BUS["bsp_bus_drivers"]
    PHY["bsp_physical_inputs"]
    BUZZ["bsp_buzzer"]

    HAL --> BSP
    BSP --> THIS
    BSP --> CTRL
    BSP --> DISP_SPI
    BSP --> DISP_I80
    BSP --> DISP_RGB
    BSP --> TOUCH
    BSP --> IO_EXP
    BSP --> BUS
    BSP --> PHY
    BSP --> BUZZ

    THIS --> CTRL
    THIS --> DISP_SPI
    THIS --> DISP_I80
    THIS --> DISP_RGB
    THIS --> TOUCH
    THIS --> IO_EXP
    THIS --> BUS
    THIS --> PHY
    THIS --> BUZZ
```

### 它在固件中的位置

```mermaid
graph LR
    MAIN["main.cpp\napp_main()"]
    CORE["核心平台\nESP3DX::begin()"]
    BOARD["board_init()\n（本模块）"]
    LVGL["LVGL 框架\ntft_ui_task - 核心 1"]
    UI["UI 框架\nUIManager / 界面"]
    HW["硬件驱动\ndisplay / 触摸 / 输入"]

    MAIN --> CORE
    CORE --> BOARD
    BOARD --> HW
    BOARD --> LVGL
    LVGL --> UI

    style BOARD fill:#f0ad4e,color:#000
```

`board_init()` 在系统启动流程的早期被调用。它必须在 `tft_ui_task` 开始在核心 1 上运行 LVGL 之前完成。此后所有 LVGL 调用都必须由 `get_lvgl_lock()` 返回的 `lvgl_api_lock` 互斥锁保护。

---

## 各开发板的组件关系

```mermaid
graph TD
    subgraph rgb ["esp32s3_8048s070c - RGB 面板"]
        B1_INIT["board_init()"]
        B1_EK["disp_ek9716_configure()"]
        B1_I2C["bus_i2c_init()"]
        B1_GT["touch_gt911_configure()"]
        B1_LVGL["init_lvgl()"]
        B1_VSYNC["disp_on_vsync_event() - VSYNC 中断服务程序"]
        B1_FLUSH["lvgl_flush_cb()"]
        B1_FS["bsp_accessFs() / bsp_releaseFs()"]

        B1_INIT --> B1_EK
        B1_INIT --> B1_I2C --> B1_GT
        B1_INIT --> B1_LVGL --> B1_FLUSH
        B1_VSYNC -.->|VSYNC 信号量| B1_FLUSH
        B1_FS -.->|限制 PCLK| B1_EK
    end

    subgraph spi_bzm ["esp32s3_bzm_tft35_gt911 - SPI 面板"]
        B2_INIT["board_init()"]
        B2_ST["st7796_spi_configure()"]
        B2_GT2["touch_gt911_configure()"]
        B2_LVGL2["init_lvgl()"]
        B2_CB["notify_lvgl_flush_ready() - DMA 中断服务程序"]
        B2_FLUSH2["lvgl_flush_cb()"]

        B2_INIT --> B2_ST
        B2_INIT --> B2_GT2
        B2_INIT --> B2_LVGL2 --> B2_FLUSH2
        B2_CB -.->|DMA 完成| B2_LVGL2
    end

    subgraph i80_hmi ["esp32s3_hmi43v3 - i80 面板 + IO 扩展器"]
        B3_INIT["board_init()"]
        B3_I2C["bus_i2c_init()"]
        B3_TCA["io_tca9554_configure()"]
        B3_RM["disp_rm68120_configure()"]
        B3_FT["touch_ft5x06_configure()"]
        B3_LVGL3["init_lvgl()"]
        B3_CB3["i80_flush_ready_cb() - i80 中断服务程序"]
        B3_FLUSH3["lvgl_flush_cb()"]

        B3_INIT --> B3_I2C --> B3_TCA --> B3_RM
        B3_INIT --> B3_FT
        B3_INIT --> B3_LVGL3 --> B3_FLUSH3
        B3_CB3 -.->|传输完成| B3_LVGL3
    end

    subgraph pibot ["pibot_pendant_v1_0 - SPI + 完整物理输入"]
        P_INIT["board_init()"]
        P_ILI["ili9341_spi_configure()"]
        P_FT6["touch_ft6336u_configure()"]
        P_BTN["phy_buttons_configure()"]
        P_ENC["phy_encoder_configure()"]
        P_SW["phy_switch_configure()"]
        P_POT["phy_potentiometer_configure()"]
        P_BUZ["buzzer_configure()"]
        P_LVGL["init_lvgl()"]
        P_DONE["notify_lvgl_flush_ready() - DMA 中断服务程序"]

        P_INIT --> P_ILI
        P_INIT --> P_FT6
        P_INIT --> P_BTN
        P_INIT --> P_ENC
        P_INIT --> P_SW
        P_INIT --> P_POT
        P_INIT --> P_BUZ
        P_INIT --> P_LVGL
        P_DONE -.->|DMA 完成| P_LVGL
    end
```

---

## 初始化流程

### `board_init()` — 通用序列

```mermaid
flowchart TD
    START(["调用 board_init()"])
    ACT["activity_manager_init()"]
    BL_OFF["backlight_set(0)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    IO_EXP["init_io_expander()\n仅 hmi43v3"]
    DISP["显示驱动配置\n板级特定"]
    TOUCH_INIT["init_touch_controller()\nif ESP3D_TOUCH_FEATURE"]
    PHYS["物理输入初始化\n仅 pibot：按钮 / 编码器 / 开关 / 电位器 / 蜂鸣器"]
    LVGL_INIT["init_lvgl()"]
    BL_ON["backlight_set(DEFAULT_LEVEL)\nif ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    CTRL["control_events_init()"]
    DONE(["board_init() → ESP_OK"])

    START --> ACT --> BL_OFF --> IO_EXP --> DISP --> TOUCH_INIT --> PHYS --> LVGL_INIT --> BL_ON --> CTRL --> DONE

    style START fill:#27ae60,color:#fff
    style DONE fill:#27ae60,color:#fff
    style IO_EXP fill:#e8d5a3,color:#000
    style BL_OFF fill:#e8d5a3,color:#000
    style BL_ON fill:#e8d5a3,color:#000
    style PHYS fill:#e8d5a3,color:#000
```

> 带浅褐色背景的步骤取决于编译期功能开关（`ESP3D_BRIGHTNESS_CONTROL_FEATURE`、`ESP3D_TOUCH_FEATURE`、`ESP3D_HARDWARE_BUTTONS_FEATURE` 等）。`fysetc_wifi_pro` 会跳过所有显示和输入步骤——它的 `board_init()` 只记录无头（headless）状态并立即返回。

### `init_lvgl()` — 内部序列

```mermaid
flowchart TD
    START2(["调用 init_lvgl()"])
    LVINIT["lv_init()"]
    GET_HANDLE["Get panel/IO handle\nfrom display driver (board-specific getter)"]
    CREATE_DISP["lv_display_create(WIDTH, HEIGHT)"]
    ALLOC["heap_caps_malloc(draw_buf_size)\nSPIRAM for RGB - DMA for SPI and i80"]
    SET_BUF["lv_display_set_buffers(buf1, buf2, size)\nLV_DISPLAY_RENDER_MODE_PARTIAL"]
    SET_FMT["lv_display_set_color_format(LV_COLOR_FORMAT_RGB565)"]
    SET_FLUSH["lv_display_set_flush_cb(lvgl_flush_cb)"]
    TICK_TIMER["esp_timer_create() + esp_timer_start_periodic()\nincrease_lvgl_tick every LVGL_TICK_PERIOD_MS"]
    REG_CB["Register driver completion callback\nnotify_lvgl_flush_ready / i80_flush_ready_cb /\ndisp_on_vsync_event (board-specific)"]
    TOUCH_INDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\ntouch_read_cb - if ESP3D_TOUCH_FEATURE"]
    EXTRA_INDEV["Register extra indevs\nbutton / encoder / switch / potentiometer\npibot_pendant_v1_0 only"]
    DONE2(["init_lvgl() → ESP_OK"])

    START2 --> LVINIT --> GET_HANDLE --> CREATE_DISP --> ALLOC --> SET_BUF --> SET_FMT --> SET_FLUSH --> TICK_TIMER --> REG_CB --> TOUCH_INDEV --> EXTRA_INDEV --> DONE2

    style START2 fill:#2980b9,color:#fff
    style DONE2 fill:#2980b9,color:#fff
    style EXTRA_INDEV fill:#e8d5a3,color:#000
```

---

## 按总线类型划分的显示刷新流水线

每种总线类型都使用不同的机制来通知 LVGL：帧数据已被硬件消费完毕。

### SPI — ILI9341（pibot）与 ST7796-SPI（bzm_tft35）

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant DRV as SPI DMA
    participant ISR as notify_lvgl_flush_ready() [ISR]

    LVGL->>FLUSH: 渲染完成 → 调用 flush_cb
    FLUSH->>FLUSH: 快照像素捕获 [if ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [if DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap() - 异步 DMA
    Note over DRV,ISR: DMA 传输在后台运行
    DRV-->>ISR: on_color_trans_done 触发
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 调度下一次渲染
```

### Intel 8080 / i80 — RM68120（hmi43v3）与 ST7796-i80（zx3d50）

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant DRV as i80 总线
    participant ISR as i80_flush_ready_cb() [ISR]

    LVGL->>FLUSH: 渲染完成 → 调用 flush_cb
    FLUSH->>FLUSH: 快照像素捕获 [若 ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [若 DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    DRV-->>ISR: 传输完成 - 在配置阶段注册
    ISR->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 调度下一次渲染
```

### RGB 并行 — EK9716（8048s070c）— 借助 VSYNC 实现无撕裂

```mermaid
sequenceDiagram
    participant LVGL as LVGL（核心 1）
    participant FLUSH as lvgl_flush_cb()
    participant DRV as RGB 面板
    participant VSYNC as disp_on_vsync_event() [VSYNC 中断服务程序]

    Note over LVGL,VSYNC: 两个二值信号量：sem_gui_ready 和 sem_vsync_end

    LVGL->>FLUSH: 渲染完成 → 调用 flush_cb
    FLUSH->>FLUSH: 快照像素捕获 [若 ESP3D_SNAPSHOT_FEATURE]
    FLUSH->>FLUSH: lv_draw_sw_rgb565_swap() [若 DISPLAY_SWAP_COLOR_FLAG]
    FLUSH->>FLUSH: xSemaphoreGive(sem_gui_ready)
    FLUSH->>FLUSH: xSemaphoreTake(sem_vsync_end, portMAX_DELAY) - 阻塞
    Note over DRV,VSYNC: 硬件 VSYNC 中断触发
    DRV-->>VSYNC: on_vsync 回调
    VSYNC->>VSYNC: xSemaphoreTakeFromISR(sem_gui_ready)
    VSYNC->>VSYNC: xSemaphoreGiveFromISR(sem_vsync_end)
    FLUSH->>DRV: esp_lcd_panel_draw_bitmap()
    FLUSH->>LVGL: lv_display_flush_ready()
    LVGL->>LVGL: 调度下一次渲染
```

> **为什么要进行 VSYNC 同步？** RGB 屏幕会持续从 PSRAM 中的共享帧缓冲区扫描输出。若没有这种同步，写入新像素数据就会与正在进行的扫描输出发生竞争，从而产生可见的画面撕裂。两个信号量确保像素数据只在垂直消隐间隔期间写入。完整的 RGB 驱动模型请参阅 [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)。

---

## 触摸输入与唤醒处理

所有带触摸功能的开发板都在 `touch_read_cb()` 中实现了相同的**唤醒消费模式**。不活动超时之后的第一个触摸事件会唤醒屏幕，但**不会转发给界面**，从而防止误触发。

```mermaid
flowchart TD
    READ["读取触摸驱动\nGT911 / FT5x06 / FT6336U"]
    PRESSED{is_pressed?}

    FIRST{首次按下？\n不是 last_pressed_state}
    WAKE_CHK["activity_process_event()\n返回 false = 系统处于休眠"]
    CONSUME["touch_consumed_for_wakeup = true\n报告：STATE_RELEASED"]
    NORM_PRESS["touch_consumed_for_wakeup = false\n报告：在 x,y 处 STATE_PRESSED"]

    STILL_HELD{仍按住\n且未被消耗？}
    HOLD_PRESS["报告：STATE_PRESSED"]
    HOLD_REL["报告：STATE_RELEASED"]

    WAS_PRESS{之前\n是否已按下？}
    IGNORE_REL["清除已消耗标志\n忽略释放（唤醒周期）"]
    NORM_REL["activity_process_event()\n报告：STATE_RELEASED"]
    IDLE["报告：STATE_RELEASED"]

    READ --> PRESSED
    PRESSED -->|是| FIRST
    PRESSED -->|否| WAS_PRESS

    FIRST -->|是 - 发生转换| WAKE_CHK
    WAKE_CHK -->|之前处于休眠状态| CONSUME
    WAKE_CHK -->|之前处于活动状态| NORM_PRESS

    FIRST -->|否 - 仍处于按下状态| STILL_HELD
    STILL_HELD -->|未消耗| HOLD_PRESS
    STILL_HELD -->|已消耗| HOLD_REL

    WAS_PRESS -->|是 - 释放转换| IGNORE_REL
    IGNORE_REL -->|已被消耗| IGNORE_REL
    IGNORE_REL -->|之前为正常状态| NORM_REL
    WAS_PRESS -->|否| IDLE
```

`activity_process_event()` 函数由 `activity_manager` 组件提供。关于 `control_event_t` 结构和事件注册，请参阅 [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md)。

---

## 物理输入回调（仅 PiBot Pendant v1.0）

`pibot_pendant_v1_0` 开发板是输入接口最丰富的型号。除触摸之外，它还注册了五个 LVGL 输入设备，全部向当前活动的 LVGL 屏幕派发自定义事件。

### 输入设备映射

```mermaid
graph LR
    subgraph indevs ["LVGL 输入设备 - pibot_pendant_v1_0"]
        TD["touch_indev\nLV_INDEV_TYPE_POINTER\n定时器：10 毫秒轮询"]
        BD["button_indev\nLV_INDEV_TYPE_BUTTON\n3 个物理按键"]
        ED["encoder_indev\nLV_INDEV_TYPE_ENCODER\n基于 PCNT"]
        SD["switch_indev\nLV_INDEV_TYPE_BUTTON\n4 档旋转开关"]
        PD["potentiometer_indev\nLV_INDEV_TYPE_POINTER\nADC 12 位"]
    end

    FT6["FT6336U 驱动"] --> TD
    PHY_BTN["phy_buttons 驱动"] --> BD
    PHY_ENC["phy_encoder / PCNT"] --> ED
    PHY_SW["phy_switch 驱动"] --> SD
    PHY_POT["phy_potentiometer / ADC"] --> PD

    TD & BD & ED & SD & PD -->|活动屏幕上的自定义事件| SCR["lv_screen_active()"]
```

按键和开关事件携带 `control_event_t` 载荷，其中包含 `family_id`（BUTTONS / ENCODER / SWITCH / POTENTIOMETER）、`btn_id` 和 `steps`。编码器事件以 `LV_EVENT_KEY` 形式派发，使用 `LV_KEY_LEFT` / `LV_KEY_RIGHT`。电位器事件使用 `LV_EVENT_POTENTIOMETER_CHANGED`，其中 `steps` 为映射后的 0–100 数值。

### 编码器自适应速度逻辑

编码器回调实现了多级速率限制，既能防止 LVGL 事件泛滥，又能在快速旋转时保持响应：

```mermaid
flowchart TD
    ENC_READ["phy_encoder_read(&clicks)"]
    NO_CHG{"clicks == 0？"}
    SKIP["data->state = RELEASED - 返回"]
    WAKE2{"activity_process_event() 返回 false？"}
    CONSUME2["为唤醒而消费 - 返回"]
    INTERVAL["time_since_last = now − last_output_time"]
    SPEED{"time_since_last 阈值"}
    S1["≥ SLOW_MS\nmin_interval = 80 ms"]
    S2["≥ NORMAL_MS\nmin_interval = 40 ms"]
    S3["≥ FAST_MS\nmin_interval = 20 ms"]
    S4["very fast\nmin_interval = 10 ms"]
    GATE{"time_since_last ≥ min_interval？"}
    EMIT["Send LV_EVENT_KEY per click\nmax 5 events per call\nstep = ±1, key = LEFT or RIGHT"]

    ENC_READ --> NO_CHG
    NO_CHG -->|是| SKIP
    NO_CHG -->|否| WAKE2
    WAKE2 -->|休眠| CONSUME2
    WAKE2 -->|活动| INTERVAL --> SPEED
    SPEED --> S1 & S2 & S3 & S4 --> GATE
    GATE -->|为时过早| SKIP
    GATE -->|就绪| EMIT
```

### 电位器自适应阈值逻辑

电位器回调使用自适应阈值来区分用户的真实移动与 ADC 噪声，尤其是在一段时间没有活动之后：

```mermaid
flowchart TD
    POT_READ["phy_potentiometer_read(&adc)\nmapped = adc × 100 / 4095"]
    DELTA["delta = mapped − last_mapped_value"]
    INACT{距上次真实\n活动的时间 > INACTIVITY_THRESHOLD？}
    TH_WAKE["threshold = POT_WAKE_THRESHOLD_MAPPED\n较高值，可过滤空闲后的噪声"]
    DIR_CHG2{方向\n是否改变？}
    TH_DIR["threshold = 1\n方向反转时极其灵敏"]
    DESCEND{delta < 0?}
    TH_DESC["threshold = 2\n下降时更灵敏"]
    TH_NORM["threshold = 3\n上升时正常"]
    GATE2{"abs(delta) ≥ threshold?"}
    EMIT2["更新 last_activity_time\nactivity_process_event()\n发送 LV_EVENT_POTENTIOMETER_CHANGED\nsteps = mapped_value（0-100）"]
    IDLE2["data->state = RELEASED"]

    POT_READ --> DELTA --> INACT
    INACT -->|是| TH_WAKE
    INACT -->|否| DIR_CHG2
    DIR_CHG2 -->|是| TH_DIR
    DIR_CHG2 -->|否| DESCEND
    DESCEND -->|是| TH_DESC
    DESCEND -->|否| TH_NORM
    TH_WAKE & TH_DIR & TH_DESC & TH_NORM --> GATE2
    GATE2 -->|是| EMIT2
    GATE2 -->|否| IDLE2
```

---

## 文件系统访问 PCLK 补丁（RGB 开发板）

在使用 RGB 并行屏的开发板（`esp32s3_8048s070c` 及类似型号）上，显示像素时钟与用于访问 SD 卡的 SPI/SDIO 总线会争用 ESP32-S3 的 PSRAM 总线。并发访问会造成带宽争用，并可能导致数据损坏。

`bsp_accessFs()` / `bsp_releaseFs()` 这一对函数（在定义了 `ESP3D_PATCH_FS_ACCESS_RELEASE` 时编译进来）会在任何文件系统访问之前临时降低显示像素时钟，并在访问结束后恢复：

```mermaid
sequenceDiagram
    participant APP as ESP3DFlash / ESP3DSd
    participant BSP as board_init.c
    participant PANEL as RGB 面板驱动

    APP->>BSP: bsp_accessFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PATCH_FS_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
    Note over APP: SD 或 Flash 读写
    APP->>BSP: bsp_releaseFs()
    BSP->>PANEL: esp_lcd_rgb_panel_set_pclk(DISPLAY_PCLK_FREQ_HZ)
    BSP->>BSP: vTaskDelay(DISPLAY_PATCH_FS_DELAY_MS)
```

每次 PCLK 变更之后的延时用于让 RGB 面板稳定下来。这两个函数都会检查 `disp_panel` 句柄是否为 NULL，如果显示未初始化，则立即返回 `ESP_OK`。

关于 PSRAM 总线争用的完整分析，参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)（§ 串口 CNC + WiFi 远程 —— 内存碎片处置手册）。

---

## 截屏功能集成

所有具备显示能力的开发板在启用 `ESP3D_SNAPSHOT_FEATURE` 时，都会在 `lvgl_flush_cb()` 中有条件地包含像素捕获逻辑。捕获期间，flush 回调会：

1. 检查 `g_snapshot.ongoing`（由截屏触发器设置）。
2. 以**非阻塞**方式尝试获取 `g_snapshot.mutex`（`xSemaphoreTake(..., 0)`）。
3. 以 **120 字节分块**的方式将像素数据从 `px_map` 写入 `g_snapshot.file` —— 该尺寸适配 ESP32 受限的栈空间和已产生碎片的堆。
4. 递增 `g_snapshot.captured_pixels`；当 `captured_pixels >= expected_pixels` 时清除 `g_snapshot.ongoing`。
5. 释放互斥量，然后继续执行正常的显示 flush 流程。

该逻辑**在 Core 1 上的 LVGL flush 回调内**运行，绝不能阻塞在互斥量上。如果互斥量被其他任务持有（例如截屏关闭流程），flush 只会跳过该帧的写入。`g_snapshot` 结构参见 [`display_core`](ui_core.md) 模块中的 `esp3d_snapshot.h`。

---

## 公共 API

每块开发板的 `board_init.c` 都通过 `board_init.h` 导出以下符号：

| 函数 | 返回值 | 说明 |
|---|---|---|
| `board_init()` | `esp_err_t` | 完整的硬件 + LVGL 初始化。必须在 `tft_ui_task` 启动前完成。 |
| `board_get_name()` | `const char *` | 来自 `BOARD_NAME_STR` 的可读开发板名称。 |
| `board_get_version()` | `const char *` | 来自 `BOARD_VERSION_STR` 的开发板版本字符串。 |
| `get_lvgl_display()` | `lv_display_t *` | LVGL 显示句柄。显示功能被禁用时返回 `NULL`。 |
| `get_lvgl_lock()` | `_lock_t *` | LVGL API 互斥量。任何非 Core 1 的 LVGL API 调用者都必须持有它。 |
| `get_touch_indev()` | `lv_indev_t *` | 触摸输入设备（`ESP3D_TOUCH_FEATURE`）。 |
| `get_button_indev()` | `lv_indev_t *` | 按键输入设备 —— 仅 pibot（`ESP3D_HARDWARE_BUTTONS_FEATURE`）。 |
| `get_encoder_indev()` | `lv_indev_t *` | 编码器输入设备 —— 仅 pibot（`ESP3D_HARDWARE_ENCODER_FEATURE`）。 |
| `get_switch_indev()` | `lv_indev_t *` | 4 档开关设备 —— 仅 pibot（`ESP3D_HARDWARE_SWITCH_FEATURE`）。 |
| `get_potentiometer_indev()` | `lv_indev_t *` | 电位器设备 —— 仅 pibot（`ESP3D_HARDWARE_POTENTIOMETER_FEATURE`）。 |
| `bsp_accessFs()` | `esp_err_t` | 文件系统访问前限制显示 PCLK —— RGB 开发板（`ESP3D_PATCH_FS_ACCESS_RELEASE`）。 |
| `bsp_releaseFs()` | `esp_err_t` | 文件系统访问后恢复显示 PCLK —— RGB 开发板（`ESP3D_PATCH_FS_ACCESS_RELEASE`）。 |

---

## 功能开关参考

| 开关 | 对 board_init 的影响 |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | 控制整个显示 + LVGL 初始化路径。 |
| `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | 启用背光配置以及初始的黑屏/恢复调用。 |
| `ESP3D_TOUCH_FEATURE` | 启用触摸驱动初始化以及 `touch_indev` 的 LVGL 注册。 |
| `ESP3D_HARDWARE_BUTTONS_FEATURE` | 启用 3 按键 GPIO 驱动和 `button_indev`。 |
| `ESP3D_HARDWARE_ENCODER_FEATURE` | 启用基于 PCNT 的旋转编码器和 `encoder_indev`。 |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | 启用 4 档开关驱动和 `switch_indev`。 |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | 启用 ADC 电位器驱动和 `potentiometer_indev`。 |
| `ESP3D_BUZZER_FEATURE` | 启用蜂鸣器 PWM 驱动初始化。 |
| `ESP3D_SNAPSHOT_FEATURE` | 在 `lvgl_flush_cb()` 内编译进像素捕获路径。 |
| `ESP3D_PATCH_FS_ACCESS_RELEASE` | 编译进 `bsp_accessFs()` / `bsp_releaseFs()` 的 PCLK 限制逻辑。 |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | 在 `lvgl_buf1` 之外再分配一个绘制缓冲区（`lvgl_buf2`）。 |
| `DISPLAY_SWAP_COLOR_FLAG` | 在 flush 回调中发送像素前调用 `lv_draw_sw_rgb565_swap()`。 |

---

## 内存分配策略

绘制缓冲区的分配严格遵循 ESP32 的内存约束。能力标志必须与显示 DMA 引擎的要求相匹配：

| 总线类型 | 开发板 | 分配上限 | 理由 |
|---|---|---|---|
| RGB 并行 | 8048s070c | `MALLOC_CAP_SPIRAM` | 缓冲区太大，无法放入内部 RAM；RGB 引擎直接从 PSRAM 读取 |
| SPI | bzm_tft35、pibot | `MALLOC_CAP_DMA` | SPI DMA 引擎要求具备 DMA 能力的内部 SRAM |
| Intel 8080（i80） | hmi43v3、zx3d50 | `MALLOC_CAP_DMA` | i80 DMA 引擎要求具备 DMA 能力的内部 SRAM |

分配失败时，`board_init()` 会立即返回 `ESP_ERR_NO_MEM`。没有回退方案 —— 显示缓冲区分配失败被视为不可恢复。如果启用了双缓冲模式且第二次分配失败，则会在返回前释放第一个缓冲区。

关于堆碎片分析和缓冲区尺寸设置建议，参见 [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)。

---

## LVGL 线程约束

> ⚠️ **关键：** LVGL 是单线程的，并且只在 `tft_ui_task` 内的 **Core 1** 上运行。参见 [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)。

以下规则适用于本模块注册的所有回调：

- **`touch_read_cb`、`button_read_cb`、`encoder_read_cb`、`switch_read_cb`、`potentiometer_read_cb`** —— 由 Core 1 上的 LVGL 任务调用。它们不得阻塞。繁重的计算或 I2C/SPI 事务必须卸载到其他上下文。
- **`increase_lvgl_tick`** —— 由高优先级的 ESP 定时器任务调用。它只调用 `lv_tick_inc()`，该函数在文档中标注为 ISR 安全。
- **`notify_lvgl_flush_ready`**（SPI DMA ISR）、**`i80_flush_ready_cb`**（i80 ISR）、**`disp_on_vsync_event`**（VSYNC ISR）—— 在 ISR 上下文中调用。它们只能调用 ISR 安全的函数：`lv_display_flush_ready()` 或 FreeRTOS 的 `FromISR` 变体。切勿在这些回调中调用标准 LVGL API。
- 任何**位于 Core 1 之外**、需要调用 LVGL API 的任务（例如触发屏幕刷新），在调用前必须先获取 `get_lvgl_lock()` 返回的互斥量，并在调用后立即释放。

---

## 相关模块与文档

| 参考 | 说明 |
|---|---|
| [`bsp.md`](bsp.md) | 上级 BSP 模块 —— 第一层开发板（esp32_2432s028r、esp32_3248s035*、esp32s3_4827s043c、esp32s3_8048s043/050/touch_lcd_7） |
| [`bsp_bsp_control_events.md`](bsp_bsp_control_events.md) | `control_event_t` 定义与 `control_events_init()` —— 自定义 LVGL 事件类型 |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | ILI9341 与 ST7796 SPI 面板驱动 |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | RM68120 与 ST7796-i80 并行总线驱动 |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | EK9716 RGB 并行面板驱动 |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | GT911、FT5x06、FT6336U 触摸驱动 |
| [`bsp_physical_inputs.md`](bsp_physical_inputs.md) | phy_buttons、phy_encoder、phy_switch、phy_potentiometer 驱动 |
| [`bsp_bus_drivers.md`](bsp_bus_drivers.md) | I2C 与软件 SPI 总线初始化 |
| [`bsp_io_expanders.md`](bsp_io_expanders.md) | TCA9554 与 CH422G IO 扩展芯片驱动 |
| [`bsp_buzzer.md`](bsp_buzzer.md) | 蜂鸣器 PWM 驱动 |
| [`display_core.md`](ui_core.md) | `esp3d_snapshot.h`、LVGL UI 任务（`tft_ui_task`）、UIManager |
| [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | SPI 与 RGB 驱动架构、旋转计算、PCLK 语义 |
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | LVGL 的 Core 1 线程模型、屏幕生命周期 |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | 堆碎片、PSRAM 总线争用、缓冲区尺寸设置手册 |
