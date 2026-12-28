---
title: "Pantallas de selección de ajustes"
---

# Pantallas de selección de ajustes

## Descripción general

El módulo de **pantallas de selección de ajustes** es una colección de cinco pantallas de selección de listas de un solo propósito que permiten al usuario elegir un valor de un conjunto predefinido de opciones y guardarlo en NVS (Almacenamiento No Volátil). Cada pantalla se construye sobre [`ListMenuScreen`](UI_Framework_and_Screens.md) y sigue un patrón de ciclo de vida estrictamente uniforme, lo que las hace coherentes, seguras en el uso de la memoria y seguras para destruirse desde los callbacks de eventos de LVGL.

Las cinco pantallas son:

| Pantalla | Namespace | Ajuste modificado |
|---|---|---|
| Velocidad de baudios | `baudrateScreen` | `esp3d_baud_rate` |
| Intervalo de sondeo | `pollingScreen` | `esp3d_polling_interval` (mediante el gestor GCode) |
| Temporizador de pantalla | `screenTimeoutScreen` | `esp3d_screen_timeout` |
| Cliente de salida | `outputSelectionScreen` | `esp3d_output_client` / `esp3d_radio_mode` |
| Idioma | `languagesScreen` | paquete de traducción activo |

---

## Arquitectura

### Posición en la jerarquía de la interfaz

Las pantallas de selección de ajustes son nodos hoja a los que se llega desde el flujo de navegación de los ajustes:

```
main_screen
  └── settings_screen (circular menu)
        ├── baudrate_screen          ← this module
        ├── output_selection_screen  ← this module
        ├── languages_screen         ← this module
        └── settings_list_screen
              ├── polling_screen              ← this module
              └── screen_timeout_screen (*)   ← this module
                  (* requires ESP3D_BRIGHTNESS_CONTROL_FEATURE)
```

Ninguna de las pantallas de este módulo abre subpantallas adicionales, excepto `output_selection_screen`, que puede abrir un cuadro de diálogo de confirmación `message_box_screen` antes de reiniciar.

### Dependencias de componentes

| Dependencia | Usada por |
|---|---|
| `ListMenuScreen` | las cinco pantallas (clase base) |
| `UIManager` (`esp3d_ui.h`) | las cinco pantallas |
| `ESP3DSettings` | baudrate, polling, screen\_timeout, output\_selection |
| `ESP3DTranslationService` | las cinco pantallas (etiquetas y lista de idiomas) |
| `esp3d_resources` (iconos) | las cinco pantallas (`back_b`, `ok_b`, `refresh_b`) |
| `message_box_screen` | output\_selection (confirmación de reinicio) |
| `ActivityMonitoring` | screen\_timeout (actualización del tiempo de espera en tiempo real) |
| `ESP3DGCodeHandlerService` | polling (actualización del intervalo en tiempo real) |
| `ESP3DSerialClient` / `ESP3DUartExtClient` | baudrate (cambio de la velocidad de serie en tiempo real) |
| `ESP3DNetwork` | output\_selection (cambio de modo radio) |

---

## Ciclo de vida común de las pantallas

Las cinco pantallas implementan la misma máquina de estados impuesta mediante macros compartidas
(`ESP3D_TRANSITION_START`, `ESP3D_TRANSITION_RESET`, `ESP3D_CLEANUP_TIMER_BODY`,
`ESP3D_PREPARE_DESTRUCTION_GUARD`, `ESP3D_TRANSITION_TIMER_BODY`).

