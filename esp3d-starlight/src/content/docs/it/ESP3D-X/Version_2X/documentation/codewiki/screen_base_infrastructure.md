---
title: "Infrastruttura di base dello schermo"
---

# Infrastruttura di base dello schermo

## Introduzione

Il modulo `screen_base_infrastructure` definisce le tre classi fondamentali su cui è costruita ogni schermata LVGL
del sistema UI di ESP3D-TFT:

| Classe | Intestazione | Ruolo |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | Base principale — schermata LVGL + contenitore ruotabile + striscia di pulsanti virtuali |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | Estende `GenericScreen` con un componente di selezione radiale delle sezioni |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | Estende `GenericScreen` con un componente di navigazione a elenco scorrevole |

Tutte le schermate concrete del progetto ereditano da una di queste tre classi. L'infrastruttura
gestisce la proprietà degli oggetti LVGL, la rotazione dell'orientamento, le callback del tema e della lingua,
la gestione dei pulsanti virtuali, la distruzione sicura in due fasi e la protezione delle transizioni, così le singole
schermate implementano solo la propria logica di contenuto.

---

## Panoramica dell'architettura

### Gerarchia delle classi

```mermaid
classDiagram
    class GenericScreen {
        -lv_obj_t* screen_
        -lv_obj_t* container_
        -VirtualButtonsComponent* virtual_buttons_
        -bool is_valid_
        -bool is_prepared_for_destruction_
        -int32_t orientation_
        -ComponentType component_type_
        +static bool transition_in_progress_
        +static ESP3DScreenType host_screen_static_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
        +getVirtualButtons() VirtualButtonsComponent*
        +updateButtonsStyles()
        +getHostScreen()$ ESP3DScreenType
    }

    class CircularMenuScreen {
        -CircularMenuComponent* circular_menu_
        -bool is_prepared_for_destruction_screen_
        +getCircularMenu() CircularMenuComponent*
        +showMenu()
        +prepareForDestruction()
    }

    class ListMenuScreen {
        -ListMenuComponent* list_menu_
        -bool is_prepared_for_destruction_screen_
        +getListMenu() ListMenuComponent*
        +prepareForDestruction()
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +updateOrientation(angle)
        +updateButtonsStyles(force)
        +prepareForDestruction()
        +isValid() bool
    }

    class CircularMenuComponent {
        +showMenu()
        +simulate_click(section_id)
        +releaseSection(section_id)
        +navigateToNextSection(direction)
        +update_section_icon(id, img)
        +update_section_color_and_mode(id, color, mode)
        +enableEncoderFor(index)
        +prepareForDestruction()
        +isValid() bool
    }

    class ListMenuComponent {
        +move_to_index(idx)
        +move_up()
        +move_down()
        +updateItemList(items, count, size)
        +refresh_visible_items()
        +setFooterActionZoneEnabled(enabled, count)
        +setEncoderInterceptCallback(cb, data)
        +prepareForDestruction()
        +isValid() bool
    }

    class RotaryBaseComponent {
        <<abstract>>
        +processEncoderStep(direction, step, total)*
    }

    GenericScreen <|-- CircularMenuScreen
    GenericScreen <|-- ListMenuScreen
    GenericScreen *-- VirtualButtonsComponent
    CircularMenuScreen *-- CircularMenuComponent
    ListMenuScreen *-- ListMenuComponent
    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
```

### Posizione del modulo nel framework UI

Questo modulo si trova alla base strutturale di `UI_Framework_&_Screens`. Tutti gli altri moduli di schermata dipendono da esso verso l'alto; nulla in questo modulo dipende da una schermata concreta.

```mermaid
graph TD
    UI[Framework_UI_e_schermate]
    UC[ui_core\nUIManager · risorse · snapshot]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← questo modulo"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[moduli firmware\nfluidnc · grbl · grblhal]

    UI --> UC
    UI --> COMP
    UI --> CS
    CS --> SBI
    CS --> MODAL
    CS --> NET
    CS --> SET
    CS --> CONN
    CS --> SYS
    UI --> CNC
    CNC --> FW

    SBI -.->|base per| MODAL
    SBI -.->|base per| NET
    SBI -.->|base per| SET
    SBI -.->|base per| CONN
    SBI -.->|base per| SYS
    SBI -.->|base per| CNC
    SBI -.->|base per| FW

    style SBI fill:#d4edda,stroke:#155724
```

