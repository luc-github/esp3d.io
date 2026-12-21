---
title: "硬體週邊驅動程式"
---

# 硬體週邊驅動程式

## 目的

`Hardware_Peripheral_Drivers` 模組是所有支援的 ESP32 與 ESP32-S3 開發板系列中，所有板上週邊裝置的硬體抽象層（HAL）。它為每一種硬體週邊——顯示器、觸控控制器、實體輸入、I/O 擴展器、匯流排、感測器與蜂鳴器——提供獨立自主、不綁定特定開發板的 C 語言驅動程式，而各開發板專屬的接線則在執行期透過具型別的設定結構注入。

此模組在所有開發板變體（`boards/*/components/bsp/`）之間共用而無須修改。每個開發板支援套件（BSP）都在其 `board_init.c` 中選取、設定並組裝這些驅動程式。

---

## 架構總覽

```mermaid
graph TD
    subgraph HAL["硬體週邊驅動程式  (hardware/)"]
        DISP_SPI["display_spi_drivers\nILI9341 · ST7796S · JD9853 · ST7789\nhardware/common/drivers/"]
        DISP_I80["display_i80_drivers\nRM68120 · ST7796-i80\nhardware/drivers_video_i80/"]
        DISP_RGB["display_rgb_drivers\nEK9716 · ILI9485 · ST7262\nhardware/drivers_video_rgb/"]
        TOUCH["touch_drivers\nFT5x06 · FT6336U · GT911 · XPT2046 · AXS5106L\nhardware/common/drivers/"]
        BUS["bus_drivers\nbus_i2c · bus_sw_spi\nhardware/common/drivers/"]
        PHYS["physical_input\nphy_buttons · phy_encoder\nphy_potentiometer · phy_switch\nhardware/common/drivers/"]
        IOEXP["io_expanders\nCH422G · TCA9554\nhardware/common/drivers/"]
        SENSOR["analog_sensor\nADC oneshot\nhardware/common/drivers/"]
        BUZZER["buzzer\nLEDC PWM 驅動程式\nhardware/common/drivers/"]
        USBDEV["usb_cdc_device\nTinyUSB 雙 CDC-ACM\nhardware/drivers_usb_device/"]
    end

    subgraph BSP["開發板支援套件  (boards/)"]
        BOARD["board_init.c\n(各開發板)"]
    end

    subgraph LVGL["應用層  (Core 1)"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n(SPI · I80 · RGB 面板)"]
        ADC["esp_adc\n(oneshot)"]
        PCNT["pulse_cnt\n(編碼器)"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"configure() 呼叫"| DISP_SPI
    BOARD -->|"configure() 呼叫"| DISP_I80
    BOARD -->|"configure() 呼叫"| DISP_RGB
    BOARD -->|"configure() 呼叫"| TOUCH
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

## Sub-Module Architecture

### 顯示驅動程式堆疊

Three parallel-bus families are supported. Each implements the standard `esp_lcd_panel_t` vtable, allowing LVGL and the BSP to call the same uniform panel API regardless of the underlying controller.

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 並列 - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB 並列 - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t 虛擬函式表\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| 類型 | 幀緩衝區 | 更新觸發方式 | 開發板 |
|--------|------------|---------------|--------|
| SPI | 控制器 GRAM | `on_color_trans_done` ISR | `pibot_pendant_v1_0`, `esp32_2432s028r`, `esp32_3248s035*`, `esp32s3_bzm_tft35_gt911`, `ESP32_S3_TOUCH_LCD_1_47` (JD9853), `ESP32_S3_LCD_1_47B` (ST7789) |
| I80 | 控制器 GRAM | `notify_flush_ready` ISR | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | ESP32-S3 PSRAM | VSync 號誌 | `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

### 觸控與輸入堆疊

