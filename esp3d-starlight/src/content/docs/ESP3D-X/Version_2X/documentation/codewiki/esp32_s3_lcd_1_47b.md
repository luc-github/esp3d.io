---
title: "ESP32-S3-LCD-1.47B — Board Support Package"
---

# ESP32-S3-LCD-1.47B — Board Support Package

The **ESP32_S3_LCD_1_47B** BSP targets the Waveshare ESP32-S3-LCD-1.47B: an ESP32-S3R8 (8 MB octal PSRAM) with a W25Q128 16 MB flash, a 1.47" 172 × 320 IPS panel driven by an **ST7789** controller over SPI, **no touch**, a TF card slot wired in SDIO 4-bit mode and a native USB-C connector (GPIO19/20).

It is the touch-less sibling of the [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) and shares its whole software layout: small UI tier dashboard (`UI_TIER=SMALL`, `main/display/small_ui/`), CNC link on UART0, WiFi for the remote services, native USB in device role (USB CDC command client, see [usb_cdc_device](usb_cdc_device.md)). This page lists what differs; the shared parts (LVGL wiring, tasks, partitions, sdkconfig, variant) are described on the sibling page.

The BSP lives under `boards/ESP32_S3_LCD_1_47B/`. It uses the shared driver `disp_st7789` ([display_spi_drivers](display_spi_drivers.md)).

---

## 1. Hardware Specification

| Item | Value |
|---|---|
| SoC | ESP32-S3R8 (8 MB octal PSRAM on GPIO35-37) |
| Flash | W25Q128, 16 MB (`MEMORY_16_MB` mandatory) |
| Display | 1.47" IPS 172 × 320, ST7789, SPI (portrait), color inversion ON, visible area at column 34. Row 0 is the side opposite the USB-C connector |
| Touch | none |
| SD card | TF slot, SDIO 4-bit (SDMMC slot 1), 20 MHz (mount and listing confirmed on hardware 2026-11-04; higher frequencies not tested) |
| USB | Native USB-C on GPIO19/20. VBUS feeds VSYS through diode D1: the board cannot power a USB device, so no USB host role |
| CNC link | UART0, TX GPIO43 / RX GPIO44, 115200 bps |
| Buttons | BOOT (GPIO0, dashboard page button) and RESET |
| Unused on the board | RGB LED (GPIO38) |
| Factory app | none |

**Pin sources.** `board_config.h` was written from the Waveshare schematic (`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`, which does not name the LCD controller) and the user's board pinmap (2026-10-31). Both agree for the LCD data / control lines and the SD card, but the backlight is **GPIO48**, not the GPIO46 of the schematic (GPIO46 does not light it). The schematic may be another revision, so its other parts (QMI8658 IMU on GPIO47/48, battery ADC) are not trusted and not used. Pins, colors, inversion, 34 px offset and backlight were confirmed on hardware with the bring-up test on 2026-11-04.

### GPIO Pinout

| Function | GPIO | Notes |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | no MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| LCD backlight | 48 | active high, PWM capable (driven as a plain GPIO) |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| Page button | 0 | BOOT key, active low |
| USB D- / D+ | 19 / 20 | reserved, never reuse |

---

## 2. BSP Component Structure

Same files as the sibling board (see [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)). Differences:

- `components/bsp/CMakeLists.txt` requires `disp_st7789` (no `touch_axs5106`, no `esp_driver_i2c`).
- `board_config.h` has no `TOUCH_*` constants.
- `board_get_name()` returns `"ESP32-S3-LCD-1.47B"`, `board_get_version()` `"v1.0"`.

---

## 3. Build Configuration (`board_config.cmake`)

Same as the sibling board, except:

| Setting | Value |
|---|---|
| Root option | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON` (`UI_TIER=SMALL`), `OFF` with `BOARD_DISPLAY_TEST` |
| `TFT_TOUCH_SERVICE` | always `OFF` (no touch) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`, `USB_SERIAL_SERVICE=OFF` (VBUS cannot be powered), `BUZZER_SERVICE=OFF`, no hardware controls, `ESP3D_FALLBACK_MODE="1"`, sdkconfig defaults applied on the first configure only.

---

## 4. Board Initialization and LVGL

`board_init()` has the same three paths (display test / small UI / headless) and always returns `ESP_OK`. `init_display_and_lvgl()` is the sibling's sequence without the touch part:

1. `st7789_spi_configure()`: `SPI2_HOST`, 40 MHz, DMA auto, backlight GPIO48 active high, `SPI_ST7789_ORIENTATION_PORTRAIT`, `invert_colors = true` (IPS panel: the ST7789 needs inversion ON for true colors), `col_offset = 34`, RGB order.
2. `lv_init()`, `lv_display_create(172, 320)`, one internal DMA allocation split in two 20-line partial buffers (2 × 6880 bytes), RGB565 byte swap in the flush callback, `on_color_trans_done` → `lv_display_flush_ready()`, 20 ms `esp_timer` tick.

No LVGL input device is registered: the dashboard is driven by the BOOT key only (`UI_PAGE_BUTTON_PIN`, read by `main/display/small_ui/`).

---

## 5. Display Bring-up Test (`BOARD_DISPLAY_TEST`)

Same pattern as the sibling board, display part only:

1. Full red, green, blue, white (1 s each): colors and inversion.
2. Black, white left/right edges, 10-row red band at the top, 10-row blue band at the bottom: 34 px offset and vertical alignment.

The task then deletes itself (no touch loop). The test has no build variant any more since the hardware validation (2026-11-04).

---

## 6. Tasks, Partitions, sdkconfig, Variant

- **Tasks** (`tasks_def.h`): same values as the sibling board (`tftUI` 8192 / priority 15 / core 1, USB CDC client 4096 / 5 / core 0, UART RX 4096 / 10 / core 0...).
- **Partitions** (`partitions_16mb.csv`): identical: `nvs`, `otadata`, `app0` / `app1` 5.5 MB each, `flashfs` 4.5 MB, factory line commented out, table at `0xC000`.
- **`sdkconfig.16mb.psram.wifi`**: identical apart from the partition file path and the console comment (USB-Serial-JTAG as secondary console while TinyUSB is not installed).
- **`sdkconfig.usb_cdc_device`**: identical (secondary console NONE, TinyUSB 2 CDC ports).
- **Variant** (`build_scripts/variants.py`): `16mb_wifi_fluidnc`, build dir `build/s3_lcd_147b_16mb_wifi_fluidnc`, same option set as the sibling with `ESP32_S3_LCD_1_47B=ON`. `common.py` names the build configuration `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`. `FACTORY_VARIANTS = {}`.

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## Related Documentation

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — sibling board (shared layout, full description)
- [Board_Support_Packages](Board_Support_Packages.md) — all boards
- [display_spi_drivers](display_spi_drivers.md) — ST7789 wrapper
- [usb_cdc_device](usb_cdc_device.md) — native USB CDC device client and driver
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — Small UI tier
- [Display driver architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Display dashboard and UI tiers strategy](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
