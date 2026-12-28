---
title: "esp32s3_8048_touch_lcd_7_factory"
---

# esp32s3_8048_touch_lcd_7_factory

El módulo `esp32s3_8048_touch_lcd_7_factory` es la **aplicación de partición de fábrica/recuperación** para la placa ESP32-S3 8048 Touch LCD 7", una placa de 7 pulgadas con pantalla RGB paralela de 800×480 y una pantalla táctil capacitiva Goodix GT911. Se ejecuta como una aplicación C independiente de ESP-IDF, sin dependencia de LVGL, que ocupa la partición OTA `factory` en la memoria flash y ofrece un menú de recuperación navegable con la pantalla táctil.

En la aplicación de recuperación se entra exclusivamente mediante un **disparador de software** desde el firmware principal (comando `[ESP444]FACTORY`). Esta placa no tiene ningún botón físico, por lo que no hay un gancho personalizado en el bootloader. El firmware principal hace una copia de seguridad de `otadata` antes de cambiar de partición, y la aplicación de fábrica la restaura al arrancar.

Sus cuatro responsabilidades principales son:

1. **Restaurar el estado de arranque OTA** — recuperar la copia de seguridad de `otadata` escrita por el firmware principal antes de cambiar a la partición de fábrica.
2. **Selección de la partición de arranque** — permitir que el operador cambie la partición OTA activa (`app0` / `app1`) y reinicie.
3. **Grabación del firmware** — transferir `esp3dfw.bin` desde la tarjeta SD a `app0` o `app1` mediante la API OTA de ESP-IDF.
4. **Grabación de los recursos de la interfaz** — borrar y escribir `ui_resources.bin` desde la tarjeta SD en la partición de datos `ui_resources`.

---

## Tabla de contenidos

