---
title: "Módulo de cliente WebSocket"
---

# Módulo de cliente WebSocket

> **Alcance:** `main/modules/websocket_client/` + `components/esp_websocket_client/` — transporte WebSocket saliente para la comunicación con CNC
> **Marca de compilación:** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **Última actualización:** 2026-09-03

---

## Descripción general

El módulo de cliente WebSocket proporciona un transporte WebSocket (WS/WSS) saliente que conecta el mando CNC directamente con un controlador CNC que ejecuta FluidNC o grblHAL. Es uno de los cuatro transportes CNC independientes (serie, serie BT, BT BLE, WebSocket/socket TCP) y está condicionado en tiempo de compilación por `ESP3D_WS_CLIENT_SERVICE_FEATURE`.

El módulo es **exclusivo mutuo** con el cliente de socket TCP (`ESP3D_SOCKET_CLIENT_FEATURE`): ambos cumplen la misma función de TCP saliente hacia el CNC; solo uno puede compilarse a la vez (`cmake/sanity_check.cmake` lo verifica).

| Transporte | Archivos de origen | Enlace CNC | Notas |
|---|---|---|---|
| Serie UART | `esp3d_serial_client.*` | UART | Siempre disponible |
| Serie BT (SPP) | `esp3d_bt_serial_client.*` | BT clásico | Exclusivo mutuo con WiFi |
| BT BLE (GATT) | `esp3d_bt_ble_client.*` | BLE | Exclusivo mutuo con WiFi |
| Cliente de socket (TCP) | `esp3d_socket_client.*` | WiFi TCP | Exclusivo mutuo con este módulo |
| **Cliente WebSocket** | `esp3d_websocket_client.*` | **WiFi WS/WSS** | **Este módulo** |

