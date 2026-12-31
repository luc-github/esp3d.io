---
title: "Modulo WebSocket Client"
---

# Modulo WebSocket Client

> **Ambito:** `main/modules/websocket_client/` + `components/esp_websocket_client/` — trasporto WebSocket in uscita per la comunicazione CNC
> **Flag di build:** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **Ultimo aggiornamento:** 2026-09-03

---

## Panoramica

Il modulo client WebSocket fornisce un trasporto WebSocket (WS/WSS) in uscita che collega direttamente la pulsantiera a un controller CNC che esegue FluidNC o grblHAL. È uno dei quattro trasporti CNC indipendenti (seriale, seriale BT, BT BLE, WebSocket/Socket TCP) ed è abilitato in fase di build tramite `ESP3D_WS_CLIENT_SERVICE_FEATURE`.

Il modulo è **mutuamente esclusivo** con il client Socket TCP (`ESP3D_SOCKET_CLIENT_FEATURE`): entrambi svolgono il medesimo ruolo di trasporto TCP in uscita verso il CNC; solo uno può essere compilato alla volta (`cmake/sanity_check.cmake` lo verifica).

| Trasporto | File sorgente | Collegamento CNC | Note |
|---|---|---|---|
| Serial UART | `esp3d_serial_client.*` | UART | Sempre disponibile |
| BT Serial (SPP) | `esp3d_bt_serial_client.*` | BT classico | Mutuamente esclusivo con WiFi |
| BT BLE (GATT) | `esp3d_bt_ble_client.*` | BLE | Mutuamente esclusivo con WiFi |
| Socket Client (TCP) | `esp3d_socket_client.*` | WiFi TCP | Mutuamente esclusivo con questo modulo |
| **WebSocket Client** | `esp3d_websocket_client.*` | **WiFi WS/WSS** | **Questo modulo** |

Vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per il flusso di connessione di alto livello e la semantica degli osservabili di stato, e [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2 per la matrice completa delle esclusioni in build.

---

## Struttura dei file

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**Singleton globale** (definito in `esp3d_websocket_client.cpp`):

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## Gerarchia delle classi

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` fornisce:
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` — alta priorità → inizio della deque, normale → fine
- `setRxMutex()` / `setTxMutex()` — hook di thread-safety della coda
- `newMsg()` / `deleteMsg()` / `setDataContent()` — ciclo di vita di `ESP3DMessage`

---

## Tipi interni

### `WsChunk` (namespace anonima, `.cpp`)

Struct a dimensione fissa passata attraverso la coda di chunk FreeRTOS dalla callback dell'evento WS al task RX. Evita l'allocazione dinamica nella callback in contesto ISR.

```cpp
struct WsChunk {
  uint16_t len;
  uint8_t  data[ESP3D_WS_CLIENT_CHUNK_MAX];   // 128 bytes (tasks_def.h)
};
```

### `ESP3DWebsocketClientState` (enum `uint8_t`, `.h`)

```cpp
enum class ESP3DWebsocketClientState : uint8_t {
  disconnected = 0,
  connected,
};
```

### `ESP3DWebSocketSubprotocol` (enum `uint8_t`, `.h`)

```cpp
enum class ESP3DWebSocketSubprotocol : uint8_t {
  none     = 0,   // No Sec-WebSocket-Protocol header
  webui_v3 = 1,   // "webui-v3" — FluidNC WebUI v3 binary machine stream
  esp3d_v1 = 2,   // "esp3d-v1"
  arduino  = 3,   // "arduino"
};
```

### Campi privati principali

| Campo | Tipo | Scopo |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | Handle del trasporto WebSocket IDF |
| `_state` | `ESP3DWebsocketClientState` | Connesso / disconnesso |
| `_host[64]` | `char[]` | Nome host o IP della CNC (prefisso dello schema rimosso) |
| `_path[32]` | `char[]` | Percorso WS (ad es. `/ws`, predefinito `/`) |
| `_uri[128]` | `char[]` | URI assemblato (`ws[s]://host:port/path`) |
| `_port` | `uint32_t` | Porta WebSocket della CNC |
| `_started` | `bool` | Vero tra il successo di `begin()` e `end()` |
| `_isRunning` | `bool` | Controlla il ciclo del task RX |
| `_xHandle` | `TaskHandle_t` | Handle del task RX; impostato a `nullptr` all'uscita dal task |
| `_chunk_queue` | `QueueHandle_t` | Coda sicura per ISR: callback di evento → task RX |
| `_buffer` | `char*` | Buffer di assemblaggio delle righe (heap, allocato in `begin()`) |
| `_buffer_pos` | `size_t` | Cursore di scrittura in `_buffer` |
| `_rx_timeout_ms` | `uint64_t` | Timestamp dell'ultimo chunk ricevuto (governa il timer di flush) |
| `_last_data_received_ms` | `uint64_t` | Timestamp degli ultimi dati CNC (governa il controllo di inattività) |
| `_last_ping_time_ms` | `uint64_t` | Timestamp dell'ultimo ping (limita l'invio di `?\n`) |
| `_init_command_sent` | `bool` | Impedisce comandi di inizializzazione GCode duplicati per connessione |
| `_requires_explicit_connect` | `bool` | Se impostato, `begin()` salta l'avvio automatico |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | Selezione del subprotocollo attivo |

