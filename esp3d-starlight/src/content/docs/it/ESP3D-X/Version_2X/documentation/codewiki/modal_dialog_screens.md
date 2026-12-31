---
title: "Schermate di dialogo modale"
---

# Schermate di dialogo modale

## Panoramica

Il modulo `modal_dialog_screens` fornisce due implementazioni di finestre di dialogo modali a schermo
intero per l'interfaccia del firmware della pulsantiera CNC Pibot: una **schermata di input** per
l'inserimento interattivo di testo e numeri tramite tastiera e una **schermata di casella di
messaggio** per le finestre di dialogo informative, di conferma e di errore. Entrambe le schermate
seguono gli stessi pattern architetturali stabiliti da `GenericScreen` e `UIManager` e sono progettate
per coesistere in sicurezza all'interno del loop di rendering single-thread di LVGL sul Core 1.

Entrambi i componenti vengono utilizzati in tutta l'applicazione, dalle schermate specifiche per CNC
(jog, macro, impostazioni) ai flussi di sistema (password Wi-Fi, PIN BT, conferme di aggiornamento del
firmware). Non vengono mai istanziati direttamente dal codice dell'applicazione; al loro posto,
funzioni di convenience dedicate e un oggetto dati strutturato (`InputScreenData` /
`MessageBoxScreenData`) fungono da API pubblica.

---

## Architettura

```mermaid
graph TD
    subgraph modal_dialog_screens["modulo modal_dialog_screens"]
        IS["namespace inputScreen\n(input_screen.h/cpp)"]
        MB["namespace messageBoxScreen\n(message_box_screen.h/cpp)"]
    end

    GS["GenericScreen\n(generic_screen.h)"]
    UIM["UIManager\n(esp3d_ui.h)"]
    VBC["VirtualButtonsComponent\n(virtual_buttons_component.h)"]
    CKC["customKeyboard\n(custom_keyboard_component.h)"]
    LVGL["LVGL (lv_*)"]

    IS --> GS
    MB --> GS
    GS --> VBC
    GS --> LVGL
    IS --> CKC
    IS --> UIM
    MB --> UIM
    VBC --> LVGL
    CKC --> LVGL
```

Entrambi i namespace (`inputScreen`, `messageBoxScreen`) si basano su `GenericScreen`, che fornisce
l'oggetto schermata LVGL di base, il contenitore dei contenuti e la riga `VirtualButtonsComponent`
in fondo. `inputScreen` istanzia inoltre un componente `customKeyboard` all'interno del
contenitore. `UIManager` viene utilizzato per la registrazione e la deregistrazione delle schermate,
lo stile in base al tema e la gestione dell'orientamento.

---

## Relazioni tra i componenti

```mermaid
classDiagram
    class GenericScreen {
        +lv_obj_t* screen_
        +lv_obj_t* container_
        +VirtualButtonsComponent* virtual_buttons_
        +prepareForDestruction()
        +rotateContainer(angle)
        +isValid() bool
        +getScreen() lv_obj_t*
        +getContainer() lv_obj_t*
    }

    class VirtualButtonsComponent {
        +update_button(idx, img, enabled)
        +show_button(idx, show)
        +simulate_click(idx)
        +prepareForDestruction()
        +isValid() bool
    }

    class KeyboardConfig {
        +lv_obj_t* parent
        +lv_obj_t* textarea
        +KeyboardType initial_type
        +on_ok_cb_t on_ok
        +on_cancel_cb_t on_cancel
        +bool allow_leading_zeros
    }

    class InputScreenData {
        +const char* title
        +const char* default_value
        +const char* unit
        +KeyboardType keyboard_type
        +float min_value
        +float max_value
        +uint8_t decimal_places
        +uint8_t max_length
        +bool allow_leading_zeros
        +bool allow_empty
        +on_ok_callback()
        +on_cancel_callback()
        +prepare_current_screen_destruction()
        +ESP3DScreenType return_screen
    }

    class MessageBoxScreenData {
        +MessageBoxType type
        +const char* title
        +const char* content
        +ESP3DScreenType return_screen
        +on_ok_callback()
        +on_yes_callback()
        +on_no_callback()
        +on_action_callback()
        +on_middle_callback()
        +on_screen_created_callback()
        +prepare_current_screen_destruction()
        +action_button_icon
        +middle_button_icon
    }

    GenericScreen *-- VirtualButtonsComponent
    InputScreenData ..> GenericScreen : crea
    InputScreenData ..> KeyboardConfig : usa
    MessageBoxScreenData ..> GenericScreen : crea
```

