---
title: "ESP32-S3-LCD-1.47B — Paquete de soporte de placa"
---

# ESP32-S3-LCD-1.47B — Paquete de soporte de placa

El BSP **ESP32_S3_LCD_1_47B** está dirigido a la Waveshare ESP32-S3-LCD-1.47B: un ESP32-S3R8 (PSRAM octal de 8 MB) con una memoria flash W25Q128 de 16 MB, un panel IPS de 1,47" de 172 × 320 controlado por un controlador **ST7789** por SPI, **sin pantalla táctil**, una ranura para tarjeta TF conectada en modo SDIO de 4 bits y un conector USB-C nativo (GPIO19/20).

Es el hermano sin pantalla táctil de [ESP32-S3-Touch-LCD-1.47](esp32_s3_touch_lcd_1_47.md) y comparte con él toda su organización de software: dashboard del nivel de UI pequeña (`UI_TIER=SMALL`, `main/display/small_ui/`), enlace CNC en UART0, WiFi para los servicios remotos, USB nativo en rol de dispositivo (cliente de comandos USB CDC, ver [usb_cdc_device](usb_cdc_device.md)). Esta página lista lo que difiere; las partes compartidas (conexión de LVGL, tareas, particiones, sdkconfig, variante) se describen en la página hermana.

El BSP se encuentra en `boards/ESP32_S3_LCD_1_47B/`. Utiliza el controlador compartido `disp_st7789` ([display_spi_drivers](display_spi_drivers.md)).

---

## 1. Especificación de hardware

| Elemento | Valor |
|---|---|
| SoC | ESP32-S3R8 (PSRAM octal de 8 MB en GPIO35-37) |
| Memoria flash | W25Q128, 16 MB (`MEMORY_16_MB` obligatorio) |
| Pantalla | IPS de 1,47" 172 × 320, ST7789, SPI (vertical), inversión de colores activada, área visible en la columna 34. La fila 0 es el lado opuesto al conector USB-C |
| Táctil | ninguno |
| Tarjeta SD | Ranura TF, SDIO de 4 bits (ranura SDMMC 1), 20 MHz (montaje y listado confirmados en hardware el 2026-11-04; frecuencias superiores sin probar) |
| USB | USB-C nativo en GPIO19/20. VBUS alimenta VSYS a través del diodo D1: la placa no puede alimentar un dispositivo USB, por lo que no hay rol de host USB |
| Enlace CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps |
| Botones | BOOT (GPIO0, botón de página del dashboard) y RESET |
| Sin usar en la placa | LED RGB (GPIO38) |
| App de fábrica | ninguna |

**Origen de los pines.** `board_config.h` se escribió a partir del esquema de la Waveshare (`ESP32-S3-LCD-1.47B_schematic_diagram.pdf`, que no indica el nombre del controlador LCD) y del pinmap de la placa del usuario (2026-10-31). Ambos coinciden en las líneas de datos / control del LCD y en la tarjeta SD, pero la retroiluminación es **GPIO48**, no el GPIO46 del esquema (GPIO46 no la enciende). El esquema puede corresponder a otra revisión, por lo que sus otras partes (IMU QMI8658 en GPIO47/48, ADC de la batería) no se consideran fiables y no se usan. Los pines, los colores, la inversión, el desplazamiento de 34 px y la retroiluminación se confirmaron en hardware con la prueba de puesta en marcha el 2026-11-04.

### Asignación de pines GPIO

| Función | GPIO | Notas |
|---|---|---|
| LCD SCLK | 40 | SPI2_HOST |
| LCD MOSI | 45 | sin MISO |
| LCD CS | 42 | |
| LCD DC | 41 | |
| LCD RST | 39 | |
| Retroiluminación del LCD | 48 | activa en nivel alto, capaz de PWM (controlada como un GPIO normal) |
| SD CMD / CLK | 15 / 14 | |
| SD D0 / D1 / D2 / D3 | 16 / 18 / 17 / 21 | |
| UART TX / RX | 43 / 44 | UART0 |
| Botón de página | 0 | Tecla BOOT, activa en nivel bajo |
| USB D- / D+ | 19 / 20 | reservado, no reutilizar nunca |

---

## 2. Estructura de los componentes del BSP

