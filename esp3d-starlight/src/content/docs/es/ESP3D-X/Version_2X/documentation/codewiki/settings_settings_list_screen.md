---
title: "Pantalla de lista de ajustes"
---

# Pantalla de lista de ajustes

## Descripción general

La **Pantalla de lista de ajustes** (`settings_settings_list_screen`) es una pantalla de interfaz de lista desplazable que expone todos los ajustes del mando CNC configurables por el usuario. Es la segunda capa de la jerarquía de ajustes, a la que se llega seleccionando la sección **Editor de ajustes** desde la pantalla principal [Settings Screen](settings_settings_screen.md).

La pantalla se construye sobre [`ListMenuScreen`](ui_components.md) y presenta una lista plana y desplazable de entradas de ajustes heterogéneas. Cada entrada es uno de dos tipos de comportamiento:

| Tipo | Comportamiento |
|---|---|
| **Navegación** | Tocar/OK abre una pantalla secundaria (entrada, escaneo, confirmación) |
| **Conmutación** | Tocar/OK invierte en el sitio un valor booleano de NVS; la marca de verificación se actualiza de inmediato |

Todos los elementos, sus etiquetas y su habilitación/visibilidad se resuelven en **tiempo de ejecución** a partir del transporte activo, las opciones de compilación y los valores de NVS, lo que hace que la lista sea totalmente adaptativa a la variante de firmware y al modo de conexión actuales.

---

## Arquitectura

### Posición en la jerarquía de pantallas

```mermaid
graph TD
    MAIN["Pantalla principal<br/>(main_screen)"]
    SETTINGS["Pantalla de ajustes<br/>(settings_screen)<br/>CircularMenu"]
    LIST["Pantalla de lista de ajustes<br/>(settings_list_screen)<br/>← módulo actual →"]
    POLLING["Pantalla de sondeo"]
    TIMEOUT["Pantalla de tiempo de espera de la pantalla"]
    INPUT["Pantalla de entrada<br/>(texto / numérico / PIN / lista)"]
    MSG["Pantalla de cuadro de mensaje<br/>(confirmación / información)"]

    MAIN -->|"Sección Ajustes"| SETTINGS
    SETTINGS -->|"Sección Editor de ajustes"| LIST
    LIST -->|"Sondeo"| POLLING
    LIST -->|"Tiempo de espera de la pantalla"| TIMEOUT
    LIST -->|"Extensiones de archivo / SSID / Contraseña<br/>Dirección del servidor / Puerto / Ruta WS<br/>PIN de autenticación / Clave de acceso / Pasos / Velocidades de avance"| INPUT
    LIST -->|"Olvidar WiFi / Olvidar host BT"| MSG
    LIST -->|"Botón atrás"| SETTINGS

    style LIST fill:#2a4a7a,color:#fff,stroke:#5588cc
```

### Diagrama de relaciones entre componentes

```mermaid
classDiagram
    class settingsListScreen {
        +create()
        -initializeSettingItems()
        -displaySettingItem()
        -onSettingItemClick()
        -toggleSetting()
        -prepareForDestruction()
        -onScreenDestroy()
        -cleanup_timer_cb()
        -transition_timer_cb()
    }

    class ListMenuScreen {
        +ListMenuScreen(parent, host_screen, title, items, ...)
        +getListMenu() ListMenuComponent
        +prepareForDestruction()
        +isValid() bool
        +getScreen() lv_obj_t
        +rotateContainer(angle)
    }

    class SettingItem {
        +ESP3DLabel label
        +SettingType type
        +ESP3DSettingIndex setting_index
        +on_click() void
        +int8_t axis_index
    }

    class JogSettingAxisData {
        +char axis_letter
        +ESP3DSettingIndex steps_index
        +ESP3DSettingIndex feedrate_index
    }

    class UIManager {
        +registerScreen()
        +unregisterScreen()
        +getComponent()
        +getOrientationAngle()
        +applyLabelStyle()
        +tagListNodeStatusColor()
    }

    class ESP3DSettings {
        +readByte()
        +writeByte()
        +readString()
        +writeString()
        +readUint32()
        +writeUint32()
        +getSettingPtr()
    }

    class ESP3DValues {
        +get_value(axis_names)
    }

    class ESP3DTranslationService {
        +translate(ESP3DLabel)
        +translate(ESP3DLabel, char)
    }

    settingsListScreen --> ListMenuScreen : crea y posee
    settingsListScreen --> SettingItem : contiene un vector de
    settingsListScreen --> JogSettingAxisData : usa una matriz estática
    settingsListScreen --> UIManager : registra la pantalla
    settingsListScreen --> ESP3DSettings : lee/escribe NVS
    settingsListScreen --> ESP3DValues : lee axis_names
    settingsListScreen --> ESP3DTranslationService : traduce las etiquetas
    ListMenuScreen --> UIManager : con estilo mediante
```

