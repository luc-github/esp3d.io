---
title: "Makro-System"
---

# Makro-System

## Einführung

Das **Makro-System** erlaubt es dem Bediener des CNC-Handbediengeräts, häufig verwendete GCode-Dateien als Verknüpfungen mit einem einzigen Tipp zu registrieren, die *Makros* genannt werden. Sobald eine Datei als Makro markiert wurde, erscheint sie in der dafür vorgesehenen Makros-Ansicht, in der sie ausgeführt, umbenannt, neu angeordnet oder entfernt werden kann, ohne jedes Mal den gesamten Datei-Baum durchsuchen zu müssen.

Das Modul ist in zwei zusammenarbeitende Ebenen aufgeteilt:

| Ebene | Speicherort | Verantwortung |
|---|---|---|
| `macroManager` namespace | `main/display/cnc/screens/macro_manager.h/.cpp` | Verwaltung der Liste im Arbeitsspeicher + INI-Persistenz |
| `macrosScreen` namespace | `main/display/cnc/screens/macros_screen.cpp` | LVGL-Benutzeroberfläche auf Basis von `ListMenuScreen` |

Beide Ebenen werden für die drei unterstützten CNC-Firmware-Ziele geteilt (FluidNC, grbl, grblHAL).

---

## Architekturübersicht

```mermaid
graph TD
    subgraph UI["UI-Schicht (LVGL / Core 1)"]
        FS["filesScreen\n(alle 3 Firmware-Ziele)"]
        MS["macrosScreen\n(macros_screen.cpp)"]
    end

    subgraph DataLayer["Datenschicht"]
        MM["macroManager-Namespace\n(macro_manager.cpp)"]
        ME["MacroEntry\n{ full_path, description }"]
        VEC["static vector&lt;MacroEntry&gt;"]
    end

    subgraph Storage["Speicherung (LittleFS)"]
        INI["/fs/macros.ini"]
    end

    subgraph Execution["CNC-Ausführung"]
        GH["esp3dGcodeHandler\n.runMacroFile()"]
    end

    FS -- "toggleMacro(Pfad)" --> MM
    MS -- "CRUD-Abfragen" --> MM
    MM -- "besitzt" --> VEC
    VEC -- "Elementtyp" --> ME
    MM -- "loadFromFile / saveToFile" --> INI
    MS -- "onConfirmMacroRun" --> GH
```

---

## Komponentenbeschreibungen

### `MacroEntry` (Datenstruktur)

Definiert in `macro_manager.h`.

```cpp
struct MacroEntry {
    std::string full_path;    // e.g. "/jobs/start.gcode"
    std::string description;  // optional human-readable label
};
```

`full_path` ist die kanonische Kennung; `description` ist das, was die UI anzeigt (fällt auf den Dateinamen zurück, wenn es leer ist).

---

### Namespace `macroManager`

Aus Sicht des Aufrufers zustandslos: Der gesamte Zustand liegt in modulstatischen Variablen in `macro_manager.cpp`.

#### API-Kategorien

**Abfragefunktionen** — schreibgeschützt, jederzeit sicher aufrufbar:

| Funktion | Rückgabe | Beschreibung |
|---|---|---|
| `isMacro(path)` | `bool` | True, wenn der Pfad in der Liste enthalten ist |
| `getMacroCount()` | `size_t` | Anzahl der registrierten Makros |
| `getMacroAt(index)` | `const MacroEntry*` | Eintrag bei `index` oder `nullptr` |
| `getMacroList()` | `const vector<MacroEntry>&` | Referenz auf die vollständige Liste |

**Änderungsfunktionen** — setzen das Dirty-Flag, sobald sie die Liste verändern:

| Funktion | Rückgabe | Beschreibung |
|---|---|---|
| `addMacro(path, desc)` | `bool` | Hängt den Eintrag an; false, wenn er bereits vorhanden ist oder die Liste voll ist |
| `removeMacro(path)` | `bool` | Entfernt nach Pfad; false, wenn nicht gefunden |
| `updateDescription(path, desc)` | `bool` | Bearbeitet die Beschreibung an Ort und Stelle |
| `moveMacro(from, to)` | `bool` | Ordnet nach Indizes neu an |
| `toggleMacro(path)` | `bool` | Hinzufügen, wenn nicht vorhanden, Entfernen, wenn vorhanden; gibt den neuen Makro-Status zurück |
| `clearAllMacros()` | `void` | Leert die Liste |

**Persistenzfunktionen:**

