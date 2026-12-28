---
title: "Pantallas del ciclo de vida del sistema"
---

# Pantallas del ciclo de vida del sistema

## Introducción

El módulo de las **pantallas del ciclo de vida del sistema** está formado por las dos pantallas que enmarcan la vida operativa del firmware: la **pantalla de inicio** que se muestra inmediatamente en el primer arranque, y la **pantalla de actualización** que se muestra siempre que se está aplicando una actualización de firmware, de recursos o de configuración desde la tarjeta SD. Ambas pantallas existen fuera del árbol de navegación habitual del flujo de trabajo de CNC: se accede a ellas de forma incondicional desde la secuencia de arranque y se salen de ellas solo cuando su misión única ha finalizado (transición a la pantalla principal o reinicio).

**Archivos fuente:**
- `main/display/screens/splash_screen.cpp`
- `main/display/screens/update_screen.cpp`

---

## Función en la secuencia de arranque general

Las dos pantallas ocupan fases distintas y sin solapamiento del ciclo de vida del dispositivo:

```mermaid
sequenceDiagram
    participant Boot as ESP3DX::begin()
    participant Update as ESP3DUpdateService
    participant UI as tft_ui_task (Core 1)
    participant Splash as splashScreen
    participant UpdateScr as updateScreen
    participant Main as main_screen / status_screen

    Boot->>Update: detect() - escanear SD en busca de archivos fw/config/resources
    alt Se encontró una actualización pendiente
        Boot->>UI: createScreen(ESP3DScreenType::update)
        UI->>UpdateScr: updateScreen::create()
        Boot->>Update: executeXxxUpdate(updateCallbackWithDisplay)
        Update-->>UpdateScr: updateCallbackWithDisplay(percent, status)
        UpdateScr-->>UI: esp3dXValues.set_value(update_progress / update_status)
        UpdateScr-->>UI: onUpdateValueChange() - actualizar la barra de progreso
        alt Éxito
            UpdateScr->>UI: showSuccess() - notifyUpdateCompletionRendered()
            Boot->>Boot: waitUpdateCompletionRendered() - esp_restart()
        else Fallo
            UpdateScr->>UI: showError() - mostrar el botón OK
            UI-->>Boot: el usuario toca OK - esp_restart()
        end
    else Sin actualización
        Boot->>UI: createScreen(ESP3DScreenType::splash)
        UI->>Splash: splashScreen::create()
        Splash->>Splash: cargar macros, iniciar temporizador de 1500 ms
        Splash->>Main: createScreen(ESP3DScreenType::main)
    end
```

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph system_lifecycle_screens["system_lifecycle_screens (este módulo)"]
        SS[splashScreen\nsplash_screen.cpp]
        US[updateScreen\nupdate_screen.cpp]
    end

    subgraph ui_core["UI Core (consulte ui_core.md)"]
        XUI[ESP3DXUi\nesp3dXui]
        UIM[UIManager\nui_manager]
        GS[GenericScreen]
    end

    subgraph common_screens["Common Screens (consulte common_screens.md)"]
        VB[VirtualButtonsComponent]
    end

    subgraph core_platform["Core Platform (consulte core_platform.md)"]
        VAL[ESP3DValues\nesp3dXValues]
        SET[ESP3DSettings\nesp3dXsettings]
        TR[ESP3DTranslationService\nesp3dTranslationService]
    end

    subgraph storage["Almacenamiento y actualización (consulte storage_and_configuration.md)"]
        UPD[ESP3DUpdateService\nesp3dUpdateService]
        MM[macroManager]
    end

    SS -->|set_current_screen| XUI
    SS -->|loadFromFile| MM
    SS -->|readByte macros_enabled| SET
    SS -->|lv_timer_create createScreen| GS

    US -->|new GenericScreen| GS
    US -->|getVirtualButtons| VB
    US -->|suscribirse / cancelar la suscripción| VAL
    US -->|set_value update_progress| VAL
    US -->|getPendingUpdate / getStatus| UPD
    US -->|updateCallbackWithDisplay| UPD
    US -->|translate| TR
    US -->|registerScreen / unregisterScreen| UIM
    US -->|waitUpdateCompletionRendered| XUI
    US -->|applyLabelStyle| UIM
