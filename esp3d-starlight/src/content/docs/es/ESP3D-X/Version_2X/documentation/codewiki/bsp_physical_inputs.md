---
title: "Entradas físicas del BSP"
---

# Entradas físicas del BSP

El módulo `bsp_physical_inputs` proporciona controladores de bajo nivel para los dispositivos de entrada física del PiBot CNC Pendant (`pibot_pendant_v1_0`). Abstrae cuatro periféricos de hardware distintos —pulsadores, un codificador rotatorio, un potenciómetro analógico y un interruptor rotatorio de 4 posiciones— en una API de configuración/lectura coherente que consume la capa BSP.

Estos controladores se sitúan en la base de la pila de entradas: gestionan el ciclo de vida de los periféricos de hardware (GPIO, PCNT, ADC) y exponen funciones de lectura sencillas. Los callbacks de inicialización de la placa del BSP adaptan esas lecturas en eventos de dispositivo de entrada de LVGL y los enrutan hacia la pantalla activa como estructuras `control_event_t` tipadas.

---

## Posición del módulo en la HAL

```mermaid
graph TD
    subgraph Application["Capa de aplicación"]
        CNC["Pantallas CNC<br/>(estado, jog, macros…)"]
    end

    subgraph BSP["Capa BSP - pibot_pendant_v1_0"]
        BINIT["board_init.c<br/>button_read_cb / encoder_read_cb<br/>potentiometer_read_cb / switch_read_cb"]
        CE["control_event_t<br/>+ eventos LVGL personalizados"]
        CTI["control_events_init()"]
    end

    subgraph PHY["bsp_physical_inputs - Controladores de entradas físicas"]
        BTN["phy_buttons<br/>Lectura GPIO con antirrebote"]
        ENC["phy_encoder<br/>Decodificación de cuadratura PCNT"]
        POT["phy_potentiometer<br/>ADC de disparo único + filtro"]
        SW["phy_switch<br/>Decodificación de posición GPIO"]
    end

    subgraph HW["Periféricos de hardware ESP32"]
        GPIO["GPIO"]
        PCNT["Unidad PCNT"]
        ADC["ADC Oneshot"]
    end

    CNC -- "LV_EVENT_PRESSED/KEY<br/>LV_EVENT_SWITCH_PRESSED/RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED" --> BINIT
    BINIT -- "phy_buttons_read()" --> BTN
    BINIT -- "phy_encoder_read()" --> ENC
    BINIT -- "phy_potentiometer_read()" --> POT
    BINIT -- "phy_switch_read()" --> SW
    BTN --> GPIO
    SW --> GPIO
    ENC --> PCNT
    POT --> ADC
    CTI --> CE
    CE --> BINIT
```

> **Alcance de la placa:** Estos controladores se utilizan exclusivamente en `pibot_pendant_v1_0`. Las placas solo táctiles (por ejemplo, `esp32s3_8048s043c`, `esp32_2432s028r`) no instancian ningún controlador `phy_*`. Consulte [bsp_board_initialization.md](bsp_board_initialization.md) para obtener el contexto completo de inicialización de la placa y [bsp_bsp_control_events.md](bsp_bsp_control_events.md) para la capa de enrutamiento de eventos.

---

## Arquitectura de componentes

```mermaid
graph LR
    subgraph bsp_physical_inputs
        subgraph phy_buttons["phy_buttons"]
            BC["phy_buttons_config.h<br/>phy_buttons_config_t"]
            BH["phy_buttons.h<br/>configurar / leer"]
        end
        subgraph phy_encoder["phy_encoder"]
            EC["phy_encoder_config.h<br/>phy_encoder_config_t"]
            EH["phy_encoder.h<br/>configurar / leer / desinicializar"]
            EI["phy_encoder.c<br/>PCNT + cola de ISR"]
        end
        subgraph phy_potentiometer["phy_potentiometer"]
            PC["phy_potentiometer_config.h<br/>phy_potentiometer_config_t"]
            PH["phy_potentiometer.h<br/>configurar / leer"]
        end
        subgraph phy_switch["phy_switch"]
            SC["phy_switch_config.h<br/>phy_switch_config_t"]
            SH["phy_switch.h<br/>configure / read / get_state"]
        end
    end

    BC --> BH
    EC --> EH
    EH --> EI
    PC --> PH
    SC --> SH
```

