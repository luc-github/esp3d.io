---
title: "ui_core — Núcleo del framework de UI"
---

# ui_core — Núcleo del framework de UI

## Introducción

`ui_core` es la capa fundamental del sistema de pantalla ESP3D TFT. Ofrece una gestión centralizada de cada elemento del estado a nivel de UI: el ciclo de vida de la tarea LVGL, los registros de pantallas y componentes, el sistema de temas (tokens de color + estilos de LVGL), la orientación de la pantalla, la selección de idioma, el bloqueo de la UI y la carga de recursos de la partición flash.

Todas las pantallas, los componentes reutilizables y los módulos de UI del firmware CNC en `ui_components`, `common_screens` y `cnc_shared` se construyen sobre `ui_core`. Se ejecuta exclusivamente en el **Core 1**, el único hilo que posee LVGL, y es la única fuente válida de objetos `lv_style_t` que se utilizan en el resto de la UI.

**Archivos fuente:**

| Archivo | Función |
|------|------|
| `main/display/esp3d_x_ui.h/.cpp` | Ejecutor de la tarea LVGL de FreeRTOS (`ESP3DXUi`) |
| `main/display/esp3d_ui.h/.cpp` | Gestor de estado centralizado + registro de estilos (`UIManager`) |
| `main/display/esp3d_resources.cpp` | mmap de la partición, cargador de imágenes/fuentes/blob |
| `main/display/esp3d_snapshot.h` | Estado de captura de pantalla (`snapshot_state_t`) |
| `main/display/esp3d_translations_id_map.h` | Búsqueda del enum `ESP3DLabel` a partir del ID numérico de archivo |
| `main/display/esp3d_screen_transition.h` | Macros del cuerpo de `ESP3D_TRANSITION_START` / del temporizador (con guarda de excepciones) |
| `main/display/esp3d_unit_sections.h` | División de la lista de pasos de jog / velocidad de avance por unidad de trabajo (secciones `mm` / `in`) |

