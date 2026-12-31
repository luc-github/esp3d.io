---
title: "Panoramica del modulo `common_screens`"
---

# Panoramica del modulo `common_screens`

**Percorso:** `main/display/screens`

## Scopo

Il modulo `common_screens` fornisce la libreria completa di schermate LVGL riutilizzabili e indipendenti dal firmware per la Pibot CNC Pendant. È suddiviso in sei sottomoduli che coprono insieme tutte le schermate di cui l'applicazione ha bisogno al di fuori dei flussi specifici del firmware CNC (FluidNC, grbl, grblHAL). Ogni sottomodulo si basa sull'infrastruttura di base definita in questo stesso modulo e segue un pattern di ciclo di vita condiviso applicato tramite macro (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`, `ESP3D_PREPARE_DESTRUCTION_GUARD`).

Tutte le schermate vengono eseguite esclusivamente sul **Core 1** (il task LVGL) e utilizzano una distruzione in due fasi basata su timer per evitare di eliminare oggetti LVGL dall'interno delle callback di evento.

---

## Riepilogo dei sottomoduli

| Sottomodulo | Percorso | Schermate principali |
|---|---|---|
| `screen_base_infrastructure` | `generic_screen.h`, `circular_menu_screen.h`, `list_menu_screen.h` | Classi di base per tutte le schermate |
| `modal_dialog_screens` | `input_screen.h/cpp`, `message_box_screen.h/cpp` | Input da tastiera, dialoghi di conferma/informazioni |
| `network_scan_screens` | `wifi_scan_screen.cpp`, `scan_bt_screen.cpp`, `server_scan_screen.cpp` | Scansione e selezione asincrone di AP WiFi, dispositivi BT e server mDNS |
| `settings_selection_screens` | `baudrate_screen.cpp`, `polling_screen.cpp`, `screen_timeout_screen.cpp`, `output_selection_screen.cpp`, `languages_screen.cpp` | Selezioni da elenco predefinito salvate in NVS |
| `connection_status_screen` | `connection_status_screen.h/cpp` | Hub interattivo per la diagnostica della connessione transport/CNC |
| `system_lifecycle_screens` | `splash_screen.cpp`, `update_screen.cpp` | Splash all'avvio e aggiornamento del firmware/delle risorse su scheda SD |

---

## Architettura

### Posizione nel framework dell'interfaccia

```mermaid
graph TD
    LVGL[LVGL - Core 1]
    UC[ui_core\nUIManager · ThemeStyles · esp3d_resources]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens ← questo modulo]
    CNC[cnc_shared\nfluidnc · grbl · grblhal]

    LVGL --> UC
    LVGL --> COMP
    UC --> CS
    COMP --> CS
    CS --> CNC

    style CS fill:#d4edda,stroke:#155724
```

### Grafico delle dipendenze tra i sotto-moduli interni

```mermaid
graph TD
    SBI[screen_base_infrastructure\nGenericScreen · CircularMenuScreen · ListMenuScreen]
    MDS[modal_dialog_screens\ninputScreen · messageBoxScreen]
    NSS[network_scan_screens\nwifi · bt · server]
    SSS[settings_selection_screens\nbaudrate · polling · timeout · output · language]
    CSS[connection_status_screen]
    SLS[system_lifecycle_screens\nsplash · update]

    SBI --> MDS
    SBI --> NSS
    SBI --> SSS
    SBI --> CSS
    SBI --> SLS
    MDS -.->|usato da| NSS
    MDS -.->|usato da| SSS
    MDS -.->|usato da| CSS
```

### Gerarchia delle classi

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +bool is_prepared_for_destruction_
        +static bool transition_in_progress_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
    }

    class CircularMenuScreen {
        +CircularMenuComponent* circular_menu_
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        +ListMenuComponent* list_menu_
        +prepareForDestruction()
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen

    GenericScreen <.. inputScreen : istanzia
    GenericScreen <.. messageBoxScreen : istanzia
    GenericScreen <.. connectionStatusScreen : istanzia
    GenericScreen <.. splashScreen : lv_obj grezzo (nessun GenericScreen)
    GenericScreen <.. updateScreen : istanzia
    ListMenuScreen <.. baudrateScreen : istanzia
    ListMenuScreen <.. wifiScanScreen : istanzia
    ListMenuScreen <.. scanBTScreen : istanzia
    ListMenuScreen <.. serverScanScreen : istanzia
    ListMenuScreen <.. languagesScreen : istanzia
    CircularMenuScreen <.. mainScreen : istanzia (cnc_shared)
```

