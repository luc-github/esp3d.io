---
title: "Update Service"
---

# Update Service

## Übersicht

Der **Update Service** (`ESP3DUpdateService`) ist der zentrale Orchestrator für alle Update-Vorgänge auf SD-Kartenbasis in der Firmware des CNC-Handbediengeräts. Er verarbeitet sechs unterschiedliche Update-Typen — Firmware (OTA), Konfigurationseinstellungen (INI), UI-Ressourcen (Bilder + Schriftarten-Partition), einzelne Ressourcen-Patches, Farbpaletten für Designs und Sprachpakete — alle von der SD-Karte.

Der Service läuft als synchrone, blockierende Operation während des Bootens ab (bevor die LVGL-UI-Task startet) und stellt einen Fortschritts-Callback bereit, damit die Update-Ansicht Live-Feedback über das beobachtbare `ESP3DValues`-System darstellen kann.

Ein globaler Singleton `esp3dUpdateService` ist im Header deklariert und ist die einzige Instanz, die in der gesamten Firmware verwendet wird.

---

## Architektur

```mermaid
graph TD
    subgraph Boot["Startsequenz (Core 0)"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["SD-Karte\n(ESP3DSD)"]
        SD -->|"Dateisuche"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["Update-Ausführung"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["Flash-Ziele"]
        FW --> OTA["ESP-IDF OTA\n(Partition ota_1)"]
        CFG --> NVS["NVS-Einstellungen\n(ESP3DSettings)"]
        RES --> UIRES["Partition ui_resources\n(Rohes Schreiben in den Flash-Speicher)"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["Rückmeldung zum Fortschritt"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["Update-Ansicht\n(LVGL)"]
    end

    subgraph PostUpdate["Nach dem Update"]
        OTA --> RENAME1[".bin → .ok / .bad umbenennen"]
        CFG --> RENAME2[".ini → .ok / .bad umbenennen"]
        RES --> RENAME3[".bin → .ok / .bad umbenennen"]
        THEME --> RENAME4[".ini → .ok / .bad umbenennen"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## Speicherort des Moduls

| Datei | Rolle |
|---|---|
| `main/modules/update/esp3d_update_service.h` | Klassendeklaration, Enums, Makros für Dateipfade |
| `main/modules/update/esp3d_update_service.cpp` | Implementierung der gesamten Update-Logik |

---

## Update-Typen

Das `ESP3DUpdateType`-Enum definiert die nach Priorität geordnete Menge der Updates, die der Service erkennen und anwenden kann:

```mermaid
graph LR
    subgraph Priority["Erkennungspriorität (höchste → niedrigste)"]
        direction TB
        P1["① firmware\nesp3dfw.bin"]
        P2["② config\nesp3dcnf.ini"]
        P3["③ resources\nui_resources.bin"]
        P4["④ theme_colors\nesp3dtheme.ini"]
        P5["⑤ language_packs\n/ui_*.lng"]
        P6["⑥ sounds\nesp3dsound.ini"]
        P7["⑦ resource_patches\n/esp3dres/*.bin|*.fnt"]
        P1 --> P2 --> P3 --> P4 --> P5 --> P6 --> P7
    end
```

Pro Boot-Zyklus wird nur **ein** Update-Typ ausgeführt. Sobald eine Update-Datei mit höherer Priorität gefunden wird, werden Dateien mit niedrigerer Priorität bis zum nächsten Boot ignoriert.

| Enum-Wert | Priorität | Quelldatei(en) | Flash-Ziel |
|---|---|---|---|
| `firmware` | 1 (höchste) | `/esp3dfw.bin` | OTA-Partition (`ota_1`) |
| `config` | 2 | `/esp3dcnf.ini` | NVS (alle Einstellungen) |
| `resources` | 3 | `/ui_resources.bin` | `ui_resources`-Datenpartition |
| `theme_colors` | 4 | `/esp3dtheme.ini` | `ui_resources`-Partition (Paletten-Slots) |
| `language_packs` | 5 | `/ui_*.lng` (alle passenden Dateien) | `ui_resources`-Partition (Sprach-Slots) |
| `sounds` (a14) | 6 | `/esp3dsound.ini` (teilweise: Ereignisse, die nicht genannt werden, behalten ihren Sound) | `ui_resources`-Partition (Sound-Slot), über `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7 (niedrigste) | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | `ui_resources`-Partition (einzelne Einträge) |
| `none` | — | — | — |

