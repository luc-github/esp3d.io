---
title: "Monitorización de actividad"
---

# Monitorización de actividad

## Introducción

`activity_monitoring` (`main/display/activity_monitoring.cpp/.h`) es el módulo de la capa de pantalla que implementa el tiempo de espera por inactividad de la pantalla y el comportamiento de activación/suspensión para la pantalla del mando. Conecta el componente de nivel de plataforma [`esp3d_activity_manager`](esp3d_activity_manager.md) con el resto del sistema de interfaz de usuario: lee el tiempo de espera configurado de los ajustes de NVS, conecta la animación de atenuación de la retroiluminación, se suscribe a los cambios de estado de la conexión como fuente de actividad y gestiona la comprobación periódica del tiempo de espera mediante un temporizador de LVGL.

Cuando `ESP3D_BRIGHTNESS_CONTROL_FEATURE` está activado, el módulo atenúa gradualmente la pantalla hasta el negro tras un período de inactividad configurable y restaura el brillo completo en el siguiente toque del usuario o evento del sistema. Cuando la función está desactivada, el módulo sigue inicializando su temporizador de LVGL (cuerpo sin operación), de modo que las funciones que lo llaman nunca necesitan protegerse frente a la marca de compilación.

Todo el módulo se ejecuta en el **núcleo 1** (la tarea de LVGL). No se realizan llamadas entre núcleos.

---

## Posición en la capa de interfaz de usuario

```mermaid
graph TD
    subgraph "Capa de interfaz de usuario - main/display/"
        ACT["activity_monitoring\n(este módulo)"]
        UI["ui_core\nUIManager / tarea LVGL"]
        SCR["common_screens\nPantalla de bienvenida → quien llama a setup()"]
        CNC["cnc_shared\nPantalla principal → quien llama a setup()"]
    end

    subgraph "Componente de plataforma"
        MGR["esp3d_activity_manager\nC emisor + ActivitySubscriber"]
    end

    subgraph "Servicios de plataforma"
        SETS["ESP3DSettings\n(NVS)"]
        VALS["ESP3DValues\nserver_status"]
        BL["disp_backlight\nbacklight_set()"]
    end

    SCR -->|"ActivityMonitoring::setup()"| ACT
    CNC -->|"ActivityMonitoring::setup()"| ACT
    ACT -->|"ActivitySubscriber\nactivity_process_event"| MGR
    ACT -->|"lv_timer_create (1000 ms)"| UI
    ACT -->|"readUint32 / readByte"| SETS
    ACT -->|"suscribirse a server_status"| VALS
    ACT -->|"backlight_set()"| BL

    MGR -->|"Callbacks táctiles/de botón del BSP\nactivity_process_event()"| BSP["BSP board_init\n(todas las placas)"]
```

Para conocer la arquitectura completa de `esp3d_activity_manager` (emisor, máquina de estados de `ActivitySubscriber`, patrón de integración con el BSP) consulte [esp3d_activity_manager.md](esp3d_activity_manager.md).

---

## Arquitectura del módulo

El módulo tiene dos artefactos concretos: un **objeto suscriptor global** y un **temporizador LVGL privado**, unidos por la única función pública `setup()`.

```mermaid
graph LR
    subgraph "activity_monitoring.cpp"
        GS["g_screenSubscriber\nActivitySubscriber\n(linkedToUI=true)"]
        TIMER["Temporizador de LVGL\n1000 ms"]
        SETUP["setup()"]
        INIT["initialize()\n(se llama una sola vez)"]
        SRV["onServerStatusActivity()\nobservador de server_status"]
    end

    SETUP --> INIT
    INIT -->|"setTimeout(ms)"| GS
    INIT -->|"lv_timer_create"| TIMER
    INIT -->|"esp3dXValues.subscribe"| SRV
    SETUP -->|"enable()"| GS

    TIMER -->|"activity_timer_callback()"| GS
    SRV  -->|"activity_process_event()"| GS
```

