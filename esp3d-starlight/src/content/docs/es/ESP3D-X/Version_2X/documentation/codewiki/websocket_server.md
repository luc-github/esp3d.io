---
title: "Módulo del servidor WebSocket"
---

# Módulo del servidor WebSocket

El módulo `websocket_server` proporciona al mando CNC ESP3D-X dos endpoints WebSocket independientes alojados en el mismo puerto HTTP. Es un transporte **del lado del servidor**, distinto del [websocket_client.md](websocket_client.md) saliente que se utiliza para la conectividad CNC. Juntos, los dos endpoints permiten que una WebUI remota basada en navegador y herramientas externas (utilidades de PC, gestores de archivos) se comuniquen con el mando CNC de forma simultánea a través de WiFi.

> **Protección de compilación:** los dos servicios se controlan de forma independiente mediante marcas de compilación.
> - `ESP3D_WEBUI_SERVER_FEATURE` → habilita `ESP3DWebUiService` (`/ws`)
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → habilita `ESP3DWsDataService` (`/wsdata`)
>
> Ambos requieren que WiFi y el servidor HTTP (`ESP3DHttpService`) estén en ejecución. Consulte [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) para conocer las restricciones de compatibilidad entre funcionalidades.

---

## Descripción general de la arquitectura

```
ESP3DHttpService (esp_httpd)
  │
  ├── /ws    URI handler ──► ESP3DWebUiService   (subprotocol: webui-v3)
  │                                 │
  │                          inherits from
  │                                 │
  └── /wsdata URI handler ──► ESP3DWsDataService  (subprotocol: esp3d-v1)
                                    │
                             inherits from
                                    │
                            ESP3DWsService  (base class)
                                    │
                          ┌─────────┴──────────┐
                          │                    │
                   esp3dCommands        ESP3DAuthenticationService
                  (message routing)       (session management)
```

### Resumen de endpoints

| Endpoint | Clase | Subprotocolo | Modos de trama | Transferencia de archivos |
|----------|-------|-------------|-------------|---------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT (comandos, notificaciones) · BINARY (flujo CNC sin procesar) | No |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT (comandos ESP, G-code) · BINARY (subida/descarga V1) | **Sí** |

---

## Jerarquía de clases

### `ESP3DWsService` — Base

```
class ESP3DWsService
  Public:
    begin(config)          → bool           // allocate client pool, record server handle
    handle()                                // periodic zombie purge
    end()                                   // disconnect all clients, free memory
    http_handler(req)      → esp_err_t      // single URI handler entry point
    process(msg)                            // outbound: broadcast or unicast message
    onOpen(req)            → esp_err_t      // virtual — called on WS upgrade
    onMessage(req)         → esp_err_t      // virtual — called on DATA frame
    onClose(fd)            → esp_err_t      // virtual — called on disconnect
    pushMsgToRxQueue(...)  → bool           // inbound: authenticate + dispatch to command pipeline
    pushMsgTxt(fd, msg)    → esp_err_t      // unicast text frame
    pushMsgBin(fd, msg)    → esp_err_t      // unicast binary frame
    BroadcastTxt(msg)      → esp_err_t      // text to all connected clients
    BroadcastBin(msg)      → esp_err_t      // binary to all connected clients
    clientsConnected()     → uint
    getClientSocketId(i)   → int            // fd of slot i, or -1 (mutex-protected snapshot)
    purgeZombieClients()                    // drop stale lwIP fds
    revoke(fd)                              // [ESP500]LOGOUT: stop broadcast data to fd (AUTHENTICATION)
  Protected:
    processTextFrame(fd, buf, len)          // buffer accumulation + line-flush to rx queue
    socketLevel(fd, has_session)            // per-line / per-frame level (AUTHENTICATION)
    setHttpSession(fd, id) / getHttpSession(fd, out)   // /ws: HTTP session the socket was opened with
    setAuthorized(fd, bool)                 // outbound filtering state
    checkSessions()                         // once a second from handle()
```

### `ESP3DWebUiService` — endpoint `/ws`