```

---

## Pantalla de inicio

### Propósito

La pantalla de inicio es la primera pantalla que ve el usuario después de encender el dispositivo. Sus objetivos son:

1. Ofrecer un momento de "carga" con la marca mientras se completa la inicialización en segundo plano.
2. Cargar la lista de macros desde el archivo de la SD/Flash (`macroManager::loadFromFile`) mientras el logo está visible.
3. Pasar automáticamente a la pantalla operativa principal.

### Configuración

| Símbolo | Efecto |
|---|---|
| `ESP3D_SPLASH_DELAY` | Si vale `0`, la pantalla de inicio se **omite por completo** — `create()` llama inmediatamente a `createScreen(NEXT_SCREEN)` y devuelve el control. En caso contrario, el logo se muestra durante aproximadamente 1 500 ms. |
| `ESP3D_STARTING_SOUND` | Macro emitida al crear la pantalla correctamente; activa la melodía de inicio del zumbador. |
| `ESP3DSettingIndex::esp3d_macros_enabled` | Byte de NVS. Si está activado, se llama a `macroManager::loadFromFile()` durante la espera de la pantalla de inicio. |

### Diseño de la pantalla

```
┌─────────────────────────────────────┐
│                                     │
│                                     │
│           ┌───────────┐             │
│           │  [LOGO]   │  (centered) │
│           └───────────┘             │
│                                     │
│  Black background, no scrollbar     │
└─────────────────────────────────────┘
```

La imagen del logotipo (`logo`) se obtiene de la partición `ui_resources` en tiempo de ejecución. Su rotación se alinea con la orientación actual de la pantalla mediante `ui_manager.getOrientationAngle()`, aplicando directamente al widget de la imagen los estilos `transform_angle` / `transform_pivot` de LVGL, lo que evita rotar todo el objeto de la pantalla.

### Flujo de creación

```mermaid
flowchart TD
    A([splashScreen::create]) --> B{ESP3D_SPLASH_DELAY == 0?}
    B -- Sí --> C[createScreen NEXT_SCREEN\nsalto inmediato a main]
    B -- No --> D[lv_obj_create screen\nlv_screen_load]
    D --> E{¿pantalla anterior válida?}
    E -- Sí --> F[lv_obj_del pantalla anterior\nvTaskDelay 50 ms]
    E -- No --> G[Establecer fondo negro\nBarra de desplazamiento desactivada]
    F --> G
    G --> H[lv_image_create img\nset_src logo\nalign CENTER]
    H --> I[Leer ángulo de orientación\nEstablecer transform_pivot_x/y\nEstablecer transform_angle]
    I --> J[set_current_screen splash\nESP3D_STARTING_SOUND]
    J --> K{macros_enabled?}
    K -- Sí --> L[macroManager::loadFromFile]
    K -- No --> M[lv_timer_create 1500 ms]
    L --> M
    M --> N([Splash visible - en espera del temporizador])
    N --> O[Se dispara el temporizador: lv_timer_delete\ncreateScreen NEXT_SCREEN]
