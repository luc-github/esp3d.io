---
title: "WebDAV — ESP3D-X-Referenz"
---

> **Umfang:** `main/modules/webdav/esp3d_webdav_service.{h,cpp}` und `main/modules/http/handlers/webdav/*` — ein WebDAV-Endpunkt (Klasse 1, ohne Sperren), der die Dateisysteme des Handbediengeräts über HTTP bereitstellt.

Absicherung: `ESP3D_WEBDAV_SERVICES_FEATURE` (CMake-Option `WEBDAV_SERVICES`, Standard **OFF** — `CMakeLists.txt:84`). Ein/Aus zur Laufzeit: Einstellung `esp3d_webdav_on`.

Entsprechend dem WiFi-Rollenmodell des Projekts ist WebDAV Teil des "remote"-Web-Stacks und soll **nicht** zusammen mit `SOCKET_CLIENT_SERVICE` (WiFi-CNC) laufen — siehe `cmake/sanity_check.cmake` und [feature_resource_matrix.md](feature-resource-matrix.md).

---

## Unterstützte Methoden

Registriert als ein URI-Muster pro HTTP-Methode, alle passen zu `"/" ESP3D_WEBDAV_ROOT "/?*"` (`ESP3D_WEBDAV_ROOT = "webdav"`, `esp3d_webdav_service.h:29`):

| Methode | Handler | Datei |
|---|---|---|
| `GET` | `webdav_get_handler` | `esp3d_webdav_get.cpp` |
| `HEAD` | `webdav_head_handler` | `esp3d_webdav_head.cpp` |
| `PUT` | `webdav_put_handler` | `esp3d_webdav_put.cpp` |
| `DELETE` | `webdav_delete_handler` | `esp3d_webdav_delete.cpp` |
| `MKCOL` | `webdav_mkcol_handler` | `esp3d_webdav_mkcol.cpp` |
| `MOVE` | `webdav_move_handler` | `esp3d_webdav_move.cpp` |
| `COPY` | `webdav_copy_handler` | `esp3d_webdav_copy.cpp` |
| `PROPFIND` | `webdav_propfind_handler` | `esp3d_webdav_propfind.cpp` |
| `PROPPATCH` | `webdav_proppatch_handler` | `esp3d_webdav_proppatch.cpp` — **Stub, siehe TODO unten** |
| `LOCK` | `webdav_lock_handler` | `esp3d_webdav_lock.cpp` — gefälschte Sperre (siehe unten) |
| `UNLOCK` | `webdav_unlock_handler` | `esp3d_webdav_unlock.cpp` — No-op (siehe unten) |
| `OPTIONS` | `webdav_options_handler` | `esp3d_webdav_options.cpp` |

Routenregistrierung: `main/modules/http/esp3d_http_service.cpp:610-791`. Alle 12 Handler werden gemeinsam in `ESP3DHttpService::end()` abgemeldet (`esp3d_http_service.cpp:892-894`) und zur Laufzeit durch `webdavActive()` abgesichert — die erste Prüfung jedes Handlers ist `if (!esp3dHttpService.webdavActive()) return 400 "Webdav not active"`.

Der `Allow`-Antwort-Header gibt `ESP3D_WEBDAV_METHODS = "PUT, GET, HEAD, DELETE, COPY, MOVE, PROPFIND, MKCOL, OPTIONS"` an (`esp3d_webdav_service.h:31-34`) — beachten Sie, dass diese Liste LOCK/UNLOCK/PROPPATCH **auslässt**, obwohl diese Methoden registriert sind und antworten.

Dies ist ein WebDAV-Server der **Klasse 1** (keine echte Sperre), angekündigt über den `DAV: 1`-Antwort-Header (`httpd_resp_set_webdav_hdr()`, `esp3d_webdav_service.cpp:109-172`).

---

## Zuordnung von URI zu Dateisystempfad

