---
title: "Screen Base Infrastructure"
---

# Screen Base Infrastructure

## Einführung

Das Modul `screen_base_infrastructure` definiert die drei Basisklassen, auf denen jeder LVGL-
Bildschirm im ESP3D-TFT-UI-System aufgebaut ist:

| Klasse | Header | Rolle |
|---|---|---|
| `GenericScreen` | `main/display/screens/generic_screen.h` | Wurzelbasis — LVGL-Bildschirm + drehbarer Container + virtuelle Tastenleiste |
| `CircularMenuScreen` | `main/display/screens/circular_menu_screen.h` | Erweitert `GenericScreen` um eine radiale Abschnittsauswahl-Komponente |
| `ListMenuScreen` | `main/display/screens/list_menu_screen.h` | Erweitert `GenericScreen` um eine scrollbare Listen-Navigationskomponente |

Alle konkreten Bildschirme des Projekts erben von einer dieser drei Klassen. Die Infrastruktur
übernimmt die Eigentümerschaft der LVGL-Objekte, die Rotierung der Ausrichtung, Design- und
Sprach-Callbacks, die Verwaltung virtueller Tasten, die sichere zweiphasige Zerstörung und die
Absicherung von Übergängen — sodass einzelne Bildschirme nur ihre eigene Inhaltslogik
implementieren.

---

## Architekturübersicht

### Klassenhierarchie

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

### Position des Moduls im UI-Framework

Dieses Modul liegt am strukturellen Ende von `UI_Framework_&_Screens`. Alle anderen Bildschirmmodule
hängen in der Hierarchie von ihm ab; nichts in diesem Modul hängt von einem konkreten Bildschirm ab.

```mermaid
graph TD
    UI[UI-Framework und Ansichten]
    UC[ui_core\nUIManager · Ressourcen · Snapshot]
    COMP[ui_components\nVirtualButtonsComponent\nCircularMenuComponent · ListMenuComponent]
    CS[common_screens]
    SBI["screen_base_infrastructure ← dieses Modul"]
    MODAL[modal_dialog_screens]
    NET[network_scan_screens]
    SET[settings_selection_screens]
    CONN[connection_status_screen]
    SYS[system_lifecycle_screens]
    CNC[cnc_shared]
    FW[Firmware-Module\nfluidnc · grbl · grblhal]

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

    SBI -.->|Basis für| MODAL
    SBI -.->|Basis für| NET
    SBI -.->|Basis für| SET
    SBI -.->|Basis für| CONN
    SBI -.->|Basis für| SYS
    SBI -.->|Basis für| CNC
    SBI -.->|Basis für| FW

    style SBI fill:#d4edda,stroke:#155724
```

### Übersicht der Komponenten-Zuordnung

```mermaid
graph LR
    GS[GenericScreen] -->|erstellt & besitzt| SCR[lv_obj_t screen_]
    GS -->|erstellt & besitzt| CNT[lv_obj_t container_]
    GS -->|erstellt & besitzt| VBC[VirtualButtonsComponent]

    CMS[CircularMenuScreen] -->|vererbt| GS
    CMS -->|erstellt & besitzt| CMC[CircularMenuComponent]

    LMS[ListMenuScreen] -->|vererbt| GS
    LMS -->|erstellt & besitzt| LMC[ListMenuComponent]

    CMC -->|implementiert| RBC[RotaryBaseComponent]
    LMC -->|implementiert| RBC
```

---

## GenericScreen

**Datei:** `main/display/screens/generic_screen.h`

### Zweck

`GenericScreen` besitzt die drei grundlegenden LVGL-Objekte, die jeder Bildschirm benötigt:

- **`screen_`** — das Wurzel-LVGL-Bildschirmobjekt, das im Konstruktor durch `lv_screen_load` geladen
  wird (ohne Animation) und anschließend den vorherigen Bildschirm synchron löscht.
