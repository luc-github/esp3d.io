---
title: "esp32s3_4827s043c_factory"
---

# esp32s3_4827s043c_factory

El módulo `esp32s3_4827s043c_factory` es la **aplicación de partición de fábrica/recuperación** para la placa ESP32-S3 4827S043C, un panel de pantalla de 4.3″ táctil capacitivo basado en el controlador RGB ILI9485 y el circuito integrado táctil GT911 I2C. Ofrece un menú de recuperación de firmware autónomo y navegable por táctil que puede volver a grabar las particiones OTA de la aplicación principal y la partición de datos `ui_resources` directamente desde una tarjeta microSD. Dado que esta variante de placa se entrega sin botones físicos, sin zumbador y sin codificador rotatorio (todos los pines son `GPIO_NUM_NC`), toda la navegación se realiza exclusivamente mediante tres regiones de botones virtuales en pantalla renderizadas en la parte inferior de la pantalla.

---

## Tabla de contenidos

1. [Posición del módulo en el sistema](#1-posición-del-módulo-en-el-sistema)
2. [Contexto de hardware](#2-contexto-de-hardware)
3. [Arquitectura del módulo](#3-arquitectura-de-módulos)
4. [Aplicación de fábrica (`Factory/main/`)](#4-aplicación-de-fábrica-factorymain)
   - 4.1 [Secuencia de inicialización](#41-secuencia-de-inicialización)
   - 4.2 [Restauración de la copia de seguridad OTA](#42-restauración-de-la-copia-de-seguridad-de-ota)
   - 4.3 [Sistema de menús](#43-sistema-de-menú)
   - 4.4 [Navegación táctil](#44-navegación-táctil)
   - 4.5 [Acción de grabación del firmware](#45-acción-de-grabación-de-firmware)
   - 4.6 [Acción de grabación de los recursos](#46-acción-de-grabación-de-recursos)
   - 4.7 [Subsistema de instantáneas (opcional)](#47-subsistema-de-instantáneas-opcional)
5. [Capa gráfica (`gfx.c`)](#5-capa-de-gráficos-gfxc)
6. [Controladores periféricos](#6-controladores-periféricos)
   - 6.1 [Táctil — GT911 (I2C)](#61-táctil--gt911-i2c)
   - 6.2 [Tarjeta SD (SPI)](#62-tarjeta-sd-spi)
   - 6.3 [Botones](#63-botones)
   - 6.4 [Zumbador](#64-zumbador)
   - 6.5 [Codificador rotatorio](#65-codificador-rotatorio)
   - 6.6 [Compuerta de registro (`factory_log.h`)](#66-compuerta-de-registro-factory_logh)
7. [Paquete de soporte de placa (`components/bsp/`)](#7-paquete-de-soporte-de-placa-componentsbsp)
   - 7.1 [Inicialización de la pantalla — ILI9485 RGB](#71-inicialización-de-la-pantalla--ili9485-rgb)
   - 7.2 [Vaciado sincronizado con VSYNC](#72-flush-sincronizado-con-vsync)
   - 7.3 [Inicialización de LVGL](#73-inicialización-de-lvgl)
   - 7.4 [Callback de lectura táctil](#74-callback-de-lectura-táctil)
   - 7.5 [Eventos de control personalizados](#75-eventos-de-control-personalizados)
8. [Sistema de compilación (`build_scripts/`)](#8-sistema-de-compilación-build_scripts)
9. [Mapa de flash y distribución OTA](#9-mapa-de-flash-y-diseño-ota)
10. [Diagramas de flujo de datos](#10-diagramas-de-flujo-de-datos)
11. [Módulos relacionados](#11-módulos-relacionados)

---

## 1. Posición del módulo en el sistema

Este módulo es un **hijo** del destino de placa `esp32s3_4827s043c` y es uno de los tres submódulos que constituyen el paquete completo de la placa:

```mermaid
graph TD
    esp32s3_4827s043c["esp32s3_4827s043c<br/>(raíz de la placa)"]
    esp32s3_4827s043c_factory["esp32s3_4827s043c_factory<br/>(este módulo - Factory/main/)"]
    esp32s3_4827s043c_bsp["esp32s3_4827s043c_bsp<br/>(components/bsp/)"]
    esp32s3_4827s043c_build["esp32s3_4827s043c_build_scripts<br/>(build_scripts/)"]

    esp32s3_4827s043c --> esp32s3_4827s043c_factory
    esp32s3_4827s043c --> esp32s3_4827s043c_bsp
    esp32s3_4827s043c --> esp32s3_4827s043c_build
```

La aplicación de fábrica está **separada del firmware principal**. Reside en la partición OTA `factory` del ESP32-S3 y solo se accede a ella mediante el disparador por software `[ESP444]FACTORY` emitido por el firmware principal (véase `esp444.cpp`). Esta placa no tiene un hook de bootloader personalizado: no dispone de ningún botón físico que haya que mantener pulsado durante el encendido, por lo que `ENABLE_CUSTOM_BOOT_LOADER` está en `OFF` en `CMakeLists.txt`. El propio firmware principal guarda el estado de la partición OTA antes de cambiar el destino de arranque.

En contraste, las placas que **sí** tienen un hook de bootloader personalizado (p. ej. `pibot_pendant_v1_0`, `ESP32_S3_WROOM_CAM`) permiten al usuario mantener pulsado un botón físico al encender para entrar en recuperación; véase [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md).

---

## 2. Contexto de hardware

| Característica | Valor |
|---|---|
| SoC | ESP32-S3 (Xtensa LX7 de doble núcleo, 240 MHz) |
| Panel de pantalla | ILI9485 — 480 × 272 físico (RGB paralelo) |
| Orientación lógica | rotado 90° → lienzo de 272 × 480 en vertical |
| CIR táctil | Goodix GT911 (capacitivo, I2C) |
| Botones físicos | **Ninguno** — todos `GPIO_NUM_NC` |
| Codificador rotatorio | **Ninguno** — todos `GPIO_NUM_NC` |
| Zumbador | **Ninguno** — `GPIO_NUM_NC` |
| Tarjeta SD | SPI (host SPI dedicado) |
| PSRAM | Sí — los búferes de dibujo de LVGL se asignan en la SPIRAM |

El panel está montado físicamente a 90° dentro de la carcasa. El sistema de coordenadas de `gfx` trata la pantalla como **272 px de ancho × 480 px de alto** (vertical). Todas las constantes de diseño de `main.c` se escalan desde una referencia de 320 × 480 (otras placas como `esp32_3248s035r`) con un factor de `272/320 ≈ 0.85`. Los valores de grosor en píxeles de bordes y contornos (márgenes interiores de 1–2 px) se dejan sin escalar.

---

## 3. Arquitectura de módulos

```mermaid
graph TB
    subgraph Factory["Aplicación de fábrica - Factory/main/"]
        main["main.c<br/>(app_main, menú, acciones)"]
        gfx["gfx.c<br/>(dibujo de píxeles, instantánea)"]
        touch["touch.c<br/>(sondeo de GT911)"]
        sdcard["sdcard.c<br/>(montaje/desmontaje SPI)"]
        buttons["buttons.c<br/>(entrada GPIO, antirrebote)"]
        buzzer["buzzer.c<br/>(pitido bit-bang)"]
        encoder["encoder.c<br/>(cuadratura PCNT)"]
        flog["factory_log.h<br/>(control de registro)"]
    end

    subgraph BSP["Paquete de soporte de placa - components/bsp/"]
        board_init["board_init.c<br/>(board_init, init_lvgl, etc.)"]
        ctrl_event["control_event.h<br/>(control_event_t)"]
        ctrl_types["control_types.c<br/>(control_events_init)"]
    end

    subgraph HW_Drivers["Controladores de hardware compartidos - hardware/common/drivers/"]
        gt911["touch_gt911"]
        bus_i2c["bus_i2c"]
        ili9485["disp_ili9485<br/>(RGB paralelo)"]
        backlight["disp_backlight"]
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

    touch --> gt911
    touch --> bus_i2c
    gfx --> ili9485

    board_init --> ili9485
    board_init --> backlight
    board_init --> gt911
    board_init --> bus_i2c
    board_init --> ctrl_types
    ctrl_types --> ctrl_event

    ili9485 --> lcd
    gt911 --> bus_i2c
    sdcard --> fat
    encoder --> pcnt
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
    C --> D["ili9485_init()"]
    D --> E{¿Inicialización OK?}
    E -- No --> ABORT["abort()"]
    E -- Sí --> F["ili9485_backlight(true) + gfx_init()"]
    F --> G["buttons_init()"]
    G --> H["encoder_init()"]
    H --> I["touch_init()"]
    I --> J["buzzer_init()"]
    J --> K["Detectar particiones<br/>(has_app1?)"]
    K --> L["Construir elementos del menú"]
    L --> M["probe_sd_files()"]
    M --> N["draw_menu()"]
    N --> O{ENABLE_SNAPSHOT?}
    O -- Sí --> P["gpio_config GPIO0<br/>(botón BOOT = disparador de snapshot)"]
    O -- No --> Q
    P --> Q["Bucle principal de eventos"]
```

En esta placa, `buttons_init()`, `buzzer_init()` y `encoder_init()` detectan todos los pines `GPIO_NUM_NC` y retornan de inmediato sin configurar ningún GPIO. La pantalla y el táctil son los únicos periféricos activos.

### 4.2 Restauración de la copia de seguridad de OTA

El firmware principal (ver `esp444.cpp`) escribe una copia de seguridad de las dos entradas de datos OTA en un sector reservado de 4 KB **antes** de cambiar la partición de arranque a `factory`. Esta copia de seguridad se encuentra en `OTADATA_BACKUP_OFFSET = 0xB000`, en una zona segura entre el final del bootloader y la tabla de particiones en `0xC000`. Una palabra mágica de 32 bits (`0xAA55AA55`) en `+0x40` indica que la copia de seguridad es válida.

`restore_otadata_from_backup()` se ejecuta al inicio absoluto de `app_main()`, antes de cualquier inicialización de la pantalla o de los periféricos. El algoritmo es:

```mermaid
flowchart TD
    R1["Leer el magic en BACKUP+0x40"] --> R2{magic == 0xAA55AA55?}
    R2 -- No --> R_SKIP["Devolver false"]
    R2 -- Sí --> R3["Leer 2 entradas de 32 bytes<br/>desde OTADATA_BACKUP_OFFSET"]
    R3 --> R4{¿Ambas entradas son 0xFF?}
    R4 -- Sí --> CLEAR["Borrar el sector de copia de seguridad → return"]
    R4 -- No --> R5["Borrar los sectores OTADATA<br/>(0x10000 + 0x11000)"]
    R5 --> R6["Escribir las entradas no vacías<br/>de nuevo en OTADATA"]
    R6 --> CLEAR
    CLEAR["Borrar OTADATA_BACKUP_OFFSET<br/>(evitar la doble restauración)"]
```

> **Restricción crítica:** `esp_flash_erase_region(NULL, 0xB000, …)` apunta a una dirección situada por debajo de la primera partición VFS. El valor predeterminado `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ABORTS` de ESP-IDF la rechaza. El `sdkconfig` de la versión de fábrica debe establecer `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED=y`. Esto es intencionado: la aplicación de fábrica es una herramienta de recuperación privilegiada con acceso directo a la flash.

Al portar esta placa a un nuevo diseño de flash, `OTADATA_BACKUP_OFFSET` debe recalcularse y mantenerse sincronizado con `esp444.cpp` en el firmware principal.

### 4.3 Sistema de menú

El menú es una matriz asignada estáticamente de estructuras `menu_item_t` construida al inicio:

```c
typedef struct {
    const char *label;
    menu_action_t action;
    uint16_t color;    /* text color when not selected */
} menu_item_t;
```

Acciones disponibles (`menu_action_t`):

| Acción | Descripción |
|---|---|
| `MENU_ACTION_BOOT_APP0` | Establece la partición de arranque en `app0` y reinicia |
| `MENU_ACTION_BOOT_APP1` | Establece la partición de arranque en `app1` y reinicia (se muestra solo si existe `app1`) |
| `MENU_ACTION_SD_UPDATE_APP0` | Graba `esp3dfw.bin` desde SD → `app0` |
| `MENU_ACTION_SD_UPDATE_APP1` | Graba `esp3dfw.bin` desde SD → `app1` (si existe `app1`) |
| `MENU_ACTION_SD_UPDATE_RES` | Graba `ui_resources.bin` desde SD → partición `ui_resources` |

La SD se sondea al inicio y se vuelve a sondear después de cualquier operación de grabación fallida (`probe_sd_files()`). Las etiquetas indicadoras de SD `FW` (verde) y `RES` (cian) aparecen en el área de la cabecera cuando se detecta en la tarjeta el archivo `.bin` correspondiente.

Funciones de navegación del menú:

- `menu_select(index)` — mueve la selección, redibuja el elemento resaltado anterior y el nuevo, y borra cualquier mensaje de estado activo.
- `menu_move(direction)` — navegación circular (`+1` / `-1`), llama a `menu_select`.
- `execute_selected_action()` — ejecuta la acción resaltada en ese momento.

Las constantes de diseño se escalan al lienzo lógico de 272 × 480 (× 0.85 respecto a las placas de referencia de 320 × 480):

| Constante | Valor | Función |
|---|---|---|
| `MENU_START_Y` | 94 | Y del primer elemento del menú |
| `MENU_ITEM_H` | 34 | Altura por elemento |
| `MENU_PAD_X` | 20 | Relleno horizontal |
| `STATUS_Y` | `SCREEN_HEIGHT − 28 − BTN_HINT_H` | Y del texto de estado |
| `BTN_HINT_H` | `2×22 + 9 = 53` | Altura de la barra de botones virtuales |

El diseño de la pantalla, de arriba abajo:

```
┌──────────────────────────────────┐  ← y=0
│  "Recovery vX.Y"  (header)       │
│  ──────────────────────────────  │  ← y=40
│  Active: app0          SD: FW RES│  ← y=45 / y=68
│  ──────────────────────────────  │  ← y=88
│  [ Boot app0              ]      │  ← MENU_START_Y=94
│  [ SD -> app0             ]      │
│  [ SD -> resources        ]      │
│  ──────────────────────────────  │
│  Power off to cancel (status)    │  ← STATUS_Y
│  ══════════════════════════════  │  ← BTN_HINT_BASE_Y
│    ▲        ▼         ✓          │  ← virtual button bar
└──────────────────────────────────┘  ← y=479
```

### 4.4 Navegación táctil

Como no existen botones físicos, se dibujan tres **regiones de botones virtuales** en la parte inferior de la pantalla. Cada una ocupa toda la altura de la barra y un tercio del ancho de la pantalla, lo que hace que el área de toque efectiva sea mucho mayor que el icono circular dibujado.

```mermaid
flowchart LR
    subgraph Bar["Barra de botones virtual - BTN_HINT_BASE_Y a SCREEN_HEIGHT"]
        B1["Columna 0 .. col_w-1<br/>▲ ARRIBA (BTN_1)"]
        B2["Columna col_w .. 2×col_w-1<br/>▼ ABAJO (BTN_2)"]
        B3["Columna 2×col_w .. SCREEN_WIDTH<br/>✓ OK (BTN_3)"]
    end
```

`touch_hint_hit_test(x, y)` asigna una coordenada táctil a `BTN_1 / BTN_2 / BTN_3 / BTN_NONE`. Las pulsaciones por encima de `BTN_HINT_BASE_Y` siempre devuelven `BTN_NONE`.

La entrada táctil en el bucle principal utiliza detección de flanco (indicador `touch_was_pressed`) para activarse solo en el flanco de subida de una pulsación:

```mermaid
sequenceDiagram
    participant ML as Bucle principal
    participant Touch as touch_read()
    participant HitTest as touch_hint_hit_test()
    participant GFX as gfx / zumbador
    participant Dispatch as dispatch_button()

    ML->>Touch: sondeo
    Touch-->>ML: pressed=true, x, y
    ML->>HitTest: detección de pulsación (x, y)
    HitTest-->>ML: vbtn (BTN_1/2/3)
    ML->>GFX: draw_button_hint_pressed(vbtn)
    ML->>GFX: buzzer_beep_short() - sin efecto en esta placa
    ML->>ML: vTaskDelay 80 ms
    ML->>GFX: draw_button_hints() - restaurar colores
    ML->>Dispatch: dispatch_button(vbtn)
```

`dispatch_button()` es el único controlador unificado tanto para los botones físicos (cuando están presentes en otras placas) como para los botones táctiles virtuales:

| Botón | Acción |
|---|---|
| `BTN_1` | `menu_move(-1)` — desplazar hacia arriba |
| `BTN_2` | `menu_move(+1)` — desplazar hacia abajo |
| `BTN_3` | `execute_selected_action()` — confirmar |

### 4.5 Acción de grabación de firmware

`action_sd_update(target_label)` graba `esp3dfw.bin` desde la tarjeta SD en la partición OTA indicada mediante la API de OTA estándar de ESP-IDF:

```mermaid
flowchart TD
    A["action_sd_update(label)"] --> B["esp_partition_find_first → target_part"]
    B --> C{¿Encontrado?}
    C -- No --> ERR1["show_status: Partición no encontrada"]
    C -- Sí --> D["sdcard_mount()"]
    D --> E{¿OK?}
    E -- No --> ERR2["show_status: Sin tarjeta SD"]
    E -- Sí --> F["fopen(FW_FILENAME)"]
    F --> G{¿Existe el archivo?}
    G -- No --> ERR3["show_status: No hay esp3dfw.bin"]
    G -- Sí --> H["fseek → obtener el tamaño del archivo, validar"]
    H --> I{¿Tamaño válido?}
    I -- No --> ERR4["show_status: Tamaño no válido"]
    I -- Sí --> J["draw_flashing_screen()"]
    J --> K["esp_ota_begin()"]
    K --> L["Bucle de lectura+escritura (bloques de 1 KB)<br/>draw_progress() por cada cambio de porcentaje"]
    L --> M["esp_ota_end()"]
    M --> N["esp_ota_set_boot_partition()"]
    N --> O["renombrar esp3dfw.bin → esp3dfw.ok"]
    O --> P["sdcard_unmount()"]
    P --> Q["vTaskDelay 2 s → esp_restart()"]
    L -- error de lectura/escritura --> FAIL["esp_ota_abort()<br/>renombrar → esp3dfw.bad<br/>probe_sd_files() + draw_menu()"]
```

Tras una grabación correcta, el archivo de origen se renombra a `esp3dfw.ok` en la tarjeta SD. En caso de fallo pasa a ser `esp3dfw.bad`. Esto permite al operador distinguir una grabación correcta de una fallida sin necesidad de extraer la tarjeta.

### 4.6 Acción de grabación de recursos

`action_sd_update_res()` escribe `ui_resources.bin` desde la tarjeta SD en la partición de datos `ui_resources`. A diferencia de la grabación del firmware, utiliza `esp_partition_erase_range` + `esp_partition_write` directamente (sin manejador OTA), ya que `ui_resources` es una partición de datos sin estructura, no un slot de aplicación OTA.

El binario comienza con una cabecera de compilación de 16 bytes (`"ESP3"` + cadena de 12 caracteres con la variante) generada por `generate_resources.py`. La aplicación de fábrica lee y registra esta cabecera para ayudar a diagnosticar discrepancias de variante, pero no bloquea la grabación en caso de discrepancia: se espera que el operador verifique antes el binario correcto.

Después de la grabación, el archivo se renombra a `ui_resources.ok` o `ui_resources.bad` siguiendo la misma convención que en la grabación del firmware.

### 4.7 Subsistema de instantáneas (opcional)

Cuando `ENABLE_SNAPSHOT` está definido en tiempo de compilación, pulsar `GPIO0` (el botón `BOOT` del ESP32-S3, siempre presente físicamente en el módulo) provoca una captura completa de la pantalla en la tarjeta SD:

```mermaid
flowchart TD
    A["snapshot_check()"] --> B{¿GPIO0 bajo?}
    B -- No --> SKIP["Retornar inmediatamente"]
    B -- Sí --> C["vTaskDelay 50 ms antirrebote"]
    C --> D{¿Sigue bajo?}
    D -- No --> SKIP
    D -- Sí --> E["snapshot_take()"]
    E --> F["sdcard_mount()"]
    F --> G["snap_find_next_number()<br/>(buscar snap000.raw .. snap999.raw)"]
    G --> H["gfx_snapshot_begin(snapNNN.raw)"]
    H --> I{¿En operación de grabación?}
    I -- Sí --> J["draw_flashing_screen() + draw_progress()"]
    I -- No --> K["draw_menu() + show_status()"]
    J --> L["gfx_snapshot_end()"]
    K --> L
    L --> M["Esperar la liberación de GPIO0 + antirrebote"]
```

El formato sin procesar del archivo es `uint32_t width` + `uint32_t height` (little-endian) seguido de píxeles RGB565 nativos en orden por filas (row-major). Una herramienta auxiliar de Python, `snap2png.py` (presente en `Factory/tools/raw2png/` de otras placas), convierte estos archivos a PNG. La aplicación de fábrica de esta placa no incluye actualmente esa herramienta, pero el formato del archivo es idéntico.

Las comprobaciones de instantáneas se sitúan en puntos estratégicos del bucle de grabación (una por cada porcentaje de progreso) y en la pantalla de resultados, de modo que toda la operación de grabación pueda capturarse visualmente.

---

## 5. Capa de gráficos (`gfx.c`)

La capa GFX es una API de dibujo ligera y sin estado que trabaja sobre un único búfer de línea estático, `uint16_t line_buf[SCREEN_WIDTH]`. Todo el dibujo se realiza línea por línea para minimizar el uso de pila y montón (heap) en el ESP32-S3, que tiene memoria limitada.

```mermaid
graph LR
    caller["main.c<br/>funciones draw_*"]
    gfx_api["API de gfx.c<br/>gfx_clear, gfx_hline, gfx_vline,<br/>gfx_rect, gfx_fill_rect,<br/>gfx_draw_char, gfx_draw_string"]
    gfx_flush_int["gfx_flush() - envoltorio interno"]
    ili9485_flush["ili9485_flush()<br/>(SPI → panel)"]
    snap_write["snap_write()<br/>(escritor de píxeles de la tarjeta SD)"]

    caller --> gfx_api
    gfx_api --> gfx_flush_int
    gfx_flush_int --> ili9485_flush
    gfx_flush_int -.->|"solo ENABLE_SNAPSHOT"| snap_write
```

Todos los datos de píxeles se intercambian de bytes antes de la transmisión (el ILI9485 espera RGB565 big-endian por SPI). `snap_write()` vuelve a intercambiar los bytes a RGB565 nativo al escribir en el archivo de instantánea de la tarjeta SD, buscando el desplazamiento correcto del archivo para cada fila.

**Resumen de la API GFX:**

| Función | Descripción |
|---|---|
| `gfx_init()` | No hace nada en esta placa (gancho reservado) |
| `gfx_clear(color)` | Rellena toda la pantalla con un color, línea a línea |
| `gfx_hline(x, y, w, color)` | Línea horizontal, recortada a los límites de la pantalla |
| `gfx_vline(x, y, h, color)` | Línea vertical (volcado de un solo píxel por fila) |
| `gfx_rect(x, y, w, h, color)` | Rectángulo de contorno (cuatro llamadas a h/vline) |
| `gfx_fill_rect(x, y, w, h, color)` | Rectángulo relleno, línea a línea |
| `gfx_draw_char(x, y, c, fg, bg)` | Glifo de mapa de bits de 8 × 16 procedente de `font8x16` |
| `gfx_draw_string(x, y, str, fg, bg)` | Renderizado de cadena mediante llamadas repetidas a `gfx_draw_char` |
| `gfx_snapshot_begin(filepath)` | Abre el archivo `.raw`, escribe una cabecera de 8 bytes y rellena previamente de negro |
| `gfx_snapshot_end()` | Voltea y cierra el archivo de instantánea |
| `gfx_snapshot_is_capturing()` | Devuelve `true` mientras hay una captura en curso |

---

## 6. Controladores periféricos

### 6.1 Táctil — GT911 (I2C)

`touch.c` es un envoltorio ligero sobre el componente compartido `hardware/common/drivers/touch_gt911` — el mismo controlador que utiliza el BSP del firmware principal. Aquí no se vuelve a implementar nada; el controlador compartido gestiona la comunicación I2C, los indicadores de intercambio/inversión de coordenadas de `hw_config.h` y la autodetección de las coordenadas máximas nativas del panel a partir de los registros del dispositivo GT911.

```c
typedef struct {
    bool    pressed;
    int16_t x;      /* display pixel column */
    int16_t y;      /* display pixel row   */
} touch_point_t;
```

`touch_read()` llama a `touch_gt911_read()` y copia el resultado directamente. No se necesita ningún reescalado adicional de las coordenadas porque el controlador GT911 aplica internamente las banderas de intercambio/inversión.

### 6.2 Tarjeta SD (SPI)

`sdcard.c` monta la tarjeta SD mediante `esp_vfs_fat_sdspi_mount()` en `/sdcard`. Mantiene el bus SPI inicializado a lo largo de los ciclos de desmontaje/volvimiento a montar para evitar conflictos con el periférico SPI del TFT — `spi_bus_free()` no se llama deliberadamente en `sdcard_unmount()`. El bus se inicializa una sola vez (protegido por una bandera `spi_bus_inited`).

Archivos esperados en la raíz de la tarjeta SD:

| Nombre de archivo | Rol | Renombrado tras la grabación |
|---|---|---|
| `esp3dfw.bin` | Binario principal del firmware | → `esp3dfw.ok` (éxito) / `esp3dfw.bad` (fallo) |
| `ui_resources.bin` | Imagen de la partición de recursos de la interfaz | → `ui_resources.ok` / `ui_resources.bad` |

### 6.3 Botones

`buttons.c` implementa un sondeo de GPIO con rebote de 50 ms. En esta placa los tres pines de botón son `GPIO_NUM_NC`, por lo que `buttons_init()` detecta un `pin_mask` de ceros y omite por completo `gpio_config()`. `button_wait_press(timeout_ms)` sondea cada 20 ms y devuelve `BTN_NONE` al agotarse el tiempo de espera. El código es estructuralmente idéntico al de `pibot_pendant_v1_0`, de modo que funciona sin cambios si alguna vez esta variante de placa lleva botones físicos montados.

### 6.4 Zumbador

`buzzer.c` utiliza generación de onda cuadrada por software (bit-bang) a 2700 Hz durante 40 ms (`buzzer_beep_short()`). En esta placa `BUZZER_PIN == GPIO_NUM_NC`; tanto `buzzer_init()` como `buzzer_beep_short()` retornan de inmediato tras la comprobación `GPIO_IS_VALID_GPIO()`. Las llamadas en `main.c` no están condicionadas — permanecen sin cambios independientemente de las capacidades de la placa.

### 6.5 Codificador rotatorio

`encoder.c` utiliza el periférico PCNT del ESP32-S3 para la decodificación en cuadratura (4 pulsos/click, filtro de glitches de 1000 ns). `encoder_init()` comprueba `GPIO_IS_VALID_GPIO()` tanto para `ENCODER_A_PIN` como para `ENCODER_B_PIN` y omite por completo la configuración de PCNT cuando son `GPIO_NUM_NC`. `encoder_read()` devuelve `0` mientras `s_initialized` sea falso. El bucle principal sondea el codificador cada ~100 ms (regido por `button_wait_press(100)`).

### 6.6 Compuerta de registro (`factory_log.h`)

La aplicación de fábrica utiliza una compuerta de registro en tiempo de compilación independiente del nivel de registro de sdkconfig principal:

```c
#if FACTORY_LOG_LEVEL
#define FACTORY_LOGD(tag, fmt, ...) ESP_LOGI(tag, fmt, ##__VA_ARGS__)
#else
#define FACTORY_LOGD(tag, fmt, ...) do {} while (0)
#endif
```

`FACTORY_LOG_LEVEL` se define mediante la opción `ENABLE_FACTORY_DEBUG_LOG` en `Factory/CMakeLists.txt`. Los avisos (`ESP_LOGW`) y los errores (`ESP_LOGE`) están siempre activos, independientemente de esta condición.

`factory_log_silence_sd_stack()` — se llama al inicio absoluto de `app_main()` — suprime los registros de ejecución muy verbosos de `sdmmc`, `vfs_fat_sdmmc`, `sdspi`, `fatfs` y las etiquetas relacionadas mediante `esp_log_level_set()`. Esto es independiente de la supresión a nivel de sdkconfig aplicada a los mensajes de IDF del arranque temprano (emitidos antes de que se ejecute `app_main()` y, por tanto, no suprimibles en tiempo de ejecución).

---

## 7. Paquete de soporte de placa (`components/bsp/`)

El BSP lo utiliza el **firmware principal**, no la aplicación de fábrica (que usa sus propios controladores periféricos mínimos descritos en §6). Se documenta aquí porque define la configuración de hardware canónica para esta placa.

### 7.1 Inicialización de la pantalla — ILI9485 RGB

`board_init()` inicializa el sistema en el siguiente orden:

```mermaid
flowchart TD
    board_init --> A1["activity_manager_init()"]
    A1 --> A2["backlight_configure() + backlight_set(0)"]
    A2 --> A3["disp_ili9485_configure()"]
    A3 --> A4["init_touch_controller()"]
    A4 --> A5["init_lvgl()"]
    A5 --> A6["backlight_set(BACKLIGHT_DEFAULT_LEVEL_PCT)"]
    A6 --> A7["control_events_init()"]
```

El ILI9485 se controla mediante la API `esp_lcd_rgb_panel` de ESP-IDF a través del controlador compartido `disp_ili9485` de `hardware/drivers_video_rgb/`. Consulte [display_rgb_drivers.md](display_rgb_drivers.md) para obtener detalles a nivel de controlador.

### 7.2 Flush sincronizado con VSYNC

El panel RGB comparte un único búfer de fotogramas entre la CPU y el controlador de pantalla. Para eliminar el desgarro de imagen, el callback de flush de LVGL se sincroniza con la interrupción VSYNC del panel mediante un par de semáforos binarios de FreeRTOS:

```mermaid
sequenceDiagram
    participant LVGL as Tarea de renderizado de LVGL (Núcleo 1)
    participant Flush as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]

    LVGL->>Flush: Se invoca el callback de flush
    Flush->>Flush: Escritura opcional de instantánea (ENABLE_SNAPSHOT)
    Flush->>Flush: Intercambio de bytes RGB565 (DISPLAY_SWAP_COLOR_FLAG)
    Flush->>ISR: xSemaphoreGive(sem_gui_ready)
    ISR->>Flush: xSemaphoreGive(sem_vsync_end) - se activa en VSYNC
    Flush->>LVGL: esp_lcd_panel_draw_bitmap()
    Flush->>LVGL: lv_display_flush_ready()
```

`sem_gui_ready` indica a la ISR que el renderizado de la CPU ha finalizado; `sem_vsync_end` indica al callback de flush que se ha producido la VSYNC y que es seguro enviar el búfer al panel.

### 7.3 Inicialización de LVGL

`init_lvgl()` realiza la siguiente configuración:

1. Llama a `lv_init()`
2. Crea los semáforos `sem_vsync_end` y `sem_gui_ready`
3. Registra `disp_on_vsync_event` como el callback de VSYNC del panel RGB
4. Crea el objeto de pantalla de LVGL en `DISPLAY_WIDTH_PX × DISPLAY_HEIGHT_PX`
5. Reserva uno o dos búferes de dibujo en **SPIRAM** (`MALLOC_CAP_SPIRAM`)
6. Configura `LV_COLOR_FORMAT_RGB565`, el modo de renderizado parcial y `lvgl_flush_cb`
7. Arranca el `esp_timer` del tick de LVGL (periodo: `LVGL_TICK_PERIOD_MS`)
8. Crea y registra el dispositivo de entrada táctil GT911 con un periodo de sondeo de 10 ms

### 7.4 Callback de lectura táctil

`touch_read_cb()` mapea las coordenadas nativas del GT911 a coordenadas de píxeles de la pantalla mediante una proporción calculada con `touch_gt911_get_x_max()` / `touch_gt911_get_y_max()`, y después reenvía el resultado a LVGL como `LV_INDEV_STATE_PRESSED` o `LV_INDEV_STATE_RELEASED`.

También se integra con el **gestor de actividad**: el primer toque que despierta la pantalla desde una suspensión por tiempo de pantalla se consume para el evento de despertar y no se reenvía a LVGL, lo que evita activaciones accidentales de la interfaz.

### 7.5 Eventos de control personalizados

`control_events_init()` registra tres códigos de evento de LVGL específicos de la placa mediante `lv_event_register_id()`:

| Símbolo | Función |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Pulsación del interruptor físico (no se rellena en esta placa) |
| `LV_EVENT_SWITCH_RELEASED` | Liberación del interruptor físico |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Cambio del potenciómetro analógico (no se rellena) |

Estos se transportan en las cargas `control_event_t` a través del sistema de eventos de LVGL. En esta placa solo están activos los eventos táctiles; los eventos de interruptor y potenciómetro quedan reservados para futuras variantes de hardware que puedan incluir esos componentes.

```c
typedef struct {
    lv_indev_t      *indev;
    uint32_t         btn_id;
    lv_indev_type_t  type;
    control_family_t family_id;
    int32_t          steps;
    uint32_t         press_duration;  /* milliseconds */
} control_event_t;
```

---

## 8. Sistema de compilación (`build_scripts/`)

Los scripts de compilación orquestan todas las compilaciones de ESP-IDF para las variantes de firmware de esta placa. Son wrappers de Python alrededor de `idf.py` que inyectan los argumentos de CMake de cada variante.

```mermaid
flowchart TD
    build_one["build_one.py main()"] --> parse["Analizar argv<br/>(nombre de la variante, --clean, --check)"]
    parse --> lookup["Buscar el nombre en el<br/>diccionario VARIANTS | FACTORY_VARIANTS"]
    lookup --> dispatch{¿Opción --check?}
    dispatch -- Sí --> check_variant["check_variant(config)<br/>run_cmake_check()"]
    dispatch -- No --> build_variant["build_variant(config)"]

    build_variant --> clean{¿Opción --clean?}
    clean -- Sí --> clean_dirs["clean_build_dir()<br/>limpiar installer_dir"]
    clean -- No --> gen_res["generate_resources()<br/>(partición ui_resources)"]
    gen_res --> cmake_build["run_cmake_build()"]
    cmake_build --> size["_show_size_report()"]
    size --> artifacts["copy_factory_artifacts()<br/>_copy_ui_resources_bin()<br/>_package_user_resources_kit()"]
    artifacts --> flash_map["generate_flash_map()"]
```

`make_variant_args()` en `variants.py` construye la lista de flags `-D` de CMake a partir de `DEFAULT_OFF_CMAKE_ARGS` (todas las funciones desactivadas de forma predeterminada) más cualquier flag de función habilitado explícitamente para la variante, por ejemplo `ENABLE_SNAPSHOT`, `ENABLE_FACTORY_DEBUG_LOG` o los flags de selección de transporte.

---

## 9. Mapa de flash y diseño OTA

La aplicación factory y el firmware principal comparten un mapa de flash común. Direcciones críticas:

| Región | Desplazamiento | Notas |
|---|---|---|
| Bootloader | `0x0000` | Bootloader estándar de IDF — sin hook personalizado en esta placa |
| Copia de seguridad de datos OTA | `0xB000` | Escrita por el firmware principal antes de cambiar a factory |
| Tabla de particiones | `0xC000` | Tabla de particiones estándar de IDF |
| NVS | `0xD000` | Primera partición, inicio del área gestionada por VFS |
| Datos OTA (`otadata`) | `0x10000` | Dos sectores de 4 KB (entradas en `+0x0000` y `+0x1000`) |
| Partición `factory` | según la tabla | Aquí reside esta aplicación de recuperación |
| Partición `app0` | según la tabla | Ranura OTA principal del firmware principal |
| Partición `app1` | según la tabla | Ranura secundaria (si está presente en la tabla de particiones) |
| `ui_resources` | según la tabla | Partición de datos sin procesar para imágenes, fuentes y temas de la interfaz |

El sector de copia de seguridad OTA en `0xB000` cumple todas las restricciones:
- Después del final del bootloader
- Antes de la tabla de particiones (`0xC000`)
- No se superpone con ninguna partición (NVS comienza en `0xD000`)
- Alineado a 4 KB

> **Nota sobre la portabilidad:** Si cambia el tamaño del bootloader (por ejemplo, al activar un bootloader personalizado en una placa derivada), `OTADATA_BACKUP_OFFSET` debe recalcularse y el nuevo valor debe aplicarse de forma idéntica tanto en `Factory/main/main.c` (aplicación factory) como en `esp444.cpp` (firmware principal).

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
    Factory["La aplicación de fábrica se inicia<br/>(este módulo)"]
    RestoreOTA["restore_otadata_from_backup()"]
    Menu["Mostrar el menú de recuperación"]

    UserBoot["El usuario selecciona: Boot appX"]
    UserFlash["El usuario selecciona: SD → appX"]
    UserRes["El usuario selecciona: SD → resources"]

    SetBoot["esp_ota_set_boot_partition(appX)"]
    WriteOTA["esp_ota_begin/write/end<br/>+ set_boot_partition(appX)"]
    WriteRes["esp_partition_erase + write<br/>(partición ui_resources)"]

    Reboot2["esp_restart() → firmware principal"]

    MFW --> ESP444 --> Backup --> Switch --> Reboot1 --> Factory
    Factory --> RestoreOTA --> Menu
    Menu --> UserBoot --> SetBoot --> Reboot2
    Menu --> UserFlash --> WriteOTA --> Reboot2
    Menu --> UserRes --> WriteRes --> Reboot2
```

### Flujo de datos de la actualización por SD (firmware)

```mermaid
flowchart LR
    SD["Tarjeta SD<br/>esp3dfw.bin"] -->|"fread - bloques de 1 KB"| Buf["uint8_t buf[1024]<br/>(búfer de pila)"]
    Buf -->|"esp_ota_write()"| Flash["Memoria flash NOR<br/>partición app0 / app1"]
    Flash -->|"esp_ota_end() +<br/>esp_ota_set_boot_partition()"| OTA["otadata actualizado"]
    OTA -->|"esp_restart()"| Boot["Próximo arranque: firmware actualizado"]
```

---

## 11. Módulos relacionados

| Módulo | Relación |
|---|---|
| [esp32s3_4827s043c_bsp.md](esp32s3_4827s043c_bsp.md) | BSP usado por el firmware principal en esta placa — define la integración ILI9485 / GT911 / LVGL |
| [esp32s3_4827s043c_build_scripts.md](esp32s3_4827s043c_build_scripts.md) | Orquestación del sistema de compilación para todas las variantes de firmware de esta placa |
| [pibot_pendant_v1_0_factory_app.md](pibot_pendant_v1_0_factory_app.md) | Implementación de referencia del mismo patrón de fábrica con botones físicos, zumbador, codificador y pantalla SPI ILI9341 |
| [pibot_pendant_v1_0_bootloader.md](pibot_pendant_v1_0_bootloader.md) | Hooks de bootloader personalizados que permiten entrar en modo de recuperación manteniendo pulsado un botón — no se usan en esta placa |
| [display_rgb_drivers.md](display_rgb_drivers.md) | Controlador RGB `disp_ili9485` compartido usado por el BSP |
| [touch_drivers.md](touch_drivers.md) | Controlador `touch_gt911` compartido usado tanto por la app de fábrica (`touch.c`) como por el BSP (`board_init.c`) |
| [esp32s3_8048s043c_factory.md](esp32s3_8048s043c_factory.md) | Placa paralela con panel RGB de 800 × 480 (ST7262) — mismo patrón de fábrica, pantalla diferente |
| [esp32s3_8048s070c_factory_app.md](esp32s3_8048s070c_factory_app.md) | Variante con panel RGB de 7″ — mismo patrón de fábrica |
