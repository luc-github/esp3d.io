---
title: "ESP32-S3-Touch-LCD-1.47 — Board Support Package"
---

# ESP32-S3-Touch-LCD-1.47 — Board Support Package

The **ESP32_S3_TOUCH_LCD_1_47** BSP targets the Waveshare ESP32-S3-Touch-LCD-1.47: an ESP32-S3R8 (8 MB octal PSRAM) with 16 MB flash, a 1.47" 172 × 320 IPS panel driven by a **JD9853** controller over SPI, an **AXS5106L** capacitive touch controller over I²C, a TF card slot wired in SDIO 4-bit mode and a native USB-C connector (GPIO19/20).

It is one of the two **small status display** boards (with its sibling [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)). They do not run the pendant UI: with `UI_TIER=SMALL` the firmware builds the self-contained read-only dashboard of `main/display/small_ui/` (see [UI_Framework_&_Screens](UI_Framework_and_Screens.md)). The CNC link is UART0; WiFi carries the remote services (WebUI, mDNS, SSDP); the native USB port is a USB **device** (USB CDC command client, see [usb_cdc_device](usb_cdc_device.md)).

The BSP lives under `boards/ESP32_S3_TOUCH_LCD_1_47/`. It uses the shared drivers `disp_jd9853` ([display_spi_drivers](display_spi_drivers.md)) and `touch_axs5106` ([touch_drivers](touch_drivers.md)).

---

## Table of Contents

