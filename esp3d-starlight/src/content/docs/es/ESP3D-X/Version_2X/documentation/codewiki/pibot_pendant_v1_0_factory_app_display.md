---
title: "pibot_pendant_v1_0_factory_app_display"
---

# pibot_pendant_v1_0_factory_app_display

Subsistema de pantalla para la aplicación de fábrica de PiBot Pendant V1.0. Ofrece una pila de dos capas — una API de dibujo (`gfx.c`) situada sobre un controlador SPI ILI9341 mínimo (`ili9341.c`) — que la aplicación de fábrica utiliza para renderizar su interfaz de menú interactiva, sus indicadores de progreso y sus pantallas de diagnóstico. Un subsistema opcional de instantáneas (compilado cuando `ENABLE_SNAPSHOT` está definido) envía cada fotograma renderizado a un archivo sin procesar en la tarjeta SD, de modo que la herramienta `snap2png.py` pueda generar una pista de auditoría en PNG de los resultados de las pruebas de fábrica.

---

## Tabla de contenidos

1. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
2. [Descripción de los componentes](#descripción-de-los-componentes)
   - [gfx.c — Capa de abstracción gráfica](#gfxc--capa-de-abstracción-gráfica)
   - [ili9341.c — Controlador de pantalla SPI ILI9341](#ili9341c--controlador-de-pantalla-spi-ili9341)
3. [Referencia de la API](#referencia-de-la-api)
   - [API de dibujo (gfx.h)](#api-de-dibujo-gfxh)
   - [API del controlador (ili9341.h)](#api-del-controlador-ili9341h)
4. [Flujo de datos](#flujo-de-datos)
   - [Ruta de renderizado normal](#ruta-de-renderizado-normal)
   - [Ruta de captura de instantáneas](#ruta-de-captura-de-instantáneas)
5. [Formato del archivo de instantáneas](#formato-del-archivo-de-instantáneas)
6. [Secuencia de inicialización del ILI9341](#secuencia-de-inicialización-de-ili9341)
7. [Diseño de memoria](#diseño-de-memoria)
8. [Configuración de hardware](#configuración-de-hardware)
9. [Codificación de color y orden de bytes](#codificación-de-color-y-orden-de-bytes)
10. [Relaciones entre módulos](#relaciones-entre-módulos)

---

## Descripción general de la arquitectura

El módulo es una pila de pantalla autónoma, aislada del sistema de interfaz basado en LVGL del firmware principal. Funciona íntegramente en el contexto de la única tarea de la aplicación de fábrica: sin LVGL, sin callbacks de DMA, sin colas de FreeRTOS. Todas las transferencias SPI utilizan sondeo sincrónico (`spi_device_polling_transmit`).

```mermaid
graph TD
    subgraph Factory_App["Aplicación de fábrica (pibot_pendant_v1_0_factory_app)"]
        MAIN["main.c\n(draw_header, draw_menu,\ndraw_progress, …)"]
    end

    subgraph Display_Module["pibot_pendant_v1_0_factory_app_display"]
        GFX["gfx.c\nCapa de abstracción gráfica\n───────────────────────\ngfx_clear / gfx_draw_char\ngfx_draw_string / gfx_hline\ngfx_vline / gfx_rect\ngfx_fill_rect"]
        SNAP["Subsistema de instantáneas\n(ENABLE_SNAPSHOT)\n───────────────────────\ngfx_snapshot_begin/end\nsnap_write"]
        ILI["ili9341.c\nControlador SPI ILI9341\n───────────────────────\nili9341_init / ili9341_flush\nili9341_backlight\nlcd_cmd / lcd_data"]
    end

    subgraph HW["Hardware"]
        SPI["ESP-IDF SPI Master\n(modo de sondeo)"]
        TFT["ILI9341 TFT\n240×320 RGB565"]
        SD["Tarjeta SD\n(archivos de instantáneas)"]
    end

    MAIN -->|"Llamadas a gfx_*"| GFX
    GFX -->|"Wrapper de gfx_flush()"| ILI
    GFX -.->|"snap_write()\n[si se está capturando]"| SNAP
    SNAP -.->|"fwrite()"| SD
    ILI -->|"spi_device_polling_transmit"| SPI
    SPI -->|"MOSI/CLK/CS/DC"| TFT
```

### Responsabilidades de las capas

| Capa | Archivo | Función |
|-------|------|------|
| **API de dibujo** | `gfx.c` | Primitivas a nivel de píxel; gestión del byte-swap; tee de instantáneas |
| **Controlador de hardware** | `ili9341.c` | Configuración del bus SPI; secuencias de registros del ILI9341; transferencia por bloques |
| **Datos de fuente** | `font8x16.h` | Fuente de mapa de bits 8×16 incrustada a la que se accede mediante `font8x16_get_glyph()` |
| **Configuración de pines** | `hw_config.h` | Macros GPIO/SPI `TFT_*`; `SCREEN_WIDTH/HEIGHT/ROTATION` |

---

## Descripción de los componentes

### gfx.c — Capa de abstracción gráfica

`gfx.c` proporciona el vocabulario de dibujo completo que utiliza el renderizador de la interfaz de la aplicación de fábrica. Sus prioridades de diseño son:

- **Cero asignación dinámica** en la ruta de dibujo crítica: se reutiliza un `static uint16_t line_buf[SCREEN_WIDTH]` en todas las operaciones de línea, relleno y borrado.
- **Byte-swap uniforme**: cada valor de color se invierte de byte desde el orden de host a big-endian SPI (el formato de línea del ILI9341) exactamente una vez, antes de escribirse en `line_buf` o `char_buf`.
- **Tee de instantáneas transparente**: el único envoltorio interno `gfx_flush()` llama a `ili9341_flush()` y (cuando hay captura) a `snap_write()`, por lo que ningún punto de llamada de dibujo necesita ser consciente de la instantánea.

`gfx_init()` está deliberadamente vacío. El controlador ILI9341 debe inicializarse por separado mediante `ili9341_init()` antes de cualquier llamada de dibujo.

#### Subsistema de instantáneas (`ENABLE_SNAPSHOT`)

Cuando `ENABLE_SNAPSHOT` está definido en tiempo de compilación, `gfx.c` incorpora un tee de búfer de fotogramas respaldado por archivo:

- `gfx_snapshot_begin(filepath)` abre un archivo, escribe una cabecera de 8 bytes y rellena de antemano la región de píxeles con ceros (negro). A continuación se espera que el llamador realice un **redibujado completo de la pantalla** para poblar el archivo.
- Cada llamada posterior a `gfx_flush()` escribe sus datos de píxeles en el archivo abierto mediante `snap_write()`, invirtiendo de nuevo los bytes desde big-endian SPI a RGB565 nativo.
- `gfx_snapshot_end()` cierra el archivo.
- `snap_write()` utiliza `fseek` para situar cada fila en el desplazamiento correcto del archivo (`SNAP_HEADER_SIZE + (row * SCREEN_WIDTH + x0) * 2`), lo que permite que las actualizaciones de regiones parciales se escriban en la fila correcta sin necesidad de un búfer de trabajo completo.

El archivo de instantánea sin procesar se consume de forma desconectada mediante el script `snap2png.py` de [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md), que lee las dimensiones de la cabecera y convierte el flujo de píxeles RGB565 en un PNG estándar.

---

### ili9341.c — Controlador de pantalla SPI ILI9341

`ili9341.c` es un controlador SPI mínimo, exclusivo de la aplicación de fábrica, para el controlador TFT ILI9341. No utiliza el controlador de hardware compartido de [`display_spi_drivers`](display_drivers_spi.md); en su lugar, ofrece una implementación ligera y autónoma adecuada para el entorno de fábrica (sin LVGL, sin abstracción de la API de paneles LCD de ESP).

**Decisiones de diseño clave:**

- Utiliza `spi_device_polling_transmit`: sincrónico, sin dependencias de callback de DMA, con una latencia predecible en un contexto de tarea única no sensible a RTOS.
- Emite `spi_bus_free()` antes de `spi_bus_initialize()` para gestionar el caso en el que el periférico SPI2 conserva el estado tras el reinicio por software del firmware anterior.
- Los datos de píxeles se envían en **bloques de 4096 bytes** para permanecer dentro de los límites de tamaño de transferencia DMA SPI.
- La retroiluminación se mantiene apagada (`gpio_set_level(TFT_LED, 0)`) durante `ili9341_init()` para evitar que el usuario vea fotogramas parciales de inicialización; el llamador la activa después con `ili9341_backlight(true)`.
- La inversión de la pantalla (`0x21`) está activada de forma predeterminada porque la mayoría de los paneles ILI9341 la requieren para un renderizado de color correcto. Un comentario en el código guía a quienes adaptan el hardware y encuentran colores invertidos.
- El GPIO DC (Datos/Comando) se controla directamente mediante `lcd_cmd()` (DC=0) y `lcd_data()` (DC=1) antes de cada transacción SPI.

---

## Referencia de la API

### API de dibujo (gfx.h)

Todas las coordenadas están en píxeles relativas a la esquina superior izquierda `(0, 0)`. Todas las funciones recortan de forma silenciosa a los límites de la pantalla: ninguna llamada da lugar a una transferencia SPI fuera de los límites.

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `gfx_init` | `void gfx_init(void)` | Marcador de posición; actualmente no hace nada. Llame a `ili9341_init()` por separado antes de dibujar. |
| `gfx_clear` | `void gfx_clear(uint16_t color)` | Rellena toda la pantalla con un color RGB565 sólido. Renderiza fila por fila usando `line_buf`. |
| `gfx_draw_char` | `void gfx_draw_char(int x, int y, char c, uint16_t fg, uint16_t bg)` | Renderiza un único carácter 8×16 en `(x, y)` con los colores de primer plano y de fondo. Los caracteres no imprimibles se sustituyen por `?`. |
| `gfx_draw_string` | `void gfx_draw_string(int x, int y, const char *str, uint16_t fg, uint16_t bg)` | Renderiza una cadena terminada en nulo de izquierda a derecha. Se detiene cuando el siguiente carácter excedería `SCREEN_WIDTH`. |
| `gfx_hline` | `void gfx_hline(int x, int y, int w, uint16_t color)` | Dibuja una línea horizontal de anchura `w` que comienza en `(x, y)`. |
| `gfx_vline` | `void gfx_vline(int x, int y, int h, uint16_t color)` | Dibuja una línea vertical de altura `h` que comienza en `(x, y)`. Envía un píxel por cada llamada a flush. |
| `gfx_rect` | `void gfx_rect(int x, int y, int w, int h, uint16_t color)` | Dibuja el contorno de un rectángulo hueco mediante cuatro llamadas a línea. |
| `gfx_fill_rect` | `void gfx_fill_rect(int x, int y, int w, int h, uint16_t color)` | Dibuja un rectángulo relleno sólido, fila por fila usando `line_buf`. |
| `gfx_snapshot_begin` | `bool gfx_snapshot_begin(const char *filepath)` | *(Requiere `ENABLE_SNAPSHOT`)* Abre un archivo de captura sin procesar. Devuelve `false` si ya está capturando o si no se puede crear el archivo. |
| `gfx_snapshot_end` | `bool gfx_snapshot_end(void)` | *(Requiere `ENABLE_SNAPSHOT`)* Cierra el archivo de captura. Devuelve `false` si no está capturando actualmente. |
| `gfx_snapshot_is_capturing` | `bool gfx_snapshot_is_capturing(void)` | *(Requiere `ENABLE_SNAPSHOT`)* Devuelve `true` si hay un archivo de instantánea abierto actualmente. |

### API del controlador (ili9341.h)

| Función | Firma | Descripción |
|----------|-----------|-------------|
| `ili9341_init` | `esp_err_t ili9341_init(void)` | Configura los pines GPIO, inicializa el bus y el dispositivo SPI y ejecuta la secuencia de arranque del ILI9341. Devuelve `ESP_OK` si tiene éxito. |
| `ili9341_backlight` | `void ili9341_backlight(bool on)` | Activa (`true`) o desactiva (`false`) el GPIO de la retroiluminación del TFT. |
| `ili9341_flush` | `void ili9341_flush(uint16_t x0, uint16_t y0, uint16_t x1, uint16_t y1, const uint16_t *data, size_t len)` | Establece la ventana de direcciones de columna/fila y transmite `len` píxeles RGB565 en bloques de 4096 bytes. Los datos ya deben estar en orden de bytes big-endian SPI. |

Las funciones estáticas `lcd_cmd()`, `lcd_data()` y `lcd_data_byte()` son internas de `ili9341.c` y no forman parte de la interfaz pública.

---

## Flujo de datos

### Ruta de renderizado normal

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant S as ESP-IDF SPI
    participant D as ILI9341 TFT

    M->>G: gfx_fill_rect(x, y, w, h, color)
    loop para cada fila
        G->>G: intercambio de bytes del color en line_buf[w]
        G->>G: gfx_flush(x, y+row, x+w-1, y+row, line_buf, w)
        G->>I: ili9341_flush(x0, y0, x1, y1, data, len)
        I->>S: lcd_cmd(0x2A) - dirección de columna
        I->>S: lcd_data(col_data, 4)
        I->>S: lcd_cmd(0x2B) - dirección de fila
        I->>S: lcd_data(row_data, 4)
        I->>S: lcd_cmd(0x2C) - escritura de memoria
        loop bloques de 4096 bytes
            I->>S: spi_device_polling_transmit(chunk)
            S->>D: MOSI/CLK/CS/DC
        end
    end
```

### Ruta de captura de instantáneas

```mermaid
sequenceDiagram
    participant M as main.c
    participant G as gfx.c
    participant I as ili9341.c
    participant SD as Archivo de la tarjeta SD

    M->>G: gfx_snapshot_begin("/sdcard/snap_001.raw")
    G->>SD: fopen() → escribir cabecera de 8 bytes → rellenar previamente con ceros (negro)
    G-->>M: true

    note over M: Comienza el redibujado completo de la pantalla

    loop en cada llamada de dibujo
        M->>G: gfx_*(…)
        G->>G: gfx_flush(x0, y0, x1, y1, data, n)
        G->>I: ili9341_flush(…) - pantalla actualizada
        G->>G: snap_write(x0, y0, x1, y1, data_swapped, n)
        G->>SD: fseek al desplazamiento de fila → deshacer el intercambio de bytes → fwrite de píxeles
    end

    M->>G: gfx_snapshot_end()
    G->>SD: fclose()
    G-->>M: true

    note over SD: Archivo RAW listo para snap2png.py
```

---

## Formato del archivo de instantáneas

El archivo de instantánea sin procesar producido por `gfx_snapshot_begin` / `gfx_snapshot_end` tiene el siguiente diseño binario:

```
Offset   Size     Type          Description
──────   ────     ────          ───────────
0        4        uint32 LE     Screen width  (e.g. 240)
4        4        uint32 LE     Screen height (e.g. 320)
8        w×h×2   uint16[]      RGB565 pixels, native endian, row-major
                               Row 0 (top) → Row h-1 (bottom)
                               Each row: pixel[0] (left) → pixel[w-1] (right)
```

**Tamaño total del archivo** (pantalla de 240×320): `8 + 240 × 320 × 2 = 153,608 bytes`

La función `snap_write()` invierte el intercambio de bytes SPI big-endian aplicado por las funciones de dibujo de `gfx.c` antes de escribir en el archivo, de modo que los valores almacenados son RGB565 en orden de bytes nativo, tal como los consumen las herramientas de imagen estándar.

El script `snap2png.py` de [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) lee este formato y produce un archivo PNG estándar.

---

## Secuencia de inicialización de ILI9341

`ili9341_init()` configura los GPIO y el SPI antes de ejecutar la secuencia de registros de inicio del ILI9341:

```mermaid
flowchart TD
    A["Configuración de GPIO\nPin DC + pin LED como OUTPUT\nRetroiluminación apagada durante la inicialización"] --> B
    B["spi_bus_free(TFT_HOST)\nLimpia el estado SPI obsoleto del firmware anterior"] --> C
    C["spi_bus_initialize(TFT_HOST)\nmax_transfer_sz = SCREEN_WIDTH × SCREEN_HEIGHT × 2"] --> D
    D["spi_bus_add_device()\nspeed = TFT_SPI_FREQ_HZ, CS = TFT_CS"] --> E
    E["CMD 0x01 - Reinicio de software\n⏱ retardo 150 ms"] --> F
    F["CMD 0x11 - Salida de suspensión\n⏱ retardo 120 ms"] --> G
    G["CMD 0x3A + 0x55\nFormato de píxel = 16-bit RGB565"] --> H
    H["CMD 0x21 - Inversión de pantalla ON\nNecesaria para obtener colores correctos en la mayoría de paneles ILI9341\nCambie a 0x20 si los colores aparecen invertidos"] --> I
    I["CMD 0x36 + rotation_map[SCREEN_ROTATION]\nMemory Access Control - fija la orientación"] --> J
    J["CMD 0x29 - Pantalla ON\n⏱ retardo 50 ms"] --> K
    K["Inicialización completa\nEl llamador invoca ili9341_backlight(true)"]
```

**Mapa de rotación (byte MADCTL mediante `SCREEN_ROTATION`):**

| `SCREEN_ROTATION` | MADCTL | Orientación |
|:-----------------:|--------|-------------|
| 0 | `0x28` | Apaisado |
| 1 | `0x48` | Vertical |
| 2 | `0xE8` | Apaisado invertido |
| 3 | `0x88` | Vertical invertido |

---

## Diseño de memoria

Este módulo está diseñado para funcionar dentro del presupuesto de DRAM limitado de la aplicación de fábrica (sin pila WiFi, sin Bluetooth, pero aun así con un ESP32 con recursos limitados).

```mermaid
graph LR
    subgraph Static_BSS["Estático / BSS - coste nulo de heap"]
        LB["line_buf[SCREEN_WIDTH]\n240 × 2 = 480 bytes\nReutilizado en TODAS las llamadas de dibujo"]
        SF["s_snap_file  FILE*\nSolo ENABLE_SNAPSHOT"]
        SH["spi_dev  spi_device_handle_t"]
    end

    subgraph Stack["Pila - se asigna en cada llamada y se libera al salir"]
        CB["char_buf[FONT_WIDTH × FONT_HEIGHT]\n8 × 16 × 2 = 256 bytes\nSolo gfx_draw_char"]
        TX["spi_transaction_t  ~32 bytes\nbucle interno de ili9341_flush"]
    end
```

**Restricciones clave respetadas:**

- No hay `malloc()` / `new` en ninguna ruta de dibujo.
- `char_buf` (256 bytes) es la mayor asignación de pila por llamada; se encuentra dentro del límite seguro de 512 bytes definido en las directrices de memoria del proyecto.
- `line_buf` es una variable estática a nivel de módulo: el mismo búfer se reutiliza en cada fila de cada operación de relleno o de borrado, lo que elimina tanto la sobrecarga de asignación como el riesgo de fragmentación.
- `snap_write()` utiliza `fseek`/`fwrite` en un bucle ajustado por píxel sin un búfer intermedio en el heap; el búfer interno de la tarjeta SD se encarga de la eficiencia de E/S.

---

## Configuración de hardware

Todas las asignaciones de pines y la geometría de la pantalla se resuelven en tiempo de compilación a partir de `hw_config.h`. La aplicación de fábrica no admite la reconfiguración en tiempo de ejecución.

| Macro | Propósito |
|-------|---------|
| `TFT_HOST` | Host SPI del ESP32 (`SPI2_HOST` / `SPI3_HOST`) |
| `TFT_MOSI` | GPIO: salida maestra SPI (datos hacia la pantalla) |
| `TFT_MISO` | GPIO: entrada maestra SPI (normalmente `-1`; la pantalla solo admite escritura) |
| `TFT_CLK` | GPIO: reloj SPI |
| `TFT_CS` | GPIO: selección de chip (activo en nivel bajo) |
| `TFT_DC` | GPIO: selección de datos/comando (bajo = comando, alto = datos) |
| `TFT_LED` | GPIO: habilitación de la retroiluminación |
| `TFT_SPI_FREQ_HZ` | Frecuencia del reloj SPI en Hz |
| `SCREEN_WIDTH` | Anchura de la pantalla en píxeles (p. ej. 240) |
| `SCREEN_HEIGHT` | Altura de la pantalla en píxeles (p. ej. 320) |
| `SCREEN_ROTATION` | Índice de rotación 0–3 (consulte el mapa de rotación anterior) |
| `FONT_WIDTH` | Anchura de la celda de carácter en píxeles (8) |
| `FONT_HEIGHT` | Altura de la celda de carácter en píxeles (16) |
| `FONT_BYTES_PER_ROW` | Bytes por fila de glifo en el mapa de bits `font8x16` |

Para consultar el esquema de hardware completo y el mapeo de pines, vea la [documentación de hardware del PiBot CNC Pendant](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md).

---

## Codificación de color y orden de bytes

Es importante comprender la canalización de intercambio de bytes al leer o modificar el código de renderizado:

```mermaid
flowchart LR
    APP["Color de la aplicación\nRGB565 endianness del host\nej. 0xF800 = rojo"]
    -->|"(c >> 8) | (c << 8)\nintercambio de bytes en gfx.c"| BUF
    BUF["Búfer SPI / line_buf\nRGB565 big-endian\nej. 0x00F8 = rojo en el cable"]
    -->|"ili9341_flush()\ncable MOSI"| PANEL
    PANEL["Panel ILI9341\ndecodifica RGB565 correctamente\nmuestra el píxel rojo"]

    BUF -->|"snap_write()\n(sw >> 8) | (sw << 8)\ndesintercambio"| FILE
    FILE["Archivo de instantánea sin procesar\nRGB565 endianness nativo\nlisto para snap2png.py"]
```

- **Cada color se intercambia a nivel de bytes exactamente una vez** dentro de `gfx.c` antes de entrar en `line_buf` o `char_buf`.
- `ili9341_flush()` recibe datos ya intercambiados y los transmite tal cual por SPI.
- `snap_write()` recibe los datos intercambiados de `gfx_flush()` y **deshace el intercambio** antes de escribirlos en el archivo, restaurando un RGB565 en orden nativo de extremos adecuado para herramientas de procesamiento sin conexión.

---

## Relaciones entre módulos

```mermaid
graph TB
    subgraph Parent["pibot_pendant_v1_0_factory_app"]
        DISP["pibot_pendant_v1_0_factory_app_display\n(este módulo)"]
        MAIN_MOD["pibot_pendant_v1_0_factory_app_main"]
        INPUT["pibot_pendant_v1_0_factory_app_input"]
        STORAGE["pibot_pendant_v1_0_factory_app_storage"]
        TOOLS["pibot_pendant_v1_0_factory_app_tools"]
    end

    MAIN_MOD -->|"llamadas de dibujo gfx_*"| DISP
    DISP -.->|"archivos .raw de instantáneas\n(ENABLE_SNAPSHOT)"| STORAGE
    TOOLS -.->|"snap2png.py lee\nlos archivos de instantáneas en bruto"| STORAGE
    INPUT -->|"eventos de botón/táctil\nprovocan un redibujado de la interfaz"| MAIN_MOD

    subgraph Bootloader["pibot_pendant_v1_0_bootloader"]
        BL["custom_bootloader/hooks.c\nInicia la aplicación de fábrica"]
    end
    BL --> MAIN_MOD

    subgraph HWDrivers["Hardware_Peripheral_Drivers"]
        SHARED_ILI["display_spi_drivers\nControlador ILI9341 compartido\npara el firmware principal"]
    end

    DISP -.->|"implementación paralela\nsolo de fábrica, sin LVGL"| SHARED_ILI
```

**Resumen de relaciones:**

| Módulo relacionado | Relación |
|---------------|-------------|
| [`pibot_pendant_v1_0_factory_app_main`](pibot_pendant_v1_0_factory_app_main.md) | Consumidor principal — todas las funciones `draw_*` de `main.c` llaman a la API `gfx_*` de este módulo |
| [`pibot_pendant_v1_0_factory_app_input`](pibot_pendant_v1_0_factory_app_input.md) | Hermano — los eventos de botón/táctil/codificador provocan el redibujado de la pantalla a través de `main.c` |
| [`pibot_pendant_v1_0_factory_app_storage`](pibot_pendant_v1_0_factory_app_storage.md) | Destino de salida de la instantánea — la tarjeta SD debe estar montada mediante `sdcard_mount()` antes de llamar a `gfx_snapshot_begin()` |
| [`pibot_pendant_v1_0_factory_app_tools`](pibot_pendant_v1_0_factory_app_tools.md) | Consumidor sin conexión — `snap2png.py` convierte los archivos `.raw` sin procesar generados por este módulo en imágenes PNG |
| [`pibot_pendant_v1_0_bootloader`](pibot_pendant_v1_0_bootloader.md) | Arranca la aplicación de fábrica que inicializa este subsistema de pantalla |
| [`display_spi_drivers`](display_drivers_spi.md) | Implementación paralela — el firmware principal utiliza el controlador ILI9341 compartido de la API de panel LCD ESP; la aplicación de fábrica utiliza su propia versión ligera sin dependencia de LVGL |
| [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md) | Capa BSP que controla la misma pantalla física con LVGL en el firmware principal — ruta de código diferente, mismo hardware |

> **Importante:** Este módulo forma parte **únicamente del firmware de fábrica**. **No está enlazado** en el firmware principal del mando. La pila de pantalla del firmware principal utiliza LVGL con el controlador de panel [`display_spi_drivers`](display_drivers_spi.md) mediante el paquete de soporte de placa [`pibot_pendant_v1_0_bsp`](pibot_pendant_v1_0_bsp.md). Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para ver la comparación completa de la arquitectura de los controladores de pantalla entre el firmware de fábrica y el firmware principal.
