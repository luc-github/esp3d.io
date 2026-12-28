---
title: "factory_snapshot"
---

# factory_snapshot

## Introducción

El módulo `factory_snapshot` proporciona una **herramienta de depuración para desarrolladores** integrada en la aplicación de recuperación de fábrica. Cuando la marca de compilación `ENABLE_SNAPSHOT` está activada, pulsar el **botón BOOT (GPIO0)** en cualquier momento de la sesión de recuperación captura una captura de pantalla a resolución completa de la pantalla actual y la guarda como un archivo RGB565 sin procesar en la tarjeta SD.

El mecanismo es transparente para el resto de la aplicación de fábrica: se engancha a la capa GFX existente en lugar de leer el búfer de fotogramas directamente. Cuando se dispara una captura, el módulo realiza un **redibujado completo de la pantalla**: todas las llamadas de dibujo `gfx_*` pintan simultáneamente la pantalla y escriben los píxeles en el archivo de captura abierto. Esto garantiza una imagen perfecta a nivel de píxel y sin huecos, sin necesidad de un segundo búfer de fotogramas ni de una capacidad de lectura DMA.

El módulo es exclusivamente una herramienta de fábrica / desarrollo. No existe en el firmware principal y se excluye de los binarios de fábrica de producción dejando `ENABLE_SNAPSHOT` sin definir.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph factory_app["App de fábrica (main.c - por placa)"]
        A[app_main] --> B[bucle principal]
        B -->|"#ifdef ENABLE_SNAPSHOT"| SC[snapshot_check]
        B --> ACT[execute_selected_action]
        ACT -->|durante la grabación| SC2[snapshot_check\nse llama después de cada %]
    end

    subgraph snapshot_module["Módulo factory_snapshot"]
        SC --> SC_POLL{¿GPIO0 a nivel bajo?}
        SC_POLL -->|No| SC_RET[retornar inmediatamente]
        SC_POLL -->|Sí - antirrebote de 50 ms| ST[snapshot_take]
        ST --> SN[snap_find_next_number\n1st call only]
        SN -->|probe snap000..999.raw| SD1[(tarjeta SD)]
        ST --> GB[gfx_snapshot_begin\nopen file + write header]
        GB --> RD{s_snap_in_flash?}
        RD -->|No| DM[draw_menu]
        RD -->|Sí| DF[draw_flashing_screen\n+ draw_progress]
        DM & DF --> GE[gfx_snapshot_end\nclose file]
        GE --> INC[s_snapshot_count++]
        ST -->|esperar a que se suelte| SC_RET
    end

    subgraph gfx_layer["factory_graphics - gfx.c"]
        GB --> GFX_FILE[(snap_file\nFILE*)]
        GE --> GFX_FILE
        DRAW_PRIM[gfx_hline / gfx_fill_rect\ngfx_draw_string ...] --> SNAP_WRITE[snap_write\nseek + escritura RGB565\npor tramo]
        SNAP_WRITE --> GFX_FILE
    end

    DM & DF --> DRAW_PRIM
    GFX_FILE --> SD1
```

El módulo se sitúa íntegramente dentro de la tarea principal de la aplicación de fábrica (no hay una tarea FreeRTOS separada). `snapshot_check` es una **consulta no bloqueante** en el bucle principal: si GPIO0 no está activado, retorna en un puñado de instrucciones. Solo una pulsación real del botón se serializa a lo largo de la ruta completa de captura.

---

## Ubicación del módulo en el árbol de la aplicación de fábrica

El módulo `factory_snapshot` es un submódulo hoja de `factory_core` (placas ESP32) y `factory_app_core` (placas ESP32-S3). Ambos grupos son hijos del módulo de nivel superior [Factory Application & Bootloader](factory_app_entry.md).

```mermaid
graph TD
    FAB["Factory_Application_&_Bootloader"]
    FAB --> FA[factory_app\nESP32 boards]
    FAB --> FAC[factory_app_core\nESP32-S3 boards]

    FA --> FC[factory_core]
    FC --> FS["factory_snapshot - este módulo"]
    FC --> FMS[factory_menu_system]
    FC --> FUA[factory_update_actions]
    FC --> FVF[factory_visual_feedback]
    FC --> FID[factory_input_dispatch]

    FAC --> FS2["factory_app_core_factory_snapshot - este módulo"]
    FAC --> FUA2[factory_app_core_factory_update_actions]
    FAC --> FVF2[factory_app_core_factory_visual_feedback]

    FA --> FSD[factory_sdcard]
    FA --> FL[factory_logging]
