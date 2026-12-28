---
title: "Módulo de entradas físicas"
---

# Módulo de entradas físicas

## Introducción

El módulo **physical_inputs** proporciona controladores de hardware de bajo nivel para los dispositivos de entrada discretos y no táctiles que se utilizan en las placas de mandos CNC. Es el único submódulo de la capa BSP que se ocupa exclusivamente de los controles mecánicos accionados por el usuario: pulsadores, un codificador rotatorio en cuadratura, un selector conmutador de varias posiciones y un potenciómetro analógico.

Cada controlador es autónomo: expone un ciclo de vida de **configure / read / deinit** y permanece independiente de la placa. El cableado específico de cada placa (números de GPIO, canales ADC, política de pull-up, tiempos de rebote, etc.) se inyecta en tiempo de ejecución mediante estructuras de configuración tipadas, lo que mantiene el código del controlador compartido entre todas las variantes de placa admitidas.

El módulo se encuentra en:

```
hardware/common/drivers/
├── phy_buttons/
│   ├── phy_buttons_config.h        ← configuration type
│   └── phy_buttons.h / .c          ← implementation
├── phy_encoder/
│   ├── phy_encoder_config.h        ← configuration type
│   └── phy_encoder.h / .c          ← implementation (PCNT-based)
├── phy_potentiometer/
│   ├── phy_potentiometer_config.h  ← configuration type
│   └── phy_potentiometer.h / .c    ← implementation (ADC oneshot)
└── phy_switch/
    ├── phy_switch_config.h         ← configuration type
    └── phy_switch.h / .c           ← implementation
```

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph physical_inputs["physical_inputs - hardware/common/drivers"]
        BTN["phy_buttons\nGPIO + antirrebote\n3 botones pulsadores"]
        ENC["phy_encoder\nESP-IDF PCNT\ndecodificación en cuadratura"]
        POT["phy_potentiometer\nADC one-shot\nposición del cursor"]
        SWT["phy_switch\nGPIO + antirrebote\nselector de 4 posiciones"]
    end

    subgraph bsp["Capa BSP - boards/pibot_pendant_v1_0/components/bsp"]
        BI["board_init()\ninit_lvgl()"]
        BRC["button_read_cb()"]
        ERC["encoder_read_cb()"]
        PRC["potentiometer_read_cb()"]
        SRC["switch_read_cb()"]
    end

    subgraph lvgl_indev["Capa de dispositivos de entrada LVGL"]
        BTN_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(botones)"]
        ENC_INDEV["lv_indev\nLV_INDEV_TYPE_ENCODER"]
        POT_INDEV["lv_indev\nLV_INDEV_TYPE_POINTER\n(potenciómetro)"]
        SWT_INDEV["lv_indev\nLV_INDEV_TYPE_BUTTON\n(interruptor)"]
    end

    subgraph events["Sistema de eventos de control"]
        CE["control_event_t\nDescriptor unificado de eventos"]
        CEI["control_events_init()\nCódigos de eventos LVGL personalizados"]
    end

    SCR["Pantalla activa\nlv_screen_active()"]

    BTN -->|"phy_buttons_read()"| BRC
    ENC -->|"phy_encoder_read()"| ERC
    POT -->|"phy_potentiometer_read()"| PRC
    SWT -->|"phy_switch_read()"| SRC

    BRC --> BTN_INDEV
    ERC --> ENC_INDEV
    PRC --> POT_INDEV
    SRC --> SWT_INDEV

    BTN_INDEV -->|"LV_EVENT_PRESSED / RELEASED\n+ control_event_t"| SCR
    ENC_INDEV -->|"LV_EVENT_KEY\n+ control_event_t"| SCR
    POT_INDEV -->|"LV_EVENT_POTENTIOMETER_CHANGED\n+ control_event_t"| SCR
    SWT_INDEV -->|"LV_EVENT_SWITCH_PRESSED / RELEASED\n+ control_event_t"| SCR

    BI -->|"phy_buttons_configure()"| BTN
    BI -->|"phy_encoder_configure()"| ENC
    BI -->|"phy_potentiometer_configure()"| POT
    BI -->|"phy_switch_configure()"| SWT
    BI --> CEI
    CEI --> CE