| Funktion | Rückgabe | Beschreibung |
|---|---|---|
| `loadFromFile()` | `bool` | Liest `/fs/macros.ini` beim Booten ein; gibt true zurück, wenn die Datei fehlt |
| `saveToFile()` | `bool` | Schreibt die INI-Datei; keine Aktion, wenn das Dirty-Flag nicht gesetzt ist |
| `isDirty()` | `bool` | True, wenn die Liste im Speicher von der letzten Speicherung abweicht |
| `markClean()` | `void` | Setzt das Dirty-Flag erzwungen zurück (wird nach dem externen Löschen einer Datei verwendet) |

#### Kapazitätsgrenze

Die Liste ist auf `ESP3D_MAX_MACROS` Einträge begrenzt. Versuche, mehr hinzuzufügen, geben `false` zurück und protokollieren einen Fehler. Dieselbe Grenze wird beim Parsen in `loadFromFile()` durchgesetzt.

---

### Namespace `macrosScreen`

Implementiert die Makros-Ansicht mit `ListMenuScreen` als Basis — Titelleiste + scrollbare Elementliste + Reihe virtueller Schaltflächen.

Siehe [screen_base_infrastructure.md](screen_base_infrastructure.md) für die allgemeine Hierarchie der Bildschirmklassen und [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) für die vollständige Übersicht des UI-Moduls.

#### Layout der Ansicht

```
┌─────────────────────────────┐
│          MACROS             │  ← title bar
├─────────────────────────────┤
│ 🤖  start.gcode            │
│ 🤖  Home all axes           │  ← scrollable macro list
│ 🤖  Tool change             │
│        ...                  │
├─────────────────────────────┤
│ ▶ Run          (mode badge) │  ← footer / mode indicator
├──────┬──────┬───────────────┤
│  OK  │ CLR  │     BACK      │  ← virtual buttons
└──────┴──────┴───────────────┘
```

#### Aktionsmodi

Die Schaltersteuerung (Hardware-Dreh schalter oder Tippzone in der Fußzeile auf Boards ohne Touch) schaltet die Ansicht der Reihe nach vier Aktionsmodi durch. Der aktuelle Modus wird in der Fußzeile angezeigt.

| Zustand | Symbol | Modus | Verhalten beim Drücken eines Elements |
|---|---|---|---|
| 0 | `LV_SYMBOL_DRIVE` | **Ausführen** | Bestätigt und ruft anschließend `esp3dGcodeHandler.runMacroFile()` auf |
| 1 | `LV_SYMBOL_EDIT` | **Beschreibung bearbeiten** | Öffnet den Texteditor `inputScreen` |
| 2 | `LV_SYMBOL_LOOP` | **Neu anordnen** | Der erste Druck wählt das Element aus; der Drehgeber verschiebt es nach oben/unten; der zweite Druck bestätigt |
| 3 | `LV_SYMBOL_TRASH` | **Entfernen** | Bestätigt und ruft anschließend `macroManager::removeMacro()` auf |

> **Hinweis:** Die Taste **CLR** (Taste 1) ist nur im Modus **Entfernen** sichtbar. Sie löst einen Bestätigungsdialog "alle Makros löschen" aus.

#### Virtuelle Tasten

| Taste | Beschriftung | Aktion |
|---|---|---|
| 0 | OK / Select | Aktiviert das hervorgehobene Element im aktuellen Modus |
| 1 | CLR | Löscht alle Makros (nur im Modus Entfernen sichtbar) |
| 2 | BACK | Speichert die geänderte Liste und navigiert anschließend zurück zur Hauptansicht |

#### Interner Typ für Displayeinträge

Die Ansicht wickelt jedes Makro in einen `MacroDisplayEntry` ein, der Render-Metadaten enthält:

```cpp
struct MacroDisplayEntry {
    std::string display_name;  // description if set, else filename
    std::string full_path;     // forwarded to macroManager / gcode handler
    size_t      macro_index;   // index inside macroManager list
    enum class Type : uint8_t { Macro, Info, Error } type;
};
```

`Info`- und `Error`-Zeilen (z. B. den Platzhalter "No macros") werden über `ui_manager.tagListNodeNonSelectable()` als nicht auswählbar markiert.

---

## Datenfluss

### 1 — Registrieren eines Makros im File Browser

```mermaid
sequenceDiagram
    participant User
    participant filesScreen
    participant macroManager

    User->>filesScreen: Kontextmenü für eine GCode-Datei
    filesScreen->>filesScreen: full_path aus current_path + filename erstellen
    filesScreen->>macroManager: toggleMacro(full_path)
    macroManager-->>filesScreen: is_now_macro (bool)
    Note over macroManager: is_dirty_ auf true gesetzt
    filesScreen->>filesScreen: Sichtbare Elemente aktualisieren
```

