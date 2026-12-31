---
title: "Modulo firmware_status"
---

# Modulo firmware_status

## Introduzione

Il modulo `firmware_status` è un modulo dell'interfaccia utente specifico per CNC che mostra all'operatore lo stato in tempo reale del firmware CNC connesso. È composto da due elementi complementari:

| Elemento | File | Ruolo |
|---|---|---|
| **FirmwareStatusComponent** | `main/display/cnc/components/firmware_status.h` | Icona compatta sempre visibile, incorporata in altre schermate. Facendo clic su di essa si apre la visualizzazione a schermo intero. |
| **FirmwareStatusScreen** | `main/display/cnc/screens/firmware_status_screen.h/.cpp` | Visualizzazione a schermo intero con intestazione dinamica, cronologia dei messaggi scorrevole e pulsanti di controllo contestuali. |

Entrambi gli elementi sono consumatori puri. Tutto lo stato CNC arriva tramite il bus osservabile `esp3dXValues` (vedi [values](values.md)) e i dati sottostanti sono forniti dal servizio handler GCode specifico del target (vedi [Integrazione del firmware CNC](CNC_Firmware_Integration.md)).

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph Data_Providers["Fornitori di dati (altri moduli)"]
        GH["esp3dGcodeHandler\n(Parser del firmware CNC)"]
        SH["esp3d_system_message_history\n(Log di sistema della pulsantiera)"]
        XV["esp3dXValues\n(Bus osservabile)"]
    end

    subgraph firmware_status_module["Modulo firmware_status"]
        FSC["FirmwareStatusComponent\n(Widget icona incorporata)"]
        FSS["FirmwareStatusScreen\n(Vista a schermo intero)"]
    end

    subgraph Host_Screens["Schermate host"]
        JS["Schermata jog"]
        SS["Schermata di stato"]
        OS["Altre schermate CNC"]
    end

    GH -->|"firmware_status\nmessage_history"| XV
    SH -->|"local_message_history"| XV

    XV -->|"subscribe(firmware_status)"| FSC
    XV -->|"subscribe(connection_status)"| FSC
    XV -->|"subscribe(firmware_status\nmessage_history\nlocal_message_history)"| FSS

    FSC -->|"integrato in"| JS
    FSC -->|"integrato in"| SS
    FSC -->|"integrato in"| OS

    FSC -->|"clic → apri"| FSS

    GH -->|"getMessageHistory()"| FSS
    SH -->|"get_history()"| FSS
