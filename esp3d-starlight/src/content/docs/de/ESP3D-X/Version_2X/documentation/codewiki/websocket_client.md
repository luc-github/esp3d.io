---
title: "WebSocket-Client-Modul"
---

# WebSocket-Client-Modul

> **Umfang:** `main/modules/websocket_client/` + `components/esp_websocket_client/` — ausgehender WebSocket-Transport für die CNC-Kommunikation
> **Build-Flag:** `ESP3D_WS_CLIENT_SERVICE_FEATURE`
> **Zuletzt aktualisiert:** 2026-09-03

---

## Übersicht

Das WebSocket-Client-Modul stellt einen ausgehenden WebSocket-Transport (WS/WSS) bereit, der das CNC-Handbediengerät direkt mit einem CNC-Controller verbindet, der FluidNC oder grblHAL ausführt. Es ist einer von vier unabhängigen CNC-Transporten (seriell, BT Serial, BT BLE, WebSocket/TCP-Socket) und wird zur Build-Zeit durch `ESP3D_WS_CLIENT_SERVICE_FEATURE` gesteuert.

Das Modul steht im **gegenseitigen Ausschluss** zum TCP-Socket-Client (`ESP3D_SOCKET_CLIENT_FEATURE`) — beide erfüllen dieselbe Rolle für ausgehendes TCP zum CNC; es kann immer nur einer von beiden einkompiliert werden (`cmake/sanity_check.cmake` erzwingt dies).

| Transport | Quelldateien | CNC-Verbindung | Hinweise |
|---|---|---|---|
| Serielle UART | `esp3d_serial_client.*` | UART | Immer verfügbar |
| BT Serial (SPP) | `esp3d_bt_serial_client.*` | Klassisches BT | Gegenseitig ausgeschlossen mit WiFi |
| BT BLE (GATT) | `esp3d_bt_ble_client.*` | BLE | Gegenseitig ausgeschlossen mit WiFi |
| Socket-Client (TCP) | `esp3d_socket_client.*` | WiFi TCP | Gegenseitig ausgeschlossen mit diesem Modul |
| **WebSocket-Client** | `esp3d_websocket_client.*` | **WiFi WS/WSS** | **Dieses Modul** |

