---
title: "Pantallas de navegación"
---

# Pantallas de navegación

> **Módulo:** `cnc_shared > navigation_screens`
> **Archivos:** `main/display/cnc/screens/main_screen.cpp`, `main/display/cnc/screens/information_screen.cpp`

---

## Descripción general

El módulo `navigation_screens` contiene las dos pantallas que forman la capa de navegación de más alto nivel de la interfaz del mando CNC.

- **Pantalla principal** — centro radial; es la primera pantalla después de la pantalla de inicio. Ofrece el acceso a todas las pantallas funcionales mediante un menú circular. Aloja los componentes superpuestos de estado de la conexión y de estado del firmware. Contiene el botón de bloqueo para el usuario y reacciona en tiempo real a los cambios en la conexión CNC.
- **Pantalla de información** — panel de información del sistema de solo lectura; se accede a ella desde la sección 1 de la pantalla principal. Muestra ocho líneas etiquetadas con datos estáticos o resueltos en tiempo de ejecución.

Ambas pantallas siguen el protocolo de transición segura y están construidas sobre la infraestructura base de pantallas. Ninguna de las dos pantallas realiza ninguna modificación de la interfaz dentro de un callback de evento de LVGL.

---

## Posición en el árbol de pantallas

```
Splash
  └── Main  ←── this module
        ├── Settings
        ├── Information  ←── this module
        ├── Status
        ├── Jog
        ├── Files
        ├── Macros        (optional, NVS flag)
        ├── Probe         (optional, NVS flag)
        └── Change Tool   (optional, NVS flag; disabled for GRBL targets)
```

---

## Pantalla principal

### Archivos

| Archivo | Namespace |
|---|---|
| `main/display/cnc/screens/main_screen.h` | `mainScreen` |
| `main/display/cnc/screens/main_screen.cpp` | `mainScreen` |

### API pública

```cpp
namespace mainScreen {
    void create();
}
```

`create()` es el único punto de entrada público. Es llamado por `createScreen(ESP3DScreenType::main)` desde el sistema de transiciones.

---

### Clase base

`CircularMenuScreen` — añade un selector de secciones radial (`CircularMenuComponent`) a la base `GenericScreen`. Consulte [ui_core.md](ui_core.md) para conocer la infraestructura base de las pantallas.

---

### Secciones del menú circular

La pantalla principal define 8 secciones en un array fijo `circular_menu_section_conf_t`. El índice de sección se corresponde directamente con el `ESP3DScreenType` en `onMenuSectionRelease`:

| Índice | Icono | Etiqueta | Pantalla de destino | Sensible al bloqueo | Habilitada |
|:---:|---|---|---|:---:|---|
| 0 | `settings_m` | `ESP3DLabel::settings` | `settings` | No | Siempre |
| 1 | `information_m` | `ESP3DLabel::information` | `information` | No | Siempre |
| 2 | `positions_m` | `ESP3DLabel::status` | `status` | No | Siempre |
| 3 | `jog_m` | `ESP3DLabel::jog` | `jog` | **Sí** | Siempre |
| 4 | `files_m` | `ESP3DLabel::files` | `files` | **Sí** | Siempre |
| 5 | `macros_m` | `ESP3DLabel::macros` | `macros` | **Sí** | NVS `esp3d_macros_enabled` |
| 6 | `probe_m` | `ESP3DLabel::probe` | `probe` | **Sí** | NVS `esp3d_probe_enabled` |
| 7 | `changetool_m` | `ESP3DLabel::change_tool` | `change_tool` | **Sí** | NVS `esp3d_change_tool_enabled`; **siempre `false`** para `TARGET_IS_GRBL` |

Las secciones 0–2 son accesibles independientemente del estado de bloqueo. Las secciones 3–7 se desactivan cuando la interfaz está bloqueada. Las secciones 5–7 también pueden eliminarse en tiempo de ejecución mediante ajustes de NVS.

Cuando el menú se muestra por primera vez, `activateFirstAllowedSection()` selecciona la primera sección que está habilitada y permitida según el estado de bloqueo actual.

---

### Botones virtuales

