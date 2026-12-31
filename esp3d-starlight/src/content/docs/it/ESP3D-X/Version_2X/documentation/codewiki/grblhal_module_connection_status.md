---
title: "Modulo grblHAL — componente di stato della connessione"
---

# Modulo grblHAL — componente di stato della connessione

## Introduzione

Il modulo `grblhal_module_connection_status` fornisce il **widget indicatore di stato della connessione** utilizzato in tutte le schermate del firmware grblHAL. È un componente LVGL compatto e cliccabile che occupa permanentemente l'angolo della schermata host e offre all'operatore una visione in tempo reale e immediata dello stato del collegamento CNC. Un singolo tocco sull'icona apre la [schermata completa dello stato della connessione](connection_status_screen.md).

Il componente è identico dal punto di vista architetturale ai suoi omologhi nei moduli [fluidnc](fluidnc_module_connection_status.md) e [grbl](grbl_module_connection_status.md), con un'estensione specifica di grblHAL: lo stato di connessione `"R"` (sola lettura / token PASSIVE), che non ha equivalente negli altri firmware di destinazione.

**File sorgente**

| File | Ruolo |
|------|------|
| `main/display/cnc/grblhal/components/connection_status.h` | Dichiarazione della classe — `ConnectionStatusComponent`, `ConnectionStatusConfig` |

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph "Thread LVGL Core 1"
        HOST["Host Screen\n(status / jog / probe / change_tool)"]
        CSC["ConnectionStatusComponent\n(grblHAL variant)"]
        LVGL_OBJ["LVGL Objects\nclick_container · press_circle\nimg · spinner"]
    end

    subgraph "Sistema dei valori"
        VALUES["ESP3DValues\n(Observable store)"]
        TRANSPORT["connection_status\n(transport char)"]
        SERVER["server_status\n(server char)"]
    end

    subgraph "Navigation"
        TIMER["lv_timer (deferred)\nopen_status_screen_cb"]
        DEST["connectionStatusScreen"]
    end

    HOST -->|"crea / possiede"| CSC
    CSC -->|"si sottoscrive"| TRANSPORT
    CSC -->|"sottoscrive"| SERVER
    VALUES --> TRANSPORT
    VALUES --> SERVER
    CSC -->|"renderizza"| LVGL_OBJ
    LVGL_OBJ -->|"LV_EVENT_CLICKED"| TIMER
    TIMER -->|"createScreen()"| DEST
