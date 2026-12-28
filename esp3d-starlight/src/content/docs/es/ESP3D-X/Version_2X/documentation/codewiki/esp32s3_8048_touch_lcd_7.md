---
title: "esp32s3_8048_touch_lcd_7"
---

# esp32s3_8048_touch_lcd_7

## Introducción

El módulo `esp32s3_8048_touch_lcd_7` es el Board Support Package (BSP) para una placa LCD táctil capacitiva de 7 pulgadas y 800×480 basada en ESP32-S3. Proporciona toda la inicialización a nivel de hardware y las herramientas de recuperación necesarias para ejecutar el firmware del mando ESP3D-TFT en esta variante de hardware concreta.

A diferencia de las placas que utilizan pantallas SPI, esta placa controla su panel mediante una **interfaz RGB paralela** (compatible con ST7262), lo que impone una ruta dedicada de sincronización VSYNC para evitar el desgarro de imagen. La placa también enruta el chip-select de la tarjeta SD a través de un **expansor de E/S I2C CH422G** en lugar de un GPIO directo, y **no lleva botones físicos, codificador rotatorio ni zumbador**: la interacción del usuario en la aplicación de recuperación de fábrica se gestiona íntegramente mediante pantalla táctil capacitiva.

El módulo se compone de tres submódulos:

| Submódulo | Ruta | Propósito |
|---|---|---|
| [Componente BSP](esp32s3_8048_touch_lcd_7_bsp.md) | `components/bsp/` | Inicialización de hardware: pantalla RGB, táctil GT911, integración de LVGL, parche del reloj de píxeles para el acceso al FS |
| [Aplicación de fábrica](esp32s3_8048_touch_lcd_7_factory.md) | `Factory/main/` | Partición de recuperación: grabación OTA, actualización de los recursos de la interfaz, menú navegable mediante toques |
| [Scripts de compilación](esp32s3_8048_touch_lcd_7_build_scripts.md) | `build_scripts/` | Matriz de variantes, automatización de la compilación, generación de recursos, empaquetado del instalador |

---

## Descripción general del hardware

| Propiedad | Valor |
|---|---|
| SoC | ESP32-S3 |
| Memoria flash | 8 MB |
| PSRAM | Sí (SPIRAM, utilizada para los búferes de dibujo de LVGL) |
| Pantalla | 7 pulgadas, 800×480, RGB paralelo (ST7262) |
| Táctil | GT911 capacitivo, I2C |
| Expansor de E/S | CH422G (I2C) — CS de la SD + líneas de reinicio de LCD/táctil |
| Tarjeta SD | SPI (chip-select mediante CH422G EXIO3) |
| Botones físicos | Ninguno (GPIO_NUM_NC en todos los pines BTN/ENCODER/BUZZER) |
| Disparo de recuperación | Solo software — comando `[ESP444]FACTORY` del firmware principal |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph esp32s3_8048_touch_lcd_7
        BSP["Componente BSP\n(board_init.c)"]
        FACTORY["Aplicación de fábrica\n(main.c)"]
        BUILD["Scripts de compilación\n(variants.py / common.py)"]
    end

    subgraph Hardware
        LCD["LCD RGB de 7 pulgadas\n800x480 ST7262"]
        TOUCH["GT911\nTáctil I2C"]
        EXPANDER["CH422G\nExpansor de E/S I2C"]
        SD["Tarjeta SD\n(SPI mediante CS de CH422G)"]
    end

    subgraph Firmware_Stack
        LVGL["LVGL v8/v9\n(Core 1)"]
        ESP_IDF["ESP-IDF 5.x"]
        MAIN_FW["Firmware principal\n(ESP3D-TFT)"]
    end

    BSP -->|"disp_st7262_configure()"| LCD
    BSP -->|"touch_gt911_configure()"| TOUCH
    BSP -->|"io_ch422g_configure()"| EXPANDER
    EXPANDER -->|"Activación de CS EXIO3"| SD
    BSP -->|"lv_display_create()"| LVGL
    LVGL -->|"Vaciado sincronizado con VSYNC"| LCD
    MAIN_FW -->|"board_init()"| BSP

    FACTORY -->|"st7262_init()"| LCD
    FACTORY -->|"touch_gt911_configure()"| TOUCH
    FACTORY -->|"io_ch422g_configure()"| EXPANDER
    FACTORY -->|"sdspi_mount()"| SD

    BUILD -->|"idf.py build"| ESP_IDF
    BUILD -->|"generate_resources.py"| MAIN_FW
