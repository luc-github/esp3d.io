---
title: "Controladores de pantallas RGB paralelo — Documentación técnica"
---

# Controladores de pantallas RGB paralelo — Documentación técnica

> **Módulo:** `bsp_display_drivers_rgb`
> **Ruta de origen:** `hardware/drivers_video_rgb/`
> **Componentes:** `disp_ek9716_config_t`, `disp_ili9485_config_t`, `disp_st7262_config_t`
> **Propósito:** Capa de configuración para los tres controladores de paneles RGB paralelo (DPI) con los que el firmware ofrece compatibilidad. Cada controlador expone una struct de configuración tipada y un enum de orientación que oculta a través de una API orientada a la placa las llamadas sin más a `esp_lcd_rgb_panel_config_t` + `swap_xy`/`mirror` de ESP-IDF.

---

## Tabla de contenidos

1. [Introducción](#introducción)
2. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
3. [Inventario de controladores](#inventario-de-controladores)
4. [Estructuras de configuración](#estructuras-de-configuración)
   - [Campos comunes](#campos-comunes)
   - [disp_st7262_config_t](#disp_st7262_config_t)
   - [disp_ek9716_config_t](#disp_ek9716_config_t)
   - [disp_ili9485_config_t](#disp_ili9485_config_t)
5. [Enumeraciones de orientación](#enumeraciones-de-orientación)
   - [ST7262 y EK9716 (retrato nativo)](#st7262-y-ek9716-vertical-nativo)
   - [ILI9485 (paisaje nativo — el mapeo de orientación es distinto)](#ili9485-horizontal-nativo--el-mapeo-de-orientación-es-diferente)
6. [Controladores RGB paralelo frente a SPI/I80](#controladores-rgb-paralelo-frente-a-spii80)
7. [Resolución física frente a resolución lógica](#resolución-física-frente-a-resolución-lógica)
8. [Sincronización de VSync y la ruta de volcado de LVGL](#sincronización-vsync-y-la-ruta-de-volcado-de-lvgl)
9. [Restricción del bus compartido de la tarjeta SD](#restricción-del-bus-compartido-con-la-tarjeta-sd)
10. [Matriz de compatibilidad con placas](#matriz-de-compatibilidad-de-placas)
11. [Integración con la capa BSP](#integración-con-la-capa-bsp)
12. [Diagrama de flujo de datos](#diagrama-de-flujo-de-datos)
13. [Diagrama de interacción de los componentes](#diagrama-de-interacción-de-componentes)
14. [Restricciones clave y aspectos a evitar](#restricciones-y-errores-importantes)
15. [Documentación relacionada](#documentación-relacionada)

---

## Introducción

El módulo `display_drivers_rgb` proporciona la capa de configuración de hardware para pantallas controladas mediante la interfaz **RGB paralelo (DPI)**. A diferencia de los controladores de panel SPI o Intel 8080 (i80), que conservan su propia RAM de búfer de fotogramas en el chip (GRAM) y aceptan datos de píxeles a través de un bus serie o de datos de 8/16 bits, los paneles RGB paralelo **no tienen búfer de fotogramas en el chip**. La PSRAM del propio ESP32-S3 es el búfer de fotogramas; un motor GDMA lo envía de forma continua al panel, sincronizado con las señales de hardware HSYNC/VSYNC/DE/PCLK.

Esta diferencia estructural hace que el módulo de controladores RGB sea considerablemente más sencillo a nivel de API C (es *solo configuración*, no un controlador de comandos de panel), pero exige una integración en el sistema más cuidadosa: la asignación de PSRAM, la sincronización del semáforo de VSync dentro del BSP y el cálculo del presupuesto de frecuencia del PCLK son cuestiones críticas de corrección que no existen en los paneles SPI.

Los tres controladores de este módulo comparten una struct con un diseño idéntico:

```
esp_lcd_rgb_panel_config_t  ←  physical timing/wiring (fixed by glass)
orientation enum             ←  logical orientation for the mounted board
hor_res / ver_res            ←  logical (LVGL-facing) resolution
```

Para la matemática de la orientación, el estado de validación y las implicaciones en la capa de interfaz de estas elecciones, consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md), que es la referencia canónica entre familias.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Application Layer (Núcleo 1)"
        LVGL["LVGL\n(lv_display_t)"]
    end

    subgraph "Capa BSP - board_init.c por placa"
        FLUSH["lvgl_flush_cb()"]
        VSYNC["disp_on_vsync_event()\n(ISR)"]
        SEM["Semáforos VSync\nsem_gui_ready\nsem_vsync_end"]
        INIT["init_lvgl()\ninit_display_panel()"]
    end

    subgraph "Driver RGB de ESP-IDF"
        RGB["esp_lcd_rgb_panel\nesp_lcd_panel_draw_bitmap()"]
        GDMA["Motor GDMA\n(transmisión continua)"]
    end

    subgraph "Módulo display_drivers_rgb"
        ST7262["disp_st7262_config_t\nhardware/drivers_video_rgb/disp_st7262/"]
        EK9716["disp_ek9716_config_t\nhardware/drivers_video_rgb/disp_ek9716/"]
        ILI9485["disp_ili9485_config_t\nhardware/drivers_video_rgb/disp_ili9485/"]
    end

    subgraph "Hardware"
        PSRAM["ESP32-S3 PSRAM\n(framebuffer)"]
        GLASS["Panel de cristal RGB\n(HSYNC/VSYNC/DE/PCLK\n+ 16 líneas de datos)"]
    end

    LVGL -->|"solicitud de flush"| FLUSH
    FLUSH -->|"sem_give(gui_ready)\nsem_take(vsync_end)"| SEM
    VSYNC -->|"Intercambio de semáforos de la ISR"| SEM
    FLUSH -->|"draw_bitmap()"| RGB
    RGB -->|"transformación de píxeles\n(swap_xy/mirror)"| PSRAM
    GDMA -->|"flujo DMA continuo"| GLASS
    PSRAM --> GDMA
    RGB --> GDMA

    INIT -->|"registrar on_vsync"| RGB
    ST7262 -->|"panel_config se pasa a\nesp_lcd_new_rgb_panel()"| RGB
    EK9716 -->|"panel_config se pasa a\nesp_lcd_new_rgb_panel()"| RGB
    ILI9485 -->|"panel_config se pasa a\nesp_lcd_new_rgb_panel()"| RGB

    style ST7262 fill:#2d6a9f,color:#fff
    style EK9716 fill:#2d6a9f,color:#fff
    style ILI9485 fill:#2d6a9f,color:#fff
```

---

## Inventario de controladores

| Controlador | Cabecera de configuración | Enum de orientación | Placa / tamaño de panel típico |
|---|---|---|---|
| **ST7262** | `disp_st7262/disp_st7262_config.h` | `disp_st7262_orientation_t` | esp32s3_8048s043c, esp32s3_8048s050c (800×480) |
| **EK9716** | `disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_orientation_t` | esp32s3_8048s070c, esp32s3_8048_touch_lcd_7 (800×480 / 1024×600) |
| **ILI9485** | `disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_orientation_t` | esp32s3_4827s043c (480×272 nativo, montado a 90°) |

Los tres controladores delegan por completo la inicialización del panel en el componente `esp_lcd_rgb_panel` de ESP-IDF (`esp_lcd_new_rgb_panel()`). La estructura de configuración es la única salida de este módulo: alimenta el `board_init.c` de la capa BSP, que llama a la API de ESP-IDF.

---

## Estructuras de configuración

### Campos comunes

Todas las estructuras de configuración RGB contienen los mismos tres campos:

| Campo | Tipo | Descripción |
|---|---|---|
| `panel_config` | `esp_lcd_rgb_panel_config_t` | Configuración del panel RGB de ESP-IDF: identificador de PSRAM, ajustes de GDMA, frecuencia de PCLK, polaridad de HSYNC/VSYNC/DE, tiempos de back/front porch, asignación de 16 pines de datos en paralelo y `h_res`/`v_res` **físicos** (número de píxeles del cristal — fijado por el cableado, nunca virtual). |
| `orientation` | `disp_<panel>_orientation_t` | Orientación lógica para la placa montada. Se corresponde directamente con una secuencia de llamadas `esp_lcd_panel_swap_xy()` + `esp_lcd_panel_mirror()` en la inicialización. |
| `hor_res` | `uint16_t` | Resolución horizontal **lógica** en píxeles, destinada a LVGL. Es igual a `DISPLAY_WIDTH_PX`. Puede diferir de `panel_config.timings.h_res` cuando la placa está rotada 90°/270°. |
| `ver_res` | `uint16_t` | Resolución vertical **lógica** en píxeles, destinada a LVGL. Es igual a `DISPLAY_HEIGHT_PX`. Puede diferir de `panel_config.timings.v_res` cuando la placa está rotada 90°/270°. |

> **Importante:** `panel_config.timings.h_res` y `v_res` deben ser **siempre** iguales al tamaño de la matriz de píxeles física del cristal. Están fijados por el cableado del hardware y no se pueden virtualizar. Los campos lógicos `hor_res`/`ver_res` llevan la forma corregida según la orientación de la placa, sobre la que trabaja LVGL.

---

### disp_st7262_config_t

```c
/* hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_st7262_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_st7262_config_t;
```

El ST7262 es un controlador RGB de 800×480 con orientación horizontal nativa. Su enum de orientación utiliza un mapeo directo de 0°/90°/180°/270° (consulte [Enumeraciones de orientación](#enumeraciones-de-orientación) más abajo).

---

### disp_ek9716_config_t

```c
/* hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ek9716_orientation_t  orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ek9716_config_t;
```

El EK9716 es otro controlador RGB con orientación horizontal nativa. Su enum de orientación sigue el mismo mapeo de 0°/90°/180°/270° que el ST7262.

---

### disp_ili9485_config_t

```c
/* hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h */

typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; /**< RGB panel bus/timing configuration */
    disp_ili9485_orientation_t orientation;  /**< Panel orientation */
    uint16_t hor_res;                        /**< Horizontal resolution (logical) */
    uint16_t ver_res;                        /**< Vertical resolution (logical) */
} disp_ili9485_config_t;
```

El ILI9485 utilizado en este código está conectado en **modo paralelo RGB565** (no en su modo de interfaz de comandos SPI). La orientación nativa de su cristal es **horizontal** (480×272), pero la placa de referencia (`esp32s3_4827s043c`) lo monta en una carcasa girada 90°. En consecuencia, sus valores de enum de orientación tienen una semántica de `swap_xy`/`mirror` distinta a la de los otros dos controladores: consulte la sección siguiente.

---

## Enumeraciones de orientación

### ST7262 y EK9716 (vertical nativo)

Los enums de orientación tanto del ST7262 como del EK9716 siguen el mismo mapeo directo:

| Valor de enum | Rotación en grados | `swap_xy` | `mirror_x` | `mirror_y` | Determinante |
|---|---|---|---|---|---|
| `PORTRAIT` | 0° | — | — | — | +1 ✅ |
| `LANDSCAPE` | 90° | ✓ | ✓ | — | +1 ✅ |
| `PORTRAIT_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ |
| `LANDSCAPE_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ |

> **Nota:** La variante `PORTRAIT` corresponde a 0° con la orientación nativa del cristal de estos paneles.

---

### ILI9485 (horizontal nativo — el mapeo de orientación es diferente)

El diseño nativo del cristal del ILI9485 es **horizontal** (480×272). La placa `esp32s3_4827s043c` lo monta girado 90° dentro de la carcasa del mando CNC, por lo que su valor de enum `PORTRAIT` **no** significa 0°: significa una presentación girada 90°. El mapeo se corrigió en 2026-08 para arreglar un error de reflexión (consulte [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation)):

| Valor de enum | Orientación lógica | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | Comentario |
|---|---|---|---|---|---|---|
| `LANDSCAPE` | 0° (nativo) | — | — | — | +1 ✅ | Sin transformación |
| `LANDSCAPE_INVERTED` | 180° | — | ✓ | ✓ | +1 ✅ | Reflexión puntual |
| `PORTRAIT` | 90° | ✓ | ✓ | — | +1 ✅ | swap + espejo X |
| `PORTRAIT_INVERTED` | 270° | ✓ | — | ✓ | +1 ✅ | swap + espejo Y |

> ⚠️ **Regla crítica:** `swap_xy` por sí solo tiene un determinante de −1 en su matriz de transformación (una reflexión, no una rotación: el texto se muestra espejado/al revés en el hardware). `swap_xy` siempre requiere exactamente **un** eje espejado junto a él para producir una rotación genuina (determinante +1). Este era un error de hardware confirmado en una revisión anterior. Consulte [display_drivers.md §Orientation math](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#orientation-math-why-swap_xy-alone-is-a-reflection-not-a-rotation) para ver la derivación completa.

---

## Controladores RGB paralelo frente a SPI/I80

```mermaid
graph LR
    subgraph "Controladores de panel SPI / I80"
        S1["ILI9341, ST7796\nILI9488"]
        S2["GRAM propio\n(búfer de fotogramas en el\nchip controlador)"]
        S3["Registro MADCTL 0x36\nremapeo por hardware\ncoste cero de CPU"]
        S4["esp_lcd_panel_io_spi\no esp_lcd_panel_io_i80"]
        S1 --> S2
        S2 --> S3
        S1 --> S4
    end

    subgraph "Paneles paralelos RGB - este módulo"
        R1["ILI9485, ST7262\nEK9716"]
        R2["Sin GRAM - ESP32-S3\nla PSRAM es el búfer de fotogramas"]
        R3["swap_xy + mirror\ntransformación de píxeles en la CPU\nCoste real: PCLK más bajo\nsi aparece desgarro"]
        R4["esp_lcd_rgb_panel\n+ flujo continuo de GDMA"]
        R1 --> R2
        R2 --> R3
        R1 --> R4
    end

    subgraph "Paralelo I80 - módulo aparte"
        I1["RM68120, ST7796-i80"]
        I2["Own GRAM + 8/16-bit\ndata bus (not DPI)"]
        I3["notify_flush_ready()\nor i80_flush_ready_cb()"]
        I1 --> I2
        I2 --> I3
    end
```

Para los detalles del controlador SPI, consulte [display_drivers_spi.md](display_drivers_spi.md). Para los detalles del controlador I80, consulte [display_drivers_i80.md](display_drivers_i80.md).

| Característica | SPI (MADCTL) | RGB paralelo (este módulo) | I80 paralelo |
|---|---|---|---|
| Ubicación del búfer de fotogramas | GRAM del controlador | PSRAM del ESP32 | GRAM del controlador |
| Coste de la orientación | Nulo (escritura de registro) | Transformación de píxeles por CPU (coste real) | Nulo (escritura de registro) |
| VSync requerido | No | **Sí** (par de semáforos) | No — callback `notify_flush_ready` |
| Estilo del callback de volcado | `notify_lvgl_flush_ready()` | Compuerta de semáforo VSync | `i80_flush_ready_cb()` |
| PCLK / reloj de píxeles | N/A (reloj SPI) | Crítico — reducirlo si hay tearing | N/A (strobe WR de i80) |
| PSRAM requerida | No | **Sí** (búferes de dibujo) | No |

---

## Resolución física frente a resolución lógica

Dado que los paneles RGB paralelos no pueden remapear su resolución de barrido física, **existen dos pares de resolución distintos** para cualquier placa con un montaje rotado:

```
┌──────────────────────────────────────────────────────────┐
│  board_config.h (main firmware)                          │
│                                                          │
│  // Logical (LVGL-facing, portrait terms)                │
│  #define DISPLAY_WIDTH_PX              272               │
│  #define DISPLAY_HEIGHT_PX             480               │
│                                                          │
│  // Physical (glass wiring, feeds panel_config.timings)  │
│  #define DISPLAY_PANEL_PHYSICAL_WIDTH_PX    480          │
│  #define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX   272          │
└──────────────────────────────────────────────────────────┘
```

```mermaid
graph TD
    subgraph "Placa con montaje rotado - p. ej. esp32s3_4827s043c"
        P["Matriz física de cristal\n480 columnas x 272 filas\npanel_config.timings.h_res = 480\npanel_config.timings.v_res = 272"]
        T["swap_xy + mirror_y\nDISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED\nhace de puente entre lo físico y lo lógico"]
        L["Lienzo LVGL lógico\n272 de ancho x 480 de alto\nhor_res = 272  ver_res = 480\nDISPLAY_WIDTH_PX = 272\nDISPLAY_HEIGHT_PX = 480"]
        P -->|"barrido físico"| T
        T -->|"lienzo lógico"| L
    end

    subgraph "Placa con orientación nativa - p. ej. esp32s3_8048s043c"
        P2["Cristal físico\n800 x 480\ntimings.h_res = 800\ntimings.v_res = 480"]
        L2["Lienzo lógico\n800 x 480\nhor_res = 800  ver_res = 480\nno se necesita transformación"]
        P2 -->|"identidad"| L2
    end
```

> **Defina ambos pares de macros para cada placa RGB**, incluso si las resoluciones física y lógica son idénticas. Esto hace que las placas con montaje rotado sean autodescriptivas y evita divergencias silenciosas si más adelante se cambia la orientación.

La app Factory usa la misma convención con nombres de macros diferentes:
- `SCREEN_WIDTH` / `SCREEN_HEIGHT` — lógico
- `TFT_PANEL_PHYSICAL_WIDTH` / `TFT_PANEL_PHYSICAL_HEIGHT` — físico

---

## Sincronización VSync y la ruta de volcado de LVGL

Los paneles RGB en paralelo requieren una sincronización VSync explícita para evitar el desgarro de pantalla. Dado que el motor GDMA transmite el búfer de fotogramas al cristal de forma continua, escribir píxeles en un momento arbitrario producirá artefactos de fotograma parcial. La capa BSP implementa un protocolo de dos semáforos:

```mermaid
sequenceDiagram
    participant LVGL as LVGL (Core 1)
    participant FLUSH as lvgl_flush_cb()
    participant ISR as disp_on_vsync_event() [ISR]
    participant EDMA as esp_lcd_panel_draw_bitmap()

    LVGL->>FLUSH: solicitud de volcado (región sucia)
    Note over FLUSH: opcional: lv_draw_sw_rgb565_swap()<br/>(si DISPLAY_SWAP_COLOR_FLAG)
    FLUSH->>ISR: sem_give(sem_gui_ready)
    ISR-->>FLUSH: sem_give(sem_vsync_end) en el siguiente pulso de VSync
    FLUSH->>FLUSH: sem_take(sem_vsync_end, portMAX_DELAY)
    FLUSH->>EDMA: esp_lcd_panel_draw_bitmap(x1,y1,x2+1,y2+1,px_map)
    Note over EDMA: transformación de píxeles (swap_xy/mirror)<br/>escrita en el framebuffer de PSRAM
    FLUSH->>LVGL: lv_display_flush_ready()
```

**Puntos clave:**
- `sem_gui_ready` y `sem_vsync_end` son semáforos binarios de FreeRTOS creados en `init_lvgl()`.
- La ISR de VSync (`disp_on_vsync_event`) se registra mediante `esp_lcd_rgb_panel_register_event_callbacks()`.
- El callback de flush **se bloquea** en `sem_vsync_end`: nunca debe llamarse desde un contexto de ISR ni desde una tarea de alta prioridad que no pueda permitirse bloquearse.
- Los búferes de dibujo de LVGL se asignan en la PSRAM (`MALLOC_CAP_SPIRAM`) porque la SRAM interna es insuficiente para los tamaños de búfer de los paneles RGB.
- El byte opcional `DISPLAY_SWAP_COLOR_FLAG` intercambia los bytes del búfer de píxeles **antes** de la espera de VSync, nunca en el propio búfer si este se reutiliza en varias llamadas a flush (consulte [Restricciones clave](#restricciones-y-errores-importantes)).

---

## Restricción del bus compartido con la tarjeta SD

Varias placas RGB comparten los pines GPIO entre el bus de datos paralelos RGB y el bus SPI/SDIO de la tarjeta SD. La capa BSP de las placas afectadas expone:

```c
esp_err_t bsp_accessFs(void);   // Pause RGB panel DMA, reconfigure shared pins for SD
esp_err_t bsp_releaseFs(void);  // Restore shared pins to RGB panel, resume DMA
```

Estas protecciones aparecen en `board_init.c` para: `esp32s3_8048s043c`, `esp32s3_8048s050c`, `esp32s3_8048s070c` y `esp32s3_8048_touch_lcd_7`.

```mermaid
sequenceDiagram
    participant APP as Aplicación
    participant BSP as BSP board_init.c
    participant SD as Controlador de tarjeta SD
    participant RGB as DMA del panel RGB

    APP->>BSP: bsp_accessFs()
    BSP->>RGB: Pausar / suspender el DMA
    BSP->>SD: Reconfigurar los pines GPIO compartidos para la SD
    APP->>SD: Operaciones de lectura/escritura de la SD
    APP->>BSP: bsp_releaseFs()
    BSP->>SD: Liberar los pines GPIO compartidos
    BSP->>RGB: Reanudar el DMA, restaurar la configuración del pin RGB
```

> **No todas las placas RGB tienen esta restricción.** `esp32s3_4827s043c` no expone `bsp_accessFs`/`bsp_releaseFs` porque su tarjeta SD usa pines dedicados. Consulte el `board_init.c` de la placa específica antes de acceder al sistema de archivos en una placa RGB.

Consulte [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) para conocer el protocolo completo de uso compartido de SD.

---

## Matriz de compatibilidad de placas

| Placa | Estructura de configuración del controlador | Resolución física | Resolución lógica | Orientación predeterminada | `bsp_accessFs`? |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | `disp_ili9485_config_t` | 480×272 | 272×480 (vertical) | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` | No |
| `esp32s3_8048s043c` | `disp_st7262_config_t` | 800×480 | 800×480 (horizontal) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Sí** |
| `esp32s3_8048s050c` | `disp_st7262_config_t` | 800×480 | 800×480 (horizontal) | `DISP_ST7262_ORIENTATION_LANDSCAPE` | **Sí** |
| `esp32s3_8048s070c` | `disp_ek9716_config_t` | 800×480 | 800×480 (horizontal) | Pendiente — aún no portado | **Sí** |
| `esp32s3_8048_touch_lcd_7` | `disp_ek9716_config_t` | 1024×600 | 1024×600 (horizontal) | Pendiente — aún no portado | **Sí** |

> Entradas **«aún no portado»**: la orientación, la frecuencia de PCLK y la calibración táctil deben confirmarse en hardware en cada placa antes de marcarlas como completas. No suponga que los valores se transfieren de una placa hermana — consulte [display_drivers.md §Errores comunes](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#common-pitfalls).

---

## Integración con la capa BSP

Las estructuras de configuración RGB son consumidas exclusivamente por el `board_init.c` de cada placa dentro del componente BSP. La cadena de llamadas típica al arrancar:

```mermaid
flowchart TD
    A["board_init()"] --> B["init_display_panel()"]
    B --> C["Completar disp_panel_config_t\nasignación de pines, tiempos, orientación"]
    C --> D["esp_lcd_new_rgb_panel\npanel_config, disp_panel"]
    D --> E["esp_lcd_panel_reset()"]
    E --> F["esp_lcd_panel_init()"]
    F --> G{"¿orientación != 0 grados?"}
    G -->|Sí| H["esp_lcd_panel_swap_xy()\nesp_lcd_panel_mirror()"]
    G -->|No| I["Omitir las llamadas de transformación"]
    H --> J["init_lvgl()"]
    I --> J
    J --> K["Crear sem_gui_ready\nsem_vsync_end"]
    K --> L["esp_lcd_rgb_panel_register_event_callbacks\non_vsync = disp_on_vsync_event"]
    L --> M["lv_display_create\nhor_res, ver_res"]
    M --> N["Reservar búfer(es) de dibujo en PSRAM\nMALLOC_CAP_SPIRAM"]
    N --> O["lv_display_set_flush_cb\nlvgl_flush_cb"]
    O --> P["Iniciar el temporizador de tick de LVGL"]
```

El campo `orientation` de la estructura de configuración controla la secuencia de llamadas `swap_xy`/`mirror` — es la **única fuente autorizada** para la orientación física de la pantalla. Los campos `hor_res`/`ver_res` se pasan directamente a `lv_display_create()` como el tamaño lógico del lienzo LVGL.

En las placas que enlazan `DEFAULT_ORIENTATION` desde CMake (p. ej. `esp32s3_4827s043c`), el campo `orientation` se deriva de la macro `ESP3D_ORIENTATION_*` a nivel de CMake — la orientación del controlador físico y la selección de orientación de la capa de UI comparten la misma fuente de verdad. Consulte [display_drivers.md §orientación de la capa de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation) para conocer el diseño completo de unificación.

---

## Diagrama de flujo de datos

```mermaid
flowchart LR
    subgraph "LVGL Core 1"
        LV1["lv_timer_handler()"]
        LV2["Render dirty regions\ninto draw buffer\nPSRAM"]
        LV3["lvgl_flush_cb()\ncalled per dirty region"]
    end

    subgraph "Ruta de volcado BSP"
        F1["Optional RGB565 byte-swap\nDISPLAY_SWAP_COLOR_FLAG"]
        F2["sem_give(sem_gui_ready)"]
        F3["sem_take(sem_vsync_end)\nblocks until VSync ISR fires"]
        F4["esp_lcd_panel_draw_bitmap()\npixel transform into\nPSRAM framebuffer"]
        F5["lv_display_flush_ready()"]
    end

    subgraph "Ruta de hardware"
        H1["VSync ISR\ndisp_on_vsync_event()"]
        H2["GDMA: stream PSRAM\nframebuffer to glass"]
        H3["RGB Panel glass\ncontinuous raster scan"]
    end

    LV1 --> LV2 --> LV3
    LV3 --> F1 --> F2 --> F3
    H1 -->|"sem_give(sem_vsync_end)"| F3
    F3 --> F4 --> F5 --> LV1
    F4 -->|"escribir en el búfer de fotogramas de la PSRAM"| H2
    H2 --> H3
    H3 -->|"pulso de VSYNC"| H1
```

---

## Diagrama de interacción de componentes

```mermaid
graph TD
    subgraph "módulo display_drivers_rgb"
        C1["disp_st7262_config.h\ndisp_st7262_config_t\ndisp_st7262_orientation_t"]
        C2["disp_ek9716_config.h\ndisp_ek9716_config_t\ndisp_ek9716_orientation_t"]
        C3["disp_ili9485_config.h\ndisp_ili9485_config_t\ndisp_ili9485_orientation_t"]
    end

    subgraph "Capa BSP - board_init.c por placa"
        B1["esp32s3_8048s043c\nboard_init.c"]
        B2["esp32s3_8048s050c\nboard_init.c"]
        B3["esp32s3_8048s070c\nboard_init.c"]
        B4["esp32s3_8048_touch_lcd_7\nboard_init.c"]
        B5["esp32s3_4827s043c\nboard_init.c"]
    end

    subgraph "Aplicación Factory - por placa"
        FA1["esp32s3_8048s043c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
        FA2["esp32s3_8048s050c\nFactory/main/st7262.c\nst7262_init / st7262_flush\nst7262_backlight"]
    end

    subgraph "ESP-IDF"
        E1["esp_lcd_panel_rgb.h\nesp_lcd_rgb_panel_config_t\nesp_lcd_new_rgb_panel()"]
    end

    subgraph Controladores táctiles - módulo hermano
        T1["touch_gt911 GT911\nI2C - paneles RGB grandes"]
        T2["touch_ft5x06 / ft6336u\nAlternativas de I2C"]
    end

    C1 -->|consumido por| B1
    C1 -->|consumido por| B2
    C2 -->|consumido por| B3
    C2 -->|consumido por| B4
    C3 -->|consumido por| B5
    C1 -->|incrusta| E1
    C2 -->|incrusta| E1
    C3 -->|"insertados"| E1

    B1 --> T1
    B2 --> T1
    B3 --> T1
    B4 --> T1
    B5 --> T2

    FA1 -->|"controlador independiente\nno se usa ninguna estructura de configuración"| E1
    FA2 -->|"controlador independiente\nno se usa ninguna estructura de configuración"| E1

    style C1 fill:#2d6a9f,color:#fff
    style C2 fill:#2d6a9f,color:#fff
    style C3 fill:#2d6a9f,color:#fff
```

> **Nota sobre la app Factory:** La app Factory (`boards/*/Factory/main/st7262.c`) implementa su propia versión mínima de `st7262_init()` / `st7262_flush()` sin usar la estructura `disp_st7262_config_t`. Llama a `esp_lcd_new_rgb_panel()` directamente con valores de configuración fijos. Las dos rutas de código son **independientes**: los cambios en la estructura de configuración del controlador BSP no se propagan automáticamente a la app Factory.

## Restricciones y errores importantes

### Frecuencia de PCLK y coste de CPU de `swap_xy`

`esp_lcd_rgb_panel` de ESP-IDF implementa `swap_xy` como un cálculo de índice por píxel (`rgb_lcd_rotation_sw.h`) en lugar del `memcpy` simple que se usa en los paneles sin rotación. Esto aumenta de forma medible la carga de CPU en cada llamada a `draw_bitmap()`.

> **Si una placa RGB rotada muestra desgarro de pantalla o deriva que una placa no rotada de la misma familia no muestra:** reduzca primero `DISPLAY_PCLK_FREQ_HZ` (p. ej. 14 MHz → 8 MHz fue necesario para `esp32s3_4827s043c`). No suponga que se trata del mismo problema de ancho de banda de flash/PSRAM documentado en [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md): se presentan de forma similar, pero tienen causas raíz diferentes.

### La calibración táctil es independiente

Los controladores táctiles (GT911, FT5x06, FT6336U) tienen sus propios ajustes `swap_xy`/`invert_x`/`invert_y`, que no están relacionados físicamente con la orientación del controlador de la pantalla. Estos **deben rederivarse desde cero** en hardware real cada vez que cambia la orientación de la pantalla, incluso entre las variantes `PORTRAIT` y `PORTRAIT_INVERTED`. No existe ninguna fórmula que asocie los bits `swap_xy`/`mirror` de la pantalla con los bits de configuración táctil. Consulte [display_drivers.md §Ajuste de los ejes táctiles](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#touch-axis-tuning).

### Nunca intercambie los bytes de un búfer reutilizado en el sitio

Si se define `DISPLAY_SWAP_COLOR_FLAG`, la operación de intercambio de bytes debe dirigirse a un **búfer intermedio separado**, no al mapa de píxeles del llamador. El BSP llama a `lv_draw_sw_rgb565_swap()` sobre el puntero `px_map` antes de la espera del VSync; si LVGL reutiliza el mismo búfer en varias llamadas a `lvgl_flush_cb()` (p. ej. para rellenos de varias filas), un intercambio en el sitio corromperá cada otra llamada. Consulte [display_drivers.md §Convención de recuento de píxeles en gfx.c](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#gfxcs-pixel-count-convention) para ver la advertencia relacionada sobre el orden de bytes en `gfx.c`.

### Aislamiento de la orientación: CMake → controlador → UI deben permanecer sincronizados

En las placas que conectan `DEFAULT_ORIENTATION` a través de CMake (p. ej. `esp32s3_4827s043c`), el campo `orientation` de la estructura de configuración se deriva de una cadena de macros de CMake. Si se permite que el valor a nivel de CMake y el valor C codificado de forma fija diverjan, el panel escaneará en la dirección equivocada mientras LVGL renderiza en la otra: un modo de fallo que compila en silencio. Determine siempre la orientación desde una única fuente de verdad en CMake. Consulte [display_drivers.md §Orientación en la capa de UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md#ui-layer-orientation-esp3d_dynamic_rotation_feature--esp3d_default_orientation).

### La resolución física en `panel_config.timings` debe coincidir con el cristal

`panel_config.timings.h_res` y `v_res` no son tamaños de ventana configurables por software: son los recuentos de la matriz de píxeles del cristal físico. Fijarlos a la resolución *lógica* (rotada) producirá una temporización GDMA incorrecta y una imagen corrupta. Para un montaje rotado 90°, `timings.h_res` = ancho físico (columnas) y `timings.v_res` = alto físico (filas); estos quedan intercambiados respecto al `hor_res`/`ver_res` lógico.

### La asignación de PSRAM puede fallar por fragmentación

Los búferes de dibujo de los paneles RGB son grandes (un búfer RGB565 de 800×480 ocupa ~768 KB). Deben asignarse desde la PSRAM (`MALLOC_CAP_SPIRAM`). La asignación se realiza en `init_lvgl()` con una ruta de fallo registrada en el log: compruebe siempre el log y el bloque libre más grande de PSRAM antes de concluir que "hay memoria suficiente". Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentación relacionada

| Documento | Relevancia |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Referencia principal entre familias:** comparación SPI frente a RGB frente a I80, cálculo de la orientación (demostración por determinante), resolución física frente a lógica, coste de PCLK, ajuste táctil, convención de recuento de píxeles en `gfx.c`, orientación en la capa de UI (`ESP3D_DYNAMIC_ROTATION_FEATURE`), tabla de referencia de placas |
| [display_drivers_spi.md](display_drivers_spi.md) | Detalles del controlador de panel SPI (ILI9341, ST7796): MADCTL, GRAM, orientación sin coste |
| [display_drivers_i80.md](display_drivers_i80.md) | Detalles del controlador paralelo Intel 8080 (RM68120, ST7796-i80): `notify_flush_ready`, `i80_flush_ready_cb` |
| [shared_sd_mechanism_V2.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/shared_sd_mechanism_V2.md) | Protocolo de bus compartido de la tarjeta SD para placas RGB con SD multiplexada por pines (`bsp_accessFs`/`bsp_releaseFs`) |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema de pantallas de LVGL que consume la pantalla inicializada por este módulo |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentación de PSRAM, restricciones del montón, estrategia de asignación de búferes de dibujo |
| [board_build_guidelines.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) | Cómo portar una placa nueva, incluida la lista de comprobación de puesta en marcha de la orientación del panel RGB |