```

---

## Modello degli stati di connessione

Il componente tiene traccia di due caratteri di stato indipendenti provenienti da `ESP3DValues` e li combina in un singolo byte `display_state` tramite `compute_display_state()`.

| Indice sorgente | Campo membro | Significato |
|---|---|---|
| `ESP3DValuesIndex::connection_status` | `_transport_status_` | Livello di collegamento fisico/radio (UART, BT, WiFi…) |
| `ESP3DValuesIndex::server_status` | `_server_status_` | Sessione CNC a livello applicativo |

### Riferimento dei caratteri di stato

| Carattere | Nome | Descrizione | Solo grblHAL |
|------|------|-------------|:---:|
| `?` | Sconosciuto / Disconnesso | Predefinito; trasporto o sessione non ancora stabilito | |
| `.` | Radio disattivata | Trasporto disabilitato (WiFi/BT spenti) | |
| `T` | In connessione | Trasporto in connessione o handshake con il server in corso | |
| `A` | Autenticazione fallita | Il server ha rifiutato l'autenticazione | |
| `C` | Connesso (completo) | Sessione stabilita con controllo completo | |
| `R` | Connesso (sola lettura) | Connesso ma il token PASSIVE di grblHAL non è detenuto — modalità solo visualizzazione | ✓ |

> **Nota su grblHAL PASSIVE:** Lo stato `"R"` è esclusivo di grblHAL. Indica che la pulsantiera ha una connessione attiva ma non detiene attualmente il token di controllo del movimento, quindi i comandi CNC sono bloccati. L'icona riflette questa condizione con uno stato visivo distinto. Le varianti grbl e fluidnc non emettono mai `"R"`.

---

## Struttura del componente

### `ConnectionStatusConfig`

Struct di configurazione semplice: chi la istanzia la passa al momento della costruzione e può aggiornarla in seguito tramite `updateConfig()`.

```cpp
struct ConnectionStatusConfig {
    lv_align_t align = LV_ALIGN_TOP_RIGHT;                    // Corner placement
    int32_t x_offset = 0;                                     // Pixel offset X
    int32_t y_offset = 0;                                     // Pixel offset Y
    ESP3DScreenType return_screen = ESP3DScreenType::main;    // Where to go on Back
    void (*prepare_parent_screen_destruction)(void) = nullptr;// Pre-destroy hook
};
```

| Campo | Scopo |
|-------|---------|
| `align` | Ancoraggio di allineamento LVGL — predefinito: angolo in alto a destra |
| `x_offset` / `y_offset` | Offset di regolazione fine all'interno dell'ancoraggio |
| `return_screen` | La schermata verso cui `connection_status_screen` torna quando viene chiusa |
| `prepare_parent_screen_destruction` | Callback opzionale invocata subito prima che la schermata genitore venga distrutta (ad es. per annullare la sottoscrizione dei componenti fratelli) |

---

### `ConnectionStatusComponent`

La classe principale del widget. Una istanza vive per ogni schermata host che integra un indicatore di connessione.

#### Gerarchia degli oggetti LVGL

```mermaid
graph TD
    PARENT["parent (contenitore della schermata host)"]
    CC["click_container_\n(trasparente, hit-testabile)"]
    PC["press_circle_\n(anello di feedback visivo)"]
    IMG["img_\n(immagine dell'icona di stato)"]
    SP["spinner_\n(arco animato - solo stato T)"]

    PARENT --> CC
    CC --> PC
    CC --> IMG
    CC --> SP
```

| Oggetto | Tipo LVGL | Ruolo |
|--------|-----------|------|
| `click_container_` | `lv_obj_t` | Area di hit trasparente; riceve `LV_EVENT_CLICKED` |
| `press_circle_` | `lv_obj_t` | Evidenziazione circolare mostrata alla pressione per un feedback tattile |
| `img_` | `lv_obj_t` (immagine) | Mostra l'icona corrispondente all'attuale stato della connessione |
| `spinner_` | `lv_obj_t` (spinner) | Arco rotante; visibile solo quando `_transport_status_ == 'T'` |

#### API pubblica

| Metodo | Descrizione |
|--------|-------------|
| `ConnectionStatusComponent(parent, host_screen, config, angle)` | Costruttore — crea gli oggetti LVGL, si sottoscrive agli aggiornamenti dei valori |
| `~ConnectionStatusComponent()` | Distruttore — si disiscrive dai valori, elimina in modo sicuro gli oggetti LVGL |
| `updateOrientation(angle)` | Riposiziona il widget per un nuovo angolo di rotazione del display |
| `updatePosition(align, x, y)` | Sposta il widget in un nuovo ancoraggio/offset senza una ricreazione completa |
| `updateConfig(config)` | Aggiorna a caldo l'intera configurazione (utile quando le transizioni di schermata cambiano la destinazione di ritorno) |
| `prepareForDestruction()` | Chiamato dalla schermata host prima di distruggersi; disarma le callback per prevenire l'uso dopo la liberazione |
| `isValid() → bool` | Guardia — restituisce `false` se la costruzione è fallita (errore di allocazione) |

#### Helper statici (posizionamento in base all'orientamento)

Questi helper statici permettono ai componenti fratelli di calcolare le proprie posizioni in relazione al punto in cui apparirà l'icona dello stato della connessione, anche prima che esista un'istanza.

| Metodo | Descrizione |
|--------|-------------|
| `get_x_position(get_orientation)` | Restituisce l'offset in pixel X adattato all'orientamento attuale del display |
| `get_y_position(get_orientation)` | Restituisce l'offset in pixel Y adattato all'orientamento attuale del display |
| `get_alignment(get_orientation)` | Restituisce l'ancoraggio `lv_align_t` adattato all'orientamento attuale del display |
| `getHostScreen() → ESP3DScreenType` | Restituisce il tipo di schermata dell'host attuale — usato da `connection_status_screen` per impostare la propria destinazione di ritorno |

---

## Flusso di dati ed eventi

```mermaid
sequenceDiagram
    participant Values as ESP3DValues
    participant CSC as ConnectionStatusComponent
    participant LVGL as LVGL (Core 1)
    participant Screen as connectionStatusScreen

    Note over Values,CSC: Flusso normale di aggiornamento dello stato
    Values->>CSC: static_on_status_update(idx, value, action)
    CSC->>CSC: on_status_update() - memorizza in _transport_status_ o _server_status_
    CSC->>CSC: compute_display_state() → uint8_t
    CSC->>LVGL: update_connection_status(state)\n• swap img_ source\n• show/hide spinner_\n• update press_circle_

    Note over LVGL,Screen: Flusso di tocco dell'utente
    LVGL->>CSC: on_click_event(LV_EVENT_CLICKED)
    CSC->>CSC: prepareForDestruction()
    CSC->>LVGL: lv_timer_create(open_status_screen_cb, ...)
    Note right of CSC: pending_config_ stores cfg\nfor timer callback
    LVGL->>Screen: open_status_screen_cb(timer)\n→ connectionStatusScreen::create(cfg)
