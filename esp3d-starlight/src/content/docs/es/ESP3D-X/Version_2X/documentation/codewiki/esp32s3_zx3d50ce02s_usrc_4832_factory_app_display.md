---
title: "esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"
---

# esp32s3_zx3d50ce02s_usrc_4832_factory_app_display

Subsistema de pantalla para la aplicación de fábrica del ESP32-S3 ZX3D50CE02S USRC 4832. Este módulo controla la pila completa de renderizado que se utiliza durante las pruebas de fábrica y la recuperación del firmware: un controlador ST7796 gestionado a través de un bus paralelo Intel 8080 (i80) de 8 bits, precedido por una biblioteca gráfica de software ligera. Es uno de los cuatro módulos hermanos que juntos forman la aplicación de fábrica completa para esta placa — consulte [`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) para la lógica de recuperación/menú que llama a esta capa.

---

## Tabla de contenidos

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Arquitectura](#2-arquitectura)
3. [Componente: controlador ST7796 I80 (`st7796_i80.c`)](#3-componente-controlador-st7796-i80-st7796_i80c)
4. [Componente: biblioteca gráfica GFX (`gfx.c`)](#4-componente-biblioteca-de-gráficos-gfx-gfxc)
5. [Flujo de datos](#5-flujo-de-datos)
6. [Subsistema de instantáneas](#6-subsistema-de-instantáneas)
7. [Referencia de configuración](#7-referencia-de-configuración)
8. [Dependencias entre módulos](#8-dependencias-entre-módulos)
9. [Comparación con otros módulos de pantalla](#9-comparación-con-los-módulos-de-pantalla-homólogos)

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Placa** | ESP32-S3 · ZX3D50CE02S USRC 4832 |
| **Controlador de pantalla** | ST7796 |
| **Interfaz de bus** | Paralelo Intel 8080 (i80) de 8 bits |
| **Resolución** | 480 × 320 px (apaisado) |
| **Formato de color** | RGB565, orden de elementos BGR |
| **Endianness del bus** | Big-endian (bytes intercambiados antes de la transferencia) |
| **Archivos fuente** | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` |
| | `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/gfx.c` |
| **Controlador HW compartido** | `hardware/drivers_video_i80/disp_st7796_i80/` |

### Filosofía de diseño

La aplicación de fábrica no utiliza LVGL. En su lugar, emplea una pila gráfica mínima y autónoma, sin asignación dinámica y con una huella de RAM muy pequeña:

- Un **búfer de línea estático** (`line_buf[SCREEN_WIDTH]`) en `gfx.c` se reutiliza en cada escritura de fila.
- Un **búfer de trabajo estático** (`scratch[SCREEN_WIDTH]`) dentro de `st7796_i80_flush()` contiene la fila con los bytes intercambiados antes de entregarla al DMA.
- Un **semáforo binario** serializa las transferencias asíncronas consecutivas, de modo que ninguno de los búferes se sobrescriba mientras hay una transacción de DMA en curso.

---

## 2. Arquitectura

### 2.1 Posición del módulo en la aplicación de fábrica

```mermaid
graph TD
    subgraph esp32s3_zx3d50ce02s_usrc_4832_factory_app["Aplicación de fábrica"]
        RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery\n(main.c - menu, OTA, update logic)"]
        DISPLAY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display\n◀ THIS MODULE ▶\n(gfx.c + st7796_i80.c)"]
        INPUT["esp32s3_zx3d50ce02s_usrc_4832_factory_app_input\n(buttons.c, encoder.c, touch.c)"]
        FLASH["esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools\n(flash_all.py, flash_factory.py)"]
    end

    RECOVERY -->|"llamadas de dibujo gfx_*"| DISPLAY
    RECOVERY -->|"lee eventos"| INPUT
    FLASH -.->|"script de grabación"| RECOVERY
```

### 2.2 Pila de componentes interna

```mermaid
graph TD
    GFX["gfx.c\nSoftware graphics library\n─────────────────\ngfx_clear / gfx_fill_rect\ngfx_draw_char / gfx_draw_string\ngfx_hline / gfx_vline / gfx_rect\ngfx_snapshot_begin/end"]

    I80["st7796_i80.c\nI80 bus driver wrapper\n─────────────────\nst7796_i80_init()\nst7796_i80_flush()\nst7796_i80_flush_ready_cb() ← ISR"]

    HW["disp_st7796_i80 (shared hardware component)\nhardware/drivers_video_i80/disp_st7796_i80/\n─────────────────\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]

    ESPIDF["ESP-IDF esp_lcd i80 bus\nesp_lcd_panel_draw_bitmap()"]

    PANEL["ST7796 Panel (hardware)\n480 × 320 · BGR · 8-bit i80"]

    GFX -->|"st7796_i80_flush(x0,y0,x1,y1,data,len)"| I80
    I80 -->|"disp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"| HW
    HW -->|"esp_lcd_new_i80_bus()\nnew_panel_st7796()"| ESPIDF
    ESPIDF -->|"DMA / escritura paralela"| PANEL
    PANEL -.->|"ISR de fin de transferencia"| I80
```

---

## 3. Componente: controlador ST7796 I80 (`st7796_i80.c`)

### 3.1 Responsabilidades

| Aspecto | Solución |
|---|---|
| Inicialización del bus | Envuelve `disp_st7796_i80_configure()` con las constantes de pines y de temporización específicas de la placa procedentes de `hw_config.h` |
| Sincronización de la transferencia asíncrona | Semáforo binario: se entrega en la inicialización, se toma en cada entrada de flush y se devuelve desde la ISR |
| Orden de bytes | `gfx.c` produce RGB565 big-endian; este controlador deshace el intercambio al orden nativo antes de la entrega al DMA |
| Manejador del panel | Se obtiene una vez después de `disp_st7796_i80_configure()` y se guarda en caché en `s_panel` |

### 3.2 Variables de estado

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static SemaphoreHandle_t      s_flush_done_sem = NULL;
```

`s_panel` es válido tras una llamada correcta a `st7796_i80_init()`. `s_flush_done_sem` es un semáforo binario inicializado en el estado *entregado* para que el primer flush nunca bloquee.

### 3.3 API pública

#### `st7796_i80_init()`

```c
esp_err_t st7796_i80_init(void);
```

Realiza la configuración única:

1. Crea el semáforo binario y lo entrega previamente.
2. Rellena un `disp_st7796_i80_config_t` con las constantes de hardware de la placa:
   - **Bus de datos de 8 bits** — pines `TFT_DATA_PIN_0 … TFT_DATA_PIN_7`; las 8 ranuras superiores de `data_gpio_nums` se rellenan con `-1`.
   - **Pines de control** — `TFT_DC_PIN`, `TFT_WR_PIN`, `TFT_CS_PIN`, `TFT_RST_PIN`.
   - **Reloj** — `TFT_PCLK_FREQ_HZ`; `trans_queue_depth = 10`.
   - **Panel** — orden de elementos BGR, 16 bpp, reset activo en nivel bajo, orientación horizontal.
   - `max_transfer_bytes = SCREEN_WIDTH * 2` (una fila cada vez).
3. Llama a `disp_st7796_i80_configure()` pasando `st7796_i80_flush_ready_cb` como ISR de finalización.
4. Obtiene el identificador del panel mediante `disp_st7796_i80_get_panel_handle()`.

Devuelve `ESP_OK` en caso de éxito; `ESP_ERR_NO_MEM` si falla la creación del semáforo; `ESP_FAIL` si el identificador del panel es nulo.

#### `st7796_i80_flush()`

```c
void st7796_i80_flush(uint16_t x0, uint16_t y0,
                       uint16_t x1, uint16_t y1,
                       const uint16_t *data, size_t len);
```

Transfiere una región rectangular (siempre una fila en la práctica) al panel:

1. **Toma** `s_flush_done_sem` — se bloquea hasta que finaliza la DMA anterior.
2. **Intercambia los bytes** de hasta `SCREEN_WIDTH` píxeles desde `data` hacia el búfer estático `scratch[]`:
   `scratch[i] = (v >> 8) | (v << 8)` — convierte RGB565 big-endian al orden de bytes nativo.
3. Llama a `esp_lcd_panel_draw_bitmap()` con `scratch` como origen.

`len` es un **número de píxeles**, no un número de bytes. Se limita a `SCREEN_WIDTH` como medida de seguridad.

### 3.4 Callback de la ISR

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void);
```

Lo invoca el controlador del bus i80 cuando finaliza una transferencia DMA. Llama a `xSemaphoreGiveFromISR()` y ejecuta `portYIELD_FROM_ISR()` si se ha despertado una tarea de prioridad superior. Se sitúa en IRAM (`IRAM_ATTR`) para cumplir los requisitos de ubicación de las ISR de ESP-IDF.

### 3.5 Ciclo de vida del semáforo

```mermaid
sequenceDiagram
    participant INIT  as st7796_i80_init()
    participant FLUSH as st7796_i80_flush()
    participant ISR   as flush_ready_cb (ISR)
    participant SEM   as Semáforo binario

    INIT->>SEM: xSemaphoreCreateBinary()
    INIT->>SEM: xSemaphoreGive()  [entregado previamente]

    Note over FLUSH,SEM: Primer flush - continúa inmediatamente
    FLUSH->>SEM: xSemaphoreTake()  [disponible → tomado]
    FLUSH->>FLUSH: intercambio de bytes en scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()

    Note over FLUSH,SEM: Segundo flush - espera al DMA
    FLUSH->>SEM: xSemaphoreTake()  [bloquea hasta que se active el ISR]
    FLUSH->>FLUSH: intercambio de bytes en scratch[]
    FLUSH->>FLUSH: esp_lcd_panel_draw_bitmap()
    ISR-->>SEM: xSemaphoreGiveFromISR()
```

---

## 4. Componente: biblioteca de gráficos GFX (`gfx.c`)

### 4.1 Responsabilidades

`gfx.c` es la única superficie de dibujo expuesta al resto de la aplicación de fábrica. Es la responsable del búfer de fila compartido, realiza todo el recorte, gestiona el intercambio de bytes a nivel de relleno de color y, opcionalmente, duplica cada escritura en un archivo de instantánea en la tarjeta SD.

### 4.2 Estado interno

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* reused across every draw call */
```

Todos los valores de color almacenados en `line_buf` y en `char_buf` (por cada llamada) se intercambian previamente a big-endian antes de pasarse a `gfx_flush()`.

### 4.3 Envoltorio interno de flush

```c
static void gfx_flush(int x0, int y0, int x1, int y1,
                       const uint16_t *data, int count);
```

Esta es la **única ruta** por la que los píxeles llegan al hardware:

- Siempre llama a `st7796_i80_flush()`.
- Cuando `ENABLE_SNAPSHOT` está definido, también llama a `snap_write()`.

### 4.4 API pública

Todos los parámetros de color son valores **RGB565 nativos** (los llamantes no intercambian los bytes). La biblioteca gestiona internamente el orden de los bytes.

#### `gfx_init()`

```c
void gfx_init(void);
```

Actualmente es un no-op. El estado de la instantánea se gestiona bajo demanda. Se proporciona para lograr simetría de API con las implementaciones de placas homólogas.

#### `gfx_clear()`

```c
void gfx_clear(uint16_t color);
```

Rellena toda la pantalla con `color`. Intercambia los bytes del color una sola vez, rellena `line_buf` con ese valor y después envía la misma fila `SCREEN_HEIGHT` veces.

#### `gfx_draw_char()`

```c
void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg);
```

Dibuja un único carácter a partir de la fuente de mapa de bits 8 × 16 integrada (`font8x16`):

1. Limita `c` al rango imprimible `[0x20, 0x7E]`; en caso contrario, lo sustituye por `'?'`.
2. Busca el glifo mediante `font8x16_get_glyph(c)`.
3. Expande cada bit en un búfer de píxeles local de `FONT_WIDTH × FONT_HEIGHT` utilizando los valores preintercambiados `fg_swap`/`bg_swap`.
4. Recorta `x1`/`y1` a los límites de la pantalla y envía el glifo completo en una sola llamada.

#### `gfx_draw_string()`

```c
void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg);
```

Llama a `gfx_draw_char()` para cada carácter, avanzando `x` en `FONT_WIDTH`. Se detiene cuando `x + FONT_WIDTH > SCREEN_WIDTH`.

#### `gfx_hline()`

```c
void gfx_hline(int x, int y, int w, uint16_t color);
```

Dibuja una línea horizontal. Recorta a los límites de la pantalla, rellena `line_buf[0..w-1]` con el color intercambiado y la vierte como un único intervalo de fila.

#### `gfx_vline()`

```c
void gfx_vline(int x, int y, int h, uint16_t color);
```

Dibuja una línea vertical. Cada píxel es una llamada `gfx_flush()` independiente de un solo píxel (una fila por iteración).

#### `gfx_rect()`

```c
void gfx_rect(int x, int y, int w, int h, uint16_t color);
```

Dibuja un rectángulo hueco mediante cuatro llamadas a línea:

```c
gfx_hline(x,     y,     w, color);   // top
gfx_hline(x,     y+h-1, w, color);   // bottom
gfx_vline(x,     y,     h, color);   // left
gfx_vline(x+w-1, y,     h, color);   // right
```

#### `gfx_fill_rect()`

```c
void gfx_fill_rect(int x, int y, int w, int h, uint16_t color);
```

Rellena un rectángulo sólido. Tras el recorte, rellena `line_buf[0..w-1]` una sola vez y lo vierte `h` veces (una llamada por fila).

### 4.5 Flujo de las llamadas de dibujo

```mermaid
flowchart TD
    CALLER["Recuperación / main.c\n(draw_header, draw_menu, draw_progress …)"]

    subgraph gfx["gfx.c"]
        PRIM["Funciones primitivas\ngfx_clear / gfx_fill_rect\ngfx_hline / gfx_vline / gfx_rect\ngfx_draw_char / gfx_draw_string"]
        SWAP["Intercambio de bytes del color\nswapped = (color >> 8) | (color << 8)"]
        FILL["Rellenar line_buf o char_buf"]
        GFLUSH["gfx_flush(x0,y0,x1,y1,data,count)"]
    end

    subgraph driver["st7796_i80.c"]
        TAKE["xSemaphoreTake(s_flush_done_sem)"]
        BSWAP["Intercambiar los bytes de los píxeles en scratch[]"]
        DMA["esp_lcd_panel_draw_bitmap()"]
        ISR["ISR de flush_ready_cb()\nxSemaphoreGiveFromISR()"]
    end

    SNAP["snap_write()\n(solo si ENABLE_SNAPSHOT)"]

    CALLER --> PRIM
    PRIM --> SWAP --> FILL --> GFLUSH
    GFLUSH -->|"st7796_i80_flush()"| TAKE
    GFLUSH -->|"#ifdef ENABLE_SNAPSHOT"| SNAP
    TAKE --> BSWAP --> DMA
    DMA -.->|"transferencia completada"| ISR
