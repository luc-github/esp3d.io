---
title: "Pantalla de estado"
---

# Pantalla de estado

**Archivo:** `main/display/cnc/screens/status_screen.cpp`  
**Espacio de nombres:** `statusScreen`  
**Grupo de módulos:** `cnc_shared` → `status_screen`

---

## Descripción general

La pantalla de estado es la vista operativa principal del mando CNC. Muestra el estado de la máquina en tiempo real en tres áreas independientes:

| Área | Contenido | Controlado por |
|---|---|---|
| **Posiciones** | Visualización MPos/WPos de 6 ejes + indicadores de pines de límite | Interruptor de hardware (o tira de título táctil) |
| **Acciones** | 5 sub-vistas rotativas (overrides, avance rápido, estado de GC, husillo/refrigerante, trabajo) | Potenciómetro de hardware (o fila de botones de iconos) |
| **Botones** | Botones físicos/virtuales con dos modos de comportamiento | Botón 1 (alterna entre Navigation ↔ Control) |

Todo el contenido se crea una sola vez con **carga diferida** y se alterna entre mostrar y ocultar para minimizar el uso de memoria y la creación y destrucción de objetos LVGL en hardware ESP32 con recursos limitados.

---

## Diseño

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

---

## Enumeraciones

### `PositionsAreaMode`

Controla lo que se muestra en el área de posiciones. Lo controla el interruptor hardware de 4 posiciones (posiciones 0–3) o, en compilaciones solo táctiles, tocar la tira de título (cicla 0–2; el bloqueo queda excluido del ciclado táctil).

| Valor | Enum | Pos. del interruptor | Visualización |
|---|---|---|---|
| `none` | 0 | — | Centinela inicial; aún no se muestra nada |
| `mpos_only` | 1 | 0 | Solo MPos, fuente grande |
| `wpos_only` | 2 | 1 | Solo WPos, fuente grande |
| `mpos_and_wpos` | 3 | 2 | Ambas columnas, fuente mediana |
| `locked` | 4 | 3 | Se representa como `mpos_and_wpos` + bloqueo de la interfaz activado |

### `ButtonsAreaMode`

Cicla mediante pulsación/liberación del botón 1.

| Valor | Botón 0 | Botón 1 | Botón 2 |
|---|---|---|---|
| `navigation` | SET (alternar la edición del panel) | SWITCH (ciclar el modo) | BACK (→ pantalla principal) |
| `control` | STOP (`$X`) | SWITCH (ciclar el modo) | PAUSE (`!`) o RESUME (`~`) según `firmware_status` |

### `ActionAreaView`

Controlado por el potenciómetro (0–100 % mapeado en un ciclo repetitivo de 50 unidades, 10 unidades por vista). Las compilaciones solo táctiles usan en su lugar una fila/columna de 5 botones de iconos.

| Valor | Índice | Rango del potenciómetro | Contenido |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | Botones de anulación de Feed y Spindle + restablecer |
| `rapid_gcodes` | 1 | 10–19 % | Anulación de rápido (25 / 50 / 100 %) |
| `gc_status` | 2 | 20–29 % | Botón G5X / G2X (`G54` sobre `G21`, abre la pantalla de estado GC), velocidad de avance, velocidad del husillo |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5 (husillo) + M7/M8/M9 (refrigerante) |
| `job_status` | 4 | 40–49 % | Etiqueta de estado del trabajo + barra de progreso del trabajo + barra del búfer del planificador |
| `none` | 255 | — | Ninguna vista activa (centinela de preinicialización) |

---

## Variables de estado

### Estado del modo principal

| Variable | Tipo | Descripción |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | Modo de visualización de posiciones activo |
| `current_buttons_mode` | `ButtonsAreaMode` | Modo de comportamiento de los botones activo |
| `current_action_view` | `ActionAreaView` | Subvista de acción activa |
| `axis_count` | `uint32_t` | Número de ejes activo (1–6, desde `ESP3DValuesIndex::axis_count`) |
| `potentiometer_value` | `int32_t` | Último valor conocido del potenciómetro (0–100) |
| `action_area_enabled` | `bool` | Indica si los elementos de acción están habilitados (false = bloqueado o desconectado) |
| `lock_state_on_entry` | `bool` | Estado de bloqueo del usuario capturado al entrar en la pantalla; se restaura al salir de la posición 3 del interruptor |