- **`container_`** — ein untergeordneter Container über die gesamte Bildschirmfläche, der den
  eigentlichen Inhalt des Bildschirms hält und das Objekt ist, das gedreht wird, wenn sich die
  Ausrichtung ändert.
- **`virtual_buttons_`** — eine `VirtualButtonsComponent`, die die Reihe der Hardware-Tasten rendert
  (oder die Hardware-Steuerung in Builds ohne Touch simuliert) und die `on_press`/`on_release`-Callbacks
  an den besitzenden Bildschirm weiterleitet.

Bei der Konstruktion registriert die Klasse den Bildschirm außerdem beim `UIManager` und registriert
sich über die Callback-Infrastruktur des Managers für Benachrichtigungen über Änderungen der
Ausrichtung, des Designs und der Sprache.

### Konstruktor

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

- `parent` ist `nullptr` für einen Bildschirm der obersten Ebene; ein Wert ungleich `nullptr` bettet den
  Bildschirm als untergeordnetes Widget ein (selten).
- `host_screen` ist der Enum-Wert `ESP3DScreenType`, der diesen Bildschirm gegenüber
  `UIManager::registerScreen` / `UIManager::getScreen` identifiziert.
- `configs` muss ein Array aus genau `BUTTONS_NB` Deskriptoren vom Typ `virtual_button_conf_t` sein. Jeder
  Deskriptor enthält das Symbolbild, den Zustand aktiviert/deaktiviert, die Flag für die
  Sperr-Empfindlichkeit sowie die Callback-Pointer `on_press`/`on_release`.
- `angle` ist in Zehntelgraden (0, 900, 1800, 2700) und entspricht `UIManager::getOrientationAngle`.

Nach der Konstruktion `isValid()` prüfen, bevor das Objekt verwendet wird — eine fehlgeschlagene LVGL-
Allokation lässt das Objekt in einem ungültigen Zustand zurück.

### Öffentliche Schnittstelle

| Methode | Beschreibung |
|---|---|
| `isValid() const` | Gibt `true` zurück, wenn alle LVGL-Objekte erfolgreich alloziert wurden. |
| `getScreen() const` | Gibt das zugrunde liegende LVGL-Objekt `lv_obj_t*` des Bildschirms zurück. |
| `getContainer() const` | Gibt den drehbaren Inhaltscontainer zurück. |
| `getVirtualButtons() const` | Gibt die im Besitz befindliche `VirtualButtonsComponent` zurück. |
| `prepareForDestruction()` | Beginnt den zweistufigen Abbau (siehe unten). |
| `showContainerFrame(bool)` | Schaltet einen Debug-Rahmen um den Container ein (Diagnosehilfe). |
| `rotateContainer(int32_t angle)` | Wendet einen neuen Drehwinkel auf `container_` an und aktualisiert die virtuellen Tasten. |
| `updateButtonsStyles()` | Überträgt die aktuellen Designfarben auf alle virtuellen Tasten. |
| `getHostScreen()` (statisch) | Gibt den `ESP3DScreenType` des aktuell geladenen Bildschirms zurück. |

Das statische Flag `transition_in_progress_` ist als `protected` deklariert und wird sowohl von den
konkreten Bildschirmen als auch von den zwei Unterklassen verwendet. Es wird am Anfang des
Konstruktors von `GenericScreen` gesetzt und am Ende geleert (Laden des Bildschirms + Löschen des
alten Bildschirms).

### Lebenszyklus und Übergangssicherheit

Bildschirme **dürfen niemals synchron innerhalb eines LVGL-Event-Callbacks zerstört werden**. Das im
gesamten Projekt verwendete sichere Muster ist:

1. Im Callback die virtuellen Tasten markieren und einen einmaligen `lv_timer` erstellen
   (`cleanup_timer_cb`, 0 ms), um den Callback-Kontext zu verlassen (`ESP3D_TRANSITION_START`).
