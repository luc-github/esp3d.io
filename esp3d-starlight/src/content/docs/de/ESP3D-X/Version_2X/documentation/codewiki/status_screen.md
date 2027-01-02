---
title: "Statusbildschirm"
---

# Statusbildschirm

**Datei:** `main/display/cnc/screens/status_screen.cpp`  
**Namespace:** `statusScreen`  
**Modulgruppe:** `cnc_shared` → `status_screen`

---

## Übersicht

Der Statusbildschirm ist die wichtigste Betriebsansicht des CNC-Handbediengeräts. Er zeigt den Maschinenstatus in Echtzeit in drei unabhängigen Bereichen an:

| Bereich | Inhalt | Gesteuert durch |
|---|---|---|
| **Positionen** | 6-Achsen-MPos/WPos-Anzeige + Grenztaster-Anzeigen | Hardware-Schalter (oder Touch-Titelzeile) |
| **Aktionen** | 5 rotierende Unteransichten (Overrides, Eilgang, GC-Status, Spindel/Kühlmittel, Auftrag) | Hardware-Potentiometer (oder Reihe mit Symboltasten) |
| **Schaltflächen** | Physische/virtische Tasten mit zwei Verhaltensmodi | Taste 1 (wechselt Navigation ↔ Steuerung) |

Alle Inhalte werden einmalig mit **verzögertem Laden** erstellt und ein- und ausgeblendet, um den Speicherverbrauch und den Wechsel der LVGL-Objekte auf ESP32-Hardware mit begrenzten Ressourcen zu minimieren.

---

## Layout

```
┌─────────────────────────────────────┐  ← ESP3D_CIRCULAR_MENU_DIAMETER
│  [FW Status]          [Conn Status] │  ← deferred overlay components
│  ┌─────────────────────────────────┐│
│  │     MPos  /  WPos  (title)      ││  ← title strip (touch zone on touch-only)
│  ├─────────────────────────────────┤│
│  │  X  -123.456   |  -123.456      ││
│  │  Y   456.789   |   456.789      ││  ← Positions area (ESP3D_STATUS_PANEL_HEIGHT)
│  │  Z   -12.345   |   -12.345      ││
│  │  ■ ■ ■  (pin indicators)        ││
│  ├─────────────────────────────────┤│
│  │ [pot/icon bar] ──────────────── ││  ← progress bar / view selector band
│  │  ┌──────────────────────────┐   ││
│  │  │  Action view (one of 5)  │   ││  ← Actions area (lazy views)
│  │  └──────────────────────────┘   ││
│  └─────────────────────────────────┘│
│   [BTN0]        [BTN1]       [BTN2] │  ← Virtual buttons row
└─────────────────────────────────────┘
```

---

## Enumerationen

### `PositionsAreaMode`

Steuert, was im Positionsbereich angezeigt wird. Gesteuert durch den 4-Stufen-Hardware-Schalter (Positionen 0–3) oder durch Antippen des Titelstreifens in Builds mit nur Touch-Bedienung (durchschaltet 0–2; die Sperre ist beim Durchschalten per Touch ausgeschlossen).

| Wert | Enum | Schalterposition | Anzeige |
|---|---|---|---|
| `none` | 0 | — | Initiales Sentinel; noch nichts angezeigt |
| `mpos_only` | 1 | 0 | Nur MPos, große Schrift |
| `wpos_only` | 2 | 1 | Nur WPos, große Schrift |
| `mpos_and_wpos` | 3 | 2 | Beide Spalten, mittlere Schrift |
| `locked` | 4 | 3 | Wird wie `mpos_and_wpos` gerendert + UI-Sperre aktiv |

### `ButtonsAreaMode`

Wechselt durch Drücken/Losenlassen von Button 1.

| Wert | Button 0 | Button 1 | Button 2 |
|---|---|---|---|
| `navigation` | SET (Panelbearbeitung umschalten) | SWITCH (Modus durchschalten) | BACK (→ Hauptbildschirm) |
| `control` | STOP (`$X`) | SWITCH (Modus durchschalten) | PAUSE (`!`) oder RESUME (`~`), abhängig von `firmware_status` |

### `ActionAreaView`

Gesteuert durch das Potentiometer (0–100 %, gemappt in einem sich wiederholenden Zyklus von 50 Einheiten, 10 Einheiten pro Ansicht). Builds mit nur Touch-Bedienung verwenden stattdessen eine Zeile/Spalte mit 5 Symbol-Schaltflächen.

| Wert | Index | Poti-Bereich | Inhalt |
|---|---|---|---|
| `overrides` | 0 | 0–9 % | Override-Schaltflächen für Vorschub + Spindel + Reset |
| `rapid_gcodes` | 1 | 10–19 % | Rapid-Override (25 / 50 / 100 %) |
| `gc_status` | 2 | 20–29 % | G5X / G2X-Button (`G54` über `G21`, öffnet die GC-Statusansicht), Vorschub, Spindeldrehzahl |
| `spindle_coolant` | 3 | 30–39 % | M3/M4/M5 (Spindel) + M7/M8/M9 (Kühlmittel) |
| `job_status` | 4 | 40–49 % | Aufgabenstatus-Beschriftung + Fortschrittsbalken der Aufgabe + Pufferbalken des Planers |
| `none` | 255 | — | Keine Ansicht aktiv (Sentinel vor der Initialisierung) |

---

## Zustandsvariablen

### Kernzustand des Modus

