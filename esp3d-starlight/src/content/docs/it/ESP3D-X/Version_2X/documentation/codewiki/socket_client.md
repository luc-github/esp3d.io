---
title: "Modulo Socket Client"
---

# Modulo Socket Client

## Panoramica

Il modulo Socket Client (`main/modules/socket_client/`) implementa il **trasporto TCP WiFi** per il collegamento del controller CNC della pulsantiera. È uno dei quattro trasporti di comunicazione CNC indipendenti — insieme a [Serial](serial_client.md), [BT Serial](bluetooth_serial.md) e [BT BLE](bluetooth_ble.md) — ed è usato esclusivamente quando `SOCKET_CLIENT_SERVICE` è abilitato in fase di build.

Quando è attivo, il modulo stabilisce una connessione TCP grezza persistente (stile Telnet) verso un controller CNC che esegue FluidNC, grbl o grblHAL. Gestisce tutti gli eventi del ciclo di vita della connessione — WiFi non pronto, host non raggiungibile, connessioni half-open, riconnessione graduale — all'interno di un singolo task FreeRTOS auto-riparante, senza che il livello di rete debba riavviarlo a ogni riconnessione.

> **Esclusività in fase di build:** `SOCKET_CLIENT_SERVICE` e i servizi `SOCKET_SERVER_SERVICE` / WebUI / SSDP / WS sono mutualmente esclusivi. Consulta `cmake/sanity_check.cmake` e [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) prima di modificare la politica del trasporto.

---

## Architettura

### Posizione del modulo nel sistema

```mermaid
graph TD
    subgraph Network_Layer["Livello di rete"]
        NET[ESP3DNetwork]
        WIFI[ESP3DWifiClient]
        NETSVC[ESP3DNetworkServices]
    end

    subgraph Socket_Client_Module["Modulo Socket Client (questo modulo)"]
        SC[ESP3DSocketClient]
        RX_TASK[esp3d_socket_client_rx_task]
        SM[Macchina a stati della connessione]
    end

    subgraph Core_Infrastructure["Infrastruttura centrale"]
        CMD[esp3dCommands]
        VALUES[ESP3DValues]
        SETTINGS[ESP3DSettings / NVS]
        CLIENT_BASE[Base di ESP3DClient]
    end

    subgraph CNC_Integration["Integrazione CNC"]
        GCODE_HANDLER[ESP3DGCodeHandlerService]
        GCODE_HOST[ESP3DGCodeHostService]
    end

    subgraph Hardware["Hardware / OS"]
        LWIP[lwIP BSD Sockets]
        FREERTOS[FreeRTOS]
        CNC[CNC Controller\nFluidNC / grbl / grblHAL]
    end

    NETSVC -->|begin dopo un rinvio di 650 ms| SC
    NET -->|controllo della modalità| SC
    WIFI -->|getLocalIp| SC
    SETTINGS -->|host, porta, abilitato| SC
    SC -->|eredita| CLIENT_BASE
    SC -->|genera| RX_TASK
    RX_TASK -->|controlla| SM
    SM -->|connectToServer| LWIP
    LWIP <-->|TCP I/O| CNC
    SM -->|pushMsgToRxQueue| CMD
    CMD -->|process| GCODE_HANDLER
    GCODE_HANDLER -->|sendGcode| GCODE_HOST
    GCODE_HOST -->|process| SC
    SC -->|set_value server_status| VALUES
    VALUES -->|Aggiornamento dell'interfaccia| UI["Interfaccia / schermate"]
```

### Relazioni tra i componenti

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

## Macchina a stati della connessione

Il ciclo di vita della connessione TCP è governato dall'enum `ESP3DSocketClientState`. Le transizioni sono guidate esclusivamente dal loop del task RX.