### Mappa di proprietà dei componenti

```mermaid
graph LR
    GS[GenericScreen] -->|crea e possiede| SCR[lv_obj_t screen_]
    GS -->|crea e possiede| CNT[lv_obj_t container_]
    GS -->|crea e possiede| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|eredita| GS
    CMS -->|crea e possiede| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|eredita| GS
    LMS -->|crea e possiede| LMC[ListMenuComponent]

    CMC -->|implementa| RBC[RotaryBaseComponent]
    LMC -->|implementa| RBC
```

---

## GenericScreen

**File:** `main/display/screens/generic_screen.h`

### Scopo

`GenericScreen` possiede i tre oggetti LVGL fondamentali di cui ogni schermata ha bisogno:

- **`screen_`** — l'oggetto schermata LVGL principale, caricato da `lv_screen_load` (senza animazione) nel
  costruttore, che quindi elimina in modo sincrono la schermata precedente.
- **`container_`** — un container figlio a schermo intero che contiene il contenuto effettivo della schermata ed è
  l'oggetto che viene ruotato quando cambia l'orientamento.
- **`virtual_buttons_`** — un `VirtualButtonsComponent` che renderizza la riga dei pulsanti hardware (o emula i
  controlli hardware nelle build solo touch) e invia le callback `on_press`/`on_release` alla schermata proprietaria.

In fase di costruzione la classe registra anche la schermata presso `UIManager` e si sottoscrive alle
notifiche di cambio di orientamento, tema e lingua tramite l'infrastruttura di callback del manager.

### Costruttore

```cpp
GenericScreen(
    lv_obj_t*                  parent,           // nullptr for a root screen
    ESP3DScreenType            host_screen,       // enum ID for this screen
    const virtual_button_conf_t configs[],        // BUTTONS_NB button descriptors
    void*                      user_data,         // forwarded to button callbacks
    int32_t                    angle = 0,         // initial rotation (tenths of degrees)
    ComponentType              component_type = ComponentType::generic_screen
);
```

- `parent` è `nullptr` per una schermata di primo livello; un valore non nullo incorpora la
  schermata come widget figlio (raro).
- `host_screen` è il valore dell'enum `ESP3DScreenType` che identifica questa schermata in
  `UIManager::registerScreen` / `UIManager::getScreen`.
- `configs` deve essere un array di esattamente `BUTTONS_NB` descrittori `virtual_button_conf_t`.
  Ogni descrittore contiene l'immagine dell'icona, lo stato attivo/disattivo, il flag di
  sensibilità al blocco e i puntatori alle callback `on_press`/`on_release`.
- `angle` è espresso in decimi di grado (0, 900, 1800, 2700), in linea con
  `UIManager::getOrientationAngle`.

Dopo la costruzione verifica `isValid()` prima di usare l'oggetto: un'allocazione LVGL non
riuscita lascia l'oggetto in uno stato non valido.

### Interfaccia pubblica

| Metodo | Descrizione |
|---|---|
| `isValid() const` | Restituisce `true` quando tutti gli oggetti LVGL sono stati allocati correttamente. |
| `getScreen() const` | Restituisce l'oggetto schermata `lv_obj_t*` sottostante. |
| `getContainer() const` | Restituisce il contenitore del contenuto ruotabile. |
| `getVirtualButtons() const` | Restituisce il `VirtualButtonsComponent` di proprietà. |
| `prepareForDestruction()` | Avvia la distruzione in due fasi (vedi sotto). |
| `showContainerFrame(bool)` | Attiva/disattiva un bordo di debug attorno al contenitore (ausiliaria di diagnostica). |
| `rotateContainer(int32_t angle)` | Applica un nuovo angolo di rotazione a `container_` e aggiorna i pulsanti virtuali. |
| `updateButtonsStyles()` | Propaga i colori del tema corrente a tutti i pulsanti virtuali. |
| `getHostScreen()` (statico) | Restituisce l'`ESP3DScreenType` della schermata attualmente caricata. |

Il flag statico `transition_in_progress_` è dichiarato `protected` ed è accessibile sia dalle
schermate concrete sia dalle due sottoclassi. Viene impostato all'inizio del costruttore di
`GenericScreen` e azzerato alla sua fine (caricamento della schermata + eliminazione della
schermata precedente).

### Ciclo di vita e sicurezza delle transizioni

