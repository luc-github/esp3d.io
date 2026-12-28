---
title: "Ampliación de la compatibilidad con G-code"
---

# Ampliación de la compatibilidad con G-code
Archivos fuente relevantes

- [docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md?plain=1)
- [docs/ux_flows/grblhal/jog_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md?plain=1)
- [docs/ux_flows/grblhal/macros_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md?plain=1)
- [docs/ux_flows/grblhal/probe_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md?plain=1)
- [docs/ux_flows/grblhal/status_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md?plain=1)
- [main/display/cnc/screens/firmware_status_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp)
- [main/display/screens/update_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/update_screen.cpp)
- [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h)
- [main/target/cnc/grblhal/esp3d_gcode_handler_service.h](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h)

Propósito: Este documento guía a los desarrolladores en la ampliación del servicio de manejo de G-code para admitir nuevos comandos de firmware, analizar información de estado adicional e integrar funcionalidad personalizada con el firmware FluidNC/grblHAL. Cubre la clasificación de comandos, el análisis de estado, el procesamiento de respuestas y la integración con el sistema de valores en tiempo real.

Para obtener información sobre la arquitectura general del servicio de manejo de G-code y el sistema de suscripción de valores, consulte [Servicio de manejo de G-code](UI_Framework_and_Screens.md) y [Sistema de valores en tiempo real](ui_core.md). Para añadir nuevos valores en tiempo real al sistema, consulte [Añadir valores en tiempo real](guide_adding_realtime_values.md).

---

## Sistema de clasificación de comandos

El servicio de manejo de G-code clasifica los comandos en varias categorías para determinar su manejo adecuado, los requisitos de acuse de recibo y los protocolos de transmisión.

### Enumeración de tipos de comandos

El sistema define los tipos de comandos en [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86):

```
enum class ESP3DCommandType : int8_t {
    unknown = -1,
    normal = 0,
    realtime = 1
};
```

### Matrices de clasificación

Los comandos se clasifican mediante matrices estáticas en la implementación. Por ejemplo, `screenCommands` identifica los comandos de visualización de la interfaz, como `M117`, que se reenvían a la barra de estado.

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#157](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L157-L157)

---

## Envío de comandos G-code

### La interfaz sendGcode()

