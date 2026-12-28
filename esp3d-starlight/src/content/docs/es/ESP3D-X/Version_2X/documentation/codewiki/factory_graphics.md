---
title: "Módulo Factory Graphics"
---

# Módulo Factory Graphics

El módulo `factory_graphics` es una biblioteca de gráficos 2D mínima y autocontenida que se utiliza exclusivamente en la **Factory Application**. Proporciona primitivas de dibujo sin procesar a nivel de píxel que escriben directamente en el controlador LCD —evitando por completo LVGL y el stack de interfaz del firmware principal—, por lo que resulta adecuada para pruebas de fábrica previas al arranque, interfaces de grabación de firmware y captura de instantáneas durante la verificación de producción.

Cada placa compatible tiene su propia copia de `gfx.c` que adapta la API pública unificada al controlador LCD y al tamaño de fuente específicos de la placa. El contrato de la API es idéntico en todas las variantes.

> **Módulos relacionados:**
> - [factory_app.md](factory_app.md) — entrada y orquestación de la Factory Application principal
> - [factory_lcd_drivers.md](factory_lcd_drivers.md) — funciones de volcado del controlador LCD específicas de cada placa, que `gfx.c` encapsula
> - [factory_core.md](factory_core.md) — capa de interfaz que llama a los auxiliares `draw_*`, que delegan en este módulo
> - [factory_tools.md](factory_app.md) — herramienta `snap2png.py` que convierte archivos de instantáneas sin procesar en imágenes PNG

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Aplicación de fábrica"
        MAIN["factory_core<br/>(main.c)<br/>draw_header / draw_menu<br/>draw_progress / ..."]
    end

    subgraph "factory_graphics (gfx.c)"
        API["API pública<br/>gfx_init · gfx_clear<br/>gfx_draw_char · gfx_draw_string<br/>gfx_hline · gfx_vline<br/>gfx_rect · gfx_fill_rect"]
        FLUSH["Envoltura de gfx_flush()<br/>(interna)"]
        SNAP["Subsistema de instantáneas<br/>gfx_snapshot_begin/end<br/>gfx_snapshot_is_capturing<br/>snap_write() (interna)"]
        LINEBUF["line_buf[SCREEN_WIDTH] estático<br/>uint16_t - sin asignación en el heap"]
    end

    subgraph "factory_lcd_drivers"
        ST7796["st7796_flush()<br/>(SPI)"]
        ILI9341["ili9341_flush()<br/>(SPI)"]
        ILI9485["ili9485_flush()<br/>(RGB)"]
        ST7262["st7262_flush()<br/>(RGB paralelo)"]
        RM68120["rm68120_flush()<br/>(I80)"]
        ST7796I80["st7796_i80_flush()<br/>(I80)"]
    end

    subgraph "Fonts (en tiempo de compilación, por placa)"
        F8["font8x16<br/>(placas de 480x272)"]
        F11["font11x21<br/>(placas de 320x480)"]
        F12["font12x24<br/>(placas de 800x480)"]
    end

    subgraph "Salida de instantánea"
        RAWFILE["Archivo .snap sin procesar<br/>en la tarjeta SD<br/>(RGB565, orden por filas)"]
        SNAP2PNG["snap2png.py<br/>(factory_tools)"]
        PNG["Imagen de vista previa PNG"]
    end

    MAIN -->|llamadas| API
    API --> FLUSH
    API --> LINEBUF
    FLUSH -->|específico de placa| ST7796
    FLUSH -->|específico de placa| ILI9341
    FLUSH -->|específico de placa| ILI9485
    FLUSH -->|específico de la placa| ST7262
    FLUSH -->|específico de la placa| RM68120
    FLUSH -->|específico de la placa| ST7796I80
    FLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    SNAP --> RAWFILE
    RAWFILE --> SNAP2PNG --> PNG
    API -->|búsqueda de glifo| F8
    API -->|búsqueda de glifo| F11
    API -->|búsqueda de glifo| F12
