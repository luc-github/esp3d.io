---
title: "grbl_module_connection_status"
---

# grbl_module_connection_status

## Introduzione

`grbl_module_connection_status` è il **widget indicatore di stato della connessione** specifico del firmware grbl. È un componente LVGL compatto e cliccabile visualizzato nell'angolo in alto a destra delle schermate CNC. Il widget riflette lo stato di connessione in tempo reale tra la pulsantiera e un controller CNC grbl combinando due segnali di stato indipendenti (livello di trasporto + livello server/applicazione) in un'unica icona, e apre la schermata completa [connection_status_screen](connection_status_screen.md) quando l'utente la tocca.

**File sorgente:** `main/display/cnc/grbl/components/connection_status.h`

---

## Panoramica dell'architettura

Il componente si colloca all'intersezione tra il livello dell'interfaccia web e il sistema di valori reattivi. Possiede i propri oggetti LVGL, si sottoscrive direttamente a `ESP3DValues` per gli aggiornamenti in tempo reale e delega la gestione dettagliata della connessione a una vista dedicata a schermo intero.

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Screens)"]
        CSS[ConnectionStatusComponent\ngrbl/components/connection_status.h]
        CFG[ConnectionStatusConfig]
    end

    subgraph host_screens["Schermate host (grbl)"]
        JS[jog_screen]
        SS[status_screen]
        PS[probe_screen]
        CTS[change_tool_screen]
        FS[files_screen]
    end

    subgraph common_screens["Schermate comuni"]
        CSScreen[connection_status_screen\ncommon/screens/]
    end

    subgraph values["Core - ESP3DValues"]
        CV[connection_status\nESP3DValuesIndex]
        SV[server_status\nESP3DValuesIndex]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    host_screens -->|"integra (genitore lv_obj_t*)"| CSS
    CSS -->|sottoscrive| CV
    CSS -->|sottoscrive| SV
    CSS -->|clic → timer → createScreen| SR
    SR -->|crea| CSScreen
    CFG -->|"configura"| CSS
    CSScreen -->|legge gli stessi valori| CV
    CSScreen -->|legge gli stessi valori| SV
```

---

## Diagramma delle relazioni tra i componenti

```mermaid
classDiagram
    class ConnectionStatusConfig {
        +lv_align_t align = LV_ALIGN_TOP_RIGHT
        +int32_t x_offset = 0
        +int32_t y_offset = 0
        +ESP3DScreenType return_screen = main
        +void (*prepare_parent_screen_destruction)()
    }

    class ConnectionStatusComponent {
        +ConnectionStatusComponent(parent, host_screen, config, angle)
        +~ConnectionStatusComponent()
        +updateOrientation(angle) void
        +updatePosition(align, x, y) void
        +updateConfig(config) void
        +prepareForDestruction() void
        +isValid() bool
        +get_x_position(use_orientation) int32_t$
        +get_y_position(use_orientation) int32_t$
        +get_alignment(use_orientation) lv_align_t$
        +getHostScreen() ESP3DScreenType$
        -img_ lv_obj_t*
        -spinner_ lv_obj_t*
        -click_container_ lv_obj_t*
        -press_circle_ lv_obj_t*
        -is_valid_ bool
        -is_connection_ok_ bool
        -orientation_ int32_t
        -config_ ConnectionStatusConfig
        -_transport_status_ char
        -_server_status_ char
        -compute_display_state() uint8_t
        -update_connection_status(state) void
        -on_status_update(idx, value, action) bool
        -static_on_status_update(idx, value, action) bool$
        -on_click_event(e) void$
        -open_status_screen_cb(timer) void$
        -host_screen_static_ ESP3DScreenType$
        -screen_timer_ lv_timer_t*$
        -pending_config_ ConnectionStatusConfig$
    }

    class ESP3DValues {
        +subscribe(index, callback) bool
        +unsubscribe(index, callback) bool
        +get_value(index) const char*
    }

    ConnectionStatusConfig "1" --> "1" ConnectionStatusComponent : configura
    ConnectionStatusComponent --> ESP3DValues : si iscrive a\nconnection_status\nserver_status