2. In `cleanup_timer_cb` `prepareForDestruction()` aufrufen (Schutz-Flags am Bildschirm und an der
   `VirtualButtonsComponent`, Abmeldungen, gelöschte Timer, zurückgesetzte Pointer), dann einen zweiten
   einmaligen Timer erstellen (`transition_timer_cb`, 50 ms, nicht blockierend).
3. `transition_timer_cb` ruft `createScreen(target)` auf. Der Konstruktor des `GenericScreen` des neuen
   Bildschirms lädt ihn mit `lv_screen_load` (ohne Animation) und löscht anschließend den alten
   Bildschirm **synchron** (`lv_obj_del`), wodurch `onScreenDestroy()` des alten Bildschirms ausgeführt
   wird.

Dieses Zwei-Timer-Muster stellt sicher:
- Es werden keine LVGL-Callbacks an Objekten ausgeführt, die gerade gelöscht werden.
- Es werden keine Objekte mitten im Render-Zyklus zerstört.
- `transition_in_progress_` ist gesetzt, solange der Konstruktor läuft, um reentrant Übergänge zu
  unterdrücken.

Details und der Status des früheren 50-ms-`vTaskDelay` im Konstruktor:
[screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) § *Old screen deletion*.

`GenericScreen::prepareForDestruction()` ruft
`virtual_buttons_->prepareForDestruction()` auf und setzt `is_prepared_for_destruction_ = true`.
Unterklassen, die `prepareForDestruction()` überschreiben, müssen `GenericScreen::prepareForDestruction()`
(oder mindestens ihre eigenen Subkomponenten behandeln) vor dem Basisauftrag aufrufen.

### Unterstützung für die Ausrichtung

`rotateContainer(int32_t angle)` ist der einzige Einstiegspunkt für Änderung der Ausrichtung. Es:
1. wendet `lv_obj_set_style_transform_rotation` auf `container_` an.
2. ruft `virtual_buttons_->updateOrientation(angle)` auf, damit auch die Trefferbereiche der Tasten
   rotiert werden.

Der `UIManager` sendet eine Benachrichtigung über eine Änderung der Ausrichtung; der registrierte
Callback des konkreten Bildschirms ruft `rotateContainer` auf.

---

## CircularMenuScreen

**Datei:** `main/display/screens/circular_menu_screen.h`

### Zweck

`CircularMenuScreen` ergänzt gegenüber `GenericScreen` eine `CircularMenuComponent`. Sie ist die Basis
für jeden Bildschirm, der ein radiales Menü anzeigt — Abschnitte, die um eine zentrale Scheibe
angeordnet sind —, auf dem der Benutzer durch Drehen eines physischen Encoders oder durch Ziehen eines
Touch-Griffs navigiert (bei Builds nur mit Touch).

Verwendet von: `main_screen`, `settings_screen` (CNC-Varianten).

### Konstruktor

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

`menu_config` (Typ `circular_menu_conf_t`) umfasst:
- Ein Array aus `SectionData`-Deskriptoren — einer pro Tortensegment — die jeweils das Symbolbild,
  eine übersetzbare Beschriftung, den Zustand aktiviert/deaktiviert, die Empfindlichkeit der
  Sperre sowie die Callbacks `on_press`/`on_release` beschreiben.
- Geometrie-Hinweise (Außenradius, Innenradius), die beim Anordnen von Symbolen und Bögen
  verwendet werden.

### Öffentliche Schnittstelle

| Methode | Beschreibung |
|---|---|
| `getCircularMenu() const` | Gibt das im Besitz befindliche `CircularMenuComponent` zurück. |
| `showMenu()` | Delegiert an `CircularMenuComponent::showMenu()` — macht das Menü sichtbar. |
| `prepareForDestruction()` override | Ruft `circular_menu_->prepareForDestruction()` auf und danach die Basisklasse auf. |

Konkrete Bildschirme greifen auf `getCircularMenu()` zu, um:
- die Abschnittssymbole zu aktualisieren (`update_section_icon`).
- die Abschnittsfarben und Farbmodi zu aktualisieren (`update_section_color_and_mode`).
- die programmatische Abschnittsauswahl zu simulieren (`simulate_click` / `releaseSection`).
- den Encoder-Fokus auf einen bestimmten Sub-Modus-Index zu aktivieren (`enableEncoderFor`).

