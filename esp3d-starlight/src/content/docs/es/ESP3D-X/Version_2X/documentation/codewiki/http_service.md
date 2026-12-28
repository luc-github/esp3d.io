---
title: "Módulo del servicio HTTP"
---

# Módulo del servicio HTTP

## Introducción

El módulo del servicio HTTP (`main/modules/http/`) es la puerta de enlace principal de acceso remoto del firmware. Aloja una única instancia del servidor `httpd` de ESP-IDF que sirve de forma simultánea la WebUI integrada, expone una API de comandos/archivos de estilo REST, gestiona cargas de archivos multipart, actualiza las conexiones a WebSocket e implementa opcionalmente el protocolo WebDAV, todo ello en un único puerto TCP mediante HTTP sin cifrar o TLS (HTTPS).

El módulo es **dependiente de la red**: lo inicia [`ESP3DNetworkServices`](network.md) solo después de que la pila WiFi esté lista, y se detiene limpiamente cuando la red desaparece. Se **compila de forma condicional**: la mayoría de los subsistemas (HTTPS, tarjeta SD, WebDAV, WebSocket, autenticación, caché de PSRAM, cámara, SSDP) están condicionados a las marcas de funcionalidad de `CMakeLists.txt`, que se validan con `cmake/sanity_check.cmake`.

> ⚠️ **Restricción de SKU** — El servicio HTTP y `SOCKET_CLIENT_SERVICE` son mutuamente excluyentes en la compilación predeterminada (CNC-over-WiFi TCP bloquea la WebUI). Consulte `cmake/sanity_check.cmake` y [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md).

---

## Descripción general de la arquitectura

```mermaid
graph TD
    subgraph Network_Layer["Capa de red"]
        NW[ESP3DNetwork]
        NWS[ESP3DNetworkServices]
    end

    subgraph HTTP_Service["Servicio HTTP (puerto 80 / 443)"]
        HS[ESP3DHttpService\nesp3dHttpService]
        CACHE[ESP3DWebUiPsramCache\nwebUiPsramCache\nsolo PSRAM_FEATURE]
    end

    subgraph URI_Handlers["Manejadores de URI (registrados en begin())"]
        H_ROOT["GET /"]
        H_CMD["GET /command"]
        H_CFG["GET /config"]
        H_FAV["GET /favicon.ico"]
        H_LOGIN["POST /login"]
        H_FILES["GET|POST /files\n(grabación del FS)"]
        H_SD["GET|POST /sdfiles\nSD_CARD_FEATURE"]
        H_UPD["POST /updatefw\nUPDATE_FEATURE"]
        H_WS_UI["GET /ws ↑WS\nWEBUI_SERVER_FEATURE"]
        H_WS_DATA["GET /wsdata ↑WS\nWS_SERVER_FEATURE"]
        H_WEBDAV["ANY /webdav/?*\n12 métodos\nWEBDAV_FEATURE"]
        H_SSDP["GET /description.xml\nSSDP_FEATURE"]
        H_SNAP["GET /snap\nCAMERA_FEATURE"]
        H_404["Manejador 404"]
    end

    subgraph Downstream_Services["Servicios descendentes"]
        WS_UI[ESP3DWebUiService\nWebUI WebSocket]
        WS_DATA[ESP3DWsDataService\nData WebSocket]
        AUTH[ESP3DAuthenticationService]
        GFS[ESP3DGlobalFileSystem]
        FLASH[ESP3DFlash]
        SD[ESP3DSD]
        GCODE[ESP3DGCodeHostService]
    end

    NW --> NWS
    NWS -->|"begin() cuando WiFi esté listo"| HS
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

## Relaciones entre componentes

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

    ESP3DHttpService "1" --> "4" PostUploadContext : posee (estático)
    ESP3DHttpService ..> ESP3DWebUiPsramCache : usa (PSRAM_FEATURE)
    ESP3DHttpService ..> StreamFileGlobalFsGuard : crea en streamFile()
    ESP3DWebUiPsramCache "1" --> "0..*" CacheEntry : contiene
```

## Estructura de archivos del módulo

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

## Ciclo de vida

### Inicio (`begin()`)

```mermaid
flowchart TD
    A([begin llamado por\nESP3DNetworkServices]) --> B{¿HTTP habilitado\nen NVS?}
    B -- No --> Z([return true - no-op])
    B -- Sí --> C{¿PSRAM_FEATURE?\nAsignar _chunk en SPIRAM}
    C --> D[Leer el puerto HTTP de los ajustes de NVS]
    D --> E[Contar los manejadores de URI\nsegún las banderas de funciones]
    E --> RB{¿PSRAM_FEATURE?}
    RB -- Sí --> R[webUiPsramCache.rebuild\nantes de httpd_start]
    RB -- No --> F{¿HTTPS_FEATURE?}
    R --> F
    F -- Sí --> G[_loadCerts desde\n/fs/cert/server.crt + .key]
    G --> H{¿Certificados cargados?}
    H -- Sí --> I[httpd_ssl_start\nHTTPS en el puerto configurado]
    H -- No --> J[httpd_start\nHTTP de respaldo - permite cargar certificados]
    F -- No --> J
    I & J --> K{¿El servidor se inició correctamente?}
    K -- No --> ERR([registrar error, liberar certificados, return false])
    K -- Sí --> L[Registrar manejadores de URI\nsegún las banderas de funciones]
    L --> M{¿WEBUI_SERVER\nes una función?}
    M -- Sí --> N[esp3dWsWebUiService.begin]
    M -- No --> O{¿WS_SERVER\nes una función?}
    N --> O
    O -- Sí --> P[esp3dWsServerDataService.begin]
    O -- No --> S([_started = true, return true])
    P --> S
```