---

## Estructuras de datos principales

### `SettingItem`

Describe una única fila de la lista de ajustes. Todas las filas se almacenan en un `std::vector<SettingItem>` construido una sola vez al crear la pantalla mediante `initializeSettingItems()`.

```cpp
struct SettingItem {
    ESP3DLabel        label;          // Translated display text key
    SettingType       type;           // Navigation | Toggle
    ESP3DSettingIndex setting_index;  // NVS key (toggles), or unknown_index for navigation
    void (*on_click)();               // Navigation handler; nullptr for pure toggles
    int8_t            axis_index;     // 0-5 for jog rows (X/Y/Z/A/B/C), -1 otherwise
};
```

### Enumeración `SettingType`

```cpp
enum class SettingType : uint8_t {
    Navigation = 0,   // Opens another screen
    Toggle     = 1    // Reads/writes a boolean NVS byte in place
};
```

### `JogSettingAxisData`

Una matriz estática en tiempo de compilación que asigna los índices de eje (0–5) a sus claves de ajuste en NVS. La utilizan `openJogStepsEditor()` y `openJogFeedrateEditor()`.

```cpp
// Static table — one entry per axis
static const JogSettingAxisData jog_axis_configs[] = {
    {'X', esp3d_x_jog_steps, esp3d_x_jog_feedrates},
    {'Y', esp3d_y_jog_steps, esp3d_y_jog_feedrates},
    {'Z', esp3d_z_jog_steps, esp3d_z_jog_feedrates},
    {'A', esp3d_a_jog_steps, esp3d_a_jog_feedrates},
    {'B', esp3d_b_jog_steps, esp3d_b_jog_feedrates},
    {'C', esp3d_c_jog_steps, esp3d_c_jog_feedrates},
};
```

Las letras de visualización de los ejes se resuelven en tiempo de ejecución mediante `ESP3DValuesIndex::axis_names` (para respetar el renombrado UVW de `$376` en grblHAL), y se recurre a la letra estática cuando la variable observable no está definida o está vacía para esa posición.

---

## Catálogo de elementos de ajuste

Todos los elementos se construyen en un único `std::vector` plano mediante `initializeSettingItems()` y se presentan en el orden descrito a continuación.

### 1 — Ajustes de navegación (abren una pantalla secundaria)

```mermaid
graph LR
    subgraph "Se muestra siempre"
        POLL[Intervalo de sondeo]
    end
    subgraph "Condicional de compilación / transporte"
        TO["Tiempo de espera de la pantalla<br/>BRIGHTNESS_CONTROL"]
        EXT["Extensiones de archivo<br/>no grblHAL"]
        AUTH["PIN BT / Clave BLE<br/>BT_SERIAL o BT_BLE"]
        FBT["Olvidar host BT<br/>BT_SERIAL o BT_BLE"]
        SSID["SSID WiFi<br/>WIFI_FEATURE"]
        PWD["Contraseña WiFi<br/>WIFI_FEATURE"]
        FW["Olvidar WiFi<br/>WIFI_FEATURE"]
        SA["Dirección del servidor<br/>IP_CNC_CLIENT"]
        SP["Puerto del servidor<br/>IP_CNC_CLIENT"]
        WS["Ruta WS<br/>WS_CLIENT_SERVICE"]
        WHEEL["Sensibilidad de la rueda<br/>HARDWARE_ENCODER"]
    end

    POLL --> POLLING_SCR[polling_screen]
    TO   --> TIMEOUT_SCR[screen_timeout_screen]
    EXT  --> INPUT_SCR["input_screen - texto"]
    AUTH --> INPUT_SCR
    FBT  --> MSG_SCR["message_box_screen - confirmación"]
    SSID --> INPUT_SCR
    PWD  --> INPUT_SCR
    FW   --> MSG_SCR
    SA   --> INPUT_SCR
    SP   --> INPUT_SCR
    WS   --> INPUT_SCR
    WHEEL --> RANGE_SCR["range_editor_screen - 0..100"]
```

