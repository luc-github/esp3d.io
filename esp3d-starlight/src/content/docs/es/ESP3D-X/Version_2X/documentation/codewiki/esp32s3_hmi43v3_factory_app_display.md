---
title: "esp32s3_hmi43v3_factory_app_display"
---

# esp32s3_hmi43v3_factory_app_display

Subsistema de pantalla de la aplicación de prueba de fábrica para la placa **ESP32-S3 HMI43V3**. Ofrece una API de gráficos ligera y sin búfer de fotogramas (`gfx.c`) y un envoltorio ligero específico de la placa sobre el controlador compartido de LCD RM68120 i80-parallel (`rm68120.c`).

Este módulo es uno de los cinco subsistemas que componen [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md):

| Módulo hermano | Función |
|---|---|
| [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) | Lógica del menú, acciones OTA, llamantes de cada función `gfx_*` |
| [esp32s3_hmi43v3_factory_app_input](esp32s3_hmi43v3_factory_app_input.md) | Botones, codificador, táctil, zumbador |
| [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) | Montaje/desmontaje de la tarjeta SD (aquí se guardan los archivos de instantáneas) |
| [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) | Herramientas del lado del host, incluida `snap2png.py` para la conversión de instantáneas |

---

## Arquitectura

### Posición del módulo en la aplicación de fábrica

```mermaid
graph TD
    MAIN["factory_app_main\ngfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\nsnapshot_take"]:::external

    subgraph DISPLAY["esp32s3_hmi43v3_factory_app_display"]
        GFX["gfx.c\nCapa de abstracción gráfica"]
        RM["rm68120.c\nEnvoltura del controlador"]
    end

    HW["hardware/drivers_video_i80/disp_rm68120\nComponente compartido RM68120"]:::external
    PANEL["Panel LCD RM68120\n(480×272 - i80 de 16 bits)"]:::hw

    MAIN --> GFX
    GFX --> RM
    RM --> HW
    HW --> PANEL

    SD["Tarjeta SD\n/sdcard/snapXXX.raw"]:::external
    GFX -- "ENABLE_SNAPSHOT\nsnap_write()" --> SD

    classDef external fill:#e8f4fd,stroke:#4a9eca
    classDef hw fill:#fff3cd,stroke:#f0a500
```

### Arquitectura interna de los componentes

```mermaid
graph LR
    subgraph GFX_LAYER["gfx.c - API pública de gráficos"]
        direction TB
        INIT["gfx_init()"]
        CLEAR["gfx_clear()"]
        PRIMITIVES["Primitivas\ngfx_hline / gfx_vline\ngfx_rect / gfx_fill_rect"]
        TEXT["Renderizado de texto\ngfx_draw_char\ngfx_draw_string\nmapa de bits font12x24"]
        SNAP["Subsistema de instantáneas\ngfx_snapshot_begin\ngfx_snapshot_end\ngfx_snapshot_is_capturing\n(#ifdef ENABLE_SNAPSHOT)"]
        FLUSH_GFX["static gfx_flush()\nProxy hacia RM68120 + archivo de instantánea"]
    end

    subgraph RM_LAYER["rm68120.c - Wrapper del controlador de pantalla"]
        direction TB
        RM_INIT["rm68120_init()\nConfigura el bus i80, semáforo"]
        RM_FLUSH["rm68120_flush()\nIntercambio de bytes + draw_bitmap"]
        RM_CB["rm68120_flush_ready_cb()\nISR - entrega el semáforo"]
        SEM["Semáforo binario\ns_flush_done_sem"]
    end

    CLEAR --> FLUSH_GFX
    PRIMITIVES --> FLUSH_GFX
    TEXT --> FLUSH_GFX
    FLUSH_GFX --> RM_FLUSH
    RM_FLUSH --> RM_CB
    RM_CB --> SEM
    SEM --> RM_FLUSH
```

---

## Interfaz de hardware — bus paralelo i80 (Intel 8080)

