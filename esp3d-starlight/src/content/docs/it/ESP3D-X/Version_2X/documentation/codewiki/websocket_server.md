---
title: "Modulo server WebSocket"
---

# Modulo server WebSocket

Il modulo `websocket_server` fornisce alla pulsantiera ESP3D-X due endpoint WebSocket indipendenti ospitati sulla stessa porta HTTP. È un trasporto **lato server**, distinto dal [websocket_client.md](websocket_client.md) in uscita usato per la connettività CNC. Insieme, i due endpoint permettono a una WebUI remota basata sul browser e a strumenti esterni (utilità per PC, gestori di file) di comunicare con la pulsantiera simultaneamente via WiFi.

> **Controllo della build:** i due servizi sono controllati in modo indipendente da flag di compilazione.
> - `ESP3D_WEBUI_SERVER_FEATURE` → abilita `ESP3DWebUiService` (`/ws`)
> - `ESP3D_WS_SERVER_SERVICE_FEATURE` → abilita `ESP3DWsDataService` (`/wsdata`)
>
> Entrambi richiedono che WiFi e il server HTTP (`ESP3DHttpService`) siano in esecuzione. Vedi [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) per i vincoli di compatibilità delle funzionalità.

---

## Panoramica dell'architettura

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

### Riepilogo degli endpoint

| Endpoint | Classe | Sottoprocollo | Modalità dei frame | Trasferimento file |
|----------|--------|---------------|--------------------|--------------------|
| `/ws` | `ESP3DWebUiService` | `webui-v3` | TEXT (comandi, notifiche) · BINARY (stream CNC grezzo) | No |
| `/wsdata` | `ESP3DWsDataService` | `esp3d-v1` | TEXT (comandi ESP, G-code) · BINARY (upload/download V1) | **Sì** |

---

## Gerarchia delle classi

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

Istanza globale: `esp3dWsWebUiService`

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

Istanza globale: `esp3dWsServerDataService`

---

## Strutture dati principali

### `ESP3DWebSocketConfig`

Passata a `ESP3DWsService::begin()` per inizializzare un'istanza di servizio.

```c
struct ESP3DWebSocketConfig {
    httpd_handle_t server_handle;  // shared esp_httpd handle from ESP3DHttpService
    uint           max_clients;    // pool size; each slot allocates a per-client receive buffer
    esp3dSocketType type;          // websocket_server_webui  or  websocket_server_data
};
```

### `ESP3DWebSocketInfos`

Uno slot per client connesso, allocato come array piatto al momento di `begin()`.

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

`authorized` è una copia memorizzata nella cache, aggiornata a ogni riga o frame ricevuto, perché il percorso di invio (`process()`, usato anche dal backend di log WebSocket del task di logging) non deve mai chiamare il servizio di autenticazione: quel servizio scrive nel log mentre tiene bloccato il proprio mutex, quindi la chiamata potrebbe causare un deadlock.

> **Memoria:** ogni slot esegue due allocazioni nell'heap in `begin()` — l'elemento dell'array e il buffer di ricezione. Queste avvengono all'avvio, prima che l'heap si frammenti. L'ESP32 in modalità Bluetooth può avere appena 10 KB liberi; preferisci valori piccoli di `max_clients`. Vedi la guida `docs/guides/esp32_memory_constraints.md` del progetto.

### `ESP3DWsTransferInfo`

Di proprietà di `ESP3DWsDataService`. Traccia il singolo trasferimento file attivo.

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

## Dettagli dei componenti

### Servizio base — `ESP3DWsService`

**File:** `main/modules/websocket_server/esp3d_ws_service.h/.cpp`

La classe base fornisce tutta l'infrastruttura condivisa da entrambi gli endpoint.

#### Ciclo di vita

`begin()` valida la configurazione, alloca gli slot di `_max_clients` e i relativi buffer di ricezione e segna il servizio come avviato. `end()` innesca la chiusura di ogni client connesso, elimina le sessioni di autenticazione relative al tipo di client di questa istanza e libera tutte le allocazioni. `end()` è idempotente: è sicuro chiamarlo su un servizio già arrestato.

#### Schema di mutua esclusione (a14)

