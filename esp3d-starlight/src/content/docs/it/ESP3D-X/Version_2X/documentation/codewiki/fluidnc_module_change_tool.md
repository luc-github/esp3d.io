---
title: "Modulo FluidNC — schermata di cambio utensile"
---

# Modulo FluidNC — schermata di cambio utensile

La **schermata di cambio utensile** è l'interfaccia specifica di FluidNC per gestire i cambi utensile della CNC dalla pulsantiera. Prevede due modalità di funzionamento: un cambio utensile motorizzato completo tramite la macro `atc_manual` di FluidNC (`M6T`) e una registrazione immediata dell'utensile in posizione (`M61Q`), oltre a letture in tempo reale della posizione della macchina e del pezzo e a un flusso facoltativo di sondaggio dopo il cambio.

---

## Indice

1. [Panoramica del modulo](#panoramica-del-modulo)
2. [Posizione nell'architettura](#posizione-nellarchitettura)
3. [Astrazioni principali](#astrazioni-principali)
   - [Macchina a stati del cambio utensile](#macchina-a-stati-del-cambio-utensile)
   - [Modalità di cambio utensile](#modalità-di-cambio-utensile)
   - [Elementi del pannello](#elementi-del-pannello)
4. [Architettura dei componenti](#architettura-dei-componenti)
5. [Flusso di dati e sottoscrizioni dei valori](#flusso-di-dati-e-sottoscrizioni-ai-valori)
6. [Visualizzazione della posizione e throttle](#visualizzazione-della-posizione-e-throttle)
7. [Modello di interazione dell'utente](#modello-di-interazione-con-lutente)
   - [Pulsanti virtuali](#pulsanti-virtuali)
   - [Interazione dell'encoder del pannello](#interazione-dellencoder-del-pannello)
   - [Flusso del prompt di sondaggio](#flusso-della-richiesta-di-sonda)
8. [Ciclo di vita della schermata](#ciclo-di-vita-della-schermata)
9. [Sicurezza della memoria](#sicurezza-della-memoria)
10. [Costanti principali e timeout](#costanti-e-timeout-principali)
11. [Dipendenze](#dipendenze)

---

## Panoramica del modulo

| Proprietà | Valore |
|---|---|
| **File** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **Namespace** | `changeToolScreen` |
| **API pubblica** | `changeToolScreen::create()` |
| **Schermata restituita** | `ESP3DScreenType::main` |
| **Firmware di destinazione** | Solo FluidNC |

La schermata è un'implementazione **specifica di FluidNC**. Schermate equivalenti per i firmware grbl e grblHAL si trovano nei rispettivi moduli fratelli. Tutte e tre condividono l'infrastruttura comune della CNC descritta in [cnc_shared.md](cnc_shared.md).

---

## Posizione nell'architettura

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

La schermata viene raggiunta da `main_screen.cpp` (vedi [cnc_shared.md](cnc_shared.md) — navigation_screens) tramite `createScreen(ESP3DScreenType::change_tool)`.

---

## Astrazioni principali

### Macchina a stati del cambio utensile

La schermata possiede un enum locale `ToolChangeState` che gestisce tutti gli aggiornamenti dell'interfaccia, gli stati dei pulsanti e l'invio del GCode. La macchina a stati avanza esclusivamente tramite le callback di stato del firmware e le azioni dell'utente, mai tramite polling.

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**Percorso di recupero**: quando `last_firmware_state` conteneva `HOLD` o `error` e il firmware passa a `IDLE`, qualsiasi stato `FAILED` o `CANCELLED` viene ripristinato automaticamente a `IDLE` (o di nuovo a `FAILED` se l'utensile di destinazione è uguale a quello corrente in modalità CHANGE).

**Gestione del timeout**: se il timeout di 60 secondi scatta mentre il firmware è ancora occupato, `pending_timeout_revert` viene impostato e lo stato FAILED viene applicato alla callback di stato del firmware successiva invece che immediatamente, per evitare una race condition tra il comando di ripristino ed eventuali cambi di stato del firmware in corso.

---

### Modalità di cambio utensile

| Modalità | GCode inviato | Comportamento di FluidNC | Movimento |
|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<num>` | Registra il numero dell'utensile solo nello stato del parser | Nessuno |
| **CHANGE** (`M6T`) | `M6T<num>` | Attiva la macro `atc_manual`: si sposta alla posizione di cambio, mette in pausa in HOLD, riprende dopo la conferma dell'utente, esegue la sonda con ETS | Sì |

L'etichetta del pulsante di modalità riflette la modalità attiva:
- **Modalità SET**: l'etichetta mostra `M61Q`
- **Modalità CHANGE**: l'etichetta mostra `TX >` dove `X` è il numero dell'utensile corrente

Toccando il pulsante di modalità (o premendo il pulsante 0 mentre la modalità è evidenziata) si passa istantaneamente da una modalità all'altra. L'alternanza è sempre ad azione immediata: non entra mai nella modalità di modifica dell'encoder.

---

### Elementi del pannello

Il pannello interattivo contiene esattamente due elementi gestiti da `PanelComponent`:

| Costante | variabile `panel_id` | Widget | Azione |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | Alterna la modalità SET / CHANGE |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | Seleziona l'utensile di destinazione (0–255) |

Entrambi gli elementi sono disabilitati ogni volta che lo stato non è modificabile (`MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING`) o mentre `awaiting_probe_decision` è true.

---

## Architettura dei componenti

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### Gruppi di variabili statiche

Tutto lo stato dell'interfaccia è contenuto in variabili statiche di livello file (schermata a istanza singola):

| Gruppo | Variabili principali |
|---|---|
| Istanze di schermata/componente | `screen_instance`, `panel_component`, `firmware_status_component`, `connection_status_component` |
| Tracciamento dello stato | `current_state`, `current_mode`, `current_tool`, `target_tool`, `previous_tool`, `saved_target_tool` |
| Tracciamento del firmware | `last_firmware_state`, `pending_timeout_revert` |
| Flusso della sonda | `awaiting_probe_decision`, `returning_from_probe` |
| Throttle della posizione | `last_wpos_display_update_ms`, `last_mpos_display_update_ms`, `wpos_update_pending`, `mpos_update_pending` |
| Timer | `timeout_timer`, `position_flush_timer`, `transition_timer`, `cleanup_timer` |

---

## Flusso di dati e sottoscrizioni ai valori

La schermata si sottoscrive a 8 indici nell'observable store [ESP3DValues](Core_Platform_and_Infrastructure.md) durante `create()` e si disiscrive in `prepareForDestruction()`.

| Indice | Callback | Effetto |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Estrae il valore `T` → aggiorna `current_tool` (solo negli stati modificabili) |
| `firmware_status` | `on_firmware_status_update` | Gestisce l'intera macchina a stati |
| `position_wx/wy/wz` | `on_positions_update` (WPos) | Aggiorna le etichette WPos con throttle di 250 ms |
| `position_mx/my/mz` | `on_positions_update` (MPos) | Aggiorna le etichette MPos con throttle di 250 ms |
| `server_status` | `on_connection_status_update` | Solo log (nessuna azione nell'interfaccia) |

### `on_firmware_status_update` — Logica di transizione

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` — Estrazione dell'utensile

La funzione helper `extract_tool_from_parser_state()` chiama `esp3dGcodeHandler.extractValue(str, 'T')` per analizzare il campo `T` dalla stringa di stato del parser GCode di FluidNC (ad es. `"G0 G54 G17 T2 F0 S0"`). Il risultato aggiorna `current_tool` solo quando la schermata si trova in uno stato modificabile.

---

## Visualizzazione della posizione e throttle

La visualizzazione della posizione mostra la posizione macchina (MPos) e la posizione di lavoro (WPos) per X, Y, Z simultaneamente. Poiché il firmware emette tutti e sei gli assi in rapida successione all'interno di un singolo ciclo di report di stato, un throttle a due livelli evita aggiornamenti eccessivi delle etichette LVGL.

**Livello 1 — gate per callback (250 ms)**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**Livello 2 — timer di flush (300 ms)**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**Perché timestamp e flag separati per gruppo**: `handle()` distribuisce tutte le callback di posizione derivanti da un singolo report di stato nello stesso tick LVGL. Un timestamp condiviso permetterebbe al passaggio di WPos di azzerare il gate per MPos, lasciando un gruppo senza aggiornamenti. Uno stato separato per gruppo garantisce che ognuno progredisca in modo indipendente.

**Perché leggere dallo store anziché dal valore della callback**: quando la prima callback di un gruppo supera il gate del throttle, le altre due assi di quel gruppo risulterebbero bloccate. Rileggere da `esp3dXValues.get_value()` all'interno della callback che passa garantisce che tutte e tre le etichette vengano aggiornate in modo atomico a partire dagli ultimi valori memorizzati.

---

## Modello di interazione con l'utente

### Pulsanti virtuali

La configurazione dei pulsanti è dinamica: cambia a ogni chiamata di `setToolChangeState()` e `updateVirtualButtons()`:

| Stato | Pulsante 0 | Pulsante 1 | Pulsante 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` abilitato | `change_b` abilitato (se op valida) | `back_b` abilitato |
| MOVING\_TO\_CHANGE / PROBING | disabilitato | `stop_b` abilitato (CANCEL) | disabilitato |
| WAITING\_USER | disabilitato | `change_b` abilitato (RESUME) | disabilitato |
| In attesa della decisione sulla sonda | tutti disabilitati | tutti disabilitati | tutti disabilitati |

Per la modalità CHANGE, un'"operazione valida" richiede `current_tool != target_tool`. La modalità SET è sempre valida.

**Pulsante 0 (OK)** — alterna l'encoder tra `PANEL_NAVIGATION_MODE` e `PANEL_EDITING_MODE` per l'elemento TARGET; alterna istantaneamente la modalità quando l'elemento MODE è a fuoco.

**Pulsante 1** — sensibile al contesto:

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**Pulsante 2 (BACK)** — bloccato durante `MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING` e `awaiting_probe_decision`. Altrimenti attiva la sequenza di pulizia standard `ESP3D_TRANSITION_START` per tornare a `RETURN_SCREEN` (principale).

### Interazione dell'encoder del pannello

| Evento | Elemento | Effetto |
|---|---|---|
| `ON_ACTIVE` su MODE | pulsante mode | Alterna CHANGE ↔ SET immediatamente; resta in modalità di navigazione |
| `ON_ACTIVE` su TARGET | pulsante target | Apre `inputScreen` per l'inserimento numerico (0–255, max 3 cifre) |
| `ON_CHANGE` (rotazione encoder) su TARGET | pulsante target | Aumenta/diminuisce `target_tool` (circolare 0↔255) — solo in modalità di modifica |
| `ON_FOCUS` | entrambi | Soltanto registrata |

### Flusso della richiesta di sonda

Dopo un `M61Q` riuscito (modalità SET), la schermata sovrappone due pulsanti e disabilita tutto il resto per offrire un sondaggio facoltativo della lunghezza dell'utensile:

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

---

## Ciclo di vita della schermata

### Creazione (`create()`)

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` — silenzia l'audio durante la costruzione
2. Distrugge qualsiasi `screen_instance` preesistente (protezione contro la doppia creazione)
3. Azzera i flag di transizione tramite `ESP3D_TRANSITION_RESET`
4. Legge `parser_state` dallo store → inizializza `current_tool`
5. Ripristina `target_tool` da `saved_target_tool` se applicabile (conserva la selezione dell'utente nei cicli FAILED/CANCELLED)
6. `new (std::nothrow) GenericScreen` con 3 configurazioni di pulsanti virtuali
7. `createToolSelectorHeader()` → `PanelComponent` con 2 elementi
8. `createPositionDisplay()` → 6 etichette di posizione
9. `createStatusBar()` → etichetta di stato + spinner + pulsanti di richiesta sonda (nascosti)
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. Avvia `position_flush_timer` (300 ms)
12. Si iscrive a 8 indici di `ESP3DValues`
13. Inizializza le etichette di posizione dai valori correnti dello store
14. `setToolChangeState(IDLE or FAILED)` in base allo stato corrente del firmware
15. `handleProbeScreenReturn()` — gestisce il risultato se si torna dalla schermata sonda
16. `ESP3D_RESTORE_SOUND_STATE`

### Distruzione (`prepareForDestruction()` + `onScreenDestroy()`)

`prepareForDestruction()` è protetto da `cleanup_executed` e `is_prepared_for_destruction` per prevenire la doppia esecuzione. Esso:

1. Salva `target_tool` → `saved_target_tool` (per FAILED/CANCELLED; lo azzera su SUCCESS)
2. Disiscrive tutti gli 8 indici di `ESP3DValues`
3. Chiama `prepareForDestruction()` su tutti e tre i componenti
4. Elimina `timeout_timer` e `position_flush_timer`
5. Rimuove la callback di evento dell'encoder LVGL
6. Chiama `GenericScreen::prepareForDestruction()`
7. Azzera tutti i puntatori agli elementi dell'interfaccia (previene riferimenti pendenti a oggetti LVGL)

`onScreenDestroy()` (handler LVGL `LV_EVENT_DELETE`) elimina quindi gli oggetti C++ (`panel_component`, `firmware_status_component`, `connection_status_component`, `screen_instance`) e chiama `ui_manager.unregisterScreen()`.

### Persistenza dell'utensile di destinazione

`saved_target_tool` (statica, inizializzata a `-1`) fa da ponte tra le chiamate consecutive a `create()`. Dopo FAILED o CANCELLED il valore viene salvato, così l'utente non deve reinserire la destinazione. Su SUCCESS viene azzerato a `-1`, così la prossima apertura riparte da zero con `current_tool + 1`.

---

## Sicurezza della memoria

Questo modulo segue le regole di sicurezza della memoria embedded del progetto (vedi `docs/guides/esp32_memory_constraints.md`):

| Pattern | Dove applicato |
|---|---|
| `new (std::nothrow)` | Tutti e quattro gli oggetti allocati nell'heap (`GenericScreen`, `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent`) |
| Controllo di nullità + validità dopo ogni allocazione | Guardia `if (!ptr \|\| !ptr->isValid())`, log dell'errore, delete, impostazione a nullptr, return o degradazione |
| `lv_obj_is_valid()` prima di ogni accesso LVGL | Tutti i dereferenzamenti dei puntatori agli elementi dell'interfaccia |
| Buffer `snprintf` a dimensione fissa | Tutta la formattazione delle stringhe — nessun `std::string` nei percorsi critici |
| Nessuna eccezione non gestita nel contesto LVGL | Pattern dell'overlay degradato: l'overlay non riuscito viene saltato silenziosamente invece di generare un'eccezione |
| Protezione contro il doppio free | Il flag `cleanup_executed` impedisce che `prepareForDestruction()` venga eseguito due volte |
| Pulizia della callback dell'encoder | `lv_obj_remove_event_cb()` chiamata in `prepareForDestruction()` prima che l'oggetto LVGL venga eliminato |

---

## Costanti e timeout principali

| Costante | Valore | Scopo |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | Annulla automaticamente l'operazione M6T e ripristina l'utensile se il firmware non la completa |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervallo minimo tra gli aggiornamenti delle etichette per gruppo di assi (WPos e MPos tracciati separatamente) |
| Periodo del timer di flush | 300 ms | Periodo di `position_flush_timer` (intervallo di throttling + 50 ms di margine) |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | Destinazione di navigazione per il pulsante 2 (BACK) |
| Intervallo del numero utensile | 0 – 255 | Intervallo valido per `current_tool` e `target_tool` (`uint8_t`), con riavvolgimento alla rotazione dell'encoder |
| Lunghezza massima dell'editor di input | 3 cifre | Imposta da `inputScreen` per l'inserimento numerico dell'utensile |

---

## Dipendenze

| Modulo | Ruolo |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` e `ConnectionStatusConfig` — overlay che mostra lo stato del collegamento transport / server |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` e `FirmwareStatusConfig` — overlay che mostra la stringa di stato FluidNC in tempo reale |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | Sonda opzionale della lunghezza utensile dopo il cambio; il risultato viene consumato tramite `probeScreen::getResult()` e `probeScreen::clearResult()` |
| [common_screens.md](common_screens.md) — finestre di dialogo modali | `inputScreen::create()` per l'inserimento del numero utensile (0–255, max 3 cifre) |
| [ui_components.md](ui_components.md) | `GenericScreen`, `PanelComponent`, `VirtualButtonsComponent`, `RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — values | Store osservabile `ESP3DValues` — `subscribe`, `unsubscribe`, `get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` invia `M6T`, `M61Q`, `GRBL_RT_CYCLE_START`; `extractValue()` analizza lo stato del parser |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — translations | `esp3dTranslationService.translate()` per tutte le stringhe delle etichette dell'interfaccia |
| [ui_core.md](ui_core.md) | `UIManager` (`ui_manager`) — registrazione delle schermate, helper di stile, angolo di orientamento |


## Modifiche a14

- **Rilevamento del cambiatore utensili (`$CD`).** La schermata chiama `esp3dGcodeHandler.requestToolChangerScan()` una volta per sessione del controller (alla creazione, oppure quando il controller si connette dopo l'apertura della schermata). Finché la risposta è in sospeso (`fw_tool_changer` = `s`) Start resta disabilitato in modalità M6T con una spiegazione; con `0` (nessun `atc:` / `m6_macro:`) M6T non può iniziare e il messaggio senza ATC spiega il motivo (si azzera tornando a M61Q); `?` (sconosciuto) mantiene M6T consentito. Vedi [cnc_fluidnc.md](cnc_fluidnc.md#tool-changer-scan--cd-a14).
- **M6T senza cambiatore utensili.** FluidNC aggiorna allora solo il numero utensile: nessun movimento, nessun HOLD, resta Idle e invia `[GC:…T<n>]`. "Parser T == target while Idle" viene considerato completato quando la macchina è rimasta Idle per `TOOL_CHANGE_NO_ATC_SETTLE_MS` (1 s, circa 5 auto-report a 200 ms); qualsiasi altro stato nel frattempo (un ATC che inizia a muoversi o è in hold) annulla quella decisione. Non viene ripristinato nulla e l'utensile successivo viene suggerito automaticamente, come per un cambio completato.
- **Annullamento durante il movimento.** Annullare durante `MOVING_TO_CHANGE` / `PROBING` invia un feed hold e `requestResetBeforeResume()`: il resume successivo diventa un soft reset, quindi la sequenza annullata non può mai ripartire (come per STOP della sonda).
- **Nessun timeout mentre l'utente lavora.** Nessun timeout viene eseguito mentre la schermata attende che l'utente cambi l'utensile (`WAITING_USER`); un nuovo `TOOL_CHANGE_TIMEOUT_MS` (60 s) parte quando la sequenza prosegue. Un timeout in sospeso termina solo su IDLE: qualsiasi altro cambiamento (per esempio HOLD → RUN dopo un Resume tardivo) non è la fine della sequenza; un ALARM la termina tramite la gestione degli allarmi.
- **Visualizzazione degli errori.** Gli errori mostrano un'icona di avvertimento sotto il messaggio (colore di errore, arancione per un avviso); il messaggio ha una larghezza fissa e scorre invece di occupare lo schermo da un bordo all'altro. I valori di errore vengono confrontati senza distinguere le maiuscole (`ERROR:<code>` / `Error:…`).
- **Sonda dal cambio utensile.** "User stopped the probe" e "backed out without probing" vengono segnalati come "Ignore": M61Q è già riuscito, non è stato annullato nulla. La schermata sonda aperta da qui misura Z e mostra un suggerimento invece di `Idle`.
- **Protezione del mute audio.** `SoundMuteGuard` (RAII) ripristina lo stato di mute salvato su ogni percorso di uscita di `create()` (return normale, return anticipato, eccezione), così il buzzer non può restare in mute fino al riavvio.
- Unità `mm` / `in` in piccolo dopo i titoli MPos / WPos (unità delle posizioni riportate).

Flusso UX: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Documenti di design (repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
