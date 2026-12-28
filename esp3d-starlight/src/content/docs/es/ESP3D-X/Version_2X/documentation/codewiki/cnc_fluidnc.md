---
title: "cnc_fluidnc"
---

# cnc_fluidnc

## Introducción

`cnc_fluidnc` es la **capa de integración de firmware CNC específica de FluidNC**. Implementa `ESP3DGCodeHandlerService`, el único punto de contacto entre el núcleo genérico de [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) y el protocolo del firmware FluidNC.

Sus responsabilidades son:

- Clasificar y enrutar los bytes entrantes del firmware (estado, `ok`, error, alarma, mensajes, entradas de archivo, valores de configuración).
- Analizar los informes de estado `<State|MPos:|WPos:|WCO:|FS:|Ov:|Pn:|Bf:|SD:…>` y enviar los valores decodificados a [ESP3DValues](values.md).
- Gestionar una secuencia de inicio de 6 fases (intervalo de sondeo, tamaño de bloque del planificador, máscara de informes, detección de la tarjeta SD, unidad de informes y estado del analizador, consulta de estado inicial), que solo se inicia una vez que se confirma el controlador.
- Programar consultas de capacidad de homing por eje (`$/axes/x/homing/cycle`, `$/axes/x/homing/allow_single_axis`), un comando por tick de la interfaz para evitar saturar el transporte.
- Mantener un búfer circular de historial de mensajes seguro para hilos con los mensajes de firmware `[MSG:ERR:]` y `[MSG:INFO:]` consumidos por [firmware_status_screen](firmware_status.md).
- Suministrar los parámetros de control de flujo (`planner_blocks_free`, `rx_bytes_free`, `max_in_flight`) consumidos por [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) en cada comprobación de la puerta TX.

**Archivos fuente:**
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.h`
- `main/target/cnc/fluidnc/esp3d_gcode_handler_service.cpp`

**Instancia global:** `esp3dGcodeHandler` (usada por la tarea del host gcode y por la capa de la interfaz).

---

## Descripción general de la arquitectura

`cnc_fluidnc` se sitúa entre el núcleo genérico de [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) y el firmware FluidNC, traduciendo en ambas direcciones. Se selecciona en **tiempo de compilación** mediante CMake: se compila exactamente un controlador CNC por destino de firmware.

```mermaid
graph TD
    subgraph transport["Transportes de comunicación"]
        SER[serial_client]
        USB[usb_serial]
        BT[bluetooth_serial]
        BLE[bluetooth_ble]
        SOCK[socket_client]
        WS[websocket_client]
    end

    subgraph gcode_host_core["gcode_host (núcleo)"]
        GH[ESP3DGCodeHostService\nesp3d_gcode_host_service.cpp]
        XS[ESP3DXStream\nesp3d_x_stream.cpp]
        FLOW[cnc_gcode_host_flow\nesp3d_gcode_host_flow.cpp]
    end

    subgraph cnc_fluidnc["cnc_fluidnc (este módulo)"]
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
    end

    subgraph values["Núcleo - ESP3DValues"]
        EV[esp3dXValues]
    end

    subgraph ui["Interfaz - Pantallas de FluidNC"]
        FSS[firmware_status_screen]
        JSC[jog_screen]
        SSC[status_screen]
        PSC[probe_screen]
        FFS[files_screen]
    end

    FluidNC["Firmware de FluidNC"] -->|UART / TCP / BT / BLE| transport
    transport -->|bytes sin procesar| GH
    GH -->|processCommand / getType / hasAck| HANDLER
    HANDLER -->|set_value| EV
    EV -->|suscripciones| ui
    HANDLER -->|getStreamPlannerBlocksFree\ngetStreamRxBytesFree| FLOW
    FLOW -->|gcodeHostFlowCanSendLine| GH
    HANDLER -->|sendGcode → dispatch| GH
```

## Posición del módulo en la compilación

CMake selecciona exactamente un `esp3d_gcode_handler_service.cpp` por compilación mediante la opción `TARGET_FW_*`. El contrato del handler (nombres de métodos y firmas) es el mismo en todos los objetivos; solo difiere la lógica de análisis.

| Objetivo de CMake | Handler | Firmware |
|---|---|---|
| `TARGET_FW_FLUIDNC` | `main/target/cnc/fluidnc/` | FluidNC (este módulo) |
| `TARGET_FW_GRBL` | `main/target/cnc/grbl/` | grbl |
| `TARGET_FW_GRBLHAL` | `main/target/cnc/grblhal/` | grblHAL |
| `TARGET_FW_NONE` | `main/target/none/` | Reenvío permisivo |

---

## Tipos clave

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // auto-detect from content
    normal   =  0,  // standard G-code / $ command, appends \n, expects ok
    realtime =  1,  // single-byte realtime, no \n, no ACK expected
};
```

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1,
};
```

### `FirmwareMessage`

Se almacena en el búfer circular devuelto por `getMessageHistory()`.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;
    std::string         content;
};
constexpr size_t MAX_FIRMWARE_MESSAGE_HISTORY = 30;
```

### `MCodeMask`

Máscara de bits devuelta por `parseMCodes()` para detectar los estados activos del husillo/refrigerante a partir del estado del analizador `[GC:]`.

```cpp
enum class MCodeMask : uint8_t {
    M3 = (1 << 0),  // Spindle CW
    M4 = (1 << 1),  // Spindle CCW
    M5 = (1 << 2),  // Spindle OFF
    M7 = (1 << 3),  // Mist coolant
    M8 = (1 << 4),  // Flood coolant
    M9 = (1 << 5),  // Coolant OFF
};
```

