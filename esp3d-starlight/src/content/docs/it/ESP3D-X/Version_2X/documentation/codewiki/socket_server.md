---
title: "Modulo Socket Server"
---

# Modulo Socket Server

## Introduzione

Il modulo **socket_server** (`main/modules/socket_server/`) implementa un server di socket TCP passivo che accetta connessioni in ingresso da strumenti esterni — tipicamente un terminale sul PC, uno script host o un client di debug — e inoltra i comandi GCode al firmware CNC, trasmettendo in streaming le risposte del firmware a ogni client connesso.

È l'**esatto contrario** del modulo [socket_client](socket_client.md): il socket client chiama un controller CNC remoto tramite WiFi, mentre il socket server *restava in ascolto* e permette ai client remoti di chiamarlo. Solo uno tra questi due trasporti può essere attivo in una data build del firmware; vedi [Vincoli di build](#vincoli-di-build).

Il server espone una classica **interfaccia TCP in stile telnet**: righe di testo semplice in ingresso, risposte di testo semplice in uscita. Supporta fino a **due client simultanei**, I/O non bloccante, autenticazione facoltativa per sessione e una politica di ritentativi EAGAIN limitata, progettata per i buffer TX WiFi congestionati dell'ESP32.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "WiFi Stack (lwIP)"
        LS[Socket in ascolto<br/>SOCK_STREAM / O_NONBLOCK]
        C0[Socket client 0<br/>TCP_NODELAY]
        C1[Socket client 1<br/>TCP_NODELAY]
    end

    subgraph "esp3d_socket_rx_task  [Task FreeRTOS]"
        GC[getClient<br/>ciclo accept]
        RS[readSockets<br/>ciclo recv]
        HL[handle<br/>svuota le code RX / TX]
    end

    subgraph "ESP3DSocketServer : ESP3DClient"
        RXQ[(Coda RX)]
        TXQ[(Coda TX)]
        CI["_clients[2]<br/>ESP3DSocketInfos"]
    end

    subgraph "Piattaforma core"
        CMD[esp3dCommands<br/>smistamento dei comandi]
        VAL[esp3dXValues<br/>socket_server_status]
        SET[esp3dXsettings<br/>porta / acceso-spegnimento]
        AUTH[esp3dAuthenthicationService<br/>gestione delle sessioni]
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

## Struttura dei componenti

### `ESP3DSocketInfos` (struct)

Definita in `esp3d_socket_server.h`. Esiste **per slot client** un'istanza nell'array `_clients[]`.

| Campo | Tipo | Descrizione |
|---|---|---|
| `socket_id` | `int` | Descrittore di file del socket lwIP; `FREE_SOCKET_HANDLE` (-1) quando lo slot è vuoto |
| `source_addr` | `struct sockaddr_storage` | Indirizzo IP e porta del client catturati al momento di `accept()` |
| `session_id` | `char[25]` | Token di sessione di autenticazione *(presente solo quando `ESP3D_AUTHENTICATION_FEATURE` è abilitato)* |

### `ESP3DSocketServer` (class)

Estende [`ESP3DClient`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) che fornisce l'infrastruttura di accodamento dei messaggi a doppia deque (RX/TX).

**Costanti di capacità:**

| Costante | Valore | Significato |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Numero massimo di client TCP simultanei |
| `RX_FLUSH_TIME_OUT` | `1500 ms` | Forza lo svuotamento di una riga parziale se non arriva un newline entro questa finestra |
| `SEND_EAGAIN_TIMEOUT_MS` | `5000 ms` | Tempo massimo per ritentare una `send()` bloccata prima di rinunciare |

**Member private principali:**

| Membro | Tipo | Descrizione |
|---|---|---|
| `_listen_socket` | `int` | Socket principale del server (non bloccante); -1 quando è chiuso |
| `_clients[2]` | `ESP3DSocketInfos[]` | Array degli slot client |
| `_data` | `char*` | Buffer di ricezione grezzo condiviso (`ESP3D_SOCKET_RX_BUFFER_SIZE + 1` byte) |
| `_buffer` | `char**` | Buffer di assemblaggio delle righe per client (2 x `ESP3D_SOCKET_RX_BUFFER_SIZE + 1`) |
| `_port` | `uint32_t` | Porta TCP letta dalle impostazioni NVS in `begin()` |
| `_started` | `bool` | Vero dopo che `begin()` ha successo e il task è in esecuzione |
| `_isRunning` | `bool` | Controlla il ciclo principale del task RX; impostato a `false` da `end()` |
| `_xHandle` | `TaskHandle_t` | Handle del task FreeRTOS; `NULL` quando il task è terminato |
| `_tx_mutex` / `_rx_mutex` | `pthread_mutex_t` | Mutex di protezione delle code (creati in `begin()`, distrutti in `end()`) |