```mermaid
stateDiagram-v2
    [*] --> disconnected : begin() / task avviato

    disconnected --> connecting : connectToServer() chiamata\n(WiFi STA pronto + IP presente)
    disconnected --> disconnected : WiFi STA non pronto\no IP ancora assente\n(attesa 5 s prima del nuovo tentativo)

    connecting --> connected : Handshake TCP OK\n(select() scrivibile + SO_ERROR == 0)
    connecting --> disconnected : Handshake TCP non riuscito\no timeout (10 s)\no _isRunning = false

    connected --> disconnected : recv() = 0 (chiusura FIN corretta)\no ECONNRESET / ENOTCONN / EPIPE\no timeout di inattività (30 s)\no end() chiamata

    disconnected --> [*] : end() / _isRunning = false
    connected --> [*] : end() / _isRunning = false

    note right of connected
        TCP_NODELAY abilitato
        Comando di inizializzazione inviato ($I\n)
        Ping ogni 10 s quando inattivo
        Chiusura per inattività dopo 30 s
    end note

    note right of disconnected
        Backoff ECONNRESET: 3 s normale,
        10 s dopo 3 reset consecutivi
        connectToServer() protegge da
        chiamate premature a getaddrinfo()
    end note
```

---

## Flusso dei dati

### Percorso RX: controller CNC → pulsantiera

```mermaid
sequenceDiagram
    participant CNC as Controller CNC
    participant lwIP as lwIP / BSD Socket
    participant readSocket as readSocket()
    participant RXQueue as Coda RX
    participant handle as handle()
    participant cmds as esp3dCommands
    participant GH as GCodeHandler
    participant UI as UI / Valori

    loop Ogni ~10 ms (ciclo del task RX)
        readSocket->>lwIP: recv(fd, _data, 1024, 0) non bloccante
        lwIP-->>CNC: (dati dal flusso TCP)
        CNC-->>lwIP: Byte di risposta GCode
        lwIP-->>readSocket: len > 0
        readSocket->>readSocket: Accoda in _buffer\ndividi su \n o \r
        readSocket->>RXQueue: pushMsgToRxQueue(line)
        handle->>RXQueue: popRx()
        RXQueue-->>handle: ESP3DMessage*
        handle->>cmds: process(msg)
        cmds->>GH: interpreta la risposta
        GH->>UI: aggiorna posizioni / stato
    end
```

### Percorso TX: pulsantiera → controller CNC

```mermaid
sequenceDiagram
    participant GH as GCodeHandler / UI
    participant process as process(msg)
    participant TXQueue as Coda TX
    participant handle as handle()
    participant sendToSocket as sendToSocket()
    participant lwIP as lwIP / BSD Socket
    participant CNC as Controllore CNC

    GH->>process: new ESP3DMessage (riga GCode)
    process->>TXQueue: enqueueTxByPriority(msg)\nalta priorità → in testa\nnormale → in coda
    loop Ogni ~10 ms (state == connected)
        handle->>TXQueue: popTx()
        TXQueue-->>handle: ESP3DMessage*
        handle->>sendToSocket: sendToSocket(data, len)
        sendToSocket->>lwIP: send() ciclo di scrittura\n\ngestisce le scritture parziali\nEAGAIN fino a 5 s
        lwIP-->>CNC: byte TCP
        handle->>handle: deleteMsg(msg)
    end
```

---

## Loop di connessione autoriparante

Il task RX (`esp3d_socket_client_rx_task`) non esce mai a meno che non venga chiamata `end()`. Implementa internamente tutta la logica di nuovo tentativo e riconnessione, senza richiedere alcuna orchestrazione esterna.

```mermaid
flowchart TD
    START([Avvio del task]) --> CHECK_RUNNING{_isRunning?}
    CHECK_RUNNING -- No --> EXIT([vTaskDelete self])
    CHECK_RUNNING -- Sì --> CHECK_CONNECTED{isConnected?}

    CHECK_CONNECTED -- No --> CONNECT[connectToServer]
    CONNECT --> CONNECT_OK{Riuscito?}
    CONNECT_OK -- Sì --> HANDLE
    CONNECT_OK -- No --> WAIT["Attendi 5 s\nslice da 10 ms, controlla _isRunning"]
    WAIT --> CHECK_RUNNING

    CHECK_CONNECTED -- Sì --> READ[readSocket\nrecv + assemblaggio riga\nping + controllo inattività]
    READ --> HANDLE[handle\ndrain RX → cmds\ndrain TX → socket]
    HANDLE --> SLEEP[attesa 10 ms]
    SLEEP --> CHECK_RUNNING
```

