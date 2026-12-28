---
title: "Herramientas — Clientes de comunicación: WebSocket (`tools_communication_clients_websocket`)"
---

# Herramientas — Clientes de comunicación: WebSocket (`tools_communication_clients_websocket`)

## Introducción

El módulo `tools_communication_clients_websocket` proporciona una herramienta independiente de desarrollo y pruebas en Python — `tools/websocket/ws_transfer_test.py` — que implementa el protocolo de transferencia de archivos binarios del **ESP3D WebSocket Protocol V1**. Está dirigida al endpoint WebSocket `/wsdata` expuesto por el servicio WebSocket de datos del firmware y es la implementación de referencia principal en el lado del host para la subida y descarga binaria y para el sondeo de capacidades del protocolo.

Esta herramienta se utiliza durante el desarrollo para validar el canal binario WebSocket del firmware, evaluar la integridad de las transferencias y depurar las operaciones de E/S de archivos tanto en el sistema de archivos de la memoria flash interna como en la tarjeta SD, todo ello a través de una conexión TCP estándar por Wi-Fi con un mando activo.

> **Límite de alcance:** Esta herramienta está dirigida exclusivamente a `/wsdata` con subprotocolo `esp3d-v1` (protocolo binario V1). El socket de la WebUI en `/ws` con subprotocolo `webui-v3` utiliza un formato de flujo binario diferente para las actualizaciones de estado en tiempo real y no se trata aquí. Consulte [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) y [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) para ver las demás herramientas de clientes de comunicación de esta familia.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    CLI["Punto de entrada CLI<br/>(main)"]
    CONN["Conexión WebSocket<br/>ws://host:port/wsdata<br/>subprotocolo: esp3d-v1"]
    PROBE["Sonda de capacidades binarias<br/>exchange_sr_rs<br/>SR → RS"]
    TEXT["Canal de texto<br/>ESP720 / ESP740<br/>list_files"]
    BINARY["Canal binario<br/>Protocolo de trama V1<br/>upload_file / download_file"]
    ABORT["Manejador de abortos<br/>abort_transfer<br/>CM(A)"]

    CLI --> CONN
    CONN -->|"Trama TEXT de bienvenida"| PROBE
    PROBE -->|"binary_capable=True"| BINARY
    PROBE -->|"cualquier ruta"| TEXT
    BINARY --> ABORT

    subgraph Commands
        CMD_STATUS["estado<br/>run_status"]
        CMD_LIST["lista<br/>run_list"]
        CMD_UPLOAD["subida<br/>run_upload"]
        CMD_DOWNLOAD["descargar<br/>run_download"]
        CMD_ROUNDTRIP["ida y vuelta<br/>run_roundtrip"]
    end

    CLI --> CMD_STATUS
    CLI --> CMD_LIST
    CLI --> CMD_UPLOAD
    CLI --> CMD_DOWNLOAD
    CLI --> CMD_ROUNDTRIP

    CMD_STATUS --> PROBE
    CMD_LIST --> TEXT
    CMD_UPLOAD --> PROBE
    CMD_UPLOAD --> BINARY
    CMD_DOWNLOAD --> PROBE
    CMD_DOWNLOAD --> BINARY
    CMD_ROUNDTRIP --> PROBE
    CMD_ROUNDTRIP --> BINARY
