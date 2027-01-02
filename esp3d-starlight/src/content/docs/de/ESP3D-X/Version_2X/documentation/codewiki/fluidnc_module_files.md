---
title: "FluidNC-Modul — Dateien-Ansicht (`fluidnc_module_files`)"
---

# FluidNC-Modul — Dateien-Ansicht (`fluidnc_module_files`)

## Einführung

Die **Dateien-Ansicht** ist der Datei-Browser für die SD-Karte im Ziel FluidNC-CNC-Firmware. Sie ermöglicht es dem Bediener, durch den Verzeichnisbaum der SD-Karte zu navigieren, GCode-Jobs zu starten, Dateien als Makros für den Schnellzugriff zu kennzeichnen, Dateien umzubenennen und Dateien zu löschen — all dies, ohne die Benutzeroberfläche des Handbediengeräts zu verlassen. Die Ansicht baut auf der gemeinsamen Infrastruktur [`ListMenuScreen`](UI_Framework_and_Screens.md) auf und steuert FluidNC über den [`GCode Host Service`](CNC_Firmware_Integration.md) mit den nativen FluidNC-Befehlen `$SD/…`.

**Quelldatei:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Namespace:** `filesScreen`

---

## Architekturübersicht

```mermaid
graph TD
    subgraph UI_Layer["UI-Ebene (LVGL / Core 1)"]
        FS["filesScreen\n(files_screen.cpp)"]
        LMS["ListMenuScreen\n(Basisklasse)"]
        LMC["ListMenuComponent\n(scrollbare Liste)"]
        VBC["VirtualButtonsComponent\n(Set / Refresh / Back)"]
        MBX["messageBoxScreen\n(Bestätigungs- / Info-Dialoge)"]
        INP["inputScreen\n(Texteingabe zum Umbenennen)"]
    end

    subgraph CNC_Layer["CNC-Integrationsebene"]
        GCH["ESP3DGCodeHandlerService\n(esp3dGcodeHandler)"]
        VAL["ESP3DValues\n(beobachtbarer Wertebus)"]
        SS["statusScreen\n(Ziel nach Auftragsstart)"]
    end

    subgraph MacroLayer["Makrosystem"]
        MM["macroManager\n(macro_manager.cpp)"]
        GFS["GlobalFileSystem\n(Makro-INI-Datei im Flash-Speicher)"]
    end

    subgraph FluidNC["FluidNC-Firmware (CNC-Steuerung)"]
        SD["SD-Karte"]
        FNCMD["$SD/List\n$SD/Run\n$SD/Delete\n$SD/Rename"]
    end

    FS -->|"vererbt / besitzt"| LMS
    LMS --> LMC
    LMS --> VBC
    FS -->|"modale Dialoge"| MBX
    FS -->|"Eingabe zum Umbenennen"| INP
    FS -->|"sendGcode()"| GCH
    GCH -->|"seriell / BT / Socket"| FNCMD
    FNCMD --> SD
    VAL -->|"firmware_file_entry-Callback"| FS
    VAL -->|"firmware_status-Callback"| FS
    FS -->|"setInitialState() + Weiterleitung"| SS
    FS -->|"toggleMacro() / isMacro()"| MM
    MM -->|"INI lesen/schreiben"| GFS
```

---

## Modulstruktur

Jedes Board-BSP und jede Factory-Anwendung ist in [Board-Unterstützungspakete](Board_Support_Packages.md) dokumentiert. Die Datei-Ansicht existiert ausschließlich im FluidNC-UI-Target, als Schwester der analogen Ansichten in den Modulen grbl und grblHAL.

```
main/display/cnc/fluidnc/
├── components/
│   └── connection_status.h       ← ConnectionStatusComponent (shared widget)
└── screens/
    ├── files_screen.cpp          ← THIS MODULE
    ├── change_tool_screen.cpp    ← see fluidnc_module_change_tool.md
    └── probe_screen.cpp          ← see fluidnc_module_probe.md
```

---

## Kern-Datenstrukturen

### `FileEntry`

