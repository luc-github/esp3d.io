---
title: "esp32s3_bzm_tft35_gt911_factory_app_main"
---

# esp32s3_bzm_tft35_gt911_factory_app_main

## Descripción general

El módulo `esp32s3_bzm_tft35_gt911_factory_app_main` es el **núcleo de lógica de aplicación** del firmware de fábrica/recuperación de la placa **ESP32S3-BZM-TFT35-GT911**. Se ejecuta desde la partición flash dedicada `factory` y proporciona un menú de recuperación navegable mediante pantalla táctil que permite a los operarios en campo y a los desarrolladores:

- Arrancar una partición de aplicación OTA específica (`app0` o `app1`)
- Grabar una nueva imagen de firmware desde una tarjeta SD (`esp3dfw.bin` → `app0` o `app1`)
- Grabar una imagen de recursos de UI desde una tarjeta SD (`ui_resources.bin` → partición `ui_resources`)
- Restaurar la copia de seguridad de los metadatos OTA escrita por el firmware principal antes de entrar en recuperación

A diferencia de la mayoría de las demás placas de la familia BSP, la **ESP32S3-BZM-TFT35-GT911 no tiene botones físicos, codificador ni zumbador** (todos son `GPIO_NUM_NC`). La navegación se realiza exclusivamente a través de la **pantalla táctil capacitiva GT911**, mediante botones virtuales dibujados en la parte inferior de la pantalla. Todas las rutas no-op de hardware están protegidas a nivel de controlador, por lo que el código permanece idéntico al diseño de referencia `pibot_pendant_v1_0` y funcionará automáticamente si en algún momento se montan los controles físicos.

> **Ruta de entrada**: La partición de fábrica solo se accede mediante el comando de software `[ESP444]FACTORY` desde el firmware principal. No hay ningún hook de bootloader personalizado porque esta placa no tiene un botón BOOT físico que mantener pulsado en el reinicio. Consulte [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) para conocer el BSP a nivel de placa utilizado por el firmware principal.

---

## Estructura del módulo

Este módulo es hijo de [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) y contiene dos archivos fuente:

| Archivo | Propósito |
|------|---------|
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/main.c` | Punto de entrada de la aplicación, lógica del menú, operaciones OTA, renderizado de la UI |
| `boards/esp32s3_bzm_tft35_gt911/Factory/main/factory_log.h` | Compuerta de registro de depuración en tiempo de compilación y silenciador de la pila SD |

### Módulos hermanos (mismo padre)

| Módulo | Responsabilidad |
|--------|----------------|
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | API GFX de framebuffer + controlador de pantalla ST7796 SPI |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | Botones (no-op), codificador (no-op), táctil GT911, zumbador (no-op) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | Montaje/desmontaje de la tarjeta SD |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | Scripts de grabación de flash y generación de fuentes en el lado del host |

---

## Arquitectura

### Relaciones de alto nivel entre componentes

```mermaid
graph TD
    subgraph factory_app_main["esp32s3_bzm_tft35_gt911_factory_app_main (este módulo)"]
        AM[app_main]
        ROB[restore_otadata_from_backup]
        DM[draw_menu / funciones de renderizado de la interfaz]
        THHT[touch_hint_hit_test]
        DB[dispatch_button]
        ESA[execute_selected_action]
        ABP[action_boot_partition]
        ASU[action_sd_update]
        ASUR[action_sd_update_res]
        ST[snapshot_take / snapshot_check]
    end

    subgraph display["factory_app_display"]
        GFX["gfx_* (dibujar, limpiar, volcar, instantánea)"]
        LCD[st7796_init / st7796_flush / st7796_backlight]
    end

    subgraph input["factory_app_input"]
        TOUCH[touch_init / touch_read - GT911]
        BTN[buttons_init / button_wait_press - sin operación]
        ENC[encoder_init / encoder_read - sin operación]
        BUZ[buzzer_init / buzzer_beep_short - sin operación]
    end

    subgraph storage["factory_app_storage"]
        SD[sdcard_mount / sdcard_unmount]
    end

    subgraph flash["ESP-IDF OTA API"]
        OTA[esp_ota_begin / write / end / set_boot_partition]
        PART[esp_partition_write / erase_range]
        EFLASH[esp_flash_read / write / erase_region]
    end

    AM --> ROB
    AM --> LCD
    AM --> GFX
    AM --> TOUCH
    AM --> BTN
    AM --> ENC
    AM --> BUZ
    AM --> DM
    AM --> DB
    DB --> ESA
    ESA --> ABP & ASU & ASUR
    ABP --> OTA
    ASU --> SD
    ASU --> OTA
    ASUR --> SD
    ASUR --> PART
    ROB --> EFLASH
    DM --> GFX
    THHT --> DB
    ST --> GFX
    ST --> SD
