---
title: "Drivers de pantalla BSP — Bus paralelo Intel 8080 (i80)"
---

# Drivers de pantalla BSP — Bus paralelo Intel 8080 (i80)

## Introducción

El módulo `bsp_display_drivers_i80` proporciona drivers de pantalla LCD específicos de cada fabricante para pantallas conectadas mediante el **bus paralelo Intel 8080 (i80) de 8 o 16 bits**, también conocido como interfaz paralela 8080. Estos drivers se utilizan en placas ESP32-S3 en las que los requisitos de ancho de banda de la pantalla superan lo que SPI puede ofrecer, pero donde la interfaz paralela RGB, más exigente, no está disponible ni es necesaria.

Se admiten dos familias de controladores:

| Driver | Controlador | Placa |
|--------|-----------|-------|
| `disp_rm68120` | RM68120 (codificación de comandos i80 de 16 bits) | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | ST7796 (i80 estándar de 8 bits) | `esp32s3_zx3d50ce02s_usrc_4832` |

Ambos drivers se sitúan dentro de la [capa de abstracción de hardware del BSP](bsp_bsp_board_initialization.md) y envuelven el framework `esp_lcd` de ESP-IDF. Los homólogos basados en SPI de estos drivers están documentados en [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md). Los drivers de paneles paralelos RGB se encuentran en [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md).

---

## Arquitectura

### Modelo de capas

Cada driver i80 se divide en dos capas:

```mermaid
graph TD
    subgraph BSP["Capa BSP (board_init.c)"]
        BI[board_init] --> DC[disp_xxx_configure]
        BI --> IL[init_lvgl]
        IL --> FCB[lvgl_flush_cb]
        FCB -->|esp_lcd_panel_draw_bitmap| PH[Identificador del panel]
    end

    subgraph WRAPPER["Capa de envoltura (disp_rm68120.c / disp_st7796_i80.c)"]
        DC --> BUS[esp_lcd_new_i80_bus]
        BUS --> PIO[esp_lcd_new_panel_io_i80]
        PIO --> NP[esp_lcd_new_panel_xxx]
        NP --> PH
        ISR[on_color_trans_done ISR] -->|flush_ready_cb| FCready[i80_flush_ready_cb]
        FCready -->|lv_display_flush_ready| LVGL
    end

    subgraph PANEL["Capa de panel (rm68120_panel.c / st7796_i80_panel.c)"]
        PH --> INIT[panel_init]
        PH --> DRAW[panel_draw_bitmap]
        PH --> RESET[panel_reset]
        PH --> MIRROR[panel_mirror / swap_xy]
        PH --> DEL[panel_del]
    end
```