```

---

## Componentes del módulo

### Estructura de archivos

```
tools/websocket/
└── ws_transfer_test.py     # Single-file tool — all logic self-contained
```

### Funciones principales

| Función | Rol |
|---|---|
| `main` | Analizador de argumentos de CLI y despachador de comandos |
| `run_status` | Abre WebSocket, ejecuta la sonda SR/RS e informa de la compatibilidad |
| `run_list` | Abre WebSocket, envía comandos de texto ESP720/ESP740 y analiza la respuesta |
| `run_upload` | Abre WebSocket, opcionalmente hace una sonda y después sube un archivo local |
| `run_download` | Abre WebSocket, opcionalmente hace una sonda y después descarga un archivo remoto |
| `run_roundtrip` | Subida + descarga en una sola sesión, seguida de la comparación MD5 |
| `upload_file` | Máquina de estados principal de subida (SU→US→UP/PU loop→EU→UE) |
| `download_file` | Máquina de estados principal de descarga (SD→DS→DP/PD loop→ED/DE) |
| `abort_transfer` | Envía el comando de aborto CM(A) para interrumpir una transferencia en curso |
| `exchange_sr_rs` | Envía el marco binario SR, espera la respuesta RS y devuelve el diccionario de información analizado |
| `ensure_binary_file_transfer` | Envuelve `exchange_sr_rs`; genera `WsTransferError` en caso de error |
| `interpret_rs` | Analiza los campos de la carga útil RS (estado, versión, progreso) |
| `make_frame` | Construye un marco binario con cabecera de 4 bytes + carga útil |
| `parse_frame` | Decodifica un marco binario entrante en (opcode, payload) |
| `recv_binary` | Espera el siguiente mensaje binario de WebSocket; omite los marcos de texto intercalados |
| `recv_text_responses` | Recopila marcos de texto hasta el marcador de fin, el tiempo de espera o la detención por error |
| `recv_json_document` | Acumula marcos de texto hasta ensamblar un JSON válido |
| `list_files` | Envía el comando ESP720/ESP740; gestiona la respuesta JSON o de texto antiguo |

---

## Referencia del protocolo

### Capa de transporte

La herramienta se conecta mediante la biblioteca de Python [`websockets`](https://pypi.org/project/websockets/):

| Parámetro | Valor |
|---|---|
| URL | `ws://<host>:<port>/wsdata` |
| Subprotocolo | `esp3d-v1` |
| Primer marco | Mensaje de bienvenida TEXT del servidor |
| Marcos posteriores | Binario (protocolo V1) o TEXT (respuestas a comandos ESP) |

### Formato del marco binario

Cada mensaje binario (en ambas direcciones) consta de una cabecera fija de 4 bytes seguida de una carga útil opcional:

```
┌──────────────┬──────────────────────┬─────────────────────┐
│  Opcode[2B]  │  Payload Length[2B]  │  Payload[N bytes]   │
│  ASCII chars │  Little-Endian u16   │  (protocol-specific)│
└──────────────┴──────────────────────┴─────────────────────┘
```

- **Opcode**: 2 caracteres ASCII (p. ej., `SR`, `US`, `DP`)
- **Longitud de la carga útil**: uint16 little-endian — número de bytes de la carga útil
- **Carga útil**: de 0 a N bytes; el formato depende del opcode

### Tabla de opcodes

| Opcode | Dirección | Significado |
|---|---|---|
| `SR` | Cliente → Servidor | Solicitud de estado (sondeo) |
| `RS` | Servidor → Cliente | Respuesta de estado |
| `SU` | Cliente → Servidor | Inicio de subida |
| `US` | Servidor → Cliente | ACK de inicio de subida |
| `UP` | Cliente → Servidor | Paquete de subida |
| `PU` | Servidor → Cliente | ACK de paquete de subida |
| `EU` | Cliente → Servidor | Fin de subida |
| `UE` | Servidor → Cliente | ACK de fin de subida |
| `SD` | Cliente → Servidor | Inicio de descarga |
| `DS` | Servidor → Cliente | ACK de inicio de descarga |
| `DP` | Servidor → Cliente | Paquete de descarga |
| `PD` | Cliente → Servidor | ACK de paquete de descarga |
| `ED` | Servidor → Cliente | Fin de descarga |
| `DE` | Cliente → Servidor | ACK de fin de descarga |
| `NK` | Cliente → Servidor | ACK negativo (solicita retransmisión) |
| `CM` | Cliente → Servidor | Comando (p. ej., `A` = abortar) |

### Valores del byte de estado

El primer byte de la mayoría de las cargas útiles ACK es un indicador de estado:

