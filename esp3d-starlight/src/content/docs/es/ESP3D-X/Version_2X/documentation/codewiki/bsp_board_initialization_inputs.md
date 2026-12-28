---
title: "Inicialización de la placa BSP — Entradas físicas"
---

# Inicialización de la placa BSP — Entradas físicas

## Descripción general

El módulo `bsp_board_initialization_inputs` contiene los cuatro callbacks de lectura de dispositivos de entrada (indev) de LVGL que conectan el hardware físico bruto con el sistema de eventos de LVGL en la placa **PiBot CNC Pendant v1.0**. Es la única placa del firmware multiplaca que incluye este módulo, porque es el único destino que trae un panel de control físico completo además de una pantalla táctil.

Los cuatro callbacks definidos aquí son:

| Callback | Protección | Dispositivo físico | Tipo de indev de LVGL |
|---|---|---|---|
| `button_read_cb` | `ESP3D_HARDWARE_BUTTONS_FEATURE` | 3 botones pulsadores | `LV_INDEV_TYPE_BUTTON` |
| `encoder_read_cb` | `ESP3D_HARDWARE_ENCODER_FEATURE` | Codificador rotatorio de cuadratura | `LV_INDEV_TYPE_ENCODER` |
| `switch_read_cb` | `ESP3D_HARDWARE_SWITCH_FEATURE` | Selector de 4 posiciones | `LV_INDEV_TYPE_BUTTON` |
| `potentiometer_read_cb` | `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Potenciómetro analógico (ADC) | `LV_INDEV_TYPE_POINTER` |

Los cuatro callbacks comparten el mismo contrato de diseño:

1. **Leer** el estado bruto del hardware desde el controlador físico subyacente (ver [bsp_physical_inputs.md](bsp_physical_inputs.md)).
2. **Validar** los cambios de estado con detección de flancos: solo las transiciones disparan eventos, no los niveles sostenidos.
3. **Canalizar** los eventos a través de `activity_manager` para que la primera entrada después de un tiempo de espera de la pantalla despierte la pantalla sin activar una acción funcional.
4. **Enviar** una carga útil `control_event_t` tipada a la pantalla LVGL activa mediante `lv_obj_send_event()`.

Los callbacks están *registrados* dentro de `init_lvgl()` (ver [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md)), y los códigos de evento personalizados de LVGL que utilizan están registrados por `control_events_init()` (ver [bsp_bsp_control_events.md](bsp_bsp_control_events.md)).

---

## Ubicación del módulo

| Atributo | Valor |
|---|---|
| **Archivo fuente** | `boards/pibot_pendant_v1_0/components/bsp/board_init.c` |
| **Placa** | solo `pibot_pendant_v1_0` |
| **Módulo padre** | [bsp_board_initialization.md](bsp_board_initialization.md) |
| **Módulos hermanos** | [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md), [bsp_board_initialization_display.md](bsp_board_initialization_display.md), [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) |
| **Controladores físicos** | [bsp_physical_inputs.md](bsp_physical_inputs.md) |
| **Tipos de eventos** | [bsp_bsp_control_events.md](bsp_bsp_control_events.md) |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph BSP_Layer["BSP - pibot_pendant_v1_0"]
        BI["board_init()"]
        IL["init_lvgl()"]
        CE["control_events_init()"]

        subgraph Callbacks["Callbacks de entrada (este módulo)"]
            BRC["button_read_cb()"]
            ERC["encoder_read_cb()"]
            SRC["switch_read_cb()"]
            PRC["potentiometer_read_cb()"]
        end
    end

    subgraph Physical_Drivers["Controladores de entrada física\nbsp_physical_inputs"]
        PB["phy_buttons_read()"]
        PE["phy_encoder_read()"]
        PS["phy_switch_read()"]
        PP["phy_potentiometer_read()"]
    end

    subgraph LVGL_Layer["Framework Indev de LVGL"]
        BINDEV["button_indev\nLV_INDEV_TYPE_BUTTON"]
        EINDEV["encoder_indev\nLV_INDEV_TYPE_ENCODER"]
        SINDEV["switch_indev\nLV_INDEV_TYPE_BUTTON"]
        PINDEV["potentiometer_indev\nLV_INDEV_TYPE_POINTER"]
    end

    subgraph Application["Capa de aplicación"]
        AM["activity_manager\nactivity_process_event()"]
        AS["Pantalla LVGL activa\nlv_screen_active()"]
    end

    BI --> IL
    BI --> CE
    IL --> BINDEV & EINDEV & SINDEV & PINDEV

    BINDEV -- "sondeo de read_cb" --> BRC
    EINDEV -- "read_cb poll" --> ERC
    SINDEV -- "read_cb poll" --> SRC
    PINDEV -- "read_cb poll" --> PRC

    BRC --> PB
    ERC --> PE
    SRC --> PS
    PRC --> PP

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC -- "control_event_t\nLV_EVENT_PRESSED / RELEASED" --> AS
    ERC -- "control_event_t\nLV_EVENT_KEY" --> AS
    SRC -- "control_event_t\nLV_EVENT_SWITCH_PRESSED / RELEASED" --> AS
    PRC -- "control_event_t\nLV_EVENT_POTENTIOMETER_CHANGED" --> AS
```

