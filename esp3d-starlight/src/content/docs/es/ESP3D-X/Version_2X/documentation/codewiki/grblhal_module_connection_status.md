---
title: "Módulo grblHAL — Componente de estado de conexión"
---

# Módulo grblHAL — Componente de estado de conexión

## Introducción

El módulo `grblhal_module_connection_status` proporciona el **widget de indicador de estado de conexión** que se utiliza en todas las pantallas del firmware grblHAL. Es un componente LVGL compacto y pulsable que ocupa de forma permanente la esquina de la pantalla del host y ofrece al operador una vista en tiempo real y de un vistazo del estado del enlace CNC. Un solo toque en el icono navega hasta la [pantalla de estado de conexión](connection_status_screen.md) completa.

El componente es arquitectónicamente idéntico a sus equivalentes en los módulos [fluidnc](fluidnc_module_connection_status.md) y [grbl](grbl_module_connection_status.md), con una extensión específica de grblHAL: el estado de conexión `"R"` (solo lectura / token PASSIVE), que no tiene equivalente en los otros destinos de firmware.

**Archivos fuente**

| Archivo | Función |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | Declaración de clase — `ConnectionStatusComponent`, `ConnectionStatusConfig` |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Hilo LVGL Core 1"
        HOST["Pantalla del host\n(status / jog / probe / change_tool)"]
        CSC["ConnectionStatusComponent\n(variante grblHAL)"]
        LVGL_OBJ["Objetos LVGL\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "Sistema de valores"
        VALUES["ESP3DValues\n(almacén observable)"]
        TRANSPORT["connection_status\n(carácter de transporte)"]
        SERVER["server_status\n(carácter del servidor)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (diferido)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"crea / posee"| CSC
    CSC -->|"se suscribe"| TRANSPORT
    CSC -->|"se suscribe"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"renderiza"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

---

## Modelo de estado de conexión

El componente sigue dos caracteres de estado independientes procedentes de `ESP3DValues` y los combina en un único byte `display_state` mediante `compute_display_state()`.

| Índice de origen | Campo miembro | Significado |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | Capa de enlace física/radio (UART, BT, WiFi…) |
| `ESP3DValuesIndex::server_status` | `_server_status_` | Sesión CNC a nivel de aplicación |

### Referencia de caracteres de estado

| Carácter | Nombre | Descripción | Solo grblHAL |
|------|------|-------------|:---:|
| `?` | Desconocido / Desconectado | Predeterminado; el transporte o la sesión aún no se ha establecido | |
| `.` | Radio desactivado | Transporte desactivado (WiFi/BT apagados) | |
| `T` | Conectando | El transporte se está conectando o el handshake con el servidor está en curso | |
| `A` | Autenticación fallida | El servidor rechazó la autenticación | |
| `C` | Conectado (completo) | Sesión establecida con control completo | |
| `R` | Conectado (solo lectura) | Conectado, pero sin el token PASSIVE de grblHAL — modo solo de visualización | ✓ |

> **Nota sobre PASSIVE de grblHAL:** El estado `"R"` es exclusivo de grblHAL. Indica que el mando CNC tiene una conexión activa, pero en ese momento no posee el token de control de movimiento, por lo que los comandos CNC están bloqueados. El icono refleja esta situación con un estado visual distinto. Las variantes grbl y fluidnc nunca emiten `"R"`.

---

## Estructura del componente

### `ConnectionStatusConfig`

Estructura de configuración simple; quien llama al componente la pasa en el momento de la construcción y puede actualizarla más tarde mediante `updateConfig()`.

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| Campo | Finalidad |
|-------|---------|
| `align` | Ancla de alineación de LVGL — el valor predeterminado es la esquina superior derecha |
| `x_offset` / `y_offset` | Desplazamiento fino dentro del ancla |
| `return_screen` | Pantalla a la que vuelve `connection_status_screen` al cerrarse |
| `prepare_parent_screen_destruction` | Callback opcional que se invoca justo antes de que se destruya la pantalla padre (p. ej., para cancelar la suscripción de los componentes hermanos) |

---

### `ConnectionStatusComponent`

La clase principal del widget. Hay una instancia por cada pantalla anfitriona que incorpora un indicador de conexión.

#### Jerarquía de objetos de LVGL

```mermaid
graph TD
    PARENT["parent (contenedor de la pantalla anfitriona)"]
    CC["click_container_\n(transparente, detección de toques)"]
    PC["press_circle_\n(anillo de respuesta visual)"]
    IMG["img_\n(imagen del icono de estado)"]
    SP["spinner_\n(arco animado - solo estado T)"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| Objeto | Tipo de LVGL | Función |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | Área de impacto transparente; recibe `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | Resaltado circular que se muestra al pulsar como respuesta táctil |
| `img_` | `lv_obj_t` (imagen) | Muestra el icono correspondiente al estado de conexión actual |
| `spinner_` | `lv_obj_t` (spinner) | Arco giratorio; visible solo mientras `_transport_status_ == 'T'` |

#### API pública

| Método | Descripción |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Constructor — crea los objetos de LVGL y se suscribe a las actualizaciones de valores |
| `~ConnectionStatusComponent()` | Destructor — cancela la suscripción a los valores y elimina los objetos de LVGL de forma segura |
| `updateOrientation(angle)` | Vuelve a situar el widget para un nuevo ángulo de rotación de la pantalla |
| `updatePosition(align, x, y)` | Mueve el widget a una nueva ancla/desplazamiento sin volver a crearlo por completo |
| `updateConfig(config)` | Actualiza en caliente toda la configuración (útil cuando las transiciones de pantalla cambian el destino de retorno) |
| `prepareForDestruction()` | Lo llama la pantalla anfitriona antes de destruirse; desactiva los callbacks para evitar un uso posterior a la liberación de memoria |
| `isValid() → bool` | Guardia — devuelve `false` si la construcción ha fallado (error de asignación de memoria) |

#### Ayudantes estáticos (colocación según la orientación)

Estos ayudantes estáticos permiten que los componentes hermanos calculen sus propias posiciones en relación con el lugar donde aparecerá el icono de estado de conexión, incluso antes de que exista una instancia.

| Método | Descripción |
|--------|-------------|
| `get_x_position(get_orientation)` | Devuelve el desplazamiento en píxeles X ajustado a la orientación actual de la pantalla |
| `get_y_position(get_orientation)` | Devuelve el desplazamiento en píxeles Y ajustado a la orientación actual de la pantalla |
| `get_alignment(get_orientation)` | Devuelve el ancla `lv_align_t` ajustada a la orientación actual de la pantalla |
| `getHostScreen() → ESP3DScreenType` | Devuelve el tipo de pantalla del anfitrión actual — lo usa `connection_status_screen` para definir su destino de retorno |

---

## Flujo de datos y eventos

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Note over Values,CSC: Flujo normal de actualización de estado
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - almacena en _transport_status_ o _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• intercambiar el origen de img_\n• mostrar/ocultar spinner_\n• actualizar press_circle_

    Note over LVGL,Screen: Flujo de pulsación del usuario
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ almacena cfg\npara el callback del temporizador
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### Patrón de puente de callback

Los callbacks de eventos de LVGL son punteros a funciones C normales y no pueden transportar un puntero `this` de C++. El componente lo resuelve con miembros estáticos:

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

El patrón de navegación diferida mediante temporizador es **obligatorio** según las reglas de hilos de LVGL documentadas en [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md): los objetos de la interfaz nunca deben destruirse de forma síncrona dentro de un callback de evento.

---

## Ciclo de vida y seguridad

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : Objetos LVGL creados\nsuscripciones de valores activas\nis_valid_ = true
    Constructing --> Invalid : Asignación fallida\nis_valid_ = false

    Valid --> Updating : El callback de ESP3DValues se ejecuta
    Updating --> Valid : icono / spinner actualizado

    Valid --> PendingDestroy : La pantalla anfitriona llama a prepareForDestruction()
    PendingDestroy --> PendingDestroy : Los callbacks entrantes se descartan silenciosamente\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**Invariantes de seguridad clave:**

1. `is_valid_` se comprueba al inicio de `static_on_status_update`: los callbacks obsoletos posteriores a un fallo de construcción se descartan silenciosamente.
2. `is_prepared_for_destruction_` interrumpe todos los callbacks entrantes después de que se llama a `prepareForDestruction()`, lo que evita el acceso a objetos LVGL obsoletos durante la destrucción.
3. La navegación de pantalla **siempre se difiere** a un `lv_timer`: nunca se activa de forma síncrona dentro de un callback de evento de LVGL.
4. `pending_config_` (miembro estático) almacena la configuración para el callback del temporizador, evitando así una referencia colgante a una estructura asignada en la pila.

---

## Dependencias

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "Plataforma principal"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "Marco de interfaz de usuario"
        LVGL["Biblioteca LVGL"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "Destino de navegación"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (consumidores)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"se suscribe / lee"| VALUES
    CSC -->|"llamadas a lv_obj_*"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"instancia"| CSS
    STATUS -->|"incrusta"| CSC
    JOG -->|"incrusta"| CSC
    PROBE -->|"incrusta"| CSC
    TOOL -->|"incrusta"| CSC
```

| Dependencia | Tipo | Notas |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | En tiempo de ejecución | Almacén observable que proporciona los eventos de cambio de `connection_status` y `server_status` |
| LVGL | Biblioteca externa | Todo el renderizado de widgets; restringido estrictamente al Core 1 |
| `UIManager` | Singleton | Suministra el ángulo de orientación actual para el posicionamiento |
| `ESP3DScreenType` | Enum | Identifica la pantalla anfitriona y el destino de navegación |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | Destino de navegación | Pantalla de detalle completo que se abre al tocar |

---

## Variantes entre firmwares

Los tres módulos de firmware exponen una **API pública idéntica** para `ConnectionStatusComponent` y `ConnectionStatusConfig`. La única diferencia de comportamiento está en `compute_display_state()`, que asigna los dos caracteres de estado sin procesar a un byte de estado de visualización:

| Variante | Estado adicional | Ruta de la cabecera |
|---------|-------------|-------------|
| **grblHAL** (este módulo) | `"R"` de solo lectura / token PASSIVE | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

Este diseño garantiza que todas las pantallas del host puedan actualizarse de forma idéntica en todos los objetivos de firmware — solo la variante grblHAL genera un aspecto distinto para el estado PASSIVE (`"R"`).

---

## Patrón de uso

Incrustación típica en una pantalla del host de grblHAL:

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **Nota de memoria:** Use `new (std::nothrow)` y compruebe siempre `isValid()`. El montículo integrado puede ser muy pequeño (< 1 KB de bloque libre mayor bajo carga). Nunca lance una excepción dentro de un evento o un callback de pantalla de LVGL — una excepción no capturada reinicia la placa. Consulte [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Cambios en a14

- **Sin excepciones desde el constructor.** Los llamadores usan `new (std::nothrow)` y comprueban `isValid()`; una excepción llegaría a `std::terminate`. En caso de fallo, el constructor retorna de forma anticipada y revierte lo que ya había hecho (registro del componente en `ui_manager`, suscripciones de valores), y `is_valid_` solo se establece cuando la construcción ha finalizado correctamente. A continuación, el destructor omite `prepareForDestruction()` para un componente construido parcialmente.
- **`updateThemeColor()`** vuelve a aplicar todos los colores dependientes del tema: el borde del círculo de pulsación (`ESP3D_ACCENT_SELECT_COLOR`), el arco del spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) y el recolorido del estado, recalculado a partir de los caracteres de transporte / servidor almacenados en caché (`compute_display_state()`). La pantalla de ajustes lo llama en una vista previa del tema en directo y cuando se aplica un tema.
- Las capas de radio escriben `connection_status` / `server_status` solo cuando la radio es el enlace CNC (`ESP3DNetwork::radioIsCncLink()`, ver [network.md](network.md)), por lo que con un enlace CNC serie y WiFi para el acceso remoto el icono sigue únicamente el transporte CNC.

---

## Documentación relacionada

| Documento | Relevancia |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | Pantalla de detalle completo a la que este componente navega al pulsar |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | Despachador de `createScreen()`; dirige `ESP3DScreenType::connection_status` a `connectionStatusScreen` |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | Pantalla del host que incrusta este componente |
| [`grblhal_module_probe`](grblhal_module_probe.md) | Pantalla del host que incrusta este componente y reacciona a `"C"` para liberar el bloqueo del sistema |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | Equivalente en grbl (API idéntica, sin el estado `"R"`) |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | Equivalente en fluidnc (API idéntica, sin el estado `"R"`) |
| [`values`](values.md) | Almacén observable `ESP3DValues` que alimenta las actualizaciones de estado |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida general de la conexión y semántica de los caracteres de estado |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema de pantallas de LVGL y reglas obligatorias de transición basadas en temporizador |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Fragmentación del montículo y patrones de asignación seguros para ESP32 |