```

---

## Descripciones de submódulos

### BSP Component — [`esp32s3_8048_touch_lcd_7_bsp.md`](esp32s3_8048_touch_lcd_7_bsp.md)

El BSP es la capa de abstracción de hardware utilizada por el firmware principal. Su punto de entrada es `board_init()`, que orquesta:

1. **Inicialización de la pantalla** mediante `disp_st7262_configure()` — configura el panel RGB paralelo y devuelve un `esp_lcd_panel_handle_t`.
2. **Sincronización VSYNC** — registra `disp_on_vsync_event()` en el controlador del panel RGB; `lvgl_flush_cb` utiliza un par de semáforos binarios (`sem_gui_ready` / `sem_vsync_end`) para garantizar que cada fotograma de LVGL se transfiera durante la ventana segura de blanking.
3. **Controlador táctil** — `init_touch_controller()` inicializa el bus I2C compartido, configura el expander de E/S CH422G (activando SD_CS) y después configura el GT911. `touch_read_cb` mapea las coordenadas sin procesar del GT911 a las coordenadas de pantalla de LVGL mediante `touch_gt911_get_x_max()`/`get_y_max()`, ya que la resolución informada por el GT911 difiere de los 800×480 físicos del panel.
4. **Inicialización de LVGL** — `init_lvgl()` asigna búferes de dibujo desde la SPIRAM, registra el callback de volcado e inicia el temporizador de tick.
5. **Parche del reloj de píxeles para el acceso al FS** — `bsp_accessFs()` / `bsp_releaseFs()` limitan el reloj de píxeles RGB durante el acceso a la SD/flash para evitar la contención del bus de memoria que podría corromper el búfer de fotogramas RGB.
6. **Eventos de control** — registra IDs de eventos personalizados de LVGL mediante `control_events_init()`.

Diferencia clave respecto a las placas con pantalla SPI: el controlador RGB mantiene un escaneo continuo por DMA, por lo que el callback de volcado no puede escribir píxeles en cualquier momento arbitrario; debe esperar al VSYNC.

---

### App de fábrica — [`esp32s3_8048_touch_lcd_7_factory.md`](esp32s3_8048_touch_lcd_7_factory.md)

La partición de fábrica/recuperación se ejecuta cuando el firmware principal emite un comando `[ESP444]FACTORY`. Dado que esta placa no tiene botón de arranque por hardware, **no hay un hook personalizado del bootloader**: el firmware principal copia `otadata` en un sector de flash reservado (en `0xB000`) antes de cambiar la partición de arranque a la de fábrica; la app de fábrica la restaura al iniciarse mediante `restore_otadata_from_backup()`.

La app de fábrica implementa un **menú navegable con la pantalla táctil** con botones virtuales en pantalla (Arriba ↑ / Abajo ↓ / OK ✓) dibujados mediante una capa gráfica bare-metal (`gfx.c` sobre `st7262.c`). La navegación también funciona mediante codificador rotatorio y botones físicos, pero estos están conectados a `GPIO_NUM_NC` en esta placa; el código sigue siendo portable para variantes de hardware que sí incorporan esas piezas.

Recovery actions:
- **Boot app0 / app1** — establece la partición de arranque OTA y reinicia.
- **SD → app0 / app1** — transfiere `esp3dfw.bin` desde la tarjeta SD a la memoria flash mediante `esp_ota_begin/write/end`.
- **SD → resources** — borra y escribe `ui_resources.bin` en la partición `ui_resources`.

Una **función de instantánea** opcional (`ENABLE_SNAPSHOT`) captura datos sin procesar del búfer de fotogramas RGB565 en la tarjeta SD para la depuración visual.

---

### Scripts de compilación — [`esp32s3_8048_touch_lcd_7_build_scripts.md`](esp32s3_8048_touch_lcd_7_build_scripts.md)

Los scripts de compilación definen la matriz completa de variantes para esta placa y orquestan todo el proceso de compilación:

- **`variants.py`** — define `VARIANTS` (firmware normal) y `FACTORY_VARIANTS` (partición de recuperación), cada una especifica las opciones de CMake, el directorio de trabajo y la ruta de salida de la compilación. La placa solo admite flash de 8 MB; los transportes incluyen WiFi + socket-client y serie (sin Bluetooth: no hay BT apto para PSRAM en esta variante).
- **`common.py`** — implementa `build_variant()`, que: genera los recursos de la interfaz (`generate_resources.py`), ejecuta `idf.py build`, copia los artefactos de fábrica (bootloader, tabla de particiones), copia `ui_resources_*.bin` al directorio del instalador, empaqueta `ui_resources_kit` para el usuario y genera el mapa de flash.
- **`build_one.py`** — punto de entrada de CLI para compilar una única variante con nombre.

El parche del reloj de píxeles `bsp_accessFs` / `bsp_releaseFs` y la ausencia de un hook de bootloader personalizado se reflejan en las opciones de CMake: `ENABLE_CUSTOM_BOOT_LOADER` está en **OFF** para esta placa.

---

## Diagrama de interacción de los componentes

```mermaid
sequenceDiagram
    participant MainFW as Firmware principal
    participant BSP as board_init.c
    participant ST7262 as Pantalla RGB
    participant I2C as Bus I2C
    participant GT911 as Táctil GT911
    participant CH422G as Expansor CH422G
    participant LVGL as Motor LVGL
    participant SD as Tarjeta SD

    MainFW->>BSP: board_init()
    BSP->>ST7262: disp_st7262_configure()
    BSP->>I2C: bus_i2c_init()
    BSP->>CH422G: io_ch422g_configure() [activa SD_CS]
    CH422G-->>SD: CS bajo - SD seleccionada
    BSP->>GT911: touch_gt911_configure()
    BSP->>LVGL: lv_init() + lv_display_create()
    BSP->>ST7262: registrar el callback de VSYNC

    loop En cada fotograma de LVGL
        LVGL->>BSP: lvgl_flush_cb(area, px_map)
        BSP->>BSP: xSemaphoreGive(sem_gui_ready)
        ST7262->>BSP: disp_on_vsync_event() [ISR]
        BSP->>BSP: xSemaphoreGive(sem_vsync_end)
        BSP->>ST7262: esp_lcd_panel_draw_bitmap()
        BSP->>LVGL: lv_display_flush_ready()
    end

    loop Cada 10 ms
        LVGL->>BSP: touch_read_cb()
        BSP->>GT911: touch_gt911_read()
        GT911-->>BSP: valores en bruto (x, y)
        BSP->>BSP: reescalar a las coordenadas de la pantalla
        BSP-->>LVGL: LV_INDEV_STATE_PRESSED / RELEASED
    end

    MainFW->>BSP: bsp_accessFs() [E/S del FS]
    BSP->>ST7262: set_pclk(LOW) + retardo
    MainFW->>SD: lectura/escritura
    MainFW->>BSP: bsp_releaseFs()
    BSP->>ST7262: set_pclk(NORMAL)
