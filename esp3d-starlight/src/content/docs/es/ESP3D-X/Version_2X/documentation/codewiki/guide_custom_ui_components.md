---
title: "Creación de componentes de interfaz personalizados"
---

# Creación de componentes de interfaz personalizados
Archivos fuente relevantes

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## Propósito y alcance

Esta guía cubre los patrones y las mejores prácticas para crear componentes de interfaz reutilizables en el firmware PiBot CNC Pendant. Los componentes son elementos de interfaz independientes que pueden integrarse en varias pantallas, y ofrecen un comportamiento y un aspecto coherentes en toda la aplicación.

Este documento se centra en la arquitectura de los componentes, la gestión de su ciclo de vida y los patrones de integración. Para obtener información sobre la creación de pantallas completas de la aplicación, consulte **11.2 Adding New Screens**. Para los fundamentos del framework de interfaz, consulte **2.4 UI Layer** y **7.1 UIManager**

---

## Descripción general de la arquitectura de componentes

El firmware ofrece varios patrones para crear componentes de interfaz, según su complejidad y de que necesiten o no el tratamiento de entradas del codificador. `PanelComponent` es un contenedor especializado para elementos interactivos que admite tanto el modo de navegación como el modo de edición.

```mermaid
flowchart LR
    subgraph subGraph2 ["Compatibilidad de componentes"]
        UIMGR["UIManager (esp3d_ui.h) singleton ui_manager"]
        COMPTYPE["Enum ComponentType virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["Componentes reutilizables"]
        VBUTTONS["VirtualButtonsComponent (virtual_buttons_component.h) interfaz de 3 botones"]
        CMENU["CircularMenuComponent (circular_menu_component.h) Menú de navegación radial"]
        PANEL["PanelComponent (panel_component.h) Lista de elementos con modos de edición"]
        FWSTATUS["FirmwareStatusComponent (firmware_status.h) Indicador de estado"]
    end
    subgraph subGraph0 ["Clases base"]
        ROTARY["RotaryBaseComponent (rotary_base_component.h) Manejador abstracto de codificador"]
        GENERIC["GenericScreen (generic_screen.h) Clase base de pantalla"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

Jerarquía de la arquitectura de componentes

Fuentes:

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## Tipos de componentes y sus funciones

| Tipo de componente | Clase base | Propósito | Registro requerido |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | Ninguna | Interfaz de 3 botones con entrada física/virtual | Sí |
| `CircularMenuComponent` | `RotaryBaseComponent` | Menú de navegación radial con codificador | Sí |
| `PanelComponent` | `RotaryBaseComponent` | Cuadrícula/Lista de elementos con modos de foco y edición | Sí |
| `FirmwareStatusComponent` | Ninguna | Indicador de estado con manejador de clic | Sí |
| `GenericScreen` | Ninguna | Clase base que proporciona un contenedor estándar y una disposición de botones | Sí |

Fuentes:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## Patrón de ciclo de vida de los componentes

Todos los componentes siguen un ciclo de vida de destrucción estandarizado en dos fases para garantizar una limpieza segura ante eventos asíncronos y transiciones de pantalla.

```mermaid
stateDiagram-v2
    state "El componente gestiona eventos responde a las entradas del codificador actualiza la pantalla" as Active----note
    state "Bloquear nuevos eventos Indicador de seguridad para callbacks Evitar condiciones de carrera" as CleanupPhase----note
```

Máquina de estados del ciclo de vida del componente

Sources:

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### Banderas del ciclo de vida

Cada componente mantiene varias banderas para seguir su estado:

| Bandera | Propósito | Se establece durante |
| --- | --- | --- |
| `is_valid_` | El componente está operativo | Constructor (después de setup) [main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | Destrucción iniciada, bloquea eventos | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | Bandera estática para impedir cambios de pantalla simultáneos | Constructor de `GenericScreen` [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

Sources:

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## El patrón PanelComponent

`PanelComponent` es un componente reutilizable y potente que se utiliza en pantallas que requieren la selección de elementos y el ajuste de valores. Gestiona una colección de objetos `PanelItem`, cada uno de los cuales puede recibir el foco o editarse mediante el codificador rotatorio.

### Sistema de callbacks unificado

`PanelComponent` utiliza un `panel_callback_t` para notificar a la pantalla padre los cambios de estado, como la obtención del foco o las actualizaciones de valores.

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

Sources:

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### Gestión interactiva de elementos

Los elementos se añaden al panel con una lista de valores posibles. El componente se encarga de recorrer estos valores y de las actualizaciones visuales.

- `addItem()`: Añade un objeto de LVGL a la lista gestionada. Configura los eventos táctiles y las marcas si el elemento es editable [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()`: Mueve el foco visual y el destino del codificador a un ID concreto [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()`: Permite que la pantalla principal actualice el texto de la etiqueta (útil para las traducciones) [main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()`: Omite los elementos durante la navegación y aplica `LV_STATE_DISABLED` al objeto de LVGL [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

Sources:

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## Creación de un componente controlado por codificador

Los componentes que responden a la entrada de un codificador rotatorio deben heredar de `RotaryBaseComponent`.

```mermaid
flowchart LR
    subgraph subGraph1 ["Implementación concreta"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() anulación Maneja la lógica Nav frente a Edit"]
    end
    subgraph subGraph0 ["Contrato de RotaryBaseComponent"]
        ABSTRACT["RotaryBaseComponent (rotary_base_component.h)"]
        PURE["virtual puro: processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

Arquitectura del componente de codificador

Sources:

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### Implementación de processEncoderStep

La implementación debe sobrecargar `processEncoderStep` para definir cómo las rotaciones en sentido horario/antihorario afectan al estado del componente. `PanelComponent` utiliza dos modos: `PANEL_NAVIGATION_MODE` para cambiar de elemento y `PANEL_EDITING_MODE` para cambiar valores [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

Sources:

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## Integración con GenericScreen

`GenericScreen` proporciona una base para las pantallas que requieren un diseño estándar de 3 botones en la parte inferior, gestionado por `VirtualButtonsComponent`. También crea un `container_` estándar para el contenido principal de la interfaz de usuario.

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "devolver instancia"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

Integración del componente GenericScreen

Sources:

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

## Buenas prácticas

### 1. Seguridad de memoria (std::nothrow)

Los constructores deben usar `std::nothrow` para las asignaciones dinámicas, a fin de evitar que excepciones no capturadas bloqueen la tarea de LVGL.

- Referencia:`GenericScreen` asigna `virtual_buttons_` usando `std::nothrow`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. Gestión del búfer del codificador

Al crear un componente nuevo que utilice el codificador, limpie el búfer físico del codificador para evitar pulsos "fantasma" procedentes de pantallas anteriores.

- Referencia:`VirtualButtonsComponent::resetEncoderSteps()` se llama en el constructor de `PanelComponent` [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. Navegación receptiva

Defina límites de antirrebote y de acumulación adecuados para el tratamiento del codificador, de modo que la interfaz resulte receptiva y, al mismo tiempo, estable.

- Referencia:`PanelComponent` establece un umbral de antirrebote de 50 ms y límites de -10 a 10 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. Registro de componentes

Registre siempre los componentes en `UIManager` en el constructor y desregístrelos en `prepareForDestruction()`. Esto permite que el sistema de interfaz gestione correctamente el ciclo de vida del componente.

- Referencia:llamada a `ui_manager.registerComponent()` en [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

Sources:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
