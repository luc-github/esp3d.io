---
title: "UI-Komponenten-Modul"
---

# UI-Komponenten-Modul

## Einführung

Das Modul `ui_components` (`main/display/components/`) stellt die wiederverwendbaren, eigenständigen LVGL-Widget-Bausteine bereit, mit denen jeder Bildschirm in der Firmware des Pibot CNC Pendant arbeitet. Anstatt Navigations- und Eingabelogik Bildschirm für Bildschirm zu duplizieren, bündelt dieses Modul sechs unterschiedliche Komponententypen hinter einem einheitlichen Lebenszyklus- und Encoder-Vertrag.

**Hauptverwender:** [`common_screens`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md), die `cnc_shared`-Bildschirme (Jog, Status, Makros, Einstellungen) und firmwarespezifische Bildschirme (FluidNC, grbl, grblHAL).  
**Primäre Abhängigkeiten:** [`ui_core`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) (`UIManager`, `ThemeStyles`, Design-Tokens), Core Platform (FreeRTOS, LVGL) und [`Input_system`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) (Hardware-Encoder-/Tasten-Events).

> ⚠️ **LVGL-Threadbeschränkung:** Alle Komponentenmethoden müssen von Core 1 (dem LVGL-Task) aufgerufen werden. Die einzige Ausnahme ist `RotaryBaseComponent::handleEncoderEvent()`, das ein FreeRTOS-Mutex verwendet, um Encoder-Schritte aus der ISR sicher zu sammeln, bevor sie im LVGL-Task verarbeitet werden.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph ui_components["ui_components (main/display/components/)"]
        RBC["RotaryBaseComponent\n(abstrakte Basisklasse)"]
        CMC["CircularMenuComponent"]
        LMC["ListMenuComponent"]
        PC["PanelComponent"]
        VBC["VirtualButtonsComponent"]
        CKC["customKeyboard\n(Namespace)"]

        RBC -->|vererbt| CMC
        RBC -->|vererbt| LMC
        RBC -->|vererbt| PC
    end

    subgraph ui_core["ui_core"]
        UM["UIManager\n(ui_manager global)"]
        TS["ThemeStyles\napplyTextareaCursorStyle()"]
    end

    subgraph input["Eingabesystem (BSP)"]
        ENC["Hardware-Encoder\nLV_EVENT_KEY / CONTROL_FAMILY_ENCODER"]
        BTN["Hardware-Tasten\nLV_EVENT_KEY"]
        SWT["Hardware-Schalter\nLV_EVENT_SWITCH_*"]
        POT["Potentiometer\nADC-Wert"]
    end

    subgraph screens["Bildschirm-Ebene"]
        CS["Gängige Ansichten"]
        CNC["CNC-spezifische Ansichten"]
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

## Komponenten-Hierarchie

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

## Komponenten

### 1. RotaryBaseComponent

**Datei:** `main/display/components/rotary_base_component.h`

Die abstrakte Grundlage, auf der alle encoder-gesteuerten Komponenten aufbauen. Sie handhabt die Grenze zwischen ISR und LVGL-Task sicher mithilfe eines FreeRTOS-Mutex, sammelt schnelle Encoder-Ticks mit konfigurierbarer Entprellung und gibt sie in einem kontrollierten Batch über die rein virtuelle `processEncoderStep()` weiter.

**Wichtige Aufgaben:**
- Threadsichere Akkumulation der Schritte aus Encoder-ISR-Ereignissen (`handleEncoderEvent`)
- Entprell-Filterung (konfigurierbarer Schwellwert, standardmäßig auf die Hardware des CNC-Handbediengeräts abgestimmt)
- Batch-Weitergabe: ruft `onEncoderProcessingStart` → `processEncoderStep` pro Schritt → `onEncoderProcessingEnd` auf
- Speichert `screen_id_`, damit abgeleitete Klassen den Zustand pro Ansicht persistieren können

**Design-Vorgaben für abgeleitete Klassen:**

| Methode | Erforderlich | Zweck |
|---|---|---|
| `processEncoderStep(direction, step_number, total_steps)` | **Ja** | Einen Encoder-Tick verarbeiten |
| `onEncoderProcessingStart(direction, total_steps)` | Nein | UI-Vorbereitung vor dem Batch (z. B. Animationen unterdrücken) |
| `onEncoderProcessingEnd(direction, total_steps)` | Nein | Abschluss nach dem Batch (z. B. Zustand speichern) |