Le schermate **non devono mai essere distrutte in modo sincrono dall'interno di una callback di
evento LVGL**. Il pattern sicuro usato in tutto il progetto è:

1. All'interno della callback, contrassegnare i pulsanti virtuali e creare un `lv_timer` one-shot
   (`cleanup_timer_cb`, 0 ms) per uscire dal contesto della callback
   (`ESP3D_TRANSITION_START`).
2. All'interno di `cleanup_timer_cb`, chiamare `prepareForDestruction()` (flag di protezione sulla
   schermata e sul `VirtualButtonsComponent`, disiscrizioni, timer eliminati, puntatori azzerati),
   quindi creare un secondo timer one-shot (`transition_timer_cb`, 50 ms, non bloccante).
3. `transition_timer_cb` chiama `createScreen(target)`. Il costruttore `GenericScreen` della nuova
   schermata la carica con `lv_screen_load` (senza animazione) e poi elimina la schermata precedente
   **sincronamente** (`lv_obj_del`, il che esegue l'`onScreenDestroy()` della schermata precedente).

Questo pattern a due timer garantisce:
- Nessuna callback LVGL viene eseguita su oggetti in fase di eliminazione.
- Nessun oggetto viene distrutto a metà del ciclo di rendering.
- `transition_in_progress_` è impostato durante l'esecuzione del costruttore per sopprimere le
  transizioni rientranti.

Dettagli e stato del precedente `vTaskDelay` di 50 ms nel costruttore:
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Old screen deletion*.

`GenericScreen::prepareForDestruction()` chiama
`virtual_buttons_->prepareForDestruction()` e imposta `is_prepared_for_destruction_ = true`.
Le sottoclassi che ridefiniscono `prepareForDestruction()` devono chiamare
`GenericScreen::prepareForDestruction()` (o almeno gestire i propri sotto-componenti) prima della
chiamata alla classe base.

### Supporto dell'orientamento

`rotateContainer(int32_t angle)` è il singolo punto di ingresso per i cambi di orientamento. Esso:
1. Applica `lv_obj_set_style_transform_rotation` su `container_`.
2. Chiama `virtual_buttons_->updateOrientation(angle)` in modo che ruotino anche le aree di hit-test
   dei pulsanti.

`UIManager` emette una notifica di cambio di orientamento; la callback registrata nella schermata
concreta chiama `rotateContainer`.

---

## CircularMenuScreen

**File:** `main/display/screens/circular_menu_screen.h`

### Scopo

`CircularMenuScreen` aggiunge un `CircularMenuComponent` sopra `GenericScreen`. È la base per
qualsiasi schermata che presenta un menu radiale — sezioni disposte attorno a un disco centrale —
in cui l'utente naviga ruotando un encoder fisico o trascinando una maniglia touch (nelle versioni
solo touch).

Usata da: `main_screen`, `settings_screen` (varianti CNC).

### Costruttore

```cpp
CircularMenuScreen(
    lv_obj_t*                    parent,
    ESP3DScreenType              host_screen,
    const circular_menu_conf_t&  menu_config,      // sections, callbacks, geometry
    const virtual_button_conf_t  button_configs[],
    void*                        user_data,
    int32_t                      angle = 0
);
```

`menu_config` (tipo `circular_menu_conf_t`) contiene:
- Un array di descrittori `SectionData` — uno per fetta — ciascuno che descrive l'immagine
  dell'icona, un'etichetta traducibile, lo stato abilitato/disabilitato, la sensibilità del blocco e le
  callback `on_press`/`on_release`.
- Suggerimenti di geometria (raggio esterno, raggio interno) usati durante il posizionamento di icone e archi.

### Interfaccia pubblica

| Metodo | Descrizione |
|---|---|
| `getCircularMenu() const` | Restituisce il `CircularMenuComponent` di proprietà. |
| `showMenu()` | Delega a `CircularMenuComponent::showMenu()` — rende il menu visibile. |
| Override di `prepareForDestruction()` | Chiama `circular_menu_->prepareForDestruction()` e poi la classe base. |

Le schermate concrete accedono a `getCircularMenu()` per:
- Aggiornare le icone delle sezioni (`update_section_icon`).
- Aggiornare i colori delle sezioni e le modalità di colore (`update_section_color_and_mode`).
- Simulare la selezione programmatica di una sezione (`simulate_click` / `releaseSection`).
- Abilitare la messa a fuoco dell'encoder su un indice di sotto-modalità specifico (`enableEncoderFor`).