| Byte | ASCII | Significado |
|---|---|---|
| `O` (0x4F) | OK | Operación aceptada / correcta |
| `E` (0x45) | ERROR | Error general de E/S o de ruta |
| `B` (0x42) | BUSY | Ya hay otra transferencia en curso |
| `A` (0x41) | ABORT | La transferencia se ha abortado |
| `U` (0x55) | UPLOAD | El servidor está actualmente en una transferencia de subida |
| `D` (0x44) | DLOAD | El servidor está actualmente en una transferencia de descarga |
| `L` (0x4C) | LOGIN | Se requiere inicio de sesión: la autenticación está activada y el socket no está autenticado (a14, `S_LOGIN`) |

### Tamaño del paquete

Los paquetes de subida transportan exactamente `PACKET_SIZE = 1024` bytes de datos por cada frame `UP` (el último paquete puede ser más corto). Esta constante debe coincidir con `ESP3D_WS_TRANSFER_PACKET_SIZE` en el lado del firmware.

---

## Diagramas de flujo de datos

### (1) Establecimiento de la conexión

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32<br/>gestor de /wsdata

    Tool->>ESP: Actualización de WebSocket (HTTP GET /wsdata, Sec-WebSocket-Protocol: esp3d-v1)
    ESP-->>Tool: 101 Switching Protocols
    ESP-->>Tool: TEXT "Welcome to ESP3D..." (marco de bienvenida)
    opt --pwd PASSWORD (a14)
        Tool->>ESP: TEXT "[ESP500] json=yes pwd=<password>"
        ESP-->>Tool: JSON {"status":"ok","data":"user" o "admin"}
    end
    Note over Tool: Handshake completado: conexión lista
```

**Autenticación (a14):** con la autenticación activada en el ESP, cada socket `/wsdata` empieza como invitado. `open_session()` lee la bienvenida y, cuando se indica `--pwd` (contraseña de usuario o de administrador), envía `[ESP500] json=yes pwd=<password>` (cualquier comando ESP con un `pwd=` válido autentica el socket; se usa `[ESP500]` porque responde con el nivel resultante). Una contraseña incorrecta detiene la herramienta con `ERROR: Login failed`. Sin `--pwd`, `SR` recibe como respuesta `RS` `L`: `status` informa de **LOGIN REQUIRED** (un rechazo, no una falta de compatibilidad con V1), y la subida / descarga / prueba de ida y vuelta se detienen con un error explícito. Ejemplos: `python ws_transfer_test.py --host 192.168.1.100 --port 80 --pwd admin status`.

### (2) Sonda de capacidades binarias (SR → RS)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware de ESP32

    Tool->>ESP: BINARY [SR] (make_frame SR, carga útil vacía)
    alt RS llega dentro de binary_timeout (3 s de forma predeterminada)
        ESP-->>Tool: BINARY [RS] payload[0]=status_byte, payload[1]=protocol_version
        Note over Tool: interpret_rs → binary_capable=True
    else Tiempo de espera agotado
        Note over Tool: interpret_rs → binary_capable=False, timeout=True
    end
```

La carga útil de `RS` cuando el estado es `OK`:
```
Byte 0    : status byte (S_OK = 'O')
Byte 1    : protocol version (1 = V1)
```

Cuando el estado es `UPLOAD` o `DLOAD` (hay una transferencia reanudable en curso), la carga útil de RS lleva datos de progreso extendidos:
```
Byte 0    : status byte (S_UPLOAD or S_DLOAD)
Bytes 1-4 : total bytes (uint32 LE)
Bytes 5-8 : done bytes (uint32 LE)
Bytes 9-12: last packet ID (uint32 LE)
```