```
create()
  ├── reset transition state  (ESP3D_TRANSITION_RESET)
  ├── build item list
  ├── new ListMenuScreen(...)  [std::nothrow + try/catch]
  ├── ui_manager.registerScreen(type, screen, prepareForDestruction)
  ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
  └── move_to_index(initial_selection)

─── user presses Back ───────────────────────────────────────────
  └── onBackButtonRelease()
        └── ESP3D_TRANSITION_START → cleanup_timer_cb scheduled

cleanup_timer_cb()
  ├── prepareForDestruction()
  │     └── screen->prepareForDestruction()   [idempotent guard]
  └── schedule transition_timer_cb(delay)

transition_timer_cb()
  └── createScreen(next_screen_target)   [dispatches to target]

─── LVGL deletes screen object ──────────────────────────────────
  └── onScreenDestroy()
        ├── prepareForDestruction()  (if not already called)
        ├── ui_manager.unregisterScreen(...)
        └── delete instance_ptr; ptr = nullptr
```

### Funciones clave del ciclo de vida

| Función | Rol |
|---|---|
| `create()` | Construye la lista de elementos, crea `ListMenuScreen`, se registra con `UIManager` (con su `prepareForDestruction`, de modo que una superposición global como la alerta crítica pueda destruir la pantalla, vea [ui_core.md](ui_core.md)), adjunta el callback `LV_EVENT_DELETE` |
| `onScreenDestroy()` | Callback de eliminación de LVGL: activa `prepareForDestruction()` si aún no se ha hecho, luego cancela el registro y libera `ListMenuScreen` |
| `prepareForDestruction()` | Idempotente (mediante `ESP3D_PREPARE_DESTRUCTION_GUARD`): llama a `screen->prepareForDestruction()` para cancelar los temporizadores y callbacks pendientes de LVGL |
| `cleanup_timer_cb()` | Se activa tras soltar el botón; llama a `prepareForDestruction()` y después programa `transition_timer_cb` |
| `transition_timer_cb()` | Se activa tras `ESP3D_TRANSITION_SCREEN_DELAY_MS`; llama a `createScreen(next_screen_target)` |

### Diseño común de los botones

| Posición | Asignación predeterminada | `languages_screen` |
|---|---|---|
| Botón 1 (izquierda) | OK | Establecer / Seleccionar |
| Botón 2 (centro) | *(vacío)* | Actualizar |
| Botón 3 (derecha) | Atrás | Atrás |

### Seguridad de memoria

Todas las llamadas a `new` usan `std::nothrow` dentro de un bloque `try/catch`. Un `std::bad_alloc` no capturado dentro de un callback de LVGL llamaría a `std::terminate` y reiniciaría el ESP32. En caso de fallo, la función registra el error y retorna, dejando la pantalla anterior intacta.

Los vectores de la lista de elementos también envuelven su construcción en `try/catch`: si la asignación falla a mitad de proceso, `create()` detecta la lista vacía o parcial y retorna antes sin crear una pantalla defectuosa.

### Patrón de visualización de los elementos de lista

El callback `display*Item()` de cada pantalla sigue el mismo diseño:

1. `lv_obj_clean(container)` — limpiar antes de redibujar.
2. Si el elemento es el valor activo actual: crear la etiqueta `LV_SYMBOL_OK` en `LV_ALIGN_LEFT_MID` con `ESP3D_INDICATOR_SUCCESS_COLOR`.
3. Crear la etiqueta de texto con el desplazamiento `ESP3D_LIST_START_TEXT` y manejo de desbordamiento `LV_LABEL_LONG_DOT`.
4. Desactivar las barras de desplazamiento tanto en la etiqueta como en el contenedor.

---

## Referencia de pantallas

### `baudrate_screen`

**Archivo:** `main/display/screens/baudrate_screen.cpp`

**Propósito:** Permite al usuario elegir una velocidad de baudios serie de `SupportedBaudList`. El cambio se aplica de inmediato al controlador UART sin reinicio.

#### Estructura de los elementos

```cpp
struct BaudrateItem {
    uint32_t baudrate;   // e.g. 115200
    std::string display; // e.g. "115200 bps"
};
```

#### Flujo de datos en la selección