```

### Pattern di ponte callback

Le callback degli eventi LVGL sono puntatori a funzioni C semplici e non possono trasportare un puntatore `this` di C++. Il componente risolve il problema con membri statici:

```
static bool static_on_status_update(idx, value, action)
    └─► delegates to instance → on_status_update(idx, value, action)

static void on_click_event(lv_event_t *e)
    └─► reads host_screen_static_ and pending_config_
        schedules open_status_screen_cb timer

static void open_status_screen_cb(lv_timer_t *timer)
    └─► calls createScreen(ESP3DScreenType::connection_status)
```

Il pattern di navigazione rinviata al timer è **obbligatorio** secondo le regole di threading di LVGL documentate in [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md): gli oggetti dell'interfaccia non devono mai essere distrutti in modo sincrono all'interno di una callback di evento.

---

## Ciclo di vita e sicurezza

```mermaid
stateDiagram-v2
    [*] --> Constructing : new ConnectionStatusComponent(...)
    Constructing --> Valid : Oggetti LVGL creati\nsottoscrizioni dei valori attive\nis_valid_ = true
    Constructing --> Invalid : Allocazione non riuscita\nis_valid_ = false

    Valid --> Updating : La callback di ESP3DValues viene eseguita
    Updating --> Valid : Icona / spinner aggiornata

    Valid --> PendingDestroy : La schermata host chiama prepareForDestruction()
    PendingDestroy --> PendingDestroy : Callback in ingresso ignorate silenziosamente\nis_prepared_for_destruction_ = true

    Valid --> Destroyed : ~ConnectionStatusComponent()
    PendingDestroy --> Destroyed : ~ConnectionStatusComponent()
    Invalid --> Destroyed : ~ConnectionStatusComponent()
    Destroyed --> [*]