```

---

## Componente 1: FirmwareStatusComponent

### Scopo

`FirmwareStatusComponent` è un widget LVGL riutilizzabile che le schermate host integrano per offrire agli operatori una vista persistente e immediata dello stato del firmware CNC. È un'icona cliccabile: toccandola si passa a `FirmwareStatusScreen`.

### Configurazione

```cpp
// firmware_status.h
struct FirmwareStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_LEFT;
    int32_t x_offset = 0;
    int32_t y_offset = 0;
    ESP3DScreenType return_screen = ESP3DScreenType::main;
    void (*prepare_parent_screen_destruction)(void) = nullptr;
};
```

| Campo | Descrizione |
|---|---|
| `align` | Ancora di allineamento LVGL all'interno del contenitore genitore |
| `x_offset` / `y_offset` | Offset di posizione rispetto al punto di ancoraggio |
| `return_screen` | Schermata a cui tornare quando l'operatore chiude `FirmwareStatusScreen` |
| `prepare_parent_screen_destruction` | Callback opzionale invocata prima che la schermata host venga distrutta durante la transizione di navigazione |

### Struttura visiva

```
┌─────────────────────────┐
│  [Status Icon]          │  ← lv_img (icon changes with firmware state)
│  [Press Circle]         │  ← feedback circle on tap
└─────────────────────────┘
```

L'immagine dell'icona corrisponde ai valori di `ESP3DFirmwareState` (definiti in `main/display/cnc/esp3d_firmware_states.h`):

| Stato | Variabile icona | Significato |
|---|---|---|
| `Unknown` | `status_s` | Non connesso / stato sconosciuto |
| `idle` | `idle_s` | Macchina inattiva, pronta |
| `run` | `run_s` | Esecuzione di un lavoro |
| `alarm` | `alarm_s` | Condizione di allarme |
| `check` | `check_s` | Modalità di controllo (dry run) |
| `door` | `door_s` | Interblocco porta aperto |
| `hold` | `hold_s` | Feed hold attivo |
| `home` | `home_s` | Ciclo di homing |
| `sleep` | `sleep_s` | Modalità sleep |
| `jog` | `jog_s` | Movimento jog |
| `tool` | `tools_s` | Cambio utensile |
| `error` | `error_s` | Stato di errore |

### Sottoscrizioni ai valori

| Indice | Handler | Effetto |
|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `static_on_status_update` | Ridisegna l'icona in base al nuovo stato del firmware |
| `ESP3DValuesIndex::server_status` | `static_on_connection_update` | Mostra o nasconde il componente in base alla disponibilità della connessione |

**Overflow dell'input (a14):** finché `gcodeHostService.inputOverflowLatched()` è true, l'icona mostra `error` qualunque sia lo stato della CNC, finché l'utente non preme Restart in `FirmwareStatusScreen` (che chiama `gcodeHostService.resetAll()`). L'ultimo stato ricevuto viene conservato in `current_state_`.

**Aggiornamento del tema (a14):** `updateThemeColor()` riapplica il colore del bordo del cerchio di pressione (`ESP3D_ACCENT_SELECT_COLOR`) e ridisegna l'icona da `current_state_`. La schermata delle impostazioni lo chiama durante l'anteprima del tema in tempo reale e quando un tema viene applicato.

**Costruzione (a14):** il costruttore non lancia più eccezioni (le chiamate usano `new (std::nothrow)` e controllano `isValid()`; un'eccezione arriverebbe a `std::terminate`). In caso di errore esce immediatamente dopo aver annullato ciò che ha già fatto (sottoscrizioni ai valori, registrazione del componente) e il distruttore salta quindi `prepareForDestruction()`.

### Flusso di navigazione

```mermaid
sequenceDiagram
    participant Operator
    participant FSC as FirmwareStatusComponent
    participant Timer as open_status_screen_cb (LVGL timer)
    participant FSScreen as FirmwareStatusScreen

    Operator->>FSC: Tocca l'icona
    FSC->>FSC: on_click_event()
    FSC->>Timer: lv_timer_create (esecuzione singola)
    Timer->>FSScreen: firmwareStatusScreen::create(config)
    FSScreen-->>Operator: Vista a schermo intero visualizzata