`toggleMacro()` wird auf identische Weise von den Dateiansichten aller drei CNC-Firmware-Ziele aufgerufen — siehe [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md) und [grblhal_module_files.md](grblhal_module_files.md). Die Liste wird auf die Festplatte geschrieben, sobald `saveToFile()` das nächste Mal ausgelöst wird — wenn die Ansicht Macros verlassen wird oder nach einer strukturellen Änderung in dieser Ansicht.

---

### 2 — Ausführen eines Makros

```mermaid
sequenceDiagram
    participant User
    participant macrosScreen
    participant messageBoxScreen
    participant GCodeHandler

    User->>macrosScreen: OK drücken (mode = Run)
    macrosScreen->>messageBoxScreen: show_confirmation(path)
    User->>messageBoxScreen: Ja
    messageBoxScreen->>macrosScreen: onConfirmMacroRun()
    macrosScreen->>GCodeHandler: runMacroFile(full_path)
    alt Erfolg
        GCodeHandler-->>macrosScreen: true
        macrosScreen->>macrosScreen: setRedirectTarget(status)
        Note over macrosScreen: Der nächste Aufruf von create() leitet zu statusScreen weiter
    else Fehlschlag
        GCodeHandler-->>macrosScreen: false
        macrosScreen->>messageBoxScreen: show_error(...)
    end
```

Der Redirect-Mechanismus (`setRedirectTarget`) wird verwendet, weil Ansichtswechsel immer über einen Timer-Callback erfolgen müssen und niemals innerhalb eines Event-Handlers. Wenn `messageBoxScreen` nach dem Schließen durch den Benutzer `macrosScreen::create()` aufruft, erkennt diese Funktion den Redirect und plant einen Einmal-Timer, um stattdessen `statusScreen` zu erstellen. Siehe [modal_dialog_screens.md](modal_dialog_screens.md) für das vollständige modale Muster.

---

### 3 — Lebenszyklus der Persistenz

```mermaid
sequenceDiagram
    participant Boot
    participant macroManager
    participant ESP3DConfigFile
    participant LittleFS
    participant macrosScreen
    participant filesScreen

    Boot->>macroManager: loadFromFile()
    macroManager->>LittleFS: prüfen, ob /fs/macros.ini existiert
    LittleFS-->>macroManager: existiert
    macroManager->>ESP3DConfigFile: processFile(processMacroEntry cb)
    ESP3DConfigFile-->>macroManager: Abschnitt / Schlüssel / Wert-Tripel
    Note over macroManager: is_dirty_ = false

    filesScreen->>macroManager: toggleMacro(path)
    Note over macroManager: is_dirty_ = true

    macrosScreen->>macroManager: saveToFile()
    macroManager->>LittleFS: fopen /fs/macros.ini "w" + fwrite-Abschnitte
    Note over macroManager: is_dirty_ = false
```

---

### 4 — Ablauf des Umsortierens

```mermaid
stateDiagram-v2
    [*] --> Idle : Bildschirm erstellt
    Idle --> Selecting : Schalter → Neuordnungsmodus
    Selecting --> Moving : Press OK on target item\n(reorder_mode_active = true)
    Moving --> Moving : Rotate encoder\nmoveMacro(cur, cur±1)
    Moving --> Selecting : Press OK again\n(confirm final position)
    Moving --> Idle : Switch changes mode\n(auto-exit + save if dirty)
    Selecting --> Idle : Schalter ändert den Modus
    Idle --> [*] : BACK gedrückt (Speichern bei Änderungen)
```

Im Umsortiermodus hat der Encoder-Intercept-Callback (`encoderInterceptCallback`) Vorrang vor der Listennavigation. Das Symbol des ausgewählten Elements ändert sich vom Robotersymbol zu `LV_SYMBOL_LOOP`, um dem Bediener visuelles Feedback zu geben, dass ein Element verschoben wird.

---

## Format der INI-Datei

Die Persistenzdatei wird unter `/fs/macros.ini` auf der LittleFS-Partition (eingebunden unter `/fs`) gespeichert.

```ini
[macro_0]
path=/jobs/init.gcode
desc=

[macro_1]
path=/macros/home_all.nc
desc=Home all axes

[macro_2]
path=/jobs/tool_change.nc
desc=Tool change sequence
```

Die Abschnitte heißen `macro_<index>`. Der Schlüssel `desc` darf leer sein. Das Parsen übernimmt `ESP3DConfigFile` (siehe [config_file.md](config_file.md)) über den statischen Callback `processMacroEntry`, der die Felder `path` und `desc` pro Abschnitt sammelt und jedes Mal, wenn eine neue Abschnittsgrenze erreicht wird, einen `MacroEntry` an den Vektor im Speicher anhängt.

---

## Hinweise zur Speichersicherheit

Der Betrieb auf dem begrenzten Heap des ESP32 erfordert in diesem Modul durchgehend explizit defensiven Code.

