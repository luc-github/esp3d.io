---
title: "esp32s3_8048s070c App de fábrica"
---

# esp32s3_8048s070c App de fábrica

## Introducción

El `esp32s3_8048s070c_factory_app` es la aplicación de la partición de recuperación para la placa **ESP32-S3 8048S070C** — una pantalla de mando CNC con panel RGB de 800×480 y táctil capacitivo (GT911). Se ejecuta desde una partición flash `factory` dedicada y ofrece un menú de recuperación navegable con la pantalla táctil para:

- Seleccionar en qué partición OTA (`app0` / `app1`) arrancar
- Grabar en `app0` o `app1` un firmware actualizado (`esp3dfw.bin`) desde la tarjeta SD
- Grabar en la partición `ui_resources` unos recursos de UI actualizados (`ui_resources.bin`) desde la tarjeta SD
- Restaurar los metadatos de selección de arranque OTA (otadata) de los que el firmware principal guardó una copia de seguridad antes de entrar en recuperación

Este módulo sigue la misma arquitectura de código que todas las demás factory apps de este repositorio (p. ej. [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md), [`factory_app`](factory_app.md)), pero incluye algunas adaptaciones específicas de la placa:

- **Navegación solo táctil**: todos los pines de los botones físicos, codificadores y zumbador son `GPIO_NUM_NC`; sus controladores están compilados y son seguros ante valores nulos, pero no hacen nada en tiempo de ejecución.
- **Controlador de pantalla RGB en paralelo EK9716** (no SPI como `st7796` o `ili9341`, usados en otras placas).
- **Pantalla táctil capacitiva GT911 por I2C** (no la resistiva XPT2046 usada en algunas otras placas).
- **Sin hook de bootloader personalizado**: `ENABLE_CUSTOM_BOOT_LOADER` está en OFF. La recuperación se activa exclusivamente mediante el comando `[ESP444]FACTORY` en el firmware principal, que escribe la copia de seguridad OTA y cambia la partición de arranque programáticamente antes de reiniciar.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    MAIN["app_main()"]
    RESTORE["restore_otadata_from_backup()"]
    DISP["EK9716 Inicialización de pantalla\nek9716_init() + ek9716_backlight()"]
    GFX["gfx.c\nBiblioteca de gráficos por software"]
    MENU["Menú de recuperación\nBucle de dibujo y de eventos"]
    INPUT["Capa de entrada"]
    TOUCH["touch.c\nGT911 / I2C (activo)"]
    BTN["buttons.c\nProtecciones GPIO_NUM_NC - sin efecto"]
    ENC["encoder.c\nProtecciones GPIO_NUM_NC - sin efecto"]
    BUZZ["buzzer.c\nProtección GPIO_NUM_NC - sin efecto"]
    SDCARD["sdcard.c\nMontaje / desmontaje de SD SPI"]
    ACTIONS["Acciones del menú"]
    BOOT["action_boot_partition()\nesp_ota_set_boot_partition()"]
    FW["action_sd_update()\nGrabación OTA desde SD"]
    RES["action_sd_update_res()\nEscritura de partición desde SD"]
    OTA["API ESP OTA\nesp_ota_begin / write / end"]
    PART["API esp_partition\nerase_range / write"]

    MAIN --> RESTORE
    MAIN --> DISP
    DISP --> GFX
    GFX --> MENU
    MAIN --> INPUT
    INPUT --> TOUCH
    INPUT --> BTN
    INPUT --> ENC
    MENU --> ACTIONS
    ACTIONS --> BOOT
    ACTIONS --> FW
    ACTIONS --> RES
    FW --> SDCARD
    RES --> SDCARD
    FW --> OTA
    RES --> PART
    TOUCH -.->|"botón virtual\ndetección de pulsación"| MENU
    BTN -.->|"sin operación - pines NC"| MENU
    ENC -.->|"sin operación - pines NC"| MENU
    BUZZ -.->|"pitido al pulsar la pantalla táctil\n(sin operación - pin NC)"| MENU
