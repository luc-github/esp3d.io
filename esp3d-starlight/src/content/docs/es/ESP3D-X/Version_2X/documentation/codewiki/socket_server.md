---
title: "Módulo Socket Server"
---

# Módulo Socket Server

## Introducción

El módulo **socket_server** (`main/modules/socket_server/`) implementa un servidor de socket TCP pasivo que acepta conexiones entrantes de herramientas externas —normalmente un terminal en el PC, un script anfitrión o un cliente de depuración— y retransmite los comandos GCode al firmware de la CNC mientras envía las respuestas del firmware de vuelta a todos los clientes conectados.

Es el **opuesto especular** del módulo [socket_client](socket_client.md): el socket client se conecta salientemente a un controlador CNC remoto a través de WiFi, mientras que el socket server *escucha* y permite que los clientes remotos se conecten. Solo uno de estos dos transportes puede estar activo en una compilación concreta del firmware; consulte [Restricciones de compilación](#restricciones-de-compilación).

El servidor expone una **interfaz TCP clásica estilo telnet**: líneas de texto sin formato de entrada y respuestas de texto sin formato de salida. Admite hasta **dos clientes simultáneos**, E/S sin bloqueo, autenticación opcional por sesión y una política de reintentos EAGAIN acotada, diseñada para los búferes TX de WiFi congestionados del ESP32.

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph "WiFi Stack (lwIP)"
        LS[Socket de escucha<br/>SOCK_STREAM / O_NONBLOCK]
        C0[Socket de cliente 0<br/>TCP_NODELAY]
        C1[Socket de cliente 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [Tarea de FreeRTOS]"
        GC[getClient<br/>bucle de accept]
        RS[readSockets<br/>bucle de recv]
        HL[handle<br/>vaciar colas RX / TX]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(Cola RX)]
        TXQ[(Cola TX)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "Plataforma principal"
        CMD[esp3dCommands<br/>despacho de comandos]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>puerto / encendido-apagado]
        AUTH[esp3dAuthenthicationService<br/>gestión de sesiones]
    end

    LS -->|accept| GC
    GC --> C0
    GC --> C1
    C0 -->|recv| RS
    C1 -->|recv| RS
    RS -->|pushMsgToRxQueue| RXQ
    RXQ -->|popRx| HL
    HL -->|process| CMD
    CMD -->|process| TXQ
    TXQ -->|popTx| HL
    HL -->|sendToSocket| C0
    HL -->|sendToSocket| C1
    GC <--> CI
    RS <--> CI
    HL <--> CI
    CMD --> VAL
    HL --> VAL
    SET -->|begin| ESP3DSocketServer
    AUTH <-->|session| CI
```

---

## Estructura de componentes

### `ESP3DSocketInfos` (struct)

Definida en `esp3d_socket_server.h`. Existe una instancia **por ranura de cliente** en la matriz `_clients[]`.

| Campo | Tipo | Descripción |
|---|---|---|
| `socket_id` | `int` | Descriptor de archivo del socket lwIP; `FREE_SOCKET_HANDLE` (-1) cuando la ranura está vacía |
| `source_addr` | `struct sockaddr_storage` | Dirección IP y puerto del cliente capturados en el momento de `accept()` |
| `session_id` | `char[25]` | Token de sesión de autenticación *(solo presente cuando `ESP3D_AUTHENTICATION_FEATURE` está habilitado)* |

### `ESP3DSocketServer` (class)

Hereda de [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), que proporciona la infraestructura de encolado de mensajes de doble deque (RX/TX).

**Constantes de capacidad:**

| Constante | Valor | Significado |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Clientes TCP simultáneos máximos |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | Fuerza el vaciado de una línea parcial si no llega un salto de línea dentro de esta ventana |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | Tiempo máximo para reintentar un `send()` bloqueado antes de abandonar |

**Miembros privados principales:**

| Miembro | Tipo | Descripción |
|---|---|---|
| `_listen_socket` | `int` | Socket principal del servidor (no bloqueante); -1 cuando está cerrado |
| `_clients[2]` | `ESP3DSocketInfos[]` | Matriz de ranuras de cliente |
| `_data` | `char*` | Búfer de recepción en bruto compartido (`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` bytes) |
| `_buffer` | `char**` | Búferes de ensamblado de líneas por cliente (2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`) |
| `_port` | `uint32_t` | Puerto TCP leído de los ajustes NVS en `begin()` |
| `_started` | `bool` | Cierto después de que `begin()` se completa con éxito y la tarea está en ejecución |
| `_isRunning` | `bool` | Controla el bucle principal de la tarea RX; se establece en `false` con `end()` |
| `_xHandle` | `TaskHandle_t` | Identificador de la tarea de FreeRTOS; `NULL` cuando la tarea ha finalizado |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | Mutex de protección de las colas (creados en `begin()`, destruidos en `end()`) |

