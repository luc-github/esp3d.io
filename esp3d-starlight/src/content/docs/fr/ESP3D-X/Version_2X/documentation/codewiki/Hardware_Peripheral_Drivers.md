---
title: "Pilotes de périphériques matériels"
---

# Pilotes de périphériques matériels

## Objectif

Le module `Hardware_Peripheral_Drivers` est la couche d'abstraction matérielle (HAL) de tous les périphériques embarqués de la famille de cartes ESP32 et ESP32-S3 prises en charge. Il fournit des pilotes C autonomes et indépendants de la carte pour chaque périphérique matériel — écrans, contrôleurs tactiles, entrées physiques, expanders E/S, bus, capteurs et buzzer — avec le câblage propre à chaque carte injecté à l'exécution via des structures de configuration typées.

Le module est partagé entre toutes les variantes de cartes (`boards/*/components/bsp/`) sans modification. Chaque Board Support Package (BSP) sélectionne, configure et compose ces pilotes dans son `board_init.c`.

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph HAL["Pilotes_périphériques_matériels  (hardware/)"]
        DISP_SPI["display_spi_drivers\nILI9341 · ST7796S · JD9853 · ST7789\nhardware/common/drivers/"]
        DISP_I80["display_i80_drivers\nRM68120 · ST7796-i80\nhardware/drivers_video_i80/"]
        DISP_RGB["display_rgb_drivers\nEK9716 · ILI9485 · ST7262\nhardware/drivers_video_rgb/"]
        TOUCH["touch_drivers\nFT5x06 · FT6336U · GT911 · XPT2046 · AXS5106L\nhardware/common/drivers/"]
        BUS["bus_drivers\nbus_i2c · bus_sw_spi\nhardware/common/drivers/"]
        PHYS["physical_input\nphy_buttons · phy_encoder\nphy_potentiometer · phy_switch\nhardware/common/drivers/"]
        IOEXP["io_expanders\nCH422G · TCA9554\nhardware/common/drivers/"]
        SENSOR["analog_sensor\nADC oneshot\nhardware/common/drivers/"]
        BUZZER["buzzer\nPilote PWM LEDC\nhardware/common/drivers/"]
        USBDEV["usb_cdc_device\nTinyUSB double CDC-ACM\nhardware/drivers_usb_device/"]
    end

    subgraph BSP["Paquet de support de carte  (boards/)"]
        BOARD["board_init.c\n(par carte)"]
    end

    subgraph LVGL["Couche applicative  (Cœur 1)"]
        LV["LVGL / UIManager"]
    end

    subgraph IDF["ESP-IDF"]
        LCD["esp_lcd\n(panneaux SPI · I80 · RGB)"]
        ADC["esp_adc\n(oneshot)"]
        PCNT["pulse_cnt\n(encodeur)"]
        GPIO["driver/gpio"]
        LEDC["driver/ledc"]
        I2C_IDF["driver/i2c"]
    end

    BOARD -->|"appel de configure()"| DISP_SPI
    BOARD -->|"appel de configure()"| DISP_I80
    BOARD -->|"appel de configure()"| DISP_RGB
    BOARD -->|"appel de configure()"| TOUCH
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

## Architecture des sous-modules

### Pile des pilotes d'affichage

Trois familles de bus parallèles sont prises en charge. Chacune implémente la vtable standard `esp_lcd_panel_t`, ce qui permet à LVGL et au BSP d'appeler la même API de panneau uniforme, quel que soit le contrôleur sous-jacent.

```mermaid
graph LR
    subgraph SPI["SPI - display_spi_drivers"]
        S1["ILI9341\ndisp_ili9341/"]
        S2["ST7796S\ndisp_st7796/"]
        S4["JD9853\ndisp_jd9853/"]
        S5["ST7789\ndisp_st7789/"]
        S3["backlight_config_t\ndisp_backlight/"]
    end
    subgraph I80["I80 Parallèle - display_i80_drivers"]
        I1["RM68120\ndisp_rm68120/"]
        I2["ST7796-i80\ndisp_st7796_i80/"]
    end
    subgraph RGB["RGB Parallèle - display_rgb_drivers"]
        R1["ST7262\ndisp_st7262/"]
        R2["EK9716\ndisp_ek9716/"]
        R3["ILI9485\ndisp_ili9485/"]
    end
    ESP_LCD["esp_lcd_panel_t vtable\n(esp-idf)"]
    SPI --> ESP_LCD
    I80 --> ESP_LCD
    RGB --> ESP_LCD
```