---

## Configurazione della build

Da abilitare in `CMakeLists.txt`:

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` converte questo nella definizione preprocessore `ESP3D_WS_CLIENT_SERVICE_FEATURE`. Imposta anche `ESP3D_IP_CNC_CLIENT_FEATURE` quando **anche solo** il client socket TCP **o** il client WebSocket è abilitato; tale definizione condiziona l'interfaccia condivisa (scansione del server, impostazioni, selezione dell'output).

`cmake/sanity_check.cmake` vieta di combinare:
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — due trasporti CNC-over-WiFi in concorrenza.
- `WS_CLIENT_SERVICE` + qualsiasi trasporto Bluetooth — esclusione reciproca hardware (nessuna PSRAM sulle schede di destinazione).

---

## Ciclo di vita

### Macchina a stati della connessione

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

### `begin()` — passo dopo passo

1. Legge `esp3d_socket_client_on` — restituisce `true` (no-op) se disabilitato.
2. Controlla `_requires_explicit_connect` — restituisce `true` (in attesa) se impostato.
3. Legge `_host`, `_port`, `_path`, `_subprotocol` da `ESP3DSettings`.
4. Rileva e rimuove il prefisso `wss://` / `ws://` da `_host`; registra il flag `use_wss`.
5. Assicura che `_path` abbia uno `/` iniziale; assembla `_uri = ws[s]://host:port/path`.
6. Imposta i budget in byte delle code RX/TX: `setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`.
7. `xQueueCreate(_chunk_queue)` — profondità 24 × `sizeof(WsChunk)`.
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE` (1 024) + 1 byte.
9. Costruisce `esp_websocket_client_config_t` (URI, `buffer_size=2048`, `network_timeout_ms=10000`, stack del task interno 4 096 / priorità 5, `skip_cert_common_name_check=true` per WSS, stringa del sottoprotocollo).
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`.
11. `esp_websocket_client_start()` — avvia in modo asincrono l'handshake TCP + WS.
12. Crea `esp3d_ws_client_rx_task` vincolato a `ESP3D_SOCKET_TASK_CORE` (core 0).

### `end()` — gestione dell'autochiamata

`end()` rileva se sta eseguendo sul task RX stesso (ad es. `[ESP134]OFF` arriva via WebSocket → `esp3dCommands.process()` → `disconnect()` → `end()` — tutto sul task RX):

**Percorso di autochiamata:** imposta `_isRunning = false`, arresta e distrugge `_ws_client`, poi restituisce. Il loop del task RX vede `_isRunning == false`, chiama `resetTaskHandle()` (`_xHandle = nullptr`) e si autoelimina. La pulizia delle risorse (`_chunk_queue`, `_buffer`) avviene dopo il guard loop, che esce immediatamente quando `_xHandle` è null.