**Ablauf der Encoder-Ereignis-Weitergabe:**

```mermaid
sequenceDiagram
    participant ISR as Encoder-ISR (Core 0)
    participant RBC as RotaryBaseComponent
    participant Derived as Abgeleitete Komponente
    participant LVGL as LVGL (Core 1)

    ISR->>RBC: handleEncoderEvent(e)
    RBC->>RBC: Mutex sperren
    RBC->>RBC: Schritte akkumulieren (mit Entprellung)
    RBC->>RBC: Mutex freigeben
    RBC->>RBC: processAccumulatedSteps()
    RBC->>Derived: onEncoderProcessingStart(direction, total)
    loop Für jeden akkumulierten Schritt
        RBC->>Derived: processEncoderStep(direction, step_n, total)
        Derived->>LVGL: UI-Objekte aktualisieren
    end
    RBC->>Derived: onEncoderProcessingEnd(direction, total)
```

### 2. CircularMenuComponent

**Datei:** `main/display/components/circular_menu_component.h`

Ein radiales, abschnittsbasiertes Menü, das auf einer kreisförmigen Zeichenfläche gerendert wird. Die Abschnitte sind gleichmäßig um den Ring verteilt; ein hervorgehobener Bogen und eine mittige Beschriftung zeigen die aktuelle Auswahl an. Unterstützt sowohl die Navigation über den Hardware-Encoder als auch — wenn `ESP3D_HARDWARE_ENCODER_FEATURE` nicht gesetzt ist — einen winkelförmigen Ziehpunkt für reine Touch-Boards.

**Konfigurations-Makros:**

| Makro | Beschreibung |
|---|---|
| `TRANSLATABLE_SECTION(icon, label, press_cb, release_cb, lockable)` | Abschnitt mit `ESP3DLabel`-Übersetzung |
| `RAW_TEXT_SECTION(icon, text, press_cb, release_cb, lockable)` | Abschnitt mit einer rohen Textbeschriftung |
| `TRANSLATABLE_CUSTOM_SECTION(...)` | Übersetzbarer Abschnitt mit eigener Farbe und Farbmodus |
| `RAW_TEXT_CUSTOM_SECTION(...)` | Abschnitt mit rohem Text, eigener Farbe und Farbmodus |

**Schlüsseltypen:**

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

**Abschnitt aktivieren/deaktivieren (v2.1):** Das Feld `enabled` blendet einen Abschnitt im visuellen Layout aus, ohne ihn aus dem Konfigurationsarray zu entfernen. Mit `countEnabledSections()` erhalten Sie die visuelle Anzahl, und mit `getVisualIndex(section_id)` ordnen Sie einen Konfigurationsindex seiner Position im visuellen Layout zu.

**Abschnittsspeicher:** Der letzte aktive Abschnitt für jeden `ESP3DScreenType` wird im statischen Vektor `menu_memories_` gespeichert, sodass beim Zurückkehren zu einer Ansicht die vorherige Auswahl automatisch wiederhergestellt wird.

**Farbmodi:**

| `MenuColorType` | Normalzustand | Gedrückter Zustand |
|---|---|---|
| `Theme` | `ESP3D_MENU_ICON_COLOR` (Design-Token) | Hellere Design-Farbton |
| `CustomDarker` | Feld `color` | Dunklerer Farbton des Felds `color` |

**Lebenszyklus des Abschnitts:**

```mermaid
stateDiagram-v2
    [*] --> Idle: showMenu()
    Idle --> Pressed: on_press-Callback
    Pressed --> Released: on_release-Callback
    Released --> Idle
    Idle --> NextSection: Encoder-Schritt / Ziehen
    NextSection --> Idle
    Idle --> Disabled: update_section_type(Hidden)\nor enabled=false
    Disabled --> Idle: update_section_type(Image)\nor enabled=true
```

**Encoder-Index-Modi:**

| `encoder_enabled_index_` | Verhalten |
|---|---|
| `ESP3D_MENU_SELECTION (0)` | Der Encoder ändert die Auswahl zwischen den Abschnitten |
| Anderer Index | Der Encoder sendet Wertänderungsereignisse über den Callback `on_encoder_event` |

