---
title: "Módulo FluidNC — Componente de estado de conexión"
---

# Módulo FluidNC — Componente de estado de conexión

## Introducción

El módulo `fluidnc_module_connection_status` define un **widget de LVGL compacto y clicable** que refleja de forma continua el estado de conexión en tiempo real entre el mando CNC y el controlador CNC FluidNC. Muestra un icono (o un spinner animado) en una esquina de cualquier pantalla anfitriona y navega a [`connection_status_screen`](connection_status_screen.md) cuando el usuario lo toca.

**Archivo fuente:** `main/display/cnc/fluidnc/components/connection_status.h`

> **Componentes hermanos:** Existen variantes estructuralmente idénticas para los otros firmwares CNC compatibles:
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> Los tres comparten la misma API pública y el mismo comportamiento; solo difiere el análisis del estado específico de cada firmware en sus implementaciones `.cpp`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module (interfaz específica de FluidNC)"]
        CSC["ConnectionStatusComponent\n(connection_status.h)"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["Pantallas comunes"]
        CSS["connection_status_screen\n(connection_status_screen.h/.cpp)"]
    end

    subgraph CorePlatform["Plataforma principal"]
        V["ESP3DValues\n(esp3d_values.h)"]
        ST["ESP3DScreenType\n(esp3d_screen_type.h)"]
    end

    subgraph LVGL["LVGL (núcleo 1 - hilo de la interfaz)"]
        LObj["objetos lv_obj_t\n(img, spinner, click_container,\npress_circle)"]
        LTimer["lv_timer_t\n(temporizador de transición de pantalla)"]
    end

    CSC -->|"se suscribe al estado del transporte y del servidor"| V
    V -->|"callback: static_on_status_update"| CSC
    CSC -->|"se abre al hacer clic"| LTimer
    LTimer -->|"open_status_screen_cb"| CSS
    CSC -->|"crea / gestiona"| LObj
    CSS -.->|"return_screen"| ST
    CTC & FS & PS -->|"incrustar"| CSC
```

El componente es un **sub-widget integrado** — las pantallas anfitrionas (change_tool, files, probe) lo instancian directamente, pasando su propio `lv_obj_t*` como padre. No es una pantalla completa; vive encima de la pantalla que tenga el foco en ese momento.

---

## Tipos de componentes

### `ConnectionStatusConfig`

Una estructura de configuración de datos planos que se pasa al componente en la construcción (y que puede actualizarse en tiempo de ejecución mediante `updateConfig()`).

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| Campo | Propósito |
|---|---|
| `align` | Constante de alineación de LVGL — el valor predeterminado es la esquina superior derecha |
| `x_offset` / `y_offset` | Ajuste fino de la posición en píxeles relativa al ancla |
| `return_screen` | La pantalla que se restaura cuando el usuario cierra la pantalla de estado de la conexión |
| `prepare_parent_screen_destruction` | Callback que se invoca justo antes de que se destruya la pantalla anfitriona durante una transición de navegación |

---

### `ConnectionStatusComponent`

La clase del widget. Es propietaria del árbol de objetos LVGL del indicador y gestiona todo el ciclo de vida de las suscripciones y los temporizadores.

#### API pública

| Método | Descripción |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Constructor — crea los objetos LVGL, se suscribe a los callbacks de valores y establece el estado visual inicial |
| `~ConnectionStatusComponent()` | Destructor — cancela las suscripciones de los callbacks (si aún no se ha hecho) y elimina los objetos LVGL |
| `updateOrientation(angle)` | Reposiciona el indicador cuando la pantalla rota (0°, 90°, 180°, 270°) |
| `updatePosition(align, x, y)` | Mueve el indicador a una nueva ancla sin reconstruirlo |
| `updateConfig(config)` | Sustituye la configuración completa en tiempo de ejecución |
| `prepareForDestruction()` | Cancela la suscripción a `ESP3DValues` y marca una bandera; es seguro llamarlo dentro de un callback de evento de LVGL |
| `isValid()` | Devuelve `true` si la construcción se ha realizado correctamente y el componente está operativo |
| `get_x_position(get_orientation)` | Ayudante estático — devuelve el desplazamiento X correcto para la orientación actual o para una orientación predeterminada |
| `get_y_position(get_orientation)` | Ayudante estático — desplazamiento Y |
| `get_alignment(get_orientation)` | Ayudante estático — `lv_align_t` para la orientación actual |
| `getHostScreen()` | Estático — devuelve qué tipo de pantalla posee actualmente el componente |

---

## Jerarquía de objetos LVGL

```mermaid
graph TD
    parent["parent lv_obj_t\n(raíz de la pantalla anfitriona)"]
    cc["click_container_\n(lv_obj_t - transparente, dimensionado para el objetivo táctil)"]
    img["img_\n(lv_img - icono de estado)"]
    spinner["spinner_\n(lv_spinner - se muestra durante el estado 'T')"]
    pc["press_circle_\n(lv_obj - retroalimentación visual de la pulsación)"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** — un contenedor invisible de tamaño táctil registrado con el callback `LV_EVENT_CLICKED`. Hacerlo más grande que el icono garantiza un objetivo táctil cómodo en pantallas pequeñas.
- **`img_`** — representa la imagen del icono de estado desde la partición `ui_resources`.
- **`spinner_`** — un spinner animado de LVGL, visible solo cuando el estado es **conectando** (`T`).
- **`press_circle_`** — un círculo translúcido que parpadea brevemente cuando el usuario toca, proporcionando una respuesta táctil.

---

## Modelo de estado de conexión

El componente sigue **dos caracteres de estado independientes** — uno para la capa de transporte y otro para el servidor CNC — y los combina en un único estado de visualización.

```mermaid
stateDiagram-v2
    [*] --> Unknown : inicial (ambos = '?')

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' o server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport cambia a 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport o server vuelve a '?'
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : reintentando

    Connected : C - Control completo\nIcon: connected\nSpinner: hidden
    Connecting : T - Conectando\nIcon: hidden\nSpinner: visible
    AuthFailed : A - Autenticación fallida\nIcon: warning\nSpinner: hidden
    RadioOff : dot - Radio apagada\nIcon: radio-off\nSpinner: hidden
    Unknown : ? - Desconectado\nIcon: disconnected\nSpinner: hidden
```

### Referencia de caracteres de estado

| Carácter | Semántica | Visual |
|------|----------|--------|
| `?` | Desconectado / sin señal | Icono de desconectado |
| `.` | Radio apagada (WiFi/BT desactivado) | Icono de radio apagada |
| `T` | Conectando el transporte o el servidor | Indicador animado |
| `A` | Autenticación fallida | Icono de advertencia |
| `C` | Conectado — control CNC completo | Icono de conectado |

El método privado `compute_display_state()` asigna la combinación de `_transport_status_` y `_server_status_` a un único código de estado `uint8_t`, que después `update_connection_status()` utiliza para seleccionar el visual correcto de LVGL.

---

## Flujo de datos — Actualización de estado

```mermaid
sequenceDiagram
    participant Transport as Transporte de comunicación<br/>(serie / BLE / socket / USB)
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [instancia]
    participant LVGL as Hilo de la interfaz LVGL (núcleo 1)

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: invoca el callback suscrito
    Static->>Instance: delega en la instancia actual
    Instance->>Instance: actualiza _transport_status_\no _server_status_
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\nmostrar/ocultar img_, spinner_, press_circle_
```

**¿Por qué callbacks estáticos?** `ESP3DValues::subscribe()` acepta un puntero a función simple (`callbackFunctionPtr_t`). Los punteros a funciones miembro no estáticas de C++ no son compatibles con los punteros a funciones simples. El wrapper estático `static_on_status_update` mantiene una referencia a la instancia actual mediante `host_screen_static_`, uniendo ambos mundos a la vez que mantiene el estado de la instancia privado.

---

## Flujo de transición de clic a pantalla

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [static]
    participant Timer as lv_timer (disparo único)
    participant OpenCB as open_status_screen_cb() [static]
    participant CSS as connection_status_screen::create()

    User->>CC: toque
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: guarda la config en pending_config_\nllama a prepare_parent_screen_destruction (si está definida)
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: se aplaza al siguiente tick de LVGL\nseguro: evita destruir objetos dentro del callback
    Timer->>OpenCB: se activa en el siguiente tick
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: Se muestra la pantalla de estado de la conexión
```

> **Regla de seguridad de LVGL:** Los objetos de pantalla nunca deben destruirse *dentro* de un callback de evento — hacerlo conlleva el riesgo de un uso-after-free dentro del mismo ciclo de despacho de LVGL. El temporizador de un solo uso aplaza el cambio de pantalla al siguiente tick, que es el patrón seguro establecido en todo este código. Consulte [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) para conocer la justificación completa.

---

## Compatibilidad con la orientación

El mando CNC puede montarse en cualquiera de cuatro orientaciones. El componente lo admite mediante:

- **`updateOrientation(angle)`** — llamado por la pantalla host cuando el codificador o los ajustes cambian el ángulo de visualización.
- **Ayudantes estáticos** (`get_x_position`, `get_y_position`, `get_alignment`) — permiten a las pantallas host consultar la colocación correcta *antes* de que se construya el componente, de modo que el `ConnectionStatusConfig` inicial ya sea correcto según la orientación.

```mermaid
flowchart LR
    OS["Configuración de orientación\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\nconstructor o updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## Ciclo de vida

```mermaid
flowchart TD
    A([La pantalla host crea el componente]) --> B[Constructor\ncrea objetos LVGL\nse suscribe a ESP3DValues]
    B --> C{isValid?}
    C -- No --> ERR([Componente inerte\nis_valid_ = false])
    C -- Sí --> D[En ejecución\nRecibe callbacks de estado\nGestiona eventos de toque]
    D --> E[prepareForDestruction\ncancela las suscripciones de callbacks\nestablece la bandera]
    E --> F[Destructor\nelimina objetos LVGL]
    F --> G([Destruido])
```

`prepareForDestruction()` está separado intencionadamente del destructor para que las pantallas anfitrionas puedan llamarlo de forma segura durante los callbacks de eventos de LVGL, antes de que se ejecute el destructor de C++. Esta finalización en dos fases evita invocaciones obsoletas de callbacks después de que la pantalla contenedora haya comenzado su destrucción.

---

## Miembros estáticos — Justificación del diseño

Tres miembros son `static` en la clase:

| Miembro estático | Función |
|---|---|
| `host_screen_static_` | Rastrea qué `ESP3DScreenType` posee actualmente el componente; lo utiliza el callback estático para encaminar las actualizaciones a la instancia correcta |
| `screen_timer_` | Mantiene el identificador pendiente del temporizador de un solo disparo; evita una doble creación si el usuario toca rápidamente |
| `pending_config_` | Almacena la configuración capturada en el momento del clic para que `open_status_screen_cb` pueda leerla después de que la instancia pueda haberse destruido |

Solo hay **un** `ConnectionStatusComponent` activo por pantalla a la vez, y por eso estos pueden ser estáticos sin riesgo.

---

## Dependencias

| Dependencia | Qué aporta |
|---|---|
| `esp3d_values.h` ([módulo ESP3DValues](values.md)) | Bus de valores observables — `subscribe()` / `unsubscribe()`, entrega las actualizaciones de estado del transporte y del servidor |
| `screens/esp3d_screen_type.h` | El enum `ESP3DScreenType` que identifica todas las pantallas navegables |
| `connection_status_screen.h/.cpp` ([Pantallas comunes](connection_status_screen.md)) | La superposición a pantalla completa que se abre al tocar; acepta `ConnectionStatusScreenConfig`, que lleva `return_screen` |
| LVGL (`lvgl.h`) | Kit de widgets — `lv_obj_t`, `lv_img`, `lv_spinner`, `lv_timer`, sistema de eventos |

---

## Ejemplo de integración

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

Durante la destrucción de la pantalla:

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## Cambios en a14

- **Sin excepciones desde el constructor.** Los llamadores usan `new (std::nothrow)` y comprueban `isValid()`; una excepción llegaría a `std::terminate`. En caso de fallo, el constructor sale antes y revierte lo que ya ha hecho (el registro del componente en `ui_manager`, las suscripciones de valores), y `is_valid_` solo se establece cuando la construcción se completa correctamente. El destructor omite entonces `prepareForDestruction()` para un componente construido parcialmente.
- **`updateThemeColor()`** vuelve a aplicar todos los colores dependientes del tema: el borde del círculo de pulsación (`ESP3D_ACCENT_SELECT_COLOR`), el arco del spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) y el recolorizado del estado, recalculado a partir de los caracteres de transporte / servidor almacenados en caché (`compute_display_state()`). La pantalla de ajustes lo llama en una vista previa del tema en vivo y cuando se aplica un tema.
- Las capas de radio escriben `connection_status` / `server_status` solo cuando la radio es el enlace CNC (`ESP3DNetwork::radioIsCncLink()`, consulte [network.md](network.md)), por lo que, con un enlace CNC serie y WiFi para el acceso remoto, el icono sigue únicamente el transporte CNC.

---

## Documentación relacionada

| Documento | Tema |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | La superposición a pantalla completa que abre este componente al tocarla |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Patrones de transición de pantalla seguros (destrucción basada en temporizador) |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Arquitectura general de pantallas / componentes |
| [`values.md`](values.md) | Sistema observable `ESP3DValues` — cómo funcionan las suscripciones de estado |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte y el modelo de estado `?` / `T` / `C` / `A` / `.` |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | Pantalla hermana de FluidNC que integra este componente |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | Pantalla hermana de FluidNC que integra este componente |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | Pantalla hermana de FluidNC que integra este componente |
