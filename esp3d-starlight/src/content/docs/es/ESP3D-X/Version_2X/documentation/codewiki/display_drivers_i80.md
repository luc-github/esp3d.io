---
title: "Controladores de pantalla — Bus paralelo Intel 8080 (i80)"
---

# Controladores de pantalla — Bus paralelo Intel 8080 (i80)

## Introducción

El módulo `display_drivers_i80` proporciona controladores de paneles LCD compatibles con ESP-IDF para el **bus paralelo Intel 8080 (i80)**, también conocido como «interfaz MCU compatible con 8080» o interfaz «paralelo de 8/16 bits». A diferencia de las interfaces SPI (serie) o de flujo RGB, el bus i80 transfiere los datos de píxeles a través de un bus de datos paralelo ancho (8 o 16 líneas de datos), lo que le ofrece un ancho de banda muy superior al de SPI manteniendo al mismo tiempo una temporización controlada por el MCU, una ventaja clave para pantallas medianas y grandes en ESP32-S3.

Este módulo se sitúa en la capa de abstracción de hardware (HAL) como par de [display_drivers_spi.md](display_drivers_spi.md) y [display_drivers_rgb.md](display_drivers_rgb.md). Lo consumen exclusivamente el código BSP específico de cada placa; la capa de aplicación (LVGL, UI Manager) nunca lo llama directamente.

Se admiten dos familias de controladores:

| Sub-controlador | Controlador | Bus | Placa típica |
|---|---|---|---|
| `disp_rm68120` | Raydium RM68120 | i80 de 16 bits | `esp32s3_hmi43v3` |
| `disp_st7796_i80` | Sitronix ST7796 (modo i80) | i80 de 8/16 bits | `esp32s3_zx3d50ce02s_usrc_4832` |

---

## Descripción general de la arquitectura

Cada sub-controlador se compone de tres archivos que forman dos capas distintas:

```
┌─────────────────────────────────────────────────┐
│              BSP  (board_init.c)                │  ← board-specific pin config + lifecycle
├─────────────────────────────────────────────────┤
│  WRAPPER LAYER   disp_<ic>.c / disp_<ic>.h      │  ← bus/IO init, flush-ready plumbing
├─────────────────────────────────────────────────┤
│  PANEL LAYER     <ic>_panel.c / <ic>_panel.h    │  ← esp_lcd_panel_t vtable implementation
├─────────────────────────────────────────────────┤
│  ESP-IDF esp_lcd  (esp_lcd_panel_io / ops)      │  ← IDF i80 bus + DMA engine
└─────────────────────────────────────────────────┘
```

### Responsabilidades de las capas

| Capa | Archivos | Responsabilidad |
|---|---|---|
| BSP | `boards/<board>/components/bsp/board_init.c` | Mapeo de pines, estructuras de configuración, llama a `disp_<ic>_configure()`, conecta la cadena de volcado de LVGL |
| Wrapper | `disp_<ic>.c`, `disp_<ic>.h` | Crea los manejadores del bus i80 y de E/S del panel, almacena los manejadores estáticos, inyecta el hook de ISR `on_color_trans_done`, expone `get_panel_handle()` / `get_io_handle()` |
| Panel | `<ic>_panel.c`, `<ic>_panel.h` | Implementa la vtable completa de `esp_lcd_panel_t`: `init`, `reset`, `draw_bitmap`, `mirror`, `swap_xy`, `invert_color`, `set_gap`, `disp_on_off`, `del` |

---

## Diagrama de componentes

