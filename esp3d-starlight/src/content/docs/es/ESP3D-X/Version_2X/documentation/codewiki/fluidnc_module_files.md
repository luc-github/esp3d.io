---
title: "Módulo FluidNC — Pantalla de archivos (`fluidnc_module_files`)"
---

# Módulo FluidNC — Pantalla de archivos (`fluidnc_module_files`)

## Introducción

La **pantalla de archivos** es el explorador de archivos de la tarjeta SD para el destino de firmware CNC FluidNC. Permite al operador navegar por el árbol de directorios de la tarjeta SD, lanzar trabajos GCode, marcar archivos como macros de acceso rápido, renombrar archivos y eliminar archivos, todo ello sin salir de la interfaz del mando. La pantalla se construye sobre la infraestructura compartida de [`ListMenuScreen`](UI_Framework_and_Screens.md) y controla FluidNC a través del [`GCode Host Service`](CNC_Firmware_Integration.md) mediante los comandos nativos de FluidNC `$SD/…`.

**Archivo fuente:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Espacio de nombres:** `filesScreen`

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph UI_Layer["Capa de interfaz (LVGL / Core 1)"]
        FS["filesScreen\n(files_screen.cpp)"]
        LMS["ListMenuScreen\n(base class)"]
        LMC["ListMenuComponent\n(scrollable list)"]
        VBC["VirtualButtonsComponent\n(Set / Refresh / Back)"]
        MBX["messageBoxScreen\n(confirm / info dialogs)"]
        INP["inputScreen\n(rename text input)"]
    end

    subgraph CNC_Layer["Capa de integración con CNC"]
        GCH["ESP3DGCodeHandlerService\n(esp3dGcodeHandler)"]
        VAL["ESP3DValues\n(observable value bus)"]
        SS["statusScreen\n(post-job-launch target)"]
    end

    subgraph MacroLayer["Sistema de macros"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n(macro INI file on flash)"]
    end

    subgraph FluidNC["Firmware de FluidNC (controlador CNC)"]
        SD["Tarjeta SD"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"hereda / posee"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"diálogos modales"| MBX
    FS -->|"entrada de renombrado"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"serie / BT / socket"| FNCMD
    FNCMD --> SD
    VAL -->|"callback firmware_file_entry"| FS
    VAL -->|"callback firmware_status"| FS
    FS -->|"setInitialState() + redirect"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"leer/escribir INI"| GFS
```

---

## Estructura del módulo

Cada BSP a nivel de placa y aplicación de fábrica está documentado en [Board Support Packages](Board_Support_Packages.md). La pantalla de archivos existe exclusivamente en el target de UI de FluidNC, como hermana de las pantallas análogas de los módulos grbl y grblHAL.

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## Estructuras de datos principales

### `FileEntry`

Representa un único elemento en el listado de la tarjeta SD. Tres constructores cubren las distintas categorías de elementos:

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

Las filas `Info` y `Error` se etiquetan como **no seleccionables** mediante `ui_manager.tagListNodeNonSelectable()` para que la navegación por codificador y táctil las omita automáticamente.

---

### `FileListState` — Máquina de estados de listado asíncrono

El listado de la SD se controla mediante el comando `$SD/List` de FluidNC, cuya salida llega línea a línea a través del callback del bus de valores `onFileEntryUpdate`. Una máquina de estados sigue el progreso:

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : start_sd_listing() en la raíz (/)
    Idle --> Searching  : start_sd_listing() en un subdirectorio

    Searching --> Collecting : Línea Target DIR coincidente en la profundidad correcta
    Searching --> Error     : [MSG:ERR: Failed to mount device] recibido
    Searching --> Timeout   : El watchdog se activa tras 10 s sin datos

    Collecting --> Done    : Marcador de fin [/sd/…] recibido
    Collecting --> Done    : Entrada en una profundidad menor detectada (fin implícito)
    Collecting --> Done    : Protección por memoria baja activada (umbral ≥30 KB)
    Collecting --> Error   : [MSG:ERR: Failed to mount device] recibido
    Collecting --> Timeout : El watchdog se activa tras 10 s sin datos

    Done    --> Idle : Siguiente llamada a start_sd_listing()
    Error   --> Idle : Siguiente llamada a start_sd_listing()
    Timeout --> Idle : Próxima llamada a start_sd_listing()
```

| Estado | Significado |
|---|---|
| `Idle` | Ningún listado en curso |
| `Searching` | Escaneando la salida para encontrar la cabecera del subdirectorio de destino |
| `Collecting` | Acumulando entradas hijas en `target_depth` |
| `Done` | Recolección completada; la lista se entrega a LVGL |
| `Error` | Fallo al montar la SD o error de firmware |
| `Timeout` | Watchdog expirado — sin nuevas entradas durante 10 s |

---

### `FileActionMode` — Interacción de archivos multimodo

Un interruptor virtual de cuatro posiciones (interruptor rotatorio de hardware o conmutador de pie de página emulado por táctil) selecciona la acción que se activa cuando el operador hace clic en un archivo:

```mermaid
flowchart LR
    S0["0 · Process\nLV_SYMBOL_DRIVE"]
    S1["1 · Macro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Rename\nLV_SYMBOL_EDIT"]
    S3["3 · Delete\nLV_SYMBOL_TRASH"]

    S0 -->|"interruptor +"| S1 -->|"interruptor +"| S2 -->|"interruptor +"| S3
    S3 -->|"interruptor -"| S2 -->|"interruptor -"| S1 -->|"interruptor -"| S0
```

| Modo | Símbolo | Archivo | Directorio | Padre |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | Confirmar → `$SD/Run=<path>` | Navegar dentro | Navegar hacia arriba |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | Mostrar información + conmutación de macro | Pitido de error | Pitido de error |
| `Rename_file` | `LV_SYMBOL_EDIT` | Abrir la entrada de texto `inputScreen` | Pitido de error | Pitido de error |
| `Delete_file` | `LV_SYMBOL_TRASH` | Confirmar → `$SD/Delete=<path>` | Pitido de error | Pitido de error |

> **Nota:** Cuando las macros están desactivadas en los ajustes (`esp3d_macros_enabled = 0`), el modo 1 se reduce a un simple diálogo de información del archivo, sin la acción de conmutación.

---

## Flujo de datos

### Secuencia de listado de la tarjeta SD

```mermaid
sequenceDiagram
    participant UI as filesScreen (LVGL / Core 1)
    participant GCH as GCodeHandlerService
    participant FNC as firmware FluidNC
    participant VAL as bus ESP3DValues

    UI->>UI: create() invocado
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer() [tick de 1 s]
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List (vía transporte)

    loop Para cada línea de salida
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt DIR o FILE en la profundidad objetivo
            UI->>UI: file_entries_.emplace_back(...)
        else Marcador de fin / retorno en profundidad reducida
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else Marcador de error
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt El watchdog se activa (atasco de 10 s)
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### Flujo de operaciones de archivos (modo Process)

```mermaid
sequenceDiagram
    participant Op as Operador
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: Haga clic en el archivo (mode = Process_file)
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: Mostrar diálogo

    alt Confirmado
        Op->>MBX: Pulse OK
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: Redirigir (mediante el temporizador diferido de create())
    else Cancelado
        Op->>MBX: Pulse Cancelar
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: Volver a la lista de archivos (sin nuevo escaneo)
    end
```

---

### Flujo de renombrado

```mermaid
sequenceDiagram
    participant Op as Operador
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: Hacer clic en el archivo (modo = Rename_file)
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: Mostrar el teclado con el nombre preseleccionado

    Op->>INP: Editar el nombre y confirmar
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: Actualizar file_entries_ en el mismo lugar (reordenar + restaurar la selección)
    UI->>UI: display_file_list()
```

---

## Subsistemas principales

### Watchdog

Protege frente al caso de que FluidNC no responda (SD retirada, bloqueo del firmware):

| Parámetro | Valor |
|---|---|
| Intervalo | 1 000 ms |
| Umbral de bloqueo | 10 ticks silenciosos consecutivos → `Timeout` |
| En caso de timeout | Spinner destruido, mensaje de error mostrado, botones vuelven a mostrarse |

El contador de bloqueo se reinicia siempre que `total_entries_processed` aumenta, de modo que cualquier flujo de datos, aunque sea lento, mantiene vivo el watchdog.

---

### Spinner de carga

Un widget `lv_spinner` temporal con una etiqueta de estado (`"Processing: N"`) se superpone al contenedor de la lista mientras el listado está en curso. Lo crea `create_loading_spinner()` y lo destruye `destroy_loading_spinner()` como parte de las transiciones Done / Error / Timeout. Ambos widgets utilizan los tokens del tema (`ESP3D_SPINNER_*`, `ESP3D_ACCENT_ACTIVE_COLOR`) para mantener la consistencia visual. Consulte la [guía de estilo de la interfaz](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

---

### Filtro de extensiones

Solo se añaden a `file_entries_` los archivos cuya extensión (sin distinguir mayúsculas y minúsculas) aparece en la cadena `extensions` separada por punto y coma. El valor se lee del ajuste NVS `esp3d_files_extensions` en el momento de la creación de la pantalla (valor predeterminado: `"gcode;gco;nc;tap;txt"`). Si se establece en `"*"`, el filtrado se desactiva por completo.

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### Integración de macros

El sistema de macros está gestionado por [`macroManager`](cnc_shared.md) (compartido entre los objetivos de firmware CNC). La pantalla de archivos se integra con él de la siguiente manera:

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini en la memoria flash"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() al cambiar de modo o Back"| MM
    MM -->|"loadFromFile() en el primer uso"| GFS
    MM -->|"saveToFile() escribe el INI"| GFS
```

- **Visualización**: Los archivos etiquetados como macros muestran `ESP3D_SYMBOL_ROBOT` en lugar de `LV_SYMBOL_FILE` en la lista.
- **Persistencia**: La lista de macros se guarda de forma perezosa: `saveToFile()` solo se llama al salir del modo macro (los cambios de conmutación se alejan del modo 1) o al pulsar Atrás con cambios sin guardar (`isDirty() == true`).

El formato del archivo INI de macros escrito por `macroManager::saveToFile()`:
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### Mecanismo de destino de redirección

Tras un lanzamiento de trabajo correcto, la pantalla no puede destruirse desde dentro de un callback de LVGL. En su lugar, almacena el tipo de pantalla de destino y aplaza la transición:

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

Cuando se llama a `create()` a continuación (mediante el mecanismo de rotación de pantallas), detecta un destino de redirección distinto de `none`, activa un temporizador LVGL de un solo disparo con retardo cero que llama a `createScreen(deferred_target)`, y devuelve de inmediato, evitando que la pantalla de archivos se vuelva a crear encima del destino.

### Conservación del estado entre diálogos modales

`prepareForDestruction()` **no** vacía `file_entries_` de forma intencionada. La lista permanece en memoria para que, al volver de un diálogo de confirmación (Confirm / Cancel), se llame a `display_file_list()` y se reconstruya la vista al instante sin un nuevo escaneo de la SD. La lista solo se descarta cuando:

1. `start_sd_listing()` inicia un nuevo escaneo (botón Refresh o navegación por directorios).
2. Se detecta un error de la SD en `on_firmware_status_update()` o `process_listing_line()`.

---

## Seguridad de memoria

La pantalla de archivos se ejecuta en un ESP32 con recursos muy limitados. Se aplican varias salvaguardas a lo largo de todo el código:

| Salvaguarda | Ubicación | Acción en caso de fallo |
|---|---|---|
| Mínimo de 30 KB de heap libre (`MIN_FREE_HEAP_BYTES`) | `process_listing_line()` (estado Collecting) | Detener la recopilación y mostrar la lista parcial |
| Bloques catch de `std::bad_alloc` | Todas las llamadas a `emplace_back` / `insert` | Registrar el error, detener la recopilación o dejar la lista sin cambios |
| New con `std::nothrow` | Construcción de `ListMenuScreen` en `create()` | Salir sin crear la pantalla; se conserva la pantalla anterior |
| Indicador `file_entries_modification_in_progress` | Detección de modificación concurrente | Se declara `volatile` y evita actualizaciones asíncronas intercaladas |

Consulte [Guía de restricciones de memoria del ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para conocer la política de asignación más general.

---

## Ciclo de vida de la pantalla

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen (objeto LVGL)
    participant LVGL as entorno de ejecución LVGL

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET (borrar temporizadores/indicadores)
    FS->>FS: Leer esp3d_files_extensions desde NVS
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: instancia
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated() - decidir entre escaneo o reutilización
    FS->>FS: start_sd_listing() [diferido 500 ms]

    note over FS,LVGL: La pantalla está activa

    SYS->>FS: Botón Atrás → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: delete files_screen_obj_instance
```

### Patrón de par de temporizadores

Como todas las pantallas CNC, la pantalla de archivos utiliza el patrón estándar de dos temporizadores para evitar modificar objetos de LVGL desde un callback de evento:

| Temporizador | Propósito |
|---|---|
| `cleanup_timer` | Llama a `prepareForDestruction()` y después programa `transition_timer` |
| `transition_timer` | Llama a `createScreen(next_screen_target)` tras `ESP3D_TRANSITION_SCREEN_DELAY_MS` |

Para ver la especificación completa del patrón, consulte [Screen Transitions Flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Botones virtuales

| Índice | Icono | Pulsación | Liberación (corta) | Liberación (larga) |
|---|---|---|---|---|
| 0 | `ok_b` | — | Confirmar la selección (igual que un clic en el elemento) | — |
| 1 | `refresh_b` | Pitido de selección | Limpiar la lista + `start_sd_listing()` | — |
| 2 | `back_b` | Pitido de atrás | Guardar las macros si hay cambios → transición a la pantalla `main` | — |

Los tres botones están **ocultos** mientras hay un listado de SD activo y vuelven a **mostrarse** en cuanto el listado se completa (Done, Error o Timeout).

---

## Referencia de comandos de FluidNC

| Operación | Comando enviado | Respuesta analizada |
|---|---|---|
| Listar la tarjeta SD | `$SD/List` | `[DIR:name]`, `[FILE:name\|SIZE:n]`, `[/sd/…]`, `[MSG:ERR:…]` |
| Lanzar el trabajo | `$SD/Run=<full_path>` | Actualizaciones de estado del firmware mediante el valor `firmware_status` |
| Eliminar archivo | `$SD/Delete=<full_path>` | Confirmado implícitamente por la ausencia de error |
| Renombrar archivo | `$SD/Rename=<old_path>><new_path>` | Confirmado implícitamente por la ausencia de error |

### Formato de la salida del listado y análisis de la profundidad

La salida de `$SD/List` de FluidNC utiliza el número de espacios después de `:` para codificar la profundidad de la jerarquía. Las reglas de análisis son:

- **Entradas DIR**: profundidad = número de espacios después de `:`
- **Entradas FILE**: profundidad = (número de espacios después de `:`) − 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

El parser establece `target_depth` en la profundidad de los hijos del directorio de destino. Cuando una línea llega a una profundidad menor que `target_depth`, se considera que la recopilación ha finalizado.

---

## Resumen de las interacciones entre componentes

```mermaid
graph LR
    subgraph files_screen_internals["Detalles internos de files_screen.cpp"]
        FE["FileEntry\n(struct)"]
        FLS["FileListState\n(máquina de estados)"]
        FAM["FileActionMode\n(posición del switch)"]
        WD["Watchdog\n(lv_timer 1 s)"]
        SPIN["Indicador de carga\n(lv_spinner + etiqueta)"]
        EXT["Filtro de extensiones\n(lista con punto y coma)"]
        REDIR["Destino de redirección\n(navegación diferida)"]
    end

    subgraph External_Modules["Módulos externos"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues bus"]
        SS2["statusScreen"]
    end

    FLS -->|"mostrar/ocultar"| SPIN
    FLS -->|"iniciar/detener"| WD
    FLS -->|"en Done → updateItemList()"| LMS2
    FAM -->|"Procesar → confirmación"| MBX2
    FAM -->|"Renombrar → entrada de texto"| INP2
    FAM -->|"Macro → alternar"| MM2
    FAM -->|"Eliminar → confirmación"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|"on_firmware_status_update"| FLS
    GCH2 -->|"trabajo lanzado"| REDIR
    REDIR -->|"create() redirección"| SS2
    EXT -->|"filtra las entradas en"| FE
    FE -->|"mostrado en"| LMS2
```

---

## Cambios de a14

- **Se corrigió el comparador de ordenación.** `std::sort` requiere un orden débil estricto (`compare(x, x)` debe dar false). El `return true` anticipado anterior para las entradas Parent / Error / Info lo rompía cuando se comparaban dos de esas entradas (comportamiento indefinido, posible bloqueo). Ahora las entradas se ordenan primero por rango: Parent, después Error / Info, después los archivos y al final los directorios; Parent / Error / Info son equivalentes entre sí.
- **Error durante un listado.** Un estado de error del firmware durante el listado (el prefijo se comprueba sin distinguir mayúsculas y minúsculas: los manejadores publican `ERROR:<code>` o `Error:…`) muestra el mensaje `no_sd_card` traducido: un error en ese punto significa que la tarjeta falta o no se puede leer (por ejemplo FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` no se lee en ese momento, ya que el manejador publica `firmware_status` antes y todavía contiene el error anterior. Los mensajes de FluidNC "no SD card" (`sdmmc_card_init failed`, `Failed to mount device`, `SD Card is inaccessible`) son ignorados por el manejador (ningún error de firmware, ninguna entrada en el historial, ver [cnc_fluidnc.md](cnc_fluidnc.md)); el listado sigue reconociendo por sí mismo `[MSG:ERR: Failed to mount device]` (`is_error_message()`).
- Las líneas del listado llegan a través de `firmware_file_entry`, un valor de flujo que nunca se combina ni se omite, que el manejador establece con `set_value_wait()`, por lo que una ráfaga de líneas a 115200 baudios ya no se trunca (ver [values.md](values.md)).
- El marcador de fin de listado de FluidNC se acepta como `[/sd/ …]` (versiones antiguas) o `[/sd …]` (versiones recientes).

---

## Documentación relacionada

| Tema | Documentación |
|---|---|
| Infraestructura base de la interfaz y ciclo de vida de la pantalla | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager (pantallas CNC compartidas) | [cnc_shared.md](cnc_shared.md) |
| Pantalla Change Tool (FluidNC) | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| Pantalla Probe (FluidNC) | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| Componente de estado de la conexión | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| Arquitectura de GCode Host y streaming | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| Patrón de temporizador de transición de pantalla | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Tokens de tema y guía de estilos de LVGL | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Restricciones de memoria del ESP32 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## Documentos de diseño (repositorio)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
