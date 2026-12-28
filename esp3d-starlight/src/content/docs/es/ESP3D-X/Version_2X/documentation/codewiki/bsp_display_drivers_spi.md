---
title: "Controladores de pantallas BSP — SPI (`bsp_display_drivers_spi`)"
---

# Controladores de pantallas BSP — SPI (`bsp_display_drivers_spi`)

## Introducción

El módulo `bsp_display_drivers_spi` proporciona controladores a nivel de hardware para los controladores de paneles SPI de todas las placas ESP32 que conectan su pantalla TFT LCD mediante un bus SPI de 4 hilos. Es la capa más baja de la pila de pantalla: gestiona el bus SPI, configura el IC del panel y expone un `esp_lcd_panel_handle_t` que consume la capa de inicialización de la placa BSP para conectar el callback de volcado de LVGL.

Se admiten dos controladores de pantalla:

| Controlador | IC | Resolución típica | Placas |
|---|---|---|---|
| `disp_ili9341` | ILI9341 | 240 × 320 | `pibot_pendant_v1_0`, `esp32_2432s028r` |
| `disp_st7796` | ST7796 | 320 × 480 | `esp32_3248s035c`, `esp32_3248s035r`, `esp32s3_bzm_tft35_gt911` |

Una estructura de configuración compartida de retroiluminación (`disp_backlight`) también forma parte de este módulo y es referenciada por ambos controladores.