La caché de la PSRAM se reconstruye **antes** de `httpd_start()` y del registro de los manejadores: aún no se puede servir ninguna petición, por lo que `tryServe()` no puede recorrer la lista de entradas mientras `rebuild()` la modifica. La reconstrucción solo necesita el sistema de archivos flash; se realiza incluso si el servidor no llega a iniciarse (la caché queda simplemente lista para el siguiente `begin()`).

### Apagado (`end()`)

1. Detiene `esp3dWsWebUiService` y `esp3dWsServerDataService`.
2. Desregistra todos los manejadores de URI.
3. Llama a `httpd_ssl_stop` (HTTPS) o `httpd_stop` (HTTP) y libera los búferes del certificado y la clave TLS.
4. Limpia todas las sesiones de autenticación activas de WebUI (`clearSessions(ESP3DClientType::webui)`).
5. Restablece `_server = nullptr` y `_started = false`.

### Mantenimiento periódico (`handle()`)

Se llama desde `ESP3DNetworkServices::handle()` en cada tick del temporizador. Delega en `esp3dWsWebUiService.handle()` y `esp3dWsServerDataService.handle()` para la limpieza de clientes zombi.

---

## Mapa de rutas de URI

| URI | Método(s) | Protección de función | Manejador | Autenticación requerida |
|-----|-----------|---------------|---------|---------------|
| `/` | GET | siempre | `root_get_handler` | No |
| `/favicon.ico` | GET | siempre | `favicon_ico_handler` | No |
| `/command` | GET | siempre | `command_handler` | Sí |
| `/config` | GET | siempre | `config_handler` | No |
| `/files` | GET | siempre | `files_handler` | Sí |
| `/files` | POST | siempre | `post_multipart_handler` → subida a flash | Sí |
| `/login` | POST | siempre | `post_multipart_handler` → `login_handler` | No |
| `/sdfiles` | GET | `ESP3D_SD_CARD_FEATURE` | `sdfiles_handler` | Sí |
| `/sdfiles` | POST | `ESP3D_SD_CARD_FEATURE` | `post_multipart_handler` → subida a SD | Sí |
| `/updatefw` | POST | `ESP3D_UPDATE_FEATURE` | `post_multipart_handler` → escritura de FW/partición | Administrador |
| `/ws` | GET ↑WS | `ESP3D_WEBUI_SERVER_FEATURE` | `websocket_webui_handler` | No |
| `/wsdata` | GET ↑WS | `ESP3D_WS_SERVER_SERVICE_FEATURE` | `websocket_data_handler` | No |
| `/snap` | GET | `ESP3D_CAMERA_FEATURE` | `snap_handler` | Sí |
| `/description.xml` | GET | `ESP3D_SSDP_FEATURE` | `description_xml_handler` | No |
| `/webdav/?*` | GET, PUT, DELETE, MKCOL, PROPFIND, OPTIONS, HEAD, MOVE, COPY, LOCK, UNLOCK, PROPPATCH | `ESP3D_WEBDAV_SERVICES_FEATURE` | `webdav_*_handler` | Sí |
| *(captura todo)* | cualquiera | siempre | `file_not_found_handler` (404) | No |

> **Comandos en tiempo real de `/command` (a14).** La decisión de tiempo real se toma en la recepción, en `command_handler` (`handlers/esp3d_command.cpp`). El navegador codifica el parámetro en UTF-8, por lo que un byte en tiempo real `0x80`–`0xA4` llega como `%C2%xx`: cuando el comando completo es exactamente ese par (`esp3d_rx_is_utf8_realtime_pair()`), se elimina el `0xC2`. Un comando de exactamente un byte para el que `esp3d_rx_is_line_start_realtime()` es verdadero se envía como un mensaje en tiempo real de alta prioridad, sin más (sin `\n`), evitando la cola del host de gcode. Cualquier cosa más larga es una línea normal. Misma regla que en la ruta de WebSocket ([websocket_server.md](websocket_server.md), "Text frame accumulation").

> WebDAV utiliza la coincidencia de URI `httpd_uri_match_wildcard`. Cuando `ESP3D_WEBDAV_SERVICES_FEATURE` está desactivado, se utiliza el modo de coincidencia exacta para evitar interferencias con la selección de ruta de WebSocket en algunas compilaciones de IDF.

---

## Flujo de autenticación

La autenticación es totalmente opcional en tiempo de compilación (`ESP3D_AUTHENTICATION_FEATURE`). Cuando está desactivada, todas las peticiones se tratan como `admin`.

Se definen tres niveles en `esp3d_authentication_types.h`:
- `guest` — sin autenticar
- `user` — protegido por contraseña, con privilegios reducidos
- `admin` — acceso completo

