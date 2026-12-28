---
title: "ESP3D Activity Manager"
---

# ESP3D Activity Manager

## Descripción general

El módulo `esp3d_activity_manager` proporciona un **sistema centralizado de detección de actividad del usuario y de notificaciones** para el firmware del mando CNC. Sus responsabilidades principales son:

- **Detectar la entrada del usuario** (táctil, botones, codificador, potenciómetro) en los callbacks de entrada del BSP de cada placa.
- **Difundir los eventos de actividad** a todos los suscriptores interesados mediante un emisor ligero que no usa heap.
- **Gestionar los tiempos de inactividad** por suscriptor, activando los callbacks de suspensión y de despertar con una animación de desvanecimiento que atenúa la pantalla.
- **Controlar el consumo de la entrada**: cuando la pantalla despierta del modo de suspensión, el primer evento táctil se descarta para que no active accidentalmente un elemento de la interfaz.

El módulo es un componente obligatorio de ESP-IDF, inicializado por el `board_init()` del BSP de cada placa compatible, y se consume desde la capa de interfaz a través del espacio de nombres `ActivityMonitoring`.

---

## Arquitectura

El módulo se divide en tres capas, cada una con un papel claramente delimitado:

```mermaid
graph TD
    subgraph "Componente ESP-IDF (components/esp3d_activity_manager/)"
        AM["activity_manager.c/.h<br/><b>Difusor C</b><br/>Matriz estática de 4 ranuras de suscriptores<br/>activity_manager_init()<br/>activity_manager_register/unregister()<br/>activity_process_event()"]
        AS["ActivitySubscriber.h/.cpp<br/><b>Wrapper RAII de C++</b><br/>Máquina de estados de tiempo de espera<br/>Callbacks de Wake / Sleep<br/>Indicador de interrupción de desvanecimiento"]
    end

    subgraph "Capa de UI (main/display/)"
        AMon["activity_monitoring.cpp<br/><b>espacio de nombres ActivityMonitoring</b><br/>g_screenSubscriber<br/>Temporizador LVGL (1 s)<br/>setup()"]
    end

    subgraph "Capa BSP (boards/*/components/bsp/)"
        BSP["board_init.c<br/>touch_read_cb()<br/>button_read_cb()<br/>encoder_read_cb()<br/>…"]
    end

    BSP -->|"activity_manager_init() al arrancar"| AM
    BSP -->|"activity_process_event() en cada evento de entrada"| AM
    AM -->|"difunde a las ranuras registradas"| AS
    AS -->|"enable() / disable() registran/liberan la ranura"| AM
    AS -->|"propiedad de"| AMon
    AMon -->|"El temporizador de LVGL ejecuta handle() cada 1 s"| AS
    AMon -->|"se suscribe al valor server_status"| AM
```

### Archivos de componentes

| Archivo | Lenguaje | Función |
|---|---|---|
| `components/esp3d_activity_manager/activity_manager.h` | C | API pública en C, tipos, constantes |
| `components/esp3d_activity_manager/activity_manager.c` | C | Implementación del emisor |
| `components/esp3d_activity_manager/ActivitySubscriber.h` | C++ | Declaración del envoltorio RAII |
| `components/esp3d_activity_manager/ActivitySubscriber.cpp` | C++ | Implementación del envoltorio RAII |
| `main/display/activity_monitoring.h` | C++ | API pública de `ActivityMonitoring` |
| `main/display/activity_monitoring.cpp` | C++ | Suscriptor de pantalla + temporizador de LVGL |

---

## Capa C: `activity_manager`

### Tipos y constantes

```c
// Maximum number of simultaneous subscribers (compile-time, default 4)
#ifndef ACTIVITY_MANAGER_MAX_SUBSCRIBERS
#define ACTIVITY_MANAGER_MAX_SUBSCRIBERS 4
#endif

// Subscriber handle type
typedef uint8_t activity_subscriber_id_t;
#define ACTIVITY_SUBSCRIBER_ID_INVALID 0xFF

// Callback signature:
// - user_data:    context pointer provided at registration
// - is_ui_linked: output — set true if this subscriber is tied to the UI
// - returns true  on wake-up (first activity after sleep) → event consumed
// - returns false for normal activity                     → event processed
typedef bool (*activity_callback_t)(void *user_data, bool *is_ui_linked);
```