```

### Callbacks del ciclo de vida

| Callback | Disparador | Acción |
|---|---|---|
| `onDestroy` | `LV_EVENT_DELETE` sobre el objeto de la pantalla | Registra el tamaño libre del heap; llama a `ui_manager.debugPrintAllInstances()` en compilaciones de depuración. **No** realiza ninguna limpieza de recursos: esta pantalla no crea suscripciones ni asignaciones en el heap. |

### Seguridad del temporizador

El módulo se protege contra la creación reentrante de temporizadores:

```cpp
if (transition_timer) {
    lv_timer_delete(transition_timer);
    transition_timer = nullptr;
}
```

El callback del temporizador es una lambda que se elimina a sí misma (`lv_timer_delete(transition_timer)`) antes de llamar a `createScreen`, lo que evita un uso tras liberación (use-after-free) si `create()` se invoca de nuevo de forma inesperada.

---

## Pantalla de actualización

### Propósito

La pantalla de actualización gestiona la respuesta visual para todos los tipos de actualización desencadenados desde la tarjeta SD:

| Tipo de actualización | `ESP3DUpdateType` | Clave de traducción del título |
|---|---|---|
| Binario de firmware | `firmware` | `ESP3DLabel::firmware_update` |
| Partición de recursos de la UI | `resources` | `ESP3DLabel::resources_update` |
| Parches de recursos | `resource_patches` | `ESP3DLabel::resources_update` |
| Colores del tema | `theme_colors` | `ESP3DLabel::resources_update` |
| Sonidos de la UI (`/esp3dsound.ini`, a14) | `sounds` | `ESP3DLabel::resources_update` |
| INI de configuración | *(todas las demás)* | `ESP3DLabel::settings_update` |

Protegida por el indicador de funcionalidad en tiempo de compilación `ESP3D_UPDATE_FEATURE`.

### Distribución de la pantalla

```
┌──────────────────────────────────────┐
│  [Title: "Firmware Update" / ...]    │  ← title_label (montserrat_14)
│                                      │
│  ┌────────────────────────────────┐  │
│  │░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░░│  │  ← progress_bar (animated)
│  └────────────────────────────────┘  │
│                  42%                 │  ← percent_label
│                                      │
│          Please wait…                │  ← status_label
│       (or error / success msg)       │
│                                      │
│  [     ]  [    OK    ]  [     ]      │  ← VirtualButtonsComponent
│   hidden   (error only)   hidden     │
└──────────────────────────────────────┘
```

Todas las referencias de fuentes de esta pantalla se fuerzan a `lv_font_montserrat_14` —una fuente compilada en el propio binario del firmware— en lugar de las fuentes XIP personalizadas cargadas desde la partición `ui_resources`. Esto es intencional: una **actualización de recursos** borra y reescribe esa partición mientras la pantalla está activa, lo que hace que los punteros de las fuentes XIP no sean seguros. La imagen del botón OK también utiliza un símbolo compilado estáticamente, `ok_b_static`, por el mismo motivo.

### Máquina de estados

```mermaid
stateDiagram-v2
    [*] --> Created : "updateScreen.create()"

    Created --> InProgress : "updateCallbackWithDisplay(pct, status)"

    InProgress --> InProgress : "callback de progreso\nonUpdateValueChange()\nactualizar barra + etiqueta de porcentaje"

    InProgress --> Success : "ESP3DUpdateStatus.success\ncompletion_handled = true"
    InProgress --> Failed : "ESP3DUpdateStatus.failed\ncompletion_handled = true"

    Success --> Rebooting : "showSuccess()\nESP3D_SUCCESS_SOUND\nel servicio llama a esp_restart()"
    Rebooting --> [*]

    Failed --> WaitingUser : "showError()\netiqueta de estado en rojo\nESP3D_ERROR_BEEP\nse muestra el botón OK"
    WaitingUser --> Rebooting : "el usuario toca OK\nonOkButtonRelease()\nesp_restart()"