```

---

## Flujo de arranque y entrada

La partición de fábrica se activa mediante el comando `ESP444` del firmware principal (`esp444.cpp`). Antes de cambiar la partición de arranque, el firmware principal:

1. Lee los sectores actuales de datos OTA desde el offset de flash `0x10000`
2. Los escribe en un sector de copia de seguridad en `0xB000`
3. Marca la copia de seguridad con el magic `0xAA55AA55` en el offset `0x40` de la copia
4. Establece la partición de arranque en `factory` y reinicia

En la llamada a `app_main` inmediatamente siguiente, `restore_otadata_from_backup()` detecta y restaura esta copia de seguridad **antes de cualquier otra inicialización**, lo que garantiza que un corte de alimentación durante la recuperación devuelva igualmente a la partición OTA correcta en el arranque siguiente.

```mermaid
sequenceDiagram
    participant Main as Firmware principal (esp444.cpp)
    participant Boot as Bootloader de ESP-IDF
    participant Factory as app_main de fábrica

    Main->>Main: Copia de seguridad de otadata → 0xB000 + sello mágico
    Main->>Boot: esp_ota_set_boot_partition("factory")
    Main->>Boot: esp_restart()
    Boot->>Factory: Iniciar la partición de fábrica
    Factory->>Factory: restore_otadata_from_backup()
    Factory->>Factory: Detectar el valor mágico en 0xB000 + 0x40
    Factory->>Factory: Borrar 0x10000, volver a escribir las entradas OTA
    Factory->>Factory: Borrar el sector de copia de seguridad (0xB000)
    Factory->>Factory: st7796_init() + gfx_init()
    Factory->>Factory: Inicialización de botones / codificador / táctil / zumbador
    Factory->>Factory: Crear los elementos del menú, probe_sd_files()
    Factory->>Factory: draw_menu()
    Factory->>Factory: Entrar en el bucle principal de eventos
```

---

## Arquitectura de copia de seguridad / restauración OTA

```mermaid
graph LR
    subgraph flash_map["Mapa de memoria flash (regiones relevantes)"]
        BL["0x0000  Bootloader"]
        BACKUP["0xB000  Sector de copia de seguridad (4 KB)"]
        PT["0xC000  Tabla de particiones"]
        NVS["0xD000  NVS"]
        OTADATA["0x10000 otadata (2 × 4 KB)"]
    end

    OTADATA -- "copia de seguridad realizada por el firmware principal\n(magic + entry1 + entry2)" --> BACKUP
    BACKUP -- "restaurado por la app_main de fábrica\nal arrancar" --> OTADATA
