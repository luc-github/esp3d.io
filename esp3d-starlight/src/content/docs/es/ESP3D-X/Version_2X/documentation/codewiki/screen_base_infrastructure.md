---
title: "Infraestructura base de pantalla"
---

# Infraestructura base de pantalla

## Introducción

El módulo `screen_base_infrastructure` define las tres clases fundamentales sobre las que se
construye cada pantalla LVGL del sistema de interfaz de ESP3D-TFT:

| Clase | Cabecera | Función |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | Base raíz — pantalla LVGL + contenedor rotable + tira de botones virtuales |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | Amplía `GenericScreen` con un componente de selección radial de secciones |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | Amplía `GenericScreen` con un componente de navegación por lista desplazable |

Todas las pantallas concretas del proyecto heredan de una de estas tres clases. La infraestructura
gestiona la propiedad de los objetos LVGL, la rotación de la orientación, los callbacks de tema e
idioma, la gestión de los botones virtuales, la destrucción segura en dos fases y la protección de
las transiciones, de modo que cada pantalla solo implementa su propia lógica de contenido.

---

## Descripción general de la arquitectura

### Jerarquía de clases

```mermaid
classDiagram
    class GenericScreen {
        -lv_obj_t* screen_
        -lv_obj_t* container_
        -VirtualButtonsComponent* virtual_buttons_
        -bool is_valid_
        -bool is_prepared_for_destruction_
        -int32_t orientation_
        -ComponentType component_type_
        +static bool transition_in_progress_
        +static ESP3DScreenType host_screen_static_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
        +getVirtualButtons() VirtualButtonsComponent*
        +updateButtonsStyles()
        +getHostScreen()$ ESP3DScreenType
    }

    class CircularMenuScreen {
        -CircularMenuComponent* circular_menu_
        -bool is_prepared_for_destruction_screen_
        +getCircularMenu() CircularMenuComponent*
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        -ListMenuComponent* list_menu_
        -bool is_prepared_for_destruction_screen_
        +getListMenu() ListMenuComponent*
        +prepareForDestruction()
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +updateOrientation(angle)
        +updateButtonsStyles(force)
        +prepareForDestruction()
        +isValid() bool
    }

    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +releaseSection(section_id)
        +navigateToNextSection(direction)
        +update_section_icon(id, img)
        +update_section_color_and_mode(id, color, mode)
        +enableEncoderFor(index)
        +prepareForDestruction()
        +isValid() bool
    }

    class ListMenuComponent {
        +move_to_index(idx)
        +move_up()
        +move_down()
        +updateItemList(items, count, size)
        +refresh_visible_items()
        +setFooterActionZoneEnabled(enabled, count)
        +setEncoderInterceptCallback(cb, data)
        +prepareForDestruction()
        +isValid() bool
    }

    class RotaryBaseComponent {
        <<abstract>>
        +processEncoderStep(direction, step, total)*
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen
    GenericScreen *-- VirtualButtonsComponent
    CircularMenuScreen *-- CircularMenuComponent
    ListMenuScreen *-- ListMenuComponent
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
```

### Posición del módulo en el framework de la interfaz de usuario

Este módulo se sitúa en la base estructural de `UI_Framework_&_Screens`. Todos los demás módulos de
pantalla dependen de él de forma ascendente; nada de este módulo depende de ninguna pantalla concreta.

```mermaid
graph TD
    UI[Marco de UI y pantallas]
    UC[ui_core\nUIManager · recursos · instantánea]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← este módulo"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[módulos de firmware\nfluidnc · grbl · grblhal]

    UI --> UC
    UI --> COMP
    UI --> CS
    CS --> SBI
    CS --> MODAL
    CS --> NET
    CS --> SET
    CS --> CONN
    CS --> SYS
    UI --> CNC
    CNC --> FW

    SBI -.->|base para| MODAL
    SBI -.->|base para| NET
    SBI -.->|base para| SET
    SBI -.->|base para| CONN
    SBI -.->|base para| SYS
    SBI -.->|base para| CNC
    SBI -.->|base para| FW

    style SBI fill:#d4edda,stroke:#155724
```

### Mapa de propiedad de los componentes

