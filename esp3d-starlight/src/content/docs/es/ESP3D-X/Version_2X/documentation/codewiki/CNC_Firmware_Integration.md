---
title: "Integración del firmware CNC"
---

# Integración del firmware CNC

## Propósito

El módulo `CNC_Firmware_Integration` es el **puente bidireccional entre el firmware del mando CNC y el controlador CNC conectado**. Es responsable de:

- Programar, regular el ritmo y confirmar cada comando G-code o comando ESP saliente mediante una cola de prioridad y un motor de streaming de FreeRTOS (`ESP3DGCodeHostService`).
- Analizar las respuestas del protocolo del firmware (informes de estado, confirmaciones `ok`/`error`, listados de archivos, estado del analizador) y publicar los valores decodificados en el almacén observable `ESP3DValues` para que la interfaz web reaccione en tiempo real.
- Imponer compuertas de control de flujo antes de cada línea transmitida para evitar desbordar el búfer RX del controlador y la cola del planificador.
- Gestionar el ciclo de vida de la sesión específico de cada familia de firmware (secuencias de inicio, negociación de tokens MPG, sondeo de estado).

El módulo se **compila una vez por destino de firmware**. CMake selecciona exactamente un controlador de firmware y una implementación de control de flujo en tiempo de compilación: no hay sobrecarga de polimorfismo en tiempo de ejecución.

El mismo núcleo (`ESP3DGCodeHostService`, `ESP3DXStream`) también sirve al **dominio de la impresora 3D**: existe un controlador de Marlin y una capa de flujo para impresoras 3D como base preparada (`main/target/3dprinter/`). Repetier y Smoothieware son solo marcadores de posición (`description.txt`, sin código).

---

## Descripción general de la arquitectura

### Posición del módulo en la pila de firmware

```mermaid
graph TD
    subgraph Producers["Productores de comandos"]
        UI["UI Screens\njog / status / macros / probe"]
        CMD["ESP3DCommands\nESP700 / ESP701"]
        HTTP["HTTP / WebSocket\nhandlers"]
        MACRO["Macro Manager\nSD / Flash scripts"]
    end

    subgraph CNC_Firmware_Integration["Integración con el firmware CNC"]
        XS["ESP3DXStream\nTransport orchestrator"]
        GHS["ESP3DGCodeHostService\nScheduler · State machine · File I/O"]
        FLOW["gcodeHostFlow*\nFlow control gates"]
        HANDLER["ESP3DGCodeHandlerService\nFirmware protocol handler"]
    end

    subgraph Transports["Transportes de salida - uno activo"]
        SER["UART serie"]
        USB["USB serie"]
        BT["BT SPP / BLE"]
        SOCK["Socket / WebSocket"]
    end

    subgraph Values["Core - ESP3DValues"]
        EV["esp3dXValues\nAlmacén de estado observable"]
    end

    UI & CMD & HTTP & MACRO -->|procesar msg| GHS
    XS --> GHS
    XS --> Transports
    GHS <-->|gcodeHostFlow*| FLOW
    GHS <-->|clasificar RX / enviar| HANDLER
    HANDLER -->|set_value| EV
    EV -->|suscripciones| UI
    GHS -->|despacho| Transports
    Transports <-->|bytes| CNC["Firmware CNC\nFluidNC / grblHAL / GRBL"]
```

### Selección de la capa en tiempo de compilación

```mermaid
graph LR
    subgraph Core["Núcleo - compartido en todos los destinos"]
        GHS2["ESP3DGCodeHostService\nmain/modules/gcode_host/"]
        XS2["ESP3DXStream\nmain/modules/gcode_host/"]
    end

    subgraph Flow["Capa de flujo - uno compilado por compilación"]
        CNC_F["Flujo CNC\ntarget/cnc/modules/gcode_host/\nok credit + planner + puertas RX"]
        PRN_F["Flujo de impresora 3D\ntarget/3dprinter/modules/gcode_host/\nok credit + ventana RX"]
        NONE_F["Flujo None\ntarget/none/modules/gcode_host/\nStubs permisivos"]
    end

    subgraph Handler["Handler - uno compilado por compilación"]
        FNC["cnc_fluidnc\ntarget/cnc/fluidnc/"]
        GBH["cnc_grblhal\ntarget/cnc/grblhal/"]
        GBL["cnc_grbl\ntarget/cnc/grbl/"]
        MRL["marlin (trabajo previo)\ntarget/3dprinter/marlin/"]
        NONE_H["none_target\ntarget/none/"]
    end

    GHS2 -->|gcodeHostFlow*| Flow
    GHS2 -->|esp3dGcodeHandler.*| Handler
```