```

---

## Riferimento degli stati di connessione

Il componente tiene traccia di due caratteri di stato indipendenti, ciascuno fornito tramite `ESP3DValues`:

| `ESP3DValuesIndex`   | Carattere | Significato                                        |
|----------------------|-----------|------------------------------------------------|
| `connection_status`  | `U`       | Sconosciuto / inizializzazione                         |
| `connection_status`  | `T`       | Trasporto in connessione (associazione WiFi, pairing BT…) |
| `connection_status`  | `C`       | Trasporto connesso                            |
| `connection_status`  | `?`       | Trasporto disconnesso / non configurato        |
| `connection_status`  | `.`       | Radio disattivata                                      |
| `server_status`      | `T`       | Handshake server/applicazione in corso       |
| `server_status`      | `C`       | Server connesso — controllo CNC completo            |
| `server_status`      | `A`       | Autenticazione non riuscita                          |
| `server_status`      | `?`       | Server disconnesso                            |

Il metodo privato `compute_display_state()` unisce entrambi i caratteri in un singolo selettore di icona `uint8_t` passato a `update_connection_status()`. Lo stato visualizzato segue una **priorità al caso peggiore**: qualsiasi condizione diversa da `C` in uno dei due livelli porta l'indicatore verso uno stato degradato. Solo quando **sia** il trasporto **sia** il server sono `C` il componente mostra l'icona di connessione completa.

```mermaid
stateDiagram-v2
    direction LR

    [*] --> Unknown : init (_transport='?', _server='?')
    Unknown --> Connecting : transport o server = 'T'
    Connecting --> Connected : entrambi = 'C'
    Connecting --> Disconnected : timeout / errore
    Connected --> Disconnected : transport o server ≠ 'C'
    Disconnected --> Connecting : tentativo di riconnessione
    Connected --> AuthFailed : server = 'A'
    AuthFailed --> Connecting : riprova
```

**Feedback visivo durante `Connecting` (`T`):** l'oggetto LVGL `spinner_` viene reso visibile; è nascosto per tutti gli altri stati.

---

## Gerarchia degli oggetti LVGL

```mermaid
graph TD
    P["genitore lv_obj_t*\n(contenitore dello schermo)"]
    CC["click_container_\n(trasparente, area cliccabile)"]
    IMG["img_\n(icona di stato - varia in base allo stato)"]
    SP["spinner_\n(arco animato - visibile quando 'T')"]
    PC["press_circle_\n(onda visiva della pressione)"]

    P --> CC
    CC --> IMG
    CC --> SP
    CC --> PC
```

- `click_container_` ha le dimensioni dell'area dell'icona e riceve `LV_EVENT_CLICKED` → instradato a `on_click_event`.
- `img_` mostra l'icona dello stato composito (connesso / disconnesso / autenticazione non riuscita / radio disattivata).
- `spinner_` sostituisce l'icona con un arco animato durante lo stato `T` (connessione in corso).
- `press_circle_` fornisce un feedback alla pressione in stile tattile.

---

## Flusso dei dati

```mermaid
sequenceDiagram
    participant FW as Firmware / Livello di trasporto
    participant EV as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant User as Utente

    FW->>EV: set_value(connection_status, "T")
    EV->>CSC: static_on_status_update(connection_status, "T")
    CSC->>CSC: on_status_update() → _transport_status_='T'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ mostra spinner_, nascondi img_

    FW->>EV: set_value(server_status, "C")
    EV->>CSC: static_on_status_update(server_status, "C")
    CSC->>CSC: on_status_update() → _server_status_='C'
    CSC->>CSC: compute_display_state()
    CSC->>LVGL: update_connection_status(state)\n→ mostra img_ (icona connesso), nascondi spinner_

    User->>LVGL: Tocca l'icona
    LVGL->>CSC: on_click_event(e)
    CSC->>LVGL: lv_timer_create(open_status_screen_cb)
    LVGL->>CSC: open_status_screen_cb(timer)
    CSC->>CSC: prepareForDestruction() sulla schermata host
    CSC->>LVGL: createScreen(connection_status)