---

## Schermata di input (`inputScreen`)

### Scopo

`inputScreen` presenta una finestra di dialogo di input a schermo intero con un titolo, un'area di
testo a una riga e una tastiera virtuale. Supporta l'inserimento numerico, alfanumerico e di elenchi
separati da punto e virgola, con convalida dell'intervallo e delle cifre decimali configurabile. È
l'unico meccanismo per raccogliere valori di testo o numerici dall'utente in tutte le schermate.

### Tipi di tastiera

| Enum `KeyboardType` | Descrizione | Insieme di tasti |
|---|---|---|
| `Numeric` | Input numerico standard | `0–9`, `.` (facoltativo), `-` (facoltativo), backspace |
| `Alphanumeric` | Tastiera completa con lettere + simboli | A–Z, 0–9, simboli, pagine |
| `NumericListFloat` | Elenco di float separati da punto e virgola | `0–9`, `.`, `;`, backspace |
| `NumericListInt` | Elenco di interi separati da punto e virgola | `0–9`, `;`, backspace |

Per le tastiere `Numeric`, il layout viene ulteriormente ridotto in fase di esecuzione:

- Se `decimal_places == 0` → il tasto del punto decimale viene nascosto → inserimento solo di interi.
- Se `min_value >= 0` → il tasto del meno viene nascosto → inserimento solo di valori positivi.
- Se `allow_leading_zeros == true` → modalità PIN; gli zeri iniziali vengono conservati e il gestore
  di normalizzazione `LV_EVENT_VALUE_CHANGED` viene ignorato.

### API pubblica

```cpp
namespace inputScreen {

// Full configuration-driven entry point
void create(const InputScreenData& data);

// Convenience wrappers
void show_numeric_input(ESP3DScreenType return_to,
                        const char* title,
                        const char* default_value,
                        const char* unit,
                        void (*on_ok)(const char*, void*),
                        float min_value = 0.0f,
                        float max_value = FLT_MAX,
                        uint8_t decimal_places = 0,
                        void* user_data = nullptr,
                        void (*prepare_cleanup)(void) = nullptr);

void show_text_input(ESP3DScreenType return_to,
                     const char* title,
                     const char* default_value,
                     void (*on_ok)(const char*, void*),
                     uint8_t max_length = 32,
                     void* user_data = nullptr,
                     bool allow_empty = false,
                     void (*prepare_cleanup)(void) = nullptr);

void show_pin_input(ESP3DScreenType return_to,
                    const char* title,
                    const char* default_value,
                    void (*on_ok)(const char*, void*),
                    uint8_t pin_length = 4,
                    void* user_data = nullptr,
                    bool allow_empty = false,
                    void (*prepare_cleanup)(void) = nullptr);

} // namespace inputScreen
```

**Valori predefiniti di `InputScreenData`** — `min_value = 0.0f`, `max_value = FLT_MAX`, `decimal_places = 0`,
`max_length = 32`, `allow_leading_zeros = false`, `allow_empty = false`, `unit_sections = false`.

### Sezioni di unità (a14)

Per le tastiere a elenco (`NumericListFloat`, `NumericListInt`) un valore memorizzato può contenere un elenco per unità, `"mm;…;in;…"` ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), parsing in `esp3d_unit_sections.h`):

| Campo | Ruolo |
|---|---|
| `unit_sections` | Abilita la modalità; `default_value` può contenere `mm;…;in;…`; `unit` viene quindi ignorato |
| `unit_inch` | Sezione mostrata per prima (`true` = in) |
| `unit_mm` / `unit_in` | Unità mostrata nel titolo durante la modifica di ciascuna sezione (predefinito `mm` / `in`) |

