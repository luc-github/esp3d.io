---
title: "Módulo CNC GRBL"
---

# Módulo CNC GRBL

## Descripción general

El módulo `cnc_grbl` es la capa de integración del firmware GRBL 1.1 para el mando CNC PiBot. Implementa la interfaz `ESP3DGCodeHandlerService` específicamente para el protocolo GRBL 1.1 y gestiona la comunicación bidireccional con un controlador GRBL conectado mediante cualquier transporte (UART serie, serie USB, Bluetooth SPP/BLE o socket TCP).

El módulo es responsable de:

- **Análisis del protocolo** — decodificar cada tipo de respuesta generado por GRBL 1.1 (informes de estado, confirmaciones `ok`, códigos de error/alarma, ajustes, estado del analizador, resultados de sondeo, versión del firmware)
- **Emisión de comandos** — enviar G-code y bytes en tiempo real de GRBL a través del canal unificado de mensajes con la prioridad y el formato correctos
- **Ciclo de vida de la conexión** — gestionar una secuencia de inicio de 4 fases que configura GRBL y rellena las observables de la interfaz
- **Sondeo de estado** — emitir consultas `?` periódicas porque GRBL no tiene informes automáticos en el lado del firmware
- **Integración del control de flujo** — exponer la capacidad de los bloques del planificador y del búfer RX a las puertas de control de flujo de la transmisión en `cnc_gcode_host_flow`
- **Historial de mensajes** — mantener un búfer circular seguro para hilos con los mensajes INFO/ERROR del firmware para mostrarlos en la pantalla de estado del firmware

Este módulo es una de las tres implementaciones de destino CNC. Para las variantes complementarias, consulte [cnc_fluidnc.md](cnc_fluidnc.md) y [cnc_grblhal.md](cnc_grblhal.md). La interfaz abstracta (nula) que todo destino debe cumplir está en `main/target/none/esp3d_gcode_handler_service.h`.

---

## Arquitectura

### Posición en la pila de firmware

```mermaid
flowchart TD
    subgraph UI["Framework de UI (LVGL - Core 1)"]
        GrblScreens["Pantallas de grbl_module\n(estado, jog, sondeo, archivos, cambio de herramienta)"]
        SharedScreens["Pantallas CNC compartidas\n(principal, ajustes, macros, jog, estado)"]
    end

    subgraph Core["Plataforma principal"]
        Values["ESP3DValues\n(almacén observable)"]
        Commands["ESP3DCommands\n(despacho)"]
        Settings["ESP3DSettings\n(NVS)"]
    end

    subgraph Integration["Integración del firmware CNC"]
        GcodeHost["ESP3DGCodeHostService\n(gcode_host)"]
        FlowCtrl["gcodeHostFlow\n(cnc_gcode_host_flow)"]
        GrblHandler["ESP3DGCodeHandlerService\n(cnc_grbl - este módulo)"]
    end

    subgraph Transport["Transportes de comunicación"]
        Serial["Serie / Serie USB"]
        BT["Serie BT / BLE"]
        Socket["Cliente de socket TCP"]
    end

    GrblScreens -->|lee| Values
    SharedScreens -->|lee| Values
    GrblHandler -->|escribe| Values
    GrblHandler -->|"sendGcode → dispatch"| Commands
    Commands -->|enruta| GcodeHost
    GcodeHost -->|compuerta de flujo| FlowCtrl
    FlowCtrl -->|consulta la capacidad| GrblHandler
    GcodeHost -->|envía bytes| Transport
    Transport -->|bytes RX| GrblHandler
    GrblHandler -->|lecturas| Settings
```

### Relaciones entre componentes

```mermaid
classDiagram
    class ESP3DGCodeHandlerService {
        +begin() bool
        +handle()
        +end()
        +sendGcode(data, origin, requestId, cmdType, priority) bool
        +processCommand(data) bool
        +getType(data) ESP3DDataType
        +hasAck(command) bool
        +sendStartupCommands() bool
        +sendPingCommand() bool
        +resetStartupCommandsSent()
        +updateReportingInterval(interval) bool
        +runMacroFile(path) bool
        +getStreamPlannerBlocksFree() uint8_t
        +getStreamRxBytesFree() uint16_t
        +getStreamRxBufferSize() uint16_t
        +getStreamMaxInFlight() uint8_t
        +addMessageToHistory(type, content)
        +getMessageHistory() vector~FirmwareMessage~
        +clearMessageHistory()
        -_startup_commands_phase uint8_t
        -_startup_reset_generation atomic_uint32
        -_stream_planner_blocks uint8_t
        -_stream_rx_bytes uint16_t
        -_stream_rx_buffer_size uint16_t
        -_message_history deque~FirmwareMessage~
        -_message_history_mutex pthread_mutex_t
    }

    class FirmwareMessage {
        +type FirmwareMessageType
        +content string
    }

    class ESP3DGCodeHostService {
        +addStream(path, auth, asMacro) bool
        +process(msg)
    }

    class gcodeHostFlow {
        +gcodeHostFlowCanSendLine(len) bool
        +gcodeHostFlowOnAck()
        +gcodeHostFlowOnLineSent(len)
    }

    class ESP3DValues {
        +set_value(index, value)
        +get_value(index) const char*
    }

    ESP3DGCodeHandlerService "1" --> "0..*" FirmwareMessage : almacena
    ESP3DGCodeHandlerService ..> ESP3DGCodeHostService : addStream de macros
    ESP3DGCodeHandlerService ..> ESP3DValues : publica el estado
    gcodeHostFlow ..> ESP3DGCodeHandlerService : consulta la capacidad
```