```

### Restricciones

| Restricción | Valor | Motivo |
|------------|-------|--------|
| `OTADATA_BACKUP_OFFSET` | `0xB000` | Después del final del bootloader, antes de la tabla de particiones (`0xC000`), alineado a 4 KB |
| `OTADATA_OFFSET` | `0x10000` | Ubicación fija de otadata en ESP-IDF |
| `OTADATA_ENTRY_SIZE` | `32 bytes` | Un registro de estado OTA de ESP-IDF |
| `BACKUP_MAGIC` | `0xAA55AA55` en `+0x40` | Comprobación de presencia antes de la restauración |
| `CONFIG_SPI_FLASH_DANGEROUS_WRITE_ALLOWED` | Debe ser `y` | `esp_flash_erase_region` apunta a una dirección por debajo de la primera partición |

> ⚠️ **Nota de portabilidad**: al adaptar esta aplicación de fábrica a una placa con un diseño de flash diferente, recalcule `OTADATA_BACKUP_OFFSET` y actualice **tanto** este archivo **como** `esp444.cpp` del firmware principal con el mismo valor.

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

Los elementos del menú se construyen dinámicamente al inicio en función de las particiones detectadas y del contenido de la tarjeta SD:

| Etiqueta | Acción | Se muestra cuando |
|-------|--------|-----------|
| `Boot app0` | `MENU_ACTION_BOOT_APP0` | Siempre |
| `Boot app1` | `MENU_ACTION_BOOT_APP1` | partición `app1` detectada |
| `SD -> app0` | `MENU_ACTION_SD_UPDATE_APP0` | Siempre |
| `SD -> app1` | `MENU_ACTION_SD_UPDATE_APP1` | partición `app1` detectada |
| `SD -> resources` | `MENU_ACTION_SD_UPDATE_RES` | Siempre |

### Diseño de pantalla (320 × 480 en vertical)

```
┌────────────────────────────────┐  ← Y=0
│   Recovery vX.Y.Z  (title)    │  Y=13   CYAN
│ ─────────────────────────────  │  Y=40   separator
│   Active: <partition>          │  Y=53   YELLOW
│   SD: FW  RES                  │  Y=81   SD indicators
│ ─────────────────────────────  │  Y=104  separator
│                                │
│  [ Boot app0              ]    │  Y=111  (MENU_START_Y)
│  [ SD -> app0             ]    │  Y=151  each item H=40
│  [ SD -> app1             ]    │  Y=191
│  [ SD -> resources        ]    │  Y=231
│                                │
│ ─────────────────────────────  │  STATUS_Y − 7  separator
│   <status / "Power off">       │  STATUS_Y  footer zone
│ ─────────────────────────────  │  BTN_HINT_BASE_Y  separator
│   (↑)       (↓)       (✓)     │  BTN_HINT_CY  virtual buttons
└────────────────────────────────┘  ← Y=479
```

### Zonas táctiles de los botones virtuales

Los botones físicos no están poblados (`GPIO_NUM_NC`). Tres botones virtuales se dibujan como iconos con contorno circular en la parte inferior de la pantalla. **Las zonas táctiles son de un tercio del ancho completo de la pantalla** — mucho más grandes que los círculos dibujados — para que sea fácil de pulsar.

```
Screen width: 320 px
│     col 0–106      │    col 107–213    │    col 214–320    │
│  BTN_1 (↑ Up)      │  BTN_2 (↓ Down)  │  BTN_3 (✓  OK)   │
│  CX1 = 60          │  CX2 = 160        │  CX3 = 260        │
│  BLUE              │  BLUE             │  GREEN            │
```

`touch_hint_hit_test(x, y)` devuelve `BTN_NONE` para cualquier `y < BTN_HINT_BASE_Y`, lo que garantiza que los toques sobre los elementos del menú nunca se interpreten erróneamente como pulsaciones de botones.

---

## Procesamiento de eventos de entrada

```mermaid
flowchart TD
    LOOP([Bucle principal]) --> SNAP{ENABLE_SNAPSHOT?}
    SNAP -- sí --> SC[snapshot_check GPIO0]
    SNAP -- no --> ENC_RD
    SC --> ENC_RD[encoder_read - no-op en esta placa]
    ENC_RD -->|clics > 0| MU[menu_move -1 ARRIBA]
    ENC_RD -->|clics < 0| MD[menu_move +1 ABAJO]
    ENC_RD -->|0| BTN_RD[button_wait_press 100ms - no-op]
    MU --> BTN_RD
    MD --> BTN_RD
    BTN_RD -->|BTN_NONE| TOUCH_RD[touch_read GT911]
    BTN_RD -->|BTN_1/2/3| DISP[dispatch_button]
    TOUCH_RD -->|presionado Y no was_pressed| HIT[touch_hint_hit_test x y]
    TOUCH_RD -->|si no| LOOP
    HIT -->|BTN_NONE| LOOP
    HIT -->|BTN_1/2/3| FB[draw_button_hint_pressed\nbuzzer_beep_short\nretraso de 80ms\ndraw_button_hints]
    FB --> DISP
    DISP -->|BTN_1| MU2[menu_move -1]
    DISP -->|BTN_2| MD2[menu_move +1]
    DISP -->|BTN_3| ESA[execute_selected_action]
    MU2 --> LOOP
    MD2 --> LOOP
    ESA --> LOOP
