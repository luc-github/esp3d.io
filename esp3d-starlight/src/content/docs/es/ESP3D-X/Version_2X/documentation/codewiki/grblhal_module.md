---
title: "Módulo grblHAL"
---

# Módulo grblHAL

## Descripción general

`grblhal_module` es la capa de integración de interfaz dedicada para el **firmware CNC grblHAL**. Se encuentra en `main/display/cnc/grblhal/` y aporta toda la lógica de pantalla, los componentes y el manejo del protocolo específicos de grblHAL, frente a la infraestructura CNC compartida en `cnc_shared` o a las pantallas independientes del firmware en `common_screens`.

grblHAL es un controlador de movimiento CNC en tiempo real avanzado, con funciones que requieren un manejo de la interfaz especializado:
- Un **protocolo manual de cambio de herramienta** basado en bytes en tiempo real específicos de grblHAL (`0xA3`) y en estados del firmware (`TOOL`)
- Un **listado plano de archivos de la tarjeta SD** mediante `$F` (recursivo, rutas completas, sin marcadores de directorio)
- Un **modo de conexión PASIVO** (estado `R`) en el que la sesión remota tiene acceso de solo lectura porque otro cliente mantiene el token de control
- Una **nomenclatura extendida de ejes** configurable mediante `$376` (esquema de renombrado UVW)
- Una **detección de sonda desconectada** mediante `|Pn:O` en los informes de estado