---

## Archivos fuente

| Archivo | Función |
|---|---|
| `main/target/cnc/grbl/esp3d_gcode_handler_service.h` | Interfaz pública, definiciones de tipos, macros de comandos en tiempo real de GRBL |
| `main/target/cnc/grbl/esp3d_gcode_handler_service.cpp` | Implementación completa de toda la lógica de análisis, despacho y ciclo de vida |

El singleton global es `esp3dGcodeHandler` (definido en el `.cpp`).

---

## Referencia de comandos en tiempo real de GRBL

Los comandos en tiempo real son valores de un solo byte que se envían sin un salto de línea y sin esperar un `ok`. GRBL los procesa de inmediato en su manejador de interrupciones.

```mermaid
mindmap
  root((Comandos en tiempo real de GRBL))
    Núcleo
      ? Informe de estado 0x3F
      ! Pausa de avance 0x21
      ~ Inicio de ciclo 0x7E
      Ctrl-X Reinicio suave 0x18
    Extendido
      0x83 Alternar puerta de seguridad
      0x84 Puerta de seguridad
      0x85 Cancelar movimiento manual
    Anulaciones de avance
      0x90 100%
      0x91 +10%
      0x92 -10%
      0x93 +1%
      0x94 -1%
    Anulaciones de rapidez
      0x95 100%
      0x96 50%
      0x97 25%
    Anulaciones del husillo
      0x99 100%
      0x9A +10%
      0x9B -10%
      0x9C +1%
      0x9D -1%
      0x9E Parar
    Anulaciones del refrigerante
      0xA0 Alternar refrigeración por inundación
      0xA1 Alternar refrigeración por niebla
```

Todas las constantes se definen como macros de literales de cadena (`GRBL_RT_*`) en la cabecera y se pasan directamente a `sendGcode()` con `cmdType = ESP3DCommandType::realtime`.

---

## Flujo de despacho de comandos

Todos los comandos, ya sean en tiempo real o normales, siguen la misma canalización unificada. La prioridad y el tipo de comando son ortogonales: un comando en tiempo real puede tener prioridad alta (por ejemplo, parada de emergencia) o prioridad normal (por ejemplo, la consulta de estado `?`, que debe respetar el orden de la cola).

```mermaid
sequenceDiagram
    participant Caller as Pantalla / Handler
    participant sendGcode as sendGcode()
    participant Commands as ESP3DCommands::dispatch()
    participant GcodeHost as ESP3DGCodeHostService
    participant FlowCtrl as gcodeHostFlow
    participant Transport as Transporte de salida

    Caller->>sendGcode: data, cmdType, priority
    sendGcode->>sendGcode: Determinar needsNewline\nrealtime=false, normal=añadir salto de línea si falta
    sendGcode->>sendGcode: Asignar ESP3DMessage\norigin al stream, establecer prioridad
    sendGcode->>Commands: dispatch(msg)
    Commands->>GcodeHost: process(msg)

    alt priority == high
        GcodeHost->>Transport: Reenviar inmediatamente, omitir el flujo
    else priority == normal
        GcodeHost->>FlowCtrl: gcodeHostFlowCanSendLine(len)
        FlowCtrl->>FlowCtrl: Comprobar límite de mensajes en vuelo, máx. 4\nComprobar bloques del planificador\nComprobar ventana RX
        GcodeHost->>Transport: Enviar cuando se liberen las compuertas
    end

    Transport-->>GcodeHost: Respuesta RX
    GcodeHost->>sendGcode: async processCommand(response)
```

### Seguridad del búfer de pila fijo

`sendGcode()` utiliza un búfer de pila de 256 bytes (sin asignación en el montículo, sin VLA) cuando hay que añadir un salto de línea. Los comandos de más de 254 bytes se rechazan con un registro de error. Esto cumple las reglas de seguridad de memoria para sistemas embebidos: una única asignación acotada, sin `malloc`, sin `std::string` en la ruta crítica.

---

## Ciclo de vida de la conexión

### Secuencia de inicio (máquina de estados de 4 fases)

En la primera conexión (o al reconectar), `sendStartupCommands()` ejecuta una inicialización secuencial de 4 fases. Cada llamada avanza una fase por invocación para evitar bloquear la tarea de LVGL.