### Interazione tra encoder e touch

`CircularMenuComponent` estende `RotaryBaseComponent`. A ogni evento dell'encoder la classe base
accumula gli passi con debounce, quindi attiva `processEncoderStep` in `CircularMenuComponent`,
che chiama `navigateToNextSection` per spostare l'arco in evidenza in senso orario o antiorario.

Nelle versioni solo touch (`!ESP3D_HARDWARE_ENCODER_FEATURE`) il componente crea un oggetto
maniglia di trascinamento sul disco centrale. Trascinandolo viene calcolato un angolo polare
assoluto, mappato sulla fetta più vicina tramite `getSectionAtAngle`, e quella sezione viene
selezionata direttamente — in questo percorso non c'è alcun accumulo di passi. Al rilascio la
maniglia torna a scattare sulla sezione selezionata tramite `updateHandlePosition`.

L'ultima sezione selezionata per `ESP3DScreenType` viene conservata attraverso le transizioni di
schermata nel vettore statico `menu_memories_` (semplice scansione lineare con chiave `screen_id`).
In fase di costruzione `determineInitialSection()` ripristina la selezione conservata.

---

## ListMenuScreen

**File:** `main/display/screens/list_menu_screen.h`

### Scopo

`ListMenuScreen` aggiunge un `ListMenuComponent` sopra `GenericScreen`. È la base per qualsiasi
schermata che mostra un elenco scorrevole e selezionabile: voci delle impostazioni, codici
della lingua, baud rate, nomi dei file e così via.

Usato da: `baudrate_screen`, `polling_screen`, `screen_timeout_screen`,
`output_selection_screen`, `languages_screen`, `files_screen` (varianti grbl / grblhal / fluidnc),
`macros_screen`, `settings_list_screen`, `wifi_scan_screen`, `scan_bt_screen`,
`server_scan_screen`.

### Costruttore

```cpp
ListMenuScreen(
    lv_obj_t*               parent,
    ESP3DScreenType         host_screen,
    const char*             title_text,            // header label
    const void*             items,                 // opaque pointer to item array
    uint32_t                item_count,
    uint32_t                item_size,             // sizeof(item type)
    void (*display_cb)(lv_obj_t*, const void*, void*, void*),  // render one row
    void (*click_cb)(const void*, void*, void*),               // handle row tap
    const virtual_button_conf_t button_configs[],
    int32_t                 initial_selection = -1,
    void*                   user_data = nullptr,
    int32_t                 angle = 0
);
```

La lista memorizza un puntatore **con tipo eraso** all'array di elementi di chi la chiama e lo
riconverte tramite l'aritmetica su `item_size`. Questo consente al componente di gestire qualsiasi
tipo di elemento plain-old-data senza template. Il componente non è responsabile della durata di
`items`; la schermata proprietaria deve mantenere vivo l'array.

`display_cb` riceve `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`.
Le implementazioni chiamano le helper in stile `UIManager` (`applyListNodeStyle`,
`applyLabelStyle`, ecc.) per renderizzare il contenuto della riga.

`click_cb` riceve `(const void* item, void* list_ptr, void* user_data)` e viene invocato da
`ListMenuComponent` quando una riga viene toccata o confermata con la pressione dell'encoder.

### Interfaccia pubblica

| Metodo | Descrizione |
|---|---|
| `getListMenu() const` | Restituisce il `ListMenuComponent` di cui è proprietario. |
| Override di `prepareForDestruction()` | Chiama `list_menu_->prepareForDestruction()` e poi la classe base. |

Le schermate concrete accedono a `getListMenu()` per:
- Navigare programmaticamente: `move_to_index`, `move_up`, `move_down`.
- Aggiornare i contenuti dopo un aggiornamento asincrono dei dati: `updateItemList`,
  `refresh_visible_items`.
- Annotare le righe: `tagListNodeStatusColor`, `tagListNodeNonSelectable` (tramite `UIManager`).
- Configurare la zona di azione opzionale del footer: `setFooterActionZoneEnabled` (usata da
  `macros_screen` e `files_screen` per fornire un interruttore emulato via touch).
- Intercettare i movimenti dell'encoder per scopi non di navigazione:
  `setEncoderInterceptCallback` (usata da `macros_screen` per supportare la modalità di riordino
  trascinato).