| Risiko | Gegenmaßnahme |
|---|---|
| `std::vector::emplace_back` wirft `std::bad_alloc` | Alle `emplace_back`-Aufrufe sind in `try/catch` eingebettet; Teillisten werden beibehalten, statt abzustürzen |
| Fehlschlagende Allokierung von `new ListMenuScreen` | Wird mit `std::nothrow` alloziert; eine Gültigkeitsprüfung schützt alle weiteren Verwendungen |
| Liste wächst unbegrenzt | Harte Obergrenze bei `ESP3D_MAX_MACROS`; durchgesetzt in `addMacro()` und `loadFromFile()` |
| Löschen von LVGL-Objekten innerhalb eines Event-Callbacks | Die Ansicht folgt dem timerbasierten Zerstörungsmuster — Objekte werden nur über `cleanup_timer_cb` / `transition_timer_cb` gelöscht, niemals direkt in Event-Handlern |
| `std::string` in `saveToFile()` | Abschnittsüberschriften verwenden `snprintf` in einen festen `char[32]`-Puffer; die path/desc-Zeilen sind `std::string`, aber die Schreibschleife bricht bei einem `fwrite`-Fehler sofort ab |

Siehe [`docs/guides/esp32_memory_constraints.md`](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für allgemeine Hinweise zum Heap-Management, die auch für dieses Modul gelten.

---

## Integrationsschnittpunkte

> a14: `macros_screen` registriert sich bei `ui_manager.registerScreen(macros, screen, prepareForDestruction)`, sodass ein globales Overlay (kritische Warnung) es wieder abbauen kann; siehe [ui_core.md](ui_core.md).

| Modul | Wie es verbunden ist |
|---|---|
| **filesScreen** (FluidNC / grbl / grblHAL) | Ruft `macroManager::toggleMacro()` aus dem Kontextmenü der Datei auf, um Makro-Lesezeichen hinzuzufügen oder zu entfernen; siehe [fluidnc_module_files.md](fluidnc_module_files.md), [grbl_module_files.md](grbl_module_files.md), [grblhal_module_files.md](grblhal_module_files.md) |
| **ListMenuScreen / Screen-Infrastruktur** | `macrosScreen` wird auf `ListMenuScreen` aufgebaut; siehe [screen_base_infrastructure.md](screen_base_infrastructure.md) |
| **inputScreen** | Wird von `macrosScreen` gestartet, wenn im Edit-Modus eine Beschreibung bearbeitet wird; siehe [modal_dialog_screens.md](modal_dialog_screens.md) |
| **messageBoxScreen** | Wird für Bestätigungsdialoge (Ausführen / Entfernen / Alle löschen) und zur Fehlermeldung verwendet; siehe [modal_dialog_screens.md](modal_dialog_screens.md) |
| **statusScreen** | `macrosScreen` leitet hierher weiter, nachdem ein Makro erfolgreich gestartet wurde; siehe [status_screen.md](status_screen.md) |
| **ESP3DConfigFile** | Steuert das INI-Parsing in `loadFromFile()` über den Callback `processMacroEntry`; siehe [config_file.md](config_file.md) |
| **globalFs** | Rohzugriff über `fopen` / `fwrite` / `close` für `saveToFile()`; `exists()` / `remove()` für den Pfad zum Alle-löschen; siehe [filesystem.md](filesystem.md) |
| **esp3dGcodeHandler** | Zielgruppenspezifischer Handler, der die Makrodatei an die CNC-Firmware weiterleitet; siehe [gcode_host.md](gcode_host.md) |
| **ESP3DTranslationService** | Alle für den Benutzer sichtbaren Zeichenketten (Modusbezeichnungen, Bestätigungen, Fehler) werden über `esp3dTranslationService.translate()` abgerufen; siehe [translations.md](translations.md) |

## Hinweise zum LVGL-Threading

Das Makrosystem läuft vollständig auf **Core 1** innerhalb des LVGL-Tasks. Alle Aufrufe der `macroManager`-Funktionen stammen aus UI-Ereignis-Handlern und sind daher single-threaded; für den Vektor `macro_list_` wird kein Mutex benötigt.

`loadFromFile()` wird einmal während des Systemstarts aufgerufen, bevor der LVGL-Task die Kontrolle übernimmt, daher ist dies an diesem Punkt unkritisch.

`saveToFile()` wird immer innerhalb von LVGL-Callbacks ausgelöst (Tastenfreigabe, Moduswechsel) — immer auf Core 1.

Siehe [UI_Framework_&_Screens.md](UI_Framework_and_Screens.md) für das umfassendere LVGL-Threading-Modell und die Trennung zwischen Core 0 und Core 1.


## Design-Dokumente (Repository)

- [macros_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/macros_screen.md)