| Variable | Typ | Beschreibung |
|---|---|---|
| `current_positions_mode` | `PositionsAreaMode` | Aktiver Anzeigemodus für Positionen |
| `current_buttons_mode` | `ButtonsAreaMode` | Aktiver Verhaltensmodus der Buttons |
| `current_action_view` | `ActionAreaView` | Aktive Unteransicht des Aktionsbereichs |
| `axis_count` | `uint32_t` | Aktive Achsenanzahl (1–6, aus `ESP3DValuesIndex::axis_count`) |
| `potentiometer_value` | `int32_t` | Letzter bekannter Potentiometerwert (0–100) |
| `action_area_enabled` | `bool` | Ob die Aktionspunkte aktiviert sind (false = gesperrt oder getrennt) |
| `lock_state_on_entry` | `bool` | Benutzer-Sperrzustand, erfasst beim Betreten des Bildschirms; wird wiederhergestellt, wenn Schalterposition 3 verlassen wird |

### Zustand für Preset / Wiederaufnahme

| Variable | Typ | Beschreibung |
|---|---|---|
| `preset_action_view_` | `int8_t` | Vorkonfigurierte Ansicht, die bei `create()` angezeigt wird (−1 = Potentiometer entscheidet) |
| `preset_buttons_mode_` | `int8_t` | Vorkonfigurierter Button-Modus bei `create()` (−1 = navigation) |
| `potentiometer_shift_` | `int32_t` | Berechneter Einheitenversatz, der auf Potentiometer-Messwerte angewendet wird, wenn eine vorkonfigurierte Ansicht aktiv ist |
| `resume_action_view_` | `int8_t` | Ansicht, die wiederhergestellt wird, wenn von einer Eingabe-/MessageBox-Ansicht zurückgekehrt wird; wird **nicht** von `prepareForDestruction()` zurückgesetzt, sodass sie den Destroy/Recreate-Zyklus übersteht |

### Zustand der Anzeigooptimierung

| Variable | Beschreibung |
|---|---|
| `last_wpos_display_update_ms` / `last_mpos_display_update_ms` | Getrennte Drosselzeitstempel für die WPos- und MPos-Gruppen (mindestens 250 ms) |
| `wpos_update_pending` / `mpos_update_pending` | Flush-Flags: werden gesetzt, wenn eine Gruppe gedrosselt wird; gelöscht durch den Flush-Timer |
| `position_flush_timer` | 300-ms-One-Shot-Timer, der ausstehende Positionsaktualisierungen abarbeitet |
| `last_planner_display_update_ms` | Drosselzeitstempel für den Pufferbalken des Planers (mindestens 500 ms) |
| `last_known_pin_states[8]` | Zuletzt gesehener Pin-Status-String; überspringt LVGL-Style-Aufrufe, wenn er sich nicht geändert hat |

---

## Wichtige Datenstrukturen

### `InputScreenContext`

Enthält die Strings und den Bereich für die numerische Eingabeansicht (Vorschub, Spindeldrehzahl). Die Verwendung eines Structs vermeidet mehrere heap-allokierte `std::string`-Temporaries in häufig durchlaufenen Pfaden.

```cpp
struct InputScreenContext {
    std::string title_buffer;
    std::string value_buffer;
    std::string unit_buffer;
    int32_t min_value;
    int32_t max_value;
};
```

### `ViewItemMapping`

Bildet ein `ActionAreaView` auf die zugehörigen Panel-Item-IDs ab; wird von `enableView()` und `enableAllActionItems()` verwendet, um Panel-Items gebündelt zu aktivieren bzw. zu deaktivieren, ohne view-spezifische `switch`-Anweisungen.

```cpp
struct ViewItemMapping {
    ActionAreaView view;
    int32_t *item_ids;
    size_t item_count;
};
```

---

## Lebenszyklus des Bildschirms

```mermaid
flowchart TD
    A["setInitialState() (optional)"] --> B["create()"]
    B --> C["createScreenContainer()"]
    C --> D["createPositionTitles()"]
    D --> E["createContainersAndProgressBar()"]
    E --> F["createPanelComponent()"]
    F --> G["createPositionsContentsArea()"]
    G --> H["createActionAreaViews()"]
    H --> I["initializeEventHandlers()"]
    I --> J["performInitialSetup()"]
    J --> K["createDeferredComponents() ← 100-ms-Timer"]
    K --> L[["Bildschirm aktiv"]]
    L --> M["Benutzerinteraktion / Wertaktualisierungen"]
    M --> N{"Bildschirm verlassen?"}
    N -- "Button 2 / msg-box / Eingabe" --> O["prepareForDestruction()"]
    O --> P["cleanup_timer_cb() → transition_timer_cb()"]
    P --> Q["onScreenDestroy() - LV_EVENT_DELETE"]
    Q --> R["Komponenten löschen, statische Variablen zurücksetzen"]
```

### `create()` — Einstiegspunkt

