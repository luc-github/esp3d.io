---
title: "Modulo UI Components"
---

# Modulo UI Components

## Introduzione

Il modulo `ui_components` (`main/display/components/`) fornisce i blocchi riutilizzabili e autonomi di widget LVGL che alimentano ogni schermata del firmware Pibot CNC Pendant. Invece di duplicare la logica di navigazione e di input schermata per schermata, questo modulo centralizza sei tipi di componente distinti dietro un ciclo di vita coerente e un contratto per la gestione dell'encoder.  
**Consumatori principali:** [`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), schermate `cnc_shared` (jog, stato, macro, impostazioni) e schermate specifiche del firmware (FluidNC, grbl, grblHAL).  
**Dipendenze principali:** [`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) (`UIManager`, `ThemeStyles`, token del tema), Core Platform (FreeRTOS, LVGL) e [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) (eventi hardware di encoder/pulsante).

> ⚠️ **Vincolo sui thread LVGL:** tutti i metodi dei componenti devono essere chiamati dal Core 1 (il task LVGL). L'unica eccezione è `RotaryBaseComponent::handleEncoderEvent()`, che usa un mutex FreeRTOS per accumulare in modo sicuro i passi dell'encoder dall'ISR prima di inviarli al task LVGL.

---

## Panoramica dell'architettura

```mermaid
graph TD
    subgraph ui_components["ui_components (main/display/components/)"]
        RBC["RotaryBaseComponent\n(base astratta)"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n(namespace)"]

        RBC -->|eredita| CMC
        RBC -->|eredità| LMC
        RBC -->|eredità| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n(ui_manager globale)"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["Sistema di input (BSP)"]
        ENC["Encoder hardware\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["Pulsanti hardware\nLV_EVENT_KEY"]
        SWT["Interruttore hardware\nLV_EVENT_SWITCH_*"]
        POT["Potenziometro\nvalore ADC"]
    end

    subgraph screens["Livello schermo"]
        CS["Schermate comuni"]
        CNC["Schermate specifiche per CNC"]
    end

    CMC --> UM
    LMC --> UM
    PC  --> UM
    VBC --> UM
    CKC --> TS

    ENC --> RBC
    BTN --> VBC
    SWT --> VBC
    POT --> VBC

    CS  --> CMC
    CS  --> LMC
    CS  --> PC
    CS  --> VBC
    CS  --> CKC
    CNC --> CMC
    CNC --> LMC
    CNC --> PC
    CNC --> VBC
```

---

## Gerarchia dei componenti

