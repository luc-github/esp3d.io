---
title: "Sistema macro"
---

# Sistema macro

## Introduzione

Il **sistema macro** consente all'operatore della pulsantiera di registrare i file GCode usati più di frequente come collegamenti rapidi a un tocco chiamati *macro*. Quando un file viene contrassegnato come macro, appare nella schermata Macros dedicata, dove può essere eseguito, rinominato, riordinato o rimosso senza dover navigare ogni volta l'intero albero dei file.

Il modulo è suddiviso in due livelli che collaborano tra loro:

| Livello | Posizione | Responsabilità |
|---|---|---|
| namespace `macroManager` | `main/display/cnc/screens/macro_manager.h/.cpp` | Gestione dell'elenco in memoria + persistenza INI |
| namespace `macrosScreen` | `main/display/cnc/screens/macros_screen.cpp` | Interfaccia utente LVGL basata su `ListMenuScreen` |

Entrambi i livelli sono condivisi tra i tre target di firmware CNC supportati (FluidNC, grbl, grblHAL).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph UI["Livello UI (LVGL / Core 1)"]
        FS["filesScreen\n(all 3 firmware targets)"]
        MS["macrosScreen\n(macros_screen.cpp)"]
    end

    subgraph DataLayer["Livello dati"]
        MM["macroManager namespace\n(macro_manager.cpp)"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["Archiviazione (LittleFS)"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["Esecuzione CNC"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(percorso)" --> MM
    MS -- "Query CRUD" --> MM
    MM -- "possiede" --> VEC
    VEC -- "tipo di elemento" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## Descrizione dei componenti

### `MacroEntry` (struttura dati)

Definita in `macro_manager.h`.

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` è l'identificatore canonico; `description` è ciò che l'interfaccia mostra (ricorre al nome del file quando è vuoto).

---

### Namespace `macroManager`

Privo di stato dal punto di vista del chiamante: tutto lo stato risiede in variabili statiche di modulo all'interno di `macro_manager.cpp`.

#### Categorie dell'API

**Funzioni di query** — in sola lettura, sicure da chiamare in qualsiasi momento:

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `isMacro(path)` | `bool` | Vero se il percorso è nell'elenco |
| `getMacroCount()` | `size_t` | Numero di macro registrate |
| `getMacroAt(index)` | `const MacroEntry*` | Voce all'indice `index`, oppure `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | Riferimento all'elenco completo |

**Funzioni di modifica** — impostano il flag dirty ogni volta che modificano l'elenco:

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `addMacro(path, desc)` | `bool` | Aggiunge in coda; false se già presente o elenco pieno |
| `removeMacro(path)` | `bool` | Rimuove per percorso; false se non trovato |
| `updateDescription(path, desc)` | `bool` | Modifica la descrizione sul posto |
| `moveMacro(from, to)` | `bool` | Riordina per indici |
| `toggleMacro(path)` | `bool` | Aggiunge se assente, rimuove se presente; restituisce il nuovo stato della macro |
| `clearAllMacros()` | `void` | Svuota l'elenco |

**Funzioni di persistenza:**

| Funzione | Restituisce | Descrizione |
|---|---|---|
| `loadFromFile()` | `bool` | Analizza `/fs/macros.ini` all'avvio; restituisce true se il file è assente |
| `saveToFile()` | `bool` | Scrive l'INI; nessuna operazione se non dirty |
| `isDirty()` | `bool` | Vero quando l'elenco in memoria differisce dall'ultimo salvataggio |
| `markClean()` | `void` | Azzera forzatamente il flag dirty (usato dopo l'eliminazione esterna del file) |

#### Limite di capacità

L'elenco è limitato a `ESP3D_MAX_MACROS` voci. I tentativi di aggiungere oltre questo limite restituiscono `false` e registrano un errore. Lo stesso limite viene applicato durante l'analisi in `loadFromFile()`.

---

### Namespace `macrosScreen`

Implementa la schermata Macros usando `ListMenuScreen` come base — barra del titolo + elenco di voci scorrevole + riga di pulsanti virtuali.

Vedi [screen_base_infrastructure.md](screen_base_infrastructure.md) per la gerarchia generale delle classi della schermata e [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) per la panoramica completa del modulo UI.

#### Layout della schermata

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### Modalità di azione

Il controllo dell'interruttore (interruttore rotativo hardware o zona tattile nel footer sulle schede solo touch) fa scorrere la schermata attraverso quattro modalità di azione. La modalità corrente è mostrata nel footer.

| Stato | Icona | Modalità | Comportamento alla pressione dell'elemento |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **Esecuzione** | Conferma, poi chiama `esp3dGcodeHandler.runMacroFile()` |
| 1 | `LV_SYMBOL_EDIT` | **Modifica descrizione** | Apre l'editor di testo `inputScreen` |
| 2 | `LV_SYMBOL_LOOP` | **Riordina** | La prima pressione seleziona l'elemento; l'encoder lo sposta su/giù; la seconda pressione conferma |
| 3 | `LV_SYMBOL_TRASH` | **Rimuovi** | Conferma, poi chiama `macroManager::removeMacro()` |

> **Nota:** Il pulsante **CLR** (Button 1) è visibile solo nella modalità **Rimuovi**. Avvia una finestra di conferma "cancella tutte le macro".

#### Pulsanti virtuali

| Pulsante | Etichetta | Azione |
|---|---|---|
| 0 | OK / Select | Attiva l'elemento evidenziato nella modalità corrente |
| 1 | CLR | Cancella tutte le macro (visibile solo nella modalità Rimuovi) |
| 2 | BACK | Salva l'elenco modificato, poi torna alla schermata principale |

#### Tipo di voce interna della visualizzazione

La schermata racchiude ogni macro in un `MacroDisplayEntry` che trasporta i metadati di rendering:

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

Le righe `Info` ed `Error` (ad esempio il segnaposto "No macros") sono contrassegnate come non selezionabili tramite `ui_manager.tagListNodeNonSelectable()`.

---

## Flusso dei dati

### 1 — Registrazione di una macro dal browser di file

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: Menu contestuale su un file GCode
    filesScreen->>filesScreen: Costruire full_path da current_path + filename
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro (bool)
    Note over macroManager: is_dirty_ impostato su true
    filesScreen->>filesScreen: Aggiorna gli elementi visibili
```

`toggleMacro()` viene chiamato in modo identico dalle schermate dei file di tutte e tre le destinazioni del firmware CNC: vedi [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md) e [grblhal_module_files.md](grblhal_module_files.md). L'elenco viene scritto su disco la volta successiva in cui viene attivato `saveToFile()`: quando si esce dalla schermata Macros o dopo una modifica strutturale all'interno di quella schermata.

---

### 2 — Esecuzione di una macro

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: Premi OK (modalità = Run)
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: Sì
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt Successo
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: La successiva chiamata create() reindirizza a statusScreen
    else Fallimento
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

Il meccanismo di redirect (`setRedirectTarget`) viene utilizzato perché le transizioni tra schermate devono sempre avvenire da una callback di timer, mai dall'interno di un gestore di eventi. Quando `messageBoxScreen` chiama `macrosScreen::create()` dopo che l'utente la chiude, quella funzione rileva il redirect e pianifica un timer one-shot per creare `statusScreen` al suo posto. Vedi [modal_dialog_screens.md](modal_dialog_screens.md) per la descrizione completa del pattern modale.

---

### 3 — Ciclo di vita della persistenza

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: verifica esistenza /fs/macros.ini
    LittleFS-->>macroManager: esiste
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: terzine sezione / chiave / valore
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite sezioni
    Note over macroManager: is_dirty_ = false
```

---

### 4 — Flusso di riordino

```mermaid
stateDiagram-v2
    [*] --> Idle : Schermata creata
    Idle --> Selecting : Switch → Modalità riordino
    Selecting --> Moving : Premi OK sull'elemento di destinazione\n(reorder_mode_active = true)
    Moving --> Moving : Ruota l'encoder\nmoveMacro(cur, cur±1)
    Moving --> Selecting : Premi di nuovo OK\n(conferma della posizione finale)
    Moving --> Idle : Lo Switch cambia modalità\n(uscita automatica + salvataggio se modificato)
    Selecting --> Idle : Lo Switch cambia modalità
    Idle --> [*] : BACK premuto (salvataggio se modificato)
```

In modalità di riordino, la callback di intercettazione dell'encoder (`encoderInterceptCallback`) ha la priorità sulla navigazione dell'elenco. L'icona dell'elemento selezionato passa dal simbolo del robot a `LV_SYMBOL_LOOP` per fornire all'operatore un riscontro visivo che un elemento viene spostato.

---

## Formato del file INI

Il file di persistenza è memorizzato in `/fs/macros.ini` sulla partizione LittleFS (montata in `/fs`).

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

Le sezioni si chiamano `macro_<index>`. La chiave `desc` può essere vuota. Il parsing è gestito da `ESP3DConfigFile` (vedi [config_file.md](config_file.md)) tramite la callback statica `processMacroEntry`, che accumula i campi `path` e `desc` per ogni sezione e aggiunge una `MacroEntry` al vettore in memoria ogni volta che incontra un nuovo confine di sezione.

---

## Considerazioni sulla sicurezza della memoria

Eseguire il modulo su un heap limitato dell'ESP32 richiede una programmazione difensiva esplicita in tutte le sue parti.

| Rischio | Mitigazione |
|---|---|
| `std::vector::emplace_back` solleva `std::bad_alloc` | Tutte le chiamate a `emplace_back` sono racchiuse in `try/catch`; le liste parziali vengono mantenute invece di provocare un crash |
| Errore di allocazione di `new ListMenuScreen` | Allocazione con `std::nothrow`; un controllo di validità protegge ogni uso successivo |
| La lista cresce senza limite | Limite rigido a `ESP3D_MAX_MACROS`; applicato sia in `addMacro()` sia in `loadFromFile()` |
| Eliminazione di oggetti LVGL dentro la callback di evento | La schermata segue il pattern di distruzione basato su timer — gli oggetti vengono eliminati solo tramite `cleanup_timer_cb` / `transition_timer_cb`, mai direttamente dentro gli handler degli eventi |
| `std::string` in `saveToFile()` | Gli header delle sezioni usano `snprintf` in un buffer `char[32]` fisso; le righe path/desc sono `std::string`, ma il ciclo di scrittura si interrompe immediatamente in caso di errore di `fwrite` |

Vedi [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per indicazioni generali sulla gestione dell'heap, applicabili anche a questo modulo.

---

## Punti di integrazione

> a14: `macros_screen` si registra con `ui_manager.registerScreen(macros, screen, prepareForDestruction)`, quindi una overlay globale (avviso critico) può smontarla; vedi [ui_core.md](ui_core.md).

| Modulo | Come si collega |
|---|---|
| **filesScreen** (FluidNC / grbl / grblHAL) | Chiama `macroManager::toggleMacro()` dal menu contestuale del file per aggiungere o rimuovere i segnalibri delle macro; vedi [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md), [grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / infrastruttura delle schermate** | `macrosScreen` è composto sopra `ListMenuScreen`; vedi [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | Avviata da `macrosScreen` quando si modifica una descrizione in modalità Modifica; vedi [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | Usata per le finestre di conferma di esecuzione / rimozione / cancellazione totale e per la segnalazione degli errori; vedi [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | `macrosScreen` reindirizza qui dopo un avvio riuscito della macro; vedi [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | Gestisce il parsing INI in `loadFromFile()` tramite la callback `processMacroEntry`; vedi [config_file.md](config_file.md) |
| **globalFs** | `fopen` / `fwrite` / `close` diretti per `saveToFile()`; `exists()` / `remove()` per il percorso della cancellazione totale; vedi [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | Handler specifico del target che instrada il file della macro verso il firmware CNC; vedi [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | Tutte le stringhe visibili all'utente (etichette delle modalità, conferme, errori) vengono recuperate tramite `esp3dTranslationService.translate()`; vedi [translations.md](translations.md) |

## Note sul threading di LVGL

Il sistema di macro viene eseguito interamente sul **Core 1** all'interno del task LVGL. Tutte le chiamate alle funzioni di `macroManager` provengono dagli handler degli eventi dell'interfaccia web e sono quindi single-threaded; non è necessario alcun mutex per il vettore `macro_list_`.

`loadFromFile()` viene chiamato una sola volta durante l'avvio del sistema, prima che il task LVGL prenda il controllo, quindi in quel momento è sicuro.

`saveToFile()` viene sempre attivato all'interno delle callback di LVGL (rilascio del pulsante, cambio di modalità), sempre sul Core 1.

Vedi [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) per il modello di threading LVGL più generale e la separazione tra Core 0 e Core 1.


## Documenti di design (repository)

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