---

## Sistema de doble cola

El servicio host mantiene dos colas de flujo independientes que se procesan en cada tick de 10 ms:

```mermaid
graph TB
    subgraph Scripts["_scripts - cola inmediata / prioritaria"]
        S1["single_command"]
        S2["multiple_commands"]
        S3["fs_script / sd_script"]
    end

    subgraph Streams["_streams - cola de tareas de archivo de larga duración"]
        M1["fs_stream - tarea 1"]
        M2["fs_stream - tarea 2"]
    end

    SEL["_handle_stream_selection()"]
    ACT["Flujo activo\n_current_stream_ptr"]

    Scripts -->|"tiene prioridad"| SEL
    Streams -->|"alternativa cuando _scripts está vacío"| SEL
    SEL --> ACT
```

Los scripts siempre desplazan a los flujos de archivo en los estados `ready_to_read_cursor` o `paused`. Un flujo de archivo pausado mientras se ejecutan los scripts se reanuda automáticamente en cuanto la cola de scripts se vacía.

---

## Máquina de estados del flujo

Cada flujo en cola avanza por los siguientes estados (hasta 4 pasos por tick de 10 ms):

```mermaid
stateDiagram-v2
    direction LR
    [*] --> start
    start --> ready_to_read_cursor : archivo abierto / comando listo
    ready_to_read_cursor --> read_cursor : ninguna solicitud pendiente
    ready_to_read_cursor --> pause : pausa solicitada
    read_cursor --> send_gcode_command : línea de G-code leída
    read_cursor --> end : cursor == totalSize
    send_gcode_command --> wait_for_ack : límite de solicitudes en curso alcanzado
    send_gcode_command --> ready_to_read_cursor : créditos disponibles
    send_gcode_command --> ready_to_read_cursor : compuerta de flujo cerrada - ceder + guardar línea
    wait_for_ack --> ready_to_read_cursor : ok recibido
    wait_for_ack --> wait_for_ack : 2 s de silencio, ¿tiempo real? keepalive
    wait_for_ack --> error : error recibido, comando rechazado
    wait_for_ack --> error : tiempo de espera de 10 s, enlace perdido
    pause --> paused
    paused --> resume : notificación de reanudación
    resume --> paused : _resume_pending establecido
    error --> end
    end --> [*]
```

El `?` de keepalive se envía por la ruta de alta prioridad (sin crédito de flujo), por lo que el tiempo de espera de 10 s solo se activa en un enlace caído, no durante una pausa de avance ni una permanencia larga. El mismo ping de 2 s protege una puerta de flujo cerrada: si los ping siguen sin respuesta durante 10 s, se declara perdido el enlace. Un `error:` es un ack negativo de exactamente una línea: se libera un crédito, el flujo actual y el flujo de archivo principal pasan a `error` (`command_rejected`); no hay reenvío. Detalle: [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md), "ACK, timeout, and errors".

---

## Puertas de control de flujo CNC

`gcodeHostFlowCanSendLine()` evalúa cuatro condiciones antes de que se pueda enviar ninguna línea normal de G-code:

