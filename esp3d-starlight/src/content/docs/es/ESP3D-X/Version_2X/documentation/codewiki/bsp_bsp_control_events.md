---
title: "Eventos de control del BSP"
---

# Eventos de control del BSP

## Descripción general

El módulo **BSP Control Events** define el sistema unificado de tipos de eventos que utilizan todos los controladores de entrada de hardware a nivel de placa para comunicarse con la capa de interfaz LVGL. Ofrece un vocabulario compartido —tipos, estructuras de eventos y IDs de eventos personalizados— que conecta los controles físicos de hardware (botones, codificadores, interruptores, potenciómetros, táctil) con los manejadores de eventos de pantalla de LVGL. Cada placa compatible que incorpora entradas físicas incluye su propia copia de este módulo específica de la placa dentro de su componente BSP.

La placa `pibot_pendant_v1_0` aloja además `esp3d_snapshot.h`, una cabecera complementaria que sigue el estado de captura de fotogramas de la pantalla durante las instantáneas de pantalla.

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph BSP["Capa BSP (por placa)"]
        CT["control_types.h<br/><i>enum control_family_t</i><br/><i>declaraciones de eventos personalizados</i>"]
        CTIMPL["control_types.c<br/><i>control_events_init()</i>"]
        CE["control_event.h<br/><i>struct control_event_t</i>"]
        SNAP["esp3d_snapshot.h<br/><i>snapshot_state_t</i><br/>(solo pibot_pendant_v1_0)"]
    end

    subgraph PHYS["Controladores de entrada física"]
        BTN["phy_buttons"]
        ENC["phy_encoder"]
        SW["phy_switch"]
        POT["phy_potentiometer"]
        TCH["touch_*"]
    end

    subgraph BINIT["Inicialización de la placa (board_init.c)"]
        BCB["button_read_cb()"]
        ECB["encoder_read_cb()"]
        SCB["switch_read_cb()"]
        PCB["potentiometer_read_cb()"]
        TKCB["touch_read_cb()"]
        FLUSH["lvgl_flush_cb()"]
    end

    subgraph LVGL["Sistema de eventos de LVGL"]
        REG["lv_event_register_id()"]
        SEND["lv_obj_send_event()"]
        SCR["Objeto de pantalla activa"]
    end

    CT --> CE
    CT --> CTIMPL
    CTIMPL -->|"se registra en tiempo de ejecución"| REG
    REG -->|"asigna IDs a"| LV_EVT["LV_EVENT_SWITCH_PRESSED<br/>LV_EVENT_SWITCH_RELEASED<br/>LV_EVENT_POTENTIOMETER_CHANGED"]

    PHYS --> BINIT
    CE --> BCB
    CE --> ECB
    CE --> SCB
    CE --> PCB

    BCB -->|"LV_EVENT_PRESSED/RELEASED + control_event_t"| SEND
    ECB -->|"LV_EVENT_KEY + control_event_t"| SEND
    SCB -->|"LV_EVENT_SWITCH_PRESSED/RELEASED + control_event_t"| SEND
    PCB -->|"LV_EVENT_POTENTIOMETER_CHANGED + control_event_t"| SEND
    TKCB -->|"LV_INDEV_STATE_PRESSED/RELEASED"| LVGL

    SEND --> SCR

    SNAP -->|"consumido por"| FLUSH

    style SNAP fill:#ffe0b2,stroke:#e65100
    style LV_EVT fill:#e8f5e9,stroke:#2e7d32