El método principal para enviar G-code es `ESP3DGCodeHandlerService::sendGcode()`, definido en [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

```
bool sendGcode(const char* data, 
               ESP3DClientType origin = ESP3DClientType::system,
               ESP3DRequest requestId = {.id = 0},
               ESP3DCommandType cmdType = ESP3DCommandType::unknown,
               ESP3DMessagePriority priority = ESP3DMessagePriority::normal);
```

### Diagrama de flujo de comandos

Este diagrama muestra cómo `ESP3DGCodeHandlerService` interactúa con las entidades `ESP3DCommands` y `ESP3DClient` para despachar G-code.

Título: "Flujo de despacho de G-code"

```mermaid
flowchart TD
    A["sendGcode(data, origin, requestId, cmdType)"]
    B["cmdType?"]
    C["needsNewline = false"]
    D["needsNewline = (data#91;len-1#93; != '\n')"]
    E["isRealTimeCommand(data)"]
    F["esp3dCommands.canSendData()"]
    G["return false"]
    H["ESP3DClient::newMsg()"]
    I["needsNewline?"]
    J["tempBuffer = data + '\n'"]
    K["usar los datos tal cual"]
    L["setDataContent()"]
    M["establecer request_id, type"]
    N["esp3dCommands.dispatch()"]
    O["return result"]
    A --> B
    B --> C
    B --> D
    B --> E
    E --> C
    E --> D
    C --> F
    D --> F
    F --> G
    F --> H
    H --> I
    I --> J
    I --> K
    J --> L
    K --> L
    L --> M
    M --> N
    N --> O
```

### Manejo de comandos en tiempo real frente a comandos normales

El sistema admite los comandos estándar de GRBL en tiempo real, definidos como macros en [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-79](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L79):

- Comandos principales: `GRBL_RT_STATUS_REPORT` (`?`), `GRBL_RT_FEED_HOLD` (`!`), `GRBL_RT_SOFT_RESET` (`0x18`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#46-49](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L46-L49)
- Anulaciones: avance (`0x90`-`0x94`), rápido (`0x95`-`0x97`) y husillo (`0x99`-`0x9E`) [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#57-74](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L57-L74)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#42-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L42-L86)[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#134-138](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L134-L138)

---

## Ampliar el análisis de estado

### Formato del mensaje de estado

Los informes de estado de FluidNC y grblHAL siguen el patrón `<State|Field1:Value1|Field2:Value2|...>`. El analizador extrae los campos y los envía al sistema de valores.

### Arquitectura del procesamiento de estado

Título: "Arquitectura del análisis de estado del firmware"

```mermaid
flowchart TD
    A["processStatus(data)"]
    B["isStatus(data)"]
    C["return false"]
    D["Extraer el estado del firmware (entre '<' y '|')"]
    E["esp3dTftValues.set_value (firmware_status)"]
    F["Analizar MPos, WPos, WCO"]
    G["¿WCO presente?"]
    H["Cargar el WCO almacenado desde esp3dTftValues"]
    I["Almacenar los valores de WCO"]
    J["Calcular las posiciones faltantes WPos = MPos - WCO"]
    K["Enviar las posiciones a position_wx/wy/wz/wa/wb/wc"]
    L["Extraer la velocidad de avance (FS o F)"]
    M["Extraer la velocidad del husillo (FS o S)"]
    N["Extraer las anulaciones (Ov)"]
    O["Extraer estados de los pines (Pn)"]
    P["Extraer información del búfer (Bf)"]
    Q["Extraer progreso del trabajo (SD)"]
    R["return true"]
    A --> B
    B --> C
    B --> D
    D --> E
    E --> F
    F --> G
    G --> H
    G --> I
    H --> J
    I --> J
    J --> K
    K --> L
    L --> M
    M --> N
    N --> O
    O --> P
    P --> Q
    Q --> R
```

### Extensiones específicas de grblHAL

Para grblHAL, el controlador implementa una máquina de estados MPG para gestionar los tokens de control [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109):

- `DISCONNECTED`: sin conexión de transporte.
- `UNKNOWN`: transporte conectado, estado MPG aún no determinado.
- `PASSIVE`: conectado, solo lectura (el token lo tiene otro emisor).
- `ACTIVE`: conectado, control completo (el token lo tiene este mando).

Utiliza comandos en tiempo real específicos como `GRBLHAL_RT_MPG_MODE_TOGGLE` (`0x8B`) para adquirir el token [main/target/cnc/grblhal/esp3d_gcode_handler_service.h#86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L86-L86)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)[main/target/cnc/grblhal/esp3d_gcode_handler_service.h#104-109](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/grblhal/esp3d_gcode_handler_service.h#L104-L109)

---

## Procesamiento de nuevos tipos de respuesta

### Flujo de procesamiento de comandos

El despachador principal `processCommand()` enruta las respuestas de firmware entrantes en función de los prefijos [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149):

Title: "Flujo del despachador de respuestas"

```mermaid
flowchart LR
    A["processCommand(data)"]
    B["¿Tipo de respuesta?"]
    C["return true (acuse de recibo)"]
    D["isStatus(data)"]
    E["processStatus(data)"]
    F["Identificación del firmware"]
    G["establecer connection_status = 'C'"]
    H["Analizar código de error"]
    I["Buscar el texto mediante fluidnc_error_text(N)"]
    J["Analizar código de alarma"]
    K["Buscar el texto mediante fluidnc_alarm_text(N)"]
    Q["Estado del analizador"]
    R["Extraer comandos modales"]
    S["establecer el valor de parser_state"]
    T["Mensaje de error"]
    U["addMessageToHistory(ERR)"]
    W["Mensaje de información"]
    X["addMessageToHistory(INFO)"]
    A --> B
    B --> C
    B --> D
    D --> E
    B --> F
    F --> G
    B --> H
    H --> I
    B --> J
    J --> K
    B --> Q
    Q --> R
    R --> S
    B --> T
    T --> U
    B --> W
    W --> X
```

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)

---

## Sistema de historial de mensajes

### Arquitectura

El sistema de historial de mensajes proporciona un búfer circular para los mensajes del firmware (`MSG:ERR` y `MSG:INFO`) en [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114):

Title: "Estructura del historial de mensajes"

```mermaid
classDiagram
    class FirmwareMessageType {
        <<enumeration>>
        INFO = 0
        ERR = 1
    }
    class FirmwareMessage {
        +FirmwareMessageType type
        +string content
    }
    class ESP3DGCodeHandlerService {
        -deque<FirmwareMessage> _message_history
        -MAX_FIRMWARE_MESSAGE_HISTORY = 30
        +addMessageToHistory(type, content)
        +getMessageHistory() : deque<FirmwareMessage>
    }
    ESP3DGCodeHandlerService --> FirmwareMessage
    FirmwareMessage --> FirmwareMessageType
```

### Consumo del historial de mensajes

`FirmwareStatusScreen` se suscribe a las actualizaciones del historial de mensajes para actualizar la lista de mensajes de la interfaz [main/display/cnc/screens/firmware_status_screen.cpp#77](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L77) Utiliza `refreshMessageList()` para obtener datos del búfer de historial de `esp3dGcodeHandler` [main/display/cnc/screens/firmware_status_screen.cpp#80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L80-L80)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#102-114](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L102-L114)[main/display/cnc/screens/firmware_status_screen.cpp#77-80](https://github.com/luc-github/ESP3D-X/blob/main/main/display/cnc/screens/firmware_status_screen.cpp#L77-L80)

---

## Ejemplos prácticos

### Ejemplo: Máquina de estados del cambio de herramienta

La pantalla de cambio de herramienta muestra una integración compleja con G-code con seguimiento de estados:

1. IDLE: En espera de la entrada del usuario.
2. MOVING_TO_CHANGE: Comando `M6T<num>` enviado.
3. WAITING_USER: Firmware en estado `HOLD`.
4. PROBING: El usuario ha reanudado; la máquina realiza una sonda ETS.
5. SUCCESS/FAILED: Estados terminales de la operación.

### Ejemplo: Extracción de valores del estado del analizador

Las funciones de utilidad del gestor permiten extraer valores modales concretos de la respuesta de estado del analizador `$G`. Por ejemplo, `parseMCodes` extrae los estados del husillo y del refrigerante [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#88-95](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L88-L95)

---

## Lista de verificación resumen

Al ampliar la compatibilidad con G-code:

- Clasifique el tipo de comando: Determine si el comando es `realtime` (inmediato, sin salto de línea) o `normal`[main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-86](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L86)
- Amplíe el análisis de estado: Actualice `processStatus` para gestionar los nuevos campos del informe de estado `<...>` [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#149](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L149-L149)
- Envíe los datos a Values: Use `esp3dTftValues.set_value()` para propagar los datos analizados a la interfaz.
- Gestione el inicio: Añada comandos de inicialización a `sendStartupCommands()` si la nueva función requiere configuración de la máquina [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L163-L163)

Sources: [main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#82-163](https://github.com/luc-github/ESP3D-X/blob/main/main/target/cnc/fluidnc/esp3d_gcode_handler_service.h#L82-L163)