### Macros de comandos en tiempo real de GRBL

Literales de cadena de un solo carácter para usar con `sendGcode(..., ESP3DCommandType::realtime)`. Definidos en la cabecera para que todos los módulos relacionados con FluidNC compartan las mismas constantes sin una inclusión separada.

| Macro | Byte | Acción |
|---|---|---|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Solicitar informe de estado |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Pausa de avance |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Reanudar / inicio de ciclo |
| `GRBL_RT_SOFT_RESET` | `0x18` | Reinicio suave Ctrl-X |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Cancelar jog |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Alternar puerta de seguridad |
| `GRBL_RT_FEED_100_PERCENT` | `0x90` | Anulación de avance 100% |
| `GRBL_RT_FEED_INC_10` … `GRBL_RT_FEED_DEC_1` | `0x91`–`0x94` | Avance ±10% / ±1% |
| `GRBL_RT_RAPID_100_PERCENT` … `GRBL_RT_RAPID_25_PERCENT` | `0x95`–`0x97` | Rápido 100 / 50 / 25% |
| `GRBL_RT_SPINDLE_100_PERCENT` … `GRBL_RT_SPINDLE_STOP` | `0x99`–`0x9E` | Anulaciones del husillo |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Alternar refrigerante abundante |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Alternar refrigerante en niebla |

---

## Referencia de clases — `ESP3DGCodeHandlerService`

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle() void
        +end() void
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +runMacroFile(absolute_path) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +hasMultiLineReport(data) bool
        +processCommand(data) bool
        +forwardToScreen(command) bool
        +isRealTimeCommand(cmd) bool$
        +updateReportingInterval(interval) bool
        +getInitCommand() const char*
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent() void
        +requestResetBeforeResume() void
        +requestToolChangerScan() void
        +sendHomingQueries(axis_count) bool
        +getStreamMaxInFlight() uint8_t
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +parseMCodes(gc_state) uint8_t$
        +is_mcode_set(mcodes, mask) bool$
        +extractWCS(parser_state) const char*$
        +extractValue(parser_state, prefix) const char*$
        +addMessageToHistory(type, content) void
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory() void
        +getMessageCount() size_t
        +started() bool
        -_started bool
        -_startup_commands_sent bool
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic~uint32_t~
        -_startup_reset_applied uint32_t
        -_homing_query_axes_total uint8_t
        -_homing_query_axis_idx uint8_t
        -_homing_query_step uint8_t
        -_homing_queries_sent bool
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_ignore_invalid_statement_count uint8_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
        -_reset_before_resume atomic~ResetBeforeResume~
        -_tool_changer_scan atomic~ToolChangerScan~
        -_tool_changer_found bool
        -scanToolChangerLine(data) bool
        -resetToolChangerScan() void
        -tickHomingQueries() void
        -applyStartupReset() void
        -isStatus(data) bool
        -processStatus(data) bool
        -extract_value_between(src, start, end, out, max) bool
    }
```

---

## Ciclo de vida

```mermaid
sequenceDiagram
    participant App as ESP3DX::begin()
    participant H as esp3dGcodeHandler
    participant GH as gcodeHostService
    participant FW as FluidNC

    App->>H: begin()
    Note over H: Lee esp3d_polling_interval de NVS\n_started = true

    loop En cada tick de la tarea gcode_host (~10 ms)
        GH->>H: handle()
        H->>H: sendStartupCommands() [fases 0-5]
        H->>H: tickHomingQueries() [un cmd/tick]
    end

    FW-->>GH: bytes sin procesar
    GH->>H: getType(data)
    GH->>H: processCommand(data)
    H->>H: set_value() en ESP3DValues

    App->>H: end()
    Note over H: _started = false\nLimpia el historial de mensajes
```

---

## Secuencia de inicio

`sendStartupCommands()` avanza por 6 fases, una por cada llamada desde `handle()`. Cada fase envía exactamente un comando y devuelve de inmediato: no bloquea.

```mermaid
flowchart TD
    START(["begin() invocado\n_started = true"])
    WAIT{"server_status == C?\n(informe de estado, banner o respuesta $I)"}
    P0["Fase 0\n$Report/Interval=N\n(se omite si el sondeo está deshabilitado)"]
    P1["Fase 1\n$planner_blocks"]
    P2["Fase 2\n$10=2\n(máscara de informe de WPos + búfer)"]
    P3["Fase 3\n$SDCARD\n(sondeo de la tarjeta SD)"]
    P4["Fase 4\n$report_inches + $G\n(unidad de informe, estado del analizador - G20/G21, WCS)"]
    P5["Fase 5\n? (estado en tiempo real)\n_startup_commands_sent = true"]
    DONE(["Inicio completado\nHito de heap registrado"])

    START --> WAIT -->|sí| P0 --> P1 --> P2 --> P3 --> P4 --> P5 --> DONE
    WAIT -->|no| START