**Mittlere Scheibe = OK (a14):** Die mittlere Scheibe (`data_.center_disk`) ist anklickbar. Ein Tippen drückt den aktuell ausgewählten Abschnitt und löst ihn wieder, genau wie die OK-Taste (`onCenterDiskEvent()` → `simulate_click()` / `releaseSection()`). Das Lösen gilt immer dem Abschnitt, der gedrückt wurde, auch wenn sich die Auswahl inzwischen geändert hat. Ein Tippen wird ignoriert und der Gedrücktzustand der Scheibe wird entfernt, wenn kein Abschnitt ausgewählt ist oder die Aktion nicht erlaubt ist. Nur die Scheibe ist anklickbar, nicht der mittlere Ring, sodass der Streifen des Nur-per-Touch funktionierenden Ziehelements frei bleibt.

**Feedback beim Gedrückthalten (a14):** Solange ein Abschnitt gedrückt wird (Touch auf seinem Symbol, auf der mittleren Scheibe oder auf der OK-Taste), dunkelt `setPressedFeedback()` den Auswahlsektor (`inner_arc`) und die mittlere Scheibe um 30 % in Richtung Schwarz ab (`CIRCULAR_MENU_PRESSED_DARKEN`). Die dunklere Farbe wird beim Drücken aus der aktuellen Füllung berechnet und als lokaler Stil für `LV_STATE_PRESSED` gesetzt, sodass sie mit jedem Design und mit Farben pro Abschnitt funktioniert. LVGL-Farbfilter können nicht verwendet werden: `LV_USE_COLOR_FILTER` ist 0 in der `lv_conf.h` jedes Boards (siehe [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md)).

**Auswahlgeometrie (a14):** Die Füllung des ausgewählten Abschnitts lässt auf beiden Seiten denselben Abstand frei (äußere Umrandung, mittlerer Ring), und zwar genau den Abstand zwischen Ring und Mittelscheibe, sodass die drei Abstände von Konstruktion her identisch sind (damit entfällt die Abstimmung über `ESP3D_CIRCULAR_MENU_ARC_WIDTH_TRIM` pro Auflösung). Ein zweiter Glow-Bogen (`data_.inner_glow`) wird über den mittleren Ring gezeichnet und spiegelt den äußeren Glow (Winkel, Deckkraft, Farbe) durch `syncInnerGlow()`, sodass der ausgewählte Abschnitt an beiden Kanten eingefasst wird.

**Ziehelement nur bei Touch (kein Hardware-Encoder):** Wenn `ESP3D_HARDWARE_ENCODER_FEATURE` nicht definiert ist, wird in der Nähe der Mitte des Rings ein Ziehelement gerendert. Im Auswahlmodus folgt das Ziehelement dem absoluten Fingerwinkel und wählt direkt den Abschnitt aus, dessen Bogenelement diesen Winkel enthält (`getSectionAtAngle()`). Im Untermodus zur Wertbearbeitung greift es auf relative Delta-Schritte über `processEncoderStep()` zurück.

---

### 3. ListMenuComponent

**Datei:** `main/display/components/list_menu_component.h`

Eine vertikal scrollbare Liste, die von einem minimalen Virtual-Renderer für eine verkettete Liste getragen wird. Nur die sichtbaren Zeilen werden als LVGL-Objekte materialisiert (`list_node_t`); beim Scrollen werden Knoten über `add_node` / `remove_head` / `remove_tail` wiederverwendet, um auf dem begrenzten ESP32-Heap speichereffizient zu bleiben.

**Virtuelles Rendering-Fenster:**

```mermaid
graph LR
    head["head_\n(list_node_t*)"] --> N0["Knoten 0\nContainer\nitem_idx = top_index_"]
    N0 --> N1["Knoten 1\nContainer\nitem_idx"]
    N1 --> Ndots["… visible_lines_-Knoten …"]
    Ndots --> tail["tail_\n(list_node_t*)"]
```

**Layout-Bereiche:**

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

**Display- und Klick-Callbacks:**

```c
// Renders one item into a list node container
void (*display_cb)(lv_obj_t *node_container,
                   const void *item, void *user_data, void *extra);

// Called when an item is clicked / confirmed
void (*click_cb)(const void *item, void *user_data, void *extra);
```

**Encoder-Abfangen:** Ein optionales `encoder_intercept_cb_t` kann Encoder-Schritte abfangen, bevor die Standard-Logik zum Hoch-/Runterbewegen ausgeführt wird, und ermöglicht so den Umsortiermodus (verwendet in der Makros-Ansicht).