Stellt einen einzelnen Eintrag in der SD-Karten-Liste dar. Drei Konstruktoren decken die verschiedenen Eintragkategorien ab:

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or directory name)
    std::string size;   // Raw size string in bytes (empty for non-files)
    enum class Type : uint8_t {
        File,    // Regular GCode / text file
        Dir,     // Subdirectory
        Parent,  // ".." navigation entry
        Info,    // Placeholder message (e.g. "Loading…")
        Error    // Error message row (non-selectable)
    } type;
};
```

Die Zeilen `Info` und `Error` werden über `ui_manager.tagListNodeNonSelectable()` als **nicht auswählbar** markiert, damit Encoder- und Touch-Navigation sie automatisch überspringen.

---

### `FileListState` — Asynchrone Zustandsmaschine für die Dateiliste

Die SD-Liste wird durch den Befehl `$SD/List` von FluidNC erzeugt, dessen Ausgabe zeilenweise über den Value-Bus-Callback `onFileEntryUpdate` eintrifft. Eine Zustandsmaschine verfolgt den Fortschritt:

```mermaid
stateDiagram-v2
    [*] --> Idle

    Idle --> Collecting : start_sd_listing() im Root-Verzeichnis (/)
    Idle --> Searching  : start_sd_listing() in einem Unterverzeichnis

    Searching --> Collecting : Ziel-DIR-Zeile in korrekter Tiefe erkannt
    Searching --> Error     : [MSG:ERR: Failed to mount device] empfangen
    Searching --> Timeout   : Watchdog löst nach 10 s ohne Daten aus

    Collecting --> Done    : Endmarkierung [/sd/…] empfangen
    Collecting --> Done    : Eintrag in geringerer Tiefe erkannt (implizites Ende)
    Collecting --> Done    : Absicherung bei wenig Speicher ausgelöst (Schwellenwert ≥30 KB)
    Collecting --> Error   : [MSG:ERR: Failed to mount device] empfangen
    Collecting --> Timeout : Watchdog löst nach 10 s ohne Daten aus

    Done    --> Idle : Nächster Aufruf von start_sd_listing()
    Error   --> Idle : Nächster Aufruf von start_sd_listing()
    Timeout --> Idle : Nächster Aufruf von start_sd_listing()
```

| Zustand | Bedeutung |
|---|---|
| `Idle` | Keine Dateiliste wird erstellt |
| `Searching` | Die Ausgabe wird nach der Überschrift des Ziel-Unterverzeichnisses durchsucht |
| `Collecting` | Die Untereinträge auf `target_depth` werden gesammelt |
| `Done` | Sammlung abgeschlossen; Liste an LVGL übergeben |
| `Error` | Fehler beim Einhängen der SD-Karte oder Firmware-Fehler |
| `Timeout` | Watchdog abgelaufen — 10 s lang keine neuen Einträge |

---

### `FileActionMode` — Dateiinteraktion im Mehrfachmodus

Ein virtueller Schalter mit vier Positionen (Hardware-Drehwahlschalter oder per Touch simulierter Umschalter in der Fußzeile) legt die Aktion fest, die ausgelöst wird, wenn der Benutzer auf eine Datei klickt:

```mermaid
flowchart LR
    S0["0 · Verarbeiten\nLV_SYMBOL_DRIVE"]
    S1["1 · Makro\nESP3D_SYMBOL_ROBOT"]
    S2["2 · Umbenennen\nLV_SYMBOL_EDIT"]
    S3["3 · Löschen\nLV_SYMBOL_TRASH"]

    S0 -->|"Schalter +"| S1 -->|"Schalter +"| S2 -->|"Schalter +"| S3
    S3 -->|"Schalter -"| S2 -->|"Schalter -"| S1 -->|"Schalter -"| S0
