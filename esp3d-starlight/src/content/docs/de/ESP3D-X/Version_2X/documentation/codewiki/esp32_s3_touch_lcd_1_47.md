---
title: "ESP32-S3-Touch-LCD-1.47 — Board Support Package"
---

# ESP32-S3-Touch-LCD-1.47 — Board Support Package

Das **ESP32_S3_TOUCH_LCD_1_47** BSP richtet sich an das Waveshare ESP32-S3-Touch-LCD-1.47: einen ESP32-S3R8 (8 MB Oktal-PSRAM) mit 16 MB Flash, ein 1.47" IPS-Panel mit 172 × 320, das von einem **JD9853**-Controller über SPI angesteuert wird, einen kapazitiven Touch-Controller **AXS5106L** über I²C, einen TF-Kartensteckplatz, der im SDIO-4-Bit-Modus verschaltet ist, und einen nativen USB-C-Anschluss (GPIO19/20).

Es ist eines der zwei Boards für **kleine Statusanzeigen** (zusammen mit seinem Schwesterboard [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)). Sie betreiben nicht die UI des CNC-Handbediengeräts: Mit `UI_TIER=SMALL` baut die Firmware das eigenständige schreibgeschützte Dashboard aus `main/display/small_ui/` (siehe [UI_Framework_&_Screens](UI_Framework_and_Screens.md)). Die CNC-Verbindung ist UART0; WiFi trägt die Remote-Dienste (WebUI, mDNS, SSDP); der native USB-Port ist ein USB-**Gerät** (USB-CDC-Befehlsclient, siehe [usb_cdc_device](usb_cdc_device.md)).

Das BSP befindet sich unter `boards/ESP32_S3_TOUCH_LCD_1_47/`. Es verwendet die gemeinsamen Treiber `disp_jd9853` ([display_spi_drivers](display_spi_drivers.md)) und `touch_axs5106` ([touch_drivers](touch_drivers.md)).

---

## Inhaltsverzeichnis