| Índice de botón | Función | Icono | Condición |
|:---:|---|---|---|
| 0 (botón 1) | OK — confirma la sección resaltada | `ok_b` | Siempre visible |
| 1 (botón 2) | Vacío (sin acción) | — | Siempre vacío |
| 2 (botón 3) | Alternar bloqueo / desbloqueo | `lock_b` / `unlock_b` | Se muestra solo cuando está conectado y `getHideLock()` es false |

**Comportamiento del botón OK:** `onOKButtonPress` llama a `simulate_click()` en la sección actual si la acción está permitida; `onOKButtonRelease` llama a `releaseSection()` para completar el gesto de pulsación.

**Comportamiento del botón de bloqueo:** `onLockButtonPress` alterna inmediatamente `userSetLockState()`, actualiza el icono del botón, vuelve a ejecutar `activateFirstAllowedSection()` y reproduce `ESP3D_LOCK_BEEP` o `ESP3D_UNLOCK_BEEP` (a14: el desbloqueo tiene su propio evento de sonido; usaba el pitido de selección). El estado de bloqueo se persiste mediante `UIManager`.

---

### Sistema de bloqueo consciente de la conexión

La pantalla principal gestiona dos capas de bloqueo independientes mediante `UIManager`:

| Capa | Persistente | Establecida por | Borrada por |
|---|:---:|---|---|
| **Bloqueo de usuario** (`userSetLockState`) | Sí (NVS) | Pulsación del botón de bloqueo | Pulsación del botón de bloqueo |
| **Bloqueo de sistema** (`systemSetLockState`) | No | Evento de desconexión | Evento de conexión |

`getLockState()` devuelve `true` si alguna de las capas está activa.

**En el momento de `create()`:**
1. `locked_at_startup_` captura el estado actual de bloqueo de usuario desde NVS.
2. Si la conexión CNC ya es `"C"` (conectado), el bloqueo de sistema se borra inmediatamente y el bloqueo de usuario se restaura a `locked_at_startup_`.
3. Si no está conectado, el bloqueo de sistema se establece en `true` y el botón de bloqueo se oculta.

**Al cambiar el estado de la conexión** (`onConnectionStatusUpdate`):

```
status == "C"  →  systemSetLockState(false)
               →  userSetLockState(locked_at_startup_)
               →  show lock button
               →  update button icon to current user lock state

status != "C"  →  hide lock button
               →  systemSetLockState(true)
```

`ESP3D_NO_CONNECTION_LOCK_FEATURE` (indicador de compilación de desarrollo): fuerza `is_connected = true` para que el botón de bloqueo se muestre siempre y se pueda probar sin una conexión CNC activa. El bloqueo del sistema en sí permanece liberado.

---

### Suscripción al valor `server_status`

`onScreenCreated()` se suscribe a `ESP3DValuesIndex::server_status` mediante `esp3dXValues.subscribe()`. El callback `onConnectionStatusUpdate` se activa en cada cambio de estado:

| Valor | Significado |
|---|---|
| `"C"` | Conectado a CNC |
| `"T"` | Intentando (conectando) |
| `"U"` | Desconocido |
| `"?"` | Desconectado / conexión perdida |

La suscripción se elimina en `prepareForDestruction()` mediante `esp3dXValues.unsubscribe()` antes de que se invaliden los objetos de LVGL. Consulte [values.md](values.md) para conocer el sistema completo de suscripción de `ESP3DValues`.

---

### Componentes de superposición

Se crean dos componentes de superposición dentro de `main_screen_obj_instance->getContainer()`:

| Componente | Clase | Modo de fallo |
|---|---|---|
| `ConnectionStatusComponent` | `components/connection_status.h` | Degradado: la pantalla sigue siendo utilizable, se omite la superposición |
| `FirmwareStatusComponent` | `components/firmware_status.h` | Degradado: la pantalla sigue siendo utilizable, se omite la superposición |

Ambos componentes reciben `prepareForDestruction` como callback para poder iniciar una transición de pantalla de vuelta a `ESP3DScreenType::main` desde sus propios controladores de eventos sin conservar un puntero crudo al espacio de nombres de la pantalla. Consulte [ui_components.md](ui_components.md).