1. Setzt alle Zustände der Übergangssicherung zurück.
2. Erstellt `GenericScreen` (Container, virtuelle Buttons, Bildschirmobjekt).
3. Erstellt die Titel-Labels (`MPos` / `WPos` / dual).
4. Erstellt die Container für den Positionsbereich und den Aktionsbereich sowie die Potentiometer-Fortschrittsleiste / die Icon-Reihe.
5. Erstellt `PanelComponent` (Navigation durch fokussierbare Items).
6. Ruft `createPositionsContentsArea()` auf — initialisiert die Label-Zeigerarrays auf `nullptr`; die eigentlichen Labels werden verzögert erstellt.
7. Ruft `createActionAreaViews()` auf — registriert die View-Container, füllt sie jedoch nicht; die Views werden verzögert erstellt.
8. `initializeEventHandlers()` — registriert die LVGL-Events für Schalter, Potentiometer und Encoder; registriert sich für alle `ESP3DValues`.
9. `performInitialSetup()` — liest die anfängliche Achsenzahl sowie die Potentiometer- und Schalterstellungen, wendet vorhandene `preset_action_view_` / `preset_buttons_mode_` an, ruft `showPositionsMode()` und das erste `showActionView()` auf.
10. `createDeferredComponents()` — plant einen Timer mit 100 ms, der `FirmwareStatusComponent` und `ConnectionStatusComponent` erstellt.
11. Registriert `onScreenDestroy` bei `LV_EVENT_DELETE`.
12. Wendet die Anzeigerotation an.

### `prepareForDestruction()`

Wird einmal aufgerufen, bevor der LVGL-Objektbaum gelöscht wird. Absicherung über die Flags `cleanup_executed_` / `is_prepared_for_destruction_`.

- Setzt `preset_action_view_`, `preset_buttons_mode_`, `potentiometer_shift_`, `last_active_override_item_id_` zurück.
- Entfernt die LVGL-Event-Callbacks vom aktiven Bildschirm.
- Ruft `prepareForDestruction()` auf `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent` und `GenericScreen` auf.
- Hebt alle Registrierungen für `ESP3DValues` auf.
- Löscht `position_flush_timer` und `deferred_components_timer`, falls sie noch aktiv sind.

### `onScreenDestroy()` — `LV_EVENT_DELETE`

Notfall-Bereinigung, falls `prepareForDestruction()` noch nicht aufgerufen wurde. Danach:

- Löscht `panel_component`, `firmware_status_component`, `connection_status_component`.
- Deregistriert den Bildschirm von `UIManager`.
- Löscht `status_screen_obj_instance`.
- Setzt alle statischen Zeiger und Variablen auf sichere Standardwerte zurück.

---

## Verzögertes Laden — Positionsbereich

Labels werden **nicht** beim Konstruieren des Bildschirms erstellt. `createPositionsContentsArea()` setzt nur die Zeigerarrays auf null. `showPositionsMode()` erstellt beim ersten Aufruf genau die Label-Objekte, die für den angeforderten Modus benötigt werden, und verwendet sie bei den folgenden Aufrufen erneut.

```mermaid
flowchart LR
    SM["showPositionsMode(mode)"]
    SM --> HideOld["Alle vorhandenen Labels ausblenden"]
    HideOld --> UpdateTitles["Update title strip\n(single ↔ dual)"]
    UpdateTitles --> SetMode["current_positions_mode = mode"]
    SetMode --> Loop["Für jede aktive Achse"]
    Loop --> Check{"Label vorhanden?"}
    Check -- Nein --> Create["lv_label_create()\napplyLabelStyle()"]
    Create --> Show["Position setzen + anzeigen"]
    Check -- Ja --> Show
    Show --> PinCheck{"Pin-Anzeige vorhanden?"}
    PinCheck -- Nein --> CreatePin["lv_obj_create()\napplyPinIndicatorStyle()"]
    CreatePin --> ShowPin["Position setzen + anzeigen"]
    PinCheck -- Ja --> ShowPin
    ShowPin --> NextAxis["Nächste Achse"]
```

### Beschriftungsätze für Dual- und Einzelmodus

| Modus | Beschriftung der Achsbuchstaben | Wertbeschriftung | Zusätzlich |
|---|---|---|---|
| `mpos_only` / `wpos_only` | `axis_name_labels[i]` (große Schrift) | `position_axis_labels[i]` (große Schrift) | — |
| `mpos_and_wpos` / `locked` | `axis_name_mpos_labels[i]` (mittlere Schrift) | `position_mpos_labels[i]` + `position_wpos_labels[i]` (jeweils mittlere Schrift) | WPos-Spalte bei `ESP3D_CIRCULAR_MENU_DIAMETER/2 + ESP3D_CONTAINER_PAD` |

---

## Lazy Loading — Aktionsansichten

`showActionView()` erzeugt die LVGL-Objekte einer Ansicht erst beim ersten Aufruf und verbergen/zeigt den Container bei späteren Wechseln.

```mermaid
flowchart TD
    SV["showActionView(view)"]
    SV --> Guard{"view == current_action_view?"}
    Guard -- Ja --> Return["return (keine Aktion)"]
    Guard -- Nein --> DisableOld["enableView(old_view, false)\nAlten Container ausblenden"]
    DisableOld --> SetCurrent["current_action_view = view"]
    SetCurrent --> Lazy{"Container gefüllt?"}
    Lazy -- Nein --> CreateContainer["createViewContainer()\ncreateXxxView()"]
    CreateContainer --> EnableNew["enableView(new_view, true)\nContainer einblenden\nPanel: setFocusedItem()"]
    Lazy -- Ja --> EnableNew
    EnableNew --> ReApplyLock{"action_area_enabled == false?"}
    ReApplyLock -- Ja --> Disable["enableAllActionItems(false)"]
    ReApplyLock -- Nein --> Done["Erledigt"]
    Disable --> Done
```

## Verarbeitung von Hardware-Eingaben

### Schalter → `switch_event_cb`

Erhält `LV_EVENT_SWITCH_PRESSED` mit einem `control_event_t`, das `btn_id` (0–3) enthält.

