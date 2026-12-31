---
title: "WebDAV — Riferimento ESP3D-X"
---

> **Ambito:** `main/modules/webdav/esp3d_webdav_service.{h,cpp}` e `main/modules/http/handlers/webdav/*` — un endpoint WebDAV (classe 1, senza locking) che espone i filesystem della pulsantiera tramite HTTP.

Protezione: `ESP3D_WEBDAV_SERVICES_FEATURE` (opzione CMake `WEBDAV_SERVICES`, predefinita **OFF** — `CMakeLists.txt:84`). Attivazione/disattivazione a runtime: impostazione `esp3d_webdav_on`.

Secondo il modello dei ruoli WiFi del progetto, WebDAV fa parte dello stack web "remoto" e **non** è destinato a funzionare insieme a `SOCKET_CLIENT_SERVICE` (WiFi-CNC) — vedi `cmake/sanity_check.cmake` e [feature_resource_matrix.md](feature-resource-matrix.md).

---

## Metodi supportati

Registrato come un pattern URI per ogni metodo HTTP, tutti corrispondenti a `"/" ESP3D_WEBDAV_ROOT "/?*"` (`ESP3D_WEBDAV_ROOT = "webdav"`, `esp3d_webdav_service.h:29`):

| Metodo | Handler | File |
|---|---|---|
| `GET` | `webdav_get_handler` | `esp3d_webdav_get.cpp` |
| `HEAD` | `webdav_head_handler` | `esp3d_webdav_head.cpp` |
| `PUT` | `webdav_put_handler` | `esp3d_webdav_put.cpp` |
| `DELETE` | `webdav_delete_handler` | `esp3d_webdav_delete.cpp` |
| `MKCOL` | `webdav_mkcol_handler` | `esp3d_webdav_mkcol.cpp` |
| `MOVE` | `webdav_move_handler` | `esp3d_webdav_move.cpp` |
| `COPY` | `webdav_copy_handler` | `esp3d_webdav_copy.cpp` |
| `PROPFIND` | `webdav_propfind_handler` | `esp3d_webdav_propfind.cpp` |
| `PROPPATCH` | `webdav_proppatch_handler` | `esp3d_webdav_proppatch.cpp` — **stub, vedi il TODO sotto** |
| `LOCK` | `webdav_lock_handler` | `esp3d_webdav_lock.cpp` — lock fittizio (vedi sotto) |
| `UNLOCK` | `webdav_unlock_handler` | `esp3d_webdav_unlock.cpp` — no-op (vedi sotto) |
| `OPTIONS` | `webdav_options_handler` | `esp3d_webdav_options.cpp` |

Registrazione delle rotte: `main/modules/http/esp3d_http_service.cpp:610-791`. Tutti e 12 gli handler vengono deregistrati insieme in `ESP3DHttpService::end()` (`esp3d_http_service.cpp:892-894`) e controllati a runtime da `webdavActive()` — il primo controllo di ogni handler è `if (!esp3dHttpService.webdavActive()) return 400 "Webdav not active"`.

L'header di risposta `Allow` pubblicizza `ESP3D_WEBDAV_METHODS = "PUT, GET, HEAD, DELETE, COPY, MOVE, PROPFIND, MKCOL, OPTIONS"` (`esp3d_webdav_service.h:31-34`) — nota che questo elenco **omette** LOCK/UNLOCK/PROPPATCH anche se questi metodi sono registrati e rispondono.

Questo è un server WebDAV di **classe 1** (senza locking reale) pubblicizzato tramite l'header di risposta `DAV: 1` (`httpd_resp_set_webdav_hdr()`, `esp3d_webdav_service.cpp:109-172`).

---

## Mappatura URI → percorso del filesystem