### Estado de preconfiguración / reanudación

| Variable | Tipo | Descripción |
|---|---|---|
| `preset_action_view_` | `int8_t` | Vista preconfigurada que se muestra en `create()` (−1 = lo decide el potenciómetro) |
| `preset_buttons_mode_` | `int8_t` | Modo de botones preconfigurado en `create()` (−1 = navigation) |
| `potentiometer_shift_` | `int32_t` | Desplazamiento de unidades calculado que se aplica a las lecturas del potenciómetro cuando hay una vista preconfigurada activa |
| `resume_action_view_` | `int8_t` | Vista que se restaura al volver desde una pantalla de entrada o de cuadro de mensajes; **no** se restablece con `prepareForDestruction()`, por lo que sobrevive al ciclo de destrucción/recreación |

### Estado de optimización de la visualización

| Variable | Descripción |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | Marcas de tiempo de limitación independientes para los grupos WPos y MPos (250 ms como mínimo) |
| `wpos_update_pending` / `mpos_update_pending` | Banderas de vaciado: se activan cuando un grupo se limita; las limpia el temporizador de vaciado |
| `position_flush_timer` | Temporizador de un solo disparo de 300 ms que procesa las actualizaciones de posición pendientes |
| `last_planner_display_update_ms` | Marca de tiempo de limitación para la barra del búfer del planificador (500 ms como mínimo) |
| `last_known_pin_states[8]` | Cadena de estados de pines vista por última vez; omite las llamadas de estilo de LVGL cuando no cambia |

---

## Estructuras de datos principales

### `InputScreenContext`

Contiene las cadenas y el rango de la pantalla de entrada numérica (velocidad de avance, velocidad del husillo). Usar una estructura evita múltiples temporales `std::string` asignados en el heap en rutas críticas.

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

Asocia un `ActionAreaView` con los IDs de los elementos del panel que le pertenecen; lo utilizan `enableView()` y `enableAllActionItems()` para habilitar o inhabilitar elementos del panel en lote, sin sentencias `switch` específicas de cada vista.

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## Ciclo de vida de la pantalla

```mermaid
flowchart TD
    A["setInitialState() (opcional)"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← temporizador de 100 ms"]
    K --> L[["Pantalla activa"]]
    L --> M["Interacción del usuario / actualización de valores"]
    M --> N{"¿Salir de la pantalla?"}
    N -- "Botón 2 / msg-box / input" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["eliminar componentes, restablecer variables estáticas"]
```

### `create()` — punto de entrada

1. Restablece todo el estado de la guarda de transición.
2. Crea `GenericScreen` (contenedor, botones virtuales, objeto de pantalla).
3. Crea las etiquetas de título (`MPos` / `WPos` / dual).
4. Crea los contenedores del área de posiciones y del área de acciones, además de la fila de la barra de progreso / icono del potenciómetro.
5. Crea `PanelComponent` (navegación por elementos enfocables).
6. Llama a `createPositionsContentsArea()`: inicializa los arrays de punteros de etiquetas a `nullptr`; las etiquetas reales son perezosas.
7. Llama a `createActionAreaViews()`: registra los contenedores de vista, pero no los rellena; las vistas son perezosas.
8. `initializeEventHandlers()`: registra los eventos LVGL del interruptor, del potenciómetro y del codificador; se suscribe a todos los `ESP3DValues`.
9. `performInitialSetup()`: lee el número inicial de ejes y las posiciones del potenciómetro y del interruptor, aplica cualquier `preset_action_view_` / `preset_buttons_mode_`, llama a `showPositionsMode()` y al primer `showActionView()`.
10. `createDeferredComponents()`: programa un temporizador de 100 ms que crea `FirmwareStatusComponent` y `ConnectionStatusComponent`.
11. Registra `onScreenDestroy` en `LV_EVENT_DELETE`.
12. Aplica la rotación de la pantalla.

### `prepareForDestruction()`