| btn_id | PositionsAreaMode | Hinweise |
|---|---|---|
| 0 | `mpos_only` | — |
| 1 | `wpos_only` | — |
| 2 | `mpos_and_wpos` | — |
| 3 | `locked` | Erzwingt `userSetLockState(true)`; stellt `lock_state_on_entry` beim Verlassen wieder her |

Übergänge zwischen Verriegeln und Entriegeln lösen `updateActionAreaState()` aus, das alle Bedienelemente des Panels und alle virtuellen Tasten aktiviert oder deaktiviert.

### Potentiometer → `potentiometer_event_cb`

Erhält `LV_EVENT_POTENTIOMETER_CHANGED` mit `steps` (0–100). Wird über `mapPotentiometerToView()` einer Ansicht zugeordnet (wiederkehrender Zyklus von 50 Einheiten, 10 Einheiten pro Ansicht). Ruft bei einem Ansichtswechsel `showActionView()` auf; aktualisiert die Fortschrittsanzeige immer.

**Potentiometer-Emulation nur per Touch:** Eine Reihe (Hochformat) oder Spalte (Querformat) aus 5 Symboltasten (`pot_view_selector`) ersetzt die Fortschrittsleiste. Jede Taste wählt die zugehörige Ansicht direkt aus, indem sie ein `LV_EVENT_POTENTIOMETER_CHANGED`-Ereignis synthetisiert und Zwischentöne unterdrückt.

### Encoder → `encoder_event_handler`

Leitet `LV_EVENT_KEY` an `PanelComponent::handleEncoderEvent()` weiter. Ruft nach jedem Schritt `updateMCodeButtonsState()` auf, um die Farben der M-Code-Tasten mit der Fokusposition synchron zu halten.

**Encoder-Emulation nur per Touch:** Wenn `encoder_emulation_active_` true ist, sendet Taste 1 einen Schritt `+1` und Taste 2 einen Schritt `−1` über `VirtualButtonsComponent::emitEncoderStep()`. Die Reihe der Poti-Symbole wird während der Bearbeitung über `ShowEncoderControls()` ausgeblendet.

### Taste 0 — SET / STOP

| Modus | Aktion beim Loslassen |
|---|---|
| `navigation` | `PanelComponent` zwischen `PANEL_NAVIGATION_MODE` und `PANEL_EDITING_MODE` umschalten; Encoder-Steuerung ein-/ausblenden |
| `control` | `$X` senden (Alarm entsperren) |

### Taste 1 — SWITCH (immer)

Drücken/Loslassen: `current_buttons_mode` modulo 2 weiterschalten, `updateButtonsArea()` aufrufen. Im Touch-Encoder-Emulationsmodus: Drücken sendet einen Encoder-Schritt `+1`.

### Taste 2 — BACK / PAUSE-RESUME

| Modus | Aktion beim Loslassen |
|---|---|
| `navigation` | Zu `RETURN_SCREEN` (Hauptansicht) über das Makro `ESP3D_TRANSITION_START` navigieren |
| `control` | Wenn `firmware_status` mit `"HOLD"` beginnt: `GRBL_RT_CYCLE_START` senden; sonst `GRBL_RT_FEED_HOLD` mit hoher Priorität senden |

---

## Panel-Ereignisse — `onPanelEvent`

`PanelComponent` stellt vier Callback-Typen bereit:

| Typ | Bedeutung | Typische Aktion |
|---|---|---|
| `ON_FOCUS` | Der Encoder hat den Fokus auf dieses Element verschoben | Vorheriges Element deaktivieren, Panel in den `NAVIGATION_MODE` zurückversetzen, `ShowEncoderControls(false)` aufrufen |
| `ON_ACTIVE` | Element hat den Bearbeitungsmodus betreten | Taste hervorheben, `ShowEncoderControls(true)` aufrufen (Overrides, WCS) oder G-Code sofort senden (Rapid, M-Codes, Reset-Tasten) |
| `ON_CHANGE` | Encoder-Schritt im Bearbeitungsmodus | Realtime-G-Code-Byte senden (Schritt für Vorschub-/Spindel-Override, Vorschau-Aktualisierung der WCS) |
| `ON_STANDBY` | Element hat den Bearbeitungsmodus verlassen | Taste deaktivieren, `ShowEncoderControls(false)` aufrufen, das finale WCS-Kommando senden, wenn es sich geändert hat |

### WCS / Einheit: die GC-Status-Ansicht (a14)

Der WCS-Selektor wurde aus der Statusansicht entfernt. Die G5X / G2X-Taste der `gc_status`-Ansicht (zwei Zeilen: aktive WCS über der Arbeitseinheit, zum Beispiel `G54` / `G21`, über die linke Spalte) öffnet die **GC-Status-Ansicht** (`gcStateScreen`, `main/display/cnc/screens/gc_state_screen.cpp/.h`, Ansichtstyp `gc_state`). Die Taste bleibt erreichbar, selbst wenn die Ansicht sonst deaktiviert ist, da die Ansicht ihre eigenen Bearbeitungen absichert. UX-Ablauf: [gc_state_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/gc_state_screen.md).

GC-Status-Ansicht:

- Zeigt den Parser-Statusbericht (`[GC:…]`, Wert `parser_state`) schreibgeschützt an.
- **G5X-Taste:** Wird wie das alte WCS-Element der Statusansicht bearbeitet: aktivieren → Encoder / Pfeiltasten schalten zwischen G54…G59 (`nextWcs()`, umlaufend; ein erweiterter Wert `G59.x` oder ein unbekannter Wert beginnt bei G54 / G59 erneut) → beim Deaktivieren wird er gesendet, nur wenn er sich geändert hat und noch zulässig ist. Die Taste zeigt die WCS an, die sie senden wird (bei aktiver G54 → `G55`).
- **Einheitentaste:** Schaltet die Arbeitseinheit **und** die Berichtseinheit gemeinsam, ohne Bestätigung: mm = `G21` + `$13=0` (`$report_inches=false` bei FluidNC), in = `G20` + `$13=1` (`$report_inches=true`); maßgeblich ist die Berichtseinheit, nicht G20/G21. Die Berichtseinheit wird danach wieder ausgelesen. Die Einstellung bleibt bei grbl / grblHAL erhalten (`$13` im EEPROM), bei FluidNC nur im RAM. Die Taste zeigt die andere Berichtseinheit an.
- Beide Tasten sind nur aktiv, wenn die Maschine im Zustand Idle ist, verbunden (außer bei `NO_CONNECTION_LOCK`), entsperrt ist und kein Job läuft oder pausiert ist (`canChangeModalState()`, geteilt mit der WCS-Taste der Jog-Ansicht).
- `sendModalCommand(cmd)` sendet das modale Kommando und fragt danach erneut den Parser-Status ab (`$G`), wo die Firmware `[GC:]` nicht selbst sendet (FluidNC tut es); bei einem Fehler gibt sie einen Fehlerton aus und gibt false zurück. `unitCode(parser_state)` gibt `G20` oder `G21` zurück (letzter Treffer gewinnt, Standard `G21`).

### Positionseinheiten (`position_unit.h`, a14)

Kleine Beschriftungen `mm` / `in` stehen direkt hinter den Titeln MPos / WPos (`updatePositionUnitLabels()`): die Einheit der Positionen im Statusbericht (`report_unit`, aus `$13` / `report_inches`), **nicht** G20/G21. `positionUnitText(rotary)` (Grad für eine Drehachse) und `parserStateHasWord()` werden von der Status-, Jog-, Sonden- und Werkzeugwechsel-Ansicht geteilt, die sie auch für das Badge der aktiven WCS verwenden.

---

## Gesendete G-Code-Kommandos

| Aktion | Kommando | Priorität |
|---|---|---|
| Vorschub-Override +10 % | `GRBL_RT_FEED_INC_10` | hoch |
| Vorschub-Override −10 % | `GRBL_RT_FEED_DEC_10` | hoch |
| Vorschub-Override zurücksetzen | `GRBL_RT_FEED_100_PERCENT` | normal |
| Spindel-Override +10 % | `GRBL_RT_SPINDLE_INC_10` | hoch |
| Spindel-Override −10 % | `GRBL_RT_SPINDLE_DEC_10` | hoch |
| Spindel-Override zurücksetzen | `GRBL_RT_SPINDLE_100_PERCENT` | hoch |
| Rapid 25 % | `GRBL_RT_RAPID_25_PERCENT` | normal |
| Rapid 50 % | `GRBL_RT_RAPID_50_PERCENT` | normal |
| Rapid 100 % | `GRBL_RT_RAPID_100_PERCENT` | hoch |
| Spindel im Uhrzeigersinn | `M3` | normal |
| Spindel gegen den Uhrzeigersinn | `M4` | normal |
| Spindel aus | `M5` | normal |
| Nebelkühlung umschalten | `GRBL_RT_COOLANT_MIST_TOGGLE` | hoch |
| Flüssigkühlung umschalten | `GRBL_RT_COOLANT_FLOOD_TOGGLE` | hoch |
| Beide Kühlungen aus (M9) | Nebel-Toggle + Flüssig-Toggle | hoch × 2 |
| Statusanfrage | `GRBL_RT_STATUS_REPORT` | normal |
| Alarm entsperren | `$X` | normal |
| Feed-Hold (Pause) | `GRBL_RT_FEED_HOLD` | hoch |
| Zyklusstart (Fortsetzen) | `GRBL_RT_CYCLE_START` | normal |
| WCS-Auswahl | `G54`…`G59` (aus der GC-Status-Ansicht) | normal |
| Vorschub | `F<value>`, eingegeben und in der Arbeitseinheit angezeigt; ein unveränderter Wert wird nicht gesendet (a14) | normal |
| Spindeldrehzahl | `S<value>` | normal |
| Parser-Status aktualisieren | `$G` nach F / S (nicht bei FluidNC, das `[GC:]` bei Änderungen von S / F selbst sendet) | normal |
| STOP | die Speisung des Host-Streams stoppen, danach Soft-Reset `0x18` (leert den Planner) | hoch |

---

## Wert-Registrierungen

Alle Registrierungen werden in `initializeEventHandlers()` registriert und in `prepareForDestruction()` entfernt.

```mermaid
flowchart LR
    subgraph "ESP3DValues-Registrierungen"
        AX["axis_count"]
        BB["buffer_blocks"]
        SS["server_status"]
        PS["pin_states"]
        MX["position_mx/my/mz/ma/mb/mc"]
        WX["position_wx/wy/wz/wa/wb/wc"]
        FO["feed_override"]
        RO["rapid_override"]
        SO["spindle_override"]
        FR["feed_rate"]
        SPD["spindle_speed"]
        PAR["parser_state"]
        JS["job_status"]
        JP["job_progress"]
        FS["firmware_status"]
    end
    AX --> on_axis_count_update
    BB --> on_planner_buffer_update
    SS --> on_connection_status_update
    PS --> on_pins_state_update
    MX --> on_positions_update
    WX --> on_positions_update
    FO --> on_overrides_update
    RO --> on_overrides_update
    SO --> on_overrides_update
    FR --> on_overrides_update
    SPD --> on_overrides_update
    PAR --> on_parser_state_update
    JS --> on_job_status_update
    JP --> on_job_progress_update
    FS --> on_firmware_status_update
```