```

> **Temporización del bucle**: `button_wait_press(100)` bloquea hasta 100 ms en cada iteración. En esta placa, como los botones físicos devuelven `BTN_NONE` de inmediato, el bucle se ejecuta a un ritmo aproximado de 100 ms, lo que proporciona un sondeo táctil receptivo.

---

## Flujos de acciones

### Acción de arranque de partición

```mermaid
sequenceDiagram
    participant UI as Interfaz de menú
    participant OTA as ESP-IDF OTA

    UI->>UI: show_status("Arrancando <label>...", CYAN)
    UI->>UI: vTaskDelay 500ms
    UI->>OTA: esp_partition_find_first(label)
    OTA-->>UI: manejador de partición o NULL
    alt partición encontrada
        UI->>OTA: esp_ota_set_boot_partition(part)
        UI->>UI: esp_restart()
    else no encontrada
        UI->>UI: show_status("<label> no encontrado!", RED)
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
    UI->>UI: fseek → obtener el tamaño del archivo
    UI->>UI: validar que el tamaño ≤ tamaño de la partición
    UI->>UI: draw_flashing_screen()
    UI->>OTA: esp_ota_begin(target_part, fw_size, &handle)
    loop Leer bloques de 1 KB hasta EOF
        UI->>SD: fread(buf, 1024)
        UI->>OTA: esp_ota_write(handle, buf, len)
        UI->>UI: draw_progress(percent)
    end
    UI->>OTA: esp_ota_end(handle)
    UI->>OTA: esp_ota_set_boot_partition(target_part)
    UI->>SD: renombrar esp3dfw.bin → esp3dfw.ok
    UI->>SD: sdcard_unmount()
    UI->>UI: draw_result(success, "¡Éxito! Reiniciando...")
    alt éxito
        UI->>UI: esp_restart()
    else fallo
        UI->>SD: renombrar esp3dfw.bin → esp3dfw.bad
        UI->>UI: probe_sd_files() + draw_menu()
    end