### `g_screenSubscriber` — suscriptor global de pantalla

Se construye en el momento de la inicialización estática, antes de que se llame a `setup()`. Su tiempo de espera empieza en `0` (desactivado) y se configura con el valor de NVS dentro de `initialize()`.

**Lambda de despertar** (se activa cuando `activity_process_event()` despierta al suscriptor en espera):

```
1. ActivitySubscriber::interruptFade() — clears _fading to stop any running fade loop
2. ESP3D_WAKEUP_SOUND macro — plays audible wake tone (board-dependent)
3. backlight_set( readByte(esp3d_brightness_level) ) — restores saved brightness
```

**Lambda de sleep** (se activa cuando `handle()` detecta que el tiempo transcurrido ≥ timeout):

```
1. _fading = true
2. Read current brightness from NVS
3. Loop: backlight_set(brightness); vTaskDelay(50 ms); brightness -= 10
   Exit condition: brightness <= 0  OR  _fading == false (interrupted by wake-up)
4. backlight_set(0) if loop ended naturally
5. _fading = false
```

> **Nota sobre LVGL:** `vTaskDelay()` se llama dentro de la lambda de sleep, que se ejecuta dentro de un callback de temporizador de LVGL. La espera está acotada (~1,25 s máx. para un desvanecimiento completo) y es interrumpible de inmediato mediante `interruptFade()`. No añada trabajo más pesado a este callback.

---

## Flujo de inicialización

```mermaid
flowchart TD
    A["ActivityMonitoring::setup()"] --> B{system_initialized?}

    B -- No --> C["leer esp3d_screen_timeout\n(NVS, uint32_t segundos → ms)"]
    C --> D["g_screenSubscriber.setTimeout(timeout_ms)"]
    D --> E["esp3dXValues.subscribe(\n  server_status, onServerStatusActivity)"]
    E --> F["lv_timer_create(\n  activity_timer_callback, 1000 ms, nullptr)"]
    F --> G["system_initialized = true"]
    G --> H

    B -- Sí --> H{ESP3D_BRIGHTNESS\n_CONTROL_FEATURE?}

    H -- No --> Z["return"]
    H -- Sí --> I{"g_screenSubscriber\n.isEnabled()?"}
    I -- Sí --> Z
    I -- No --> J["g_screenSubscriber.enable()\nregistra el slot con activity_manager\n_isActive = true"]
    J --> Z
```

`setup()` es **idempotente** — es seguro llamarlo desde varias pantallas:

| Llamada | Efecto |
|---|---|
| Primera llamada (p. ej., pantalla de inicio) | Ejecuta la inicialización completa: lee NVS, inicia el temporizador de LVGL, se suscribe a `server_status`, activa el suscriptor |
| Llamadas posteriores (p. ej., pantalla principal) | No hace nada si el suscriptor ya está activado; lo vuelve a activar si se había desactivado explícitamente |

---

## Flujos de datos

### Comprobación periódica de timeout (temporizador de LVGL → sleep)

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL (Core 1)
    participant TCB as activity_timer_callback
    participant GS as g_screenSubscriber.handle()
    participant BL as controlador de retroiluminación

    loop Cada 1000 ms
        LVGL->>TCB: disparar temporizador
        TCB->>GS: handle()
        GS->>GS: elapsed = now - _lastActivityMs

        alt elapsed >= timeout AND _isActive
            GS->>GS: _isActive = false
            GS->>BL: lambda de sleep → atenuación a 0 (pasos de 50 ms)
        else
            GS->>GS: no-op: aún dentro de la ventana de tiempo de espera
        end
    end