### Orden de resolución de niveles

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

Las sesiones se almacenan en `ESP3DAuthenticationService` (consulte [authentication.md](authentication.md)). Los IDs de sesión son cadenas de 24 caracteres derivadas de la IP del cliente y del ID del socket. Las cookies utilizan los atributos `HttpOnly; SameSite=Strict`.

> ⚠️ **Cabeceras de seguridad HTTPS** — Al ejecutarse sobre TLS, se añaden `Strict-Transport-Security` (`max-age=31536000`) y `Content-Security-Policy: upgrade-insecure-requests` a todas las respuestas. La cabecera CSP hace que el navegador actualice de forma transparente `ws://` → `wss://` para todas las subpeticiones emitidas por el JS de la WebUI, incluidas las conexiones WebSocket construidas a partir de la IP del host sin un prefijo de esquema.

---

## Pipeline de subida

Todas las subidas de archivos (flash, SD, firmware) comparten un único punto de entrada `post_multipart_handler`. El destino se selecciona mediante el `PostUploadContext` almacenado en `httpd_uri_t::user_ctx`.

```mermaid
flowchart TD
    C([Llega una solicitud POST]) --> PM[post_multipart_handler]
    PM --> CTX{user_ctx =\nPostUploadContext ptr}
    CTX --> BS[getBoundaryString desde\nla cabecera Content-Type]
    BS --> LOOP[Leer fragmentos multipart\nmediante httpd_req_recv]
    LOOP --> PARSE[Analizar boundary,\ncabeceras y segmentos del cuerpo]
    PARSE --> ARGS[Campos que no son archivos\nalmacenados en la lista ctx.args]
    PARSE --> WRITE{Segmento de archivo:\nllamar a ctx.writeFn}
    WRITE --> FLASH_W[upload_to_flash_handler\nflashFs.write]
    WRITE --> SD_W[upload_to_sd_handler\nsd.write]
    WRITE --> FW_W[upload_to_updatefw_handler\nOTA o partición raw]
    FLASH_W & SD_W & FW_W --> NEXT[llamar a ctx.nextHandler\np. ej. files_handler]
    NEXT --> RESP([Respuesta JSON al cliente])
```

### Estados de subida (`ESP3DUploadState`)

| Estado | Significado |
|-------|---------|
| `upload_start` | Primer fragmento de este archivo — abrir/crear el destino |
| `file_write` | Fragmento intermedio — añadir datos |
| `upload_end` | Último fragmento — cerrar/confirmar el destino |
| `upload_aborted` | Error de transporte — descartar y limpiar |

### Códigos de error de subida (`ESP3DUploadError`)

| Código | Significado |
|------|---------|
| `no_error` | Éxito |
| `authentication_failed` | La comprobación de autenticación rechazó la solicitud |
| `file_create_failed` | No se pudo crear el archivo de destino |
| `write_failed` | Error de E/S de escritura |
| `not_enough_space` | Sistema de archivos lleno |
| `start_update_failed` | Falló `esp_ota_begin` de OTA |
| `mount_sd_failed` | La tarjeta SD no es accesible |
| `memory_allocation` | `malloc` devolvió null |
| `access_denied` | Streaming activo — escrituras bloqueadas |
| `wrong_size` | El tamaño subido no coincide |
| `update_failed` | Falló `esp_ota_end` de OTA o la validación |

Los errores se envían como `ERROR:<code>:<message>\n` a través del WebSocket de WebUI mediante `pushError()`, que llama a `esp3dWsWebUiService.pushText()`: igual que en la salida del stream, se comprueba la sesión de cada destinatario antes de que reciba el texto (consulte [websocket_server.md](websocket_server.md)).

### Contextos de subida estáticos

Cuatro instancias de `PostUploadContext` se declaran como miembros `static` de `ESP3DHttpService`:

| Contexto | URI | writeFn | nextHandler |
|---------|-----|---------|-------------|
| `_post_files_upload_ctx` | POST `/files` | `upload_to_flash_handler` | `files_handler` |
| `_post_sdfiles_upload_ctx` | POST `/sdfiles` | `upload_to_sd_handler` | `sdfiles_handler` |
| `_post_updatefw_upload_ctx` | POST `/updatefw` | `upload_to_updatefw_handler` | `updatefw_handler` |
| `_post_login_ctx` | POST `/login` | `NULL` | `login_handler` |

El `writeFn = NULL` en el contexto de inicio de sesión significa que no se escriben datos de archivo; solo se rellena la lista `args` (campos SUBMIT, USER, PASSWORD) para que la consuma `getAuthenticationLevel()`.

---

## Servicio de archivos (`streamFile`)

Utilizado por `root_get_handler` y `files_handler` para servir contenido estático desde la memoria flash.