```

---

## Descripción de los componentes

### 1. `phy_buttons` — Botones pulsadores físicos

**Archivos:** `phy_buttons_config.h`, `phy_buttons.h`, `phy_buttons.c`

Gestiona hasta **3 botones pulsadores independientes** conectados a pines GPIO. El controlador gestiona internamente el rebote y la polaridad del nivel activo, y expone una sencilla interfaz de lectura mediante una matriz de booleanos.

#### Estructura de configuración

```c
typedef struct {
    gpio_num_t button_pins[3]; // GPIO pins for the 3 buttons
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
    bool       active_low;      // true = pressed when GPIO reads 0
} phy_buttons_config_t;
```

| Campo              | Tipo         | Descripción                                            |
|--------------------|--------------|--------------------------------------------------------|
| `button_pins[3]`   | `gpio_num_t` | Números de GPIO, uno por botón (índice 0–2)            |
| `pullups_enabled`  | `bool`       | Habilita las resistencias de pull-up internas de ESP-IDF |
| `debounce_ms`      | `uint32_t`   | Filtro de rebote de contacto, normalmente 20–50 ms     |
| `active_low`       | `bool`       | `true` para botones conectados a GND; `false` para el lado de VCC |

#### API

| Función | Descripción |
|---|---|
| `phy_buttons_configure(const phy_buttons_config_t *)` | Inicializa los pines GPIO y el estado del rebote |
| `phy_buttons_read(bool states[3])` | Rellena `states[]` con el estado actual pulsado/soltado |
| `phy_buttons_deinit(void)` | Libera los recursos GPIO |

---

### 2. `phy_encoder` — Codificador rotatorio cuadratural

**Archivos:** `phy_encoder_config.h`, `phy_encoder.h`, `phy_encoder.c`

Implementa un decodificado cuadratural acelerado por hardware mediante el periférico **PCNT (Pulse Counter)** de ESP-IDF. Dos canales PCNT decodifican ambos bordes de ambas señales de fase (**resolución 4×**). Desde a14 el contador se lee como posición absoluta mediante un temporizador de muestreo de 10 ms (véase más abajo), por lo que nunca se pierde una rotación rápida.

#### Estructura de configuración

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool       pullups_enabled;     // Enable internal pull-ups
    uint32_t   debounce_us;         // Informational; hardware uses pcnt_glitch_ns
    uint32_t   min_step_interval_us;// Reserved — not used in PCNT mode
    uint32_t   steps_per_rev;       // Mechanical steps per revolution
    int32_t    pcnt_high_limit;     // PCNT upper bound before auto-reset
    int32_t    pcnt_low_limit;      // PCNT lower bound before auto-reset
    uint32_t   pcnt_glitch_ns;      // Hardware glitch filter threshold in nanoseconds
} phy_encoder_config_t;
```

| Campo | Descripción |
|---|---|
| `pin_a` / `pin_b` | Conexiones GPIO de las fases A y B (par de señales en cuadratura) |
| `steps_per_rev` | Lo usan las capas superiores para convertir clics brutos → revoluciones |
| `pcnt_high_limit` / `pcnt_low_limit` | Límites del contador de hardware; en cada desbordamiento el acumulador del controlador (`accum_count`) suma el límite, de modo que la posición informada sigue siendo absoluta |
| `pcnt_glitch_ns` | Antirrebote de hardware; el valor predeterminado de 500 ns equilibra el rechazo de ruido frente a la sensibilidad |

#### Modelo de muestreo (a14)

El controlador se reescribió para el avance manual con la rueda de mano ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)):

