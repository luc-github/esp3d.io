---
title: "Controladores de pantalla — SPI (`display_drivers_spi`)"
---

# Controladores de pantalla — SPI (`display_drivers_spi`)

## Introducción

El módulo `display_drivers_spi` es la capa de controladores de panel SPI de la Capa de Abstracción de Hardware (HAL). Proporciona dos controladores de panel LCD personalizados compatibles con ESP-IDF — uno para el controlador **ILI9341** y otro para el **ST7796S** — junto con un tipo compartido de configuración de retroiluminación. Desde a14 también contiene los dos controladores de las placas de 1.47": **JD9853** (controlador de panel propio + wrapper) y **ST7789** (wrapper del controlador de panel de ESP-IDF); consulte [JD9853 y ST7789](#jd9853-y-st7789--wrappers-de-una-sola-llamada-a14). Ambos controladores implementan la interfaz estándar de funciones virtuales `esp_lcd_panel_t`, lo que permite que todo el código de nivel superior (BSP, LVGL) controle cualquiera de los dos controladores de pantalla mediante la misma API uniforme.

**De lo que se encarga este módulo:**

- Asignar, inicializar y poseer el identificador `esp_lcd_panel_t` de cada controlador SPI admitido
- Gestionar el bus SPI y la canalización DMA para la transferencia de píxeles
- Implementar la orientación basada en MADCTL (0°/90°/180°/270°) con coste cero de CPU por fotograma
- Proporcionar el gancho del callback de ISR `on_color_trans_done` que libera el búfer de renderizado de LVGL después de que se completa una transferencia DMA
- Exponer un tipo `backlight_config_t` para el control de la retroiluminación por GPIO o PWM

**De lo que no se encarga este módulo:**

- Controladores de panel paralelo RGB → consulte [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md)
- Controladores de panel paralelo Intel 8080 (i80) → consulte [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md)
- Configuración del controlador táctil → consulte [`bsp_touch_controllers.md`](bsp_touch_controllers.md)
- Asignación de pines por placa y cableado del callback de volcado de LVGL → consulte [`bsp_board_initialization.md`](bsp_board_initialization.md)
- Cálculos de orientación, comparación entre las familias de paneles SPI y RGB, convención de recuento de píxeles de `gfx.c` → consulte [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md)

---

## Posición del módulo en la HAL

```mermaid
graph TD
    HAL["Hardware_Abstraction_Layer"]
    BSP["bsp"]
    CURRENT["display_drivers_spi ← módulo actual"]
    I80["display_drivers_i80"]
    RGB["display_drivers_rgb"]
    TOUCH["touch_controllers"]
    BOARD_INIT["bsp_board_initialization"]
    IO_EXP["io_expanders"]
    BUS["bus_drivers"]
    PHYS["physical_inputs"]

    HAL --> BSP
    HAL --> CURRENT
    HAL --> I80
    HAL --> RGB
    HAL --> TOUCH
    HAL --> BOARD_INIT
    HAL --> IO_EXP
    HAL --> BUS
    HAL --> PHYS

    BOARD_INIT -->|"llama a configure / get_panel_handle\nconecta lvgl_flush_cb"| CURRENT
    CURRENT -->|"puede compartir el bus SPI con"| TOUCH
```

---

