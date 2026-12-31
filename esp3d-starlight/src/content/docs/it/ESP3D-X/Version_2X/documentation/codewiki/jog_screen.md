---
title: "Schermata jog"
---

# Schermata jog

## Introduzione

La schermata jog (`main/display/cnc/screens/jog_screen.cpp`, namespace `jogScreen`) è l'interfaccia principale per il controllo manuale dei movimenti CNC. Fornisce la visualizzazione in tempo reale della posizione degli assi, il jog a passi e continuo, l'homing e l'azzeramento delle coordinate di lavoro — il tutto gestito da un encoder rotativo, un interruttore hardware a 4 posizioni (o touch) e tre pulsanti virtuali.

La schermata è condivisa tra tutti i target di firmware CNC supportati (FluidNC, grbl, grblHAL). Fa parte del gruppo di moduli `cnc_shared` ed è raggiungibile dalla schermata principale. Premendo Indietro ritorna a `ESP3DScreenType::main`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "UI Framework"
        UIManager["UIManager<br/>(ciclo di vita delle schermate, gestione dei temi, blocco)"]
        GenericScreen["GenericScreen<br/>(schermata LVGL + contenitore)"]
        PanelComponent["PanelComponent<br/>(elenco di elementi controllato dall'encoder)"]
        VirtualButtons["VirtualButtonsComponent<br/>(3 pulsanti in basso)"]
        FirmwareStatus["FirmwareStatusComponent<br/>(barra di stato in alto a destra)"]
        ConnectionStatus["ConnectionStatusComponent<br/>(icona di trasporto in alto a sinistra)"]
    end

    subgraph "namespace jogScreen"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["Mappa AxisValues<br/>(passo / avanzamento per asse)"]
    end

    subgraph "Servizi principali"
        ESP3DValues["ESP3DValues<br/>(sistema osservabile)"]
        ESP3DSettings["ESP3DSettings<br/>(impostazioni NVS)"]
        GCodeHost["ESP3DGCodeHostService<br/>(pipeline gcode)"]
        GCodeHandler["esp3dGcodeHandler<br/>(invio gcode)"]
        Translation["ESP3DTranslationService"]
    end

    subgraph "Ingressi hardware"
        Switch["Interruttore a 4 posizioni<br/>(selettore asse / blocco)"]
        Encoder["Encoder rotativo"]
        Touch["Touch / pulsanti virtuali"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## Layout della schermata

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### Elementi dell'interfaccia

| Elemento | Oggetto LVGL | Descrizione |
|---|---|---|
| Chip asse | `btnAxe` + `axe_label` | Mostra la lettera dell'asse corrente (X/Y/Z/A/B/C) o l'icona di blocco; toccabile per scorrere gli assi (solo touch) o scorrere gli assi estesi (interruttore hardware + >4 assi) |
| Pulsante Posizione | `position_btn` | Contiene l'etichetta grande WPos e l'etichetta piccola MPos; è anche la voce `jog` del pannello. a14: badge dell'unità (`mm` / `in` delle posizioni riportate, gradi per un asse rotativo) in alto a destra e badge della WCS attiva (`G54`…, `---` finché sconosciuta) in basso a destra; il pulsante viene allargato per i badge e si sposta mentre è visibile il pulsante di modifica personalizzata |
| Pulsante Step | `step_btn` | Scorre tra le grandezze di passo predefinite + lo slot Personalizzato; è la voce `step` del pannello |
| Pulsante Feedrate | `feedrate_btn` | Scorre tra le velocità di avanzamento predefinite + lo slot Personalizzato; è la voce `feedrate` del pannello |
| Barra del planner | `planner_progress_bar` | Barra colorata che mostra il buffer libero del planner (verde/giallo/rosso) |
| Indicatori dei pin | `pins_labels[0..5]` | Chip quadrati per X/Y/Z (riga lineare) e A/B/C (riga rotativa); nascosti a meno che quel pin non sia attivo |
| Pulsante Home | `home_btn` | Esegue il ritorno a zero del singolo asse corrente (`$H{axis}`); nascosto quando il ritorno a zero a singolo asse è disabilitato |
| Pulsante Home All | `home_all_btn` | Riporta a zero tutti gli assi (`$H`); nascosto quando nessun asse ha un ciclo di ritorno a zero |
| Pulsante Zero | `zero_btn` | Azzera WPos per l'asse corrente con `G10 L20 P0 {axis}0` (a14, prima `G92`): lo zero viene impostato nella WCS attiva e memorizzato dal controller; `G92` è un offset temporaneo aggiunto a ogni WCS, perso allo spegnimento su grbl. Come nella schermata della sonda, FluidDial ed ESP3D-WebUI |
| Pulsante WCS (a14) | — | Ogni pressione attiva il sistema di coordinate di lavoro successivo (G54 → G59 → G54), inviato subito come Home / Zero. Il suo testo indica la WCS che verrà inviata alla pressione successiva; disabilitato se non è inattivo, connesso, sbloccato e senza job in esecuzione (`gcStateScreen::canChangeModalState()`); una WCS inviata ma non ancora riportata da `[GC:]` consente a una rapida seconda pressione di proseguire da essa |
| Pulsante Stop Jog (a14) | — | Sostituisce Home / Home All / WCS / Zero mentre lo stato della macchina è Jog o Home (mostrato anche quando è bloccata). In Jog: elimina le righe di jog in coda, poi un singolo `0x85` realtime. In Home: reset soft (il ritorno a zero ignora l'annullamento del jog e la pausa dell'avanzamento), stessa sequenza del STOP nella schermata di stato; l'icona è quindi quella di stop |
| Indicatore di modifica | `edit_btn` | Piccolo simbolo di modifica; appare sopra Step o Feedrate quando si trova sullo slot Personalizzato in modalità di modifica; toccando o premendo OK si avvia l'inserimento numerico |
| Pulsanti virtuali | `VirtualButtonsComponent` | 3 pulsanti il cui significato cambia in base a `JogUIMode` |

---

## Modalità dell'interfaccia di Jog

Il pulsante virtuale centrale (Button 1) scorre tra tre modalità a ogni rilascio. La modalità determina cosa fanno i pulsanti virtuali sinistro (Button 0) e destro (Button 2).

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : Pulsante 1 rilasciato\no OK premuto sulla voce Jog
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : Pulsante 1 rilasciato
    JOG_CONTINUOUS --> NAVIGATION : Pulsante 1 rilasciato

    NAVIGATION --> NAVIGATION : Back rilasciato → torna alla schermata principale

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 premuto = Jog-\nBtn2 premuto = Jog+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 tenuto premuto = Jog- continuo\nBtn2 tenuto premuto = Jog+ continuo\nBtn0/2 rilasciati = arresta il jog
```

### Mappatura delle modalità

| Modalità | Pulsante 0 | Pulsante 1 (centrale) | Pulsante 2 |
|---|---|---|---|
| **NAVIGATION** | OK — alterna la modalità di modifica dell'encoder; oppure entra nella modalità jog quando l'elemento jog è a fuoco | Ciclo modalità | Indietro |
| **JOG_SEQUENTIAL** | Jog − (singolo passo alla pressione) | Ciclo modalità | Jog + (singolo passo alla pressione) |
| **JOG_CONTINUOUS** | Jog − (distanza ampia se tenuto premuto; si ferma al rilascio) | Ciclo modalità | Jog + (distanza ampia se tenuto premuto; si ferma al rilascio) |

> **Vincolo LVGL**: le callback di pressione/rilascio del pulsante vengono eseguite sul Core 1 all'interno del task LVGL. `startContinuousJog()` e `stopContinuousJog()` inviano GCode tramite `esp3dGcodeHandler` e non devono mai bloccare il thread LVGL. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per il modello di threading.

---

## Gestione degli assi

### Numero e selezione degli assi

La schermata supporta da 3 a 6 assi. Un interruttore hardware a 4 posizioni (posizioni 0–3) seleziona l'asse attivo. La posizione 3 è speciale:

- **`axis_count <= 3`**: posizione 3 = **stato di blocco** — alterna il blocco utente; il chip dell'asse mostra un'icona di blocco.
- **`axis_count = 4`**: posizione 3 = il 4° asse reale (A, oppure U quando grblHAL lo rinomina con `$376`).
- **`axis_count >= 5`**: posizione 3 = slot di asse esteso che scorre tra A/B/C tramite un tap sul chip dell'asse.

```mermaid
graph LR
    SW0["Interruttore pos 0"] --> X["Asse X (idx 0)"]
    SW1["Interruttore pos 1"] --> Y["Asse Y (idx 1)"]
    SW2["Interruttore pos 2"] --> Z["Asse Z (idx 2)"]
    SW3["Interruttore pos 3"] -->|"axis_count ≤ 3"| LOCK["Commutatore blocco utente"]
    SW3 -->|"axis_count = 4"| A4["Asse A (idx 3)"]
    SW3 -->|"axis_count ≥ 5"| EXT["Slot est. - cicla A→B→C tramite tap sul chip"]
```

> **Schede solo touch** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): toccando il chip dell'asse si scorrono tutti gli assi reali in ordine ordinalmente (X→Y→Z→A→B→C→X). La posizione di blocco è esclusa dal ciclo touch.

### Denominazione degli assi

`axisLetter(real_idx)` legge `ESP3DValuesIndex::axis_names` dal sistema dei valori. Questa stringa viene popolata da grblHAL quando `$376` rinomina gli assi (ad es. `"XYZUVW"`). FluidNC e grbl standard usano `"XYZABC"` come valore di riserva. Sia il chip dell'asse visualizzato sia la lettera del comando GCode di jog usano la stessa origine, quindi la lettera è sempre accurata rispetto al firmware.

---

## Gestione di step e feedrate

### Struct AxisValues

Ogni asse reale (indici 0–5) ha una voce `AxisValues` in `axis_values_map`:

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### Origine delle impostazioni

| Asse | Preset di step (string) | Preset di feedrate (string) | Idx step salvato (byte) | Idx feedrate salvato (byte) |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

Le stringhe dei preset sono separate da punto e virgola. Da a14 le liste degli assi lineari contengono una sezione per unità di lavoro (`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`) e la schermata usa la sezione dell'unità di jog attiva così com'è, senza conversione (vedi [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)); gli assi rotativi usano una lista semplice in gradi. Le liste vengono ricaricate quando cambia l'unità di jog (gli indici vengono ripristinati dalle relative impostazioni salvate, quindi limitati all'intervallo valido). Il byte dell'indice selezionato viene salvato in NVS a ogni passo dell'encoder. Gli indici vengono validati al caricamento e riportati a 0 se fuori intervallo, gestendo così in modo pulito le modifiche alle liste dei preset durante gli aggiornamenti del firmware. `axis_values_map` non viene azzerato durante i passaggi tra schermate, a meno che non cambi `axis_count`, preservando gli indici selezionati dall'utente quando si torna alla schermata di jog.

### Slot personalizzato

Il cycler include uno slot extra oltre ai preset (index == `step_values.size()`). Quando viene selezionato:

- L'indicatore di modifica (`EDIT`) appare sopra il pulsante Step o Feedrate attivo.
- Premendo OK, o toccando l'indicatore, si apre [input_screen.md](physical_input.md) per l'inserimento di valori a virgola mobile.
- Il valore inserito viene memorizzato in `custom_step_value` / `custom_feedrate_value` — **solo per la sessione, mai scritto in NVS**.
- Se non è ancora stato inserito alcun valore, viene usato il primo preset come valore di jog effettivo, così la macchina non riceve mai una stringa di comando vuota.

**Unità di jog (a14):** per gli assi lineari, l'unità di lavoro G20/G21 (`current_unit`), oppure l'unità di report (`$13` / `report_inches`, `report_unit`) quando `esp3d_jog_position_unit` è attivo (letto a ogni creazione della schermata; la schermata delle impostazioni ricrea la schermata di jog al ritorno). Gli assi rotativi usano sempre gradi / gradi al minuto. Una modifica dell'unità di lavoro (o dell'unità di report in modalità unità di posizione) ricarica elenchi ed etichette, quindi l'unità visualizzata corrisponde sempre a quella applicata dal firmware (altrimenti si avrebbe un errore di 25.4×).

---

## Generazione dei comandi di jog

### Jog a singolo passo (`executeJog`)

Crea e invia:
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]` (`jogUnitWord()`, non modale all'interno di un `$J`): asse rotativo → sempre `G21` (i gradi non vengono mai scalati, mentre un G20 modale potrebbe scalare su un firmware che tratta ogni asse come lineare); asse lineare → nessuno in modalità classica (si applica il G20/G21 modale), la parola dell'unità nel report nella modalità a unità di posizione.

Prima dell'invio, il buffer del planner (`ESP3DValuesIndex::buffer_blocks`) viene confrontato con `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5`. Se i blocchi disponibili sono pari o inferiori a questa soglia, il comando viene ignorato silenziosamente per evitare di sovraccaricare il motion planner del firmware.

### Jog continuo (`startContinuousJog` / `stopContinuousJog`)

Invia un singolo `$J=G91` con una distanza molto grande, così che la macchina esegua il jog fino ad annullamento esplicito:

```mermaid
sequenceDiagram
    participant User as Utente (tenere premuto il pulsante)
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as Firmware CNC
    participant Stop as stopContinuousJog()

    User->>CB: Pulsante premuto
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL (tempo reale, priorità alta)
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: movimento continuo

    User->>CB: Pulsante rilasciato
    CB->>Stop: stopContinuousJog()
    alt durata >= 1000 ms
        Stop->>GCH: GRBL_RT_JOG_CANCEL (tempo reale, priorità alta)
        Stop->>Stop: purgeByRequestId()
    else durata < 1000 ms
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL (tempo reale, normale)
    end
    GCH->>FW: fermare il movimento
```

Il ritardo di 20 ms prima dell'invio del comando di grande distanza dà al firmware il tempo di elaborare l'annullamento pre-start e di svuotare il buffer interno.

---

## Visualizzazione della posizione

```mermaid
sequenceDiagram
    participant FW as Firmware CNC
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as Limitazione 250ms per gruppo
    participant Label as Etichette LVGL
    participant Timer as position_flush_timer 300ms

    FW->>Val: report di stato WPos e MPos
    Val->>CB: callback del gruppo WPos o del gruppo MPos
    CB->>Gate: verifica del tempo trascorso per questo gruppo
    alt all'interno della finestra di 250 ms
        Gate-->>CB: scarta e imposta il flag in attesa
        Timer->>Label: updatePositionDisplay sincronizza il valore memorizzato
    else finestra esterna
        Gate-->>CB: passa e azzera il flag in attesa
        CB->>Label: lv_label_set_text
    end
```

**WPos** (posizione di lavoro) controlla l'etichetta grande. **MPos** (posizione della macchina) controlla la piccola etichetta `MPos:...`. Hanno timestamp e flag pending **indipendenti** da 250 ms perché `handle()` distribuisce tutte le callback di posizione da un singolo report di stato nello stesso tick LVGL: un timestamp condiviso limiterebbe il secondo gruppo ogni volta che passa il primo.

Il timer di flush da 300 ms funziona in modo continuo e chiama `updatePositionDisplay()` solo quando uno dei due flag pending è impostato. Questo garantisce che la schermata converga al valore corretto anche quando il movimento si è fermato e non arrivano altri report di stato.

---

## Barra del buffer del planner

La barra mappa i blocchi di buffer disponibili su 0–100 %. Le soglie dei colori sono calcolate da `planner_buffer_max_size` (letto da `ESP3DValuesIndex::planner_blocks` alla creazione):

| Blocchi disponibili | Colore della barra | Design token |
|---|---|---|
| 0 – 5 | Rosso | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | Giallo | `ESP3D_ACCENT_ACTION_COLOR` |
| Sopra la soglia gialla | Verde | `ESP3D_ACCENT_SELECT_COLOR` |

La soglia rossa è fissata a 5 per corrispondere a `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD`. Il confine giallo/verde divide equamente l'intervallo restante, così la barra è visivamente proporzionale indipendentemente dalla dimensione del planner del firmware.

---

## Sistema di blocco

La schermata partecipa a due dimensioni di blocco indipendenti gestite da `UIManager`:

| Tipo di blocco | Trigger | Chiamata a UIManager | Effetto visivo |
|---|---|---|---|
| **Blocco utente** | Passaggio alla posizione 3 quando `axis_count <= 3` | `userSetLockState(true/false)` | Icona di blocco sul chip dell'asse; bip di blocco |
| **Blocco di sistema** | `server_status != "C"` o `canSendData() == false` | `systemSetLockState(true/false)` | Tutti i comandi jog/home/zero disabilitati; etichette attenuate |

Entrambi si combinano in `ui_manager.getLockState()`. Quando è bloccato:
- Tutti i pulsanti interattivi sono visivamente disabilitati (`LV_STATE_DISABLED`).
- Le etichette di posizione sono attenuate usando il token di opacità `text_disabled`.
- Il percorso del comando jog viene interrotto prima dell'invio.
- `updateAxisDisplay()` applica il rilevamento delle modifiche prima di qualsiasi chiamata LVGL per evitare lavoro ridondante a ogni report di stato.

`on_connection_status_update` pianifica un `updateAxisDisplay()` differito di 1 secondo tramite `axis_refresh_timer` per raggruppare rapidi cambiamenti di stato consecutivi ed evitare la saturazione del thread LVGL durante la riconnessione.

---

## Pulsanti di homing

La visibilità viene valutata a ogni chiamata di `updateAxisDisplay()` usando tre helper che leggono da `ESP3DValues`:

| Helper | Indice di valori letto | Restituisce true quando |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | Il valore è `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | Il valore è `"1"` |
| `anyAxisCanHome()` | Scorre tutti gli assi attivi tramite `canHomeAxis` | Almeno un asse restituisce true |

Il layout dei pulsanti si adatta dinamicamente alla combinazione visibile:

Da a14 la riga inferiore contiene da 1 a 4 pulsanti, da sinistra a destra Home, Home All, WCS, Zero (Zero mantiene la sua posizione a destra): 1 = al centro, 2 = sinistra / destra, 3 = sinistra / centro / destra, 4 = la larghezza libera suddivisa in 5 spazi uguali (bordi inclusi: i margini degli slot non lasciano spazio per 4 pulsanti in un'area larga 240 px). La dimensione del pulsante è definita per risoluzione dove quella predefinita non contiene 4 pulsanti (`res_320_240`: 45 px). `updateBottomButtons()` ha il proprio rilevamento delle modifiche, quindi viene chiamato a ogni aggiornamento che può cambiarli: le capacità di homing (`$/axes/*/homing/*` arrivano alcuni secondi dopo la connessione, forse dopo che la schermata è stata creata) e lo stato della macchina. Durante il jog o l'homing viene mostrato solo Stop Jog (centrato).

---

## Jog con manovella (a14)

Manovella hardware ruotata mentre l'elemento jog è attivo ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)):

- Gli eventi dell'encoder LVGL sono solo il **gate di autorizzazione** (`handwheelOnGateEvent`): schermata attiva, elemento jog attivo, modalità che lo consente. Gli scatti effettivamente eseguiti vengono letti dal driver dell'encoder (posizione assoluta campionata ogni 10 ms, nulla va perso, vedi [physical_input.md](physical_input.md)).
- **Sensibilità 0** (classica, `esp3d_jog_wheel_sensitivity`, letta all'ingresso nella schermata): un `$J` per batch, distanza = scatti × passo, alla velocità di avanzamento selezionata. Ogni scatto viene conservato anche quando la macchina non riesce a seguirlo, e fermare la manovella non annulla nulla: 1 scatto = 1 passo completo.
- **Sensibilità 1–100:** la velocità di avanzamento segue la manovella (velocità della manovella × passo, limitata alla velocità di avanzamento selezionata); sopra una soglia di velocità (interpolata in logaritmo tra sensibilità 1 e 100, con isteresi e conferma; calibrata il 2026-10-19: lenta 10–20, normale 20–80, veloce 290–700 scatti/s) uno scatto vale il passo successivo dell'elenco degli assi; la distanza è limitata a quanto la macchina può seguire (backlog stimato) e gli scatti oltre vengono scartati. Non resta nulla in coda, quindi fermare la manovella ferma l'asse senza un annullamento del jog.
- **Inversione** (qualsiasi sensibilità): annullamento del jog `0x85` + eliminazione delle righe di jog in coda, poi il batch opposto viene inviato in un tick successivo (il controller ha bisogno di circa 20 ms per elaborare l'annullamento, `deferredJogSendCb`). Un'inversione è trattata come un riflesso d'emergenza (segnalazione sul campo del 2026-10-14).
- Gli scatti che non possono essere inviati subito (buffer del planner pieno, annullamento appena inviato) vengono conservati e ritentati al tick successivo finché il gate è armato.

## Altre modifiche di a14

- **Barra del planner:** il denominatore (`planner_blocks`) viene risincronizzato a ogni aggiornamento, poiché può arrivare dopo la creazione della schermata; un valore massimo sconosciuto mostra il colore select neutro invece del rosso.
- Gli aggiornamenti che arrivano subito dopo `unsubscribe()` vengono ignorati (stessa protezione di `on_axis_count_update`).
- Il focus iniziale viene ripristinato con `setFocusedItem(id, true)` (nessun bip alla creazione).
- Il badge WCS viene aggiornato a ogni apertura (grbl / grblHAL riportano lo stato del parser solo alla connessione; `$G` viene reinviato quando connesso).

---

## Integrazione del componente Panel

`PanelComponent` gestisce tre elementi navigabili con l'encoder. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per il contratto completo di `PanelComponent`.

| Elemento | Oggetto LVGL | Interazione con la modalità del panel | Azione dell'encoder |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING (OK) | Ciclo dei preset del passo (±1 slot, passa a Custom) |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING (OK) | Ciclo dei preset della velocità di avanzamento (±1 slot, passa a Custom) |
| `jog_item_id` | `position_btn` | Sempre EDITING quando ha il focus | Esegue un jog singolo nella direzione dell'encoder |

La callback unificata `onPanelEvent()` gestisce tutti gli eventi del panel e applica il cambio automatico di modalità:

- Mettendo a fuoco `jog_item_id` mentre si è in **NAVIGATION** → cambio automatico a **JOG_SEQUENTIAL**.
- Mettendo a fuoco `step_item_id` o `feedrate_item_id` mentre si è in **JOG_SEQUENTIAL** → ritorno automatico a **NAVIGATION**.
- `suppress_focus_event_` impedisce la rientranza durante le transizioni programmatiche.

> **Schede solo touch** (`!ESP3D_HARDWARE_ENCODER_FEATURE`): l'encoder è emulato quando un elemento del panel è attivo. `setEncoderEmulation(true)` rimappa il pulsante 1 sul passo CW e il pulsante 2 sul passo CCW, scambiando le icone di conseguenza. Vedi [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) per l'architettura completa dell'emulazione.

---

## Sottoscrizioni agli eventi

```mermaid
graph LR
    subgraph "Sottoscrizioni ESP3DValues attive finché lo schermo è attivo"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar valore + colore"]
    V4 --> A4["UIManager system lock\naxis_refresh_timer"]
    V5 --> A5["position_big_label (WPos)"]
    V6 --> A6["position_small_label (MPos)"]
```

Tutte le sottoscrizioni vengono pulite in `prepareForDestruction()`. Ogni callback protegge dalla consegna successiva alla disiscrizione (uno snapshot di valore in coda può arrivare anche dopo che `unsubscribe()` ha terminato) con una guardia `jog_screen_obj_instance->isValid()` all'ingresso.

---

## Ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as Creazione di jogScreen
    participant Phase1 as LVGL timer fase 1
    participant Phase2 as LVGL timer fase 2
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton, createPositionButton, createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy CB
    JogCreate->>Phase1: lv_timer_create rinviato

    Phase1-->>Screen: FirmwareStatusComponent, ConnectionStatusComponent, pulsanti step/feedrate, barra del planner
    Phase1->>Phase2: lv_timer_create rinviato

    Phase2-->>Screen: home/zero/modifica pulsanti, setupPanelItems, setupEventCallbacks, setupSubscriptions, updateAxisDisplay

    Note over Screen: Schermata completamente interattiva

    Caller->>JogCreate: Pulsante Indietro rilasciato
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: annulla tutte le sottoscrizioni, elimina i componenti, rimuove le callback
    Screen-->>Screen: LVGL LV_EVENT_DELETE genera onScreenDestroy
    Screen-->>Screen: elimina jog_screen_obj_instance, annulla la registrazione da UIManager
```

La creazione è suddivisa in due fasi differite di timer LVGL (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` tra l'una e l'altra) per restare entro il budget ed evitare di affamare le altre attività LVGL durante il picco di inizializzazione.

Lo stato del focus e della modifica (`last_focused_item_id`, `last_focused_was_editing`) sopravvive alle transizioni di schermata. Al ritorno dalla schermata di inserimento del valore personalizzato viene ripristinato l'elemento del pannello precedentemente attivo e la sua modalità di modifica esattamente come erano prima della transizione.

---

## Riepilogo del flusso di dati

```mermaid
flowchart TD
    FW["CNC Firmware\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues observable"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|report di stato analizzati| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "callback di jog_screen"
        CB1["on_connection_status_update - blocco del sistema"]
        CB2["on_axis_count_update - re-inizializzazione dei valori degli assi"]
        CB3["on_positions_update - etichette WPos/MPos con throttling"]
        CB4["on_planner_buffer_update - barra di avanzamento"]
        CB5["on_pins_state_update - indicatori dei pin"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|lettura su richiesta da canHomeAxis| HBTNupdate["visibilità del pulsante home"]

    subgraph "Ingresso utente"
        SW["Interruttore hardware - switch_event_cb"]
        ENC["Encoder - encoder_event_handler"]
        BTN["Pulsanti virtuali - onButton0/1/2 Press/Release"]
        TOUCH["Chip asse touch - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|Step ON_CHANGE| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE feedrate| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE jog| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL Btn0/2 pressione| executeJog
    MODE -->|JOG_CONTINUOUS Btn0/2 pressione-rilascio| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## Costanti e soglie principali

| Costante | Valore | Scopo |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | Numero minimo di blocchi liberi del planner prima dell'invio di un comando jog |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | Distanza inviata per il jog lineare continuo (X/Y/Z) |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | Distanza inviata per il jog rotativo continuo (A/B/C) |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Intervallo di throttling per gruppo per gli aggiornamenti delle etichette WPos/MPos |
| periodo di `position_flush_timer` | 300 ms | Timer che sincronizza le etichette dopo un aggiornamento con throttling quando il movimento si arresta |
| soglia della strategia di arresto del jog continuo | 1 000 ms | Durata oltre la quale si preferisce l'annullamento realtime allo svuotamento della coda |

---

## Documentazione correlata

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — architettura complessiva dell'interfaccia basata su schermate, `GenericScreen`, `UIManager` e modello di threading LVGL
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — pattern di transizione sicuri per i timer utilizzati da `cleanup_timer_cb` e `transition_timer_cb`
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — sottosistema dell'encoder hardware, dell'interruttore a 4 posizioni e dei pulsanti virtuali
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) — emulazione dell'encoder per schede solo touch (Button 1/2 rimappati su passi CW/CCW)
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — pipeline GCode, `purgeByRequestId` e sistema di priorità utilizzato dai comandi jog e cancel
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — controllo di flusso del buffer del planner a cui fa riferimento la barra di avanzamento
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyButtonDefaultStyle` e costanti dei token colore utilizzate in tutta questa schermata


## Documenti di progettazione (repository)

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