### Interaktion zwischen Encoder und Touch

`CircularMenuComponent` erweitert `RotaryBaseComponent`. Bei jedem Encoderereignis sammelt die Basisklasse
die Schritte mit Debounce und ruft anschließend `processEncoderStep` in `CircularMenuComponent` auf,
das `navigateToNextSection` aufruft, um den hervorgehobenen Bogen im Uhrzeigersinn oder gegen den
Uhrzeigersinn zu bewegen.

In Builds ohne Encoder (`!ESP3D_HARDWARE_ENCODER_FEATURE`) erzeugt die Komponente ein ziehbares
Handle-Objekt auf der mittleren Scheibe. Beim Ziehen wird ein absoluter Polarwinkel berechnet, über
`getSectionAtAngle` dem nächstgelegenen Torteilssegment zugeordnet und dieser Abschnitt direkt
ausgewählt — in diesem Pfad findet keine Akkumulation von Schritten statt. Beim Loslassen springt das
Handle über `updateHandlePosition` wieder zurück zum ausgewählten Abschnitt.

Der zuletzt ausgewählte Abschnitt pro `ESP3DScreenType` wird über Bildschirmwechsel hinweg im
statischen Vektor `menu_memories_` gespeichert (einfacher linearer Scan mit `screen_id` als Schlüssel).
Bei der Konstruktion stellt `determineInitialSection()` die gespeicherte Auswahl wieder her.

---

## ListMenuScreen

**Datei:** `main/display/screens/list_menu_screen.h`

### Zweck

`ListMenuScreen` fügt auf `GenericScreen` eine `ListMenuComponent` hinzu. Sie ist die Basis für alle
Ansichten, die eine scrollbare, auswählbare Liste anzeigen — Einstiegspunkte in den Einstellungen,
Sprachcodes, Baudraten, Dateinamen usw.

Verwendet von: `baudrate_screen`, `polling_screen`, `screen_timeout_screen`,
`output_selection_screen`, `languages_screen`, `files_screen` (Varianten für grbl / grblhal / fluidnc),
`macros_screen`, `settings_list_screen`, `wifi_scan_screen`, `scan_bt_screen`,
`server_scan_screen`.

### Konstruktor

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

Die Liste speichert einen **typenverschwundenen** (type-erased) Zeiger auf das Element-Array des Aufrufers und castet ihn mit `item_size`-Arithmetik zurück. Dies erlaubt der Komponente, jeden Plain-Old-Data-Elementtyp ohne Templates zu verarbeiten. Die Komponente ist nicht für die Lebensdauer von `items` verantwortlich; der besitzende Bildschirm muss das Array gültig halten.

`display_cb` erhält `(lv_obj_t* node_container, const void* item, void* list_ptr, void* user_data)`.
Implementierungen rufen Helferfunktionen im Stil von `UIManager` auf (`applyListNodeStyle`, `applyLabelStyle` usw.), um den Inhalt der Zeile darzustellen.

`click_cb` erhält `(const void* item, void* list_ptr, void* user_data)` und wird von
`ListMenuComponent` aufgerufen, wenn eine Zeile angetippt oder per Encoder-Taste bestätigt wird.

### Öffentliche Schnittstelle

| Methode | Beschreibung |
|---|---|
| `getListMenu() const` | Gibt das im Besitz befindliche `ListMenuComponent` zurück. |
| `prepareForDestruction()` override | Ruft `list_menu_->prepareForDestruction()` auf und danach die Basisklasse. |