---

## Ciclo de vida

```mermaid
stateDiagram-v2
    [*] --> Idle : constructor / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : tarea creada, socket vinculado
    Starting --> Idle : fallo de asignación o de vinculación (reversión)
    Running --> Running : getClient / readSockets / handle  [bucle cada 10 ms]
    Running --> Stopping : se invoca end()
    Stopping --> Idle : mutex destruidos, búferes liberados
    Idle --> Starting : begin() de nuevo
```

### `begin()`

1. Lee `esp3d_socket_on` de NVS; si está en **OFF**, devuelve `true` inmediatamente (`_started` permanece en `false`).
2. Fija el tamaño máximo de la cola RX en **4096 bytes**.
3. Crea `_rx_mutex` y `_tx_mutex` (pthreads).
4. Lee `esp3d_socket_port` de NVS en `_port`.
5. Asigna `_data` (búfer de lectura sin procesar) y `_buffer[0..1]` (búferes de ensamblado de líneas). Si alguna asignación falla, se revierte toda la asignación.
6. Crea `esp3d_socket_rx_task` fijada a `ESP3D_SOCKET_TASK_CORE`.
7. Establece el estado de `esp3dXValues` en `"X"` (escuchando, sin clientes).

### `end()`

Gestiona tanto la ruta de llamada externa normal como una autollamada desde dentro de la tarea RX (ruta de fallo de inicio):

1. Establece `_isRunning = false` para indicar al bucle de la tarea que salga.
2. Cierra todos los sockets de clientes (`closeAllClients()`), lo que desbloquea de inmediato cualquier bucle de reintento EAGAIN bloqueado de `sendToSocket()`.
3. Vacía las colas RX y TX.
4. Elimina todas las sesiones de autenticación de `socket_server` (si la función está activada).
5. Espera hasta **1000 ms** a que el identificador de la tarea RX sea `NULL`; si no lo es, la elimina a la fuerza.
6. Destruye ambos mutex y deja sus punteros a NULL en la clase base.
7. Cierra el socket de escucha.
8. Libera `_data` y `_buffer`.
9. Establece el estado en `"."` (detenido).

---

## Tarea de FreeRTOS

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

Fijada a `ESP3D_SOCKET_TASK_CORE`, pila `ESP3D_SOCKET_TASK_SIZE`, prioridad `ESP3D_SOCKET_TASK_PRIORITY`.

```mermaid
flowchart TD
    A[esp3d_socket_rx_task inicio] --> B[startSocketServer]
    B -->|fallo| Z[fin + vTaskDelete]
    B -->|éxito| C{¿Se está ejecutando?}
    C -->|sí| D[getClient]
    D --> E[readSockets]
    E --> F[handle]
    F --> G[esperar 10 ms]
    G --> C
    C -->|no| Z
```

**`startSocketServer()`** realiza:
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — crea el socket TCP
- `fcntl(O_NONBLOCK)` — no bloqueante, para que `accept()` nunca detenga el bucle
- `bind()` a `INADDR_ANY : _port`
- `listen()` con backlog 1

---

## Flujo de conexión de clientes

```mermaid
sequenceDiagram
    participant Remote as Cliente TCP remoto
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN (conexión)
    Server->>Server: accept() - nuevo fd de socket
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: set socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv() - búfer de ensamblado de línea
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: datos de respuesta

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: establecer socket_server_status = "X" (si es el último cliente)
```

### Autenticación (opcional)

Cuando `ESP3D_AUTHENTICATION_FEATURE` está habilitado:

- **El primer mensaje** de un nuevo cliente **debe** incluir `pwd=<password>` como parámetro.
- La contraseña es evaluada por `esp3dAuthenthicationService.getAuthenticatedLevel()`.
- Si tiene éxito: se crea un ID de sesión de 24 caracteres, se almacena en `client->session_id` y se inserta un registro de sesión en el servicio de autenticación.
- Si falla: se devuelve `ERROR_MSG` y el mensaje se **descarta** (el socket permanece abierto para reintentarlo).
- Los mensajes posteriores usan el registro de sesión en caché; no se repite la comprobación de la contraseña.
- Las sesiones se limpian en `closeSocket()` y en `end()`.

Cuando `ESP3D_AUTHENTICATION_FEATURE` está **deshabilitado**, cada mensaje recibe automáticamente `ESP3DAuthenticationLevel::admin`.

