---
title: "Modulo FluidNC — componente Connection Status"
---

# Modulo FluidNC — componente Connection Status

## Introduzione

Il modulo `fluidnc_module_connection_status` definisce un **widget LVGL dell'interfaccia web** compatto e **selezionabile con un clic** che riflette in modo continuo lo stato di connessione in tempo reale tra la pulsantiera e il controller CNC FluidNC. Mostra un'icona (o uno spinner animato) in un angolo di qualsiasi schermata host e naviga verso [`connection_status_screen`](connection_status_screen.md) quando l'utente la tocca.

**File sorgente:** `main/display/cnc/fluidnc/components/connection_status.h`

> **Componenti fratelli:** esistono varianti strutturalmente identiche per gli altri firmware CNC supportati:
> - Grbl — `main/display/cnc/grbl/components/connection_status.h`
> - GrblHAL — `main/display/cnc/grblhal/components/connection_status.h`
>
> Tutte e tre condividono la stessa API pubblica e lo stesso comportamento; solo l'analisi dello stato specifica del firmware differisce nelle loro implementazioni `.cpp`.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph FluidNC_Module["fluidnc_module (interfaccia specifica per FluidNC)"]
        CSC["ConnectionStatusComponent\n(connection_status.h)"]
        CTC["change_tool_screen.cpp"]
        FS["files_screen.cpp"]
        PS["probe_screen.cpp"]
    end

    subgraph CommonScreens["Schermate comuni"]
        CSS["connection_status_screen\n(connection_status_screen.h/.cpp)"]
    end

    subgraph CorePlatform["Piattaforma core"]
        V["ESP3DValues\n(esp3d_values.h)"]
        ST["ESP3DScreenType\n(esp3d_screen_type.h)"]
    end

    subgraph LVGL["LVGL (Core 1 - thread UI)"]
        LObj["oggetti lv_obj_t\n(img, spinner, click_container,\npress_circle)"]
        LTimer["lv_timer_t\n(timer di transizione schermata)"]
    end

    CSC -->|"sottoscrive lo stato di transport e server"| V
    V -->|"callback: static_on_status_update"| CSC
    CSC -->|"generato al clic"| LTimer
    LTimer -->|"open_status_screen_cb"| CSS
    CSC -->|"crea / gestisce"| LObj
    CSS -.->|"return_screen"| ST
    CTC & FS & PS -->|"embed"| CSC
```

Il componente è un **sub-widget incorporato** — le schermate host (change_tool, files, probe) l'istanziano direttamente, passando il proprio `lv_obj_t*` come genitore. Non è una schermata completa; vive sopra la schermata che ha attualmente il focus.

---

## Tipi di componente

### `ConnectionStatusConfig`

Una struct di configurazione a dati semplici passata al componente durante la costruzione (e aggiornabile a runtime tramite `updateConfig()`).

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;          // LVGL alignment anchor
    int32_t    x_offset = 0;                         // Pixel offset from anchor (X)
    int32_t    y_offset = 0;                         // Pixel offset from anchor (Y)
    ESP3DScreenType return_screen = ESP3DScreenType::main; // Where to go after connection_status_screen closes
    void (*prepare_parent_screen_destruction)(void) = nullptr; // Optional teardown hook
};
```

| Campo | Scopo |
|---|---|
| `align` | Costante di allineamento LVGL — predefinito: angolo in alto a destra |
| `x_offset` / `y_offset` | Regolazione fine della posizione in pixel rispetto all'ancora |
| `return_screen` | La schermata da ripristinare quando l'utente chiude la schermata di stato della connessione |
| `prepare_parent_screen_destruction` | Callback invocata subito prima che la schermata host venga distrutta durante una transizione di navigazione |

---

### `ConnectionStatusComponent`

La classe del widget. Possiede l'albero di oggetti LVGL dell'indicatore e gestisce l'intero ciclo di vita delle sottoscrizioni e dei timer.

#### API pubblica