> **Hinweis:** `firmware`-Updates erfordern einen gültigen zweiten OTA-Slot (`ota_1`). Boards mit einem Layout aus nur einem App-Slot können die Firmware nicht selbst aktualisieren — der Service erkennt dies über `canUpdate()` und überspringt die Firmware-Prüfung vollständig, wendet aber weiterhin Ressourcen-, Konfigurations-, Design- und Sprach-Updates an.

---

## Namenskonvention für Dateien

Nach einem Update benennt der Service die Quelldatei um, um das Ergebnis zu signalisieren. Wenn bereits eine `.ok`- oder `.bad`-Datei aus einem früheren Lauf existiert, wird die alte Datei zuerst mit einer numerischen Endung (`*.ok1`, `*.ok2`, …) umbenannt, um den Verlauf zu bewahren.

```mermaid
stateDiagram-v2
    [*] --> Detected: Quelldatei auf SD-Karte gefunden

    Detected --> InProgress: begin() aufgerufen
    InProgress --> Success: Flash-Schreiben verifiziert
    InProgress --> Failure: Fehler in beliebiger Phase

    Success --> OkFile: Umbenennen → .ok\n(Zugangsdaten für die Konfiguration verschleiert)
    Failure --> BadFile: Umbenennen → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: Gibt false an den Aufrufer zurück
```

