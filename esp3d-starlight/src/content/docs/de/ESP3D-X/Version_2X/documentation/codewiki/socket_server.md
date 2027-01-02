---
title: "Socket-Server-Modul"
---

# Socket-Server-Modul

## Einführung

Das Modul **socket_server** (`main/modules/socket_server/`) implementiert einen passiven TCP-Socket-Server, der eingehende Verbindungen von externen Tools entgegennimmt — typischerweise einem Terminal auf der PC-Seite, einem Host-Skript oder einem Debug-Client — und GCode-Befehle an die CNC-Firmware weiterleitet, während die Firmware-Antworten an jeden verbundenen Client gestreamt werden.

Es ist das **spiegelbildliche Gegenteil** des Moduls [socket_client](socket_client.md): Der Socket-Client wählt über WiFi eine Verbindung zu einem entfernten CNC-Controller, während der Socket-Server *lauscht* und entfernten Clients das Einwählen ermöglicht. Nur einer dieser beiden Transports kann in einem bestimmten Firmware-Build aktiv sein; siehe [Build-Beschränkungen](#buildbeschränkungen).

Der Server stellt eine klassische **TCP-Schnittstelle im telnet-Stil** bereit: Klartextzeilen hinein, Klartextantworten heraus. Er unterstützt bis zu **zwei gleichzeitige Clients**, nicht blockierendes I/O, eine optionale Authentifizierung pro Sitzung und eine begrenzte EAGAIN-Wiederholungsstrategie, die für die überfüllten WiFi-TX-Puffer des ESP32 ausgelegt ist.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "WiFi Stack (lwIP)"
        LS[Listening-Socket<br/>SOCK_STREAM / O_NONBLOCK]
        C0[Client-Socket 0<br/>TCP_NODELAY]
        C1[Client-Socket 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [FreeRTOS-Task]"
        GC[getClient<br/>accept-Schleife]
        RS[readSockets<br/>recv-Schleife]
        HL[handle<br/>RX-/TX-Warteschlangen leeren]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(RX-Warteschlange)]
        TXQ[(TX-Warteschlange)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "Kernplattform"
        CMD[esp3dCommands<br/>Befehlsweiterleitung]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>Port / Ein-Aus]
        AUTH[esp3dAuthenthicationService<br/>Sitzungsverwaltung]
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

## Komponentenstruktur

### `ESP3DSocketInfos` (struct)

Definiert in `esp3d_socket_server.h`. Es existiert eine Instanz **pro Client-Slot** im `_clients[]`-Array.

| Feld | Typ | Beschreibung |
|---|---|---|
| `socket_id` | `int` | lwIP-Socket-Dateideskriptor; `FREE_SOCKET_HANDLE` (-1), wenn der Slot leer ist |
| `source_addr` | `struct sockaddr_storage` | Client-IP-Adresse und Port, erfasst zum Zeitpunkt von `accept()` |
| `session_id` | `char[25]` | Authentifizierungs-Session-Token *(nur vorhanden, wenn `ESP3D_AUTHENTICATION_FEATURE` aktiviert ist)* |

### `ESP3DSocketServer` (class)

Erweitert [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md), das die Dual-Deque-Infrastruktur (RX/TX) für die Nachrichtenwarteschlange bereitstellt.

**Kapazitätskonstanten:**

| Konstante | Wert | Bedeutung |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Maximal gleichzeitig aktive TCP-Clients |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | Erzwungenes Flushen einer unvollständigen Zeile, wenn innerhalb dieses Zeitfensters kein Zeilenumbruch eintrifft |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | Maximale Zeit für Wiederholungsversuche eines blockierten `send()`, bevor aufgegeben wird |

**Wichtige private Member:**

| Member | Typ | Beschreibung |
|---|---|---|
| `_listen_socket` | `int` | Haupt-Server-Socket (non-blocking); -1, wenn geschlossen |
| `_clients[2]` | `ESP3DSocketInfos[]` | Array der Client-Slots |
| `_data` | `char*` | Gemeinsamer Rohempfangspuffer (`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` Bytes) |
| `_buffer` | `char**` | Puffer zur Zeilenzusammenstellung pro Client (2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`) |
| `_port` | `uint32_t` | TCP-Port, der bei `begin()` aus den NVS-Einstellungen gelesen wird |
| `_started` | `bool` | `true`, nachdem `begin()` erfolgreich war und der Task läuft |
| `_isRunning` | `bool` | Steuert die Hauptschleife des RX-Tasks; wird von `end()` auf `false` gesetzt |
| `_xHandle` | `TaskHandle_t` | FreeRTOS-Task-Handle; `NULL`, wenn der Task beendet wurde |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | Mutexe zum Schutz der Warteschlangen (erstellt in `begin()`, zerstört in `end()`) |

---

## Lebenszyklus

```mermaid
stateDiagram-v2
    [*] --> Idle : Konstruktor / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : Task gestartet, Socket gebunden
    Starting --> Idle : Allokierung oder Binden fehlgeschlagen (Rollback)
    Running --> Running : getClient / readSockets / handle  [Schleife alle 10 ms]
    Running --> Stopping : end() aufgerufen
    Stopping --> Idle : Mutexe zerstört, Puffer freigegeben
    Idle --> Starting : begin() erneut
```

### `begin()`

1. Liest `esp3d_socket_on` aus NVS; wenn **OFF**, gibt `true` sofort zurück (`_started` bleibt `false`).
2. Legt die maximale Größe der RX-Warteschlange auf **4096 Bytes** fest.
3. Erstellt `_rx_mutex` und `_tx_mutex` (pthreads).
4. Liest `esp3d_socket_port` aus NVS in `_port`.
5. Weist `_data` (Rohe-Lesepuffer) und `_buffer[0..1]` (Puffer für die Zeilenzusammenstellung) zu. Schlägt eine Allokierung fehl, wird die gesamte Allokierung wieder zurückgenommen.
6. Startet `esp3d_socket_rx_task`, gebunden an `ESP3D_SOCKET_TASK_CORE`.
7. Setzt den Status von `esp3dXValues` auf `"X"` (lauscht, keine Clients).

### `end()`

Behandelt sowohl den normalen externen Aufrufpfad als auch einen Selbstaufruf aus der RX-Task-Schleife heraus (Pfad bei Startfehler):

1. Setzt `_isRunning = false`, um die Task-Schleife zum Beenden zu signalisieren.
2. Schließt alle Client-Sockets (`closeAllClients()`), wodurch eine blockierte EAGAIN-Wiederholungsschleife von `sendToSocket()` sofort freigegeben wird.
3. Leert die RX- und TX-Warteschlangen.
4. Leert alle Authentifizierungssitzungen von `socket_server` (falls die Funktion aktiviert ist).
5. Wartet bis zu **1000 ms**, bis der RX-Task-Handle `NULL` wird; andernfalls wird er erzwungen gelöscht.
6. Zerstört beide Mutexe und setzt ihre Pointer in der Basisklasse auf NULL.
7. Schließt den lauschenden Socket.
8. Gibt `_data` und `_buffer` frei.
9. Setzt den Status auf `"."` (gestoppt).

---

## FreeRTOS-Task

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

Festgelegt auf `ESP3D_SOCKET_TASK_CORE`, Stack `ESP3D_SOCKET_TASK_SIZE`, Priorität `ESP3D_SOCKET_TASK_PRIORITY`.

```mermaid
flowchart TD
    A[esp3d_socket_rx_task Start] --> B[startSocketServer]
    B -->|Fehlschlag| Z[Ende + vTaskDelete]
    B -->|Erfolg| C{isRunning?}
    C -->|ja| D[getClient]
    D --> E[readSockets]
    E --> F[handle]
    F --> G[10 ms warten]
    G --> C
    C -->|nein| Z
```

**`startSocketServer()`** führt Folgendes aus:
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — erstellt den TCP-Socket
- `fcntl(O_NONBLOCK)` — non-blocking, damit `accept()` die Schleife nie anhält
- `bind()` auf `INADDR_ANY : _port`
- `listen()` mit Backlog 1

---

## Ablauf der Client-Verbindung

```mermaid
sequenceDiagram
    participant Remote as Remote-TCP-Client
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN (connect)
    Server->>Server: accept() - neuer Socket-Deskriptor
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: set socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv() - Puffer für die Zeilenzusammenstellung
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: Antwortdaten

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: socket_server_status = "X" setzen (falls letzter Client)
```

### Authentifizierung (optional)

Wenn `ESP3D_AUTHENTICATION_FEATURE` aktiviert ist:

- **Die erste Nachricht** eines neuen Clients **muss** `pwd=<password>` als Parameter enthalten.
- Das Passwort wird von `esp3dAuthenthicationService.getAuthenticatedLevel()` ausgewertet.
- Bei Erfolg: Eine 24-stellige Sitzungs-ID wird erstellt, in `client->session_id` gespeichert und ein Sitzungsdatensatz im Authentifizierungsdienst eingefügt.
- Bei Fehlschlag: `ERROR_MSG` wird zurückgesendet, die Nachricht wird **verworfen** (der Socket bleibt für einen erneuten Versuch offen).
- Folgende Nachrichten verwenden den zwischengespeicherten Sitzungsdatensatz; keine wiederholte Passwortprüfung.
- Sitzungen werden bei `closeSocket()` und bei `end()` geleert.

Wenn `ESP3D_AUTHENTICATION_FEATURE` **deaktiviert** ist, erhält jede Nachricht automatisch `ESP3DAuthenticationLevel::admin`.

Den vollständigen Authentifizierungsablauf finden Sie in [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Datenfluss

### RX-Pfad (Empfang bis Kommando-Dispatch)

```mermaid
flowchart LR
    subgraph "lwIP / WiFi"
        NET[Netzwerk-Bytes]
    end
    subgraph "readSockets()"
        RECV["recv() nach _data"]
        LA["Zeilen zusammenbauen in _buffer[s]"]
        FLUSH["Timeout-Flush (1500 ms)"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[Auth-Prüfung / Sitzungssuche]
        BUILD["ESP3DMessage erstellen<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - RX-Warteschlange]
        EVICT["Alte Nachrichten verwerfen, wenn voll<br/>(zuerst verarbeiten, dann erneut versuchen)"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar ODER Puffer voll| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|Warteschlange voll| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**Zeilenframing:** Zeichen sammeln sich in `_buffer[s]`, bis `'\n'` oder `'\r'` erkannt wird (`isEndChar()`) oder der Puffer voll ist (`ESP3D_SOCKET_RX_BUFFER_SIZE`). Ein Idle-Timeout von 1500 ms löst ebenfalls einen Flush aus, sodass keine unvollständigen Befehle verloren gehen.

### TX-Pfad (zu sendende Antwort)

```mermaid
flowchart LR
    CMD2[esp3dCommands / GCode-Host]
    TXQ2[TX-Warteschlange]
    ROUTE{request_id.id}
    ALL[Broadcast an alle Clients]
    ONE[Unicast an den passenden Socket]
    SEND[sendToSocket]

    CMD2 -->|Msg verarbeiten| TXQ2
    TXQ2 -->|popTx in handle| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**Inneres von `sendToSocket()`:**
- Läuft in einer Schleife, bis alle `len` Bytes geschrieben wurden.
- Bei `EAGAIN`/`EWOULDBLOCK` (WiFi-TX-Puffer voll): wartet pro Wiederholungsversuch `ESP3D_MINIMAL_WAIT` ms, begrenzt durch eine **Deadline von 5000 ms**. Nach Ablauf der Deadline wird der Sendevorgang aufgegeben und `false` zurückgegeben.
- Vor jedem Wiederholungsversuch wird erneut geprüft, ob der Socket-FD noch von einem Client-Slot possession — das verhindert das Schreiben in einen wiederverwendeten File-Descriptor nach einem parallelen `closeAllClients()`.
- Ein `send()`-Rückgabewert von 0 wird als schwerwiegender Stream-Fehler behandelt.

---

## Statuswerte

Der Server meldet seinen Zustand über den Observable `ESP3DValuesIndex::socket_server_status` (siehe [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)):

| Status-Token | Bedeutung |
|---|---|
| `"."` | Server nicht gestartet (deaktiviert oder nach `end()`) |
| `"X"` | Lauscht, keine Clients verbunden |
| `"S"` | Mindestens ein Client verbunden |
| `"F"` | Authentifizierungsfehler beim letzten Verbindungsversuch |

Der [connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) registriert sich für diesen Wert, um den Serverzustand in der UI anzuzeigen.

---

## Einstellungen

Beide Einstellungen werden von `ESP3DSettings` verwaltet und in NVS gespeichert.

| Einstellungsindex | Typ | Beschreibung |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | `ESP3DState::on`, um den Server zu aktivieren; jeder andere Wert überspringt `begin()` |
| `esp3d_socket_port` | `uint32_t` | TCP-Port, an den sich der Server bindet (typischerweise 23 für telnetartigen Zugriff) |

Diese Einstellungen können in der UI über die Einstellungen-Listenansicht bearbeitet werden (`onServerPortClick` / `onServerAddressClick`). Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für den UI-Ablauf.

---

## Buildbeschränkungen

Der Socket-Server wird durch die CMake-Option `SOCKET_SERVER_SERVICE` geschützt und unterliegt den Regeln für den gegenseitigen Ausschluss, die in `cmake/sanity_check.cmake` durchgesetzt werden.

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|nicht erlaubt mit| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|nicht erlaubt mit| SSDP[SSDP_SERVICE]
    SSrv -->|nicht erlaubt mit| WEB[WEBUI_SERVER]
    SSrv -->|nicht erlaubt mit| WSS[WS_SERVER_SERVICE]
    SSrv -->|nicht erlaubt mit| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|nicht kombinierbar mit| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — zwei gleichzeitig laufende WiFi-TCP-Transporte überschreiten den verfügbaren DRAM auf diesem Board.
- **WiFi + Bluetooth** — hardwarebedingte Einschränkung; kein PSRAM auf dem Zielboard.

Für den Standard-Build des PiBot CNC Pendant ist `SOCKET_SERVER_SERVICE` **OFF** (stattdessen sind WebUI + SSDP aktiv). Aktivieren Sie es nur, wenn das Handbediengerät als Telnet-Endpunkt ohne Weboberfläche verwendet wird.

Die vollständige Kompatibilitätsmatrix finden Sie in `docs/features/feature_resource_matrix.md`.

---

## Speicherlayout

Alle Puffer werden in `begin()` im Heap alloziert und in `end()` freigegeben, wobei bei einem Teilausfall vollständig zurückgerollt wird.

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` wird speziell für das Pointer-Array `_buffer` verwendet, damit die Rollback-Schleife in `begin()` sicher `free(_buffer[s])` für nicht initialisierte Slots aufrufen kann (diese sind garantiert `NULL`). Hinweise zu den Speicherbeschränkungen des ESP32 finden Sie in `docs/guides/esp32_memory_constraints.md`.

---

## Nebenläufigkeitsmodell

```mermaid
graph TD
    subgraph "Kern 1 - LVGL-Task"
        UI[UI-Callbacks / Schreiben von Einstellungen]
    end
    subgraph "Kern ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph "Gemeinsame Ressourcen"
        RXQ_S[(RX-Warteschlange - _rx_mutex)]
        TXQ_S[(TX-Warteschlange - _tx_mutex)]
        SESS[Auth-Sitzungsliste - _sessions_mutex]
        VALS[esp3dXValues - interner Mutex]
    end

    UI -->|Einstellungen lesen/schreiben| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[Kontexte für die Befehlsweiterleitung] --> TXQ_S
    CMD_CTX --> SESS
```

- **RX- und TX-Warteschlangen** werden durch eigene pthread-Mutexe geschützt, die der Basisklasse über `setRxMutex()` / `setTxMutex()` gemeldet werden.
- **Die Liste der Authentifizierungssessions** wird durch das interne `_sessions_mutex` von `esp3dAuthenthicationService` geschützt.
- **`esp3dXValues`** hat sein eigenes internes Mutex; `set_value()` kann aus jedem Task sicher aufgerufen werden.
- `_clients[]`, `_data` und `_buffer` werden **nur im RX-Task verwendet**; für sie ist keine externe Synchronisierung nötig.
- `end()` wartet darauf, dass der RX-Task endet (bis zu 1000 ms), **bevor** die Mutexe zerstört und die Puffer freigegeben werden; das verhindert Use-after-Free.

---

## Beziehungen zu anderen Modulen

| Modul | Beziehung |
|---|---|
| [socket_client.md](socket_client.md) | Geschwister-Transport — zur Build-Zeit gegenseitig ausgeschlossen; der Client baut ausgehende Verbindungen auf, der Server nimmt eingehende Verbindungen an |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Die Basisklasse `ESP3DClient` stellt Doppel-Deque-Nachrichtenwarteschlangen und Mutex-Helfer bereit |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Erhält letztlich die weitergeleiteten Befehle aus der RX-Warteschlange des Servers über `esp3dCommands` |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Streaming-Ablauf, der TX-Nachrichten erzeugt, die an bestimmte Socket-fds gerichtet sind |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Sessionserstellung, Suche und Sessionabbau pro verbundenem Client |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` registriert sich für `socket_server_status`; `settings_list_screen` bearbeitet Port-/Aktivierungseinstellungen |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Alternativer WebSocket-basierter Transport; kann im selben Build nicht mit dem Socket-Server koexistieren |
| `docs/features/feature_resource_matrix.md` | Vollständige Kompatibilitätsmatrix für WiFi-/CNC-Transporte und Ressourcen-Ticket-Abrechnung |
| `docs/guides/esp32_memory_constraints.md` | Hinweise zur Heap-Fragmentierung, relevant für die Multi-Puffer-Allokierungsstrategie |

---

## API-Referenz

### Öffentliche Methoden

| Methode | Beschreibung |
|---|---|
| `bool begin()` | Einstellungen lesen, Ressourcen zuweisen, Task starten. Gibt `true` bei Erfolg oder wenn der Server absichtlich deaktiviert ist, zurück. |
| `void end()` | Task-Ende signalisieren, alle Sockets schließen, Mutexe zerstören, Puffer freigeben. Sicher aus jedem Task aufrufbar, einschließlich des RX-Tasks selbst. |
| `void handle()` | Eine RX-Nachricht (an `esp3dCommands`) und eine TX-Nachricht (an die Sockets) abarbeiten. Wird alle 10 ms vom RX-Task aufgerufen. |
| `void process(ESP3DMessage* msg)` | Eine ausgehende Nachricht nach Priorität in die Warteschlange einreihen; ruft `flush()` nach dem Einreihen auf. |
| `void flush()` | Kein Vorgang (beibehalten für API-Kompatibilität mit `ESP3DClient`). |
| `bool startSocketServer()` | TCP-Socket erstellen, binden und lauschen. Einmal vom RX-Task aufgerufen. |
| `bool getClient()` | Eine ausstehende Verbindung annehmen, konfigurieren (non-blocking, TCP_NODELAY), Willkommensnachricht senden. |
| `void readSockets()` | Non-blockierendes `recv` auf allen aktiven Client-Sockets; Zeilen zu Puffern pro Client zusammensetzen. |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | Authentifizierung prüfen und eine vollständige empfangene Zeile in die RX-Warteschlange einreihen. |
| `uint clientsConnected()` | Gibt die Anzahl der derzeit aktiven Client-Slots zurück. |
| `bool isConnected()` | Gibt `true` zurück, wenn mindestens ein Client verbunden ist. |
| `bool isRunning()` | Gibt `true` zurück, solange die Task-Schleife aktiv ist. |
| `bool started()` | Gibt `true` nach einem erfolgreichen `begin()` zurück. |
| `uint32_t port()` | Gibt den derzeit konfigurierten TCP-Port zurück. |
| `ESP3DSocketInfos* getClientInfos(uint index)` | Gibt einen Zeiger auf die Client-Info-Struktur für Slot `index` zurück oder `nullptr`, wenn der Slot leer ist. |
| `void closeAllClients()` | Schließt jeden aktiven Client-Socket (wird von `end()` und bei erzwungenem Abbau aufgerufen). |
| `void resetTaskHandle()` | Setzt `_xHandle = NULL`; wird vom RX-Task unmittelbar vor `vTaskDelete(NULL)` aufgerufen. |

---

## Kompilierzeit-Makros

| Makro | Standard | Wirkung |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Maximale Anzahl gleichzeitiger TCP-Clients |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *(nicht definiert)* | Definieren, um das Willkommensbanner zu unterdrücken, das beim Verbinden eines Clients gesendet wird |
| `ESP3D_AUTHENTICATION_FEATURE` | Build-Zeit | Aktiviert die passwortbasierte Authentifizierung pro Session |
| `KEEPALIVE_IDLE` | `5` | TCP-Keep-Alive-Idle-Sekunden (definiert; `setsockopt`-Aufruf noch nicht angewendet) |
| `KEEPALIVE_INTERVAL` | `5` | TCP-Keep-Alive-Intervall in Sekunden (für zukünftige Verwendung reserviert) |
| `KEEPALIVE_COUNT` | `1` | TCP-Keep-Alive-Wiederholungsanzahl (für zukünftige Verwendung reserviert) |

---

## Änderungen an a14

- **Level wird bei jeder Zeile geprüft** (nicht nur bei der ersten der Session): eine gültige Session setzt ihren Inaktivitäts-Timeout neu zurück (`[ESP510]STREAM=`); eine verlorene Session (Timeout, Logout, falsches Passwort) macht den Client wieder zum Gast, und ein neues `pwd=` öffnet eine neue Session, anstatt dass bis zur Wiederverbindung jede Zeile verworfen wird. Ein Gast darf nur ESP-Befehle senden (jeder prüft sein eigenes Level; so meldet er sich an oder liest `[ESP500]`); andere Zeilen erhalten denselben Ablehnungstext wie ESP3D.
- **Ausgehende Filterung (X7).** Broadcast-Daten (Maschinen-Stream, Logs) gehen nur an authentifizierte Clients, die nicht länger als das Stream-Timeout inaktiv sind; eine Antwort an den Client geht immer durch. Der Filterzustand wird gesetzt, bevor die Zeile verarbeitet wird. `revoke()` bedient `[ESP500]LOGOUT`.
- **Eigene Antworten werden sofort gesendet** (`processRxMsg()` / `sendOwnAnswer()`); Logzeilen aus dem Telnet-Log-Backend nehmen diesen direkten Pfad nie ein, sie bleiben in der Warteschlange und arbeiten non-blockierend.
- **Verwerfen beim Observer.** Wenn der Telnet-Client nicht mithalten kann, werden Kopien verworfen (der Observer verliert, nie das System), mit einer ratenbegrenzten Warnung (eine pro Sekunde mit einem Zähler; der Zeitstempel wird vor dem Loggen aktualisiert, da die Warnung beim Telnet-Log-Backend über `process()` zurückkommt), ohne `esp3d_log_e` und ohne zusätzliche Arbeit für den aufrufenden CNC-Task.
- `socket_server_status` (`S` Client, `X` keiner, `F` Authentifizierung fehlgeschlagen, `.` gestoppt) existiert jetzt in den Wertdefinitionen, sodass seine Aktualisierungen nicht mehr fehlschlagen ([values.md](values.md)).

Siehe [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) und [authentication.md](authentication.md).

---

## Bekannte Einschränkungen und Design-Hinweise

- **`SO_REUSEADDR` auskommentiert** — der Workaround für "address already in use" nach einem schnellen Neustart ist auskommentiert, mit einem Verweis auf das ESP-IDF-Issue `#6394`. Ein schneller `end()` → `begin()`-Zyklus kann je nach TIME_WAIT-Zustand von lwIP ein kurzes Zeitfenster haben, in dem der Port nicht verfügbar ist.
- **TCP keep-alive nicht angewendet** — die `KEEPALIVE_*`-Konstanten sind definiert, aber die entsprechenden `setsockopt(SO_KEEPALIVE, ...)`-Aufrufe fehlen. Nicht mehr reagierende Clients werden erst erkannt, wenn `recv()` oder `send()` fehlschlägt oder 0 zurückgibt.
- **Broadcast-Semantik** — eine TX-Nachricht mit `request_id.id == 0` wird an **alle** verbundenen Clients gesendet. Der GCode-Host setzt den richtigen Socket-fd in `request_id`, damit Antworten unicast gesendet werden; Befehlsbestätigungen von `[ESP...]`-Befehlen können je nach Ursprung als Broadcast gesendet werden.
- **Verwerfen aus der Warteschlange bei vollem RX** — wenn die RX-Warteschlange voll ist, werden die ältesten Nachrichten von `esp3dCommands` sofort verarbeitet statt verworfen; so bleibt die Befehlsreihenfolge bei Gegendruck erhalten, auf Kosten zusätzlicher Latenz im Verarbeitungspfad.
- **Nur IPv4** — der Server bindet nur `AF_INET` / `INADDR_ANY`. IPv6 wird nicht unterstützt.