Cada subcontrolador sigue el mismo patrón:

| Archivo | Función |
|---|---|
| `phy_<device>_config.h` | Estructura de configuración (pines, temporización, parámetros del ADC) |
| `phy_<device>.h` | Declaraciones de la API pública |
| `phy_<device>.c` | Implementación; contiene el estado estático del hardware |

---

## Referencia de controladores

### phy_buttons — Botones pulsadores

**Archivos:** `hardware/common/drivers/phy_buttons/`

#### Configuración

```c
typedef struct {
    gpio_num_t button_pins[3];  // GPIO pins for the 3 buttons
    bool pullups_enabled;       // Enable internal pull-up resistors
    uint32_t debounce_ms;       // Debounce window (milliseconds)
    bool active_low;            // true → pressed = GPIO low
} phy_buttons_config_t;
```

#### API

| Función | Descripción |
|---|---|
| `phy_buttons_configure(config)` | Inicializa los pines GPIO según la configuración |
| `phy_buttons_read(bool states[3])` | Lee los 3 botones con antirrebote; establece `states[i] = true` al pulsarlos |

#### Notas de comportamiento
- Los tres botones se leen en una sola llamada; el BSP procesa las transiciones de pulsado y de suelto en pasadas separadas para no perder eventos de varios botones a la vez.
- `active_low = true` es el valor predeterminado de hardware en el mando CNC (los botones llevan el GPIO a GND al pulsarlos, con resistencias de pull-up activadas).

---

### phy_encoder — Codificador rotatorio

**Archivos:** `hardware/common/drivers/phy_encoder/`

#### Configuración

```c
typedef struct {
    gpio_num_t pin_a;               // Phase A GPIO
    gpio_num_t pin_b;               // Phase B GPIO
    bool pullups_enabled;           // Enable internal pull-ups
    uint32_t debounce_us;           // (reserved — PCNT glitch filter used instead)
    uint32_t min_step_interval_us;  // (reserved — adaptive throttle in BSP)
    uint32_t steps_per_rev;         // Pulses per full revolution (informational)
    int32_t pcnt_high_limit;        // PCNT counter upper wrap limit
    int32_t pcnt_low_limit;         // PCNT counter lower wrap limit
    uint32_t pcnt_glitch_ns;        // Glitch filter threshold (nanoseconds)
} phy_encoder_config_t;
```

#### API

| Función | Descripción |
|---|---|
| `phy_encoder_configure(config)` | Crea la unidad PCNT, dos canales de cuadratura, el filtro de glitches, los callbacks de punto de vigilancia y comienza el conteo |
| `phy_encoder_read(int32_t *steps)` | Devuelve los clics diferenciales desde la última llamada; limpia el contador PCNT |
| `phy_encoder_get_total_steps(int32_t *total)` | Devuelve el número absoluto de clics acumulados desde la inicialización |
| `phy_encoder_reset_steps()` | Pone a cero el contador acumulado y limpia la unidad PCNT |
| `phy_encoder_get_config(config)` | Copia la configuración activa en la estructura facilitada por el llamador |
| `phy_encoder_deinit()` | Detiene, deshabilita y elimina la unidad PCNT; libera la cola de eventos |

#### Interno: decodificación de cuadratura PCNT