Para conocer el ciclo de vida completo de la autenticación, consulte [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Flujo de datos

### Ruta RX (de la recepción al despacho de comandos)

```mermaid
flowchart LR
    subgraph "lwIP / WiFi"
        NET[Bytes de red]
    end
    subgraph "readSockets()"
        RECV["recv() en _data"]
        LA["Ensamblado en líneas en _buffer[s]"]
        FLUSH["Vaciado por tiempo de espera (1500 ms)"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[Comprobación de autenticación / búsqueda de sesión]
        BUILD["Construir ESP3DMessage<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - cola de RX]
        EVICT["Eliminar mensajes antiguos si está llena<br/>(procesar primero y volver a intentarlo)"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar O búfer lleno| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|cola llena| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**Delimitación de líneas:** Los caracteres se acumulan en `_buffer[s]` hasta que se detecta `'\n'` o `'\r'` (`isEndChar()`) o hasta que el búfer está lleno (`ESP3D_SOCKET_RX_BUFFER_SIZE`). Un tiempo de espera de inactividad de 1500 ms también provoca un vaciado, lo que garantiza que no se pierdan comandos parciales.

### Ruta TX (envío de la respuesta)

```mermaid
flowchart LR
    CMD2[esp3dCommands / host GCode]
    TXQ2[Cola TX]
    ROUTE{request_id.id}
    ALL[difusión a todos los clientes]
    ONE[unicast al socket coincidente]
    SEND[sendToSocket]

    CMD2 -->|procesar msg| TXQ2
    TXQ2 -->|popTx en handle| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**Detalles internos de `sendToSocket()`:**
- Itera hasta que se escriben los `len` bytes.
- Con `EAGAIN`/`EWOULDBLOCK` (búferes TX de WiFi llenos): duerme `ESP3D_MINIMAL_WAIT` ms por cada reintento, con un **límite de 5000 ms**. Superado el límite, se abandona el envío y se devuelve `false`.
- Antes de cada reintento, vuelve a validar que el fd del socket sigue perteneciendo a un hueco de cliente, lo que evita escribir en un descriptor de archivos reutilizado tras un `closeAllClients()` concurrente.
- Si `send()` devuelve 0, se trata como un error fatal del flujo.

---

## Valores de estado

El servidor informa de su estado mediante el observable `ESP3DValuesIndex::socket_server_status` (consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)):

| Token de estado | Significado |
|---|---|
| `"."` | Servidor no iniciado (desactivado o después de `end()`) |
| `"X"` | Escuchando, sin clientes conectados |
| `"S"` | Al menos un cliente conectado |
| `"F"` | Fallo de autenticación en el último intento de conexión |

[connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) se suscribe a este valor para mostrar el estado del servidor en la interfaz.

---

## Ajustes

Ambos ajustes están gestionados por `ESP3DSettings` y almacenados en NVS.

| Índice de ajuste | Tipo | Descripción |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | `ESP3DState::on` para activar el servidor; cualquier otro valor omite `begin()` |
| `esp3d_socket_port` | `uint32_t` | Puerto TCP al que se vincula el servidor (normalmente 23 para el acceso estilo telnet) |

Estos ajustes se pueden editar desde la interfaz mediante la pantalla de lista de ajustes (`onServerPortClick` / `onServerAddressClick`). Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) para conocer el flujo de la interfaz.

---

## Restricciones de compilación

El servidor de sockets está protegido por la opción de CMake `SOCKET_SERVER_SERVICE` y está sujeto a las reglas de exclusión mutua aplicadas en `cmake/sanity_check.cmake`.

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|prohibido con| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|prohibido con| SSDP[SSDP_SERVICE]
    SSrv -->|prohibido con| WEB[WEBUI_SERVER]
    SSrv -->|prohibido con| WSS[WS_SERVER_SERVICE]
    SSrv -->|prohibido con| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|es incompatible con| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — dos transportes TCP WiFi concurrentes exceden la DRAM disponible en esta placa.
- **WiFi + Bluetooth** — restricción de hardware; sin PSRAM en la placa de destino.

En la compilación predeterminada del mando CNC PiBot, `SOCKET_SERVER_SERVICE` está en **OFF** (en su lugar están activos WebUI + SSDP). Actívelo solo cuando se use el mando como punto final telnet sin una interfaz web.

Consulte `docs/features/feature_resource_matrix.md` para ver la matriz completa de compatibilidad.

---

## Distribución de la memoria