- **Posición absoluta, que nunca se borra.** La unidad PCNT se crea con `accum_count`: el controlador suma el límite alto / bajo a un acumulador interno cuando el contador de hardware desborda, por lo que `pcnt_unit_get_count()` devuelve una posición absoluta y el contador nunca hay que borrarlo (al borrarlo se perdían los pulsos que llegaban entre medias). Los puntos de vigilancia en los límites están solo para que `accum_count` vea los desbordamientos; la antigua ISR + cola de FreeRTOS ha desaparecido.
- **Muestreado cada 10 ms por un `esp_timer`** (`SAMPLE_PERIOD_US`), de forma independiente al bucle de LVGL, que puede retrasarse 100–300 ms mientras redibuja la pantalla. El temporizador convierte pulsos en clics (`PULSES_PER_DETENT` = 4, decodificación 4×) con una división entera redondeada al clic más cercano, por lo que un jitter de ±1 pulso en reposo nunca altera el conteo.
- **Velocidad** = número de clics en una ventana deslizante de 10 muestras (100 ms), en clics por segundo.
- Los valores que escribe el temporizador están alineados a 32 bits (atómicos en Xtensa) y los leen las demás tareas sin bloqueo.

#### API

| Función | Descripción |
|---|---|
| `phy_encoder_configure(const phy_encoder_config_t *)` | Inicializa la unidad PCNT (ambos canales, `accum_count`, puntos de vigilancia de los límites), restablece las posiciones y la ventana de velocidad y arranca el temporizador de muestreo |
| `phy_encoder_read(int32_t *steps)` | Clics desde la llamada anterior (posición absoluta actual − posición devuelta por la llamada anterior): no se pierde nada entre llamadas. Lo usa el dispositivo de entrada de LVGL |
| `phy_encoder_get_total_steps(int32_t *total_steps)` | Posición absoluta en clics desde la inicialización (nunca se borra) |
| `phy_encoder_get_read_position(int32_t *position)` | Posición absoluta en el momento de la última llamada a `phy_encoder_read()` (a14) |
| `phy_encoder_get_speed(uint32_t *speed)` | Velocidad de rotación en clics/s sobre la ventana de 100 ms (a14) |
| `phy_encoder_reset_steps(void)` | Descarta los clics que `phy_encoder_read()` aún no ha devuelto; la posición absoluta se conserva (otros consumidores la siguen) |
| `phy_encoder_get_config(phy_encoder_config_t *)` | Copia la configuración actual hacia fuera |
| `phy_encoder_deinit(void)` | Detiene primero el temporizador de muestreo y después detiene, deshabilita y elimina la unidad PCNT |

#### Decodificación en cuadratura 4× — configuración de los canales

```mermaid
graph LR
    subgraph ChanA["PCNT Canal A  (flancos en pin_a, nivel en pin_b)"]
        A1["Rising edge → +1\nwhen pin_b = LOW"]
        A2["Falling edge → −1\nwhen pin_b = LOW"]
        A3["INVERSE action\nwhen pin_b = HIGH"]
    end
    subgraph ChanB["PCNT Canal B  (flancos en pin_b, nivel en pin_a)"]
        B1["Rising edge → +1\nwhen pin_a = HIGH"]
        B2["Falling edge → −1\nwhen pin_a = HIGH"]
        B3["INVERSE action\nwhen pin_a = LOW"]
    end
    formula["4 PCNT counts = 1 logical click\ndetents = pulses_to_detents(absolute count)"]
```

Cada flanco en cualquiera de los dos canales contribuye al conteo. El temporizador de muestreo de 10 ms convierte el conteo absoluto de PCNT en detentes (`pulses_to_detents()`: 4 pulsos por detente, redondeado al detente más cercano), y `phy_encoder_read()` devuelve la diferencia con la posición que devolvió la última vez:

```c
*steps        = position - read_position;  // detents since the last read
read_position = position;
```

---

### 3. `phy_potentiometer` — Potenciómetro analógico

**Archivos:** `phy_potentiometer_config.h`, `phy_potentiometer.h`, `phy_potentiometer.c`

Lee una señal de posición continua de un potenciómetro resistivo mediante la API **ADC oneshot** de ESP-IDF. El valor ADC sin procesar de 12 bits se promedia opcionalmente con varias muestras para reducir el ruido antes de devolverse a quien lo llama.

#### Estructura de configuración