```mermaid
stateDiagram-v2
    [*] --> Wait : se llamó a begin()
    Wait : Esperar al controlador\nserver_status == C
    Wait --> Phase0 : informe de estado, banner o respuesta $I

    Phase0 : Fase 0 - Máscara de informe\n$10=2\nWPos + Bf en cada estado
    Phase1 : Fase 1 - Volcado de ajustes\n$$\nanaliza $22 habilitación de homing, $13 unidad de informe
    Phase2 : Fase 2 - Estado del analizador\n$G\nresuelve unidad G20/G21, WCS, códigos M
    Phase3 : Fase 3 - Primer estado\n?\nrellena posiciones + estado del firmware
    Done : startup_sent = true\nSondeo activo

    Phase0 --> Phase1 : ok recibido
    Phase1 --> Phase2 : ok recibido
    Phase2 --> Phase3 : ok recibido
    Phase3 --> Done : estado analizado

    Done --> Wait : resetStartupCommandsSent()\nreconexión del transporte o banner de Grbl
```

**Cambios en a14:**

- `handle()` aplica primero un restablecimiento pendiente de la sesión del controlador (`gcodeHostService.consumeControllerSessionReset()`) **antes** de que se encole ningún comando de inicio del ciclo, de modo que la purga nunca puede descartar la secuencia de inicio repetida. La secuencia solo comienza después de que `server_status` sea `C` (informe de estado, banner de bienvenida o respuesta a `$I`), como en [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md): no se envía nada a ciegas a una línea silenciosa, donde los comandos esperarían para siempre su `ok`.
- **`$10=2`** (antes `$10=3`): WPos más búfer. Cada valor informado se redondea a 3 decimales, por lo que una posición calculada a partir de dos valores redondeados (MPos − WCO) puede desviarse en 0,001, por ejemplo justo después de `G92 X0` sobre una posición de medio micrón. La posición de trabajo es la que se pone a cero y con la que se trabaja, así que se informa de forma exacta; MPos se calcula (WPos + WCO).
- **`$13`** en el volcado de `$$` indica la unidad de las posiciones en los informes de estado (`report_unit`), de forma independiente de G20/G21. El G-code saliente no se analiza: la interfaz vuelve a enviar `$G` después de sus propios comandos modales y cuando se abre la pantalla de jog.
- **Banner de Grbl = nueva sesión:** el controlador se ha reiniciado (arranque o restablecimiento suave) y ha descartado su búfer. El manejador llama a `gcodeHostService.requestControllerSessionReset()` (el host descarta su estado en curso y cualquier trabajo en ejecución; se aplica en la tarea del host, purga primero) y después a `resetStartupCommandsSent()`.

#### Restablecimiento seguro para hilos (patrón de contador de generación)

Cualquier tarea (RX serie, conexión BT, manejador de reconexión de LVGL) puede llamar a `resetStartupCommandsSent()` en cualquier momento. La función solo incrementa de forma atómica un contador de generación. El restablecimiento real (`_startup_commands_sent = false`, `_startup_commands_phase = 0`) lo aplica la tarea del host al **inicio** de `sendStartupCommands()`, entre transiciones de fase, de modo que la máquina de fases nunca observa un estado de restablecimiento a medias.

```mermaid
sequenceDiagram
    participant AnyTask as Cualquier Task RX o LVGL
    participant HostTask as GCode Host Task
    participant Handler as esp3dGcodeHandler

    AnyTask->>Handler: resetStartupCommandsSent()\n_startup_reset_generation++
    HostTask->>Handler: sendStartupCommands() en el siguiente tick
    Handler->>Handler: gen != _startup_reset_applied\napplyStartupReset()\nphase=0, sent=false
    Handler->>Handler: Enviar Fase 0 $10=2
```

---

## Análisis del protocolo

### Clasificación del tipo de datos (`getType`)

Antes de despachar una línea recibida, el host de gcode llama a `getType()` para clasificarla. Esto determina si se libera un crédito `ok`, si la línea se envía a `processCommand()`, etc.

```mermaid
flowchart TD
    IN[Línea recibida] --> STRIP[Eliminar los espacios en blanco iniciales]
    STRIP --> EMPTY{¿Vacía o CRLF?}
    EMPTY -->|sí| T_EMPTY[empty_line]
    EMPTY -->|no| STATUS{¿Comienza por un corchete angular?}
    STATUS -->|sí| T_RESP[respuesta a processStatus]
    STATUS -->|no| ACK{¿Está anclado correctamente al inicio?}
    ACK -->|sí| T_ACK[ack - las versiones reciben crédito]
    ACK -->|no| COMMENT{¿Punto y coma, almohadilla o paréntesis?}
    COMMENT -->|sí| T_COMMENT[comentario]
    COMMENT -->|no| GCODE{¿M, G o T seguidos de un número?}
    GCODE -->|sí| T_GCODE[gcode]
    GCODE -->|no| DOLLAR{¿Empieza con el signo de dólar?}
    DOLLAR -->|sí| T_ESP[esp_command]
    DOLLAR -->|no| RT{¿Un solo carácter en tiempo real?}
    RT -->|sí| T_GCODE2[gcode]
    RT -->|no| ERRPFX{¿Dos puntos de error o dos puntos ALARM?}
    ERRPFX -->|sí| T_ERR[error]
    ERRPFX -->|no| GRBLPUSH{Grbl / MSG / GC / PRB / VER / OPT?}
    GRBLPUSH -->|sí| T_RESP2[respuesta]
    GRBLPUSH -->|no| T_UNK[desconocido]
```

