---
title: "Modulo di autenticazione"
---

# Modulo di autenticazione

Documentazione di riferimento per `main/modules/authentication/`. Copre le strutture dati,
l'API completa di `ESP3DAuthenticationService`, il funzionamento delle sessioni, le impostazioni
NVS e i punti di integrazione. Per il ciclo di vita del servizio, l'orchestrazione da parte di
`ESP3DNetworkServices` e la pulizia difensiva per singolo servizio, vedi
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md).

---

## Flag di funzionalità in fase di compilazione

```cmake
# CMakeLists.txt
option(ESP3D_AUTHENTICATION_FEATURE ...)
```

| `ESP3D_AUTHENTICATION_FEATURE` | Effetto |
|---|---|
| **ON** | L'autenticazione completa basata su sessioni è attiva. Le password e il timeout vengono caricati da NVS. Tutte le API di gestione delle sessioni vengono compilate. |
| **OFF** | Ogni controllo di autenticazione restituisce incondizionatamente `ESP3DAuthenticationLevel::admin`. Nessuna sessione, nessun mutex, nessuna lettura NVS. Nessun overhead a runtime. |

Il flag viene verificato con `#if ESP3D_AUTHENTICATION_FEATURE` in tutto il modulo
e in ogni gestore di comandi (`esp0.cpp`, `esp550.cpp`, `esp555.cpp`,
`esp510.cpp`, …).

---

## Livelli di autenticazione

Definiti in `main/modules/authentication/esp3d_authentication_types.h`:

```cpp
enum class ESP3DAuthenticationLevel : uint8_t {
  guest,            // unauthenticated / unknown
  user,             // logged in as the user account
  admin,            // logged in as the admin account
  not_authenticated,
};
```

L'ordinamento `guest < user < admin` è usato implicitamente dai gestori di comandi:
un comando che richiede `admin` rifiuta qualsiasi livello inferiore.

Quando `ESP3D_AUTHENTICATION_FEATURE` è **OFF**, `getAuthenticatedLevel()`
restituisce sempre `admin` indipendentemente dall'eventuale argomento password, quindi tutti
i comandi sono accessibili senza credenziali.

---

## Strutture dati

### `ESP3DAuthenticationRecord`

Definito in `main/modules/authentication/esp3d_authentication_records.h`.
Attivo solo quando `ESP3D_AUTHENTICATION_FEATURE` è ON.

```cpp
struct ESP3DAuthenticationRecord {
  ESP3DAuthenticationLevel level;   // granted level for this session
  int socket_id;                    // underlying socket fd (-1 = any)
  ESP3DClientType client_type;      // which service owns this session
  char session_id[25];              // 24-char hex string + NUL
  int64_t last_time;                // esp3d_hal::millis() at record creation
};
```

**`client_type`** distingue le sessioni provenienti da transport diversi che condividono
la stessa lista. Valori correnti usati:

| `ESP3DClientType` | Servizio che crea il record |
|---|---|
| `webui` | Gestore del login HTTP (`esp3d_login.cpp`), cookie `ESP3D_SESSIONID` |
| `webui_websocket` | Endpoint WebSocket `/ws` (`esp3dWsWebUiService`) |
| `websocket_server` | Endpoint WebSocket `/wsdata` (`esp3dWsServerDataService`) |
| `socket_server` | Server Telnet / socket raw (`esp3d_socket_server.cpp`) |

**`last_time`** viene impostato a `esp3d_hal::millis()` alla creazione del record e aggiornato
all'attività, quindi entrambi i timeout sono timeout di **inattività**: il servizio HTTP
lo aggiorna a ogni richiesta autenticata (e il `PING` della WebUI su `/ws`), i client stream
a ogni riga o frame ricevuto tramite `touchRecord()`.

**Costo in memoria**: ~50 byte per record (struct di dimensione fissa, nessuna allocazione
heap per campo). Con `MAX_SESSION_RECORDS = 10` la lista delle sessioni consuma al massimo
~500 byte di heap, incluso l'overhead dei nodi di `std::list`: accettabile anche nella
configurazione Bluetooth peggiore (~10 KB di heap libero).

---

## `ESP3DAuthenticationService`

Singleton dichiarato `extern` in `esp3d_authentication.h`:

```cpp
extern ESP3DAuthenticationService esp3dAuthenthicationService;
```

L'istanza è definita in `esp3d_authentication.cpp`. Non creare
istanze aggiuntive: il mutex, la lista delle sessioni e le password sono
locali all'istanza.