```

> El módulo es lógicamente idéntico en ambos árboles; la única diferencia es el `main.c` de la placa que contiene la implementación.

---

## Componentes principales

Las tres funciones están definidas como `static` dentro del `main.c` específico de cada placa y **solo se compilan cuando `ENABLE_SNAPSHOT` está definido**.

### Variables de estado estáticas

| Variable | Tipo | Valor inicial | Propósito |
|---|---|---|---|
| `s_snapshot_count` | `int` | `0` | Contador de archivos en curso; `0` activa la inicialización diferida mediante `snap_find_next_number` |
| `s_snap_in_flash` | `bool` | `false` | Se establece en `true` mediante acciones de grabación mientras hay una escritura de firmware en curso |
| `s_flash_last_percent` | `int` | `0` | Último porcentaje de progreso pasado a `draw_progress()` |

---

### `snap_find_next_number()`

```c
static int snap_find_next_number(void)
```

Escanea `snap000.raw` hasta `snap999.raw` en la tarjeta SD y devuelve el primer número cuyo archivo **no** exista. Se llama exactamente **una vez**, en la primera invocación de `snapshot_take()` durante una sesión (`s_snapshot_count == 0`), de modo que las instantáneas repetidas dentro de la misma sesión de recuperación se numeren de forma consecutiva sin volver a escanear la tarjeta en cada pulsación.

| Comportamiento | Detalle |
|---|---|
| Archivos máx. | 999 (`snap000.raw` … `snap998.raw`; se detiene en 999) |
| Estado de la SD | La SD ya debe estar montada por el llamante |
| Coste | `fopen/fclose` secuencial por ranura hasta encontrar un hueco |

---

### `snapshot_take()`

```c
static void snapshot_take(void)
```

Orquesta una única captura de pantalla completa. La secuencia es:

1. Montar la tarjeta SD (`sdcard_mount`). Abortar en silencio si falla.
2. En la primera llamada, determinar el número de archivo inicial mediante `snap_find_next_number()`.
3. Construir la ruta `"/sdcard/snap%03d.raw"` y llamar a `gfx_snapshot_begin(path)`.
   - La capa GFX abre el archivo, escribe una cabecera de 8 bytes (`width` + `height` como `uint32_t` en little-endian) y rellena con ceros el resto del archivo.
4. **Redibujo según el contexto** mediante la bandera `s_snap_in_flash`:
   - `false` → llamar a `draw_menu()` (y volver a aplicar cualquier mensaje de estado activo).
   - `true`  → llamar a `draw_flashing_screen()` + `draw_progress(s_flash_last_percent)`.

   Durante el redibujo, cada primitiva `gfx_*` también llama a `snap_write()` dentro de la capa GFX, que se sitúa en el desplazamiento de píxel correcto y escribe los datos RGB565.
5. Llamar a `gfx_snapshot_end()` para cerrar el archivo.
6. Incrementar `s_snapshot_count`.

---

### `snapshot_check()`

```c
static void snapshot_check(void)
```

Sondeo GPIO ligero y no bloqueante. Se llama desde:
- El **bucle principal** una vez por iteración.
- Dentro de `action_sd_update()` y `action_sd_update_res()` tras cada actualización de progreso del 1 %.

```mermaid
flowchart TD
    A[snapshot_check] --> B{gpio_get_level\nGPIO_NUM_0 == 0?}
    B -- No --> Z[return]
    B -- Sí --> C[vTaskDelay 50 ms\nantirrebote]
    C --> D{¿Sigue en bajo?}
    D -- No --> Z
    D -- Sí --> E[snapshot_take]
    E --> F{espera: gpio_level != 0}
    F -- sondeo 20 ms --> F
    F --> G[vTaskDelay 50 ms\ndebounce release]
    G --> Z