Orden de destrucción en `onScreenDestroy`:
1. `connection_status_component` se elimina primero.
2. `firmware_status_component` se elimina en segundo lugar.
3. La pantalla se desregistra de `UIManager`.
4. `main_screen_obj_instance` se elimina al final.

---

### ActivityMonitoring

`ActivityMonitoring::setup()` se llama dentro de `create()`, no en la pantalla de inicio. Esto es intencionado: el monitoreo de actividad no debe comenzar antes de que la pantalla principal esté lista, porque sus callbacks de inactividad pueden provocar transiciones de pantalla. Consulte [activity_monitoring.md](activity_monitoring.md).

---

### Variables de estado a nivel de módulo

```cpp
lv_timer_t *transition_timer;                    // created by cleanup_timer_cb
static lv_timer_t *cleanup_timer;                // created by ESP3D_TRANSITION_START
static bool is_prepared_for_destruction_;
static bool cleanup_executed_;
static ESP3DScreenType next_screen_target;
ConnectionStatusComponent *connection_status_component;
FirmwareStatusComponent   *firmware_status_component;
CircularMenuScreen        *main_screen_obj_instance;
static bool locked_at_startup_;                  // user lock state captured at create()
```

---

### Ciclo de vida

```
mainScreen::create()
    │
    ├── ActivityMonitoring::setup()
    ├── ESP3D_TRANSITION_RESET(...)          reset transition state
    ├── locked_at_startup_ = userGetLockState()
    ├── [optional] systemSetLockState(true)  if not connected at creation
    ├── new (nothrow) CircularMenuScreen(...)  LVGL screen + menu
    ├── showMenu()
    ├── new (nothrow) ConnectionStatusComponent(...)  overlay (degraded on failure)
    ├── new (nothrow) FirmwareStatusComponent(...)    overlay (degraded on failure)
    ├── ui_manager.registerScreen(main, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── onScreenCreated()
            ├── esp3dXValues.subscribe(server_status, onConnectionStatusUpdate)
            ├── sync lock state with current server_status
            ├── configure lock button visibility
            └── activateFirstAllowedSection()

--- user selects a menu section ---

onMenuSectionRelease(section_id, duration_ms)
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., cleanup_timer_cb)

cleanup_timer_cb()  [0 ms — runs outside LVGL event context]
    └── ESP3D_CLEANUP_TIMER_BODY(...)
            ├── prepareForDestruction()
            │       ├── esp3dXValues.unsubscribe(server_status, ...)
            │       ├── connection_status_component->prepareForDestruction()
            │       ├── firmware_status_component->prepareForDestruction()
            │       └── screen->prepareForDestruction()
            └── lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()  [ESP3D_TRANSITION_SCREEN_DELAY_MS later]
    └── createScreen(next_screen_target)

--- LVGL destroys the old screen object ---

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── delete connection_status_component
    ├── delete firmware_status_component
    ├── ui_manager.unregisterScreen(main)
    └── delete main_screen_obj_instance
```

---

### Seguridad de la asignación

`CircularMenuScreen`, `ConnectionStatusComponent` y `FirmwareStatusComponent` se asignan todos con `new (std::nothrow)` dentro de un `try/catch`. Un `std::bad_alloc` no capturado en el contexto de la tarea de LVGL llamaría a `std::terminate` y reiniciaría la placa.

- Si falla `CircularMenuScreen` → `create()` termina de forma anticipada; no se muestra ninguna pantalla.
- Si falla cualquiera de las dos superposiciones → la pantalla continúa en modo degradado; no se lanza ninguna excepción.
- Si falla `ui_manager.registerScreen` → se lanza `std::runtime_error` (fatal; la pantalla no puede funcionar sin el registro en UIManager).

---

## Pantalla de información

### Archivos

| Archivo | Namespace |
|---|---|
| `main/display/cnc/screens/information_screen.h` | `informationScreen` |
| `main/display/cnc/screens/information_screen.cpp` | `informationScreen` |

### API pública

```cpp
namespace informationScreen {
    void create();
}
```

### Clase base

`GenericScreen` — clase base que proporciona la pantalla LVGL, el contenedor de pantalla completa y los botones virtuales. Sin componente de menú rotatorio. Consulte [ui_core.md](ui_core.md).

