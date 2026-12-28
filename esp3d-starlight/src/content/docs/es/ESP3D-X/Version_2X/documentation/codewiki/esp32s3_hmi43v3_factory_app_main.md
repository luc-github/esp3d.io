---
title: "esp32s3_hmi43v3_factory_app_main"
---

# esp32s3_hmi43v3_factory_app_main

## Descripción general

El módulo `esp32s3_hmi43v3_factory_app_main` es el **núcleo de la lógica de aplicación** del firmware de fábrica/recuperación para la placa **ESP32S3-HMI43V3**. Se ejecuta desde la partición flash dedicada `factory` y proporciona un menú de recuperación navegable con la pantalla táctil que permite a los desarrolladores y a los operadores de campo:

- Arrancar una partición de aplicación OTA específica (`app0` o `app1`)
- Grabar una nueva imagen de firmware desde una tarjeta SD (`esp3dfw.bin` → `app0` o `app1`)
- Grabar una imagen de recursos de UI desde una tarjeta SD (`ui_resources.bin` → partición `ui_resources`)
- Restaurar la copia de seguridad de los metadatos OTA escrita por el firmware principal antes de entrar en el modo de recuperación

**Características específicas de la placa:**

- **Sin botones físicos, codificador ni zumbador**: todos son `GPIO_NUM_NC` en esta placa. La navegación se realiza exclusivamente mediante la **pantalla táctil capacitiva GT911**, a través de tres iconos de botones virtuales dibujados en la parte inferior de la pantalla.
- **Pantalla RM68120** controlada a través del **bus paralelo Intel 8080 (i80)**, a diferencia de la mayoría de las demás placas de la familia BSP, que utilizan SPI.
- **El expander de E/S TCA9554** (I²C) controla el bit de habilitación de la retroiluminación LCD y el bit de reinicio del táctil GT911: debe inicializarse **antes** que el controlador de la pantalla y el controlador táctil.
- **Entrada en fábrica solo por software**: la partición solo se accede mediante el comando de software `[ESP444]FACTORY` desde el firmware principal. No hay ningún gancho de bootloader personalizado (`ENABLE_CUSTOM_BOOT_LOADER = OFF`) porque no existe ningún botón BOOT físico que se mantenga pulsado durante el reinicio.
- **Lienzo lógico**: el cristal es físicamente de 480 × 272 (apaisado), pero la carcasa del mando CNC lo monta rotado 90°, por lo que el lienzo lógico de `gfx` es de **272 × 480 en vertical**, la misma topología que `esp32_3248s035r` y `esp32s3_bzm_tft35_gt911`. Las constantes de diseño se escalan ×0.85 respecto a la referencia de 320 × 480 en vertical.

> Consulte [`esp32s3_hmi43v3_bsp`](esp32s3_hmi43v3_bsp.md) para ver el BSP a nivel de placa que utiliza el firmware principal. Consulte [`display_i80_drivers`](display_i80_drivers.md) para ver el controlador del panel RM68120.

---

## Estructura del módulo

Este módulo es hijo de [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) y contiene dos archivos fuente:

| Archivo | Propósito |
|------|---------|
| `boards/esp32s3_hmi43v3/Factory/main/main.c` | Punto de entrada de la aplicación, lógica del menú, operaciones OTA, renderizado de la interfaz |
| `boards/esp32s3_hmi43v3/Factory/main/factory_log.h` | Compuerta de registro de depuración en tiempo de compilación y silenciador de la pila SD |

### Módulos hermanos (mismo padre)

| Módulo | Responsabilidad |
|--------|----------------|
| [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md) | API GFX de framebuffer (`gfx.c`) + callback de flush-ready de RM68120 (`rm68120.c`) |
| [`esp32s3_hmi43v3_factory_app_input`](esp32s3_hmi43v3_factory_app_input.md) | Botones (no-op), codificador (no-op), táctil GT911, zumbador (no-op) |
| [`esp32s3_hmi43v3_factory_app_storage`](esp32s3_hmi43v3_factory_app_storage.md) | Montaje/desmontaje de la tarjeta SD |
| [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md) | Scripts de grabación para el host, generador de fuentes, conversor de instantáneas |

