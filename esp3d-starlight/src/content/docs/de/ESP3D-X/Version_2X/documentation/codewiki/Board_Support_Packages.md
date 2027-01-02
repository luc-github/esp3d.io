---
title: "Board Support Packages"
---

# Board Support Packages

## Übersicht

Das Super-Modul **Board Support Packages** bündelt alles unter `boards/` — die board-spezifischen Anpassungen, die es ermöglichen, eine einzige Firmware-Basiscodebasis auf 18 verschiedenen Hardware-Zielen laufen zu lassen, von WiFi-zu-seriell-Brücken ohne Display und 1.47"-Statusanzeigen bis zu vollwertigen Touchscreen-Handbediengeräten.

Jedes Board-Verzeichnis folgt einer gemeinsamen dreischichtigen Struktur:

- **`components/bsp/`** — die Hardware-Abstraktion, die von der Haupt-Firmware verwendet wird: `board_init.c` / `board_config.h` implementieren eine gemeinsame C-Schnittstelle (Konfiguration des Display-Panels, LVGL-Setup, Registrierung der Touch-/Tasten-/Encoder-Eingaben, Verwaltung von Hintergrundbeleuchtung und Aktivität), damit die Anwendungsschicht die Hardware nie direkt berührt.
- **`Factory/`** — eine eigenständige Recovery-Anwendung, die in eine eigene `factory`-Partition geflasht wird. Sie kann OTA-Partitionen booten, die Firmware `esp3dfw.bin` und `ui_resources.bin` von einer SD-Karte flashen und `otadata` wiederherstellen, sodass ein fehlgeschlagenes Update immer sicher zurückgerollt wird. Sie ist bewusst minimal gehalten (in sich geschlossene C-Treiber, kein LVGL, kein esp3d-Framework).
- **`build_scripts/`** — Python-Werkzeuge (`build_one.py`, `variants.py`, `common.py`), die die board-spezifischen Firmware-Varianten (Flash-Größe, Transportoptionen) zusammenstellen und flashbare Pakete erstellen.

> **Verwandte Super-Module:**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — die gemeinsamen Display-/Touch-/Eingabetreiber, die die BSPs konfigurieren
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) — repositoryweite Werkzeuge (die Board-Build-Skripte folgen den gleichen Mustern)

---

## Architekturübersicht

```mermaid
flowchart TD
    APP["Haupt-Firmware\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - gemeinsame C-Schnittstelle"]
    HAL["Hardware Peripheral Drivers\n(Display / Touch / Eingabe / Bus)"]
    FACT["Factory-Recovery-Anwendung\n(factory-Partition)"]
    BL["Benutzerdefinierter Bootloader\n(otadata-Backup → Recovery-Eintrag)"]
    BUILD["build_scripts\nPython-Varianten-Builder"]

    APP --> BSP --> HAL
    BL -->|"Recovery-Taste beim Booten gedrückt halten"| FACT
    FACT -->|"esp3dfw.bin / ui_resources.bin von SD flashen"| APP
    BUILD -.->|"zusammenstellen & paketieren"| APP
    BUILD -.-> FACT
```

### Unterstützte Boards

**Vollwertige Handbediengeräte (Display + Touch + physische Bedienelemente)**

| Board | Display | Bus | Touch | Zusätzliche Eingaben |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 Tasten, Drehgeber, Schalter mit 4 Positionen, Potentiometer, Buzzer |

**Display- und Touch-Boards (nur Touch-Eingabe)**

| Board | Display | Bus | Touch |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | kapazitiv |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 resistiv |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 kapazitiv |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 resistiv |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB parallel | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB parallel | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB parallel | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB parallel | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB parallel | kapazitiv (SD CS über CH422G-Expander) |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06 (+ TCA9554 IO-Expander) |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**Kleine Statusanzeigen (Small-UI-Stufe, ESP32-S3, 16 MB Flash + PSRAM)**

| Board | Display | Touch | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320, SPI | AXS5106L | Basis-Dashboard nur mit Lesezugriff (`UI_TIER=SMALL`, siehe [UI_Framework_&_Screens](UI_Framework_and_Screens.md)) |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320, SPI | keine (BOOT-Taste = Seitentaste) | Gleiches Basis-Dashboard |

