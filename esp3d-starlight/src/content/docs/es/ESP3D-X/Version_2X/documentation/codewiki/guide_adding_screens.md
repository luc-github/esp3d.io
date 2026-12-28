---
title: "Añadir nuevas pantallas"
---

# Añadir nuevas pantallas
Archivos fuente relevantes

- [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp)
- [main/display/cnc/fluidnc/screens/esp3d_screen_type.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h)
- [main/display/cnc/fluidnc/screens/files_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp)
- [main/display/cnc/grblhal/screens/esp3d_screen_type.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/grblhal/screens/esp3d_screen_type.cpp)
- [main/display/esp3d_screen_transition.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h)
- [main/display/esp3d_translations_init.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp)
- [main/display/esp3d_translations_list.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [tools/language_packs/template.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng)
- [tools/language_packs/ui_fr-fr.lng](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/ui_fr-fr.lng)

Esta guía ofrece un proceso paso a paso para añadir nuevas pantallas de aplicación al firmware del PiBot CNC Pendant. Cubre los requisitos técnicos, la estructura del código y los puntos de integración necesarios para crear una pantalla funcional que se integre con el marco de interfaz de usuario existente.

Para obtener información sobre la gestión del ciclo de vida de las pantallas y las clases base, consulte **7.2. Gestión del ciclo de vida de las pantallas**. Para más detalles sobre los componentes reutilizables que se pueden integrar en las pantallas, consulte **8. Componentes de interfaz reutilizables**

---

## Descripción general

El sistema de pantallas se basa en una arquitectura jerárquica en la que cada pantalla:

1. Se identifica mediante un valor de enumeración `ESP3DScreenType` [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61)
2. Implementa una función `create()` dentro de un espacio de nombres dedicado [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115)
3. Se enruta a través de un despachador centralizado `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)
4. Hereda de `GenericScreen` para funcionalidad común como la orientación y el estilo [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
5. Se registra en `UIManager` para la gestión del ciclo de vida [main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

Arquitectura de la capa de registro de pantallas

```mermaid
flowchart TD
    subgraph subGraph3 ["Integración de UIManager"]
        REGISTER["ui_manager.registerComponent()"]
        SCREEN_REG["Registro de componentes de UIManager"]
        CLEANUP["Callback LV_EVENT_DELETE"]
    end
    subgraph subGraph2 ["Implementación de pantalla"]
        NAMESPACE["Espacio de nombres yourScreen"]
        CREATE_FUNC["Función yourScreen::create()"]
        GENERIC["Instancia de GenericScreen"]
        CONTAINER["lv_obj_t* container"]
        UI_ELEMENTS["Elementos de la interfaz (etiquetas, botones, etc.)"]
    end
    subgraph subGraph1 ["Despachador de pantallas"]
        CREATE["createScreen() (esp3d_screen_type.cpp:122-232)"]
        SWITCH["sentencias case de switch(screen_type)"]
    end
    subgraph subGraph0 ["Capa de registro de pantallas"]
        ENUM["enum ESP3DScreenType (esp3d_screen_type.h:26-61)"]
        NAMES["matriz screen_type_names (esp3d_screen_type.h:81-103)"]
    end
    ENUM --> CREATE
    CREATE --> SWITCH
    SWITCH --> CREATE_FUNC
    CREATE_FUNC --> GENERIC
    GENERIC --> CONTAINER
    CONTAINER --> UI_ELEMENTS
    CREATE_FUNC --> REGISTER
    REGISTER --> SCREEN_REG
    CREATE_FUNC --> CLEANUP
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L103)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)

---

## Secuencia de creación de pantallas

El siguiente diagrama muestra el flujo completo desde la solicitud de creación de una pantalla hasta la pantalla activa, utilizando los nombres reales de funciones y variables del código:

Secuencia de inicialización de la pantalla

