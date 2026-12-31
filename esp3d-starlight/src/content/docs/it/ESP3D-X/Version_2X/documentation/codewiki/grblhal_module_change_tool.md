---
title: "Modulo grblHAL — schermata cambio utensile"
---

# Modulo grblHAL — schermata cambio utensile

## Introduzione

Il modulo `grblhal_module_change_tool` implementa la **schermata cambio utensile** per il target firmware grblHAL. Fornisce un'interfaccia utente completa per due distinte operazioni di gestione degli utensili:

- **Modalità CHANGE** (`T<n> M6`): gestisce l'intero protocollo manuale di cambio utensile di grblHAL — legge la modalità di cambio utensile (`$341`), invia il comando di movimento, attende lo stato in pausa "TOOL" del firmware (riconosciuto automaticamente dal gestore grblHAL), opzionalmente esegue il sondaggio della lunghezza del nuovo utensile con l'impostatore di utensili (`$TPW`, modalità `$341` 1-2), poi riprende la lavorazione con l'avvio del ciclo (`~`).
- **Modalità SET** (`M61Q<n>`): aggiorna immediatamente il registro dell'utensile corrente del firmware senza alcun movimento, poi opzionalmente chiede all'utente di eseguire il sondaggio del nuovo utensile nella schermata di sondaggio.

La schermata è integrata come elemento figlio di [`grblhal_module`](grblhal_module.md) ed è raggiungibile dalla schermata principale tramite il router di schermate standard ([`grblhal_module_screen_router`](grblhal_module_screen_router.md)).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph grblhal_module_change_tool
        CT_SCREEN[change_tool_screen.cpp]
        CT_SM[Macchina a stati ToolChangeState]
        CT_MODE[ToolChangeMode - CHANGE / SET]
        CT_PANEL[PanelComponent\nMode toggle + Target tool]
        CT_POS[Position Display\nMPos / WPos X·Y·Z]
        CT_STATUS[Barra di stato + Spinner]
        CT_PROBE_PROMPT[Pulsanti di richiesta sonda]
    end

    subgraph UI_Framework
        GENERIC[GenericScreen]
        VBUTTONS[VirtualButtonsComponent]
        PANEL_COMP[PanelComponent]
        INPUT_SCR[inputScreen - editor numerico]
    end

    subgraph grblhal_shared_components
        FW_STATUS[FirmwareStatusComponent]
        CONN_STATUS[ConnectionStatusComponent]
        PROBE_SCR[probeScreen]
    end

    subgraph Core_Platform
        VALUES[ESP3DValues - Observable Store]
        GCODE[esp3dGcodeHandler]
        TRANS[ESP3DTranslationService]
    end

    CT_SCREEN --> GENERIC
    CT_SCREEN --> CT_SM
    CT_SCREEN --> CT_PANEL
    CT_SCREEN --> CT_POS
    CT_SCREEN --> CT_STATUS
    CT_SCREEN --> CT_PROBE_PROMPT
    GENERIC --> VBUTTONS
    CT_PANEL --> PANEL_COMP
    CT_SCREEN --> FW_STATUS
    CT_SCREEN --> CONN_STATUS
    CT_SCREEN --> INPUT_SCR
    CT_SCREEN --> PROBE_SCR
    CT_SM --> GCODE
    CT_SCREEN --> VALUES
    CT_SCREEN --> TRANS
```

---

## Protocollo di cambio utensile manuale di grblHAL

L'implementazione della modalità CHANGE segue fedelmente il [protocollo di cambio utensile manuale di grblHAL](https://github.com/grblHAL/core/wiki/Manual-tool-change-protocol):

```
$341 (single-setting query: tool change mode)
  │
  └─► T<n> M6   (refused if $341 = 4: M6 ignored)
        │
        └─► grblHAL enters "TOOL" paused state
                 │
                 └─► grblHAL handler sends 0xA3 realtime ack (automatic)
                          │
                          └─► User physically installs tool
                                   │
                                   ├─► (Optional, $341 = 1/2) Pendant sends $TPW
                                   │        └─► Tool-setter probe cycles
                                   │
                                   └─► Pendant sends ~ (cycle start)
                                            │
                                            └─► grblHAL returns to IDLE