---

## Flujo de datos

```mermaid
flowchart LR
    HW["Physical Hardware\nGPIO / PCNT / ADC"]

    subgraph PHY["controladores phy_*"]
        PB["phy_buttons_read(states[3])"]
        PE["phy_encoder_read(&clicks)"]
        PS["phy_switch_read(states[4])"]
        PP["phy_potentiometer_read(&adc_value)"]
    end

    subgraph CBACKS["Callbacks del BSP (este módulo)"]
        BRC["button_read_cb\nedge detect x3\nwake-up gating\npress_duration track"]
        ERC["encoder_read_cb\nadaptive speed throttle\nrotation invert option\nmax 5 events / poll"]
        SRC["switch_read_cb\nedge detect x4\ninvalid state reject"]
        PRC["potentiometer_read_cb\nADC to 0..100 map\nadaptive threshold\ndirection tracking"]
    end

    subgraph EVENTS["Eventos de LVGL enviados a la pantalla activa"]
        E1["LV_EVENT_PRESSED\nLV_EVENT_RELEASED\n(CONTROL_FAMILY_BUTTONS)"]
        E2["LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"]
        E3["LV_EVENT_SWITCH_PRESSED\nLV_EVENT_SWITCH_RELEASED\n(CONTROL_FAMILY_SWITCH)"]
        E4["LV_EVENT_POTENTIOMETER_CHANGED\n(CONTROL_FAMILY_POTENTIOMETER)"]
    end

    AM["activity_manager\narbitraje de activación"]

    HW --> PB & PE & PS & PP
    PB --> BRC
    PE --> ERC
    PS --> SRC
    PP --> PRC

    BRC <--> AM
    ERC <--> AM
    SRC --> AM
    PRC --> AM

    BRC --> E1
    ERC --> E2
    SRC --> E3
    PRC --> E4
```

---

## Carga útil de `control_event_t`

Los cuatro callbacks rellenan una estructura `control_event_t` y la pasan como puntero de datos de usuario (user-data) del evento de LVGL. La pantalla que la recibe inspecciona `family_id` para distinguir el origen de la entrada cuando hay varios tipos de indev activos a la vez.

```c
typedef struct {
    lv_indev_t      *indev;          // Handle of the LVGL indev that fired
    uint32_t         btn_id;         // Button / switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type
    control_family_t family_id;      // BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;          // Encoder: +/-1 per click  |  Potentiometer: 0-100
    uint32_t         press_duration; // Buttons: hold time ms    |  others: 0
} control_event_t;
```

| Callback | `btn_id` | `family_id` | `steps` | `press_duration` |
|---|---|---|---|---|
| `button_read_cb` | 0 / 1 / 2 | `CONTROL_FAMILY_BUTTONS` | 0 | ms desde la pulsación |
| `encoder_read_cb` | 0 | `CONTROL_FAMILY_ENCODER` | +1 o -1 | 0 |
| `switch_read_cb` | 0 / 1 / 2 / 3 | `CONTROL_FAMILY_SWITCH` | 0 | 0 |
| `potentiometer_read_cb` | 0 | `CONTROL_FAMILY_POTENTIOMETER` | 0-100 | 0 |

---

## Detalles de los callbacks

### `button_read_cb`