### Dettagli di connectToServer()

```mermaid
flowchart TD
    A([connectToServer chiamato]) --> B{Modalità WiFi STA\ne IP locale presente?}
    B -- No --> FAIL([return false])
    B -- Sì --> C[closeSocket se aperto]
    C --> D{IPv4 semplice?\ninet_aton}
    D -- Sì --> E[Salta getaddrinfo\nnessun heap, nessun DNS]
    D -- No --> F[getaddrinfo\nrisoluzione del nome host\nlibera il risultato subito]
    E --> G[socket AF_INET SOCK_STREAM]
    F --> G
    G --> H[fcntl O_NONBLOCK]
    H --> I[connect restituisce EINPROGRESS]
    I --> J["ciclo select (finestre da 100 ms)\nfino a 10 s, controlla _isRunning"]
    J --> K{Scrivibile e SO_ERROR == 0?}
    K -- No / timeout --> FAIL2([closeSocket, restituisce false])
    K -- Sì --> L[setsockopt TCP_NODELAY]
    L --> M[state = connected\nazzera i timestamp\nsvuota le code TX / RX]
    M --> N[imposta server_status = T]
    N --> O[sendInitCommand\naccoda il comando init in TX]
    O --> SUCCESS([restituisce true])
```

---

## Keep-Alive e rilevamento dell'inattività

Il modulo mantiene un watchdog a due livelli per rilevare le connessioni TCP morte che lo stack lwIP non riesce a rilevare da solo (ad es. interruzioni di corrente silenziose in cui non viene inviato alcun TCP FIN/RST):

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

| Constante | Valore | Scopo |
|---|---|---|
| `SOCKET_PING_INTERVAL_MS` | 10 000 ms | Invia `?` se non vengono ricevuti dati per questo intervallo |
| `SOCKET_INACTIVITY_TIMEOUT_MS` | 30 000 ms | Chiude la connessione se non ci sono ancora dati dopo i ping |
| `RX_FLUSH_TIMEOUT_MS` | 1 500 ms | Svuota il buffer di riga incompleto (prompt senza `\n`) |
| `SEND_EAGAIN_TIMEOUT_MS` | 5 000 ms | Tempo massimo per ritentare una `send()` bloccata (congestione TX WiFi) |
| `RESET_BACKOFF_THRESHOLD` | 3 | Reset consecutivi prima di attivare un backoff più lungo |
| `RESET_BACKOFF_LONG_MS` | 10 000 ms | Backoff esteso per consentire al server Telnet remoto di chiudere una sessione obsoleta |

---

## Ciclo di vita: begin() / end()

### Flusso di begin()

`begin()` viene chiamato da `ESP3DNetworkServices` dopo un ritardo di 650 ms, una volta che WiFi STA acquisisce un IP. Può essere attivato anche direttamente dal comando `[ESP134] ON`.