```

Il flusso è condiviso con la WebUI (un flusso identico su entrambi i lati): [`tool_change_webui_pendant_consensus.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ongoing_reflection/tool_change_webui_pendant_consensus.md).

### Ack automatico (handler di grblHAL)

L'ack è infrastruttura, non un'azione a schermo. `ESP3DGCodeHandlerService::processStatus()` invia `0xA3` a ogni ingresso nello stato Tool rilevato in un report di stato, chiunque abbia inviato il M6 (questa schermata, la console, una macro, un job, la WebUI), anche quando la schermata di cambio utensile non è aperta. Un ack per ogni permanenza in Tool (`_tool_ack_sent`, azzerato da qualsiasi altro stato e alla riconnessione). Viene inviato solo quando la pulsantiera può inviare (`canSendNormalCommand()`: MPG ACTIVE, oppure MPG disabilitato); una pulsantiera PASSIVE non invia nulla. Non esiste un proprietario: aprire la schermata mentre la macchina è in Tool riprende il flusso in `WAITING_USER`, chiunque abbia iniziato il cambio.

### Modalità di cambio utensile (`$341`)

| `$341` | comportamento di grblHAL | Schermata |
|---|---|---|
| 0 | Cambio manuale normale, senza touch off | Nessun pulsante `$TPW` |
| 1 | `$TPW` esegue la sonda alla posizione corrente | Pulsante `$TPW`, guida *jog sopra il tool setter* |
| 2 | `$TPW` si sposta da solo su G59.3 | Pulsante `$TPW` |
| 3 | Touch off automatico @ G59.3 all'avvio del ciclo | Nessun pulsante `$TPW`, sonda del firmware durante `COMPLETING` |
| 4 | M6 ignorato | CHANGE rifiutato (*usa M61Q*) |
| sconosciuto | Nessuna risposta in 3 s, oppure un errore | Come 2 |

`ESP3DGCodeHandlerService::requestToolChangeModeRead()` imposta `fw_tool_change_mode` su `"s"` e invia `$341`; la risposta `$341=<n>` imposta `"0"`..`"4"`, un `error:` in sospeso imposta `"?"`.

> **Importante**: grblHAL usa la sintassi standard `T<n> M6`. La forma `M6T<n>` presente solo in FluidNC **non** è utilizzata qui. Vedi [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) per l'equivalente FluidNC.

---

## Modalità di cambio utensile

```mermaid
graph LR
    subgraph "Elemento del pannello 0 - Cambio modalità"
        SET["M61Q (modalità SET)\nM61Q&lt;n&gt; - nessun movimento\nAggiorna solo il registro utensile del firmware"]
        CHANGE["T&lt;n&gt; &gt; (modalità CHANGE)\nT&lt;n&gt; M6 - protocollo completo\nRichiesto cambio fisico dell'utensile"]
    end
    SET <-->|"Tocco dell'encoder o pulsante OK"| CHANGE
```