- **Capa de envoltura** — Crea el bus i80, el IO del panel y los objetos del panel. Instala el callback de la ISR que enruta la interrupción de transferencia DMA completada a la señal flush-ready de LVGL. Expone los accesores `_get_panel_handle()` y `_get_io_handle()` para la función `init_lvgl` del BSP.
- **Capa de panel** — Implementa la interfaz de despacho virtual estándar `esp_lcd_panel_t` (`init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `set_gap`, `invert_color`, `disp_on_off`, `del`). Cada función envía los comandos apropiados del controlador a través del IO i80.

---

### Mapa de componentes

```mermaid
graph LR
    subgraph RM68120
        RM_CFG["disp_rm68120_config.h\ndisp_rm68120_config_t\ndisp_rm68120_orientation_t\ndisp_rm68120_flush_ready_cb_t"]
        RM_WRAP["disp_rm68120.c\ndisp_rm68120_configure()\ndisp_rm68120_get_io_handle()\ndisp_rm68120_get_panel_handle()"]
        RM_PANEL["rm68120_panel.c\nrm68120_panel_t\nesp_lcd_new_panel_rm68120()\npanel_rm68120_*()"]
        RM_CFG --> RM_WRAP
        RM_CFG --> RM_PANEL
        RM_WRAP --> RM_PANEL
    end

    subgraph ST7796_I80
        ST_CFG["disp_st7796_i80_config.h\ndisp_st7796_i80_config_t\ndisp_st7796_i80_orientation_t\ndisp_st7796_i80_flush_ready_cb_t"]
        ST_WRAP["disp_st7796_i80.c\ndisp_st7796_i80_configure()\ndisp_st7796_i80_get_io_handle()\ndisp_st7796_i80_get_panel_handle()"]
        ST_PANEL["st7796_i80_panel.c\nst7796_i80_panel_t\nesp_lcd_new_panel_st7796_i80()\npanel_st7796_i80_*()"]
        ST_CFG --> ST_WRAP
        ST_CFG --> ST_PANEL
        ST_WRAP --> ST_PANEL
    end

    HMI["esp32s3_hmi43v3\nboard_init.c"] --> RM_WRAP
    ZX["esp32s3_zx3d50ce02s_usrc_4832\nboard_init.c"] --> ST_WRAP
```

---

## Estructuras de configuración

Ambos controladores usan estructuras de configuración que agrupan las tres subestructuras de configuración nativas de `esp_lcd` de ESP-IDF. Las asignaciones de pines **no** se almacenan aquí: provienen de constantes específicas de la placa definidas en `board_init.c` y que se pasan en el momento de la inicialización.

### `disp_rm68120_config_t`

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data pins, clock frequency, data width
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC, command bits, color space
    esp_lcd_panel_dev_config_t    panel_config;  // Reset GPIO, RGB order, bits-per-pixel
    disp_rm68120_orientation_t    orientation;   // PORTRAIT / LANDSCAPE / *_INVERTED
    uint16_t                      hor_res;       // Horizontal resolution (pixels)
    uint16_t                      ver_res;       // Vertical resolution (pixels)
} disp_rm68120_config_t;

typedef void (*disp_rm68120_flush_ready_cb_t)(void);  // ISR-safe flush-complete signal
```

### `disp_st7796_i80_config_t`

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h
typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;
    esp_lcd_panel_io_i80_config_t io_config;
    esp_lcd_panel_dev_config_t    panel_config;
    disp_st7796_i80_orientation_t orientation;
    uint16_t                      hor_res;
    uint16_t                      ver_res;
} disp_st7796_i80_config_t;

typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

Ambas estructuras son **idénticas en su forma** y solo difieren en el tipo de enum de orientación, lo que permite a los autores de placas seguir el mismo patrón al portar a una nueva placa i80.

### Orientaciones admitidas

| Valor de enum | Rotación | MADCTL `MV` | Notas |
|---|---|---|---|
| `*_ORIENTATION_PORTRAIT` | 0° | — | Orientación nativa del panel |
| `*_ORIENTATION_LANDSCAPE` | 90° | establecido | Intercambio Ancho ↔ Alto |
| `*_ORIENTATION_PORTRAIT_INVERTED` | 180° | — | MY + MX establecidos |
| `*_ORIENTATION_LANDSCAPE_INVERTED` | 270° | establecido | MY + MX + MV |

---

## API de la capa wrapper

Ambos wrappers exponen una API pública de tres funciones que sigue la misma convención.

### RM68120

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120.c