```mermaid
flowchart TD
    A([begin chiamato]) --> LOCK{Lock atomico di begin\ngià impostato?}
    LOCK -- Sì --> BUSY([return false])
    LOCK -- No --> END_PREV[end - pulizia di eventuali stati precedenti]
    END_PREV --> CHK_OUTPUT{Client di output configurato\n== socket_client?}
    CHK_OUTPUT -- No --> NOOP([return true, nessuna azione])
    CHK_OUTPUT -- Sì --> CHK_ENABLED{esp3d_socket_client_on == ON?}
    CHK_ENABLED -- No --> SET_Q[imposta server_status = ?\nreturn true]
    CHK_ENABLED -- Sì --> CHK_EXPLICIT{_requires_explicit_connect?}
    CHK_EXPLICIT -- Sì --> SET_Q2[set server_status = ?\nreturn true]
    CHK_EXPLICIT -- No --> READ_HOST[readString esp3d_socket_client_address]
    READ_HOST --> CHK_HOST{host vuoto?}
    CHK_HOST -- Sì --> SET_Q3[set server_status = ?\nreturn true]
    CHK_HOST -- No --> READ_PORT[readUint32 esp3d_socket_client_port]
    READ_PORT --> CHK_PORT{port == 0?}
    CHK_PORT -- Sì --> SET_Q4[set server_status = ?\nreturn true]
    CHK_PORT -- No --> ALLOC_DATA[malloc _data 1025 byte]
    ALLOC_DATA --> ALLOC_BUF[malloc _buffer 1025 byte]
    ALLOC_BUF --> SPAWN[esp3d_task_create_pinned\nesp3d_socket_client_rx\nstack 8192 byte\nCore 0 / priorità 5]
    SPAWN --> OK{pdPASS?}
    OK -- Sì --> SUCCESS([_isRunning = true, return true])
    OK -- No --> CLEANUP([libera i buffer, return false])
```

### Flusso di end()

`end()` è idempotente e può essere chiamato in sicurezza da qualsiasi contesto di task, incluso quello del task RX stesso (percorso di auto-chiamata, ad esempio quando `[ESP134] OFF` arriva tramite il socket TCP).

```mermaid
flowchart TD
    A([Fine chiamata]) --> SELF{Chiamata dal\ntask RX stesso?\nselfCall}

    SELF -- Sì --> SIGNAL[_isRunning = false\n_init_command_sent = false]
    SIGNAL --> SKIP_WAIT[Salta spegnimento e attesa\nnon può attendere il proprio task]
    SKIP_WAIT --> CLEANUP

    SELF -- No --> SIGNAL2[_isRunning = false]
    SIGNAL2 --> SHUTDOWN{Socket aperto e\nstate == connected?}
    SHUTDOWN -- Sì --> SHUT[shutdown SHUT_RDWR\nsblocca la recv bloccante nel task RX]
    SHUTDOWN -- No --> FLUSH
    SHUT --> FLUSH[flush / clearRxQueue / clearTxQueue]
    FLUSH --> WAIT["Attesa fino a 2 s della terminazione del task RX\nslice da 10 ms, _xHandle diventa NULL"]
    WAIT --> EXITED{_xHandle == NULL?}
    EXITED -- Sì --> CLOSE[closeSocket]
    EXITED -- No --> FORCE["log_e: eliminazione forzata\nvTaskDelete(_xHandle)\n_xHandle = NULL\ncloseSocket"]
    CLOSE --> CLEANUP
    FORCE --> CLEANUP

    CLEANUP([free _data\nfree _buffer\nreset porta / host / stato])
```

> **Sicurezza dei mutex:** i mutex sono inizializzati **una sola volta** nel costruttore e distrutti solo nel distruttore. `begin()` e `end()` non devono reinizializzarli o distruggerli — il task RX potrebbe tenere un mutex mentre `end()` viene eseguito da un altro contesto e `pthread_mutex_destroy()` su un mutex detenuto causa un deadlock (Interrupt WDT su CPU1).

---

## Instradamento dei messaggi

I byte ricevuti vengono assemblati in righe, avvolti in `ESP3DMessage` e instradati in base al fatto che il client del socket sia o meno il trasporto di output configurato:

| Condizione | campo `target` | Effetto |
|---|---|---|
| Il client del socket È il client di output | `ESP3DClientType::all_clients` | Diffonde la risposta a tutti i consumatori (terminale seriale, WebUI, ecc.) — replica il comportamento del client seriale |
| Il client del socket NON è il client di output | `ESP3DClientType::stream` | Instrada solo all'host GCode, evitando un inoltro duplicato |