```
class ESP3DWebUiService : public ESP3DWsService
  process(msg)              // override: broadcast/unicast to WebUI clients
  pushNotification(msg)     // wrap as NOTIFICATION:<msg> TEXT frame, send with pushText()
  pushText(msg)             // TEXT to every /ws client (session checked per recipient)
  handle()                  // base handle() + close sockets whose HTTP session is gone
  onOpen(req)               // override: check HTTP session, register client, send currentID/activeID frames
  onMessage(req)            // override: accept TEXT commands + forward raw binary stream
  Private:
    hasValidSession(fd)     // AUTHENTICATION: true if the HTTP session is valid, else closes fd
```

Instancia global: `esp3dWsWebUiService`

### `ESP3DWsDataService` — endpoint `/wsdata`

```
class ESP3DWsDataService : public ESP3DWsService
  onOpen(req)               // override: register client, send welcome TEXT frame
  onMessage(req)            // override: route TEXT → base processTextFrame,
                            //           BINARY → V1 opcode dispatch
  onClose(fd)               // override: abortTransfer() then base onClose
  Private:
    _transfer               // ESP3DWsTransferInfo — single in-progress transfer slot
    handleStatusRequest()
    handleUploadStart()
    handleUploadPacket()
    handleUploadEnd()
    handleDownloadStart()
    handleDownloadPacketAck()
    handleDownloadEndAck()
    handleNak()
    handleCommand()
    refuseGuestFrame()      // AUTHENTICATION: status L reply to a guest binary frame
    sendFrame()
    sendDownloadPacket()
    abortTransfer()
```

Instancia global: `esp3dWsServerDataService`

---

## Estructuras de datos principales

### `ESP3DWebSocketConfig`

Se pasa a `ESP3DWsService::begin()` para inicializar una instancia de servicio.

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

Un hueco por cliente conectado, asignado como un array plano en el momento de `begin()`.

```c
struct ESP3DWebSocketInfos {
    int                     socket_id;    // lwIP fd; -1 = slot free
    struct sockaddr_storage source_addr;  // IPv4-in-IPv6 address filled on connect
    char                   *buffer;       // per-client receive accumulation buffer
    uint                    buf_position; // current write position in buffer
    // Only present when ESP3D_AUTHENTICATION_FEATURE is enabled:
    char session_id[25];       // /wsdata: session OWNED by the socket (pwd= login), cleared on close
    char http_session_id[25];  // /ws: HTTP cookie session the socket was opened with,
                               // REFERENCED (never cleared on close); the socket is
                               // closed as soon as that session is no longer valid
    bool authorized;           // /wsdata outbound filtering: broadcast data only when true
    uint32_t last_rx_ms;       // last received line / frame (stream inactivity timeout)
};
```

`authorized` es una copia en caché, actualizada en cada línea o frame recibido, porque la ruta de envío (`process()`, que también utiliza el backend de registro de WebSocket desde la tarea de registro) no debe llamar nunca al servicio de autenticación: ese servicio registra mientras mantiene su mutex, por lo que la llamada podría provocar un interbloqueo.

> **Memoria:** cada hueco realiza dos asignaciones en el montículo en `begin()`: el elemento del array y el búfer de recepción. Esto ocurre al inicio, antes de que el montículo se fragmente. El ESP32 en modo Bluetooth puede disponer de tan solo 10 KB libres; prefiera valores pequeños de `max_clients`. Consulte la guía `docs/guides/esp32_memory_constraints.md` del proyecto.

### `ESP3DWsTransferInfo`

Propiedad de `ESP3DWsDataService`. Realiza el seguimiento de la única transferencia de archivo activa.

```c
struct ESP3DWsTransferInfo {
    ESP3DWsTransferState state;   // idle | uploading | downloading
    int      client_fd;           // fd of the transferring client (-1 = none)
    FILE    *file;                // open file handle
    uint32_t total_size;          // declared by client (upload) or from stat (download)
    uint32_t processed_bytes;     // bytes written (upload) or sent (download)
    uint32_t last_packet_id;      // last successfully handled packet id
    char full_path[512];          // ESP3D_WS_TRANSFER_PATH_MAX — path + '/' + filename
};
```