```mermaid
sequenceDiagram
    participant HW as "Pines del codificador (A, B)"
    participant PCNT as "Unidad PCNT (ESP-IDF)"
    participant ISR as "encoder_pcnt_on_reach (ISR)"
    participant Q as "Cola de FreeRTOS"
    participant Read as "phy_encoder_read()"

    HW->>PCNT: Transiciones de flanco en A/B
    PCNT->>PCNT: Decodificación en cuadratura (±1 por clic, modo 4X)
    PCNT-->>ISR: Punto de vigilancia alcanzado (límite superior/inferior)
    ISR->>Q: xQueueSendFromISR(watch_point_value)
    Read->>PCNT: pcnt_unit_get_count()
    Read->>Q: Vaciar los eventos de vigilancia → restablecer si se alcanza el límite
    Read->>Read: accumulated += raw_count<br/>clicks = accumulated/4 − last_clicks
    Read->>PCNT: pcnt_unit_clear_count()
    Read-->>BSP: diferencia de clics
```

- **Modo 4X** — se cuentan ambos bordes de A y B, lo que da 4 pulsos por detente mecánica.
- **Puntos de vigilancia de límite** (`pcnt_high_limit`, `pcnt_low_limit`) activan una ISR cuando el contador se desborda; la ISR encola el evento para que `phy_encoder_read()` pueda restablecer el acumulador en la siguiente consulta.
- **Filtro de glitches** — un filtro de hardware de 500 ns (codificado de forma fija, anula `pcnt_glitch_ns`) suprime el rebote de los contactos a nivel de PCNT.
- **Prioridad de interrupción 1** se utiliza para mantener baja la latencia de la IRQ del codificador sin entrar en conflicto con periféricos de prioridad superior.

---

### phy_potentiometer — Potenciómetro analógico

**Archivos:** `hardware/common/drivers/phy_potentiometer/`

#### Configuración

```c
typedef struct {
    gpio_num_t pin;              // GPIO / ADC input pin
    adc_channel_t channel;       // ESP-IDF ADC channel
    adc_bitwidth_t width;        // ADC resolution (e.g. ADC_BITWIDTH_12)
    adc_atten_t atten;           // Input attenuation (e.g. ADC_ATTEN_DB_12)
    bool filter_enabled;         // Enable multi-sample averaging
    uint32_t filter_samples;     // Number of samples to average
} phy_potentiometer_config_t;
```

#### API

| Función | Descripción |
|---|---|
| `phy_potentiometer_configure(config)` | Inicializa el handle de ADC oneshot con el canal y la atenuación dados |
| `phy_potentiometer_read(uint32_t *value)` | Devuelve la lectura ADC en bruto (0–4095 a 12 bits); aplica un promediado de múltiples muestras cuando `filter_enabled = true` |

#### Uso en el BSP

El `potentiometer_read_cb` del BSP mapea el valor en bruto 0–4095 a 0–100 y aplica **umbrales de ruido adaptativos**:

| Condición | Umbral aplicado |
|---|---|
| Tras `POT_INACTIVITY_THRESHOLD_MS` sin cambios | `POT_WAKE_THRESHOLD_MAPPED` (alto — evita el despertado por ruido del ADC) |
| Detección de inversión de dirección (uso activo) | 1 (ultrasensible) |
| Dirección descendente (uso activo) | 2 |
| Dirección ascendente (uso activo) | 3 |

Cuando se supera un umbral, el BSP dispara `LV_EVENT_POTENTIOMETER_CHANGED` con `control_event_t.steps` establecido al valor mapeado 0–100.

El potenciómetro se utiliza como **selector de vista** en la pantalla de estado de la CNC (`status_screen.cpp`) para alternar entre las vistas de posición / override / datos del planificador. Vea [cnc_common_screens.md](cnc_shared.md) para el uso a nivel de pantalla.

---

### phy_switch — Interruptor rotatorio de 4 posiciones

**Archivos:** `hardware/common/drivers/phy_switch/`

#### Configuración

```c
typedef struct {
    gpio_num_t pins[3];      // 3 GPIO pins encoding 4 positions (binary)
    bool pullups_enabled;    // Enable internal pull-up resistors
    uint32_t debounce_ms;    // Debounce window (milliseconds)
} phy_switch_config_t;
```

#### API