```mermaid
flowchart TD
    SEND["gcodeHostFlowCanSendLine(line_len)"]
    C1{"¿pending_ok < max_in_flight?"}
    C2{"¿planner blocks > threshold?"}
    C3{"¿inflight_bytes + wire_len ≤ rx_buffer_size?"}
    C4{"¿wire_len ≤ instantánea de rx_bytes_free?"}
    OK["✅ se puede enviar"]
    BLOCK["🚫 ceder el paso a ready_to_read_cursor\n(guardar línea - los scripts refrescan Bf)"]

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

| Compuerta | Umbral |
|------|-----------|
| **crédito ok** | `getStreamMaxInFlight()` — 4 para FluidNC / grblHAL / GRBL |
| **Búfer del planificador** | ≤ 5 bloques libres → bloqueado (`kPlannerBlocksThreshold`) |
| **Ventana RX (rígida)** | `getStreamRxBufferSize()` — grblHAL: 1024 B, FluidNC: 256 B, GRBL: 128 B de forma predeterminada, actualizado desde `[OPT:]` |
| **Instantánea de bytes RX** | `|Bf:bytes|` del último informe de estado |

El flujo de impresora 3D (base de trabajo de Marlin) conserva solo el crédito ok (1 línea en vuelo) y la misma ventana RX por recuento de caracteres (120 B): Marlin clásico no tiene el informe del planificador `|Bf:|`.

---

## Comparación de gestores de firmware

| Característica | `cnc_grbl` | `cnc_fluidnc` | `cnc_grblhal` |
|---------|-----------|--------------|---------------|
| Informe de estado | Sondeo `?` a intervalo | Informe automático (`$Report/Interval`) | Sondeo `?` / informe automático (`$481`) |
| Archivos de la tarjeta SD | Solo SD del mando (en streaming) | SD del firmware (`$SD/Run=`) | SD del firmware (comando de ejecución del firmware) |
| Máquina de tokens MPG | No | No | Sí (4 estados, `0x8B`) |
| Consultas de homing | Solo `$22` | Por eje (`$/axes/x/homing/…`) | `$22` + `$44`–`$49` |
| Formato de error | `error:N` (códigos 1–38) | `error:N` (códigos 1–152) | `error:N` (códigos 1–88, 253) |
| Formato de alarma | `ALARM:N` (códigos 1–9) | `[MSG:ERR:…]` enriquecido | `ALARM:N` (códigos 1–21) |
| Búfer RX | 128 B (desde `[OPT:]`) | 256 B | 1024 B |
| Fases de arranque | 4 fases | 6 fases | 10 fases |
| Ejecución de macros | Streaming desde el SD del mando | `$SD/Run=<path>` | Comando de ejecución del firmware |

---

## Prioridad y salto urgente

Los mensajes de alta prioridad se saltan por completo el control de flujo:

```mermaid
flowchart LR
    MSG["process(msg)"]
    CHK{"msg->priority == high?"}
    URG["_forwardUrgent(msg)\nFlujo de derivación - TX frontal\n(tiempo real: !, ~, 0x18, 0x85, ?)"]
    QUEUE["Cola RX normal\nMáquina de estados del stream + control de flujo"]

    MSG --> CHK
    CHK -- Sí --> URG
    CHK -- No  --> QUEUE