```

L'indirezione tramite timer mantiene la callback di evento LVGL breve e non bloccante (vincolo LVGL: nessun lavoro pesante all'interno delle callback di evento; nessuna distruzione della schermata dall'interno di un evento). Una volta creato il timer, il componente chiama `ui_manager.beginScreenTransition()`: il segnale di transizione globale comunica al codice esterno al flusso della schermata (l'avviso critico) che una transizione è in sospeso (vedi [ui_core.md](ui_core.md)).

### Helper di posizione statica

```cpp
static int32_t    get_x_position(bool get_orientation = true);
static int32_t    get_y_position(bool get_orientation = true);
static lv_align_t get_alignment(bool get_orientation = true);
```

Questi helper permettono alle schermate host di posizionare il componente in modo coerente in tutte le orientazioni dello schermo senza duplicare il calcolo del layout.

---

## Componente 2: FirmwareStatusScreen

### Scopo

`FirmwareStatusScreen` è la vista di dettaglio a schermo intero. Fornisce:
- Un'**intestazione di stato** il cui colore di sfondo riflette l'urgenza dello stato del firmware.
- Un **elenco di messaggi scorrevole** che può visualizzare sia i messaggi del firmware CNC remoto (`MSG:ERR`, `MSG:INFO`) sia i messaggi di sistema locali propri della pulsantiera.
- **Pulsanti di azione contestuali** le cui icone e il cui comportamento si adattano all'attuale stato del firmware.
- **Scorrimento con encoder** per l'elenco di messaggi (encoder hardware o modalità di scorrimento con pulsante virtuale).

### Configurazione

```cpp
// firmware_status_screen.h
struct FirmwareStatusScreenConfig {
    ESP3DScreenType return_screen = ESP3DScreenType::main;
};
```

`return_screen` è la schermata ricreata quando l'operatore preme Indietro. Non esiste la callback `prepare_parent_screen_destruction` perché la schermata genitore viene sempre ricreata tramite `createScreen()`, non ripristinata da uno stato salvato.

### Layout della schermata

```
┌──────────────────────────────────────────────┐
│ [Icon]  [STATUS TEXT]           title_section │  ← color-coded by state
├──────────────────────────────────────────────┤
│     [RemoteName / LocalName  ⟳]              │  ← source_toggle_bar (clickable)
├──────────────────────────────────────────────┤
│                                              │
│  MSG: Latest message (newest first)          │  ← message_list
│  MSG: Older message                          │    (scrollable, flex-column)
│  MSG: Oldest visible                         │
│  ...                                         │
│                                              │
├──────────────────────────────────────────────┤
│  [Action]     [Secondary]       [Back]       │  ← VirtualButtonsComponent
└──────────────────────────────────────────────┘
```

### Mappa stato → visualizzazione

| Stato del firmware | Token del colore dell'intestazione | Pulsante principale | GCode inviato | Pulsante secondario | GCode inviato |
|---|---|---|---|---|---|
| `ALARM` | `ESP3D_ACCENT_ALERT_COLOR` | `alarm_off_b` | `$X` (sblocco) | `soft_reset_b` | `0x18` (soft reset) |
| `HOLD` | `ESP3D_ACCENT_ACTION_COLOR` | `play_b` | `~` (ripresa) | `status_query_b` | `?` (richiesta di stato) |
| `RUN` | `ESP3D_ACCENT_SELECT_COLOR` | `hold_feed_b` | `!` (pausa avanzamento) | `status_query_b` | `?` (richiesta di stato) |
| `JOG` | `ESP3D_ACCENT_SELECT_COLOR` | `stop_jog_b` | `0x85` (annullamento jog) | `status_query_b` | `?` (richiesta di stato) |
| `IDLE` | `ESP3D_ACCENT_ACTIVE_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (richiesta di stato) |
| `ERROR` | `ESP3D_ACCENT_ALERT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (richiesta di stato) |
| Altri | `ESP3D_ACCENT_SELECT_COLOR` | `soft_reset_b` | `0x18` (soft reset) | `status_query_b` | `?` (richiesta di stato) |

Il pulsante Indietro (pulsante 2) naviga sempre a `return_screen`. Nessuno dei pulsanti contestuali chiude la schermata — l'operatore può inviare più comandi senza uscire dalla vista.

**Soft reset (a14):** prima di inviare `0x18`, l'azione di soft reset chiama `gcodeHostService.resetAll()`. Il controller scarta il proprio buffer durante il reset, quindi la riga in corso non verrebbe mai confermata e l'host attenderebbe all'infinito; `resetAll()` elimina le code dell'host e azzera anche il latch di overflow dell'input. Una richiesta di stato `?` segue il reset.

**Input overflow (a14):** finché `gcodeHostService.inputOverflowLatched()` è true, l'intestazione mostra `ERROR` (e i pulsanti ERROR, con Restart) sopra lo stato della CNC, finché Restart non azzera il latch. Vedi [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md), "Lost Lines, Input Overflow and Resets".

Il pulsante secondario usa l'icona `status_query_b` (frecce di aggiornamento con un `?`), quindi si legge come "richiedi lo stato della CNC" anziché come un aggiornamento locale.

### Sottoscrizioni dei valori

| Indice | Origine | Handler | Effetto |
|---|---|---|---|
| `ESP3DValuesIndex::firmware_status` | `esp3dGcodeHandler` | `onFirmwareStatusUpdate` | Aggiorna il colore dell'intestazione, l'icona, il testo del titolo e il set di pulsanti |
| `ESP3DValuesIndex::message_history` | `esp3dGcodeHandler` | `onMessageHistoryUpdate` | Ricrea l'elenco dei messaggi quando l'origine Remote è attiva |
| `ESP3DValuesIndex::local_message_history` | `esp3d_system_message_history` | `onMessageHistoryUpdate` | Ricrea l'elenco dei messaggi quando l'origine Local è attiva |

---

## Avviso critico (`criticalAlert`)

**File:** `main/display/cnc/components/critical_alert.h/.cpp` (nuovo in a14). `criticalAlert::begin()` viene chiamato una volta da `UIManager::initialize()` (task LVGL).

L'avviso critico apre una casella di messaggio di errore **sopra qualsiasi schermata sia attiva** quando una condizione generata fuori dall'UI richiede l'utente. Tipi (valore `<kind>[:<details>]`):

- `overflow` — eliminazione dell'input overflow: casella di errore, OK = Recover (sequenza di seguito).
- `mpg_required` (solo grblHAL, 2026-12-03) — `error:78` sulla porta MPG con l'impostazione della modalità MPG della pulsantiera disattivata (vedi [grblHAL_pendant_connection_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md) §4.5): casella InformationWithAction "Enable MPG mode in the pendant settings.", pulsante azione `take_token_b` = scrivere `esp3d_mpg_enabled` = 1 + `requestMpgModeReload()`, OK = chiudi; ritorna alla schermata attiva. Non è un avviso bloccante (`shown_` non impostato): viene generato di nuovo a ogni tentativo rifiutato (l'handler azzera il valore e poi lo imposta, poiché ESP3DValues notifica solo ai cambiamenti), ignorato mentre è visualizzata una casella di messaggio, sostituito da un avviso `overflow` se ancora in sospeso.

```mermaid
sequenceDiagram
    participant GH as task host gcode
    participant XV as esp3dXValues
    participant CA as criticalAlert (task LVGL)
    participant UIM as UIManager
    participant MB as messageBoxScreen

    GH->>XV: imposta critical_alert "overflow:<details>"
    XV->>CA: onCriticalAlert()
    CA->>CA: costruire titolo + contenuto, avviare il timer di riprova (100 ms)
    loop finché non è sicuro
        CA->>UIM: isScreenTransitionPending()? getActiveScreen()? getActiveScreenDestructor()?
    end
    CA->>MB: create(Error, prepare = distruttore schermata attiva, OK = onRecover)
    MB-->>CA: OK premuto
    CA->>GH: resetAll(), poi soft reset 0x18 + interrogazione ? status