```c
typedef struct {
    gpio_num_t      pin;             // GPIO pin connected to wiper
    adc_channel_t   channel;         // ADC channel number
    adc_bitwidth_t  width;           // ADC resolution (typically ADC_BITWIDTH_12)
    adc_atten_t     atten;           // Input voltage range (attenuation)
    bool            filter_enabled;  // Enable sample averaging
    uint32_t        filter_samples;  // Number of samples to average
} phy_potentiometer_config_t;
```

| Campo | Descripción |
|---|---|
| `channel` | Asignado desde `pin` mediante asignaciones de canal ADC específicas de cada placa |
| `width` | `ADC_BITWIDTH_12` → rango sin procesar 0–4095 |
| `atten` | `ADC_ATTEN_DB_11` → escala completa ≈ 3.3 V (el más común) |
| `filter_enabled` / `filter_samples` | Promediado de varias muestras; reduce el ruido del ADC a costa de la latencia |

#### API

| Función | Descripción |
|---|---|
| `phy_potentiometer_configure(const phy_potentiometer_config_t *)` | Inicializa el manejador de ADC oneshot y la calibración del canal |
| `phy_potentiometer_read(uint32_t *value)` | Lee el valor sin procesar del ADC (0–4095); devuelve `ESP_ERR_INVALID_RESPONSE` si el cambio está por debajo del umbral del controlador |
| `phy_potentiometer_deinit(void)` | Elimina el manejador de ADC oneshot |

---

### 4. `phy_switch` — Interruptor selector de 4 posiciones

**Archivos:** `phy_switch_config.h`, `phy_switch.h`, `phy_switch.c`

Decodifica un **interruptor selector rotatorio de 3 cables y 4 posiciones** en el que cada posición del interruptor activa una combinación única de 3 entradas GPIO. El controlador valida que el patrón de bits de GPIO sea un estado válido conocido antes de informar de una posición, y devuelve `ESP_ERR_INVALID_RESPONSE` durante los estados de transición mecánica.

#### Estructura de configuración

```c
typedef struct {
    gpio_num_t pins[3];        // Three GPIO pins encoding the 4 positions
    bool       pullups_enabled; // Enable internal pull-up resistors
    uint32_t   debounce_ms;     // Debounce time in milliseconds
} phy_switch_config_t;
```

| Campo | Descripción |
|---|---|
| `pins[3]` | Cada pin codifica un bit del estado de 4 posiciones |
| `pullups_enabled` | Habilita las resistencias de pull-up de GPIO (el cursor conecta un pin a GND en cada posición) |
| `debounce_ms` | Evita transiciones espurias durante el cambio de contacto mecánico |

#### API

| Función | Descripción |
|---|---|
| `phy_switch_configure(const phy_switch_config_t *)` | Inicializa los pines de GPIO |
| `phy_switch_read(bool states[4])` | Rellena `states[]` con el estado decodificado de 4 posiciones; devuelve `ESP_ERR_INVALID_RESPONSE` para patrones de pines no válidos |
| `phy_switch_deinit(void)` | Libera los recursos de GPIO |

> **Importante:** El `switch_read_cb` del BSP trata `ESP_ERR_INVALID_RESPONSE` como una operación nula silenciosa y **no** llama a `activity_process_event()` para estados no válidos. Esto evita despertares fantasma de la pantalla durante el rebote de los contactos mecánicos entre posiciones.

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant HW as Hardware (GPIO / ADC / PCNT)
    participant DRV as Driver phy_*
    participant CB as *_read_cb (BSP)
    participant ACT as activity_manager
    participant LVGL as Temporizador indev de LVGL (~10 ms)
    participant SCR as Pantalla activa

    LVGL->>CB: tick de sondeo
    CB->>DRV: phy_*_read()
    DRV->>HW: leer GPIO / contador PCNT / ADC
    HW-->>DRV: valor sin procesar
    DRV-->>CB: estado procesado / delta

    alt Entrada cambiada (se superó el umbral)
        CB->>ACT: activity_process_event()
        ACT-->>CB: true = normal / false = despertar
        alt Funcionamiento normal
            CB->>SCR: lv_obj_send_event(active_screen, EVENT_CODE, &control_event_t)
            SCR-->>CB: LV_RES_OK
        else Ciclo de despertar (la pantalla estaba en suspensión)
            CB-->>LVGL: Consumir el evento en silencio, sin reenvío a la interfaz
        end
    else Sin cambios o estado no válido
        CB-->>LVGL: LV_INDEV_STATE_RELEASED
    end
