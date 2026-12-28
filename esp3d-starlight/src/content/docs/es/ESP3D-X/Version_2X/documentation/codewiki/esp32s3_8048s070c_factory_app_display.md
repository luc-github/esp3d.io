---
title: "esp32s3_8048s070c_factory_app_display"
---

# esp32s3_8048s070c_factory_app_display

Subsistema de pantalla para la aplicación Factory de la placa ESP32-S3 8048S070C. Proporciona una API de gráficos por software ligera (`gfx.c`) respaldada por un controlador delgado de panel EK9716 RGB en paralelo (`ek9716.c`), que maneja una pantalla táctil capacitiva de 7 pulgadas 800×480 durante las pruebas de fábrica, la grabación del firmware y las operaciones de actualización con tarjeta SD.

---

## Tabla de contenidos

1. [Descripción general del módulo](#descripción-general-del-módulo)
2. [Arquitectura](#arquitectura)
3. [Descripción de los componentes](#descripción-de-los-componentes)
   - [gfx — API de gráficos](#gfx--api-de-gráficos)
   - [ek9716 — Envoltura del controlador del panel RGB](#ek9716--envoltorio-del-controlador-del-panel-rgb)
   - [font12x24 — Fuente de mapa de bits](#font12x24--fuente-de-mapa-de-bits)
   - [hw_config — Constantes de hardware](#hw_config--constantes-de-hardware)
4. [Flujo de datos](#flujo-de-datos)
5. [Canalización de color y convención de intercambio de bytes](#canal-de-color-y-convención-de-intercambio-de-bytes)
6. [Función de instantánea](#función-de-instantáneas)
7. [Referencia de la API](#referencia-de-la-api)
8. [Decisiones de diseño clave](#decisiones-de-diseño-clave)
9. [Dependencias y módulos relacionados](#dependencias-y-módulos-relacionados)

---

## Descripción general del módulo

Este módulo cubre dos archivos de origen y sus cabeceras:

| Archivo | Función |
|------|------|
| `Factory/main/gfx.c` + `gfx.h` | API pública de dibujo: borrar, texto, líneas, rectángulos, instantánea |
| `Factory/main/ek9716.c` + `ek9716.h` | Controlador de panel RGB en paralelo: init, retroiluminación, volcado de píxeles |
| `Factory/main/font12x24.c` + `font12x24.h` | Fuente de mapa de bits 12×24 autogenerada (ASCII 0x20–0x7E) |
| `Factory/main/hw_config.h` | Definiciones de pines específicas de la placa y dimensiones de la pantalla |

**Destino de hardware:** ESP32-S3, panel EK9716 RGB de 800×480 (apaisado nativo, paralelo de 16 bits), táctil capacitivo GT911 (I²C), tarjeta SD (SPI).

**Contexto:** La aplicación Factory es una aplicación ESP-IDF independiente grabada en una partición de fábrica dedicada. Se ejecuta antes del firmware principal del mando CNC y proporciona un menú de recuperación/actualización. Este módulo de pantalla renderiza ese menú completamente en C sin dependencia de LVGL; consulte [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) para la lógica del menú que llama a estas funciones.

---

## Arquitectura

```mermaid
graph TD
    A["esp32s3_8048s070c_factory_app_main\n(main.c - menú, acciones)"]
    B["gfx.c\n(API de dibujo)"]
    C["ek9716.c\n(Wrapper del controlador de panel RGB)"]
    D["disp_ek9716\n(Componente compartido del controlador de hardware)"]
    E["esp_lcd_rgb_panel\n(ESP-IDF, framebuffer de PSRAM)"]
    F["font12x24.c\n(Fuente de mapa de bits)"]
    G["hw_config.h\n(Pines, SCREEN_WIDTH/HEIGHT)"]
    H["Tarjeta SD\n(Archivos .raw de instantáneas)"]

    A -->|"gfx_clear / gfx_draw_string\ngfx_fill_rect / gfx_rect\ngfx_snapshot_begin/end"| B
    B -->|"gfx_flush()\n(wrapper interno)"| C
    B -->|"font12x24_get_glyph()"| F
    B -->|"SCREEN_WIDTH / SCREEN_HEIGHT"| G
    C -->|"disp_ek9716_configure()\nesp_lcd_panel_draw_bitmap()"| D
    D --> E
    C -->|"gpio_set_level(TFT_LED)"| G
    B -.->|"ENABLE_SNAPSHOT\nsnap_write()"| H

    style H stroke-dasharray: 5 5
```

---

## Descripción de los componentes

### gfx — API de gráficos

**Archivo:** `boards/esp32s3_8048s070c/Factory/main/gfx.c`

Superficie de dibujo pública de la aplicación Factory. Todas las llamadas de dibujo siguen el mismo patrón:

1. Aplicar el recorte de pantalla.
2. Construir una fila de píxeles RGB565 en orden big-endian en un búfer de línea estático de 800 píxeles.
3. Llamar al envoltorio interno `gfx_flush()`, que reenvía a `ek9716_flush()` y, cuando la captura de instantáneas está activa, también llama a `snap_write()`.

**Recursos estáticos:**

```c
static uint16_t line_buf[SCREEN_WIDTH];   /* 800 × 2 = 1 600 bytes, reused per row */
static FILE    *s_snap_file = NULL;       /* NULL when not capturing (ENABLE_SNAPSHOT only) */
```

`gfx_init()` está vacío de forma deliberada: la inicialización corresponde al controlador del panel (`ek9716_init()`), que se llama desde `main.c` antes de `gfx_init()`.

---

### ek9716 — Envoltorio del controlador del panel RGB

**Archivo:** `boards/esp32s3_8048s070c/Factory/main/ek9716.c`

Un envoltorio ligero sobre el componente compartido `hardware/drivers_video_rgb/disp_ek9716` (el mismo controlador que usa el firmware principal del mando). Responsabilidades principales:

- Configurar `esp_lcd_rgb_panel` con los parámetros de temporización exactos de la placa (HSYNC, VSYNC, DE, PCLK, 16 pines de datos).
- Controlar el GPIO de la retroiluminación (solo encendido/apagado; no se necesita atenuación PWM para un menú de recuperación).
- Recibir datos de píxeles RGB565 en orden big-endian desde `gfx.c`, intercambiar los bytes al orden nativo y escribirlos en el búfer de imagen respaldado por la PSRAM mediante `esp_lcd_panel_draw_bitmap()`.

**Recursos estáticos:**

```c
static esp_lcd_panel_handle_t s_panel = NULL;
static uint16_t scratch[SCREEN_WIDTH];    /* byte-swap scratch buffer, prevents in-place aliasing */
```

**Parámetros de temporización clave para el panel EK9716 de 7":**

| Parámetro | Valor |
|-----------|-------|
| Reloj de píxeles | 12 MHz |
| Resolución | 800 × 480 |
| Pulso HSYNC / back porch / front porch | 30 / 16 / 210 |
| Pulso VSYNC / back porch / front porch | 13 / 10 / 22 |
| Flanco activo de PCLK | Negativo |
| Ubicación del búfer de fotogramas | PSRAM (`fb_in_psram = true`) |

> **Nota sobre el reloj de píxeles:** El comentario en `hw_config.h` indica 12 MHz como un valor de primer intento. Si tras la grabación inicial aparece el síntoma de un "clean horizontal screen shift" (desplazamiento horizontal limpio de la pantalla), reduzca la frecuencia (p. ej. a 11 MHz o 10 MHz): es el mismo patrón de diagnóstico observado en `esp32s3_8048s050c`. Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer la metodología general de diagnóstico de orientación/temporización.

---

### font12x24 — Fuente de mapa de bits

**Archivo:** `boards/esp32s3_8048s070c/Factory/main/font12x24.c` (generado automáticamente)

| Propiedad | Valor |
|----------|-------|
| Tamaño de glifo | 12 × 24 píxeles |
| Bytes por glifo | 48 (24 filas × 2 bytes/fila) |
| Rango de caracteres | ASCII 0x20 (espacio) – 0x7E (`~`) |
| Orden de bits | MSB primero dentro de cada byte |

Los caracteres fuera del rango imprimible se sustituyen por `?` mediante `gfx_draw_char()`. Los datos de la fuente se compilan en la memoria flash del firmware, no se cargan desde la tarjeta SD. Regénerela con `Factory/tools/generate_font/generate_font.py` (consulte [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md)).

---

### hw_config — Constantes de hardware

**Archivo:** `boards/esp32s3_8048s070c/Factory/main/hw_config.h`

Define toda la configuración de hardware específica de la placa que utilizan `gfx.c`, `ek9716.c`, `touch.c`, `sdcard.c`, `buttons.c` y `buzzer.c`.

**Constantes de pantalla (utilizadas por gfx.c):**

```c
#define SCREEN_WIDTH   800
#define SCREEN_HEIGHT  480
```

A diferencia de la placa 4827s043c (que tiene un montaje de panel rotado 90° y requiere constantes de dimensiones físicas/lógicas separadas), este panel es nativo horizontal. Las dimensiones físicas y lógicas son idénticas — `DISP_EK9716_ORIENTATION_LANDSCAPE` es una transferencia directa pura, sin transformaciones `swap_xy` ni de espejo.

**Resumen de pines periféricos:**

| Periférico | Notas |
|------------|-------|
| Panel RGB | 16 pines de datos (GPIO 1–48), HSYNC(39)/VSYNC(40)/DE(41)/PCLK(42), retroiluminación GPIO 2 |
| Táctil (GT911) | I²C0, SDA=19, SCL=20, RST=38, INT=NC (el pin de interrupción no está conectado de forma predeterminada) |
| Tarjeta SD | SPI2, MISO=13, MOSI=11, CLK=12, CS=10, 20 MHz |
| Botones | No poblados (GPIO_NUM_NC) |
| Zumbador | No poblado (GPIO_NUM_NC) |
| Codificador | No poblado (GPIO_NUM_NC) |

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant E as ek9716.c
    participant P as esp_lcd_rgb_panel<br/>(PSRAM FB)
    participant S as Tarjeta SD<br/>(instantánea)

    M->>G: gfx_clear(COLOR_BLACK)
    loop para cada fila y = 0..479
        G->>G: rellenar line_buf[800] con el color intercambiado a big-endian
        G->>E: gfx_flush(0, y, 799, y, line_buf, 800)
        E->>E: intercambiar los bytes de line_buf → scratch[800]
        E->>P: esp_lcd_panel_draw_bitmap(x0,y0, x1+1,y1+1, scratch)
    end

    M->>G: gfx_draw_string(x, y, "Update?", WHITE, BLACK)
    loop para cada carácter c
        G->>G: font12x24_get_glyph(c) → mapa de bits de 48 bytes
        G->>G: expandir el glifo en char_buf[288 píxeles]
        G->>E: gfx_flush(x, y, x+11, y+23, char_buf, 288)
        E->>E: intercambiar los bytes en scratch, draw_bitmap
        E->>P: esp_lcd_panel_draw_bitmap(...)
    end

    Note over M,S: Captura de instantánea (ENABLE_SNAPSHOT)
    M->>G: gfx_snapshot_begin("/sdcard/snap000.raw")
    G->>S: fopen → escribir una cabecera de 8 bytes → prellenar 768000 bytes con ceros
    M->>G: gfx_fill_rect(...) [redibujo completo]
    G->>E: gfx_flush(...)
    G->>S: snap_write() - intercambio de bytes de vuelta a nativo, fseek+fwrite por fila
    M->>G: gfx_snapshot_end()
    G->>S: fclose
```

---

## Canal de color y convención de intercambio de bytes

Dos operaciones de intercambio de bytes atraviesan toda la pila. Se cancelan mutuamente en la ruta de la pantalla, pero cada una cumple un propósito arquitectónico distinto:

```mermaid
graph LR
    A["gfx.c - quien llama\nRGB565 nativo\np. ej. COLOR_WHITE = 0xFFFF"]
    B["gfx.c - line_buf\nIntercambio a big-endian aplicado\n(convenio SPI, compartido\nentre todas las placas)"]
    C["ek9716.c - scratch\nEndianness nativo restaurado\n(el panel RGB necesita nativo)"]
    D["Framebuffer de PSRAM\nRGB565 nativo"]
    E["Panel físico EK9716\nBus paralelo de 16 bits"]

    A -->|"swapped = (color>>8)|(color<<8)"| B
    B -->|"native = (sw>>8)|(sw<<8)\nen ek9716_flush()"| C
    C --> D
    D --> E
```

**¿Por qué big-endian en `gfx.c`?** El archivo `gfx.c` es una convención compartida que se utiliza en todas las placas de este repositorio. Los paneles basados en SPI (ILI9341, ST7796, etc.) transmiten los bytes con el MSB primero y los controladores del panel esperan RGB565 big-endian, por lo que `gfx.c` aplica el intercambio una sola vez y todos los controladores de placa basados en SPI reciben el orden de bytes correcto de forma transparente. Para esta placa paralela RGB, `ek9716.c` invierte el intercambio antes de llamar a `esp_lcd_panel_draw_bitmap()`.

**¿Por qué un búfer de trabajo separado en `ek9716.c`?** `gfx_hline()`, `gfx_fill_rect()` y `gfx_clear()` rellenan `line_buf` una vez y llaman a `gfx_flush()` una vez por fila con el *mismo puntero de búfer*. Si `ek9716_flush()` intercambiara los bytes en el sitio, la segunda llamada de fila recibiría datos ya intercambiados y los volvería a intercambiar, lo que produciría filas con colores incorrectos alternadas. El `scratch[SCREEN_WIDTH]` estático en `ek9716.c` escribe en un búfer separado, dejando `line_buf` sin cambios entre filas. Esto se identificó por primera vez en la implementación `ili9485.c` de la placa `esp32s3_4827s043c`.

**Intercambio de bytes de la instantánea:** `snap_write()` en `gfx.c` recibe datos big-endian desde el búfer de líneas propio de `gfx.c` e invierte el intercambio antes de escribir en el archivo:

```c
uint16_t native = (sw >> 8) | (sw << 8);
fwrite(&native, sizeof(uint16_t), 1, s_snap_file);
```

Esto garantiza que el archivo de instantánea `.raw` contenga RGB565 con el orden de bytes nativo, como espera `snap2png.py`.

---

## Función de instantáneas

El sistema de instantáneas captura una captura de pantalla binaria en la tarjeta SD durante un ciclo de redibujado de pantalla completa. Se compila condicionalmente con la marca de preprocesador `ENABLE_SNAPSHOT`.

### Formato del archivo

```
Offset    Size    Content
------    ----    -------
0         4       Width  (uint32_t, little-endian) — always 800
4         4       Height (uint32_t, little-endian) — always 480
8         N×2     Raw RGB565 pixels (native/little-endian, row-major)
                  N = 800 × 480 = 384 000 pixels → 768 000 bytes
Total             768 008 bytes per snapshot
```

### Ciclo de vida de la captura

```mermaid
stateDiagram-v2
    [*] --> Idle : s_snap_file == NULL
    Idle --> Capturing : gfx_snapshot_begin(filepath)\nfopen → escribir una cabecera de 8 bytes\n→ rellenar previamente con 768 000 bytes cero
    Capturing --> Capturing : Cada llamada a gfx_flush() invoca a snap_write()\n(se escriben los píxeles en el desplazamiento de archivo calculado por fila)
    Capturing --> Idle : gfx_snapshot_end() → fclose
    Idle --> [*]
```

**Patrón de uso previsto** (orquestado por `main.c`):
1. Montar la tarjeta SD (mediante `sdcard_mount()`).
2. Buscar el nombre de archivo de instantánea disponible siguiente (`snap_find_next_number()` en `main.c`).
3. Llamar a `gfx_snapshot_begin("/sdcard/snap000.raw")`.
4. Realizar un **redibujado completo** del estado de pantalla deseado — los ceros prellenados implican que cualquier región que no se redibuje durante esta ventana aparecerá en negro.
5. Llamar a `gfx_snapshot_end()`.
6. El archivo queda legible de inmediato en la tarjeta SD.

`gfx_snapshot_is_capturing()` permite a quien llama comprobar el estado de la captura sin acceder al puntero interno `s_snap_file` — se usa en `main.c` para proteger las funciones `snapshot_check()` / `snapshot_take()`.

### Conversión a PNG

Herramienta: `boards/esp32s3_8048s070c/Factory/tools/raw2png/snap2png.py`

```bash
# Single file
python snap2png.py snap000.raw

# Batch — all .raw files in current directory
python snap2png.py snap*.raw

# Custom output path
python snap2png.py snap000.raw -o screenshot.png
```

Requisitos: `pip install Pillow`

La herramienta decodifica RGB565 → RGB888 en orden nativo (con expansión de canales de 5 y 6 bits) para cada píxel y guarda un PNG estándar. Consulte [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) para ver el inventario completo de herramientas.

---

## Referencia de la API

### gfx.h — API pública de dibujo

Todas las coordenadas están en píxeles. El origen (0, 0) es la esquina superior izquierda. Todas las funciones recortan de forma silenciosa a los límites de la pantalla (0–799 × 0–479). Los colores son valores RGB565 expresados en el orden nativo natural de quien realiza la llamada.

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
| `gfx_init` | `void gfx_init(void)` | Marcador de posición sin operación. Debe llamarse después de `ek9716_init()`. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Rellena la pantalla completa de 800×480. Envía 480 llamadas a flush (una por fila). |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Dibuja un carácter ASCII de 12×24 px. Un `c` fuera de rango se dibuja como `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Dibuja una cadena terminada en nulo de izquierda a derecha; se detiene en el borde derecho de la pantalla. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Línea horizontal de `w` píxeles que comienza en (`x`, `y`). |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Línea vertical de `h` píxeles. **Una `gfx_flush()` por fila de píxeles**: evite líneas muy altas en rutas críticas de rendimiento. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Contorno de rectángulo hueco; compuesto por 2 hlines + 2 vlines. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Rectángulo relleno sólido; envía `h` llamadas a flush de ancho de fila. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(ENABLE_SNAPSHOT)* Abre el archivo de instantánea, escribe la cabecera y lo rellena previamente de negro. Devuelve `false` si no se puede crear el archivo o si la captura ya está activa. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(ENABLE_SNAPSHOT)* Cierra el archivo de instantánea. Devuelve `false` si no hay ninguna captura en curso. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(ENABLE_SNAPSHOT)* Devuelve `true` mientras el archivo de instantánea esté abierto. |

### ek9716.h — API del controlador del panel

```c
esp_err_t ek9716_init(void);
void      ek9716_backlight(bool on);
void      ek9716_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1,
                        const uint16_t *data, size_t len);
```

`ek9716_init()` debe llamarse desde `app_main()` antes de cualquier llamada a `gfx_*`. `ek9716_flush()` es un detalle interno de implementación que solo llama `gfx.c`; no está pensado para llamarse directamente desde `main.c`. El parámetro `len` es un **número de píxeles**, no un número de bytes.

---

## Decisiones de diseño clave

### Apaisado nativo — sin división física/lógica

El panel EK9716 está montado en su orientación apaisada natural. `SCREEN_WIDTH` = `TFT_PANEL_PHYSICAL_WIDTH` = 800 y `SCREEN_HEIGHT` = `TFT_PANEL_PHYSICAL_HEIGHT` = 480. `DISP_EK9716_ORIENTATION_LANDSCAPE` no aplica ningún `swap_xy` ni espejo — es una simple pasada directa. Esto contrasta con `esp32s3_4827s043c`, donde el panel de 4.3" está rotado 90° en la PCB y requiere una división de dimensiones física/lógica. Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer el modelo matemático completo de orientación y rotación.

### Framebuffer en PSRAM (interfaz paralela RGB)

`esp_lcd_rgb_panel` requiere un framebuffer persistente en la PSRAM (`fb_in_psram = true`). El motor DMA escanea este búfer de forma continua para alimentar el bus paralelo RGB — no existe un comando "send region" como en los paneles SPI. `esp_lcd_panel_draw_bitmap()` copia los nuevos píxeles en el búfer de la PSRAM y la pantalla recoge los cambios en el siguiente escaneo de fotograma. Esto también implica que se utiliza un único framebuffer (sin doble búfer) para mantener el consumo de PSRAM dentro de los límites.

### Convención de `gfx.c` compartida en todas las placas

La API de `gfx.c` y su convención interna big-endian son idénticas byte a byte en todas las placas de este repositorio que tienen un módulo de pantalla para la app de fábrica (pibot_pendant_v1_0, esp32s3_4827s043c, esp32s3_8048s043c, esp32s3_8048s050c, etc.). La única parte específica de cada placa es el backend `*_flush()` (`ek9716_flush()` aquí frente a `st7262_flush()`, `ili9341_flush()`, etc. en otras placas). Esta portabilidad es intencionada y debe conservarse al portar a placas nuevas.

### Sin dependencia de LVGL

La app de fábrica renderiza todo su menú utilizando únicamente esta API `gfx` sin abstracciones. Esto elimina la sobrecarga de inicialización de LVGL, mantiene un tamaño binario mínimo para la partición de fábrica y evita las restricciones de tareas de FreeRTOS (LVGL es monohilo en el Core 1 del firmware principal). El componente BSP (`esp32s3_8048s070c_bsp`) que configura LVGL para el firmware principal es un componente completamente independiente que no se enlaza en el binario de la app de fábrica.

---

## Dependencias y módulos relacionados

```mermaid
graph LR
    THIS["esp32s3_8048s070c_factory_app_display\ngfx.c + ek9716.c"]

    MAIN["esp32s3_8048s070c_factory_app_main\nmain.c - lógica del menú y de las acciones"]
    STOR["esp32s3_8048s070c_factory_app_storage\nsdcard.c - montaje/desmontaje de SD"]
    INPUT["esp32s3_8048s070c_factory_app_input\ntáctil, botones, codificador, zumbador"]
    TOOLS["esp32s3_8048s070c_factory_app_tools\nsnap2png.py, scripts de grabación"]
    RGBDRV["display_rgb_drivers\ndisp_ek9716 componente compartido"]
    BSP["esp32s3_8048s070c_bsp\nboard_init + LVGL (solo firmware principal)"]
    PIBOT["pibot_pendant_v1_0_factory_app_display\nmódulo análogo, panel SPI ILI9341"]

    MAIN -->|llama a todas las funciones gfx_*| THIS
    THIS -->|ek9716_flush → disp_ek9716_configure\n+ esp_lcd_panel_draw_bitmap| RGBDRV
    THIS -.->|ENABLE_SNAPSHOT:\nsnap_write a /sdcard| STOR
    TOOLS -.->|snap2png.py convierte .raw → .png\ngenerate_font.py regenera la fuente| THIS
    BSP -.-|"comparte el driver HW EK9716 pero\napp y contexto LVGL independientes"| THIS
    INPUT -->|"los eventos táctiles provocan redibujados\norquestados mediante main.c"| MAIN
    PIBOT -.-|"mismo contrato de API de gfx.c\nbackend LCD diferente"| THIS

    style STOR stroke-dasharray: 5 5
    style TOOLS stroke-dasharray: 5 5
    style BSP stroke-dasharray: 5 5
    style PIBOT stroke-dasharray: 5 5
```

| Módulo | Relación |
|--------|-------------|
| [esp32s3_8048s070c_factory_app_main](esp32s3_8048s070c_factory_app_main.md) | **Consumidor.** Llama a todas las funciones `gfx_*` para dibujar el menú de recuperación de fábrica, las barras de progreso y los mensajes de estado. |
| [esp32s3_8048s070c_factory_app_storage](esp32s3_8048s070c_factory_app_storage.md) | **Dependencia en tiempo de ejecución (condicional).** Cuando `ENABLE_SNAPSHOT` está activo, la tarjeta SD debe estar montada antes de llamar a `gfx_snapshot_begin()`. |
| [esp32s3_8048s070c_factory_app_input](esp32s3_8048s070c_factory_app_input.md) | **Par.** Los eventos táctiles controlan la selección del menú y las solicitudes de redibujado en `main.c`, no directamente en este módulo. |
| [esp32s3_8048s070c_factory_app_tools](esp32s3_8048s070c_factory_app_tools.md) | **Herramientas de desarrollo.** `snap2png.py` convierte los archivos de instantánea `.raw` en PNG; `generate_font.py` vuelve a generar `font12x24.c`. |
| [display_rgb_drivers](display_rgb_drivers.md) | **Controlador de hardware.** Proporciona el componente compartido `disp_ek9716` (configuración del panel RGB + init de `esp_lcd_rgb_panel`) que consume `ek9716.c`. |
| [esp32s3_8048s070c_bsp](esp32s3_8048s070c_bsp.md) | **Comparte hardware, contexto distinto.** El BSP configura el mismo panel EK9716 para usarlo con LVGL en el firmware principal; la aplicación de fábrica no usa el BSP. |
| [pibot_pendant_v1_0_factory_app_display](pibot_pendant_v1_0_factory_app_display.md) | **Módulo análogo.** Pantalla de fábrica del PiBot Pendant v1.0 (ILI9341 SPI, 240×320). Mismo contrato de API de `gfx.c`; backend `ili9341.c` y dimensiones de pantalla distintos. |