```

- Il task dell'host gcode pubblica `ESP3DValuesIndex::critical_alert` come `"<kind>[:<details>]"`; un valore vuoto lo pulisce (e annulla un'apertura in sospeso). Le callback dei valori vengono eseguite nel task LVGL.
- `overflow` usa le etichette tradotte `input_overflow_title` / `input_overflow_msg` con i dettagli tra parentesi; qualsiasi altro tipo mostra il titolo di errore generico con il valore grezzo.
- L'apertura segue il Pattern 3 di [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md), con come distruttore la schermata attiva registrata in `UIManager::registerScreen()`. Il timer riprova ogni `CRITICAL_ALERT_RETRY_MS` (100 ms) finché non è sicuro: c'è una transizione di schermata rinviata in sospeso, non c'è una schermata attiva, un aggiornamento del firmware è in corso (non viene mai interrotto) oppure una casella di messaggio è già visualizzata (istanza singola, non può sostituire se stessa).
- OK (`onRecover`) chiama `gcodeHostService.resetAll()`, invia un soft reset (priorità alta) e una query di stato, e la casella di messaggio torna alla schermata principale.

---

## Flusso dei dati

```mermaid
flowchart LR
    subgraph CNC_Transport["Trasporto CNC (altro modulo)"]
        RX["Seriale / BT / USB RX\nesp3d_rendering_client"]
    end

    subgraph GCodeHandler["GCode Handler (altro modulo)"]
        Parse["processCommand()\nanalizza le righe di stato + MSG:"]
        MH["addMessageToHistory()\ndeque _message_history\n[protetto da pthread_mutex]"]
    end

    subgraph SystemLog["Registro di sistema (altro modulo)"]
        SysMsg["esp3d_system_message_history\ndeque [protetto da mutex]"]
    end

    subgraph Values["Bus esp3dXValues"]
        FV["firmware_status"]
        MHV["message_history"]
        LMV["local_message_history"]
    end

    subgraph FirmwareStatusScreen["FirmwareStatusScreen  (LVGL / Core 1)"]
        FSU["onFirmwareStatusUpdate()\n→ updateStatusDisplay()\n→ updateButtonsForStatus()"]
        MHU["onMessageHistoryUpdate()\n→ refreshMessageList()"]
        GL["snapshot di getMessageHistory()\no snapshot di get_history()"]
    end

    RX --> Parse
    Parse -->|"set_value(firmware_status)"| FV
    Parse --> MH
    MH -->|"set_value(message_history)"| MHV
    SysMsg -->|"set_value(local_message_history)"| LMV

    FV --> FSU
    MHV --> MHU
    LMV --> MHU
    MHU --> GL
    MH -->|"getMessageHistory()"| GL
    SysMsg -->|"get_history()"| GL