```

---

## Estructura del módulo

```
boards/esp32s3_8048s070c/Factory/
├── main/
│   ├── main.c              — Recovery menu, OTA logic, input dispatch, main loop
│   ├── gfx.c / gfx.h       — Lightweight software graphics primitives
│   ├── touch.c / touch.h   — GT911 capacitive touch polling driver
│   ├── buttons.c / buttons.h  — GPIO button driver (null-safe for NC pins)
│   ├── buzzer.c / buzzer.h    — Bit-bang buzzer driver (null-safe for NC pin)
│   ├── encoder.c / encoder.h  — PCNT rotary encoder driver (null-safe for NC pins)
│   ├── sdcard.c / sdcard.h    — SPI SD card mount / unmount (FAT over VFS)
│   └── factory_log.h       — Compile-time-gated debug logging macros
└── tools/
    ├── flash_all.py        — Complete board flash (bootloader + partitions + factory ± firmware)
    └── flash_factory.py    — Flash factory partition only
```

---

## Detalles de los componentes

### `main.c` — Punto de entrada de la aplicación de recuperación

`app_main()` es el punto de entrada de la aplicación FreeRTOS. Su secuencia de inicio inicializa el hardware y el menú de recuperación, y después ejecuta el bucle principal de entrada/despacho.

#### Secuencia de inicio

```mermaid
sequenceDiagram
    participant PM as Encendido / Reinicio
    participant FA as app_main()
    participant OTA as Restauración OTA
    participant HW as Inicialización de hardware
    participant UI as Bucle de menú

    PM->>FA: FreeRTOS programa app_main
    FA->>OTA: restore_otadata_from_backup()
    Note over OTA: Lee la marca mágica en 0xB000+0x40<br/>Restaura las entradas otadata si son válidas<br/>Borra el sector de copia de seguridad al terminar
    FA->>HW: ek9716_init() + ek9716_backlight(true)
    FA->>HW: gfx_init()
    FA->>HW: buttons_init()  [salida anticipada, todo NC]
    FA->>HW: encoder_init()  [salida anticipada, todo NC]
    FA->>HW: touch_init()    [GT911 sobre I2C - activo]
    FA->>HW: buzzer_init()   [salida anticipada, NC]
    FA->>UI: Sondear particiones SD + probe_sd_files()
    FA->>UI: draw_menu()
    loop Bucle principal de eventos
        UI->>UI: snapshot_check() [si ENABLE_SNAPSHOT]
        UI->>UI: encoder_read()   [devuelve 0 - NC]
        UI->>UI: button_wait_press(100ms) [BTN_NONE - NC]
        UI->>UI: touch_read()
        UI->>UI: touch_hint_hit_test(x, y)
        UI->>UI: dispatch_button(vbtn)
    end
```

#### Sistema de menús

El menú de recuperación se construye dinámicamente al inicio explorando las particiones flash disponibles y el contenido de la tarjeta SD:

| Elemento del menú | Acción | Condición de visualización |
|-----------|--------|----------------|
| `Boot app0` | `esp_ota_set_boot_partition` + reinicio | Siempre |
| `Boot app1` | `esp_ota_set_boot_partition` + reinicio | Solo si `app1` existe en la memoria flash |
| `SD -> app0` | Grabar `esp3dfw.bin` en `app0` mediante la API OTA | Siempre |
| `SD -> app1` | Grabar `esp3dfw.bin` en `app1` mediante la API OTA | Solo si existe `app1` |
| `SD -> resources` | Grabar `ui_resources.bin` en la partición `ui_resources` | Siempre |

El elemento seleccionado se resalta con un recuadro de contorno azul y un texto azul brillante. La navegación se realiza mediante tres iconos de botones virtuales dibujados en una barra en la parte inferior de la pantalla.

#### Diseño de la pantalla

```
┌────────────────────────────────────────────────────────────────────┐ y=0
│             Recovery vX.Y.Z                (header)                │ y=13
│ ───────────────────────────────────────────────────────────────── │ y=40
│             Active: app0                   (OTA status)            │ y=45
│  SD: FW  RES                               (SD indicators)         │ y=68
│ ───────────────────────────────────────────────────────────────── │ y=88
│  ┌──────────────────────────────────────┐  MENU_START_Y=94          │
│  │  Boot app0                           │  MENU_ITEM_H=34           │
│  ├──────────────────────────────────────┤                           │
│  │▓▓  SD -> app0  (selected)  ▓▓▓▓▓▓▓▓│  blue highlight            │
│  ├──────────────────────────────────────┤                           │
│  │  SD -> resources                     │                           │
│  └──────────────────────────────────────┘                           │
│ ───────────────────────────────────────────────────────────────── │ STATUS_Y-7
│             Power off to cancel            (footer / status)       │ STATUS_Y
│ ───────────────────────────────────────────────────────────────── │ BTN_HINT_BASE_Y
│      ↑ (BTN_1)     ↓ (BTN_2)     ✓ (BTN_3)   (virtual buttons)   │
└────────────────────────────────────────────────────────────────────┘ y=479
 x=0                   x=400                  x=799