esp_err_t disp_rm68120_configure(
    const disp_rm68120_config_t *config,
    disp_rm68120_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_rm68120_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### ST7796 i80

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80.c

esp_err_t disp_st7796_i80_configure(
    const disp_st7796_i80_config_t *config,
    disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

esp_lcd_panel_handle_t    disp_st7796_i80_get_panel_handle(void);
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

La función `configure` se llama **una sola vez** durante `board_init`. Si se la vuelve a llamar, devuelve `ESP_FAIL` de inmediato: ambos wrappers guardan un puntero estático `_panel_handle` y evitan la reinicialización. Las dos funciones `get_*` devuelven los punteros almacenados estáticamente y registran un error si se llaman antes de `configure`.

---

## Capa de panel — Estructuras internas

### `rm68120_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;          // Must be first — vtable pointer
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    uint16_t                  width;         // Logical width after orientation mapping
    uint16_t                  height;        // Logical height after orientation mapping
    uint8_t                   dir;           // scr_dir_t — one of 8 scan directions
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (0x3600)
    uint8_t                   colmod_cal;    // COLMOD register (0x3A00)
} rm68120_panel_t;
```

El campo `dir` sigue una de las ocho direcciones de barrido `scr_dir_t` (por ejemplo, `SCR_DIR_LRTB`, `SCR_DIR_TBLR`) derivadas de la orientación elegida en el momento de la construcción. Es un concepto específico de RM68120: la dirección de barrido del controlador y el registro MADCTL se configuran conjuntamente para producir el orden de píxeles correcto en cada rotación, intercambiando `width` y `height` en las orientaciones apaisadas.

### `st7796_i80_panel_t`

```c
typedef struct {
    esp_lcd_panel_t           base;
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;    // MADCTL register (LCD_CMD_MADCTL)
    uint8_t                   colmod_cal;    // COLMOD register (LCD_CMD_COLMOD)
} st7796_i80_panel_t;
```

La estructura del ST7796 es más sencilla: la orientación se aplica desde la capa de envoltorio mediante `esp_lcd_panel_swap_xy` después de `panel_init`, en lugar de codificarse dentro de la estructura del panel en el momento de la construcción.

---

## Flujo de datos: del volcado de LVGL a la pantalla

El ciclo de volcado es la ruta crítica en tiempo real. Debe completarse con rapidez para que el temporizador de tick de LVGL no detenga la tarea de la interfaz de usuario en el Core 1.

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant BSP  as lvgl_flush_cb (BSP)
    participant DRV  as panel_draw_bitmap
    participant DMA  as Motor DMA I80
    participant ISR  as on_color_trans_done (ISR)
    participant CB   as i80_flush_ready_cb

    LVGL->>BSP: Renderizado completo, lv_area_t sucia
    BSP->>BSP: Intercambio opcional de bytes RGB565 (DISPLAY_SWAP_COLOR_FLAG)
    BSP->>DRV: esp_lcd_panel_draw_bitmap(x1, y1, x2+1, y2+1, px_map)
    DRV->>DRV: Enviar los registros de ventana CASET / RASET
    DRV->>DMA: esp_lcd_panel_io_tx_color(RAMWR, buf, len)
    DMA-->>ISR: Interrupción de transferencia DMA completa
    ISR->>CB: flush_ready_cb() mediante user_ctx
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: Marcar la pantalla como lista, el siguiente fotograma puede comenzar
```

**Puntos clave:**
- `on_color_trans_done` se activa desde el **contexto de ISR** (interrupción DMA del bus i80). El `flush_ready_cb` almacenado debe ser seguro para ejecutarse en un ISR. `lv_display_flush_ready` es seguro para ISR en LVGL v9.
- `esp_lcd_panel_draw_bitmap` bloquea mientras envía los parámetros del comando CASET/RASET, después inicia de forma asíncrona la transferencia DMA de píxeles y devuelve el control.
- LVGL **no** debe modificar `px_map` hasta recibir `lv_display_flush_ready`.
- Cuando la función de instantánea está activada, `lvgl_flush_cb` intercepta `px_map` antes de la llamada de dibujo para capturar los datos de píxeles sin procesar en un archivo del sistema de archivos.

---

## Diferencias en la codificación de comandos

Los dos controladores difieren fundamentalmente en el modo en que se direccionan los comandos a través del bus i80:

### RM68120 — codificación de dirección de 16 bits

El RM68120 utiliza una **palabra de comando de 16 bits** en la que el byte alto es la dirección del registro y el byte bajo es el subíndice para los registros de varios bytes. Los comandos se construyen con el patrón de desplazamiento `<< 8`:

```c
// CASET split into 4 separate single-byte writes (MSB first)
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 0, (uint16_t[]){(x_start >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 1, (uint16_t[]){x_start & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 2, (uint16_t[]){((x_end-1) >> 8) & 0xFF}, 2);
esp_lcd_panel_io_tx_param(io, (LCD_CMD_CASET << 8) + 3, (uint16_t[]){(x_end-1) & 0xFF}, 2);
// Pixel data
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR << 8, color_data, len);
```

Esta codificación de 16 bits requiere que `bus_config` se configure para un ancho de datos de 16 bits y que `io_config.lcd_cmd_bits` coincida con el modelo de direccionamiento del controlador.

### ST7796 i80 — comandos estándar de 8 bits

El ST7796 utiliza comandos LCD estándar de un solo byte, de forma coherente con la variante SPI del mismo controlador. Las direcciones de columna y fila se empaquetan en una única transacción de parámetro de 4 bytes:

```c
// CASET as a single 4-byte parameter block
esp_lcd_panel_io_tx_param(io, LCD_CMD_CASET,
    (uint8_t[]){
        (x_start >> 8) & 0xFF, x_start & 0xFF,
        ((x_end - 1) >> 8) & 0xFF, (x_end - 1) & 0xFF,
    }, 4);
esp_lcd_panel_io_tx_color(io, LCD_CMD_RAMWR, color_data, len);
```

---

## Secuencias de inicialización

### Inicialización de RM68120

El RM68120 requiere una extensa secuencia de registros específica del fabricante en `rm68120_reg_config()` antes de que el panel pueda usarse:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_rm68120] --> B[Reservar rm68120_panel_t]
    B --> C[Configurar el GPIO de reset]
    C --> D[Asignar la orientación a dir + madctl_val + intercambio de ancho/alto]
    D --> E[Establecer colmod_cal a partir de bits_per_pixel]
    E --> F[Conectar los punteros de función de la vtable]
    F --> G[Devolver el identificador del panel]
    G --> H[panel_rm68120_reset]
    H --> I[Conmutación de GPIO 20ms en cada flanco\no SW SWRESET + 20ms]
    I --> J[panel_rm68120_init]
    J --> K[rm68120_reg_config\nhabilitación de página + tablas gamma\n+ alimentación + VCOM + temporización]
    K --> L[SLPOUT + retardo de 100ms]
    L --> M[MADCTL - dirección de escaneo]
    M --> N[COLMOD - formato de píxel]
    N --> O[DISPON]