Siehe [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für den übergeordneten Verbindungsablauf und die Semantik der beobachtbaren Statuswerte, und [feature_resource_matrix.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) §2 für die vollständige Matrix der Build-Ausschlüsse.

---

## Dateistruktur

```
main/modules/websocket_client/
├── esp3d_websocket_client.h     — Class + enum declarations; extern singleton
└── esp3d_websocket_client.cpp   — Full implementation; RX task; event handler

components/esp_websocket_client/
├── esp_websocket_client.c       — Vendored IDF WS transport (TCP + RFC 6455 framing)
└── include/esp_websocket_client.h — API used by this module
```

**Globaler Singleton** (definiert in `esp3d_websocket_client.cpp`):

```cpp
ESP3DWebsocketClient esp3dWebsocketClient;
```

---

## Klassenhierarchie

```
ESP3DClient  (esp3d_client.h — queue management, message lifecycle, mutex helpers)
    └── ESP3DWebsocketClient  (esp3d_websocket_client.h/.cpp)
```

`ESP3DClient` stellt bereit:
- `addRxData()` / `popRx()` / `getRxMsgsCount()` / `clearRxQueue()`
- `addTxData()` / `popTx()` / `getTxMsgsCount()` / `clearTxQueue()`
- `enqueueTxByPriority()` — hohe Priorität → vorne im Deque, normal → hinten
- `setRxMutex()` / `setTxMutex()` — Hooks für die Thread-Sicherheit der Warteschlange
- `newMsg()` / `deleteMsg()` / `setDataContent()` — Lebenszyklus von `ESP3DMessage`

---

## Interne Typen

### `WsChunk` (anonymer Namespace, `.cpp`)

Struktur mit fester Größe, die über die FreeRTOS-Chunk-Warteschlange vom WS-Ereignis-Callback an die RX-Task übergeben wird. Vermeidet die dynamische Speicherallokation im Callback im ISR-Kontext.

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

### Wichtige private Felder

| Feld | Typ | Zweck |
|---|---|---|
| `_ws_client` | `esp_websocket_client*` | Handle für den IDF-WebSocket-Transport |
| `_state` | `ESP3DWebsocketClientState` | Verbunden / getrennt |
| `_host[64]` | `char[]` | CNC-Hostname oder IP (ohne Schema-Präfix) |
| `_path[32]` | `char[]` | WS-Pfad (z. B. `/ws`, Standard `/`) |
| `_uri[128]` | `char[]` | Zusammengesetzte URI (`ws[s]://host:port/path`) |
| `_port` | `uint32_t` | CNC-WebSocket-Port |
| `_started` | `bool` | True zwischen erfolgreichem `begin()` und `end()` |
| `_isRunning` | `bool` | Steuert die RX-Task-Schleife |
| `_xHandle` | `TaskHandle_t` | Handle des RX-Tasks; wird beim Task-Ende auf `nullptr` gesetzt |
| `_chunk_queue` | `QueueHandle_t` | ISR-sichere Warteschlange: Event-Callback → RX-Task |
| `_buffer` | `char*` | Puffer zur Zeilenzusammenstellung (Heap, alloziert in `begin()`) |
| `_buffer_pos` | `size_t` | Schreibzeiger in `_buffer` |
| `_rx_timeout_ms` | `uint64_t` | Zeitstempel des zuletzt empfangenen Chunks (steuert den Flush-Timer) |
| `_last_data_received_ms` | `uint64_t` | Zeitstempel der letzten CNC-Daten (steuert die Inaktivitätsprüfung) |
| `_last_ping_time_ms` | `uint64_t` | Zeitstempel des letzten Pings (drosselt das Senden von `?\n`) |
| `_init_command_sent` | `bool` | Verhindert einen doppelten GCode-Init-Befehl pro Verbindung |
| `_requires_explicit_connect` | `bool` | Wenn gesetzt, überspringt `begin()` den Auto-Start |
| `_subprotocol` | `ESP3DWebSocketSubprotocol` | Aktuelle Auswahl des Subprotokolls |

---

## Build-Konfiguration

In `CMakeLists.txt` aktivieren:

```cmake
option(WS_CLIENT_SERVICE "WebSocket client to CNC" OFF)
```

`cmake/features.cmake` wandelt dies in das Preprocessor-Define `ESP3D_WS_CLIENT_SERVICE_FEATURE` um. Es setzt außerdem `ESP3D_IP_CNC_CLIENT_FEATURE`, wenn **entweder** der TCP-Socket-Client **oder** der WebSocket-Client aktiviert ist; dieses Define steuert die gemeinsame Weboberfläche (Server-Scan, Einstellungen, Auswahloption).

`cmake/sanity_check.cmake` verbietet die Kombination von:
- `WS_CLIENT_SERVICE` + `SOCKET_CLIENT_SERVICE` — zwei konkurrierende CNC-über-WiFi-Transporte.
- `WS_CLIENT_SERVICE` + einem beliebigen Bluetooth-Transport — hardwareseitiger gegenseitiger Ausschluss (kein PSRAM auf den Ziel-Boards).

---

## Lebenszyklus

### Zustandsmaschine der Verbindung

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

### `begin()` — Schritt für Schritt

1. `esp3d_socket_client_on` lesen — `true` zurückgeben (keine Aktion), wenn deaktiviert.
2. `_requires_explicit_connect` prüfen — `true` zurückgeben (wird gewartet), wenn gesetzt.
3. `_host`, `_port`, `_path`, `_subprotocol` aus `ESP3DSettings` lesen.
4. Präfix `wss://` / `ws://` aus `_host` erkennen und entfernen; das Flag `use_wss` merken.
5. Sicherstellen, dass `_path` mit einem `/` beginnt; `_uri = ws[s]://host:port/path` zusammensetzen.
6. Byte-Budgets der RX/TX-Warteschlangen festlegen: `setRxMaxSize(ESP3D_WS_CLIENT_QUEUE_MAX_BYTES)` / `setTxMaxSize(...)`.
7. `xQueueCreate(_chunk_queue)` — Tiefe 24 × `sizeof(WsChunk)`.
8. `malloc(_buffer)` — `ESP3D_WS_CLIENT_RX_BUFFER_SIZE` (1 024) + 1 Byte.
9. `esp_websocket_client_config_t` erstellen (URI, `buffer_size=2048`, `network_timeout_ms=10000`, interner Task-Stack 4 096 / Priorität 5, `skip_cert_common_name_check=true` für WSS, Subprotokoll-String).
10. `esp_websocket_client_init()` + `esp_websocket_register_events(ANY, handler, this)`.
11. `esp_websocket_client_start()` — startet TCP- und WS-Handshake asynchron.
12. `esp3d_ws_client_rx_task` starten und auf `ESP3D_SOCKET_TASK_CORE` (Kern 0) binden.

### `end()` — Behandlung von Selbstaufrufen

`end()` erkennt, ob es selbst auf dem RX-Task läuft (z. B. `[ESP134]OFF` kommt über WebSocket an → `esp3dCommands.process()` → `disconnect()` → `end()` — alles auf dem RX-Task):

**Pfad bei Selbstaufruf:** Setzt `_isRunning = false`, stoppt und zerstört `_ws_client`, und gibt dann zurück. Die RX-Task-Schleife sieht `_isRunning == false`, ruft `resetTaskHandle()` auf (`_xHandle = nullptr`) und löscht sich selbst. Die Bereinigung der Ressourcen (`_chunk_queue`, `_buffer`) erfolgt nach der Guard-Schleife, die sofort endet, sobald `_xHandle` null ist.

**Pfad bei externem Aufrufer:**
1. `_isRunning = false` setzen; `_ws_client` stoppen und zerstören.
2. `_started` zurücksetzen; RX/TX-Warteschlangen leeren und löschen; Zustandsfelder zurücksetzen.
3. Bis zu 2 000 ms auf `_xHandle → nullptr` prüfen (10-ms-Schritte).
4. Den Task mit `vTaskDelete()` zwangsläufig löschen, falls er noch aktiv ist (Notlösung, protokolliert mit `esp3d_log_e`).
5. `_chunk_queue` und `_buffer` freigeben.

> **Lebenszyklus der Mutexe:** `_tx_mutex` und `_rx_mutex` werden im Konstruktor initialisiert und im Destruktor zerstört — **niemals** in `begin()`/`end()`. Eine erneute Initialisierung, während der RX-Task ein Lock hält, würde einen Deadlock in `pthread_mutex_destroy()` verursachen.

---

## Datenfluss

### Eingehend (CNC → Handbediengerät)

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

**Binärer Schnellpfad (nur `webui_v3`):** Binäre Frames umgehen die Chunk-Warteschlange und speisen `feedIncomingByte()` direkt im Event-Callback. Damit wird der binäre Maschinenstrom von FluidNC als einfacher Textzeilenstrom behandelt, ohne eine zusätzliche Kopie durch die Warteschlange.

### Ausgehend (Handbediengerät → CNC)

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

---

## Behandlung von Verbindungsereignissen

`esp3d_ws_cnc_ws_event_handler` ist eine freie Funktion, die in der Klasse als `friend` deklariert und über `esp_websocket_register_events()` als WS-Ereignis-Callback registriert wird. Sie delegiert an `ESP3DWebsocketClient::onWebsocketEvent()` über den `handler_args`-Zeiger:

| WS-Ereignis | Zustand | Nebeneffekte |
|---|---|---|
| `WEBSOCKET_EVENT_CONNECTED` | → `connected` | `server_status = "T"`; Ping-/Daten-Timer zurücksetzen; `_init_command_sent = false`; `sendInitCommand()` aufrufen; `esp3dGcodeHandler.resetStartupCommandsSent()` aufrufen |
| `WEBSOCKET_EVENT_DISCONNECTED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_CLOSED` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_ERROR` | → `disconnected` | `server_status = "?"`; `_init_command_sent = false` |
| `WEBSOCKET_EVENT_DATA` | — | Text → Chunk-Warteschlange; binär (webui_v3) → direkt `feedIncomingByte()` |

---

## Keepalive und Inaktivität

`tickRxFlushAndPing()` wird aus `drainIncomingChunks()` aufgerufen, nachdem die Chunk-Warteschlange in jeder RX-Task-Iteration geleert wurde:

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

| Timer | Schwellwert | Aktion |
|---|---|---|
| RX-Flush | 1 500 ms | Teilweise Zeilenpuffer leeren, um veraltete Teilnachrichten zu verhindern |
| CNC-Ping | 10 000 ms | `?\n` GCode-Statusabfrage senden, um die Verbindung am Leben zu erhalten |
| Inaktivitätsabbruch | 30 000 ms | WS-Client stoppen; Übergang in den Zustand getrennt |

---

## Unterstützung für Subprotokolle

Konfiguriert über `ESP3DSettingIndex::esp3d_ws_client_subprotocol`; beeinflusst den Header des HTTP-Upgrade-Handshakes und den Frame-Behandlungspfad innerhalb von `onWebsocketEvent()`:

| Wert | `Sec-WebSocket-Protocol` | Behandlung von Binärframes |
|---|---|---|
| `none` (0) | Wird nicht gesendet | Ignoriert |
| `webui_v3` (1) | `webui-v3` | Als Byte-Stream dekodiert → `feedIncomingByte()` |
| `esp3d_v1` (2) | `esp3d-v1` | Ignoriert (nur Textframes) |
| `arduino` (3) | `arduino` | Ignoriert (nur Textframes) |

Der Pfad `webui_v3` ermöglicht die Kompatibilität mit dem binären Maschinenstream von FluidNC WebUI v3. Siehe [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) für die vollständige Spezifikation des binären Frame-Aufbaus (V1-Opcodes, Nachrichtenlayout).

---

## Unterstützung für TLS / WSS

Das Host-Feld in den Einstellungen akzeptiert einen optionalen Schemaprefix:

| Gespeicherter Wert | Transport | Zertifikatsprüfung |
|---|---|---|
| `192.168.1.100` | Unverschlüsseltes `ws://` | — |
| `ws://192.168.1.100` | Unverschlüsseltes `ws://` (Prefix entfernt) | — |
| `wss://192.168.1.100` | Verschlüsseltes `wss://` | Übersprungen (`skip_cert_common_name_check = true`) |

Die Zertifikatsprüfung wird absichtlich übersprungen — CNC-Steuerungen in einem LAN verwenden typischerweise selbstsignierte Zertifikate. Eine vollständige CA-Überprüfung steht im Backlog ([features.md §9](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features.md#9-implementation-backlog)).

---

## Speicherlayout

Werte aus `tasks_def.h` (Variante pibot_pendant_v1_0; andere Boards verwenden dieselben Standardwerte):

| Ressource | Größe | Zuweisung |
|---|---|---|
| `_buffer` (Zeilenaufbau) | `ESP3D_WS_CLIENT_RX_BUFFER_SIZE + 1` = 1 025 B | `malloc()` in `begin()` |
| `_chunk_queue` | 24 Slots × `sizeof(WsChunk)` ≈ 3 120 B | `xQueueCreate()` in `begin()` |
| `WsChunk.data` | `ESP3D_WS_CLIENT_CHUNK_MAX` = 128 B pro Slot | Innerhalb des FreeRTOS-Warteschlangenpuffers |
| RX-/TX-Deques | Bis zu `ESP3D_WS_CLIENT_QUEUE_MAX_BYTES` = 2 048 B jeweils | `ESP3DClient`-Deque (Heap) |
| RX-Task-Stack | `ESP3D_WS_CLIENT_TASK_SIZE` = 8 192 B | FreeRTOS-Task |
| Interner IDF-WS-Puffer | 2 048 B (`cfg.buffer_size`) | Intern in der IDF-Komponente |

**Entfernen aus der RX-Warteschlange:** Wenn `addRxData()` fehlschlägt (Warteschlange voll), wird die älteste Nachricht verworfen, um Platz zu schaffen; die eingehende Nachricht wird einmal erneut versucht. Schlägt auch der erneute Versuch fehl, wird die eingehende Nachricht mit `esp3d_log_e` verworfen. Dies ist dasselbe Back-Pressure-Muster wie bei `bt_serial`, `bt_ble` und `usb_serial`. Die Schleife zum Entfernen ruft `ESP3DClient::deleteMsg()` ohne `esp3dCommands.process()` auf — sicher sowohl im Kontext des Event-Callbacks als auch im Kontext des RX-Tasks.

Zum allgemeinen Budget für Heap-Fragmentierung siehe [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Integrationsschnittpunkte

### Bei `begin()` gelesene Einstellungsschlüssel

| `ESP3DSettingIndex` | Inhalt |
|---|---|
| `esp3d_socket_client_on` | Byte zum Aktivieren/Deaktivieren der Funktion |
| `esp3d_socket_client_address` | CNC-Host-Zeichenkette (optionaler `ws://`/`wss://`-Prefix) |
| `esp3d_socket_client_port` | CNC-Port (uint32) |
| `esp3d_ws_client_path` | WS-Pfad-Zeichenkette (Standard `/`) |
| `esp3d_ws_client_subprotocol` | `ESP3DWebSocketSubprotocol`-Byte |

### Client-Typ, Erkennung und Start

- Ausgabe des Client-Typs: `ESP3DClientType::websocket_client` (Wert `15`, `esp3d_client_types.h`). Tag `[ESP950]`: `WSOCK`.
- mDNS-Erkennung (Server-Scan-Ansicht / `[ESP455]`): durchsucht **`_ws._tcp`** (kurzer Dienstname; `_websocket._tcp` wird nicht verwendet). Die Steuerung muss `_ws._tcp` bekannt geben (Port = ihr WebSocket-Listener), damit sie gefunden wird. Der Build des TCP-Socket-Clients durchsucht stattdessen `_telnet._tcp`.
- Verzögerter Start: dieselbe Verzögerung wie beim TCP-Client, `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` (`tasks_def.h`), angewendet in `esp3d_network_services.cpp`.
- Der CNC-Partner muss einen **Text**-WebSocket-Endpunkt bereitstellen, der denselben zeilenorientierten G-Code-Stream wie rohes TCP trägt (abhängig von FluidNC / Steuerung).

### Aktualisierter beobachtbarer Wert

| `ESP3DValuesIndex` | Wert | Wann |
|---|---|---|
| `server_status` | `"T"` | `WEBSOCKET_EVENT_CONNECTED` |
| `server_status` | `"?"` | Trennung / Fehler / Inaktivität / `disconnect()` / `stopAutoConnect()` |

Die vollständige Bedeutung der Tokens (`"U"`, `"T"`, `"C"`, `"?"`, `"A"`) ist in [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) dokumentiert.

### GCode-Handler

Bei `WEBSOCKET_EVENT_CONNECTED`:
- `esp3dGcodeHandler.getInitCommand()` — firmwarespezifische Init-Zeichenkette (z. B. `$I\n` für grbl/grblHAL).
- `esp3dGcodeHandler.resetStartupCommandsSent()` — startet die Startsequenz für die neue Verbindung neu.

`sendInitCommand()` stellt die Init-Zeichenkette als `ESP3DMessage` in der TX-Warteschlange ein. Sie ist durch `_init_command_sent` geschützt, um sicherzustellen, dass sie genau einmal pro WS-Verbindung ausgelöst wird.

---

## Öffentliche API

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

## Task- und Nebenläufigkeitsmodell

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

**Mechanismen für Threadsicherheit:**

| Ressource | Schutz |
|---|---|
| `_rx_queue` (RX deque) | `pthread_mutex_t _rx_mutex` (über `ESP3DClient::setRxMutex()`) |
| `_tx_queue` (TX deque) | `pthread_mutex_t _tx_mutex` (über `ESP3DClient::setTxMutex()`) |
| `_chunk_queue` | FreeRTOS-Queue — per Design ISR-sicher |
| `_buffer` / `_buffer_pos` | Ein logischer Schreiber (RX-Task + Event-Callback für Binärdaten) — kein zusätzliches Mutex |
| `_ws_client`-Zeiger | Vor jeder Verwendung auf Null geprüft; wird nur unter der `_started`-Bedingung geschrieben |
| `_state`-Enum | Wird vom WS-Event-Callback geschrieben (IDF-Task); gelesen vom RX-Task — Einzelwort-Ladevorgang, keine zerrissenen Lesevorgänge auf Xtensa |

> **LVGL-Einschränkung:** `esp3dCommands.process()` läuft im RX-Task, nicht im LVGL-Task. Befehle, die die Weboberfläche aktualisieren, müssen `esp3dXValues.set_value()` verwenden. Das beobachtbare System gibt das Ergebnis über `ESP3DValues::handle()` an den LVGL-Task weiter. Direkte `lv_obj_*`-Aufrufe aus dem RX-Task sind verboten. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md).

---

## Änderungen a14

- **Eigene Antworten werden sofort gesendet.** Empfangene Nachrichten laufen durch `processRxMsg()`, und `process()` ruft zuerst `sendOwnAnswer()` auf: Eine lange Antwort auf einen Befehl, der über diesen Link empfangen wurde (`[ESP400]`, `[ESP0]`, `[ESP740]`…), wird sofort geschrieben, anstatt die TX-Warteschlange überlaufen zu lassen. Der Transportschreibvorgang wurde in `writeTxMsg()` ausgegliedert und wird gemeinsam mit dem Abarbeiten der TX-Warteschlange in `handle()` genutzt.
- **Zulassung bei wenig Speicher und verlorene Zeilen.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()` (eine abgelehnte Zeile wird absichtlich verworfen); Allokationsfehler rufen `esp3d_rx_line_lost()` auf, und eine Zeile, die nicht an den CNC gesendet wird, ruft `esp3d_tx_line_lost()` auf (ihr `ok` wird nie eintreffen, S21). Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Ein RX-Task für den Zeilenpuffer (H3).** Binäre Frames (nur für das Subprotokoll `webui-v3` sinnvoll, sonst ignoriert) laufen jetzt wie Text-Frames über `_chunk_queue`, sodass `feedIncomingByte()` und der Zeilenpuffer nur vom RX-Task berührt werden (`drainIncomingChunks`). Das direkte Einspeisen binärer Bytes im `esp_websocket`-Stack-Task erzeugte ein Race mit dem Abarbeiten und konnte den Puffer beschädigen. `xQueueSend(..., 0)` ist nicht blockierend und allokiert nicht; bei einer vollen Warteschlange wird der Rest des Frames verworfen und protokolliert.
- **Reiner Realtime-Ping** (ohne `\n`), wie beim Socket-Client (S20).
- Bei einer vollen RX-Warteschlange wird die älteste Nachricht verworfen und nie aus diesem Task verarbeitet (gleiches Muster wie bei den anderen Clients).

## Fehlerbehandlung

| Bedingung | Antwort |
|---|---|
| Funktion deaktiviert (`esp3d_socket_client_on` OFF) | `begin()` → `true` (bewusstes No-op); `server_status = "?"` |
| Kein Host oder Port konfiguriert | `begin()` → `true` (No-op); `server_status = "?"` |
| `_requires_explicit_connect` gesetzt | `begin()` → `true` (wartet auf `connect()`); `server_status = "?"` |
| Fehler beim Lesen der Einstellungen | `begin()` → `false`; Fehler mit `esp3d_log_e` protokolliert |
| `xQueueCreate()` schlägt fehl | `begin()` → `false`; kein Ressourcen-Leck |
| `malloc(_buffer)` schlägt fehl | Queue freigegeben; `begin()` → `false` |
| `esp_websocket_client_init()` gibt `null` zurück | Ressourcen freigegeben; `begin()` → `false` |
| `esp_websocket_client_start()` gibt einen Fehler zurück | Client zerstört, Ressourcen freigegeben; `begin()` → `false` |
| Task-Erstellung schlägt fehl | Client gestoppt + zerstört, Ressourcen freigegeben; `begin()` → `false` |
| Warteschlange von `addRxData()` voll | Älteste Nachricht verworfen; ein erneuter Versuch; wenn weiterhin voll, eingehende Nachricht verworfen (`esp3d_log_e`) |
| `sendWsText()` ohne Verbindung | Gibt `false` zurück; `handle()` löscht die TX-Nachricht |
| Chunk-Warteschlange im Event-Callback voll | Aktuelles WS-Frame abgeschnitten; `esp3d_log_e` ausgegeben; unvollständige Daten verworfen |
| 30 s lang keine CNC-Daten | `esp_websocket_client_stop()`; Zustand → disconnected; `server_status = "?"` |
| RX-Task nach 2 s in `end()` noch aktiv | `vTaskDelete(_xHandle)`; `esp3d_log_e` ausgegeben — nur als letzte Maßnahme |