Due helper in `esp3d_webdav_service.cpp` traducono gli URI WebDAV in percorsi VFS, entrambi rifiutano il path traversal (`..` o `\` ovunque nel percorso decodificato — `webdav_path_rejects_traversal()`, `esp3d_webdav_service.cpp:35-43`):

- **`esp3d_webdav_vfs_path_from_req_uri(req->uri)`** (`esp3d_webdav_service.cpp:47-75`): rimuove il prefisso `/webdav`, decodifica l'URL della parte restante, restituisce `"/"` per la root della collection e `""` per qualsiasi input non valido/non sicuro.
- **`esp3d_webdav_vfs_path_from_destination(destination_header)`** (`esp3d_webdav_service.cpp:77-107`): usato per l'header `Destination` di `MOVE`/`COPY`/`MKCOL`, che è un URL assoluto (`scheme://host/.../webdav/...`) — trova il segmento `/webdav` ovunque nell'URL e applica lo stesso controllo di decodifica+traversal alla coda.

I percorsi VFS risultanti vengono passati a `globalFs` (`main/modules/filesystem/esp3d_globalfs.h`), l'astrazione del filesystem condivisa con il resto di ESP3D-X (LittleFS sulla flash e, se presente, la scheda SD, distinte da un prefisso `/fs`/`/sd` nell'header — `ESP3D_FLASH_FS_HEADER`/`ESP3D_SD_FS_HEADER`). Ogni handler segue lo stesso pattern `accessFS()` / operazione / `releaseFS()` usato altrove nel codebase per l'accesso al filesystem sicuro rispetto alla concorrenza.

`MOVE`/`COPY` rifiutano inoltre le operazioni tra filesystem diversi: `globalFs.getFSType(source) != globalFs.getFSType(destination)` → `400 Not allowed` (`esp3d_webdav_move.cpp:126-133`, `esp3d_webdav_copy.cpp` ha la stessa struttura tramite il blocco di rifiuto della root del FS).

Le richieste rivolte alla root nuda o a una root del FS stessa (`/`, `ESP3D_FLASH_FS_HEADER`, `ESP3D_SD_FS_HEADER`, con o senza slash finale) vengono rifiutate con `400 Not allowed` per `DELETE`/`MKCOL`/`MOVE`/`COPY`/`LOCK`/`UNLOCK` — non è possibile eliminare/bloccare la root di un filesystem tramite WebDAV.

---

## Note sul comportamento dei metodi