```

---

## Sistema de eventos de control

Los cuatro tipos de entrada física comparten un descriptor de evento unificado que se pasa como `user_data` en los callbacks de eventos de LVGL:

```c
// boards/pibot_pendant_v1_0/components/bsp/control_event.h
typedef struct {
    lv_indev_t      *indev;          // LVGL input device handle (set per callback)
    uint32_t         btn_id;         // Button/switch position index (0-based)
    lv_indev_type_t  type;           // LVGL indev type of the source
    control_family_t family_id;      // CONTROL_FAMILY_BUTTONS | CONTROL_FAMILY_ENCODER
                                     // | CONTROL_FAMILY_POTENTIOMETER | CONTROL_FAMILY_SWITCH
    int32_t          steps;          // Encoder: ±1 per click; Pot: mapped 0–100 value
    uint32_t         press_duration; // Buttons: ms held before release; others: 0
} control_event_t;
```

Las instancias estáticas `control_event_t` se declaran por callback (no se asignan en el heap por evento), lo que evita cualquier asignación dinámica en la ruta crítica de sondeo.

### Códigos de evento personalizados de LVGL

Dos códigos de evento adicionales de LVGL se registran al inicio mediante `control_events_init()` (llamada al final de `board_init()`):

| Código de evento | Callback de origen | Significado |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `switch_read_cb` | El interruptor ha pasado a una nueva posición válida |
| `LV_EVENT_SWITCH_RELEASED` | `switch_read_cb` | El interruptor abandona una posición (en transición) |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `potentiometer_read_cb` | El valor del cursor ha cambiado más allá del umbral adaptativo |

Códigos de evento estándar de LVGL utilizados para las entradas restantes:

| Código de evento | Callback de origen | Significado |
|---|---|---|
| `LV_EVENT_PRESSED` | `button_read_cb` | Botón pulsado |
| `LV_EVENT_RELEASED` | `button_read_cb` | Botón liberado (lleva `press_duration`) |
| `LV_EVENT_KEY` | `encoder_read_cb` | Codificador girado: `LV_KEY_LEFT` o `LV_KEY_RIGHT` |

---

## Integración con LVGL

Cada entrada física se registra como un **dispositivo de entrada de LVGL** (`lv_indev_t`) dentro de `init_lvgl()`, protegido por una marca de funcionalidad en tiempo de compilación:

```mermaid
graph TD
    subgraph init_lvgl["init_lvgl() - registro condicional de indev"]
        T["ESP3D_TOUCH_FEATURE"]                 --> TI["lv_indev  TYPE_POINTER\ntouch_read_cb  (sondeo de 10 ms)"]
        B["ESP3D_HARDWARE_BUTTONS_FEATURE"]       --> BI["lv_indev  TYPE_BUTTON\nbutton_read_cb  (3 puntos virtuales)"]
        E["ESP3D_HARDWARE_ENCODER_FEATURE"]       --> EI["lv_indev  TYPE_ENCODER\nencoder_read_cb"]
        S["ESP3D_HARDWARE_SWITCH_FEATURE"]        --> SI["lv_indev  TYPE_BUTTON\nswitch_read_cb  (4 puntos virtuales)"]
        P["ESP3D_HARDWARE_POTENTIOMETER_FEATURE"] --> PI["lv_indev  TYPE_POINTER\npotentiometer_read_cb"]
    end