```

**Nota sulla thread-safety:** `static_on_status_update` viene invocato da `ESP3DValues::handle()`, che viene eseguito nel task LVGL (Core 1). Tutte le chiamate LVGL successive all'interno della callback sono quindi sicure senza locking aggiuntivo. La transizione di schermata basata su timer (`open_status_screen_cb`) rimanda la creazione della schermata al prossimo tick LVGL — questo è coerente con il pattern di transizione di schermata sicuro richiesto in [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Ciclo di vita della sottoscrizione

```mermaid
flowchart TD
    A["ConnectionStatusComponent()\ncostruttore"] --> B["esp3dXValues.subscribe\n(connection_status, static_on_status_update)"]
    B --> C["esp3dXValues.subscribe\n(server_status, static_on_status_update)"]
    C --> D["Widget live - aggiornamenti renderizzati sul posto"]
    D --> E{"L'utente tocca OPPURE\nla schermata sta per chiudersi"}
    E -- "tocchi" --> F["on_click_event()\n→ lv_timer_create(open_status_screen_cb)"]
    F --> G["prepareForDestruction()\ncallback della schermata host"]
    G --> H["open_status_screen_cb()\n→ createScreen(connection_status)"]
    E -- "distruzione della schermata" --> I["prepareForDestruction()\n→ is_prepared_for_destruction_=true"]
    I --> J["~ConnectionStatusComponent()\n→ esp3dXValues.unsubscribe × 2"]
```

La callback statica (`static_on_status_update`) delega al metodo dell'istanza `on_status_update` tramite il puntatore statico `host_screen_static_`. Poiché `static_on_status_update` è registrata come callback della sottoscrizione, resta valida anche dopo transizioni di schermata intermedie: la guardia `is_prepared_for_destruction_` impedisce di intervenire su un widget distrutto.

---

## Riferimento dell'API pubblica

### `ConnectionStatusConfig`

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL anchor point
    int32_t    x_offset = 0;                         // Horizontal offset from anchor
    int32_t    y_offset = 0;                         // Vertical offset from anchor
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Screen to return to from detail view
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Called before navigating away
};
```

| Campo | Predefinito | Scopo |
|-------|---------|---------|
| `align` | `LV_ALIGN_TOP_RIGHT` | Punto di ancoraggio dell'allineamento LVGL per il componente |
| `x_offset` | `0` | Offset orizzontale in pixel dall'ancoraggio |
| `y_offset` | `0` | Offset verticale in pixel dall'ancoraggio |
| `return_screen` | `ESP3DScreenType::main` | Destinazione di ritorno dopo la chiusura di `connection_status_screen` |
| `prepare_parent_screen_destruction` | `nullptr` | Hook opzionale chiamato prima che la schermata host venga distrutta durante la navigazione |

### `ConnectionStatusComponent`

#### Costruttore

```cpp
ConnectionStatusComponent(lv_obj_t *parent,
                          ESP3DScreenType host_screen,
                          const ConnectionStatusConfig& config,
                          int32_t angle = 0);
```

| Parametro | Descrizione |
|-----------|-------------|
| `parent` | Oggetto LVGL a cui aggregare il widget (tipicamente `screen_instance_->getContainer()`) |
| `host_screen` | Identifica la schermata che ha effettuato la chiamata; memorizzato in `host_screen_static_` per le callback dello screen-router |
| `config` | Configurazione di posizionamento e navigazione |
| `angle` | Angolo di orientamento iniziale (0°, 90°, 180°, 270°) da `ui_manager.getOrientationAngle()` |

#### Metodi di istanza

| Metodo | Descrizione |
|--------|-------------|
| `updateOrientation(angle)` | Riposiziona il widget per una nuova rotazione del display |
| `updatePosition(align, x, y)` | Sposta il widget verso un nuovo ancoraggio/offset LVGL senza ricostruire gli oggetti |
| `updateConfig(config)` | Sostituisce la configurazione memorizzata (incide sulla navigazione al prossimo click) |
| `prepareForDestruction()` | Imposta la guardia per la distruzione; deve essere chiamato prima che gli oggetti LVGL della schermata host vengano eliminati |
| `isValid()` | Restituisce `true` se il componente è stato costruito correttamente |