---

## Pattern di ciclo di vita condiviso

Ogni schermata di questo modulo segue lo stesso pattern di distruzione a due fasi basato su timer, per rispettare il vincolo a thread singolo di LVGL.

```mermaid
sequenceDiagram
    participant CB as Callback di evento (Core 1)
    participant Screen as AnyScreen
    participant T1 as cleanup_timer_cb
    participant T2 as transition_timer_cb
    participant LVGL

    CB->>T1: lv_timer_create(0 ms)
    T1->>Screen: prepareForDestruction()
    Note over Screen: Guardie impostate - eventi bloccati
    T1->>T2: lv_timer_create(50 ms)
    T2->>LVGL: createScreen(next) → new GenericScreen
    Note over LVGL: lv_screen_load(next) (nessuna animazione),<br/>poi lv_obj_del(old) in modo sincrono
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy()
```

Non c'è alcuna animazione di caricamento (rimossa) né eliminazione ritardata: vedi
`docs/architecture/screen_transitions_flow.md` § *Old screen deletion*.

Variabili di guardia chiave condivise da tutte le schermate:

| Variabile | Ruolo |
|---|---|
| `is_prepared_for_destruction_` | Blocca le rientrate dopo l'inizio del teardown |
| `cleanup_executed_` | Rende `prepareForDestruction()` idempotente |
| `transition_in_progress_` (statica) | Impedisce transizioni di schermata rientranti |

---

## Dettagli dei sotto-moduli

### `screen_base_infrastructure`

Il livello fondazionale. Fornisce tre classi base utilizzate da tutte le altre schermate del progetto:

- **`GenericScreen`** (`generic_screen.h`) — possiede l'oggetto schermata LVGL, un contenitore di contenuti ruotabile e una striscia di pulsanti `VirtualButtonsComponent`. Si registra presso `UIManager`.
- **`CircularMenuScreen`** (`circular_menu_screen.h`) — estende `GenericScreen` con un selettore di sezioni radiale (`CircularMenuComponent`). Usata da `main_screen` e `settings_screen`.
- **`ListMenuScreen`** (`list_menu_screen.h`) — estende `GenericScreen` con una lista a scorrimento virtuale (`ListMenuComponent`). Usata da tutte le schermate basate su liste.

### `modal_dialog_screens`

Due dialoghi sovrapposti a schermo intero, invocabili da qualsiasi schermata dell'applicazione:

- **`inputScreen`** — input da tastiera configurabile (numerico, alfanumerico, PIN, lista separata da punti e virgola). Valida intervallo, cifre decimali, lunghezza e zeri iniziali opzionali.
- **`messageBoxScreen`** — dialoghi tipizzati (`Information`, `Confirmation`, `Error`, `InformationWithAction`) con fino a tre pulsanti di azione.

Entrambi usano una **catena di timer di creazione** (per consentire il teardown del chiamante prima che il dialogo appaia) e una **catena di timer di chiusura** (per distruggere in sicurezza e navigare via).

### `network_scan_screens`

Tre schermate asincrone di scansione e selezione che condividono lo stesso pattern: una base `ListMenuScreen`, un task FreeRTOS di scansione (fuori dal thread LVGL), un timer di polling da 250 ms e un indicatore di caricamento.

- **`wifiScanScreen`** — scansiona gli AP 802.11, gestisce tre stati del driver WiFi, richiede le password tramite `inputScreen` e naviga verso `connectionStatusScreen`.
- **`scanBTScreen`** — scansiona i dispositivi BT Classic / BLE, supporta l'inserimento del PIN, timer di conto alla rovescia che mostra la durata residua della scansione.
- **`serverScanScreen`** — individua i server CNC tramite mDNS (`_telnet._tcp` o `_ws._tcp`), protegge da una nota condizione di gara TLSF/lwIP durante la riconnessione.

### `settings_selection_screens`

Cinque selettori a lista mono-scopo che scrivono immediatamente in NVS e applicano la modifica in tempo reale:

| Schermata | Chiave NVS scritta | Effetto in tempo reale |
|---|---|---|
| `baudrateScreen` | `esp3d_baud_rate` | `serialClient.change_baud_rate()` |
| `pollingScreen` | `esp3d_polling_interval` | `gcodeHandler.updateReportingInterval()` |
| `screenTimeoutScreen` | `esp3d_screen_timeout` | `ActivitySubscriber::setTimeout()` |
| `outputSelectionScreen` | `esp3d_output_client`, `esp3d_radio_mode` | Cambio in tempo reale o riavvio |
| `languagesScreen` | codice della lingua attiva | `ui_manager.setLanguage()` — nessun riavvio |

### `connection_status_screen`

Un hub diagnostico a schermo intero che mostra fianco a fianco lo stato del trasporto e del server CNC, con pulsanti di azione adattivi che cambiano in base al carattere corrente dello stato della connessione (`C`, `T`, `A`, `?`, `.`). Si sottoscrive ai valori `connection_status` e `server_status` di `ESP3DValues`. Fornisce flussi di reinserimento del PIN/della password in caso di autenticazione non riuscita.

### `system_lifecycle_screens`

Due schermate che delimitano la vita operativa del dispositivo:

- **`splashScreen`** — mostrata all'avvio; carica le macro, visualizza il logo e passa automaticamente alla schermata successiva dopo 1 500 ms. Usa LVGL diretto (niente `GenericScreen`) per ridurre al minimo la pressione sull'heap all'avvio.
- **`updateScreen`** — mostrata quando il servizio di aggiornamento su scheda SD rileva firmware, risorse o file di configurazione in attesa. Usa i font integrati nel firmware (non XIP) perché la partizione `ui_resources` potrebbe essere cancellata mentre la schermata è attiva. L'avanzamento viene instradato tramite `ESP3DValues` per restare thread-safe (l'aggiornamento gira sul Core 0, LVGL sul Core 1).

---

## Dipendenze chiave

```mermaid
graph LR
    CS[common_screens]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM[UIManager\nThemeStyles · ThemeColors]
        RES[esp3d_resources]
    end

    subgraph core_platform
        VAL[ESP3DValues]
        SET[ESP3DSettings]
        TR[ESP3DTranslationService]
    end

    LVGL[LVGL]
    LOG[esp3d_log]

    CS --> VBC
    CS --> CMC
    CS --> LMC
    CS --> UIM
    CS --> RES
    CS --> VAL
    CS --> SET
    CS --> TR
    CS --> LVGL
    CS --> LOG
    CMC --> RBC
    LMC --> RBC
```

## Documentazione dei componenti principali

| Documento | Contenuto |
|---|---|
| `docs/architecture/screens_architecture.md` | Sistema schermate completo: `UIManager`, `ESP3DScreenType`, registrazione, orientamento, ciclo di vita completo |
| `docs/architecture/screen_transitions_flow.md` | Pattern di transizione sicura basato su timer; macro `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` |
| `docs/architecture/Input_system.md` | Instradamento di encoder fisico, pulsanti, interruttore e potenziometro verso i pulsanti virtuali |
| `docs/ui_resources/ui_style_guide.md` | Architettura di `ThemeStyles`, funzioni `apply*`, inventario degli stili per schermata |
| `docs/ui_resources/theme_palette.md` | 26 token di colore semantici (costanti `ESP3D_*`), formato RGBA, valori per tema |
| `docs/guides/esp32_memory_constraints.md` | Guida alla frammentazione dell'heap; regole di allocazione per build con risorse limitate |
| `docs/features/feature_resource_matrix.md` | Esclusione reciproca WiFi/BT/socket-client; budget di RAM |
| `docs/features/mdns.md` | Servizi registrati mDNS (rilevante per `serverScanScreen`) |
| `docs/ui_resources/development.md` | Formato binario della partizione `ui_resources`; meccanismi di aggiornamento da scheda SD (rilevante per `updateScreen` e `languagesScreen`) |
| `docs/architecture/connection_management.md` | Ciclo di vita del trasporto e protocollo a caratteri per lo stato della connessione |

## Moduli correlati

- [network_scan_screens](network_scan_screens.md)


## Documenti di design (repository)

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)