El nivel Small UI (`main/display/small_ui/`) **no** utiliza `ui_core`: tiene su propia tarea de LVGL y carece de `UIManager`, temas o `ui_resources`. La base de la UI de la impresora 3D (`main/display/3dprinter/`) se construye sobre `ui_core` igual que la UI de CNC. Consulte [UI_Framework_&_Screens](UI_Framework_and_Screens.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph ui_core ["ui_core  (main/display/)"]
        XSYS["ESP3DXUi\nesp3d_x_ui.h/cpp\nEjecutor de tareas LVGL"]
        UM["UIManager  ui_manager\nesp3d_ui.h/cpp\nRegistro de estado y estilo"]
        RES["Sistema de recursos\nesp3d_resources.cpp\nmmap de la partición + cargador de fuentes"]
        SNAP["snapshot_state_t\nesp3d_snapshot.h"]
        TID["Mapa de ID de traducciones\nesp3d_translations_id_map.h"]
    end

    subgraph Platform ["Plataforma principal"]
        NVS["ESP3DSettings (NVS)"]
        VALS["ESP3DValues"]
        LOG["esp3d_log"]
    end

    subgraph Hardware ["BSP / Controladores de hardware"]
        BSP["board_init.c\nlvgl_flush_cb / tick"]
        RENDER["RenderingClient"]
        PART["partición ui_resources\n(subtipo flash 0x42)"]
    end

    subgraph Consumers
        COMP["ui_components"]
        SCREENS["common_screens"]
        CNC["cnc_shared / módulos de firmware"]
    end

    XSYS -->|"fijado al Core 1\ncreate_application()"| BSP
    XSYS -->|gestiona el ciclo de vida| RENDER
    XSYS -->|controla cada tick| UM
    UM -->|lectura/escritura| NVS
    UM -->|notificación de orientación| VALS
    UM -->|reinicio al cambiar de idioma| TID
    UM -->|API de estilo apply*| COMP
    UM -->|registerScreen/Component| SCREENS
    UM -->|getTokens / getStyles| CNC
    RES -->|spi_flash_mmap| PART
    UM -->|esp3d_resources_init| RES
```

Consulte [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) para obtener detalles sobre `ESP3DSettings`, `ESP3DValues` y `esp3d_log`. Consulte [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) para obtener detalles sobre el BSP y `RenderingClient`.

---

## Detalle de componentes

### 1. `ESP3DXUi` — Ejecutor de tareas de LVGL

**Archivos:** `esp3d_x_ui.h`, `esp3d_x_ui.cpp`  
**Instancia global:** `esp3dXui`

`ESP3DXUi` es propietario de la tarea de FreeRTOS (`tft_ui_task`) que controla LVGL en el **núcleo 1**. Nada de la interfaz se ejecuta fuera del contexto de esta tarea.

#### Ciclo de vida

```mermaid
sequenceDiagram
    participant Boot as main.cpp (app_main)
    participant XUi  as ESP3DXUi
    participant Task as tft_ui_task (núcleo 1)
    participant LVGL as LVGL

    Boot->>XUi: esp3dXui.begin()
    XUi->>XUi: renderingClient.begin()
    XUi->>XUi: xSemaphoreCreateBinary() × 2
    XUi->>Task: esp3d_task_create_pinned(Core 1)
    Task->>LVGL: _lock_acquire → create_application() → _lock_release
    loop Cada tick de LVGL (min_delay..100 ms)
        Task->>LVGL: _lock_acquire
        Task->>LVGL: esp3dXValues.handle()
        Task->>LVGL: time_till_next = lv_timer_handler()
        Task->>LVGL: _lock_release
    end
    Task-->>XUi: notifyFirstFrameRendered()
    Boot->>XUi: waitFirstFrameRendered(timeout_ms)
```

**Constantes de configuración de la tarea:**

| Constante | Propósito |
|----------|---------|
| `LVGL_TASK_CORE` | Núcleo de CPU fijado (siempre el núcleo 1) |
| `LVGL_TASK_PRIORITY` | Prioridad de FreeRTOS |
| `LVGL_TASK_STACK_SIZE` | Tamaño de la pila en bytes |
| `LVGL_TICK_PERIOD_MS` | Retardo mínimo entre llamadas al manejador de temporizadores |

#### Semáforos de sincronización de arranque

| Método | Señaliza cuando | Utilizado por |
|--------|---------------|---------|
| `waitFirstFrameRendered(ms)` | Después de la primera pasada de `lv_timer_handler()` tras `create_application()` | Secuencia de arranque: es seguro realizar acciones posteriores a la pantalla de inicio una vez que la pantalla está activa |
| `waitUpdateCompletionRendered(ms)` | Después de que `updateScreen::isCompletionHandled()` devuelva true | Secuencia de arranque: espera a que sea visible la pantalla de resultado de la actualización antes de reiniciar |

> ⚠️ **Regla de bloqueo de LVGL:** Toda llamada a `lv_obj_*` / `lv_style_*` debe producirse dentro de `_lock_acquire(lvgl_lock)` / `_lock_release(lvgl_lock)`, o desde un callback de evento/temporizador de LVGL (que ya se ejecuta dentro de la tarea). Incumplir esta regla provoca condiciones de carrera en el renderizador de LVGL de un solo hilo.

---

### 2. `UIManager` — Gestor de estado centralizado

**Archivos:** `esp3d_ui.h`, `esp3d_ui.cpp`  
**Instancia global:** `ui_manager`

`UIManager` es el singleton con el que interactúan todas las pantallas y componentes para el estado de la interfaz. Es propietario de la configuración del tema (tokens + estilos), de los registros de pantallas/componentes activos y de todos los ajustes persistentes de la interfaz.

```mermaid
classDiagram
    class UIManager {
        -user_lock_: bool
        -system_lock_: bool
        -hide_lock_: bool
        -current_orientation_: Orientation
        -current_theme_: Theme
        -current_language_: string
        -theme_: ThemeConfig
        -active_screens_: unordered_map
        -active_components_: unordered_map
        -screens_mutex_: mutex
        -components_mutex_: mutex
        +initialize() bool
        +cleanup()
        +getLockState() bool
        +userSetLockState(bool, save) bool
        +systemSetLockState(bool) bool
        +setHideLock(bool, save) bool
        +setOrientation(Orientation, save) bool
        +rotateCW() bool
        +rotateCCW() bool
        +setTheme(Theme, save) bool
        +nextTheme() bool
        +previousTheme() bool
        +setLanguage(string, save) bool
        +registerScreen(type, obj) bool
        +unregisterScreen(type) bool
        +getScreen(type) lv_obj_t
        +getActiveScreen() ESP3DScreenType
        +registerComponent(screen, component, ptr) bool
        +unregisterComponent(screen, component) bool
        +getComponent(screen, component) void
        +initializeStyles() bool
        +resetStyles()
        +applyButtonDefaultStyle(obj, radius)
        +applyListNodeStyle(obj, selected)
    }
    class ThemeConfig {
        +tokens: ThemeTokens
        +styles: ThemeStyles
    }
    class ThemeTokens {
        +bg_main: uint32_t
        +bg_panel: uint32_t
        +bg_overlay: uint32_t
        +bg_disabled: uint32_t
        +text_primary: uint32_t
        +text_secondary: uint32_t
        +text_disabled: uint32_t
        +icon_idle: uint32_t
        +border_idle: uint32_t
        +border_focus: uint32_t
        +accent_select: uint32_t
        +accent_active: uint32_t
        +accent_alert: uint32_t
        +accent_action: uint32_t
        +glow_select: uint32_t
        +glow_active: uint32_t
        +glow_alert: uint32_t
        +glow_action: uint32_t
        +text_on_select: uint32_t
        +text_on_active: uint32_t
        +text_on_alert: uint32_t
        +text_on_action: uint32_t
        +indicator_success: uint32_t
        +indicator_info: uint32_t
        +indicator_error: uint32_t
        +indicator_warning: uint32_t
    }
    class ThemeStyles {
        +screen_background: lv_style_t
        +screen_container: lv_style_t
        +button_default: lv_style_t
        +button_selected: lv_style_t
        +button_disabled: lv_style_t
        +label_small: lv_style_t
        +label_medium: lv_style_t
        +label_big: lv_style_t
        +container_transparent: lv_style_t
        +container_framed: lv_style_t
        +list_node: lv_style_t
        +list_node_selected: lv_style_t
        +circular_menu_styles: lv_style_t
        +panel_item_styles: lv_style_t
        +axis_button_styles: lv_style_t
        +progress_bar_styles: lv_style_t
        +textarea_input: lv_style_t
        +initialized: bool
    }
    UIManager --> ThemeConfig
    ThemeConfig --> ThemeTokens
    ThemeConfig --> ThemeStyles
```

#### 2.1 Secuencia de inicialización

```mermaid
flowchart TD
    A([initialize]) --> B[esp3d_system_message_hook_log_errors]
    B --> C[esp3d_resources_init]
    C --> C2["esp3d_sound.reloadDefinitions\n(construcciones de buzzer)"]
    C2 --> D[loadThemeNames desde blobs de partición]
    D --> E{esp3dXValues\n¿inicializado?}
    E -- No --> F[esp3dXValues.initialize]
    E -- Sí --> G
    F --> G{Servicio de traducción\n¿iniciado?}
    G -- No --> H[esp3dTranslationService.begin]
    H --> H2["criticalAlert::begin\n(objetivos CNC)"]
    G -- Sí --> H2
    H2 --> I[loadStateFromSettings]
    I --> J["Leer hide_lock → user_lock\nLeer orientación\nLeer tema → applyTheme\nLeer idioma"]
    J --> K[Sincronizar la orientación con ESP3DValues]
    K --> L[initializeStyles]
    L --> M([is_initialized_ = true])
```

#### 2.2 Estado de bloqueo (doble origen)

La interfaz se considera **bloqueada** cuando `user_lock_` o `system_lock_` es true. Cada origen es independiente:

| Origen | Setter | Persistente | Sujeto a `hide_lock_` |
|--------|--------|-----------|------------------------|
| `user_lock_` | `userSetLockState()` | Sí (NVS) | Sí — se fuerza a false cuando se establece `hide_lock_` |
| `system_lock_` | `systemSetLockState()` | No (solo en tiempo de ejecución) | No |
| `hide_lock_` | `setHideLock()` | Sí (NVS) | — fuerza `user_lock_ = false` al activarse |

> **Compilaciones con `ESP3D_NO_CONNECTION_LOCK_FEATURE`:** `systemSetLockState()` es un no-op. El bloqueo del sistema nunca se activa — útil para probar la interfaz mientras la CNC está desconectada.

#### 2.3 Registro de pantallas y componentes

Solo **una** pantalla puede estar activa a la vez. Todos los tipos de componentes son **únicos globalmente** (una instancia por tipo en todas las pantallas).

```mermaid
flowchart LR
    S1[La pantalla crea lv_obj_t] -->|registerScreen| MAP_S[("active_screens_\nESP3DScreenType → lv_obj_t*")]
    C1[El componente crea la struct] -->|registerComponent| MAP_C[("active_components_\nscreenType_componentType → void*")]
    MAP_S -->|getActiveScreen| S2["Devuelve ESP3DScreenType::none\nsi está vacío"]
    MAP_C -->|getComponent| C2[Devuelve un puntero tipado a quien llama]
    MAP_S -->|unregisterScreen al destruirse| S3[Entrada borrada]
    MAP_C -->|unregisterComponent al destruir| C3[Entrada borrada]
```

Ambos mapas usan `std::mutex` (separados `screens_mutex_` y `components_mutex_`) para un acceso seguro entre hilos desde cualquier tarea. Las claves de los componentes son la cadena `"screenType_componentType"`.

`registerScreen(type, screen, destructor)` también almacena la función de limpieza propia de la pantalla (el `prepareForDestruction()` estático que pasa cuando abre otra pantalla; opcional, `nullptr` = desconocido). `getActiveScreenDestructor()` la devuelve, de modo que el código ajeno al flujo de pantallas — la alerta crítica — pueda abrir una pantalla encima de lo que sea que esté mostrada, exactamente como lo haría la pantalla activa (Patrón 3 de [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)).

**Señal global de transición** — `beginScreenTransition()` se llama cuando se programa una transición (`ESP3D_TRANSITION_START`, `create()` del Patrón 3, componente de estado del firmware); `registerScreen()` de la siguiente pantalla la limpia. `isScreenTransitionPending()` es la única forma de que el código externo a una pantalla sepa que la pantalla activa se está reemplazando (las banderas por pantalla son locales del archivo). La señal se considera obsoleta tras 2 s (`ESP3D_SCREEN_TRANSITION_STALE_MS`, transición fallida), por lo que nunca puede bloquear indefinidamente. Solo el hilo de LVGL.

**Guardián de excepciones** — el cuerpo del temporizador de transición (`esp3d_screen_transition.h`) envuelve `create_screen_func()` en `try` / `catch`: los constructores de pantallas y componentes pueden lanzar excepciones (`std::runtime_error`, `std::bad_alloc`), y una excepción no capturada en un callback de temporizador de LVGL llama a `std::terminate` (reinicio de la placa). En caso de fallo, lo registra y vuelve a la pantalla principal.

#### 2.4 Orientación

```
Deg0 (0°) → rotateCW → Deg90 (90°) → rotateCW → Deg180 (180°) → rotateCW → Deg270 (270°) → rotateCW → Deg0
```

Los ángulos se persisten en NVS y se sincronizan con `ESP3DValues` (índice `orientation`) para que las pantallas puedan reaccionar a los eventos de rotación mediante el sistema observable. Consulte [values.md](values.md) para ver cómo `ESP3DValues` notifica a los observadores.

#### 2.5 Idioma

`setLanguage(code)` almacena la cadena de configuración regional en NVS y llama a `esp3dTranslationService.end()` seguido de `esp3dTranslationService.begin()` para recargar el paquete binario `.lng`. Consulte [translations.md](translations.md) para conocer el canal completo de traducción y el formato binario.

---

### 3. Sistema de temas

#### 3.1 ThemeTokens — vocabulario semántico de colores

26 tokens RGBA almacenados en DRAM (104 bytes en total, formato `0xRRGGBBAA`). El byte bajo es la opacidad de LVGL:

| Grupo | Tokens | Uso típico |
|-------|--------|-------------|
| **Fondos** | `bg_main`, `bg_panel`, `bg_overlay`, `bg_disabled` | Rellenos de pantalla, paneles, superposiciones semitransparentes, controles deshabilitados |
| **Texto** | `text_primary`, `text_secondary`, `text_disabled` | Valores, etiquetas, pistas sobre fondos oscuros |
| **Iconos** | `icon_idle` | Recolorido del icono del menú circular/virtual en estado de reposo |
| **Bordes** | `border_idle`, `border_focus` | Bordes en reposo; anillo de foco del codificador/táctil |
| **Rellenos de acento** | `accent_select`, `accent_active`, `accent_alert`, `accent_action` | Estados seleccionado, en ejecución, error, atrás/deshacer |
| **Resplandores** | `glow_select`, `glow_active`, `glow_alert`, `glow_action` | `outline` de LVGL que simula halos de neón (tono más oscuro del acento correspondiente) |
| **Texto sobre acento** | `text_on_select`, `text_on_active`, `text_on_alert`, `text_on_action` | Texto/iconos dibujados sobre cada fondo de acento |
| **Indicadores de estado** | `indicator_success`, `indicator_info`, `indicator_error`, `indicator_warning` | Puntos de conexión, etiquetas de estado sobre fondo oscuro |

**Ayudantes de acceso a tokens** (inline, sin sobrecarga):

```cpp
lv_color_t color = esp3d_token_lv_color(tokens.accent_select); // RGBA → lv_color_t (RGB)
lv_opa_t   opa   = esp3d_token_opa(tokens.accent_select);       // RGBA → alpha byte
uint32_t   rgb   = esp3d_token_rgb(tokens.accent_select);       // RGBA → 0xRRGGBB
```

Para conocer los valores de tokens por tema, las convenciones de nombres de tokens y la justificación del diseño, consulte [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md).

#### 3.2 Almacenamiento y alternativa de la paleta

```mermaid
flowchart LR
    subgraph Flash
        PART_BLOB["partición ui_resources\nblobs: tema 0..3\n104 bytes de tokens + 24 bytes de nombre"]
        FALLBACK["esp3d_theme_palettes.h\n(valores predeterminados compilados)\n400 bytes .rodata"]
    end
    subgraph DRAM ["DRAM - 104 bytes"]
        TOK["ThemeTokens\ncurrent_theme_"]
    end
    PART_BLOB -- "esp3d_resources_get_blob(THEME_PALETTE_IDS[idx])" --> TOK
    FALLBACK -- "partición ausente o sin blob para este tema" --> TOK
```

`applyTheme()` intenta cargar los tokens primero desde el blob de la partición. Si no está disponible (partición antigua, partición ausente, entrada dañada), recurre de forma silenciosa a la paleta compilada: el sistema sigue siendo totalmente funcional. Tras la carga se registran comprobaciones de contraste basadas en la luminancia BT.601 para señalar una separación insuficiente entre el primer plano y el fondo.

#### 3.3 Nombre del tema

Cada blob de paleta de la partición puede añadir un nombre para mostrar opcional de 24 bytes después del bloque de color de 104 bytes. `loadThemeNames()` los lee una sola vez en `initialize()`. Si no están presentes, `getThemeName()` devuelve `"Theme 1"` … `"Theme 4"`.

#### 3.4 Actualización de temas en la tarjeta SD

```mermaid
sequenceDiagram
    participant UPD  as Servicio de actualización
    participant UI   as esp3d_theme_colors_update_from_sd()
    participant SD   as /esp3dtheme.ini
    participant PART as partición ui_resources

    UPD->>UI: llamada en ESP3DUpdateType::theme_colors
    UI->>PART: leer los blobs de paleta actuales → valores base
    UI->>SD: analizar las secciones [theme1]..[theme4] mediante ESP3DConfigFile
    note right of SD: 'keys: bg_main=0xRRGGBB, accent_select=...\nname=My Theme (opcional)'
    loop cada sección encontrada
        UI->>PART: esp3d_resources_write_blob(THEME_PALETTE_IDS[i], tokens+name)
    end
    UI-->>UPD: devolver el número de elementos escritos (0 = fallo)
    UPD->>UPD: reinicio (la vista mmap queda desactualizada tras la escritura)
```

Los valores INI aceptan bien `0xRRGGBB` (6 dígitos hexadecimales, con alfa añadido como `0xFF`) o `0xRRGGBBAA` (8 dígitos, con alfa explícito). Las secciones parciales y las claves ausentes son válidas: las claves ausentes conservan los valores de la partición actual. Consulte [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) y los archivos preconfigurados `esp3dtheme.ini.example` para conocer el esquema ini completo.

#### 3.5 ThemeStyles — Registro de estilos de LVGL

`initializeStyles()` asigna ~40 estructuras `lv_style_t` en la DRAM a partir de los `ThemeTokens` activos. Todas las pantallas y los componentes **deben** usar los métodos `apply*Style()` de `UIManager` en lugar de llamar a `lv_style_init()` directamente. Esto garantiza que una única llamada a `setTheme()` actualice de forma atómica todos los estilos:

```mermaid
flowchart TD
    SET[setTheme] --> SAVE[guardar el índice del tema en NVS]
    SAVE --> APPLY[applyTheme]
    APPLY --> LOAD[Cargar ThemeTokens desde el blob de la partición o alternativa]
    LOAD --> RST{styles.initialized?}
    RST -- Sí --> RESET["resetStyles - lv_style_reset() en los ~40 estilos"]
    RST -- No --> INIT
    RESET --> INIT["initializeStyles - lv_style_init() en todos a partir de los nuevos tokens"]
    INIT --> INV[lv_obj_invalidate active_screen]
```

**Categorías de estilo y su API `apply*`:**

| Categoría | Métodos principales |
|----------|-------------|
| Pantalla | `applyScreenBackgroundStyle`, `applyScreenContainerStyle`, `applyRotaryContainerStyle`, `applyFramedContainerStyle` |
| Botones | `applyButtonDefaultStyle(obj, radius)`, `applyButtonSelectedStyle(obj, state)`, `applyButtonDisabledStyle(obj)` |
| Etiquetas | `applyLabelStyle(obj, LabelFontSize::small/medium/big)` |
| Contenedores | `applyTransparentContainerStyle`, `applyFramedContainerStyle` |
| Indicadores de estado | `applyStatusIndicatorStyle`, `applyStatusClickableAreaStyle`, `applyStatusPressCircleStyle` |
| Menú circular | `applyCircularMenuContainerStyle`, `applyCircularMenuOuterCircleStyle`, `applyCircularMenuInnerCircleStyle`, `applyCircularMenuCenterRingStyle`, `applyCircularMenuCenterLabelStyle`, `applyCircularMenuOuterArcStyle`, `applyCircularMenuInnerArcStyle`, `applyCircularMenuClickZoneStyle`, `applyCircularMenuHandleStyle` |
| Elementos del panel | `applyPanelItemStyle(obj, PanelItemStyleState::Default/Focused/Active)` |
| Menú de lista | `applyListContainerStyle`, `applyListHeaderStyle`, `applyListNodeStyle(obj, selected)`, `tagListNodeStatusColor`, `tagListNodeNonSelectable` |
| Jog / Probe | `applyAxisButtonStyle(obj, active)`, `applyPinLabelStyle(obj, inverted)`, `applyProgressBarStyle`, `applyPotentiometerBarStyle` |
| Pantalla de estado | `applySpindleButtonStyle(obj, active)`, `applyPinIndicatorStyle(obj, active)`, `applyJobProgressBarStyle` |
| Pantalla de probe | `applyParamButtonStyle(obj, focused)` |
| Editor de rango | `applyRangeArcStyle(obj)` (pista del arco, indicador de valor, perilla) |
| Genérico / modal | `applyTitleSectionStyle`, `applyMessageListStyle`, `applyContentBoxStyle`, `applyTextareaInputStyle`, `applyTextareaCursorStyle`, `applySpinnerStyle`, `applyMessageBoxStyle` |

> **Regla para compartir estilos:** Los estilos son objetos compartidos, por lo que **no** se debe llamar a `lv_obj_remove_style_all()` en un widget con estilo. Utilice `lv_obj_remove_style(obj, &style, part)` para eliminar un estilo concreto y dejar intactos los demás.

Para obtener el inventario completo de estilos por pantalla, la lista de verificación visual y las decisiones de diseño, consulte [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

#### 3.6 `applyListNodeStyle` — Lógica especial de propagación

`applyListNodeStyle()` gestiona un caso especial de herencia de LVGL: los estilos de clase bloquean la herencia de tokens a través de las etiquetas hijas. El método establece directamente `text_on_active` (nodo seleccionado) o `text_primary` (no seleccionado) en los objetos de las etiquetas hijas. Dos banderas de usuario de LVGL condicionan el comportamiento por nodo:

| Bandera | Significado |
|------|---------|
| `LV_OBJ_FLAG_USER_1` | El nodo usa el color de estado (por ejemplo, un indicador): omitir el recolorizado del texto |
| `LV_OBJ_FLAG_USER_2` | El nodo no es seleccionable: omitir el estilo de selección |

#### 3.7 Sonidos de la interfaz de usuario y estado del sonido durante las operaciones

`esp3d_ui.h` asigna las macros de sonido de la interfaz de usuario a eventos semánticos del módulo de sonido (`main/modules/buzzer/`, vea [sound_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/sound_system.md)); los propios tonos los define el módulo de sonido (valores predeterminados compilados, que se pueden sobrescribir desde `ui_resources` / `/esp3dsound.ini`), no la interfaz de usuario:

| Macro | Evento |
|---|---|
| `ESP3D_SELECTION_BEEP` | `ESP3DSoundEvent::selection` |
| `ESP3D_MOVEMENT_BACKWARD_BEEP` / `_FORWARD_BEEP` | `backward` / `forward` |
| `ESP3D_ACTIVE_ITEM_BEEP` | `active_item` |
| `ESP3D_RESPONSE_NO_BEEP` | `response_no` |
| `ESP3D_ERROR_BEEP` | `error` |
| `ESP3D_BACK_BEEP` | `back` |
| `ESP3D_LOCK_BEEP` / `ESP3D_UNLOCK_BEEP` | `lock` / `unlock` |
| `ESP3D_WAKEUP_SOUND` / `ESP3D_SUCCESS_SOUND` / `ESP3D_STARTING_SOUND` | `wakeup` / `success` / `startup` |

Sin `ESP3D_BUZZER_FEATURE`, las macros están vacías. `ESP3D_TICK_BEEP` ya no existe.

`ESP3D_SAVE_SOUND_STATE_AND_DISABLE` / `ESP3D_RESTORE_SOUND_STATE` llaman a `esp3d_sound.muteAndSave()` / `esp3d_sound.restoreMute()` para suprimir los sonidos durante las operaciones silenciosas. Un contador (`mute_count`) permite llamadas anidadas; el estado de activación guardado se restaura cuando vuelve a 0:

```cpp
ESP3D_SAVE_SOUND_STATE_AND_DISABLE   // → esp3d_sound.muteAndSave()
// ... silent operation ...
ESP3D_RESTORE_SOUND_STATE            // → esp3d_sound.restoreMute()
```

---

### 4. Sistema de recursos — `esp3d_resources.cpp`

El sistema de recursos mapea en memoria toda la partición flash `ui_resources` y resuelve imágenes, fuentes y blobs en descriptores listos para LVGL durante el arranque. Consulte [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) para conocer la especificación completa del formato binario, la configuración de la tabla de particiones y la integración con el pipeline de compilación.

#### 4.1 Diseño binario de la partición

```
Offset 0
┌───────────────────────────────────────────┐
│  PartitionHeader  (24 bytes)              │
│  magic="ESP3", variant_key[12],           │
│  num_images, num_fonts, data_section_off  │
├───────────────────────────────────────────┤
│  ImageDirEntry[num_images]  (20 B each)   │
│  id, cf, w, h, stride,                    │
│  data_offset, data_size                   │
├───────────────────────────────────────────┤
│  FontDirEntry[num_fonts]  (16 B each)     │
│  id, data_offset, data_size, slot_size    │
│  (theme palette blobs share this space)   │
├───────────────────────────────────────────┤  ← data_section_offset
│  DATA SECTION                             │
│  ├─ Image pixel data  (XIP read)         │
│  ├─ Font blobs (header+bitmaps, XIP)     │
│  └─ Theme palette blobs (104 B + name)   │
└───────────────────────────────────────────┘
```

`variant_key` (12 bytes, ASCII con relleno de nulos) debe coincidir con la constante de tiempo de compilación `RESOURCES_VARIANT`. Si hay una discrepancia, se registra y todos los recursos permanecen en sus alternativas compiladas — el sistema sigue siendo funcional.

#### 4.2 Resolución de imágenes

```mermaid
flowchart LR
    DIR["ImageDirEntry\nid, cf, w, h, stride\ndata_offset, data_size"]
    MAP["Mapa estático de ID→lv_image_dsc_t*\nconstruido a partir de la macro ESP3D_IMAGES_LIST"]
    DSC["lv_image_dsc_t\nheader.cf/w/h/stride\ndata → puntero XIP flash"]
    FALL["g_fallback_img_dsc\nL8 escala de grises compilada\n24×24 o 32×32"]
    DIR -->|búsqueda de id| MAP
    MAP -->|coincidencia| DSC
    MAP -->|sin coincidencia| FALL
```

Todos los descriptores de imagen usan `g_fallback_img_dsc` como valor predeterminado (un marcador de posición L8 en escala de grises adaptado a la resolución, seleccionado por `RESOURCES_ICON_SIZE` en tiempo de compilación). Las imágenes encontradas en el directorio de la partición sobrescriben el descriptor predeterminado en el propio lugar.

#### 4.3 Carga de fuentes — patrón XIP + shadow

Los bitmaps de los glifos de las fuentes permanecen en la memoria flash (se leen mediante la caché XIP — sin copia a DRAM). Solo las pequeñas estructuras de resolución de punteros residen en DRAM:

```mermaid
flowchart LR
    subgraph Flash["Memoria flash (XIP)"]
        BLOB["Blob de fuente\nFontBlobHeader (48 B)\nglyph_bitmap[]\nglyph_dsc[]"]
    end
    subgraph DRAM["DRAM (~150-250 bytes/fuente)"]
        SHADOW["Esp3dFontShadow\ncmaps[ESP3D_FONT_MAX_CMAPS]\nunión kern (pares o clases)\ndsc: lv_font_fmt_txt_dsc_t"]
    end
    BLOB -->|"load_font()\najuste de desplazamiento, sin memcpy de píxeles"| SHADOW
    SHADOW -->|puntero dsc| LV["lv_font_t\nget_glyph_dsc → flash\nget_glyph_bitmap → flash"]
```

`ESP3D_FONT_MAX_CMAPS = 5` está ajustado a los 5 rangos de cmap de la fuente mediana. `load_font()` valida cada desplazamiento de tabla frente a `font_size` antes de construir cualquier puntero: un blob corrupto con una firma válida se rechaza en lugar de producir una lectura fuera de los límites de la flash en tiempo de renderizado.

Dos aserciones `static_assert` validan las suposiciones sobre el diseño:
- `LV_FONT_FMT_TXT_LARGE == 0` — necesario para el diseño binario de cmap/kern
- `sizeof(lv_font_fmt_txt_glyph_dsc_t) == 8` — necesario para el tamaño de paso del array de descriptores de glifo

#### 4.4 Acceso a blobs (paletas de temas)

Los blobs de paletas de temas se almacenan en huecos de `FontDirEntry`, compartiendo el mismo directorio y el mismo espacio de nombres de ID que las fuentes. `esp3d_resources_get_blob(id, &size)` devuelve un puntero const directamente a la partición mapeada en memoria, válido mientras la partición esté mapeada y ninguna llamada a `esp3d_resources_write_blob()` lo haya invalidado.

#### 4.5 Estrategia de alternativa

| Recurso | Alternativa cuando la partición no está disponible |
|----------|----------------------------------------|
| Imagen no presente en el directorio | `g_fallback_img_dsc` — marcador de posición L8 en escala de grises de la resolución de compilación |
| Fuente no presente en el directorio | `lv_font_montserrat_14` (integrada en LVGL) |
| Blob de paleta de temas ausente | Valores predeterminados de `THEME_PALETTES[]` compilados en FLASH (400 bytes en `.rodata`) |
| Partición ausente o de variante incorrecta | Todas las imágenes/fuentes permanecen en la alternativa; el sistema sigue siendo funcional |

#### 4.6 Mecanismo de parche SD

Pueden aplicarse anulaciónes individuales de recursos sin necesidad de una nueva grabación completa del firmware, mediante archivos colocados en `/esp3dres/` en la tarjeta SD:

```mermaid
sequenceDiagram
    participant UPD  as Servicio de actualización
    participant PATCH as esp3d_resources_patch_sd()
    participant SD   as /esp3dres/
    participant PART as partición ui_resources

    UPD->>PATCH: llamada a ESP3DUpdateType::resource_patches
    PATCH->>SD: opendir /esp3dres
    loop cada *.bin (imagen) o *.fnt (fuente)
        PATCH->>SD: fread PatchImageHeader / PatchFontHeader
        PATCH->>PART: volver a leer el directorio de la partición
        PATCH->>PART: validar id / dimensiones / tamaño del slot
        PATCH->>PART: sector R-M-E-W mediante patch_write_to_partition()
        PATCH->>SD: renombrar a *.ok (éxito) o *.bad (fallo)
    end
    PATCH-->>UPD: devolver el número aplicado
```

- Parche de imagen `*.bin`: debe coincidir con `cf`, `w`, `h`, `stride` y `data_size` de la entrada de directorio existente.
- Parche de fuente `*.fnt`: el blob debe caber dentro de `slot_size` (los slots con relleno permiten reemplazos más pequeños). El campo `data_size` del directorio se actualiza de forma atómica mediante una escritura de sector separada después de escribir los datos.
- Un corte de alimentación entre la escritura de los datos y el renombrado deja el archivo sin renombrar; el parche se vuelve a aplicar de forma segura en el siguiente arranque.

Consulte [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) para conocer el flujo de trabajo completo de actualización de la tarjeta SD.

---

### 5. Sistema de instantáneas — `esp3d_snapshot.h`

Cuando `ESP3D_SNAPSHOT_FEATURE` está habilitado, `snapshot_state_t` realiza un seguimiento de una captura de pantalla en vivo a lo largo de varios callbacks de flush del BSP:

| Campo | Tipo | Propósito |
|-------|------|---------|
| `file` | `FILE*` | Archivo de salida abierto que recibe las filas de píxeles sin procesar |
| `error` | `volatile bool` | Indicador de error establecido desde el callback de flush en caso de fallo de escritura |
| `expected_pixels` | `uint32_t` | Total de píxeles del fotograma para detectar la finalización |
| `captured_pixels` | `volatile uint32_t` | Contador incrementado en cada llamada a flush |
| `mutex` | `SemaphoreHandle_t` | Serializa el acceso concurrente a la estructura de estado |
| `initialized` | `volatile bool` | Protege el hook de flush frente al acceso a un estado no inicializado |
| `ongoing` | `volatile bool` | Indicador de captura activa; protege la ruta del hook de flush del BSP |

La instancia global `g_snapshot` se declara en `esp3d_snapshot.h` y la utilizan tanto el callback de flush del BSP como `esp3d_snapshot_deinit()` en `main/core/esp3d_lvgl.cpp`.

---

### 6. Mapa de IDs de traducción — `esp3d_translations_id_map.h`

Proporciona una búsqueda bidireccional entre los IDs numéricos de archivo que se utilizan en los paquetes binarios `.lng` y el enum `ESP3DLabel` fuertemente tipado que se emplea en todo el código fuente de la interfaz.

```cpp
// Flash-stored lookup table (X-macro generated from .inc definition files)
static const ESP3DTranslationIdEntry ESP3DTranslationIdMap[];

// Bidirectional API (inline, linear scan):
ESP3DLabel label = getLabelFromFileId(file_id);            // .lng numeric ID → enum
uint16_t   id    = getFileIdFromLabel(ESP3DLabel::btn_ok); // enum → .lng numeric ID
```

La tabla se almacena en `.rodata` (flash) para evitar la presión sobre la DRAM. Un ID de archivo desconocido devuelve `ESP3DLabel::unknown_index`; una etiqueta desconocida devuelve `UINT16_MAX`.

Consulte [translations.md](translations.md) para conocer el formato binario `.lng` completo y el pipeline de `ESP3DTranslationService`.

---

## Diagramas de flujo de datos

### Flujo de inicialización completo

```mermaid
flowchart TD
    MAIN["main.cpp\napp_main"]
    XUI["esp3dXui.begin()"]
    TASK["tft_ui_task\n(fijado al núcleo 1)"]
    CA["create_application()"]
    UM_INIT["ui_manager.initialize()"]
    RES_INIT["esp3d_resources_init()"]
    MMAP["spi_flash_mmap\npartición ui_resources"]
    IMG["Resolver imágenes\n→ lv_image_dsc_t[]"]
    FONT["Cargar fuentes\n→ Esp3dFontShadow + lv_font_t"]
    BLOB["Conservar el directorio de fuentes\npara get_blob()"]
    THEME_N["loadThemeNames()"]
    VALS["esp3dXValues.initialize()"]
    TRANS["esp3dTranslationService.begin()"]
    SETT["loadStateFromSettings()\nNVS → orientación/tema/idioma/bloqueos"]
    APPLY["applyTheme()\nblob de la partición o alternativa → ThemeTokens"]
    STYLES["initializeStyles()\nThemeTokens → ~40 lv_style_t"]
    SPLASH["Pantalla de inicio\nlv_timer_handler() primer fotograma"]
    SEM["notifyFirstFrameRendered()"]

    MAIN --> XUI --> TASK
    TASK --> CA --> UM_INIT
    UM_INIT --> RES_INIT --> MMAP --> IMG & FONT & BLOB
    UM_INIT --> THEME_N
    UM_INIT --> VALS
    UM_INIT --> TRANS
    UM_INIT --> SETT --> APPLY --> STYLES
    CA --> SPLASH --> SEM
```

### Flujo de cambio de tema

```mermaid
sequenceDiagram
    participant SCR as Pantalla de ajustes
    participant UM  as UIManager
    participant NVS as NVS
    participant PAR_X as partición ui_resources
    participant LV  as LVGL

    SCR->>UM: setTheme(Theme::Theme_2)
    UM->>NVS: writeByte(esp3d_theme_color, 2)
    UM->>UM: applyTheme()
    UM->>PAR_X: esp3d_resources_get_blob(THEME_PALETTE_IDS[2])
    alt Blob presente
        PAR_X-->>UM: ThemeTokens (104 B) + nombre opcional
    else Partición ausente o sin blob
        UM->>UM: usar THEME_PALETTES[2] como respaldo compilado
    end
    UM->>UM: registrar comprobaciones básicas del contraste (luminancia BT.601)
    UM->>UM: resetStyles() - lv_style_reset ~40 estilos
    UM->>UM: initializeStyles() - lv_style_init a partir de los nuevos tokens
    UM->>LV: lv_obj_invalidate(active_screen)
```

### Flujo de parche SD de recursos

```mermaid
flowchart LR
    SD["/esp3dres/icon_home.bin\nPatchImageHeader + píxeles"] --> PATCH
    PATCH["esp3d_resources_patch_sd()"] --> VALID{"Validar\nid / dims / slot_size"}
    VALID -- OK --> RMEW["sector R-M-E-W\nen la partición"]
    RMEW --> REN_OK["renombrar → icon_home.ok"]
    VALID -- Fallo --> REN_BAD["renombrar → icon_home.bad"]
```

---

## Integración con otros módulos

| Módulo | Relación |
|--------|-------------|
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) | `UIManager` lee/escribe NVS mediante `esp3dXsettings`; notifica a `ESP3DValues` en un cambio de orientación; utiliza las macros de `esp3d_log` en todo el código |
| [Hardware_Peripheral_Drivers.md](Hardware_Peripheral_Drivers.md) | `ESP3DXUi` inicia el `RenderingClient`; el BSP `lvgl_flush_cb` / `increase_lvgl_tick` los proporciona el `board_init.c` de cada placa |
| [values.md](values.md) | `esp3dXValues.handle()` se llama dentro del bucle de tick de LVGL para propagar los cambios de valores observables a los widgets de la interfaz sin sondeo |
| [translations.md](translations.md) | `UIManager::setLanguage()` reinicia `ESP3DTranslationService`; `ESP3DTranslationIdMap` mapea los IDs numéricos de los paquetes `.lng` a los valores del enum `ESP3DLabel` utilizados en todo el código de la interfaz |

---

## Restricciones críticas

| Regla | Justificación |
|------|-----------|
| Todas las llamadas a `lv_obj_*` / `lv_style_*` deben estar dentro de `_lock_acquire` / `_lock_release` o dentro de los callbacks de eventos/temporizadores de LVGL | LVGL es estrictamente monohilo en el Core 1 |
| Nunca destruya objetos de LVGL dentro de un callback de evento | Utilice temporizadores de limpieza con `lv_timer_create()` — consulte [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| `initializeStyles()` / `resetStyles()` solo desde la tarea de LVGL o antes de que esta se inicie | Las API `lv_style_*` no son seguras para hilos |
| Nunca llame a `lv_obj_remove_style_all()` en widgets con estilo aplicado mediante `apply*Style()` | Los estilos son objetos compartidos; eliminarlos todos los retira del pool compartido, lo que afecta a todos los demás widgets que usan el mismo estilo |
| `esp3d_resources_init()` es idempotente — es seguro llamarlo varias veces | Protegido por la comprobación `g_img_base != nullptr` |
| Después de `esp3d_resources_write_blob()`, la vista mmap queda obsoleta | El servicio de actualización debe reiniciarse inmediatamente después de una escritura correcta |
| Todas las llamadas a `calloc`/`malloc` en las rutas de actualización de recursos y temas deben comprobarse | El sistema funciona con un heap limitado (hasta 10 KB libres en modo BT); cualquier fallo de asignación debe registrarse con el total libre y el bloque más grande |
| `LV_FONT_FMT_TXT_LARGE == 0` debe cumplirse | Es necesario para el diseño binario del blob de fuentes que asume `load_font()`; se valida en tiempo de compilación mediante `static_assert` |

---

## Documentación relacionada

| Documento | Contenido |
|----------|---------|
| [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Tipos base de pantalla, herencia y patrones de registro de `GenericScreen` / `CircularMenuScreen` / `ListMenuScreen` |
| [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Patrones de transición de pantalla segura basados en temporizadores; idiom de temporizador de limpieza para la destrucción segura de objetos |
| [`docs/ui_resources/development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) | Formato binario de la partición `ui_resources` (mapa de bytes), API completa de `esp3d_resources.h`, `generate_resources.py`, mecanismos de actualización mediante tarjeta SD |
| [`docs/ui_resources/theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Referencia autorizada de 26 tokens; valores RGBA por tema; convenciones de diseño |
| [`docs/ui_resources/ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Arquitectura de `ThemeStyles`; catálogo completo de `apply*`; inventario de estilos por pantalla y lista de comprobación de revisión visual |
| [`docs/guides/ui_resources_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md) | Cómo añadir/modificar iconos y fuentes; regenerar `ui_resources.bin`; actualización mediante tarjeta SD y flujo de trabajo sin PC |
| [`docs/guides/esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macros `esp3d_log` / `esp3d_log_d` y registro de hooks utilizado por `esp3d_system_message_hook_log_errors()` |
| [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Orientaciones sobre la fragmentación del heap; por qué `largest_free_block` importa más que el total de heap libre |


## Documentos de diseño (repositorio)

- [Lvgl refresh optimization guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/Lvgl%20refresh%20optimization%20guide.md)
- [ui_resources_customization](https://github.com/luc-github/ESP3D-X/blob/main/docs/user%20documentation/ui_resources_customization.md)