## Detalles del componente

### Servicio base — `ESP3DWsService`

**Archivos:** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

La clase base proporciona toda la infraestructura compartida por ambos endpoints.

#### Ciclo de vida

`begin()` valida la configuración, asigna las ranuras de `_max_clients` y sus búferes de recepción, y marca el servicio como iniciado. `end()` provoca el cierre de todos los clientes conectados, limpia las sesiones de autenticación del tipo de cliente de esta instancia y libera todas las asignaciones. `end()` es idempotente: es seguro llamarlo en un servicio detenido.

#### Esquema de bloqueo (a14)

`_clients[]` es utilizado por tres tareas: la tarea httpd (`onOpen()` / `onMessage()` / `onClose()`), la tarea de servicios de red (`handle()` → `purgeZombieClients()`, `closeClients()`) y la tarea de despacho de comandos (`process()` → `BroadcastTxt()`, `pushMsgTxt()` desde los manejadores HTTP). Está protegido por `_clients_mutex`, un mutex pthread simple no recursivo:

- toda lectura o modificación de una ranura se realiza bajo el mutex;
- las llamadas de red (`httpd_ws_send_frame_async`, `httpd_sess_trigger_close`, `httpd_ws_get_fd_info`, `getpeername`) nunca se realizan teniéndolo: el estado de la ranura (fd) se copia bajo el bloqueo, el envío o el cierre se ejecuta sin bloqueo y después se vuelve a tomar el bloqueo para revalidar o liberar;
- las transmisiones masivas toman el fd de cada ranura bajo el bloqueo y envían fuera de él; `onClose()` comprueba `socket_id == fd` bajo el bloqueo antes de liberar una ranura, de modo que un fd reciclado nunca puede liberar la sesión equivocada;
- ningún callback invocado bajo el mutex vuelve a entrar en la clase.

Utilice `getClientSocketId(index)` cuando solo se necesite el fd: un `ESP3DWebSocketInfos*` sin procesar devuelto por `getClientInfos()` no es seguro una vez liberado el bloqueo. El servicio de autenticación siempre se invoca sin este bloqueo (dispone del suyo propio).

#### Grupo de clientes

Una matriz plana de `ESP3DWebSocketInfos` con identificadores de socket inicializados a `-1` (libre). `addClient()` reclama la primera ranura libre y registra la dirección IP del par mediante `getpeername()`. `onClose()` restablece la ranura a libre. Cuando `getFreeClientIndex()` no encuentra ninguna ranura libre, la nueva conexión se rechaza de inmediato mediante `httpd_sess_trigger_close()`.

#### Purga de zombis

`purgeZombieClients()` llama a `httpd_ws_get_fd_info()` para cada ranura ocupada. Cualquier fd que ya no esté marcado como `HTTPD_WS_CLIENT_WEBSOCKET` se elimina mediante `onClose()`. Se invoca desde `handle()` de forma periódica y de manera aprovechada antes de cada envío unidestino o de difusión, lo que evita que se acumulen fds obsoletos en el grupo.

#### Manejador HTTP

`http_handler()` es el único callback de URI registrado con `esp_httpd`. Lógica de despacho:

- `HTTP_GET` con una cabecera `Upgrade: websocket` válida → `onOpen()`
- `HTTP_GET` sin esa cabecera → `400 Bad Request` (rechaza el acceso HTTP sin cifrar a la URI WS)
- Cualquier otro método (el evento DATA de IDF para conexiones establecidas) → `onMessage()`

#### Recepción de tramas

`onMessage()` sondea el tipo de trama pendiente llamando a `httpd_ws_recv_frame()` con longitud 0, probando en este orden: TEXT, BINARY, PING, PONG, CLOSE. En IDF 5.4 se devuelve `ESP_ERR_INVALID_STATE` cuando el tipo sondeado no coincide, por lo que el bucle prueba cada tipo hasta que uno tiene éxito. Un `content_len` vacío se rechaza con `ESP_FAIL` para evitar el bucle de callback intensivo que se observa en IDF 5.4. Las tramas mayores que `ESP3D_WS_RECV_FRAME_BUF_SIZE` recurren a una asignación en el montículo, con un registro de OOM si la asignación falla.