| Famille | Framebuffer | Déclenchement du flush | Cartes |
|--------|------------|---------------|--------|
| SPI | GRAM du contrôleur | ISR `on_color_trans_done` | `pibot_pendant_v1_0`, `esp32_2432s028r`, `esp32_3248s035*`, `esp32s3_bzm_tft35_gt911`, `ESP32_S3_TOUCH_LCD_1_47` (JD9853), `ESP32_S3_LCD_1_47B` (ST7789) |
| I80 | GRAM du contrôleur | ISR `notify_flush_ready` | `esp32s3_hmi43v3`, `esp32s3_zx3d50ce02s_usrc_4832` |
| RGB | PSRAM ESP32-S3 | Sémaphore VSync | `esp32s3_4827s043c`, `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

### Pile tactile et entrées

```mermaid
graph TD
    subgraph touch_drivers["touch_drivers"]
        FT5["touch_ft5x06\nCapacitif I²C"]
        FT6["touch_ft6336u\nCapacitif I²C"]
        GT9["touch_gt911\nCapacitif I²C"]
        XPT["touch_xpt2046\nRésistif SPI"]
        AXS["touch_axs5106\nCapacitif I²C"]
    end
    subgraph bus_drivers["bus_drivers"]
        I2C_DRV["bus_i2c\nI²C partagé"]
        SWSPI["bus_sw_spi\nSPI bit-bang"]
    end
    FT5 --> I2C_DRV
    FT6 --> I2C_DRV
    GT9 --> I2C_DRV
    XPT --> SWSPI
    AXS --> NEWI2C["driver/i2c_master.h\n(nouvelle API I²C, bus géré par le BSP)"]
    I2C_DRV --> io_expanders["io_expanders\nCH422G · TCA9554"]
```

```mermaid
graph TD
    subgraph physical_input["physical_input"]
        BTN["phy_buttons\n3× bouton-poussoir\n(GPIO + anti-rebond)"]
        ENC["phy_encoder\nRotatif quadrature\n(décodage PCNT 4×)"]
        POT["phy_potentiometer\nCurseur analogique\n(ADC one-shot)"]
        SWT["phy_switch\nSélecteur 4 positions\n(décodage GPIO)"]
    end
    BSP_CB["BSP *_read_cb()"]
    LVGL_INDEV["LVGL lv_indev_t"]
    BTN --> BSP_CB
    ENC --> BSP_CB
    POT --> BSP_CB
    SWT --> BSP_CB
    BSP_CB --> LVGL_INDEV
```

### Son — pile à deux couches

```mermaid
graph TD
    subgraph APP["Couche application (C++) - main/modules/buzzer/"]
        SND["ESP3DSound (esp3d_sound)\névénements sémantiques · activation/désactivation NVS\ndéfinitions : valeurs par défaut compilées / ui_resources / /esp3dsound.ini"]
        BK["ESP3DSoundBackend\nbackend de tonalité (esp3d_sound_backend_tone.cpp)"]
    end
    subgraph DRV["Pilote matériel (C)"]
        BZ_DRV["buzzer.c\nLEDC PWM\nhardware/common/drivers/buzzer/"]
    end
    BSP_INIT["board_init()\nbuzzer_configure()"]
    BSP_INIT --> BZ_DRV
    SND --> BK --> BZ_DRV