> **Nota sobre la detección de `ok`**: `getType()` usa una comprobación anclada — `ptr[0]=='o' && ptr[1]=='k'` seguida de una comprobación del terminador —, no `strstr`. Una coincidencia de subcadena clasificaría incorrectamente como ACK los nombres de archivo u otras líneas que contienen "ok", corrompiendo el conteo de créditos del control de flujo de streaming.

### Procesamiento de respuestas (`processCommand`)

```mermaid
flowchart TD
    CMD[datos de processCommand] --> OK{¿Empieza por ok?}
    OK -->|sí| RETURN_OK[return true]

    OK -->|no| STAT{¿isStatus?}
    STAT -->|sí| PS[processStatus]

    STAT -->|no| BANNER{¿Empieza por Grbl y espacio?}
    BANNER -->|sí| CONN[Establecer connection_status=C\nEstablecer server_status=C\nExtraer fw_version\nrequestControllerSessionReset\nresetStartupCommandsSent]

    BANNER -->|no| ERR{¿Empieza con error y dos puntos?}
    ERR -->|sí| ERRTBL[Buscar grbl_error_text N\nEstablecer firmware_status=ERROR:N\nEstablecer last_error_status=text\naddMessageToHistory ERR]

    ERR -->|no| ALARM{¿Empieza con ALARM y dos puntos?}
    ALARM -->|sí| ALARMTBL[Buscar grbl_alarm_text N\nEstablecer firmware_status=ALARM:N\naddMessageToHistory ERR]

    ALARM -->|no| SETTING{¿$N es igual al valor?}
    SETTING -->|sí| S22{¿$22 es igual a homing?}
    S22 -->|sí| HOMING[Establecer homing_cycle_x/y/z\nhoming_single_x/y/z=0]

    SETTING -->|no| GC{¿Empieza con el corchete GC y dos puntos?}
    GC -->|sí| PARSER[Establecer parser_state\nExtraer G20/G21 en current_unit]

    GC -->|no| MSG{¿Empieza con el corchete MSG y dos puntos?}
    MSG -->|sí| MSGSTORE[addMessageToHistory INFO\nSi Pgm End, establecer job_status=completed]

    MSG -->|no| PRB{¿Empieza con el corchete PRB y dos puntos?}
    PRB -->|sí| PROBE[Establecer probe_status]

    PRB -->|no| VER{¿Empieza con corchete VER y dos puntos?}
    VER -->|sí| FWVER[Establecer fw_version\nEstablecer target_fw_info]

    VER -->|no| OPT{¿Empieza con corchete OPT y dos puntos?}
    OPT -->|sí| FLOWCAP[Establecer planner_blocks\nEstablecer _stream_rx_buffer_size]

    OPT -->|no| FWD[forwardToScreen - comprobar M117]
```

### Análisis del informe de estado (`processStatus`)

Un informe de estado de GRBL tiene la forma:
```
<State|MPos:x,y,z|WCO:x,y,z|FS:feed,spindle|Ov:fo,ro,so|Bf:blocks,bytes|Pn:pins|A:acc>
```
GRBL solo incluye WCO de forma periódica; WPos se deduce cuando está ausente a partir de los valores de WCO almacenados.