| Función | Descripción |
|---|---|
| `phy_switch_configure(config)` | Inicializa los pines GPIO según la configuración |
| `phy_switch_read(bool *states)` | Decodifica la posición actual; rellena `states[4]` como one-hot (solo `states[pos] = true`); devuelve `ESP_ERR_INVALID_RESPONSE` para combinaciones de pines no válidas (ruido de transición) |
| `phy_switch_get_state(uint32_t *key_code)` | Devuelve el índice de la posición actual (0–3) |

#### Notas de comportamiento
- **3 pines GPIO → 4 posiciones** mediante codificación binaria. Las combinaciones no válidas (no son un patrón válido de 3 bits para las posiciones 0–3) devuelven `ESP_ERR_INVALID_RESPONSE`.
- El BSP ignora los devueltos no válidos sin llamar a `activity_process_event()`, evitando activaciones espurias de la pantalla durante las transiciones de posición.
- Los eventos del interruptor controlan la selección de eje/paso en la pantalla de jog y en las pantallas de macro. Consulte [cnc_common_screens.md](cnc_shared.md).

---

## Flujo de datos: de la entrada física a la pantalla LVGL

```mermaid
flowchart TD
    subgraph HW["Hardware"]
        BTN_HW["Botones pulsadores<br/>GPIO x3"]
        ENC_HW["Codificador<br/>GPIO A/B → PCNT"]
        POT_HW["Potenciómetro<br/>GPIO → ADC"]
        SW_HW["Selector rotatorio<br/>GPIO x3"]
    end

    subgraph PHY["bsp_physical_inputs"]
        BTN_DRV["phy_buttons_read()"]
        ENC_DRV["phy_encoder_read()"]
        POT_DRV["phy_potentiometer_read()"]
        SW_DRV["phy_switch_read()"]
    end

    subgraph BSP["BSP board_init - callbacks de indev de LVGL"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        PCB["potentiometer_read_cb()"]
        SCB["switch_read_cb()"]
        ACT["activity_process_event()"]
    end

    subgraph LVGL_EVT["Despacho de eventos de LVGL"]
        EVT_P["LV_EVENT_PRESSED / RELEASED<br/>(control_family: BUTTONS)"]
        EVT_K["LV_EVENT_KEY<br/>(control_family: ENCODER, steps: ±1)"]
        EVT_SW["LV_EVENT_SWITCH_PRESSED / RELEASED<br/>(control_family: SWITCH, btn_id: 0-3)"]
        EVT_POT["LV_EVENT_POTENTIOMETER_CHANGED<br/>(control_family: POTENTIOMETER, steps: 0-100)"]
    end

    subgraph APP["Pantalla LVGL activa"]
        SCREEN["on_button_event / switch_event_cb<br/>encoder_event_handler / potentiometer_event_cb"]
    end

    BTN_HW --> BTN_DRV --> BCB
    ENC_HW --> ENC_DRV --> ECB
    POT_HW --> POT_DRV --> PCB
    SW_HW --> SW_DRV --> SCB

    BCB -->|comprobación de despertar| ACT
    ECB -->|comprobación de despertar| ACT
    PCB -->|comprobación de despertar| ACT
    SCB -->|solo estado válido| ACT

    BCB --> EVT_P
    ECB --> EVT_K
    PCB --> EVT_POT
    SCB --> EVT_SW

    EVT_P --> SCREEN
    EVT_K --> SCREEN
    EVT_POT --> SCREEN
    EVT_SW --> SCREEN
```

---

## Estructura del evento de control

Los cuatro controladores informan a través del tipo compartido `control_event_t` definido en el BSP:

```c
typedef struct {
    lv_indev_t      *indev;          // LVGL input-device handle (set by BSP callback)
    uint32_t         btn_id;          // Button index (0–2) or switch position (0–3)
    lv_indev_type_t  type;            // LV_INDEV_TYPE_BUTTON / LV_INDEV_TYPE_ENCODER / LV_INDEV_TYPE_POINTER
    control_family_t family_id;       // CONTROL_FAMILY_BUTTONS / ENCODER / SWITCH / POTENTIOMETER
    int32_t          steps;           // Encoder: ±1 per normalised click; Potentiometer: mapped 0–100
    uint32_t         press_duration;  // Buttons: ms held before release; others: 0
} control_event_t;
```