## Mapa de archivos

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h    spi_ili9341_config_t, spi_ili9341_orientation_t
│   └── disp_ili9341_spi.c       ILI9341 panel driver + ili9341_spi_configure() entry point
├── disp_st7796/
│   ├── disp_st7796_config.h     spi_st7796_config_t, spi_st7796_orientation_t (modern API)
│   ├── st7796.h                 esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                 ST7796S panel driver + esp_lcd_new_panel_st7796()
├── disp_jd9853/                 (a14, 1.47" boards)
│   ├── disp_jd9853_config.h     spi_jd9853_config_t, spi_jd9853_orientation_t
│   ├── disp_jd9853_spi.c/.h     jd9853_spi_configure() wrapper + handle getters
│   └── jd9853.c/.h              JD9853 panel driver + esp_lcd_new_panel_jd9853()
├── disp_st7789/                 (a14, 1.47" boards)
│   ├── disp_st7789_config.h     spi_st7789_config_t, spi_st7789_orientation_t
│   └── disp_st7789_spi.c/.h     st7789_spi_configure() wrapper around ESP-IDF esp_lcd_new_panel_st7789()
└── disp_backlight/
    └── disp_backlight_config.h  backlight_config_t (GPIO or LEDC PWM)
```

---

## Arquitectura de componentes

```mermaid
graph LR
    subgraph display_drivers_spi["display_drivers_spi"]
        subgraph ILI["ILI9341 (disp_ili9341/)"]
            ILI_CFG["spi_ili9341_config_t\n(disp_ili9341_config.h)"]
            ILI_CMD["ili9341_init_cmd_t\n(tabla de comandos de inicialización)"]
            ILI_PANEL["ili9341_panel_t\n(estado interno)"]
            ILI_CONF["ili9341_spi_configure()\n(punto de entrada público)"]
            ILI_GET["ili9341_spi_get_panel_handle()\nili9341_spi_get_io_handle()"]
        end

        subgraph ST7["ST7796S (disp_st7796/)"]
            ST_CFG1["spi_st7796_config_t\n(disp_st7796_config.h)"]
            ST_CFG2["esp_spi_st7796_config_t\n(st7796.h)"]
            ST_PANEL["lcd_panel_t\n(estado interno)"]
            ST_NEW["esp_lcd_new_panel_st7796()\n(punto de entrada público)"]
        end

        BL_CFG["backlight_config_t\n(disp_backlight_config.h)"]
    end

    ILI_CFG --> ILI_CONF
    ILI_CMD --> ILI_CONF
    ILI_CONF --> ILI_PANEL
    ILI_CONF --> ILI_GET

    ST_CFG1 --> ST_NEW
    ST_CFG2 --> ST_NEW
    ST_NEW --> ST_PANEL
```

Tanto `ili9341_panel_t` como `lcd_panel_t` (la estructura interna de ST7796) son asignaciones privadas en el heap que extienden `esp_lcd_panel_t` como su primer miembro, lo que hace seguro convertirlos mediante `__containerof`. Todas las operaciones del panel se despachan a través de la vtable de `esp_lcd_panel_t` y nunca se llaman directamente.

---

## Controladores admitidos y mapeo de placas

| Controlador | Resolución típica | Placas |
|---|---|---|
| **ILI9341** | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| **ST7796S** | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |
| **JD9853** (a14) | 172 × 320 | [`ESP32_S3_TOUCH_LCD_1_47`](esp32_s3_touch_lcd_1_47.md) |
| **ST7789** (a14) | 172 × 320 | [`ESP32_S3_LCD_1_47B`](esp32_s3_lcd_1_47b.md) |

Notas clave de las placas:

- **`pibot_pendant_v1_0`** — El destino principal de mando CNC. ILI9341 en orientación vertical. Incluye además un controlador ILI9341 independiente en `boards/pibot_pendant_v1_0/Factory/main/ili9341.c` para la aplicación de fábrica (independiente de este módulo).
- **`esp32_2432s028r`** — El ILI9341 comparte el bus SPI con el controlador táctil XPT2046 (`spi_bus.is_master = false`).
- **`esp32_3248s035r` / `esp32_3248s035c`** — ST7796S con una particularidad de MADCTL (`0x88`) que omite la enumeración de orientación. Documentado en [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).
- **`esp32s3_bzm_tft35_gt911`** — ST7796S con táctil GT911 (I²C); orientación aún no verificada en hardware.
- **`ESP32_S3_TOUCH_LCD_1_47` / `ESP32_S3_LCD_1_47B`** — Panel IPS de 1.47", 172 columnas visibles centradas en la RAM del controlador de 240 columnas (`col_offset = 34`), inversión de color ACTIVADA, solo se ha validado la orientación vertical en hardware. Interfaz de tamaño reducido (búferes parciales de LVGL, RGB565 con intercambio de bytes en el callback de volcado del BSP).

---

## Flujo de inicialización

### ILI9341 — Patrón de configuración en una sola llamada

`ili9341_spi_configure()` gestiona todo el ciclo de vida: bus SPI, IO del panel, creación del panel, reset, init, orientación y retroiluminación.

```mermaid
flowchart TD
    START["ili9341_spi_configure(&config)"]
    START --> BL_OFF["gpio_config() - backlight GPIO\ninitially OFF"]
    BL_OFF --> IS_MASTER{spi_bus.is_master?}
    IS_MASTER -- sí --> BUS["spi_bus_initialize()"]
    IS_MASTER -- no --> IO
    BUS --> IO["esp_lcd_new_panel_io_spi() → io_handle"]
    IO --> CREATE["esp_lcd_new_panel_ili9341()\nalloc ili9341_panel_t\nwire vtable"]
    CREATE --> RESET["esp_lcd_panel_reset()\nHW GPIO pulse or SW SWRESET"]
    RESET --> INIT["esp_lcd_panel_init()\npower/timing/gamma table\nMADCTL → COLMOD → SLPOUT → 120 ms"]
    INIT --> ORIENT["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()\nper orientation enum"]
    ORIENT --> INV{invert_colors?}
    INV -- sí --> INVCMD["esp_lcd_panel_invert_color()"]
    INV -- no --> DISPON
    INVCMD --> DISPON["esp_lcd_panel_disp_on_off(true)\nDISPON (0x29)"]
    DISPON --> BL_ON["gpio_set_level() - retroiluminación ACTIVADA"]
    BL_ON --> DONE["return ESP_OK\npanel_handle almacenado en estático"]
```

Después de esta llamada, el BSP obtiene el identificador del panel con `ili9341_spi_get_panel_handle()` y lo pasa a `init_lvgl()`.

### ST7796S — bus gestionado por quien llama + patrón de creación con factory

El BSP debe inicializar el bus SPI y crear el identificador de E/S del panel antes de llamar a `esp_lcd_new_panel_st7796()`, que a continuación realiza el reset, la inicialización y la orientación de forma atómica.

```mermaid
flowchart TD
    BSP_WORK["BSP (board_init.c):\nspi_bus_initialize()\nesp_lcd_new_panel_io_spi()"]
    BSP_WORK --> NEW["esp_lcd_new_panel_st7796(io, &cfg, &panel)"]
    NEW --> ALLOC["calloc(lcd_panel_t)\nwire vtable"]
    ALLOC --> RESET["esp_lcd_panel_reset()"]
    RESET --> INIT["esp_lcd_panel_init()\nSLPOUT → MADCTL → COLMOD\nGamma ext cmd2 → DISPON"]
    INIT --> SWAP{landscape or\nlandscape_invert?}
    SWAP -- sí --> SXY["esp_lcd_panel_swap_xy(true)"]
    SWAP -- no --> MIR
    SXY --> MIR{portrait_invert or\nlandscape_invert?}
    MIR -- sí --> MIRXY["esp_lcd_panel_mirror(true, true)"]
    MIR -- no --> RET
    MIRXY --> RET["return ESP_OK\nhandle via *disp_panel"]
```

### JD9853 y ST7789 — wrappers de una sola llamada (a14)

Ambos siguen el patrón de ILI9341: una sola llamada a `*_spi_configure(&config)` se encarga del GPIO de la retroiluminación (apagada primero), del bus SPI (`is_master`), de la E/S del panel (modo SPI 0, profundidad de cola 10), de la creación del panel, la orientación, el desplazamiento de columna, la inversión y el encendido de la retroiluminación. Los identificadores se vuelven a leer con `jd9853_spi_get_panel_handle()` / `jd9853_spi_get_io_handle()` (resp. `st7789_spi_*`); el BSP registra su propio callback `on_color_trans_done` en el identificador de E/S. Las estructuras de configuración son idénticas salvo el prefijo; el campo adicional es `display.col_offset` (desplazamiento del área visible a lo largo del lado corto, 34 para 172 × 320).

| | JD9853 (`disp_jd9853`) | ST7789 (`disp_st7789`) |
|---|---|---|
| Controlador del panel | `jd9853.c` propio (`esp_lcd_new_panel_jd9853()`), plantilla de Espressif modificada | `esp_lcd_new_panel_st7789()` de ESP-IDF, el componente solo lo envuelve |
| Reset / inicialización | dentro de `esp_lcd_new_panel_jd9853()`: pulso de reset HW (o SWRESET), SLPOUT, MADCTL, COLMOD y después la secuencia del proveedor Waveshare (sin cambios, termina con DISPON) | el wrapper llama a `esp_lcd_panel_reset()`, `esp_lcd_panel_init()` y, al final, `esp_lcd_panel_disp_on_off(true)` |
| Formato de píxeles | solo RGB565 (`bits_per_pixel` debe ser 16: la secuencia del proveedor fuerza COLMOD `0x05`) | RGB565 (16 bpp) |
| Inversión | `esp_lcd_panel_invert_color()` cuando `invert_colors` (el fallo solo se registra en el log) | se aplica siempre con el valor configurado |

Tabla de orientación (la misma para ambos; tomada de la referencia de Waveshare — no la tabla de 4 combinaciones del controlador ST7796). El desplazamiento de columna pasa al otro eje cuando se intercambian X/Y:

| Enum | swap_xy | mirror_x | mirror_y | hueco (x, y) |
|---|---|---|---|---|
| `PORTRAIT` | ✗ | ✗ | ✗ | (`col_offset`, 0) |
| `LANDSCAPE` | ✓ | ✓ | ✗ | (0, `col_offset`) |
| `PORTRAIT_INVERTED` | ✗ | ✓ | ✓ | (`col_offset`, 0) |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✓ | (0, `col_offset`) |

Solo `PORTRAIT` está validado en hardware (en ambas placas). El `draw_bitmap` de JD9853 suma el hueco a la ventana y envía CASET / RASET / RAMWR como los otros controladores.

---

## Referencia de orientación MADCTL

Ambos controladores usan el registro MADCTL (0x36) para fijar la orientación mediante tres bits:

| Bit | Máscara | Significado |
|---|---|---|
| MV | `LCD_CMD_MV_BIT` | Intercambia fila/columna (transposición de ejes) |
| MX | `LCD_CMD_MX_BIT` | Espeja X (dirección de las columnas) |
| MY | `LCD_CMD_MY_BIT` | Espeja Y (dirección de las filas) |

**Tabla de orientación de ILI9341** (aplicada por `ili9341_spi_configure()`):

| Enum | swap_xy | mirror_x | mirror_y |
|---|---|---|---|
| `PORTRAIT` | ✗ | ✓ | ✗ |
| `LANDSCAPE` | ✓ | ✓ | ✓ |
| `PORTRAIT_INVERTED` | ✗ | ✗ | ✓ |
| `LANDSCAPE_INVERTED` | ✓ | ✗ | ✗ |

**Tabla de orientación de ST7796** (aplicada dentro de `esp_lcd_new_panel_st7796()`):

| Enum | swap_xy | mirror (X, Y) |
|---|---|---|
| `portrait` | ✗ | (✗, ✗) |
| `landscape` | ✓ | (✗, ✗) |
| `portrait_invert` | ✗ | (✓, ✓) |
| `landscape_invert` | ✓ | (✓, ✓) |

> ⚠️ `swap_xy` sin ningún espejo es un **reflejo**, no una rotación: el caso `landscape` de ST7796 puede requerir una anulación de MADCTL específica de cada placa. Consulte [`display_drivers.md § Orientation math`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) para ver la demostración y los valores de solución alternativa por placa.

---

## Pipeline de flush de LVGL

Los controladores de panel SPI tienen su propia GRAM, por lo que el MCU solo necesita enviar los rectángulos de píxeles modificados mediante DMA. Después, el panel escanea de forma autónoma su GRAM hacia el cristal, con independencia de la actividad SPI.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant DRV as panel_*_draw_bitmap()
    participant DMA as SPI DMA
    participant ISR as on_color_trans_done (ISR)
    participant NOTIFY as notify_lvgl_flush_ready (BSP)

    LVGL->>BSP: flush_cb(drv, area, color_map)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(panel, x0,y0,x1,y1, data)
    DRV->>DMA: CASET (0x2A) + RASET (0x2B) + RAMWR (0x2C) + datos de píxeles
    Note over DMA: Transferencia DMA asíncrona en curso
    DMA->>ISR: Interrupción de transacción completada
    ISR->>NOTIFY: notify_lvgl_flush_ready()
    NOTIFY->>LVGL: lv_disp_flush_ready(drv)
    Note over LVGL: Búfer de renderizado liberado: el siguiente fotograma puede iniciarse
```

**Modelos de señalización de flush en las placas SPI:**

| Modelo | Placas | Mecanismo |
|---|---|---|
| **Asíncrono (preferido)** | Todas las placas SPI de este repositorio | callback `on_color_trans_done` en la configuración de IO del panel → `notify_lvgl_flush_ready()` → `lv_disp_flush_ready()` |
| **Síncrono** | Placas antiguas / simples | `lv_disp_flush_ready()` llamado directamente al final de `lvgl_flush_cb()`, bloqueando hasta que se completa la transferencia SPI |

> El modelo asíncrono permite a LVGL preparar el siguiente búfer de renderizado mientras el DMA vacía el actual, algo crítico para mantener 30+ FPS fluidos con un reloj SPI limitado.

**⚠️ Restricción del hilo de LVGL:** `lv_disp_flush_ready()` solo debe llamarse desde la tarea de LVGL (núcleo 1) o mediante un wrapper seguro para ISR. No se debe llamar nunca directamente desde una ISR SPI sin la indirección de `notify_lvgl_flush_ready()`.

---

## Configuración de la retroiluminación

`backlight_config_t` (de `disp_backlight_config.h`) es el tipo compartido para el control de la retroiluminación que se usa en todas las placas SPI. Admite tanto el control simple por GPIO como la atenuación PWM mediante LEDC.

| Campo | `pwm_control = false` | `pwm_control = true` |
|---|---|---|
| `gpio_num` | ✓ usado | ✓ usado |
| `output_invert` | ✓ usado | ✓ usado |
| `timer_idx`, `channel_idx` | ignorado | ✓ usado |
| `duty`, `freq_hz`, `resolution_bits` | ignorado | ✓ usado |

El controlador ILI9341 gestiona su propia retroiluminación de forma integrada (simple `gpio_set_level()`) usando la subestructura `backlight` de `spi_ili9341_config_t`. `backlight_config_t` está disponible para los BSP que gestionan la retroiluminación de forma independiente al controlador del panel.

---

## Resumen de las operaciones del panel

Ambos controladores implementan la misma vtable de `esp_lcd_panel_t`:

| Operación | Función ILI9341 | Función ST7796 | Comando(s) SPI |
|---|---|---|---|
| Eliminar | `panel_ili9341_del` | `lcd_panel_del` | — (solo libera memoria) |
| Reinicio | `panel_ili9341_reset` | `lcd_panel_reset` | `0x01` (SW) |
| Inicialización | `panel_ili9341_init` | `lcd_panel_init` | `0x11`,`0x36`,`0x3A`,`0xE0`,`0xE1`,`0x29` |
| Dibujar bitmap | `panel_ili9341_draw_bitmap` | `lcd_panel_draw_bitmap` | `0x2A`, `0x2B`, `0x2C` |
| Espejo | `panel_ili9341_mirror` | `lcd_panel_mirror` | `0x36` |
| Intercambiar XY | `panel_ili9341_swap_xy` | `lcd_panel_swap_xy` | `0x36` |
| Invertir color | `panel_ili9341_invert_color` | `lcd_panel_invert_color` | `0x20`/`0x21` |
| Establecer separación | `panel_ili9341_set_gap` | `lcd_panel_set_gap` | — (se guarda, se usa al dibujar) |
| Encendido/apagado de la pantalla | `panel_ili9341_disp_on_off` | `lcd_panel_disp_on_off` | `0x28`/`0x29` |

---

## Referencia detallada de los componentes

Para la documentación de cada función, las descripciones de los campos de configuración, el desglose de la tabla de comandos de inicialización y las firmas de la API pública, consulte:

➡ **[`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md)** — referencia completa de los componentes de los tres controladores de este módulo

---

## Documentación relacionada

| Documento | Contenido |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Comparación entre las familias de paneles SPI y RGB; matemáticas de orientación/rotación; coste en PCLK de `swap_xy`; convención de recuento de píxeles de `gfx.c`; `ESP3D_DYNAMIC_ROTATION_FEATURE`; tabla de referencia completa de placas |
| [`bsp_display_drivers_spi.md`](bsp_display_drivers_spi.md) | Referencia de componentes por controlador: estructuras de configuración, estructuras de panel, tablas de operaciones, diagramas de flujo de inicialización, API pública |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Controladores de bus paralelo I80 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Controladores paralelos RGB (EK9716, ILI9485, ST7262) |
| [`bsp_board_initialization.md`](bsp_board_initialization.md) | `board_init.c` por placa — llama a estos controladores y conecta `lvgl_flush_cb` |
| [`bsp_board_initialization_display.md`](bsp_board_initialization_display.md) | Inicialización del BSP específica de la pantalla: callbacks de flush, eventos de vsync, señalización de flush listo |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Controladores táctiles — la orientación debe calibrarse de forma independiente a la pantalla |
| [`guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Pasos para portar nuevas placas SPI |