```mermaid
graph TD
    subgraph BSP["BSP - board_init.c"]
        BI[board_init]
        ILCD["disp_rm68120_configure\nor disp_st7796_i80_configure"]
        ILVGL[init_lvgl]
        LCB[lvgl_flush_cb]
        IRCB[i80_flush_ready_cb]
    end

    subgraph WRP_RM["Wrapper - disp_rm68120"]
        WCfg_RM[disp_rm68120_configure]
        WIO_RM[disp_rm68120_get_io_handle]
        WPH_RM[disp_rm68120_get_panel_handle]
        WISR_RM["disp_rm68120_notify_flush_ready\n★ ISR context"]
    end

    subgraph PNL_RM["Panel - rm68120_panel"]
        PNEW_RM[esp_lcd_new_panel_rm68120]
        PT_RM[rm68120_panel_t vtable]
    end

    subgraph WRP_ST["Envoltura - disp_st7796_i80"]
        WCfg_ST[disp_st7796_i80_configure]
        WIO_ST[disp_st7796_i80_get_io_handle]
        WPH_ST[disp_st7796_i80_get_panel_handle]
        WISR_ST["disp_st7796_i80_notify_flush_ready\n★ Contexto de ISR"]
    end

    subgraph PNL_ST["Panel - st7796_i80_panel"]
        PNEW_ST[esp_lcd_new_panel_st7796_i80]
        PT_ST[st7796_i80_panel_t vtable]
    end

    subgraph IDF["ESP-IDF esp_lcd"]
        BUS[esp_lcd_i80_bus]
        PIO[esp_lcd_panel_io_i80]
        DMA[Motor DMA / ISR]
    end

    subgraph LVGL["LVGL"]
        LVD[lv_display_t]
        LFR[lv_display_flush_ready]
    end

    BI --> ILCD
    BI --> ILVGL
    ILVGL --> LVD
    ILVGL --> LCB
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_RM
    LCB -- "esp_lcd_panel_draw_bitmap()" --> PT_ST

    ILCD --> WCfg_RM
    ILCD --> WCfg_ST

    WCfg_RM --> BUS
    WCfg_RM --> PIO
    WCfg_RM --> PNEW_RM
    PNEW_RM --> PT_RM
    PT_RM --> DMA
    DMA -- on_color_trans_done --> WISR_RM
    WISR_RM --> IRCB
    IRCB --> LFR

    WCfg_ST --> BUS
    WCfg_ST --> PIO
    WCfg_ST --> PNEW_ST
    PNEW_ST --> PT_ST
    PT_ST --> DMA
    DMA -- on_color_trans_done --> WISR_ST
    WISR_ST --> IRCB
    IRCB --> LFR

    WIO_RM -.-> PIO
    WPH_RM -.-> PT_RM
    WIO_ST -.-> PIO
    WPH_ST -.-> PT_ST
```

---

## Estructura de archivos

```
hardware/drivers_video_i80/
├── disp_rm68120/
│   ├── disp_rm68120.h          # Public API — configure, get_panel/io_handle
│   ├── disp_rm68120.c          # Wrapper: bus/IO creation, ISR routing
│   ├── disp_rm68120_config.h   # disp_rm68120_config_t, orientation enum, callback typedef
│   ├── rm68120_panel.h         # esp_lcd_new_panel_rm68120() declaration
│   └── rm68120_panel.c         # Panel vtable implementation + init register sequence
└── disp_st7796_i80/
    ├── disp_st7796_i80.h       # Public API — configure, get_panel/io_handle
    ├── disp_st7796_i80.c       # Wrapper: bus/IO creation, ISR routing
    ├── disp_st7796_i80_config.h# disp_st7796_i80_config_t, orientation enum, callback typedef
    ├── st7796_i80_panel.h      # esp_lcd_new_panel_st7796_i80() declaration
    └── st7796_i80_panel.c      # Panel vtable implementation + init register sequence
```

---

## Sub-controlador: RM68120 (`disp_rm68120`)

### Descripción general

El RM68120 es un controlador TFT LCD de Raydium con compatibilidad con resoluciones de hasta 480×800 en un bus paralelo i80 de 16 bits. Se utiliza en la **placa ESP32-S3 HMI 4.3″** (`esp32s3_hmi43v3`).