- Aggiornare il testo del footer (simbolo della modalità corrente): `update_footer_text`.

### Encoder e interazione touch

`ListMenuComponent` estende `RotaryBaseComponent`. `processEncoderStep` sposta la selezione di un
elemento verso l'alto (passo antiorario) o verso il basso (passo orario). Quando la selezione
raggiunge uno dei due limiti e `needs_scrolling()` è true, la finestra visibile scorre per
mantenere l'elemento selezionato sullo schermo.

Il pulsante DOWN integrato nel footer fornisce una navigazione touch equivalente a un passo
dell'encoder verso il basso. Quando `setFooterActionZoneEnabled` viene chiamato con
`switch_cycle_count >= 2`, la zona di footer a sinistra viene collegata come emulatore di
interruttore touch tramite `VirtualButtonsComponent::attachSwitchEmulation`, producendo gli stessi
eventi `LV_EVENT_SWITCH_RELEASED` di un interruttore fisico senza alcuna modifica all'handler di
eventi della schermata che lo utilizza.

Una callback di intercettazione dell'encoder opzionale (`setEncoderInterceptCallback`) consente a
una schermata di consumare gli eventi dell'encoder prima della navigazione predefinita — per esempio
per spostare gli elementi verso l'alto o verso il basso in una modalità di riordino — e di restituire
`true` per sopprimere lo scorrimento normale.

---

## Flussi di dati

### Flusso di creazione della schermata

```mermaid
flowchart TD
    A["Chiamata create() della schermata concreta\nes. baudrate_screen::create"] --> B{Quale layout?}
    B -->|elenco| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|circolare| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|personalizzato| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["Costruttore GenericScreen\ncrea screen_ + container_\ncrea VirtualButtonsComponent\nle registra in UIManager"]
    D --> F
    E --> F

    C --> G["Costruttore ListMenuComponent\ncrea barra del titolo · elenco dei nodi virtuali · piè di pagina"]
    D --> H["Costruttore CircularMenuComponent\ncrea archi · icone · etichetta centrale · sezioni"]

    F --> I{"isValid()?"}
    G --> I
    H --> I
    I -->|false| J["esp3d_log_e - interrompe"]
    I -->|true| K["Applica stili · registra le sottoscrizioni dei valori\nCarica i dati iniziali"]
    F --> L["lv_screen_load (nessuna animazione)\npoi lv_obj_del (vecchia schermata) - sincrono"]
```