**Footer-Modi:**

| API | Wirkung |
|---|---|
| `forceFooterDisplay(true)` | Footer anzeigen, auch wenn die Liste auf eine Seite passt |
| `update_footer_text(text)` | Ein Aktionssymbol / eine Beschriftung im Footer festlegen |
| `setFooterActionZoneEnabled(true, n)` | Footer aufteilen: linke antippbare Aktionszone + rechter DOWN-Pfeil; bindet Switch-Emulation ein, wenn n ≥ 2 |

---

### 4. PanelComponent

**Datei:** `main/display/components/panel_component.h`

Ein Panel aus beliebigen LVGL-Objekten (`PanelItem`), zwischen denen der Encoder navigieren und die er bearbeiten kann. Anders als bei der Liste werden die Elemente manuell von der übergeordneten Ansicht angeordnet; die Komponente verwaltet nur den Fokus, das Durchschalten der Werte und die beiden Encoder-Modi.

**Encoder-Modi:**

| Konstante | Wert | Encoder-Verhalten |
|---|---|---|
| `PANEL_NAVIGATION_MODE` | 0 | Fokus zwischen den Elementen verschieben |
| `PANEL_EDITING_MODE` | 1 | Die Werteliste des fokussierten Elements durchschalten |

**Einheitlicher Callback:**

```c
typedef void (*panel_callback_t)(
    int32_t           item_id,
    PanelCallbackType type,    // ON_CHANGE | ON_FOCUS | ON_ACTIVE | ON_STANDBY
    const std::string &value,  // current raw value (populated for ON_CHANGE only)
    int32_t           direction
);
```

**Zustandsmaschine des Items:**

```mermaid
stateDiagram-v2
    [*] --> Unfocused: addItem()
    Unfocused --> Focused: navigateToNextItem()\nor setFocusedItem()
    note right of Focused: ON_FOCUS-Callback ausgelöst
    Focused --> Active: enableEncoderFor(EDITING_MODE)\nor activateItem()
    note right of Active: ON_ACTIVE-Callback ausgelöst
    Active --> Active: processEncoderStep() durchläuft die Werte
    note right of Active: ON_CHANGE-Callback pro Schritt
    Active --> Focused: enableEncoderFor(NAVIGATION_MODE)
    note right of Focused: ON_STANDBY-Callback ausgelöst
    Focused --> Disabled: disableItem(true)
    Disabled --> Unfocused: disableItem(false)
```

**Änderungen an a14:**

- `setFocusedItem(item_id, silent = false)`: `silent = true` überspringt den Piepton beim Fokuswechsel. Die Ansichten verwenden es, wenn sie den Fokus bei der Erstellung wiederherstellen, nachdem `addItem()` das erste Item automatisch fokussiert hat (Jog-Ansicht, Sonden-Ansichten).
- Der zuletzt gerenderte Fokus und Modus (`last_rendered_focus_id_`, `last_rendered_mode_`) sind Member pro Instanz. Zuvor waren es `static` Werte auf Funktionsebene, die jedes Panel gemeinsam nutzte; da die Item-IDs in jedem Panel bei 0 beginnen, konnte der erste Fokus-Render eines neuen Panels übersprungen werden.
- Das erneute Aktivieren eines Items wendet seinen aktuellen Stil erneut an (Standard, fokussiert oder aktiv). Beim Deaktivieren wurde die Beschriftung auf die Farbe für deaktivierte Elemente erzwungen, und nichts setzte sie zurück, bis sich der Fokus änderte.
- Geht der Fokus verloren (zum Beispiel, wenn alle Items gleichzeitig deaktiviert wurden), fällt die Navigation auf das erste aktivierte Item zurück, sodass der Encoder wieder funktioniert, anstatt zu blockieren.

---

### 5. VirtualButtonsComponent

**Datei:** `main/display/components/virtual_buttons_component.h`

Rendert `BUTTONS_NB` Buttons auf dem Bildschirm (pro Board in `board_config.h` definiert), die ihre Hardware-Gegenstücke nachbilden. Dient außerdem als Tor für die reine Touch-Emulation von Hardware-Funktionen, die auf einfacheren Boards fehlen.

**Konfigurations-Makros:**