La secuencia de inicialización del RM68120 es extensa: programa tres curvas gamma completas por canal (D100h–D134h para rojo, D200h–D234h para verde, D300h–D334h para azul, además de D400h–D634h para el segundo conjunto de canales), los reguladores de tensión AVDD/AVEE/VCL/VGLX (B000h–BA02h), los controles de temporización de la pantalla (C80xh) y la salida del efecto de tearing, antes de emitir SLEEP OUT, MADCTL, COLMOD y DISPON.

### Estructura de configuración

```c
// hardware/drivers_video_i80/disp_rm68120/disp_rm68120_config.h

typedef struct {
    esp_lcd_i80_bus_config_t      bus_config;    // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t io_config;     // CS, DC/RS, pclk_hz, lcd_cmd_bits (16-bit)
    esp_lcd_panel_dev_config_t    panel_config;  // RST GPIO, bits_per_pixel, RGB element order
    disp_rm68120_orientation_t    orientation;   // Portrait / Landscape / inverted variants
    uint16_t                      hor_res;       // Native horizontal resolution (pixels)
    uint16_t                      ver_res;       // Native vertical resolution (pixels)
} disp_rm68120_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_rm68120_flush_ready_cb_t)(void);
```

#### Enum de orientación

| Valor | Grados | Byte MADCTL | Intercambio ancho/alto |
|---|---|---|---|
| `DISP_RM68120_ORIENTATION_PORTRAIT` | 0° | `0x00` | No |
| `DISP_RM68120_ORIENTATION_LANDSCAPE` | 90° | `0x60` | Sí |
| `DISP_RM68120_ORIENTATION_PORTRAIT_INVERTED` | 180° | `0xC0` | No |
| `DISP_RM68120_ORIENTATION_LANDSCAPE_INVERTED` | 270° | `0xA0` | Sí |

La struct del panel también almacena un valor de dirección `scr_dir_t` (`SCR_DIR_LRTB`, `SCR_DIR_TBLR`, etc.) derivado de la orientación, que codifica la dirección de barrido física del búfer de fotogramas.

### API pública

```c
// Initialize the i80 bus, panel IO, and RM68120 panel.
// flush_ready_cb is called from the DMA ISR when a pixel transfer completes.
esp_err_t disp_rm68120_configure(const disp_rm68120_config_t *config,
                                  disp_rm68120_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for use with esp_lcd_panel_* ops and LVGL user data.
esp_lcd_panel_handle_t disp_rm68120_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_rm68120_get_io_handle(void);
```