```

---

## 5. Flujo de datos

### 5.1 El color del píxel a través de la pila

Cada capa añade o elimina un intercambio de bytes. El efecto neto es que el ST7796 siempre recibe RGB565 con endianness nativo y orden de elementos BGR.

```mermaid
flowchart LR
    A["Caller\nRGB565 native\ne.g. 0xF800 = red"]
    B["gfx.c\nByte-swap → big-endian\n0x00F8"]
    C["line_buf / char_buf\nbig-endian RGB565\nin SRAM"]
    D["st7796_i80_flush()\nByte-swap → native\n0xF800 in scratch[]"]
    E["esp_lcd_panel_draw_bitmap()\nDMA → 8-bit i80 bus\nnative endian"]
    F["ST7796 panel\nBGR element order\nDisplayed correctly"]

    A -->|"(c>>8)|(c<<8)"| B
    B --> C
    C -->|"pasado como data[]"| D
    D -->|"(v>>8)|(v<<8)"| E
    E --> F
```

> **¿Por qué el doble intercambio?** `gfx.c` sigue la convención de big-endian que comparten el `gfx.c` de todas las demás placas de este proyecto (escrito originalmente para paneles SPI). El controlador i80 revierte el intercambio antes de la entrega al DMA. Esto mantiene uniforme la capa de gráficos en todas las placas, adaptándose en la capa de transporte.

### 5.2 Organización de la memoria del búfer estático

```
SRAM: line_buf[SCREEN_WIDTH]       480 × uint16_t = 960 bytes  (static in gfx.c)
SRAM: scratch[SCREEN_WIDTH]        480 × uint16_t = 960 bytes  (static local in st7796_i80_flush)