---

## Arquitectura

### Relaciones de alto nivel entre componentes

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_hmi43v3_factory_app_main (este módulo)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM["draw_menu / funciones de renderizado de la interfaz"]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST["snapshot_take / snapshot_check (opcional)"]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (draw, clear, flush, snapshot)"]
        LCD["rm68120_init / rm68120_flush_ready_cb"]
    end

    subgraph input["factory_app_input"]
        TOUCH["touch_init / touch_read - GT911"]
        BTN["buttons_init / button_wait_press - no-op"]
        ENC["encoder_init / encoder_read - no-op"]
        BUZ["buzzer_init / buzzer_beep_short - no-op"]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph hw["Hardware de la placa (cadena I2C)"]
        I2C[bus_i2c_init]
        TCA[io_tca9554_configure]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA["esp_ota_begin / write / end / set_boot_partition"]
        PART["esp_partition_write / erase_range"]
        EFLASH["esp_flash_read / write / erase_region"]
    end

    AM --> ROB
    AM --> I2C --> TCA --> LCD
    AM --> GFX
    AM --> TOUCH & BTN & ENC & BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD & OTA
    ASUR --> SD & PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX & SD
```

---

## Flujo de arranque y de entrada

La partición de fábrica se activa mediante el comando `ESP444` del firmware principal (`esp444.cpp`). Antes de cambiar la partición de arranque, el firmware principal:

1. Lee los sectores de datos OTA actuales desde el desplazamiento de flash `0x10000`
2. Los escribe en un sector de copia de seguridad en `0xB000`
3. Marca la copia de seguridad con el valor mágico `0xAA55AA55` en el desplazamiento de copia `0x40`
4. Establece la partición de arranque en `factory` y reinicia

En la llamada a `app_main` inmediatamente siguiente, `restore_otadata_from_backup()` detecta y restaura esta copia de seguridad **antes de cualquier otra inicialización**, lo que garantiza que un corte de alimentación durante la recuperación vuelva a la partición OTA correcta en el arranque siguiente.

```mermaid
sequenceDiagram
    participant Main as Firmware principal (esp444.cpp)
    participant Boot as Bootloader de ESP-IDF
    participant Factory as app_main de fábrica

    Main->>Main: Respaldo de otadata en 0xB000 + sello mágico
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Iniciar la partición de fábrica
    Factory->>Factory: factory_log_silence_sd_stack()
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Detectar el sello mágico en 0xB040
    Factory->>Factory: Borrar 0x10000, volver a escribir las entradas OTA
    Factory->>Factory: Borrar el sector de respaldo (0xB000)
    Factory->>Factory: bus_i2c_init() - bus I2C compartido
    Factory->>Factory: io_tca9554_configure() - retroiluminación activada + reset táctil liberado
    Factory->>Factory: rm68120_init() + gfx_init()
    Factory->>Factory: inicialización de botones / codificador / táctil / zumbador
    Factory->>Factory: Detectar particiones, construir elementos de menú
    Factory->>Factory: probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Entrar en el bucle principal de eventos
```

> **El orden de inicialización de I2C es crítico en esta placa**: el expander de E/S TCA9554 controla el bit de habilitación de la retroiluminación de la LCD y el bit de reinicio del táctil GT911. Inicializarlo antes de `rm68120_init()` garantiza que la retroiluminación esté encendida cuando se dibuja el primer fotograma y que el CI táctil haya sido liberado del estado de reinicio antes de `touch_init()`.

---

## Arquitectura de copia de seguridad / restauración OTA

```mermaid
graph LR
    subgraph flash_map["Mapa de flash (regiones relevantes)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Sector de copia de seguridad (4 KB)"]
        PT["0xC000  Tabla de particiones"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 x 4 KB)"]
    end

    OTADATA -- "backed up by main firmware\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restored by factory app_main\non startup" --> OTADATA