```

### Acción de grabación de recursos SD (`action_sd_update_res`)

Sigue el mismo patrón que la grabación del firmware, pero apunta a la partición DATA `ui_resources` usando directamente `esp_partition_erase_range()` + `esp_partition_write()` (sin manejador OTA). La cabecera binaria (magic `ESP3` + cadena de variante de 12 caracteres) se lee y se registra antes de la grabación para permitir la detección temprana de discrepancias de variante (tipo de firmware o transporte incorrecto).

---

## Funciones de renderizado de la pantalla

Todas las llamadas de dibujo pasan por la API GFX definida en [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md).

### Constantes de diseño

| Constante | Valor | Descripción |
|----------|-------|-------------|
| `SCREEN_WIDTH` | 320 | Ancho de la pantalla en modo vertical (píxeles) |
| `SCREEN_HEIGHT` | 480 | Alto de la pantalla en modo vertical (píxeles) |
| `FONT_WIDTH` | 11 | Píxeles por columna de carácter |
| `FONT_HEIGHT` | 21 | Píxeles por fila de carácter |
| `MENU_START_Y` | 111 | Coordenaada Y del primer elemento del menú |
| `MENU_ITEM_H` | 40 | Altura de cada fila de elemento del menú |
| `MENU_PAD_X` | 20 | Relleno horizontal para los elementos del menú |
| `BTN_CIRCLE_R` | 27 | Radio del círculo del botón virtual |
| `STATUS_Y` | `SCREEN_HEIGHT - 33 - BTN_HINT_H` | Coordenada Y del mensaje del pie de página |
| `BTN_HINT_BASE_Y` | `SCREEN_HEIGHT - BTN_HINT_H` | Borde superior de la barra de pistas de botones |

> Las constantes de diseño se escalan ×4/3 con respecto a la referencia de 240×320 (`pibot_pendant_v1_0`) para ajustarse a la pantalla de 320×480 y a la fuente 11×21 proporcionalmente mayor.

### Referencia de funciones de la interfaz de usuario

| Función | Descripción |
|----------|-------------|
| `draw_header()` | Limpia la pantalla, doble borde, título, línea separadora |
| `draw_menu()` | Redibujado completo del menú: cabecera + partición activa + indicadores de SD + todos los elementos + pie de página + pistas de botones |
| `draw_menu_item(index)` | Redibuja un único elemento del menú con o sin resaltado de selección |
| `draw_sd_indicators()` | Muestra las insignias `FW` (verde) y/o `RES` (cian) si se detectan archivos en la SD |
| `draw_footer_zone()` | Mensaje de estado, o "Apague la alimentación para cancelar" si no hay ningún mensaje pendiente |
| `draw_flashing_screen()` | Superposición de pantalla completa de grabación en curso con la advertencia "¡NO apague la alimentación!" |
| `draw_progress(percent)` | Barra de progreso con contorno + texto del porcentaje |
| `draw_result(success, msg)` | Mensaje de resultado: éxito en verde o fallo en rojo |
| `draw_button_hints()` | Línea separadora horizontal + tres iconos circulares con ↑ ↓ ✓ |
| `draw_button_hint_pressed(btn)` | Redibuja un botón en violeta para la respuesta visual de pulsación táctil |
| `draw_circle(cx,cy,r,color)` | Algoritmo de círculo del punto medio, solo contorno |
| `draw_up_arrow(cx,cy,color)` | Icono de flecha hacia arriba centrado en (cx, cy), se ajusta dentro de r=27 |
| `draw_down_arrow(cx,cy,color)` | Icono de flecha hacia abajo centrado en (cx, cy), se ajusta dentro de r=27 |
| `draw_check_mark(cx,cy,color)` | Icono de marca de verificación centrado en (cx, cy), trazos de 4 px de grosor |

### Paleta de colores

| Constante | Valor RGB565 | Se usa para |
|----------|-------------|---------|
| `MENU_HIGHLIGHT` | Azul oscuro | Caja de resaltado de selección |
| `MENU_HIGHLIGHT_TXT` | Azul brillante | Texto del elemento seleccionado |
| `BTN_NAV_COLOR` | Azul | Iconos de los botones Arriba/Abajo |
| `BTN_OK_COLOR` | Verde | Icono del botón OK/Seleccionar |
| `BTN_PRESSED_COLOR` | Violeta | Respuesta de pulsación táctil |

---

## Sistema de instantáneas (opcional)

Cuando se compila con `-DENABLE_SNAPSHOT`, pulsar **GPIO0** (botón BOOT en las placas breakout de evaluación) activa una captura completa de la pantalla que se guarda en la tarjeta SD como archivo de píxeles sin procesar.

```mermaid
flowchart TD
    GPIO0["GPIO0 LOW detectado en snapshot_check"]
    DEBOUNCE["Recomprobación del antirrebote de 50 ms"]
    MOUNT["sdcard_mount()"]
    NEXT["snap_find_next_number()\n→ primer snap###.raw libre"]
    BEGIN["gfx_snapshot_begin('/sdcard/snap###.raw')"]
    HEADER["Escribir cabecera de ancho + alto\n(2 × uint32 LE = 8 bytes)"]
    PREFILL["Precargar el área de píxeles con ceros"]
    REDRAW{¿Grabación en\nprogreso?}
    FLASH["draw_flashing_screen()\ndraw_progress(last_percent)"]
    MENU["draw_menu()\nshow_status(si lo hay)"]
    END["gfx_snapshot_end() - fclose"]
    INCR["s_snapshot_count++"]
    RELEASE["Esperar GPIO0 HIGH + antirrebote de 50 ms"]

    GPIO0 --> DEBOUNCE --> MOUNT --> NEXT --> BEGIN
    BEGIN --> HEADER --> PREFILL --> REDRAW
    REDRAW -- sí --> FLASH --> END
    REDRAW -- No --> MENU --> END
    END --> INCR --> RELEASE
