---
title: "WebDAV — Referencia de ESP3D-X"
---

> **Alcance:** `main/modules/webdav/esp3d_webdav_service.{h,cpp}` y `main/modules/http/handlers/webdav/*` — un endpoint WebDAV (clase 1, sin bloqueo) que expone los sistemas de archivos del mando sobre HTTP.

Protección: `ESP3D_WEBDAV_SERVICES_FEATURE` (opción de CMake `WEBDAV_SERVICES`, valor predeterminado **OFF** — `CMakeLists.txt:84`). Activación/desactivación en tiempo de ejecución: ajuste `esp3d_webdav_on`.

Según el modelo de roles WiFi del proyecto, WebDAV forma parte de la pila web "remota" y **no** está pensado para ejecutarse junto con `SOCKET_CLIENT_SERVICE` (WiFi-CNC): consulte `cmake/sanity_check.cmake` y [feature_resource_matrix.md](feature-resource-matrix.md).

---

## Métodos admitidos

Registrados como un patrón de URI por cada método HTTP, todos coinciden con `"/" ESP3D_WEBDAV_ROOT "/?*"` (`ESP3D_WEBDAV_ROOT = "webdav"`, `esp3d_webdav_service.h:29`):

| Método | Manejador | Archivo |
|---|---|---|
| `GET` | `webdav_get_handler` | `esp3d_webdav_get.cpp` |
| `HEAD` | `webdav_head_handler` | `esp3d_webdav_head.cpp` |
| `PUT` | `webdav_put_handler` | `esp3d_webdav_put.cpp` |
| `DELETE` | `webdav_delete_handler` | `esp3d_webdav_delete.cpp` |
| `MKCOL` | `webdav_mkcol_handler` | `esp3d_webdav_mkcol.cpp` |
| `MOVE` | `webdav_move_handler` | `esp3d_webdav_move.cpp` |
| `COPY` | `webdav_copy_handler` | `esp3d_webdav_copy.cpp` |
| `PROPFIND` | `webdav_propfind_handler` | `esp3d_webdav_propfind.cpp` |
| `PROPPATCH` | `webdav_proppatch_handler` | `esp3d_webdav_proppatch.cpp` — **stub, véase el TODO más abajo** |
| `LOCK` | `webdav_lock_handler` | `esp3d_webdav_lock.cpp` — bloqueo falso (véase más abajo) |
| `UNLOCK` | `webdav_unlock_handler` | `esp3d_webdav_unlock.cpp` — no-op (véase más abajo) |
| `OPTIONS` | `webdav_options_handler` | `esp3d_webdav_options.cpp` |

Registro de rutas: `main/modules/http/esp3d_http_service.cpp:610-791`. Los 12 manejadores se desregistran juntos en `ESP3DHttpService::end()` (`esp3d_http_service.cpp:892-894`) y se habilitan en tiempo real mediante `webdavActive()`: la primera comprobación de cada manejador es `if (!esp3dHttpService.webdavActive()) return 400 "Webdav not active"`.

La cabecera de respuesta `Allow` anuncia `ESP3D_WEBDAV_METHODS = "PUT, GET, HEAD, DELETE, COPY, MOVE, PROPFIND, MKCOL, OPTIONS"` (`esp3d_webdav_service.h:31-34`); nótese que esta lista **omite** LOCK/UNLOCK/PROPPATCH aunque esos métodos están registrados y responden.

Este es un servidor WebDAV de **clase 1** (sin bloqueo real), anunciado mediante la cabecera de respuesta `DAV: 1` (`httpd_resp_set_webdav_hdr()`, `esp3d_webdav_service.cpp:109-172`).

---

## Mapeo de URI a rutas del sistema de archivos