```

---

## Matriz de variantes de placa

Cada placa tiene su propio `gfx.c` en `boards/<board>/Factory/main/`. La implementación es idéntica en estructura; solo difieren la cabecera del controlador LCD incluido y la cabecera de la fuente.

| Placa | Controlador LCD (función flush) | Bus | Fuente | Tamaño de pantalla |
|---|---|---|---|---|
| `esp32_3248s035c` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32_3248s035r` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_4827s043c` | `ili9485_flush()` | RGB | `font8x16` | 480 x 272 |
| `esp32s3_8048_touch_lcd_7` | `st7262_flush()` | RGB paralelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s043c` | `st7262_flush()` | RGB paralelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s050c` | `st7262_flush()` | RGB paralelo | `font12x24` | 800 x 480 |
| `esp32s3_8048s070c` | `st7262_flush()` | RGB paralelo | `font12x24` | 800 x 480 |
| `esp32s3_bzm_tft35_gt911` | `st7796_flush()` | SPI | `font11x21` | 320 x 480 |
| `esp32s3_hmi43v3` | `rm68120_flush()` | I80 | específico de la placa | específico de la placa |
| `esp32s3_zx3d50ce02s_usrc_4832` | `st7796_i80_flush()` | I80 | específico de la placa | específico de la placa |
| `pibot_pendant_v1_0` | `ili9341_flush()` | SPI | específico de la placa | 240 x 320 |

> **Nota:** `SCREEN_WIDTH` y `SCREEN_HEIGHT` se definen en el `hw_config.h` local de la placa. `gfx.c` nunca fija de forma directa las dimensiones de la pantalla: todas las referencias de tamaño pasan por estas macros.

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph "Por placa  boards/board/Factory/main/"
        GFX["gfx.c / gfx.h"]
        LCD["Controlador LCD .c/.h<br/>(st7796 / ili9341 / st7262 / ...)"]
        FONT["Fuente de mapa de bits .c/.h<br/>(font11x21 / font8x16 / font12x24)"]
        HW["hw_config.h<br/>SCREEN_WIDTH / SCREEN_HEIGHT<br/>FONT_WIDTH / FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
        MAIN_C["main.c<br/>(factory_core)"]
    end

    GFX -->|incluye| LCD
    GFX -->|incluye| FONT
    GFX -->|incluye| HW
    MAIN_C -->|"llama a gfx_*()"| GFX
    LCD -->|"Transferencia SPI / RGB / I80"| DISPLAY["LCD físico"]
```

---

## Referencia de la API pública

Todas las funciones que se indican a continuación están declaradas en `gfx.h` y tienen firmas idénticas en todas las variantes de placa.

### Inicialización

#### `void gfx_init(void)`

Inicializa el subsistema de gráficos. Actualmente es un marcador de posición sin operación (no-op): la captura de instantáneas se abre bajo demanda mediante `gfx_snapshot_begin()`. Debe llamarse una vez antes que cualquier otra función `gfx_*`.

---

### Dibujo de primitivas

Todos los colores son **RGB565** de 16 bits en el orden de bytes del anfitrión (nativo). El módulo se encarga internamente del intercambio de bytes para las pantallas SPI antes de enviarlos al hardware.

#### `void gfx_clear(uint16_t color)`

Rellena toda la pantalla con un color sólido. Utiliza el búfer estático `line_buf` y envía una fila cada vez para evitar asignaciones grandes en la pila.

| Parámetro | Descripción |
|---|---|
| `color` | Color de relleno RGB565 (orden de bytes del anfitrión) |

---

#### `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)`

Dibuja un único carácter ASCII (0x20-0x7E) en la posición de píxel `(x, y)`. Los caracteres no imprimibles se sustituyen por `?`. El glifo se dibuja en un búfer temporal de la pila (`FONT_WIDTH x FONT_HEIGHT` píxeles) y después se envía en una sola llamada de escritura a la LCD.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Esquina superior izquierda de la celda del carácter, en píxeles |
| `c` | Carácter ASCII a dibujar |
| `fg` | Color de primer plano (tinta), RGB565 |
| `bg` | Color de fondo, RGB565 |

**Recorte:** Los caracteres que se saldrían por el borde derecho o inferior se recortan al límite de la pantalla. Si `x < 0` o `y < 0`, el carácter se omite por completo.