```

### Cadena de callbacks de progreso

Los llamadores externos (`ESP3DUpdateService`, que se ejecuta en el Core 0 / la tarea de arranque) informan del progreso mediante `updateCallbackWithDisplay`. La pantalla de actualización nunca toca los objetos de LVGL directamente desde el Core 0 —todas las modificaciones se enrutan a través de la cola de `ESP3DValues` y se ejecutan en el Core 1 mediante la tarea de LVGL.

```mermaid
sequenceDiagram
    participant Svc as ESP3DUpdateService (Core 0)
    participant CB as updateCallbackWithDisplay (Core 0)
    participant Val as ESP3DValues (cola segura para hilos)
    participant LVGL as Tarea LVGL (Core 1)
    participant Bar as progress_bar / percent_label / status_label

    Svc->>CB: updateCallbackWithDisplay(42, "writing...")
    CB->>Val: set_value(update_progress, "42")
    CB->>Val: set_value(update_status, "writing...")
    Note over Val: Actualizaciones en cola de forma segura
    LVGL->>Val: esp3dXValues.handle() dentro del bucle de la interfaz de usuario
    Val-->>LVGL: onUpdateValueChange(update_progress, "42")
    LVGL->>Bar: lv_bar_set_value(42, LV_ANIM_ON)
    LVGL->>Bar: lv_label_set_text("42%")
    LVGL->>LVGL: checkCompletionState()
    Note over LVGL: completion_handled guards\nagainst duplicate calls
```

### Sincronización de la secuencia de arranque

`ESP3DXUi` proporciona dos métodos basados en semáforos que se utilizan para coordinar la tarea de arranque con la tarea de LVGL:

| Método | Señalizado cuando | Consumidor |
|---|---|---|
| `waitFirstFrameRendered(timeout_ms)` | Primer ciclo de renderizado de LVGL tras la creación de la pantalla | La tarea de arranque espera antes de llamar a `executeXxxUpdate()` para garantizar que la pantalla sea visible |
| `waitUpdateCompletionRendered(timeout_ms)` | Después de que `isCompletionHandled()` sea `true` y se haya pintado el estado final | La tarea de arranque espera antes de llamar a `esp_restart()` para garantizar que el usuario vea el resultado |

`isCompletionHandled()` es el predicado público que la tarea de LVGL consulta entre ciclos de renderizado para decidir cuándo llamar a `notifyUpdateCompletionRendered()`.

### Callbacks del ciclo de vida

| Callback | Disparador | Acción |
|---|---|---|
| `onScreenDestroy` | `LV_EVENT_DELETE` en el objeto de la pantalla | Cancela la suscripción tanto a `update_progress` como a `update_status`; llama a `ui_manager.unregisterScreen`; elimina la instancia de `GenericScreen`; anula todos los punteros de los widgets. |
| `onOkButtonPress` | Pulsación del botón virtual (índice 1, centro) | Reproduce `ESP3D_SELECTION_BEEP`. |
| `onOkButtonRelease` | Liberación del botón virtual (índice 1, centro) | `esp_hal::wait(100)` y después `esp_restart()`. |

### Notas sobre la gestión de recursos

- La instancia de `GenericScreen` se reserva en el montículo con `new (std::nothrow)` para evitar una abortación en caso de fallo de asignación; el código comprueba el puntero y retorna de forma controlada en lugar de lanzar una excepción.
- `completion_handled` se restablece a `false` al inicio de cada llamada a `create()`, lo que garantiza que el indicador sea correcto incluso si la pantalla se vuelve a crear.
- Los cuatro punteros de widgets (`progress_bar`, `status_label`, `title_label`, `percent_label`) se anulan explícitamente en `onScreenDestroy` antes de que se ejecute el destructor de `GenericScreen`, lo que evita el uso de punteros obsoletos en cualquier callback de valor pendiente.

---

## Mapa de dependencias

| Dependencia | Módulo | Propósito |
|---|---|---|
| `GenericScreen` | [common_screens](common_screens.md) | Contenedor de pantalla + tira de botones virtuales |
| `VirtualButtonsComponent` | [common_screens](common_screens.md) | Barra inferior de tres botones; el botón central se muestra u oculta dinámicamente |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Registro de pantallas, aplicación de estilos, ángulo de orientación |
| `ESP3DXUi` / `esp3dXui` | [ui_core](ui_core.md) | Seguimiento de la pantalla actual; semáforos de la secuencia de arranque |
| `ESP3DValues` / `esp3dXValues` | [core_platform](Core_Platform_and_Infrastructure.md) | Bus de valores seguro para hilos que conecta las actualizaciones de progreso del núcleo 0 con las mutaciones de LVGL del núcleo 1 |
| `ESP3DSettings` / `esp3dXsettings` | [core_platform](Core_Platform_and_Infrastructure.md) | Lectura de un byte de NVS para `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [core_platform](Core_Platform_and_Infrastructure.md) | Todas las cadenas visibles para el usuario se traducen en tiempo de ejecución |
| `ESP3DUpdateService` / `esp3dUpdateService` | [storage_and_configuration](Storage_and_Configuration.md) | Consulta del tipo/estado de la actualización; recibe `updateCallbackWithDisplay` como gancho de progreso |
| `macroManager` | [cnc_shared](cnc_shared.md) | Lista de macros cargada desde un archivo durante la espera de la pantalla de inicio |
| `esp3d_log` / `esp3d_log_e` | [core_platform](Core_Platform_and_Infrastructure.md) | Registro del heap y del estado en ambas pantallas |

