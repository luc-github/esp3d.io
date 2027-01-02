---
title: "Socket-Client-Modul"
---

# Socket-Client-Modul

## Übersicht

Das Socket-Client-Modul (`main/modules/socket_client/`) implementiert den **WiFi-TCP-Transport** für die Verbindung zum CNC-Controller des Handbediengeräts. Es ist einer von vier unabhängigen CNC-Kommunikationstransports — neben [Serial](serial_client.md), [BT Serial](bluetooth_serial.md) und [BT BLE](bluetooth_ble.md) — und wird ausschließlich verwendet, wenn `SOCKET_CLIENT_SERVICE` zur Build-Zeit aktiviert ist.

Wenn es aktiv ist, baut das Modul eine dauerhafte Rohe-TCP-Verbindung (Telnet-Stil) zu einem CNC-Controller auf, der FluidNC, grbl oder grblHAL ausführt. Es behandelt alle Ereignisse des Verbindungslebenszyklus — WiFi nicht bereit, Host nicht erreichbar, halboffene Verbindungen, kontrollierter Wiederaufbau — innerhalb eines einzigen selbstheilenden FreeRTOS-Tasks, ohne dass die Netzwerkebene ihn bei jedem Wiederverbinden neu starten muss.

> **Build-Exklusivität:** `SOCKET_CLIENT_SERVICE` und `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS-Dienste schließen sich gegenseitig aus. Siehe `cmake/sanity_check.cmake` und [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md), bevor die Transportrichtlinie geändert wird.

---

## Architektur

### Position des Moduls im System

```mermaid
graph TD
    subgraph Network_Layer["Netzwerkschicht"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["Socket-Client-Modul (dieses Modul)"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[Zustandsmaschine für die Verbindung]
    end

    subgraph Core_Infrastructure["Kerninfrastruktur"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[ESP3DClient-Basis]
    end

    subgraph CNC_Integration["CNC-Integration"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["Hardware / Betriebssystem"]
        LWIP[lwIP BSD Sockets]
        FREERTOS[FreeRTOS]
        CNC[CNC-Controller\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|begin nach 650 ms Verzögerung| SC
    NET -->|Modusprüfung| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|Host, Port, aktiviert| SC
    SC -->|vererbt| CLIENT_BASE
    SC -->|erzeugt| RX_TASK
    RX_TASK -->|steuert| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|TCP I/O| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|process| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|process| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|UI-Aktualisierung| UI["UI / Ansichten"]
```

### Zusammenhänge der Komponenten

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

## Zustandsmaschine der Verbindung

Der Lebenszyklus der TCP-Verbindung wird durch die Enumeration `ESP3DSocketClientState` bestimmt. Die Übergänge werden ausschließlich durch die RX-Task-Schleife ausgelöst.

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / Task gestartet

    disconnected --> connecting : connectToServer() aufgerufen\n(WiFi STA bereit + IP vorhanden)
    disconnected --> disconnected : WiFi STA nicht bereit\noder noch keine IP\n(5 s Warten auf neuen Versuch)

    connecting --> connected : TCP-Handshake OK\n(select() schreibbereit + SO_ERROR == 0)
    connecting --> disconnected : TCP-Handshake fehlgeschlagen\noder Zeitüberschreitung (10 s)\noder _isRunning = false

    connected --> disconnected : recv() = 0 (sauberes FIN)\noder ECONNRESET / ENOTCONN / EPIPE\noder Zeitüberschreitung bei Inaktivität (30 s)\noder end() aufgerufen

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        TCP_NODELAY aktiviert
        Init-Befehl gesendet ($I\n)
        Ping alle 10 s im Leerlauf
        Trennung nach 30 s Inaktivität
    end note

    note right of disconnected
        ECONNRESET-Backoff: 3 s normal,
        10 s nach 3 aufeinanderfolgenden Resets
        connectToServer() schützt vor
        vorzeitigen getaddrinfo()-Aufrufen
    end note
```

---

## Datenfluss

### RX-Pfad: CNC-Controller → CNC-Handbediengerät

```mermaid
sequenceDiagram
    participant CNC as CNC-Controller
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as RX-Warteschlange
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as UI / Werte

    loop Alle ~10 ms (RX-Task-Schleife)
        readSocket->>lwIP: recv(fd, _data, 1024, 0) nicht blockierend
        lwIP-->>CNC: (Daten aus dem TCP-Stream)
        CNC-->>lwIP: GCode-Antwortbytes
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: In _buffer zusammenfügen\nAufsplitten an \n oder \r
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: Antwort interpretieren
        GH->>UI: Positionen / Status aktualisieren
    end
```

### TX-Pfad: CNC-Handbediengerät → CNC-Controller

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / UI
    participant process as process(msg)
    participant TXQueue as TX-Warteschlange
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / BSD-Socket
    participant CNC as CNC-Controller

    GH->>process: neues ESP3DMessage (GCode-Zeile)
    process->>TXQueue: enqueueTxByPriority(msg)\nhohe Priorität → vorne\nnormal → hinten
    loop Alle ~10 ms (state == connected)
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: send()-Schreibschleife\nbehandelt unvollständige Sends\nEAGAIN bis zu 5 s
        lwIP-->>CNC: TCP-Bytes
        handle->>handle: deleteMsg(msg)
    end
```

---

## Selbstheilende Verbindungsschleife

Der RX-Task (`esp3d_socket_client_rx_task`) wird nie beendet, außer wenn `end()` aufgerufen wird. Er implementiert die gesamte Wiederholungs- und Reconnect-Logik intern, sodass keine externe Orchestrierung erforderlich ist.

```mermaid
flowchart TD
    START([Taskstart]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- Nein --> EXIT([vTaskDelete self])
    CHECK_RUNNING -- Ja --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- Nein --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{Erfolg?}
    CONNECT_OK -- Ja --> HANDLE
    CONNECT_OK -- Nein --> WAIT["5 s warten\n10-ms-Abschnitte, prüft _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- Ja --> READ[readSocket\nrecv + Zeilenzusammenstellung\nping + Inaktivitätsprüfung]
    READ --> HANDLE[handle\ndrain RX → cmds\ndrain TX → socket]
    HANDLE --> SLEEP[10 ms warten]
    SLEEP --> CHECK_RUNNING
```

### Details zu connectToServer()

```mermaid
flowchart TD
    A([connectToServer aufgerufen]) --> B{WiFi-STA-Modus\nund lokale IP vorhanden?}
    B -- Nein --> FAIL([return false])
    B -- Ja --> C[closeSocket, falls offen]
    C --> D{Einfaches IPv4?\ninet_aton}
    D -- Ja --> E[getaddrinfo überspringen\nkein Heap, kein DNS]
    D -- Nein --> F[getaddrinfo\nHostnamenauflösung\nErgebnis sofort freigeben]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect gibt EINPROGRESS zurück]
    I --> J["select-Schleife (100-ms-Abschnitte)\nmax. 10 s, prüft _isRunning"]
    J --> K{Schreibbar und SO_ERROR == 0?}
    K -- Nein / Timeout --> FAIL2([closeSocket, false zurückgeben])
    K -- Ja --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\nZeitstempel zurücksetzen\nTX-/RX-Warteschlangen leeren]
    M --> N[server_status = T setzen]
    N --> O[sendInitCommand\nInit-Befehl in TX einreihen]
    O --> SUCCESS([true zurückgeben])
```

---

## Keep-Alive und Erkennung von Inaktivität

Das Modul verwendet einen zweistufigen Watchdog, um tote TCP-Verbindungen zu erkennen, die der lwIP-Stack nicht selbst erkennen kann (z. B. ungemeldete Stromausfälle, bei denen kein TCP FIN/RST gesendet wird):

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

| Konstante | Wert | Zweck |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | Sendet `?`, wenn für diesen Zeitraum keine Daten empfangen wurden |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | Schließt die Verbindung, wenn nach den Pings weiterhin keine Daten eingehen |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | Leert den unvollständigen Zeilenpuffer (Eingabeaufforderungen ohne `\n`) |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | Maximale Zeit für neue Versuche bei blockierendem `send()` (Überlast der WiFi-TX) |
| `RESET_BACKOFF_THRESHOLD` | 3 | Aufeinanderfolgende Resets, bevor ein längerer Backoff ausgelöst wird |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | Verlängerter Backoff, damit der entfernte Telnet-Server eine veraltete Sitzung schließen kann |

---

## Lebenszyklus: begin() / end()

### Ablauf von begin()

`begin()` wird von `ESP3DNetworkServices` nach einer Verzögerung von 650 ms aufgerufen, sobald WiFi STA eine IP-Adresse erhalten hat. Er kann auch direkt durch den Befehl `[ESP134] ON` ausgelöst werden.

```mermaid
flowchart TD
    A([begin aufgerufen]) --> LOCK{Atomic begin lock\nbereits gesetzt?}
    LOCK -- Ja --> BUSY([return false])
    LOCK -- Nein --> END_PREV[end - bisherigen Zustand bereinigen]
    END_PREV --> CHK_OUTPUT{Konfigurierter Ausgabeclient\n== socket_client?}
    CHK_OUTPUT -- Nein --> NOOP([return true, keine Aktion])
    CHK_OUTPUT -- Ja --> CHK_ENABLED{esp3d_socket_client_on == ON?}
    CHK_ENABLED -- Nein --> SET_Q[server_status = ? setzen\nreturn true]
    CHK_ENABLED -- Ja --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- Ja --> SET_Q2[set server_status = ?\nreturn true]
    CHK_EXPLICIT -- Nein --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{Host leer?}
    CHK_HOST -- Ja --> SET_Q3[set server_status = ?\nreturn true]
    CHK_HOST -- Nein --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0?}
    CHK_PORT -- Ja --> SET_Q4[set server_status = ?\nreturn true]
    CHK_PORT -- Nein --> ALLOC_DATA[malloc _data 1025 Byte]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 Byte]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\n8192 Byte Stack\nCore 0 / Priorität 5]
    SPAWN --> OK{pdPASS?}
    OK -- Ja --> SUCCESS([_isRunning = true, return true])
    OK -- Nein --> CLEANUP([Puffer freigeben, return false])
```

### Ablauf von end()

`end()` ist idempotent und kann sicher aus jedem Task-Kontext aufgerufen werden, auch aus dem RX-Task selbst (Selbstaufruf-Pfad, z. B. wenn `[ESP134] OFF` über den TCP-Socket eintrifft).

```mermaid
flowchart TD
    A([Ende aufgerufen]) --> SELF{Aufruf von\nRX-Task selbst?\nselfCall}

    SELF -- Ja --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[Shutdown überspringen und warten\nkann den eigenen Task nicht abwarten]
    SKIP_WAIT --> CLEANUP

    SELF -- Nein --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{Socket offen und\nstate == connected?}
    SHUTDOWN -- Ja --> SHUT[shutdown SHUT_RDWR\nentblockt blockierendes recv im RX-Task]
    SHUTDOWN -- Nein --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["Bis zu 2 s auf die Beendigung des RX-Tasks warten\n10-ms-Slices, _xHandle wird NULL"]
    WAIT --> EXITED{_xHandle == NULL?}
    EXITED -- Ja --> CLOSE[closeSocket]
    EXITED -- Nein --> FORCE["log_e: erzwungenes Löschen\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([_data freigeben\n_buffer freigeben\nPort / Host / Zustand zurücksetzen])
```

> **Mutex-Sicherheit:** Mutexe werden **einmalig** im Konstruktor initialisiert und nur im Destruktor zerstört. `begin()` und `end()` dürfen sie nicht erneut initialisieren oder zerstören — der RX-Task kann einen Mutex halten, während `end()` aus einem anderen Kontext läuft, und `pthread_mutex_destroy()` an einem gehaltenen Mutex führt zu einem Deadlock (Interrupt WDT auf CPU1).

---

## Nachrichten-Routing

Empfangene Bytes werden zu Zeilen zusammengesetzt, in `ESP3DMessage` verpackt und weitergeleitet, je nachdem, ob der Socket-Client der konfigurierte Ausgabetransport ist:

| Bedingung | Feld `target` | Wirkung |
|---|---|---|
| Socket-Client IST der Ausgabe-Client | `ESP3DClientType::all_clients` | Broadcastet die Antwort an alle Verbraucher (serielles Terminal, WebUI usw.) — entspricht dem Verhalten des seriellen Clients |
| Socket-Client IST NICHT der Ausgabe-Client | `ESP3DClientType::stream` | Wird nur an den GCode-Host weitergeleitet, doppelte Weiterleitung wird vermieden |

- **Authentifizierungsebene:** auf `admin` gesetzt — WiFi LAN wird als vertrauenswürdiges Netzwerk behandelt.
- **`request_id.id`:** wird auf den Datei-Deskriptor des Sockets gesetzt, damit der Befehls-Router Antworten zuordnen kann.

### Strategie zum Entfernen alter Nachrichten aus der RX-Warteschlange

Wenn die RX-Warteschlange voll ist, entfernt das Modul alte Nachrichten (d. h. es verarbeitet sie), um Platz zu schaffen, anstatt eingehende Daten stillschweigend zu verwerfen:

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{addRxData erfolgreich?}
    B -- Ja --> OK([fertig])
    B -- No - queue full --> C[Benötigte Bytes berechnen]
    C --> D{getRxMsgsCount > 0\nund freed < needed?}
    D -- Ja --> E[popRx älteste Nachricht]
    E --> F[esp3dCommands.process\nverworfene Nachricht]
    F --> D
    D -- Nein --> G{addRxData erneut versuchen}
    G -- Ja --> OK
    G -- Nein --> FAIL([deleteMsg, Fehler protokollieren])
```

---

## Konfiguration

### NVS-Einstellungen

| Einstellungsindex | Typ | Beschreibung |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | Enable-Flag: `1` = ON, `0` = OFF |
| `esp3d_socket_client_address` | `string` (max. 63 Zeichen) | IP-Adresse oder Hostname des Ziel-CNC-Controllers |
| `esp3d_socket_client_port` | `uint32_t` | Ziel-TCP-Port (typischerweise 23 für Telnet / FluidNC) |

Die Einstellungen werden bei jedem `begin()`-Aufruf über `ESP3DSettings` aus NVS gelesen. Sie können zur Laufzeit über die Einstellungsansicht (`settings_list_screen`) oder den Befehl `[ESP134]` geändert werden und wirken dann beim nächsten `connect()`-Aufruf.

### Buildzeit-Konstanten (`tasks_def.h`)

| Konstante | Typischer Wert | Beschreibung |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 Bytes | RX-Task-Stack — größer als der Socket-Server (4096), da `getaddrinfo()`/DNS etwa 3–4 KB lwIP-Stacktiefe benötigt |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | FreeRTOS-Task-Priorität (geteilt mit dem Socket-Server) |
| `ESP3D_SOCKET_TASK_CORE` | 0 (Core 0) | Auf Core 0 gebunden; LVGL/UI läuft auf Core 1 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 Bytes | Byte-Grenzen der TX- und RX-Warteschlange |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 ms | Verzögerung, bevor `begin()` aufgerufen wird, nachdem WiFi STA eine IP erhalten hat |

### Build-Feature-Flag

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

Wenn `ON`, verbietet `cmake/sanity_check.cmake`, dass `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` und `WS_CLIENT_SERVICE` gleichzeitig aktiv sind. Siehe [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) für die vollständige Kompatibilitätsmatrix.

---

## API-Referenz

### Öffentliche Schnittstelle (`ESP3DSocketClient`)

| Methode | Beschreibung |
|---|---|
| `begin()` | Liest die Einstellungen, weist Puffer zu und startet den RX-Task. Wird von `ESP3DNetworkServices` oder `[ESP134] ON` aufgerufen. Gibt `true` bei Erfolg zurück bzw. ist ein konfiguriertes No-op. Ein atomarer Flag verhindert den gleichzeitigen Wiedereintritt. |
| `end()` | Baut die Verbindung ab, stoppt den RX-Task und gibt alle Puffer frei. Idempotent. Sicher aus jedem Task-Kontext, auch aus dem RX-Task selbst. |
| `handle()` | Verarbeitet eine RX-Nachricht → `esp3dCommands`; verarbeitet eine TX-Nachricht → Socket. **Design mit nur einem Aufrufer:** darf nur aus der RX-Task-Schleife aufgerufen werden. |
| `process(msg)` | Reiht eine ausgehende Nachricht in die TX-Warteschlange ein (prioritätsgewichtet). Wird vom Befehls-Router aufgerufen, um GCode an die CNC-Steuerung weiterzuleiten. |
| `flush()` | No-op (API-Kompatibilität mit `ESP3DClient`). TX wird in `handle()` abgearbeitet. |
| `connect()` | Löscht `_requires_explicit_connect` und ruft `begin()` auf. Wird durch `[ESP134] ON` ausgelöst. |
| `disconnect()` | Ruft `end()` auf und setzt `server_status = '?'`. Wird durch `[ESP134] OFF` ausgelöst. |
| `stopAutoConnect()` | Stoppt eine aktive Verbindung und setzt `_requires_explicit_connect = true`. Wird aus `wifi_scan_screen` aufgerufen, wenn sich SSID/Passwort ändern, um einen automatischen Wiederaufbau der Verbindung zum falschen Netzwerk zu verhindern. |
| `connectToServer()` | Löst den Host auf (schneller IPv4-Pfad über `inet_aton`, Rückfall auf `getaddrinfo`), erstellt einen nicht blockierenden Socket und wartet mit 100-ms-Select-Abschnitten auf den TCP-Handshake. Intern — wird aus der RX-Task-Schleife aufgerufen. |
| `readSocket()` | `recv()` → Zeilenzusammenstellung → `pushMsgToRxQueue`. Behandelt außerdem Ping-Keep-Alive und Inaktivitäts-Timeout. Intern. |
| `sendInitCommand()` | Reiht den Init-Befehl des GCode-Handlers (z. B. `$I\n`) einmal pro TCP-Verbindung ein, um die Firmware-Identifikation auszulösen. Intern. |
| `isConnected()` | `true`, wenn `_state == ESP3DSocketClientState::connected`. |
| `isRunning()` | `true`, solange die RX-Task-Schleife weiterlaufen soll. |
| `canSendData()` | `true`, wenn gestartet, verbunden und der Socket-fd gültig ist. |
| `started()` | `true` zwischen einem erfolgreichen `begin()` und dem nächsten `end()`. |
| `resetTaskHandle()` | Wird vom RX-Task unmittelbar vor `vTaskDelete(NULL)` aufgerufen, um `_xHandle` auf null zu setzen. |

### Globaler Singleton

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

Definiert in `esp3d_socket_client.cpp`. Referenziert von:
- `ESP3DNetworkServices` — ruft `begin()` / `end()` bei Netzwerkwechseln auf
- `[ESP134]`-Befehlshandler — für `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` — ruft `stopAutoConnect()` bei Änderung von SSID/Passwort auf
- `settings_list_screen` — liest `host()` / `port()` zur Anzeige

---

## server_status Observable

Der Socket-Client schreibt in `ESP3DValuesIndex::server_status`, um den Verbindungsindikator in der Weboberfläche zu steuern:

| Wert | Gesetzt von | Bedeutung |
|---|---|---|
| `"T"` | `connectToServer()` | **Verbindungsaufbau** — TCP-Verbindung steht, wartet auf die Firmware-Identifikation (`$I`-Antwort) |
| `"C"` | GCode-Handler | **Verbunden** — Firmware identifiziert, voll funktionsfähig |
| `"?"` | `begin()` / `end()` / Fehlerpfade | **Unbekannt / getrennt** — keine aktive Verbindung oder Warten auf die Konfiguration |

Siehe [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) für den vollständigen Statuslebenszyklus über alle Transportschichten.

---

## Änderungen an a14

- **Eigene Antworten werden sofort gesendet.** Empfangene Nachrichten laufen durch `processRxMsg()`, und `process()` ruft zuerst `sendOwnAnswer()` auf: eine lange Antwort auf einen Befehl, der über diesen Link empfangen wurde (`[ESP400]`, `[ESP0]`, `[ESP740]`…), wird sofort geschrieben, anstatt die TX-Warteschlange überlaufen zu lassen. Das Schreiben des Transports ist in `writeTxMsg()` ausgegliedert und wird mit dem TX-Drain von `handle()` geteilt.
- **Annahme bei wenig Speicher und verlorene Zeilen.** Jede empfangene Zeile durchläuft zuerst `rxAdmit()` (eine abgelehnte Zeile wird absichtlich verworfen); Allokationsfehler rufen `esp3d_rx_line_lost()` auf, und eine Zeile, die nicht an die CNC gesendet wird, ruft `esp3d_tx_line_lost()` auf (ihr `ok` wird nie eintreffen, S21). Siehe [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Realtime-Ping ohne Zeilenumbruch.** Das Keepalive `?` wird als einzelnes Byte ohne `\n` gesendet: Mit einem Zeilenumbruch entfernt der Controller das `?` und antwortet auf die übrig bleibende leere Zeile mit `ok` / `error:1`, was der Gcode-Host für die Antwort auf seinen eigenen ausstehenden Befehl hielt (S20, Synchronverschiebung des Datenflusses).
- Ein Schreibfehler setzt `_isRunning = false` nicht mehr direkt: `readSocket()` erkennt die gestörte Verbindung beim nächsten `recv()`.
- Debug-Logs zeigen eine druckbare Kopie der an die CNC gesendeten Bytes (nicht druckbare Bytes als `\xNN`) und deren Ursprung.
- `server_status` / `connection_status` aus den Netzwerkschichten folgen `ESP3DNetwork::radioIsCncLink()` ([network.md](network.md)); die Ansicht für den Verbindungsstatus kann auf den Server-Scan zurückfallen, wenn der gespeicherte Server nicht innerhalb von 20 s erreichbar ist ([connection_status_screen.md](connection_status_screen.md)).

---

## Integration mit anderen Modulen

```mermaid
graph LR
    subgraph Uses["Modul hängt ab von"]
        NETSVC[ESP3DNetworkServices\nBeginn / Ende des Lebenszyklus]
        WIFI[ESP3DWifiClient\ngetLocalIp-Absicherung]
        NET[ESP3DNetwork\ngetMode-Absicherung]
        SETTINGS[ESP3DSettings\nNVS-Lesevorgänge]
        CMDS[esp3dCommands\nNachrichten-Routing]
        GH[GCodeHandlerService\ninit-Befehl]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["Modul steuert"]
        GCODE_HOST[GCodeHostService\nStream-Task]
        UI_SCREENS[UI Screens\nconnection_status\nsettings_list]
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

| Modul | Interaktion |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | Ruft `begin()` auf, nachdem die WiFi-IP erhalten wurde (650 ms Verzögerung); ruft `end()` beim Abbauen des Netzwerks auf |
| [`ESP3DWifiClient`](wifi.md) | `getLocalIp()` wird in `connectToServer()` geprüft, um ein verfrühtes `getaddrinfo()` vor der Bereitschaft von lwIP zu verhindern |
| [`ESP3DNetwork`](network.md) | `getMode()` wird geprüft, um den aktiven WiFi-STA-Modus zu bestätigen, bevor ein TCP-Connect versucht wird |
| [`ESP3DSettings`](settings.md) | NVS-Lesevorgänge für Host-Adresse, Port und Aktivierungsflag während `begin()` |
| [`esp3dCommands`](esp3d_commands.md) | Erhält geparste CNC-Antworten über `process()`; `getOutputClient()` bestimmt den Broadcast-Umfang der Nachricht |
| [`GCodeHandlerService`](gcode_host.md) | Stellt `getInitCommand()` für den Handshake nach dem Connect bereit; `resetStartupCommandsSent()` startet die Startsequenz bei einem erneuten Verbindungsaufbau neu |
| [`GCodeHostService`](gcode_host.md) | Sendet GCode-Zeilen über `process()` an den Socket-Client; Flusssteuerung durch die Zustandsmaschine für das GCode-Streaming |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` steuert den Verbindungsindikator der Weboberfläche |
| [`connection_status_screen`](connection_status_screen.md) | Registriert sich für `server_status`, um den Übertragungsstatus in der Weboberfläche anzuzeigen |
| [`settings_list_screen`](settings_settings_list_screen.md) | Liest Host/Port aus den Einstellungen und ruft `stopAutoConnect()` auf, wenn sie geändert werden |

---

## Speicherberücksichtigungen

Dieses Modul folgt den ESP32-Speicherregeln des gesamten Projekts (siehe [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)):

- **Dynamische Puffer:** Zwei `malloc()`-Aufrufe in `begin()`, jeweils 1025 Bytes — `_data` (Ziel für rohes `recv()`) und `_buffer` (Akkumulator für die Zeilenzusammenstellung). Beide werden auf Fehlschlag geprüft, wobei der freie Heap und der größte freie Block protokolliert werden.
- **Byte-Grenzen der Warteschlangen:** TX- und RX-Warteschlangen sind auf `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` (2048 Bytes) begrenzt, um die Heap-Reservierung im ungünstigsten Fall einzuschränken.
- **Stackgröße:** 8192 Bytes, gegenüber 4096 Bytes beim Socket-Server. Der zusätzliche Speicher wird benötigt, weil `getaddrinfo()` / DNS-Auflösung etwa 3–4 KB an interner lwIP-Stacktiefe verwendet.
- **Schnellpfad für reine IP-Adressen:** `inet_aton()` wird vor `getaddrinfo()` versucht. Bei direkten IP-Adressen (das gängige CNC-Telnet-Ziel) vermeidet dies sämtliche Heap-Allokierung und den DNS-Roundtrip vollständig.
- **`getaddrinfo()`-Ergebnis:** Wird sofort nach dem Kopieren der aufgelösten Adresse freigegeben — keine Heap-Referenz verlässt den Connect-Pfad.
- **Keine Allokierung im Hot Path:** `readSocket()` wiederverwendet bei jeder recv-Iteration das statisch allozierte `_data` und `_buffer`.

## Nebenläufigkeit und Threadsicherheit

| Ressource | Schutzmechanismus |
|---|---|
| `_tx_queue` | `_tx_mutex` (pthread-Mutex ohne Rekursion, im Konstruktor initialisiert, im Destruktor freigegeben) |
| `_rx_queue` | `_rx_mutex` (gleiches Muster) |
| `_socket` fd | Wird **vor** `close()` auf `FREE_SOCKET_HANDLE` invalidiert. `sendToSocket()` validiert den fd in jedem Schleifendurchlauf erneut, um eine gleichzeitige Schließung durch `end()` oder den WiFi-Abbau zu erkennen |
| Wiedereintritt in `begin()` | `std::atomic_flag` — RAII `BeginLockRelease` stellt sicher, dass das Flag auf allen Exit-Pfaden zurückgesetzt wird |
| `_isRunning` | Wird von `end()` geschrieben, von der RX-Task-Schleife gelesen — Ein-Bit-Boolean; das Lesen ist auf allen ESP32-Zielen atomar |
| `_state` | Wird nur vom RX-Task geschrieben; von anderen Tasks nur zur Statusanzeige gelesen (der Wert ist 8 Bit, und Lesevorgänge sind für Anzegezwecke beobachtungsseitig unkritisch) |

> **Design mit einem einzigen Aufrufer:** `handle()`, `readSocket()` und `sendToSocket()` werden ausschließlich vom RX-Task aufgerufen. Dadurch entfällt die Notwendigkeit eines Schreib-Mutexes für den TX-Drain-Pfad, und es ist garantiert, dass GCode-Bytes aus zwei Nachrichten auf der Leitung niemals ineinander gemischt werden.

---

## Verwandte Dokumentation

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Lebenszyklus des Verbindungsstatus über alle Transporte hinweg, `server_status`-Werte
- [`gcode_host.md`](gcode_host.md) — Architektur des GCode-Host-Dienstes und Startsequenz
- [`serial_client.md`](serial_client.md) — Serieller Transport (Ping-/Inaktivitätsmuster hier gespiegelt)
- [`socket_server.md`](socket_server.md) — Gegenstück des serverseitigen TCP-Transports (gegenseitig ausschließend zu diesem Modul)
- [`websocket_client.md`](websocket_client.md) — WebSocket-Transport (Alternative zum Socket-Client; ebenfalls gegenseitig ausschließend)
- [`network.md`](network.md) — Netzwerk-Orchestrierer und Verwaltung des Funkmodus
- [`wifi.md`](wifi.md) — WiFi STA/AP-Lebenszyklus
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Funktionskompatibilität und WiFi/CNC-SKU-Modell