---

#### `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)`

Dibuja una cadena terminada en nulo llamando a `gfx_draw_char()` por cada carácter y avanzando `x` en `FONT_WIDTH` por carácter. Se detiene en el borde derecho de la pantalla sin hacer salto de línea.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Posición de la línea base del primer carácter, en píxeles |
| `str` | Cadena ASCII terminada en nulo |
| `fg`, `bg` | Colores de primer plano y de fondo, RGB565 |

---

#### `void gfx_hline(int x, int y, int w, uint16_t color)`

Dibuja una línea horizontal de anchura `w` que comienza en `(x, y)`. Rellena `line_buf` con el color y realiza un único envío a la LCD. Se recorta a los límites de la pantalla.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Posición inicial |
| `w` | Anchura en píxeles |
| `color` | Color de la línea en RGB565 |

---

#### `void gfx_vline(int x, int y, int h, uint16_t color)`

Dibuja una línea vertical de altura `h` que comienza en `(x, y)`. Realiza un envío de un solo píxel por fila. Se recorta a los límites de la pantalla.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Posición inicial |
| `h` | Altura en píxeles |
| `color` | Color de la línea en RGB565 |

---

#### `void gfx_rect(int x, int y, int w, int h, uint16_t color)`

Dibuja el contorno de un rectángulo hueco. Se compone internamente con cuatro llamadas a `gfx_hline()` y `gfx_vline()`: borde superior, borde inferior, borde izquierdo y borde derecho.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Esquina superior izquierda |
| `w`, `h` | Anchura y altura en píxeles |
| `color` | Color del contorno en RGB565 |

---

#### `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)`

Dibuja un rectángulo sólido relleno. Rellena `line_buf` con el color una sola vez y después lo envía fila por fila. Se recorta a los límites de la pantalla.

| Parámetro | Descripción |
|---|---|
| `x`, `y` | Esquina superior izquierda |
| `w`, `h` | Anchura y altura en píxeles |
| `color` | Color de relleno en RGB565 |

---

### API de instantáneas

El subsistema de instantáneas se compila solo cuando `ENABLE_SNAPSHOT` está definido en tiempo de compilación. Cuando la macro no está presente, `gfx_snapshot_begin()` y `gfx_snapshot_end()` devuelven `false` y `gfx_snapshot_is_capturing()` devuelve `false`; el resto de las funciones de dibujo se comportan con normalidad.

#### `bool gfx_snapshot_begin(const char *filepath)`

Abre un archivo binario sin procesar en `filepath` (debe ser una ruta en un sistema de archivos montado, normalmente la tarjeta SD) y comienza a interceptar todas las llamadas a `gfx_flush()` para reflejar los datos de píxeles en el archivo al mismo tiempo que en la pantalla.

El archivo se preasigna y se pone a cero en cuanto se abre, de modo que cualquier región que no se vuelva a dibujar explícitamente quede en negro en lugar de contener datos aleatorios.

| Parámetro | Descripción |
|---|---|
| `filepath` | Ruta completa al archivo de salida, p. ej. `/sdcard/snap0001.snap` |

**Devuelve:** `true` si se ha correcto; `false` si ya hay una captura en curso o si no se puede crear el archivo (el error se registra mediante `ESP_LOGE`).

**Formato de archivo escrito:**
```
Offset  0 : uint32_t  width   (little-endian)
Offset  4 : uint32_t  height  (little-endian)
Offset  8 : uint16_t  pixels[height][width]   native RGB565, row-major
```
Tamaño total del archivo: `8 + SCREEN_WIDTH x SCREEN_HEIGHT x 2` bytes.

> **Responsabilidad del llamador:** Después de llamar a `gfx_snapshot_begin()`, el llamador debe provocar un redibujado completo de la pantalla antes de llamar a `gfx_snapshot_end()`. Solo se capturan las operaciones de dibujo realizadas en ese intervalo.

---

#### `bool gfx_snapshot_end(void)`

Cierra el archivo de instantánea y detiene la intercepción de píxeles.

**Devuelve:** `true` en caso de éxito; `false` si no había ninguna captura en curso.

