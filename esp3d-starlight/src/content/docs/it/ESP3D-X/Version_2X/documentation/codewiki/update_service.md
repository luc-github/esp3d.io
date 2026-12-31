---
title: "Update Service"
---

# Update Service

## Panoramica

L'**Update Service** (`ESP3DUpdateService`) è l'orchestratore centrale di tutte le operazioni di aggiornamento basate sulla scheda SD nel firmware della pulsantiera. Gestisce sei tipi di aggiornamento distinti — firmware (OTA), impostazioni di configurazione (INI), risorse dell'interfaccia (partizione di immagini + font), patch di singole risorse, palette di colori dei temi e pacchetti linguistici — tutti provenienti dalla scheda SD.

Il servizio viene eseguito come operazione sincrona e bloccante durante il boot (prima che venga avviato il task dell'interfaccia LVGL) ed espone una callback di avanzamento, così che la schermata di aggiornamento possa mostrare un feedback in tempo reale tramite il sistema osservabile `ESP3DValues`.

Uno singleton globale `esp3dUpdateService` è dichiarato nell'header ed è l'unica istanza utilizzata in tutto il firmware.

---

## Architettura

```mermaid
graph TD
    subgraph Boot["Sequenza di avvio (Core 0)"]
        MAIN["main.cpp\napp_main()"] --> DETECT["esp3dUpdateService.detect()"]
        DETECT --> SD["Scheda SD\n(ESP3DSD)"]
        SD -->|"Scansione dei file"| DETECT
        DETECT -->|"ESP3DUpdateType"| BEGIN["esp3dUpdateService.begin()"]
    end

    subgraph UpdateTypes["Esecuzione dell'aggiornamento"]
        BEGIN --> FW["executeFirmwareUpdate()\n→ updateFW()"]
        BEGIN --> CFG["executeConfigUpdate()\n→ updateConfig()"]
        BEGIN --> RES["executeResourcesUpdate()\n→ updateResources()"]
        BEGIN --> PATCH["executeResourcePatches()\n→ esp3d_resources_patch_sd()"]
        BEGIN --> THEME["executeThemeColorsUpdate()\n→ esp3d_theme_colors_update_from_sd()"]
        BEGIN --> LANG["executeLangPacksUpdate()\n→ esp3d_lang_packs_update_from_sd()"]
    end

    subgraph Targets["Destinazioni del flash"]
        FW --> OTA["ESP-IDF OTA\n(partizione ota_1)"]
        CFG --> NVS["Impostazioni NVS\n(ESP3DSettings)"]
        RES --> UIRES["partizione ui_resources\n(scrittura flash diretta)"]
        PATCH --> UIRES
        THEME --> UIRES
        LANG --> UIRES
    end

    subgraph Feedback["Feedback sui progressi"]
        BEGIN -->|"callback(percent, msg)"| CB["ESP3DUpdateProgressCallback"]
        CB --> VALUES["ESP3DValues\nupdate_progress\nupdate_status"]
        VALUES --> UI["Schermata di aggiornamento\n(LVGL)"]
    end

    subgraph PostUpdate["Dopo l'aggiornamento"]
        OTA --> RENAME1["rinomina .bin → .ok / .bad"]
        CFG --> RENAME2["rinomina .ini → .ok / .bad"]
        RES --> RENAME3["rinomina .bin → .ok / .bad"]
        THEME --> RENAME4["rinomina .ini → .ok / .bad"]
        RENAME1 --> REBOOT["esp_restart()"]
        RENAME2 --> REBOOT
        RENAME3 --> REBOOT
        PATCH --> REBOOT
        RENAME4 --> REBOOT
        LANG --> REBOOT
    end
```

---

## Posizione del modulo

| File | Ruolo |
|---|---|
| `main/modules/update/esp3d_update_service.h` | Dichiarazione della classe, enum, macro dei percorsi dei file |
| `main/modules/update/esp3d_update_service.cpp` | Implementazione di tutta la logica di aggiornamento |

---

## Tipi di aggiornamento

L'enum `ESP3DUpdateType` definisce l'insieme di aggiornamenti, ordinati per priorità, che il servizio può rilevare e applicare:

```mermaid
graph LR
    subgraph Priority["Priorità di rilevamento (più alta → più bassa)"]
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

Per ogni ciclo di avvio viene eseguito **solo un** tipo di aggiornamento. Una volta trovato un file di aggiornamento con priorità superiore, i file con priorità inferiore vengono ignorati fino all'avvio successivo.

| Valore enum | Priorità | File di origine | Destinazione del flash |
|---|---|---|---|
| `firmware` | 1 (la più alta) | `/esp3dfw.bin` | Partizione OTA (`ota_1`) |
| `config` | 2 | `/esp3dcnf.ini` | NVS (tutte le impostazioni) |
| `resources` | 3 | `/ui_resources.bin` | Partizione dati `ui_resources` |
| `theme_colors` | 4 | `/esp3dtheme.ini` | Partizione `ui_resources` (slot della palette) |
| `language_packs` | 5 | `/ui_*.lng` (qualsiasi file corrispondente) | Partizione `ui_resources` (slot delle lingue) |
| `sounds` (a14) | 6 | `/esp3dsound.ini` (parziale: gli eventi che non menziona mantengono il loro suono) | Partizione `ui_resources` (slot dei suoni), tramite `esp3d_sound_update_from_sd()` |
| `resource_patches` | 7 (la più bassa) | `/esp3dres/*.bin`, `/esp3dres/*.fnt` | Partizione `ui_resources` (singole voci) |
| `none` | — | — | — |

> **Nota:** gli aggiornamenti `firmware` richiedono un secondo slot OTA valido (`ota_1`). Le schede con layout a singolo slot applicativo non possono aggiornare autonomamente il firmware — il servizio lo rileva tramite `canUpdate()` e salta completamente il controllo del firmware, ma applica comunque gli aggiornamenti di risorse/configurazione/tema/lingue.

---

## Convenzione di denominazione dei file

Dopo un aggiornamento, il servizio rinomina il file di origine per segnalare l'esito. Se esiste già un file `.ok` o `.bad` di un'esecuzione precedente, il vecchio file viene prima rinominato con un suffisso numerico (`*.ok1`, `*.ok2`, …) per preservare la cronologia.

```mermaid
stateDiagram-v2
    [*] --> Detected: File sorgente trovato su SD

    Detected --> InProgress: begin() chiamato
    InProgress --> Success: Scrittura flash verificata
    InProgress --> Failure: Errore in qualsiasi fase

    Success --> OkFile: rename → .ok\n(secrets scrambled for config)
    Failure --> BadFile: rename → .bad

    OkFile --> Reboot: esp_restart()
    BadFile --> [*]: Restituisce false al chiamante
```

| Origine | In caso di successo | In caso di errore |
|---|---|---|
| `/esp3dfw.bin` | `/esp3dfw.ok` | `/esp3dfw.bad` |
| `/esp3dcnf.ini` | `/esp3dcnf.ok` *(segreti offuscati)* | `/esp3dcnf.bad` |
| `/ui_resources.bin` | `/ui_resources.ok` | `/ui_resources.bad` |
| `/esp3dtheme.ini` | `/esp3dtheme.ok` | `/esp3dtheme.bad` |
| `/ui_*.lng` | `/ui_*.ok` *(rinominato dal servizio di traduzione)* | `/ui_*.bad` |
| `/esp3dsound.ini` | `/esp3dsound.ok` | `/esp3dsound.bad` |

---

## Grafico delle dipendenze

```mermaid
graph TD
    UPD["ESP3DUpdateService"]

    UPD -->|"accessFS / releaseFS\nopen / stat / rename\nreaddir / closedir"| SD["ESP3DSD\n(filesystem/esp3d_sd.h)"]
    UPD -->|"esp_ota_begin/write/end\nesp_ota_set_boot_partition\nesp_partition_find_first\nesp_partition_erase_range\nesp_partition_write"| IDF["API OTA e\npartizioni di ESP-IDF"]
    UPD -->|"processFile / revokeFile"| CFG["ESP3DConfigFile\n(config_file/esp3d_config_file.h)"]
    UPD -->|"findSettingByIni\nwriteByte / writeString\nwriteUint32 / writeIPString"| SET["ESP3DSettings\n(core/includes/esp3d_settings.h)"]
    UPD -->|"esp3d_resources_patch_sd()"| RLIB["esp3d_resources\n(display/esp3d_resources.cpp)"]
    UPD -->|"esp3d_theme_colors_update_from_sd()"| UIMGR["UIManager / ThemeConfig\n(display/esp3d_ui.cpp)"]
    UPD -->|"esp3d_lang_packs_update_from_sd()"| TRANS["ESP3DTranslationService\n(modules/translations/)"]
    UPD -->|"set_value(update_progress)\nset_value(update_status)"| VAL["ESP3DValues\n(modules/values/esp3d_values.h)"]
    VAL -->|"callback di sottoscrizione"| SCR["Schermata di aggiornamento\n(display/screens/update_screen.cpp)"]
```

- **[Archiviazione e configurazione — Filesystem](filesystem.md)** — L'accesso alla scheda SD è controllato tramite `sd.accessFS()` / `sd.releaseFS()`. Tutte le operazioni di I/O sui file passano attraverso l'astrazione `ESP3DSD`.
- **[Archiviazione e configurazione — File di configurazione](config_file.md)** — Il parsing INI e la generazione dei file `.ok` (con offuscamento dei segreti) sono delegati interamente a `ESP3DConfigFile`.
- **[Piattaforma principale — Impostazioni](config_file.md)** — La convalida delle impostazioni e le scritture NVS passano attraverso `ESP3DSettings`.
- **[Framework UI — Schermate](common_screens.md)** — La schermata di aggiornamento si sottoscrive a `ESP3DValuesIndex::update_progress` e `update_status` per rappresentare in tempo reale la barra di avanzamento e il testo di stato.
- **[Framework UI — Risorse](ui_core.md)** — `esp3d_resources_patch_sd()` applica le singole patch binarie/dei font alla partizione `ui_resources`. Vedi anche [Risorse UI — Riferimento per lo sviluppo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flusso di rilevamento

```mermaid
flowchart TD
    A["detect() chiamato"] --> B{"SD card\naccessibile?"}
    B -->|No| Z["return none"]
    B -->|Sì| C{"impostazione\ncheck_update_on_sd abilitata?"}
    C -->|No| Z
    C -->|Sì| D{"canUpdate() &&\nesp3dfw.bin esiste\ne ha dimensione valida?"}
    D -->|Sì| E["_pendingUpdate = firmware"]
    D -->|No| F{"esp3dcnf.ini\nexists?"}
    F -->|Sì| G["_pendingUpdate = config"]
    F -->|No| H{"ui_resources.bin\nexists and valid size?"}
    H -->|Sì| I["_pendingUpdate = resources"]
    H -->|No| J{"esp3dtheme.ini\nexists?"}
    J -->|Sì| K["_pendingUpdate = theme_colors"]
    J -->|No| L{"any /ui_*.lng\nin SD root?"}
    L -->|Sì| M["_pendingUpdate = language_packs"]
    L -->|No| SN{"esp3dsound.ini\nexists?"}
    SN -->|Sì| SO["_pendingUpdate = sounds"]
    SN -->|No| N{"/esp3dres/*.bin\nor *.fnt found?"}
    N -->|Sì| O["_pendingUpdate = resource_patches"]
    N -->|No| Z

    E --> P["sd.releaseFS()\nvalore restituito"]
    G --> P
    I --> P
    K --> P
    M --> P
    SO --> P
    O --> P
```

---

## Flusso di aggiornamento del firmware

Gli aggiornamenti del firmware usano l'API OTA di ESP-IDF. Il servizio verifica che esista un vero secondo slot OTA (le schede a slot singolo vengono rifiutate da `canUpdate()`) e che il binario rientri nella partizione prima di toccare la memoria flash.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant IDF as ESP-IDF OTA

    SVC->>SD: accessFS()
    SVC->>SD: stat("/esp3dfw.bin")
    SVC->>IDF: esp_ota_get_next_update_partition()
    Note over SVC: Convalida fileSize > 0 && fileSize ≤ partition.size
    SVC->>IDF: esp_ota_begin(partition, OTA_WITH_SEQUENTIAL_WRITES)
    loop Legge blocchi da 1 KB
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

> **Nota sulla memoria:** Il buffer da 1 KB dei chunk è allocato nell'heap (`malloc(CHUNK_BUFFER_SIZE)`) invece che sullo stack, per evitare l'overflow dello stack. Viene liberato immediatamente dopo il ciclo di scrittura.

---

## Flusso di aggiornamento delle risorse dell'interfaccia

La partizione `ui_resources` contiene tutte le immagini, i font, i dati dei temi e gli slot di lingua usati da LVGL. Prima di cancellare la partizione, il binario viene validato rispetto a un header magico `ESP3` e alla chiave `RESOURCES_VARIANT` specifica della scheda, per impedire di flashare su una partizione intatta un'immagine di una scheda sbagliata.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant SD as ESP3DSD
    participant PART as partizione ui_resources

    SVC->>SD: accessFS()
    SVC->>SD: stat("/ui_resources.bin")
    SVC->>PART: esp_partition_find_first(..., "ui_resources")
    Note over SVC: Convalidare la dimensione, leggere i primi 16 byte
    SVC->>SVC: Verificare il magic "ESP3" (byte 0-3)
    SVC->>SVC: Verificare RESOURCES_VARIANT (byte 4-15)
    alt Header non valido o variante non corrispondente
        SVC->>SD: rinomina → .bad
        SVC-->>SVC: return false (nessuna cancellazione)
    end
    Note over SVC: a14: la dimensione del file deve essere uguale alla dimensione della partizione
    SVC->>SVC: Leggere gli ultimi 96 byte: 'ESPB' + nome della build + versione del firmware
    alt Nessun trailer, oppure nome / versione diversi da RESOURCES_BUILD_NAME / ESP3D_X_VERSION
        SVC->>SD: rename → .bad
        SVC-->>SVC: return false (nessuna cancellazione)
    end
    SVC->>PART: esp_partition_erase_range(0, partition.size)
    loop Leggere blocchi da 1 KB
        SVC->>SD: fread(chunk, 1024)
        SVC->>PART: esp_partition_write(offset, chunk, size)
        SVC->>SVC: callback(progress%, "Writing resources...")
    end
    SVC->>SD: rename("ui_resources.bin", "ui_resources.ok")
    SVC->>SD: releaseFS()
    SVC->>IDF: esp_restart()
```

**Trailer di build (a14):** la chiave della variante non distingue schede, risoluzioni o release, quindi gli ultimi 96 byte del file contengono la build esatta (nome della variante dell'installer e versione del firmware). Un file senza trailer ("kit di un firmware precedente?") fallisce con `Resources file not built for this firmware`; una mancata corrispondenza con `Resources file built for another firmware`. Un kit quindi funziona solo per una variante e una versione del firmware; vedi [tools_build_scripts_ui_resources.md](tools_build_scripts_ui_resources.md).

Per i dettagli sul formato binario convalidato da questo controllo dell'intestazione, vedi [Risorse UI — Riferimento per lo sviluppo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md).

---

## Flusso di aggiornamento della configurazione

Gli aggiornamenti di configurazione analizzano un file in formato INI (`/esp3dcnf.ini`) e scrivono ogni coppia chiave/valore in NVS tramite `ESP3DSettings`. Dopo un'analisi riuscita, `revokeFile()` rinomina il file INI in `.ok` e offusca i valori delle chiavi di sicurezza protette, così che le credenziali non restino in testo chiaro sulla scheda SD.

```mermaid
flowchart TD
    A["executeConfigUpdate()"] --> B["sd.accessFS()"]
    B --> C["new ESP3DConfigFile\n(path, callback, okPath, protectedKeys)"]
    C --> D["processFile()\n→ per ogni sezione/chiave/valore"]
    D --> E{"processSpecialValue?\n(radio_mode, TargetFW, output…)"}
    E -->|Sì| F["string → enum → writeByte()"]
    E -->|No| G["findSettingByIni(section, key)"]
    G --> H{"Tipo di\nimpostazione?"}
    H -->|string_t| I["writeString()"]
    H -->|byte_t| J["atoi / parsing bool → writeByte()"]
    H -->|integer_t| K["atol → writeUint32()"]
    H -->|ip_t| L["writeIPString()"]
    H -->|sconosciuto| M["salta (non è un errore)"]
    F & I & J & K & L & M --> N["revokeFile()\nrinomina .ini → .ok\noffusca le chiavi protette"]
    N --> O["sd.releaseFS()"]
    O --> P["esp_restart()"]
```

### Chiavi protette (offuscate nel file `.ok`)

Le seguenti impostazioni vengono automaticamente offuscate quando il file `.ini` viene rinominato in `.ok`, così che le credenziali sensibili non siano mai memorizzate in testo chiaro sulla scheda SD dopo un aggiornamento di configurazione riuscito:

| Chiave | Impostazione |
|---|---|
| `NOTIF_TOKEN1` | Token del servizio di notifica 1 |
| `NOTIF_TOKEN2` | Token del servizio di notifica 2 |
| `AP_Password` | Password del punto di accesso Wi-Fi |
| `STA_Password` | Password della stazione Wi-Fi |
| `ADMIN_PASSWORD` | Password admin HTTP |
| `USER_PASSWORD` | Password utente HTTP |
| `BT_Pin` | PIN Bluetooth |
| `BLE_Passkey` | Passkey BLE |

---

## Mappatura dei valori speciali INI

Alcune impostazioni richiedono una traduzione da stringa a enum prima di essere scritte in NVS. `processSpecialValue()` le gestisce prima della ricerca generica `findSettingByIni()`. I valori uguali alla sentinella di offuscamento (`HIDDEN_SETTING_VALUE`) vengono ignorati silenziosamente.

| Sezione | Chiave | Valori stringa accettati |
|---|---|---|
| `network` | `radio_mode` | `BT`, `STA`, `AP`, `SETUP`, `OFF` |
| `network` | `sta_fallback` | `BT`, `WIFI-SETUP`, `OFF` |
| `network` | `STA_IP_mode` | `DHCP`, `STATIC` |
| `system` | `TargetFW` | `GRBL`, `GRBLHAL`, `MARLIN`, `SMOOTHIEWARE`, `REPETIER`, `HP_GL`, `FLUIDNC`, `None` |
| `system` | `output` | `USB-OTG` (`USB` mantenuto come alias per i file INI scritti prima del 2026-10-30), `USB-CDC` (build di dispositivi USB CDC, a14), `SERIAL`, `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |
| `services` | `NOTIF_TYPE` | `None`, `PushOver`, `Email`, `Telegram`, `IFTTT` |

Le stringhe booleane (`yes`/`no`, `on`/`off`, `true`/`false`, `1`/`0`) sono accettate per tutte le impostazioni `byte_t`. Le coppie sezione/chiave sconosciute vengono registrate nei log e ignorate silenziosamente: non vengono trattate come errori.

---

## Feedback di avanzamento e integrazione dell'interfaccia web

Il servizio comunica l'avanzamento dell'aggiornamento alla schermata di aggiornamento LVGL tramite il livello osservabile `ESP3DValues`, mantenendo la logica di aggiornamento completamente disaccoppiata dallo stack di visualizzazione.

```mermaid
sequenceDiagram
    participant SVC as ESP3DUpdateService
    participant CB as updateCallbackWithDisplay()
    participant VAL as ESP3DValues
    participant SCR as Schermata di aggiornamento (LVGL / Core 1)

    SVC->>CB: callback(percent, statusMsg)
    CB->>VAL: set_value(update_progress, "42")
    CB->>VAL: set_value(update_status, statusMsg)
    VAL-->>SCR: onUpdateValueChange(update_progress, "42")
    SCR->>SCR: lv_bar_set_value(progress_bar, 42)
    SCR->>SCR: lv_label_set_text(percent_label, "42%")
    SCR->>SCR: checkCompletionState()
```

> **Sicurezza dei font durante l'aggiornamento delle risorse:** la schermata di aggiornamento usa solo il `lv_font_montserrat_14` integrato (incorporato nel binario del firmware) per tutte le etichette. Non usa mai i font XIP della partizione `ui_resources` perché quella partizione potrebbe essere parzialmente cancellata durante un aggiornamento delle risorse, rendendo non sicura la lettura dei dati mappati in flash.

Il hook `ESP3DUpdateWaitBeforeRebootFn` consente alla schermata di aggiornamento di vincolare il riavvio al completamento del suo ciclo di rendering finale, invece di far eseguire al servizio una sleep `esp3d_hal::wait()` alla cieca di durata fissa.

---

## Macchina a stati dello stato

```mermaid
stateDiagram-v2
    [*] --> idle: ESP3DUpdateService costruito

    idle --> detecting: detect() chiamata
    detecting --> idle: Nessun aggiornamento trovato / tipo impostato in _pendingUpdate

    idle --> in_progress: begin() / executeXxxUpdate() chiamata
    in_progress --> success: Scrittura flash verificata,\nfile rinominato .ok
    in_progress --> failed: Qualsiasi errore,\nfile rinominato .bad (ove applicabile)

    success --> [*]: esp_restart()
    failed --> [*]: Restituisce false al chiamante\n(auto_reboot_on_fail provoca anche il riavvio)

    idle --> idle: end() chiamata (ripristino a idle)
```

---

## Riferimento dell'API pubblica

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

### Tipi di callback

```cpp
// Progress notification: percent 0–100, human-readable status string
using ESP3DUpdateProgressCallback = std::function<void(uint8_t percent, const char* status)>;

// Optional hook to delay/gate reboot after a successful update
// (e.g. wait for LVGL to render the final completion screen)
using ESP3DUpdateWaitBeforeRebootFn = std::function<void(uint16_t delay_ms)>;
```

### Macro dei percorsi dei file

| Macro | Valore |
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

## Guard delle funzionalità a tempo di build

Il servizio di aggiornamento è compilato condizionalmente in base alle opzioni di funzionalità di `CMakeLists.txt`:

| Guard | Comportamento controllato |
|---|---|
| `ESP3D_SD_CARD_FEATURE` | Tutti i percorsi di aggiornamento con origine SD (firmware, configurazione, risorse, tema, lingua, patch) |
| `ESP3D_DISPLAY_FEATURE` | Patch delle risorse, colori del tema, pacchetti di lingua (richiedono `esp3d_resources` e `UIManager`) |
| `ESP3D_WIFI_FEATURE` | Chiavi INI specifiche per Wi-Fi (`STA_IP_mode`, `sta_fallback`, modalità radio `STA`/`AP`/`SETUP`) |
| `ESP3D_NOTIFICATIONS_FEATURE` | Mappatura della chiave INI `NOTIF_TYPE` |
| `ESP3D_USB_SERIAL_FEATURE` | Valore INI del client di output `USB` |
| `ESP3D_UART_EXT_FEATURE` | Valori INI dei client di output `UARTEXT` / `UART_EXT` / `EXTERNAL_MODULE` |

---

## Vincoli di memoria

- Il buffer dei chunk (`CHUNK_BUFFER_SIZE` = 1024 byte) è allocato nell'heap e liberato immediatamente dopo il ciclo di scrittura.  
- In nessun percorso di aggiornamento sono presenti allocazioni di stack di grandi dimensioni.  
- `std::string` è usato solo per evitare collisioni nei suffissi dei file in `renameToOk()` / `renameToBad()`, che vengono eseguite dopo la scrittura principale del flash — non nel percorso critico.  
- Tutte le chiamate a `malloc()` sono protette; un risultato `nullptr` produce un errore registrato e restituisce `false` immediatamente.  

Per indicazioni generali sul budget di memoria consulta [Vincoli di memoria di ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentazione correlata

- [Archiviazione e configurazione — Filesystem](filesystem.md)
- [Archiviazione e configurazione — File di configurazione](config_file.md)
- [Piattaforma principale — Impostazioni](config_file.md)
- [Framework UI — Core](ui_core.md)
- [Framework UI — Schermate comuni](common_screens.md)
- [Funzionalità — Aggiornamento OTA](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/update_ota.md)
- [Risorse UI — Riferimento per lo sviluppo](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md)
- [Guida alle risorse UI](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/ui_resources_guide.md)
- [Linee guida per la build delle schede](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/board_build_guidelines.md)
- [Vincoli di memoria di ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)
