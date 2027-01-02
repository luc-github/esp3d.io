---
title: "Erstellen benutzerdefinierter UI-Komponenten"
---

# Erstellen benutzerdefinierter UI-Komponenten
Relevante Quelldateien

- [boards/pibot_pendant_v1_0/components/bsp/board_init.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/board_init.h)
- [boards/pibot_pendant_v1_0/components/bsp/control_event.h](https://github.com/luc-github/ESP3D-X/blob/main/boards/pibot_pendant_v1_0/components/bsp/control_event.h)
- [cmake/dev_tools.cmake](https://github.com/luc-github/ESP3D-X/blob/main/cmake/dev_tools.cmake)
- [components/esp3d_log/esp3d_log.c](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.c)
- [components/esp3d_log/esp3d_log.h](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/esp3d_log.h)
- [components/esp3d_log/library.json](https://github.com/luc-github/ESP3D-X/blob/main/components/esp3d_log/library.json)
- [main/display/components/panel_component.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp)
- [main/display/components/panel_component.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h)
- [main/display/screens/generic_screen.cpp](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp)
- [main/display/screens/generic_screen.h](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h)
- [sdkconfig](https://github.com/luc-github/ESP3D-X/blob/main/sdkconfig)
- [tools/fonts/Conversions.txt](https://github.com/luc-github/ESP3D-X/blob/main/tools/fonts/Conversions.txt)

## Zweck und Umfang

Dieser Leitfaden behandelt die Muster und Best Practices für das Erstellen wiederverwendbarer UI-Komponenten in der PiBot CNC Pendant-Firmware. Komponenten sind eigenständige UI-Elemente, die in mehrere Ansichten integriert werden können und für ein einheitliches Verhalten und ein einheitliches Aussehen in der gesamten Anwendung sorgen.

Dieses Dokument konzentriert sich auf die Komponentenarchitektur, das Lebenszyklusmanagement und die Integrationsmuster. Informationen zum Erstellen vollständiger Anwendungsansichten finden Sie in **11.2 Neue Ansichten hinzufügen**. Zu den Grundlagen des UI-Frameworks siehe **2.4 UI-Ebene** und **7.1 UIManager**

---

## Überblick über die Komponentenarchitektur

Die Firmware stellt mehrere Muster für das Erstellen von UI-Komponenten bereit, je nachdem, wie komplex sie sind und ob sie eine Encoder-Eingabe verarbeiten müssen. Die `PanelComponent` ist ein spezialisierter Container für interaktive Elemente, der sowohl den Navigations- als auch den Bearbeitungsmodus unterstützt.

```mermaid
flowchart LR
    subgraph subGraph2 ["Unterstützung für Komponenten"]
        UIMGR["UIManager (esp3d_ui.h) Singleton ui_manager"]
        COMPTYPE["ComponentType enum virtual_buttons circular_menu panel firmware_status"]
    end
    subgraph subGraph1 ["Wiederverwendbare Komponenten"]
        VBUTTONS["VirtualButtonsComponent (virtual_buttons_component.h) Benutzeroberfläche mit 3 Tasten"]
        CMENU["CircularMenuComponent (circular_menu_component.h) Radiales Navigationsmenü"]
        PANEL["PanelComponent (panel_component.h) Elementliste mit Bearbeitungsmodi"]
        FWSTATUS["FirmwareStatusComponent (firmware_status.h) Statusanzeige"]
    end
    subgraph subGraph0 ["Basisklassen"]
        ROTARY["RotaryBaseComponent (rotary_base_component.h) Abstrakter Encoder-Handler"]
        GENERIC["GenericScreen (generic_screen.h) Basisklasse für Bildschirm"]
    end
    ROTARY -.-> CMENU
    ROTARY -.-> PANEL
    GENERIC --> VBUTTONS
    GENERIC --> CMENU
    GENERIC --> PANEL
    VBUTTONS --> UIMGR
    CMENU --> UIMGR
    PANEL --> UIMGR
    FWSTATUS --> UIMGR
    UIMGR --> COMPTYPE
    GENERIC --> UIMGR
```

Hierarchie der Komponentenarchitektur

Quellen:

- [main/display/components/panel_component.h#56-65](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L65)
- [main/display/screens/generic_screen.h#26-54](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L26-L54)
- [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

---

## Komponententypen und ihre Rollen

| Komponententyp | Basisklasse | Zweck | Registrierung erforderlich |
| --- | --- | --- | --- |
| `VirtualButtonsComponent` | Keine | Benutzeroberfläche mit 3 Tasten und Hardware-/virtueller Eingabe | Ja |
| `CircularMenuComponent` | `RotaryBaseComponent` | Radiales Navigationsmenü mit Encoder | Ja |
| `PanelComponent` | `RotaryBaseComponent` | Raster/Liste von Elementen mit Fokus- und Bearbeitungsmodi | Ja |
| `FirmwareStatusComponent` | Keine | Statusanzeige mit Klick-Handler | Ja |
| `GenericScreen` | Keine | Basisklasse mit standardmäßigem Container und Tastenlayout | Ja |

Quellen:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#38-44](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L38-L44)

---

## Muster für den Komponenten-Lebenszyklus

Alle Komponenten folgen einem standardisierten zweiphasigen Zerstörungslebenszyklus, um eine sichere Bereinigung bei asynchronen Ereignissen und Bildschirmwechseln zu gewährleisten.

```mermaid
stateDiagram-v2
    state "Komponente verarbeitet Ereignisse, reagiert auf Encoder-Eingaben und aktualisiert die Anzeige" as Active----note
    state "Neue Ereignisse blockieren, Sicherheitsflag für Callbacks, um Race Conditions zu verhindern" as CleanupPhase----note
```

Zustandsmaschine des Komponenten-Lebenszyklus

Sources:

- [main/display/components/panel_component.cpp#65-72](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L65-L72)
- [main/display/components/panel_component.cpp#143-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L143-L150)
- [main/display/screens/generic_screen.cpp#55-60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L55-L60)

### Lebenszyklus-Flags

Jede Komponente verwaltet mehrere Flags, um ihren Zustand zu verfolgen:

| Flag | Zweck | Wird gesetzt bei |
| --- | --- | --- |
| `is_valid_` | Komponente ist einsatzbereit | Konstruktor (nach setup) [main/display/components/panel_component.cpp#58](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L58-L58) |
| `is_prepared_for_destruction_` | Destruktion eingeleitet, Events werden blockiert | `prepareForDestruction()`[main/display/components/panel_component.cpp#67](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L67-L67) |
| `transition_in_progress_` | Statisches Flag, um gleichzeitige Ansichtswechsel zu verhindern | Konstruktor von `GenericScreen` [main/display/screens/generic_screen.cpp#60](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L60-L60) |

Sources:

- [main/display/components/panel_component.h#146-150](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L146-L150)
- [main/display/screens/generic_screen.h#35-42](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.h#L35-L42)

---

## Das PanelComponent-Muster

`PanelComponent` ist eine leistungsfähige, wiederverwendbare Komponente, die in Ansichten eingesetzt wird, bei denen Elemente ausgewählt und Werte angepasst werden müssen. Sie verwaltet eine Sammlung von `PanelItem`-Objekten, die jeweils mit dem Drehgeber fokussiert oder bearbeitet werden können.

### Einheitliches Callback-System

`PanelComponent` verwendet ein `panel_callback_t`, um die übergeordnete Ansicht über Zustandsänderungen zu informieren, etwa über den Erhalt des Fokus oder über Wertaktualisierungen.

```
// panel_component.h
typedef void (*panel_callback_t)(int32_t item_id,
                                 PanelCallbackType type,
                                 const std::string &value,
                                 int32_t direction);
```

Sources:

- [main/display/components/panel_component.h#50-53](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L50-L53)
- [main/display/components/panel_component.cpp#30-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L35)

### Interaktive Elementverwaltung

Elemente werden dem Panel mit einer Liste möglicher Werte hinzugefügt. Die Komponente übernimmt das Durchschalten dieser Werte und die visuellen Aktualisierungen.

- `addItem()`: Fügt ein LVGL-Objekt der verwalteten Liste hinzu. Sie richtet Touch-Ereignisse ein und setzt Flags, wenn das Element bearbeitbar ist [main/display/components/panel_component.cpp#75-118](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L118)
- `setFocusedItem()`: Verschiebt den visuellen Fokus und das Encoder-Ziel auf eine bestimmte ID [main/display/components/panel_component.cpp#218-232](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L218-L232)
- `updateItemText()`: Ermöglicht es der übergeordneten Ansicht, den Beschriftungstext zu aktualisieren (nützlich für Übersetzungen) [main/display/components/panel_component.cpp#234-242](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L234-L242)
- `disableItem()`: Überspringt Elemente bei der Navigation und wendet `LV_STATE_DISABLED` auf das LVGL-Objekt an [main/display/components/panel_component.cpp#184-216](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L184-L216)

Sources:

- [main/display/components/panel_component.cpp#75-127](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L75-L127)
- [main/display/components/panel_component.h#70-90](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L70-L90)

---

## Erstellen einer encodergesteuerten Komponente

Komponenten, die auf die Eingaben eines Drehgebers reagieren, sollten von `RotaryBaseComponent` erben.

```mermaid
flowchart LR
    subgraph subGraph1 ["Konkrete Implementierung"]
        PANEL["PanelComponent"]
        PROCESS["processEncoderStep() override behandelt die Nav- vs. Edit-Logik"]
    end
    subgraph subGraph0 ["Vertrag von RotaryBaseComponent"]
        ABSTRACT["RotaryBaseComponent (rotary_base_component.h)"]
        PURE["rein virtuell: processEncoderStep()"]
    end
    PANEL -.-> ABSTRACT
    PANEL --> PROCESS
```

Architektur der Encoder-Komponente

Quellen:

- [main/display/components/panel_component.h#56-57](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L56-L57)
- [main/display/components/panel_component.h#159](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L159-L159)

### Implementierung von processEncoderStep

Die Implementierung muss `processEncoderStep` überschreiben, um zu definieren, wie Drehungen im Uhrzeigersinn/gegen den Uhrzeigersinn den Zustand der Komponente beeinflussen. `PanelComponent` verwendet zwei Modi: `PANEL_NAVIGATION_MODE` zum Wechseln von Elementen und `PANEL_EDITING_MODE` zum Ändern von Werten [main/display/components/panel_component.h#34-35](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L34-L35)

Quellen:

- [main/display/components/panel_component.cpp#244-290](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L244-L290)

---

## Integration mit GenericScreen

`GenericScreen` bietet eine Basis für Ansichten, die ein standardmäßiges 3-Schaltflächen-Layout am unteren Rand benötigen, das von `VirtualButtonsComponent` verwaltet wird. Er erstellt außerdem einen standardmäßigen `container_` für den Hauptinhalt der Benutzeroberfläche.

```mermaid
sequenceDiagram
    participant Screen as GenericScreen
    participant VBtn as VirtualButtonsComponent
    participant UIMgr as UIManager
    Screen->>VBtn: "new VirtualButtonsComponent(screen | configs)"
    VBtn->>UIMgr: "registerComponent(host_screen | virtual_buttons | this)"
    VBtn-->>Screen: "Instanz zurückgeben"
    Screen->>UIMgr: "registerComponent(host_screen | generic_screen | this)"
```

Integration der GenericScreen-Komponente

Quellen:

- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/screens/generic_screen.cpp#129-141](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L129-L141)

## Best Practices

### 1. Speichersicherheit (std::nothrow)

Konstruktoren sollten `std::nothrow` für dynamische Allokationen verwenden, damit nicht abgefangene Ausnahmen den LVGL-Task nicht zum Absturz bringen.

- Referenz:`GenericScreen` allokiert `virtual_buttons_` mit `std::nothrow`[main/display/screens/generic_screen.cpp#147-148](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L148)

### 2. Verwaltung des Encoder-Puffers

Wenn eine neue Komponente erstellt wird, die den Encoder verwendet, den physischen Encoder-Puffer leeren, um "Phantom"-Impulse von vorherigen Ansichten zu verhindern.

- Referenz:`VirtualButtonsComponent::resetEncoderSteps()` wird im Konstruktor von `PanelComponent` aufgerufen [main/display/components/panel_component.cpp#41-45](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L41-L45)

### 3. Reaktionsfreudige Navigation

Angemessene Debounce- und Akkumulationsgrenzen für die Encoder-Verarbeitung festlegen, damit sich die Benutzeroberfläche reaktionsschnell und dennoch stabil anfühlt.

- Referenz:`PanelComponent` setzt eine Debounce-Schwelle von 50 ms und Grenzen von -10 bis 10 [main/display/components/panel_component.cpp#48-49](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L48-L49)

### 4. Registrierung der Komponenten

Komponenten immer im Konstruktor mit `UIManager` registrieren und in `prepareForDestruction()` deregistrieren. So kann das UI-System den Lebenszyklus der Komponente korrekt verwalten.

- Referenz:Aufruf von `ui_manager.registerComponent()` in [main/display/components/panel_component.cpp#52-56](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L52-L56)

Sources:

- [main/display/components/panel_component.cpp#30-62](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.cpp#L30-L62)
- [main/display/screens/generic_screen.cpp#147-165](https://github.com/luc-github/ESP3D-X/blob/main/main/display/screens/generic_screen.cpp#L147-L165)
- [main/display/components/panel_component.h#1-20](https://github.com/luc-github/ESP3D-X/blob/main/main/display/components/panel_component.h#L1-L20)
