---
title: "Módulo FluidNC — Pantalla de sondeo"
---

# Módulo FluidNC — Pantalla de sondeo

## Introducción

La **pantalla de sondeo** es una pantalla de la interfaz específica de FluidNC que ofrece una interfaz interactiva de sondeo CNC en el mando. Orquesta ciclos completos de sondeo G38.2 —búsqueda rápida, retracción, avance preciso y aplicación del cero de coordenadas de pieza—, dirigidos por una máquina de estados determinista que reacciona al estado del firmware en tiempo real y a los mensajes `[PRB:...]` de FluidNC.

La pantalla está implementada en `main/display/cnc/fluidnc/screens/probe_screen.cpp` bajo el espacio de nombres `probeScreen` y expone una pequeña API pública para la comunicación entre pantallas.

Existen pantallas de sondeo paralelas para los destinos **grbl** y **grblHAL** (misma estructura, mismos comandos GCode). Este documento cubre únicamente la variante de FluidNC. Para la infraestructura compartida de la pantalla CNC, consulte [fluidnc_module.md](fluidnc_module.md) y [UI_Framework_Screens.md](UI_Framework_and_Screens.md).

---

## Arquitectura del módulo

```mermaid
graph TD
    subgraph "espacio de nombres probeScreen"
        CREATE["probeScreen::create()"]
        STATE["Probe State Machine\n(ProbeState enum)"]
        SEQ["Probe Sequence\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["Public API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "Capa de interfaz de LVGL"
        GS["GenericScreen\n(screen container + rotation)"]
        VB["VirtualButtonsComponent\n(OK / Play-Stop / Back)"]
        PC["PanelComponent\n(4 probe param items)"]
        FSC["FirmwareStatusComponent\n(overlay, deferred)"]
        CSC["ConnectionStatusComponent\n(overlay, deferred)"]
        AXIS["Axis Button\nbtnAxe + axe_label"]
        POS["Visualización de posición\n(WPos grande + MPos pequeña)"]
        PARAMS["Botones de parámetros de la sonda 2x2\nOffset / MaxTravel / Retract / FeedRate"]
        SBAR["Barra de estado de la sonda\n(etiqueta + spinner + icono)"]
        PINS["Indicadores de estado de los pines\n(7 cuadrados: X Y Z A B C P)"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["? (tiempo real)"]
        G2["G91 G38.2 recorrido del eje F avance"]
        G3["G91 G1 retractación del eje F avance"]
        G4["G91 G38.2 recorrido del eje F feed_half"]
        G5["G10 L20 P0 axis offset\n+ restore work unit / distance mode"]
        G6["! Feed Hold (realtime)\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## Relaciones entre componentes

```mermaid
graph LR
    subgraph "Módulo FluidNC"
        PROBE["probe_screen\n(este módulo)"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC compartido"
        MAIN["main_screen"]
    end

    subgraph "Infraestructura común de la interfaz de usuario"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n(InputEditor numérico)"]
    end

    subgraph "Plataforma principal"
        VALUES["ESP3DValues\n(sistema observable)"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(lock state, theme, orientation)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|usa| GS & PC & IS
    PROBE -->|se suscribe a| VALUES
    PROBE -->|envía GCode mediante| GCODE
    PROBE -->|lee el estado de bloqueo desde| UIMGR
    PROBE -->|traduce las etiquetas mediante| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|navega a| PROBE

    PROBE -.->|vuelve a| MAIN
    PROBE -.->|vuelve a| CT
```

---

## Estructuras de datos

### `ProbeAxisValues`

Almacena los cuatro parámetros de sonda configurables por el usuario **por eje**. Desde a14 se **almacenan en NVS** (ajustes `esp3d_<axis>_probe_params`, editables solo desde esta pantalla) como `"offset;max_travel;retract;feed_rate"`. Los ejes lineales guardan una sección por unidad de trabajo (`mm;…;in;…`, seleccionada por G20/G21 sin conversión, vea [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)); los ejes rotatorios (grados), una lista simple. `probe_axis_values_map` (con clave por el índice de eje real 0=X … 5=C) guarda en caché los valores de la unidad para la que se cargaron, con una unidad cargada por eje (-1 = no cargada, 0 = mm, 1 = inch); se vuelven a cargar cuando cambia la unidad de la sonda. Una edición se escribe en la sección de la unidad activa y la otra sección se conserva. Una lista almacenada con un formato incorrecto vuelve al valor predeterminado del ajuste.

| Campo | Predeterminado X/Y (mm / in) | Predeterminado Z (mm / in) | Predeterminado A/B/C (°) | Descripción |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | Desplazamiento de coordenadas de trabajo aplicado mediante `G10 L20` tras el sondeo |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | Recorrido máximo de la sonda; negativo = sondeo hacia el origen de la máquina |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | Distancia de retroceso tras el primer contacto (siempre positiva) |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | Avance de búsqueda y de retroceso; el avance preciso usa la mitad de este valor |

**Unidad de la sonda (a14):** la unidad de un eje lineal es la unidad de trabajo G20/G21, o la unidad de informe (`$13` / `report_inches`) cuando `esp3d_jog_position_unit` ("Commands in position unit") está activada, leída en cada creación de la pantalla; los ejes rotatorios nunca están en pulgadas. Los valores se muestran y se envían con hasta 4 decimales (se eliminan los ceros finales): un decimal se usa para redondearlos (una placa de 15.05 mm pasó a `Z15.1`, 0.59 in pasó a `Z0.6`). El avance es un entero en mm/min y tiene 1 decimal en in/min.

### `ProbeResult` (público)

Se usa para la comunicación entre pantallas. Declarado en `probe_screen.h`.

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState` (interno)

Enum de máquina de estados interno que controla qué comandos GCode se envían y qué respuestas del firmware se esperan.

| Estado | Descripción |
|---|---|
| `IDLE` | Listo, a la espera de la acción del usuario |
| `PRE_CHECK` | La máquina ya está en Idle: se inicia de inmediato (el valor se lee directamente, ya que ESP3DValues solo notifica al cambiar); en caso contrario se envía `?` y la pantalla espera a Idle. Un estado no-Idle estable que nunca pasa a Idle por sí solo (Hold, Alarm, Door, error) rechaza el inicio y lo indica; los estados transitorios (Run, Jog, Home) esperan |
| `SEEK` | Sonda rápida G38.2 en curso, esperando `[PRB:...]` |
| `RETRACT` | Retracción `G1` en curso, esperando a Idle |
| `FEED` | G38.2 lento y preciso en curso, esperando `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` en curso, esperando a Idle |
| `SUCCESS` | Secuencia completada, desplazamiento aplicado |
| `FAILED` | Algún paso produjo un error, una alarma o la ausencia de contacto |
| `CANCELLED` | El usuario pulsó STOP: se envía feed hold y la siguiente reanudación se arma como un soft reset |

---

## Máquina de estados de la secuencia de sonda

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : El usuario pulsa PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\nenviar G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM o error\no Hold / Door estable al inicio
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\nesperando

    SEEK --> RETRACT : probe_status contacto 1\nenviar G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contacto 0\nno se detecta contacto
    SEEK --> FAILED : firmware_status ALARM o error

    RETRACT --> FEED : firmware_status IDLE\nenviar G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM o error

    FEED --> APPLY_OFFSET : probe_status contacto 1\nenviar G10 L20 P0
    FEED --> FAILED : probe_status contacto 0
    FEED --> FAILED : firmware_status ALARM o error

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\noffset aplicado, modos restaurados
    APPLY_OFFSET --> FAILED : firmware_status ALARM o error

    SUCCESS --> IDLE : El usuario pulsa PLAY de nuevo
    FAILED --> IDLE : El usuario pulsa PLAY de nuevo
    CANCELLED --> IDLE : El usuario pulsa PLAY de nuevo

    SEEK --> CANCELLED : El usuario pulsa STOP\nenviar feed-hold
    RETRACT --> CANCELLED : El usuario pulsa STOP\nenviar feed-hold
    FEED --> CANCELLED : El usuario pulsa STOP\nenviar feed-hold
    APPLY_OFFSET --> CANCELLED : El usuario pulsa STOP\nenviar feed-hold
```

> **Seguridad por tiempo de espera**: Se inicia un temporizador LVGL de un solo disparo en `startProbeSequence()` y cubre **toda** la secuencia: SEEK = `|max_travel|` a `feed_rate`, RETRACT = `retract` a `feed_rate`, FEED = `|max_travel|` a `feed_rate / 2`. Su duración es `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (el límite era de 120 s, demasiado corto con el paso a media velocidad en recorridos largos). Al expirar, se envía la retención de avance (`!`) y el estado pasa a `FAILED`.

> **STOP (a14):** a la retención de avance le sigue `esp3dGcodeHandler.requestResetBeforeResume()`: reanudar reiniciaría el movimiento de sondeo cancelado, por lo que el siguiente `~` se convierte en una purga del host + un reinicio suave (consulte [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)). La retención mantiene la máquina, y el informe CANCELLED / FAILED, en su estado hasta que el usuario actúe. Pulsar STOP de nuevo en CANCELLED no envía nada (no hay un segundo `!`). Los valores de error se comparan sin distinguir mayúsculas y minúsculas (`ERROR:<code>`, `ERROR:<msg>` o una línea `Error:` sin procesar).

---

## Comandos GCode

| Paso de sondeo | GCode enviado | Notas |
|---|---|---|
| `PRE_CHECK` | `?` (en tiempo real), solo si no está ya en Idle | Confirma que la máquina está en Idle antes de empezar |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Paso de sondeo rápido; `max_travel` puede ser negativo (p. ej., Z hacia abajo) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Retracción en la dirección opuesta al signo de `max_travel`, a la velocidad de avance del usuario (un `F200` fijo significaba 200 in/min en G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Sondeo preciso y lento |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, después la línea de restauración | Fija el cero de coordenadas de trabajo en la posición sondeada + el desplazamiento; después restaura la unidad de trabajo y el modo de distancia leídos de `[GC:]` al inicio |
| STOP / Tiempo de espera | `!` (retención de avance en tiempo real) | Se envía al cancelar el usuario o al expirar el tiempo de espera de seguridad |

**Palabras modales (`prepareProbeModalState()`, a14):** cada línea de sondeo es G91 y lleva una palabra de unidad (`G20` / `G21`) cuando la unidad de sondeo no es la unidad de trabajo (informar la unidad con `esp3d_jog_position_unit`, o un eje rotatorio en G20). Ambas son modales, por lo que la última línea de una secuencia correcta restaura el modo de distancia y la unidad de trabajo leídos de `[GC:]`. No se restaura nada tras un fallo (alarma) o un STOP (retención y, después, reinicio al reanudar): el reinicio restaura los modos predeterminados del controlador, y una línea en cola se rechazaría en alarma. Con un estado del analizador desconocido (aún sin `[GC:]`) no se restaura nada.

La letra del eje se resuelve a partir de `ESP3DValuesIndex::axis_names` para respetar correctamente la denominación UVW de grblHAL `$376` (p. ej., `U`, `V`, `W` en lugar de `A`, `B`, `C`). FluidNC recurre a `XYZABC` cuando el campo está ausente.

---

## Diseño de la interfaz

La pantalla utiliza un contenedor `GenericScreen` con tres zonas:

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **Botón de eje** (`btnAxe`): muestra la letra del eje activo o un icono de bloqueo. Al tocarlo, recorre los ejes en modo táctil; el modo de interruptor físico utiliza la posición física.
- **Visualización de posición**: dos etiquetas apiladas — WPos (fuente grande, coordenadas de trabajo) y MPos (fuente mediana, coordenadas de máquina) para el eje seleccionado.
- **Botones de parámetros (cuadrícula de 2×2)**: `O:` desplazamiento, `T:` recorrido máximo, `R:` retractación, `F:` velocidad de avance. Los cuatro son elementos de `PanelComponent` y se pueden navegar con el codificador.
- **Barra de estado**: una etiqueta de texto desplazable más un spinner (estados activos) o un icono de color (`ok_b` verde = SUCCESS, `close_b` rojo = FAILED/CANCELLED).
- **Indicadores de pin**: 7 etiquetas cuadradas pequeñas (X Y Z A B C P) que aparecen o desaparecen según los estados activos de los pines procedentes de `[PRB:...]` y de las entradas de límite; solo se muestran los pines hasta `axis_count` (el pin P=sonda siempre es visible).
- **Botón 1 (centro)**: el icono cambia dinámicamente entre `play_b` y `stop_b` para reflejar el estado actual de la sonda.

---

## Flujo de datos de la suscripción de valores

```mermaid
flowchart LR
    FW["FluidNC Firmware\n(serial / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(parses FluidNC output)"]
    VAL["ESP3DValues\n(observable store)"]

    FW -->|GCode sin procesar y estado| GH
    GH -->|campos analizados| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\nstate machine transitions"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\ncontact detection"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED if probing active"]
    VAL -->|axis_count| ACU["on_axis_count_update\nreinicializar parámetros, redibujar la interfaz del eje"]
    VAL -->|pin_states| PST["on_pins_state_update\ndetectar cambios y luego updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\ncon limitación de 250ms por grupo"]
    VAL -->|server_status| CSU["on_connection_status_update\nbloqueo o desbloqueo del sistema"]
```

### Optimizaciones de rendimiento

| Capa | Mecanismo | Detalle |
|---|---|---|
| **Capa 2** — Estados de los pines | Detección de cambios en la cadena | `last_known_pin_states[]` se compara mediante `strcmp`; se omiten las 7 llamadas de ocultar/mostrar de LVGL cuando la cadena no cambia (los callbacks se activan a 10 Hz) |
| **Capa 3** — Visualización de posición | Limitación por marca de tiempo por grupo | Separados `last_wpos_display_update_ms` / `last_mpos_display_update_ms`; intervalo mínimo de 250 ms por grupo para que los callbacks de WPos y MPos se limiten de forma independiente |
| **Capa 3** — Vaciado de posición | `position_flush_timer` | Se activa cada 300 ms para aplicar cualquier actualización pendiente sujeta a limitación, garantizando que no se pierda ninguna actualización de forma permanente |
| **Superposiciones diferidas** | `lv_timer_create` al inicio | `FirmwareStatusComponent` y `ConnectionStatusComponent` se crean después de `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` para evitar bloquear el pintado inicial de la pantalla |

---

## Compatibilidad multi eje

La pantalla admite de 3 a 6 ejes físicos mediante `axis_count` (controlado por `ESP3DValuesIndex::axis_count`):

```mermaid
flowchart TD
    AC["valor de axis_count"] --> A3["3 ejes\nRanura 0=X  1=Y  2=Z\nRanura 3 = posición LOCK"]
    AC --> A4["4 ejes\nRanura 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 o 6 ejes (extendido)\nRanura 0=X  1=Y  2=Z\nLa ranura 3 recorre A, B, C\nmediante extended_axis_index"]
```

**Modo táctil** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): al tocar la etiqueta del eje se recorren **todos** los ejes reales en un bucle (X→Y→Z→A→…→X). La posición de bloqueo no forma parte del ciclo táctil: el bloqueo se gestiona desde la pantalla principal.

**Modo de interruptor de hardware** (`ESP3D_HARDWARE_SWITCH_FEATURE`): el interruptor físico de 4 posiciones controla la selección de eje. El botón de la etiqueta del eje solo es pulsable cuando `axis_count > 4` y el interruptor está en la posición 3, para recorrer el eje extendido (A/B/C).

Los valores de los parámetros de la sonda (offset, max_travel, retract, feed_rate) se almacenan por índice de eje real. `initializeProbeAxisValues()` solo inserta las entradas **faltantes**: las ediciones existentes del usuario nunca se sobrescriben.

---

## Ciclo de vida y limpieza de la pantalla

```mermaid
sequenceDiagram
    participant Caller as Llamante (p. ej. main_screen)
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: Nuevo GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: Suscribirse a ESP3DValues (14 índices)
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: La pantalla está activa, el usuario interactúa

    PS->>PS: El usuario pulsa Atrás (onButton2Release)
    PS->>LVGL: cleanup_timer activa prepareForDestruction
    PS->>PS: Detener la secuencia de sondeo si está activa (enviar feed-hold)
    PS->>PS: cancelar probe_timeout_timer
    PS->>PS: cancelar position_flush_timer
    PS->>PS: cancelar la suscripción de los 14 índices de ESP3DValues
    PS->>LVGL: transition_timer llama a createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE activa onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: eliminar la instancia de GenericScreen
```

La destrucción sigue el patrón estándar de macro `ESP3D_TRANSITION_*` compartido por todas las pantallas. `prepareForDestruction()` está protegida contra la doble ejecución mediante las banderas `cleanup_executed_` e `is_prepared_for_destruction_`. Si la secuencia de sondeo está activa cuando se desencadena la destrucción, se envía una retención de avance en tiempo real (`!`) antes de cancelar la suscripción.

---

## API pública

Declarada en `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Función | Firma | Descripción |
|---|---|---|
| `create` | `void create()` | Crea y carga la pantalla de sondeo. Lanza `std::runtime_error` en caso de fallo crítico de asignación de memoria (screen, PanelComponent). |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Sobrescribe el destino de retorno predeterminado (pantalla principal). Debe llamarse **antes** de `create()` si un llamador personalizado necesita recibir el resultado. Se restablece al valor predeterminado después de cada transición. |
| `clearResult` | `void clearResult()` | Restablece `last_result` a `ProbeResult::NONE`. Debería llamarse antes de navegar a la pantalla de sondeo. |
| `getResult` | `ProbeResult getResult()` | Devuelve el resultado de la última secuencia de sondeo completada. |

### Flujo típico del llamador (p. ej., `change_tool_screen`)

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: El usuario ejecuta la secuencia de sondeo hasta completarla

    PS->>CT: Navega de vuelta a change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult SUCCESS or FAILED or CANCELLED
```

---

## Dependencias

| Dependencia | Rol | Referencia |
|---|---|---|
| `GenericScreen` | Contenedor de pantalla host, rotación, `VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | Lista navegable con codificador de los 4 elementos de parámetros de la sonda | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | Superposición que muestra el estado de la máquina FluidNC | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | Superposición que muestra el estado de la conexión de transporte | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | `InputEditor` numérico para editar los parámetros de la sonda | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | Sistema observable: las suscripciones controlan todas las actualizaciones de la interfaz | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | Envía G38.2 / G1 / G10 y los comandos en tiempo real `?` / `!` | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | Estado de bloqueo (usuario + sistema), tokens de tema, ángulo de orientación | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | Todas las cadenas visibles para el usuario (etiquetas de los pasos, mensajes de error) | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | Reloj monótono de alta resolución para las marcas de tiempo del limitador de posiciones | Integrado en ESP-IDF |

---

## Notas clave de implementación

- **Ningún `std::string` en el formateo de las rutas críticas**: los valores mostrados de los parámetros de la sonda se formatean en un `char buffer[32]` de tamaño fijo con `snprintf`, lo que evita la asignación en el heap en las rutas de alta frecuencia.
- **`std::map` para los valores de la sonda**: aceptable porque el mapa solo se accede durante la interacción del usuario (selección de eje, edición de parámetros, inicio de la secuencia), nunca dentro de un callback de suscripción de alta frecuencia.
- **Sin excepciones desde los callbacks del temporizador de LVGL**: la creación diferida de la superposición usa `new (std::nothrow)` y registra los errores en lugar de lanzarlos; una excepción no capturada dentro de un callback del temporizador de LVGL invocaría `std::terminate` y reiniciaría la placa.
- **Resolución de la letra del eje en el momento de la llamada**: `getAxisLetter()` lee `ESP3DValuesIndex::axis_names` en cada llamada (sin caché) para reflejar correctamente la denominación UVW de grblHAL `$376` durante toda la sesión sin necesidad de volver a renderizar al cambiar los ajustes.
- **Persistencia del foco en la ida y vuelta de InputEditor**: `saved_focus_item_id` guarda el elemento que se está editando antes de navegar a `input_screen`. Al recrear la pantalla (al volver de InputEditor), `panel_component->setFocusedItem(saved_focus_item_id)` restaura inmediatamente el resaltado visual.
- **Máquina de estados de doble callback**: `firmware_status` controla las transiciones de fase (detecta Idle entre pasos), mientras que `probe_status` confirma o descarta el contacto físico dentro de las fases SEEK y FEED. Se necesitan ambos callbacks; ninguno de ellos por sí solo es suficiente para avanzar correctamente la secuencia.
- **Posiciones al cambiar de eje (a14)**: ESP3DValues solo notifica cuando hay un cambio, por lo que una máquina en reposo nunca las actualiza; la pantalla lee los valores actuales del nuevo eje en lugar de mantener el eje anterior o `0000.000`.
- **Insignias de los botones de posición (a14)**: la unidad de las posiciones informadas (`mm` / `in`, `position_unit.h`) en la parte superior derecha, y la WCS activa (la que sobrescribe `G10 L20 P0`) en la parte inferior derecha, actualizadas en cada apertura (en grbl / grblHAL el estado del analizador solo se consulta en la conexión; `$G` se vuelve a enviar salvo que no haya conexión).
- **Abierta desde la pantalla de cambio de herramienta (a14)**: la sonda se ajusta a Z y la línea de estado indica al usuario qué debe hacer en lugar de `Idle` (no se mueve nada hasta Play).
- **Respuesta visual del bloqueo**: cuando `UIManager::getLockState()` es `true`, todos los elementos interactivos (botones de parámetros, etiquetas de posición, elementos del panel) reciben `LV_OPA_30` y `LV_STATE_DISABLED`. El `VirtualButtonsComponent` se vuelve a renderizar con estilos que tienen en cuenta el bloqueo. El bloqueo se activa bien por la posición 3 del interruptor físico (modo ≤ 3 ejes) o por un transporte no conectado (`server_status != "C"`).


## Documentos de diseño (repositorio)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