```mermaid
flowchart TD
    SR[Cadena de informe de estado] --> STATE[Extraer el estado\nentre los corchetes angulares y el primer pipe]
    STATE --> SET_FW[Establecer firmware_status\nEstablecer server_status=C\nEstablecer connection_status=C si el transporte es serie]

    SR --> MPOS{¿Pipe MPos con dos puntos presente?}
    MPOS -->|sí| PM[Analizar las coordenadas MPos en mpos_data]
    MPOS -->|no| SKIP_MP[mpos_data.present = false]

    SR --> WPOS{¿Pipe WPos con dos puntos presente?}
    WPOS -->|sí| PW[Analizar las coordenadas WPos en wpos_data]

    SR --> WCO{¿Pipe WCO con dos puntos en el mensaje?}
    WCO -->|sí| PWC[Analizar WCO en wco_data]
    WCO -->|no| LOAD[Cargar el WCO almacenado desde ESP3DValues]

    PM & PW & PWC & LOAD --> DERIVE[Derivar las posiciones faltantes\nWPos = MPos - WCO\nMPos = WPos + WCO]

    DERIVE --> DISPATCH_POS[Distribuir MPos a position_mx/my/mz/ma/mb/mc\nDistribuir WPos a position_wx/wy/wz/wa/wb/wc\nDistribuir WCO a wco_x/y/z/a/b/c si está presente en el mensaje]

    SR --> FS{¿Está presente Pipe FS con dos puntos?}
    FS -->|sí| FEEDSPIN[Establecer feed_rate y spindle_speed]
    FS -->|no| FSEP{¿Pipe F con dos puntos y Pipe S con dos puntos por separado?}
    FSEP -->|sí| FEEDSPIN2[Establecer por separado]

    SR --> OV{¿Está presente el dos puntos en Pipe Ov?}
    OV -->|sí| OVS[Establecer feed_override\nrapid_override\nspindle_override]

    SR --> BF{¿Está presente el dos puntos en Pipe Bf?}
    BF -->|sí| BFPARSE[Establecer buffer_blocks y buffer_bytes\nActualizar _stream_planner_blocks\nActualizar _stream_rx_bytes para el control de flujo]

    SR --> PN{¿Está presente el dos puntos en Pipe Pn?}
    PN -->|sí| PINS[Establecer pin_states]
    PN -->|no| NOPINS[Borrar pin_states una vez]

    SR --> AC{¿Pipe A tiene dos puntos?}
    AC -->|sí| ACC[Establecer accessory_states]

    SR --> LN{¿Pipe Ln tiene dos puntos?}
    LN -->|sí| LINE[Establecer job_current_line]

    SR --> AX[Establecer axis_count a partir del eje máximo detectado]
```

---

## Control de flujo de streaming

GRBL no tiene ningún handshake en el lado del firmware más allá de `ok`. El mando CNC implementa un modelo de control de flujo de tres puertas mediante `cnc_gcode_host_flow` para evitar desbordar el búfer circular RX y la cola del planificador del controlador.

```mermaid
flowchart LR
    SEND[Intento de enviar línea\nlongitud N bytes]

    SEND --> INFLIGHT{¿Oks pendientes\n>= max_in_flight 4?}
    INFLIGHT -->|sí| BLOCK1[Bloqueo - límite en vuelo]

    INFLIGHT -->|no| PLANNER{¿Bloques libres del planificador\n<= umbral 1?}
    PLANNER -->|sí| BLOCK2[Bloqueo - planificador lleno]

    PLANNER -->|no| RXWINDOW{¿inflight_bytes + N+1\n> rx_buffer_size 128?}
    RXWINDOW -->|sí| BLOCK3[Bloqueo - límite duro de RX]

    RXWINDOW -->|no| RXFREE{N+1 > rx_bytes_free\ndel campo Bf?}
    RXFREE -->|sí| BLOCK4[Bloque - bytes RX]

    RXFREE -->|no| SEND_OK[Enviar línea\ngcodeHostFlowOnLineSent]

    ACK[Recibido ok] --> ONACK[gcodeHostFlowOnAck\npending_ok--\ninflight_bytes -= line_len]
```

### Valores de capacidad que proporciona este módulo

| Método | Predeterminado | Fuente | Actualizado |
|---|---|---|---|
| `getStreamMaxInFlight()` | 4 | Fijo en el código | Nunca |
| `getStreamPlannerBlocksFree()` | 15 | `\|Bf:blocks,…\|` | En cada informe de estado |
| `getStreamRxBytesFree()` | 0 | `\|Bf:…,bytes\|` | En cada informe de estado |
| `getStreamRxBufferSize()` | 128 | `[OPT:flags,blocks,rx]` | Una vez al inicio mediante `$I` |

La respuesta `[OPT:]` de `$I` (enviada mediante `getInitCommand()`) ajusta el tamaño del búfer RX al valor real de compilación de la placa. Las puertas de control de flujo usan este valor como límite máximo, independientemente de lo que informe `|Bf:|`.

---

## Reinicio antes de reanudar y precisión de posición (a14)

- `requestResetBeforeResume()` activa una máquina de estados compartida con los destinos FluidNC y grblHAL: mientras esté activada, un inicio de ciclo `~` enviado mediante `sendGcode()` se convierte en `gcodeHostService.resetAll()` + reinicio suave `0x18`, de modo que una secuencia cancelada retenida con `!` (probe o tool change STOP) no pueda reanudarse nunca. Vea [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14) para conocer los estados.
- `sendGcode()` establece `msg->realtime` a partir del tipo de comando que conoce, para que el host de gcode no tenga que volver a deducirlo.
- Las posiciones (y el WCO) conservan la precisión de informe del firmware: 3 decimales en mm, 4 en pulgadas (`report_unit` = `1`).
- Ajustes de destino añadidos en `esp3d_target_settings_defs.inc`: `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, parámetros de probe por eje `esp3d_<axis>_probe_params`, listas de jog con secciones `mm;…;in;…` y `esp3d_jog_wheel_sensitivity` (compilaciones con codificador). Las mismas claves y valores predeterminados que FluidNC: vea [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14).

---

## Sondeo de estado

GRBL no informa automáticamente; el mando debe sondear. Una vez completado el inicio, `handle()` envía un comando `?` en el intervalo configurado.

```mermaid
sequenceDiagram
    participant Tick as handle() en cada ciclo del bucle del host
    participant Handler as esp3dGcodeHandler
    participant HAL as esp3d_hal::millis()
    participant Send as sendGcode prioridad normal en tiempo real

    Tick->>Handler: handle()
    Handler->>Handler: sendStartupCommands() si no se ha ejecutado
    Handler->>HAL: millis()
    HAL-->>Handler: now
    Handler->>Handler: now - last_ping >= polling_interval?
    alt intervalo transcurrido
        Handler->>Send: GRBL_RT_STATUS_REPORT
        Send-->>Handler: despachado
        Handler->>Handler: last_ping = now
    end