```

### Restricciones

| Restricción | Valor | Motivo |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Después del final del bootloader, antes de la tabla de particiones (`0xC000`), alineado a 4 KB |
| `OTADATA_OFFSET` | `0x10000` | Ubicación fija de otadata de ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | Un registro de estado OTA de ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` en `+0x40` | Comprobación de presencia antes de la restauración |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Debe ser `y` | `esp_flash_erase_region` apunta a una dirección por debajo de la primera partición |

> **Nota de portabilidad**: Al adaptar esta aplicación de fábrica a una placa con una distribución de flash diferente, recalcule `OTADATA_BACKUP_OFFSET` y actualice **tanto** este archivo como el `esp444.cpp` del firmware principal con el mismo valor.

---

## Sistema de menús

### Modelo de datos

```c
typedef struct {
    const char *label;     /* Display label */
    menu_action_t action;  /* Action dispatched by execute_selected_action */
    uint16_t color;        /* Text color when item is not selected */
} menu_item_t;
```

Los elementos del menú se crean dinámicamente al inicio en función de las particiones detectadas:

| Etiqueta | Acción | Se muestra cuando |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Siempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | partición `app1` detectada |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Siempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | partición `app1` detectada |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Siempre |

### Diseño de pantalla (lienzo lógico vertical de 272 x 480)

Las constantes de diseño se escalan x0.85 desde la referencia vertical de 320 x 480 (`esp32_3248s035r` / `esp32s3_bzm_tft35_gt911`). Los literales del grosor del borde y del contorno (márgenes internos de 1-2 px) se dejan sin escalar.

```
+------------------------------+  <- Y=0
|   Recovery vX.Y.Z  (title)  |  Y=13   CYAN
| ---------------------------  |  Y=40   separator
|   Active: <partition>        |  Y=45   YELLOW
|   SD: FW  RES                |  Y=68   SD indicators
| ---------------------------  |  Y=88   separator
|                              |
|  [ Boot app0              ]  |  Y=94   (MENU_START_Y)
|  [ Boot app1              ]  |  Y=128  each item H=34
|  [ SD -> app0             ]  |  Y=162
|  [ SD -> app1             ]  |  Y=196
|  [ SD -> resources        ]  |  Y=230
|                              |
| ---------------------------  |  STATUS_Y-7  separator
|   <status / "Power off">    |  STATUS_Y  footer zone
| ---------------------------  |  BTN_HINT_BASE_Y  separator
|   (UP)    (DOWN)    (OK)    |  BTN_HINT_CY  virtual buttons
+------------------------------+  <- Y=479
```

### Zonas táctiles de los botones virtuales

Los botones físicos no están poblados (`GPIO_NUM_NC`). Tres botones virtuales se dibujan como iconos de doble círculo (radio 30 px) con iconos de flecha/marca de verificación centrados en la parte inferior de la pantalla.

Las zonas de detección táctil usan **los puntos medios entre los centros de los iconos** como límites de columna, no los tercios del ancho de pantalla. Esto es necesario porque en un lienzo de 272 px de ancho los tres iconos (en `W/2-100`, `W/2`, `W/2+100` = x=36, x=136, x=236) están agrupados en el centro. Usar los tercios del ancho de pantalla asignaría incorrectamente BTN_1 y BTN_3 a las columnas equivocadas:

```
Screen width: 272 px
|  x < 86   |  86 <= x < 186  |  x >= 186  |
|  BTN_1 UP |   BTN_2 DOWN    |  BTN_3 OK  |
|  CX1=36   |    CX2=136      |  CX3=236   |
|   BLUE    |     BLUE        |   GREEN    |
```