### Struct interna del panel (`rm68120_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t          base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                      reset_gpio_num;
    bool                     reset_level;
    uint16_t                 width;          // effective after orientation swap
    uint16_t                 height;
    uint8_t                  dir;            // scr_dir_t scan direction
    int                      x_gap;
    int                      y_gap;
    unsigned int             bits_per_pixel;
    uint8_t                  madctl_val;     // current MADCTL register value (3600h)
    uint8_t                  colmod_cal;     // current COLMOD register value (3A00h)
} rm68120_panel_t;
```

### Operaciones de la vtable del panel

| Función | Descripción |
|---|---|
| `panel_rm68120_reset` | Reinicio GPIO por hardware (activación de 20 ms + desactivación de 20 ms) o `SWRESET` por software |
| `panel_rm68120_init` | Ejecuta `rm68120_reg_config()` y después SLEEP OUT → MADCTL → COLMOD → DISPON |
| `panel_rm68120_draw_bitmap` | Define la ventana de columnas mediante 4 escrituras separadas de registro de 8 bits en CASET, la ventana de filas mediante 4 escrituras en RASET, y después `RAMWR` + ráfaga de color por DMA |
| `panel_rm68120_mirror` | Actualiza los bits `MX` / `MY` del registro MADCTL activo |
| `panel_rm68120_swap_xy` | Actualiza el bit `MV` del registro MADCTL activo |
| `panel_rm68120_invert_color` | Envía `INVON` o `INVOFF` |
| `panel_rm68120_set_gap` | Guarda los desplazamientos en píxeles x/y aplicados en cada `draw_bitmap` |
| `panel_rm68120_disp_off` | Envía `DISPOFF` o `DISPON` |
| `panel_rm68120_del` | Reinicia el GPIO de RST y libera la estructura del panel |

> **Nota sobre el protocolo de registros del RM68120:** A diferencia del MIPI DCS estándar, donde un comando va seguido de una carga de datos en una única transacción, el RM68120 codifica cada byte de comando y su índice de byte secuencial en una palabra de 16 bits en el bus i80. Por ejemplo, el primer byte de CASET se envía como `(LCD_CMD_CASET << 8) + 0`, el segundo como `(LCD_CMD_CASET << 8) + 1`, etc. Por eso `draw_bitmap` realiza **ocho llamadas `tx_param` separadas** (cuatro para CASET, cuatro para RASET) en lugar de dos cargas de 4 bytes.

---

## Sub-controlador: ST7796 i80 (`disp_st7796_i80`)

### Descripción general

El ST7796 es un controlador TFT LCD de Sitronix con modos de interfaz SPI y paralelo. Este sub-controlador cubre la **variante i80 (paralelo)** utilizada en la **placa ZX3D50CE02S** (`esp32s3_zx3d50ce02s_usrc_4832`). La variante SPI del mismo controlador se describe en [display_drivers_spi.md](display_drivers_spi.md).

A diferencia del RM68120, el panel ST7796 i80 utiliza el enmarcado de comandos MIPI DCS estándar: CASET/RASET se envían como transacciones únicas con una carga de 4 bytes. La inversión de color (`INVON`) se aplica de forma predeterminada en `disp_st7796_i80_configure()` inmediatamente después de `panel.init()`. Si la orientación es apaisada, `swap_xy` también se aplica automáticamente en el momento de la configuración.

### Estructura de configuración

```c
// hardware/drivers_video_i80/disp_st7796_i80/disp_st7796_i80_config.h

typedef struct {
    esp_lcd_i80_bus_config_t       bus_config;   // Data bus width, clock speed, GPIO data pins
    esp_lcd_panel_io_i80_config_t  io_config;    // CS, DC, pclk_hz, lcd_cmd_bits
    esp_lcd_panel_dev_config_t     panel_config; // RST GPIO, bits_per_pixel, RGB element order
    disp_st7796_i80_orientation_t  orientation;  // Portrait / Landscape / inverted
    uint16_t                       hor_res;      // Horizontal resolution (pixels)
    uint16_t                       ver_res;      // Vertical resolution (pixels)
} disp_st7796_i80_config_t;

// Invoked from the DMA ISR when a color transfer completes — must be minimal and ISR-safe
typedef void (*disp_st7796_i80_flush_ready_cb_t)(void);
```

#### Enumeración de orientación

| Valor | Grados |
|---|---|
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT` | 0° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE` | 90° |
| `DISP_ST7796_I80_ORIENTATION_PORTRAIT_INVERTED` | 180° |
| `DISP_ST7796_I80_ORIENTATION_LANDSCAPE_INVERTED` | 270° |

### API pública

```c
// Initialize the i80 bus, panel IO, and ST7796 panel.
// Also applies invert_color and swap_xy post-init when landscape orientation is selected.
esp_err_t disp_st7796_i80_configure(const disp_st7796_i80_config_t *config,
                                     disp_st7796_i80_flush_ready_cb_t flush_ready_cb);

// Returns the panel handle for LVGL / esp_lcd_panel_* calls.
esp_lcd_panel_handle_t disp_st7796_i80_get_panel_handle(void);