### (3) Flujo de subida de archivos

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware de ESP32

    Tool->>ESP: [SU] path_len + path + name_len + name + file_size(u32 LE)
    ESP-->>Tool: [US] status=OK
    Note over Tool: Comenzar la lectura del archivo local en fragmentos de 1024 bytes

    loop Para cada fragmento de 1024 bytes
        Tool->>ESP: [UP] packet_id(u32 LE) + data(≤1024 B)
        ESP-->>Tool: [PU] status=OK + ack_packet_id(u32 LE)
    end

    Tool->>ESP: [EU] (sin carga útil)
    ESP-->>Tool: [UE] status=OK

    Note over Tool: Subida completada
```

**Estructura de la carga útil de SU:**
```
Byte 0       : len(path)
Bytes 1..N   : path (UTF-8)
Byte N+1     : len(filename)
Bytes N+2..M : filename (UTF-8)
Bytes M+1..  : file_size (uint32 little-endian)
```

### (4) Flujo de descarga de archivos

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware de ESP32

    Tool->>ESP: [SD] path_len + path + name_len + name
    ESP-->>Tool: [DS] status=OK + file_size(u32 LE)

    loop Hasta recibir ED
        ESP-->>Tool: [DP] packet_id(u32 LE) + data(≤1024 B)
        alt Paquete en secuencia
            Tool->>ESP: [PD] status=OK + packet_id(u32 LE)
        else Fuera de secuencia
            Tool->>ESP: [NK] expected_packet_id(u32 LE)
            Note over ESP: Reenviar desde el ID esperado
        end
    end

    ESP-->>Tool: [ED] (fin de archivo)
    Tool->>ESP: [DE] status=OK

    Note over Tool: Descarga completa, archivo escrito en el disco
```

### (5) Flujo de la prueba de ida y vuelta

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware de ESP32

    Note over Tool: Única sesión WebSocket para ambas transferencias

    Tool->>ESP: Sondeo SR
    ESP-->>Tool: RS (admite binario)

    Note over Tool: Fase 1 - Subida
    Tool->>ESP: Paquetes SU + UP + EU
    ESP-->>Tool: ACKs US + PU + UE

    Note over Tool: Fase 2 - Descarga
    Tool->>ESP: ACKs SD + PD + DE
    ESP-->>Tool: Paquetes DS + DP + ED

    Note over Tool: MD5(original) == MD5(recibido)?
```

### (6) Flujo de listado de archivos (canal de texto)

```mermaid
sequenceDiagram
    participant Tool as ws_transfer_test.py
    participant ESP as Firmware ESP32

    Note over Tool: Sin sonda binaria SR/RS: ruta de solo texto

    alt Ruta SD (empieza por /sd)
        Tool->>ESP: TEXT "[ESP740]/sd/gcodes json=yes\n"
    else Ruta de memoria flash
        Tool->>ESP: TEXT "[ESP720]/ json=yes\n"
    end

    ESP-->>Tool: TEXT (una o más tramas que contienen JSON)
    Note over Tool: recv_json_document ensambla tramas hasta obtener un JSON válido
    Note over Tool: print_listing_from_json genera la salida

    alt indicador --text (modo antiguo)
        Tool->>ESP: TEXT "[ESP720]/ \n"
        ESP-->>Tool: Líneas TEXT (D:/dir  F:/file size)
        ESP-->>Tool: TEXT "Total:... Disponible:..."
        ESP-->>Tool: TEXT "ok"
    end
```

---

## Diagrama de interacción de componentes

```mermaid
graph LR
    subgraph Host ["Host (máquina del desarrollador)"]
        CLI["ws_transfer_test.py<br/>Herramienta CLI"]
        PY["Python asyncio +<br/>biblioteca websockets"]
    end

    subgraph ESP32 ["Firmware del mando ESP32"]
        WS_SRV["Servicio de datos WebSocket<br/>esp3d_ws_data_service.h<br/>endpoint /wsdata"]
        WS_CLIENT["Módulo cliente WebSocket<br/>esp3d_websocket_client.h<br/>(saliente - no se usa aquí)"]
        HTTP["Servicio HTTP<br/>esp3d_http_service.h"]
        FLASH["Sistema de archivos flash<br/>esp3d_flash.h"]
        SD["Tarjeta SD<br/>esp3d_sd.h"]
        GCODE["Host GCode<br/>esp3d_gcode_host_service.h"]
    end

    CLI -->|"ws://host:port/wsdata"| PY
    PY <-->|"Tramas WebSocket<br/>Protocolo binario V1"| WS_SRV
    WS_SRV <--> FLASH
    WS_SRV <--> SD
    HTTP <--> FLASH
    HTTP <--> SD
    WS_CLIENT -->|conexión CNC saliente| GCODE