**Percorso del chiamante esterno:**
1. Imposta `_isRunning = false`; arresto + distruzione di `_ws_client`.
2. Azzera `_started`; svuota e pulisce le code RX/TX; azzera i campi di stato.
3. Effettua il polling di `_xHandle → nullptr` fino a 2 000 ms (frazioni da 10 ms).
4. Elimina forzatamente il task con `vTaskDelete()` se è ancora attivo (ultima risorsa, registrato con `esp3d_log_e`).
5. Libera `_chunk_queue` e `_buffer`.

> **Ciclo di vita dei mutex:** `_tx_mutex` e `_rx_mutex` vengono inizializzati nel costruttore e distrutti nel distruttore — **mai** in `begin()`/`end()`. Ri-inizializzarli mentre il task RX detiene un lock causerebbe un deadlock in `pthread_mutex_destroy()`.

---

## Flusso dei dati

### In ingresso (CNC → pulsantiera)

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

**Scorciatoia binaria (solo `webui_v3`):** i frame binari bypassano la coda dei chunk e alimentano direttamente `feedIncomingByte()` all'interno della callback di evento. Questo tratta il flusso binario della macchina di FluidNC come un semplice flusso di righe di testo, senza una copia aggiuntiva attraverso la coda.

### In uscita (pulsantiera → CNC)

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

## Gestione degli eventi di connessione

`esp3d_ws_cnc_ws_event_handler` è una funzione libera dichiarata come `friend` nella classe, registrata come callback degli eventi WS tramite `esp_websocket_register_events()`. Delega a `ESP3DWebsocketClient::onWebsocketEvent()` attraverso il puntatore `handler_args`:

| Evento WS | Stato | Effetti collaterali |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"`; azzeramento dei timer di ping/dati; `_init_command_sent = false`; chiamata di `sendInitCommand()`; chiamata di `esp3dGcodeHandler.resetStartupCommandsSent()` |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | Testo → coda dei chunk; binario (webui_v3) → direttamente a `feedIncomingByte()` |

---

## Keepalive e inattività

`tickRxFlushAndPing()` viene chiamata da `drainIncomingChunks()` dopo lo svuotamento della coda dei chunk a ogni iterazione del task RX:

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

| Timer | Soglia | Azione |
|---|---|---|
| Svuotamento RX | 1 500 ms | Svuota il buffer parziale della riga per evitare messaggi parziali obsoleti |
| Ping CNC | 10 000 ms | Invia il polling di stato GCode `?\n` per mantenere attivo il collegamento |
| Interruzione per inattività | 30 000 ms | Arresta il client WS; passa allo stato disconnesso |

---

## Supporto del sottoprotocollo

Configurato tramite `ESP3DSettingIndex::esp3d_ws_client_subprotocol`; influisce sull'header dell'handshake HTTP Upgrade e sul percorso di gestione dei frame all'interno di `onWebsocketEvent()`:

| Valore | `Sec-WebSocket-Protocol` | Gestione dei frame binari |
|---|---|---|
| `none` (0) | Non inviato | Ignorato |
| `webui_v3` (1) | `webui-v3` | Decodificato come flusso di byte → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | Ignorato (solo frame di testo) |
| `arduino` (3) | `arduino` | Ignorato (solo frame di testo) |

Il percorso `webui_v3` abilita la compatibilità con il flusso binario di macchina WebUI v3 di FluidNC. Consulta [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) per la specifica completa del framing binario (opcode V1, layout dei messaggi).

---

## Supporto TLS / WSS

Il campo host nelle impostazioni accetta un prefisso di schema facoltativo:

| Valore memorizzato | Trasporto | Validazione del certificato |
|---|---|---|
| `192.168.1.100` | `ws://` in chiaro | — |
| `ws://192.168.1.100` | `ws://` in chiaro (prefisso rimosso) | — |
| `wss://192.168.1.100` | `wss://` cifrato | Ignorata (`skip_cert_common_name_check = true`) |

La validazione del certificato è volutamente ignorata: i controller CNC su una LAN usano tipicamente certificati autofirmati. La verifica completa della CA è nel backlog ([features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)).

---

## Struttura della memoria

Valori presi da `tasks_def.h` (variante pibot_pendant_v1_0; le altre schede usano gli stessi valori predefiniti):

