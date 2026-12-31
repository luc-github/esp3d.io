---
title: "Modulo schermata file grblHAL"
---

# Modulo schermata file grblHAL

**grblHAL Files Screen** (`grblhal_module_files`) implementa il browser dei file della scheda SD per le pulsantiere con firmware destinate a comunicare con un controller [grblHAL](https://github.com/grblHAL). È l'equivalente specifico di grblHAL delle schermate analoghe nei moduli FluidNC e Grbl, ma si differenzia fondamentalmente nel modo in cui ottiene e naviga l'albero dei file:

- **grblHAL elenca l'intera scheda SD in modo piatto e ricorsivo** in una singola richiesta `$F`: non viene emessa alcuna voce `[DIR:]`. La risposta è una sequenza di righe `[FILE:/absolute/path.ext|SIZE:n]` terminata da una sentinella sintetizzata `[FILE_LIST_END]`.
- **Tutta la navigazione delle directory avviene localmente** sulla pulsantiera, dopo la singola scansione iniziale. Non viene inviata al controller alcuna nuova richiesta per ciascuna directory.
- **La rinomina non è supportata** dal protocollo SD di grblHAL; la quarta posizione dell'interruttore a 4 posizioni ripete quindi *Run* invece di esporre un'azione di rinomina.

---

## Indice

1. [Posizione del modulo nel sistema](#1-posizione-del-modulo-nel-sistema)
2. [Struttura dei file](#2-struttura-dei-file)
3. [Panoramica dell'architettura](#3-panoramica-dellarchitettura)
4. [Strutture dati principali](#4-strutture-dati-principali)
5. [Macchine a stati](#5-macchine-a-stati)
6. [Protocollo SD di grblHAL](#6-protocollo-sd-di-grblhal)
7. [Flusso di elenco dei file](#7-flusso-dellelenco-dei-file)
8. [Navigazione locale delle directory](#8-navigazione-locale-delle-directory)
9. [Modalità di azione sui file](#9-modalità-di-azione-dei-file)
10. [Interazioni tra i componenti](#10-interazioni-tra-i-componenti)
11. [Riferimento delle funzioni principali](#11-riferimento-delle-funzioni-principali)
12. [Strategia di sicurezza della memoria](#12-strategia-di-sicurezza-della-memoria)
13. [Dipendenze](#13-dipendenze)

---

## 1. Posizione del modulo nel sistema

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>(schermate CNC condivise)"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>(modulo corrente)"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

La schermata dei file appartiene al sottoalbero `grblhal_module` all'interno di `UI_Framework_&_Screens`. Viene creata dal router delle schermate ([grblhal_module_screen_router.md](grblhal_module_screen_router.md)) e condivide l'infrastruttura CNC comune (schermata di stato, gestore delle macro, casella di messaggio) tramite [cnc_shared.md](cnc_shared.md).

---

## 2. Struttura dei file

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← entire module (namespace filesScreen)
    ├── FileEntry           data structure for display rows
    ├── RawFile             flat-listing record from $F
    ├── FileListState       enum – async listing state machine
    ├── FileActionMode      enum – 4-position switch actions
    ├── build_current_view()  local tree navigation
    ├── process_listing_line() line parser for $F output
    └── compareFileEntries()  sort comparator
```

Tutto risiede all'interno del **namespace `filesScreen`**, con linkage interno statico. Non esiste un header pubblico — la schermata è raggiungibile esclusivamente tramite `createScreen(ESP3DScreenType::files)` richiamato dal router delle schermate.

---

## 3. Panoramica dell'architettura

```mermaid
graph LR
    subgraph "Controller grblHAL"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "Integrazione del firmware CNC"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL target)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["Flat Listing\nall_files_ (RawFile[])"]
        VIEW["Current View\nfile_entries_ (FileEntry[])"]
        NAV["Local Navigation\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["Watchdog Timer\n(10 s stall detection)"]
    end

    subgraph "Livello dell'interfaccia"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["Indicatore di caricamento"]
        MSGBOX["messageBoxScreen\n(conferma/annulla)"]
        MACROS["macroManager\n(cnc_shared)"]
        STATUS["statusScreen\n(cnc_shared)"]
    end

    CTRL -->|"righe di output di $F"| HANDLER
    HANDLER -->|"firmware_file_entry\ncallback"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"ricompilazione locale"| BUILD
    BUILD -->|"popola"| VIEW
    NAV -->|"filtro del prefisso del percorso"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"stall rilevato"| VIEW
    LMS -->|"click su elemento"| MSGBOX
    MSGBOX -->|"conferma avvio"| CTRL
    MSGBOX -->|"conferma eliminazione"| CTRL
    LMS -->|"click su elemento"| MACROS
    MSGBOX -->|"avvio confermato"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### Decisioni architetturali chiave

| Decisione | Motivazione |
|---|---|
| Singola scansione di `$F`, navigazione locale | grblHAL emette l'intero albero in una volta — non esiste un comando per singola directory |
| Lista master `RawFile` mantenuta in memoria | Permette una navigazione istantanea delle sottodirectory senza round-trip verso il controller |
| Sentinella `[FILE_LIST_END]` | La riga `"ok"` di grblHAL viene intercettata dal gestore gcode, che sintetizza questo marcatore; la schermata si affida alla sentinella, non all'analisi di `"ok"` |
| Nessuna azione di rinomina sulla posizione 3 | Il protocollo `$F` non ha un comando di rinomina; la posizione 3 dello switch ripete *Run* |
| Timer watchdog (10 s) | Protegge dal caso in cui il controller non emette la sentinella di fine elenco |

---

## 4. Strutture dati principali

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

L'**elenco piatto master** — una voce per ogni file segnalato da `$F`. Popolato una volta per ogni scansione. La navigazione nelle directory non tocca più il controller; `build_current_view()` deriva l'albero visibile da questo vettore.

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

L'**elenco visualizzato** della directory corrente. Ricostruito da `build_current_view()` ogni volta che l'utente entra o esce da una directory. Le righe `Info` ed `Error` sono contrassegnate come non selezionabili dal gestore dell'interfaccia.

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

Corrisponde direttamente alla posizione dell'interruttore hardware a 4 posizioni. Sull'hardware solo touch, le posizioni 0–2 sono emulate (la posizione 3 è soppressa).

---

## 5. Macchine a stati

### 5.1 Macchina a stati dell'elenco file (`FileListState`)

```mermaid
stateDiagram-v2
    [*] --> Idle : modulo caricato

    Idle --> Collecting : start_sd_listing()\n$F inviato al controller
    Collecting --> Done : [FILE_LIST_END] ricevuto\nfinalize_listing()
    Collecting --> Error : [MSG:ERR:...] ricevuto\no stato di errore del firmware
    Collecting --> Timeout : watchdog scatta (stallo di 10 s)\nnessuna nuova voce

    Done --> Collecting : l'utente preme Refresh\nstart_sd_listing() di nuovo
    Error --> Collecting : l'utente preme Refresh
    Timeout --> Collecting : l'utente preme Refresh

    Done --> [*] : schermata distrutta
    Error --> [*] : schermata distrutta
    Timeout --> [*] : schermata distrutta
```

| Stato | Significato |
|---|---|
| `Idle` | Stato iniziale, nessuna scansione ancora avviata |
| `Collecting` | Ricezione delle righe `[FILE:...]` da `$F`; `listing_active = true` |
| `Done` | Elenco completo ricevuto; `all_files_` è la fonte autorevole |
| `Error` | Ricezione di un errore di mount della scheda SD o dello stato di errore del firmware |
| `Timeout` | Watchdog attivato; nessun progresso per 10 secondi consecutivi |

### 5.2 Logica del timer watchdog

Il watchdog viene attivato ogni **1 secondo** (`WATCHDOG_INTERVAL_MS = 1000`). Confronta `total_entries_processed` con `last_entry_count`. Se il valore non cambia per `MAX_STALL_COUNT = 10` tick consecutivi (10 secondi), l'elenco viene interrotto con uno stato `Timeout`.

```mermaid
flowchart TD
    TICK["Watchdog tick\n(every 1 s)"]
    CHECK{"total_entries_processed\n== last_entry_count?"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10?"}
    ABORT["list_state = Timeout\nlisting_active = false\nshow error message\nshow buttons"]

    TICK --> CHECK
    CHECK -- Sì --> INC --> LIMIT
    CHECK -- No --> RESET
    LIMIT -- Sì --> ABORT
    LIMIT -- No --> TICK
```

---

## 6. Protocollo SD di grblHAL

### 6.1 Comandi

| Comando | Scopo |
|---|---|
| `$F` | Elenca tutti i file ricorsivamente, formato flat, percorsi assoluti |
| `$F=<absolute-path>` | Esegue (stream) un file |
| `$FD=<absolute-path>` | Elimina un file |

> **Nota:** La ridenominazione non è supportata. La terza posizione dell'interruttore a 4 posizioni (indice 3) ripete quindi l'azione *Run*.

### 6.2 Formato della risposta dell'elenco

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- Ogni riga inizia con `[FILE:` e contiene il **percorso assoluto completo** (nessuna voce `[DIR:]` separata).
- Il segmento `|SIZE:n` è facoltativo ma tipicamente presente.
- La sentinella `[FILE_LIST_END]` è **sintetizzata dal gestore gcode** (`esp3d_gcode_handler_service` per il target grblHAL) quando vede l'`"ok"` che termina il comando `$F`. La schermata stessa non analizza mai le righe `"ok"` grezze.

### 6.3 Rilevamento degli errori

```
[MSG:ERR: Failed to mount device]
```

Rilevato da `is_error_message()`. Causa la transizione immediata allo stato `Error`, azzerando sia `all_files_` sia `file_entries_`.

### 6.4 Pipeline di analisi

```mermaid
flowchart LR
    LINE["Raw line from\nfirmware_file_entry callback"]
    EM{"is_end_marker()?"}
    ERR{"is_error_message()?"}
    FILE{"is_file_entry()?"}
    IGNORE["Ignora riga"]

    LINE --> EM
    EM -- Sì --> FINALIZE["finalize_listing()"]
    EM -- No --> ERR
    ERR -- Sì --> ERRHANDLER["Error state\nclear lists\nshow error UI"]
    ERR -- No --> FILE
    FILE -- Sì --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"heap libero\n>= 30 KB?"}
    MEMCHECK -- Sì --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- No --> FINALIZE
    FILE -- No --> IGNORE
```

---

## 7. Flusso dell'elenco dei file

La sequenza completa dalla creazione della schermata fino a un elenco di file popolato:

```mermaid
sequenceDiagram
    participant UI as Attività LVGL / UI
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: sottoscrivere firmware_file_entry
    Screen->>Screen: sottoscrivere firmware_status
    Screen->>ListUI: creare con segnaposto "Loading..."
    Screen->>Screen: lv_timer (ritardo di 500 ms)
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: nascondere i pulsanti di azione
    Screen->>ListUI: create_loading_spinner()

    loop Per ogni riga [FILE:...]
        Handler->>Values: impostare firmware_file_entry = line
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: estrai percorso + dimensione
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: etichetta update_scan_status()
    end

    Handler->>Values: imposta firmware_file_entry = "[FILE_LIST_END]"
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: popola file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: mostra i pulsanti di azione
```

### Persistenza dell'elenco principale

`all_files_` **non viene cancellato durante la distruzione della schermata o nelle transizioni di messageBox**. Questo significa:
- Il ritorno da una finestra di conferma mostra immediatamente di nuovo l'elenco esistente senza una nuova scansione.
- `all_files_` viene cancellato solo esplicitamente da `start_sd_listing()` (nuova scansione) o in caso di errore SD.

---

## 8. Navigazione locale delle directory

### 8.1 Modello

```mermaid
graph TD
    ROOT["/ (radice)\nall_files_ filtrato sui figli diretti"]
    D1["/subdir\nfile + altre sottodirectory"]
    D2["/subdir/deep\nsolo file"]

    ROOT -->|"l'utente seleziona la voce di directory 'subdir'"| D1
    D1 -->|"l'utente seleziona la voce di directory 'deep'"| D2
    D2 -->|"l'utente seleziona il '..' genitore"| D1
    D1 -->|"l'utente seleziona il '..' genitore"| ROOT
```

Durante la navigazione non ci sono **richieste al controller**. Ogni cambio di directory ricostruisce `file_entries_` da `all_files_` usando `build_current_view()`.

### 8.2 Logica di `build_current_view()`

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = e.g. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["Per ogni RawFile in all_files_"]
    MATCH{"rf.path starts\nwith prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"rel contiene '/'?"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["For each dir in subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- No --> LOOP
    MATCH -- Sì --> REL --> SLASH
    SLASH -- No --> ADDFILE --> LOOP
    SLASH -- Sì --> ADDDIR --> LOOP
    LOOP -->|"fatto"| PREPEND
```

### 8.3 Helper di percorso

| Funzione | Input | Output |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/` (no-op) |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 Ordine di ordinamento (`compareFileEntries`)

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. Modalità di azione dei file

L'interruttore hardware a 4 posizioni (o l'emulazione touch a 3 posizioni) controlla cosa succede quando l'utente seleziona un file:

```mermaid
stateDiagram-v2
    [*] --> Process_file : screen created\n(reads initial switch position)

    Process_file --> Set_as_macro : interruttore → pos 1
    Set_as_macro --> Delete_file : interruttore → pos 2
    Delete_file --> Process_file_2 : interruttore → pos 3

    Process_file_2 --> Delete_file : interruttore → pos 2
    Delete_file --> Set_as_macro : interruttore → pos 1
    Set_as_macro --> Process_file : interruttore → pos 0
    Process_file --> Process_file_2 : interruttore → pos 3

    note right of Set_as_macro : isDirty()? saveToFile()\non mode exit
    note right of Process_file_2 : Identical to Process_file\n(no rename on grblHAL)
```

### Dettagli delle azioni

| Posizione dell'interruttore | Icona | Azione alla selezione del file |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | Mostra la conferma → `$F=<path>` → transizione a `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` (o `LV_SYMBOL_FILE` se le macro sono disabilitate) | Mostra le informazioni sul file / alterna il tag macro tramite `macroManager` |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | Mostra la conferma → `$FD=<path>` → aggiorna `all_files_` locale |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | Uguale alla posizione 0 (grblHAL non ha la rinomina) |

#### Selezione della directory (in qualsiasi modalità)

- **Voce directory**: scendi nella directory (locale, nessuna richiesta di rete).
- **Voce `..` padre**: risali alla directory padre (locale).
- **Riga di errore / informazioni**: ignorata (non selezionabile).
- **Directory in modalità Delete**: rifiutata con `ESP3D_ERROR_BEEP` — solo i file possono essere eliminati.

#### Visualizzazione del footer

La barra del footer mostra sempre l'icona della modalità di azione corrente e un'etichetta tradotta. Sull'hardware touch la zona sinistra del footer funge anche da pulsante di ciclo delle modalità (3 stati: Run → Macro → Delete).

---

## 10. Interazioni tra i componenti

### 10.1 Diagramma delle interazioni

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["filesScreen\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["macroManager\n(macro_manager.cpp)"]
        SS["statusScreen\n(status_screen.cpp)"]
        MS["mainScreen\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["messageBoxScreen\n(confirm / info / error)"]
    end

    subgraph "Integrazione del firmware CNC"
        GCH["GCodeHandlerService\n(grblHAL target)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "Piattaforma principale"
        UIM["UIManager\n(screen registration)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"aggiornamenti di firmware_file_entry"| XValues
    XValues -->|"callback onFileEntryUpdate"| FS
    XValues -->|"callback on_firmware_status_update"| FS
    FS -->|"create / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState (JobStatus)"| SS
    FS -->|"transizione di nuovo a"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 Eventi del ciclo di vita della schermata

| Evento | Handler | Effetto |
|---|---|---|
| Schermata creata | `create()` → `onScreenCreated()` | Sottoscrizione ai valori; decide se scansionare o riusare la lista |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | Annulla la registrazione da UIManager; elimina l'istanza C++ |
| `prepareForDestruction()` | Chiamata prima di qualsiasi transizione | Ferma il watchdog; annulla la sottoscrizione; nasconde lo spinner; salva le macro se modificate |
| `redirect_target_` impostato | inizio di `create()` | Redirect differito tramite `lv_timer`; salta la costruzione completa della schermata |

### 10.3 Destinazioni delle transizioni

| Azione dell'utente | Schermata di destinazione |
|---|---|
| Conferma avvio del lavoro | `statusScreen` (JobStatus / Control mode) |
| Pulsante Indietro | `mainScreen` |
| Chiusura della finestra di conferma / annullamento | Ritorna a `filesScreen` (ricreata, riusa `all_files_`) |

---

## 11. Riferimento delle funzioni principali

### 11.1 `process_listing_line(const char *line) → bool`

Analizza una singola riga emessa dall'handler gcode di grblHAL. Restituisce `true` per continuare, `false` quando l'elenco è completo o annullato.

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

Memory guard: se l'heap interno libero scende sotto `MIN_FREE_HEAP_BYTES` (30 KB), `finalize_listing()` viene chiamato immediatamente per interrompere la raccolta e mostrare ciò che è stato raccolto finora.

### 11.2 `build_current_view()`

Ricompila `file_entries_` da `all_files_` per la directory corrente (`current_path`). I file figli immediati diventano voci `File`; i percorsi più profondi contribuiscono con al massimo una voce `Dir` per il componente della sottodirectory immediata.

Chiamata da: `display_file_list()`, a sua volta chiamata da `finalize_listing()` e da ogni azione di navigazione locale.

### 11.3 `display_file_list()`

Punto di ingresso autorevole unico per il popolamento del widget elenco. Sequenza:

1. Chiama `build_current_view()`.
2. Aggiorna il titolo dell'elenco a `current_path`.
3. Se `file_entries_` è vuoto → mostra il messaggio informativo `no_files`.
4. Ordina con `compareFileEntries()`.
5. Antepone una voce `Parent` se `current_path != "/"`.
6. Chiama `ListMenuScreen::updateItemList()`.
7. Ripristina il focus su `pending_job_selection_index` se impostato (ritorno da un annullamento).

### 11.4 `compareFileEntries(a, b) → bool`

Ordinamento debole rigoroso per `std::sort`. Priorità: Parent → Error/Info → File (alfabetico) → Dir (alfabetico). Indipendente dalle maiuscole/minuscole tramite `strcasecmp`.

### 11.5 `RawFile` (struct)

Archiviazione interna per ogni file restituito da `$F`. Campi: `path` (percorso assoluto completo), `size` (numero di byte come stringa). Memorizzato in `all_files_` (statico, persiste tra le visite alla schermata).

### 11.6 `finalize_listing()`

Terminazione condivisa sia per il percorso normale di fine elenco sia per il percorso di interruzione per memoria scarsa / stall:

1. `stop_watchdog_timer()`
2. `list_state = Done`, `listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. Mostra i pulsanti di azione

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

Imposta un reindirizzamento one-shot. Quando `create()` viene chiamato successivamente (ad es. dopo la chiusura di un messageBox), naviga immediatamente a `target` tramite un timer LVGL a ritardo zero invece di ricreare la schermata dei file. Usato dopo un avvio di job riuscito per saltare a `statusScreen`.

---

## 12. Strategia di sicurezza della memoria

L'heap dell'ESP32 è fortemente limitato (vedi [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)). Il modulo applica diversi pattern difensivi:

### 12.1 Protezione dell'heap libero minimo

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

Verificato in `process_listing_line()` prima di ogni `push_back`. Se la soglia viene superata, `finalize_listing()` viene chiamato immediatamente: l'utente ottiene i file già raccolti.

### 12.2 Contenimento di `std::bad_alloc`

Ogni mutazione di `std::vector` che avviene nel contesto di una callback LVGL è avvolta in `try/catch(const std::exception&)`. Un `std::bad_alloc` non gestito nel contesto LVGL chiama `std::terminate` e riavvia la scheda. In caso di catch, la funzione registra l'errore e termina restituendo la struttura costruita parzialmente, senza mai propagare l'eccezione.

### 12.3 Conservazione di `file_entries_` tra le finestre di dialogo

`prepareForDestruction()` **non svuota** deliberatamente `file_entries_` né `all_files_`. Questo preserva la vista della directory dell'utente durante i cicli di andata e ritorno delle finestre di conferma (conferma avvio, conferma eliminazione, annulla). Gli elenchi vengono svuotati solo da:

- `start_sd_listing()` — aggiornamento esplicito
- `on_firmware_status_update()` — errore della scheda SD
- `process_listing_line()` — riga di errore di mount

### 12.4 `new (std::nothrow)` per l'istanza dello schermo

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

Impedisce che un `std::bad_alloc` sollevato possa sfuggire. Il valore null viene controllato immediatamente; in caso di errore la funzione termina senza mostrare la schermata.

---

## 13. Dipendenze

### 13.1 Dipendenze di compilazione

| Dipendenza | Modulo | Ruolo |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | Widget di base per l'elenco di file scorrevole |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | Finestre di conferma e di errore |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | Tagging e persistenza delle macro lato pulsantiera |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | Schermata di destinazione dopo il lancio del lavoro |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | Schermata di destinazione per la navigazione indietro |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | Invia i comandi `$F`, `$F=`, `$FD=` |
| `ESP3DValues` | [values.md](values.md) | Fornisce le callback `firmware_file_entry` e `firmware_status` |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | Legge l'impostazione `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [translations.md](translations.md) | Stringhe dell'interfaccia localizzate |
| `UIManager` | [ui_core.md](ui_core.md) | Registrazione della schermata e ricerca dei componenti |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | Pulsanti di azione e lettura della posizione dell'interruttore |
| `esp3d_resources` | [ui_core.md](ui_core.md) | Descrittori di immagini (`ok_b`, `refresh_b`, `back_b`, ecc.) |

### 13.2 Sottoscrizioni ai valori a runtime

| `ESP3DValuesIndex` | Direzione | Scopo |
|---|---|---|
| `firmware_file_entry` | Sottoscrizione | Riceve ogni riga `[FILE:...]` analizzata e il valore sentinella `[FILE_LIST_END]` |
| `firmware_status` | Sottoscrizione | Rileva gli stati con prefisso `"error:"` per interrompere l'elenco in caso di errore SD |

Entrambe le sottoscrizioni vengono stabilite in `create()` e rimosse in `prepareForDestruction()`. `start_sd_listing()` annulla e ristabilisce la sottoscrizione a `firmware_file_entry` in modo difensivo, per prevenire doppie sottoscrizioni tra i cicli di aggiornamento.

### 13.3 Schermate sorelle di grblHAL

| Schermata | Modulo | Relazione |
|---|---|---|
| Router delle schermate | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | Invia `createScreen(ESP3DScreenType::files)` |
| Stato della connessione | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | Indipendente; mostrata nelle schermate principale e di stato |
| Cambio utensile | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | Avviata quando il controller segnala una richiesta di cambio utensile |
| Sonda | [grblhal_module_probe.md](grblhal_module_probe.md) | Flusso di lavoro di sondaggio indipendente |

Per le implementazioni equivalenti della schermata dei file negli altri firmware di destinazione, vedi [fluidnc_module_files.md](fluidnc_module_files.md) (guidata da eventi, scansione per directory) e [grbl_module_files.md](grbl_module_files.md) (attività di scansione in background con `dirent`).

---

## a14 Modifiche

- **Comparatore di ordinamento corretto.** `std::sort` richiede un ordinamento debole stretto (`compare(x, x)` deve essere false). Il precedente `return true` anticipato per le voci Parent / Error / Info lo violava quando due di queste voci venivano confrontate (comportamento indefinito, possibile crash). Le voci ora vengono ordinate prima per rango: Parent, poi Error / Info, poi i file, poi le directory; Parent / Error / Info sono equivalenti tra loro.
- **Errore durante un elenco.** Uno stato di errore del firmware durante l'elenco (prefisso verificato senza distinzione tra maiuscole e minuscole: i handler pubblicano `ERROR:<code>` o `Error:…`) mostra il messaggio tradotto `no_sd_card`: un errore in quel punto significa che la scheda è assente o non leggibile (ad esempio FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` non viene letto in quel momento, poiché il handler pubblica `firmware_status` prima di esso e contiene ancora l'errore precedente; il testo grezzo del firmware resta nei log e nella cronologia dei messaggi.
- Le righe dell'elenco arrivano tramite `firmware_file_entry`, un valore in streaming che non viene mai unito o saltato, impostato con `set_value_wait()` dal handler, quindi una raffica di righe a 115200 baud non viene più troncata (vedi [values.md](values.md)).
