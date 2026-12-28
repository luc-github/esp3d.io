---
title: "Paquetes de soporte de placa"
---

# Paquetes de soporte de placa

## Descripción general

El supermódulo **Paquetes de soporte de placa** agrupa todo lo que está bajo `boards/`: las adaptaciones por placa que permiten que una única base de código de firmware se ejecute en 18 objetivos de hardware distintos, desde puentes WiFi-a-serie sin pantalla y pantallas de estado de 1.47" hasta mandos táctiles con todas las funciones.

Cada directorio de placa sigue una estructura común de tres capas:

- **`components/bsp/`** — el nivel de abstracción de hardware que consume el firmware principal: `board_init.c` / `board_config.h` implementan una interfaz C común (configuración del panel de visualización, configuración de LVGL, registro de entradas táctil/botones/codificador, gestión de la retroiluminación y de la actividad) para que la capa de aplicación nunca toque el hardware directamente.
- **`Factory/`** — una aplicación de recuperación autónoma que se graba en una partición `factory` dedicada. Puede arrancar particiones OTA, grabar el firmware `esp3dfw.bin` y `ui_resources.bin` desde una tarjeta SD y restaurar `otadata`, de modo que una actualización fallida se revierta siempre de forma segura. Es deliberadamente mínima (controladores C autónomos, sin LVGL, sin el framework esp3d).
- **`build_scripts/`** — herramientas de Python (`build_one.py`, `variants.py`, `common.py`) que ensamblan las variantes de firmware de cada placa (tamaño de flash, opciones de transporte) y generan paquetes grabables.

> **Supermódulos relacionados:**
> - [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) — los controladores compartidos de pantalla/táctil/entradas que configuran los BSP
> - [Build_&_Development_Tools](Build_and_Development_Tools.md) — herramientas de todo el repositorio (los scripts de compilación de las placas siguen los mismos patrones)

---

## Descripción general de la arquitectura

```mermaid
flowchart TD
    APP["Firmware principal\n(ESP3DX::begin)"]
    BSP["components/bsp\nboard_init() - interfaz C común"]
    HAL["Hardware Peripheral Drivers\n(pantalla / táctil / entradas / bus)"]
    FACT["Aplicación de recuperación Factory\n(partición factory)"]
    BL["Bootloader personalizado\n(copia de otadata → entrada de recuperación)"]
    BUILD["build_scripts\nGenerador de variantes en Python"]

    APP --> BSP --> HAL
    BL -->|"botón de recuperación pulsado al arrancar"| FACT
    FACT -->|"grabar esp3dfw.bin / ui_resources.bin desde SD"| APP
    BUILD -.->|"ensamblar y empaquetar"| APP
    BUILD -.-> FACT
```

### Placas compatibles

**Mandos completos (pantalla + táctil + controles físicos)**

| Placa | Pantalla | Bus | Táctil | Entradas adicionales |
|---|---|---|---|---|
| [pibot_pendant_v1_0](pibot_pendant_v1_0_bsp.md) (ESP32) | ILI9341 320×240 | SPI | FT6336U | 3 botones, codificador rotatorio, interruptor de 4 posiciones, potenciómetro, zumbador |

**Placas de pantalla + táctil (entrada solo táctil)**

| Placa | Pantalla | Bus | Táctil |
|---|---|---|---|
| [dlc32_max_lcd](dlc32_max_lcd.md) (ESP32) | ST7796 3.5″ 480×320 | SPI | capacitiva |
| [esp32_2432s028r](esp32_2432s028r.md) "CYD" (ESP32) | ILI9341 2.8″ | SPI | XPT2046 resistiva |
| [esp32_3248s035c](esp32_3248s035c.md) (ESP32) | 3.5″ IPS | SPI | GT911 capacitiva |
| [esp32_3248s035r](esp32_3248s035r.md) (ESP32) | 3.5″ | SPI | XPT2046 resistiva |
| [esp32s3_4827s043c](esp32s3_4827s043c.md) | ILI9485 4.3″ 480×272 | RGB paralelo | GT911 |
| [esp32s3_8048s043c](esp32s3_8048s043c.md) | ST7262 4.3″ 800×480 | RGB paralelo | GT911 |
| [esp32s3_8048s050c](esp32s3_8048s050c.md) | ST7262 5″ 800×480 | RGB paralelo | GT911 |
| [esp32s3_8048s070c](esp32s3_8048s070c_bsp.md) | EK9716 7″ 800×480 | RGB paralelo | GT911 |
| [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) | ST7262 7″ 800×480 | RGB paralelo | capacitiva (CS de SD mediante expander CH422G) |
| [esp32s3_bzm_tft35_gt911](esp32s3_bzm_tft35_gt911_bsp.md) | ST7796 3.5″ 480×320 | SPI | GT911 |
| [esp32s3_hmi43v3](esp32s3_hmi43v3_bsp.md) | RM68120 4.3″ 800×480 | I80 | FT5x06 (+ expander de E/S TCA9554) |
| [esp32s3_zx3d50ce02s_usrc_4832](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) | ST7796 3.5″ 480×320 | I80 | FT5x06 |

