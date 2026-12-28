---
title: "cnc_shared"
---

# cnc_shared

## Descripción general

El módulo **cnc_shared** (`main/display/cnc/`) es la capa compartida de interfaz de usuario CNC del firmware del mando. Implementa todas las pantallas y componentes **comunes a los tres destinos de firmware CNC admitidos** —FluidNC, grblHAL y grbl—, de modo que los módulos específicos del firmware ([fluidnc_module](fluidnc_module.md), [grbl_module](grbl_module.md), [grblhal_module](grblhal_module.md)) solo tengan que aportar su comportamiento propio del protocolo (análisis de estado, dialectos de comandos, flujos de trabajo de archivos/sondeo).

Contiene:

- **Las pantallas de la aplicación** (`screens/`) — la interfaz para el operador: movimiento manual (jogging), estado en tiempo real, macros, ajustes, información y estado del firmware
- **El componente de estado del firmware** (`components/firmware_status.*`) — el indicador compartido de conexión/estado alimentado por el sistema de valores en tiempo real
- **Definiciones compartidas** — `esp3d_firmware_states.h` (la enumeración canónica de los estados de la máquina, mapeada a colores/etiquetas) y `esp3d_system_translations_defs.inc` (traducciones de las pantallas)
- **Recursos por resolución** (`res_320_240/`, `res_480_272/`, `res_480_320/`, `res_800_480/`) — fuentes, imágenes y constantes de diseño para cada tamaño de pantalla admitido

> **Módulo padre:** [UI_Framework_&_Screens](UI_Framework_and_Screens.md) — cnc_shared se construye sobre el marco genérico de pantallas ([ui_core](ui_core.md), [ui_components](ui_components.md)) y los componentes reutilizables que este proporciona (botones virtuales, menú circular, menús de lista, cuadros de mensajes).

---

## Descripción general de la arquitectura

```mermaid
flowchart TD
    MAIN["main_screen\nnavegación central (menú circular)"]
    JOG["jog_screen\nmovimiento manual multi-eje"]
    STATUS["status_screen\nestado de la máquina en tiempo real"]
    MACROS["macros_screen + macro_manager\nmacros G-code del usuario"]
    SETTINGS["settings_screen + settings_list_screen\najustes del firmware"]
    INFO["information_screen\ninformación del sistema"]
    FWSTAT["componente firmware_status\nindicador de conexión y estado"]

    MAIN --> JOG
    MAIN --> STATUS
    MAIN --> MACROS
    MAIN --> SETTINGS
    MAIN --> INFO
    FWSTAT -.->|"devolución de estado / conexión"| STATUS
    FWSTAT -.-> MAIN

    subgraph FW["módulos específicos del firmware"]
        FLUIDNC["fluidnc_module"]
        GRBL["grbl_module"]
        GRBLHAL["grblhal_module"]
    end

    JOG & STATUS & MACROS & SETTINGS -->|"comandos / consultas"| FW
    FW -->|"informes de estado analizados"| FWSTAT
```

---

## Submódulos

### [firmware_status](firmware_status.md) — Componente de estado del firmware

El componente compartido (`components/firmware_status.*`) que sigue el estado del firmware CNC conectado: el ciclo de vida de la conexión, la enumeración de estados de la máquina (`esp3d_firmware_states.h`) y el indicador visual de estado reutilizado en todas las pantallas. Normaliza lo que informa cada destino de firmware para que la interfaz reaccione de forma idéntica tanto si la máquina funciona con FluidNC, grblHAL o grbl.

### [status_screen](status_screen.md) — Pantalla de estado en tiempo real

La vista en directo de la máquina para el operador: posiciones de los ejes (coordenadas de pieza/de máquina), ajustes de avance y de husillo, estado activo y progreso del trabajo en ejecución. Se suscribe al sistema de valores en tiempo real, por lo que se actualiza de forma continua a medida que llegan informes de estado desde el firmware, sin bucle de sondeo en la propia interfaz.

### [jog_screen](jog_screen.md) — Pantalla de movimiento manual

Interfaz de movimiento manual multi-eje: selección de eje, pasos de distancia de desplazamiento, movimientos continuos frente a incrementales y controles de velocidad. Está pensada para manejarse tanto por táctil (botones virtuales) como mediante el codificador rotatorio o los botones físicos en las placas que los incluyen, con emulación de entrada en pantalla en las placas solo táctiles.

### [macro_system](macro_system.md) — Sistema de macros

Macros G-code definidas por el usuario: `macro_manager.*` gestiona el almacenamiento y la ejecución de secuencias de macros con nombre, y `macros_screen.*` proporciona la interfaz de menú de lista para explorarlas, lanzarlas y gestionarlas. Las macros se envían al firmware por el mismo canal de comandos que la entrada manual.

### [settings](settings.md) — Pantallas de ajustes

Gestión de los ajustes del firmware: `settings_screen.*` para editar ajustes individuales (con validación) y `settings_list_screen.*` para explorar la tabla completa de ajustes expuesta por el firmware (por ejemplo, mediante el comando `ESP400` en destinos de estilo ESP3D). Los valores se leen al entrar en la pantalla y se vuelven a escribir a través del transporte activo.

### [navigation_screens](navigation_screens.md) — Pantallas de navegación e información

La columna vertebral de la navegación: `main_screen.*`, el centro mostrado tras el arranque desde el que se accede a todas las pantallas de funciones (menú circular), y `information_screen.*`, que informa del sistema y del firmware (versiones, direcciones IP, opciones de compilación).

---

## Relación con los módulos específicos del firmware

cnc_shared contiene deliberadamente **ninguna lógica de protocolo**. El formateo de comandos, el análisis de los informes de estado, la transferencia de archivos, el sondeo y los flujos de cambio de herramienta se encuentran en los módulos de cada destino:

- [fluidnc_module](fluidnc_module.md) — destino FluidNC (`main/display/cnc/fluidnc/`)
- [grbl_module](grbl_module.md) — destino grbl (`main/display/cnc/grbl/`)
- [grblhal_module](grblhal_module.md) — destino grblHAL (`main/display/cnc/grblhal/`)

Las pantallas compartidas emiten comandos y consumen estado a través del gestor G-code común y de las capas de transporte de cliente (consulte [gcode_host](gcode_host.md) y [Communication_Transports](Communication_Transports.md)), y es eso lo que permite que una sola implementación de pantalla sirva a los tres dialectos de firmware.


## Documentos de diseño (repositorio)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
