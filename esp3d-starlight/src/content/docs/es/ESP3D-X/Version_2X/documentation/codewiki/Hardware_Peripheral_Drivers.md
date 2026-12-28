---
title: "Controladores de periféricos de hardware"
---

# Controladores de periféricos de hardware

## Finalidad

El módulo `Hardware_Peripheral_Drivers` es la capa de abstracción de hardware (HAL) para todos los dispositivos periféricos de la placa en toda la familia de placas ESP32 y ESP32-S3 admitidas. Proporciona controladores C autónomos e independientes de la placa para cada periférico de hardware — pantallas, controladores táctiles, entradas físicas, expandidores de E/S, buses, sensores y el zumbador — con el cableado específico de cada placa inyectado en tiempo de ejecución mediante estructuras de configuración tipadas.

El módulo se comparte entre todas las variantes de placa (`boards/*/components/bsp/`) sin modificación. Cada Board Support Package (BSP) selecciona, configura y compone estos controladores en su `board_init.c`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph HAL["Controladores de periféricos de hardware  (hardware/)"]
        DISP_SPI["display_spi_drivers\nILI9341 · ST7796S · JD9853 · ST7789\nhardware/common/drivers/"]
        DISP_I80["display_i80_drivers\nRM68120 · ST7796-i80\nhardware/drivers_video_i80/"]
        DISP_RGB["display_rgb_drivers\nEK9716 · ILI9485 · ST7262\nhardware/drivers_video_rgb/"]
        TOUCH["touch_drivers\nFT5x06 · FT6336U · GT911 · XPT2046 · AXS5106L\nhardware/common/drivers/"]
        BUS["bus_drivers\nbus_i2c · bus_sw_spi\nhardware/common/drivers/"]
        PHYS["physical_input\nphy_buttons · phy_encoder\nphy_potentiometer · phy_switch\nhardware/common/drivers/"]
        IOEXP["io_expanders\nCH422G · TCA9554\nhardware/common/drivers/"]
        SENSOR["analog_sensor\nADC oneshot\nhardware/common/drivers/"]
        BUZZER["buzzer\nLEDC PWM driver\nhardware/common/drivers/"]
        USBDEV["usb_cdc_device\nTinyUSB dual CDC-ACM\nhardware/drivers_usb_device/"]
    end

    subgraph BSP["Paquete de soporte de placa  (boards/)"]
        BOARD["board_init.c\n(por placa)"]
    end

    subgraph LVGL["Capa de aplicación  (Core 1)"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n(paneles SPI · I80 · RGB)"]
        ADC["esp_adc\n(oneshot)"]
        PCNT["pulse_cnt\n(codificador)"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"llamadas a configure()"| DISP_SPI
    BOARD -->|"llamadas a configure()"| DISP_I80
    BOARD -->|"llamadas a configure()"| DISP_RGB
    BOARD -->|"llamadas a configure()"| TOUCH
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

## Arquitectura del submódulo

### Pila de controladores de pantalla

Admiten tres familias de bus paralelo. Cada una implementa la vtable estándar `esp_lcd_panel_t`, lo que permite que LVGL y el BSP llamen a la misma API de panel uniforme con independencia del controlador subyacente.

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 Paralelo - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB Paralelo - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t vtable\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| Familia | Framebuffer | Disparo de flush | Placas |
|--------|------------|---------------|--------|
| SPI | GRAM del controlador | ISR `on_color_trans_done` | `pibot_pendant_v1_0`, `esp32_2432s028r`, `esp32_3248s035*`, `esp32s3_bzm_tft35_gt911`, `ESP32_S3_TOUCH_LCD_1_47` (JD9853), `ESP32_S3_LCD_1_47B` (ST7789) |
| I80 | GRAM del controlador | ISR `notify_flush_ready` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | PSRAM del ESP32-S3 | Semáforo VSync | `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

### Pila de táctil y entrada

```mermaid
graph TD
    subgraph touch_drivers["touch_drivers"]
        FT5["touch_ft5x06\nI²C capacitivo"]
        FT6["touch_ft6336u\nI²C capacitivo"]
        GT9["touch_gt911\nI²C capacitivo"]
        XPT["touch_xpt2046\nSPI resistivo"]
        AXS["touch_axs5106\nI²C capacitivo"]
    end
    subgraph bus_drivers["bus_drivers"]
        I2C_DRV["bus_i2c\nI²C compartido"]
        SWSPI["bus_sw_spi\nSPI bit-bang"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n(nueva API I²C, bus propiedad del BSP)"]
    I2C_DRV --> io_expanders["io_expanders\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["physical_input"]
        BTN["phy_buttons\n3× pulsador\n(GPIO + antirrebote)"]
        ENC["phy_encoder\nRotativo de cuadratura\n(PCNT decodificación 4×)"]
        POT["phy_potentiometer\nCursor analógico\n(ADC de disparo único)"]
        SWT["phy_switch\nSelector de 4 posiciones\n(decodificación GPIO)"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### Sonido — pila de dos capas

```mermaid
graph TD
    subgraph APP["Capa de aplicación (C++) - main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\neventos semánticos · activación/desactivación de NVS\ndefiniciones: valores predeterminados compilados / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\nbackend de tono (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph DRV["Controlador de hardware (C)"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

La antigua clase `Buzzer` (`esp3d_buzzer.h`) ha sido sustituida por el módulo de sonido: los llamadores reproducen un evento semántico (`ESP3DSoundEvent::selection`, `error`, `startup`, …) y la interfaz del backend deja la puerta abierta para un decodificador de audio más adelante. Consulte [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

### Dispositivo USB nativo (ESP32-S2 / S3)

`hardware/drivers_usb_device/usb_cdc_device/` es el único propietario de TinyUSB (`espressif/esp_tinyusb ^1`): instalación del controlador, descriptores, dos interfaces CDC-ACM y las primitivas de RX/TX de bajo nivel. CDC #0 (`USB_CDC_DEVICE_PORT_COMMAND`) transporta el cliente de comandos / monitorización de ESP3D (o la salida CNC con `[ESP950]USB-CDC`); CDC #1 (`USB_CDC_DEVICE_PORT_LOG`) transporta el backend de registro. `usb_cdc_device_init()` es idempotente y el controlador nunca se desinstala en tiempo de ejecución. Una vez instalado, TinyUSB es propietario de la PHY USB: USB-Serial-JTAG y el auto-reset de esptool desaparecen, y la grabación necesita BOOT + RESET. Solo las placas que definen `BOARD_USB_CDC_DEVICE_SUPPORTED` añaden este componente (`USB_CDC_DEVICE_SERVICE`). Página del módulo (controlador + cliente): [usb_cdc_device](usb_cdc_device.md). Estudio: [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md). No es el controlador USB **host** (OTG) utilizado para un enlace CNC USB-serie (`hardware/drivers_usb_otg/`, consulte [usb_serial](usb_serial.md)).

**Nota sobre el AXS5106L** — a diferencia de los demás controladores táctiles (antigua API I²C a través de `bus_i2c`), utiliza la nueva API `driver/i2c_master.h`: el BSP de 1.47" crea el bus con `i2c_new_master_bus()` y pasa el manejador en `touch_axs5106_config_t.i2c_bus` (consulte [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)). El controlador no admite un repeated start de I²C: el controlador escribe la dirección del registro y después lee en una transacción separada (`i2c_master_transmit_receive` no funcionó en hardware, igual que en la referencia de Waveshare). Detalles: [touch_drivers](touch_drivers.md); JD9853 / ST7789: [display_spi_drivers](display_spi_drivers.md).

---

## Restricciones de diseño clave

| Restricción | Se aplica a |
|-----------|-----------|
| **Sin asignación en el heap en los controladores** — todo el estado es estático | Todos los submódulos |
| **Instancia única de controlador por tipo de chip** — patrón singleton | Expanders de E/S, táctil, sensor |
| **Sin bloqueos en la tarea de LVGL (Core 1)** — señales de volcado solo desde la ISR | Controladores de pantalla (SPI, I80, RGB) |
| **ISR seguras para FreeRTOS** — solo `xQueueSendFromISR` / flags volátiles | ISR del PCNT del codificador, ISR de INT táctil |
| **Deduplicación del bus I²C** — el guard `s_installed[]` evita la doble inicialización | `bus_i2c` |
| **Conflicto ADC2 / WiFi** — usar siempre ADC1 cuando WiFi esté activo | `sensor_analog`, `phy_potentiometer` |

---

## Documentación de los componentes principales

| Submódulo | Documentación |
|-----------|--------------|
| Pantalla — SPI (ILI9341, ST7796S, JD9853, ST7789, retroiluminación) | `docs/architecture/display_drivers.md` |
| Pantalla — I80 paralelo (RM68120, ST7796-i80) | `docs/architecture/display_drivers.md` |
| Pantalla — RGB paralelo (EK9716, ILI9485, ST7262) | `docs/architecture/display_drivers.md` |
| Controladores táctiles (FT5x06, FT6336U, GT911, XPT2046, AXS5106L) | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| Controladores de bus (bus\_i2c, bus\_sw\_spi) | `docs/architecture/display_drivers.md` |
| Entradas físicas (botones, codificador, potenciómetro, interruptor) | `docs/architecture/Input_system.md` |
| Expanders de E/S (CH422G, TCA9554) | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| Sensor analógico (ADC oneshot) | `docs/features/features.md` |
| Sonido (controlador LEDC + módulo de sonido) | `docs/architecture/sound_system.md`, `docs/Factory/factory_app_technical_doc.md` (zumbador de fábrica) |
| Dispositivo USB CDC nativo (TinyUSB) | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| Guías de compilación de placas y portabilidad | `docs/guides/board_build_guidelines.md` |
| Restricciones de memoria del ESP32 | `docs/guides/esp32_memory_constraints.md` |
| Recursos de la interfaz (iconos, fuentes, partición) | `docs/ui_resources/development.md` |

## Documentos antiguos (duplicados de la nomenclatura de la fase 1)

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## Documentos de diseño (repositorio)

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