Total static RAM for render buffers: 1 920 bytes
No dynamic allocation anywhere in the render path.
```

---

## 6. Subsistema de instantáneas

Cuando se compila con `-DENABLE_SNAPSHOT`, cada píxel enviado a la pantalla se escribe también en un archivo binario sin procesar. Esto se utiliza durante las pruebas de fábrica para capturar el estado de la pantalla sin necesidad de una cámara física.

### 6.1 Formato del archivo

```
Offset       Size      Type          Description
──────       ────      ──────────    ──────────────────────────────────────────
0            4 bytes   uint32_t LE   Width in pixels  (= SCREEN_WIDTH)
4            4 bytes   uint32_t LE   Height in pixels (= SCREEN_HEIGHT)
8            W×H×2     uint16_t[]    Raw RGB565, native endian, row-major,
                                     top-left origin
```

Tamaño total del archivo: `8 + 480 × 320 × 2 = 307 208 bytes` (≈ 300 KB).

### 6.2 API pública de instantáneas

```c
bool gfx_snapshot_begin(const char *filepath);  // open file, write header, zero-fill pixel area
bool gfx_snapshot_end(void);                    // flush and close file
bool gfx_snapshot_is_capturing(void);           // true while file is open
```

`gfx_snapshot_begin()` rellena de antemano toda el área de píxeles con ceros, de modo que cualquier región no dibujada aparezca como negra en lugar de como datos sin inicializar.

### 6.3 `snap_write()` interno

```c
static void snap_write(int x0, int y0, int x1, int y1,
                        const uint16_t *data_swapped, int count);