- Alla creazione `parseUnitSections()` suddivide il valore; un elenco precedente senza etichetta si applica a entrambe le unità e viene modificato nella sezione mostrata per prima.
- La tastiera riceve il tasto di commutazione mm/in (`customKeyboard::enable_unit_toggle()`, vedi [ui_components.md](ui_components.md)). `on_unit_toggle()` mantiene il testo modificato nella sua sezione, mostra l'altra e aggiorna il titolo `"<title> (<unit>)"` (`apply_title_text()`).
- Con OK, `finalize_unit_sections()` convalida ogni sezione non vuota come elenco numerico, ricompone l'elenco con `composeUnitSections()`, poi controlla che non sia vuota e `max_length`; `on_ok` riceve la stringa completa `mm;…;in;…`. Le operazioni sulle stringhe sono protette da `try` / `catch`.

### Logica di convalida

```mermaid
flowchart TD
    A([Pulsante OK rilasciato]) --> US{unit_sections?}
    US -- Sì --> USF[finalize_unit_sections\nvalida ogni sezione, ricomposizione]
    USF -- valido --> OK
    USF -- non valido --> ERR
    US -- No --> B{Tipo numerico?}
    B -- Sì --> C[finalize_numeric_input\nnormalizza i casi limite]
    B -- No --> D
    C --> D[update_input_buffer da textarea]
    D --> E{Modalità PIN?\nallow_leading_zeros}
    E -- Sì --> F{length == 0?}
    F -- allow_empty=true --> OK([Chiama la callback on_ok])
    F -- No --> G{length > max_length?}
    G -- No --> OK
    G -- Sì --> ERR([Beep di errore\nnessuna transizione])
    E -- No --> H{length == 0?}
    H -- allow_empty=true --> OK
    H -- No --> I{KeyboardType?}
    I -- NumericListFloat --> J[valida elenco con punti e virgola\nvalori float > 0]
    I -- NumericListInt --> K[valida elenco con punti e virgola\nvalori int > 0]
    I -- Numeric --> L[analisi strtof\ncontrollo dell'intervallo\ncontrollo delle cifre decimali]
    I -- Alphanumeric --> M[solo controllo della lunghezza]
    J & K & L & M --> N{custom_validator?}
    N -- Sì --> O[chiama custom_validator\ncopia scrivibile]
    O -- false --> ERR
    O -- true --> OK
    N -- No --> OK
```

### Struttura del layout

```
┌─────────────────────────────────┐
│         Title (+ unit)          │  medium font, top-center
│  ┌───────────────────────────┐  │
│  │ Textarea (default_value)  │  │  big font for numeric, medium for text/list
│  └───────────────────────────┘  │
│  ┌───────────────────────────┐  │
│  │                           │  │
│  │   Custom Keyboard         │  │  customKeyboard component
│  │   (type-dependent layout) │  │
│  │                           │  │
│  └───────────────────────────┘  │
│   [OK]         [ ]      [Back]  │  VirtualButtonsComponent
└─────────────────────────────────┘
```

---

## Schermata casella di messaggio (`messageBoxScreen`)

### Scopo

`messageBoxScreen` presenta un overlay a schermo intero con una barra del titolo di tipo specifico,
un'area di contenuto di testo e fino a tre pulsanti di azione. Sono supportati quattro tipi di
finestra di dialogo, ciascuno con una codifica dei colori e un layout dei pulsanti distinti.

### Tipi di finestra di dialogo

| `MessageBoxType` | Colore della barra del titolo | Layout dei pulsanti | Uso tipico |
|---|---|---|---|
| `Information` | `accent_active` (blu) | Centro: OK | Avvisi, messaggi di stato |
| `Confirmation` | `accent_select` (scurito) | Sinistra: Sì, Destra: No | Protezione delle azioni distruttive |
| `Error` | `accent_alert` (rosso) + contorno luminoso | Centro: OK | Condizioni di errore |
| `InformationWithAction` | `accent_active` + contorno luminoso | Sinistra: Azione, Centro: Centrale (opt), Destra: OK | Cambio utensile, operazioni sui file |

Quando `return_screen == ESP3DScreenType::none`, i pulsanti vengono completamente soppressi: questo
consente di visualizzare una casella di messaggio di avanzamento/stato che non si può chiudere.

### API pubblica