La tabla interna de suscriptores es una **matriz estática** en DRAM: sin asignación en el heap, sin riesgo de fragmentación:

```c
typedef struct {
    activity_callback_t callback;
    void *user_data;
} subscriber_entry_t;

static subscriber_entry_t subscribers[ACTIVITY_MANAGER_MAX_SUBSCRIBERS];
```

### API pública

| Función | Descripción |
|---|---|
| `activity_manager_init()` | Rellena con ceros la tabla de suscriptores. Se llama una sola vez desde el `board_init()` del BSP. |
| `activity_manager_register(callback, user_data)` | Busca la primera ranura libre y guarda el callback. Devuelve el índice de la ranura (ID) o `ACTIVITY_SUBSCRIBER_ID_INVALID`. |
| `activity_manager_unregister(id)` | Vacía la ranura. Devuelve `ESP_ERR_INVALID_ARG` o `ESP_ERR_NOT_FOUND` si se usa incorrectamente. |
| `activity_process_event()` | Llama a todos los callbacks no nulos. Devuelve **`true`** si el evento debe reenviarse a LVGL, **`false`** si un suscriptor vinculado a la interfaz acaba de despertar y el evento debe consumirse. |
| `activity_manager_get_subscriber_count()` | Devuelve el número de ranuras activas (no nulas). |
| `activity_process_system_event()` | Igual que `activity_process_event()`, para un evento que **no es una entrada de usuario** (cambio de estado de la conexión). Durante su difusión, `activity_event_is_user_input()` devuelve `false`. |
| `activity_event_is_user_input()` | Para el callback de un suscriptor: `true` cuando el evento procede de una entrada de usuario (pantalla táctil, botón, codificador, interruptor, potenciómetro), `false` dentro de `activity_process_system_event()`. Un evento de usuario difundido al mismo momento desde otra tarea se considera entonces un evento de sistema (inofensivo). |

### Suscriptores