1. [Hardware-Spezifikation](#1-hardware-spezifikation)
2. [BSP-Komponentenstruktur](#2-bsp-komponentenstruktur)
3. [Build-Konfiguration (`board_config.cmake`)](#3-build-konfiguration-board_configcmake)
4. [Board-Initialisierung](#4-board-initialisierung)
5. [Display und LVGL](#5-display-und-lvgl)
6. [Touch](#6-touch)
7. [Display-Bring-up-Test (`BOARD_DISPLAY_TEST`)](#7-display-bring-up-test-board_display_test)
8. [FreeRTOS-Task-Layout](#8-freertos-task-layout)
9. [Flash-Partitions-Layout](#9-flash-partitions-layout)
10. [sdkconfig-Dateien](#10-sdkconfig-dateien)
11. [Build-Skripte und Variante](#11-build-skripte-und-variante)
12. [Unterschiede zum ESP32-S3-LCD-1.47B](#12-unterschiede-zum-esp32-s3-lcd-147b)

---

## 1. Hardware-Spezifikation

| Element | Wert |
|---|---|
| SoC | ESP32-S3R8 (Dual-Core, 240 MHz, 8 MB Oktal-PSRAM auf GPIO35-37) |
| Flash | 16 MB (`MEMORY_16_MB` ist verpflichtend: `board_config.cmake` bricht sonst mit einem fatalen Fehler ab) |
| Display | 1.47" IPS 172 × 320, JD9853, SPI (Hochformat), Farbinversion ON, sichtbarer Bereich ab Spalte 34 des 240-Spalten-Controller-RAM |
| Touch | AXS5106L, I²C-Adresse `0x63`, neue API `driver/i2c_master.h` |
| SD-Karte | TF-Steckplatz, SDIO 4-Bit (SDMMC-Slot 1), 20 MHz, kein Card-Detect-Pin |
| USB | Nativer USB-C auf GPIO19 (D-) / GPIO20 (D+), nur USB-Geräterolle (kein USB-OTG-Host) |
| CNC-Verbindung | UART0, TX GPIO43 / RX GPIO44, 115200 bps (auch die primäre Konsole) |
| Tasten | BOOT (GPIO0, nach dem Booten als Seitentaste des Dashboards verwendet) und RESET |
| Buzzer, Encoder, Schalter, Potentiometer | keine |
| Factory-App | keine |

Quellen in `board_config.h` angegeben: die Pin-Definition von Waveshare und die ESP3D-3.x-PlatformIO-Umgebung `waveshare_s3_touch_lcd147`. Die LCD-Pins, Farben, Inversion, der Spaltenversatz, die vertikale Ausrichtung, die Touch-Verschaltung und die Touch-Zuordnung im Hochformat wurden am 2026-10-31 mit dem Bring-up-Test an der Hardware bestätigt.

### GPIO-Pinbelegung

| Funktion | GPIO | Hinweise |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | kein MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| LCD-Backlight | 46 | aktiv hoch, einfacher GPIO (ein/aus) |
| Touch SDA / SCL | 42 / 41 | I²C-Port 0, 400 kHz, interne Pull-ups |
| Touch RST / INT | 47 / 48 | INT wird nicht verwendet (Polling) |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| Seitentaste | 0 | BOOT-Taste, aktiv low, externer Pull-up |
| USB D- / D+ | 19 / 20 | reserviert, niemals wiederverwenden |

---

## 2. BSP-Komponentenstruktur

```
boards/ESP32_S3_TOUCH_LCD_1_47/
├── board_config.cmake            # Board selection, forced options, sdkconfig defaults
├── flash_params.json             # esptool parameters (esp32s3, dio, 80m)
├── partitions_16mb.csv           # Dual OTA + flashfs (no factory)
├── sdkconfig.16mb.psram.wifi     # Main sdkconfig defaults
├── sdkconfig.usb_cdc_device      # Added when USB_CDC_DEVICE_SERVICE=ON
├── build_scripts/
│   ├── build_one.py              # CLI: build one variant
│   ├── common.py                 # Build pipeline (same layout as the other boards)
│   └── variants.py               # Variant matrix (one variant)
└── components/bsp/
    ├── CMakeLists.txt            # REQUIRES disp_jd9853, touch_axs5106, lvgl, esp_driver_i2c...
    ├── board_config.h            # Pins, LCD geometry, SD, UART, touch constants
    ├── board_init.c / .h         # board_init(), LVGL setup, bring-up test
    ├── lv_conf.h                 # LVGL 9.6 configuration of the small UI tier
    ├── sd_def.h                  # esp3dSdConfig (SDIO 4-bit)
    ├── serial_def.h              # extern esp3dSerialConfig
    └── tasks_def.h               # Task stacks, priorities, cores, buffer sizes
```

`board_init.h` stellt die gemeinsame BSP-Schnittstelle bereit: `board_init()`, `board_get_name()` (`"ESP32-S3-Touch-LCD-1.47"`), `board_get_version()` (`"v1.0"`) und, in Small-UI-Builds, `get_lvgl_display()` / `get_lvgl_lock()`, die von `main/display/small_ui/` verwendet werden.

---

## 3. Build-Konfiguration (`board_config.cmake`)

Aktiv, wenn die Root-Option `ESP32_S3_TOUCH_LCD_1_47` auf ON steht:

| Einstellung | Wert | Warum |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | der USB-C liegt an den nativen Pins und diese sind frei: Opt-in wird von `cmake/sanity_check.cmake` geprüft |
| `EXTRA_COMPONENT_DIRS` | `+ hardware/drivers_usb_device`, wenn `USB_CDC_DEVICE_SERVICE=ON` | TinyUSB-Treiberkomponente |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi` (+ `sdkconfig.usb_cdc_device`) | wird nur beim ersten Konfigurieren angewendet (noch kein `build/sdkconfig`): Das Umschalten von `USB_CDC_DEVICE_SERVICE` erfordert ein leeres Build-Verzeichnis |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`, `UI_TIER=SMALL` | Dashboard der Small-UI-Stufe |
| dasselbe, mit `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | der Test steuert das LCD und den Touch ohne LVGL; `-DBOARD_DISPLAY_TEST=1` wird hinzugefügt |
| `BUZZER_SERVICE` | `OFF` | kein Buzzer |
| `USB_SERIAL_SERVICE` | `OFF` | der USB-C geht an einen PC: kein USB-Host |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | keine physischen Bedienelemente (die Seitentaste wird vom Small-UI selbst gelesen) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | bleibt in WiFi STA, wenn die Verbindung fehlschlägt (kein AP-Fallback) |

---

## 4. Board-Initialisierung

`board_init()` wählt zur Compile-Zeit einen von drei Pfaden und gibt immer `ESP_OK` zurück: Ein Display-Fehler darf den Rest der Firmware niemals stoppen (WiFi, CNC-Verbindung und USB bleiben funktionsfähig).

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|ja| TEST["display_test_start()\nLCD- und Touch-Testtask, ohne LVGL"]
    T -->|nein| S{"ESP3D_UI_SMALL?"}
    S -->|ja| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|nein| HL["Headless: nur Logging"]
    UI -->|"Fehler"| NOUI["UI bleibt aus\nget_lvgl_display() gibt NULL zurück"]
    TEST --> OK["return ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. Display und LVGL

`init_display_and_lvgl()` (nur in Small-UI-Builds):

1. `jd9853_spi_configure()` mit `SPI2_HOST`, 40 MHz (`LCD_SPI_CLOCK_HZ`, konservativ: die Waveshare-Demo läuft mit 80 MHz), DMA auto, Backlight GPIO46 aktiv hoch, `SPI_JD9853_ORIENTATION_PORTRAIT`, `invert_colors = true`, `col_offset = 34`, RGB-Reihenfolge. `max_transfer_sz` = ein LVGL-Puffer.
2. `lv_init()`, `lv_display_create(172, 320)`.
3. **Ein** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` über `2 × 172 × 20 × 2` Byte (2 × 6880 Byte), aufgeteilt in zwei partielle Render-Puffer (`LCD_BUFFER_LINES_NB = 20`). Bei einem Fehler werden die gesamte freie Speichermenge und der größte freie Block geloggt und das Display wird gelöscht.
4. Flush-Callback: `lv_draw_sw_rgb565_swap()` (RGB565 wird auf SPI MSB-first übertragen), dann `esp_lcd_panel_draw_bitmap()`. Der SPI-Callback `on_color_trans_done` ruft `lv_display_flush_ready()` auf.
5. `esp_timer` mit periodischem Tick von `LVGL_TICK_PERIOD_MS` (20 ms).
6. Touch (Abschnitt 6). Ein Touch-Fehler behält das Display bei ("display only").

Der LVGL-Task selbst (`tftUI`, Kern 1) und die Dashboard-Seiten gehören zu `main/display/small_ui/` (`ESP3DSmallUi`). Das Small-UI liest die BOOT-Taste (`UI_PAGE_BUTTON_PIN`, GPIO0), um die Seite zu wechseln.

`components/bsp/lv_conf.h` ist die Konfiguration der Small-UI-Stufe (eingebaute Montserrat-Schriften, kleines `LV_MEM_SIZE`); `CONFIG_LV_CONF_SKIP=n` in der sdkconfig hält sie mit LVGL 9.6 in Kraft.

---

## 6. Touch

`init_touch()` erzeugt den I²C-Bus selbst mit der neuen API (`i2c_new_master_bus()`, Port 0, SDA 42, SCL 41, interne Pull-ups, Glitch-Filter 7) und gibt den Handle an `touch_axs5106_configure()` weiter:

| Feld | Wert |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT` (`0x63`) |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false` (Hochformat-Zuordnung an der Hardware bestätigt: nur X gespiegelt) |
| `x_max` / `y_max` | 172 / 320 |

Bei Erfolg wird ein LVGL-Pointer-Eingabegerät registriert (`touch_read_cb()` → `touch_axs5106_read()`, abgefragt, INT-Pin nicht verwendet). Das aktuelle Dashboard ist schreibgeschützt und hat kein Touch-Widget: Das Pointer-Gerät ist für eine spätere Verwendung vorbereitet.

Da dieses Board die neue I²C-Master-API verwendet, darf in derselben Firmware keine veraltete Komponente `driver/i2c.h` eingebunden werden (siehe [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)).

---

## 7. Display-Bring-up-Test (`BOARD_DISPLAY_TEST`)

Ein Hardwaretest der LCD- und Touch-Treiber, ausgeführt von `board_init()` aus ohne LVGL (Root-`OPTION(BOARD_DISPLAY_TEST)`; er hat seit der Hardware-Validierung keine Build-Variante mehr). Die Puffer liegen im statischen internen RAM (`172 × 20` Pixel Füllpuffer, 4 × 4 Punktpuffer); die Farben werden wie im LVGL-Pfad byte-getauscht.

| Schritt | Bildschirm | Prüfungen |
|---|---|---|
| 1 | Voll rot, grün, blau, weiß (je 1 s) | Farben, Inversion |
| 2 | Schwarz, weiße linke/rechte Ränder, 10-Zeilen-rotes Band oben, 10-Zeilen-blaues Band unten | 34 px Spaltenversatz, vertikaler Versatz (eine umlaufende Zeile in der Farbe des anderen Bands). Abgerundete Glas-Ecken verdecken die Eckpixel: erwartet |
| 3 | 30 × 30 Quadrat in der Mitte, grün, wenn der Touch-Controller geantwortet hat, sonst rot | Touch-Verschaltung |
| 4 | Jeder Touch zeichnet einen weißen 4 × 4 Punkt | Touch-Zuordnung vs. Display |

Der Test-Task (`disp_test`, 3072 Byte, Priorität 1) wartet 50 ms, bevor er den gemeinsamen Füllpuffer neu füllt, denn die Übertragungen werden asynchron in die Warteschlange gestellt (ein voller Bildschirm bei 40 MHz dauert etwa 25 ms).

---

## 8. FreeRTOS-Task-Layout

Aus `components/bsp/tasks_def.h`:

| Task | Stack (Byte) | Priorität | Kern |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI` (LVGL-Task des Small-UI) | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task` (UART0) | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task` (USB-CDC-Befehlsclient) | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| Socket-/WebSocket-Tasks (falls aktiviert) | 4096 / 8192 | 5 | 0 |
| HTTP-Server | 8192 | (ESP-IDF) | |

Andere Werte: `STREAM_CHUNK_SIZE` 8192 (8 MB PSRAM), `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512, HTTP-Upload Lesen/Schreiben 4096 (PSRAM). Der TinyUSB-Task läuft auf Kern 0 (`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`).

---

## 9. Flash-Partitions-Layout

`partitions_16mb.csv`, Partitionstabelle bei `0xC000` (`CONFIG_PARTITION_TABLE_OFFSET=0xC000`, 48 KB Bootloader-Bereich):

| Name | Typ | Offset | Größe |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

Die Zeile `factory` (`0xFA0000`, 384 KB) ist auskommentiert: Auf diesem Board gibt es keine Factory-App. Keine `ui_resources`-Partition: Das Small-UI verwendet nur die in LVGL eingebauten Schriften und Symbole.

---

## 10. sdkconfig-Dateien

**`sdkconfig.16mb.psram.wifi`** (Standardwerte):

- Flash 16 MB QIO, 240-MHz-CPU, `-Os`, C++-Exceptions.
- PSRAM 8 MB Octal mit 80 MHz, malloc aus dem PSRAM (intern unterhalb 4096 Bytes), WiFi-/lwIP-Puffer im PSRAM. `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` sind nicht gesetzt (16-KB-IRAM-Sicherheitsbeschränkung).
- IRAM-ISR: UART bleibt; SPI-Master/-Slave, SPI-Bus-Sperre und GPTimer-ISR aus dem IRAM ausgelagert (der LCD-SPI-Bus funktioniert ohne sie, validiert mit dem Bring-up-Test).
- `CONFIG_LV_CONF_SKIP=n` (das `lv_conf.h` des Boards verwenden).
- HTTPS-Server- und WebSocket-Unterstützung, `HTTPD_MAX_REQ_HDR_LEN` 1024.
- Konsole auf UART0, sekundäre Konsole auf USB-Serial-JTAG (Flashen / Überwachung über USB, solange TinyUSB nicht installiert ist).
- `LWIP_SNTP_MAX_SERVERS=3`, `FATFS_LFN_STACK`, `FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4` (Gcode-Host), Protokollierungsstufe standardmäßig NONE, mit kompiliertem VERBOSE.

**`sdkconfig.usb_cdc_device`** (angehängt, wenn `USB_CDC_DEVICE_SERVICE=ON` ist):

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`: Sobald TinyUSB den USB-PHY besitzt, geht die Ausgabe über USB-Serial-JTAG ins Leere. Die Konsole geht niemals an einen TinyUSB-CDC-Port.
- TinyUSB: `CDC_COUNT=2` (CDC #0 Befehle, CDC #1 Logs), RX-/TX-Puffer 512 Bytes, Strings `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`, Standardwerte für Espressif-VID und TinyUSB-PID, Task auf Kern 0.

Wenn TinyUSB installiert ist, entfällt der Auto-Reset von esptool über USB: Zum Flashen sind BOOT + RESET erforderlich (siehe [usb_cdc_device](usb_cdc_device.md)).

---

## 11. Build-Skripte und Variante

`build_scripts/` folgt dem Layout der anderen Boards (`build_one.py`, `common.py`, `variants.py`, siehe zum Beispiel [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)). `common.py` nennt die Build-Konfiguration `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`.

| Variante | Build-Verzeichnis | Aktivierte Optionen |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`, `MEMORY_16_MB`, `PSRAM_8_MB`, `TARGET_FW_FLUIDNC`, `SERIAL_SERVICE`, `USB_CDC_DEVICE_SERVICE`, `WIFI_SERVICE`, `DISABLE_SERIAL_AUTHENTICATION`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `WEB_SERVICES`, `WEBUI_SERVER`, `UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`: kein Factory-Build.

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. Unterschiede zum ESP32-S3-LCD-1.47B

| | ESP32-S3-Touch-LCD-1.47 (dieses Board) | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| LCD-Controller | JD9853 (`disp_jd9853`, eigener Panel-Treiber) | ST7789 (`disp_st7789`, ESP-IDF-Panel-Treiber) |
| Touch | AXS5106L | keine |
| LCD-Pins (SCLK/MOSI/CS/DC/RST/BL) | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| SD-Pins (CMD/CLK/D0-D3) | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| Hostname | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

Alles andere (SoC, Flash, Partitionen, UART, Page-Button, LVGL-Verdrahtung, Tasks, Variante, USB-CDC-Gerät) ist identisch.

---

## Verwandte Dokumentation

- [Board_Support_Packages](Board_Support_Packages.md) — alle Boards
- [display_spi_drivers](display_spi_drivers.md) — JD9853-Treiber
- [touch_drivers](touch_drivers.md) — AXS5106L-Treiber
- [usb_cdc_device](usb_cdc_device.md) — nativer USB-CDC-Geräteclient und Treiber
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — kleine UI-Ebene
- [Architektur der Anzeigetreiber](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Strategie für Display-Dashboard und UI-Ebenen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [Untersuchung zum USB-CDC-Geräteclient](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [Migration zur neuen I²C-API](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