Los códigos de evento personalizados de LVGL se registran al inicio mediante `control_events_init()`:

```c
LV_EVENT_SWITCH_PRESSED        = lv_event_register_id();
LV_EVENT_SWITCH_RELEASED       = lv_event_register_id();
LV_EVENT_POTENTIOMETER_CHANGED = lv_event_register_id();
```

Los eventos estándar de LVGL (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`, `LV_EVENT_KEY`) se reutilizan para los botones y el codificador, respectivamente.

Consulte [bsp_bsp_control_events.md](bsp_bsp_control_events.md) para ver la taxonomía completa de los eventos de control y el ciclo de vida de su registro.

---

## Limitación adaptativa de velocidad del codificador

El callback del codificador del BSP regula la tasa de salida en función de la velocidad a la que el usuario gira, lo que evita la saturación de la cola de LVGL y mantiene fluida la respuesta en los giros rápidos:

```mermaid
flowchart TD
    R["phy_encoder_read() → clicks ≠ 0"]
    T["Medir time_since_last (ms)"]
    S1{"¿≥ umbral SLOW?"}
    S2{"¿≥ umbral NORMAL?"}
    S3{"¿≥ umbral FAST?"}

    R --> T --> S1
    S1 -- sí --> I1["min_interval = 80 ms"]
    S1 -- no --> S2
    S2 -- sí --> I2["min_interval = 40 ms"]
    S2 -- no --> S3
    S3 -- sí --> I3["min_interval = 20 ms"]
    S3 -- no --> I4["min_interval = 10 ms"]

    I1 & I2 & I3 & I4 --> CHK{"time_since_last ≥ min_interval?"}
    CHK -- sí --> SEND["Enviar hasta 5 eventos LV_EVENT_KEY<br/>(paso = ±1 cada uno, dirección = LV_KEY_LEFT/RIGHT)"]
    CHK -- no --> SKIP["Omitir (data->state = RELEASED)"]
```

- Un máximo de 5 eventos por llamada al callback evita la acumulación en cascada en la cola de LVGL durante los giros rápidos.
- La marca de compilación `ENCODER_INVERT_ROTATION` niega `clicks` antes del mapeo de dirección, lo que permite el montaje físico en cualquiera de las dos orientaciones sin cambios en el controlador.

---

## Integración con el despertar

Los cuatro callbacks del BSP participan en el **gestor de actividad** para admitir la funcionalidad de atenuación/apagado de la pantalla:

```mermaid
sequenceDiagram
    participant DRV as "phy_* driver"
    participant CB as "callback de lectura BSP"
    participant AM as "activity_process_event()"
    participant UI as "Pantalla LVGL activa"

    CB->>DRV: leer el estado del hardware
    DRV-->>CB: el estado ha cambiado
    CB->>AM: activity_process_event()
    alt El sistema estaba en suspensión
        AM-->>CB: devuelve false (evento de despertar)
        CB->>CB: consume la entrada - NO enviar a la interfaz
        Note over CB: Evita un jog/acción accidental al despertar
    else El sistema ya estaba despierto
        AM-->>CB: devuelve true
        CB->>UI: lv_obj_send_event(active_screen, …, &control_event)
    end
```

**Diferencia clave:** `phy_switch_read()` devuelve `ESP_ERR_INVALID_RESPONSE` para combinaciones de GPIO no válidas (ruido de transición mecánica). El `switch_read_cb` del BSP omite por completo `activity_process_event()` en este caso, lo que evita despertares accidentales por rebote del interruptor entre posiciones.

---

## Ciclo de vida del PCNT del codificador

```mermaid
stateDiagram-v2
    [*] --> Unconfigured
    Unconfigured --> Configured : phy_encoder_configure()
    note right of Configured
        Unidad PCNT creada
        Dos canales de cuadratura instalados
        Filtro de glitches configurado (500 ns)
        Puntos de vigilancia: límites alto + bajo
        Callback de ISR registrado
        Cola creada (profundidad 10)
        Contador a cero e iniciado
    end note
    Configured --> Counting : pcnt_unit_start()
    Counting --> Counting : pcnt_unit_get_count() + clear [en cada lectura]
    Counting --> LimitHit : Punto de vigilancia activado → ISR → cola
    LimitHit --> Counting : phy_encoder_read() vacía la cola → restablece el acumulador
    Counting --> Unconfigured : phy_encoder_deinit()
    note right of Unconfigured
        pcnt_unit_stop()
        pcnt_unit_disable()
        pcnt_del_unit()
        vQueueDelete()
        Variables de estado a cero
    end note
```

---

## Matriz de compatibilidad con placas

| Placa | Botones | Codificador | Potenciómetro | Interruptor | Táctil |
|---|:---:|:---:|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✅ | ✅ | ✅ | ✅ | ✅ |
| `esp32_2432s028r` | — | — | — | — | ✅ |
| `esp32_3248s035c/r` | — | — | — | — | ✅ |
| `esp32s3_4827s043c` | — | — | — | — | ✅ |
| `esp32s3_8048s043c/050c/070c` | — | — | — | — | ✅ |
| `esp32s3_bzm_tft35_gt911` | — | — | — | — | ✅ |
| `esp32s3_hmi43v3` | — | — | — | — | ✅ |
| `esp32s3_zx3d50ce02s_usrc_4832` | — | — | — | — | ✅ |
| `dlc32_max_lcd` | — | — | — | — | ✅ |
| `fysetc_wifi_pro` | — | — | — | — | — |

Los controladores táctiles de todas las placas se tratan en [bsp_touch_controllers.md](bsp_touch_controllers.md).

---

## Resumen del uso de periféricos de ESP-IDF

| Controlador | Periférico ESP-IDF | API principal |
|---|---|---|
| `phy_buttons` | GPIO | `gpio_config()`, `gpio_get_level()` |
| `phy_encoder` | PCNT (Unidad de Contador de Pulsos) | `pcnt_new_unit()`, `pcnt_new_channel()`, `pcnt_unit_register_event_callbacks()`, `pcnt_unit_get_count()` |
| `phy_potentiometer` | ADC Oneshot | `adc_oneshot_new_unit()`, `adc_oneshot_config_channel()`, `adc_oneshot_read()` |
| `phy_switch` | GPIO | `gpio_config()`, `gpio_get_level()` |

> **Nota de memoria:** Todo el estado de los controladores se mantiene en variables estáticas. No se produce ninguna asignación en el montículo después de `phy_encoder_configure()` (que asigna una cola de FreeRTOS de profundidad 10 para los eventos de PCNT). Esto satisface la restricción del proyecto de que las rutas críticas eviten la asignación en el montículo en tiempo de ejecución. Consulte `docs/guides/esp32_memory_constraints.md` para conocer la política completa de asignación.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [bsp_board_initialization.md](bsp_board_initialization.md) | Aloja el `board_init()` del BSP que llama a `phy_*_configure()` y registra los callbacks indev de LVGL |
| [bsp_bsp_control_events.md](bsp_bsp_control_events.md) | Define `control_event_t`, `control_family_t` y los IDs de eventos personalizados de LVGL que consumen los llamadores de este módulo |
| [bsp_touch_controllers.md](bsp_touch_controllers.md) | Subsistema de entrada paralelo para táctil capacitivo/resistivo; comparte el mismo ciclo de vida de `board_init` del BSP |
| [bsp_bus_drivers.md](bsp_bus_drivers.md) | Controladores de bus I2C/SPI utilizados por los controladores táctiles; sin dependencia directa de los controladores `phy_*` |
| [bsp_sensor_analog.md](bsp_sensor_analog.md) | Controlador de sensor ADC de propósito general; `phy_potentiometer` es una instancia especializada del mismo patrón ADC oneshot |
| [cnc_common_screens.md](cnc_shared.md) | Pantallas de la interfaz CNC que consumen los eventos `control_event_t` de los botones, el codificador, el potenciómetro y el interruptor |