| Modalità | GCode inviato | Movimento | Passi del protocollo | Opzione sonda |
|---|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<n>` | Nessuno | Aggiornamento istantaneo del registro | Sì — naviga a [`probeScreen`](grblhal_module_probe.md) tramite il prompt della sonda |
| **CHANGE** (`T<n> M6`) | `$341`, poi `T<n> M6` | Sì | Protocollo completo, ack automatico | `$TPW` integrato durante lo stato WAITING_USER (`$341` 1/2) |

---

## Macchina a stati

La schermata possiede una macchina a stati mono-thread (`ToolChangeState`) gestita esclusivamente dalle callback di stato del firmware eseguite sul thread LVGL (Core 1).

```mermaid
stateDiagram-v2
    [*] --> IDLE : create()

    IDLE --> CHECKING_MODE : Pulsante1 (modalità CHANGE)\nrequestModeThenStart() - $341 inviato
    IDLE --> SUCCESS : Pulsante1 (modalità SET)\nexecuteSetCurrentTool() - M61Q inviato

    CHECKING_MODE --> MOVING_TO_CHANGE : $341 = 0-3 / sconosciuto / 3 s\nstartToolChange() - T&lt;n&gt; M6 inviato
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignorato)
    CHECKING_MODE --> CANCELLED : Pulsante1 Annulla (nulla inviato)

    MOVING_TO_CHANGE --> WAITING_USER : Lo stato del firmware contiene "TOOL"\n(il gestore conferma 0xA3) timeout annullato
    MOVING_TO_CHANGE --> CANCELLED : Pulsante1 Annulla\nabortToolChange() - soft reset

    WAITING_USER --> PROBING : Pulsante0 Sonda ($341 1/2)\nsendToolProbe() - $TPW inviato
    WAITING_USER --> COMPLETING : Pulsante1 Fine\navvio del ciclo ~ inviato

    PROBING --> WAITING_USER : Il firmware torna a "TOOL"\ndopo che il movimento è stato rilevato
    PROBING --> CANCELLED : Pulsante1 Annulla

    COMPLETING --> SUCCESS : Lo stato del firmware contiene "IDLE"\ncurrent_tool aggiornato

    SUCCESS --> IDLE : Button1 START di nuovo
    FAILED --> IDLE : Button1 START di nuovo
    CANCELLED --> IDLE : Button1 START di nuovo

    MOVING_TO_CHANGE --> FAILED : ALLARME o timeout di 60 s
    WAITING_USER --> FAILED : ALLARME
    PROBING --> FAILED : ALLARME o timeout di 60 s
    COMPLETING --> FAILED : ALLARME o timeout di 60 s
```

### Descrizione degli stati

| Stato | Descrizione |
|---|---|
| `IDLE` | Pronta. Il pannello e il selettore dell'utensile di destinazione sono modificabili. Entrambe le modalità disponibili. |
| `CHECKING_MODE` | `$341` inviato. In attesa della risposta (3 s) prima di `T<n> M6`. Annullamento disponibile (non è ancora stato inviato nulla alla macchina). |
| `MOVING_TO_CHANGE` | `T<n> M6` inviato. In attesa che il firmware raggiunga lo stato in pausa "TOOL". Timeout di 60 s attivo. Annullamento disponibile. |
| `WAITING_USER` | Firmware nello stato "TOOL", con ack da parte dell'handler. L'utente deve installare fisicamente il nuovo utensile. Disponibili `$TPW` (sonda, `$341` 1/2 o sconosciuto) e `~` (fine). Testo guida in base a `$341`. Nessun timeout — gestito dall'utente. |
| `PROBING` | `$TPW` inviato. In attesa del completamento del ciclo di sonda del tool setter. Rilevato quando il firmware rientra nello stato "TOOL" dopo esserne uscito. Timeout di 60 s attivo. |
| `COMPLETING` | Avvio del ciclo `~` inviato. In attesa che il firmware torni a "IDLE". |
| `SUCCESS` | Operazione completata. `current_tool` aggiornato a `target_tool`. Pannello riattivato. |
| `FAILED` | Operazione non riuscita (allarme, timeout o errore dello stesso utensile). Pannello riattivato per un nuovo tentativo. |
| `CANCELLED` | L'utente ha annullato. Eseguito un soft reset, quindi il recupero (vedi *Recupero da allarmi ed errori*): `M61Q<previous_tool>` una sola volta in Idle e solo se il numero dell'utensile è cambiato. |

---

## Composizione dei componenti

```mermaid
graph TD
    subgraph "GenericScreen - ESP3DScreenType::change_tool"
        SCREEN_OBJ[lv_screen root]
        CONTAINER[Contenitore rotabile]
        VBTN["VirtualButtonsComponent\n3 pulsanti mappati sull'hardware"]
    end

    subgraph Figli del contenitore
        HEADER["Intestazione selettore utensile\nmode_btn + target_btn\ngestita da PanelComponent"]
        POS["Visualizzazione posizione\nMPos X/Y/Z  ·  WPos X/Y/Z\n6 etichette in tempo reale"]
        STATUS_BAR["Barra di stato\nstatus_label + spinner\nprobe_prompt_container"]
        FW_OVL["FirmwareStatusComponent\n(overlay)"]
        CONN_OVL["ConnectionStatusComponent\n(overlay)"]
    end

    CONTAINER --> HEADER
    CONTAINER --> POS
    CONTAINER --> STATUS_BAR
    CONTAINER --> FW_OVL
    CONTAINER --> CONN_OVL
    SCREEN_OBJ --> VBTN