```

La doble comprobación tras la primera espera de 50 ms evita capturas espurias debidas al ruido eléctrico. La espera de liberación garantiza que una sola pulsación física no active varias capturas.

---

## Integración con GFX — Renderizado de doble escritura

El sistema de instantáneas **no** vuelve a leer el búfer de fotogramas. En cambio, aprovecha la ruta de escritura por tramo (`snap_write`) de la capa GFX de fábrica para interceptar cada píxel en el momento en que se envía a la pantalla. Consulte [factory_graphics](factory_graphics.md) para ver la documentación completa de la capa GFX.

```mermaid
sequenceDiagram
    participant MT as snapshot_take()
    participant GFX as gfx.c
    participant LCD as Driver LCD
    participant SD as Tarjeta SD

    MT->>GFX: gfx_snapshot_begin("/sdcard/snap002.raw")
    GFX->>SD: fopen, escribir cabecera de 8B, rellenar el cuerpo con ceros
    Note over GFX: s_snap_file != NULL

    MT->>GFX: draw_menu() o draw_flashing_screen + draw_progress

    loop Cada llamada a gfx_hline / gfx_fill_rect / gfx_draw_string
        GFX->>LCD: SPI / RGB escriben píxeles en la pantalla
        GFX->>GFX: snap_write(x0, y0, x1, y1, data)
        GFX->>SD: fseek al desplazamiento del píxel, fwrite RGB565
    end

    MT->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    Note over GFX: s_snap_file = NULL
```

### Detalle de `snap_write()`

`snap_write` se llama con un rango rectangular `(x0, y0, x1, y1)` y un puntero a datos RGB565 con los bytes intercambiados (el mismo búfer enviado al controlador SPI). Realiza lo siguiente:

1. Itera sobre cada fila del rango.
2. Se posiciona en `SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2` — una escritura de acceso aleatorio.
3. Deshace el intercambio de bytes de cada píxel (`native = (sw >> 8) | (sw << 8)`) antes de escribir, lo que produce **RGB565 nativo little-endian** en el archivo.

El enfoque de posicionamiento de acceso aleatorio hace que el dibujo parcial o fuera de orden (p. ej., un texto superpuesto dibujado después del fondo) produzca una imagen compuesta correcta en el archivo, que coincide exactamente con lo visible en la pantalla en el momento de la captura.

---

## Formato del archivo sin procesar

```
Offset   Size     Type          Description
-------  -------  ------------  -------------------------------------------
0x0000       4    uint32_t LE   Screen width  in pixels  (e.g. 320)
0x0004       4    uint32_t LE   Screen height in pixels  (e.g. 480)
0x0008   W*H*2    uint16_t[]    RGB565 pixels, row-major, left-to-right,
                                top-to-bottom, native little-endian
```

El tamaño total del archivo = `8 + width × height × 2` bytes.

Los archivos se llaman `snap000.raw`, `snap001.raw`, … `snap999.raw` en el directorio raíz de la SD (`/sdcard/`).

### Ejemplo — pantalla de 320 × 240

| Campo | Bytes | Valor (hex) |
|---|---|---|
| width  | 4 | `40 01 00 00` (320 LE) |
| height | 4 | `F0 00 00 00` (240 LE) |
| pixel[0,0] | 2 | RGB565, p. ej. `00 F8` = rojo puro |
| … | … | … |
| pixel[319,239] | 2 | último píxel |
| **Total** | **153 608 B** | `8 + 320×240×2` |

---

## Convertir instantáneas a PNG

El archivo `Factory/tools/raw2png/snap2png.py` de cada placa convierte uno o más archivos `.raw` a PNG:

```bash
# Convert one file (output: snap000.png in same directory)
python snap2png.py snap000.raw

# Convert multiple files at once
python snap2png.py snap000.raw snap001.raw

# Specify a custom output path
python snap2png.py snap000.raw -o my_capture.png
```

El script lee la cabecera de 8 bytes, decodifica RGB565 → RGB888 píxel a píxel y guarda el resultado mediante Pillow:

```python
pixel = struct.unpack_from('<H', pixel_data, offset)[0]
r = ((pixel >> 11) & 0x1F) << 3
g = ((pixel >>  5) & 0x3F) << 2
b = ( pixel        & 0x1F) << 3
```

---

## Configuración en tiempo de compilación

Todo el módulo, incluida la configuración de GPIO, está envuelto en `#ifdef ENABLE_SNAPSHOT`. Cuando la bandera **no** está definida, el binario de fábrica no cambia: no se configura ningún GPIO, no se accede a la SD y el bucle principal se ejecuta sin el sondeo de instantáneas.