Dos funciones auxiliares de `esp3d_webdav_service.cpp` traducen URI de WebDAV a rutas del VFS, y ambas rechazan el recorrido de rutas (`..` o `\` en cualquier parte de la ruta decodificada — `webdav_path_rejects_traversal()`, `esp3d_webdav_service.cpp:35-43`):

- **`esp3d_webdav_vfs_path_from_req_uri(req->uri)`** (`esp3d_webdav_service.cpp:47-75`): elimina el prefijo `/webdav`, decodifica la URL del resto y devuelve `"/"` para la raíz de la colección o `""` si la entrada no es válida o no es segura.
- **`esp3d_webdav_vfs_path_from_destination(destination_header)`** (`esp3d_webdav_service.cpp:77-107`): se usa para la cabecera `Destination` de `MOVE`/`COPY`/`MKCOL`, que es una URL absoluta (`scheme://host/.../webdav/...`); localiza el segmento `/webdav` en cualquier parte de la URL y aplica la misma comprobación de decodificación y recorrido de rutas al resto de la URL.

Las rutas del VFS resultantes se entregan a `globalFs` (`main/modules/filesystem/esp3d_globalfs.h`), la abstracción del sistema de archivos compartida con el resto de ESP3D-X (LittleFS en flash y, si está presente, la tarjeta SD, distinguidas por un prefijo de cabecera `/fs`/`/sd` — `ESP3D_FLASH_FS_HEADER`/`ESP3D_SD_FS_HEADER`). Todos los manejadores siguen el mismo patrón `accessFS()` / operación / `releaseFS()` que se usa en otras partes del código para el acceso concurrentemente seguro al sistema de archivos.

`MOVE`/`COPY` además rechazan las operaciones entre sistemas de archivos: `globalFs.getFSType(source) != globalFs.getFSType(destination)` → `400 Not allowed` (`esp3d_webdav_move.cpp:126-133`; `esp3d_webdav_copy.cpp` tiene la misma estructura mediante el bloque de rechazo de la raíz del FS).

Las solicitudes dirigidas a la raíz desnuda o a la propia raíz de un FS (`/`, `ESP3D_FLASH_FS_HEADER`, `ESP3D_SD_FS_HEADER`, con o sin barra final) se rechazan con `400 Not allowed` en `DELETE`/`MKCOL`/`MOVE`/`COPY`/`LOCK`/`UNLOCK`: no se puede eliminar/bloquear la raíz de un sistema de archivos a través de WebDAV.

---

## Notas sobre el comportamiento de los métodos

- **GET/HEAD** (`esp3d_webdav_get.cpp`, `esp3d_webdav_head.cpp`): descarga de archivo / metadatos estándar; `404` si no se encuentra y `405` si el destino es un directorio. GET transmite el archivo mediante `httpd_resp_send_chunk()` en bloques de `STREAM_CHUNK_SIZE` y verifica que el total de bytes enviados coincida con `st_size`.
- **PUT** (`esp3d_webdav_put.cpp`): crea o sobrescribe (`overwrite = true` de forma predeterminada; no hay semántica de `If-None-Match` ni de no sobrescritura). Devuelve `412` si existe un directorio en esa ruta. Comprueba el espacio libre mediante `globalFs.getSpaceInfo()` antes de escribir (`507` si es insuficiente). Transmite el cuerpo en fragmentos de `STREAM_CHUNK_SIZE * 4` (`CHUNK_PUT_BUFFER_SIZE`) hacia un búfer asignado en el montículo.
- **DELETE** (`esp3d_webdav_delete.cpp`): `rmdir()` o `remove()` según el tipo de entrada; `404` si no existe.
- **MKCOL** (`esp3d_webdav_mkcol.cpp`): crea un directorio; inusualmente, también respeta una cabecera `Destination` para anular la ruta de destino si está presente (esto se desvía de la especificación de WebDAV, donde MKCOL normalmente no tiene cabecera `Destination`: la URI de la solicitud determina por sí sola el destino). Devuelve `409` si el destino ya existe.
- **MOVE** (`esp3d_webdav_move.cpp`): cabeceras `Destination` + `Overwrite: T/F`. Elimina un destino existente antes de renombrar si `overwrite` lo permite y el tipo (archivo o directorio) coincide; `412` si el origen y el destino son de tipos distintos (archivo frente a directorio) o si no se permite la sobrescritura; `204` (no `201`) si el destino ya existía y fue reemplazado.
- **COPY** (`esp3d_webdav_copy.cpp`): solo archivos (los directorios → `413 Request Entity Too Large`, usado aquí como "el origen es un directorio", no con el significado estándar de WebDAV). El mismo manejo de `Destination`/`Overwrite` que MOVE, copia por fragmentos de lectura/escritura (`CHUNK_COPY_BUFFER_SIZE = STREAM_CHUNK_SIZE * 4`) y `507` si el espacio es insuficiente.
- **PROPFIND** (`esp3d_webdav_propfind.cpp`): admite `Depth: 0` y `Depth: 1` (cualquier otro valor, incluido `infinity`, se limita a `1` — `esp3d_webdav_propfind.cpp:73-76`). Devuelve un conjunto mínimo y **no estándar** de propiedades por recurso — `esp3d:getlastmodified`, `esp3d:creationdate`, `esp3d:displayname`, más `D:resourcetype`/`esp3d:getcontentlength`. Estas usan un espacio de nombres propio `esp3d:` (declarado como `xmlns:esp3d="DAV:"`, que en realidad es la URI del espacio de nombres estándar `DAV:` reutilizada bajo un prefijo no estándar) en lugar de los nombres de propiedades estándar de WebDAV `D:getlastmodified`/`D:displayname`/`D:getcontentlength`; los clientes que solo reconocen el prefijo estándar `D:` para estas propiedades pueden no mostrarlas correctamente. El informe de cuota de directorio (`quota-available-bytes`/`quota-used-bytes`) está implementado pero comentado (`esp3d_webdav_propfind.cpp:139-156`); el comentario señala que Windows 11 no lo usa, por lo que no merecía la pena activarlo.
- **PROPPATCH**: véase el TODO más abajo.
- **LOCK** (`esp3d_webdav_lock.cpp`): no implementa un bloqueo real; obtiene las estadísticas del destino (404 si no existe) y devuelve cada vez un token de bloqueo basado en UUID **generado en el momento** (`generateUUID()`), sin estado de bloqueo persistido ni aplicación de bloqueo compartido con otros clientes. Esto satisface a los clientes (por ejemplo, el Explorador de Windows y el Finder de macOS) que exigen una respuesta LOCK correcta antes de PUT/DELETE, sin ofrecer ninguna exclusión mutua real.
- **UNLOCK** (`esp3d_webdav_unlock.cpp`): obtiene las estadísticas del destino y devuelve `204`; el manejador comenta explícitamente `// Nothing to do here because we don't support locking actually` (`esp3d_webdav_unlock.cpp:73`).

  **Confirmado como intencional (mantenedor, 2026-07-25):** la ausencia de la semántica de
  bloqueo de WebDAV no se considera un hueco. Los `LOCK`/`UNLOCK` de WebDAV existen para
  coordinar *clientes WebDAV concurrentes* que editan el mismo recurso, pero todos los
  manejadores ya pasan por `globalFs.accessFS()` / `releaseFS()` (consulte [Mapeo de URI a
  rutas del sistema de archivos](#mapeo-de-uri-a-rutas-del-sistema-de-archivos)), que solo concede un
  acceso a la vez a un sistema de archivos dado en todo el mando (WebDAV, WebUI, host de
  gcode, uso compartido de SD, …). Ese control de acceso único ya evita el acceso
  concurrente de lectura/escritura conflictivo a nivel de sistema de archivos, por lo que un
  gestor real de bloqueos de WebDAV añadiría semántica de bloqueo visible para el cliente sin
  cambiar la garantía de seguridad real: el LOCK/UNLOCK falso existe únicamente para que los
  clientes que exigen bloqueo (Explorador, Finder) reciban la forma de respuesta que esperan,
  no para tapar un hueco real de concurrencia.
- **OPTIONS** (`esp3d_webdav_options.cpp`): devuelve `200` con las cabeceras `Allow`/`DAV` establecidas por `httpd_resp_set_webdav_hdr()`; sin cuerpo.

**Rechazo de escrituras durante la transmisión activa de G-code** (añadido el 2026-07-25): `PUT`,
`DELETE`, `MKCOL`, `COPY` y `MOVE` comprueban todos `ESP3DHttpService::isStreamingActive()`
(`gcodeHostService.getState() == ESP3DGcodeHostState::processing`) antes de tocar el sistema de
archivos, y rechazan de inmediato con `503` (`"The web server is temporarily unable to handle
your request"`) si hay una transmisión activa, en lugar de continuar y competir con la tarea de
transmisión por el bus de flash. `PROPPATCH` está exento (nunca escribe; véase más abajo).

Este nuevo control solo cambia el comportamiento de las solicitudes dirigidas a la **flash**.
`GET`/`HEAD`/`PROPFIND`/`LOCK`/`UNLOCK`/`OPTIONS` no se ven afectados por él y siguen siendo de
solo lectura/seguros en flash durante la transmisión (el acceso a flash no tiene control de estado
ocupado, por lo que las lecturas ordinarias nunca competían por él). Para las solicitudes
dirigidas a la **SD**, las lecturas ya se rechazaban antes de este cambio: `ESP3DSd::accessFS()` es
una comprobación de estado ocupado no bloqueante que devuelve `false` (→ `503` "Failed to access
FS") en cuanto `gcodeHostService` marca la tarjeta SD como ocupada para la transmisión; esto se
aplica a todos los métodos de WebDAV que llaman a `globalFs.accessFS()` sobre una ruta de SD,
incluidos `GET`/`HEAD`/`PROPFIND`, no solo a los métodos de escritura. Ese comportamiento de la SD
es anterior y no está relacionado con `isStreamingActive()`. Consulte
[docs/guides/ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).

### TODO conocido: PROPPATCH no está implementado

`esp3d_webdav_proppatch.cpp:30-33`:

```cpp
esp_err_t ESP3DHttpService::webdav_proppatch_handler(httpd_req_t *req) {
  esp3d_log("Method: %s", "PROPPATCH");
  esp3d_log("Uri: %s", req->uri);
  // TODO: read payload and implement proppatch changes
  //  Now:
  // just redirect to propfind as answer is the same
  return webdav_propfind_handler(req);
}
```

La carga útil de la solicitud (las instrucciones reales de cambio de propiedades) nunca se lee ni se
aplica: PROPPATCH tiene éxito silenciosamente devolviendo lo que PROPFIND devolvería para la misma
URI, sin realizar ningún cambio. Los clientes que establecen propiedades personalizadas (por
ejemplo, algunos clientes de sincronización que etiquetan el estado de sincronización) creerán que
la escritura tuvo éxito.

---

## Autenticación

✅ **Corregido el 2026-07-25.** Los 10 manejadores que modifican o leen el estado del sistema de
archivos o de las URL (`GET`, `HEAD`, `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `PROPFIND`, `LOCK`,
`UNLOCK`) llaman ahora a `ESP3DHttpService::getAuthenticationLevel()` — la misma comprobación que
usan `/command` y `/files` — justo después del control `webdavActive()`, y devuelven
`not_authenticated_handler()` (HTTP 401) cuando el nivel es `guest`.

`OPTIONS` se deja deliberadamente sin autenticar: solo anuncia las cabeceras de capacidades
`Allow`/`DAV` (sin acceso al sistema de archivos), y los clientes WebDAV (Explorador de Windows,
Finder de macOS, …) convencionalmente la sondean antes de presentar credenciales; exigir
autenticación en ella rompería el descubrimiento de capacidades sin ningún beneficio de seguridad.
`PROPPATCH` no necesita una comprobación aparte, ya que solo delega en `webdav_propfind_handler`
(ya protegido).

Dado que los clientes WebDAV estándar del sistema operativo se basan en la autenticación HTTP Basic
(no en el flujo de cookie de sesión de WebUI) para solicitar credenciales,
`ESP3DHttpService::not_authenticated_handler()`
(`main/modules/http/handlers/authentication/esp3d_not_authenticated.cpp`) ahora también envía una
cabecera `WWW-Authenticate: Basic realm="webdav"` en las respuestas 401, limitada únicamente a las
URI de `/webdav/*` (para que no active el cuadro nativo de credenciales del navegador en las
solicitudes de WebUI, que usan su propio formulario de inicio de sesión). La verificación de
credenciales reutiliza la compatibilidad existente con Basic auth en `getAuthenticationLevel()`
(`esp3d_http_service.cpp:1030`, `generate_http_auth_basic_digest()`); no se ha introducido ningún
mecanismo de autenticación nuevo. Solo se admite HTTP Basic (no Digest); en la placa principal del
mando (sin PSRAM, `HTTPS_SERVICE` no disponible; consulte `docs/guides/https_tls_setup.md`) esto
sigue significando que las credenciales viajan sin cifrar, por lo que allí WebDAV debería seguir
tratándose como válido solo en redes de confianza.

## Ajustes

| Ajuste | Propósito |
|---|---|
| `esp3d_webdav_on` (`esp3d_settings_defs.inc:629`) | Activación/desactivación en tiempo de ejecución, leída por `webdavActive(true)` en el `begin()` del servicio HTTP (`esp3d_http_service.cpp:310`) |

---

## Anuncio mDNS

`_webdav._tcp` se registra en el puerto HTTP cuando `ESP3D_WEBDAV_SERVICES_FEATURE` está compilado y WebDAV está activado; consulte [mdns.md](mdns-services.md).

---

## Apéndice: Archivos principales

| Archivo | Función |
|---|---|
| `main/modules/webdav/esp3d_webdav_service.h` | Constantes `ESP3D_WEBDAV_ROOT`/`ESP3D_WEBDAV_METHODS`, declaraciones de las funciones de mapeo de rutas |
| `main/modules/webdav/esp3d_webdav_service.cpp` | Mapeo de rutas + rechazo de path traversal, `httpd_resp_set_webdav_hdr()` |
| `main/modules/http/handlers/webdav/esp3d_webdav_get.cpp` | GET |
| `main/modules/http/handlers/webdav/esp3d_webdav_head.cpp` | HEAD |
| `main/modules/http/handlers/webdav/esp3d_webdav_put.cpp` | PUT |
| `main/modules/http/handlers/webdav/esp3d_webdav_delete.cpp` | DELETE |
| `main/modules/http/handlers/webdav/esp3d_webdav_mkcol.cpp` | MKCOL |
| `main/modules/http/handlers/webdav/esp3d_webdav_move.cpp` | MOVE |
| `main/modules/http/handlers/webdav/esp3d_webdav_copy.cpp` | COPY |
| `main/modules/http/handlers/webdav/esp3d_webdav_propfind.cpp` | PROPFIND |
| `main/modules/http/handlers/webdav/esp3d_webdav_proppatch.cpp` | PROPPATCH (stub — ver TODO) |
| `main/modules/http/handlers/webdav/esp3d_webdav_lock.cpp` | LOCK (token falso, sin bloqueo real) |
| `main/modules/http/handlers/webdav/esp3d_webdav_unlock.cpp` | UNLOCK (no-op) |
| `main/modules/http/handlers/webdav/esp3d_webdav_options.cpp` | OPTIONS |
| `main/modules/http/handlers/webdav/esp3d_http_response.cpp` | `http_send_response()` — mapeo compartido de código de estado a cadena para todas las respuestas WebDAV |
| `main/modules/http/esp3d_http_service.cpp:610-791` | Registro de rutas para los 12 métodos |
| `main/modules/filesystem/esp3d_globalfs.h` | Abstracción del sistema de archivos (flash/SD) utilizada por todos los handlers |

## Apéndice: Incertidumbre / no verificado

- No se encontró en el código ni en la documentación si se ha realizado alguna prueba de compatibilidad con clientes WebDAV (Windows Explorer / macOS Finder / rclone / davfs2) contra esta implementación de clase 1 sin bloqueo real — conviene consultarlo con quien añadió la función si se notifican problemas de compatibilidad. La ausencia de bloqueo real es una decisión de diseño intencionada y confirmada (ver [LOCK](#notas-sobre-el-comportamiento-de-los-métodos) más arriba), no un descuido — `accessFS()`/`releaseFS()` ya serializa el acceso al sistema de archivos en todo el mando.
- La verificación de credenciales de autenticación básica y el challenge `WWW-Authenticate` se añadieron el 2026-07-25 conectando la mecánica existente `getAuthenticationLevel()`/`generate_http_auth_basic_digest()`, ya utilizada por `/command`/`/files` — no es un mecanismo nuevo. No se ha vuelto a verificar en hardware/software de cliente WebDAV real en esta revisión (flujo de la solicitud de autenticación básica de Explorer/Finder, comportamiento del almacenamiento en caché de credenciales) — conviene una comprobación manual.