```

### Elementi del pannello

Il `PanelComponent` gestisce due elementi interattivi all'interno del Tool Selector Header:

| Costante | Ruolo nel pannello | Etichetta predefinita | Interazione |
|---|---|---|---|
| `ITEM_ID_MODE` (`panel_id_mode`) | Pulsante di alternanza della modalità | `M61Q` o `T<n> >` | Tap sull'encoder → alterna CHANGE ↔ SET immediatamente |
| `ITEM_ID_TARGET` (`panel_id_target`) | Pulsante dello strumento di destinazione | `T<n>` | Scorrimento dell'encoder → incrementa/decrementa · tap → apre la schermata numerica [`inputScreen`](common_screens.md) (intervallo 0–255) |

La navigazione con l'encoder alterna il focus tra questi due elementi. In modalità SET l'etichetta del pulsante di modalità mostra `M61Q`; in modalità CHANGE mostra `T<n> >`, dove `<n>` è `current_tool`.

---

## Sottoscrizioni ai valori

La schermata si sottoscrive ai seguenti osservabili [`ESP3DValues`](values.md) alla creazione e si disiscrive in `prepareForDestruction()`:

| Indice del valore | Callback | Scopo |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Legge il campo `T` per tracciare il numero di `current_tool` |
| `firmware_status` | `on_firmware_status_update` | Driver principale della macchina a stati (transizioni TOOL / IDLE / ALARM / HOLD) |
| `position_wx` `position_wy` `position_wz` | `on_positions_update` | Aggiorna la visualizzazione di WPos (throttling per gruppo) |
| `position_mx` `position_my` `position_mz` | `on_positions_update` | Aggiorna la visualizzazione di MPos (throttling per gruppo) |
| `server_status` | `on_connection_status_update` | Monitoraggio della connessione (registrato; gli overlay sono gestiti da `ConnectionStatusComponent`) |
| `fw_tool_change_mode` | `on_tool_change_mode_update` | Risposta di `$341` in `CHECKING_MODE` (`"s"` in sospeso, `"0"`..`"4"`, `"?"`) |

---

## Throttling della visualizzazione della posizione

Gli aggiornamenti della posizione arrivano a frequenza elevata dal polling dello stato del firmware. Un throttling a due livelli evita ridisegni LVGL eccessivi garantendo la coerenza eventuale.

```mermaid
flowchart TD
    CB["callback on_positions_update\n(uno dei 6 indici di asse)"] --> WHICH{"Gruppo WPos o\nMPos?"}
    WHICH -->|WPos| WT{"now − last_wpos_ms\n< 250 ms?"}
    WHICH -->|MPos| MT{"now − last_mpos_ms\n< 250 ms?"}

    WT -->|Sì| WP["wpos_update_pending = true\nesci anticipatamente"]
    WT -->|No| WU["Aggiorna tutte e 3 le etichette WPos\ndallo store dei valori\nlast_wpos_ms = now"]

    MT -->|Sì| MP["mpos_update_pending = true\nesci anticipatamente"]
    MT -->|No| MU["Aggiorna tutte e 3 le etichette MPos\ndallo store dei valori\nlast_mpos_ms = now"]

    subgraph "Timer di flush - periodo 300 ms"
        FT["position_flush_timer_cb"] --> CHECK{"wpos_pending o\nmpos_pending?"}
        CHECK -->|Sì| SYNC["updatePositionDisplay\ntutte e 6 le etichette dallo store"]
        CHECK -->|No| NOOP["no-op"]
    end