```

| Modus | Symbol | Datei | Verzeichnis | Übergeordnetes Verzeichnis |
|---|---|---|---|---|
| `Process_file` | `LV_SYMBOL_DRIVE` | Bestätigen → `$SD/Run=<path>` | In das Verzeichnis navigieren | Eine Ebene nach oben |
| `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` | Info anzeigen + Makro-Umschalter | Fehlerpiepton | Fehlerpiepton |
| `Rename_file` | `LV_SYMBOL_EDIT` | Texteingabe `inputScreen` öffnen | Fehlerpiepton | Fehlerpiepton |
| `Delete_file` | `LV_SYMBOL_TRASH` | Bestätigen → `$SD/Delete=<path>` | Fehlerpiepton | Fehlerpiepton |

> **Hinweis:** Wenn die Makros in den Einstellungen deaktiviert sind (`esp3d_macros_enabled = 0`), degradiert Modus 1 zu einem einfachen Dateiinformationsdialog ohne die Umschaltaktion.

---

## Datenfluss

### Sequenz des SD-Karten-Listings

```mermaid
sequenceDiagram
    participant UI as filesScreen (LVGL / Core 1)
    participant GCH as GCodeHandlerService
    participant FNC as FluidNC-Firmware
    participant VAL as ESP3DValues-Bus

    UI->>UI: create() aufgerufen
    UI->>VAL: subscribe(firmware_file_entry, onFileEntryUpdate)
    UI->>VAL: subscribe(firmware_status, on_firmware_status_update)
    UI->>UI: start_sd_listing()
    UI->>UI: create_loading_spinner()
    UI->>UI: start_watchdog_timer() [Tick alle 1 s]
    UI->>GCH: sendGcode("$SD/List")
    GCH->>FNC: $SD/List (über Transport)

    loop Für jede Ausgabzeile
        FNC-->>VAL: publish(firmware_file_entry, line)
        VAL-->>UI: onFileEntryUpdate(line)
        UI->>UI: process_listing_line(line)
        alt DIR oder FILE in der Ziel-Ebene
            UI->>UI: file_entries_.emplace_back(...)
        else Endmarkierung / Rückkehr bei geringer Tiefe
            UI->>UI: list_state = Done
            UI->>UI: destroy_loading_spinner()
            UI->>UI: display_file_list()
        else Fehlermarkierung
            UI->>UI: list_state = Error
            UI->>UI: display_message(error, Error)
        end
    end

    alt Watchdog löst aus (10 s Stillstand)
        UI->>UI: list_state = Timeout
        UI->>UI: display_message(sd_card_error, Error)
    end
```

---

### Dateibedienungsablauf (Prozessmodus)

```mermaid
sequenceDiagram
    participant Op as Operator
    participant UI as filesScreen
    participant MBX as messageBoxScreen
    participant GCH as GCodeHandlerService
    participant SS as statusScreen

    Op->>UI: Datei anklicken (mode = Process_file)
    UI->>UI: handleFileUse(entry)
    UI->>UI: pending_job_filename = entry.name
    UI->>MBX: show_confirmation("Launch <file>?")
    MBX-->>Op: Dialog anzeigen

    alt Bestätigt
        Op->>MBX: OK drücken
        MBX->>UI: onConfirmJobLaunch()
        UI->>GCH: sendGcode("$SD/Run=<path>/<file>")
        UI->>SS: setInitialState(JobStatus, Control)
        UI->>UI: setRedirectTarget(ESP3DScreenType::status)
        UI-->>SS: Weiterleitung (über den verzögerten Timer von create())
    else Abgebrochen
        Op->>MBX: Cancel drücken
        MBX->>UI: onCancelAction()
        UI->>UI: pending_job_filename.clear()
        UI-->>UI: Zurück zur Dateiliste (kein erneuter Scan)
    end
```

---

### Umbenennungsablauf

```mermaid
sequenceDiagram
    participant Op as Operator
    participant UI as filesScreen
    participant INP as inputScreen
    participant GCH as GCodeHandlerService

    Op->>UI: Datei anklicken (Modus = Rename_file)
    UI->>UI: handleFileRename(entry)
    UI->>INP: show_text_input(title, current_name, onFileRenamed)
    INP-->>Op: Tastatur mit vorausgefülltem Namen anzeigen

    Op->>INP: Namen bearbeiten und bestätigen
    INP->>UI: onFileRenamed(new_name)
    UI->>GCH: sendGcode("$SD/Rename=<old_path>><new_path>")
    UI->>UI: file_entries_ direkt aktualisieren (neu sortieren + Auswahl wiederherstellen)
    UI->>UI: display_file_list()
