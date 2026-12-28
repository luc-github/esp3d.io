---
title: "esp32s3_bzm_tft35_gt911_factory_app_display"
---

# esp32s3_bzm_tft35_gt911_factory_app_display

Subsistema de pantalla para la aplicación de recuperación de Factory en la placa **ESP32-S3 BZM TFT 3.5"** (variante táctil capacitiva GT911). Ofrece una pila de dos capas — una API de dibujo (`gfx.c`) situada sobre un controlador SPI autónomo mínimo para ST7796 (`st7796.c`) — que la aplicación de factory utiliza para renderizar su interfaz de menú interactivo, los indicadores de progreso y las pantallas de diagnóstico. Un subsistema opcional de instantáneas (compilado cuando `ENABLE_SNAPSHOT` está definido) duplica cada fotograma renderizado a un archivo sin procesar en la tarjeta SD, de modo que la herramienta `snap2png.py` pueda generar una pista de auditoría en PNG.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Descripción de los componentes](#descripción-de-los-componentes)
   - [gfx.c — Capa de abstracción gráfica](#gfxc--capa-de-abstracción-gráfica)
   - [st7796.c — Controlador de pantalla ST7796 SPI](#st7796c--controlador-de-pantalla-spi-st7796)
3. [Referencia de la API](#referencia-de-la-api)
   - [API de dibujo (gfx.h)](#api-de-dibujo-gfxh)
   - [API del controlador (st7796.h)](#api-del-controlador-st7796h)
4. [Flujo de datos](#flujo-de-datos)
   - [Ruta de renderizado normal](#ruta-de-renderizado-normal)
   - [Ruta de captura de instantáneas](#ruta-de-captura-de-instantánea)
5. [Formato del archivo de instantáneas](#formato-del-archivo-de-instantánea)
6. [Secuencia de inicialización de ST7796](#secuencia-de-inicialización-de-st7796)
7. [Diseño de memoria](#diseño-de-memoria)
8. [Configuración de hardware](#configuración-de-hardware)
9. [Codificación de color y orden de bytes](#codificación-de-color-y-orden-de-bytes)
10. [Relaciones entre módulos](#relaciones-entre-módulos)

---

## Descripción general de la arquitectura

El módulo es una pila de pantalla autónoma, aislada del sistema de interfaz basado en LVGL del firmware principal. Funciona íntegramente en el contexto de la única tarea de la aplicación de factory: sin LVGL, sin callbacks de DMA, sin colas de FreeRTOS. Todas las transferencias SPI utilizan sondeo sincrónico (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Aplicación de fábrica (esp32s3_bzm_tft35_gt911_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["esp32s3_bzm_tft35_gt911_factory_app_display"]
        GFX["gfx.c\nCapa de abstracción gráfica\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Subsistema de instantáneas\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ST77["st7796.c\nControlador SPI ST7796\n───────────────────────\nst7796_init / st7796_flush\nst7796_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI Master\n(modo de sondeo, SPI3_HOST)"]
        TFT["ST7796 TFT\n320×480 RGB565\n(modo vertical)"]
        SD["Tarjeta SD\n(archivos de instantáneas)"]
        FONT["font11x21\nFuente de mapa de bits 11×21"]
    end

    MAIN -->|"llamadas a gfx_*"| GFX
    GFX -->|"envoltura de gfx_flush()"| ST77
    GFX -.->|"snap_write()\n[si se está capturando]"| SNAP
    SNAP -.->|"fwrite()"| SD
    GFX --> FONT
    ST77 -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilidades de las capas

| Capa | Archivo | Función |
|-------|------|------|
| **API de dibujo** | `gfx.c` | Primitivas a nivel de píxel; gestión del byte-swap; tee de instantáneas |
| **Controlador de hardware** | `st7796.c` | Configuración del bus SPI; secuencias de registros del ST7796; transferencia DMA por fragmentos |
| **Datos de la fuente** | `font11x21.h` | Fuente de mapa de bits 11×21 incrustada, a la que se accede mediante `font11x21_get_glyph()` |
| **Configuración de pines** | `hw_config.h` | Macros GPIO/SPI `TFT_*`; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Descripción de los componentes

### gfx.c — Capa de abstracción gráfica

`gfx.c` proporciona el vocabulario de dibujo completo que utiliza el renderizador de la interfaz de la aplicación de fábrica. Sus prioridades de diseño son:

- **Asignación dinámica cero** en la ruta de dibujo crítica: se reutiliza un `static uint16_t line_buf[SCREEN_WIDTH]` (640 bytes en modo vertical) en todas las operaciones de línea, relleno y limpieza.
- **Byte-swap uniforme**: cada valor de color se intercambia de bytes del endian del host a big-endian SPI (el formato de cableado del ST7796) exactamente una vez, antes de escribirse en `line_buf` o `char_buf`.
- **Tee de instantáneas transparente**: el único wrapper interno `gfx_flush()` llama tanto a `st7796_flush()` como a `snap_write()` (cuando se está capturando), de modo que ningún punto de llamada de dibujo necesita ser consciente de la captura de instantáneas.

`gfx_init()` está vacío de forma intencionada. El controlador ST7796 debe inicializarse por separado mediante `st7796_init()` antes de cualquier llamada de dibujo.

#### Subsistema de instantáneas (`ENABLE_SNAPSHOT`)

Cuando `ENABLE_SNAPSHOT` está definido en tiempo de compilación, `gfx.c` incorpora un tee de framebuffer respaldado por archivo:

- `gfx_snapshot_begin(filepath)` abre un archivo, escribe una cabecera de 8 bytes (ancho + alto como `uint32_t` LE) y rellena previamente la región de píxeles con ceros (negro). A continuación se espera que quien llama realice un **redibujado completo de la pantalla** para poblar el archivo.
- Cada llamada posterior a `gfx_flush()` escribe sus datos de píxeles en el archivo abierto mediante `snap_write()`, deshaciendo el intercambio de bytes de big-endian SPI a RGB565 nativo.
- `gfx_snapshot_end()` cierra el archivo.
- `snap_write()` utiliza `fseek` para situar cada fila en el desplazamiento correcto del archivo (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), lo que permite que las actualizaciones de regiones parciales se escriban en la fila correcta sin necesidad de un búfer de trabajo completo.

El archivo de instantánea sin procesar se consume fuera de línea mediante el script `snap2png.py` de [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md), que lee las dimensiones de la cabecera y convierte el flujo de píxeles RGB565 en un PNG estándar.

---

### st7796.c — Controlador de pantalla SPI ST7796

`st7796.c` es un controlador SPI mínimo, exclusivo de la fábrica, para el controlador TFT ST7796. **No** utiliza el controlador de hardware compartido de [`display_spi_drivers`](display_spi_drivers.md) (`hardware/common/drivers/disp_st7796/`); en su lugar ofrece una implementación ligera y autónoma, adecuada al entorno de fábrica (sin LVGL, sin la abstracción de la API de panel `esp_lcd`, sin dependencia del registro de ESP3D-X).

**Decisiones de diseño clave:**

- Utiliza `spi_device_polling_transmit`: síncrono, sin dependencias de callback de DMA, con latencia predecible en un contexto de tarea única no sensible a RTOS.
- Ejecuta `spi_bus_free()` antes de `spi_bus_initialize()` para cubrir el caso en el que el periférico SPI3 conserva el estado tras el reinicio por software del firmware principal hacia la partición de fábrica.
- Los datos de píxeles se envían en **fragmentos de 4096 bytes** para permanecer dentro de los límites de tamaño de transferencia DMA del SPI.
- La retroiluminación se mantiene apagada (`gpio_set_level(TFT_LED, 0)`) durante `st7796_init()` para evitar que el usuario vea fotogramas parciales de inicialización; quien llama la activa después con `st7796_backlight(true)`.
- Los bytes de ajuste gamma (comandos `0xE0`/`0xE1`) reflejan los valores que utiliza el controlador ST7796 de producción en `hardware/common/drivers/disp_st7796/st7796.c`, lo que garantiza la coherencia visual entre la aplicación de fábrica y el firmware principal.
- El GPIO DC (Datos/Comando) se controla directamente mediante `lcd_cmd()` (DC=0) y `lcd_data()` (DC=1) antes de cada transacción SPI.

---

## Referencia de la API

### API de dibujo (gfx.h)

Todas las coordenadas están en píxeles y son relativas a la esquina superior izquierda `(0, 0)`. Todas las funciones recortan de forma silenciosa a los límites de la pantalla: ninguna llamada provoca una transferencia SPI fuera de los límites. Los colores se expresan en RGB565 nativo con el endian del host; el wrapper interno `gfx_flush()` gestiona el byte-swap del SPI de forma transparente.

**Ayudantes de color:**

```c
/* Compose an RGB565 value from 8-bit R, G, B components */
#define GFX_RGB565(r, g, b)  ((uint16_t)(((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)))

/* Predefined constants */
#define COLOR_BLACK     0x0000
#define COLOR_WHITE     0xFFFF
#define COLOR_RED       GFX_RGB565(255,   0,   0)
#define COLOR_GREEN     GFX_RGB565(  0, 255,   0)
#define COLOR_BLUE      GFX_RGB565(  0,   0, 255)
#define COLOR_YELLOW    GFX_RGB565(255, 255,   0)
#define COLOR_CYAN      GFX_RGB565(  0, 255, 255)
#define COLOR_GRAY      GFX_RGB565(128, 128, 128)
#define COLOR_DARKGRAY  GFX_RGB565( 64,  64,  64)
```

**Referencia de funciones:**

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Marcador de posición; actualmente es un no-op. Llamar a `st7796_init()` por separado antes de dibujar. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Rellena toda la pantalla con un color RGB565 sólido. Envía un volcado de una fila de ancho por cada fila (480 llamadas en modo vertical). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Dibuja un carácter de 11×21 en `(x, y)` con los colores de primer plano y de fondo. Los caracteres no imprimibles se sustituyen por `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Dibuja una cadena terminada en nulo de izquierda a derecha. Se detiene cuando el siguiente carácter excedería `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Dibuja una línea horizontal de ancho `w` que comienza en `(x, y)`. Una sola llamada a `gfx_flush()`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Dibuja una línea vertical de altura `h` que comienza en `(x, y)`. Envía **un píxel por llamada a flush** — evite líneas muy altas en rutas críticas de rendimiento. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Dibuja el contorno de un rectángulo hueco usando 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Dibuja un rectángulo relleno sólido, un volcado de una fila de ancho por cada fila. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Requiere `ENABLE_SNAPSHOT`)* Abre un archivo de captura en bruto. Devuelve `false` si ya se está capturando o si el archivo no se puede crear. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Requiere `ENABLE_SNAPSHOT`)* Cierra el archivo de captura. Devuelve `false` si no se está capturando actualmente. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Requiere `ENABLE_SNAPSHOT`)* Devuelve `true` si hay un archivo de instantánea abierto actualmente. |

### API del controlador (st7796.h)

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `st7796_init` | `esp_err_t st7796_init(void)` | Configura los pines GPIO, inicializa el bus SPI y el dispositivo en SPI3_HOST, y ejecuta la secuencia de arranque de ST7796. Devuelve `ESP_OK` si tiene éxito. |
| `st7796_backlight` | `void st7796_backlight(bool on)` | Habilita (`true`) o deshabilita (`false`) el GPIO de la retroiluminación del TFT (GPIO 48). |
| `st7796_flush` | `void st7796_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Establece la ventana de direcciones CASET/RASET y transmite `len` píxeles RGB565 en bloques DMA de 4096 bytes. Los datos deben estar ya en orden de bytes big-endian de SPI. |

Las funciones estáticas `lcd_cmd()`, `lcd_data()` y `lcd_data_byte()` son internas de `st7796.c` y no forman parte de la interfaz pública.

---

## Flujo de datos

### Ruta de renderizado normal

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant S as ESP-IDF SPI
    participant D as ST7796 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop para cada fila
        G->>G: intercambiar los bytes del color en line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>ST: st7796_flush(x0, y0, x1, y1, data, len)
        ST->>S: lcd_cmd(0x2A) - CASET (dirección de columna)
        ST->>S: lcd_data(col_data, 4)
        ST->>S: lcd_cmd(0x2B) - RASET (dirección de fila)
        ST->>S: lcd_data(row_data, 4)
        ST->>S: lcd_cmd(0x2C) - RAMWR (escritura de memoria)
        loop bloques de 4096 bytes
            ST->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Ruta de captura de instantánea

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant ST as st7796.c
    participant SD as Archivo de la tarjeta SD

    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>SD: fopen() → escribir la cabecera de 8 bytes (ancho=320, alto=480 LE) → rellenar previamente con 307,200 bytes cero
    G-->>M: true

    note over M: Comienza el redibujado completo de la pantalla

    loop en cada llamada de dibujo
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>ST: st7796_flush(…) - pantalla actualizada
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek al desplazamiento de fila → deshacer el intercambio de bytes → fwrite de píxeles
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Archivo RAW listo para snap2png.py
```

---

## Formato del archivo de instantánea

El archivo de instantánea sin procesar que generan `gfx_snapshot_begin` / `gfx_snapshot_end` tiene el siguiente diseño binario:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (320 in default portrait mode)
4        4        uint32 LE     Screen height (480 in default portrait mode)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Tamaño total del archivo** (320×480 en modo vertical): `8 + 320 × 480 × 2 = 307,208 bytes`

La función `snap_write()` revierte el intercambio de bytes big-endian de SPI que aplican las funciones de dibujo de `gfx.c` antes de escribir en el archivo, de modo que los valores almacenados son RGB565 con orden de bytes nativo, tal como los consumen las herramientas de imagen estándar:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

El script `snap2png.py` de [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) lee este formato y produce un archivo PNG estándar.

---

## Secuencia de inicialización de ST7796

`st7796_init()` configura GPIO y SPI antes de ejecutar la secuencia de registros de arranque de ST7796:

```mermaid
flowchart TD
    A["Configuración de GPIO\nDC(40) + LED(48) + RST(45) como OUTPUT\nRetroiluminación desactivada durante la inicialización"] --> B
    B["spi_bus_free(SPI3_HOST)\nSe limpia el estado SPI obsoleto del firmware anterior"] --> C
    C["spi_bus_initialize(SPI3_HOST, DMA_AUTO)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = 20 MHz, CS = GPIO 41"] --> E
    E["RST bajo 10 ms → RST alto\n⏱ retardo 120 ms"] --> F
    F["CMD 0x11 - Salida de suspensión\n⏱ retardo 120 ms"] --> G
    G["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMADCTL - define la orientación (predeterminado: 0x48 vertical)"] --> H
    H["CMD 0x3A + 0x55\nFormato de píxel = 16-bit RGB565"] --> I
    I["CMD 0xF0 + 0xC3\nDesbloquea el conjunto de comandos de extensión 2"] --> J
    J["CMD 0xE0 - Gamma positiva (14 bytes)"] --> K
    K["CMD 0xE1 - Gamma negativa (14 bytes)"] --> L
    L["CMD 0xF0 + 0x3C\nBloquea el conjunto de comandos de extensión 2"] --> M
    M["CMD 0x29 - Pantalla activada\n⏱ retardo 50 ms"] --> N
    N["Inicio completado\nEl llamador invoca st7796_backlight(true)"]
```

**Mapa de rotación (`SCREEN_ROTATION` → byte MADCTL):**

| `SCREEN_ROTATION` | MADCTL | Tamaño lógico | Orientación |
|:-----------------:|--------|:------------:|-------------|
| `0` | `0x28` | 480 × 320 | Apaisado |
| `1` (**predeterminado**) | `0x48` | **320 × 480** | **Vertical** |
| `2` | `0xE8` | 480 × 320 | Apaisado invertido |
| `3` | `0x88` | 320 × 480 | Vertical invertido |

> ⚠️ El modo vertical predeterminado (`SCREEN_ROTATION = 1`) coincide con la orientación del conjunto de recursos de interfaz `res_480_320` que utiliza el firmware principal. Se obtuvo a partir de valores confirmados por hardware para la misma combinación GT911+ST7796 en `esp32_3248s035c` y **aún no se ha confirmado de forma independiente en el hardware de esta placa en concreto**.

---

## Diseño de memoria

Este módulo está diseñado para funcionar dentro del presupuesto de DRAM limitado de la aplicación de fábrica (sin pila WiFi, sin Bluetooth).

```mermaid
graph LR
    subgraph Static_BSS["Estático / BSS - coste nulo del heap"]
        LB["line_buf[SCREEN_WIDTH]\n320 × 2 = 640 bytes\nReutilizado en TODAS las llamadas de dibujo"]
        SF["s_snap_file  FILE*\nSolo ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Pila - asignada en cada llamada, liberada al retornar"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n11 × 21 × 2 = 462 bytes\nSolo gfx_draw_char"]
        TX["spi_transaction_t  ~32 bytes\nbucle interno de st7796_flush"]
    end
```

**Se cumplen las restricciones clave:**

- No hay `malloc()` / `new` en ninguna ruta de dibujo.
- `char_buf` (462 bytes) es la mayor asignación de pila por llamada; se queda dentro del límite seguro de 512 bytes definido en la [guía de restricciones de memoria](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) del proyecto.
- `line_buf` es un estático de nivel de módulo: el mismo búfer se reutiliza en cada fila de cada operación de relleno o borrado, lo que elimina tanto la sobrecarga de asignación como el riesgo de fragmentación.
- `snap_write()` usa `fseek`/`fwrite` en un bucle ajustado píxel a píxel sin ningún búfer intermedio en el heap; el búfer interno de la tarjeta SD se encarga de la eficiencia de las E/S.

---

## Configuración de hardware

Todas las asignaciones de pines y la geometría de la pantalla se resuelven en tiempo de compilación a partir de `hw_config.h`. La aplicación de fábrica no admite la reconfiguración en tiempo de ejecución.

### Pantalla SPI ST7796 (SPI3_HOST)

| Macro | GPIO | Propósito |
|-------|------|---------|
| `TFT_HOST` | `SPI3_HOST` | Periférico SPI |
| `TFT_CS` | 41 | Selección de chip (activo bajo) |
| `TFT_DC` | 40 | Selección de datos/comando (bajo = comando, alto = datos) |
| `TFT_MOSI` | 38 | Salida de datos SPI hacia la pantalla |
| `TFT_CLK` | 39 | Reloj SPI |
| `TFT_MISO` | NC | Sin conexión — el panel solo admite escritura |
| `TFT_RST` | 45 | Reinicio por hardware (también compartido con el RST del táctil GT911) |
| `TFT_LED` | 48 | Activación de la retroiluminación (activo alto) |
| `TFT_SPI_FREQ_HZ` | — | 20 MHz (conservador; 40 MHz es el objetivo del firmware principal) |

### Dimensiones de la pantalla

| Macro | Vertical (predeterminado) | Horizontal |
|-------|--------------------|-----------|
| `SCREEN_WIDTH` | 320 | 480 |
| `SCREEN_HEIGHT` | 480 | 320 |
| `SCREEN_ROTATION` | 1 | 0 o 2 |

### Controlador táctil (GT911, I2C) — para contexto

El controlador táctil GT911 comparte la línea `TFT_RST` (GPIO 45). Como `st7796_init()` ya conmuta RST de bajo a alto para reiniciar el panel ST7796, no se necesita un reinicio por hardware aparte del GT911. El táctil se gestiona en [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) y no forma parte de este módulo de pantalla.

### Periféricos no poblados

Los botones (`BUTTON_1/2/3_PIN`), el zumbador (`BUZZER_PIN`) y el codificador (`ENCODER_A/B_PIN`) son todos `GPIO_NUM_NC`: esta placa solo dispone de táctil.

---

## Codificación de color y orden de bytes

Comprender el canal de intercambio de bytes es importante al leer o modificar el código de renderizado:

```mermaid
flowchart LR
    APP["Color de la aplicación\nRGB565 con el endian del host\np. ej. COLOR_RED = 0xF800"]
    -->|"swapped = (color >> 8) | (color << 8)\nse aplica una vez por color, antes de rellenar line_buf"| LBUF
    LBUF["line_buf[]\nRGB565 big-endian\n(formato de transmisión ST7796)"]
    -->|"st7796_flush():\nspi_device_polling_transmit"| PANEL
    PANEL["TFT ST7796\nrecibe RGB565 big-endian\ndesde SPI MOSI"]

    LBUF -->|"snap_write():\nnative = (sw >> 8) | (sw << 8)\nfwrite(&native, …)"| FILE
    FILE["Archivo en la SD\nRGB565 con el endian nativo\n(legible directamente por herramientas de imagen)"]
```

El intercambio de bytes en `gfx.c` se aplica una sola vez, antes de rellenar `line_buf` o `char_buf`. Como `line_buf` se reutiliza en varias llamadas de fila (p. ej., `gfx_fill_rect` llama a `gfx_flush` H veces con el mismo búfer), el intercambio solo se produce durante la inicialización del búfer, no en cada vaciado, lo que evita el error de doble intercambio que surgiría si el controlador volviera a intercambiar en el propio búfer. A diferencia de algunos controladores de placa RGB en paralelo (p. ej., `esp32s3_8048s043c`), `st7796_flush()` transmite los datos de píxeles directamente a SPI sin ninguna manipulación adicional de bytes.

---

## Relaciones entre módulos

```mermaid
graph LR
    Main["esp32s3_bzm_tft35_gt911_factory_app_main\n(main.c - menú, acciones, disparo de instantánea)"]
    Display["esp32s3_bzm_tft35_gt911_factory_app_display\ngfx.c + st7796.c"]
    Storage["esp32s3_bzm_tft35_gt911_factory_app_storage\nsdcard.c"]
    Input["esp32s3_bzm_tft35_gt911_factory_app_input\ntouch.c · buttons.c · encoder.c · buzzer.c"]
    Tools["esp32s3_bzm_tft35_gt911_factory_app_tools\nsnap2png.py · flash_all.py · …"]
    BSP["esp32s3_bzm_tft35_gt911_bsp\nboard_init.c (LVGL + tiempo de ejecución de esp_lcd)"]
    SPIDrivers["display_spi_drivers\nhardware/common/drivers/disp_st7796/"]

    Main -->|"API gfx_*"| Display
    Main -->|"sdcard_mount() antes de\nque la ruta del archivo de instantánea sea válida"| Storage
    Main --> Input
    Tools -.->|"snap2png.py consume\nlos archivos .raw de la SD"| Storage

    Display -.->|"Mismo panel físico,\ndistinta pila de controladores"| BSP
    BSP -.->|"El tiempo de ejecución de producción\nusa esp_lcd + LVGL"| SPIDrivers

    style Display fill:#f0f4ff,stroke:#3366cc,stroke-width:2px
```

| Módulo | Relación |
|---|---|
| [`esp32s3_bzm_tft35_gt911_factory_app_main`](esp32s3_bzm_tft35_gt911_factory_app_main.md) | **Consumidor** — llama a todas las funciones `gfx_*` para renderizar la interfaz de usuario de fábrica; orquesta el ciclo de vida de la instantánea (`gfx_snapshot_begin` → redibujado completo → `gfx_snapshot_end`) |
| [`esp32s3_bzm_tft35_gt911_factory_app_storage`](esp32s3_bzm_tft35_gt911_factory_app_storage.md) | **Par** — monta la tarjeta SD (`/sdcard`) para que las rutas de los archivos de instantánea (p. ej., `/sdcard/snap000.raw`) sean válidas antes de que se llame a `gfx_snapshot_begin()` |
| [`esp32s3_bzm_tft35_gt911_factory_app_input`](esp32s3_bzm_tft35_gt911_factory_app_input.md) | **Par** — gestiona el táctil capacitivo GT911, los botones, el codificador y el zumbador; comparte el GPIO `TFT_RST` (GPIO 45) con el reinicio de la pantalla ST7796 |
| [`esp32s3_bzm_tft35_gt911_factory_app_tools`](esp32s3_bzm_tft35_gt911_factory_app_tools.md) | **Utilería** — `snap2png.py` convierte las instantáneas `.raw` escritas por este módulo en archivos PNG |
| [`esp32s3_bzm_tft35_gt911_bsp`](esp32s3_bzm_tft35_gt911_bsp.md) | **Paralelo** — el BSP controla el mismo panel físico ST7796 en el firmware principal del mando CNC mediante el framework `esp_lcd` + LVGL; este módulo de fábrica proporciona un controlador totalmente independiente y más sencillo |
| [`display_spi_drivers`](display_spi_drivers.md) | **Equivalente en producción** — `hardware/common/drivers/disp_st7796/st7796.c` es el controlador ST7796 de producción que utiliza el BSP; `st7796.c` en este módulo reimplementa la misma secuencia de inicialización sin la cadena de dependencias de `esp_lcd`/ESP3D-X |

### Comparación con otros módulos de pantalla de fábrica

La API de `gfx.c` es idéntica (los mismos nombres de función, la misma macro `GFX_RGB565`, las mismas constantes `COLOR_*`, el mismo protocolo de instantáneas) en todos los módulos de pantalla de fábrica basados en SPI de este repositorio. Solo difiere el archivo del controlador de hardware subyacente:

| Módulo de placa | IC de pantalla | Interfaz | Archivo del controlador |
|---|---|---|---|
| **esp32s3_bzm_tft35_gt911** *(este)* | ST7796 | SPI3, 20 MHz | `st7796.c` |
| [`pibot_pendant_v1_0`](pibot_pendant_v1_0_factory_app_display.md) | ILI9341 | SPI | `ili9341.c` |
| [`esp32_3248s035r`](esp32_3248s035r_factory.md) | ST7796 | SPI | `st7796.c` |
| [`esp32_3248s035c`](esp32_3248s035c_factory.md) | ST7796 | SPI | `st7796.c` (solo escritura) |
| [`esp32s3_8048s043c`](esp32s3_8048s043c_factory.md) | ST7262 | RGB en paralelo | `st7262.c` |
| [`esp32s3_8048s050c`](esp32s3_8048s050c_factory.md) | ST7262 | RGB en paralelo | `st7262.c` |
| [`esp32s3_8048s070c`](esp32s3_8048s070c_factory_app_display.md) | EK9716 | RGB en paralelo | `ek9716.c` |

El tamaño de los glifos de la fuente sí varía según la placa: esta placa utiliza una fuente de **11×21** (más ancha que la 8×16 de `pibot_pendant_v1_0` y la 12×24 de `esp32s3_8048s070c`), ajustada al ancho de 320 píxeles en modo vertical.

---

## Decisiones de diseño clave

### Sin dependencia de `esp_lcd`

La aplicación de fábrica debe ser mínima y estar libre del árbol de componentes del firmware principal. `st7796.c` utiliza únicamente el controlador maestro SPI estándar de ESP-IDF (`driver/spi_master.h`) y la API GPIO estándar: ni `esp_lcd`, ni `esp3d_log`, ni LVGL.

### El búfer de línea estático evita la fragmentación del heap

`line_buf[SCREEN_WIDTH]` se asigna estáticamente en el ámbito del módulo. Todas las operaciones de relleno (`gfx_clear`, `gfx_fill_rect`, `gfx_hline`) rellenan el búfer una sola vez y lo reutilizan en varias llamadas de vaciado por fila. Esto evita la fragmentación del heap en un entorno con recursos limitados y evita cálculos repetidos de color e intercambio de bytes.

### Transmisión por sondeo frente a SPI por interrupción

Se utiliza `spi_device_polling_transmit()` en todo el módulo. La aplicación de fábrica es de un solo hilo y no se beneficia del SPI encolado/asíncrono: el sondeo evita la sobrecarga de tareas de FreeRTOS en transferencias cortas y hace que la secuencia de transferencia sea totalmente predecible.

### Protección contra la reinicialización del bus SPI

`spi_bus_free(SPI3_HOST)` se llama sin condiciones antes de `spi_bus_initialize()`. Esto cubre el caso habitual en el que SPI3 conserva el estado del controlador `disp_st7796` del firmware principal tras un reinicio por software hacia la partición de fábrica.

### Bloques DMA de 4096 bytes

`st7796_flush()` divide las cargas de píxeles grandes en bloques de 4096 bytes. Esto se mantiene dentro de los límites de tamaño de transferencia del hardware DMA SPI independientemente del área de píxeles que se esté escribiendo.

### Estrategia de precarga de la instantánea

El archivo de instantánea se precarga con 307.200 bytes cero (negro) en el momento de `gfx_snapshot_begin()`. Esto garantiza que cualquier región de la pantalla que no se vuelva a dibujar explícitamente durante la ventana de captura aparezca como negra en lugar de contener datos obsoletos o sin inicializar, algo crítico porque no hay un búfer de fotograma en RAM del que copiar.

### Pin RST compartido con el controlador táctil

El GPIO 45 es la línea de reinicio por hardware tanto para el panel ST7796 como para el controlador táctil GT911. La conmutación de `st7796_init()` (RST bajo → alto) reinicia ambos circuitos integrados simultáneamente. No se emite un reinicio táctil separado, lo que simplifica la inicialización y coincide con el patrón utilizado en las placas `esp32_3248s035c`/`esp32_3248s035r`.
