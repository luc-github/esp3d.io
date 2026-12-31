---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## Introduzione

Il modulo `grbl_module_change_tool` implementa la **schermata di cambio utensile** per il target firmware grbl CNC. Fornisce un flusso di lavoro completo per l'utente nella gestione dei cambi utensile su una macchina CNC controllata da grbl, supportando due modalità di funzionamento distinte: un **CHANGE** (M6T) fisico che mette in pausa il firmware per consentire all'operatore di sostituire fisicamente l'utensile da taglio, e un **SET** (M61Q) logico che aggiorna il numero dell'utensile attivo nello stato del firmware senza muovere la macchina.

La schermata è basata su LVGL, viene eseguita sul Core 1 e segue gli stessi pattern di transizione e ciclo di vita sicuri basati su timer utilizzati nel resto dell'interfaccia della pulsantiera. Si iscrive al sistema osservabile `ESP3DValues` per lo stato del firmware, lo stato del parser e le posizioni in tempo reale della macchina; tutti gli aggiornamenti vengono validati per verificare la modifica prima di toccare gli oggetti LVGL.

**File sorgente:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**Enum del tipo di schermata:** `ESP3DScreenType::change_tool`

---

## Architettura

### Posizione del modulo nel sistema

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|naviga verso| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / risultato| B
    B -->|torna indietro| D[main_screen]
    B -.->|overlay opzionale| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|overlay opzionale| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|Comandi GCode| G[CNC_Firmware_Integration<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|sottoscrizioni| B
```

La schermata è registrata nel router delle schermate grbl ([grbl_module_screen_router](grbl_module_screen_router.md)) insieme a tutte le altre schermate con destinazione grbl. Quando il router riceve `ESP3DScreenType::change_tool`, delega a `changeToolScreen::create()`.

---

## Struttura dei componenti

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[namespace changeToolScreen]
        ST[enum ToolChangeState]
        TM[enum ToolChangeMode]
        PC[PanelComponent<br/>intestazione selettore utensile]
        PD[Display posizione<br/>WPos / MPos]
        SB[Barra di stato]
        FS[overlay FirmwareStatusComponent]
        CS[overlay ConnectionStatusComponent]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| Componente | Ruolo |
|-----------|------|
| `ToolChangeState` | Macchina a stati interna — controlla l'etichetta dell'interfaccia, le etichette dei pulsanti e le azioni consentite |
| `ToolChangeMode` | Seleziona il GCode da inviare — CHANGE (`M6 T<n>`) o SET (`M61 Q<n>`) |
| `PanelComponent` | Intestazione interattiva che mostra i campi **Modalità** e **Strumento di destinazione**; l'encoder consente di navigare e modificare |
| Display della posizione | Display live su due righe della posizione di lavoro (WPos) e della posizione macchina (MPos) per asse |
| Barra di stato | Area di testo su una riga che riflette il messaggio di stato corrente |
| `FirmwareStatusComponent` | Overlay opzionale — mostra lo stato di allarme/occupato del firmware; condiviso tra le schermate CNC |
| `ConnectionStatusComponent` | Overlay opzionale — mostra lo stato del collegamento di trasporto; toccabile per aprire la schermata di stato della connessione |

---

## Macchina a stati

Il ciclo di vita del cambio utensile è modellato come una macchina a stati esplicita. Lo stato corrente determina quali azioni espone il pulsante centrale (Avvia / Riprendi / Annulla) e se il pannello e il pulsante di ritorno sono accessibili.

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - firmware in IDLE

    IDLE --> MOVING_TO_CHANGE : Pulsante1 cambia modalità\ncomando M6 T target inviato
    IDLE --> SUCCESS : Pulsante1 imposta modalità\ncomando M61 Q target inviato

    MOVING_TO_CHANGE --> WAITING_USER : stato firmware HOLD\npausa per il cambio utensile
    MOVING_TO_CHANGE --> FAILED : ALLARME o timeout

    WAITING_USER --> PROBING : Pulsante1 RIPRENDI\nGRBL_RT_CYCLE_START inviato
    WAITING_USER --> CANCELLED : Pulsante1 ANNULLA\nfeed-hold + reset

    PROBING --> SUCCESS : stato firmware IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALLARME o timeout

    CANCELLED --> IDLE : il firmware torna a IDLE
    FAILED --> IDLE : il firmware torna a IDLE\nHOLD a IDLE o errore a IDLE
    SUCCESS --> IDLE : l'utente modifica il target successivo\no rientra nella schermata
```

### Riferimento degli stati

| Stato | Significato | Etichetta del pulsante centrale |
|-------|---------|---------------------|
| `IDLE` | Pronto per l'avvio | **Avvia** |
| `MOVING_TO_CHANGE` | Comando M6 inviato; il firmware si sta spostando nella posizione di cambio | **Annulla** |
| `WAITING_USER` | Firmware in pausa (HOLD); l'operatore sostituisce l'utensile manualmente | **Riprendi** |
| `PROBING` | Il firmware misura la lunghezza dell'utensile dopo la ripresa | **Annulla** |
| `SUCCESS` | Cambio utensile confermato; `current_tool` aggiornato | **Avvia** (cambio successivo) |
| `FAILED` | Errore, allarme, timeout o stesso utensile rilevato | **Avvia** (nuovo tentativo) |
| `CANCELLED` | Annullato dall'utente; il firmware è in fase di reset | *(disabilitato)* |

---

## Modalità di cambio utensile

```mermaid
flowchart LR
    subgraph CHANGE_mode["Modalità CHANGE (M6)"]
        C1[Seleziona T n di destinazione] --> C2[Premi Start]
        C2 --> C3[Invia M6 T n]
        C3 --> C4[Il firmware si porta\nalla posizione di cambio utensile]
        C4 --> C5[Firmware in HOLD\nSostituire l'utensile fisicamente]
        C5 --> C6[Premi Resume]
        C6 --> C7[Il firmware misura\nla lunghezza dell'utensile]
        C7 --> C8[Operazione riuscita - T n attivo]
    end

    subgraph SET_mode["Modalità SET (M61)"]
        S1[Seleziona T n di destinazione] --> S2[Premi Start]
        S2 --> S3[Invia M61 Q n]
        S3 --> S4[Il firmware aggiorna\nl'utensile corrente - nessun movimento]
        S4 --> S5[Facoltativo: richiesta della sonda]
    end
```

La modalità attiva si alterna premendo **OK (Button 0)** mentre la voce **Mode** del pannello è selezionata.

---

## Layout dei pulsanti

Lo schermo utilizza tre pulsanti hardware/virtuali mappati su `GenericScreen`:

| Pulsante | ID fisico | Etichetta normale | Comportamento sensibile al contesto |
|--------|-------------|-------------|-----------------------------|
| **OK** | Button 0 | Icona OK | Alterna il campo Mode OPPURE alterna la modifica con l'encoder sul campo Target |
| **Change / Action** | Button 1 | Icona Change | Avvio / Ripresa / Annullamento a seconda di `current_state` |
| **Back** | Button 2 | Icona Back | Torna alla schermata di ritorno (bloccato durante le operazioni attive e la decisione della sonda) |

### Comportamento del pulsante 1 in base allo stato

| `current_state` | Azione del pulsante 1 | GCode / comando inviato |
|-----------------|-----------------|----------------------|
| `IDLE` + modalità CHANGE | **Avvio** del cambio utensile | `M6 T<target>` |
| `IDLE` + modalità SET | **Imposta** l'utensile corrente | `M61 Q<target>` |
| `WAITING_USER` | **Ripresa** (avvio del ciclo) | `GRBL_RT_CYCLE_START` (realtime, alta priorità) |
| `MOVING_TO_CHANGE` o `PROBING` | **Annullamento** | feed-hold + sequenza di reset |

---

## Flusso dei dati

### Sottoscrizioni dei valori

```mermaid
graph LR
    V[ESP3DValues\nosservabile] -->|parser_state| PSU[on_parser_state_update\nestrae il numero dello strumento T corrente]
    V -->|firmware_status| FSU[on_firmware_status_update\ngestisce le transizioni di stato + allarme/ripristino]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\ncon buffer tramite position_flush_timer]
    V -->|server_status| CSU[on_connection_status_update\nregistrato e delegato all'overlay]

    PSU --> CT[changeToolScreen\nstato interno]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### Throttling degli aggiornamenti di posizione

I valori di posizione arrivano dal firmware ad alta frequenza. Un timer LVGL dedicato (`position_flush_timer`) aggrega gli aggiornamenti ed esegue la scrittura sul display al massimo ogni `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms`. I flag in attesa (`wpos_update_pending`, `mpos_update_pending`) tracciano lo stato dirty tra un tick e l'altro.

```mermaid
sequenceDiagram
    participant FW as Firmware
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as Display posizione

    FW->>EV: aggiornamento posizione
    EV->>CB: callback
    CB->>CB: memorizza il valore, imposta il flag pendente
    TM->>UI: ogni interval ms - svuota se pendente
```

### Logica di transizione di `on_firmware_status_update`

Questo è il principale motore della macchina a stati. Gestisce quattro categorie di eventi:

1. **`MOVING_TO_CHANGE` → HOLD rilevato** → transizione a `WAITING_USER` (l'operatore deve sostituire l'utensile)
2. **`WAITING_USER` → RUN rilevato** → transizione a `PROBING` (il firmware sta eseguendo il probing)
3. **`PROBING` → IDLE rilevato** → transizione a `SUCCESS`; `current_tool` impostato a `target_tool`
4. **ALARM rilevato (in qualsiasi stato non modificabile)** → ripristino dell'utensile nel firmware; transizione a `FAILED`
5. **Recupero HOLD→IDLE o errore→IDLE** → ritorno a `IDLE` o `FAILED` (protezione stesso utensile)

---

## Ciclo di vita dello schermo

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as Sottoscrizioni ESP3DValues
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: disabilita il suono, azzera lo stato della transizione
    NS->>GS: new GenericScreen (3 pulsanti)
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: new FirmwareStatusComponent (std::nothrow)
    NS->>NS: new ConnectionStatusComponent (std::nothrow)
    NS->>Sub: sottoscrivi parser_state, firmware_status, 6x posizioni, server_status
    NS->>NS: setToolChangeState(IDLE or FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: ripristina il suono

    Note over NS,GS: La schermata ora è attiva sul Core 1

    GS-->>NS: onScreenDestroy (LV_EVENT_DELETE)
    NS->>NS: prepareForDestruction()
    NS->>Sub: annulla tutte le sottoscrizioni
    NS->>NS: elimina pannello, overlay
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: elimina screen_instance
```

### Protezione dalla distruzione

Il modulo usa le macro `ESP3D_TRANSITION_*` standard del progetto per proteggersi da double-free e distruzione prematura:

- `is_prepared_for_destruction` — impostata prima che inizi qualsiasi navigazione; disabilita le callback di sottoscrizione.
- `cleanup_timer` + `transition_timer` — sequenza a due fasi di timer LVGL: `cleanup_timer_cb` finalizza la fase di teardown, poi `transition_timer_cb` chiama `createScreen()` per la schermata successiva.
- La navigazione indietro è bloccata mentre `current_state` è `MOVING_TO_CHANGE`, `WAITING_USER` o `PROBING`, e mentre `awaiting_probe_decision` è true.

---

## Integrazione della schermata di probe

Quando un'operazione `SET` (M61Q) riesce e si desidera un passaggio di probe facoltativo, la schermata mostra un prompt interno che offre due scelte:

- **Probe** — naviga verso `grbl_module_probe` con la schermata di cambio utensile impostata come destinazione di ritorno.
- **Ignore** — chiude il prompt e resta nello stato SUCCESS.

```mermaid
sequenceDiagram
    participant CTS as changeToolScreen
    participant MSG as Overlay di richiesta della sonda
    participant PRB as probeScreen

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: Stato SUCCESS - "strumento corrente impostato su TX"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: ritorna alla schermata change_tool
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: legge probeScreen::getResult()
```

---

## Componente Panel — Selettore dello strumento

L'area dell'intestazione è un `PanelComponent` interattivo con due elementi:

| Elemento del pannello | ID | Contenuto | Interazione con l'encoder |
|-----------|-----|---------|---------------------|
| **Mode** | `ITEM_ID_MODE` | testo `CHANGE` o `SET` | Non modificabile con l'encoder; si alterna con il pulsante OK |
| **Target** | `ITEM_ID_TARGET` | numero dello strumento di destinazione `T<n>` | L'encoder aumenta o diminuisce il valore in modalità di modifica |

L'encoder passa dalla **modalità di navigazione** (la focus si sposta tra gli elementi) alla **modalità di modifica** (l'encoder cambia il valore dell'elemento con la focus) tramite `panel_component->enableEncoderFor()`. Il valore dello strumento di destinazione viene conservato in `saved_target_tool` anche dopo la ricreazione della schermata (ad esempio al ritorno dalla schermata del probe).

---

## Gestione del timeout

Un watchdog `timeout_timer` viene avviato all'inizio di `MOVING_TO_CHANGE`. Se il firmware non raggiunge `HOLD` entro il timeout configurato:

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as Firmware

    TM->>CTS: timeoutCallback()
    CTS->>GCH: invia feed-hold + reset
    GCH->>FW: comando realtime
    alt firmware già IDLE
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else firmware ancora occupato
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

Il flag `pending_timeout_revert` è un meccanismo di fallimento differito: se il firmware non è ancora IDLE quando scatta il timeout, lo stato FAILED viene applicato alla successiva transizione a IDLE, evitando una race condition tra il timer e la callback di stato del firmware.

---

## Stato del parser — estrazione dello strumento corrente

`on_parser_state_update` analizza la stringa di stato del parser in stile grbl `$G`/`$I` per estrarre il numero dello strumento attivo (`T<n>`), mantenendo `current_tool` allineato a quanto riportato dal firmware. Gli aggiornamenti vengono applicati solo quando `current_state` è uno stato modificabile (IDLE, SUCCESS, FAILED, CANCELLED), per evitare di sovrascrivere un'operazione in corso.

---

## Dipendenze

| Dipendenza | Riferimento al modulo | Usato per |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | Contenitore della schermata + barra di pulsanti virtuali a 3 pulsanti |
| `PanelComponent` | [ui_components](ui_components.md) | Selettore interattivo di modalità/destinazione con supporto encoder |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | Overlay facoltativo degli allarmi del firmware |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | Overlay facoltativo dello stato del trasporto |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | Flusso di lavoro facoltativo della sonda post-SET |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | Sistema osservabile per lo stato del firmware, le posizioni e la connessione |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | Invio dei comandi M6, M61, avvio ciclo in tempo reale e feed-hold |
| `ESP3DTranslationService` | [translations](translations.md) | Tutti i messaggi di stato visibili all'utente |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Registrazione della schermata, angolo di orientamento |
| Router `createScreen()` | [grbl_module_screen_router](grbl_module_screen_router.md) | Transizioni di schermata verso e da change_tool |

---

## Relazione con le implementazioni parallele

La schermata di cambio strumento di grbl è una delle tre implementazioni parallele che condividono la stessa progettazione UX:

```mermaid
graph TD
    CTS[pattern UX della schermata change_tool_screen]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - dialetto grbl]
    CTS --> GH[versione grblHAL\ndialetto grblHAL]
    CTS --> FN[fluidnc_module_change_tool\ndialetto FluidNC]
```

Tutte e tre implementano macchine a stati e flussi UX identici. La variante grbl usa comandi GCode specifici di grbl (`M6 T<n>`, `M61 Q<n>`, `GRBL_RT_CYCLE_START`) e analizza il formato della risposta di stato di grbl. Vedi [fluidnc_module_change_tool](fluidnc_module_change_tool.md) per l'equivalente FluidNC.

---

## Vincoli LVGL

- Tutte le operazioni dell'interfaccia (creazione degli oggetti, callback di evento, callback di timer) vengono eseguite sul **Core 1** nel contesto del task LVGL, mai dai task di comunicazione o dal task host GCode.
- `position_flush_timer` aggrega gli aggiornamenti di posizione ad alta frequenza, così il task LVGL non viene sovraccaricato da chiamate dirette a `lv_label_set_text` a ogni interrogazione dello stato del firmware.
- La distruzione della schermata viene rinviata tramite `cleanup_timer` / `transition_timer` per evitare di eliminare oggetti LVGL all'interno delle callback di evento.
- Tutte le allocazioni nell'heap per i componenti di overlay usano `std::nothrow`; il fallimento dell'allocazione degrada l'overlay alla sua assenza invece di far crashare il firmware.

---

## Note sulla memoria

- `screen_instance` (`GenericScreen*`), `panel_component`, `firmware_status_component` e `connection_status_component` sono allocati nell'heap con `new (std::nothrow)`.
- `last_firmware_state` è un `std::string` usato solo in percorsi di aggiornamento non critici; non negli hot path.
- Le variabili di stato statiche (`current_tool`, `target_tool`, `saved_target_tool`, `returning_from_probe`, ecc.) sono statiche con visibilità di modulo. Persistono oltre la ricreazione della schermata all'interno della stessa sessione del firmware, così navigare verso la schermata di probe e tornare indietro non fa perdere all'utente la selezione del tool o il contesto dell'operazione.


## Modifiche a14

- **Annullamento durante il movimento.** L'annullamento durante `MOVING_TO_CHANGE` / `PROBING` invia un feed hold e `requestResetBeforeResume()`: il resume successivo diventa un soft reset, quindi la sequenza annullata non può mai ripartire (come per lo STOP del probe).
- **Nessun timeout mentre l'utente lavora.** Nessun timeout viene eseguito mentre la schermata attende che l'utente cambi il tool (`WAITING_USER`); un nuovo `TOOL_CHANGE_TIMEOUT_MS` (60 s) parte quando la sequenza prosegue. Un timeout in sospeso termina solo su IDLE: qualsiasi altro cambiamento (per esempio HOLD → RUN dopo un Resume tardivo) non è la fine della sequenza; un ALARM la termina tramite la gestione degli allarmi.
- **Visualizzazione degli errori.** Gli errori mostrano un'icona di avvertimento sotto il messaggio (colore di errore); il messaggio ha una larghezza fissa e scorre invece di occupare lo schermo da un bordo all'altro. I valori di errore vengono confrontati senza distinguere le maiuscole (`ERROR:<code>` / `Error:…`).
- **Probe dal cambio tool.** "L'utente ha fermato il probe" e "uscito senza eseguire il probe" vengono segnalati come "Ignore": M61Q è già riuscito, non è stato annullato nulla. La schermata di probe aperta da qui misura Z e mostra un suggerimento invece di `Idle`.
- **Protezione del mute audio.** `SoundMuteGuard` (RAII) ripristina lo stato di mute salvato in ogni percorso di uscita di `create()` (ritorno normale, ritorno anticipato, eccezione), così il buzzer non può restare disattivato fino al riavvio.
- Unità `mm` / `in` in piccolo dopo i titoli MPos / WPos (unità delle posizioni riportate).

---

## Documenti di progettazione (repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
