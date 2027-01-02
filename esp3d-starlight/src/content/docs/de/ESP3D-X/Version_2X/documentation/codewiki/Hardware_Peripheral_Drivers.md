---
title: "Hardware-Peripherie-Treiber"
---

# Hardware-Peripherie-Treiber

## Zweck

Das Modul `Hardware_Peripheral_Drivers` ist die Hardware-Abstraktionsschicht (HAL) für alle Peripheriegeräte auf dem Board in der unterstützten ESP32- und ESP32-S3-Boardfamilie. Es stellt in sich abgeschlossene, boardunabhängige C-Treiber für jede Hardware-Peripheriekomponente bereit — Displays, Touchcontroller, physische Eingänge, I/O-Expander, Busse, Sensoren und den Summer — wobei die boardspezifische Verdrahtung zur Laufzeit über typisierte Konfigurationsstrukturen eingespielt wird.

Das Modul wird ohne Änderungen von allen Boardvarianten gemeinsam genutzt (`boards/*/components/bsp/`). Jedes Board Support Package (BSP) wählt diese Treiber aus, konfiguriert sie und setzt sie in seiner `board_init.c` zusammen.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph HAL["Hardware-Peripherie-Treiber  (hardware/)"]
        DISP_SPI["display_spi_drivers\nILI9341 · ST7796S · JD9853 · ST7789\nhardware/common/drivers/"]
        DISP_I80["display_i80_drivers\nRM68120 · ST7796-i80\nhardware/drivers_video_i80/"]
        DISP_RGB["display_rgb_drivers\nEK9716 · ILI9485 · ST7262\nhardware/drivers_video_rgb/"]
        TOUCH["touch_drivers\nFT5x06 · FT6336U · GT911 · XPT2046 · AXS5106L\nhardware/common/drivers/"]
        BUS["bus_drivers\nbus_i2c · bus_sw_spi\nhardware/common/drivers/"]
        PHYS["physical_input\nphy_buttons · phy_encoder\nphy_potentiometer · phy_switch\nhardware/common/drivers/"]
        IOEXP["io_expanders\nCH422G · TCA9554\nhardware/common/drivers/"]
        SENSOR["analog_sensor\nADC oneshot\nhardware/common/drivers/"]
        BUZZER["buzzer\nLEDC-PWM-Treiber\nhardware/common/drivers/"]
        USBDEV["usb_cdc_device\nTinyUSB dual CDC-ACM\nhardware/drivers_usb_device/"]
    end

    subgraph BSP["Board Support Package  (boards/)"]
        BOARD["board_init.c\n(pro Board)"]
    end

    subgraph LVGL["Anwendungsschicht  (Core 1)"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n(SPI · I80 · RGB-Panels)"]
        ADC["esp_adc\n(Einzelmessung)"]
        PCNT["pulse_cnt\n(Drehgeber)"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"Aufrufe von configure()"| DISP_SPI
    BOARD -->|"Aufrufe von configure()"| DISP_I80
    BOARD -->|"Aufrufe von configure()"| DISP_RGB
    BOARD -->|"Aufrufe von configure()"| TOUCH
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

## Architektur der Sub-Module

### Display-Treiber-Stack

Es werden drei Parallel-Bus-Familien unterstützt. Jede Familie implementiert die standardmäßige `esp_lcd_panel_t`-Vtable, sodass LVGL und das BSP dieselbe einheitliche Panel-API aufrufen können, unabhängig vom zugrunde liegenden Controller.

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 Parallel - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB Parallel - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t vtable\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| Familie | Framebuffer | Flush-Trigger | Boards |
|--------|------------|---------------|--------|
| SPI | Controller-GRAM | `on_color_trans_done`-ISR | `pibot_pendant_v1_0`, `esp32_2432s028r`, `esp32_3248s035*`, `esp32s3_bzm_tft35_gt911`, `ESP32_S3_TOUCH_LCD_1_47` (JD9853), `ESP32_S3_LCD_1_47B` (ST7789) |
| I80 | Controller-GRAM | `notify_flush_ready`-ISR | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | ESP32-S3-PSRAM | VSync-Semaphore | `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

### Touch- und Eingabe-Stack

```mermaid
graph TD
    subgraph touch_drivers["Touch-Treiber"]
        FT5["touch_ft5x06\nKapazitives I²C"]
        FT6["touch_ft6336u\nKapazitives I²C"]
        GT9["touch_gt911\nKapazitives I²C"]
        XPT["touch_xpt2046\nResistives SPI"]
        AXS["touch_axs5106\nKapazitives I²C"]
    end
    subgraph bus_drivers["Bus-Treiber"]
        I2C_DRV["bus_i2c\nGeteiltes I²C"]
        SWSPI["bus_sw_spi\nBit-Banging SPI"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n(neue I²C-API, vom BSP verwalteter Bus)"]
    I2C_DRV --> io_expanders["io_expanders\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["physical_input"]
        BTN["phy_buttons\n3× Taster\n(GPIO + Entprellung)"]
        ENC["phy_encoder\nQuadratur-Rotary-Encoder\n(PCNT 4× Dekodierung)"]
        POT["phy_potentiometer\nAnaloger Schleifer\n(ADC-Oneshot)"]
        SWT["phy_switch\nWahlschalter mit 4 Positionen\n(GPIO-Dekodierung)"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### Sound — Zweischichtiger Stack

```mermaid
graph TD
    subgraph APP["Anwendungsschicht (C++) - main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\nsemantische Ereignisse · NVS Aktivieren/Deaktivieren\nDefinitionen: kompilierte Standardwerte / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\nTon-Backend (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph DRV["Hardware-Treiber (C)"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

Die frühere Klasse `Buzzer` (`esp3d_buzzer.h`) wurde durch das Sound-Modul ersetzt: Aufrufer spielen ein semantisches Ereignis ab (`ESP3DSoundEvent::selection`, `error`, `startup`, …), und die Backend-Schnittstelle hält die Tür für einen späteren Audio-Decoder offen. Siehe [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

### Natives USB-Gerät (ESP32-S2 / S3)

`hardware/drivers_usb_device/usb_cdc_device/` ist der alleinige Besitzer von TinyUSB (`espressif/esp_tinyusb ^1`): Treiberinstallation, Deskriptoren, zwei CDC-ACM-Schnittstellen und die RX/TX-Primitive auf niedriger Ebene. CDC #0 (`USB_CDC_DEVICE_PORT_COMMAND`) führt den ESP3D-Befehls-/Überwachungsclient (oder die CNC-Ausgabe mit `[ESP950]USB-CDC`); CDC #1 (`USB_CDC_DEVICE_PORT_LOG`) führt das Log-Backend. `usb_cdc_device_init()` ist idempotent, und der Treiber wird zur Laufzeit nie deinstalliert. Sobald er installiert ist, gehört TinyUSB dem USB-PHY: USB-Serial-JTAG und der Auto-Reset von esptool entfallen, das Flashen erfordert BOOT + RESET. Nur Boards, die `BOARD_USB_CDC_DEVICE_SUPPORTED` setzen, fügen diese Komponente hinzu (`USB_CDC_DEVICE_SERVICE`). Modulseite (Treiber + Client): [usb_cdc_device](usb_cdc_device.md). Studie: [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md). Es ist nicht der USB-**Host**-(OTG)-Treiber, der für eine USB-serielle CNC-Verbindung verwendet wird (`hardware/drivers_usb_otg/`, siehe [usb_serial](usb_serial.md)).

**Hinweis zu AXS5106L** — anders als die anderen Touch-Treiber (veraltete I²C-API über `bus_i2c`) verwendet er die neue API `driver/i2c_master.h`: Das 1.47" BSP erstellt den Bus mit `i2c_new_master_bus()` und übergibt den Handle in `touch_axs5106_config_t.i2c_bus` (siehe [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)). Der Controller unterstützt keinen I²C repeated start: Der Treiber schreibt die Registeradresse und liest anschließend in einer separaten Transaktion (`i2c_master_transmit_receive` funktionierte auf der Hardware nicht, ebenso wie in der Waveshare-Referenz). Details: [touch_drivers](touch_drivers.md); JD9853 / ST7789: [display_spi_drivers](display_spi_drivers.md).

---

## Wichtige Design-Beschränkungen

| Beschränkung | Gilt für |
|-----------|-----------|
| **Keine Heap-Allokation in Treibern** — aller Zustand ist statisch | Alle Sub-Module |
| **Eine einzige Treiberinstanz pro Chip-Typ** — Singleton-Muster | IO-Expander, Touch, Sensor |
| **Kein Blockieren im LVGL-Task (Core 1)** — Flush-Signale nur aus der ISR | Display-Treiber (SPI, I80, RGB) |
| **FreeRTOS-sichere ISRs** — nur `xQueueSendFromISR` / volatile Flags | PCNT-ISR des Encoders, INT-ISR des Touch |
| **Deduplizierung des I²C-Bus** — `s_installed[]` verhindert eine doppelte Initialisierung | `bus_i2c` |
| **ADC2-/WiFi-Konflikt** — ADC1 verwenden, wenn WiFi aktiv ist | `sensor_analog`, `phy_potentiometer` |

---

## Dokumentation der Kernkomponenten

| Sub-Modul | Dokumentation |
|-----------|--------------|
| Display — SPI (ILI9341, ST7796S, JD9853, ST7789, Hintergrundbeleuchtung) | `docs/architecture/display_drivers.md` |
| Display — I80 parallel (RM68120, ST7796-i80) | `docs/architecture/display_drivers.md` |
| Display — RGB parallel (EK9716, ILI9485, ST7262) | `docs/architecture/display_drivers.md` |
| Touch-Controller (FT5x06, FT6336U, GT911, XPT2046, AXS5106L) | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| Bus-Treiber (bus\_i2c, bus\_sw\_spi) | `docs/architecture/display_drivers.md` |
| Physische Eingaben (Tasten, Encoder, Potentiometer, Schalter) | `docs/architecture/Input_system.md` |
| I/O-Expander (CH422G, TCA9554) | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| Analoger Sensor (ADC-Oneshot) | `docs/features/features.md` |
| Sound (LEDC-Treiber + Sound-Modul) | `docs/architecture/sound_system.md`, `docs/Factory/factory_app_technical_doc.md` (Werks-Buzzer) |
| Natives USB-CDC-Gerät (TinyUSB) | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| Board-Build-Richtlinien und Portierung | `docs/guides/board_build_guidelines.md` |
| ESP32-Speicherbeschränkungen | `docs/guides/esp32_memory_constraints.md` |
| UI-Ressourcen (Symbole, Schriftarten, Partition) | `docs/ui_resources/development.md` |

## Veraltete Dokumente (Namensdubletten aus Phase 1)

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## Designdokumente (Repository)

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