| Metodo | Descrizione |
|---|---|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Costruttore — crea gli oggetti LVGL, si iscrive alle callback dei valori, imposta lo stato visivo iniziale |
| `~ConnectionStatusComponent()` | Distruzione — annulla le iscrizioni delle callback (se non già fatto), elimina gli oggetti LVGL |
| `updateOrientation(angle)` | Riposiziona l'indicatore quando la schermata ruota (0°, 90°, 180°, 270°) |
| `updatePosition(align, x, y)` | Sposta l'indicatore verso una nuova ancora senza ricostruirlo |
| `updateConfig(config)` | Sostituisce l'intera configurazione a runtime |
| `prepareForDestruction()` | Annulla la sottoscrizione a `ESP3DValues` e imposta un flag; sicuro da chiamare dentro una callback di evento LVGL |
| `isValid()` | Restituisce `true` se la costruzione è riuscita e il componente è operativo |
| `get_x_position(get_orientation)` | Helper statico — restituisce l'offset X corretto per l'orientamento corrente o per un orientamento predefinito |
| `get_y_position(get_orientation)` | Helper statico — offset Y |
| `get_alignment(get_orientation)` | Helper statico — `lv_align_t` per l'orientamento corrente |
| `getHostScreen()` | Statico — restituisce quale tipo di schermata possiede attualmente il componente |

---

## Gerarchia degli oggetti LVGL

```mermaid
graph TD
    parent["parent lv_obj_t\n(radice della schermata host)"]
    cc["click_container_\n(lv_obj_t - trasparente, dimensionato per l'area tattile)"]
    img["img_\n(lv_img - icona di stato)"]
    spinner["spinner_\n(lv_spinner - mostrato durante lo stato 'T')"]
    pc["press_circle_\n(lv_obj - feedback visivo della pressione)"]

    parent --> cc
    cc --> img
    cc --> spinner
    cc --> pc
```

- **`click_container_`** — un contenitore invisibile, di dimensioni adatte al touch, registrato con la callback `LV_EVENT_CLICKED`. Renderlo più grande dell'icona garantisce un'area di tocco confortevole sui display piccoli.
- **`img_`** — visualizza l'immagine dell'icona di stato dalla partizione `ui_resources`.
- **`spinner_`** — uno spinner LVGL animato, reso visibile solo quando lo stato è **connessione** (`T`).
- **`press_circle_`** — un cerchio traslucido che lampeggia brevemente quando l'utente tocca, fornendo un feedback tattile.

---

## Modello degli stati di connessione

Il componente tiene traccia di **due caratteri di stato indipendenti** — uno per il livello di trasporto, uno per il server CNC — e li unisce in un singolo stato visualizzato.

```mermaid
stateDiagram-v2
    [*] --> Unknown : iniziale (entrambi = '?')

    Unknown --> RadioOff       : transport = '.'
    Unknown --> Connecting     : transport = 'T' oppure server = 'T'
    Unknown --> AuthFailed     : server = 'A'
    Unknown --> Connected      : server = 'C'

    RadioOff --> Connecting    : transport passa a 'T'
    Connecting --> Connected   : server = 'C'
    Connecting --> AuthFailed  : server = 'A'
    Connecting --> Unknown     : transport o server torna a '?'
    Connected --> Unknown      : server != 'C'
    Connected --> Connecting   : server = 'T'
    AuthFailed --> Connecting  : nuovo tentativo

    Connected : C - Controllo completo\nIcon: connected\nSpinner: hidden
    Connecting : T - Connessione in corso\nIcon: hidden\nSpinner: visible
    AuthFailed : A - Autenticazione fallita\nIcon: warning\nSpinner: hidden
    RadioOff : dot - Radio disattivata\nIcon: radio-off\nSpinner: hidden
    Unknown : ? - Disconnesso\nIcon: disconnected\nSpinner: hidden
```

### Riferimento dei caratteri di stato

| Carattere | Semantica | Visualizzazione |
|------|----------|--------|
| `?` | Disconnesso / nessun segnale | Icona di disconnessione |
| `.` | Radio disattivata (WiFi/BT disabilitati) | Icona radio disattivata |
| `T` | Trasporto o server in connessione | Spinner animato |
| `A` | Autenticazione non riuscita | Icona di avviso |
| `C` | Connesso — controllo CNC completo | Icona di connessione |

Il metodo privato `compute_display_state()` associa la combinazione di `_transport_status_` e `_server_status_` a un singolo codice di stato `uint8_t`, che `update_connection_status()` usa quindi per selezionare la visualizzazione LVGL corretta.

---

## Flusso dei dati — Aggiornamento dello stato