```

---

## Líneas perdidas, desbordamiento de entrada y reinicios

Una línea perdida de ida o de vuelta al controlador rompe la contabilidad de créditos ok (un `ok` nunca llega, o llega para una línea que el host no conoce). El host gestiona cada pérdida de forma explícita en lugar de esperar a un timeout. La detección no realiza asignaciones de memoria y funciona desde cualquier tarea (`main/core/esp3d_client.cpp`); la tarea del host consume los indicadores en `handle()`.

| Evento | Detección | Reacción del host |
|---|---|---|
| **Saturación de memoria** (caso A) — una línea de entrada rechazada porque el heap está por debajo de la reserva de admisión (6144 B libres / 2048 B de bloque más grande; las líneas vitales del enlace CNC hasta 3072 / 1024 B) | `esp3d_rx_overflow_raise()` | Purga completa de todas las colas, alerta crítica, **entrada cerrada**: se rechaza toda entrada excepto el enlace CNC y comandos realtime de seguridad individuales (`! ~ ? 0x18 0x85`) hasta que el usuario pulse Restart o Recover. El icono de estado del firmware y la pantalla muestran `ERROR` mientras la entrada esté cerrada |
| **Desbordamiento del búfer local** (caso B) — una cola de un origen llena mientras la memoria está bien | `esp3d_rx_buffer_lost(origin)` | Solo se purga ese origen, aviso no bloqueante; un trabajo de SD de otro origen continúa |
| **Línea para el controlador no enviada** (error de escritura, cola TX llena en el cliente de salida CNC) | `esp3d_tx_line_lost(client)` | Reinicio del flujo, flujos detenidos, aviso "Lines to CNC not sent: stream stopped" |
| **Línea de entrada aislada descartada** con poca memoria (sin ráfaga) | `esp3d_rx_isolated_drop_take()` | Línea descartada, sin purga; advertencia "Low memory: command dropped" (como máximo una vez cada 10 s) |
| **Reinicio de la sesión del controlador** — banner de bienvenida tras un reinicio suave o un reinicio del controlador | el manejador del firmware llama a `gcodeHostService.requestControllerSessionReset()` | `consumeControllerSessionReset()` descarta el estado del host; un trabajo en curso se aborta con un mensaje |
| **Restart / Recover del usuario** (pantalla de estado del firmware, alerta crítica) | `gcodeHostService.resetAll()` | Espera hasta 500 ms a que el tick del host esté inactivo, descarta todas las colas, limpia los indicadores de desbordamiento, **reabre la entrada** y limpia la alerta crítica. Si se rechaza (timeout), el reinicio suave enviado a continuación activa igualmente la ruta de reinicio de sesión |

Las purgas llamadas desde otras tareas (`resetAll()`, `purgeByOrigin()`, `purgeByRequestId()`) se ejecutan bajo la misma exclusión que el tick del host (`_emergency_stopping` + espera a la inactividad). Detalle: [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) ("Purges from another task") y [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) §3 "Low-memory admission guard".

---

## Mapa de archivos fuente

```
main/modules/gcode_host/
├── esp3d_gcode_host_service.h/.cpp   ← ESP3DGCodeHostService, dual queues, state machine
├── esp3d_gcode_host_types.h          ← Enums: stream type, stream state, host state, errors
├── esp3d_x_stream.h/.cpp             ← ESP3DXStream, transport orchestrator

main/target/cnc/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← CNC flow gates (ok credit + planner + RX window)

main/target/none/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← Permissive stubs (TARGET_FW_NONE)

main/target/cnc/fluidnc/
└── esp3d_gcode_handler_service.h/.cpp ← FluidNC protocol handler

main/target/cnc/grbl/
└── esp3d_gcode_handler_service.h/.cpp ← GRBL 1.1 protocol handler

main/target/cnc/grblhal/
└── esp3d_gcode_handler_service.h/.cpp ← grblHAL protocol handler

main/target/3dprinter/modules/gcode_host/
└── esp3d_gcode_host_flow.cpp         ← 3D printer flow (ok credit + RX window)

main/target/3dprinter/marlin/
└── esp3d_gcode_handler_service.h/.cpp ← Marlin protocol handler (groundwork)

main/target/none/
└── esp3d_gcode_handler_service.h/.cpp ← Null stub handler (inline methods; the .cpp only defines the global instance)

main/core/esp3d_client.cpp            ← Low-memory admission guard, lost-line / overflow flags
```

## Documentación de los componentes principales

| Documento | Tema |
|----------|-------|
| `docs/architecture/gcode_host_architecture.md` | División entre el flujo del núcleo y el del dominio, conexión con CMake, alcance de las pruebas |
| `docs/architecture/gcode_host_streaming_flow.md` | Detalle de la máquina de estados, semántica de pausa/reanudación/abortado, puertas de flujo |
| `docs/architecture/esp3d_message_priority_system.md` | Encaminamiento de mensajes normales frente a mensajes de alta prioridad |
| `docs/architecture/connection_management.md` | Ciclo de vida del transporte, estado de la conexión |
| `docs/features/feature_resource_matrix.md` | Compatibilidad de funciones, modelo de uso de WiFi/CNC |
| `docs/guides/esp32_memory_constraints.md` | Heap, fragmentación, reglas de asignación para los nodos de flujo |
| `docs/guides/esp3d_log_guide.md` | Macros `esp3d_log`, instrumentación del flujo |
| `docs/ongoing_reflection/input_overflow_postmortem.md` | Casos de desbordamiento de entrada A / B, S7 (anillo UART), S21 (pérdida de TX), estado de las pruebas |

## Módulos relacionados

- [none_target](none_target.md)


## Documentos de diseño (repositorio)

- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md)
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)
