---
title: "Modulo FluidNC — Schermata sonda"
---

# Modulo FluidNC — Schermata sonda

## Introduzione

La **schermata sonda** è una schermata dell'interfaccia specifica di FluidNC che fornisce un'interfaccia interattiva di sondaggio CNC sulla pulsantiera. Orchestrare cicli completi di sondaggio G38.2 — ricerca rapida, rientro, avanzamento preciso e applicazione dello zero del pezzo — guidati da una macchina a stati deterministica che reagisce allo stato del firmware in tempo reale e ai messaggi `[PRB:...]` di FluidNC.

La schermata è implementata in `main/display/cnc/fluidnc/screens/probe_screen.cpp` nel namespace `probeScreen` ed espone una piccola API pubblica per la comunicazione tra schermate.

Esistono schermate sonda parallele per i target **grbl** e **grblHAL** (stessa struttura, stessi comandi GCode). Questo documento descrive solo la variante FluidNC. Per l'infrastruttura condivisa delle schermate CNC vedi [fluidnc_module.md](fluidnc_module.md) e [UI_Framework_Screens.md](UI_Framework_and_Screens.md).

---

## Architettura del modulo

```mermaid
graph TD
    subgraph "probeScreen namespace"
        CREATE["probeScreen::create()"]
        STATE["Probe State Machine\n(ProbeState enum)"]
        SEQ["Probe Sequence\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["Public API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "Livello UI LVGL"
        GS["GenericScreen\n(screen container + rotation)"]
        VB["VirtualButtonsComponent\n(OK / Play-Stop / Back)"]
        PC["PanelComponent\n(4 probe param items)"]
        FSC["FirmwareStatusComponent\n(overlay, deferred)"]
        CSC["ConnectionStatusComponent\n(overlay, deferred)"]
        AXIS["Axis Button\nbtnAxe + axe_label"]
        POS["Position Display\n(WPos big + MPos small)"]
        PARAMS["Probe Parameter Buttons 2x2\nOffset / MaxTravel / Retract / FeedRate"]
        SBAR["Probe Status Bar\n(label + spinner + icon)"]
        PINS["Pin State Indicators\n(7 squares: X Y Z A B C P)"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["? (realtime)"]
        G2["G91 G38.2 spostamento asse F avanzamento"]
        G3["G91 G1 rientro asse F avanzamento"]
        G4["G91 G38.2 spostamento asse F feed_half"]
        G5["G10 L20 P0 axis offset\n+ restore work unit / distance mode"]
        G6["! Feed Hold (realtime)\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## Relazioni tra i componenti

```mermaid
graph LR
    subgraph "Modulo FluidNC"
        PROBE["probe_screen\n(questo modulo)"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC Condiviso"
        MAIN["main_screen"]
    end

    subgraph "Infrastruttura UI comune"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n(InputEditor numerico)"]
    end

    subgraph "Piattaforma principale"
        VALUES["ESP3DValues\n(sistema osservabile)"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(lock state, theme, orientation)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|usa| GS & PC & IS
    PROBE -->|sottoscrive| VALUES
    PROBE -->|invia GCode tramite| GCODE
    PROBE -->|legge lo stato di blocco da| UIMGR
    PROBE -->|traduce le etichette tramite| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|naviga verso| PROBE

    PROBE -.->|torna a| MAIN
    PROBE -.->|torna a| CT
```

---

## Strutture dati

### `ProbeAxisValues`

Contiene i quattro parametri di sonda configurabili dall'utente **per asse**. Da a14 sono **memorizzati in NVS** (impostazioni `esp3d_<axis>_probe_params`, modificabili solo da questa schermata) come `"offset;max_travel;retract;feed_rate"`. Gli assi lineari contengono una sezione per unità di lavoro (`mm;…;in;…`, selezionata da G20/G21 senza conversione, vedi [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)); gli assi rotativi (gradi) una lista semplice. `probe_axis_values_map` (indicizzato per l'indice reale dell'asse 0=X … 5=C) tiene in cache i valori dell'unità per cui sono state caricate, con un'unità caricata per asse (-1 = non caricata, 0 = mm, 1 = inch); vengono ricaricate quando cambia l'unità della sonda. Una modifica viene scritta nella sezione dell'unità attiva, l'altra sezione viene mantenuta. Una lista memorizzata non valida torna al valore predefinito dell'impostazione.

| Campo | Predefinito X/Y (mm / in) | Predefinito Z (mm / in) | Predefinito A/B/C (°) | Descrizione |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | Offset delle coordinate di lavoro applicato tramite `G10 L20` dopo il probing |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | Corsa massima della sonda; valore negativo = sonda verso l'origine macchina |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | Distanza di rientro dopo il primo contatto (sempre positiva) |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | Avanzamento di ricerca e di rientro; l'avanzamento di precisione usa la metà di questo valore |

**Unità della sonda (a14):** l'unità di un asse lineare è l'unità di lavoro G20/G21, oppure l'unità di report (`$13` / `report_inches`) quando `esp3d_jog_position_unit` ("Comandi nell'unità di posizione") è attivo, letta a ogni creazione della schermata; gli assi rotativi non sono mai in inch. I valori sono mostrati e inviati con fino a 4 cifre decimali (zeroli finali rimossi): ne viene usata una sola per l'arrotondamento (una piastra di 15,05 mm è diventata `Z15.1`, 0,59 in è diventata `Z0.6`). L'avanzamento è un intero in mm/min e ha 1 decimale in in/min.

### `ProbeResult` (pubblico)

Usato per la comunicazione tra schermate. Dichiarato in `probe_screen.h`.

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState` (interno)

Enum della macchina a stati interna che controlla quali comandi GCode vengono inviati e quali risposte del firmware sono attese.

| Stato | Descrizione |
|---|---|
| `IDLE` | Pronto, in attesa dell'azione dell'utente |
| `PRE_CHECK` | Macchina già Idle: avvio immediato (il valore viene letto direttamente, poiché ESP3DValues notifica solo le modifiche); altrimenti viene inviato `?` e la schermata attende Idle. Uno stato non-Idle stabile che non diventa mai Idle da solo (Hold, Alarm, Door, errore) rifiuta l'avvio e lo segnala; gli stati transitori (Run, Jog, Home) attendono |
| `SEEK` | Probe G38.2 veloce in corso, in attesa di `[PRB:...]` |
| `RETRACT` | Rientro `G1` in corso, in attesa di Idle |
| `FEED` | G38.2 lento e preciso in corso, in attesa di `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` in corso, in attesa di Idle |
| `SUCCESS` | Sequenza completata, offset applicato |
| `FAILED` | Un passaggio qualsiasi ha prodotto un errore, un allarme o nessun contatto |
| `CANCELLED` | L'utente ha premuto STOP: inviato feed hold e il resume successivo è armato come soft reset |

---

## Macchina a stati della sequenza di probe

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : L'utente preme PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\nsend G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM or error\nor stable Hold / Door at start
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\nwaiting

    SEEK --> RETRACT : probe_status contact 1\nsend G91 G1 F feed_rate
    SEEK --> FAILED : probe_status contact 0\nno contact detected
    SEEK --> FAILED : firmware_status ALARM o errore

    RETRACT --> FEED : firmware_status IDLE\nsend G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM o errore

    FEED --> APPLY_OFFSET : probe_status contact 1\nsend G10 L20 P0
    FEED --> FAILED : probe_status contatto 0
    FEED --> FAILED : firmware_status ALARM o errore

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\noffset applicato, modi ripristinati
    APPLY_OFFSET --> FAILED : firmware_status ALARM o errore

    SUCCESS --> IDLE : L'utente preme di nuovo PLAY
    FAILED --> IDLE : L'utente preme di nuovo PLAY
    CANCELLED --> IDLE : L'utente preme di nuovo PLAY

    SEEK --> CANCELLED : L'utente preme STOP\ninvia feed-hold
    RETRACT --> CANCELLED : L'utente preme STOP\ninvia feed-hold
    FEED --> CANCELLED : L'utente preme STOP\ninvia feed-hold
    APPLY_OFFSET --> CANCELLED : L'utente preme STOP\ninvia feed-hold
```

> **Sicurezza del timeout**: un timer LVGL one-shot viene avviato in `startProbeSequence()` e copre l'intera sequenza: SEEK = `|max_travel|` a `feed_rate`, RETRACT = `retract` a `feed_rate`, FEED = `|max_travel|` a `feed_rate / 2`. La sua durata è `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (il limite era 120 s, troppo breve con la passata a metà velocità su viaggi lunghi). Alla scadenza viene inviato il feed hold (`!`) e lo stato passa a `FAILED`.

> **STOP (a14):** al feed hold fa seguito `esp3dGcodeHandler.requestResetBeforeResume()`: riprendere riavvierebbe la movenza di sonda annullata, quindi il successivo `~` diventa una pulizia dell'host + soft reset (vedi [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)). L'hold mantiene la macchina, e il report CANCELLED / FAILED, invariate fino a quando l'utente non agisce. Premere di nuovo STOP in CANCELLED non invia nulla (nessun secondo `!`). I valori di errore vengono confrontati senza distinguere le maiuscole (`ERROR:<code>`, `ERROR:<msg>` o una riga `Error:` grezza).

---

## Comandi GCode

| Passo della sonda | GCode inviato | Note |
|---|---|---|
| `PRE_CHECK` | `?` (realtime), solo se non è già Idle | Conferma che la macchina sia Idle prima di iniziare |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Passata di sonda veloce; `max_travel` può essere negativo (ad es. Z verso il basso) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Ritrazione nella direzione opposta al segno di `max_travel`, alla velocità di avanzamento dell'utente (un `F200` fisso significava 200 in/min in G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Sonda lenta e precisa |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, poi la riga di ripristino | Imposta lo zero delle coordinate di lavoro nella posizione sondata + offset; poi ripristina l'unità di lavoro e la modalità di distanza lette da `[GC:]` all'avvio |
| STOP / Timeout | `!` (realtime Feed Hold) | Inviato su annullamento dell'utente o timeout di sicurezza |

**Parole modali (`prepareProbeModalState()`, a14):** ogni riga di sonda è in G91 e porta una parola di unità (`G20` / `G21`) quando l'unità della sonda non coincide con l'unità di lavoro (unità riportata con `esp3d_jog_position_unit`, oppure un asse rotativo in G20). Entrambe sono modali, quindi l'ultima riga di una sequenza riuscita ripristina la modalità di distanza e l'unità di lavoro lette da `[GC:]`. Non viene ripristinato nulla dopo un errore (allarme) o uno STOP (hold, poi reset alla ripresa): il reset ripristina le modalità predefinite del controller e una riga in coda verrebbe rifiutata in allarme. Con uno stato del parser sconosciuto (ancora nessun `[GC:]`) non viene ripristinato nulla.

La lettera dell'asse viene risolta da `ESP3DValuesIndex::axis_names` per rispettare correttamente la denominazione UVW di grblHAL `$376` (ad es. `U`, `V`, `W` invece di `A`, `B`, `C`). FluidNC ricorre a `XYZABC` quando il campo è assente.

---

## Layout dell'interfaccia

La schermata usa un contenitore `GenericScreen` con tre zone:

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **Pulsante asse** (`btnAxe`): mostra la lettera dell'asse attivo o un'icona di blocco. Toccandolo si scorrono gli assi in modalità touch; la modalità con interruttore hardware usa la posizione fisica.
- **Visualizzazione della posizione**: due etichette impilate — WPos (carattere grande, coordinate di lavoro) e MPos (carattere medio, coordinate della macchina) relative all'asse selezionato.
- **Pulsanti dei parametri (griglia 2×2)**: `O:` offset, `T:` corsa massima, `R:` retrazione, `F:` velocità di avanzamento. Tutti e quattro sono elementi di `PanelComponent` e sono navigabili con l'encoder.
- **Barra di stato**: un'etichetta di testo scorrevole più uno spinner (stati attivi) oppure un'icona colorata (`ok_b` verde = SUCCESS, `close_b` rosso = FAILED/CANCELLED).
- **Indicatori dei pin**: 7 piccole etichette quadrate (X Y Z A B C P) che appaiono/scompaiono in base agli stati attivi dei pin derivanti da `[PRB:...]` e dagli ingressi fine corsa; vengono mostrati solo i pin fino a `axis_count` (P=pin della sonda è sempre visibile).
- **Pulsante 1 (centrale)**: l'icona cambia dinamicamente tra `play_b` e `stop_b` per riflettere lo stato attuale della sonda.

---

## Flusso di dati della sottoscrizione dei valori

```mermaid
flowchart LR
    FW["FluidNC Firmware\n(serial / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(parses FluidNC output)"]
    VAL["ESP3DValues\n(observable store)"]

    FW -->|GCode e stato grezzi| GH
    GH -->|campi analizzati| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\nstate machine transitions"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\ncontact detection"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED if probing active"]
    VAL -->|axis_count| ACU["on_axis_count_update\nreinizializza i parametri, ridisegna l'interfaccia degli assi"]
    VAL -->|pin_states| PST["on_pins_state_update\nrilevamento delle modifiche, poi updatePinsStates"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\nlimitato a 250 ms per gruppo"]
    VAL -->|server_status| CSU["on_connection_status_update\nblocco o sblocco del sistema"]
```

### Ottimizzazioni delle prestazioni

| Livello | Meccanismo | Dettaglio |
|---|---|---|
| **Livello 2** — Stati dei pin | Rilevamento delle modifiche alla stringa | `last_known_pin_states[]` confrontato tramite `strcmp`; tutte le 7 chiamate LVGL di nascondi/mostra vengono saltate quando la stringa non cambia (le callback vengono eseguite a 10 Hz) |
| **Livello 3** — Visualizzazione della posizione | Limitazione tramite timestamp per gruppo | `last_wpos_display_update_ms` / `last_mpos_display_update_ms` separati; intervallo minimo di 250 ms per gruppo, così le callback di WPos e MPos sono limitate in modo indipendente |
| **Livello 3** — Invio della posizione | `position_flush_timer` | Viene eseguita ogni 300 ms per applicare eventuali aggiornamenti limitati in sospeso, garantendo che nessun aggiornamento vada perso definitivamente |
| **Overlay differiti** | `lv_timer_create` all'avvio | `FirmwareStatusComponent` e `ConnectionStatusComponent` vengono creati dopo `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` per evitare di bloccare il primo disegno della schermata |

---

## Supporto multiasse

La schermata supporta da 3 a 6 assi fisici tramite `axis_count` (guidato da `ESP3DValuesIndex::axis_count`):

```mermaid
flowchart TD
    AC["valore di axis_count"] --> A3["3 assi\nSlot 0=X  1=Y  2=Z\nSlot 3 = posizione LOCK"]
    AC --> A4["4 assi\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 o 6 assi (esteso)\nSlot 0=X  1=Y  2=Z\nLo slot 3 cicla A, B, C\ntramite extended_axis_index"]
```

**Modalità touch** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): toccando l'etichetta dell'asse si scorrono **tutti** gli assi reali in un ciclo (X→Y→Z→A→…→X). La posizione di blocco non fa parte del ciclo touch: il blocco è gestito dalla schermata principale.

**Modalità interruttore hardware** (`ESP3D_HARDWARE_SWITCH_FEATURE`): l'interruttore fisico a 4 posizioni gestisce la selezione dell'asse. Il pulsante dell'etichetta dell'asse è cliccabile solo quando `axis_count > 4` e l'interruttore si trova nello slot 3, per scorrere l'asse esteso (A/B/C).

I valori dei parametri della sonda (offset, max_travel, retract, feed_rate) sono memorizzati per indice dell'asse reale. `initializeProbeAxisValues()` inserisce solo le voci **mancanti**: le modifiche esistenti dell'utente non vengono mai sovrascritte.

---

## Ciclo di vita e pulizia della schermata

```mermaid
sequenceDiagram
    participant Caller as Caller (ad es. main_screen)
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: nuovo GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: Sottoscrizione a ESP3DValues (14 indici)
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: La schermata è attiva, l'utente interagisce

    PS->>PS: L'utente preme Indietro (onButton2Release)
    PS->>LVGL: cleanup_timer attiva prepareForDestruction
    PS->>PS: Interrompere la sequenza di probe se attiva (inviare feed-hold)
    PS->>PS: Annullare probe_timeout_timer
    PS->>PS: Annullare position_flush_timer
    PS->>PS: annulla la sottoscrizione a tutti i 14 indici di ESP3DValues
    PS->>LVGL: transition_timer chiama createScreen(next_target)
    LVGL->>PS: LV_EVENT_DELETE genera onScreenDestroy
    PS->>PM: unregisterScreen(probe)
    PS->>PS: elimina l'istanza di GenericScreen
```

La distruzione segue lo schema standard della macro `ESP3D_TRANSITION_*` condiviso tra tutte le schermate. `prepareForDestruction()` è protetta dall'esecuzione doppia dai flag `cleanup_executed_` e `is_prepared_for_destruction_`. Se la sequenza di probe è attiva quando viene innescata la distruzione, viene inviato un feed-hold realtime (`!`) prima della disiscrizione.

---

## API pubblica

Dichiarata in `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Funzione | Firma | Descrizione |
|---|---|---|
| `create` | `void create()` | Crea e carica la schermata di probe. Genera `std::runtime_error` in caso di errore critico di allocazione (screen, PanelComponent). |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Sovrascrive il target di ritorno predefinito (schermata principale). Deve essere chiamata **prima** di `create()` se un chiamante personalizzato deve ricevere il risultato. Viene ripristinata al valore predefinito dopo ogni transizione. |
| `clearResult` | `void clearResult()` | Ripristina `last_result` a `ProbeResult::NONE`. Dovrebbe essere chiamata prima di navigare alla schermata di probe. |
| `getResult` | `ProbeResult getResult()` | Restituisce il risultato dell'ultima sequenza di probe completata. |

### Flusso tipico del chiamante (ad es. `change_tool_screen`)

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: L'utente esegue la sequenza di probe fino al termine

    PS->>CT: Naviga indietro a change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult SUCCESS o FAILED o CANCELLED
```

---

## Dipendenze

| Dipendenza | Ruolo | Riferimento |
|---|---|---|
| `GenericScreen` | Contenitore schermata host, rotazione, `VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | Elenco navigabile con l'encoder dei 4 elementi dei parametri della sonda | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | Overlay che mostra lo stato della macchina FluidNC | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | Overlay che mostra lo stato della connessione del trasporto | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | `InputEditor` numerico per la modifica dei parametri della sonda | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | Sistema osservabile — le sottoscrizioni guidano tutti gli aggiornamenti dell'interfaccia | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | Invia i comandi G38.2 / G1 / G10 e i comandi realtime `?` / `!` | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | Stato di blocco (utente + sistema), token del tema, angolo di orientamento | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | Tutte le stringhe visibili all'utente (etichette dei passaggi, messaggi di errore) | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | Clock monotono ad alta risoluzione per i timestamp del throttle di posizione | Integrato in ESP-IDF |

---

## Note chiave sull'implementazione

- **Nessun `std::string` nella formattazione dei percorsi critici**: i valori visualizzati dei parametri della sonda vengono formattati in un `char buffer[32]` di dimensione fissa con `snprintf`, evitando l'allocazione sull'heap nei percorsi ad alta frequenza.
- **`std::map` per i valori della sonda**: accettabile perché la mappa viene accessibile solo durante l'interazione dell'utente (selezione dell'asse, modifiche ai parametri, avvio della sequenza), mai all'interno di una callback di sottoscrizione ad alta frequenza.
- **Nessun lancio di eccezioni dalle callback del timer LVGL**: la creazione ritardata dell'overlay usa `new (std::nothrow)` e registra gli errori invece di lanciarli; un'eccezione non gestita all'interno di una callback del timer LVGL invocherebbe `std::terminate` e riavvierebbe la scheda.
- **Risoluzione della lettera dell'asse al momento della chiamata**: `getAxisLetter()` legge `ESP3DValuesIndex::axis_names` a ogni chiamata (senza cache) per riflettere correttamente la denominazione UVW di grblHAL `$376` per tutta la sessione, senza richiedere un nuovo rendering alle modifiche delle impostazioni.
- **Persistenza del focus attraverso il viaggio di andata e ritorno in InputEditor**: `saved_focus_item_id` memorizza l'elemento in fase di modifica prima della navigazione verso `input_screen`. Alla ricreazione della schermata (ritorno da InputEditor), `panel_component->setFocusedItem(saved_focus_item_id)` ripristina immediatamente l'evidenziazione visiva.
- **Macchina a stati con callback doppia**: `firmware_status` guida le transizioni di fase (rilevando Idle tra i passaggi), mentre `probe_status` conferma o nega il contatto fisico all'interno delle fasi SEEK e FEED. Sono necessarie entrambe le callback; nessuna delle due da sola è sufficiente a far avanzare correttamente la sequenza.
- **Posizioni al cambio di asse (a14)**: ESP3DValues notifica solo in caso di modifica, quindi una macchina ferma non le aggiorna mai; la schermata legge i valori correnti del nuovo asse invece di mantenere l'asse precedente o `0000.000`.
- **Badge dei pulsanti di posizione (a14)**: l'unità delle posizioni riportate (`mm` / `in`, `position_unit.h`) in alto a destra e la WCS attiva (quella sovrascritta da `G10 L20 P0`) in basso a destra, aggiornati a ogni apertura (su grbl / grblHAL lo stato del parser viene interrogato solo alla connessione; `$G` viene reinviato a meno che non si sia connessi).
- **Aperta dalla schermata di cambio utensile (a14)**: la sonda viene impostata su Z e la riga di stato indica all'utente cosa fare invece di `Idle` (nulla si muove fino a Play).
- **Feedback visivo del blocco**: quando `UIManager::getLockState()` è `true`, tutti gli elementi interattivi (pulsanti dei parametri, etichette di posizione, elementi del pannello) ricevono `LV_OPA_30` e `LV_STATE_DISABLED`. Il `VirtualButtonsComponent` viene ridisegnato con stili che tengono conto del blocco. Il blocco viene attivato dal posizionamento dell'interruttore hardware in posizione 3 (modalità ≤ 3 assi) oppure da un trasporto non connesso (`server_status != "C"`).


## Documenti di progetto (repository)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