- **Livello di autenticazione:** impostato su `admin` — la LAN WiFi viene trattata come una rete attendibile.
- **`request_id.id`:** impostato sul descrittore del file del socket, così che il router dei comandi possa correlare le risposte.

### Criterio di eliminazione dalla coda RX

Quando la coda RX è piena, il modulo elimina (elabora) i messaggi più vecchi per fare spazio, invece di scartare silenziosamente i dati in ingresso:

```mermaid
flowchart LR
    A[pushMsgToRxQueue] --> B{addRxData riuscita?}
    B -- Sì --> OK([Fatto])
    B -- No - queue full --> C[Calcola i byte necessari]
    C --> D{getRxMsgsCount > 0\ne liberati < necessari?}
    D -- Sì --> E[popRx messaggio più vecchio]
    E --> F[esp3dCommands.process\nmessaggio espulso]
    F --> D
    D -- No --> G{Nuovo tentativo di addRxData}
    G -- Sì --> OK
    G -- No --> FAIL([deleteMsg, errore nel log])
```

---

## Configurazione

### Impostazioni NVS

| Indice dell'impostazione | Tipo | Descrizione |
|---|---|---|
| `esp3d_socket_client_on` | `uint8_t` | Flag di abilitazione: `1` = ON, `0` = OFF |
| `esp3d_socket_client_address` | `string` (max 63 caratteri) | Indirizzo IP o nome host del controller CNC di destinazione |
| `esp3d_socket_client_port` | `uint32_t` | Porta TCP di destinazione (tipicamente 23 per Telnet / FluidNC) |

Le impostazioni vengono lette da NVS tramite `ESP3DSettings` a ogni chiamata di `begin()`. Possono essere modificate a runtime dalla schermata delle impostazioni (`settings_list_screen`) o con i comandi `[ESP134]` e hanno effetto alla chiamata successiva di `connect()`.

### Costanti di build (`tasks_def.h`)

| Costante | Valore tipico | Descrizione |
|---|---|---|
| `ESP3D_SOCKET_CLIENT_TASK_SIZE` | 8192 byte | Stack del task RX — maggiore rispetto al socket server (4096) perché `getaddrinfo()`/DNS richiede ~3–4 KB di profondità dello stack lwIP |
| `ESP3D_SOCKET_TASK_PRIORITY` | 5 | Priorità del task FreeRTOS (condivisa con il socket server) |
| `ESP3D_SOCKET_TASK_CORE` | 0 (Core 0) | Vincolato al Core 0; LVGL/UI esegue sul Core 1 |
| `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` | 2048 byte | Limiti in byte delle code TX e RX |
| `ESP3D_NETSERVICE_SOCKET_CLIENT_DEFER_MS` | 650 ms | Ritardo prima che venga chiamata `begin()` dopo che WiFi STA ha acquisito un IP |

### Flag di funzionalità di build

```cmake
# CMakeLists.txt
option(SOCKET_CLIENT_SERVICE "Enable TCP socket client (WiFi CNC)" OFF)
```

