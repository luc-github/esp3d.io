---
title: "Modaldialog-Ansichten"
---

# Modaldialog-Ansichten

## Übersicht

Das Modul `modal_dialog_screens` stellt zwei Modaldialog-Implementierungen für den Vollbildmodus
für die Benutzeroberfläche der Pibot CNC Pendant-Firmware bereit: eine **Eingabeansicht** für die
interaktive Text- und Zahleneingabe über die Tastatur und eine **MessageBox-Ansicht** für
Informations-, Bestätigungs- und Fehlerdialoge. Beide Ansichten folgen den gleichen architektonischen
Mustern, die durch `GenericScreen` und `UIManager` festgelegt wurden, und sind so ausgelegt, dass sie
sicher in der einzelthreadigen Rendering-Schleife von LVGL auf Core 1 koexistieren können.

Beide Komponenten werden in der gesamten Anwendung verwendet — von CNC-spezifischen Ansichten (Jog,
Makros, Einstellungen) bis zu Systemabläufen (Wi-Fi-Passwort, BT-PIN, Bestätigungen für
Firmware-Updates). Sie werden niemals direkt durch Anwendungscode instanziiert; stattdessen dienen
spezielle Hilfsfunktionen und ein strukturiertes Datenobjekt (`InputScreenData` /
`MessageBoxScreenData`) als öffentliche API.

---

## Architektur

```mermaid
graph TD
    subgraph modal_dialog_screens["modal_dialog_screens-Modul"]
        IS["inputScreen-Namespace\n(input_screen.h/cpp)"]
        MB["messageBoxScreen-Namespace\n(message_box_screen.h/cpp)"]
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

Beide Namespaces (`inputScreen`, `messageBoxScreen`) bauen auf `GenericScreen` auf, das das
basierende LVGL-Screen-Objekt, den Inhaltscontainer und die `VirtualButtonsComponent`-Zeile am
unteren Rand bereitstellt. `inputScreen` instantiiert zusätzlich eine `customKeyboard`-Komponente
im Container. `UIManager` wird für die Registrierung und Abmeldung von Bildschirmen, für
designabhängige Gestaltung und für die Verwaltung der Ausrichtung verwendet.

---

## Beziehungen zwischen den Komponenten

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
    InputScreenData ..> GenericScreen : erzeugt
    InputScreenData ..> KeyboardConfig : verwendet
    MessageBoxScreenData ..> GenericScreen : erzeugt
```

---

## Eingabebildschirm (`inputScreen`)

### Zweck

`inputScreen` zeigt einen Eingabedialog über den gesamten Bildschirm mit einem Titel, einem
einzeiligen Textfeld und einer virtuellen Tastatur. Es werden die Eingabe von Zahlen,
alphanumerischen Zeichen und semikolongetrennten Listen unterstützt, mit konfigurierbarer Prüfung
von Wertebereich und Dezimalstellen. Es ist der einzige Mechanismus, um auf allen Bildschirmen
Text- oder Zahlenwerte vom Benutzer zu erfassen.

### Tastaturtypen

| `KeyboardType`-Enum | Beschreibung | Tastensatz |
|---|---|---|
| `Numeric` | Standard-Eingabe für Zahlen | `0–9`, `.` (optional), `-` (optional), backspace |
| `Alphanumeric` | Vollständige Tastatur mit Buchstaben + Symbolen | A–Z, 0–9, Symbole, Seiten |
| `NumericListFloat` | Semikolongetrennte Liste vom Typ float | `0–9`, `.`, `;`, backspace |
| `NumericListInt` | Semikolongetrennte Liste vom Typ integer | `0–9`, `;`, backspace |

Bei `Numeric`-Tastaturen wird das Layout zur Laufzeit weiter eingeschränkt:

- Wenn `decimal_places == 0` → Taste für den Dezimalpunkt ausgeblendet → Eingabe nur von Ganzzahlen.
- Wenn `min_value >= 0` → Minus-Taste ausgeblendet → Eingabe nur positiver Werte.
- Wenn `allow_leading_zeros == true` → PIN-Modus; führende Nullen bleiben erhalten und der
  Normalisierungs-Handler `LV_EVENT_VALUE_CHANGED` wird umgangen.