#### Helper statici

| Metodo | Descrizione |
|--------|-------------|
| `get_x_position(use_orientation)` | Restituisce l'offset x canonico regolato in base all'orientamento |
| `get_y_position(use_orientation)` | Restituisce l'offset y canonico regolato in base all'orientamento |
| `get_alignment(use_orientation)` | Restituisce l'allineamento LVGL canonico per l'orientamento |
| `getHostScreen()` | Restituisce l'`ESP3DScreenType` della schermata host attualmente attiva |

---

## Pattern di integrazione

Le schermate host nel modulo grbl integrano questo componente come membro. Il tipico schema di utilizzo è:

```cpp
// In screen creation (e.g., jog_screen, status_screen, probe_screen)
ConnectionStatusConfig css_cfg;
css_cfg.align         = ConnectionStatusComponent::get_alignment();
css_cfg.x_offset      = ConnectionStatusComponent::get_x_position();
css_cfg.y_offset      = ConnectionStatusComponent::get_y_position();
css_cfg.return_screen = ESP3DScreenType::jog;           // this screen
css_cfg.prepare_parent_screen_destruction = prepareForDestruction;  // host screen cleanup

connection_status_ = new ConnectionStatusComponent(
    container,
    ESP3DScreenType::jog,
    css_cfg,
    ui_manager.getOrientationAngle()
);

// In screen destruction
if (connection_status_) {
    connection_status_->prepareForDestruction();
    delete connection_status_;
    connection_status_ = nullptr;
}
```

Il widget è integrato nelle seguenti schermate grbl:

| Schermata | Effetto dello stato di connessione su quella schermata |
|--------|-------------------------------------------|
| `jog_screen` | `systemSetLockState` attivato/disattivato; display degli assi ritardato di 1 s alla riconnessione |
| `status_screen` | `systemSetLockState` attivato/disattivato; stato dell'area delle azioni aggiornato |
| `probe_screen` | `systemSetLockState` attivato/disattivato; aggiornamento del numero di assi avviato |
| `change_tool_screen` | Solo log (nessun effetto di blocco) |
| `files_screen` | Usato per il controllo dell'avvio dei job |
| `main_screen` | Visibilità e stato del pulsante di blocco guidati da `server_status` |

---

## Navigazione tra schermate al click

Quando l'utente tocca l'indicatore, il componente:

1. Riproduce un beep di selezione (`ESP3D_SELECTION_BEEP`).
2. Crea un `lv_timer_t` one-shot (`screen_timer_`) per rinviare la transizione al prossimo tick LVGL.
3. In `open_status_screen_cb`, chiama `prepare_parent_screen_destruction` (se impostato) e poi invoca `createScreen(ESP3DScreenType::connection_status)`.
4. Il router di schermate grbl (`esp3d_screen_type.cpp::createScreen`) istanzia `connectionStatusScreen` con `return_screen = ESP3DScreenType::settings`.

```mermaid
flowchart LR
    AnyGrblScreen["Qualsiasi schermata CNC grbl\n(jog / stato / sonda / …)"] -->|"indicatore di tap"| DetailScreen["connection_status_screen\n(trasporto + dettagli server)"]
    DetailScreen -->|"Pulsante Indietro"| SettingsScreen["settings_screen\n(grbl router predefinito)"]
```

> **Nota:** Il `return_screen` in `ConnectionStatusScreenConfig` è impostato su `ESP3DScreenType::settings` dal router delle schermate grbl, sovrascrivendo qualsiasi `return_screen` impostato nel `ConnectionStatusConfig` dell'host. Questo è coerente nei router grbl, grblHAL e FluidNC.

---

## Rilevamento dell'orientamento

Il componente adatta la sua posizione per tutte e quattro le rotazioni del display. I tre helper statici (`get_alignment`, `get_x_position`, `get_y_position`) interrogano internamente `ui_manager.getOrientationAngle()` quando `use_orientation = true` (predefinito), quindi chi li chiama può usarli direttamente durante la creazione della schermata senza salvare l'angolo separatamente. Passare `false` restituisce il valore canonico non ruotato (utile per reimpostare i valori predefiniti).

