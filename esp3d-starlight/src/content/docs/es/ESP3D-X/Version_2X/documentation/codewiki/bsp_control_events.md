---
title: "Eventos de control del BSP"
---

# Eventos de control del BSP

## Introducción

El módulo `bsp_control_events` es la capa de **puente de eventos de hardware a interfaz** del Board Support Package (BSP). Define la estructura unificada de carga de eventos (`control_event_t`) y el sistema de registro de eventos personalizados de LVGL (`control_events_init`) que traducen las entradas físicas del hardware —botones, codificadores rotatorios, conmutadores de 4 posiciones, potenciómetros y pantallas táctiles— en eventos de LVGL que las pantallas de la interfaz pueden consumir.

Cada placa compatible lleva su propia copia de estos archivos, pero la estructura y la API son idénticas en todas las placas. Esta uniformidad permite que el código de pantalla de las capas superiores gestione los eventos de control con independencia del hardware físico o de la placa presentes.

Este módulo es un hijo directo de [bsp_board_initialization](bsp_board_initialization.md) (que llama a `control_events_init()`) y un hermano de [bsp_physical_inputs](bsp.md) (que proporciona las funciones de lectura del hardware en bruto). Los eventos que genera los consumen las [pantallas del framework de la interfaz](UI_Framework_and_Screens.md) y las [pantallas de la interfaz CNC](cnc_shared.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph BSP["Paquete de soporte de placa (BSP)"]
        direction TB
        HW["Controladores de hardware físico<br/>(bsp_physical_inputs)"]
        CB["Callbacks de lectura de LVGL<br/>button_read_cb / encoder_read_cb<br/>switch_read_cb / potentiometer_read_cb<br/>touch_read_cb"]
        CE["bsp_control_events<br/>control_event_t · control_family_t<br/>control_events_init()"]
    end

    subgraph LVGL["Sistema de eventos de LVGL"]
        STD["Eventos estándar<br/>LV_EVENT_PRESSED<br/>LV_EVENT_RELEASED<br/>LV_EVENT_KEY"]
        CUSTOM["Eventos personalizados (registrados en tiempo de ejecución)<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]
    end

    subgraph UI["Capa de interfaz de usuario"]
        SCREEN["Pantalla activa<br/>(lv_screen_active())"]
        CNC["Pantallas de CNC<br/>jog_screen · status_screen<br/>macro_screen…"]
    end

    HW -->|lecturas sin procesar| CB
    CB -->|genera control_event_t| CE
    CE -->|lv_obj_send_event| STD
    CE -->|lv_obj_send_event| CUSTOM
    STD --> SCREEN
    CUSTOM --> SCREEN
    SCREEN --> CNC
```

## Archivos del módulo

El módulo se replica en cada placa bajo `boards/<board>/components/bsp/`. Todas las placas comparten una **estructura idéntica** para `control_event_t` y `control_family_t`.

| Archivo | Función |
|------|------|
| `control_types.h` | Definiciones de tipos: enum `control_family_t`, declaraciones `extern` de eventos personalizados, prototipo de `control_events_init()` |
| `control_types.c` | Implementación de `control_events_init()` — registra los IDs de eventos personalizados con LVGL |
| `control_event.h` | Define la estructura de carga útil unificada `control_event_t` (incluye `control_types.h`) |
| `esp3d_snapshot.h` | *(solo `pibot_pendant_v1_0`)* `snapshot_state_t` seguro entre hilos para la captura de pantalla |

### Cobertura de placas

| Placa | `control_event.h` | `control_types.c` | `esp3d_snapshot.h` |
|-------|:-----------------:|:-----------------:|:------------------:|
| `dlc32_max_lcd` | ✓ | — | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |

---

## Estructuras de datos

### `control_family_t` — Familia de entrada de hardware

Definido en `control_types.h`. Clasifica la fuente física de un evento de control.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Momentary push buttons (up to 3)
    CONTROL_FAMILY_SWITCH,           // 4-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved for future use)
    CONTROL_FAMILY_ENCODER,          // Rotary quadrature encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer (ADC)
} control_family_t;
```

### `control_event_t` — Carga útil de evento unificada

Definida en `control_event.h`. Esta estructura se pasa como el puntero `user_data` en cada llamada a `lv_obj_send_event()` que realizan los callbacks de lectura del BSP. La pantalla que la recibe convierte los datos del evento de nuevo a `control_event_t *`.

```c
typedef struct {
    lv_indev_t        *indev;          // LVGL input device handle for this control
    uint32_t           btn_id;         // 0-based index: which button/switch position fired
    lv_indev_type_t    type;           // LVGL device type (BUTTON, ENCODER, POINTER…)
    control_family_t   family_id;      // Which hardware family fired this event
    int32_t            steps;          // Encoder: ±1 per detent; Potentiometer: 0–100 mapped
    uint32_t           press_duration; // Time button was held (ms); 0 for non-buttons
} control_event_t;
```

**Semántica de los campos por familia:**

| `family_id` | `btn_id` | `steps` | `press_duration` | Código de evento LVGL enviado |
|-------------|----------|---------|------------------|----------------------|
| `CONTROL_FAMILY_BUTTONS` | 0, 1, 2 | 0 | ms mantenido | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` |
| `CONTROL_FAMILY_SWITCH` | 0–3 (posición) | 0 | 0 | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` |
| `CONTROL_FAMILY_ENCODER` | 0 | +1 (CW) / -1 (CCW) | 0 | `LV_EVENT_KEY` |
| `CONTROL_FAMILY_POTENTIOMETER` | 0 | 0–100 (ADC mapeado) | 0 | `LV_EVENT_POTENTIOMETER_CHANGED` |
| `CONTROL_FAMILY_TOUCH` | — | — | — | Eventos táctiles nativos de LVGL (sin `control_event_t`) |

### `snapshot_state_t` — Estado de captura de pantalla *(solo pibot_pendant_v1_0)*

Definida en `esp3d_snapshot.h`, compilada condicionalmente bajo `#if ESP3D_SNAPSHOT_FEATURE`.

```c
typedef struct {
    FILE                *file;              // Open output file handle
    volatile bool        error;             // Error flag (set on I/O failure)
    uint32_t             expected_pixels;   // Total pixel count for the full capture
    volatile uint32_t    captured_pixels;   // Pixels written so far (volatile, atomic access)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Capture in progress (replaces .active)
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

Esta estructura se accede desde la tarea de renderizado de LVGL (Core 1) y desde el código de gestión de instantáneas. Los marcadores `mutex` y `volatile` garantizan un acceso concurrente seguro. Consulte la [documentación de Factory App Snapshot](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) para la gestión del ciclo de vida de las instantáneas.

---

## Eventos personalizados de LVGL

El módulo registra tres eventos que amplían el conjunto de eventos integrado de LVGL. Dado que se registran mediante `lv_event_register_id()` en tiempo de ejecución, reciben IDs fuera del rango reservado de LVGL y **nunca son interceptados por el enrutamiento de eventos de los widgets nativos de LVGL**.

| Variable global | Registrado por | Se activa cuando |
|-----------------|---------------|------------|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` | Un interruptor de 4 posiciones cambia a una nueva posición |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` | Se suelta la posición anterior del interruptor |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` | El valor ADC del potenciómetro supera el umbral de cambio adaptativo |

Las tres se declaran `extern` en `control_types.h` y se inicializan a `LV_EVENT_ALL` (centinela) en el ámbito del módulo en `control_types.c`. Los IDs válidos se asignan solo después de que se ejecute `control_events_init()`.

> ⚠️ **Restricción de LVGL:** No deben utilizarse estas variables de código de evento antes de que se haya llamado a `control_events_init()`. Su valor inicial `LV_EVENT_ALL` coincidirá con cualquier evento y provocará un envío incorrecto.

---

## Referencia de la API

### `control_events_init()`

```c
void control_events_init(void);
// Declared in: control_types.h
// Implemented in: control_types.c
```

**Registra los tres códigos de evento personalizados de LVGL.** Debe llamarse **después** de `lv_init()` y **antes** de que pueda dispararse ningún callback de lectura.

- Se llama sin condiciones desde `board_init()` en todas las placas que tienen pantalla (`#if ESP3D_DISPLAY_FEATURE`).
- Internamente llama tres veces a `lv_event_register_id()`, guardando los códigos devueltos en las variables globales `lv_event_code_t`.
- Es seguro llamarlo solo una vez por arranque; volver a llamarlo lo registraría dos veces y desperdiciaría IDs de evento.

---

## Flujo de inicialización

```mermaid
sequenceDiagram
    participant App as Aplicación (main.cpp)
    participant BI as board_init()
    participant HW as Inicialización del hardware físico
    participant LVGL as init_lvgl()
    participant CEI as control_events_init()

    App->>BI: board_init()
    BI->>HW: phy_buttons_configure() [si la característica BUTTONS]
    BI->>HW: phy_encoder_configure() [si la característica ENCODER]
    BI->>HW: phy_switch_configure() [si la característica SWITCH]
    BI->>HW: phy_potentiometer_configure() [si la característica POTENTIOMETER]
    BI->>LVGL: init_lvgl() → lv_init() + registro de los callbacks de indev
    BI->>CEI: control_events_init()
    Note over CEI: lv_event_register_id() × 3<br/>asigna LV_EVENT_SWITCH_PRESSED<br/>asigna LV_EVENT_SWITCH_RELEASED<br/>asigna LV_EVENT_POTENTIOMETER_CHANGED
    CEI-->>BI: devuelve
    BI-->>App: ESP_OK
```

> ⚠️ **Restricción crítica de orden:** `control_events_init()` debe ejecutarse después de `lv_init()`. Esto se garantiza mediante la secuencia de llamadas de `board_init()`. Llamarlo antes de `lv_init()` producirá IDs de evento indefinidos.

---

## Flujo de datos: entrada de hardware → pantalla LVGL

```mermaid
flowchart LR
    subgraph HW["Capa de hardware"]
        PHY["Entrada física<br/>(GPIO / ADC / PCNT)"]
    end

    subgraph BSP_CB["Callbacks del BSP (Núcleo 1 - tarea LVGL)"]
        direction TB
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TCB["touch_read_cb()"]
    end

    subgraph EVT["Construcción de eventos"]
        CET["control_event_t<br/>{indev, btn_id, type,<br/>family_id, steps,<br/>press_duration}"]
    end

    subgraph LVGL_E["Envío de LVGL"]
        SEND["lv_obj_send_event(<br/>active_screen,<br/>event_code,<br/>&control_event)"]
    end

    subgraph UI_S["Manejador de pantalla de la UI"]
        SCR["on_xxx_press() / on_xxx_release()<br/>encoder_event_handler()<br/>switch_event_cb()<br/>potentiometer_event_cb()"]
    end

    PHY -->|phy_buttons_read| BCB
    PHY -->|phy_encoder_read| ECB
    PHY -->|phy_switch_read| SCB
    PHY -->|phy_potentiometer_read| PCB
    PHY -->|controlador táctil| TCB

    BCB -->|PULSADO / SOLTADO| CET
    ECB -->|TECLA + pasos| CET
    SCB -->|SWITCH_PRESSED / RELEASED| CET
    PCB -->|POTENTIOMETER_CHANGED| CET
    CET --> SEND
    SEND --> SCR
```

### Mapeo de códigos de eventos

| Callback de lectura | Disparador de evento | Código de evento LVGL enviado |
|---------------|--------------|----------------------|
| `button_read_cb` | Pulsación detectada (flanco de subida) | `LV_EVENT_PRESSED` |
| `button_read_cb` | Liberación detectada (flanco de bajada) | `LV_EVENT_RELEASED` (con `press_duration`) |
| `encoder_read_cb` | Rotación detectada (limitación adaptativa) | `LV_EVENT_KEY` (un evento por detente, máx. 5 por llamada) |
| `switch_read_cb` | Posición anterior liberada | `LV_EVENT_SWITCH_RELEASED` |
| `switch_read_cb` | Nueva posición pulsada | `LV_EVENT_SWITCH_PRESSED` |
| `potentiometer_read_cb` | El cambio del ADC supera el umbral adaptativo | `LV_EVENT_POTENTIOMETER_CHANGED` |

---

## Integración con el gestor de actividad

Todos los callbacks de lectura interactúan con el gestor de actividad (ver [Servicios principales de plataforma y de aplicación](Core_Platform_and_Infrastructure.md)) mediante `activity_process_event()` antes de despachar los eventos. Esto implementa la **lógica de despertar de pantalla**:

- Si `activity_process_event()` devuelve `false`, la entrada se ha consumido como un **evento de despertar**: no se despacha ningún evento LVGL para esa pulsación/rotación.
- Si devuelve `true`, se continúa con el despacho normal de eventos LVGL.
- El callback del codificador aplica un **limitador de 100 ms** a las llamadas de `activity_process_event()` para evitar comprobaciones de despertar excesivas durante una rotación sostenida.

```mermaid
flowchart TD
    A["Entrada detectada"] --> B{"activity_process_event()"}
    B -->|"devuelve false\n(despertar consumido)"| C["Suprimir el evento de LVGL\nmarcar el botón como consumido"]
    B -->|"devuelve true\n(el sistema ya está activo)"| D["Construir control_event_t\nlv_obj_send_event()"]
```

Además, el callback del botón sigue un indicador `button_consumed_for_wakeup[]` por índice de botón para suprimir el evento de **liberación** correspondiente cuando la pulsación se ha utilizado para el despertar.

---

## PiBot Pendant: matriz de control completa

La placa `pibot_pendant_v1_0` es la configuración con más entradas y pone a prueba todos los valores de `control_family_t` de forma simultánea:

```mermaid
graph LR
    subgraph Inputs["Entradas físicas (pibot_pendant_v1_0)"]
        B0["Botón 0"] & B1["Botón 1"] & B2["Botón 2"]
        ENC["Codificador rotatorio"]
        SW0["Interruptor pos 0"] & SW1["Interruptor pos 1"] & SW2["Interruptor pos 2"] & SW3["Interruptor pos 3"]
        POT["Potenciómetro (ADC)"]
        TS["Pantalla táctil (XPT2046)"]
    end

    subgraph LVGL_I["Manejadores de indev de LVGL"]
        ID_B["botón indev\n(CONTROL_FAMILY_BUTTONS)"]
        ID_E["codificador indev\n(CONTROL_FAMILY_ENCODER)"]
        ID_S["interruptor indev\n(CONTROL_FAMILY_SWITCH)"]
        ID_P["puntero indev\n(CONTROL_FAMILY_POTENTIOMETER)"]
        ID_T["táctil indev\n(CONTROL_FAMILY_TOUCH)"]
    end

    B0 & B1 & B2 --> ID_B
    ENC --> ID_E
    SW0 & SW1 & SW2 & SW3 --> ID_S
    POT --> ID_P
    TS --> ID_T
```

### Velocidad adaptativa del codificador

El callback del codificador implementa un **limitador adaptativo de 4 niveles** para equilibrar la capacidad de respuesta frente a la carga de CPU en el núcleo 1:

| Tiempo desde el último evento | Intervalo mínimo aplicado | Caso de uso |
|----------------------|-----------------------|----------|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Rotación deliberada lenta |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Rotación normal |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Rotación rápida |
| < umbral rápido | 10 ms | Giro muy rápido |

Un límite estricto de **5 eventos por invocación del callback** evita la sobrecarga de la tarea LVGL durante giros rápidos.

### Umbral adaptativo del potenciómetro

El callback del potenciómetro utiliza un **umbral adaptativo consciente de la dirección** (valor del ADC mapeado a 0–100) para distinguir los cambios intencionados del ruido del ADC:

| Condición | Umbral | Motivo |
|-----------|-----------|--------|
| Tras `POT_INACTIVITY_THRESHOLD_MS` de silencio | `POT_WAKE_THRESHOLD_MAPPED` | Filtra el ruido del ADC en reposo para evitar despertares falsos |
| Se detecta un cambio de dirección | 1 | Ultra sensible al cambio de dirección (uso activo) |
| Valor descendente (100→0) | 2 | Más receptivo para reducir el ajuste de avance del CNC |
| Valor ascendente (0→100) | 3 | Sensibilidad normal |

---

## Diagrama de interacción de componentes

```mermaid
graph TD
    subgraph BSP_CE["bsp_control_events (este módulo)"]
        CTH["control_types.h\ncontrol_family_t enum\nLV_EVENT_xxx extern declarations\ncontrol_events_init() prototype"]
        CTC["control_types.c\ncontrol_events_init() implementation\nlv_event_register_id() × 3"]
        CEH["control_event.h\ncontrol_event_t struct"]
        SSH["esp3d_snapshot.h\nsnapshot_state_t\n(pibot_pendant_v1_0 only)"]
    end

    subgraph BSP_BOARD["bsp_board_initialization"]
        BI["board_init()\ncalls control_events_init()\nafter lv_init()"]
        CB["Read callbacks\nbutton_read_cb()\nencoder_read_cb()\nswitch_read_cb()\npotentiometer_read_cb()"]
    end

    subgraph PHY["bsp_physical_inputs"]
        PHY_DRV["phy_buttons\nphy_encoder\nphy_switch\nphy_potentiometer"]
    end

    subgraph LVGL_LAYER["LVGL"]
        LVGL_INIT["lv_init()"]
        LVGL_REG["lv_event_register_id()"]
        LVGL_SEND["lv_obj_send_event()"]
    end

    subgraph UI["Pantallas de la interfaz"]
        GENERIC["Generic Screens\n(UI Framework)"]
        CNC_SCR["CNC Screens\n(CNC Firmware UI)"]
    end

    CTH --> CEH
    CTH --> CTC
    LVGL_INIT -->|debe preceder| CTC
    CTC -->|registra IDs personalizados| LVGL_REG

    BI -->|se llama después de lv_init| CTC
    CB -->|lee el hardware mediante| PHY_DRV
    CB -->|construye| CEH
    CB -->|envía el evento mediante| LVGL_SEND

    LVGL_SEND --> GENERIC
    LVGL_SEND --> CNC_SCR
```

---

## Decisiones de diseño clave

### ¿Por qué un `control_event_t` unificado?

En lugar de estructuras separadas por tipo de entrada, una única carga útil permite que las pantallas registren **un único manejador de eventos de LVGL** y despachen en función de `family_id`. Esto mantiene la capa de UI desacoplada de los detalles del hardware y evita la divergencia del código de pantalla en cada placa.

### ¿Por qué eventos LVGL personalizados para Switch y Potenciómetro?

El sistema de widgets de LVGL (botones, listas, etc.) intercepta y consume `LV_EVENT_PRESSED` y `LV_EVENT_RELEASED` antes de que se propaguen al objeto de la pantalla. Los códigos de evento personalizados registrados mediante `lv_event_register_id()` evaden la interceptación de los widgets: llegan directamente al objeto de la pantalla, lo que permite que los eventos de switch y de potenciómetro controlen la lógica a nivel de pantalla sin interferencias.

### ¿Por qué replicar por placa en lugar de usar un componente compartido?

El componente BSP de cada placa es autónomo de forma intencionada. El par `control_types.h` / `control_event.h` es pequeño (sin lógica específica de la placa), por lo que la duplicación resulta de bajo coste. El sistema de compilación sigue siendo sencillo: el `CMakeLists.txt` de cada placa configura únicamente su propio componente BSP, sin dependencias entre placas.

---

## Documentación relacionada

| Documento | Relación |
|----------|-------------|
| [bsp_board_initialization](bsp_board_initialization.md) | Llama a `control_events_init()` desde `board_init()` después de la inicialización de LVGL; implementa los callbacks de lectura |
| [bsp (bsp_physical_inputs)](bsp.md) | Proporciona las funciones `phy_xxx_read()` que consumen los callbacks de lectura |
| [Marco de UI y pantallas genéricas](UI_Framework_and_Screens.md) | Las pantallas reciben y gestionan `control_event_t` mediante los manejadores de eventos de LVGL |
| [Pantallas de UI del firmware CNC](cnc_shared.md) | `switch_event_cb`, `encoder_event_handler` y `potentiometer_event_cb` procesan los eventos de control |
| [Plataforma principal y servicios de aplicación](Core_Platform_and_Infrastructure.md) | `activity_manager` / `activity_process_event()` integrados en todos los callbacks de lectura |
| [Arquitectura del sistema de entrada](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Descripción de más alto nivel de la estrategia de gestión de entradas |
| [Aplicación de fábrica — Sistema de instantáneas](https://github.com/luc-github/ESP3D-X/blob/main/docs/Factory/Snapshot%20system.md) | Ciclo de vida y detalle de uso de `snapshot_state_t` |