```
onBaudrateItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_baud_rate, value)
  └── serialClient.change_baud_rate(value)        [or uartExtClient if active]
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notas de comportamiento

- La lista de elementos se construye a partir de las constantes de tiempo de compilación específicas de la placa `SupportedBaudList[]` / `SupportedBaudListSize`.
- Cada entrada se etiqueta con `"<value> bps"` usando la traducción de `ESP3DLabel::bps`.
- Cuando `ESP3D_UART_EXT_FEATURE` está activado, el cambio de velocidad en serie en tiempo real se envía a `uartExtClient.change_baud_rate()` si ese es el cliente de salida activo.
- **Navegación:** Atrás → `ESP3DScreenType::settings`

---

### `polling_screen`

**Archivo:** `main/display/screens/polling_screen.cpp`

**Propósito:** Permite al usuario elegir el intervalo de sondeo de los informes de estado de la CNC a partir de `SupportedPollingList`. El cambio se aplica en tiempo real mediante el servicio GCode handler.

#### Estructura de los elementos

```cpp
struct PollingItem {
    uint32_t interval;   // milliseconds; 0 = disabled
    std::string display; // e.g. "200 ms", "1 sec", "None"
};
```

#### Flujo de datos al seleccionar

```
onPollingItemClick(item)
  └── esp3dGcodeHandler.updateReportingInterval(interval_ms)
        ├── saves to NVS (esp3d_polling_interval)
        ├── updates live reporting timer
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notas de comportamiento

- Formato de visualización: `0` → `"None"`, `< 1000 ms` → `"X ms"`, `≥ 1000 ms` → `"X sec"`.
- **Restricción de grblHAL:** los valores `> 1000 ms` se omiten de la lista porque el intervalo de informe automático `$481` de grblHAL está limitado a 1000 ms.
- La llamada a `updateReportingInterval()` gestiona en un solo paso tanto la persistencia en NVS como la actualización del temporizador en vivo.
- **Navegación:** Atrás → `ESP3DScreenType::settings_list`

---

### `screen_timeout_screen`

**Archivo:** `main/display/screens/screen_timeout_screen.cpp`

**Guarda de compilación:** `ESP3D_BRIGHTNESS_CONTROL_FEATURE`

**Propósito:** Permite al usuario elegir un tiempo de espera para el apagado automático de la pantalla a partir de `SupportedTimeoutList`. El cambio se guarda en NVS y se aplica de inmediato al suscriptor de monitorización de actividad.

#### Estructura de los elementos

```cpp
struct TimeoutItem {
    uint32_t timeout_seconds; // 0 = disabled
    std::string display;      // e.g. "30 sec", "5 min", "1 hour", "None"
};
```

#### Flujo de datos en la selección

```
onTimeoutItemClick(item)
  ├── esp3dXsettings.writeUint32(esp3d_screen_timeout, seconds)
  └── ActivityMonitoring::g_screenSubscriber.setTimeout(seconds * 1000)
        └── on success → refresh_visible_items()  [update checkmark]
```

#### Notas de comportamiento

- Formato de visualización: `0` → `"None"`, `< 60 s` → `"X sec"`, `< 3600 s` → `"X min"`, `≥ 3600 s` → `"X hour"`.
- El valor de tiempo de espera se convierte a milisegundos antes de pasarse a `ActivitySubscriber::setTimeout()`.
- Esta pantalla no está presente en la compilación cuando `ESP3D_BRIGHTNESS_CONTROL_FEATURE` no está definido. `settings_list_screen` también omite condicionalmente su entrada de menú bajo la misma guardia.
- **Navegación:** Atrás → `ESP3DScreenType::settings_list`

---

### `output_selection_screen`

**Archivo:** `main/display/screens/output_selection_screen.cpp`

**Guardia de compilación:** `(ESP3D_BT_SERIAL_FEATURE || ESP3D_BT_BLE_FEATURE) || ESP3D_WIFI_FEATURE || ESP3D_UART_EXT_FEATURE`