```mermaid
graph LR
    GS[GenericScreen] -->|crea y posee| SCR[lv_obj_t screen_]
    GS -->|crea y posee| CNT[lv_obj_t container_]
    GS -->|crea y posee| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|hereda| GS
    CMS -->|crea y posee| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|hereda| GS
    LMS -->|crea y posee| LMC[ListMenuComponent]

    CMC -->|implementa| RBC[RotaryBaseComponent]
    LMC -->|implementa| RBC
```

---

## GenericScreen

**Archivo:** `main/display/screens/generic_screen.h`

### Propósito

`GenericScreen` posee los tres objetos LVGL fundamentales que toda pantalla necesita:

- **`screen_`** — el objeto raíz de pantalla de LVGL, cargado por `lv_screen_load` (sin animación) en el
  constructor, que a continuación elimina la pantalla anterior de forma síncrona.
- **`container_`** — un contenedor hijo a pantalla completa que contiene el contenido real de la
  pantalla y es el objeto que se rota cuando cambia la orientación.
- **`virtual_buttons_`** — un `VirtualButtonsComponent` que representa la fila de botones físicos (o
  que emula los controles de hardware en compilaciones solo táctiles) y envía los callbacks
  `on_press`/`on_release` a la pantalla propietaria.

En la construcción, la clase también registra la pantalla en `UIManager` y se suscribe a las
notificaciones de cambio de orientación, tema e idioma mediante la infraestructura de callbacks del
gestor.

### Constructor

```cpp
GenericScreen(
    lv_obj_t*                  parent,           // nullptr for a root screen
    ESP3DScreenType            host_screen,       // enum ID for this screen
    const virtual_button_conf_t configs[],        // BUTTONS_NB button descriptors
    void*                      user_data,         // forwarded to button callbacks
    int32_t                    angle = 0,         // initial rotation (tenths of degrees)
    ComponentType              component_type = ComponentType::generic_screen
);
```

- `parent` es `nullptr` para una pantalla de primer nivel; un valor no nulo incrusta la pantalla
  como widget secundario (raro).
- `host_screen` es el valor del enum `ESP3DScreenType` que identifica esta pantalla ante
  `UIManager::registerScreen` / `UIManager::getScreen`.
- `configs` debe ser un array de exactamente `BUTTONS_NB` descriptores `virtual_button_conf_t`. Cada
  descriptor lleva la imagen del icono, el estado activado/desactivado, el indicador de sensibilidad
  de bloqueo y los punteros de callback `on_press`/`on_release`.
- `angle` está en décimas de grado (0, 900, 1800, 2700), en correspondencia con
  `UIManager::getOrientationAngle`.

Después de la construcción, compruebe `isValid()` antes de usar el objeto: una asignación de LVGL
que falle deja el objeto en un estado no válido.

### Interfaz pública

| Método | Descripción |
|---|---|
| `isValid() const` | Devuelve `true` cuando todos los objetos de LVGL se han asignado correctamente. |
| `getScreen() const` | Devuelve el objeto de pantalla `lv_obj_t*` subyacente. |
| `getContainer() const` | Devuelve el contenedor de contenido rotable. |
| `getVirtualButtons() const` | Devuelve el `VirtualButtonsComponent` propio. |
| `prepareForDestruction()` | Inicia el desmontaje en dos fases (ver más abajo). |
| `showContainerFrame(bool)` | Alterna un borde de depuración alrededor del contenedor (ayuda de diagnóstico). |
| `rotateContainer(int32_t angle)` | Aplica un nuevo ángulo de rotación a `container_` y actualiza los botones virtuales. |
| `updateButtonsStyles()` | Propaga los colores del tema actual a todos los botones virtuales. |
| `getHostScreen()` (estático) | Devuelve el `ESP3DScreenType` de la pantalla cargada actualmente. |

El indicador estático `transition_in_progress_` se declara `protected` y lo acceden tanto las
pantallas concretas como las dos subclases. Se establece al inicio del constructor de `GenericScreen`
y se limpia al final (carga de la pantalla + eliminación de la pantalla anterior).

### Ciclo de vida y seguridad de las transiciones

Las pantallas **nunca deben destruirse de forma sincrónica desde un callback de evento de LVGL**. El
patrón seguro que se utiliza en todo el proyecto es:

1. Dentro del callback, marcar los botones virtuales y crear un `lv_timer` de un solo disparo
   (`cleanup_timer_cb`, 0 ms) para salir del contexto del callback (`ESP3D_TRANSITION_START`).
2. Dentro de `cleanup_timer_cb`, llamar a `prepareForDestruction()` (indicadores de protección en la
   pantalla y en el `VirtualButtonsComponent`, cancelación de suscripciones, temporizadores
   eliminados, punteros restablecidos) y después crear un segundo temporizador de un solo disparo
   (`transition_timer_cb`, 50 ms, no bloqueante).
3. `transition_timer_cb` llama a `createScreen(target)`. El constructor de `GenericScreen` de la
   nueva pantalla la carga con `lv_screen_load` (sin animación) y después elimina la pantalla
   anterior **de forma sincrónica** (`lv_obj_del`), lo que ejecuta el `onScreenDestroy()` de la
   pantalla anterior.

Este patrón de dos temporizadores garantiza:
- Que no se ejecuten callbacks de LVGL sobre objetos que se están eliminando.
- Que no se destruyan objetos a mitad de un ciclo de renderizado.
- Que `transition_in_progress_` se establece mientras se ejecuta el constructor para suprimir
  transiciones reentrantes.

Detalles y el estado del antiguo `vTaskDelay` de 50 ms en el constructor:
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Eliminación de la pantalla anterior*.

`GenericScreen::prepareForDestruction()` llama a
`virtual_buttons_->prepareForDestruction()` y establece `is_prepared_for_destruction_ = true`.
Las subclases que sobrescriben `prepareForDestruction()` deben llamar a
`GenericScreen::prepareForDestruction()` (o, como mínimo, gestionar sus propios subcomponentes)
antes de la llamada a la clase base.

### Compatibilidad con la orientación

`rotateContainer(int32_t angle)` es el único punto de entrada para los cambios de orientación. Esto:
1. Aplica `lv_obj_set_style_transform_rotation` sobre `container_`.
2. Llama a `virtual_buttons_->updateOrientation(angle)` para que también roten las regiones de
   detección de los botones.

`UIManager` emite una notificación de cambio de orientación; el callback registrado en la pantalla
concreta llama a `rotateContainer`.

---

## CircularMenuScreen

**Archivo:** `main/display/screens/circular_menu_screen.h`

### Propósito

`CircularMenuScreen` añade un `CircularMenuComponent` encima de `GenericScreen`. Es la base de
cualquier pantalla que presenta un menú radial — secciones dispuestas alrededor de un disco
central — donde el usuario navega rotando un codificador físico o arrastrando un manejador táctil
(en las compilaciones solo táctiles).

Usado por: `main_screen`, `settings_screen` (variantes CNC).

### Constructor

```cpp
CircularMenuScreen(
    lv_obj_t*                    parent,
    ESP3DScreenType              host_screen,
    const circular_menu_conf_t&  menu_config,      // sections, callbacks, geometry
    const virtual_button_conf_t  button_configs[],
    void*                        user_data,
    int32_t                      angle = 0
);
```

`menu_config` (tipo `circular_menu_conf_t`) contiene:
- Una matriz de descriptores `SectionData` — uno por cada porción del menú circular — que describe su imagen de icono, una etiqueta traducible, el estado activado/desactivado, la sensibilidad de bloqueo y los callbacks `on_press`/`on_release`.
- Indicios de geometría (radio exterior, radio interior) que se utilizan al distribuir los iconos y los arcos.

### Interfaz pública

| Método | Descripción |
|---|---|
| `getCircularMenu() const` | Devuelve el `CircularMenuComponent` propio. |
| `showMenu()` | Delega en `CircularMenuComponent::showMenu()`: hace visible el menú. |
| `prepareForDestruction()` override | Llama a `circular_menu_->prepareForDestruction()` y después a la clase base. |

Las pantallas concretas acceden a `getCircularMenu()` para:
- Actualizar los iconos de las secciones (`update_section_icon`).
- Actualizar los colores de las secciones y los modos de color (`update_section_color_and_mode`).
- Simular la selección programática de una sección (`simulate_click` / `releaseSection`).
- Habilitar el foco del codificador en un índice de submodo concreto (`enableEncoderFor`).