Quando è `ON`, `cmake/sanity_check.cmake` vieta che `SSDP_SERVICE`, `WEBUI_SERVER`, `WS_SERVER_SERVICE` e `WS_CLIENT_SERVICE` siano attivi simultaneamente. Vedi [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità.

---

## Riferimento API

### Interfaccia pubblica (`ESP3DSocketClient`)

| Metodo | Descrizione |
|---|---|
| `begin()` | Legge le impostazioni, alloca i buffer, crea il task RX. Chiamato da `ESP3DNetworkServices` o `[ESP134] ON`. Restituisce `true` in caso di successo oppure un no-op configurato. Un flag atomico impedisce reentrate concorrenti. |
| `end()` | Chiude la connessione, ferma il task RX, libera tutti i buffer. Idempotente. Sicuro da qualsiasi contesto di task, incluso il task RX stesso. |
| `handle()` | Svuota un messaggio RX → `esp3dCommands`; svuota un messaggio TX → socket. **Progettazione a singolo chiamante:** deve essere chiamato solo dal loop del task RX. |
| `process(msg)` | Accoda un messaggio in uscita nella coda TX (con gestione delle priorità). Chiamato dal router dei comandi per inoltrare il GCode al controller CNC. |
| `flush()` | No-op (compatibilità API con `ESP3DClient`). La TX viene svuotata in `handle()`. |
| `connect()` | Azzera `_requires_explicit_connect` e chiama `begin()`. Attivato da `[ESP134] ON`. |
| `disconnect()` | Chiama `end()` e imposta `server_status = '?'`. Attivato da `[ESP134] OFF`. |
| `stopAutoConnect()` | Ferma qualsiasi connessione attiva e imposta `_requires_explicit_connect = true`. Chiamato da `wifi_scan_screen` quando SSID/password cambiano, per impedire la riconnessione automatica alla rete sbagliata. |
| `connectToServer()` | Risolve l'host (percorso IPv4 veloce tramite `inet_aton`, ripiego su `getaddrinfo`), crea un socket non bloccante, attende l'handshake TCP con slice di select da 100 ms. Interno — chiamato dal loop del task RX. |
| `readSocket()` | `recv()` → assemblaggio della riga → `pushMsgToRxQueue`. Gestisce anche il ping keep-alive e il timeout di inattività. Interno. |
| `sendInitCommand()` | Accoda una sola volta per connessione TCP il comando di init dell'handler GCode (ad es. `$I\n`) per attivare l'identificazione del firmware. Interno. |
| `isConnected()` | `true` quando `_state == ESP3DSocketClientState::connected`. |
| `isRunning()` | `true` finché il loop del task RX deve continuare a funzionare. |
| `canSendData()` | `true` quando è avviato, connesso e il fd del socket è valido. |
| `started()` | `true` tra un `begin()` riuscito e il successivo `end()`. |
| `resetTaskHandle()` | Chiamato dal task RX immediatamente prima di `vTaskDelete(NULL)` per impostare `_xHandle` a null. |

### Singleton globale

```cpp
extern ESP3DSocketClient esp3dSocketClient;
```

Definito in `esp3d_socket_client.cpp`. Referenziato da:
- `ESP3DNetworkServices` — chiama `begin()` / `end()` durante i cambi di rete
- handler del comando `[ESP134]` — per `connect()` / `disconnect()` / `stopAutoConnect()`
- `wifi_scan_screen` — chiama `stopAutoConnect()` al cambio di SSID/password
- `settings_list_screen` — legge `host()` / `port()` per la visualizzazione

---

## server_status Observable

Il client socket scrive in `ESP3DValuesIndex::server_status` per guidare l'indicatore di connessione nell'interfaccia web:

| Valore | Impostato da | Significato |
|---|---|---|
| `"T"` | `connectToServer()` | **Tentativo** — collegamento TCP attivo, in attesa dell'identificazione del firmware (risposta `$I`) |
| `"C"` | handler GCode | **Connesso** — firmware identificato, completamente operativo |
| `"?"` | `begin()` / `end()` / percorsi di errore | **Sconosciuto / disconnesso** — nessuna connessione attiva, oppure in attesa della configurazione |

Vedi [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) per il ciclo di vita completo dello stato in tutti i livelli di trasporto.

---

## Modifiche in a14

- **Risposte proprie inviate subito.** I messaggi ricevuti passano da `processRxMsg()` e `process()` chiama prima `sendOwnAnswer()`: una risposta lunga a un comando ricevuto su questo link (`[ESP400]`, `[ESP0]`, `[ESP740]`…) viene scritta subito invece di far traboccare la coda TX. La scrittura sul trasporto è stata estratta in `writeTxMsg()`, condivisa con lo svuotamento TX di `handle()`.
- **Ammissione con memoria scarsa e righe perse.** Ogni riga ricevuta passa prima da `rxAdmit()` (una riga rifiutata viene scartata volutamente); i fallimenti di allocazione chiamano `esp3d_rx_line_lost()`, e una riga non inviata al CNC chiama `esp3d_tx_line_lost()` (il suo `ok` non arriverà mai, S21). Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".
- **Ping realtime semplice.** Il keepalive `?` viene inviato come un singolo byte senza `\n`: con un newline il controller elimina il `?` e risponde alla riga vuota rimasta con un `ok` / `error:1` che l'host gcode ha preso per la risposta al proprio comando in sospeso (S20, desincronizzazione del flusso).
- Un errore di scrittura non imposta più direttamente `_isRunning = false`: `readSocket()` rileva la connessione interrotta alla successiva `recv()`.
- I log di debug mostrano una copia stampabile dei byte inviati al CNC (byte non stampabili come `\xNN`) e la loro origine.
- `server_status` / `connection_status` dei livelli di rete seguono `ESP3DNetwork::radioIsCncLink()` ([network.md](network.md)); la schermata di stato della connessione può ripiegare sulla scansione dei server quando il server salvato non è raggiungibile entro 20 s ([connection_status_screen.md](connection_status_screen.md)).

---

## Integrazione con altri moduli

```mermaid
graph LR
    subgraph Uses["Il modulo dipende da"]
        NETSVC[ESP3DNetworkServices\nbegin / end ciclo di vita]
        WIFI[ESP3DWifiClient\ncontrollo getLocalIp]
        NET[ESP3DNetwork\ncontrollo getMode]
        SETTINGS[ESP3DSettings\nletture NVS]
        CMDS[esp3dCommands\ninstradamento messaggi]
        GH[GCodeHandlerService\ncomando init]
        VALUES[ESP3DValues\nserver_status]
        HAL[esp3d_hal\nmillis / wait]
    end

    SC[ESP3DSocketClient]

    subgraph Drives["Il modulo gestisce"]
        GCODE_HOST[GCodeHostService\nattività stream]
        UI_SCREENS[Schermate dell'interfaccia\nconnection_status\nsettings_list]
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

| Modulo | Interazione |
|---|---|
| [`ESP3DNetworkServices`](Network_and_Web_Services.md) | Chiama `begin()` dopo l'acquisizione dell'IP WiFi (con defer di 650 ms); chiama `end()` alla chiusura della rete |
| [`ESP3DWifiClient`](wifi.md) | `getLocalIp()` viene controllato in `connectToServer()` per evitare una `getaddrinfo()` prematura prima che lwIP sia pronto |
| [`ESP3DNetwork`](network.md) | `getMode()` viene controllato per confermare che la modalità STA WiFi sia attiva prima di tentare la connessione TCP |
| [`ESP3DSettings`](settings.md) | Letture NVS dell'indirizzo host, della porta e del flag di abilitazione durante `begin()` |
| [`esp3dCommands`](esp3d_commands.md) | Riceve le risposte CNC analizzate tramite `process()`; `getOutputClient()` determina l'ambito di diffusione dei messaggi |
| [`GCodeHandlerService`](gcode_host.md) | Fornisce `getInitCommand()` per l'handshake successivo alla connessione; `resetStartupCommandsSent()` riavvia la sequenza di avvio alla riconnessione |
| [`GCodeHostService`](gcode_host.md) | Invia le righe GCode al client socket tramite `process()`; il flusso è controllato dalla macchina a stati dello streaming GCode |
| [`ESP3DValues`](values.md) | `set_value(server_status, ...)` gestisce l'indicatore di connessione dell'interfaccia |
| [`connection_status_screen`](connection_status_screen.md) | Si sottoscrive a `server_status` per mostrare lo stato del trasporto nell'interfaccia |
| [`settings_list_screen`](settings_settings_list_screen.md) | Legge host/porta dalle impostazioni e chiama `stopAutoConnect()` quando vengono modificati |

---

## Considerazioni sulla memoria

Questo modulo segue le regole sulla memoria ESP32 dell'intero progetto (vedi [`esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)):