```

El intervalo de sondeo se almacena en NVS (`esp3d_polling_interval`) y se actualiza en tiempo de ejecución mediante `updateReportingInterval()`. Los comandos `?` en tiempo real usan prioridad **normal** para respetar el orden de la cola de salida y no adelantar al G-code del usuario.

---

## Tablas de códigos de error y alarma

GRBL 1.1 solo informa de códigos numéricos (`error:N`, `ALARM:N`). El texto legible por humanos reside completamente en el lado del mando CNC.

### Códigos de error (`grbl_error_text`)

| Código | Texto |
|---|---|
| 1 | Letra de comando esperada |
| 2 | Formato de número incorrecto |
| 3 | Declaración no válida |
| 4 | Valor < 0 |
| 5 | Ajuste desactivado |
| 6 | Valor < 3 usec |
| 7 | Fallo de lectura de EEPROM. Usando valores predeterminados |
| 8 | No inactivo |
| 9 | Bloqueo de G-code |
| 10 | Homing no habilitado |
| 11 | Desbordamiento de línea |
| 12 | Velocidad de pasos > 30kHz |
| 13 | Comprobar puerta |
| 14 | Longitud de línea excedida |
| 15 | Recorrido excedido |
| 16 | Comando jog no válido |
| 17 | Ajuste desactivado (el láser requiere PWM) |
| 20 | Comando no admitido |
| 21 | Violación de grupo modal |
| 22 | Velocidad de avance no definida |
| 23 | Valor de comando no entero |
| 24 | Conflicto de comando de eje |
| 25 | Palabra repetida |
| 26 | Sin palabras de eje |
| 27 | Número de línea no válido |
| 28 | Falta la palabra de valor |
| 29 | Sistema de coordenadas no admitido |
| 30 | G53 modo de movimiento no válido |
| 31 | Palabras de eje no permitidas |
| 32 | Los arcos G2/G3 necesitan palabras de eje |
| 33 | Destino de movimiento no válido |
| 34 | Error de radio del arco |
| 35 | Los arcos G2/G3 necesitan palabra de desplazamiento |
| 36 | Palabras de valor sin usar |
| 37 | G43.1 error de eje en el desplazamiento dinámico de longitud de herramienta |
| 38 | Número de herramienta > máx |

### Códigos de alarma (`grbl_alarm_text`)

| Código | Texto |
|---|---|
| 1 | Límite físico activado |
| 2 | El destino de movimiento excede el recorrido |
| 3 | Reinicio mientras está en movimiento |
| 4 | Fallo de sondeo (estado inicial) |
| 5 | Fallo de sondeo (sin contacto) |
| 6 | Fallo de homing (reinicio) |
| 7 | Fallo de homing (puerta abierta) |
| 8 | Fallo de homing (separación) |
| 9 | Fallo de homing (sin final de carrera) |

Las respuestas mal formadas (sin código numérico tras `error:` o `ALARM:`) se almacenan como texto sin procesar en lugar de mapearse silenciosamente al código 0.

---

## Historial de mensajes

El módulo mantiene un búfer circular acotado de mensajes del firmware (`[MSG:…]`, `error:N`, `ALARM:N`) para la pantalla de estado del firmware.

```mermaid
flowchart LR
    MSG["[MSG:text]"] -->|INFO| ADD
    ERR["error:N"] -->|ERR| ADD
    ALARM["ALARM:N"] -->|ERR| ADD

    ADD["addMessageToHistory\nBloquear _message_history_mutex\npush_back del deque\nPop front si el tamaño > 30\nDesbloquear"]

    ADD -->|fuera del bloqueo| NOTIFY["esp3dXValues.set_value\ncontenido de message_history\nNotifica a la pantalla LVGL"]

    SCREEN["FirmwareStatusScreen\nLVGL Core 1"] -->|"getMessageHistory()\ncopia instantánea bajo bloqueo"| ADD