**Protección:** `ESP3D_HARDWARE_BUTTONS_FEATURE`  
**Gestiona:** 3 botones pulsadores (índices 0, 1, 2)  
**Tipo de indev de LVGL:** `LV_INDEV_TYPE_BUTTON`

El callback utiliza detección completa de flancos en los tres botones dentro de un único sondeo (poll) de LVGL. Procesa de forma deliberada **todos los flancos de liberación antes que todos los flancos de pulsación** para evitar perder transiciones cuando ambos ocurren en la misma ventana de sondeo.

#### Variables de estado

| Variable | Función |
|---|---|
| `last_states[3]` | Estado anterior de cada botón (detección de flancos) |
| `button_consumed_for_wakeup[3]` | Marca una pulsación que provocó un despertar — su liberación emparejada también se suprime |
| `press_start_time[3]` | Marca de tiempo (ms) del inicio de cada pulsación, usada para calcular `press_duration` al liberar |
| `button_events[3]` | `control_event_t` preasignado por botón; `btn_id` = 0/1/2, `family_id` = `CONTROL_FAMILY_BUTTONS` |

#### Flujo del proceso

```mermaid
flowchart TD
    A["button_read_cb invocado"] --> B["phy_buttons_read(states[3])"]
    B -- "ESP_ERR" --> Z["return - sin eventos"]
    B -- "ESP_OK" --> C

    C["Pasada 1: buscar RELEASE en todos los botones\nlast=pressed AND current=released"] --> D{{"¿Se encontró una transición\npara el botón i?"}}
    D -- "sí" --> E{"consumed_for_wakeup[i]?"}
    E -- "sí" --> F["Limpiar marca\nOmitir el evento de liberación"]
    E -- "no" --> G["activity_process_event()\nCalcular press_duration\nEnviar LV_EVENT_RELEASED con control_event_t"]
    D -- "no" --> H["Continuar al Paso 2"]
    F --> H
    G --> H

    H["Pass 2: scan all buttons for PRESS\nlast=released AND current=pressed"] --> I{{"Transition found\nfor button i?"}}
    I -- "sí" --> J{"activity_process_event()\nreturns true?"}
    J -- "true (activo)" --> K["Record press_start_time\nSend LV_EVENT_PRESSED with control_event_t"]
    J -- "false (despertar)r)" --> L["Set consumed_for_wakeup[i]=true\nSuppress event"]
    I -- "no" --> M["Fin"]
    K --> M
    L --> M
```

#### Eventos enviados

| Evento de LVGL | Condición |
|---|---|
| `LV_EVENT_PRESSED` | Flanco de subida, el sistema ya estaba activo |
| `LV_EVENT_RELEASED` | Flanco de bajada, la pulsación no fue un despertar |

---

### `encoder_read_cb`

**Protección:** `ESP3D_HARDWARE_ENCODER_FEATURE`  
**Gestiona:** Un único codificador rotatorio en cuadratura (basado en PCNT del ESP32)  
**Tipo de indev de LVGL:** `LV_INDEV_TYPE_ENCODER`

El controlador del codificador acumula los conteos de pulsos entre sondeos. Este callback convierte el conteo acumulado en eventos `LV_EVENT_KEY` limitados mediante un sistema de velocidad adaptativa que reduce la latencia en los giros rápidos y sigue filtrando el ruido a velocidades bajas.

#### Umbrales de velocidad adaptativa