// Returns the panel IO handle.
esp_lcd_panel_io_handle_t disp_st7796_i80_get_io_handle(void);
```

### Estructura interna del panel (`st7796_i80_panel_t`)

```c
typedef struct {
    esp_lcd_panel_t           base;           // vtable — must be first member
    esp_lcd_panel_io_handle_t io;
    int                       reset_gpio_num;
    bool                      reset_level;
    int                       x_gap;
    int                       y_gap;
    unsigned int              bits_per_pixel;
    uint8_t                   madctl_val;     // current MADCTL register value
    uint8_t                   colmod_cal;     // current COLMOD register value
} st7796_i80_panel_t;
```

### Operaciones de la vtable del panel

| Función | Descripción |
|---|---|
| `panel_st7796_i80_reset` | Reinicio GPIO por hardware (pulso de 10 ms) o `SWRESET` por software (retraso de 20 ms) |
| `panel_st7796_i80_init` | SLEEP OUT (100 ms) → MADCTL → COLMOD → DISPON |
| `panel_st7796_i80_draw_bitmap` | CASET (carga útil de 4 bytes), RASET (carga útil de 4 bytes), `RAMWR` + ráfaga de color por DMA |
| `panel_st7796_i80_mirror` | Actualiza los bits `MX` / `MY` del registro MADCTL activo |
| `panel_st7796_i80_swap_xy` | Actualiza el bit `MV` del registro MADCTL activo |
| `panel_st7796_i80_invert_color` | Envía `INVON` o `INVOFF` |
| `panel_st7796_i80_set_gap` | Almacena los desplazamientos de píxeles x/y |
| `panel_st7796_i80_disp_off` | Envía `DISPOFF` o `DISPON` |
| `panel_st7796_i80_del` | Reinicia el GPIO RST y libera la estructura del panel |

---

## Flujo de datos: LVGL → DMA → Flush Ready

La ruta de volcado i80 es totalmente asíncrona y está controlada por DMA. La tarea de LVGL envía un búfer de píxeles y termina de inmediato; LVGL solo puede renderizar el siguiente fotograma después de que la ISR signalice la finalización.

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL (Núcleo 1)
    participant BSP as lvgl_flush_cb (BSP)
    participant Panel as panel draw_bitmap
    participant IDF as esp_lcd i80 DMA
    participant ISR as ISR de finalización de DMA
    participant Wrapper as notify_flush_ready (contexto de ISR)
    participant CB as i80_flush_ready_cb (BSP)

    LVGL->>BSP: lvgl_flush_cb(disp, area, px_map)
    BSP->>BSP: intercambio de color opcional (lv_draw_sw_rgb565_swap)
    BSP->>Panel: esp_lcd_panel_draw_bitmap(handle, x1, y1, x2+1, y2+1, px_map)
    Panel->>IDF: tx_param(CASET) - establece la ventana de columnas
    Panel->>IDF: tx_param(RASET) - establece la ventana de filas
    Panel->>IDF: tx_color(RAMWR, px_map, len) - inicia una ráfaga de DMA
    note over IDF: Transferencia DMA en curso (no bloqueante)
    IDF-->>ISR: se activa el callback on_color_trans_done
    ISR->>Wrapper: disp_<ic>_notify_flush_ready(panel_io, edata, user_ctx)
    Wrapper->>CB: flush_ready_cb() [= i80_flush_ready_cb in BSP]
    CB->>LVGL: lv_display_flush_ready(lvgl_display)
    LVGL->>LVGL: renderizar la siguiente área sucia (si la hay)
```

### Reglas críticas para este flujo

- **`notify_flush_ready` se ejecuta en contexto de ISR.** Invoca al callback del usuario a través del puntero `user_ctx` almacenado en el momento de la configuración: cero asignaciones en el montículo, sin bloqueo y sin llamadas a la API de FreeRTOS.
- **`i80_flush_ready_cb` debe ocupar una sola línea.** En todos los BSP de placa i80 contiene exactamente: `lv_display_flush_ready(lvgl_display);`.
- **`lvgl_flush_cb` no debe bloquear después de enviar el bitmap.** Llama a `esp_lcd_panel_draw_bitmap()` y retorna; LVGL se reanuda solo después de que se dispara la ISR.
- **El campo `on_color_trans_done` siempre lo inyecta el wrapper**: el BSP nunca lo establece en `io_config`. El wrapper sobrescribe ese campo antes de llamar a `esp_lcd_new_panel_io_i80`, canalizando el callback a través de `user_ctx`.