```

> **Nota:** Esta herramienta se conecta al **servidor WebSocket** del firmware (`esp3d_ws_data_service`). El **cliente WebSocket** independiente (`esp3d_websocket_client`) es un transporte saliente que utiliza el mando CNC para conectarse a un controlador CNC y no tiene relación con esta herramienta. Consulte [`websocket_client`](websocket_client.md) para el cliente saliente del lado del firmware y [`Network_&_Web_Services`](Network_and_Web_Services.md) para la arquitectura completa del lado del servidor.

---

## Gestión de errores

### `WsTransferError`

Una clase de excepción tipada que agrupa todos los fallos esperados a nivel de protocolo. El envoltorio `_run_async()` la captura y finaliza con el código `1` después de escribir en `stderr`. Esto separa los rechazos limpios del protocolo (ruta incorrecta, archivo ausente, servidor ocupado) de los errores inesperados de Python o de la red.

### Motivos de fallo del ACK

| Estado | Significado | Detectado en |
|---|---|---|
| `E` ERROR | Archivo ausente, ruta no válida o error de E/S | Respuestas SU, SD, UP, EU |
| `B` BUSY | Ya hay otra transferencia en curso | Respuestas SU, SD |
| `A` ABORT | La transferencia se ha cancelado | Respuestas SU, SD |
| Opcode no coincidente | Se ha recibido un opcode de respuesta inesperado | Cualquier paso del ACK |
| Carga útil vacía | El trama ACK ha llegado sin byte de estado | Cualquier paso del ACK |
| ID de paquete no coincidente | El ESP ha acusado recibo de un ID de paquete distinto al enviado | Bucle UP/PU |
| Trama demasiado corta | Cabecera de trama de menos de 4 bytes | `parse_frame` |

### Paradas por error en respuestas de texto

El auxiliar `recv_text_responses` reconoce estas cadenas procedentes del ESP como condiciones de error terminales (no se espera un `ok` final después de ellas):

- `No SD` — Tarjeta SD ausente o no montada
- `SD busy` — Tarjeta SD en uso por otra operación
- `Flash not available` / `Flash partition not mounted`
- `Cannot open :` (coincidencia de prefijo)
- `Path incorrect` / `Path inccorrect` (también se gestiona la variante con error tipográfico del firmware)

---

## Referencia de CLI

### Instalación

```bash
pip install websockets
```

### Opciones globales

| Opción | Predeterminado | Descripción |
|---|---|---|
| `--host` | `192.168.1.100` | Dirección IP del mando CNC ESP32 |
| `--port` | `8282` | Puerto WebSocket |
| `--binary-timeout` | `3.0` | Segundos de espera para la respuesta binaria SR→RS |
| `--skip-binary-check` | false | Omitir la sonda SR/RS antes de la subida/descarga/ida y vuelta |

### Comandos

#### `status` — Sonda de capacidades binarias

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 status
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --binary-timeout 5 status
```

Realiza la verificación en dos pasos:
1. Actualización WebSocket a `/wsdata` con el subprotocolo `esp3d-v1` — comprueba que el endpoint de datos está presente y que el servidor acepta el subprotocolo
2. Sonda binaria SR → RS — confirma que el servidor responde al protocolo binario V1

#### `list` — Listado de directorio