```mermaid
sequenceDiagram
    participant Transport as Trasporto di comunicazione<br/>(seriale / BLE / socket / USB)
    participant Values as ESP3DValues
    participant Static as static_on_status_update()
    participant Instance as on_status_update() [istanza]
    participant LVGL as Thread UI LVGL (Core 1)

    Transport->>Values: set_value(transport_status_index, "T")
    Values->>Static: Invoca la callback in sottoscrizione
    Static->>Instance: Delega all'istanza corrente
    Instance->>Instance: Aggiorna _transport_status_\no _server_status_
    Instance->>Instance: compute_display_state()
    Instance->>LVGL: update_connection_status(state)\nmostra/nasconde img_, spinner_, press_circle_
```

**Perché callback statiche?** `ESP3DValues::subscribe()` accetta un semplice puntatore a funzione (`callbackFunctionPtr_t`). I puntatori a funzioni membro non statiche di C++ non sono compatibili con i puntatori a funzioni semplici. Il wrapper statico `static_on_status_update` mantiene un riferimento all'istanza corrente tramite `host_screen_static_`, facendo da ponte tra i due mondi e mantenendo privato lo stato dell'istanza.

---

## Flusso di transizione click → schermata

```mermaid
sequenceDiagram
    actor User
    participant CC as click_container_ (LVGL)
    participant on_click as on_click_event() [static]
    participant Timer as lv_timer (esecuzione singola)
    participant OpenCB as open_status_screen_cb() [static]
    participant CSS as connection_status_screen::create()

    User->>CC: tocco
    CC->>on_click: LV_EVENT_CLICKED
    on_click->>on_click: salva la config in pending_config_\nchiama prepare_parent_screen_destruction (se impostata)
    on_click->>Timer: lv_timer_create(open_status_screen_cb, 0ms, 1-shot)
    Note over Timer: rinviato al tick LVGL successivo\nsicuro: evita di distruggere oggetti dentro la callback
    Timer->>OpenCB: si attiva al tick successivo
    OpenCB->>CSS: connection_status_screen::create(config)
    CSS-->>User: Schermata di stato della connessione mostrata
```

> **Regola di sicurezza LVGL:** gli oggetti schermata non devono mai essere distrutti *dentro* una callback di evento — farlo comporta il rischio di use-after-free all'interno dello stesso ciclo di dispatch LVGL. Il timer one-shot rimanda il cambio schermata al tick successivo, che è il pattern sicuro consolidato in questo codebase. Vedi [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) per la motivazione completa.

---

## Supporto per l'orientamento

La pulsantiera può essere montata in una delle quattro orientazioni. Il componente lo supporta tramite:

- **`updateOrientation(angle)`** — chiamata dalla schermata host quando l'encoder o le impostazioni cambiano l'angolo di visualizzazione.
- **Helper statici** (`get_x_position`, `get_y_position`, `get_alignment`) — permettono alle schermate host di interrogare il posizionamento corretto *prima* che il componente venga costruito, così che il `ConnectionStatusConfig` iniziale sia già corretto rispetto all'orientamento.

```mermaid
flowchart LR
    OS["Impostazione orientamento\n(0° / 90° / 180° / 270°)"]
    GH["get_alignment()\nget_x_position()\nget_y_position()"]
    Config["ConnectionStatusConfig\n.align / .x_offset / .y_offset"]
    CSC["ConnectionStatusComponent\ncostruttore o updatePosition()"]

    OS --> GH --> Config --> CSC
```

---

## Ciclo di vita

```mermaid
flowchart TD
    A([La schermata host crea il componente]) --> B[Costruttore\ncrea gli oggetti LVGL\nsi iscrive a ESP3DValues]
    B --> C{isValid?}
    C -- No --> ERR([Componente inerte\nis_valid_ = false])
    C -- Sì --> D[In esecuzione\nriceve i callback di stato\ngestisce gli eventi tap]
    D --> E[prepareForDestruction\nsi disiscrive dai callback\nimposta il flag]
    E --> F[Distruttore\nelimina gli oggetti LVGL]
    F --> G([Distrutto])
```

`prepareForDestruction()` è volutamente separato dal distruttore, così che le schermate host possano chiamarlo in sicurezza durante le callback degli eventi LVGL prima dell'esecuzione del distruttore C++. Questo smontaggio in due fasi evita invocazioni di callback obsolete dopo che la schermata contenente ha iniziato la distruzione.

---

## Membri statici — Motivazione del design

Tre membri sono `static` nella classe:

| Membro statico | Ruolo |
|---|---|
| `host_screen_static_` | Traccia quale `ESP3DScreenType` possiede attualmente il componente; viene usato dalla callback statica per instradare gli aggiornamenti all'istanza corretta |
| `screen_timer_` | Mantiene l'handle del timer one-shot in attesa; impedisce la doppia creazione se l'utente tocca rapidamente |
| `pending_config_` | Conserva la configurazione catturata al momento del click, così `open_status_screen_cb` può leggerla anche se l'istanza potrebbe essere già stata distrutta |

Solo **una** `ConnectionStatusComponent` è attiva per schermata alla volta, motivo per cui queste possono essere in tutta sicurezza membri statici.

---

## Dipendenze

| Dipendenza | Cosa fornisce |
|---|---|
| `esp3d_values.h` ([modulo ESP3DValues](values.md)) | Bus di valori osservabili — `subscribe()` / `unsubscribe()`, consegna gli aggiornamenti di stato del trasporto e del server |
| `screens/esp3d_screen_type.h` | Enum `ESP3DScreenType` che identifica tutte le schermate navigabili |
| `connection_status_screen.h/.cpp` ([Schermate comuni](connection_status_screen.md)) | La overlay a schermo intero aperta al tap; accetta `ConnectionStatusScreenConfig` che contiene `return_screen` |
| LVGL (`lvgl.h`) | Toolkit di widget — `lv_obj_t`, `lv_img`, `lv_spinner`, `lv_timer`, sistema di eventi |

---

## Esempio di integrazione

```cpp
// Inside a FluidNC host screen's create() function:

ConnectionStatusConfig cs_config;
cs_config.align          = ConnectionStatusComponent::get_alignment();
cs_config.x_offset       = ConnectionStatusComponent::get_x_position();
cs_config.y_offset       = ConnectionStatusComponent::get_y_position();
cs_config.return_screen  = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = myScreen::prepareForDestruction;

auto* cs_component = new ConnectionStatusComponent(
    screen_obj,                 // parent lv_obj_t*
    ESP3DScreenType::main,      // host screen identity
    cs_config,
    current_orientation_angle   // int32_t degrees
);

if (!cs_component->isValid()) {
    delete cs_component;
    // handle error
}
```

Durante la distruzione della schermata:

```cpp
// Safe to call from inside an LVGL event callback:
cs_component->prepareForDestruction();
// Destructor runs when the object goes out of scope or is deleted.
```

---

## Modifiche di a14

- **Nessuna eccezione dal costruttore.** Chiama il costruttore usa `new (std::nothrow)` e verifica `isValid()`; un'eccezione raggiungerebbe `std::terminate`. In caso di errore il costruttore esce anticipatamente e annulla ciò che ha già fatto (registrazione del componente in `ui_manager`, sottoscrizioni dei valori), e `is_valid_` viene impostato solo quando la costruzione è riuscita completamente. Il distruttore salta quindi `prepareForDestruction()` per un componente costruito solo parzialmente.
- **`updateThemeColor()`** riapplica ogni colore dipendente dal tema: bordo del cerchio di pressione (`ESP3D_ACCENT_SELECT_COLOR`), arco dello spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) e il ricoloraggio dello stato, ricalcolato dai caratteri di transport / server memorizzati nella cache (`compute_display_state()`). La schermata delle impostazioni la chiama durante l'anteprima del tema in tempo reale e quando un tema viene applicato.
- I livelli radio scrivono `connection_status` / `server_status` solo quando la radio è il collegamento CNC (`ESP3DNetwork::radioIsCncLink()`, vedi [network.md](network.md)), quindi con un collegamento CNC seriale e WiFi per l'accesso remoto l'icona segue solo il transport CNC.

---

## Documentazione correlata

| Documento | Argomento |
|---|---|
| [`connection_status_screen.md`](connection_status_screen.md) | La finestra di overlay a schermo intero che questo componente apre al tocco |
| [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Pattern sicuri per le transizioni tra schermate (distruzione basata su timer) |
| [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Architettura generale delle schermate / dei componenti |
| [`values.md`](values.md) | Sistema osservabile `ESP3DValues` — come funzionano le sottoscrizioni di stato |
| [`connection_management.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita del transport e il modello di stato `?` / `T` / `C` / `A` / `.` |
| [`fluidnc_module_change_tool.md`](fluidnc_module_change_tool.md) | Schermata FluidNC sorella che integra questo componente |
| [`fluidnc_module_files.md`](fluidnc_module_files.md) | Schermata FluidNC sorella che integra questo componente |
| [`fluidnc_module_probe.md`](fluidnc_module_probe.md) | Schermata FluidNC sorella che integra questo componente |