1. [Hardware Specification](#1-hardware-specification)
2. [BSP Component Structure](#2-bsp-component-structure)
3. [Build Configuration (`board_config.cmake`)](#3-build-configuration-board_configcmake)
4. [Board Initialization](#4-board-initialization)
5. [Display and LVGL](#5-display-and-lvgl)
6. [Touch](#6-touch)
7. [Display Bring-up Test (`BOARD_DISPLAY_TEST`)](#7-display-bring-up-test-board_display_test)
8. [FreeRTOS Task Layout](#8-freertos-task-layout)
9. [Flash Partition Layout](#9-flash-partition-layout)
10. [sdkconfig Files](#10-sdkconfig-files)
11. [Build Scripts and Variant](#11-build-scripts-and-variant)
12. [Differences from the ESP32-S3-LCD-1.47B](#12-differences-from-the-esp32-s3-lcd-147b)

---

## 1. Hardware Specification

| Item | Value |
|---|---|
| SoC | ESP32-S3R8 (dual core, 240 MHz, 8 MB octal PSRAM on GPIO35-37) |
| Flash | 16 MB (`MEMORY_16_MB` is mandatory: `board_config.cmake` stops with a fatal error otherwise) |
| Display | 1.47" IPS 172 × 320, JD9853, SPI (portrait), color inversion ON, visible area at column 34 of the 240-column controller RAM |
| Touch | AXS5106L, I²C address `0x63`, new `driver/i2c_master.h` API |
| SD card | TF slot, SDIO 4-bit (SDMMC slot 1), 20 MHz, no card-detect pin |
| USB | Native USB-C on GPIO19 (D-) / GPIO20 (D+), USB device role only (no USB OTG host) |
| CNC link | UART0, TX GPIO43 / RX GPIO44, 115200 bps (also the primary console) |
| Buttons | BOOT (GPIO0, used as the dashboard page button once booted) and RESET |
| Buzzer, encoder, switch, potentiometer | none |
| Factory app | none |

Sources quoted in `board_config.h`: the Waveshare pin definition and the ESP3D 3.x PlatformIO environment `waveshare_s3_touch_lcd147`. The LCD pins, colors, inversion, column offset, vertical alignment, touch wiring and portrait touch mapping were confirmed on hardware on 2026-10-31 with the bring-up test.

### GPIO Pinout

| Function | GPIO | Notes |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | no MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| LCD backlight | 46 | active high, plain GPIO (on/off) |
| Touch SDA / SCL | 42 / 41 | I²C port 0, 400 kHz, internal pull-ups |
| Touch RST / INT | 47 / 48 | INT is not used (polling) |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| Page button | 0 | BOOT key, active low, external pull-up |
| USB D- / D+ | 19 / 20 | reserved, never reuse |

---

## 2. BSP Component Structure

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

`board_init.h` exposes the common BSP interface: `board_init()`, `board_get_name()` (`"ESP32-S3-Touch-LCD-1.47"`), `board_get_version()` (`"v1.0"`) and, in small UI builds, `get_lvgl_display()` / `get_lvgl_lock()` used by `main/display/small_ui/`.

---

## 3. Build Configuration (`board_config.cmake`)

Active when the root option `ESP32_S3_TOUCH_LCD_1_47` is ON:

| Setting | Value | Why |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | the USB-C is on the native pins and they are free: opt-in checked by `cmake/sanity_check.cmake` |
| `EXTRA_COMPONENT_DIRS` | `+ hardware/drivers_usb_device` when `USB_CDC_DEVICE_SERVICE=ON` | TinyUSB driver component |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi` (+ `sdkconfig.usb_cdc_device`) | applied only on the first configure (no `build/sdkconfig` yet): toggling `USB_CDC_DEVICE_SERVICE` needs a clean build directory |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`, `UI_TIER=SMALL` | small UI tier dashboard |
| same, with `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | the test drives the LCD and the touch without LVGL; `-DBOARD_DISPLAY_TEST=1` is added |
| `BUZZER_SERVICE` | `OFF` | no buzzer |
| `USB_SERIAL_SERVICE` | `OFF` | the USB-C goes to a PC: no USB host |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | no physical controls (the page button is read by the small UI itself) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | stays in WiFi STA when the connection fails (no AP fallback) |

---

## 4. Board Initialization

`board_init()` picks one of three paths at compile time and always returns `ESP_OK`: a display failure must never stop the rest of the firmware (WiFi, CNC link, USB keep working).

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|yes| TEST["display_test_start()\nLCD + touch test task, no LVGL"]
    T -->|no| S{"ESP3D_UI_SMALL?"}
    S -->|yes| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|no| HL["headless: log only"]
    UI -->|"failure"| NOUI["UI stays off\nget_lvgl_display() returns NULL"]
    TEST --> OK["return ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. Display and LVGL

`init_display_and_lvgl()` (small UI builds only):

1. `jd9853_spi_configure()` with `SPI2_HOST`, 40 MHz (`LCD_SPI_CLOCK_HZ`, conservative: the Waveshare demo runs at 80 MHz), DMA auto, backlight GPIO46 active high, `SPI_JD9853_ORIENTATION_PORTRAIT`, `invert_colors = true`, `col_offset = 34`, RGB order. `max_transfer_sz` = one LVGL buffer.
2. `lv_init()`, `lv_display_create(172, 320)`.
3. **One** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` of `2 × 172 × 20 × 2` bytes (2 × 6880 bytes), split in two partial render buffers (`LCD_BUFFER_LINES_NB = 20`). On failure the total free and largest free block are logged and the display is deleted.
4. Flush callback: `lv_draw_sw_rgb565_swap()` (RGB565 goes MSB first on SPI) then `esp_lcd_panel_draw_bitmap()`. The SPI `on_color_trans_done` callback calls `lv_display_flush_ready()`.
5. `esp_timer` periodic tick of `LVGL_TICK_PERIOD_MS` (20 ms).
6. Touch (section 6). A touch failure keeps the display ("display only").

The LVGL task itself (`tftUI`, core 1) and the dashboard pages belong to `main/display/small_ui/` (`ESP3DSmallUi`). The small UI reads the BOOT key (`UI_PAGE_BUTTON_PIN`, GPIO0) to change page.

`components/bsp/lv_conf.h` is the small UI tier configuration (built-in Montserrat fonts, small `LV_MEM_SIZE`); `CONFIG_LV_CONF_SKIP=n` in the sdkconfig keeps it in effect with LVGL 9.6.

---

## 6. Touch

`init_touch()` creates the I²C bus itself with the new API (`i2c_new_master_bus()`, port 0, SDA 42, SCL 41, internal pull-ups, glitch filter 7) and passes the handle to `touch_axs5106_configure()`:

| Field | Value |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT` (`0x63`) |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false` (portrait mapping confirmed on hardware: X mirrored only) |
| `x_max` / `y_max` | 172 / 320 |

On success an LVGL pointer input device is registered (`touch_read_cb()` → `touch_axs5106_read()`, polled, INT pin unused). The current dashboard is read-only and has no touch widget: the pointer device is ready for future use.

Because this board uses the new I²C master API, no legacy `driver/i2c.h` component may be linked in the same firmware (see [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)).

---

## 7. Display Bring-up Test (`BOARD_DISPLAY_TEST`)

A hardware test of the LCD and touch drivers, run from `board_init()` without LVGL (root `OPTION(BOARD_DISPLAY_TEST)`; it has no build variant any more since the hardware validation). Buffers are static internal RAM (`172 × 20` pixels fill buffer, 4 × 4 dot buffer); colors are byte-swapped like the LVGL path.

| Step | Screen | Checks |
|---|---|---|
| 1 | Full red, green, blue, white (1 s each) | colors, inversion |
| 2 | Black, white left/right edges, 10-row red band at the top, 10-row blue band at the bottom | 34 px column offset, vertical offset (a wrapped line of the other band's color). Rounded glass corners hide the corner pixels: expected |
| 3 | 30 × 30 center square, green if the touch controller answered, red otherwise | touch wiring |
| 4 | Each touch draws a white 4 × 4 dot | touch mapping vs display |

The test task (`disp_test`, 3072 bytes, priority 1) waits 50 ms before refilling the shared fill buffer, because transfers are queued asynchronously (a full screen at 40 MHz takes about 25 ms).

---

## 8. FreeRTOS Task Layout

From `components/bsp/tasks_def.h`:

| Task | Stack (bytes) | Priority | Core |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI` (small UI LVGL task) | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task` (UART0) | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task` (USB CDC command client) | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| socket / WebSocket tasks (if enabled) | 4096 / 8192 | 5 | 0 |
| HTTP server | 8192 | (ESP-IDF) | |

Other values: `STREAM_CHUNK_SIZE` 8192 (8 MB PSRAM), `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512, HTTP upload read/write 4096 (PSRAM). The TinyUSB task runs on core 0 (`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`).

---

## 9. Flash Partition Layout

`partitions_16mb.csv`, partition table at `0xC000` (`CONFIG_PARTITION_TABLE_OFFSET=0xC000`, 48 KB bootloader area):

| Name | Type | Offset | Size |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

The `factory` line (`0xFA0000`, 384 KB) is commented out: there is no factory app on this board. No `ui_resources` partition: the small UI uses only LVGL built-in fonts and symbols.

---

## 10. sdkconfig Files

**`sdkconfig.16mb.psram.wifi`** (main defaults):

- Flash 16 MB QIO, 240 MHz CPU, `-Os`, C++ exceptions.
- PSRAM 8 MB octal at 80 MHz, malloc from PSRAM (internal below 4096 bytes), WiFi / lwIP buffers in PSRAM. `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` are not set (16 KB IRAM-safe constraint).
- IRAM ISRs: UART kept; SPI master / slave, SPI bus lock and GPTimer ISRs moved out of IRAM (the LCD SPI bus works without them, validated with the bring-up test).
- `CONFIG_LV_CONF_SKIP=n` (use the board `lv_conf.h`).
- HTTPS server and WebSocket support, `HTTPD_MAX_REQ_HDR_LEN` 1024.
- Console on UART0, secondary console on USB-Serial-JTAG (flashing / monitoring over USB while TinyUSB is not installed).
- `LWIP_SNTP_MAX_SERVERS=3`, `FATFS_LFN_STACK`, `FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4` (gcode host), log level NONE by default with VERBOSE compiled in.

**`sdkconfig.usb_cdc_device`** (appended when `USB_CDC_DEVICE_SERVICE=ON`):

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`: once TinyUSB owns the USB PHY, USB-Serial-JTAG output would go nowhere. The console never goes to a TinyUSB CDC port.
- TinyUSB: `CDC_COUNT=2` (CDC #0 commands, CDC #1 logs), RX / TX buffers 512 bytes, strings `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`, Espressif VID and TinyUSB PID defaults, task on core 0.

With TinyUSB installed, esptool auto-reset over USB is gone: flashing needs BOOT + RESET (see [usb_cdc_device](usb_cdc_device.md)).

---

## 11. Build Scripts and Variant

`build_scripts/` follows the layout of the other boards (`build_one.py`, `common.py`, `variants.py`, see for example [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)). `common.py` names the build configuration `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`.

| Variant | Build dir | Options turned ON |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`, `MEMORY_16_MB`, `PSRAM_8_MB`, `TARGET_FW_FLUIDNC`, `SERIAL_SERVICE`, `USB_CDC_DEVICE_SERVICE`, `WIFI_SERVICE`, `DISABLE_SERIAL_AUTHENTICATION`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `WEB_SERVICES`, `WEBUI_SERVER`, `UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`: no factory build.

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. Differences from the ESP32-S3-LCD-1.47B

| | ESP32-S3-Touch-LCD-1.47 (this board) | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| LCD controller | JD9853 (`disp_jd9853`, own panel driver) | ST7789 (`disp_st7789`, ESP-IDF panel driver) |
| Touch | AXS5106L | none |
| LCD pins (SCLK/MOSI/CS/DC/RST/BL) | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| SD pins (CMD/CLK/D0-D3) | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| Hostname | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

Everything else (SoC, flash, partitions, UART, page button, LVGL wiring, tasks, variant, USB CDC device) is the same.

---

## Related Documentation

- [Board_Support_Packages](Board_Support_Packages.md) — all boards
- [display_spi_drivers](display_spi_drivers.md) — JD9853 driver
- [touch_drivers](touch_drivers.md) — AXS5106L driver
- [usb_cdc_device](usb_cdc_device.md) — native USB CDC device client and driver
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — Small UI tier
- [Display driver architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Display dashboard and UI tiers strategy](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [USB CDC device client study](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [I²C new API migration](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Memory constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