```

**Esperar al controlador (a14):** `handle()` aplica primero un restablecimiento de sesión del controlador pendiente (`gcodeHostService.consumeControllerSessionReset()`), **antes** de encolar cualquier comando de inicio del tick, por lo que la purga nunca puede descartar la secuencia de inicio repetida. La secuencia solo comienza después de que `server_status` sea `C` (un informe de estado, el banner de bienvenida o la respuesta a `$I` han confirmado el controlador), como se describe en [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md). No se envía nada a ciegas a una línea silenciosa, donde los comandos esperarían para siempre su `ok`.

**`$10=2` (a14, antes `$10=3`):** WPos más el estado del búfer (`|Bf:` lo necesita el control de flujo). El informe redondea cada valor a 3 decimales, por lo que una posición calculada a partir de dos valores redondeados (MPos − WCO) puede desviarse en 0.001 (por ejemplo, después de `G92 X0` sobre una posición de media micra). La posición de trabajo es la que se ha puesto a cero y con la que se trabaja, por lo que es la que se informa con exactitud; MPos se calcula (WPos + WCO) y puede mostrar en cambio el ±0.001.

**`$report_inches` (a14):** consulta la unidad de las posiciones en los informes de estado (`$/report_inches=true|false`, almacenada en `report_unit`), que es independiente de la unidad de trabajo G20/G21. Vea [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

**Banner de bienvenida = nueva sesión (a14):** el banner `Grbl …[FluidNC` significa que FluidNC ha reiniciado su sesión (restablecimiento suave o reinicio): se pierden los ajustes de sesión como `$Report/Interval`. El manejador llama a `gcodeHostService.requestControllerSessionReset()` (el controlador ha descartado su búfer, así que el host descarta su estado en curso y cualquier trabajo en ejecución; se aplica en la tarea del host, purga primero), y después `resetStartupCommandsSent()` para repetir la secuencia de inicio y las consultas de homing, y `resetToolChangerScan()`. Vea [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

**Intercambio de restablecimiento (§2.14):** cualquier tarea (RX de transporte, reconexión de LVGL) llama a `resetStartupCommandsSent()`, que incrementa de forma atómica `_startup_reset_generation`. La tarea del host consume el contador en `sendStartupCommands()` entre dos fases, por lo que la máquina de fases nunca observa un estado de restablecimiento a medio camino. El restablecimiento real lo aplica `applyStartupReset()` solo en la tarea del host.

---

## Consultas de homing

Una vez completada la secuencia de inicio (su última fase envía `?`, por lo que el informe de estado que la sigue las programa) y conocido el número de ejes, `sendHomingQueries()` programa consultas de capacidad de homing por eje. `tickHomingQueries()` las procesa **un comando por tick de `handle()`** para evitar saturar el transporte.

```mermaid
flowchart TD
    SR["processStatus() detecta axis_count > 0"]
    SHQ["sendHomingQueries(axis_count)\nactiva la ventana de ignoración: _ignore_invalid_statement_count = axis_count * 2\n_homing_query_axes_total = axis_count"]
    TICK["tickHomingQueries() - se llama en cada ciclo de handle()"]
    STEP0["paso 0: $/axes/x/homing/cycle"]
    STEP1["paso 1: $/axes/x/homing/allow_single_axis\navanzar el índice de eje"]
    DONE["Todos los ejes completados\n_homing_queries_sent = true\nSe registra el hito de la memoria heap"]

    SR --> SHQ
    SHQ --> TICK
    TICK --> STEP0 --> STEP1 --> TICK
    STEP1 -->|último eje| DONE
```

Las compilaciones de FluidNC que no tienen ajustes de homing por eje responden con `error:3` / `[MSG:ERR: Invalid $ statement]`. La ventana `_ignore_invalid_statement_count` absorbe exactamente `axis_count * 2` de esas respuestas (una por comando, dos comandos por eje) sin reenviarlas a la interfaz como errores reales.

Las líneas `[MSG:ERR: ...]` que envía FluidNC cuando no hay ninguna tarjeta SD insertada se ignoran siempre (coincidencia de subcadena, por lo que se cubre cualquier código de error): `sdmmc_card_init failed code 0x...`, `Failed to mount device`, `filesystem error: SD Card is inaccessible: ESP_...`. No son errores del firmware, por lo que no establecen `firmware_status` en `ERROR:...` / `last_error_status` ni añaden una entrada al historial de mensajes. La lista es `sd_absent_errors[]` en la rama `[MSG:ERR:` del handler de FluidNC.

---

## Clasificación de datos entrantes — `getType()`

`getType()` es llamado por el host de gcode en cada línea recibida **antes** de `processCommand()`. Devuelve un valor `ESP3DDataType` que rige la liberación de créditos del control de flujo (ack → libera una ranura en vuelo) y el enrutamiento.

| Patrón de respuesta | `ESP3DDataType` devuelto |
|---|---|
| `<…>` (informe de estado) | `response` |
| `ok` (anclado) | `ack` |
| `error:N` | `error` |
| `ALARM:N` | `error` |
| `[MSG:…]`, `[GC:…]`, `[PRB:…]`, `[VER:…]`, `Grbl …` | `response` |
| `/SDCARD:…` | `response` |
| `[DIR:…]`, `[FILE:…]`, `[/sd/…]` o `[/sd …]` | `response` |
| `G…`, `M…`, `T…` (con código numérico) | `gcode` |
| `$…` | `esp_command` |
| `?`, `!`, `~`, `\x18` (un solo carácter) | `gcode` |
| `[ESPxxx]` | `esp_command` |
| `!` (gcode de emergencia) | `emergency_command` |
| `[ESP701]` | `emergency_command` |
| `;`, `#`, `(` | `comment` |
| línea en blanco | `empty_line` |
| en cualquier otro caso | `unknown` |

> **Anclado de ack:** solo una línea cuyos dos primeros bytes sean `ok` seguidos de un espacio en blanco, un salto de línea o `\0` libera un crédito del control de flujo. Una coincidencia de subcadena (p. ej. un nombre de archivo que contiene "ok") no debe liberar un crédito.

---

## Procesamiento de datos entrantes — `processCommand()`

`processCommand()` se llama para cada línea que no se ha clasificado como ack. Devuelve `true` si la línea ha sido reconocida y consumida.

```mermaid
flowchart TD
    DATA["línea de datos recibida"]
    OK{"¿empieza por 'ok'?"}
    STATUS{"isStatus() = '<...>'?"}
    GRBL{"¿empieza por 'Grbl ...[FluidNC'?"}
    ERROR{"¿empieza por 'error:'?"}
    ALARM{"¿empieza por 'ALARM:'?"}
    CFG{"¿empieza por '$' y contiene '='?"}
    GC{"¿empieza por '[GC:'?"}
    HOMED{"¿empieza por '[MSG:Homed'?"}
    MSGERR{"¿empieza por '[MSG:ERR:'?"}
    MSGMACHINE{"¿empieza por '[MSG:Machine:'?"}
    MSGINFO{"¿empieza por '[MSG:INFO:'?"}
    DIR{"¿empieza con '[DIR:', '[/sd/' o '[/sd '?"}
    FILE{"¿empieza con '[FILE:'?"}
    PRB{"¿empieza con '[PRB:'?"}
    VER{"¿empieza con '[VER:'?"}
    SDCARD{"¿empieza con '/SDCARD:'?"}
    SCREEN["forwardToScreen() - M117"]
    UNKNOWN["return false"]

    CD{"¿búsqueda de $CD en curso?\nscanToolChangerLine()"}
    DATA --> CD -->|volcar la línea| DONE0["return true"]
    CD -->|no| OK
    OK -->|sí| DONE1["return true"]
    OK -->|no| STATUS
    STATUS -->|sí| PROC_STATUS["processStatus()\nactualizar 20+ ESP3DValues"]
    STATUS -->|no| GRBL
    GRBL -->|sí| CONN["establecer connection_status='C'\nestablecer server_status='C'\nrequestControllerSessionReset()\nresetStartupCommandsSent()\nresetToolChangerScan()"]
    GRBL -->|no| ERROR
    ERROR -->|sí| ERR_PROC["decodificar el código de error\nestablecer firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ERROR -->|no| ALARM
    ALARM -->|sí| ALM_PROC["decodificar el código de alarma\nestablecer firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    ALARM -->|no| CFG
    CFG -->|sí| CFG_PROC["analizar planner_blocks\nhoming/cycle, allow_single_axis\nreport_inches -> report_unit"]
    CFG -->|no| GC
    GC -->|sí| GC_PROC["establecer parser_state\nextraer G20/G21 -> current_unit"]
    GC -->|no| HOMED
    HOMED -->|sí| HOMED_PROC["enviar '?' en tiempo real"]
    HOMED -->|no| MSGERR
    MSGERR -->|sí| MSGERR_PROC["comprobar la ventana de ignorar\nestablecer firmware_status, last_error_status\naddMessageToHistory(ERR)"]
    MSGERR -->|no| MSGMACHINE
    MSGMACHINE -->|sí| MACH_PROC["establecer board_name"]
    MSGMACHINE -->|no| MSGINFO
    MSGINFO -->|sí| INFO_PROC["extraer el nombre de Machine si está presente\nestablecer board_name\naddMessageToHistory(INFO)"]
    MSGINFO -->|no| DIR
    DIR -->|sí| DIR_PROC["set_value_wait(firmware_file_entry)"]
    DIR -->|no| FILE
    FILE -->|sí| FILE_PROC["filtrar por las extensiones permitidas\nestablecer firmware_file_entry si se acepta"]
    FILE -->|no| PRB
    PRB -->|sí| PRB_PROC["establecer probe_status"]
    PRB -->|no| VER
    VER -->|sí| VER_PROC["extraer 'FluidNC vX.Y.Z'\nestablecer fw_version, target_fw_info\nresetToolChangerScan()\nserver_status='C' (+ connection_status en serie)"]
    VER -->|no| SDCARD
    SDCARD -->|sí| SD_PROC["establecer fw_has_sd='1'"]
    SDCARD -->|no| SCREEN
    SCREEN -->|coincidencia| SCR_PROC["establecer status_bar_label (M117)"]
    SCREEN -->|sin coincidencias| UNKNOWN
```

---

## Análisis del informe de estado — `processStatus()`

El formato del informe de estado de FluidNC es `<State|field:value|…>`. `processStatus()` lo descompone e inserta cada campo decodificado en `ESP3DValues`.

```mermaid
flowchart TD
    RAW["sin procesar: <State|MPos:x,y,z|WCO:x,y,z|FS:f,s|Ov:f,r,s|Pn:XY|Bf:b,r|SD:p,file>"]
    S1["1. State -> firmware_status\nconnection_status / server_status -> 'C'"]
    S2["2. MPos: -> position_mx/my/mz/ma/mb/mc"]
    S3["3. WPos: -> position_wx/wy/wz/wa/wb/wc"]
    S4["4. WCO: -> wco_x/y/z/a/b/c (persistente)"]
    S5["5. Calcular las posiciones faltantes\nWPos = MPos - WCO  /  MPos = WPos + WCO"]
    S6["6. FS: -> feed_rate, spindle_speed\n(o F: y S: por separado)"]
    S7["7. Ov: -> feed_override, rapid_override, spindle_override"]
    S8["8. Pn: -> pin_states"]
    S9["9. A: -> accessory_states"]
    S10["10. Bf: -> buffer_blocks, buffer_bytes\n_stream_planner_blocks, _stream_rx_bytes actualizados"]
    S11["11. SD: -> job_progress, job_filename, job_status"]
    S12["12. Ln: -> job_current_line"]
    S13["13. axis_count -> sendHomingQueries() (una vez)"]

    RAW --> S1 --> S2 --> S3 --> S4 --> S5 --> S6 --> S7 --> S8 --> S9 --> S10 --> S11 --> S12 --> S13
```

**Precisión de posición (a14):** las posiciones conservan la precisión del informe del firmware: 3 decimales en mm y 4 en pulgadas (`report_unit` = `1`). Lo mismo con WCO, ya que WPos se calcula a partir de él y un WCO redondeado desplazaría WPos.

**Pines (a14):** `|Pn:` solo se informa mientras un pin está activo. Si el campo no está presente, `pin_states` se limpia una sola vez (no en cada informe), por lo que la interfaz descarta los pines obsoletos.

**Reinicio antes del seguimiento de reanudación:** consulte [Reinicio antes de la reanudación](#reinicio-antes-de-reanudar-a14) más abajo.

**Persistencia de WCO:** FluidNC solo incluye `WCO:` en cada N-ésimo informe de estado (la máscara de informes se fija con `$10=2`). Cuando no está presente, `processStatus()` vuelve a cargar los últimos valores de WCO almacenados en `ESP3DValues` y los utiliza para deducir el tipo de posición que falta. Esto significa que la interfaz siempre tiene tanto MPos como WPos, incluso cuando solo uno de los dos está presente en el mensaje original.

---

## `sendGcode()` — Despacho unificado de comandos

Todos los comandos salientes (tanto los de tiempo real como los normales) pasan por `sendGcode()`. El método asigna un único `ESP3DMessage`, fija su prioridad, añade un salto de línea en el caso de los comandos normales (utilizando un búfer de pila fijo de 256 bytes, sin asignación en el montículo) y los envía a `esp3dCommands.dispatch()`.

```mermaid
flowchart TD
    SG["sendGcode(data, origin, requestId, cmdType, priority)"]
    CHK_DATA{"¿datos no vacíos?"}
    CHK_CLIENT{"canSendData()?"}
    NEW_MSG["ESP3DClient::newMsg(origin -> stream, admin)"]
    SET_PRI["newMsgPtr->priority = priority"]
    NEWLINE{"cmd normal\n¿falta el salto de línea?"}
    COPY_NL["copiar al búfer de pila de 256 bytes\nañadir salto de línea"]
    COPY_DIRECT["setDataContent directo"]
    DISPATCH["esp3dCommands.dispatch(msg)"]

    SG --> CHK_DATA -->|sí| CHK_CLIENT
    CHK_DATA -->|no| ERR["return false"]
    CHK_CLIENT -->|sí| NEW_MSG --> SET_PRI --> NEWLINE
    CHK_CLIENT -->|no| ERR
    NEWLINE -->|sí| COPY_NL --> DISPATCH
    NEWLINE -->|no| COPY_DIRECT --> DISPATCH
```

`sendGcode()` también establece `msg->realtime` a partir del tipo de comando que conoce, por lo que el host de gcode no tiene que volver a deducirlo. El `?` en tiempo real es un solo byte sin salto de línea: FluidNC no envía ningún `ok` para él y responde de inmediato incluso en Hold (la antigua nota sobre los `ok` acumulados durante una pausa ya no se aplica).

**Prioridad frente al tipo de comando:**

| `cmdType` | `priority` | Caso de uso |
|---|---|---|
| `realtime` | `normal` | Consulta de estado `?` — respeta el orden de la cola |
| `realtime` | `high` | Pausa de avance `!`, cancelación de jog `\x85` — omiten la cola del host |
| `normal` | `normal` | Comandos G-code y `$` estándar (predeterminado) |
| `normal` | `high` | Uso futuro (omitir el host, formato normal) |

---

## Reinicio antes de reanudar (a14)

Una secuencia cancelada y detenida con `!` (por ejemplo, STOP durante un sondeo o un cambio de herramienta) no debe reiniciarse nunca con `~`. La pantalla llama a `requestResetBeforeResume()` (tarea de LVGL), que activa un estado atómico:

| Estado | Establecido por | Significado |
|---|---|---|
| `none` | predeterminado; se envió un reinicio suave; el controlador salió de Hold de otra manera | Nada pendiente |
| `armed` | `requestResetBeforeResume()` | Esperando el estado HOLD (se acepta RUN: desaceleración justo después de `!`) |
| `hold_seen` | `processStatus()` (tarea RX) | El controlador está detenido |

Mientras el estado no sea `none`, un inicio de ciclo `~` enviado mediante `sendGcode()` se sustituye por `gcodeHostService.resetAll()` y un reinicio suave `0x18` (el controlador descarta su búfer, por lo que la línea en curso nunca se reconocería). Cualquier reinicio suave realmente enviado borra el estado; si el envío falla, permanece activado. Cualquier estado distinto de HOLD (o RUN antes de la pausa) lo borra, de modo que un indicador obsoleto nunca convierta una reanudación posterior en un reinicio. Quiénes lo llaman: las pantallas de sondeo y de cambio de herramienta de cualquier firmware CNC.

## Escaneo del cambiador de herramientas — `$CD` (a14)

`requestToolChangerScan()` (tarea de LVGL) envía `$CD` una vez por sesión del controlador para saber si un husillo tiene un cambiador de herramientas. El resultado está en el valor `fw_tool_changer`:

| Valor | Significado |
|---|---|
| `?` | Desconocido (aún no hay escaneo, escaneo abortado, nueva sesión) |
| `s` | Escaneo pendiente (la pantalla de cambio de herramienta mantiene M6T deshabilitado hasta la respuesta; un volcado tarda unos segundos) |
| `0` | Sin cambiador de herramientas |
| `1` | Un husillo tiene un `atc:` o un `m6_macro:` no vacío |

El estado del escaneo (`idle` → `sent` → `dump_seen` → `idle`) es atómico y se escribe desde ambas tareas. Mientras se ejecuta, `scanToolChangerLine()` ve cada línea primero: se consumen las líneas del volcado de configuración (`key:` / `key: value`, de primer nivel o indentadas); el `ok` final solo termina el escaneo una vez que el volcado ha comenzado (un `ok` anterior pertenece a un comando más antiguo); `error:` o 10 s sin el final (`TOOL_CHANGER_SCAN_TIMEOUT_MS`) dan `?`, y entonces la pantalla vuelve al método de detectar la ausencia del cambiador de herramientas tras M6T. `resetToolChangerScan()` (banner, respuesta a `$I`) vuelve a establecer `?`, ya que la configuración puede haber cambiado. Flujo de UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Interfaz de control de flujo

El módulo [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) llama a los siguientes métodos en cada comprobación de la puerta de TX. Deben devolver enteros ya almacenados en caché — no se permite analizar cadenas en la ruta crítica.

| Método | Devuelve | Actualizado por |
|---|---|---|
| `getStreamMaxInFlight()` | `4` (constante de tiempo de compilación) | — |
| `getStreamPlannerBlocksFree()` | `_stream_planner_blocks` (uint8_t) | `processStatus()` mediante el campo `\|Bf:\|` |
| `getStreamRxBytesFree()` | `_stream_rx_bytes` (uint16_t) | `processStatus()` mediante el campo `\|Bf:\|` |
| `getStreamRxBufferSize()` | `256` (longitud máxima de línea de FluidNC) | — |

`|Bf:b,r|` se limita antes de reducir el tamaño: un valor incorrecto > 255 o > 65535 se limita al máximo del tipo en lugar de desbordarse.

---

## Historial de mensajes

El búfer circular acumula las líneas `[MSG:ERR:]` y `[MSG:INFO:]` recibidas del firmware. Las consume [firmware_status_screen](firmware_status.md) mediante `getMessageHistory()`.

```mermaid
sequenceDiagram
    participant RX as Tarea Gcode Host (ruta RX)
    participant H as esp3dGcodeHandler
    participant EV as ESP3DValues
    participant UI as firmware_status_screen (tarea LVGL)

    RX->>H: processCommand("[MSG:ERR:Homing fail]")
    H->>H: addMessageToHistory(ERR, "Homing fail")\n_message_history.push_back()\nbúfer circular: pop_front si > 30
    H->>EV: set_value(message_history, "Homing fail")
    EV->>UI: callback de suscripción (tarea LVGL)
    UI->>H: getMessageHistory() - devuelve una copia instantánea bajo mutex
    UI->>UI: volver a renderizar la lista de mensajes
```

**Seguridad entre hilos:** `_message_history` está protegido por `_message_history_mutex`. `addMessageToHistory()` bloquea el mutex para la mutación de la deque y después lo libera antes de llamar a `set_value()` (que adquiere el mutex de `ESP3DValues`) para evitar interbloqueos debidos al orden de bloqueo. `getMessageHistory()` devuelve un `std::vector` instantáneo: quienes lo llaman nunca iteran la deque activa.

**Memoria agotada (a14):** la construcción de la cadena del mensaje y su inserción en la deque están envueltas en `try` / `catch (std::bad_alloc)`. Si hay OOM en la tarea RX, el mensaje se descarta y se conserva el historial anterior, con un registro de error que indica el montón libre y el bloque libre más grande, en lugar de que `abort()` reinicie la placa.

---

## Tablas de códigos de error y de alarma

FluidNC informa de los errores como `error:N` y de las alarmas como `ALARM:N`. `processCommand()` asigna a los códigos numéricos un texto corto en inglés mediante `fluidnc_error_text()` y `fluidnc_alarm_text()` (funciones estáticas de ámbito de archivo, no exportadas).

**Códigos de error (seleccionados):**

| Código | Texto |
|---|---|
| 1 | Letra de comando esperada |
| 8 | El comando requiere estado inactivo |
| 9 | G-code lock |
| 60 | Error al montar el dispositivo |
| 110 | Error de autenticación |
| 130 | Desplazamiento manual cancelado |
| 152 | La configuración no es válida |

**Códigos de alarma:**

| Código | Texto |
|---|---|
| 1 | Límite físico activado |
| 3 | Reinicio en movimiento |
| 4 | Error de sonda (estado inicial) |
| 6 | Error de búsqueda del origen (reinicio) |
| 9 | Error de búsqueda del origen (sin final de carrera) |
| 14 | Unhomed |

Las tablas completas están en el archivo `.cpp`. Los códigos no reconocidos caen en `"Unknown error"` / `"Unknown alarm"`.

---

## Utilidades del estado del parser (estáticas)

Estos ayudantes analizan la cadena de estado modal `[GC:]` que se recibe después de `$G`. Son métodos estáticos que pueden utilizarse desde cualquier pantalla de la interfaz de FluidNC sin necesidad de una instancia del manejador.

### `parseMCodes(gc_state)`

Devuelve una máscara de bits `uint8_t` con los códigos M activos. Debe utilizarse con `is_mcode_set()`.

```cpp
const char* ps = esp3dXValues.get_value(ESP3DValuesIndex::parser_state);
uint8_t m = ESP3DGCodeHandlerService::parseMCodes(ps);
bool spindle_on = ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M3)
               || ESP3DGCodeHandlerService::is_mcode_set(m, MCodeMask::M4);
```

### `extractWCS(parser_state)`

Devuelve un puntero a un búfer estático de 4 bytes (`"G54"` … `"G59"`, `"G28"`, `"G30"`, `"G92"`). Su valor predeterminado es `"G54"` si no se encuentra ninguno. Gana el último código G coincidente (gestiona casos límite en los que el estado del parser lista varios códigos WCS).

### `extractValue(parser_state, prefix)`

Devuelve un puntero a un búfer estático de 12 bytes que contiene el valor numérico situado después del carácter de prefijo indicado (`'F'` para el avance, `'S'` para la velocidad del husillo, `'T'` para el número de herramienta). Devuelve `"0"` si no se encuentra ninguno.

> **Advertencia sobre el búfer estático:** los tres helpers escriben en un único búfer `static char`. No son reentrantes y solo deben llamarse desde la tarea LVGL (Core 1).

---

## `runMacroFile()`

FluidNC tiene una tarjeta SD residente en el firmware. Las macros almacenadas en ella se ejecutan enviando `$SD/Run=<absolute_path>`. Esto contrasta con grbl (sin SD en el firmware: las macros se transmiten desde la SD del mando mediante el host gcode) y con grblHAL (modelo similar de SD en el firmware).

```cpp
bool ESP3DGCodeHandlerService::runMacroFile(const std::string& absolute_macro_path) {
    std::string command = "$SD/Run=" + absolute_macro_path;
    return sendGcode(command.c_str(), ESP3DClientType::system, {.id = 0},
                     ESP3DCommandType::normal);
}
```

Llamado por [fluidnc_module_files](fluidnc_module_files.md) cuando el usuario confirma el lanzamiento de un trabajo desde la pantalla de archivos.

---

## Ajustes de destino (a14)

`main/target/cnc/fluidnc/esp3d_target_settings_defs.inc` ha añadido estos ajustes de NVS (sección INI `[pendant]`):

| Ajuste | Clave NVS | Predeterminado | Función |
|---|---|---|---|
| `esp3d_jog_show_all_axes` | `tgt_all_axes` | `0` | La lista de ajustes muestra los ajustes de jog de los 6 ejes (`1`) o solo de los ejes detectados (`0`; 3 cuando aún no están conectados) |
| `esp3d_jog_position_unit` | `tgt_jog_pos_u` | `0` | `1`: los pasos de jog y las velocidades de avance, y sus etiquetas, siguen la unidad de informe (`$13` / `report_inches`) en lugar de G20/G21, y cada `$J` lleva esa palabra de unidad (`$J=G21G91…` / `$J=G20G91…`). El sondeo sigue la misma unidad (etiqueta "Commands in position unit"); su palabra de unidad es modal, por lo que la unidad de trabajo y el modo de distancia se restauran después de un sondeo correcto. `0`: clásico, sin palabra de unidad en los ejes lineales. Los ejes rotatorios siempre reciben `G21` |
| `esp3d_x/y/z_probe_params` | `tgt_prb_x/y/z` | `mm;0;30;5;300;in;0;1.2;0.2;12` (Z: `mm;10;-50;3;200;in;0.4;-2;0.12;8`) | Sondeo por eje `offset;max_travel;retract;feed_rate`, una sección por unidad de trabajo, editable solo desde la pantalla de sondeo |
| `esp3d_a/b/c_probe_params` | `tgt_prb_a/b/c` | `0;360;10;100` | Ejes rotatorios: grados, sin sección de unidad |
| `esp3d_jog_wheel_sensitivity` | `jog_wheel_sens` | `0` | Solo `ESP3D_HARDWARE_ENCODER_FEATURE`. `0` = jog clásico con rueda de mano; `1`–`100` = el avance sigue la velocidad de la rueda, siguiente paso por encima de un umbral de velocidad (ver [handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)) |

Las listas de pasos de jog y de velocidades de avance ahora tienen una sección por unidad de trabajo, por ejemplo `mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4` y `mm;100;500;1000;2000;5000;in;4;20;40;80;200` (ver [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)). Lógica completa de unidades: [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md).

---

## `ESP3DValues` escritos por este módulo

`processStatus()` y `processCommand()` escriben conjuntamente los siguientes valores. Todas las pantallas de la interfaz aguas abajo se suscriben a ellos mediante `esp3dXValues.subscribe()`.

| `ESP3DValuesIndex` | Se escribe cuando | Campo de origen |
|---|---|---|
| `firmware_status` | Cada informe de estado | `<State>` |
| `connection_status` | Al recibir `<…>`, el banner `Grbl …[FluidNC` o la respuesta a `$I` en un enlace serie / UART Ext | — |
| `server_status` | Al recibir `<…>`, el banner `Grbl …[FluidNC` o la respuesta a `$I` | — |
| `report_unit` | Respuesta a `$/report_inches=` | `0` mm, `1` pulgada |
| `fw_tool_changer` | Escaneo de `$CD` | `?`, `s`, `0`, `1` |
| `position_mx/my/mz/ma/mb/mc` | Informe de estado | `MPos:` |
| `position_wx/wy/wz/wa/wb/wc` | Informe de estado | `WPos:` o calculado |
| `wco_x/y/z/a/b/c` | Informe de estado (cuando está presente `WCO:`) | `WCO:` |
| `axis_count` | Primer informe de estado con posiciones | derivado |
| `feed_rate` | Informe de estado | `FS:` o `F:` |
| `spindle_speed` | Informe de estado | `FS:` o `S:` |
| `feed_override` | Informe de estado | campo 0 de `Ov:` |
| `rapid_override` | Informe de estado | campo 1 de `Ov:` |
| `spindle_override` | Informe de estado | campo 2 de `Ov:` |
| `pin_states` | Informe de estado | `Pn:` |
| `accessory_states` | Informe de estado | `A:` |
| `buffer_blocks` | Informe de estado | campo 0 de `Bf:` |
| `buffer_bytes` | Informe de estado | campo 1 de `Bf:` |
| `job_progress` | Informe de estado | porcentaje de `SD:` |
| `job_filename` | Informe de estado | nombre de archivo de `SD:` (elimina el prefijo `/sd/`) |
| `job_status` | Informe de estado | derivado del progreso de SD |
| `job_current_line` | Informe de estado | `Ln:` |
| `parser_state` | Respuesta a `[GC:]` | cadena completa limpia |
| `current_unit` | Respuesta a `[GC:]` | G20=pulgada(`"1"`), G21=mm(`"0"`) |
| `probe_status` | Respuesta a `[PRB:]` | `x,y,z:success` |
| `fw_version` | Respuesta a `[VER:]` | `FluidNC vX.Y.Z` |
| `target_fw_info` | Respuesta a `[VER:]` | igual que `fw_version` |
| `fw_has_sd` | Respuesta a `/SDCARD:` | `"1"` |
| `board_name` | `[MSG:Machine:]` / `[MSG:INFO:Machine …]` | cadena con el nombre de la máquina |
| `last_error_status` | `error:N` / `ALARM:N` / `[MSG:ERR:]` | texto del error |
| `firmware_file_entry` | `[DIR:]`, `[FILE:]`, `[/sd/]` / `[/sd ]` (marcador final: las versiones antiguas de FluidNC envían `[/sd/ Free:…]`, las versiones recientes `[/sd Free:…]`) | línea de firmware sin procesar, con `set_value_wait()` |
| `planner_blocks` | Respuesta a `$/planner_blocks=N` | cadena de valor |
| `homing_cycle_x/y/z/a/b/c` | Respuesta a `$/axes/x/homing/cycle` | `"0"` / `"1"` |
| `homing_single_x/y/z/a/b/c` | `$/axes/x/homing/allow_single_axis` | `"0"` / `"1"` |
| `message_history` | `[MSG:ERR:]` / `[MSG:INFO:]` | solo como disparador de notificación |
| `status_bar_label` | Comando `M117` | texto del mensaje |

---

## Módulos equivalentes

La interfaz del controlador es idéntica en los tres destinos CNC. Las diferencias propias de cada firmware están aisladas en cada `esp3d_gcode_handler_service.cpp`.

| Módulo | Directorio | Firmware | Modelo de SD |
|---|---|---|---|
| `cnc_fluidnc` *(este módulo)* | `main/target/cnc/fluidnc/` | FluidNC | SD del firmware — `$SD/Run=` |
| `cnc_grbl` | `main/target/cnc/grbl/` | grbl | Sin SD del firmware — transmisión desde el mando |
| `cnc_grblhal` | `main/target/cnc/grblhal/` | grblHAL | SD del firmware — comando de ejecución del firmware |

---

## Dependencias

| Dependencia | Función |
|---|---|
| [gcode_host](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Llama a `getType()`, `processCommand()`, `hasAck()`, `sendStartupCommands()`, los getters de control de flujo |
| [cnc_gcode_host_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Lee `_stream_planner_blocks` / `_stream_rx_bytes` para el control de TX |
| [ESP3DValues](values.md) | Sistema de valores observables — recibe todo el estado del firmware analizado |
| [ESP3DCommands](esp3d_core.md) | Guardia `canSendData()`; `dispatch()` para los mensajes salientes |
| [ESP3DSettings](esp3d_core.md) | Lee `esp3d_polling_interval` y `esp3d_files_extensions` de NVS |
| [fluidnc_module_files](fluidnc_module_files.md) | Llama a `runMacroFile()` para el lanzamiento de trabajos desde SD |
| [firmware_status_screen](firmware_status.md) | Consume `getMessageHistory()` |
| [pantallas del módulo fluidnc](fluidnc_module.md) | Se suscriben a los valores escritos por este módulo |

---

## Restricciones clave

- **Solo la tarea del host para las mutaciones.** `_startup_commands_phase`, `_homing_query_*` y `applyStartupReset()` se escriben exclusivamente en la tarea del host de gcode. `resetStartupCommandsSent()` es el único método seguro de llamar desde otras tareas (solo incrementa un `std::atomic`).
- **Sin bloqueos en `handle()`.** `sendStartupCommands()` y `tickHomingQueries()` envían un comando por llamada y retornan de inmediato: nunca hacen spin ni esperan una respuesta.
- **Sin asignación en el heap en la ruta crítica de `sendGcode()`.** El búfer que añade el salto de línea es una matriz de 256 bytes en la pila. Los comandos de más de 254 bytes se rechazan con un registro de error.
- **`_stream_planner_blocks` / `_stream_rx_bytes` son solo caché.** Se actualizan desde `|Bf:|` en `processStatus()` y se leen desde `gcodeHostFlowCanSendLine()` sin analizar cadenas.
- **El mutex del historial de mensajes no debe estar retenido al llamar a `set_value()`.** `addMessageToHistory()` siempre libera `_message_history_mutex` antes de notificar a `ESP3DValues` para evitar un interbloqueo por orden de bloqueo con el mutex interno de `ESP3DValues`.
- **Los búferes estáticos del analizador no son reentrantes.** `extractWCS()`, `extractValue()` y `parseMCodes()` escriben en búferes `static char`. Solo deben llamarse desde la tarea de LVGL (núcleo 1) o desde un contexto de un solo hilo.


## Documentos de diseño (repositorio)

- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