| `time_since_last` | `min_interval` aplicado | Efecto |
|---|---|---|
| >= `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms | Giro lento — filtrado relajado |
| >= `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms | Giro normal |
| >= `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms | Giro rápido |
| < `ENCODER_SPEED_THRESHOLD_FAST_MS` | 10 ms | Muy rápido — supresión mínima |

Se generan como máximo **5 eventos** por ciclo de sondeo para evitar la saturación de la cola de LVGL durante los giros rápidos.

#### Flujo del proceso

```mermaid
flowchart TD
    A["encoder_read_cb invocado"] --> B["phy_encoder_read(&clicks)"]
    B -- "clicks == 0" --> Z["data->RELEASED, return"]
    B -- "clicks != 0" --> C

    C["Limitador de actividad: ventana de 100 ms"] --> D{"activity_process_event()\n¿despertar?"}
    D -- "despertar (false)" --> Z2["Ignorar todos los eventos del codificador\ndata->RELEASED, return"]
    D -- "activo (true)" --> E

    E["time_since_last = now - last_output_time"] --> F{"< 10 ms?"}
    F -- "sí" --> Z3["Omitir: demasiado rápido\ndata->RELEASED, return"]
    F -- "no" --> G

    G["Seleccionar min_interval\nsegún time_since_last"] --> H{"time_since_last\n>= min_interval?"}
    H -- "no" --> Z4["Omitir\ndata->RELEASED, return"]
    H -- "sí" --> I

    I["Aplicar la bandera ENCODER_INVERT_ROTATION\nstep = +/-1, key = LV_KEY_RIGHT/LEFT\nevents_to_send = min(abs_clicks, 5)"] --> J["Bucle: enviar N x LV_EVENT_KEY\ncon control_event_t.steps = step"]
    J --> K["Actualizar last_output_time después de cada evento"]
```

#### Eventos enviados

| Evento LVGL | `data->key` | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_KEY` (horario) | `LV_KEY_RIGHT` | +1 |
| `LV_EVENT_KEY` (antihorario) | `LV_KEY_LEFT` | -1 |

---

### `switch_read_cb`

**Protección:** `ESP3D_HARDWARE_SWITCH_FEATURE`  
**Gestiona:** selector de 4 posiciones (índices 0, 1, 2, 3)  
**Tipo indev de LVGL:** `LV_INDEV_TYPE_BUTTON`

El selector de posiciones codifica una posición física como exactamente un GPIO activo entre cuatro. El callback valida la lectura, rechaza estados no válidos (por ejemplo, varias posiciones activas simultáneamente durante el rebote mecánico) y genera un evento de pulsación al cambiar de posición y un evento de liberación cuando la posición anterior deja de estar activa.

> **Importante:** los estados no válidos (`ESP_ERR_INVALID_RESPONSE`) se descartan silenciosamente *sin* llamar a `activity_process_event()`. Esto evita despertadas espurias de la pantalla durante las transiciones mecánicas del interruptor.

#### Flujo de procesamiento

```mermaid
flowchart TD
    A["switch_read_cb invocado"] --> B["phy_switch_read(states[4])"]
    B -- "ESP_ERR_INVALID_RESPONSE" --> W["Registrar advertencia\nNO disparar actividad\nreturn"]
    B -- "Otro ESP_ERR" --> E2["Registrar error, return"]
    B -- "ESP_OK" --> C

    C["Buscar RELEASE\nlast=true AND current=false"] --> D{{"¿Posición i liberada?"}}
    D -- "sí" --> F["Enviar LV_EVENT_SWITCH_RELEASED\nlast_states[i]=false\nreturn"]
    D -- "sin coincidencia" --> G

    G["Buscar PRESS\nlast=false AND current=true"] --> H{{"¿Se pulsó la posición i?"}}
    H -- "sí" --> I["activity_process_event()\nSend LV_EVENT_SWITCH_PRESSED\nlast_states[i]=true\nreturn"]
    H -- "sin coincidencia" --> Z["Sin cambios"]
```

#### Eventos emitidos (códigos personalizados registrados en tiempo de ejecución)

| Evento de LVGL | Registrado por |
|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `control_events_init()` mediante `lv_event_register_id()` |
| `LV_EVENT_SWITCH_RELEASED` | `control_events_init()` mediante `lv_event_register_id()` |

---

### `potentiometer_read_cb`

**Guardia:** `ESP3D_HARDWARE_POTENTIOMETER_FEATURE`  
**Gestiona:** Un único potenciómetro analógico en un canal ADC del ESP32  
**Tipo de indev de LVGL:** `LV_INDEV_TYPE_POINTER`

El potenciómetro proporciona una lectura ADC continua de 12 bits (0–4095) mapeada a un rango entero de 0–100. Las lecturas del ADC contienen ruido térmico y eléctrico que puede oscilar alrededor de una posición mecánica estable. El callback utiliza un umbral adaptativo que se endurece durante el uso activo y se relaja durante la inactividad para separar el movimiento real del ruido.

#### Lógica del umbral adaptativo