```

### Evento de estado de conexión → activación de la pantalla

```mermaid
sequenceDiagram
    participant NET as Red/transporte
    participant VAL as ESP3DValues
    participant SRV as onServerStatusActivity
    participant AM as activity_manager
    participant GS as g_screenSubscriber

    NET->>VAL: setValue(server_status, new_value)
    VAL->>SRV: onServerStatusActivity(idx, value, action)
    SRV->>AM: activity_process_event()
    AM->>GS: onNotifyStatic → _lastActivityMs = now
    alt La pantalla estaba en suspensión
        GS->>GS: _isActive = true
        GS->>BL: lambda de despertar → restaurar el brillo
    end
```

Esto garantiza que la pantalla se active siempre que se establezca o se pierda una conexión CNC, incluso sin ninguna entrada física del usuario.

### Entrada de hardware → activación / reenvío

Esta ruta pertenece a la capa BSP, no a este módulo. Consulte [esp3d_activity_manager.md](esp3d_activity_manager.md) — *Patrón de integración BSP* y *Flujo de datos: del evento de entrada a la activación de la pantalla* — para ver la secuencia completa, incluido el modo en que `activity_process_event()` devuelve `false` para suprimir el primer toque al activarse.

---

## Animación de desvanecimiento del brillo

```mermaid
flowchart LR
    A["_onSleep() se llama\n_isActive → false"] --> B["_fading = true"]
    B --> C["brightness = readByte(esp3d_brightness_level)"]
    C --> D{"brightness > 0\n¿Y _fading?"}
    D -- Sí --> E["backlight_set(brightness)\nvTaskDelay(50 ms)\nbrightness -= 10"]
    E --> D
    D -- No --> F{"¿_fading sigue siendo true?"}
    F -- Sí --> G["backlight_set(0)\n_fading = false\n(completado)"]
    F -- No --> H["Interrumpido por el despertar\nno se realiza ninguna escritura más"]

    style G fill:#222,color:#eee
    style H fill:#f90,color:#111
```

La llamada a `interruptFade()` dentro de la lambda de activación limpia `_fading` de forma atómica, con lo que el bucle de desvanecimiento sale en su siguiente iteración sin escribir `backlight_set(0)`. A continuación, la lambda de activación escribe el brillo de destino inmediatamente después.

---

## Configuración en tiempo de ejecución

### Ajustes leídos en la inicialización

| Índice del ajuste | Tipo | Uso |
|---|---|---|
| `esp3d_screen_timeout` | `uint32_t` (segundos) | Umbral de inactividad; `0` desactiva el tiempo de espera |
| `esp3d_brightness_level` | `uint8_t` | Brillo restaurado al activarse; punto de partida del desvanecimiento |

Ambos se leen mediante `esp3dXsettings`. Consulte [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) para conocer la API NVS de `ESP3DSettings`.

### Actualización del tiempo de espera en tiempo de ejecución

La pantalla de configuración del tiempo de espera de la pantalla (`screen_timeout_screen.cpp`) actualiza el tiempo de espera en tiempo de ejecución sin reiniciar el sistema:

```cpp
// From screen_timeout_screen.cpp (after user confirms a new value)
ActivityMonitoring::g_screenSubscriber.setTimeout(new_timeout_ms);
```

`setTimeout()` reinicia el reloj de inactividad y marca `_isActive = true`, evitando un sueño inmediato indebido si el timeout había expirado previamente.

---

## Configuración de la compilación

```cmake
# CMakeLists.txt
option(ESP3D_BRIGHTNESS_CONTROL_FEATURE "Enable display brightness / screen timeout" OFF)
```

| Símbolo | Cuando está desactivado |
|---|---|
| `g_screenSubscriber` | No compilado |
| Lambdas de despertar/sueño | No compiladas |
| `onServerStatusActivity` | No compilado |
| Temporizador de LVGL | Creado; el cuerpo del callback es un no-op vacío |
| `setup()` | Seguro de llamar; registra `system_initialized`, crea el temporizador |

El código que llama a `ActivityMonitoring::setup()` no necesita una protección en tiempo de compilación.

---

## API pública

### `ActivityMonitoring::setup()`

```cpp
// main/display/activity_monitoring.h
namespace ActivityMonitoring {
    void setup();
}
```

| Propiedad | Detalle |
|---|---|
| Hilo | Debe llamarse desde la tarea de LVGL (Core 1) |
| Idempotente | Sí — es seguro llamarla desde cualquier pantalla y cualquier número de veces |
| Efectos secundarios de la primera llamada | Lee NVS, inicia el temporizador de LVGL, se suscribe a `server_status`, activa el suscriptor |
| Efectos secundarios de las llamadas posteriores | Activa el suscriptor si está desactivado; no-op si ya está activado |
| ¿Se necesita protección de característica? | No — siempre es seguro, independientemente de `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |

### `ActivityMonitoring::g_screenSubscriber` (protegido por característica)

```cpp
#if ESP3D_BRIGHTNESS_CONTROL_FEATURE
extern ActivitySubscriber g_screenSubscriber;
#endif
```

Expuesto para dos casos de uso:
1. **Actualización del timeout en tiempo de ejecución** — `g_screenSubscriber.setTimeout(ms)` desde la pantalla de ajustes.
2. **Consulta de estado** — `g_screenSubscriber.isActive()`, `g_screenSubscriber.getElapsedTime()` para pantallas de diagnóstico.

Para el camino de notificación estándar de «el usuario ha hecho algo», se llama a `activity_process_event()` desde el gestor de actividad (los callbacks del BSP ya lo hacen).

---

## Decisiones de diseño clave

| Decisión | Justificación |
|---|---|
| Temporizador de LVGL (no una tarea de FreeRTOS) | La comprobación del timeout es una comprobación ligera que se hace una vez por segundo. Ejecutarla dentro del temporizador de LVGL evita una tarea dedicada, la asignación de pila y cualquier sobrecarga de sincronización. |
| `_fading` como `static volatile bool` | El lambda de suspensión se ejecuta dentro del callback del temporizador de LVGL en el Core 1. El camino de despertar también se ejecuta en el Core 1 (mediante `activity_process_event()` desde el callback de entrada de LVGL). Un indicador `volatile` es suficiente; no se necesita un mutex porque ambos caminos comparten el mismo Core. |
| `linkedToUI = true` para el suscriptor de pantalla | El primer toque debe despertar la pantalla, no activar un elemento de la interfaz. Esto se garantiza con `activity_process_event()`, que devuelve `false` al callback de entrada del BSP, el cual a continuación informa de `LV_INDEV_STATE_RELEASED` en lugar de pasar las coordenadas a LVGL. |
| Suscripción a `server_status` | Los eventos de conexión son transiciones de interfaz significativas. La pantalla debe estar despierta durante las secuencias de conexión/desconexión, independientemente de la actividad física. |
| `setup()` idempotente | Las pantallas se crean y se destruyen. Quien llama a `setup()` (por ejemplo, la pantalla principal) no sabe si la pantalla de inicio ya ejecutó la inicialización. Un único punto de entrada idempotente elimina la necesidad de coordinación. |

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [esp3d_activity_manager.md](esp3d_activity_manager.md) | Máquina de estados completa de ActivitySubscriber, API de difusión en C, patrón de integración con el BSP, secuencia de consumo de entrada |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Ciclo de vida de la pantalla; dónde se llama a `setup()` en las funciones `create()` de la pantalla de inicio y de la pantalla principal |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Patrones seguros de temporizador de LVGL; reglas de duración de los objetos que se aplican al temporizador de actividad |
| [display_drivers.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) | API `disp_backlight` (`backlight_set`, `backlight_config_t`) utilizada por los lambdas de despertar/suspensión |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | Lecturas NVS de `ESP3DSettings` y API de suscripción de `ESP3DValues` |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Cómo el valor devuelto por `activity_process_event()` suprime el toque de despertar en el canal de entrada del BSP |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Contexto del presupuesto de heap que explica el diseño de la tabla estática de suscriptores |