```

> **Nota de orientación**: el panel físico es de 800×480 en apaisado, pero la carcasa del mando CNC lo monta rotado 90°. Por eso, el lienzo lógico de gfx/LVGL se trata internamente como vertical (igual que el diseño de referencia usado para otras placas de 480 de ancho). Las constantes de diseño se escalan ×0.85 respecto a esas placas de referencia para ajustarse al lienzo físico más ancho de esta placa.

---

### `gfx.c` — Biblioteca gráfica

Un renderizador de software ligero que escribe directamente en la pantalla EK9716 mediante `ek9716_flush()`. No se mantiene un búfer de fotograma completo en la RAM; cada llamada de dibujo envía de inmediato los píxeles al panel. Un único `line_buf[SCREEN_WIDTH]` estático proporciona un búfer de trabajo a nivel de fila para agrupar tramos horizontales.

```mermaid
graph LR
    APP["main.c\nDraw calls"]
    GFX["gfx.c\nPrimitives\ngfx_clear / gfx_fill_rect\ngfx_rect / gfx_hline / gfx_vline\ngfx_draw_char / gfx_draw_string"]
    FLUSH["gfx_flush() - envoltorio interno"]
    EK["ek9716_flush()\nRGB565 big-endian to RGB panel"]
    SNAP["snap_write()\nRGB565 native-endian to SD file"]

    APP --> GFX
    GFX --> FLUSH
    FLUSH --> EK
    FLUSH -.->|"if ENABLE_SNAPSHOT\nand s_snap_file != NULL"| SNAP
```

Todos los datos de píxeles se intercambian de bytes del formato nativo a RGB565 big-endian antes de enviarse a `ek9716_flush()` (el formato de línea del panel). `snap_write()` vuelve a intercambiarlos al orden de bytes nativo para el formato de archivo.

#### Función de instantánea (`ENABLE_SNAPSHOT`)

Cuando se compila con `ENABLE_SNAPSHOT`, cada llamada a `gfx_flush()` también escribe en un archivo de instantánea abierto en la tarjeta SD:

- `gfx_snapshot_begin(filepath)` — abre el archivo, escribe una cabecera de 8 bytes (`uint32_t width LE` + `uint32_t height LE`) y después rellena de ceros el área de píxeles.
- Cualquier llamada posterior a `gfx_flush()` se sitúa en el desplazamiento correcto del archivo y escribe esa región.
- `gfx_snapshot_end()` — cierra y finaliza el archivo.
- `gfx_snapshot_is_capturing()` — devuelve `true` mientras hay una captura en curso.
- En el bucle principal, `snapshot_check()` sondea GPIO0 (el botón BOOT) con antirrebote y llama a `snapshot_take()` al pulsarlo. `snapshot_take()` provoca un redibujado completo de la pantalla para que el archivo de captura contenga un fotograma completo.
- Los archivos se llaman `snap000.raw`, `snap001.raw`, … y el contador se mantiene entre pulsaciones dentro de un mismo arranque.

**Formato del archivo de instantánea**:
```
Offset  Size    Content
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   RGB565 pixels, native endian, row-major
```

---

### `touch.c` / `touch.h` — Controlador táctil

Envoltorio ligero de sondeo sobre el componente compartido `touch_gt911` de [`touch_drivers`](touch_drivers.md), que utiliza las mismas rutas de hardware que el `board_init.c` del firmware principal.

```c
typedef struct {
    bool    pressed;
    int16_t x;   // calibrated screen coordinates (0 … SCREEN_WIDTH-1)
    int16_t y;   // calibrated screen coordinates (0 … SCREEN_HEIGHT-1)
} touch_point_t;
```

**Escalado de coordenadas**: los valores `x_max` / `y_max` del GT911 leídos de los registros del dispositivo no coinciden con la resolución física del panel de 800×480 en este hardware. Las coordenadas sin procesar se reescalan en `touch_read()`:

```c
pt.x = data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