| Suscriptor | Vinculado a la interfaz | Rol |
|---|---|---|
| `ActivityMonitoring::g_screenSubscriber` | Sí | Tiempo de espera de la pantalla: suspensión (atenuación) y despertar (brillo restaurado); el toque para despertar se consume |
| MPG de grblHAL (`ESP3DGCodeHandlerService::_onActivityEvent`, registrado en `begin()`) | No | Solo entrada de usuario: recupera un token de MPG que se ha devuelto o reinicia el retardo de liberación de inactividad mientras se mantiene pulsado (consulte `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5). Nunca consume la entrada. |

### Lógica de procesamiento de eventos

```mermaid
flowchart TD
    A["Se llama a activity_process_event()"] --> B["Iterar todos los slots de suscriptores"]
    B --> C{"slot.callback\n!= NULL?"}
    C -- No --> B
    C -- Sí --> D["Llamar al callback(user_data, &is_ui_linked)"]
    D --> E{"¿devolvió true\n(despertar)?"}
    E -- No --> B
    E -- "Sí + is_ui_linked = true" --> F["any_ui_wake_up = true"]
    F --> B
    E -- "Sí + is_ui_linked = false" --> G["Registrar el despertar no de la UI\n(NO bloquea la entrada)"]
    G --> B
    B --> H{"any_ui_wake_up?"}
    H -- Sí --> I["return false\n(evento consumido)"]
    H -- No --> J["return true\n(evento procesado normalmente)"]
```

---

## Capa de C++: `ActivitySubscriber`

`ActivitySubscriber` es un **objeto RAII de solo movimiento** que encapsula una ranura de suscriptor con:

- Un **tiempo de espera** de inactividad configurable (`uint64_t`, milisegundos, medido mediante ticks de FreeRTOS).
- Un **callback de despertar** (`std::function<void()>`) que se invoca la primera vez que se detecta actividad después de que el suscriptor haya entrado en reposo.
- Un **callback de suspensión** que se invoca una vez que transcurre el tiempo de espera sin actividad intermedia.
- Una bandera **`linkedToUI`** que controla si un despertar provoca que el evento de entrada que lo origina sea consumido por LVGL o no.
- Una bandera **`_fading` compartida** (static, volatile) que permite interrumpir limpiamente el bucle de desvanecimiento de la suspensión mediante un despertar concurrente.

### Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> Disabled : construido
    Disabled --> Active : enable()\nregistra la ranura\n_isActive = (timeout > 0)
    Active --> Sleeping : handle() detecta\nelapsed >= timeout\nse activó onSleep()
    Sleeping --> Active : onNotify() llamado por el emisor\nse activó onWakeUp()\ndevuelve true (despertar)
    Active --> Active : onNotify() llamado\ndevuelve false (actividad normal)\nse actualizó _lastActivityMs
    Active --> Disabled : disable() o el destructor
    Sleeping --> Disabled : disable() o el destructor
```

### Métodos principales

| Método | Descripción |
|---|---|
| `enable()` | Se registra en el gestor de actividad; inicia el reloj de inactividad. Guardia idempotente — devuelve `false` si ya está registrado. |
| `disable()` | Da de baja la plaza. Lo llama automáticamente el destructor. |
| `handle()` | Se llama desde el temporizador de LVGL cada 1 s. Comprueba `elapsed >= _timeoutMs`; si es cierto, pasa al estado de suspensión y dispara `_onSleep`. |
| `onNotify(is_ui_linked*)` | Callback interno invocado mediante un trampolín estático. Actualiza `_lastActivityMs`. Devuelve `true` en la transición de despertar y `false` en la actividad normal. Asigna `*is_ui_linked` desde `_linkedToUI`. |
| `setTimeout(ms)` | Actualiza el tiempo de espera y reinicia el reloj de actividad. Es seguro llamarlo mientras esté habilitado. |
| `getElapsedTime()` | Devuelve los milisegundos transcurridos desde la última actividad detectada. |
| `isActive()` | `true` mientras el suscriptor esté despierto y no haya transcurrido el tiempo de espera. |
| `isFading()` / `setFading()` / `interruptFade()` | Funciones auxiliares estáticas para coordinar la animación de atenuación de la retroiluminación entre los callbacks de suspensión y de despertar. |

### Indicador `linkedToUI`

Este indicador diferencia dos clases de suscriptores:

| `linkedToUI` | Comportamiento al despertar |
|---|---|
| `true` (p. ej., retroiluminación de la pantalla) | `activity_process_event()` devuelve `false` → el BSP **suprime la entrada** para que el primer toque no dispare una acción de la interfaz. |
| `false` (p. ej., codificador MPG) | `activity_process_event()` devuelve `true` → el BSP **procesa la entrada con normalidad** — los controles físicos responden siempre de inmediato, incluso al despertar la pantalla. |

---

## Capa de interfaz de usuario: espacio de nombres `ActivityMonitoring`

Definido en `main/display/activity_monitoring.h/.cpp`, este espacio de nombres contiene el suscriptor concreto de la pantalla y lo vincula al bucle de eventos de LVGL.

### Suscriptor global de la pantalla

```cpp
ActivitySubscriber g_screenSubscriber(
    0,              // timeout disabled initially; set by initialize() from NVS
    wakeUpCallback, // restores saved brightness; emits ESP3D_WAKEUP_SOUND
    sleepCallback,  // gradual fade: current brightness → 0 in 50 ms steps,
                    //               interruptible by concurrent wake-up
    true            // linkedToUI: consume first touch on wake-up
);
```

El **callback de suspensión** realiza un desvanecimiento bloqueante dentro de un bucle `vTaskDelay`. En cada iteración comprueba `ActivitySubscriber::isFading()` — si un despertar concurrente limpia el flag mediante `interruptFade()`, el bucle sale antes de tiempo y deja la retroiluminación en su nivel actual. A continuación, el **callback de despertar** la restaura al brillo guardado en NVS (`esp3d_brightness_level`).

### Secuencia de inicialización

```mermaid
sequenceDiagram
    participant BSP as BSP board_init()
    participant AM as activity_manager.c
    participant UI as ActivityMonitoring::setup()
    participant Sub as g_screenSubscriber
    participant Val as ESP3DValues / ESP3DSettings

    BSP->>AM: activity_manager_init()
    Note over AM: tabla de suscriptores inicializada a cero

    UI->>UI: initialize() [solo en la primera llamada]
    UI->>Val: esp3dXsettings.readUint32(esp3d_screen_timeout)
    UI->>Sub: setTimeout(timeout_ms)
    UI->>Val: esp3dXValues.subscribe(server_status, onServerStatusActivity)
    UI->>AM: lv_timer_create(activity_timer_callback, 1000 ms)
    Note over AM: el temporizador de LVGL ejecuta handle() cada segundo

    UI->>Sub: enable()
    Sub->>AM: activity_manager_register(onNotifyStatic, this)
    AM-->>Sub: subscriber_id (p. ej., ranura 0)
```

`ActivityMonitoring::setup()` es **idempotente**: es seguro llamarlo desde varias pantallas. El flag interno `system_initialized` garantiza que `initialize()` se ejecute solo una vez. Una llamada posterior simplemente llama a `enable()` si el suscriptor aún no está registrado.

Llamado desde: `main/display/cnc/screens/main_screen.cpp` (función `create()`).

### Estado del servidor como fuente de actividad

Además de la entrada directa de hardware, cualquier cambio en el valor observable `server_status` (ver [valores](values.md)) genera un evento de actividad:

```cpp
static bool onServerStatusActivity(ESP3DValuesIndex idx,
                                    const char *value,
                                    ESP3DValuesCbAction action)
{
    if (idx == ESP3DValuesIndex::server_status) {
        activity_process_system_event();   // keeps screen awake on connection events
    }
    return true;   // remain subscribed
}
```

Esto evita que la pantalla se apague durante los cambios de estado de conexión CNC (conectando, conectado, desconectando). Es un evento de **sistema**, no una entrada de usuario: el suscriptor de MPG lo ignora (devolver el token de MPG cambia el estado; como entrada de usuario, tomaría el token de nuevo de inmediato).

### Configuración del tiempo de espera

El valor de tiempo de espera se lee de NVS durante la inicialización:

```
ESP3DSettingIndex::esp3d_screen_timeout  →  uint32_t (seconds)  →  converted to ms
```

Se puede actualizar en tiempo de ejecución desde la pantalla de ajustes Screen Timeout (`main/display/screens/screen_timeout_screen.cpp`):

```cpp
ActivityMonitoring::g_screenSubscriber.setTimeout(timeout_ms);
```

Una llamada a `setTimeout()` mientras el suscriptor está habilitado reinicia el contador de inactividad y marca `_isActive = true`, evitando así un disparo espurio inmediato de la suspensión.

---

## Flujo de datos: de un evento de entrada al despertar de la pantalla

```mermaid
sequenceDiagram
    participant HW as Hardware (táctil / botón / codificador)
    participant BSP as callback de entrada BSP
    participant AM as activity_manager.c
    participant Sub as g_screenSubscriber
    participant LVGL as motor LVGL

    HW->>BSP: entrada sin procesar detectada
    BSP->>AM: activity_process_event()
    AM->>Sub: onNotifyStatic(userData, &is_ui_linked)
    Sub->>Sub: _lastActivityMs = now (tics de FreeRTOS)

    alt La pantalla estaba en suspensión (_isActive == false)
        Sub->>Sub: _isActive = true
        Sub->>Sub: _onWakeUp() - restaura el brillo
        Sub-->>AM: return true (despertar), *is_ui_linked = true
        AM-->>BSP: return false (evento consumido)
        BSP->>LVGL: suprimir la entrada (state = RELEASED)
    else La pantalla ya estaba activa (_isActive == true)
        Sub-->>AM: return false (actividad normal), *is_ui_linked = true
        AM-->>BSP: return true (procesar con normalidad)
        BSP->>LVGL: reenviar las coordenadas de entrada
    end
```

---

## Flujo de datos: tiempo de espera de inactividad → suspensión de la pantalla

```mermaid
sequenceDiagram
    participant Timer as Temporizador de LVGL (1 s)
    participant Sub as g_screenSubscriber
    participant BL as Controlador de retroiluminación

    Timer->>Sub: handle()
    Sub->>Sub: elapsed = now - _lastActivityMs

    alt elapsed >= _timeoutMs
        Sub->>Sub: _isActive = false
        Sub->>Sub: _onSleep() - inicio del desvanecimiento
        Sub->>BL: setFading(true)
        loop cada 50 ms, paso de brillo -10
            Sub->>BL: backlight_set(brightness--)
            alt evento de despertar durante el desvanecimiento
                Note over Sub,BL: interruptFade() limpia la bandera _fading
                Sub->>Sub: salir del bucle de forma anticipada
            end
        end
        Sub->>BL: backlight_set(0) si no se ha interrumpido
        Sub->>Sub: setFading(false)
    else elapsed < _timeoutMs
        Note over Sub: la pantalla permanece activa, nada que hacer
    end
```

---

## Patrón de integración con el BSP

El `board_init()` de cada placa admitida sigue el mismo patrón:

```c
// 1. Initialize at board startup (before LVGL starts)
ret = activity_manager_init();

// 2a. In touch / button callbacks — on press start:
//     Check if the event should reach LVGL or be consumed for wake-up.
if (activity_process_event()) {
    // Event processed normally — forward coordinates to LVGL
    data->state   = LV_INDEV_STATE_PRESSED;
    data->point.x = x;
    data->point.y = y;
} else {
    // Event consumed for screen wake-up — do not forward to LVGL
    data->state = LV_INDEV_STATE_RELEASED;
    touch_consumed_for_wakeup = true;
}

// 2b. On release — always signal activity (sustains screen while gesture runs)
if (!touch_consumed_for_wakeup) {
    activity_process_event();
}
```

La variable local `touch_consumed_for_wakeup` garantiza que se suprima **toda la secuencia de pulsación-arrastre-liberación** al despertar, no solo el toque inicial.

---

## Memoria y restricciones

| Propiedad | Valor |
|---|---|
| Suscriptores máximos | 4 (`ACTIVITY_MANAGER_MAX_SUBSCRIBERS` en tiempo de compilación) |
| Huella de DRAM | `4 × sizeof(subscriber_entry_t)` ≈ 32 bytes |
| Asignaciones en el heap | **Ninguna** — solo un array estático |
| Dependencia de FreeRTOS | `xTaskGetTickCount()` para marcas de tiempo en ms mediante `pdTICKS_TO_MS()` |
| Seguridad entre hilos | Todas las llamadas provienen de la tarea LVGL (núcleo 1). No se necesita sincronización entre núcleos para el conjunto actual de suscriptores. |
| Marca `_fading` | `volatile bool` — visible a través de cualquier posible límite de tarea entre los callbacks de desvanecimiento al dormir y al despertar. |

> ⚠️ **Regla de hilos de LVGL**: `ActivitySubscriber::handle()` y todas las llamadas a `ActivityMonitoring` se ejecutan en el núcleo 1 (tarea LVGL). Llamar a `activity_process_event()` desde una tarea del núcleo 0 requeriría un mutex alrededor de la tabla de suscriptores.

---

## Dependencias

```mermaid
graph LR
    AM["esp3d_activity_manager\n(componente)"] --> LOG["esp3d_log\n(componente)"]
    AM --> IDF["ESP-IDF\nesp_err.h / FreeRTOS"]
    AMon["activity_monitoring.cpp"] --> AM
    AMon --> LVGL["LVGL\nlv_timer_create"]
    AMon --> VAL["ESP3DValues\nsuscripción a server_status"]
    AMon --> SET["ESP3DSettings\nesp3d_screen_timeout\nesp3d_brightness_level"]
    AMon --> BL["controlador BSP disp_backlight\nbacklight_set()"]
    BSP["BSP board_init.c\n(todas las placas)"] --> AM
```

- **[esp3d_log](esp3d_log.md)**: macros `esp3d_log()` / `esp3d_log_e()` utilizadas en todo el proyecto.
- **[values](values.md)**: sistema de valores observables; la suscripción a `server_status` mantiene la pantalla activa en los eventos de conexión.
- **ESP3DSettings**: ajustes respaldados por NVS; `esp3d_screen_timeout` y `esp3d_brightness_level` se leen en la inicialización y en cada despertar, respectivamente.
- **[bsp_board_initialization](bsp_board_initialization.md)**: el `board_init()` de cada placa llama a `activity_manager_init()` como primer paso y condiciona todos los callbacks de entrada posteriores a `activity_process_event()`.
- **Controlador de retroiluminación de la pantalla BSP**: `disp_backlight.h` / `backlight_set()` — control de brillo por hardware, protegido por la marca de compilación `ESP3D_BRIGHTNESS_CONTROL_FEATURE`.
- **LVGL**: `lv_timer_create()` controla la llamada periódica de 1 segundo a `handle()`.

---

## Configuración de la compilación

El componente se declara como dependencia en el `CMakeLists.txt` del BSP de cada placa:

```cmake
# boards/<board>/components/bsp/CMakeLists.txt
idf_component_register(
    ...
    REQUIRES "esp3d_activity_manager"
)
```

El propio componente solo requiere `esp3d_log`:

```cmake
# components/esp3d_activity_manager/CMakeLists.txt
idf_component_register(
    SRCS "activity_manager.c" "ActivitySubscriber.cpp"
    INCLUDE_DIRS .
    REQUIRES "esp3d_log"
)
```

La opción de CMake `ESP3D_BRIGHTNESS_CONTROL_FEATURE` controla toda la lógica de desvanecimiento de la retroiluminación en `activity_monitoring.cpp`. Cuando está desactivada, el temporizador de LVGL se sigue creando (para poder ampliarlo), pero `g_screenSubscriber` no se instancia y no se realiza ninguna llamada a la retroiluminación.

---

## Añadir un nuevo suscriptor

Para añadir un segundo suscriptor (p. ej., un indicador de despertar del MPG):

```cpp
// 1. Construct with linkedToUI = false — physical input is never blocked
ActivitySubscriber mpgSubscriber(
    30000,                          // 30-second inactivity timeout
    []() { /* wake indication */ },
    []() { /* sleep indication */ },
    false                           // linkedToUI = false: never consumes input
);

// 2. Enable during setup (before LVGL starts processing events)
mpgSubscriber.enable();

// 3. handle() must be called periodically.
//    Either reuse the existing LVGL timer in activity_monitoring.cpp,
//    or create a dedicated lv_timer_create() call for this subscriber.
```

La tabla de suscriptores admite hasta `ACTIVITY_MANAGER_MAX_SUBSCRIBERS` (valor predeterminado 4) ranuras concurrentes. Aumente esta constante si se necesitan más suscriptores — el coste en DRAM es de 8 bytes por ranura adicional.

---

## Documentación relacionada

- [bsp_board_initialization](bsp_board_initialization.md) — el `board_init()` de todas las placas integra este módulo.
- [bsp_board_initialization_inputs](bsp_board_initialization_inputs.md) — patrones de callback de entrada del BSP en los que se controla `activity_process_event()`.
- [bsp_board_initialization_display](bsp_board_initialization_display.md) — inicialización de la pantalla y de la retroiluminación que controlan los callbacks de suspensión/despertar.
- [values](values.md) — sistema de valores observables; `server_status` activa eventos de actividad.
- [esp3d_log](esp3d_log.md) — macros de registro utilizadas en todo este módulo.