| Condición | Umbral | Justificación |
|---|---|---|
| Tras `POT_INACTIVITY_THRESHOLD_MS` de inactividad | `POT_WAKE_THRESHOLD_MAPPED` (alto) | El ruido en reposo no debe despertar la pantalla |
| Cambio de dirección (uso activo) | 1 | Detectar los cambios de dirección de inmediato para una interfaz receptiva |
| Descenso (de 100 a 0) durante el uso activo | 2 | Ligeramente más sensible al bajar |
| Ascenso (de 0 a 100) durante el uso activo | 3 | Umbral estándar al subir |

#### Flujo del proceso

```mermaid
flowchart TD
    A["potentiometer_read_cb invocado"] --> B["phy_potentiometer_read(&adc_value)"]
    B -- "ESP_ERR_INVALID_RESPONSE\nno driver-level change" --> Z["data->RELEASED, retornar"]
    B -- "Otro ESP_ERR" --> E2["Log error\ndata->RELEASED, return"]
    B -- "ESP_OK" --> C

    C["mapped = adc_value x 100 / 4095"] --> D{"First read\ninitialization?"}
    D -- "sí" --> INIT["Store last_mapped_value = mapped\nStore last_activity_time = now\nReturn RELEASED"]
    D -- "no" --> E

    E["delta = mapped - last_mapped_value\nDetect direction change"] --> F

    F{"¿Inactivo > POT_INACTIVITY_THRESHOLD_MS?"}
    F -- "sí" --> G["threshold = POT_WAKE_THRESHOLD_MAPPED"]
    F -- "no" --> H{"¿Se ha cambiado la dirección?"}
    H -- "sí" --> I["threshold = 1"]
    H -- "no, delta < 0" --> J["threshold = 2"]
    H -- "no, delta >= 0" --> K["threshold = 3"]

    G & I & J & K --> L{"abs(delta) >= threshold?"}
    L -- "no" --> Z2["data->RELEASED"]
    L -- "sí" --> M["Actualizar last_activity_time\nactivity_process_event()\ncontrol_event_t.steps = mapped\nEnviar LV_EVENT_POTENTIOMETER_CHANGED\nActualizar last_mapped_value + dirección"]
```

#### Eventos enviados (códigos personalizados registrados en tiempo de ejecución)

| Evento de LVGL | Registrado por | `control_event_t.steps` |
|---|---|---|
| `LV_EVENT_POTENTIOMETER_CHANGED` | `control_events_init()` mediante `lv_event_register_id()` | Valor mapeado 0–100 |

---

## Integración con Activity Manager

Cada callback se integra con `activity_process_event()` del componente `esp3d_activity_manager`. La función restablece al mismo tiempo el temporizador de inactividad **y** devuelve un valor booleano que indica si el sistema ya estaba activo:

- `true` — el sistema estaba activo; procesar el evento con normalidad y reenviarlo a la interfaz.
- `false` — este evento *provocó* el despertar; consumirlo en silencio, sin reenviarlo a la interfaz.

```mermaid
sequenceDiagram
    participant LVGL as tick de LVGL
    participant CB as Callback de entrada
    participant AM as activity_manager
    participant SCR as Pantalla activa

    Note over LVGL,SCR: Temporizador de pantalla - pantalla en reposo
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: false (estaba en reposo, ahora despierta)
    CB->>CB: marcar el evento como consumed_for_wakeup
    CB-->>LVGL: data->RELEASED (evento suprimido)

    Note over LVGL,SCR: Uso activo normal
    LVGL->>CB: poll read_cb
    CB->>AM: activity_process_event()
    AM-->>CB: true (ya activo)
    CB->>SCR: lv_obj_send_event(screen, LV_EVENT_*, &control_event_t)
    SCR-->>CB: LV_RES_OK
```

El callback del interruptor **no** llama a `activity_process_event()` en estados no válidos, lo que evita despertares provocados por ruido durante el rebote mecánico.

---

## Resumen del registro de indevs en LVGL

La siguiente tabla resume cómo se configura cada indev dentro de `init_lvgl()`. Los indevs de botón e interruptor usan coordenadas de punto ficticias `{-1, -1}` porque el enrutamiento de eventos se realiza de forma manual mediante `lv_obj_send_event()`, evitando las pruebas de impacto interno de LVGL de botón a punto.