```mermaid
flowchart TD
    SF([Se llamó a streamFile]) --> PATH{¿Se proporcionó el\nargumento path?}
    PATH -- Sí --> DIRECT[Usar la ruta directamente]
    PATH -- No --> QS[Decodificar la cadena de consulta\nde URL a nombre de archivo]
    DIRECT & QS --> PSRAM{¿PSRAM_FEATURE?\ntryServe desde la caché}
    PSRAM -- Acierto en la caché --> CACHED([Enviar desde SPIRAM\ndevolver ESP_OK])
    PSRAM -- Fallo --> GUARD[StreamFileGlobalFsGuard\nglobalFs.accessFS]
    GUARD --> EXISTS{Sondear las variantes comprimidas}
    EXISTS -- .br existe y HTTPS --> BR[Abrir archivo .br\nContent-Encoding: br]
    EXISTS -- .gz existe --> GZ[Abrir archivo .gz\nContent-Encoding: gzip]
    EXISTS -- solo sin comprimir --> PLAIN[Abrir archivo sin comprimir]
    BR & GZ & PLAIN --> MIME[Establecer Content-Type\nsegún la extensión del archivo]
    MIME --> STREAM[Bucle de fread en trozos de STREAM_CHUNK_SIZE\nhttpd_resp_send_chunk\n+ taskYIELD entre fragmentos]
    STREAM --> DONE([Enviar el fragmento nulo de terminación])
    GUARD -->|destructor| REL[globalFs.releaseFS]
```

`StreamFileGlobalFsGuard` es un envoltorio RAII (namespace anónimo) que garantiza que se llame a `globalFs.releaseFS()` en todas las rutas de salida, incluidos los retornos anticipados durante el bucle de envío por fragmentos.

**Prioridad de las variantes comprimidas:**
1. `.br` (Brotli): se sirve solo por HTTPS (indicador `_is_https`), ya que los navegadores solo anuncian `Accept-Encoding: br` en conexiones seguras.
2. `.gz` (Gzip): se sirve cuando está disponible, tanto por HTTP como por HTTPS.
3. Archivo sin comprimir: alternativa.

> **Placas con PSRAM** — `_chunk` se asigna en SPIRAM mediante `heap_caps_malloc(STREAM_CHUNK_SIZE, MALLOC_CAP_SPIRAM)`. En placas sin PSRAM es una matriz estática `.bss`. `STREAM_CHUNK_SIZE` se define por placa en `boards/*/components/bsp/tasks_def.h`.

---

## Caché de PSRAM de WebUI (`ESP3DWebUiPsramCache`)

Activo solo cuando `ESP3D_PSRAM_FEATURE` está definido. Precarga los recursos de WebUI de lectura predominante desde la memoria flash en SPIRAM al iniciar el servicio HTTP, de modo que puedan servirse sin tocar el bus de flash mientras se ejecuta un flujo de G-code (consulte [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md)).

### Patrones de recursos en caché

| Tipo de recurso | Rutas analizadas | Filtro de nombre |
|------------|-------------------|-------------|
| Página principal | `<mp>/` | `index.html[.gz]` |
| Preferencias | `<mp>/` | `preferences.json[.gz]` |
| Temas | `<mp>/themes/` y `<mp>/` | `theme-*` |
| Extensiones | `<mp>/extensions/` y `<mp>/` | `esp3dext-*/` (subárbol completo, sin filtrar) |
| Paquetes de idioma | `<mp>/languages/` y `<mp>/` | `lang-*.json[.gz]` |

Los subdirectorios de extensiones (`esp3dext-<name>/`) se almacenan en caché por completo, incluidas las carpetas `assets/` anidadas, mediante `_scanDir(..., recurse=true)`.

### Ciclo de vida de la caché

```mermaid
sequenceDiagram
    participant HS as ESP3DHttpService
    participant CACHE as webUiPsramCache
    participant FS as globalFs / flashFs
    participant SPIRAM as Montículo SPIRAM

    HS->>CACHE: rebuild()
    CACHE->>CACHE: _clear() - heap_caps_free todas las entradas
    CACHE->>FS: accessFS(mount_point)
    loop Para cada ruta / patrón candidato
        CACHE->>FS: stat(path)
        FS-->>CACHE: entry_stat
        CACHE->>SPIRAM: heap_caps_malloc(size, MALLOC_CAP_SPIRAM)
        CACHE->>FS: open → fread → close
        CACHE->>CACHE: push_back CacheEntry
    end
    CACHE->>FS: releaseFS()

    Note over HS,CACHE: En cada solicitud GET para una ruta en caché:
    HS->>CACHE: tryServe(path, req)
    CACHE->>CACHE: Buscar en _entries (.gz preferido frente al plano)
    alt Acierto de caché
        CACHE->>HS: httpd_resp_send desde SPIRAM
        CACHE-->>HS: return true
    else Fallo de caché
        CACHE-->>HS: return false - el llamador recurre a la memoria flash
    end
```

Un acierto de caché se envía de una sola vez con `httpd_resp_send()`, que establece `Content-Length` a partir del tamaño del búfer. No utiliza `sendBufferChunked()`: el formato de chunks y una cabecera `Content-Length` en la misma respuesta son ilegales (RFC 9112).

### Seguridad de hilos

La caché es compartida por la tarea httpd y por las tareas que escriben en el sistema de archivos flash, por lo que su lista de entradas está protegida por un `pthread_mutex_t` (inicializado en el constructor, en el momento de la inicialización estática, antes de `app_main()`):

