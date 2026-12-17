---
title: "Module de service HTTP"
---

# Module de service HTTP

## Introduction

Le module de service HTTP (`main/modules/http/`) est la passerelle d'accès distant principale du firmware. Il héberge une seule instance de serveur `httpd` ESP-IDF qui sert simultanément la WebUI intégrée, expose une API de type REST pour les commandes/fichiers, gère les téléversements de fichiers multipart, convertit les connexions en WebSocket et implémente facultativement le protocole WebDAV — le tout sur un seul port TCP, en HTTP simple ou sur TLS (HTTPS).

Le module **dépend du réseau** : il est démarré par [`ESP3DNetworkServices`](network.md) uniquement lorsque la pile WiFi est prête, et il s'arrête proprement lorsque le réseau disparaît. Il est **compilé conditionnellement** : la plupart des sous-systèmes (HTTPS, carte SD, WebDAV, WebSocket, authentification, cache PSRAM, caméra, SSDP) sont verrouillés derrière des drapeaux de fonctionnalités de `CMakeLists.txt`, validés par `cmake/sanity_check.cmake`.

> ⚠️ **Contrainte SKU** — Le service HTTP et `SOCKET_CLIENT_SERVICE` sont mutuellement exclusifs dans la compilation par défaut (CNC sur WiFi TCP bloque la WebUI). Voir `cmake/sanity_check.cmake` et [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Aperçu de l'architecture

```mermaid
graph TD
    subgraph Network_Layer["Couche réseau"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["Service HTTP (port 80 / 443)"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\nPSRAM_FEATURE uniquement]
    end

    subgraph URI_Handlers["Gestionnaires d'URI (enregistrés à begin())"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(FS flash)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 méthodes\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["Gestionnaire 404"]
    end

    subgraph Downstream_Services["Services en aval"]
        WS_UI[ESP3DWebUiService\nWebSocket WebUI]
        WS_DATA[ESP3DWsDataService\nWebSocket de données]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin() quand le WiFi est prêt"| HS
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

## Component Relationships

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

    ESP3DHttpService "1" --> "4" PostUploadContext : owns (static)
    ESP3DHttpService ..> ESP3DWebUiPsramCache : uses (PSRAM_FEATURE)
    ESP3DHttpService ..> StreamFileGlobalFsGuard : creates in streamFile()
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : holds
```

---

## Structure des fichiers du module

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

## Cycle de vie

### Démarrage (`begin()`)

```mermaid
flowchart TD
    A([begin appelé par\nESP3DNetworkServices]) --> B{HTTP activé\ndans NVS ?}
    B -- Non --> Z([return true - no-op])
    B -- Oui --> C{PSRAM_FEATURE ?\nAllouer _chunk dans la SPIRAM}
    C --> D[Lire le port HTTP dans les paramètres NVS]
    D --> E[Compter les gestionnaires d'URI\nselon les drapeaux de fonctionnalités]
    E --> RB{PSRAM_FEATURE ?}
    RB -- Oui --> R[webUiPsramCache.rebuild\navant httpd_start]
    RB -- Non --> F{HTTPS_FEATURE ?}
    R --> F
    F -- Oui --> G[_loadCerts depuis\n/fs/cert/server.crt + .key]
    G --> H{Certificats chargés ?}
    H -- Oui --> I[httpd_ssl_start\nHTTPS sur le port configuré]
    H -- Non --> J[httpd_start\nrepli HTTP - permet le téléversement de certificats]
    F -- Non --> J
    I & J --> K{Serveur démarré OK ?}
    K -- Non --> ERR([journaliser l'erreur, libérer les certificats, return false])
    K -- Oui --> L[Enregistrer les gestionnaires d'URI\nselon les drapeaux de fonctionnalités]
    L --> M{Fonctionnalité\nWEBUI_SERVER ?}
    M -- Oui --> N[esp3dWsWebUiService.begin]
    M -- Non --> O{Fonctionnalité\nWS_SERVER ?}
    N --> O
    O -- Oui --> P[esp3dWsServerDataService.begin]
    O -- Non --> S([_started = true, return true])
    P --> S
```

The PSRAM cache is rebuilt **before** `httpd_start()` and handler registration: no request can be served yet, so `tryServe()` cannot walk the entry list while `rebuild()` changes it. The rebuild only needs the flash filesystem; it is done even if the server then fails to start (the cache is simply ready for the next `begin()`).

### Shutdown (`end()`)

1. Stops `esp3dWsWebUiService` and `esp3dWsServerDataService`.
2. Unregisters all URI handlers.
3. Calls `httpd_ssl_stop` (HTTPS) or `httpd_stop` (HTTP) and frees TLS cert/key buffers.
4. Clears all active WebUI authentication sessions (`clearSessions(ESP3DClientType::webui)`).
5. Resets `_server = nullptr` and `_started = false`.

### Periodic maintenance (`handle()`)

Called from `ESP3DNetworkServices::handle()` on a timer tick. Delegates to `esp3dWsWebUiService.handle()` and `esp3dWsServerDataService.handle()` for zombie-client cleanup.

---

## URI Route Map

| URI | Method(s) | Feature Guard | Handler | Auth Required |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | always | `root_get_handler` | No |
| `/favicon.ico` | GET | always | `favicon_ico_handler` | No |
| `/command` | GET | always | `command_handler` | Yes |
| `/config` | GET | always | `config_handler` | No |
| `/files` | GET | always | `files_handler` | Yes |
| `/files` | POST | always | `post_multipart_handler` → flash upload | Yes |
| `/login` | POST | always | `post_multipart_handler` → `login_handler` | No |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | Yes |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → SD upload | Yes |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → FW/partition write | Admin |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | No |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | No |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | Yes |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | No |
| `/webdav/?*` | GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS, HEAD, MOVE, COPY, LOCK, UNLOCK, PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | Yes |
| *(catch-all)* | any | always | `file_not_found_handler` (404) | No |

> **`/command` realtime commands (a14).** The realtime decision is made at reception, in `command_handler` (`handlers/esp3d_command.cpp`). The browser encodes the parameter in UTF-8, so a realtime byte `0x80`–`0xA4` arrives as `%C2%xx`: when the whole command is exactly that pair (`esp3d_rx_is_utf8_realtime_pair()`), the `0xC2` is removed. A command of exactly one byte for which `esp3d_rx_is_line_start_realtime()` is true is sent as a realtime, high-priority message, bare (no `\n`), bypassing the gcode host queue. Anything longer is a normal line. Same rule as the WebSocket path ([websocket_server.md](websocket_server.md), "Text frame accumulation").

> WebDAV uses `httpd_uri_match_wildcard` URI matching. When `ESP3D_WEBDAV_SERVICES_FEATURE` is disabled, exact-match mode is used to avoid interference with WebSocket route selection on some IDF builds.

---

## Authentication Flow

Authentication is entirely optional at compile time (`ESP3D_AUTHENTICATION_FEATURE`). When disabled, every request is treated as `admin`.

Three levels are defined in `esp3d_authentication_types.h`:
- `guest` — unauthenticated
- `user` — password-protected, reduced privileges
- `admin` — full access

### Level Resolution Order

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

Les sessions sont stockées dans `ESP3DAuthenticationService` (voir [authentication.md](authentication.md)). Les identifiants de session sont des chaînes de 24 caractères dérivées de l'adresse IP du client et de l'identifiant de la socket. Les cookies utilisent les attributs `HttpOnly; SameSite=Strict`.

> ⚠️ **En-têtes de sécurité HTTPS** — Lorsqu'il fonctionne sur TLS, `Strict-Transport-Security` (`max-age=31536000`) et `Content-Security-Policy: upgrade-insecure-requests` sont ajoutés à chaque réponse. L'en-tête CSP amène le navigateur à convertir de manière transparente `ws://` → `wss://` pour toutes les sous-requêtes émises par le JS de la WebUI, y compris les connexions WebSocket construites à partir de l'adresse IP de l'hôte sans préfixe de schéma.

## Pipeline de téléversement

Tous les téléversements de fichiers (flash, SD, firmware) partagent un seul point d'entrée, `post_multipart_handler`. La cible est sélectionnée par le `PostUploadContext` stocké dans `httpd_uri_t::user_ctx`.

```mermaid
flowchart TD
    C([La requête POST arrive]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\npointeur PostUploadContext}
    CTX --> BS[getBoundaryString à partir de\nl'en-tête Content-Type]
    BS --> LOOP[Lecture des segments multipart\nvia httpd_req_recv]
    LOOP --> PARSE[Analyse de la boundary,\ndes en-têtes et des segments du corps]
    PARSE --> ARGS[Champs non-fichier stockés\ndans la liste ctx.args]
    PARSE --> WRITE{Segment fichier :\nappel de ctx.writeFn}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA ou partition brute]
    FLASH_W & SD_W & FW_W --> NEXT[appel de ctx.nextHandler\np. ex. files_handler]
    NEXT --> RESP([Réponse JSON au client])
```

### Upload States (`ESP3DUploadState`)

| State | Meaning |
|-------|---------|
| `upload_start` | First chunk for this file — open/create target |
| `file_write` | Intermediate chunk — append data |
| `upload_end` | Last chunk — close/commit target |
| `upload_aborted` | Transport error — discard and clean up |

### Upload Error Codes (`ESP3DUploadError`)

| Code | Meaning |
|------|---------|
| `no_error` | Success |
| `authentication_failed` | Auth check rejected the request |
| `file_create_failed` | Could not create target file |
| `write_failed` | Write I/O error |
| `not_enough_space` | Filesystem full |
| `start_update_failed` | OTA `esp_ota_begin` failed |
| `mount_sd_failed` | SD card not accessible |
| `memory_allocation` | `malloc` returned null |
| `access_denied` | Streaming active — writes blocked |
| `wrong_size` | Uploaded size mismatch |
| `update_failed` | OTA `esp_ota_end` or validation failed |

Errors are sent as `ERROR:<code>:<message>\n` over the WebUI WebSocket via `pushError()`, which calls `esp3dWsWebUiService.pushText()`: like the stream output, each recipient's session is checked before it receives the text (see [websocket_server.md](websocket_server.md)).

### Static Upload Contexts

Four `PostUploadContext` instances are declared as `static` members of `ESP3DHttpService`:

| Context | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

The `writeFn = NULL` in the login context means no file data is written; only the `args` list (SUBMIT, USER, PASSWORD fields) is populated for `getAuthenticationLevel()` to consume.

---

## File Serving (`streamFile`)

Used by `root_get_handler` and `files_handler` for serving static content from flash.

```mermaid
flowchart TD
    SF([streamFile called]) --> PATH{path arg\nprovided?}
    PATH -- Yes --> DIRECT[Use path directly]
    PATH -- No --> QS[Decode URL query string\nto filename]
    DIRECT & QS --> PSRAM{PSRAM_FEATURE?\ntryServe from cache}
    PSRAM -- Cache hit --> CACHED([Send from SPIRAM\nreturn ESP_OK])
    PSRAM -- Miss --> GUARD[StreamFileGlobalFsGuard\nglobalFs.accessFS]
    GUARD --> EXISTS{Probe compressed variants}
    EXISTS -- .br exists and HTTPS --> BR[Open .br file\nContent-Encoding: br]
    EXISTS -- .gz exists --> GZ[Open .gz file\nContent-Encoding: gzip]
    EXISTS -- plain only --> PLAIN[Open plain file]
    BR & GZ & PLAIN --> MIME[Set Content-Type\nfrom file extension]
    MIME --> STREAM[fread loop in STREAM_CHUNK_SIZE pieces\nhttpd_resp_send_chunk\n+ taskYIELD between chunks]
    STREAM --> DONE([Send terminating null chunk])
    GUARD -->|destructor| REL[globalFs.releaseFS]
```

`StreamFileGlobalFsGuard` est un wrapper RAII (namespace anonyme) qui garantit que `globalFs.releaseFS()` est appelé sur chaque chemin de sortie, y compris les retours anticipés pendant la boucle d'envoi par segments.

**Priorité des variantes compressées :**
1. `.br` (Brotli) — servi uniquement en HTTPS (drapeau `_is_https`), car les navigateurs n'annoncent `Accept-Encoding: br` que sur les connexions sécurisées.
2. `.gz` (Gzip) — servi lorsqu'il est disponible, en HTTP comme en HTTPS.
3. Fichier brut — solution de repli.

> **Cartes PSRAM** — `_chunk` est alloué dans la SPIRAM via `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)`. Sur les cartes sans PSRAM, c'est un tableau statique `.bss`. `STREAM_CHUNK_SIZE` est défini par carte dans `boards/*/components/bsp/tasks_def.h`.

---

## Cache WebUI en PSRAM (`ESP3DWebUiPsramCache`)

Actif uniquement lorsque `ESP3D_PSRAM_FEATURE` est défini. Précharge depuis la flash vers la SPIRAM les ressources WebUI majoritairement en lecture au démarrage du service HTTP, afin qu'elles puissent être servies sans toucher au bus de flash pendant qu'un flux G-code est en cours (voir [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)).

### Motifs d'actifs en cache

| Type d'actif | Emplacements analysés | Filtre de nom |
|------------|-------------------|-------------|
| Page principale | `<mp>/` | `index.html[.gz]` |
| Préférences | `<mp>/` | `preferences.json[.gz]` |
| Thèmes | `<mp>/themes/` et `<mp>/` | `theme-*` |
| Extensions | `<mp>/extensions/` et `<mp>/` | `esp3dext-*/` (arborescence complète, non filtrée) |
| Packs de langue | `<mp>/languages/` et `<mp>/` | `lang-*.json[.gz]` |

Les sous-répertoires d'extension (`esp3dext-<name>/`) sont mis en cache intégralement — y compris les dossiers `assets/` imbriqués — via `_scanDir(..., recurse=true)`.

### Cycle de vie du cache

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as tas SPIRAM

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear() - heap_caps_free de toutes les entrées
    CACHE->>FS: accessFS(mount_point)
    loop Pour chaque chemin / motif candidat
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: À chaque requête GET pour un chemin en cache :
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: Recherche dans _entries (.gz préféré au fichier brut)
    alt Cache touché
        CACHE->>HS: httpd_resp_send depuis la SPIRAM
        CACHE-->>HS: return true
    else Cache manquant
        CACHE-->>HS: return false - l'appelant revient à la flash
    end
```

A cache hit is sent in one shot with `httpd_resp_send()`, which sets `Content-Length` from the buffer size. It does not use `sendBufferChunked()`: chunk framing and a `Content-Length` header in the same response are illegal (RFC 9112).

### Thread Safety

The cache is shared by the httpd task and the tasks that write to the flash filesystem, so its entry list is protected by a `pthread_mutex_t` (initialized in the constructor, at static-init time, before `app_main()`):

- `tryServe()` looks the entry up under the lock, increments its `in_use` counter and copies the data pointer and size, then **releases the lock before the network send**. After the send it takes the lock again, finds the entry by its data pointer and decrements `in_use`.
- `rebuild()`, `_clear()` and `invalidate()` free a buffer only when `in_use == 0`. An entry that is being sent is only detached (`removed = true`, path cleared); `tryServe()` frees the buffer when its send ends. `_purgeDetached()` then erases entries whose buffer was released.
- `entryCount()` / `totalBytes()` read without the lock (telemetry only).

### Keeping the Cache Fresh

| Trigger | Call |
|---------|------|
| `begin()` | `rebuild()` (before `httpd_start()`) |
| Upload to flash (`/files` POST, `upload_end`) | `rebuild()` |
| WebDAV PUT, DELETE, MKCOL, MOVE, COPY on flash (success) | `rebuild()` |
| WebSocket file upload end (`esp3d_ws_data_service.cpp`) | `invalidate(full_path)` |
| `preferences.json` written or created by `ESP3DJsonSettings` | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` drops one entry, using the same path convention as `tryServe()` (for example `/fs/preferences.json`). It is a safe no-op when the path is not cached or the cache is empty (feature off, no PSRAM), and can be called from any task.

---

## Flash File Handler (`/files`)

Implemented in `handlers/flash/esp3d_files.cpp`. Responds to GET (directory listing + file operations) and POST (file upload via `post_multipart_handler`).

### GET `/files` — JSON Response Format

Query parameters: `path` (URL-decoded), `action` (`delete` / `deletedir` / `createdir`), `filename`.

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

- Les répertoires utilisent toujours `"size": "-1"`.
- Le champ `time` n'est inclus que lorsque `ESP3D_TIMESTAMP_FEATURE` est défini.
- **Suppression du préfixe de point de montage** : le handler normalise les chemins tels que `/fs/fs/…` (préfixe de montage doublé provenant de certaines versions de WebUI) avant tout appel au système de fichiers. Toutes les occurrences répétées du préfixe du point de montage de la flash sont supprimées jusqu'à ce qu'il n'en reste aucune.

---

## Handler de fichiers de la carte SD (`/sdfiles`)

Implémenté dans `handlers/sd/esp3d_sdfiles.cpp`. Structurellement identique au handler de la flash, mais il opère sur le singleton `sd` (`ESP3DSD`) au lieu de `flashFs`. Protégé par `ESP3D_SD_CARD_FEATURE`.

Le rapport d'espace utilise `uint64_t` au lieu de `size_t` pour prendre en charge les grandes cartes SD dépassant 4 Go.

---

## Handler WebDAV (`/webdav/?*`)

Implémenté dans l'ensemble de `handlers/webdav/`. Protégé par `ESP3D_WEBDAV_SERVICES_FEATURE`. Il opère sur `globalFs`, ce qui lui permet de couvrir à la fois la flash et la carte SD via l'abstraction du système de fichiers global (voir [filesystem.md](filesystem.md)).

### Méthodes prises en charge

| Méthode HTTP | Handler | Sémantique |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | Télécharger un fichier |
| `PUT` | `webdav_put_handler` | Téléverser / écraser un fichier |
| `DELETE` | `webdav_delete_handler` | Supprimer un fichier ou un répertoire vide |
| `MKCOL` | `webdav_mkcol_handler` | Créer un répertoire |
| `PROPFIND` | `webdav_propfind_handler` | Lister les propriétés (`Depth: 0` ou `Depth: 1`) |
| `PROPPATCH` | `webdav_proppatch_handler` | Stub de mise à jour de propriétés (retourne 200) |
| `OPTIONS` | `webdav_options_handler` | Annoncer les méthodes autorisées |
| `HEAD` | `webdav_head_handler` | Métadonnées du fichier sans corps |
| `MOVE` | `webdav_move_handler` | Renommer / déplacer |
| `COPY` | `webdav_copy_handler` | Copier un fichier |
| `LOCK` | `webdav_lock_handler` | Verrou indicatif (stub pour les clients qui l'exigent) |
| `UNLOCK` | `webdav_unlock_handler` | Libérer un verrou indicatif |

### Renforcement du protocole (a14)

| Handler | Comportement |
|---------|----------|
| `GET` | Pas de `Content-Length` manuel : le fichier est transmis en streaming avec `httpd_resp_send_chunk()`, donc le httpd cadre la réponse comme `Transfer-Encoding: chunked`. Les deux en-têtes ensemble sont illégaux (RFC 9112) et les clients WebDAV stricts tronquent ou rejettent le fichier. |
| `HEAD` | Succès : `httpd_resp_send(req, NULL, file_size)`, donc le httpd émet `Content-Length` avec un corps vide (RFC 9110). Les erreurs sont envoyées avec un message vide, car une réponse HEAD ne doit pas comporter de corps. |
| `PUT` | `Content-Length` est analysé avec `strtoull()` et entièrement validé (pas `atoi()`, qui accepte n'importe quoi et déborde au-delà de `INT_MAX`). Une valeur absente ou invalide est répondue par **411 Length Required** au lieu de créer silencieusement un fichier vide. Le corps n'est pas vidé ; les en-têtes WebDAV portent `Connection: close`, donc la socket se ferme après la réponse. |
| `COPY` | Refusé avec **403** lorsque la source et la destination sont le même chemin (avec `Overwrite: T`, la destination ouverte en `w` tronquerait la source en cours de lecture). L'espace libre est vérifié sur le volume de **destination**, qui peut être l'autre système de fichiers (flash vs SD). |
| `MOVE` | Refusé avec **403** lorsque la source et la destination sont le même chemin (l'étape d'écrasement supprimerait la source avant le renommage). |
| `PROPFIND` | Le chemin de la requête passe par le helper partagé `esp3d_webdav_vfs_path_from_req_uri()`, comme les autres handlers : il décode l'URI et rejette la traversée de chemin (`..`, backslash) en renvoyant un chemin vide, auquel il répond 400. |

Les vérifications de même chemin utilisent `strcasecmp()`, car FAT est insensible à la casse. `http_send_response()` connaît désormais le statut 411.

### Gestion de la profondeur PROPFIND

`Depth: 1` sur un répertoire émet un élément XML `<D:response>` par enfant direct, obtenu via `globalFs.readdir()`. La profondeur Infini ou toute valeur autre que `0` / `1` est limitée à `1`. Chaque élément contient `getlastmodified`, `creationdate`, `resourcetype`, `getcontentlength` (fichiers uniquement) et `displayname`.

WebDAV peut être activé ou désactivé à l'exécution sans redémarrer le serveur via `webdavActive(fromSettings=true)`, qui relit la clé NVS `esp3d_webdav_on`.

### Flux de réponse PROPFIND

```mermaid
sequenceDiagram
    participant Client as Client WebDAV
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: Vérification webdavActive()
    HS->>HS: Vérification getAuthenticationLevel
    HS->>HS: _clearPayload (abandonne le corps XML PROPFIND)
    HS->>HS: Analyse de l'en-tête Depth, limitation de l'infini → 1
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat (répertoire)
    HS->>Client: 207 Multi-Status + en-tête XML
    HS->>Client: élément response pour /themes/ lui-même
    HS->>GFS: opendir("/themes/")
    loop Chaque entrée de répertoire
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: élément response (envoi fragmenté)
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: pied XML + chunk nul de terminaison
```

---

## HTTPS / TLS Support

Guarded by `ESP3D_HTTPS_FEATURE`. Uses `esp_https_server` on top of mbedTLS.

### Certificate Loading (`_loadCerts`)

```mermaid
flowchart TD
    LC([_loadCerts called]) --> FREE[_freeCerts - release any\npreviously loaded buffers]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- fail --> NHTTP([return false → HTTP fallback])
    ACC -- ok --> ST{stat server.crt\nand server.key}
    ST -- missing --> REL[releaseFS] --> NHTTP
    ST -- found --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(size + 1 for null terminator)"]
    ALLOC -- fail --> FERR[_freeCerts, releaseFS] --> NHTTP
    ALLOC -- ok --> READ[fread cert buffer\nfread key buffer]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([return true → HTTPS server])
```

- Les certificats sont stockés dans la SPIRAM pendant toute la durée de vie de l'instance du serveur.
- Le terminateur nul `+1` est requis par l'analyseur PEM de mbedTLS.
- Si aucun certificat n'est trouvé au démarrage, le serveur revient au HTTP simple afin que l'utilisateur puisse téléverser un certificat via l'interface web sans avoir besoin d'une connexion série.
- Lors de `end()` ou en cas d'échec du démarrage, `_freeCerts()` libère toujours les deux tampons pour éviter les fuites lors des nouvelles tentatives de `begin()`.

### En-têtes de réponse HTTPS

| En-tête | Valeur | Rôle |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS — le navigateur bascule automatiquement en HTTPS les futures requêtes HTTP |
| `Content-Security-Policy` | `upgrade-insecure-requests` | Sous-requêtes de l'interface web (XHR, WebSocket) passées silencieusement en TLS |

---

## Intégration WebSocket

Le service HTTP agit comme la **couche de transport** pour les connexions WebSocket. Il détient la poignée du serveur `httpd` ; les services WebSocket (voir [websocket_server.md](websocket_server.md)) possèdent l'état des clients.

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

    Browser->>HS: Fermeture TCP (socketFd N)
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → classification de la socket
    HS->>WS_UI: onClose(N) si WS ou connu du service webui
    HS->>WS_DATA: onClose(N) si WS ou connu du service wsdata
    Note right of HS: Les fermetures HTTP simples ne sont PAS transmises.\nLa garde contre le recyclage des\ndescripteurs de fichier évite les\nabandons de session à tort.
```

Socket type classification (`httpd_ws_get_fd_info` + checking each service's client registry) prevents forwarding plain HTTP `close_fn` events to WebSocket services. This matters because the `httpd` reuses file descriptors: a new HTTP connection can receive the same fd as a recently closed WebSocket.

---

## Streaming-Active Guard

`isStreamingActive()` queries `gcodeHostService.getState()` and returns `true` when a G-code stream is in the `processing` state.

**Effect on HTTP handlers:**
- Flash and SD **file writes are rejected immediately** (not queued or deferred) by returning `ESP3DUploadError::access_denied`. This prevents contention between HTTP upload I/O and the G-code streaming task on the shared flash/SD bus.
- **File reads** for static WebUI content are served from the PSRAM cache (when `ESP3D_PSRAM_FEATURE` is active), bypassing the flash bus entirely.

---

## Common Response Utilities

All handlers share these helpers on `ESP3DHttpService`:

| Method | Description |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | Sets `User-Agent` and `Host` response headers; adds HSTS + CSP on HTTPS |
| `sendStringChunk(req, str, autoClose)` | Sends a null-terminated string as one chunked response segment |
| `sendBinaryChunk(req, data, len, autoClose)` | Sends a raw binary buffer as one chunked segment |
| `sendBufferChunked(req, data, len)` | Slices a large buffer into `STREAM_CHUNK_SIZE` chunks with `taskYIELD` between each |
| `hasArg(req, name)` / `getArg(req, name)` | Reads form fields parsed into the active `PostUploadContext::args` list |
| `pushError(errcode, msg)` | Broadcasts `ERROR:<code>:<msg>\n` over the WebUI WebSocket |
| `getBoundaryString(req)` | Extracts the MIME boundary from the `Content-Type` header using a static fixed-size buffer |
| `streamFile(path, req)` | Serves a file from flash, preferring PSRAM cache then `.br` then `.gz` then plain |

---

## Full Request Processing Example

```mermaid
sequenceDiagram
    participant Client as Browser / Tool
    participant httpd as ESP-IDF httpd
    participant HS as ESP3DHttpService
    participant AUTH as AuthService
    participant FS as flashFs

    Client->>httpd: GET /files?path=/&action=delete&filename=old.gcode
    httpd->>HS: files_handler(req)
    HS->>HS: httpd_resp_set_http_hdr(req)
    HS->>AUTH: getAuthenticationLevel(req)
    AUTH-->>HS: admin
    HS->>HS: Parse query string (path, action, filename)
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → total, used
    HS->>FS: opendir("/")
    loop Each directory entry
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(JSON fragment)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(JSON footer)
    httpd->>httpd: send_chunk(NULL, 0) - end chunked transfer
    httpd-->>Client: 200 OK + JSON body
```

---

## Configuration de la compilation

### Options de fonctionnalités

| Option CMake | Quand elle est activée |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | Enregistre `/ws` ; démarre `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | Enregistre `/wsdata` ; démarre `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | Enregistre 12 gestionnaires WebDAV ; active la correspondance d'URI générique |
| `ESP3D_SD_CARD_FEATURE` | Enregistre `/sdfiles` (GET + POST) |
| `ESP3D_UPDATE_FEATURE` | Enregistre le POST `/updatefw` ; expose `setUpdateTargetPartition()` |
| `ESP3D_HTTPS_FEATURE` | Utilise `esp_https_server` ; active le chargement des certificats + les en-têtes de sécurité |
| `ESP3D_SSDP_FEATURE` | Enregistre le GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | Enregistre le GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | Active le tampon `_chunk` en SPIRAM et `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | Active la gestion des sessions, l'authentification Basic et le traitement des cookies |
| `ESP3D_TIMESTAMP_FEATURE` | Ajoute le champ `"time"` aux réponses JSON de liste de fichiers |

### Exigences de sdkconfig

| Clé de configuration | Minimum | Raison |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | doit valoir `y` lorsque l'interface web ou les données WS sont activées | Prise en charge de la mise à niveau WebSocket dans `httpd` |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | ≥ 1024 lorsque `WEBUI_SERVER_FEATURE` est activé | En-têtes de mise à niveau WS (Origin, Sec-WebSocket-Key, etc.) |

Ces deux contraintes sont imposées à la compilation par des directives `#error`.

### Réglages NVS lus dans `begin()`

| Index de réglage | Type | Rôle |
|---------------|------|---------|
| `esp3d_http_on` | octet (`ESP3DState`) | Active / désactive le service HTTP |
| `esp3d_http_port` | uint32 | Port d'écoute HTTP (80 par défaut) |
| `esp3d_https_port` | uint32 | Port d'écoute HTTPS (443 par défaut) |
| `esp3d_webdav_on` | octet (`ESP3DState`) | Active / désactive WebDAV (lisible à l'exécution via `webdavActive(true)`) |
| `esp3d_ws_on` | octet (`ESP3DState`) | Active / désactive le serveur WebSocket de données |

---

## Considérations relatives à la mémoire

> Voir [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) pour la procédure complète contre la fragmentation.

| Ressource | Taille / stratégie d'allocation |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` octets — `.bss` statique (hors PSRAM) ou SPIRAM (PSRAM). Tampon unique réutilisé pour tous les flux de fichiers. Jamais réallocation pendant le fonctionnement. |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` — remplie par requête, vidée entre les téléversements. Ne contient que de petits champs texte. |
| Tampons du certificat et de la clé TLS | Allocations SPIRAM dimensionnées selon le contenu du fichier `+1` octet. Allouées dans `_loadCerts()`, libérées dans `_freeCerts()` (appelé par `end()` et en cas d'échec du démarrage). |
| Entrées du cache PSRAM | Chaque `CacheEntry::data` est une allocation SPIRAM individuelle. Un échec d'allocation pour un fichier est journalisé et ignoré ; le cache se dégrade proprement au lieu d'interrompre le traitement. |
| `response_body` de WebDAV | Construit comme `std::string` pour chaque entrée PROPFIND puis immédiatement vidé sous forme de chunk. L'allocation maximale est proportionnelle à une entrée de répertoire, et non à la liste complète. |

---

## Dépendances

| Module | Relation |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` démarre et arrête le service HTTP lorsque le WiFi est actif ou hors ligne |
| [wifi.md](wifi.md) | `esp3dWifiClient.getLocalIpString()` utilisé pour renseigner l'en-tête de réponse `Host` |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` et `esp3dWsServerDataService` partagent la poignée du serveur `httpd` détenue par ce module |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` gère les enregistrements de session et la validation des identifiants pour tous les points d'accès authentifiés |
| [filesystem.md](filesystem.md) | `globalFs`, `flashFs` et `sd` fournissent toutes les E/S de fichiers pour les gestionnaires et le cache PSRAM |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` fournit la garde d'activité de streaming qui protège les écritures flash/SD |
| [ssdp.md](ssdp.md) | `description_xml_handler` génère le XML de description de l'appareil SSDP |
| [mdns.md](mdns.md) | Enregistré indépendamment au niveau réseau ; le service HTTP n'interagit pas directement avec mDNS |
| [settings.md](settings.md) | Numéros de port, indicateurs d'activation et bascules à l'exécution (WebDAV, WS) stockés dans la NVS |


## Documents de conception (dépôt)

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