#### Acumulación de tramas de texto

`processTextFrame()` copia los bytes en el búfer de cada cliente uno a la vez, bajo el mutex de clientes. Al recibir `\n`, `\r`, o cuando el búfer está lleno, vierte el contenido acumulado a `pushMsgToRxQueue()` y restablece la posición. Esto permite que los comandos se extiendan por varias tramas de WebSocket siempre que cada línea esté terminada. `ESP3DWebUiService::onMessage()` ahora utiliza la misma función en lugar de su propia copia del bucle.

**Comandos en tiempo real (a14).** La decisión de tiempo real se toma aquí, en la recepción, y nunca se recalcula en el host de gcode. Al inicio de una línea (búfer vacío), un byte para el que `esp3d_rx_is_line_start_realtime()` es verdadero (`?`, `!`, `~`, `0x18`, y en objetivos CNC el rango extendido `0x80`–`0xFF` excepto los bytes iniciales UTF-8 `0xC2`–`0xF4`) se envía solo e inmediatamente con `realtime = true`, sin esperar un carácter de fin; dentro de una línea permanece como dato. Un marco de texto es UTF-8, por lo que un navegador envía un byte en tiempo real `0x80`–`0xA4` como el par `C2 xx`: cuando el búfer contiene solo `0xC2` y `xx` es el **último byte de su marco** (`esp3d_rx_is_utf8_realtime_pair()`, en el mismo marco o en el siguiente), el `0xC2` se descarta y `xx` se envía como tiempo real. Si después viene cualquier otra cosa en el marco, el par es texto (`¡Hola`, `£5`). Regla compartida con ESP3D: especificación WebSocket V1, "Realtime commands" ([websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)).

#### Funciones auxiliares de envío

`pushMsgTxt()` y `pushMsgBin()` utilizan `httpd_ws_send_frame_async()`. Un envío fallido registra una advertencia, pero **no** cierra el socket: los fallos de envío transitorios bajo carga concurrente de subida HTTP no deben derribar la conexión de WebUI.

#### Difusión

`BroadcastTxt()` / `BroadcastBin()` recorren todas las ranuras ocupadas y llaman al emisor unicast correspondiente. Un parámetro fd `ignore` (valor predeterminado `-1`) excluye una conexión, normalmente para evitar reenviar un mensaje de vuelta a su emisor.

---

#### `pushMsgToRxQueue()` — Enrutamiento de mensajes entrantes

Esta es la frontera entre el transporte WebSocket y el canal de comandos del firmware.

```
Incoming TEXT line (flushed from processTextFrame)
  │
  ▼
ESP3DClient::rxAdmit()  — low-memory admission; a refused line is dropped
  │
  ▼
[ESP3D_AUTHENTICATION_FEATURE enabled]  — checked on EVERY line
  socketLevel(fd) → session valid? level (inactivity timer restarted)
                    session gone?  guest, slot session cleared
  no session → extract pwd= param → getAuthenticatedLevel()
  guest?
    not an ESP command → send AUTH_REQUIRED_MSG, return false
    ESP command        → dispatched (each command checks its own level;
                         this is how a guest logs in or reads [ESP500])
  not guest and no session → create session id + createRecord()
                             (ERROR_MSG if it fails), setAuthorized(true)
  pwd= on an ESP command with a session → authorized follows that level
[no auth feature] → authentication_level = admin
  │
  ▼
ESP3DClient::newMsg()
  Set:  origin         = authClientType()
                          webui_websocket  (for /ws)
                          websocket_server (for /wsdata)
        target         = stream
        type           = unique
        request_id.id  = socket fd
  │
  is_esp_command(msg)?
    yes → target = command
  │
  ▼
esp3dCommands.process(msg)
```

