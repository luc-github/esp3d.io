---
title: "Controladores de pantalla BSP — módulo de panel paralelo RGB (DPI)"
---

# Controladores de pantalla BSP — módulo de panel paralelo RGB (DPI)

> **Módulo:** `bsp_display_drivers_rgb`
> **Ruta:** `hardware/drivers_video_rgb/`
> **Alcance:** Estructuras de configuración e identidades de panel para todos los controladores de
> pantalla paralelo RGB (DPI) que este firmware admite.
> **Relacionado:** Consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) para ver la referencia de arquitectura
> autoritativa entre familias (SPI frente a RGB frente a i80, cálculo de la orientación, coste de
> PCLK, convenciones de `gfx.c`).

---

## Tabla de contenidos

1. [Propósito y alcance](#1-propósito-y-alcance)
2. [Descripción general de la arquitectura](#2-descripción-general-de-la-arquitectura)
3. [Paralelo RGB frente a otras familias de pantallas](#3-rgb-paralelo-frente-a-otras-familias-de-pantallas)
4. [Controladores de panel admitidos](#4-controladores-de-panel-admitidos)
   - 4.1 [ST7262](#41-st7262)
   - 4.2 [EK9716](#42-ek9716)
   - 4.3 [ILI9485](#43-ili9485)
5. [Anatomía de la estructura de configuración](#5-anatomía-de-la-estructura-de-configuración)
6. [Enumeraciones de orientación](#6-enumeraciones-de-orientación)
7. [Resolución física frente a resolución lógica](#7-resolución-física-frente-a-resolución-lógica)
8. [Integración con el BSP — flujo de flush y vsync](#8-integración-del-bsp--flujo-de-flush-y-vsync)
9. [Matriz de compatibilidad con placas](#9-matriz-de-compatibilidad-de-placas)
10. [Adaptación de un nuevo panel RGB](#10-portar-un-nuevo-panel-rgb)
11. [Restricciones críticas y errores habituales](#11-restricciones-críticas-y-errores-comunes)
12. [Módulos relacionados](#12-módulos-relacionados)

---

## 1. Propósito y alcance

El módulo `bsp_display_drivers_rgb` proporciona la **capa de configuración** para los paneles de
pantalla paralelo RGB (DPI). No contiene código de control de paneles en tiempo de ejecución; su
función es definir las estructuras de configuración tipadas que rellena el BSP de cada placa
(`board_init.c`) y que se pasan a la función de inicialización subyacente
`disp_<panel>_configure()`.

Cada panel admitido aporta:

| Archivo | Contenido |
|---|---|
| `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` | `disp_st7262_config_t`, `disp_st7262_orientation_t` |
| `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` | `disp_ek9716_config_t`, `disp_ek9716_orientation_t` |
| `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` | `disp_ili9485_config_t`, `disp_ili9485_orientation_t` |

Las tres estructuras comparten un diseño de memoria idéntico: un `esp_lcd_rgb_panel_config_t`
integrado (el descriptor de bus/timing RGB de ESP-IDF) seguido de una enumeración de orientación,
una resolución horizontal lógica y una resolución vertical lógica.

---

## 2. Descripción general de la arquitectura

```mermaid
graph TD
    subgraph BSP["Capa BSP - board_init.c"]
        BI[board_init]
        FLUSH[lvgl_flush_cb]
        VSYNC[ISR disp_on_vsync_event]
    end

    subgraph RGB_MODULE["bsp_display_drivers_rgb"]
        ST7262_CFG["disp_st7262_config.h\n(disp_st7262_config_t)"]
        EK9716_CFG["disp_ek9716_config.h\n(disp_ek9716_config_t)"]
        ILI9485_CFG["disp_ili9485_config.h\n(disp_ili9485_config_t)"]
    end

    subgraph ESPIDF["ESP-IDF - esp_lcd"]
        RGB_PANEL["esp_lcd_rgb_panel\n(esp_lcd_panel_rgb.h)"]
        DRAW_BMP["esp_lcd_panel_draw_bitmap()"]
        SWAP_XY["esp_lcd_panel_swap_xy()"]
        MIRROR["esp_lcd_panel_mirror()"]
    end

    subgraph MEMORY["Memoria"]
        PSRAM["Búfer de tramas PSRAM\n(transmitido por DMA al panel)"]
    end

    subgraph LVGL_LAYER["Capa de UI - LVGL (Core 1)"]
        LVGL["lv_display_t"]
    end

    BI -->|"disp_st7262_configure(&cfg)"| ST7262_CFG
    BI -->|"disp_ek9716_configure(&cfg)"| EK9716_CFG
    BI -->|"disp_ili9485_configure(&cfg)"| ILI9485_CFG

    ST7262_CFG -->|"panel_config"| RGB_PANEL
    EK9716_CFG -->|"panel_config"| RGB_PANEL
    ILI9485_CFG -->|"panel_config"| RGB_PANEL

    RGB_PANEL --> DRAW_BMP
    RGB_PANEL --> SWAP_XY
    RGB_PANEL --> MIRROR
    DRAW_BMP --> PSRAM

    LVGL -->|"callback de volcado"| FLUSH
    FLUSH -->|"sem_gui_ready / sem_vsync_end"| VSYNC
    FLUSH --> DRAW_BMP
    VSYNC -->|"Interrupción VSYNC RGB"| FLUSH
```

---

## 3. RGB paralelo frente a otras familias de pantallas

Los paneles RGB paralelo son arquitectónicamente distintos de los paneles SPI e i80 que se usan en otras placas.
Comprender la diferencia es esencial antes de modificar cualquier controlador RGB.

| Propiedad | Controlador de panel SPI | i80 paralelo | **RGB paralelo (este módulo)** |
|---|---|---|---|
| Chips de ejemplo | ILI9341, ST7796 | RM68120, ST7796-i80 | **ST7262, EK9716, ILI9485** |
| ¿Búfer de fotogramas en el chip (GRAM)? | **Sí** — el controlador mantiene el fotograma completo | **Sí** | **No** — la PSRAM del ESP32-S3 es el búfer de fotogramas |
| Transporte de píxeles | DMA SPI por región modificada | DMA i80 por región modificada | Flujo GDMA continuo HSYNC/VSYNC/PCLK |
| Coste del cambio de orientación | Nulo — una sola escritura al registro MADCTL | Nulo — una sola escritura al registro | **Transformación de píxeles por software en la CPU** (ver §6 y §11) |
| Controlador ESP-IDF | `esp_lcd_panel_io_spi` + controlador del fabricante | `esp_lcd_panel_io_i80` + controlador del fabricante | **`esp_lcd_rgb_panel`** |
| Mecanismo de sincronización del volcado | callback `notify_lvgl_flush_ready` | callback `i80_flush_ready_cb` | **ISR VSYNC `disp_on_vsync_event` + par de semáforos** |
| ¿Se requiere PSRAM? | No | No | **Sí** (el búfer de fotogramas reside en la PSRAM) |

Para la discusión arquitectónica completa de ambas familias, consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md).

---

## 4. Controladores de panel admitidos

### 4.1 ST7262

| Propiedad | Valor |
|---|---|
| Cabecera de configuración | `hardware/drivers_video_rgb/disp_st7262/disp_st7262_config.h` |
| Tipo de configuración | `disp_st7262_config_t` |
| Enum de orientación | `disp_st7262_orientation_t` |
| Orientación base nativa | `PORTRAIT` = 0° |
| Tamaño típico del cristal | 800×480 (4.3" y 5.0") |
| Placas que lo usan | `esp32s3_8048s043c`, `esp32s3_8048s050c` |

El ST7262 es un chip puente de interfaz RGB habitual en placas de 800×480. Transmite las señales de
sincronización directamente al cristal LCD con una inicialización mínima. Su enum de orientación empieza en
`PORTRAIT` = 0° (identidad), lo que hace que su mapeo de 4 posiciones sea coherente con el EK9716.

### 4.2 EK9716

| Propiedad | Valor |
|---|---|
| Cabecera de configuración | `hardware/drivers_video_rgb/disp_ek9716/disp_ek9716_config.h` |
| Tipo de configuración | `disp_ek9716_config_t` |
| Enum de orientación | `disp_ek9716_orientation_t` |
| Orientación base nativa | `PORTRAIT` = 0° |
| Tamaño típico del cristal | 800×480 (7.0") |
| Placas que lo usan | `esp32s3_8048s070c`, `esp32s3_8048_touch_lcd_7` |

El EK9716 controla paneles RGB más grandes de 7". Al igual que el ST7262, su orientación `PORTRAIT` se define
como 0° (sin intercambio, sin espejo). Los dos chips son intercambiables a nivel de estructura de configuración.

### 4.3 ILI9485

| Propiedad | Valor |
|---|---|
| Cabecera de configuración | `hardware/drivers_video_rgb/disp_ili9485/disp_ili9485_config.h` |
| Tipo de configuración | `disp_ili9485_config_t` |
| Enum de orientación | `disp_ili9485_orientation_t` |
| Orientación base nativa | **`LANDSCAPE` = 0°** (difiere del ST7262/EK9716 — ver §6) |
| Tamaño típico del cristal | 480×272 (4.3") — físicamente horizontal |
| Placas que lo usan | `esp32s3_4827s043c` |

El enum de orientación del ILI9485 está deliberadamente desplazado respecto a los otros dos: porque su cristal
es nativamente de formato horizontal (480 de ancho × 272 de alto), `LANDSCAPE` se corresponde con 0° / identidad
y `PORTRAIT` con la rotación de 90° necesaria para una aplicación montada en vertical. Esto difiere del
ST7262/EK9716, donde `PORTRAIT` es la identidad. Consulte §6 para el cálculo completo de la orientación.

---

## 5. Anatomía de la estructura de configuración

Las tres estructuras de configuración comparten el mismo patrón de diseño:

```c
typedef struct {
    esp_lcd_rgb_panel_config_t panel_config; // RGB panel bus/timing — feeds esp_lcd_rgb_panel
    disp_<panel>_orientation_t orientation;  // Logical orientation (drives swap_xy/mirror)
    uint16_t hor_res;                        // Logical horizontal resolution (LVGL-facing)
    uint16_t ver_res;                        // Logical vertical resolution (LVGL-facing)
} disp_<panel>_config_t;
```

```mermaid
classDiagram
    class disp_st7262_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_st7262_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ek9716_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ek9716_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class disp_ili9485_config_t {
        +esp_lcd_rgb_panel_config_t panel_config
        +disp_ili9485_orientation_t orientation
        +uint16_t hor_res
        +uint16_t ver_res
    }
    class esp_lcd_rgb_panel_config_t {
        +esp_lcd_rgb_timing_t timings
        +size_t data_width
        +int hsync_gpio_num
        +int vsync_gpio_num
        +int de_gpio_num
        +int pclk_gpio_num
        +int data_gpio_nums[]
        +on_frame_trans_done callback
    }

    disp_st7262_config_t *-- esp_lcd_rgb_panel_config_t : incorpora
    disp_ek9716_config_t *-- esp_lcd_rgb_panel_config_t : incorpora
    disp_ili9485_config_t *-- esp_lcd_rgb_panel_config_t : incorpora
```

### Campos clave dentro de `esp_lcd_rgb_panel_config_t`

| Campo | Propósito |
|---|---|
| `timings.h_res` / `timings.v_res` | Resolución de barrido **física**: debe coincidir exactamente con el cableado del cristal |
| `timings.pclk_hz` | Frecuencia del reloj de píxeles: redúzcala si un panel rotado muestra deriva (consulte §11) |
| `timings.hsync_pulse_width` / `timings.vsync_pulse_width` | Parámetros de temporización específicos del cristal, tomados del datasheet del panel |
| `data_width` | Bits por píxel en el bus paralelo (normalmente 16 para RGB565) |
| `hsync_gpio_num`, `vsync_gpio_num`, `de_gpio_num`, `pclk_gpio_num` | Asignaciones de GPIO de las señales de temporización |
| `data_gpio_nums[]` | 16 asignaciones de GPIO de datos en paralelo |
| `on_frame_trans_done` | Callback de fin de VSYNC: conectado a `disp_on_vsync_event` por el BSP |

---

## 6. Enumeraciones de orientación

### ST7262 y EK9716 (semántica idéntica)

```c
typedef enum {
    DISP_ST7262_ORIENTATION_PORTRAIT          = 0, // 0°   — identity (no swap, no mirror)
    DISP_ST7262_ORIENTATION_LANDSCAPE         = 1, // 90°  — swap_xy + mirror_x
    DISP_ST7262_ORIENTATION_PORTRAIT_INVERTED = 2, // 180° — mirror_x + mirror_y
    DISP_ST7262_ORIENTATION_LANDSCAPE_INVERTED = 3,// 270° — swap_xy + mirror_y
} disp_st7262_orientation_t;
```

### ILI9485 (primero en HORIZONTAL, porque el cristal es físicamente más ancho que alto)

```c
typedef enum {
    DISP_ILI9485_ORIENTATION_PORTRAIT          = 0, // 90°  — swap_xy + mirror_x
    DISP_ILI9485_ORIENTATION_LANDSCAPE         = 1, // 0°   — identity (no swap, no mirror)
    DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED = 2, // 270° — swap_xy + mirror_y
    DISP_ILI9485_ORIENTATION_LANDSCAPE_INVERTED = 3,// 180° — mirror_x + mirror_y
} disp_ili9485_orientation_t;
```

### Correspondencia rotación → transform (los tres paneles)

| Rotación | `swap_xy` | `mirror_x` | `mirror_y` | Determinante | ¿Rotación válida? |
|---|---|---|---|---|---|
| 0° (identidad) | false | false | false | +1 | ✅ |
| 90° | true | true | false | +1 | ✅ |
| 180° | false | true | true | +1 | ✅ |
| 270° | true | false | true | +1 | ✅ |
| `swap_xy` solo *(no válido)* | true | false | false | **−1** | ❌ Reflexión, no rotación |
| `swap_xy` + ambos ejes espejados *(no válido)* | true | true | true | **−1** | ❌ Reflexión, no rotación |

> ⚠️ **Regla crítica:** `swap_xy` solo tiene determinante de matriz −1: es una reflexión respecto
> de la diagonal, **no una rotación**. El texto se representaría al revés. `swap_xy` **siempre**
> requiere exactamente un eje espejado junto a él para formar una rotación genuina de 90° o 270°.
>
> Este fue un error real encontrado y corregido en `disp_ili9485.c` durante la puesta en marcha de
> `esp32s3_4827s043c` (2026-08-05). Ver [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §5 para la demostración matemática
> completa y el historial de correcciones.

### Enlace a `ESP3D_DEFAULT_ORIENTATION`

El `disp_<panel>_def.h` de cada placa del BSP asigna la macro `ESP3D_ORIENTATION_*` de nivel CMake
directamente a la enumeración de orientación del controlador mediante una cadena `#if` de 4 ramas.
Esto garantiza que la orientación física del controlador siga siempre el ajuste de orientación de la
capa de interfaz y no pueda desviarse de forma silenciosa.
Ver [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §9 para la arquitectura completa de unificación de
`ESP3D_DEFAULT_ORIENTATION`.

---

## 7. Resolución física frente a resolución lógica

Los paneles RGB no pueden remapear su resolución de barrido física como lo hace un registro
MADCTL SPI. La resolución física la determina el número de columnas/filas del cristal y **debe**
indicarse de forma exacta en `esp_lcd_rgb_panel_config_t.timings.h_res/v_res`.

En las placas donde el panel está montado rotado (por ejemplo, el cristal de 480×272 de
`esp32s3_4827s043c`, montado a 90° para presentar una interfaz en vertical), se necesitan dos
pares de resolución distintos en `board_config.h`:

```c
// Logical, portrait, LVGL-facing
#define DISPLAY_WIDTH_PX                  272
#define DISPLAY_HEIGHT_PX                 480

// Physical RGB scan — fixed by the glass wiring.
// These feed panel_config.timings.h_res / v_res only.
#define DISPLAY_PANEL_PHYSICAL_WIDTH_PX   480
#define DISPLAY_PANEL_PHYSICAL_HEIGHT_PX  272
```

El `disp_<panel>_config_t` recoge ambos:
- **`panel_config.timings.h_res / v_res`** — resolución física (cableado del cristal, lo que transmite la GDMA)
- **`hor_res / ver_res`** — resolución lógica (se pasa al registro del controlador de pantalla de LVGL)

```mermaid
flowchart LR
    subgraph HW["Hardware (fijado por el cableado del cristal)"]
        GLASS["Cristal: 480 x 272 px\n(apaisado físico)"]
    end

    subgraph CFG["disp_ili9485_config_t"]
        PC["panel_config.timings\nh_res=480, v_res=272"]
        LR["hor_res=272, ver_res=480\n(retrato lógico)"]
    end

    subgraph SW["Software"]
        LVGL_D["Pantalla LVGL\nwidth=272, height=480"]
        SW_ROT["swap_xy=true + mirror_y=true\n(PORTRAIT_INVERTED = 270 grados)"]
    end

    GLASS -- "temporización de barrido" --> PC
    PC -- "dimensiones físicas" --> SW_ROT
    LR -- "dimensiones lógicas" --> LVGL_D
    SW_ROT -- "remapea las coordenadas de píxeles en la PSRAM" --> GLASS
```

> Para placas sin rotación (por ejemplo, `esp32s3_8048s043c` con ST7262 en 800×480 horizontal nativo),
> las resoluciones física y lógica son idénticas. Defina igualmente ambos pares de macros para
> dejar constancia de si la placa lleva un montaje rotado y para evitar volver a auditar los puntos
> de llamada si más adelante se añade una rotación.

---

## 8. Integración del BSP — flujo de flush y vsync

Los paneles RGB paralelos utilizan un patrón de **flush sincronizado con VSYNC** que es
fundamentalmente distinto del callback `notify_lvgl_flush_ready` que usan los paneles SPI e i80. El
motivo: como el búfer de fotogramas de la PSRAM se transmite por DMA de forma continua, escribir en
él a mitad de fotograma provoca un desgarro visible. La interrupción de VSYNC señala la ventana en
la que es seguro escribir.

### Componentes de sincronización

| Símbolo | Ubicación | Función |
|---|---|---|
| `sem_gui_ready` | `board_init.c` (static) | Semáforo binario: LVGL indica cuándo hay un fotograma listo para enviarse |
| `sem_vsync_end` | `board_init.c` (static) | Semáforo binario: la ISR de VSYNC indica cuándo ha terminado el barrido del fotograma anterior |
| `disp_on_vsync_event` | `board_init.c` | Registrado como `panel_config.on_frame_trans_done`; se ejecuta en el contexto de la ISR |
| `lvgl_flush_cb` | `board_init.c` | Registrado como `flush_cb` de LVGL; se ejecuta en la tarea de LVGL (Core 1) |

### Secuencia de flush

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL (Núcleo 1)
    participant FLUSH as lvgl_flush_cb
    participant SEM as Semáforos
    participant ISR as disp_on_vsync_event (ISR)
    participant DRV as esp_lcd_panel_draw_bitmap
    participant PSRAM as Búfer de fotogramas PSRAM
    participant GDMA as GDMA al panel

    LVGL->>FLUSH: área modificada lista (px_map)
    opt DISPLAY_SWAP_COLOR_FLAG
        FLUSH->>FLUSH: lv_draw_sw_rgb565_swap(px_map, pixel_count)
    end
    FLUSH->>SEM: xSemaphoreGive(sem_gui_ready)
    FLUSH->>SEM: xSemaphoreTake(sem_vsync_end, portMAX_DELAY)

    Note over GDMA,ISR: Se produce la interrupción VSYNC - fin del barrido del fotograma
    ISR->>SEM: xSemaphoreTakeFromISR(sem_gui_ready)
    ISR->>SEM: xSemaphoreGiveFromISR(sem_vsync_end)

    FLUSH->>DRV: esp_lcd_panel_draw_bitmap(panel, x1, y1, x2+1, y2+1, px_map)
    DRV->>PSRAM: escribir píxeles (con rotación/espejo por software si swap_xy está activo)
    PSRAM-->>GDMA: flujo DMA continuo al panel
    FLUSH->>LVGL: lv_display_flush_ready(disp)
```

### Por qué esto difiere de SPI/i80

Los controladores de panel SPI e i80 tienen su propio GRAM. La señal de listo para el volcado de esos
controladores (`notify_lvgl_flush_ready` / `i80_flush_ready_cb`) significa "la transferencia DMA al
GRAM interno del controlador está completa": a continuación el controlador controla el cristal de
forma independiente. En los paneles RGB no hay GRAM en el controlador: `disp_on_vsync_event` indica
que el cristal ha terminado de barrer el fotograma anterior desde la PSRAM y que es seguro
sobrescribir el búfer sin desgarro. La CPU debe **esperar** a esta señal antes de escribir, mientras
que las placas SPI/i80 inician una DMA y reciben una interrupción de "finalizada".

---

## 9. Matriz de compatibilidad de placas

| Placa | Controlador de pantalla | Resolución física | Resolución lógica | Montaje | Valor de enumeración de orientación |
|---|---|---|---|---|---|
| `esp32s3_4827s043c` | ILI9485 | 480×272 (apaisado) | 272×480 (vertical) | Rotado 90° | `DISP_ILI9485_ORIENTATION_PORTRAIT_INVERTED` (swap_xy + mirror_y = 270°) |
| `esp32s3_8048s043c` | ST7262 | 800×480 | 800×480 | Apaisado nativo | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s050c` | ST7262 | 800×480 | 800×480 | Apaisado nativo | `DISP_ST7262_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048s070c` | EK9716 | 800×480 | 800×480 | Apaisado nativo | `DISP_EK9716_ORIENTATION_LANDSCAPE` |
| `esp32s3_8048_touch_lcd_7` | EK9716 | 800×480 | 800×480 | Apaisado nativo | `DISP_EK9716_ORIENTATION_LANDSCAPE` |

> ⚠️ Los valores de orientación de las placas de 800×480 se indican como valores esperados según su
> cristal apaisado nativo. **Confirmar con el hardware antes del envío.** La orientación táctil debe
> volver a derivarse siempre de forma independiente en hardware real tras cualquier cambio de
> orientación de la pantalla. Consulte la tabla de estado de confirmación de hardware en
> [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §11.

---

## 10. Portar un nuevo panel RGB

```mermaid
flowchart TD
    A["1. Crear disp_panel_config.h en\nhardware/drivers_video_rgb/disp_panel/"]
    B["2. Definir la enumeración de orientación\nAsignar 0 grados para coincidir con la forma nativa del cristal:\nPORTRAIT=0 si el cristal es más alto que ancho\nLANDSCAPE=0 si el cristal es más ancho que alto"]
    C["3. Definir la estructura de configuración\ncon panel_config, orientation, hor_res, ver_res"]
    D["4. Implementar disp_panel_configure() en el archivo .c\n- esp_lcd_new_rgb_panel\n- Aplicar swap_xy/mirror según la orientación\n- Registrar disp_on_vsync_event como\n  panel_config.on_frame_trans_done"]
    E["5. En board_init.c:\n- Instanciar la estructura de configuración\n- Conectar orientation con ESP3D_DEFAULT_ORIENTATION\n  mediante una cadena #if de 4 ramas\n- Asignar a panel_config.timings la resolución física\n- Asignar a hor_res/ver_res la resolución lógica (LVGL)"]
    F["6. En board_config.h:\nDefinir DISPLAY_PANEL_PHYSICAL_WIDTH/HEIGHT_PX\nsi el montaje está rotado (definir siempre ambos pares)"]
    G["7. Verificación de hardware:\n- Grabar y comprobar que el texto se lee correctamente\n- Si aparece reflejado: invertir el valor de la enumeración de orientación\n- Volver a derivar la calibración táctil de forma independiente"]
    H["8. Si hay tearing o deriva tras la rotación:\nReducir DISPLAY_PCLK_FREQ_HZ\n(swap_xy tiene un coste medible de CPU en\nla ruta de copia de píxeles DMA RGB)"]

    A --> B --> C --> D --> E --> F --> G --> H
```

### Reglas para definir la enumeración de orientación

1. Identifique la **forma nativa del cristal**: más ancha que alta (nativa horizontal) o más alta
   que ancha (nativa vertical).
2. Asocie `LANDSCAPE` (más ancha) o `PORTRAIT` (más alta) a **0° / identidad**: sin intercambio,
   sin espejo.
3. Para los valores de 90° y 270°: **`swap_xy` debe ir emparejado con exactamente un eje
   espejado**. Nunca use `swap_xy` solo.
4. 180° es siempre `mirror_x + mirror_y`, sin intercambio.
5. Cuál de `PORTRAIT` frente a `PORTRAIT_INVERTED` (90° frente a 270°) es el
   físicamente correcto para un montaje rotado no se puede calcular: preva una iteración de
   hardware por cada nueva placa con montaje rotado.

---

## 11. Restricciones críticas y errores comunes

### El PSRAM es obligatorio

Todas las placas de este módulo llevan ESP32-S3 con 8 MB o 16 MB de PSRAM octal-SPI.
`esp_lcd_rgb_panel` reserva el búfer de fotograma en el PSRAM durante la inicialización. No intente
portar un controlador de panel RGB a un ESP32 sin más (sin PSRAM): la reserva fallará en tiempo de
ejecución sin ningún aviso en tiempo de compilación.

### `swap_xy` tiene un coste de CPU medible

Cuando `swap_xy=true` está activo, `esp_lcd_rgb_panel` pasa de su vía rápida de `memcpy` por fila
a una copia por píxel con el índice calculado (`components/esp_lcd/rgb/rgb_lcd_rotation_sw.h` en
ESP-IDF). Esto es mediblemente más lento durante `esp_lcd_panel_draw_bitmap()` y puede reintroducir
desgarros o deriva en paneles con márgenes de temporización ajustados, incluso cuando el panel es
estable en orientación 0°/180°.
**Baje primero `DISPLAY_PCLK_FREQ_HZ`** si una placa RGB rotada muestra una deriva que no muestra
una placa hermana sin rotación. `esp32s3_4827s043c` requirió pasar de 14 MHz → 8 MHz
específicamente por este coste.

### No haga un byte-swap de un búfer que se envía más de una vez

`DISPLAY_SWAP_COLOR_FLAG` en `lvgl_flush_cb()` activa `lv_draw_sw_rgb565_swap()`. El `gfx.c` de la
app Factory puede llamar a `_flush()` varias veces con el mismo búfer (una llamada por fila, por
eficiencia). Un byte-swap in situ invierte el orden de los bytes en la primera llamada y lo revierte
en la segunda, corrompiendo silenciosamente todas las filas/líneas alternas. Si se necesita un
byte-swap, hágalo siempre en un **búfer de trabajo separado**. Consulte [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) §8 para la
convención de recuento de píxeles de `gfx.c` y la regla del búfer de trabajo.

### La orientación táctil se ajusta siempre de forma independiente

Los controladores táctiles emparejados con placas de panel RGB (GT911, FT6336U, FT5x06) tienen sus
propios ajustes `swap_xy`, `invert_x`, `invert_y`, completamente independientes de la configuración
`swap_xy`/espejo de la pantalla. **Tras cualquier cambio en la enumeración de orientación de la
pantalla, la calibración táctil debe volver a obtenerse en hardware real**: no hay ninguna fórmula
que relacione los bits de intercambio/espejo de la pantalla con el mapeo de los ejes táctiles.
Consulte [bsp_touch_controllers.md](bsp_touch_controllers.md) para conocer la API del controlador
táctil.

### `hor_res` / `ver_res` son lógicos, no físicos

`disp_<panel>_config_t.hor_res` / `ver_res` son los valores que se pasan a LVGL y deben reflejar el
espacio de coordenadas **lógico** (post-rotación). Para una placa con un cristal 480×272 rotado 90°,
`hor_res=272` y `ver_res=480`. **No** copie los valores físicos `panel_config.timings.h_res` /
`v_res` en estos campos para una placa con montaje rotado: el resultado será una pantalla LVGL
registrada con la relación de aspecto equivocada, sin ningún error en tiempo de compilación.

---

## 12. Módulos relacionados

| Módulo / Documento | Relación |
|---|---|
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | **Referencia principal de arquitectura**: familias SPI frente a RGB frente a i80, matemática de la orientación (demostración del determinante de swap_xy), coste del PCLK, convención de recuento de píxeles de `gfx.c`, resolución física frente a lógica, arquitectura de `ESP3D_DEFAULT_ORIENTATION` / `ESP3D_FIXED_UI`, tabla de estado de confirmación de hardware de las placas |
| [bsp_display_drivers_spi.md](bsp_display_drivers_spi.md) | Controladores de panel SPI (ILI9341, ST7796): mismo patrón de estructura de configuración, transporte SPI; la orientación basada en MADCTL es gratuita (sin coste de CPU) |
| [bsp_display_drivers_i80.md](bsp_display_drivers_i80.md) | Controladores de panel paralelo i80 (RM68120, ST7796-i80): transporte DMA; sincronización con `notify_flush_ready` en lugar de semáforo VSYNC |
| [bsp_bsp_board_initialization.md](bsp_bsp_board_initialization.md) | Dónde se llama a `disp_<panel>_configure()`, se crean los semáforos y se conectan `disp_on_vsync_event` / `lvgl_flush_cb` a LVGL |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Controladores táctiles (GT911, FT6336U, FT5x06) emparejados con placas de panel RGB: orientación ajustada de forma independiente a la de la pantalla |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Capa de interfaz de usuario de LVGL que consume la resolución lógica producida por la configuración de este módulo |