```mermaid
classDiagram
    class RotaryBaseComponent {
        <<abstract>>
        -lv_obj_t* parent_
        -ESP3DScreenType screen_id_
        -SemaphoreHandle_t mutex_
        -int32_t accumulated_steps_
        -int64_t last_event_time_
        -int64_t debounce_threshold_
        +handleEncoderEvent(lv_event_t*) void
        +setDebounceThreshold(int64_t) void
        +setAccumulationLimits(int32_t, int32_t) void
        #processEncoderStep(int32_t, int32_t, int32_t)* void
        #onEncoderProcessingStart(int32_t, int32_t) void
        #onEncoderProcessingEnd(int32_t, int32_t) void
    }

    class CircularMenuComponent {
        -CircularMenuData data_
        -int32_t orientation_
        -uint8_t encoder_enabled_index_
        -MenuMemory[] menu_memories_$
        +CircularMenuComponent(lv_obj_t*, ESP3DScreenType, circular_menu_conf_t&, int32_t)
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +simulate_click(int32_t) void
        +releaseSection(int32_t) void
        +get_current_section() int32_t
        +enableEncoderFor(uint8_t) void
        +update_section_icon(int32_t, lv_image_dsc_t*) void
        +updateSectionTranslatableText(int32_t, ESP3DLabel) void
        +updateTranslations() void
        +countEnabledSections() uint32_t
        +getVisualIndex(int32_t) int32_t
        +showMenu() void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class ListMenuComponent {
        -lv_obj_t* list_container_
        -lv_obj_t* main_container_
        -const void* item_list_
        -uint32_t item_count_
        -int32_t selected_index_
        -list_node_t* head_
        -list_node_t* tail_
        -uint32_t visible_lines_
        +move_to_index(int32_t) void
        +move_up() void
        +move_down() void
        +get_selected_index() int32_t
        +updateItemList(const void*, uint32_t, uint32_t) bool
        +refresh_visible_items() void
        +refresh_single_item(int32_t) void
        +forceFooterDisplay(bool) void
        +setFooterActionZoneEnabled(bool, uint32_t) void
        +setEncoderInterceptCallback(cb, void*) void
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class PanelComponent {
        -PanelItem[] items_
        -int32_t focused_item_id_
        -uint8_t encoder_mode_
        -panel_callback_t global_callback_
        +addItem(lv_obj_t*, vector~string~, bool) int32_t
        +removeItem(int32_t) bool
        +disableItem(int32_t, bool) bool
        +setFocusedItem(int32_t) bool
        +getFocusedItem() int32_t
        +getCurrentValue(int32_t) string
        +updateItemText(int32_t, string) bool
        +enableEncoderFor(uint8_t) void
        +activateItem(int32_t) bool
        +prepareForDestruction() void
        #processEncoderStep(int32_t, int32_t, int32_t) void
    }

    class VirtualButtonsComponent {
        -lv_obj_t* buttons_[BUTTONS_NB]
        -lv_obj_t* icons_[BUTTONS_NB]
        -virtual_button_conf_t configs_[BUTTONS_NB]
        -int32_t orientation_
        +update_button(int32_t, lv_image_dsc_t*, bool) void
        +show_button(int32_t, bool) void
        +simulate_click(int32_t) void
        +updateOrientation(int32_t) void
        +updateThemeColor() void
        +attachSwitchEmulation(lv_obj_t*, uint32_t, bool)$ void
        +emitEncoderStep(int32_t)$ void
        +resetEncoderSteps()$ bool
        +getSwitchPosition()$ uint32_t
        +getPotValue()$ uint32_t
        +prepareForDestruction() void
    }

    class customKeyboard {
        <<namespace>>
        +create(KeyboardConfig&) lv_obj_t*
        +set_type(lv_obj_t*, KeyboardType) void
        +set_textarea(lv_obj_t*, lv_obj_t*) void
        +get_type(lv_obj_t*) KeyboardType
        +destroy(lv_obj_t*) void
        +finalize_numeric_input(lv_obj_t*, bool) void
    }

    RotaryBaseComponent <|-- CircularMenuComponent
    RotaryBaseComponent <|-- ListMenuComponent
    RotaryBaseComponent <|-- PanelComponent
```

---

## Componenti

### 1. RotaryBaseComponent

**File:** `main/display/components/rotary_base_component.h`

La base astratta su cui si fondano tutti i componenti basati su encoder. Gestisce in modo sicuro il confine tra ISR e task LVGL usando un mutex FreeRTOS, accumula gli tick rapidi dell'encoder con un debouncing configurabile e li distribuisce in un batch controllato tramite il metodo puramente virtuale `processEncoderStep()`.

