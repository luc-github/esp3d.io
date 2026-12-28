---
title: "Flujo del host GCode CNC — Módulo de control de flujo"
---

# Flujo del host GCode CNC — Módulo de control de flujo

El módulo `cnc_gcode_host_flow` es la **compuerta de control de flujo específica de CNC** para la transmisión de GCode en el firmware del mando Pibot. Aplica cuatro condiciones concurrentes antes de que ninguna línea GCode de prioridad normal pueda transmitirse al controlador CNC, siguiendo las líneas en vuelo en un búfer circular de tamaño fijo y exponiendo la contabilidad de créditos mediante una interfaz segura para hilos.

**Lea esto primero:**

- [`gcode_host.md`](gcode_host.md) — descripción general del planificador central; tabla de capas; sistema de doble cola; máquina de estados del flujo
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — por qué la capa de flujo se separa del núcleo en tiempo de compilación; selección con CMake; ruta futura para impresoras 3D; reglas de rendimiento
- [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — detalle de la máquina de estados del host; semántica de pausa/abortado; ACK/timeout/keepalive; prevención de livelock por cesión de la compuerta

---

## Qué hace este módulo

`main/target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp` implementa la interfaz de control de flujo que requiere el núcleo [gcode_host](gcode_host.md) para todas las familias de firmware CNC (FluidNC, grblHAL, GRBL). Esto:

- Da seguimiento al número de líneas enviadas pero aún no confirmadas (crédito `ok`) en `s_pending_ok`.
- Da seguimiento al total de bytes en el medio de todas las líneas en vuelo en un anillo de tamaño fijo (`s_inflight_bytes`), de forma independiente a la frescura de `|Bf:|`.
- Somete cada línea GCode saliente a cuatro condiciones mediante `gcodeHostFlowCanSendLine()`.
- Actualiza la contabilidad al enviar (`gcodeHostFlowOnLineSent`), al acuse de recibo positivo (`gcodeHostFlowOnAck`) y al acuse de recibo negativo (`gcodeHostFlowOnNack`).
- Proporciona una ruta de reinicio segura para multitarea (`gcodeHostFlowReset`) para el vaciado y la parada de emergencia.

El tráfico urgente / en tiempo real (`ESP3DMessagePriority::high`) **nunca** llama a este módulo — pasa directamente por `_forwardUrgent()`. Véase [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md).

---

## Ubicación en la arquitectura

```mermaid
graph TD
    subgraph "Selección en tiempo de compilación - CMake"
        CNC["<b>target/cnc/modules/gcode_host/</b><br/>esp3d_gcode_host_flow.cpp<br/>← este módulo"]
        NONE["target/none/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stubs permisivos)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futuro ⬜)"]
    end

    subgraph "Core GCode Host (compartido)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/<br/>esp3d_gcode_host_service.cpp"]
    end

    subgraph "Manejadores de firmware CNC"
        GRBLHAL["cnc_grblhal<br/>esp3d_gcode_handler_service"]
        FLUIDNC["cnc_fluidnc<br/>esp3d_gcode_handler_service"]
        GRBL["cnc_grbl<br/>esp3d_gcode_handler_service"]
    end

    HOST -- "gcodeHostFlowCanSendLine()" --> CNC
    HOST -- "gcodeHostFlowOnLineSent()" --> CNC
    HOST -- "gcodeHostFlowOnAck()" --> CNC
    HOST -- "gcodeHostFlowOnNack()" --> CNC
    HOST -- "gcodeHostFlowReset()" --> CNC
    HOST -- "gcodeHostFlowAtInFlightCap()" --> CNC
    CNC -- "esp3dGcodeHandler.getStreamMaxInFlight()\ngetStreamPlannerBlocksFree()\ngetStreamRxBufferSize()\ngetStreamRxBytesFree()\nhasAck()" --> FLUIDNC
    CNC -. "same interface" .-> GRBLHAL
    CNC -. "same interface" .-> GRBL
```

CMake enlaza **exactamente una** implementación de flujo por compilación (`cmake/features.cmake`):

```text
TARGET_FW_GRBL / GRBLHAL / FLUIDNC  →  target/cnc/modules/gcode_host/
TARGET_FW_MARLIN / REPETIER / …     →  target/3dprinter/modules/gcode_host/   (stub)
TARGET_FW_NONE                      →  target/none/modules/gcode_host/         (stubs)
```

No hay polimorfismo en tiempo de ejecución. Ruta de inclusión: `-I main/target/<family>/modules/gcode_host`.

---

## Estado interno

Todo el estado es estático y está protegido por un único mutex de hoja:

| Variable | Tipo | Descripción |
|---|---|---|
| `s_pending_ok` | `uint8_t` | Líneas enviadas donde `hasAck()` es true, menos las recibidas `ok`/`error:`. Limitado a 255. |
| `s_inflight_len[kInFlightRingSize]` | `uint16_t[8]` | Búfer circular fijo: longitud en bytes de línea por cada línea en vuelo. |
| `s_inflight_head` | `uint8_t` | Índice de la entrada más antigua del anillo. |
| `s_inflight_count` | `uint8_t` | Número de entradas válidas en el anillo. |
| `s_inflight_bytes` | `uint16_t` | Suma acumulada de bytes de línea de todas las líneas en vuelo. |
| `s_last_block_log_ms` | `uint32_t` | Marca de tiempo para limitar la salida de registro `Flow block`. |
| `s_flow_mutex` | `pthread_mutex_t` | Mutex de hoja — no se adquiere ningún otro bloqueo del proyecto mientras se mantiene. |

**Constantes clave:**

| Constante | Valor | Propósito |
|---|---|---|
| `kPlannerBlocksThreshold` | `5` | Planner considerado lleno con este número de bloques libres o menos. Mismo valor que `jog_screen.cpp`. |
| `kFlowBlockLogIntervalMs` | `500 ms` | Intervalo mínimo entre mensajes de registro `Flow block` repetidos (evita la saturación de UART en reintentos de 10 ms). |
| `kInFlightRingSize` | `8` | Capacidad del anillo. Debe superar estrictamente el `getStreamMaxInFlight()` de cualquier firmware (actualmente 4). |

---

## Las cuatro puertas de flujo

`gcodeHostFlowCanSendLine()` comprueba cuatro condiciones en secuencia. Todas deben pasar:

```mermaid
flowchart TD
    A([gcodeHostFlowCanSendLine\nline_len]) --> B{¿pending_ok ≥\nmax_in_flight?}
    B -- Sí --> BLOCK1["Bloqueo: 'límite de envíos en curso'\nlog_flow_block() limitado"]
    B -- No  --> C{¿planner_blocks_free ≤\nkPlannerBlocksThreshold?}
    C -- Sí --> BLOCK2["Bloqueo: 'planificador lleno'\nlog_flow_block() limitado"]
    C -- No  --> D{"¿inflight_bytes + wire_len\n> rx_buffer_size?\n(solo cuando rx_capacity > 0)"}
    D -- Sí --> BLOCK3["Bloqueo: 'ventana rx'\nlog_flow_block() limitado"]
    D -- No  --> E{"wire_len > rx_bytes_free?\n(only when rx_free > 0)"}
    E -- Sí --> BLOCK4["Block: 'rx bytes'\nlog_flow_block() throttled"]
    E -- No  --> OK(["return true\n- send permitted"])

    BLOCK1 --> RET(["return false"])
    BLOCK2 --> RET
    BLOCK3 --> RET
    BLOCK4 --> RET
```

**Fuentes de las puertas:**

| Puerta | Fuente | Valores de firmware |
|---|---|---|
| **Crédito `ok`** | `s_pending_ok` frente a `esp3dGcodeHandler.getStreamMaxInFlight()` | FluidNC / grblHAL: 4 |
| **Bloques del planificador** | `esp3dGcodeHandler.getStreamPlannerBlocksFree()` — caché entera actualizada desde `\|Bf:blocks\|` en `processStatus()` | puerta inactiva hasta el primer informe |
| **Ventana RX (dura)** | `s_inflight_bytes + wire_len` frente a `getStreamRxBufferSize()` | grblHAL: 1024 B, FluidNC: 256 B. No depende de lo reciente de `\|Bf:\|`. |
| **Instantánea de bytes RX** | `wire_len` frente a `getStreamRxBytesFree()` — del último campo `\|Bf:bytes\|` | puerta inactiva hasta el primer informe de estado |

Cuando está bloqueada, `gcodeHostFlowCanSendLine()` devuelve `false` y el host guarda la línea pendiente por stream (`_flow_pending_line` / `_flow_pending_cursor`) y después cede el control a `ready_to_read_cursor`, de modo que los scripts en cola (por ejemplo, el sondeo `?` de GRBL que actualiza `|Bf:|`) pueden ejecutarse y volver a abrir la puerta. Vea [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) §"Flow-gate yield".

---

## API pública

Todas las funciones están declaradas en `esp3d_gcode_host_flow.h` (ruta de inclusión desde CMake). Se llaman desde la tarea del host de GCode, excepto `gcodeHostFlowReset()`, que también se llama desde rutas de purga/emergencia en tareas arbitrarias.

### `gcodeHostFlowReset()`

Pone `s_pending_ok` a cero de forma atómica, vacía el anillo de envíos en curso y restablece `s_inflight_bytes`. Es segura entre hilos en cualquier tarea. Evita condiciones de carrera de «crédito fantasma / desbordamiento de la ventana RX» entre la tarea del host y las rutas de purga/emergencia.

**Se llama desde:** inicio del stream, abortado, `_clearAllStreams`, ruta de error por tiempo de espera.

---

### `gcodeHostFlowPendingOk()`

Devuelve `s_pending_ok` bajo bloqueo. El host la usa para decidir si entrar en `wait_for_ack`.

---

### `gcodeHostFlowAtInFlightCap()`

Devuelve `true` cuando `s_pending_ok >= getStreamMaxInFlight()`. El host la llama tras un envío correcto para decidir entre entrar en `wait_for_ack` (saturado) o encadenar directamente con la siguiente línea.

---

### `gcodeHostFlowOnLineSent(cmd)`

Se llama inmediatamente después de despachar una línea al transporte. Si `hasAck(cmd)` es `true` (no es un comando en tiempo real), incrementa `s_pending_ok` e introduce en el anillo de envíos en curso la longitud en bytes en el cable (`strlen(cmd)`, que ya incluye el `'\n'` añadido por el host).

Los comandos en tiempo real (`?`, `!`, `~`, `0x18`, …) devuelven `false` en `hasAck()` y no consumen un crédito.

---

### `gcodeHostFlowOnAck()`

Se llama al recibir `ok`. Decrementa `s_pending_ok` (mínimo 0), extrae la entrada más antigua del anillo y reduce `s_inflight_bytes`.

---

### `gcodeHostFlowOnNack()`

Se llama al recibir `error:N`. La misma contabilidad de créditos que `gcodeHostFlowOnAck()`: `error:N` es el **acuse negativo de exactamente una línea** y libera un crédito. El abortado del stream (detener el trabajo, inyectar el script de parada) es responsabilidad del host.

---

### `gcodeHostFlowOnError()` *(enlace interno)*

Llama a `gcodeHostFlowReset()`. Se invoca en caso de tiempo de espera agotado o de detección de pérdida de enlace por parte del host.

---

## Modelo de seguridad entre hilos

```mermaid
graph LR
    HT["GCode Host Task\n(Core 0)"]
    PT["Purge / Emergency Path\n(any task)"]
    MU["s_flow_mutex\n(pthread leaf mutex)"]

    HT -- "CanSendLine\nOnLineSent\nOnAck · OnNack\nAtInFlightCap\nPendingOk" --> MU
    PT -- "Restablecer" --> MU
```

`s_flow_mutex` es un **mutex hoja**: no se mantiene ninguna otra cerradura del proyecto en el momento de adquirirla. El único trabajo que se realiza bajo la cerradura es aritmética entera, una lectura de `millis()` y llamadas de registro; sin asignación de memoria, sin E/S, sin API de FreeRTOS.

El mutex evita la condición de carrera de la §2.15: un `gcodeHostFlowReset()` que llegara desde una ruta de purga a mitad de un ack en la tarea host decrementaría de otro modo un contador ya puesto a cero o dejaría `s_inflight_bytes` inconsistente con `s_pending_ok`.

---

## Flujo de datos — ciclo de vida de la línea

```mermaid
sequenceDiagram
    participant HOST as Tarea GCode Host
    participant FLOW as cnc_gcode_host_flow
    participant HANDLER as esp3dGcodeHandler
    participant CNC as Controlador CNC

    HOST->>FLOW: gcodeHostFlowCanSendLine(len)
    FLOW->>HANDLER: getStreamMaxInFlight()
    FLOW->>HANDLER: getStreamPlannerBlocksFree()
    FLOW->>HANDLER: getStreamRxBufferSize()
    FLOW->>HANDLER: getStreamRxBytesFree()
    FLOW-->>HOST: true / false

    alt Compuerta abierta - envío permitido
        HOST->>CNC: transmit cmd\n (vía transporte)
        HOST->>FLOW: gcodeHostFlowOnLineSent(cmd)
        FLOW->>HANDLER: hasAck(cmd)
        alt hasAck == true (línea normal)
            FLOW->>FLOW: s_pending_ok++\ninflight_push(strlen(cmd))
        end
        HOST->>FLOW: gcodeHostFlowAtInFlightCap()
        FLOW-->>HOST: ¿entrar en wait_for_ack?

        CNC-->>HOST: "ok" o "error:N"
        alt ok
            HOST->>FLOW: gcodeHostFlowOnAck()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
        else error:N
            HOST->>FLOW: gcodeHostFlowOnNack()
            FLOW->>FLOW: s_pending_ok--\ninflight_pop()
            note over HOST: el host pone el flujo en estado de error
        end
    else Puerta cerrada - yield
        HOST->>HOST: guardar en _flow_pending_line\nyield → ready_to_read_cursor
    end
```

---

## Detalles internos del búfer circular en vuelo

El búfer circular registra la longitud en bytes del cable de cada línea no confirmada para que la puerta estricta de la ventana RX no dependa de informes `|Bf:|` obsoletos.

```
Slots:  [ 0 ][ 1 ][ 2 ][ 3 ][ 4 ][ 5 ][ 6 ][ 7 ]
               ^head               ^(head+count-1) % 8
               (oldest)            (newest)
```

- **`inflight_push(wire_len)`** — añade en `(head + count) % kInFlightRingSize`. El desbordamiento del búfer (no debería ocurrir nunca: el búfer es mayor que `max_in_flight`) se registra con `esp3d_log_e` y la ranura se omite en lugar de corromper `s_inflight_bytes` de forma silenciosa.
- **`inflight_pop()`** — elimina desde `head`, avanza `head` y resta la longitud liberada de `s_inflight_bytes`. Si el búfer está vacío, no hace nada de forma silenciosa.
- Ambas funciones auxiliares son `static` (internas del archivo) y deben llamarse bajo `s_flow_mutex`.

---

## Interacción de la puerta con la máquina de estados del host

El módulo flow no controla la máquina de estados; es una puerta pura que se invoca en dos puntos fijos de `send_gcode_command` (ruta TX) y `_parseResponse` (ruta RX).

```mermaid
stateDiagram-v2
    ready_to_read_cursor --> read_cursor
    read_cursor --> send_gcode_command : Línea de G-code leída

    send_gcode_command --> wait_for_ack : AtInFlightCap() == true\no single_command espera siempre
    send_gcode_command --> ready_to_read_cursor : puerta abierta, créditos disponibles

    state send_gcode_command {
        [*] --> check_gate : CanSendLine(len)
        check_gate --> transmit : puerta abierta
        check_gate --> yield_pending : puerta cerrada
        transmit --> on_sent : OnLineSent(cmd)
        yield_pending --> [*] : guardar _flow_pending_line\nvolver a ready_to_read_cursor
    }

    wait_for_ack --> ready_to_read_cursor : OnAck() / OnNack()
    wait_for_ack --> error : tiempo de espera agotado → OnError() → Reset()
```

La rama `yield_pending` es el mecanismo de prevención del livelock. Sin ella, el estado no interrumpible `send_gcode_command` se bloquearía para siempre cuando el planificador esté lleno: el script de sondeo de estado `?` que refrescaría `|Bf:|` nunca puede ejecutarse mientras la máquina de estados queda atascada ahí.

---

## Relación con el stub de destino `none`

`main/target/none/modules/gcode_host/esp3d_gcode_host_flow.cpp` proporciona no-ops vacíos para todas las funciones públicas. `gcodeHostFlowReset()` tiene un cuerpo vacío. El `hasAck()` del handler `none` devuelve `true` sin condiciones, de modo que todos los envíos tienen éxito sin ningún seguimiento de créditos. Se selecciona para `TARGET_FW_NONE` (configuraciones headless / CI de pruebas de compilación).

---

## Convención de registro

Todas las llamadas de registro usan `esp3d_log` (verbose estándar, siempre compilado). Los registros siguen siendo visibles en las sesiones normales de `idf.py monitor` durante la puesta en marcha.

| Etiqueta de registro | Frecuencia | Contenido |
|---|---|---|
| `Flow sent` | En cada línea transmitida | `pending`, `bf`, `rx`, `inflight_bytes`, indicador `ack` |
| `Flow ack` | En cada `ok` recibido | `pending`, `bf`, `rx`, `inflight_bytes` |
| `Flow nack` | En cada `error:N` recibido | `pending`, `inflight_bytes` |
| `Flow block` | Limitada — máx. 1 por cada 500 ms | Cadena de motivo, longitud de la línea, todos los contadores |
| `Flow reset` | En el reinicio cuando `pending_ok > 0` | Valor anterior de `pending_ok` |
| `Flow error` | En `gcodeHostFlowOnError()` | Cadena fija |

Para silenciar los registros de flow una vez validado el streaming, renombre `esp3d_log(` → `esp3d_log_d(` únicamente dentro de `esp3d_gcode_host_flow.cpp`. Consulte [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md).

---

## Restricciones de rendimiento

- **Sin asignación en el heap** por línea. Todo el estado es estático (array circular + enteros simples).
- **Sin análisis de cadenas** dentro de `gcodeHostFlowCanSendLine()`. El handler mantiene cachés de enteros (`_stream_planner_blocks`, `_stream_rx_bytes`) actualizadas por `processStatus()`.
- Coste de la puerta por línea: un `pthread_mutex_lock` + cuatro comparaciones de enteros + un `pthread_mutex_unlock`. Despreciable en relación con el tick de 10 ms del host y la latencia de E/S del transporte.
- `kInFlightRingSize` (8) debe seguir siendo estrictamente mayor que el `getStreamMaxInFlight()` del firmware (actualmente 4). Si se eleva `max_in_flight`, aumente el tamaño del anillo en consecuencia.
- Los métodos virtuales, `std::function` y la asignación en el heap por línea están prohibidos en este módulo: consulte `gcode_host_architecture.md` §"Performance rules".

---

## Ver también

| Documento | Relación |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Módulo gcode_host completo: planificador, sistema de colas, estructuras de datos de streaming, máquina de estados |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tabla de capas, selección con CMake, futuro de la impresora 3D, reglas de rendimiento |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Detalle de la máquina de estados, ACK/timeout/keepalive, corrección del livelock de la cesión de la puerta, rebobinado del cursor al reanudar |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler de FluidNC — `processStatus()`, `hasAck()`, `getStreamMaxInFlight()`, caché del búfer |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler de grblHAL — misma interfaz, distinto tamaño del búfer RX (1024 B) |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler de GRBL |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Bypass urgente (`_forwardUrgent`) — por qué el tráfico de alta prioridad nunca llama a las funciones de flow |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte; cómo encaja `gcodeHostFlowReset()` en la recuperación ante pérdida de conexión |