Todos los búferes se asignan en el heap en `begin()` y se liberan en `end()` con reversión completa ante cualquier fallo parcial.

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` se utiliza específicamente para la matriz de punteros `_buffer`, de modo que el bucle de reversión en `begin()` pueda llamar de forma segura a `free(_buffer[s])` sobre ranuras no inicializadas (se garantiza que son `NULL`). Para obtener orientación sobre las restricciones de memoria del ESP32, consulte `docs/guides/esp32_memory_constraints.md`.

---

## Modelo de concurrencia

```mermaid
graph TD
    subgraph "Core 1 - tarea LVGL"
        UI[Callbacks de la interfaz / escrituras de ajustes]
    end
    subgraph "Core ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph Recursos compartidos
        RXQ_S[(Cola RX - _rx_mutex)]
        TXQ_S[(Cola TX - _tx_mutex)]
        SESS[Lista de sesiones de autenticación - _sessions_mutex]
        VALS[esp3dXValues - mutex interno]
    end

    UI -->|lectura/escritura de ajustes| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[Contextos de despacho de comandos] --> TXQ_S
    CMD_CTX --> SESS
```

- **Las colas RX y TX** están protegidas por mutex de pthread dedicados, registrados en la clase base mediante `setRxMutex()` / `setTxMutex()`.
- **La lista de sesiones de autenticación** está protegida por el `_sessions_mutex` interno de `esp3dAuthenthicationService`.
- **`esp3dXValues`** tiene su propio mutex interno; se puede llamar a `set_value()` de forma segura desde cualquier tarea.
- `_clients[]`, `_data` y `_buffer` **solo se accede a ellos desde la tarea RX**; no se necesita ningún bloqueo externo para ellos.
- `end()` espera a que la tarea RX termine (hasta 1000 ms) **antes** de destruir los mutex y liberar los búferes, lo que evita los errores de uso tras la liberación.

---

## Relaciones con otros módulos

| Módulo | Relación |
|---|---|
| [socket_client.md](socket_client.md) | Transporte hermano — mutuamente excluyentes en tiempo de compilación; el cliente inicia la conexión saliente, el servidor acepta conexiones entrantes |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | La clase base `ESP3DClient` proporciona colas de mensajes de doble deque y utilidades de mutex |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | En última instancia recibe los comandos encaminados desde la cola RX del servidor mediante `esp3dCommands` |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Flujo de streaming que produce mensajes TX dirigidos a fds de socket concretos |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Creación, búsqueda y cierre de sesión por cada cliente conectado |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` se suscribe a `socket_server_status`; `settings_list_screen` edita los ajustes de puerto/activación |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Transporte alternativo basado en WebSocket; no puede coexistir con el servidor de sockets en la misma compilación |
| `docs/features/feature_resource_matrix.md` | Matriz completa de compatibilidad de transporte WiFi / CNC y contabilidad de tickets de recursos |
| `docs/guides/esp32_memory_constraints.md` | Orientación sobre la fragmentación del heap, relevante para la estrategia de asignación con múltiples búferes |

---

## Referencia de API

### Métodos públicos

| Método | Descripción |
|---|---|
| `bool begin()` | Lee los ajustes, asigna recursos y crea la tarea. Devuelve `true` en caso de éxito o cuando el servidor está deshabilitado de forma intencionada. |
| `void end()` | Señaliza la salida de la tarea, cierra todos los sockets, destruye los mutex y libera los búferes. Es seguro llamarlo desde cualquier tarea, incluida la propia tarea RX. |
| `void handle()` | Vacía un mensaje RX (hacia `esp3dCommands`) y un mensaje TX (hacia los sockets). Se llama cada 10 ms desde la tarea RX. |
| `void process(ESP3DMessage* msg)` | Encola un mensaje saliente según su prioridad; llama a `flush()` después de encolar. |
| `void flush()` | No hace nada (se conserva por compatibilidad de API con `ESP3DClient`). |
| `bool startSocketServer()` | Crea, vincula y queda a la escucha en el socket TCP. La tarea RX la llama una sola vez. |
| `bool getClient()` | Acepta una conexión pendiente, la configura (no bloqueante, TCP_NODELAY) y envía el mensaje de bienvenida. |
| `void readSockets()` | `recv` no bloqueante en todos los sockets de cliente activos; ensambla las líneas en búferes por cliente. |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | Comprueba la autenticación y encola una línea recibida completa en la cola RX. |
| `uint clientsConnected()` | Devuelve el número de ranuras de cliente activas en este momento. |
| `bool isConnected()` | Devuelve `true` si hay al menos un cliente conectado. |
| `bool isRunning()` | Devuelve `true` mientras el bucle de la tarea esté activo. |
| `bool started()` | Devuelve `true` tras un `begin()` correcto. |
| `uint32_t port()` | Devuelve el puerto TCP configurado actualmente. |
| `ESP3DSocketInfos* getClientInfos(uint index)` | Devuelve un puntero a la estructura de información del cliente de la ranura `index`, o `nullptr` si la ranura está vacía. |
| `void closeAllClients()` | Cierra todos los sockets de cliente activos (lo llama `end()` y en el cierre forzado). |
| `void resetTaskHandle()` | Establece `_xHandle = NULL`; la tarea RX lo llama inmediatamente antes de `vTaskDelete(NULL)`. |

