---
title: "Pantallas de diálogos modales"
---

# Pantallas de diálogos modales

## Descripción general

El módulo `modal_dialog_screens` proporciona dos implementaciones de diálogos modales a pantalla
completa para la interfaz de usuario del firmware del mando CNC Pibot: una **pantalla de entrada**
para la introducción interactiva de texto y números mediante teclado, y una **pantalla de cuadro de
mensajes** para diálogos informativos, de confirmación y de error. Ambas pantallas siguen los mismos
patrones arquitectónicos establecidos por `GenericScreen` y `UIManager`, y están diseñadas para
convivir de forma segura dentro del bucle de renderizado de un solo hilo de LVGL en el Core 1.

Ambos componentes se utilizan en toda la aplicación, desde pantallas específicas de CNC (jog, macros,
ajustes) hasta flujos a nivel de sistema (contraseña de Wi-Fi, PIN de BT, confirmaciones de
actualización de firmware). Nunca se instancian directamente desde el código de la aplicación; en su
lugar, unas funciones auxiliares específicas y un objeto de datos estructurado (`InputScreenData` /
`MessageBoxScreenData`) sirven como API pública.

---

## Arquitectura

```mermaid
graph TD
    subgraph modal_dialog_screens["módulo modal_dialog_screens"]
        IS["namespace inputScreen\n(input_screen.h/cpp)"]
        MB["namespace messageBoxScreen\n(message_box_screen.h/cpp)"]
    end

    GS["GenericScreen\n(generic_screen.h)"]
    UIM["UIManager\n(esp3d_ui.h)"]
    VBC["VirtualButtonsComponent\n(virtual_buttons_component.h)"]
    CKC["customKeyboard\n(custom_keyboard_component.h)"]
    LVGL["LVGL (lv_*)"]

    IS --> GS
    MB --> GS
    GS --> VBC
    GS --> LVGL
    IS --> CKC
    IS --> UIM
    MB --> UIM
    VBC --> LVGL
    CKC --> LVGL
```

Ambos espacios de nombres (`inputScreen`, `messageBoxScreen`) se construyen sobre `GenericScreen`, que
proporciona el objeto de pantalla LVGL base, el contenedor de contenido y la fila
`VirtualButtonsComponent` en la parte inferior. `inputScreen` además instancia un componente
`customKeyboard` dentro del contenedor. `UIManager` se utiliza para el registro y la cancelación
del registro de pantallas, el estilo según el tema y la gestión de la orientación.

---

## Relaciones entre componentes

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +prepareForDestruction()
        +isValid() bool
    }

    class KeyboardConfig {
        +lv_obj_t* parent
        +lv_obj_t* textarea
        +KeyboardType initial_type
        +on_ok_cb_t on_ok
        +on_cancel_cb_t on_cancel
        +bool allow_leading_zeros
    }

    class InputScreenData {
        +const char* title
        +const char* default_value
        +const char* unit
        +KeyboardType keyboard_type
        +float min_value
        +float max_value
        +uint8_t decimal_places
        +uint8_t max_length
        +bool allow_leading_zeros
        +bool allow_empty
        +on_ok_callback()
        +on_cancel_callback()
        +prepare_current_screen_destruction()
        +ESP3DScreenType return_screen
    }

    class MessageBoxScreenData {
        +MessageBoxType type
        +const char* title
        +const char* content
        +ESP3DScreenType return_screen
        +on_ok_callback()
        +on_yes_callback()
        +on_no_callback()
        +on_action_callback()
        +on_middle_callback()
        +on_screen_created_callback()
        +prepare_current_screen_destruction()
        +action_button_icon
        +middle_button_icon
    }

    GenericScreen *-- VirtualButtonsComponent
    InputScreenData ..> GenericScreen : crea
    InputScreenData ..> KeyboardConfig : usa
    MessageBoxScreenData ..> GenericScreen : crea