---

### Botones virtuales

| Índice de botón | Función | Icono |
|:---:|---|---|
| 0 (botón 1) | Vacío | — |
| 1 (botón 2) | Vacío | — |
| 2 (botón 3) | Atrás → devuelve a `main` | `back_b` |

`onBackButtonPress` reproduce `ESP3D_BACK_BEEP`. `onBackButtonRelease` llama a `ESP3D_TRANSITION_START` con destino `ESP3DScreenType::main` (definida mediante la constante `RETURN_SCREEN`).

---

### Líneas de contenido

La pantalla representa 8 etiquetas alineadas a la izquierda apiladas verticalmente con:

```cpp
const int line_height = ESP3D_MENU_LINE_HEIGHT - 1;
```

La reducción de 1 px evita que la última línea (número de ejes) quede recortada por el borde inferior del contenedor.

**Colocación de la línea (a14):** cada etiqueta se coloca mediante `placeInfoLine()`: el ancho completo del contenedor (resuelto en tiempo de diseño, por lo que sigue la rotación del contenedor), el antiguo desplazamiento izquierdo (`ESP3D_BUTTON_VERTICAL_OFFSET`) como relleno izquierdo y derecho, una altura máxima de una línea y `LV_LABEL_LONG_DOT`, de modo que un texto largo termine en `...` en lugar de desbordar la pantalla (el modo largo necesita una altura acotada; si no, la etiqueta hace salto de línea).

| Línea | Clave de etiqueta | Origen de datos | Alternativa |
|:---:|---|---|---|
| 0 | `version` | `ESP3D_X_VERSION` (constante de tiempo de compilación) | — |
| 1 | `target_firmware` | `ESP3DValuesIndex::fw_version` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 2 | `unit` | `ESP3DValuesIndex::current_unit` (`"1"` = pulgadas, si no mm) | — |
| 3 | `communications` | `esp3dCommands.getOutputClient()` (switch + guardas de compilación) | `"???"` |
| 4 | `board_name` | `ESP3DValuesIndex::board_name` → `target_fw_info` | `ESP3D_TARGET_NAME` |
| 5 | `ui_language` | `esp3dTranslationService.translate(ESP3DLabel::language)` | — |
| 6 | `lock_state` | `ui_manager.getLockState()` | — |
| 7 | `axis_count` | `ESP3DValuesIndex::axis_count` | — |

**El firmware de destino (línea 1) y el nombre de la placa (línea 4)** usan el mismo mecanismo de alternativa en dos pasos: valor principal → `target_fw_info` → `ESP3D_TARGET_NAME`. La alternativa se activa cuando el valor está vacío o es `"?"` (aún no recibido del controlador CNC).

Todo el texto de las etiquetas se resuelve en el momento de `create()`. La pantalla es estática: los valores no se actualizan mientras está visible. Si se sale de ella y se vuelve a entrar, se mostrarán valores actualizados.

---

### Mapeo del modo de comunicación

La línea 3 se construye a partir de `esp3dCommands.getOutputClient()` con protecciones en tiempo de compilación:

| `ESP3DClientType` | Cadena mostrada | Protección |
|---|---|---|
| `serial` | `ESP3DLabel::serial` | siempre |
| `uart_ext` | `ESP3DLabel::external_module` | `#if ESP3D_UART_EXT_FEATURE` |
| `bt_serial` | `ESP3DLabel::bluetooth` | siempre |
| `bt_ble` | `ESP3DLabel::bluetooth_ble` | siempre |
| `socket_client` | `ESP3DLabel::socket_tcp` | `#if ESP3D_SOCKET_CLIENT_FEATURE` |
| `websocket_client` | `ESP3DLabel::wifi_websocket` | `#if ESP3D_WS_CLIENT_SERVICE_FEATURE` |
| predeterminado | `"???"` | — |

Consulte [esp3d_commands.md](esp3d_commands.md) para ver la implementación de `getOutputClient()`.

---

### Ciclo de vida