- **GET/HEAD** (`esp3d_webdav_get.cpp`, `esp3d_webdav_head.cpp`): download standard del file / metadati; `404` se non trovato, `405` se la destinazione è una directory. GET trasmette il file tramite `httpd_resp_send_chunk()` in blocchi di `STREAM_CHUNK_SIZE` e verifica che i byte totali inviati corrispondano a `st_size`.
- **PUT** (`esp3d_webdav_put.cpp`): crea o sovrascrive (`overwrite = true` per impostazione predefinita — non esiste la semantica `If-None-Match` / no-overwrite). `412` se in quel percorso esiste una directory. Verifica lo spazio libero tramite `globalFs.getSpaceInfo()` prima di scrivere (`507` se insufficiente). Trasmette il body in chunk di `STREAM_CHUNK_SIZE * 4` (`CHUNK_PUT_BUFFER_SIZE`) in un buffer allocato nell'heap.
- **DELETE** (`esp3d_webdav_delete.cpp`): `rmdir()` o `remove()` a seconda del tipo di voce; `404` se manca.
- **MKCOL** (`esp3d_webdav_mkcol.cpp`): crea una directory; insolitamente, rispetta anche un header `Destination` per sovrascrivere il percorso di destinazione se presente (ciò si discosta dalla specifica WebDAV, dove MKCOL normalmente non ha un header `Destination` — solo l'URI della richiesta determina la destinazione). `409` se la destinazione esiste già.
- **MOVE** (`esp3d_webdav_move.cpp`): header `Destination` + `Overwrite: T/F`. Elimina una destinazione esistente prima della rinomina se `overwrite` lo consente e il tipo file/directory coincide; `412` se i tipi di origine e destinazione differiscono (file vs directory) o se la sovrascrittura non è consentita; `204` (non `201`) se la destinazione esisteva già ed è stata sostituita.
- **COPY** (`esp3d_webdav_copy.cpp`): solo file (directory → `413 Request Entity Too Large`, usato qui come "l'origine è una directory", non con il significato WebDAV standard). Stessa gestione di `Destination`/`Overwrite` di MOVE, copia con lettura/scrittura a chunk (`CHUNK_COPY_BUFFER_SIZE = STREAM_CHUNK_SIZE * 4`), `507` in caso di spazio insufficiente.
- **PROPFIND** (`esp3d_webdav_propfind.cpp`): supporta `Depth: 0` e `Depth: 1` (qualsiasi altro valore, incluso `infinity`, viene limitato a `1` — `esp3d_webdav_propfind.cpp:73-76`). Restituisce un set di proprietà minimo e **non standard** per ogni risorsa — `esp3d:getlastmodified`, `esp3d:creationdate`, `esp3d:displayname`, più `D:resourcetype`/`esp3d:getcontentlength`. Queste usano un namespace personalizzato `esp3d:` (dichiarato come `xmlns:esp3d="DAV:"`, che in realtà è l'URI del namespace standard `DAV:` riusato con un prefisso non standard) invece dei nomi di proprietà WebDAV standard `D:getlastmodified`/`D:displayname`/`D:getcontentlength` — i client che riconoscono solo il prefisso standard `D:` per queste proprietà potrebbero non visualizzarle correttamente. La segnalazione della quota della directory (`quota-available-bytes`/`quota-used-bytes`) è implementata ma commentata (`esp3d_webdav_propfind.cpp:139-156`) — il commento nota che Windows 11 non la usa, quindi non è valsa la pena attivarla.
- **PROPPATCH** — vedi il TODO sotto.
- **LOCK** (`esp3d_webdav_lock.cpp`): non implementa il locking reale — esegue stat sulla destinazione (404 se manca) e restituisce ogni volta un lock token basato su UUID **appena generato** (`generateUUID()`), senza uno stato di lock persistito né un'imposizione di condivisione con altri client. Questo soddisfa i client (ad es. Esplora risorse di Windows, Finder di macOS) che richiedono una risposta LOCK riuscita prima di PUT/DELETE, senza fornire alcuna vera esclusione reciproca.
- **UNLOCK** (`esp3d_webdav_unlock.cpp`): esegue stat sulla destinazione e restituisce `204`; l'handler commenta esplicitamente `// Nothing to do here because we don't support locking actually` (`esp3d_webdav_unlock.cpp:73`).

  **Confermato come intenzionale (manutentore, 2026-07-25):** la mancanza della semantica di lock
  WebDAV non è considerata una lacuna. I `LOCK`/`UNLOCK` WebDAV esistono per coordinare *client
  WebDAV concorrenti* che modificano la stessa risorsa, ma ogni handler passa già attraverso
  `globalFs.accessFS()` / `releaseFS()` (vedi [Mappatura URI → percorso del
  filesystem](#mappatura-uri--percorso-del-filesystem)), che concede un solo accessore a un dato
  filesystem alla volta in tutta la pulsantiera (WebDAV, WebUI, gcode host, condivisione SD,
  …). Quel gate a accessore singolo impedisce già gli accessi in lettura/scrittura concorrenti
  in conflitto a livello di filesystem, quindi un vero gestore di lock WebDAV aggiungerebbe
  semantica di lock visibile ai client senza cambiare la garanzia di sicurezza effettiva — il
  LOCK/UNLOCK fittizio esiste puramente perché i client che richiedono il lock (Esplora risorse,
  Finder) ricevano la forma di risposta che aspettano, non per coprire un vero buco di concorrenza.
- **OPTIONS** (`esp3d_webdav_options.cpp`): restituisce `200` con gli header `Allow`/`DAV` impostati da `httpd_resp_set_webdav_hdr()`; nessun body.

**Rifiuto delle scritture durante lo streaming G-code attivo** (aggiunto il 2026-07-25): `PUT`, `DELETE`,
`MKCOL`, `COPY` e `MOVE` controllano tutti `ESP3DHttpService::isStreamingActive()`
(`gcodeHostService.getState() == ESP3DGcodeHostState::processing`) prima di toccare il
filesystem e rifiutano immediatamente con `503` (`"The web server is temporarily unable to
handle your request"`) se uno stream è attivo — invece di procedere e contendersi il bus
della flash con il task di streaming. `PROPPATCH` è esentato (non scrive mai — vedi sotto).

Questo nuovo gate cambia il comportamento solo per le richieste dirette alla **flash**. `GET`/`HEAD`/
`PROPFIND`/`LOCK`/`UNLOCK`/`OPTIONS` non ne sono influenzati e restano in sola lettura/sicuri sulla
flash durante lo streaming (l'accesso alla flash non ha un gate di stato occupied, quindi le letture
ordinarie non si contendevano mai). Per le richieste dirette alla **SD**, le letture erano già
rifiutate prima di questa modifica: `ESP3DSd::accessFS()` è un controllo non bloccante dello stato
occupied che restituisce `false` (→ `503` "Failed to access FS") nel momento in cui
`gcodeHostService` segna la scheda SD occupied per lo stream — questo vale per ogni metodo WebDAV che
chiama `globalFs.accessFS()` su un percorso SD, inclusi `GET`/`HEAD`/`PROPFIND`, non solo i metodi di
scrittura. Quel comportamento della SD è preesistente e non è correlato a `isStreamingActive()`. Vedi
[docs/guides/ESP32_Flash_Conflict_Management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ESP32_Flash_Conflict_Management.md).

### TODO noto — PROPPATCH non è implementato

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

Il payload della richiesta (le effettive istruzioni di modifica delle proprietà) non viene mai letto né applicato — PROPPATCH riesce silenziosamente restituendo quello che PROPFIND restituirbbe per lo stesso URI, senza apportare alcuna modifica. I client che impostano proprietà personalizzate (ad es. alcuni client di sincronizzazione che contrassegnano lo stato di sync) crederanno che la scrittura sia riuscita.

---

## Autenticazione

✅ **Risolto il 2026-07-25.** Tutti e 10 gli handler che modificano o leggono lo stato del
filesystem/dell'URL (`GET`, `HEAD`, `PUT`, `DELETE`, `MKCOL`, `MOVE`, `COPY`, `PROPFIND`, `LOCK`,
`UNLOCK`) ora chiamano `ESP3DHttpService::getAuthenticationLevel()` — lo stesso controllo usato da
`/command` e `/files` — subito dopo il gate `webdavActive()`, e restituiscono
`not_authenticated_handler()` (HTTP 401) quando il livello è `guest`.

`OPTIONS` è lasciato volutamente senza autenticazione: pubblicizza solo gli header di capability
`Allow`/`DAV` (nessun accesso al filesystem) e i client WebDAV (Esplora risorse di Windows, Finder di
macOS, …) lo sondano convenzionalmente prima di presentare le credenziali — richiedere l'autenticazione
su di esso romperebbe il discovery delle capability senza alcun beneficio per la sicurezza.
`PROPPATCH` non ha bisogno di un controllo separato poiché delega sempre a `webdav_propfind_handler`
(già protetto).

Poiché i client WebDAV standard del sistema operativo si basano sull'autenticazione HTTP Basic (non
sul flusso di cookie di sessione della WebUI) per chiedere le credenziali,
`ESP3DHttpService::not_authenticated_handler()`
(`main/modules/http/handlers/authentication/esp3d_not_authenticated.cpp`) ora invia anche un header
`WWW-Authenticate: Basic realm="webdav"` nelle risposte 401, limitato agli URI `/webdav/*` (così non
innesca il popup nativo di credenziali del browser sulle richieste della WebUI, che usano il proprio
form di login). La verifica delle credenziali riusa il supporto esistente per l'autenticazione Basic in
`getAuthenticationLevel()` (`esp3d_http_service.cpp:1030`, `generate_http_auth_basic_digest()`) — non
è stato introdotto alcun nuovo meccanismo di autenticazione. È supportato solo HTTP Basic (niente
Digest); sulla scheda principale della pulsantiera (senza PSRAM, `HTTPS_SERVICE` non disponibile — vedi
`docs/guides/https_tls_setup.md`) questo significa ancora che le credenziali viaggiano in chiaro, quindi
lì WebDAV dovrebbe comunque essere trattato come riservato alle reti fidate.

