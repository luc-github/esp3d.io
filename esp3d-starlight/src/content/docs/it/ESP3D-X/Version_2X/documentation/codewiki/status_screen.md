---
title: "Schermata di stato"
---

# Schermata di stato

**File:** `main/display/cnc/screens/status_screen.cpp`  
**Namespace:** `statusScreen`  
**Gruppo di moduli:** `cnc_shared` → `status_screen`

---

## Panoramica

La schermata di stato è la vista operativa principale della pulsantiera CNC. Presenta lo stato della macchina in tempo reale in tre aree indipendenti:

| Area | Contenuto | Controllata da |
|---|---|---|
| **Posizioni** | Display MPos/WPos a 6 assi + indicatori dei pin di limite | Interruttore hardware (o striscia del titolo touch) |
| **Azioni** | 5 sottoviste a rotazione (override, rapido, stato GC, mandrino/refrigerante, lavoro) | Potenziometro hardware (o riga di pulsanti icona) |
| **Pulsanti** | Pulsanti fisici/virtuali con due modalità di comportamento | Pulsante 1 (alterna Navigazione ↔ Controllo) |

Tutti i contenuti vengono creati una sola volta con **caricamento lazy** e vengono mostrati/nascosti per ridurre al minimo l'uso della memoria e la creazione continua di oggetti LVGL su hardware ESP32 con risorse limitate.

---

## Layout

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

## Enumerazioni

### `PositionsAreaMode`

Controlla cosa viene mostrato nell'area delle posizioni. Guidata dall'interruttore hardware a 4 posizioni (posizioni 0–3) oppure toccando la striscia del titolo nelle build solo touch (cicla 0–2; il blocco è escluso dal ciclo touch).

| Valore | Enum | Pos. interruttore | Visualizzazione |
|---|---|---|---|
| `none` | 0 | — | Sentinella iniziale; non viene ancora mostrato nulla |
| `mpos_only` | 1 | 0 | Solo MPos, font grande |
| `wpos_only` | 2 | 1 | Solo WPos, font grande |
| `mpos_and_wpos` | 3 | 2 | Entrambe le colonne, font medio |
| `locked` | 4 | 3 | Renderizzato come `mpos_and_wpos` + blocco UI attivo |

### `ButtonsAreaMode`

Cicla tramite pressione/rilascio del Button 1.

| Valore | Button 0 | Button 1 | Button 2 |
|---|---|---|---|
| `navigation` | SET (alterna modifica pannello) | SWITCH (cambia modalità) | BACK (→ schermata principale) |
| `control` | STOP (`$X`) | SWITCH (cambia modalità) | PAUSE (`!`) o RESUME (`~`) in base a `firmware_status` |

### `ActionAreaView`

Controllata dal potenziometro (0–100 % mappato in un ciclo ripetuto di 50 unità, 10 unità per vista). Le build solo touch usano invece una riga/colonna di 5 pulsanti icona.

| Valore | Indice | Intervallo potenziometro | Contenuto |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | Pulsanti override di Feed + Spindle + reset |
| `rapid_gcodes` | 1 | 10–19 % | Override Rapid (25 / 50 / 100 %) |
| `gc_status` | 2 | 20–29 % | Pulsante G5X / G2X (`G54` sopra `G21`, apre la schermata di stato GC), Feed rate, Spindle speed |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5 (spindle) + M7/M8/M9 (refrigerante) |
| `job_status` | 4 | 40–49 % | Etichetta stato job + barra di avanzamento job + barra buffer planner |
| `none` | 255 | — | Nessuna vista attiva (sentinella pre-inizializzazione) |

---

## Variabili di stato

### Stato della modalità principale

| Variabile | Tipo | Descrizione |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | Modalità di visualizzazione posizioni attiva |
| `current_buttons_mode` | `ButtonsAreaMode` | Modalità comportamentale attiva dei pulsanti |
| `current_action_view` | `ActionAreaView` | Sotto-vista azioni attiva |
| `axis_count` | `uint32_t` | Numero di assi attivi (1–6, da `ESP3DValuesIndex::axis_count`) |
| `potentiometer_value` | `int32_t` | Ultimo valore noto del potenziometro (0–100) |
| `action_area_enabled` | `bool` | Se gli elementi azione sono abilitati (false = bloccato o disconnesso) |
| `lock_state_on_entry` | `bool` | Stato di blocco dell'utente catturato all'ingresso nella schermata; ripristinato quando si lascia la posizione 3 dell'interruttore |