**Propósito:** Permite al usuario seleccionar el cliente de salida de comunicación CNC. Desde a14 **cada** cambio se guarda en NVS y se aplica mediante un reinicio de la placa, en todas las compilaciones.

#### Clientes disponibles (según la marca de función)

| Tipo de cliente | Marca de función | Etiqueta en pantalla |
|---|---|---|
| `serial` | siempre incluido | `ESP3DLabel::serial` |
| `bt_serial` | `ESP3D_BT_SERIAL_FEATURE` | `ESP3DLabel::bluetooth` |
| `bt_ble` | `ESP3D_BT_BLE_FEATURE` | `ESP3DLabel::bluetooth_ble` |
| `socket_client` | `ESP3D_SOCKET_CLIENT_FEATURE` | `ESP3DLabel::wifi` |
| `websocket_client` | `ESP3D_WS_CLIENT_SERVICE_FEATURE` | `ESP3DLabel::wifi_websocket` |
| `uart_ext` | `ESP3D_UART_EXT_FEATURE` | `ESP3DLabel::external_module` |

#### Indicadores de fila

El cliente en ejecución (`esp3dCommands.getOutputClient()`) y el guardado (`esp3d_output_client` en NVS) pueden diferir hasta el próximo arranque, por lo que cada fila muestra uno de tres estados:

| Indicador | Significado |
|---|---|
| `LV_SYMBOL_OK` (color de éxito) | En ejecución y guardado: activo y persistente |
| `->` (color de éxito) | En ejecución, pero hay otro cliente guardado para el próximo arranque |
| `LV_SYMBOL_WARNING` (color de advertencia) | Guardado para el próximo arranque, aún no en ejecución |

Antes de a14, el cliente guardado mostraba de inmediato una marca de verificación, lo que sugería que el cambio ya se había producido (informe de campo de 2026-10-14).

#### Flujo de decisión en la selección

```
onOutputItemClick(item)
  ├── [item == running client?]      → beep, return
  ├── [item == client saved in NVS?] → beep, showRestartConfirmation(), return
  ├── writeByte(esp3d_output_client, new_client)
  ├── writeByte(esp3d_radio_mode, derived_radio_mode)
  ├── refresh the visible rows
  └── showRestartConfirmation()
        ├── [confirmed] → show_information("Board will restart...")
        │                  → esp_restart() after 2 s
        └── [cancelled] → stay; the row shows the warning icon
```

Al hacer clic en una fila que ya está guardada para el próximo arranque se vuelve a ofrecer el reinicio, de modo que el usuario puede activarlo igualmente tras cancelarlo.

#### Campos NVS escritos

| Campo | Tipo | Notas |
|---|---|---|
| `esp3d_output_client` | `uint8_t` | El `ESP3DClientType` seleccionado |
| `esp3d_radio_mode` | `uint8_t` | Derivado del tipo de cliente: `off`, `wifi_sta`, `bluetooth_serial`, `bluetooth_ble` |

#### Notas de comportamiento

- Tanto `esp3d_output_client` como `esp3d_radio_mode` se escriben de forma atómica para que permanezcan coherentes entre reinicios.
- Cada cambio requiere un reinicio. Se eliminó el anterior cambio en caliente entre serie y WiFi: `setOutputClient()` cambiaba el enrutamiento de inmediato mientras que `setModeAsync()` tardaba segundos en conectar, y los bytes en tránsito por el canal antiguo se cortaban en medio de una línea de G-code (informe de campo de 2026-10-14). BT y UART Ext siempre requerían un reinicio (pila de radio, selección del cliente en el arranque). La antigua rama de aplicación en caliente sigue en el código fuente, pero es inaccesible (`constexpr bool needs_restart = true`).
- `esp3d_radio_mode` se deriva del cliente: `bluetooth_serial` / `bluetooth_ble` para BT, `wifi_sta` para clientes socket y WebSocket, y `off` en los demás casos. En compilaciones de depuración que registran por la red (`ESP3D_LOG_BACKEND` 3 = telnet o 4 = WebSocket) se mantiene el modo de radio actual para serie / UART Ext, de modo que los registros sigan siendo accesibles.
- El puntero a función `prepareForDestruction` se pasa a `message_box_screen` para que la pantalla actual se cierre correctamente antes de que aparezca el diálogo.
- **Navegación:** Atrás → `ESP3DScreenType::settings`