La placa HMI43V3 controla su LCD mediante un **bus paralelo Intel 8080 (i80) de 16 bits**, que es arquitectónicamente distinto de las pantallas SPI utilizadas en otras placas (por ejemplo, ILI9341 en el mando pibot) y de los paneles RGB-paralelo utilizados en la familia 8048s/8048_touch.

| Propiedad | Valor |
|---|---|
| Controlador | Raydium RM68120 |
| Tipo de bus | Intel 8080 (i80) — ancho de 16 bits |
| Modo de transferencia | Asíncrono / en cola DMA |
| Formato de píxel | RGB565 (16 bpp) |
| Orientación | Apaisado (`DISP_RM68120_ORIENTATION_LANDSCAPE`) |
| Resolución | `SCREEN_WIDTH` × `SCREEN_HEIGHT` (de `hw_config.h`) |
| Reloj | `TFT_PCLK_FREQ_HZ` (de `hw_config.h`) |
| Pin CS | `TFT_CS_PIN` |
| Pin DC | `TFT_DC_PIN` |
| Pin WR | `TFT_WR_PIN` |
| Pin RST | `TFT_RST_PIN` |
| Pines de datos | `TFT_DATA_PIN_0` … `TFT_DATA_PIN_15` (16 líneas) |

### Por qué las transferencias asíncronas requieren un semáforo

A diferencia de SPI (que bloquea hasta que la transferencia se completa), las transferencias DMA de i80 son de tipo **enviar y olvidar**: la CPU devuelve el control de inmediato y una interrupción de finalización se produce más tarde. Si se lanza un segundo volcado antes de que se complete el primero, el DMA puede seguir leyendo el búfer de trabajo justo cuando este se sobrescribe.

El controlador resuelve esto con un **semáforo binario** (`s_flush_done_sem`):

```mermaid
sequenceDiagram
    participant APP as factory_app_main
    participant GFX as gfx.c
    participant RM as rm68120.c
    participant HW as esp_lcd (DMA)
    participant ISR as i80 ISR

    Note over RM: Inicio: semáforo dado de antemano (disponible)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N)
    RM->>RM: xSemaphoreTake() - la primera llamada pasa inmediatamente
    RM->>HW: esp_lcd_panel_draw_bitmap()
    HW-->>RM: devuelve (DMA en cola)

    APP->>GFX: gfx_fill_rect(...)
    GFX->>RM: rm68120_flush(row N+1)
    RM->>RM: xSemaphoreTake() - BLOQUEA hasta que el DMA termine

    ISR->>RM: rm68120_flush_ready_cb()
    RM->>RM: xSemaphoreGiveFromISR()
    RM->>RM: Desbloqueado, escribe en el búfer temporal
    RM->>HW: esp_lcd_panel_draw_bitmap()
```

### Convención de orden de bytes

Todas las placas comparten la misma estructura de `gfx.c` y, por convención, `gfx.c` siempre escribe **RGB565 big-endian** (orden de red/SPI). El bus i80 del RM68120 espera **RGB565 nativo (little-endian)**. `rm68120_flush()` realiza el intercambio de bytes píxel a píxel en un búfer de trabajo local antes de llamar a `esp_lcd_panel_draw_bitmap()`:

```c
// Inside rm68120_flush():
uint16_t v = data[i];
scratch[i] = (uint16_t)((v >> 8) | (v << 8));  // big-endian → native
```

Esto mantiene `gfx.c` portable entre familias de placas y aísla la corrección específica del hardware en el envoltorio del controlador.

---

## Referencia de componentes

### `gfx.c` — Capa de abstracción gráfica

`gfx.c` gestiona el búfer de línea estático (`line_buf[SCREEN_WIDTH]`) y proporciona toda la superficie pública de dibujo. No hace asignaciones en el montículo; todo el renderizado se realiza línea por línea.

#### API pública