| Risorsa | Dimensione | Allocazione |
|---|---|---|
| `_buffer` (assemblaggio della riga) | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `malloc()` in `begin()` |
| `_chunk_queue` | 24 slot × `sizeof(WsChunk)` ≈ 3 120 B | `xQueueCreate()` in `begin()` |
| `WsChunk.data` | `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B per slot | All'interno del buffer della coda FreeRTOS |
| Deque RX / TX | Fino a `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B ciascuno | Deque `ESP3DClient` (heap) |
| Stack del task RX | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | Task FreeRTOS |
| Buffer interno WS IDF | 2 048 B (`cfg.buffer_size`) | Interno al componente IDF |

**Eliminazione dalla coda RX:** quando `addRxData()` fallisce (coda piena), il messaggio più vecchio viene eliminato per fare spazio; il messaggio in ingresso viene ritentato una volta. Se anche il ritentativo fallisce, il messaggio in ingresso viene eliminato con `esp3d_log_e`. È lo stesso pattern di back-pressure di `bt_serial`, `bt_ble` e `usb_serial`. Il ciclo di eliminazione chiama `ESP3DClient::deleteMsg()` senza `esp3dCommands.process()`: sicuro sia dal contesto della callback di evento sia da quello del task RX.

Per il budget complessivo di frammentazione dell'heap consulta [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Punti di integrazione

### Chiavi di impostazioni lette in `begin()`

| `ESP3DSettingIndex` | Contenuto |
|---|---|
| `esp3d_socket_client_on` | Byte di abilitazione/disabilitazione della funzionalità |
| `esp3d_socket_client_address` | Stringa host CNC (prefisso `ws://`/`wss://` facoltativo) |
| `esp3d_socket_client_port` | Porta CNC (uint32) |
| `esp3d_ws_client_path` | Stringa del percorso WS (predefinito `/`) |
| `esp3d_ws_client_subprotocol` | Byte `ESP3DWebSocketSubprotocol` |

### Tipo di client, discovery e avvio

- Tipo di client in output: `ESP3DClientType::websocket_client` (valore `15`, `esp3d_client_types.h`). Tag `[ESP950]`: `WSOCK`.
- Discovery mDNS (schermata Server scan / `[ESP455]`): esegue la scansione di **`_ws._tcp`** (nome di servizio breve; `_websocket._tcp` non viene usato). Il controller deve annunciare `_ws._tcp` (porta = il suo listener WebSocket) per essere trovato. La build del client socket TCP scansiona invece `_telnet._tcp`.
- Avvio differito: stesso ritardo del client TCP, `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` (`tasks_def.h`), applicato in `esp3d_network_services.cpp`.
- Il peer CNC deve esporre un endpoint WebSocket **di testo** che trasporta lo stesso flusso di G-code orientato alle righe del TCP grezzo (dipende da FluidNC / dal controller).

### Valore osservabile aggiornato

| `ESP3DValuesIndex` | Valore | Quando |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | Disconnessione / errore / inattività / `disconnect()` / `stopAutoConnect()` |

La semantica completa dei token (`"U"`, `"T"`, `"C"`, `"?"`, `"A"`) è documentata in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md).

### GCode Handler

In `WEBSOCKET_EVENT_CONNECTED`:
- `esp3dGcodeHandler.getInitCommand()` — stringa di init specifica del firmware (ad es. `$I\n` per grbl/grblHAL).
- `esp3dGcodeHandler.resetStartupCommandsSent()` — riavvia la sequenza di avvio per la nuova connessione.

`sendInitCommand()` accoda la stringa di init come `ESP3DMessage` nella coda TX. È protetta da `_init_command_sent` per garantire che venga eseguita esattamente una volta per connessione WS.

---

## API pubblica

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

## Modello di task e concorrenza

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

**Meccanismi di sicurezza dei thread:**

| Risorsa | Protezione |
|---|---|
| `_rx_queue` (deque RX) | `pthread_mutex_t _rx_mutex` (tramite `ESP3DClient::setRxMutex()`) |
| `_tx_queue` (deque TX) | `pthread_mutex_t _tx_mutex` (tramite `ESP3DClient::setTxMutex()`) |
| `_chunk_queue` | Coda FreeRTOS — sicura per ISR per progetto |
| `_buffer` / `_buffer_pos` | Scrittore logico singolo (task RX + callback di evento per il binario) — nessun mutex aggiuntivo |
| Puntatore `_ws_client` | Controllato per null prima di ogni uso; scritto solo sotto la guardia `_started` |
| Enum `_state` | Scritto dalla callback di evento WS (task IDF); letto dal task RX — caricamento a parola singola, nessuna lettura corrotta su Xtensa |