---

### `languages_screen`

**Archivos:** `main/display/screens/languages_screen.cpp`, `main/display/screens/languages_screen.h`

**Propósito:** Permite al usuario seleccionar un idioma de la interfaz a partir de los paquetes de idiomas almacenados en la partición `ui_resources`. El cambio se aplica de inmediato — no es necesario reiniciar. La propia barra de título se actualiza para reflejar la nueva configuración regional.

#### Estructura de `LanguageInfo` (en `languages_screen.h`)

```cpp
struct LanguageInfo {
    std::string code;    // e.g. "fr-fr", "default"
    std::string display; // e.g. "Français", "English"

    LanguageInfo(const std::string& c, const std::string& d) : code(c), display(d) {}
};
```

#### Flujo de datos

```
create()
  └── build_language_list()
        ├── esp3dTranslationService.getLanguagesList()
        └── populate scanned_languages_ from values[] + labels[]
  └── ListMenuScreen(...)
  └── onScreenCreated() → select_current_language()

─── user taps item or Set button ────────────────────────────────
onLanguageItemClick(item)
  └── ui_manager.setLanguage(code)
        ├── on success → update_title_text(translate(select_language))
        └── refresh_visible_items()   [update checkmark]

─── user presses Refresh button ─────────────────────────────────
onRefreshButtonRelease()
  └── refresh_language_list()
        ├── build_language_list()          [re-read partition slots]
        ├── updateItemList(...)
        └── select_current_language()      [scroll to active entry]
```

#### Notas de comportamiento

- Los datos de idioma proceden de `esp3dTranslationService`, que lee las ranuras de idioma disponibles directamente de la partición `ui_resources` — no se necesita ningún escaneo del sistema de archivos y la operación es instantánea.
- `select_current_language()` desplaza la lista hasta la entrada cuyo `code` coincide con `esp3dTranslationService.getLanguageCode()`, y vuelve a `"default"` si no hay ninguno establecido.
- Tras un cambio de idioma, se llama a `update_title_text()` con la etiqueta `select_language` re-traducida para que el título de la pantalla refleje de inmediato el nuevo idioma.
- El botón Refresh vuelve a leer la partición en caso de que se haya añadido un paquete de idioma mediante una actualización por tarjeta SD sin reiniciar.
- **Navegación:** Back → `ESP3DScreenType::settings`

---

### `range_editor_screen`

**Archivos:** `main/display/screens/range_editor_screen.cpp`, `main/display/screens/range_editor_screen.h` (nuevo en a14)

**Propósito:** Editor genérico para un valor entero acotado (por ejemplo, 0–100). Un arco muestra el valor dentro de su rango, con el título encima y, en el centro, una descripción opcional del valor actual y el valor mismo. No es una `ListMenuScreen`.

#### Controles

| Entrada | Acción |
|---|---|
| Rotación del codificador | Valor − / + un `step` por detente |
| Botones 0 / 2 (izquierdo / derecho) | `-` / `+`, o `Set` / `Back` |
| Botón 1 (central) | Alterna los botones 0 / 2 entre los dos modos (se abre en el modo `-` / `+`) |
| Táctil | El arco se puede arrastrar |

#### `RangeEditorScreenData`