`_clients[]` è usato da tre task: il task httpd (`onOpen()` / `onMessage()` / `onClose()`), il task dei servizi di rete (`handle()` → `purgeZombieClients()`, `closeClients()`) e il task di dispatch dei comandi (`process()` → `BroadcastTxt()`, `pushMsgTxt()` dagli handler HTTP). È protetto da `_clients_mutex`, un mutex pthread semplice e non ricorsivo:

- ogni lettura o modifica di uno slot avviene sotto il mutex;
- le chiamate di rete (`httpd_ws_send_frame_async`, `httpd_sess_trigger_close`, `httpd_ws_get_fd_info`, `getpeername`) non vengono mai effettuate mentre lo si tiene: lo stato dello slot (fd) viene copiato sotto il lock, l'invio o la chiusura avviene senza lock, poi il lock viene preso di nuovo per rivalidare o rilasciare;
- i broadcast prendono il fd di ogni slot sotto il lock e inviano fuori da esso; `onClose()` verifica `socket_id == fd` sotto il lock prima di liberare uno slot, così un fd riciclato non può mai liberare la sessione sbagliata;
- nessuna callback chiamata sotto il mutex rientra nella classe.

Usa `getClientSocketId(index)` quando serve solo il fd: un `ESP3DWebSocketInfos*` grezzo ottenuto da `getClientInfos()` non è sicuro una volta rilasciato il lock. Il servizio di autenticazione viene sempre chiamato senza questo lock (ha il proprio).

#### Pool di client

Un array piatto di `ESP3DWebSocketInfos` con socket id inizializzati a `-1` (libero). `addClient()` occupa il primo slot libero e registra l'indirizzo IP del peer tramite `getpeername()`. `onClose()` riporta lo slot alla condizione di libero. Quando `getFreeClientIndex()` non trova uno slot libero, la nuova connessione viene rifiutata immediatamente tramite `httpd_sess_trigger_close()`.

#### Pulizia dei client zombie

`purgeZombieClients()` chiama `httpd_ws_get_fd_info()` per ogni slot occupato. Qualsiasi fd non più contrassegnato come `HTTPD_WS_CLIENT_WEBSOCKET` viene rimosso tramite `onClose()`. Chiamato periodicamente da `handle()` e in modo opportunistico prima di ogni invio unicast o broadcast, evitando che fd obsoleti si accumulino nel pool.

#### Handler HTTP

`http_handler()` è l'unica callback URI registrata con `esp_httpd`. Logica di dispatch:

- `HTTP_GET` con un header `Upgrade: websocket` valido → `onOpen()`
- `HTTP_GET` senza quell'header → `400 Bad Request` (rifiuta l'accesso HTTP semplice all'URI WS)
- Qualsiasi altro metodo (l'evento IDF DATA per le connessioni stabilite) → `onMessage()`

#### Ricezione dei frame

`onMessage()` individua il tipo di frame in sospeso chiamando `httpd_ws_recv_frame()` con lunghezza 0, riprovando nell'ordine: TEXT, BINARY, PING, PONG, CLOSE. Su IDF 5.4, `ESP_ERR_INVALID_STATE` viene restituito quando il tipo sondato non corrisponde: il loop prova ogni tipo finché uno non riesce. Un `content_len` vuoto viene rifiutato con `ESP_FAIL` per evitare il loop di callback intenso osservato su IDF 5.4. I frame più grandi di `ESP3D_WS_RECV_FRAME_BUF_SIZE` passano a un'allocazione sull'heap, con un log OOM se l'allocazione fallisce.

#### Accumulo dei frame di testo

`processTextFrame()` copia i byte nel buffer per client uno alla volta, sotto il mutex dei client. Su `\n`, `\r`, o quando il buffer è pieno, invia il contenuto accumulato a `pushMsgToRxQueue()` e azzera la posizione. Questo consente ai comandi di estendersi su più frame WebSocket, purché ogni riga sia terminata. `ESP3DWebUiService::onMessage()` ora usa la stessa funzione invece della propria copia del loop.

**Comandi realtime (a14).** La decisione realtime viene presa qui, alla ricezione, e non viene mai ricalcolata dall'host gcode. All'inizio di una riga (buffer vuoto), un byte per cui `esp3d_rx_is_line_start_realtime()` è vero (`?`, `!`, `~`, `0x18` e, sui target CNC, l'intervallo esteso `0x80`–`0xFF` esclusi i byte iniziali UTF-8 `0xC2`–`0xF4`) viene inviato da solo immediatamente con `realtime = true`, senza attendere un carattere di terminazione; all'interno di una riga resta un dato. Un frame di testo è UTF-8, quindi un browser invia un byte realtime `0x80`–`0xA4` come coppia `C2 xx`: quando il buffer contiene solo `0xC2` e `xx` è **l'ultimo byte del suo frame** (`esp3d_rx_is_utf8_realtime_pair()`, nello stesso frame o in quello successivo), il `0xC2` viene scartato e `xx` viene inviato come realtime. Se nel frame lo seguono altri caratteri, la coppia è testo (`¡Hola`, `£5`). Regola condivisa con ESP3D: specifica WebSocket V1, "Realtime commands" ([websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)).

#### Helper di invio

`pushMsgTxt()` e `pushMsgBin()` usano `httpd_ws_send_frame_async()`. Un invio non riuscito registra un avviso ma **non** chiude il socket: i fallimenti di invio transitori sotto carico concorrente di upload HTTP non devono interrompere la connessione WebUI.

#### Broadcast

`BroadcastTxt()` / `BroadcastBin()` scorrono tutti gli slot occupati e chiamano il corrispondente sender unicast. Un parametro fd `ignore` (predefinito `-1`) esclude una connessione, tipicamente usato per impedire che un messaggio venga rimandato al suo mittente.

---

#### `pushMsgToRxQueue()` — Instradamento dei messaggi in ingresso

Questo è il confine tra il trasporto WebSocket e la pipeline dei comandi del firmware.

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

Le risposte tornano in modo asincrono tramite `process()`. Un messaggio indirizzato a un solo fd (`msg->request_id.id`, la risposta al proprio comando) viene sempre inviato a quello fd. Un broadcast (`request_id.id == 0`) viene inviato, con autenticazione, solo ai socket che sono `authorized` e che hanno ricevuto qualcosa entro il timeout dello stream (`getStreamSessionTimeout()`, `[ESP510]STREAM=`, 0 = nessuna scadenza); senza autenticazione si usa `BroadcastTxt()`. Il filtro acquisisce solo il lock degli slot, mai il servizio di autenticazione.

`handle()` chiama `checkSessions()` una volta al secondo: un socket il cui record è stato rimosso (espulso, cancellato altrove) perde `authorized`. `revoke(fd)` (chiamato da `[ESP500]LOGOUT`) lo elimina immediatamente.

Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) per il modello completo.

---

### WebUI Service — `ESP3DWebUiService`

**File:** `main/modules/websocket_server/esp3d_webui_service.h`
**Guard:** `ESP3D_WEBUI_SERVER_FEATURE`

Estende la classe base per l'endpoint rivolto al browser.

| Metodo | Scopo |
|--------|---------|
| `onOpen()` | Con autenticazione, richiede prima una sessione HTTP valida e non guest dal cookie `ESPSESSIONID` (`/ws` trasporta lo stream machine); altrimenti l'upgrade viene rifiutato. Il controllo avviene **prima** che il client precedente venga sostituito, quindi un guest non può mai espellere una pagina autenticata. Poi registra il client, memorizza la sessione del cookie con `setHttpSession()` e invia i frame di sincronizzazione `currentID` e `activeID` così che i browser possano coordinare quale scheda detiene la sessione attiva. |
| `onMessage()` | Accetta comandi TEXT dal browser (delegati a `processTextFrame()`); inoltra i frame BINARY in ingresso come byte grezzi dello stream CNC senza alcuna modifica. Un `PING` controlla la sessione con cui il socket è stato **aperto** (non l'id indicato nel PING); se non esiste più il socket viene chiuso, altrimenti il PING conta come attività e la risposta indica il tempo restante. |
| `process(msg)` | Riceve le risposte dalla pipeline del firmware; esegue il broadcast quando `msg->request_id.id == 0`, altrimenti invia in unicast al fd specifico. Con autenticazione la sessione viene controllata per ogni destinatario (`hasValidSession()`) nel momento in cui i dati escono, quindi non c'è alcuna finestra tra un logout o una scadenza e la fine dello stream. |
| `pushText(msg)` | TEXT a ogni client `/ws`, con lo stesso controllo della sessione per destinatario (`BroadcastTxt()` senza autenticazione). Usato da `pushNotification()` e dal percorso di errore dell'upload HTTP (`pushError()`). |
| `pushNotification(msg)` | Avvolge `msg` in un frame TEXT `NOTIFICATION:<msg>` e lo invia con `pushText()`. Chiamato dall'handler del comando `[ESP600]`. |
| `handle()` | `handle()` della classe base, poi (autenticazione) una volta al secondo chiude ogni socket la cui sessione HTTP non esiste più: logout WebUI, timeout di `[ESP510]HTTP=` raggiunto. `hasValidSession()` è in sola lettura: né i dati in uscita né questo controllo mantengono viva una sessione. |

Per il vocabolario completo dei frame di testo `/ws` (`currentID`, `activeID`, `PING`/`PONG`, `NOTIFICATION`, `ERROR`, `SENSOR`) vedi `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §1.

---

### Data Service — `ESP3DWsDataService`

**File:** `main/modules/websocket_server/esp3d_ws_data_service.h`
**Guard:** `ESP3D_WS_SERVER_SERVICE_FEATURE`

Estende la classe base per aggiungere l'**ESP3D Binary Protocol V1** per il caricamento e lo scaricamento dei file. I frame TEXT su questo socket continuano a trasportare comandi ESP e G-code tramite il percorso `processTextFrame()` ereditato: entrambi i tipi di frame sono multiplexati sulla stessa connessione.

#### Costanti principali

| Costante | Valore | Descrizione |
|----------|-------|-------------|
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Numero massimo di byte di payload dati per frame binario |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Lunghezza massima del percorso del file nei frame di trasferimento |
| `WS_BINARY_PROTOCOL_V1` | 1 | Byte di revisione del protocollo restituito nella risposta RS idle |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI registrato |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Sottoprocollo WebSocket negoziato su questo endpoint |

#### Intestazione del frame binario

Tutti i frame binari V1 condividono un'intestazione fissa di 4 byte:

```
Offset  Size  Content
  0      2    Opcode — 2 ASCII bytes (e.g. 'S','R')
  2      2    Payload length — little-endian uint16
  4      N    Payload (N bytes, value from the length field)
```

#### Opcode del protocollo binario

| Opcode | Direzione | Significato |
|--------|-----------|---------|
| `SR` | client → ESP | Richiesta di stato |
| `RS` | ESP → client | Risposta di stato |
| `SU` | client → ESP | Avvio upload (percorso + nome file + dimensione totale) |
| `US` | ESP → client | ACK di avvio upload |
| `UP` | client → ESP | Pacchetto dati di upload (id pacchetto di 4 byte + dati) |
| `PU` | ESP → client | ACK del pacchetto di upload (byte di stato + id pacchetto di 4 byte) |
| `EU` | client → ESP | Fine upload |
| `UE` | ESP → client | ACK di fine upload |
| `SD` | client → ESP | Avvio download (percorso + nome file) |
| `DS` | ESP → client | ACK di avvio download + dimensione del file |
| `DP` | ESP → client | Pacchetto dati di download (id pacchetto di 4 byte + dati) |
| `PD` | client → ESP | ACK del pacchetto di download |
| `ED` | ESP → client | Fine download |
| `DE` | client → ESP | ACK di fine download |
| `NK` | entrambi | NAK / richiesta di ritrasmissione |
| `CM` | client → ESP | Byte di comando — `A` (0x41) = abort |

#### Byte di stato usati nei payload

| Byte | Hex | Usato in | Significato |
|------|-----|---------|---------|
| `O` | 0x4F | US, PU, UE, DS, RS | inattivo / ok |
| `E` | 0x45 | US, PU, UE, DS, RS | errore |
| `B` | 0x42 | US, DS, RS | occupato (un altro trasferimento in corso) |
| `A` | 0x41 | UE, RS | annullato |
| `U` | 0x55 | payload RS | upload in corso |
| `D` | 0x44 | payload RS | download in corso |
| `L` | 0x4C | RS, US, UE, DS, PU | login richiesto (autenticazione abilitata, socket non autenticato), come ESP3D |

#### Frame binari e autenticazione (a14)

Con l'autenticazione, ogni frame binario passa dallo stesso filtro di sessione dei frame TEXT (`socketLevel()`) prima di qualsiasi dispatch, quindi un guest non raggiunge mai un handler. Un frame accettato riavvia il timeout di inattività della sessione, così un upload o un download lungo non scade a metà. Un frame di un guest riceve risposta da `refuseGuestFrame()`, con la stessa mappatura di ESP3D:

| Richiesta | Risposta |
|---|---|
| `SR` | `RS` `L` (nessun byte di versione: un rifiuto, non una verifica di capacità) |
| `SU` / `EU` / `SD` | `US` / `UE` / `DS` `L` |
| `UP` | `PU` `L` + id pacchetto (`0xFFFFFFFF` se mancante) |
| `PD`, `DE`, `NK`, `CM`, sconosciuti | nessuna risposta, ignorato |

Se il guest è il proprietario del trasferimento in corso (ha perso la sessione: logout, password errata, timeout), il trasferimento viene annullato invece di mantenere il file e lo stato di occupato.

#### Macchina a stati del trasferimento

Solo un trasferimento è attivo alla volta. Un secondo client che prova ad avviarne uno mentre un altro è in corso riceve `B` (occupato) nell'ACK.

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

`abortTransfer()` chiude l'handle del file aperto, reimposta `_transfer.state` su `idle` e azzera `_transfer.client_fd`. Viene invocata da:
- `onClose()` — il client si disconnette mentre un trasferimento è in corso
- `handleCommand()` — il client invia `CM A` (comando di interruzione)
- il gate di sessione binario — il proprietario del trasferimento ha perso la sua sessione

Alla fine di un upload, `webUiPsramCache.invalidate(full_path)` elimina una copia non aggiornata dalla cache quando il file viene servito dalla cache PSRAM della WebUI (negli altri casi non fa nulla, vedi [http_service.md](http_service.md)).

Per la sequenza completa frame per frame, i layout del payload RS, l'handshake di rilevamento delle capacità e le istruzioni per il test, vedi `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` §2.

---

## Ciclo di vita della connessione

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

## Integrazione dell'autenticazione

Quando `ESP3D_AUTHENTICATION_FEATURE` è abilitato:

1. **`/ws` (WebUI):** il socket viene accettato solo con una sessione cookie HTTP valida e non guest. Fa riferimento a quella sessione (`http_session_id`) e viene chiuso appena la sessione non è più valida (controllo a ogni invio e una volta al secondo). Il logout dalla WebUI o il raggiungimento di `[ESP510]HTTP=` chiude quindi lo stream.
2. **`/wsdata`:** un client esegue il login con `pwd=<password>` in una riga. `pushMsgToRxQueue()` ottiene il livello con `getAuthenticatedLevel()` e in caso di successo chiama `createRecord()`; l'id della sessione viene memorizzato in `ESP3DWebSocketInfos::session_id`.
3. Il livello viene controllato su **ogni** riga e frame binario (`socketLevel()`), non solo sul primo. Una sessione esaurita (timeout di inattività `[ESP510]STREAM=`, logout, password errata) rende di nuovo guest il socket e un nuovo `pwd=` apre una nuova sessione. Un guest può inviare solo comandi ESP.
4. I dati broadcast vanno solo ai socket autorizzati (flag `authorized`, timeout dello stream); le risposte ai comandi del socket stesso vengono sempre inviate. `[ESP500]LOGOUT` chiama `revoke(fd)`.
5. `onClose()` chiama `clearSession(session_id)` per la sessione di proprietà. `end()` chiama `clearSessions(authClientType())` per eliminare i record residui quando il servizio si arresta, senza toccare le sessioni dell'altro servizio. La sessione HTTP di `/ws` non viene mai cancellata in quel punto (appartiene alle pagine della WebUI).
6. I due servizi registrano le sessioni con valori `ESP3DClientType` distinti — `webui_websocket` per `/ws` e `websocket_server` per `/wsdata` — così i loro record sono indipendenti e non entrano mai in conflitto.

Modello completo: [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md).

---

## Integrazione con il servizio HTTP

`ESP3DWsService` **non** apre un socket TCP proprio. Prende in prestito l'`httpd_handle_t` da `ESP3DHttpService` e vi registra i gestori di URI. `ESP3DHttpService::begin()` costruisce le struct `ESP3DWebSocketConfig` e chiama `begin()` su ciascun servizio WebSocket dopo che il server HTTP è attivo.

```
ESP3DHttpService::begin()
  │
  ├── httpd_register_uri_handler(/ws)     → esp3dWsWebUiService.http_handler
  └── httpd_register_uri_handler(/wsdata) → esp3dWsServerDataService.http_handler
```

Conseguenze pratiche:

- Entrambi gli endpoint WebSocket condividono la stessa porta TCP di HTTP (80 predefinita).
- L'arresto di `ESP3DHttpService` termina in modo implicito tutte le connessioni WebSocket.
- Le connessioni WebSocket consumano i `max_open_sockets` di `esp_httpd`, condivisi con i client HTTP.

---

## Configurazione della build

| Opzione CMake | Define C | Effetto |
|---|---|---|
| `WEBUI_SERVER` ON | `ESP3D_WEBUI_SERVER_FEATURE` | Compila `ESP3DWebUiService`, registra il gestore `/ws` |
| `WS_SERVER_SERVICE` ON | `ESP3D_WS_SERVER_SERVICE_FEATURE` | Compila `ESP3DWsDataService`, registra il gestore `/wsdata` |
| `SOCKET_CLIENT_SERVICE` ON | — | **Vietato** con una qualsiasi delle due opzioni del server WS — `cmake/sanity_check.cmake` restituisce un errore |

> `sanity_check.cmake` rifiuta le build che combinano `WS_SERVER_SERVICE` o `WEBUI_SERVER` con `SOCKET_CLIENT_SERVICE`. I due modelli di trasporto CNC-over-WiFi (client socket TCP vs. server WebSocket) non possono condividere in modo sicuro lo stack lwIP su una scheda senza PSRAM.

---

## Costanti principali

| Simbolo | Predefinito | Descrizione |
|--------|---------|-------------|
| `ESP3D_WS_RX_BUFFER_SIZE` | sdkconfig | Buffer di accumulo del testo per client, allocato una volta per slot in `begin()` |
| `ESP3D_WS_RECV_FRAME_BUF_SIZE` | sdkconfig | Buffer statico dei frame in ricezione; i frame più grandi ricorrono all'allocazione sull'heap |
| `ESP3D_WS_TRANSFER_PACKET_SIZE` | 1024 | Byte di payload per l'upload/download binario, per pacchetto |
| `ESP3D_WS_TRANSFER_PATH_MAX` | 512 | Lunghezza massima del percorso del file nei frame di trasferimento |
| `ESP3D_WS_DATA_URL` | `"/wsdata"` | URI registrato per l'endpoint dei dati |
| `ESP3D_WS_DATA_SUBPROTOCOL` | `"esp3d-v1"` | Sottoprocollo WebSocket negoziato su `/wsdata` |

---

## Documentazione correlata

| Documento | Relazione |
|----------|-------------|
| [websocket_client.md](websocket_client.md) | Client WebSocket in uscita — collega la pulsantiera a un server WebSocket CNC remoto; modulo di trasporto gemello |
| [Network\_&\_Web\_Services.md](Network_and_Web_Services.md) | Panoramica del modulo principale che copre tutti i trasporti di rete e la compatibilità dei feature flag |
| [network.md](network.md) | Orchestratore `ESP3DNetwork` che avvia il servizio HTTP e quindi questi endpoint WS |
| [wifi.md](wifi.md) | Client/AP WiFi — prerequisito per qualsiasi funzionamento del server WebSocket |
| [socket_server.md](socket_server.md) | Server socket TCP grezzo — alternativa a WebSocket per la connettività degli strumenti senza l'overhead di HTTP |
| [esp3d_core.md](esp3d_core.md) | Tipi `ESP3DClient` / `ESP3DMessage` usati in tutto il percorso di routing in ingresso |
| [esp3d_commands.md](esp3d_commands.md) | `esp3dCommands.process()` — il dispatcher dei comandi chiamato da `pushMsgToRxQueue()` |
| `esp3d.io/esp3d-starlight/docs/specs/websockets_protocol_V1.md` | Riferimento **autorevole** del protocollo binario V1 frame per frame, del vocabolario testuale di `/ws`, della sequenza di probe delle capacità e delle istruzioni per il test — da leggere prima di implementare un client |


## Documenti di progetto (repository)

- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