### Interacción del codificador y la pantalla táctil

`CircularMenuComponent` hereda de `RotaryBaseComponent`. En cada evento del codificador, la clase base
acumula los pasos con antirrebote y después ejecuta `processEncoderStep` en `CircularMenuComponent`,
que llama a `navigateToNextSection` para mover el arco resaltado en sentido horario o antihorario.

En compilaciones solo táctiles (`!ESP3D_HARDWARE_ENCODER_FEATURE`) el componente crea un objeto de
arrastre en el disco central. Al arrastrarlo se calcula un ángulo polar absoluto, se asigna a la porción
más cercana mediante `getSectionAtAngle` y se selecciona esa sección directamente: en esta ruta no hay
acumulación de pasos. Al soltarlo, el tirador vuelve a la sección seleccionada mediante
`updateHandlePosition`.

La última sección seleccionada para cada `ESP3DScreenType` se conserva entre transiciones de pantalla en
el vector estático `menu_memories_` (búsqueda lineal simple con clave `screen_id`). En la construcción,
`determineInitialSection()` restaura la selección conservada.

---

## ListMenuScreen

**Archivo:** `main/display/screens/list_menu_screen.h`

### Propósito

`ListMenuScreen` añade un `ListMenuComponent` sobre `GenericScreen`. Es la base de cualquier pantalla
que muestra una lista desplazable y seleccionable: entradas de ajustes, códigos de idioma, velocidades
de baudios, nombres de archivo, etc.

Utilizado por: `baudrate_screen`, `polling_screen`, `screen_timeout_screen`,
`output_selection_screen`, `languages_screen`, `files_screen` (variantes de grbl / grblhal / fluidnc),
`macros_screen`, `settings_list_screen`, `wifi_scan_screen`, `scan_bt_screen`,
`server_scan_screen`.

### Constructor

```cpp
ListMenuScreen(
    lv_obj_t*               parent,
    ESP3DScreenType         host_screen,
    const char*             title_text,            // header label
    const void*             items,                 // opaque pointer to item array
    uint32_t                item_count,
    uint32_t                item_size,             // sizeof(item type)
    void (*display_cb)(lv_obj_t*, const void*, void*, void*),  // render one row
    void (*click_cb)(const void*, void*, void*),               // handle row tap
    const virtual_button_conf_t button_configs[],
    int32_t                 initial_selection = -1,
    void*                   user_data = nullptr,
    int32_t                 angle = 0
);
```

La lista almacena un puntero **con tipo borrado** a la matriz de elementos de quien llama y lo
vuelve a convertir mediante aritmética con `item_size`. Esto permite que el componente maneje
cualquier tipo de elemento *plain-old-data* sin plantillas. El componente no es responsable de la
duración de vida de `items`; la pantalla propietaria debe mantener la matriz viva.

`display_cb` recibe `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`.
Las implementaciones llaman a las utilidades de estilo de `UIManager` (`applyListNodeStyle`,
`applyLabelStyle`, etc.) para representar el contenido de la fila.

`click_cb` recibe `(const void* item, void* list_ptr, void* user_data)` y lo invoca
`ListMenuComponent` cuando se toca una fila o se confirma con una pulsación del codificador.

### Interfaz pública

| Método | Descripción |
|---|---|
| `getListMenu() const` | Devuelve el `ListMenuComponent` propio. |
| Sobrescritura de `prepareForDestruction()` | Llama a `list_menu_->prepareForDestruction()` y después a la clase base. |

Las pantallas concretas acceden a `getListMenu()` para:
- Navegar programáticamente: `move_to_index`, `move_up`, `move_down`.
- Actualizar el contenido tras una actualización asíncrona de datos: `updateItemList`,
  `refresh_visible_items`.
- Anotar filas: `tagListNodeStatusColor`, `tagListNodeNonSelectable` (mediante `UIManager`).
- Configurar la zona de acción opcional del pie: `setFooterActionZoneEnabled` (utilizada por
  `macros_screen` y `files_screen` para ofrecer un interruptor emulado por táctil).
- Interceptar los movimientos del codificador con fines distintos de la navegación:
  `setEncoderInterceptCallback` (utilizado por `macros_screen` para admitir el modo de
  reordenación arrastrando).
