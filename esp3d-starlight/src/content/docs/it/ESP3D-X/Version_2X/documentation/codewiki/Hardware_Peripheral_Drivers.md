---
title: "Driver periferiche hardware"
---

# Driver periferiche hardware

## Scopo

Il modulo `Hardware_Peripheral_Drivers` è il livello di astrazione hardware (HAL) per tutti i dispositivi periferici a bordo dell'intera famiglia di schede ESP32 e ESP32-S3 supportate. Fornisce driver C autonomi e indipendenti dalla scheda per ogni periferica hardware — display, controller touch, ingressi fisici, espansori I/O, bus, sensori e buzzer — con il cablaggio specifico della scheda iniettato a runtime tramite strutture di configurazione tipizzate.

Il modulo è condiviso da tutte le varianti di scheda (`boards/*/components/bsp/`) senza modifiche. Ogni Board Support Package (BSP) seleziona, configura e compone questi driver nel proprio `board_init.c`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph HAL["Driver_periferiche_hardware  (hardware/)"]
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

    subgraph BSP["Pacchetto di supporto scheda  (boards/)"]
        BOARD["board_init.c\n(per scheda)"]
    end

    subgraph LVGL["Livello applicativo  (Core 1)"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n(pannelli SPI · I80 · RGB)"]
        ADC["esp_adc\n(one-shot)"]
        PCNT["pulse_cnt\n(encoder)"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"chiamate a configure()"| DISP_SPI
    BOARD -->|"chiamate a configure()"| DISP_I80
    BOARD -->|"chiamate di configure()"| DISP_RGB
    BOARD -->|"chiamate di configure()"| TOUCH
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

## Architettura dei sottomoduli

### Stack dei driver del display

Sono supportate tre famiglie di bus parallelo. Ognuna implementa la vtable standard `esp_lcd_panel_t`, consentendo a LVGL e al BSP di chiamare la stessa API uniforme del pannello indipendentemente dal controller sottostante.

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 Parallelo - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB Parallelo - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t vtable\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| Famiglia | Framebuffer | Trigger di flush | Schede |
|--------|------------|---------------|--------|
| SPI | GRAM del controller | ISR `on_color_trans_done` | `pibot_pendant_v1_0`, `esp32_2432s028r`, `esp32_3248s035*`, `esp32s3_bzm_tft35_gt911`, `ESP32_S3_TOUCH_LCD_1_47` (JD9853), `ESP32_S3_LCD_1_47B` (ST7789) |
| I80 | GRAM del controller | ISR `notify_flush_ready` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | PSRAM di ESP32-S3 | Semaforo VSync | `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

### Stack del touch e dell'input

```mermaid
graph TD
    subgraph touch_drivers["driver del touch"]
        FT5["touch_ft5x06\nCapacitivo I²C"]
        FT6["touch_ft6336u\nCapacitivo I²C"]
        GT9["touch_gt911\nCapacitivo I²C"]
        XPT["touch_xpt2046\nResistivo SPI"]
        AXS["touch_axs5106\nCapacitivo I²C"]
    end
    subgraph bus_drivers["driver di bus"]
        I2C_DRV["bus_i2c\nI²C condiviso"]
        SWSPI["bus_sw_spi\nSPI bit-bang"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n(nuova API I²C, bus di proprietà del BSP)"]
    I2C_DRV --> io_expanders["io_expanders\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["physical_input"]
        BTN["phy_buttons\n3× pulsante\n(GPIO + debounce)"]
        ENC["phy_encoder\nRotativo a quadratura\n(decodifica PCNT 4×)"]
        POT["phy_potentiometer\nCursore analogico\n(ADC oneshot)"]
        SWT["phy_switch\nSelettore a 4 posizioni\n(decodifica GPIO)"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### Suono — Stack a due livelli

```mermaid
graph TD
    subgraph APP["Livello applicativo (C++) - main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\neventi semantici · abilitazione/disabilitazione NVS\ndefinizioni: valori predefiniti compilati / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\nbackend dei toni (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph DRV["Driver hardware (C)"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

La precedente classe `Buzzer` (`esp3d_buzzer.h`) è sostituita dal modulo del suono: chi chiama riproduce un evento semantico (`ESP3DSoundEvent::selection`, `error`, `startup`, …) e l'interfaccia del backend lascia aperta la possibilità di integrare un decoder audio in futuro. Vedi [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

### Dispositivo USB nativo (ESP32-S2 / S3)

`hardware/drivers_usb_device/usb_cdc_device/` è l'unico proprietario di TinyUSB (`espressif/esp_tinyusb ^1`): installazione del driver, descriptor, due interfacce CDC-ACM e le primitive RX/TX di basso livello. CDC #0 (`USB_CDC_DEVICE_PORT_COMMAND`) trasporta il client di comando/monitoraggio ESP3D (o l'output CNC con `[ESP950]USB-CDC`); CDC #1 (`USB_CDC_DEVICE_PORT_LOG`) trasporta il backend dei log. `usb_cdc_device_init()` è idempotente e il driver non viene mai disinstallato a runtime. Una volta installato, TinyUSB possiede il PHY USB: USB-Serial-JTAG e il reset automatico di esptool non sono più disponibili, il flash del firmware richiede BOOT + RESET. Solo le schede che impostano `BOARD_USB_CDC_DEVICE_SUPPORTED` aggiungono questo componente (`USB_CDC_DEVICE_SERVICE`). Pagina del modulo (driver + client): [usb_cdc_device](usb_cdc_device.md). Studio: [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md). Non è il driver USB **host** (OTG) usato per un collegamento CNC USB-seriale (`hardware/drivers_usb_otg/`, vedi [usb_serial](usb_serial.md)).

**Nota su AXS5106L** — a differenza degli altri driver touch (API I²C precedente tramite `bus_i2c`), utilizza la nuova API `driver/i2c_master.h`: il BSP da 1.47" crea il bus con `i2c_new_master_bus()` e passa l'handle in `touch_axs5106_config_t.i2c_bus` (vedi [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)). Il controller non supporta un repeated start I²C: il driver scrive l'indirizzo del registro, poi legge in una transazione separata (`i2c_master_transmit_receive` non ha funzionato sull'hardware, come nel riferimento Waveshare). Dettagli: [touch_drivers](touch_drivers.md); JD9853 / ST7789: [display_spi_drivers](display_spi_drivers.md).

---

## Vincoli di progettazione principali

| Vincolo | Si applica a |
|-----------|-----------|
| **Nessuna allocazione heap nei driver** — tutto lo stato è statico | Tutti i sottomoduli |
| **Istanza driver singola per tipo di chip** — pattern singleton | Espanditori IO, touch, sensore |
| **Nessun blocco nel task LVGL (Core 1)** — segnali di flush solo da ISR | Driver del display (SPI, I80, RGB) |
| **ISR compatibili con FreeRTOS** — solo `xQueueSendFromISR` / flag volatile | ISR PCNT dell'encoder, ISR INT del touch |
| **Deduplicazione del bus I²C** — la guardia `s_installed[]` impedisce la doppia inizializzazione | `bus_i2c` |
| **Conflitto ADC2 / WiFi** — usare sempre ADC1 quando WiFi è attivo | `sensor_analog`, `phy_potentiometer` |

---

## Documentazione dei componenti principali

| Sottomodulo | Documentazione |
|-----------|--------------|
| Display — SPI (ILI9341, ST7796S, JD9853, ST7789, retroilluminazione) | `docs/architecture/display_drivers.md` |
| Display — parallelo I80 (RM68120, ST7796-i80) | `docs/architecture/display_drivers.md` |
| Display — parallelo RGB (EK9716, ILI9485, ST7262) | `docs/architecture/display_drivers.md` |
| Controller touch (FT5x06, FT6336U, GT911, XPT2046, AXS5106L) | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| Driver del bus (bus\_i2c, bus\_sw\_spi) | `docs/architecture/display_drivers.md` |
| Ingressi fisici (pulsanti, encoder, potenziometro, interruttore) | `docs/architecture/Input_system.md` |
| Espanditori I/O (CH422G, TCA9554) | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| Sensore analogico (ADC oneshot) | `docs/features/features.md` |
| Suono (driver LEDC + modulo del suono) | `docs/architecture/sound_system.md`, `docs/Factory/factory_app_technical_doc.md` (buzzer di fabbrica) |
| Dispositivo USB CDC nativo (TinyUSB) | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| Linee guida per la build delle schede e porting | `docs/guides/board_build_guidelines.md` |
| Vincoli di memoria di ESP32 | `docs/guides/esp32_memory_constraints.md` |
| Risorse dell'interfaccia (icone, font, partizione) | `docs/ui_resources/development.md` |

## Documenti precedenti (duplicati di denominazione della fase 1)

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## Documenti di progettazione (repository)

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
