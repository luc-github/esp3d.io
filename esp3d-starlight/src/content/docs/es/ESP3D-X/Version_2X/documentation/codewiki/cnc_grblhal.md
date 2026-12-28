---
title: "Módulo cnc_grblhal"
---

# Módulo cnc_grblhal

## Introducción

El módulo `cnc_grblhal` es la implementación específica de grblHAL de la capa de integración del firmware CNC. Ofrece una comunicación bidireccional completa con un controlador [grblHAL](https://github.com/grblHAL): analiza sus informes de estado y sus respuestas entre corchetes, gestiona la secuencia de arranque en varias fases, implementa la máquina de estados de control de acceso basada en tokens MPG y actualiza el sistema de valores observables para que la interfaz web reaccione en tiempo real.

Este es uno de los tres destinos de firmware CNC del proyecto (`cnc_grbl`, `cnc_fluidnc` y **`cnc_grblhal`**). Los tres comparten la misma interfaz abstracta declarada en el stub `none_target` y son consumidos de forma idéntica por el motor de streaming del [host GCode](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) y por las pantallas de la interfaz web de `grblhal_module`.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "Capa de transporte"
        SERIAL[Serie / USB-Serie]
        BT[Bluetooth SPP / BLE]
        TCP[Cliente de socket]
        WS[Cliente WebSocket]
    end

    subgraph "Plataforma principal"
        CMD[ESP3DCommands\ndispatch / canSendData]
        VALUES[ESP3DValues\nestado observable]
        SETTINGS[ESP3DSettings\nconfiguración NVS]
        GCODE_HOST[Servicio de host GCode\nmotor de streaming]
    end

    subgraph "Módulo cnc_grblhal"
        HANDLER[ESP3DGCodeHandlerService\nesp3dGcodeHandler]
        MPG[Máquina de estados de MPG\nDISCONNECTED → UNKNOWN\n→ PASSIVE → ACTIVE]
        STARTUP[Secuencia de inicio\nFases 0-9]
        PARSER[Analizador de protocolo\nprocessStatus / processCommand\ngetType]
        HOMING[Consultas de homing\n$22 / $44-$49]
        HISTORY[Historial de mensajes\ndeq protegida con mutex pthread]
    end

    subgraph "Pantallas de la interfaz de grblHAL"
        STATUS_SCR[Pantalla de estado]
        JOG_SCR[Pantalla de desplazamiento manual]
        FILES_SCR[Pantalla de archivos]
        PROBE_SCR[Pantalla de sondeo]
        TOOL_SCR[Pantalla de cambio de herramienta]
        FW_STATUS[Pantalla de estado del firmware]
    end

    SERIAL & BT & TCP & WS -->|bytes sin procesar| CMD
    CMD -->|datos entrantes| HANDLER
    HANDLER -->|datos clasificados| PARSER
    PARSER -->|set_value| VALUES
    VALUES -->|suscripciones| STATUS_SCR & JOG_SCR & FILES_SCR & PROBE_SCR & TOOL_SCR & FW_STATUS
    HANDLER -->|despacho de mensajes| CMD
    CMD -->|datos salientes| SERIAL & BT & TCP & WS
    SETTINGS -->|intervalo de sondeo\nbandera de MPG activada| HANDLER
    GCODE_HOST -->|llamadas a sendGcode| HANDLER
    HANDLER -->|métricas de control de flujo| GCODE_HOST
    HANDLER --> MPG
    HANDLER --> STARTUP
    HANDLER --> HOMING
    HANDLER --> HISTORY
```

---

## Estructura del módulo

```
main/target/cnc/grblhal/
├── esp3d_gcode_handler_service.h   — class definition, enums, realtime command constants
└── esp3d_gcode_handler_service.cpp — full implementation
```

El módulo expone un único singleton global:

```cpp
extern ESP3DGCodeHandlerService esp3dGcodeHandler;
```

---

## Conceptos clave

### 1. Protocolo grblHAL

grblHAL amplía el clásico protocolo de texto GRBL con tokens de respuesta adicionales, bytes de comandos en tiempo real y bloques de información entre corchetes.

#### Informes de estado

Se emiten como `<State|field1:val1|field2:val2|...>` — se activan con `?` (consulta) o automáticamente cuando el informe automático (`$481`) está habilitado.

| Campo | Ejemplo | Descripción |
|-------|---------|-------------|
| State | `<Idle` | Estado de la máquina: Idle, Run, Hold, Jog, Alarm, … |
| `MPos:` | `MPos:0.000,0.000,0.000` | Posición de la máquina (hasta 6 ejes) |
| `WPos:` | `WPos:0.000,0.000,0.000` | Posición de trabajo (hasta 6 ejes) |
| `WCO:` | `WCO:0.000,0.000,0.000` | Desplazamiento de coordenadas de trabajo |
| `FS:` | `FS:500,0` | Avance y velocidad del husillo |
| `Ov:` | `Ov:100,100,100` | Anulaciones de avance / rápido / husillo (%) |
| `Pn:` | `Pn:XY` | Pines de entrada activos |
| `A:` | `A:FM` | Estados de accesorios |
| `Bf:` | `Bf:35,1024` | Búfer: bloques libres del planificador, bytes RX libres |
| `SD:` | `SD:50.5,file.nc` | Progreso del trabajo en SD y nombre del archivo |
| `Ln:` | `Ln:1500` | Número de línea en ejecución actual |
| `H:` | `H:1,7` | Estado de homing y máscara de bits de ejes |
| `TLR:` | `TLR:0` | Indicador de referencia de longitud de herramienta establecida |
| `MPG:` | `MPG:1` | Estado del token MPG (específico de grblHAL) |
| `AR:` | `AR:200` | Intervalo de informe automático en ms |

#### Respuestas entre corchetes

| Patrón | Descripción |
|---------|-------------|
| `[VER:...]` | Versión del firmware de `$I` |
| `[OPT:flags,blocks,bytes]` | Opciones de compilación y tamaños de búfer de `$I` |
| `[AXS:N:names]` | Número de ejes y cadena de nombres de `$I` |
| `[BOARD:...]` | Nombre de la placa de `$I` |
| `[NEWOPT:...]` | Opciones extendidas — se analizan las etiquetas `MPG` y `SD` |
| `[GC:...]` | Estado del analizador de `$G` |
| `[PRB:...]` | Resultado de la sonda |
| `[FILE:...]` | Entrada de archivo SD del listado plano de `$F` |
| `[MSG:ERR:...]` | Mensaje de error del firmware |
| `[MSG:INFO:...]` | Mensaje informativo del firmware |
| `[MSG:Pgm End]` | Notificación de fin de programa |
| `[MSG:Homed...]` | Notificación de homing completado |

#### Códigos de error y de alarma

grblHAL utiliza códigos numéricos: `error:N` (códigos 1–88, 253) y `ALARM:N` (códigos 1–21). El módulo mantiene tablas de búsqueda internas (`grblhal_error_text` / `grblhal_alarm_text`) y formatea tanto un estado compacto (p. ej., `"ERROR:3"`) como una descripción legible para la interfaz.

---

### 2. Constantes de comandos en tiempo real

Todos los comandos en tiempo real de un solo byte se definen como constantes de cadena en la cabecera. Omiten el control de flujo y nunca necesitan un salto de línea ni una confirmación `ok`.

#### Comandos en tiempo real estándar de GRBL

| Constante | Byte | Propósito |
|----------|------|---------|
| `GRBL_RT_STATUS_REPORT` | `0x3F` (`?`) | Consultar el informe de estado |
| `GRBL_RT_FEED_HOLD` | `0x21` (`!`) | Parada de avance |
| `GRBL_RT_CYCLE_START` | `0x7E` (`~`) | Inicio de ciclo / reanudar |
| `GRBL_RT_SOFT_RESET` | `0x18` | Reinicio suave Ctrl-X |
| `GRBL_RT_SAFETY_DOOR_TOGGLE` | `0x83` | Alternancia de la puerta de seguridad |
| `GRBL_RT_JOG_CANCEL` | `0x85` | Cancelación de jog |
| `GRBL_RT_FEED_100_PERCENT`…`GRBL_RT_SPINDLE_STOP` | `0x90`–`0x9E` | Anulaciones de avance / husillo |
| `GRBL_RT_COOLANT_FLOOD_TOGGLE` | `0xA0` | Alternancia del refrigerante abundante |
| `GRBL_RT_COOLANT_MIST_TOGGLE` | `0xA1` | Alternancia del refrigerante en niebla |

#### Comandos en tiempo real específicos de grblHAL

| Constante | Byte | Propósito |
|----------|------|---------|
| `GRBLHAL_RT_STATUS_REPORT_ALL` | `0x87` | Informe de estado completo que incluye `\|MPG:` y `\|AR:` |
| `GRBLHAL_RT_MPG_MODE_TOGGLE` | `0x8B` | Alternancia del token MPG (**alternancia — no una consulta**) |
| `GRBLHAL_RT_AUTO_REPORTING_TOGGLE` | `0x8C` | Alternancia del informe automático (**alternancia — no una consulta**) |
| `GRBLHAL_RT_TOOL_ACK` | `0xA3` | Confirmar el cambio de herramienta (flujo M6) — enviado automáticamente por `processStatus()` en cada entrada en el estado Tool, solo cuando el mando puede enviar (MPG ACTIVE o MPG deshabilitado) |

> ⚠️ **Semántica de alternancia**: `0x8B` y `0x8C` son alternancias, no comandos de ajuste/borrado. El módulo lee el estado actual mediante `0x87` antes de enviar cualquiera de ellos, para evitar invertir accidentalmente el estado configurado del controlador.

---

### 3. Máquina de estados de MPG

grblHAL admite el modo MPG (Manual Pulse Generator, generador manual de pulsos), en el que varios emisores comparten el bus serie. Solo el emisor que posee el **token** (`|MPG:1`) puede enviar comandos normales (no en tiempo real). El módulo implementa una máquina de cuatro estados para negociar y mantener el token.

#### Estados

| Estado | Valor de `server_status` | Significado |
|-------|-----------------------|---------|
| `DISCONNECTED` | `"?"` | Sin conexión de transporte |
| `UNKNOWN` | `"T"` | Transporte conectado; el estado del token MPG aún no se ha determinado |
| `PASSIVE` | `"R"` | El token lo posee otro emisor; adquisición en curso |
| `ACTIVE` | `"C"` | El token lo posee este mando; control total |

> Para transportes que no son MPG (Socket Client, WebSocket, BT BLE), la adquisición del token se suprime: el mando se trata como el único emisor y entra directamente en `ACTIVE`.

#### Transiciones de estado

```mermaid
stateDiagram-v2
    [*] --> DISCONNECTED

    DISCONNECTED --> UNKNOWN : La capa de transporte se conecta\n(resetStartupCommandsSent)

    UNKNOWN --> PASSIVE : Se recibió MPG:1 (otro emisor tiene el token)\no se recibió MPG:0 (hay modo MPG)
    UNKNOWN --> ACTIVE : Ningún campo MPG durante UNKNOWN\n(sin modo MPG / único emisor)
    UNKNOWN --> DISCONNECTED : Tiempo de espera de 2000ms sin respuesta

    PASSIVE --> ACTIVE : Se recibió MPG:1 tras enviar 0x8B\n(token adquirido)
    PASSIVE --> UNKNOWN : watchdog sin respuesta\nmáx(300ms, 3x intervalo de informe)

    ACTIVE --> PASSIVE : Se recibió MPG:0\n(token perdido)
    ACTIVE --> UNKNOWN : watchdog sin respuesta\nmáx(300ms, 3x intervalo de informe)
```

#### Adquisición de tokens (estado PASSIVE)

Mientras está en `PASSIVE`, `_tickMpgStateMachine()` envía `0x8B` cada **300 ms** hasta que se observa `|MPG:1` en un informe de estado entrante. El watchdog vuelve a `UNKNOWN` si no se recibe respuesta durante `max(300 ms, 3 × reporting interval)` (a14: un valor fijo de 300 ms se disparaba entre dos informes `<…>` cuando el intervalo de informes era de 500 ms o más, y reejecutaba en bucle la secuencia de inicio, reenviando `$I` en cada ciclo; `esp3d_polling_interval_ms` se mantiene actualizado mediante `updateReportingInterval()`). Cada línea recibida cuenta como respuesta: `processCommand()` actualiza `_mpg_last_response` para cualquier línea, no solo para los informes `<…>` (2026-12-02: los informes encolados detrás de la respuesta `$I` de unas 20 líneas hacían que el watchdog se disparara en cada conexión, reejecutando en bucle la secuencia de inicio — estado bloqueado en "connecting"). En `ACTIVE`, cuando no se ha recibido ninguna línea durante la mitad del retardo del watchdog, `_tickMpgStateMachine()` envía un `?` de keep-alive (`sendPingCommand()`, limitado por `_mpg_ping_ts`), de modo que el watchdog solo se dispara si el controlador tampoco responde a una consulta directa — necesario cuando el informe automático está desactivado (`$481=0`) o durante el homing.

```mermaid
sequenceDiagram
    participant Pendant
    participant grblHAL

    Pendant->>grblHAL: 0x87 (informe completo de estado)
    grblHAL-->>Pendant: <Idle|MPos:...|MPG:0>
    Note over Pendant: Entrada en PASSIVE, temporizador de adquisición restablecido

    loop cada 300ms hasta MPG:1
        Pendant->>grblHAL: 0x8B (alternar el token MPG)
        grblHAL-->>Pendant: <Idle|MPos:...|MPG:1>
        Note over Pendant: Entrada en ACTIVE
    end
```

#### Compuerta de comandos normales

Todos los comandos normales (no en tiempo real) pasan por `canSendNormalCommand()`:

```cpp
bool canSendNormalCommand() const {
    if (!_mpg_enabled) { return true; }      // MPG disabled → always allow
    return _mpg_state == MpgState::ACTIVE;   // MPG enabled → token required
}
```

Los comandos de seguridad (`?`, `0x18`, `!`, `~`, `0x85`) siempre omiten la compuerta, independientemente del estado de MPG.

**Notificación de estado de MPG:** mientras esté en `ACTIVE` con el token retenido (último `|MPG:` = `1`), `_tickMpgStateMachine()` envía `0x87` cada `GRBLHAL_MPG_NOTIFY_INTERVAL_MS` (5 s), excepto durante el homing. grblHAL difunde los informes de estado a todas las conexiones, por lo que los clientes del flujo principal (ESP3D, WebUI), que no pueden consultar mientras `MPG:1`, ven `|MPG:1`. Consulte `docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md` §4.5.

**Toma ante la entrada del usuario:** el manejador es un suscriptor no UI del gestor de actividad (`_onActivityEvent()`, registrado en `begin()`). Una entrada del usuario (no un cambio de estado de conexión) establece `_user_activity`; `_tickMpgStateMachine()` recupera entonces un token cedido (`takeMpgToken()`), o reinicia el retardo de liberación por inactividad mientras el token está retenido. `releaseMpgToken()` descarta una entrada pendiente (la propia pulsación del botón de cesión). Mientras el token no esté retenido, el texto de estado es "Read-only, stop OK" (etiqueta 96): los comandos en tiempo real siguen funcionando.

---

### 4. Secuencia de inicio en varias fases

En cada nueva conexión de transporte, el manejador ejecuta un inicio por fases para identificar el controlador, configurar el informe automático y consultar los ajustes de homing. La secuencia es tolerante tanto con los transportes serie (sin mensaje de bienvenida al abrir el puerto) como con TCP/BT (mensaje de bienvenida al conectar).

```mermaid
flowchart TD
    START([Nueva conexión de transporte]) --> P0

    P0{Fase 0\nDetectar tipo de transporte}
    P0 -->|Serie/USB-serie/USB CDC| P0S[Establecer estado C\nEnviar 0x87 → Fase 7]
    P0 -->|TCP/BT + MPG OFF| P0N[Enviar 0x87 → Fase 7]
    P0 -->|TCP/BT + MPG ON| P0M[Entrar en UNKNOWN\nEscucha de 400ms → Fase 1]

    P0M --> P1{Fase 1\n¿Han transcurrido 400ms?}
    P1 -->|Estado establecido en PASSIVE/ACTIVE| P8
    P1 -->|Aún UNKNOWN| P1S[Enviar 0x87 → Fase 2]

    P1S --> P2{Fase 2\nEsperar estabilización del estado MPG}
    P2 -->|Estabilizado| P8

    P7{Fase 7\nEsperar el campo AR\no tiempo de espera de 500ms}
    P0S & P0N --> P7
    P7 --> P3

    P8{Fase 8 - MPG ON\nEsperar el estado ACTIVE}
    P8 -->|Aún no ACTIVE| P8
    P8 -->|ACTIVE, AR desconocido| P7
    P8 -->|ACTIVE, AR conocido| P3

    P3[Fase 3\nEnviar $I] --> P4{Fase 4\nEsperar la respuesta AXS:}
    P4 --> P5{Fase 5\n¿Número de ejes ≤ 3?}
    P5 -->|Sí - omitir $376| P9
    P5 -->|No - enviar $376| P6{Fase 6\nEsperar la respuesta $376}
    P6 --> P9
    P9[Fase 9\nEnviar $G + $13\nMarcar inicio completado\nupdateReportingInterval]
    P9 --> DONE([Inicio completado])
```

#### Resumen de las fases

| Fase | Acción | Señal de finalización |
|-------|--------|-------------------|
| 0 | Detectar el transporte; enviar `0x87` o entrar en la ventana de escucha de MPG | Inmediata |
| 1 | (MPG) Esperar la ventana de escucha de 400 ms | `_mpg_state_ts` transcurrido |
| 2 | (MPG) Esperar a que el estado de MPG se estabilice tras `0x87` | `_mpg_state != UNKNOWN` |
| 7 | Esperar el campo `\|AR:` en el informe de estado completo | `_ar_status_known` o tiempo de espera de 500 ms |
| 8 | (MPG) Esperar el estado `ACTIVE` antes de las consultas con token | `_mpg_state == ACTIVE` |
| 3 | Enviar `$I` | Inmediata |
| 4 | Esperar la respuesta `[AXS:]` | `_fw_info_received` |
| 5 | Enviar `$376` (modo de eje) si hay más de 3 ejes; si no, omitirlo | Inmediata |
| 6 | Esperar la respuesta de `$376` | `_axis_mode_received` |
| 9 | Enviar `$G` y `$13` (unidad de informe); marcar el inicio como completado; configurar `$481` | Inmediata |

**Cambios en a14:**

- `handle()` aplica primero un reinicio pendiente de la sesión del controlador (`gcodeHostService.consumeControllerSessionReset()`) antes de encolar cualquier comando de inicio del tick, de modo que la purga nunca descarta la secuencia repetida. El mensaje de bienvenida (nueva sesión del controlador: el controlador ha descartado su búfer) llama a `gcodeHostService.requestControllerSessionReset()` antes de la repetición del inicio; consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Líneas perdidas, desbordamiento de entrada y reinicios".
- El transporte de dispositivo USB CDC (`usb_cdc_device`) se trata como serie / serie USB: grblHAL ya se está ejecutando, no hay bienvenida al abrir el puerto.
- `$13` (respuesta a `$13=` → `report_unit`, `0` mm / `1` inch) indica la unidad de las posiciones en los informes de estado, con independencia de G20/G21. El G-code saliente no se analiza: la interfaz web vuelve a enviar `$G` después de sus propios comandos modales y cuando se abre la pantalla de jog.

---

### 5. Configuración de los informes automáticos

grblHAL puede emitir informes de estado automáticamente a un intervalo fijo (`$481`, en ms) sin necesidad de sondeos `?` explícitos. El módulo lee y escribe este ajuste mediante `updateReportingInterval()`.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: Fase 7: enviar 0x87 para conocer el estado de AR
    Handler->>grblHAL: 0x87
    grblHAL-->>Handler: <Idle|...|AR:200>
    Note over Handler: _auto_reporting_active = true

    Note over Handler: Fase 9 completada - configurar los informes
    Handler->>grblHAL: $481=200
    Note over Handler: AR ya activo → omitir la conmutación 0x8C

    alt AR estaba DESACTIVADO
        Handler->>grblHAL: 0x8C (habilitar conmutación)
        Note over Handler: _auto_reporting_active = true
    end
```

> Si el ajuste NVS del intervalo de sondeo es `0`, el módulo no toca `$481` ni `0x8C`: la configuración NVS del propio controlador es la que manda.

Cuando `|Bf:` falta en los informes, el módulo envía `$10=2` una sola vez (antes era `$10=3`; un disparo único, se vuelve a permitir tras un reinicio del controlador): WPos más el búfer. Los valores informados se redondean a 3 decimales, por lo que el WPos calculado como MPos − WCO puede desviarse en 0.001 (por ejemplo, justo después de `G92 X0`); la posición de trabajo se informa de forma exacta y MPos se calcula (WPos + WCO). El valor que realmente se envía es `$10=4098` = 2 + bit 12 (4096, "informar durante el homing").

Informe durante el homing: la secuencia de consulta de homing termina con una consulta `$10`; si la respuesta tiene el bit 12 (`GRBLHAL_REPORT_WHEN_HOMING_BIT`) a 0, el módulo escribe `$10=V|4096` (conservando los demás bits). Sin él, grblHAL envía un informe forzado al entrar en `Home` y después no responde ni a `?` ni con informes automáticos hasta que finaliza el ciclo. El ajuste de tiempo de espera del homing (`esp3d_homing_timeout`) sigue siendo necesario: `$H` solo se confirma al final del ciclo, y es la solución alternativa si se rechaza la escritura de `$10`.

---

### 6. Canal de comandos (`sendGcode`)

`sendGcode()` es el único punto de entrada para todos los datos salientes. Aplica el control de paso de tokens MPG, construye un `ESP3DMessage` y lo envía a través de `ESP3DCommands`.

```mermaid
flowchart LR
    CALLER([Invocador]) --> SG[sendGcode]

    SG -->|cmdType en tiempo real| BYPASS[Omitir la comprobación MPG]
    SG -->|cmdType normal| GATE{canSendNormalCommand?}
    GATE -->|No| BLOCK([Bloqueado - devolver false])
    GATE -->|Sí| BYPASS

    BYPASS --> NEWLINE{¿Necesita salto de línea?}
    NEWLINE -->|Sí - usar el búfer de pila| BUF[Copiar al búfer de pila\nde 256 bytes + salto de línea]
    NEWLINE -->|No| DIRECT[Usar los datos directamente]

    BUF & DIRECT --> MSG[Crear ESP3DMessage\ndefinir priority, request_id]
    MSG --> DISPATCH[esp3dCommands.dispatch]
    DISPATCH --> TRANSPORT([Transporte activo])
```

**Restricción del búfer**: El búfer de la pila está fijado en 256 bytes (`kSendBufferSize`). Se rechazan los comandos que superan los 254 bytes de carga útil, un límite muy superior a cualquier longitud realista de un comando de mando CNC.

---

### 7. Clasificación de los datos entrantes (`getType`)

Cada línea recibida de grblHAL se clasifica antes de encaminarla:

```mermaid
flowchart TD
    DATA([Línea entrante]) --> EMPTY{¿Vacía / solo espacios?}
    EMPTY -->|Sí| T_EMPTY[empty_line]
    EMPTY -->|No| STATUS{¿Empieza con < y termina con >?}
    STATUS -->|Sí| T_RESPONSE[response]
    STATUS -->|No| ACK{¿Coincide exactamente con 'ok'?}
    ACK -->|Sí| T_ACK[ack]
    ACK -->|No| COMMENT{"¿Prefijo ;, # o (?"}
    COMMENT -->|Sí| T_COMMENT[comentario]
    COMMENT -->|No| GCODE{¿M/G/T + secuencia de dígitos?}
    GCODE -->|Coincidencia de emergencia| T_EMERGENCY[emergency_command]
    GCODE -->|Normal| T_GCODE[gcode]
    GCODE -->|No| DOLLAR{¿Prefijo $?}
    DOLLAR -->|Sí| T_ESP[esp_command]
    DOLLAR -->|No| RT{¿Es de un solo byte en tiempo real?}
    RT -->|Sí| T_GCODE2[gcode]
    RT -->|No| ERROR{¿Prefijo error: o ALARM?}
    ERROR -->|Sí| T_ERROR[error]
    ERROR -->|No| BRACKETED{¿Token entre corchetes conocido?}
    BRACKETED -->|Sí| T_RESPONSE2[respuesta]
    BRACKETED -->|No| T_UNKNOWN[desconocido]
```

> **Anclaje de `ok`**: La comprobación requiere `ok` en la posición 0 seguido de un espacio en blanco o un carácter nulo. Una coincidencia de subcadena clasificaría incorrectamente como acuses de recibo los nombres de archivo que contengan "ok", corrompiendo los créditos del control de flujo de la transmisión.

---

### 8. Procesamiento de los datos de posición

Los informes de estado pueden llevar `MPos`, `WPos` y `WCO` en cualquier combinación. El módulo deduce el conjunto que falta y envía los tres a `ESP3DValues`.

```mermaid
flowchart TD
    STATUS([Informe de estado]) --> PARSE[Analizar MPos / WPos / WCO\nhasta 6 ejes cada uno]
    PARSE --> LOAD[Cargar el WCO almacenado a partir de los valores\nsi falta el WCO en el informe]
    LOAD --> DERIVE{¿Faltan posiciones?}
    DERIVE -->|Falta WPos| CALC_W[WPos = MPos menos WCO\nlimitado al número mínimo de ejes]
    DERIVE -->|Falta MPos| CALC_M[MPos = WPos más WCO\nlimitado al número mínimo de ejes]
    DERIVE -->|Ambos presentes| SKIP[No se necesita derivación]
    CALC_W & CALC_M & SKIP --> DISPATCH[Enviar a ESP3DValues\nposition_mx/my/mz/ma/mb/mc\nposition_wx/wy/wz/wa/wb/wc\nwco_x/y/z/a/b/c]
    DISPATCH --> AXES[Actualizar axis_count\nProgramar las consultas de homing]
```

Las posiciones y el WCO conservan la precisión de informe del firmware (a14): 3 decimales en mm, 4 en pulgadas (`report_unit` = `1`). `|Pn:` solo se informa mientras un pin está activo; sin él, `pin_states` se borra una vez, por lo que la interfaz descarta los pins obsoletos.

---

### 9. Consultas de homing

Tras el primer informe de estado que revela el número de ejes, el módulo programa una consulta secuencial única de los ajustes de homing:

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL

    Note over Handler: sendHomingQueries(N)\nError de armado:3 ventana de ignoración = N*2

    Handler->>grblHAL: $22
    grblHAL-->>Handler: $22=3 - _homing_enable_flags = 0x03

    loop para el eje 0 hasta N-1
        Handler->>grblHAL: $44+i
        grblHAL-->>Handler: $44+i=<bitmask>
    end

    Note over Handler: _computeHomingValues()\nPublicar homing_cycle_* / homing_single_* en ESP3DValues
```

`_computeHomingValues()` deriva observables por eje:
- **`homing_cycle_X`** = `"1"` si el bit del eje aparece en alguna máscara de bits de `$44–$49` Y el bit 0 de `$22` está activado  
- **`homing_single_X`** = `"1"` si `homing_cycle_X` es verdadero Y el bit 1 de `$22` está activado

---

### 10. Listado de archivos SD (`$F`)

El `$F` / `$F+` de grblHAL produce un **listado plano** terminado por un `ok` simple (sin marcador de fin `[/sd/]` como FluidNC). El módulo activa una marca al despachar e intercepta el `ok` final para enviar un centinela sintético a la pantalla de archivos.

```mermaid
sequenceDiagram
    participant Handler
    participant grblHAL
    participant FilesScreen

    Handler->>grblHAL: $F  (_sd_listing_active = true)
    grblHAL-->>Handler: [FILE:/dir/part.nc SIZE:12345]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: [FILE:/dir/tool.nc SIZE:8765]
    Handler->>FilesScreen: firmware_file_entry = "[FILE:...]"
    grblHAL-->>Handler: ok
    Note over Handler: _sd_listing_active = false
    Handler->>FilesScreen: firmware_file_entry = "[FILE_LIST_END]"
```

Los prefijos del punto de montaje se eliminan al reenviar: `/sd/dir/x` → `dir/x`, `/dir/x` → `dir/x`.

---

### 11. Historial de mensajes

Los mensajes de error y de información de grblHAL se acumulan en un `std::deque<FirmwareMessage>` acotado (máximo 30 entradas). El acceso está protegido por `_message_history_mutex` porque tanto la tarea RX (escritor) como la pantalla de estado del firmware en LVGL (lector) se ejecutan de forma concurrente.

```cpp
struct FirmwareMessage {
    FirmwareMessageType type;    // ERR or INFO
    std::string content;
};
```

`getMessageHistory()` devuelve una **copia instantánea** tomada bajo el mutex: la deque activa nunca se expone a los llamantes que podrían conservarla entre fotogramas de LVGL.

**Falta de memoria (a14):** la construcción de la cadena y la inserción en la deque están envueltas en `try` / `catch (std::bad_alloc)`; si se produce OOM en la tarea RX, el mensaje se descarta y se conserva el historial anterior, en lugar de que `abort()` reinicie la placa.

### 12. Reinicio antes de reanudar y ajustes de destino (a14)

- `requestResetBeforeResume()` (STOP de sondeo y de cambio de herramienta) arma la máquina de estados compartida con los destinos FluidNC y grbl: mientras esté armada, un cycle start `~` enviado mediante `sendGcode()` se convierte en `gcodeHostService.resetAll()` + reinicio suave `0x18`. Cualquier estado distinto de HOLD (o RUN justo después de `!`), incluido TOOL, lo borra. Ver [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14).
- `sendGcode()` establece `msg->realtime` a partir del tipo de comando que conoce.
- Las entradas de archivo `$F` y el marcador `[FILE_LIST_END]` se publican con `set_value_wait()`.
- Nuevos ajustes de destino (mismas claves y valores predeterminados que FluidNC, ver [cnc_fluidnc.md](cnc_fluidnc.md#target-settings-a14)): `esp3d_jog_show_all_axes`, `esp3d_jog_position_unit`, `esp3d_<axis>_probe_params`, listas de jog con secciones `mm;…;in;…`, `esp3d_jog_wheel_sensitivity` (compilaciones con codificador).

---

## Referencia de clases

### `ESP3DGCodeHandlerService`

**Archivo**: `main/target/cnc/grblhal/esp3d_gcode_handler_service.h`  
**Instancia global**: `esp3dGcodeHandler`

#### Ciclo de vida

| Método | Descripción |
|--------|-------------|
| `begin()` | Lee `esp3d_polling_interval` y `esp3d_mpg_enabled` de NVS; establece `_started = true` |
| `handle()` | Se llama en cada tick de la tarea del host; controla `sendStartupCommands()`, `_tickMpgStateMachine()`, `tickHomingQueries()` |
| `end()` | Restablece todo el estado; vacía el historial de mensajes; restablece el estado de MPG y de homing |

#### Comandos salientes

| Método | Descripción |
|--------|-------------|
| `sendGcode(data, origin, requestId, cmdType, priority)` | Canal de envío unificado con control de paso MPG, inyección de salto de línea y distribución de mensajes |
| `sendPingCommand()` | Envía `?` con prioridad normal |
| `sendStartupCommands()` | Controla la máquina de estados de inicio multiefase |
| `sendHomingQueries(axis_count)` | Arma la secuencia de consultas de homing de un solo disparo |
| `updateReportingInterval(ms)` | Guarda en NVS; envía `$481=N` y conmuta `0x8C` condicionalmente |
| `runMacroFile(path)` | Ejecuta una macro de SD enviando `$F=<absolute_path>` |

#### Procesamiento de datos entrantes

| Método | Descripción |
|--------|-------------|
| `getType(data)` | Clasifica una línea recibida en `ESP3DDataType` |
| `processCommand(data)` | Gestiona respuestas entre corchetes, errores, alarmas, ajustes y `ok` |
| `processStatus(data)` | Analiza los informes de estado `<...>`; actualiza todas las observables de posición y estado |
| `hasAck(command)` | Devuelve `true` para comandos no en tiempo real (generan `ok`) |
| `hasMultiLineReport(data)` | Devuelve siempre `false` (grblHAL usa informes de una sola línea) |
| `forwardToScreen(command)` | Dirige los mensajes `M117` a la observable `status_bar_label` |

#### Máquina de estados de MPG

| Método | Descripción |
|--------|-------------|
| `getMpgState()` | Devuelve el `MpgState` actual |
| `isMpgEnabled()` | Devuelve el ajuste de NVS |
| `canSendNormalCommand()` | `true` si el MPG está deshabilitado o el estado es `ACTIVE` |
| `resetStartupCommandsSent()` | Seguro para hilos: incrementa el contador de generación para solicitar un reinicio de inicio desde cualquier tarea |

#### Control de flujo de streaming (consumido por GCode Host)

| Método | Retorno | Descripción |
|--------|--------|-------------|
| `getStreamMaxInFlight()` | `4` | Máximo de líneas en vuelo simultáneas |
| `getStreamPlannerBlocksFree()` | `uint8_t` | Valor en vivo del campo planificador `\|Bf:` |
| `getStreamRxBytesFree()` | `uint16_t` | Valor en vivo del campo de bytes RX `\|Bf:` |
| `getStreamRxBufferSize()` | `1024` | Tamaño del anillo RX serie de grblHAL (límite fijo) |

#### Historial de mensajes

| Método | Descripción |
|--------|-------------|
| `addMessageToHistory(type, content)` | Añade al final de la deque acotada; notifica al observable `message_history` |
| `getMessageHistory()` | Devuelve una copia instantánea bajo mutex |
| `clearMessageHistory()` | Vacía la deque y notifica al observable |
| `getMessageCount()` | Devuelve el recuento actual bajo mutex |

#### Utilidades estáticas

| Método | Descripción |
|--------|-------------|
| `isRealTimeCommand(cmd)` | `true` para todos los comandos en tiempo real de un solo byte, incluidos `0x87`, `0x8B`, `0x8C` |
| `isSafetyCommand(cmd)` | `true` para `?`, `0x18`, `!`, `~`, `0x85` |
| `parseMCodes(gc_state)` | Devuelve la máscara de bits de los códigos M activos (M3/M4/M5/M7/M8/M9) |
| `extractWCS(parser_state)` | Extrae el sistema de coordenadas de trabajo actual (G54–G59, G28, G30, G92) |
| `extractValue(parser_state, prefix)` | Extrae un valor numérico con el prefijo de letra indicado |

---

## Enumeraciones clave

### `MpgState`

```cpp
enum class MpgState : uint8_t {
    DISCONNECTED = 0,  // No transport — server_status "?"
    UNKNOWN      = 1,  // State not yet determined — server_status "T"
    PASSIVE      = 2,  // Token held by another sender — server_status "R"
    ACTIVE       = 3,  // Token held by this pendant — server_status "C"
};
```

### `ESP3DCommandType`

```cpp
enum class ESP3DCommandType : int8_t {
    unknown  = -1,  // Auto-detect: realtime if single byte, else normal
    normal   =  0,  // Requires newline and ok ACK; subject to MPG gate
    realtime =  1,  // Single byte; no newline, no ACK; always passes gate
};
```

### `MCodeMask`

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

### `FirmwareMessageType`

```cpp
enum class FirmwareMessageType : uint8_t {
    INFO = 0,
    ERR  = 1
};
```

## Valores observables actualizados

Las siguientes entradas de `ESP3DValuesIndex` son escritas por este módulo y consumidas por las pantallas de la interfaz de grblHAL:

| Observable | Fuente | Descripción |
|-----------|--------|-------------|
| `server_status` | Máquina de estados de MPG, bienvenida | Estado de la conexión: `"?"` / `"T"` / `"R"` / `"C"` |
| `firmware_status` | `processStatus`, errores, alarmas | Estado del controlador o `"ERROR:N"` / `"ALARM:N"` |
| `last_error_status` | errores, alarmas | Texto de error/alarma legible por humanos |
| `position_mx/my/mz/ma/mb/mc` | `processStatus` | Posiciones de la máquina (hasta 6 ejes) |
| `position_wx/wy/wz/wa/wb/wc` | `processStatus` | Posiciones de trabajo (hasta 6 ejes) |
| `wco_x/y/z/a/b/c` | `processStatus` | Desplazamientos de las coordenadas de trabajo |
| `axis_count` | `processStatus`, `[AXS:]` | Número de ejes detectados |
| `axis_names` | `[AXS:N:names]` de `$I` (como máximo 6 letras) | p. ej. `"XYZABC"`, `"XYZU"`. `$376` es el campo de bits de los ejes rotatorios, se conserva en el handler (`isRotaryAxis()`), no es un observable |
| `feed_rate` | `processStatus` `\|FS:` / `\|F:` | Avance actual |
| `spindle_speed` | `processStatus` `\|FS:` / `\|S:` | Velocidad actual del husillo |
| `feed_override` | `processStatus` `\|Ov:` | % de anulación de avance |
| `rapid_override` | `processStatus` `\|Ov:` | % de anulación de rápido |
| `spindle_override` | `processStatus` `\|Ov:` | % de anulación del husillo |
| `pin_states` | `processStatus` `\|Pn:` | Cadena con los pines de entrada activos |
| `accessory_states` | `processStatus` `\|A:` | Cadena con los estados de los accesorios |
| `homed_state` | `processStatus` `\|H:` | Estado de homing y máscara de bits de los ejes |
| `tool_length_ref` | `processStatus` `\|TLR:` | Indicador de referencia de longitud de herramienta |
| `buffer_blocks` | `processStatus` `\|Bf:` | Bloques del planificador libres |
| `buffer_bytes` | `processStatus` `\|Bf:` | Bytes RX libres |
| `planner_blocks` | `processCommand` `[OPT:]` | Tamaño total del búfer del planificador |
| `job_progress` | `processStatus` `\|SD:` | % de progreso del trabajo en SD |
| `job_filename` | `processStatus` `\|SD:` | Nombre del archivo del trabajo en SD |
| `job_status` | `processStatus` | `"Processing"` / `"Complete"` / `"Idle"` |
| `job_current_line` | `processStatus` `\|Ln:` | Número de la línea en ejecución |
| `fw_version` | `processCommand` `[VER:]` | Cadena con la versión del firmware |
| `target_fw_info` | `processCommand` `[VER:]` | Igual que `fw_version` |
| `board_name` | `processCommand` `[BOARD:]` | Cadena con el nombre de la placa |
| `fw_has_sd` | `processCommand` `[NEWOPT:]` | `"1"` si hay una tarjeta SD presente |
| `fw_has_mpg` | `processCommand` `[NEWOPT:]` | `"1"` si el modo MPG está disponible |
| `parser_state` | `processCommand` `[GC:]` | Cadena completa con el estado del analizador |
| `current_unit` | `processCommand` `[GC:]` | `"0"` = mm (G21), `"1"` = pulgadas (G20) |
| `probe_status` | `processCommand` `[PRB:]` | Datos del resultado de la sonda |
| `firmware_file_entry` | `processCommand` `[FILE:]` / `ok` | Entrada del listado de SD o `[FILE_LIST_END]` |
| `message_history` | `addMessageToHistory` | Contenido del mensaje más reciente |
| `homing_cycle_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` si el eje admite homing |
| `homing_single_x/y/z/a/b/c` | `_computeHomingValues` | `"1"` si el homing de un solo eje está activado |
| `status_bar_label` | `forwardToScreen` (M117) | Texto de la barra de estado de la pantalla |

---

## Configuración (ajustes de NVS)

| Índice de ajuste | Tipo | Descripción |
|---------------|------|-------------|
| `esp3d_polling_interval` | `uint32_t` | Intervalo de informes automáticos en ms; `0` = no tocar la configuración del controlador |
| `esp3d_mpg_enabled` | `byte` | `0` = MPG desactivado; distinto de cero = máquina de estados de MPG activa |

---

## Comparación con otros objetivos CNC

| Característica | cnc_grbl | cnc_fluidnc | **cnc_grblhal** |
|---------|----------|-------------|-----------------|
| Máquina de tokens MPG | No | No | Sí (4 estados, `0x8B`) |
| Informes automáticos (`$481`) | No | No | Sí (`$481` + `0x8C`) |
| Tiempo real extendido | No | No | Sí (`0x87`, `0x8B`, `0x8C`, `0xA3`) |
| Protocolo de listado de SD | Escaneo POSIX (lado del mando CNC) | `$F` con marcador de fin `[/sd/]` | Listado plano con `$F`, fin `ok` simple |
| Consulta del modo de eje (`$376`) | No | No | Sí (ABC frente a UVW) |
| Información del eje (`[AXS:]`) | No | No | Sí |
| Opciones extendidas (`[NEWOPT:]`) | No | No | Sí |
| Códigos de error | 1–38 | 1–38 | 1–88, 253 |
| Códigos de alarma | 1–9 | 1–9 | 1–21 |
| Consultas de ajustes de homing | No | No | Sí (`$22`, `$44`–`$49`) |
| Detección de bienvenida | Prefijo `"Grbl"` | Prefijo `"Grbl"` | Prefijo `"Grbl"` |
| Fases de inicio | Simple | Simple | Secuencia de 10 fases |

---

## Seguridad de hilos

| Recurso | Protección | Accedido por |
|----------|-----------|-------------|
| `_message_history` | `pthread_mutex_t _message_history_mutex` | Tareas RX (escritor), pantalla LVGL (lector) |
| `_startup_reset_generation` | `std::atomic<uint32_t>` | Cualquier tarea (escritor), tarea host (lector) |
| Todo el resto del estado | Solo la tarea host (escritor único) | `handle()` se llama desde una sola tarea |

El reinicio de inicio utiliza un **patrón de contador de generación**: los llamantes incrementan el contador atómico desde cualquier tarea mediante `resetStartupCommandsSent()`; la tarea host compara `_startup_reset_generation` con `_startup_reset_applied` al principio de `sendStartupCommands()` y aplica el reinicio entre fases: la máquina de fases nunca observa un estado de reinicio a medio camino.

---

## Restricciones de memoria

Siguiendo las [restricciones de memoria del ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md):

- Todos los búferes de envío usan matrices de pila de tamaño fijo (`kSendBufferSize = 256`)
- Sin VLA ni `std::string` sin límite en las rutas críticas
- `_message_history` está limitado a `MAX_FIRMWARE_MESSAGE_HISTORY = 30` entradas
- `getMessageHistory()` devuelve una copia instantánea: el deque activo nunca se expone a los llamantes que podrían conservarlo entre fotogramas de LVGL

---

## Documentación relacionada

| Documento | Descripción |
|----------|-------------|
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Arquitectura principal del host GCode: cómo se consumen `sendGcode()` y las métricas de control de flujo |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Máquina de estados de streaming, control de flujo, planificador |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo de vida del transporte y máquina de estados de `server_status` |
| [esp3d_message_priority_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_message_priority_system.md) | Sistema de prioridad de mensajes usado por `sendGcode()` |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema de pantallas de la interfaz: cómo las pantallas de grblHAL se suscriben a los observables |
| [features.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md) | Matriz de características × SKU que incluye el objetivo grblHAL |
| [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) | Compatibilidad de características y restricciones de recursos |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Heap, fragmentación y reglas de asignación |
| [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md) | Macros de registro y flujo de trabajo de depuración |
