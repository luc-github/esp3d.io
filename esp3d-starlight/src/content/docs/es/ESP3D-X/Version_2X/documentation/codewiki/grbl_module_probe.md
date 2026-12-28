---
title: "grbl_module_probe"
---

# grbl_module_probe

## Introducción

`grbl_module_probe` es la **pantalla de sondeo de longitud de herramienta / cero de pieza** específica del firmware grbl. Ofrece una interfaz de sondeo CNC a pantalla completa que ejecuta un ciclo de sondeo G38.2 de dos pasadas en cualquier eje disponible, permite al usuario configurar cuatro parámetros por eje (desplazamiento, recorrido máximo, distancia de retractación, velocidad de avance), muestra en tiempo real las posiciones de pieza y de máquina, indica los estados activos de los pines de final de carrera y de sondeo, y escribe el resultado en el sistema de coordenadas de trabajo mediante `G10 L20 P0`.

**Archivos fuente:**
- `main/display/cnc/grbl/screens/probe_screen.cpp` — implementación completa (namespace `probeScreen`)
- `main/display/cnc/grbl/screens/probe_screen.h` — API pública (`create`, `setReturnScreen`, `clearResult`, `getResult`, `ProbeResult`)

La pantalla es un módulo de grbl de primera clase: se suscribe directamente a los observables de `ESP3DValues`, envía código G a través de `esp3dGcodeHandler` y se integra con el sistema de bloqueo compartido `UIManager` para el control de acceso por conexión.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        PS[espacio de nombres probeScreen\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["Componentes de UI"]
        GS[GenericScreen]
        PC[PanelComponent\n4 elementos de parámetros de sonda]
        VBC[VirtualButtonsComponent\nOK · Reproducir/Detener · Atrás]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\neditor numérico]
    end

    subgraph values["Núcleo - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["Integración con el firmware CNC"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["Pantalla que llama"]
        CTS[change_tool_screen\no main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"posee"| GS
    GS -->|"aloja"| VBC
    GS -->|"aloja"| PC
    PS -->|"creación diferida"| FSC
    PS -->|"creación diferida"| CSC
    PS -->|se suscribe| FW
    PS -->|se suscribe| PRB
    PS -->|se suscribe| ERR
    PS -->|se suscribe| AC
    PS -->|se suscribe| PIN
    PS -->|se suscribe| WP
    PS -->|se suscribe| MP
    PS -->|se suscribe| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## Diseño de la interfaz

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — indicador de eje en la parte superior central. Pulsable en las compilaciones solo táctiles (recorre todos los ejes) o solo en la ranura de ejes extendidos en las compilaciones con interruptor físico. Se convierte en un icono `lock_b` cuando el interruptor está en la posición 3 en máquinas de ≤3 ejes.
- **`position_big_label`** — posición de trabajo actual (WPos) del eje seleccionado, fuente grande (22 px).
- **`position_small_label`** — posición actual de la máquina (MPos), con el prefijo `MPos:`, fuente mediana (14 px).
- **Botones de parámetros de la sonda** — cuadrícula de 2×2, cada uno navegable mediante `PanelComponent` y pulsable para abrir un editor numérico.
- **Barra de estado** — izquierda: etiqueta de texto desplazable; derecha: spinner de LVGL (activo) o icono (`ok_b` verde / `close_b` rojo).
- **Indicadores de estado de los pines** — hasta 8 cuadrados compactos (X Y Z A B C P O), ocultos cuando el pin está inactivo.
- **Botones virtuales** — OK (alternar el modo del codificador), Play/Stop (iniciar/abortar la sonda), Back (volver).

---

## Tipos de datos

### `ProbeResult` (público, `probe_screen.h`)

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

Se utiliza para la comunicación entre pantallas. La pantalla que realiza la llamada (por ejemplo, `change_tool_screen`) lee este valor después de que el usuario vuelve de la pantalla de sondeo mediante `probeScreen::getResult()`.

### `ProbeState` (privado, máquina de estados interna)

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues` (privado, parámetros por eje)

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

Se almacena en un `std::map<uint32_t, ProbeAxisValues>` con clave el índice de eje real (0=X, 1=Y, 2=Z, 3=A/U, 4=B/V, 5=C/W). Los valores sobreviven a los cambios en el número de ejes: `initializeProbeAxisValues()` solo inserta las entradas que faltan y conserva cualquier modificación realizada por el usuario durante la sesión.

### `ProbeInputContext` (privado, estado del editor de entrada)

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

Lo rellena `openInputEditorForProbeParam()` inmediatamente antes de lanzar `inputScreen::show_numeric_input()`. Se mantiene en una variable estática porque la pantalla de entrada es una pantalla LVGL independiente que destruye y vuelve a crear el contexto de la pantalla de sondeo.

---

## Máquina de estados de la secuencia de sondeo

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : pantalla creada

    IDLE --> PRE_CHECK : Botón 1 (Reproducir)\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : Botón 1 (Parar)\nstopProbeSequence()
    RETRACT --> CANCELLED : Botón 1 (Parar)
    FEED --> CANCELLED : Botón 1 (Parar)
    APPLY_OFFSET --> CANCELLED : Botón 1 (Parar)

    PRE_CHECK --> FAILED : tiempo de espera
    SEEK --> FAILED : tiempo de espera
    RETRACT --> FAILED : tiempo de espera
    FEED --> FAILED : tiempo de espera
    APPLY_OFFSET --> FAILED : tiempo de espera

    SUCCESS --> IDLE : Botón 1 (Reproducir) pulsado de nuevo
    FAILED --> IDLE : Botón 1 (Reproducir) pulsado de nuevo
    CANCELLED --> IDLE : Botón 1 (Reproducir) pulsado de nuevo
```

**Estados activos** (spinner visible, el botón Play pasa a Stop): `PRE_CHECK`, `SEEK`, `RETRACT`, `FEED`, `APPLY_OFFSET`.

**Estados finales** (icono visible, `ProbeResult` definido): `SUCCESS` → `ok_b` verde; `FAILED` / `CANCELLED` → `close_b` rojo.

Las transiciones se controlan mediante dos callbacks de suscripción independientes:
- `on_firmware_status_update` — reacciona a `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"` en el observable `firmware_status`.
- `on_probe_status_update` — analiza `[PRB:x,y,z:0|1]` desde el observable `probe_status`.

---

## Comandos G-code

| Fase | Plantilla de comando | Ejemplo (eje Z) | Notas |
|---|---|---|---|
| `PRE_CHECK` | `?` (en tiempo real) | `?` | Consulta de estado en tiempo real de alta prioridad |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | Relativo, se detiene al contactar o al completar el recorrido |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | La dirección es opuesta al signo de `max_travel`; velocidad de avance del usuario desde a14 (antes era un `F200` fijo) |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | Mitad de velocidad para mayor precisión |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | Establece el cero de la WCS con el desplazamiento del espesor de la placa |
| Parada / tiempo de espera | `!` (en tiempo real) | `!` | Parada de avance de alta prioridad enviada por `stopProbeSequence()` |

`[axis]` se resuelve mediante `getAxisLetter(real_index)`, que lee el observable `axis_names` (`"XYZUVW"` / `"XYZABC"`) respetando el renombrado UVW de grblHAL `$376`. Si no está definido, se usa `"XYZABC"` (grbl estándar siempre usa `"XYZABC"`).

---

## Sistema de parámetros de sondeo

Los cuatro parámetros se muestran en una cuadrícula de botones de 2×2 y son editables de forma independiente para cada eje:

| Índice del botón | Etiqueta corta | Etiqueta completa | Unidad | Restricciones | Z predeterminado | X/Y predeterminado |
|---|---|---|---|---|---|---|
| 0 | `O:` | Desplazamiento | mm / in | −9999.9 … +9999.9, 3 decimales | 10.0 | 0.0 |
| 1 | `T:` | Recorrido máximo | mm / in | −9999.9 … +9999.9, 3 decimales | −50.0 | +30.0 |
| 2 | `R:` | Distancia de retractación | mm / in | 0.0 … +9999.9, 3 decimales | 3.0 | 5.0 |
| 3 | `F:` | Velocidad de avance | mm-o-in/min | 1.0 … +9999.9, 0 decimales (entero) | 200 | 300 |

Los conjuntos predeterminados difieren según la familia de ejes:
- **X, Y** — desplazamiento=0, recorrido=+30, retractación=5, avance=300
- **Z** — desplazamiento=10, recorrido=−50 (negativo = hacia la pieza de trabajo), retractación=3, avance=200
- **A/B/C (rotatorio)** — desplazamiento=0, recorrido=+360, retractación=10, avance=100

### Flujo de edición

1. El usuario toca un botón de parámetro (o navega con el codificador y después pulsa OK).
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`.
3. Se lanza `inputScreen::show_numeric_input()` con el título, el valor actual, la unidad, el mínimo/máximo y el número de decimales.
4. Al confirmar, se activa el callback de la función C `probeParamInputCallback(value, user_data)`.
5. `onProbeParamValueChanged(item_id, new_value)` actualiza `probe_axis_values_map[effective_index]` y refresca la etiqueta del botón.
6. El foco se restaura al elemento editado y se vuelve a aplicar el resaltado de su borde.

La cadena de unidad de los elementos 0–2 se resuelve a partir del observable `current_unit` (`"1"` = pulgada / cualquier otro valor = mm). El elemento 3 añade `/min` mediante la etiqueta de traducción `unit_per_min`.

---

## Gestión de ejes

### Modos de selección

| Marca de compilación | Alternancia de ejes | Comportamiento del bloqueo |
|---|---|---|
| Solo táctil (`!ESP3D_HARDWARE_SWITCH_FEATURE`) | Tocar `btnAxe` recorre TODOS los ejes reales (X→Y→Z→A→…→X) | Sin posición de bloqueo |
| Interruptor de hardware (`ESP3D_HARDWARE_SWITCH_FEATURE`) | `btnAxe` solo es pulsable cuando `axis_count > 4` y `axis_index == 3`; recorre los ejes extendidos (A/B/C) | Posición 3 del interruptor en una máquina de ≤3 ejes = bloqueo del usuario |

### Índice de eje efectivo

`getCurrentAxisEffectiveIndex()` asigna la posición de la interfaz (`axis_index` 0–3) y `extended_axis_index` al índice de eje real (0–5):

| `axis_count` | `axis_index` | `extended_axis_index` | Índice real |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≤ 3 | 3 | — | estado de bloqueo (sin sonda) |
| 4 | 0/1/2/3 | — | 0/1/2/3 (X/Y/Z/A) |
| ≥ 5 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≥ 5 | 3 | 0/1/2 | 3/4/5 (A/B/C) |

### Compatibilidad con el renombrado UVW

Tanto la etiqueta del eje mostrada (`getAxisName` → `getAxisLetter`) como todos los comandos G-code (`getAxisLetter`) resuelven las letras de los ejes a partir del observable `axis_names`. En una máquina grblHAL con `$376=1`, el 4.º eje se sondea como `U` (no como `A`). Cuando `axis_names` no está definido (grbl estándar, o grblHAL con ≤ 3 ejes), el valor alternativo es `"XYZABC"`.

Cada letra de eje se almacena en un almacenamiento estático por índice (`static char letters[6][2]`) para que el puntero devuelto siga siendo válido más allá de la llamada.

---

## Visualización de la posición

Dos etiquetas de LVGL muestran la posición actual del eje, actualizada mediante suscripciones de `ESP3DValues` a los doce observables de posición:

- **`position_big_label`** — WPos (`position_wx` … `position_wc`), fuente grande (22 px).
- **`position_small_label`** — MPos (`position_mx` … `position_mc`), con el prefijo `MPos:`, fuente mediana (14 px).

### Limitación (Capa 3)

Los callbacks de posición se activan a 10 Hz (uno por campo del informe de estado). Un intervalo mínimo de visualización de 250 ms evita que LVGL se sature:

- Los grupos WPos y MPos mantienen **marcas de tiempo separadas** (`last_wpos_display_update_ms` / `last_mpos_display_update_ms`) porque todos los callbacks de un mismo informe de estado llegan en el mismo tick de LVGL. Una marca de tiempo compartida dejaría al segundo grupo sin actualizaciones.
- Cuando se aplica la limitación, se establece un indicador pendiente por grupo (`wpos_update_pending` / `mpos_update_pending`). Un `position_flush_timer` se activa cada 300 ms para capturar cualquier actualización perdida.
- Cuando el eje mostrado recibe un valor nuevo y se supera la puerta de limitación, el indicador pendiente correspondiente se limpia de inmediato.

---

## Indicadores de estado de los pines

Ocho etiquetas cuadradas compactas muestran la actividad de los pines de final de carrera y de sonda:

| Índice | Pin | Carácter de origen | Visibilidad |
|---|---|---|---|
| 0–5 | X Y Z A B C (o U V W según `$376`) | `getAxisLetter(i)` | Oculto cuando el índice ≥ `axis_count` |
| 6 | Sonda activada (P) | `'P'` (fijo) | Ranura siempre visible |
| 7 | Sonda desconectada (O) | `'O'` (fijo) | Extensión de grblHAL; mutuamente excluyente con P |

Las etiquetas se encuentran en dos contenedores `LV_FLEX_FLOW_ROW`:
- `pins_container_linear` — X, Y, Z (arriba a la izquierda, posición absoluta).
- `pins_container_rotary` — A, B, C, P, O (arriba a la derecha, `LV_ALIGN_TOP_RIGHT`).

Los elementos flex ocultos no ocupan espacio horizontal, por lo que `O` reutiliza la ranura de `P` sin ningún coste de diseño.

### Detección de cambios (Capa 2)

`on_pins_state_update()` compara la cadena `|Pn:` recibida con `last_known_pin_states[12]` mediante `strcmp`. Todas las operaciones de ocultar/mostrar de LVGL se omiten cuando la cadena no cambia: el callback se activa a 10 Hz con valores idénticos entre eventos reales de los pines.

### Puerta de sonda desconectada (`|Pn:O`)

`probe_disconnected_` se establece desde `updatePinsStates()` a partir del carácter `'O'`. Se aplican dos efectos:

1. **Botón de reproducción deshabilitado de forma proactiva** — `update_button(1, &play_b, false)` mientras no hay una secuencia de sonda activa, de modo que la interfaz comunica el problema antes de que el usuario toque el botón.
2. **Puerta defensiva de `startProbeSequence()`** — incluso si de algún modo se toca el botón mientras está desconectado, la función lo rechaza, muestra la traducción `probe_error_disconnected` y reproduce un pitido de error.

---

## Puerta de bloqueo y conexión

La pantalla participa en el sistema de bloqueo de dos niveles de `UIManager`:

| Nivel de bloqueo | Disparador | Efecto |
|---|---|---|
| **Bloqueo del sistema** | `server_status ≠ "C"` o `canSendData() == false` | Botón de reproducción deshabilitado; botones de parámetros de sonda deshabilitados (`LV_STATE_DISABLED`); etiquetas de posición atenuadas (30 % de opacidad) |
| **Bloqueo de usuario** | Interruptor en la posición 3 en una máquina de ≤3 ejes | Mismo efecto visual; la etiqueta del eje se sustituye por el icono `lock_b` |

Ambos niveles se evalúan conjuntamente en `updateAxisDisplay()` mediante `ui_manager.getLockState()`. `on_connection_status_update()` llama a `systemSetLockState()` inmediatamente al cambiar el estado; `on_axis_count_update()` se aplaza mediante `pending_axis_display_update` hasta después de confirmar la conexión (`"C"`), lo que evita una lectura espuria del número de ejes antes de que el firmware haya respondido.

---

## Ciclo de vida de LVGL

```mermaid
sequenceDiagram
    participant SR as Router de pantalla
    participant PS as probeScreen::create()
    participant LVGL as LVGL (Core 1)
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 botones
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 etiquetas de pin
    PS->>EV: suscripciones × 15 (firmware_status, probe_status,\nerror_status, axis_count, pin_states,\npositions×12, server_status)
    PS->>LVGL: lv_timer (diferido) → FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - estado inicial

    note over LVGL: Pantalla activa - los callbacks se disparan a ≤10 Hz

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status controlan la máquina de estados
    PS->>LVGL: setProbeUIState() - indicador de carga / icono / etiqueta / icono del botón

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\n  - cancelar la suscripción × 15\n  - stopProbeSequence si está activo\n  - eliminar position_flush_timer\n  - eliminar probe_timeout_timer
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\n  - eliminar panel_component\n  - eliminar firmware_status_component\n  - eliminar connection_status_component\n  - ui_manager.unregisterScreen(probe)\n  - eliminar probe_screen_obj_instance
```

**Invariantes clave:**

- `prepareForDestruction()` está protegido por `ESP3D_PREPARE_DESTRUCTION_GUARD`: es idempotente; se puede llamar varias veces sin problemas.
- Los objetos C++ de la pantalla se eliminan en `onScreenDestroy` (activado por `LV_EVENT_DELETE` de LVGL), no dentro del temporizador de limpieza.
- `FirmwareStatusComponent` y `ConnectionStatusComponent` se crean en un temporizador diferido (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) para mantener `create()` rápido y evitar la contención de objetos de LVGL durante la animación de carga de la pantalla.
- El temporizador de tiempo de espera de la sonda (`probe_timeout_timer`) es un `lv_timer_t` de un solo disparo. En `probeTimeoutCallback`, el puntero se pone a NULL **antes** de llamar a `stopProbeSequence()`: esto evita una doble eliminación, ya que `stopProbeSequence()` también intenta cancelar el temporizador.

### Cálculo del tiempo de espera

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

Se aplica en `startProbeSequence()`. El factor de seguridad de 1.5× cubre la latencia de comunicación; el margen de +5 s cubre los retardos del handshake. El límite de 300 s (120 s antes de a14, demasiado poco una vez contabilizado el paso FEED a media velocidad) evita tiempos de espera indefinidamente largos con parámetros mal configurados.

---

## Referencia de suscripciones

| `ESP3DValuesIndex` | Callback | Propósito |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | Controla las transiciones PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS/FAILED en Idle/Run/Alarm |
| `probe_status` | `on_probe_status_update` | Analiza `[PRB:x,y,z:0\|1]`: detección de contacto para las fases SEEK y FEED |
| `last_error_status` | `on_error_status_update` | Cualquier mensaje de error del firmware durante una sonda activa → FAILED inmediato |
| `axis_count` | `on_axis_count_update` | Vuelve a inicializar el mapa de valores de los ejes; actualiza la etiqueta del eje y las visualizaciones de los parámetros de sonda |
| `pin_states` | `on_pins_state_update` | Cuadrados indicadores de los pines de final de carrera/sonda; establece la puerta `probe_disconnected_` |
| `position_wx` … `position_wc` | `on_positions_update` | DRO de WPos (etiqueta grande), limitado a 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | DRO de MPos (etiqueta pequeña), limitado a 250 ms |
| `server_status` | `on_connection_status_update` | Control del bloqueo del sistema; `"C"` = desbloqueado, cualquier otro valor = bloqueado |

---

## Referencia de la API pública

**Cabecera:** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

Crea la pantalla de sondaje completa y la convierte en la pantalla LVGL activa. Se llama exclusivamente desde el enrutador de pantallas de grbl (`esp3d_screen_type.cpp::createScreen`). Lanza `std::runtime_error` en fallos críticos (fallo de suscripción, fallo de registro en UIManager). Los fallos no críticos de los componentes (`FirmwareStatusComponent`, `ConnectionStatusComponent`) se registran y se omiten silenciosamente — la pantalla sigue operativa sin esos widgets superpuestos.

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

Anula el destino de retorno predeterminado (pantalla `main`, `RETURN_SCREEN`) para el botón de retroceso y para la navegación al finalizar. Debe llamarse **antes** de `create()` si se necesita un destino de retorno distinto del predeterminado. El valor se restablece a `RETURN_SCREEN` cuando la pantalla se destruye.

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

Restablece `last_result` a `ProbeResult::NONE`. Debe ser llamado por la pantalla de apertura antes de abrir la pantalla de sondeo, para que un resultado obsoleto de una sesión anterior no se interprete de forma incorrecta al volver.

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

Devuelve el resultado de la secuencia de sondeo más reciente. Consulte este valor inmediatamente después de que el usuario vuelva de la pantalla de sondeo.

| `ProbeResult` | Significado |
|---|---|
| `NONE` | No se ha realizado ningún sondeo, o se llamó a `clearResult()` |
| `SUCCESS` | El ciclo de dos pasadas se completó y `G10 L20 P0` quedó confirmado por el estado inactivo |
| `FAILED` | Sin contacto, alarma, error de firmware o tiempo de espera agotado |
| `CANCELLED` | El usuario pulsó el botón Stop |

---

## Patrón de integración

El llamador canónico es `change_tool_screen`, que encadena la comprobación del resultado del sondeo con la confirmación del cambio de herramienta:

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

---

## Navegación con codificador (PanelComponent)

`PanelComponent` gestiona el foco entre los cuatro botones de parámetros de sondaje. El codificador genera eventos `LV_EVENT_KEY` en el objeto de pantalla de LVGL; `encoder_event_handler` los reenvía a `panel_component->handleEncoderEvent(e)`.

El botón 0 (OK) alterna `PanelComponent` entre `PANEL_NAVIGATION_MODE` (el codificador desplaza el foco) y `PANEL_EDITING_MODE` (el codificador ajusta el valor) en las compilaciones con codificador de hardware (`ESP3D_HARDWARE_ENCODER_FEATURE`). En las compilaciones solo táctiles, los elementos se activan directamente con un toque, sin distinción de modo.

**Resaltado del foco:** el botón de parámetro con el foco recibe un borde más grueso (`ESP3D_BORDER_WIDTH_THICK`) con el color del token de tema `border_focus`. Los botones sin foco usan `ESP3D_BORDER_WIDTH_STANDARD` con `ESP3D_MENU_BORDER_COLOR`. `onPanelEvent(ON_FOCUS, item_id)` aplica esto a los cuatro botones en cada cambio de foco. `onPanelEvent(ON_ACTIVE, item_id)` abre el editor de entrada numérica del parámetro con el foco.

---

## Cambios en a14 (los mismos que en la pantalla de sondaje de FluidNC)

Consulte [fluidnc_module_probe.md](fluidnc_module_probe.md) para conocer los detalles; resumen:

- **Parámetros almacenados en NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, editables solo desde esta pantalla). Los ejes lineales guardan una sección por unidad de trabajo (`mm;…;in;…`); los ejes rotatorios, una lista simple. `probe_axis_values_map` es ahora una caché de los valores de la unidad para la que se cargaron y se recarga cuando cambia la unidad de sondaje; las ediciones se escriben en la sección de la unidad activa. Valores predeterminados: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unidad de sondaje:** G20/G21, o la unidad de informe (`$13`) cuando `esp3d_jog_position_unit` está activada; los ejes rotatorios nunca en pulgadas. Cada línea es G91 con una palabra de unidad cuando la unidad de sondaje no es la unidad de trabajo; tras un sondaje correcto se restauran la unidad de trabajo y el modo de distancia leídos de `[GC:]`. Los valores admiten hasta 4 decimales; la velocidad de avance tiene 1 decimal en in/min.
- **Retracción a la velocidad de avance del usuario** (`F[feed_rate]`) en lugar de un `F200` fijo, lo que significaba 200 in/min en G20.
- **El tiempo de espera cubre toda la secuencia** (búsqueda + retracción + avance a media velocidad), × 1.5 + 5 s, limitado a 10–300 s (antes era 120 s).
- **Inicio rechazado** cuando la máquina se encuentra en un estado estable que nunca pasa a Idle por sí solo (Hold tras un STOP, Alarm, Door, grblHAL Tool, error); una máquina que ya está en Idle se inicia de inmediato (el valor se lee directamente; ESP3DValues solo notifica cuando cambia).
- **STOP** envía una pausa de avance y `requestResetBeforeResume()`: el siguiente `~` se convierte en una purga del host + un reinicio suave, de modo que el movimiento cancelado no se reanuda nunca ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Insignias del botón de posición: unidad de las posiciones informadas y WCS activo (se actualiza con `$G` en cada apertura, ya que grbl / grblHAL solo informan del estado del intérprete al conectarse).

## Módulos equivalentes

La pantalla de sonda es estructuralmente idéntica en los tres destinos de firmware. Las diferencias se limitan al archivo `.cpp`:

| Módulo | Archivo | Firmware | Diferencias notables |
|---|---|---|---|
| `grbl_module_probe` *(este módulo)* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | Cadenas de estado estándar de grbl; en la práctica, sin la extensión grblHAL `|Pn:O` |
| `fluidnc_module_probe` (ver [fluidnc_module_probe](fluidnc_module_probe.md)) | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | Comandos entregados vía WebSocket; consciente del sistema de archivos |
| Sonda de grblHAL (dentro de `grblhal_module`) | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | `$376` para renombrar UVW; puerta `|Pn:O` de sonda desconectada; `server_status == "R"` (PASSIVE) bloquea el inicio de la sonda |

El código de la puerta `|Pn:O` y del renombrado UVW está presente en esta variante de grbl (el código se comparte por copia), pero `server_status == "R"` (modo PASSIVE) es un concepto exclusivo de grblHAL: grbl solo usa `"C"` y `"?"`.

---

## Dependencias

| Dependencia | Función |
|---|---|
| `lvgl` | Renderizado de la interfaz, sistema de eventos, temporizadores |
| [values](values.md) | Sistema observable `ESP3DValues` — todo el envío de datos en tiempo real |
| [grbl_module_connection_status](grbl_module_connection_status.md) | Superposición del indicador de conexión integrada en esta pantalla |
| [cnc_shared](cnc_shared.md) | Superposición `FirmwareStatusComponent` |
| [ui_components](ui_components.md) | `PanelComponent` (navegación con codificador), `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()` — editor de parámetros numéricos |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — único punto de entrada que llama a `probeScreen::create()` |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()` — envía todos los comandos G-code y en tiempo real de la sonda |
| [ui_core](ui_core.md) | `UIManager` — estado de bloqueo, tokens de tema, orientación, registro de pantallas |
| `esp3dTranslationService` | Todas las cadenas visibles para el usuario (inactivo, procesando, etiquetas de los pasos de la sonda, mensajes de error) |

---

## Restricciones clave

- **Solo el hilo de LVGL.** Todos los métodos, incluidos todos los callbacks de suscripción, se ejecutan en el Core 1 (tarea de LVGL). No se necesita sincronización adicional dentro de este módulo.
- **Sin bloqueos en los callbacks.** `on_firmware_status_update` y `on_probe_status_update` solo llaman a `lv_obj_*` y `sendProbeCommand()`. `sendProbeCommand()` encola el G-code sin bloquear mediante `esp3dGcodeHandler.sendGcode()`.
- **`prepareForDestruction()` es obligatorio** antes de cualquier navegación fuera de la pantalla. La macro `ESP3D_CLEANUP_TIMER_BODY` en `cleanup_timer_cb` y el controlador del botón Atrás la llaman antes de iniciar el temporizador de transición.
- **Sin sonda durante el bloqueo.** `startProbeSequence()` está condicionado por la marca `isLockable = true` del botón Play en `VirtualButtonsComponent`, que deshabilita el botón automáticamente cuando `ui_manager.getLockState()` es true.
- **Cambio de eje durante una sonda activa.** Si la posición del interruptor o el botón de eje cambia el eje seleccionado mientras se está ejecutando una secuencia de sonda, se llama inmediatamente a `stopProbeSequence()` y el estado pasa a `FAILED` con la cadena de traducción `probe_error_axis`: un aborto seguro en lugar de una discrepancia de eje silenciosa.
- **Asignación de `std::map`.** `probe_axis_values_map` se asigna dinámicamente, pero se rellena una sola vez al crear la pantalla y nunca crece durante una secuencia de sonda. En una máquina de 3 ejes contiene 3 entradas; en una máquina de 6 ejes, 6 entradas.
- **`std::string` en los callbacks de la máquina de estados.** `last_firmware_state` y las comparaciones temporales en `on_firmware_status_update` usan `std::string`. Se ejecutan a ≤10 Hz y solo asignan memoria cuando el valor cambia, lo cual es aceptable para una ruta de interfaz no en tiempo real. Consulte [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) las reglas generales del proyecto sobre el uso de `std::string`.