### Stato preset / ripresa

| Variabile | Tipo | Descrizione |
|---|---|---|
| `preset_action_view_` | `int8_t` | Vista preconfigurata da mostrare in `create()` (−1 = decide il potenziometro) |
| `preset_buttons_mode_` | `int8_t` | Modalità pulsanti preconfigurata in `create()` (−1 = navigation) |
| `potentiometer_shift_` | `int32_t` | Offset di unità calcolato applicato alle letture del potenziometro quando è attiva una vista preconfigurata |
| `resume_action_view_` | `int8_t` | Vista da ripristinare al ritorno da una schermata di input/message-box; **non** viene reimpostata da `prepareForDestruction()`, così sopravvive al ciclo destroy/recreate |

### Stato dell'ottimizzazione della visualizzazione

| Variabile | Descrizione |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | Timestamp di throttle separati per i gruppi WPos e MPos (minimo 250 ms) |
| `wpos_update_pending` / `mpos_update_pending` | Flag di flush: impostati quando un gruppo viene sottoposto a throttle; azzerati dal timer di flush |
| `position_flush_timer` | Timer one-shot da 300 ms che svuota gli aggiornamenti di posizione in sospeso |
| `last_planner_display_update_ms` | Timestamp di throttle per la barra buffer planner (minimo 500 ms) |
| `last_known_pin_states[8]` | Stringa degli stati dei pin vista per ultima; salta le chiamate di stile LVGL quando non cambia |

---

## Strutture dati principali

### `InputScreenContext`

Contiene le stringhe e l'intervallo per la schermata di input numerico (feed rate, velocità spindle). L'uso di una struct evita più temporanei `std::string` allocati nell'heap nei percorsi critici.

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

Mappa un `ActionAreaView` agli ID degli elementi del pannello che gli appartengono, usato da `enableView()` e `enableAllActionItems()` per abilitare/disabilitare in blocco gli elementi del pannello senza istruzioni `switch` specifiche per la vista.

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## Ciclo di vita della schermata

```mermaid
flowchart TD
    A["setInitialState() (facoltativo)"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← timer 100 ms"]
    K --> L[["Schermata attiva"]]
    L --> M["Interazione dell'utente / aggiornamenti dei valori"]
    M --> N{"Uscire dalla schermata?"}
    N -- "Button 2 / msg-box / input" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["elimina i componenti, azzera le variabili statiche"]
```

### `create()` — punto di ingresso

1. Reimposta lo stato di tutte le protezioni di transizione.
2. Crea `GenericScreen` (contenitore, pulsanti virtuali, oggetto schermata).
3. Crea le etichette del titolo (`MPos` / `WPos` / doppia).
4. Crea i contenitori dell'area delle posizioni e dell'area delle azioni più la riga della barra di avanzamento del potenziometro / icone.
5. Crea `PanelComponent` (navigazione degli elementi con focus).
6. Chiama `createPositionsContentsArea()` — inizializza gli array di puntatori delle etichette a `nullptr`; le etichette effettive sono create in modo lazy.
7. Chiama `createActionAreaViews()` — registra i contenitori delle viste ma non li popola; le viste sono lazy.
8. `initializeEventHandlers()` — registra gli eventi LVGL di interruttore, potenziometro ed encoder; si sottoscrive a tutte le `ESP3DValues`.
9. `performInitialSetup()` — legge il numero iniziale di assi, le posizioni del potenziometro e degli interruttori, applica eventuali `preset_action_view_` / `preset_buttons_mode_`, chiama `showPositionsMode()` e la prima `showActionView()`.
10. `createDeferredComponents()` — pianifica un timer di 100 ms che crea `FirmwareStatusComponent` e `ConnectionStatusComponent`.
11. Registra `onScreenDestroy` su `LV_EVENT_DELETE`.
12. Applica la rotazione del display.

### `prepareForDestruction()`

Chiamata una volta prima che l'albero degli oggetti LVGL venga eliminato. Si protegge tramite i flag `cleanup_executed_` / `is_prepared_for_destruction_`.