| Identificador de indev | `lv_indev_type_t` | `read_cb` | Configuración adicional |
|---|---|---|---|
| `button_indev` | `LV_INDEV_TYPE_BUTTON` | `button_read_cb` | `button_points[3]` todos establecidos en `{-1, -1}` |
| `encoder_indev` | `LV_INDEV_TYPE_ENCODER` | `encoder_read_cb` | — |
| `switch_indev` | `LV_INDEV_TYPE_BUTTON` | `switch_read_cb` | `switch_points[4]` todos establecidos en `{-1, -1}` |
| `potentiometer_indev` | `LV_INDEV_TYPE_POINTER` | `potentiometer_read_cb` | — |

---

## Guardas de funciones en tiempo de compilación

Cada callback y su registro de indev correspondiente están envueltos individualmente en guardas de funciones, lo que permite compilar el destino `pibot_pendant_v1_0` con cualquier subconjunto de entradas físicas activado.

```mermaid
graph LR
    subgraph Guards["Guardas de funciones - CMakeLists.txt"]
        F1["ESP3D_HARDWARE_BUTTONS_FEATURE"]
        F2["ESP3D_HARDWARE_ENCODER_FEATURE"]
        F3["ESP3D_HARDWARE_SWITCH_FEATURE"]
        F4["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"]
    end

    F1 --> BRC["button_read_cb\n+ registro de button_indev"]
    F2 --> ERC["encoder_read_cb\n+ registro de encoder_indev"]
    F3 --> SRC["switch_read_cb\n+ registro de switch_indev"]
    F4 --> PRC["potentiometer_read_cb\n+ registro de potentiometer_indev"]
```

---

## Contexto de la secuencia de inicialización

Estos callbacks se registran como último paso de hardware dentro de `init_lvgl()`, que a su vez se llama cerca del final de `board_init()`. `control_events_init()` debe ejecutarse *después* de `init_lvgl()` porque `lv_event_register_id()` requiere que LVGL esté inicializado primero.

```mermaid
sequenceDiagram
    participant APP as app_main / ESP3DX::begin()
    participant BI as board_init()
    participant DISP as Controlador de pantalla
    participant PHY as Controladores phy_*
    participant IL as init_lvgl()
    participant CE as control_events_init()

    APP->>BI: board_init()
    BI->>BI: activity_manager_init()
    BI->>DISP: backlight_configure() + ili9341_spi_configure()
    BI->>BI: init_touch_controller()         [if TOUCH_FEATURE]
    BI->>PHY: phy_buttons_configure()        [if BUTTONS]
    BI->>PHY: phy_encoder_configure()        [if ENCODER]
    BI->>PHY: phy_switch_configure()         [if SWITCH]
    BI->>PHY: phy_potentiometer_configure()  [if POTENTIOMETER]
    BI->>PHY: buzzer_configure()             [if BUZZER]
    BI->>IL: init_lvgl()
    Note over IL: Registra button_read_cb,<br/>encoder_read_cb,<br/>switch_read_cb,<br/>potentiometer_read_cb<br/>como callbacks de lectura indev de LVGL
    IL-->>BI: ESP_OK
    BI->>CE: control_events_init()
    Note over CE: lv_event_register_id() para<br/>LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED
    CE-->>BI: hecho
    BI-->>APP: ESP_OK
```

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Módulo principal — orquestación de `board_init()`, descripción general de todas las placas |
| [bsp_board_initialization_lvgl.md](bsp_board_initialization_lvgl.md) | Hermano — implementación de `init_lvgl()`; dónde se registran estos callbacks |
| [bsp_board_initialization_display.md](bsp_board_initialization_display.md) | Hermano — `lvgl_flush_cb`, `notify_lvgl_flush_ready`, canalización de la pantalla |
| [bsp_board_initialization_touch.md](bsp_board_initialization_touch.md) | Hermano — `touch_read_cb`, `init_touch_controller()` |
| [bsp_physical_inputs.md](bsp_physical_inputs.md) | Capa de controlador físico: `phy_buttons`, `phy_encoder`, `phy_potentiometer`, `phy_switch` |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Tipo `control_event_t`, `control_events_init()`, IDs de eventos personalizados de LVGL |