```

`rm68120_reg_config` envía aproximadamente 200 escrituras de registros repartidas por varias páginas del fabricante:

| Rango de registros | Propósito |
|---|---|
| `F000–F004` | Habilitación de página (desbloquea los registros del fabricante) |
| `D1xx–D6xx` | Curvas de corrección gamma de 6 canales (52 puntos cada una, R/G/B positivas y negativas) |
| `B0xx–B2xx` | Ajuste de tensión AVDD |
| `B1xx` | Ajuste de tensión AVEE |
| `B6xx–B9xx` | Elevación de AVDD / AVEE / VCL |
| `BAxx` | Tensión VGLX |
| `BCxx–BDxx` | Tensiones de referencia gamma (VGMP / VGMN) |
| `BE01` | Nivel VCOM |
| `B700, C80x` | Control Gate EQ y temporización de la pantalla |
| `3500` | Habilitación de la señal TE (tearing effect) |
| `3A00` | COLMOD (formato de píxel) |
| `3600` | Control de acceso a datos de memoria (MADCTL) |

### Inicialización de ST7796 i80

El ST7796 utiliza una secuencia mínima, idéntica en estructura a su equivalente SPI:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796_i80] --> B[Asignar st7796_i80_panel_t]
    B --> C[Configurar el GPIO de reinicio]
    C --> D[Asignar el orden RGB a madctl_val]
    D --> E[Establecer colmod_cal a partir de bits_per_pixel]
    E --> F[Conectar los punteros de función de la vtable]
    F --> G[Devolver el identificador del panel]
    G --> H[panel_st7796_i80_reset]
    H --> I[Conmutación de GPIO 10ms en cada flanco\no SW SWRESET + 20ms]
    I --> J[panel_st7796_i80_init]
    J --> K[SLPOUT + 100ms]
    K --> L[MADCTL]
    L --> M[COLMOD]
    M --> N[DISPON]
    N --> O[Wrapper: invert_color true]
    O --> P[Wrapper: swap_xy si es apaisado]
```

---

## Referencia de operaciones del panel

Todas las operaciones siguen el contrato de la vtable `esp_lcd_panel_t`. Ambos controladores implementan el conjunto completo:

| Operación | Función de RM68120 | Función de ST796 i80 | Notas |
|-----------|-----------------|---------------------|-------|
| Eliminar | `panel_rm68120_del` | `panel_st7796_i80_del` | Libera el GPIO de reinicio, libera la estructura |
| Reiniciar | `panel_rm68120_reset` | `panel_st7796_i80_reset` | HW (GPIO) o SW (SWRESET) |
| Inicializar | `panel_rm68120_init` | `panel_st7796_i80_init` | Envía la secuencia de inicialización del fabricante |
| Dibujar bitmap | `panel_rm68120_draw_bitmap` | `panel_st7796_i80_draw_bitmap` | CASET → RASET → RAMWR |
| Invertir color | `panel_rm68120_invert_color` | `panel_st7796_i80_invert_color` | INVON / INVOFF |
| Espejar | `panel_rm68120_mirror` | `panel_st7796_i80_mirror` | Bits MX / MY en MADCTL |
| Intercambiar XY | `panel_rm68120_swap_xy` | `panel_st7796_i80_swap_xy` | Bit MV en MADCTL |
| Fijar separación | `panel_rm68120_set_gap` | `panel_st7796_i80_set_gap` | Desplazamiento de coordenadas (x_gap, y_gap) |
| Pantalla encendida/apagada | `panel_rm68120_disp_off` | `panel_st7796_i80_disp_off` | DISPON / DISPOFF |

### Dibujar bitmap — Cálculo de la dirección de la ventana

Ambos controladores aplican el desplazamiento `x_gap`/`y_gap` antes de enviar la dirección de la ventana:

```
effective_x_start = x_start + x_gap
effective_y_start = y_start + y_gap
effective_x_end   = x_end   + x_gap   (stored as x_end - 1 in CASET register)
effective_y_end   = y_end   + y_gap   (stored as y_end - 1 in RASET register)
transfer_bytes    = (x_end - x_start) × (y_end - y_start) × bits_per_pixel / 8
```

El mecanismo de gap gestiona los desfases entre la resolución física y la lógica cuando el área activa de un panel no empieza en la dirección 0,0 del controlador. Consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para conocer el contexto más amplio del diseño de orientación y de gap.

---

## Integración de placas

### `esp32s3_hmi43v3` — RM68120

```
board_init()
 ├── activity_manager_init()
 ├── init_io_expander()                    ← TCA9554/CH422G: reset/power-enable lines
 ├── disp_rm68120_configure(               ← create i80 bus + RM68120 panel
 │       &disp_rm68120_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()               ← see bsp_touch_controllers.md
 └── init_lvgl()
      ├── lv_init()
      ├── disp_rm68120_get_panel_handle()  ← retrieve handle for LVGL user_data
      ├── lv_display_create(WIDTH, HEIGHT)
      ├── heap_caps_malloc(DMA) × 1 or 2  ← DMA-capable SRAM draw buffers
      ├── lv_display_set_flush_cb(lvgl_flush_cb)
      └── esp_timer periodic (LVGL tick)
```

El expander de IO (`init_io_expander`) de esta placa controla las líneas de habilitación de alimentación y de reinicio del RM68120. Los pines del bus de datos i80 están conectados directamente a la matriz GPIO del ESP32-S3. Consulte [bsp_io_expanders.md](bsp_io_expanders.md) para ver el controlador del expander de IO.

### `esp32s3_zx3d50ce02s_usrc_4832` — ST7796 i80

```
board_init()
 ├── activity_manager_init()
 ├── backlight_configure()                     ← PWM backlight (optional)
 │   backlight_set(0)                          ← start dark, avoid flash on boot
 ├── disp_st7796_i80_configure(                ← create i80 bus + ST7796 panel
 │       &disp_st7796_i80_default_config,
 │       i80_flush_ready_cb)
 ├── init_touch_controller()
 └── init_lvgl()
      ├── lv_init()
      ├── disp_st7796_i80_get_panel_handle()
      └── ... (identical LVGL setup pattern)
```

---

## Diagrama de dependencias

```mermaid
graph TD
    BSP_BOARD[bsp_bsp_board_initialization] -->|llama a configure| I80[bsp_display_drivers_i80]

    I80 -->|esp_lcd_new_i80_bus\nesp_lcd_new_panel_io_i80| ESP_LCD[ESP-IDF esp_lcd]
    I80 -->|lv_display_flush_ready| LVGL[LVGL v9]
    I80 -->|esp3d_log_e / esp3d_log| LOG[esp3d_log]
    I80 -->|gpio_config / gpio_set_level| IDF_GPIO[ESP-IDF GPIO]
    I80 -->|vTaskDelay| FREERTOS[FreeRTOS]

    BSP_BOARD -->|Líneas E/S / reinicio| IO_EXP[bsp_io_expanders]
    BSP_BOARD -->|PWM de retroiluminación| BACKLIGHT[disp_backlight]
    BSP_BOARD -->|lectura táctil| TOUCH[bsp_touch_controllers]
```