**Responsabilità principali:**
- Accumulo dei passi thread-safe dagli eventi ISR dell'encoder (`handleEncoderEvent`)
- Filtraggio del debouncing (soglia configurabile, valore predefinito tarato per l'hardware della pulsantiera)
- Distribuzione in batch: chiama `onEncoderProcessingStart` → `processEncoderStep` per passo → `onEncoderProcessingEnd`
- Memorizza `screen_id_` così le classi derivate possono salvare lo stato per schermata

**Contratto di progettazione per le classi derivate:**

| Metodo | Obbligatorio | Scopo |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **Sì** | Gestisce un tick dell'encoder |
| `onEncoderProcessingStart(direction, total_steps)` | No | Preparazione dell'interfaccia prima del batch (ad es. disattivare le animazioni) |
| `onEncoderProcessingEnd(direction, total_steps)` | No | Finalizzazione dopo il batch (ad es. salvare lo stato) |

**Flusso di distribuzione degli eventi dell'encoder:**

```mermaid
sequenceDiagram
    participant ISR as ISR dell'encoder (Core 0)
    participant RBC as RotaryBaseComponent
    participant Derived as Componente derivato
    participant LVGL as LVGL (Core 1)

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: Acquisire il mutex
    RBC->>RBC: Accumulare i passi (con debounce)
    RBC->>RBC: Rilasciare il mutex
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop Per ogni passo accumulato
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: Aggiornare gli oggetti dell'interfaccia
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

### 2. CircularMenuComponent

**File:** `main/display/components/circular_menu_component.h`

Un menu radiale basato su sezioni, disegnato su una tela circolare. Le sezioni sono distribuite uniformemente attorno all'anello; un arco evidenziato e l'etichetta centrale indicano la selezione corrente. Supporta sia la navigazione con encoder hardware sia — quando `ESP3D_HARDWARE_ENCODER_FEATURE` non è impostato — una maniglia angolare trascinabile per le schede solo touch.

**Macro di configurazione:**

| Macro | Descrizione |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | Sezione che usa la traduzione `ESP3DLabel` |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | Sezione che usa un'etichetta di stringa grezza |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | Sezione traducibile con colore e modalità di colore personalizzati |
| `RAW_TEXT_CUSTOM_SECTION(...)` | Sezione di testo grezzo con colore e modalità di colore personalizzati |

**Tipi di tasti:**

```c
// Single section descriptor
typedef struct {
    UIItemType       type;                // Image | Hidden
    const void      *img_path;            // lv_image_dsc_t pointer
    TextType         text_type;           // Translatable | Raw
    ESP3DLabel       translatable_label;
    std::string      raw_text;
    void (*on_press)(int32_t section_id);
    void (*on_release)(int32_t section_id, uint32_t duration_ms);
    bool             isLockable;
    uint32_t         color;               // RGB
    MenuColorType    color_mode;          // Theme | CustomDarker
    bool             enabled;             // v2.1: runtime enable/disable
} circular_menu_section_conf_t;
```

**Abilitazione/disabilitazione della sezione (v2.1):** il campo `enabled` nasconde una sezione dal layout visivo senza rimuoverla dall'array di configurazione. Usa `countEnabledSections()` per ottenere il conteggio visivo e `getVisualIndex(section_id)` per mappare un indice di configurazione sulla sua posizione nel layout visivo.

**Memoria della sezione:** l'ultima sezione attiva per ciascun `ESP3DScreenType` viene salvata nel vettore statico `menu_memories_`, quindi tornando a una schermata la selezione precedente viene ripristinata automaticamente.

**Modalità colore:**

| `MenuColorType` | Stato normale | Stato premuto |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR` (token del tema) | Tonalità più chiara del tema |
| `CustomDarker` | campo `color` | Tonalità più scura del campo `color` |

**Ciclo di vita della sezione:**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: callback on_press
    Pressed --> Released: callback on_release
    Released --> Idle
    Idle --> NextSection: Passo encoder / trascinamento
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\noppure enabled=false
    Disabled --> Idle: update_section_type(Image)\noppure enabled=true
```

**Modalità indice dell'encoder:**

| `encoder_enabled_index_` | Comportamento |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | L'encoder ruota la selezione tra le sezioni |
| Altro indice | L'encoder invia eventi di modifica del valore tramite la callback `on_encoder_event` |

**Disco centrale = OK (a14):** il disco centrale (`data_.center_disk`) è cliccabile. Una pressione preme e rilascia la sezione attualmente selezionata, esattamente come il pulsante OK (`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`). Il rilascio va sempre alla sezione che è stata premuta, anche se la selezione è cambiata nel frattempo. Una pressione viene ignorata, e lo stato premuto del disco rimosso, quando nessuna sezione è selezionata o l'azione non è consentita. Solo il disco è cliccabile, non l'anello centrale, quindi la fascia della maniglia di trascinamento solo touch resta libera.

**Feedback di pressione (a14):** mentre una sezione è premuta (touch sulla sua icona, sul disco centrale o sul pulsante OK), `setPressedFeedback()` scurisce il settore di selezione (`inner_arc`) e il disco centrale del 30 % verso il nero (`CIRCULAR_MENU_PRESSED_DARKEN`). Il colore più scuro viene calcolato al momento della pressione dal riempimento corrente e impostato come stile locale `LV_STATE_PRESSED`, così funziona con ogni tema e con i colori per sezione. I filtri colore di LVGL non possono essere usati: `LV_USE_COLOR_FILTER` è 0 nel `lv_conf.h` di ogni scheda (vedi [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)).

**Geometria della selezione (a14):** il riempimento della sezione selezionata lascia lo stesso spazio su entrambi i lati (bordo esterno, anello centrale), uguale allo spazio tra anello e disco centrale, quindi i tre spazi sono identici per costruzione (questo sostituisce la regolazione di `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` per ogni risoluzione). Un secondo arco luminoso (`data_.inner_glow`) viene disegnato sopra l'anello centrale e replica l'alone esterno (angoli, opacità, colore) tramite `syncInnerGlow()`, così la sezione selezionata è incorniciata su entrambi i bordi.

**Maniglia di trascinamento solo touch (senza encoder hardware):** quando `ESP3D_HARDWARE_ENCODER_FEATURE` non è definito, vicino al centro dell'anello viene disegnata una maniglia di trascinamento. In modalità di selezione la maniglia segue l'angolo assoluto del dito e seleziona direttamente la sezione il cui spicchio d'arco contiene quell'angolo (`getSectionAtAngle()`). Nella sottomodifica di modifica del valore ricorre invece a passi relativi basati sulla differenza, tramite `processEncoderStep()`.

---

### 3. ListMenuComponent

**File:** `main/display/components/list_menu_component.h`

Un elenco scorrevole in verticale basato su un renderer virtuale con lista concatenata minimale. Solo le righe visibili vengono materializzate come oggetti LVGL (`list_node_t`); lo scorrimento riutilizza i nodi tramite `add_node` / `remove_head` / `remove_tail` per mantenere un uso efficiente della memoria nell'heap limitato dell'ESP32.

**Finestra di rendering virtuale:**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["Nodo 0\ncontenitore\nitem_idx = top_index_"]
    N0 --> N1["Nodo 1\ncontenitore\nitem_idx"]
    N1 --> Ndots["… nodi visible_lines_ …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**Zone del layout:**

```
┌──────────────────────────────────┐
│  ▲   Title Text                  │  ← title_container_  (optional UP button)
├──────────────────────────────────┤
│  Item 0   (selected highlight)   │
│  Item 1                          │  ← list_container_   (visible_lines_ nodes)
│  Item N                          │
├──────────────────────────────────┤
│  [action zone]        ▼          │  ← footer_container_ (optional)
└──────────────────────────────────┘
```

**Callback di display e di click:**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**Intercettazione dell'encoder:** un `encoder_intercept_cb_t` facoltativo può catturare i passi dell'encoder prima che venga eseguita la logica predefinita di spostamento verso l'alto/verso il basso, consentendo la modalità di riordino (usata nella schermata delle macro).

**Modalità del footer:**

| API | Effetto |
|---|---|
| `forceFooterDisplay(true)` | Mostra il footer anche quando la lista rientra in una sola pagina |
| `update_footer_text(text)` | Imposta un simbolo / un'etichetta di azione nel footer |
| `setFooterActionZoneEnabled(true, n)` | Divide il footer: zona di azione toccabile a sinistra + freccia DOWN a destra; collega l'emulazione dello switch quando n ≥ 2 |

---

### 4. PanelComponent

**File:** `main/display/components/panel_component.h`

Un pannello di oggetti LVGL arbitrari (`PanelItem`) tra cui l'encoder può navigare e che può modificare. A differenza della lista, gli elementi sono disposti manualmente dalla schermata genitore; il componente gestisce solo il focus, la selezione ciclica dei valori e le due modalità dell'encoder.

**Modalità dell'encoder:**

| Costante | Valore | Comportamento dell'encoder |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | Sposta il focus tra gli elementi |
| `PANEL_EDITING_MODE` | 1 | Scorre ciclicamente la lista di valori dell'elemento con il focus |

**Callback unificata:**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**Macchina a stati dell'elemento:**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\nor setFocusedItem()
    note right of Focused: callback ON_FOCUS eseguita
    Focused --> Active: enableEncoderFor(EDITING_MODE)\nor activateItem()
    note right of Active: callback ON_ACTIVE eseguita
    Active --> Active: processEncoderStep() scorre il valore
    note right of Active: callback ON_CHANGE a ogni step
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: callback ON_STANDBY eseguita
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**Modifiche di a14:**

- `setFocusedItem(item_id, silent = false)`: `silent = true` salta il bip di cambio di focus. Le schermate lo usano quando ripristinano il focus alla creazione, dopo che `addItem()` ha messo automaticamente a fuoco il primo elemento (schermata jog, schermate di probe).
- L'ultimo focus e la modalità renderizzati (`last_rendered_focus_id_`, `last_rendered_mode_`) sono membri per istanza. In precedenza erano valori `static` a livello di funzione, condivisi da tutti i pannelli; poiché gli id degli elementi ripartono da 0 in ogni pannello, il primo render del focus di un nuovo pannello poteva essere saltato.
- Riabilitare un elemento riapplica il suo stile corrente (predefinito, focused o active). La disabilitazione forzava l'etichetta sul colore di disabilitazione e nulla la ripristinava finché il focus non cambiava.
- Se il focus viene perso (ad esempio se tutti gli elementi sono stati disabilitati contemporaneamente), la navigazione torna al primo elemento abilitato, così l'encoder si ripristina invece di bloccarsi.

---

### 5. VirtualButtonsComponent

**File:** `main/display/components/virtual_buttons_component.h`

Renderizza `BUTTONS_NB` pulsanti a schermo (definiti per scheda in `board_config.h`) che replicano i loro omologhi hardware. Funge anche da gateway per l'emulazione solo touch di funzionalità hardware assenti sulle schede di fascia più bassa.

**Macro di configurazione:**

| Macro | Posizione | ID pulsante HW |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | Sinistra (`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`) | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | Centro (`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`) | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | Destra (`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`) | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | Sinistra | 0 — icona OK già cablata |
| `BUTTON_x_EMPTY()` | Qualsiasi | -1 (nessuna mappatura HW) |

**Modalità di colore:**

| `ButtonColorType` | Descrizione |
|---|---|
| `Theme` | Usa il token del tema `ESP3D_MENU_ICON_COLOR` |
| `CustomDarker` | RGB personalizzato; premuto = tonalità più scura |
| `CustomFilled` | RGB personalizzato con sfondo pieno |

**Helper statici per l'emulazione solo touch:**

| Metodo | Scopo |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | Fa in modo che qualsiasi oggetto LVGL passi al valore successivo dell'interruttore virtuale al tap. Nessuna operazione quando `ESP3D_HARDWARE_SWITCH_FEATURE` è impostato. |
| `emitEncoderStep(steps)` | Inietta un evento sintetico di passo dell'encoder — usato dalle schermate di modifica valore su hardware solo touch |
| `resetEncoderSteps()` | Azzera il contatore di passi accumulato |
| `getSwitchPosition()` | Restituisce la posizione corrente dell'interruttore (HW o emulata) |
| `getPotValue()` | Restituisce il valore ADC corrente del potenziometro (HW o emulato) |

**Flusso degli eventi dei pulsanti hardware:**

```mermaid
sequenceDiagram
    participant HW as Pulsante hardware (BSP)
    participant VBC as VirtualButtonsComponent
    participant Screen as Schermata genitore

    HW->>VBC: LV_EVENT_KEY (hardware_button_safe_handler)
    VBC->>VBC: Controllare is_prepared_for_destruction_
    VBC->>VBC: Controllare isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: All'evento di rilascio ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard (spazio dei nomi)

**File:** `main/display/components/custom_keyboard_component.h/.cpp`

Uno spazio dei nomi factory senza stato che crea tastiere LVGL `lv_buttonmatrix` collegate a un `lv_textarea` di destinazione. I dati della tastiera (tipo, callback, riferimento alla textarea) sono memorizzati nel `user_data` della buttonmatrix come struct interna `KeyboardData`.

**`KeyboardConfig` — parametri di creazione:**

```cpp
struct KeyboardConfig {
    lv_obj_t*    parent;               // Parent container for keyboard
    lv_obj_t*    textarea;             // Target textarea to write to
    KeyboardType initial_type;         // Initial keyboard layout
    on_ok_cb_t   on_ok;               // Reserved (OK handled by physical button)
    on_cancel_cb_t on_cancel;         // Reserved (Cancel handled by physical button)
    void*        user_data;
    bool         allow_leading_zeros;  // true = PIN mode (preserve "0042" as-is)
};
```

**Tipi di tastiera:**

| `KeyboardType` | Righe | Descrizione |
|---|---|---|
| `NumericIntPos` | 4 | 0–9, backspace, frecce del cursore |
| `NumericFloatNeg` | 4 | 0–9, `.`, `-`, backspace, frecce del cursore |
| `NumericListFloat` | 4 | 0–9, `.`, `;` separatore di lista, backspace, frecce del cursore |
| `NumericListInt` | 4 | 0–9, `;` separatore di lista, backspace, frecce del cursore |

**Tasto di commutazione mm/in (a14):** `enable_unit_toggle(keyboard, inch, cb, user_data)` commuta una tastiera di lista (solo `NumericListFloat` o `NumericListInt`) verso un layout con un tasto `mm` / `in` accanto al backspace. L'etichetta del tasto è l'unità verso cui commutare (l'unità in modifica è indicata nel titolo). Premendolo si scambia l'etichetta, quindi viene chiamata `cb(inch, user_data)`, che sostituisce il contenuto della textarea; il tasto non inserisce mai testo. Il tasto è un pulsante di sistema. Dopo `lv_buttonmatrix_set_ctrl_map()` i pulsanti di sistema vengono contrassegnati di nuovo, perché la chiamata azzera i flag dei singoli pulsanti. Usato da `input_screen` per gli elenchi del passo jog e dell'avanzamento per unità ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)).
| `AlphanumericABC` | 5 | A–Z maiuscole + toggle `[abc]` + `[1#]` |
| `Alphanumericabc` | 5 | a–z minuscole + toggle `[ABC]` + `[1#]` |
| `AlphanumericNum` | 5 | 0–9 + simboli + toggle di ritorno alle lettere (ricorda l'ultima modalità lettere) |

**Macchina a stati dei tipi di tastiera:**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" premuto
    abc --> ABC: "[ABC]" premuto
    ABC --> Num: "[1#]" premuto\nlast_letter_mode = ABC
    abc --> Num: "[1#]" premuto\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" premuto
    Num --> abc: "[abc]" premuto
```

**Classi visive dei pulsanti:**

| Classe | Sfondo | Colore del testo | Quando viene applicata |
|---|---|---|---|
| Carattere normale | `ESP3D_SCREEN_BACKGROUND_COLOR` (scuro) | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (chiaro) | Stato predefinito |
| Pulsante di sistema | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (chiaro) | `ESP3D_SCREEN_BACKGROUND_COLOR` (scuro) | Backspace, frecce, `ABC`, `abc`, `1#`, spazio, `;`, `mm`, `in` |
| Premuto (qualunque) | `ESP3D_ACCENT_SELECT_COLOR` | Chiaro | `LV_STATE_PRESSED` |

**Validazione dell'input numerico (`validate_numeric_input`) — regole applicate in ordine dopo ogni tasto premuto:**

1. Input vuoto → `"0"` (tranne in modalità PIN / `allow_leading_zeros`)
2. Rimuove i punti decimali duplicati (mantiene il primo)
3. `.` iniziale → aggiunge il prefisso `"0"` (ad es. `"."` → `"0."`)
4. `"-."` iniziale → cambia in `"-0."`
5. Rimuove gli zeri iniziali, a meno che non sia presente un `.` precedente o che si sia in modalità PIN (ad es. `"01"` → `"1"`, `"0.5"` resta invariato)
6. `"-"` da solo → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` — normalizza i casi limite alla pressione di OK:**

| Input | Output |
|---|---|
| `""`, `"."`, `"-."` | `"0"` |
| `"-0"`, `"-0."`, `"0."` | `"0"` |
| `"-0.000…"` (tutti zeri, negativo) | `"0"` |
| `"123."` (punto decimale finale) | `"123"` |
| Qualsiasi valore in modalità PIN (`allow_leading_zeros=true`) | Nessuna modifica |

---

## Flusso di dati: dall'evento dell'encoder all'aggiornamento dell'interfaccia

```mermaid
flowchart TD
    A["BSP encoder ISR\n(Core 0)"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["Task LVGL - Core 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|"acquisizione mutex\naccumulo passi\nrilascio mutex"| C
        C["processAccumulatedSteps()"]
        C --> D{Componente attivo\nmodalità encoder}
        D -->|"CircularMenu\nmodalità di selezione"| E["navigateToNextSection()\nevidenziazione arco + testo centrale"]
        D -->|"Panel\nmodalità di modifica"| F["editCurrentItem()\ncicla elenco valori"]
        D -->|"List\nnavigazione"| G["move_up() / move_down()\nscorrimento finestra virtuale"]
        E --> H["Invalidazione del rendering LVGL"]
        F --> H
        G --> H
    end

    H -->|"ciclo di flush successivo"| I["Driver display\n(SPI / RGB / I80)"]
```

---

## Ciclo di vita e sicurezza nella distruzione

Tutti i componenti condividono un pattern di distruzione in due fasi per prevenire l'uso-after-free all'interno delle callback degli eventi LVGL:

```mermaid
sequenceDiagram
    participant Screen as Schermata genitore
    participant Comp as Componente
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: Tutte le callback di evento ora controllano questo flag e restituiscono immediatamente
    Screen->>LVGL: cleanup_timer_cb viene attivata (timer-safe)
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: Libera memoria allocata\n(sezioni, nodi, elementi, ecc.)
```

> ⚠️ **Non distruggere mai direttamente gli oggetti componente all'interno delle callback degli eventi LVGL.** Usa sempre un `cleanup_timer_cb`: consulta [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) per il pattern di riferimento usato da tutte le schermate.

Il flag `is_valid_` protegge dall'operazione su componenti parzialmente costruiti nel caso in cui il costruttore lanci un'eccezione (ad esempio un fallimento nell'allocazione su un heap frammentato).

---

## Pattern di integrazione: più componenti su una schermata

```mermaid
graph TD
    subgraph Screen["Esempio di schermata CNC - Core 1"]
        create["create()"] --> CM["CircularMenuComponent\nanello di navigazione principale"]
        create --> VB["VirtualButtonsComponent\n3 pulsanti fisici"]
        create --> KB["customKeyboard::create()\nmostrata come overlay di input su richiesta"]

        CM  -->|"callback on_press / on_release"| SH["Gestore schermata\nsimulate_click / releaseSection"]
        VB  -->|"callback on_press / on_release"| SH2["Gestore schermata\nsmistamento delle azioni"]
        KB  -->|"LV_EVENT_CLICKED (buttonmatrix)"| TA["lv_textarea (collegato)"]

        SH  --> VAL["Aggiornamento ESP3DValues\n(sistema osservabile)"]
        SH2 --> VAL
        VAL --> SUB["Callback dei sottoscrittori\n→ aggiornamento dell'interfaccia al cambio di valore"]
    end
```

## Riferimenti incrociati

| Argomento | Documento |
|---|---|
| Panoramica di creazione, registrazione e navigazione delle schermate | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Transizioni di schermata sicure basate su timer | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| BSP hardware per encoder / pulsante / interruttore / potenziometro | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Token del tema, `ThemeStyles`, funzioni di stile `apply*` | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Token dei colori del tema (costanti `ESP3D_*`, 26 token semantici) | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Risorse di immagini e font caricate dai componenti | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`, `ESP3DXUi`, integrazione del driver del display | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