---

## Modifiche a14

- **Nessuna eccezione dal costruttore.** Chi lo istanzia usa `new (std::nothrow)` e controlla `isValid()`; un'eccezione arriverebbe a `std::terminate`. In caso di errore il costruttore esce anticipatamente e annulla ciò che ha già fatto (registrazione del componente in `ui_manager`, sottoscrizioni ai valori), e `is_valid_` viene impostato solo quando la costruzione è riuscita completamente. Il distruttore salta quindi `prepareForDestruction()` per un componente costruito solo parzialmente.
- **`updateThemeColor()`** riapplica ogni colore dipendente dal tema: bordo del cerchio di pressione (`ESP3D_ACCENT_SELECT_COLOR`), arco dello spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) e il ricoloraggio dello stato, ricalcolato dai caratteri del trasporto / del server nella cache (`compute_display_state()`). La schermata delle impostazioni lo chiama durante un'anteprima del tema live e quando un tema viene applicato.
- I livelli radio scrivono `connection_status` / `server_status` solo quando il radio è il collegamento CNC (`ESP3DNetwork::radioIsCncLink()`, vedi [network.md](network.md)), quindi con un collegamento CNC seriale e WiFi per l'accesso remoto l'icona segue solo il trasporto CNC.

---

## Moduli equivalenti

Questo componente ha equivalenti strutturalmente **identici** per gli altri firmware supportati. L'interfaccia, il ciclo di vita e la macchina a stati sono gli stessi in tutti e tre:

| Modulo | File | Firmware |
|--------|------|----------|
| `grbl_module_connection_status` *(questo modulo)* | `main/display/cnc/grbl/components/connection_status.h` | grbl |
| `fluidnc_module_connection_status` | `main/display/cnc/fluidnc/components/connection_status.h` | FluidNC |
| grblHAL (integrato in `grblhal_module`) | `main/display/cnc/grblhal/components/connection_status.h` | grblHAL |

Le differenze specifiche del firmware, se presenti, sono isolate nel file di implementazione `.cpp` (non nell'header), in particolare in `compute_display_state()` e nel modo in cui `update_connection_status()` associa gli stati alle icone.

---

## Dipendenze

| Dipendenza | Ruolo |
|------------|------|
| `lvgl` | Rendering dell'interfaccia LVGL e sistema di eventi |
| [ESP3DValues](values.md) | Sistema di valori osservabili — fornisce gli aggiornamenti di `connection_status` e `server_status` |
| `screens/esp3d_screen_type.h` | Enum `ESP3DScreenType` per le destinazioni di navigazione |
| [connection_status_screen](connection_status_screen.md) | Vista di dettaglio a schermo intero aperta con un tap |
| [UIManager](ui_core.md) | Angolo di orientamento, applicazione dello stile, registrazione della schermata |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — istanzia `connection_status_screen` |

---

## Vincoli principali

- **Solo nel thread LVGL.** Tutti i metodi devono essere chiamati dal task LVGL (Core 1). La callback di sottoscrizione `static_on_status_update` è già garantita eseguita sul Core 1 tramite `ESP3DValues::handle()`.
- **Nessun blocco.** Le transizioni di schermata usano `lv_timer_create`: non chiamare mai `createScreen` direttamente dentro una callback di evento.
- **`prepareForDestruction()` è obbligatorio** prima di eliminare il componente o prima che gli oggetti LVGL della schermata genitore vengano liberati, per impedire alla callback di sottoscrizione di agire su puntatori pendenti.
- **I membri statici sono globali per destinazione di firmware.** Poiché `host_screen_static_`, `screen_timer_` e `pending_config_` sono `static`, può essere attiva una sola istanza di `ConnectionStatusComponent` per modulo firmware alla volta. Questo è garantito dall'architettura delle schermate: ogni modulo firmware ha esattamente una schermata attiva in ogni momento.