Las respuestas se devuelven de forma asíncrona a través de `process()`. Un mensaje dirigido a un fd concreto (`msg->request_id.id`, la respuesta a su propio comando) siempre se envía a ese fd. Una difusión (`request_id.id == 0`) se envía, con autenticación, solo a los sockets que están `authorized` y que han recibido algo dentro del tiempo de espera del flujo (`getStreamSessionTimeout()`, `[ESP510]STREAM=`, 0 = sin caducidad); sin autenticación se emplea `BroadcastTxt()`. El filtro solo adquiere el bloqueo de `slots`, nunca el servicio de autenticación.

`handle()` llama a `checkSessions()` una vez por segundo: un socket cuyo registro ha desaparecido (expulsado, borrado en otro lugar) pierde `authorized`. `revoke(fd)` (llamado por `[ESP500]LOGOUT`) lo elimina de inmediato.

Consulte [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) para conocer el modelo completo.

---

### Servicio WebUI — `ESP3DWebUiService`

**Archivo:** `main/modules/websocket_server/esp3d_webui_service.h`
**Guard:** `ESP3D_WEBUI_SERVER_FEATURE`

Amplía la clase base para el endpoint orientado al navegador.

| Método | Propósito |
|--------|---------|
| `onOpen()` | Con autenticación, exige primero una sesión HTTP válida y no de invitado procedente de la cookie `ESPSESSIONID` (`/ws` transporta el flujo de la máquina); si no, se rechaza la actualización. La comprobación se realiza **antes** de sustituir al cliente anterior, de modo que un invitado nunca puede expulsar a una página autenticada. Después registra el cliente, guarda la sesión de la cookie con `setHttpSession()` y envía los fotogramas de sincronización `currentID` y `activeID` para que los navegadores puedan coordinar qué pestaña mantiene la sesión activa. |
| `onMessage()` | Acepta comandos TEXT del navegador (delegados en `processTextFrame()`); reenvía los fotogramas BINARY entrantes como bytes sin procesar del flujo CNC, sin ninguna modificación. Un `PING` comprueba la sesión con la que se **abrió** el socket (no el id indicado en el PING); si ha desaparecido, el socket se cierra; si no, el PING cuenta como actividad y la respuesta indica el tiempo restante. |
| `process(msg)` | Recibe respuestas del canal del firmware; las difunde cuando `msg->request_id.id == 0` y las envía en unicast al fd concreto en caso contrario. Con autenticación, la sesión se comprueba por destinatario (`hasValidSession()`) en el momento en que los datos salen, por lo que no existe ninguna ventana entre un cierre de sesión o una caducidad y el final del flujo. |
| `pushText(msg)` | TEXT a todos los clientes de `/ws`, con la misma comprobación de sesión por destinatario (`BroadcastTxt()` sin autenticación). Lo usan `pushNotification()` y la ruta de error de subida HTTP (`pushError()`). |
| `pushNotification(msg)` | Envuelve `msg` en un fotograma TEXT `NOTIFICATION:<msg>` y lo envía con `pushText()`. Lo llama el gestor del comando `[ESP600]`. |
| `handle()` | El `handle()` de la clase base y, después (con autenticación), una vez por segundo cierra todos los sockets cuya sesión HTTP ha desaparecido: cierre de sesión en WebUI, tiempo de espera de `[ESP510]HTTP=` alcanzado. `hasValidSession()` es de solo lectura: ni los datos salientes ni esta comprobación mantienen viva una sesión. |

