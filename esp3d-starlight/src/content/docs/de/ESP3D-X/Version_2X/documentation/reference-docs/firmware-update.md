---
title: "Firmware-/Konfigurations-Update (OTA) — ESP3D-X-Referenz"
---

> **Umfang:** `main/modules/update/esp3d_update_service.{h,cpp}` (von der SD-Karte gesteuerter Update-Service) und der parallele HTTP-Upload-Pfad in `main/modules/http/handlers/update/`.
> **Hier nicht behandelt:** das Format der `ui_resources`-Partition (Bilder/Schriftarten/Design/Sprache) selbst — siehe [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md). Dieses Dokument beschreibt nur, wie Updates jeder Art *erkannt und ausgeführt* werden, und behandelt `ui_resources` als einen von mehreren Update-Payload-Typen neben Firmware und Konfiguration.

Guard: `ESP3D_UPDATE_FEATURE`.

---

## Zwei unabhängige Update-Pfade

| Pfad | Auslöser | Wo |
|---|---|---|
| **SD-Karten-Update** | Markerdateien im SD-Wurzelverzeichnis bei **Boot** vorhanden (oder bei Bedarf erneut erkannt) | `ESP3DUpdateService` (`esp3d_update_service.cpp`) |
| **HTTP-Upload-Update** | `POST /updatefw[?partition=<name>]`, während das Handbediengerät läuft | `ESP3DHttpService::upload_to_updatefw_handler` / `updatefw_handler` (`main/modules/http/handlers/update/`) |

Sie nutzen für die Firmware denselben **OTA-Partitionsmechanismus** (`esp_ota_*`-APIs) und für `ui_resources` denselben Mechanismus zum **Löschen und Schreiben der Rohpartition**, sind aber sonst getrennte Codepfade mit getrennten Einstiegspunkten. Der SD-Pfad behandelt zusätzlich zwei Payload-Typen, die der HTTP-Pfad nicht behandelt: `config` (INI-Einstellungsimport) sowie Design-/Sprachpaket-Updates.

---

## SD-Karten-Update — `ESP3DUpdateService`

### Markerdateien (SD-Wurzel, `esp3d_update_service.h:37-48`)

