---
title: "HTTP-Service-Modul"
---

# HTTP-Service-Modul

## Einführung

Das HTTP-Service-Modul (`main/modules/http/`) ist das primäre Gateway für den Fernzugriff der Firmware. Es hostet eine einzige `httpd`-Serverinstanz von ESP-IDF, die gleichzeitig die eingebettete WebUI bedient, eine REST-ähnliche Befehls-/Datei-API bereitstellt, Multipart-Datei-Uploads verarbeitet, Verbindungen auf WebSocket upgraded und optional das WebDAV-Protokoll implementiert — alles auf einem einzigen TCP-Port über einfachem HTTP oder TLS (HTTPS).

Das Modul ist **netzwerkabhängig**: Es wird von [`ESP3DNetworkServices`](network.md) erst gestartet, wenn der WiFi-Stack bereit ist, und fährt sauber herunter, wenn das Netzwerk nicht mehr verfügbar ist. Es ist **bedingt kompiliert**: Die meisten Teilsysteme (HTTPS, SD-Karte, WebDAV, WebSocket, Authentifizierung, PSRAM-Cache, Kamera, SSDP) sind hinter Feature-Flags in `CMakeLists.txt` ausgeblendet, die von `cmake/sanity_check.cmake` validiert werden.

> ⚠️ **SKU-Einschränkung** — Der HTTP-Service und `SOCKET_CLIENT_SERVICE` sind im Standard-Build gegenseitig ausgeschlossen (CNC über WiFi blockiert die WebUI). Siehe `cmake/sanity_check.cmake` und [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph Network_Layer["Netzwerkschicht"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["HTTP-Dienst (Port 80 / 443)"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\nnur PSRAM_FEATURE]
    end

    subgraph URI_Handlers["URI-Handler (registriert in begin())"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(FS flashen)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 Methoden\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["404-Handler"]
    end

    subgraph Downstream_Services["Nachgelagerte Dienste"]
        WS_UI[ESP3DWebUiService\nWebUI WebSocket]
        WS_DATA[ESP3DWsDataService\nDaten-WebSocket]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin(), wenn WiFi bereit ist"| HS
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

## Zusammenhänge zwischen den Komponenten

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

    ESP3DHttpService "1" --> "4" PostUploadContext : besitzt (statisch)
    ESP3DHttpService ..> ESP3DWebUiPsramCache : verwendet (PSRAM_FEATURE)
    ESP3DHttpService ..> StreamFileGlobalFsGuard : erstellt in streamFile()
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : enthält
```

---

## Dateistruktur des Moduls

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

## Lebenszyklus

### Start (`begin()`)

```mermaid
flowchart TD
    A([begin von\nESP3DNetworkServices aufgerufen]) --> B{HTTP in NVS\naktiviert?}
    B -- Nein --> Z([return true - keine Aktion])
    B -- Ja --> C{PSRAM_FEATURE?\n_chunk in SPIRAM zuweisen}
    C --> D[HTTP-Port aus den NVS-Einstellungen lesen]
    D --> E[URI-Handler pro\nFeature-Flag zählen]
    E --> RB{PSRAM_FEATURE?}
    RB -- Ja --> R[webUiPsramCache.rebuild\nvor httpd_start]
    RB -- Nein --> F{HTTPS_FEATURE?}
    R --> F
    F -- Ja --> G[_loadCerts von\n/fs/cert/server.crt + .key]
    G --> H{Zertifikate geladen?}
    H -- Ja --> I[httpd_ssl_start\nHTTPS auf konfiguriertem Port]
    H -- Nein --> J[httpd_start\nHTTP-Fallback - ermöglicht Zertifikat-Upload]
    F -- Nein --> J
    I & J --> K{Server erfolgreich gestartet?}
    K -- Nein --> ERR([Fehler protokollieren, Zertifikate freigeben, false zurückgeben])
    K -- Ja --> L[URI-Handler pro\nFeature-Flag registrieren]
    L --> M{WEBUI_SERVER\nFeature aktiviert?}
    M -- Ja --> N[esp3dWsWebUiService.begin]
    M -- Nein --> O{WS_SERVER\nFeature aktiviert?}
    N --> O
    O -- Ja --> P[esp3dWsServerDataService.begin]
    O -- Nein --> S([_started = true, return true])
    P --> S
```

Der PSRAM-Cache wird **vor** `httpd_start()` und der Registrierung der Handler neu aufgebaut: Es kann noch keine Anfrage bedient werden, daher kann `tryServe()` die Eintragsliste nicht durchlaufen, während `rebuild()` sie ändert. Der Wiederaufbau benötigt nur das Flash-Dateisystem; er wird durchgeführt, selbst wenn der Server anschließend nicht starten kann (der Cache ist dann einfach für das nächste `begin()` bereit).

### Beenden (`end()`)

1. Stoppt `esp3dWsWebUiService` und `esp3dWsServerDataService`.
2. Deregistriert alle URI-Handler.
3. Ruft `httpd_ssl_stop` (HTTPS) oder `httpd_stop` (HTTP) auf und gibt die Puffer für TLS-Zertifikat/-Schlüssel frei.
4. Löscht alle aktiven WebUI-Authentifizierungssitzungen (`clearSessions(ESP3DClientType::webui)`).
5. Setzt `_server = nullptr` und `_started = false` zurück.

### Periodische Wartung (`handle()`)

Wird von `ESP3DNetworkServices::handle()` bei einem Timer-Tick aufgerufen. Delegiert an `esp3dWsWebUiService.handle()` und `esp3dWsServerDataService.handle()` für die Bereinigung von Zombie-Clients.

---

## URI-Routenübersicht

| URI | Methode(n) | Feature-Guard | Handler | Authentifizierung erforderlich |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | immer | `root_get_handler` | Nein |
| `/favicon.ico` | GET | immer | `favicon_ico_handler` | Nein |
| `/command` | GET | immer | `command_handler` | Ja |
| `/config` | GET | immer | `config_handler` | Nein |
| `/files` | GET | immer | `files_handler` | Ja |
| `/files` | POST | immer | `post_multipart_handler` → Flash-Upload | Ja |
| `/login` | POST | immer | `post_multipart_handler` → `login_handler` | Nein |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | Ja |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → SD-Upload | Ja |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → FW-/Partitionsschreiben | Admin |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | Nein |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | Nein |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | Ja |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | Nein |
| `/webdav/?*` | GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS, HEAD, MOVE, COPY, LOCK, UNLOCK, PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | Ja |
| *(Auffangroutine)* | beliebig | immer | `file_not_found_handler` (404) | Nein |

> **Echtzeitbefehle von `/command` (a14).** Die Echtzeit-Entscheidung wird beim Empfang in `command_handler` (`handlers/esp3d_command.cpp`) getroffen. Der Browser kodiert den Parameter in UTF-8, daher kommt ein Echtzeit-Byte `0x80`–`0xA4` als `%C2%xx` an: Wenn der gesamte Befehl genau dieses Paar ist (`esp3d_rx_is_utf8_realtime_pair()`), wird das `0xC2` entfernt. Ein Befehl aus genau einem Byte, für den `esp3d_rx_is_line_start_realtime()` true ist, wird als Echtzeit-Nachricht mit hoher Priorität gesendet, nackt (ohne `\n`), und umgeht die Warteschlange des Gcode-Hosts. Alles Längere ist eine normale Zeile. Gleiche Regel wie beim WebSocket-Pfad ([websocket_server.md](websocket_server.md), "Text frame accumulation").

> WebDAV verwendet die URI-Zuordnung `httpd_uri_match_wildcard`. Wenn `ESP3D_WEBDAV_SERVICES_FEATURE` deaktiviert ist, wird der Modus für exakte Übereinstimmung verwendet, um Störungen bei der WebSocket-Routenauswahl in einigen IDF-Builds zu vermeiden.

---

## Authentifizierungsablauf

Die Authentifizierung ist zur Compile-Zeit vollständig optional (`ESP3D_AUTHENTICATION_FEATURE`). Wenn sie deaktiviert ist, wird jede Anfrage als `admin` behandelt.

Drei Stufen sind in `esp3d_authentication_types.h` definiert:
- `guest` — nicht authentifiziert
- `user` — passwortgeschützt, eingeschränkte Rechte
- `admin` — voller Zugriff

### Reihenfolge der Stufenauflösung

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

Sitzungen werden in `ESP3DAuthenticationService` gespeichert (siehe [authentication.md](authentication.md)). Sitzungs-IDs sind 24-Zeichen-Strings, die aus der Client-IP und der Socket-ID abgeleitet werden. Cookies verwenden die Attribute `HttpOnly; SameSite=Strict`.

> ⚠️ **HTTPS-Sicherheitsheader** — Beim Betrieb über TLS werden `Strict-Transport-Security` (`max-age=31536000`) und `Content-Security-Policy: upgrade-insecure-requests` zu jeder Antwort hinzugefügt. Der CSP-Header veranlasst den Browser, `ws://` → `wss://` für alle vom WebUI-JS erzeugten Unteranfragen transparent umzustellen, einschließlich WebSocket-Verbindungen, die aus der Host-IP ohne Schema-Präfix aufgebaut werden.

---

## Upload-Pipeline

Alle Datei-Uploads (Flash, SD, Firmware) nutzen einen einzigen Einstiegspunkt `post_multipart_handler`. Das Ziel wird über den `PostUploadContext` ausgewählt, der in `httpd_uri_t::user_ctx` gespeichert ist.

```mermaid
flowchart TD
    C([POST-Anfrage trifft ein]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\nPostUploadContext ptr}
    CTX --> BS[getBoundaryString aus\nContent-Type-Header]
    BS --> LOOP[Multipart-Chunks lesen\nvia httpd_req_recv]
    LOOP --> PARSE[Grenze, Header und\nBody-Segmente parsen]
    PARSE --> ARGS[Nicht-Datei-Felder werden\nin die Liste ctx.args gespeichert]
    PARSE --> WRITE{Datei-Segment:\nctx.writeFn aufrufen}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA oder Raw-Partition]
    FLASH_W & SD_W & FW_W --> NEXT[ctx.nextHandler aufrufen\nz. B. files_handler]
    NEXT --> RESP([JSON-Antwort an den Client])
```

### Upload-Status (`ESP3DUploadState`)

| Status | Bedeutung |
|-------|---------|
| `upload_start` | Erster Chunk für diese Datei — Ziel öffnen/erzeugen |
| `file_write` | Zwischenchunk — Daten anhängen |
| `upload_end` | Letzter Chunk — Ziel schließen/übernehmen |
| `upload_aborted` | Übertragungsfehler — verwerfen und aufräumen |

### Upload-Fehlercodes (`ESP3DUploadError`)

| Code | Bedeutung |
|------|---------|
| `no_error` | Erfolg |
| `authentication_failed` | Die Auth-Prüfung hat die Anfrage abgelehnt |
| `file_create_failed` | Die Zieldatei konnte nicht erstellt werden |
| `write_failed` | Schreib-E/A-Fehler |
| `not_enough_space` | Dateisystem voll |
| `start_update_failed` | OTA `esp_ota_begin` fehlgeschlagen |
| `mount_sd_failed` | SD-Karte nicht zugreifbar |
| `memory_allocation` | `malloc` gab null zurück |
| `access_denied` | Streaming aktiv — Schreiben blockiert |
| `wrong_size` | Abweichende Upload-Größe |
| `update_failed` | OTA `esp_ota_end` oder Validierung fehlgeschlagen |

Fehler werden als `ERROR:<code>:<message>\n` über den WebUI-WebSocket via `pushError()` gesendet, was `esp3dWsWebUiService.pushText()` aufruft: wie bei der Stream-Ausgabe wird die Session jedes Empfängers geprüft, bevor er den Text erhält (siehe [websocket_server.md](websocket_server.md)).

### Statische Upload-Kontexte

Vier `PostUploadContext`-Instanzen sind als `static` Member von `ESP3DHttpService` deklariert:

| Kontext | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

Das `writeFn = NULL` im Login-Kontext bedeutet, dass keine Dateidaten geschrieben werden; nur die `args`-Liste (Felder SUBMIT, USER, PASSWORD) wird befüllt, damit `getAuthenticationLevel()` sie auswerten kann.

---

## Datei-Auslieferung (`streamFile`)

Wird von `root_get_handler` und `files_handler` verwendet, um statische Inhalte aus dem Flash-Speicher auszuliefern.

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

`StreamFileGlobalFsGuard` ist ein RAII-Wrapper (anonymer Namespace), der sicherstellt, dass `globalFs.releaseFS()` auf jedem Ausführungspfad aufgerufen wird, einschließlich der vorzeitigen Rückkehr während der Schleife zum chunkierten Senden.

**Priorität der komprimierten Varianten:**
1. `.br` (Brotli) — wird nur über HTTPS ausgeliefert (`_is_https`-Flag), da Browser `Accept-Encoding: br` nur bei sicheren Verbindungen ankündigen.
2. `.gz` (Gzip) — wird ausgeliefert, wenn verfügbar, sowohl über HTTP als auch über HTTPS.
3. Einfache Datei — Fallback.

> **PSRAM-Boards** — `_chunk` wird in SPIRAM mit `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)` alloziert. Auf Boards ohne PSRAM ist es ein statisches `.bss`-Array. `STREAM_CHUNK_SIZE` ist pro Board in `boards/*/components/bsp/tasks_def.h` definiert.

---

## PSRAM-WebUI-Cache (`ESP3DWebUiPsramCache`)

Ist nur aktiv, wenn `ESP3D_PSRAM_FEATURE` definiert ist. Lädt die überwiegend schreibgeschützten WebUI-Assets beim Start des HTTP-Dienstes aus dem Flash-Speicher in den SPIRAM, damit sie ausgeliefert werden können, ohne den Flash-Bus zu berühren, während ein G-code-Stream läuft (siehe [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)).

### Gecachte Asset-Muster

| Asset-Typ | Durchsuchte Pfade | Namensfilter |
|------------|-------------------|-------------|
| Hauptseite | `<mp>/` | `index.html[.gz]` |
| Einstellungen | `<mp>/` | `preferences.json[.gz]` |
| Designs | `<mp>/themes/` und `<mp>/` | `theme-*` |
| Erweiterungen | `<mp>/extensions/` und `<mp>/` | `esp3dext-*/` (gesamter Teilbaum, ungefiltert) |
| Sprachpakete | `<mp>/languages/` und `<mp>/` | `lang-*.json[.gz]` |

Unterverzeichnisse von Erweiterungen (`esp3dext-<name>/`) werden vollständig gecacht — einschließlich verschachtelter `assets/`-Ordner — über `_scanDir(..., recurse=true)`.

### Lebenszyklus des Cache

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as SPIRAM-Heap

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear() - heap_caps_free für alle Einträge
    CACHE->>FS: accessFS(mount_point)
    loop Für jeden potenziellen Pfad / jedes Muster
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: Bei jeder GET-Anfrage für einen gecachten Pfad:
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: _entries durchsuchen (.gz bevorzugt gegenüber unkomprimierter Datei)
    alt Cache-Treffer
        CACHE->>HS: httpd_resp_send aus SPIRAM
        CACHE-->>HS: return true
    else Cache-Miss
        CACHE-->>HS: return false - der Aufrufer greift auf den Flash-Speicher zurück
    end
```

Ein Cache-Treffer wird in einem Schritt mit `httpd_resp_send()` gesendet, das `Content-Length` aus der Puffergröße setzt. Es verwendet nicht `sendBufferChunked()`: Chunk-Framing und ein `Content-Length`-Header in derselben Antwort sind unzulässig (RFC 9112).

### Threadsicherheit

Der Cache wird vom httpd-Task und von den Tasks geteilt, die in das Flash-Dateisystem schreiben, daher ist seine Eintragsliste durch ein `pthread_mutex_t` geschützt (initialisiert im Konstruktor, zur Zeit der statischen Initialisierung, vor `app_main()`):

- `tryServe()` sucht den Eintrag unter der Sperre, erhöht seinen Zähler `in_use` und kopiert Datenzeiger und Größe, anschließend **gibt es die Sperre frei, bevor die Netzwerkübertragung erfolgt**. Nach dem Senden nimmt es die Sperre wieder auf, findet den Eintrag anhand seines Datenzeigers und dekrementiert `in_use`.
- `rebuild()`, `_clear()` und `invalidate()` geben einen Puffer nur frei, wenn `in_use == 0`. Ein Eintrag, der gerade gesendet wird, wird lediglich gelöst (`removed = true`, Pfad geleert); `tryServe()` gibt den Puffer frei, wenn seine Übertragung endet. `_purgeDetached()` entfernt anschließend Einträge, deren Puffer freigegeben wurde.
- `entryCount()` / `totalBytes()` lesen ohne die Sperre (nur Telemetrie).

### Den Cache aktuell halten

| Auslöser | Aufruf |
|---------|------|
| `begin()` | `rebuild()` (vor `httpd_start()`) |
| Upload auf den Flash (`/files` POST, `upload_end`) | `rebuild()` |
| WebDAV PUT, DELETE, MKCOL, MOVE, COPY auf dem Flash (Erfolg) | `rebuild()` |
| Ende des Datei-Uploads über WebSocket (`esp3d_ws_data_service.cpp`) | `invalidate(full_path)` |
| `preferences.json` wird von `ESP3DJsonSettings` geschrieben oder erstellt | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` verwirft einen Eintrag und verwendet dieselbe Pfad-Konvention wie `tryServe()` (zum Beispiel `/fs/preferences.json`). Ist der Pfad nicht im Cache oder der Cache leer (Funktion deaktiviert, kein PSRAM), ist es ein ungefährlicher No-op; aufgerufen werden kann es aus jedem Task.

---

## Flash-Datei-Handler (`/files`)

Implementiert in `handlers/flash/esp3d_files.cpp`. Beantwortet GET (Verzeichnisliste + Dateioperationen) und POST (Datei-Upload über `post_multipart_handler`).

### GET `/files` — Format der JSON-Antwort

Abfrageparameter: `path` (URL-dekodiert), `action` (`delete` / `deletedir` / `createdir`), `filename`.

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

- Verzeichnisse verwenden immer `"size": "-1"`.
- Das Feld `time` wird nur enthalten sein, wenn `ESP3D_TIMESTAMP_FEATURE` definiert ist.
- **Streichen des Mount-Präfixes**: Der Handler normalisiert Pfade wie `/fs/fs/…` (doppeltes Mount-Präfix aus einigen WebUI-Versionen), bevor ein Dateisystemaufruf erfolgt. Alle wiederholten Vorkommen des Präfixes des Flash-Mountpunkts werden entfernt, bis keines mehr vorhanden ist.

---

## SD-Karten-Datei-Handler (`/sdfiles`)

Implementiert in `handlers/sd/esp3d_sdfiles.cpp`. Strukturell identisch mit dem Flash-Handler, arbeitet aber auf dem Singleton `sd` (`ESP3DSD`) anstelle von `flashFs`. Abgesichert durch `ESP3D_SD_CARD_FEATURE`.

Die Meldung des freien Speichers verwendet `uint64_t` anstelle von `size_t`, um große SD-Karten zu unterstützen, die 4 GB überschreiten.

---

## WebDAV-Handler (`/webdav/?*`)

Implementiert über `handlers/webdav/` verteilt. Abgesichert durch `ESP3D_WEBDAV_SERVICES_FEATURE`. Arbeitet auf `globalFs`, sodass er über die globale Dateisystemabstraktion sowohl Flash als auch die SD-Karte abdeckt (siehe [filesystem.md](filesystem.md)).

### Unterstützte Methoden

| HTTP-Methode | Handler | Semantik |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | Eine Datei herunterladen |
| `PUT` | `webdav_put_handler` | Eine Datei hochladen / überschreiben |
| `DELETE` | `webdav_delete_handler` | Datei oder leeres Verzeichnis löschen |
| `MKCOL` | `webdav_mkcol_handler` | Ein Verzeichnis erstellen |
| `PROPFIND` | `webdav_propfind_handler` | Eigenschaften auflisten (`Depth: 0` oder `Depth: 1`) |
| `PROPPATCH` | `webdav_proppatch_handler` | Stub für Aktualisierung von Eigenschaften (gibt 200 zurück) |
| `OPTIONS` | `webdav_options_handler` | Erlaubte Methoden bekannt geben |
| `HEAD` | `webdav_head_handler` | Datei-Metadaten ohne Body |
| `MOVE` | `webdav_move_handler` | Umbenennen / verschieben |
| `COPY` | `webdav_copy_handler` | Eine Datei kopieren |
| `LOCK` | `webdav_lock_handler` | Advisory-Lock (Stub für Clients, die es benötigen) |
| `UNLOCK` | `webdav_unlock_handler` | Ein Advisory-Lock freigeben |

### Protokoll-Härtung (a14)

| Handler | Verhalten |
|---------|----------|
| `GET` | Kein manuelles `Content-Length`: Die Datei wird mit `httpd_resp_send_chunk()` gestreamt, daher rahmt der httpd die Antwort als `Transfer-Encoding: chunked` ein. Beide Header zusammen sind unzulässig (RFC 9112), und strenge WebDAV-Clients kürzen die Datei ab oder weisen sie zurück. |
| `HEAD` | Erfolg: `httpd_resp_send(req, NULL, file_size)`, daher sendet der httpd `Content-Length` mit leerem Body (RFC 9110). Fehler werden mit leerer Nachricht gesendet, da eine HEAD-Antwort keinen Body enthalten darf. |
| `PUT` | `Content-Length` wird mit `strtoull()` gelesen und vollständig validiert (nicht mit `atoi()`, das ungültige Werte akzeptiert und oberhalb von `INT_MAX` überläuft). Ein fehlender oder ungültiger Wert wird mit **411 Length Required** beantwortet, statt stillschweigend eine leere Datei anzulegen. Der Body wird nicht abgelesen; die WebDAV-Header enthalten `Connection: close`, daher schließt der Socket nach der Antwort. |
| `COPY` | Wird mit **403** abgelehnt, wenn Quelle und Ziel der gleiche Pfad sind (bei `Overwrite: T` würde das mit `w` geöffnete Ziel die gerade gelesene Quelle abschneiden). Der freie Speicher wird auf dem **Ziel**-Datenträger geprüft, was das andere Dateisystem sein kann (Flash vs. SD). |
| `MOVE` | Wird mit **403** abgelehnt, wenn Quelle und Ziel der gleiche Pfad sind (der Überschreibschritt würde die Quelle löschen, bevor umbenannt wird). |
| `PROPFIND` | Der angeforderte Pfad durchläuft, wie bei den anderen Handlern, den gemeinsamen Helper `esp3d_webdav_vfs_path_from_req_uri()`: Er dekodiert die URI und weist Path-Traversal (`..`, Backslash) ab, indem er einen leeren Pfad zurückgibt, was mit 400 beantwortet wird. |

Gleiche-Pfad-Prüfungen verwenden `strcasecmp()`, da FAT nicht zwischen Groß- und Kleinschreibung unterscheidet. `http_send_response()` kennt jetzt den Status 411.

### Behandlung von PROPFIND-Depth

`Depth: 1` bei einem Verzeichnis erzeugt pro direkt enthaltenem Eintrag ein `<D:response>`-XML-Element, das über `globalFs.readdir()` ermittelt wird. Unendliche Tiefe oder jeder Wert ungleich `0` / `1` wird auf `1` begrenzt. Jedes Element enthält `getlastmodified`, `creationdate`, `resourcetype`, `getcontentlength` (nur bei Dateien) und `displayname`.

WebDAV kann zur Laufzeit ohne Neustart des Servers über `webdavActive(fromSettings=true)` umgeschaltet werden, wodurch der NVS-Schlüssel `esp3d_webdav_on` erneut gelesen wird.

### PROPFIND-Antwortablauf

```mermaid
sequenceDiagram
    participant Client as WebDAV-Client
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: webdavActive()-Prüfung
    HS->>HS: getAuthenticationLevel-Prüfung
    HS->>HS: _clearPayload (PROPFIND-XML-Body verwerfen)
    HS->>HS: Depth-Header parsen, infinity auf 1 begrenzen
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat (Verzeichnis)
    HS->>Client: 207 Multi-Status + XML-Header
    HS->>Client: Response-Element für /themes/ selbst
    HS->>GFS: opendir("/themes/")
    loop Jeder Verzeichniseintrag
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: Response-Element (Übertragung in Chunks)
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: XML-Footer + abschließender Null-Chunk
```

---

## Unterstützung für HTTPS / TLS

Abgesichert durch `ESP3D_HTTPS_FEATURE`. Verwendet `esp_https_server` aufbauend auf mbedTLS.

### Laden der Zertifikate (`_loadCerts`)

```mermaid
flowchart TD
    LC([_loadCerts aufgerufen]) --> FREE[_freeCerts - gibt alle\nzuvor geladenen Puffer frei]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- Fehler --> NHTTP([return false → HTTP-Fallback])
    ACC -- ok --> ST{stat server.crt\nund server.key prüfen}
    ST -- nicht vorhanden --> REL[releaseFS] --> NHTTP
    ST -- gefunden --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(Größe + 1 für den Nullterminator)"]
    ALLOC -- Fehler --> FERR[_freeCerts, releaseFS] --> NHTTP
    ALLOC -- OK --> READ[fread cert buffer\nfread key buffer]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([return true → HTTPS-Server])
```

- Die Zertifikate werden für die gesamte Lebensdauer der Serverinstanz in SPIRAM gespeichert.
- Das `+1`-Nullterminator wird vom PEM-Parser von mbedTLS benötigt.
- Wird beim Start kein Zertifikat gefunden, fällt der Server auf reines HTTP zurück, damit der Benutzer ein Zertifikat über die WebUI hochladen kann, ohne eine serielle Verbindung zu benötigen.
- Bei `end()` oder einem Startfehler gibt `_freeCerts()` immer beide Puffer frei, um Lecks bei `begin()`-Wiederholungen zu verhindern.

### HTTPS-Antwort-Header

| Header | Wert | Zweck |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS — der Browser wertet künftige HTTP-Anfragen automatisch auf TLS um |
| `Content-Security-Policy` | `upgrade-insecure-requests` | WebUI-Teil-Anfragen (XHR, WebSocket) werden stillschweigend auf TLS umgestellt |

---

## WebSocket-Integration

Der HTTP-Dienst fungiert als **Transportschicht** für WebSocket-Verbindungen. Er besitzt den `httpd`-Server-Handle; die WebSocket-Dienste (siehe [websocket_server.md](websocket_server.md)) besitzen den Client-Zustand.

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

    Browser->>HS: TCP close (socketFd N)
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → Socket klassifizieren
    HS->>WS_UI: onClose(N), wenn WS oder dem WebUI-Service bekannt
    HS->>WS_DATA: onClose(N), wenn WS oder dem wsdata-Service bekannt
    Note right of HS: Einfache HTTP-Verbindungen werden NICHT weitergeleitet.\nDer Schutz gegen die Wiederverwendung von Dateideskriptoren verhindert\nfälschlicherweise gemeldete Sitzungsabbrüche.
```

Die Klassifizierung des Socket-Typs (`httpd_ws_get_fd_info` + Prüfung der Client-Registrierung jedes Dienstes) verhindert, dass `close_fn`-Ereignisse von reinem HTTP an WebSocket-Dienste weitergeleitet werden. Das ist wichtig, weil das `httpd` Datei-Deskriptoren wiederverwendet: Eine neue HTTP-Verbindung kann denselben fd erhalten wie ein kürzlich geschlossener WebSocket.

---

## Schutz bei aktivem Streaming

`isStreamingActive()` fragt `gcodeHostService.getState()` ab und gibt `true` zurück, wenn sich ein G-code-Stream im Zustand `processing` befindet.

**Auswirkung auf HTTP-Handler:**
- **Schreibvorgänge auf Flash und SD werden sofort abgelehnt** (nicht in die Warteschlange gestellt oder verschoben), indem `ESP3DUploadError::access_denied` zurückgegeben wird. Dies verhindert Konflikte zwischen dem HTTP-Upload-I/O und der G-code-Streaming-Aufgabe auf dem gemeinsamen Flash-/SD-Bus.
- **Lesevorgänge für Dateien** statischer WebUI-Inhalte werden aus dem PSRAM-Cache bereitgestellt (wenn `ESP3D_PSRAM_FEATURE` aktiv ist) und umgehen den Flash-Bus vollständig.

---

## Gemeinsame Hilfsfunktionen für Antworten

Alle Handler nutzen diese Hilfsfunktionen auf `ESP3DHttpService`:

| Methode | Beschreibung |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | Setzt die Antwort-Header `User-Agent` und `Host`; fügt bei HTTPS HSTS + CSP hinzu |
| `sendStringChunk(req, str, autoClose)` | Sendet einen null-terminierten String als ein chunked-Antwortsegment |
| `sendBinaryChunk(req, data, len, autoClose)` | Sendet einen rohen Binärpuffer als ein chunked-Segment |
| `sendBufferChunked(req, data, len)` | Zerlegt einen großen Puffer in Chunks von `STREAM_CHUNK_SIZE` mit `taskYIELD` zwischen den einzelnen Chunks |
| `hasArg(req, name)` / `getArg(req, name)` | Liest Formularfelder, die in die aktive Liste `PostUploadContext::args` geparst wurden |
| `pushError(errcode, msg)` | Sendet `ERROR:<code>:<msg>\n` über das WebUI-WebSocket |
| `getBoundaryString(req)` | Extrahiert die MIME-Grenze aus dem Header `Content-Type` mithilfe eines statischen Puffers fester Größe |
| `streamFile(path, req)` | Stellt eine Datei aus dem Flash bereit, bevorzugt PSRAM-Cache, dann `.br`, dann `.gz`, dann unkomprimiert |

---

## Vollständiges Beispiel für die Anfrageverarbeitung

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
    HS->>HS: Query-String parsen (path, action, filename)
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → total, used
    HS->>FS: opendir("/")
    loop Jeder Verzeichniseintrag
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(JSON-Fragment)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(JSON-Footer)
    httpd->>httpd: send_chunk(NULL, 0) - chunked-Übertragung beenden
    httpd-->>Client: 200 OK + JSON-Body
```

## Build-Konfiguration

### Feature-Flags

| CMake-Option | Wenn aktiviert |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | Registriert `/ws`; startet `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | Registriert `/wsdata`; startet `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | Registriert 12 WebDAV-Handler; aktiviert die Übereinstimmung von URIs mit Platzhaltern |
| `ESP3D_SD_CARD_FEATURE` | Registriert `/sdfiles` (GET + POST) |
| `ESP3D_UPDATE_FEATURE` | Registriert POST `/updatefw`; stellt `setUpdateTargetPartition()` bereit |
| `ESP3D_HTTPS_FEATURE` | Verwendet `esp_https_server`; aktiviert das Laden von Zertifikaten + Sicherheits-Header |
| `ESP3D_SSDP_FEATURE` | Registriert GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | Registriert GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | Aktiviert den SPIRAM-`_chunk`-Puffer und `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | Aktiviert die Sitzungsverwaltung, Basic Auth und die Cookie-Behandlung |
| `ESP3D_TIMESTAMP_FEATURE` | Ergänzt das Feld `"time"` in den JSON-Antworten der Dateiliste |

### Anforderungen an sdkconfig

| Konfigurationsschlüssel | Minimum | Begründung |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | muss `y` sein, wenn WebUI oder WS-Daten aktiviert sind | Unterstützung für WebSocket-Upgrades in `httpd` |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | ≥ 1024, wenn `WEBUI_SERVER_FEATURE` aktiviert ist | WS-Upgrade-Header (Origin, Sec-WebSocket-Key usw.) |

Beide Einschränkungen werden zur Compile-Zeit mit `#error`-Direktiven erzwungen.

### Bei `begin()` gelesene NVS-Einstellungen

| Einstellungsindex | Typ | Zweck |
|---------------|------|---------|
| `esp3d_http_on` | byte (`ESP3DState`) | HTTP-Dienst aktivieren / deaktivieren |
| `esp3d_http_port` | uint32 | Port, auf dem HTTP lauscht (Standard 80) |
| `esp3d_https_port` | uint32 | Port, auf dem HTTPS lauscht (Standard 443) |
| `esp3d_webdav_on` | byte (`ESP3DState`) | WebDAV aktivieren / deaktivieren (zur Laufzeit lesbar über `webdavActive(true)`) |
| `esp3d_ws_on` | byte (`ESP3DState`) | den Daten-WebSocket-Server aktivieren / deaktivieren |

---

## Speicheraspekte

> Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für das vollständige Fragmentierungs-Playbook.

| Ressource | Größe / Allokationsstrategie |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` Bytes — statisch in `.bss` (ohne PSRAM) oder in SPIRAM (mit PSRAM). Ein einzelner Puffer, der für alle Datei-Streams wiederverwendet wird. Wird während des Betriebs nie neu allokiert. |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` — wird pro Anfrage befüllt und zwischen den Uploads geleert. Enthält nur kleine Textfelder. |
| Puffer für TLS-Zertifikat + Schlüssel | SPIRAM-Allokationen mit der Größe des Datei-Inhalts `+1` Byte. Allokieren in `_loadCerts()`, freigegeben in `_freeCerts()` (aufgerufen von `end()` und bei jedem Startfehler). |
| PSRAM-Cache-Einträge | Jeder `CacheEntry::data` ist eine einzelne SPIRAM-Allokation. Ein Allokationsfehler für eine einzelne Datei wird protokolliert und die Datei übersprungen; der Cache degradiert kontrolliert, anstatt abzubrechen. |
| WebDAV-`response_body` | Wird pro PROPFIND-Eintrag als `std::string` aufgebaut und sofort als Chunk gesendet. Die Spitzenallokation ist proportional zu einem Verzeichniseintrag, nicht zur vollständigen Liste. |

---

## Abhängigkeiten

| Modul | Beziehung |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` startet und stoppt den HTTP-Dienst, wenn WiFi verbunden wird oder die Verbindung getrennt wird |
| [wifi.md](wifi.md) | `esp3dWifiClient.getLocalIpString()` wird zum Befüllen des Response-Headers `Host` verwendet |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` und `esp3dWsServerDataService` nutzen den `httpd`-Server-Handle, der diesem Modul gehört |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` verwaltet die Sitzungsdatensätze und die Zugangsprüfung für alle authentifizierten Endpunkte |
| [filesystem.md](filesystem.md) | `globalFs`, `flashFs` und `sd` stellen alle Datei-I/O für die Handler und den PSRAM-Cache bereit |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` liefert die Sperre für einen aktiven Stream, die Flash-/SD-Schreibvorgänge schützt |
| [ssdp.md](ssdp.md) | `description_xml_handler` erzeugt die SSDP-Gerätebeschreibung als XML |
| [mdns.md](mdns.md) | Unabhängig auf der Netzwerkebene registriert; der HTTP-Dienst interagiert nicht direkt mit mDNS |
| [settings.md](settings.md) | In NVS gespeicherte Portnummern, Aktivierungs-Flags und Laufzeit-Schalter (WebDAV, WS) |


## Design-Dokumente (Repository)

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