- `tryServe()` busca la entrada bajo el bloqueo, incrementa su contador `in_use` y copia el puntero y el tamaño de los datos, y a continuación **libera el bloqueo antes del envío por la red**. Después del envío vuelve a tomar el bloqueo, localiza la entrada por su puntero de datos y decrementa `in_use`.
- `rebuild()`, `_clear()` e `invalidate()` liberan un búfer solo cuando `in_use == 0`. Una entrada que se está enviando únicamente se desune (`removed = true`, ruta vaciada); `tryServe()` libera el búfer cuando finaliza su envío. `_purgeDetached()` elimina entonces las entradas cuyo búfer se ha liberado.
- `entryCount()` / `totalBytes()` leen sin el bloqueo (solo telemetría).

### Mantener la caché actualizada

| Disparador | Llamada |
|---------|------|
| `begin()` | `rebuild()` (antes de `httpd_start()`) |
| Subida a flash (`/files` POST, `upload_end`) | `rebuild()` |
| WebDAV PUT, DELETE, MKCOL, MOVE, COPY en flash (correcto) | `rebuild()` |
| Fin de la subida de archivo por WebSocket (`esp3d_ws_data_service.cpp`) | `invalidate(full_path)` |
| `preferences.json` escrito o creado por `ESP3DJsonSettings` | `invalidate("<mount>/preferences.json")` |

`invalidate(path)` descarta una entrada, utilizando la misma convención de ruta que `tryServe()` (por ejemplo `/fs/preferences.json`). Es una operación nula segura cuando la ruta no está en la caché o la caché está vacía (función desactivada, sin PSRAM), y puede llamarse desde cualquier tarea.

---

## Gestor de archivos flash (`/files`)

Implementado en `handlers/flash/esp3d_files.cpp`. Responde a GET (listado de directorios + operaciones con archivos) y POST (subida de archivos mediante `post_multipart_handler`).

### GET `/files` — formato de la respuesta JSON

Parámetros de consulta: `path` (decodificado de URL), `action` (`delete` / `deletedir` / `createdir`), `filename`.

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

- Los directorios siempre usan `"size": "-1"`.
- El campo `time` solo se incluye cuando `ESP3D_TIMESTAMP_FEATURE` está definido.
- **Eliminación del prefijo de montaje**: El gestor normaliza rutas como `/fs/fs/…` (prefijo de montaje duplicado de algunas versiones de WebUI) antes de cualquier llamada al sistema de archivos. Se eliminan todas las ocurrencias repetidas del prefijo del punto de montaje de flash hasta que no quede ninguna.

---

## Gestor de archivos de la tarjeta SD (`/sdfiles`)

Implementado en `handlers/sd/esp3d_sdfiles.cpp`. Estructuralmente idéntico al gestor de flash, pero opera sobre el singleton `sd` (`ESP3DSD`) en lugar de `flashFs`. Protegido por `ESP3D_SD_CARD_FEATURE`.

El informe de espacio usa `uint64_t` en lugar de `size_t` para admitir tarjetas SD grandes que superan los 4 GB.

---

## Gestor de WebDAV (`/webdav/?*`)

Implementado en `handlers/webdav/`. Protegido por `ESP3D_WEBDAV_SERVICES_FEATURE`. Opera sobre `globalFs`, por lo que abarca tanto flash como la tarjeta SD mediante la abstracción global del sistema de archivos (consulte [filesystem.md](filesystem.md)).

### Métodos admitidos

| Método HTTP | Gestor | Semántica |
|-------------|---------|-----------|
| `GET` | `webdav_get_handler` | Descargar un archivo |
| `PUT` | `webdav_put_handler` | Subir / sobrescribir un archivo |
| `DELETE` | `webdav_delete_handler` | Eliminar un archivo o un directorio vacío |
| `MKCOL` | `webdav_mkcol_handler` | Crear un directorio |
| `PROPFIND` | `webdav_propfind_handler` | Listar propiedades (`Depth: 0` o `Depth: 1`) |
| `PROPPATCH` | `webdav_proppatch_handler` | Stub de actualización de propiedades (devuelve 200) |
| `OPTIONS` | `webdav_options_handler` | Anunciar los métodos permitidos |
| `HEAD` | `webdav_head_handler` | Metadatos del archivo sin cuerpo |
| `MOVE` | `webdav_move_handler` | Renombrar / mover |
| `COPY` | `webdav_copy_handler` | Copiar un archivo |
| `LOCK` | `webdav_lock_handler` | Bloqueo advisory (stub para clientes que lo requieren) |
| `UNLOCK` | `webdav_unlock_handler` | Liberar un bloqueo advisory |

### Endurecimiento del protocolo (a14)

