---
title: "grbl_module_screen_router"
---

# grbl_module_screen_router

## Panoramica

Il `grbl_module_screen_router` è il livello centralizzato di smistamento delle schermate per il **target firmware grbl CNC**. Possiede un'unica funzione pubblica — `createScreen(ESP3DScreenType)` — che converte un token di tipo di schermata in una chiamata concreta di creazione di una schermata LVGL. Ogni transizione di schermata nel target grbl passa da questo unico punto di ingresso, fornendo al resto del sistema un'API stabile e indipendente dal firmware per la navigazione.

Il modulo si trova in:

```
main/display/cnc/grbl/screens/esp3d_screen_type.cpp   (implementation)
main/display/cnc/grbl/screens/esp3d_screen_type.h     (enum + forward declaration)
```

Una controparte strutturalmente identica (`grblhal_module_screen_router`) esiste in `main/display/cnc/grblhal/screens/`. Entrambi condividono la stessa definizione di enum e la stessa logica di instradamento; differiscono solo per le implementazioni di schermata specifiche del firmware che includono.

---

## Architettura

### Posizione nella gerarchia dell'interfaccia

```mermaid
graph TD
    UIManager["UIManager\n(esp3d_ui.h)"]
    Router["createScreen()\ngrbl_module_screen_router"]
    Common["Schermate comuni\n(common_screens)"]
    CNCShared["Schermate condivise CNC\n(cnc_shared)"]
    GrblSpecific["Schermate specifiche di grbl\n(grbl_module_files / change_tool / probe)"]
    ConnStatus["ConnectionStatusComponent\n(grbl_module_connection_status)"]

    UIManager -->|"chiama createScreen(type)"| Router
    Router -->|"delega a namespace::create()"| Common
    Router -->|"delega a namespace::create()"| CNCShared
    Router -->|"delega a namespace::create()"| GrblSpecific
    Router -->|"istanza con cfg"| ConnStatus
```

`UIManager` (vedi [ui_core.md](ui_core.md)) gestisce il registro delle schermate attive e possiede il ciclo di vita degli oggetti LVGL. Quando è necessaria una transizione chiama `createScreen()` con un token tipizzato; il router risolve quel token nella funzione `namespace::create()` corretta senza che il chiamante debba sapere quali file di implementazione sono coinvolti.

---

## Tipi principali

### Enum `ESP3DScreenType`

Definito in `esp3d_screen_type.h`. Ogni destinazione navigabile ha un enumeratore; alcune sono compilate condizionalmente in base ai flag hardware/di funzionalità:

| Enumeratore | Condizione | Descrizione |
|---|---|---|
| `none` | sempre | Sentinella / nessuna schermata |
| `splash` | sempre | Schermata iniziale di avvio |
| `main` | sempre | Hub di navigazione principale CNC |
| `settings` | sempre | Menu circolare delle impostazioni |
| `settings_list` | sempre | Elenco piano delle impostazioni |
| `information` | sempre | Informazioni sul firmware / sul dispositivo |
| `languages` | sempre | Selezione della lingua |
| `baudrate` | sempre | Selettore del baud rate |
| `polling` | sempre | Selettore dell'intervallo di polling |
| `status` | sempre | Stato CNC in tempo reale (avanzamento, mandrino, override) |
| `gc_state` (a14) | sempre | Sottoschermata dello stato GC della schermata di stato: stato del parser, WCS G54–G59, unità di lavoro G20/G21 (`gcStateScreen::create()`) |
| `range_editor` (a14) | sempre | Editor generico di valori con limiti; presente nell'enum ma aperto direttamente dal chiamante (`rangeEditorScreen::create(data)`), non tramite il router |
| `jog` | sempre | Jogging / movimento degli assi |
| `files` | sempre | Gestore di file (scansione nativa grbl) |
| `macros` | sempre | Gestore di macro |
| `change_tool` | sempre | Flusso di lavoro per il cambio utensile |
| `probe` | sempre | Flusso di lavoro per il probing |
| `firmware_status` | sempre | Registro dei messaggi / stato del firmware |
| `connection_status` | sempre | Stato della connessione al trasporto + server |
| `message_box` | sempre | Dialogo modale di messaggio / conferma |
| `input` | sempre | Input generico di testo / numerico / PIN |
| `output_selection` | BT o WiFi o UART ext | Selettore dell'output del trasporto |
| `screen_timeout` | `ESP3D_BRIGHTNESS_CONTROL_FEATURE` | Selettore del timeout del display |
| `scan_bt` | `ESP3D_BT_SERIAL_FEATURE` o `ESP3D_BT_BLE_FEATURE` | Scansione dei dispositivi Bluetooth |
| `wifi_scan` | `ESP3D_WIFI_FEATURE` | Scansione degli AP WiFi |
| `server_scan` | `ESP3D_IP_CNC_CLIENT_FEATURE` | Scansione dei server CNC-over-IP |
| `update` | `ESP3D_UPDATE_FEATURE` | Aggiornamento OTA / SD |
| `empty` | sempre | Sentinella (fine dell'enum) |

> **Nota:** `message_box`, `input` e `firmware_status` compaiono nell'enum ma non vengono distribuiti tramite `createScreen()`. Sono overlay modali avviati direttamente dalle schermate che li necessitano (ad esempio tramite `messageBoxScreen::show_confirmation()` o `inputScreen::show_numeric_input()`).

### Enum `ComponentType`

Anche definito in `esp3d_screen_type.h`. Usato da `UIManager` come parte della chiave del registro dei componenti (`screenType_componentType`):

| Enumeratore | Componente LVGL |
|---|---|
| `generic_screen` | base `GenericScreen` |
| `circular_menu_screen` | `CircularMenuScreen` |
| `virtual_buttons` | `VirtualButtonsComponent` |
| `circular_menu` | `CircularMenuComponent` |
| `list_menu` | `ListMenuComponent` |
| `list_menu_screen` | `ListMenuScreen` |
| `connection_status` | `ConnectionStatusComponent` |
| `firmware_status` | `FirmwareStatusComponent` |
| `message_box` | Widget della casella di messaggio |
| `panel` | `PanelComponent` |

### Tabelle di stringhe di debug

Quando `ESP3D_LOG` è abilitato, l'header definisce anche due array di stringhe e due macro di supporto:

```cpp
#define SCREEN_STR(index)    screen_type_names[static_cast<uint8_t>(index)]
#define COMPONENT_STR(index) component_type_names[static_cast<uint8_t>(index)]
```

Questi vengono utilizzati da `createScreen()` per emettere una riga di log leggibile a ogni transizione:

```
esp3d_log("Creating screen of type: %s", SCREEN_STR(screen_type));
```

---

## API pubblica

### `createScreen(ESP3DScreenType screen_type)`

```cpp
// main/display/cnc/grbl/screens/esp3d_screen_type.h
void createScreen(ESP3DScreenType screen_type);
```

**Sicurezza thread / LVGL:** deve essere chiamata esclusivamente dal task LVGL (Core 1). Tutte le transizioni di schermata usano callback timer (`lv_timer_*`) per rinviare distruzione e creazione fuori dagli handler degli eventi; `createScreen` stessa è il passo finale di quella sequenza rinviata.

**Gestione degli errori:** un valore `screen_type` sconosciuto registra un errore con `esp3d_log_e` e ripiega su `mainScreen::create()`, impedendo la visualizzazione di uno schermo vuoto.

---

## Routing schermata-namespace

```mermaid
flowchart TD
    IN["createScreen(ESP3DScreenType)"]

    IN --> SPLASH["splash\n→ splashScreen::create()"]
    IN --> MAIN["main\n→ mainScreen::create()"]
    IN --> STATUS["status\n→ statusScreen::create()"]
    IN --> GCSTATE["gc_state\n→ gcStateScreen::create()"]
    IN --> JOG["jog\n→ jogScreen::create()"]
    IN --> FILES["files\n→ filesScreen::create()"]
    IN --> MACROS["macros\n→ macrosScreen::create()"]
    IN --> PROBE["probe\n→ probeScreen::create()"]
    IN --> CHANGE["change_tool\n→ changeToolScreen::create()"]
    IN --> SETTINGS["settings\n→ settingsScreen::create()"]
    IN --> SLIST["settings_list\n→ settingsListScreen::create()"]
    IN --> INFO["information\n→ informationScreen::create()"]
    IN --> LANG["languages\n→ languagesScreen::create()"]
    IN --> BAUD["baudrate\n→ baudrateScreen::create()"]
    IN --> POLL["polling\n→ pollingScreen::create()"]
    IN --> CONN["connection_status\n→ connectionStatusScreen::create(cfg)\ncfg.return_screen = settings"]

    IN -->|"#if BT_SERIAL or BT_BLE"| BTSC["scan_bt\n→ scanBTScreen::create()"]
    IN -->|"#if WIFI_FEATURE"| WIFI["wifi_scan\n→ wifiScanScreen::create()"]
    IN -->|"#if IP_CNC_CLIENT"| SRVSCAN["server_scan\n→ serverScanScreen::create()"]
    IN -->|"#if BT or WIFI or UART_EXT"| OUT["output_selection\n→ outputSelectionScreen::create()"]
    IN -->|"#if BRIGHTNESS_CONTROL"| TOUT["screen_timeout\n→ screenTimeoutScreen::create()"]
    IN -->|"#if UPDATE_FEATURE"| UPD["update\n→ updateScreen::create()"]

    IN -->|"predefinito / sconosciuto"| FALLBACK["⚠ esp3d_log_e + mainScreen::create()"]
```

---

## Dipendenze dei componenti

```mermaid
graph LR
    Router["esp3d_screen_type.cpp\ngrbl_module_screen_router"]

    subgraph "Schermate condivise CNC"
        S1["mainScreen"]
        S2["statusScreen"]
        S3["jogScreen"]
        S4["settingsScreen\nsettingsListScreen"]
        S5["firmwareStatusScreen"]
        S6["macrosScreen"]
        S7["informationScreen"]
    end

    subgraph "Schermate specifiche GRBL"
        G1["filesScreen\ngrbl_module_files"]
        G2["changeToolScreen\ngrbl_module_change_tool"]
        G3["probeScreen\ngrbl_module_probe"]
    end

    subgraph Schermate comuni
        C1["splashScreen"]
        C2["languagesScreen"]
        C3["baudrateScreen"]
        C4["pollingScreen"]
        C5["connectionStatusScreen"]
        C6["wifiScanScreen"]
        C7["scanBTScreen"]
        C8["serverScanScreen"]
        C9["outputSelectionScreen"]
        C10["screenTimeoutScreen"]
        C11["updateScreen"]
    end

    subgraph "Infrastructure"
        I1["esp3d_log"]
        I2["UIManager"]
        I3["GenericScreen"]
    end

    Router --> S1 & S2 & S3 & S4 & S5 & S6 & S7
    Router --> G1 & G2 & G3
    Router --> C1 & C2 & C3 & C4 & C5 & C6 & C7 & C8 & C9 & C10 & C11
    Router --> I1
    G1 & G2 & G3 & C5 --> I2
    S1 & S2 & S3 & S4 --> I3
```

---

## Attivazione delle funzionalità a tempo di compilazione

Diversi tipi di schermata sono completamente esclusi dal binario quando la funzionalità che li supporta è disabilitata. Gli stessi controlli `#if` appaiono sia nell'enum (nell'header) sia nello `switch` (nell'implementazione), così il compilatore non vede mai un enumeratore non risolvibile né un simbolo `namespace::create` mancante.

```mermaid
graph LR
    BT["ESP3D_BT_SERIAL_FEATURE\no ESP3D_BT_BLE_FEATURE"]
    WIFI["ESP3D_WIFI_FEATURE"]
    IP["ESP3D_IP_CNC_CLIENT_FEATURE"]
    BRT["ESP3D_BRIGHTNESS_CONTROL_FEATURE"]
    UPD["ESP3D_UPDATE_FEATURE"]
    UART["ESP3D_UART_EXT_FEATURE"]

    BT -->|"abilita"| SBT["scan_bt"]
    WIFI -->|"abilita"| SWIFI["wifi_scan"]
    IP -->|"abilita"| SIP["server_scan"]
    BRT -->|"abilita"| SBRT["screen_timeout"]
    UPD -->|"abilita"| SUPD["update"]
    BT & WIFI & UART -->|"abilita anche uno"| SOUT["output_selection"]
```

Le flag delle funzionalità sono dichiarate come `OPTION()` in `CMakeLists.txt` e convertite in definizioni del preprocessor da `cmake/features.cmake`. I vincoli di esclusione reciproca (ad es. Bluetooth e WiFi non possono essere entrambi attivi) sono validati da `cmake/sanity_check.cmake`. Vedi [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) per la matrice completa di compatibilità.

---

## Flusso di transizione delle schermate

Tutta la navigazione segue il pattern differito basato su timer richiesto dal modello a singolo thread di LVGL (Core 1). `createScreen` è sempre il passaggio di *destinazione*: non distrugge mai direttamente la schermata precedente.

```mermaid
sequenceDiagram
    participant User as Evento utente / sistema
    participant CB as Callback di evento<br/>(LVGL task, Core 1)
    participant TTmr as transition_timer_cb<br/>(lv_timer, tick seguente)
    participant CTmr as cleanup_timer_cb<br/>(lv_timer, tick successivo)
    participant Router as createScreen()
    participant NS as namespace::create()
    participant UI as UIManager

    User->>CB: touch / encoder / aggiornamento del valore
    CB->>TTmr: lv_timer_create(transition_timer_cb)
    Note over CB: Ritorna immediatamente - nessun oggetto LVGL modificato
    TTmr->>Router: createScreen(next_type)
    Router->>NS: namespace::create()
    NS->>UI: registerScreen(type, lv_obj)
    NS->>UI: registerComponent(type, comp_type, ptr)
    UI-->>NS: ok
    NS-->>Router: (nuova schermata attiva)
    Router-->>TTmr: (ritorna)
    TTmr->>CTmr: pianifica cleanup_timer_cb
    CTmr->>UI: unregisterScreen / unregisterComponent
    UI-->>CTmr: oggetti della schermata precedente distrutti
```

> **Vincolo LVGL (critico):** gli oggetti LVGL non devono mai essere creati o distrutti all'interno della callback di evento che ha innescato la transizione. Il pattern a due timer (prima la transizione, poi la pulizia) garantisce che entrambe le operazioni avvengano su tick LVGL separati, in sicurezza fuori dallo stack degli eventi. Violare questa regola causa crash da use-after-free. Vedi [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) per il riferimento autorevole.

---

## Caso speciale di `connection_status`

Il caso `connection_status` è l'unico che passa una struct di configurazione a `create()`. Il router imposta in modo fisso `cfg.return_screen = ESP3DScreenType::settings`, il che significa che il pulsante Indietro nella schermata di stato della connessione torna sempre alla schermata delle impostazioni. I chiamanti che necessitano di una destinazione di ritorno diversa devono invocare direttamente `connectionStatusScreen::create(cfg)` invece di passare dal router.

```cpp
case ESP3DScreenType::connection_status:
{
    connectionStatusScreen::ConnectionStatusScreenConfig cfg;
    cfg.return_screen = ESP3DScreenType::settings;
    connectionStatusScreen::create(cfg);
    break;
}
```

La struct `ConnectionStatusScreenConfig` (definita in `main/display/screens/connection_status_screen.h`) contiene il campo `return_screen` (predefinito `ESP3DScreenType::main`) e, dalla versione a14, `open_server_scan_when_connected` (predefinito `false`, impostato dalla schermata di scansione WiFi, vedi [connection_status_screen.md](connection_status_screen.md)).

---

## Confronto tra i router grbl e grblHAL

Entrambi i target di firmware hanno un file router strutturalmente identico. L'unica differenza significativa è l'implementazione di `filesScreen` che viene collegata:

| Aspetto | grbl | grblHAL |
|---|---|---|
| Percorso del file | `main/display/cnc/grbl/screens/esp3d_screen_type.cpp` | `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp` |
| Enum / header | `main/display/cnc/grbl/screens/esp3d_screen_type.h` | `main/display/cnc/grblhal/screens/esp3d_screen_type.h` |
| `filesScreen` | Scansione SD nativa tramite `file_scan_task` + `scan_check_timer_cb` | Aggiornamenti push tramite `onFileEntryUpdate` + `watchdog_timer_cb` |
| Tutte le altre schermate | Routing e implementazione identici | Routing e implementazione identici |

I corpi dei due `switch` sono identici. La selezione del target avviene in fase di build tramite `CMakeLists.txt`; per ogni build viene compilato un solo target di firmware.

---

## Documentazione correlata

| Argomento | Riferimento |
|---|---|
| Panoramica dell'architettura delle schermate | [`docs/architecture/screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Pattern di transizione sicura tra le schermate | [`docs/architecture/screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Schermata dei file grbl | [grbl_module_files.md](grbl_module_files.md) |
| Schermata di probe grbl | [grbl_module_probe.md](grbl_module_probe.md) |
| Schermata di cambio utensile grbl | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Componente di stato della connessione grbl | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Schermate condivise CNC (stato, jog, macro, …) | [cnc_shared.md](cnc_shared.md) |
| Schermate comuni (splash, scansione, selettori delle impostazioni) | [common_screens.md](common_screens.md) |
| UIManager, tema e sistema di stile | [ui_core.md](ui_core.md) |
| Matrice di compatibilità delle feature flag | [`docs/features/feature_resource_matrix.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/feature_resource_matrix.md) |
| Flussi UX schermata per schermata | [`docs/ux_flows/`](ux_flows/) |