Zwei Helfer in `esp3d_webdav_service.cpp` übersetzen WebDAV-URIs in VFS-Pfade; beide weisen Path-Traversal ab (`..` oder `\` an beliebiger Stelle im dekodierten Pfad — `webdav_path_rejects_traversal()`, `esp3d_webdav_service.cpp:35-43`):

- **`esp3d_webdav_vfs_path_from_req_uri(req->uri)`** (`esp3d_webdav_service.cpp:47-75`): schneidet das Präfix `/webdav` ab, dekodiert den Rest per URL-Dekodierung, gibt `"/"` für die Wurzel der Collection zurück und `""` bei jeder ungültigen/unsicheren Eingabe.
- **`esp3d_webdav_vfs_path_from_destination(destination_header)`** (`esp3d_webdav_service.cpp:77-107`): wird für den `Destination`-Header von `MOVE`/`COPY`/`MKCOL` verwendet, der eine absolute URL ist (`scheme://host/.../webdav/...`) — findet das Segment `/webdav` an beliebiger Stelle in der URL und wendet dieselbe Decode- und Traversal-Prüfung auf den Rest an.

Die resultierenden VFS-Pfade werden an `globalFs` (`main/modules/filesystem/esp3d_globalfs.h`) übergeben, die Abstraktion des Dateisystems, die mit dem Rest von ESP3D-X geteilt wird (LittleFS im Flash-Speicher und, falls vorhanden, SD-Karte, unterschieden durch ein `/fs`/`/sd`-Präfix im Header — `ESP3D_FLASH_FS_HEADER`/`ESP3D_SD_FS_HEADER`). Jeder Handler folgt demselben Muster `accessFS()` / Operation / `releaseFS()`, das im übrigen Code für nebenläufigsicheren Zugriff auf das Dateisystem verwendet wird.

`MOVE`/`COPY` verweigern zusätzlich Operationen über Dateisystemgrenzen hinweg: `globalFs.getFSType(source) != globalFs.getFSType(destination)` → `400 Not allowed` (`esp3d_webdav_move.cpp:126-133`, `esp3d_webdav_copy.cpp` hat dieselbe Struktur über den Block zur Ablehnung der FS-Wurzel).

Anfragen an die nackte Wurzel oder an eine FS-Wurzel selbst (`/`, `ESP3D_FLASH_FS_HEADER`, `ESP3D_SD_FS_HEADER`, mit oder ohne abschließenden Schrägstrich) werden mit `400 Not allowed` abgelehnt für `DELETE`/`MKCOL`/`MOVE`/`COPY`/`LOCK`/`UNLOCK` — eine Dateisystemwurzel kann nicht über WebDAV gelöscht/gesperrt werden.

---

## Hinweise zum Verhalten der Methoden

- **GET/HEAD** (`esp3d_webdav_get.cpp`, `esp3d_webdav_head.cpp`): standardmäßiger Datei-Download / Metadaten; `404`, wenn nicht gefunden, `405`, wenn das Ziel ein Verzeichnis ist. GET überträgt die Datei per `httpd_resp_send_chunk()` in Blöcken von `STREAM_CHUNK_SIZE` und prüft, ob die insgesamt gesendeten Bytes mit `st_size` übereinstimmen.
- **PUT** (`esp3d_webdav_put.cpp`): erstellt oder überschreibt (`overwrite = true` standardmäßig — es gibt keine `If-None-Match`-/No-Overwrite-Semantik). `412`, wenn an diesem Pfad ein Verzeichnis existiert. Prüft den freien Speicher über `globalFs.getSpaceInfo()` vor dem Schreiben (`507`, wenn nicht ausreichend). Überträgt den Body in Chunks von `STREAM_CHUNK_SIZE * 4` (`CHUNK_PUT_BUFFER_SIZE`) in einen im Heap allozierten Puffer.
- **DELETE** (`esp3d_webdav_delete.cpp`): `rmdir()` oder `remove()` je nach Eintragstyp; `404`, wenn nicht vorhanden.
- **MKCOL** (`esp3d_webdav_mkcol.cpp`): erstellt ein Verzeichnis; ungewöhnlicherweise wertet es auch einen `Destination`-Header aus, um den Zielpfad zu überschreiben, falls vorhanden (das weicht von der WebDAV-Spezifikation ab, wo MKCOL normalerweise keinen `Destination`-Header hat — allein die Request-URI bestimmt das Ziel). `409`, wenn das Ziel bereits existiert.
- **MOVE** (`esp3d_webdav_move.cpp`): Header `Destination` + `Overwrite: T/F`. Löscht ein vorhandenes Ziel vor dem Umbenennen, wenn `overwrite` dies erlaubt und die Art von Datei/Verzeichnis übereinstimmt; `412`, wenn sich Art von Quelle und Ziel unterscheiden (Datei vs. Verzeichnis) oder das Überschreiben nicht erlaubt ist; `204` (nicht `201`), wenn das Ziel bereits existierte und ersetzt wurde.
- **COPY** (`esp3d_webdav_copy.cpp`): nur Dateien (Verzeichnisse → `413 Request Entity Too Large`, hier verwendet als "Quelle ist ein Verzeichnis", nicht die Standard-Bedeutung bei WebDAV). Dieselbe Behandlung von `Destination`/`Overwrite` wie bei MOVE, kopieren in Chunks beim Lesen/Schreiben (`CHUNK_COPY_BUFFER_SIZE = STREAM_CHUNK_SIZE * 4`), `507` bei unzureichendem Speicher.
- **PROPFIND** (`esp3d_webdav_propfind.cpp`): unterstützt `Depth: 0` und `Depth: 1` (alles andere, einschließlich `infinity`, wird auf `1` begrenzt — `esp3d_webdav_propfind.cpp:73-76`). Gibt pro Ressource einen minimalen, **nicht standardisierten** Satz von Eigenschaften zurück — `esp3d:getlastmodified`, `esp3d:creationdate`, `esp3d:displayname`, plus `D:resourcetype`/`esp3d:getcontentlength`. Diese verwenden einen eigenen `esp3d:`-Namespace (deklariert als `xmlns:esp3d="DAV:"`, was eigentlich die Standard-Namespace-URI `DAV:` unter einem nicht standardisierten Präfix ist) anstelle der standardisierten WebDAV-Eigenschaftsnamen `D:getlastmodified`/`D:displayname`/`D:getcontentlength` — Clients, die für diese Eigenschaften nur das Standardpräfix `D:` erkennen, geben sie möglicherweise nicht korrekt an. Die Meldung von Verzeichnis-Quotas (`quota-available-bytes`/`quota-used-bytes`) ist implementiert, aber auskommentiert (`esp3d_webdav_propfind.cpp:139-156`) — der Kommentar weist darauf hin, dass Windows 11 es nicht verwendet, daher war es nicht wert, es zu aktivieren.
- **PROPPATCH** — siehe TODO unten.
- **LOCK** (`esp3d_webdav_lock.cpp`): implementiert keine echte Sperre — es prüft das Ziel (404, wenn nicht vorhanden) und gibt jedes Mal ein **neu generiertes**, auf einer UUID basierendes Lock-Token zurück (`generateUUID()`), ohne gespeicherten Lock-Zustand und ohne Durchsetzung einer Freigabe an andere Clients. Das erfüllt Clients (z. B. Windows Explorer, macOS Finder), die eine erfolgreiche LOCK-Antwort vor PUT/DELETE verlangen, ohne echte gegenseitige Ausschließung anzubieten.
- **UNLOCK** (`esp3d_webdav_unlock.cpp`): prüft das Ziel und gibt `204` zurück; der Handler kommentiert ausdrücklich `// Nothing to do here because we don't support locking actually` (`esp3d_webdav_unlock.cpp:73`).

  **Bestätigt als absichtlich (Maintainer, 2026-07-25):** Die fehlenden WebDAV-Lock-Semantiken
  werden nicht als Lücke angesehen. WebDAV `LOCK`/`UNLOCK` existieren, um *nebenläufige
  WebDAV-Clients* zu koordinieren, die an derselben Ressource bearbeiten, aber jeder Handler
  läuft bereits durch `globalFs.accessFS()` / `releaseFS()` (siehe [Zuordnung von URI zu
  Dateisystempfad](#zuordnung-von-uri-zu-dateisystempfad)), was über das gesamte Handbediengerät
  hinweg (WebDAV, WebUI, gcode host, SD-Sharing, …) immer nur einen Zugriffspfad auf ein
  gegebenes Dateisystem zur Zeit gewährt. Dieses Single-Accessor-Tor verhindert bereits
  widersprüchlichen gleichzeitigen Lese-/Schreibzugriff auf Dateisystemebene, ein echter
  WebDAV-Lock-Manager würde also nur für Client-sichtbare Lock-Semantik sorgen, ohne die
  eigentliche Sicherheitsgarantie zu ändern — das gefälschte LOCK/UNLOCK existiert rein
  dafür, dass Clients, die einen Lock verlangen (Explorer, Finder), die von ihnen erwartete
  Antwortform erhalten, nicht um eine echte Nebenläufigkeitslücke zu kaschieren.
- **OPTIONS** (`esp3d_webdav_options.cpp`): gibt `200` mit den von `httpd_resp_set_webdav_hdr()`
  gesetzten `Allow`/`DAV`-Headern zurück; ohne Body.

**Schreibablehnung während aktiver G-Code-Übertragung** (hinzugefügt 2026-07-25): `PUT`, `DELETE`,
`MKCOL`, `COPY` und `MOVE` prüfen alle `ESP3DHttpService::isStreamingActive()`
(`gcodeHostService.getState() == ESP3DGcodeHostState::processing`), bevor sie auf das
Dateisystem zugreifen, und lehnen sofort mit `503` ab
(`"The web server is temporarily unable to handle your request"`), wenn ein Stream aktiv ist —
anstatt fortzufahren und mit der Streaming-Aufgabe um den Flash-Bus zu konkurrieren.
`PROPPATCH` ist ausgenommen (es schreibt nie — siehe unten).

Dieses neue Tor ändert das Verhalten nur für Anfragen mit Ziel **Flash**. `GET`/`HEAD`/
`PROPFIND`/`LOCK`/`UNLOCK`/`OPTIONS` sind davon nicht betroffen und bleiben während des
Streamings schreibgeschützt/sicher auf Flash (Flash-Zugriff hat kein Busy-State-Tor, normale
Lesevorgänge konkurrierten also nie darum). Für Anfragen mit Ziel **SD** wurden Lesevorgänge
bereits vor dieser Änderung abgelehnt: `ESP3DSd::accessFS()` ist eine nicht-blockierende
Busy-State-Prüfung, die `false` zurückgibt (→ `503` "Failed to access FS"), sobald
`gcodeHostService` die SD-Karte für den Stream als busy markiert — das gilt für jede
WebDAV-Methode, die `globalFs.accessFS()` auf einem SD-Pfad aufruft, einschließlich
`GET`/`HEAD`/`PROPFIND`, nicht nur für die Schreibmethoden. Dieses SD-Verhalten ist bereits
vorhanden und unabhängig von `isStreamingActive()`. Siehe
[docs/guides/ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).

### Bekanntes TODO — PROPPATCH ist nicht implementiert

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

Die Request-Payload (die eigentlichen Anweisungen zur Änderung von Eigenschaften) wird nie gelesen
oder angewendet — PROPPATCH gibt stillschweigend erfolgreich zurück, indem es liefert, was PROPFIND
für dieselbe URI liefern würde, ohne eine Änderung vorzunehmen. Clients, die benutzerdefinierte
Eigenschaften setzen (z. B. einige Sync-Clients, die den Sync-Zustand markieren), glauben, das
Schreiben sei erfolgreich gewesen.

---

## Authentifizierung

✅ **Behoben 2026-07-25.** Alle 10 Handler, die den Zustand des Dateisystems/der URL ändern oder
lesen (`GET`, `HEAD`, `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `PROPFIND`, `LOCK`, `UNLOCK`), rufen
jetzt `ESP3DHttpService::getAuthenticationLevel()` auf — dieselbe Prüfung, die `/command` und
`/files` verwenden — direkt nach dem `webdavActive()`-Tor und geben `not_authenticated_handler()`
(HTTP 401) zurück, wenn die Stufe `guest` ist.

`OPTIONS` ist bewusst nicht authentifiziert: Es gibt nur die Capability-Header `Allow`/`DAV` an
(kein Dateisystemzugriff), und WebDAV-Clients (Windows Explorer, macOS Finder, …) fragen sie
konventionell ab, bevor sie Zugangsdaten übermitteln — eine Authentifizierung dafür zu verlangen
würde die Capability-Ermittlung ohne Sicherheitsnutzen zerstören. `PROPPATCH` braucht keine
eigene Prüfung, da es nur an `webdav_propfind_handler` weiterleitet (bereits geschützt).

Da Standard-WebDAV-Clients des Betriebssystems auf HTTP-Basic-Authentifizierung (nicht auf den
Session-Cookie-Flow der WebUI) setzen, um nach Zugangsdaten zu fragen, sendet
`ESP3DHttpService::not_authenticated_handler()`
(`main/modules/http/handlers/authentication/esp3d_not_authenticated.cpp`) bei 401-Antworten jetzt
zusätzlich einen Header `WWW-Authenticate: Basic realm="webdav"`, beschränkt nur auf `/webdav/*`-URIs
(so dass er beim Browser nicht das native Zugangsdaten-Popup für WebUI-Anfragen auslöst, die ihr
eigenes Anmeldeformular verwenden). Die Prüfung der Zugangsdaten verwendet die vorhandene
Basic-Auth-Unterstützung in `getAuthenticationLevel()` (`esp3d_http_service.cpp:1030`,
`generate_http_auth_basic_digest()`) — es wurde kein neuer Authentifizierungsmechanismus
eingeführt. Es wird nur HTTP Basic unterstützt (kein Digest); auf dem primären
Handbediengerät-Board (kein PSRAM, `HTTPS_SERVICE` nicht verfügbar — siehe
`docs/guides/https_tls_setup.md`) bedeutet das weiterhin, dass Zugangsdaten im Klartext
übertragen werden, daher sollte WebDAV dort weiterhin nur als Zugriff aus einem vertrauenswürdigen
Netzwerk behandelt werden.

## Einstellungen

| Einstellung | Zweck |
|---|---|
| `esp3d_webdav_on` (`esp3d_settings_defs.inc:629`) | Aktivieren/Deaktivieren zur Laufzeit, wird von `webdavActive(true)` beim `begin()` des HTTP-Dienstes gelesen (`esp3d_http_service.cpp:310`) |

---

## mDNS-Advertisement

`_webdav._tcp` wird auf dem HTTP-Port registriert, wenn `ESP3D_WEBDAV_SERVICES_FEATURE` einkompiliert ist und WebDAV aktiv ist — siehe [mdns.md](mdns-services.md).

---

## Anhang: Wichtige Dateien

| Datei | Rolle |
|---|---|
| `main/modules/webdav/esp3d_webdav_service.h` | Konstanten `ESP3D_WEBDAV_ROOT`/`ESP3D_WEBDAV_METHODS`, Deklarationen der Pfad-Mapping-Funktionen |
| `main/modules/webdav/esp3d_webdav_service.cpp` | Pfad-Mapping + Ablehnung von Pfad-Traversal, `httpd_resp_set_webdav_hdr()` |
| `main/modules/http/handlers/webdav/esp3d_webdav_get.cpp` | GET |
| `main/modules/http/handlers/webdav/esp3d_webdav_head.cpp` | HEAD |
| `main/modules/http/handlers/webdav/esp3d_webdav_put.cpp` | PUT |
| `main/modules/http/handlers/webdav/esp3d_webdav_delete.cpp` | DELETE |
| `main/modules/http/handlers/webdav/esp3d_webdav_mkcol.cpp` | MKCOL |
| `main/modules/http/handlers/webdav/esp3d_webdav_move.cpp` | MOVE |
| `main/modules/http/handlers/webdav/esp3d_webdav_copy.cpp` | COPY |
| `main/modules/http/handlers/webdav/esp3d_webdav_propfind.cpp` | PROPFIND |
| `main/modules/http/handlers/webdav/esp3d_webdav_proppatch.cpp` | PROPFIND (Stub — siehe TODO) |
| `main/modules/http/handlers/webdav/esp3d_webdav_lock.cpp` | LOCK (nur simulierter Token, keine echte Sperre) |
| `main/modules/http/handlers/webdav/esp3d_webdav_unlock.cpp` | UNLOCK (No-op) |
| `main/modules/http/handlers/webdav/esp3d_webdav_options.cpp` | OPTIONS |
| `main/modules/http/handlers/webdav/esp3d_http_response.cpp` | `http_send_response()` — gemeinsame Zuordnung von Statuscode zu String für alle WebDAV-Antworten |
| `main/modules/http/esp3d_http_service.cpp:610-791` | Routenregistrierung für alle 12 Methoden |
| `main/modules/filesystem/esp3d_globalfs.h` | Dateisystem-Abstraktion (Flash/SD), die von allen Handlern verwendet wird |

## Anhang: Unsicherheiten / nicht überprüft

- Ob WebDAV-Client-Kompatibilitätstests (Windows Explorer / macOS Finder / rclone / davfs2) gegen diese Implementierung (class-1, ohne echte Sperre) durchgeführt wurden, ließ sich im Code oder in der Dokumentation nicht finden — falls Kompatibilitätsprobleme gemeldet werden, lohnt eine Rückfrage bei der Person, die das Feature hinzugefügt hat. Das Fehlen echter Sperren ist eine bestätigte, absichtliche Designentscheidung (siehe [LOCK](#hinweise-zum-verhalten-der-methoden) oben) und kein Versehen — `accessFS()`/`releaseFS()` serialisiert den Dateisystemzugriff bereits über das gesamte Handbediengerät.
- Die Überprüfung der Basic-Auth-Zugangsdaten und die `WWW-Authenticate`-Abfrage wurden am 2026-07-25 hinzugefügt, indem die vorhandene Mechanik `getAuthenticationLevel()`/`generate_http_auth_basic_digest()` eingebunden wurde, die bereits von `/command`/`/files` verwendet wird — kein neuer Mechanismus. In diesem Durchgang nicht erneut auf echter WebDAV-Client-Hardware/-Software überprüft (Basic-Auth-Abfrageablauf in Explorer/Finder, Verhalten des Zugangsdaten-Cachings) — eine manuelle Prüfung ist sinnvoll.