---

## Decisiones de diseño

### Por qué la pantalla de inicio no usa `GenericScreen`

La pantalla de inicio no tiene tira de botones, ni contenedor, ni suscripción a ningún sistema de valores. Usar `GenericScreen` añadiría una sobrecarga de memoria innecesaria durante el breve periodo de arranque, cuando la presión sobre el heap es máxima. Una pantalla `lv_obj_create(NULL)` sin más es suficiente y no genera asignaciones adicionales.

### Por qué la pantalla de actualización usa fuentes e imágenes integradas en el firmware

Durante una **actualización de la partición de recursos**, la partición flash `ui_resources` se borra y se reescribe mientras la pantalla de actualización está activa. Cualquier puntero a esa partición (fuente XIP, descriptor de imagen de `esp3d_resources.cpp`) hace referencia a una memoria que se está modificando activamente, lo que provocaría una corrupción de datos o un fallo de coherencia de la caché flash. La pantalla de actualización es la única pantalla del proyecto que:

- Sustituye `ui_manager.applyLabelStyle()` con una referencia fija a `lv_font_montserrat_14` (compilada en el ELF del firmware).
- Usa un símbolo de imagen `ok_b_static` compilado estáticamente (generado en `res_320_240/ok_b_static.c` o `res_480_320/ok_b_static.c` en tiempo de compilación).

Consulte `docs/ui_resources/development.md` para conocer el formato binario de la partición `ui_resources` y sus mecanismos de actualización.

### Por qué las actualizaciones de progreso pasan por `ESP3DValues`

La actualización se ejecuta en el núcleo 0 (la tarea de arranque), mientras que todas las mutaciones de objetos LVGL deben ocurrir en el núcleo 1 (la tarea de LVGL) para cumplir la restricción de un solo hilo de LVGL. Publicar valores a través de `ESP3DValues` proporciona una FIFO segura para hilos que se consume con `esp3dXValues.handle()` dentro del bucle de la tarea de LVGL, lo que elimina cualquier mutex explícito o `xTaskNotify` en el código de la pantalla. Consulte `docs/architecture/screens_architecture.md` para conocer el modelo de hilos más amplio de LVGL.

### Control de finalización (`completion_handled`)

`checkCompletionState()` se llama en cada invocación de `onUpdateValueChange`. Sin la protección `completion_handled`, una ráfaga rápida de callbacks de progreso cerca del 100 % (seguida de una actualización de estado final) podría invocar `showSuccess()` o `showError()` varias veces, corrupto el estado del widget o provocando un doble `esp_restart()`.


## Documentos de diseño (repositorio)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