| Función | Firma | Descripción |
|---|---|---|
| `gfx_init` | `void gfx_init(void)` | Marcador de posición sin operación. La instantánea se toma bajo demanda; la inicialización de la pantalla la realiza `rm68120_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Rellena toda la pantalla con `color`. Envía una fila cada vez mediante `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Dibuja un único carácter usando el mapa de bits `font12x24` de 12×24 píxeles integrado. Los caracteres fuera de `0x20–0x7E` se sustituyen por `'?'`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Dibuja una cadena terminada en nulo de izquierda a derecha. Se detiene en el borde derecho de la pantalla. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Línea horizontal. Se recorta a los límites de la pantalla. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Línea vertical. Se recorta a los límites de la pantalla. Envía un píxel por cada llamada a flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Rectángulo hueco (cuatro líneas). |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rectángulo relleno sólido. Se recorta a los límites de la pantalla. Envía una fila cada vez mediante `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | Abre un archivo sin procesar y escribe la cabecera de 8 bytes. Devuelve `false` si ya hay una captura activa o si no se puede crear el archivo. Solo se compila cuando `ENABLE_SNAPSHOT` está definido. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | Cierra el archivo de instantánea. Devuelve `false` si no había ninguna captura activa. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | Devuelve `true` mientras haya un archivo de instantánea abierto. |

#### Funciones internas

| Función | Descripción |
|---|---|
| `static gfx_flush()` | Proxy ligero: llama a `rm68120_flush()` y, a continuación, llama condicionalmente a `snap_write()` cuando `ENABLE_SNAPSHOT` está definido y hay una captura activa. |
| `static snap_write()` | Se sitúa en el desplazamiento correcto del archivo de instantánea para el rectángulo delimitador y escribe los píxeles. Realiza el intercambio de bytes inverso (big-endian → nativo) para el archivo. |

#### Flujo de codificación de color

Todas las funciones de la API pública aceptan los colores como **RGB565 nativo** (orden de extremos del host). `gfx.c` aplica el intercambio a big-endian antes de escribir en `line_buf` o en el búfer del mapa de bits de caracteres, justo antes de llamar a `gfx_flush()`.

```
Native RGB565 (caller)
    → (color >> 8) | (color << 8)   in gfx.c
    → big-endian in line_buf / char_buf
    → passed to rm68120_flush()
    → (v >> 8) | (v << 8)           in rm68120.c
    → native RGB565 sent to panel DMA
```

---

### `rm68120.c` — Wrapper del controlador de pantalla

Un wrapper ligero sobre el componente compartido `hardware/drivers_video_i80/disp_rm68120` (consulte [display_i80_drivers](display_i80_drivers.md)). No vuelve a implementar el protocolo del panel; solo aporta el código de inicialización, el semáforo y el intercambio de bytes del búfer scratch.

#### Funciones

| Función | Firma | Descripción |
|---|---|---|
| `rm68120_init` | `esp_err_t rm68120_init(void)` | Crea el semáforo de volcado (entregado de antemano), configura el bus i80 con `disp_rm68120_configure()` y almacena el identificador del panel. |
| `rm68120_flush` | `void rm68120_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Toma el semáforo (bloquea si el DMA anterior sigue en curso), intercambia los bytes en un búfer estático `scratch[SCREEN_WIDTH]` y llama a `esp_lcd_panel_draw_bitmap()`. `len` es un **número de píxeles**, no un número de bytes. |
| `static rm68120_flush_ready_cb` | `void IRAM_ATTR rm68120_flush_ready_cb(void)` | Callback en contexto de ISR que invoca el controlador del bus i80 al completarse una transferencia. Entrega el semáforo y cede el control si se ha desbloqueado una tarea de mayor prioridad. |

#### Configuración de la inicialización

```c
disp_rm68120_config_t {
    .bus_config.bus_width          = 16,             // 16-bit data bus
    .bus_config.max_transfer_bytes = SCREEN_WIDTH*2, // one row at a time
    .io_config.pclk_hz             = TFT_PCLK_FREQ_HZ,
    .io_config.trans_queue_depth   = 10,
    .panel_config.bits_per_pixel   = 16,
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
}
```

El callback `rm68120_flush_ready_cb` se pasa como `user_ctx` a `disp_rm68120_configure()`, que lo registra en el evento `on_color_trans_done` de la E/S del panel i80 mediante `disp_rm68120_notify_flush_ready()` del controlador compartido.