`touch_hint_hit_test(x, y)` devuelve `BTN_NONE` para cualquier `y < BTN_HINT_BASE_Y`, por lo que las pulsaciones sobre los elementos del menú nunca se interpretan erróneamente como pulsaciones de botones.

---

## Procesamiento de eventos de entrada

```mermaid
flowchart TD
    LOOP([Bucle principal]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- sí --> SC[snapshot_check GPIO0]
    SNAP -- no --> ENC_RD
    SC --> ENC_RD["encoder_read - no-op en esta placa"]
    ENC_RD -->|clicks > 0| MU[menu_move -1 UP]
    ENC_RD -->|clicks < 0| MD[menu_move +1 DOWN]
    ENC_RD -->|0| BTN_RD["button_wait_press 100ms - no-op"]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|presionado AND not was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|else| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB["draw_button_hint_pressed\nbuzzer_beep_short\n80ms de retardo\ndraw_button_hints"]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Temporización del bucle**: `button_wait_press(100)` bloquea hasta 100 ms. En esta placa, los botones físicos devuelven `BTN_NONE` de inmediato, por lo que el bucle se ejecuta con una cadencia de aproximadamente 100 ms, lo que da una respuesta adecuada para el sondeo táctil. El manejador táctil usa detección de flanco de subida (`pressed && !touch_was_pressed`) para dispararse exactamente una vez por pulsación.

---

## Flujos de acción

### Acción de partición de arranque

```mermaid
sequenceDiagram
    participant UI as Interfaz de menú
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Booting label...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: manejador de partición o NULL
    alt partición encontrada
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else no encontrada
        UI->>UI: show_status("label not found!", RED)
        UI->>UI: redibujar menú
    end
```

### Acción de grabación de firmware desde SD (`action_sd_update`)

```mermaid
sequenceDiagram
    participant UI as Interfaz de menú
    participant SD as Tarjeta SD
    participant OTA as ESP-IDF OTA API

    UI->>SD: sdcard_mount()
    UI->>SD: fopen("/sdcard/esp3dfw.bin")
    UI->>UI: fseek para obtener el tamaño del archivo, validar <= tamaño de la partición
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Leer bloques de 1 KB hasta EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    alt éxito
        UI->>SD: renombrar esp3dfw.bin a esp3dfw.ok
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(true, "Success! Rebooting...")
        UI->>UI: esp_restart()
    else fallo
        UI->>SD: renombrar esp3dfw.bin a esp3dfw.bad
        UI->>SD: sdcard_unmount()
        UI->>UI: draw_result(false, ...)
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Acción de grabación de recursos desde SD (`action_sd_update_res`)

Sigue el mismo patrón de montaje → apertura → validación → borrado → escritura → renombrado de la SD, pero apunta a la partición DATA `ui_resources` usando `esp_partition_erase_range()` + `esp_partition_write()` directamente (no se necesita un manejador OTA).

Un paso adicional: se lee una **cabecera de compilación de 16 bytes** del inicio de `ui_resources.bin` y se registra antes de la grabación. El formato de la cabecera es `"ESP3"` (4 bytes) + una cadena de variante de 12 caracteres. Esto permite detectar de forma temprana discrepancias de variante (tipo de firmware o resolución de pantalla incorrectos). Los binarios antiguos sin cabecera emiten una advertencia y continúan.

---

## Funciones de renderizado de la pantalla

Todas las llamadas de dibujo pasan por la API GFX definida en [`esp32s3_hmi43v3_factory_app_display`](esp32s3_hmi43v3_factory_app_display.md).

### Constantes de diseño

