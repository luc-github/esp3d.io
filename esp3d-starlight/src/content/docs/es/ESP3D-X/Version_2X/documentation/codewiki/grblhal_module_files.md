---
title: "Módulo de la pantalla de archivos grblHAL"
---

# Módulo de la pantalla de archivos grblHAL

El **grblHAL Files Screen** (`grblhal_module_files`) implementa el explorador de archivos de la tarjeta SD para destinos de firmware de mando CNC que se comunican con un controlador [grblHAL](https://github.com/grblHAL). Es el equivalente específico de grblHAL de las pantallas homólogas de los módulos FluidNC y Grbl, pero difiere fundamentalmente en cómo se obtiene y se navega el árbol de archivos:

- **grblHAL lista toda la tarjeta SD de forma plana y recursiva** en una única petición `$F` — no se emiten entradas `[DIR:]`. La respuesta es una secuencia de líneas `[FILE:/absolute/path.ext|SIZE:n]` finalizada por un centinela `[FILE_LIST_END]` sintetizado.
- **Toda la navegación de directorios se realiza de forma local** en el mando CNC tras el único escaneo inicial. No se envían nuevas consultas por directorio al controlador.
- El protocolo SD de grblHAL **no admite el renombrado**; por lo tanto, la cuarta posición del interruptor de 4 posiciones repite *Ejecutar* en lugar de exponer una acción de renombrado.

---

## Tabla de contenidos

1. [Posición del módulo en el sistema](#1-posición-del-módulo-en-el-sistema)
2. [Estructura de archivos](#2-estructura-de-archivos)
3. [Descripción general de la arquitectura](#3-descripción-general-de-la-arquitectura)
4. [Estructuras de datos principales](#4-estructuras-de-datos-principales)
5. [Máquinas de estados](#5-máquinas-de-estados)
6. [Protocolo SD de grblHAL](#6-protocolo-sd-de-grblhal)
7. [Flujo de listado de archivos](#7-flujo-de-listado-de-archivos)
8. [Navegación local de directorios](#8-navegación-por-directorios-locales)
9. [Modos de acción de archivos](#9-modos-de-acción-de-archivo)
10. [Interacciones entre componentes](#10-interacciones-entre-componentes)
11. [Referencia de funciones clave](#11-referencia-de-funciones-clave)
12. [Estrategia de seguridad de memoria](#12-estrategia-de-seguridad-de-memoria)
13. [Dependencias](#13-dependencias)

---

## 1. Posición del módulo en el sistema

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>(pantallas CNC compartidas)"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>(módulo actual)"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

La pantalla de archivos pertenece al subárbol `grblhal_module` dentro de `UI_Framework_&_Screens`. La crea el router de pantallas ([grblhal_module_screen_router.md](grblhal_module_screen_router.md)) y comparte la infraestructura común de CNC (pantalla de estado, gestor de macros, cuadro de mensajes) mediante [cnc_shared.md](cnc_shared.md).

---

## 2. Estructura de archivos

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← entire module (namespace filesScreen)
    ├── FileEntry           data structure for display rows
    ├── RawFile             flat-listing record from $F
    ├── FileListState       enum – async listing state machine
    ├── FileActionMode      enum – 4-position switch actions
    ├── build_current_view()  local tree navigation
    ├── process_listing_line() line parser for $F output
    └── compareFileEntries()  sort comparator
```

Todo vive dentro del **espacio de nombres `filesScreen`**, con enlace interno estático. No hay ninguna cabecera pública: la pantalla se alcanza exclusivamente a través de `createScreen(ESP3DScreenType::files)`, que despacha el router de pantallas.

---

## 3. Descripción general de la arquitectura

```mermaid
graph LR
    subgraph "grblHAL Controlador"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "Integración del firmware de CNC"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL target)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["Flat Listing\nall_files_ (RawFile[])"]
        VIEW["Current View\nfile_entries_ (FileEntry[])"]
        NAV["Local Navigation\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["Watchdog Timer\n(10 s stall detection)"]
    end

    subgraph "Capa de interfaz de usuario"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["Indicador de carga"]
        MSGBOX["messageBoxScreen\n(confirmar/cancelar)"]
        MACROS["macroManager\n(cnc_shared)"]
        STATUS["statusScreen\n(cnc_shared)"]
    end

    CTRL -->|"$F líneas de salida"| HANDLER
    HANDLER -->|"firmware_file_entry\ncallback"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"reconstrucción local"| BUILD
    BUILD -->|"rellena"| VIEW
    NAV -->|"filtro de prefijo de ruta"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"atasco detectado"| VIEW
    LMS -->|"clic en el elemento"| MSGBOX
    MSGBOX -->|"confirmar lanzamiento"| CTRL
    MSGBOX -->|"confirmar eliminación"| CTRL
    LMS -->|"clic en el elemento"| MACROS
    MSGBOX -->|"lanzamiento confirmado"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### Decisiones arquitectónicas clave

| Decisión | Justificación |
|---|---|
| Un único escaneo de `$F`, navegación local | grblHAL emite todo el árbol de una sola vez; no existe ningún comando por directorio |
| La lista maestra `RawFile` se mantiene en memoria | Permite recorrer subdirectorios de forma instantánea, sin viajes de ida y vuelta al controlador |
| El centinela `[FILE_LIST_END]` | La línea `"ok"` de grblHAL es interceptada por el manejador de gcode, que sintetiza este marcador; la pantalla se apoya en el centinela, no en analizar `"ok"` |
| Sin acción de renombrar en la posición 3 | El protocolo `$F` no tiene comando de renombrado; la posición 3 del interruptor repite *Ejecutar* |
| Temporizador de vigilancia (10 s) | Protege contra el caso en que el controlador no emita el centinela de fin de lista |

---

## 4. Estructuras de datos principales

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

El **listado plano maestro**: una entrada por cada archivo informado por `$F`. Se rellena una vez por escaneo. La navegación por directorios no vuelve a tocar el controlador; `build_current_view()` deriva el árbol visible a partir de este vector.

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

La **lista de visualización** del directorio actual. La reconstruye `build_current_view()` cada vez que el usuario entra o sale de un directorio. El gestor de la interfaz marca las filas `Info` y `Error` como no seleccionables.

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

Se corresponde directamente con la posición del interruptor físico de 4 posiciones. En hardware solo táctil, las posiciones 0–2 se emulan (la posición 3 se suprime).

---

## 5. Máquinas de estados

### 5.1 Máquina de estados de listado de archivos (`FileListState`)

```mermaid
stateDiagram-v2
    [*] --> Idle : módulo cargado

    Idle --> Collecting : start_sd_listing()\n$F enviado al controlador
    Collecting --> Done : [FILE_LIST_END] recibido\nfinalize_listing()
    Collecting --> Error : [MSG:ERR:...] recibido\no estado de error del firmware
    Collecting --> Timeout : se dispara el watchdog (bloqueo de 10 s)\nsin nuevas entradas

    Done --> Collecting : el usuario pulsa Refresh\nstart_sd_listing() de nuevo
    Error --> Collecting : el usuario pulsa Refresh
    Timeout --> Collecting : el usuario pulsa Refresh

    Done --> [*] : pantalla destruida
    Error --> [*] : pantalla destruida
    Timeout --> [*] : pantalla destruida
```

| Estado | Significado |
|---|---|
| `Idle` | Estado inicial, aún no se ha iniciado ningún escaneo |
| `Collecting` | Recepción de líneas `[FILE:...]` de `$F`; `listing_active = true` |
| `Done` | Listado completo recibido; `all_files_` es la fuente autorizada |
| `Error` | Error de montaje de la tarjeta SD o estado de error del firmware recibido |
| `Timeout` | El watchdog se activó; sin progreso durante 10 segundos consecutivos |

### 5.2 Lógica del temporizador de watchdog

El watchdog se activa cada **1 segundo** (`WATCHDOG_INTERVAL_MS = 1000`). Compara `total_entries_processed` con `last_entry_count`. Si permanece sin cambios durante `MAX_STALL_COUNT = 10` ciclos consecutivos (10 segundos), el listado se aborta con un estado `Timeout`.

```mermaid
flowchart TD
    TICK["Watchdog tick\n(every 1 s)"]
    CHECK{"total_entries_processed\n== last_entry_count?"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10?"}
    ABORT["list_state = Timeout\nlisting_active = false\nshow error message\nshow buttons"]

    TICK --> CHECK
    CHECK -- Sí --> INC --> LIMIT
    CHECK -- No --> RESET
    LIMIT -- Sí --> ABORT
    LIMIT -- No --> TICK
```

---

## 6. Protocolo SD de grblHAL

### 6.1 Comandos

| Comando | Propósito |
|---|---|
| `$F` | Lista todos los archivos de forma recursiva, en formato plano, con rutas absolutas |
| `$F=<absolute-path>` | Ejecuta (transmite) un archivo |
| `$FD=<absolute-path>` | Elimina un archivo |

> **Nota:** No se admite el renombrado. Por lo tanto, la tercera posición del interruptor de 4 posiciones (índice 3) repite la acción *Run*.

### 6.2 Formato de la respuesta de listado

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- Cada línea comienza con `[FILE:` y contiene la **ruta absoluta completa** (sin entradas `[DIR:]` separadas).
- El segmento `|SIZE:n` es opcional, aunque normalmente está presente.
- El centinela `[FILE_LIST_END]` lo **sintetiza el gestor de gcode** (`esp3d_gcode_handler_service` para el destino grblHAL) cuando detecta el `"ok"` que termina el comando `$F`. La pantalla en sí nunca analiza las líneas `"ok"` sin procesar.

### 6.3 Detección de errores

```
[MSG:ERR: Failed to mount device]
```

Detectado por `is_error_message()`. Provoca una transición inmediata al estado `Error`, vaciando tanto `all_files_` como `file_entries_`.

### 6.4 Canal de análisis

```mermaid
flowchart LR
    LINE["Raw line from\nfirmware_file_entry callback"]
    EM{"¿is_end_marker()?"}
    ERR{"¿is_error_message()?"}
    FILE{"¿is_file_entry()?"}
    IGNORE["Ignorar línea"]

    LINE --> EM
    EM -- Sí --> FINALIZE["finalize_listing()"]
    EM -- No --> ERR
    ERR -- Sí --> ERRHANDLER["Error state\nclear lists\nshow error UI"]
    ERR -- No --> FILE
    FILE -- Sí --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"heap libre\n>= 30 KB?"}
    MEMCHECK -- Sí --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- No --> FINALIZE
    FILE -- No --> IGNORE
```

---

## 7. Flujo de listado de archivos

La secuencia completa desde la creación de la pantalla hasta obtener una lista de archivos poblada:

```mermaid
sequenceDiagram
    participant UI as Tarea de LVGL / interfaz
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: suscribirse a firmware_file_entry
    Screen->>Screen: suscribirse a firmware_status
    Screen->>ListUI: crear con el marcador de posición "Loading..."
    Screen->>Screen: lv_timer (retraso de 500 ms)
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: ocultar los botones de acción
    Screen->>ListUI: create_loading_spinner()

    loop Para cada línea [FILE:...]
        Handler->>Values: asignar firmware_file_entry = line
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: extraer ruta + tamaño
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: etiqueta de update_scan_status()
    end

    Handler->>Values: establecer firmware_file_entry = "[FILE_LIST_END]"
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: rellena file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: mostrar botones de acción
```

### Persistencia de la lista maestra

`all_files_` **no se limpia al destruir la pantalla ni en las transiciones de messageBox**. Esto significa:
- Al volver de un cuadro de diálogo de confirmación, la lista existente se vuelve a mostrar de inmediato sin un nuevo escaneo.
- `all_files_` solo se limpia de forma explícita mediante `start_sd_listing()` (nuevo escaneo) o ante un error de SD.

---

## 8. Navegación por directorios locales

### 8.1 Modelo

```mermaid
graph TD
    ROOT["/ (raíz)\nall_files_ filtrado a los hijos directos"]
    D1["/subdir\narchivos + más subdirectorios"]
    D2["/subdir/deep\nsolo archivos"]

    ROOT -->|"el usuario selecciona la entrada de directorio 'subdir'"| D1
    D1 -->|"el usuario selecciona la entrada de directorio 'deep'"| D2
    D2 -->|"el usuario selecciona el padre '..'"| D1
    D1 -->|"el usuario selecciona el padre '..'"| ROOT
```

Durante la navegación **no hay solicitudes al controlador**. Cada cambio de directorio reconstruye `file_entries_` a partir de `all_files_` mediante `build_current_view()`.

### 8.2 Lógica de `build_current_view()`

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = p. ej. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["Para cada RawFile en all_files_"]
    MATCH{"¿rf.path empieza\npor prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"¿rel contiene '/'?"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["Para cada dir en subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- No --> LOOP
    MATCH -- Sí --> REL --> SLASH
    SLASH -- No --> ADDFILE --> LOOP
    SLASH -- Sí --> ADDDIR --> LOOP
    LOOP -->|"hecho"| PREPEND
```

### 8.3 Utilidades de rutas

| Función | Entrada | Salida |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/` (sin efecto) |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 Orden de clasificación (`compareFileEntries`)

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. Modos de acción de archivo

El interruptor físico de 4 posiciones (o la emulación táctil de 3 posiciones) controla lo que sucede cuando el usuario selecciona un archivo:

```mermaid
stateDiagram-v2
    [*] --> Process_file : screen created\n(reads initial switch position)

    Process_file --> Set_as_macro : interruptor → pos 1
    Set_as_macro --> Delete_file : interruptor → pos 2
    Delete_file --> Process_file_2 : interruptor → pos 3

    Process_file_2 --> Delete_file : interruptor → pos 2
    Delete_file --> Set_as_macro : interruptor → pos 1
    Set_as_macro --> Process_file : interruptor → pos 0
    Process_file --> Process_file_2 : interruptor → pos 3

    note right of Set_as_macro : isDirty()? saveToFile()\non mode exit
    note right of Process_file_2 : Identical to Process_file\n(no rename on grblHAL)
```

### Detalles de la acción

| Posición del interruptor | Icono | Acción al seleccionar el archivo |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | Mostrar confirmación → `$F=<path>` → transición a `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` (o `LV_SYMBOL_FILE` si las macros están deshabilitadas) | Mostrar información del archivo / alternar la etiqueta de macro mediante `macroManager` |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | Mostrar confirmación → `$FD=<path>` → actualizar `all_files_` local |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | Igual que la posición 0 (grblHAL no tiene renombrado) |

#### Selección de directorio (cualquier modo)

- **Entrada de directorio**: descender al directorio (local, sin solicitud de red).
- **Entrada de padre `..`**: ascender al padre (local).
- **Fila de error / información**: se ignora (no seleccionable).
- **Directorio en modo de eliminación**: se rechaza con `ESP3D_ERROR_BEEP` — solo se pueden eliminar archivos.

#### Visualización del pie de página

La barra del pie de página siempre muestra el icono del modo de acción actual y una etiqueta traducida. En el hardware táctil, la zona izquierda del pie de página también sirve como botón de ciclo de modos (3 estados: Ejecutar → Macro → Eliminar).

---

## 10. Interacciones entre componentes

### 10.1 Diagrama de interacción

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["filesScreen\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["macroManager\n(macro_manager.cpp)"]
        SS["statusScreen\n(status_screen.cpp)"]
        MS["mainScreen\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["messageBoxScreen\n(confirmación / información / error)"]
    end

    subgraph "Integración con el firmware CNC"
        GCH["GCodeHandlerService\n(grblHAL target)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "Plataforma principal"
        UIM["UIManager\n(registro de pantallas)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"actualizaciones de firmware_file_entry"| XValues
    XValues -->|"callback onFileEntryUpdate"| FS
    XValues -->|"callback on_firmware_status_update"| FS
    FS -->|"create / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState (JobStatus)"| SS
    FS -->|"transición de vuelta a"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 Eventos del ciclo de vida de la pantalla

| Evento | Manejador | Efecto |
|---|---|---|
| Pantalla creada | `create()` → `onScreenCreated()` | Se suscribe a los valores; decide entre escanear o reutilizar la lista |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | Se da de baja de UIManager; elimina la instancia de C++ |
| `prepareForDestruction()` | Se llama antes de cualquier transición | Detiene el watchdog; cancela la suscripción; oculta el spinner; guarda las macros si están modificadas |
| `redirect_target_` establecido | Inicio de `create()` | Redirección diferida mediante `lv_timer`; omite la construcción completa de la pantalla |

### 10.3 Destinos de transición

| Acción del usuario | Pantalla de destino |
|---|---|
| Confirmar el lanzamiento del trabajo | `statusScreen` (JobStatus / modo Control) |
| Botón Atrás | `mainScreen` |
| Se cierra el diálogo de confirmación / cancelación | Vuelve a `filesScreen` (se vuelve a crear, reutiliza `all_files_`) |

---

## 11. Referencia de funciones clave

### 11.1 `process_listing_line(const char *line) → bool`

Analiza una única línea emitida por el manejador de gcode de grblHAL. Devuelve `true` para continuar y `false` cuando el listado está completo o se ha abortado.

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

Protección de memoria: si el heap interno libre cae por debajo de `MIN_FREE_HEAP_BYTES` (30 KB), se llama inmediatamente a `finalize_listing()` para dejar de recolectar y mostrar lo reunido hasta el momento.

### 11.2 `build_current_view()`

Reconstruye `file_entries_` a partir de `all_files_` para el directorio actual (`current_path`). Los archivos hijos inmediatos se convierten en entradas `File`; las rutas más profundas aportan como máximo una entrada `Dir` para su componente de subdirectorio inmediato.

Llamada por: `display_file_list()`, que a su vez es llamada por `finalize_listing()` y por cada acción de navegación local.

### 11.3 `display_file_list()`

Único punto de entrada autoritativo para poblar el widget de lista. Secuencia:

1. Llamar a `build_current_view()`.
2. Actualizar el título de la lista a `current_path`.
3. Si `file_entries_` está vacío → mostrar el mensaje de información `no_files`.
4. Ordenar con `compareFileEntries()`.
5. Añadir una entrada `Parent` al principio si `current_path != "/"`.
6. Llamar a `ListMenuScreen::updateItemList()`.
7. Restaurar el foco en `pending_job_selection_index` si está definido (al volver de una cancelación).

### 11.4 `compareFileEntries(a, b) → bool`

Orden débil estricto para `std::sort`. Prioridad: Parent → Error/Info → File (alfabético) → Dir (alfabético). Sin distinguir mayúsculas y minúsculas mediante `strcasecmp`.

### 11.5 `RawFile` (struct)

Almacenamiento interno de cada archivo devuelto por `$F`. Campos: `path` (ruta absoluta completa), `size` (número de bytes como cadena). Se guarda en `all_files_` (estático, persiste entre visitas a la pantalla).

### 11.6 `finalize_listing()`

Terminación compartida tanto para la ruta normal de fin de lista como para la ruta de corte por memoria baja / estancamiento:

1. `stop_watchdog_timer()`
2. `list_state = Done`, `listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. Mostrar los botones de acción

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

Establece una redirección de un solo uso. Cuando se llama a `create()` a continuación (p. ej., después de que se cierre un messageBox), navega inmediatamente a `target` mediante un temporizador LVGL sin retardo en lugar de volver a construir la pantalla de archivos. Se usa tras un lanzamiento de trabajo correcto para saltar a `statusScreen`.

---

## 12. Estrategia de seguridad de memoria

El heap del ESP32 está severamente limitado (consulte [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)). El módulo aplica varios patrones defensivos:

### 12.1 Protección de heap libre mínimo

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

Comprobado en `process_listing_line()` antes de cada `push_back`. Si se supera el umbral, `finalize_listing()` se llama de inmediato: el usuario recibe los archivos que ya se hayan recopilado.

### 12.2 Contención de `std::bad_alloc`

Cada mutación de `std::vector` que se produce en un contexto de callback de LVGL se envuelve en `try/catch(const std::exception&)`. Un `std::bad_alloc` no capturado en el contexto de LVGL llama a `std::terminate` y reinicia la placa. Al capturarlo, la función registra el error y devuelve la estructura construida parcialmente, sin propagar nunca la excepción.

### 12.3 Conservación de `file_entries_` entre diálogos

`prepareForDestruction()` **no limpia** deliberadamente `file_entries_` ni `all_files_`. Esto conserva la vista de directorio del usuario a lo largo de los viajes de ida y vuelta de los diálogos de confirmación (confirmar lanzamiento, confirmar eliminación, cancelar). Las listas solo se limpian por:

- `start_sd_listing()` — actualización explícita
- `on_firmware_status_update()` — error de la tarjeta SD
- `process_listing_line()` — línea de error de montaje

### 12.4 `new (std::nothrow)` para la instancia de pantalla

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

Evita que se propague una `std::bad_alloc` lanzada. Se comprueba de inmediato si es nulo; en caso de fallo, la función retorna sin mostrar la pantalla.

---

## 13. Dependencias

### 13.1 Dependencias de compilación

| Dependencia | Módulo | Rol |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | Widget base para la lista de archivos desplazable |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | Diálogos de confirmación y de error |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | Etiquetado y persistencia de macros en el lado del mando CNC |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | Destino de transición tras el lanzamiento del trabajo |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | Destino de la navegación hacia atrás |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | Envía los comandos `$F`, `$F=`, `$FD=` |
| `ESP3DValues` | [values.md](values.md) | Proporciona los callbacks `firmware_file_entry` y `firmware_status` |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | Lee el ajuste `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [translations.md](translations.md) | Cadenas de la interfaz localizadas |
| `UIManager` | [ui_core.md](ui_core.md) | Registro de pantallas y búsqueda de componentes |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | Botones de acción y lectura de la posición del interruptor |
| `esp3d_resources` | [ui_core.md](ui_core.md) | Descriptores de imágenes (`ok_b`, `refresh_b`, `back_b`, etc.) |

### 13.2 Suscripciones a valores en tiempo de ejecución

| `ESP3DValuesIndex` | Dirección | Propósito |
|---|---|---|
| `firmware_file_entry` | Suscripción | Recibe cada línea `[FILE:...]` analizada y el centinela `[FILE_LIST_END]` |
| `firmware_status` | Suscripción | Detecta los estados con el prefijo `"error:"` para abortar el listado si falla la SD |

Ambas suscripciones se establecen en `create()` y se cancelan en `prepareForDestruction()`. `start_sd_listing()` se suscribe y vuelve a suscribirse a `firmware_file_entry` de forma defensiva para evitar una doble suscripción entre ciclos de actualización.

### 13.3 Pantallas grblHAL hermanas

| Pantalla | Módulo | Relación |
|---|---|---|
| Enrutador de pantallas | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | Despacha `createScreen(ESP3DScreenType::files)` |
| Estado de la conexión | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | Independiente; se muestra en las pantallas principal y de estado |
| Cambio de herramienta | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | Se lanza cuando el controlador informa de una solicitud de cambio de herramienta |
| Sondeo | [grblhal_module_probe.md](grblhal_module_probe.md) | Flujo de trabajo de sondeo independiente |

Para las implementaciones equivalentes de la pantalla de archivos en otros objetivos de firmware, consulte [fluidnc_module_files.md](fluidnc_module_files.md) (controlado por eventos, exploración por directorio) y [grbl_module_files.md](grbl_module_files.md) (tarea de exploración en segundo plano con `dirent`).

---

## a14 Cambios

- **Se ha corregido el comparador de ordenación.** `std::sort` requiere un ordenamiento débil estricto (`compare(x, x)` debe devolver false). El anterior `return true` anticipado para las entradas Parent / Error / Info lo rompía cuando se comparaban dos de tales entradas (comportamiento indefinido, posible bloqueo). Ahora las entradas se ordenan primero por rango: Parent, después Error / Info, después los archivos y después los directorios; Parent / Error / Info son equivalentes entre sí.
- **Error durante un listado.** Un estado de error del firmware durante el listado (el prefijo se comprueba sin distinguir mayúsculas y minúsculas: los manejadores publican `ERROR:<code>` o `Error:…`) muestra el mensaje traducido `no_sd_card`: un error en ese punto significa que la tarjeta falta o no se puede leer (por ejemplo, FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` no se lee en ese momento, ya que el manejador publica `firmware_status` antes y todavía contiene el error anterior; el texto sin procesar del firmware permanece en los registros y en el historial de mensajes.
- Las líneas del listado llegan a través de `firmware_file_entry`, un valor de flujo que nunca se combina ni se omite, establecido con `set_value_wait()` por el manejador, por lo que una ráfaga de líneas a 115200 baudios ya no se trunca (consulte [values.md](values.md)).