## Impostazioni

| Impostazione | Scopo |
|---|---|
| `esp3d_webdav_on` (`esp3d_settings_defs.inc:629`) | Abilitazione/disabilitazione a runtime, letta da `webdavActive(true)` nella `begin()` del servizio HTTP (`esp3d_http_service.cpp:310`) |

---

## Annuncio mDNS

`_webdav._tcp` viene registrato sulla porta HTTP quando `ESP3D_WEBDAV_SERVICES_FEATURE` è compilato e WebDAV è attivo — vedi [mdns.md](mdns-services.md).

---

## Appendice: File principali

| File | Ruolo |
|---|---|
| `main/modules/webdav/esp3d_webdav_service.h` | Costanti `ESP3D_WEBDAV_ROOT`/`ESP3D_WEBDAV_METHODS`, dichiarazioni delle funzioni di mappatura dei percorsi |
| `main/modules/webdav/esp3d_webdav_service.cpp` | Mappatura dei percorsi + rifiuto del traversal, `httpd_resp_set_webdav_hdr()` |
| `main/modules/http/handlers/webdav/esp3d_webdav_get.cpp` | GET |
| `main/modules/http/handlers/webdav/esp3d_webdav_head.cpp` | HEAD |
| `main/modules/http/handlers/webdav/esp3d_webdav_put.cpp` | PUT |
| `main/modules/http/handlers/webdav/esp3d_webdav_delete.cpp` | DELETE |
| `main/modules/http/handlers/webdav/esp3d_webdav_mkcol.cpp` | MKCOL |
| `main/modules/http/handlers/webdav/esp3d_webdav_move.cpp` | MOVE |
| `main/modules/http/handlers/webdav/esp3d_webdav_copy.cpp` | COPY |
| `main/modules/http/handlers/webdav/esp3d_webdav_propfind.cpp` | PROPFIND |
| `main/modules/http/handlers/webdav/esp3d_webdav_proppatch.cpp` | PROPPATCH (stub — vedi TODO) |
| `main/modules/http/handlers/webdav/esp3d_webdav_lock.cpp` | LOCK (token fittizio, nessun locking reale) |
| `main/modules/http/handlers/webdav/esp3d_webdav_unlock.cpp` | UNLOCK (no-op) |
| `main/modules/http/handlers/webdav/esp3d_webdav_options.cpp` | OPTIONS |
| `main/modules/http/handlers/webdav/esp3d_http_response.cpp` | `http_send_response()` — mappatura condivisa dal codice di stato alla stringa per tutte le risposte WebDAV |
| `main/modules/http/esp3d_http_service.cpp:610-791` | Registrazione delle rotte per tutti i 12 metodi |
| `main/modules/filesystem/esp3d_globalfs.h` | Astrazione del filesystem (flash/SD) usata da tutti gli handler |

## Appendice: Incertezze / non verificato

- Non è stato trovato nel codice né nella documentazione alcun test di compatibilità con client WebDAV (Windows Explorer / macOS Finder / rclone / davfs2) eseguito su questa implementazione classe 1 senza locking reale — vale la pena verificarlo con chi ha aggiunto la funzione se vengono segnalati problemi di compatibilità. L'assenza di locking reale è una scelta di design intenzionale e confermata (vedi [LOCK](#note-sul-comportamento-dei-metodi) sopra), non una dimenticanza — `accessFS()`/`releaseFS()` serializza già l'accesso al filesystem in tutta la pulsantiera.
- La verifica delle credenziali Basic-auth e la challenge `WWW-Authenticate` sono state aggiunte il 2026-07-25 collegando la struttura esistente `getAuthenticationLevel()`/`generate_http_auth_basic_digest()` già utilizzata da `/command`/`/files` — non è un meccanismo nuovo. Non ri-verificato su hardware/software di client WebDAV reali in questo passaggio (flusso della richiesta Basic-auth di Explorer/Finder, comportamento della cache delle credenziali) — vale un controllo manuale.