---

## Ciclo di vita

```mermaid
stateDiagram-v2
    [*] --> Idle : costruttore / end()
    Idle --> Starting : begin()
    Starting --> Disabled : esp3d_socket_on == OFF
    Starting --> Running : task avviato, socket associata
    Starting --> Idle : errore di allocazione o di bind (rollback)
    Running --> Running : getClient / readSockets / handle  [ciclo ogni 10 ms]
    Running --> Stopping : end() chiamato
    Stopping --> Idle : mutex distrutti, buffer liberati
    Idle --> Starting : begin() di nuovo
```

### `begin()`

1. Legge `esp3d_socket_on` da NVS; se **OFF**, restituisce `true` immediatamente (`_started` resta `false`).
2. Imposta la dimensione massima della coda RX a **4096 byte**.
3. Crea `_rx_mutex` e `_tx_mutex` (pthreads).
4. Legge `esp3d_socket_port` da NVS in `_port`.
5. Alloca `_data` (buffer di lettura grezza) e `_buffer[0..1]` (buffer di assemblaggio delle righe). In caso di qualsiasi fallimento di allocazione, l'intera allocazione viene annullata.
6. Avvia `esp3d_socket_rx_task` vincolato a `ESP3D_SOCKET_TASK_CORE`.
7. Imposta lo stato di `esp3dXValues` su `"X"` (in ascolto, nessun client).

### `end()`

