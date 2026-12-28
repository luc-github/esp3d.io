---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## Introducción

`grbl_module_connection_status` es el **widget de indicador de estado de conexión** específico del firmware grbl. Es un componente LVGL compacto y pulsable que se muestra en la esquina superior derecha de las pantallas de CNC. El widget refleja el estado de conexión en tiempo real entre el mando CNC y un controlador CNC grbl combinando dos señales de estado independientes (capa de transporte + capa de servidor/aplicación) en un único icono, y abre la pantalla completa [connection_status_screen](connection_status_screen.md) cuando el usuario la toca.

**Archivo fuente:** `main/display/cnc/grbl/components/connection_status.h`

---

## Descripción general de la arquitectura

El componente se sitúa en la intersección entre la capa de interfaz y el sistema de valores reactivos. Posee sus propios objetos LVGL, se suscribe directamente a `ESP3DValues` para recibir actualizaciones en tiempo real y delega la gestión detallada de la conexión en una vista de pantalla completa dedicada.

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["Pantallas del host (grbl)"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["Pantallas comunes"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["Core - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"incrusta (parent lv_obj_t*)"| CSS
    CSS -->|se suscribe| CV
    CSS -->|se suscribe| SV
    CSS -->|clic → temporizador → createScreen| SR
    SR -->|crea| CSScreen
    CFG -->|"configura"| CSS
    CSScreen -->|lee los mismos valores| CV
    CSScreen -->|lee los mismos valores| SV
```

---

## Diagrama de relación entre componentes

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : configura
    ConnectionStatusComponent --> ESP3DValues : se suscribe a\nconnection_status\nserver_status
```

---

## Referencia del estado de conexión

El componente sigue dos caracteres de estado independientes, cada uno entregado mediante `ESP3DValues`:

| `ESP3DValuesIndex`   | Carácter | Significado                                    |
|----------------------|----------|------------------------------------------------|
| `connection_status`  | `U`      | Desconocido / inicializando                    |
| `connection_status`  | `T`      | Transporte conectando (asociación WiFi, emparejamiento BT…) |
| `connection_status`  | `C`      | Transporte conectado                           |
| `connection_status`  | `?`      | Transporte desconectado / no configurado       |
| `connection_status`  | `.`      | Radio apagada                                  |
| `server_status`      | `T`      | Negociación servidor/aplicación en curso       |
| `server_status`      | `C`      | Servidor conectado — control CNC completo      |
| `server_status`      | `A`      | Autenticación fallida                          |
| `server_status`      | `?`      | Servidor desconectado                          |

El método privado `compute_display_state()` combina ambos caracteres en un único selector de icono `uint8_t` que se pasa a `update_connection_status()`. El estado mostrado sigue una **prioridad de peor caso**: cualquier condición distinta de `C` en cualquiera de las capas lleva el indicador a un estado degradado. Solo cuando **tanto** el transporte como el servidor son `C`, el componente muestra un icono de conexión completa.

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : transporte o servidor = 'T'
    Connecting --> Connected : ambos = 'C'
    Connecting --> Disconnected : tiempo de espera / error
    Connected --> Disconnected : transporte o servidor ≠ 'C'
    Disconnected --> Connecting : intento de reconexión
    Connected --> AuthFailed : servidor = 'A'
    AuthFailed --> Connecting : reintentar
```

**Respuesta visual durante `Connecting` (`T`):** el objeto LVGL `spinner_` se hace visible; se oculta para todos los demás estados.

---

## Jerarquía de objetos LVGL

```mermaid
graph TD
    P["parent lv_obj_t*\n(contenedor de la pantalla)"]
    CC["click_container_\n(transparente, área clicable)"]
    IMG["img_\n(icono de estado - varía según el estado)"]
    SP["spinner_\n(arco animado - visible cuando 'T')"]
    PC["press_circle_\n(efecto visual de pulsación)"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` tiene el tamaño del área del icono y recibe `LV_EVENT_CLICKED` → se deriva a `on_click_event`.
- `img_` muestra el icono de estado compuesto (conectado / desconectado / autenticación fallida / radio desactivado).
- `spinner_` sustituye el icono por un arco animado durante el estado `T` (conectando).
- `press_circle_` proporciona una respuesta de pulsación de estilo táctil.

---

## Flujo de datos

```mermaid
sequenceDiagram
    participant FW as Firmware / Capa de transporte
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant User as Usuario

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ mostrar spinner_, ocultar img_

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ mostrar img_ (icono de conectado), ocultar spinner_

    User->>LVGL: pulsar el icono
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: prepareForDestruction() en la pantalla host
    CSC->>LVGL: createScreen(connection_status)
```

**Nota sobre seguridad entre hilos:** `static_on_status_update` se invoca desde `ESP3DValues::handle()`, que se ejecuta en la tarea de LVGL (núcleo 1). Por lo tanto, todas las llamadas posteriores a LVGL dentro del callback son seguras sin bloqueo adicional. La transición de pantalla basada en temporizador (`open_status_screen_cb`) aplaza la creación de la pantalla al siguiente tick de LVGL — esto coincide con el patrón de transición de pantalla seguro establecido en [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Ciclo de vida de la suscripción

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\nconstructor"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["Widget activo - las actualizaciones se renderizan en el propio lugar"]
    D --> E{"El usuario toca OR\nla pantalla está a punto de cerrarse"}
    E -- "toques" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\nen el callback de la pantalla anfitriona"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "destrucción de la pantalla" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

El callback estático (`static_on_status_update`) delega en el método de instancia `on_status_update` a través del puntero estático `host_screen_static_`. Como `static_on_status_update` está registrado como el callback de la suscripción, sigue siendo válido incluso después de transiciones intermedias de pantalla: la guarda `is_prepared_for_destruction_` impide actuar sobre un widget destruido.

---

## Referencia de la API pública

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| Campo | Predeterminado | Propósito |
|-------|---------|---------|
| `align` | `LV_ALIGN_TOP_RIGHT` | Ancla de alineación de LVGL para el componente |
| `x_offset` | `0` | Desplazamiento horizontal en píxeles desde el ancla |
| `y_offset` | `0` | Desplazamiento vertical en píxeles desde el ancla |
| `return_screen` | `ESP3DScreenType::main` | Destino de retorno tras cerrar `connection_status_screen` |
| `prepare_parent_screen_destruction` | `nullptr` | Hook opcional que se llama antes de que la pantalla anfitriona se destruya durante la navegación |

### `ConnectionStatusComponent`

#### Constructor

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| Parámetro | Descripción |
|-----------|-------------|
| `parent` | Objeto LVGL al que asignar el widget como hijo (normalmente `screen_instance_->getContainer()`) |
| `host_screen` | Identifica la pantalla que realiza la llamada; se almacena en `host_screen_static_` para los callbacks del enrutador de pantallas |
| `config` | Configuración de posicionamiento y navegación |
| `angle` | Ángulo de orientación inicial (0°, 90°, 180°, 270°) de `ui_manager.getOrientationAngle()` |

#### Métodos de instancia

| Método | Descripción |
|--------|-------------|
| `updateOrientation(angle)` | Vuelve a posicionar el widget para una nueva rotación de la pantalla |
| `updatePosition(align, x, y)` | Mueve el widget a una nueva ancla/desplazamiento de LVGL sin reconstruir los objetos |
| `updateConfig(config)` | Sustituye la configuración almacenada (afecta a la navegación del próximo clic) |
| `prepareForDestruction()` | Establece la guarda de destrucción; debe llamarse antes de que se eliminen los objetos LVGL de la pantalla anfitriona |
| `isValid()` | Devuelve `true` si el componente se ha construido correctamente |

#### Funciones auxiliares estáticas

| Método | Descripción |
|--------|-------------|
| `get_x_position(use_orientation)` | Devuelve el desplazamiento x canónico ajustado según la orientación |
| `get_y_position(use_orientation)` | Devuelve el desplazamiento y canónico ajustado según la orientación |
| `get_alignment(use_orientation)` | Devuelve la alineación canónica de LVGL para la orientación |
| `getHostScreen()` | Devuelve el `ESP3DScreenType` de la pantalla anfitriona activa en ese momento |

---

## Patrón de integración

Las pantallas anfitrionas del módulo grbl integran este componente como miembro. El patrón de uso típico es:

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

El widget está integrado en las siguientes pantallas de grbl:

| Pantalla | Efecto del estado de conexión en esa pantalla |
|--------|-------------------------------------------|
| `jog_screen` | `systemSetLockState` se alterna; la visualización de los ejes se retrasa 1 s al reconectar |
| `status_screen` | `systemSetLockState` se alterna; se actualiza el estado del área de acciones |
| `probe_screen` | `systemSetLockState` se alterna; se activa la actualización del número de ejes |
| `change_tool_screen` | Solo registro (sin efecto de bloqueo) |
| `files_screen` | Se usa para condicionar el inicio de trabajos |
| `main_screen` | La visibilidad y el estado del botón de bloqueo dependen de `server_status` |

---

## Navegación de pantalla al hacer clic

Cuando el usuario toca el indicador, el componente:

1. Reproduce un pitido de selección (`ESP3D_SELECTION_BEEP`).
2. Crea un `lv_timer_t` de un solo disparo (`screen_timer_`) para aplazar la transición hasta el siguiente tick de LVGL.
3. En `open_status_screen_cb`, llama a `prepare_parent_screen_destruction` (si está definido) y a continuación invoca `createScreen(ESP3DScreenType::connection_status)`.
4. El enrutador de pantallas de grbl (`esp3d_screen_type.cpp::createScreen`) instancia `connectionStatusScreen` con `return_screen = ESP3DScreenType::settings`.

```mermaid
flowchart LR
    AnyGrblScreen["Pantalla CNC grbl cualquiera\n(jog / estado / sonda / …)"] -->|"indicador de toque"| DetailScreen["connection_status_screen\n(transporte + detalle del servidor)"]
    DetailScreen -->|"Botón Atrás"| SettingsScreen["settings_screen\n(router grbl predeterminado)"]
```

> **Nota:** El `return_screen` en `ConnectionStatusScreenConfig` lo establece en `ESP3DScreenType::settings` el enrutador de pantallas de grbl, anulando el `return_screen` que se hubiera definido en el `ConnectionStatusConfig` del host. Esto es consistente en los enrutadores de grbl, grblHAL y FluidNC.

---

## Conciencia de la orientación

El componente adapta su posición para las cuatro rotaciones de la pantalla. Los tres métodos auxiliares estáticos (`get_alignment`, `get_x_position`, `get_y_position`) consultan internamente `ui_manager.getOrientationAngle()` cuando `use_orientation = true` (valor predeterminado), por lo que quienes los llaman pueden usarlos directamente en la creación de la pantalla sin almacenar el ángulo por separado. Al pasar `false` se devuelve el valor canónico sin rotación (útil para restablecer los valores predeterminados).

---

## Cambios en a14

- **Sin excepciones desde el constructor.** Quienes llaman al código usan `new (std::nothrow)` y comprueban `isValid()`; una excepción llegaría a `std::terminate`. En caso de fallo, el constructor sale de forma anticipada y revierte lo que ya había hecho (registro del componente en `ui_manager`, suscripciones de valores), y `is_valid_` solo se establece cuando la construcción ha finalizado correctamente. A continuación, el destructor omite `prepareForDestruction()` en un componente construido parcialmente.
- **`updateThemeColor()`** vuelve a aplicar todos los colores dependientes del tema: el borde del círculo de pulsación (`ESP3D_ACCENT_SELECT_COLOR`), el arco del spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) y el recolorado del estado, recalculado a partir de los caracteres de transporte/servidor almacenados en caché (`compute_display_state()`). La pantalla de ajustes lo llama en una vista previa del tema en vivo y cuando se aplica un tema.
- Las capas de radio escriben `connection_status` / `server_status` solo cuando el radio es el enlace CNC (`ESP3DNetwork::radioIsCncLink()`, ver [network.md](network.md)), por lo que con un enlace CNC serie y WiFi para el acceso remoto el icono sigue únicamente el transporte CNC.

---

## Módulos equivalentes

Este componente tiene equivalentes estructuralmente **idénticos** para los demás objetivos de firmware admitidos. La interfaz, el ciclo de vida y la máquina de estados son los mismos en los tres:

| Módulo | Archivo | Firmware |
|--------|------|----------|
| `grbl_module_connection_status` *(este módulo)* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL (integrado en `grblhal_module`) | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

Las diferencias específicas de firmware, si las hubiera, quedan aisladas en el archivo de implementación `.cpp` (no en la cabecera), concretamente en `compute_display_state()` y en cómo `update_connection_status()` asigna los estados a los iconos.

---

## Dependencias

| Dependencia | Función |
|------------|------|
| `lvgl` | Renderizado de la interfaz LVGL y sistema de eventos |
| [ESP3DValues](values.md) | Sistema de valores observables — entrega las actualizaciones de `connection_status` y `server_status` |
| `screens/esp3d_screen_type.h` | Enum `ESP3DScreenType` para los destinos de navegación |
| [connection_status_screen](connection_status_screen.md) | Vista de detalle a pantalla completa que se abre al tocar |
| [UIManager](ui_core.md) | Ángulo de orientación, aplicación de estilos, registro de pantallas |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — instancia `connection_status_screen` |

---

## Restricciones clave

- **Solo en el hilo de LVGL.** Todos los métodos deben llamarse desde la tarea de LVGL (núcleo 1). El callback de suscripción `static_on_status_update` ya se garantiza que se ejecuta en el núcleo 1 mediante `ESP3DValues::handle()`.
- **Sin bloqueo.** Las transiciones de pantalla usan `lv_timer_create` — nunca llame a `createScreen` directamente dentro de un callback de evento.
- **`prepareForDestruction()` es obligatorio** antes de eliminar el componente o antes de que se liberen los objetos de LVGL de la pantalla padre, para evitar que el callback de suscripción actúe sobre punteros colgantes.
- **Los miembros estáticos son globales por objetivo de firmware.** Dado que `host_screen_static_`, `screen_timer_` y `pending_config_` son `static`, solo puede haber una instancia activa de `ConnectionStatusComponent` por módulo de firmware a la vez. Esto lo garantiza la arquitectura de pantallas — cada módulo de firmware tiene exactamente una pantalla activa en cada momento.