```

---

## Archivos

| Archivo | Ámbito de placas | Propósito |
|---|---|---|
| `boards/*/components/bsp/control_types.h` | Todas las placas con entradas | enum `control_family_t` + declaraciones extern de eventos personalizados |
| `boards/*/components/bsp/control_types.c` | Todas las placas con entradas | Implementación de `control_events_init()` |
| `boards/*/components/bsp/control_event.h` | Todas las placas con entradas | Definición de la estructura `control_event_t` |
| `boards/pibot_pendant_v1_0/components/bsp/esp3d_snapshot.h` | Solo PiBot Pendant V1.0 | `snapshot_state_t` para la captura de fotogramas de la pantalla |

El módulo se replica en cada placa (no se comparte entre placas). Todas las placas llevan el mismo contenido; la identidad de la placa solo queda reflejada en el comentario de cabecera del archivo.

---

## Cobertura de placas

| Placa | control_event.h | control_types.c | esp3d_snapshot.h |
|---|:---:|:---:|:---:|
| `pibot_pendant_v1_0` | ✓ | ✓ | ✓ |
| `esp32s3_8048s070c` | ✓ | ✓ | — |
| `esp32s3_hmi43v3` | ✓ | ✓ | — |
| `esp32s3_zx3d50ce02s_usrc_4832` | ✓ | ✓ | — |
| `esp32s3_bzm_tft35_gt911` | ✓ | ✓ | — |
| `esp32s3_4827s043c` | ✓ | ✓ | — |
| `esp32s3_8048s043c` | ✓ | ✓ | — |
| `esp32s3_8048s050c` | ✓ | ✓ | — |
| `esp32s3_8048_touch_lcd_7` | ✓ | ✓ | — |
| `esp32_2432s028r` | ✓ | ✓ | — |
| `esp32_3248s035c` | ✓ | ✓ | — |
| `esp32_3248s035r` | ✓ | ✓ | — |
| `dlc32_max_lcd` | ✓ | — | — |
| `fysetc_wifi_pro` | — | — | — |

---

## Referencia de tipos

### `control_family_t` — Clasificador de la familia de dispositivos de entrada

Definido en `control_types.h`. Identifica la familia de hardware que originó un evento de control.

```c
typedef enum {
    CONTROL_FAMILY_BUTTONS      = 0, // Physical push buttons
    CONTROL_FAMILY_SWITCH,           // Multi-position rotary/toggle switch
    CONTROL_FAMILY_TOUCH,            // Touchscreen (reserved, future use)
    CONTROL_FAMILY_ENCODER,          // Incremental rotary encoder
    CONTROL_FAMILY_POTENTIOMETER     // Analog potentiometer
} control_family_t;
```

| Valor | Numérico | Descripción |
|---|---|---|
| `CONTROL_FAMILY_BUTTONS` | 0 | Botones pulsadores físicos (hasta 3 en PiBot Pendant) |
| `CONTROL_FAMILY_SWITCH` | 1 | Interruptor rotativo/de palanca de 4 posiciones |
| `CONTROL_FAMILY_TOUCH` | 2 | Pantalla táctil (reservado para expansiones futuras) |
| `CONTROL_FAMILY_ENCODER` | 3 | Codificador rotatorio incremental con dirección y número de pasos |
| `CONTROL_FAMILY_POTENTIOMETER` | 4 | Potenciómetro analógico mapeado al rango 0–100 |

---

### `control_event_t` — Carga útil de evento de control unificado

Definido en `control_event.h`. Se transporta como el puntero `user_data` de cada evento LVGL originado por un control. Las pantallas reciben esta estructura en sus callbacks de evento para determinar qué control se activó, de qué tipo es y con qué valor.

```c
typedef struct {
    lv_indev_t       *indev;          // LVGL input device handle
    uint32_t          btn_id;         // Index of the button/position within its family
    lv_indev_type_t   type;           // LVGL indev type (BUTTON, ENCODER, POINTER…)
    control_family_t  family_id;      // Hardware family (see control_family_t)
    int32_t           steps;          // Encoder: ±1 per click; 0 for non-encoder inputs
    uint32_t          press_duration; // Duration of press in milliseconds (0 if not applicable)
} control_event_t;
```

| Campo | Tipo | Descripción |
|---|---|---|
| `indev` | `lv_indev_t *` | Manejador del dispositivo de entrada LVGL que generó el evento. Se establece en el momento del callback de lectura. |
| `btn_id` | `uint32_t` | Índice basado en cero que identifica qué botón/posición dentro de la familia se activó. |
| `type` | `lv_indev_type_t` | Tipo de indev nativo de LVGL (`LV_INDEV_TYPE_BUTTON`, `LV_INDEV_TYPE_ENCODER`, `LV_INDEV_TYPE_POINTER`). |
| `family_id` | `control_family_t` | Familia semántica; permite que las pantallas ramifiquen según el tipo de hardware sin inspeccionar solo `type`. |
| `steps` | `int32_t` | Dirección y magnitud del paso del codificador (normalizado a ±1 por evento). `0` para todas las demás familias de entrada. |
| `press_duration` | `uint32_t` | Cuánto tiempo se mantuvo el botón pulsado antes de soltarlo (ms). Se calcula solo en los eventos `RELEASED`; `0` en `PRESSED`. |

---

### Códigos de evento personalizados de LVGL

Declarados como `extern` en `control_types.h` y definidos + registrados en `control_types.c`. Estos códigos de evento amplían el conjunto integrado de LVGL para que los eventos de interruptor y de potenciómetro no entren en conflicto con el manejo de eventos nativo de los widgets de LVGL.

| Variable global | Tipo | Significado |
|---|---|---|
| `LV_EVENT_SWITCH_PRESSED` | `lv_event_code_t` | Un interruptor de 4 posiciones se ha movido a una nueva posición |
| `LV_EVENT_SWITCH_RELEASED` | `lv_event_code_t` | Un interruptor de 4 posiciones se ha soltado de su posición |
| `LV_EVENT_POTENTIOMETER_CHANGED` | `lv_event_code_t` | El valor del potenciómetro ha cambiado más allá del umbral configurado |

Los tres se inicializan a `LV_EVENT_ALL` (centinela inválido) en el ámbito del archivo y solo reciben un ID válido en tiempo de ejecución después de que se llame a `control_events_init()`.

---

### `control_events_init()` — Registro de eventos personalizados

```c
void control_events_init(void);
```

Registra los tres códigos de evento personalizados en el asignador de IDs de eventos de LVGL. **Debe llamarse después de `lv_init()` y antes de que se disparen los callbacks de entrada.** En la práctica, `board_init()` llama a esta función durante la fase de configuración de LVGL, después de que LVGL se inicializa pero antes de que se registren los dispositivos de entrada.

```c
void control_events_init(void)
{
    LV_EVENT_SWITCH_PRESSED        = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_SWITCH_RELEASED       = (lv_event_code_t)lv_event_register_id();
    LV_EVENT_POTENTIOMETER_CHANGED = (lv_event_code_t)lv_event_register_id();
}
```

---

### `snapshot_state_t` — Estado de captura de fotogramas de la pantalla (PiBot Pendant V1.0)

Definido en `esp3d_snapshot.h` y condicionado por `#if ESP3D_SNAPSHOT_FEATURE`. La instancia global `g_snapshot` se accede desde `lvgl_flush_cb()` para interceptar los datos de píxeles durante un ciclo de renderizado de LVGL y escribirlos en un archivo.

```c
typedef struct {
    FILE                *file;              // Open output file
    volatile bool        error;             // Write error flag
    uint32_t             expected_pixels;   // Total pixels expected for one frame
    volatile uint32_t    captured_pixels;   // Pixels written so far (updated atomically)
    SemaphoreHandle_t    mutex;             // FreeRTOS mutex for concurrent access
    volatile bool        initialized;       // System initialised flag
    volatile bool        ongoing;           // Snapshot capture in progress
} snapshot_state_t;

extern snapshot_state_t g_snapshot;
```

| Campo | Patrón de acceso | Propósito |
|---|---|---|
| `file` | Protegido por `mutex` | Destino de los datos de píxeles sin procesar |
| `error` | `volatile` | Se establece al fallar `fwrite`; detiene las escrituras posteriores |
| `expected_pixels` | Solo lectura durante la captura | Umbral de finalización del fotograma |
| `captured_pixels` | `volatile`, actualizado en el callback de flush | Contador de progreso; la captura termina cuando ≥ `expected_pixels` |
| `mutex` | `xSemaphoreTake(mutex, 0)` (no bloqueante) | Evita condiciones de carrera entre el callback de flush (tarea LVGL del Core 1) y el controlador de snapshot |
| `initialized` | Se establece una sola vez | Protege frente al uso antes de la primera lectura |
| `ongoing` | `volatile` | Única bandera que habilita la captura; se limpia al terminar o en caso de error |

> ⚠️ El mutex se adquiere con un **tiempo de espera cero** (`xSemaphoreTake(mutex, 0)`) dentro de `lvgl_flush_cb()` para evitar bloquear el pipeline de renderizado de LVGL. Si el mutex está retenido por el controlador de snapshot en el momento del flush, el ciclo de flush se completa con normalidad sin escribir datos de snapshot de esa zona.

---

## Flujo de datos

### Ciclo de vida de los eventos de control

```mermaid
sequenceDiagram
    participant HW as Controlador de hardware<br/>(phy_buttons / phy_switch / phy_encoder / phy_potentiometer)
    participant CB as Callback de lectura de LVGL<br/>(button_read_cb / switch_read_cb / …)
    participant LVGL as Tarea LVGL (núcleo 1)
    participant SCR as Pantalla activa

    LVGL->>CB: Sondear indev (en cada tick de LVGL)
    CB->>HW: Leer el estado del hardware
    HW-->>CB: Estado / valor
    alt Estado cambiado
        CB->>CB: Rellenar control_event_t
        CB->>LVGL: lv_obj_send_event(screen, event_code, &evt)
        LVGL->>SCR: Despachar el evento con la carga útil control_event_t
        SCR->>SCR: Gestionar (ramificar según family_id / btn_id / steps)
    else Sin cambios
        CB-->>LVGL: data->state = RELEASED (no-op)
    end
```

### Mapeo de códigos de evento por familia de entrada

| Hardware | Callback de lectura | Código de evento LVGL | `family_id` | Campos clave utilizados |
|---|---|---|---|---|
| Botones pulsadores | `button_read_cb` | `LV_EVENT_PRESSED` / `LV_EVENT_RELEASED` | `CONTROL_FAMILY_BUTTONS` | `btn_id` (0–2), `press_duration` |
| Codificador rotatorio | `encoder_read_cb` | `LV_EVENT_KEY` | `CONTROL_FAMILY_ENCODER` | steps (±1 por evento) |
| Interruptor de 4 posiciones | `switch_read_cb` | `LV_EVENT_SWITCH_PRESSED` / `LV_EVENT_SWITCH_RELEASED` | `CONTROL_FAMILY_SWITCH` | `btn_id` (0–3) |
| Potenciómetro | `potentiometer_read_cb` | `LV_EVENT_POTENTIOMETER_CHANGED` | `CONTROL_FAMILY_POTENTIOMETER` | steps (valor mapeado 0–100) |
| Táctil | `touch_read_cb` | Eventos de puntero nativos de LVGL | — | Solo coordenadas de LVGL; sin `control_event_t` |

---

### Flujo de captura de instantáneas (PiBot Pendant V1.0)

```mermaid
sequenceDiagram
    participant CTRL as Controlador de instantáneas
    participant FLUSH as lvgl_flush_cb()<br/>(Core 1)
    participant FILE as Archivo SD

    CTRL->>CTRL: Establecer g_snapshot.ongoing = true
    CTRL->>CTRL: Abrir FILE, establecer expected_pixels

    loop Cada volcado de renderizado de LVGL
        FLUSH->>FLUSH: Comprobar g_snapshot.ongoing
        FLUSH->>FLUSH: xSemaphoreTake(mutex, 0)
        alt Mutex adquirido
            FLUSH->>FILE: fwrite(px_map, chunk by chunk, 120 B max)
            FLUSH->>FLUSH: captured_pixels += area_pixels
            alt captured_pixels >= expected_pixels
                FLUSH->>FLUSH: ongoing = false (captura completa)
            end
            FLUSH->>FLUSH: xSemaphoreGive(mutex)
        else Mutex ocupado
            FLUSH->>FLUSH: Omitir escritura, continuar renderizado
        end
        FLUSH->>FLUSH: Envío normal de bitmap al panel LCD
    end
```

## Secuencia de inicialización

```mermaid
flowchart TD
    A["board_init() invocado"] --> B["lv_init()"]
    B --> C["control_events_init()"]
    C --> D["LV_EVENT_SWITCH_PRESSED asignado\nLV_EVENT_SWITCH_RELEASED asignado\nLV_EVENT_POTENTIOMETER_CHANGED asignado"]
    D --> E["init_lvgl()\nRegistrar pantalla + dispositivos de entrada"]
    E --> F["La tarea LVGL se inicia (Core 1)"]
    F --> G["Los callbacks de entrada se consultan en cada tick"]
    G --> H["control_event_t rellenado y enviado\na la pantalla activa"]

    style C fill:#e3f2fd,stroke:#1565c0
    style D fill:#e8f5e9,stroke:#2e7d32
```

> ⚠️ **Restricción crítica:** `control_events_init()` debe llamarse **después** de `lv_init()` y **antes** de que se registre ningún dispositivo de entrada. Si se llama antes de `lv_init()`, provocará que `lv_event_register_id()` devuelva códigos no válidos; si se llama después del registro de indev, existe el riesgo de que se disparen eventos antes de que los códigos sean válidos.

---

## Patrón de manejo de eventos en la pantalla

Las pantallas reciben `control_event_t *` mediante el sistema de eventos de LVGL. El patrón canónico para un manejador de eventos en la pantalla activa:

```c
// Example: handling inputs on the active screen
static void my_screen_event_cb(lv_event_t *e)
{
    lv_event_code_t code = lv_event_get_code(e);
    control_event_t *ctrl = (control_event_t *)lv_event_get_param(e);

    if (code == LV_EVENT_PRESSED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            switch (ctrl->btn_id) {
                case 0: /* Button 0 pressed */ break;
                case 1: /* Button 1 pressed */ break;
                case 2: /* Button 2 pressed */ break;
            }
        }
    }

    if (code == LV_EVENT_RELEASED && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_BUTTONS) {
            // ctrl->press_duration holds hold time in ms
        }
    }

    if (code == LV_EVENT_SWITCH_PRESSED && ctrl != NULL) {
        // ctrl->btn_id is the switch position (0–3)
    }

    if (code == LV_EVENT_KEY && ctrl != NULL) {
        if (ctrl->family_id == CONTROL_FAMILY_ENCODER) {
            // ctrl->steps is +1 (CW) or -1 (CCW)
        }
    }
}
```

Para ver ejemplos de pantalla específicos de CNC que gestionan estos patrones de eventos, consulte las implementaciones de pantalla en la documentación de [Pantallas comunes de CNC](cnc_shared.md).

---

## Dependencias

```mermaid
graph LR
    CE["control_event.h"] -->|incluye| CT["control_types.h"]
    CT -->|incluye| LV["lvgl.h"]
    CTIMPL["control_types.c"] -->|incluye| CT
    SNAP["esp3d_snapshot.h"] -->|incluye| LV
    SNAP -->|incluye| FREERTOS["freertos/semphr.h\nfreertos/task.h"]

    BI["board_init.c"] -->|incluye| CE
    BI -->|incluye| CT
    BI -->|incluye| SNAP
    BI -->|utiliza| PHYS["bsp_physical_inputs\n(phy_buttons / phy_encoder\n/ phy_switch / phy_potentiometer)"]