```

L'ancienne classe `Buzzer` (`esp3d_buzzer.h`) est remplacée par le module son : les appelants jouent un événement sémantique (`ESP3DSoundEvent::selection`, `error`, `startup`, …) et l'interface du backend laisse la porte ouverte à un décodeur audio ultérieur. Voir [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md).

### Périphérique USB natif (ESP32-S2 / S3)

`hardware/drivers_usb_device/usb_cdc_device/` est le seul propriétaire de TinyUSB (`espressif/esp_tinyusb ^1`) : installation du pilote, descripteurs, deux interfaces CDC-ACM et primitives RX/TX de bas niveau. CDC #0 (`USB_CDC_DEVICE_PORT_COMMAND`) transporte le client de commandes / supervision ESP3D (ou la sortie CNC avec `[ESP950]USB-CDC`) ; CDC #1 (`USB_CDC_DEVICE_PORT_LOG`) transporte le backend de journalisation. `usb_cdc_device_init()` est idempotent et le pilote n'est jamais désinstallé à l'exécution. Une fois installé, TinyUSB possède le PHY USB : USB-Serial-JTAG et l'auto-reset esptool disparaissent, le flashage nécessite BOOT + RESET. Seules les cartes qui définissent `BOARD_USB_CDC_DEVICE_SUPPORTED` ajoutent ce composant (`USB_CDC_DEVICE_SERVICE`). Page du module (pilote + client) : [usb_cdc_device](usb_cdc_device.md). Étude : [usb_device_cdc_client_study.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md). Il ne s'agit pas du pilote USB **hôte** (OTG) utilisé pour une liaison CNC USB-série (`hardware/drivers_usb_otg/`, voir [usb_serial](usb_serial.md)).

**Note sur l'AXS5106L** — contrairement aux autres pilotes tactiles (ancienne API I²C via `bus_i2c`), il utilise la nouvelle API `driver/i2c_master.h` : le BSP 1,47 " crée le bus avec `i2c_new_master_bus()` et transmet le handle dans `touch_axs5106_config_t.i2c_bus` (voir [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)). Le contrôleur ne prend pas en charge le repeated start I²C : le pilote écrit l'adresse du registre, puis lit dans une transaction séparée (`i2c_master_transmit_receive` n'a pas fonctionné sur le matériel, comme dans la référence Waveshare). Détails : [touch_drivers](touch_drivers.md) ; JD9853 / ST7789 : [display_spi_drivers](display_spi_drivers.md).

---

## Contraintes de conception clés

| Contrainte | S'applique à |
|-----------|-----------|
| **Aucune allocation dans le tas dans les pilotes** — tout l'état est statique | Tous les sous-modules |
| **Une seule instance de pilote par type de puce** — patronage singleton | Expanders E/S, tactile, capteur |
| **Aucun blocage dans la tâche LVGL (Core 1)** — signaux de flush uniquement depuis l'ISR | Pilotes d'affichage (SPI, I80, RGB) |
| **ISR sûres pour FreeRTOS** — uniquement `xQueueSendFromISR` / drapeaux `volatile` | ISR PCNT de l'encodeur, ISR INT du tactile |
| **Déduplication des bus I²C** — le garde `s_installed[]` empêche une double initialisation | `bus_i2c` |
| **Conflit ADC2 / WiFi** — toujours utiliser ADC1 lorsque le WiFi est actif | `sensor_analog`, `phy_potentiometer` |

---

## Documentation des composants principaux

| Sous-module | Documentation |
|-----------|--------------|
| Affichage — SPI (ILI9341, ST7796S, JD9853, ST7789, rétroéclairage) | `docs/architecture/display_drivers.md` |
| Affichage — I80 parallèle (RM68120, ST7796-i80) | `docs/architecture/display_drivers.md` |
| Affichage — RGB parallèle (EK9716, ILI9485, ST7262) | `docs/architecture/display_drivers.md` |
| Contrôleurs tactiles (FT5x06, FT6336U, GT911, XPT2046, AXS5106L) | `docs/architecture/display_drivers.md`, `docs/architecture/Input_system.md` |
| Pilotes de bus (bus\_i2c, bus\_sw\_spi) | `docs/architecture/display_drivers.md` |
| Entrées physiques (boutons, encodeur, potentiomètre, commutateur) | `docs/architecture/Input_system.md` |
| Expanders E/S (CH422G, TCA9554) | `esp3d.io/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md` |
| Capteur analogique (ADC oneshot) | `docs/features/features.md` |
| Son (pilote LEDC + module son) | `docs/architecture/sound_system.md`, `docs/Factory/factory_app_technical_doc.md` (buzzer d'usine) |
| Périphérique USB CDC natif (TinyUSB) | `docs/ongoing_reflection/usb_device_cdc_client_study.md` |
| Directives de compilation des cartes et portage | `docs/guides/board_build_guidelines.md` |
| Contraintes mémoire de l'ESP32 | `docs/guides/esp32_memory_constraints.md` |
| Ressources d'interface (icônes, polices, partition) | `docs/ui_resources/development.md` |

## Documents anciens (doublons de nommage de la phase 1)

- [sensor_analog](sensor_analog.md)
- [physical_inputs](physical_inputs.md)
- [display_drivers_spi](display_drivers_spi.md)
- [display_drivers_i80](display_drivers_i80.md)
- [display_drivers_rgb](display_drivers_rgb.md)
- [touch_controllers](touch_controllers.md)


## Documents de conception (dépôt)

- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)