Konkrete Bildschirme rufen `getListMenu()` auf, um:
- Programmiert zu navigieren: `move_to_index`, `move_up`, `move_down`.
- Inhalte nach einer asynchronen Datenaktualisierung neu zu laden: `updateItemList`, `refresh_visible_items`.
- Zeilen zu markieren: `tagListNodeStatusColor`, `tagListNodeNonSelectable` (über `UIManager`).
- Die optionale Aktionszone der Fußzeile zu konfigurieren: `setFooterActionZoneEnabled` (wird von
  `macros_screen` und `files_screen` verwendet, um einen touch-emulierten Schalter bereitzustellen).
- Encoder-Bewegungen für Zwecke außerhalb der Navigation abzufangen: `setEncoderInterceptCallback`
  (wird von `macros_screen` verwendet, um den Modus zum Umsortieren per Ziehen zu unterstützen).
- Den Text der Fußzeile zu aktualisieren (Symbol des aktuellen Modus): `update_footer_text`.

### Encoder- und Touch-Interaktion

`ListMenuComponent` erweitert `RotaryBaseComponent`. `processEncoderStep` bewegt die Auswahl um ein
Element nach oben (Schritt gegen den Uhrzeigersinn) oder nach unten (Schritt im Uhrzeigersinn).
Wenn die Auswahl eine der Grenzen erreicht und `needs_scrolling()` true ist, gleitet das sichtbare
Fenster so, dass das ausgewählte Element auf dem Bildschirm bleibt.

Die integrierte DOWN-Schaltfläche in der Fußzeile stellt eine Touch-Navigation bereit, die einem
Encoder-Schritt nach unten entspricht. Wenn `setFooterActionZoneEnabled` mit
`switch_cycle_count >= 2` aufgerufen wird, wird die linke Zone der Fußzeile über
`VirtualButtonsComponent::attachSwitchEmulation` als Touch-Schalter-Emulator verdrahtet, was
dieselben `LV_EVENT_SWITCH_RELEASED`-Ereignisse wie ein physischer Schalter erzeugt, ohne den
Event-Handler des verwendenden Bildschirms zu ändern.

Ein optionaler Encoder-Intercept-Callback (`setEncoderInterceptCallback`) ermöglicht es einem
Bildschirm, Encoder-Ereignisse vor der Standardnavigation zu verarbeiten — zum Beispiel, um
Elemente im Umsortiermodus nach oben oder unten zu bewegen — und `true` zurückzugeben, um das
normale Scrollen zu unterdrücken.

---

## Datenflüsse

### Ablauf der Bildschirmerstellung

```mermaid
flowchart TD
    A["Konkreter Bildschirm: create() wird aufgerufen\nz. B. baudrate_screen::create"] --> B{Welches Layout?}
    B -->|Liste| C["new ListMenuScreen(parent, host, title, items, cb…)"]
    B -->|Zirkulär| D["new CircularMenuScreen(parent, host, menu_config…)"]
    B -->|Benutzerdefiniert| E["new GenericScreen(parent, host, button_configs…)"]

    C --> F["GenericScreen-Konstruktor\nerstellt screen_ + container_\nerstellt VirtualButtonsComponent\nregistriert bei UIManager"]
    D --> F
    E --> F

    C --> G["ListMenuComponent-Konstruktor\nerstellt Titelleiste · Liste virtueller Knoten · Fußzeile"]
    D --> H["CircularMenuComponent-Konstruktor\nerstellt Bögen · Symbole · mittlere Beschriftung · Abschnitte"]

    F --> I{"isValid()?"}
    G --> I
    H --> I
    I -->|nein| J["esp3d_log_e - Abbruch"]
    I -->|ja| K["Stile anwenden · Wert-Abonnements registrieren\nAnfangsdaten laden"]
    F --> L["lv_screen_load (ohne Animation)\ndann lv_obj_del(alter Bildschirm) - synchron"]
```

### Eingabe-Routing