| Constante | Valor | Descripción |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 272 | Ancho lógico en modo vertical (píxeles) |
| `SCREEN_HEIGHT` | 480 | Alto lógico en modo vertical (píxeles) |
| `FONT_WIDTH` | 12 | Píxeles por columna de carácter |
| `FONT_HEIGHT` | 24 | Píxeles por fila de carácter |
| `MENU_START_Y` | 94 | Coordenada Y del primer elemento del menú |
| `MENU_ITEM_H` | 34 | Altura de cada fila del menú |
| `MENU_PAD_X` | 20 | Relleno horizontal para los elementos del menú |
| `BTN_CIRCLE_R` | 30 | Radio del círculo del botón virtual |
| `BTN_HINT_H` | 69 | Altura total de la barra de pistas de botones |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Borde superior de la barra de pistas de botones |
| `BTN_HINT_CX1/2/3` | `W/2-100`, `W/2`, `W/2+100` | Posiciones X del centro de los iconos de los botones |
| `STATUS_Y` | `SCREEN_HEIGHT - 28 - BTN_HINT_H` | Coordenada Y del mensaje del pie de página |

### Referencia de funciones de la interfaz

| Función | Descripción |
|----------|-------------|
| `draw_header()` | Limpia la pantalla, doble borde, título de versión (CYAN), separador horizontal |
| `draw_menu()` | Redibuja todo el menú: cabecera + partición activa (YELLOW) + indicadores de SD + todos los elementos + pie de página + pistas de botones |
| `draw_menu_item(index)` | Redibuja un elemento del menú con o sin resaltado de selección azul oscuro y texto azul brillante |
| `draw_sd_indicators()` | Muestra las insignias `FW` (verde) y/o `RES` (cian) si se detectan archivos en la SD |
| `draw_footer_zone()` | Renderiza el mensaje de estado activo, o `"Power off to cancel"` (gris oscuro) si no hay ninguno |
| `draw_flashing_screen()` | Superposición de pantalla completa durante la grabación: título (YELLOW) + `"Do NOT power off!"` (RED) |
| `draw_progress(percent)` | Barra de progreso blanca con contorno rellena de verde + texto de porcentaje debajo |
| `draw_result(success, msg)` | Línea de resultado con cadena de éxito en verde o `"FAILED! Power cycle."` en rojo |
| `draw_button_hints()` | Separador horizontal + tres iconos de círculo doble con iconos de arriba/abajo/comprobación |
| `draw_button_hint_pressed(btn)` | Redibuja un botón en violeta para la retroalimentación visual de la pulsación táctil |
| `draw_circle(cx, cy, r, color)` | Algoritmo de círculo de punto medio, solo contorno |
| `draw_up_arrow(cx, cy, color)` | Flecha hacia arriba centrada en (cx, cy), escalada para r=30 |
| `draw_down_arrow(cx, cy, color)` | Flecha hacia abajo centrada en (cx, cy), escalada para r=30 |
| `draw_check_mark(cx, cy, color)` | Marca de verificación, trazos de 4 px de grosor, escalada para r=30 |

### Paleta de colores

| Constante | RGB | Se usa para |
|----------|-----|---------|
| `MENU_HIGHLIGHT` | Azul oscuro (0, 80, 160) | Fondo del cuadro de resaltado de selección |
| `MENU_HIGHLIGHT_TXT` | Azul brillante (80, 160, 255) | Texto del elemento seleccionado |
| `BTN_NAV_COLOR` | Azul (100, 160, 255) | Iconos de los botones Arriba/Abajo en reposo |
| `BTN_OK_COLOR` | Verde (100, 220, 100) | Icono del botón OK/Seleccionar en reposo |
| `BTN_PRESSED_COLOR` | Violeta (180, 80, 220) | Cualquier botón durante la retroalimentación de pulsación |

---

## Sistema de instantáneas (opcional)

Cuando se compila con `ENABLE_SNAPSHOT`, pulsar **GPIO0** (botón BOOT en las placas de evaluación tipo breakout) activa una captura de pantalla completa que se guarda en la tarjeta SD como un archivo de píxeles sin procesar. Se utiliza durante el desarrollo y el control de calidad para capturar estados de la interfaz de fábrica sin una conexión USB.