### Instradamento degli input

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN[Pulsanti GPIO]
        HW_ENC[Encoder rotativo]
        HW_SW[Interruttore / Potenziometro]
    end
    subgraph LVGL Touch
        TOUCH[Eventi del pannello touch]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["Callback schermata\nad es. onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["Aggiornamento evidenziazione arco\n+ etichetta centrale"]
    LMC_NAV --> RENDER["Aggiornamento delle righe\nnodo visibili"]
```

### Distruzione sicura in due fasi

```mermaid
sequenceDiagram
    participant CB as Callback di evento
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as componente CircularMenu / ListMenu
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: (eventi encoder + touch ora bloccati)
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: (eventi dei pulsanti ora bloccati)
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: costruttore: lv_screen_load(new) (nessuna animazione),<br/>poi lv_obj_del(old screen) in modo sincrono
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → delete instance
```

> **Regola critica:** non chiamare mai `lv_obj_del()` su una schermata dall'interno di una callback di evento LVGL.
> Rimanda sempre l'operazione tramite un timer. Vedi [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Dettagli sulla distruzione di CircularMenuScreen

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen (base)
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() override
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: fatto
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: fatto

    Note over CMS: ~CircularMenuScreen() distruttore
    CMS->>CMC: delete circular_menu_
    CMC->>CMC: distrugge archi, icone e zone di clic
    CMS->>GS: ~GenericScreen()
    GS->>VBC: delete virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## Pattern comuni

### Distruzione della schermata in due fasi

Tutte le schermate seguono questo pattern; non eliminare mai una schermata in modo sincrono da una callback:

```
[user action callback]
  → lv_timer_create(cleanup_timer_cb, 0 ms)   // leave the callback context

[cleanup_timer_cb]
  → prepareForDestruction()          // blocks all further events
  → lv_timer_create(transition_timer_cb, 50 ms)

[transition_timer_cb]
  → createScreen(target)
      → new GenericScreen: lv_screen_load(new)   // no animation
                           lv_obj_del(old)        // synchronous → old onScreenDestroy()
```

### `is_prepared_for_destruction_`

Sia `GenericScreen` che ciascun componente (`VirtualButtonsComponent`, `CircularMenuComponent`,
`ListMenuComponent`) mantengono la propria flag `is_prepared_for_destruction_`. I controlli di
protezione all'inizio di ogni gestore di eventi (`isPreparedForDestruction()`) impediscono
use-after-free da eventi già accodati nella pipeline di eventi LVGL quando la distruzione è iniziata.

### `transition_in_progress_` (statica)

Dichiarata `protected` in `GenericScreen` e condivisa da tutte le schermate concrete. Qualsiasi codice
che dovrebbe avviare una nuova transizione di schermata verifica prima questa flag e esce se è
impostata. Questo impedisce transizioni rientranti mentre il costruttore di `GenericScreen` carica la
nuova schermata ed elimina quella precedente.

### Registrazione con UIManager

Il costruttore chiama `UIManager::registerScreen(host_screen, screen_)` e i componenti chiamano
`UIManager::registerComponent(host_screen, component_type, this)`. `UIManager` le memorizza in due
tabelle `unordered_map` con chiave `ESP3DScreenType` e `ComponentType`. I gestori di eventi statici
che devono raggiungere il componente attivo usano `UIManager::getComponent(...)` invece di catturare
puntatori `this` grezzi, che non sono sicuri una volta che una transizione è iniziata.

---

## Dipendenze

```mermaid
graph LR
    SBI[screen_base_infrastructure]

    subgraph ui_components
        VBC[VirtualButtonsComponent]
        CMC[CircularMenuComponent]
        LMC[ListMenuComponent]
        RBC[RotaryBaseComponent]
    end

    subgraph ui_core
        UIM["UIManager\nThemeStyles · ThemeColors · ThemeTimes"]
        EST[ESP3DScreenType enum]
        RES[esp3d_resources]
    end

    subgraph platform
        LVGL["LVGL\nlv_obj_t · lv_event_t · lv_timer_t"]
        LOG["esp3d_log\nesp3d_log_e · esp3d_log"]
    end

    SBI --> VBC
    SBI --> CMC
    SBI --> LMC
    SBI --> UIM
    SBI --> EST
    SBI --> LVGL
    SBI --> LOG
    CMC --> RBC
    LMC --> RBC
```

| Dipendenza | Ruolo |
|---|---|
| `VirtualButtonsComponent` | Strip di pulsanti fisici ed emulati renderizzata in fondo allo schermo; gestita da `GenericScreen`. Vedi [ui_components.md](ui_components.md). |
| `CircularMenuComponent` | Selettore radiale delle sezioni con navigazione tramite encoder e trascinamento touch; gestito da `CircularMenuScreen`. Vedi [ui_components.md](ui_components.md). |
| `ListMenuComponent` | Elenco scorrevole con titolo, piè di pagina e navigazione tramite encoder; gestito da `ListMenuScreen`. Vedi [ui_components.md](ui_components.md). |
| `RotaryBaseComponent` | Accumulatore e dispatcher dei passi dell'encoder thread-safe; base di entrambi i componenti di menu. Vedi [ui_components.md](ui_components.md). |
| `UIManager` | Registro globale delle schermate e dei componenti attivi; origine delle callback di orientamento/tema/lingua. Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md). |
| `ThemeStyles` | Pool condiviso di `lv_style_t` inizializzato una volta per tema, referenziato da tutti gli helper di applicazione dello stile. Vedi [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md). |
| `ESP3DScreenType` | Enum che identifica ciascuna schermata; chiave nei registri di `UIManager`. |
| LVGL | Tutta la creazione degli oggetti, la definizione dello stile, le animazioni e la consegna degli eventi. |
| `esp3d_log` | Logging strutturato di debug ed errori; le macro vengono escluse in fase di compilazione nelle build di produzione. Vedi [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md). |

## Utilizzato da

I seguenti gruppi di moduli costruiscono le loro schermate concrete su questa infrastruttura:

- **`modal_dialog_screens`** — `input_screen`, `message_box_screen` (usano `GenericScreen`
  direttamente tramite un layout di tastiera/modale personalizzato, vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).
- **`network_scan_screens`** — `wifi_scan_screen`, `scan_bt_screen`, `server_scan_screen`
  (usano `ListMenuScreen`).
- **`settings_selection_screens`** — `baudrate_screen`, `polling_screen`,
  `screen_timeout_screen`, `output_selection_screen`, `languages_screen` (usano `ListMenuScreen`).
- **`connection_status_screen`** — usa `GenericScreen` direttamente per il suo layout basato solo sullo stato.
- **`system_lifecycle_screens`** — `splash_screen`, `update_screen` (usano `GenericScreen`).
- **`cnc_shared`** — `main_screen`, `settings_screen` usano `CircularMenuScreen`; `jog_screen`,
  `status_screen`, `macros_screen`, `settings_list_screen` usano `ListMenuScreen`; vedi
  [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) per il livello di integrazione CNC.
- **`fluidnc_module`**, **`grbl_module`**, **`grblhal_module`** — schermate specifiche del firmware
  (`files_screen`, `probe_screen`, `change_tool_screen`) basate su `ListMenuScreen` e
  `GenericScreen`.

---

## Vincoli dei thread di LVGL

> ⚠️ **LVGL viene eseguito esclusivamente sul Core 1** (il `tft_ui_task`). Tutte le operazioni su
> `lv_obj_t*`, inclusa la costruzione, l'aggiornamento e l'eliminazione delle schermate, devono
> avvenire su quel task.

| Regola | Motivazione |
|---|---|
| Non chiamare mai `lv_obj_del()` dentro una callback di evento | LVGL sta ancora attraversando l'albero degli oggetti; l'eliminazione causa una corruzione |
| Differire sempre la distruzione a un `lv_timer` | Garantisce l'esecuzione dopo il completamento del ciclo di dispatch LVGL corrente |
| Chiamare `prepareForDestruction()` prima che qualsiasi timer venga attivato | Impedisce alle callback in corso di accedere a una schermata parzialmente distrutta |
| Non costruire oggetti schermata dal Core 0 | I dati provenienti dai task del Core 0 devono passare attraverso le sottoscrizioni `ESP3DValues` inviate al task LVGL |

Vedi [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) per il modello completo dei thread e
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) per il pattern di transizione
canonico basato su timer.

---

## Considerazioni sulla memoria

Questo modulo è destinato a un ESP32 con RAM fortemente limitata (fino a circa 10 KB di heap libero
in modalità Bluetooth):

- **`GenericScreen`** alloca un `VirtualButtonsComponent`. Le configurazioni dei pulsanti
  (`virtual_button_conf_t[BUTTONS_NB]`) sono array di dimensione fissa e ridotta: nessuna crescita dinamica.
- **`CircularMenuScreen`** alloca un `CircularMenuComponent`, che internamente alloca gli array
  `click_zones[]` e `icons[]` dimensionati in base al numero di sezioni. Usa il numero minimo di
  sezioni necessario.
- **`ListMenuScreen`** alloca un `ListMenuComponent`, che usa una **lista concatenata con
  scrolling virtuale**: solo le righe visibili (`visible_lines_`) vengono istanziate come oggetti LVGL,
  indipendentemente da `item_count`. Questo è fondamentale per gli elenchi con molte voci (browser dei
  file, elenco delle lingue, ecc.).
- Tutti i costruttori impostano `is_valid_ = false` come valore predefinito e lo impostano a `true`
  solo in caso di successo completo. **Controlla sempre `isValid()` dopo la costruzione** prima di
  accedere a qualsiasi membro.

Per le indicazioni sulla frammentazione dell'heap, vedi [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Documentazione correlata

| Documento | Relazione |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Sistema di schermate complessivo: UIManager, tipi di schermata, ciclo di vita completo |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Pattern canonici di transizione sicura basati su timer; dettagli sulla sequenza di pulizia |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `CircularMenuComponent`, `ListMenuComponent`, `RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | Architettura di `ThemeStyles`, funzioni `apply*`, inventario degli stili per schermata |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Integrazione di encoder fisico, pulsanti, potenziometro e interruttore |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Procedura per la frammentazione dell'heap; regole di allocazione per build con risorse limitate |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Token di colore (costanti `ESP3D_*`) referenziati da `ThemeStyles` |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | Integrazione CNC che guida gli aggiornamenti del contenuto delle schermate |