```mermaid
flowchart LR
    subgraph Hardware
        HW_BTN[GPIO-Tasten]
        HW_ENC[Drehgeber]
        HW_SW[Schalter / Potentiometer]
    end
    subgraph LVGL Touch
        TOUCH[Touchpanel-Ereignisse]
    end

    HW_BTN --> VBC[VirtualButtonsComponent\non_button_event]
    TOUCH --> VBC
    HW_ENC --> RBC[RotaryBaseComponent\nprocessEncoderStep]
    HW_SW --> VBC

    VBC -->|on_press / on_release| SCR_CB["Bildschirm-Callback\nz. B. onBackButtonRelease\nonOKButtonPress"]

    RBC -->|CircularMenuScreen| CMC_NAV["CircularMenuComponent\nnavigateToNextSection"]
    RBC -->|ListMenuScreen| LMC_NAV["ListMenuComponent\nmove_up / move_down"]

    CMC_NAV --> ARC["Bogen-Highlight aktualisieren\n+ Beschriftung in der Mitte"]
    LMC_NAV --> RENDER["Sichtbare\nKnotenzeilen aktualisieren"]
```

### Sichere zweistufige Zerstörung

```mermaid
sequenceDiagram
    participant CB as Ereignis-Callback
    participant Screen as AnyScreen
    participant VBC as VirtualButtonsComponent
    participant CMC_LMC as CircularMenu / ListMenu-Komponente
    participant Timer1 as cleanup_timer_cb
    participant Timer2 as transition_timer_cb
    participant LVGL

    CB->>Timer1: lv_timer_create(cleanup_timer_cb, 0 ms)

    Timer1->>Screen: prepareForDestruction()
    Screen->>CMC_LMC: prepareForDestruction()
    CMC_LMC-->>Screen: (Encoder- und Touch-Ereignisse sind jetzt blockiert)
    Screen->>VBC: prepareForDestruction()
    VBC-->>Screen: (Tastenereignisse sind jetzt blockiert)
    Screen-->>Screen: is_prepared_for_destruction_ = true
    Timer1->>Timer2: lv_timer_create(transition_timer_cb, 50 ms)

    Timer2->>LVGL: createScreen(target) → new GenericScreen
    Note over LVGL: Konstruktor: lv_screen_load(new) (ohne Animation),<br/>dann lv_obj_del(alten Bildschirm) synchron
    LVGL->>Screen: LV_EVENT_DELETE → onScreenDestroy() → Instanz löschen
```

