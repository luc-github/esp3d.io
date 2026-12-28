---
title: "settings_settings_screen"
---

# settings_settings_screen

## Introducción

`settings_settings_screen` es la **pantalla de configuración de más alto nivel del mando CNC**.
Presenta un menú circular (radial) donde cada sección (porción circular) corresponde a un aspecto
configurable del mando: desde opciones cosméticas (tema, idioma, retroiluminación) hasta el cableado
de transporte (velocidad de transmisión serie, búsqueda de dispositivos Bluetooth, búsqueda de
servidores WiFi) y acciones destructivas (restablecimiento de fábrica, reinicio de fábrica).

**Archivo fuente:** `main/display/cnc/screens/settings_screen.cpp`

La pantalla se construye sobre [`CircularMenuScreen`](screen_base_infrastructure.md) y, por
tanto, hereda la navegación radial estándar, el desmontaje en dos fases y la infraestructura de
codificador/arrastre táctil. También aloja dos componentes superpuestos, `ConnectionStatusComponent`
y `FirmwareStatusComponent`, de forma coherente con las demás pantallas de trabajo de CNC.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph cnc_shared["cnc_shared (Marco de UI y pantallas)"]
        SS["settingsScreen::create()\nmain/display/cnc/screens/settings_screen.cpp"]
        CMS["CircularMenuScreen\n(clase base)"]
        GS["GenericScreen\n(clase base)"]
        CSC["ConnectionStatusComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph child_screens["Pantallas hijas"]
        LANG["languages_screen"]
        SLS["settings_list_screen"]
        BR["baudrate_screen"]
        WS["wifi_scan_screen"]
        BT["scan_bt_screen"]
        SRV["server_scan_screen"]
        OPS["output_selection_screen"]
        MB["message_box_screen"]
    end

    subgraph parent["Pantalla padre"]
        MAIN["main_screen"]
    end

    subgraph settings_nvm["Almacenamiento persistente"]
        NVS["ESP3DSettings (NVS)\nesp3d_output_client\nesp3d_brightness_level\nesp3d_hide_lock\nesp3d_orientation\nesp3d_theme"]
    end

    MAIN -->|"navega a"| SS
    SS --> CMS --> GS
    SS -->|"se superpone"| CSC
    SS -->|"se superpone"| FSC
    SS -->|"Sección Idioma"| LANG
    SS -->|"Sección Editor de ajustes"| SLS
    SS -->|"Configuración de salida serie/uart"| BR
    SS -->|"Configuración de salida wifi/ws"| WS
    SS -->|"Configuración de salida BT"| BT
    SS -->|"Sección Escaneo de servidor"| SRV
    SS -->|"Sección Selección de salida"| OPS
    SS -->|"confirmación"| MB
    SS -->|"lectura/escritura"| NVS
```

---

## Mapa de secciones

El menú circular se compone de secciones que se incluyen o se excluyen en **tiempo de compilación**
mediante marcas del preprocesador. Las secciones reciben IDs secuenciales (la enumeración
`SettingsSections`) a partir de 0; el total es `ESP3D_TOTAL_SECTIONS`.

| Enum de sección | ID predeterminado | Guarda de compilación | Clave de etiqueta | Comportamiento |
|---|---|---|---|---|
| `ESP3D_SECTION_LOCK_UI` | 0 | siempre | `show_lock_ui` / `hide_lock_ui` | Alterna la visibilidad del bloqueo de la interfaz (se guarda en NVS, el icono se actualiza en el lugar) |
| `ESP3D_SECTION_SOUND` | 1 | `ESP3D_BUZZER_FEATURE` | `enable_sound` / `disable_sound` | Activa o desactiva el sonido (se guarda, `esp3d_sound.enable()`, ver [buzzer.md](buzzer.md)) |
| `ESP3D_SECTION_ROTATION` | 2 | `ESP3D_DYNAMIC_ROTATION_FEATURE` | `orientation` | Entra en el modo de edición de rotación; el codificador recorre 0→90→180→270 grados |
| `ESP3D_SECTION_BACKLIGHT` | 3 | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | crudo `"N%"` | Entra en el modo de edición de la retroiluminación; el codificador avanza en pasos de ±5% (0–100%) |
| `ESP3D_SECTION_LANGUAGE` | +0 | siempre | `ui_language` | Navega a `languages_screen` |
| `ESP3D_SECTION_THEME` | +1 | siempre | `theme` + nombre del tema | Entra en el modo de edición de selección de tema; vista previa en vivo en cada paso del codificador |
| `ESP3D_SECTION_RESET_SETTINGS` | +2 | siempre | `reset_settings` | Diálogo de confirmación y después `esp3dXsettings.reset()` + `esp_restart()` |
| `ESP3D_SECTION_FACTORY_REBOOT` | +3 | `ESP3D_FACTORY_FEATURE && ESP3D_SHOW_MENU_FACTORY` | `factory_reboot` | Diálogo de confirmación y después `esp3dCommands.rebootToFactory()` + `esp_restart()` |
| `ESP3D_SECTION_SETTINGS_EDITOR` | +n | siempre | `settings_editor` | Navega a `settings_list_screen` |
| `ESP3D_SECTION_OUTPUT_SELECTION` | +n+1 | `ESP3D_BT_SERIAL_FEATURE or ESP3D_BT_BLE_FEATURE or ESP3D_WIFI_FEATURE or ESP3D_UART_EXT_FEATURE` | dinámico | Navega a `output_selection_screen` |
| `ESP3D_SECTION_OUTPUT_CONFIGURATION` | +n+2 | siempre | dinámico según el tipo de cliente | Navega a `baudrate_screen`, `wifi_scan_screen` o `scan_bt_screen` según el cliente de salida **en ejecución** |
| `ESP3D_SECTION_SERVER_SCAN` | +n+3 | `ESP3D_IP_CNC_CLIENT_FEATURE` | `server_scan` | Navega a `server_scan_screen`; oculta salvo que la salida activa sea `socket_client` o `websocket_client` |

### Enrutamiento dinámico de la configuración de salida

El destino de navegación de la sección `ESP3D_SECTION_OUTPUT_CONFIGURATION` se resuelve en tiempo de
ejecución a partir del cliente de salida **en ejecución** (`esp3dCommands.getOutputClient()`), y lo
mismo ocurre con la sección que se muestra en `create()` (a14). El valor de NVS
(`esp3d_output_client`) es el modo para el próximo arranque: tras «seleccionar WiFi + rechazar el
reinicio» el dispositivo sigue en serie, y mostrar WiFi (botones de búsqueda…) ofrecía acciones que
solo podían fallar con «modo no válido» hasta que se produjera el reinicio. Ver
[settings_selection_screens.md](settings_selection_screens.md) para la pantalla de selección de
salida.

| `ESP3DClientType` | Pantalla de destino |
|---|---|
| `serial` | `baudrate_screen` |
| `uart_ext` (si `ESP3D_UART_EXT_FEATURE`) | `baudrate_screen` |
| `socket_client` (si `ESP3D_IP_CNC_CLIENT_FEATURE`) | `wifi_scan_screen` |
| `websocket_client` (si `ESP3D_WS_CLIENT_SERVICE_FEATURE`) | `wifi_scan_screen` |
| `bt_serial` / `bt_ble` (si `ESP3D_BT_*_FEATURE`) | `scan_bt_screen` |

---

## Modos del codificador

El codificador puede **reutilizarse** para pasar de la navegación por el menú a la edición de
valores en tres secciones. El modo activo se controla dentro de
`CircularMenuComponent::encoderEnabledFor()` y se consulta desde `onEncoderEvent`.

| Constante de modo | Valor | Activo cuando | Efecto de la dirección del codificador |
|---|---|---|---|
| `ESP3D_MENU_SELECTION` | base | predeterminado | Navega a la sección adyacente |
| `ESP3D_ENCODER_ROTATION` | `ESP3D_MENU_SELECTION + 1` | Sección de rotación activada | Recorre la orientación 0/900/1800/2700 (décimas de grado), con retorno al inicio |
| `ESP3D_ENCODER_BACKLIGHT` | `ESP3D_MENU_SELECTION + 2` | Sección de retroiluminación activada | Ajusta el brillo ±5% (limitado a 0–100%) |
| `ESP3D_ENCODER_THEME` | `ESP3D_MENU_SELECTION + 3` | Sección de tema activada | Pasa al tema siguiente/anterior con vista previa en vivo |

La **sección entra en el modo de edición** con el primer toque y **sale y guarda con el segundo
toque**; el botón Atrás cancela y restaura el valor anterior almacenado en caché. Los colores del
arco y del icono de la sección cambian a `ESP3D_ACCENT_ACTIVE_COLOR` mientras está activa para
ofrecer una respuesta visual.

```mermaid
stateDiagram-v2
    direction LR
    [*] --> SelectionMode : create()
    SelectionMode --> RotationEdit : Pulse la sección Rotation (1.ª)
    SelectionMode --> BacklightEdit : Pulse la sección Backlight (1.ª)
    SelectionMode --> ThemeEdit : Pulse la sección Theme (1.ª)
    RotationEdit --> SelectionMode : Pulse la sección Rotation (2.ª) - aplicar
    RotationEdit --> SelectionMode : Pulsación de Back - cancelar y restaurar cached_orientation_
    BacklightEdit --> SelectionMode : Pulse la sección Backlight (2.ª) - guardar en NVS
    BacklightEdit --> SelectionMode : Pulsación de Back - cancelar y restaurar cached_backlight_level_
    ThemeEdit --> SelectionMode : Pulse la sección Theme (2.ª) - guardar en NVS
    ThemeEdit --> SelectionMode : Pulsación de Back - cancelar y restaurar cached_theme_
```

---

## Botones virtuales

Hay tres botones virtuales definidos en la parte inferior de la pantalla:

| Ranura del botón | Icono (modo de selección) | Icono (modo de edición, solo táctil) | Comportamiento al pulsar | Comportamiento al soltar |
|---|---|---|---|---|
| Botón 0 (OK) | icono de confirmación | icono de confirmación | `simulate_click(current_section)` en el menú circular | `releaseSection(current_section)` |
| Botón 1 (rotar horario) | oculto | `arrow_up_b` | Emite un paso de codificador `+1` mediante `emitEncoderStep(1)` | Ninguna acción |
| Botón 2 (Atrás / rotar antihorario) | `back_b` | `arrow_down_b` | Modo de selección: pitido. Edición con codificador de hardware: no-op. Edición solo táctil: emite un paso de codificador `-1` | Modo de selección: navega a `main_screen`. Edición con codificador de hardware: cancela y restaura el valor en caché |

`ShowEncoderControls(bool state)` se llama después de cada pulsación/suelta de sección para
mostrar u ocultar el botón 1 e intercambiar el icono del botón 2 entre `back_b` y `arrow_down_b`,
manteniendo la tira de botones coherente con el modo de codificador actual. Esta función es un
no-op en las compilaciones con codificador de hardware (`ESP3D_HARDWARE_ENCODER_FEATURE`).

---

## Referencia de funciones

### `create()`

Punto de entrada llamado por el router de pantallas cuando se solicita `ESP3DScreenType::settings`.

1. Restablece todas las banderas estáticas de protección de transición mediante `ESP3D_TRANSITION_RESET`.
2. Lanza `std::runtime_error` si ya existe una instancia (indica un error en la gestión de pantallas).
3. Construye el array estático `settings_menu_sections[]` (filtrado en tiempo de compilación
   mediante indicadores de funcionalidad).
4. Crea un `CircularMenuScreen` con `std::nothrow`; lo valida con `isValid()`.
5. Preinicializa el texto de la sección de tema antes de que `showMenu()` lo renderice (evita el
   parpadeo de una simple etiqueta "Tema" en el primer arranque, mientras el array estático de
   secciones sigue siendo `Translatable`).
6. Llama a `showMenu()` para renderizar el menú radial.
7. Registra la pantalla en `UIManager` y adjunta el manejador `LV_EVENT_DELETE`
   (`onScreenDestroy`) al objeto raíz de LVGL para una autolimpieza segura.
8. Llama a `onScreenCreated()` para aplicar a cada sección el estado inicial conocido en tiempo de
   ejecución.
9. En las compilaciones solo táctiles, oculta el botón 1 inicialmente (solo se muestra durante la
   edición de valores).
10. Crea las superposiciones `ConnectionStatusComponent` y `FirmwareStatusComponent` con
    `std::nothrow`; registra el fallo y lo omite elegantemente si la asignación falla.

### `onScreenDestroy(lv_event_t *e)`

Manejador de `LV_EVENT_DELETE` de LVGL registrado en el objeto raíz de la pantalla.

- Si `prepareForDestruction()` no se ha llamado ya (ruta de emergencia), lo llama ahora.
- Elimina `firmware_status_component` y `connection_status_component`.
- Llama a `ui_manager.unregisterScreen(ESP3DScreenType::settings)`.
- Elimina `settings_screen_obj_instance` y pone a null todos los punteros estáticos.

### `onMenuSectionPress(int32_t section_id)`

Llamado por `CircularMenuComponent` en cualquier evento de pulsación de una sección.

- Protege frente a un estado de pantalla no válido y frente a bloqueos de transición (`isActionAllowed`).
- Reproduce `ESP3D_SELECTION_BEEP`.

### `onMenuSectionRelease(int32_t section_id, uint32_t duration_ms)`

El dispatcher principal de acciones. Gestiona toda la lógica específica de cada sección al soltar.

| Sección | Acción realizada |
|---|---|
| `LOCK_UI` | Alterna `ui_manager.getHideLock()` y actualiza en el sitio el icono y la etiqueta de la sección |
| `SOUND` | Alterna `esp3d_sound.enable(!esp3d_sound.enabled(), true)` (se guarda en los ajustes) y actualiza en el sitio el icono y la etiqueta de la sección |
| `ROTATION` | Alterna el modo `ESP3D_ENCODER_ROTATION`; al salir aplica la orientación pendiente mediante `ui_manager.setOrientationFromAngle()` |
| `BACKLIGHT` | Alterna el modo `ESP3D_ENCODER_BACKLIGHT`; al salir escribe `esp3d_brightness_level` en NVS si ha cambiado |
| `LANGUAGE` | `navigateTo(ESP3DScreenType::languages)` |
| `THEME` | Alterna el modo `ESP3D_ENCODER_THEME`; al salir llama a `ui_manager.setTheme()` si ha cambiado. En una vista previa en vivo y cuando se aplica un tema, los componentes de estado de conexión y de estado del firmware reciben `updateThemeColor()` (a14), igual que los botones virtuales y el menú circular |
| `RESET_SETTINGS` | Abre `message_box_screen` de confirmación; al confirmar: `esp3dXsettings.reset()`, después el cuadro de información, un temporizador de 2 s y `esp_restart()` |
| `FACTORY_REBOOT` | Abre `message_box_screen` de confirmación; al confirmar: `esp3dCommands.rebootToFactory()`, después el cuadro de información, un temporizador de 2 s y `esp_restart()` |
| `SETTINGS_EDITOR` | `navigateTo(ESP3DScreenType::settings_list)` |
| `OUTPUT_SELECTION` | `navigateTo(ESP3DScreenType::output_selection)` |
| `OUTPUT_CONFIGURATION` | Utiliza el cliente de salida en ejecución (`getOutputClient()`); redirige a `baudrate`, `wifi_scan` o `scan_bt` |
| `SERVER_SCAN` | `navigateTo(ESP3DScreenType::server_scan)` |

Después de cada suelta se llama a `ShowEncoderControls` para sincronizar la visibilidad de los
botones con el nuevo modo de codificador.

### `onEncoderEvent(int32_t direction, int32_t step, int32_t total_steps)`

Reparte los pasos del codificador según el modo de codificador actual:

- **`ESP3D_ENCODER_ROTATION`**: Incrementa o decrementa `pending_orientation_` en 900
  (décimas de grado), con vuelta circular en el límite [0, 2700]. Llama a `setCenterTextRotation`
  para la vista previa en vivo.
- **`ESP3D_ENCODER_BACKLIGHT`**: Ajusta `pending_backlight_level_` en `direction * 5`, limitado
  a [0, 100]. Llama a `backlight_set()` y actualiza la etiqueta de texto sin formato de la sección.
- **`ESP3D_ENCODER_THEME`**: Llama a `ui_manager.nextTheme(false)` o `previousTheme(false)`,
  actualiza el texto de la sección de tema y fuerza un redibujado de los botones virtuales y del
  menú circular para una vista previa en vivo completa mediante `lv_obj_invalidate`.
- **`ESP3D_MENU_SELECTION`** (predeterminado): Ninguna acción aquí; la clase base gestiona la
  navegación entre secciones automáticamente.

### `onBackButtonPress(int32_t button_idx, void *user_data)`

- **Modo de selección**: reproduce `ESP3D_BACK_BEEP`.
- **Modo de edición, codificador HW**: no reproduce ningún pitido; la acción de cancelación se
  activa al soltar.
- **Modo de edición, solo táctil**: emite un paso de codificador `-1` mediante
  `VirtualButtonsComponent::emitEncoderStep(-1)` (el botón 2 también sirve como rotación en
  sentido antihorario).

### `onBackButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

- **Solo táctil, modo de edición**: no hace nada al soltar (la acción ya se ha ejecutado al
  presionar).
- **Codificador HW, modo de edición**: restablece el codificador a `ESP3D_MENU_SELECTION` y
  restaura los valores almacenados en caché:
  - **Rotación**: restaura `cached_orientation_` mediante `updateOrientation` +
    `setCenterTextRotation`.
  - **Retroiluminación**: restaura `cached_backlight_level_` mediante `backlight_set()` y
    actualiza la etiqueta.
  - **Tema**: restaura `cached_theme_` mediante `ui_manager.setTheme(cached_theme_, false)` y
    fuerza la actualización del color del tema en los botones virtuales y el menú circular.
- **Modo de selección**: llama a `navigateTo(RETURN_SCREEN)` (`ESP3DScreenType::main`).

### `onOKButtonPress(int32_t button_idx, void *user_data)`

Simula una pulsación de sección en `get_current_section()` mediante
`CircularMenuComponent::simulate_click`.

### `onOKButtonRelease(int32_t button_idx, uint32_t duration_ms, void *user_data)`

Libera la pulsación de sección simulada mediante `CircularMenuComponent::releaseSection`.

### `onRotatePress(int32_t button_idx, void *user_data)`

Solo en compilaciones solo táctiles (`!ESP3D_HARDWARE_ENCODER_FEATURE`).

Emite un paso de codificador `+1` mediante `VirtualButtonsComponent::emitEncoderStep(1)`. El
botón 1 actúa como sustituto del codificador en sentido horario cuando está en modo de edición de
valores.

### `cleanup_timer_cb(lv_timer_t *timer)`

Primera etapa del desmontaje en dos fases. Llama a `prepareForDestruction()` en la pantalla y en
todos los componentes superpuestos, inicia la animación de carga de LVGL hacia la pantalla de
destino y después activa `transition_timer_cb` con `ESP3D_TRANSITION_SCREEN_DELAY_MS`.

### `transition_timer_cb(lv_timer_t *timer)`

Segunda etapa del desmontaje. Se activa cuando finaliza la animación de LVGL. Llama a
`createScreen(next_screen_target)` para instanciar la pantalla de destino y limpia
`transition_in_progress_`.

---

## Ciclo de vida y desmontaje

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant UIManager
    participant LVGL

    User->>SS: Toque el botón Atrás (modo de selección)
    SS->>SS: navigateTo(main)
    SS->>SS: prepareForDestruction() - guarda establecida en la pantalla y las superposiciones
    SS->>LVGL: lv_timer_create(cleanup_timer_cb, 1 tick)

    LVGL->>SS: cleanup_timer_cb se activa
    SS->>LVGL: lv_screen_load_anim(main_screen, ...)
    SS->>LVGL: lv_timer_create(transition_timer_cb, delay)

    LVGL->>SS: transition_timer_cb se activa
    SS->>UIManager: createScreen(main)

    LVGL->>SS: LV_EVENT_DELETE en el objeto de pantalla antiguo
    SS->>SS: onScreenDestroy() - elimina las superposiciones, cancela el registro, elimina la instancia
```

La marca `is_prepared_for_destruction_` es un seguro unidireccional. Una vez activada, todos los
callbacks de pulsación de sección, de codificador y de botón retornan antes de tiempo sin tocar
los objetos de LVGL. La marca `cleanup_executed_` evita que `prepareForDestruction()` se ejecute
dos veces cuando llegan tanto una navegación explícita como el evento de eliminación de LVGL.

---

## Flujo de datos: modo de edición de valores (ejemplo de retroiluminación)

```mermaid
sequenceDiagram
    participant User
    participant SS as settingsScreen
    participant CM as CircularMenuComponent
    participant HW as backlight_set()
    participant NVS as esp3dXsettings

    User->>SS: toque la sección de Retroiluminación (primer toque, entrar en el modo de edición)
    SS->>CM: enableEncoderFor(ESP3D_ENCODER_BACKLIGHT)
    SS->>CM: update_section_color(ESP3D_ACCENT_ACTIVE_COLOR)
    SS->>SS: la caché y el valor pendiente se ajustan al nivel actual

    User->>SS: gire el codificador en sentido horario
    SS->>SS: pending_backlight_level_ += 5
    SS->>HW: backlight_set(pending_)
    SS->>CM: updateSectionRawText("75%")

    User->>SS: toque la sección de Retroiluminación (segundo toque, confirmar)
    SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    SS->>CM: update_section_color(ESP3D_MENU_ICON_COLOR)
    SS->>NVS: writeByte(esp3d_brightness_level, pending_)

    alt El usuario pulsa Atrás en lugar de confirmar
        User->>SS: Liberación del botón Atrás (codificador HW)
        SS->>HW: backlight_set(cached_backlight_level_)
        SS->>CM: updateSectionRawText("50%")
        SS->>CM: enableEncoderFor(ESP3D_MENU_SELECTION)
    end
```

---

## Flujo de confirmación de restablecimiento / reinicio de fábrica

Ambas acciones destructivas utilizan un patrón de cuadro de mensaje en dos pasos para evitar su
ejecución accidental:

```mermaid
flowchart TD
    A["El usuario toca Restablecer ajustes\no Reinicio de fábrica"] --> B["messageBoxScreen::show_confirmation()"]
    B --> C{Elección del usuario}
    C -- "Cancelar" --> D["Volver a settings_screen\nsin cambio de estado"]
    C -- "Confirmar" --> E["Ejecutar acción\nreset() o rebootToFactory()"]
    E --> F["Temporizador de 200 ms\ndejar que se cierre el cuadro de confirmación"]
    F --> G["messageBoxScreen::show_information()\nLa placa se reiniciará..."]
    G --> H["Temporizador de 2000 ms\nel usuario lee el mensaje"]
    H --> I["esp_restart()"]
```

`prepareForDestruction` se pasa a `show_confirmation` para que la pantalla de ajustes se destruya
de forma segura antes de que el cuadro de mensaje se dibuje sobre ella.

---

## Estado inicial de las secciones (`onScreenCreated`)

Después de que se renderiza el menú radial, `onScreenCreated()` aplica las sustituciones que solo
se conocen en tiempo de ejecución y que no se pueden codificar en la matriz estática
`settings_menu_sections[]`:

| Sección | Inicialización |
|---|---|
| `LOCK_UI` | Icono y etiqueta ajustados para coincidir con `ui_manager.getHideLock()` |
| `SOUND` | Icono y etiqueta ajustados para coincidir con `esp3d_sound.enabled()` |
| `BACKLIGHT` | Etiqueta de texto sin formato definida en `"N%"` a partir de `backlight_get_current()` |
| `THEME` | Color del arco definido en `ESP3D_ACCENT_SELECT_COLOR`; etiqueta actualizada con el nombre del tema actual mediante `getCurrentThemeName()` |
| `OUTPUT_SELECTION` | Icono y etiqueta ajustados para coincidir con el actual `esp3d_output_client` |
| `OUTPUT_CONFIGURATION` | Icono y etiqueta ajustados para coincidir con el actual `esp3d_output_client` |
| `SERVER_SCAN` | Oculta (`UIItemType::Hidden`) para todos los clientes excepto `socket_client` / `websocket_client` |

---

## Componentes superpuestos

Ambos componentes superpuestos se crean con `std::nothrow`. Si la asignación de memoria falla, la
pantalla sigue siendo totalmente funcional, pero sin ese indicador superpuesto.

### `ConnectionStatusComponent`

Muestra el estado de conexión en vivo (transporte + servidor) como un icono pequeño en la esquina
superior. Al pulsarlo navega a `connection_status_screen` con
`return_screen = ESP3DScreenType::settings`. Consulte
[`grbl_module_connection_status.md`](grbl_module_connection_status.md) para obtener la referencia
detallada de la interfaz; la pantalla de ajustes utiliza el mismo componente que otras pantallas
de CNC.

### `FirmwareStatusComponent`

Muestra el icono del estado del firmware en vivo. Al pulsarlo navega a `firmware_status_screen` y
vuelve a `settings_screen` al pulsar Atrás.

Ambas superposiciones pasan `prepareForDestruction` como su gancho
`prepare_parent_screen_destruction` para que, al salir de la pantalla de ajustes mediante una
pulsación en una superposición, la pantalla de ajustes se destruya correctamente antes de que se
abra la pantalla de destino de la superposición.

---

## Variables de estado estáticas

| Variable | Tipo | Propósito |
|---|---|---|
| `settings_screen_obj_instance` | `CircularMenuScreen *` | Puntero de la única instancia; nulo entre navegaciones |
| `connection_status_component` | `ConnectionStatusComponent *` | Instancia de la superposición de conexión |
| `firmware_status_component` | `FirmwareStatusComponent *` | Instancia de la superposición de firmware |
| `transition_timer` | `lv_timer_t *` | Identificador del temporizador de destrucción en segunda fase |
| `cleanup_timer` | `lv_timer_t *` | Identificador del temporizador de destrucción en primera fase |
| `is_prepared_for_destruction_` | `bool` | Seguro unidireccional activado por `prepareForDestruction()` |
| `cleanup_executed_` | `bool` | Evita la ejecución doble de la limpieza |
| `next_screen_target` | `ESP3DScreenType` | Pantalla de destino almacenada antes de que comience la transición |
| `cached_orientation_` | `int32_t` | Orientación en el momento en que se entró en el modo de edición de rotación |
| `pending_orientation_` | `int32_t` | Valor de orientación de trabajo durante la edición de rotación |
| `cached_backlight_level_` | `int` | Brillo en el momento en que se entró en el modo de edición de retroiluminación |
| `pending_backlight_level_` | `int` | Valor de brillo de trabajo durante la edición de retroiluminación |
| `cached_theme_` | `Theme` | Tema en el momento en que se entró en el modo de edición de tema |

---

## Jerarquía de objetos de LVGL

```mermaid
graph TD
    SCR["lv_screen raíz\nregistrado con UIManager\nLV_EVENT_DELETE activa onScreenDestroy"]
    CON["container_\nhijo rotable de pantalla completa"]
    CIR["CircularMenuComponent\nsecciones radiales y disco central"]
    VBT["VirtualButtonsComponent\ntira de 3 botones en la parte inferior"]
    CSC["ConnectionStatusComponent\nsuperposición superior derecha"]
    FSC["FirmwareStatusComponent\nsuperposición superior izquierda"]

    SCR --> CON
    CON --> CIR
    CON --> VBT
    CON --> CSC
    CON --> FSC
```

---

## Mapa de navegación

```mermaid
flowchart LR
    MAIN["main_screen"] -->|"Sección de ajustes"| SS["settings_screen"]
    SS -->|"Sección de idioma"| LANG["languages_screen"]
    SS -->|"Sección Editor de ajustes"| SLS["settings_list_screen"]
    SS -->|"Configuración de salida serie o uart_ext"| BR["baudrate_screen"]
    SS -->|"Configuración de salida socket o websocket"| WS["wifi_scan_screen"]
    SS -->|"Configuración de salida bt_serial o bt_ble"| BT["scan_bt_screen"]
    SS -->|"Sección de exploración de servidores"| SRV["server_scan_screen"]
    SS -->|"Sección de selección de salida"| OPS["output_selection_screen"]
    SS -->|"Restablecer o confirmación de fábrica"| MB["message_box_screen"]
    SS -->|"Botón Atrás"| MAIN
    SS -->|"Toque en ConnectionStatus"| CSS["connection_status_screen"]
    SS -->|"Toque en FirmwareStatus"| FS["firmware_status_screen"]
```

---

## Dependencias

| Dependencia | Función |
|---|---|
| [`CircularMenuScreen`](screen_base_infrastructure.md) | Clase base — menú radial, orientación, botones virtuales, cierre en dos fases |
| [`ConnectionStatusComponent`](grbl_module_connection_status.md) | Superposición del estado de conexión en tiempo real; el mismo componente que las pantallas de jog/estado/sondeo |
| `FirmwareStatusComponent` (`cnc/components/firmware_status.h`) | Superposición del estado del firmware en tiempo real |
| [`messageBoxScreen`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Diálogos de confirmación e información para Restablecer ajustes y Reinicio de fábrica |
| `UIManager` (`esp3d_ui.h`) | Gestión de temas (`getTheme`, `setTheme`, `nextTheme`, `previousTheme`, `getCurrentThemeName`), orientación (`setOrientationFromAngle`, `getOrientationAngle`), estado de bloqueo de ocultación |
| `ESP3DSettings` / `esp3dXsettings` | Lectura/escritura NVS de `esp3d_output_client`, `esp3d_brightness_level` |
| `esp3d_sound` | Alternancia de sonido activado/desactivado y consulta del estado habilitado |
| `backlight_set` / `backlight_get_current` | Control del retroiluminado por hardware (requiere `ESP3D_BRIGHTNESS_CONTROL_FEATURE`) |
| `esp3dCommands.rebootToFactory()` | Cambio de partición OTA para el reinicio de fábrica (requiere `ESP3D_FACTORY_FEATURE`) |
| `ESP3DTranslationService` | Traducción de etiquetas en tiempo de ejecución para el texto de los mensajes de confirmación e información |
| LVGL | Todo el renderizado, los temporizadores y la entrega de eventos |

---

## Documentación relacionada

- [`screen_base_infrastructure.md`](screen_base_infrastructure.md) — `GenericScreen`, `CircularMenuScreen`, patrón de cierre en dos fases
- [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — mapa completo de conexión de pantallas y matriz de hardware
- [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — detalle del protocolo de transición basado en temporizadores
- [`settings_settings_list_screen.md`](settings_settings_list_screen.md) — pantalla hija para los ajustes avanzados del mando CNC (pasos de jog/velocidades de avance, parámetros de red, sondeo, etc.)
- [`grbl_module_connection_status.md`](grbl_module_connection_status.md) — referencia de la API de `ConnectionStatusComponent`
- [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — referencia de tokens de tema (`ESP3D_ACCENT_ACTIVE_COLOR`, `ESP3D_ACCENT_SELECT_COLOR`, etc.)
- [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — definiciones de tokens de color semánticos para el sistema de temas