Gestisce sia il percorso di chiamata esterna normale sia un'autochiamata dall'interno del task RX (percorso di fallimento dell'avvio):

1. Imposta `_isRunning = false` per segnalare al ciclo del task di uscire.
2. Chiude tutti i socket dei client (`closeAllClients()`), il che sblocca immediatamente l'eventuale ciclo di riprova EAGAIN bloccato di `sendToSocket()`.
3. Svuota le code RX e TX.
4. Elimina tutte le sessioni di autenticazione di `socket_server` (se la funzione è abilitata).
5. Attende fino a **1000 ms** che l'handle del task RX diventi `NULL`; se non lo diventa, ne forza l'eliminazione.
6. Distrugge entrambi i mutex e imposta i relativi puntatori a NULL nella classe base.
7. Chiude il socket in ascolto.
8. Libera `_data` e `_buffer`.
9. Imposta lo stato su `"."` (arrestato).

---

## Task FreeRTOS

```c
static void esp3d_socket_rx_task(void *pvParameter)
```

Vincolato a `ESP3D_SOCKET_TASK_CORE`, stack `ESP3D_SOCKET_TASK_SIZE`, priorità `ESP3D_SOCKET_TASK_PRIORITY`.

```mermaid
flowchart TD
    A[Avvio di esp3d_socket_rx_task] --> B[startSocketServer]
    B -->|Errore| Z[Fine + vTaskDelete]
    B -->|Successo| C{isRunning?}
    C -->|Sì| D[getClient]
    D --> E[readSockets]
    E --> F[Gestione]
    F --> G[Attesa 10 ms]
    G --> C
    C -->|No| Z
```

**`startSocketServer()`** esegue:
- `socket(AF_INET, SOCK_STREAM, IPPROTO_IP)` — crea il socket TCP
- `fcntl(O_NONBLOCK)` — non bloccante, così `accept()` non blocca mai il loop
- `bind()` su `INADDR_ANY : _port`
- `listen()` con backlog 1

---

## Flusso di connessione del client

```mermaid
sequenceDiagram
    participant Remote as Client TCP remoto
    participant Server as ESP3DSocketServer
    participant Auth as AuthService
    participant Values as esp3dXValues

    Remote->>Server: TCP SYN (connessione)
    Server->>Server: accept() - nuovo fd del socket
    Server->>Server: fcntl(O_NONBLOCK)
    Server->>Server: setsockopt(TCP_NODELAY)
    Server->>Remote: WELCOME_MSG
    Values-->>Server: set socket_server_status = "S"

    Remote->>Server: "cmd pwd=admin123\n"
    Server->>Server: recv() - buffer di assemblaggio delle righe
    Server->>Auth: getAuthenticatedLevel("admin123")
    Auth-->>Server: ESP3DAuthenticationLevel::admin
    Server->>Auth: create_session_id + createRecord
    Server->>Server: pushMsgToRxQueue
    Server->>Server: handle -> esp3dCommands.process
    Server->>Remote: dati di risposta

    Remote->>Server: TCP FIN
    Server->>Auth: clearSession(session_id)
    Values-->>Server: imposta socket_server_status = "X" (se ultimo client)
```

### Autenticazione (facoltativa)

Quando `ESP3D_AUTHENTICATION_FEATURE` è abilitato:

- **Il primo messaggio** da un nuovo client **deve** includere `pwd=<password>` come parametro.
- La password viene valutata da `esp3dAuthenthicationService.getAuthenticatedLevel()`.
- In caso di successo: viene creato un ID di sessione di 24 caratteri, salvato in `client->session_id`, e un record di sessione viene inserito nel servizio di autenticazione.
- In caso di errore: `ERROR_MSG` viene rispedito, il messaggio viene **scartato** (il socket resta aperto per un nuovo tentativo).
- I messaggi successivi usano il record di sessione memorizzato nella cache; nessun nuovo controllo della password.
- Le sessioni vengono cancellate su `closeSocket()` e su `end()`.

Quando `ESP3D_AUTHENTICATION_FEATURE` è **disabilitato**, ogni messaggio riceve automaticamente `ESP3DAuthenticationLevel::admin`.

Per il ciclo di vita completo dell'autenticazione, vedi [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Flusso dei dati

### Percorso RX (dalla ricezione all'invio del comando)

```mermaid
flowchart LR
    subgraph "lwIP / WiFi"
        NET[Byte di rete]
    end
    subgraph "readSockets()"
        RECV["recv() in _data"]
        LA["Assemblaggio in righe in _buffer[s]"]
        FLUSH["Svuotamento per timeout (1500 ms)"]
    end
    subgraph "pushMsgToRxQueue()"
        AUTH_CHECK[Verifica autenticazione / ricerca sessione]
        BUILD["Costruzione di ESP3DMessage<br/>origin=socket_server<br/>target=stream<br/>request_id=socket_fd"]
        ENQUEUE[addRxData - coda RX]
        EVICT["Scarta i messaggi vecchi se la coda è piena<br/>(processa prima, poi riprova)"]
    end
    subgraph "handle()"
        POP[popRx]
        CMD[esp3dCommands.process]
    end

    NET --> RECV
    RECV --> LA
    LA -->|isEndChar OPPURE buffer pieno| AUTH_CHECK
    FLUSH --> AUTH_CHECK
    AUTH_CHECK --> BUILD
    BUILD --> ENQUEUE
    ENQUEUE -->|coda piena| EVICT
    EVICT --> ENQUEUE
    ENQUEUE --> POP
    POP --> CMD
```

**Framming delle righe:** i caratteri si accumulano in `_buffer[s]` finché non viene rilevato `'\n'` o `'\r'` (`isEndChar()`) oppure il buffer non è pieno (`ESP3D_SOCKET_RX_BUFFER_SIZE`). Anche un timeout di inattività di 1500 ms provoca uno flush, così che i comandi parziali non vadano perduti.

### Percorso TX (invio della risposta)

```mermaid
flowchart LR
    CMD2[esp3dCommands / GCode host]
    TXQ2[Coda TX]
    ROUTE{request_id.id}
    ALL[broadcast a tutti i client]
    ONE[unicast al socket corrispondente]
    SEND[sendToSocket]

    CMD2 -->|elabora msg| TXQ2
    TXQ2 -->|popTx in handle| ROUTE
    ROUTE -->|id == 0| ALL
    ROUTE -->|id == socket_fd| ONE
    ALL --> SEND
    ONE --> SEND
```

**Funzionamento interno di `sendToSocket()`:**
- Esegue un ciclo finché tutti i `len` byte non sono scritti.
- In caso di `EAGAIN`/`EWOULDBLOCK` (buffer TX del WiFi pieni): attende `ESP3D_MINIMAL_WAIT` ms per ogni tentativo, con una **scadenza massima di 5000 ms**. Dopo la scadenza, l'invio viene abbandonato e viene restituito `false`.
- Prima di ogni tentativo, rivalida che il fd del socket appartenga ancora a uno slot client: evita di scrivere su un file descriptor riutilizzato dopo una `closeAllClients()` concorrente.
- Un `send()` che restituisce 0 viene trattato come un errore fatale dello stream.

---

## Valori di stato

Il server riporta il proprio stato tramite l'observable `ESP3DValuesIndex::socket_server_status` (vedi [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md)):

| Token di stato | Significato |
|---|---|
| `"."` | Server non avviato (disabilitato o dopo `end()`) |
| `"X"` | In ascolto, nessun client connesso |
| `"S"` | Almeno un client connesso |
| `"F"` | Autenticazione non riuscita nell'ultimo tentativo di connessione |

[connection_status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) sottoscrive questo valore per mostrare lo stato del server nell'interfaccia.

---

## Impostazioni

Entrambe le impostazioni sono gestite da `ESP3DSettings` e memorizzate in NVS.

| Indice dell'impostazione | Tipo | Descrizione |
|---|---|---|
| `esp3d_socket_on` | `uint8_t` | `ESP3DState::on` per abilitare il server; qualsiasi altro valore salta `begin()` |
| `esp3d_socket_port` | `uint32_t` | Porta TCP a cui il server si mette in ascolto (tipicamente 23 per l'accesso in stile telnet) |

Queste impostazioni sono modificabili dall'interfaccia tramite la schermata dell'elenco delle impostazioni (`onServerPortClick` / `onServerAddressClick`). Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per il flusso nell'interfaccia.

---

## Vincoli di build

Il socket server è protetto dall'opzione CMake `SOCKET_SERVER_SERVICE` ed è soggetto alle regole di mutua esclusione applicate in `cmake/sanity_check.cmake`.

```mermaid
graph LR
    SSrv[SOCKET_SERVER_SERVICE] -->|vietato con| SClt[SOCKET_CLIENT_SERVICE]
    SSrv -->|vietato con| SSDP[SSDP_SERVICE]
    SSrv -->|vietato con| WEB[WEBUI_SERVER]
    SSrv -->|vietato con| WSS[WS_SERVER_SERVICE]
    SSrv -->|vietato con| WSC[WS_CLIENT_SERVICE]
    BT[BT_SERIAL / BT_BLE] -->|esclusivo a vicenda con| WiFi[WiFi / SOCKET_SERVER_SERVICE]
```

- **`SOCKET_SERVER_SERVICE` + `SOCKET_CLIENT_SERVICE`** — due transport TCP WiFi concorrenti superano la DRAM disponibile su questa scheda.
- **WiFi + Bluetooth** — restrizione hardware; nessuna PSRAM sulla scheda di destinazione.

Nella build predefinita della pulsantiera CNC PiBot, `SOCKET_SERVER_SERVICE` è **OFF** (WebUI + SSDP sono attivi al suo posto). Abilitala solo quando si utilizza la pulsantiera come endpoint telnet senza un'interfaccia web.

Consulta `docs/features/feature_resource_matrix.md` per la matrice completa di compatibilità.

---

## Layout della memoria

Tutti i buffer sono allocati nell'heap in `begin()` e liberati in `end()` con rollback completo in caso di qualsiasi fallimento parziale.

```
_data                 ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (shared raw recv buffer)
_buffer               ->  char*[2]                                  (pointer array, calloc)
  _buffer[0]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 0)
  _buffer[1]          ->  char[ESP3D_SOCKET_RX_BUFFER_SIZE + 1]   (line buffer for client 1)
_rx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_tx_mutex             ->  pthread_mutex_t  (stack, initialized in begin())
_clients[0..1]        ->  ESP3DSocketInfos (stack, zeroed in constructor)
```

`calloc` viene usato specificamente per l'array di puntatori `_buffer`, così che il ciclo di rollback in `begin()` possa chiamare in sicurezza `free(_buffer[s])` sugli slot non inizializzati (che sono garantiti essere `NULL`). Per le indicazioni sui vincoli di memoria di ESP32, consulta `docs/guides/esp32_memory_constraints.md`.

---

## Modello di concorrenza

```mermaid
graph TD
    subgraph "Core 1 - task LVGL"
        UI[Callback UI / scritture delle impostazioni]
    end
    subgraph "Core ? - esp3d_socket_rx_task"
        RX_TASK[getClient + readSockets + handle]
    end
    subgraph "Risorse condivise"
        RXQ_S[(Coda RX - _rx_mutex)]
        TXQ_S[(Coda TX - _tx_mutex)]
        SESS[Elenco sessioni di autenticazione - _sessions_mutex]
        VALS[esp3dXValues - mutex interno]
    end

    UI -->|lettura/scrittura impostazioni| NVS[NVS]
    RX_TASK --> RXQ_S
    RX_TASK --> TXQ_S
    RX_TASK --> SESS
    RX_TASK --> VALS
    CMD_CTX[Contesti di smistamento dei comandi] --> TXQ_S
    CMD_CTX --> SESS
```

- **Le code RX e TX** sono protette da mutex pthread dedicati registrati nella classe base tramite `setRxMutex()` / `setTxMutex()`.
- **L'elenco delle sessioni di autenticazione** è protetto dal `_sessions_mutex` interno di `esp3dAuthenthicationService`.
- **`esp3dXValues`** ha il proprio mutex interno; `set_value()` può essere chiamato in sicurezza da qualsiasi task.
- `_clients[]`, `_data` e `_buffer` sono **accessibili solo dal task RX**; per essi non è necessario alcun locking esterno.
- `end()` attende che il task RX termini (fino a 1000 ms) **prima** di distruggere i mutex e liberare i buffer, prevenendo il use-after-free.

---

## Relazioni con altri moduli

| Modulo | Relazione |
|---|---|
| [socket_client.md](socket_client.md) | Trasporto gemello — mutuamente esclusivo in fase di compilazione; il client effettua le connessioni in uscita, il server accetta le connessioni in ingresso |
| [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | La classe base `ESP3DClient` fornisce code di messaggi a doppio deque e helper per i mutex |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Riceve alla fine i comandi instradati dalla coda RX del server tramite `esp3dCommands` |
| [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) | Flusso di streaming che produce messaggi TX diretti a specifici fd di socket |
| [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) | Creazione, ricerca e chiusura delle sessioni per ogni client connesso |
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | `connection_status_screen` si sottoscrive a `socket_server_status`; `settings_list_screen` modifica le impostazioni di porta/abilitazione |
| [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) | Trasporto alternativo basato su WebSocket; non può coesistere con il socket server nella stessa build |
| `docs/features/feature_resource_matrix.md` | Matrice completa di compatibilità dei trasporti WiFi / CNC e rendicontazione dei ticket di risorsa |
| `docs/guides/esp32_memory_constraints.md` | Indicazioni sulla frammentazione dell'heap rilevanti per la strategia di allocazione multi-buffer |

---

## Riferimento API

### Metodi pubblici

| Metodo | Descrizione |
|---|---|
| `bool begin()` | Legge le impostazioni, alloca le risorse, avvia il task. Restituisce `true` in caso di successo o quando il server è disabilitato intenzionalmente. |
| `void end()` | Segnala l'uscita del task, chiude tutti i socket, distrugge i mutex, libera i buffer. Può essere chiamato in sicurezza da qualsiasi task, incluso il task RX stesso. |
| `void handle()` | Elabora un messaggio RX (verso `esp3dCommands`) e un messaggio TX (verso i socket). Chiamato ogni 10 ms dal task RX. |
| `void process(ESP3DMessage* msg)` | Accoda un messaggio in uscita in base alla priorità; chiama `flush()` dopo l'accodamento. |
| `void flush()` | Nessuna operazione (mantenuto per la compatibilità API con `ESP3DClient`). |
| `bool startSocketServer()` | Crea, esegue il bind e mette in ascolto il socket TCP. Chiamato una volta dal task RX. |
| `bool getClient()` | Accetta una connessione in sospeso, la configura (non-blocking, TCP_NODELAY), invia il messaggio di benvenuto. |
| `void readSockets()` | `recv` non-blocking su tutti i socket client attivi; assembla le righe nei buffer per client. |
| `bool pushMsgToRxQueue(uint index, const uint8_t* msg, size_t size)` | Verifica l'autenticazione e accoda una riga ricevuta completa nella coda RX. |
| `uint clientsConnected()` | Restituisce il numero di slot client attualmente attivi. |
| `bool isConnected()` | Restituisce `true` se almeno un client è connesso. |
| `bool isRunning()` | Restituisce `true` finché il loop del task è attivo. |
| `bool started()` | Restituisce `true` dopo un `begin()` riuscito. |
| `uint32_t port()` | Restituisce la porta TCP attualmente configurata. |
| `ESP3DSocketInfos* getClientInfos(uint index)` | Restituisce un puntatore alla struct di informazioni del client per lo slot `index`, oppure `nullptr` se lo slot è vuoto. |
| `void closeAllClients()` | Chiude tutti i socket client attivi (chiamato da `end()` e durante la chiusura forzata). |
| `void resetTaskHandle()` | Imposta `_xHandle = NULL`; chiamato dal task RX immediatamente prima di `vTaskDelete(NULL)`. |

---

## Macro di compilazione

| Macro | Predefinito | Effetto |
|---|---|---|
| `ESP3D_MAX_SOCKET_CLIENTS` | `2` | Numero massimo di client TCP simultanei |
| `DISABLE_TELNET_WELCOME_MESSAGE` | *(non definita)* | Definirla per sopprimere il banner di benvenuto inviato alla connessione del client |
| `ESP3D_AUTHENTICATION_FEATURE` | tempo di compilazione | Abilita l'autenticazione per sessione basata su password |
| `KEEPALIVE_IDLE` | `5` | Secondi di inattività del TCP keep-alive (definita; la chiamata `setsockopt` non è ancora applicata) |
| `KEEPALIVE_INTERVAL` | `5` | Secondi di intervallo del TCP keep-alive (riservata per uso futuro) |
| `KEEPALIVE_COUNT` | `1` | Numero di tentativi del TCP keep-alive (riservato per uso futuro) |

---

## Modifiche a14

- **Livello verificato su ogni riga** (non solo sulla prima della sessione): una sessione valida riavvia il proprio timeout di inattività (`[ESP510]STREAM=`); una sessione esaurita (timeout, logout, password errata) riporta il client a guest, e un nuovo `pwd=` apre una nuova sessione invece di far scartare ogni riga fino alla riconnessione. Un guest può inviare solo comandi ESP (ciascuno verifica il proprio livello; così effettua il login o legge `[ESP500]`); le altre righe ricevono lo stesso testo di rifiuto di ESP3D.
- **Filtraggio in uscita (X7).** I dati broadcast (stream della macchina, log) vanno solo ai client autenticati che non sono inattivi oltre il timeout dello stream; una risposta indirizzata al client passa sempre. Lo stato del filtraggio viene impostato prima che la riga venga elaborata. `revoke()` gestisce `[ESP500]LOGOUT`.
- **Risposte proprie inviate immediatamente** (`processRxMsg()` / `sendOwnAnswer()`); le righe di log dal backend di log telnet non seguono mai quel percorso diretto, restano in coda e non bloccanti.
- **Scarti dell'observer.** Quando il client telnet non riesce a stare al passo, le copie vengono scartate (perde l'observer, mai il sistema), con un avviso a frequenza limitata (uno al secondo con un contatore; il timestamp viene aggiornato prima della registrazione, poiché con il backend di log telnet l'avviso rientra tramite `process()`), senza `esp3d_log_e` e senza lavoro aggiuntivo per il task CNC chiamante.
- `socket_server_status` (`S` client, `X` nessuno, `F` autenticazione non riuscita, `.` fermato) esiste ora nelle definizioni dei valori, quindi i suoi aggiornamenti non falliscono più ([values.md](values.md)).

Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) e [authentication.md](authentication.md).

---

## Limitazioni note e note di progettazione

- **`SO_REUSEADDR` commentato** — il workaround per "address already in use" dopo un riavvio rapido è commentato, con un riferimento alla issue `#6394` di ESP-IDF. Un ciclo rapido `end()` → `begin()` può sperimentare una breve finestra di porta non disponibile a seconda dello stato TIME_WAIT di lwIP.
- **TCP keep-alive non applicato** — le costanti `KEEPALIVE_*` sono definite ma mancano le relative chiamate `setsockopt(SO_KEEPALIVE, ...)`. I client obsoleti vengono rilevati solo quando `recv()` o `send()` fallisce o restituisce 0.
- **Semantica del broadcast** — un messaggio TX con `request_id.id == 0` viene inviato a **tutti** i client connessi. L'host GCode imposta il fd del socket corretto in `request_id` in modo che le risposte siano unicast; le conferme dei comandi `[ESP...]` possono essere inviate in broadcast a seconda dell'origine.
- **Sfratto della coda quando RX è piena** — quando la coda RX è piena, i messaggi più vecchi vengono elaborati con priorità da `esp3dCommands` invece di essere scartati, preservando l'ordine dei comandi in condizioni di backpressure al costo di una latenza aggiuntiva sul percorso di elaborazione.
- **Solo IPv4** — il server esegue il bind solo su `AF_INET` / `INADDR_ANY`. IPv6 non è supportato.
