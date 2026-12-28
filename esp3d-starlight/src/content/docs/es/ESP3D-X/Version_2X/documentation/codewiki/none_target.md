---
title: "None Target — stub de firmware CNC nulo"
---

# None Target — stub de firmware CNC nulo

El módulo `none_target` es el **objetivo de firmware nulo** para la capa de [Integración de firmware CNC](CNC_Firmware_Integration.md). Proporciona implementaciones stub no-op seguras para la compilación de cada interfaz que requieren el [servicio host de GCode](gcode_host.md) y su capa de control de flujo, lo que permite que el firmware se compile y se ejecute sin ningún backend de firmware CNC activo (sin FluidNC, Grbl ni GrblHAL).

**Lea esto primero:**

- [`gcode_host.md`](gcode_host.md) — planificador central; cómo la tarea host llama a los hooks del handler y del flujo
- [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) — la implementación real del control de flujo que este módulo sustituye en el tiempo de enlace
- [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — tabla de capas; selección del objetivo en CMake; por qué la separación es en tiempo de enlace y no en tiempo de ejecución

---

## Qué hace este módulo

`none_target` satisface las dos interfaces de tiempo de enlace que todo firmware debe proporcionar:

1. **`ESP3DGCodeHandlerService`** — el singleton del handler al que la tarea host llama para la clasificación de comandos, la detección de ACK, las cadenas de inicio y el ciclo de vida de la sesión de firmware.
2. **Las funciones `gcodeHostFlow*`** — los hooks de compuerta de flujo que la tarea host llama en cada evento de envío, ACK, NACK y reinicio.

Todas las implementaciones son no-op puras o devuelven constantes seguras. No se abre ningún transporte, no se envía ningún GCode y no se analiza ninguna respuesta del firmware.

---

## Ubicación en la arquitectura

```mermaid
graph TD
    subgraph "Selección en tiempo de compilación - CMake"
        CNC["target/cnc/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(flujo real: crédito ok + compuertas planner/RX)"]
        NONE["<b>target/none/modules/gcode_host/</b><br/><b>esp3d_gcode_host_flow.cpp</b><br/>(stubs permisivos ← este módulo)"]
        FUTURE["target/3dprinter/modules/gcode_host/<br/>esp3d_gcode_host_flow.cpp<br/>(stub - Marlin futuro ⬜)"]
    end

    subgraph "Selección del handler - CMake"
        H_CNC["target/cnc/{fluidnc|grbl|grblhal}/<br/>esp3d_gcode_handler_service.h/.cpp"]
        H_NONE["<b>target/none/</b><br/><b>esp3d_gcode_handler_service.h</b><br/>(stub inline ← este módulo)"]
    end

    subgraph "Host de GCode principal (compartido)"
        HOST["ESP3DGCodeHostService<br/>main/modules/gcode_host/"]
    end

    HOST -- "gcodeHostFlow*()" --> NONE
    HOST -- "esp3dGcodeHandler.*" --> H_NONE
```

CMake enlaza **exactamente una** implementación de flujo y **exactamente un** handler por compilación:

```
TARGET_FW_NONE  →  target/none/modules/gcode_host/   (flow stubs)
                   target/none/                        (handler stub)

TARGET_FW_GRBL / GRBLHAL / FLUIDNC
                →  target/cnc/modules/gcode_host/     (real flow)
                   target/cnc/{grbl|grblhal|fluidnc}/  (real handler)
```

---

## Archivos fuente

```
main/target/none/
├── esp3d_gcode_handler_service.h          ← stub handler class + enums (header-only)
└── modules/gcode_host/
    └── esp3d_gcode_host_flow.cpp          ← no-op flow-control functions
```

---

## `esp3d_gcode_handler_service.h` — Stub de handler

### Enums

Ambas enumeraciones se declaran aquí y también deben existir en la cabecera de cada handler real para que los puntos de llamada se compilen de forma idéntica, independientemente del destino seleccionado.

#### `FW_GCodeCommand`

```cpp
enum class FW_GCodeCommand : uint8_t {
  reset_stream_numbering = 0,
};
```

Identifica los comandos inyectados a nivel de firmware. `getFwCommandString()` devuelve `""` para todos los valores del objetivo none.

#### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
  unknown  = -1,
  normal   =  0,
  realtime =  1
};
```

Clasifica una línea de GCode como en cola o en tiempo real. El objetivo none trata todos los comandos como `unknown` y nunca enruta tráfico en tiempo real.

---

### `ESP3DGCodeHandlerService`

Una clase `final` sin estado miembro. Todos los métodos están definidos inline en la cabecera. Se declara una instancia global en el ámbito del archivo:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

#### Métodos del ciclo de vida

| Método | Retorno | Comportamiento |
|---|---|---|
| `begin()` | `true` | Siempre informa de éxito; no hay inicialización real. |
| `handle()` | — | No-op; la tarea host lo llama periódicamente. |
| `end()` | — | No-op; se llama al apagar. |
| `started()` | `false` | Indica que no hay ninguna sesión de firmware activa. La tarea host lo usa para omitir el bucle de transmisión activa. |

#### Clasificación de comandos

| Método | Retorno | Comportamiento |
|---|---|---|
| `getType(const char *)` | `ESP3DDataType::unknown` | Sin análisis; todas las líneas son opacas. |
| `isRealTimeCommand(const char *)` *(estático)* | `false` | No se reconoce ningún comando en tiempo real. |
| `hasMultiLineReport(const char *)` | `false` | No se esperan respuestas multilínea. |
| `processCommand(const char *)` | `false` | El comando se descarta silenciosamente. |

#### Consultas de ACK / control de flujo

Las llaman la tarea host y la capa de control de flujo. Los valores del objetivo none se eligen para que el host nunca se bloquee esperando eventos que no van a llegar.

| Método | Retorno | Por qué este valor |
|---|---|---|
| `isAckNeeded()` | `false` | No hay ningún ACK pendiente → el host nunca entra en `wait_for_ack`. |
| `hasAck(const char *)` | `true` | Toda línea recibida se trata como un ACK implícito; ningún crédito queda retenido indefinidamente. |
| `getLineResend()` | `0` | Nunca se solicita el reenvío de ninguna línea. |
| `getStreamMaxInFlight() const` | `1` | Ventana conservadora; mantiene trivialmente correcto el bucle de flujo del host si se llegara a llamar. |
| `canAcceptStreamLine(size_t) const` | `true` | Siempre listo; sin contrapresión del transporte. |

#### Comunicación

| Método | Retorno | Comportamiento |
|---|---|---|
| `sendGcode(const char *, ...)` | `false` | El GCode se descarta silenciosamente; no hay ningún transporte asociado. |
| `forwardToScreen(const char *)` | `false` | No hay nada que reenviar; no llegan respuestas del firmware. |
| `getLastError()` | `""` | No se rastrea ningún estado de error. |

#### Inicio y diagnóstico

| Método | Retorno | Comportamiento |
|---|---|---|
| `getInitCommand()` | `""` | Sin cadena de inicialización específica de firmware. |
| `sendStartupCommands()` | `false` | No se envía ningún comando. |
| `resetStartupCommandsSent()` | — | No-op. |
| `sendPingCommand()` | `false` | No se envía ningún keepalive. |
| `updateReportingInterval(uint32_t)` | `false` | No hay ningún informe configurado. |
| `getFwCommandString(FW_GCodeCommand)` | `""` | No hay cadenas de comandos de firmware definidas. |

---

## `esp3d_gcode_host_flow.cpp` — stubs de control de flujo

Proporciona las implementaciones no-op de las funciones hook de compuerta de flujo declaradas en `esp3d_gcode_host_flow.h`. El módulo [cnc_gcode_host_flow](cnc_gcode_host_flow.md) proporciona las implementaciones reales para compilaciones CNC; el objetivo none las sustituye en el tiempo de enlace.

### Funciones

| Función | Retorno | Comportamiento frente a la implementación real |
|---|---|---|
| `gcodeHostFlowReset()` | — | No-op. Real: pone `pending_ok` a cero de forma atómica, vacía el anillo de elementos en vuelo y reinicia `inflight_bytes`. |
| `gcodeHostFlowCanSendLine(size_t line_len)` | `true` | Permite siempre el envío; ignora `line_len`. Real: comprueba cuatro compuertas concurrentes (crédito ok, bloques del planner, ventana RX, instantánea de bytes RX). |
| `gcodeHostFlowOnLineSent(const char *cmd)` | — | No-op; se descarta `cmd`. Real: incrementa `pending_ok` e introduce la longitud en bytes en el anillo de elementos en vuelo cuando `hasAck(cmd)` es verdadero. |
| `gcodeHostFlowOnAck()` | — | No-op. Real: decrementa `pending_ok`, extrae la entrada más antigua del anillo y reduce `inflight_bytes`. |
| `gcodeHostFlowOnNack()` | — | No-op. Real: la misma contabilidad que `OnAck`; `error:N` libera un crédito. |
| `gcodeHostFlowOnError()` | — | No-op. Real: llama a `gcodeHostFlowReset()`. |
| `gcodeHostFlowAtInFlightCap()` | `false` | Informa de que la ventana siempre está abierta. Real: devuelve `true` cuando `pending_ok >= getStreamMaxInFlight()`. |
| `gcodeHostFlowPendingOk()` | `0` | No se rastrea ninguna línea en vuelo. Real: devuelve `s_pending_ok` bajo mutex; el host lo usa para decidir si entrar en `wait_for_ack`. |

> **Nota:** `gcodeHostFlowReset()` está presente en este stub del objetivo none. La función también se llama en el [cnc_gcode_host_flow](cnc_gcode_host_flow.md) real, pero allí se lista como un reinicio interno desencadenado por `gcodeHostFlowOnError()` — tanto el stub none como la implementación real comparten la misma declaración pública en `esp3d_gcode_host_flow.h`.

---

## Valores predeterminados conservadores — justificación

Los valores de retorno del stub se eligen para mantener la [tarea host de GCode](gcode_host.md) en un estado de reposo seguro, independientemente de las veces que se ejecute:

| Valor del stub | Efecto |
|---|---|
| `started()` → `false` | El host omite por completo el bucle de transmisión activa. |
| `gcodeHostFlowCanSendLine()` → `true` | No hay deadlock si el host sí itera; no se guarda ninguna línea pendiente y no hay livelock. |
| `gcodeHostFlowAtInFlightCap()` → `false` | El host nunca entra en `wait_for_ack` tras un envío no-op. |
| `hasAck()` → `true`, `gcodeHostFlowPendingOk()` → `0` | Ninguna línea se reintenta ni se retiene esperando un ACK que no va a llegar. |
| `isAckNeeded()` → `false` | Guarda redundante coherente a nivel del host. |
| `getStreamMaxInFlight()` → `1` | Satisface trivialmente cualquier comprobación `pending_ok < max_in_flight`. |

---

## Huella de memoria

Todos los métodos de `ESP3DGCodeHandlerService` son `inline` en la cabecera; no se genera ninguna unidad de traducción para la clase en sí. `esp3d_gcode_host_flow.cpp` se compila en ocho funciones triviales, varias de las cuales se reducen a una única instrucción `ret`.

Sin asignación dinámica, sin objetos de FreeRTOS, sin mutex, sin estado estático. El objetivo none añade un tamaño de código despreciable a la imagen del firmware.

---

## Véase también

| Documento | Relación |
|---|---|
| [`gcode_host.md`](gcode_host.md) | Módulo gcode_host completo: planificador, colas duales, máquina de estados, cómo se llaman los hooks de flujo |
| [`cnc_gcode_host_flow.md`](cnc_gcode_host_flow.md) | Implementación real del flujo — se enlaza en lugar de este archivo para los objetivos CNC; describe las cuatro compuertas y el anillo de elementos en vuelo |
| [`gcode_host_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Tabla de capas, selección en CMake, reglas de rendimiento, futura ruta de impresora 3D |
| [`CNC_Firmware_Integration.md`](CNC_Firmware_Integration.md) | Descripción general del módulo principal |
| [`cnc_fluidnc.md`](cnc_fluidnc.md) | Handler de FluidNC — `processStatus()`, `hasAck()`, caché de búfer |
| [`cnc_grblhal.md`](cnc_grblhal.md) | Handler de GrblHAL |
| [`cnc_grbl.md`](cnc_grbl.md) | Handler de GRBL |