- Reimposta `preset_action_view_`, `preset_buttons_mode_`, `potentiometer_shift_`, `last_active_override_item_id_`.
- Rimuove le callback degli eventi LVGL dalla schermata attiva.
- Chiama `prepareForDestruction()` su `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent` e `GenericScreen`.
- Annulla tutte le sottoscrizioni a `ESP3DValues`.
- Elimina `position_flush_timer` e `deferred_components_timer` se sono ancora attivi.

### `onScreenDestroy()` — `LV_EVENT_DELETE`

Pulizia d'emergenza se `prepareForDestruction()` non è già stata chiamata. Poi:

- Elimina `panel_component`, `firmware_status_component`, `connection_status_component`.
- Deregistra la schermata da `UIManager`.
- Elimina `status_screen_obj_instance`.
- Reimposta tutti i puntatori statici e le variabili di valore ai valori predefiniti sicuri.

---

## Caricamento lazy — area delle posizioni

Le etichette **non** vengono create durante la costruzione della schermata. `createPositionsContentsArea()` azzera soltanto gli array di puntatori. `showPositionsMode()` crea, alla prima chiamata, gli oggetti etichetta necessari per la modalità richiesta, poi li riutilizza nelle chiamate successive.

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["Nascondi tutte le etichette esistenti"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["Per ogni asse attivo"]
    Loop --> Check{"L'etichetta esiste?"}
    Check -- No --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["Imposta pos + mostra"]
    Check -- Sì --> Show
    Show --> PinCheck{"L'indicatore del pin esiste?"}
    PinCheck -- No --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["Imposta pos + mostra"]
    PinCheck -- Sì --> ShowPin
    ShowPin --> NextAxis["Asse successivo"]
```

### Set di etichette per modalità doppia o singola

| Modalità | Etichetta lettera asse | Etichetta valore | Extra |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]` (carattere grande) | `position_axis_labels[i]` (carattere grande) | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]` (carattere medio) | `position_mpos_labels[i]` + `position_wpos_labels[i]` (carattere medio ciascuno) | Colonna WPos a `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## Caricamento lazy — Action Views

`showActionView()` crea gli oggetti LVGL di una vista la prima volta che viene richiesta, poi nasconde/mostra il contenitore nelle commutazioni successive.

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"view == current_action_view?"}
    Guard -- Sì --> Return["return (no-op)"]
    Guard -- No --> DisableOld["enableView(old_view, false)\nNascondi il contenitore precedente"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"Contenitore popolato?"}
    Lazy -- No --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\nMostra il contenitore\nPanel: setFocusedItem()"]
    Lazy -- Sì --> EnableNew
    EnableNew --> ReApplyLock{"action_area_enabled == false?"}
    ReApplyLock -- Sì --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- No --> Done["Fatto"]
    Disable --> Done