```mermaid
flowchart TD
    GPIO0["Se detectó GPIO0 LOW en snapshot_check"]
    DEBOUNCE["Recomprobación del rebote de 50ms"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\nescanear snap000.raw hasta snap999.raw\ndevolver el primer índice que falta"]
    BEGIN["gfx_snapshot_begin('/sdcard/snapNNN.raw')"]
    REDRAW{¿Grabación en\nprogreso?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(si lo hay)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    WAIT["Esperar la liberación de GPIO0 + rebote de 50ms"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN --> REDRAW
    REDRAW -- sí --> FLASH --> END
    REDRAW -- no --> MENU --> END
    END --> INCR --> WAIT
```

Los archivos RAW se pueden convertir a PNG con `snap2png.py` en [`esp32s3_hmi43v3_factory_app_tools`](esp32s3_hmi43v3_factory_app_tools.md).

---

## Compuerta de registro (`factory_log.h`)

### Macro `FACTORY_LOGD`

Controlada por `FACTORY_LOG_LEVEL` (definida mediante `ENABLE_FACTORY_DEBUG_LOG` en `CMakeLists.txt`), con independencia del límite de registro de sdkconfig:

| `FACTORY_LOG_LEVEL` | Comportamiento de `FACTORY_LOGD` |
|---------------------|------------------------|
| `0` (predeterminado / producción) | Se expande a una operación nula; solo permanecen activas `ESP_LOGW` / `ESP_LOGE` |
| `1` (compilación de depuración) | Se expande a `ESP_LOGI`; todos los niveles de registro activos |

Los registros internos de ESP-IDF (banner de inicio, spi_flash, sdmmc, ...) se silencian en producción mediante un overlay independiente, `sdkconfig.prod_log`, aplicado en tiempo de compilación — estos se generan antes de `app_main()` y no se pueden regular en tiempo de ejecución.

### `factory_log_silence_sd_stack()`

Se llama primero en `app_main()`. Silencia dinámicamente en tiempo de ejecución las etiquetas de registro de los controladores SD/FAT mediante `esp_log_level_set(..., ESP_LOG_NONE)` para: `sdmmc`, `vfs_fat_sdmmc`, `sdmmc_periph`, `sdmmc_req`, `sdmmc_common`, `fatfs`, `sdspi`, `sd_diskio`. Esto evita que la pila SD se vuelva verbosa en las compilaciones de depuración, donde `FACTORY_LOG_LEVEL=1` eleva el límite de sdkconfig a INFO para todo.

---

## Diferencias clave frente a la placa de referencia (`pibot_pendant_v1_0`)

| Aspecto | `pibot_pendant_v1_0` | `esp32s3_hmi43v3` (este módulo) |
|--------|---------------------|----------------------------------|
| Bus de pantalla | SPI (ILI9341) | Paralelo Intel 8080 (RM68120) |
| Expansor de E/S | Ninguno | TCA9554 (retroiluminación + reinicio táctil) |
| Inicialización de I2C | Solo en `touch_init()` | `bus_i2c_init()` explícito antes de la pantalla |
| Botones físicos | Sí (montados) | No (`GPIO_NUM_NC`) |
| Bootloader personalizado | Sí | No |
| Entrada en modo fábrica | Mantener pulsado el botón BOOT o ESP444 | Solo el comando de software ESP444 |
| Tamaño del lienzo | 240 x 320 vertical | 272 x 480 vertical (rotado 90 grados) |
| Escala del diseño | Referencia (x1.0) | x0.85 horizontal desde la referencia de 320 px |
| Zonas de detección táctil | Tercios de columna | Puntos medios del centro de los iconos |
| GPIO de instantánea | GPIO0 | GPIO0 (el mismo) |

Para placas con el mismo patrón de lógica de fábrica, consulte también [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) y [`esp32s3_8048s070c_factory_app_main`](esp32s3_8048s070c_factory_app_main.md).