Para conocer el vocabulario completo de los fotogramas de texto de `/ws` (`currentID`, `activeID`, `PING`/`PONG`, `NOTIFICATION`, `ERROR`, `SENSOR`), consulte `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1.

---

### Servicio de datos — `ESP3DWsDataService`

**Archivo:** `main/modules/websocket_server/esp3d_ws_data_service.h`
**Guard:** `ESP3D_WS_SERVER_SERVICE_FEATURE`

Amplía la clase base para añadir el **ESP3D Binary Protocol V1** para la subida y la descarga de archivos. Los fotogramas TEXT de este socket siguen transportando comandos ESP y G-code mediante la ruta heredada `processTextFrame()`: ambos tipos de fotograma se multiplexan en la misma conexión.

#### Constantes principales

| Constante | Valor | Descripción |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Bytes máximos de carga de datos por fotograma binario |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Longitud máxima de la ruta del archivo en los fotogramas de transferencia |
| `WS_BINARY_PROTOCOL_V1` | 1 | Byte de revisión del protocolo devuelto en la respuesta de espera RS |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI registrada |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Subprotocolo de WebSocket negociado en este endpoint |

#### Cabecera del fotograma binario

Todos los fotogramas binarios V1 comparten una cabecera fija de 4 bytes:

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### Opcodes del protocolo binario

| Opcode | Dirección | Significado |
|--------|-----------|---------|
| `SR` | client → ESP | Solicitud de estado |
| `RS` | ESP → client | Respuesta de estado |
| `SU` | client → ESP | Inicio de subida (ruta + nombre de archivo + tamaño total) |
| `US` | ESP → client | ACK de inicio de subida |
| `UP` | client → ESP | Paquete de datos de subida (id de paquete de 4 bytes + datos) |
| `PU` | ESP → client | ACK de paquete de subida (byte de estado + id de paquete de 4 bytes) |
| `EU` | client → ESP | Fin de la subida |
| `UE` | ESP → client | ACK de fin de subida |
| `SD` | client → ESP | Inicio de descarga (ruta + nombre de archivo) |
| `DS` | ESP → client | ACK de inicio de descarga + tamaño del archivo |
| `DP` | ESP → client | Paquete de datos de descarga (id de paquete de 4 bytes + datos) |
| `PD` | client → ESP | ACK de paquete de descarga |
| `ED` | ESP → client | Fin de la descarga |
| `DE` | client → ESP | ACK de fin de descarga |
| `NK` | cualquiera | NAK / solicitud de retransmisión |
| `CM` | client → ESP | Byte de comando — `A` (0x41) = abortar |

#### Bytes de estado usados en las cargas útiles

| Byte | Hex | Usado en | Significado |
|------|-----|---------|---------|
| `O` | 0x4F | US, PU, UE, DS, RS | inactivo / ok |
| `E` | 0x45 | US, PU, UE, DS, RS | error |
| `B` | 0x42 | US, DS, RS | ocupado (otra transferencia en curso) |
| `A` | 0x41 | UE, RS | abortada |
| `U` | 0x55 | carga útil de RS | subida en curso |
| `D` | 0x44 | carga útil de RS | descarga en curso |
| `L` | 0x4C | RS, US, UE, DS, PU | se requiere inicio de sesión (autenticación activada, socket no autenticado), igual que ESP3D |

#### Frames binarios y autenticación (a14)

Con la autenticación activada, cada frame binario pasa por la misma puerta de sesión que TEXT (`socketLevel()`) antes de cualquier despacho, de modo que un invitado nunca llega a un controlador. Un frame aceptado reinicia el tiempo de espera de inactividad de la sesión, por lo que una subida o una descarga largas nunca expiran a mitad de camino. Un frame de un invitado se responde con `refuseGuestFrame()`, con el mismo mapeo que ESP3D:

| Petición | Respuesta |
|---|---|
| `SR` | `RS` `L` (sin byte de versión: es una negativa, no una sonda de capacidades) |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + id de paquete (`0xFFFFFFFF` cuando falta) |
| `PD`, `DE`, `NK`, `CM`, desconocido | sin respuesta, se ignora |

Si el invitado es el propietario de la transferencia en curso (ha perdido su sesión: cierre de sesión, contraseña incorrecta, tiempo de espera), la transferencia se aborta en lugar de conservar el archivo y el estado de ocupado.

#### Máquina de estados de transferencia

Solo hay una transferencia activa a la vez. Un segundo cliente que intente iniciar una mientras hay otra en curso recibe `B` (ocupado) en el ACK.

```
               ┌─────────────────────────────────────┐
               │              idle                   │
               │  SR → RS(O + version byte = 1)      │
               └──────┬───────────────┬──────────────┘
                      │               │
              SU received         SD received
              send US(O)          send DS(O) + file size
                      │               │
             ┌────────▼──┐    ┌───────▼────────┐
             │ uploading │    │  downloading   │
             │           │    │                │
             │ UP → PU   │    │  PD → send DP  │
             │  (O or E) │    │                │
             └─────┬─────┘    └──────┬─────────┘
                   │                 │
    EU / CM(A) / error / disconnect  │
    ────────────────────────────►    │
                                     │
             ED / CM(A) / error / disconnect
             ──────────────────────────────►
                                           idle