| Quelle | Bei Erfolg | Bei Fehler |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(Geheimnisse verschleiert)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(umbenannt durch den Übersetzungsdienst)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## Abhängigkeitsgraph

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["ESP-IDF OTA- und\nPartition-APIs"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"Registrierungs-Callback"| SCR["Update-Ansicht\n(display/screens/update_screen.cpp)"]
```

- **[Speicher & Konfiguration — Dateisystem](filesystem.md)** — Der Zugriff auf die SD-Karte wird über `sd.accessFS()` / `sd.releaseFS()` gesteuert. Alle Datei-Ein-/Ausgabeoperationen laufen über die Abstraktion `ESP3DSD`.
- **[Speicher & Konfiguration — Konfigurationsdatei](config_file.md)** — Das Einlesen der INI-Datei und das Erzeugen der `.ok`-Dateien (mit Verschleierung der Geheimnisse) sind vollständig an `ESP3DConfigFile` ausgelagert.
- **[Kernplattform — Einstellungen](config_file.md)** — Die Validierung der Einstellungen und die NVS-Schreibvorgänge laufen über `ESP3DSettings`.
- **[UI-Framework — Ansichten](common_screens.md)** — Die Update-Ansicht registriert sich für `ESP3DValuesIndex::update_progress` und `update_status`, um den Fortschrittsbalken und den Statustext in Echtzeit darzustellen.
- **[UI-Framework — Ressourcen](ui_core.md)** — `esp3d_resources_patch_sd()` wendet einzelne Binär-/Font-Patches auf die Partition `ui_resources` an. Siehe auch [UI-Ressourcen — Entwicklungsreferenz](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Erkennungsablauf

```mermaid
flowchart TD
    A["detect() aufgerufen"] --> B{"SD-Karte\nzugreifbar?"}
    B -->|Nein| Z["return none"]
    B -->|Ja| C{"check_update_on_sd\nEinstellung aktiviert?"}
    C -->|Nein| Z
    C -->|Ja| D{"canUpdate() &&\nesp3dfw.bin vorhanden\nund gültige Größe?"}
    D -->|Ja| E["_pendingUpdate = firmware"]
    D -->|Nein| F{"esp3dcnf.ini\nvorhanden?"}
    F -->|Ja| G["_pendingUpdate = config"]
    F -->|Nein| H{"ui_resources.bin\nvorhanden und gültige Größe?"}
    H -->|Ja| I["_pendingUpdate = resources"]
    H -->|Nein| J{"esp3dtheme.ini\nvorhanden?"}
    J -->|Ja| K["_pendingUpdate = theme_colors"]
    J -->|Nein| L{"irgendeine /ui_*.lng\nim SD-Wurzelverzeichnis?"}
    L -->|Ja| M["_pendingUpdate = language_packs"]
    L -->|Nein| SN{"esp3dsound.ini\nvorhanden?"}
    SN -->|Ja| SO["_pendingUpdate = sounds"]
    SN -->|Nein| N{"/esp3dres/*.bin\noder *.fnt gefunden?"}
    N -->|Ja| O["_pendingUpdate = resource_patches"]
    N -->|Nein| Z

    E --> P["sd.releaseFS()\nRückgabetyp"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## Ablauf des Firmware-Updates

Firmware-Updates verwenden die ESP-IDF OTA API. Der Dienst prüft, dass ein echter zweiter OTA-Slot vorhanden ist (Boards mit nur einem Slot werden von `canUpdate()` abgelehnt) und dass die Binärdatei in die Partition passt, bevor der Flash-Speicher beschrieben wird.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: fileSize > 0 && fileSize ≤ partition.size validieren
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop 1-KB-Blöcke lesen
        SVC->>SD: fread(chunk, 1024)
        SVC->>IDF: esp_ota_write(handle, chunk, size)
        SVC->>SVC: callback(progress%, "Writing...")
    end
    SVC->>IDF: esp_ota_end(handle)
    SVC->>IDF: esp_ota_set_boot_partition(partition)
    SVC->>SD: rename("esp3dfw.bin", "esp3dfw.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

> **Hinweis zum Speicher:** Der 1-KB-Chunk-Puffer wird im Heap alloziert (`malloc(CHUNK_BUFFER_SIZE)`) und nicht auf dem Stack, um einen Stack-Overflow zu vermeiden. Er wird unmittelbar nach der Schreibschleife freigegeben.

---

## Ablauf des UI-Ressourcen-Updates

Die Partition `ui_resources` enthält alle Bilder, Schriftarten, Designdaten und Sprach-Slots, die von LVGL verwendet werden. Vor dem Löschen der Partition wird die Binärdatei gegen einen `ESP3`-Magic-Header und den boardspezifischen `RESOURCES_VARIANT`-Schlüssel geprüft, damit kein Bild für das falsche Board auf eine intakte Partition geflasht wird.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as ui_resources-Partition

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: Größe prüfen, erste 16 Bytes lesen
    SVC->>SVC: Magic "ESP3" prüfen (Bytes 0-3)
    SVC->>SVC: RESOURCES_VARIANT prüfen (Bytes 4-15)
    alt Header ungültig oder Variante stimmt nicht überein
        SVC->>SD: umbenennen → .bad
        SVC-->>SVC: false zurückgeben (kein Löschen)
    end
    Note over SVC: a14: Dateigröße muss der Partitionsgröße entsprechen
    SVC->>SVC: Die letzten 96 Bytes lesen: 'ESPB' + Build-Name + Firmware-Version
    alt Kein Trailer, oder Name / Version weichen von RESOURCES_BUILD_NAME / ESP3D_X_VERSION ab
        SVC->>SD: rename → .bad
        SVC-->>SVC: return false (ohne Löschen)
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop Blöcke von 1 KB lesen
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**Build-Trailer (a14):** Der Variantenschlüssel unterscheidet nicht zwischen Boards, Auflösungen oder Releases, daher enthalten die letzten 96 Bytes der Datei die genaue Build-Angabe (Name der Installer-Variante und Firmware-Version). Eine Datei ohne Trailer ("Kit von einer älteren Firmware?") schlägt fehl mit `Resources file not built for this firmware`; bei einer Abweichung mit `Resources file built for another firmware`. Ein Kit funktioniert daher nur für eine Variante und eine Firmware-Version; siehe [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

Weitere Informationen zum Binärformat, das diese Header-Prüfung validiert, finden Sie in [UI-Ressourcen — Entwicklungsreferenz](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Ablauf der Konfigurationsaktualisierung

Konfigurationsaktualisierungen parsen eine Datei im INI-Format (`/esp3dcnf.ini`) und schreiben jedes Schlüssel/Wert-Paar über `ESP3DSettings` in den NVS-Speicher. Nach einem erfolgreichen Parsen benennt `revokeFile()` die INI-Datei in `.ok` um und verschleiert die Werte der geschützten Sicherheitsschlüssel, damit die Zugangsdaten nicht im Klartext auf der SD-Karte verbleiben.

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path, callback, okPath, protectedKeys)"]
    C --> D["processFile()\n→ für jeden Abschnitt/Schlüssel/Wert"]
    D --> E{"processSpecialValue?\n(radio_mode, TargetFW, output…)"}
    E -->|Ja| F["string → enum → writeByte()"]
    E -->|Nein| G["findSettingByIni(section, key)"]
    G --> H{"Art der\nEinstellung?"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / bool parsen → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|unbekannt| M["überspringen (kein Fehler)"]
    F & I & J & K & L & M --> N["revokeFile()\n.ini → .ok umbenennen\ngeschützte Schlüssel unlesbar machen"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### Geschützte Schlüssel (in der `.ok`-Datei verschleiert)

Die folgenden Einstellungen werden automatisch verschleiert, wenn die `.ini` in `.ok` umbenannt wird, damit sensible Zugangsdaten nach einer erfolgreichen Konfigurationsaktualisierung niemals im Klartext auf der SD-Karte gespeichert werden:

| Schlüssel | Einstellung |
|---|---|
| `NOTIF_TOKEN1` | Token des Benachrichtigungsdienstes 1 |
| `NOTIF_TOKEN2` | Token des Benachrichtigungsdienstes 2 |
| `AP_Password` | Passwort des Wi-Fi-Zugangspunkts |
| `STA_Password` | Passwort der Wi-Fi-Station |
| `ADMIN_PASSWORD` | HTTP-Admin-Passwort |
| `USER_PASSWORD` | HTTP-Benutzerpasswort |
| `BT_Pin` | Bluetooth-PIN |
| `BLE_Passkey` | BLE-Passkey |

---

## Zuordnung spezieller INI-Werte

Bestimmte Einstellungen erfordern eine Übersetzung von Zeichenfolgen in Enums, bevor sie in den NVS-Speicher geschrieben werden. `processSpecialValue()` behandelt diese vor der allgemeinen Suche mit `findSettingByIni()`. Werte, die dem Verschleierungs-Sentinel (`HIDDEN_SETTING_VALUE`) entsprechen, werden stillschweigend übersprungen.

| Abschnitt | Schlüssel | Akzeptierte Zeichenfolgenwerte |
|---|---|---|
| `network` | `radio_mode` | `BT`, `STA`, `AP`, `SETUP`, `OFF` |
| `network` | `sta_fallback` | `BT`, `WIFI-SETUP`, `OFF` |
| `network` | `STA_IP_mode` | `DHCP`, `STATIC` |
| `system` | `TargetFW` | `GRBL`, `GRBLHAL`, `MARLIN`, `SMOOTHIEWARE`, `REPETIER`, `HP_GL`, `FLUIDNC`, `None` |
| `system` | `output` | `USB-OTG` (`USB` bleibt als Alias für INI-Dateien erhalten, die vor dem 30.10.2026 geschrieben wurden), `USB-CDC` (Builds mit USB-CDC-Gerät, a14), `SERIAL`, `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`, `PushOver`, `Email`, `Telegram`, `IFTTT` |

Boolean-Zeichenfolgen (`yes`/`no`, `on`/`off`, `true`/`false`, `1`/`0`) werden für alle `byte_t`-Einstellungen akzeptiert. Unbekannte Abschnitt/Schlüssel-Paare werden protokolliert und stillschweigend übersprungen — sie werden nicht als Fehler behandelt.

---

## Rückmeldung zum Fortschritt und Integration in die Benutzeroberfläche

Der Dienst meldet den Aktualisierungsfortschritt über die beobachtbare `ESP3DValues`-Schicht an die LVGL-Aktualisierungsansicht, wodurch die Aktualisierungslogik vollständig vom Anzeigestack entkoppelt bleibt.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as Update-Ansicht (LVGL / Core 1)

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **Schriftartensicherheit während der Aktualisierung der Ressourcen:** Die Aktualisierungsansicht verwendet für alle Beschriftungen nur die eingebaute `lv_font_montserrat_14` (im Firmware-Binary eingebettet). Sie nutzt niemals XIP-Schriftarten aus der Partition `ui_resources`, da diese Partition bei einer Aktualisierung der Ressourcen teilweise gelöscht werden kann und die im Flash abgebildeten Daten damit unsicher zu lesen sind.

Der Hook `ESP3DUpdateWaitBeforeRebootFn` erlaubt es der Aktualisierungsansicht, den Neustart von dem Abschluss ihres letzten Render-Zyklus abhängig zu machen, anstatt dass der Service ein blindes `esp3d_hal::wait()`-Sleep mit fester Dauer ausführt.

---

## Zustandsautomat des Status

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService erstellt

    idle --> detecting: detect() aufgerufen
    detecting --> idle: Kein Update gefunden / Typ in _pendingUpdate gesetzt

    idle --> in_progress: begin() / executeXxxUpdate() aufgerufen
    in_progress --> success: Flash-Beschreibung verifiziert,\nDatei in .ok umbenannt
    in_progress --> failed: Jeder Fehler,\nDatei in .bad umbenannt (falls zutreffend)

    success --> [*]: esp_restart()
    failed --> [*]: Gibt false an den Aufrufer zurück\n(auto_reboot_on_fail löst ebenfalls einen Neustart aus)

    idle --> idle: end() aufgerufen (Zurücksetzen auf Leerlauf)
```

---

## Referenz der öffentlichen API

### `ESP3DUpdateService`

```cpp
// Lifecycle
bool begin(ESP3DUpdateProgressCallback callback = nullptr,
           bool detectType = true,
           bool auto_reboot_on_fail = true,
           uint16_t delay = 1000,
           ESP3DUpdateWaitBeforeRebootFn waitBeforeReboot = nullptr);
void handle();   // reserved for periodic tasks, currently no-op
void end();      // resets status and pendingUpdate to idle/none

// Detection (does NOT execute the update)
ESP3DUpdateType detect();

// Individual executors (called internally by begin())
bool executeFirmwareUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeConfigUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcesUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeResourcePatches(ESP3DUpdateProgressCallback callback = nullptr);
bool executeThemeColorsUpdate(ESP3DUpdateProgressCallback callback = nullptr);
bool executeLangPacksUpdate(ESP3DUpdateProgressCallback callback = nullptr);

// Status queries
ESP3DUpdateType   getPendingUpdate()    const;  // set after detect()
ESP3DUpdateStatus getStatus()           const;
size_t            getFirmwareSize()     const;  // valid after detect() if firmware pending
size_t            getResourcesSize()    const;  // valid after detect() if resources pending
const char*       getErrorMessage()     const;  // last error string

// Partition capability checks
bool   canUpdate();              // safe OTA slot available and distinct from running
bool   canUpdateResources();     // ui_resources partition present in partition table
size_t maxUpdateSize();          // OTA partition size in bytes (0 if none)
size_t maxResourcesUpdateSize(); // ui_resources partition size in bytes (0 if absent)

// INI file processing callback (static; passed to ESP3DConfigFile)
static bool processingFileFunction(const char* section,
                                   const char* key,
                                   const char* value);
```

### Callback-Typen

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### Makros für Dateipfade

| Makro | Wert |
|---|---|
| `ESP3D_FW_FILE` | `/esp3dfw.bin` |
| `ESP3D_FW_FILE_OK` | `/esp3dfw.ok` |
| `ESP3D_FW_FILE_BAD` | `/esp3dfw.bad` |
| `ESP3D_CONFIG_FILE` | `/esp3dcnf.ini` |
| `ESP3D_CONFIG_FILE_OK` | `/esp3dcnf.ok` |
| `ESP3D_CONFIG_FILE_BAD` | `/esp3dcnf.bad` |
| `ESP3D_RESOURCES_FILE` | `/ui_resources.bin` |
| `ESP3D_RESOURCES_FILE_OK` | `/ui_resources.ok` |
| `ESP3D_RESOURCES_FILE_BAD` | `/ui_resources.bad` |
| `ESP3D_THEME_FILE` | `/esp3dtheme.ini` |
| `ESP3D_THEME_FILE_OK` | `/esp3dtheme.ok` |
| `ESP3D_SOUND_FILE` / `_OK` / `_BAD` (a14) | `/esp3dsound.ini` / `.ok` / `.bad` |
| `ESP3D_THEME_FILE_BAD` | `/esp3dtheme.bad` |

---

## Feature-Guards zur Build-Zeit

Der Update-Service wird bedingt kompiliert, je nach den Feature-Optionen in `CMakeLists.txt`:

| Guard | Gesteuertes Verhalten |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | Alle Update-Pfade mit SD-Quelle (Firmware, Konfiguration, Ressourcen, Design, Sprache, Patches) |
| `ESP3D_DISPLAY_FEATURE` | Ressourcen-Patches, Design-Farben, Sprachpakete (erfordern `esp3d_resources` und `UIManager`) |
| `ESP3D_WIFI_FEATURE` | Wi-Fi-spezifische INI-Schlüssel (`STA_IP_mode`, `sta_fallback`, Funkmodi `STA`/`AP`/`SETUP`) |
| `ESP3D_NOTIFICATIONS_FEATURE` | Zuordnung des INI-Schlüssels `NOTIF_TYPE` |
| `ESP3D_USB_SERIAL_FEATURE` | INI-Wert des Ausgabeclients `USB` |
| `ESP3D_UART_EXT_FEATURE` | INI-Werte der Ausgabeclients `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |

---

## Speicherbeschränkungen

- Der Chunk-Puffer (`CHUNK_BUFFER_SIZE` = 1024 Bytes) wird im Heap alloziert und direkt nach der Schreibschleife freigegeben.  
- In keinem Update-Pfad gibt es große Stack-Allokierungen.  
- `std::string` wird nur zur Vermeidung von Namenskonflikten bei Datei-Suffixen in `renameToOk()` / `renameToBad()` verwendet, die nach dem Haupt-Flash-Vorgang laufen — nicht im heißen Pfad.  
- Alle `malloc()`-Aufrufe sind abgesichert; ein `nullptr`-Ergebnis erzeugt eine protokollierte Fehlermeldung und gibt sofort `false` zurück.  

Allgemeine Hinweise zum Speicherbudget finden Sie unter [ESP32-Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Verwandte Dokumentation

- [Storage & Konfiguration — Dateisystem](filesystem.md)
- [Storage & Konfiguration — Konfigurationsdatei](config_file.md)
- [Core-Plattform — Einstellungen](config_file.md)
- [UI-Framework — Kern](ui_core.md)
- [UI-Framework — Gemeinsame Ansichten](common_screens.md)
- [Funktionen — OTA-Update](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [UI-Ressourcen — Entwicklungsreferenz](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Leitfaden für UI-Ressourcen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Richtlinien für den Board-Build](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [ESP32-Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