### Details zum Callback-Verhalten

| Callback | Wichtigstes Verhalten |
|---|---|
| `on_axis_count_update` | Begrenzt auf 1–6; ruft `updatePositionsAreaMode()` auf, das `showPositionsMode()` erneut ausführt |
| `on_positions_update` | **Gedrosselt**: 250 ms pro Gruppe (WPos/MPos werden getrennt verfolgt). Ausstehende Updates werden durch `position_flush_timer` abgearbeitet. Aktualisiert `lv_label_set_text()` nur für bereits sichtbare Beschriftungen; Layoutänderungen werden auf die Pfade des Modiwechsels verschoben. |
| `on_pins_state_update` | **Änderungserkennung**: vergleicht mit `last_known_pin_states`; überspringt alle LVGL-Stiloperationen, wenn die Zeichenkette identisch ist. Wird bei bis zu 10 Hz durch den CNC-Status-Poll ausgelöst; die Änderungserkennung verhindert überflüssige `lv_obj_set_style_*`-Aufrufe. |
| `on_connection_status_update` | Ordnet `"C"` → `systemSetLockState(false)` zu; jeder andere Wert → `systemSetLockState(true)`. Ruft `updateActionAreaState()` auf. |
| `on_overrides_update` | Leitet anhand von `ESP3DValuesIndex` weiter: aktualisiert den Text von `feed_override_item_id` (`F: X%`), den Text von `spindle_override_item_id` (`S: X%`), `rapid_override_label`, `feed_value_label` oder `spindle_value_label`. |
| `on_parser_state_update` | Extrahiert WCS (`extractWCS`), Vorschub (`F`-Wert) und Spindel (`S`-Wert); aktualisiert die jeweiligen Beschriftungen; ruft `updateMCodeButtonsState()` auf. |
| `on_job_status_update` | Aktualisiert den Text von `job_status_label`. |
| `on_job_progress_update` | Aktualisiert den Text von `job_progress_label` und den Wert von `job_progress_bar` mit Animation. |
| `on_planner_buffer_update` | **Gedrosselt**: 500 ms. Setzt den Wert von `planner_progress_bar`; ruft `updatePlannerProgressBarStyle()` auf, um die Leiste grün/orange/rot einzufärben (≥73 % → grün, ≥40 % → orange, <40 % → rot). |
| `on_firmware_status_update` | Wenn `current_buttons_mode == control`, ruft `updateButtonsArea()` auf, um das Symbol von Button 2 zwischen PAUSE und RESUME zu wechseln. |

---

## Aktionsbereich — Logik zum Aktivieren / Deaktivieren

```mermaid
flowchart TD
    UAA["updateActionAreaState()"]
    UAA --> L1{"ui_manager.getLockState()?"}
    L1 -- Ja --> Disable
    L1 -- Nein --> L2{"server_status == 'C'?\n(übersprungen, wenn NO_CONNECTION_LOCK)"}
    L2 -- Nein --> Disable
    L2 -- Ja --> Enable
    Disable["should_enable = false"]
    Enable["should_enable = true"]
    Disable --> Changed{"action_area_enabled geändert?"}
    Enable --> Changed
    Changed -- Nein --> NoOp["keine Aktion"]
    Changed -- Ja --> Apply["enableAllActionItems(should_enable)"]
    Apply --> PanelItems["panel_component->disableItem() für alle Elemente der Ansicht"]
    Apply --> VButtons["VirtualButtonsComponent: Buttons mit enabled-Flag aktualisieren"]
    Apply --> LVState["lv_obj_add/clear_state(LV_STATE_DISABLED) für die Aktionsschaltflächen"]
```

Die Taste G5X / G2X wird nach dem gebündelten Deaktivieren immer wieder aktiviert: Sie öffnet nur die Ansicht für den GC-Zustand, deren Änderungen dort abgesichert sind.

**Kontextabhängige Regeln für Tasten (a14):**

- OK (SET): deaktiviert in der Job-Statusansicht (dort gibt es kein bearbeitbares Element); der Bearbeitungsmodus wird zuerst verlassen, damit der Benutzer ihn immer beenden kann.
- STOP: nur aktiviert, solange die Maschine sich bewegt oder hält oder ein Job gestreamt wird (ein per Host gestreamter Job kann zwischen den Statusmeldungen liegen, während die Firmware weiterhin IDLE meldet); es hängt auch vom Jobstatus ab.
- PAUSE / RESUME: Vorschub-Hold in RUN / JOG, Zyklenstart in HOLD.
- Das Aktivieren gilt nur für die sichtbare Ansicht: versteckte Ansichten bleiben deaktiviert, sonst würde der Encoder zu unsichtbaren Elementen navigieren. Wenn das Deaktivieren den Fokus aus dem Panel nimmt, wird er an das erste aktivierte Element der sichtbaren Ansicht zurückgegeben.
- Die Tabellen Ansicht → Element-ID werden pro Instanz zurückgesetzt (veraltete IDs könnten auf die Panel-Elemente der nächsten Instanz zeigen).

