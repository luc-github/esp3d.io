---
title: "Modulo del servizio HTTP"
---

# Modulo del servizio HTTP

## Introduzione

Il modulo del servizio HTTP (`main/modules/http/`) è il gateway principale di accesso remoto del firmware. Ospita una singola istanza del server `httpd` di ESP-IDF che serve simultaneamente la WebUI integrata, espone un'API comandi/file in stile REST, gestisce i caricamenti di file multipart, esegue l'upgrade delle connessioni a WebSocket e, opzionalmente, implementa il protocollo WebDAV — il tutto su una singola porta TCP tramite HTTP semplice o TLS (HTTPS).

Il modulo **dipende dalla rete**: viene avviato da [`ESP3DNetworkServices`](network.md) solo dopo che lo stack WiFi è pronto e si arresta in modo pulito quando la rete viene meno. È **compilato condizionalmente**: la maggior parte dei sottosistemi (HTTPS, scheda SD, WebDAV, WebSocket, autenticazione, cache PSRAM, fotocamera, SSDP) è protetta da flag di funzionalità in `CMakeLists.txt` che vengono convalidati da `cmake/sanity_check.cmake`.

> ⚠️ **Vincolo SKU** — Il servizio HTTP e `SOCKET_CLIENT_SERVICE` sono mutualmente esclusivi nella build predefinita (TCP CNC-over-WiFi blocca WebUI). Vedi `cmake/sanity_check.cmake` e [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Network_Layer["Livello di rete"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["Servizio HTTP (porta 80 / 443)"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\nsolo PSRAM_FEATURE]
    end

    subgraph URI_Handlers["Handler URI (registrati in begin())"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(flash FS)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 metodi\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["Gestore 404"]
    end

    subgraph Downstream_Services["Servizi a valle"]
        WS_UI[ESP3DWebUiService\nWebUI WebSocket]
        WS_DATA[ESP3DWsDataService\nData WebSocket]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin() quando il WiFi è pronto"| HS
    HS --> CACHE
    HS --> H_ROOT & H_CMD & H_CFG & H_FAV & H_LOGIN
    HS --> H_FILES & H_SD & H_UPD
    HS --> H_WS_UI & H_WS_DATA & H_WEBDAV
    HS --> H_SSDP & H_SNAP & H_404

    H_WS_UI --> WS_UI
    H_WS_DATA --> WS_DATA
    H_FILES & H_SD & H_WEBDAV --> GFS
    H_FILES --> FLASH
    H_SD --> SD
    H_LOGIN & H_CMD & H_FILES & H_SD --> AUTH
    HS -->|"isStreamingActive()"| GCODE
```

---

## Relazioni tra i componenti

```mermaid
classDiagram
    class ESP3DHttpService {
        -bool _started
        -httpd_handle_t _server
        -uint32_t _port
        -bool _webdav_active
        -bool _is_https
        -char* _chunk
        -list~pair~ _sockets_list
        -PostUploadContext _post_files_upload_ctx$
        -PostUploadContext _post_sdfiles_upload_ctx$
        -PostUploadContext _post_updatefw_upload_ctx$
        -PostUploadContext _post_login_ctx$
        +begin() bool
        +handle()
        +end()
        +process(msg)
        +streamFile(path, req) esp_err_t
        +getAuthenticationLevel(req)$ ESP3DAuthenticationLevel
        +isStreamingActive() bool
        +webdavActive(fromSettings) bool
        +sendStringChunk(req, str, autoClose) esp_err_t
        +sendBinaryChunk(req, data, len, autoClose) esp_err_t
        +sendBufferChunked(req, data, len) esp_err_t
        +pushError(errcode, st)
        +push(type, fd)
        +pop(type, fd)
    }

    class PostUploadContext {
        +writeFn fn_ptr
        +nextHandler fn_ptr
        +uint packetReadSize
        +uint packetWriteSize
        +list~pair~ args
    }

    class ESP3DWebUiPsramCache {
        -vector~CacheEntry~ _entries
        -size_t _total_bytes
        +rebuild()
        +tryServe(path, req) bool
        +entryCount() size_t
        +totalBytes() size_t
        -_clear()
        -_loadFile(fsPath)
        -_scanDir(dirPath, prefix, recurse)
    }

    class CacheEntry {
        +string path
        +char* data
        +size_t size
    }

    class StreamFileGlobalFsGuard {
        -const char* path_
        -bool acquired_
        +access() bool
    }

    ESP3DHttpService "1" --> "4" PostUploadContext : possiede (static)
    ESP3DHttpService ..> ESP3DWebUiPsramCache : usa (PSRAM_FEATURE)
    ESP3DHttpService ..> StreamFileGlobalFsGuard : crea in streamFile()
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : contiene
```

---

## Struttura dei file del modulo

```
main/modules/http/
├── esp3d_http_service.h            # Class declaration, enums, PostUploadContext
├── esp3d_http_service.cpp          # Lifecycle + core utilities
├── esp3d_webui_psram_cache.h       # PSRAM cache declaration (PSRAM_FEATURE)
├── esp3d_webui_psram_cache.cpp     # PSRAM cache implementation
└── handlers/
    ├── flash/
    │   ├── esp3d_files.cpp         # GET|POST /files — flash FS browser
    │   └── esp3d_upload_files.cpp  # Multipart upload → flash write
    ├── sd/
    │   ├── esp3d_sdfiles.cpp       # GET|POST /sdfiles — SD card browser
    │   └── esp3d_upload_sdfiles.cpp
    ├── updatefw/
    │   └── esp3d_updatefw.cpp      # POST /updatefw — OTA / partition raw write
    ├── webdav/
    │   ├── esp3d_webdav_propfind.cpp
    │   └── ...                     # One file per WebDAV method
    └── ...                         # command, config, root, login, ws handlers
```

---

## Ciclo di vita

### Avvio (`begin()`)

```mermaid
flowchart TD
    A([begin chiamato da\nESP3DNetworkServices]) --> B{HTTP abilitato\nin NVS?}
    B -- No --> Z([return true - nessuna operazione])
    B -- Sì --> C{PSRAM_FEATURE?\nAlloca _chunk in SPIRAM}
    C --> D[Legge la porta HTTP dalle impostazioni NVS]
    D --> E[Conta gli handler URI\nper feature flag]
    E --> RB{PSRAM_FEATURE?}
    RB -- Sì --> R[webUiPsramCache.rebuild\nprima di httpd_start]
    RB -- No --> F{HTTPS_FEATURE?}
    R --> F
    F -- Sì --> G[_loadCerts da\n/fs/cert/server.crt + .key]
    G --> H{Certificati caricati?}
    H -- Sì --> I[httpd_ssl_start\nHTTPS sulla porta configurata]
    H -- No --> J[httpd_start\nFallback HTTP - consente il caricamento del certificato]
    F -- No --> J
    I & J --> K{Server avviato correttamente?}
    K -- No --> ERR([log errore, libera i certificati, return false])
    K -- Sì --> L[Registra gli handler URI\nper feature flag]
    L --> M{WEBUI_SERVER\nfeature?}
    M -- Sì --> N[esp3dWsWebUiService.begin]
    M -- No --> O{WS_SERVER\nfeature?}
    N --> O
    O -- Sì --> P[esp3dWsServerDataService.begin]
    O -- No --> S([_started = true, return true])
    P --> S
```

La cache della PSRAM viene ricostruita **prima** di `httpd_start()` e della registrazione degli handler: nessuna richiesta può ancora essere servita, quindi `tryServe()` non può scorrere l'elenco delle voci mentre `rebuild()` lo modifica. La ricostruzione richiede solo il filesystem flash; viene eseguita anche se il server poi non riesce ad avviarsi (la cache resta semplicemente pronta per il `begin()` successivo).

### Arresto (`end()`)

1. Arresta `esp3dWsWebUiService` e `esp3dWsServerDataService`.
2. Deregistra tutti gli handler URI.
3. Chiama `httpd_ssl_stop` (HTTPS) o `httpd_stop` (HTTP) e libera i buffer del certificato e della chiave TLS.
4. Elimina tutte le sessioni di autenticazione WebUI attive (`clearSessions(ESP3DClientType::webui)`).
5. Reimposta `_server = nullptr` e `_started = false`.

### Manutenzione periodica (`handle()`)

Chiamato da `ESP3DNetworkServices::handle()` a ogni tick del timer. Delega a `esp3dWsWebUiService.handle()` e `esp3dWsServerDataService.handle()` la pulizia dei client zombie.

---

## Mappa delle route URI

| URI | Metodo/i | Feature Guard | Handler | Autenticazione richiesta |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | sempre | `root_get_handler` | No |
| `/favicon.ico` | GET | sempre | `favicon_ico_handler` | No |
| `/command` | GET | sempre | `command_handler` | Sì |
| `/config` | GET | sempre | `config_handler` | No |
| `/files` | GET | sempre | `files_handler` | Sì |
| `/files` | POST | sempre | `post_multipart_handler` → upload flash | Sì |
| `/login` | POST | sempre | `post_multipart_handler` → `login_handler` | No |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | Sì |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → upload SD | Sì |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → scrittura FW/partizione | Admin |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | No |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | No |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | Sì |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | No |
| `/webdav/?*` | GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS, HEAD, MOVE, COPY, LOCK, UNLOCK, PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | Sì |
| *(catch-all)* | qualunque | sempre | `file_not_found_handler` (404) | No |

> **Comandi realtime di `/command` (a14).** La decisione realtime viene presa alla ricezione, in `command_handler` (`handlers/esp3d_command.cpp`). Il browser codifica il parametro in UTF-8, quindi un byte realtime `0x80`–`0xA4` arriva come `%C2%xx`: quando il comando completo è esattamente quella coppia (`esp3d_rx_is_utf8_realtime_pair()`), il `0xC2` viene rimosso. Un comando di esattamente un byte per cui `esp3d_rx_is_line_start_realtime()` è vero viene inviato come messaggio realtime ad alta priorità, nudo (senza `\n`), bypassando la coda del gcode host. Qualsiasi cosa più lunga è una riga normale. Stessa regola del percorso WebSocket ([websocket_server.md](websocket_server.md), "Accumulazione dei frame di testo").

> WebDAV usa il confronto URI `httpd_uri_match_wildcard`. Quando `ESP3D_WEBDAV_SERVICES_FEATURE` è disabilitato, si usa la modalità a corrispondenza esatta per evitare interferenze con la selezione della route WebSocket in alcune build di IDF.

---

## Flusso di autenticazione

L'autenticazione è completamente opzionale in fase di compilazione (`ESP3D_AUTHENTICATION_FEATURE`). Quando è disabilitata, ogni richiesta viene trattata come `admin`.

Tre livelli sono definiti in `esp3d_authentication_types.h`:
- `guest` — non autenticato
- `user` — protetto da password, privilegi ridotti
- `admin` — accesso completo

### Ordine di risoluzione dei livelli

```mermaid
flowchart TD
    A([getAuthenticationLevel called]) --> B{POST args present?\nSUBMIT + USER + PASSWORD}
    B -- Found and SUBMIT=YES --> C{USER == admin?}
    C -- Yes and password OK --> ADMIN([admin])
    C -- No: user and password OK --> USER([user])
    B -- Missing or SUBMIT not YES --> D{Authorization header?\nBasic auth}
    D -- admin creds match --> ADMIN
    D -- user creds match --> USER
    D -- No match --> E{ESPSESSIONID cookie\npresent?}
    E -- Valid cookie and record found --> F{Session timeout\nconfigured?}
    F -- No timeout --> G[Refresh last_time]
    G --> SESS([return record.level])
    F -- Within timeout --> G
    F -- Expired --> H[Clear session record\nSet-Cookie Max-Age=0]
    H --> GUEST([guest])
    E -- No cookie or no record --> GUEST

    ADMIN --> I{Level != guest:\ncreate/update session}
    USER --> I
    I -- No existing session --> J[create_session_id\ncreateRecord\nSet-Cookie: ESPSESSIONID=...]
    I -- Existing session --> K[Update record.level\nand last_time]
```

Le sessioni sono memorizzate in `ESP3DAuthenticationService` (vedi [authentication.md](authentication.md)). Gli ID di sessione sono stringhe di 24 caratteri derivate dall'IP del client e dall'ID del socket. I cookie usano gli attributi `HttpOnly; SameSite=Strict`.

> ⚠️ **Intestazioni di sicurezza HTTPS** — Quando il servizio viene eseguito su TLS, `Strict-Transport-Security` (`max-age=31536000`) e `Content-Security-Policy: upgrade-insecure-requests` vengono aggiunti a ogni risposta. L'intestazione CSP induce il browser a aggiornare in modo trasparente `ws://` → `wss://` per tutte le sottorichieste emesse dal JS della WebUI, incluse le connessioni WebSocket costruite a partire dall'IP host senza un prefisso di schema.

---

## Pipeline di upload

Tutti gli upload di file (flash, SD, firmware) condividono un unico punto di ingresso `post_multipart_handler`. La destinazione viene selezionata dal `PostUploadContext` memorizzato in `httpd_uri_t::user_ctx`.

```mermaid
flowchart TD
    C([Arriva una richiesta POST]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\nPostUploadContext ptr}
    CTX --> BS[getBoundaryString da\nheader Content-Type]
    BS --> LOOP[Lettura dei chunk multipart\ntramite httpd_req_recv]
    LOOP --> PARSE[Analisi di boundary,\nheader e segmenti del body]
    PARSE --> ARGS[Campi non-file salvati\nnella lista ctx.args]
    PARSE --> WRITE{Segmento file:\nchiamata ctx.writeFn}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA o partizione raw]
    FLASH_W & SD_W & FW_W --> NEXT[chiamata ctx.nextHandler\nad es. files_handler]
    NEXT --> RESP([Risposta JSON al client])
```

### Stati di upload (`ESP3DUploadState`)

| Stato | Significato |
|-------|---------|
| `upload_start` | Primo chunk per questo file — apre/crea la destinazione |
| `file_write` | Chunk intermedio — accoda i dati |
| `upload_end` | Ultimo chunk — chiude/conferma la destinazione |
| `upload_aborted` | Errore di trasporto — scarta e pulisce |

### Codici di errore di upload (`ESP3DUploadError`)

| Codice | Significato |
|------|---------|
| `no_error` | Successo |
| `authentication_failed` | Il controllo di autenticazione ha rifiutato la richiesta |
| `file_create_failed` | Impossibile creare il file di destinazione |
| `write_failed` | Errore di I/O in scrittura |
| `not_enough_space` | Filesystem pieno |
| `start_update_failed` | OTA `esp_ota_begin` non riuscito |
| `mount_sd_failed` | Scheda SD non accessibile |
| `memory_allocation` | `malloc` ha restituito null |
| `access_denied` | Streaming attivo — scritture bloccate |
| `wrong_size` | Dimensione caricata non corrispondente |
| `update_failed` | OTA `esp_ota_end` o convalida non riuscita |

Gli errori vengono inviati come `ERROR:<code>:<message>\n` sul WebSocket della WebUI tramite `pushError()`, che chiama `esp3dWsWebUiService.pushText()`: come per l'output dello stream, la sessione di ciascun destinatario viene verificata prima che riceva il testo (vedi [websocket_server.md](websocket_server.md)).

### Contesti di upload statici

Quattro istanze di `PostUploadContext` sono dichiarate come membri `static` di `ESP3DHttpService`:

| Contesto | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

Il `writeFn = NULL` nel contesto di login significa che non viene scritto alcun dato di file; solo la lista `args` (campi SUBMIT, USER, PASSWORD) viene popolata per essere consumata da `getAuthenticationLevel()`.

---

## Servizio file (`streamFile`)

Utilizzato da `root_get_handler` e `files_handler` per fornire contenuti statici dalla memoria flash.

```mermaid
flowchart TD
    SF([streamFile chiamato]) --> PATH{path arg\nfornito?}
    PATH -- Sì --> DIRECT[Usa il path direttamente]
    PATH -- No --> QS[Decodifica URL query string\nin nome file]
    DIRECT & QS --> PSRAM{PSRAM_FEATURE?\ntryServe dalla cache}
    PSRAM -- Cache hit --> CACHED([Invia da SPIRAM\nreturn ESP_OK])
    PSRAM -- Miss --> GUARD[StreamFileGlobalFsGuard\nglobalFs.accessFS]
    GUARD --> EXISTS{Verifica le varianti compresse}
    EXISTS -- .br esiste e HTTPS --> BR[Apri file .br\nContent-Encoding: br]
    EXISTS -- .gz esiste --> GZ[Apri file .gz\nContent-Encoding: gzip]
    EXISTS -- solo non compresso --> PLAIN[Apri file non compresso]
    BR & GZ & PLAIN --> MIME[Imposta Content-Type\nin base all'estensione del file]
    MIME --> STREAM[Loop fread in pezzi da STREAM_CHUNK_SIZE\nhttpd_resp_send_chunk\n+ taskYIELD tra un chunk e l'altro]
    STREAM --> DONE([Invia chunk null terminale])
    GUARD -->|distuttore| REL[globalFs.releaseFS]
```

`StreamFileGlobalFsGuard` è un wrapper RAII (namespace anonimo) che garantisce che `globalFs.releaseFS()` venga chiamato in ogni percorso di uscita, inclusi i return anticipati durante il loop di invio a chunk.

**Priorità delle varianti compresse:**
1. `.br` (Brotli) — servita solo tramite HTTPS (flag `_is_https`), poiché i browser dichiarano `Accept-Encoding: br` solo nelle connessioni sicure.
2. `.gz` (Gzip) — servita quando disponibile sia tramite HTTP che tramite HTTPS.
3. File semplice — fallback.

> **Schede PSRAM** — `_chunk` viene allocato in SPIRAM tramite `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)`. Nelle schede senza PSRAM è un array statico `.bss`. `STREAM_CHUNK_SIZE` è definito per scheda in `boards/*/components/bsp/tasks_def.h`.

---

## Cache WebUI PSRAM (`ESP3DWebUiPsramCache`)

Attiva solo quando `ESP3D_PSRAM_FEATURE` è definito. Precarica le risorse WebUI prevalentemente in lettura dalla memoria flash in SPIRAM all'avvio del servizio HTTP, così possano essere servite senza toccare il bus flash mentre è in esecuzione uno stream di G-code (vedi [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)).

### Pattern delle risorse memorizzate nella cache

| Tipo di risorsa | Percorsi scansionati | Filtro nome |
|------------|-------------------|-------------|
| Pagina principale | `<mp>/` | `index.html[.gz]` |
| Preferenze | `<mp>/` | `preferences.json[.gz]` |
| Temi | `<mp>/themes/` e `<mp>/` | `theme-*` |
| Estensioni | `<mp>/extensions/` e `<mp>/` | `esp3dext-*/` (sottoalbero completo, non filtrato) |
| Pacchetti di lingua | `<mp>/languages/` e `<mp>/` | `lang-*.json[.gz]` |

Le sottodirectory delle estensioni (`esp3dext-<name>/`) vengono memorizzate interamente nella cache — comprese le cartelle `assets/` nidificate — tramite `_scanDir(..., recurse=true)`.

### Ciclo di vita della cache

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as heap SPIRAM

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear() - heap_caps_free di tutte le voci
    CACHE->>FS: accessFS(mount_point)
    loop Per ogni percorso / pattern candidato
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: Per ogni richiesta GET verso un percorso in cache:
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: Ricerca in _entries (.gz preferito al file semplice)
    alt Cache hit
        CACHE->>HS: httpd_resp_send da SPIRAM
        CACHE-->>HS: return true
    else Cache mancata
        CACHE-->>HS: return false - il chiamante ripiega sulla memoria flash
    end
```

Una cache hit viene inviata in un'unica soluzione con `httpd_resp_send()`, che imposta `Content-Length` in base alla dimensione del buffer. Non usa `sendBufferChunked()`: il chunked framing e un header `Content-Length` nella stessa risposta non sono consentiti (RFC 9112).

### Sicurezza dei thread

La cache è condivisa tra il task httpd e i task che scrivono sul filesystem flash, quindi la sua lista di voci è protetta da un `pthread_mutex_t` (inizializzato nel costruttore, in fase di static-init, prima di `app_main()`):

- `tryServe()` cerca la voce sotto il lock, incrementa il suo contatore `in_use` e copia il puntatore e la dimensione dei dati, poi **rilascia il lock prima dell'invio sulla rete**. Dopo l'invio prende di nuovo il lock, trova la voce dal suo puntatore di dati e decrementa `in_use`.
- `rebuild()`, `_clear()` e `invalidate()` liberano un buffer solo quando `in_use == 0`. Una voce in fase di invio viene solo distaccata (`removed = true`, path azzerato); `tryServe()` libera il buffer quando il suo invio termina. `_purgeDetached()` elimina quindi le voci il cui buffer è stato liberato.
- `entryCount()` / `totalBytes()` leggono senza il lock (solo per la telemetria).

### Mantenere la cache aggiornata

| Innesco | Chiamata |
|---------|------|
| `begin()` | `rebuild()` (prima di `httpd_start()`) |
| Caricamento su flash (`/files` POST, `upload_end`) | `rebuild()` |
| WebDAV PUT, DELETE, MKCOL, MOVE, COPY su flash (successo) | `rebuild()` |
| Fine caricamento file WebSocket (`esp3d_ws_data_service.cpp`) | `invalidate(full_path)` |
| `preferences.json` scritto o creato da `ESP3DJsonSettings` | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` elimina una voce, usando la stessa convenzione di path di `tryServe()` (ad esempio `/fs/preferences.json`). È un no-op sicuro quando il path non è in cache o la cache è vuota (funzionalità disattivata, nessuna PSRAM), e può essere chiamata da qualsiasi task.

---

## Handler dei file su flash (`/files`)

Implementato in `handlers/flash/esp3d_files.cpp`. Risponde a GET (elenco della directory + operazioni sui file) e POST (caricamento di file tramite `post_multipart_handler`).

### GET `/files` — Formato della risposta JSON

Parametri di query: `path` (decodificato dall'URL), `action` (`delete` / `deletedir` / `createdir`), `filename`.

```json
{
  "files": [
    {"name": "index.html.gz", "size": "142 KB", "time": "2024-01-15 10:30:00"},
    {"name": "themes", "size": "-1"}
  ],
  "path": "/",
  "occupation": "42",
  "status": "ok",
  "total": "1.50 MB",
  "used": "630 KB"
}
```

- Le directory usano sempre `"size": "-1"`.
- Il campo `time` è incluso solo quando `ESP3D_TIMESTAMP_FEATURE` è definito.
- **Rimozione del prefisso di mount**: l'handler normalizza percorsi come `/fs/fs/…` (prefisso di mount duplicato in alcune versioni di WebUI) prima di qualsiasi chiamata al filesystem. Tutte le occorrenze ripetute del prefisso del punto di mount della flash vengono rimosse finché non ne resta nessuna.

---

## Handler dei file della scheda SD (`/sdfiles`)

Implementato in `handlers/sd/esp3d_sdfiles.cpp`. Strutturalmente identico all'handler della flash, ma opera sullo singleton `sd` (`ESP3DSD`) invece di `flashFs`. Protetto da `ESP3D_SD_CARD_FEATURE`.

La segnalazione dello spazio usa `uint64_t` invece di `size_t` per gestire schede SD di grandi dimensioni che superano i 4 GB.

---

## Handler WebDAV (`/webdav/?*`)

Implementato in `handlers/webdav/`. Protetto da `ESP3D_WEBDAV_SERVICES_FEATURE`. Opera su `globalFs`, quindi copre sia la flash sia la scheda SD tramite l'astrazione del filesystem globale (vedi [filesystem.md](filesystem.md)).

### Metodi supportati

| Metodo HTTP | Handler | Semantica |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | Scarica un file |
| `PUT` | `webdav_put_handler` | Carica / sovrascrive un file |
| `DELETE` | `webdav_delete_handler` | Elimina un file o una directory vuota |
| `MKCOL` | `webdav_mkcol_handler` | Crea una directory |
| `PROPFIND` | `webdav_propfind_handler` | Elenca le proprietà (`Depth: 0` o `Depth: 1`) |
| `PROPPATCH` | `webdav_proppatch_handler` | Stub di aggiornamento delle proprietà (restituisce 200) |
| `OPTIONS` | `webdav_options_handler` | Comunica i metodi consentiti |
| `HEAD` | `webdav_head_handler` | Metadati del file senza body |
| `MOVE` | `webdav_move_handler` | Rinomina / sposta |
| `COPY` | `webdav_copy_handler` | Copia un file |
| `LOCK` | `webdav_lock_handler` | Blocco consultivo (stub per i client che lo richiedono) |
| `UNLOCK` | `webdav_unlock_handler` | Rilascia un blocco consultivo |

### Rafforzamento del protocollo (a14)

| Handler | Comportamento |
|---------|----------|
| `GET` | Nessun `Content-Length` manuale: il file viene trasmesso in streaming con `httpd_resp_send_chunk()`, quindi il httpd incapsula la risposta come `Transfer-Encoding: chunked`. Avere entrambi gli header insieme non è lecito (RFC 9112) e i client WebDAV rigorosi troncano o rifiutano il file. |
| `HEAD` | Successo: `httpd_resp_send(req, NULL, file_size)`, quindi il httpd emette `Content-Length` con un body vuoto (RFC 9110). Gli errori vengono inviati con un messaggio vuoto, poiché una risposta HEAD non deve contenere un body. |
| `PUT` | `Content-Length` viene analizzato con `strtoull()` e convalidato completamente (non con `atoi()`, che accetta valori non validi e va in overflow oltre `INT_MAX`). Un valore mancante o non valido viene risposto con **411 Length Required** invece di creare silenziosamente un file vuoto. Il body non viene consumato; gli header WebDAV includono `Connection: close`, quindi il socket si chiude dopo la risposta. |
| `COPY` | Rifiutato con **403** quando origine e destinazione sono lo stesso percorso (con `Overwrite: T` la destinazione aperta in `w` troncherebbe l'origine che si sta leggendo). Lo spazio libero viene verificato sul volume di **destinazione**, che può essere l'altro filesystem (flash vs SD). |
| `MOVE` | Rifiutato con **403** quando origine e destinazione sono lo stesso percorso (il passaggio di sovrascrittura eliminerebbe l'origine prima della rinomina). |
| `PROPFIND` | Il percorso della richiesta passa dall'helper condiviso `esp3d_webdav_vfs_path_from_req_uri()`, come gli altri handler: decodifica l'URI e rifiuta i percorsi di traversal (`..`, backslash) restituendo un percorso vuoto, con risposta 400. |

I controlli sullo stesso percorso usano `strcasecmp()`, perché FAT non distingue tra maiuscole e minuscole. Ora `http_send_response()` conosce lo stato 411.

### Gestione del Depth

`Depth: 1` su una directory genera un elemento XML `<D:response>` per ogni figlio diretto, ottenuto tramite `globalFs.readdir()`. La profondità infinita o qualsiasi valore diverso da `0` / `1` viene limitata a `1`. Ogni elemento contiene `getlastmodified`, `creationdate`, `resourcetype`, `getcontentlength` (solo per i file) e `displayname`.

WebDAV può essere attivato e disattivato a runtime senza riavviare il server tramite `webdavActive(fromSettings=true)`, che rilegge la chiave NVS `esp3d_webdav_on`.

### Flusso della risposta PROPFIND

```mermaid
sequenceDiagram
    participant Client as Client WebDAV
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: controllo di webdavActive()
    HS->>HS: controllo di getAuthenticationLevel
    HS->>HS: _clearPayload (scarta il corpo XML del PROPFIND)
    HS->>HS: Analizza l'intestazione Depth, limita infinity → 1
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat (cartella)
    HS->>Client: 207 Multi-Status + intestazione XML
    HS->>Client: elemento di risposta per /themes/ stesso
    HS->>GFS: opendir("/themes/")
    loop Ogni voce della directory
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: elemento di risposta (invio chunked)
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: footer XML + chunk nullo terminale
```

---

## Supporto HTTPS / TLS

Protetto da `ESP3D_HTTPS_FEATURE`. Usa `esp_https_server` sopra mbedTLS.

### Caricamento dei certificati (`_loadCerts`)

```mermaid
flowchart TD
    LC([_loadCerts chiamato]) --> FREE[_freeCerts - rilascia eventuali\nbuffer caricati in precedenza]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- errore --> NHTTP([return false → fallback HTTP])
    ACC -- ok --> ST{stat server.crt\ne server.key}
    ST -- mancante --> REL[releaseFS] --> NHTTP
    ST -- trovato --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(size + 1 per il terminatore nullo)"]
    ALLOC -- errore --> FERR[_freeCerts, releaseFS] --> NHTTP
    ALLOC -- ok --> READ[fread buffer cert\nfread buffer key]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([return true → server HTTPS])
```

- I certificati sono memorizzati nella SPIRAM per l'intera durata dell'istanza del server.
- Il terminatore nullo `+1` è richiesto dal parser PEM di mbedTLS.
- Se all'avvio non viene trovato alcun certificato, il server ripiega su HTTP semplice, così l'utente può caricare un certificato tramite la WebUI senza bisogno di una connessione seriale.
- In caso di `end()` o di errore all'avvio, `_freeCerts()` libera sempre entrambi i buffer per prevenire perdite di memoria nei tentativi successivi di `begin()`.

### Header di risposta HTTPS

| Header | Valore | Scopo |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS — il browser aggiorna automaticamente le future richieste HTTP |
| `Content-Security-Policy` | `upgrade-insecure-requests` | Le sotto-richieste della WebUI (XHR, WebSocket) vengono aggiornate a TLS in modo silenzioso |

---

## Integrazione WebSocket

Il servizio HTTP funge da **livello di trasporto** per le connessioni WebSocket. Possiede l'handle del server `httpd`; i servizi WebSocket (vedi [websocket_server.md](websocket_server.md)) possiedono lo stato del client.

```mermaid
sequenceDiagram
    participant Browser
    participant HS as ESP3DHttpService (httpd)
    participant WS_UI as esp3dWsWebUiService
    participant WS_DATA as esp3dWsServerDataService

    Browser->>HS: GET /ws\nUpgrade: websocket\nSec-WebSocket-Protocol: webui-v3
    HS->>WS_UI: websocket_webui_handler(req)
    WS_UI-->>Browser: 101 Switching Protocols

    Browser->>HS: GET /wsdata Upgrade: websocket
    HS->>WS_DATA: websocket_data_handler(req)
    WS_DATA-->>Browser: 101 Switching Protocols

    Browser->>HS: Chiusura TCP (socketFd N)
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → classificazione del socket
    HS->>WS_UI: onClose(N) se WS o noto al servizio webui
    HS->>WS_DATA: onClose(N) se WS o noto al servizio wsdata
    Note right of HS: Le chiusure HTTP semplici NON vengono inoltrate.\nLa protezione dal riutilizzo dei descrittori di file\nimpedisce falsi positivi nelle chiusure di sessione.
```

La classificazione del tipo di socket (`httpd_ws_get_fd_info` + controllo del registro client di ciascun servizio) impedisce l'inoltro degli eventi `close_fn` HTTP semplici ai servizi WebSocket. Questo è importante perché l'`httpd` riutilizza i descriptor di file: una nuova connessione HTTP può ricevere lo stesso fd di un WebSocket chiuso di recente.

---

## Guard di streaming attivo

`isStreamingActive()` interroga `gcodeHostService.getState()` e restituisce `true` quando un flusso di G-code si trova nello stato `processing`.

**Effetto sugli handler HTTP:**
- Le **scritte su file** in flash e su SD **vengono rifiutate immediatamente** (non vengono messe in coda né rimandate) restituendo `ESP3DUploadError::access_denied`. Questo evita contese tra l'I/O di upload HTTP e il task di streaming del G-code sul bus flash/SD condiviso.
- Le **letture di file** per i contenuti statici della WebUI vengono servite dalla cache PSRAM (quando `ESP3D_PSRAM_FEATURE` è attivo), bypassando completamente il bus flash.

---

## Utilità comuni per le risposte

Tutti gli handler condividono queste helper su `ESP3DHttpService`:

| Metodo | Descrizione |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | Imposta gli header di risposta `User-Agent` e `Host`; aggiunge HSTS + CSP su HTTPS |
| `sendStringChunk(req, str, autoClose)` | Invia una stringa terminata da null come un singolo segmento di risposta chunked |
| `sendBinaryChunk(req, data, len, autoClose)` | Invia un buffer binario grezzo come un singolo segmento chunked |
| `sendBufferChunked(req, data, len)` | Suddivide un buffer grande in chunk da `STREAM_CHUNK_SIZE` con `taskYIELD` tra uno e l'altro |
| `hasArg(req, name)` / `getArg(req, name)` | Legge i campi del form analizzati nell'elenco `PostUploadContext::args` attivo |
| `pushError(errcode, msg)` | Diffonde `ERROR:<code>:<msg>\n` sul WebSocket della WebUI |
| `getBoundaryString(req)` | Estrae il confine MIME dall'header `Content-Type` usando un buffer statico di dimensione fissa |
| `streamFile(path, req)` | Serve un file dalla flash, preferendo la cache PSRAM, poi `.br`, poi `.gz`, poi il file semplice |

---

## Esempio completo di elaborazione di una richiesta

```mermaid
sequenceDiagram
    participant Client as Browser / Strumento
    participant httpd as ESP-IDF httpd
    participant HS as ESP3DHttpService
    participant AUTH as AuthService
    participant FS as flashFs

    Client->>httpd: GET /files?path=/&action=delete&filename=old.gcode
    httpd->>HS: files_handler(req)
    HS->>HS: httpd_resp_set_http_hdr(req)
    HS->>AUTH: getAuthenticationLevel(req)
    AUTH-->>HS: admin
    HS->>HS: Analizza la query string (path, action, filename)
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → totale, usato
    HS->>FS: opendir("/")
    loop Ogni voce della directory
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(frammento JSON)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(chiusura JSON)
    httpd->>httpd: send_chunk(NULL, 0) - termina il trasferimento chunked
    httpd-->>Client: 200 OK + corpo JSON
```

---

## Configurazione della build

### Flag delle funzionalità

| Opzione CMake | Quando è ON |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | Registra `/ws`; avvia `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | Registra `/wsdata`; avvia `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | Registra 12 handler WebDAV; abilita la corrispondenza URI con caratteri jolly |
| `ESP3D_SD_CARD_FEATURE` | Registra `/sdfiles` (GET + POST) |
| `ESP3D_UPDATE_FEATURE` | Registra POST `/updatefw`; espone `setUpdateTargetPartition()` |
| `ESP3D_HTTPS_FEATURE` | Usa `esp_https_server`; abilita il caricamento dei certificati + le intestazioni di sicurezza |
| `ESP3D_SSDP_FEATURE` | Registra GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | Registra GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | Abilita il buffer `_chunk` in SPIRAM e `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | Abilita la gestione delle sessioni, Basic Auth e la gestione dei cookie |
| `ESP3D_TIMESTAMP_FEATURE` | Aggiunge il campo `"time"` alle risposte JSON dell'elenco dei file |

### Requisiti di sdkconfig

| Chiave di configurazione | Minimo | Motivo |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | deve essere `y` quando WebUI o WS data è abilitato | Supporto per l'aggiornamento WebSocket in `httpd` |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | ≥ 1024 quando `WEBUI_SERVER_FEATURE` è abilitato | Intestazioni di aggiornamento WS (Origin, Sec-WebSocket-Key, ecc.) |

Entrambi i vincoli sono verificati in fase di compilazione tramite direttive `#error`.

### Impostazioni NVS lette in `begin()`

| Indice dell'impostazione | Tipo | Scopo |
|---------------|------|---------|
| `esp3d_http_on` | byte (`ESP3DState`) | Abilita / disabilita il servizio HTTP |
| `esp3d_http_port` | uint32 | Porta di ascolto HTTP (predefinito 80) |
| `esp3d_https_port` | uint32 | Porta di ascolto HTTPS (predefinito 443) |
| `esp3d_webdav_on` | byte (`ESP3DState`) | Abilita / disabilita WebDAV (leggibile a runtime tramite `webdavActive(true)`) |
| `esp3d_ws_on` | byte (`ESP3DState`) | Abilita / disabilita il server WebSocket dei dati |

---

## Considerazioni sulla memoria

> Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per la guida completa alla frammentazione.

| Risorsa | Dimensione / Strategia di allocazione |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` byte — `.bss` statica (non-PSRAM) o SPIRAM (PSRAM). Un singolo buffer riutilizzato per lo streaming di tutti i file. Non viene mai riallocato durante il funzionamento. |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` — popolato per ogni richiesta e svuotato tra un upload e l'altro. Contiene solo campi di testo di piccole dimensioni. |
| Buffer del certificato e della chiave TLS | Allocazioni SPIRAM dimensionate sul contenuto del file `+1` byte. Allocate in `_loadCerts()`, liberate in `_freeCerts()` (chiamato da `end()` e in caso di qualsiasi errore di avvio). |
| Voci della cache PSRAM | Ogni `CacheEntry::data` è un'allocazione SPIRAM individuale. Il fallimento dell'allocazione per un singolo file viene registrato e il file viene saltato; la cache degrada in modo graduale invece di interrompere l'operazione. |
| WebDAV `response_body` | Costruito come `std::string` per ogni voce PROPFIND e immediatamente inviato come chunk. L'allocazione massima è proporzionale a una singola voce della directory, non all'elenco completo. |

---

## Dipendenze

| Modulo | Relazione |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` avvia e arresta il servizio HTTP quando la WiFi viene attivata/disattivata |
| [wifi.md](wifi.md) | `esp3dWifiClient.getLocalIpString()` usato per popolare l'intestazione di risposta `Host` |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` ed `esp3dWsServerDataService` condividono l'handle del server `httpd` di proprietà di questo modulo |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` gestisce i record delle sessioni e la convalida delle credenziali per tutti gli endpoint autenticati |
| [filesystem.md](filesystem.md) | `globalFs`, `flashFs` e `sd` forniscono tutte le operazioni di I/O sui file per gli handler e per la cache PSRAM |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` fornisce la protezione che indica lo streaming attivo e che protegge le scritture su flash/SD |
| [ssdp.md](ssdp.md) | `description_xml_handler` genera l'XML della descrizione del dispositivo SSDP |
| [mdns.md](mdns.md) | Registrato in modo indipendente a livello di rete; il servizio HTTP non interagisce direttamente con mDNS |
| [settings.md](settings.md) | Numeri di porta, flag di abilitazione e interruttori a runtime basati su NVS (WebDAV, WS) |


## Documenti di progetto (repository)

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