Se llama una vez antes de que se elimine el árbol de objetos de LVGL. Se protege mediante los indicadores `cleanup_executed_` / `is_prepared_for_destruction_`.

- Restablece `preset_action_view_`, `preset_buttons_mode_`, `potentiometer_shift_`, `last_active_override_item_id_`.
- Elimina los callbacks de eventos de LVGL de la pantalla activa.
- Llama a `prepareForDestruction()` en `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent` y `GenericScreen`.
- Cancela todas las suscripciones a `ESP3DValues`.
- Elimina `position_flush_timer` y `deferred_components_timer` si siguen activos.

### `onScreenDestroy()` — `LV_EVENT_DELETE`

Limpieza de emergencia si `prepareForDestruction()` no se ha llamado ya. Después:

- Elimina `panel_component`, `firmware_status_component`, `connection_status_component`.
- Desregistra la pantalla de `UIManager`.
- Elimina `status_screen_obj_instance`.
- Restablece todos los punteros estáticos y las variables de valor a valores predeterminados seguros.

---

## Carga perezosa — Área de posiciones

Las etiquetas **no** se crean durante la construcción de la pantalla. `createPositionsContentsArea()` solo pone los arrays de punteros a cero. `showPositionsMode()` crea, en la primera llamada, los objetos de etiqueta que se necesiten para el modo solicitado y los reutiliza en las llamadas posteriores.

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["Ocultar todas las etiquetas existentes"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["Para cada eje activo"]
    Loop --> Check{"¿Existe la etiqueta?"}
    Check -- No --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["Establecer pos + mostrar"]
    Check -- Sí --> Show
    Show --> PinCheck{"¿Existe el indicador de pin?"}
    PinCheck -- No --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["Fijar pos + mostrar"]
    PinCheck -- Sí --> ShowPin
    ShowPin --> NextAxis["Eje siguiente"]
```

### Conjuntos de etiquetas de modo dual y de modo único

| Modo | Etiqueta de letra de eje | Etiqueta de valor | Extra |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]` (fuente grande) | `position_axis_labels[i]` (fuente grande) | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]` (fuente mediana) | `position_mpos_labels[i]` + `position_wpos_labels[i]` (fuente mediana cada una) | Columna WPos en `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## Carga diferida — Vistas de acción

`showActionView()` crea los objetos LVGL de una vista la primera vez que se solicita y, en los cambios posteriores, oculta o muestra el contenedor.

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"¿view == current_action_view?"}
    Guard -- Sí --> Return["return (sin operación)"]
    Guard -- No --> DisableOld["enableView(old_view, false)\nOcultar el contenedor antiguo"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"¿Contenedor con contenido?"}
    Lazy -- No --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\nMostrar el contenedor\nPanel: setFocusedItem()"]
    Lazy -- Sí --> EnableNew
    EnableNew --> ReApplyLock{"¿action_area_enabled == false?"}
    ReApplyLock -- Sí --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- No --> Done["Hecho"]
    Disable --> Done