```

`abortTransfer()` cierra el identificador de archivo abierto, restablece `_transfer.state` a `idle` y limpia `_transfer.client_fd`. Se invoca desde:
- `onClose()` — el cliente se desconecta mientras hay una transferencia en curso
- `handleCommand()` — el cliente envía `CM A` (comando de abortado)
- la puerta de sesión binaria — el propietario de la transferencia perdió su sesión

Al finalizar una subida, `webUiPsramCache.invalidate(full_path)` descarta una copia obsoleta en caché cuando el archivo se sirve desde la caché PSRAM de WebUI (en caso contrario no hace nada, consulte [http_service.md](http_service.md)).

Para ver la secuencia completa cuadro por cuadro, la estructura de las cargas útiles RS, el intercambio de sondeo de capacidades y las instrucciones de pruebas, consulte `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2.

---

## Ciclo de vida de la conexión

```
Client                        ESP3DHttpService / ESP3DWsService
  │                                       │
  │── HTTP GET /ws (Upgrade: websocket) ──►│
  │                                        │ http_handler() → onOpen()
  │                                        │   addClient(fd)
  │                                        │   getpeername() → record peer IP
  │◄── 101 Switching Protocols ────────────│
  │◄── TEXT: welcome frame ────────────────│  WebUiService: currentID + activeID
  │                                        │  DataService:  "Welcome to ESP3D-X V…"
  │                                        │
  │── TEXT: [ESP720]\n ────────────────────►│
  │                                        │ onMessage() → processTextFrame()
  │                                        │   buffer → flush on \n
  │                                        │   pushMsgToRxQueue()
  │                                        │     authenticate / look up session
  │                                        │     esp3dCommands.process(msg)
  │◄── TEXT: response ─────────────────────│ process(response_msg) → pushMsgTxt(fd)
  │                                        │
  │── BINARY: SR (DataService only) ───────►│
  │◄── BINARY: RS(O, version=1) ───────────│
  │                                        │
  │── WS CLOSE ────────────────────────────►│
  │                                        │ onClose(fd)
  │                                        │   abortTransfer() if uploading/downloading
  │                                        │   clearSession(session_id)  [if auth enabled]
  │                                        │   free slot (_clients[i].socket_id = -1)
```

## Integración de la autenticación

Cuando `ESP3D_AUTHENTICATION_FEATURE` está activado:

1. **`/ws` (WebUI):** el socket solo se acepta con una sesión de cookie HTTP válida y no de invitado. Hace referencia a esa sesión (`http_session_id`) y se cierra en cuanto la sesión deja de ser válida (se comprueba en cada envío y una vez por segundo). Por eso, cerrar la sesión en la WebUI o alcanzar `[ESP510]HTTP=` cierra el flujo.
2. **`/wsdata`:** un cliente inicia sesión con `pwd=<password>` en una línea. `pushMsgToRxQueue()` obtiene el nivel con `getAuthenticatedLevel()` y, si tiene éxito, llama a `createRecord()`; el id de sesión se almacena en `ESP3DWebSocketInfos::session_id`.
3. El nivel se comprueba en **cada** línea y en cada frame binario (`socketLevel()`), no solo en el primero. Una sesión que ha desaparecido (tiempo de espera de inactividad `[ESP510]STREAM=`, cierre de sesión, contraseña incorrecta) vuelve a convertir el socket en invitado, y un nuevo `pwd=` abre una nueva sesión. Un invitado solo puede enviar comandos ESP.
4. Los datos de difusión van solo a los sockets autorizados (indicador `authorized`, tiempo de espera del flujo); las respuestas a los comandos del propio socket se envían siempre. `[ESP500]LOGOUT` llama a `revoke(fd)`.
5. `onClose()` llama a `clearSession(session_id)` para la sesión propia. `end()` llama a `clearSessions(authClientType())` para purgar los registros residuales cuando el servicio se detiene, sin tocar las sesiones del otro servicio. La sesión HTTP de `/ws` nunca se borra allí (pertenece a las páginas de la WebUI).
6. Los dos servicios registran las sesiones bajo valores `ESP3DClientType` distintos — `webui_websocket` para `/ws` y `websocket_server` para `/wsdata` —, por lo que sus registros son independientes y nunca entran en conflicto.