```

| Dependencia | Tipo | Notas |
|---|---|---|
| `lvgl.h` | Biblioteca externa | Proporciona `lv_indev_t`, `lv_indev_type_t`, `lv_event_code_t`, `lv_event_register_id()` |
| FreeRTOS (`semphr.h`, `task.h`) | Componente ESP-IDF | Necesario solo para `snapshot_state_t`; protegido por `ESP3D_SNAPSHOT_FEATURE` |
| [bsp_physical_inputs](bsp_physical_inputs.md) | Módulo BSP hermano | Controladores físicos consumidos por los callbacks de lectura en `board_init.c` |
| [bsp_bsp_board_initialization](bsp_bsp_board_initialization.md) | Módulo BSP hermano | `board_init()` posee los callbacks de lectura que producen `control_event_t` y llama a `control_events_init()` |

---

## Notas de diseño

### ¿Por qué copias por placa en lugar de una cabecera compartida?

Cada placa se compila como un componente ESP-IDF independiente con su propio ámbito de CMake. Un componente compartido requeriría inclusiones explícitas entre componentes y acoplaría los BSP de las placas entre sí. La estrategia de copia por placa mantiene cada placa autónoma y permite que placas futuras amplíen o hagan divergir `control_family_t` de forma independiente sin afectar a las demás.

### ¿Por qué códigos de evento personalizados para el interruptor y el potenciómetro?

Los códigos de evento nativos de LVGL para botones (`LV_EVENT_PRESSED`, `LV_EVENT_RELEASED`) son adecuados para pulsadores porque el sistema de widgets de LVGL no los intercepta a nivel de pantalla. Sin embargo, los cambios de posición del interruptor y los cambios de valor del potenciómetro no tienen un análogo integrado en LVGL y necesitan códigos distintos para que los manejadores de pantalla puedan rutearlos sin ambigüedad. Usar `lv_event_register_id()` garantiza que los códigos asignados nunca colisionen con los códigos integrados actuales ni futuros de LVGL.

### Elección entre códigos de evento de botones e interruptor

Los pulsadores reutilizan `LV_EVENT_PRESSED`/`LV_EVENT_RELEASED` (códigos estándar de LVGL) en lugar de códigos personalizados. Esto es intencional: los botones se mapean de forma natural al modelo de pulsación/liberación de LVGL, y los widgets existentes de LVGL que escuchan estos eventos en el objeto de pantalla reaccionarán correctamente. La carga útil de `control_event_t` (`family_id = CONTROL_FAMILY_BUTTONS`, `btn_id`) proporciona contexto suficiente para que las pantallas distingan los eventos de botones de otras fuentes de pulsación/liberación.

### Diseño de la captura de instantáneas (PiBot Pendant V1.0)

La instantánea captura los datos de píxeles sin procesar durante el ciclo de volcado de LVGL, y no después, evitando una segunda pasada de renderizado. El mutex no bloqueante (`timeout = 0`) en `lvgl_flush_cb` es crítico: garantiza que la canalización de visualización nunca se detenga esperando al controlador de instantáneas. Perder un ciclo de volcado durante la captura es aceptable — los datos de píxeles de los volcados perdidos simplemente no se capturan para esa área de renderizado — y la comprobación de finalización (`captured_pixels >= expected_pixels`) gestiona correctamente los fotogramas con volcado parcial.