```
informationScreen::create()
    │
    ├── ESP3D_TRANSITION_RESET(...)
    ├── new (nothrow) GenericScreen(...)
    ├── showContainerFrame(true)
    ├── [create 8 lv_label objects with line_height stride]
    ├── ui_manager.registerScreen(information, ...)
    ├── lv_obj_add_event_cb(..., LV_EVENT_DELETE, onScreenDestroy)
    └── rotateContainer(ui_manager.getOrientationAngle())

--- back button release ---

onBackButtonRelease()
    └── ESP3D_TRANSITION_START(cleanup_timer, ..., RETURN_SCREEN=main)

cleanup_timer_cb()  [0 ms]
    └── prepareForDestruction()
            └── screen->prepareForDestruction()
        lv_timer_create(transition_timer_cb, ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb()
    └── createScreen(ESP3DScreenType::main)

onScreenDestroy(LV_EVENT_DELETE)
    ├── [emergency] prepareForDestruction() if not already called
    ├── ui_manager.unregisterScreen(information)
    └── delete information_screen_obj_instance
```

Se llama a `rotateContainer()` después de crear todos los objetos de LVGL, de modo que la transformación de orientación se aplique al contenedor ya completamente construido en una sola pasada.

---

### Seguridad de la asignación

La instancia de `GenericScreen` utiliza `new (std::nothrow)` con una comprobación explícita de nulidad/validez. En caso de fallo, `create()` elimina el objeto parcial y retorna de forma anticipada (sin lanzar ninguna excepción). La pantalla simplemente no se muestra. Si `registerScreen` falla, lanza `std::runtime_error`.

---

## Patrón de transición compartido

Ambas pantallas implementan el mismo protocolo de dos temporizadores:

```
button release  (runs inside LVGL event dispatch — nothing can be invalidated here)
    └── ESP3D_TRANSITION_START  →  creates cleanup_timer (0 ms)

cleanup_timer_cb  (next LVGL scheduler cycle — safe to invalidate objects)
    ├── prepareForDestruction()
    └── creates transition_timer (ESP3D_TRANSITION_SCREEN_DELAY_MS)

transition_timer_cb
    └── createScreen(next_screen_target)

LV_EVENT_DELETE  (LVGL tears down the old screen object)
    └── deallocate objects + unregister from UIManager
```

El temporizador de limpieza de 0 ms es obligatorio porque `prepareForDestruction()` invalida objetos de LVGL a los que el dispositivo de entrada (`indev`) puede seguir haciendo referencia durante el tick actual. Aplazarlo al siguiente ciclo de LVGL garantiza que el manejador de eventos haya regresado antes de que se toque ningún objeto.

Macros clave:

| Macro | Propósito |
|---|---|
| `ESP3D_TRANSITION_RESET` | Inicializa a cero todo el estado de la transición en `create()` |
| `ESP3D_TRANSITION_START` | Evita un doble inicio; crea `cleanup_timer` |
| `ESP3D_CLEANUP_TIMER_BODY` | Cuerpo del temporizador de 0 ms; llama a `prepareForDestruction()` y después crea `transition_timer` |
| `ESP3D_TRANSITION_TIMER_BODY` | Cuerpo del temporizador de retardo; llama a `createScreen()` |
| `ESP3D_PREPARE_DESTRUCTION_GUARD` | Guardia de idempotencia al inicio de `prepareForDestruction()` |

---

## Documentación relacionada

- [ui_core.md](ui_core.md) — clases base `GenericScreen` y `CircularMenuScreen`
- [ui_components.md](ui_components.md) — `ConnectionStatusComponent` y `FirmwareStatusComponent`
- [system_lifecycle_screens.md](system_lifecycle_screens.md) — pantalla de bienvenida y secuencia de arranque
- [settings_selection_screens.md](settings_selection_screens.md) — pantalla de ajustes (sección 0 del menú principal)
- [values.md](values.md) — sistema de suscripción de `ESP3DValues`, índice `server_status`
- [translations.md](translations.md) — claves de `ESP3DLabel` y servicio de traducción
- [activity_monitoring.md](activity_monitoring.md) — aquí se llama a `ActivityMonitoring::setup()`
- [esp3d_commands.md](esp3d_commands.md) — `getOutputClient()` se utiliza en la pantalla de información


## Documentos de diseño (repositorio)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
