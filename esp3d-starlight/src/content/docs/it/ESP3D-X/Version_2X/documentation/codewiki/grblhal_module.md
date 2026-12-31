---
title: "Modulo grblHAL"
---

# Modulo grblHAL

## Panoramica

`grblhal_module` è il livello di integrazione dedicato dell'interfaccia per il **firmware CNC grblHAL**. Si trova in `main/display/cnc/grblhal/` e fornisce tutta la logica delle schermate, i componenti e la gestione del protocollo specifici di grblHAL, a differenza dell'infrastruttura CNC condivisa in `cnc_shared` o delle schermate indipendenti dal firmware in `common_screens`.

grblHAL è un avanzato controllore di movimento CNC in tempo reale con funzionalità che richiedono una gestione specializzata dell'interfaccia:
- Un **protocollo manuale di cambio utensile** basato su byte realtime specifici di grblHAL (`0xA3`) e stati del firmware (`TOOL`)
- Un **elenco piatto dei file della scheda SD** tramite `$F` (ricorsivo, percorsi completi, senza marcatori di directory)
- Una **modalità di connessione PASSIVA** (stato `R`) in cui la sessione remota ha accesso in sola lettura perché un altro client detiene il token di controllo
- **Nomenclatura estesa degli assi** configurabile tramite `$376` (schema di rinomina UVW)
- **Rilevamento della sonda disconnessa** tramite `|Pn:O` nei report di stato