- Actualizar el texto del pie (símbolo del modo actual): `update_footer_text`.

### Interacción del codificador y la pantalla táctil

`ListMenuComponent` amplía `RotaryBaseComponent`. `processEncoderStep` mueve la selección un
elemento hacia arriba (paso en sentido antihorario) o hacia abajo (paso en sentido horario).
Cuando la selección alcanza uno de los límites y `needs_scrolling()` es cierto, la ventana visible
se desplaza para mantener el elemento seleccionado en pantalla.

El botón DOWN integrado en el pie ofrece una navegación táctil equivalente a un paso del codificador
hacia abajo. Cuando se llama a `setFooterActionZoneEnabled` con `switch_cycle_count >= 2`, la zona
izquierda del pie se conecta como emulador de interruptor táctil mediante
`VirtualButtonsComponent::attachSwitchEmulation`, lo que genera los mismos eventos
`LV_EVENT_SWITCH_RELEASED` que un interruptor físico, sin ningún cambio en el controlador de eventos
de la pantalla consumidora.

Un callback de intercepción del codificador opcional (`setEncoderInterceptCallback`) permite que una
pantalla consuma los eventos del codificador antes de la navegación predeterminada —por ejemplo,
para mover elementos hacia arriba o hacia abajo en un modo de reordenación— y devolver `true` para
suprimir el desplazamiento normal.

---

## Flujos de datos

### Flujo de creación de pantalla

```mermaid
flowchart TD
    A["Se llama a create() en la pantalla concreta\np. ej. baudrate_screen::create"] --> B{¿Qué diseño?}
    B -->|lista| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|circular| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|personalizado| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["Constructor de GenericScreen\ncrea screen_ + container_\ncrea VirtualButtonsComponent\nse registra en UIManager"]
    D --> F
    E --> F

    C --> G["Constructor de ListMenuComponent\nconstruye barra de título · lista de nodos virtuales · pie"]
    D --> H["Constructor de CircularMenuComponent\nconstruye arcos · iconos · etiqueta central · secciones"]

    F --> I{"isValid()?"}
    G --> I
    H --> I
    I -->|false| J["esp3d_log_e - abortar"]
    I -->|true| K["Aplicar estilos · registrar suscripciones de valores\ncargar datos iniciales"]
    F --> L["lv_screen_load (sin animación)\nluego lv_obj_del(pantalla antigua) - síncrono"]
```