```

> ⚠️ **Seguridad de hilos de LVGL:** todas las funciones `*_read_cb` se ejecutan en el **núcleo 1** dentro de la tarea de temporizador de LVGL. Nunca deben bloquear, nunca deben realizar asignación dinámica en la ruta crítica y deben completarse con rapidez. La tarea de LVGL debe permanecer receptiva en todo momento — consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para conocer las restricciones globales de LVGL.

### Codificador: limitación de velocidad adaptativa

El callback del codificador aplica un limitador adaptativo a la velocidad antes de despachar `LV_EVENT_KEY` para evitar que LVGL se sature durante una rotación rápida:

| Tiempo desde el último evento despachado | Intervalo mínimo de despacho |
|---|---|
| ≥ `ENCODER_SPEED_THRESHOLD_SLOW_MS` | 80 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_NORMAL_MS` | 40 ms |
| ≥ `ENCODER_SPEED_THRESHOLD_FAST_MS` | 20 ms |
| < umbral rápido | 10 ms |

Además, los eventos por ciclo de sondeo se limitan a `max_events_per_call = 5`. La dirección se invierte opcionalmente mediante la marca de compilación `ENCODER_INVERT_ROTATION`.

### Potenciómetro: umbral adaptativo

El callback del potenciómetro utiliza una estrategia de histéresis para distinguir la entrada real del usuario del ruido del ADC. Los valores brutos del ADC (0–4095) se mapean linealmente a 0–100 antes de aplicar el umbral:

| Condición | Umbral de cambio mapeado |
|---|---|
| Tras `POT_INACTIVITY_THRESHOLD_MS` de silencio | `POT_WAKE_THRESHOLD_MAPPED` (alto) |
| Inversión de dirección durante el uso activo | 1 unidad |
| Valor descendente durante el uso activo | 2 unidades |
| Valor ascendente durante el uso activo | 3 unidades |

### Botón: consumo al despertar

Cuando una pulsación despierta el sistema desde el reposo de la pantalla, ese ciclo concreto de pulsación y liberación se consume por completo (no se reenvía a la pantalla activa):

```c
if (activity_process_event()) {
    // System was already awake — dispatch LV_EVENT_PRESSED normally
    button_consumed_for_wakeup[i] = false;
} else {
    // System just woke up — suppress this press event
    button_consumed_for_wakeup[i] = true;
}
// The subsequent LV_EVENT_RELEASED for a consumed press is also suppressed.
```

---

## Secuencia de inicialización

```mermaid
flowchart TD
    A["board_init()"] --> B["activity_manager_init()"]
    B --> C["Display driver init\n(ILI9341 SPI + backlight)"]
    C --> D{"ESP3D_TOUCH_FEATURE?"}
    D -->|Sí| E["init_touch_controller()"]
    D -->|No| F
    E --> F{"ESP3D_HARDWARE_BUTTONS_FEATURE?"}
    F -->|Sí| G["phy_buttons_configure()"]
    F -->|No| H
    G --> H{"ESP3D_HARDWARE_ENCODER_FEATURE?"}
    H -->|Sí| I["phy_encoder_configure()\nPCNT unit + 10 ms sampling timer"]
    H -->|No| J
    I --> J{"ESP3D_HARDWARE_SWITCH_FEATURE?"}
    J -->|Sí| K["phy_switch_configure()"]
    J -->|No| L
    K --> L{"ESP3D_HARDWARE_POTENTIOMETER_FEATURE?"}
    L -->|Sí| M["phy_potentiometer_configure()\nManejador de ADC oneshot"]
    L -->|No| N
    M --> N["init_lvgl()\nCrear lv_indev por cada función habilitada"]
    N --> O["control_events_init()\nRegistrar IDs de eventos personalizados de LVGL"]
    O --> P["Placa lista"]
```

---

## Matriz de compatibilidad de placas

El código del controlador de entradas físicas se comparte entre todas las placas a través de `hardware/common/drivers/`. Actualmente solo `pibot_pendant_v1_0` habilita los cuatro tipos de entrada física mediante sus banderas de función:

| Placa | Botones (3×) | Codificador | Interruptor (4 posiciones) | Potenciómetro |
|---|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — |
| `esp32_3248s035c` | — | — | — | — |
| `esp32_3248s035r` | — | — | — | — |
| `esp32s3_4827s043c` | — | — | — | — |
| `esp32s3_8048*` (paneles táctiles) | — | — | — | — |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — |
| `esp32s3_hmi43v3` | — | — | — | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — |
| `dlc32_max_lcd` | — | — | — | — |
| `fysetc_wifi_pro` | — | — | — | — |