```

- **Capacidad**: 30 mensajes (el más antiguo se descarta cuando está lleno)
- **Seguridad de hilos**: `pthread_mutex_t` protege el deque. `set_value()` se llama **fuera** del mutex porque adquiere internamente el mutex de `ESP3DValues`; mantener ambos a la vez podría provocar un interbloqueo.
- **API de consumidor**: `getMessageHistory()` devuelve una instantánea `std::vector` (copiada bajo bloqueo) para que los llamantes nunca iteren un deque activo.
- **Memoria insuficiente (a14)**: la construcción de la cadena y la inserción en el deque están envueltas en `try` / `catch (std::bad_alloc)`. Si hay falta de memoria en la tarea RX, el mensaje se descarta y se conserva el historial anterior (registro de error con el heap libre y el bloque más grande), en lugar de que `abort()` reinicie la placa.

---

## Utilidades de códigos M y de estado del analizador

El módulo proporciona utilidades estáticas que usan las pantallas de la interfaz de `grbl_module`:

```mermaid
classDiagram
    class StaticUtilities {
        +parseMCodes(gc_state) uint8_t
        +is_mcode_set(mcodes, mask) bool
        +extractWCS(parser_state) const char*
        +extractValue(parser_state, prefix) const char*
        +isRealTimeCommand(cmd) bool
    }

    class MCodeMask {
        <<enumeration>>
        M3 = 0x01 Husillo horario
        M4 = 0x02 Husillo antihorario
        M5 = 0x04 Husillo desactivado
        M7 = 0x08 Refrigerante en niebla
        M8 = 0x10 Refrigerante abundante
        M9 = 0x20 Refrigerante desactivado
    }
```

| Helper | Propósito |
|---|---|
| `parseMCodes(gc_state)` | Devuelve un bitmask de los códigos M activos a partir de la cadena de estado del parser `[GC:]` |
| `is_mcode_set(mcodes, mask)` | Prueba un único bit de código M |
| `extractWCS(parser_state)` | Extrae el sistema de coordenadas de trabajo activo (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrae un valor numérico a partir del carácter de prefijo (p. ej. `'F'`, `'S'`, `'T'`) |
| `isRealTimeCommand(cmd)` | Devuelve true para bytes de tiempo real de un solo byte (0x3F, 0x21, 0x7E, 0x18, 0x83–0x85, 0x90–0x9E, 0xA0–0xA1) |

---

## Ejecución de macros

GRBL no incluye tarjeta SD en el firmware. Las macros son archivos almacenados en la **SD del mando** y transmitidos por el host de gcode.

```mermaid
sequenceDiagram
    participant Screen as macrosScreen / UI
    participant Handler as esp3dGcodeHandler
    participant GcodeHost as gcodeHostService

    Screen->>Handler: runMacroFile("/macros/mymacro.nc")
    Handler->>Handler: Anteponer "/sd" a la ruta
    Handler->>GcodeHost: addStream("/sd/macros/mymacro.nc", admin, executeAsMacro=true)
    GcodeHost-->>Screen: la transmisión comienza al inicio de la cola de scripts
```

Configurar `executeAsMacro = true` coloca la transmisión al **principio** de la cola de scripts para que se ejecute antes que cualquier trabajo en cola.

---

## Router de pantallas de la interfaz

El `grbl_module` registra su propio router de pantallas `createScreen()` en `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`. Toda la creación de pantallas de la variante GRBL pasa por esta función. Las pantallas se comparten con las demás variantes de CNC siempre que sea posible (consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).

```mermaid
flowchart TD
    CS[tipo createScreen] --> MAIN[main → mainScreen]
    CS --> STATUS[status → statusScreen]
    CS --> JOG[jog → jogScreen]
    CS --> PROBE[probe → probeScreen específico de GRBL]
    CS --> FILES[files → filesScreen mando CNC SD con file_scan_task]
    CS --> TOOL[change_tool → changeToolScreen específico de GRBL]
    CS --> MACROS[macros → macrosScreen]
    CS --> SETTINGS[settings → settingsScreen]
    CS --> SETTINGS_LIST[settings_list → settingsListScreen]
    CS --> INFO[information → informationScreen]
    CS --> SPLASH[splash → splashScreen]
    CS --> LANG[languages → languagesScreen]
    CS --> BAUD[baudrate → baudrateScreen]
    CS --> CONN[connection_status → connectionStatusScreen]
    CS --> POLL[polling → pollingScreen]
    CS --> SCAN[scan_bt / wifi_scan / server_scan condicionales según las opciones de compilación]