```

**Invarianti di sicurezza principali:**

1. `is_valid_` viene controllato all'inizio di `static_on_status_update`: le callback obsolete dopo un errore di costruzione vengono scartate silenziosamente.
2. `is_prepared_for_destruction_` interrompe immediatamente tutte le callback in ingresso dopo che viene chiamata `prepareForDestruction()`, impedendo l'accesso a oggetti LVGL non più validi durante la fase di distruzione.
3. La navigazione tra schermate è **sempre rinviata** a un `lv_timer`: non viene mai attivata in modo sincrono all'interno di una callback di evento LVGL.
4. `pending_config_` (membro statico) memorizza la configurazione per la callback del timer, evitando un riferimento pendente a una struct allocata sullo stack.

---

## Dipendenze

```mermaid
graph LR
    CSC["ConnectionStatusComponent\n(grblHAL)"]

    subgraph "Piattaforma core"
        VALUES["ESP3DValues\nvalues.md"]
    end

    subgraph "Framework UI"
        LVGL["Libreria LVGL"]
        UIMGR["UIManager\nui_core.md"]
        SCREEN_TYPE["ESP3DScreenType\ngrblhal_module_screen_router.md"]
    end

    subgraph "Destinazione di navigazione"
        CSS["connectionStatusScreen\nconnection_status_screen.md"]
    end

    subgraph "Host Screens (consumatori)"
        STATUS["statusScreen"]
        JOG["jogScreen"]
        PROBE["probeScreen"]
        TOOL["changeToolScreen"]
    end

    CSC -->|"si sottoscrive / legge"| VALUES
    CSC -->|"chiamate lv_obj_*"| LVGL
    CSC -->|"getOrientationAngle()"| UIMGR
    CSC -->|"createScreen()"| SCREEN_TYPE
    SCREEN_TYPE -->|"istanzia"| CSS
    STATUS -->|"integra"| CSC
    JOG -->|"integra"| CSC
    PROBE -->|"integra"| CSC
    TOOL -->|"integra"| CSC
```

| Dipendenza | Tipo | Note |
|------------|------|-------|
| `ESP3DValues` → [`values`](values.md) | Runtime | Store osservabile che fornisce gli eventi di modifica di `connection_status` e `server_status` |
| LVGL | Libreria esterna | Tutto il rendering dei widget; confinato rigorosamente al Core 1 |
| `UIManager` | Singleton | Fornisce l'angolo di orientamento corrente per il posizionamento |
| `ESP3DScreenType` | Enum | Identifica la schermata host e la destinazione di navigazione |
| `connectionStatusScreen` → [`connection_status_screen`](connection_status_screen.md) | Destinazione di navigazione | Schermata a dettagli completi aperta al tap |

---

## Varianti tra firmware

Tutti e tre i moduli firmware espongono un'**API pubblica identica** per `ConnectionStatusComponent` e `ConnectionStatusConfig`. L'unica differenza di comportamento è in `compute_display_state()`, che associa i due caratteri di stato grezzi a un byte di stato per la visualizzazione:

| Variante | Stato aggiuntivo | Percorso dell'header |
|---------|-------------|-------------|
| **grblHAL** (questo modulo) | `"R"` sola lettura / token PASSIVE | `main/display/cnc/grblhal/components/connection_status.h` |
| grbl → [`grbl_module_connection_status`](grbl_module_connection_status.md) | — | `main/display/cnc/grbl/components/connection_status.h` |
| fluidnc → [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | — | `main/display/cnc/fluidnc/components/connection_status.h` |

Questo design garantisce che tutte le schermate host possano essere aggiornate in modo identico tra i vari firmware di destinazione — solo la variante grblHAL produce un aspetto distinto per lo stato PASSIVO (`"R"`).

---

## Schema di utilizzo

Inserimento tipico in una schermata host grblHAL:

```cpp
#include "cnc/grblhal/components/connection_status.h"

static ConnectionStatusComponent* cs_component = nullptr;

// --- Screen creation ---
static void onScreenAboutToDestroy();

ConnectionStatusConfig cs_config;
cs_config.align               = ConnectionStatusComponent::get_alignment();
cs_config.x_offset            = ConnectionStatusComponent::get_x_position();
cs_config.y_offset            = ConnectionStatusComponent::get_y_position();
cs_config.return_screen       = ESP3DScreenType::main;
cs_config.prepare_parent_screen_destruction = onScreenAboutToDestroy;