**Pantallas de estado pequeñas (nivel Small UI, ESP32-S3, 16 MB de flash + PSRAM)**

| Placa | Pantalla | Táctil | UI |
|---|---|---|---|
| [ESP32_S3_TOUCH_LCD_1_47](esp32_s3_touch_lcd_1_47.md) (Waveshare ESP32-S3-Touch-LCD-1.47) | JD9853 1.47" 172×320, SPI | AXS5106L | Panel básico de solo lectura (`UI_TIER=SMALL`, ver [UI_Framework_&_Screens](UI_Framework_and_Screens.md)) |
| [ESP32_S3_LCD_1_47B](esp32_s3_lcd_1_47b.md) (Waveshare ESP32-S3-LCD-1.47B) | ST7789 1.47" 172×320, SPI | ninguna (tecla BOOT = botón de página) | El mismo panel básico |

Ambas placas: tarjeta SD por SDIO de 4 bits, USB nativo con el cliente de dispositivo USB CDC ([usb_cdc_device](usb_cdc_device.md), `sdkconfig.usb_cdc_device`), una variante de compilación (`16mb_wifi_fluidnc`), sin aplicación factory. Una opción `BOARD_DISPLAY_TEST` ejecuta una prueba de puesta en marcha del hardware de la LCD (y del táctil) desde `board_init()` en lugar de la UI.

**Puentes sin pantalla (sin pantalla, sin LVGL)**

| Placa | Rol |
|---|---|
| [esp32_c3_bare](esp32_c3_bare.md) (ESP32-C3) | Puente WiFi-a-serie mínimo entre un controlador CNC (UART) y una interfaz web remota |
| [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) (ESP32-S3, 16 MB de flash / 8 MB de PSRAM) | Puente CNC WiFi con streaming de cámara opcional, USB OTG |
| [fysetc_wifi_pro](fysetc_wifi_pro_bsp.md) | Módulo puente WiFi; el BSP es una stub mínima que satisface la interfaz común |

---

## El patrón Factory / Recovery

Todas las placas con pantalla incluyen una pila de recuperación con dos variantes de complejidad creciente:

1. **Aplicación factory sencilla** (la mayoría de las placas): un menú autónomo controlado por táctil (o por botones) que graba el firmware y los recursos de UI desde la tarjeta SD y gestiona la selección de partición OTA — vea por ejemplo [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md).
2. **Bootloader personalizado + aplicación factory** ([pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) + [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)): mantener pulsado un botón al arrancar hace que el bootloader copie `otadata` en un sector de flash en bruto, la borre y salte a la partición factory; la aplicación factory restaura `otadata` al salir, por lo que un corte de alimentación a mitad de la recuperación nunca puede dejar el dispositivo inservible.

Las placas con RGB paralelo necesitan además las protecciones `bsp_accessFs` / `bsp_releaseFs` para arbitrar el acceso a la tarjeta SD frente al acceso a la pantalla en el bus compartido; las placas con pantalla SPI (p. ej. pibot) no lo necesitan.

Las dos placas de 1.47" no tienen aplicación factory (`FACTORY_VARIANTS = {}` en su `variants.py`).

Disposición de 8 MB de PiBot desde a14: dos ranuras OTA de 3 MB (`app0` 0x20000, `app1` 0x320000), `ui_resources` de 256 KB en 0x620000, `flashfs` en 0x660000; la imagen factory se graba en 0x780000 (ver [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md)).

---

## Sistema de compilación