```

## Manejo de entrada de hardware

### Interruptor → `switch_event_cb`

Recibe `LV_EVENT_SWITCH_PRESSED` con un `control_event_t` que lleva `btn_id` (0–3).

| btn_id | PositionsAreaMode | Notas |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | Fuerza `userSetLockState(true)`; restaura `lock_state_on_entry` al salir |

Las transiciones de bloqueo/desbloqueo activan `updateActionAreaState()`, que habilita o deshabilita todos los elementos del panel y los botones virtuales.

### Potenciómetro → `potentiometer_event_cb`

Recibe `LV_EVENT_POTENTIOMETER_CHANGED` con `steps` (0–100). Lo asigna a una vista mediante `mapPotentiometerToView()` (ciclo repetitivo de 50 unidades, 10 unidades por vista). Llama a `showActionView()` al cambiar de vista; actualiza siempre la barra de progreso.

**Emulación de potenciómetro solo táctil:** una fila (modo vertical) o una columna (modo horizontal) de 5 botones de icono (`pot_view_selector`) sustituye a la barra de progreso. Cada botón selecciona directamente su vista correspondiente sintetizando un evento `LV_EVENT_POTENTIOMETER_CHANGED` y suprimiendo los pitidos intermedios.

### Codificador → `encoder_event_handler`

Reenvía `LV_EVENT_KEY` a `PanelComponent::handleEncoderEvent()`. Llama a `updateMCodeButtonsState()` después de cada paso para mantener los colores de los botones de código M sincronizados con la posición del foco.

**Emulación de codificador solo táctil:** cuando `encoder_emulation_active_` es true, el botón 1 emite un paso `+1` y el botón 2 emite un paso `−1` mediante `VirtualButtonsComponent::emitEncoderStep()`. La fila de iconos del potenciómetro se oculta durante la edición mediante `ShowEncoderControls()`.

### Botón 0 — SET / STOP

| Modo | Acción al soltar |
|---|---|
| `navigation` | Alterna `PanelComponent` entre `PANEL_NAVIGATION_MODE` y `PANEL_EDITING_MODE`; muestra/oculta los controles del codificador |
| `control` | Envía `$X` (desbloqueo de alarma) |

### Botón 1 — SWITCH (siempre)

Pulsar/soltar: avanza `current_buttons_mode` módulo 2 y llama a `updateButtonsArea()`. En modo de emulación de codificador táctil: pulsar emite un paso de codificador `+1`.

### Botón 2 — BACK / PAUSE-RESUME

| Modo | Acción al soltar |
|---|---|
| `navigation` | Navega a `RETURN_SCREEN` (principal) mediante la macro `ESP3D_TRANSITION_START` |
| `control` | Si `firmware_status` empieza por `"HOLD"`: envía `GRBL_RT_CYCLE_START`; en caso contrario envía `GRBL_RT_FEED_HOLD` con prioridad alta |

---

## Eventos del panel — `onPanelEvent`

`PanelComponent` entrega cuatro tipos de callback:

| Tipo | Significado | Acción típica |
|---|---|---|
| `ON_FOCUS` | El codificador ha movido el foco a este elemento | Desactiva el elemento anterior, devuelve el panel a `NAVIGATION_MODE` y llama a `ShowEncoderControls(false)` |
| `ON_ACTIVE` | El elemento ha entrado en modo de edición | Resalta el botón, llama a `ShowEncoderControls(true)` (anulaciones, WCS) o envía el G-code de inmediato (botones rapid, códigos M, reset) |
| `ON_CHANGE` | Paso de codificador mientras está en modo de edición | Envía un byte de G-code en tiempo real (paso de anulación de avance/husillo, actualización de la vista previa de WCS) |
| `ON_STANDBY` | El elemento ha salido del modo de edición | Desactiva el botón, llama a `ShowEncoderControls(false)` y envía el comando WCS final si ha cambiado |

### WCS / unidad: la pantalla de estado GC (a14)

El selector de WCS se ha sacado de la pantalla de estado. El botón G5X / G2X de la vista `gc_status` (dos filas: el WCS activo sobre la unidad de trabajo, por ejemplo `G54` / `G21`, que ocupa la columna izquierda) abre la **pantalla de estado GC** (`gcStateScreen`, `main/display/cnc/screens/gc_state_screen.cpp/.h`, tipo de pantalla `gc_state`). El botón sigue siendo accesible incluso cuando la vista está deshabilitada, ya que la pantalla protege sus propias ediciones. Flujo de UX: [gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md).

Pantalla de estado GC:

- Muestra el informe de estado del analizador (`[GC:…]`, valor de `parser_state`), solo lectura.
- **Botón G5X:** se edita como el antiguo elemento WCS del estado: activar → el codificador / las flechas recorren G54…G59 (`nextWcs()`, da la vuelta; un valor extendido `G59.x` o desconocido vuelve a empezar desde G54 / G59) → al desactivar lo envía, solo si ha cambiado y sigue permitido. El botón muestra el WCS que enviará (con G54 activo → `G55`).
- **Botón de unidad:** cambia la unidad de trabajo **y** la unidad del informe a la vez, sin confirmación: mm = `G21` + `$13=0` (`$report_inches=false` en FluidNC), in = `G20` + `$13=1` (`$report_inches=true`); la referencia es la unidad del informe, no G20/G21. Después se vuelve a leer la unidad del informe. El ajuste persiste en grbl / grblHAL (`$13` en EEPROM) y solo está en RAM en FluidNC. El botón muestra la otra unidad del informe.
- Ambos botones solo se activan cuando la máquina está en Idle, conectada (salvo `NO_CONNECTION_LOCK`), desbloqueada y sin ningún trabajo en ejecución o en pausa (`canChangeModalState()`, compartido con el botón WCS de la pantalla de jog).
- `sendModalCommand(cmd)` envía el comando modal y luego vuelve a pedir el estado del analizador (`$G`) allí donde el firmware no envía `[GC:]` por sí solo (FluidNC sí lo hace); si falla, emite un pitido de error y devuelve false. `unitCode(parser_state)` devuelve `G20` o `G21` (gana la última coincidencia, `G21` por defecto).

### Unidades de posición (`position_unit.h`, a14)

Etiquetas pequeñas `mm` / `in` se sitúan justo después de los títulos MPos / WPos (`updatePositionUnitLabels()`): la unidad de las posiciones del informe de estado (`report_unit`, a partir de `$13` / `report_inches`), **no** G20/G21. `positionUnitText(rotary)` (grados para un eje rotatorio) y `parserStateHasWord()` las comparten las pantallas de estado, jog, sondeo y cambio de herramienta, que también las usan para la insignia del WCS activo.

---

## Comandos G-code enviados

| Acción | Comando | Prioridad |
|---|---|---|
| Anulación de avance +10 % | `GRBL_RT_FEED_INC_10` | alta |
| Anulación de avance −10 % | `GRBL_RT_FEED_DEC_10` | alta |
| Restablecer anulación de avance | `GRBL_RT_FEED_100_PERCENT` | normal |
| Anulación de husillo +10 % | `GRBL_RT_SPINDLE_INC_10` | alta |
| Anulación de husillo −10 % | `GRBL_RT_SPINDLE_DEC_10` | alta |
| Restablecer anulación de husillo | `GRBL_RT_SPINDLE_100_PERCENT` | alta |
| Rapid 25 % | `GRBL_RT_RAPID_25_PERCENT` | normal |
| Rapid 50 % | `GRBL_RT_RAPID_50_PERCENT` | normal |
| Rapid 100 % | `GRBL_RT_RAPID_100_PERCENT` | alta |
| Husillo horario | `M3` | normal |
| Husillo antihorario | `M4` | normal |
| Husillo apagado | `M5` | normal |
| Alternar niebla de refrigerante | `GRBL_RT_COOLANT_MIST_TOGGLE` | alta |
| Alternar refrigerante afluente | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | alta |
| Ambos refrigerantes apagados (M9) | alternar niebla + alternar afluente | alta × 2 |
| Solicitud de estado | `GRBL_RT_STATUS_REPORT` | normal |
| Desbloqueo de alarma | `$X` | normal |
| Pausa de avance | `GRBL_RT_FEED_HOLD` | alta |
| Inicio de ciclo (reanudar) | `GRBL_RT_CYCLE_START` | normal |
| Selección de WCS | `G54`…`G59` (desde la pantalla de estado GC) | normal |
| Velocidad de avance | `F<value>`, escrita y mostrada en la unidad de trabajo; un valor sin cambios no se envía (a14) | normal |
| Velocidad del husillo | `S<value>` | normal |
| Actualización del estado del analizador | `$G` después de F / S (no en FluidNC, que envía `[GC:]` al cambiar S / F) | normal |
| STOP | deja de alimentar el flujo al host y luego reinicio suave `0x18` (vacía el planificador) | alta |

---

## Suscripciones de valores

Todas las suscripciones se registran en `initializeEventHandlers()` y se eliminan en `prepareForDestruction()`.

```mermaid
flowchart LR
    subgraph "Suscripciones de ESP3DValues"
        AX["axis_count"]
        BB["buffer_blocks"]
        SS["server_status"]
        PS["pin_states"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["feed_override"]
        RO["rapid_override"]
        SO["spindle_override"]
        FR["feed_rate"]
        SPD["spindle_speed"]
        PAR["parser_state"]
        JS["job_status"]
        JP["job_progress"]
        FS["firmware_status"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### Detalles del comportamiento de los callbacks

| Callback | Comportamiento clave |
|---|---|
| `on_axis_count_update` | Se limita a 1–6; llama a `updatePositionsAreaMode()`, que vuelve a ejecutar `showPositionsMode()` |
| `on_positions_update` | **Limitado**: 250 ms por grupo (WPos/MPos se rastrean por separado). Las actualizaciones pendientes se envían mediante `position_flush_timer`. Solo actualiza `lv_label_set_text()` en las etiquetas ya visibles; los cambios de diseño se aplazan a las rutas de cambio de modo. |
| `on_pins_state_update` | **Detección de cambios**: compara con `last_known_pin_states`; omite todas las operaciones de estilo de LVGL si la cadena es idéntica. Se activa hasta 10 Hz desde la consulta de estado de la CNC; la detección de cambios evita llamadas redundantes a `lv_obj_set_style_*`. |
| `on_connection_status_update` | Asocia `"C"` → `systemSetLockState(false)`; cualquier otro valor → `systemSetLockState(true)`. Llama a `updateActionAreaState()`. |
| `on_overrides_update` | Enruta según `ESP3DValuesIndex`: actualiza el texto de `feed_override_item_id` (`F: X%`), el texto de `spindle_override_item_id` (`S: X%`), `rapid_override_label`, `feed_value_label` o `spindle_value_label`. |
| `on_parser_state_update` | Extrae la WCS (`extractWCS`), la avance (`F` value) y el husillo (`S` value); actualiza las etiquetas correspondientes; llama a `updateMCodeButtonsState()`. |
| `on_job_status_update` | Actualiza el texto de `job_status_label`. |
| `on_job_progress_update` | Actualiza el texto de `job_progress_label` y el valor de `job_progress_bar` con animación. |
| `on_planner_buffer_update` | **Limitado**: 500 ms. Establece el valor de `planner_progress_bar`; llama a `updatePlannerProgressBarStyle()` para colorear la barra en verde/naranja/rojo (≥73 % → verde, ≥40 % → naranja, <40 % → rojo). |
| `on_firmware_status_update` | Si `current_buttons_mode == control`, llama a `updateButtonsArea()` para alternar el icono del botón 2 entre PAUSE y RESUME. |

---

## Área de acción — lógica de activación / desactivación

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- Sí --> Disable
    L1 -- No --> L2{"server_status == 'C'?\n(se omite si NO_CONNECTION_LOCK)"}
    L2 -- No --> Disable
    L2 -- Sí --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"¿action_area_enabled cambió?"}
    Enable --> Changed
    Changed -- No --> NoOp["no-op"]
    Changed -- Sí --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["panel_component->disableItem() para todos los elementos de la vista"]
    Apply --> VButtons["VirtualButtonsComponent: actualizar los botones con el indicador de habilitado"]
    Apply --> LVState["lv_obj_add/clear_state(LV_STATE_DISABLED) en los botones de acción"]
```

El botón G5X / G2X se vuelve a habilitar siempre después del bloqueo por lotes: solo abre la pantalla del estado de GC, cuyas ediciones están protegidas allí.

**Reglas del botón contextual (a14):**

- OK (SET): deshabilitado en la vista de estado del trabajo (allí no hay ningún elemento editable); se sale primero del modo de edición para que el usuario pueda salir siempre de él.
- STOP: habilitado solo mientras la máquina se mueve o está en pausa, o cuando hay un trabajo en streaming (un trabajo transmitido desde el host puede estar entre informes de estado mientras el firmware sigue informando IDLE); también depende del estado del trabajo.
- PAUSE / RESUME: feed hold en RUN / JOG, cycle start en HOLD.
- Habilitar solo se aplica a la vista visible: las vistas ocultas permanecen deshabilitadas; de lo contrario, el codificador navegaría a elementos invisibles. Cuando al deshabilitar se pierde el foco del panel, se devuelve al primer elemento habilitado de la vista visible.
- Las tablas de vista → id de elemento se restablecen por instancia (los ids obsoletos podrían coincidir con los elementos del panel de la instancia siguiente).

**Visualización de avance y husillo (a14):** la F se introduce y se muestra en la unidad de trabajo (G20/G21), igual que las velocidades de avance del jog; la F de `[GC:]` se convierte para su visualización cuando el firmware la informa en otra unidad (FluidNC siempre informa en mm/min: `F254` para `F10` en G20). Validar un valor sin cambios (posiblemente redondeado) no envía nada, por lo que el avance programado nunca se altera. `r` = real (informe de estado `FS:`), `s` = establecido (estado del analizador).

**Restauración de la vista y del foco (a14):** al salir hacia un campo de entrada o un cuadro de mensajes se recuerda la vista actual y el elemento con foco (los ids de elemento cambian al recrear); ambos se restauran al final de `create()`.

---

## Colores de los botones de M-Code

La vista 3 (`spindle_coolant`) muestra los botones M3/M4/M5 y M7/M8/M9. Su color de fondo refleja el estado actual de la máquina analizado desde `ESP3DValuesIndex::parser_state` mediante `esp3dGcodeHandler.parseMCodes()`.

| Estado | Fondo | Color del icono |
|---|---|---|
| Activo | `ESP3D_ACCENT_ACTIVE_COLOR` | token `text_on_active` |
| Inactivo | `ESP3D_SCREEN_BACKGROUND_COLOR` | token `text_primary` |

Reglas predeterminadas cuando el estado del analizador es ambiguo:
- No se informa ningún M-code de husillo → se muestra M5 como activo.
- No se informa ningún M-code de refrigeración → se muestra M9 como activo.
- M7 y M8 pueden coexistir; M9 excluye ambos.

`updateMCodeButtonsState()` se llama desde `on_parser_state_update`, `encoder_event_handler`, `showActionView()` y `enableAllActionItems()`.

---

## Detalle del mapeo del potenciómetro

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` se calcula en `performInitialSetup()` como:

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

para que la posición de reposo física del potenciómetro se asocie a la vista predefinida sin necesidad de que el usuario mueva el mando.

---

## Seguridad en las transiciones de pantalla

Las transiciones de pantalla siguen la cadena de macros `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` de todo el proyecto (consulte [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)):

1. `cleanup_timer_cb` se activa después de `ESP3D_TRANSITION_SCREEN_DELAY_MS`: llama a `prepareForDestruction()` y programa `transition_timer`.
2. `transition_timer_cb` se activa después del segundo retraso: llama a `createScreen()` en la pantalla de destino.
3. `onScreenDestroy` se activa cuando LVGL destruye el árbol de objetos de la pantalla anterior.

Las protecciones `is_prepared_for_destruction_` y `cleanup_executed_` evitan una doble limpieza si el usuario activa una segunda transición antes de que se active el primer temporizador.

Cuando la pantalla se cierra y pasa a una pantalla de entrada o de cuadro de mensajes, `resume_action_view_` se establece en `current_action_view` antes de llamar a `prepareForDestruction()`. Al recrearla, `performInitialSetup()` lee `resume_action_view_` y la convierte en `preset_action_view_` para que la misma vista se restaure automáticamente.

---

## Creación diferida de componentes

`createDeferredComponents()` programa un `lv_timer` de un solo disparo en `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` (100 ms) para crear:

- `FirmwareStatusComponent` — superposición en la esquina superior izquierda; muestra la cadena de estado del firmware. Consulte [firmware_status.md](firmware_status.md).
- `ConnectionStatusComponent` — superposición en la esquina superior derecha; muestra el estado del transporte/servidor. Consulte [grbl_module_connection_status.md](grbl_module_connection_status.md).

El identificador del temporizador se guarda en `deferred_components_timer` para que `prepareForDestruction()` pueda cancelarlo si la pantalla se destruye antes de que se active (por ejemplo, en una navegación rápida).

---

## API pública

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

Preconfigura la vista y el modo de botones que aplicará `create()`. Debe llamarse antes de `create()`. Pase −1 en cualquiera de los parámetros para usar los valores predeterminados (vista controlada por el potenciómetro, modo de navegación).

| Parámetro | Tipo | Predeterminado | Descripción |
|---|---|---|---|
| `view` | `ActionView` (corresponde a `ActionAreaView`) | −1 | Vista que se muestra al entrar en la pantalla |
| `buttons_mode` | `ButtonsMode` (corresponde a `ButtonsAreaMode`) | −1 | Modo de botones al entrar |

Lo llama `main_screen.cpp` al iniciar la pantalla de estado desde un contexto concreto (por ejemplo, un trabajo en ejecución → vista `job_status` en modo `control`).

### `create()`

Crea y activa la pantalla de estado. Lanza `std::runtime_error` en caso de fallos críticos de asignación (contenedor de pantalla, componente de panel). Los fallos no críticos (componentes de estado del firmware/de la conexión) se registran, pero no interrumpen la creación.

---

## Resolución de la letra del eje

`axisLetterAt(uint32_t i)` resuelve la letra de visualización para el índice de eje `i`:

1. Lee `ESP3DValuesIndex::axis_names` (rellenado con la respuesta UVW de `$376` de grblHAL).
2. Utiliza `"XYZABC"` como alternativa si no está definido (FluidNC, grblHAL con ≤3 ejes).

La coincidencia del estado de los pines en `updatePinsStates()` también utiliza `axisLetterAt()` para emparejar correctamente los informes `|Pn:` de grblHAL con los ejes UVW renombrados.

---

## Compilación condicional

| Indicador de función | Cuando está desactivado | Cuando está activado |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Sin codificador físico; emulación del codificador mediante los botones 1/2 al editar | Eventos del codificador físico enrutados a través de `encoder_event_handler` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Sin potenciómetro físico; 5 botones con icono sustituyen a la barra de progreso para seleccionar la vista | Los `steps` del potenciómetro controlan `mapPotentiometerToView()` + la barra de progreso |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Sin interruptor físico; la tira de título se convierte en un botón táctil que recorre `mpos_only` → `wpos_only` → `mpos_and_wpos` | El interruptor de 4 posiciones controla `PositionsAreaMode` directamente |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` bloquea el área de acciones cuando no hay conexión | El estado del área de acciones es independiente del estado de la conexión |

---

## Restricciones de rendimiento de LVGL

Siguiendo las restricciones de LVGL de todo el proyecto (un solo hilo en el Core 1):

| Técnica | Dónde se aplica |
|---|---|
| **Callbacks limitados** | `on_positions_update` (250 ms, marcas de tiempo independientes para WPos/MPos); `on_planner_buffer_update` (500 ms) |
| **Temporizador de vaciado** | `position_flush_timer` (300 ms, un solo disparo) procesa las actualizaciones de posición pendientes que se habían limitado |
| **Detección de cambios** | `on_pins_state_update` — omite todas las llamadas a `lv_obj_set_style_*` cuando la cadena de pines es idéntica |
| **Creación diferida de objetos** | Las etiquetas de posición y los contenedores de la vista de acciones se crean solo en el primer uso |
| **Mostrar/ocultar en lugar de crear/eliminar** | Todos los conjuntos de etiquetas de posición y los 5 contenedores de vista se ocultan, no se destruyen, al cambiar de modo/vista |
| **Componentes pesados diferidos** | `FirmwareStatusComponent` y `ConnectionStatusComponent` se crean 100 ms después de la creación de la pantalla |
| **Supresión de sonido** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` envuelve las secuencias de cambio de vista que de otro modo provocarían varios pitidos superpuestos |

---

## Dependencias

| Componente | Función | Referencia |
|---|---|---|
| `GenericScreen` | Contenedor base de pantalla + botones virtuales | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | Navegación por elementos enfocables + distribución al codificador | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | Superposición de estado en la esquina superior izquierda | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | Superposición de conexión en la esquina superior derecha | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | Gestión de botones físicos/virtuales + emulación de interruptor/potenciómetro | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | Modal de entrada numérica/texto (velocidad de avance, velocidad del husillo) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | Modal de información/confirmación (información GC) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | Sistema observable — todo el estado de la CNC | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | Envío de G-code + utilidades de análisis (`parseMCodes`, `extractValue`, `extractWCS`) | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | Tokens de tema, estado de bloqueo, registro de pantallas | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | Traducción de etiquetas | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## Documentos de diseño (repositorio)

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