| Makro | Position | HW-Button-ID |
|---|---|---|
| `BUTTON_1(icon, press_cb, release_cb, lockable)` | Links (`ESP3D_BOTTOM_BUTTON_POSITION_LEFT`) | 0 |
| `BUTTON_2(icon, press_cb, release_cb, lockable)` | Mitte (`ESP3D_BOTTOM_BUTTON_POSITION_CENTER`) | 1 |
| `BUTTON_3(icon, press_cb, release_cb, lockable)` | Rechts (`ESP3D_BOTTOM_BUTTON_POSITION_RIGHT`) | 2 |
| `BUTTON_1_OK(press_cb, release_cb)` | Links | 0 — vorkonfiguriertes OK-Icon |
| `BUTTON_x_EMPTY()` | Beliebig | -1 (kein HW-Mapping) |

**Farbmodi:**

| `ButtonColorType` | Beschreibung |
|---|---|
| `Theme` | Verwendet das Design-Token `ESP3D_MENU_ICON_COLOR` |
| `CustomDarker` | Eigene RGB-Werte; gedrückt = dunklere Schattierung |
| `CustomFilled` | Eigene RGB-Werte mit gefülltem Hintergrund |

**Statische Helfer für die reine Touch-Emulation:**

| Methode | Zweck |
|---|---|
| `attachSwitchEmulation(target, cycle_count, affordance)` | Lässt jedes LVGL-Objekt beim Tippen den virtuellen Schalter durchschalten. Keine Wirkung, wenn `ESP3D_HARDWARE_SWITCH_FEATURE` gesetzt ist. |
| `emitEncoderStep(steps)` | Erzeugt ein synthetisches Encoder-Schritt-Event — wird von den Wertebearbeitungs-Ansichten auf Hardware ohne physische Bedienelemente verwendet |
| `resetEncoderSteps()` | Setzt den akkumulierten Schrittzähler zurück |
| `getSwitchPosition()` | Gibt die aktuelle Schalterposition zurück (HW oder emuliert) |
| `getPotValue()` | Gibt den aktuellen ADC-Wert des Potentiometers zurück (HW oder emuliert) |

**Event-Ablauf der Hardware-Buttons:**

```mermaid
sequenceDiagram
    participant HW as Hardware-Button (BSP)
    participant VBC as VirtualButtonsComponent
    participant Screen as Übergeordneter Bildschirm

    HW->>VBC: LV_EVENT_KEY (hardware_button_safe_handler)
    VBC->>VBC: Prüfen von is_prepared_for_destruction_
    VBC->>VBC: Prüfen von isActionAllowed(btn_idx)
    VBC->>VBC: applyPressedState(btn_idx)
    VBC->>Screen: configs_[n].on_press(btn_idx, user_data)
    note over VBC: Beim Loslassen ...
    VBC->>VBC: applyNormalState(btn_idx)
    VBC->>Screen: configs_[n].on_release(btn_idx, duration_ms, user_data)
```

---

### 6. customKeyboard (Namespace)

**Dateien:** `main/display/components/custom_keyboard_component.h/.cpp`

Ein zustandsloser Factory-Namespace, der LVGL-`lv_buttonmatrix`-Tastaturen erstellt, die mit einer Ziel-`lv_textarea` verknüpft sind. Die Tastaturdaten (Typ, Callbacks, Textarea-Referenz) werden im `user_data` der Buttonmatrix als interne Struct `KeyboardData` gespeichert.

**`KeyboardConfig` — Erstellungsparameter:**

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

**Tastaturtypen:**

| `KeyboardType` | Zeilen | Beschreibung |
|---|---|---|
| `NumericIntPos` | 4 | 0–9, backspace, Cursor-Pfeiltasten |
| `NumericFloatNeg` | 4 | 0–9, `.`, `-`, backspace, Cursor-Pfeiltasten |
| `NumericListFloat` | 4 | 0–9, `.`, `;` Listentrennzeichen, backspace, Cursor-Pfeiltasten |
| `NumericListInt` | 4 | 0–9, `;` Listentrennzeichen, backspace, Cursor-Pfeiltasten |