---

#### `bool gfx_snapshot_is_capturing(void)`

Devuelve `true` si hay un archivo de instantánea abierto en ese momento y se están capturando datos de píxeles.

---

## Flujo de datos

### Ruta de dibujo normal

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as Controlador LCD (st7796 / st7262 / ...)
    participant HW as Pantalla física

    APP->>GFX: gfx_draw_string(x, y, "Hello", fg, bg)
    loop por carácter
        GFX->>GFX: gfx_draw_char() - construir char_buf en la pila
        GFX->>GFX: gfx_flush(x, y, x1, y1, char_buf, count)
        GFX->>LCD: st7796_flush() / st7262_flush() / ...
        LCD->>HW: Transferencia de píxeles SPI / RGB / I80
    end
```

### Ruta de captura de instantáneas

```mermaid
sequenceDiagram
    participant APP as factory_core (main.c)
    participant GFX as gfx.c
    participant LCD as Controlador LCD
    participant FILE as Archivo .snap en la tarjeta SD

    APP->>GFX: gfx_snapshot_begin("/sdcard/snap0001.snap")
    GFX->>FILE: fopen() - escribe la cabecera de 8 bytes, relleno previo con ceros

    note over APP,FILE: El llamador provoca un redibujado completo de la pantalla

    APP->>GFX: gfx_clear(BLACK)
    GFX->>GFX: Se llama a gfx_flush() por cada fila
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek al desplazamiento de la fila, fwrite RGB565 nativo

    APP->>GFX: gfx_draw_string(...)
    GFX->>GFX: Se llama a gfx_flush() por cada carácter
    GFX->>LCD: st7262_flush(...)
    GFX->>FILE: snap_write() - fseek a la región del carácter, fwrite

    APP->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()

    note over FILE: Archivo .snap completo en la tarjeta SD
    note over FILE: factory_tools snap2png.py lo convierte a PNG
```

### Flujo de codificación de color

```mermaid
flowchart LR
    A["Llamada a la API<br/>color = RGB565 nativo<br/>(orden de bytes del host)"]
    B["Intercambio de bytes para el bus SPI<br/>swapped = (color >> 8) | (color << 8)"]
    C["Almacenado en line_buf / char_buf"]
    D["gfx_flush() al controlador de la LCD<br/>(big-endian en el bus SPI)"]
    E["snap_write()<br/>deshace el intercambio para volver al formato nativo<br/>native = (sw >> 8) | (sw << 8)"]
    F["Escrito en el archivo .snap<br/>(RGB565 nativo LE)"]

    A --> B --> C --> D
    C --> E --> F