```

---

## Decisiones de diseño clave

### Interfaz RGB paralela + sincronización VSYNC

El panel ST7262 utiliza una interfaz RGB paralela controlada por el periférico LCD del ESP32-S3 en modo DMA continuo. A diferencia de los paneles SPI, donde la transmisión está controlada completamente por software, el DMA RGB se ejecuta de forma independiente. Escribir píxeles en un momento incorrecto respecto al barrido provoca un desgarro de imagen visible. El BSP utiliza un par de semáforos binarios: `lvgl_flush_cb` señala `sem_gui_ready` antes de que el controlador del panel pueda bloquear la ventana de escritura, y `disp_on_vsync_event` (ISR) señala `sem_vsync_end` para liberar el vaciado en cuanto se abre la ventana segura.

### Expansor de E/S CH422G para SD_CS

El chip-select de la tarjeta SD no es un GPIO libre en esta placa: está enrutado a través de `EXIO3` del expansor I2C CH422G integrado en la placa. Tanto el BSP como la aplicación de fábrica deben inicializar el expansor y poner `EXIO3` a nivel bajo antes de cualquier acceso a la SD. La constante `CH422G_INITIAL_OUTPUT = 0x2E & ~(1<<3)` es el estado del proveedor que se sabe que funciona, con EXIO3 forzado a bajo. Este valor **debe permanecer idéntico** entre `board_init.c` y el `main.c` de la aplicación de fábrica.

### Parche del reloj de píxeles para el acceso al FS

El DMA de la SD/flash y el DMA RGB simultáneos compiten por el bus de memoria del ESP32-S3. Para evitar la corrupción del búfer de fotogramas RGB, `bsp_accessFs()` reduce el reloj de píxeles a una frecuencia más baja y segura antes de cualquier llamada al sistema de archivos, y `bsp_releaseFs()` lo restaura después. El retardo (`DISPLAY_PATCH_FS_DELAY_MS`) permite que el panel vuelva a sincronizarse con el nuevo reloj. Este mecanismo no está presente en las placas con pantalla SPI.

### Navegación de fábrica solo táctil

Todos los pines de entrada físicos (botones, codificador, zumbador) son `GPIO_NUM_NC`. Los controladores de entrada de la aplicación de fábrica (`buttons.c`, `encoder.c`, `buzzer.c`) protegen cada operación de GPIO con comprobaciones `GPIO_IS_VALID_GPIO()` y omiten silenciosamente la operación en pines no válidos. El menú de fábrica se navega exclusivamente tocando iconos de botón virtuales en pantalla: sus áreas táctiles utilizan límites en el punto medio entre los centros de los iconos en lugar de tercios iguales del ancho de la pantalla, de modo que los iconos agrupados en horizontal se asignan correctamente.

### Sin hook de bootloader personalizado

Las placas con botones físicos (p. ej., `pibot_pendant_v1_0`) detectan un botón mantenido pulsado al arrancar mediante un hook de bootloader personalizado para entrar en recuperación. Esta placa no tiene ningún botón, por lo que la recuperación solo se activa con el comando `[ESP444]FACTORY` del firmware principal. El firmware principal escribe una copia de seguridad de `otadata` en el sector `0xB000` antes de reiniciar en modo de fábrica; la aplicación de fábrica la restaura al arrancar, de modo que apagar desde el menú de recuperación devuelve a la ranura OTA correcta.

---

## Relación con otros módulos de placa

Esta placa comparte su arquitectura BSP con otras placas RGB paralelas con ESP32-S3 del repositorio:

| Placa | Interfaz de pantalla | bsp_accessFs | CH422G | Bootloader personalizado |
|---|---|---|---|---|
| `esp32s3_8048_touch_lcd_7` | RGB paralelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s043c` | RGB paralelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s050c` | RGB paralelo | ✅ | ✅ | ❌ |
| `esp32s3_8048s070c` | RGB paralelo | ✅ | ✅ | ❌ |
| `pibot_pendant_v1_0` | SPI (ILI9341) | ❌ | ❌ | ✅ |

La capa de controladores de hardware (`disp_st7262`, `touch_gt911`, `io_ch422g`, `bus_i2c`) se comparte entre placas mediante `hardware/common/drivers/` y `hardware/drivers_video_rgb/`; consulte la documentación del módulo [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md).

El sistema de compilación del firmware principal, la plataforma básica y el marco de la interfaz de usuario se documentan en [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md), [UI_Framework_&_Screens](UI_Framework_and_Screens.md) y [Build_&_Development_Tools](Build_and_Development_Tools.md).