#### Detección de pulsación en botones virtuales

`touch_hint_hit_test(x, y)` asigna una coordenada táctil a uno de los tres botones virtuales de navegación. Los límites de las columnas son los puntos medios entre las posiciones centrales reales de los iconos (`BTN_HINT_CX1`, `BTN_HINT_CX2`, `BTN_HINT_CX3`) en lugar de tercios del ancho de la pantalla — los iconos están agrupados en torno al centro horizontal del lienzo apaisado ancho, por lo que tercios de igual ancho desalinearían los objetivos de pulsación.

```mermaid
graph LR
    T["touch_read()\nx, y, pressed"]
    HIT["touch_hint_hit_test(x, y)"]
    NONE["BTN_NONE\ny está por encima de BTN_HINT_BASE_Y"]
    B1["BTN_1  flecha hacia arriba\nx está a la izquierda de boundary_1_2"]
    B2["BTN_2  flecha hacia abajo\nentre boundary_1_2 y boundary_2_3"]
    B3["BTN_3  marca de verificación\nx está a la derecha de boundary_2_3"]

    T --> HIT
    HIT --> NONE
    HIT --> B1
    HIT --> B2
    HIT --> B3
```

Al confirmar un toque en la barra de indicaciones:
1. `draw_button_hint_pressed(vbtn)` vuelve a dibujar el icono con `BTN_PRESSED_COLOR` (violeta).
2. Se llama a `buzzer_beep_short()` (no-op en esta placa).
3. Retardo de 80 ms para la respuesta visual.
4. `draw_button_hints()` vuelve a dibujar la barra con sus colores normales.
5. `dispatch_button(vbtn)` ejecuta la acción asignada.

---

### `buttons.c` — Controlador de botones

Controlador estándar de entrada GPIO activo en bajo con rebote por software de 50 ms y detección de liberación. El auxiliar `pin_bit()` devuelve `0ULL` para cualquier pin `GPIO_NUM_NC`, lo que evita la construcción de una máscara de bits no válida. `buttons_init()` sale inmediatamente cuando la máscara compuesta de pines es cero (los tres botones son NC en esta placa), por lo que no se configura incorrectamente ningún GPIO.

`button_wait_press(timeout_ms)`:
- Sondea en incrementos de 20 ms hasta `timeout_ms`.
- Al detectar una pulsación, espera un rebote adicional de 50 ms, vuelve a comprobar y después espera la liberación + 50 ms de rebote de liberación.
- Se llama con `timeout_ms = 100` en el bucle principal para seguir respondiendo al codificador sin bloquear.

---

### `encoder.c` — Controlador de codificador rotatorio

Utiliza el periférico PCNT (Pulse Counter) del ESP32 para la decodificación de cuadratura completa. `ENCODER_A_PIN` y `ENCODER_B_PIN` son ambos `GPIO_NUM_NC` en esta placa; `encoder_init()` omite la configuración de PCNT y `encoder_read()` devuelve `0` de forma incondicional.

Cuando los pines están presentes en otras placas:
- Los límites alto/bajo de PCNT de ±1000 evitan el desbordamiento del contador.
- El filtro de glitches de 1000 ns coincide con el ajuste del firmware principal.
- Decodificación de cuadratura: flancos del canal A en el pin A, nivel en el pin B; flancos del canal B en el pin B, nivel en el pin A.
- 4 pulsos por detente (`PULSES_PER_DETENT`).
- El contador se limpia tras cada lectura distinta de cero; cualquier resto inferior a un detente se descarta (aceptable con intervalos de sondeo de ~100 ms).
- Rotación en sentido horario (CW) → `menu_move(-1)` (arriba); antihorario (CCW) → `menu_move(+1)` (abajo).

---

### `buzzer.c` — Controlador del buzzer