### API del ciclo di vita

| Metodo | Cosa fa |
|---|---|
| `begin()` | Legge `_admin_pwd`, `_user_pwd`, `_session_timeout` e `_stream_session_timeout` (a14) da NVS. **Non** tocca `_sessions`. |
| `handle()` | Chiama `purgeExpiredSessions()`. Chiamato a ogni ciclo del loop da `ESP3DNetworkServices::handle()`. |
| `end()` | Azzera le password e chiama `clearAllSessions()`. |

Solo `ESP3DNetworkServices` le chiama: HTTP, WebSocket e server socket
non le chiamano direttamente. Vedi
[authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) per la sequenza
completa di orchestrazione.

### Verifica della password

```cpp
ESP3DAuthenticationLevel getAuthenticatedLevel(const char *pwd = nullptr);
bool isAdmin(const char *pwd);
bool isUser(const char *pwd);
```

`getAuthenticatedLevel()` verifica prima admin, poi user, e restituisce `guest`
se nessuno dei due corrisponde. Sia `isAdmin()` sia `isUser()` restituiscono `false` con un
argomento `nullptr`. Con la funzionalità OFF restituiscono sempre `true` / `admin`.

Le password vengono confrontate con `std::string::operator==`: corrispondenza esatta,
sensibile alle maiuscole/minuscole e binaria rispetto al valore memorizzato in NVS.

### Generazione dell'ID sessione

```cpp
const char *create_session_id(struct sockaddr_storage source_addr,
                               int socketId);
```

Genera una stringa esadecimale di 24 caratteri maiuscoli a partire da **12 byte dell'RNG
hardware** (`esp_fill_random()`, 96 bit casuali). Da a14 non entra nulla di prevedibile:
né `millis()`, né IP o socket (l'ID precedente mescolava 8 byte casuali con 4 byte di
`millis()`). La lunghezza resta 24, come verificato dal parser del cookie, da `clearSession()`
e dall'handshake di `/ws`. `esp_random()` è un vero RNG finché WiFi o BT sono attivi, il che
è sempre il caso in cui può essere creata una sessione di rete.

Il risultato viene scritto in un buffer `static char[25]`: **non è thread-safe e
non è rientrante**. Chiama il codice deve copiare il puntatore restituito prima di qualsiasi
altra chiamata. I parametri `source_addr` e `socketId` sono accettati per compatibilità di API
ma non vengono usati.

### API di gestione delle sessioni

Tutti i metodi sono no-op o restituiscono valori predefiniti sicuri quando
`ESP3D_AUTHENTICATION_FEATURE` è OFF.

#### Creazione

```cpp
bool createRecord(const char *sessionId, int socketId,
                  ESP3DAuthenticationLevel level,
                  ESP3DClientType client_type);
```

Restituisce `false` se `sessionId` è nullo, vuoto o più lungo di 24 caratteri.
Acquisisce `_sessions_mutex`, poi:

1. Chiama `purgeExpiredSessions_nolock()` per ridurre la lista prima dell'inserimento.
2. Se `_sessions.size() >= MAX_SESSION_RECORDS` (10), elimina il record con
   il `last_time` più piccolo tra tutti i tipi di client.
3. Aggiunge il nuovo record in coda a `_sessions`.

#### Lettura

```cpp
ESP3DAuthenticationRecord *getRecord(const char *sessionId);
ESP3DAuthenticationRecord *getRecord(int socketId,
                                     ESP3DClientType client_type);
```

Entrambi restituiscono un puntatore diretto alla lista, oppure `NULL` se non trovato. Il
puntatore è valido solo finché non vengono eseguite in parallelo `clearSession()` o
`clearAllSessions()`. Usalo immediatamente all'interno dello stesso gestore della richiesta.
`getRecord(-1, client_type)` corrisponde a qualsiasi socket quando `socketId == -1`.

#### Aggiornamento

```cpp
bool updateRecord(int socketId, ESP3DClientType client_type,
                  ESP3DAuthenticationLevel newlevel);
```

Aggiorna il campo `level` del primo record corrispondente. Restituisce `false` se non
viene trovato alcun corrispondente.

#### Pulizia — singola sessione

```cpp
bool clearSession(const char *sessionId);
bool clearSession(int socketId, ESP3DClientType client_type);
```

`clearSession(sessionId)` richiede esattamente una stringa di 24 caratteri; altrimenti
restituisce `false`. `clearSession(socketId, client_type)` rimuove **tutti**
i record corrispondenti alla coppia e restituisce `true` se ne è stato rimosso almeno uno.