**mm/in-Umschalttaste (a14):** `enable_unit_toggle(keyboard, inch, cb, user_data)` schaltet eine Listen-Tastatur (nur `NumericListFloat` oder `NumericListInt`) auf ein Layout mit einer `mm` / `in`-Taste neben backspace. Die Beschriftung der Taste ist die Einheit, zu der gewechselt wird (die bearbeitete Einheit steht im Titel). Beim Drücken wird die Beschriftung getauscht und anschließend `cb(inch, user_data)` aufgerufen, das den Inhalt der Textarea tauscht; die Taste fügt niemals Text ein. Die Taste ist eine Systemtaste. Nach `lv_buttonmatrix_set_ctrl_map()` werden die Systemtasten erneut markiert, da dieser Aufruf die Flags pro Taste zurücksetzt. Verwendet von `input_screen` für die Jog-Schritt-/Vorschublisten pro Einheit ([jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)).
| `AlphanumericABC` | 5 | A–Z in Großbuchstaben + `[abc]` + `[1#]`-Umschalter |
| `Alphanumericabc` | 5 | a–z in Kleinbuchstaben + `[ABC]` + `[1#]`-Umschalter |
| `AlphanumericNum` | 5 | 0–9 + Symbole + Rückkehr zu Buchstaben (merkt den letzten Buchstabenmodus) |

**Zustandsmaschine der Tastaturtypen:**

```mermaid
stateDiagram-v2
    [*] --> ABC: initial_type=AlphanumericABC
    [*] --> abc: initial_type=Alphanumericabc
    [*] --> Num: initial_type=AlphanumericNum
    [*] --> IntPos: initial_type=NumericIntPos
    [*] --> FloatNeg: initial_type=NumericFloatNeg
    [*] --> ListFloat: initial_type=NumericListFloat
    [*] --> ListInt: initial_type=NumericListInt

    ABC --> abc: "[abc]" gedrückt
    abc --> ABC: "[ABC]" gedrückt
    ABC --> Num: "[1#]" gedrückt\nlast_letter_mode = ABC
    abc --> Num: "[1#]" gedrückt\nlast_letter_mode = abc
    Num --> ABC: "[ABC]" gedrückt
    Num --> abc: "[abc]" gedrückt
```

**Visuelle Klassen für Buttons:**

| Klasse | Hintergrund | Textfarbe | Wann angewendet |
|---|---|---|---|
| Normales Zeichen | `ESP3D_SCREEN_BACKGROUND_COLOR` (dunkel) | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (hell) | Standardzustand |
| Systemtaste | `ESP3D_SCREEN_BACKGROUND_TEXT_COLOR` (hell) | `ESP3D_SCREEN_BACKGROUND_COLOR` (dunkel) | Backspace, Pfeiltasten, `ABC`, `abc`, `1#`, Leertaste, `;`, `mm`, `in` |
| Gedrückt (beliebig) | `ESP3D_ACCENT_SELECT_COLOR` | Hell | `LV_STATE_PRESSED` |

**Numerische Eingabevalidierung (`validate_numeric_input`) — Regeln, die nach jedem Tastendruck in dieser Reihenfolge angewendet werden:**

1. Leere Eingabe → `"0"` (außer im PIN-Modus / `allow_leading_zeros`)
2. Doppelte Dezimalpunkte entfernen (den ersten beibehalten)
3. Führendes `.` → mit `"0"` voranstellen (z. B. `"."` → `"0."`)
4. Führendes `"-."` → in `"-0."` ändern
5. Führende Nullen entfernen, außer vor einem `.` oder im PIN-Modus (z. B. `"01"` → `"1"`, `"0.5"` bleibt unverändert)
6. `"-"` allein → `"-0"`

**`finalize_numeric_input(textarea, allow_leading_zeros)` — normalisiert Sonderfälle beim Drücken von OK:**

| Eingabe | Ausgabe |
|---|---|
| `""`, `"."`, `"-."` | `"0"` |
| `"-0"`, `"-0."`, `"0."` | `"0"` |
| `"-0.000…"` (nur Nullen, negativ) | `"0"` |
| `"123."` (abschließender Dezimalpunkt) | `"123"` |
| Belieiger Wert im PIN-Modus (`allow_leading_zeros=true`) | Keine Änderung |

---

## Datenfluss: Vom Encoder-Ereignis zur Aktualisierung der Benutzeroberfläche