```

Se llama desde `gfx_flush()` para cada fila cuando hay una captura activa. Busca el desplazamiento de archivo correcto por fila y deshace el intercambio de los píxeles big-endian entrantes para devolverlos al formato nativo antes de escribir:

```
file_offset = SNAP_HEADER_SIZE + (row × SCREEN_WIDTH + x0) × sizeof(uint16_t)
```

### 6.4 Secuencia de captura de instantáneas

```mermaid
sequenceDiagram
    participant MAIN as main.c (módulo de recuperación)
    participant GFX  as gfx.c
    participant FILE as Archivo de instantánea (SD)
    participant HW   as Pantalla ST7796

    MAIN->>GFX: gfx_snapshot_begin("/sdcard/snap_001.raw")
    GFX->>FILE: fopen(), escribir cabecera de 8 bytes
    GFX->>FILE: rellenar con ceros 307 200 bytes
    Note over GFX: s_snap_file != NULL

    loop Redibujado completo de la pantalla
        MAIN->>GFX: gfx_clear() / gfx_fill_rect() / draw_header() …
        GFX->>HW: st7796_i80_flush(row pixels)
        GFX->>FILE: snap_write(row pixels, un-swapped to native)
    end

    MAIN->>GFX: gfx_snapshot_end()
    GFX->>FILE: fclose()
    Note over GFX: s_snap_file = NULL