```

### Anti-churn con scorrimento persistente

`refreshMessageList()` ricostruisce la lista di figli LVGL solo quando la vista è già posizionata in cima (messaggi più recenti). Se l'operatore ha spostato lo scorrimento verso il basso per rivedere i messaggi più vecchi, le notifiche di aggiornamento in arrivo vengono ignorate silenziosamente finché l'operatore non torna in cima. Questo impedisce a un flusso rapido di messaggi firmware in arrivo di contrastare la posizione di scorrimento dell'operatore.

---

## Commutazione della sorgente dei messaggi

La barra di commutazione della sorgente consente all'operatore di passare la lista dei messaggi da una sorgente all'altra a runtime senza lasciare la schermata:

```
Remote  (default) → esp3dGcodeHandler.getMessageHistory()
                    Shows CNC firmware MSG:ERR and MSG:INFO lines
                    Error lines: ESP3D_INDICATOR_ERROR_COLOR
                    Info lines:  ESP3D_INDICATOR_INFO_COLOR

Local             → esp3d_system_message_get_history()
                    Shows pendant system messages (e.g. resource/theme warnings)
                    Error:   ESP3D_INDICATOR_ERROR_COLOR
                    Warning: ESP3D_INDICATOR_WARNING_COLOR
                    Info:    ESP3D_INDICATOR_INFO_COLOR
```

`onMessageHistoryUpdate()` confronta l'indice della notifica in arrivo con la sorgente attualmente visibile e ridisegna solo quando corrispondono, evitando lavoro LVGL inutile per la sorgente nascosta.

---

## Interazione tra encoder e scorrimento

### Encoder hardware (`ESP3D_HARDWARE_ENCODER_FEATURE` definito)

La schermata registra `onEncoderEvent()` su `LV_EVENT_KEY`. A ogni passo dell'encoder:
1. Controlla i limiti di scorrimento (`lv_obj_get_scroll_top` / `lv_obj_get_scroll_bottom`).
2. Riproduce un beep direzionale (`ESP3D_MOVEMENT_FORWARD_BEEP` / `ESP3D_MOVEMENT_BACKWARD_BEEP`).
3. Scorre di `ENCODER_SCROLL_STEP` (15 px) tramite `lv_obj_scroll_by(..., LV_ANIM_ON)`.

### Pulsanti virtuali (senza encoder hardware)

```mermaid
stateDiagram-v2
    [*] --> Normal : schermata creata
    Normal --> ScrollMode : l'operatore tocca l'elenco dei messaggi
    ScrollMode --> Normal : l'operatore tocca il pulsante 0 (esce dalla modalità di scorrimento)
    ScrollMode --> ScrollMode : pulsante 1 → scorri verso l'alto\npulsante 2 → scorri verso il basso
    Normal --> Normal : pulsante 0 = azione contestuale\npulsante 1 = azione secondaria\npulsante 2 = indietro
```

In modalità di scorrimento, i pulsanti 1 e 2 emettono passi sintetici dell'encoder (`emitEncoderStep(±1)`) che vengono elaborati da `onEncoderEvent()`, mantenendo la logica di scorrimento in un unico punto ed eliminando la duplicazione del codice.

---

## Ciclo di vita della schermata

```mermaid
sequenceDiagram
    participant Caller as Chiamante (FirmwareStatusComponent\no altra schermata)
    participant FSS as FirmwareStatusScreen
    participant XV as esp3dXValues
    participant UIManager

    Caller->>FSS: firmwareStatusScreen::create(config)
    FSS->>FSS: Creare GenericScreen (pulsanti, contenitore)
    FSS->>FSS: Creare l'interfaccia (sezione titolo, barra di attivazione, elenco messaggi)
    FSS->>XV: subscribe(firmware_status)
    FSS->>XV: subscribe(message_history)
    FSS->>XV: subscribe(local_message_history)
    FSS->>UIManager: registerScreen(firmware_status, prepareForDestruction)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_DELETE → onScreenDestroy)
    FSS->>FSS: lv_obj_add_event_cb(LV_EVENT_KEY   → onEncoderEvent)

    note over FSS: La schermata è attiva - riceve gli aggiornamenti dei valori

    Caller->>FSS: L'operatore preme Indietro
    FSS->>FSS: cleanup_timer_cb → prepareForDestruction()
    FSS->>XV: unsubscribe(firmware_status)
    FSS->>XV: unsubscribe(message_history)
    FSS->>XV: unsubscribe(local_message_history)
    FSS->>FSS: GenericScreen::prepareForDestruction()
    FSS->>FSS: transition_timer_cb → createScreen(return_screen)

    note over FSS: LVGL elimina l'oggetto schermata

    FSS->>UIManager: unregisterScreen(firmware_status)
    FSS->>FSS: elimina screen_instance_