Salida de onda cuadrada por software (bit-banging) a 2700 Hz durante 40 ms mediante `esp_rom_delay_us()`. `BUZZER_PIN` es `GPIO_NUM_NC` en esta placa; tanto `buzzer_init()` como `buzzer_beep_short()` salen antes de tiempo sin tocar el GPIO. Cuando está presente en otras placas, el buzzer ofrece una confirmación audible al pulsar los botones virtuales.

---

### `sdcard.c` — Controlador de la tarjeta SD

Tarjeta SD basada en SPI que utiliza `esp_vfs_fat_sdspi_mount()` / `esp_vfs_fat_sdcard_unmount()` de ESP-IDF. Un indicador estático `spi_bus_inited` garantiza que el bus SPI se inicialice una sola vez, incluso en ciclos repetidos de montaje / desmontaje. El bus SPI se mantiene intencionadamente inicializado después de `sdcard_unmount()` para no interferir con el bus SPI de la pantalla TFT.

Aspectos destacados de la configuración de montaje:
- `format_if_mount_failed = false` — nunca formatea una tarjeta no reconocida.
- `max_files = 4` — suficiente para las operaciones de lectura y renombrado del firmware.
- `disk_status_check_enable = true` — detecta la extracción de la tarjeta.

---

### `factory_log.h` — Puerta de registro de depuración

```mermaid
graph LR
    CFG["CMakeLists.txt\nENABLE_FACTORY_DEBUG_LOG"]
    ON["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD maps to ESP_LOGI(...)"]
    OFF["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD compiles to nothing"]
    SIL["factory_log_silence_sd_stack()\nesp_log_level_set per tag to NONE\nsdmmc / vfs_fat_sdmmc / sdmmc_periph\nsdmmc_req / sdmmc_common\nfatfs / sdspi / sd_diskio"]

    CFG -->|ON| ON
    CFG -->|OFF| OFF
    ON -.->|"se invoca en app_main en cualquier caso"| SIL
    OFF -.->|"se invoca en app_main en cualquier caso"| SIL
```

`ESP_LOGW` / `ESP_LOGE` están siempre activos, independientemente de `FACTORY_LOG_LEVEL`. Los registros internos de arranque de ESP-IDF (emitidos antes de `app_main()`) se silencian mediante una superposición independiente, `sdkconfig.prod_log`, aplicada en tiempo de compilación cuando `ENABLE_FACTORY_DEBUG_LOG` está en OFF. `factory_log_silence_sd_stack()` silencia las etiquetas del controlador SD/FAT en tiempo de ejecución; en compilaciones de depuración (`FACTORY_LOG_LEVEL=1`) el límite del sdkconfig se eleva a INFO para todo, lo que de otro modo inundaría la salida con los detalles internos de la pila SD.

---

## Mecanismo de copia de seguridad / restauración OTA

Esta placa no utiliza un gancho personalizado en el cargador de arranque. El modo de recuperación se activa cuando el firmware principal ejecuta el comando `[ESP444]FACTORY` (`esp444.cpp`), lo que provoca lo siguiente:

1. Copia de seguridad de las dos entradas de otadata de 32 bytes en `OTADATA_BACKUP_OFFSET` (0xB000).
2. Escribe la palabra mágica `0xAA55AA55` en `OTADATA_BACKUP_OFFSET + 0x40`.
3. Llama a `esp_ota_set_boot_partition(factory)` y reinicia.

En cada arranque, la aplicación de fábrica comprueba y procesa esta copia de seguridad antes de tocar la pantalla:

```mermaid
sequenceDiagram
    participant F as app_main de fábrica
    participant BK as Flash en 0xB000 (sector de copia de seguridad)
    participant OD as Flash en 0x10000 (otadata)

    F->>BK: esp_flash_read(magic at offset +0x40, 4 bytes)
    alt magic == 0xAA55AA55
        BK-->>F: copia de seguridad válida presente
        F->>BK: leer entry1 (32 bytes en +0x00)
        F->>BK: leer entry2 (32 bytes en +0x20)
        alt ambas entradas no vacías (no todas 0xFF)
            F->>OD: esp_flash_erase_region(0x10000, 4 KB)
            F->>OD: esp_flash_erase_region(0x11000, 4 KB)
            F->>OD: esp_flash_write(entry1 to 0x10000)
            F->>OD: esp_flash_write(entry2 to 0x11000)
        else las entradas están vacías
            Note over F: Omitir escritura - otadata permanece borrado
        end
        F->>BK: esp_flash_erase_region(0xB000, 4 KB) para borrar magic
        F-->>F: devuelve true
    else no hay magic válido
        F-->>F: omitir restauración, devuelve false
    end
```