```cpp
namespace messageBoxScreen {

// Full configuration-driven entry point
void create(const MessageBoxScreenData& data);

// Convenience wrappers
void show_information(ESP3DScreenType return_to, const char* title, const char* content,
                      void (*callback)(void*) = nullptr, void* user_data = nullptr,
                      void (*prepare_cleanup)(void) = nullptr);

void show_confirmation(ESP3DScreenType return_to, const char* title, const char* content,
                       void (*on_yes)(void*), void (*on_no)(void*) = nullptr,
                       void* user_data = nullptr,
                       void (*prepare_cleanup)(void) = nullptr);

void show_error(ESP3DScreenType return_to, const char* title, const char* content,
                void (*callback)(void*) = nullptr, void* user_data = nullptr,
                void (*prepare_cleanup)(void) = nullptr);

} // namespace messageBoxScreen
```

### Struttura del layout

```
┌──────────────────────────────────┐
│  ╔═══════════ Title ════════════╗ │  accent-coloured title bar (type-dependent)
│  ╚═════════════════════════════╝ │
│                                  │
│                                  │
│          Content text            │  wrapping label, centred, medium font
│                                  │
│                                  │
│  [Action]   [Middle]    [OK]     │  VirtualButtonsComponent (layout varies by type)
└──────────────────────────────────┘
```

## Pattern di ciclo di vita condiviso

Entrambe le schermate implementano un ciclo di vita identico basato sui timer, per garantire una gestione sicura degli oggetti LVGL. Il vincolo a thread singolo di LVGL implica che nessun oggetto LVGL possa essere distrutto dall'interno di una callback di evento; tutte le transizioni devono essere rimandate tramite timer.