---

## Macros de tiempo de compilación

| Macro | Predeterminado | Efecto |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Número máximo de clientes TCP simultáneos |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *(no definido)* | Defínalo para suprimir el banner de bienvenida que se envía al conectar un cliente |
| `ESP3D_AUTHENTICATION_FEATURE` | en tiempo de compilación | Habilita la autenticación por sesión basada en contraseña |
| `KEEPALIVE_IDLE` | `5` | Segundos de inactividad del keep-alive TCP (definido; la llamada a `setsockopt` aún no se aplica) |
| `KEEPALIVE_INTERVAL` | `5` | Segundos de intervalo del keep-alive TCP (reservado para uso futuro) |
| `KEEPALIVE_COUNT` | `1` | Número de reintentos del keep-alive TCP (reservado para uso futuro) |

---

## Cambios de a14

- **Nivel comprobado en cada línea** (no solo en la primera de la sesión): una sesión válida reinicia su tiempo de espera por inactividad (`[ESP510]STREAM=`); si la sesión desaparece (tiempo de espera, cierre de sesión, contraseña incorrecta), el cliente vuelve a ser invitado, y un nuevo `pwd=` abre una nueva sesión en lugar de descartar todas las líneas hasta la reconexión. Un invitado solo puede enviar comandos ESP (cada uno comprueba su propio nivel; así es como inicia sesión o lee `[ESP500]`); las demás líneas reciben el mismo texto de rechazo que ESP3D.
- **Filtrado saliente (X7).** Los datos de difusión (flujo de la máquina, registros) van solo a los clientes autenticados que no estén inactivos más allá del tiempo de espera del flujo; una respuesta dirigida al cliente siempre pasa. El estado del filtrado se establece antes de procesar la línea. `revoke()` atiende `[ESP500]LOGOUT`.
- **Respuestas propias enviadas al instante** (`processRxMsg()` / `sendOwnAnswer()`); las líneas de registro del backend de registro de telnet nunca toman esa ruta directa, permanecen encoladas y no bloquean.
- **Descarte de observador.** Cuando el cliente de telnet no puede seguir el ritmo, se descartan copias (pierde el observador, nunca el sistema), con un aviso limitado en frecuencia (uno por segundo con un contador; la marca de tiempo se actualiza antes de registrar, ya que con el backend de registro de telnet el aviso vuelve a entrar a través de `process()`), sin `esp3d_log_e` y sin trabajo adicional para la tarea CNC que llama.
- `socket_server_status` (`S` cliente, `X` ninguno, `F` autenticación fallida, `.` detenido) existe ahora en las definiciones de valores, por lo que sus actualizaciones ya no fallan ([values.md](values.md)).

Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) y [authentication.md](authentication.md).

---

## Limitaciones conocidas y notas de diseño

- **`SO_REUSEADDR` comentado** — la solución alternativa para "address already in use" tras un reinicio rápido está comentada, con una referencia a la incidencia `#6394` de ESP-IDF. Un ciclo rápido `end()` → `begin()` puede experimentar una breve ventana de puerto no disponible según el estado TIME_WAIT de lwIP.
- **Keep-alive TCP no aplicado** — las constantes `KEEPALIVE_*` están definidas, pero faltan las llamadas correspondientes a `setsockopt(SO_KEEPALIVE, ...)`. Los clientes obsoletos se detectan solo cuando `recv()` o `send()` falla o devuelve 0.
- **Semántica de difusión** — un mensaje TX con `request_id.id == 0` se envía a **todos** los clientes conectados. El host GCode establece el fd de socket correcto en `request_id` para que las respuestas sean unidifusión; las confirmaciones de los comandos `[ESP...]` pueden enviarse por difusión según su origen.
- **Evicción de cola al estar llena la RX** — cuando la cola RX está llena, los mensajes más antiguos se procesan de inmediato con `esp3dCommands` en lugar de descartarse, lo que preserva el orden de los comandos bajo contrapresión a costa de una latencia adicional en la ruta de procesamiento.
- **Solo IPv4** — el servidor vincula únicamente `AF_INET` / `INADDR_ANY`. IPv6 no tiene compatibilidad.