```

**Razionale del design**: WPos e MPos mantengono timestamp e flag pendenti separati perché tutti e sei i callback di posizione vengono attivati nello stesso tick LVGL (a partire da un singolo report di stato del firmware). Un timestamp condiviso affamerebbe il gruppo che si attiva per secondo; un flag condiviso verrebbe cancellato quando un gruppo supera il gate mentre l'altro è ancora in attesa.

---

## Mappatura dei pulsanti virtuali

Le etichette dei pulsanti e gli stati di abilitazione cambiano dinamicamente in base a `current_state` e allo stato del firmware. Tutti gli aggiornamenti passano da `updateVirtualButtons()`.

| Stato | Pulsante 0 (sinistra) | Pulsante 1 (centro) | Pulsante 2 (destra) |
|---|---|---|---|
| `IDLE` / `SUCCESS` / `FAILED` / `CANCELLED` | `ok_b` ✓ | `change_b` (abilitato solo se fw=IDLE e operazione valida) | `back_b` ✓ |
| `CHECKING_MODE` / `MOVING_TO_CHANGE` / `PROBING` / `COMPLETING` | — | `stop_b` Annulla | — |
| `WAITING_USER` | `zero_b` sonda $TPW (`$341` solo 1/2 o sconosciuto) | `play_b` Fine (~) | — |
| *In attesa della decisione sulla sonda* | disabilitato | disabilitato | disabilitato |

Il pulsante centrale è inoltre disabilitato in modalità CHANGE quando `current_tool == target_tool` (sarebbe un cambio senza effetto) e finché è in attesa un annullamento o un recupero da errore.

---

## Comandi GCode emessi

Tutti i comandi passano da `esp3dGcodeHandler` (vedi [`cnc_grblhal`](cnc_grblhal.md)):

| Operazione | Comando | `ESP3DCommandType` | Priorità |
|---|---|---|---|
| Lettura della modalità di cambio utensile | `$341` (`requestToolChangeModeRead()`) | `normal` | predefinita |
| Avvio del cambio utensile | `T<n> M6` | `normal` | predefinita |
| Conferma della pausa (handler grblHAL, automatico) | `0xA3` (`GRBLHAL_RT_TOOL_ACK`) | `realtime` | alta |
| Sonda tool setter | `$TPW` | `normal` | predefinita |
| Ripresa della lavorazione | `~` (`GRBL_RT_CYCLE_START`) | `realtime` | alta |
| Interruzione / annullamento | `0x18` (`GRBL_RT_SOFT_RESET`) | `realtime` | alta |
| Impostazione del registro dell'utensile | `M61Q<n>` | `normal` | predefinita |
| Recupero: rileggere l'utensile una volta in Idle | `$G` | `normal` | predefinita |
| Ripristino dopo annullamento/timeout/allarme (solo se l'utensile è cambiato) | `M61Q<previous_tool>` | `normal` | predefinita |

---

## Navigazione nelle schermate secondarie

```mermaid
sequenceDiagram
    participant User
    participant CT as change_tool_screen
    participant IN as inputScreen
    participant PR as probeScreen

    User->>CT: Tocca target_btn
    CT->>IN: inputScreen::create(numeric, 0-255)
    IN-->>CT: inputEditorCallback(value)
    CT->>CT: target_tool aggiornato

    User->>CT: Modalità SET → Button1 START
    CT->>CT: executeSetCurrentTool() - M61Q inviato
    CT->>CT: showProbePrompt(true)

    User->>CT: Pulsante "Probe Tool" nel prompt
    CT->>PR: setReturnScreen(change_tool)\nclearResult()\ncreate()
    PR-->>CT: handleProbeScreenReturn()
    CT->>CT: getResult() mappato su\nSUCCESS / FAILED / SUCCESS(cancelled)
