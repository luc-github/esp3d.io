---
title: "Módulo de componentes de interfaz de usuario"
---

# Módulo de componentes de interfaz de usuario

## Introducción

El módulo `ui_components` (`main/display/components/`) proporciona los bloques reutilizables y autónomos de widgets de LVGL que dan vida a cada pantalla del firmware del mando CNC Pibot. En lugar de duplicar la lógica de navegación y de entrada pantalla por pantalla, este módulo centraliza seis tipos de componentes distintos detrás de un contrato consistente de ciclo de vida y de manejo del codificador.

**Consumidores principales:** [`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), las pantallas de `cnc_shared` (jog, estado, macros, ajustes) y las pantallas específicas del firmware (FluidNC, grbl, grblHAL).  
**Dependencias principales:** [`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) (`UIManager`, `ThemeStyles`, tokens de tema), la plataforma base (FreeRTOS, LVGL) y [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) (eventos de hardware del codificador y de los botones).

> ⚠️ **Restricción de subprocesos de LVGL:** Todos los métodos de los componentes deben llamarse desde el núcleo 1 (la tarea de LVGL). La única excepción es `RotaryBaseComponent::handleEncoderEvent()`, que utiliza un mutex de FreeRTOS para acumular de forma segura los pasos del codificador desde la ISR antes de despacharlos en la tarea de LVGL.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph ui_components["ui_components (main/display/components/)"]
        RBC["RotaryBaseComponent\n(base abstracta)"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n(espacio de nombres)"]

        RBC -->|hereda| CMC
        RBC -->|hereda| LMC
        RBC -->|hereda| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n(ui_manager global)"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["Sistema de entrada (BSP)"]
        ENC["Codificador de hardware\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["Botones de hardware\nLV_EVENT_KEY"]
        SWT["Interruptor de hardware\nLV_EVENT_SWITCH_*"]
        POT["Potenciómetro\nvalor ADC"]
    end

    subgraph screens["Capa de pantalla"]
        CS["Pantallas comunes"]
        CNC["Pantallas específicas de CNC"]
    end

    CMC --> UM
    LMC --> UM
    PC  --> UM
    VBC --> UM
    CKC --> TS

    ENC --> RBC
    BTN --> VBC
    SWT --> VBC
    POT --> VBC

    CS  --> CMC
    CS  --> LMC
    CS  --> PC
    CS  --> VBC
    CS  --> CKC
    CNC --> CMC
    CNC --> LMC
    CNC --> PC
    CNC --> VBC
```

---

## Jerarquía de componentes

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        -lv_obj_t* parent_
        -ESP3DScreenType screen_id_
        -SemaphoreHandle_t mutex_
        -int32_t accumulated_steps_
        -int64_t last_event_time_
        -int64_t debounce_threshold_
        +handleEncoderEvent(lv_event_t*) void
        +setDebounceThreshold(int64_t) void
        +setAccumulationLimits(int32_t, int32_t) void
        #processEncoderStep(int32_t, int32_t, int32_t)* void
        #onEncoderProcessingStart(int32_t, int32_t) void
        #onEncoderProcessingEnd(int32_t, int32_t) void
    }

    class CircularMenuComponent {
        -CircularMenuData data_
        -int32_t orientation_
        -uint8_t encoder_enabled_index_
        -MenuMemory[] menu_memories_$
        +CircularMenuComponent(lv_obj_t*, ESP3DScreenType, circular_menu_conf_t&, int32_t)
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +simulate_click(int32_t) void
        +releaseSection(int32_t) void
        +get_current_section() int32_t
        +enableEncoderFor(uint8_t) void
        +update_section_icon(int32_t, lv_image_dsc_t*) void
        +updateSectionTranslatableText(int32_t, ESP3DLabel) void
        +updateTranslations() void
        +countEnabledSections() uint32_t
        +getVisualIndex(int32_t) int32_t
        +showMenu() void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class ListMenuComponent {
        -lv_obj_t* list_container_
        -lv_obj_t* main_container_
        -const void* item_list_
        -uint32_t item_count_
        -int32_t selected_index_
        -list_node_t* head_
        -list_node_t* tail_
        -uint32_t visible_lines_
        +move_to_index(int32_t) void
        +move_up() void
        +move_down() void
        +get_selected_index() int32_t
        +updateItemList(const void*, uint32_t, uint32_t) bool
        +refresh_visible_items() void
        +refresh_single_item(int32_t) void
        +forceFooterDisplay(bool) void
        +setFooterActionZoneEnabled(bool, uint32_t) void
        +setEncoderInterceptCallback(cb, void*) void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class PanelComponent {
        -PanelItem[] items_
        -int32_t focused_item_id_
        -uint8_t encoder_mode_
        -panel_callback_t global_callback_
        +addItem(lv_obj_t*, vector~string~, bool) int32_t
        +removeItem(int32_t) bool
        +disableItem(int32_t, bool) bool
        +setFocusedItem(int32_t) bool
        +getFocusedItem() int32_t
        +getCurrentValue(int32_t) string
        +updateItemText(int32_t, string) bool
        +enableEncoderFor(uint8_t) void
        +activateItem(int32_t) bool
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class VirtualButtonsComponent {
        -lv_obj_t* buttons_[BUTTONS_NB]
        -lv_obj_t* icons_[BUTTONS_NB]
        -virtual_button_conf_t configs_[BUTTONS_NB]
        -int32_t orientation_
        +update_button(int32_t, lv_image_dsc_t*, bool) void
        +show_button(int32_t, bool) void
        +simulate_click(int32_t) void
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +attachSwitchEmulation(lv_obj_t*, uint32_t, bool)$ void
        +emitEncoderStep(int32_t)$ void
        +resetEncoderSteps()$ bool
        +getSwitchPosition()$ uint32_t
        +getPotValue()$ uint32_t
        +prepareForDestruction() void
    }

    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig&) lv_obj_t*
        +set_type(lv_obj_t*, KeyboardType) void
        +set_textarea(lv_obj_t*, lv_obj_t*) void
        +get_type(lv_obj_t*) KeyboardType
        +destroy(lv_obj_t*) void
        +finalize_numeric_input(lv_obj_t*, bool) void
    }

    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## Componentes

### 1. RotaryBaseComponent

**Archivo:** `main/display/components/rotary_base_component.h`

Base abstracta sobre la que se construyen todos los componentes controlados por codificador. Gestiona de forma segura el límite entre la ISR y la tarea LVGL mediante un mutex de FreeRTOS, acumula pulsos rápidos del codificador con un antirrebote configurable y los envía en un lote controlado a través de `processEncoderStep()`, un método puro virtual.

**Responsabilidades clave:**
- Acumulación de pasos segura para hilos a partir de los eventos de la ISR del codificador (`handleEncoderEvent`)
- Filtrado antirrebote (umbral configurable, con un valor predeterminado ajustado para el hardware del mando CNC)
- Envío por lotes: llama a `onEncoderProcessingStart` → `processEncoderStep` por cada paso → `onEncoderProcessingEnd`
- Almacena `screen_id_` para que las clases derivadas puedan persistir el estado por pantalla

**Contrato de diseño para las clases derivadas:**

| Método | Obligatorio | Propósito |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **Sí** | Gestionar un pulso del codificador |
| `onEncoderProcessingStart(direction, total_steps)` | No | Preparación de la interfaz antes del lote (p. ej. suprimir animaciones) |
| `onEncoderProcessingEnd(direction, total_steps)` | No | Finalización después del lote (p. ej. persistir el estado) |

**Flujo de envío de eventos del codificador:**

```mermaid
sequenceDiagram
    participant ISR as ISR del codificador (núcleo 0)
    participant RBC as RotaryBaseComponent
    participant Derived as Componente derivado
    participant LVGL as LVGL (núcleo 1)

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: Adquirir el mutex
    RBC->>RBC: Acumular pasos (con antirrebote)
    RBC->>RBC: Liberar el mutex
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop Para cada paso acumulado
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: Actualizar los objetos de la interfaz
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

### 2. CircularMenuComponent

**Archivo:** `main/display/components/circular_menu_component.h`

Un menú radial basado en secciones que se representa en un lienzo circular. Las secciones se distribuyen de forma uniforme alrededor del anillo; un arco resaltado y una etiqueta central indican la selección actual. Admite la navegación mediante codificador de hardware y —cuando `ESP3D_HARDWARE_ENCODER_FEATURE` no está definido— un asa de arrastre angular para placas solo táctiles.

**Macros de configuración:**

| Macro | Descripción |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | Sección que usa la traducción de `ESP3DLabel` |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | Sección que usa una etiqueta de texto en bruto |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | Sección traducible con color y modo de color personalizados |
| `RAW_TEXT_CUSTOM_SECTION(...)` | Sección de texto en bruto con color y modo de color personalizados |

**Tipos principales:**

```c
// Single section descriptor
typedef struct {
    UIItemType       type;                // Image | Hidden
    const void      *img_path;            // lv_image_dsc_t pointer
    TextType         text_type;           // Translatable | Raw
    ESP3DLabel       translatable_label;
    std::string      raw_text;
    void (*on_press)(int32_t section_id);
    void (*on_release)(int32_t section_id, uint32_t duration_ms);
    bool             isLockable;
    uint32_t         color;               // RGB
    MenuColorType    color_mode;          // Theme | CustomDarker
    bool             enabled;             // v2.1: runtime enable/disable
} circular_menu_section_conf_t;
```

**Activación/desactivación de secciones (v2.1):** El campo `enabled` oculta una sección del diseño visual sin eliminarla de la matriz de configuración. Utilice `countEnabledSections()` para obtener el recuento visual y `getVisualIndex(section_id)` para asignar un índice de configuración a su posición en el diseño visual.

**Memoria de sección:** La última sección activa de cada `ESP3DScreenType` se guarda en el vector estático `menu_memories_`, por lo que al volver a una pantalla se restaura automáticamente la selección anterior.

**Modos de color:**

| `MenuColorType` | Estado normal | Estado pulsado |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR` (token de tema) | Tono de tema más claro |
| `CustomDarker` | Campo `color` | Tono más oscuro del campo `color` |

**Ciclo de vida de la sección:**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: callback on_press
    Pressed --> Released: callback on_release
    Released --> Idle
    Idle --> NextSection: Paso del codificador / arrastre
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\no enabled=false
    Disabled --> Idle: update_section_type(Image)\no enabled=true
```

**Modos de índice del codificador:**

| `encoder_enabled_index_` | Comportamiento |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | El codificador desplaza la selección entre secciones |
| Otro índice | El codificador envía eventos de edición de valor mediante el callback `on_encoder_event` |

**Disco central = OK (a14):** el disco central (`data_.center_disk`) es pulsable. Un toque pulsa y suelta la sección seleccionada actualmente, exactamente igual que el botón OK (`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`). La suelta se aplica siempre a la sección que se pulsó, aunque la selección haya cambiado mientras tanto. Se ignora el toque y se elimina el estado pulsado del disco cuando no hay ninguna sección seleccionada o la acción no está permitida. Solo el disco es pulsable, no el anillo central, por lo que la banda del asa de arrastre solo táctil permanece libre.

**Realimentación al pulsar (a14):** mientras se pulsa una sección (toque en su icono, en el disco central o en el botón OK), `setPressedFeedback()` oscurece el sector de selección (`inner_arc`) y el disco central un 30 % hacia el negro (`CIRCULAR_MENU_PRESSED_DARKEN`). El color más oscuro se calcula en el momento de la pulsación a partir del relleno actual y se define como un estilo local `LV_STATE_PRESSED`, por lo que funciona con todos los temas y con colores por sección. No se pueden usar los filtros de color de LVGL: `LV_USE_COLOR_FILTER` vale 0 en el `lv_conf.h` de todas las placas (consulte [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)).

**Geometría de la selección (a14):** el relleno de la sección seleccionada deja el mismo hueco en ambos lados (borde exterior, anillo central), igual al hueco entre el anillo y el disco central, por lo que los tres huecos son idénticos por construcción (esto sustituye el ajuste de `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` por resolución). Un segundo arco de brillo (`data_.inner_glow`) se dibuja sobre el anillo central y refleja el brillo exterior (ángulos, opacidad, color) mediante `syncInnerGlow()`, de modo que la sección seleccionada queda enmarcada en ambos bordes.

**Asa de arrastre solo táctil (sin codificador de hardware):** Cuando `ESP3D_HARDWARE_ENCODER_FEATURE` no está definido, se muestra un asa de arrastre cerca del centro del anillo. En modo de selección, el asa sigue el ángulo absoluto del dedo y selecciona directamente la sección cuya porción de arco contiene ese ángulo (`getSectionAtAngle()`). En el submodo de edición de valor, recurre a incrementos relativos delta mediante `processEncoderStep()`.

---

### 3. ListMenuComponent

**Archivo:** `main/display/components/list_menu_component.h`

Una lista desplazable verticalmente respaldada por un renderizador virtual de lista enlazada mínimo. Solo las filas visibles se materializan como objetos LVGL (`list_node_t`); el desplazamiento reutiliza nodos mediante `add_node` / `remove_head` / `remove_tail` para mantener la eficiencia de memoria en el heap limitado del ESP32.

**Ventana de renderizado virtual:**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["Nodo 0\ncontenedor\nitem_idx = top_index_"]
    N0 --> N1["Nodo 1\ncontenedor\nitem_idx"]
    N1 --> Ndots["… nodos visible_lines_ …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**Zonas del diseño:**

```
┌──────────────────────────────────┐
│  ▲   Title Text                  │  ← title_container_  (optional UP button)
├──────────────────────────────────┤
│  Item 0   (selected highlight)   │
│  Item 1                          │  ← list_container_   (visible_lines_ nodes)
│  Item N                          │
├──────────────────────────────────┤
│  [action zone]        ▼          │  ← footer_container_ (optional)
└──────────────────────────────────┘
```

**Callbacks de pantalla y de clic:**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**Intercepción del codificador:** Un `encoder_intercept_cb_t` opcional puede capturar los pasos del codificador antes de que se ejecute la lógica predeterminada de movimiento hacia arriba/abajo, lo que permite el modo de reordenación (utilizado en la pantalla de macros).

**Modos del pie de página:**

| API | Efecto |
|---|---|
| `forceFooterDisplay(true)` | Muestra el pie de página incluso cuando la lista cabe en una página |
| `update_footer_text(text)` | Define un símbolo / etiqueta de acción en el pie de página |
| `setFooterActionZoneEnabled(true, n)` | Divide el pie de página: zona de acción táctil a la izquierda + flecha DOWN a la derecha; conecta la emulación de interruptor cuando n ≥ 2 |

---

### 4. PanelComponent

**Archivo:** `main/display/components/panel_component.h`

Un panel de objetos LVGL arbitrarios (`PanelItem`) entre los que el codificador puede navegar y editar. A diferencia de la lista, los elementos se disponen manualmente desde la pantalla principal; el componente solo gestiona el foco, el ciclo de valores y los dos modos del codificador.

**Modos del codificador:**

| Constante | Valor | Comportamiento del codificador |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | Mueve el foco entre elementos |
| `PANEL_EDITING_MODE` | 1 | Recorre la lista de valores del elemento enfocado |

**Callback unificado:**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**Máquina de estados del elemento:**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\nor setFocusedItem()
    note right of Focused: callback ON_FOCUS ejecutado
    Focused --> Active: enableEncoderFor(EDITING_MODE)\nor activateItem()
    note right of Active: callback ON_ACTIVE ejecutado
    Active --> Active: processEncoderStep() recorre el valor
    note right of Active: callback ON_CHANGE por paso
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: callback ON_STANDBY ejecutado
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**Cambios en a14:**

- `setFocusedItem(item_id, silent = false)`: `silent = true` omite el pitido de cambio de foco. Las pantallas lo usan cuando restauran el foco en la creación, después de que `addItem()` haya enfocado automáticamente el primer elemento (pantalla de jog, pantallas de sondeo).
- El último foco y modo renderizados (`last_rendered_focus_id_`, `last_rendered_mode_`) son miembros por instancia. Antes eran valores `static` a nivel de función compartidos por todos los paneles; como los ids de elemento vuelven a empezar en 0 en cada panel, el primer render de foco de un panel nuevo podía omitirse.
- Volver a habilitar un elemento vuelve a aplicar su estilo actual (predeterminado, enfocado o activo). Deshabilitar forzaba la etiqueta al color deshabilitado, y nada lo restauraba hasta que cambiaba el foco.
- Si se pierde el foco (por ejemplo, si todos los elementos se deshabilitaron a la vez), la navegación vuelve al primer elemento habilitado, de modo que el codificador se recupera en lugar de dejar de funcionar.

---

### 5. VirtualButtonsComponent

**Archivo:** `main/display/components/virtual_buttons_component.h`

Renderiza los `BUTTONS_NB` botones en pantalla (definidos por placa en `board_config.h`) que replican a sus homólogos de hardware. También actúa como puerta de enlace para la emulación solo táctil de funciones de hardware ausentes en placas de gama baja.

**Macros de configuración:**

| Macro | Posición | ID de botón HW |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | Izquierda (`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`) | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | Centro (`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`) | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | Derecha (`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`) | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | Izquierda | 0 — icono OK preconfigurado |
| `BUTTON_x_EMPTY()` | Cualquiera | -1 (sin asignación de HW) |

**Modos de color:**

| `ButtonColorType` | Descripción |
|---|---|
| `Theme` | Usa el token de tema `ESP3D_MENU_ICON_COLOR` |
| `CustomDarker` | RGB personalizado; pulsado = tono más oscuro |
| `CustomFilled` | RGB personalizado con fondo relleno |

**Ayudantes estáticos de emulación solo táctil:**

| Método | Propósito |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | Permite que cualquier objeto de LVGL recorra el interruptor virtual con toques. No hace nada cuando se define `ESP3D_HARDWARE_SWITCH_FEATURE`. |
| `emitEncoderStep(steps)` | Inyecta un evento sintético de paso del codificador — lo usan las pantallas de edición de valores en hardware solo táctil |
| `resetEncoderSteps()` | Restablece el contador de pasos acumulado |
| `getSwitchPosition()` | Devuelve la posición actual del interruptor (HW o emulado) |
| `getPotValue()` | Devuelve el valor ADC actual del potenciómetro (HW o emulado) |

**Flujo de eventos de los botones de hardware:**

```mermaid
sequenceDiagram
    participant HW as Botón de hardware (BSP)
    participant VBC as VirtualButtonsComponent
    participant Screen as Pantalla principal

    HW->>VBC: LV_EVENT_KEY (hardware_button_safe_handler)
    VBC->>VBC: Comprobar is_prepared_for_destruction_
    VBC->>VBC: Comprobar isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: En el evento de liberación ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard (espacio de nombres)

**Archivos:** `main/display/components/custom_keyboard_component.h/.cpp`

Un espacio de nombres de fábrica sin estado que crea teclados LVGL `lv_buttonmatrix` vinculados a un `lv_textarea` de destino. Los datos del teclado (tipo, callbacks, referencia al textarea) se guardan en el `user_data` del buttonmatrix como la estructura interna `KeyboardData`.

**`KeyboardConfig` — parámetros de creación:**

```cpp
struct KeyboardConfig {
    lv_obj_t*    parent;               // Parent container for keyboard
    lv_obj_t*    textarea;             // Target textarea to write to
    KeyboardType initial_type;         // Initial keyboard layout
    on_ok_cb_t   on_ok;               // Reserved (OK handled by physical button)
    on_cancel_cb_t on_cancel;         // Reserved (Cancel handled by physical button)
    void*        user_data;
    bool         allow_leading_zeros;  // true = PIN mode (preserve "0042" as-is)
};
```

**Tipos de teclado:**

| `KeyboardType` | Filas | Descripción |
|---|---|---|
| `NumericIntPos` | 4 | 0–9, retroceso, flechas del cursor |
| `NumericFloatNeg` | 4 | 0–9, `.`, `-`, retroceso, flechas del cursor |
| `NumericListFloat` | 4 | 0–9, `.`, `;` separador de lista, retroceso, flechas del cursor |
| `NumericListInt` | 4 | 0–9, `;` separador de lista, retroceso, flechas del cursor |

**Tecla de alternancia mm/in (a14):** `enable_unit_toggle(keyboard, inch, cb, user_data)` convierte un teclado de lista (`NumericListFloat` o `NumericListInt` únicamente) en un diseño con una tecla `mm` / `in` junto al retroceso. La etiqueta de la tecla indica la unidad a la que se cambia (la unidad editada aparece en el título). Al pulsarla se intercambia la etiqueta y después se llama a `cb(inch, user_data)`, que intercambia el contenido del textarea; la tecla nunca inserta texto. La tecla es un botón de sistema. Después de `lv_buttonmatrix_set_ctrl_map()` los botones de sistema se vuelven a marcar, porque esa llamada restablece los indicadores de cada botón. Lo utiliza `input_screen` para las listas de paso de jog / velocidad de avance según la unidad ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)).
| `AlphanumericABC` | 5 | A–Z en mayúsculas + alternancias `[abc]` + `[1#]` |
| `Alphanumericabc` | 5 | a–z en minúsculas + alternancias `[ABC]` + `[1#]` |
| `AlphanumericNum` | 5 | 0–9 + símbolos + alternancia para volver a letras (recuerda el último modo de letras) |

**Máquina de estados de los tipos de teclado:**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" pulsado
    abc --> ABC: "[ABC]" pulsado
    ABC --> Num: "[1#]" pulsado\nlast_letter_mode = ABC
    abc --> Num: "[1#]" pulsado\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" pulsado
    Num --> abc: "[abc]" pulsado
```

**Clases visuales de los botones:**

| Clase | Fondo | Color del texto | Cuándo se aplica |
|---|---|---|---|
| Carácter normal | `ESP3D_SCREEN_BACKGROUND_COLOR` (oscuro) | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (claro) | Estado predeterminado |
| Botón de sistema | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (claro) | `ESP3D_SCREEN_BACKGROUND_COLOR` (oscuro) | Retroceso, flechas, `ABC`, `abc`, `1#`, espacio, `;`, `mm`, `in` |
| Pulsado (cualquiera) | `ESP3D_ACCENT_SELECT_COLOR` | Claro | `LV_STATE_PRESSED` |

**Validación de la entrada numérica (`validate_numeric_input`) — reglas aplicadas en orden tras cada pulsación:**

1. Entrada vacía → `"0"` (salvo en modo PIN / `allow_leading_zeros`)
2. Eliminar los puntos decimales duplicados (conservar el primero)
3. `.` inicial → anteponer `"0"` (p. ej. `"."` → `"0."`)
4. `"-."` inicial → cambiar a `"-0."`
5. Eliminar los ceros iniciales salvo que haya un `.` delante o que se esté en modo PIN (p. ej. `"01"` → `"1"`, `"0.5"` se mantiene)
6. `"-"` solo → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` — normaliza los casos límite al pulsar OK:**

| Entrada | Salida |
|---|---|
| `""`, `"."`, `"-."` | `"0"` |
| `"-0"`, `"-0."`, `"0."` | `"0"` |
| `"-0.000…"` (todos ceros, negativo) | `"0"` |
| `"123."` (punto decimal al final) | `"123"` |
| Cualquier valor en modo PIN (`allow_leading_zeros=true`) | Sin cambios |

---

## Flujo de datos: del evento del codificador a la actualización de la interfaz

```mermaid
flowchart TD
    A["ISR del codificador BSP\n(Núcleo 0)"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["Tarea LVGL - Núcleo 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|"adquirir mutex\nacumular pasos\nliberar mutex"| C
        C["processAccumulatedSteps()"]
        C --> D{Componente activo\nmodo codificador}
        D -->|"CircularMenu\nmodo de selección"| E["navigateToNextSection()\narco resaltado + texto central"]
        D -->|"Panel\nmodo de edición"| F["editCurrentItem()\nciclo de la lista de valores"]
        D -->|"List\nnavegación"| G["move_up() / move_down()\ndesplazar la ventana virtual"]
        E --> H["Invalidación de renderizado de LVGL"]
        F --> H
        G --> H
    end

    H -->|"siguiente ciclo de volcado"| I["Controlador de pantalla\n(SPI / RGB / I80)"]
```

---

## Ciclo de vida y seguridad en la destrucción

Todos los componentes comparten un patrón de destrucción en dos fases para evitar el uso tras liberación (use-after-free) dentro de los callbacks de eventos de LVGL:

```mermaid
sequenceDiagram
    participant Screen as Pantalla padre
    participant Comp as Componente
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: Todos los callbacks de eventos ahora comprueban esta bandera y retornan anticipadamente
    Screen->>LVGL: cleanup_timer_cb se dispara (seguro para el temporizador)
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: Liberar memoria asignada\n(secciones, nodos, elementos, etc.)
```

> ⚠️ **No destruya nunca objetos de componente directamente dentro de los callbacks de eventos de LVGL.** Utilice siempre un `cleanup_timer_cb` — consulte [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) para ver el patrón canónico que emplean todas las pantallas.

La marca `is_valid_` evita trabajar con componentes parcialmente construidos en caso de que el constructor lance una excepción (por ejemplo, un fallo de asignación en un heap fragmentado).

---

## Patrón de integración: varios componentes en una misma pantalla

```mermaid
graph TD
    subgraph Screen["Ejemplo de pantalla CNC - Core 1"]
        create["create()"] --> CM["CircularMenuComponent\nanillo de navegación principal"]
        create --> VB["VirtualButtonsComponent\n3 botones físicos"]
        create --> KB["customKeyboard::create()\nse muestra como superposición de entrada bajo demanda"]

        CM  -->|"callbacks on_press / on_release"| SH["Manejador de pantalla\nsimulate_click / releaseSection"]
        VB  -->|"callbacks on_press / on_release"| SH2["Manejador de pantalla\ndespacho de acciones"]
        KB  -->|"LV_EVENT_CLICKED (buttonmatrix)"| TA["lv_textarea (vinculado)"]

        SH  --> VAL["Actualización de ESP3DValues\n(sistema observable)"]
        SH2 --> VAL
        VAL --> SUB["Callbacks de suscriptores\n→ actualización de la interfaz al cambiar el valor"]
    end
```

---

## Referencias cruzadas

| Tema | Documento |
|---|---|
| Descripción general de la creación, el registro y la navegación de pantallas | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Transiciones de pantalla seguras basadas en temporizadores | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| BSP de hardware: codificador / botón / interruptor / potenciómetro | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Tokens de tema, `ThemeStyles`, funciones de estilo `apply*` | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Tokens de color del tema (constantes `ESP3D_*`, 26 tokens semánticos) | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Recursos de imágenes y fuentes cargados por los componentes | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`, `ESP3DXUi`, integración del controlador de pantalla | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