```

Los archivos de instantáneas se llaman `snap000.raw` hasta `snap999.raw`. `snap_find_next_number()` escanea los archivos existentes en la tarjeta SD para encontrar el primer índice sin usar. El formato raw (cabecera `uint32` LE con el ancho y la altura seguida de los datos de píxeles RGB565, orden por filas) se puede convertir a PNG con la herramienta del host en [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md).

---

## Registro (`factory_log.h`)

El módulo utiliza un esquema de registro de dos niveles, totalmente independiente del sistema `esp3d_log` del firmware principal (consulte [`factory_logging`](factory_logging.md)):

```mermaid
graph LR
    FLAG{ENABLE_FACTORY_DEBUG_LOG\nen CMakeLists.txt}
    FLAG -- OFF --> PROD["FACTORY_LOG_LEVEL = 0\nFACTORY_LOGD → no-op\nsdkconfig.prod_log aplicado\n(silencia los mensajes de arranque de ESP-IDF)"]
    FLAG -- ON  --> DEV["FACTORY_LOG_LEVEL = 1\nFACTORY_LOGD → ESP_LOGI\nsolo sdkconfig base"]
    BOTH["factory_log_silence_sd_stack()\nllamada al inicio de app_main\n→ silencia las etiquetas sdmmc / fatfs / sdspi\nen tiempo de ejecución (ambos modos)"]
    PROD --> BOTH
    DEV  --> BOTH
```

| Macro / Función | Comportamiento |
|-----------------|----------|
| `FACTORY_LOGD(tag, fmt, ...)` | → `ESP_LOGI` cuando `FACTORY_LOG_LEVEL=1`, sin efecto en caso contrario |
| `ESP_LOGW` / `ESP_LOGE` | Siempre activo, independientemente del nivel de registro |
| `factory_log_silence_sd_stack()` | Llama a `esp_log_level_set(ESP_LOG_NONE)` para 8 etiquetas de controlador SD/FAT en tiempo de ejecución |

El silenciador de la pila SD se invoca como la primera instrucción de `app_main` para evitar que el ruido interno del controlador SD contamine el monitor serie incluso en compilaciones de depuración.

---

## Resumen de la configuración de hardware

| Peripheral | Interfaz | Notas |
|------------|-----------|-------|
| Pantalla ST7796 | SPI (`TFT_HOST`) | 320×480 vertical, RGB565, transferencias SPI por fragmentos con DMA |
| DC de la pantalla | GPIO `TFT_DC` | Selección de datos/comando |
| RST de la pantalla | GPIO `TFT_RST` | Activo en bajo, pulso de 10 ms y después 120 ms en reposo |
| CS de la pantalla | GPIO `TFT_CS` | Selección de chip SPI |
| Retroiluminación de la pantalla | GPIO `TFT_LED` | Activo en alto; apagada durante `st7796_init`, encendida después de `gfx_init` |
| Táctil GT911 | I2C (`TOUCH_I2C_PORT_IDX`) | SDA = `TOUCH_I2C_SDA_PIN`, SCL = `TOUCH_I2C_SCL_PIN` |
| RST del GT911 | GPIO `TOUCH_RST_PIN` | Reinicio del controlador táctil |
| INT del GT911 | GPIO `TOUCH_IRQ_PIN` | Línea de interrupción (sondeada en la app de fábrica, sin ISR) |
| Botones físicos | `GPIO_NUM_NC` | No poblados — `buttons_init` omite la configuración de GPIO, `button_wait_press` devuelve `BTN_NONE` |
| Codificador rotatorio | `GPIO_NUM_NC` | No poblado — `encoder_init` sale de forma anticipada, `encoder_read` devuelve `0` |
| Zumbador | `GPIO_NUM_NC` | No poblado — `buzzer_beep_short` no tiene efecto |
| Disparador de instantánea | GPIO0 | Solo cuando `ENABLE_SNAPSHOT` está compilado |
| Tarjeta SD | SPI o SDIO | Mediante `sdcard_mount()` / `sdcard_unmount()` |

---

## Convenciones de archivos de la tarjeta SD

| Ruta | Propósito | Tras el éxito | Tras el fallo |
|------|---------|---------------|---------------|
| `/sdcard/esp3dfw.bin` | Imagen de firmware para grabar | Renombrado → `esp3dfw.ok` | Renombrado → `esp3dfw.bad` |
| `/sdcard/esp3dfw.ok` | Registro de la última grabación de firmware correcta | — | — |
| `/sdcard/esp3dfw.bad` | Registro del último intento de grabación de firmware fallido | — | — |
| `/sdcard/ui_resources.bin` | Imagen de recursos de la interfaz para grabar | Renombrado → `ui_resources.ok` | Renombrado → `ui_resources.bad` |
| `/sdcard/ui_resources.ok` | Registro de la última grabación de recursos correcta | — | — |
| `/sdcard/ui_resources.bad` | Registro del último intento de grabación de recursos fallido | — | — |
| `/sdcard/snap###.raw` | Instantáneas de pantalla (opcional, `ENABLE_SNAPSHOT`) | — | — |