```mermaid
graph TD
    subgraph touch_drivers["touch_drivers"]
        FT5["touch_ft5x06\n電容式 I²C"]
        FT6["touch_ft6336u\n電容式 I²C"]
        GT9["touch_gt911\n電容式 I²C"]
        XPT["touch_xpt2046\n電阻式 SPI"]
        AXS["touch_axs5106\n電容式 I²C"]
    end
    subgraph bus_drivers["bus_drivers"]
        I2C_DRV["bus_i2c\n共用 I²C"]
        SWSPI["bus_sw_spi\n位元翻轉 SPI"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n(新 I²C API，由 BSP 持有的匯流排)"]
    I2C_DRV --> io_expanders["io_expanders\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["實體輸入"]
        BTN["phy_buttons\n3× 按鍵\n（GPIO + 去抖動）"]
        ENC["phy_encoder\n正交旋轉編碼器\n（PCNT 4× 解碼）"]
        POT["phy_potentiometer\n類比滑動端\n（ADC 單次取樣）"]
        SWT["phy_switch\n4 段選擇開關\n（GPIO 解碼）"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### 聲音 — 雙層堆疊

```mermaid
graph TD
    subgraph APP["應用層 (C++) - main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\n語意事件 · NVS 啟用/停用\n定義：編譯預設值 / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\ntone 後端 (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph DRV["硬體驅動程式 (C)"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

原本的 `Buzzer` 類別（`esp3d_buzzer.h`）已由聲音模組取代：呼叫端播放語意事件（`ESP3DSoundEvent::selection`、`error`、`startup`……），而後端介面則為日後加入音訊解碼器保留了空間。請參見 [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)。

### 原生 USB 裝置（ESP32-S2 / S3）

`hardware/drivers_usb_device/usb_cdc_device/` 是 TinyUSB（`espressif/esp_tinyusb ^1`）的唯一擁有者：驅動程式安裝、描述子、兩個 CDC-ACM 介面以及底層 RX/TX 原始操作。CDC #0（`USB_CDC_DEVICE_PORT_COMMAND`）承載 ESP3D 命令／監控客戶端（或搭配 `[ESP950]USB-CDC` 的 CNC 輸出）；CDC #1（`USB_CDC_DEVICE_PORT_LOG`）承載記錄後端。`usb_cdc_device_init()` 具冪等性，且驅動程式在執行期永不解除安裝。一經安裝，TinyUSB 便擁有 USB PHY：USB-Serial-JTAG 與 esptool 自動重設皆失效，燒錄需要 BOOT + RESET。只有設定 `BOARD_USB_CDC_DEVICE_SUPPORTED` 的開發板會加入此元件（`USB_CDC_DEVICE_SERVICE`）。模組頁面（驅動程式＋客戶端）：[usb_cdc_device](usb_cdc_device.md)。研究文件：[usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)。它並非用於 USB-serial CNC 連線的 USB **主機**（OTG）驅動程式（`hardware/drivers_usb_otg/`，請參見 [usb_serial](usb_serial.md)）。

**AXS5106L 注意事項** — 與其他觸控驅動程式（透過 `bus_i2c` 使用舊版 I²C API）不同，它使用新的 `driver/i2c_master.h` API：1.47" 的 BSP 以 `i2c_new_master_bus()` 建立匯流排，並將控制代碼放入 `touch_axs5106_config_t.i2c_bus`（請參見 [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)）。此控制器不支援 I²C 重複起始：驅動程式會先寫入暫存器位址，再於另一筆交易中讀取（`i2c_master_transmit_receive` 在硬體上無法運作，與 Waveshare 參考實作相同）。詳細資料：[touch_drivers](touch_drivers.md)；JD9853 / ST7789：[display_spi_drivers](display_spi_drivers.md)。

---

## 關鍵設計限制

| 限制 | 套用對象 |
|-----------|-----------|
| **驅動程式中不做堆積配置** — 所有狀態皆為靜態 | 所有子模組 |
| **每種晶片類型僅一個驅動程式實例** — 單例模式 | I/O 擴展器、觸控、感測器 |
| **LVGL 任務（Core 1）中不得阻塞** — 僅以 ISR 發送更新訊號 | 顯示器驅動程式（SPI、I80、RGB） |
| **FreeRTOS 安全的 ISR** — 僅使用 `xQueueSendFromISR` / volatile 旗標 | 編碼器 PCNT ISR、觸控 INT ISR |
| **I²C 匯流排去重** — `s_installed[]` 保護機制防止重複初始化 | `bus_i2c` |
| **ADC2 / WiFi 衝突** — WiFi 啟用時一律使用 ADC1 | `sensor_analog`, `phy_potentiometer` |

---

## 核心元件文件

| 子模組 | 文件 |
|-----------|--------------|
| 顯示器 — SPI（ILI9341、ST7796S、JD9853、ST7789、背光） | `docs/architecture/display_drivers.md` |
| 顯示器 — I80 並行（RM68120、ST7796-i80） | `docs/architecture/display_drivers.md` |
| 顯示器 — RGB 並行（EK9716、ILI9485、ST7262） | `docs/architecture/display_drivers.md` |
| 觸控控制器（FT5x06、FT6336U、GT911、XPT2046、AXS5106L） | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| 匯流排驅動程式（bus\_i2c、bus\_sw\_spi） | `docs/architecture/display_drivers.md` |
| 實體輸入（按鈕、編碼器、電位器、開關） | `docs/architecture/Input_system.md` |
| I/O 擴展器（CH422G、TCA9554） | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| 類比感測器（ADC oneshot） | `docs/features/features.md` |
| 聲音（LEDC 驅動程式＋聲音模組） | `docs/architecture/sound_system.md`, `docs/Factory/factory_app_technical_doc.md`（工廠測試蜂鳴器） |
| 原生 USB CDC 裝置（TinyUSB） | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| 開發板建置指南與移植 | `docs/guides/board_build_guidelines.md` |
| ESP32 記憶體限制 | `docs/guides/esp32_memory_constraints.md` |
| UI 資源（圖示、字型、分割區） | `docs/ui_resources/development.md` |

## 舊文件（第一階段命名重複）

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## 設計文件（儲存庫）

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