---

## Sistema de instantáneas

La función de instantánea captura una imagen cruda de pantalla completa en la tarjeta SD durante una prueba de fábrica. Se **activa de forma opt-in en tiempo de compilación** mediante `ENABLE_SNAPSHOT`.

### Flujo de captura

```mermaid
flowchart TD
    BOOT0["GPIO_NUM_0 pulsado\nsnapshot_check() detecta el flanco"]
    MOUNT["sdcard_mount()"]
    FIND["snap_find_next_number()\nbusca el primer snapXXX.raw sin usar"]
    BEGIN["gfx_snapshot_begin(filepath)\nAbre el archivo, escribe la cabecera de 8 bytes\nRellena con negro (bloques de 512 bytes)"]
    REDRAW["Redibujo completo de la pantalla\ndraw_menu() o draw_flashing_screen()\nTodas las llamadas gfx_* escriben ahora en ambos destinos"]
    END["gfx_snapshot_end()\nfclose(s_snap_file)"]
    CONVERT["[Host] snap2png.py snapXXX.raw\nConvierte a PNG para la verificación visual"]

    BOOT0 --> MOUNT --> FIND --> BEGIN --> REDRAW --> END --> CONVERT
```

### Formato del archivo sin procesar

```
Offset  Size    Content
------  ------  ------------------------------------------
0       4       uint32_t width  (little-endian)
4       4       uint32_t height (little-endian)
8       W×H×2   Raw RGB565 pixels, native endian, row-major
```

Tamaño total del archivo: `8 + SCREEN_WIDTH × SCREEN_HEIGHT × 2` bytes.

### Mapeo de píxeles de snap_write()

Para cada llamada a flush interceptada durante la captura, `snap_write()` calcula el desplazamiento de destino en el archivo para cada fila del rectángulo delimitador:

```
offset = SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2
```

Como `gfx.c` almacena los píxeles en big-endian en los búferes de dibujo, `snap_write()` realiza el intercambio de vuelta al orden nativo antes de `fwrite()`:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

### Comparación de instantáneas entre BSP y Factory App

El firmware BSP principal (`board_init.c`) implementa su propio mecanismo de instantáneas dentro de `lvgl_flush_cb()`. Los dos sistemas son independientes:

| Propiedad | Instantánea de Factory App | Instantánea de BSP / LVGL |
|---|---|---|
| Ubicación | `gfx.c` — `ENABLE_SNAPSHOT` | `board_init.c` — `ESP3D_SNAPSHOT_FEATURE` |
| Punto de enganche | Proxy estático `gfx_flush()` | `lvgl_flush_cb()` antes de `draw_bitmap` |
| Disparo | Pulsación de `GPIO_NUM_0` | Capa de la interfaz / API `esp3d_snapshot_*` |
| Sincronización | No se necesita ninguna (tarea única) | Mutex (`g_snapshot.mutex`) |
| Formato de archivo | `width(4) + height(4) + raw RGB565` | Flujo de píxeles sin procesar (sin cabecera) |

---

## Diagrama de flujo de datos

```mermaid
flowchart LR
    subgraph CALLER["factory_app_main"]
        C1["gfx_clear(BLACK)"]
        C2["gfx_draw_string(x,y,label)"]
        C3["gfx_fill_rect(x,y,w,h,color)"]
    end

    subgraph GFX["gfx.c"]
        LINEBUF["static line_buf\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_GFX["intercambio de bytes\nde nativo a big-endian"]
        FLUSH_PROXY["gfx_flush()\nFunción proxy"]
        SNAP_WRITE["snap_write()\n(si se está capturando)"]
    end

    subgraph RM["rm68120.c"]
        SEM_TAKE["xSemaphoreTake()\n(bloquea si el DMA está ocupado)"]
        SCRATCH["static scratch\nSCREEN_WIDTH x uint16_t"]
        BYTESWAP_RM["intercambio de bytes\nde big-endian a nativo"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SEM_GIVE["rm68120_flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SD["Tarjeta SD\n/sdcard/snapXXX.raw"]

    C1 & C2 & C3 --> BYTESWAP_GFX
    BYTESWAP_GFX --> LINEBUF
    LINEBUF --> FLUSH_PROXY
    FLUSH_PROXY --> SEM_TAKE
    FLUSH_PROXY -- "si ENABLE_SNAPSHOT\ny hay captura activa" --> SNAP_WRITE
    SNAP_WRITE --> SD
    SEM_TAKE --> BYTESWAP_RM
    BYTESWAP_RM --> SCRATCH
    SCRATCH --> DRAW_BMP
    DRAW_BMP -- "Interrupción de fin de DMA" --> SEM_GIVE
```