### Öffentliche API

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

**Standardwerte von `InputScreenData`** — `min_value = 0.0f`, `max_value = FLT_MAX`, `decimal_places = 0`,
`max_length = 32`, `allow_leading_zeros = false`, `allow_empty = false`, `unit_sections = false`.

### Einheitenabschnitte (a14)

Für Listen-Tastaturen (`NumericListFloat`, `NumericListInt`) kann ein gespeicherter Wert eine Liste pro Einheit enthalten, `"mm;…;in;…"` ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md), Parsen in `esp3d_unit_sections.h`):

| Feld | Rolle |
|---|---|
| `unit_sections` | Aktiviert den Modus; `default_value` kann `mm;…;in;…` enthalten; `unit` wird dann ignoriert |
| `unit_inch` | Abschnitt, der zuerst angezeigt wird (`true` = in) |
| `unit_mm` / `unit_in` | Einheit, die im Titel während des Bearbeitens jedes Abschnitts angezeigt wird (Standard `mm` / `in`) |

- Bei der Erstellung teilt `parseUnitSections()` den Wert auf; eine veraltete Liste ohne Kennzeichnung gilt für beide Einheiten und wird in dem zuerst angezeigten Abschnitt bearbeitet.
- Die Tastatur erhält die mm/in-Umschalttaste (`customKeyboard::enable_unit_toggle()`, siehe [ui_components.md](ui_components.md)). `on_unit_toggle()` behält den bearbeiteten Text in seinem Abschnitt, zeigt den anderen an und aktualisiert den Titel `"<title> (<unit>)"` (`apply_title_text()`).
- Bei OK validiert `finalize_unit_sections()` jeden nicht leeren Abschnitt als numerische Liste, setzt die Liste mit `composeUnitSections()` neu zusammen und prüft anschließend auf Leere und `max_length`; `on_ok` erhält die vollständige Zeichenkette `mm;…;in;…`. Zeichenkettenoperationen sind durch `try` / `catch` geschützt.

### Validierungslogik

```mermaid
flowchart TD
    A([OK-Taste losgelassen]) --> US{unit_sections?}
    US -- Ja --> USF[finalize_unit_sections\nJeden Abschnitt prüfen, neu zusammensetzen]
    USF -- gültig --> OK
    USF -- ungültig --> ERR
    US -- Nein --> B{Zahlentyp?}
    B -- Ja --> C[finalize_numeric_input\nGrenzfälle normalisieren]
    B -- Nein --> D
    C --> D[update_input_buffer aus textarea]
    D --> E{PIN-Modus?\nallow_leading_zeros}
    E -- Ja --> F{length == 0?}
    F -- allow_empty=true --> OK([on_ok-Callback aufrufen])
    F -- Nein --> G{length > max_length?}
    G -- Nein --> OK
    G -- Ja --> ERR([Fehlerpiepton\nkein Übergang])
    E -- Nein --> H{length == 0?}
    H -- allow_empty=true --> OK
    H -- Nein --> I{KeyboardType?}
    I -- NumericListFloat --> J[Semikolliste prüfen\nGleitkommawerte > 0]
    I -- NumericListInt --> K[Semikolliste prüfen\nGanzzahlwerte > 0]
    I -- Numerisch --> L[strtof-Parse\nBereichsprüfung\nDezimalstellenprüfung]
    I -- Alphanumerisch --> M[nur Längenprüfung]
    J & K & L & M --> N{custom_validator?}
    N -- Ja --> O[ruft custom_validator\nschreibbare Kopie]
    O -- false --> ERR
    O -- true --> OK
    N -- Nein --> OK
```

### Layoutstruktur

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

## Meldungsbox-Ansicht (`messageBoxScreen`)

### Zweck

`messageBoxScreen` zeigt ein Overlay über den gesamten Bildschirm mit einer typabhängigen Titelleiste,
einem Textbereich und bis zu drei Aktionstasten. Vier Dialogtypen werden unterstützt, jeder mit
eigener Farbcodierung und eigenem Button-Layout.

### Dialogtypen