```

Regole principali del ciclo di vita (coerenti con il pattern di transizione tra schermate usato in tutto il progetto):

- **Nessuna distruzione diretta della schermata all'interno delle callback di evento.** Tutte le transizioni passano da timer LVGL one-shot (`cleanup_timer_cb` → `prepareForDestruction` → `transition_timer_cb`).
- `prepareForDestruction()` è idempotente (protetto da `is_prepared_for_destruction_`). `LV_EVENT_DELETE` lo chiama in sicurezza una seconda volta se il percorso del timer è già stato eseguito.
- Dopo l'annullamento della sottoscrizione, tutti i puntatori statici dell'interfaccia (`title_label_`, `message_list_`, ecc.) vengono impostati a `nullptr`, così che le callback di sottoscrizione obsolete non possano accedere a oggetti LVGL già liberati.

---

## Dipendenze

```mermaid
graph LR
    FM["firmware_status\n(questo modulo)"]

    LVGL["LVGL\n(rendering dell'interfaccia)"]
    XV["esp3dXValues\n(bus osservabile)"]
    GH["esp3dGcodeHandler\n(integrazione firmware CNC)"]
    SH["esp3d_system_message_history\n(log di sistema pendant)"]
    GS["GenericScreen\n(schermata base)"]
    VB["VirtualButtonsComponent\n(barra dei pulsanti)"]
    UIM["UIManager\n(registro schermate e stili)"]
    FS["ESP3DFirmwareState\n(enum degli stati)"]
    ST["ESP3DScreenType\n(router delle schermate)"]

    FM --> LVGL
    FM --> XV
    FM --> GH
    FM --> SH
    FM --> GS
    FM --> VB
    FM --> UIM
    FM --> FS
    FM --> ST
