---
title: "硬件外设驱动"
---

# 硬件外设驱动

## 目的

`Hardware_Peripheral_Drivers` 模块是硬件抽象层（HAL），为所有受支持的 ESP32 与 ESP32-S3 开发板系列上的全部板载外设提供统一接口。它为每一种硬件外设提供自包含、与具体开发板无关的 C 驱动——显示屏、触摸控制器、物理输入、I/O 扩展器、总线、传感器以及蜂鸣器——并通过带类型的配置结构在运行时注入各开发板特有的接线方式。

该模块在所有开发板变体（`boards/*/components/bsp/`）之间共享，无需修改。每个板级支持包（BSP）在其 `board_init.c` 中选择、配置并组合这些驱动。

---

## 架构概述

```mermaid
graph TD
    subgraph HAL["硬件外设驱动  (hardware/)"]
        DISP_SPI["display_spi_drivers\nILI9341 · ST7796S · JD9853 · ST7789\nhardware/common/drivers/"]
        DISP_I80["display_i80_drivers\nRM68120 · ST7796-i80\nhardware/drivers_video_i80/"]
        DISP_RGB["display_rgb_drivers\nEK9716 · ILI9485 · ST7262\nhardware/drivers_video_rgb/"]
        TOUCH["touch_drivers\nFT5x06 · FT6336U · GT911 · XPT2046 · AXS5106L\nhardware/common/drivers/"]
        BUS["bus_drivers\nbus_i2c · bus_sw_spi\nhardware/common/drivers/"]
        PHYS["physical_input\nphy_buttons · phy_encoder\nphy_potentiometer · phy_switch\nhardware/common/drivers/"]
        IOEXP["io_expanders\nCH422G · TCA9554\nhardware/common/drivers/"]
        SENSOR["analog_sensor\nADC 单次采样\nhardware/common/drivers/"]
        BUZZER["buzzer\nLEDC PWM 驱动\nhardware/common/drivers/"]
        USBDEV["usb_cdc_device\nTinyUSB 双 CDC-ACM\nhardware/drivers_usb_device/"]
    end

    subgraph BSP["板级支持包  (boards/)"]
        BOARD["board_init.c\n（每块板）"]
    end

    subgraph LVGL["应用层  （Core 1）"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n（SPI · I80 · RGB 面板）"]
        ADC["esp_adc\n（单次采样）"]
        PCNT["pulse_cnt\n（编码器）"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"configure() 调用"| DISP_SPI
    BOARD -->|"configure() 调用"| DISP_I80
    BOARD -->|"configure() 调用"| DISP_RGB
    BOARD -->|"configure() 调用"| TOUCH
    BOARD -->|"bus_i2c_init()"| BUS
    BOARD -->|"phy_*_configure()"| PHYS
    BOARD -->|"io_*_configure()"| IOEXP
    BOARD -->|"sensor_analog_configure()"| SENSOR
    BOARD -->|"buzzer_configure()"| BUZZER

    DISP_SPI --> LCD
    DISP_I80 --> LCD
    DISP_RGB --> LCD
    TOUCH --> BUS
    IOEXP --> BUS
    BUS --> I2C_IDF
    PHYS --> GPIO
    PHYS --> PCNT
    PHYS --> ADC
    BUZZER --> LEDC
    SENSOR --> ADC

    LV -->|"lv_display_flush_ready()"| BOARD
    BOARD -->|"lvgl_flush_cb → draw_bitmap()"| DISP_SPI
    BOARD -->|"lvgl_flush_cb → draw_bitmap()"| DISP_I80
    BOARD -->|"lvgl_flush_cb → draw_bitmap()"| DISP_RGB
    BOARD -->|"touch_read_cb → *_read()"| TOUCH
    BOARD -->|"*_read_cb → lv_indev"| PHYS
```

---

## 子模块架构

### 显示驱动栈