| Gestor | Comportamiento |
|---------|----------|
| `GET` | Sin `Content-Length` manual: el archivo se envía en streaming con `httpd_resp_send_chunk()`, por lo que httpd enmarca la respuesta como `Transfer-Encoding: chunked`. Ambas cabeceras juntas son ilegales (RFC 9112) y los clientes WebDAV estrictos truncan o rechazan el archivo. |
| `HEAD` | Éxito: `httpd_resp_send(req, NULL, file_size)`, por lo que httpd emite `Content-Length` con un cuerpo vacío (RFC 9110). Los errores se envían con un mensaje vacío, ya que una respuesta HEAD no debe llevar cuerpo. |
| `PUT` | `Content-Length` se analiza con `strtoull()` y se valida por completo (no con `atoi()`, que acepta basura y desborda por encima de `INT_MAX`). Un valor ausente o no válido se responde con **411 Length Required** en lugar de crear un archivo vacío de forma silenciosa. El cuerpo no se drena; las cabeceras WebDAV llevan `Connection: close`, por lo que el socket se cierra después de la respuesta. |
| `COPY` | Se rechaza con **403** cuando el origen y el destino son la misma ruta (con `Overwrite: T`, el destino abierto con `w` truncaría el origen que se está leyendo). El espacio libre se comprueba en el volumen de **destino**, que puede ser el otro sistema de archivos (flash frente a SD). |
| `MOVE` | Se rechaza con **403** cuando el origen y el destino son la misma ruta (el paso de sobrescritura eliminaría el origen antes del renombrado). |
| `PROPFIND` | La ruta de la solicitud pasa por el auxiliar compartido `esp3d_webdav_vfs_path_from_req_uri()`, como los demás gestores: decodifica la URI y rechaza los recorridos de ruta (`..`, barra inversa) devolviendo una ruta vacía, lo que se responde con 400. |

Las comprobaciones de misma ruta usan `strcasecmp()`, porque FAT no distingue mayúsculas ni minúsculas. `http_send_response()` ahora conoce el estado 411.

### Manejo de la profundidad de PROPFIND

`Depth: 1` en un directorio genera un elemento XML `<D:response>` por cada hijo directo, obtenido mediante `globalFs.readdir()`. La profundidad infinita o cualquier valor distinto de `0` / `1` se limita a `1`. Cada elemento incluye `getlastmodified`, `creationdate`, `resourcetype`, `getcontentlength` (solo en archivos) y `displayname`.

WebDAV se puede activar o desactivar en tiempo de ejecución sin reiniciar el servidor mediante `webdavActive(fromSettings=true)`, que vuelve a leer la clave NVS `esp3d_webdav_on`.

### Flujo de la respuesta de PROPFIND

```mermaid
sequenceDiagram
    participant Client as Cliente WebDAV
    participant HS as ESP3DHttpService
    participant GFS as globalFs

    Client->>HS: PROPFIND /webdav/themes/ Depth: 1
    HS->>HS: webdav_propfind_handler
    HS->>HS: Comprobación de webdavActive()
    HS->>HS: Comprobación de getAuthenticationLevel
    HS->>HS: _clearPayload (descarta el cuerpo XML de PROPFIND)
    HS->>HS: Analizar la cabecera Depth, limitar infinity → 1
    HS->>GFS: accessFS("/themes/")
    GFS-->>HS: true
    HS->>GFS: stat("/themes/")
    GFS-->>HS: entry_stat (directorio)
    HS->>Client: 207 Multi-Status + cabecera XML
    HS->>Client: elemento de respuesta para /themes/ en sí
    HS->>GFS: opendir("/themes/")
    loop Cada entrada del directorio
        HS->>GFS: stat(entry)
        GFS-->>HS: entry_stat
        HS->>Client: elemento de respuesta (envío por fragmentos)
    end
    HS->>GFS: closedir
    HS->>GFS: releaseFS
    HS->>Client: pie XML + fragmento nulo de terminación
```

---

## Compatibilidad con HTTPS / TLS

Protegido por `ESP3D_HTTPS_FEATURE`. Utiliza `esp_https_server` sobre mbedTLS.

### Carga de certificados (`_loadCerts`)

```mermaid
flowchart TD
    LC([_loadCerts invocado]) --> FREE[_freeCerts - libera cualquier\nbúfer cargado previamente]
    FREE --> ACC{globalFs.accessFS\n/fs/cert/}
    ACC -- fallo --> NHTTP([return false → alternativa HTTP])
    ACC -- ok --> ST{stat server.crt\ny server.key}
    ST -- falta --> REL[releaseFS] --> NHTTP
    ST -- encontrado --> ALLOC["heap_caps_malloc × 2\nMALLOC_CAP_SPIRAM\n(size + 1 para el terminador nulo)"]
    ALLOC -- fallo --> FERR[_freeCerts, releaseFS] --> NHTTP
    ALLOC -- ok --> READ[fread búfer de certificado\nfread búfer de clave]
    READ --> REL2[releaseFS]
    REL2 --> LOADED([return true → servidor HTTPS])
```

- Los certificados se almacenan en SPIRAM durante toda la vida útil de la instancia del servidor.
- El terminador nulo `+1` lo requiere el analizador PEM de mbedTLS.
- Si no se encuentra ningún certificado al iniciar, el servidor vuelve a HTTP sin cifrar para que el usuario pueda subir un certificado mediante la WebUI sin necesidad de una conexión serie.
- Con `end()` o si el inicio falla, `_freeCerts()` siempre libera ambos búferes para evitar fugas entre reintentos de `begin()`.

### Cabeceras de respuesta HTTPS

| Cabecera | Valor | Propósito |
|--------|-------|---------|
| `Strict-Transport-Security` | `max-age=31536000` | HSTS — el navegador actualiza automáticamente a HTTPS las peticiones HTTP futuras |
| `Content-Security-Policy` | `upgrade-insecure-requests` | Las subpeticiones de la WebUI (XHR, WebSocket) se actualizan a TLS de forma silenciosa |