Las placas sin entradas físicas siguen el mismo patrón `board_init`; las llamadas a `phy_*_configure()` están ausentes porque las banderas de función correspondientes están establecidas en `OFF` en su `CMakeLists.txt`.

---

## Restricciones de memoria y de tiempo real

| Controlador | Asignación de heap | Uso de interrupciones |
|---|---|---|
| `phy_buttons` | Ninguno — solo estado estático de GPIO | Ninguno |
| `phy_encoder` | `xQueueCreate(10)` una vez en el momento de `configure` | `encoder_pcnt_on_reach` se ejecuta en el ISR; solo se usa `xQueueSendFromISR` |
| `phy_potentiometer` | Manjador ADC oneshot una vez en el momento de `configure` | Ninguno |
| `phy_switch` | Ninguno — solo estado estático de GPIO | Ninguno |

**No se produce ninguna asignación dinámica** durante el funcionamiento normal (después de que `board_init` se completa). El ISR del codificador usa exclusivamente `xQueueSendFromISR`, la única llamada segura de FreeRTOS desde el contexto de ISR. Todos los callbacks de lectura del BSP usan únicamente variables locales asignadas en la pila y variables `static` para evitar la fragmentación del heap. Consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer la política de asignación de toda la plataforma.

---

## Mapa de dependencias

```mermaid
graph LR
    physical_inputs --> ESP_IDF_GPIO["ESP-IDF\ndriver/gpio.h\nbuttons + switch"]
    physical_inputs --> ESP_IDF_PCNT["ESP-IDF\ndriver/pulse_cnt.h\nencoder only"]
    physical_inputs --> ESP_IDF_ADC["ESP-IDF\nesp_adc/adc_oneshot.h\npotentiometer only"]
    physical_inputs --> FREERTOS["FreeRTOS Queue\nPCNT ISR → read task"]
    physical_inputs --> ESP3D_LOG["esp3d_log\nlogging macros"]

    BSP["BSP board_init\nboards/pibot_pendant_v1_0"] --> physical_inputs
    BSP --> LVGL_INDEV["API lv_indev de LVGL"]
    BSP --> ACT["activity_manager\ncomponents/esp3d_activity_manager"]
```

- **Controlador GPIO de ESP-IDF** — utilizado por `phy_buttons` y `phy_switch` para la E/S digital.
- **Controlador PCNT de ESP-IDF** — utilizado exclusivamente por `phy_encoder` para la decodificación de cuadratura por hardware.
- **ADC oneshot de ESP-IDF** — utilizado exclusivamente por `phy_potentiometer`.
- **Cola de FreeRTOS** — hace de puente entre la ISR de PCNT y `phy_encoder_read()` en el contexto de la tarea.
- **`esp3d_log`** — consulte [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) para el uso de macros y los niveles de registro.
- **`activity_manager`** — llamado por los callbacks del BSP (no por los controladores) para mantener la actividad de la pantalla y detectar los ciclos de despertar.
- **LVGL** — los dispositivos de entrada los registra la capa BSP, no los propios controladores. Consulte [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) y [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para ver cómo las pantallas consumen las cargas útiles de `control_event_t`.

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Cómo las pantallas de la UI consumen los dispositivos de entrada de LVGL |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Patrones de tratamiento de eventos de las pantallas y reglas de hilos de LVGL |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Cómo las entradas físicas activan las transiciones de pantalla |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | Controladores de pantalla SPI/RGB/i80 inicializados conjuntamente en `board_init` |
| [pibot-cnc-pendant-hardware-documentation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/hardware/pibot-cnc-pendant-hardware-documentation.md) | Asignación de pines GPIO, esquemas y diseño de la placa |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Restricciones del heap del ESP32 y reglas de asignación |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Uso de la macro de registro, niveles y flujo de trabajo de depuración |
