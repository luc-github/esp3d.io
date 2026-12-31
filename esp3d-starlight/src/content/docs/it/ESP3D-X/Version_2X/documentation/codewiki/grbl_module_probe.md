---
title: "grbl_module_probe"
---

# grbl_module_probe

## Introduzione

`grbl_module_probe` è la **schermata di sonda per lunghezza utensile / zero pezzo** specifica del firmware grbl. Fornisce un'interfaccia di sonda CNC a schermo intero che esegue un ciclo di sonda G38.2 a due passate su qualsiasi asse disponibile, consente all'utente di configurare quattro parametri per asse (offset, corsa massima, distanza di rientro, velocità di avanzamento), mostra in tempo reale le posizioni del pezzo e della macchina, visualizza gli stati attivi dei pin di fine corsa e della sonda e scrive il risultato nel sistema di coordinate del pezzo tramite `G10 L20 P0`.

**File sorgente:**
- `main/display/cnc/grbl/screens/probe_screen.cpp` — implementazione completa (namespace `probeScreen`)
- `main/display/cnc/grbl/screens/probe_screen.h` — API pubblica (`create`, `setReturnScreen`, `clearResult`, `getResult`, `ProbeResult`)

La schermata è un modulo grbl di primo livello: si sottoscrive direttamente agli observables di `ESP3DValues`, invia codice G tramite `esp3dGcodeHandler` e si integra con il sistema di lock condiviso `UIManager` per il controllo dell'accesso in base alla connessione.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        PS[probeScreen namespace\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["Componenti dell'interfaccia"]
        GS[GenericScreen]
        PC[PanelComponent\n4 elementi dei parametri sonda]
        VBC[VirtualButtonsComponent\nOK · Play/Stop · Indietro]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\neditor numerico]
    end

    subgraph values["Core - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["Integrazione del firmware CNC"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["Schermata chiamante"]
        CTS[change_tool_screen\nor main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"possiede"| GS
    GS -->|"ospita"| VBC
    GS -->|"ospita"| PC
    PS -->|"creazione differita"| FSC
    PS -->|"creazione differita"| CSC
    PS -->|si sottoscrive| FW
    PS -->|si sottoscrive| PRB
    PS -->|si sottoscrive| ERR
    PS -->|si sottoscrive| AC
    PS -->|sottoscrive| PIN
    PS -->|sottoscrive| WP
    PS -->|sottoscrive| MP
    PS -->|sottoscrive| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## Layout dell'interfaccia

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — chip dell'asse in alto al centro. Toccabile nelle build solo touch (cicla tutti gli assi) o solo sullo slot dell'asse esteso nelle build con switch hardware. Diventa un'icona `lock_b` quando lo switch è in posizione 3 su macchine con ≤3 assi.
- **`position_big_label`** — posizione di lavoro corrente (WPos) dell'asse selezionato, con carattere grande (22 px).
- **`position_small_label`** — posizione corrente della macchina (MPos), con prefisso `MPos:`, con carattere medio (14 px).
- **Pulsanti dei parametri della sonda** — griglia 2×2, ognuno navigabile tramite `PanelComponent` e toccabile per aprire un editor numerico.
- **Barra di stato** — a sinistra: etichetta di testo scorrevole; a destra: spinner LVGL (attivo) o icona (`ok_b` verde / `close_b` rossa).
- **Indicatori di stato dei pin** — fino a 8 quadratini compatti (X Y Z A B C P O), nascosti quando il pin è inattivo.
- **Pulsanti virtuali** — OK (alterna la modalità encoder), Play/Stop (avvia/annulla la sonda), Back (indietro).

---

## Tipi di dati

### `ProbeResult` (public, `probe_screen.h`)

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

Usato per la comunicazione tra schermate. La schermata che ha effettuato la chiamata (ad es. `change_tool_screen`) legge questo valore dopo che l'utente torna dalla schermata di probe tramite `probeScreen::getResult()`.

### `ProbeState` (privato, macchina a stati interna)

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues` (privato, parametri per asse)

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

Memorizzato in una `std::map<uint32_t, ProbeAxisValues>` con chiave l'indice dell'asse reale (0=X, 1=Y, 2=Z, 3=A/U, 4=B/V, 5=C/W). I valori sopravvivono alle modifiche del numero di assi: `initializeProbeAxisValues()` inserisce solo le voci mancanti, preservando eventuali modifiche apportate dall'utente durante la sessione.

### `ProbeInputContext` (privato, stato dell'editor di input)

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

Popolato da `openInputEditorForProbeParam()` immediatamente prima di avviare `inputScreen::show_numeric_input()`. Conservato in una variabile statica perché la schermata di input è una schermata LVGL separata che distrugge e ricrea il contesto della schermata di probe.

---

## Macchina a stati della sequenza di probe

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : schermata creata

    IDLE --> PRE_CHECK : Pulsante 1 (Play)\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : Pulsante 1 (Stop)\nstopProbeSequence()
    RETRACT --> CANCELLED : Pulsante 1 (Stop)
    FEED --> CANCELLED : Pulsante 1 (Stop)
    APPLY_OFFSET --> CANCELLED : Pulsante 1 (Stop)

    PRE_CHECK --> FAILED : timeout
    SEEK --> FAILED : timeout
    RETRACT --> FAILED : timeout
    FEED --> FAILED : timeout
    APPLY_OFFSET --> FAILED : timeout

    SUCCESS --> IDLE : Pulsante 1 (Play) premuto di nuovo
    FAILED --> IDLE : Pulsante 1 (Play) premuto di nuovo
    CANCELLED --> IDLE : Pulsante 1 (Play) premuto di nuovo
```

**Stati attivi** (spinner visibile, il pulsante Play diventa Stop): `PRE_CHECK`, `SEEK`, `RETRACT`, `FEED`, `APPLY_OFFSET`.

**Stati terminali** (icona visibile, `ProbeResult` impostato): `SUCCESS` → `ok_b` verde; `FAILED` / `CANCELLED` → `close_b` rosso.

Le transizioni sono guidate da due callback di sottoscrizione indipendenti:
- `on_firmware_status_update` — reagisce a `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"` nell'observable `firmware_status`.
- `on_probe_status_update` — analizza `[PRB:x,y,z:0|1]` dall'observable `probe_status`.

---

## Comandi G-code

| Fase | Template del comando | Esempio (asse Z) | Note |
|---|---|---|---|
| `PRE_CHECK` | `?` (realtime) | `?` | Query di stato realtime ad alta priorità |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | Relativo, si ferma al contatto o al termine della corsa |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | La direzione è opposta al segno di `max_travel`; feed rate dell'utente dalla a14 (prima era un `F200` fisso) |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | Velocità dimezzata per maggiore precisione |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | Imposta lo zero WCS con l'offset dello spessore del piatto |
| Stop / timeout | `!` (realtime) | `!` | Feed hold ad alta priorità inviato da `stopProbeSequence()` |

`[axis]` viene risolto tramite `getAxisLetter(real_index)`, che legge l'observable `axis_names` (`"XYZUVW"` / `"XYZABC"`) rispettando la rinomina UVW di grblHAL `$376`. Se non impostato, ripiega su `"XYZABC"` (grbl standard usa sempre `"XYZABC"`).

---

## Sistema dei parametri del probe

I quattro parametri sono visualizzati in una griglia di pulsanti 2×2 e sono modificabili in modo indipendente per asse:

| Indice pulsante | Etichetta breve | Etichetta completa | Unità | Vincoli | Z predefinito | X/Y predefiniti |
|---|---|---|---|---|---|---|
| 0 | `O:` | Offset | mm / in | −9999.9 … +9999.9, 3 cifre decimali | 10.0 | 0.0 |
| 1 | `T:` | Corsa massima | mm / in | −9999.9 … +9999.9, 3 cifre decimali | −50.0 | +30.0 |
| 2 | `R:` | Distanza di rientro | mm / in | 0.0 … +9999.9, 3 cifre decimali | 3.0 | 5.0 |
| 3 | `F:` | Feed rate | mm-o-in/min | 1.0 … +9999.9, 0 cifre decimali (intero) | 200 | 300 |

I set predefiniti differiscono in base alla famiglia di assi:
- **X, Y** — offset=0, travel=+30, retract=5, feed=300
- **Z** — offset=10, travel=−50 (negativo = verso il pezzo in lavorazione), retract=3, feed=200
- **A/B/C (rotativi)** — offset=0, travel=+360, retract=10, feed=100

### Flusso di modifica

1. L'utente tocca un pulsante dei parametri (oppure naviga con l'encoder e poi preme OK).
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`.
3. `inputScreen::show_numeric_input()` viene avviato con titolo, valore corrente, unità, min/max e numero di cifre decimali.
4. Alla conferma, viene invocata la callback della funzione C `probeParamInputCallback(value, user_data)`.
5. `onProbeParamValueChanged(item_id, new_value)` aggiorna `probe_axis_values_map[effective_index]` e aggiorna l'etichetta del pulsante.
6. Il focus viene ripristinato sull'elemento modificato e ne viene riapplicata l'evidenziazione del bordo.

La stringa dell'unità per gli elementi 0–2 viene risolta dall'observable `current_unit` (`"1"` = pollice / altro = mm). L'elemento 3 aggiunge `/min` tramite l'etichetta di traduzione `unit_per_min`.

---

## Gestione degli assi

### Modalità di selezione

| Flag di build | Ciclaggio degli assi | Comportamento del blocco |
|---|---|---|
| Solo touch (`!ESP3D_HARDWARE_SWITCH_FEATURE`) | Il tap su `btnAxe` cicla TUTTI gli assi reali (X→Y→Z→A→…→X) | Nessuna posizione di blocco |
| Interruttore hardware (`ESP3D_HARDWARE_SWITCH_FEATURE`) | `btnAxe` cliccabile solo quando `axis_count > 4` e `axis_index == 3` — cicla gli assi estesi (A/B/C) | Interruttore in posizione 3 su macchina con ≤3 assi = blocco utente |

### Indice di asse effettivo

`getCurrentAxisEffectiveIndex()` mappa lo slot dell'interfaccia (`axis_index` 0–3) e `extended_axis_index` sull'indice di asse reale (0–5):

| `axis_count` | `axis_index` | `extended_axis_index` | Indice reale |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≤ 3 | 3 | — | stato di blocco (nessun probe) |
| 4 | 0/1/2/3 | — | 0/1/2/3 (X/Y/Z/A) |
| ≥ 5 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≥ 5 | 3 | 0/1/2 | 3/4/5 (A/B/C) |

### Supporto per la ridenominazione UVW

Sia l'etichetta dell'asse visualizzata (`getAxisName` → `getAxisLetter`) sia tutti i comandi G-code (`getAxisLetter`) risolvono le lettere degli assi dall'observable `axis_names`. Su una macchina grblHAL con `$376=1` il 4º asse viene rilevato come `U` (non `A`). Quando `axis_names` non è impostato (grbl standard, oppure grblHAL con ≤ 3 assi), il valore di riserva è `"XYZABC"`.

Ogni lettera di asse è memorizzata in uno storage statico per indice (`static char letters[6][2]`) così che il puntatore restituito rimanga valido anche oltre la chiamata.

---

## Visualizzazione della posizione

Due etichette LVGL mostrano la posizione attuale degli assi, aggiornata tramite le sottoscrizioni `ESP3DValues` a tutti e dodici gli observable di posizione:

- **`position_big_label`** — WPos (`position_wx` … `position_wc`), carattere grande (22 px).
- **`position_small_label`** — MPos (`position_mx` … `position_mc`), con prefisso `MPos:`, carattere medio (14 px).

### Throttling (Livello 3)

Le callback di posizione vengono eseguite a 10 Hz (una per campo dello status report). Un intervallo minimo di visualizzazione di 250 ms evita che LVGL venga inondato:

- I gruppi WPos e MPos mantengono **timestamp separati** (`last_wpos_display_update_ms` / `last_mpos_display_update_ms`) perché tutte le callback di uno status report arrivano nello stesso tick LVGL. Un timestamp condiviso affamerebbe il secondo gruppo.
- Quando il throttling è attivo, viene impostata una flag pending per gruppo (`wpos_update_pending` / `mpos_update_pending`). Un `position_flush_timer` viene eseguito ogni 300 ms per recuperare eventuali aggiornamenti persi.
- Quando l'asse visualizzato riceve un nuovo valore e il gate del throttling viene superato, la flag pending corrispondente viene cancellata immediatamente.

---

## Indicatori di stato dei pin

Otto etichette quadrate compatte mostrano l'attività dei pin di fine corsa e del probe:

| Indice | Pin | Carattere di origine | Visibilità |
|---|---|---|---|
| 0–5 | X Y Z A B C (o U V W in base a `$376`) | `getAxisLetter(i)` | Nascosto quando l'indice ≥ `axis_count` |
| 6 | Probe attivato (P) | `'P'` (fisso) | Slot sempre visibile |
| 7 | Probe disconnesso (O) | `'O'` (fisso) | Estensione di grblHAL; mutuamente esclusivo con P |

Le etichette si trovano in due contenitori `LV_FLEX_FLOW_ROW`:
- `pins_container_linear` — X, Y, Z (in alto a sinistra, posizione assoluta).
- `pins_container_rotary` — A, B, C, P, O (in alto a destra, `LV_ALIGN_TOP_RIGHT`).

Gli elementi flex nascosti non occupano spazio orizzontale, quindi il riuso dello slot `P` da parte di `O` non aggiunge costi al layout.

### Rilevamento delle modifiche (Livello 2)

`on_pins_state_update()` confronta la stringa `|Pn:` in ingresso con `last_known_pin_states[12]` tramite `strcmp`. Tutte le operazioni LVGL di nascondere/mostrare vengono saltate quando la stringa non cambia: la callback viene eseguita a 10 Hz con valori identici tra un evento reale del pin e l'altro.

### Gate di probe disconnesso (`|Pn:O`)

`probe_disconnected_` viene impostato da `updatePinsStates()` a partire dal carattere `'O'`. Si applicano due effetti:

1. **Pulsante Play disabilitato in modo proattivo** — `update_button(1, &play_b, false)` quando non si è in una sequenza di probe attiva, così l'interfaccia comunica il problema prima che l'utente tocchi.
2. **Gate difensivo di `startProbeSequence()`** — anche se il pulsante venisse toccato mentre il probe è disconnesso, la funzione rifiuta, mostra la traduzione `probe_error_disconnected` ed emette un bip di errore.

---

## Gate di blocco e connessione

La schermata partecipa al sistema di blocco a due livelli di `UIManager`:

| Livello di blocco | Innesco | Effetto |
|---|---|---|
| **Blocco di sistema** | `server_status ≠ "C"` oppure `canSendData() == false` | Pulsante Play disabilitato; pulsanti dei parametri del probe disabilitati (`LV_STATE_DISABLED`); etichette della posizione attenuate (opacità 30%) |
| **Blocco utente** | Interruttore in posizione 3 su una macchina con ≤3 assi | Stesso effetto visivo; l'etichetta dell'asse è sostituita dall'icona `lock_b` |

Entrambi i livelli sono valutati insieme in `updateAxisDisplay()` tramite `ui_manager.getLockState()`. `on_connection_status_update()` chiama `systemSetLockState()` immediatamente a ogni cambio di stato; `on_axis_count_update()` è rinviato tramite `pending_axis_display_update` finché la connessione non è confermata (`"C"`), evitando una lettura spuria del numero di assi prima che il firmware abbia risposto.

---

## Ciclo di vita di LVGL

```mermaid
sequenceDiagram
    participant SR as Router delle schermate
    participant PS as probeScreen::create()
    participant LVGL as LVGL (Core 1)
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 pulsanti
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 etichette dei pin
    PS->>EV: sottoscrizioni × 15 (firmware_status, probe_status,\nerror_status, axis_count, pin_states,\npositions×12, server_status)
    PS->>LVGL: lv_timer (rinviato) → FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - stato iniziale

    note over LVGL: Schermata attiva - le callback vengono eseguite a ≤10 Hz

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status guidano la macchina a stati
    PS->>LVGL: setProbeUIState() - spinner / icona / etichetta / icona del pulsante

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\n  - annulla sottoscrizioni × 15\n  - stopProbeSequence se attiva\n  - elimina position_flush_timer\n  - elimina probe_timeout_timer
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\n  - elimina panel_component\n  - elimina firmware_status_component\n  - elimina connection_status_component\n  - ui_manager.unregisterScreen(probe)\n  - elimina probe_screen_obj_instance
```

**Invarianti principali:**

- `prepareForDestruction()` è protetto da `ESP3D_PREPARE_DESTRUCTION_GUARD` — è idempotente; è sicuro chiamarlo più volte.
- Gli oggetti C++ della schermata vengono eliminati in `onScreenDestroy` (attivato da LVGL `LV_EVENT_DELETE`), non all'interno del timer di pulizia.
- `FirmwareStatusComponent` e `ConnectionStatusComponent` vengono creati in un timer differito (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) per mantenere `create()` veloce ed evitare contese sugli oggetti LVGL durante l'animazione di caricamento della schermata.
- Il timer di timeout della sonda (`probe_timeout_timer`) è un `lv_timer_t` one-shot. In `probeTimeoutCallback` il puntatore viene impostato a NULL **prima** di chiamare `stopProbeSequence()`: questo evita una doppia eliminazione, perché `stopProbeSequence()` tenta anche di annullare il timer.

### Calcolo del timeout

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

Applicato in `startProbeSequence()`. Il fattore di sicurezza 1.5× copre la latenza di comunicazione; il margine di +5 s copre i ritardi di handshake. Il limite di 300 s (120 s prima di a14, troppo breve una volta considerato il passaggio FEED a metà velocità) evita timeout di durata indefinita con parametri configurati in modo errato.

---

## Riferimento delle sottoscrizioni

| `ESP3DValuesIndex` | Callback | Scopo |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | Gestisce le transizioni PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS/FAILED in base a Idle/Run/Alarm |
| `probe_status` | `on_probe_status_update` | Analizza `[PRB:x,y,z:0\|1]` — rilevamento del contatto per le fasi SEEK e FEED |
| `last_error_status` | `on_error_status_update` | Qualsiasi messaggio di errore del firmware durante una probe attiva → FAILED immediato |
| `axis_count` | `on_axis_count_update` | Reinizializza la mappa dei valori degli assi; aggiorna l'etichetta degli assi e le visualizzazioni dei parametri della probe |
| `pin_states` | `on_pins_state_update` | Riquadri indicatore dei pin di fine corsa/probe; imposta il gate `probe_disconnected_` |
| `position_wx` … `position_wc` | `on_positions_update` | DRO WPos (etichetta grande), con throttling a 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | DRO MPos (etichetta piccola), con throttling a 250 ms |
| `server_status` | `on_connection_status_update` | Controllo del blocco di sistema; `"C"` = sbloccato, qualsiasi altro valore = bloccato |

---

## Riferimento dell'API pubblica

**Intestazione:** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

Crea la schermata completa della sonda e la rende la schermata LVGL attiva. Chiamata esclusivamente dal router della schermata grbl (`esp3d_screen_type.cpp::createScreen`). Genera `std::runtime_error` in caso di errori critici (fallimento della sottoscrizione, fallimento della registrazione in UIManager). I fallimenti dei componenti non critici (`FirmwareStatusComponent`, `ConnectionStatusComponent`) vengono registrati e ignorati silenziosamente: la schermata resta operativa anche senza quelle widget di overlay.

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

Sostituisce la destinazione di ritorno predefinita (schermata `main`, `RETURN_SCREEN`) per il pulsante Indietro e per la navigazione al termine dell'operazione. Deve essere chiamata **prima** di `create()` se serve una destinazione di ritorno diversa da quella predefinita. Il valore viene riportato a `RETURN_SCREEN` quando la schermata viene distrutta.

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

Reimposta `last_result` a `ProbeResult::NONE`. Dovrebbe essere chiamata dalla schermata iniziale prima di aprire la schermata di probe, così un risultato obsoleto di una sessione precedente non viene interpretato in modo errato al ritorno.

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

Restituisce l'esito della sequenza di probe più recente. Interroga questo valore immediatamente dopo che l'utente torna dalla schermata di probe.

| `ProbeResult` | Significato |
|---|---|
| `NONE` | Nessuna probe eseguita, oppure `clearResult()` è stata chiamata |
| `SUCCESS` | Ciclo a due passaggi completato e `G10 L20 P0` confermato dallo stato di inattività |
| `FAILED` | Nessun contatto, allarme, errore del firmware o timeout |
| `CANCELLED` | L'utente ha premuto il pulsante Stop |

---

## Pattern di integrazione

Il chiamante di riferimento è `change_tool_screen`, che concatena la verifica del risultato della probe con la conferma del cambio utensile:

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

## Navigazione con encoder (PanelComponent)

`PanelComponent` gestisce la messa a fuoco tra i quattro pulsanti dei parametri di probe. L'encoder genera eventi `LV_EVENT_KEY` sull'oggetto screen LVGL; `encoder_event_handler` li inoltra a `panel_component->handleEncoderEvent(e)`.

Il pulsante 0 (OK) alterna `PanelComponent` tra `PANEL_NAVIGATION_MODE` (l'encoder scorre la messa a fuoco) e `PANEL_EDITING_MODE` (l'encoder regola il valore) nelle build con encoder hardware (`ESP3D_HARDWARE_ENCODER_FEATURE`). Nelle build solo touch, gli elementi vengono attivati direttamente con un tap, senza distinzione di modalità.

**Evidenziazione della messa a fuoco:** il pulsante del parametro che ha la messa a fuoco riceve un bordo più spesso (`ESP3D_BORDER_WIDTH_THICK`) nel colore del tema `border_focus`. I pulsanti senza messa a fuoco usano `ESP3D_BORDER_WIDTH_STANDARD` con `ESP3D_MENU_BORDER_COLOR`. `onPanelEvent(ON_FOCUS, item_id)` applica questo a tutti e quattro i pulsanti a ogni cambio di messa a fuoco. `onPanelEvent(ON_ACTIVE, item_id)` apre l'editor di input numerico per il parametro che ha la messa a fuoco.

---

## Modifiche a14 (uguali alla schermata di probe di FluidNC)

Vedi [fluidnc_module_probe.md](fluidnc_module_probe.md) per i dettagli; sintesi:

- **Parametri memorizzati in NVS** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, modificabili solo da questa schermata). Gli assi lineari contengono una sezione per unità di lavoro (`mm;…;in;…`); gli assi rotativi un elenco semplice. `probe_axis_values_map` è ora una cache dei valori dell'unità per cui sono stati caricati, ricaricata quando l'unità di probe cambia; le modifiche vengono scritte nella sezione dell'unità attiva. Valori predefiniti: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Unità di probe:** G20/G21, oppure l'unità del report (`$13`) quando `esp3d_jog_position_unit` è attivo; gli assi rotativi non sono mai in pollici. Ogni riga è G91 con una parola di unità quando l'unità di probe non è l'unità di lavoro; dopo una probe riuscita vengono ripristinati l'unità di lavoro e la modalità di distanza letti da `[GC:]`. I valori hanno fino a 4 decimali; il feed rate ha 1 decimale in in/min.
- **Ritrazione alla velocità di avanzamento dell'utente** (`F[feed_rate]`) invece di un `F200` fisso, che corrispondeva a 200 in/min in G20.
- **Il timeout copre l'intera sequenza** (seek + ritrazione + avanzamento a metà velocità), × 1,5 + 5 s, limitato a 10–300 s (prima era 120 s).
- **Avvio rifiutato** quando la macchina si trova in uno stato stabile che non diventa mai Idle da sola (Hold dopo uno STOP, Alarm, Door, grblHAL Tool, errore); una macchina già Idle si avvia subito (valore letto direttamente, ESP3DValues notifica solo alle variazioni).
- **STOP** invia un feed hold e `requestResetBeforeResume()`: il successivo `~` diventa un host purge + soft reset, quindi la movimento annullato non riprende mai ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Badge dei pulsanti di posizione: unità delle posizioni riportate e WCS attiva (aggiornati con `$G` a ogni apertura, poiché grbl / grblHAL riportano lo stato del parser solo alla connessione).

## Moduli equivalenti

La schermata della sonda è strutturalmente identica in tutti e tre i target di firmware. Le differenze sono confinate nel file `.cpp`:

| Modulo | File | Firmware | Differenze notevoli |
|---|---|---|---|
| `grbl_module_probe` *(questo modulo)* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | Stringhe di stato grbl standard; in pratica nessuna estensione grblHAL `|Pn:O` |
| `fluidnc_module_probe` (vedi [fluidnc_module_probe](fluidnc_module_probe.md)) | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | Comandi consegnati tramite WebSocket; cosciente del file system |
| sonda grblHAL (all'interno di `grblhal_module`) | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | Ridenominazione UVW di `$376`; gate `|Pn:O` per sonda disconnessa; `server_status == "R"` PASSIVE blocca l'avvio della sonda |

Il codice del gate `|Pn:O` e della ridenominazione UVW è presente anche in questa variante di grbl (il codice è condiviso per copia), ma `server_status == "R"` (modalità PASSIVE) è un concetto esclusivo di grblHAL: grbl usa solo `"C"` e `"?"`.

---

## Dipendenze

| Dipendenza | Ruolo |
|---|---|
| `lvgl` | Rendering dell'interfaccia, sistema di eventi, timer |
| [values](values.md) | Sistema osservabile `ESP3DValues`: consegna di tutti i dati in tempo reale |
| [grbl_module_connection_status](grbl_module_connection_status.md) | Overlay dell'indicatore di connessione integrato in questa schermata |
| [cnc_shared](cnc_shared.md) | Overlay `FirmwareStatusComponent` |
| [ui_components](ui_components.md) | `PanelComponent` (navigazione con encoder), `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()`: editor di parametri numerici |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()`: unico punto di ingresso che chiama `probeScreen::create()` |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()`: invia tutti i comandi G-code e realtime della sonda |
| [ui_core](ui_core.md) | `UIManager`: stato di blocco, token del tema, orientamento, registrazione delle schermate |
| `esp3dTranslationService` | Tutte le stringhe visibili all'utente (idle, processing, etichette dei passaggi della sonda, messaggi di errore) |

---

## Vincoli principali

- **Solo nel thread LVGL.** Tutti i metodi, incluse tutte le callback di sottoscrizione, vengono eseguiti sul Core 1 (task LVGL). All'interno di questo modulo non è necessaria alcuna sincronizzazione aggiuntiva.
- **Nessun blocco nelle callback.** `on_firmware_status_update` e `on_probe_status_update` chiamano solo `lv_obj_*` e `sendProbeCommand()`. `sendProbeCommand()` accoda il G-code in modo non bloccante tramite `esp3dGcodeHandler.sendGcode()`.
- **`prepareForDestruction()` è obbligatorio** prima di qualsiasi navigazione fuori dalla schermata. La macro `ESP3D_CLEANUP_TIMER_BODY` in `cleanup_timer_cb` e il gestore del pulsante Back la chiamano entrambi prima di avviare il timer di transizione.
- **Nessuna sonda durante il blocco.** `startProbeSequence()` è subordinato al flag `isLockable = true` del pulsante Play in `VirtualButtonsComponent`, che disabilita automaticamente il pulsante quando `ui_manager.getLockState()` è true.
- **Cambio di asse durante una sonda attiva.** Se la posizione dell'interruttore o il pulsante dell'asse modifica l'asse selezionato mentre una sequenza di sonda è in esecuzione, `stopProbeSequence()` viene chiamato immediatamente e lo stato passa a `FAILED` con la stringa di traduzione `probe_error_axis`: un arresto sicuro invece di una discrepanza silenziosa dell'asse.
- **Allocazione di `std::map`.** `probe_axis_values_map` alloca dinamicamente, ma viene popolato una sola volta alla creazione della schermata e non cresce durante una sequenza di sonda. Su una macchina a 3 assi contiene 3 voci; su una macchina a 6 assi, 6 voci.
- **`std::string` nelle callback della macchina a stati.** `last_firmware_state` e i confronti temporanei in `on_firmware_status_update` usano `std::string`. Vengono eseguiti a ≤10 Hz e allocano solo al cambio di valore: accettabile per un percorso dell'interfaccia non realtime. Vedi [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) per le regole generali del progetto sull'uso di `std::string`.