1. [Posición del módulo en el sistema](#1-posición-del-módulo-en-el-sistema)
2. [Contexto de hardware](#2-contexto-de-hardware)
3. [Arquitectura del módulo](#3-arquitectura-de-módulos)
4. [Aplicación de fábrica (`Factory/main/`)](#4-aplicación-de-fábrica-factorymain)
   - 4.1 [Secuencia de inicialización](#41-secuencia-de-inicialización)
   - 4.2 [Restauración de la copia de seguridad OTA](#42-restauración-de-la-copia-de-seguridad-ota)
   - 4.3 [Sistema de menús](#43-sistema-de-menús)
   - 4.4 [Navegación táctil](#44-navegación-táctil)
   - 4.5 [Acción de grabación del firmware](#45-acción-de-grabación-de-firmware)
   - 4.6 [Acción de grabación de recursos](#46-acción-de-grabación-de-recursos)
   - 4.7 [Subsistema de instantáneas (opcional)](#47-subsistema-de-instantáneas-opcional)
5. [Capa gráfica (`gfx.c`)](#5-capa-de-gráficos-gfxc)
6. [Controladores periféricos](#6-controladores-periféricos)
   - 6.1 [Táctil — GT911 (I2C)](#61-táctil--gt911-i2c)
   - 6.2 [Tarjeta SD (SPI)](#62-tarjeta-sd-spi)
   - 6.3 [Botones](#63-botones)
   - 6.4 [Zumbador](#64-zumbador)
   - 6.5 [Codificador rotatorio](#65-codificador-rotatorio)
   - 6.6 [Puerta de registro (`factory_log.h`)](#66-puerta-de-registro-factory_logh)
7. [Integración del expandidor de E/S CH422G](#7-integración-del-expander-de-es-ch422g)
8. [Sistema de compilación (`build_scripts/`)](#8-sistema-de-compilación-build_scripts)
9. [Mapa de flash y distribución OTA](#9-mapa-de-memoria-flash-y-diseño-de-ota)
10. [Diagramas de flujo de datos](#10-diagramas-de-flujo-de-datos)
11. [Módulos relacionados](#11-módulos-relacionados)

---

## 1. Posición del módulo en el sistema

Este módulo es un **módulo hijo** del destino de placa `esp32s3_8048_touch_lcd_7` y uno de los tres submódulos que constituyen el paquete completo de la placa:

```mermaid
graph TD
    esp32s3_8048_touch_lcd_7["esp32s3_8048_touch_lcd_7<br/>(raíz de la placa)"]
    esp32s3_8048_touch_lcd_7_factory["esp32s3_8048_touch_lcd_7_factory<br/>(este módulo - Factory/main/)"]
    esp32s3_8048_touch_lcd_7_bsp["esp32s3_8048_touch_lcd_7_bsp<br/>(components/bsp/)"]
    esp32s3_8048_touch_lcd_7_build["esp32s3_8048_touch_lcd_7_build_scripts<br/>(build_scripts/)"]

    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_factory
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_bsp
    esp32s3_8048_touch_lcd_7 --> esp32s3_8048_touch_lcd_7_build
```

La app de fábrica está **separada del firmware principal**. Reside en la partición OTA `factory` del ESP32-S3 y solo se accede a ella mediante el disparador por software `[ESP444]FACTORY` que emite el firmware principal (consulte `esp444.cpp`). Esta placa no tiene un hook de bootloader personalizado: no dispone de ningún botón físico que haya que mantener pulsado durante el encendido, por lo que `ENABLE_CUSTOM_BOOT_LOADER` está en `OFF` en `CMakeLists.txt`.

En contraste, las placas que **sí** tienen un hook de bootloader personalizado (p. ej. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`) permiten al usuario mantener pulsado un botón físico al encender para entrar en recuperación: consulte [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contexto de hardware

| Característica | Valor |
|---------|-------|
| SoC | ESP32-S3 (Xtensa LX7 de doble núcleo, 240 MHz) |
| Panel de pantalla | Compatible con ST7262, 800×480, RGB565 de 16 bits en paralelo, 7 pulgadas |
| Lienzo lógico | **800×480 apaisado** (nativo, sin rotación en la app de fábrica) |
| CI táctil | Goodix GT911 (capacitivo, I2C en 0x5D o 0x14) |
| Expansor de E/S | CH422G (I2C, en el mismo bus que el GT911) — CS de la tarjeta SD y retroiluminación |
| Botones físicos | **Ninguno** — `BUTTON_1/2/3_PIN` todos en `GPIO_NUM_NC` |
| Codificador rotatorio | **Ninguno** — `ENCODER_A/B_PIN` todos en `GPIO_NUM_NC` |
| Zumbador | **Ninguno** — `BUZZER_PIN` en `GPIO_NUM_NC` |
| CS de la tarjeta SD | **No es un GPIO directo** — se activa mediante CH422G EXIO3 |
| PSRAM | Sí (usada solo por los búferes LVGL del firmware principal, no por la app de fábrica) |

La app de fábrica usa el panel en **orientación apaisada nativa de 800×480**: no se establecen las banderas `swap_xy` / `mirror` ni hace falta ninguna separación entre la resolución física y la lógica. Esto difiere de algunas placas hermanas (p. ej. `esp32s3_bzm_tft35_gt911`) que se montan giradas en la carcasa del mando.

> **Nota sobre el informe de coordenadas del GT911:** El GT911 de esta placa informa por sí mismo de valores `x_max` / `y_max` que **no** coinciden con la resolución física del panel de 800×480. Las coordenadas sin procesar deben reescalarse mediante `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()`, un paso que las banderas internas del controlador compartido `touch_gt911` no gestionan de forma automática. Consulte §6.1 para más detalles.

---

## 3. Arquitectura de módulos

```mermaid
graph TB
    subgraph Factory["Aplicación de fábrica - Factory/main/"]
        main["main.c<br/>(app_main, menú, acciones)"]
        gfx["gfx.c<br/>(dibujo de píxeles, instantánea)"]
        touch["touch.c<br/>(envoltura de sondeo GT911)"]
        sdcard["sdcard.c<br/>(montaje/desmontaje SPI)"]
        buttons["buttons.c<br/>(antirrebote GPIO, sin efecto en NC)"]
        buzzer["buzzer.c<br/>(pitido bit-bang, sin efecto en NC)"]
        encoder["encoder.c<br/>(cuadratura PCNT, sin efecto en NC)"]
        flog["factory_log.h<br/>(habilitación de registro en tiempo de compilación)"]
    end

    subgraph SharedHW["Controladores de hardware compartidos"]
        gt911["touch_gt911<br/>(hardware/common/drivers/)"]
        bus_i2c["bus_i2c<br/>(hardware/common/drivers/)"]
        ch422g["io_ch422g<br/>(hardware/common/drivers/)"]
        st7262_drv["st7262<br/>(Factory/main/st7262.c)"]
        font["font12x24<br/>(Factory/main/)"]
    end

    subgraph ESP_IDF["API de ESP-IDF"]
        ota["esp_ota_ops"]
        flash["esp_flash / esp_partition"]
        fat["esp_vfs_fat + sdspi"]
        pcnt["driver/pulse_cnt"]
        lcd["esp_lcd (panel RGB)"]
    end

    main --> gfx
    main --> touch
    main --> sdcard
    main --> buttons
    main --> buzzer
    main --> encoder
    main --> flog
    main --> ch422g

    touch --> gt911
    touch --> bus_i2c
    gfx --> st7262_drv
    gfx --> font
    ch422g --> bus_i2c

    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
    st7262_drv --> lcd
    main --> ota
    main --> flash
```

---

## 4. Aplicación de fábrica (`Factory/main/`)

### 4.1 Secuencia de inicialización

`app_main()` ejecuta la siguiente secuencia de arranque antes de entrar en el bucle principal de eventos:

```mermaid
flowchart TD
    A["app_main()"] --> B["factory_log_silence_sd_stack()"]
    B --> C["restore_otadata_from_backup()"]
    C --> D["st7262_init()"]
    D --> E{¿Inicialización OK?}
    E -- No --> ABORT["abort()  (esperar 200 ms primero para vaciar la UART)"]
    E -- Sí --> F["st7262_backlight(true) + gfx_init()"]
    F --> G["buttons_init()  (no-op: todos los pines NC)"]
    G --> H["encoder_init()  (no-op: todos los pines NC)"]
    H --> I["touch_init()  ← activa el bus I2C"]
    I --> J["io_ch422g_configure()  ← usa el mismo bus I2C"]
    J --> K["buzzer_init()  (no-op: pin NC)"]
    K --> L["Detectar particiones (¿has_app1?)"]
    L --> M["Construir elementos del menú"]
    M --> N["probe_sd_files()"]
    N --> O["draw_menu()"]
    O --> P{ENABLE_SNAPSHOT?}
    P -- Sí --> Q["gpio_config GPIO0 (botón BOOT)"]
    P -- No --> R
    Q --> R["Bucle principal de eventos"]
```

**Restricción crítica de orden:** `touch_init()` inicializa el bus I2C compartido (`bus_i2c_init()`) como efecto secundario. `io_ch422g_configure()` **debe seguir a** `touch_init()`: utiliza el mismo bus I2C y fallará si se llama antes de que el bus esté activo. De forma similar, `probe_sd_files()` debe seguir a `io_ch422g_configure()`, que mantiene el CS de la tarjeta SD en nivel bajo de manera permanente mediante CH422G EXIO3.

### 4.2 Restauración de la copia de seguridad OTA

El firmware principal (ver `esp444.cpp`) escribe una copia de seguridad de las dos entradas de datos OTA en un sector reservado de 4 KB **antes** de cambiar la partición de arranque a `factory`. Esta copia de seguridad se encuentra en `OTADATA_BACKUP_OFFSET = 0xB000`, en una zona segura entre el final del bootloader y la tabla de particiones en `0xC000`. Una palabra mágica de 32 bits (`0xAA55AA55`) en `+0x40` dentro del sector de la copia de seguridad indica que la copia es válida.

`restore_otadata_from_backup()` se ejecuta al inicio absoluto de `app_main()`, antes de cualquier inicialización de la pantalla o de los periféricos. El algoritmo es:

```mermaid
flowchart TD
    R1["Leer el magic en 0xB000 + 0x40"] --> R2{¿magic == 0xAA55AA55?}
    R2 -- No --> R_SKIP["Devolver false (sin copia de seguridad)"]
    R2 -- Sí --> R3["Leer 2 entradas OTA de 32 bytes<br/>desde 0xB000"]
    R3 --> R4{¿Ambas entradas son todo 0xFF?}
    R4 -- Sí --> CLEAR["goto clear_backup"]
    R4 -- No --> R5["Borrar los sectores OTADATA<br/>(0x10000 + 0x11000, 4 KB cada uno)"]
    R5 --> R6["Volver a escribir las entradas no vacías<br/>en OTADATA"]
    R6 --> CLEAR
    CLEAR["Borrar el sector de copia de seguridad 0xB000<br/>(evitar una restauración doble en el próximo arranque)"]
    CLEAR --> DONE["Devolver true"]
```

> **Se requiere `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED`:** `esp_flash_erase_region(NULL, 0xB000, …)` apunta a una dirección situada por debajo de la primera partición de ESP-IDF. La configuración predeterminada de ESP-IDF (`CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS`) la rechaza. El `sdkconfig` de la versión de fábrica debe establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Esto es intencionado: la aplicación de fábrica es una herramienta de recuperación privilegiada con acceso directo a la memoria flash.

Consulte [factory_update_actions_otadata.md](factory_update_actions_otadata.md) para ver el diseño multiplaca de este mecanismo.

### 4.3 Sistema de menús

El menú es una matriz de estructuras `menu_item_t` con asignación estática, construida al iniciar:

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Acciones disponibles (`menu_action_t`):

| Acción | Etiqueta | Descripción |
|--------|-------|-------------|
| `MENU_ACTION_BOOT_APP0` | "Boot app0" | Establece la partición de arranque en `app0` y reinicia |
| `MENU_ACTION_BOOT_APP1` | "Boot app1" | Establece la partición de arranque en `app1` y reinicia (solo si existe `app1`) |
| `MENU_ACTION_SD_UPDATE_APP0` | "SD -> app0" | Graba `esp3dfw.bin` desde la tarjeta SD en `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | "SD -> app1" | Graba `esp3dfw.bin` desde la tarjeta SD en `app1` (solo si existe `app1`) |
| `MENU_ACTION_SD_UPDATE_RES` | "SD -> resources" | Graba `ui_resources.bin` desde la tarjeta SD en la partición `ui_resources` |

La tarjeta SD se detecta al inicio (`probe_sd_files()`) y se vuelve a detectar después de cualquier operación de grabación fallida. Las etiquetas del indicador SD **FW** (verde) y **RES** (cian) aparecen en la zona de la cabecera cuando se detecta en la tarjeta el archivo `.bin` correspondiente.

Funciones de navegación del menú:

- `menu_select(index)` — mueve el resaltado de la selección, redibuja los elementos antiguo y nuevo y borra cualquier mensaje de estado activo.
- `menu_move(direction)` — rodea el final de la lista (`+1` / `-1`) y llama a `menu_select`.
- `execute_selected_action()` — ejecuta la acción resaltada en ese momento.
- `show_status(msg, color)` — muestra un mensaje de estado transitorio en la zona del pie.
- `clear_status()` — borra el estado y restaura "Power off to cancel".

Diseño de la pantalla en el lienzo horizontal de 800×480:

```
┌──────────────────────────────────────────────────────────────────────┐  y=0
│             "Recovery vX.Y"          (title, centered)               │  y=13
│  ─────────────────────────────────────────────────────────────────── │  y=40
│  Active: app0                                          SD: FW RES    │  y=45/68
│  ─────────────────────────────────────────────────────────────────── │  y=88
│  [ Boot app0                                                        ] │  y=94
│  [ Boot app1                                                        ] │  y=128
│  [ SD -> app0                                                       ] │  y=162
│  [ SD -> app1                                                       ] │  y=196
│  [ SD -> resources                                                  ] │  y=230
│                  ...                                                  │
│  ─────────────────────────────────────────────────────────────────── │  STATUS_Y-7
│                    Power off to cancel                                │  STATUS_Y
│  ══════════════════════════════════════════════════════════════════ │  BTN_HINT_BASE_Y
│            ↑                  ↓                  ✓                   │  BTN_HINT_CY
└──────────────────────────────────────────────────────────────────────┘  y=479
```

Constantes de diseño (lienzo horizontal de 800×480, font12x24):

| Constante | Valor | Función |
|----------|-------|------|
| `MENU_START_Y` | 94 | Y del primer elemento del menú |
| `MENU_ITEM_H` | 34 | Altura por fila de elemento |
| `MENU_PAD_X` | 20 | Relleno horizontal desde el borde |
| `FONT_WIDTH` | 12 | Ancho de columna de glifo (font12x24) |
| `FONT_HEIGHT` | 24 | Altura de fila de glifo (font12x24) |
| `BTN_CIRCLE_R` | 30 | Radio del icono del botón virtual |
| `BTN_HINT_H` | 69 | Altura de la barra de botones virtuales (2×30+9) |
| `BTN_HINT_CX1` | `SCREEN_WIDTH/2 − 100` = 300 | Centro X del botón ↑ |
| `BTN_HINT_CX2` | `SCREEN_WIDTH/2` = 400 | Centro X del botón ↓ |
| `BTN_HINT_CX3` | `SCREEN_WIDTH/2 + 100` = 500 | Centro X del botón ✓ |

### 4.4 Navegación táctil

Todos los pines de entrada físicos son `GPIO_NUM_NC` — la navegación se realiza exclusivamente mediante la pantalla táctil. Se dibujan tres **regiones de botones virtuales** como iconos de contorno circular en la parte inferior de la pantalla. Los objetivos táctiles efectivos se definen por los puntos medios entre los centros de los iconos:

```
boundary_1_2 = (BTN_HINT_CX1 + BTN_HINT_CX2) / 2 = (300 + 400) / 2 = 350
boundary_2_3 = (BTN_HINT_CX2 + BTN_HINT_CX3) / 2 = (400 + 500) / 2 = 450

x < 350         → BTN_1 (↑ Up)
350 ≤ x < 450   → BTN_2 (↓ Down)
x ≥ 450         → BTN_3 (✓ OK)
y < BTN_HINT_BASE_Y → BTN_NONE (above button bar)
```

El uso de límites en los puntos medios en lugar de tercios iguales del ancho de pantalla de 800 px es esencial: los iconos se agrupan en una banda de 200 px en el centro de la pantalla. Las columnas de tercios iguales (0–267, 267–534, 534–800) asignarían tanto BTN_1 (x=300) como BTN_3 (x=500) a la misma columna central.

La entrada táctil en el bucle principal utiliza detección de flancos (indicador `touch_was_pressed`) para activarse solo en el flanco de subida de una pulsación:

```mermaid
sequenceDiagram
    participant ML as Bucle principal
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / buzzer
    participant Dispatch as dispatch_button()

    ML->>Touch: poll (no bloqueante)
    Touch-->>ML: pressed=true, x, y (flanco de pulsación nuevo)
    ML->>HitTest: prueba de impacto (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)  [violeta]
    ML->>GFX: buzzer_beep_short()  [sin efecto: pin NC]
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints()  [restaurar colores normales]
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` es el único controlador unificado para las entradas físicas y virtuales:

| Botón | Acción |
|--------|--------|
| `BTN_1` | `menu_move(-1)` — desplazar hacia arriba |
| `BTN_2` | `menu_move(+1)` — desplazar hacia abajo |
| `BTN_3` | `execute_selected_action()` — confirmar |

El codificador también se sondea en cada iteración del bucle: rotación en sentido horario → `menu_move(-1)`, antihorario → `menu_move(+1)`. En esta placa el codificador es NC, por lo que `encoder_read()` siempre devuelve 0.

### 4.5 Acción de grabación de firmware

`action_sd_update(target_label)` graba `esp3dfw.bin` desde la tarjeta SD en la partición OTA indicada mediante la API de OTA estándar de ESP-IDF:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{¿Encontrado?}
    C -- No --> ERR1["show_status: ¡Partición no encontrada!"]
    C -- Sí --> D["sdcard_mount()"]
    D --> E{¿OK?}
    E -- No --> ERR2["show_status: ¡No hay tarjeta SD!"]
    E -- Sí --> F["fopen(FW_FILENAME = /sdcard/esp3dfw.bin)"]
    F --> G{¿Existe el archivo?}
    G -- No --> ERR3["show_status: ¡No hay esp3dfw.bin en la SD!"]
    G -- Sí --> H["fseek SEEK_END → fw_size, validar"]
    H --> I{0 < size ≤ part.size?}
    I -- No --> ERR4["show_status: ¡Tamaño de firmware no válido!"]
    I -- Sí --> J["draw_flashing_screen()<br/>s_flash_title = 'Grabando firmware...'"]
    J --> K["esp_ota_begin(update_part, fw_size, &handle)"]
    K --> L{¿OK?}
    L -- No --> ERR5["show_status: ¡Error al iniciar OTA!"]
    L -- Sí --> M["Bucle de lectura+escritura (buf[1024] en la pila)<br/>draw_progress() en cada cambio de %"]
    M --> N{¿Todos los chunks OK?}
    N -- Error --> FAIL["ok=false, break"]
    N -- Hecho --> O["esp_ota_end(handle)"]
    O --> P["esp_ota_set_boot_partition(update_part)"]
    P --> Q["renombrar esp3dfw.bin → esp3dfw.ok"]
    Q --> R["sdcard_unmount()"]
    R --> S["draw_result(true, 'Success! Rebooting...')"]
    S --> T["vTaskDelay 2 s → esp_restart()"]
    FAIL --> U["esp_ota_abort(handle)<br/>renombrar → esp3dfw.bad<br/>sdcard_unmount()<br/>vTaskDelay 3 s<br/>probe_sd_files() + draw_menu()"]
```

### 4.6 Acción de grabación de recursos

`action_sd_update_res()` escribe `ui_resources.bin` desde la tarjeta SD en la partición de datos `ui_resources`. Utiliza `esp_partition_erase_range` + `esp_partition_write` (API directa de particiones) — no la API OTA — ya que `ui_resources` es una partición de datos sin procesar, no un slot de aplicación OTA.

Una cabecera de compilación de 16 bytes (`"ESP3"` + una cadena de variante de 12 caracteres), generada por `generate_resources.py`, se lee y se registra antes de la grabación. Esto permite detectar de forma temprana discrepancias de variante (tipo de firmware o transporte incorrecto). La grabación continúa de todos modos — se espera que el operador verifique el binario previamente.

Tras la grabación, el archivo se renombra a `ui_resources.ok` (éxito) o `ui_resources.bad` (fallo), siguiendo la misma convención que la grabación del firmware.

### 4.7 Subsistema de instantáneas (opcional)

Cuando `ENABLE_SNAPSHOT` está definido en tiempo de compilación, pulsar `GPIO0` (el botón BOOT del ESP32-S3, siempre presente físicamente en el módulo de desarrollo) activa una captura completa de la pantalla en la tarjeta SD.

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{¿GPIO0 a nivel bajo?}
    B -- No --> SKIP["retornar inmediatamente (no bloqueante)"]
    B -- Sí --> C["vTaskDelay 50 ms antirrebote"]
    C --> D{¿Sigue a nivel bajo?}
    D -- No --> SKIP
    D -- Sí --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(escanear snap000..snap999.raw en SD)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{s_snap_in_flash?}
    I -- Sí --> J["draw_flashing_screen() + draw_progress(s_flash_last_percent)"]
    I -- No --> K["draw_menu() + show_status() si está activo"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["s_snapshot_count++"]
    M --> N["Esperar la liberación de GPIO0 + antirrebote de 50 ms"]
```

Se llama a `snapshot_check()`:
- Una vez por iteración del bucle principal (estado de menú)
- Una vez al inicio de cada acción de grabación (antes del bucle de progreso)
- Una vez por cada cambio de porcentaje de progreso dentro del bucle de grabación (`s_snap_in_flash = true`)
- Una vez después de `draw_result()` (estado final)

El formato de archivo sin procesar es idéntico en todas las placas que admiten esta función:

```
Offset    Size    Content
0x0000    4       SCREEN_WIDTH  (uint32_t, little-endian)
0x0004    4       SCREEN_HEIGHT (uint32_t, little-endian)
0x0008    W×H×2  RGB565 pixels, row-major, native endian
```

Para esta placa: `8 + 800 × 480 × 2 = 768 008` bytes por instantánea.

> Convierta los archivos `.raw` a PNG usando `tools/images_converter/raw2png.py`. La herramienta complementaria `snap2png.py` utilizada por las placas hermanas (`esp32s3_8048s070c`, `pibot_pendant_v1_0`) no se incluye actualmente en el directorio `Factory/tools/` de esta placa, pero acepta el mismo formato de archivo.

---

## 5. Capa de gráficos (`gfx.c`)

La capa GFX es una API de dibujo ligera y sin estado que opera sobre un único búfer estático `uint16_t line_buf[SCREEN_WIDTH]` (1600 bytes con un ancho de 800 px). Todo el dibujo se realiza línea por línea para minimizar el uso de la pila y del montón en el ESP32-S3 con memoria limitada. No hay un framebuffer en memoria.

```mermaid
graph LR
    caller["main.c<br/>funciones draw_*"]
    gfx_api["API de gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush()  envoltura interna"]
    st7262_flush["st7262_flush()<br/>(RGB paralelo → panel)"]
    snap_write["snap_write()<br/>(escritor de píxeles en la tarjeta SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> st7262_flush
    gfx_flush_int -.->|"Solo ENABLE_SNAPSHOT<br/>(s_snap_file != NULL)"| snap_write
```

Todos los datos de píxeles se intercambian de bytes antes de la transmisión (la interfaz paralela RGB espera RGB565 big-endian). `snap_write()` vuelve a intercambiar los bytes al RGB565 nativo al escribir en el archivo de instantánea de la tarjeta SD, situándose en el desplazamiento correcto del archivo por fila.

**Resumen de la API GFX:**

| Función | Descripción |
|----------|-------------|
| `gfx_init()` | No-op (gancho reservado: la instantánea es bajo demanda) |
| `gfx_clear(color)` | Rellena toda la pantalla con un color, línea por línea |
| `gfx_hline(x, y, w, color)` | Línea horizontal, recortada a los límites de la pantalla |
| `gfx_vline(x, y, h, color)` | Línea vertical (vuelco de un píxel por fila) |
| `gfx_rect(x, y, w, h, color)` | Rectángulo de contorno (cuatro llamadas a h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rectángulo relleno, una línea por fila |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo de mapa de bits de 12×24 de `font12x24` |
| `gfx_draw_string(x, y, str, fg, bg)` | Cadena mediante llamadas repetidas a `gfx_draw_char`; se detiene en el borde de la pantalla |
| `gfx_snapshot_begin(filepath)` | Abre el archivo `.raw`, escribe la cabecera de 8 bytes y la rellena de negro de antemano |
| `gfx_snapshot_end()` | Vuelca y cierra el archivo de instantánea |
| `gfx_snapshot_is_capturing()` | Devuelve `true` mientras hay una captura en curso |

Los iconos auxiliares que dibuja el sistema de menús (contornos de círculo, flechas arriba/abajo, marca de verificación) se componen todos de llamadas a `gfx_hline`, escalados para el radio de círculo de 30 px en el lienzo de 800×480.

---

## 6. Controladores periféricos

### 6.1 Táctil — GT911 (I2C)

`touch.c` es un envoltorio ligero sobre el componente compartido `hardware/common/drivers/touch_gt911`, el mismo controlador que utiliza el BSP del firmware principal. Aquí no se produce ninguna nueva implementación; el controlador compartido gestiona la comunicación I2C y aplica internamente las banderas `swap_xy` / `invert_x` / `invert_y` de `hw_config.h`.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column, 0..SCREEN_WIDTH-1 */
    int16_t y;      /* display pixel row, 0..SCREEN_HEIGHT-1   */
} touch_point_t;
```

**El reescalado de coordenadas es explícito y obligatorio en esta placa.** El GT911 informa por sí mismo de los valores `x_max` / `y_max` que no coinciden con la resolución física del panel de 800×480 (~468×253 medidos en hardware real). `touch_read()` aplica:

```c
pt.x = (int)data.x * SCREEN_WIDTH  / touch_gt911_get_x_max();
pt.y = (int)data.y * SCREEN_HEIGHT / touch_gt911_get_y_max();
```

Esto mapea las coordenadas sin procesar del GT911 al lienzo lógico completo de 800×480. El BSP (`board_init.c`) aplica el mismo reescalado en su `touch_read_cb`. En placas hermanas que usan el mismo controlador GT911 con una configuración de hardware correcta (p. ej. `esp32s3_4827s043c`), este paso no es necesario.

`touch_init()` activa el bus I2C como efecto secundario (`bus_i2c_init()` con `TOUCH_I2C_PORT_IDX`, `TOUCH_I2C_SDA_PIN=8`, `TOUCH_I2C_SCL_PIN=9`, `TOUCH_I2C_FREQ_HZ=400000`). El expander de E/S CH422G usa este mismo bus I2C, y por eso `io_ch422g_configure()` debe llamarse **después** de `touch_init()`.

### 6.2 Tarjeta SD (SPI)

`sdcard.c` monta la tarjeta SD mediante `esp_vfs_fat_sdspi_mount()` en `/sdcard` usando `SPI2_HOST`.

**SD_CS no es un GPIO directo en esta placa.** `hw_config.h` define `SD_CS = GPIO_NUM_NC`: el host SPI no controla un pin CS. En su lugar, el expander de E/S CH422G mantiene el CS de la tarjeta SD en nivel bajo de forma permanente mediante EXIO3 (inicializado una vez por `io_ch422g_configure()` en `app_main`). Como no hay ningún otro dispositivo en este bus SPI, la conmutación del CS por transacción no es necesaria.

El bus SPI **nunca se libera** después de `sdcard_unmount()` para evitar interferir con el bus RGB paralelo de la pantalla en el mismo subsistema ESP32-S3. El indicador `spi_bus_inited` protege la inicialización inicial.

Archivos esperados en la raíz de la tarjeta SD:

| Nombre de archivo | Función | Renombrado tras la grabación |
|----------|------|-------------------|
| `esp3dfw.bin` | Binario principal del firmware | → `esp3dfw.ok` (éxito) / `esp3dfw.bad` (fallo) |
| `ui_resources.bin` | Imagen de la partición de recursos de la interfaz | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Botones

`buttons.c` implementa sondeo de GPIO con antirrebote de 50 ms. En esta placa, los tres pines de botón (`BUTTON_1_PIN`, `BUTTON_2_PIN`, `BUTTON_3_PIN`) son `GPIO_NUM_NC`. `buttons_init()` calcula un `pin_mask` a cero mediante el auxiliar interno `pin_bit()` (que devuelve 0 para pines no válidos mediante `GPIO_IS_VALID_GPIO()`) y omite `gpio_config()` por completo. `button_wait_press(timeout_ms)` siempre devuelve `BTN_NONE` al agotarse el tiempo de espera.

### 6.4 Zumbador

`buzzer.c` utiliza una generación de onda cuadrada por bit-bang a 2700 Hz durante 40 ms para producir un clic corto mediante `buzzer_beep_short()`. En esta placa `BUZZER_PIN == GPIO_NUM_NC`; tanto `buzzer_init()` como `buzzer_beep_short()` retornan inmediatamente después de la comprobación `GPIO_IS_VALID_GPIO()`. Las llamadas en `main.c` (retroalimentación de pulsación táctil) **no** están condicionadas: siguen siendo correctas independientemente de las capacidades de la placa.

### 6.5 Codificador rotatorio

`encoder.c` utiliza el periférico PCNT del ESP32-S3 para la decodificación en cuadratura (4 pulsos/click, filtro antirrebote de glitches de 1000 ns). `encoder_init()` comprueba `GPIO_IS_VALID_GPIO()` para `ENCODER_A_PIN` y `ENCODER_B_PIN` —ambos `GPIO_NUM_NC`— y retorna `ESP_OK` inmediatamente sin tocar el PCNT. `encoder_read()` retorna `0` mientras `s_initialized == false`. El bucle principal sondea cada ~100 ms (regido por `button_wait_press(100)`), pero no recibe ningún evento en esta placa.

### 6.6 Puerta de registro (`factory_log.h`)

La aplicación de fábrica utiliza una puerta de registro en tiempo de compilación, independiente del nivel de registro principal de sdkconfig:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` lo define `ENABLE_FACTORY_DEBUG_LOG` en `Factory/CMakeLists.txt`. Los avisos (`ESP_LOGW`) y los errores (`ESP_LOGE`) están siempre activos.

`factory_log_silence_sd_stack()` — la primera llamada en `app_main()` — suprime los registros en tiempo de ejecución de `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` y las etiquetas relacionadas de ESP-IDF mediante `esp_log_level_set()`. Los mensajes de IDF del arranque temprano (emitidos antes de `app_main()`) se silencian por separado mediante la superposición de `sdkconfig` de producción que aplica `cmake/targets.cmake` cuando `ENABLE_FACTORY_DEBUG_LOG` está en OFF.

---

## 7. Integración del expander de E/S CH422G

El CH422G es un expander de E/S I2C que proporciona el chip-select de la tarjeta SD y el control de la retroiluminación de la pantalla en esta placa. La aplicación de fábrica lo inicializa una sola vez en `app_main()`, inmediatamente después de que `touch_init()` haya puesto en marcha el bus I2C:

```c
io_ch422g_config_t ch422g_cfg = {
    .i2c_port      = TOUCH_I2C_PORT_IDX,
    .i2c_clk_speed = TOUCH_I2C_FREQ_HZ,
    .initial_output = CH422G_INITIAL_OUTPUT,  /* = 0x2E & ~(1 << 3) */
};
io_ch422g_configure(&ch422g_cfg);
```

El valor `initial_output` `0x2E & ~(1 << 3)` es el mismo valor que utiliza `board_init.c` del firmware principal. **Estos dos valores deben permanecer idénticos**: usar un valor diferente en la aplicación de fábrica podría dejar el CH422G en un estado que el firmware principal no espera tras un reinicio de la aplicación de fábrica, lo que potencialmente rompería el acceso a SD.

Mapeo de bits de `CH422G_INITIAL_OUTPUT` (EXIO3 = SD_CS):

| Bit | EXIO | Función | Valor |
|-----|------|------|-------|
| 3 | EXIO3 | CS de la tarjeta SD (activo en bajo) | **0** (activado = CS seleccionado) |
| otros | — | Valor predeterminado del fabricante / otros periféricos | de `0x2E` |

El CS de la tarjeta SD se mantiene activado de forma permanente durante toda la vida útil de la aplicación de fábrica: no hay conmutación por transacción porque no hay ningún otro dispositivo SPI en el mismo bus.

Consulte [io_expanders.md](io_expanders.md) para conocer la API del controlador CH422G (`io_ch422g_configure`, `io_ch422g_write_output_pins`).

---

## 8. Sistema de compilación (`build_scripts/`)

Los scripts de compilación orquestan todas las compilaciones de ESP-IDF para las variantes de firmware de esta placa. Son envoltorios de Python alrededor de `idf.py` que inyectan argumentos de CMake por variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analizar argv<br/>(nombre de la variante, --clean, --check)"]
    parse --> lookup["Buscar el nombre en el<br/>diccionario VARIANTS | FACTORY_VARIANTS<br/>(variants.py)"]
    lookup --> dispatch{¿Flag --check?}
    dispatch -- Sí --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- No --> build_variant["build_variant(config)<br/>(common.py)"]

    build_variant --> clean{¿Flag --clean?}
    clean -- Sí --> clean_dirs["clean_build_dir() + installer_dir"]
    clean -- No --> gen_res["generate_resources()<br/>(binario de la partición ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()  (idf.py build)"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` en `variants.py` construye la lista de flags `-D` de CMake a partir de `DEFAULT_OFF_CMAKE_ARGS` (todas las funciones desactivadas de forma predeterminada) más cualquier flag de función específico de la variante, como `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` o los flags de selección de transporte.

Flags de CMake clave para la variante factory:

| Flag | Valor | Efecto |
|------|-------|--------|
| `ENABLE_CUSTOM_BOOT_LOADER` | OFF | Sin hook de bootloader — la placa no tiene botón físico |
| `ENABLE_FACTORY_DEBUG_LOG` | OFF (predeterminado) | Habilita `FACTORY_LOGD` cuando está activado |
| `ENABLE_SNAPSHOT` | OFF (predeterminado) | Habilita el disparo de snapshot de GPIO0 cuando está activado |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | y (sdkconfig) | Necesario para restaurar la copia de seguridad de OTA |

---

## 9. Mapa de memoria flash y diseño de OTA

La aplicación factory y el firmware principal comparten un mapa de memoria flash común. Direcciones críticas:

| Región | Desplazamiento | Notas |
|--------|--------|-------|
| Bootloader | `0x0000` | Bootloader estándar de IDF — sin hook personalizado |
| Copia de seguridad de datos de OTA | `0xB000` | Escrita por el firmware principal antes de pasar a factory |
| Tabla de particiones | `0xC000` | Tabla de particiones estándar de IDF |
| NVS | `0xD000` | Primera partición |
| Datos de OTA (`otadata`) | `0x10000` | Dos sectores de 4 KB (entradas en `+0x0000` y `+0x1000`) |
| Partición `factory` | según la tabla | Esta aplicación de recuperación |
| Partición `app0` | según la tabla | Ranura OTA principal del firmware principal |
| Partición `app1` | según la tabla | Ranura secundaria (si está presente) |
| `ui_resources` | según la tabla | Partición de datos sin procesar para imágenes de la interfaz, fuentes y temas |

El sector de copia de seguridad de OTA en `0xB000` cumple todas las restricciones:
- Después del final del bootloader
- Antes de la tabla de particiones (`0xC000`)
- No se superpone con ninguna partición (NVS comienza en `0xD000`)
- Alineado a 4 KB

> **Nota sobre la portabilidad:** Si cambia el tamaño del bootloader (por ejemplo, al activar un bootloader personalizado en una placa derivada), `OTADATA_BACKUP_OFFSET` debe recalcularse y el nuevo valor debe aplicarse **de forma idéntica** tanto en `Factory/main/main.c` (aplicación factory) como en `esp444.cpp` (firmware principal).

---

## 10. Diagramas de flujo de datos

### Flujo general de entrada y salida de la recuperación

```mermaid
flowchart TD
    MFW["Firmware principal<br/>(en ejecución desde app0 o app1)"]
    ESP444["El usuario envía el comando ESP444 FACTORY"]
    Backup["Firmware principal: copia de seguridad de otadata → 0xB000"]
    Switch["esp_ota_set_boot_partition(factory)"]
    Reboot1["esp_restart()"]
    Factory["La aplicación de fábrica se inicia (este módulo)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Se muestra el menú de recuperación"]

    UserBoot["El usuario selecciona: Boot appX"]
    UserFlash["El usuario selecciona: SD → appX"]
    UserRes["El usuario selecciona: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)<br/>esp_restart()"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)<br/>esp_restart()"]
    WriteRes["esp_partition_erase + write<br/>(ui_resources partition)<br/>esp_restart()"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot
    Menu --> UserFlash --> WriteOTA
    Menu --> UserRes --> WriteRes
```

### Flujo de datos de la actualización de firmware por SD

```mermaid
flowchart LR
    SD["Tarjeta SD<br/>(SPI2_HOST, CS mediante CH422G)"] -->|"fread en bloques de 1 KB<br/>buf[1024] en la pila"| Buf["uint8_t buf[1024]"]
    Buf -->|"esp_ota_write()"| Flash["Memoria flash NOR<br/>partición app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata actualizado"]
    OTA -->|"esp_restart()"| Boot["Próximo arranque: firmware actualizado"]
```

### Uso compartido del bus I2C

```mermaid
flowchart LR
    I2C["Bus I2C 0<br/>SDA=GPIO8, SCL=GPIO9<br/>400 kHz"]
    GT911["Táctil GT911<br/>0x5D o 0x14"]
    CH422G_HW["Expansor de E/S CH422G<br/>(SD_CS + retroiluminación)"]

    I2C --> GT911
    I2C --> CH422G_HW
```

Ambos dispositivos comparten el bus I2C 0. La aplicación de fábrica inicializa el bus una sola vez (`touch_init()` → `bus_i2c_init()`) y después configura ambos dispositivos en secuencia. El bus nunca se libera durante el funcionamiento de la aplicación de fábrica.

---

## 11. Módulos relacionados

| Módulo | Relación |
|--------|-------------|
| [esp32s3_8048_touch_lcd_7_bsp.md](esp32s3_8048_touch_lcd_7_bsp.md) | BSP utilizado por el firmware principal en esta placa — mismo hardware ST7262, GT911 y CH422G; consulte §8–9 el parche de sincronización VSYNC y de reloj de píxel FS del firmware principal que la aplicación de fábrica no necesita |
| [esp32s3_8048_touch_lcd_7.md](esp32s3_8048_touch_lcd_7.md) | Descripción general del módulo de la placa principal |
| [esp32s3_8048s043c.md](esp32s3_8048s043c.md) | Placa hermana más cercana — mismo panel RGB 800×480, mismo patrón SD_CS de CH422G; la estructura de la aplicación de fábrica es casi idéntica |
| [esp32s3_4827s043c_factory.md](esp32s3_4827s043c_factory.md) | Aplicación de fábrica hermana — misma estructura de menú/acción; panel RGB 480×272, sin reescalado GT911, sin CH422G |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementación de referencia de la que se derivó este módulo; añade pantalla ILI9341 SPI y hooks de bootloader personalizados |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hook de bootloader personalizado (entrada a fábrica manteniendo pulsado el botón) — no se usa en esta placa |
| [factory_app.md](factory_app.md) | Descripción general de la aplicación de fábrica entre placas y patrones compartidos |
| [factory_update_actions_otadata.md](factory_update_actions_otadata.md) | Diseño del mecanismo de copia de seguridad/restauración OTA |
| [factory_update_actions_sd_flash.md](factory_update_actions_sd_flash.md) | Diseño de la acción de grabación en SD compartido entre placas |
| [factory_graphics.md](factory_graphics.md) | Diseño de la biblioteca GFX y de la captura de instantáneas |
| [factory_touch.md](factory_touch.md) | Patrón de envoltura del controlador táctil y especificidades del GT911 |
| [factory_logging.md](factory_logging.md) | Diseño de la puerta de registro de `factory_log.h` |
| [io_expanders.md](io_expanders.md) | Referencia del controlador de los expandidores de IO CH422G y TCA9554 |
| [touch_controllers.md](touch_controllers.md) | Drivers de hardware para los controladores táctiles GT911 y otros |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Arquitectura del controlador compartido de pantalla paralela RGB |