```

---

## Pantalla de entrada (`inputScreen`)

### Propósito

`inputScreen` presenta un diálogo de entrada a pantalla completa con un título, un área de texto de
una sola línea y un teclado virtual. Admite la entrada numérica, alfanumérica y de listas separadas
por punto y coma, con validación configurable del rango y de las cifras decimales. Es el único
mecanismo para recopilar valores de texto o numéricos del usuario en todas las pantallas.

### Tipos de teclado

| `enum` `KeyboardType` | Descripción | Conjunto de teclas |
|---|---|---|
| `Numeric` | Entrada numérica estándar | `0–9`, `.` (opcional), `-` (opcional), retroceso |
| `Alphanumeric` | Teclado completo de letras y símbolos | A–Z, 0–9, símbolos, páginas |
| `NumericListFloat` | Lista de decimales separada por punto y coma | `0–9`, `.`, `;`, retroceso |
| `NumericListInt` | Lista de enteros separada por punto y coma | `0–9`, `;`, retroceso |

En los teclados `Numeric`, el diseño se restringe aún más en tiempo de ejecución:

- Si `decimal_places == 0` → la tecla del punto decimal queda oculta → entrada solo de enteros.
- Si `min_value >= 0` → la tecla del signo menos queda oculta → entrada solo de valores positivos.
- Si `allow_leading_zeros == true` → modo PIN; los ceros iniciales se conservan y se omite el
  controlador de normalización `LV_EVENT_VALUE_CHANGED`.

### API pública

```cpp
namespace inputScreen {

// Full configuration-driven entry point
void create(const InputScreenData& data);

// Convenience wrappers
void show_numeric_input(ESP3DScreenType return_to,
                        const char* title,
                        const char* default_value,
                        const char* unit,
                        void (*on_ok)(const char*, void*),
                        float min_value = 0.0f,
                        float max_value = FLT_MAX,
                        uint8_t decimal_places = 0,
                        void* user_data = nullptr,
                        void (*prepare_cleanup)(void) = nullptr);

void show_text_input(ESP3DScreenType return_to,
                     const char* title,
                     const char* default_value,
                     void (*on_ok)(const char*, void*),
                     uint8_t max_length = 32,
                     void* user_data = nullptr,
                     bool allow_empty = false,
                     void (*prepare_cleanup)(void) = nullptr);

void show_pin_input(ESP3DScreenType return_to,
                    const char* title,
                    const char* default_value,
                    void (*on_ok)(const char*, void*),
                    uint8_t pin_length = 4,
                    void* user_data = nullptr,
                    bool allow_empty = false,
                    void (*prepare_cleanup)(void) = nullptr);

} // namespace inputScreen
```

**Valores predeterminados de `InputScreenData`** — `min_value = 0.0f`, `max_value = FLT_MAX`, `decimal_places = 0`,
`max_length = 32`, `allow_leading_zeros = false`, `allow_empty = false`, `unit_sections = false`.

### Secciones de unidad (a14)

Para los teclados de lista (`NumericListFloat`, `NumericListInt`), un valor almacenado puede contener una lista por unidad, `"mm;…;in;…"` ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), análisis en `esp3d_unit_sections.h`):

| Campo | Función |
|---|---|
| `unit_sections` | Activa el modo; `default_value` puede contener `mm;…;in;…`; `unit` se ignora en ese caso |
| `unit_inch` | Sección que se muestra primero (`true` = in) |
| `unit_mm` / `unit_in` | Unidad que se muestra en el título al editar cada sección (predeterminado `mm` / `in`) |

- En la creación, `parseUnitSections()` divide el valor; una lista antigua sin etiqueta se aplica a ambas unidades y se edita en la sección que se muestra primero.
- El teclado recibe la tecla de alternancia mm/in (`customKeyboard::enable_unit_toggle()`, see [ui_components.md](ui_components.md)). `on_unit_toggle()` mantiene el texto editado en su sección, muestra la otra y actualiza el título `"<title> (<unit>)"` (`apply_title_text()`).
- Al pulsar OK, `finalize_unit_sections()` valida cada sección no vacía como una lista numérica, recompon la lista con `composeUnitSections()` y a continuación comprueba que no esté vacía y `max_length`; `on_ok` recibe la cadena completa `mm;…;in;…`. Las operaciones de cadena están protegidas mediante `try` / `catch`.

### Lógica de validación

```mermaid
flowchart TD
    A([Botón OK liberado]) --> US{unit_sections?}
    US -- Sí --> USF[finalize_unit_sections\nvalidar cada sección, recomponer]
    USF -- válido --> OK
    USF -- no válido --> ERR
    US -- No --> B{¿Tipo numérico?}
    B -- Sí --> C[finalize_numeric_input\nnormalizar casos límite]
    B -- No --> D
    C --> D[update_input_buffer desde textarea]
    D --> E{¿Modo PIN?\nallow_leading_zeros}
    E -- Sí --> F{length == 0?}
    F -- allow_empty=true --> OK([Llamar al callback on_ok])
    F -- No --> G{length > max_length?}
    G -- No --> OK
    G -- Sí --> ERR([Pitido de error\nsin transición])
    E -- No --> H{length == 0?}
    H -- allow_empty=true --> OK
    H -- No --> I{KeyboardType?}
    I -- NumericListFloat --> J[validar lista separada por punto y coma\nvalores float > 0]
    I -- NumericListInt --> K[validar lista separada por punto y coma\nvalores int > 0]
    I -- Numeric --> L[análisis de strtof\ncomprobación de rango\ncomprobación de decimales]
    I -- Alphanumeric --> M[solo comprobación de longitud]
    J & K & L & M --> N{custom_validator?}
    N -- Sí --> O[llamar a custom_validator\ncopia escribible]
    O -- false --> ERR
    O -- true --> OK
    N -- No --> OK
