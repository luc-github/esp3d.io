---
title: "Módulo FluidNC"
---

# Módulo FluidNC

## Descripción general

`fluidnc_module` proporciona la **capa de interfaz de usuario específica de FluidNC** para el firmware del mando CNC Pibot. Se sitúa en la parte inferior de la jerarquía de `UI_Framework_&_Screens` e implementa tres pantallas operativas más un componente compartido que son específicos del protocolo de comunicación del firmware FluidNC.

FluidNC utiliza extensiones de GCode y formatos de estado distintos (`$SD/List`, `M6T<n>`, `M61Q<n>`, `[PRB:...]`, `$SD/Run=`, `$SD/Delete=`, `$SD/Rename=`) que difieren de grbl y grblHAL. Este módulo encapsula toda esa lógica específica del protocolo y mantiene limpias las pantallas CNC compartidas.

### Posición en la arquitectura

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

Los módulos hermanos para otros destinos de firmware siguen el mismo patrón:
- `grbl_module` — pantallas específicas de grbl
- `grblhal_module` — pantallas específicas de grblHAL

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["Infraestructura de interfaz de usuario compartida"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["Plataforma principal"]
        XV["ESP3DValues (observable)"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## Relaciones entre componentes y flujo de datos

```mermaid
sequenceDiagram
    participant FW as Firmware de FluidNC
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as Pantalla de FluidNC
    participant LVGL as Interfaz LVGL (Core 1)

    FW->>GH: Respuesta de estado (posición, estado, [PRB:...])
    GH->>XV: actualizar valores observables
    XV->>Screen: callback de suscripción (Core 1)
    Screen->>LVGL: actualizar etiquetas / iconos (cambio detectado)
    LVGL->>Screen: evento de botón / codificador
    Screen->>GH: sendGcode(command)
    GH->>FW: comando GCode / en tiempo real
```

---

## Submódulos

### 1. Componente de estado de conexión

**Archivo:** `main/display/cnc/fluidnc/components/connection_status.h`  
**Documentación:** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

Un componente de superposición ligero y reutilizable que representa el estado de conexión actual como un icono clicable. Asocia cinco caracteres de estado de conexión (`?`, `A`, `T`, `C`, `.`) con estados visuales distintos y abre la pantalla compartida `connection_status_screen` al hacer clic.

Se sitúa en una esquina de cada pantalla de FluidNC (`change_tool`, `probe`) y expone una API estática auxiliar de posición (`get_alignment()`, `get_x_position()`, `get_y_position()`) para que las pantallas puedan colocarlo correctamente independientemente de la orientación de la pantalla.

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?" (predeterminado)
    Unknown --> Connecting : "T" (transporte)
    Connecting --> Connected : "C" (conectado)
    Connected --> AuthFailed : "A" (error de autenticación)
    Unknown --> RadioOff : "." (radio apagada)
    Connected --> RadioOff : "." (radio apagada)
    AuthFailed --> Connecting : reintentar
```

---

### 2. Pantalla de cambio de herramienta

**Archivo:** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**Documentación:** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

Implementa el flujo de trabajo completo de cambio de herramienta de FluidNC, con compatibilidad con dos modos:

| Modo | GCode | Comportamiento |
|------|-------|----------|
| **SET** (M61Q) | `M61Q<n>` | Establece el número de herramienta actual sin movimiento. Rápido, siempre permitido. |
| **CHANGE** (M6T) | `M6T<n>` | Secuencia manual completa de ATC: mover a la posición de cambio de herramienta → pausa HOLD → el usuario instala la herramienta → reanudar → sonda ETS. |

Máquina de estados interna:

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : M6T enviado (modo CHANGE)
    IDLE --> SUCCESS : M61Q enviado (modo SET)
    MOVING_TO_CHANGE --> WAITING_USER : Se detecta HOLD del firmware
    WAITING_USER --> PROBING : El usuario reanuda (inicio de ciclo)
    PROBING --> SUCCESS : El firmware vuelve a IDLE
    MOVING_TO_CHANGE --> FAILED : alarma / cancelación / tiempo de espera
    WAITING_USER --> CANCELLED : El usuario pulsa cancelar
    PROBING --> FAILED : alarma durante el sondeo
    SUCCESS --> [*]
    FAILED --> IDLE : Volver al estado editable
    CANCELLED --> IDLE : El firmware vuelve a IDLE
```

Tras el éxito de un M61Q (SET), la pantalla navega opcionalmente a [`probe_screen`](fluidnc_module_probe.md) para medir por contacto táctil la nueva longitud de herramienta.

**Características clave de la implementación:**
- Visualización de posición (MPos + WPos para X/Y/Z) con limitación de 250 ms para proteger LVGL del exceso de datos de 10 Hz
- Tiempo de seguridad de 60 segundos con reversión suave de `M61Q` al expirar
- Selector de herramienta navegable con el codificador (conmutación de modo + número de herramienta de destino) mediante `PanelComponent`

---

### 3. Pantalla de archivos

**Archivo:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Documentación:** [fluidnc_module_files.md](fluidnc_module_files.md)

Un explorador de archivos de la tarjeta SD construido sobre `ListMenuScreen` que utiliza el protocolo de streaming `$SD/List` de FluidNC. Los archivos llegan de forma asíncrona como líneas `[DIR:name]` / `[FILE:name|SIZE:bytes]` publicadas a través de `ESP3DValuesIndex::firmware_file_entry`.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : start_sd_listing() para subdirectorio
    Idle --> Collecting : start_sd_listing() para la raíz
    Searching --> Collecting : profundidad de DIR de destino encontrada
    Collecting --> Done : marcador de fin recibido
    Collecting --> Error : fallo de montaje detectado
    Collecting --> Timeout : watchdog activado (bloqueo de 10 s)
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**Cuatro modos de acción sobre archivos** (controlados por interruptor de hardware o por el conmutador táctil del pie de página):

| Modo | Acción al seleccionar el archivo |
|------|--------------------------|
| Process | Lanza `$SD/Run=<path>` → navega a la pantalla de estado |
| Macro | Alterna el archivo como macro mediante `macroManager` |
| Rename | Abre la entrada de texto → `$SD/Rename=<old>><new>` |
| Delete | Diálogo de confirmación → `$SD/Delete=<path>` |

**Seguridad de memoria:** la recopilación se detiene cuando el heap libre cae por debajo de 30 KB. Se activa un temporizador watchdog de 10 segundos si no llegan nuevas entradas.

---

### 4. Pantalla de sonda

**Archivo:** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**Documentación:** [fluidnc_module_probe.md](fluidnc_module_probe.md)

Implementa una secuencia de sondeo táctil de 4 pasos mediante G-code estándar (G38.2, G1, G10 L20 P0). Admite todos los ejes de FluidNC (X/Y/Z/A/B/C) con conjuntos de parámetros por eje (Offset, MaxTravel, Retract, FeedRate).

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : el usuario pulsa START
    PRE_CHECK --> SEEK : el firmware confirma IDLE
    SEEK --> RETRACT : [PRB:...:1] contacto detectado
    SEEK --> FAILED : [PRB:...:0] sin contacto / tiempo de espera agotado
    RETRACT --> FEED : el firmware devuelve IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] contacto preciso
    FEED --> FAILED : [PRB:...:0] sin contacto / tiempo de espera agotado
    APPLY_OFFSET --> SUCCESS : el firmware devuelve IDLE
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| Paso | GCode enviado | Propósito |
|------|-----------|---------|
| PRE_CHECK | `?` (en tiempo real) | Verificar que la máquina está en IDLE |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | Pasada rápida de sondeo |
| RETRACT | `G91 G1 <axis><retract> F200` | Alejarse de la superficie |
| FEED | `G91 G38.2 <axis><travel> F<rate/2>` | Sondeo lento y preciso |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Establecer el cero de coordenadas de trabajo |

**Seguridad del tiempo de espera:** se calcula dinámicamente como `(|max_travel| / feed_rate) × 60 × 1.5 + 5s`, limitado entre 10 s y 120 s.

La pantalla devuelve un `ProbeResult` (`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`) mediante una API estática entre pantallas, lo que permite a `change_tool_screen` encadenar el sondeo después del cambio de herramienta.

---

## Patrones compartidos clave

### Suscripciones de valores

Todas las pantallas de FluidNC se suscriben a los observables de `ESP3DValues` y reaccionan a los cambios en la tarea LVGL (Core 1). El ciclo de vida de suscripción/desuscripción está ligado a la creación de la pantalla y a `prepareForDestruction()`.

| Índice de valor | Utilizado por |
|-------------|---------|
| `server_status` | ConnectionStatusComponent (todas las pantallas) |
| `firmware_status` | change_tool, probe, files |
| `parser_state` | change_tool (extrae la herramienta actual `T<n>`) |
| `firmware_file_entry` | files (flujo de listado de SD) |
| `probe_status` | probe (`[PRB:x,y,z:ok]`) |
| `position_wx/wy/wz` | change_tool, probe |
| `position_mx/my/mz` | change_tool, probe |
| `axis_count` | probe |
| `axis_names` | probe (compatibilidad con UVW de grblHAL) |
| `pin_states` | probe (indicadores de finales de carrera) |

### Patrón de transición de pantalla

Todas las pantallas siguen el mismo patrón de transición seguro con dos temporizadores para evitar destruir objetos de LVGL dentro de los callbacks de eventos:

```mermaid
sequenceDiagram
    participant User as Evento de usuario
    participant Screen as Pantalla
    participant CT as cleanup_timer (disparo único)
    participant TT as transition_timer (retardo)
    participant NS as Pantalla siguiente

    User->>Screen: Liberación del botón
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

Las macros `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY` y `ESP3D_TRANSITION_TIMER_BODY` codifican este patrón de forma consistente.

### Limitación de la actualización de la posición

Todas las pantallas que muestran la posición de la máquina/de trabajo aplican una limitación de 250 ms por grupo, además de un temporizador de vaciado para capturar los valores omitidos:

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

Esto es crítico para la capacidad de respuesta de LVGL: las actualizaciones sin limitar provocarían 60 redibujados por segundo.

---

## Dependencias

| Dependencia | Función |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen, ListMenuScreen, FirmwareStatusComponent, PanelComponent, VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues, ESP3DSettings, ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler, ESP3DGCodeHandlerService (destino FluidNC) |
| LVGL (componente ESP-IDF) | Renderizado de la interfaz, temporizadores, eventos |

---

## Documentación relacionada

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — Detalle de ConnectionStatusComponent
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — Detalle de la pantalla de cambio de herramienta
- [fluidnc_module_files.md](fluidnc_module_files.md) — Detalle de la pantalla de archivos
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — Detalle de la pantalla de sondeo


## Documentos de diseño (repositorio)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