```

---

## 7. Referencia de configuración

Todas las constantes de pines de hardware y la geometría de la pantalla se definen en `hw_config.h` (específico de la placa, no forma parte de este módulo). Los símbolos que consume este módulo son:

| Símbolo | Usado en | Significado |
|---|---|---|
| `SCREEN_WIDTH` | `gfx.c`, `st7796_i80.c` | Resolución horizontal (480) |
| `SCREEN_HEIGHT` | `gfx.c` | Resolución vertical (320) |
| `TFT_DC_PIN` | `st7796_i80_init()` | GPIO de selección de datos/comando |
| `TFT_WR_PIN` | `st7796_i80_init()` | GPIO de estrobo de escritura |
| `TFT_CS_PIN` | `st7796_i80_init()` | GPIO de selección de chip |
| `TFT_RST_PIN` | `st7796_i80_init()` | GPIO de reinicio |
| `TFT_DATA_PIN_0..7` | `st7796_i80_init()` | GPIOs del bus de datos paralelo de 8 bits |
| `TFT_PCLK_FREQ_HZ` | `st7796_i80_init()` | Frecuencia del reloj de píxeles i80 |
| `FONT_WIDTH` | `gfx.c` | Anchura del glifo en píxeles (8) |
| `FONT_HEIGHT` | `gfx.c` | Altura del glifo en píxeles (16) |
| `FONT_BYTES_PER_ROW` | `gfx.c` | Bytes por fila de glifo (1 para una fuente de 8 de ancho) |
| `ENABLE_SNAPSHOT` | `gfx.c` (opcional) | Indicador de compilación para habilitar la captura de instantáneas en la SD |

---

## 8. Dependencias entre módulos

### 8.1 Diagrama de dependencias

```mermaid
graph TD
    subgraph THIS["esp32s3_zx3d50ce02s_usrc_4832_factory_app_display"]
        GFX["gfx.c"]
        I80["st7796_i80.c"]
    end

    subgraph SHARED_HW["display_drivers_i80 (componente de hardware compartido)"]
        DRV["disp_st7796_i80/\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_panel_handle()"]
    end

    subgraph FONTS["recursos de fuentes"]
        FONT["font8x16.h\nfont8x16_get_glyph()"]
    end

    subgraph BOARD_CFG["configuración de la placa"]
        HWCFG["hw_config.h\nasignaciones de pines, resolución"]
    end

    subgraph RECOVERY["esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery"]
        MAIN["main.c\ndraw_header(), draw_menu()\ndraw_progress(), …"]
    end

    subgraph LOG["registro de fábrica"]
        FLOG["factory_log.h\nFACTORY_LOGD()"]
    end

    MAIN -->|"llama a la API gfx_*"| GFX
    GFX -->|"llama a st7796_i80_flush()"| I80
    GFX --> FONT
    GFX --> HWCFG
    I80 -->|"disp_st7796_i80_configure()"| DRV
    I80 --> HWCFG
    I80 --> FLOG
    DRV -->|"ESP-IDF esp_lcd i80 bus"| ESPIDF["ESP-IDF esp_lcd"]