Sia `inputScreen::create()` sia `messageBoxScreen::create()` chiamano `ui_manager.beginScreenTransition()` (a14): la schermata chiamante viene sostituita attraverso timer differiti e il segnale globale indica al codice esterno al flusso delle schermate (il critical alert) di attendere. Il message box si registra con `registerScreen(message_box, screen, prepareForDestruction)`. Il critical alert a sua volta apre un message box sopra qualsiasi schermata, usando il distruttore che la schermata attiva ha registrato ([firmware_status.md](firmware_status.md#critical-alert-criticalalert)).

### Catena di timer di creazione (con pulizia della schermata chiamante)

Quando un dialogo modale viene aperto da una schermata esistente che deve prima distruggersi, viene eseguita una catena di timer a due stadi:

```mermaid
sequenceDiagram
    participant Caller as Schermata chiamante
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as coda timer LVGL

    Caller->>IS: create(data) con prepare_current_screen_destruction impostato
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: esce prima dal contesto della callback LVGL
    LVGL->>IS: caller_cleanup_timer_cb viene eseguita
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: creation_timer_cb viene eseguita
    IS->>IS: create_now() - crea gli oggetti LVGL e li registra con UIManager
```

Quando non è necessaria alcuna pulizia del chiamante, `create_now()` viene chiamato direttamente senza alcun timer.

Le stringhe condivise (`shared_title`, `shared_placeholder`, `shared_unit`) vengono popolate prima che i timer vengano attivati, in modo che i puntatori `const char*` passati dai contesti del chiamante allocati sullo stack restino validi durante il ritardo.

### Catena dei timer di chiusura

Quando l'utente preme OK, Yes, No, Action o Cancel, viene eseguita la seguente sequenza:

```mermaid
sequenceDiagram
    participant BTN as Callback di rilascio del pulsante
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as Coda timer LVGL
    participant NS as Schermata successiva

    BTN->>IS: on_ok_release / on_yes_release / on_action_release / ecc.
    IS->>IS: chiama la callback dell'utente (on_ok_callback, on_yes_callback…)
    IS->>LVGL: cleanup_timer_cb (0ms) - guardia: is_prepared_for_destruction_
    LVGL->>IS: cleanup_timer_cb viene eseguita
    IS->>IS: prepareForDestruction() - distrugge la tastiera, pulisce i buffer
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: transition_timer_cb viene eseguita
    IS->>NS: createScreen(return_screen)
    Note over NS: carica la nuova schermata, LVGL elimina la precedente
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen, elimina l'istanza di GenericScreen
```

**I flag di guardia** impediscono la doppia esecuzione: `is_prepared_for_destruction_` blocca qualsiasi seconda pressione del pulsante, mentre `cleanup_executed_` impedisce che `prepareForDestruction()` venga eseguito due volte tramite la macro `ESP3D_PREPARE_DESTRUCTION_GUARD`.

### Variabili di stato (per namespace, statiche)

| Variabile | Scopo |
|---|---|
| `transition_timer` | Timer per il passaggio ritardato alla schermata successiva |
| `cleanup_timer` | Attiva `prepareForDestruction` prima della transizione |
| `caller_cleanup_timer` | Distruzione ritardata della schermata del chiamante (0 ms) |
| `creation_timer` | `create_now()` ritardata dopo la pulizia del chiamante |
| `is_prepared_for_destruction_` | Protegge da pulizie doppie / pressioni tardive dei pulsanti |
| `cleanup_executed_` | Garantisce l'idempotenza di `prepareForDestruction` |
| `next_screen_target` | Conserva il tipo di schermata di destinazione durante il ritardo del timer |
| `shared_title`, `shared_placeholder`, `shared_unit` | Mantengono vivi i dati delle stringhe tra i gap dei timer |

---

## Flusso dei dati

```mermaid
flowchart LR
    subgraph Caller["Schermata chiamante (ad es. settings_list_screen)"]
        C1["Crea InputScreenData /\nMessageBoxScreenData"]
        C2["Imposta prepare_current_screen_destruction"]
    end

    subgraph Modal["Schermata di dialogo modale"]
        M1["create()"]
        M2["Salva i dati in current_data\nCopia le stringhe in shared_*"]
        M3["Catena di timer → create_now()"]
        M4["Crea il layout LVGL\nRegistra con UIManager"]
        M5["Input dell'utente / pressione del pulsante"]
        M6["Valida / invoca la callback"]
        M7["Catena di timer → createScreen(return_screen)"]
    end

    subgraph Target["Schermata di ritorno"]
        T1["createScreen() chiamata\nSchermata LVGL caricata"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

---

## Vincoli di sicurezza di LVGL

Le seguenti regole sono applicate in entrambe le schermate, coerentemente con i
[vincoli LVGL](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md) del progetto:

| Regola | Implementazione |
|---|---|
| Non distruggere mai gli oggetti LVGL all'interno delle callback degli eventi | Tutta la distruzione è rinviata tramite `lv_timer_create` |
| Rilevamento delle modifiche prima di aggiornare l'interfaccia | Gate `is_prepared_for_destruction_` su tutti i gestori dei pulsanti |
| Nessun blocco nel task LVGL | Tutti i timer sono a 0 ms o `ESP3D_TRANSITION_SCREEN_DELAY_MS` — nessuna attesa bloccante |
| Nessuna allocazione dinamica nei percorsi critici | Il buffer di input usa `std::string`; la tastiera è creata una volta per schermata |
| Proteggere le allocazioni di `std::string` | `std::bad_alloc` viene catturato nel percorso del validatore personalizzato in `validate_input()` |
| Archiviazione condivisa delle stringhe | `shared_title`, `shared_placeholder`, `shared_unit` sopravvivono agli intervalli tra i timer senza puntatori pendenti |
| `lv_obj_is_valid()` prima dell'uso | Applicato a `textarea`, `keyboard`, `container` prima di ogni chiamata LVGL |

---

## Punti di integrazione

### Chiamato da (consumatori)

Entrambe le schermate vengono invocate da un'ampia gamma di schermate dell'applicazione. Consulta la documentazione dei seguenti moduli
per il contesto di utilizzo:

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — gerarchia generale delle schermate e modo in cui le finestre
  di dialogo modali si inseriscono nel flusso di navigazione.
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — il pattern del timer di transizione e la dispatch
  di `createScreen()`.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — come gli eventi dell'encoder e dei pulsanti fisici vengono instradati verso
  i pulsanti virtuali che chiudono queste schermate.

Tra i chiamanti principali:

| Schermata | Usa `inputScreen` | Usa `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | SSID/password Wi-Fi, PIN BT, indirizzo/porta del server, feedrate del jog, passi | Conferma reset, dimentica Wi-Fi/BT |
| `macros_screen` | Modifica della descrizione della macro | Conferma esecuzione / cancellazione di tutte / eliminazione |
| `jog_screen` | Modifica del valore di passo personalizzato | — |
| `status_screen` | Valori di override del feed e del mandrino | — |
| `files_screen` (tutte le varianti del firmware) | Rinomina file | Conferma eliminazione, conferma avvio del lavoro |
| `scan_bt_screen` | Inserimento del PIN BT | — |
| `wifi_scan_screen` | Inserimento della password Wi-Fi | — |
| `change_tool_screen` (tutte le varianti del firmware) | Valori della sonda per l'offset dello strumento | Ignora / scelta della sonda |

### Dipendenze

| Dipendenza | Ruolo |
|---|---|
| `GenericScreen` ([screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)) | Schermata di base, container, factory `VirtualButtonsComponent` |
| `UIManager` ([ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)) | Applicazione dello stile, registrazione della schermata, angolo di orientamento |
| `customKeyboard` | Input dei tasti, eventi OK/Annulla, modalità PIN |
| `ESP3DScreenType` | Enum che identifica le schermate registrate per `UIManager` |
| `esp3d_log` / `esp3d_log_e` | Output di diagnostica (livello verbose / errore) |
| LVGL `lv_timer_*` | Esecuzione rinviata per un ciclo di vita sicuro degli oggetti |

---

## Esempi di utilizzo

### Input numerico — intero, solo positivo

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::settings_list,   // return screen
    "Jog feedrate",                   // title
    current_feedrate.c_str(),         // default value
    "mm/min",                         // unit
    [](const char* value, void* ud) { // OK callback
        saveFeedrate(value);
    },
    1.0f,      // min_value
    10000.0f,  // max_value
    0,         // decimal_places → integer mode
    nullptr,   // user_data
    prepareForDestruction  // caller cleanup
);
```

### Input numerico — float con decimali

```cpp
inputScreen::show_numeric_input(
    ESP3DScreenType::jog,
    "Step size",
    "0.1",
    "mm",
    onStepSaved,
    0.001f, 100.0f,
    3,       // 3 decimal places
    user_data,
    prepareForDestruction
);
```

### Input PIN — vuoto facoltativo (cancella il PIN)

```cpp
inputScreen::show_pin_input(
    ESP3DScreenType::settings_list,
    translationService.translate(ESP3DLabel::bt_pin),
    current_pin.c_str(),
    onPinSaved,
    4,      // pin_length
    nullptr,
    true,   // allow_empty → clearing the PIN means no authentication
    prepareForDestruction
);
```

### Dialogo di conferma

```cpp
messageBoxScreen::show_confirmation(
    ESP3DScreenType::macros,
    translationService.translate(ESP3DLabel::clear_all),
    translationService.translate(ESP3DLabel::clear_all_confirm),
    onConfirmClearAll,   // on_yes
    nullptr,             // on_no (just returns)
    nullptr,
    prepareForDestruction
);
```

### Dialogo di errore — solo conferma

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### Informazioni con azione — cambio utensile

```cpp
MessageBoxScreenData data(
    "Tool Change",                    // title
    message.c_str(),                  // content
    ESP3DScreenType::none,            // return_screen=none → no auto-dismiss
    onProbeButtonClick,               // action button (left)
    nullptr,                          // middle button (unused)
    onIgnoreButtonClick,              // OK button (right)
    user_data,
    prepareForDestruction,
    &probe_b,                         // action button icon
    nullptr,                          // middle button icon
    onScreenCreatedCallback,          // called after LVGL layout is built
    user_data
);
messageBoxScreen::create(data);
```

---

## Documentazione correlata

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — gerarchia completa delle schermate
  dell'interfaccia, `GenericScreen`, `UIManager`, `VirtualButtonsComponent`.
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — pattern di transizione basato su timer
  (macro `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`).
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — instradamento dei pulsanti hardware / encoder / touch verso i
  pulsanti virtuali.
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyLabelStyle`,
  `applyTextareaInputStyle`, token dei colori.
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — valori dei token `accent_active`, `accent_alert`,
  `accent_select`, `accent_action` usati nelle barre del titolo della casella di messaggio.
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — quali SKU espongono quali flussi di input/dialogo.