---

## Consideraciones de memoria y temporización

### Búferes DMA

Los búferes de dibujo de LVGL deben asignarse con `MALLOC_CAP_DMA` porque el motor DMA de i80 lee directamente de ellos:

```c
lvgl_buf1 = heap_caps_malloc(draw_buf_size, MALLOC_CAP_DMA);
```

En ESP32-S3, la memoria compatible con DMA es la SRAM interna. En ambas placas se utiliza un modo de renderizado parcial (`LV_DISPLAY_RENDER_MODE_PARTIAL`) para mantener un tamaño de búfer manejable dadas las limitaciones de SRAM del ESP32. El doble búfer (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`) se puede activar para permitir que LVGL renderice en un búfer mientras el motor DMA transfiere el otro.

### Restricciones de la ISR

`i80_flush_ready_cb` se ejecuta en **contexto de interrupción**:

```c
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // ISR-safe in LVGL v9
}
```

El shim interno `disp_*_notify_flush_ready`, registrado como `on_color_trans_done` en `esp_lcd_panel_io_i80_config_t.user_ctx`, vuelve a convertir el puntero de contexto a `disp_*_flush_ready_cb_t` y lo llama. Esta función no debe invocar ninguna API de FreeRTOS bloqueante (nada de `xQueueSend`, `vTaskDelay`, `xSemaphoreTake`, etc.).

### Intercambio de bytes de color

Ambas placas aplican de forma condicional un intercambio de bytes en los datos de píxel RGB565 antes de llamar a `esp_lcd_panel_draw_bitmap`:

```c
if (DISPLAY_SWAP_COLOR_FLAG) {
    lv_draw_sw_rgb565_swap(px_map, pixel_count);
}
```

Esto compensa las diferencias de endianness entre la representación interna de color de LVGL y lo que espera el controlador i80. Si el intercambio es necesario depende del cableado de la placa y de la configuración del controlador.

---

## Resumen comparativo de controladores

| Aspecto | RM68120 | ST7796 i80 |
|--------|---------|-----------|
| Ancho de la palabra de comando | 16 bits (`cmd << 8`) | 8 bits (estándar) |
| Longitud de la secuencia de inicialización | ~200 escrituras de registros (tablas gamma + alimentación) | ~5 comandos |
| Gestión de la orientación | Interna (campo `dir`, 8 direcciones de barrido, MADCTL por orientación) | `swap_xy` / `mirror` aplicados por el envoltorio tras la inicialización |
| Inversión de color | INVON / INVOFF explícitos | El envoltorio llama a `invert_color(true)` tras la inicialización |
| Bits por píxel | 16 / 18 / 24 | 16 / 18 / 24 |
| Orden de los elementos RGB | RGB o BGR mediante `madctl_val` | RGB o BGR mediante `madctl_val` |
| Ancho del pulso de reinicio | 20 ms en cada flanco | 10 ms en cada flanco |
| Placa de uso | `esp32s3_hmi43v3` | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Documentación relacionada

- [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) — Controladores de panel SPI (ILI9341, ST7796 SPI)
- [bsp_display_drivers_rgb.md](bsp_display_drivers_rgb.md) — Controladores de panel RGB paralelo (EK9716, ILI9485, ST7262)
- [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) — Secuencia completa de inicialización de la placa e indicadores de funciones de la pantalla
- [bsp_io_expanders.md](bsp_io_expanders.md) — Expandidores de E/S TCA9554 / CH422G usados para el reinicio y la alimentación del panel en HMI43v3
- [bsp_touch_controllers.md](bsp_touch_controllers.md) — Controladores de táctil emparejados con estas pantallas
- [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) — Arquitectura de controladores de pantalla de alto nivel: SPI frente a i80 frente a RGB, resolución física/lógica, cálculo de la rotación