cs_component = new (std::nothrow) ConnectionStatusComponent(
    container,
    ESP3DScreenType::status,   // host_screen identity
    cs_config,
    ui_manager.getOrientationAngle()
);

if (!cs_component || !cs_component->isValid()) {
    // Handle allocation failure — do NOT throw in LVGL context
    delete cs_component;
    cs_component = nullptr;
}

// --- Orientation change ---
if (cs_component) {
    cs_component->updateOrientation(new_angle);
}

// --- Pre-destroy hook (called from ConnectionStatusConfig callback) ---
static void onScreenAboutToDestroy() {
    if (cs_component) {
        cs_component->prepareForDestruction();
    }
}

// --- LV_EVENT_DELETE handler ---
static void onScreenDestroy(lv_event_t *e) {
    delete cs_component;
    cs_component = nullptr;
}
```

> **Nota sulla memoria:** usa `new (std::nothrow)` e controlla sempre `isValid()`. L'heap embedded può essere molto piccolo (< 1 KB come blocco libero massimo sotto carico). Non lanciare mai un'eccezione dentro un evento LVGL o una callback della schermata: un'eccezione non gestita resetta la scheda. Vedi [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Modifiche a14

- **Nessuna eccezione dal costruttore.** I chiamanti usano `new (std::nothrow)` e controllano `isValid()`; un'eccezione raggiungerebbe `std::terminate`. In caso di errore il costruttore termina anticipatamente e annulla ciò che ha già fatto (registrazione del componente in `ui_manager`, sottoscrizioni dei valori), e `is_valid_` viene impostato solo quando la costruzione è riuscita completamente. Il distruttore salta quindi `prepareForDestruction()` per un componente costruito solo parzialmente.
- **`updateThemeColor()`** riapplica ogni colore dipendente dal tema: bordo del cerchio di pressione (`ESP3D_ACCENT_SELECT_COLOR`), arco dello spinner (`ESP3D_ACCENT_ACTIVE_COLOR`) e il ricoloraggio dello stato, ricalcolato dai caratteri di transport / server memorizzati nella cache (`compute_display_state()`). La schermata delle impostazioni la chiama durante l'anteprima in tempo reale del tema e quando un tema viene applicato.
- I livelli radio scrivono `connection_status` / `server_status` solo quando la radio è il link CNC (`ESP3DNetwork::radioIsCncLink()`, vedi [network.md](network.md)), quindi con un link CNC seriale e WiFi per l'accesso remoto l'icona segue solo il transport CNC.

---

## Documentazione correlata

| Documento | Rilevanza |
|----------|-----------|
| [`connection_status_screen`](connection_status_screen.md) | Schermata a dettagli completi verso cui questo componente naviga al tap |
| [`grblhal_module_screen_router`](grblhal_module_screen_router.md) | Dispatcher di `createScreen()`; instrada `ESP3DScreenType::connection_status` verso `connectionStatusScreen` |
| [`grblhal_module_change_tool`](grblhal_module_change_tool.md) | Schermata host che integra questo componente |
| [`grblhal_module_probe`](grblhal_module_probe.md) | Schermata host che integra questo componente e reagisce a `"C"` per rilasciare il blocco di sistema |
| [`grbl_module_connection_status`](grbl_module_connection_status.md) | Controparte grbl (API identica, nessuno stato `"R"`) |
| [`fluidnc_module_connection_status`](fluidnc_module_connection_status.md) | Controparte fluidnc (API identica, nessuno stato `"R"`) |
| [`values`](values.md) | Store osservabile `ESP3DValues` che gestisce gli aggiornamenti di stato |
| [`connection_management`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) | Ciclo di vita complessivo della connessione e semantica dei caratteri di stato |
| [`screens_architecture`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema di schermate LVGL e regole obbligatorie di transizione basate su timer |
| [`esp32_memory_constraints`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Frammentazione dell'heap e schemi di allocazione sicuri per ESP32 |