| `MessageBoxType` | Farbe der Titelleiste | Button-Layout | Typische Verwendung |
|---|---|---|---|
| `Information` | `accent_active` (blau) | Mitte: OK | Hinweise, Statusmeldungen |
| `Confirmation` | `accent_select` (abgedunkelt) | Links: Yes, Rechts: No | Schutz vor destruktiven Aktionen |
| `Error` | `accent_alert` (rot) + leuchtende Umrandung | Mitte: OK | Fehlerzustände |
| `InformationWithAction` | `accent_active` + leuchtende Umrandung | Links: Action, Mitte: Middle (opt.), Rechts: OK | Werkzeugwechsel, Dateioperationen |

Wenn `return_screen == ESP3DScreenType::none`, werden die Buttons vollständig unterdrückt — so lässt
sich eine nicht schließbare Fortschritts-/Statusmeldungsbox anzeigen.

### Öffentliche API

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

### Layoutstruktur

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

## Gemeinsames Lifecycle-Muster

Beide Ansichten implementieren einen identischen, timerbasierten Lifecycle, um eine sichere Verwaltung der LVGL-Objekte zu gewährleisten.
Da LVGL single-threaded ist, darf kein LVGL-Objekt innerhalb eines Event-Callbacks zerstört werden; alle Übergänge müssen über Timer verzögert werden.