```mermaid
flowchart TD
    A["BSP-Encoder-ISR\n(Core 0)"] -->|"LV_EVENT_KEY\n(CONTROL_FAMILY_ENCODER)"| B

    subgraph Core1["LVGL-Task - Core 1"]
        B["RotaryBaseComponent\n::handleEncoderEvent()"]
        B -->|"Mutex sperren\nSchritte akkumulieren\nMutex freigeben"| C
        C["processAccumulatedSteps()"]
        C --> D{Aktive Komponente\nEncoder-Modus}
        D -->|"CircularMenu\nAuswahlmodus"| E["navigateToNextSection()\nBogen hervorheben + Text in der Mitte"]
        D -->|"Panel\nBearbeitungsmodus"| F["editCurrentItem()\nWerteliste durchschalten"]
        D -->|"Liste\nNavigation"| G["move_up() / move_down()\nvirtuelles Fenster verschieben"]
        E --> H["LVGL Render-Invalidierung"]
        F --> H
        G --> H
    end

    H -->|"nächster Flush-Zyklus"| I["Display-Treiber\n(SPI / RGB / I80)"]
```

---

## Lebenszyklus und Sicherheit bei der Zerstörung

Alle Komponenten verwenden ein zweistufiges Zerstörungsmuster, um Use-after-free innerhalb von LVGL-Event-Callbacks zu verhindern:

```mermaid
sequenceDiagram
    participant Screen as Elternansicht
    participant Comp as Komponente
    participant LVGL as LVGL

    Screen->>Comp: prepareForDestruction()
    Comp->>Comp: is_prepared_for_destruction_ = true
    note over Comp: Alle Event-Callbacks prüfen nun dieses Flag und kehren frühzeitig zurück
    Screen->>LVGL: cleanup_timer_cb wird ausgelöst (timersicher)
    LVGL->>Comp: ~Destructor()
    Comp->>LVGL: lv_obj_del(container)
    Comp->>Comp: Zugewiesenen Speicher freigeben\n(Abschnitte, Knoten, Elemente usw.)
```

> ⚠️ **Zerstören Sie Komponentenobjekte niemals direkt innerhalb von LVGL-Event-Callbacks.** Verwenden Sie immer einen `cleanup_timer_cb` — siehe [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) für das kanonische Muster, das von allen Ansichten verwendet wird.

Das Flag `is_valid_` schützt davor, auf teilweise konstruierte Komponenten zuzugreifen, falls der Konstruktor eine Ausnahme wirft (z. B. Allokationsfehler bei einem fragmentierten Heap).

---

## Integrationsmuster: Mehrere Komponenten auf einer Ansicht

```mermaid
graph TD
    subgraph Screen["Beispiel-CNC-Ansicht - Core 1"]
        create["create()"] --> CM["CircularMenuComponent\nHaupt-Navigationsring"]
        create --> VB["VirtualButtonsComponent\n3 physische Tasten"]
        create --> KB["customKeyboard::create()\nBei Bedarf als Eingabeoverlay angezeigt"]

        CM  -->|"on_press / on_release Callbacks"| SH["Bildschirm-Handler\nsimulate_click / releaseSection"]
        VB  -->|"on_press / on_release Callbacks"| SH2["Bildschirm-Handler\nAktion-Dispatch"]
        KB  -->|"LV_EVENT_CLICKED (buttonmatrix)"| TA["lv_textarea (verlinkt)"]

        SH  --> VAL["ESP3DValues-Aktualisierung\n(System mit Beobachtern)"]
        SH2 --> VAL
        VAL --> SUB["Empfänger-Callbacks\n→ Aktualisierung der Benutzeroberfläche bei Wertänderung"]
    end
```

---

## Querverweise

| Thema | Dokument |
|---|---|
| Übersicht zu Bildschirm-Erstellung, -Registrierung und -Navigation | [`screens_architecture.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| Sichere timerbasierte Bildschirmübergänge | [`screen_transitions_flow.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Hardware-Encoder / -Taste / -Schalter / -Potentiometer BSP | [`Input_system.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| Design-Tokens, `ThemeStyles`, `apply*`-Stilfunktionen | [`ui_style_guide.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Design-Farbtokens (`ESP3D_*`-Konstanten, 26 semantische Tokens) | [`theme_palette.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) |
| Bild- und Schriftartenressourcen, die von Komponenten geladen werden | [`development.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/development.md) |
| `UIManager`, `ESP3DXUi`, Integration des Anzeigetreibers | [`display_drivers.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/display_drivers.md) |
