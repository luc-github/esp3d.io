---
title: "ESP32S3 ZX3D50CE02S USRC 4832 — Paquete de soporte de placa"
---

# ESP32S3 ZX3D50CE02S USRC 4832 — Paquete de soporte de placa

El módulo `esp32s3_zx3d50ce02s_usrc_4832_bsp` es el paquete de soporte de placa (BSP) de la placa de pantalla **ZX3D50CE02S USRC 4832**, un panel compacto con ESP32-S3 que incorpora una TFT de 480×320 controlada a través de la interfaz paralela Intel 8080 (i80) y un controlador táctil capacitivo FT5x06. Pertenece a la colección más amplia de [Paquetes de soporte de placa](Board_Support_Packages.md) y sigue el mismo diseño por capas que todos los demás BSP de este proyecto.

---

## Índice

1. [Descripción general del hardware](#1-descripción-general-del-hardware)
2. [Arquitectura del módulo](#2-arquitectura-del-módulo)
3. [Referencia de componentes](#3-referencia-de-componentes)
   - 3.1 [board_init.c — núcleo del BSP](#31-board_initc--núcleo-del-bsp)
   - 3.2 [control_event.h — tipo de evento de control](#32-control_eventh--tipo-de-evento-de-control)
   - 3.3 [control_types.c — registro de eventos de LVGL](#33-control_typesc--registro-de-eventos-de-lvgl)
4. [Secuencia de inicialización](#4-secuencia-de-inicialización)
5. [Subsistema de pantalla](#5-subsistema-de-pantalla)
6. [Subsistema táctil](#6-subsistema-táctil)
7. [Integración con LVGL](#7-integración-con-lvgl)
8. [Sistema de eventos de control](#8-sistema-de-eventos-de-control)
9. [Aplicación de fábrica](#9-aplicación-de-fábrica)
10. [Sistema de compilación y variantes](#10-sistema-de-compilación-y-variantes)
11. [Dependencias](#11-dependencias)
12. [Módulos relacionados](#12-módulos-relacionados)

---

## 1. Descripción general del hardware

| Propiedad | Valor |
|---|---|
| SoC | ESP32-S3 |
| Controlador de pantalla | ST7796 |
| Bus de pantalla | Intel 8080 (i80) paralelo de 16 bits |
| Resolución de pantalla | 480 × 320 px (RGB565) |
| Controlador táctil | FT5x06 (multitáctil capacitivo) |
| Bus táctil | I²C |
| Botones físicos | Hasta 3 (GPIO, activo-BAJO) |
| Codificador rotatorio | Opcional (decodificador de cuadratura PCNT) |
| Zumbador | Opcional (GPIO) |
| Almacenamiento | microSD (SPI) |

> **Nota:** Los pines del codificador y del zumbador están protegidos: si `ENCODER_A_PIN`, `ENCODER_B_PIN` o `BUZZER_PIN` se definen como `GPIO_NUM_NC`, la inicialización se omite de forma silenciosa. Esto hace que el BSP sea portable entre las subvariantes de esta familia de paneles sin cambios de código.

---

## 2. Arquitectura del módulo

```mermaid
graph TD
    subgraph BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]
        BI[board_init.c]
        CE[control_event.h]
        CT[control_types.c]
    end

    subgraph HW_Drivers["Controladores de periféricos de hardware"]
        ST7796I80["disp_st7796_i80\n(controlador de panel I80)"]
        FT5X06["touch_ft5x06\n(táctil capacitivo)"]
        I2C["bus_i2c\n(bus I²C)"]
        BL["disp_backlight\n(retroiluminación PWM)"]
    end

    subgraph LVGL_Layer["LVGL (Core 1)"]
        LV_DISP["lv_display_t"]
        LV_INDEV["lv_indev_t (puntero)"]
        LV_TIMER["temporizador lv_tick"]
    end

    subgraph App["Firmware principal"]
        UI["ESP3DXUi / UIManager"]
        ACT["activity_manager"]
    end

    BI -->|"configura"| ST7796I80
    BI -->|"configura"| FT5X06
    BI -->|"vía"| I2C
    BI -->|"opcional"| BL
    BI -->|"crea"| LV_DISP
    BI -->|"crea"| LV_INDEV
    BI -->|"inicia"| LV_TIMER
    CT -->|"registra los IDs después de lv_init()"| LV_DISP
    BI -->|"init"| ACT
    UI -->|"get_lvgl_display()\nget_lvgl_lock()\nget_touch_indev()"| BI
```

El BSP es el único propietario de todas las referencias de hardware (panel, táctil, pantalla LVGL, temporizador de tick). La aplicación principal las obtiene mediante tres funciones de acceso expuestas por `board_init.h`:

| Función de acceso | Devuelve |
|---|---|
| `get_lvgl_display()` | `lv_display_t *` |
| `get_lvgl_lock()` | `_lock_t *` — guardia de exclusión mutua para todas las llamadas a la API de LVGL |
| `get_touch_indev()` | `lv_indev_t *` (protegido por `ESP3D_TOUCH_FEATURE`) |

---

## 3. Referencia de componentes

### 3.1 `board_init.c` — Núcleo del BSP

**Ruta:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/board_init.c`

Única fuente de verdad para el arranque del hardware. Todas las funciones internas son `static`; solo se exportan `board_init()`, `board_get_name()`, `board_get_version()` y las tres funciones de acceso.

#### API pública

| Símbolo | Firma | Descripción |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Punto de entrada principal. Llama a cada subinicializador en orden. Devuelve `ESP_OK` si tiene éxito; el primer fallo aborta y propaga el código de error. |
| `board_get_name` | `const char *board_get_name(void)` | Devuelve `BOARD_NAME_STR` de `board_config.h`. |
| `board_get_version` | `const char *board_get_version(void)` | Devuelve `BOARD_VERSION_STR` de `board_config.h`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Devuelve la referencia de la pantalla LVGL (NULL cuando `ESP3D_DISPLAY_FEATURE` está desactivado). |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Devuelve el puntero al mutex de la API de LVGL. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Devuelve la referencia del dispositivo de entrada táctil. |

#### Funciones internas estáticas

| Símbolo | Propósito |
|---|---|
| `i80_flush_ready_cb` | Callback del contexto de la ISR registrado con `disp_st7796_i80_configure()`. Se llama cuando finaliza la transferencia DMA de I80; señala a LVGL mediante `lv_display_flush_ready()`. |
| `lvgl_flush_cb` | Callback de volcado de LVGL. Opcionalmente captura los datos de píxeles en el archivo de instantánea (`ESP3D_SNAPSHOT_FEATURE`), invierte el orden de los bytes de los datos RGB565 si se define `DISPLAY_SWAP_COLOR_FLAG` y después llama a `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback de sondeo del dispositivo de entrada de LVGL (periodo de 10 ms). Lee `touch_ft5x06_data_t`, enruta los eventos de despertar a través de `activity_manager` y suprime el primer toque de un nuevo ciclo de despertar para evitar la activación accidental de la interfaz. |
| `increase_lvgl_tick` | Callback periódico de `esp_timer`; llama a `lv_tick_inc(LVGL_TICK_PERIOD_MS)` para avanzar la base de tiempo de LVGL. |
| `init_touch_controller` | Inicializa el bus I²C mediante `bus_i2c_init()` y después configura el FT5x06 mediante `touch_ft5x06_configure()`. |
| `init_lvgl` | Configuración completa de LVGL: `lv_init()`, creación de la pantalla, asignación del búfer DMA (sencillo o doble, según `DISPLAY_USE_DOUBLE_BUFFER_FLAG`), callback de volcado, temporizador de tick y registro del dispositivo de entrada táctil. |

---

### 3.2 `control_event.h` — Tipo de evento de control

**Ruta:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_event.h`

Define la carga útil que transportan todos los eventos de control personalizados de LVGL que se envían desde dispositivos de entrada físicos a las pantallas de la interfaz.

```c
typedef struct {
    lv_indev_t       *indev;          // Source input device handle
    uint32_t          btn_id;         // Button / switch identifier
    lv_indev_type_t   type;           // LV_INDEV_TYPE_BUTTON / ENCODER / …
    control_family_t  family_id;      // Device family (switch, encoder, potentiometer…)
    int32_t           steps;          // Encoder delta (positive = CW)
    uint32_t          press_duration; // Duration button was held (milliseconds)
} control_event_t;
```

Esta estructura se utiliza en todo el sistema allí donde el estado de entrada física debe reenviarse a las pantallas de LVGL. Consulte [UI_Framework_&_Screens](UI_Framework_and_Screens.md) para ver cómo las pantallas consumen estos eventos.

---

### 3.3 `control_types.c` — Registro de eventos de LVGL

**Ruta:** `boards/esp32s3_zx3d50ce02s_usrc_4832/components/bsp/control_types.c`

Registra en LVGL los eventos personalizados específicos de la placa y los expone como constantes globales `lv_event_code_t`.

| Variable global | Descripción |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Se genera cuando un interruptor/botón físico pasa al estado pulsado. |
| `LV_EVENT_SWITCH_RELEASED` | Se genera cuando se suelta un interruptor/botón físico. |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Se genera cuando cambia el valor de un potenciómetro analógico. |

**`control_events_init(void)`** debe llamarse **después** de `lv_init()` (se invoca al final de `board_init()`). Llama a `lv_event_register_id()` una vez por evento y almacena el ID dinámico devuelto.

> **Importante:** Los tres IDs se inicializan a `LV_EVENT_ALL` al arrancar. Leerlos antes de que se ejecute `control_events_init()` produce resultados incorrectos.

---

## 4. Secuencia de inicialización

```mermaid
sequenceDiagram
    participant App as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant AM as activity_manager
    participant BL as disp_backlight
    participant ST as disp_st7796_i80
    participant TC as bus_i2c + touch_ft5x06
    participant LV as LVGL
    participant CE as control_events_init()

    App->>BI: board_init()
    BI->>AM: activity_manager_init()
    AM-->>BI: ESP_OK

    BI->>BL: backlight_configure() → backlight_set(0)
    BL-->>BI: ESP_OK

    BI->>ST: disp_st7796_i80_configure(config, i80_flush_ready_cb)
    ST-->>BI: panel_handle listo

    BI->>TC: bus_i2c_init()
    TC-->>BI: OK
    BI->>TC: touch_ft5x06_configure()
    TC-->>BI: ESP_OK

    BI->>LV: lv_init()
    BI->>LV: lv_display_create(480, 320)
    BI->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    BI->>LV: lv_display_set_buffers() + set_flush_cb()
    BI->>LV: esp_timer_start_periodic(lvgl_tick)
    BI->>LV: lv_indev_create(LV_INDEV_TYPE_POINTER)

    BI->>CE: control_events_init()
    CE-->>BI: IDs de eventos personalizados asignados

    BI-->>App: ESP_OK
```

El fallo en cualquier paso devuelve el error de inmediato — los pasos siguientes no se intentan, lo que evita un estado de hardware parcial.

---

## 5. Subsistema de pantalla

```mermaid
graph LR
    LVGL_CB["lvgl_flush_cb()"] -->|"instantánea opcional\nescritura por fragmentos"| SNAP["g_snapshot\n(E/S de archivos)"]
    LVGL_CB -->|"intercambio de bytes RGB565\n(DISPLAY_SWAP_COLOR_FLAG)"| SWAP["lv_draw_sw_rgb565_swap()"]
    LVGL_CB -->|"esp_lcd_panel_draw_bitmap()"| PANEL["Panel ST7796 i80"]
    PANEL -->|"ISR de finalización de DMA"| ISR["i80_flush_ready_cb()"]
    ISR -->|"lv_display_flush_ready()"| LVGL_CB
```

### Constantes de configuración clave (de `board_config.h`)

| Constante | Función |
|---|---|
| `DISPLAY_WIDTH_PX` / `DISPLAY_HEIGHT_PX` | Resolución lógica que se pasa a `lv_display_create` |
| `DISP_BUF_SIZE_BYTES` | Tamaño de asignación del búfer DMA por búfer |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `1` → asignar `buf2` para el doble búfer |
| `DISPLAY_SWAP_COLOR_FLAG` | `1` → aplicar el intercambio de bytes RGB565 in situ antes de enviarlo al panel |
| `LVGL_TICK_PERIOD_MS` | Periodo del temporizador de tick (milisegundos) |

### Compatibilidad con instantáneas

Cuando se compila con `ESP3D_SNAPSHOT_FEATURE`, `lvgl_flush_cb` intercepta cada volcado y envía los datos de píxeles a un archivo abierto (`g_snapshot.file`) en fragmentos de 120 bytes. La instantánea se marca como completa cuando `captured_pixels >= expected_pixels`. Los errores de escritura establecen `g_snapshot.error = true` y abortan la captura.

> El límite de 120 bytes por fragmento es deliberadamente pequeño para permanecer dentro de los márgenes seguros de pila y montón en el ESP32-S3. Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener orientación sobre la fragmentación.

---

## 6. Subsistema táctil

```mermaid
graph TD
    TCB["touch_read_cb()\n[temporizador LVGL, 10 ms]"]
    FT["touch_ft5x06_read()"]
    ACT["activity_process_event()"]
    LV_DATA["lv_indev_data_t\n→ LVGL"]

    TCB --> FT
    FT -->|"touch_ft5x06_data_t"| TCB
    TCB --> ACT
    ACT --> WAKE{¿Primer toque\ndel ciclo de despertar?}
    WAKE -->|"Sí → suprimir"| LV_DATA
    WAKE -->|"No → reenviar coordenadas"| LV_DATA
```

### Lógica de supresión del despertar

El callback táctil mantiene dos indicadores `static bool`:

| Indicador | Propósito |
|---|---|
| `last_pressed_state` | Rastrea si hubo un dedo apoyado en la consulta anterior |
| `touch_consumed_for_wakeup` | Se establece cuando el primer pulso de un nuevo ciclo de despertar es consumido por `activity_process_event()` |

Un evento táctil que despierta la pantalla **no** se reenvía a LVGL — solo se envía una pulsación mantenida continua posterior o una nueva pulsación tras el levantamiento del dedo. Esto evita la activación accidental de la interfaz cuando el usuario simplemente despierta la pantalla.

### Toque en la aplicación de fábrica

La aplicación de fábrica utiliza su propio par ligero `touch_init()` / `touch_read()` (`Factory/main/touch.c`), que mapea de forma lineal las coordenadas sin procesar del FT5x06 a las dimensiones de la pantalla, sin la lógica de despertar:

```c
pt.x = raw_x * SCREEN_WIDTH  / touch_ft5x06_get_x_max();
pt.y = raw_y * SCREEN_HEIGHT / touch_ft5x06_get_y_max();
```

---

## 7. Integración con LVGL

```mermaid
graph TB
    subgraph Core1["FreeRTOS Core 1 - Tarea LVGL"]
        TICK["esp_timer ISR\nincrease_lvgl_tick()"]
        FLUSH["lv_display flush\nlvgl_flush_cb()"]
        INPUT["lv_indev poll 10ms\ntouch_read_cb()"]
        LOCK["_lock_t lvgl_api_lock"]
    end

    TICK -->|"lv_tick_inc()"| LV["motor LVGL"]
    FLUSH --> LV
    INPUT --> LV
    LOCK -.->|"guards all lv_* calls\nfrom main app"| LV
```

### Estrategia de búferes

| Modo | Condición | Descripción |
|---|---|---|
| **Búfer único** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 0` | Un búfer DMA; LVGL espera a que se complete el vaciado antes de renderizar el siguiente fotograma |
| **Doble búfer** | `DISPLAY_USE_DOUBLE_BUFFER_FLAG = 1` | Dos búferes DMA; LVGL puede renderizar en `buf2` mientras `buf1` se está transfiriendo |

Ambos búferes se asignan desde el montículo `MALLOC_CAP_DMA`. Si la asignación falla, se devuelve `ESP_ERR_NO_MEM` de inmediato y se aborta `board_init`.

### Seguridad de hilos de LVGL

Todo el código externo a la tarea de LVGL que llame a las API `lv_*` debe adquirir primero `lvgl_api_lock`. La tarea principal de la interfaz (`tft_ui_task`) mantiene este bloqueo alrededor de cada llamada a `lv_timer_handler()`. Consulte [UI_Framework_&_Screens](UI_Framework_and_Screens.md) para conocer la arquitectura de tareas.

> ⚠️ **LVGL se ejecuta exclusivamente en el núcleo 1.** No llame nunca a las funciones `lv_*` desde tareas del núcleo 0 sin adquirir antes el bloqueo.

---

## 8. Sistema de eventos de control

El BSP registra tres eventos personalizados de LVGL para periféricos físicos que no tienen un tipo de entrada nativo de LVGL:

```mermaid
graph LR
    subgraph Physical["Entradas físicas"]
        SW["Interruptor de palanca"]
        POT["Potenciómetro (ADC)"]
    end
    subgraph Events["Eventos personalizados de LVGL"]
        EVT_SP["LV_EVENT_SWITCH_PRESSED"]
        EVT_SR["LV_EVENT_SWITCH_RELEASED"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED"]
    end
    subgraph Payload["carga útil de control_event_t"]
        CE["family_id · btn_id\nsteps · press_duration"]
    end

    SW -->|"callback del controlador BSP"| EVT_SP
    SW -->|"callback del controlador BSP"| EVT_SR
    POT -->|"callback del controlador BSP"| EVT_POT
    EVT_SP --> CE
    EVT_SR --> CE
    EVT_POT --> CE
```

`control_event_t.family_id` (tipo `control_family_t`) permite que las pantallas de la interfaz enruten los eventos al manejador correcto sin inspeccionar el puntero `indev` sin procesar. Las pantallas de CNC —jog, estado, sondeo— se suscriben a estos eventos para reaccionar a los controles físicos sin sondeo. Consulte [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

> **Nota sobre el potenciómetro:** `LV_EVENT_POTENTIOMETER_CHANGED` está registrado por este BSP independientemente de que el hardware esté poblado o no. La lectura real del ADC y el envío del evento dependen de hooks de controlador específicos de la placa, opcionales.

---

## 9. Aplicación de fábrica

La aplicación de fábrica acompañante se encuentra en `boards/esp32s3_zx3d50ce02s_usrc_4832/Factory/` y es un **proyecto ESP-IDF independiente**: no se enlaza con el firmware principal. Proporciona validación de hardware en el primer arranque y funciones de actualización del firmware.

```mermaid
graph TD
    FM["app_main() - Fábrica"]

    subgraph Display["Pantalla (ST7796 i80 - directo, sin LVGL)"]
        GFX["gfx.c\ngfx_init · gfx_flush\ngfx_draw_char · gfx_draw_string\ngfx_snapshot_begin/end"]
        ST_I80["st7796_i80.c\nst7796_i80_flush_ready_cb\n(ISR semaphore)"]
        GFX --> ST_I80
    end

    subgraph Input["Periféricos de entrada"]
        TCH["touch.c - FT5x06 (I²C, coordenadas lineales)"]
        BTN["buttons.c - 3× GPIO activo-BAJO"]
        ENC["encoder.c - PCNT cuadratura"]
        BUZ["buzzer.c - pitido GPIO"]
    end

    subgraph Storage["Almacenamiento"]
        SD["sdcard.c - montaje / desmontaje SPI"]
    end

    subgraph Actions["Acciones del menú"]
        BOOT["action_boot_partition\n→ seleccionar el slot OTA"]
        UPD["action_sd_update\n→ grabar el firmware desde SD"]
        RES["action_sd_update_res\n→ grabar ui_resources desde SD"]
        SNAP["snapshot_take\n→ capturar la pantalla en SD"]
    end

    subgraph Tools["Herramientas de Python en el host"]
        FA["flash_all.py"]
        FF["flash_factory.py"]
        GF["generate_font/generate_font.py"]
        RP["raw2png/snap2png.py"]
    end

    FM --> Display
    FM --> Input
    FM --> Storage
    FM --> Actions
```

### Diseño del ISR de la pantalla de fábrica

La ruta de volcado de la pantalla de fábrica utiliza un semáforo binario en lugar de la cadena de callbacks de LVGL. `st7796_i80_flush_ready_cb` es `IRAM_ATTR` y cede el control a una tarea de mayor prioridad si se ha desbloqueado alguna:

```c
static void IRAM_ATTR st7796_i80_flush_ready_cb(void)
{
    BaseType_t xHigherPriorityTaskWoken = pdFALSE;
    xSemaphoreGiveFromISR(s_flush_done_sem, &xHigherPriorityTaskWoken);
    portYIELD_FROM_ISR(xHigherPriorityTaskWoken);
}
```

Esto es más sencillo que la ruta de LVGL porque la aplicación de fábrica no tiene un planificador de tareas de LVGL con el que coordinarse.

### Notas de hardware de entrada

| Peripheral | Protección de inicialización |
|---|---|
| Botones | `pin_mask == 0` → omitir la configuración de GPIO (ningún pin definido como `GPIO_NUM_NC`) |
| Codificador | `!GPIO_IS_VALID_GPIO(ENCODER_A_PIN \|\| ENCODER_B_PIN)` → omitir la configuración de PCNT |
| Zumbador | `!GPIO_IS_VALID_GPIO(BUZZER_PIN)` → omitir la configuración de GPIO |

El codificador utiliza el controlador PCNT (Pulse Counter) de ESP-IDF en modo de cuadratura con un filtro de glitches de 1000 ns, coincidiendo con la configuración del firmware principal.

---

## 10. Sistema de compilación y variantes

```mermaid
graph TD
    BM["build_scripts/build_one.py\nmain()"] --> CV["common.py\ncheck_variant()"]
    BM --> BV["common.py\nbuild_variant()"]
    BV -->|"argumentos de cmake de"| VA["variants.py\nmake_variant_args(*on_flags)"]
    BV -->|"genera"| RES["partición ui_resources"]
    BV -->|"ejecuta"| CMAKE["idf.py cmake build"]
    BV -->|"empaqueta"| KIT["ui_resources_kit/"]
    BV -->|"produce"| FMAP["mapa de memoria flash JSON + artefactos"]
```

### Scripts de compilación

| Archivo | Función principal | Descripción |
|---|---|---|
| `build_scripts/build_one.py` | `main()` | Punto de entrada de la CLI; analiza la opción `--clean` y delega en `build_variant()` |
| `build_scripts/common.py` | `build_variant()` | Orquesta todo el pipeline: clean → generación de recursos → cmake → informe de tamaño → empaquetado de artefactos |
| `build_scripts/common.py` | `check_variant()` | Valida el nombre de variante solicitado frente a las variantes conocidas |
| `build_scripts/variants.py` | `make_variant_args()` | Parte de `DEFAULT_OFF_CMAKE_ARGS` (todas las funcionalidades desactivadas) y activa solo las opciones pasadas como argumentos |

### Patrón de variante

```python
# variants.py — shared pattern across all boards
def make_variant_args(*on_flags):
    args = DEFAULT_OFF_CMAKE_ARGS.copy()   # baseline: all features disabled
    for flag in on_flags:
        args.extend(["-D", flag])           # selectively enable per-variant
    return args
```

Cada variante con nombre corresponde a una combinación específica de marcas `CMAKE_OPTION` (tipo de transporte, funciones de la interfaz, destino de firmware CNC). Los resultados de compilación se generan en un subdirectorio `build/<variant_name>/` por variante. Consulte [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) para ver la lista completa de variantes.

---

## 11. Dependencias

```mermaid
graph TD
    BSP["esp32s3_zx3d50ce02s_usrc_4832_bsp"]

    BSP --> ST7796_I80["hardware/drivers_video_i80/disp_st7796_i80\ninicialización del panel · draw_bitmap · notify_flush_ready"]
    BSP --> FT5X06["hardware/common/drivers/touch_ft5x06\ntouch_ft5x06_configure · touch_ft5x06_read"]
    BSP --> I2C["hardware/common/drivers/bus_i2c\nbus_i2c_init"]
    BSP --> BL["hardware/common/drivers/disp_backlight\nbacklight_configure · backlight_set"]
    BSP --> ACT_MGR["components/esp3d_activity_manager\nactivity_manager_init · activity_process_event"]
    BSP --> SNAP_H["main/display/esp3d_snapshot.h\ng_snapshot (extern, opcional)"]
    BSP --> LOG["components/esp3d_log\nesp3d_log · esp3d_log_e"]
    BSP --> LVGL["Biblioteca LVGL\nlv_init · lv_display_create · lv_indev_*"]
    BSP --> ESP_IDF["ESP-IDF\nesp_timer · esp_lcd · driver/gpio · heap_caps"]
```

### Detalle de las dependencias de controladores periféricos

| Controlador | Utilizado por | Propósito |
|---|---|---|
| `disp_st7796_i80` | `board_init`, `init_lvgl` | Configuración del panel I80 y obtención de `esp_lcd_panel_handle_t` |
| `touch_ft5x06` | `init_touch_controller`, `touch_read_cb` | Lectura táctil capacitiva por I²C |
| `bus_i2c` | `init_touch_controller` | Inicialización del bus I²C compartido |
| `disp_backlight` | `board_init` | Retroiluminación controlada por PWM (condicionada por `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `activity_manager` | `board_init`, `touch_read_cb` | Procesamiento de eventos de tiempo de espera de la pantalla y de despertar |

Consulte [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) para obtener la documentación completa de la API de los controladores.

---

## 12. Módulos relacionados

| Módulo | Relación |
|---|---|
| [Board_Support_Packages](Board_Support_Packages.md) | Colección principal; define el patrón BSP común que comparten todas las placas |
| [Hardware_Peripheral_Drivers](Hardware_Peripheral_Drivers.md) | Proporciona todos los controladores de hardware de bajo nivel que utiliza este BSP |
| [UI_Framework_&_Screens](UI_Framework_and_Screens.md) | Consume `get_lvgl_display()`, `get_lvgl_lock()`, `get_touch_indev()` y los eventos personalizados de LVGL |
| [Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md) | `esp3d_log`, `ESP3DX::begin()`, que llama a `board_init()`, componente activity manager |
| [esp32s3_hmi43v3_bsp](esp32s3_hmi43v3_bsp.md) | Hermano arquitectónico más cercano: también utiliza ST7796 sobre i80 con el mismo patrón de ISR `i80_flush_ready_cb` |
| [esp32s3_zx3d50ce02s_usrc_4832_factory_app](esp32s3_zx3d50ce02s_usrc_4832_factory_app.md) | Aplicación de fábrica independiente complementaria para esta placa |
| [esp32s3_zx3d50ce02s_usrc_4832_build_scripts](esp32s3_zx3d50ce02s_usrc_4832_build_scripts.md) | Automatización de la compilación para todas las variantes de firmware de esta placa |

---

## a14: `lv_conf.h` para LVGL 9.6

`components/bsp/lv_conf.h` se regeneró a partir de la plantilla de LVGL 9.6.0 (`Configuration file for v9.6.0`), y los archivos sdkconfig establecen `CONFIG_LV_CONF_SKIP=n`, por lo que este archivo se utiliza realmente (consulte [Board_Support_Packages.md](Board_Support_Packages.md)). Se conservan los valores del proyecto (`LV_MEM_SIZE` 48 KB, posiciones de los monitores); `LV_USE_COLOR_FILTER` vale 0 (no se utilizan filtros de color: la respuesta al pulsar es un estilo local más oscuro, consulte [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` ya no se establece en el archivo: LVGL toma `CONFIG_LV_COLOR_DEPTH`, o 16 de forma predeterminada.