```

> **¿Por qué dos intercambios de bytes?** Los controladores LCD SPI esperan RGB565 big-endian en el bus. Los búferes de renderizado contienen datos ya intercambiados, listos para el controlador LCD. El escritor de instantáneas recibe esos mismos búferes ya intercambiados y deshace el intercambio antes de guardarlos en disco, lo que produce un RGB565 little-endian nativo que `snap2png.py` puede leer directamente sin ninguna transformación adicional.

---

## Notas internas de diseño

### Búfer de línea estático

Un único `static uint16_t line_buf[SCREEN_WIDTH]` se comparte entre `gfx_clear()`, `gfx_hline()` y `gfx_fill_rect()`. Esto elimina toda la asignación en el heap de las rutas de renderizado críticas y garantiza un uso de memoria predecible en el entorno restringido de la aplicación de fábrica.

La ruta de dibujo de caracteres utiliza un búfer local en la **pila** de `FONT_WIDTH x FONT_HEIGHT` píxeles (288 bytes máximo para font12x24). Todos los búferes se mantienen dentro de los límites de asignación seguros para el entorno de fábrica del ESP32.

### Sin dependencia de LVGL

`gfx.c` no tiene ninguna dependencia de LVGL. Esto es intencional: la aplicación de fábrica se inicia antes que la aplicación principal, no inicializa el planificador ni la tarea de LVGL y necesita una salida de píxeles sencilla y determinista con una sobrecarga de inicialización mínima. Para el sistema de interfaz del firmware principal, consulte [display_core.md](ui_core.md).

### Recorte

Cada primitiva de dibujo valida y recorta las coordenadas antes de llamar a `gfx_flush()`. Las coordenadas que quedan completamente fuera de `[0, SCREEN_WIDTH) x [0, SCREEN_HEIGHT)` no producen ninguna salida y no provocan un fallo.

### Cálculo del desplazamiento de bytes de la instantánea

```c
long offset = SNAP_HEADER_SIZE + (long)(row * SCREEN_WIDTH + x0) * 2;
fseek(s_snap_file, offset, SEEK_SET);
```

`fseek()` se llama una vez por cada fila actualizada dentro de la región dibujada. Este modelo de escritura de acceso aleatorio permite que cada llamada de dibujo individual (caracteres, rectángulos) actualice únicamente su propia región del archivo, sin necesidad de un búfer de fotogramas completo en RAM.

### Preasignación de la instantánea

`gfx_snapshot_begin()` escribe el área completa de píxeles `SCREEN_WIDTH x SCREEN_HEIGHT x 2` con ceros mediante escrituras en bloques de 512 bytes. Esto garantiza una imagen completa y válida incluso si quien llama no redibuja todos los píxeles, y evita datos indefinidos en regiones de la pantalla no utilizadas.

---

## Ubicación de los archivos

```
boards/
├── esp32_3248s035c/Factory/main/gfx.c           ST7796 / font11x21
├── esp32_3248s035r/Factory/main/gfx.c           ST7796 / font11x21
├── esp32s3_4827s043c/Factory/main/gfx.c         ILI9485 / font8x16
├── esp32s3_8048_touch_lcd_7/Factory/main/gfx.c  ST7262  / font12x24
├── esp32s3_8048s043c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s050c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_8048s070c/Factory/main/gfx.c         ST7262  / font12x24
├── esp32s3_bzm_tft35_gt911/Factory/main/gfx.c   ST7796  / font11x21
├── esp32s3_hmi43v3/Factory/main/gfx.c           RM68120 / board-specific font
├── esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c  ST7796 I80 / board-specific font
└── pibot_pendant_v1_0/Factory/main/gfx.c        ILI9341 / board-specific font
```

---

## Resumen de dependencias

```mermaid
graph TD
    GFX["gfx.c"]

    GFX --> GFX_H["gfx.h<br/>Declaraciones de la API pública"]
    GFX --> HW_CFG["hw_config.h<br/>SCREEN_WIDTH, SCREEN_HEIGHT<br/>FONT_WIDTH, FONT_HEIGHT<br/>FONT_BYTES_PER_ROW"]
    GFX --> LCD_DRV["Cabecera del controlador LCD de la placa<br/>st7796.h / ili9341.h / st7262.h / ili9485.h / ..."]
    GFX --> FONT_H["Cabecera de la fuente<br/>font11x21.h / font8x16.h / font12x24.h<br/>proporciona font_get_glyph()"]
    GFX -->|"Solo ENABLE_SNAPSHOT"| STDIO["stdio.h  errno.h  esp_log.h"]
    GFX --> STRING["string.h - memset para el relleno previo de la instantánea"]
```

| Cabecera / Biblioteca | Función |
|---|---|
| `gfx.h` | Declaraciones de la API pública (incluida por `main.c` y otros llamadores) |
| `hw_config.h` | Macros de dimensiones de pantalla y de fuente (valores específicos de la placa) |
| `st7796.h` / `ili9341.h` / `st7262.h` / `ili9485.h` | Declaración de la función de volcado del controlador LCD |
| `font11x21.h` / `font8x16.h` / `font12x24.h` | Tablas de mapas de bits de glifos y búsqueda mediante `font*_get_glyph()` |
| `<string.h>` | `memset()` para el prellenado del archivo de instantánea |
| `<stdio.h>`, `<errno.h>` | E/S del archivo de instantánea (`fopen`, `fwrite`, `fseek`, `fclose`) |
| `esp_log.h` | Mensajes de estado de la instantánea `ESP_LOGI` / `ESP_LOGE` / `ESP_LOGW` |
