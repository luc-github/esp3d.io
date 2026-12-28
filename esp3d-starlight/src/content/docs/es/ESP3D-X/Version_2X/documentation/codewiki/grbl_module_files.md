---
title: "grbl_module_files"
---

# grbl_module_files

## Descripción general

El módulo `grbl_module_files` implementa la **pantalla de archivos** para el destino de firmware GRBL CNC. Proporciona una interfaz controlada por pantalla táctil y codificador para explorar la **tarjeta SD local del mando**, lanzar trabajos de G-code, gestionar macros, renombrar archivos y eliminar archivos.

> **Distinción de GRBL**: A diferencia de FluidNC (véase [fluidnc_module_files.md](fluidnc_module_files.md)), GRBL no expone ninguna tarjeta SD ni protocolo de listado de archivos en el lado del firmware. Por lo tanto, todas las operaciones de archivos se dirigen a la tarjeta SD del propio mando, y los trabajos se transmiten línea por línea desde el host de G-code en lugar de activarse de forma remota.

**Archivo fuente**: `main/display/cnc/grbl/screens/files_screen.cpp`  
**Espacio de nombres**: `filesScreen`  
**Módulo padre**: [grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## Tabla de contenidos

1. [Propósito y alcance](#propósito-y-alcance)
2. [Descripción general de la arquitectura](#descripción-general-de-la-arquitectura)
3. [Estructuras de datos clave](#estructuras-de-datos-principales)
4. [Diagrama de interacción de componentes](#diagrama-de-interacción-de-los-componentes)
5. [Subsistema de escaneo asíncrono de archivos](#subsistema-de-análisis-asíncrono-de-archivos)
6. [Modos de acción de archivos](#modos-de-acción-sobre-archivos)
7. [Ciclo de vida de la pantalla](#ciclo-de-vida-de-la-pantalla)
8. [Flujo de navegación y transición](#flujo-de-navegación-y-transición)
9. [Flujo de datos](#flujo-de-datos)
10. [Máquina de estados](#máquina-de-estados)
11. [Patrones de seguridad de memoria](#patrones-de-seguridad-de-memoria)
12. [Dependencias](#dependencias)
13. [Módulos relacionados](#módulos-relacionados)

---

## Propósito y alcance

`grbl_module_files` es responsable de:

| Responsabilidad | Detalles |
|---|---|
| **Exploración de la SD** | Lista archivos y directorios de la SD local del mando mediante `globalFs` |
| **Lanzamiento de trabajos** | Transmite archivos G-code línea por línea a GRBL mediante `gcodeHostService.addStream()` |
| **Filtrado de extensiones** | Acepta solo los archivos que coinciden con la lista de extensiones configurada (ajuste NVS `esp3d_files_extensions`) |
| **Navegación de directorios** | Navega hacia subdirectorios y de vuelta al padre con seguimiento de ruta en tiempo real |
| **Operaciones de archivos** | Renombrar y eliminar archivos (los directorios solo permiten navegación) |
| **Gestión de macros** | Marca/desmarca archivos como macros mediante `macroManager`; guarda al salir del modo o de la pantalla |
| **Cambio de modo de acción** | Alterna entre cuatro modos de operación mediante el interruptor de hardware o la zona táctil inferior |
| **Escaneo asíncrono** | Ejecuta el bucle `readdir` de la SD en una tarea FreeRTOS separada para que el spinner de LVGL siga animado |

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "LVGL Task (Core 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n(sondeo de 250 ms)"]
        DISPLAY["display_file_list()"]
        BUTTONS["Callbacks de botones / interruptores"]
        HANDLERS["Manejadores de acciones de archivo"]
    end

    subgraph "Scan Task (cualquier core)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n(opendir / readdir / stat)"]
    end

    subgraph "Shared State (indicadores volátiles)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n(escrito por la tarea de escaneo)"]
        ENTRIES["file_entries_\n(propiedad de la tarea LVGL)"]
    end

    subgraph "Capa de interfaz"
        LMS["ListMenuScreen"]
        SPINNER["Indicador de carga\n+ etiqueta de estado"]
        FOOTER["Pie de página\n(indicador de modo de acción)"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

El diseño aplica una **separación estricta de dos hilos**:

- La **tarea de exploración** escribe únicamente en `staging_entries_` y en variables de bandera volátiles.
- La **tarea de LVGL** lee `staging_entries_` solo después de que se establece `scan_completed` (transferencia secuenciada) y a continuación lo intercambia atómicamente en `file_entries_`.
- Las llamadas a widgets de LVGL **nunca** se hacen desde la tarea de exploración.

---

## Estructuras de datos principales

### `FileEntry`

Representa un único elemento de la lista de archivos.

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

Las entradas `Info` y `Error` se marcan como no seleccionables mediante `ui_manager.tagListNodeNonSelectable()` para que el usuario no pueda actuar sobre ellas por accidente.

### `FileListState`

Da seguimiento al ciclo de vida de la exploración asíncrona, visible solo para la tarea de LVGL:

| Estado | Significado |
|---|---|
| `Idle` | No hay ninguna exploración en curso, o la lista se ha vaciado explícitamente |
| `Done` | Exploración completada con éxito; `file_entries_` está rellena |
| `Error` | La exploración ha fallado (no hay tarjeta SD, o error al abrir el directorio) |

### `FileActionMode`

Controla lo que ocurre cuando se selecciona una entrada de archivo o se pulsa el botón OK:

| Valor | Pos. del interruptor | Símbolo | Acción |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | Lanzar el trabajo mediante el host gcode |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | Mostrar la información del archivo / alternar la marca de macro |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | Abrir la pantalla de entrada para renombrar |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | Confirmar y eliminar el archivo |

El modo activo se refleja siempre en el texto del pie de página (símbolo + etiqueta traducida).

### Variables de estado de la exploración asíncrona

| Variable | Escrita por | Leída por | Función |
|---|---|---|---|
| `staging_entries_` | tarea de exploración | tarea de LVGL (tras la transferencia) | Búfer intermedio de la exploración |
| `file_entries_` | solo la tarea de LVGL | solo la tarea de LVGL | Lista activa, mostrada en pantalla |
| `scan_completed` *(volatile)* | tarea de exploración | tarea de LVGL | Señal de finalización |
| `scan_result_valid` *(volatile)* | tarea de exploración | tarea de LVGL | Indica si la exploración se ha completado con éxito |
| `scan_cancel_requested` *(volatile)* | tarea de LVGL | tarea de exploración | Señal de detención cooperativa |
| `scan_error` *(volatile)* | tarea de exploración | tarea de LVGL | Tipo de error en caso de fallo |
| `scan_entries_count` *(volatile)* | tarea de exploración | tarea de LVGL | Contador en tiempo real para la etiqueta del spinner |
| `pending_rescan` | tarea de LVGL | tarea de LVGL (temporizador) | Indica que hay que volver a explorar tras una cancelación cooperativa |

---

## Diagrama de interacción de los componentes

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "Capa base de la interfaz de usuario"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "Pantallas compartidas de CNC"
        SS["statusScreen\n(destino de transición)"]
        MS["mainScreen\n(destino de retorno)"]
        MM["macroManager"]
    end

    subgraph "Servicios de plataforma"
        GFS["globalFs\n(acceso local a SD)"]
        GHS["gcodeHostService\n(transmisión de trabajos)"]
        XS["esp3dXsettings\n(extensiones, indicador de macros)"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "posee" --> LMS
    FS -- "posee" --> VB
    FS -- "muestra modal" --> MBS
    FS -- "muestra modal" --> IS
    FS -- "transiciona a" --> SS
    FS -- "transiciona a" --> MS
    FS -- "cargar / guardar / alternar" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## Subsistema de análisis asíncrono de archivos

El subsistema de análisis reproduce el patrón establecido por `languages_screen`, pero añade **cancelación cooperativa** para gestionar una navegación rápida por directorios sin finalizar a la fuerza una tarea que pueda mantener bloqueada el sistema de archivos.

```mermaid
sequenceDiagram
    participant LVGL as Tarea LVGL
    participant TIMER as scan_check_timer (250 ms)
    participant TASK as file_scan_task (FreeRTOS)
    participant FS as globalFs (SD)

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: ocultar botones, mostrar spinner
    LVGL->>LVGL: crear scan_check_timer
    LVGL->>TASK: launch_scan_task()

    loop bucle readdir
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: comprobar scan_cancel_requested
        TASK->>TASK: añadir la entrada a staging_entries_
        TASK->>TASK: actualizar scan_entries_count (volatile)
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop cada 250 ms
        TIMER->>TIMER: comprobar el indicador scan_completed
        alt el escaneo sigue en marcha
            TIMER->>LVGL: actualizar la etiqueta del spinner con scan_entries_count
        else escaneo finalizado
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: mostrar botones
            alt resultado válido
                TIMER->>LVGL: sustituir staging_entries_ → file_entries_
                TIMER->>LVGL: display_file_list()
            else error
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### Flujo de cancelación cooperativa

Cuando el usuario entra en un subdirectorio mientras todavía se está ejecutando un análisis:

```mermaid
flowchart TD
    A[El usuario navega por el directorio] --> B{scan_task_handle != nullptr?}
    B -- Sí --> C["scan_cancel_requested = true\npending_rescan = true"]
    C --> D["La tarea de exploración sale del bucle readdir\nen la comprobación de la siguiente iteración"]
    D --> E["scan_completed = true\n(la tarea se elimina a sí misma)"]
    E --> F["scan_check_timer se activa: scan_completed"]
    F --> G{pending_rescan?}
    G -- Sí --> H["pending_rescan = false\nlaunch_scan_task() para la nueva ruta"]
    H --> I["Se reanuda el sondeo de 250 ms"]
    G -- No --> J["Ruta de visualización normal"]
    B -- No --> K["launch_scan_task() inmediatamente"]
```

> **¿Por qué cooperativa y no forzada?** `vTaskDelete` sobre una tarea a mitad de `accessFS` podría dejar el mutex del sistema de archivos retenido y provocar un interbloqueo en futuros accesos a la SD. La tarea comprueba `scan_cancel_requested` por sí misma, cierra el directorio limpiamente y después termina.

---

## Modos de acción sobre archivos

La selección del modo se activa mediante eventos del interruptor de hardware (`LV_EVENT_SWITCH_PRESSED`) o, cuando `ESP3D_HARDWARE_SWITCH_FEATURE` no está definido, mediante una zona de pie de página táctil que recorre los cuatro estados.

```mermaid
stateDiagram-v2
    [*] --> Process_file : inicial (posición del interruptor 0)
    Process_file --> Set_as_macro : interruptor → 1
    Set_as_macro --> Rename_file : interruptor → 2
    Rename_file --> Delete_file : interruptor → 3
    Delete_file --> Process_file : el interruptor vuelve → 0

    Set_as_macro --> Process_file : switch → 0\n(saves dirty macros first)
    Rename_file --> Process_file : interruptor → 0
    Delete_file --> Process_file : interruptor → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        se llama en cualquier salida si isDirty()
    end note
```

### Comportamiento según el modo al hacer clic en un archivo

```mermaid
flowchart TD
    CLICK["Entrada de archivo pulsada\no botón OK pulsado"] --> TYPE{¿Tipo de entrada?}
    TYPE -- Padre --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- Dir --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- Archivo --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{¿Ajuste macros_enabled?}
    INFO_CHECK -- habilitado --> INFO_ACTION["Diálogo InformationWithAction\n(botón de alternancia de macro + OK)"]
    INFO_CHECK -- deshabilitado --> INFO_SIMPLE["Diálogo de información simple\n(ruta + tamaño, solo OK)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- éxito --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ transición a status_screen"]
    CONFIRM_LAUNCH -- fallo --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- éxito --> UPDATE_LIST["Remove from file_entries_\nRebuild display in-place\nRestore focus index"]
    CONFIRM_DEL -- fallo --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- éxito --> RESORT["Update entry name\nRe-sort file_entries_\nFind new position\nRestore focus"]
```

### Matriz de operaciones: directorio frente a archivo

| Operación | Archivo | Directorio | Padre (`..`) |
|---|---|---|---|
| Procesar (ejecutar trabajo) | ✅ Confirmación → stream | ❌ Pitido de error | ❌ |
| Establecer como macro | ✅ Diálogo de información + alternar | ❌ Pitido de error | ❌ |
| Renombrar | ✅ Pantalla de entrada de texto | ❌ Pitido de error | ❌ |
| Eliminar | ✅ Confirmación → eliminar | ❌ Pitido de error | ❌ |
| Clic (en cualquier modo) | Según el modo anterior | ✅ Navegar dentro | ✅ Salir |

---

## Ciclo de vida de la pantalla

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{¿redirect_target_ está establecido?}

    B -- Sí --> REDIRECT["createScreen(redirect_target_)\naplazado mediante lv_timer 0 ms\nrestablecer redirect_target_"]
    B -- No --> C["Restablecer estado de transición\nLeer esp3d_files_extensions\nLeer posición del interruptor"]

    C --> D["Construir initial_entries: Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{¿Interruptor de hardware\ndisponible?}
    TOUCH_CHECK -- No --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n(el táctil recorre 4 modos)"]
    TOUCH_CHECK -- Sí --> FORCE_FOOTER["forceFooterDisplay(true)\n(modo interruptor de hardware)"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["Registrar onScreenDestroy (LV_EVENT_DELETE)\nRegistrar switch_event_cb (LV_EVENT_SWITCH_PRESSED)"]
    H --> I["onScreenCreated()\nactualizar el pie de página para el modo inicial"]

    I --> J{¿file_entries_ está vacío?}
    J -- Sí --> K["lv_timer (retraso de 500 ms)\n→ start_sd_listing()"]
    J -- No --> L["display_file_list()\n(reutilizar la lista preservada)"]

    K --> M["Escaneo asíncrono → scan_check_timer_cb → display_file_list()"]

    DESTROY["Atrás / trabajo lanzado / externo"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\nEliminar scan_check_timer\nDestruir el spinner\nQuitar los callbacks de eventos\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### Invariante clave del ciclo de vida

`file_entries_` **nunca se limpia** en `prepareForDestruction()`. La lista persiste entre transiciones modales (diálogo de confirmación → cancelar → volver a la pantalla de archivos), de modo que la posición de desplazamiento del usuario y el contenido del archivo se conservan sin un nuevo escaneo costoso. La lista solo se limpia por:

| Disparador | Función |
|---|---|
| El usuario hace clic en el botón **Refresh** | `onRefreshButtonRelease()` |
| Comienza un nuevo escaneo (incluido después de navegar por directorios) | `start_sd_listing()` |

---

## Flujo de navegación y transición

```mermaid
flowchart LR
    MAIN["main_screen"] -- "Elemento de menú Archivos" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "Botón Atrás" --> MAIN
    FILES -- "Trabajo lanzado correctamente" --> STATUS["status_screen\n(JobStatus / Modo de control)"]
    FILES -- "Renombrar archivo" --> INPUT["input_screen\n(texto, máx. 255 caracteres)"]
    INPUT -- "OK / Cancelar" --> FILES
    FILES -- "Confirmar lanzar / eliminar\nInformación del archivo / Error" --> MSGBOX["message_box_screen"]
    MSGBOX -- "OK / Cancelar / Acción" --> FILES
    FILES -- "redirect_target_ set" --> TARGET["any target screen\n(deferred 0 ms timer)"]
```

El mecanismo `redirect_target_` permite que otras pantallas soliciten una redirección posterior a los archivos: `setRedirectTarget(target)` almacena el destino; `create()` lo detecta, restablece el indicador y programa `createScreen(target)` mediante un `lv_timer` de retardo cero. Esto evita llamadas de creación anidadas.

---

## Flujo de datos

```mermaid
flowchart TD
    SD[("Local SD Card\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n(scan task)"]
    STAGING -->|intercambio tras scan_completed| ENTRIES["file_entries_\n(LVGL task)"]
    ENTRIES -->|ordenación + entrada Parent opcional| DISPLAY_LIST["display_entries (estático local)"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → widget de lista de LVGL"]
    LMS -->|callback displayFileItem| ROWS["Rendered rows\n(icon + label)"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|¿Mostrar el icono de macro?| ROWS
    MACROS["macroManager\n(JSON en SD)"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|clic en archivo / botón OK| HANDLER["Manejador de acciones"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ GRBL por serie / BT / USB"]
    HANDLER -->|"rename() / remove()"| SD
```

### Filtrado de extensiones

`esp3d_files_extensions` contiene una lista delimitada por punto y coma (p. ej., `gcode;gco;nc;tap;txt`). La tarea de exploración llama a `hasValidExtension()` para cada entrada `DT_REG` mediante **coincidencia exacta de tokens** con puntos y coma centinela, lo que evita coincidencias parciales (p. ej., `g` no coincidiría con `gco`). La comparación no distingue entre mayúsculas y minúsculas. El valor especial `*` omite el filtrado y acepta todos los archivos.

### Orden de clasificación de las entradas

Tras completarse el escaneo, `file_entries_` se ordena con `compareFileEntries()`:

1. `Parent` siempre primero
2. `Error` / `Info` en segundo lugar (conserva el orden de inserción)
3. `File` antes que `Dir` (los archivos son el contenido principal)
4. Dentro del mismo tipo: orden alfabético sin distinguir mayúsculas y minúsculas (`strcasecmp`)

---

## Máquina de estados

### Estado de pantalla completa

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer (éxito)
    Scanning --> ShowingError : scan_check_timer (fallo de SD)
    Scanning --> CancelPending : navegación rápida de directorios durante el escaneo
    CancelPending --> Scanning : pending_rescan → relanzamiento para nueva ruta
    Displaying --> Modal : acción de archivo (confirmar / renombrar / información)
    Modal --> Displaying : modal descartado (lista de archivos conservada)
    ShowingError --> Scanning : Botón Actualizar
    Displaying --> Scanning : Botón Actualizar o navegación de directorios
    Displaying --> [*] : Botón Atrás o trabajo lanzado
    ShowingError --> [*] : Botón Atrás
```

### Actualización de eliminación en el sitio

En lugar de volver a escanear tras una eliminación correcta, el módulo realiza una actualización local optimista para evitar la latencia de un reescaneo completo de la SD:

```mermaid
flowchart LR
    DEL_OK["El borrado en SD se realiza correctamente"] --> REMOVE["Borrar la entrada de file_entries_"]
    REMOVE --> REBUILD["Rebuild display_entries\n(with Parent if not at root)"]
    REBUILD --> CLAMP["Clamp pending_job_selection_index\nto new list size"]
    CLAMP --> UPDATE["updateItemList() → lista de LVGL"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

Se utiliza el mismo enfoque para el renombrado: la entrada se actualiza en `file_entries_`, la lista se vuelve a ordenar, se localiza la nueva posición del archivo renombrado y se actualiza `pending_job_selection_index` en consecuencia.

---

## Patrones de seguridad de memoria

El módulo está pensado para un ESP32 con una DRAM muy limitada. Se aplican varias medidas de protección:

### Protección del heap en la tarea de escaneo

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

Si el heap interno libre cae por debajo de este umbral durante el bucle `readdir`, el escaneo se detiene de forma anticipada con las entradas recogidas hasta el momento. La etiqueta del spinner refleja el recuento parcial; la interfaz se comporta de forma idéntica a la finalización normal de un escaneo.

### Puntos de captura de `std::bad_alloc`

Cada `std::vector::emplace_back()` o `insert()` ejecutado en la tarea de LVGL se envuelve en `try/catch(const std::exception &e)`. Si la asignación falla, se conserva la lista parcial existente, o la ruta de lista vacía muestra una fila "No files" traducida, en lugar de propagarse a `std::terminate` (que reinicia la placa).

### `new (std::nothrow)` con verificación de nulo para el objeto de pantalla

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### Búferes estáticos para asignaciones recurrentes

`display_entries`, `initial_entries` y `message_entries` se declaran `static` dentro de sus funciones para evitar asignaciones repetidas en el heap en cada actualización de la lista, siguiendo la disciplina de memoria embebida de ESP32 definida en las reglas de codificación del proyecto.

---

## Dependencias

### Dependencias en tiempo de ejecución

| Componente | Uso |
|---|---|
| `ListMenuScreen` | Clase base de pantalla que aloja la lista desplazable, los botones virtuales y el pie de página |
| `VirtualButtonsComponent` | Tres botones: OK/Set, Refresh, Back; `getSwitchPosition()` para el modo inicial |
| `messageBoxScreen` | Diálogos `show_confirmation`, `show_information`, `show_error`, `InformationWithAction` |
| `inputScreen` | `show_text_input()` para renombrar archivos (máximo 255 caracteres) |
| `statusScreen` | Destino de la transición tras el lanzamiento del trabajo; `setInitialState(JobStatus, Control)` se llama antes de la transición |
| `mainScreen` | Destino de la navegación hacia atrás |
| `macroManager` | `isMacro()`, `toggleMacro()`, `isDirty()`, `saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)`: transmite el archivo G-code a GRBL |
| `globalFs` | `accessFS`, `opendir`, `readdir`, `closedir`, `releaseFS`, `stat`, `rename`, `remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`, `readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | Todas las cadenas visibles para el usuario |
| `UIManager` | `registerScreen`, `unregisterScreen`, `getComponent`, `tagListNodeNonSelectable`, `getOrientationAngle` |
| `esp3d_task_create_unpinned` | Crea la tarea FreeRTOS de exploración (pila de 4096 bytes, prioridad idle+1) |
| Temporizadores de LVGL | `lv_timer_create` para el sondeo de exploración (250 ms), la transición, la limpieza y el inicio diferido (500 ms) |

### Protecciones de funciones en tiempo de compilación

| Macro | Efecto cuando **no** está definida | Efecto cuando **está** definida |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Zona de acciones del pie de página habilitada; la pantalla táctil recorre 4 modos | El interruptor de hardware controla únicamente los cambios de modo; el pie de página es solo de visualización |

---

## Cambios en a14

- **Comparador de ordenación corregido.** `std::sort` requiere un orden débil estricto (`compare(x, x)` debe ser false). El `return true` anticipado anterior para las entradas Parent / Error / Info lo rompía cuando se comparaban dos de esas entradas (comportamiento indefinido, posible bloqueo). Ahora las entradas se ordenan primero por rango: Parent, después Error / Info, después los archivos y después los directorios; Parent / Error / Info son equivalentes entre sí.

---

## Módulos relacionados

| Módulo | Relación |
|---|---|
| [grbl_module.md](grbl_module.md) | Módulo padre que agrupa todas las pantallas y componentes específicos de GRBL |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` dirige a `filesScreen::create()` |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | Componente hermano; comparte el contexto de conexión de transporte de GRBL |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | Pantalla hermana del módulo GRBL a la que se navega desde el mismo menú |
| [fluidnc_module_files.md](fluidnc_module_files.md) | Contrapartida de FluidNC: utiliza eventos de archivo del lado del firmware (`onFileEntryUpdate`) en lugar de una tarea local de exploración de SD |
| [common_screens.md](common_screens.md) | Proporciona `ListMenuScreen`, `inputScreen`, `messageBoxScreen`: todos ellos utilizados por este módulo |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `ListMenuComponent`, `PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | Pantallas CNC compartidas: `statusScreen`, `macrosScreen`, `mainScreen`, `macroManager` |


## Documentos de diseño (repositorio)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