Modelo completo: [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Integración con el servicio HTTP

`ESP3DWsService` **no** abre su propio socket TCP. Toma prestado el `httpd_handle_t` de `ESP3DHttpService` y registra en él los manejadores de URI. `ESP3DHttpService::begin()` construye las estructuras `ESP3DWebSocketConfig` y llama a `begin()` en cada servicio WebSocket después de que el servidor HTTP esté activo.

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

Consecuencias prácticas:

- Ambos endpoints de WebSocket comparten el mismo puerto TCP que HTTP (80 de forma predeterminada).
- Detener `ESP3DHttpService` finaliza implícitamente todas las conexiones WebSocket.
- Las conexiones WebSocket cuentan frente a `max_open_sockets` de `esp_httpd`, compartido con los clientes HTTP.

---

## Configuración de la compilación

| Opción de CMake | Define de C | Efecto |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | Compila `ESP3DWebUiService` y registra el manejador de `/ws` |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Compila `ESP3DWsDataService` y registra el manejador de `/wsdata` |
| `SOCKET_CLIENT_SERVICE` ON | — | **Prohibido** con cualquiera de las dos opciones del servidor WS: `cmake/sanity_check.cmake` generará un error |

> `sanity_check.cmake` rechaza las compilaciones que combinan `WS_SERVER_SERVICE` o `WEBUI_SERVER` con `SOCKET_CLIENT_SERVICE`. Los dos modelos de transporte CNC sobre WiFi (cliente de socket TCP frente a servidor WebSocket) no pueden compartir de forma segura la pila lwIP en una placa sin PSRAM.

---

## Constantes principales

| Símbolo | Valor predeterminado | Descripción |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | Búfer de acumulación de texto por cliente, asignado una vez por ranura en `begin()` |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | Búfer estático de fotograma de recepción; los fotogramas más grandes recurren a la asignación en el heap |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Bytes de carga útil de subida/descarga binaria por paquete |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Longitud máxima de la ruta del archivo en los fotogramas de transferencia |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI registrada para el endpoint de datos |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Subprotocolo WebSocket negociado en `/wsdata` |

---

## Documentación relacionada

| Documento | Relación |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | Cliente WebSocket saliente: conecta el mando CNC con un servidor WebSocket CNC remoto; módulo de transporte hermano |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | Descripción general del módulo principal, que cubre todos los transportes de red y la compatibilidad de las banderas de funciones |
| [network.md](network.md) | Orquestador `ESP3DNetwork` que inicia el servicio HTTP y, por tanto, estos endpoints WS |
| [wifi.md](wifi.md) | Cliente WiFi/AP: requisito previo para cualquier operación del servidor WebSocket |
| [socket_server.md](socket_server.md) | Servidor de socket TCP puro: alternativa a WebSocket para la conectividad de la herramienta sin la sobrecarga de HTTP |
| [esp3d_core.md](esp3d_core.md) | Tipos `ESP3DClient` / `ESP3DMessage` utilizados en todo el camino de enrutamiento de entrada |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()`: el despachador de comandos que se llama desde `pushMsgToRxQueue()` |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | Referencia **autorizada** del protocolo binario V1 fotograma a fotograma, el vocabulario de texto de `/ws`, la secuencia de sondeo de capacidades y las instrucciones de pruebas: léala antes de implementar un cliente |


## Documentos de diseño (repositorio)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