---

## Dependencias

### Dependencias de compilación

| Dependencia | Ruta | Propósito |
|---|---|---|
| `gfx.h` | `Factory/main/gfx.h` | Cabecera pública de la API GFX |
| `rm68120.h` | `Factory/main/rm68120.h` | Cabecera de la API de envoltura de RM68120 |
| `font12x24.h` | `Factory/main/font12x24.h` | Fuente de mapa de bits de 12×24 píxeles incrustada |
| `hw_config.h` | `Factory/main/hw_config.h` | Definiciones de pines, `SCREEN_WIDTH`, `SCREEN_HEIGHT`, `TFT_PCLK_FREQ_HZ` |
| `disp_rm68120.h` | `hardware/drivers_video_i80/disp_rm68120/` | Componente de controlador i80 compartido (ver [display_i80_drivers](display_i80_drivers.md)) |
| `factory_log.h` | `Factory/main/factory_log.h` | Macro `FACTORY_LOGD` (silencia el ruido de la pila SD) |
| FreeRTOS | ESP-IDF | `SemaphoreHandle_t`, `xSemaphoreTake`, `xSemaphoreGiveFromISR` |
| `esp_lcd` | ESP-IDF | `esp_lcd_panel_handle_t`, `esp_lcd_panel_draw_bitmap` |

### Grafo de dependencias en tiempo de ejecución

```mermaid
graph TD
    GFX["gfx.c"]
    RM_WRAP["rm68120.c"]
    SHARED_DRV["disp_rm68120\n(componente de hardware compartido)"]
    FREERTOS["FreeRTOS\nSemáforo binario"]
    ESP_LCD["esp_lcd\ndibujo de bitmap del panel"]
    SD_CARD["Tarjeta SD\n(opcional, solo instantánea)"]

    GFX --> RM_WRAP
    RM_WRAP --> SHARED_DRV
    RM_WRAP --> FREERTOS
    SHARED_DRV --> ESP_LCD
    GFX -.->|ENABLE_SNAPSHOT| SD_CARD
```

---

## Relación con el BSP

El BSP ([esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md)) y la pantalla de la aplicación de fábrica comparten el mismo componente de hardware subyacente `disp_rm68120`. **Nunca están activos al mismo tiempo**: la aplicación de fábrica se ejecuta de forma independiente del firmware principal. Sus patrones `i80_flush_ready_cb` / `rm68120_flush_ready_cb` siguen la misma disciplina de semáforo por la misma razón subyacente (ordenación asíncrona del DMA).

```mermaid
graph TB
    subgraph FACTORY["App de fábrica (este módulo)"]
        FA_GFX["gfx.c\nAPI de píxeles simple"]
        FA_RM["rm68120.c\nWrapper + semáforo"]
    end

    subgraph BSP["BSP de la placa (firmware principal)"]
        BSP_LVGL["lvgl_flush_cb()\nRenderizado parcial de LVGL"]
        BSP_CB["i80_flush_ready_cb()\nlv_display_flush_ready()"]
    end

    SHARED["hardware/drivers_video_i80/disp_rm68120\nComponente compartido"]

    FA_RM --> SHARED
    BSP_LVGL --> SHARED
    BSP_CB -.->|"indica que el volcado de LVGL se ha completado"| BSP_LVGL

    PANEL["Panel LCD RM68120"]
    SHARED --> PANEL
```