| Typ | Datei | Umbenannt bei Erfolg | Umbenannt bei Fehler |
|---|---|---|---|
| Firmware | `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| Konfiguration | `/esp3dcnf.ini` | `/esp3dcnf.ok` | `/esp3dcnf.bad` |
| UI-Ressourcen-Partition | `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| Design-Paletten | `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| Sprachpakete | `/ui_*.lng` (beliebige Datei, die `ui_*.lng` in der Wurzel entspricht) | wird vom Übersetzungsdienst selbst pro Datei umbenannt | ebenso |
| Ressourcen-Patches | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | wird von `esp3d_resources_patch_sd()` behandelt | ebenso |

Wenn bereits eine `.ok`/`.bad`-Datei aus einem vorherigen Lauf existiert, hängen `renameToOk()`/`renameToBad()` (`esp3d_update_service.cpp:170-222`) eine numerische Endung an (`esp3dfw.ok1`, `esp3dfw.ok2`, ...), anstatt sie zu überschreiben.

### Priorität von `ESP3DUpdateType` (`detect()`, `esp3d_update_service.cpp:228-362`)

`detect()` prüft in dieser festen Reihenfolge und stoppt beim ersten Treffer — **pro Boot wird nur ein Update-Typ angewendet**:

1. `firmware` (`/esp3dfw.bin`, Größe geprüft gegen `maxUpdateSize()` = Größe der nächsten OTA-Partition)
2. `config` (`/esp3dcnf.ini` vorhanden)
3. `resources` (`/ui_resources.bin`, Größe geprüft gegen die Partitionsgröße von `ui_resources`)
4. `theme_colors` (`/esp3dtheme.ini` vorhanden)
5. `language_packs` (beliebige `/ui_*.lng` in der Wurzel)
6. `resource_patches` (beliebige `.bin`/`.fnt` unter `/esp3dres/`)

Geschützt durch die Einstellung `esp3d_check_update_on_sd` (`ESP3DState::off` überspringt die Erkennung vollständig) und erfordert `canUpdate()` (es muss eine gültige nächste OTA-Partition existieren).

### Einbindung in den Boot-Vorgang (`main/core/esp3d_x.cpp:180-284`)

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

Bei einem Display-Build wird `begin()` bewusst verzögert, bis `esp3dXui.waitFirstFrameRendered(3000)` bestätigt, dass der Update-Bildschirm tatsächlich sichtbar ist, damit ein sehr schnelles Update (z. B. ein kleiner `ui_resources`-Patch) nicht neu startet, bevor der Benutzer überhaupt Fortschritt sieht. `waitForUpdateUiReady` begrenzt in ähnlicher Weise die "Halte"-Verzögerung nach dem Abschluss auf die restliche Zeit, die nach dem Rendern des Endzustands noch verfügbar ist.

### Verhalten von `begin()` (`esp3d_update_service.cpp:368-423`)

```cpp
bool begin(callback = nullptr, bool detectType = true,
           bool auto_reboot_on_fail = true, uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
```

- Wenn `detectType` true ist, wird `detect()` erneut ausgeführt; andernfalls wird der bereits gefundene Typ wiederverwendet.
- Leitet anhand des Typs an `executeFirmwareUpdate()` / `executeConfigUpdate()` / `executeResourcesUpdate()` / `executeResourcePatches()` / `executeThemeColorsUpdate()` / `executeLangPacksUpdate()` weiter.
- **Alle Erfolgspfade starten neu** (`esp_restart()`), denn jeder Payload-Typ erfordert einen neuen Boot, damit er wirksam wird (neues App-Image, neue NVS-Werte oder eine neu zugeordnete `ui_resources`-Partition über `esp3d_resources_init()`).
- Schlägt das Update fehl und ist `auto_reboot_on_fail` true, wird trotzdem neu gestartet (verwendet im Headless-/Nur-Log-Boot-Pfad); ist es false (verwendet im Display-Pfad), wird der Fehler an den Aufrufer zurückgegeben und der Update-Bildschirm zeigt den Fehler mit einer manuellen OK-Schaltfläche an (`update_screen.cpp`).

### Firmware-Update (`updateFW()`, `esp3d_update_service.cpp:430-591`)

Standard-ESP-IDF-OTA-Sequenz: `esp_ota_get_next_update_partition()` → `esp_ota_begin(OTA_WITH_SEQUENTIAL_WRITES)` → Schleife mit `fread`/`esp_ota_write()` in Chunks (1024-B-Chunk-Puffer im Heap, nicht auf dem Stack — `CHUNK_BUFFER_SIZE`) → `esp_ota_end()` → `esp_ota_set_boot_partition()`. Die Dateigröße wird *vor* `esp_ota_begin()` gegen die Partitionsgröße geprüft (Dateien mit 0 Byte und zu große Dateien werden abgelehnt). Bei jedem Fehler wird der OTA-Handle abgebrochen (`esp_ota_abort()`) und die Quelldatei in `.bad` umbenannt.

### Update der UI-Ressourcen-Partition (`updateResources()`, `esp3d_update_service.cpp:688-847`)

Gleiches Schema des Chunk-Kopiierens wie bei der Firmware, aber mit Ziel der Rohdatenpartition `ui_resources` (Typ `ESP_PARTITION_TYPE_DATA`, Subtyp `0x42`, Label `"ui_resources"`) über `esp_partition_erase_range()` + `esp_partition_write()` anstelle der OTA-API (auf einer Datenpartition gelten keine App-Image-Semantik). Vor dem Löschen wird ein 16 Byte großer Dateiheader geprüft — Magic `"ESP3"` (4 Byte) + `RESOURCES_VARIANT` (12 Byte, Board-/Variantenzeichenkette) — damit eine beschädigte Datei oder eine Datei für das falsche Board **ohne Löschen der vorhandenen Partition** abgelehnt wird (`esp3d_update_service.cpp:742-768`).

### Konfigurations-Update (`updateConfig()`, `esp3d_update_service.cpp:614-664`)

Delegiert an `ESP3DConfigFile` (`main/modules/config_file/`), einen INI-Datei-Parser, der pro `[section] key = value`-Zeile per Callback in `ESP3DUpdateService::processingFileFunction()` (`esp3d_update_service.cpp:1127-1230`) zurückruft. Diese Funktion:
- Überspringt Werte, die `HIDDEN_SETTING_VALUE` entsprechen (verschleierte/geschützte Felder aus einem vorherigen `.ok`-Dump).
- Versucht zuerst `processSpecialValue()` (`esp3d_update_service.cpp:964-1121`) für enum-artige Einstellungen, die eine Übersetzung von String→Enum benötigen (`radio_mode`, `sta_fallback`, `STA_IP_mode`, `TargetFW`, `output`, `NOTIF_TYPE`).
- Sucht die Einstellung andernfalls über die per X-Macro generierte Tabelle (`findSettingByIni()`) und schreibt sie typisiert (`string_t`/`byte_t`/`integer_t`/`ip_t`), wobei gängige boolsche Schreibweisen (`yes/on/true/1` gegenüber `no/off/false/0`) bei Byte-Einstellungen umgewandelt werden.
- Unbekannte `[section] key`-Paare werden protokolliert und übersprungen — **kein** Fehler (vorwärts/rückwärts kompatibel mit älteren oder neueren INI-Dateien).

`ESP3DProtectedKeys[]` (`esp3d_update_service.cpp:70-83`) listet INI-Schlüssel auf, die `ESP3DConfigFile::revokeFile()` verschleiert, wenn sie die `.ok`-Datei erzeugt — derzeit `NOTIF_TOKEN1`, `NOTIF_TOKEN2`, `AP_Password`, `STA_Password`, `ADMIN_PASSWORD`, `USER_PASSWORD`, `BT_Pin`, `BLE_Passkey`. Dies ist ein nullptr-terminiertes Array (das Terminator-Element ist in `ESP3DProtectedKeysSize` nicht enthalten).

### Design-Farben / Sprachpakete (`esp3d_update_service.cpp:876-958`)

Beide delegieren an Funktionen, die anderswo implementiert sind (vorwärtsdeklariert, um das Einbinden von LVGL-Headern in diese Datei zu vermeiden):
- `esp3d_theme_colors_update_from_sd()` — implementiert in `main/display/esp3d_ui.cpp`, parst `/esp3dtheme.ini` und schreibt die Paletten in die `ui_resources`-Partition.
- `esp3d_lang_packs_update_from_sd()` — implementiert in `main/modules/translations/esp3d_translation_service.cpp`, wandelt `/ui_*.lng`-Dateien in LNG1-Blobs um, die in die Sprachslots der `ui_resources`-Partition geschrieben werden; benennt jede verarbeitete Datei selbst in `.ok`/`.bad` um (anders als bei den anderen Pfaden geschieht dies pro Datei, daher werden `renameToOk`/`renameToBad` für diesen Typ nicht von `ESP3DUpdateService` aufgerufen).

Beide erfordern `ESP3D_SD_CARD_FEATURE && ESP3D_DISPLAY_FEATURE` (keine Headless-Variante — sie sind nur mit einer `ui_resources`-Partition sinnvoll, die es nur bei Display-Builds gibt). Vollständige Details zu Partition/Format: [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## HTTP-Upload-Update — `/updatefw`

Unabhängig vom SD-Pfad: Dies ist ein Live-Upload, während der HTTP-Server läuft, registriert als multipart-POST-Handler (`main/modules/http/esp3d_http_service.cpp:559-570`, `_post_updatefw_upload_ctx`, `esp3d_http_service.cpp:130-136`).

### Route und Zielauswahl

`POST /updatefw[?partition=<name>]` — der Query-Parameter `partition` wird in `esp3d_post_multipart_parser.cpp:108-120` **vor** der Verarbeitung von Upload-Daten geparst und über `ESP3DHttpService::setUpdateTargetPartition()` (`esp3d_upload_updatefw.cpp:83-86`) gespeichert. Leer oder `"app"` wählt den Standard-Firmware-OTA-Pfad; jeder andere Wert wird als Rohdatenpartition gesucht — aber die Implementation nimmt derzeit **nur `"ui_resources"` auf die Whitelist** (`esp3d_upload_updatefw.cpp:110-120`); jeder andere Name wird abgelehnt, bevor die Partitionsuche überhaupt ausgeführt wird.

### Upload-Zustandsmaschine (`upload_to_updatefw_handler()`, `esp3d_upload_updatefw.cpp:88-281`)

Gesteuert durch `ESP3DUploadState`: `upload_start` → wiederholtes `file_write` → `upload_end` (oder `upload_aborted` bei einem Fehler).

- **Firmware-Pfad** (`use_raw_partition == false`): `esp_ota_begin()` beim Start, `esp_ota_write()` pro Chunk, `esp_ota_end()` + `esp_ota_set_boot_partition()` am Ende; `esp_ota_abort()` bei Abbruch.
- **`ui_resources`-Pfad** (`use_raw_partition == true`): `esp_partition_erase_range()` beim Start (nach einer Whitelist-Prüfung und einer Prüfung des freien Speichers gegen `Content-Length`), `esp_partition_write()` pro Chunk am laufenden Offset, Größenabgleich am Ende. Keine `esp_ota_*`-API gilt für eine Datenpartition ohne App-Image.
- Beide Pfade prüfen den angegebenen `Content-Length` beim Start gegen die Partitionsgröße und am Ende gegen die tatsächlich empfangenen Bytes (`ESP3DUploadError::not_enough_space` / `wrong_size`).

### LVGL-Sicherheit für den `ui_resources`-Pfad (nur Display-Builds)

Da `ui_resources` per Memory-Mapping vorliegt und von der LVGL-Task für Schriftarten/Bilder live gelesen wird (XIP), erwirbt `upload_to_updatefw_handler()` den LVGL-Lock (`get_lvgl_lock()`) für die **gesamte Dauer** des Roh-Löschens und -Schreibens, beginnend bei `upload_start` (`lvgl_pause_for_partition_write()`, `esp3d_upload_updatefw.cpp:51-56`), und hält ihn, bis das Gerät neu startet — bei Erfolg startet der POST-Antwort-Handler von `/updatefw` sofort neu (`updatefw_handler()`, `esp3d_updatefw.cpp:27-36`); bei einem Fehler plant `upload_aborted` einen Neustart mit 1 Sekunde Verzögerung über `esp_timer`, damit die HTTP-Fehlerantwort Zeit hat, den Client zu erreichen (`schedule_restart_after_failed_partition_write()`, `esp3d_upload_updatefw.cpp:62-77`). Der Lock wird bewusst nie während des Vorgangs freigegeben: LVGL darf niemals gegen eine teilweise geschriebene Partition rendern, und die einzige sichere Wiederherstellung ist ein Neustart (bei dem `esp3d_resources_init()` die Partition prüft und sicher zurückfällt, falls sie weiterhin fehlerhaft ist).

### Authentifizierung

Die Kommentare im Handler besagen, dass die Authentifizierung "bereits in multipart_parser behandelt wird" (`esp3d_updatefw.cpp:28`, `esp3d_upload_updatefw.cpp:91`) — sie wird also stromaufwärts in `esp3d_post_multipart_parser.cpp` abgefangen und in diesen beiden Dateien nicht erneut geprüft.

---

## Status-/Fortschrittsmeldung

`ESP3DUpdateStatus` (`idle`/`detecting`/`in_progress`/`success`/`failed`) und eine `uint8_t percent` + Statusmeldung werden über einen `ESP3DUpdateProgressCallback` (`std::function<void(uint8_t, const char*)>`) weitergereicht, der in jeden `execute*()`-Aufruf übergeben wird:

- Display-Builds: `updateScreen::updateCallbackOnScreen` (`main/display/screens/update_screen.cpp`) schreibt den Fortschritt in die Observables von `ESP3DValues`, auf die die Update-Ansicht registriert ist (Fortschrittsbalken + Statusbeschriftung; bei einem Fehler wird eine OK-Schaltfläche für den manuellen Neustart eingeblendet).
- Headless-Builds: `updateCallbackfn` — nur Protokollierung.

`esp3dUpdateService.getStatus()`, `getErrorMessage()` und `getPendingUpdate()` werden von `update_screen.cpp` abgefragt und über `[ESP420]`/`[ESP800]` gemeldet (`esp3dUpdateService.maxUpdateSize()`, `canUpdate()`, `canUpdateResources()`, `maxResourcesUpdateSize()`).

---

## Anhang: Wichtige Dateien

| Datei | Aufgabe |
|---|---|
| `main/modules/update/esp3d_update_service.h/.cpp` | Erkennung + Ausführung von SD-Karten-Updates, alle Payload-Typen, Verarbeitung der INI-Konfiguration |
| `main/core/esp3d_x.cpp:180-284` | Orchestrierung von Erkennung/Ausführung beim Booten, Synchronisierung mit der bereitgestellten Benutzeroberfläche |
| `main/display/screens/update_screen.cpp` | Fortschritts-UI, Fehleranzeige, Neustart bei OK |
| `main/modules/http/handlers/update/esp3d_updatefw.cpp` | Handler für den Abschluss des POST auf `/updatefw` (sendet die Antwort, startet neu) |
| `main/modules/http/handlers/update/esp3d_upload_updatefw.cpp` | Zustandsmaschine für den Multipart-Upload auf `/updatefw` (OTA oder direkter Schreibvorgang auf die Partition), LVGL-Lock-Sicherheit für `ui_resources` |
| `main/modules/http/esp3d_post_multipart_parser.cpp:108-120` | Parst den Query-Parameter `?partition=`, bevor der Upload beginnt |
| `main/modules/config_file/` | `ESP3DConfigFile` — generischer INI-Parser, der vom Config-Update-Pfad verwendet wird |
| `main/core/commands/esp420.cpp`, `esp800.cpp` | Melden der Update-Fähigkeiten/-Grenzen (`[ESP420]`, `[ESP800]`) |

## Anhang: Hier nicht abgedeckt

- Binärformat von `ui_resources`, Byte-Layout, die Remap-Logik von `esp3d_resources_init()` beim Booten — [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).
- Die SD-Karten-Update-Mechanismen für `resource_patches`/`theme_colors`/`language_packs` im Besondere (Parse-Formate) — ebenfalls in [ui_resources/development.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) dokumentiert; dieses Dokument behandelt nur, wie `ESP3DUpdateService` sie erkennt und weiterleitet.