> **Kritische Regel:** Rufen Sie `lv_obj_del()` für einen Bildschirm niemals aus einem LVGL-Event-Callback auf.
> Verschieben Sie die Ausführung immer über einen Timer. Siehe [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

### Details zur Zerstörung von CircularMenuScreen

```mermaid
sequenceDiagram
    participant CMS as CircularMenuScreen
    participant GS as GenericScreen (Basis)
    participant CMC as CircularMenuComponent
    participant VBC as VirtualButtonsComponent

    Note over CMS: prepareForDestruction() Überschreibung
    CMS->>CMC: prepareForDestruction()
    CMC-->>CMS: fertig
    CMS->>GS: GenericScreen::prepareForDestruction()
    GS->>VBC: prepareForDestruction()
    VBC-->>GS: fertig

    Note over CMS: ~CircularMenuScreen() Destruktor
    CMS->>CMC: löscht circular_menu_
    CMC->>CMC: zerstört Bögen, Symbole, Klickbereiche
    CMS->>GS: ~GenericScreen()
    GS->>VBC: delete virtual_buttons_
    GS->>GS: lv_obj_del(screen_)
```

---

## Gängige Muster

### Zweistufiger Abbau eines Bildschirms

Alle Bildschirme folgen diesem Muster; löschen Sie einen Bildschirm niemals synchron aus einem Callback:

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

Sowohl `GenericScreen` als auch jede Komponente (`VirtualButtonsComponent`, `CircularMenuComponent`,
`ListMenuComponent`) verwalten ihre eigene `is_prepared_for_destruction_`-Flag. Schutzprüfungen am
Anfang jedes Event-Handlers (`isPreparedForDestruction()`) verhindern Use-after-Free durch Events,
die in der LVGL-Event-Pipeline bereits in die Warteschlange eingereiht wurden, als der Abbau begann.

### `transition_in_progress_` (statisch)

In `GenericScreen` als `protected` deklariert und von allen konkreten Bildschirmen geteilt. Jeder
Code, der einen neuen Bildschirmübergang auslösen würde, prüft zuerst dieses Flag und bricht ab,
wenn es gesetzt ist. So werden re-entrant Übergänge verhindert, während der Konstruktor von
`GenericScreen` den neuen Bildschirm lädt und den alten löscht.

### Registrierung bei UIManager

Der Konstruktor ruft `UIManager::registerScreen(host_screen, screen_)` auf, und die Komponenten
rufen `UIManager::registerComponent(host_screen, component_type, this)` auf. Der `UIManager`
speichert diese in zwei `unordered_map`-Tabellen mit dem Schlüssel `ESP3DScreenType` bzw.
`ComponentType`. Statische Event-Handler, die die aktive Komponente erreichen müssen, verwenden
`UIManager::getComponent(...)` anstelle von rohen `this`-Pointern, die unsicher sind, sobald ein
Übergang begonnen hat.

---

## Abhängigkeiten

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

| Abhängigkeit | Rolle |
|---|---|
| `VirtualButtonsComponent` | Physische und emulierte Tastenleiste, gerendert am unteren Bildschirmrand; verwaltet von `GenericScreen`. Siehe [ui_components.md](ui_components.md). |
| `CircularMenuComponent` | Radiale Abschnittsauswahl mit Encoder- und Touch-Ziehnavigation; verwaltet von `CircularMenuScreen`. Siehe [ui_components.md](ui_components.md). |
| `ListMenuComponent` | Scrollbare Liste mit Titel, Fußzeile und Encoder-Navigation; verwaltet von `ListMenuScreen`. Siehe [ui_components.md](ui_components.md). |
| `RotaryBaseComponent` | Threadsicherer Akkumulator und Dispatcher für Encoder-Schritte; Basis beider Menükomponenten. Siehe [ui_components.md](ui_components.md). |
| `UIManager` | Globale Registrierung für aktive Ansichten und Komponenten; Quelle der Ausrichtungs-/Design-/Sprache-Callbacks. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md). |
| `ThemeStyles` | Gemeinsamer `lv_style_t`-Pool, einmal pro Design initialisiert, referenziert von allen Helfern zur Stil-Anwendung. Siehe [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md). |
| `ESP3DScreenType` | Enum zur Identifizierung jeder Ansicht; Schlüssel in den `UIManager`-Registrierungen. |
| LVGL | Gesamte Objekterstellung, Styling, Animation und Ereignisweitergabe. |
| `esp3d_log` | Strukturierte Debug- und Fehlerprotokollierung; die Makros werden in Produktions-Builds herauskompiliert. Siehe [esp3d_log_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp3d_log_guide.md). |

---

## Verwendet von

Die folgenden Modulgruppen bauen ihre konkreten Ansichten auf dieser Infrastruktur auf:

- **`modal_dialog_screens`** — `input_screen`, `message_box_screen` (verwenden `GenericScreen`
  direkt über ein eigenes Tastatur-/Modal-Layout, siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md)).
- **`network_scan_screens`** — `wifi_scan_screen`, `scan_bt_screen`, `server_scan_screen`
  (verwenden `ListMenuScreen`).
- **`settings_selection_screens`** — `baudrate_screen`, `polling_screen`,
  `screen_timeout_screen`, `output_selection_screen`, `languages_screen` (verwenden `ListMenuScreen`).
- **`connection_status_screen`** — verwendet `GenericScreen` direkt für sein reines Status-Layout.
- **`system_lifecycle_screens`** — `splash_screen`, `update_screen` (verwenden `GenericScreen`).
- **`cnc_shared`** — `main_screen` und `settings_screen` verwenden `CircularMenuScreen`;
  `jog_screen`, `status_screen`, `macros_screen` und `settings_list_screen` verwenden
  `ListMenuScreen`; siehe [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) für die CNC-Integrationsschicht.
