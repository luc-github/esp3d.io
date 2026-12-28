---
title: "ESP32-S3-Touch-LCD-1.47 — Paquete de soporte de placa"
---

# ESP32-S3-Touch-LCD-1.47 — Paquete de soporte de placa

El BSP **ESP32_S3_TOUCH_LCD_1_47** está dirigido a la Waveshare ESP32-S3-Touch-LCD-1.47: un ESP32-S3R8 (8 MB de PSRAM octal) con 16 MB de flash, un panel IPS de 1.47" 172 × 320 controlado por un controlador **JD9853** por SPI, un controlador táctil capacitivo **AXS5106L** por I²C, una ranura para tarjeta TF cableada en modo SDIO de 4 bits y un conector USB-C nativo (GPIO19/20).

Es una de las dos placas de **pantalla de estado pequeña** (junto a su hermana [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md)). No ejecutan la UI del mando CNC: con `UI_TIER=SMALL` el firmware compila el panel de solo lectura autónomo de `main/display/small_ui/` (consulte [UI_Framework_&_Screens](UI_Framework_and_Screens.md)). El enlace CNC es UART0; el WiFi lleva los servicios remotos (WebUI, mDNS, SSDP); el puerto USB nativo es un **dispositivo** USB (cliente de comandos USB CDC, consulte [usb_cdc_device](usb_cdc_device.md)).

El BSP se encuentra en `boards/ESP32_S3_TOUCH_LCD_1_47/`. Usa los controladores compartidos `disp_jd9853` ([display_spi_drivers](display_spi_drivers.md)) y `touch_axs5106` ([touch_drivers](touch_drivers.md)).

---

## Tabla de contenidos