Bei beiden Boards: SD-Karte über SDIO 4-Bit, natives USB mit dem USB-CDC-Device-Client ([usb_cdc_device](usb_cdc_device.md), `sdkconfig.usb_cdc_device`), eine Build-Variante (`16mb_wifi_fluidnc`), keine Factory-App. Eine Option `BOARD_DISPLAY_TEST` führt ab `board_init()` anstelle der UI einen Hardware-Bring-up-Test des LCDs (und des Touchscreens) aus.

**Headless-Brücken (kein Display, kein LVGL)**

| Board | Aufgabe |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | Minimale WiFi-zu-seriell-Brücke zwischen einem CNC-Controller (UART) und einer entfernten Weboberfläche |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3, 16 MB Flash / 8 MB PSRAM) | WiFi-CNC-Brücke mit optionaler Kameraübertragung, USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | WiFi-Brückenmodul; das BSP ist ein minimaler Stub, der die gemeinsame Schnittstelle erfüllt |

---

## Das Factory-/Recovery-Muster

Alle Display-Boards werden mit einem Recovery-Stack in zwei Varianten zunehmender Komplexität ausgeliefert:

1. **Einfache Factory-App** (die meisten Boards): ein in sich geschlossenes Menü, das per Touch (oder Tasten) bedient wird, Firmware und UI-Ressourcen von der SD-Karte flasht und die Auswahl der OTA-Partition verwaltet — siehe zum Beispiel [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md).
2. **Benutzerdefinierter Bootloader + Factory-App** ([pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)): Wird beim Booten eine Taste gedrückt gehalten, sichert der Bootloader `otadata` in einen rohen Flash-Sektor, löscht sie und springt in die Factory-Partition; die Factory-App stellt `otadata` beim Beenden wieder her, sodass ein Stromausfall mitten in der Recovery das Gerät niemals unbrauchbar machen kann.

RGB-parallele Boards benötigen zusätzlich `bsp_accessFs` / `bsp_releaseFs`-Schutzmechanismen, um den Zugriff auf die SD-Karte und der Zugriff auf das Display am gemeinsamen Bus zu koordinieren; SPI-Display-Boards (z. B. pibot) nicht.

Die beiden 1.47"-Boards haben keine Factory-App (`FACTORY_VARIANTS = {}` in ihrer `variants.py`).

PiBot-8-MB-Layout seit a14: zwei 3-MB-OTA-Slots (`app0` 0x20000, `app1` 0x320000), `ui_resources` 256 KB bei 0x620000, `flashfs` 0x660000; das Factory-Image wird bei 0x780000 geflasht (siehe [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)).

---

## Build-System

Jedes Board enthält ein `build_scripts/`-Paket (`build_one.py`, `common.py`, `variants.py`), das `idf.py` durch die Variantematrix des Boards steuert — Flash-Größe (4/8/16 MB), Transport (seriell, BT-seriell, BLE) und Ziel-Firmware (FluidNC / grblHAL / grbl) — und anschließend flashbare Pakete erstellt. Die gemeinsame Logik (Aufräumen der Build-Verzeichnisse, Größenberichte, Flash-Maps, Installationsverzeichnisse) befindet sich in der `common.py` jedes Boards und entspricht den repositoryweiten Werkzeugen, die in [tools_build_scripts](tools_build_scripts.md) dokumentiert sind.

---

## Boardübergreifende Konfigurationsänderungen (a14)

- **LVGL 9.6**: Die Kconfig-Standardeinstellung von `LV_CONF_SKIP` ist `y`, wodurch die auf jedes Board abgestimmte Datei `components/bsp/lv_conf.h` (`LV_MEM_SIZE`, Funktionsumfang passend zum DRAM-Budget des Boards) ignoriert und auf die viel größeren Standardwerte von LVGL zurückgefallen würde. Die Haupt-`sdkconfig.*`-Dateien aller Display-Boards setzen `CONFIG_LV_CONF_SKIP=n` (Headless-Boards haben kein LVGL).
- **Stack der System-Event-Task** von 2048 auf 3072 Byte in den WiFi-`sdkconfig`-Dateien erhöht (PiBot, dlc32_max_lcd).
- **Factory-`postbuild.cmake`**: `app` hängt jetzt vom Sub-Build `bootloader` ab, da der Post-Build-Schritt `bootloader.bin` kopiert und ein sauberer Build den Kopierschritt zuerst ausführen und damit fehlschlagen könnte.

---

## Modulübersicht

- **Kleine Statusanzeigen:** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **Headless-Brücken:** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **ESP32-Display-Boards:** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **ESP32-S3-Display-Boards:** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0:** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Factory-Apps (pro Board):** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## Design-Dokumente (Repository)

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
