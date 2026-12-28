---
title: "Módulo GCode Host"
---

# Módulo GCode Host

El módulo `gcode_host` es el **programador central de comandos CNC** del firmware del mando CNC. Todo comando G-code o comando ESP saliente —ya se escriba de forma interactiva, se active mediante una macro o se transmita desde un archivo— se ordena, se regula su ritmo y se confirma a través de este módulo. Aplica el control de flujo, serializa las fuentes de comandos concurrentes y gestiona el ciclo de vida completo de los trabajos de transmisión.

---

## Documentación relacionada

| Documento | Tema |
|----------|-------|
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | División entre el flujo del núcleo y el del dominio, conexión con CMake, alcance de las pruebas |
| [`gcode_host_streaming_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Detalle de la máquina de estados, semántica de pausa/reanudación/abortado, puertas de flujo |
| [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Encaminamiento de mensajes normales frente a mensajes de alta prioridad |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte, estado de la conexión |
| [`Core_Platform_&_Infrastructure.md`](Core_Platform_and_Infrastructure.md) | Clase base ESP3DClient, sistema de mensajes |

---

## 1. Propósito y posición del módulo

El módulo `gcode_host` se sitúa entre todos los productores de comandos (pantallas de la interfaz de usuario, macros, controladores HTTP/WebSocket, el subsistema de comandos) y el único transporte de salida activo (serie, USB-serie, Bluetooth SPP/BLE, socket o WebSocket). Es el **único propietario del canal CNC de salida**.

```mermaid
graph TB
    subgraph Producers
        UI[Pantallas de la interfaz<br/>jog / estado / macros]
        CMD[ESP3DCommands<br/>ESP700 / ESP701]
        HTTP[HTTP / WebSocket<br/>manejadores]
        MACRO[Gestor de macros<br/>scripts de SD / memoria flash]
    end

    GH["ESP3DGCodeHostService<br/>(gcode_host)"]

    subgraph Transports["Transportes de salida - uno activo"]
        SER[Serie UART]
        USB[Serie USB]
        BT[BT SPP / BLE]
        SOCK[Socket / WebSocket]
    end

    CNC["Firmware de CNC<br/>FluidNC / grblHAL / GRBL"]

    Producers -->|"process(msg)"| GH
    GH -->|"enviar a _outputClient"| Transports
    Transports <-->|bytes| CNC
    CNC -->|"ok / error / status"| Transports
    Transports -->|Mensajes RX| GH
```

---

## 2. Arquitectura de alto nivel

El módulo se divide en un **núcleo independiente del destino** y una **implementación de flujo por familia de firmware**. La división se fija en tiempo de compilación mediante CMake — no hay polimorfismo en tiempo de ejecución.

```mermaid
graph LR
    subgraph Core["Núcleo - main/modules/gcode_host/"]
        HSvc["ESP3DGCodeHostService<br/>Colas · Máquina de estados · E/S de archivos<br/>Tiempo de espera · Purga · ESP700 API"]
        XStr["ESP3DXStream<br/>Orquestador de transporte"]
    end

    subgraph Flow["Flujo - main/target/family/modules/gcode_host/"]
        CNC_F["Flujo CNC - target/cnc/<br/>crédito ok + puertas planner/RX"]
        NONE_F["Flujo None - target/none/<br/>Reenvío permisivo"]
        FUT_F["Flujo 3D - target/3dprinter/ ⬜<br/>Stub hasta Marlin"]
    end

    subgraph Handler["Manejador - main/target/firmware/"]
        FNC[Manejador de FluidNC]
        GBH[Manejador de grblHAL]
        GBL[Manejador de GRBL]
    end

    HSvc -->|"gcodeHostFlow*()"| Flow
    XStr --> HSvc
    HSvc -->|"esp3dGcodeHandler.*"| Handler
```

**Responsabilidades de las capas:**

| Capa | Ruta | Función |
|-------|------|------|
| **Núcleo** | `main/modules/gcode_host/` | Colas, tarea de FreeRTOS, E/S de archivos, máquina de estados, `_forwardUrgent`, API de ESP700/701 |
| **Flujo CNC** | `main/target/cnc/modules/gcode_host/` | Crédito `ok` + puertas de búfer del planificador/ventana RX — activo hoy |
| **Flujo None** | `main/target/none/modules/gcode_host/` | Paso permisivo para `TARGET_FW_NONE` |
| **Flujo 3D ⬜** | `main/target/3dprinter/modules/gcode_host/` | Stub hasta que se implemente el streaming con suma de comprobación de Marlin |
| **Handler** | `main/target/cnc/<fw>/` | Analizar informes de estado, mantener cachés de búfer, `hasAck()`, `isRealTimeCommand()` |

---

## 3. Mapa de archivos fuente

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h      ← ESP3DGCodeHostService, ESP3DGcodeStream, ESP3DPurgeCommand
├── esp3d_gcode_host_service.cpp    ← Main service implementation + FreeRTOS task
├── esp3d_gcode_host_types.h        ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h                ← ESP3DXStream declaration
└── esp3d_x_stream.cpp              ← Transport orchestrator + streamTask

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← CNC flow gate logic (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp       ← Permissive stub (TARGET_FW_NONE)

main/target/cnc/<firmware>/
├── esp3d_gcode_handler_service.h   ← Handler interface
└── esp3d_gcode_handler_service.cpp ← Status parsing, buffer cache, firmware-specific logic
```

---

## 4. Estructuras de datos principales

### `ESP3DGcodeStream`

Cada elemento encolado, ya sea un comando único, un lote de varios comandos o una ruta de archivo, es un nodo `ESP3DGcodeStream` asignado en el heap:

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `id` | `uint64_t` | Marca de tiempo de creación en ms; también se usa como base de la duración del trabajo |
| `requestId` | `uint` | Etiqueta de origen para `purgeByRequestId()` (0 = sin etiqueta, nunca se purga) |
| `totalSize` | `uint64_t` | Longitud en bytes de la cadena de carga o tamaño del archivo |
| `processedSize` | `uint64_t` | Bytes confirmados como procesados (se usa para informar del progreso) |
| `cursorPos` | `uint64_t` | Posición de lectura actual en la carga o en el archivo |
| `type` | `ESP3DGcodeHostStreamType` | Clasificación del flujo (ver la tabla más abajo) |
| `state` | `ESP3DGcodeStreamState` | Estado actual de la máquina de estados |
| `auth_type` | `ESP3DAuthenticationLevel` | Contexto de autenticación heredado del origen |
| `active` | `bool` | Lo fija la selección de flujo; los flujos no activos se retienen sin procesarse |
| `dataStream` | `char*` | Cadena de carga asignada en el heap o ruta del sistema de archivos |
| `realtime` | `bool` | Byte de comando en tiempo real (de `ESP3DMessage::realtime`): se envía sin más, sin `\n`, sin crédito de flujo y sin esperar ack (a14) |
| `origin` | `ESP3DClientType` | Cliente de origen de un flujo de comandos (`no_client` para archivos y scripts internos): permite que un desbordamiento local del búfer purgue solo esa fuente (a14) |

`_addStream()` / `_addStreams()` reciben el indicador `realtime` y el `origin`. Un fallo de asignación (heap agotado, por ejemplo bajo una avalancha de entrada del cliente) descarta el comando y deja un registro de error; si no se captura, la excepción llegaba a hacer `abort()` en la tarea del host.

### `ESP3DPurgeCommand`

Se usa en la sobrecarga de purga secuenciada, para comandos ordenados posteriores a la purga con retardos entre comandos:

| Campo | Tipo | Descripción |
|-------|------|-------------|
| `cmd` | `const char*` | Cadena de comando que se envía con prioridad alta después de la purga |
| `delay_ms` | `uint32_t` | Retardo aplicado después de enviar este comando (0 = ninguno) |

### Tipos de flujo (`ESP3DGcodeHostStreamType`)

| Tipo | Origen | Cola | Descripción |
|------|--------|------|-------------|
| `single_command` | Interfaz web / API | `_scripts` | Un comando G-code o ESP |
| `multiple_commands` | API | `_scripts` | Lote de comandos separados por salto de línea o punto y coma |
| `fs_script` | Macro | `_scripts` | Archivo del sistema de archivos flash, ejecutado de inmediato (prioridad) |
| `sd_script` | Macro | `_scripts` | Archivo de la tarjeta SD, ejecutado de inmediato (prioridad) |
| `fs_stream` | ESP700 | `_streams` | Trabajo de archivo flash transmitido línea por línea |
| `sd_stream` | ESP700 | `_streams` | Trabajo de la tarjeta SD transmitido línea por línea |

La distinción entre `*_script` y `*_stream` se fija en `_add_stream()` mediante el indicador `executeFirst`: los scripts se unen a la cola prioritaria `_scripts`; los flujos se unen a la cola `_streams` (trabajo principal).

---

## 5. Sistema de doble cola

El servicio mantiene dos listas independientes, cada una protegida por su propio mutex:

```mermaid
graph TB
    subgraph Scripts["_scripts  -  cola inmediata / de prioridad"]
        S1[single_command]
        S2[multiple_commands]
        S3[fs_script]
        S4[sd_script]
    end

    subgraph Streams["_streams  -  cola de tareas de archivo de larga duración"]
        M1["fs_stream - tarea 1"]
        M2["fs_stream - tarea 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Flujo activo<br/>_current_stream_ptr"]

    Scripts -->|"tiene prioridad"| SEL
    Streams -->|"alternativa cuando _scripts esté vacío"| SEL
    SEL --> ACT
```

**Reglas de selección (evaluadas en cada `tick` de `handle()`):**

1. Si `_scripts` no está vacío, su primera entrada pasa a ser el flujo activo.
2. Si `_scripts` está vacío y `_streams` tiene una entrada, esta pasa a ser activa.
3. Solo los flujos de archivo (`fs_stream`, `sd_stream`) pueden ser **desplazados** por un script entrante; los flujos de comandos se ejecutan hasta completarse sin interrupción.
4. Un flujo de archivo solo puede ser desplazado mientras se encuentre en el estado `ready_to_read_cursor` o `paused`.
5. Cuando todos los scripts se agotan y un flujo principal en pausa tiene `_resume_pending` establecido, la selección de flujo activa automáticamente el reinicio del trabajo (estado `start`).

Profundidad máxima de la cola: **50 entradas** (`ESP3D_MAX_STREAM_SIZE`) por cola de forma independiente; las adiciones excesivas se descartan con un registro de error limitado en frecuencia (como máximo una vez cada 2 s).

---

## 6. Máquina de estados de los flujos

Cada `ESP3DGcodeStream` avanza por los siguientes estados, impulsado por `_handle_stream_states()` con un máximo de **4 pasos por `tick` de `handle()`** (configurable mediante `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE`):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start : flujo en cola

    start --> ready_to_read_cursor : archivo abierto / comando listo
    start --> error : fallo al abrir

    ready_to_read_cursor --> read_cursor : no hay ninguna solicitud pendiente
    ready_to_read_cursor --> pause  : pausa solicitada (solo flujo principal)
    ready_to_read_cursor --> abort  : abortado solicitado (solo flujo principal)

    read_cursor --> send_gcode_command : línea de G-code leída
    read_cursor --> send_esp_command   : comando ESP detectado
    read_cursor --> end                : cursor == totalSize
    read_cursor --> error              : fallo de lectura

    send_gcode_command --> wait_for_ack         : ack necesario Y tope de envíos en vuelo alcanzado
    send_gcode_command --> ready_to_read_cursor : ack no necesario O créditos disponibles
    send_gcode_command --> ready_to_read_cursor : puerta de flujo cerrada - ceder + guardar línea
    send_gcode_command --> error                : sin conexión / fallo de asignación

    wait_for_ack --> ready_to_read_cursor : ok recibido y créditos disponibles
    wait_for_ack --> error                : tiempo de espera 10 s

    send_esp_command --> ready_to_read_cursor : continuar la lectura
    send_esp_command --> end                  : single_command finalizado
    send_esp_command --> error                : fallo de asignación

    pause --> paused : script de pausa en cola u omitido
    paused --> resume : notificación de reanudación recibida

    resume --> paused : script de reanudación en cola, _resume_pending establecido

    abort --> end : script de parada en cola u omitido

    error --> end : limpieza y notificación al usuario

    end --> [*] : nodo de flujo liberado
```

**Estados de bloqueo** — la máquina de estados no encadena más pasos en el mismo `tick` cuando aterriza en uno de estos:
`wait_for_ack`, `paused`, `pause`, `error`, `end`, `abort`

---

## 7. Bucle de ejecución (`handle()`)

`handle()` se llama cada `ESP3D_GCODE_HOST_TASK_TICK_MS` milisegundos (valor predeterminado **10 ms**) desde la tarea dedicada de FreeRTOS (`esp3d_gcode_host_task`, Core 0, prioridad 14):

```mermaid
sequenceDiagram
    participant Task as gcode_host_task
    participant H  as handle()
    participant N  as _handle_notifications()
    participant S  as _handle_stream_selection()
    participant M  as _handle_msgs() - cola RX
    participant ST as _handle_stream_states() - hasta 4 pasos
    participant GH as esp3dGcodeHandler.handle()

    loop cada 10 ms
        Task ->> H  : llamada
        H  ->> N  : comprobar las notificaciones FreeRTOS de pausa/reanudación/abortado (índices 1 / 2 / 3)
        H  ->> S  : seleccionar el flujo activo (los scripts antes que los flujos)
        H  ->> M  : vaciar la cola RX - ok / error / estado del firmware
        H  ->> ST : avanzar la máquina de estados (máximo 4 pasos, detenerse en un estado de bloqueo)
        H  ->> GH : tick del gestor de firmware
    end
```

**a14:** `handle()` llama primero a `consumeControllerSessionReset()` (ver §11b). La duración del tick por fase se registra en nivel de depuración (instrumentación temporal, 2026-11-01).

> **¿Por qué RX antes que los estados?** Un `ok` recibido en `_handle_msgs()` libera `wait_for_ack`, de modo que la cadena `ready → read → send` pueda completarse en el **mismo tick**: algo crítico para el rendimiento del streaming de una línea de GRBL por serie/USB/BT.

---

## 8. Control de flujo de CNC

La implementación del flujo de CNC (`target/cnc/modules/gcode_host/esp3d_gcode_host_flow.cpp`) somete cada línea de G-code a cuatro comprobaciones concurrentes antes de permitir la transmisión:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"¿pending_ok < max_in_flight?"}
    C2{"¿bloques del planificador > umbral?"}
    C3{"¿inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"¿wire_len ≤ instantánea de Bf-bytes?"}
    OK["✅ se puede enviar"]
    BLOCK["🚫 ceder el paso a ready_to_read_cursor<br/>(guardar la línea - los scripts pueden ejecutarse para actualizar Bf)"]

    SEND --> C1
    C1 -- No  --> BLOCK
    C1 -- Sí --> C2
    C2 -- No  --> BLOCK
    C2 -- Sí --> C3
    C3 -- No  --> BLOCK
    C3 -- Sí --> C4
    C4 -- No  --> BLOCK
    C4 -- Sí --> OK
```

| Puerta | Mecanismo | Umbral |
|------|-----------|-----------|
| **crédito ok** | contador `pending_ok` (líneas enviadas menos oks recibidos) | `getStreamMaxInFlight()` — 4 en FluidNC / grblHAL |
| **Búfer del planificador** | `|Bf:blocks|` desde la caché del informe de estado | ≤ 5 bloques → bloqueado |
| **Ventana RX (dura)** | anillo local de longitudes en bytes de línea en vuelo; se inserta al enviar y se extrae al recibir ok o error | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B |
| **Instantánea de bytes RX** | último valor de `|Bf:bytes|` del informe de estado | La línea debe caber; la puerta permanece inactiva hasta recibir el primer informe |

### API de flujo (una implementación compilada para cada build)

| Función | Se llama cuando |
|----------|-------------|
| `gcodeHostFlowReset()` | Inicio del stream, abort, clear-all, error |
| `gcodeHostFlowCanSendLine(len)` | Antes de TX en el estado `send_gcode_command` |
| `gcodeHostFlowOnLineSent(cmd)` | Tras un envío correcto — incrementa `pending_ok` e inserta en el anillo RX |
| `gcodeHostFlowOnAck()` | Al recibir `ok` — decrementa `pending_ok` y extrae del anillo RX |
| `gcodeHostFlowOnNack()` | Al recibir `error:N` — decrementa `pending_ok` y extrae del anillo RX |
| `gcodeHostFlowAtInFlightCap()` | Tras enviar — decide si entrar en `wait_for_ack` |
| `gcodeHostFlowPendingOk()` | Consulta el número actual de créditos en vuelo |

### Cesión de la puerta de flujo (prevención de livelock)

Cuando la puerta rechaza una línea en `send_gcode_command`, el stream **no se queda aparcado** ahí: ese estado no es interrumpible, de modo que los scripts en cola (el sondeo de estado `?` de GRBL que actualiza `|Bf:|`) nunca se ejecutarían y el indicador del planificador nunca reabriría la puerta. En su lugar:

1. La línea ya leída se guarda: `_flow_pending_line`, `_flow_pending_stream`, `_flow_pending_cursor`.
2. El stream cede el control y vuelve a `ready_to_read_cursor` (interrumpible: los scripts pueden ejecutarse).
3. Al volver a entrar en `read_cursor`, se restaura la línea guardada y el stream salta directamente de nuevo a `send_gcode_command` sin volver a leer del archivo.
4. Si hay una pausa o un abort con una línea pendiente, `cursorPos` se rebobina a `_flow_pending_cursor` para que la reanudación vuelva a leer la línea correctamente (coherente con `_openFile` / `fseek` al reanudar).

### Keepalive / watchdog de enlace

Tanto los estados `wait_for_ack` como el de puerta de flujo cerrada comparten la misma regla de watchdog, con independencia del intervalo de sondeo fijado por el usuario:

- Tras **`ESP3D_WAIT_ACK_KEEPALIVE_MS`** (2 s) de silencio: se envía un `?` en tiempo real con **prioridad alta** (no consume crédito de flujo); un controlador activo siempre responde al `?` incluso en Hold o dwell.
- Tras **`ESP3D_COMMAND_TIMEOUT`** (10 s) de silencio total: se restablece el flujo, el stream pasa al estado `error` (`time_out`) y se muestra `communication_lost` en la barra de estado.
- **Los informes de estado restablecen el timeout (a14).** Los informes CNC `<…>` están tipados como `response`, no como `status`; ahora se reconocen (misma prueba que el `isStatus()` de los manejadores) y restablecen el timeout; de lo contrario, un comando que retuviera su `ok` más de 10 s (`$H` de homing, un `G4` largo, feed hold) terminaba igualmente en `time_out` aunque se hubiera respondido al `?` de keepalive.

---

## 9. Prioridad y bypass urgente

El servicio enruta los mensajes en función de `ESP3DMessagePriority` inmediatamente dentro de `process()`:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)<br/>Redirigir a _outputClient<br/>Encolar al frente de TX<br/>(sin control de flujo, sin espera de ack)"]
    QUEUE["addRxData(msg)<br/>Cola RX normal<br/>Máquina de estados del stream + control de flujo"]

    MSG --> CHK
    CHK -- Sí --> URG
    CHK -- No  --> QUEUE