`probe_sd_files()` monta la tarjeta SD, comprueba la presencia de `esp3dfw.bin` y `ui_resources.bin` y después la desmonta. Se llama al inicio y de nuevo tras cualquier grabación fallida para actualizar las insignias indicadoras `FW`/`RES` de la cabecera del menú.

---

## Comparación con las apps de fábrica de otras placas

Este módulo es arquitectónicamente idéntico a la app de fábrica de referencia [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md). Las diferencias específicas de cada placa se limitan a:

| Aspecto | ESP32S3-BZM-TFT35-GT911 | pibot_pendant_v1_0 |
|--------|-------------------------|---------------------|
| Controlador de pantalla | ST7796 SPI | ILI9341 SPI |
| Resolución de pantalla | 320 × 480 | 240 × 320 |
| Controlador táctil | GT911 (I2C, capacitivo) | XPT2046 (SPI, resistivo) |
| Botones físicos | Ninguno (`GPIO_NUM_NC`) | 3× GPIO (poblados) |
| Codificador rotatorio | Ninguno (`GPIO_NUM_NC`) | Codificador PCNT en cuadratura (poblado) |
| Zumbador | Ninguno (`GPIO_NUM_NC`) | Zumbador PWM en GPIO (poblado) |
| Punto de enganche del bootloader | No se usa (entrada solo por software) | `is_button_pressed` al arrancar |
| Dimensiones de la fuente | 11 × 21 px (escala ×4/3) | 8 × 16 px (referencia) |
| Escala del diseño de la interfaz | ×4/3 respecto a la referencia | Referencia |
| Bootloader personalizado | No está presente | [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) |

---

## Documentación relacionada

- [`esp32s3_bzm_tft35_gt911_factory_app`](esp32s3_bzm_tft35_gt911_factory_app.md) — Módulo principal: app de fábrica completa, todos los módulos hermanos, scripts de compilación
- [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) — API GFX y controlador SPI del ST7796
- [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) — Táctil GT911, botones (sin efecto), codificador (sin efecto), zumbador (sin efecto)
- [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) — Montaje/desmontaje de la tarjeta SD
- [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) — Herramientas de grabación para el host y conversor raw→PNG
- [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) — Paquete de soporte de la placa (BSP) que utiliza el firmware principal
- [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) — Implementación de referencia de la que deriva este módulo
- [`factory_logging`](factory_logging.md) — Convenciones de registro compartidas por las apps de fábrica
- [`factory_update_actions_otadata`](factory_update_actions_otadata.md) — Diseño de copia de seguridad/restauración de datos OTA compartido entre placas
- [`factory_update_actions_sd_flash`](factory_update_actions_sd_flash.md) — Patrones de grabación de firmware y de recursos basados en SD
