---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## Introduzione

Il modulo `grblhal_module_probe` implementa la **schermata di rilevamento della lunghezza utensile / del pezzo** per il firmware target **grblHAL**. Fornisce un'interfaccia basata su touch/encoder che guida l'operatore attraverso un ciclo di rilevamento a due passaggi (ricerca rapida → retrazione → avanzamento lento e preciso → applicazione dell'offset), monitora lo stato della macchina tramite i report di stato in tempo reale di grblHAL e comunica il risultato del rilevamento alla schermata che lo ha chiamato.

Il modulo si trova in:
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

È una delle tre implementazioni parallele di schermate di rilevamento — le altre due sono [grbl_module_probe](grbl_module_probe.md) e [fluidnc_module_probe](fluidnc_module_probe.md) — ciascuna adattata al protocollo di report di stato del proprio firmware, pur condividendo la stessa struttura visiva.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["Router delle schermate<br/>(esp3d_screen_type.cpp)"]
        CONN["ConnectionStatusComponent<br/>(variante grblhal)"]
        FW["FirmwareStatusComponent<br/>(CNC condivisa)"]
        PROBE["namespace probeScreen<br/>(probe_screen.cpp)"]
        CHANGE["Schermata changeTool"]
        FILES["Schermata files"]
    end

    subgraph ui_framework["Framework UI"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>(4 parametri probe)"]
        VBTN["VirtualButtonsComponent<br/>(OK · Play/Stop · Indietro)"]
        INPUT_SCR["inputScreen (numerica)"]
    end

    subgraph core_platform["Piattaforma principale"]
        VALUES["ESP3DValues<br/>(store osservabile)"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>(grblHAL)"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"modifica parametri"| INPUT_SCR
    PROBE -->|"sottoscrizione/lettura"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"stato di blocco"| UIMGR
    PROBE -->|"traduzione etichette"| TRANS
```

Vedi [grblhal_module](grblhal_module.md) per l'insieme più ampio di schermate.  
Vedi [cnc_grblhal](cnc_grblhal.md) per il gestore GCode che distribuisce i comandi.  
Vedi [gcode_host](gcode_host.md) per le meccaniche di streaming e controllo del flusso.

---

## Inventario dei componenti

### Strutture dati

#### `ProbeAxisValues`
Insieme dei parametri della sonda per asse. Una istanza viene mantenuta per ogni indice di asse in una `std::map<uint32_t, ProbeAxisValues>` che **persiste tra i cambi di asse**: le modifiche apportate dall'utente su un asse non si perdono quando l'operatore seleziona un altro asse.

| Campo | Tipo | Predefinito (Z) | Descrizione |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | Offset delle coordinate di lavoro applicato dopo il contatto tramite `G10 L20` |
| `max_travel` | `float` | `−50.0` mm | Corsa massima della sonda; negativo = verso il basso (Z), positivo = verso l'alto |
| `retract` | `float` | `3.0` mm | Distanza di rientro tra la passata di ricerca e quella di avanzamento (sempre positiva) |
| `feed_rate` | `float` | `200.0` mm/min | Velocità di avanzamento per la ricerca rapida; la passata di avanzamento esegue a `feed_rate / 2` |

Valori predefiniti per famiglia di assi:

| Asse | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X, Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A, B, C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
Contesto temporaneo passato alla [inputScreen](common_screens.md) quando l'operatore apre un editor numerico per uno dei quattro parametri della sonda.

#### `ProbeResult` (enum dell'API pubblica)
Risultato finale restituito al chiamante dopo l'uscita dalla schermata:
- `NONE` — nessuna sonda è stata ancora eseguita
- `SUCCESS` — contatto rilevato e offset applicato
- `FAILED` — la sonda non si è attivata o si è verificato un errore grblHAL
- `CANCELLED` — l'operatore ha premuto Stop

#### `ProbeState` (enum della macchina a stati interna)
Vedi [macchina a stati della sonda](#macchina-a-stati-della-sonda) di seguito.

---

### Componenti dell'interfaccia

```mermaid
graph TD
    SCR["GenericScreen (ESP3DScreenType::probe)"]
    SCR --> AXE["Chip asse (btnAxe)<br/>tocca per cambiare asse"]
    SCR --> POS["Area posizione<br/>WPos (grande) / MPos (piccola)"]
    SCR --> PARAMS["4 pulsanti parametri (griglia 2x2)<br/>O: Offset · T: MaxTravel<br/>R: Retract · F: FeedRate"]
    SCR --> STATBAR["Barra di stato della sonda<br/>etichetta di testo · spinner · icona ok/chiusura"]
    SCR --> PINS_LIN["Indicatori pin lineari (XYZ)"]
    SCR --> PINS_ROT["Indicatori pin rotativi (ABC · P · O)"]
    SCR --> VBTN["VirtualButtons<br/>btn0: OK/EncoderMode<br/>btn1: Play-Stop<br/>btn2: Back"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>(differito, in alto a sinistra)"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>(differito, in alto a destra)"]
    PARAMS -->|"nav encoder + attiva"| PANEL["PanelComponent<br/>(4 elementi, anello di focus encoder)"]
    PARAMS -->|"modifica valore"| INPUT["inputScreen (numerico)"]
```

#### Pulsanti dei parametri della sonda (griglia 2 × 2)

| ID | Etichetta breve | Etichetta completa | Unità | Vincoli |
|---|---|---|---|---|
| 0 | `O:` | Offset | mm / in | `-9999.9 … +9999.9`, 3 decimali |
| 1 | `T:` | Corsa massima | mm / in | `-9999.9 … +9999.9`, 3 decimali |
| 2 | `R:` | Distanza di rientro | mm / in | `0 … +9999.9` (solo valori positivi), 3 decimali |
| 3 | `F:` | Velocità di avanzamento | mm/min | `1 … +9999`, 0 decimali (intero) |

L'elemento focalizzato è evidenziato con un bordo più spesso del colore `border_focus`; tutti gli altri mostrano `ESP3D_MENU_BORDER_COLOR` con larghezza standard. [PanelComponent](ui_components.md) gestisce la navigazione basata sull'encoder tra questi quattro elementi.

#### Pulsanti virtuali

| Indice | Icona inattiva | Icona attiva (in sonda) | Funzione |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | Alterna la modalità encoder (navigazione o modifica) |
| 1 | `play_b` | `stop_b` | Avvia sonda / ferma sonda. Disabilitato mentre la sonda è disconnessa (`Pn:O`). |
| 2 | `back_b` | `back_b` | Torna indietro (con pulizia della transizione) |

#### Indicatori dei pin
Vengono mantenute otto etichette indicatrici quadrate — una per carattere del pin della macchina:

| Indice | Carattere pin | Contenitore | Mostrata quando |
|---|---|---|---|
| 0–2 | X, Y, Z | `pins_container_linear` | `axis_count` lo include E il pin è attivo |
| 3–5 | A / U, B / V, C / W | `pins_container_rotary` | `axis_count` lo include E il pin è attivo |
| 6 | P | `pins_container_rotary` | Contatto sonda attivato (`Pn:P`) |
| 7 | O | `pins_container_rotary` | Sonda **disconnessa** (`Pn:O`) |

`P` e `O` sono mutuamente esclusivi nei report di grblHAL e condividono lo stesso slot flex, quindi non viene consumato spazio orizzontale aggiuntivo.

---

## Gestione degli assi

### Modalità di conteggio degli assi

La schermata si adatta al numero di assi configurato in grblHAL (ricevuto tramite `ESP3DValuesIndex::axis_count`):

```mermaid
graph LR
    subgraph three["3 assi o meno"]
        A0["interruttore pos 0-2 - X / Y / Z"]
        A3["interruttore pos 3 - BLOCCO"]
    end
    subgraph four["4 assi"]
        B0["interruttore pos 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 assi o più"]
        C0["interruttore pos 0-2 - X / Y / Z"]
        C3["interruttore pos 3 - slot esteso<br/>(tocca il chip dell'asse per alternare A-B-C)"]
    end
```

La posizione di blocco (interruttore slot 3 nelle macchine con 3 assi o meno) imposta `UIManager::userSetLockState(true)`, rendendo grigi tutti gli elementi interattivi e disattivando il pulsante Play.

### Rinomina UVW (grblHAL `$376`)
`getAxisLetter(uint32_t axis_index)` legge l'observable `axis_names` (`ESP3DValuesIndex::axis_names`). Quando grblHAL riporta `"XYZUVW"`, gli assi 3/4/5 vengono chiamati U/V/W invece di A/B/C. Tutti i comandi GCode (`G38.2`, `G1`, `G10 L20`) e le etichette degli indicatori dei pin rispettano automaticamente questa denominazione.

---

## Macchina a stati della sonda

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : Play premuto (sonda collegata)
    IDLE --> FAILED : Play premuto (sonda non collegata Pn:O)

    PRE_CHECK --> SEEK : firmware_status IDLE - macchina pronta
    PRE_CHECK --> FAILED : firmware_status ALARM o ERROR

    SEEK --> RETRACT : PRB contatto 1 - contatto rilevato
    SEEK --> FAILED : PRB contatto 0 - nessun contatto o ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - ritrazione completata
    RETRACT --> FAILED : firmware_status ALARM o ERROR

    FEED --> APPLY_OFFSET : PRB contatto 1 - contatto rilevato
    FEED --> FAILED : PRB contatto 0 - nessun contatto o ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 completato
    APPLY_OFFSET --> FAILED : firmware_status ALARM o ERROR

    SEEK --> CANCELLED : Stop premuto
    RETRACT --> CANCELLED : Stop premuto
    FEED --> CANCELLED : Stop premuto
    APPLY_OFFSET --> CANCELLED : Stop premuto

    PRE_CHECK --> FAILED : timeout
    SEEK --> FAILED : timeout
    RETRACT --> FAILED : timeout
    FEED --> FAILED : timeout
    APPLY_OFFSET --> FAILED : timeout

    SUCCESS --> IDLE : Play premuto di nuovo
    FAILED --> IDLE : Play premuto di nuovo
    CANCELLED --> IDLE : Play premuto di nuovo

    SUCCESS --> [*] : Indietro premuto
    FAILED --> [*] : Indietro premuto
    CANCELLED --> [*] : Indietro premuto
    IDLE --> [*] : Indietro premuto
```

Ogni stato terminale (`SUCCESS`, `FAILED`, `CANCELLED`) imposta `ProbeResult` per la comunicazione tra schermate e aggiorna l'icona della barra di stato (`ok_b` verde / `close_b` rossa).

---

## Sequenza di sonda GCode

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as grblHAL Firmware
    participant VAL as ESP3DValues

    Note over UI: Play premuto - startProbeSequence()
    UI->>GH: "?" stato in tempo reale, priorità alta
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - da PRE_CHECK a SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - passata veloce SEEK

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - contact true - da SEEK a RETRACT
    UI->>GH: "G91 G1 Z3 F200" - RETRACT (F = velocità di avanzamento dell'utente)

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - da RETRACT a FEED
    UI->>GH: "G91 G38.2 Z-50.0 F100" - velocità di avanzamento divisa per 2

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - contatto true - da FEED ad APPLY_OFFSET
    UI->>GH: "G10 L20 P0 Z10.0" - APPLY_OFFSET

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - SUCCESS
    Note over UI: icona ok_b mostrata, ProbeResult SUCCESS memorizzato
```

### Comandi GCode per passo

| Passo | Modello GCode | Note |
|---|---|---|
| PRE_CHECK | `?` (realtime) | Inviato ad alta priorità; verifica che la macchina sia Idle prima della sonda |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | Passata di sonda veloce; modalità incrementale |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | La direzione è opposta al segno di `max_travel`; feed rate dell'utente dalla a14 (prima era un `F200` fisso) |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | Passata lenta e precisa a metà della velocità di seek |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | Imposta l'offset delle coordinate di lavoro nel punto di contatto della sonda |
| STOP | `!` (feed hold, realtime) | Alta priorità; inviato in caso di annullamento dell'utente, cambio di asse o timeout |

---

## Sicurezza e timeout

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["Calculate timeout:\n(seek + retract + feed times) x 60 x 1.5 + 5 s\nclamped to 10 s min, 300 s max"]
    TIMER["One-shot lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["Send Feed Hold (!)\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\nTimer deleted"]

    START --> CALC --> TIMER
    TIMER -->|"si attiva"| TIMEOUT
    CANCEL -->|"stop utente / cambio asse / distruzione schermata"| TIMER
```

Inoltre, la schermata **rifiuta di avviare** una sequenza di sonda quando `probe_disconnected_` è `true` (impostato da `Pn:O` nella stringa degli stati dei pin). Il pulsante Play viene anche disabilitato proattivamente in questo stato.

---

## Flusso dei dati e sottoscrizioni

```mermaid
graph TD
    subgraph Store["ESP3DValues Observable Store"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["sottoscrizioni di probeScreen"]
        FSU["on_firmware_status_update\n- transizioni della macchina a stati"]
        PSU["on_probe_status_update\n- rilevamento del contatto dal messaggio PRB"]
        ESU["on_error_status_update\n- forza FAILED in caso di errore del firmware"]
        ACU["on_axis_count_update\n- ri-inizializzazione dei parametri, ridisegno"]
        PIU["on_pins_state_update\n- indicatori dei pin e flag probe_disconnected"]
        CSU["on_connection_status_update\n- attivazione e disattivazione del blocco di sistema"]
        POSU["on_positions_update\n- visualizzazione di WPos e MPos con frequenza limitata"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"lettura diretta"| GAL["getAxisLetter()"]
```

### Throttling della visualizzazione della posizione

Gli aggiornamenti di posizione arrivano a 10 Hz (poll di stato di grblHAL). La schermata applica un **intervallo minimo di 250 ms** per gruppo (WPos e MPos in modo indipendente), con un timer di flush che scatta 300 ms dopo per applicare eventuali aggiornamenti in sospeso che erano stati limitati. WPos e MPos portano ciascuno il proprio timestamp `last_*_display_update_ms` in modo che un gruppo che supera il gate non possa affamare l'altro — entrambi i gruppi vengono inviati da un singolo report di stato di grblHAL nello stesso tick LVGL.

### Rilevamento delle modifiche allo stato dei pin

`on_pins_state_update` confronta la stringa in ingresso con l'ultimo valore noto usando `strcmp`. Se è identica, tutte le operazioni LVGL di nascondi/mostra vengono saltate. Questo evita più di 8 aggiornamenti di oggetto al secondo quando la macchina è inattiva.

---

## Ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant ROUTER as Router delle schermate
    participant NS as probeScreen::create()
    participant LVGL as LVGL Core
    participant TIMER as Timer LVGL

    ROUTER->>NS: create()
    NS->>NS: Reimposta lo stato della transizione
    NS->>NS: Sottoscrizione a ESP3DValues (firmware, sonda, errore, asse, pin, posizioni, server)
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent (4 elementi dei parametri della sonda)
    NS->>LVGL: Crea chip dell'asse, etichette di posizione, pulsanti dei parametri in griglia 2x2
    NS->>LVGL: Crea barra di stato della sonda (etichetta + spinner + icona)
    NS->>LVGL: Crea i contenitori degli indicatori dei pin (XYZ lineari + ABC P O rotativi)
    NS->>LVGL: Registra le callback degli eventi di encoder, interruttore e distruzione
    NS->>TIMER: Timer differito - nuovo FirmwareStatusComponent
    NS->>TIMER: Timer differito - nuovo ConnectionStatusComponent
    NS->>TIMER: position_flush_timer (300 ms ripetitivo)
    NS->>NS: updateAxisDisplay() - stato iniziale

    Note over NS,TIMER: Schermo attivo

    ROUTER->>NS: Pulsante Indietro o transizione
    NS->>NS: prepareForDestruction()
    NS->>NS: Annulla tutte le sottoscrizioni ESP3DValues
    NS->>NS: stopProbeSequence() se la sonda è attiva
    NS->>TIMER: Elimina probe_timeout_timer
    NS->>TIMER: Elimina position_flush_timer
    NS->>LVGL: prepareForDestruction() su tutti i componenti
    NS->>LVGL: Rimuovi le callback degli eventi di encoder e interruttori
    LVGL->>NS: LV_EVENT_DELETE viene generato - onScreenDestroy()
    NS->>NS: elimina i componenti, deregistra la schermata, elimina GenericScreen
```

Tutta la pulizia segue il pattern **prepare-then-destroy** usato in tutta la [UI Framework](ui_core.md): `prepareForDestruction()` prima annulla le sottoscrizioni e stacca gli event handler; la callback LVGL `LV_EVENT_DELETE` libera quindi la memoria. Questo impedisce che callback pendenti vengano eseguite dopo l'eliminazione dell'oggetto.

---

## Comunicazione tra schermate (API pubblica)

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

Pattern tipico del chiamante (ad es., dalla [schermata changeTool](grblhal_module_change_tool.md)):
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## Comportamento di blocco e disabilitazione

| Condizione | Effetto |
|---|---|
| `server_status != "C"` (non connesso) | `systemSetLockState(true)` — tutti gli elementi in grigio, Play disabilitato |
| Interruttore in posizione 3 su una macchina con 3 assi o meno | `userSetLockState(true)` — stesso blocco visivo |
| `probe_disconnected_` (`Pn:O` ricevuto) | pulsante Play disabilitato in modo proattivo; avvio della sonda bloccato con feedback di errore |
| Una qualsiasi delle condizioni sopra risolta | elementi riattivati, `panel_component->updateFocusVisuals()` chiamata |

Quando è bloccato, i quattro pulsanti dei parametri della sonda ricevono `LV_STATE_DISABLED` e l'opacità delle loro etichette scende al 30%. Anche le etichette delle posizioni vengono attenuate allo stesso modo. Il pulsante Back (`isLockable = false`) resta sempre attivo.

---

## Diagramma di interazione dei componenti

```mermaid
graph LR
    subgraph State["stato statico di probeScreen"]
        PM["probe_axis_values_map\nstd::map per axis index"]
        ST["current_probe_state\nProbeState enum"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - Pn:O gate"]
    end

    subgraph LVGLObj["Oggetti LVGL"]
        BTN_AXE["btnAxe - chip di asse"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns da 0 a 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels da 0 a 7"]
    end

    subgraph ChildComp["Componenti figli"]
        PANEL_C["PanelComponent\nfocus encoder, 4 elementi"]
        VBTN_C["VirtualButtonsComponent\n3 pulsanti"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b or stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - evidenziazione del bordo"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - apre inputScreen"| PARAM_BTN
```

## Decisioni di progettazione chiave

1. **Mappa dei parametri persistente per asse** — `probe_axis_values_map` non viene mai svuotata al cambio di asse. I valori predefiniti vengono inseriti solo per le nuove voci (protetto da `map::find`), preservando eventuali modifiche dell'utente tra i cambi di asse all'interno di una singola schermata.

2. **Probe a due passaggi (ricerca e poi avanzamento)** — La ricerca veloce al feed rate completo trova rapidamente il contatto approssimativo; il passaggio di avanzamento lento a `feed_rate / 2` dalla posizione ritratta garantisce una ripetibilità precisa. È la pratica di probe standard per i controller grblHAL / Grbl.

3. **Gate di sicurezza `Pn:O` specifico di grblHAL** — Il carattere `O` del pin segnala che l'ingresso del probe è aperto (disconnesso). La schermata lo rileva in `on_pins_state_update` e sia disabilita il pulsante Play sia rifiuta `startProbeSequence()`, prevenendo una condizione di falso contatto o di corsa incontrollata tipica della segnalazione estesa dei pin di grblHAL.

4. **Nessuna allocazione dinamica di memoria durante il probe** — Le stringhe dei comandi GCode vengono costruite in buffer `char cmd[128]` allocati sullo stack. `probe_axis_values_map` è la sola allocazione nell'heap e viene popolata al momento della creazione, non durante la sequenza di probe.

5. **Creazione ritardata dei componenti overlay** — `FirmwareStatusComponent` e `ConnectionStatusComponent` vengono creati tramite un timer LVGL one-shot (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) dopo il completamento del layout della schermata principale, evitando il sovraccarico del task LVGL durante il rendering iniziale.

6. **Timestamp di throttling della posizione per gruppo** — WPos e MPos hanno timestamp `last_*_display_update_ms` indipendenti. Un timestamp condiviso farebbe sì che il passaggio dal gate di un gruppo affami l'altro, poiché entrambi i gruppi vengono gestiti da un singolo report di stato grblHAL nello stesso tick LVGL.

7. **Il cambio di asse interrompe il probe attivo** — Se il selettore hardware o il selettore di asse touch cambia mentre una sequenza di probe è in esecuzione, `stopProbeSequence()` viene chiamato immediatamente (Feed Hold `!`) e lo stato passa a `FAILED` con un messaggio "asse modificato". Questo evita di eseguire il probe sull'asse sbagliato.

---

## Modifiche a14 (uguali alla schermata di probe di FluidNC)

Vedi [fluidnc_module_probe.md](fluidnc_module_probe.md) per i dettagli; sintesi:

- **Parametri memorizzati in NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, modificabili solo da questa schermata). Gli assi lineari contengono una sezione per unità di lavoro (`mm;…;in;…`); gli assi rotativi un elenco semplice. `probe_axis_values_map` è ora una cache dei valori dell'unità per cui sono stati caricati, ricaricata quando cambia l'unità di probe; le modifiche vengono scritte nella sezione dell'unità attiva. Valori predefiniti: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unità di probe:** G20/G21, oppure l'unità del report (`$13`) quando `esp3d_jog_position_unit` è attivo; gli assi rotativi mai in pollici. Ogni riga è G91 con una parola di unità quando l'unità di probe non coincide con l'unità di lavoro; dopo un probe riuscito vengono ripristinate l'unità di lavoro e la modalità di distanza lette da `[GC:]`. I valori hanno fino a 4 decimali; il feed rate ne ha 1 in in/min.
- **Ritrazione con il feed rate dell'utente** (`F[feed_rate]`) invece di un `F200` fisso, che corrispondeva a 200 in/min in G20.
- **Il timeout copre l'intera sequenza** (ricerca + ritrazione + avanzamento a metà velocità), × 1.5 + 5 s, limitato a 10–300 s (era 120 s).
- **Avvio rifiutato** quando la macchina si trova in uno stato stabile che non diventa mai Idle da solo (Hold dopo uno STOP, Alarm, Door, grblHAL Tool, errore); una macchina già Idle parte immediatamente (valore letto direttamente, ESP3DValues notifica solo alle variazioni).
- **STOP** invia un feed hold e `requestResetBeforeResume()`: il successivo `~` diventa un host purge + soft reset, quindi il movimento annullato non riprende mai ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Badge dei pulsanti di posizione: unità delle posizioni riportate e WCS attiva (aggiornati con `$G` a ogni apertura, poiché grbl / grblHAL riportano lo stato del parser solo alla connessione).

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [grblhal_module](grblhal_module.md) | Modulo principale — set di schermate, router delle schermate |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | Chiamante principale della schermata di probe per il flusso di lavoro di cambio utensile |
| [grblhal_module_files](grblhal_module_files.md) | Schermata sorella nel set di schermate grblHAL |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | `ConnectionStatusComponent` usato come overlay |
| [grbl_module_probe](grbl_module_probe.md) | Schermata di probe equivalente per il firmware grbl |
| [fluidnc_module_probe](fluidnc_module_probe.md) | Schermata di probe equivalente per il firmware FluidNC |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent` condiviso, schermata di jog, schermata di stato |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` — distribuisce tutti i comandi GCode di probe |
| [gcode_host](gcode_host.md) | Streaming, controllo del flusso, livelli di priorità `ESP3DCommandType` |
| [ui_components](ui_components.md) | `PanelComponent`, `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen` usato per la modifica numerica dei parametri di probe |
| [ui_core](ui_core.md) | `GenericScreen`, `UIManager`, `ThemeStyles` |
| [values](values.md) | Store osservabile `ESP3DValues` — tutti gli indici in sottoscrizione |


## Documenti di progettazione (repository)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
