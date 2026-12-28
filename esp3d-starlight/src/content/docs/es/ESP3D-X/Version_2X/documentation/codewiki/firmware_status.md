---
title: "Módulo firmware_status"
---

# Módulo firmware_status

## Introducción

El módulo `firmware_status` es un módulo de interfaz específico de CNC que muestra al operador el estado en tiempo real del firmware CNC conectado. Está compuesto por dos piezas complementarias:

| Pieza | Archivos | Rol |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | Icono compacto y siempre visible incrustado en otras pantallas. Al hacer clic en él se abre la vista a pantalla completa. |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | Vista a pantalla completa con un encabezado dinámico, un historial de mensajes desplazable y botones de control contextuales. |

Ambas piezas son consumidores puros. Todo el estado del CNC llega a través del bus observable `esp3dXValues` (consulte [values](values.md)) y los datos subyacentes los proporciona el servicio de manejo de GCode específico del destino (consulte [CNC Firmware Integration](CNC_Firmware_Integration.md)).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Data_Providers["Proveedores de datos (Otros módulos)"]
        GH["esp3dGcodeHandler\n(CNC Firmware Parser)"]
        SH["esp3d_system_message_history\n(Pendant System Log)"]
        XV["esp3dXValues\n(Observable Bus)"]
    end

    subgraph firmware_status_module["Módulo firmware_status"]
        FSC["FirmwareStatusComponent\n(Embedded Icon Widget)"]
        FSS["FirmwareStatusScreen\n(Full-Screen View)"]
    end

    subgraph Host_Screens["Pantallas del host"]
        JS["Pantalla de jog"]
        SS["Pantalla de estado"]
        OS["Otras pantallas de CNC"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|"local_message_history"| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|"integrado en"| JS
    FSC -->|"integrado en"| SS
    FSC -->|"integrado en"| OS

    FSC -->|"clic → abrir"| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## Componente 1: FirmwareStatusComponent

### Propósito

`FirmwareStatusComponent` es un widget LVGL reutilizable que las pantallas anfitrionas integran para ofrecer a los operadores una vista persistente y de un vistazo del estado del firmware de la CNC. Es un icono pulsable: al pulsarlo se pasa a `FirmwareStatusScreen`.

### Configuración

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| Campo | Descripción |
|---|---|
| `align` | Ancla de alineación de LVGL dentro del contenedor padre |
| `x_offset` / `y_offset` | Desplazamientos de posición desde el punto de anclaje |
| `return_screen` | Pantalla a la que volver cuando el operador cierre `FirmwareStatusScreen` |
| `prepare_parent_screen_destruction` | Callback opcional que se invoca antes de que se destruya la pantalla anfitriona durante la transición de navegación |

### Estructura visual

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

Las imágenes de los iconos se corresponden con los valores de `ESP3DFirmwareState` (definidos en `main/display/cnc/esp3d_firmware_states.h`):

| Estado | Variable del icono | Significado |
|---|---|---|
| `Unknown` | `status_s` | No conectado / estado desconocido |
| `idle` | `idle_s` | Máquina inactiva, lista |
| `run` | `run_s` | Ejecutando un trabajo |
| `alarm` | `alarm_s` | Condición de alarma |
| `check` | `check_s` | Modo de comprobación (ejecución en vacío) |
| `door` | `door_s` | Bloqueo de puerta abierto |
| `hold` | `hold_s` | Pausa de avance activa |
| `home` | `home_s` | Ciclo de homing |
| `sleep` | `sleep_s` | Modo de suspensión |
| `jog` | `jog_s` | Movimiento manual |
| `tool` | `tools_s` | Cambio de herramienta |
| `error` | `error_s` | Estado de error |

### Suscripciones de valores

| Índice | Handler | Efecto |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | Vuelve a dibujar el icono para que coincida con el nuevo estado del firmware |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | Muestra u oculta el componente según la disponibilidad de la conexión |

**Desbordamiento de entrada (a14):** mientras `gcodeHostService.inputOverflowLatched()` sea true, el icono muestra `error` sea cual sea el estado de la CNC, hasta que el usuario pulse Restart en `FirmwareStatusScreen` (que llama a `gcodeHostService.resetAll()`). El último estado recibido se conserva en `current_state_`.

**Actualización del tema (a14):** `updateThemeColor()` vuelve a aplicar el color del borde del círculo de pulsación (`ESP3D_ACCENT_SELECT_COLOR`) y vuelve a dibujar el icono desde `current_state_`. La pantalla de ajustes la llama en una vista previa del tema en vivo y cuando se aplica un tema.

**Construcción (a14):** el constructor ya no lanza excepciones (los llamadores usan `new (std::nothrow)` y comprueban `isValid()`; una excepción llegaría a `std::terminate`). En caso de fallo, retorna de forma anticipada después de revertir lo que ya había hecho (suscripciones de valores, registro del componente), y el destructor omite entonces `prepareForDestruction()`.

### Flujo de navegación

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb (temporizador LVGL)
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: Icono de toque
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create (disparo único)
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: Se muestra la vista de pantalla completa
```

La indirección mediante temporizador mantiene el callback de evento de LVGL corto y no bloqueante (restricción de LVGL: nada de trabajo pesado dentro de los callbacks de evento; no destruir pantallas desde dentro de un evento). Una vez creado el temporizador, el componente llama a `ui_manager.beginScreenTransition()`: la señal global de transición indica al código ajeno al flujo de pantallas (la alerta crítica) que hay una transición pendiente (consulte [ui_core.md](ui_core.md)).

### Funciones auxiliares de posición estática

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

Estas funciones auxiliares permiten a las pantallas anfitrionas colocar el componente de forma coherente en todas las orientaciones de la pantalla sin duplicar el cálculo del diseño.

---

## Componente 2: FirmwareStatusScreen

### Finalidad

`FirmwareStatusScreen` es la vista de detalle a pantalla completa. Ofrece:
- Una **cabecera de estado** cuyo color de fondo refleja la urgencia del estado del firmware.
- Una **lista de mensajes desplazable** que puede mostrar tanto mensajes del firmware CNC remoto (`MSG:ERR`, `MSG:INFO`) como los mensajes locales del sistema del propio mando.
- **Botones de acción contextuales** cuyo icono y comportamiento se adaptan al estado actual del firmware.
- **Desplazamiento con codificador** para la lista de mensajes (codificador de hardware o modo de desplazamiento con botón virtual).

### Configuración

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` es la pantalla que se recrea cuando el operador pulsa Back. No existe el callback `prepare_parent_screen_destruction` porque la pantalla padre siempre se recrea mediante `createScreen()`, no se restaura desde un estado guardado.

### Diseño de pantalla

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### Estado → Mapeo visual

| Estado del firmware | Token de color de la cabecera | Botón principal | GCode enviado | Botón secundario | GCode enviado |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X` (desbloqueo) | `soft_reset_b` | `0x18` (soft reset) |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~` (reanudar) | `status_query_b` | `?` (consulta de estado) |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!` (pausa de avance) | `status_query_b` | `?` (consulta de estado) |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85` (cancelación de jog) | `status_query_b` | `?` (consulta de estado) |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (consulta de estado) |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (consulta de estado) |
| Otros | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (consulta de estado) |

El botón Back (botón 2) navega siempre a `return_screen`. Ninguno de los botones contextuales cierra la pantalla: el operador puede emitir varios comandos sin salir de la vista.

**Soft reset (a14):** antes de enviar `0x18`, la acción de soft reset llama a `gcodeHostService.resetAll()`. El controlador descarta su búfer al reiniciarse, de modo que la línea en tránsito nunca sería reconocida y el host esperaría indefinidamente; `resetAll()` descarta las colas del host y también limpia el enclavamiento de desbordamiento de entrada. Tras el reinicio se envía una consulta de estado `?`.

**Desbordamiento de entrada (a14):** mientras `gcodeHostService.inputOverflowLatched()` sea true, la cabecera muestra `ERROR` (y los botones de ERROR, con Restart) sobre el estado de la CNC, hasta que Restart limpia el enclavamiento. Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

El botón secundario usa el icono `status_query_b` (flechas de actualización con un `?`), por lo que se interpreta como "consultar el estado de la CNC" y no como una actualización local.

### Suscripciones de valores

| Índice | Origen | Handler | Efecto |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | Actualiza el color de la cabecera, el icono, el texto del título y el conjunto de botones |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | Reconstruye la lista de mensajes cuando el origen Remote está activo |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | Reconstruye la lista de mensajes cuando el origen Local está activo |

---

## Alerta crítica (`criticalAlert`)

**Archivos:** `main/display/cnc/components/critical_alert.h/.cpp` (nuevo en a14). `criticalAlert::begin()` se llama una sola vez desde `UIManager::initialize()` (tarea LVGL).

La alerta crítica abre un cuadro de mensaje de error **encima de la pantalla que esté activa** cuando una condición producida fuera de la UI necesita la intervención del usuario. Tipos (valor `<kind>[:<details>]`):

- `overflow` — purga por desbordamiento de entrada: cuadro de Error, OK = Recover (secuencia más abajo).
- `mpg_required` (solo grblHAL, 2026-12-03) — `error:78` en el puerto MPG con el ajuste del modo MPG del mando desactivado (consulte [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5): cuadro InformationWithAction "Enable MPG mode in the pendant settings.", botón de acción `take_token_b` = escribir `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`, OK = cerrar; vuelve a la pantalla activa. No es una alerta bloqueante (`shown_` no se establece): se vuelve a lanzar en cada intento rechazado (el handler limpia el valor y después lo establece, ya que ESP3DValues solo notifica al cambiar), se descarta mientras se muestra un cuadro de mensaje y se sustituye por una alerta `overflow` mientras sigue pendiente.

```mermaid
sequenceDiagram
    participant GH as tarea de host gcode
    participant XV as esp3dXValues
    participant CA as criticalAlert (tarea LVGL)
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: set critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: construir título + contenido, iniciar el temporizador de reintento (100 ms)
    loop hasta que sea seguro
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = active screen destructor, OK = onRecover)
    MB-->>CA: OK pulsado
    CA->>GH: resetAll(), luego reinicio suave 0x18 + consulta de estado?
```

- La tarea del host gcode publica `ESP3DValuesIndex::critical_alert` como `"<kind>[:<details>]"`; un valor vacío lo borra (y cancela una apertura pendiente). Los callbacks de valor se ejecutan en la tarea de LVGL.
- `overflow` utiliza las etiquetas traducidas `input_overflow_title` / `input_overflow_msg` con los detalles entre paréntesis; cualquier otro tipo muestra el título de error genérico con el valor sin procesar.
- La apertura sigue el Patrón 3 de [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), con el destructor como la pantalla activa registrada en `UIManager::registerScreen()`. El temporizador reintenta cada `CRITICAL_ALERT_RETRY_MS` (100 ms) mientras no sea seguro: hay una transición de pantalla diferida pendiente, no hay ninguna pantalla activa, se está ejecutando una actualización de firmware (que nunca se interrumpe) o ya se muestra un cuadro de mensaje (instancia única, no puede sustituirse a sí mismo).
- OK (`onRecover`) llama a `gcodeHostService.resetAll()`, envía un reinicio suave (prioridad alta) y una consulta de estado, y el cuadro de mensaje vuelve a la pantalla principal.

---

## Flujo de datos

```mermaid
flowchart LR
    subgraph CNC_Transport["CNC Transport (Otro módulo)"]
        RX["Serie / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode Handler (Otro módulo)"]
        Parse["processCommand()\nanaliza estado + líneas MSG:"]
        MH["addMessageToHistory()\n_message_history deque\n[protegido con pthread_mutex]"]
    end

    subgraph SystemLog["Registro del sistema (Otro módulo)"]
        SysMsg["esp3d_system_message_history\ndeque [protegido con mutex]"]
    end

    subgraph Values["Bus esp3dXValues"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen  (LVGL / Core 1)"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["instantánea de getMessageHistory()\no instantánea de get_history()"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### Evitación de reconstrucciones con desplazamiento fijo

`refreshMessageList()` solo reconstruye la lista de hijos de LVGL cuando la vista ya está desplazada hasta arriba (los mensajes más recientes). Si el operador ha bajado para revisar mensajes más antiguos, las notificaciones de actualización entrantes se omiten silenciosamente hasta que el operador vuelve a desplazarse hasta arriba. Esto evita que una ráfaga rápida de mensajes de firmware entrantes compita con la posición de desplazamiento del operador.

---

## Cambio de origen de los mensajes

La barra de cambio de origen permite al operador alternar la lista de mensajes entre dos orígenes en tiempo de ejecución sin salir de la pantalla:

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` compara el índice de la notificación entrante con el origen visible actualmente y solo redibuja cuando coinciden, lo que evita trabajo innecesario de LVGL para el origen oculto.

---

## Interacción entre codificador y desplazamiento

### Codificador de hardware (`ESP3D_HARDWARE_ENCODER_FEATURE` definido)

La pantalla registra `onEncoderEvent()` en `LV_EVENT_KEY`. En cada paso del codificador:
1. Comprueba los límites de desplazamiento (`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`).
2. Reproduce un pitido direccional (`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`).
3. Se desplaza `ENCODER_SCROLL_STEP` (15 px) mediante `lv_obj_scroll_by(..., LV_ANIM_ON)`.

### Botones virtuales (sin codificador de hardware)

```mermaid
stateDiagram-v2
    [*] --> Normal : pantalla creada
    Normal --> ScrollMode : el operador toca la lista de mensajes
    ScrollMode --> Normal : el operador toca el botón 0 (salir del modo de desplazamiento)
    ScrollMode --> ScrollMode : botón 1 → desplazarse hacia arriba\nbotón 2 → desplazarse hacia abajo
    Normal --> Normal : botón 0 = acción contextual\nbotón 1 = acción secundaria\nbotón 2 = volver
```

En el modo de desplazamiento, los botones 1 y 2 emiten pasos de codificador sintéticos (`emitEncoderStep(±1)`) que se procesan en `onEncoderEvent()`, lo que mantiene la lógica de desplazamiento en un único lugar y elimina la duplicación de código.

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant Caller as Caller (FirmwareStatusComponent\nor other screen)
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: Crear GenericScreen (botones, contenedor)
    FSS->>FSS: Construir la interfaz (sección de título, barra de alternancia, lista de mensajes)
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: La pantalla está activa: recibe actualizaciones de valores

    Caller->>FSS: El operador pulsa Atrás
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL elimina el objeto de pantalla

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: delete screen_instance_
```

Reglas clave del ciclo de vida (coherentes con el patrón de transición de pantallas de todo el proyecto):

- **No destruir la pantalla directamente dentro de los callbacks de eventos.** Todas las transiciones pasan por temporizadores LVGL de un solo uso (`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`).
- `prepareForDestruction()` es idempotente (protegido por `is_prepared_for_destruction_`). `LV_EVENT_DELETE` lo llama con seguridad una segunda vez si la ruta del temporizador ya se ha ejecutado.
- Tras cancelar la suscripción, todos los punteros estáticos de la interfaz (`title_label_`, `message_list_`, etc.) se establecen a `nullptr` para que los callbacks de suscripción obsoletos no puedan acceder a objetos LVGL ya liberados.

---

## Dependencias

```mermaid
graph LR
    FM["firmware_status\n(este módulo)"]

    LVGL["LVGL\n(renderizado de la interfaz)"]
    XV["esp3dXValues\n(bus observable)"]
    GH["esp3dGcodeHandler\n(integración con el firmware CNC)"]
    SH["esp3d_system_message_history\n(registro del sistema del mando CNC)"]
    GS["GenericScreen\n(pantalla base)"]
    VB["VirtualButtonsComponent\n(barra de botones)"]
    UIM["UIManager\n(registro de pantallas y estilos)"]
    FS["ESP3DFirmwareState\n(enum de estados)"]
    ST["ESP3DScreenType\n(enrutador de pantallas)"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| Dependencia | Doc del módulo | Rol |
|---|---|---|
| LVGL | — | Creación de todos los objetos de UI, diseño, eventos y renderizado |
| `esp3dXValues` | [values](values.md) | Bus observable; el módulo se suscribe a tres índices |
| `esp3dGcodeHandler` | [Integración con el firmware CNC](CNC_Firmware_Integration.md) | Proveedor del historial de mensajes remotos y destino de los comandos GCode |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | Proveedor del historial de mensajes local (mando) |
| `GenericScreen` | [Marco de UI y pantallas](UI_Framework_and_Screens.md) | Pantalla base que proporciona el contenedor, la compatibilidad con rotación y la barra de botones |
| `VirtualButtonsComponent` | [Marco de UI y pantallas](UI_Framework_and_Screens.md) | Barra de tres botones con actualizaciones de icono y color en tiempo de ejecución |
| `UIManager` | [Marco de UI y pantallas](UI_Framework_and_Screens.md) | Aplicación de estilos, registro de pantallas, ángulo de orientación |
| `ESP3DFirmwareState` | — (`esp3d_firmware_states.h`) | Enum de estados canónico compartido con el mapeador de iconos de `FirmwareStatusComponent` |
| `ESP3DScreenType` | — | Identificadores de pantalla tipados para el router |

---

## Notas sobre hilos y seguridad

| Riesgo | Mitigación |
|---|---|
| La deque `_message_history` se escribe desde la tarea RX de CNC (Core 0) | `pthread_mutex_t` en el proveedor; los llamantes toman siempre una instantánea con `getMessageHistory()`; la deque activa nunca se recorre directamente |
| La deque `esp3d_system_message_history` se escribe desde los hooks de registro | Mutex en el proveedor; los llamantes usan `esp3d_system_message_get_history()`, que devuelve una copia instantánea |
| Los callbacks de suscripción de valores se invocan en el Core 1 (tarea de LVGL) | Todas las actualizaciones de objetos LVGL permanecen dentro de los callbacks de suscripción; sin llamadas LVGL entre núcleos |
| Eliminación de pantallas dentro de callbacks de eventos de LVGL | Prohibido; todas las rutas de destrucción usan temporizadores LVGL de un solo uso para aplazar el trabajo fuera del contexto del evento |
| Flujo rápido de mensajes del firmware frente a la posición de desplazamiento del operador | Comprobación de desplazamiento fijo en `refreshMessageList()`; reconstruye la lista de hijos solo cuando la vista está fijada en la parte superior |

---

## Referencia de funciones clave

### FirmwareStatusComponent

| Función | Descripción |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | Crea el widget del icono y se suscribe a las actualizaciones de valores (sin excepciones; compruebe `isValid()`) |
| `updateThemeColor()` | Vuelve a aplicar los colores dependientes del tema (círculo de pulsación, icono) |
| `~FirmwareStatusComponent()` | Cancela la suscripción a los valores y destruye los objetos LVGL |
| `updateOrientation(angle)` | Reposiciona el icono para una nueva rotación de la pantalla |
| `updatePosition(align, x, y)` | Mueve el icono dentro de su padre |
| `updateConfig(config)` | Actualiza la pantalla de retorno y el callback de destrucción |
| `prepareForDestruction()` | Cancela la suscripción de valores antes de que se destruya la pantalla anfitriona |
| `get_x_position(orientation)` | Estático: devuelve el desplazamiento X según la orientación |
| `get_y_position(orientation)` | Estático: devuelve el desplazamiento Y según la orientación |
| `get_alignment(orientation)` | Estático: devuelve la alineación LVGL según la orientación |

### FirmwareStatusScreen (namespace `firmwareStatusScreen`)

| Función | Descripción |
|---|---|
| `create(config)` | Crea y registra la pantalla completa |
| `onFirmwareStatusUpdate(idx, value, action)` | Callback de suscripción: actualiza el color de la cabecera, el icono y el conjunto de botones |
| `onMessageHistoryUpdate(idx, value, action)` | Callback de suscripción: reconstruye la lista de mensajes de la fuente activa solo cuando es necesario |
| `onSourceTogglePressed(e)` | Alterna la fuente de la lista de mensajes entre Remota (firmware) y Local (mando) |
| `onEncoderEvent(e)` | Gestiona los pasos del codificador de hardware para desplazar la lista de mensajes |
| `on_action_press/release(idx, ...)` | Botón 0: envía el comando GCode adecuado según el contexto |
| `on_secondary_press/release(idx, ...)` | Botón 1: envía el comando secundario (reinicio suave para ALARM, consulta de estado en los demás casos) |
| `on_back_press/release(idx, ...)` | Botón 2: inicia la transición con temporizador de vuelta a `return_screen` |
| `cleanup_timer_cb(timer)` | Ejecuta `prepareForDestruction()` y después activa el temporizador de transición |
| `transition_timer_cb(timer)` | Llama a `createScreen(next_screen_target_)` para volver a crear la pantalla padre |
| `onScreenDestroy(e)` | Manejador de `LV_EVENT_DELETE`: cancela el registro en UIManager y elimina la instancia |

---

## Documentación relacionada

- [Marco de UI y pantallas](UI_Framework_and_Screens.md) — clase base `GenericScreen`, patrones de ciclo de vida de las pantallas, macros de transición
- [Integración con el firmware CNC](CNC_Firmware_Integration.md) — servicio de manejo de GCode, proveedor del historial de mensajes, constantes de comandos en tiempo real
- [values](values.md) — bus observable `ESP3DValues`, modelo de suscripción, índices de valores (`critical_alert`)
- [ui_core](ui_core.md) — destructores del registro de pantallas y la señal global de transición que utiliza la alerta crítica
- [esp3d_core](esp3d_core.md) — historial de mensajes del sistema (`ESP3DSystemMessage`, `ESP3DSystemMessageType`)
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — tokens de color semánticos referenciados en el mapeo de estado a color
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — gestión de iconos y fuentes (variables de icono como `idle_s`, `alarm_s`)