---

## Secuencia de inicialización de la placa

```mermaid
flowchart TD
    START([board_init]) --> ACT[activity_manager_init]
    ACT --> OPT_BL{¿Control\nde retroiluminación?}
    OPT_BL -- sí --> BLINIT["backlight_configure()\nbacklight_set(0)"]
    OPT_BL -- no --> OPT_IO
    BLINIT --> OPT_IO

    OPT_IO{¿Expansor\nde E/S necesario?}
    OPT_IO -- sí --> IOINIT[init_io_expander\np. ej. CH422G en hmi43v3]
    OPT_IO -- no --> DCFG
    IOINIT --> DCFG

    DCFG["disp_rm68120_configure()\no disp_st7796_i80_configure()"]
    DCFG --> BUS[esp_lcd_new_i80_bus\nAsignar el manejador del bus i80]
    BUS --> PIO["esp_lcd_new_panel_io_i80\nInyectar on_color_trans_done → notify_flush_ready"]
    PIO --> PNEW["esp_lcd_new_panel_<ic>()\nAsignar la estructura del panel, completar la vtable"]
    PNEW --> RST["panel.reset()\nReinicio de hardware o software"]
    RST --> INIT["panel.init()\nEscribir registros, tablas gamma, temporización"]
    INIT --> OPT_POST{¿Ajustes posteriores a init?}
    OPT_POST -- "ST7796: invert_color + swap_xy en modo apaisado" --> ISWAP["esp_lcd_panel_invert_color()\nesp_lcd_panel_swap_xy()"]
    OPT_POST -- RM68120: la orientación se gestiona en init --> SKIP[ ]
    ISWAP --> TOUCH
    SKIP --> TOUCH

    TOUCH{¿Función táctil\nactivada?}
    TOUCH -- sí --> TCHINI[init_touch_controller]
    TOUCH -- no --> LVGL
    TCHINI --> LVGL

    LVGL[init_lvgl]
    LVGL --> LVINIT[lv_init]
    LVINIT --> LVD["lv_display_create(DISPLAY_WIDTH_PX, DISPLAY_HEIGHT_PX)"]
    LVD --> DBUF["heap_caps_malloc(MALLOC_CAP_DMA)\nBúfer de dibujo simple o doble"]
    DBUF --> LVCB["lv_display_set_flush_cb → lvgl_flush_cb\nlv_display_set_user_data → panel_handle"]
    LVCB --> LVTICK["esp_timer_start_periodic → increase_lvgl_tick"]
    LVTICK --> LVTOUCH{¿Indev táctil\nregistrado?}
    LVTOUCH -- sí --> LTINDEV["lv_indev_create(LV_INDEV_TYPE_POINTER)\nlv_indev_set_read_cb → touch_read_cb"]
    LVTOUCH -- no --> DONE
    LTINDEV --> DONE([Placa lista])
```

---

## Patrón de integración BSP

Ambas placas i80 siguen el mismo patrón de integración en tres partes. Esta es la forma canónica:

```c
// ── 1. Static board config (pin numbers are board-specific) ──────────────
static const disp_rm68120_config_t disp_rm68120_default_config = {
    .bus_config = {
        .dc_gpio_num     = PIN_DC,
        .wr_gpio_num     = PIN_WR,
        .clk_src         = LCD_CLK_SRC_DEFAULT,
        .data_gpio_nums  = { PIN_D0, PIN_D1, ... PIN_D15 },
        .bus_width       = 16,
        .max_transfer_bytes = DISPLAY_WIDTH_PX * DISPLAY_HEIGHT_PX * 2 + 8,
    },
    .io_config = {
        .cs_gpio_num     = PIN_CS,
        .pclk_hz         = 10 * 1000 * 1000,
        .lcd_cmd_bits    = 16,
        .lcd_param_bits  = 16,
        /* on_color_trans_done is left 0 here — wrapper injects it */
    },
    .panel_config = {
        .reset_gpio_num  = PIN_RST,
        .bits_per_pixel  = 16,
        .rgb_ele_order   = LCD_RGB_ELEMENT_ORDER_RGB,
    },
    .orientation = DISP_RM68120_ORIENTATION_LANDSCAPE,
    .hor_res = 480,
    .ver_res = 800,
};

// ── 2. ISR-context flush-ready callback — must stay minimal ─────────────
static void i80_flush_ready_cb(void) {
    lv_display_flush_ready(lvgl_display);  // single safe call, no blocking
}

// ── 3. LVGL flush callback — runs on LVGL task (Core 1) ─────────────────
static void lvgl_flush_cb(lv_display_t *disp,
                           const lv_area_t *area,
                           uint8_t *px_map) {
    esp_lcd_panel_handle_t panel = lv_display_get_user_data(disp);
    if (DISPLAY_SWAP_COLOR_FLAG) {
        lv_draw_sw_rgb565_swap(
            px_map,
            (area->x2 + 1 - area->x1) * (area->y2 + 1 - area->y1));
    }
    // Submit to DMA — returns immediately, ISR fires lv_display_flush_ready later
    esp_lcd_panel_draw_bitmap(panel,
                              area->x1, area->y1,
                              area->x2 + 1, area->y2 + 1,
                              px_map);
}

// ── 4. board_init wires everything together ──────────────────────────────
ret = disp_rm68120_configure(&disp_rm68120_default_config, i80_flush_ready_cb);
// init_lvgl() retrieves the panel handle via disp_rm68120_get_panel_handle()
```

---

## Matriz de compatibilidad con placas

| Placa | Driver | Controlador | Bits/px | Orientación | Expansor de E/S | Táctil |
|---|---|---|---|---|---|---|
| `esp32s3_hmi43v3` | `disp_rm68120` | RM68120 | 16 | Horizontal | CH422G | FT5x06 |
| `esp32s3_zx3d50ce02s_usrc_4832` | `disp_st7796_i80` | ST7796 | 16 | Horizontal | — | FT6336U |

Ambas placas también incluyen aplicaciones de prueba de fábrica que contienen un callback de flush-ready reducido e independiente:
- `boards/esp32s3_hmi43v3/Factory/main/rm68120.c` — `rm68120_flush_ready_cb()`
- `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/main/st7796_i80.c` — `st7796_i80_flush_ready_cb()`

> La placa `esp32s3_hmi43v3` requiere el expansor de E/S CH422G para manejar la línea de reset del RM68120 y controlar el GPIO de la retroiluminación. Consulte [bsp.md](bsp.md) para ver los detalles del controlador del expansor de E/S.

---

## Diferencias entre RM68120 y ST7796-i80

| Aspecto | RM68120 | ST7796 i80 |
|---|---|---|
| Protocolo de registros | Extendido: `(cmd << 8) + byte_index` por palabra de 16 bits | MIPI DCS estándar: `cmd` + carga de datos contigua |
| CASET / RASET | 8 llamadas `tx_param` separadas (un byte cada una) | 2 llamadas `tx_param` (carga de 4 bytes cada una) |
| Tablas gamma | Totalmente programadas en `rm68120_reg_config()` al inicio | Gamma predeterminado del silicio; sin gamma personalizado al inicio |
| Secuencia de desbloqueo de páginas | Requerida: secuencia F000h–F004h antes de los grupos de registros | No requerida |
| Inversión predeterminada | Sin invertir (el controlador aplica solo la orientación MADCTL) | Invertida por defecto — `INVON` se aplica siempre en `configure()` |
| Gestión de la orientación | Resuelta por completo dentro de `esp_lcd_new_panel_rm68120()` usando `scr_dir_t` | `swap_xy` aplicado por el envoltorio en `disp_st7796_i80_configure()` para el modo horizontal |
| Orden de color | Configurable mediante `rgb_ele_order` (`LCD_RGB_ELEMENT_ORDER_RGB/BGR`) | Configurable mediante `rgb_ele_order` |
| Formato de color de píxel | 16/18/24 bpp mediante COLMOD (0x55/0x66/0x77) | 16/18/24 bpp mediante COLMOD (0x55/0x66/0x77) |

