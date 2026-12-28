---
title: "Paquete de soporte de placa (BSP) ESP32-S3 HMI43V3"
---

# Paquete de soporte de placa (BSP) ESP32-S3 HMI43V3

El módulo `esp32s3_hmi43v3_bsp` es el paquete de soporte de placa para la **ESP32-S3 HMI43V3** — una placa de pantalla táctil capacitiva de 4,3 pulgadas construida en torno a un SoC ESP32-S3. Inicializa todos los subsistemas de hardware (pantalla, táctil, expansor de E/S, LVGL) y expone una interfaz BSP uniforme que consume el firmware principal. Dado que todo el acceso al hardware está encapsulado aquí, el resto del firmware de la aplicación es independiente de la placa.

---

## Tabla de contenidos

1. [Descripción general del módulo](#1-descripción-general-del-módulo)
2. [Topología de hardware](#2-topología-de-hardware)
3. [Arquitectura de software](#3-arquitectura-de-software)
4. [Secuencia de inicialización](#4-secuencia-de-inicialización)
5. [Referencia de componentes](#5-referencia-de-componentes)
   - 5.1 [board\_init.c](#51-board_initc)
   - 5.2 [control\_event.h](#52-control_eventh)
   - 5.3 [control\_types.c](#53-control_typesc)
6. [Integración de LVGL](#6-integración-con-lvgl)
7. [Canal de pantalla](#7-canal-de-visualización)
8. [Canal táctil](#8-canal-de-datos-táctil)
9. [Sistema de eventos de control](#9-sistema-de-eventos-de-control)
10. [Función de instantánea](#10-función-de-instantánea)
11. [Sistema de compilación](#11-sistema-de-compilación)
12. [Aplicación de fábrica](#12-aplicación-de-fábrica)
13. [Dependencias](#13-dependencias)
14. [Constantes de configuración (referencia rápida)](#14-constantes-de-configuración-referencia-rápida)

---

## 1. Descripción general del módulo

| Propiedad | Valor |
|---|---|
| **Identificador de placa** | `esp32s3_hmi43v3` |
| **SoC** | ESP32-S3 |
| **Controlador de pantalla** | RM68120 (4.3 ″, bus paralelo Intel 8080 / I80) |
| **Controlador táctil** | FT5x06 capacitivo (I²C) |
| **Expansor de E/S** | TCA9554 (I²C, bus compartido con el táctil) |
| **Bus I²C compartido** | Habilitación de la retroiluminación + reinicio del táctil encaminados a través del TCA9554 |
| **Formato de color** | RGB 565 |
| **Modo de renderizado de LVGL** | Parcial, búfer DMA único o doble |
| **Sondeo del indev táctil** | 10 ms |
| **Periodo de tick de LVGL** | `LVGL_TICK_PERIOD_MS` (en `tasks_def.h`) |

### Ubicación en el árbol de módulos

```
esp32s3_hmi43v3_bsp           ← this BSP (current module)
boards/esp32s3_hmi43v3/
  components/bsp/
    board_init.c              ← hardware initialisation & LVGL wiring
    control_event.h           ← control_event_t struct
    control_types.c           ← custom LVGL event registration
  build_scripts/              → esp32s3_hmi43v3_build
  Factory/                    → esp32s3_hmi43v3_factory_app
```

---

## 2. Topología de hardware

```mermaid
graph TD
    subgraph SoC ESP32-S3
        I80["Intel 8080 (I80)\nBus paralelo"]
        I2C["Bus I²C\n(compartido)"]
        DMA["Motor DMA"]
        TIMER["esp_timer\n(tick de LVGL)"]
        CPU["Núcleos de CPU"]
    end

    subgraph Subsistema de pantalla
        RM68120["RM68120\nControlador de pantalla\nPanel TFT de 4.3 ″"]
    end

    subgraph Subsistema táctil
        FT5x06["FT5x06\nControlador táctil\ncapacitivo"]
    end

    subgraph Expansor de E/S
        TCA9554["TCA9554\nExpansor GPIO de 8 bits\n(Retroiluminación + reinicio táctil)"]
    end

    I80 -->|"datos paralelos de 16 bits\n+ señales de control"| RM68120
    DMA -->|"datos de píxeles"| I80
    I2C -->|"comando/estado"| TCA9554
    I2C -->|"coordenadas táctiles"| FT5x06
    TCA9554 -->|"GPIO: BL_EN"| RM68120
    TCA9554 -->|"GPIO: RST"| FT5x06
    TIMER -->|"lv_tick_inc()"| CPU
    CPU -->|"lv_task_handler()"| DMA
```

> **Restricción clave**: el expansor de E/S TCA9554 **debe inicializarse antes** que la pantalla RM68120 y el controlador táctil FT5x06, porque las señales de habilitación de la retroiluminación y de reinicio del táctil pasan por él.

---

## 3. Arquitectura de software

```mermaid
graph TD
    subgraph "Capa de aplicación"
        APP["main/main.cpp\n(app_main)"]
        LVGL_SYS["esp3d_lvgl.cpp\n(gestor de tareas de LVGL)"]
        UI["UIManager\n(esp3d_ui.cpp)"]
    end

    subgraph "Capa BSP  -  esp32s3_hmi43v3_bsp"
        BOARD_INIT["board_init()\nboard_init.c"]
        INIT_IO["init_io_expander()"]
        INIT_DISP["disp_rm68120_configure()"]
        INIT_TOUCH["init_touch_controller()"]
        INIT_LVGL["init_lvgl()"]
        CTRL_EVT["control_events_init()\ncontrol_types.c"]
        FLUSH_CB["lvgl_flush_cb()"]
        I80_CB["i80_flush_ready_cb()  [ISR]"]
        TOUCH_CB["touch_read_cb()"]
        TICK_CB["increase_lvgl_tick()"]
        EVT_STRUCT["control_event_t\ncontrol_event.h"]
    end

    subgraph "Capa de controladores de hardware"
        RM68120_DRV["disp_rm68120\n(display_drivers_i80)"]
        FT5X06_DRV["touch_ft5x06\n(touch_drivers)"]
        TCA9554_DRV["io_tca9554\n(controladores de expandidores de E/S)"]
        BUS_I2C_DRV["bus_i2c\n(controladores de bus de comunicación)"]
    end

    subgraph "Pila de LVGL"
        LV_DISPLAY["lv_display_t"]
        LV_INDEV["lv_indev_t"]
        LV_TICK["lv_tick_inc()"]
        LV_EVENTS["lv_event_register_id()"]
    end

    subgraph "Transversal"
        ACTIVITY["activity_manager\n(activity_manager)"]
        LOG["esp3d_log\n(sistema de registro)"]
        SNAPSHOT["esp3d_snapshot\n(opcional)"]
    end

    APP --> BOARD_INIT
    BOARD_INIT --> INIT_IO
    BOARD_INIT --> INIT_DISP
    BOARD_INIT --> INIT_TOUCH
    BOARD_INIT --> INIT_LVGL
    BOARD_INIT --> CTRL_EVT

    INIT_IO --> BUS_I2C_DRV
    INIT_IO --> TCA9554_DRV
    INIT_DISP --> RM68120_DRV
    INIT_TOUCH --> FT5X06_DRV

    INIT_LVGL --> LV_DISPLAY
    INIT_LVGL --> LV_INDEV
    INIT_LVGL --> TICK_CB
    TICK_CB --> LV_TICK
    FLUSH_CB --> RM68120_DRV
    I80_CB --> LV_DISPLAY
    TOUCH_CB --> FT5X06_DRV
    TOUCH_CB --> ACTIVITY

    CTRL_EVT --> LV_EVENTS
    CTRL_EVT --> EVT_STRUCT

    LVGL_SYS --> LV_DISPLAY
    UI --> LV_DISPLAY
    UI --> LV_INDEV

    FLUSH_CB -.->|"opcional"| SNAPSHOT
    LOG -.-> BOARD_INIT
```

---

## 4. Secuencia de inicialización

`board_init()` impone un orden estricto. Cada paso es un requisito previo para el siguiente:

```mermaid
sequenceDiagram
    participant APP as app_main
    participant BSP as board_init()
    participant ACT as activity_manager
    participant IO as init_io_expander()
    participant I2C as bus_i2c
    participant TCA as io_tca9554
    participant DISP as disp_rm68120_configure()
    participant TOUCH as init_touch_controller()
    participant FT5 as touch_ft5x06
    participant LVGL as init_lvgl()
    participant LV as Pila LVGL

    APP->>BSP: board_init()
    BSP->>ACT: activity_manager_init()
    ACT-->>BSP: ESP_OK

    BSP->>IO: init_io_expander()
    IO->>I2C: bus_i2c_init(port, SDA, SCL, freq)
    I2C-->>IO: ESP_OK
    IO->>TCA: io_tca9554_configure(&default_config)
    Note over TCA: Establece la salida BL_EN en HIGH,<br/>la salida RST del táctil en HIGH
    TCA-->>IO: ESP_OK
    IO-->>BSP: ESP_OK

    BSP->>DISP: disp_rm68120_configure(&config, i80_flush_ready_cb)
    Note over DISP: Crea el bus I80,<br/>E/S del panel, panel RM68120,<br/>envía la secuencia de inicialización
    DISP-->>BSP: ESP_OK (panel_handle almacenado internamente)

    BSP->>TOUCH: init_touch_controller()
    TOUCH->>FT5: touch_ft5x06_configure(&default_config)
    Note over FT5: Detecta la dirección I²C,<br/>aplica la configuración de intercambio/inversión
    FT5-->>TOUCH: ESP_OK
    TOUCH-->>BSP: ESP_OK

    BSP->>LVGL: init_lvgl()
    LVGL->>LV: lv_init()
    LVGL->>LV: lv_display_create(W, H)
    LVGL->>LV: heap_caps_malloc(DMA) → buf1 [, buf2]
    LVGL->>LV: lv_display_set_buffers()
    LVGL->>LV: lv_display_set_flush_cb(lvgl_flush_cb)
    LVGL->>LV: esp_timer_create / start_periodic → increase_lvgl_tick
    LVGL->>LV: lv_indev_create() + set_read_cb(touch_read_cb)
    LV-->>LVGL: OK
    LVGL-->>BSP: ESP_OK

    BSP->>BSP: control_events_init()
    Note over BSP: Registra IDs de eventos personalizados de LVGL
    BSP-->>APP: ESP_OK
```

---

## 5. Referencia de componentes

### 5.1 `board_init.c`

Archivo principal: `boards/esp32s3_hmi43v3/components/bsp/board_init.c`

#### API pública

| Símbolo | Firma | Descripción |
|---|---|---|
| `board_init` | `esp_err_t board_init(void)` | Inicialización de la placa de nivel superior. Devuelve `ESP_OK` en caso de éxito; cualquier fallo de un subpaso se propaga de inmediato (fallo rápido). |
| `board_get_name` | `const char *board_get_name(void)` | Devuelve `BOARD_NAME_STR` (constante de tiempo de compilación definida en `board_config.h`). |
| `board_get_version` | `const char *board_get_version(void)` | Devuelve `BOARD_VERSION_STR`. |
| `get_lvgl_display` | `lv_display_t *get_lvgl_display(void)` | Accesor para el identificador de la pantalla LVGL (utilizado por `ESP3DXUi`). Devuelve `NULL` cuando `ESP3D_DISPLAY_FEATURE` está deshabilitado. |
| `get_lvgl_lock` | `_lock_t *get_lvgl_lock(void)` | Accesor para el mutex de la API de LVGL (utilizado por `ESP3DXUi`). Devuelve `NULL` cuando la pantalla está deshabilitada. |
| `get_touch_indev` | `lv_indev_t *get_touch_indev(void)` | Accesor para el identificador del dispositivo de entrada táctil (protegido por `ESP3D_TOUCH_FEATURE`). |

#### Funciones privadas / estáticas

| Símbolo | Descripción |
|---|---|
| `i80_flush_ready_cb` | Registrado como callback de ISR de finalización de DMA con el controlador RM68120. Llama a `lv_display_flush_ready()` para desbloquear el renderizado de LVGL. Se ejecuta en el contexto del ISR. |
| `lvgl_flush_cb` | Callback de volcado de LVGL. Opcionalmente escribe los píxeles en el archivo de instantánea (`ESP3D_SNAPSHOT_FEATURE`), opcionalmente intercambia los bytes del búfer RGB565 (`DISPLAY_SWAP_COLOR_FLAG`) y después llama a `esp_lcd_panel_draw_bitmap()`. |
| `touch_read_cb` | Callback de lectura del dispositivo de entrada de LVGL (periodo de 10 ms). Lee `touch_ft5x06_data_t`, implementa la supresión de despertar (el primer toque despierta la pantalla, pero no se reenvía a LVGL) y llama a `activity_process_event()`. |
| `increase_lvgl_tick` | Callback periódico de `esp_timer`. Llama a `lv_tick_inc(LVGL_TICK_PERIOD_MS)` para avanzar el reloj interno de LVGL. |
| `init_io_expander` | Inicializa el bus I²C compartido mediante `bus_i2c_init()` y después configura el TCA9554. Debe ser la primera llamada relacionada con la pantalla. |
| `init_touch_controller` | Inicializa el FT5x06 a través del bus I²C compartido (ya activado por `init_io_expander`). |
| `init_lvgl` | Reserva los búferes de píxeles DMA, crea la pantalla de LVGL y el indev táctil, e inicia el temporizador de tick periódico. |

#### Variables de estado clave de ámbito de archivo

| Variable | Tipo | Propósito |
|---|---|---|
| `lvgl_api_lock` | `_lock_t` | Exclusión mutua para todas las llamadas a la API `lv_*` originadas fuera de la tarea de LVGL |
| `lvgl_display` | `lv_display_t *` | Objeto de pantalla de LVGL que envuelve el panel RM68120 |
| `lvgl_buf1` / `lvgl_buf2` | `lv_color16_t *` | Búferes de píxeles compatibles con DMA (reservados con `MALLOC_CAP_DMA`) |
| `lvgl_tick_timer` | `esp_timer_handle_t` | Temporizador periódico de alta resolución que controla `lv_tick_inc()` |
| `touch_indev` | `lv_indev_t *` | Dispositivo de entrada de puntero de LVGL respaldado por el FT5x06 |

---

### 5.2 `control_event.h`

Archivo: `boards/esp32s3_hmi43v3/components/bsp/control_event.h`

Define la carga útil de evento unificada que transporta cada entrada de control (táctil, codificador, interruptor, potenciómetro) cuando se envía como un evento personalizado de LVGL.

```c
typedef struct {
    lv_indev_t        *indev;           // originating LVGL input device
    uint32_t           btn_id;          // button / control identifier
    lv_indev_type_t    type;            // LVGL indev type (pointer, encoder, …)
    control_family_t   family_id;       // logical grouping (switch, encoder, …)
    int32_t            steps;           // signed encoder step count
    uint32_t           press_duration;  // hold duration in milliseconds
} control_event_t;
```

Esta estructura se pasa como `event_data` en las llamadas a `lv_event_send()` a lo largo de toda la capa de la interfaz de usuario. Las pantallas de la UI la recuperan con:

```c
control_event_t *evt = (control_event_t *)lv_event_get_param(e);
```

Consulte [`pibot_pendant_v1_0_bsp.md`](pibot_pendant_v1_0_bsp.md) para ver el diseño completo de la familia de mandos: el BSP del mando CNC utiliza el mismo patrón `control_event_t` con tipos de entrada física adicionales (codificador, potenciómetro, interruptores).

---

### 5.3 `control_types.c`

Archivo: `boards/esp32s3_hmi43v3/components/bsp/control_types.c`

Registra tres IDs de evento personalizados de LVGL después de que se haya ejecutado `lv_init()`:

| Variable global | Evento registrado |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | Se pulsó un interruptor físico |
| `LV_EVENT_SWITCH_RELEASED` | Se soltó un interruptor físico |
| `LV_EVENT_POTENTIOMETER_CHANGED` | Cambió el valor del potenciómetro |

```c
void control_events_init(void);   // called by board_init() after init_lvgl()
```

Las tres variables se inicializan a `LV_EVENT_ALL` en tiempo de compilación y reciben identificadores únicos mediante `lv_event_register_id()` en tiempo de ejecución.

> **Regla de subprocesos de LVGL**: `control_events_init()` debe llamarse desde la tarea de LVGL (Core 1) estrictamente después de `lv_init()` y antes de que ninguna pantalla de la interfaz se suscriba a estos eventos.

---

## 6. Integración con LVGL

```mermaid
graph LR
    subgraph "LVGL Task  (Núcleo 1)"
        TH["lv_task_handler()"]
        RENDER["Motor de renderizado\n(lv_draw_sw)"]
        FLUSH["lvgl_flush_cb()"]
        INDEV["touch_read_cb()\n(temporizador de 10 ms)"]
    end

    subgraph "Contexto de ISR / temporizador"
        TICK["increase_lvgl_tick()\n(esp_timer periódico)"]
        I80ISR["i80_flush_ready_cb()\n(ISR de DMA I80 completado)"]
    end

    subgraph "Hardware"
        DMA_BUF["Búferes DMA\nbuf1 [+ buf2]"]
        PANEL["RM68120\npanel_draw_bitmap()"]
        TOUCH_HW["FT5x06\ntouch_ft5x06_read()"]
    end

    TH --> RENDER
    RENDER --> DMA_BUF
    DMA_BUF --> FLUSH
    FLUSH --> PANEL
    PANEL -->|"ISR de fin de DMA"| I80ISR
    I80ISR -->|"lv_display_flush_ready()"| TH
    TICK -->|"lv_tick_inc()"| TH
    INDEV --> TOUCH_HW
    INDEV --> TH
```

**Modo de doble búfer** (`DISPLAY_USE_DOUBLE_BUFFER_FLAG`): cuando está activado, se asigna un segundo búfer DMA para que LVGL pueda preparar el siguiente fotograma mientras el anterior se está transfiriendo por el bus I80, lo que elimina la pausa del volcado.

**Intercambio de bytes de color** (`DISPLAY_SWAP_COLOR_FLAG`): algunas variantes del panel RM68120 esperan los bytes RGB565 en orden intercambiado. Cuando el indicador está activado, se llama a `lv_draw_sw_rgb565_swap()` dentro de `lvgl_flush_cb()` antes de `esp_lcd_panel_draw_bitmap()`. Esto se aplica por software y tiene un coste de CPU pequeño proporcional al tamaño del rectángulo sucio.

**Precisión del tick**: `increase_lvgl_tick` se activa mediante `esp_timer` (temporizador de hardware, no el tick de FreeRTOS), lo que proporciona una precisión submilisegundo para las temporizaciones de animación de LVGL con independencia de la frecuencia de tick de FreeRTOS.

---

## 7. Canal de visualización

```mermaid
flowchart LR
    A["LVGL renderiza\npíxeles → buf1"] --> B{¿Instantánea\nen curso?}
    B -->|"sí (ESP3D_SNAPSHOT_FEATURE)"| C["Escribir los mosaicos en\ng_snapshot.file\nen bloques de 120 bytes"]
    B -->|"no"| D{¿Intercambiar color?}
    C --> D
    D -->|"sí (DISPLAY_SWAP_COLOR_FLAG)"| E["lv_draw_sw_rgb565_swap()"]
    D -->|"no"| F["esp_lcd_panel_draw_bitmap()"]
    E --> F
    F -->|"I80 paralelo\nbus de 16 bits"| G["RM68120\nControlador de pantalla"]
    G -->|"ISR de finalización de DMA"| H["i80_flush_ready_cb()"]
    H -->|"lv_display_flush_ready()"| I["LVGL desbloquea\nel siguiente fotograma"]
```

El controlador RM68120 (`display_drivers_i80` → `disp_rm68120`) se encarga de:
- La creación del bus I80 con `esp_lcd_new_i80_bus()`
- El manejador de E/S del panel con `esp_lcd_new_panel_io_i80()`
- La secuencia de inicialización del panel: SLEEP OUT → MADCTL → COLMOD → DISPLAY ON
- La ISR interna `disp_rm68120_notify_flush_ready`, que invoca el `i80_flush_ready_cb` proporcionado por el BSP

Consulte [`display_drivers_i80.md`](display_drivers_i80.md) para obtener la referencia completa del controlador.

---

## 8. Canal de datos táctil

```mermaid
flowchart TD
    A["FT5x06 HW\n(sensor capacitivo)"] -->|"Lectura I²C"| B["touch_ft5x06_read()\n→ touch_ft5x06_data_t"]
    B --> C["touch_read_cb()\n(LVGL indev, 10 ms)"]
    C --> D{¿Primera pulsación\nen esta sesión?}
    D -->|"sí"| E["activity_process_event()"]
    E --> F{¿La pantalla\nestaba dormida?}
    F -->|"sí → despertar"| G["Establecer touch_consumed_for_wakeup = true\nReenviar: LV_INDEV_STATE_RELEASED"]
    F -->|"no → ya despierta"| H["Establecer touch_consumed_for_wakeup = false\nReenviar: LV_INDEV_STATE_PRESSED (x,y)"]
    D -->|"pulsación de continuación"| I{¿Ciclo de\nactivación activo?}
    I -->|"sí"| J["Reenviar: LV_INDEV_STATE_RELEASED\n(suprimir)"]
    I -->|"no"| K["Reenviar: LV_INDEV_STATE_PRESSED (x,y)"]
    C --> L{¿Liberación\ndetectada?}
    L -->|"sí + ciclo de activación"| M["Borrar marca\nSuprimir evento de liberación"]
    L -->|"sí + normal"| N["activity_process_event()\nReenviar: LV_INDEV_STATE_RELEASED"]
```

La **supresión de despertar** se implementa con dos booleanos estáticos:
- `last_pressed_state`: sigue el estado táctil anterior para detectar flancos
- `touch_consumed_for_wakeup`: cuando es `true`, suprime tanto la pulsación como el levantamiento correspondiente para que no lleguen a LVGL

Esto garantiza que ningún toque accidental en la interfaz se active al despertar la pantalla.

La configuración del controlador FT5x06 (`touch_ft5x06_config_t`) admite:
- Hasta 3 direcciones I²C candidatas (autodetectadas en la inicialización)
- Intercambio de coordenadas (`swap_xy`) e inversión (`invert_x`, `invert_y`) para montajes de panel rotados
- Pines GPIO opcionales de reinicio por hardware (`rst_pin`) e interrupción (`int_pin`)
- Rango de coordenadas configurable (`x_max`, `y_max`; 0 = leer del dispositivo)

Consulte [`touch_drivers.md`](touch_drivers.md) para obtener la API completa del controlador.

---

## 9. Sistema de eventos de control

El BSP de HMI43V3 registra tres eventos personalizados de LVGL para los controles físicos. La carga útil del evento (`control_event_t`) transporta toda la información que necesitan las pantallas de la interfaz, sin que estas deban conocer el hardware de origen.

```mermaid
graph TD
    CE["control_events_init()"] -->|"lv_event_register_id()"| E1["LV_EVENT_SWITCH_PRESSED"]
    CE -->|"lv_event_register_id()"| E2["LV_EVENT_SWITCH_RELEASED"]
    CE -->|"lv_event_register_id()"| E3["LV_EVENT_POTENTIOMETER_CHANGED"]

    E1 -->|"lv_event_send(obj, event, &evt)"| UI["Pantalla de la UI\nmanejadores de eventos"]
    E2 --> UI
    E3 --> UI

    subgraph "carga útil de control_event_t"
        P1["indev → lv_indev_t* de origen"]
        P2["btn_id → identificador de control"]
        P3["type → lv_indev_type_t"]
        P4["family_id → control_family_t"]
        P5["steps → delta con signo del codificador"]
        P6["press_duration → ms mantenido"]
    end

    UI --> P1
    UI --> P2
    UI --> P3
    UI --> P4
    UI --> P5
    UI --> P6
```

**Momento de registro**: los IDs se asignan en tiempo de ejecución mediante `lv_event_register_id()` en `control_events_init()`, que es llamada por `board_init()` después de que finaliza `init_lvgl()`. Las tres variables globales (`LV_EVENT_SWITCH_PRESSED`, `LV_EVENT_SWITCH_RELEASED`, `LV_EVENT_POTENTIOMETER_CHANGED`) contienen los códigos numéricos asignados y es seguro usarlas desde cualquier tarea después de que `board_init()` devuelve el control.

---

## 10. Función de instantánea

Cuando se define `ESP3D_SNAPSHOT_FEATURE`, `lvgl_flush_cb()` captura cada mosaico renderizado en un descriptor de archivo abierto antes de que los píxeles se envíen a la pantalla. La instantánea acumula varias llamadas a flush hasta que se ha capturado el fotograma lógico completo.

**Flujo de captura** (dentro de `lvgl_flush_cb`, protegido por `ESP3D_SNAPSHOT_FEATURE`):

1. Comprueba `g_snapshot.ongoing` (lectura no atómica: es segura porque aquí solo la tarea de LVGL la escribe).
2. Toma `g_snapshot.mutex` (`xSemaphoreTake(... , 0)` sin bloqueo): omite el mosaico si el mutex está ocupado en lugar de bloquear el canal de renderizado.
3. Escribe los píxeles en fragmentos de `CHUNK_SIZE = 120` bytes mediante `fwrite()` para evitar un uso grande de la pila.
4. Acumula `g_snapshot.captured_pixels`; cuando es `>= g_snapshot.expected_pixels`, limpia `g_snapshot.ongoing`.
5. Ante cualquier error de `fwrite`: establece `g_snapshot.error = true`, limpia `ongoing` y detiene la operación.

Esto se integra con la API de instantáneas de nivel superior documentada en ``lvgl_system.md``.

---

## 11. Sistema de compilación

Módulo: `esp32s3_hmi43v3_build`
Ruta: `boards/esp32s3_hmi43v3/build_scripts/`

```mermaid
flowchart TD
    A["build_one.py\nmain()"] --> B["check_variant()\ncommon.py"]
    B --> C["make_variant_args(*on_flags)\nvariants.py"]
    C -->|"Lista de argumentos -D de CMake"| D["build_variant(config)\ncommon.py"]
    D --> E{"¿Opción --clean?"}
    E -->|"sí"| F["clean_build_dir()\n+ directorio del instalador"]
    E -->|"no"| G["generate_resources()\npartición ui_resources"]
    G --> H["run_cmake_build()\nidf.py -B build_dir"]
    H --> I["_show_size_report()"]
    I --> J["copy_factory_artifacts()"]
    J --> K["_copy_ui_resources_bin()"]
    K --> L["_package_user_resources_kit()"]
    L --> M["generate_flash_map()"]
```

**`make_variant_args()`** (`variants.py`): parte de `DEFAULT_OFF_CMAKE_ARGS` (todas las funciones desactivadas) y activa solo las banderas que se pasan como argumentos, lo que produce una lista determinista de argumentos de CMake. Esto controla qué funciones se compilan (WiFi, BT, WebUI, selección de transporte, etc.).

**Pasos del flujo de compilación**:
1. Generar la partición binaria `ui_resources` (iconos, fuentes, paletas de temas) antes de cualquier compilación.
2. Ejecutar `idf.py` mediante CMake en el directorio de compilación específico de la placa.
3. Imprimir un informe de tamaño para detectar regresiones de memoria cuanto antes.
4. Copiar los artefactos de la app de fábrica en el directorio del instalador.
5. Copiar `ui_resources.bin` en el instalador.
6. Empaquetar `ui_resources_kit/` para las actualizaciones por tarjeta SD del usuario final (no es fatal si falla).
7. Escribir el mapa de direcciones de grabación.

Consulte [`docs/guides/board_build_guidelines.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md) para conocer el flujo de compilación completo entre placas y [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para el formato de la partición `ui_resources`.

---

## 12. Aplicación de fábrica

Módulo: `esp32s3_hmi43v3_factory_app`
Ruta: `boards/esp32s3_hmi43v3/Factory/`

La aplicación de fábrica es un proyecto ESP-IDF independiente que se utiliza para la grabación en producción y la validación de la placa. **No** usa LVGL: controla el RM68120 directamente con una pila mínima de búfer de fotogramas para mantener el binario pequeño y totalmente independiente del firmware principal.

```mermaid
graph TD
    subgraph "Aplicación de fábrica  -  esp32s3_hmi43v3/Factory/"
        MAIN["main.c  ·  app_main()"]

        subgraph "Pantalla"
            RM_FAC["rm68120.c\nrm68120_flush_ready_cb()\n(IRAM_ATTR ISR → semáforo)"]
            GFX["gfx.c\ngfx_init / gfx_flush\ngfx_draw_string / gfx_fill_rect\ngfx_snapshot_begin/end"]
        end

        subgraph "Entrada"
            TOUCH_FAC["touch.c\ntouch_init / touch_read"]
            BUTTONS["buttons.c\nbuttons_init\nbutton_is_pressed\nbutton_wait_press"]
            ENCODER["encoder.c\nencoder_init / encoder_read"]
            BUZZER["buzzer.c\nbuzzer_init\nbuzzer_beep_short"]
        end

        subgraph "Almacenamiento"
            SDCARD["sdcard.c\nsdcard_mount / unmount"]
        end

        subgraph "Acciones de recuperación"
            BOOT["action_boot_partition()\nseleccionar slot OTA"]
            SD_UPD["action_sd_update()\ngrabar firmware desde SD"]
            SD_RES["action_sd_update_res()\ngrabar ui_resources desde SD"]
            RESTORE["restore_otadata_from_backup()"]
        end

        subgraph "Menú de la IU (framebuffer)"
            MENU["draw_menu / draw_menu_item\ndraw_header / draw_footer_zone\ndraw_progress / draw_result"]
        end
    end

    subgraph "Herramientas de grabación"
        FLASH_ALL["tools/flash_all.py"]
        FLASH_FAC["tools/flash_factory.py"]
    end

    MAIN --> RM_FAC
    MAIN --> GFX
    MAIN --> TOUCH_FAC
    MAIN --> BUTTONS
    MAIN --> ENCODER
    MAIN --> BUZZER
    MAIN --> SDCARD
    MAIN --> MENU
    MENU --> BOOT
    MENU --> SD_UPD
    MENU --> SD_RES
    MENU --> RESTORE

    FLASH_ALL -->|"esptool"| MAIN
    FLASH_FAC -->|"esptool"| MAIN
```

**Diferencia principal con el BSP principal**: el `rm68120_flush_ready_cb` de fábrica es `IRAM_ATTR` y publica en un semáforo de FreeRTOS desde el contexto de la ISR (`xSemaphoreGiveFromISR` + `portYIELD_FROM_ISR`). Este patrón síncrono de espera de semáforo es adecuado para la aplicación de fábrica de un solo propósito, pero es incompatible con el pipeline asincrónico de LVGL que se usa en el firmware principal.

Consulte [`docs/Factory/`](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/) para ver los detalles de la arquitectura de la aplicación de fábrica compartidos por todas las placas.

---

## 13. Dependencias

```mermaid
graph LR
    BSP["esp32s3_hmi43v3_bsp"] --> D1["display_drivers_i80\ndisp_rm68120"]
    BSP --> D2["touch_drivers\ntouch_ft5x06"]
    BSP --> D3["io_expander_drivers\nio_tca9554"]
    BSP --> D4["communication_bus_drivers\nbus_i2c"]
    BSP --> D5["activity_manager"]
    BSP --> D6["logging_system\nesp3d_log"]
    BSP --> D7["lvgl_object_core"]
    BSP --> D8["lvgl_display"]
    BSP --> D9["input_device\nlv_indev"]
    BSP --> D10["lvgl_event_system"]
    BSP -.->|"opcional"| D11["esp3d_snapshot\n(ESP3D_SNAPSHOT_FEATURE)"]
```

| Dependencia | Función en este BSP |
|---|---|
| [`display_drivers_i80`](display_drivers_i80.md) | Controlador del panel RM68120 sobre el bus I80; proporciona `disp_rm68120_configure()`, `disp_rm68120_get_panel_handle()` y el hook interno de ISR de flush-ready |
| [`touch_drivers`](touch_drivers.md) | Táctil capacitivo FT5x06; proporciona `touch_ft5x06_configure()` y `touch_ft5x06_read()` |
| [`io_expander_drivers`](io_expanders.md) | Expansor de E/S de 8 bits TCA9554; proporciona `io_tca9554_configure()` para la activación de la retroiluminación y el GPIO de reinicio del táctil |
| [`communication_bus_drivers`](bus_drivers.md) | Utilidad compartida para el bus I²C; `bus_i2c_init()` es idempotente y es seguro llamarlo una sola vez para el bus compartido |
| [`activity_manager`](esp3d_activity_manager.md) | Lógica de pantalla inactiva / despertar; se llama en `board_init()` (inicio) y en `touch_read_cb()` (evento) |
| [`logging_system`](esp3d_log.md) | Macros `esp3d_log` / `esp3d_log_e` en todo el inicio y los callbacks |
| Núcleo de LVGL | `lv_display_t`, `lv_indev_t`, `lv_event_register_id()`, `lv_tick_inc()` — consulte ``lvgl_object_core``, ``lvgl_display``, [`input_device`](physical_input.md) |
| ``lvgl_system`` | Integración de la función de instantánea (`g_snapshot`, `esp3d_snapshot.h`) |

**BSPs hermanos que usan la misma interfaz I80** (para referencia cruzada):
- [`esp32s3_zx3d50ce02s_usrc_4832_bsp.md`](esp32s3_zx3d50ce02s_usrc_4832_bsp.md) — ST7796 sobre I80, con el mismo patrón `i80_flush_ready_cb`
- [`esp32s3_bzm_tft35_gt911_bsp.md`](esp32s3_bzm_tft35_gt911_bsp.md) — ST7796 sobre SPI con táctil GT911

**Placas que usan bus paralelo RGB** (arquitectura de pantalla distinta):
- [`esp32s3_8048s043c`](bsp.md), [`esp32s3_8048s050c`](bsp.md), [`esp32s3_8048s070c`](bsp.md) — usan `disp_on_vsync_event` en lugar de `i80_flush_ready_cb`

---

## 14. Constantes de configuración (referencia rápida)

Todas las constantes específicas de la placa se definen en `board_config.h` y `tasks_def.h`. La tabla siguiente lista todos los símbolos referenciados en `board_init.c`:

| Constante | Se usa en | Significado |
|---|---|---|
| `BOARD_NAME_STR` | `board_init`, `board_get_name` | Cadena con el nombre de la placa legible por humanos |
| `BOARD_VERSION_STR` | `board_init`, `board_get_version` | Cadena con la revisión de hardware |
| `DISPLAY_WIDTH_PX` | `init_lvgl` | Ancho lógico de la pantalla en píxeles |
| `DISPLAY_HEIGHT_PX` | `init_lvgl` | Alto lógico de la pantalla en píxeles |
| `DISP_BUF_SIZE_BYTES` | `init_lvgl` | Tamaño en bytes de cada búfer de dibujo DMA |
| `DISPLAY_USE_DOUBLE_BUFFER_FLAG` | `init_lvgl` | `1` = asigna `buf2` para el renderizado con búfer doble |
| `DISPLAY_SWAP_COLOR_FLAG` | `lvgl_flush_cb` | `1` = intercambia el orden de bytes RGB565 antes de escribir en el panel |
| `LVGL_TICK_PERIOD_MS` | `init_lvgl`, `increase_lvgl_tick` | Periodo de incremento del tick de LVGL en milisegundos |
| `TOUCH_I2C_PORT_IDX` | `init_io_expander` | Número de puerto I²C de ESP-IDF para el bus compartido |
| `TOUCH_I2C_SDA_PIN` | `init_io_expander` | Número de GPIO para SDA de I²C |
| `TOUCH_I2C_SCL_PIN` | `init_io_expander` | Número de GPIO para SCL de I²C |
| `TOUCH_I2C_FREQ_HZ` | `init_io_expander` | Frecuencia de reloj de I²C en Hz |

### Banderas de funciones en tiempo de compilación

| Bandera | Efecto al estar definida |
|---|---|
| `ESP3D_DISPLAY_FEATURE` | Habilita la inicialización del amplificador de E/S + pantalla + táctil + LVGL en `board_init()` |
| `ESP3D_TOUCH_FEATURE` | Habilita `init_touch_controller()` y el registro de `lv_indev_t` en `init_lvgl()` |
| `ESP3D_SNAPSHOT_FEATURE` | Habilita la ruta de captura de píxeles dentro de `lvgl_flush_cb()` |

---

*Para la arquitectura general de los controladores de pantalla (SPI frente a I80 frente a paralelo RGB), consulte [`docs/architecture/display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md). Para las restricciones de memoria relevantes en el dimensionamiento de los búferes DMA, consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).*

---

## a14: `lv_conf.h` para LVGL 9.6

`components/bsp/lv_conf.h` se ha regenerado a partir de la plantilla de LVGL 9.6.0 (`Configuration file for v9.6.0`), y los archivos sdkconfig establecen `CONFIG_LV_CONF_SKIP=n`, de modo que este archivo se utiliza realmente (consulte [Board_Support_Packages.md](Board_Support_Packages.md)). Se conservan los valores del proyecto (`LV_MEM_SIZE` 48 KB, posiciones de los monitores), y `LV_USE_COLOR_FILTER` vale 0 (no se usan filtros de color: la respuesta al pulsar es un estilo local más oscuro, consulte [ui_components.md](ui_components.md)). `LV_COLOR_DEPTH` ya no se define en el archivo: LVGL toma `CONFIG_LV_COLOR_DEPTH`, o 16 de forma predeterminada.