---

## Integración con WebSocket

El servicio HTTP actúa como **capa de transporte** para las conexiones WebSocket. Es propietario del identificador del servidor `httpd`; los servicios WebSocket (ver [websocket_server.md](websocket_server.md)) son propietarios del estado del cliente.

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

    Browser->>HS: Cierre TCP (socketFd N)
    HS->>HS: close_fn(hd, socketFd N)
    HS->>HS: httpd_ws_get_fd_info → clasificar el socket
    HS->>WS_UI: onClose(N) si es WS o si es conocido por el servicio webui
    HS->>WS_DATA: onClose(N) si es WS o si es conocido por el servicio wsdata
    Note right of HS: Los cierres HTTP sin cifrar NO se reenvían.\nLa protección frente a la reutilización\nde descriptores de archivos evita falsos positivos de cierre de sesión.
```

La clasificación del tipo de socket (`httpd_ws_get_fd_info` + comprobación del registro de clientes de cada servicio) evita reenviar eventos `close_fn` de HTTP normal a los servicios WebSocket. Esto es importante porque el `httpd` reutiliza descriptores de archivos: una nueva conexión HTTP puede recibir el mismo fd que un WebSocket cerrado recientemente.

---

## Protección de streaming activo

`isStreamingActive()` consulta `gcodeHostService.getState()` y devuelve `true` cuando hay un flujo de G-code en el estado `processing`.

**Efecto en los controladores HTTP:**
- Las **escrituras de archivos en flash y SD se rechazan de inmediato** (no se ponen en cola ni se aplazan) devolviendo `ESP3DUploadError::access_denied`. Esto evita la contienda entre la E/S de subida HTTP y la tarea de streaming de G-code en el bus compartido de flash/SD.
- Las **lecturas de archivos** para contenido estático de WebUI se sirven desde la caché de PSRAM (cuando `ESP3D_PSRAM_FEATURE` está activo), evitando por completo el bus de flash.

---

## Utilidades comunes de respuesta

Todos los controladores comparten estas utilidades en `ESP3DHttpService`:

| Método | Descripción |
|--------|-------------|
| `httpd_resp_set_http_hdr(req)` | Establece las cabeceras de respuesta `User-Agent` y `Host`; añade HSTS + CSP en HTTPS |
| `sendStringChunk(req, str, autoClose)` | Envía una cadena terminada en nulo como un segmento de respuesta fragmentada |
| `sendBinaryChunk(req, data, len, autoClose)` | Envía un búfer binario sin procesar como un segmento fragmentado |
| `sendBufferChunked(req, data, len)` | Divide un búfer grande en fragmentos de `STREAM_CHUNK_SIZE` con `taskYIELD` entre cada uno |
| `hasArg(req, name)` / `getArg(req, name)` | Lee los campos del formulario analizados en la lista activa `PostUploadContext::args` |
| `pushError(errcode, msg)` | Difunde `ERROR:<code>:<msg>\n` por el WebSocket de WebUI |
| `getBoundaryString(req)` | Extrae el límite MIME de la cabecera `Content-Type` usando un búfer estático de tamaño fijo |
| `streamFile(path, req)` | Sirve un archivo desde flash, preferiendo la caché de PSRAM, luego `.br`, luego `.gz` y luego sin comprimir |

---

## Ejemplo completo de procesamiento de solicitudes

```mermaid
sequenceDiagram
    participant Client as Navegador / Herramienta
    participant httpd as ESP-IDF httpd
    participant HS as ESP3DHttpService
    participant AUTH as AuthService
    participant FS as flashFs

    Client->>httpd: GET /files?path=/&action=delete&filename=old.gcode
    httpd->>HS: files_handler(req)
    HS->>HS: httpd_resp_set_http_hdr(req)
    HS->>AUTH: getAuthenticationLevel(req)
    AUTH-->>HS: admin
    HS->>HS: Analizar la cadena de consulta (path, action, filename)
    HS->>FS: accessFS()
    FS-->>HS: true
    HS->>FS: remove("/old.gcode")
    FS-->>HS: true
    HS->>FS: getSpaceInfo() → total, usado
    HS->>FS: opendir("/")
    loop Cada entrada de directorio
        HS->>FS: stat(entry)
        HS->>httpd: sendStringChunk(fragmento JSON)
    end
    HS->>FS: releaseFS()
    HS->>httpd: sendStringChunk(pie JSON)
    httpd->>httpd: send_chunk(NULL, 0) - fin de la transferencia fragmentada
    httpd-->>Client: 200 OK + cuerpo JSON
