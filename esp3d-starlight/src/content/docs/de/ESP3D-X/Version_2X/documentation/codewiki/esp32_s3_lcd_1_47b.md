---
title: "ESP32-S3-LCD-1.47B — Board Support Package"
---

# ESP32-S3-LCD-1.47B — Board Support Package

Das BSP **ESP32_S3_LCD_1_47B** ist für das Waveshare ESP32-S3-LCD-1.47B bestimmt: einen ESP32-S3R8 (8 MB Oktal-PSRAM) mit einem W25Q128 mit 16 MB Flash, einem 1.47" IPS-Panel mit 172 × 320, das von einem **ST7789**-Controller über SPI angesteuert wird, **ohne Touch**, einem TF-Kartensteckplatz, der im SDIO-4-Bit-Modus verschaltet ist, und einem nativen USB-C-Anschluss (GPIO19/20).

Es ist das touchlose Geschwistermodell des [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) und teilt dessen gesamte Softwarestruktur: Dashboard der kleinen UI-Stufe (`UI_TIER=SMALL`, `main/display/small_ui/`), CNC-Verbindung über UART0, WiFi für die Remote-Dienste, natives USB in der Geräte-Rolle (USB-CDC-Befehlsclient, siehe [usb_cdc_device](usb_cdc_device.md)). Diese Seite listet die Unterschiede auf; die gemeinsamen Teile (LVGL-Anbindung, Tasks, Partitionen, sdkconfig, Variante) werden auf der Geschwisterseite beschrieben.

Das BSP befindet sich unter `boards/ESP32_S3_LCD_1_47B/`. Es verwendet den gemeinsamen Treiber `disp_st7789` ([display_spi_drivers](display_spi_drivers.md)).

---

## 1. Hardware-Spezifikation

| Element | Wert |
|---|---|
| SoC | ESP32-S3R8 (8 MB Oktal-PSRAM auf GPIO35-37) |
| Flash | W25Q128, 16 MB (`MEMORY_16_MB` zwingend erforderlich) |
| Display | 1.47" IPS 172 × 320, ST7789, SPI (Hochformat), Farbinversion EIN, sichtbarer Bereich ab Spalte 34. Zeile 0 liegt auf der dem USB-C-Anschluss gegenüberliegenden Seite |
| Touch | keiner |
| SD-Karte | TF-Steckplatz, SDIO 4-Bit (SDMMC-Slot 1), 20 MHz (Einhängen und Auflisten am 2026-11-04 an der Hardware bestätigt; höhere Frequenzen nicht getestet) |
| USB | Natives USB-C auf GPIO19/20. VBUS speist VSYS über Diode D1: Das Board kann kein USB-Gerät mit Strom versorgen, daher keine USB-Host-Rolle |
| CNC-Verbindung | UART0, TX GPIO43 / RX GPIO44, 115200 bps |
| Tasten | BOOT (GPIO0, Seitentaste im Dashboard) und RESET |
| Auf dem Board nicht verwendet | RGB-LED (GPIO38) |
| Factory-App | keine |

**Quelle der Pins.** `board_config.h` wurde anhand des Waveshare-Schaltplans (`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`, der den LCD-Controller nicht benennt) und der Pinbelegung des Boards des Benutzers (2026-10-31) erstellt. Beide stimmen bei den LCD-Daten-/Steuerleitungen und der SD-Karte überein, aber die Hintergrundbeleuchtung ist **GPIO48** und nicht der GPIO46 des Schaltplans (GPIO46 leuchtet sie nicht). Der Schaltplan könnte einer anderen Revision entsprechen, daher werden die übrigen Teile (QMI8658-IMU auf GPIO47/48, Batterie-ADC) nicht als vertrauenswürdig angesehen und nicht verwendet. Pins, Farben, Inversion, 34-Pixel-Versatz und Hintergrundbeleuchtung wurden am 2026-11-04 an der Hardware mit dem Bring-up-Test bestätigt.

### GPIO-Pinbelegung

| Funktion | GPIO | Hinweise |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | kein MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| LCD-Hintergrundbeleuchtung | 48 | aktiv hoch, PWM-fähig (wird als einfacher GPIO angesteuert) |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| Seitentaste | 0 | BOOT-Taste, aktiv niedrig |
| USB D- / D+ | 19 / 20 | reserviert, niemals wiederverwenden |

---

## 2. Struktur der BSP-Komponenten

Dieselben Dateien wie beim Geschwisterboard (siehe [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)). Unterschiede:

- `components/bsp/CMakeLists.txt` erfordert `disp_st7789` (kein `touch_axs5106`, kein `esp_driver_i2c`).
- `board_config.h` enthält keine `TOUCH_*`-Konstanten.
- `board_get_name()` gibt `"ESP32-S3-LCD-1.47B"` zurück, `board_get_version()` `"v1.0"`.