```cmake
# Enable in the board's Factory/CMakeLists.txt:
target_compile_definitions(${COMPONENT_TARGET} PRIVATE ENABLE_SNAPSHOT)
```

**Configuración de GPIO0** (solo se aplica cuando `ENABLE_SNAPSHOT` está activo, dentro de `app_main`):

```c
gpio_config_t snap_btn_cfg = {
    .pin_bit_mask  = (1ULL << GPIO_NUM_0),
    .mode          = GPIO_MODE_INPUT,
    .pull_up_en    = GPIO_PULLUP_ENABLE,
    .pull_down_en  = GPIO_PULLDOWN_DISABLE,
    .intr_type     = GPIO_INTR_DISABLE,
};
gpio_config(&snap_btn_cfg);
```

GPIO0 es el botón BOOT estándar de ESP32 / ESP32-S3, disponible en todas las placas compatibles. El botón es activo bajo: pulsado = nivel 0.

---

## Flujo de datos — sesión completa de instantáneas

```mermaid
sequenceDiagram
    participant User as Desarrollador
    participant GPIO as GPIO0
    participant ML as main-loop
    participant SC as snapshot_check
    participant ST as snapshot_take
    participant SN as snap_find_next_number
    participant GFX as capa gfx
    participant SD as tarjeta SD

    loop en cada iteración del main-loop
        ML->>SC: snapshot_check()
        SC->>GPIO: gpio_get_level(GPIO_NUM_0)
        GPIO-->>SC: 1 no pulsado
        SC-->>ML: return
    end

    User->>GPIO: pulse el botón BOOT

    ML->>SC: snapshot_check()
    SC->>GPIO: gpio_get_level devuelve 0
    SC->>SC: vTaskDelay 50 ms antirrebote
    SC->>GPIO: gpio_get_level sigue en 0, confirmado
    SC->>ST: snapshot_take()

    alt Primera captura de esta sesión
        ST->>SD: sdcard_mount()
        ST->>SN: snap_find_next_number()
        SN->>SD: probar snap000.raw hasta snapN.raw
        SD-->>SN: primer hueco en el índice N
        SN-->>ST: N e.g. 3
    end

    ST->>GFX: gfx_snapshot_begin /sdcard/snap003.raw
    GFX->>SD: abrir el archivo, escribir una cabecera de 8 bytes, rellenar el cuerpo con ceros

    ST->>GFX: draw_menu() o draw_flashing_screen + draw_progress
    Note over GFX,SD: cada primitivo llama a snap_write en la SD

    ST->>GFX: gfx_snapshot_end()
    GFX->>SD: fclose
    ST->>ST: s_snapshot_count++ ahora es 4

    SC->>GPIO: consultar hasta que se suelte cada 20 ms
    SC->>SC: vTaskDelay 50 ms antirrebote de liberación
    SC-->>ML: return
```

---

## Interacción con las operaciones de grabación

Durante `action_sd_update()` y `action_sd_update_res()`, se llama a `snapshot_check()` después de cada actualización de progreso del 1 %. Para garantizar que la instantánea capture el estado correcto en pantalla (la barra de progreso en lugar del menú), dos indicadores estáticos coordinan el contexto de renderizado:

```mermaid
stateDiagram-v2
    [*] --> MenuContext : arranque / menú mostrado
    MenuContext --> FlashContext : action_sd_update comienza\ns_snap_in_flash = true
    FlashContext --> MenuContext : grabación completa / fallida\ns_snap_in_flash = false
    MenuContext --> Capturing : GPIO0 presionado
    FlashContext --> Capturing : GPIO0 presionado
    Capturing --> MenuContext : captura finalizada (era el menú)
    Capturing --> FlashContext : captura finalizada (era la grabación)

    state Capturing {
        [*] --> Redraw
        Redraw : draw_menu()\nor draw_flashing_screen()\n+ draw_progress(last_percent)
    }
```

`s_flash_last_percent` se actualiza cada vez que se llama a `draw_progress()` durante una operación de grabación, por lo que una instantánea capturada a mitad de la grabación muestra el porcentaje de progreso correcto en ese instante.

---

## Matriz de compatibilidad con placas