---

## Comparación con los módulos de pantalla de otras placas

El subsistema de pantalla de la aplicación de fábrica existe con una estructura paralela en todas las placas admitidas. Esta placa es una de las dos de la familia que utilizan un bus paralelo i80:

| Placa | Módulo | Controlador | Tipo de bus | Archivo del controlador |
|---|---|---|---|---|
| **esp32s3_hmi43v3** | **esp32s3_hmi43v3_factory_app_display** | **RM68120** | **i80 de 16 bits** | **`rm68120.c`** |
| esp32s3_zx3d50ce02s_usrc_4832 | esp32s3_zx3d50ce02s_usrc_4832_factory_app (display) | ST7796 | i80 | `st7796_i80.c` |
| pibot_pendant_v1_0 | [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| esp32s3_bzm_tft35_gt911 | [esp32s3_bzm_tft35_gt911_factory_app_display](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | `st7796.c` |
| esp32s3_8048s043c / 8048s050c | esp32s3_8048s043c_factory_app (display) | ST7262 | paralelo RGB | `st7262.c` |
| esp32s3_8048s070c | [esp32s3_8048s070c_factory_app_display](esp32s3_8048s070c_factory_app_display.md) | ST7262 | paralelo RGB | — |

Todas las placas comparten la misma superficie de API de `gfx.c` y el mismo formato de archivo de instantáneas de `snap_write()`. Solo difieren el archivo del controlador de pantalla y la interfaz de bus.

---

## Decisiones de diseño clave

1. **Sin framebuffer**: El renderizado es inmediato y línea a línea mediante `line_buf[SCREEN_WIDTH]`. Esto minimiza el uso de RAM en un ESP32-S3 donde la DRAM es limitada, a costa de no conservar el estado de la escena.

2. **Convención big-endian en gfx.c**: Al escribir siempre en big-endian en `gfx.c`, el archivo es portable entre placas SPI e i80. Cada envoltorio de controlador es responsable del intercambio de bytes adecuado para su bus.

3. **Semáforo dado de antemano en la inicialización**: Se garantiza que la primera llamada a `rm68120_flush()` continúe sin bloquearse. Las llamadas posteriores esperan al DMA en curso en lugar de añadir una segunda trama de latencia.

4. **`IRAM_ATTR` en el callback de la ISR**: `rm68120_flush_ready_cb()` se ejecuta desde la ISR del bus i80 y debe residir en IRAM para evitar paradas por fallos de caché durante las lecturas de flash.

5. **`snap_write()` hace seek en lugar de añadir al final**: El archivo de instantáneas se rellena de negro en `gfx_snapshot_begin()` para que las capturas parciales (p. ej. si la aplicación falla a mitad del dibujo) produzcan un archivo válido con regiones negras en lugar de uno truncado.

---

## Documentación relacionada

- [esp32s3_hmi43v3_factory_app](esp32s3_hmi43v3_factory_app.md) — Aplicación de fábrica principal
- [esp32s3_hmi43v3_factory_app_main](esp32s3_hmi43v3_factory_app_main.md) — Lógica del menú y todas las llamadas a `gfx_*`
- [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) — Board Support Package (LVGL + el mismo controlador RM68120)
- [display_i80_drivers](display_i80_drivers.md) — Componentes de hardware compartidos RM68120 y ST7796-i80
- [esp32s3_hmi43v3_factory_app_storage](esp32s3_hmi43v3_factory_app_storage.md) — Tarjeta SD (destino del archivo de instantáneas)
- [esp32s3_hmi43v3_factory_app_tools](esp32s3_hmi43v3_factory_app_tools.md) — Herramienta para host `snap2png.py` para convertir instantáneas
- `docs/architecture/display_drivers.md` — Descripción general de la arquitectura de los controladores de pantalla (SPI frente a paralelo RGB frente a i80)
- `docs/Factory/` — Descripción general de la aplicación de fábrica y procedimientos de grabación