```

### 8.2 Resumen de la interfaz en tiempo de ejecución

| Llamador | Función | Propósito |
|---|---|---|
| `main.c` (módulo de recuperación) | `gfx_init()` | Configuración única al arrancar |
| `main.c` | `gfx_clear()` | Pantalla en blanco entre estados |
| `main.c` | `gfx_fill_rect()` | Regiones de fondo, barras de progreso |
| `main.c` | `gfx_draw_string()` | Etiquetas, texto de estado |
| `main.c` | `gfx_rect()` | Bordes de los elementos del menú |
| `main.c` | `gfx_hline()` / `gfx_vline()` | Divisores, indicadores |
| `main.c` | `gfx_snapshot_begin()` / `gfx_snapshot_end()` / `gfx_snapshot_is_capturing()` | Captura de la instantánea de fábrica |
| `gfx.c` | `st7796_i80_init()` | Se llama una vez durante la inicialización de la placa |
| `gfx.c` | `st7796_i80_flush()` | Transferencia de píxeles fila a fila |

---

## 9. Comparación con los módulos de pantalla homólogos

La capa de pantalla de la aplicación de fábrica sigue el mismo patrón de dos archivos (`gfx.c` + un envoltorio del controlador del panel) en todas las placas de este proyecto. La implementación de esta placa se distingue por su **bus paralelo i80 de 8 bits** y su **diseño de semáforo asíncrono**, que comparte en cuanto al patrón con la placa HMI43v3 (panel RM68120 i80 de 16 bits).

| Módulo | Controlador | Bus | Intercambio de bytes en el controlador | Semáforo asíncrono | Notas |
|---|---|---|---|---|---|
| **Este módulo** (zx3d50ce02s) | ST7796 | i80 de 8 bits | ✅ | ✅ semáforo binario | 8 pines de datos + 8 rellenos `-1`; pin CS utilizado; orden BGR |
| [`esp32s3_hmi43v3_factory_app`](esp32s3_hmi43v3_factory_app.md) | RM68120 | i80 de 16 bits | ✅ | ✅ (mismo patrón de ISR) | Bus de 16 bits; sin pin CS; orden RGB |
| [`esp32s3_bzm_tft35_gt911_factory_app_display`](esp32s3_bzm_tft35_gt911_factory_app_display.md) | ST7796 | SPI | N/A | N/A | Las transferencias SPI son síncronas |
| `esp32_3248s035r` / `esp32_3248s035c` | ST7796 | SPI | N/A | N/A | Mismo controlador, ruta SPI |
| `esp32s3_8048s043c` / `esp32s3_8048s050c` | ST7262 | Paralelo RGB | N/A | ✅ evento de vsync | Los paneles RGB usan el callback de vsync, no el ISR de fin de transferencia |
| `esp32s3_4827s043c` | ILI9485 | Paralelo RGB | N/A | ✅ evento de vsync | Mismo patrón de vsync que las placas ST7262 |

### Comparación de tipos de bus

```mermaid
flowchart LR
    subgraph SPI["Placas SPI\n(síncrono)"]
        direction TB
        S1["gfx.c"] -->|"Escritura SPI bloqueante\n(se retorna al terminar)"| S2["LCD"]
    end
    subgraph I80["Placas i80 - este módulo\n(DMA asíncrono)"]
        direction TB
        I1["gfx.c"] -->|"Escritura DMA en cola"| I2["ISR i80\n(entrega de semáforo)"] -->|"el siguiente flush desbloquea"| I3["LCD"]
    end
    subgraph RGB["RGB-parallel boards\n(async vsync)"]
        direction TB
        R1["gfx.c"] -->|"escribir en el framebuffer"| R2["vsync DMA\n(event callback)"] --> R3["LCD"]
    end
```

Para conocer el controlador de hardware compartido que respalda este módulo, consulte la documentación del módulo [`display_drivers_i80`](display_drivers_i80.md).

---

*Este módulo forma parte del grupo `esp32s3_zx3d50ce02s_usrc_4832_factory_app`. Para subsistemas relacionados, consulte:*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_input`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_input.md) — entrada de botones, codificador y táctil*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_recovery.md) — lógica de recuperación OTA y sistema de menús*
- *[`esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools`](esp32s3_zx3d50ce02s_usrc_4832_factory_app_flash_tools.md) — scripts de grabación de fábrica*
- *[`display_drivers_i80`](display_drivers_i80.md) — controladores de hardware compartidos ST7796 i80 y RM68120*