```

---

## Zentrale Teilsysteme

### Watchdog-Timer

Schützt davor, dass FluidNC nicht antwortet (SD-Karte entfernt, Firmware hängt sich auf):

| Parameter | Wert |
|---|---|
| Intervall | 1 000 ms |
| Stillstandsschwelle | 10 aufeinanderfolgende stille Ticks → `Timeout` |
| Bei Timeout | Spinner zerstört, Fehlermeldung angezeigt, Buttons wieder eingeblendet |

Der Stillstandszähler wird zurückgesetzt, sobald `total_entries_processed` steigt, sodass jeder Datenfluss — auch ein langsamer — den Watchdog am Leben hält.

---

### Lade-Spinner

Ein temporäres `lv_spinner`-Widget mit einer Statusbeschriftung (`"Processing: N"`) wird über den Listencontainer gelegt, solange die Dateiliste erstellt wird. Es wird von `create_loading_spinner()` erzeugt und von `destroy_loading_spinner()` zerstört, als Teil der Übergänge Done / Error / Timeout. Beide Widgets verwenden Theme-Tokens (`ESP3D_SPINNER_*`, `ESP3D_ACCENT_ACTIVE_COLOR`) für visuelle Konsistenz. Siehe [UI Style Guide](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md).

---

### Erweiterungsfilter

Nur Dateien, deren Erweiterung (Groß-/Kleinschreibung ignorierend) in der semikolongetrennten Zeichenkette `extensions` enthalten ist, werden zu `file_entries_` hinzugefügt. Der Wert wird beim Erstellen der Ansicht aus der NVS-Einstellung `esp3d_files_extensions` gelesen (Standard: `"gcode;gco;nc;tap;txt"`). Wird er auf `"*"` gesetzt, wird die Filterung vollständig deaktiviert.

```
extensions = "gcode;gco;nc;tap;txt"
           → ;gcode;gco;nc;tap;txt;   (wrapped with semicolons)
           → matches ";gco;" → accept "part.gco"
           → no match for ";stl;" → reject "model.stl"
```

---

### Makro-Integration

Das Makrosystem wird von [`macroManager`](cnc_shared.md) verwaltet (gemeinsam genutzt für die CNC-Firmware-Ziele). Die Datei-Ansicht bindet es wie folgt ein:

```mermaid
flowchart TD
    FC["files_screen.cpp"]
    MM["macroManager\n(macro_manager.cpp / .h)"]
    GFS["GlobalFileSystem\n/macros.ini on flash"]

    FC -->|"isMacro(full_path)"| MM
    FC -->|"toggleMacro(full_path)"| MM
    FC -->|"isDirty()"| MM
    FC -->|"saveToFile() bei Moduswechsel oder Back"| MM
    MM -->|"loadFromFile() bei erster Verwendung"| GFS
    MM -->|"saveToFile() schreibt INI"| GFS
```

- **Anzeige**: Dateien, die als Makros markiert sind, zeigen in der Liste `ESP3D_SYMBOL_ROBOT` anstelle von `LV_SYMBOL_FILE`.
- **Persistenz**: Die Makro-Liste wird verzögert gespeichert — `saveToFile()` wird nur aufgerufen, wenn der Makro-Modus verlassen wird (Wechsel der Einstellungen weg von Modus 1) oder Back mit nicht gespeicherten Änderungen gedrückt wird (`isDirty() == true`).

Das von `macroManager::saveToFile()` geschriebene Format der Makro-INI-Datei:
```ini
[macro_0]
path=/jobs/start.gcode
desc=