---

## 3. Build-Konfiguration (`board_config.cmake`)

Dieselbe wie beim Geschwisterboard, außer:

| Einstellung | Wert |
|---|---|
| Hauptoption | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON` (`UI_TIER=SMALL`), `OFF` mit `BOARD_DISPLAY_TEST` |
| `TFT_TOUCH_SERVICE` | immer `OFF` (kein Touch) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`, `USB_SERIAL_SERVICE=OFF` (VBUS kann nicht mit Strom versorgt werden), `BUZZER_SERVICE=OFF`, keine Hardware-Steuerungen, `ESP3D_FALLBACK_MODE="1"`, die sdkconfig-Standardwerte werden nur beim ersten Konfigurieren angewendet.

---

## 4. Board-Initialisierung und LVGL

`board_init()` hat dieselben drei Pfade (Display-Test / kleine UI / headless) und gibt immer `ESP_OK` zurück. `init_display_and_lvgl()` entspricht der Sequenz des Geschwisterboards ohne den Touch-Teil:

1. `st7789_spi_configure()`: `SPI2_HOST`, 40 MHz, DMA automatisch, Hintergrundbeleuchtung GPIO48 aktiv hoch, `SPI_ST7789_ORIENTATION_PORTRAIT`, `invert_colors = true` (IPS-Panel: Der ST7789 benötigt Inversion EIN für echte Farben), `col_offset = 34`, RGB-Reihenfolge.
2. `lv_init()`, `lv_display_create(172, 320)`, eine interne DMA-Zuweisung, aufgeteilt in zwei partielle Puffer mit je 20 Zeilen (2 × 6880 Bytes), RGB565-Byte-Swap im Flush-Callback, `on_color_trans_done` → `lv_display_flush_ready()`, 20-ms-`esp_timer`-Tick.

Es wird kein LVGL-Eingabegerät registriert: Das Dashboard wird nur über die BOOT-Taste gesteuert (`UI_PAGE_BUTTON_PIN`, gelesen von `main/display/small_ui/`).

---

## 5. Display-Bring-up-Test (`BOARD_DISPLAY_TEST`)

Dieselbe Vorgehensweise wie beim Geschwisterboard, nur der Display-Teil:

1. Voll rot, grün, blau, weiß (je 1 s): Farben und Inversion.
2. Schwarz, weiße Ränder links/rechts, rotes Band mit 10 Zeilen oben, blaues Band mit 10 Zeilen unten: 34-Pixel-Versatz und vertikale Ausrichtung.

Anschließend löscht sich der Task selbst (kein Touch-Loop). Seit der Hardware-Validierung (2026-11-04) gibt es für den Test keine Build-Variante mehr.

---

## 6. Tasks, Partitionen, sdkconfig, Variante

- **Tasks** (`tasks_def.h`): dieselben Werte wie beim Geschwisterboard (`tftUI` 8192 / Priorität 15 / Kern 1, USB-CDC-Client 4096 / 5 / Kern 0, UART RX 4096 / 10 / Kern 0 ...).
- **Partitionen** (`partitions_16mb.csv`): identisch: `nvs`, `otadata`, `app0` / `app1` je 5,5 MB, `flashfs` 4,5 MB, Factory-Zeile auskommentiert, Tabelle bei `0xC000`.
- **`sdkconfig.16mb.psram.wifi`**: identisch bis auf den Pfad der Partitionsdatei und den Kommentar zur Konsole (USB-Serial-JTAG als sekundäre Konsole, solange TinyUSB nicht installiert ist).
- **`sdkconfig.usb_cdc_device`**: identisch (sekundäre Konsole NONE, TinyUSB 2 CDC-Ports).
- **Variante** (`build_scripts/variants.py`): `16mb_wifi_fluidnc`, Build-Verzeichnis `build/s3_lcd_147b_16mb_wifi_fluidnc`, derselbe Optionsatz wie beim Geschwisterboard mit `ESP32_S3_LCD_1_47B=ON`. `common.py` benennt die Build-Konfiguration `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`. `FACTORY_VARIANTS = {}`.

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## Verwandte Dokumentation

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — Geschwisterboard (gemeinsame Struktur, vollständige Beschreibung)
- [Board_Support_Packages](Board_Support_Packages.md) — alle Boards
- [display_spi_drivers](display_spi_drivers.md) — ST7789-Wrapper
- [usb_cdc_device](usb_cdc_device.md) — nativer USB-CDC-Geräte-Client und Treiber
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — kleine UI-Stufe
- [Architektur der Anzeigetreiber](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Strategie für das Display-Dashboard und die UI-Stufen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