- **`fluidnc_module`**, **`grbl_module`**, **`grblhal_module`** — firmware-spezifische Ansichten
  (`files_screen`, `probe_screen`, `change_tool_screen`), die auf `ListMenuScreen` und
  `GenericScreen` aufbauen.

---

## LVGL-Thread-Einschränkungen

> ⚠️ **LVGL läuft ausschließlich auf Core 1** (dem `tft_ui_task`). Alle `lv_obj_t*`-Operationen —
> einschließlich des Erstellens, Aktualisierens und Löschens von Ansichten — müssen auf diesem Task erfolgen.

| Regel | Begründung |
|---|---|
| `lv_obj_del()` niemals innerhalb eines Event-Callbacks aufrufen | LVGL durchläuft noch den Objektbaum; das Löschen führt zu Beschädigungen |
| Die Zerstörung immer einem `lv_timer` überlassen | Garantiert die Ausführung, nachdem der aktuelle LVGL-Dispatch-Zyklus abgeschlossen ist |
| `prepareForDestruction()` aufrufen, bevor ein Timer abläuft | Verhindert, dass laufende Callbacks auf eine teilweise zerstörte Ansicht zugreifen |
| Keine Ansichtsobjekte von Core 0 aus erstellen | Daten, die von Tasks auf Core 0 kommen, müssen über `ESP3DValues`-Registrierungen laufen, die an den LVGL-Task weitergeleitet werden |

Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für das vollständige
Thread-Modell und [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) für das maßgebliche
timer-basierte Übergangsmuster.

---

## Speicheraspekte

Dieses Modul ist für einen ESP32 mit stark begrenztem RAM ausgelegt (sogar nur ~10 KB freier
Heap im Bluetooth-Modus):

- **`GenericScreen`** allokiert eine `VirtualButtonsComponent`. Die Button-Konfigurationen
  (`virtual_button_conf_t[BUTTONS_NB]`) sind kleine Arrays mit fester Größe — kein dynamisches Wachstum.
- **`CircularMenuScreen`** allokiert eine `CircularMenuComponent`, die intern die Arrays
  `click_zones[]` und `icons[]` in der Größe der Abschnittanzahl allokiert. Verwenden Sie die
  minimal notwendige Anzahl an Abschnitten.
- **`ListMenuScreen`** allokiert eine `ListMenuComponent`, die eine **virtuell scrollende
  verkettete Liste** verwendet — nur die sichtbaren Zeilen (`visible_lines_`) werden als
  LVGL-Objekte instanziiert, unabhängig von `item_count`. Das ist entscheidend für Listen mit
  vielen Einträgen (Dateibrowser, Sprachliste usw.).
- Alle Konstruktoren setzen `is_valid_ = false` standardmäßig und setzen diesen Wert erst bei
  vollständigem Erfolg auf `true`. **Prüfen Sie `isValid()` nach der Konstruktion immer**,
  bevor Sie auf Member zugreifen.

Hinweise zur Heap-Fragmentierung finden Sie in [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md).

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) | Gesamtes Ansichtssystem: UIManager, Ansichtstypen, vollständiger Lebenszyklus |
| [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) | Maßgebliche timer-basierte sichere Übergangsmuster; Details zur Bereinigungssequenz |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `CircularMenuComponent`, `ListMenuComponent`, `RotaryBaseComponent` |
| [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) | `ThemeStyles`-Architektur, `apply*`-Funktionen, Stilübersicht pro Ansicht |
| [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) | Integration von physischem Drehgeber, Tasten, Potentiometer und Schaltern |
| [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) | Leitfaden zur Heap-Fragmentierung; Allokationsregeln für Builds mit knappem Speicher |
| [theme_palette.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/theme_palette.md) | Farb-Tokens (`ESP3D_*`-Konstanten), die von `ThemeStyles` referenziert werden |
| [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) | CNC-Integration, die Aktualisierungen der Ansichtsinhalte steuert |