> ⚠️ **Restricciones críticas para `OTADATA_BACKUP_OFFSET` (0xB000)**:
> - Debe estar después del final del bootloader.
> - Debe estar antes de la tabla de particiones (`CONFIG_PARTITION_TABLE_OFFSET = 0xC000`).
> - Debe estar alineado a 4 KB.
> - No debe solaparse con ninguna partición.
>
> El `sdkconfig` de fábrica **debe** establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y` porque `esp_flash_erase_region(NULL, 0xB000, …)` apunta a una dirección situada por debajo de la primera partición de datos, lo que ESP-IDF rechaza de forma predeterminada. Esto es intencional: la aplicación de fábrica es una herramienta de recuperación privilegiada.
>
> Al portar a una nueva placa, recalcule `OTADATA_BACKUP_OFFSET` y actualice **ambos** este archivo y `main/core/commands/esp444.cpp` con el mismo valor.

---

## Flujo de grabación de firmware / recursos en la tarjeta SD

```mermaid
flowchart TD
    START["execute_selected_action()"]
    MOUNT["sdcard_mount()"]
    FOPEN["fopen esp3dfw.bin o ui_resources.bin"]
    SIZE_CHECK["Validar: 0 < tamaño <= tamaño de la partición"]
    SCREEN["draw_flashing_screen()\n¡No apague la alimentación!"]
    BEGIN["esp_ota_begin() para el firmware\no esp_partition_erase_range() para los recursos"]
    LOOP["Leer bloques de 1024 B\nfread y luego esp_ota_write o esp_partition_write\ndraw_progress(percent)"]
    FINISH["esp_ota_end() + esp_ota_set_boot_partition()\nsolo ruta del firmware"]
    RESULT_OK["draw_result con éxito\nrenombrar a .ok\nvTaskDelay 2s\nesp_restart()"]
    RESULT_FAIL["draw_result con fallo\nrenombrar a .bad\nvTaskDelay 3s\nprobe_sd_files() + draw_menu()"]
    ABORT["esp_ota_abort(ota_handle)"]

    START --> MOUNT
    MOUNT -->|fallo| RESULT_FAIL
    MOUNT -->|ok| FOPEN
    FOPEN -->|fallo| RESULT_FAIL
    FOPEN -->|ok| SIZE_CHECK
    SIZE_CHECK -->|inválido| RESULT_FAIL
    SIZE_CHECK -->|válido| SCREEN
    SCREEN --> BEGIN
    BEGIN -->|fallo| RESULT_FAIL
    BEGIN -->|ok| LOOP
    LOOP -->|error de lectura o escritura| ABORT
    ABORT --> RESULT_FAIL
    LOOP -->|todos los bytes escritos| FINISH
    FINISH -->|fallo| RESULT_FAIL
    FINISH -->|ok| RESULT_OK