```

## Gestione dell'input hardware

### Switch → `switch_event_cb`

Riceve `LV_EVENT_SWITCH_PRESSED` con un `control_event_t` che contiene `btn_id` (0–3).

| btn_id | PositionsAreaMode | Note |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | Forza `userSetLockState(true)`; ripristina `lock_state_on_entry` all'uscita |

Le transizioni di blocco/sblocco attivano `updateActionAreaState()`, che abilita o disabilita tutti gli elementi del pannello e i pulsanti virtuali.

### Potenziometro → `potentiometer_event_cb`

Riceve `LV_EVENT_POTENTIOMETER_CHANGED` con `steps` (0–100). Lo associa a una vista tramite `mapPotentiometerToView()` (ciclo ripetuto di 50 unità, 10 unità per vista). Chiama `showActionView()` a ogni cambio di vista; aggiorna sempre la barra di avanzamento.

**Emulazione del potenziometro solo touch:** una riga (verticale) o una colonna (orizzontale) di 5 pulsanti icona (`pot_view_selector`) sostituisce la barra di avanzamento. Ogni pulsante seleziona direttamente la vista corrispondente sintetizzando un evento `LV_EVENT_POTENTIOMETER_CHANGED` e sopprimendo i beep intermedi.

### Encoder → `encoder_event_handler`

Inoltra `LV_EVENT_KEY` a `PanelComponent::handleEncoderEvent()`. Chiama `updateMCodeButtonsState()` dopo ogni passo per mantenere i colori dei pulsanti dei codici M allineati alla posizione del focus.

**Emulazione dell'encoder solo touch:** quando `encoder_emulation_active_` è true, il Pulsante 1 emette un passo `+1` e il Pulsante 2 emette un passo `−1` tramite `VirtualButtonsComponent::emitEncoderStep()`. La riga delle icone del potenziometro viene nascosta durante la modifica tramite `ShowEncoderControls()`.

### Pulsante 0 — SET / STOP

| Modalità | Azione al rilascio |
|---|---|
| `navigation` | Alterna `PanelComponent` tra `PANEL_NAVIGATION_MODE` e `PANEL_EDITING_MODE`; mostra/nasconde i controlli dell'encoder |
| `control` | Invia `$X` (sblocco allarme) |

### Pulsante 1 — SWITCH (sempre)

Pressione/rilascio: fa avanzare `current_buttons_mode` modulo 2, chiama `updateButtonsArea()`. In modalità di emulazione dell'encoder touch: la pressione emette un passo encoder `+1`.

### Pulsante 2 — BACK / PAUSE-RESUME

| Modalità | Azione al rilascio |
|---|---|
| `navigation` | Naviga a `RETURN_SCREEN` (principale) tramite la macro `ESP3D_TRANSITION_START` |
| `control` | Se `firmware_status` inizia con `"HOLD"`: invia `GRBL_RT_CYCLE_START`; altrimenti invia `GRBL_RT_FEED_HOLD` con priorità alta |

---

## Eventi del pannello — `onPanelEvent`

`PanelComponent` fornisce quattro tipi di callback:

| Tipo | Significato | Azione tipica |
|---|---|---|
| `ON_FOCUS` | L'encoder ha spostato il focus su questo elemento | Disattiva l'elemento precedente, riporta il pannello a `NAVIGATION_MODE`, chiama `ShowEncoderControls(false)` |
| `ON_ACTIVE` | L'elemento è entrato in modalità di modifica | Evidenzia il pulsante, chiama `ShowEncoderControls(true)` (override, WCS) oppure invia subito il G-code (pulsanti rapid, codici M, ripristino) |
| `ON_CHANGE` | Passo dell'encoder mentre si è in modalità di modifica | Invia un byte G-code realtime (passo dell'override di avanzamento/mandrino, aggiornamento dell'anteprima WCS) |
| `ON_STANDBY` | L'elemento ha lasciato la modalità di modifica | Disattiva il pulsante, chiama `ShowEncoderControls(false)`, invia il comando WCS finale se è cambiato |

### WCS / unità: la schermata di stato GC (a14)

Il selettore WCS è stato spostato fuori dalla schermata di stato. Il pulsante G5X / G2X della vista `gc_status` (due righe: WCS attivo sopra l'unità di lavoro, ad esempio `G54` / `G21`, che occupa la colonna sinistra) apre la **schermata di stato GC** (`gcStateScreen`, `main/display/cnc/screens/gc_state_screen.cpp/.h`, tipo di schermata `gc_state`). Il pulsante resta raggiungibile anche quando la vista è disabilitata, poiché la schermata protegge le proprie modifiche. Flusso UX: [gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md).

Schermata di stato GC:

- Mostra il report dello stato del parser (`[GC:…]`, valore `parser_state`), in sola lettura.
- **Pulsante G5X:** modificato come il vecchio elemento WCS della schermata di stato: attivazione → l'encoder / le frecce scorrono G54…G59 (`nextWcs()`, con ritorno all'inizio; un valore esteso `G59.x` o sconosciuto riparte da G54 / G59) → la disattivazione lo invia, solo se è cambiato ed è ancora consentito. Il pulsante mostra il WCS che invierà (G54 attivo → `G55`).
- **Pulsante unità:** cambia insieme l'unità di lavoro **e** l'unità del report, senza conferma: mm = `G21` + `$13=0` (`$report_inches=false` su FluidNC), in = `G20` + `$13=1` (`$report_inches=true`); il riferimento è l'unità del report, non G20/G21. L'unità del report viene riletta successivamente. L'impostazione persiste su grbl / grblHAL (`$13` in EEPROM), solo in RAM su FluidNC. Il pulsante mostra l'altra unità del report.
- Entrambi i pulsanti sono abilitati solo quando la macchina è Idle, connessa (salvo `NO_CONNECTION_LOCK`), sbloccata e nessun lavoro è in esecuzione o in pausa (`canChangeModalState()`, condiviso con il pulsante WCS della schermata di jog).
- `sendModalCommand(cmd)` invia il comando modale, poi richiede di nuovo lo stato del parser (`$G`) dove il firmware non invia esso stesso `[GC:]` (FluidNC lo fa); in caso di errore emette un beep di errore e restituisce false. `unitCode(parser_state)` restituisce `G20` o `G21` (vince l'ultima corrispondenza, predefinito `G21`).

### Unità di posizione (`position_unit.h`, a14)

Etichette piccole `mm` / `in` sono posizionate subito dopo i titoli MPos / WPos (`updatePositionUnitLabels()`): l'unità delle posizioni nel report di stato (`report_unit`, da `$13` / `report_inches`), **non** G20/G21. `positionUnitText(rotary)` (gradi per un asse rotativo) e `parserStateHasWord()` sono condivise dalle schermate di stato, jog, sonda e cambio utensile, che le usano anche per il badge del WCS attivo.

---

## Comandi G-code inviati

| Azione | Comando | Priorità |
|---|---|---|
| Override dell'avanzamento +10 % | `GRBL_RT_FEED_INC_10` | alta |
| Override dell'avanzamento −10 % | `GRBL_RT_FEED_DEC_10` | alta |
| Ripristino dell'override dell'avanzamento | `GRBL_RT_FEED_100_PERCENT` | normale |
| Override del mandrino +10 % | `GRBL_RT_SPINDLE_INC_10` | alta |
| Override del mandrino −10 % | `GRBL_RT_SPINDLE_DEC_10` | alta |
| Ripristino dell'override del mandrino | `GRBL_RT_SPINDLE_100_PERCENT` | alta |
| Rapid 25 % | `GRBL_RT_RAPID_25_PERCENT` | normale |
| Rapid 50 % | `GRBL_RT_RAPID_50_PERCENT` | normale |
| Rapid 100 % | `GRBL_RT_RAPID_100_PERCENT` | alta |
| Mandrino in senso orario | `M3` | normale |
| Mandrino in senso antiorario | `M4` | normale |
| Mandrino spento | `M5` | normale |
| Toggle nebulizzazione refrigerante | `GRBL_RT_COOLANT_MIST_TOGGLE` | alta |
| Toggle liquido refrigerante | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | alta |
| Entrambi i refrigeranti spenti (M9) | toggle nebulizzazione + toggle liquido | alta × 2 |
| Richiesta di stato | `GRBL_RT_STATUS_REPORT` | normale |
| Sblocco allarme | `$X` | normale |
| Feed hold (pausa) | `GRBL_RT_FEED_HOLD` | alta |
| Avvio ciclo (ripresa) | `GRBL_RT_CYCLE_START` | normale |
| Selezione WCS | `G54`…`G59` (dalla schermata di stato GC) | normale |
| Velocità di avanzamento | `F<value>`, digitato e mostrato nell'unità di lavoro; un valore invariato non viene inviato (a14) | normale |
| Velocità del mandrino | `S<value>` | normale |
| Aggiornamento dello stato del parser | `$G` dopo F / S (non su FluidNC, che invia `[GC:]` alle variazioni di S / F) | normale |
| STOP | interrompe l'alimentazione dello stream dell'host, poi soft reset `0x18` (svuota il planner) | alta |

---

## Sottoscrizioni dei valori

Tutte le sottoscrizioni sono registrate in `initializeEventHandlers()` e rimosse in `prepareForDestruction()`.

```mermaid
flowchart LR
    subgraph "Sottoscrizioni ESP3DValues"
        AX["axis_count"]
        BB["buffer_blocks"]
        SS["server_status"]
        PS["pin_states"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["feed_override"]
        RO["rapid_override"]
        SO["spindle_override"]
        FR["feed_rate"]
        SPD["spindle_speed"]
        PAR["parser_state"]
        JS["job_status"]
        JP["job_progress"]
        FS["firmware_status"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### Dettagli sul comportamento delle callback

| Callback | Comportamento principale |
|---|---|
| `on_axis_count_update` | Limita l'intervallo a 1–6; chiama `updatePositionsAreaMode()` che riesegue `showPositionsMode()` |
| `on_positions_update` | **Con throttle**: 250 ms per gruppo (WPos/MPos tracciati separatamente). Gli aggiornamenti in sospeso vengono inviati da `position_flush_timer`. Aggiorna `lv_label_set_text()` solo sulle etichette già visibili; le modifiche al layout sono rimandate ai percorsi di cambio modalità. |
| `on_pins_state_update` | **Rilevamento delle modifiche**: confronta con `last_known_pin_states`; salta tutte le operazioni di stile LVGL se la stringa è identica. Viene emesso fino a 10 Hz dal polling dello stato CNC; il rilevamento delle modifiche evita chiamate `lv_obj_set_style_*` ridondanti. |
| `on_connection_status_update` | Mappa `"C"` → `systemSetLockState(false)`; qualsiasi altro valore → `systemSetLockState(true)`. Chiama `updateActionAreaState()`. |
| `on_overrides_update` | Instrada in base a `ESP3DValuesIndex`: aggiorna il testo di `feed_override_item_id` (`F: X%`), il testo di `spindle_override_item_id` (`S: X%`), `rapid_override_label`, `feed_value_label` o `spindle_value_label`. |
| `on_parser_state_update` | Estrae WCS (`extractWCS`), avanzamento (valore `F`), mandrino (valore `S`); aggiorna le etichette corrispondenti; chiama `updateMCodeButtonsState()`. |
| `on_job_status_update` | Aggiorna il testo di `job_status_label`. |
| `on_job_progress_update` | Aggiorna il testo di `job_progress_label` e il valore di `job_progress_bar` con animazione. |
| `on_planner_buffer_update` | **Con throttle**: 500 ms. Imposta il valore di `planner_progress_bar`; chiama `updatePlannerProgressBarStyle()` per colorare la barra di verde/arancione/rosso (≥73 % → verde, ≥40 % → arancione, <40 % → rosso). |
| `on_firmware_status_update` | Se `current_buttons_mode == control`, chiama `updateButtonsArea()` per alternare l'icona del pulsante 2 tra PAUSE e RESUME. |

---

## Area azioni — logica di abilitazione / disabilitazione

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- Sì --> Disable
    L1 -- No --> L2{"server_status == 'C'?\n(saltato se NO_CONNECTION_LOCK)"}
    L2 -- No --> Disable
    L2 -- Sì --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"action_area_enabled cambiato?"}
    Enable --> Changed
    Changed -- No --> NoOp["no-op"]
    Changed -- Sì --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["panel_component->disableItem() per tutti gli elementi della vista"]
    Apply --> VButtons["VirtualButtonsComponent: aggiornati i pulsanti con il flag enabled"]
    Apply --> LVState["lv_obj_add/clear_state(LV_STATE_DISABLED) sui pulsanti di azione"]
```

Il pulsante G5X / G2X viene sempre riattivato dopo la disattivazione in blocco: apre solo la schermata di stato GC, le cui modifiche sono protette lì.

**Regole contestuali dei pulsanti (a14):**

- OK (SET): disattivato nella vista di stato del lavoro (lì non c'è alcun elemento modificabile); la modalità di modifica viene abbandonata prima, così l'utente può sempre uscirne.
- STOP: abilitato solo mentre la macchina si muove o è in pausa, oppure mentre un lavoro è in streaming (un lavoro in streaming dall'host può trovarsi tra un report di stato e l'altro mentre il firmware segnala ancora IDLE); dipende anche dallo stato del lavoro.
- PAUSA / RIPRESA: feed hold in RUN / JOG, avvio del ciclo in HOLD.
- L'abilitazione si applica solo alla vista visibile: le viste nascoste restano disattivate, altrimenti l'encoder navigerebbe verso elementi invisibili. Quando la disattivazione fa perdere il focus al pannello, viene restituito al primo elemento abilitato della vista visibile.
- Le tabelle vista → id elemento vengono azzerate per istanza (id obsoleti potrebbero coincidere con gli elementi del pannello dell'istanza successiva).

**Visualizzazione dell'avanzamento e del mandrino (a14):** F viene digitato e mostrato nell'unità di lavoro (G20/G21), come gli avanzamenti del jog; la F di `[GC:]` viene convertita per la visualizzazione quando il firmware la segnala in un'altra unità (FluidNC segnala sempre mm/min: `F254` per `F10` in G20). Confermare un valore invariato (eventualmente arrotondato) non invia nulla, quindi l'avanzamento programmato non viene mai alterato. `r` = reale (report di stato `FS:`), `s` = impostato (stato del parser).

**Ripristino della vista e del focus (a14):** uscendo verso un campo di input o una casella di messaggio viene ricordata la vista corrente e l'elemento con il focus (gli id degli elementi cambiano alla ricreazione); entrambi vengono ripristinati alla fine di `create()`.

---

## Colori dei pulsanti M-Code

La vista 3 (`spindle_coolant`) mostra i pulsanti M3/M4/M5 e M7/M8/M9. Il loro colore di sfondo riflette lo stato corrente della macchina ricavato da `ESP3DValuesIndex::parser_state` tramite `esp3dGcodeHandler.parseMCodes()`.

| Stato | Sfondo | Colore icona |
|---|---|---|
| Attivo | `ESP3D_ACCENT_ACTIVE_COLOR` | token `text_on_active` |
| Disattivo | `ESP3D_SCREEN_BACKGROUND_COLOR` | token `text_primary` |

Regole predefinite quando lo stato del parser è ambiguo:
- Nessun M-code del mandrino segnalato → M5 mostrato come attivo.
- Nessun M-code del refrigerante segnalato → M9 mostrato come attivo.
- M7 e M8 possono coesistere; M9 esclude entrambi.

`updateMCodeButtonsState()` viene chiamata da `on_parser_state_update`, `encoder_event_handler`, `showActionView()` ed `enableAllActionItems()`.

---

## Dettaglio della mappatura del potenziometro

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` viene calcolato in `performInitialSetup()` come segue:

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

così che la posizione di riposo fisica del potenziometro corrisponda alla vista predefinita senza costringere l'utente a ruotare la manopola.

---

## Sicurezza delle transizioni tra schermate

Le transizioni tra schermate seguono la catena di macro dell'intero progetto `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` (vedi [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)):

1. `cleanup_timer_cb` viene eseguita dopo `ESP3D_TRANSITION_SCREEN_DELAY_MS`: chiama `prepareForDestruction()` e pianifica `transition_timer`.
2. `transition_timer_cb` viene eseguita dopo il secondo ritardo: chiama `createScreen()` sulla schermata di destinazione.
3. `onScreenDestroy` viene eseguita quando LVGL distrugge l'albero degli oggetti della vecchia schermata.

Le protezioni `is_prepared_for_destruction_` e `cleanup_executed_` impediscono una doppia pulizia se l'utente innesca una seconda transizione prima che il primo timer venga eseguita.

Quando la schermata lascia il posto a una schermata di input o di messaggistica, `resume_action_view_` viene impostata su `current_action_view` prima di chiamare `prepareForDestruction()`. Durante la ricreazione, `performInitialSetup()` legge `resume_action_view_` e la converte in `preset_action_view_` così che la stessa vista venga ripristinata automaticamente.

---

## Creazione differita dei componenti

`createDeferredComponents()` pianifica un `lv_timer` one-shot a `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` (100 ms) per creare:

- `FirmwareStatusComponent` — overlay nell'angolo in alto a sinistra; mostra la stringa di stato del firmware. Vedi [firmware_status.md](firmware_status.md).
- `ConnectionStatusComponent` — overlay nell'angolo in alto a destra; mostra lo stato del trasporto/del server. Vedi [grbl_module_connection_status.md](grbl_module_connection_status.md).

L'handle del timer viene salvato in `deferred_components_timer` così che `prepareForDestruction()` possa annullarlo se la schermata viene distrutta prima che il timer venga eseguita (ad es. navigazione rapida).

---

## API pubblica

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

Preconfigura la vista e la modalità dei pulsanti che `create()` applicherà. Deve essere chiamata prima di `create()`. Passa −1 a uno dei due parametri per usare i valori predefiniti (vista guidata dal potenziometro, modalità di navigazione).

| Parametro | Tipo | Predefinito | Descrizione |
|---|---|---|---|
| `view` | `ActionView` (corrisponde a `ActionAreaView`) | −1 | Vista da mostrare all'ingresso nella schermata |
| `buttons_mode` | `ButtonsMode` (corrisponde a `ButtonsAreaMode`) | −1 | Modalità dei pulsanti all'ingresso |

Chiamato da `main_screen.cpp` quando avvia la schermata di stato da un contesto specifico (ad es. un lavoro in esecuzione → vista `job_status` in modalità `control`).

### `create()`

Crea e attiva la schermata di stato. Genera `std::runtime_error` in caso di errori critici di allocazione (contenitore della schermata, componente del pannello). Gli errori non critici (componenti di stato del firmware/della connessione) vengono registrati ma non interrompono la creazione.

---

## Risoluzione della lettera dell'asse

`axisLetterAt(uint32_t i)` risolve la lettera visualizzata per l'indice di asse `i`:

1. Legge `ESP3DValuesIndex::axis_names` (popolato dalla risposta UVW di grblHAL `$376`).
2. Usa `"XYZABC"` come alternativa se non impostato (FluidNC, grblHAL con ≤3 assi).

Anche l'abbinamento degli stati dei pin in `updatePinsStates()` usa `axisLetterAt()` per abbinare correttamente i report `|Pn:` di grblHAL agli assi UVW rinominati.

---

## Compilazione condizionale

| Flag funzionalità | Quando OFF | Quando ON |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Nessun encoder fisico; emulazione dell'encoder tramite i pulsanti 1/2 durante la modifica | Gli eventi dell'encoder fisico vengono instradati tramite `encoder_event_handler` |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Nessun potenziometro fisico; 5 pulsanti-icona sostituiscono la barra di avanzamento per la selezione della vista | I `steps` del potenziometro guidano `mapPotentiometerToView()` + barra di avanzamento |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Nessun interruttore fisico; la striscia del titolo diventa un pulsante touch che cicla `mpos_only` → `wpos_only` → `mpos_and_wpos` | L'interruttore a 4 posizioni guida direttamente `PositionsAreaMode` |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` blocca l'area delle azioni quando non c'è connessione | Lo stato dell'area delle azioni è indipendente dallo stato della connessione |

---

## Vincoli di prestazioni di LVGL

In linea con i vincoli LVGL dell'intero progetto (single-thread su Core 1):

| Tecnica | Dove viene applicata |
|---|---|
| **Callback limitate** | `on_positions_update` (250 ms, timestamp separati per WPos/MPos); `on_planner_buffer_update` (500 ms) |
| **Timer di flush** | `position_flush_timer` (one-shot da 300 ms) esaurisce gli aggiornamenti di posizione in sospeso che erano stati limitati |
| **Rilevamento delle modifiche** | `on_pins_state_update` — salta tutte le chiamate `lv_obj_set_style_*` quando la stringa dei pin è identica |
| **Creazione pigra degli oggetti** | Le etichette delle posizioni e i contenitori della vista delle azioni vengono creati solo al primo utilizzo |
| **Mostra/nascondi invece di crea/elimina** | Tutti i set di etichette delle posizioni e tutti e 5 i contenitori delle viste vengono nascosti, non distrutti, al cambio di modalità/vista |
| **Componenti pesanti differiti** | `FirmwareStatusComponent` e `ConnectionStatusComponent` creati 100 ms dopo la creazione della schermata |
| **Soppressione dei suoni** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` racchiude le sequenze di cambio vista che altrimenti innescherebbero più bip sovrapposti |

---

## Dipendenze

| Componente | Ruolo | Riferimento |
|---|---|---|
| `GenericScreen` | Contenitore di base della schermata + pulsanti virtuali | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | Navigazione degli elementi focalizzabili + invio all'encoder | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | Overlay di stato in alto a sinistra | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | Overlay della connessione in alto a destra | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | Gestione dei pulsanti fisici/virtuali + emulazione di interruttore/potenziometro | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | Modale di input numerico/testuale (velocità di avanzamento, velocità del mandrino) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | Modale di informazioni/conferma (informazioni GC) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | Sistema osservabile — tutto lo stato della CNC | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | Invio G-code + helper del parser (`parseMCodes`, `extractValue`, `extractWCS`) | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | Token del tema, stato di blocco, registrazione delle schermate | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | Traduzione delle etichette | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## Documenti di progetto (repository)

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