[macro_1]
path=/jobs/finish.gcode
desc=
```

---

### Mechanismus für Redirect-Ziele

Nach einem erfolgreichen Jobstart kann sich die Ansicht nicht selbst aus einem LVGL-Callback heraus zerstören. Stattdessen speichert sie den Typ der Zielansicht und verschiebt den Übergang:

```cpp
void setRedirectTarget(ESP3DScreenType target);  // called from onConfirmJobLaunch()
```

Wenn `create()` das nächste Mal aufgerufen wird (durch die Mechanik zur Bildschirmrotation), wird ein Redirect-Ziel ungleich `none` erkannt, es wird ein LVGL-Einmal-Timer ohne Verzögerung gestartet, der `createScreen(deferred_target)` aufruft, und die Funktion gibt sofort zurück — so wird verhindert, dass die Datei-Ansicht erneut über der Zielansicht erstellt wird.

### Zustandserhaltung über modalen Dialogen hinweg

`prepareForDestruction()` löscht `file_entries_` absichtlich **nicht**. Die Liste bleibt im Speicher erhalten, damit die Rückkehr aus einem Bestätigungsdialog (Confirm / Cancel) `display_file_list()` aufruft und die Ansicht sofort ohne neuen SD-Scan neu aufgebaut wird. Die Liste wird nur verworfen, wenn:

1. `start_sd_listing()` einen neuen Scan startet (Refresh-Schaltfläche oder Verzeichnisnavigation).
2. Ein SD-Fehler in `on_firmware_status_update()` oder `process_listing_line()` erkannt wird.

---

## Speichersicherheit

Der Bildschirm für Dateien läuft auf einem ESP32 mit stark begrenzten Ressourcen. Durchgehend werden mehrere Schutzmaßnahmen angewendet:

| Schutzmaßnahme | Ort | Aktion bei Fehler |
|---|---|---|
| Mindestens 30 KB freier Speicher (`MIN_FREE_HEAP_BYTES`) | `process_listing_line()` (Zustand Collecting) | Sammlung beenden, Teilliste anzeigen |
| `std::bad_alloc`-Catch-Blöcke | Alle `emplace_back`-/`insert`-Aufrufe | Fehler protokollieren, Sammlung beenden oder Liste unverändert lassen |
| `std::nothrow` new | Konstruktion von `ListMenuScreen` in `create()` | Zurückkehren, ohne den Bildschirm zu erstellen; vorheriger Bildschirm bleibt erhalten |
| Flag `file_entries_modification_in_progress` | Erkennung gleichzeitiger Änderungen | Als `volatile` deklariert, verhindert ineinandergreifende asynchrone Aktualisierungen |

Siehe [Leitfaden zu den ESP32-Speicherbeschränkungen](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die umfassendere Allokationsrichtlinie.

---

## Bildschirm-Lebenszyklus

```mermaid
sequenceDiagram
    participant SYS as UIManager / createScreen()
    participant FS as filesScreen::create()
    participant LMS as ListMenuScreen (LVGL-Objekt)
    participant LVGL as LVGL-Laufzeit

    SYS->>FS: create()
    FS->>FS: ESP3D_TRANSITION_RESET (Timer/Flags zurücksetzen)
    FS->>FS: esp3d_files_extensions aus NVS lesen
    FS->>FS: subscribe(firmware_file_entry)
    FS->>FS: subscribe(firmware_status)
    FS->>LMS: new ListMenuScreen(...)
    LMS-->>FS: Instanz
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_DELETE, onScreenDestroy)
    FS->>LVGL: lv_obj_add_event_cb(LV_EVENT_SWITCH_PRESSED, switch_event_cb)
    FS->>FS: onScreenCreated() - entscheiden zwischen Scan und Wiederverwendung
    FS->>FS: start_sd_listing() [verzögert um 500 ms]

    note over FS,LVGL: Ansicht ist aktiv

    SYS->>FS: Zurück-Schaltfläche → ESP3D_TRANSITION_START
    FS->>FS: prepareForDestruction()
    FS->>FS: stop_watchdog_timer()
    FS->>FS: unsubscribe(firmware_file_entry)
    FS->>FS: unsubscribe(firmware_status)
    LVGL->>FS: LV_EVENT_DELETE → onScreenDestroy()
    FS->>FS: ui_manager.unregisterScreen(files)
    FS->>LMS: delete files_screen_obj_instance