> **Nota sobre el alcance:** Este módulo cubre los controladores de paneles solo SPI. Para los controladores de bus paralelo Intel 8080 (i80), consulte [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md). Para los controladores paralelo RGB, consulte [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md). Para los cálculos de orientación/rotación y el modelo de resolución física frente a lógica compartido por todos los tipos de pantalla, consulte [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph LVGL["LVGL (Core 1)"]
        LV[lv_display_t]
        FLUSH[lvgl_flush_cb]
        TICK[increase_lvgl_tick]
    end

    subgraph BSP["Inicialización de la placa BSP (board_init.c)"]
        BINIT[board_init]
        ILVGL[init_lvgl]
        NOTIFY[notify_lvgl_flush_ready]
    end

    subgraph SPI_DRIVERS["bsp_display_drivers_spi"]
        subgraph ILI9341["disp_ili9341"]
            ILI_CFG[spi_ili9341_config_t]
            ILI_CONF[ili9341_spi_configure]
            ILI_PANEL[ili9341_panel_t]
            ILI_IO[ili9341_spi_get_io_handle]
            ILI_PH[ili9341_spi_get_panel_handle]
        end

        subgraph ST7796["disp_st7796"]
            ST_CFG[spi_st7796_config_t\nesp_spi_st7796_config_t]
            ST_CONF[esp_lcd_new_panel_st7796]
            ST_PANEL[lcd_panel_t]
            ST_IO[st7796_spi_get_io_handle]
            ST_PH[st7796_spi_get_panel_handle]
        end

        subgraph BL["disp_backlight"]
            BL_CFG[backlight_config_t]
        end
    end

    subgraph ESP_LCD["ESP-IDF esp_lcd"]
        LCD_IO[esp_lcd_panel_io_handle_t]
        LCD_PANEL[esp_lcd_panel_handle_t]
        SPI_BUS[spi_bus_initialize]
        LCD_OPS[esp_lcd_panel_ops\ndraw_bitmap / mirror / swap_xy / ...]
    end

    BINIT --> ILI_CFG
    BINIT --> ST_CFG
    BINIT --> BL_CFG
    ILI_CFG --> ILI_CONF
    ST_CFG --> ST_CONF
    ILI_CONF --> SPI_BUS
    ST_CONF --> SPI_BUS
    ILI_CONF --> LCD_IO
    ILI_CONF --> LCD_PANEL
    ST_CONF --> LCD_IO
    ST_CONF --> LCD_PANEL
    ILI_PANEL --> LCD_OPS
    ST_PANEL --> LCD_OPS
    ILVGL --> ILI_IO
    ILVGL --> ILI_PH
    ILVGL --> ST_IO
    ILVGL --> ST_PH
    LCD_PANEL --> LV
    LCD_IO --> NOTIFY
    FLUSH --> LCD_OPS
    NOTIFY --> LV
```

---

## Posición del módulo en la HAL

```mermaid
graph LR
    HAL[Hardware_Abstraction_Layer]
    BSP[bsp]
    SPI[bsp_display_drivers_spi]
    I80[bsp_display_drivers_i80]
    RGB[bsp_display_drivers_rgb]
    TOUCH[bsp_touch_controllers]
    BOARD[bsp_bsp_board_initialization]
    BUS[bsp_bus_drivers]

    HAL --> BSP
    BSP --> SPI
    BSP --> I80
    BSP --> RGB
    BSP --> TOUCH
    BSP --> BOARD
    BSP --> BUS

    BOARD -->|llama a configure + get_handles| SPI
    BOARD -->|llama a configure + get_handles| I80
    BOARD -->|hace referencia a estructuras de configuración| RGB
    SPI -->|puede compartir bus SPI con| TOUCH
```

---

## Mapa de archivos

```
hardware/common/drivers/
├── disp_ili9341/
│   ├── disp_ili9341_config.h   — spi_ili9341_config_t, orientation enum
│   └── disp_ili9341_spi.c      — full ILI9341 panel driver + configure entry point
├── disp_st7796/
│   ├── disp_st7796_config.h    — spi_st7796_config_t, orientation enum (modern API)
│   ├── st7796.h                — esp_spi_st7796_config_t, esp_spi_bus_st7796_config_t
│   └── st7796.c                — full ST7796 panel driver
└── disp_backlight/
    └── disp_backlight_config.h — backlight_config_t (GPIO or PWM/LEDC)
```

---

## Referencia de componentes

### 1. Controlador SPI ILI9341 (`disp_ili9341`)

#### 1.1 Configuración — `spi_ili9341_config_t`

**Archivo:** `hardware/common/drivers/disp_ili9341/disp_ili9341_config.h`

Una única estructura plana, agrupada en subestructuras con nombre, que recopila todos los parámetros ajustables de la pantalla ILI9341:

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_ili9341_orientation_t orientation;
             bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_ili9341_config_t;
```

**Valores de orientación** (`spi_ili9341_orientation_t`):

| Valor | Bits MADCTL establecidos | Resultado físico |
|---|---|---|
| `SPI_ILI9341_ORIENTATION_PORTRAIT` (0) | MX | 0° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE` (1) | MX + MY + MV | 90° — 320 × 240 |
| `SPI_ILI9341_ORIENTATION_PORTRAIT_INVERTED` (2) | MY | 180° — 240 × 320 |
| `SPI_ILI9341_ORIENTATION_LANDSCAPE_INVERTED` (3) | MV | 270° — 320 × 240 |

**Campos principales:**

| Campo | Propósito |
|---|---|
| `spi_bus.is_master` | Establézcalo en `true` para que el controlador llame a `spi_bus_initialize()`. Establézcalo en `false` cuando el bus sea compartido (p. ej., compartido con la pantalla táctil XPT2046). |
| `spi_bus.clock_speed_hz` | Valor típico: 40 MHz para ILI9341. |
| `interface.swap_color_bytes` | Cuando es `true`, selecciona `LCD_RGB_ELEMENT_ORDER_BGR` e invierte el orden de los bytes de la salida RGB565 de LVGL para que coincida con el orden de bytes nativo del panel. |
| `lvgl.enable_callbacks` | Debe ser `true` para conectar `on_color_trans_done` → `notify_lvgl_flush_ready`. |
| `backlight.pin` | Establézcalo a `-1` si la retroiluminación se controla por PWM mediante un controlador independiente o no está presente. |

#### 1.2 Estructura interna del panel — `ili9341_panel_t`

**Archivo:** `hardware/common/drivers/disp_ili9341/disp_ili9341_spi.c`

```c
typedef struct {
    esp_lcd_panel_t base;           // must be first — cast target for esp_lcd ops
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap;                      // pixel offset applied to every draw_bitmap call
    int y_gap;
    uint8_t fb_bits_per_pixel;      // 16 (RGB565) or 24 (RGB666)
    uint8_t madctl_val;             // live MADCTL register shadow
    uint8_t colmod_val;             // live COLMOD register shadow
    const ili9341_init_cmd_t *init_cmds;
    uint16_t init_cmds_size;
} ili9341_panel_t;
```

El campo `madctl_val` es la copia en tiempo de ejecución del registro MADCTL del ILI9341 (0x36). Todas las operaciones de orientación (`mirror`, `swap_xy`) actualizan este campo y lo escriben de inmediato en el panel.

#### 1.3 Tabla de comandos de inicialización — `ili9341_init_commands[]`

El controlador incluye una tabla `ili9341_init_cmd_t` integrada que cubre:

- Control de alimentación A/B (0xCB, 0xCF)
- Control de temporización del controlador A/B (0xE8, 0xEA)
- Control de la secuencia de encendido (0xED)
- Control de la relación de bomba (0xF7)
- Control de alimentación 1 y 2 (0xC0, 0xC1)
- VCOM Control 1 (0xC5) — ajustado para corregir el halo de borde blanco al arrancar; VCOM Control 2 se omite deliberadamente para preservar el valor de fábrica en la NVM
- Control de la frecuencia de fotogramas a 70 Hz (0xB1)
- Control de la función de pantalla (0xB6)
- Desactivación de 3-Gamma (0xF2)
- Corrección gamma positiva y negativa (0xE0, 0xE1)

La tabla termina con una entrada centinela con `data_bytes == 0xFF`. MADCTL, COLMOD, SLPOUT y DISPON se envían después de la tabla en un orden controlado.

#### 1.4 Operaciones del panel

Todas las operaciones implementan la vtable de `esp_lcd_panel_t`:

| Función | Comando(s) | Notas |
|---|---|---|
| `panel_ili9341_reset` | HW: conmutación de GPIO; SW: `SWRESET` (0x01) | Retardos de 10 ms alrededor de la conmutación HW; 20 ms tras el reinicio SW |
| `panel_ili9341_init` | Tabla de alimentación/temporización/gamma → `MADCTL` → `COLMOD` → `SLPOUT` | Retardo de 120 ms tras `SLPOUT` antes de `DISPON` |
| `panel_ili9341_draw_bitmap` | `CASET` (0x2A) → `RASET` (0x2B) → `RAMWR` (0x2C) | Aplica los desplazamientos `x_gap`/`y_gap`; número de bytes = `(x_end-x_start) × (y_end-y_start) × fb_bits_per_pixel / 8` |
| `panel_ili9341_mirror` | `MADCTL` (0x36) | Establece/borra `MX_BIT` y `MY_BIT` en `madctl_val` |
| `panel_ili9341_swap_xy` | `MADCTL` (0x36) | Establece/borra `MV_BIT` en `madctl_val` |
| `panel_ili9341_invert_color` | `INVON` (0x21) / `INVOFF` (0x20) | |
| `panel_ili9341_set_gap` | — (solo se almacena) | Desplazamiento aplicado en `draw_bitmap` |
| `panel_ili9341_disp_on_off` | `DISPON` (0x29) / `DISPOFF` (0x28) | |
| `panel_ili9341_del` | — | Reinicia el GPIO de RST y libera `ili9341_panel_t` |

#### 1.5 Secuencia de inicialización

`ili9341_spi_configure()` es el único punto de entrada público. Ejecuta la secuencia de inicialización completa:

```mermaid
flowchart TD
    A[ili9341_spi_configure] --> B[Configure backlight GPIO\ninitially OFF]
    B --> C{spi_bus.is_master?}
    C -- sí --> D[spi_bus_initialize]
    C -- no --> E[skip bus init\nbus already shared]
    D --> F[esp_lcd_new_panel_io_spi\ncreates io_handle]
    E --> F
    F --> G[esp_lcd_new_panel_ili9341\ncreates panel_handle\nmaps vtable]
    G --> H[esp_lcd_panel_reset\nhardware or software reset]
    H --> I[esp_lcd_panel_init\npower/timing/gamma cmds\nMADCTL + COLMOD + SLPOUT]
    I --> J[esp_lcd_panel_swap_xy\nper orientation]
    J --> K[esp_lcd_panel_mirror\nsegún la orientación]
    K --> L{invert_colors?}
    L -- sí --> M[esp_lcd_panel_invert_color]
    L -- no --> N
    M --> N[esp_lcd_panel_disp_on_off true\nDISPON]
    N --> O[Retroiluminación GPIO ON]
    O --> P[return ESP_OK\n_is_initialized = true]
```

#### 1.6 API pública

```c
// Configure and fully initialize the ILI9341 panel (call once from board_init.c)
esp_err_t ili9341_spi_configure(const spi_ili9341_config_t *config);

// Retrieve handles for use by init_lvgl()
esp_lcd_panel_handle_t    ili9341_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t ili9341_spi_get_io_handle(void);
```

---

### 2. Controlador SPI ST7796 (`disp_st7796`)

#### 2.1 Estructuras de configuración

El controlador ST7796 incluye dos APIs de configuración paralelas:

**`esp_spi_st7796_config_t` / `esp_spi_bus_st7796_config_t`** — definidas en `st7796.h`, utilizadas por las placas que llaman a `esp_lcd_new_panel_st7796()` directamente:

```c
typedef struct {
    uint32_t spi_host_index;
    int16_t pin_miso, pin_mosi, pin_clk;
    bool is_master;
    int16_t max_transfer_sz, dma_channel;
    int16_t quadwp_io_num, quadhd_io_num;
} esp_spi_bus_st7796_config_t;

typedef struct {
    esp_lcd_panel_dev_config_t    panel_dev_config;
    esp_spi_bus_st7796_config_t   spi_bus_config;
    esp_lcd_panel_io_spi_config_t disp_spi_cfg;
    esp_spi_st7796_orientation_t  orientation;
    uint16_t hor_res, ver_res;
} esp_spi_st7796_config_t;
```

**`spi_st7796_config_t`** — definida en `disp_st7796_config.h`, la API más nueva con subestructuras agrupadas que sigue la misma forma que `spi_ili9341_config_t`:

```c
typedef struct {
    struct { int host; bool is_master; int miso_pin; int mosi_pin; int sclk_pin;
             int cs_pin; int dc_pin; int rst_pin;
             uint32_t clock_speed_hz; int max_transfer_sz; } spi_bus;
    struct { int channel; int quadwp_pin; int quadhd_pin; } dma;
    struct { int pin; int on_level; } backlight;
    struct { int width; int height;
             spi_st7796_orientation_t orientation; bool invert_colors; } display;
    struct { uint8_t cmd_bits; uint8_t param_bits; bool swap_color_bytes; } interface;
    struct { bool enable_callbacks; void *user_ctx;
             esp_lcd_panel_io_color_trans_done_cb_t on_color_trans_done; } lvgl;
} spi_st7796_config_t;
```

**Valores de orientación** (`esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t`):

| Valor | Resultado físico |
|---|---|
| `orientation_portrait` / `SPI_ST7796_ORIENTATION_PORTRAIT` (0) | 0° — 320 × 480 |
| `orientation_landscape` / `SPI_ST7796_ORIENTATION_LANDSCAPE` (1) | 90° — 480 × 320 |
| `orientation_portrait_invert` / `SPI_ST7796_ORIENTATION_PORTRAIT_INVERTED` (2) | 180° |
| `orientation_landscape_invert` / `SPI_ST7796_ORIENTATION_LANDSCAPE_INVERTED` (3) | 270° |

#### 2.2 Estructura interna del panel — `lcd_panel_t`

**Archivo:** `hardware/common/drivers/disp_st7796/st7796.c`

```c
typedef struct {
    esp_lcd_panel_t base;
    esp_lcd_panel_io_handle_t io;
    int reset_gpio_num;
    bool reset_level;
    int x_gap, y_gap;
    unsigned int bits_per_pixel;  // 16 or 18
    uint8_t madctl_val;           // live MADCTL shadow
    uint8_t colmod_cal;           // live COLMOD shadow
} lcd_panel_t;
```

#### 2.3 Operaciones del panel

| Función | Comando(s) | Notas |
|---|---|---|
| `lcd_panel_reset` | HW: conmutación de GPIO; SW: `SWRESET` | Misma temporización que ILI9341 |
| `lcd_panel_init` | `SLPOUT` → `MADCTL` → `COLMOD` → habilitación de Extension Cmd2 (0xF0=0xC3) → Gamma positivo/negativo (0xE0, 0xE1) → deshabilitación de Extension Cmd2 (0xF0=0x3C) → `DISPON` | `DISPON` se envía dentro de `init`; a diferencia de ILI9341, no se envía por separado en `_configure` |
| `lcd_panel_draw_bitmap` | `CASET` → `RASET` → `RAMWR` | Codificación del flujo de píxeles idéntica a ILI9341 |
| `lcd_panel_mirror` | `MADCTL` | Bits MX/MY |
| `lcd_panel_swap_xy` | `MADCTL` | Bit MV |
| `lcd_panel_invert_color` | `INVON` / `INVOFF` | |
| `lcd_panel_set_gap` | — | Se almacena y se aplica en `draw_bitmap` |
| `lcd_panel_disp_on_off` | `DISPON` / `DISPOFF` | |
| `lcd_panel_del` | — | Reinicio por GPIO + `free` |

#### 2.4 Inicialización mediante `esp_lcd_new_panel_st7796`

A diferencia del controlador ILI9341, que tiene una fachada `_configure` separada, el controlador ST7796 utiliza `esp_lcd_new_panel_st7796()` como su única fábrica, que internamente llama a `reset` e `init`:

```mermaid
flowchart TD
    A[esp_lcd_new_panel_st7796] --> B[Allocate lcd_panel_t\nconfigure GPIO for RST pin]
    B --> C[Populate vtable:\ndel / reset / init / draw_bitmap\nmirror / swap_xy / set_gap\ninvert_color / disp_on_off]
    C --> D[esp_lcd_panel_reset\nHW or SW reset]
    D --> E[esp_lcd_panel_init\nSLPOUT + MADCTL + COLMOD\nGamma + DISPON]
    E --> F{¿orientación?}
    F -- landscape or\nlandscape_invert --> G[esp_lcd_panel_swap_xy true]
    F -- portrait or\nportrait_invert --> H[Omitir swap_xy]
    G --> I{¿orientación?}
    H --> I
    I -- portrait_invert o\nlandscape_invert --> J[esp_lcd_panel_mirror true true]
    I -- retrato o\npaisaje --> K[omitir espejo]
    J --> L[devolver el identificador de disp_panel]
    K --> L
```

#### 2.5 API pública

```c
// Factory — creates, resets, and inits the ST7796 panel in one call.
// io must be created by the board-init layer before calling this.
esp_err_t esp_lcd_new_panel_st7796(const esp_lcd_panel_io_handle_t io,
                                   const esp_spi_st7796_config_t *panel_cfg,
                                   esp_lcd_panel_handle_t *disp_panel);

// Handle accessors used by init_lvgl() (board-specific wrappers)
esp_lcd_panel_handle_t    st7796_spi_get_panel_handle(void);
esp_lcd_panel_io_handle_t st7796_spi_get_io_handle(void);
```

---

### 3. Configuración de la retroiluminación (`disp_backlight`)

**Archivo:** `hardware/common/drivers/disp_backlight/disp_backlight_config.h`

```c
typedef struct {
    bool pwm_control;        // true → LEDC PWM; false → simple GPIO on/off
    bool output_invert;      // invert the logic level
    gpio_num_t gpio_num;
    // PWM-only fields (ignored when pwm_control = false):
    int     timer_idx;       // ledc_timer_t
    int     channel_idx;     // ledc_channel_t
    uint8_t duty;            // 0–255
    uint16_t freq_hz;
    uint8_t resolution_bits;
} backlight_config_t;
```

Cuando `pwm_control = false`, solo se utilizan `gpio_num` y `output_invert`; el controlador aplica un nivel lógico fijo. Este es el caso habitual en las placas TFT SPI, donde el brillo está completamente encendido o apagado.

> **Nota:** En ambos controladores SPI, el control GPIO básico de la retroiluminación (encendido/apagado) está integrado directamente en `spi_ili9341_config_t.backlight` y `spi_st7796_config_t.backlight`, y se gestiona por completo dentro de la función de configuración del controlador. `backlight_config_t` se utiliza en las placas que gestionan la retroiluminación de forma independiente al controlador del panel (por ejemplo, para la regulación PWM mediante LEDC).

---

## Integración con LVGL

Los controladores SPI no llaman directamente a ninguna API de LVGL. La capa de inicialización de la placa ([`bsp_bsp_board_initialization`](bsp_bsp_board_initialization.md)) gestiona el puente de integración mediante tres funciones: `init_lvgl`, `lvgl_flush_cb` y `notify_lvgl_flush_ready`.

### Flujo de datos: del volcado de LVGL a la transferencia SPI

```mermaid
sequenceDiagram
    participant LV as LVGL<br/>(Core 1)
    participant BSP as board_init.c<br/>lvgl_flush_cb
    participant DRV as Controlador de panel SPI<br/>(ili9341 / st7796)
    participant HW as Hardware LCD<br/>(bus SPI + IC del panel)

    LV->>BSP: lvgl_flush_cb(disp, area, px_map)
    note over BSP: opcional: intercepción para la función de captura<br/>(escritura de px_map por fragmentos en un archivo SD, 120 B/fragmento)
    BSP->>BSP: intercambio de bytes RGB565 opcional<br/>lv_draw_sw_rgb565_swap()<br/>si DISPLAY_SWAP_COLOR_FLAG
    BSP->>DRV: esp_lcd_panel_draw_bitmap(<br/>panel_handle, x1, y1, x2+1, y2+1, px_map)
    DRV->>HW: CASET: definir la ventana de columnas
    DRV->>HW: RASET: definir la ventana de filas
    DRV->>HW: RAMWR + ráfaga de píxeles DMA
    HW-->>BSP: IRQ de on_color_trans_done<br/>(transferencia DMA SPI completada)
    BSP->>LV: lv_display_flush_ready(disp)<br/>mediante notify_lvgl_flush_ready()
```

### `notify_lvgl_flush_ready` — Callback de finalización de volcado

```c
static bool notify_lvgl_flush_ready(esp_lcd_panel_io_handle_t panel_io,
                                    esp_lcd_panel_io_event_data_t *edata,
                                    void *user_ctx)
{
    lv_display_t *disp = (lv_display_t *)user_ctx;
    lv_display_flush_ready(disp);   // unblocks LVGL's render cycle
    return false;
}
```

Este callback se registra en `init_lvgl()` mediante:

```c
const esp_lcd_panel_io_callbacks_t cbs = {
    .on_color_trans_done = notify_lvgl_flush_ready,
};
esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display);
```

El `user_ctx` es el puntero `lv_display_t *`, por lo que el callback no depende del estado global. `notify_lvgl_flush_ready` debe activarse mediante `lvgl.enable_callbacks = true` en la configuración del controlador; cuando los callbacks están desactivados, `lvgl_flush_cb` debe llamar a `lv_display_flush_ready()` directamente (modo síncrono).

> ⚠️ **Restricción de hilos de LVGL:** `lv_display_flush_ready()` debe llamarse desde fuera de la tarea de LVGL o desde un contexto seguro para ISR. El callback de finalización del DMA SPI se ejecuta en un contexto de ISR de ESP-IDF, lo que satisface este requisito. Nunca se debe llamar desde dentro de `lvgl_flush_cb` cuando se usan callbacks DMA: hacerlo provoca una doble notificación y corrompe el canal de renderizado de LVGL.

### `init_lvgl` — Conexión de la pantalla a LVGL

La función `init_lvgl()` en el `board_init.c` de cada placa realiza estos pasos en orden:

1. `lv_init()` — inicializa los internos de LVGL
2. Obtener `panel_handle` e `io_handle` del controlador (`ili9341_spi_get_*` / `st7796_spi_get_*`)
3. `lv_display_create(width, height)` — crea el objeto de pantalla de LVGL
4. `heap_caps_malloc(..., MALLOC_CAP_DMA)` — asignar uno o dos búferes de dibujo con capacidad DMA
5. `lv_display_set_buffers(...)` — registra los búferes en `LV_DISPLAY_RENDER_MODE_PARTIAL`
6. `lv_display_set_user_data(lvgl_display, panel_handle)` — almacena el identificador del panel para `lvgl_flush_cb`
7. `lv_display_set_color_format(lvgl_display, LV_COLOR_FORMAT_RGB565)`
8. `lv_display_set_flush_cb(lvgl_display, lvgl_flush_cb)`
9. Crear e iniciar el `esp_timer` que llama periódicamente a `increase_lvgl_tick`
10. `esp_lcd_panel_io_register_event_callbacks(io_handle, &cbs, lvgl_display)` — conecta `notify_lvgl_flush_ready`
11. Registrar dispositivos de entrada táctil / botón / codificador / interruptor / potenciómetro según sea necesario

### Estrategia de búferes

| Configuración | Búferes | Modo de renderizado |
|---|---|---|
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | 1 × (`DISPLAY_WIDTH_PX × DISPLAY_BUFFER_LINES_NB × 2`) bytes | `LV_DISPLAY_RENDER_MODE_PARTIAL` |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | 2 × del mismo tamaño | `LV_DISPLAY_RENDER_MODE_PARTIAL` |

Ambos búferes se asignan con `MALLOC_CAP_DMA` para permitir transferencias SPI DMA sin copia. Si la asignación falla durante `init_lvgl`, se devuelve `ESP_ERR_NO_MEM` y se propaga como un error fatal de inicialización de la placa.

### Interacción con la función de instantánea

Cuando `ESP3D_SNAPSHOT_FEATURE` está activada, `lvgl_flush_cb` intercepta cada volcado parcial para escribir datos de píxeles sin procesar (en bloques de 120 bytes) en un archivo SD abierto mediante `g_snapshot.mutex` para la sincronización. Esto ocurre antes de la transferencia SPI y no afecta a la salida normal de la pantalla. Consulte `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` para ver la estructura `snapshot_state_t`.

---

## Mapeo de placa a controlador

```mermaid
graph LR
    subgraph Boards["Placas que usan controladores SPI"]
        P1[pibot_pendant_v1_0\n240x320]
        P2[esp32_2432s028r\n240x320]
        P3[esp32_3248s035c\n320x480]
        P4[esp32_3248s035r\n320x480]
        P5[esp32s3_bzm_tft35_gt911\n320x480]
        P6[dlc32_max_lcd]
    end

    subgraph Drivers["Controladores SPI"]
        ILI[disp_ili9341]
        ST[disp_st7796]
    end

    P1 --> ILI
    P2 --> ILI
    P3 --> ST
    P4 --> ST
    P5 --> ST
    P6 --> ST
