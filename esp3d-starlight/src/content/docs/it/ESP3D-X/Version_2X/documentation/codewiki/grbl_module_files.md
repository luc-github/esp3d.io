---
title: "grbl_module_files"
---

# grbl_module_files

## Panoramica

Il modulo `grbl_module_files` implementa la **schermata File** per il target firmware GRBL CNC. Fornisce un'interfaccia basata su touch ed encoder per sfogliare la **scheda SD locale della pulsantiera**, avviare job G-code, gestire le macro, rinominare i file ed eliminare i file.

> **Distinzione di GRBL**: a differenza di FluidNC (vedi [fluidnc_module_files.md](fluidnc_module_files.md)), GRBL non espone nessuna scheda SD lato firmware né alcun protocollo di elenco dei file. Tutte le operazioni sui file riguardano quindi la scheda SD della pulsantiera stessa e i job vengono trasmessi riga per riga dall'host G-code, invece di essere avviati da remoto.

**File sorgente**: `main/display/cnc/grbl/screens/files_screen.cpp`  
**Namespace**: `filesScreen`  
**Modulo genitore**: [grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## Indice

1. [Scopo e ambito](#scopo-e-ambito)
2. [Panoramica dell'architettura](#panoramica-dellarchitettura)
3. [Strutture dati principali](#strutture-dati-principali)
4. [Diagramma d'interazione dei componenti](#diagramma-dinterazione-dei-componenti)
5. [Sottosistema di scansione asincrona dei file](#sottosistema-di-scansione-asincrona-dei-file)
6. [Modalità di azione sui file](#modalità-delle-azioni-sui-file)
7. [Ciclo di vita della schermata](#ciclo-di-vita-della-schermata)
8. [Flusso di navigazione e transizione](#flusso-di-navigazione-e-transizione)
9. [Flusso dei dati](#flusso-dei-dati)
10. [Macchina a stati](#macchina-a-stati)
11. [Pattern di sicurezza della memoria](#pattern-di-sicurezza-della-memoria)
12. [Dipendenze](#dipendenze)
13. [Moduli correlati](#moduli-correlati)

---

## Scopo e ambito

`grbl_module_files` è responsabile di:

| Responsabilità | Dettagli |
|---|---|
| **Sfogliamento SD** | Elenca file e directory dalla SD locale della pulsantiera tramite `globalFs` |
| **Avvio dei job** | Trasmette i file G-code riga per riga a GRBL tramite `gcodeHostService.addStream()` |
| **Filtro delle estensioni** | Accetta solo i file corrispondenti all'elenco di estensioni configurato (impostazione NVS `esp3d_files_extensions`) |
| **Navigazione delle directory** | Naviga nelle sottodirectory e torna a quella genitore con tracciamento del percorso in tempo reale |
| **Operazioni sui file** | Rinomina ed elimina i file (le directory sono solo navigabili) |
| **Gestione delle macro** | Contrassegna e rimuove il contrassegno dei file come macro tramite `macroManager`; salva all'uscita dalla modalità o quando si abbandona la schermata |
| **Cambio della modalità di azione** | Alterna quattro modalità operative tramite interruttore hardware o zona touch del footer |
| **Scansione asincrona** | Esegue il ciclo `readdir` della SD in un task FreeRTOS separato, così che lo spinner LVGL resti animato |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "LVGL Task (Core 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n(polling di 250 ms)"]
        DISPLAY["display_file_list()"]
        BUTTONS["Callback di Button / Switch"]
        HANDLERS["Handler delle azioni sui file"]
    end

    subgraph "Scan Task (qualsiasi core)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n(opendir / readdir / stat)"]
    end

    subgraph "Shared State (flag volatile)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n(scritto dal task di scansione)"]
        ENTRIES["file_entries_\n(di proprietà del task LVGL)"]
    end

    subgraph "Livello UI"
        LMS["ListMenuScreen"]
        SPINNER["Spinner di caricamento\n+ etichetta di stato"]
        FOOTER["Piè di pagina\n(indicatore della modalità di azione)"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

Il progetto impone una rigorosa **separazione a due thread**:

- Il **task di scansione** scrive solo in `staging_entries_` e nelle variabili flag volatili.
- Il **task LVGL** legge `staging_entries_` solo dopo che `scan_completed` è impostato (passaggio sequenziale), quindi lo scambia atomicamente in `file_entries_`.
- Le chiamate ai widget LVGL **non** vengono mai effettuate dal task di scansione.

---

## Strutture dati principali

### `FileEntry`

Rappresenta un singolo elemento dell'elenco dei file.

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

Le voci `Info` e `Error` sono contrassegnate come non selezionabili tramite `ui_manager.tagListNodeNonSelectable()` così che l'utente non possa agire su di esse per errore.

### `FileListState`

Traccia il ciclo di vita della scansione asincrona, visibile solo al task LVGL:

| Stato | Significato |
|---|---|
| `Idle` | Nessuna scansione in corso, oppure elenco esplicitamente svuotato |
| `Done` | Scansione completata correttamente; `file_entries_` è popolato |
| `Error` | Scansione non riuscita (nessuna scheda SD o errore nell'apertura della directory) |

### `FileActionMode`

Controlla cosa succede quando viene selezionata una voce dell'elenco o premuto il pulsante OK:

| Valore | Pos. interruttore | Simbolo | Azione |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | Avvia il job tramite gcode host |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | Mostra le informazioni sul file / attiva o disattiva il flag macro |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | Apre la schermata di input per la rinomina |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | Conferma e elimina il file |

La modalità attiva è sempre riflessa nel testo del footer (simbolo + etichetta tradotta).

### Variabili di stato della scansione asincrona

| Variabile | Scritta da | Letta da | Ruolo |
|---|---|---|---|
| `staging_entries_` | task di scansione | task LVGL (dopo il passaggio) | Buffer intermedio della scansione |
| `file_entries_` | solo task LVGL | solo task LVGL | Elenco attivo, visualizzato |
| `scan_completed` *(volatile)* | task di scansione | task LVGL | Segnale di completamento |
| `scan_result_valid` *(volatile)* | task di scansione | task LVGL | Indica se la scansione è riuscita |
| `scan_cancel_requested` *(volatile)* | task LVGL | task di scansione | Segnale di arresto cooperativo |
| `scan_error` *(volatile)* | task di scansione | task LVGL | Tipo di errore in caso di mancata riuscita |
| `scan_entries_count` *(volatile)* | task di scansione | task LVGL | Contatore in tempo reale per l'etichetta dello spinner |
| `pending_rescan` | task LVGL | task LVGL (timer) | Nuova scansione necessaria dopo un arresto cooperativo |

---

## Diagramma d'interazione dei componenti

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "Livello base dell'interfaccia"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "Schermate condivise CNC"
        SS["statusScreen\n(transition target)"]
        MS["mainScreen\n(back target)"]
        MM["macroManager"]
    end

    subgraph "Servizi di piattaforma"
        GFS["globalFs\n(local SD access)"]
        GHS["gcodeHostService\n(streaming dei job)"]
        XS["esp3dXsettings\n(estensioni, flag macro)"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "possiede" --> LMS
    FS -- "possiede" --> VB
    FS -- "mostra la finestra modale" --> MBS
    FS -- "mostra la finestra modale" --> IS
    FS -- "passa a" --> SS
    FS -- "passa a" --> MS
    FS -- "carica / salva / attiva" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## Sottosistema di scansione asincrona dei file

Il sottosistema di scansione rispecchia lo schema stabilito da `languages_screen` ma aggiunge l'**annullamento collaborativo** per gestire la navigazione rapida delle directory senza terminare forzatamente un task che potrebbe detenere un lock del filesystem.

```mermaid
sequenceDiagram
    participant LVGL as Task LVGL
    participant TIMER as scan_check_timer (250 ms)
    participant TASK as file_scan_task (FreeRTOS)
    participant FS as globalFs (SD)

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: nascondere i pulsanti, mostrare lo spinner
    LVGL->>LVGL: creare scan_check_timer
    LVGL->>TASK: launch_scan_task()

    loop ciclo readdir
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: controllare scan_cancel_requested
        TASK->>TASK: aggiungere la voce a staging_entries_
        TASK->>TASK: aggiornare scan_entries_count (volatile)
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop ogni 250 ms
        TIMER->>TIMER: controlla il flag scan_completed
        alt scansione ancora in corso
            TIMER->>LVGL: aggiorna l'etichetta dello spinner con scan_entries_count
        else scansione completata
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: mostra i pulsanti
            alt risultato valido
                TIMER->>LVGL: sostituisci staging_entries_ → file_entries_
                TIMER->>LVGL: display_file_list()
            else errore
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### Flusso di annullamento collaborativo

Quando l'utente naviga in una sottodirectory mentre una scansione è ancora in corso:

```mermaid
flowchart TD
    A[L'utente naviga nella directory] --> B{scan_task_handle != nullptr?}
    B -- Sì --> C["scan_cancel_requested = true\npending_rescan = true"]
    C --> D["Il task di scansione esce dal ciclo readdir\nal controllo dell'iterazione successiva"]
    D --> E["scan_completed = true\n(il task si autoelimina)"]
    E --> F["scan_check_timer scatta: scan_completed"]
    F --> G{pending_rescan?}
    G -- Sì --> H["pending_rescan = false\nlaunch_scan_task() per il nuovo percorso"]
    H --> I["Riprende il polling di 250 ms"]
    G -- No --> J["Percorso di visualizzazione normale"]
    B -- No --> K["lancia subito launch_scan_task()"]
```

> **Perché collaborativo e non forzato?** `vTaskDelete` su un task a metà di `accessFS` potrebbe lasciare il mutex del filesystem detenuto, causando un deadlock negli accessi SD futuri. Il task controlla direttamente `scan_cancel_requested`, chiude la directory in modo pulito e poi termina.

---

## Modalità delle azioni sui file

La selezione della modalità è guidata dagli eventi dell'interruttore hardware (`LV_EVENT_SWITCH_PRESSED`) oppure, quando `ESP3D_HARDWARE_SWITCH_FEATURE` non è definito, da una zona di footer con supporto touch che scorre tra i quattro stati.

```mermaid
stateDiagram-v2
    [*] --> Process_file : iniziale (interruttore in posizione 0)
    Process_file --> Set_as_macro : interruttore → 1
    Set_as_macro --> Rename_file : interruttore → 2
    Rename_file --> Delete_file : interruttore → 3
    Delete_file --> Process_file : l'interruttore torna a 0

    Set_as_macro --> Process_file : interruttore → 0\n(salva prima le macro modificate)
    Rename_file --> Process_file : interruttore → 0
    Delete_file --> Process_file : interruttore → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        chiamata a ogni uscita se isDirty()
    end note
```

### Comportamento per modalità al clic su un file

```mermaid
flowchart TD
    CLICK["File entry clicked\nor OK button pressed"] --> TYPE{Tipo di voce?}
    TYPE -- Padre --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- Dir --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- File --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{Impostazione macros_enabled?}
    INFO_CHECK -- abilitato --> INFO_ACTION["Dialogo InformationWithAction\n(pulsante macro + OK)"]
    INFO_CHECK -- disabilitato --> INFO_SIMPLE["Dialogo di informazioni semplice\n(percorso + dimensione, solo OK)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- successo --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ transizione a status_screen"]
    CONFIRM_LAUNCH -- fallimento --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- successo --> UPDATE_LIST["Remove from file_entries_\nRebuild display in-place\nRestore focus index"]
    CONFIRM_DEL -- fallimento --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- successo --> RESORT["Update entry name\nRe-sort file_entries_\nFind new position\nRestore focus"]
```

### Matrice delle operazioni su directory e file

| Operazione | File | Directory | Genitore (`..`) |
|---|---|---|---|
| Elaborazione (esegue job) | ✅ Conferma → stream | ❌ Bip di errore | ❌ |
| Imposta come macro | ✅ Dialogo info + toggle | ❌ Bip di errore | ❌ |
| Rinomina | ✅ Schermata di input di testo | ❌ Bip di errore | ❌ |
| Elimina | ✅ Conferma → elimina | ❌ Bip di errore | ❌ |
| Clic (qualsiasi modalità) | Per modalità sopra | ✅ Naviga dentro | ✅ Naviga fuori |

---

## Ciclo di vita della schermata

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{redirect_target_ impostato?}

    B -- Sì --> REDIRECT["createScreen(redirect_target_)\ndeferred via lv_timer 0 ms\nreset redirect_target_"]
    B -- No --> C["Reset transition state\nRead esp3d_files_extensions\nRead switch position"]

    C --> D["Costruisce initial_entries: Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{Hardware switch\navailable?}
    TOUCH_CHECK -- No --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n(touch cycles 4 modes)"]
    TOUCH_CHECK -- Sì --> FORCE_FOOTER["forceFooterDisplay(true)\n(hardware switch mode)"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["Registra onScreenDestroy (LV_EVENT_DELETE)\nRegistra switch_event_cb (LV_EVENT_SWITCH_PRESSED)"]
    H --> I["onScreenCreated()\naggiorna il footer per la modalità iniziale"]

    I --> J{file_entries_ è vuoto?}
    J -- Sì --> K["lv_timer (ritardo di 500 ms)\n→ start_sd_listing()"]
    J -- No --> L["display_file_list()\n(riutilizza l'elenco preservato)"]

    K --> M["Scansione asincrona → scan_check_timer_cb → display_file_list()"]

    DESTROY["Indietro / job avviato / esterno"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\nElimina scan_check_timer\nDistrugge lo spinner\nRimuove le callback degli eventi\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### Invariante chiave del ciclo di vita

`file_entries_` **non viene mai cancellato** in `prepareForDestruction()`. La lista persiste durante le transizioni modali (dialogo di conferma → annulla → ritorno alla schermata dei file), così la posizione di scorrimento dell'utente e il contenuto del file vengono preservati senza una nuova scansione costosa. La lista viene cancellata solo da:

| Innesco | Funzione |
|---|---|
| L'utente fa clic sul pulsante **Refresh** | `onRefreshButtonRelease()` |
| Avvio di una nuova scansione (inclusa dopo la navigazione della directory) | `start_sd_listing()` |

---

## Flusso di navigazione e transizione

```mermaid
flowchart LR
    MAIN["main_screen"] -- "Voce di menu File" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "Pulsante Indietro" --> MAIN
    FILES -- "Job avviato correttamente" --> STATUS["status_screen\n(JobStatus / Control mode)"]
    FILES -- "Rinomina file" --> INPUT["input_screen\n(text, 255-char max)"]
    INPUT -- "OK / Annulla" --> FILES
    FILES -- "Launch / Delete confirm\nFile info / Error" --> MSGBOX["message_box_screen"]
    MSGBOX -- "OK / Annulla / Azione" --> FILES
    FILES -- "redirect_target_ impostato" --> TARGET["any target screen\n(deferred 0 ms timer)"]
```

Il meccanismo `redirect_target_` consente ad altre schermate di richiedere un reindirizzamento post-files: `setRedirectTarget(target)` memorizza la destinazione; `create()` la rileva, azzera il flag e pianifica `createScreen(target)` tramite un `lv_timer` a ritardo zero. Questo impedisce chiamate di creazione nidificate.

---

## Flusso dei dati

```mermaid
flowchart TD
    SD[("Local SD Card\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n(scan task)"]
    STAGING -->|scambio dopo scan_completed| ENTRIES["file_entries_\n(LVGL task)"]
    ENTRIES -->|ordinamento + voce Parent opzionale| DISPLAY_LIST["display_entries (statica locale)"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → widget lista LVGL"]
    LMS -->|callback displayFileItem| ROWS["Rendered rows\n(icon + label)"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|mostrare icona macro?| ROWS
    MACROS["macroManager\n(JSON su SD)"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|click sul file / pulsante OK| HANDLER["Gestore delle azioni"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ GRBL via seriale / BT / USB"]
    HANDLER -->|"rename() / remove()"| SD
```

### Filtro delle estensioni

`esp3d_files_extensions` contiene un elenco delimitato da punti e virgola (ad es. `gcode;gco;nc;tap;txt`). Il task di scansione chiama `hasValidExtension()` per ogni voce `DT_REG` usando **corrispondenza esatta dei token** con punti e virgola sentinella, impedendo corrispondenze parziali (ad es. `g` non corrisponderebbe a `gco`). Il confronto non distingue tra maiuscole e minuscole. Il valore speciale `*` bypassa il filtro e accetta tutti i file.

### Ordine di ordinamento delle voci

Al termine della scansione `file_entries_` viene ordinato da `compareFileEntries()`:

1. `Parent` sempre per prima
2. `Error` / `Info` in secondo (mantiene l'ordine di inserimento)
3. `File` prima di `Dir` (i file sono il contenuto principale)
4. All'interno dello stesso tipo: alfabetico senza distinzione tra maiuscole e minuscole (`strcasecmp`)

---

## Macchina a stati

### Stato a schermo intero

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer (successo)
    Scanning --> ShowingError : scan_check_timer (errore SD)
    Scanning --> CancelPending : navigazione rapida tra le cartelle durante la scansione
    CancelPending --> Scanning : pending_rescan → rilancio per il nuovo percorso
    Displaying --> Modal : azione sul file (conferma / rinomina / informazioni)
    Modal --> Displaying : modale chiusa (elenco file preservato)
    ShowingError --> Scanning : Pulsante Aggiorna
    Displaying --> Scanning : Pulsante Aggiorna o navigazione della cartella
    Displaying --> [*] : Pulsante Indietro o lavoro avviato
    ShowingError --> [*] : Pulsante Indietro
```

### Aggiornamento in situ dell'eliminazione

Invece di eseguire una nuova scansione dopo un'eliminazione riuscita, il modulo esegue un aggiornamento locale ottimistico per evitare la latenza di una nuova scansione completa dell'SD:

```mermaid
flowchart LR
    DEL_OK["Cancellazione riuscita su SD"] --> REMOVE["Cancellazione della voce da file_entries_"]
    REMOVE --> REBUILD["Rebuild display_entries\n(with Parent if not at root)"]
    REBUILD --> CLAMP["Clamp pending_job_selection_index\nto new list size"]
    CLAMP --> UPDATE["updateItemList() → lista LVGL"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

Lo stesso approccio viene usato per la rinomina: la voce viene aggiornata in `file_entries_`, la lista viene riordinata, si individua la nuova posizione del file rinominato e `pending_job_selection_index` viene aggiornato di conseguenza.

---

## Pattern di sicurezza della memoria

Il modulo è destinato a un ESP32 con DRAM fortemente limitata. Vengono applicate diverse salvaguardie:

### Heap guard nel task di scansione

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

Se l'heap interno libero scende al disotto di questa soglia durante il ciclo `readdir`, la scansione si interrompe prima con le voci raccolte finora. L'etichetta dello spinner riflette il conteggio parziale; l'interfaccia si comporta in modo identico al completamento di una scansione normale.

### Punti di cattura di `std::bad_alloc`

Ogni `std::vector::emplace_back()` o `insert()` eseguito nel task LVGL è racchiuso in `try/catch(const std::exception &e)`. In caso di fallimento dell'allocazione si mantiene la lista parziale esistente, oppure il percorso con lista vuota mostra una riga "Nessun file" tradotta, invece di propagare fino a `std::terminate` (che resetta la scheda).

### `new (std::nothrow)` con controllo di nullità per l'oggetto schermo

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### Buffer statici per allocazioni ricorrenti

`display_entries`, `initial_entries` e `message_entries` sono dichiarati `static` all'interno delle rispettive funzioni per evitare allocazioni ripetute nell'heap a ogni aggiornamento della lista, seguendo la disciplina della memoria embedded ESP32 definita nelle regole di programmazione del progetto.

---

## Dipendenze

### Dipendenze di runtime

| Componente | Utilizzo |
|---|---|
| `ListMenuScreen` | Classe di schermata base che ospita la lista scorrevole, i pulsanti virtuali e il footer |
| `VirtualButtonsComponent` | Tre pulsanti: OK/Set, Refresh, Back; `getSwitchPosition()` per la modalità iniziale |
| `messageBoxScreen` | Dialoghi `show_confirmation`, `show_information`, `show_error`, `InformationWithAction` |
| `inputScreen` | `show_text_input()` per la rinomina dei file (max 255 caratteri) |
| `statusScreen` | Destinazione della transizione dopo l'avvio del job; `setInitialState(JobStatus, Control)` chiamata prima della transizione |
| `mainScreen` | Destinazione della navigazione indietro |
| `macroManager` | `isMacro()`, `toggleMacro()`, `isDirty()`, `saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)` — trasmette il file G-code a GRBL |
| `globalFs` | `accessFS`, `opendir`, `readdir`, `closedir`, `releaseFS`, `stat`, `rename`, `remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`, `readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | Tutte le stringhe visibili all'utente |
| `UIManager` | `registerScreen`, `unregisterScreen`, `getComponent`, `tagListNodeNonSelectable`, `getOrientationAngle` |
| `esp3d_task_create_unpinned` | Crea il task FreeRTOS di scansione (stack 4096 byte, priorità idle+1) |
| Timer LVGL | `lv_timer_create` per il polling della scansione (250 ms), la transizione, la pulizia e l'avvio ritardato (500 ms) |

### Guardie delle funzionalità a tempo di compilazione

| Macro | Effetto quando **non** è definita | Effetto quando **definita** |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Zona azioni del footer abilitata; il touch cicla tra 4 modalità | L'interruttore hardware gestisce solo i cambi di modalità; il footer è solo di visualizzazione |

---

## Modifiche a14

- **Comparatore di ordinamento corretto.** `std::sort` richiede un ordinamento debole stretto (`compare(x, x)` deve essere false). Il precedente `return true` anticipato per le voci Parent / Error / Info lo violava quando venivano confrontate due voci di questo tipo (comportamento indefinito, possibile crash). Le voci ora vengono ordinate prima per rango: Parent, poi Error / Info, poi i file, poi le directory; Parent / Error / Info sono equivalenti tra loro.

---

## Moduli correlati

| Modulo | Relazione |
|---|---|
| [grbl_module.md](grbl_module.md) | Modulo genitore che raggruppa tutte le schermate e i componenti specifici di GRBL |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` instrada verso `filesScreen::create()` |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | Componente fratello; condivide il contesto della connessione al trasporto GRBL |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | Schermata sorella nel modulo GRBL raggiunta dallo stesso menu |
| [fluidnc_module_files.md](fluidnc_module_files.md) | Controparte FluidNC: usa gli eventi sui file del firmware (`onFileEntryUpdate`) invece di un task di scansione SD locale |
| [common_screens.md](common_screens.md) | Fornisce `ListMenuScreen`, `inputScreen`, `messageBoxScreen`: tutti usati da questo modulo |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `ListMenuComponent`, `PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | Schermate CNC condivise: `statusScreen`, `macrosScreen`, `mainScreen`, `macroManager` |


## Documenti di progettazione (repository)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