```mermaid
sequenceDiagram
    participant Caller
    participant createScreen as "createScreen(type)"
    participant Namespace as "yourScreen::create()"
    participant GenericScreen as "GenericScreen::GenericScreen()"
    participant UIManager as "ui_manager"
    participant LVGL as "Biblioteca LVGL"
    Caller->>createScreen: createScreen(ESP3DScreenType::your_screen)
    createScreen->>Namespace: El caso se redirige a yourScreen::create()
    Note over Namespace: Defina button_configs[]
    Namespace->>GenericScreen: new GenericScreen(parent | screen_type | configs | user_data)
    GenericScreen->>GenericScreen: Compruebe transition_in_progress_
    GenericScreen->>UIManager: applyScreenBackgroundStyle(screen_)
    GenericScreen->>LVGL: lv_obj_create(parent)
    GenericScreen->>LVGL: lv_screen_load(screen_)
    GenericScreen->>GenericScreen: Cree VirtualButtonsComponent
    GenericScreen->>UIManager: registerComponent(host_screen | type | this)
    GenericScreen-->>Namespace: Devuelve el puntero de instancia
    Namespace->>GenericScreen: getContainer()
    GenericScreen-->>Namespace: Devuelve container_
    Note over Namespace: Crear elementos de la interfaz en el contenedor
    Namespace->>LVGL: lv_label_create(container)
    Note over Namespace: Suscribirse a las actualizaciones de valor
    Namespace->>Namespace: esp3dTftValues.subscribe(index | callback)
    Namespace->>LVGL: lv_obj_add_event_cb(screen | onScreenDestroy | LV_EVENT_DELETE)
```