```

### Pantallas específicas de GRBL

| Pantalla | Archivo | Diferencia clave respecto a las hermanas |
|---|---|---|
| `filesScreen` | `grbl/screens/files_screen.cpp` | Escanea la **SD del mando** con `file_scan_task` + `dirent`; sin listado de archivos del firmware |
| `probeScreen` | `grbl/screens/probe_screen.cpp` | Lee el valor `probe_status` establecido por el analizador `[PRB:]` |
| `changeToolScreen` | `grbl/screens/change_tool_screen.cpp` | Cambio de herramienta mediante secuencia de ignore o de sondeo; sin tabla de herramientas en el lado del firmware |

---

## Diferencias clave respecto a los destinos hermanos

| Característica | cnc_grbl (este módulo) | [cnc_fluidnc](cnc_fluidnc.md) | [cnc_grblhal](cnc_grblhal.md) |
|---|---|---|---|
| Informe de estado | Sondeo `?` a intervalo | Autoinforme (no hace falta sondeo) | Sondeo `?` a intervalo |
| Archivos de la SD | Solo la SD del mando | SD del firmware (FS web de FluidNC) | SD del firmware (grblHAL) |
| Referenciado | Solo `$H` de todos los ejes mediante `$22` | Configurable por eje | Configurable por eje |
| Formato de error | `error:N` numérico | `error:N` igual | `error:N` igual |
| Formato de alarma | `ALARM:N` numérico | `[MSG:ERR …]` formato enriquecido | `ALARM:N` igual |
| Consulta del estado del analizador | `$G` devuelve `[GC:…]` | `$G` devuelve `[GC:…]` | `$G` devuelve `[GC:…]` |
| Capacidad del búfer RX | 128 B de forma predeterminada, refinado desde `[OPT:]` | Framing de WebSocket mayor | Configurable |
| Comando de inicialización de arranque | `$I` mediante `getInitCommand()` | `$I` | `$I` |
| Informes multilínea | No se usa | No se usa | Se usa para algunas respuestas |
| Ejecución de macros | Transmitida desde la SD del mando | Ejecutar el comando en la SD del firmware | Ejecutar el comando en la SD del firmware |

---

## Valores observables publicados

Este módulo escribe en `ESP3DValues` en cada ciclo de análisis de estado. Consulte [values.md](values.md) para ver la referencia completa del almacén observable.

| ESP3DValuesIndex | Establecido por | Disparador |
|---|---|---|
| `firmware_status` | `processStatus`, `processCommand` | Estado del informe de estado, error, alarma |
| `server_status` | `processStatus`, banner, respuesta a `$I` | Estado válido, banner `Grbl ` o respuesta a `$I` |
| `connection_status` | `processStatus`, banner, respuesta a `$I` | Transporte serie / UART Ext confirmado |
| `report_unit` | `processCommand` | `$13=` en el volcado `$$` (`0` mm, `1` pulgada) |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | `\|MPos:` en el estado |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | `\|WPos:` o derivado |
| `wco_x/y/z/a/b/c` | `processStatus` | `\|WCO:` cuando está presente en el mensaje |
| `axis_count` | `processStatus` | Máximo de ejes detectado en las posiciones |
| `feed_rate` | `processStatus` | `\|FS:` o `\|F:` |
| `spindle_speed` | `processStatus` | `\|FS:` o `\|S:` |
| `feed_override` | `processStatus` | `\|Ov:` campo 0 |
| `rapid_override` | `processStatus` | `\|Ov:` campo 1 |
| `spindle_override` | `processStatus` | `\|Ov:` campo 2 |
| `buffer_blocks` | `processStatus` | `\|Bf:` campo 0 |
| `buffer_bytes` | `processStatus` | `\|Bf:` campo 1 |
| `pin_states` | `processStatus` | `\|Pn:`; se limpia una vez cuando el campo está ausente (todos los pines liberados) |
| `accessory_states` | `processStatus` | `\|A:` |
| `job_current_line` | `processStatus` | `\|Ln:` |
| `fw_version` | `processCommand` | `[VER:]` o banner `Grbl ` |
| `target_fw_info` | `processCommand` | `[VER:]` o banner `Grbl ` |
| `planner_blocks` | `processCommand` | `[OPT:]` |
| `parser_state` | `processCommand` | `[GC:]` |
| `current_unit` | `processCommand` | G20/G21 en `[GC:]` |
| `homing_cycle_x/y/z` | `processCommand` | Ajuste `$22=` |
| `homing_single_x/y/z` | `processCommand` | `$22=` siempre `"0"` en GRBL |
| `probe_status` | `processCommand` | `[PRB:]` |
| `last_error_status` | `processCommand` | `error:N` o `ALARM:N` |
| `job_status` | `processCommand` | `[MSG:Pgm End]` |
| `message_history` | `addMessageToHistory` | Cualquier mensaje INFO/ERR |
| `status_bar_label` | `forwardToScreen` | Comando `M117` |

---

## Documentación relacionada

- [cnc_fluidnc.md](cnc_fluidnc.md) — Integración del firmware FluidNC (destino hermano)
- [cnc_grblhal.md](cnc_grblhal.md) — Integración del firmware grblHAL (destino hermano)
- [gcode_host.md](gcode_host.md) — Canal de transmisión y arquitectura del control de flujo
- [cnc_gcode_host_flow.md](cnc_gcode_host_flow.md) — Implementación del control de flujo con 3 puertas
- [values.md](values.md) — Almacén observable `ESP3DValues`
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo de vida del transporte y modelo de estado de la conexión
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — Núcleo del host de GCode y división del flujo CNC
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — Detalle de la máquina de estados de transmisión
- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Descripción general del sistema de pantallas de la interfaz