**Sensibilidad de la rueda (a14, `ESP3D_HARDWARE_ENCODER_FEATURE`):** `onWheelSensitivityClick()` abre el [editor de rango](settings_selection_screens.md) en `esp3d_jog_wheel_sensitivity` (0–100, paso 1) y vuelve a `settings_list`. La descripción bajo el arco es Desactivado (0), Bajo (1–33), Medio (34–66) o Alto (67–100); `on_set` escribe el byte en NVS. La pantalla de desplazamiento lo lee al entrar: 0 = desplazamiento clásico con la rueda de mano, 1–100 = el avance sigue la velocidad de la rueda y se usa el paso siguiente por encima de un umbral de velocidad (ver [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

### 2 — Ajustes de alternancia (cambio booleano en el propio sitio)

| Etiqueta | Clave NVS | Condición |
|---|---|---|
| Macros | `esp3d_macros_enabled` | Se muestra siempre |
| Sonda | `esp3d_probe_enabled` | Se muestra siempre |
| Cambio de herramienta | `esp3d_change_tool_enabled` | Oculto en GRBL |
| Omitir la seguridad del foco | `esp3d_bypass_safety_focus` | Se muestra siempre |
| Mostrar todos los ejes | `esp3d_jog_show_all_axes` | Se muestra siempre, por encima de las filas de ejes de desplazamiento |
| Comandos en unidad de posición | `esp3d_jog_position_unit` | Alternancia, se muestra siempre, justo después de Mostrar todos los ejes |
| Modo MPG | `esp3d_mpg_enabled` | Solo grblHAL; oculto con transporte Telnet/WebSocket |
| Intercambiar RX/TX | `esp3d_swap_rx_tx` / `esp3d_uart_ext_swap_rxtx` | Solo con transporte serie o UART ext |

Al alternar un ajuste, `toggleSetting()` realiza de inmediato:
1. Lee el byte NVS actual.
2. Lo invierte y lo vuelve a escribir.
3. Aplica los efectos secundarios propios de cada elemento (ver la tabla más abajo).
4. Llama a `refresh_visible_items()` para redibujar las filas visibles (actualiza el símbolo ✓/✗ sin recargar toda la pantalla).

Efectos secundarios por ajuste:

| Ajuste | Efecto secundario |
|---|---|
| **Macros activadas** | `macroManager::loadFromFile()` |
| **Macros desactivadas** | `macroManager::clearAllMacros()` + `markClean()` |
| **Modo MPG** (grblHAL) | `esp3dGcodeHandler.requestMpgModeReload()`: lo aplica de inmediato la tarea del host, sin reinicio (desde 2026-12-03) |
| **Intercambiar RX/TX** | Llama en caliente a `serialClient.swap_rx_tx()` o `uartExtClient.swap_rx_tx()` |
| **Mostrar todos los ejes** | Reconstruye la lista (`initializeSettingItems()` + `updateItemList()`) en un temporizador de un disparo de 0 ms — las filas nunca se eliminan dentro de su propio callback de evento — y conserva la vista: la misma primera fila visible y la misma fila seleccionada (`move_to_index()` sobre la antigua última fila visible y después sobre la selección) |

### 3 — Ajustes de desplazamiento (navegación por eje hasta la entrada)

Seis ejes × dos parámetros = hasta 12 entradas de desplazamiento. **Mostrar todos los ejes** desactivado (predeterminado): solo se conservan las filas de los ejes detectados (`axis_count`, "3" antes de la conexión, limitado a 3..6); activado: los 6 ejes. Cada una abre una `input_screen` con un tipo de teclado especializado:

| Entrada | Tipo de teclado | Clave NVS |
|---|---|---|
| Pasos de `<Axis>` | `NumericListFloat` | `esp3d_<axis>_jog_steps` |
| Avances de `<Axis>` | `NumericListInt` | `esp3d_<axis>_jog_feedrates` |

**Secciones de unidad (a14):** para los ejes lineales (X, Y, Z) las listas contienen una sección por unidad (`mm;…;in;…`). El editor se abre con `unit_sections = true` y una tecla de alternancia mm/in en el teclado; se abre en la sección de la unidad de desplazamiento actual (`isMachineInInches()`: la unidad de informe cuando `esp3d_jog_position_unit` está activado y, si no, la unidad de trabajo G20/G21). Las etiquetas de unidad son `mm` / `in` para los pasos y `mm/min` / `in/min` para los avances. El título y las etiquetas se copian en búferes locales, porque `translate()` devuelve un búfer compartido. Los ejes rotatorios (A, B, C) están en grados, sin secciones. Ver [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md).

```mermaid
graph TD
    subgraph "Eje X (idx 0)"
        XS[Pasos de X] --> I1["input_screen - NumericListFloat"]
        XF[Avances de X] --> I2["input_screen - NumericListInt"]
    end
    subgraph "Y (idx 1) hasta C (idx 5)"
        DOT["(mismo patrón de dos entradas para cada eje)"]
    end
```

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant Caller as settings_screen
    participant SLS as settingsListScreen::create()
    participant LMS as ListMenuScreen
    participant UM as UIManager
    participant LVGL as LVGL

    Caller->>SLS: create()
    SLS->>SLS: initializeSettingItems() - construye el vector de SettingItem
    SLS->>LMS: new ListMenuScreen(type, title, items, display_cb, click_cb, buttons)
    LMS->>LVGL: lv_obj_create, lv_list_create, etc.
    SLS->>UM: registerScreen(settings_list, screen_obj, prepareForDestruction)
    SLS->>LVGL: lv_obj_add_event_cb(screen, onScreenDestroy, LV_EVENT_DELETE)
    SLS->>LMS: rotateContainer(orientation_angle)
    SLS->>LMS: move_to_index(last_selected_index)

    Note over SLS,LMS: La pantalla está activa: el usuario se desplaza e interactúa

    Caller->>SLS: Se pulsa el botón Atrás: onBackButtonRelease()
    SLS->>SLS: ESP3D_TRANSITION_START - establece next_screen_target = settings
    SLS->>LVGL: iniciar cleanup_timer
    LVGL-->>SLS: se activa cleanup_timer_cb - llama a prepareForDestruction()
    LVGL-->>SLS: se activa transition_timer_cb - llama a createScreen(settings)
    LVGL-->>SLS: se activa LV_EVENT_DELETE - onScreenDestroy()
    SLS->>UM: unregisterScreen(settings_list)
    SLS->>SLS: eliminar settings_list_screen_obj_instance
```

### Patrón de seguridad en la destrucción

La pantalla utiliza una protección de dos banderas para evitar una doble limpieza, independientemente de la ruta (navegación del usuario frente a eliminación iniciada por LVGL) que provoque la destrucción:

- `is_prepared_for_destruction_` — se establece una sola vez mediante `prepareForDestruction()`; las llamadas posteriores son operaciones nulas protegidas por `ESP3D_PREPARE_DESTRUCTION_GUARD`.
- `cleanup_executed_` — protección adicional de idempotencia dentro de la macro.

`onScreenDestroy()` (el callback de `LV_EVENT_DELETE`) llama a `prepareForDestruction()` por sí mismo si la ruta de transición normal aún no lo ha hecho, lo que garantiza que la destrucción iniciada por LVGL (por ejemplo, al cambiar de pantalla desde una pantalla principal) se realice siempre de forma limpia.

El índice seleccionado se persiste en la variable de ámbito de archivo `last_selected_index`, de modo que la lista vuelve a entrar en la misma fila cuando el usuario regresa desde una subpantalla.

---

## Diagramas de flujo de datos

### Interacción al alternar un ajuste

```mermaid
flowchart TD
    USER[El usuario toca la fila o pulsa OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Toggle| TOGGLE["toggleSetting(index, label)"]
    TOGGLE --> READ[readByte desde NVS]
    READ --> INVERT[new_value = !current]
    INVERT --> WRITE[writeByte en NVS]
    WRITE --> SPECIAL{¿Se necesita efecto lateral\nespecial?}
    SPECIAL -->|Macros activadas| LOAD[macroManager::loadFromFile]
    SPECIAL -->|Macros desactivadas| CLEAR[macroManager::clearAllMacros + markClean]
    SPECIAL -->|Modo MPG en grblHAL| INFO[requestMpgModeReload - sin reinicio]
    SPECIAL -->|Intercambiar RX/TX| SWAP["serialClient / uartExtClient .swap_rx_tx()"]
    SPECIAL -->|Ninguno| REFRESH[refresh_visible_items]
    LOAD --> REFRESH
    CLEAR --> REFRESH
    INFO --> REFRESH
    SWAP --> REFRESH
```

### Interacción de los ajustes de navegación

```mermaid
flowchart TD
    USER[El usuario toca la fila o pulsa OK] --> CLICK[onSettingItemClick]
    CLICK -->|SettingType::Navigation| HANDLER["on_click() - p. ej. onWifiSSIDClick()"]
    HANDLER --> SAVE_IDX[guardar last_selected_index]
    HANDLER --> DEST{¿Tipo de destino?}
    DEST -->|input_screen| INPUT["inputScreen::create(data)\no show_text_input / show_pin_input"]
    DEST -->|message_box| MSG["messageBoxScreen::show_confirmation(...)"]
    DEST -->|pantalla de lista| TRANS["ESP3D_TRANSITION_START\npantalla polling o screen_timeout"]
    INPUT -->|El callback OK se ejecuta| WRITE_NVS[Guardar el valor en NVS]
    WRITE_NVS -->|return_screen = settings_list| RETURN["settingsListScreen::create()\nrestaura el índice guardado"]
    MSG -->|El callback Yes se ejecuta| ACTION[Realizar la acción de olvidar / borrar]
    ACTION --> RETURN
    TRANS --> RETURN
```

### Ruta de lectura / escritura de NVS

```mermaid
flowchart LR
    SLS[settings_list_screen] -->|readByte / readString / readUint32| SETTINGS["ESP3DSettings\nesp3dXsettings"]
    SLS -->|writeByte / writeString / writeUint32| SETTINGS
    SETTINGS -->|Respaldado por| NVS["ESP-IDF NVS\nAlmacenamiento flash"]
```

---

## Resumen de las condiciones en tiempo de compilación

La lista completa de elementos está condicionada por marcas de preprocesador evaluadas en tiempo de compilación y por comprobaciones de transporte evaluadas en el momento de crear la pantalla.

| Elemento de ajuste | Protección |
|---|---|
| Tiempo de espera de la pantalla | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` |
| Extensiones de archivo | `!TARGET_IS_GRBLHAL` |
| BT PIN / BLE Passkey | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` + coincidencia con el transporte activo |
| Olvidar host BT | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` + coincidencia con el transporte activo |
| WiFi SSID / Contraseña / Olvidar | `ESP3D_WIFI_FEATURE` |
| Dirección / Puerto del servidor | `ESP3D_IP_CNC_CLIENT_FEATURE` |
| Ruta de WebSocket | `ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| Alternancia de cambio de herramienta | `!TARGET_IS_GRBL` |
| Alternancia del modo MPG | `TARGET_IS_GRBLHAL` + transporte serie o uart_ext (comprobación en tiempo de ejecución) |
| Alternancia de intercambio RX/TX | transporte serie o `ESP3D_UART_EXT_FEATURE` (comprobación en tiempo de ejecución) |

---

## Referencia de las funciones principales

### `create()`
Punto de entrada llamado por `settings_screen` cuando el usuario selecciona la sección del editor de ajustes. Restablece todas las protecciones de transición, llama a `initializeSettingItems()`, asigna `ListMenuScreen` con `std::nothrow`, registra la pantalla en `UIManager`, adjunta el callback de limpieza `LV_EVENT_DELETE`, aplica la rotación y restaura el índice de selección guardado anteriormente. Está protegido contra la doble instanciación mediante una comprobación explícita de existencia que lanza `std::runtime_error`.

### `initializeSettingItems()`
Limpia y reconstruye el vector `setting_items_` de ámbito de archivo en orden de dependencias. Todos los elementos condicionales se evalúan aquí en función de las marcas de tiempo de compilación y del transporte activo en tiempo de ejecución. Todo el cuerpo está envuelto en `try/catch(std::exception)` para capturar `std::bad_alloc` en un montón fragmentado: una lista parcial es preferible a un reinicio de la placa.

### `displaySettingItem(container, item, screen_instance, user_data)`
Callback de visualización de LVGL invocado por `ListMenuComponent` para cada fila visible durante el renderizado o después de `refresh_visible_items()`.

- **Filas de alternancia**: representa un símbolo ✓ (`ESP3D_INDICATOR_SUCCESS_COLOR`) o ✗ (`ESP3D_INDICATOR_ERROR_COLOR`) leído en directo desde NVS, seguido de la etiqueta traducida. El color se marca con `ui_manager.tagListNodeStatusColor()` para que `applyListNodeStyle()` lo restaure correctamente cuando la fila pierde el resaltado de selección.
- **Filas de navegación**: representa la etiqueta traducida; en las entradas de jog, el marcador de posición de la letra del eje `%c` se completa con `getAxisLetter(axis_index)`.

### `onSettingItemClick(item, screen_instance, user_data)`
Manejador unificado de clics llamado tanto por la ruta de liberación del botón OK como por un evento directo de toque en la lista:
1. Reproduce el pitido del elemento activo.
2. Para los elementos de **alternancia**: llama a `toggleSetting()`.
3. Para los elementos de **navegación**: llama a `on_click()`.

### `toggleSetting(index, label)`
Lee el byte situado en `index` desde NVS, lo invierte, lo vuelve a escribir, aplica los efectos secundarios propios de cada elemento y después llama a `refresh_visible_items()` en el `ListMenuComponent` activo para redibujar solo las filas visibles sin recrear la pantalla.

### `getAxisLetter(axis_idx)`
Resuelve la letra de visualización de una fila de eje de jog. Lee `ESP3DValuesIndex::axis_names` del sistema observable; recurre a `jog_axis_configs[axis_idx].axis_letter` cuando el observable está vacío o es más corto que `axis_idx`. Esto hace que la nomenclatura UVW de grblHAL resulte transparente en toda la interfaz de ajustes.

### `openJogStepsEditor(axis_idx)` / `openJogFeedrateEditor(axis_idx)`
Funciones auxiliares genéricas utilizadas por los seis callbacks de clic por eje (`onXStepsClick`, …, `onCFeedrateClick`). Guardan `last_selected_index`, leen el valor actual de NVS en un búfer de pila y después construyen y pasan una estructura `InputScreenData` a `inputScreen::create()`, codificando el índice del eje como `user_data` (mediante `reinterpret_cast<intptr_t>`) para el callback de guardado.

### `cleanup_timer_cb` / `transition_timer_cb`
Transición diferida en dos etapas estándar utilizada en toda la capa de interfaz de usuario de CNC. `cleanup_timer_cb` llama a `prepareForDestruction()` para deshabilitar la entrada y detener las actualizaciones de LVGL en la pantalla saliente; a continuación, `transition_timer_cb` llama a `createScreen(next_screen_target)`. Consulte [Arquitectura de transiciones de pantalla](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para ver el patrón completo.

### `onScreenDestroy(e)`
Manejador `LV_EVENT_DELETE` adjunto al objeto de pantalla de LVGL. Llama a `prepareForDestruction()` como red de seguridad si la ruta de transición normal aún no lo ha hecho, y después llama a `ui_manager.unregisterScreen()` y elimina el objeto C++ `ListMenuScreen` con `delete`.

---

## Subflujo de autenticación de red

Cuando el transporte activo es BT Serial o BT BLE, `onNetworkAuthClick()` lee el transporte activo desde `esp3dCommands.getOutputClient()` y lo envía al manejador correspondiente:

```mermaid
flowchart TD
    AUTH[onNetworkAuthClick]
    AUTH --> DETECT{¿Transporte activo?}
    DETECT -->|BT Serie| BTPIN["handleBTSerialPIN()\nshow_pin_input - 4 dígitos\nallow_empty = true"]
    DETECT -->|BT BLE| BTBLE["handleBTBLEPasskey()\nshow_pin_input - 6 dígitos\npredeterminado 123456"]
    DETECT -->|Serie / otro| NOOP[Sin autenticación disponible - solo se registra una advertencia]
    BTPIN -->|Al pulsar OK| SAVE_PIN["writeString esp3d_btserial_pin\nbtSerialClient.clearBondedDevices()"]
    BTBLE -->|Al pulsar OK| SAVE_PASS["writeString esp3d_btble_passkey\nbtBleClient.clearBondedDevices()"]
```

`onForgetBTHostClick()` muestra una confirmación de `message_box_screen`. En **Yes**, el controlador:
1. Llama a `disconnect()` en el cliente BT activo.
2. Llama a `clearTargetDevice()` y `clearBondedDevices()`.
3. Escribe una cadena vacía en la clave NVS de PIN/Passkey.

---

## Restricciones de hilos de LVGL

Esta pantalla se ejecuta íntegramente en el **núcleo 1** (la tarea de LVGL). Todos los callbacks (`displaySettingItem`, `onSettingItemClick`, `toggleSetting`, `onScreenDestroy`, los callbacks de los temporizadores) se invocan desde el contexto de la tarea de LVGL y no deben bloquear.

Restricciones clave que respeta este módulo:

- Las lecturas/escrituras de NVS en los callbacks son síncronas, pero breves: no se realizan operaciones que consuman mucha memoria dinámica en la ruta de visualización por fotograma.
- La asignación de `std::vector` en `initializeSettingItems()` se produce una sola vez al crear la pantalla, no en cada fotograma de renderizado.
- `refresh_visible_items()` redibuja únicamente los objetos LVGL visibles, lo que evita reconstruir la lista completa y minimiza la carga de la GPU.
- Los temporizadores de transición aplazan el cambio de pantalla fuera de la pila de callbacks de eventos de LVGL mediante `lv_timer_create`, evitando eliminaciones reentrantes.

Para conocer el modelo general de hilos de LVGL y las reglas de seguridad, consulte [CLAUDE.md — LVGL Constraints](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md).

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [settings_settings_screen](settings_settings_screen.md) | Pantalla principal; navega hasta aquí mediante la sección de menú circular "Settings Editor" |
| [ui_components — ListMenuScreen](ui_components.md) | Clase base que proporciona la interfaz de lista desplazable y la barra de botones virtual |
| [modal_dialog_screens — input_screen](modal_dialog_screens.md) | Se utiliza en todos los diálogos de entrada de texto / numérica / PIN / lista que se lanzan desde esta pantalla |
| [modal_dialog_screens — message_box_screen](modal_dialog_screens.md) | Se utiliza en los diálogos de confirmación de Forget WiFi y Forget BT Host |
| [settings_selection_screens — polling_screen](settings_selection_screens.md) | Subpantalla para seleccionar el intervalo de sondeo |
| [settings_selection_screens — screen_timeout_screen](settings_selection_screens.md) | Subpantalla para seleccionar el tiempo de espera de la retroiluminación de la pantalla |
| [macro_system](macro_system.md) | `macroManager::loadFromFile()` y `clearAllMacros()` se llaman al alternar Macros |
| [esp3d_core — ESP3DSettings](esp3d_core.md) | Backend de lectura/escritura de NVS para todos los ajustes persistidos |
| [values — ESP3DValues](values.md) | Observable `axis_names` leído por `getAxisLetter()` para resolver dinámicamente la letra del eje |
| [translations](translations.md) | `esp3dTranslationService.translate()` para todas las etiquetas mostradas y los títulos de jog formateados |
| [screens_architecture](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Ciclo de vida general de las pantallas, patrones de transición seguros y modelo de temporizador de dos etapas |


## Documentos de diseño (repositorio)

- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/settings_list_screen.md)
- [settings_list_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/settings_list_screen.md)
