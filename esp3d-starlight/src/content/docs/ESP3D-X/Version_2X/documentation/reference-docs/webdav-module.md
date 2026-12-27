---
title: "WebDAV — ESP3D-X Reference"
---

> **Scope:** `main/modules/webdav/esp3d_webdav_service.{h,cpp}` and `main/modules/http/handlers/webdav/*` — a WebDAV (class 1, no locking) endpoint exposing the pendant's filesystems over HTTP.

Guard: `ESP3D_WEBDAV_SERVICES_FEATURE` (CMake option `WEBDAV_SERVICES`, default **OFF** — `CMakeLists.txt:84`). Runtime on/off: `esp3d_webdav_on` setting.

Per the project's WiFi role model, WebDAV is part of the "remote" web stack and is **not** meant to run together with `SOCKET_CLIENT_SERVICE` (WiFi-CNC) — see `cmake/sanity_check.cmake` and [feature_resource_matrix.md](feature-resource-matrix.md).

---

## Supported methods

Registered as one URI pattern per HTTP method, all matching `"/" ESP3D_WEBDAV_ROOT "/?*"` (`ESP3D_WEBDAV_ROOT = "webdav"`, `esp3d_webdav_service.h:29`):

| Method | Handler | File |
|---|---|---|
| `GET` | `webdav_get_handler` | `esp3d_webdav_get.cpp` |
| `HEAD` | `webdav_head_handler` | `esp3d_webdav_head.cpp` |
| `PUT` | `webdav_put_handler` | `esp3d_webdav_put.cpp` |
| `DELETE` | `webdav_delete_handler` | `esp3d_webdav_delete.cpp` |
| `MKCOL` | `webdav_mkcol_handler` | `esp3d_webdav_mkcol.cpp` |
| `MOVE` | `webdav_move_handler` | `esp3d_webdav_move.cpp` |
| `COPY` | `webdav_copy_handler` | `esp3d_webdav_copy.cpp` |
| `PROPFIND` | `webdav_propfind_handler` | `esp3d_webdav_propfind.cpp` |
| `PROPPATCH` | `webdav_proppatch_handler` | `esp3d_webdav_proppatch.cpp` — **stub, see TODO below** |
| `LOCK` | `webdav_lock_handler` | `esp3d_webdav_lock.cpp` — fake lock (see below) |
| `UNLOCK` | `webdav_unlock_handler` | `esp3d_webdav_unlock.cpp` — no-op (see below) |
| `OPTIONS` | `webdav_options_handler` | `esp3d_webdav_options.cpp` |

Route registration: `main/modules/http/esp3d_http_service.cpp:610-791`. All 12 handlers are unregistered together in `ESP3DHttpService::end()` (`esp3d_http_service.cpp:892-894`) and gated live by `webdavActive()` — every handler's first check is `if (!esp3dHttpService.webdavActive()) return 400 "Webdav not active"`.

`Allow` response header advertises `ESP3D_WEBDAV_METHODS = "PUT, GET, HEAD, DELETE, COPY, MOVE, PROPFIND, MKCOL, OPTIONS"` (`esp3d_webdav_service.h:31-34`) — note this list **omits** LOCK/UNLOCK/PROPPATCH even though those methods are registered and respond.

This is a **class 1** WebDAV server (no real locking) advertised via the `DAV: 1` response header (`httpd_resp_set_webdav_hdr()`, `esp3d_webdav_service.cpp:109-172`).

---

## URI-to-filesystem-path mapping