```

### Estructura del diseño

```
┌─────────────────────────────────┐
│         Title (+ unit)          │  medium font, top-center
│  ┌───────────────────────────┐  │
│  │ Textarea (default_value)  │  │  big font for numeric, medium for text/list
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │                           │  │
│  │   Custom Keyboard         │  │  customKeyboard component
│  │   (type-dependent layout) │  │
│  │                           │  │
│  └───────────────────────────┘  │
│   [OK]         [ ]      [Back]  │  VirtualButtonsComponent
└─────────────────────────────────┘
```

---

## Pantalla de cuadro de mensaje (`messageBoxScreen`)

### Propósito

`messageBoxScreen` presenta una superposición a pantalla completa con una barra de título tipada, un
área de contenido de texto y hasta tres botones de acción. Se admiten cuatro tipos de diálogo, cada
uno con su propia codificación de color y su disposición de botones.

### Tipos de diálogo

| `MessageBoxType` | Color de la barra de título | Disposición de los botones | Uso típico |
|---|---|---|---|
| `Information` | `accent_active` (azul) | Centro: OK | Avisos, mensajes de estado |
| `Confirmation` | `accent_select` (oscurecido) | Izquierda: Sí, Derecha: No | Protección de acciones destructivas |
| `Error` | `accent_alert` (rojo) + contorno con brillo | Centro: OK | Condiciones de error |
| `InformationWithAction` | `accent_active` + contorno con brillo | Izquierda: Acción, Centro: Medio (opcional), Derecha: OK | Cambio de herramienta, operaciones con archivos |

Cuando `return_screen == ESP3DScreenType::none`, los botones se suprimen por completo, lo que permite
mostrar un cuadro de mensaje de progreso/estado que no se puede cerrar.

### API pública

```cpp
namespace messageBoxScreen {

// Full configuration-driven entry point
void create(const MessageBoxScreenData& data);

// Convenience wrappers
void show_information(ESP3DScreenType return_to, const char* title, const char* content,
                      void (*callback)(void*) = nullptr, void* user_data = nullptr,
                      void (*prepare_cleanup)(void) = nullptr);

void show_confirmation(ESP3DScreenType return_to, const char* title, const char* content,
                       void (*on_yes)(void*), void (*on_no)(void*) = nullptr,
                       void* user_data = nullptr,
                       void (*prepare_cleanup)(void) = nullptr);

void show_error(ESP3DScreenType return_to, const char* title, const char* content,
                void (*callback)(void*) = nullptr, void* user_data = nullptr,
                void (*prepare_cleanup)(void) = nullptr);

} // namespace messageBoxScreen
```

### Estructura del diseño

```
┌──────────────────────────────────┐
│  ╔═══════════ Title ════════════╗ │  accent-coloured title bar (type-dependent)
│  ╚═════════════════════════════╝ │
│                                  │
│                                  │
│          Content text            │  wrapping label, centred, medium font
│                                  │
│                                  │
│  [Action]   [Middle]    [OK]     │  VirtualButtonsComponent (layout varies by type)
└──────────────────────────────────┘
```

## Patrón de ciclo de vida compartido

Ambas pantallas implementan un ciclo de vida idéntico basado en temporizadores para garantizar una gestión segura de los objetos de LVGL.
La restricción de un solo hilo de LVGL implica que ningún objeto de LVGL puede destruirse desde dentro de un
callback de evento; todas las transiciones deben aplazarse mediante temporizadores.

Tanto `inputScreen::create()` como `messageBoxScreen::create()` llaman a `ui_manager.beginScreenTransition()` (a14): la pantalla que llama se sustituye mediante temporizadores aplazados, y la señal global indica al código ajeno al flujo de pantallas (la alerta crítica) que espere. El cuadro de mensaje se registra con `registerScreen(message_box, screen, prepareForDestruction)`. La alerta crítica abre ella misma un cuadro de mensaje por encima de cualquier pantalla, utilizando el destructor que registró la pantalla activa ([firmware_status.md](firmware_status.md#critical-alert-criticalalert)).

### Cadena de temporizadores de creación (con limpieza de la pantalla que llama)

Cuando se abre un diálogo modal desde una pantalla existente que debe destruirse primero, se ejecuta una cadena
de temporizadores en dos fases:

```mermaid
sequenceDiagram
    participant Caller as Pantalla de origen
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as cola de temporizadores de LVGL

    Caller->>IS: create(data) con prepare_current_screen_destruction establecido
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: primero sale del contexto de callback de LVGL
    LVGL->>IS: se dispara caller_cleanup_timer_cb
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: se dispara creation_timer_cb
    IS->>IS: create_now() - crea los objetos de LVGL y los registra en UIManager