Cada placa incluye un paquete `build_scripts/` (`build_one.py`, `common.py`, `variants.py`) que controla `idf.py` a través de la matriz de variantes de la placa — tamaño de flash (4/8/16 MB), transporte (serie, serie BT, BLE) y firmware de destino (FluidNC / grblHAL / grbl) — y luego ensambla los paquetes grabables. La lógica compartida (limpieza de los directorios de compilación, informes de tamaño, mapas de flash, directorios de instalador) reside en el `common.py` de cada placa, reflejando las herramientas de todo el repositorio documentadas en [tools_build_scripts](tools_build_scripts.md).

---

## Cambios de configuración entre placas (a14)

- **LVGL 9.6**: su Kconfig establece `LV_CONF_SKIP` en `y` de forma predeterminada, lo que ignoraría el `components/bsp/lv_conf.h` ajustado de cada placa (`LV_MEM_SIZE`, conjunto de funciones dimensionado según el presupuesto de DRAM de la placa) y volvería a los valores predeterminados mucho más grandes de LVGL. El `sdkconfig.*` principal de cada placa con pantalla establece `CONFIG_LV_CONF_SKIP=n` (las placas sin pantalla no tienen LVGL).
- **Pila de la tarea de eventos del sistema** aumentada de 2048 a 3072 bytes en los archivos `sdkconfig` de WiFi (PiBot, dlc32_max_lcd).
- **`postbuild.cmake` de Factory**: `app` depende ahora de la subcompilación `bootloader`, porque el paso posterior a la compilación copia `bootloader.bin` y una compilación limpia podría ejecutar la copia primero y fallar.

---

## Mapa de módulos

- **Pantallas de estado pequeñas:** [esp32_s3_touch_lcd_1_47](esp32_s3_touch_lcd_1_47.md) · [esp32_s3_lcd_1_47b](esp32_s3_lcd_1_47b.md)
- **Puentes sin pantalla:** [esp32_c3_bare](esp32_c3_bare.md) · [esp32_s3_wroom_cam](esp32_s3_wroom_cam.md) · [fysetc_wifi_pro_bsp](fysetc_wifi_pro_bsp.md) · [fysetc_wifi_pro_build_scripts](fysetc_wifi_pro_build_scripts.md)
- **Placas con pantalla ESP32:** [dlc32_max_lcd](dlc32_max_lcd.md) · [esp32_2432s028r](esp32_2432s028r.md) · [esp32_3248s035c](esp32_3248s035c.md) · [esp32_3248s035r](esp32_3248s035r.md)
- **Placas con pantalla ESP32-S3:** [esp32s3_4827s043c](esp32s3_4827s043c.md) · [esp32s3_8048s043c](esp32s3_8048s043c.md) · [esp32s3_8048s050c](esp32s3_8048s050c.md) · [esp32s3_8048_touch_lcd_7](esp32s3_8048_touch_lcd_7.md) · [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) · [esp32s3_bzm_tft35_gt911_bsp](esp32s3_bzm_tft35_gt911_bsp.md) · [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) · [esp32s3_zx3d50ce02s_usrc_4832_bsp](esp32s3_zx3d50ce02s_usrc_4832_bsp.md)
- **PiBot Pendant v1.0:** [pibot_pendant_v1_0_bsp](pibot_pendant_v1_0_bsp.md) · [pibot_pendant_v1_0_bootloader](pibot_pendant_v1_0_bootloader.md) · [pibot_pendant_v1_0_factory_app](pibot_pendant_v1_0_factory_app.md) · [pibot_pendant_v1_0_build_scripts](pibot_pendant_v1_0_build_scripts.md)
- **Aplicaciones factory (por placa):** [esp32_3248s035c_factory](esp32_3248s035c_factory.md) · [esp32_3248s035r_factory](esp32_3248s035r_factory.md) · [esp32s3_4827s043c_factory](esp32s3_4827s043c_factory.md) · [esp32s3_8048s043c_factory](esp32s3_8048s043c_factory.md) · [esp32s3_8048s050c_factory](esp32s3_8048s050c_factory.md) · [esp32s3_8048_touch_lcd_7_factory](esp32s3_8048_touch_lcd_7_factory.md) · [esp32s3_8048s070c_factory_app](esp32s3_8048s070c_factory_app.md) · [esp32s3_bzm_tft35_gt911_factory_app](esp32s3_bzm_tft35_gt911_factory_app.md) · [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) · [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md)


## Documentos de diseño (repositorio)

- [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md)