#### Pulizia — in blocco

```cpp
void clearSessions(ESP3DClientType client_type);
void clearAllSessions();
```

`clearSessions(type)` viene chiamato da ciascun servizio dalla propria `end()` per pulire
il proprio gruppo. `clearAllSessions()` viene chiamato da `ESP3DNetworkServices::end()`.

#### Controlli stream-safe (a14)

```cpp
bool touchRecord(const char *sessionId, ESP3DAuthenticationLevel &level,
                 int64_t *idle_ms = nullptr);
bool isValidSession(const char *sessionId, ESP3DClientType client_type);
uint64_t timeoutFor(ESP3DClientType client_type);
```

- `touchRecord()`: ricerca, controllo di scadenza e aggiornamento **con un unico lock**, quindi nessun puntatore al record esce dal servizio. Restituisce `true` e il livello quando la sessione è valida (il suo timer di inattività riparte; `idle_ms` fornisce il tempo di inattività prima di questo aggiornamento, usato per la risposta al `PING` della WebUI). Un record scaduto non ancora eliminato da `handle()` viene rimosso e viene restituito `false`. Usato dai servizi WebSocket e telnet a ogni riga / frame.
- `isValidSession()`: controllo in sola lettura di una sessione di questo tipo di client; **non** fa ripartire il timer (usato dai controlli periodici di `/ws`: né i dati in uscita né un controllo possono mantenere viva una sessione).
- `timeoutFor()`: il timeout stream per `socket_server` (telnet) e `websocket_server` (`/wsdata`), che non hanno un keepalive come il `PING` della WebUI; il timeout HTTP per gli altri tipi di client.

Vedi [esp3d_x_stream_authentication.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/esp3d_x_stream_authentication.md) per il modello per riga.

#### Conteggio

```cpp
uint8_t activeSessionsCount(ESP3DClientType type);
```

Restituisce il numero di record per il tipo di client indicato. Non distingue
i record scaduti ma non ancora eliminati da quelli attivi.

### Scadenza ed eliminazione delle sessioni

Due politiche indipendenti limitano la lista delle sessioni:

| Politica | Trigger | Regola |
|---|---|---|
| **Scadenza basata sul tempo** | Periodica tramite `handle()` → `purgeExpiredSessions()` | Rimuove ogni record per cui `millis() − last_time ≥ timeoutFor(client_type)`. Un timeout di `0` disabilita la scadenza solo per quel tipo di sessione. |
| **Eliminazione per capacità** | In `createRecord()` quando `size >= 10` | Elimina il record con il `last_time` più piccolo, indipendentemente dal tipo di client. |

Il getter del timeout converte i minuti memorizzati in millisecondi:

```cpp
uint64_t getSessionTimeout()       { return 60 * 1000 * _session_timeout; }        // HTTP / WebUI
uint64_t getStreamSessionTimeout() { return 60 * 1000 * _stream_session_timeout; } // telnet, /wsdata
```

Entrambi vengono impostati con `[ESP510]` (`HTTP=` / `STREAM=`, minuti, 0–255). Da a14 la
pulizia non termina più in anticipo quando il timeout HTTP è 0: ogni record viene confrontato
con il proprio timeout.

### Sicurezza dei thread

`_sessions_mutex` (un `pthread_mutex_t` POSIX) serializza ogni lettura e ogni scrittura
su `_sessions`.

- Acquisisci, opera, rilascia: nessun servizio esterno viene chiamato mentre il mutex è
  detenuto. Le chiamate a `esp3d_log` all'interno del lock sono accettabili.
- `purgeExpiredSessions_nolock()` è la variante senza lock, chiamata solo da
  dentro `createRecord()`, che detiene già il mutex.
- `getRecord()` restituisce un puntatore diretto dopo aver rilasciato il mutex. Si tratta di
  un residuo TOCTOU noto e accettato: chiama il codice usa il puntatore immediatamente
  all'interno dello stesso gestore della richiesta, dove non si prevede alcuna pulizia
  concorrente. I percorsi stream usano invece `touchRecord()` / `isValidSession()` (nessun
  puntatore esce dal servizio).

---

## Impostazioni NVS

Attive solo quando `ESP3D_AUTHENTICATION_FEATURE` è ON.
Definite in `main/core/includes/esp3d_settings_defs.inc`:

| Indice dell'impostazione | Tipo | Predefinito | Descrizione |
|---|---|---|---|
| `esp3d_admin_password` | string | `"admin"` | Password di livello admin |
| `esp3d_user_password` | string | `"user"` | Password di livello utente |
| `esp3d_session_timeout` | uint8 | `0` | Timeout di inattività della sessione HTTP in minuti; `0` = nessuna scadenza |
| `esp3d_stream_session_timeout` (a14) | uint8 | `0` | Timeout di inattività dello stream (telnet, `/wsdata`) in minuti, chiave NVS `auth_stream_to`, INI `[services] Stream_session_timeout`; `0` = nessuna scadenza |

**Comandi ESP che leggono/scrivono queste impostazioni:**

| Comando | Impostazione toccata |
|---|---|
| `ESP550` | Password admin (lettura/scrittura) |
| `ESP555` | Password utente (lettura/scrittura) |
| `ESP510` | Timeout sessione (lettura/scrittura) |
| `ESP400` / `ESP401` | Dump / scrittura delle impostazioni in blocco (include tutte e tre) |

`begin()` deve essere chiamato dopo ogni modifica di password o timeout per ricaricare
i valori in memoria da NVS. Oggi il riavvio completo della rete
(`ESP3DNetworkServices::end()` + `begin()`) è l'unico percorso di codice che
lo attiva.

## Punti di integrazione

### Servizio HTTP (`ESP3DHttpService`)

- Crea le sessioni tramite `createRecord()` al login riuscito; l'ID della sessione viene
  inviato come cookie `ESP3D_SESSIONID`.
- Cerca le sessioni tramite `getRecord(sessionId)` a ogni richiesta autenticata.
- Chiama `clearSession(sessionId)` al logout esplicito.
- Chiama `clearSessions(ESP3DClientType::webui)` dal proprio `end()`.

Le sessioni HTTP si basano sui cookie e sopravvivono al socket TCP sottostante, il che
spiega perché la cancellazione di massa in `ESP3DHttpService::end()` sia necessaria oltre a
qualsiasi chiusura per singolo socket.

### Servizio WebSocket (`ESP3DWsService`)

Due istanze condividono `ESP3DWsService`, distinte da `authClientType()`:
`webui_websocket` per `/ws`, `websocket_server` per `/wsdata`.
`pushMsgToRxQueue()` chiama `createRecord()` e assegna all'`origin` del messaggio risultante
lo stesso `ESP3DClientType`, così che le risposte ai comandi vengano instradate
verso l'endpoint corretto invece che nel pool di broadcast sbagliato. Ciascuna
istanza chiama `clearSessions(authClientType())` dal proprio `end()`.

Vedi [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) §"Client types
sharing the session list" e [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md)
per la descrizione completa dell'instradamento.

### Socket server / Telnet (`ESP3DSocketServer`)

- Crea le sessioni tramite `createRecord()` alla connessione (`ESP3DClientType::socket_server`).
- Cerca le sessioni tramite `getRecord(socketId, socket_server)`.
- Chiama `clearSession(socketId, socket_server)` alla disconnessione.
- Chiama `clearSessions(ESP3DClientType::socket_server)` dal proprio `end()`.

### Interfaccia web delle impostazioni

`onNetworkAuthClick` in
`main/display/cnc/screens/settings_list_screen.cpp` avvia la schermata di inserimento del PIN
per modificare la password dell'amministratore. Dopo il salvataggio, il valore viene scritto in
NVS tramite `ESP550`; un riavvio completo della rete lo applica.

---

## Documentazione correlata

- [authentication_lifecycle.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/authentication_lifecycle.md) — orchestrazione dei
  servizi, sequenza di `begin()`/`end()`, pulizia difensiva per singolo servizio
  e la correzione dell'instradamento per tipo di client.
- [websockets_protocol_V1.md](https://github.com/luc-github/esp3d.io/blob/starlight-astro-porting/esp3d-starlight/docs/specs/websockets_protocol_V1.md) — instradamento degli
  endpoint WebSocket e modo in cui `authClientType()` collega l'autenticazione alla distribuzione dei messaggi.
- [websockets_protocol_V2_0_draft.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/websockets_protocol_V2_0_draft.md) — miglioramenti
  pianificati per l'autenticazione WebSocket (bozza `esp3d-v2`).
- [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) — ciclo di vita più ampio dei
  servizi di rete che guida `ESP3DNetworkServices::begin()`/`end()`.
- [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) — indicazioni su budget
  dell'heap e frammentazione, rilevanti per la dimensione dell'elenco delle sessioni.
