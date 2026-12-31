---
title: "Aggiornamento firmware / config (OTA) — Riferimento ESP3D-X"
---

> **Ambito:** `main/modules/update/esp3d_update_service.{h,cpp}` (servizio di aggiornamento guidato dalla scheda SD) e il percorso parallelo di upload HTTP in `main/modules/http/handlers/update/`.
> **Non trattato qui:** il formato della partizione `ui_resources` (immagini/font/tema/lingua) — vedi [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). Questo documento descrive solo come gli aggiornamenti di qualsiasi tipo vengono *rilevati ed eseguiti*, e tratta `ui_resources` come uno dei diversi tipi di payload di aggiornamento insieme a firmware e config.

Protezione: `ESP3D_UPDATE_FEATURE`.

---

## Due percorsi di aggiornamento indipendenti

| Percorso | Attivazione | Dove |
|---|---|---|
| **Aggiornamento da scheda SD** | File marker presenti nella radice della SD all'**avvio** (o rilevati di nuovo su richiesta) | `ESP3DUpdateService` (`esp3d_update_service.cpp`) |
| **Aggiornamento tramite upload HTTP** | `POST /updatefw[?partition=<name>]` mentre la pulsantiera è in esecuzione | `ESP3DHttpService::upload_to_updatefw_handler` / `updatefw_handler` (`main/modules/http/handlers/update/`) |

Condividono lo stesso **meccanismo di partizione OTA** (API `esp_ota_*`) per il firmware e lo stesso meccanismo di **cancellazione+scrittura di partizione grezza** per `ui_resources`, ma sono altrimenti percorsi di codice separati con punti di ingresso separati. Il percorso SD gestisce anche due tipi di payload che il percorso HTTP non gestisce: `config` (importazione di impostazioni INI) e gli aggiornamenti di temi/pacchetti lingua.

---

## Aggiornamento da scheda SD — `ESP3DUpdateService`

### File marker (radice SD, `esp3d_update_service.h:37-48`)

| Tipo | File | Rinominato in caso di successo | Rinominato in caso di errore |
|---|---|---|---|
| Firmware | `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| Config | `/esp3dcnf.ini` | `/esp3dcnf.ok` | `/esp3dcnf.bad` |
| Partizione risorse UI | `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| Palette dei temi | `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| Pacchetti lingua | `/ui_*.lng` (qualsiasi file che corrisponde a `ui_*.lng` nella radice) | rinominato dal servizio di traduzione stesso, per file | idem |
| Patch di risorse | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | gestite da `esp3d_resources_patch_sd()` | idem |

Se esiste già un file `.ok`/`.bad` di un'esecuzione precedente, `renameToOk()`/`renameToBad()` (`esp3d_update_service.cpp:170-222`) aggiungono un suffisso numerico (`esp3dfw.ok1`, `esp3dfw.ok2`, ...) invece di sovrascriverlo.

### Priorità di `ESP3DUpdateType` (`detect()`, `esp3d_update_service.cpp:228-362`)

`detect()` controlla in questo ordine fisso e si ferma alla prima corrispondenza — **viene applicato un solo tipo di aggiornamento per avvio**:

1. `firmware` (`/esp3dfw.bin`, dimensione validata rispetto a `maxUpdateSize()` = dimensione della partizione OTA successiva)
2. `config` (`/esp3dcnf.ini` esiste)
3. `resources` (`/ui_resources.bin`, dimensione validata rispetto alla dimensione della partizione `ui_resources`)
4. `theme_colors` (`/esp3dtheme.ini` esiste)
5. `language_packs` (qualsiasi `/ui_*.lng` nella radice)
6. `resource_patches` (qualsiasi `.bin`/`.fnt` in `/esp3dres/`)

Protetto dall'impostazione `esp3d_check_update_on_sd` (`ESP3DState::off` salta completamente il rilevamento) e richiede `canUpdate()` (deve esistere una partizione OTA successiva valida).

### Integrazione con l'avvio (`main/core/esp3d_x.cpp:180-284`)

```
begin()
 ├─ flashFs.begin() / sd.begin()
 ├─ if ESP3D_UPDATE_FEATURE and SD mounted:
 │    pendingUpdate = esp3dUpdateService.detect()   // detect only, no execution yet
 ├─ esp3dXValues.initialize()
 ├─ if ESP3D_DISPLAY_FEATURE: esp3dXui.begin()      // spawns UI task; update_screen
 │                                                   // reads getPendingUpdate() and
 │                                                   // shows progress once running
 └─ if pendingUpdate != none:
      (display build)  wait for first UI frame, then
                        esp3dUpdateService.begin(updateScreen::updateCallbackOnScreen,
                                                  detect_type=false, auto_reboot_on_fail=false,
                                                  delay=2000, waitForUpdateUiReady)
      (headless build)  esp3dUpdateService.begin(updateCallbackfn, false, false)
      return false  // boot does not continue past an update