1. [Especificación de hardware](#1-especificación-de-hardware)
2. [Estructura de componentes del BSP](#2-estructura-de-componentes-del-bsp)
3. [Configuración de compilación (`board_config.cmake`)](#3-configuración-de-compilación-board_configcmake)
4. [Inicialización de la placa](#4-inicialización-de-la-placa)
5. [Pantalla y LVGL](#5-pantalla-y-lvgl)
6. [Táctil](#6-táctil)
7. [Prueba de puesta en marcha de la pantalla (`BOARD_DISPLAY_TEST`)](#7-prueba-de-puesta-en-marcha-de-la-pantalla-board_display_test)
8. [Distribución de tareas de FreeRTOS](#8-distribución-de-tareas-de-freertos)
9. [Distribución de particiones de flash](#9-distribución-de-particiones-de-flash)
10. [Archivos sdkconfig](#10-archivos-sdkconfig)
11. [Scripts de compilación y variante](#11-scripts-de-compilación-y-variante)
12. [Diferencias con la ESP32-S3-LCD-1.47B](#12-diferencias-con-la-esp32-s3-lcd-147b)

---

## 1. Especificación de hardware

| Elemento | Valor |
|---|---|
| SoC | ESP32-S3R8 (doble núcleo, 240 MHz, 8 MB de PSRAM octal en GPIO35-37) |
| Flash | 16 MB (`MEMORY_16_MB` es obligatorio: `board_config.cmake` se detiene con un error fatal si no) |
| Pantalla | 1.47" IPS 172 × 320, JD9853, SPI (vertical), inversión de color activada, área visible en la columna 34 de la RAM del controlador de 240 columnas |
| Táctil | AXS5106L, dirección I²C `0x63`, nueva API `driver/i2c_master.h` |
| Tarjeta SD | Ranura TF, SDIO de 4 bits (ranura SDMMC 1), 20 MHz, sin pin de detección de tarjeta |
| USB | USB-C nativo en GPIO19 (D-) / GPIO20 (D+), solo rol de dispositivo USB (sin host USB OTG) |
| Enlace CNC | UART0, TX GPIO43 / RX GPIO44, 115200 bps (también la consola principal) |
| Botones | BOOT (GPIO0, usado como el botón de página del panel una vez arrancado) y RESET |
| Zumbador, codificador, interruptor, potenciómetro | ninguno |
| Aplicación de fábrica | ninguna |

Fuentes citadas en `board_config.h`: la definición de pines de Waveshare y el entorno PlatformIO de ESP3D 3.x `waveshare_s3_touch_lcd147`. Los pines del LCD, los colores, la inversión, el desplazamiento de columnas, la alineación vertical, el cableado del táctil y el mapeo táctil vertical se confirmaron en hardware el 2026-10-31 con la prueba de puesta en marcha.

### Asignación de pines GPIO

| Función | GPIO | Notas |
|---|---|---|
| LCD SCLK | 38 | SPI2_HOST |
| LCD MOSI | 39 | sin MISO |
| LCD CS | 21 | |
| LCD DC | 45 | |
| LCD RST | 40 | |
| Retroiluminación del LCD | 46 | activo en alto, GPIO simple (encendido/apagado) |
| Touch SDA / SCL | 42 / 41 | puerto I²C 0, 400 kHz, pull-ups internos |
| Touch RST / INT | 47 / 48 | INT no se usa (sondeo) |
| SD CMD / CLK | 15 / 16 | |
| SD D0 / D1 / D2 / D3 | 17 / 18 / 13 / 14 | |
| UART TX / RX | 43 / 44 | UART0 |
| Botón de página | 0 | tecla BOOT, activo en bajo, pull-up externo |
| USB D- / D+ | 19 / 20 | reservado, no reutilizar nunca |

---

## 2. Estructura de componentes del BSP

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

`board_init.h` expone la interfaz BSP común: `board_init()`, `board_get_name()` (`"ESP32-S3-Touch-LCD-1.47"`), `board_get_version()` (`"v1.0"`) y, en compilaciones de UI pequeña, `get_lvgl_display()` / `get_lvgl_lock()` que usa `main/display/small_ui/`.

---

## 3. Configuración de compilación (`board_config.cmake`)

Activa cuando la opción raíz `ESP32_S3_TOUCH_LCD_1_47` está en ON:

| Ajuste | Valor | Motivo |
|---|---|---|
| `IDF_TARGET` | `esp32s3` | |
| `TFT_TARGET` | `ESP32_S3_TOUCH_LCD_1_47` | |
| `BOARD_USB_CDC_DEVICE_SUPPORTED` | `ON` | el USB-C está en los pines nativos y estos están libres: opt-in comprobado por `cmake/sanity_check.cmake` |
| `EXTRA_COMPONENT_DIRS` | `+ hardware/drivers_usb_device` cuando `USB_CDC_DEVICE_SERVICE=ON` | componente de controlador TinyUSB |
| `SDKCONFIG_DEFAULTS` | `sdkconfig.16mb.psram.wifi` (+ `sdkconfig.usb_cdc_device`) | se aplica solo en la primera configuración (aún no existe `build/sdkconfig`): cambiar `USB_CDC_DEVICE_SERVICE` requiere un directorio de compilación limpio |
| `TFT_UI_SERVICE` / `TFT_TOUCH_SERVICE` | `ON` / `ON`, `UI_TIER=SMALL` | panel del nivel de UI pequeña |
| lo mismo, con `BOARD_DISPLAY_TEST` | `OFF` / `OFF` | la prueba controla el LCD y el táctil sin LVGL; se añade `-DBOARD_DISPLAY_TEST=1` |
| `BUZZER_SERVICE` | `OFF` | sin zumbador |
| `USB_SERIAL_SERVICE` | `OFF` | el USB-C va a un PC: sin host USB |
| `HARDWARE_BUTTONS/ENCODER/SWITCH/POTENTIOMETER` | `OFF` | sin controles físicos (el botón de página lo lee la propia UI pequeña) |
| `ESP3D_HOSTNAME` | `"ESP32-S3-TOUCH-LCD-147"` | |
| `ESP3D_FALLBACK_MODE` | `"1"` | permanece en WiFi STA cuando la conexión falla (sin respaldo AP) |

---

## 4. Inicialización de la placa

`board_init()` elige una de tres rutas en tiempo de compilación y siempre devuelve `ESP_OK`: un fallo de la pantalla nunca debe detener el resto del firmware (WiFi, enlace CNC y USB siguen funcionando).

```mermaid
flowchart TD
    START["board_init()"] --> T{"BOARD_DISPLAY_TEST?"}
    T -->|sí| TEST["display_test_start()\nLCD + tarea de prueba del táctil, sin LVGL"]
    T -->|no| S{"ESP3D_UI_SMALL?"}
    S -->|sí| UI["init_display_and_lvgl()\nJD9853 + LVGL + AXS5106L"]
    S -->|no| HL["headless: solo registro"]
    UI -->|"fallo"| NOUI["La UI permanece desactivada\nget_lvgl_display() devuelve NULL"]
    TEST --> OK["devolver ESP_OK"]
    UI --> OK
    NOUI --> OK
    HL --> OK
```

---

## 5. Pantalla y LVGL

`init_display_and_lvgl()` (solo en compilaciones de UI pequeña):

1. `jd9853_spi_configure()` con `SPI2_HOST`, 40 MHz (`LCD_SPI_CLOCK_HZ`, conservador: la demo de Waveshare funciona a 80 MHz), DMA automático, retroiluminación GPIO46 activo en alto, `SPI_JD9853_ORIENTATION_PORTRAIT`, `invert_colors = true`, `col_offset = 34`, orden RGB. `max_transfer_sz` = un búfer de LVGL.
2. `lv_init()`, `lv_display_create(172, 320)`.
3. **Una** `heap_caps_malloc(MALLOC_CAP_DMA | MALLOC_CAP_INTERNAL)` de `2 × 172 × 20 × 2` bytes (2 × 6880 bytes), dividida en dos búferes de renderizado parcial (`LCD_BUFFER_LINES_NB = 20`). En caso de fallo se registran el total libre y el bloque libre más grande, y la pantalla se elimina.
4. Callback de volcado: `lv_draw_sw_rgb565_swap()` (RGB565 va con el MSB primero por SPI) y después `esp_lcd_panel_draw_bitmap()`. El callback SPI `on_color_trans_done` llama a `lv_display_flush_ready()`.
5. Tick periódico de `esp_timer` de `LVGL_TICK_PERIOD_MS` (20 ms).
6. Táctil (sección 6). Un fallo del táctil mantiene la pantalla ("solo pantalla").

La tarea de LVGL en sí (`tftUI`, núcleo 1) y las páginas del panel pertenecen a `main/display/small_ui/` (`ESP3DSmallUi`). La UI pequeña lee la tecla BOOT (`UI_PAGE_BUTTON_PIN`, GPIO0) para cambiar de página.

`components/bsp/lv_conf.h` es la configuración del nivel de UI pequeña (fuentes Montserrat integradas, `LV_MEM_SIZE` pequeño); `CONFIG_LV_CONF_SKIP=n` en el sdkconfig la mantiene activa con LVGL 9.6.

---

## 6. Táctil

`init_touch()` crea el bus I²C por sí mismo con la nueva API (`i2c_new_master_bus()`, puerto 0, SDA 42, SCL 41, pull-ups internos, filtro de glitches 7) y pasa el identificador a `touch_axs5106_configure()`:

| Campo | Valor |
|---|---|
| `i2c_addr` | `TOUCH_AXS5106_I2C_ADDR_DEFAULT` (`0x63`) |
| `i2c_clk_speed` | 400 kHz |
| `rst_pin` | 47 |
| `swap_xy` / `invert_x` / `invert_y` | `false` / `true` / `false` (mapeo vertical confirmado en hardware: X espejada solo) |
| `x_max` / `y_max` | 172 / 320 |

Si tiene éxito, se registra un dispositivo de entrada de puntero de LVGL (`touch_read_cb()` → `touch_axs5106_read()`, por sondeo, pin INT sin usar). El panel actual es de solo lectura y no tiene ningún widget táctil: el dispositivo de puntero está listo para un uso futuro.

Como esta placa usa la nueva API maestra de I²C, ningún componente antiguo `driver/i2c.h` puede vincularse en el mismo firmware (consulte [i2c_new_api_migration.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)).

---

## 7. Prueba de puesta en marcha de la pantalla (`BOARD_DISPLAY_TEST`)

Una prueba de hardware de los controladores del LCD y del táctil, ejecutada desde `board_init()` sin LVGL (`OPTION(BOARD_DISPLAY_TEST)` raíz; ya no tiene variante de compilación desde la validación del hardware). Los búferes son RAM interna estática (búfer de relleno de `172 × 20` píxeles, búfer de puntos de 4 × 4); los colores se intercambian por bytes como en la ruta de LVGL.

| Paso | Pantalla | Comprobaciones |
|---|---|---|
| 1 | Rojo, verde, azul y blanco a pantalla completa (1 s cada uno) | colores, inversión |
| 2 | Negro, bordes blancos a izquierda/derecha, banda roja de 10 filas arriba, banda azul de 10 filas abajo | desplazamiento de columna de 34 px, desplazamiento vertical (una línea repetida del color de la otra banda). Las esquinas redondeadas del cristal ocultan los píxeles de las esquinas: es esperable |
| 3 | Cuadrado central de 30 × 30, verde si el controlador táctil respondió, rojo en caso contrario | cableado del táctil |
| 4 | Cada toque dibuja un punto blanco de 4 × 4 | mapeo del táctil frente a la pantalla |

La tarea de prueba (`disp_test`, 3072 bytes, prioridad 1) espera 50 ms antes de volver a llenar el búfer de relleno compartido, porque las transferencias se encolan de forma asíncrona (una pantalla completa a 40 MHz tarda unos 25 ms).

---

## 8. Distribución de tareas de FreeRTOS

De `components/bsp/tasks_def.h`:

| Tarea | Pila (bytes) | Prioridad | Núcleo |
|---|---|---|---|
| `tftNetwork` | 4096 | 0 | 0 |
| `tftUI` (tarea LVGL de la UI pequeña) | 8192 | 15 | 1 |
| `tftStream` | 8192 | 0 | 1 |
| `esp3d_serial_rx_task` (UART0) | 4096 | 10 | 0 |
| `esp3d_usb_cdc_task` (cliente de comandos USB CDC) | 4096 | 5 | 0 |
| `esp3d_gcode_host_task` | 4096 | 14 | 1 |
| `esp3d_rendering_rx_task` | 4096 | 5 | 1 |
| tareas de socket / WebSocket (si están activadas) | 4096 / 8192 | 5 | 0 |
| servidor HTTP | 8192 | (ESP-IDF) | |

Otros valores: `STREAM_CHUNK_SIZE` 8192 (8 MB de PSRAM), `ESP3D_USB_CDC_DEVICE_RX_BUFFER_SIZE` 512, lectura/escritura de subida HTTP 4096 (PSRAM). La tarea de TinyUSB se ejecuta en el núcleo 0 (`CONFIG_TINYUSB_TASK_AFFINITY_CPU0`).

---

## 9. Distribución de particiones de flash

`partitions_16mb.csv`, tabla de particiones en `0xC000` (`CONFIG_PARTITION_TABLE_OFFSET=0xC000`, área de bootloader de 48 KB):

| Nombre | Tipo | Offset | Tamaño |
|---|---|---|---|
| `nvs` | data/nvs | `0xD000` | 12 KB |
| `otadata` | data/ota | `0x10000` | 8 KB |
| `app0` | app/ota_0 | `0x20000` | 5.5 MB |
| `app1` | app/ota_1 | `0x5A0000` | 5.5 MB |
| `flashfs` | data/spiffs | `0xB20000` | 4.5 MB |

La línea `factory` (`0xFA0000`, 384 KB) está comentada: no hay aplicación de fábrica en esta placa. Sin partición `ui_resources`: la UI pequeña usa solo fuentes y símbolos integrados en LVGL.

---

## 10. Archivos sdkconfig

**`sdkconfig.16mb.psram.wifi`** (valores predeterminados principales):

- Flash de 16 MB QIO, CPU a 240 MHz, `-Os`, excepciones de C++.
- PSRAM de 8 MB octal a 80 MHz, malloc desde la PSRAM (por debajo de 4096 bytes, interna), búferes de WiFi / lwIP en la PSRAM. `SPIRAM_FETCH_INSTRUCTIONS` / `SPIRAM_RODATA` no están definidos (restricción de seguridad de 16 KB para IRAM).
- ISRs en IRAM: se mantiene UART; los ISRs del maestro / esclavo SPI, del bloqueo del bus SPI y del GPTimer se han sacado de IRAM (el bus SPI de la LCD funciona sin ellos, validado con la prueba de puesta en marcha).
- `CONFIG_LV_CONF_SKIP=n` (usa el `lv_conf.h` de la placa).
- Servidor HTTPS y compatibilidad con WebSocket, `HTTPD_MAX_REQ_HDR_LEN` 1024.
- Consola en UART0, consola secundaria en USB-Serial-JTAG (grabación / monitorización por USB mientras TinyUSB no está instalado).
- `LWIP_SNTP_MAX_SERVERS=3`, `FATFS_LFN_STACK`, `FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES=4` (host de gcode), nivel de log NONE de forma predeterminada con VERBOSE compilado.

**`sdkconfig.usb_cdc_device`** (añadido cuando `USB_CDC_DEVICE_SERVICE=ON`):

- `CONFIG_ESP_CONSOLE_SECONDARY_NONE=y`: una vez que TinyUSB es dueño del PHY USB, la salida de USB-Serial-JTAG no iría a ninguna parte. La consola nunca va a un puerto CDC de TinyUSB.
- TinyUSB: `CDC_COUNT=2` (CDC #0 comandos, CDC #1 logs), búferes RX / TX de 512 bytes, cadenas `ESP3D` / `ESP3D-X` / `ESP3D-X CDC`, VID de Espressif y valores predeterminados de PID de TinyUSB, tarea en el núcleo 0.

Con TinyUSB instalado, el auto-reset de esptool por USB desaparece: la grabación necesita BOOT + RESET (vea [usb_cdc_device](usb_cdc_device.md)).

---

## 11. Scripts de compilación y variante

`build_scripts/` sigue la estructura de las otras placas (`build_one.py`, `common.py`, `variants.py`, vea por ejemplo [esp32s3_bzm_tft35_gt911_build_scripts](esp32s3_bzm_tft35_gt911_build_scripts.md)). `common.py` nombra la configuración de compilación como `ESP32_S3_TOUCH_LCD_1_47_16MB_<radio>_<firmware>`.

| Variante | Directorio de compilación | Opciones activadas |
|---|---|---|
| `16mb_wifi_fluidnc` | `build/s3_touch_lcd_147_16mb_wifi_fluidnc` | `ESP32_S3_TOUCH_LCD_1_47`, `MEMORY_16_MB`, `PSRAM_8_MB`, `TARGET_FW_FLUIDNC`, `SERIAL_SERVICE`, `USB_CDC_DEVICE_SERVICE`, `WIFI_SERVICE`, `DISABLE_SERIAL_AUTHENTICATION`, `SD_CARD_SERVICE`, `MDNS_SERVICE`, `SSDP_SERVICE`, `TIME_SERVICE`, `WEB_SERVICES`, `WEBUI_SERVER`, `UPDATE_SERVICE` |

`FACTORY_VARIANTS = {}`: no hay compilación de fábrica.

```bash
cd boards/ESP32_S3_TOUCH_LCD_1_47/build_scripts
python build_one.py 16mb_wifi_fluidnc           # build
python build_one.py 16mb_wifi_fluidnc --clean   # clean, then build
python build_one.py 16mb_wifi_fluidnc --check   # CMake flags check only
```

---

## 12. Diferencias con la ESP32-S3-LCD-1.47B

| | ESP32-S3-Touch-LCD-1.47 (esta placa) | [ESP32-S3-LCD-1.47B](esp32_s3_lcd_1_47b.md) |
|---|---|---|
| Controlador LCD | JD9853 (`disp_jd9853`, controlador de panel propio) | ST7789 (`disp_st7789`, controlador de panel de ESP-IDF) |
| Táctil | AXS5106L | ninguno |
| Pines LCD (SCLK/MOSI/CS/DC/RST/BL) | 38 / 39 / 21 / 45 / 40 / 46 | 40 / 45 / 42 / 41 / 39 / 48 |
| Pines SD (CMD/CLK/D0-D3) | 15 / 16 / 17 / 18 / 13 / 14 | 15 / 14 / 16 / 18 / 17 / 21 |
| Nombre de host | `ESP32-S3-TOUCH-LCD-147` | `ESP32-S3-LCD-147B` |

Todo lo demás (SoC, flash, particiones, UART, botón de página, cableado de LVGL, tareas, variante, dispositivo USB CDC) es igual.

---

## Documentación relacionada

- [Board_Support_Packages](Board_Support_Packages.md) — todas las placas
- [display_spi_drivers](display_spi_drivers.md) — controlador JD9853
- [touch_drivers](touch_drivers.md) — controlador AXS5106L
- [usb_cdc_device](usb_cdc_device.md) — cliente y controlador de dispositivo USB CDC nativo
- [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — nivel de UI reducido
- [Arquitectura del controlador de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)
- [Estrategia del panel de control y de los niveles de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/display_dashboard_and_ui_tiers_strategy.md)
- [Estudio del cliente de dispositivo USB CDC](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/usb_device_cdc_client_study.md)
- [Migración a la nueva API de I²C](https://github.com/luc-github/ESP3D-X/blob/main/docs/roadmap/i2c_new_api_migration.md)
- [Restricciones de memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