```bash
# Flash root — json=yes by default (structured, fast)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /fs   # alias for /

# SD card subdirectory
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list /sd/gcodes

# Print the raw JSON document instead of formatted output
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --raw-json

# Legacy line-by-line text mode (no json=yes)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 list / --text
```

Utiliza `[ESP720]` para las rutas de memoria flash y `[ESP740]` para las rutas de SD. `/fs` se normaliza a `/` para la compatibilidad con ESP720.

#### `upload` — Subida de archivos

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 upload myfile.txt /fs
python ws_transfer_test.py --host 192.168.1.100 --port 8282 --skip-binary-check upload myfile.txt /fs
```

Ejecuta primero la sonda SR/RS (salvo que se indique `--skip-binary-check`) y después transmite el archivo en paquetes de 1024 bytes con acuse de recibo por paquete.

#### `download` — Descarga de archivos

```bash
# Save as ./test.txt in the current directory (default)
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt

# Save to an explicit local path
python ws_transfer_test.py --host 192.168.1.100 --port 8282 download /fs test.txt ./received.txt
```

Ejecuta primero la sonda SR/RS (salvo que se indique `--skip-binary-check`), transmite los paquetes con ACK por paquete y envía NAK para cualquier paquete fuera de secuencia.

#### `roundtrip` — Prueba de integridad

```bash
python ws_transfer_test.py --host 192.168.1.100 --port 8282 roundtrip myfile.txt /fs
```

En una única sesión WebSocket: sube el archivo, lo descarga de nuevo a un archivo temporal `.received`, calcula el MD5 de ambos archivos, muestra aprobado/fallido y elimina el archivo temporal en caso de éxito. Finaliza con el código `1` si el MD5 no coincide.

---

## Flujo del proceso: máquinas de estado internas

### Máquina de estado de subida

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket abierto + bienvenida recibida
    Probing --> SendingSU : SR→RS OK (o verificación omitida)
    Probing --> Failed : RS no recibido / error
    SendingSU --> WaitingUS : Trama SU enviada
    WaitingUS --> SendingPackets : US OK
    WaitingUS --> Failed : US ERROR / BUSY / ABORT
    SendingPackets --> WaitingPU : Paquete UP enviado
    WaitingPU --> SendingPackets : PU OK (más datos)
    WaitingPU --> SendingEU : PU OK (último paquete)
    WaitingPU --> Failed : PU ERROR / ID no coincidente
    SendingEU --> WaitingUE : Trama EU enviada
    WaitingUE --> Done : UE OK
    WaitingUE --> Failed : UE ERROR
    Done --> [*]
    Failed --> [*]
```

### Máquina de estados de descarga

```mermaid
stateDiagram-v2
    [*] --> Connecting
    Connecting --> Probing : WebSocket abierto + bienvenida recibida
    Probing --> SendingSD : SR→RS OK (o verificación omitida)
    Probing --> Failed : RS no recibido / error
    SendingSD --> WaitingDS : Trama SD enviada
    WaitingDS --> ReceivingPackets : DS OK (file_size conocido)
    WaitingDS --> Failed : DS ERROR / BUSY / ABORT
    ReceivingPackets --> CheckSequence : Paquete DP recibido
    CheckSequence --> SendingPD : En secuencia → escribir fragmento + enviar ACK
    CheckSequence --> SendingNAK : Fuera de secuencia
    SendingNAK --> ReceivingPackets : NAK enviado → en espera de retransmisión
    SendingPD --> ReceivingPackets : se esperan más paquetes
    ReceivingPackets --> SendingDE : ED de fin de archivo recibido
    SendingDE --> Done : DE enviado
    Done --> [*]
    Failed --> [*]
```

---

## Dependencias

### Externas (Python)