支持三种并行总线系列。每个系列都实现了标准的 `esp_lcd_panel_t` vtable，使 LVGL 和 BSP 可以调用同一套统一的面板 API，而无需关心底层控制器。

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 并行 - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB 并行 - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t 虚函数表\\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| 系列 | 帧缓冲区 | 刷新触发 | 开发板 |
|--------|------------|---------------|--------|
| SPI | 控制器 GRAM | `on_color_trans_done` ISR | `pibot_pendant_v1_0`、`esp32_2432s028r`、`esp32_3248s035*`、`esp32s3_bzm_tft35_gt911`、`ESP32_S3_TOUCH_LCD_1_47`（JD9853）、`ESP32_S3_LCD_1_47B`（ST7789） |
| I80 | 控制器 GRAM | `notify_flush_ready` ISR | `esp32s3_hmi43v3`、`esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | ESP32-S3 PSRAM | VSync 信号量 | `esp32s3_4827s043c`、`esp32s3_8048s043c`、`esp32s3_8048s050c`、`esp32s3_8048s070c`、`esp32s3_8048_touch_lcd_7` |

### 触摸与输入栈

```mermaid
graph TD
    subgraph touch_drivers["触摸驱动"]
        FT5["touch_ft5x06\n电容式 I²C"]
        FT6["touch_ft6336u\n电容式 I²C"]
        GT9["touch_gt911\n电容式 I²C"]
        XPT["touch_xpt2046\n电阻式 SPI"]
        AXS["touch_axs5106\n电容式 I²C"]
    end
    subgraph bus_drivers["总线驱动"]
        I2C_DRV["bus_i2c\n共享 I²C"]
        SWSPI["bus_sw_spi\n软件模拟 SPI"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n（新的 I²C API，由 BSP 管理的总线）"]
    I2C_DRV --> io_expanders["IO 扩展器\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["physical_input"]
        BTN["phy_buttons\n3× 按键\n(GPIO + 去抖动)"]
        ENC["phy_encoder\n正交旋转编码器\n(PCNT 4× 解码)"]
        POT["phy_potentiometer\n模拟滑动触点\n(ADC 单次转换)"]
        SWT["phy_switch\n4 档选择开关\n(GPIO 解码)"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### 声音 — 两层堆栈

```mermaid
graph TD
    subgraph APP["应用层（C++）- main/modules/buzzer/"]
        SND["ESP3DSound（esp3d_sound）\n语义事件 · NVS 启用/禁用\n定义：编译默认值 / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\n音调后端（esp3d_sound_backend_tone.cpp）"]
    end
    subgraph DRV["硬件驱动（C）"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

原先的 `Buzzer` 类（`esp3d_buzzer.h`）已被声音模块取代：调用方播放一个语义化事件（`ESP3DSoundEvent::selection`、`error`、`startup` 等），后端接口为之后的音频解码器留出了空间。参见 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)。

### 原生 USB 设备（ESP32-S2 / S3）

`hardware/drivers_usb_device/usb_cdc_device/` 是 TinyUSB（`espressif/esp_tinyusb ^1`）的唯一管理者：驱动安装、描述符、两个 CDC-ACM 接口以及底层 RX/TX 原语。CDC #0（`USB_CDC_DEVICE_PORT_COMMAND`）承载 ESP3D 命令 / 监控客户端（或使用 `[ESP950]USB-CDC` 时的 CNC 输出）；CDC #1（`USB_CDC_DEVICE_PORT_LOG`）承载日志后端。`usb_cdc_device_init()` 是幂等的，驱动在运行时永远不会被卸载。一旦安装，TinyUSB 就接管了 USB PHY：USB-Serial-JTAG 和 esptool 自动复位不再可用，刷写需要 BOOT + RESET。只有设置了 `BOARD_USB_CDC_DEVICE_SUPPORTED` 的开发板才会加入该组件（`USB_CDC_DEVICE_SERVICE`）。模块页面（驱动 + 客户端）：[usb_cdc_device](usb_cdc_device.md)。研究文档：[usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)。它不是用于 USB 转串口 CNC 连接的 USB **主机**（OTG）驱动（`hardware/drivers_usb_otg/`，参见 [usb_serial](usb_serial.md)）。

**AXS5106L 说明** — 与其他触摸驱动（通过 `bus_i2c` 的旧版 I²C API）不同，它使用新的 `driver/i2c_master.h` API：1.47" BSP 使用 `i2c_new_master_bus()` 创建总线，并将句柄传入 `touch_axs5106_config_t.i2c_bus`（参见 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)）。该控制器不支持 I²C 重复起始信号：驱动先写入寄存器地址，然后在单独的事务中读取（`i2c_master_transmit_receive` 在硬件上无法工作，与 Waveshare 参考实现一致）。详情：[touch_drivers](touch_drivers.md)；JD9853 / ST7789：[display_spi_drivers](display_spi_drivers.md)。

---

## 关键设计约束

| 约束 | 适用范围 |
|-----------|-----------|
| **驱动中不进行堆分配** — 所有状态均为静态 | 所有子模块 |
| **每种芯片类型只有一个驱动实例** — 单例模式 | IO 扩展器、触摸、传感器 |
| **LVGL 任务（Core 1）中不阻塞** — 仅由 ISR 发送刷新信号 | 显示驱动（SPI、I80、RGB） |
| **FreeRTOS 安全的 ISR** — 仅使用 `xQueueSendFromISR` / volatile 标志 | 编码器 PCNT ISR、触摸 INT ISR |
| **I²C 总线去重** — `s_installed[]` 守卫防止重复初始化 | `bus_i2c` |
| **ADC2 / WiFi 冲突** — WiFi 启用时始终使用 ADC1 | `sensor_analog`、`phy_potentiometer` |

---

## 核心组件文档

| 子模块 | 文档 |
|-----------|--------------|
| 显示 — SPI（ILI9341、ST7796S、JD9853、ST7789、背光） | `docs/architecture/display_drivers.md` |
| 显示 — I80 并行（RM68120、ST7796-i80） | `docs/architecture/display_drivers.md` |
| 显示 — RGB 并行（EK9716、ILI9485、ST7262） | `docs/architecture/display_drivers.md` |
| 触摸控制器（FT5x06、FT6336U、GT911、XPT2046、AXS5106L） | `docs/architecture/display_drivers.md`、`docs/architecture/Input_system.md` |
| 总线驱动（bus\_i2c、bus\_sw\_spi） | `docs/architecture/display_drivers.md` |
| 物理输入（按键、编码器、电位器、开关） | `docs/architecture/Input_system.md` |
| I/O 扩展器（CH422G、TCA9554） | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| 模拟传感器（ADC 单次采样） | `docs/features/features.md` |
| 声音（LEDC 驱动 + 声音模块） | `docs/architecture/sound_system.md`、`docs/Factory/factory_app_technical_doc.md`（工厂蜂鸣器） |
| 原生 USB CDC 设备（TinyUSB） | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| 开发板构建指南与移植 | `docs/guides/board_build_guidelines.md` |
| ESP32 内存约束 | `docs/guides/esp32_memory_constraints.md` |
| UI 资源（图标、字体、分区） | `docs/ui_resources/development.md` |

## 旧版文档（阶段一命名重复）

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## 设计文档（仓库）

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