```

In una build con display, `begin()` viene deliberatamente rinviato finché `esp3dXui.waitFirstFrameRendered(3000)` non conferma che la schermata di aggiornamento è effettivamente visibile, così un aggiornamento molto veloce (ad esempio una piccola patch `ui_resources`) non riavvia prima che l'utente veda il progresso. `waitForUpdateUiReady` limita allo stesso modo il ritardo di "attesa" dopo il completamento al tempo che resta dopo che lo stato finale è stato renderizzato.

### Comportamento di `begin()` (`esp3d_update_service.cpp:368-423`)

```cpp
bool begin(callback = nullptr, bool detectType = true,
           bool auto_reboot_on_fail = true, uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
```

- Se `detectType` è true, riesegue `detect()`; altrimenti riutilizza il tipo già trovato.
- Invia a `executeFirmwareUpdate()` / `executeConfigUpdate()` / `executeResourcesUpdate()` / `executeResourcePatches()` / `executeThemeColorsUpdate()` / `executeLangPacksUpdate()` in base al tipo.
- **Tutti i percorsi con successo riavviano** (`esp_restart()`), perché ogni tipo di payload richiede un nuovo avvio per avere effetto (nuova immagine dell'app, nuovi valori NVS o partizione `ui_resources` rimappata tramite `esp3d_resources_init()`).
- Se l'aggiornamento fallisce e `auto_reboot_on_fail` è true, riavvia comunque (usato dal percorso di avvio headless/solo log); se è false (usato dal percorso con display), il fallimento viene restituito al chiamante e la schermata di aggiornamento mostra l'errore con un pulsante OK manuale (`update_screen.cpp`).

### Aggiornamento del firmware (`updateFW()`, `esp3d_update_service.cpp:430-591`)

Sequenza OTA standard di ESP-IDF: `esp_ota_get_next_update_partition()` → `esp_ota_begin(OTA_WITH_SEQUENTIAL_WRITES)` → ciclo `fread`/`esp_ota_write()` a chunk (buffer di chunk di 1024 B allocato nell'heap, non sullo stack — `CHUNK_BUFFER_SIZE`) → `esp_ota_end()` → `esp_ota_set_boot_partition()`. La dimensione del file viene validata rispetto alla dimensione della partizione *prima* di `esp_ota_begin()` (rifiuta i file di 0 byte e quelli troppo grandi). In caso di qualsiasi errore l'handle OTA viene annullato (`esp_ota_abort()`) e il file di origine rinominato in `.bad`.

### Aggiornamento della partizione delle risorse UI (`updateResources()`, `esp3d_update_service.cpp:688-847`)

Stessa struttura di copia a chunk del firmware, ma come destinazione usa la partizione dati grezza `ui_resources` (tipo `ESP_PARTITION_TYPE_DATA`, sottotipo `0x42`, label `"ui_resources"`) tramite `esp_partition_erase_range()` + `esp_partition_write()` invece dell'API OTA (la semantica dell'immagine dell'app non si applica a una partizione dati). Prima di cancellare, valida un header di file di 16 byte — magic `"ESP3"` (4 byte) + `RESOURCES_VARIANT` (12 byte, stringa scheda/variante) — così un file corrotto o destinato a una scheda sbagliata viene rifiutato **senza cancellare la partizione esistente** (`esp3d_update_service.cpp:742-768`).

### Aggiornamento della config (`updateConfig()`, `esp3d_update_service.cpp:614-664`)

Si affida a `ESP3DConfigFile` (`main/modules/config_file/`), un parser di file INI che richiama la callback `ESP3DUpdateService::processingFileFunction()` (`esp3d_update_service.cpp:1127-1230`) per ogni riga `[section] key = value`. Questa funzione:
- Salta i valori uguali a `HIDDEN_SETTING_VALUE` (campi offuscati/proetti esportati da un precedente dump `.ok`).
- Prova prima `processSpecialValue()` (`esp3d_update_service.cpp:964-1121`) per le impostazioni di tipo enum che richiedono una traduzione stringa→enum (`radio_mode`, `sta_fallback`, `STA_IP_mode`, `TargetFW`, `output`, `NOTIF_TYPE`).
- Altrimenti cerca l'impostazione tramite la tabella generata dalla X-macro (`findSettingByIni()`) e la scrive con il tipo corretto (`string_t`/`byte_t`/`integer_t`/`ip_t`), convertendo le forme booleane comuni (`yes/on/true/1` contro `no/off/false/0`) per le impostazioni di tipo byte.
- Le coppie `[section] key` sconosciute vengono registrate nel log e saltate — **non** sono un errore (compatibile con file INI precedenti o successivi).

`ESP3DProtectedKeys[]` (`esp3d_update_service.cpp:70-83`) elenca le chiavi INI che `ESP3DConfigFile::revokeFile()` offusca quando produce il file `.ok` — attualmente `NOTIF_TOKEN1`, `NOTIF_TOKEN2`, `AP_Password`, `STA_Password`, `ADMIN_PASSWORD`, `USER_PASSWORD`, `BT_Pin`, `BLE_Passkey`. Si tratta di un array terminato da nullptr (il terminatore è escluso da `ESP3DProtectedKeysSize`).

### Colori dei temi / pacchetti lingua (`esp3d_update_service.cpp:876-958`)

Entrambi si affidano a funzioni implementate altrove (dichiarate in anticipo per evitare di includere gli header LVGL in questo file):
- `esp3d_theme_colors_update_from_sd()` — implementata in `main/display/esp3d_ui.cpp`, analizza `/esp3dtheme.ini` e scrive le palette nella partizione `ui_resources`.
- `esp3d_lang_packs_update_from_sd()` — implementata in `main/modules/translations/esp3d_translation_service.cpp`, converte i file `/ui_*.lng` in blob LNG1 scritti negli slot lingua di `ui_resources`; rinomina esso stesso ogni file elaborato in `.ok`/`.bad` (a differenza degli altri percorsi, qui l'operazione è per file, quindi `renameToOk`/`renameToBad` non vengono chiamate da `ESP3DUpdateService` per questo tipo).

Entrambi richiedono `ESP3D_SD_CARD_FEATURE && ESP3D_DISPLAY_FEATURE` (nessuna variante headless — hanno senso solo con una partizione `ui_resources`, che esiste solo nelle build con display). Dettagli completi su partizione/formato: [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Aggiornamento tramite upload HTTP — `/updatefw`

Separato dal percorso SD: si tratta di un upload in tempo reale mentre il server HTTP è in esecuzione, registrato come handler POST multipart (`main/modules/http/esp3d_http_service.cpp:559-570`, `_post_updatefw_upload_ctx`, `esp3d_http_service.cpp:130-136`).

### Route e selezione della destinazione

`POST /updatefw[?partition=<name>]` — il parametro query `partition` viene analizzato in `esp3d_post_multipart_parser.cpp:108-120` **prima** che vengano elaborati i dati di upload, e viene memorizzato tramite `ESP3DHttpService::setUpdateTargetPartition()` (`esp3d_upload_updatefw.cpp:83-86`). Vuoto o `"app"` seleziona il percorso OTA firmware predefinito; qualsiasi altro valore viene cercato come partizione dati grezza — ma l'implementazione attualmente **ammette nella whitelist solo `"ui_resources"`** (`esp3d_upload_updatefw.cpp:110-120`); qualsiasi altro nome viene rifiutato prima ancora che venga eseguita la ricerca della partizione.

### Macchina a stati dell'upload (`upload_to_updatefw_handler()`, `esp3d_upload_updatefw.cpp:88-281`)

Guidata da `ESP3DUploadState`: `upload_start` → `file_write` ripetuto → `upload_end` (o `upload_aborted` in caso di errore).

- **Percorso firmware** (`use_raw_partition == false`): `esp_ota_begin()` all'inizio, `esp_ota_write()` per ogni chunk, `esp_ota_end()` + `esp_ota_set_boot_partition()` alla fine; `esp_ota_abort()` in caso di annullamento.
- **Percorso `ui_resources`** (`use_raw_partition == true`): `esp_partition_erase_range()` all'inizio (dopo un controllo della whitelist e un controllo dello spazio libero rispetto a `Content-Length`), `esp_partition_write()` per ogni chunk all'offset corrente, controllo di corrispondenza delle dimensioni alla fine. Nessuna API `esp_ota_*` si applica a una partizione dati che non è un'app.
- Entrambi i percorsi validano il `Content-Length` dichiarato rispetto alla dimensione della partizione all'inizio e rispetto ai byte effettivamente ricevuti alla fine (`ESP3DUploadError::not_enough_space` / `wrong_size`).

### Sicurezza LVGL per il percorso `ui_resources` (solo build con display)

Poiché `ui_resources` è mappato in memoria e letto in tempo reale (XIP) dal task LVGL per font/immagini, `upload_to_updatefw_handler()` acquisisce il lock LVGL (`get_lvgl_lock()`) per **tutta la durata** della cancellazione+scrittura grezza, a partire da `upload_start` (`lvgl_pause_for_partition_write()`, `esp3d_upload_updatefw.cpp:51-56`) e lo mantiene fino al riavvio del dispositivo — in caso di successo l'handler della risposta POST di `/updatefw` riavvia immediatamente (`updatefw_handler()`, `esp3d_updatefw.cpp:27-36`); in caso di errore `upload_aborted` pianifica un riavvio con un ritardo di 1 secondo tramite `esp_timer`, così che la risposta di errore HTTP abbia tempo di raggiungere il client (`schedule_restart_after_failed_partition_write()`, `esp3d_upload_updatefw.cpp:62-77`). Il lock non viene mai rilasciato a metà operazione, di proposito: LVGL non deve mai renderizzare su una partizione scritta solo in parte, e l'unico recupero sicuro è un riavvio (durante il quale `esp3d_resources_init()` valida la partizione e ripiega in modo sicuro se è ancora danneggiata).

### Autenticazione

I commenti dei gestori indicano che l'autenticazione è "già gestita in multipart_parser" (`esp3d_updatefw.cpp:28`, `esp3d_upload_updatefw.cpp:91`), cioè controllata a monte in `esp3d_post_multipart_parser.cpp` e non ricontrollata in questi due file.

---

## Report di stato/avanzamento

`ESP3DUpdateStatus` (`idle`/`detecting`/`in_progress`/`success`/`failed`), un `uint8_t percent` e una stringa con il messaggio di stato vengono trasmessi tramite una `ESP3DUpdateProgressCallback` (`std::function<void(uint8_t, const char*)>`) passata in ogni chiamata `execute*()`:

- Build con display: `updateScreen::updateCallbackOnScreen` (`main/display/screens/update_screen.cpp`) scrive l'avanzamento negli osservabili di `ESP3DValues`, ai quali la schermata di aggiornamento è in sottoscrizione (barra di avanzamento + etichetta di stato; in caso di errore appare il pulsante OK per il riavvio manuale).
- Build senza display (headless): `updateCallbackfn` — solo log.

`esp3dUpdateService.getStatus()`, `getErrorMessage()`, `getPendingUpdate()` vengono interrogati periodicamente da `update_screen.cpp` e riportati da `[ESP420]`/`[ESP800]` (`esp3dUpdateService.maxUpdateSize()`, `canUpdate()`, `canUpdateResources()`, `maxResourcesUpdateSize()`).

---

## Appendice: file principali

| File | Ruolo |
|---|---|
| `main/modules/update/esp3d_update_service.h/.cpp` | Rilevazione ed esecuzione degli aggiornamenti da scheda SD, tutti i tipi di payload, elaborazione della configurazione INI |
| `main/core/esp3d_x.cpp:180-284` | Orchestrazione di rilevazione/esecuzione all'avvio, sincronizzazione con l'interfaccia pronta |
| `main/display/screens/update_screen.cpp` | Interfaccia di avanzamento, visualizzazione degli errori, riavvio dopo OK |
| `main/modules/http/handlers/update/esp3d_updatefw.cpp` | Gestore di completamento del POST `/updatefw` (invia la risposta, riavvia) |
| `main/modules/http/handlers/update/esp3d_upload_updatefw.cpp` | Macchina a stati dell'upload multipart `/updatefw` (OTA o scrittura diretta della partizione), sicurezza del lock LVGL per `ui_resources` |
| `main/modules/http/esp3d_post_multipart_parser.cpp:108-120` | Analizza il parametro di query `?partition=` prima dell'inizio dell'upload |
| `main/modules/config_file/` | `ESP3DConfigFile` — parser INI generico usato dal percorso di aggiornamento della configurazione |
| `main/core/commands/esp420.cpp`, `esp800.cpp` | Riportano capacità e limiti di aggiornamento (`[ESP420]`, `[ESP800]`) |

## Appendice: argomenti non trattati qui

- Formato binario di `ui_resources`, layout dei byte, logica di remapping all'avvio di `esp3d_resources_init()` — [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).
- Meccanismi di aggiornamento da scheda SD specifici per `resource_patches`/`theme_colors`/`language_packs` (formati di parsing) — documentati anche in [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md); questo documento descrive solo come `ESP3DUpdateService` li rileva e li distribuisce.