```

### Notas por placa

| Placa | Controlador | CI táctil | Uso compartido del bus SPI |
|---|---|---|---|
| `pibot_pendant_v1_0` | ILI9341 | XPT2046 | Bus SPI compartido — pantalla y táctil en el mismo host |
| `esp32_2432s028r` | ILI9341 | XPT2046 | Bus SPI compartido |
| `esp32_3248s035c` | ST7796 | Capacitivo (I²C) | Pantalla en bus SPI dedicado |
| `esp32_3248s035r` | ST7796 | XPT2046 | Bus SPI compartido |
| `esp32s3_bzm_tft35_gt911` | ST7796 | GT911 (I²C) | Pantalla en bus SPI dedicado |
| `dlc32_max_lcd` | ST7796 | — | — |

Cuando el XPT2046 (táctil resistivo) comparte el bus SPI con la pantalla, `spi_bus.is_master` debe ser `true` para que el primer dispositivo inicialice el bus y `false` para los dispositivos posteriores en el mismo host. Consulte [`bsp_touch_controllers.md`](bsp_touch_controllers.md) para conocer los detalles del SPI del XPT2046.

---

## Comparación entre ILI9341 y ST7796

| Aspecto | ILI9341 | ST7796 |
|---|---|---|
| **Resolución** | 240 × 320 máx | 320 × 480 máx |
| **Punto de entrada de inicialización** | Fachada separada `ili9341_spi_configure()` | Única fábrica `esp_lcd_new_panel_st7796()` |
| **Ubicación de `DISPON`** | Después de `init`, en `_configure` mediante `disp_on_off(true)` | Dentro del propio `lcd_panel_init` |
| **Inicialización gamma** | Gamma positiva + negativa completa (0xE0, 0xE1) + amplio ajuste de alimentación | Gamma positiva + negativa mediante el bloque Extension Cmd2 (0xF0 condicionado) |
| **Profundidad de color** | 16 bits RGB565 u 18 bits RGB666 | 16 u 18 bits |
| **API de orientación** | `spi_ili9341_orientation_t` — con nombres Portrait/Landscape | `esp_spi_st7796_orientation_t` / `spi_st7796_orientation_t` |
| **Estilo de estructura de configuración** | `spi_ili9341_config_t` (subestructuras anidadas) | `esp_spi_st7796_config_t` (plana + tipos `esp_lcd`) **o** `spi_st7796_config_t` (anidada, más reciente) |
| **VCOM Control 2** | Omitido intencionadamente — conserva el valor de fábrica de la NVM | No aplica |
| **Accesores de handle** | `ili9341_spi_get_panel_handle()` / `ili9341_spi_get_io_handle()` | `st7796_spi_get_panel_handle()` / `st7796_spi_get_io_handle()` |

---

## Orientación y MADCTL

Ambos controladores utilizan el registro MADCTL (0x36) para controlar la orientación de la pantalla en tiempo de ejecución. La misma semántica de bits se aplica a ambos CI:

```
MADCTL bit layout (D7–D0):
  MY  MX  MV  ML  BGR MH  —   —
  |   |   |   |   |
  |   |   |   |   └── Color order (0=RGB, 1=BGR)
  |   |   |   └────── LCD vertical refresh direction
  |   |   └────────── Row/Column exchange (swap XY axes)
  |   └────────────── Column address order (mirror X)
  └────────────────── Row address order (mirror Y)