Two helpers in `esp3d_webdav_service.cpp` translate WebDAV URIs to VFS paths, both rejecting path traversal (`..` or `\` anywhere in the decoded path — `webdav_path_rejects_traversal()`, `esp3d_webdav_service.cpp:35-43`):

- **`esp3d_webdav_vfs_path_from_req_uri(req->uri)`** (`esp3d_webdav_service.cpp:47-75`): strips the `/webdav` prefix, URL-decodes the remainder, returns `"/"` for the collection root, `""` on any invalid/unsafe input.
- **`esp3d_webdav_vfs_path_from_destination(destination_header)`** (`esp3d_webdav_service.cpp:77-107`): used for `MOVE`/`COPY`/`MKCOL`'s `Destination` header, which is an absolute URL (`scheme://host/.../webdav/...`) — finds the `/webdav` segment anywhere in the URL and applies the same decode+traversal check to the tail.

Resulting VFS paths are handed to `globalFs` (`main/modules/filesystem/esp3d_globalfs.h`), the filesystem abstraction shared with the rest of ESP3D-X (flash LittleFS and, if present, SD card, distinguished by a `/fs`/`/sd` header prefix — `ESP3D_FLASH_FS_HEADER`/`ESP3D_SD_FS_HEADER`). Every handler follows the same `accessFS()` / operate / `releaseFS()` pattern used elsewhere in the codebase for concurrency-safe filesystem access.

`MOVE`/`COPY` additionally refuse cross-filesystem operations: `globalFs.getFSType(source) != globalFs.getFSType(destination)` → `400 Not allowed` (`esp3d_webdav_move.cpp:126-133`, `esp3d_webdav_copy.cpp` has the same shape via the FS-root rejection block).

Requests against the bare root or an FS root itself (`/`, `ESP3D_FLASH_FS_HEADER`, `ESP3D_SD_FS_HEADER`, with or without trailing slash) are rejected with `400 Not allowed` for `DELETE`/`MKCOL`/`MOVE`/`COPY`/`LOCK`/`UNLOCK` — you cannot delete/lock a filesystem root through WebDAV.

---

## Method behavior notes

- **GET/HEAD** (`esp3d_webdav_get.cpp`, `esp3d_webdav_head.cpp`): standard file download / metadata; `404` if not found, `405` if the target is a directory. GET streams the file via `httpd_resp_send_chunk()` in `STREAM_CHUNK_SIZE` blocks and verifies total bytes sent match `st_size`.
- **PUT** (`esp3d_webdav_put.cpp`): creates or overwrites (`overwrite = true` by default — there is no `If-None-Match` / no-overwrite semantics). `412` if a directory exists at that path. Checks free space via `globalFs.getSpaceInfo()` before writing (`507` if insufficient). Streams the body in `STREAM_CHUNK_SIZE * 4` chunks (`CHUNK_PUT_BUFFER_SIZE`) into a heap-allocated buffer.
- **DELETE** (`esp3d_webdav_delete.cpp`): `rmdir()` or `remove()` depending on entry type; `404` if missing.
- **MKCOL** (`esp3d_webdav_mkcol.cpp`): creates a directory; unusually, it also honors a `Destination` header to override the target path if present (this deviates from the WebDAV spec, where MKCOL normally has no `Destination` header — request URI alone determines the target). `409` if the target already exists.
- **MOVE** (`esp3d_webdav_move.cpp`): `Destination` + `Overwrite: T/F` headers. Deletes an existing destination before renaming if `overwrite` allows it and file/directory kind matches; `412` if source and destination kinds differ (file vs directory) or overwrite is disallowed; `204` (not `201`) if the destination already existed and was replaced.
- **COPY** (`esp3d_webdav_copy.cpp`): file-only (directories → `413 Request Entity Too Large`, used here as "source is a directory", not the standard WebDAV meaning). Same `Destination`/`Overwrite` handling as MOVE, chunked read/write copy (`CHUNK_COPY_BUFFER_SIZE = STREAM_CHUNK_SIZE * 4`), `507` on insufficient space.
- **PROPFIND** (`esp3d_webdav_propfind.cpp`): supports `Depth: 0` and `Depth: 1` (anything else, including `infinity`, is clamped to `1` — `esp3d_webdav_propfind.cpp:73-76`). Returns a minimal, **non-standard** property set per resource — `esp3d:getlastmodified`, `esp3d:creationdate`, `esp3d:displayname`, plus `D:resourcetype`/`esp3d:getcontentlength`. These use a custom `esp3d:` namespace (declared as `xmlns:esp3d="DAV:"`, which is actually the standard `DAV:` namespace URI reused under a non-standard prefix) instead of the standard `D:getlastmodified`/`D:displayname`/`D:getcontentlength` WebDAV property names — clients that only recognize the standard `D:` prefix for these properties may not display them correctly. Directory quota reporting (`quota-available-bytes`/`quota-used-bytes`) is implemented but commented out (`esp3d_webdav_propfind.cpp:139-156`) — the comment notes Windows 11 doesn't use it, so it wasn't worth enabling.
- **PROPPATCH** — see TODO below.
- **LOCK** (`esp3d_webdav_lock.cpp`): does not implement real locking — it stats the target (404 if missing) and returns a **freshly generated** UUID-based lock token (`generateUUID()`) every time, with no persisted lock state or shared-with-other-clients enforcement. This satisfies clients (e.g. Windows Explorer, macOS Finder) that require a successful LOCK response before PUT/DELETE, without providing any actual mutual exclusion.
- **UNLOCK** (`esp3d_webdav_unlock.cpp`): stats the target and returns `204`; the handler explicitly comments `// Nothing to do here because we don't support locking actually` (`esp3d_webdav_unlock.cpp:73`).

  **Confirmed intentional (maintainer, 2026-07-25):** the missing WebDAV lock semantics are
  not considered a gap. WebDAV `LOCK`/`UNLOCK` exist to coordinate *concurrent WebDAV
  clients* editing the same resource, but every handler already goes through
  `globalFs.accessFS()` / `releaseFS()` (see [URI-to-filesystem-path
  mapping](#uri-to-filesystem-path-mapping)), which only ever grants one accessor to a
  given filesystem at a time across the whole pendant (WebDAV, WebUI, gcode host, SD
  sharing, …). That single-accessor gate already prevents conflicting concurrent
  read/write access at the filesystem level, so a real WebDAV lock manager would add
  client-visible lock semantics without changing the actual safety guarantee — the fake
  LOCK/UNLOCK exists purely so lock-requiring clients (Explorer, Finder) get the response
  shape they expect, not to paper over a real concurrency hole.
- **OPTIONS** (`esp3d_webdav_options.cpp`): returns `200` with the `Allow`/`DAV` headers set by `httpd_resp_set_webdav_hdr()`; no body.

**Write rejection during active G-code streaming** (added 2026-07-25): `PUT`, `DELETE`,
`MKCOL`, `COPY`, and `MOVE` all check `ESP3DHttpService::isStreamingActive()`
(`gcodeHostService.getState() == ESP3DGcodeHostState::processing`) before touching the
filesystem, and reject immediately with `503` (`"The web server is temporarily unable to
handle your request"`) if a stream is active — instead of proceeding and contending with
the streaming task for the flash bus. `PROPPATCH` is exempt (it never writes — see below).

This new gate only changes behavior for **flash**-targeted requests. `GET`/`HEAD`/
`PROPFIND`/`LOCK`/`UNLOCK`/`OPTIONS` are unaffected by it and remain read-only/safe on
flash during streaming (flash access has no busy-state gate, so ordinary reads never
contended for it). For **SD**-targeted requests, reads were already rejected before this
change: `ESP3DSd::accessFS()` is a non-blocking busy-state check that returns `false`
(→ `503` "Failed to access FS") the moment `gcodeHostService` marks the SD card busy for
the stream — this applies to every WebDAV method that calls `globalFs.accessFS()` on an SD
path, including `GET`/`HEAD`/`PROPFIND`, not just the write methods. That SD behavior is
pre-existing and unrelated to `isStreamingActive()`. See
[docs/guides/ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).

### Known TODO — PROPPATCH is unimplemented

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

The request payload (the actual property-change instructions) is never read or applied — PROPPATCH silently succeeds by returning whatever PROPFIND would return for the same URI, without making any change. Clients that set custom properties (e.g. some sync clients tagging sync state) will believe the write succeeded.

---

## Authentication

✅ **Fixed 2026-07-25.** All 10 handlers that mutate or read filesystem/URL state
(`GET`, `HEAD`, `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `PROPFIND`, `LOCK`, `UNLOCK`) now
call `ESP3DHttpService::getAuthenticationLevel()` — the same check used by `/command` and
`/files` — right after the `webdavActive()` gate, and return `not_authenticated_handler()`
(HTTP 401) when the level is `guest`.

`OPTIONS` is intentionally left unauthenticated: it only advertises the `Allow`/`DAV`
capability headers (no filesystem access), and WebDAV clients (Windows Explorer, macOS
Finder, …) conventionally probe it before presenting credentials — requiring auth on it
would break capability discovery for no security benefit. `PROPPATCH` needs no separate
check since it only ever delegates to `webdav_propfind_handler` (already protected).

Since standard OS WebDAV clients rely on HTTP Basic auth (not the WebUI's session-cookie
flow) to prompt for credentials, `ESP3DHttpService::not_authenticated_handler()`
(`main/modules/http/handlers/authentication/esp3d_not_authenticated.cpp`) now also sends
a `WWW-Authenticate: Basic realm="webdav"` header on 401 responses, scoped to `/webdav/*`
URIs only (so it doesn't trigger the browser's native credential popup on WebUI requests,
which use their own login form). Credential verification reuses the existing Basic-auth
support in `getAuthenticationLevel()` (`esp3d_http_service.cpp:1030`,
`generate_http_auth_basic_digest()`) — no new auth mechanism was introduced. Only HTTP
Basic is supported (no Digest); on the primary pendant board (no PSRAM, `HTTPS_SERVICE`
unavailable — see `docs/guides/https_tls_setup.md`) this still means credentials travel
in the clear, so WebDAV should still be treated as trusted-network-only there.

---

## Settings

| Setting | Purpose |
|---|---|
| `esp3d_webdav_on` (`esp3d_settings_defs.inc:629`) | Runtime enable/disable, read by `webdavActive(true)` at HTTP service `begin()` (`esp3d_http_service.cpp:310`) |

---

## mDNS advertisement

`_webdav._tcp` is registered on the HTTP port when `ESP3D_WEBDAV_SERVICES_FEATURE` is compiled in and WebDAV is on — see [mdns.md](mdns-services.md).

---

## Appendix: Key files

| File | Role |
|---|---|
| `main/modules/webdav/esp3d_webdav_service.h` | `ESP3D_WEBDAV_ROOT`/`ESP3D_WEBDAV_METHODS` constants, path-mapping function declarations |
| `main/modules/webdav/esp3d_webdav_service.cpp` | Path mapping + traversal rejection, `httpd_resp_set_webdav_hdr()` |
| `main/modules/http/handlers/webdav/esp3d_webdav_get.cpp` | GET |
| `main/modules/http/handlers/webdav/esp3d_webdav_head.cpp` | HEAD |
| `main/modules/http/handlers/webdav/esp3d_webdav_put.cpp` | PUT |
| `main/modules/http/handlers/webdav/esp3d_webdav_delete.cpp` | DELETE |
| `main/modules/http/handlers/webdav/esp3d_webdav_mkcol.cpp` | MKCOL |
| `main/modules/http/handlers/webdav/esp3d_webdav_move.cpp` | MOVE |
| `main/modules/http/handlers/webdav/esp3d_webdav_copy.cpp` | COPY |
| `main/modules/http/handlers/webdav/esp3d_webdav_propfind.cpp` | PROPFIND |
| `main/modules/http/handlers/webdav/esp3d_webdav_proppatch.cpp` | PROPPATCH (stub — see TODO) |
| `main/modules/http/handlers/webdav/esp3d_webdav_lock.cpp` | LOCK (fake token, no real locking) |
| `main/modules/http/handlers/webdav/esp3d_webdav_unlock.cpp` | UNLOCK (no-op) |
| `main/modules/http/handlers/webdav/esp3d_webdav_options.cpp` | OPTIONS |
| `main/modules/http/handlers/webdav/esp3d_http_response.cpp` | `http_send_response()` — shared status-code-to-string mapping for all WebDAV responses |
| `main/modules/http/esp3d_http_service.cpp:610-791` | Route registration for all 12 methods |
| `main/modules/filesystem/esp3d_globalfs.h` | Filesystem abstraction (flash/SD) used by all handlers |

## Appendix: Uncertainty / not verified

- Whether any WebDAV client compatibility testing (Windows Explorer / macOS Finder / rclone / davfs2) has been done against this class-1, no-real-lock implementation was not found in the code or docs — worth checking with whoever added the feature if compatibility issues are reported. The lack of real locking is a confirmed intentional design choice (see [LOCK](#method-behavior-notes) above), not an oversight — `accessFS()`/`releaseFS()` already serializes filesystem access across the whole pendant.
- Basic-auth credential verification and the `WWW-Authenticate` challenge were added 2026-07-25 by wiring in the existing `getAuthenticationLevel()`/`generate_http_auth_basic_digest()` machinery already used by `/command`/`/files` — not a new mechanism. Not re-verified on real WebDAV client hardware/software in this pass (Explorer/Finder Basic-auth prompt flow, credential caching behavior) — worth a manual check.