```

Cuando no se necesita la limpieza del llamador, `create_now()` se llama directamente sin ningún temporizador.

Las cadenas compartidas (`shared_title`, `shared_placeholder`, `shared_unit`) se rellenan antes de que se
disparen los temporizadores, de modo que los punteros `const char*` procedentes de contextos del
llamador asignados en la pila sigan siendo válidos a lo largo de la espera.

### Cadena de temporizadores de cierre

Cuando el usuario pulsa OK, Yes, No, Action o Cancel, se ejecuta la siguiente secuencia:

```mermaid
sequenceDiagram
    participant BTN as Callback de liberación del botón
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as Cola de temporizadores de LVGL
    participant NS as Pantalla siguiente

    BTN->>IS: on_ok_release / on_yes_release / on_action_release / etc.
    IS->>IS: llama al callback del usuario (on_ok_callback, on_yes_callback…)
    IS->>LVGL: cleanup_timer_cb (0ms) - guardia: is_prepared_for_destruction_
    LVGL->>IS: se activa cleanup_timer_cb
    IS->>IS: prepareForDestruction() - destruye el teclado, limpia los búferes
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: se activa transition_timer_cb
    IS->>NS: createScreen(return_screen)
    Note over NS: carga la nueva pantalla, LVGL elimina la anterior
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen, eliminar la instancia de GenericScreen
```

Las banderas de protección evitan la doble ejecución: `is_prepared_for_destruction_` bloquea cualquier
segunda pulsación de botón, y `cleanup_executed_` impide que `prepareForDestruction()` se ejecute dos
veces mediante la macro `ESP3D_PREPARE_DESTRUCTION_GUARD`.

### Variables de estado (por espacio de nombres, estáticas)

| Variable | Propósito |
|---|---|
| `transition_timer` | Temporizador diferido de cambio de pantalla |
| `cleanup_timer` | Activa `prepareForDestruction` antes de la transición |
| `caller_cleanup_timer` | Destrucción diferida de la pantalla del llamador (0 ms) |
| `creation_timer` | `create_now()` diferido tras la limpieza del llamador |
| `is_prepared_for_destruction_` | Protege frente a la doble limpieza / pulsaciones tardías de botones |
| `cleanup_executed_` | Garantiza la idempotencia de `prepareForDestruction` |
| `next_screen_target` | Almacena el tipo de pantalla de destino a lo largo de la espera del temporizador |
| `shared_title`, `shared_placeholder`, `shared_unit` | Mantiene vivos los datos de las cadenas entre los huecos de los temporizadores |

---

## Flujo de datos

```mermaid
flowchart LR
    subgraph Caller["Pantalla de origen (p. ej. settings_list_screen)"]
        C1["Construir InputScreenData /\nMessageBoxScreenData"]
        C2["Establecer prepare_current_screen_destruction"]
    end

    subgraph Modal["Pantalla de diálogo modal"]
        M1["create()"]
        M2["Almacenar datos en current_data\nCopiar cadenas a shared_*"]
        M3["Cadena de temporizadores → create_now()"]
        M4["Construir el diseño de LVGL\nRegistrar en UIManager"]
        M5["Entrada del usuario / pulsación de botón"]
        M6["Validar / invocar el callback"]
        M7["Cadena de temporizadores → createScreen(return_screen)"]
    end

    subgraph Target["Pantalla de retorno"]
        T1["createScreen() invocado\nPantalla LVGL cargada"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

## Restricciones de seguridad de LVGL

Las siguientes reglas se aplican en ambas pantallas, de forma coherente con las
[restricciones de LVGL](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md) del proyecto:

| Regla | Implementación |
|---|---|
| Nunca destruir objetos de LVGL dentro de callbacks de eventos | Toda la destrucción se difiere mediante `lv_timer_create` |
| Detección de cambios antes de actualizar la interfaz | Compuerta `is_prepared_for_destruction_` en todos los manejadores de botones |
| Sin bloqueos en la tarea de LVGL | Todos los temporizadores son de 0 ms o `ESP3D_TRANSITION_SCREEN_DELAY_MS` — sin esperas bloqueantes |
| Sin asignación dinámica en rutas críticas | El búfer de entrada usa `std::string`; el teclado se crea una vez por pantalla |
| Proteger las asignaciones de `std::string` | `std::bad_alloc` se captura en la ruta del validador personalizado `validate_input()` |
| Almacenamiento compartido de cadenas | `shared_title`, `shared_placeholder`, `shared_unit` sobreviven a los huecos entre temporizadores sin punteros colgantes |
| `lv_obj_is_valid()` antes de usarlo | Se aplica a `textarea`, `keyboard`, `container` antes de cada llamada a LVGL |

---

## Puntos de integración

### Llamada por (consumidores)

Ambas pantallas se invocan desde una amplia variedad de pantallas de la aplicación. Consulte la documentación de los siguientes módulos
para conocer el contexto de uso:

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — jerarquía general de pantallas y cómo se integran los diálogos
  modales en el flujo de navegación.
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — el patrón de temporizador de transición y el
  despacho de `createScreen()`.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — cómo se enrutan los eventos del codificador físico y de los botones hacia
  los botones virtuales que cierran estas pantallas.

Entre los principales llamantes:

| Pantalla | Usa `inputScreen` | Usa `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | SSID/contraseña de Wi-Fi, PIN de BT, dirección/puerto del servidor, velocidades de avance del jog, pasos | Confirmación de reset, olvidar Wi-Fi/BT |
| `macros_screen` | Edición de la descripción de la macro | Confirmar ejecución / borrar todo / eliminar |
| `jog_screen` | Edición de un valor de paso personalizado | — |
| `status_screen` | Valores de anulación de avance/huso | — |
| `files_screen` (todas las variantes de firmware) | Renombrar archivo | Confirmar eliminación, confirmar lanzamiento de trabajo |
| `scan_bt_screen` | Introducción del PIN de BT | — |
| `wifi_scan_screen` | Introducción de la contraseña de Wi-Fi | — |
| `change_tool_screen` (todas las variantes de firmware) | Valores de sonda de compensación de herramienta | Ignorar / elección de sonda |

### Dependencias

| Dependencia | Función |
|---|---|
| `GenericScreen` ([screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)) | Pantalla base, contenedor, fábrica de `VirtualButtonsComponent` |
| `UIManager` ([ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)) | Aplicación de estilos, registro de pantallas, ángulo de orientación |
| `customKeyboard` | Entrada de teclas, eventos OK/Cancelar, modo PIN |
| `ESP3DScreenType` | Enum que identifica las pantallas registradas para `UIManager` |
| `esp3d_log` / `esp3d_log_e` | Salida de diagnóstico (nivel detallado / error) |
| LVGL `lv_timer_*` | Ejecución diferida para un ciclo de vida seguro de los objetos |

---

## Ejemplos de uso

### Entrada numérica — entero, solo positivo

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::settings_list,   // return screen
    "Jog feedrate",                   // title
    current_feedrate.c_str(),         // default value
    "mm/min",                         // unit
    [](const char* value, void* ud) { // OK callback
        saveFeedrate(value);
    },
    1.0f,      // min_value
    10000.0f,  // max_value
    0,         // decimal_places → integer mode
    nullptr,   // user_data
    prepareForDestruction  // caller cleanup
);
```

### Entrada numérica — float con decimales

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::jog,
    "Step size",
    "0.1",
    "mm",
    onStepSaved,
    0.001f, 100.0f,
    3,       // 3 decimal places
    user_data,
    prepareForDestruction
);
```

### Entrada de PIN — vacía opcional (borrar el PIN)

```cpp
inputScreen::show_pin_input(
    ESP3DScreenType::settings_list,
    translationService.translate(ESP3DLabel::bt_pin),
    current_pin.c_str(),
    onPinSaved,
    4,      // pin_length
    nullptr,
    true,   // allow_empty → clearing the PIN means no authentication
    prepareForDestruction
);
```

### Diálogo de confirmación

```cpp
messageBoxScreen::show_confirmation(
    ESP3DScreenType::macros,
    translationService.translate(ESP3DLabel::clear_all),
    translationService.translate(ESP3DLabel::clear_all_confirm),
    onConfirmClearAll,   // on_yes
    nullptr,             // on_no (just returns)
    nullptr,
    prepareForDestruction
);
```

### Diálogo de error — solo confirmación

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### Información con acción — cambio de herramienta

```cpp
MessageBoxScreenData data(
    "Tool Change",                    // title
    message.c_str(),                  // content
    ESP3DScreenType::none,            // return_screen=none → no auto-dismiss
    onProbeButtonClick,               // action button (left)
    nullptr,                          // middle button (unused)
    onIgnoreButtonClick,              // OK button (right)
    user_data,
    prepareForDestruction,
    &probe_b,                         // action button icon
    nullptr,                          // middle button icon
    onScreenCreatedCallback,          // called after LVGL layout is built
    user_data
);
messageBoxScreen::create(data);
```

---

## Documentación relacionada

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — jerarquía completa de pantallas de la
  interfaz, `GenericScreen`, `UIManager`, `VirtualButtonsComponent`.
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — patrón de transición basado en
  temporizadores (macros `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`).
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — enrutado del hardware (botón / codificador /
  táctil) hacia los botones virtuales.
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyLabelStyle`,
  `applyTextareaInputStyle`, tokens de color.
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — valores de los tokens `accent_active`,
  `accent_alert`, `accent_select`, `accent_action` usados en las barras de título del cuadro de mensajes.
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — qué SKU exponen qué flujos de entrada/diálogo.
