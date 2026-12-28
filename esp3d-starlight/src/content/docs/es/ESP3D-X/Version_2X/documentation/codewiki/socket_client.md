---
title: "Módulo Socket Client"
---

# Módulo Socket Client

## Descripción general

El módulo Socket Client (`main/modules/socket_client/`) implementa el **transporte TCP por WiFi** para el enlace con el controlador CNC del mando. Es uno de los cuatro transportes de comunicación CNC independientes — junto a [Serial](serial_client.md), [BT Serial](bluetooth_serial.md) y [BT BLE](bluetooth_ble.md) — y se utiliza exclusivamente cuando `SOCKET_CLIENT_SERVICE` está activado en tiempo de compilación.

Cuando está activo, el módulo establece una conexión TCP sin procesar persistente (estilo Telnet) con un controlador CNC que ejecuta FluidNC, grbl o grblHAL. Gestiona todos los eventos del ciclo de vida de la conexión — WiFi no listo, host no accesible, conexiones semiabiertas, reconexión controlada — dentro de una única tarea FreeRTOS autocurativa, sin necesidad de que la capa de red la reinicie en cada reconexión.

> **Exclusividad de compilación:** `SOCKET_CLIENT_SERVICE` y los servicios `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS son mutuamente excluyentes. Consulte `cmake/sanity_check.cmake` y [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) antes de cambiar la política de transporte.

---

## Arquitectura

### Posición del módulo en el sistema

```mermaid
graph TD
    subgraph Network_Layer["Capa de red"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["Módulo de cliente de socket (este módulo)"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[Máquina de estados de conexión]
    end

    subgraph Core_Infrastructure["Infraestructura principal"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[ESP3DClient base]
    end

    subgraph CNC_Integration["Integración con CNC"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["Hardware / SO"]
        LWIP[lwIP BSD Sockets]
        FREERTOS[FreeRTOS]
        CNC[Controlador CNC\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|begin tras un defer de 650 ms| SC
    NET -->|comprobación de modo| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|host, puerto, habilitado| SC
    SC -->|hereda| CLIENT_BASE
    SC -->|genera| RX_TASK
    RX_TASK -->|controla| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|TCP I/O| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|process| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|process| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|Actualización de la interfaz| UI["Interfaz / Pantallas"]
```

### Relaciones entre componentes

```mermaid
classDiagram
    class ESP3DClient {
        +addRxData(msg)
        +addTxData(msg)
        +popRx() ESP3DMessage*
        +popTx() ESP3DMessage*
        +clearRxQueue()
        +clearTxQueue()
        +enqueueTxByPriority(msg)
        +getRxMsgsCount() size_t
        +getTxMsgsCount() size_t
        #_rx_queue deque
        #_tx_queue deque
    }

    class ESP3DSocketClient {
        +begin() bool
        +end() void
        +handle() void
        +process(msg) void
        +flush() void
        +connect() bool
        +disconnect() void
        +stopAutoConnect() void
        +connectToServer() bool
        +readSocket() void
        +sendInitCommand() void
        +isConnected() bool
        +isRunning() bool
        +canSendData() bool
        +started() bool
        +resetTaskHandle() void
        -_state ESP3DSocketClientState
        -_socket int
        -_host char[64]
        -_port uint32_t
        -_started bool
        -_isRunning bool
        -_xHandle TaskHandle_t
        -_tx_mutex pthread_mutex_t
        -_rx_mutex pthread_mutex_t
        -_data char*
        -_buffer char*
        -_bufferPos size_t
        -_rxTimeout uint64_t
        -_lastDataReceived uint64_t
        -_lastPingTime uint64_t
        -_init_command_sent bool
        -_requires_explicit_connect bool
        -_consecutive_reset_count uint8_t
        -sendToSocket(data, len) bool
        -closeSocket() void
        -isEndChar(ch) bool
        -pushMsgToRxQueue(msg, size) bool
    }

    class ESP3DSocketClientState {
        <<enumeration>>
        disconnected
        connecting
        connected
        error
    }

    class ESP3DMessage {
        +data uint8_t*
        +size size_t
        +origin ESP3DClientType
        +target ESP3DClientType
        +authentication_level
        +request_id ESP3DRequest
        +type ESP3DMessageType
        +priority ESP3DMessagePriority
    }

    ESP3DClient <|-- ESP3DSocketClient
    ESP3DSocketClient --> ESP3DSocketClientState
    ESP3DSocketClient --> ESP3DMessage
```

---

## Máquina de estados de la conexión

El ciclo de vida de la conexión TCP está regido por el enum `ESP3DSocketClientState`. Las transiciones se controlan exclusivamente mediante el bucle de la tarea RX.

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / tarea creada

    disconnected --> connecting : connectToServer() llamado\n(WiFi STA listo + IP presente)
    disconnected --> disconnected : WiFi STA no listo\no sin IP todavía\n(espera de 5 s antes de reintentar)

    connecting --> connected : Handshake TCP correcto\n(select() escribible + SO_ERROR == 0)
    connecting --> disconnected : Handshake TCP fallido\no tiempo de espera agotado (10 s)\no _isRunning = false

    connected --> disconnected : recv() = 0 (FIN correcto)\no ECONNRESET / ENOTCONN / EPIPE\no tiempo de inactividad agotado (30 s)\no end() llamado

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        TCP_NODELAY activado
        Comando Init enviado ($I\n)
        Ping cada 10 s si está inactivo
        Cierre por inactividad tras 30 s
    end note

    note right of disconnected
        Espera progresiva por ECONNRESET: 3 s normal,
        10 s tras 3 restablecimientos consecutivos
        connectToServer() evita las
        llamadas prematuras a getaddrinfo()
    end note
```

---

## Flujo de datos

### Ruta RX: controlador CNC → mando CNC

```mermaid
sequenceDiagram
    participant CNC as Controlador CNC
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as Cola RX
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as Interfaz / Valores

    loop Cada ~10 ms (bucle de la tarea RX)
        readSocket->>lwIP: recv(fd, _data, 1024, 0) no bloqueante
        lwIP-->>CNC: (datos del flujo TCP)
        CNC-->>lwIP: Bytes de respuesta GCode
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: Ensamblar en _buffer\ndividir por \n o \r
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: interpretar respuesta
        GH->>UI: actualizar posiciones / estado
    end
```

### Ruta TX: mando CNC → controlador CNC

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / interfaz
    participant process as process(msg)
    participant TXQueue as Cola TX
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / BSD Socket
    participant CNC as Controlador CNC

    GH->>process: new ESP3DMessage (línea GCode)
    process->>TXQueue: enqueueTxByPriority(msg)\nprioridad alta → delante\nnormal → detrás
    loop Cada ~10 ms (state == connected)
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: Bucle de escritura de send()\nadmite envíos parciales\nEAGAIN hasta 5 s
        lwIP-->>CNC: bytes TCP
        handle->>handle: deleteMsg(msg)
    end
```

---

## Bucle de conexión autocurativo

La tarea RX (`esp3d_socket_client_rx_task`) nunca termina hasta que se llama a `end()`. Implementa internamente toda la lógica de reintentos y reconexión, sin necesidad de orquestación externa.

```mermaid
flowchart TD
    START([Inicio de la tarea]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- No --> EXIT([vTaskDelete self])
    CHECK_RUNNING -- Sí --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- No --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{¿Éxito?}
    CONNECT_OK -- Sí --> HANDLE
    CONNECT_OK -- No --> WAIT["Esperar 5 s\nIntervalos de 10 ms, comprueba _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- Sí --> READ[readSocket\nrecv + ensamblado de línea\nping + comprobación de inactividad]
    READ --> HANDLE[handle\nvaciar RX → cmds\nvaciar TX → socket]
    HANDLE --> SLEEP[esperar 10 ms]
    SLEEP --> CHECK_RUNNING
```

### Detalle de connectToServer()

```mermaid
flowchart TD
    A([Se llama a connectToServer]) --> B{¿Modo WiFi STA\ny IP local presente?}
    B -- No --> FAIL([return false])
    B -- Sí --> C[closeSocket si está abierto]
    C --> D{¿IPv4 simple?\ninet_aton}
    D -- Sí --> E[Omitir getaddrinfo\nsin heap, sin DNS]
    D -- No --> F[getaddrinfo\nresolución del nombre de host\nliberar el resultado de inmediato]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect devuelve EINPROGRESS]
    I --> J["bucle select (intervalos de 100 ms)\nhasta 10 s, comprueba _isRunning"]
    J --> K{¿Writable y SO_ERROR == 0?}
    K -- No / tiempo de espera --> FAIL2([closeSocket, devolver false])
    K -- Sí --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\nrestablecer las marcas de tiempo\nvaciar las colas TX / RX]
    M --> N[establecer server_status = T]
    N --> O[sendInitCommand\nencolar el comando de inicio en TX]
    O --> SUCCESS([devolver true])
```

---

## Keep-Alive y detección de inactividad

El módulo mantiene un watchdog de dos niveles para detectar conexiones TCP muertas que la pila lwIP no puede detectar por sí sola (por ejemplo, cortes de alimentación silenciosos en los que no se envía ningún TCP FIN/RST):

```mermaid
timeline
    title Connection health timeline (normal CNC auto-report every 200 ms)
    section Data flowing normally
        t+0s   : CNC sends status report
                 _lastDataReceived = now
                 _lastPingTime = now
    section Data stops
        t+10s  : No data for SOCKET_PING_INTERVAL_MS
                 send ping character
                 _lastPingTime = now
        t+10s+ : FluidNC responds with status
                 _lastDataReceived = now - connection healthy
    section Ping unanswered
        t+20s  : Still no data
                 send second ping
        t+30s  : SOCKET_INACTIVITY_TIMEOUT_MS reached
                 closeSocket
                 state = disconnected
                 server_status = ?
                 self-healing retry
```

| Constante | Valor | Propósito |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | Envía `?` si no se han recibido datos durante este intervalo |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | Cierra la conexión si después de los pings siguen sin recibirse datos |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | Vacía el búfer de línea incompleta (indicadores sin `\n`) |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | Tiempo máximo para reintentar un `send()` bloqueado (congestión TX de WiFi) |
| `RESET_BACKOFF_THRESHOLD` | 3 | Reinicios consecutivos antes de activar un backoff más largo |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | Backoff extendido para dejar que el servidor Telnet remoto cierre la sesión obsoleta |

---

## Ciclo de vida: begin() / end()

### Flujo de begin()

`begin()` es llamado por `ESP3DNetworkServices` tras un retraso de 650 ms una vez que WiFi STA obtiene una IP. También puede activarse directamente con el comando `[ESP134] ON`.

```mermaid
flowchart TD
    A([se llamó a begin]) --> LOCK{¿Bloqueo atómico de begin ya establecido?}
    LOCK -- Sí --> BUSY([return false])
    LOCK -- No --> END_PREV[fin: limpiar cualquier estado anterior]
    END_PREV --> CHK_OUTPUT{Cliente de salida configurado\n== socket_client?}
    CHK_OUTPUT -- No --> NOOP([return true, no-op])
    CHK_OUTPUT -- Sí --> CHK_ENABLED{esp3d_socket_client_on == ON?}
    CHK_ENABLED -- No --> SET_Q[set server_status = ?\nreturn true]
    CHK_ENABLED -- Sí --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- Sí --> SET_Q2[set server_status = ?\nreturn true]
    CHK_EXPLICIT -- No --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{¿host vacío?}
    CHK_HOST -- Sí --> SET_Q3[set server_status = ?\nreturn true]
    CHK_HOST -- No --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0?}
    CHK_PORT -- Sí --> SET_Q4[set server_status = ?\nreturn true]
    CHK_PORT -- No --> ALLOC_DATA[malloc _data 1025 bytes]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 bytes]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\n8192 bytes de pila\nNúcleo 0 / prioridad 5]
    SPAWN --> OK{pdPASS?}
    OK -- Sí --> SUCCESS([_isRunning = true, return true])
    OK -- No --> CLEANUP([free buffers, return false])
```

### Flujo de end()

`end()` es idempotente y seguro de llamar desde cualquier contexto de tarea, incluso desde la propia tarea RX (ruta de auto-llamada, p. ej. cuando `[ESP134] OFF` llega por el socket TCP).

```mermaid
flowchart TD
    A([se llamó a end]) --> SELF{¿Se llamó desde\nla tarea RX?\nselfCall}

    SELF -- Sí --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[Omitir shutdown y esperar\nno se puede unir a nuestra propia tarea]
    SKIP_WAIT --> CLEANUP

    SELF -- No --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{¿Socket abierto y\nstate == connected?}
    SHUTDOWN -- Sí --> SHUT[shutdown SHUT_RDWR\ndesbloquea el recv bloqueante en la tarea RX]
    SHUTDOWN -- No --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["Esperar hasta 2 s a que la tarea RX finalice\nIntervalos de 10 ms, _xHandle pasa a NULL"]
    WAIT --> EXITED{_xHandle == NULL?}
    EXITED -- Sí --> CLOSE[closeSocket]
    EXITED -- No --> FORCE["log_e: forzar eliminación\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([liberar _data\nliberar _buffer\nrestablecer puerto / host / estado])
```

> **Seguridad del mutex:** Los mutex se inicializan **una sola vez** en el constructor y se destruyen solo en el destructor. `begin()` y `end()` no deben reinicializarlos ni destruirlos — la tarea RX puede mantener un mutex mientras `end()` se ejecuta desde otro contexto, y `pthread_mutex_destroy()` sobre un mutex retenido provoca un interbloqueo (Interrupt WDT en CPU1).

---

## Enrutamiento de mensajes

Los bytes recibidos se ensamblan en líneas, se envuelven en `ESP3DMessage` y se enrutan según si el cliente del socket es el transporte de salida configurado:

| Condición | campo `target` | Efecto |
|---|---|---|
| El cliente del socket ES el cliente de salida | `ESP3DClientType::all_clients` | Difunde la respuesta a todos los consumidores (terminal serie, WebUI, etc.) — refleja el comportamiento del cliente serie |
| El cliente del socket NO es el cliente de salida | `ESP3DClientType::stream` | Enruta solo al host GCode, evitando un reenvío duplicado |

- **Nivel de autenticación:** se establece en `admin` — la LAN WiFi se trata como una red de confianza.
- **`request_id.id`:** se establece en el descriptor de archivos del socket para que el enrutador de comandos pueda correlacionar las respuestas.

### Política de expulsión de la cola RX

Cuando la cola RX está llena, el módulo expulsa (procesa) los mensajes antiguos para hacer sitio en lugar de descartar silenciosamente los datos entrantes:

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{¿addRxData tiene éxito?}
    B -- Sí --> OK([Hecho])
    B -- No - queue full --> C[Calcular bytes necesarios]
    C --> D{¿getRxMsgsCount > 0\ny liberado < necesario?}
    D -- Sí --> E[popRx mensaje más antiguo]
    E --> F[esp3dCommands.process\nmensaje expulsado]
    F --> D
    D -- No --> G{Reintentar addRxData}
    G -- Sí --> OK
    G -- No --> FAIL([deleteMsg, error de registro])
```

---

## Configuración

### Ajustes de NVS

| Índice de ajuste | Tipo | Descripción |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | Bandera de activación: `1` = ON, `0` = OFF |
| `esp3d_socket_client_address` | `string` (máx. 63 caracteres) | Dirección IP o nombre de host del controlador CNC de destino |
| `esp3d_socket_client_port` | `uint32_t` | Puerto TCP de destino (normalmente 23 para Telnet / FluidNC) |

Los ajustes se leen de NVS mediante `ESP3DSettings` en cada llamada a `begin()`. Pueden modificarse en tiempo de ejecución desde la pantalla de ajustes (`settings_list_screen`) o con los comandos `[ESP134]`, y surten efecto en la siguiente llamada a `connect()`.

### Constantes de tiempo de compilación (`tasks_def.h`)

| Constante | Valor típico | Descripción |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 bytes | Pila de la tarea RX — mayor que la del servidor de sockets (4096) porque `getaddrinfo()`/DNS necesita ~3–4 KB de profundidad de pila de lwIP |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | Prioridad de la tarea de FreeRTOS (compartida con el servidor de sockets) |
| `ESP3D_SOCKET_TASK_CORE` | 0 (Core 0) | Fijada al Core 0; LVGL/UI se ejecuta en el Core 1 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 bytes | Límites de bytes de las colas de TX y RX |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 ms | Retardo antes de que se llame a `begin()` después de que WiFi STA obtenga una IP |

### Bandera de función de compilación

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

Cuando está en `ON`, `cmake/sanity_check.cmake` prohíbe que `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` y `WS_CLIENT_SERVICE` estén activos simultáneamente. Consulte [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) para ver la matriz completa de compatibilidad.

---

## Referencia de la API

### Interfaz pública (`ESP3DSocketClient`)

| Método | Descripción |
|---|---|
| `begin()` | Lee los ajustes, asigna búferes y crea la tarea RX. La llaman `ESP3DNetworkServices` o `[ESP134] ON`. Devuelve `true` en caso de éxito o una operación vacía configurada. Un indicador atómico evita la reentrada concurrente. |
| `end()` | Cierra la conexión, detiene la tarea RX y libera todos los búferes. Es idempotente. Es seguro desde cualquier contexto de tarea, incluida la propia tarea RX. |
| `handle()` | Vacía un mensaje RX → `esp3dCommands`; vacía un mensaje TX → socket. **Diseño de un único llamador:** debe llamarse solo desde el bucle de la tarea RX. |
| `process(msg)` | Encola un mensaje saliente en la cola TX (consciente de la prioridad). Lo llama el enrutador de comandos para reenviar GCode al controlador CNC. |
| `flush()` | Operación vacía (compatibilidad de API con `ESP3DClient`). El TX se vacía en `handle()`. |
| `connect()` | Limpia `_requires_explicit_connect` y llama a `begin()`. Se activa con `[ESP134] ON`. |
| `disconnect()` | Llama a `end()` y establece `server_status = '?'`. Se activa con `[ESP134] OFF`. |
| `stopAutoConnect()` | Detiene cualquier conexión activa y establece `_requires_explicit_connect = true`. Se llama desde `wifi_scan_screen` cuando cambia el SSID/contraseña para evitar la reconexión automática a una red incorrecta. |
| `connectToServer()` | Resuelve el host (ruta rápida IPv4 mediante `inet_aton`, con alternativa `getaddrinfo`), crea un socket no bloqueante y espera el handshake TCP con intervalos de select de 100 ms. Interno: se llama desde el bucle de la tarea RX. |
| `readSocket()` | `recv()` → ensamblado de líneas → `pushMsgToRxQueue`. También gestiona el ping de keep-alive y el tiempo de espera por inactividad. Interno. |
| `sendInitCommand()` | Encola el comando de inicialización del manejador de GCode (p. ej. `$I\n`) una vez por conexión TCP para desencadenar la identificación del firmware. Interno. |
| `isConnected()` | `true` cuando `_state == ESP3DSocketClientState::connected`. |
| `isRunning()` | `true` mientras el bucle de la tarea RX deb seguir en ejecución. |
| `canSendData()` | `true` cuando está iniciada, conectada y el fd del socket es válido. |
| `started()` | `true` entre un `begin()` correcto y el siguiente `end()`. |
| `resetTaskHandle()` | La llama la tarea RX inmediatamente antes de `vTaskDelete(NULL)` para anular `_xHandle`. |

### Singleton global

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

Definido en `esp3d_socket_client.cpp`. Referenciado por:
- `ESP3DNetworkServices` — llama a `begin()` / `end()` en las transiciones de red
- Manejador del comando `[ESP134]` — para `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` — llama a `stopAutoConnect()` al cambiar el SSID/contraseña
- `settings_list_screen` — lee `host()` / `port()` para mostrarlos

---

## server_status Observable

El cliente de socket escribe en `ESP3DValuesIndex::server_status` para controlar el indicador de conexión en la interfaz:

| Valor | Establecido por | Significado |
|---|---|---|
| `"T"` | `connectToServer()` | **Intentando** — enlace TCP activo, en espera de la identificación del firmware (respuesta `$I`) |
| `"C"` | Manejador de GCode | **Conectado** — firmware identificado, totalmente operativo |
| `"?"` | `begin()` / `end()` / rutas de error | **Desconocido / desconectado** — sin conexión activa, o en espera de configuración |

Consulte [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para conocer el ciclo de vida completo del estado en todos los transportes.

---

## Cambios en a14

- **Respuestas propias enviadas de inmediato.** Los mensajes recibidos pasan por `processRxMsg()`, y `process()` llama primero a `sendOwnAnswer()`: una respuesta larga a un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se escribe de inmediato en lugar de desbordar la cola TX. La escritura en el transporte se ha extraído en `writeTxMsg()`, compartida con el vaciado TX de `handle()`.
- **Admisión con poca memoria y líneas perdidas.** Cada línea recibida pasa primero por `rxAdmit()` (una línea rechazada se descarta deliberadamente); los fallos de asignación llaman a `esp3d_rx_line_lost()`, y una línea que no se envía a la CNC llama a `esp3d_tx_line_lost()` (su `ok` nunca llegará, S21). Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Ping de tiempo real simple.** El keepalive `?` se envía como un único byte sin `\n`: con un salto de línea, el controlador elimina el `?` y responde a la línea vacía restante con un `ok` / `error:1` que el host gcode interpretó como la respuesta a su propio comando pendiente (S20, desincronización del flujo).
- Un error de escritura ya no establece `_isRunning = false` directamente: `readSocket()` detecta la conexión rota en el siguiente `recv()`.
- Los registros de depuración muestran una copia imprimible de los bytes enviados a la CNC (los bytes no imprimibles como `\xNN`) y su origen.
- `server_status` / `connection_status` de las capas de red siguen a `ESP3DNetwork::radioIsCncLink()` ([network.md](network.md)); la pantalla de estado de la conexión puede recurrir al escaneo de servidores cuando el servidor guardado no se alcanza en 20 s ([connection_status_screen.md](connection_status_screen.md)).

---

## Integración con otros módulos

```mermaid
graph LR
    subgraph Uses["El módulo depende de"]
        NETSVC[ESP3DNetworkServices\ninicio / fin del ciclo de vida]
        WIFI[ESP3DWifiClient\nprotección de getLocalIp]
        NET[ESP3DNetwork\nprotección de getMode]
        SETTINGS[ESP3DSettings\nlecturas NVS]
        CMDS[esp3dCommands\nenruta mensajes]
        GH[GCodeHandlerService\ncomando de inicio]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["El módulo controla"]
        GCODE_HOST[GCodeHostService\ntransmisión de la tarea]
        UI_SCREENS[Pantallas de UI\nconnection_status\nsettings_list]
    end

    NETSVC --> SC
    WIFI --> SC
    NET --> SC
    SETTINGS --> SC
    CMDS --> SC
    GH --> SC
    VALUES --> SC
    HAL --> SC

    SC --> GCODE_HOST
    SC --> VALUES
    VALUES --> UI_SCREENS
```

| Módulo | Interacción |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | Llama a `begin()` después de obtener la IP de WiFi (aplazamiento de 650 ms); llama a `end()` al cerrar la red |
| [`ESP3DWifiClient`](wifi.md) | `getLocalIp()` se comprueba en `connectToServer()` para evitar un `getaddrinfo()` prematuro antes de que lwIP esté listo |
| [`ESP3DNetwork`](network.md) | `getMode()` se comprueba para confirmar que el modo STA de WiFi está activo antes de intentar la conexión TCP |
| [`ESP3DSettings`](settings.md) | Lecturas de NVS de la dirección del host, el puerto y el indicador de activación durante `begin()` |
| [`esp3dCommands`](esp3d_commands.md) | Recibe las respuestas CNC ya analizadas mediante `process()`; `getOutputClient()` determina el alcance de la difusión del mensaje |
| [`GCodeHandlerService`](gcode_host.md) | Proporciona `getInitCommand()` para el apretón de manos posterior a la conexión; `resetStartupCommandsSent()` reinicia la secuencia de inicio al reconectar |
| [`GCodeHostService`](gcode_host.md) | Envía líneas GCode al cliente de socket mediante `process()`; con control de flujo por la máquina de estados de transmisión de GCode |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` controla el indicador de conexión de la interfaz |
| [`connection_status_screen`](connection_status_screen.md) | Se suscribe a `server_status` para mostrar el estado del transporte en la interfaz |
| [`settings_list_screen`](settings_settings_list_screen.md) | Lee el host/puerto de los ajustes y llama a `stopAutoConnect()` cuando cambian |

---

## Consideraciones de memoria

Este módulo sigue las reglas de memoria de ESP32 de todo el proyecto (consulte [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)):

- **Búferes dinámicos:** Dos llamadas a `malloc()` en `begin()`, de 1025 bytes cada una — `_data` (destino bruto de `recv()`) y `_buffer` (acumulador del ensamblado de líneas). Ambas se comprueban para detectar fallos, con registro del montón libre y del bloque libre más grande.
- **Límites de bytes de las colas:** Las colas de TX y RX están limitadas a `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` (2048 bytes) para acotar la reserva de montón en el peor de los casos.
- **Tamaño de la pila:** 8192 bytes, frente a 4096 del servidor de socket. El espacio adicional es necesario porque `getaddrinfo()` / la resolución DNS utiliza ~3–4 KB de profundidad de pila interna de lwIP.
- **Ruta rápida para IP simples:** Se intenta `inet_aton()` antes que `getaddrinfo()`. Para direcciones IP directas (el destino Telnet de CNC habitual), esto evita por completo toda asignación en el montón y la ida y vuelta de DNS.
- **Resultado de `getaddrinfo()`:** Se libera inmediatamente después de copiar la dirección resuelta — ninguna referencia al montón sale del camino de conexión.
- **Sin asignación en la ruta crítica:** `readSocket()` reutiliza `_data` y `_buffer` asignados estáticamente en cada iteración de recv.

## Concurrencia y seguridad de hilos

| Recurso | Mecanismo de protección |
|---|---|
| `_tx_queue` | `_tx_mutex` (mutex no recursivo de pthread, inicializado en el constructor y destruido en el destructor) |
| `_rx_queue` | `_rx_mutex` (mismo patrón) |
| fd de `_socket` | Se invalida a `FREE_SOCKET_HANDLE` **antes** de `close()`. `sendToSocket()` revalida el fd en cada iteración del bucle para detectar un cierre concurrente provocado por `end()` o por el cierre de WiFi |
| Reentrada en `begin()` | `std::atomic_flag` — el RAII `BeginLockRelease` garantiza que el flag se limpie en todas las rutas de salida |
| `_isRunning` | Escrito por `end()` y leído por el bucle de la tarea RX; booleano de un solo bit; la lectura es atómica en todos los objetivos ESP32 |
| `_state` | Escrito solo por la tarea RX; leído desde otras tareas únicamente para mostrar el estado (el valor es de 8 bits y las lecturas son seguras desde el punto de vista observacional para fines de visualización) |

> **Diseño de un único llamante:** `handle()`, `readSocket()` y `sendToSocket()` se llaman exclusivamente desde la tarea RX. Esto elimina la necesidad de un mutex de escritura en la ruta de vaciado de TX y garantiza que los bytes de GCode de dos mensajes nunca se intercalen en el medio de transmisión.

---

## Documentación relacionada

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo de vida del estado de conexión en todos los transportes y valores de `server_status`
- [`gcode_host.md`](gcode_host.md) — Arquitectura del servicio host de GCode y secuencia de inicio
- [`serial_client.md`](serial_client.md) — Transporte serie (el patrón de ping/inactividad está reflejado aquí)
- [`socket_server.md`](socket_server.md) — Transporte TCP contraparte del lado servidor (mutuamente excluyente con este módulo)
- [`websocket_client.md`](websocket_client.md) — Transporte WebSocket (alternativa al cliente de socket; también mutuamente excluyente)
- [`network.md`](network.md) — Orquestador de red y gestión del modo de radio
- [`wifi.md`](wifi.md) — Ciclo de vida de WiFi STA/AP
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Compatibilidad de funciones y modelo de SKU WiFi/CNC