Sowohl `inputScreen::create()` als auch `messageBoxScreen::create()` rufen `ui_manager.beginScreenTransition()` auf (a14): Die aufrufende Ansicht wird über verzögerte Timer ersetzt, und das globale Signal teilt Code außerhalb des Ansichtsflusses (der kritische Alarm) mit, dass er warten soll. Die MessageBox registriert sich mit `registerScreen(message_box, screen, prepareForDestruction)`. Der kritische Alarm selbst öffnet eine MessageBox über einer beliebigen Ansicht und verwendet dabei den Destruktor, den die aktive Ansicht registriert hat ([firmware_status.md](firmware_status.md#critical-alert-criticalalert)).

### Timer-Kette der Erstellung (mit Bereinigung des Aufrufers)

Wenn ein modaler Dialog von einer vorhandenen Ansicht aus geöffnet wird, die sich zuerst zerstören muss, läuft eine Timer-Kette mit zwei Stufen:

```mermaid
sequenceDiagram
    participant Caller as Aufrufer-Bildschirm
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL-Timer-Warteschlange

    Caller->>IS: create(data) mit gesetztem prepare_current_screen_destruction
    IS->>LVGL: lv_timer_create(caller_cleanup_timer_cb, 0ms)
    Note over LVGL: verlässt zuerst den LVGL-Callback-Kontext
    LVGL->>IS: caller_cleanup_timer_cb wird ausgelöst
    IS->>Caller: prepare_current_screen_destruction()
    IS->>LVGL: lv_timer_create(creation_timer_cb, DELAY_MS)
    LVGL->>IS: creation_timer_cb wird ausgelöst
    IS->>IS: create_now() - LVGL-Objekte erstellen, bei UIManager registrieren
```

Wenn keine Bereinigung des Aufrufers nötig ist, wird `create_now()` direkt ohne Timer aufgerufen.

Gemeinsame Strings (`shared_title`, `shared_placeholder`, `shared_unit`) werden gefüllt, bevor die Timer
ablaufen, damit `const char*`-Zeiger, die aus stack-allokierten Aufrufer-Kontexten übergeben werden,
über die Verzögerung hinweg gültig bleiben.

### Timer-Kette zum Schließen

Wenn der Benutzer OK, Yes, No, Action oder Cancel drückt, wird die folgende Sequenz ausgeführt:

```mermaid
sequenceDiagram
    participant BTN as Callback beim Loslassen der Taste
    participant IS as inputScreen / messageBoxScreen
    participant LVGL as LVGL-Timer-Warteschlange
    participant NS as Nächste Ansicht

    BTN->>IS: on_ok_release / on_yes_release / on_action_release / etc.
    IS->>IS: Benutzer-Callback aufrufen (on_ok_callback, on_yes_callback…)
    IS->>LVGL: cleanup_timer_cb (0ms) - Bedingung: is_prepared_for_destruction_
    LVGL->>IS: cleanup_timer_cb wird ausgelöst
    IS->>IS: prepareForDestruction() - Tastatur zerstören, Puffer leeren
    IS->>LVGL: lv_timer_create(transition_timer_cb, DELAY_MS)
    LVGL->>IS: transition_timer_cb wird ausgelöst
    IS->>NS: createScreen(return_screen)
    Note over NS: lädt die neue Ansicht, LVGL löscht die alte
    LVGL->>IS: LV_EVENT_DELETE → onScreenDestroy
    IS->>IS: unregisterScreen, GenericScreen-Instanz löschen
```

**Schutzflags** verhindern eine doppelte Ausführung: `is_prepared_for_destruction_` blockiert jeden
zweiten Tastendruck, und `cleanup_executed_` verhindert über das Makro
`ESP3D_PREPARE_DESTRUCTION_GUARD`, dass `prepareForDestruction()` zweimal ausgeführt wird.

### Zustandsvariablen (pro Namespace, statisch)

| Variable | Zweck |
|---|---|
| `transition_timer` | Timer für den verzögerten Bildschirmwechsel |
| `cleanup_timer` | Löst `prepareForDestruction` vor dem Übergang aus |
| `caller_cleanup_timer` | Verzögerte Zerstörung des Aufrufer-Bildschirms (0 ms) |
| `creation_timer` | Verzögertes `create_now()` nach der Bereinigung des Aufrufers |
| `is_prepared_for_destruction_` | Schützt vor doppelter Bereinigung / verspäteten Tastendrücken |
| `cleanup_executed_` | Gewährleistet die Idempotenz von `prepareForDestruction` |
| `next_screen_target` | Speichert den Zielbildschirmtyp über die Timer-Verzögerung hinweg |
| `shared_title`, `shared_placeholder`, `shared_unit` | Hält die String-Daten über Timer-Lücken hinweg am Leben |

---

## Datenfluss

```mermaid
flowchart LR
    subgraph Caller["Aufrufender Bildschirm (z. B. settings_list_screen)"]
        C1["InputScreenData /\nMessageBoxScreenData erstellen"]
        C2["prepare_current_screen_destruction setzen"]
    end

    subgraph Modal["Modal-Dialog-Bildschirm"]
        M1["create()"]
        M2["Daten in current_data speichern\nZeichenketten nach shared_* kopieren"]
        M3["Timer-Kette → create_now()"]
        M4["LVGL-Layout erstellen\nBei UIManager registrieren"]
        M5["Benutzereingabe / Tastendruck"]
        M6["Validieren / Callback aufrufen"]
        M7["Timer-Kette → createScreen(return_screen)"]
    end

    subgraph Target["Zurück-Bildschirm"]
        T1["createScreen() aufgerufen\nLVGL-Bildschirm geladen"]
    end

    C1 --> M1
    C2 --> M1
    M1 --> M2 --> M3 --> M4 --> M5 --> M6 --> M7 --> T1
```

---

## LVGL-Sicherheitsbeschränkungen

Die folgenden Regeln werden in beiden Ansichten durchgesetzt, konsistent mit den
[LVGL-Auflagen des Projekts](https://github.com/luc-github/ESP3D-X/blob/main/CLAUDE.md):

| Regel | Umsetzung |
|---|---|
| LVGL-Objekte niemals in Event-Callbacks zerstören | Alle Zerstörungen werden über `lv_timer_create` verzögert ausgeführt |
| Änderungen erkennen, bevor die Benutzeroberfläche aktualisiert wird | `is_prepared_for_destruction_`-Prüfung in allen Button-Handlern |
| Kein Blockieren im LVGL-Task | Alle Timer haben 0 ms oder `ESP3D_TRANSITION_SCREEN_DELAY_MS` — keine blockierenden Wartezeiten |
| Keine dynamische Allokierung in heißen Pfaden | Der Eingabepuffer verwendet `std::string`; die Tastatur wird einmal pro Ansicht erstellt |
| `std::string`-Allokierungen absichern | `std::bad_alloc` wird im benutzerdefinierten Validator-Pfad von `validate_input()` abgefangen |
| Gemeinsame String-Speicher | `shared_title`, `shared_placeholder`, `shared_unit` überstehen Timer-Lücken ohne hängende Zeiger |
| `lv_obj_is_valid()` vor der Verwendung | Wird für `textarea`, `keyboard` und `container` vor jedem LVGL-Aufruf angewendet |

---

## Integrationsschnittpunkte

### Aufrufer (Konsumenten)

Beide Ansichten werden aus einer großen Zahl von Anwendungsansichten aufgerufen. Die folgende
Moduldokumentation beschreibt den Verwendungskontext:

- **[screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)** — die allgemeine Ansichten-Hierarchie und wie modale
  Dialoge in den Navigationsablauf eingebunden sind.
- **[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)** — das Timer-Muster für Ansichtswechsel und der
  `createScreen()`-Dispatch.
- **[Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md)** — wie physische Encoder- und Button-Ereignisse an die virtuellen Buttons
  weitergeleitet werden, die diese Ansichten schließen.

Zu den wichtigsten Aufrufern gehören:

| Ansicht | Verwendet `inputScreen` | Verwendet `messageBoxScreen` |
|---|---|---|
| `settings_list_screen` | Wi-Fi-SSID/Passwort, BT-PIN, Serveradresse/-Port, Jog-Vorschübe, Schritte | Reset-Bestätigung, Entfernen von Wi-Fi/BT |
| `macros_screen` | Bearbeiten der Makro-Beschreibung | Bestätigen von Ausführen / Alles löschen / Löschen |
| `jog_screen` | Bearbeiten eines benutzerdefinierten Schrittwerts | — |
| `status_screen` | Werte für Vorschub-/Spindeloverride | — |
| `files_screen` (alle Firmware-Varianten) | Umbenennen von Dateien | Löschen bestätigen, Start des Auftrags bestätigen |
| `scan_bt_screen` | Eingabe der BT-PIN | — |
| `wifi_scan_screen` | Eingabe des Wi-Fi-Passworts | — |
| `change_tool_screen` (alle Firmware-Varianten) | Messwerte für Werkzeuggestelle | Ignorieren / Auswahl der Messung |

### Abhängigkeiten

| Abhängigkeit | Aufgabe |
|---|---|
| `GenericScreen` ([screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)) | Basisansicht, Container, `VirtualButtonsComponent`-Fabrik |
| `UIManager` ([ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)) | Anwenden des Stils, Registrierung der Ansichten, Ausrichtungswinkel |
| `customKeyboard` | Tasteneingabe, OK/Cancel-Ereignisse, PIN-Modus |
| `ESP3DScreenType` | Enum zur Identifizierung der für `UIManager` registrierten Ansichten |
| `esp3d_log` / `esp3d_log_e` | Diagnoseausgabe (Ebene verbose / Fehler) |
| LVGL `lv_timer_*` | Verzögerte Ausführung für einen sicheren Objekt-Lebenszyklus |

---

## Verwendungsbeispiele

### Numerische Eingabe — nur ganze Zahlen, nur positive Werte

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

### Numerische Eingabe — Fließkommazahl mit Dezimalstellen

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

### PIN-Eingabe — optional leer (PIN löschen)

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

### Bestätigungsdialog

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

### Fehlerdialog — nur bestätigen

```cpp
messageBoxScreen::show_error(
    ESP3DScreenType::main,
    "Connection failed",
    error_message.c_str()
    // no callback, no prepare_cleanup needed
);
```

### Information mit Aktion — Werkzeugwechsel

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

## Verwandte Dokumentation

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — vollständige Hierarchie der UI-Ansichten, `GenericScreen`,
  `UIManager`, `VirtualButtonsComponent`.
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — zeitbasiertes Übergangsmuster
  (`ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY`-Makros).
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Weiterleitung von Hardware-Tasten / Encoder / Touch zu virtuellen
  Tasten.
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyLabelStyle`,
  `applyTextareaInputStyle`, Farb-Tokens.
- [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) — Token-Werte `accent_active`, `accent_alert`,
  `accent_select`, `accent_action`, die in den Titelzeilen der Nachrichtenbox verwendet werden.
- [features_ui.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/features/features_ui.md) — welche SKUs welche Eingabe-/Dialogabläufe anbieten.