```

**Detección de SD**: `probe_sd_files()` monta la tarjeta SD, comprueba la existencia de `esp3dfw.bin` y `ui_resources.bin`, establece los indicadores `sd_has_fw` / `sd_has_res` y después la desmonta. Estos indicadores controlan la fila de indicadores de SD (`draw_sd_indicators()`), pero **no** si aparecen los elementos del menú de SD: esos siempre están presentes, independientemente del contenido de la tarjeta.

**Comprobación de la variante de recursos**: al grabar `ui_resources.bin`, se inspeccionan los primeros 16 bytes para buscar el valor mágico `ESP3`. Si está presente, se registra la cadena de variante de 12 bytes incrustada, de modo que se puedan detectar discrepancias entre el firmware y los recursos antes de que finalice la grabación.

---

## Flujo de despacho de entradas

```mermaid
flowchart TD
    LOOP["Iteración del bucle principal"]
    SNAP["snapshot_check()\nSondeo de antirrebote de GPIO0 - solo ENABLE_SNAPSHOT"]
    ENC["encoder_read()\ndevuelve 0 en esta placa - pines NC"]
    BTN["button_wait_press(100ms)\ndevuelve BTN_NONE en esta placa - pines NC"]
    TOUCH["touch_read()\nSondeo de GT911 - activo en esta placa"]
    HITTEST["touch_hint_hit_test(x, y)\nMapeo de la columna del botón virtual"]
    FEEDBACK["draw_button_hint_pressed()\nbuzzer_beep_short() no-op\nvTaskDelay 80ms\ndraw_button_hints()"]
    DISPATCH["dispatch_button(btn_id)"]
    UP["menu_move(-1)\nBTN_1 o codificador CW"]
    DOWN["menu_move(+1)\nBTN_2 o codificador CCW"]
    SELECT["execute_selected_action()\nBTN_3"]

    LOOP --> SNAP
    SNAP --> ENC
    ENC -->|enc mayor que 0| UP
    ENC -->|enc menor que 0| DOWN
    ENC -->|enc es igual a 0| BTN
    BTN --> TOUCH
    TOUCH -->|no pulsado o fuera de la barra de indicaciones| LOOP
    TOUCH -->|pulsado en la barra de indicaciones| HITTEST
    HITTEST --> FEEDBACK
    FEEDBACK --> DISPATCH
    DISPATCH --> UP
    DISPATCH --> DOWN
    DISPATCH --> SELECT
    UP --> LOOP
    DOWN --> LOOP
    SELECT --> LOOP
```

---

## Sistema de compilación

La aplicación de fábrica es un proyecto ESP-IDF independiente cuya raíz está en `boards/esp32s3_8048s070c/Factory/`. Comparte la infraestructura de scripts de compilación con los objetivos de firmware principales de esta placa; consulte [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) para ver la lista completa de variantes y el pipeline de compilación.

### Comandos de compilación

```bash
# From the repository root — using the board's build script:
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --clean

# Check-only (CMake configure without building):
python boards/esp32s3_8048s070c/build_scripts/build_one.py factory --check