Los mismos archivos que la placa hermana (ver [esp32_s3_touch_lcd_1_47 §2](esp32_s3_touch_lcd_1_47.md#2-bsp-component-structure)). Diferencias:

- `components/bsp/CMakeLists.txt` requiere `disp_st7789` (sin `touch_axs5106`, sin `esp_driver_i2c`).
- `board_config.h` no tiene constantes `TOUCH_*`.
- `board_get_name()` devuelve `"ESP32-S3-LCD-1.47B"`, `board_get_version()` `"v1.0"`.

---

## 3. Configuración de compilación (`board_config.cmake`)

Igual que la placa hermana, excepto:

| Ajuste | Valor |
|---|---|
| Opción raíz | `ESP32_S3_LCD_1_47B` |
| `TFT_TARGET` | `ESP32_S3_LCD_1_47B` |
| `TFT_UI_SERVICE` | `ON` (`UI_TIER=SMALL`), `OFF` con `BOARD_DISPLAY_TEST` |
| `TFT_TOUCH_SERVICE` | siempre `OFF` (sin pantalla táctil) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-LCD-147B"` |

`BOARD_USB_CDC_DEVICE_SUPPORTED=ON`, `USB_SERIAL_SERVICE=OFF` (VBUS no se puede alimentar), `BUZZER_SERVICE=OFF`, sin controles de hardware, `ESP3D_FALLBACK_MODE="1"`, los valores predeterminados de sdkconfig se aplican solo en la primera configuración.

---

## 4. Inicialización de la placa y LVGL

`board_init()` tiene los mismos tres caminos (prueba de pantalla / UI pequeña / headless) y siempre devuelve `ESP_OK`. `init_display_and_lvgl()` sigue la secuencia de la placa hermana sin la parte táctil:

1. `st7789_spi_configure()`: `SPI2_HOST`, 40 MHz, DMA automático, retroiluminación GPIO48 activa en nivel alto, `SPI_ST7789_ORIENTATION_PORTRAIT`, `invert_colors = true` (panel IPS: el ST7789 necesita la inversión activada para obtener colores reales), `col_offset = 34`, orden RGB.
2. `lv_init()`, `lv_display_create(172, 320)`, una asignación DMA interna dividida en dos búferes parciales de 20 líneas (2 × 6880 bytes), intercambio de bytes RGB565 en el callback de volcado, `on_color_trans_done` → `lv_display_flush_ready()`, tick de `esp_timer` de 20 ms.

No se registra ningún dispositivo de entrada de LVGL: el dashboard se controla solo con la tecla BOOT (`UI_PAGE_BUTTON_PIN`, leído por `main/display/small_ui/`).

---

## 5. Prueba de puesta en marcha de la pantalla (`BOARD_DISPLAY_TEST`)

El mismo patrón que la placa hermana, solo la parte de la pantalla:

1. Rojo, verde, azul y blanco a pantalla completa (1 s cada uno): colores e inversión.
2. Negro, bordes blancos a izquierda/derecha, banda roja de 10 filas en la parte superior, banda azul de 10 filas en la parte inferior: desplazamiento de 34 px y alineación vertical.

Después, la tarea se elimina a sí misma (no hay bucle táctil). La prueba ya no tiene variante de compilación desde la validación del hardware (2026-11-04).

---

## 6. Tareas, particiones, sdkconfig, variante

- **Tareas** (`tasks_def.h`): los mismos valores que la placa hermana (`tftUI` 8192 / prioridad 15 / núcleo 1, cliente USB CDC 4096 / 5 / núcleo 0, UART RX 4096 / 10 / núcleo 0...).
- **Particiones** (`partitions_16mb.csv`): idénticas: `nvs`, `otadata`, `app0` / `app1` de 5,5 MB cada una, `flashfs` de 4,5 MB, línea de fábrica comentada, tabla en `0xC000`.
- **`sdkconfig.16mb.psram.wifi`**: idéntico, salvo la ruta del archivo de particiones y el comentario de la consola (USB-Serial-JTAG como consola secundaria mientras TinyUSB no esté instalado).
- **`sdkconfig.usb_cdc_device`**: idéntico (consola secundaria NONE, TinyUSB con 2 puertos CDC).
- **Variante** (`build_scripts/variants.py`): `16mb_wifi_fluidnc`, directorio de compilación `build/s3_lcd_147b_16mb_wifi_fluidnc`, el mismo conjunto de opciones que la hermana con `ESP32_S3_LCD_1_47B=ON`. `common.py` nombra la configuración de compilación `ESP32_S3_LCD_1_47B_16MB_<radio>_<firmware>`. `FACTORY_VARIANTS = {}`.

```bash
cd boards/ESP32_S3_LCD_1_47B/build_scripts
python build_one.py 16mb_wifi_fluidnc
```

---

## Documentación relacionada

- [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) — placa hermana (organización compartida, descripción completa)
- [Board_Support_Packages](Board_Support_Packages.md) — todas las placas
- [display_spi_drivers](display_spi_drivers.md) — envoltura de ST7789
- [usb_cdc_device](usb_cdc_device.md) — cliente de dispositivo USB CDC nativo y su controlador
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — nivel de UI Small
- [Arquitectura del controlador de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Dashboard de pantalla y estrategia de niveles de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