Este módulo reproduce la estructura de `grbl_module` y `fluidnc_module`; cada uno implementa variantes de pantalla específicas del firmware sobre la infraestructura compartida `cnc_shared` y el marco de interfaz común.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph grblhal_module["Módulo grblHAL (main/display/cnc/grblhal/)"]
        Router["Router de pantallas\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["Componente de estado de conexión\ncomponents/connection_status.h"]
        ChangeTool["Pantalla de cambio de herramienta\nscreens/change_tool_screen.cpp"]
        Files["Pantalla de archivos\nscreens/files_screen.cpp"]
        Probe["Pantalla de sondeo\nscreens/probe_screen.cpp"]
    end

    subgraph shared["CNC compartido (cnc_shared)"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["pantalla de información"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["Pantallas comunes"]
        InputScr["pantalla de entrada"]
        MsgBox["pantalla de cuadro de mensajes"]
        SplashScr["pantalla de inicio"]
    end

    subgraph platform["Plataforma principal"]
        Values["ESP3DValues\n(bus de eventos)"]
        GCodeHandler["esp3d_gcode_handler_service\n(destino grblHAL)"]
        UIManager["UIManager"]
    end

    Router -->|envía a| ChangeTool
    Router -->|envía a| Files
    Router -->|envía a| Probe
    Router -->|envía a| MainScr
    Router -->|envía a| JogScr
    Router -->|envía a| StatusScr
    Router -->|envía a| MacrosScr
    Router -->|envía a| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|se suscribe| Values
    Files -->|se suscribe| Values
    Probe -->|se suscribe| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|lee| Values
    UIManager -->|llama| Router
```

---

## Componentes del módulo

El módulo se organiza en cinco subcomponentes diferenciados:

| Submódulo | Archivo | Responsabilidad |
|---|---|---|
| [Enrutador de pantallas](#enrutador-de-pantallas) | `screens/esp3d_screen_type.cpp` | Dispatcher central `createScreen()` para todos los tipos de pantalla |
| [Estado de la conexión](#componente-de-estado-de-conexión) | `components/connection_status.h` | Indicador de conexión clicable con compatibilidad con el estado PASSIVE de grblHAL |
| [Pantalla de cambio de herramienta](#pantalla-de-cambio-de-herramienta) | `screens/change_tool_screen.cpp` | Cambio de herramienta M6 / M61Q con la máquina de estados completa del protocolo grblHAL |
| [Pantalla de archivos](#pantalla-de-archivos) | `screens/files_screen.cpp` | Explorador de la tarjeta SD que utiliza el listado plano `$F` de grblHAL |
| [Pantalla de sondeo](#pantalla-de-sondeo) | `screens/probe_screen.cpp` | Secuencia de sondeo G38.2 de varios pasos con aplicación del desplazamiento |

---

## Flujo de navegación por pantallas

```mermaid
flowchart LR
    Main["pantalla principal"] --> Jog["pantalla de desplazamiento"]
    Main --> Status["pantalla de estado"]
    Main --> Settings["pantalla de ajustes"]
    Main --> Files["pantalla de archivos ★"]
    Main --> Macros["pantalla de macros"]

    Settings --> SettingsList["pantalla de lista de ajustes"]
    Settings --> Info["pantalla de información"]

    Status --> ChangeTool["pantalla de cambio de herramienta ★"]
    Jog --> ChangeTool

    ChangeTool -->|aviso de sondeo| Probe["pantalla de sondeo ★"]
    Probe -->|resultado devuelto| ChangeTool

    Files -->|ejecutar archivo| Status
    Files -->|confirmar/eliminar| MsgBox["message_box_screen"]
    MsgBox -->|volver| Files

    ChangeTool -->|entrada numérica| Input["input_screen"]
    Input -->|volver| ChangeTool

    Probe -->|entrada numérica| Input
    Input -->|volver| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = pantallas específicas de grblHAL. Todas las demás pantallas se comparten mediante `cnc_shared` o `common_screens`.

---

## Enrutador de pantallas

**Archivo:** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**Documentación detallada:** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

La única función `createScreen(ESP3DScreenType)` del módulo es el **único punto de entrada** para todas las transiciones de pantalla dentro del destino de firmware grblHAL. La llaman todos los callbacks de transición basados en temporizadores de todo el sistema.

**Comportamientos clave:**
- Dirige a `mainScreen::create()`, `filesScreen::create()`, `probeScreen::create()`, `changeToolScreen::create()` y a todas las pantallas compartidas
- Compila condicionalmente las pantallas específicas de transporte (`scan_bt`, `wifi_scan`, `server_scan`, `output_selection`) según las marcas de compilación
- Recurre a `mainScreen::create()` cuando el tipo de pantalla es desconocido
- Gestiona la pantalla `connection_status` con un destino de retorno preconfigurado en `ESP3DScreenType::settings`

---

## Componente de estado de conexión

**Archivo:** `main/display/cnc/grblhal/components/connection_status.h`  
**Documentación detallada:** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

El `ConnectionStatusComponent` es un widget superponible pulsable que se muestra en todas las pantallas de CNC grblHAL. Renderiza un icono de conexión que refleja el estado actual del transporte y del servidor, y navega a `connection_status_screen` al hacer clic.

**Estados de conexión específicos de grblHAL:**

| Carácter de estado | Significado |
|---|---|
| `?` | Desconectado / no conectado |
| `A` | Autenticación fallida |
| `T` | Conectando (negociación con el transporte o el servidor en curso) |
| `C` | Conectado — control completo |
| `R` | Conectado — **solo lectura** (grblHAL PASSIVE: el token lo tiene otro cliente) |
| `.` | Radio apagada |

El estado `R` (PASSIVE) es exclusivo de grblHAL: indica que otro cliente tiene actualmente el token de control, lo que hace que el mando CNC sea de solo lectura. Este estado no está presente en las variantes grbl y fluidnc.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : inicial
    Disconnected --> Connecting : inicio del transporte
    Connecting --> Connected : acuse del servidor
    Connecting --> AuthFailed : credenciales incorrectas
    Connected --> ReadOnly : grblHAL PASIVO\n(token retenido por otro cliente)
    ReadOnly --> Connected : token liberado
    Connected --> Disconnected : enlace perdido
    AuthFailed --> Disconnected : reintentar
```

## Pantalla de cambio de herramienta

**Archivo:** `main/display/cnc/grblhal/screens/change_tool_screen.cpp`  
**Documentación detallada:** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

La pantalla de cambio de herramienta implementa el **protocolo manual de cambio de herramienta** de grblHAL (`T<n> M6`) y el comando instantáneo **set-current-tool** (`M61Q<n>`). Expone un panel de dos elementos (alternancia de modo + selector de herramienta de destino) y una barra virtual de 3 botones que se adapta dinámicamente al estado actual del protocolo.

### Modos de cambio de herramienta

| Modo | Comando | Descripción |
|---|---|---|
| **SET** (predeterminado) | `M61Q<n>` | Establece el número de herramienta actual sin movimiento (instantáneo) |
| **CHANGE** | `$341` y después `T<n> M6` | Cambio manual de herramienta completo de grblHAL: lectura del modo `$341`, la máquina se desplaza a la posición de cambio, el estado de herramienta se confirma automáticamente mediante el handler, el usuario instala la herramienta (+ `$TPW` en los modos 1-2 de `$341`) y a continuación se reanuda |

### Máquina de estados del protocolo de cambio de herramienta de grblHAL

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 enviado\n(modo CHANGE)
    IDLE --> SUCCESS : M61Q&#60;n&#62; enviado\n(modo SET)
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / desconocido\nT&#60;n&#62; M6 enviado
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignorado)
    MOVING_TO_CHANGE --> WAITING_USER : el firmware entra en el estado "TOOL"\n(el handler confirma 0xA3)
    WAITING_USER --> PROBING : el usuario solicita $TPW\n(sondeo de ajuste de herramienta, $341 1/2)
    WAITING_USER --> COMPLETING : el usuario envía ~ (inicio de ciclo)
    PROBING --> WAITING_USER : sondeo de $TPW finalizado\n(se vuelve a entrar en el estado TOOL)
    COMPLETING --> SUCCESS : el firmware vuelve a IDLE

    MOVING_TO_CHANGE --> FAILED : tiempo de espera agotado / ALARM
    MOVING_TO_CHANGE --> CANCELLED : el usuario cancela
    PROBING --> FAILED : ALARM / tiempo de espera agotado
    COMPLETING --> FAILED : tiempo de espera / ALARMA
    SUCCESS --> IDLE : nuevo ciclo
    FAILED --> IDLE : reiniciar
    CANCELLED --> IDLE : reiniciar
```

### Diseño de los botones virtuales según el estado

| Estado | Botón 0 (izquierda) | Botón 1 (centro) | Botón 2 (derecha) |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK (navegación del codificador) | START (si es válido) | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW (sonda, `$341` 1/2 o desconocido) | FINISH (~) | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

Cancelación / tiempo de espera / alarma: reinicio suave (no después de una alarma), alarma informada sin `M61Q` y, una vez en Idle, se vuelve a leer `$G` y se envía `M61Q<previous>` solo si ha cambiado el número de herramienta. Consulte [grblhal_module_change_tool](grblhal_module_change_tool.md).

Tras un `M61Q` correcto, aparece un **aviso de sonda** que pregunta al usuario si desea abrir la pantalla de sonda (`G38.2` para tocar la pieza en Z con la máquina en Idle — no `$TPW`, que solo es válido durante el estado Tool) u omitirlo. Navegar a la pantalla de sonda establece `probeScreen::setReturnScreen(change_tool)` y el resultado se consume al reentrar mediante `handleProbeScreenReturn()`.

---

## Pantalla de archivos

**Archivo:** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**Documentación detallada:** [grblhal_module_files.md](grblhal_module_files.md)

La pantalla de archivos ofrece un explorador de la tarjeta SD adaptado al protocolo de listado plano de archivos de grblHAL. A diferencia de la consulta por directorio (usada por otros firmwares), grblHAL devuelve **todos los archivos de forma recursiva en una única respuesta a `$F`** con rutas absolutas completas.

### Protocolo de la tarjeta SD de grblHAL

| Comando | Propósito |
|---|---|
| `$F` | Listar todos los archivos CNC de forma recursiva (plano, sin entradas `[DIR:]`) |
| `$F=<path>` | Ejecutar / llevar a cabo un archivo |
| `$FD=<path>` | Eliminar un archivo |

**No existe ningún comando de renombrado** en grblHAL. El interruptor físico de 4 posiciones se asigna así: Run / Macro / Delete / Run (la posición 3 repite Run en lugar de Rename).

### Arquitectura del listado de archivos

```mermaid
flowchart TD
    A["$F command enviado"] --> B["grblHAL transmite una lista plana\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["callback de onFileEntryUpdate()\npor cada línea recibida"]
    C --> D["process_listing_line()\nse completa la lista principal all_files_"]
    D --> E{"¿Es is_end_marker?\n[FILE_LIST_END]"}
    E -->|No| C
    E -->|Sí| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\nrenderiza ListMenuScreen"]

    H["El usuario navega por el directorio"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["Temporizador watchdog (intervalo de 1 s)"] -->|"10s de bloqueo"| K["Tiempo de espera: mostrar error"]
```

**Decisiones de diseño clave:**
- La lista maestra plana `all_files_` se construye una vez por escaneo y persiste entre cambios de pantalla (sobrevive a los diálogos de cuadros de mensajes)
- La navegación por directorios es **puramente local**: no es necesario un nuevo escaneo por directorio
- El centinela `[FILE_LIST_END]` lo sintetiza el manejador de gcode de grblHAL en la respuesta `ok` final
- Protección de memoria: la recopilación se detiene si la memoria libre del heap cae por debajo de 30 KB

### Modos de acción de archivo (control del interruptor)

| Posición del interruptor | Acción | Icono |
|---|---|---|
| 0 | Ejecutar archivo (`$F=<path>`) | Drive |
| 1 | Alternar la etiqueta de macro (lado del mando) | Robot |
| 2 | Eliminar archivo (`$FD=<path>`) | Trash |
| 3 | Ejecutar el archivo de nuevo (sin renombrarlo en grblHAL) | Drive |

---

## Pantalla de sondeo

**Archivo:** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**Documentación detallada:** [grblhal_module_probe.md](grblhal_module_probe.md)

La pantalla de sondeo ejecuta una **secuencia de sondeo CNC de 4 pasos** mediante comandos G-code estándar admitidos por grblHAL. Admite hasta 6 ejes (X/Y/Z/A/B/C), con nombres de eje configurables a través del parámetro `$376` de grblHAL (renombrado UVW).

### Máquina de estados de la secuencia de sondeo

```mermaid
stateDiagram-v2
    [*] --> IDLE : se abre la pantalla
    IDLE --> PRE_CHECK : el usuario pulsa START
    PRE_CHECK --> SEEK : el firmware confirma IDLE\n(? respuesta de consulta)
    SEEK --> RETRACT : [PRB:...:1] contacto detectado
    SEEK --> FAILED : [PRB:...:0] sin contacto / tiempo de espera agotado
    RETRACT --> FEED : el firmware vuelve a IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] contacto preciso
    FEED --> FAILED : [PRB:...:0] sin contacto / tiempo de espera agotado
    APPLY_OFFSET --> SUCCESS : el firmware vuelve a IDLE

    SEEK --> CANCELLED : el usuario pulsa STOP
    RETRACT --> CANCELLED : el usuario pulsa STOP
    FEED --> CANCELLED : el usuario pulsa STOP
    APPLY_OFFSET --> CANCELLED : el usuario pulsa STOP

    PRE_CHECK --> FAILED : ALARMA / estado de error
    SEEK --> FAILED : ALARMA
    RETRACT --> FAILED : ALARMA
    FEED --> FAILED : ALARMA
    APPLY_OFFSET --> FAILED : ALARMA

    SUCCESS --> IDLE : nueva sonda
    FAILED --> IDLE : reintentar
    CANCELLED --> IDLE : reintentar
```

### Comandos G-code por paso

| Paso | G-code enviado | Descripción |
|---|---|---|
| PRE_CHECK | `?` (byte en tiempo real) | Consulta el estado de la máquina — debe estar en IDLE para continuar |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | Sondeo rápido de primera pasada |
| RETRACT | `G91 G1 <axis><retract> F200` | Retroceso desde el punto de contacto |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | Sondeo lento y preciso de segunda pasada |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Establece el origen de coordenadas de trabajo |

### Parámetros de sondeo (por eje)

Cada eje mantiene sus propios parámetros de sondeo configurables, editables mediante PanelComponent:

| Parámetro | Etiqueta | Predeterminado (Z) | Descripción |
|---|---|---|---|
| Offset | `O:` | 10.0 mm | Compensación de longitud de herramienta / superficie aplicada tras el contacto |
| Max Travel | `T:` | −50.0 mm | Recorrido máximo de sondeo (negativo = hacia abajo en Z) |
| Retract | `R:` | 3.0 mm | Distancia de retroceso antes de la segunda pasada |
| Feed Rate | `F:` | 200 mm/min | Velocidad de sondeo de primera pasada (segunda pasada = F/2) |

### Comportamiento multi-eje y de conmutación

```mermaid
graph LR
    Switch["Interruptor de hardware\n(4 posiciones)"] -->|pos 0| X["Eje X"]
    Switch -->|pos 1| Y["Eje Y"]
    Switch -->|pos 2| Z["Eje Z"]
    Switch -->|"pos 3 (≤3 ejes)"| Lock["Bloqueo de usuario (conmutación)"]
    Switch -->|"pos 3 (≥4 ejes)"| ExtAxis["Eje extendido\nA / B / C"]
    ExtAxis -->|pulsación de btnAxe| NextAxis["Ciclos A → B → C → A"]
```

La pantalla de sonda también se puede llamar desde [Pantalla de cambio de herramienta](#pantalla-de-cambio-de-herramienta) como parte del flujo de trabajo de sonda posterior al cambio con `M61Q`. Los resultados se comunican de vuelta mediante `probeScreen::getResult()` / `setReturnScreen()`.

---

## Dependencias clave

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(pantallas principal, jog, estado,\nmacros y configuración)"]
    grblhal_module --> common_screens["common_screens\n(input_screen, message_box,\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager, ThemeStyles,\nResources)"]
    grblhal_module --> values["ESP3DValues\n(bus de eventos observables)"]
    grblhal_module --> gcode_target["Integración con el firmware CNC\n(destino cnc_grblhal:\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent,\nGenericScreen, ListMenuScreen,\nVirtualButtonsComponent)"]
```

| Dependencia | Propósito |
|---|---|
| `cnc_shared` | Pantallas CNC compartidas (principal, jog, estado, macros, ajustes) |
| `common_screens` | Diálogos modales (entrada, cuadro de mensajes), pantallas de escaneo de red |
| `ui_core` | UIManager, tokens de tema, carga de recursos |
| `ui_components` | PanelComponent, GenericScreen, ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | Controlador de gcode de grblHAL, PositionData, FirmwareMessage |
| `ESP3DValues` | Estado del sistema observable: firmware_status, parser_state, positions, probe_status, pin_states |
| `translations` | Cadenas localizadas para todos los textos de la interfaz |

---

## Comparación con los módulos de grbl y FluidNC

| Característica | grblHAL | grbl | FluidNC |
|---|---|---|---|
| Protocolo de cambio de herramienta | `$341` + `T<n> M6` + ack `0xA3` automático + `$TPW` | — | `M6T<n>` (comando único) |
| Establecer la herramienta actual | `M61Q<n>` | — | — |
| Listado de archivos | `$F` plano (todos los archivos, rutas completas) | `$F` por directorio | Por directorio mediante entradas del firmware |
| Eliminación de archivos | `$FD=<path>` | `$FD=<path>` | Comando del firmware |
| Renombrado de archivos | ❌ Sin compatibilidad | ❌ Sin compatibilidad | ✅ Con compatibilidad |
| Marcador de fin de SD | `[FILE_LIST_END]` (sintetizado) | Controlado por el firmware | Controlado por el firmware |
| Modo PASSIVE / solo lectura | ✅ estado `R` | ❌ | ❌ |
| Detección de sonda desconectada | ✅ indicador `\|Pn:O` | ❌ | ❌ |
| Renombrado de los ejes UVW (`$376`) | ✅ | ❌ | ❌ |

---

## Documentación de los submódulos

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — Despachador centralizado de creación de pantallas
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — Componente de estado de conexión con modo PASSIVE
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — Protocolo de cambio de herramienta M6/M61Q y máquina de estados
- [grblhal_module_files.md](grblhal_module_files.md) — Navegador de archivos de la tarjeta SD con listado `$F` plano
- [grblhal_module_probe.md](grblhal_module_probe.md) — Secuencia de sonda multipaso G38.2


## Documentos de diseño (repositorio)

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