### Enrutamiento de entrada

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN[Botones GPIO]
        HW_ENC[Codificador rotatorio]
        HW_SW[Interruptor / Potenciómetro]
    end
    subgraph LVGL táctil
        TOUCH[Eventos del panel táctil]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["callback de pantalla\np. ej. onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["Actualizar el resaltado del arco\n+ etiqueta central"]
    LMC_NAV --> RENDER["Refrescar las filas de nodos\nvisibles"]
```

### Destrucción segura en dos fases

```mermaid
sequenceDiagram
    participant CB as Callback de evento
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as Componente CircularMenu / ListMenu
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: (eventos del codificador y táctiles ahora bloqueados)
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: (eventos de botón ahora bloqueados)
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: constructor: lv_screen_load(new) (sin animación),<br/>luego lv_obj_del(old screen) de forma sincrónica
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → se elimina la instancia
```

> **Regla crítica:** No llame nunca a `lv_obj_del()` en una pantalla desde el interior de un callback de evento de LVGL.
> Diferéntelo siempre mediante un temporizador. Consulte [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Detalle de la destrucción de CircularMenuScreen

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen (base)
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() sobrescrito
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: hecho
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: hecho

    Note over CMS: destructor ~CircularMenuScreen()
    CMS->>CMC: eliminar circular_menu_
    CMC->>CMC: destruye arcos, iconos y zonas de clic
    CMS->>GS: ~GenericScreen()
    GS->>VBC: eliminar virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## Patrones comunes

### Desmontaje de pantalla en dos fases

Todas las pantallas siguen este patrón; nunca elimine una pantalla de forma síncrona desde un callback:

```
[user action callback]
  → lv_timer_create(cleanup_timer_cb, 0 ms)   // leave the callback context

[cleanup_timer_cb]
  → prepareForDestruction()          // blocks all further events
  → lv_timer_create(transition_timer_cb, 50 ms)

[transition_timer_cb]
  → createScreen(target)
      → new GenericScreen: lv_screen_load(new)   // no animation
                           lv_obj_del(old)        // synchronous → old onScreenDestroy()
```

### `is_prepared_for_destruction_`

Tanto `GenericScreen` como cada componente (`VirtualButtonsComponent`, `CircularMenuComponent`,
`ListMenuComponent`) mantienen su propia bandera `is_prepared_for_destruction_`. Las comprobaciones
de guarda al inicio de cada controlador de eventos (`isPreparedForDestruction()`) evitan errores de
uso tras liberación (use-after-free) provocados por eventos que ya estaban en cola en el canal de
eventos de LVGL cuando comenzó el desmontaje.

### `transition_in_progress_` (estática)

Se declara como `protected` en `GenericScreen` y se comparte entre todas las pantallas concretas.
Cualquier código que vaya a desencadenar una nueva transición de pantalla comprueba primero esta
bandera y aborta si está activada. Esto evita transiciones reentrantes mientras el constructor de
`GenericScreen` carga la nueva pantalla y elimina la anterior.

### Registro en UIManager

El constructor llama a `UIManager::registerScreen(host_screen, screen_)` y los componentes llaman a
`UIManager::registerComponent(host_screen, component_type, this)`. `UIManager` los almacena en dos
tablas `unordered_map` con clave `ESP3DScreenType` y `ComponentType`. Los controladores de eventos
estáticos que necesitan acceder al componente activo usan `UIManager::getComponent(...)` en lugar de
capturar punteros `this` sin más, que no son seguros una vez que ha comenzado una transición.

---

## Dependencias

```mermaid
graph LR
    SBI[screen_base_infrastructure]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM["UIManager\nThemeStyles · ThemeColors · ThemeTimes"]
        EST[enumeración ESP3DScreenType]
        RES[esp3d_resources]
    end

    subgraph platform
        LVGL["LVGL\nlv_obj_t · lv_event_t · lv_timer_t"]
        LOG["esp3d_log\nesp3d_log_e · esp3d_log"]
    end

    SBI --> VBC
    SBI --> CMC
    SBI --> LMC
    SBI --> UIM
    SBI --> EST
    SBI --> LVGL
    SBI --> LOG
    CMC --> RBC
    LMC --> RBC
```

| Dependencia | Función |
|---|---|
| `VirtualButtonsComponent` | Tira de botones físicos y emulados que se representa en la parte inferior de la pantalla; gestionada por `GenericScreen`. Consulte [ui_components.md](ui_components.md). |
| `CircularMenuComponent` | Selector radial de secciones con navegación mediante codificador y arrastre táctil; gestionado por `CircularMenuScreen`. Consulte [ui_components.md](ui_components.md). |
| `ListMenuComponent` | Lista desplazable con título, pie y navegación por codificador; gestionada por `ListMenuScreen`. Consulte [ui_components.md](ui_components.md). |
| `RotaryBaseComponent` | Acumulador y distribuidor de pasos del codificador seguro para hilos; base de ambos componentes de menú. Consulte [ui_components.md](ui_components.md). |
| `UIManager` | Registro global de las pantallas y los componentes activos; origen de los callbacks de orientación/tema/idioma. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md). |
| `ThemeStyles` | Grupo compartido de `lv_style_t` inicializado una vez por tema, al que hacen referencia todos los auxiliares de aplicación de estilos. Consulte [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md). |
| `ESP3DScreenType` | Enum que identifica cada pantalla; clave en los registros de `UIManager`. |
| LVGL | Toda la creación de objetos, el estilo, la animación y la entrega de eventos. |
| `esp3d_log` | Registro estructurado de depuración y de errores; las macros se eliminan en tiempo de compilación en las compilaciones de producción. Consulte [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md). |

## Utilizado por

Los siguientes grupos de módulos construyen sus pantallas concretas sobre esta infraestructura:

- **`modal_dialog_screens`** — `input_screen`, `message_box_screen` (utilizan `GenericScreen`
  directamente mediante un diseño de teclado/modal personalizado, see [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).
- **`network_scan_screens`** — `wifi_scan_screen`, `scan_bt_screen`, `server_scan_screen`
  (utilizan `ListMenuScreen`).
- **`settings_selection_screens`** — `baudrate_screen`, `polling_screen`,
  `screen_timeout_screen`, `output_selection_screen`, `languages_screen` (utilizan `ListMenuScreen`).
- **`connection_status_screen`** — utiliza `GenericScreen` directamente para su diseño de solo estado.
- **`system_lifecycle_screens`** — `splash_screen`, `update_screen` (utilizan `GenericScreen`).
- **`cnc_shared`** — `main_screen`, `settings_screen` utilizan `CircularMenuScreen`; `jog_screen`,
  `status_screen`, `macros_screen`, `settings_list_screen` utilizan `ListMenuScreen`; see
  [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) para la capa de integración con CNC.
- **`fluidnc_module`**, **`grbl_module`**, **`grblhal_module`** — pantallas específicas de cada
  firmware (`files_screen`, `probe_screen`, `change_tool_screen`) construidas sobre `ListMenuScreen`
  y `GenericScreen`.

---

## Restricciones de hilos de LVGL

> ⚠️ **LVGL se ejecuta exclusivamente en el Core 1** (la `tft_ui_task`). Todas las operaciones
> sobre `lv_obj_t*`, incluida la construcción, la actualización y la eliminación de pantallas,
> deben realizarse en esa tarea.

| Regla | Justificación |
|---|---|
| Nunca llamar a `lv_obj_del()` dentro de un callback de evento | LVGL sigue recorriendo el árbol de objetos; la eliminación provoca corrupción |
| Diferir siempre la destrucción a un `lv_timer` | Garantiza la ejecución una vez que finaliza el ciclo de despacho actual de LVGL |
| Llamar a `prepareForDestruction()` antes de que se dispare cualquier temporizador | Evita que los callbacks en curso accedan a una pantalla parcialmente destruida |
| No construir objetos de pantalla desde el Core 0 | Los datos aportados desde las tareas del Core 0 deben pasar por las suscripciones de `ESP3DValues` enviadas a la tarea de LVGL |

Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para obtener el modelo completo de hilos y [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) para el patrón canónico de transiciones basado en temporizadores.

---

## Consideraciones de memoria

Este módulo está destinado a un ESP32 con recursos de RAM muy limitados (tan solo ~10 KB de montón
libre en modo Bluetooth):

- **`GenericScreen`** asigna un `VirtualButtonsComponent`. Las configuraciones de botones
  (`virtual_button_conf_t[BUTTONS_NB]`) son matrices pequeñas de tamaño fijo, sin crecimiento dinámico.
- **`CircularMenuScreen`** asigna un `CircularMenuComponent`, que internamente asigna las matrices
  `click_zones[]` e `icons[]` dimensionadas según el número de secciones. Utilice el número mínimo de
  secciones necesario.
- **`ListMenuScreen`** asigna un `ListMenuComponent`, que utiliza una **lista enlazada con desplazamiento
  virtual**: solo las filas visibles (`visible_lines_`) se instancian como objetos de LVGL,
  independientemente de `item_count`. Esto es crítico para las listas con muchas entradas (explorador de
  archivos, lista de idiomas, etc.).
- Todos los constructores establecen `is_valid_ = false` de forma predeterminada y solo lo establecen en
  `true` cuando el resultado es completamente correcto. **Compruebe siempre `isValid()` después de la
  construcción** antes de acceder a ningún miembro.

Para obtener orientación sobre la fragmentación del montón, see [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentación relacionada

| Documento | Relación |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema de pantallas general: UIManager, tipos de pantalla, ciclo de vida completo |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Patrones canónicos de transición segura basados en temporizadores; detalle de la secuencia de limpieza |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `CircularMenuComponent`, `ListMenuComponent`, `RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Arquitectura de `ThemeStyles`, funciones `apply*`, inventario de estilos por pantalla |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Integración del codificador físico, los botones, el potenciómetro y el interruptor |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Guía práctica sobre fragmentación del montón; reglas de asignación para compilaciones con recursos limitados |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Tokens de color (constantes `ESP3D_*`) referenciados por `ThemeStyles` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Integración con CNC que controla las actualizaciones del contenido de las pantallas |
