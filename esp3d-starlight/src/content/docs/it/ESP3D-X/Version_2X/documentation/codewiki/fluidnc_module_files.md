---
title: "Modulo FluidNC — Schermata file (`fluidnc_module_files`)"
---

# Modulo FluidNC — Schermata file (`fluidnc_module_files`)

## Introduzione

La **Schermata file** è il browser dei file della scheda SD per il target firmware CNC FluidNC. Permette all'operatore di navigare nell'albero delle directory della scheda SD, avviare job GCode, contrassegnare i file come macro ad accesso rapido, rinominare i file ed eliminare i file, il tutto senza lasciare l'interfaccia della pulsantiera. La schermata si basa sull'infrastruttura condivisa [`ListMenuScreen`](UI_Framework_and_Screens.md) e gestisce FluidNC tramite il [`GCode Host Service`](CNC_Firmware_Integration.md) mediante i comandi FluidNC nativi `$SD/…`.

**File sorgente:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Namespace:** `filesScreen`

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph UI_Layer["Livello UI (LVGL / Core 1)"]
        FS["filesScreen\n(files_screen.cpp)"]
        LMS["ListMenuScreen\n(base class)"]
        LMC["ListMenuComponent\n(scrollable list)"]
        VBC["VirtualButtonsComponent\n(Set / Refresh / Back)"]
        MBX["messageBoxScreen\n(confirm / info dialogs)"]
        INP["inputScreen\n(rename text input)"]
    end

    subgraph CNC_Layer["Livello di integrazione CNC"]
        GCH["ESP3DGCodeHandlerService\n(esp3dGcodeHandler)"]
        VAL["ESP3DValues\n(observable value bus)"]
        SS["statusScreen\n(post-job-launch target)"]
    end

    subgraph MacroLayer["Sistema macro"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n(macro INI file on flash)"]
    end

    subgraph FluidNC["Firmware FluidNC (controller CNC)"]
        SD["Scheda SD"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"eredita / possiede"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"finestre di dialogo modali"| MBX
    FS -->|"input per la rinomina"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"seriale / BT / socket"| FNCMD
    FNCMD --> SD
    VAL -->|"firmware_file_entry callback"| FS
    VAL -->|"firmware_status callback"| FS
    FS -->|"setInitialState() + reindirizzamento"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"lettura/scrittura INI"| GFS
```

---

## Struttura del modulo

Ogni BSP a livello di scheda e applicazione di fabbrica è documentato in [Pacchetti di supporto alla scheda](Board_Support_Packages.md). La schermata dei file esiste esclusivamente nel target dell'interfaccia FluidNC, come parallela alle schermate analoghe dei moduli grbl e grblHAL.

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## Strutture dati principali

### `FileEntry`

Rappresenta un singolo elemento nell'elenco della scheda SD. Tre costruttori coprono le diverse categorie di elementi:

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

Le righe `Info` ed `Error` sono contrassegnate come **non selezionabili** tramite `ui_manager.tagListNodeNonSelectable()` in modo che la navigazione con encoder e touch le salti automaticamente.

---

### `FileListState` — Macchina a stati asincrona per l'elenco

L'elenco SD è gestito dal comando `$SD/List` di FluidNC, il cui output arriva riga per riga tramite la callback della value-bus `onFileEntryUpdate`. Una macchina a stati monitora l'avanzamento:

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : start_sd_listing() nella radice (/)
    Idle --> Searching  : start_sd_listing() in una sottodirectory

    Searching --> Collecting : Riga Target DIR corrispondente alla profondità corretta
    Searching --> Error     : [MSG:ERR: Failed to mount device] ricevuto
    Searching --> Timeout   : Il watchdog si attiva dopo 10 s senza dati

    Collecting --> Done    : Marcatore di fine [/sd/…] ricevuto
    Collecting --> Done    : Rilevata una voce a profondità minore (fine implicita)
    Collecting --> Done    : Protezione per memoria bassa attivata (soglia ≥30 KB)
    Collecting --> Error   : [MSG:ERR: Failed to mount device] ricevuto
    Collecting --> Timeout : Il watchdog si attiva dopo 10 s senza dati

    Done    --> Idle : Chiamata successiva a start_sd_listing()
    Error   --> Idle : Chiamata successiva a start_sd_listing()
    Timeout --> Idle : Chiamata successiva a start_sd_listing()
```

| Stato | Significato |
|---|---|
| `Idle` | Nessun elenco in corso |
| `Searching` | Scansione dell'output per trovare l'intestazione della sottodirectory di destinazione |
| `Collecting` | Accumulo delle voci figlie a `target_depth` |
| `Done` | Raccolta completata; elenco consegnato a LVGL |
| `Error` | Mount della SD non riuscito o errore del firmware |
| `Timeout` | Watchdog scaduto — nessuna nuova voce per 10 s |

---

### `FileActionMode` — Interazione con i file in modalità multipla

Un interruttore virtuale a quattro posizioni (interruttore rotativo hardware o toggle del footer emulato tramite touch) seleziona l'azione attivata quando l'operatore fa clic su un file:

```mermaid
flowchart LR
    S0["0 · Processo\nLV_SYMBOL_DRIVE"]
    S1["1 · Macro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Rinomina\nLV_SYMBOL_EDIT"]
    S3["3 · Elimina\nLV_SYMBOL_TRASH"]

    S0 -->|"switch +"| S1 -->|"switch +"| S2 -->|"switch +"| S3
    S3 -->|"switch -"| S2 -->|"switch -"| S1 -->|"switch -"| S0
```

| Modalità | Simbolo | File | Directory | Genitore |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | Conferma → `$SD/Run=<path>` | Naviga dentro | Sali al livello superiore |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | Mostra info + toggle macro | Bip di errore | Bip di errore |
| `Rename_file` | `LV_SYMBOL_EDIT` | Apre l'input di testo `inputScreen` | Bip di errore | Bip di errore |
| `Delete_file` | `LV_SYMBOL_TRASH` | Conferma → `$SD/Delete=<path>` | Bip di errore | Bip di errore |

> **Nota:** quando le macro sono disabilitate nelle impostazioni (`esp3d_macros_enabled = 0`), la modalità 1 si riduce a un semplice dialogo di informazioni sul file, senza l'azione del toggle.

---

## Flusso dei dati

### Sequenza di elenco della scheda SD

```mermaid
sequenceDiagram
    participant UI as filesScreen (LVGL / Core 1)
    participant GCH as GCodeHandlerService
    participant FNC as firmware FluidNC
    participant VAL as bus ESP3DValues

    UI->>UI: create() chiamata
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer() [tick 1 s]
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List (tramite transport)

    loop Per ogni riga di output
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt DIR o FILE alla profondità di destinazione
            UI->>UI: file_entries_.emplace_back(...)
        else Marcatore di fine / ritorno a profondità ridotta
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else Marcatore di errore
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt Il watchdog scatta (blocco di 10 s)
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### Flusso delle operazioni sui file (modalità Process)

```mermaid
sequenceDiagram
    participant Op as Operatore
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: Fai clic sul file (mode = Process_file)
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: Visualizza la finestra di dialogo

    alt Confermato
        Op->>MBX: Premi OK
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: Reindirizzamento (tramite timer differito di create())
    else Annullato
        Op->>MBX: Premi Annulla
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: Torna all'elenco dei file (senza nuova scansione)
    end
```

---

### Flusso di rinomina

```mermaid
sequenceDiagram
    participant Op as Operator
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: Clic sul file (modalità = Rename_file)
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: Mostra la tastiera con il nome precompilato

    Op->>INP: Modifica il nome e conferma
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: Aggiorna file_entries_ sul posto (riordino + ripristino della selezione)
    UI->>UI: display_file_list()
```

---

## Sottosistemi principali

### Watchdog Timer

Protegge dal caso in cui FluidNC non risponda (SD rimossa, firmware bloccato):

| Parametro | Valore |
|---|---|
| Intervallo | 1 000 ms |
| Soglia di blocco | 10 tick silenziosi consecutivi → `Timeout` |
| In caso di timeout | Spinner distrutto, messaggio di errore visualizzato, pulsanti mostrati di nuovo |

Il contatore di blocco si azzera ogni volta che `total_entries_processed` aumenta, quindi qualsiasi flusso di dati — anche lento — mantiene vivo il watchdog.

---

### Spinner di caricamento

Un widget `lv_spinner` temporaneo con un'etichetta di stato (`"Processing: N"`) viene sovrapposto al contenitore della lista mentre l'elenco è in corso. Viene creato da `create_loading_spinner()` e distrutto da `destroy_loading_spinner()` come parte delle transizioni Done / Error / Timeout. Entrambi i widget usano i token del tema (`ESP3D_SPINNER_*`, `ESP3D_ACCENT_ACTIVE_COLOR`) per la coerenza visiva. Vedi [UI Style Guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

---

### Filtro per estensione

Vengono aggiunti a `file_entries_` solo i file la cui estensione (senza distinzione tra maiuscole e minuscole) è presente nella stringa `extensions` separata da punti e virgola. Il valore viene letto dall'impostazione NVS `esp3d_files_extensions` al momento della creazione della schermata (predefinito: `"gcode;gco;nc;tap;txt"`). Impostandolo su `"*"` il filtraggio viene disattivato completamente.

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### Integrazione delle macro

Il sistema di macro è gestito da [`macroManager`](cnc_shared.md) (condiviso tra i target firmware CNC). La schermata dei file si integra con esso come segue:

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini on flash"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() al cambio di modalità o su Back"| MM
    MM -->|"loadFromFile() al primo utilizzo"| GFS
    MM -->|"saveToFile() scrive l'INI"| GFS
```

- **Display**: I file contrassegnati come macro mostrano `ESP3D_SYMBOL_ROBOT` invece di `LV_SYMBOL_FILE` nell'elenco.
- **Persistenza**: L'elenco delle macro viene salvato in modo pigro — `saveToFile()` viene chiamato solo quando si esce dalla modalità macro (i cambi di switch che allontanano dalla modalità 1) o premendo Back con modifiche non salvate (`isDirty() == true`).

Il formato del file INI delle macro scritto da `macroManager::saveToFile()`:
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### Meccanismo del target di reindirizzamento

Dopo un avvio del job riuscito, la schermata non può distruggersi dall'interno di una callback LVGL. Anzi, memorizza il tipo di schermata di destinazione e rimanda la transizione:

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

Quando `create()` viene chiamato successivamente (dal meccanismo di rotazione delle schermate), rileva un target di reindirizzamento diverso da `none`, avvia un timer LVGL one-shot con ritardo zero che chiama `createScreen(deferred_target)` e ritorna immediatamente — impedendo che la schermata dei file venga ricreata sopra la schermata di destinazione.

### Conservazione dello stato tra le finestre di dialogo modali

`prepareForDestruction()` **non** cancella intenzionalmente `file_entries_`. La lista persiste in memoria così che, tornando da una finestra di conferma (Confirm / Cancel), venga chiamata `display_file_list()` e la vista venga ricostruita immediatamente senza una nuova scansione SD. La lista viene scartata solo quando:

1. `start_sd_listing()` avvia una nuova scansione (pulsante Refresh o navigazione delle directory).
2. Viene rilevato un errore SD in `on_firmware_status_update()` o `process_listing_line()`.

---

## Sicurezza della memoria

La schermata dei file funziona su un ESP32 con risorse molto limitate. Vengono applicate diverse protezioni in vari punti:

| Protezione | Posizione | Azione in caso di errore |
|---|---|---|
| Minimo di 30 KB di heap libero (`MIN_FREE_HEAP_BYTES`) | `process_listing_line()` (stato Collecting) | Interrompe la raccolta, mostra la lista parziale |
| Blocchi catch di `std::bad_alloc` | Tutte le chiamate `emplace_back` / `insert` | Registra l'errore, interrompe la raccolta o lascia la lista invariata |
| `std::nothrow` new | Costruzione di `ListMenuScreen` in `create()` | Esce senza creare la schermata, la schermata precedente viene preservata |
| Flag `file_entries_modification_in_progress` | Rilevamento di modifiche concorrenti | Dichiarato `volatile`, impedisce aggiornamenti asincroni interlacciati |

Vedi [Guida ai vincoli di memoria di ESP32](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per la politica di allocazione più ampia.

---

## Ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen (oggetto LVGL)
    participant LVGL as runtime LVGL

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET (azzera timer/flag)
    FS->>FS: Legge esp3d_files_extensions da NVS
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: istanza
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated() - decide se scansionare o riutilizzare
    FS->>FS: start_sd_listing() [differita di 500 ms]

    note over FS,LVGL: La schermata è attiva

    SYS->>FS: Pulsante Indietro → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: elimina files_screen_obj_instance
```

### Pattern della coppia di timer

Come tutte le schermate CNC, la schermata dei file usa il pattern standard a due timer per evitare di modificare gli oggetti LVGL dall'interno di una callback di evento:

| Timer | Scopo |
|---|---|
| `cleanup_timer` | Chiama `prepareForDestruction()` e poi pianifica `transition_timer` |
| `transition_timer` | Chiama `createScreen(next_screen_target)` dopo `ESP3D_TRANSITION_SCREEN_DELAY_MS` |

Per la specifica completa del pattern vedi [Screen Transitions Flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Pulsanti virtuali

| Indice | Icona | Pressione | Rilascio (breve) | Rilascio (lungo) |
|---|---|---|---|---|
| 0 | `ok_b` | — | Conferma la selezione (come il clic sull'elemento) | — |
| 1 | `refresh_b` | Bip di selezione | Cancella l'elenco + `start_sd_listing()` | — |
| 2 | `back_b` | Bip di ritorno | Salva le macro se modificate → transizione alla schermata `main` | — |

Tutti e tre i pulsanti sono **nascosti** durante un elenco SD attivo e **vengono mostrati** di nuovo al termine dell'elenco (Done, Error o Timeout).

---

## Riferimento dei comandi FluidNC

| Operazione | Comando inviato | Risposta analizzata |
|---|---|---|
| Elenca la scheda SD | `$SD/List` | `[DIR:name]`, `[FILE:name\|SIZE:n]`, `[/sd/…]`, `[MSG:ERR:…]` |
| Avvia il job | `$SD/Run=<full_path>` | Aggiornamenti di stato del firmware tramite il valore `firmware_status` |
| Elimina il file | `$SD/Delete=<full_path>` | Confermato implicitamente dall'assenza di errori |
| Rinomina il file | `$SD/Rename=<old_path>><new_path>` | Confermato implicitamente dall'assenza di errori |

### Formato dell'output dell'elenco e analisi della profondità

L'output di `$SD/List` di FluidNC usa il numero di spazi dopo `:` per codificare la profondità della gerarchia. Le regole di analisi sono:

- **Voci DIR**: profondità = numero di spazi dopo `:`
- **Voci FILE**: profondità = (numero di spazi dopo `:`) − 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

Il parser imposta `target_depth` sulla profondità dei figli della directory di destinazione. Quando una riga arriva a una profondità inferiore a `target_depth`, la raccolta è considerata completa.

---

## Riepilogo delle interazioni tra i componenti

```mermaid
graph LR
    subgraph files_screen_internals["Interni di files_screen.cpp"]
        FE["FileEntry\n(struttura)"]
        FLS["FileListState\n(macchina a stati)"]
        FAM["FileActionMode\n(posizione dell'interruttore)"]
        WD["Watchdog\n(lv_timer 1 s)"]
        SPIN["Spinner di caricamento\n(lv_spinner + etichetta)"]
        EXT["Filtro estensioni\n(elenco separato da punti e virgola)"]
        REDIR["Destinazione di reindirizzamento\n(navigazione differita)"]
    end

    subgraph External_Modules["Moduli esterni"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues bus"]
        SS2["statusScreen"]
    end

    FLS -->|"mostra/nascondi"| SPIN
    FLS -->|"avvia/ferma"| WD
    FLS -->|"on Done → updateItemList()"| LMS2
    FAM -->|"Processo → conferma"| MBX2
    FAM -->|"Rinomina → campo di testo"| INP2
    FAM -->|"Macro → toggle"| MM2
    FAM -->|"Elimina → conferma"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|"on_firmware_status_update"| FLS
    GCH2 -->|"job avviato"| REDIR
    REDIR -->|"redirect di create()"| SS2
    EXT -->|"filtra le voci in"| FE
    FE -->|"visualizzato in"| LMS2
```

---

## Modifiche della a14

- **Comparatore di ordinamento corretto.** `std::sort` richiede un ordinamento debole rigoroso (`compare(x, x)` deve essere false). Il precedente `return true` anticipato per le voci Parent / Error / Info lo violava quando due di queste voci venivano confrontate (comportamento indefinito, possibile crash). Ora le voci vengono ordinate prima per rango: Parent, poi Error / Info, poi i file, poi le directory; Parent / Error / Info sono equivalenti tra loro.
- **Errore durante un elenco.** Uno stato di errore del firmware durante l'elenco (prefisso verificato senza distinzione tra maiuscole e minuscole: gli handler pubblicano `ERROR:<code>` o `Error:…`) mostra il messaggio `no_sd_card` tradotto: un errore in quel punto significa che la scheda è assente o non leggibile (ad esempio FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` non viene letto in quel momento, perché l'handler pubblica `firmware_status` prima di esso e quest'ultimo contiene ancora l'errore precedente. I messaggi FluidNC "no SD card" (`sdmmc_card_init failed`, `Failed to mount device`, `SD Card is inaccessible`) vengono ignorati dall'handler (nessun errore del firmware, nessuna voce nella cronologia, vedi [cnc_fluidnc.md](cnc_fluidnc.md)); l'elenco riconosce comunque direttamente `[MSG:ERR: Failed to mount device]` (`is_error_message()`).
- Le righe dell'elenco arrivano tramite `firmware_file_entry`, un valore di stream che non viene mai unito o saltato, impostato con `set_value_wait()` dall'handler, quindi una raffica di righe a 115200 baud non viene più troncata (vedi [values.md](values.md)).
- Il marcatore di fine elenco di FluidNC è accettato come `[/sd/ …]` (versioni precedenti) o `[/sd …]` (versioni recenti).

---

## Documentazione correlata

| Argomento | Documentazione |
|---|---|
| Infrastruttura di base dell'interfaccia web e ciclo di vita delle schermate | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager (schermate CNC condivise) | [cnc_shared.md](cnc_shared.md) |
| Schermata Change Tool (FluidNC) | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| Schermata Probe (FluidNC) | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| Componente di stato della connessione | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| GCode Host e architettura di streaming | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| Pattern del timer di transizione tra schermate | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Token del tema e guida allo stile LVGL | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Vincoli di memoria di ESP32 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## Documenti di progettazione (repository)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