| Paquete | Propósito |
|---|---|
| `websockets` | Cliente WebSocket asíncrono (`pip install websockets`) |
| `asyncio` | Entorno de ejecución de corrutinas para todas las operaciones de E/S asíncronas |
| `argparse` | Análisis de argumentos de la CLI |
| `hashlib` | Cálculo de la suma de verificación MD5 para la comparación de ida y vuelta |
| `struct` | Empaquetado/desempaquetado binario de cabeceras de trama y campos de carga útil |
| `json` | Análisis de los listados de directorio JSON de ESP720/ESP740 |
| `os`, `sys` | E/S de archivos, utilidades de rutas y códigos de salida de procesos |

### Contrapartes en el firmware

| Componente del firmware | Documentación | Relación |
|---|---|---|
| `esp3d_ws_data_service.h` | [`websocket_server`](websocket_server.md) | El punto final del servidor `/wsdata` al que se conecta esta herramienta |
| `esp3d_websocket_client.h` | [`websocket_client`](websocket_client.md) | Transporte WS saliente para CNC — aparte, no probado aquí |
| `esp3d_flash.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Sistema de archivos flash accedido en el servidor durante la subida/descarga |
| `esp3d_sd.h` | [`Storage_&_Configuration`](Storage_and_Configuration.md) | Tarjeta SD accedida en el servidor durante la subida/descarga |
| `esp3d_ws_service.h` | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Infraestructura subyacente del servidor WebSocket |

---

## Módulos relacionados

| Módulo | Documentación | Notas |
|---|---|---|
| Puente serie | [`tools_communication_clients_serial_bridge`](tools_communication_clients_serial_bridge.md) | Puente serie ↔ host para depuración UART |
| Clientes BT | [`tools_communication_clients_bt_clients`](tools_communication_clients_bt_clients.md) | Clientes de prueba Bluetooth BLE/SPP |
| Simulador de firmware | [`tools_firmware_simulator`](tools_firmware_simulator.md) | Firmware CNC simulado para pruebas sin conexión |
| Servidor WebSocket | [`Network_&_Web_Services`](Network_and_Web_Services.md) | Servidor WS del firmware (`/wsdata`, `/ws`) |
| Cliente WebSocket | [`websocket_client`](websocket_client.md) | Transporte WS saliente del firmware hacia CNC |
| Transportes de comunicación | [`Communication_Transports`](Communication_Transports.md) | Descripción general de todos los módulos de transporte del firmware |

---

## Notas de uso

### Convenciones de rutas

| Ubicación | Argumento de ruta de la herramienta | Comando ESP utilizado |
|---|---|---|
| Raíz de flash | `/` o `/fs` | `ESP720` con la ruta `/` |
| Subdirectorio de flash | `/subdir` | `ESP720` con la ruta `/subdir` |
| Raíz de SD | `/sd` | `ESP740` con la ruta `/sd` |
| Subdirectorio de SD | `/sd/gcodes` | `ESP740` con la ruta `/sd/gcodes` |

> `/fs` se normaliza automáticamente a `/` en los listados de flash de `ESP720`, siguiendo la convención de raíz de VFS del firmware.

### Tramas de texto intercaladas

El firmware puede enviar tramas TEXT no solicitadas (actualizaciones de estado, líneas de registro) en cualquier momento durante una transferencia binaria. El auxiliar `recv_binary` omite e imprime estas tramas de forma transparente para que nunca corrompan la máquina de estados del protocolo binario.

### Tiempo de espera de la sonda binaria

El valor predeterminado de `--binary-timeout`, de 3 segundos, es corto de forma intencionada. Si el servidor ejecuta una compilación sin el manejador de datos activado, la trama RS nunca llegará y un tiempo de espera largo detendría la herramienta. Auméntelo a 5–10 segundos solo al depurar condiciones de red lentas o congestionadas.

### Dependencia de la opción de compilación

La capacidad de transferencia binaria de `/wsdata` solo está presente en las compilaciones de firmware en las que el servicio de datos WebSocket está compilado. Consulte `docs/features/feature_resource_matrix.md` y las opciones del `CMakeLists.txt` del proyecto para confirmar que la compilación de destino incluye este servicio antes de ejecutar comandos de subida o descarga.