```

**Mapeo de orientación → MADCTL (implementación de ILI9341):**

| Orientación | swap_xy | mirror_x | mirror_y | Bits MADCTL resultantes |
|---|---|---|---|---|
| Portrait (0°) | false | true | false | MX |
| Landscape (90°) | true | true | true | MX + MY + MV |
| Portrait Inverted (180°) | false | false | true | MY |
| Landscape Inverted (270°) | true | false | false | MV |

Las operaciones `mirror` y `swap_xy` actualizan la copia activa de `madctl_val` y emiten de inmediato una escritura MADCTL; no hay ningún paso de aplicación diferida.

> Consulte [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para ver el análisis a nivel de sistema de la semántica de `swap_xy` + `mirror` y las convenciones de resolución física frente a lógica que se emplean en todos los tipos de controlador de pantalla.

---

## Restricciones de memoria

Todas las asignaciones siguen las reglas de memoria embebida del proyecto (ESP32, DRAM limitada):

- `ili9341_panel_t` y `lcd_panel_t` se asignan con `calloc(1, sizeof(...))`; siempre se comprueban frente a `NULL` y devuelven `ESP_ERR_NO_MEM` si fallan.
- La configuración de GPIO (`gpio_config()`) usa estructuras `io_conf` locales en la pila.
- No hay asignaciones dinámicas durante la ruta de renderizado normal (`draw_bitmap`): las transacciones SPI usan descriptores estáticos gestionados por el controlador `spi_master` de ESP-IDF.
- Los búferes de dibujo DMA de LVGL se asignan en `init_lvgl()` con `MALLOC_CAP_DMA`; el doble búfer duplica el requisito y debe sopesarse frente a la memoria heap disponible.
- La tabla `ili9341_init_commands[]` es `static const` y se coloca en flash (rodata): huella de DRAM nula en tiempo de ejecución.

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura del controlador de pantalla a nivel de sistema; resolución física frente a lógica; cálculo de orientación/rotación para todos los tipos de controlador |
| [`bsp_display_drivers_i80.md`](bsp_display_drivers_i80.md) | Controladores de pantalla de bus paralelo Intel 8080 (RM68120, ST7796 i80) |
| [`bsp_display_drivers_rgb.md`](bsp_display_drivers_rgb.md) | Controladores de pantalla de bus paralelo RGB (EK9716, ILI9485, ST7262) |
| [`bsp_bsp_board_initialization.md`](bsp_bsp_board_initialization.md) | Capa de inicialización de la placa que llama a estos controladores y conecta LVGL |
| [`bsp_touch_controllers.md`](bsp_touch_controllers.md) | Controladores táctiles — XPT2046 puede compartir el bus SPI con la pantalla |
| [`features_ui.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) | Matriz UI TFT / LVGL × SKU que muestra qué placas usan qué controlador de pantalla |