```

| Dipendenza | Documentazione del modulo | Ruolo |
|---|---|---|
| LVGL | — | Creazione di tutti gli oggetti dell'interfaccia, layout, eventi e rendering |
| `esp3dXValues` | [values](values.md) | Bus osservabile; il modulo si sottoscrive a tre indici |
| `esp3dGcodeHandler` | [Integrazione del firmware CNC](CNC_Firmware_Integration.md) | Fornitore dello storico dei messaggi remoti e sink dei comandi GCode |
| `esp3d_system_message_history` | [esp3d_core](esp3d_core.md) | Fornitore dello storico dei messaggi locali (pulsantiera) |
| `GenericScreen` | [Framework UI e schermate](UI_Framework_and_Screens.md) | Schermata base che fornisce il contenitore, il supporto per la rotazione e la barra dei pulsanti |
| `VirtualButtonsComponent` | [Framework UI e schermate](UI_Framework_and_Screens.md) | Barra con tre pulsanti con aggiornamenti di icona e colore a runtime |
| `UIManager` | [Framework UI e schermate](UI_Framework_and_Screens.md) | Applicazione dello stile, registro delle schermate, angolo di orientamento |
| `ESP3DFirmwareState` | — (`esp3d_firmware_states.h`) | Enum di stato canonica condivisa con il mapper delle icone di `FirmwareStatusComponent` |
| `ESP3DScreenType` | — | Identificatori di schermata tipizzati per il router |

---

## Note su threading e sicurezza

| Criticità | Mitigazione |
|---|---|
| La deque `_message_history` scritta dal task RX CNC (Core 0) | `pthread_mutex_t` nel fornitore; i chiamanti creano sempre uno snapshot tramite `getMessageHistory()` — la deque live non viene mai iterata direttamente |
| La deque `esp3d_system_message_history` scritta dagli hook di logging | Mutex nel fornitore; i chiamanti usano `esp3d_system_message_get_history()` che restituisce una copia snapshot |
| Callback di sottoscrizione ai valori invocate sul Core 1 (task LVGL) | Tutti gli aggiornamenti degli oggetti LVGL restano all'interno delle callback di sottoscrizione — nessuna chiamata LVGL cross-core |
| Eliminazione della schermata dentro le callback di evento LVGL | Proibito; tutti i percorsi di distruzione usano timer LVGL one-shot per rinviare il lavoro fuori dal contesto dell'evento |
| Flusso rapido di messaggi del firmware vs. posizione di scroll dell'operatore | Controllo di sticky-scroll in `refreshMessageList()` — ricostruisce la lista dei figli solo quando la vista è agganciata in cima |

---

## Riferimento delle funzioni principali

### FirmwareStatusComponent

| Funzione | Descrizione |
|---|---|
| `FirmwareStatusComponent(parent, host_screen, config, angle)` | Crea il widget dell'icona e si sottoscrive agli aggiornamenti dei valori (nessuna eccezione; verificare `isValid()`) |
| `updateThemeColor()` | Riapplica i colori dipendenti dal tema (cerchio di pressione, icona) |
| `~FirmwareStatusComponent()` | Annulla la sottoscrizione ai valori e distrugge gli oggetti LVGL |
| `updateOrientation(angle)` | Riposiziona l'icona per una nuova rotazione del display |
| `updatePosition(align, x, y)` | Sposta l'icona all'interno del genitore |
| `updateConfig(config)` | Aggiorna la schermata di ritorno e la callback di distruzione |
| `prepareForDestruction()` | Annulla la sottoscrizione ai valori prima che la schermata host venga distrutta |
| `get_x_position(orientation)` | Statica: restituisce l'offset X in base all'orientamento |
| `get_y_position(orientation)` | Statica: restituisce l'offset Y in base all'orientamento |
| `get_alignment(orientation)` | Statica: restituisce l'allineamento LVGL in base all'orientamento |

### FirmwareStatusScreen (namespace `firmwareStatusScreen`)

| Funzione | Descrizione |
|---|---|
| `create(config)` | Crea e registra la schermata completa |
| `onFirmwareStatusUpdate(idx, value, action)` | Callback di sottoscrizione: aggiorna il colore dell'intestazione, l'icona e l'insieme dei pulsanti |
| `onMessageHistoryUpdate(idx, value, action)` | Callback di sottoscrizione: ricostruisce condizionalmente la lista dei messaggi per la sorgente attiva |
| `onSourceTogglePressed(e)` | Alterna la sorgente della lista dei messaggi tra Remoto (firmware) e Locale (pulsantiera) |
| `onEncoderEvent(e)` | Gestisce i passi dell'encoder hardware per scorrere la lista dei messaggi |
| `on_action_press/release(idx, ...)` | Pulsante 0: invia il comando GCode appropriato al contesto |
| `on_secondary_press/release(idx, ...)` | Pulsante 1: invia il comando secondario (soft reset per ALARM, interrogazione dello stato negli altri casi) |
| `on_back_press/release(idx, ...)` | Pulsante 2: avvia la transizione basata su timer verso `return_screen` |
| `cleanup_timer_cb(timer)` | Esegue `prepareForDestruction()` e poi arma il timer di transizione |
| `transition_timer_cb(timer)` | Chiama `createScreen(next_screen_target_)` per ricreare la schermata genitore |
| `onScreenDestroy(e)` | Handler di `LV_EVENT_DELETE`: annulla la registrazione in UIManager ed elimina l'istanza |

---

## Documentazione correlata

- [Framework UI e schermate](UI_Framework_and_Screens.md) — classe base `GenericScreen`, pattern del ciclo di vita delle schermate, macro di transizione
- [Integrazione del firmware CNC](CNC_Firmware_Integration.md) — servizio del gestore GCode, fornitore dello storico dei messaggi, costanti dei comandi realtime
- [values](values.md) — bus osservabile `ESP3DValues`, modello di sottoscrizione, indici dei valori (`critical_alert`)
- [ui_core](ui_core.md) — distruttori del registro delle schermate e segnale di transizione globale usato dall'avviso critico
- [esp3d_core](esp3d_core.md) — storico dei messaggi di sistema (`ESP3DSystemMessage`, `ESP3DSystemMessageType`)
- [theme_palette](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — token di colore semantici referenziati nella mappatura stato-colore
- [development](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) — gestione di icone e font (variabili di icona come `idle_s`, `alarm_s`)