Consulte [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) para conocer el flujo de conexión de alto nivel y la semántica de los observables de estado, y [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2 para ver la matriz completa de exclusión en la compilación.

---

## Estructura de archivos

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**Singleton global** (definido en `esp3d_websocket_client.cpp`):

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## Jerarquía de clases

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` proporciona:
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` — prioridad alta → frente de la deque, normal → final
- `setRxMutex()` / `setTxMutex()` — ganchos de seguridad entre hilos de la cola
- `newMsg()` / `deleteMsg()` / `setDataContent()` — ciclo de vida de `ESP3DMessage`

---

## Tipos internos

### `WsChunk` (namespace anónimo, `.cpp`)

Estructura de tamaño fijo que se transmite a través de la cola de chunks de FreeRTOS desde el callback de eventos WS hasta la tarea RX. Evita la asignación dinámica en el callback en contexto de ISR.

```cpp
struct WsChunk {
  uint16_t len;
  uint8_t  data[ESP3D_WS_CLIENT_CHUNK_MAX];   // 128 bytes (tasks_def.h)
};
```

### `ESP3DWebsocketClientState` (`uint8_t` enum, `.h`)

```cpp
enum class ESP3DWebsocketClientState : uint8_t {
  disconnected = 0,
  connected,
};
```

### `ESP3DWebSocketSubprotocol` (`uint8_t` enum, `.h`)

```cpp
enum class ESP3DWebSocketSubprotocol : uint8_t {
  none     = 0,   // No Sec-WebSocket-Protocol header
  webui_v3 = 1,   // "webui-v3" — FluidNC WebUI v3 binary machine stream
  esp3d_v1 = 2,   // "esp3d-v1"
  arduino  = 3,   // "arduino"
};
```

### Campos privados principales

| Campo | Tipo | Propósito |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | Identificador del transporte WebSocket del IDF |
| `_state` | `ESP3DWebsocketClientState` | Conectado / desconectado |
| `_host[64]` | `char[]` | Nombre de host o IP del CNC (sin el prefijo de esquema) |
| `_path[32]` | `char[]` | Ruta WS (p. ej. `/ws`, predeterminada `/`) |
| `_uri[128]` | `char[]` | URI ensamblada (`ws[s]://host:port/path`) |
| `_port` | `uint32_t` | Puerto WebSocket del CNC |
| `_started` | `bool` | Verdadero entre el éxito de `begin()` y `end()` |
| `_isRunning` | `bool` | Controla el bucle de la tarea RX |
| `_xHandle` | `TaskHandle_t` | Identificador de la tarea RX; se establece a `nullptr` al salir de la tarea |
| `_chunk_queue` | `QueueHandle_t` | Cola segura para ISR: callback de evento → tarea RX |
| `_buffer` | `char*` | Búfer de ensamblado de líneas (heap, asignado en `begin()`) |
| `_buffer_pos` | `size_t` | Cursor de escritura en `_buffer` |
| `_rx_timeout_ms` | `uint64_t` | Marca de tiempo del último fragmento recibido (controla el temporizador de vaciado) |
| `_last_data_received_ms` | `uint64_t` | Marca de tiempo de los últimos datos del CNC (controla la comprobación de inactividad) |
| `_last_ping_time_ms` | `uint64_t` | Marca de tiempo del último ping (limita los envíos de `?\n`) |
| `_init_command_sent` | `bool` | Evita comandos de inicialización GCode duplicados por conexión |
| `_requires_explicit_connect` | `bool` | Cuando se establece, `begin()` omite el inicio automático |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | Selección de subprotocolo activo |

---

## Configuración de la compilación

Habilitar en `CMakeLists.txt`:

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` convierte esto en la definición de preprocesador `ESP3D_WS_CLIENT_SERVICE_FEATURE`. También establece `ESP3D_IP_CNC_CLIENT_FEATURE` cuando el cliente de socket TCP **o** el cliente WebSocket está habilitado; esa definición condiciona la interfaz compartida (búsqueda de servidores, ajustes, selección de salida).

`cmake/sanity_check.cmake` prohíbe combinar:
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — dos transportes CNC sobre WiFi en competencia.
- `WS_CLIENT_SERVICE` + cualquier transporte Bluetooth — exclusión mutua de hardware (sin PSRAM en las placas de destino).

---

## Ciclo de vida

### Máquina de estados de conexión

```
[firmware start / end()]
        │
        ▼
   Unconfigured
        │
        ├── feature OFF or no addr/port ──────► Disabled   (begin() → true, no-op)
        │
        ├── _requires_explicit_connect set ───► WaitingConnect
        │                                            │
        │                                       connect() called
        │                                            │
        └── all settings present ───────────────────┤
                                                     ▼
                                                  Starting
                                                     │
                                         chunk queue + buffer allocated
                                         esp_websocket_client init + start OK
                                         RX task spawned
                                                     │
                                                     ▼
                                                  Running  ◄──────────────────────────┐
                                              (RX task loop)                           │
                                                     │                                 │
                            WEBSOCKET_EVENT_CONNECTED │                                 │
                                                     ▼                                 │
                                                 Connected                             │
                                                     │                                 │
                       DISCONNECT / ERROR / CLOSED   │                                 │
                       inactivity timeout (30 s) ────┴─────────────────────────────► Running
                                                     │
                                              end() called
                                                     ▼
                                                  Stopped ──► begin() re-called ──► Starting
```

### `begin()` — Paso a paso

1. Leer `esp3d_socket_client_on` — devolver `true` (no-op) si está deshabilitado.
2. Comprobar `_requires_explicit_connect` — devolver `true` (en espera) si está establecido.
3. Leer `_host`, `_port`, `_path`, `_subprotocol` de `ESP3DSettings`.
4. Detectar y eliminar el prefijo `wss://` / `ws://` de `_host`; registrar el indicador `use_wss`.
5. Asegurarse de que `_path` tenga un `/` inicial; ensamblar `_uri = ws[s]://host:port/path`.
6. Establecer los presupuestos de bytes de las colas RX/TX: `setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`.
7. `xQueueCreate(_chunk_queue)` — profundidad 24 × `sizeof(WsChunk)`.
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE` (1 024) + 1 bytes.
9. Construir `esp_websocket_client_config_t` (URI, `buffer_size=2048`, `network_timeout_ms=10000`, pila de la tarea interna 4 096 / prioridad 5, `skip_cert_common_name_check=true` para WSS, cadena de subprotocolo).
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`.
11. `esp_websocket_client_start()` — inicia el handshake TCP + WS de forma asíncrona.
12. Crear `esp3d_ws_client_rx_task` fijada a `ESP3D_SOCKET_TASK_CORE` (núcleo 0).

### `end()` — Gestión de la auto-llamada

`end()` detecta si se está ejecutando en la propia tarea RX (p. ej., `[ESP134]OFF` llega por WebSocket → `esp3dCommands.process()` → `disconnect()` → `end()` — todo en la tarea RX):

**Ruta de auto-llamada:** establece `_isRunning = false`, detiene y destruye `_ws_client`, y después devuelve. El bucle de la tarea RX ve `_isRunning == false`, llama a `resetTaskHandle()` (`_xHandle = nullptr`) y se autoelimina. La limpieza de recursos (`_chunk_queue`, `_buffer`) se ejecuta después del bucle de guarda, que sale inmediatamente en cuanto `_xHandle` es nulo.

**Ruta del llamador externo:**
1. Establecer `_isRunning = false`; detener + destruir `_ws_client`.
2. Borrar `_started`; vaciar y limpiar las colas RX/TX; restablecer los campos de estado.
3. Esperar a `_xHandle → nullptr` hasta 2 000 ms (en intervalos de 10 ms).
4. Forzar la eliminación de la tarea con `vTaskDelete()` si sigue viva (último recurso, registrado con `esp3d_log_e`).
5. Liberar `_chunk_queue` y `_buffer`.

> **Ciclo de vida del mutex:** `_tx_mutex` y `_rx_mutex` se inicializan en el constructor y se destruyen en el destructor — **nunca** en `begin()`/`end()`. Reinicializarlos mientras la tarea RX mantiene un bloqueo provocaría un interbloqueo en `pthread_mutex_destroy()`.

---

## Flujo de datos

### Entrada (CNC → mando)

```
CNC Controller
    │  WebSocket text or binary frame
    ▼
esp_websocket_client  (IDF internal task)
    │  WEBSOCKET_EVENT_DATA callback
    ▼
esp3d_ws_cnc_ws_event_handler()
    │
    ├── text frame ──► WsChunk{len, data} ──► xQueueSend(_chunk_queue) ──────────────────┐
    │                                                                                     │
    └── binary frame  (webui_v3 only) ──► feedIncomingByte() directly ──────────────────┐│
                                                                                         ││
esp3d_ws_client_rx_task  (RX task loop)                                                  ││
    │  drainIncomingChunks()                                                              ││
    │    └── xQueueReceive(_chunk_queue) ◄────────────────────────────────────────────── ┘│
    │         └── feedIncomingByte(byte) ◄───────────────────────────────────────────────┘
    │              └── _buffer[_buffer_pos++] = byte
    │                  on '\n' / '\r' / buffer full:
    │                  └── pushMsgToRxQueue(_buffer, _buffer_pos)
    │                       └── ESP3DMessage* → addRxData()
    │
    │  handle()
    │    └── popRx() → esp3dCommands.process(msg)
    ▼
esp3dCommands
```

**Atajo binario (solo `webui_v3`):** Los frames binarios se saltan la cola de fragmentos y alimentan `feedIncomingByte()` directamente dentro del callback de eventos. Esto trata el flujo binario de máquina de FluidNC como un flujo de líneas de texto plano, sin una copia adicional a través de la cola.

### Salida (mando → CNC)

```
UI Screen / GCode Host
    │  process(ESP3DMessage*)
    ▼
ESP3DWebsocketClient::process()
    │  enqueueTxByPriority(msg)
    │    high priority → addFrontTxData()  (front of deque)
    │    normal        → addTxData()       (back of deque)
    ▼
TX deque  (ESP3DClient)
    │  handle()  [called from RX task loop]
    │    └── popTx() → sendWsText(data, len)
    ▼
esp_websocket_client_send_text()
    │  WebSocket text frame
    ▼
CNC Controller
```

## Manejo de eventos de conexión

`esp3d_ws_cnc_ws_event_handler` es una función libre declarada como `friend` en la clase y registrada como callback de eventos WS mediante `esp_websocket_register_events()`. Delega en `ESP3DWebsocketClient::onWebsocketEvent()` a través del puntero `handler_args`:

| Evento WS | Estado | Efectos secundarios |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"`; restablecer los temporizadores de ping/datos; `_init_command_sent = false`; llamar a sendInitCommand(); llamar a esp3dGcodeHandler.resetStartupCommandsSent() |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | Texto → cola de fragmentos; binario (webui_v3) → `feedIncomingByte()` directamente |

---

## Keepalive e inactividad

`tickRxFlushAndPing()` se llama desde `drainIncomingChunks()` después de vaciar la cola de fragmentos en cada iteración de la tarea RX:

```
tick
 │
 ├── rx_timeout_ms != 0  AND  elapsed > 1 500 ms  AND  buffer_pos > 0?
 │     YES → pushMsgToRxQueue(partial buffer); reset _buffer_pos, _rx_timeout_ms
 │
 ├── connected  AND  last_data_received > 10 000 ms  AND  last_ping > 10 000 ms?
 │     YES → sendWsText("?\n", 2);  update _last_ping_time_ms
 │
 └── connected  AND  last_data_received > 30 000 ms?
       YES → esp_websocket_client_stop()
             state = disconnected;  server_status = "?";
             reset _last_data_received_ms, _last_ping_time_ms
```

| Temporizador | Umbral | Acción |
|---|---|---|
| Vaciado de RX | 1 500 ms | Vacía el búfer parcial de línea para evitar mensajes parciales obsoletos |
| Ping de CNC | 10 000 ms | Envía la consulta de estado GCode `?\n` para mantener el enlace activo |
| Corte por inactividad | 30 000 ms | Detiene el cliente WS; pasa al estado desconectado |

---

## Compatibilidad con subprotocolos

Se configura mediante `ESP3DSettingIndex::esp3d_ws_client_subprotocol`; afecta a la cabecera del handshake HTTP Upgrade y a la ruta de tratamiento de tramos dentro de `onWebsocketEvent()`:

| Valor | `Sec-WebSocket-Protocol` | Tratamiento de tramos binarios |
|---|---|---|
| `none` (0) | No se envía | Se ignora |
| `webui_v3` (1) | `webui-v3` | Se decodifica como flujo de bytes → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | Se ignora (solo tramos de texto) |
| `arduino` (3) | `arduino` | Se ignora (solo tramos de texto) |

La ruta `webui_v3` permite la compatibilidad con el flujo binario de máquina WebUI v3 de FluidNC. Consulte [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) para conocer la especificación completa del encaminado binario (opcodes V1, diseño de los mensajes).

---

## Compatibilidad con TLS / WSS

El campo de host en los ajustes admite un prefijo de esquema opcional:

| Valor almacenado | Transporte | Validación del certificado |
|---|---|---|
| `192.168.1.100` | `ws://` sin cifrar | — |
| `ws://192.168.1.100` | `ws://` sin cifrar (prefijo eliminado) | — |
| `wss://192.168.1.100` | `wss://` cifrado | Omitida (`skip_cert_common_name_check = true`) |

La validación del certificado se omite deliberadamente: los controladores CNC en una LAN suelen usar certificados autofirmados. La verificación completa del CA está en la lista de pendientes ([features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)).

---

## Distribución de la memoria

Valores de `tasks_def.h` (variante pibot_pendant_v1_0; las demás placas usan los mismos valores predeterminados):

| Recurso | Tamaño | Asignación |
|---|---|---|
| `_buffer` (ensamblado de líneas) | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `malloc()` en `begin()` |
| `_chunk_queue` | 24 ranuras × `sizeof(WsChunk)` ≈ 3 120 B | `xQueueCreate()` en `begin()` |
| `WsChunk.data` | `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B por ranura | Dentro del búfer de la cola de FreeRTOS |
| Deques de RX / TX | Hasta `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B cada uno | Deque de `ESP3DClient` (heap) |
| Pila de la tarea RX | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | Tarea de FreeRTOS |
| Búfer interno de WS del IDF | 2 048 B (`cfg.buffer_size`) | Interno del componente IDF |

**Desalojo de la cola RX:** cuando `addRxData()` falla (cola llena), se descarta el mensaje más antiguo para hacer hueco; el mensaje entrante se reintenta una vez. Si el reintento también falla, el mensaje entrante se descarta con `esp3d_log_e`. Es el mismo patrón de contrapresión que `bt_serial`, `bt_ble` y `usb_serial`. El bucle de desalojo llama a `ESP3DClient::deleteMsg()` sin `esp3dCommands.process()`: seguro tanto desde el callback de eventos como desde el contexto de la tarea RX.

Para el presupuesto global de fragmentación del heap, consulte [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Puntos de integración

### Claves de ajustes leídas en `begin()`

| `ESP3DSettingIndex` | Contenido |
|---|---|
| `esp3d_socket_client_on` | Byte de activación/desactivación de la función |
| `esp3d_socket_client_address` | Cadena de host del CNC (prefijo `ws://`/`wss://` opcional) |
| `esp3d_socket_client_port` | Puerto del CNC (uint32) |
| `esp3d_ws_client_path` | Cadena de ruta WS (predeterminada `/`) |
| `esp3d_ws_client_subprotocol` | Byte `ESP3DWebSocketSubprotocol` |

### Tipo de cliente, descubrimiento e inicio

- Tipo de cliente de salida: `ESP3DClientType::websocket_client` (valor `15`, `esp3d_client_types.h`). Etiqueta `[ESP950]`: `WSOCK`.
- Descubrimiento mDNS (pantalla Server scan / `[ESP455]`): escanea **`_ws._tcp`** (nombre de servicio corto; `_websocket._tcp` no se usa). El controlador debe anunciar `_ws._tcp` (puerto = su listener de WebSocket) para poder ser encontrado. La compilación del cliente de socket TCP escanea `_telnet._tcp` en su lugar.
- Inicio diferido: el mismo retardo que el cliente TCP, `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` (`tasks_def.h`), aplicado en `esp3d_network_services.cpp`.
- El par CNC debe exponer un endpoint WebSocket de **texto** que transporte el mismo flujo de G-code orientado a líneas que el TCP sin procesar (depende de FluidNC / del controlador).

### Valor observable actualizado

| `ESP3DValuesIndex` | Valor | Cuándo |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | Desconexión / error / inactividad / `disconnect()` / `stopAutoConnect()` |

La semántica completa de los tokens (`"U"`, `"T"`, `"C"`, `"?"`, `"A"`) está documentada en [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

### Gestor de GCode

En `WEBSOCKET_EVENT_CONNECTED`:
- `esp3dGcodeHandler.getInitCommand()` — cadena de init específica del firmware (p. ej. `$I\n` para grbl/grblHAL).
- `esp3dGcodeHandler.resetStartupCommandsSent()` — reinicia la secuencia de inicio para la nueva conexión.

`sendInitCommand()` encola la cadena de init como un `ESP3DMessage` en la cola TX. Está protegido por `_init_command_sent` para garantizar que se ejecute exactamente una vez por conexión WS.

---

## API pública

```cpp
// Lifecycle — called by ESP3DNetworkServices
bool begin();              // Read settings, allocate resources, start WS client + RX task
void end();                // Stop WS client, wait for RX task exit, free all resources

// Explicit connection control ([ESP134] ON / OFF)
bool connect();            // Clear _requires_explicit_connect, then call begin()
void disconnect();         // end() + server_status = "?"
void stopAutoConnect();    // end() + set _requires_explicit_connect = true

// Init command — sent once per connection
void sendInitCommand();    // Enqueue GCode init string in TX queue (guarded by _init_command_sent)

// Called from the RX task loop
void drainIncomingChunks(); // Dequeue WsChunks → feedIncomingByte() → RX queue
void handle();              // Dispatch one RX msg to commands; send one TX msg over WS

// GCode / command pipeline
void process(ESP3DMessage* msg); // Priority-aware enqueue into TX queue
void flush();                    // No-op — satisfies ESP3DClient interface contract

// State accessors
bool started();         // true after begin() succeeds, before end()
bool canSendData();     // started && state == connected && _ws_client != nullptr
bool isConnected();     // state == ESP3DWebsocketClientState::connected
bool isRunning();       // RX task loop is active
void resetTaskHandle(); // RX task calls this on exit: _xHandle = nullptr

const char* host();     // Configured CNC host (scheme-prefix stripped)
uint32_t    port();     // Configured CNC port
```

---

## Tarea y modelo de concurrencia

```
Core 0                              ESP3D_SOCKET_TASK_CORE (core 0)          IDF internal task
────────────────────────────        ──────────────────────────────────────    ──────────────────────────────────
networkTask                         esp3d_ws_client_rx_task                   esp_websocket_client_task
 └── ESP3DNetworkServices            └── drainIncomingChunks()                 └── TCP + RFC 6455 framing
       ├── begin()                         └── xQueueReceive(_chunk_queue)           └── WEBSOCKET_EVENT_*
       └── end()                           └── feedIncomingByte()                         └── esp3d_ws_cnc_ws_event_handler
                                     └── tickRxFlushAndPing()                                 ├── xQueueSend(WsChunk)
                                     └── handle()                                             └── feedIncomingByte()
                                           └── esp3dCommands.process(msg)                         (webui_v3 binary only)

Core 1 (LVGL)
──────────────────────────
tft_ui_task
 └── ESP3DValues::handle()
      └── UI callbacks on server_status change
```

**Mecanismos de seguridad entre hilos:**

| Recurso | Protección |
|---|---|
| `_rx_queue` (deque RX) | `pthread_mutex_t _rx_mutex` (mediante `ESP3DClient::setRxMutex()`) |
| `_tx_queue` (deque TX) | `pthread_mutex_t _tx_mutex` (mediante `ESP3DClient::setTxMutex()`) |
| `_chunk_queue` | Cola de FreeRTOS — segura para ISR por diseño |
| `_buffer` / `_buffer_pos` | Escritor lógico único (tarea RX + callback de eventos para binario) — sin mutex adicional |
| Puntero `_ws_client` | Se comprueba que no sea nulo antes de cada uso; solo se escribe bajo la protección de `_started` |
| Enumeración `_state` | Escrita desde el callback de eventos WS (tarea IDF); leída desde la tarea RX — carga de una sola palabra, sin lecturas parciales en Xtensa |

> **Restricción de LVGL:** `esp3dCommands.process()` se ejecuta en la tarea RX, no en la tarea de LVGL. Los comandos que actualizan la interfaz deben usar `esp3dXValues.set_value()`. El sistema observable despacha el resultado a la tarea de LVGL mediante `ESP3DValues::handle()`. Las llamadas directas a `lv_obj_*` desde la tarea RX están prohibidas. Consulte [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

---

## Cambios en a14

- **Respuestas propias enviadas de inmediato.** Los mensajes recibidos pasan por `processRxMsg()`, y `process()` llama primero a `sendOwnAnswer()`: una respuesta larga a un comando recibido en este enlace (`[ESP400]`, `[ESP0]`, `[ESP740]`…) se escribe de una sola vez en lugar de desbordar la cola TX. La escritura de transporte se ha extraído en `writeTxMsg()`, compartida con el vaciado TX de `handle()`.
- **Admisión con poca memoria y líneas perdidas.** Cada línea recibida pasa primero por `rxAdmit()` (una línea rechazada se descarta de forma deliberada); los fallos de asignación llaman a `esp3d_rx_line_lost()`, y una línea que no se envía a la CNC llama a `esp3d_tx_line_lost()` (su `ok` nunca llegará, S21). Consulte [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Una sola tarea RX para el búfer de líneas (H3).** Los frames binarios (solo tienen sentido para el subprotocolo `webui-v3`; en los demás casos se ignoran) pasan ahora por `_chunk_queue` igual que los frames de texto, de modo que `feedIncomingByte()` y el búfer de líneas solo son accedidos por la tarea RX (`drainIncomingChunks`). Alimentar los bytes binarios directamente desde la tarea de la pila `esp_websocket` competía con el vaciado y podía corromper el búfer. `xQueueSend(..., 0)` es no bloqueante y no asigna memoria; si la cola está llena, el resto del frame se descarta con un registro.
- **Ping de tiempo real sin contenido** (sin `\n`), igual que en el cliente de socket (S20).
- Si la cola RX está llena, se descarta el mensaje más antiguo, que nunca se procesa desde esta tarea (mismo patrón que los demás clientes).

## Manejo de errores

| Condición | Respuesta |
|---|---|
| Función deshabilitada (`esp3d_socket_client_on` OFF) | `begin()` → `true` (no-op deliberado); `server_status = "?"` |
| Ningún host o puerto configurado | `begin()` → `true` (no-op); `server_status = "?"` |
| `_requires_explicit_connect` establecido | `begin()` → `true` (espera a `connect()`); `server_status = "?"` |
| Error al leer los ajustes | `begin()` → `false`; error registrado con `esp3d_log_e` |
| `xQueueCreate()` falla | `begin()` → `false`; sin fuga de recursos |
| `malloc(_buffer)` falla | Cola liberada; `begin()` → `false` |
| `esp_websocket_client_init()` devuelve null | Recursos liberados; `begin()` → `false` |
| `esp_websocket_client_start()` devuelve un error | Cliente destruido, recursos liberados; `begin()` → `false` |
| La creación de la tarea falla | Cliente detenido y destruido, recursos liberados; `begin()` → `false` |
| Cola de `addRxData()` llena | Se expulsa el mensaje más antiguo; se reintenta una vez; si sigue llena, el mensaje entrante se descarta (`esp3d_log_e`) |
| `sendWsText()` sin estar conectado | Devuelve `false`; `handle()` elimina el mensaje TX |
| Cola de fragmentos llena en el callback del evento | El frame WS actual se trunca; se emite `esp3d_log_e`; los datos parciales se descartan |
| Sin datos CNC durante 30 s | `esp_websocket_client_stop()`; estado → desconectado; `server_status = "?"` |
| La tarea RX sigue viva tras 2 s en `end()` | `vTaskDelete(_xHandle)`; se emite `esp3d_log_e` — solo como último recurso |