---

## Comparación con otros tipos de bus de pantalla

```mermaid
graph LR
    subgraph i80["i80 - Este módulo"]
        I1[8 o 16 líneas de datos paralelas]
        I2[WR / CS / DC controladas por MCU]
        I3[Ráfaga DMA → ISR listo para vaciado]
        I4[RM68120 · ST7796-i80]
    end
    subgraph SPI["SPI - display_drivers_spi.md"]
        S1[1 línea MOSI serie]
        S2[CS / DC GPIO]
        S3[ISR SPI listo para vaciado]
        S4[ILI9341 · ST7796-SPI]
    end
    subgraph RGB["RGB - display_drivers_rgb.md"]
        R1[Transmisión RGB565 · 16 líneas]
        R2[Temporización VSYNC / HSYNC / DE]
        R3[El evento VSync activa el vaciado]
        R4[EK9716 · ILI9485 · ST7262]
    end
```

| Propiedad | i80 (este módulo) | SPI | RGB |
|---|---|---|---|
| Líneas de datos | 8 o 16 | 1 (MOSI) | 16 (RGB565) |
| Control de temporización | MCU (pulso WR) | MCU (flanco de CLK) | Panel (VSYNC/HSYNC) |
| Disparo del volcado | ISR de DMA de `on_color_trans_done` | ISR de DMA / `notify_flush_ready` | `disp_on_vsync_event` |
| Búfer de fotogramas | Parcial — en la RAM del MCU con capacidad DMA | Parcial — en la RAM del MCU | Fotograma completo — normalmente PSRAM |
| Tamaño típico de panel | 3.5–5″ | ≤ 3.5″ | 4.3–7″ |
| Número de GPIO | Alto (8–16 datos + control) | Bajo (≤ 4) | Muy alto (16 datos + sincronización) |

---

## Consideraciones de memoria

Los propios controladores i80 solo asignan una estructura pequeña por panel (`calloc(1, sizeof(<panel>_t))`). Toda la memoria sustancial pertenece al BSP:

- **Búfer(es) de dibujo:** Se asignan en `init_lvgl()` mediante `heap_caps_malloc(..., MALLOC_CAP_DMA)`. **Se requiere DRAM interna con capacidad DMA** — el motor DMA i80 del ESP32-S3 no puede acceder a la PSRAM sin una configuración especial.
- **Búfer simple frente a búfer doble:** Controlado por placa mediante la marca de compilación `DISPLAY_USE_DOUBLE_BUFFER_FLAG`. El doble búfer elimina el desgarro de imagen a costa de duplicar la asignación del búfer DMA.
- **La ruta de volcado no realiza asignaciones:** El manejador de ISR `notify_flush_ready` no lleva a cabo ninguna operación sobre el heap.
- **Función de instantánea:** Cuando `ESP3D_SNAPSHOT_FEATURE` está activada, `lvgl_flush_cb` escribe bloques de píxeles en un archivo durante el volcado. El tamaño del bloque está fijado en 120 bytes para evitar presión sobre la pila.

Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para ver el análisis del presupuesto de heap en las distintas configuraciones de pantalla.

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Arquitectura de más alto nivel: SPI frente a i80 frente a RGB, resolución física/lógica, cálculo de la orientación |
| [display_drivers_spi.md](display_drivers_spi.md) | Controladores de bus SPI: ILI9341, variante SPI del ST7796 |
| [display_drivers_rgb.md](display_drivers_rgb.md) | Controladores de flujo paralelo RGB: EK9716, ILI9485, ST7262 |
| [bsp.md](bsp.md) | Board Support Package: board_init, controladores táctiles, expandidores de E/S, eventos de control |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Presupuestos de heap, dimensionamiento del búfer DMA, indicaciones sobre la fragmentación |