# Directly with idf.py (from the factory app directory):
cd boards/esp32s3_8048s070c/Factory
idf.py -B build/factory build
idf.py -B build/factory flash monitor
```

### Principales banderas de compilación de CMake

| Bandera | Efecto |
|------|--------|
| `ENABLE_FACTORY_DEBUG_LOG` | Establece `FACTORY_LOG_LEVEL=1`; habilita la salida de `FACTORY_LOGD` → `ESP_LOGI` |
| `ENABLE_SNAPSHOT` | Añade la captura de instantáneas de GPIO0; requiere que la tarjeta SD sea accesible durante el uso |
| `ENABLE_CUSTOM_BOOT_LOADER` | **Siempre OFF** en esta placa — no se necesita ningún hook de bootloader |

---

## Herramientas de grabación

### `tools/flash_all.py` — Grabación completa de la placa

Orquesta una grabación completa o parcial mediante `esptool` a través de `subprocess`. Tres modos mutuamente excluyentes:

| Modo | Comando | Archivos grabados |
|------|---------|---------------|
| `--recovery` | Configuración inicial / de sustitución | `bootloader.bin` + `partitions.bin` + `factory.bin` |
| `--full --fw <bin>` | Imagen completa que incluye el firmware | Todo lo de `--recovery` + firmware en `app0` |
| `--fw <bin>` | Iteración de desarrollo: solo firmware | `esp3dfw.bin` en `0x20000` |

Mapa fijo de direcciones de grabación:

| Desplazamiento | Contenido |
|--------|---------|
| `0x1000` | `bootloader.bin` |
| `0xC000` | `partitions.bin` (región de bootloader de 44 KB — mayor que el `0x8000` predeterminado de ESP-IDF) |
| `0x20000` | Firmware de `app0` |
| Detectado automáticamente | `factory.bin` (analizado desde `partitions*.csv`; usa `0x7A0000` de forma predeterminada para distribuciones de 8 MB) |

El puerto se detecta automáticamente escaneando las descripciones USB-UART de CP210x, CH340, CH910 y FTDI; `--port` lo anula.

### `tools/flash_factory.py` — Solo la partición factory

Útil para actualizar la app de recuperación sin molestar al firmware principal. Lee automáticamente el desplazamiento de la partición factory desde el CSV de la tabla de particiones.

```bash
python flash_factory.py                           # auto-detect port and offset
python flash_factory.py --port /dev/ttyUSB0      # specify port
python flash_factory.py --port COM3 --offset 0x7A0000   # manual offset
python flash_factory.py --bin custom_factory.bin          # custom binary
```

---

## Relación con otros módulos

| Módulo | Relación |
|--------|-------------|
| [`esp32s3_8048s070c_bsp`](esp32s3_8048s070c_bsp.md) | Comparte el mismo hardware físico (panel EK9716, táctil GT911, definiciones de pines de `hw_config.h`), pero la app de fábrica controla los periféricos directamente sin LVGL |
| [`pibot_pendant_v1_0_factory_app`](pibot_pendant_v1_0_factory_app.md) | Diseño de referencia principal — arquitectura de menús idéntica y mecanismo de copia de seguridad OTA; difiere en la pantalla SPI ILI9341, el táctil resistivo XPT2046 y los botones físicos / codificador / zumbador |
| [`factory_app`](factory_app.md) | Documentación del patrón entre placas — cubre la estructura de código compartida común a todas las apps de fábrica |
| [`esp32s3_8048s070c_build`](esp32s3_8048s070c_build_scripts.md) | Scripts de compilación compartidos por esta app de fábrica y todas las variantes principales del firmware para esta placa |
| [`touch_drivers`](touch_drivers.md) | Componente `touch_gt911` reutilizado tal cual desde `hardware/common/drivers/touch_gt911` |
| [`display_drivers_rgb`](display_drivers_rgb.md) | Controlador del panel paralelo RGB EK9716 al que hace referencia `gfx.c` mediante `ek9716_flush()` |

## Referencia de constantes clave

| Constante | Valor | Descripción |
|----------|-------|-------------|
| `OTADATA_OFFSET` | `0x10000` | Dirección flash de la partición de datos OTA |
| `OTADATA_SECTOR_SIZE` | `0x1000` | Tamaño de cada sector de otadata (4 KB) |
| `OTADATA_ENTRY_SIZE` | `32` | Tamaño de una entrada de otadata en bytes |
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Dirección del sector de copia de seguridad (entre el bootloader y la tabla de particiones) |
| `BACKUP_MAGIC_OFFSET` | `0x40` | Desplazamiento dentro del sector de copia de seguridad para la palabra mágica |
| `BACKUP_MAGIC` | `0xAA55AA55` | Valor mágico que confirma que hay una copia de seguridad válida |
| `SCREEN_WIDTH` | `800` | Anchura lógica de la pantalla en píxeles |
| `SCREEN_HEIGHT` | `480` | Altura lógica de la pantalla en píxeles |
| `FONT_WIDTH` | `12` | Anchura del glifo en píxeles (font12x24) |
| `FONT_HEIGHT` | `24` | Altura del glifo en píxeles (font12x24) |
| `MENU_START_Y` | `94` | Coordenada Y del primer elemento del menú |
| `MENU_ITEM_H` | `34` | Altura de cada fila de elemento del menú en píxeles |
| `BTN_CIRCLE_R` | `30` | Radio de los iconos circulares de los botones virtuales |
| `BEEP_FREQ_HZ` | `2700` | Frecuencia de salida del zumbador |
| `BEEP_DURATION_MS` | `40` | Duración del pitido del zumbador |
| `DEBOUNCE_MS` | `50` | Período de rebote (debounce) de pulsación / liberación del botón |
| `PULSES_PER_DETENT` | `4` | Pulsos sin procesar de PCNT por detente del codificador |
| `FW_FILENAME` | `/sdcard/esp3dfw.bin` | Binario de firmware esperado en la tarjeta SD |
| `RES_FILENAME` | `/sdcard/ui_resources.bin` | Binario de recursos de la interfaz esperado en la tarjeta SD |
| `FW_OK_FILENAME` | `/sdcard/esp3dfw.ok` | Binario de firmware renombrado tras una grabación correcta |
| `FW_BAD_FILENAME` | `/sdcard/esp3dfw.bad` | Binario de firmware renombrado tras una grabación fallida |


## Documentos de diseño (repositorio)

- [factory_app_technical_doc.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/factory_app_technical_doc.md)