```

### Timer-Paar-Muster

Wie alle CNC-Bildschirme verwendet die Dateien-Ansicht das Standard-Muster mit zwei Timern, um zu vermeiden, dass LVGL-Objekte innerhalb eines Event-Callbacks verändert werden:

| Timer | Zweck |
|---|---|
| `cleanup_timer` | Ruft `prepareForDestruction()` auf und plant anschließend `transition_timer` |
| `transition_timer` | Ruft `createScreen(next_screen_target)` nach `ESP3D_TRANSITION_SCREEN_DELAY_MS` auf |

Eine vollständige Spezifikation des Musters finden Sie in [Screen Transitions Flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md).

---

## Virtuelle Buttons

| Index | Symbol | Drücken | Loslassen (kurz) | Loslassen (lang) |
|---|---|---|---|---|
| 0 | `ok_b` | — | Auswahl bestätigen (wie ein Klick auf den Eintrag) | — |
| 1 | `refresh_b` | Auswahl-Piepston | Liste leeren + `start_sd_listing()` | — |
| 2 | `back_b` | Zurück-Piepston | Makros speichern, wenn geändert → Wechsel zur `main`-Ansicht | — |

Alle drei Buttons sind während einer aktiven SD-Liste **ausgeblendet** und werden wieder **angezeigt**, sobald die Liste abgeschlossen ist (Done, Error oder Timeout).

---

## FluidNC-Befehlsreferenz

| Vorgang | Gesendeter Befehl | Ausgewertete Antwort |
|---|---|---|
| SD-Karte auflisten | `$SD/List` | `[DIR:name]`, `[FILE:name\|SIZE:n]`, `[/sd/…]`, `[MSG:ERR:…]` |
| Auftrag starten | `$SD/Run=<full_path>` | Statusmeldungen der Firmware über den Wert `firmware_status` |
| Datei löschen | `$SD/Delete=<full_path>` | Implizit bestätigt durch das Ausbleiben eines Fehlers |
| Datei umbenennen | `$SD/Rename=<old_path>><new_path>` | Implizit bestätigt durch das Ausbleiben eines Fehlers |

### Format der Listenausgabe und Auswertung der Tiefe

Die Ausgabe von FluidNCs `$SD/List` verwendet die Anzahl der Leerzeichen nach `:`, um die Hierarchietiefe zu kodieren. Die Auswertungsregeln lauten:

- **DIR-Einträge**: Tiefe = Anzahl der Leerzeichen nach `:`
- **FILE-Einträge**: Tiefe = (Anzahl der Leerzeichen nach `:`) − 1

```
[DIR:subdir]                      ← depth 0  (no leading space)
[DIR: child]                      ← depth 1  (one leading space)
[FILE:  file.gco|SIZE:1024]       ← depth 1  (two leading spaces → depth 2-1=1)
[/sd/sd]                          ← end marker
```

Der Parser setzt `target_depth` auf die Tiefe der untergeordneten Elemente des Zielverzeichnisses. Wenn eine Zeile in einer geringeren Tiefe als `target_depth` eintrifft, gilt die Sammlung als abgeschlossen.

---

## Zusammenfassung der Komponenteninteraktionen

```mermaid
graph LR
    subgraph files_screen_internals["Internes von files_screen.cpp"]
        FE["FileEntry\n(struct)"]
        FLS["FileListState\n(Zustandsmaschine)"]
        FAM["FileActionMode\n(Schalterstellung)"]
        WD["Watchdog\n(lv_timer 1 s)"]
        SPIN["Ladeanzeige\n(lv_spinner + label)"]
        EXT["Dateiextensionsfilter\n(Semikolonliste)"]
        REDIR["Weiterleitungsziel\n(verzögerte Navigation)"]
    end

    subgraph External_Modules["Externe Module"]
        LMS2["ListMenuScreen"]
        MBX2["messageBoxScreen"]
        INP2["inputScreen"]
        MM2["macroManager"]
        GCH2["GCodeHandlerService"]
        VAL2["ESP3DValues-Bus"]
        SS2["statusScreen"]
    end

    FLS -->|"anzeigen/ausblenden"| SPIN
    FLS -->|"starten/stoppen"| WD
    FLS -->|"bei Done → updateItemList()"| LMS2
    FAM -->|"Verarbeiten → bestätigen"| MBX2
    FAM -->|"Umbenennen → Texteingabe"| INP2
    FAM -->|"Makro → umschalten"| MM2
    FAM -->|"Löschen → bestätigen"| MBX2
    VAL2 -->|"onFileEntryUpdate"| FLS
    VAL2 -->|"on_firmware_status_update"| FLS
    GCH2 -->|"Auftrag gestartet"| REDIR
    REDIR -->|"create()-Weiterleitung"| SS2
    EXT -->|"filtert Einträge in"| FE
    FE -->|"angezeigt in"| LMS2