```

Quando l'utente tocca "Ignore" nel prompt della sonda, l'operazione resta `SUCCESS` (M61Q già riuscita) senza cambiare schermata.

---

## Gestione del timeout

Un timer LVGL di 60 secondi (`TOOL_CHANGE_TIMEOUT_MS = 60 000 ms`) viene creato quando:
- viene inviato `T<n> M6` (stato `MOVING_TO_CHANGE`)
- viene inviato `$TPW` (stato `PROBING`)
- viene inviato l'avvio del ciclo `~` (stato `COMPLETING`)

Nessun timeout viene eseguito in `WAITING_USER`. Un timer separato da 3 s (`TOOL_CHANGE_MODE_READ_TIMEOUT_MS`) limita `CHECKING_MODE`: alla scadenza la modalità è sconosciuta e il cambio prosegue.

Alla scadenza del timer da 60 s: `abortToolChange(FAILED, "Timeout", reset)` — soft reset `0x18`, `FAILED` mostrato subito, poi il recupero descritto sotto.

Il timer di timeout viene annullato quando:
- Il firmware raggiunge lo stato "TOOL" (`MOVING_TO_CHANGE` → `WAITING_USER` — da qui la gestione è guidata dall'utente).
- Il firmware torna a `IDLE` (`COMPLETING` → `SUCCESS`).
- La sonda `$TPW` si completa (`PROBING` → `WAITING_USER`).
- L'utente annulla, oppure arriva un ALARM (`abortToolChange()`).

---

## Recupero da allarmi ed errori

Annullamento, timeout e allarme condividono una sola regola di recupero (consensus §2): `abortToolChange()` invia il soft reset (non dopo un allarme: la macchina è già ferma) e imposta `recovery_pending`. Mentre la macchina è in ALARM la schermata mostra *Alarm: unlock required ($X)* e **non** invia alcun `M61Q` (G-code bloccato → errore 9). Una volta in Idle, `startRecoveryRead()` invia `$G` e `recovery_timer_cb` legge lo stato del parser 1 s dopo (`TOOL_CHANGE_RECOVERY_READ_MS`; i valori vengono notificati solo se cambiano): `M61Q<previous_tool>` viene inviato solo se il numero del tool nel firmware è diverso. Un cambio non avviato da questa schermata (`previous_tool_valid` false: ripreso dallo stato Tool) non prevede alcun ripristino. Un recupero interrotto uscendo dalla schermata riprende quando questa viene riaperta con la macchina in Idle.

```mermaid
flowchart TD
    ALARM["Lo stato del firmware contiene 'ALARM'"] --> ACTIVE{"Current state is\nan active operation?"}
    ACTIVE -->|Sì| ABORT["abortToolChange(FAILED, no reset)\nrecovery_pending = true"]
    ABORT --> UNLOCK["'Alarm: unlock required ($X)'\nno M61Q while in Alarm"]
    ACTIVE -->|No - già modificabile| IGNORE["Nessun cambio di stato"]
    UNLOCK --> IDLE_R["Il firmware torna a IDLE ($X)"]
    IDLE_R --> GQ["$G inviato, stato del parser letto 1 s dopo"]
    GQ --> CHG{"Tool number !=\nprevious_tool?"}
    CHG -->|Sì| M61["M61Q&lt;previous_tool&gt;"]
    CHG -->|No| NOP["Nessun comando"]

    HOLD_TO_IDLE["Previous state: HOLD / TOOL / error\nNew state: IDLE"] --> CANCELLED_FAILED{"State is CANCELLED\nor FAILED?"}
    CANCELLED_FAILED -->|Sì| SAME{"CHANGE mode and\ncurrent == target?"}
    SAME -->|Sì| FAIL2["FAILED - stesso errore utensile"]
    SAME -->|No| IDLE_STATE["IDLE - Pronto"]
    CANCELLED_FAILED -->|No| IDLE_STATE
```

---

## Ciclo di vita della schermata

```mermaid
flowchart TD
    A["createScreen(ESP3DScreenType::change_tool)"] --> B["changeToolScreen::create()"]
    B --> C["Pulire l'istanza esistente, se presente"]
    C --> D["Azzerare la transizione + pulire i flag di stato"]
    D --> E["Leggere current_tool da parser_state"]
    E --> F["Ripristinare saved_target_tool se si rientra"]
    F --> G["Costruzione di GenericScreen\n3 configurazioni di pulsanti virtuali"]
    G --> H["createToolSelectorHeader()\nPanelComponent + 2 elementi"]
    H --> I["createPositionDisplay()\n6 etichette degli assi"]
    I --> J["createStatusBar()\nstatus_label + spinner\nprobe_prompt_container"]
    J --> K["FirmwareStatusComponent (std::nothrow)"]
    K --> L["ConnectionStatusComponent (std::nothrow)"]
    L --> M["Avviare position_flush_timer"]
    M --> N["Sottoscrizione a 9 indici di valore"]
    N --> O["Inizializzazione della visualizzazione della posizione dallo store dei valori"]
    O --> P["setToolChangeState() - determinazione dello stato iniziale"]
    P --> Q["handleProbeScreenReturn() in caso di ritorno"]
    Q --> R["Schermata attiva - ciclo degli eventi"]

    R --> S{"Evento dell'utente o del firmware"}
    S --> R

    R --> T["Indietro o transizione attivato"]
    T --> U["prepareForDestruction()\nsottoscrizione di tutte · eliminazione dei timer · reset dei puntatori"]
    U --> V["cleanup_timer_cb → transition_timer_cb"]
    V --> W["createScreen(next_screen_target)"]
    W --> X["onScreenDestroy()\neliminazione dei componenti · eliminazione di screen_instance"]