```

---

## Configuración de la compilación

### Indicadores de funciones

| Opción de CMake | Cuando está activada |
|--------------|---------|
| `ESP3D_WEBUI_SERVER_FEATURE` | Registra `/ws`; inicia `esp3dWsWebUiService` |
| `ESP3D_WS_SERVER_SERVICE_FEATURE` | Registra `/wsdata`; inicia `esp3dWsServerDataService` |
| `ESP3D_WEBDAV_SERVICES_FEATURE` | Registra 12 controladores WebDAV; habilita la coincidencia de URI con comodines |
| `ESP3D_SD_CARD_FEATURE` | Registra `/sdfiles` (GET + POST) |
| `ESP3D_UPDATE_FEATURE` | Registra POST `/updatefw`; expone `setUpdateTargetPartition()` |
| `ESP3D_HTTPS_FEATURE` | Utiliza `esp_https_server`; habilita la carga de certificados y las cabeceras de seguridad |
| `ESP3D_SSDP_FEATURE` | Registra GET `/description.xml` |
| `ESP3D_CAMERA_FEATURE` | Registra GET `/snap` |
| `ESP3D_PSRAM_FEATURE` | Habilita el búfer `_chunk` de SPIRAM y `webUiPsramCache` |
| `ESP3D_AUTHENTICATION_FEATURE` | Habilita la gestión de sesiones, Basic Auth y el manejo de cookies |
| `ESP3D_TIMESTAMP_FEATURE` | Añade el campo `"time"` a las respuestas JSON de listado de archivos |

### Requisitos de sdkconfig

| Clave de configuración | Mínimo | Motivo |
|------------|---------|--------|
| `CONFIG_HTTPD_WS_SUPPORT` | debe ser `y` cuando WebUI o los datos WS estén activados | Compatibilidad con la actualización a WebSocket en `httpd` |
| `CONFIG_HTTPD_MAX_REQ_HDR_LEN` | ≥ 1024 cuando `WEBUI_SERVER_FEATURE` esté activado | Cabeceras de actualización WS (Origin, Sec-WebSocket-Key, etc.) |

Ambas restricciones se aplican en tiempo de compilación mediante directivas `#error`.

### Ajustes de NVS leídos en `begin()`

| Índice del ajuste | Tipo | Propósito |
|---------------|------|---------|
| `esp3d_http_on` | byte (`ESP3DState`) | Activar / desactivar el servicio HTTP |
| `esp3d_http_port` | uint32 | Puerto de escucha HTTP (80 de forma predeterminada) |
| `esp3d_https_port` | uint32 | Puerto de escucha HTTPS (443 de forma predeterminada) |
| `esp3d_webdav_on` | byte (`ESP3DState`) | Activar / desactivar WebDAV (legible en tiempo de ejecución mediante `webdavActive(true)`) |
| `esp3d_ws_on` | byte (`ESP3DState`) | Activar / desactivar el servidor WebSocket de datos |

---

## Consideraciones de memoria

> Consulte [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) para obtener la guía completa sobre la fragmentación.

| Recurso | Tamaño / estrategia de asignación |
|----------|---------------------------|
| `_chunk` | `STREAM_CHUNK_SIZE` bytes — `.bss` estático (no PSRAM) o SPIRAM (PSRAM). Un único búfer reutilizado para toda la transmisión de archivos. Nunca se reasigna durante el funcionamiento. |
| `PostUploadContext::args` | `std::list<std::pair<std::string,std::string>>` — se rellena por solicitud y se limpia entre subidas. Contiene solo campos de texto pequeños. |
| Búferes de certificado y clave TLS | Asignaciones de SPIRAM dimensionadas al contenido del archivo `+1` byte. Se asignan en `_loadCerts()` y se liberan en `_freeCerts()` (llamado por `end()` y ante cualquier fallo de inicio). |
| Entradas de la caché de PSRAM | Cada `CacheEntry::data` es una asignación individual de SPIRAM. Si falla la asignación de un archivo, se registra y se omite; la caché se degrada de forma controlada en lugar de abortar. |
| `response_body` de WebDAV | Se construye como `std::string` por cada entrada PROPFIND y se envía de inmediato como un fragmento. La asignación máxima es proporcional a una entrada del directorio, no al listado completo. |

---

## Dependencias

| Módulo | Relación |
|--------|-------------|
| [network.md](network.md) | `ESP3DNetworkServices` inicia y detiene el servicio HTTP cuando el WiFi se activa o se desactiva |
| [wifi.md](wifi.md) | `esp3dWifiClient.getLocalIpString()` se utiliza para rellenar la cabecera de respuesta `Host` |
| [websocket_server.md](websocket_server.md) | `esp3dWsWebUiService` y `esp3dWsServerDataService` comparten el identificador del servidor `httpd` propiedad de este módulo |
| [authentication.md](authentication.md) | `esp3dAuthenthicationService` gestiona los registros de sesión y la validación de credenciales de todos los endpoints autenticados |
| [filesystem.md](filesystem.md) | `globalFs`, `flashFs` y `sd` proporcionan toda la E/S de archivos para los controladores y la caché de PSRAM |
| [gcode_host.md](gcode_host.md) | `gcodeHostService.getState()` proporciona la protección de transmisión activa que protege las escrituras en flash/SD |
| [ssdp.md](ssdp.md) | `description_xml_handler` genera el XML de descripción del dispositivo SSDP |
| [mdns.md](mdns.md) | Registrado de forma independiente en la capa de red; el servicio HTTP no interactúa directamente con mDNS |
| [settings.md](settings.md) | Números de puerto, indicadores de activación y conmutadores en tiempo de ejecución (WebDAV, WS) respaldados por NVS |


## Documentos de diseño (repositorio)

- [webdav](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/webdav.md)
- [compression-support](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/compression-support.md)