Sources:[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/screens/generic_screen.h#52-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L52-L54)

---

## Guía de implementación paso a paso

### 1. Añadir el tipo de pantalla a la enumeración

Añada su tipo de pantalla a la enumeración `ESP3DScreenType` en [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#26-61](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L26-L61) Si `ESP3D_LOG` está activado, añada también el nombre de la cadena al array `screen_type_names` en [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#81-103](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L81-L103)

### 2. Añadir la declaración anticipada y el caso del dispatcher

En [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#25-115](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L25-L115) añada una declaración anticipada de la función `create()` de su pantalla dentro de su espacio de nombres. A continuación, añada una instrucción case a la función `createScreen()` [main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#125-231](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L125-L231)

### 3. Implementar la función create()

La función `create()` es el punto de entrada para la instanciación de la pantalla. Normalmente sigue este patrón:

1. Comprobar la instancia existente: Evite la creación duplicada mediante un puntero de instancia estático (por ejemplo, `files_screen_obj_instance`) [main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)
2. Definir la configuración de los botones: Use la estructura `virtual_button_conf_t` para definir los botones virtuales inferiores.
3. Instanciar GenericScreen: Esto se encarga de la creación de la pantalla base de LVGL, del estilo del fondo y del registro de los componentes [main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)
4. Obtener el contenedor: Acceda al contenedor rotable mediante `getContainer()`[main/display/screens/generic_screen.h#63](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L63-L63) para colocar sus elementos de la interfaz.
5. Crear los elementos de la interfaz: Use las funciones estándar de LVGL (`lv_label_create`, etc.) sobre el contenedor.
6. Suscribirse a los valores: Si la pantalla necesita datos en tiempo real (como la posición), suscríbase a `esp3dTftValues` mediante callbacks del estilo `onFileEntryUpdate` [main/display/cnc/fluidnc/screens/files_screen.cpp#149-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L149-L150)
7. Configurar la limpieza: Añada un callback `LV_EVENT_DELETE` al objeto de la pantalla para gestionar su destrucción. Use las macros `ESP3D_TRANSITION_START` o `ESP3D_CLEANUP_TIMER_BODY` si emplea el patrón de transición estándar [main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)

Sources:[main/display/screens/generic_screen.cpp#35-177](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L35-L177)[main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#122-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.cpp#L122-L232)[main/display/esp3d_screen_transition.h#73-130](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_screen_transition.h#L73-L130)[main/display/cnc/fluidnc/screens/files_screen.cpp#105](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L105-L105)

---

## Integración de componentes

Las pantallas suelen utilizar componentes especializados. El constructor de `GenericScreen` se registra automáticamente como `ComponentType::generic_screen`[main/display/screens/generic_screen.cpp#160-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L160-L165)

| Componente | Clase / Tipo | Propósito |
| --- | --- | --- |
| Botones virtuales | `VirtualButtonsComponent` | Gestiona los 3 botones inferiores de navegación/acción [main/display/screens/generic_screen.h#31](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L31) |
| Menús de lista | `ListMenuScreen` | Clase base para listas desplazables, como el explorador de archivos [main/display/cnc/fluidnc/screens/files_screen.cpp#42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L42-L42) |
| Indicadores de estado | `ConnectionStatusComponent` | Muestra el estado de la red/comunicación [main/display/cnc/fluidnc/screens/esp3d_screen_type.h#72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/esp3d_screen_type.h#L72-L72) |

### Configuración de los botones virtuales

Los botones se configuran durante la inicialización de `GenericScreen` [main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)

- `configs`: Una matriz de `virtual_button_conf_t`.
- `hardware_btn_id`: Se asigna a los botones físicos (0, 1, 2).
- `updateButtonsStyles()`: Actualiza el aspecto de los botones cuando cambian los temas [main/display/screens/generic_screen.h#67-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L67-L73)

Sources:[main/display/screens/generic_screen.cpp#147-157](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L157)[main/display/screens/generic_screen.h#31-73](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L31-L73)

---

## Ciclo de vida y limpieza

Cada pantalla debe implementar un mecanismo de limpieza, normalmente activado por `LV_EVENT_DELETE`.

Proceso de limpieza de la pantalla

```mermaid
flowchart TD
    EVENT["LV_EVENT_DELETE activado"]
    UNSUB["Cancelar la suscripción a esp3dTftValues"]
    UNREG["ui_manager.unregisterComponent()"]
    PREP["screen_instance->prepareForDestruction()"]
    DEL["delete screen_instance"]
    RESET["Establecer los punteros estáticos en nullptr"]
    EVENT --> UNSUB
    UNSUB --> PREP
    PREP --> UNREG
    UNREG --> DEL
    DEL --> RESET
```

El método `prepareForDestruction()` en `GenericScreen` se encarga de desregistrar el componente del `UIManager` y de limpiar los botones virtuales [main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272) Pantallas específicas como `files_screen` amplían esto para detener los temporizadores (p. ej., `watchdog_timer`) y vaciar los búferes [main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

Sources:[main/display/screens/generic_screen.cpp#252-272](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L252-L272)[main/display/screens/generic_screen.h#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L58-L58)[main/display/cnc/fluidnc/screens/files_screen.cpp#139-142](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/fluidnc/screens/files_screen.cpp#L139-L142)

---

## Integración de traducciones

El texto nunca debe estar codificado de forma fija. Utilice el `ESP3DTranslationService` y la enumeración `ESP3DLabel`.

1. Definir la etiqueta: añada una definición de etiqueta en los archivos de definición `.inc` (p. ej., `esp3d_translations_defs.inc`).
2. Generar la enumeración: la macro `ESP3D_TR_DEF` genera el valor de la enumeración en `ESP3DLabel`[main/display/esp3d_translations_list.h#37-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L37-L47)
3. Implementar el texto alternativo: asegúrese de que la cadena se añada a la tabla alternativa en inglés `kEnglishTexts`[main/display/esp3d_translations_init.cpp#33-37](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L37)
4. Obtener el texto: en su pantalla, obtenga el texto mediante `esp3d_translations_english(ESP3DLabel::label_name)`[main/display/esp3d_translations_init.cpp#45-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L45-L51)

Sources:[main/display/esp3d_translations_init.cpp#33-51](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_init.cpp#L33-L51)[main/display/esp3d_translations_list.h#32-47](https://github.com/luc-github/ESP3D-X/blob/main/main/display/esp3d_translations_list.h#L32-L47)[tools/language_packs/template.lng#11-47](https://github.com/luc-github/ESP3D-X/blob/main/tools/language_packs/template.lng#L11-L47)