```

**Los mensajes de alta prioridad (urgentes) se omiten por completo:**
- La cola de RX y la máquina de estados del flujo
- Todas las puertas de control de flujo de CNC
- La espera de ACK y el seguimiento de timeouts

Comandos urgentes típicos: feed hold `!`, cycle start `~`, soft reset `0x18`, jog cancel `0x85`, flujos de probe/estop, keepalive `?` inyectado por el watchdog y comandos de cancelación post-purge inyectados por `_sendHighPriorityCommand()`.

Consulte [`esp3d_message_priority_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) para obtener la referencia completa del enrutamiento de prioridades.

---

## 10. Pausa / Reanudar / Abortar

La pausa, la reanudación y el aborto se señalizan mediante notificaciones de tarea de FreeRTOS en índices dedicados (pause=1, resume=2, abort=3; el índice 0 es la señal de despertar general). Solo se dirigen al **flujo principal** (`_current_main_stream_ptr`), no a scripts arbitrarios.

```mermaid
sequenceDiagram
    participant UI      as Hilo de la UI
    participant Host    as gcode_host_task
    participant Scripts as cola _scripts
    participant Job     as trabajo fs_stream

    UI   ->> Host    : pause() - xTaskNotifyGiveIndexed(1)
    Note over Host   : Se aplica en ready_to_read_cursor<br/>solo cuando current == main stream.<br/>El script (p. ej. ? poller) se ejecuta primero hasta completarse.
    Host ->> Job     : state = paused
    opt _pause_script configurado
        Host ->> Scripts : _add_stream(pause_script)
        Scripts -->> Host: el script se ejecuta hasta completarse
    end

    UI   ->> Host    : resume() - xTaskNotifyGiveIndexed(2)
    Host ->> Job     : state = resume → vuelve a paused, _resume_pending = true
    opt _resume_script configurado
        Host ->> Scripts : _add_stream(resume_script)
    end
    Note over Host   : _handle_stream_selection detecta<br/>_scripts vacío + _resume_pending<br/>→ activa start (reapertura del archivo + fseek)
    Host ->> Job     : estado = start → ready_to_read_cursor

    UI   ->> Host    : abort() - xTaskNotifyGiveIndexed(3)
    Host ->> Job     : estado = abort → end
    opt _stop_script configurado
        Host ->> Scripts : _add_stream(stop_script)
    end
```