Questo modulo replica la struttura di `grbl_module` e `fluidnc_module`, ciascuno che implementa varianti di schermata specifiche del firmware sopra l'infrastruttura condivisa `cnc_shared` e il framework UI comune.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph grblhal_module["Modulo grblHAL (main/display/cnc/grblhal/)"]
        Router["Router delle schermate\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["Componente stato della connessione\ncomponents/connection_status.h"]
        ChangeTool["Schermata cambio utensile\nscreens/change_tool_screen.cpp"]
        Files["Schermata file\nscreens/files_screen.cpp"]
        Probe["Schermata sonda\nscreens/probe_screen.cpp"]
    end

    subgraph shared["CNC condiviso (cnc_shared)"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["information_screen"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["Schermate comuni"]
        InputScr["input_screen"]
        MsgBox["message_box_screen"]
        SplashScr["splash_screen"]
    end

    subgraph platform["Piattaforma principale"]
        Values["ESP3DValues\n(event bus)"]
        GCodeHandler["esp3d_gcode_handler_service\n(grblHAL target)"]
        UIManager["UIManager"]
    end

    Router -->|inoltra a| ChangeTool
    Router -->|inoltra a| Files
    Router -->|invia a| Probe
    Router -->|invia a| MainScr
    Router -->|invia a| JogScr
    Router -->|invia a| StatusScr
    Router -->|invia a| MacrosScr
    Router -->|invia a| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|sottoscrive| Values
    Files -->|sottoscrive| Values
    Probe -->|sottoscrive| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|legge| Values
    UIManager -->|chiama| Router
```

## Componenti del modulo

Il modulo è organizzato in cinque sottocomponenti distinti:

| Sottomodulo | File | Responsabilità |
|---|---|---|
| [Router delle schermate](#router-delle-schermate) | `screens/esp3d_screen_type.cpp` | Dispatcher centrale `createScreen()` per tutti i tipi di schermata |
| [Stato della connessione](#componente-stato-della-connessione) | `components/connection_status.h` | Indicatore di connessione cliccabile con supporto dello stato PASSIVE di grblHAL |
| [Schermata cambio utensile](#schermata-cambio-utensile) | `screens/change_tool_screen.cpp` | Cambio utensile M6 / M61Q con macchina a stati completa del protocollo grblHAL |
| [Schermata file](#schermata-file) | `screens/files_screen.cpp` | Browser della scheda SD che usa l'elenco piatto `$F` di grblHAL |
| [Schermata sonda](#schermata-sonda) | `screens/probe_screen.cpp` | Sequenza di sonda G38.2 a più passaggi con applicazione dell'offset |

---

## Flusso di navigazione delle schermate

```mermaid
flowchart LR
    Main["schermata_principale"] --> Jog["schermata_jog"]
    Main --> Status["schermata_di_stato"]
    Main --> Settings["schermata_impostazioni"]
    Main --> Files["schermata_file ★"]
    Main --> Macros["schermata_macro"]

    Settings --> SettingsList["schermata_elenco_impostazioni"]
    Settings --> Info["schermata_informazioni"]

    Status --> ChangeTool["schermata_cambio_utensile ★"]
    Jog --> ChangeTool

    ChangeTool -->|prompt della sonda| Probe["schermata_sonda ★"]
    Probe -->|risultato restituito| ChangeTool

    Files -->|esegui file| Status
    Files -->|conferma/elimina| MsgBox["message_box_screen"]
    MsgBox -->|indietro| Files

    ChangeTool -->|input numerico| Input["input_screen"]
    Input -->|indietro| ChangeTool

    Probe -->|input numerico| Input
    Input -->|indietro| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = schermate specifiche di grblHAL. Tutte le altre schermate sono condivise tramite `cnc_shared` o `common_screens`.

---

## Router delle schermate

**File:** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**Documentazione dettagliata:** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

L'unica funzione `createScreen(ESP3DScreenType)` del modulo è il **punto di ingresso unico** per tutte le transizioni di schermata all'interno del target firmware grblHAL. È chiamata da tutte le callback di transizione basate su timer a livello di sistema.

**Comportamenti principali:**
- Reindirizza a `mainScreen::create()`, `filesScreen::create()`, `probeScreen::create()`, `changeToolScreen::create()` e a tutte le schermate condivise
- Compila condizionalmente le schermate specifiche del transport (`scan_bt`, `wifi_scan`, `server_scan`, `output_selection`) in base ai flag di build
- Ricorre a `mainScreen::create()` in caso di tipi di schermata sconosciuti
- Gestisce la schermata `connection_status` con una destinazione di ritorno preconfigurata `ESP3DScreenType::settings`

---

## Componente stato della connessione

**File:** `main/display/cnc/grblhal/components/connection_status.h`  
**Documentazione dettagliata:** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

`ConnectionStatusComponent` è un widget sovrapposto cliccabile mostrato su tutte le schermate CNC di grblHAL. Renderizza un'icona di connessione che riflette lo stato attuale del transport e del server e, al clic, naviga verso `connection_status_screen`.

**Stati di connessione specifici di grblHAL:**

| Carattere di stato | Significato |
|---|---|
| `?` | Disconnessa / non connessa |
| `A` | Autenticazione non riuscita |
| `T` | Connessione in corso (handshake del transport o del server in corso) |
| `C` | Connessa — controllo completo |
| `R` | Connessa — **sola lettura** (grblHAL PASSIVE: token detenuto da un altro client) |
| `.` | Radio spenta |

Lo stato `R` (PASSIVE) è esclusivo di grblHAL: segnala che un altro client detiene attualmente il token di controllo, rendendo la pulsantiera in sola lettura. Questo stato è assente nelle varianti grbl e fluidnc.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : iniziale
    Disconnected --> Connecting : avvio del trasporto
    Connecting --> Connected : conferma del server
    Connecting --> AuthFailed : credenziali non valide
    Connected --> ReadOnly : grblHAL PASSIVE\n(token detenuto da un altro client)
    ReadOnly --> Connected : token rilasciato
    Connected --> Disconnected : collegamento perso
    AuthFailed --> Disconnected : riprova
```

---

## Schermata cambio utensile

**File:** `main/display/cnc/grblhal/screens/change_tool_screen.cpp`  
**Documentazione dettagliata:** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

La schermata di cambio utensile implementa il **protocollo di cambio utensile manuale** di grblHAL (`T<n> M6`) e il comando istantaneo **set-current-tool** (`M61Q<n>`). Espone un pannello a due elementi (commutatore di modalità + selettore dell'utensile di destinazione) e una barra virtuale a 3 pulsanti che si adatta dinamicamente all'attuale stato del protocollo.

### Modalità di cambio utensile

| Modalità | Comando | Descrizione |
|---|---|---|
| **SET** (predefinito) | `M61Q<n>` | Imposta il numero dell'utensile corrente senza movimento (istantaneo) |
| **CHANGE** | `$341` quindi `T<n> M6` | Cambio utensile manuale completo di grblHAL: lettura della modalità `$341`, la macchina si sposta nella posizione di cambio, lo stato Tool viene confermato automaticamente dall'handler, l'utente installa l'utensile (+ `$TPW` nelle modalità 1-2 di `$341`), poi riprende |

### Macchina a stati del protocollo di cambio utensile di grblHAL

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 inviato\n(modalità CHANGE)
    IDLE --> SUCCESS : M61Q&#60;n&#62; inviato\n(modalità SET)
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / sconosciuto\nT&#60;n&#62; M6 inviato
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignorato)
    MOVING_TO_CHANGE --> WAITING_USER : il firmware entra nello stato "TOOL"\n(la callback conferma 0xA3)
    WAITING_USER --> PROBING : l'utente richiede $TPW\n(sonda impostazione tool, $341 1/2)
    WAITING_USER --> COMPLETING : l'utente invia ~ (avvio del ciclo)
    PROBING --> WAITING_USER : sonda $TPW completata\n(ritorno nello stato TOOL)
    COMPLETING --> SUCCESS : il firmware torna a IDLE

    MOVING_TO_CHANGE --> FAILED : timeout / ALLARME
    MOVING_TO_CHANGE --> CANCELLED : l'utente annulla
    PROBING --> FAILED : ALLARME / timeout
    COMPLETING --> FAILED : timeout / ALLARME
    SUCCESS --> IDLE : nuovo ciclo
    FAILED --> IDLE : reset
    CANCELLED --> IDLE : reset
```

### Layout dei pulsanti virtuali per stato

| Stato | Pulsante 0 (sinistra) | Pulsante 1 (centrale) | Pulsante 2 (destra) |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK (navigazione encoder) | START (se valido) | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW (sonda, `$341` 1/2 o sconosciuto) | FINISH (~) | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

Annullamento / timeout / allarme: soft reset (non dopo un allarme), allarme segnalato senza `M61Q`, poi, quando si torna in Idle, `$G` viene riletto e `M61Q<previous>` viene inviato solo se il numero dell'utensile è cambiato. Vedi [grblhal_module_change_tool](grblhal_module_change_tool.md).

Dopo un `M61Q` riuscito, appare una **richiesta della sonda** che chiede all'utente se aprire la schermata della sonda (`G38.2` tocco Z sul pezzo con la macchina in Idle — non `$TPW`, che è valido solo durante lo stato Tool) o saltarla. La navigazione verso la schermata della sonda imposta `probeScreen::setReturnScreen(change_tool)` e il risultato viene consumato al rientro tramite `handleProbeScreenReturn()`.

---

## Schermata file

**File:** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**Documentazione dettagliata:** [grblhal_module_files.md](grblhal_module_files.md)

La schermata file fornisce un browser della scheda SD adattato al protocollo di elenco piatto dei file di grblHAL. A differenza dell'interrogazione per directory (usata da altri firmware), grblHAL restituisce **tutti i file ricorsivamente in un'unica risposta a `$F`** con i percorsi assoluti completi.

### Protocollo della scheda SD di grblHAL

| Comando | Scopo |
|---|---|
| `$F` | Elenca ricorsivamente tutti i file CNC (piatto, nessuna voce `[DIR:]`) |
| `$F=<path>` | Avviare / eseguire un file |
| `$FD=<path>` | Elimina un file |

In grblHAL **non esiste un comando di rinomina**. L'interruttore hardware a 4 posizioni è mappato così: Run / Macro / Delete / Run (la posizione 3 ripete Run invece di Rename).

### Architettura dell'elenco dei file

```mermaid
flowchart TD
    A["$F command inviato"] --> B["grblHAL trasmette elenco piatto\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["callback onFileEntryUpdate()\nper ogni riga ricevuta"]
    C --> D["process_listing_line()\nellenco master all_files_ popolato"]
    D --> E{"is_end_marker?\n[FILE_LIST_END]"}
    E -->|No| C
    E -->|Sì| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\nrenderizza ListMenuScreen"]

    H["L'utente naviga nella directory"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["Watchdog timer (intervallo di 1s)"] -->|"Stallo 10s"| K["Timeout: mostra errore"]
```

**Scelte di progettazione principali:**
- L'elenco master piatto `all_files_` viene creato una volta per ogni scansione e persiste tra le transizioni di schermata (sopravvive alle finestre di dialogo message box)
- La navigazione delle directory è **puramente locale** — non è necessaria una nuova scansione per ogni directory
- Il valore sentinella `[FILE_LIST_END]` viene sintetizzato dal gestore gcode di grblHAL sulla risposta `ok` finale
- Protezione della memoria: la raccolta si interrompe se l'heap libero scende sotto i 30 KB

### Modalità di azione dei file (controllo dell'interruttore)

| Posizione dell'interruttore | Azione | Icona |
|---|---|---|
| 0 | Esegue il file (`$F=<path>`) | Drive |
| 1 | Alterna il tag della macro (lato pulsantiera) | Robot |
| 2 | Elimina il file (`$FD=<path>`) | Trash |
| 3 | Esegue di nuovo il file (nessuna rinomina in grblHAL) | Drive |

---

## Schermata sonda

**File:** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**Documentazione dettagliata:** [grblhal_module_probe.md](grblhal_module_probe.md)

La schermata sonda esegue una **sequenza di sondaggio CNC in 4 passaggi** usando i comandi G-code standard supportati da grblHAL. Supporta fino a 6 assi (X/Y/Z/A/B/C) con la denominazione degli assi configurabile tramite il parametro `$376` di grblHAL (rinominazione UVW).

### Macchina a stati della sequenza di sondaggio

```mermaid
stateDiagram-v2
    [*] --> IDLE : si apre la schermata
    IDLE --> PRE_CHECK : l'utente preme START
    PRE_CHECK --> SEEK : il firmware conferma IDLE\n(? risposta alla query)
    SEEK --> RETRACT : [PRB:...:1] contatto rilevato
    SEEK --> FAILED : [PRB:...:0] nessun contatto / timeout
    RETRACT --> FEED : il firmware ritorna in IDLE
    FEED --> APPLY_OFFSET : [PRB:...:1] contatto preciso
    FEED --> FAILED : [PRB:...:0] nessun contatto / timeout
    APPLY_OFFSET --> SUCCESS : il firmware ritorna in IDLE

    SEEK --> CANCELLED : l'utente preme STOP
    RETRACT --> CANCELLED : l'utente preme STOP
    FEED --> CANCELLED : l'utente preme STOP
    APPLY_OFFSET --> CANCELLED : l'utente preme STOP

    PRE_CHECK --> FAILED : ALLARME / stato di errore
    SEEK --> FAILED : ALLARME
    RETRACT --> FAILED : ALLARME
    FEED --> FAILED : ALLARME
    APPLY_OFFSET --> FAILED : ALLARME

    SUCCESS --> IDLE : nuova sonda
    FAILED --> IDLE : riprova
    CANCELLED --> IDLE : riprova
```

### Comandi G-code per passaggio

| Passaggio | G-code inviato | Descrizione |
|---|---|---|
| PRE_CHECK | `?` (byte realtime) | Interroga lo stato della macchina — deve essere IDLE per procedere |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | Sondaggio veloce di primo passaggio |
| RETRACT | `G91 G1 <axis><retract> F200` | Ritirata dal punto di contatto |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | Sondaggio lento e preciso di secondo passaggio |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Imposta l'origine del sistema di coordinate di lavoro |

### Parametri della sonda (per asse)

Ogni asse mantiene i propri parametri della sonda configurabili, modificabili tramite il PanelComponent:

| Parametro | Etichetta | Predefinito (Z) | Descrizione |
|---|---|---|---|
| Offset | `O:` | 10.0 mm | Lunghezza utensile / offset sulla superficie applicato dopo il contatto |
| Corsa massima | `T:` | −50.0 mm | Corsa massima della sonda (valore negativo = verso il basso per Z) |
| Ritirata | `R:` | 3.0 mm | Distanza di ritirata prima del secondo passaggio |
| Velocità di avanzamento | `F:` | 200 mm/min | Velocità del sondaggio di primo passaggio (secondo passaggio = F/2) |

### Comportamento multi-asse e con interruttore

```mermaid
graph LR
    Switch["Interruttore hardware\n(4 posizioni)"] -->|pos 0| X["Asse X"]
    Switch -->|pos 1| Y["Asse Y"]
    Switch -->|pos 2| Z["Asse Z"]
    Switch -->|"pos 3 (≤3 assi)"| Lock["Blocco utente (toggle)"]
    Switch -->|"pos 3 (≥4 assi)"| ExtAxis["Asse esteso\nA / B / C"]
    ExtAxis -->|tap su btnAxe| NextAxis["Cicli A → B → C → A"]
```

La schermata della sonda è chiamabile anche dalla [Schermata cambio utensile](#schermata-cambio-utensile) come parte del flusso di sonda post-cambio `M61Q`. I risultati vengono restituiti tramite `probeScreen::getResult()` / `setReturnScreen()`.

---

## Dipendenze principali

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(schermata principale, jog, stato, macro,\nschermate di impostazioni)"]
    grblhal_module --> common_screens["common_screens\n(input_screen, message_box,\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager, ThemeStyles,\nResources)"]
    grblhal_module --> values["ESP3DValues\n(event bus osservabile)"]
    grblhal_module --> gcode_target["Integrazione firmware CNC\n(cnc_grblhal target:\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent,\nGenericScreen, ListMenuScreen,\nVirtualButtonsComponent)"]
```

| Dipendenza | Scopo |
|---|---|
| `cnc_shared` | Schermate CNC condivise (principale, jog, stato, macro, impostazioni) |
| `common_screens` | Finestre di dialogo modali (input, casella di messaggio), schermate di scansione della rete |
| `ui_core` | UIManager, token del tema, caricamento delle risorse |
| `ui_components` | PanelComponent, GenericScreen, ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | Gestore gcode di grblHAL, PositionData, FirmwareMessage |
| `ESP3DValues` | Stato di sistema osservabile: firmware_status, parser_state, positions, probe_status, pin_states |
| `translations` | Stringhe localizzate per tutti i testi dell'interfaccia |

---

## Confronto con i moduli grbl e FluidNC

| Funzionalità | grblHAL | grbl | FluidNC |
|---|---|---|---|
| Protocollo di cambio utensile | `$341` + `T<n> M6` + ack `0xA3` automatico + `$TPW` | — | `M6T<n>` (comando singolo) |
| Imposta utensile corrente | `M61Q<n>` | — | — |
| Elenco dei file | `$F` flat (tutti i file, percorsi completi) | `$F` per directory | Per directory tramite voci del firmware |
| Eliminazione file | `$FD=<path>` | `$FD=<path>` | Comando del firmware |
| Rinomina file | ❌ Non supportato | ❌ Non supportato | ✅ Supportato |
| Marcatore di fine SD | `[FILE_LIST_END]` (sintetizzato) | Guidato dal firmware | Guidato dal firmware |
| Modalità PASSIVE / sola lettura | ✅ stato `R` | ❌ | ❌ |
| Rilevamento sonda disconnessa | ✅ flag `\|Pn:O` | ❌ | ❌ |
| Rinomina assi UVW (`$376`) | ✅ | ❌ | ❌ |

---

## Documentazione dei sotto-moduli

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — Dispatcher centralizzato per la creazione delle schermate
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — Componente di stato della connessione con modalità PASSIVE
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — Protocollo di cambio utensile M6/M61Q e macchina a stati
- [grblhal_module_files.md](grblhal_module_files.md) — Browser dei file della scheda SD con elenco `$F` flat
- [grblhal_module_probe.md](grblhal_module_probe.md) — Sequenza di sonda G38.2 a più passaggi


## Documenti di progettazione (repository)

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
