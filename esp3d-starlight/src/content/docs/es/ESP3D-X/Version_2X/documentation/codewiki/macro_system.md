---
title: "Macro System"
---

# Macro System

## Introducción

El **sistema de macros** permite al operador del mando CNC registrar archivos GCode de uso frecuente como atajos de un solo toque llamados *macros*. Una vez que un archivo se marca como macro, aparece en la pantalla dedicada de Macros, donde se puede ejecutar, renombrar, reordenar o eliminar sin tener que navegar por todo el árbol de archivos cada vez.

El módulo se divide en dos capas que cooperan entre sí:

| Capa | Ubicación | Responsabilidad |
|---|---|---|
| espacio de nombres `macroManager` | `main/display/cnc/screens/macro_manager.h/.cpp` | Gestión de la lista en memoria + persistencia en INI |
| espacio de nombres `macrosScreen` | `main/display/cnc/screens/macros_screen.cpp` | Interfaz de usuario LVGL construida sobre `ListMenuScreen` |

Ambas capas se comparten en los tres destinos de firmware CNC admitidos (FluidNC, grbl, grblHAL).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph UI["Capa de interfaz (LVGL / Core 1)"]
        FS["filesScreen\n(los 3 destinos de firmware)"]
        MS["macrosScreen\n(macros_screen.cpp)"]
    end

    subgraph DataLayer["Capa de datos"]
        MM["espacio de nombres macroManager\n(macro_manager.cpp)"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["Almacenamiento (LittleFS)"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["Ejecución de CNC"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(ruta)" --> MM
    MS -- "consultas CRUD" --> MM
    MM -- "posee" --> VEC
    VEC -- "tipo de elemento" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## Descripción de los componentes

### `MacroEntry` (estructura de datos)

Definido en `macro_manager.h`.

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` es el identificador canónico; `description` es lo que muestra la interfaz (si está vacío, se usa el nombre del archivo).

---

### Espacio de nombres `macroManager`

Carece de estado desde la perspectiva del llamador: todo el estado reside en variables estáticas del módulo dentro de `macro_manager.cpp`.

#### Categorías de la API

**Funciones de consulta** — de solo lectura, se pueden llamar en cualquier momento:

| Función | Devuelve | Descripción |
|---|---|---|
| `isMacro(path)` | `bool` | true si la ruta está en la lista |
| `getMacroCount()` | `size_t` | Número de macros registradas |
| `getMacroAt(index)` | `const MacroEntry*` | Entrada en `index`, o `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | Referencia a la lista completa |

**Funciones de modificación** — establecen el indicador de cambios siempre que modifican la lista:

| Función | Devuelve | Descripción |
|---|---|---|
| `addMacro(path, desc)` | `bool` | Añade al final; false si ya está presente o la lista está llena |
| `removeMacro(path)` | `bool` | Elimina por ruta; false si no se encuentra |
| `updateDescription(path, desc)` | `bool` | Edita la descripción en el propio lugar |
| `moveMacro(from, to)` | `bool` | Reordena por índices |
| `toggleMacro(path)` | `bool` | Añade si está ausente, elimina si está presente; devuelve el nuevo estado de la macro |
| `clearAllMacros()` | `void` | Vacía la lista |

**Funciones de persistencia:**

| Función | Devuelve | Descripción |
|---|---|---|
| `loadFromFile()` | `bool` | Analiza `/fs/macros.ini` al arrancar; devuelve true cuando el archivo está ausente |
| `saveToFile()` | `bool` | Escribe el INI; no hace nada si no hay cambios |
| `isDirty()` | `bool` | true cuando la lista en memoria difiere del último guardado |
| `markClean()` | `void` | Fuerza el borrado del indicador de cambios (se usa tras un borrado externo del archivo) |

#### Límite de capacidad

La lista está limitada a `ESP3D_MAX_MACROS` entradas. Los intentos de añadir más allá de este límite devuelven `false` y registran un error. El mismo límite se aplica durante el análisis en `loadFromFile()`.

---

### Espacio de nombres `macrosScreen`

Implementa la pantalla de Macros usando `ListMenuScreen` como base: barra de título + lista de elementos desplazable + fila de botones virtuales.

Consulte [screen_base_infrastructure.md](screen_base_infrastructure.md) para conocer la jerarquía general de clases de pantalla y [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) para la descripción general completa del módulo de interfaz.

#### Diseño de la pantalla

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### Modos de acción

El control del interruptor (interruptor rotatorio de hardware o zona táctil del pie de página en placas solo táctiles) hace que la pantalla recorra cuatro modos de acción. El modo actual se muestra en el pie de página.

| Estado | Icono | Modo | Comportamiento al pulsar un elemento |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **Ejecutar** | Confirma y después llama a `esp3dGcodeHandler.runMacroFile()` |
| 1 | `LV_SYMBOL_EDIT` | **Editar descripción** | Abre el editor de texto `inputScreen` |
| 2 | `LV_SYMBOL_LOOP` | **Reordenar** | El primer pulso selecciona el elemento; el codificador lo mueve arriba/abajo; el segundo pulso confirma |
| 3 | `LV_SYMBOL_TRASH` | **Eliminar** | Confirma y después llama a `macroManager::removeMacro()` |

> **Nota:** El botón **CLR** (Botón 1) solo es visible en el modo **Eliminar**. Activa un cuadro de diálogo de confirmación de "borrar todas las macros".

#### Botones virtuales

| Botón | Etiqueta | Acción |
|---|---|---|
| 0 | OK / Select | Activa el elemento resaltado en el modo actual |
| 1 | CLR | Borra todas las macros (visible solo en el modo Eliminar) |
| 2 | BACK | Guarda la lista modificada y vuelve a la pantalla principal |

#### Tipo de entrada interna de la pantalla

La pantalla envuelve cada macro en un `MacroDisplayEntry` que lleva los metadatos de renderizado:

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

Las filas `Info` y `Error` (por ejemplo, el marcador de posición "No hay macros") se marcan como no seleccionables mediante `ui_manager.tagListNodeNonSelectable()`.

---

## Flujo de datos

### 1 — Registro de una macro desde el explorador de archivos

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: Menú contextual en un archivo GCode
    filesScreen->>filesScreen: Construir full_path a partir de current_path + filename
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro (bool)
    Note over macroManager: is_dirty_ se establece en true
    filesScreen->>filesScreen: Actualizar los elementos visibles
```

`toggleMacro()` se llama de forma idéntica desde las pantallas de archivos de los tres destinos de firmware CNC: consulte [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md) y [grblhal_module_files.md](grblhal_module_files.md). La lista se escribe en disco la próxima vez que se ejecute `saveToFile()`, al salir de la pantalla Macros o después de un cambio estructural dentro de esa pantalla.

---

### 2 — Ejecución de una macro

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: Pulse OK (modo = Run)
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: Sí
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt Éxito
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: La siguiente llamada a create() redirige a statusScreen
    else Fallo
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

El mecanismo de redirección (`setRedirectTarget`) se utiliza porque las transiciones de pantalla siempre deben producirse desde un callback de temporizador, nunca desde dentro de un manejador de eventos. Cuando `messageBoxScreen` llama a `macrosScreen::create()` después de que el usuario lo descarta, esa función detecta la redirección y programa un temporizador de un solo disparo para crear `statusScreen` en su lugar. Consulte [modal_dialog_screens.md](modal_dialog_screens.md) para conocer el patrón modal completo.

---

### 3 — Ciclo de vida de la persistencia

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: comprobar si existe /fs/macros.ini
    LittleFS-->>macroManager: existe
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: tríos sección / clave / valor
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite secciones
    Note over macroManager: is_dirty_ = false
```

---

### 4 — Flujo de reordenación

```mermaid
stateDiagram-v2
    [*] --> Idle : Pantalla creada
    Idle --> Selecting : Interruptor → Modo de reordenación
    Selecting --> Moving : Pulse OK en el elemento de destino\n(reorder_mode_active = true)
    Moving --> Moving : Gire el codificador\nmoveMacro(cur, cur±1)
    Moving --> Selecting : Pulse OK de nuevo\n(confirmar la posición final)
    Moving --> Idle : El interruptor cambia el modo\n(salida automática + guardado si hay cambios)
    Selecting --> Idle : El interruptor cambia el modo
    Idle --> [*] : Se pulsó BACK (guardado si hay cambios)
```

En el modo de reordenación, el callback de intercepción del codificador (`encoderInterceptCallback`) tiene prioridad sobre la navegación de la lista. El icono del elemento seleccionado cambia del símbolo de robot a `LV_SYMBOL_LOOP` para dar al operador una retroalimentación visual de que se está moviendo un elemento.

---

## Formato del archivo INI

El archivo de persistencia se almacena en `/fs/macros.ini` en la partición LittleFS (montada en `/fs`).

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

Las secciones se nombran `macro_<index>`. La clave `desc` puede estar vacía. El análisis lo gestiona `ESP3DConfigFile` (consulte [config_file.md](config_file.md)) mediante el callback estático `processMacroEntry`, que acumula los campos `path` y `desc` por sección y añade una entrada `MacroEntry` al vector en memoria cada vez que se encuentra un nuevo límite de sección.

---

## Consideraciones de seguridad de memoria

Ejecutarse en el heap limitado del ESP32 requiere una programación defensiva explícita en todo este módulo.

| Riesgo | Mitigación |
|---|---|
| `std::vector::emplace_back` lanza `std::bad_alloc` | Todas las llamadas a `emplace_back` están envueltas en `try/catch`; se conservan las listas parciales en lugar de bloquearse |
| Fallo de asignación de `new ListMenuScreen` | Se asigna con `std::nothrow`; una comprobación de validez protege todo uso posterior |
| La lista crece sin límite | Límite máximo en `ESP3D_MAX_MACROS`; se aplica tanto en `addMacro()` como en `loadFromFile()` |
| Eliminación de objetos de LVGL dentro del callback de evento | La pantalla sigue el patrón de destrucción basado en temporizadores: los objetos se eliminan solo mediante `cleanup_timer_cb` / `transition_timer_cb`, nunca directamente dentro de los controladores de eventos |
| `std::string` en `saveToFile()` | Las cabeceras de sección usan `snprintf` en un búfer fijo `char[32]`; las líneas path/desc son `std::string`, pero el bucle de escritura se detiene inmediatamente si `fwrite` falla |

Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener orientación general sobre la gestión del heap aplicable a este módulo.

---

## Puntos de integración

> a14: `macros_screen` se registra con `ui_manager.registerScreen(macros, screen, prepareForDestruction)`, por lo que una superposición global (alerta crítica) puede destruirlo; consulte [ui_core.md](ui_core.md).

| Módulo | Cómo se conecta |
|---|---|
| **filesScreen** (FluidNC / grbl / grblHAL) | Llama a `macroManager::toggleMacro()` desde el menú contextual de archivos para añadir o eliminar marcadores de macros; consulte [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md), [grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / infraestructura de pantalla** | `macrosScreen` se compone sobre `ListMenuScreen`; consulte [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | La inicia `macrosScreen` al editar una descripción en modo Edición; consulte [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | Se utiliza para los diálogos de confirmación de ejecutar / eliminar / borrar todo y para informar de errores; consulte [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | `macrosScreen` redirige aquí tras un lanzamiento de macro correcto; consulte [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | Controla el análisis INI en `loadFromFile()` mediante el callback `processMacroEntry`; consulte [config_file.md](config_file.md) |
| **globalFs** | `fopen` / `fwrite` / `close` sin procesar para `saveToFile()`; `exists()` / `remove()` para la ruta de borrar todo; consulte [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | Controlador específico de destino que enruta el archivo de macro al firmware CNC; consulte [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | Todas las cadenas visibles para el usuario (etiquetas de modo, confirmaciones, errores) se obtienen mediante `esp3dTranslationService.translate()`; consulte [translations.md](translations.md) |

## Notas sobre hilos de LVGL

El sistema de macros se ejecuta por completo en el **núcleo 1** dentro de la tarea de LVGL. Todas las llamadas a las funciones de `macroManager` provienen de controladores de eventos de la interfaz y, por lo tanto, son de un solo hilo; no se necesita ningún mutex para el vector `macro_list_`.

`loadFromFile()` se llama una sola vez durante el arranque del sistema, antes de que la tarea de LVGL tome el control, por lo que es seguro en ese momento.

`saveToFile()` siempre se activa desde callbacks de LVGL (liberación del botón, cambio de modo), siempre en el núcleo 1.

Consulte [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) para conocer el modelo de hilos más amplio de LVGL y la separación entre el núcleo 0 y el núcleo 1.


## Documentos de diseño (repositorio)

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