**Invariantes clave:**

| Regla | Motivo |
|------|--------|
| Pausa/aborto pendiente aplazado mientras hay un **script** activo | Evita dejar atrapado un script de sondeo `?` en estado `pause` (reinyectando `_pause_script` en cada tick) |
| `_resume_pending` retrasa el reinicio del trabajo hasta que `_scripts` se vacíe | Evita que las líneas del trabajo salgan antes del script de reanudación (p. ej. movimiento antes del reinicio del husillo) |
| Las solicitudes obsoletas se descartan cuando termina el flujo principal | No deben activarse en el trabajo siguiente |
| La segunda reanudación mientras `_resume_pending` se ignora | Sin inyección doble de scripts |
| La pausa cuando ya hay una pausa en curso se ignora | Sin reencolado de scripts de pausa |
| La pausa durante el script de reanudación cancela `_resume_pending` | El trabajo permanece en pausa en lugar de alternar |
| `abortAll()` descarta todas las entradas `_streams` encoladas detrás del trabajo actual | Los scripts se conservan (el script de parada debe ejecutarse igualmente) |

---

## 11. API de purga

Las funciones de purga vacían de forma atómica los comandos encolados y opcionalmente inyectan después un comando de alta prioridad. Regulan el acceso a la tarea del host mediante `_emergency_stopping` + `_waitHandleIdle(timeout)` (50 ms para las purgas, 500 ms para `resetAll()`) antes de modificar las colas. Si se produce un tiempo de espera, la purga se **rechaza**, nunca se fuerza: las listas quedan intactas y solo se envía el comando posterior a la purga. Véase [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "Purges from another task":

```mermaid
sequenceDiagram
    participant Caller as Llamante - p. ej. jog_screen
    participant Flag   as _emergency_stopping
    participant Host   as tick de handle()
    participant Q      as colas RX / TX / _scripts

    Caller ->> Flag   : _emergency_stopping = true
    Caller ->> Host   : _waitHandleIdle(timeout) - espera a que finalice el tick en curso (false = purga rechazada)
    Caller ->> Q      : purgeRxByOrigin / purgeRxByRequestId
    Caller ->> Q      : purgeTxByOrigin / purgeTxByRequestId
    Caller ->> Q      : borrar las entradas coincidentes de _scripts<br/>limpiar _current_stream_ptr antes de free (sin puntero colgante)
    opt commandAfterPurge establecido
        Caller ->> Host : _sendHighPriorityCommand(cmd)
    end
    Caller ->> Flag   : _emergency_stopping = false
```

### Métodos de purga disponibles

| Método | Filtro | Caso de uso típico |
|--------|--------|-----------------|
| `purgeByOrigin(origin, cmd?)` | origen `ESP3DClientType` | Cancela todos los comandos procedentes de una fuente de entrada específica |
| `purgeByRequestId(id, cmd?)` | `uint requestId` | Cancela comandos etiquetados con un ID conocido (p. ej., todos los movimientos de jog) |
| `purgeByRequestId(id, cmds[], n)` | `uint requestId` + comandos posteriores a la purga secuenciados | Parada de jog suave con deceleración progresiva y retardos entre comandos |

> El ID de solicitud `0` es **sin etiqueta** y nunca coincide con `purgeByRequestId`. El campo `stream->id` es una marca de tiempo de creación — no es un ID de solicitud y no debe compararse como tal.

---

### 11b. API de reinicio, desbordamiento y sesión (a14)

| Método | Hilo | Función |
|--------|--------|------|
| `resetAll()` | cualquiera (UI) | Descarta todo lo que retiene el host: comandos y trabajos en cola (incluido el actual), el estado del control de flujo, la cola RX; limpia el enclavamiento de desbordamiento de entrada. Se llama con un reinicio suave del controlador (Restart, Recover, reset before resume): el controlador descarta su búfer, por lo que nunca llegaría un `ok` para la línea en curso. Usa `_waitHandleIdle(500)`; se rechaza si se produce un timeout (el reinicio suave aún llega al controlador, y su banner descarta el estado del host en la tarea del host) |
| `inputOverflowLatched()` | cualquiera | `esp3d_rx_input_closed()`: lo establece un desbordamiento de entrada y solo lo limpia `resetAll()`; los indicadores de estado muestran un error mientras esté establecido |
| `requestControllerSessionReset()` | tarea RX de destino | Ha llegado el banner de bienvenida (reinicio suave desde cualquier origen, o reinicio del controlador): establece un indicador atómico |
| `consumeControllerSessionReset()` | tarea del host | Aplica un reinicio de sesión pendiente (descarta el estado del host; mensaje local si se abortó un trabajo). Se llama al inicio de `handle()` y desde `sendStartupCommands()` del handler antes de encolar nada, para que la secuencia de inicio reproducida nunca se descarte |

`_waitHandleIdle(timeout_ms = 50)` devuelve `false` cuando el tick sigue en ejecución al producirse el timeout, y entonces el llamante no debe tocar las listas ni los punteros de stream (un `resetAll()` forzado provocó un `LoadProhibited` en `_handle_stream_selection()`, 2026-11-01). Si se llama desde la propia tarea del host, devuelve `true` de inmediato. Espera un tick real de FreeRTOS (10 ms con `CONFIG_FREERTOS_HZ=100`): una espera más corta es una simple cesión (yield), y desde LVGL (prioridad 15) nunca dejó que la tarea del host (14, mismo núcleo) terminara su tick.

**Desbordamiento de entrada:** cuando la protección de memoria baja rechazó los mensajes entrantes, los comandos en cola ya no son fiables. El host lo descarta todo, incluido el trabajo; durante un trabajo también envía una pausa de avance (feed hold) (el controlador sigue ejecutando sus movimientos en búfer; Restart lo reinicia después de forma suave). Se notifica una vez por episodio (las cifras del heap tras la purga permiten distinguir una inundación de una fuga), el estado se vuelve a publicar para que los indicadores muestren el error, y se abre la alerta crítica ([firmware_status.md](firmware_status.md)). Mientras la entrada esté cerrada, se descartan las líneas ya encoladas por un transporte, y también se bloquean los comandos normales del mando (los ack de las líneas purgadas que aún estén en el controlador se les atribuirían); solo pasan las respuestas de CNC y los comandos en tiempo real.

**Desbordamiento del búfer local (caso B):** `_purgeOrigin(origin)` purga los mensajes RX / TX y los scripts en cola de una sola fuente, con un aviso local; el resto sigue funcionando. `_cncResponsesLost()` gestiona las respuestas CNC perdidas o las líneas no enviadas a la CNC (`esp3d_tx_line_lost`, S21): se restablece el flujo y se detienen los flujos con un error. Una línea de entrada aislada descartada por falta de memoria se notifica como máximo una vez cada 10 s. Los registros de mensajes rechazados y de listas de scripts completas tienen un límite de frecuencia (1 por segundo con un contador). Modelo completo: [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

---

## 12. Selección del transporte de salida (`ESP3DXStream`)

`ESP3DXStream` se ejecuta como la **tarea FreeRTOS `tftStream`** (núcleo 0). Inicia `gcodeHostService` y después inicia exactamente un cliente de transporte de salida en función del ajuste de cliente de salida persistido en NVS:

```mermaid
flowchart TD
    BEGIN["ESP3DXStream::begin()"]
    READ["getOutputClient() de NVS"]

    SER["serialClient.begin()"]
    USB["usbSerialClient.begin()"]
    BT_SPP["btSerialClient.begin()"]
    BT_BLE["btBleClient.begin()"]
    SOCK["esp3dSocketClient.begin()<br/>o se pospone a los servicios de red en WiFi STA"]
    WSC["esp3dWebsocketClient.begin()<br/>o se pospone a los servicios de red en WiFi STA"]
    CDC["usbCdcDeviceClient.begin()<br/>(tarea propia, USB_CDC_DEVICE_FEATURE)"]

    BEGIN --> READ
    READ -->|serial| SER
    READ -->|usb_serial| USB
    READ -->|bt_serial| BT_SPP
    READ -->|bt_ble| BT_BLE
    READ -->|socket_client| SOCK
    READ -->|websocket_client| WSC
    READ -->|usb_cdc_device| CDC
```

El cliente de dispositivo USB CDC (a14) se inicia aquí como el enlace CNC sea lo que `[ESP935]` indique (ese ajuste corresponde al rol del canal de comandos); ejecuta su propia tarea, por lo que `handle()` no lo sondea.

`handle()` en `ESP3DXStream` sondea una vez por tick todos los clientes de transporte activos (excepto `esp3dSocketClient`, que se controla íntegramente desde su propia tarea RX para evitar escrituras entrelazadas en el canal TCP).

Consulte [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para obtener detalles sobre el ciclo de vida del transporte.

---

## 13. ACK, tiempo de espera y manejo de errores

Las respuestas del firmware se clasifican mediante `esp3dGcodeHandler.getType()` en `_parseResponse()`:

| Clase de respuesta | Acción en el host |
|----------------|----------------|
| `ack` (`ok`) | `gcodeHostFlowOnAck()` — libera un crédito; sale de `wait_for_ack` cuando hay créditos libres; finaliza `single_command` cuando `pending_ok == 0`. Solo un comando ya enviado (`wait_for_ack`) puede ser finalizado por un ack (a14): un `ok` inesperado (por ejemplo, la respuesta al `$I` del transporte) solía finalizar el siguiente comando único antes de ser enviado, con lo que se perdía |
| `status` (`<...>`, tipo `response`) | Actualiza el tiempo de espera; el controlador actualiza la caché del planificador/RX desde `\|Bf:\|` |
| `error` (`error:N`) | `gcodeHostFlowOnNack()` — libera un crédito; deja la corriente actual **y** la corriente principal en `error` (`command_rejected`); sin reenvío automático |
| Otro | Ignorado por el host gcode (registrado como "respuesta inútil") |

Un `error:` sin créditos pendientes (fuera de consulta) se muestra únicamente en la barra de estado y no afecta al estado del flujo.

---

### Clasificación en tiempo real de la entrada del cliente (a14)

El texto recibido de un cliente (consola serie, telnet, WebUI…) no lleva ningún tipo de comando; el host lo clasifica una sola vez y el tipo se transporta después en `stream->realtime`, sin volver a derivarse nunca. Un byte individual es en tiempo real cuando es un comando en tiempo real conocido **o cualquier byte en el rango 0x80–0xFF**: el protocolo grbl 1.1 (también grblHAL y FluidNC) reserva el rango de ASCII extendido para los comandos en tiempo real y el controlador descarta los desconocidos. Si se envía con un `\n`, el controlador eliminaría el byte y respondería a la línea vacía con un `ok` que el host tomaría como propio de su comando pendiente (desincronización, S20; observado con un `0xFE` parásito en la consola serie USB al arrancar). Los caracteres de control 0x00–0x1F no se reclasifican (significado específico del firmware). Un comando en tiempo real encolado con prioridad normal (por ejemplo, el ping `?` del cliente de socket) también sale sin más, sin crédito de línea y sin espera de ack.

---

## 14. Convención de escape de comandos

Para los tipos `single_command` y `multiple_commands`, los comandos se separan por un `;` o un `\n` sin escapar. Los caracteres que deben aparecer literalmente se escapan antes de llegar a `_add_stream()`:

| Para enviar literalmente | Escribir en la cadena de comandos |
|-------------------|-----------------------------|
| `;` | `\;` |
| `\` | `\\` |
| `\;` (dos caracteres) | `\\\;` |

Cualquier otra secuencia `\x` se conserva tal cual (se preserva la barra invertida). Los escapes se resuelven una sola vez en `_add_stream()` antes de que la cadena se almacene en `dataStream`. Las rutas de archivo (`fs_stream`, `sd_stream`) nunca se escapan ni se dividen.

---

## 15. Constantes ajustables principales

Todas las constantes se pueden anular por placa en `bsp/tasks_def.h`:

| Constante | Valor predeterminado | Efecto |
|----------|---------|--------|
| `ESP3D_GCODE_HOST_TASK_TICK_MS` | 10 ms | Retardo entre llamadas a `handle()`. **No bajar del período de tick de FreeRTOS** (`CONFIG_FREERTOS_HZ=100` → 10 ms como mínimo; los valores inferiores se redondean a `vTaskDelay(0)`, convirtiendo la tarea del host con prioridad 14 en un bucle activo que priva de CPU a LVGL en el Core 1) |
| `ESP3D_GCODE_HOST_MAX_STATE_STEPS_PER_HANDLE` | 4 | Pasos de la máquina de estados por tick. **Palanca de rendimiento preferida** — 4 ≈ 100 líneas/s; 8 ≈ 200 líneas/s sin coste adicional de despertar |
| `ESP3D_COMMAND_TIMEOUT` | 10 000 ms | Tiempo de espera sin respuesta → flujo en `error` + `communication_lost`. Solo grblHAL: el ajuste de tiempo de espera de homing (`esp3d_homing_timeout`, en segundos, valor predeterminado 120, leído mediante `esp3dGcodeHandler.getHomingTimeoutMs()`) en su lugar mientras `firmware_status` sea `HOME` (grblHAL permanece en silencio durante un ciclo de homing y responde a `$H` solo al final), véase `ack_timeout_ms()` → `linkSilenceTimeoutMs()` (público, también usado por el tiempo de espera de inactividad de serie / serie USB / USB CDC) |
| `ESP3D_WAIT_ACK_KEEPALIVE_MS` | 2 000 ms | Silencio antes de enviar el keepalive `?` (tanto en `wait_for_ack` como con la compuerta de flujo cerrada) |
| `ESP3D_MAX_STREAM_SIZE` | 50 | Máximo de entradas por cola (`_scripts` y `_streams` de forma independiente) |
| `STREAM_CHUNK_SIZE` | Específico de cada placa | Tamaño del búfer de lectura de archivo — PSRAM (`heap_caps_malloc(MALLOC_CAP_SPIRAM)`) cuando `ESP3D_PSRAM_FEATURE` está definido, si no DRAM |

---

## 16. Códigos de error (`ESP3DGcodeHostError`)

| Código | Nombre | Causa |
|------|------|-------|
| 0 | `no_error` | — |
| 1 | `time_out` | Ninguna respuesta del firmware dentro de `ESP3D_COMMAND_TIMEOUT` |
| 2 | `data_send` | Fallo de envío del transporte |
| 4 | `ack_number` | Desajuste de la secuencia de ACK |
| 5 | `memory_allocation` | `malloc` devolvió `nullptr` |
| 10 | `unknow` | Error no clasificado |
| 11 | `file_not_found` | El archivo no existe en el sistema de archivos |
| 12 | `file_system` | Error de acceso o de stat del sistema de archivos |
| 13 | `empty_file` | El tamaño del archivo se informa como 0 |
| 14 | `access_denied` | Apertura del archivo denegada |
| 15 | `cursor_out_of_range` | `fseek` a la posición del cursor ha fallado |
| 16 | `list_full` | La cola ha alcanzado la capacidad de `ESP3D_MAX_STREAM_SIZE` |
| 17 | `aborted` | Flujo abortado por solicitud del usuario |
| 18 | `command_too_long` | La línea supera los 255 bytes |
| 19 | `no_connection` | No hay ningún cliente de salida configurado en el momento del envío |
| 20 | `command_rejected` | El firmware devolvió `error:N` (ack negativo de una línea) |

---

## 17. Resumen de la interacción entre componentes

```mermaid
graph TB
    subgraph gcode_host_module["Módulo gcode_host"]
        XS["ESP3DXStream<br/>streamTask · Core 0"]
        GHS["ESP3DGCodeHostService<br/>gcode_host_task · Core 0"]
        FLOW["gcodeHostFlow*<br/>CNC / Ninguno / stub 3D"]
    end

    CMD["ESP3DCommands"]
    FS["ESP3DGlobalFileSystem"]
    VAL["ESP3DValues<br/>job_status · job_progress<br/>job_duration · status_bar_label"]
    TRANS["Servicio de traducción"]
    NOTIF["Servicio de notificaciones"]
    GH["ESP3DGCodeHandlerService<br/>por cada destino de firmware"]
    TC["Cliente de transporte activo<br/>serie / USB / BT / socket"]

    XS  -->|"begin + handle"| GHS
    XS  -->|inicio| TC
    GHS <-->|"gcodeHostFlow*()"| FLOW
    GHS -->|"open / read / close"| FS
    GHS -->|"set_value"| VAL
    GHS -->|traducir| TRANS
    GHS -->|"sendMSG"| NOTIF
    GHS <-->|"handle + classify RX"| GH
    GHS -->|despachar| CMD
    CMD -->|"process to client"| TC
    TC  -->|Mensajes RX| GHS
```

---

## 18. Notas de compilación

- **PSRAM:** cuando se define `ESP3D_PSRAM_FEATURE`, el búfer de lectura de archivos se asigna desde la PSRAM mediante `heap_caps_malloc(MALLOC_CAP_SPIRAM)`. Sin PSRAM, se utiliza un array fijo de DRAM de `STREAM_CHUNK_SIZE` bytes.
- **Selección de flujo en CMake:** `cmake/features.cmake` añade la ruta de inclusión correcta (`-I main/target/<family>/modules/gcode_host`) de modo que se compila exactamente un `esp3d_gcode_host_flow.cpp` por familia de destinos. Consulte [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) para ver el mapeo completo de CMake.
- **Ranuras de notificación de FreeRTOS:** `CONFIG_FREERTOS_TASK_NOTIFICATION_ARRAY_ENTRIES` debe ser **≥ 4** (wake=0, pause=1, resume=2, abort=3). Un `static_assert` dentro de `_handle_notifications()` lo exige en tiempo de compilación.
- **Restricciones de memoria:** consulte [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener orientación sobre la fragmentación del montón, relevante para las asignaciones del nodo de flujo y de los mensajes.
- **Registro:** la instrumentación del flujo utiliza `esp3d_log` (detallado estándar, siempre presente en las compilaciones). Consulte [`esp3d_log_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) para conocer los niveles de registro y la configuración del backend.