```

### Determinazione dello stato iniziale

In `create()`, lo stato iniziale di `ToolChangeState` viene determinato come segue:

| Stato del firmware | Condizione | Stato iniziale | Messaggio |
|---|---|---|---|
| Contiene `"TOOL"` | Qualsiasi | `WAITING_USER` | Cambio utensile grblHAL in attesa (già confermato dal gestore), ripreso da chiunque lo abbia avviato; `$341` = ultimo valore letto |
| Non `"IDLE"` o non disponibile | Qualsiasi | `FAILED` | Firmware occupato o disconnesso |
| `"IDLE"` | Modalità CHANGE e `current_tool == target_tool` | `FAILED` | Errore stesso utensile |
| `"IDLE"` | Altrimenti | `IDLE` | Pronto |

### Protezioni del ciclo di vita

| Protezione | Scopo |
|---|---|
| `is_prepared_for_destruction` | Impedisce chiamate doppie a `prepareForDestruction()` |
| `cleanup_executed` | Impedisce l'esecuzione doppia del timer di pulizia |
| Macro `ESP3D_PREPARE_DESTRUCTION_GUARD` | Imposta in modo atomico entrambi i flag all'ingresso della funzione |
| `std::nothrow` su tutte le `new` | Il fallimento dell'allocazione degrada in modo graduale — nessuna eccezione non gestita nel contesto LVGL |
| Controlli Null e `lv_obj_is_valid()` | Sicuro dopo una costruzione parziale o dopo `prepareForDestruction()` |

---

## Persistenza dello stato tra le rientrate

La schermata usa variabili static-locali per preservare il contesto quando ci si sposta verso una schermata secondaria (editor di input o schermata di probe) e poi si torna indietro:

| Variabile | Preservata | Cancellata quando |
|---|---|---|
| `saved_target_tool` | Sì — impostata in `prepareForDestruction()` | Completamento riuscito, oppure normale ripristino IDLE |
| `current_tool` | Sì — statica | Aggiornata in tempo reale da `on_parser_state_update` |
| `previous_tool` | Sì — statica | Sovrascritta a ogni chiamata di `startToolChange()` (`previous_tool_valid` = true fino al successo / alla fine del recupero) |
| `recovery_pending` | Sì — statica | Impostata da `abortToolChange()`, consumata una volta in Idle (`startRecoveryRead()`) |
| `returning_from_probe` | Sì — statica | Cancellata in `handleProbeScreenReturn()` |
| `current_mode` | Sì — statica | Mai cancellata; persiste tra le sessioni |
| `last_firmware_state` | Sì — statica | Aggiornato a ogni chiamata di `on_firmware_status_update` |
| `first_init` (statica locale) | Solo una volta | Mai — controlla il valore predefinito della destinazione al primo avvio |

---

## Riepilogo delle dipendenze

| Modulo / componente | Ruolo | Riferimento |
|---|---|---|
| `GenericScreen` | Schermata base, contenitore, infrastruttura dei pulsanti virtuali | [ui_core](ui_core.md) |
| `PanelComponent` | Selettore di modalità e di utensile di destinazione con navigazione tramite encoder | [ui_components](ui_components.md) |
| `FirmwareStatusComponent` | Overlay dello stato del firmware in cima al contenitore | [firmware_status](cnc_shared.md) |
| `ConnectionStatusComponent` | Overlay dello stato della connessione | [grblhal_module_connection_status](grblhal_module_connection_status.md) |
| `probeScreen` | Probe opzionale della lunghezza utensile dopo la modalità SET | [grblhal_module_probe](grblhal_module_probe.md) |
| `inputScreen` | Editor numerico per il numero dell'utensile di destinazione (0–255) | [common_screens](common_screens.md) |
| `ESP3DValues` | Store osservabile: `firmware_status`, `parser_state`, posizioni | [values](values.md) |
| `esp3dGcodeHandler` | Invia tutti i comandi GCode e realtime al firmware | [cnc_grblhal](cnc_grblhal.md) |
| `ESP3DTranslationService` | Tutte le stringhe visibili all'utente | [translations](translations.md) |
| `esp3d_screen_type.cpp` | Router `createScreen()` che istanzia questa schermata | [grblhal_module_screen_router](grblhal_module_screen_router.md) |

---

## Riferimento ai file

| File | Descrizione |
|---|---|
| `main/display/cnc/grblhal/screens/change_tool_screen.cpp` | Implementazione completa — namespace `changeToolScreen` |
| `main/display/cnc/grblhal/screens/change_tool_screen.h` | API pubblica: `changeToolScreen::create()` |
| `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` | Router della schermata: associa `ESP3DScreenType::change_tool` → `changeToolScreen::create()` |

---

## Implementazioni parallele

La schermata di cambio utensile esiste in tutte e tre le destinazioni del firmware CNC. La variante grblHAL si differenzia per il comando di conferma realtime `0xA3` specifico di grblHAL (inviato dal gestore), la lettura della modalità con `$341` e l'integrazione con il probe del tool setter `$TPW`:

| Destinazione | Modulo | Differenza principale |
|---|---|---|
| **grblHAL** | `grblhal_module_change_tool` *(questo documento)* | `$341` + `T<n> M6` + conferma 0xA3 automatica + `$TPW` opzionale + ripresa con `~` |
| **grbl** | [`grbl_module_change_tool`](grbl_module_change_tool.md) | Stessa struttura; costanti realtime diverse |
| **FluidNC** | [`fluidnc_module_change_tool`](fluidnc_module_change_tool.md) | Sintassi `M6T<n>`; logica di rilevamento dello stato diversa |


## Modifiche a14

- **Flusso allineato alla WebUI (2026-11-14, correzione).** Conferma `0xA3` automatica nel gestore grblHAL (rimossi il passaggio di Ack manuale e `WAITING_ACK`), lettura di `$341` a ogni Start (`CHECKING_MODE`: modalità 4 rifiutata, `$TPW` nascosto nelle modalità 0/3, guida per modalità), annullamento / timeout / recupero dall'allarme (soft reset, Alarm riportato, rilettura di `$G`, `M61Q` condizionale), nessuna proprietà (un cambio in Tool viene ripreso da chiunque lo abbia avviato). Non testato su hardware: `tests/grblhal_test_plan.md` §4.
- **Nessun timeout mentre l'utente lavora.** Nessun timeout viene eseguito mentre la schermata attende che l'utente sostituisca l'utensile (`WAITING_USER`); un nuovo `TOOL_CHANGE_TIMEOUT_MS` (60 s) viene avviato quando la sequenza prosegue.
- **Visualizzazione degli errori.** Gli errori mostrano un'icona di avvertimento sotto il messaggio (colore di errore); il messaggio ha una larghezza fissa e scorre invece di occupare lo schermo da un bordo all'altro. I valori di errore vengono confrontati senza distinguere le maiuscole (`ERROR:<code>` / `Error:…`).
- **Probe dal cambio utensile.** "L'utente ha fermato il probe" e "uscito senza eseguire il probing" vengono riportati come "Ignore": M61Q è già riuscito, non è stato annullato nulla. La schermata di probe aperta da qui misura Z e mostra un suggerimento invece di `Idle`.
- **Protezione del mute audio.** `SoundMuteGuard` (RAII) ripristina lo stato di mute salvato in ogni percorso di uscita di `create()` (ritorno normale, ritorno anticipato, eccezione), così il buzzer non può restare in mute fino al riavvio.
- Unità `mm` / `in` in piccolo dopo i titoli MPos / WPos (unità delle posizioni riportate).

Flusso UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md).

---

## Documenti di progettazione (repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/change_tool_screen.md)