```

---

## Änderungen a14

- **Sortiervergleich korrigiert.** `std::sort` erfordert eine strikte schwache Ordnung (`compare(x, x)` muss false ergeben). Das vorherige frühzeitige `return true` für Parent-/Error-/Info-Einträge hat diese Bedingung verletzt, wenn zwei solche Einträge verglichen wurden (nicht definiertes Verhalten, möglicher Absturz). Die Einträge werden jetzt zuerst nach Rang sortiert: Parent, dann Error / Info, dann Dateien, dann Verzeichnisse; Parent / Error / Info sind untereinander gleichwertig.
- **Fehler während eines Verzeichnisses.** Ein Firmware-Fehlerstatus während des Listens (Prüfung des Präfix ohne Beachtung der Groß-/Kleinschreibung: Handler veröffentlichen `ERROR:<code>` oder `Error:…`) zeigt die übersetzte Meldung `no_sd_card` an: Ein Fehler an dieser Stelle bedeutet, dass die Karte fehlt oder nicht lesbar ist (zum Beispiel FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` wird an dieser Stelle nicht gelesen, da der Handler `firmware_status` bereits vorher veröffentlicht und darin noch der vorherige Fehler steht. Die FluidNC-Meldungen "no SD card" (`sdmmc_card_init failed`, `Failed to mount device`, `SD Card is inaccessible`) werden vom Handler ignoriert (kein Firmware-Fehler, kein History-Eintrag, siehe [cnc_fluidnc.md](cnc_fluidnc.md)); das Verzeichnis erkennt `[MSG:ERR: Failed to mount device]` weiterhin selbst (`is_error_message()`).
- Die Listenzeilen kommen über `firmware_file_entry` an, einen Stream-Wert, der niemals zusammengeführt oder übersprungen wird und der vom Handler mit `set_value_wait()` gesetzt wird, sodass ein Burst an Zeilen mit 115200 Baud nicht mehr abgeschnitten wird (siehe [values.md](values.md)).
- Das Ende-des-Verzeichnisses-Marker von FluidNC wird als `[/sd/ …]` (ältere Versionen) oder `[/sd …]` (neuere Versionen) akzeptiert.

---

## Verwandte Dokumentation

| Thema | Dokumentation |
|---|---|
| Basisinfrastruktur der UI und Lebenszyklus der Ansichten | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| macroManager (gemeinsame CNC-Bildschirme) | [cnc_shared.md](cnc_shared.md) |
| Werkzeugwechsel-Ansicht (FluidNC) | [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) |
| Sonden-Ansicht (FluidNC) | [fluidnc_module_probe.md](fluidnc_module_probe.md) |
| Komponente für den Verbindungsstatus | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| GCode-Host- und Streaming-Architektur | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| Timer-Muster für Ansichtübergänge | [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) |
| Design-Tokens und LVGL-Stilrichtlinie | [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) |
| Speicherbeschränkungen des ESP32 | [esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) |


## Designdokumente (Repository)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/files_screen.md)