**Vorschub- und Spindelanzeige (a14):** F wird eingegeben und in der Arbeitseinheit (G20/G21) angezeigt, genau wie die Jog-Vorschübe; das F in `[GC:]` wird für die Anzeige umgerechnet, wenn die Firmware es in einer anderen Einheit meldet (FluidNC meldet immer mm/min: `F254` für `F10` in G20). Das Bestätigen eines unveränderten (ggf. gerundeten) Werts sendet nichts, sodass der programmierte Vorschub niemals verändert wird. `r` = real (Statusmeldung `FS:`), `s` = gesetzt (Parser-Status).

**Wiederherstellen von Ansicht und Fokus (a14):** Beim Wechsel in ein Eingabe- oder Meldungsfeld werden die aktuelle Ansicht und das fokussierte Element gemerkt (Element-IDs ändern sich beim Neuerstellen); beide werden am Ende von `create()` wiederhergestellt.

---

## Farben der M-Code-Tasten

Die Ansicht 3 (`spindle_coolant`) zeigt die Tasten M3/M4/M5 und M7/M8/M9. Ihre Hintergrundfarbe spiegelt den aktuellen Maschinenzustand wider, der aus `ESP3DValuesIndex::parser_state` mittels `esp3dGcodeHandler.parseMCodes()` geparst wird.

| Status | Hintergrund | Symbolfarbe |
|---|---|---|
| Aktiv | `ESP3D_ACCENT_ACTIVE_COLOR` | Token `text_on_active` |
| Inaktiv | `ESP3D_SCREEN_BACKGROUND_COLOR` | Token `text_primary` |

Standardregeln, wenn der Parser-Status mehrdeutig ist:
- Kein Spindel-M-Code gemeldet → M5 wird als aktiv angezeigt.
- Kein Kühlmittel-M-Code gemeldet → M9 wird als aktiv angezeigt.
- M7 und M8 können koexistieren; M9 schließt beide aus.

`updateMCodeButtonsState()` wird aus `on_parser_state_update`, `encoder_event_handler`, `showActionView()` und `enableAllActionItems()` aufgerufen.

---

## Details zum Potentiometer-Mapping

```
pot_value (0–100)
     ↓
If preset_action_view_ != -1:
    pot_value += potentiometer_shift_
    pot_value = ((pot_value % 50) + 50) % 50   ← wrap into 0–49
     ↓
cycle_pos = pot_value % 50
 0– 9  → overrides
10–19  → rapid_gcodes
20–29  → gc_status
30–39  → spindle_coolant
40–49  → job_status
```

`potentiometer_shift_` wird in `performInitialSetup()` wie folgt berechnet:

```
potentiometer_shift_ = (preset_action_view_ - natural_view) * 10
```

damit die physische Ruhelage des Potentiometers auf die voreingestellte Ansicht abgebildet wird, ohne dass der Benutzer den Knopf bewegen muss.

---

## Sicherheit bei Bildschirmübergängen

Bildschirmübergänge folgen der projektweiten Makrokette `ESP3D_TRANSITION_START` / `ESP3D_CLEANUP_TIMER_BODY` / `ESP3D_TRANSITION_TIMER_BODY` (siehe [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md)):

1. `cleanup_timer_cb` wird nach `ESP3D_TRANSITION_SCREEN_DELAY_MS` ausgelöst: ruft `prepareForDestruction()` auf und plant `transition_timer`.
2. `transition_timer_cb` wird nach der zweiten Verzögerung ausgelöst: ruft `createScreen()` für den Zielbildschirm auf.
3. `onScreenDestroy` wird ausgelöst, wenn LVGL den Objektbaum des alten Bildschirms zerstört.

Die Wachbedingungen `is_prepared_for_destruction_` und `cleanup_executed_` verhindern eine doppelte Bereinigung, wenn der Benutzer einen zweiten Übergang auslöst, bevor der erste Timer abläuft.

Wechselt der Bildschirm zu einer Eingabe- oder Nachrichtenbox-Ansicht, wird `resume_action_view_` auf `current_action_view` gesetzt, bevor `prepareForDestruction()` aufgerufen wird. Bei der Neuerstellung liest `performInitialSetup()` `resume_action_view_` und wandelt es in `preset_action_view_` um, damit dieselbe Ansicht automatisch wiederhergestellt wird.

---

## Verzögerte Komponentenerstellung

`createDeferredComponents()` plant einen einmaligen `lv_timer` bei `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` (100 ms), um zu erstellen:

- `FirmwareStatusComponent` — Overlay in der oberen linken Ecke; zeigt den Firmware-Status-String. Siehe [firmware_status.md](firmware_status.md).
- `ConnectionStatusComponent` — Overlay in der oberen rechten Ecke; zeigt den Transport-/Server-Status. Siehe [grbl_module_connection_status.md](grbl_module_connection_status.md).

Der Timer-Handle wird in `deferred_components_timer` gespeichert, damit `prepareForDestruction()` ihn abbrechen kann, wenn der Bildschirm zerstört wird, bevor er abläuft (z. B. bei schneller Navigation).

---

## Öffentliche API

### `setInitialState(ActionView view, ButtonsMode buttons_mode)`

Konfiguriert die Ansicht und den Button-Modus vor, die `create()` anwenden wird. Muss vor `create()` aufgerufen werden. Übergeben Sie −1 an einen der beiden Parameter, um die Standardwerte zu verwenden (potentiometergesteuerte Ansicht, Navigationsmodus).