> **Vincolo LVGL:** `esp3dCommands.process()` viene eseguito sul task RX, non sul task LVGL. I comandi che aggiornano l'interfaccia devono usare `esp3dXValues.set_value()`. L'observable di sistema distribuisce il risultato al task LVGL tramite `ESP3DValues::handle()`. Le chiamate dirette a `lv_obj_*` dal task RX sono vietate. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

---

## Modifiche di a14

- **Risposte proprie inviate subito.** I messaggi ricevuti passano da `processRxMsg()` e `process()` chiama prima `sendOwnAnswer()`: una risposta lunga a un comando ricevuto su questo link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene scritta subito invece di far traboccare la coda TX. La scrittura sul trasporto è stata estratta in `writeTxMsg()`, condivisa con lo svuotamento TX di `handle()`.
- **Ammissione con memoria scarsa e righe perse.** Ogni riga ricevuta passa prima da `rxAdmit()` (una riga rifiutata viene scartata di proposito); i fallimenti di allocazione chiamano `esp3d_rx_line_lost()`, e una riga non inviata alla CNC chiama `esp3d_tx_line_lost()` (il suo `ok` non arriverà mai, S21). Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Un solo task RX per il buffer di riga (H3).** I frame binari (significativi solo per il sottoprocollo `webui-v3`, ignorati negli altri casi) passano ora da `_chunk_queue` come i frame di testo, quindi `feedIncomingByte()` e il buffer di riga sono toccati solo dal task RX (`drainIncomingChunks`). Alimentare i byte binari direttamente sul task dello stack `esp_websocket` creava una gara con lo svuotamento e poteva corrompere il buffer. `xQueueSend(..., 0)` è non bloccante e senza allocazioni; su una coda piena il resto del frame viene scartato con un log.
- **Ping realtime semplice** (senza `\n`), come per il client socket (S20).
- Su una coda RX piena il messaggio più vecchio viene scartato, mai elaborato da questo task (stesso schema degli altri client).

## Gestione degli errori

| Condizione | Risposta |
|---|---|
| Funzionalità disabilitata (`esp3d_socket_client_on` OFF) | `begin()` → `true` (no-op deliberato); `server_status = "?"` |
| Nessun host o porta configurato | `begin()` → `true` (no-op); `server_status = "?"` |
| `_requires_explicit_connect` impostato | `begin()` → `true` (in attesa di `connect()`); `server_status = "?"` |
| Errore nella lettura delle impostazioni | `begin()` → `false`; errore registrato con `esp3d_log_e` |
| `xQueueCreate()` non riuscita | `begin()` → `false`; nessuna perdita di risorse |
| `malloc(_buffer)` non riuscita | Coda liberata; `begin()` → `false` |
| `esp_websocket_client_init()` restituisce null | Risorse liberate; `begin()` → `false` |
| `esp_websocket_client_start()` restituisce un errore | Client distrutto, risorse liberate; `begin()` → `false` |
| Creazione del task non riuscita | Client fermato + distrutto, risorse liberate; `begin()` → `false` |
| Coda di `addRxData()` piena | Il messaggio più vecchio viene eliminato; un nuovo tentativo; se è ancora piena, il messaggio in ingresso viene scartato (`esp3d_log_e`) |
| `sendWsText()` quando non connesso | Restituisce `false`; `handle()` elimina il messaggio TX |
| Coda dei chunk piena nella callback di evento | Frame WS corrente troncato; `esp3d_log_e` emesso; dati parziali scartati |
| Nessun dato CNC per 30 s | `esp_websocket_client_stop()`; stato → disconnesso; `server_status = "?"` |
| Task RX ancora attivo dopo 2 s in `end()` | `vTaskDelete(_xHandle)`; `esp3d_log_e` emesso — solo come ultima risorsa |