| Campo | Función |
|---|---|
| `title`, `unit` | Se muestra encima del arco / se añade al valor (por ejemplo, `%`). El título se copia en `rangeEditorScreen::shared_title`, porque `translate()` devuelve un búfer compartido |
| `min_value`, `max_value`, `step`, `value` | Rango, cambio por detente o pulsación, valor inicial (limitado) |
| `describe(value, user_data)` | Texto opcional para el valor actual |
| `on_change(value, user_data)` | Vista previa en vivo opcional en cada cambio (por ejemplo, el brillo) |
| `on_set(value, user_data)` | Se llama en Set con el valor final: guárdelo aquí |
| `on_back(initial_value, user_data)` | Opcional, se llama en Back (por ejemplo, para revertir una vista previa) |
| `return_screen` | Pantalla que se abre después de Set o Back |
| `prepare_current_screen_destruction` | Limpieza del llamador, se ejecuta en un temporizador de 0 ms antes de que se cree el editor |

#### Ciclo de vida

El mismo patrón que `inputScreen` / `messageBoxScreen` ([screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), patrón 3): el llamador llama a `rangeEditorScreen::create(data)` directamente desde su manejador de clic (sin `ESP3D_TRANSITION_START`). La limpieza del llamador se ejecuta en un temporizador de 0 ms y después el editor se crea en un temporizador diferido. Set y Back vuelven a `return_screen` con el flujo estándar de `ESP3D_TRANSITION_START`. El arco usa `applyRangeArcStyle()` ([ui_core.md](ui_core.md)).

Llamador actual: `settings_list_screen` → `onWheelSensitivityClick()` (`ESP3D_HARDWARE_ENCODER_FEATURE`), que edita `esp3d_jog_wheel_sensitivity` (0 = jog clásico, 1–100 = proporcional, consulte [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)).

---

## Referencia de llamadores

La tabla siguiente resume desde dónde se abre cada pantalla y qué función desencadena la transición.

| Pantalla | Se abre desde | Función de disparo |
|---|---|---|
| `baudrate_screen` | `settings_screen` | Callback de la entrada del menú de velocidad de serie |
| `output_selection_screen` | `settings_screen` | Callback de la entrada del menú de cliente de salida |
| `languages_screen` | `settings_screen` | Callback de la entrada del menú de idioma |
| `polling_screen` | `settings_list_screen` | `onPollingClick()` |
| `screen_timeout_screen` | `settings_list_screen` | `onScreenTimeoutClick()` |
| `range_editor_screen` | `settings_list_screen` | `onWheelSensitivityClick()` (llamada directa a `create()`, véase arriba) |

Todos los llamadores de las pantallas de lista usan la macro `ESP3D_TRANSITION_START`, que guarda la posición de desplazamiento actual (`last_selected_index`), prepara la pantalla que llama para su destrucción y programa la creación de la pantalla de destino mediante `transition_timer_cb`.

---

## Documentación relacionada

- **[UI_Framework_&_Screens](UI_Framework_and_Screens.md)** — `ListMenuScreen`, `UIManager`, macros del ciclo de vida de las pantallas, clase base `GenericScreen`
- **[Core_Platform_&_Infrastructure](Core_Platform_and_Infrastructure.md)** — `ESP3DSettings` (lectura/escritura de NVS), `ESP3DTranslationService`
- **[Communication_Transports](Communication_Transports.md)** — `ESP3DSerialClient` (`change_baud_rate`), `ESP3DSocketClient`, `ESP3DBTSerialClient`
- **[Network_&_Web_Services](Network_and_Web_Services.md)** — `ESP3DNetwork` (`setModeAsync`)
- **[CNC_Firmware_Integration](CNC_Firmware_Integration.md)** — `ESP3DGCodeHandlerService` (`updateReportingInterval`)
- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — Referencia completa de la arquitectura de pantallas
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — Detalles de la temporización de las transiciones y de las macros
- **[ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)** — Tokens de estilo y uso de `applyLabelStyle` / `applyListNodeStyle`
- **[theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md)** — `ESP3D_INDICATOR_SUCCESS_COLOR` y los tokens de color relacionados
- **[development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)** — Partición `ui_resources`: formato binario de los paquetes de idioma y flujo de actualización mediante tarjeta SD