| Parameter | Typ | Standard | Beschreibung |
|---|---|---|---|
| `view` | `ActionView` (wird `ActionAreaView` zugeordnet) | −1 | Anzuzeigende Ansicht beim Betreten des Bildschirms |
| `buttons_mode` | `ButtonsMode` (wird `ButtonsAreaMode` zugeordnet) | −1 | Button-Modus beim Betreten |

Wird von `main_screen.cpp` aufgerufen, wenn der Statusbildschirm aus einem bestimmten Kontext gestartet wird (z. B. laufender Job → Ansicht `job_status` im Modus `control`).

### `create()`

Erstellt und aktiviert den Statusbildschirm. Löst bei kritischen Allokationsfehlern (Bildschirmcontainer, Panel-Komponente) `std::runtime_error` aus. Nicht kritische Fehler (Firmware-/Verbindungsstatus-Komponenten) werden protokolliert, brechen die Erstellung jedoch nicht ab.

---

## Auflösung der Achsbuchstaben

`axisLetterAt(uint32_t i)` ermittelt den Anzeigebuchstaben für den Achsenindex `i`:

1. Liest `ESP3DValuesIndex::axis_names` (befüllt aus der UVW-Antwort auf `$376` von grblHAL).
2. Fällt auf `"XYZABC"` zurück, falls nicht gesetzt (FluidNC, grblHAL ≤3 Achsen).

Die Zuordnung des Pin-Status in `updatePinsStates()` verwendet ebenfalls `axisLetterAt()`, um grblHAL-`|Pn:`-Meldungen korrekt den umbenannten UVW-Achsen zuzuordnen.

---

## Bedingte Kompilierung

| Feature-Flag | Bei AUS | Bei EIN |
|---|---|---|
| `ESP3D_HARDWARE_ENCODER_FEATURE` | Kein physischer Encoder; Encoder-Emulation über Button 1/2 beim Bearbeiten | Physische Encoder-Ereignisse werden über `encoder_event_handler` geleitet |
| `ESP3D_HARDWARE_POTENTIOMETER_FEATURE` | Kein physisches Potentiometer; 5 Symbolbuttons ersetzen die Fortschrittsleiste zur Ansichtsauswahl | Die `steps` des Potentiometers steuern `mapPotentiometerToView()` + Fortschrittsleiste |
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Kein physischer Schalter; die Titelleiste wird zu einem Touch-Button, der `mpos_only` → `wpos_only` → `mpos_and_wpos` durchschaltet | Der 4-Stufen-Schalter steuert `PositionsAreaMode` direkt |
| `ESP3D_NO_CONNECTION_LOCK_FEATURE` | `on_connection_status_update` sperrt den Aktionsbereich bei getrennter Verbindung | Der Zustand des Aktionsbereichs ist unabhängig vom Verbindungsstatus |

---

## LVGL-Leistungsbeschränkungen

Entsprechend den projektweiten LVGL-Vorgaben (single-threaded auf Core 1):

| Technik | Wo angewendet |
|---|---|
| **Gedrosselte Callbacks** | `on_positions_update` (250 ms, separate Zeitstempel für WPos/MPos); `on_planner_buffer_update` (500 ms) |
| **Flush-Timer** | `position_flush_timer` (300 ms, einmalig) verarbeitet die gedrosselten, noch ausstehenden Positionsaktualisierungen |
| **Änderungserkennung** | `on_pins_state_update` — überspringt alle `lv_obj_set_style_*`-Aufrufe, wenn der Pin-String identisch ist |
| **Verzögerte Objekterstellung** | Positionsbeschriftungen und Container der Aktionsansicht werden erst bei der ersten Verwendung erstellt |
| **Ein-/Ausblenden statt Erstellen/Löschen** | Alle Positions-Label-Sätze und alle 5 Ansicht-Container werden bei Modus-/Ansichtswechsel ausgeblendet und nicht zerstört |
| **Verzögerte schwere Komponenten** | `FirmwareStatusComponent` und `ConnectionStatusComponent` werden 100 ms nach der Bildschirmerstellung erstellt |
| **Soundunterdrückung** | `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` umhüllt Ansichtswechsel-Sequenzen, die sonst mehrere überschneidende Pieptöne auslösen würden |

---

## Abhängigkeiten

| Komponente | Rolle | Referenz |
|---|---|---|
| `GenericScreen` | Basis-Bildschirmcontainer + virtuelle Buttons | [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| `PanelComponent` | Navigation fokussierbarer Elemente + Encoder-Weiterleitung | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `FirmwareStatusComponent` | Status-Overlay oben links | [firmware_status.md](firmware_status.md) |
| `ConnectionStatusComponent` | Verbindungs-Overlay oben rechts | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| `VirtualButtonsComponent` | Verwaltung physischer/virtueller Buttons + Schalter-/Potentiometer-Emulation | [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) |
| `inputScreen` | Modale Zahlen-/Texteingabe (Vorschub, Spindeldrehzahl) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `messageBoxScreen` | Modale Info-/Bestätigungsanzeige (GC-Info) | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DValues` / `esp3dXValues` | Observable-System — alle CNC-Statusdaten | [connection_management.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/connection_management.md) |
| `esp3dGcodeHandler` | G-Code-Versand + Parser-Helfer (`parseMCodes`, `extractValue`, `extractWCS`) | [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) |
| `UIManager` / `ui_manager` | Design-Tokens, Sperrzustand, Bildschirmregistrierung | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |
| `ESP3DTranslationService` | Übersetzung von Beschriftungen | [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) |


## Designdokumente (Repository)

- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/status_screen.md)
- [status_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/status_screen.md)