| Placa | Instantánea compatible | Controlador de pantalla | Botón BOOT físico |
|---|:---:|---|:---:|
| `esp32_3248s035c` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32_3248s035r` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_4827s043c` | ✓ | ILI9485 RGB | ✓ GPIO0 |
| `esp32s3_8048_touch_lcd_7` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s043c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s050c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_8048s070c` | ✓ | ST7262 RGB | ✓ GPIO0 |
| `esp32s3_bzm_tft35_gt911` | ✓ | ST7796 SPI | ✓ GPIO0 |
| `esp32s3_hmi43v3` | ✓ | RM68120 i80 | ✓ GPIO0 |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ST7796 i80 | ✓ GPIO0 |
| `pibot_pendant_v1_0` | ✓ | ILI9341 SPI | ✓ GPIO0 |
| `esp32_2432s028r` | ✗ (sin ENABLE_SNAPSHOT) | ILI9341 SPI | ✓ GPIO0 |
| `ESP32_S3_WROOM_CAM` | ✗ | — | — |
| `fysetc_wifi_pro` | ✗ | — | — |

> Todas las placas con compatibilidad con instantáneas exponen GPIO0 como el botón BOOT estándar del ESP, con una resistencia de pull-up integrada en la placa.

---

## Estado de la instantánea del BSP (`esp3d_snapshot.h`)

El BSP `pibot_pendant_v1_0` define además `snapshot_state_t` en
`boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h`. Esta estructura pertenece al **firmware principal** (no a la aplicación de fábrica) y la utiliza la canalización de pantalla LVGL en esa placa:

```c
typedef struct {
    FILE*               file;
    volatile bool       error;
    uint32_t            expected_pixels;
    volatile uint32_t   captured_pixels;   // updated atomically
    SemaphoreHandle_t   mutex;
    volatile bool       initialized;
    volatile bool       ongoing;
} snapshot_state_t;
```

Esta estructura **no se utiliza** en el módulo de instantáneas de factory. El módulo factory emplea el enfoque más sencillo y de un solo hilo de `gfx.c` (`s_snap_file`).

---

## Dependencias

| Dependencia | Función |
|---|---|
| [factory_graphics](factory_graphics.md) | `gfx_snapshot_begin`, `gfx_snapshot_end`, `snap_write` — la capa GFX de doble escritura |
| [factory_sdcard](factory_sdcard.md) | `sdcard_mount` — acceso a la SD para la creación de archivos |
| [factory_visual_feedback](factory_visual_feedback.md) | `draw_flashing_screen`, `draw_progress` — se vuelven a dibujar durante las capturas de la grabación |
| [factory_menu_system](factory_menu_system.md) | `draw_menu` — se vuelve a dibujar durante las capturas del menú |
| [factory_logging](factory_logging.md) | `FACTORY_LOGD` — salida de diagnóstico |
| ESP-IDF `driver/gpio` | `gpio_config`, `gpio_get_level` — entrada del botón BOOT |
| ESP-IDF `freertos/task` | `vTaskDelay` — temporización antirrebote |

---

## Restricciones clave

- **Solo una tarea.** `snapshot_check` siempre se llama desde la tarea principal de la aplicación factory. No hay ISR, ni callback de DMA, ni sincronización de FreeRTOS necesaria.
- **Uso compartido de la tarjeta SD.** La tarjeta SD la utilizan tanto las acciones de grabación del firmware como el módulo de instantáneas. Ambos llaman a `sdcard_mount()` de forma independiente; la aplicación factory nunca mantiene la SD abierta entre operaciones.
- **Sin dependencia de LVGL.** La aplicación factory no utiliza LVGL. La capa GFX es una biblioteca de dibujo específica para este fin, sin búfer de fotogramas, que escribe directamente en la LCD a través del controlador SPI / i80 / RGB de la placa.
- **Uso de la pila.** `snapshot_take` utiliza un búfer de ruta de 40 bytes en la pila y ninguna asignación dinámica. `snap_find_next_number` utiliza un búfer de nombre de archivo de 40 bytes. Ambos están muy por debajo de la pila de tarea de 4 KB de la aplicación factory.
- **Máximo 1000 instantáneas** por tarjeta SD (`snap000.raw` … `snap999.raw`). Cuando `snap_find_next_number` alcanza 999, deja de buscar y devuelve 999, lo que sobrescribirá `snap999.raw` en las capturas posteriores.


## Documentos de diseño (repositorio)

- [Sistema de instantáneas](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md)