- **Buffer dinamici:** due chiamate `malloc()` in `begin()`, ciascuna di 1025 byte: `_data` (destinazione grezza di `recv()`) e `_buffer` (accumulatore per l'assemblaggio delle righe). Entrambi vengono verificati in caso di fallimento, con registrazione nel log dell'heap libero e del blocco libero più grande.
- **Limiti in byte delle code:** le code TX e RX sono limitate a `ESP3D_SOCKET_CLIENT_QUEUE_MAX_BYTES` (2048 byte) per contenere la riserva di heap nel caso peggiore.
- **Dimensione dello stack:** 8192 byte, contro 4096 del server socket. Lo spazio aggiuntivo è necessario perché `getaddrinfo()` / la risoluzione DNS utilizza ~3–4 KB di profondità dello stack interno di lwIP.
- **Percorso rapido per gli IP semplici:** `inet_aton()` viene tentato prima di `getaddrinfo()`. Per gli indirizzi IP diretti (la destinazione Telnet CNC più comune) questo evita completamente ogni allocazione su heap e ogni andata e ritorno DNS.
- **Risultato di `getaddrinfo()`:** viene liberato immediatamente dopo la copia dell'indirizzo risolto: nessun riferimento all'heap esce dal percorso di connessione.
- **Nessuna allocazione nel percorso critico:** `readSocket()` riutilizza `_data` e `_buffer` allocati staticamente in ogni iterazione di recv.

## Concorrenza e sicurezza dei thread

| Risorsa | Meccanismo di protezione |
|---|---|
| `_tx_queue` | `_tx_mutex` (mutex pthread non ricorsivo, inizializzato nel costruttore, distrutto nel distruttore) |
| `_rx_queue` | `_rx_mutex` (stesso pattern) |
| fd di `_socket` | Invalidato a `FREE_SOCKET_HANDLE` **prima** di `close()`. `sendToSocket()` convalida di nuovo il fd a ogni iterazione del ciclo per rilevare la chiusura simultanea da parte di `end()` o della chiusura del WiFi |
| Reentry di `begin()` | `std::atomic_flag` — il RAII `BeginLockRelease` garantisce che il flag venga azzerato su tutti i percorsi di uscita |
| `_isRunning` | Scritto da `end()`, letto dal ciclo del task RX — booleano a bit singolo; la lettura è atomica su tutti i target ESP32 |
| `_state` | Scritto solo dal task RX; letto dalle altre task solo per la visualizzazione dello stato (il valore è a 8 bit e le letture sono osservativamente sicure per scopi di visualizzazione) |

> **Progettazione a singolo chiamante:** `handle()`, `readSocket()` e `sendToSocket()` vengono chiamati esclusivamente dal task RX. Questo elimina la necessità di un mutex di scrittura sul percorso di svuotamento TX e garantisce che i byte GCode di due messaggi non possano mai interlacciarsi sulla linea.

---

## Documentazione correlata

- [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — Ciclo di vita dello stato della connessione in tutti i trasporti, valori di `server_status`
- [`gcode_host.md`](gcode_host.md) — Architettura del servizio host GCode e sequenza di avvio
- [`serial_client.md`](serial_client.md) — Trasporto seriale (pattern ping/inattività replicato qui)
- [`socket_server.md`](socket_server.md) — Trasporto TCP equivalente lato server (mutuamente esclusivo con questo modulo)
- [`websocket_client.md`](websocket_client.md) — Trasporto WebSocket (alternativa al socket client; anch'esso mutuamente esclusivo)
- [`network.md`](network.md) — Orchestratore di rete e gestione della modalità radio
- [`wifi.md`](wifi.md) — Ciclo di vita WiFi STA/AP
- [`feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) — Compatibilità delle funzionalità e modello SKU WiFi/CNC
