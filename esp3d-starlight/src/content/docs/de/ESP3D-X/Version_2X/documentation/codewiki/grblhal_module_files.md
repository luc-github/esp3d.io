---
title: "Modul der grblHAL Files-Ansicht"
---

# Modul der grblHAL Files-Ansicht

Die **grblHAL Files-Ansicht** (`grblhal_module_files`) implementiert den Datei-Browser der SD-Karte für Handbediengerät-Firmware-Ziele, die mit einem [grblHAL](https://github.com/grblHAL)-Controller kommunizieren. Sie ist das grblHAL-spezifische Gegenstück zu den entsprechenden Ansichten in den FluidNC- und Grbl-Modulen, unterscheidet sich jedoch grundlegend darin, wie der Datei-Baum abgerufen und durchlaufen wird:

- **grblHAL listet die gesamte SD-Karte flach und rekursiv** in einer einzigen `$F`-Anfrage — es werden keine `[DIR:]`-Einträge ausgegeben. Die Antwort ist eine Folge von `[FILE:/absolute/path.ext|SIZE:n]`-Zeilen, die durch ein synthetisches `[FILE_LIST_END]`-Sentinel beendet wird.
- **Die gesamte Verzeichnisnavigation erfolgt lokal** auf dem Handbediengerät nach dem einzelnen ersten Scan. Es werden keine erneuten Abfragen pro Verzeichnis an den Controller gesendet.
- **Das Umbenennen wird nicht unterstützt** vom grblHAL-SD-Protokoll; die vierte Position des 4-Stellung-Schalters wiederholt daher *Run*, anstatt eine Umbenennen-Aktion anzubieten.

---

## Inhaltsverzeichnis

1. [Position des Moduls im System](#1-position-des-moduls-im-system)
2. [Dateistruktur](#2-dateistruktur)
3. [Architekturübersicht](#3-architekturübersicht)
4. [Kern-Datenstrukturen](#4-kern-datenstrukturen)
5. [Zustandsautomaten](#5-zustandsautomaten)
6. [grblHAL-SD-Protokoll](#6-grblhal-sd-protokoll)
7. [Ablauf der Dateiliste](#7-ablauf-der-dateiliste)
8. [Lokale Verzeichnisnavigation](#8-navigation-im-lokalen-verzeichnis)
9. [Datei-Aktionsmodi](#9-modi-der-dateiaktionen)
10. [Zusammenwirken der Komponenten](#10-interaktionen-der-komponenten)
11. [Referenz der wichtigsten Funktionen](#11-referenz-der-wichtigsten-funktionen)
12. [Strategie zur Speichersicherheit](#12-strategie-für-speichersicherheit)
13. [Abhängigkeiten](#13-abhängigkeiten)

---

## 1. Position des Moduls im System

```mermaid
graph TD
    UIFramework["UI_Framework_&_Screens"]
    CNCShared["cnc_shared<br/>(gemeinsame CNC-Ansichten)"]
    GrblHALMod["grblhal_module"]
    FilesMod["grblhal_module_files<br/>(aktuelles Modul)"]
    ScreenRouter["grblhal_module_screen_router"]
    ConnStatus["grblhal_module_connection_status"]
    ChangeTool["grblhal_module_change_tool"]
    Probe["grblhal_module_probe"]

    UIFramework --> CNCShared
    UIFramework --> GrblHALMod
    GrblHALMod --> FilesMod
    GrblHALMod --> ScreenRouter
    GrblHALMod --> ConnStatus
    GrblHALMod --> ChangeTool
    GrblHALMod --> Probe

    style FilesMod fill:#2a4a7f,color:#fff
```

Die Datei-Ansicht gehört zum Teilbaum `grblhal_module` innerhalb von `UI_Framework_&_Screens`. Sie wird vom Screen-Router ([grblhal_module_screen_router.md](grblhal_module_screen_router.md)) erstellt und nutzt die gemeinsame CNC-Infrastruktur (Statusansicht, Makro-Manager, Message-Box) über [cnc_shared.md](cnc_shared.md).

---

## 2. Dateistruktur

```
main/display/cnc/grblhal/screens/
└── files_screen.cpp       ← entire module (namespace filesScreen)
    ├── FileEntry           data structure for display rows
    ├── RawFile             flat-listing record from $F
    ├── FileListState       enum – async listing state machine
    ├── FileActionMode      enum – 4-position switch actions
    ├── build_current_view()  local tree navigation
    ├── process_listing_line() line parser for $F output
    └── compareFileEntries()  sort comparator
```

Alles befindet sich im **`filesScreen`-Namespace**, mit statischer interner Verknüpfung. Es gibt keinen öffentlichen Header — die Ansicht wird ausschließlich über `createScreen(ESP3DScreenType::files)` erreicht, das der Screen-Router aufruft.

---

## 3. Architekturübersicht

```mermaid
graph LR
    subgraph "grblHAL Controller"
        CTRL["grblHAL\n$F / $F= / $FD="]
    end

    subgraph "CNC-Firmware-Integration"
        HANDLER["esp3d_gcode_handler_service\n(grblHAL-Ziel)"]
        VALUES["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "grblhal_module_files"
        LISTING["Flache Liste\nall_files_ (RawFile[])"]
        VIEW["Aktuelle Ansicht\nfile_entries_ (FileEntry[])"]
        NAV["Lokale Navigation\ncurrent_path"]
        PARSE["process_listing_line()"]
        BUILD["build_current_view()"]
        WATCHDOG["Watchdog-Timer\n(10 s Blockerkennung)"]
    end

    subgraph "UI-Ebene"
        LMS["ListMenuScreen\n(common_screens)"]
        SPINNER["Ladeanimation"]
        MSGBOX["messageBoxScreen\n(Bestätigen/Abbrechen)"]
        MACROS["macroManager\n(cnc_shared)"]
        STATUS["statusScreen\n(cnc_shared)"]
    end

    CTRL -->|"$F-Ausgabzeilen"| HANDLER
    HANDLER -->|"firmware_file_entry\nCallback"| VALUES
    VALUES -->|"onFileEntryUpdate()"| PARSE
    PARSE -->|"push_back(RawFile)"| LISTING
    PARSE -->|"[FILE_LIST_END]"| BUILD
    LISTING -->|"lokaler Neuaufbau"| BUILD
    BUILD -->|"füllt"| VIEW
    NAV -->|"Pfadpräfix-Filter"| BUILD
    VIEW -->|"updateItemList()"| LMS
    WATCHDOG -->|"Blockierung erkannt"| VIEW
    LMS -->|"Element angeklickt"| MSGBOX
    MSGBOX -->|"Start bestätigen"| CTRL
    MSGBOX -->|"Löschen bestätigen"| CTRL
    LMS -->|"Element angeklickt"| MACROS
    MSGBOX -->|"Start bestätigt"| STATUS

    style LISTING fill:#1a3a5c,color:#fff
    style BUILD fill:#1a3a5c,color:#fff
```

### Wichtige architektonische Entscheidungen

| Entscheidung | Begründung |
|---|---|
| Einzelner `$F`-Scan, lokale Navigation | grblHAL gibt den gesamten Baum auf einmal aus — es gibt keinen Befehl pro Verzeichnis |
| `RawFile`-Gesamtliste im Speicher | Ermöglicht das sofortige Durchlaufen von Unterverzeichnissen ohne Round-Trips zum Controller |
| `[FILE_LIST_END]`-Sentinel | Die `"ok"`-Zeile von grblHAL wird vom Gcode-Handler abgefangen, der dieses Marker synthetisiert; die Ansicht verlässt sich auf den Sentinel und nicht auf das Parsen von `"ok"` |
| Keine Umbenennen-Aktion an Position 3 | Das `$F`-Protokoll hat keinen Umbenennen-Befehl; Position 3 des Switch wiederholt *Run* |
| Watchdog-Timer (10 s) | Schützt davor, dass der Controller den Sentinel für das Ende der Liste nicht ausgibt |

---

## 4. Kern-Datenstrukturen

### 4.1 `RawFile`

```cpp
struct RawFile {
    std::string path;   // full absolute path, e.g. "/subdir/CUBE.gcode"
    std::string size;   // size in bytes as string (may be empty)
};
static std::vector<RawFile> all_files_;
```

Die **führende flache Dateiliste** — ein Eintrag pro von `$F` gemeldeter Datei. Wird einmal pro Scan befüllt. Bei der Verzeichnisnavigation wird der Controller nie wieder angesprochen; `build_current_view()` leitet den sichtbaren Baum aus diesem Vektor ab.

### 4.2 `FileEntry`

```cpp
struct FileEntry {
    std::string name;   // display name (basename or directory component)
    std::string size;   // formatted size (empty for directories)
    enum class Type : uint8_t {
        File, Dir, Parent, Info, Error
    } type;
};
static std::vector<FileEntry> file_entries_;   // current directory view
```

Die **Anzeigeliste** für das aktuelle Verzeichnis. Wird von `build_current_view()` neu aufgebaut, immer wenn der Benutzer in ein Verzeichnis navigiert oder aus einem heraus. `Info`- und `Error`-Zeilen werden vom UI-Manager als nicht auswählbar gekennzeichnet.

### 4.3 `FileActionMode`

```cpp
enum class FileActionMode : uint8_t {
    Process_file   = 0,  // LV_SYMBOL_DRIVE  – $F=<path>
    Set_as_macro   = 1,  // ESP3D_SYMBOL_ROBOT – pendant-side macro tagging
    Delete_file    = 2,  // LV_SYMBOL_TRASH  – $FD=<path>
    Process_file_2 = 3   // LV_SYMBOL_DRIVE  – repeats Run (no rename on grblHAL)
};
```

Wird direkt auf die Stellung des 4-stufigen Hardware-Schalters abgebildet. Auf Hardware, die nur über Touch bedienbar ist, werden die Stellungen 0–2 emuliert (Stellung 3 wird unterdrückt).

---

## 5. Zustandsautomaten

### 5.1 Zustandsautomat für die Dateiliste (`FileListState`)

```mermaid
stateDiagram-v2
    [*] --> Idle : Modul geladen

    Idle --> Collecting : start_sd_listing()\n$F an den Controller gesendet
    Collecting --> Done : [FILE_LIST_END] empfangen\nfinalize_listing()
    Collecting --> Error : [MSG:ERR:...] empfangen\noder Fehlerstatus der Firmware
    Collecting --> Timeout : Watchdog löst aus (10 s Stillstand)\nkeine neuen Einträge

    Done --> Collecting : Benutzer klickt auf Refresh\nstart_sd_listing() erneut
    Error --> Collecting : Benutzer klickt auf Refresh
    Timeout --> Collecting : Benutzer klickt auf Refresh

    Done --> [*] : Bildschirm zerstört
    Error --> [*] : Bildschirm zerstört
    Timeout --> [*] : Bildschirm zerstört
```

| Zustand | Bedeutung |
|---|---|
| `Idle` | Anfangszustand, noch kein Scan gestartet |
| `Collecting` | Empfang von `[FILE:...]`-Zeilen von `$F`; `listing_active = true` |
| `Done` | Vollständige Liste empfangen; `all_files_` ist die maßgebliche Quelle |
| `Error` | Fehler beim Einhängen der SD-Karte oder Fehlerstatus der Firmware empfangen |
| `Timeout` | Watchdog ausgelöst; 10 Sekunden lang kein Fortschritt |

### 5.2 Logik des Watchdog-Timers

Der Watchdog wird jede **1 Sekunde** ausgelöst (`WATCHDOG_INTERVAL_MS = 1000`). Er vergleicht `total_entries_processed` mit `last_entry_count`. Bleibt dieser Wert über `MAX_STALL_COUNT = 10` aufeinanderfolgende Ticks (10 Sekunden) unverändert, wird die Liste mit dem Zustand `Timeout` abgebrochen.

```mermaid
flowchart TD
    TICK["Watchdog-Tick\n(alle 1 s)"]
    CHECK{"total_entries_processed\n== last_entry_count?"}
    INC["stall_count++"]
    RESET["stall_count = 0\nlast_entry_count = total"]
    LIMIT{"stall_count\n>= 10?"}
    ABORT["list_state = Timeout\nlisting_active = false\nFehlermeldung anzeigen\nSchaltflächen anzeigen"]

    TICK --> CHECK
    CHECK -- Ja --> INC --> LIMIT
    CHECK -- Nein --> RESET
    LIMIT -- Ja --> ABORT
    LIMIT -- Nein --> TICK
```

---

## 6. grblHAL SD-Protokoll

### 6.1 Befehle

| Befehl | Zweck |
|---|---|
| `$F` | Alle Dateien rekursiv auflisten, flaches Format, absolute Pfade |
| `$F=<absolute-path>` | Eine Datei ausführen (streamen) |
| `$FD=<absolute-path>` | Eine Datei löschen |

> **Hinweis:** Umbenennen wird nicht unterstützt. Die dritte Position des 4-stufigen Schalters (Index 3) wiederholt daher die Aktion *Run*.

### 6.2 Format der Listenantwort

```
[FILE:/path/to/file.gcode|SIZE:315841]
[FILE:/another/file.nc|SIZE:1024]
[FILE:/deep/subdir/file.tap|SIZE:4096]
...
[FILE_LIST_END]
```

- Jede Zeile beginnt mit `[FILE:` und enthält den **vollständigen absoluten Pfad** (keine separaten `[DIR:]`-Einträge).
- Der Abschnitt `|SIZE:n` ist optional, in der Regel aber vorhanden.
- Das Sentinel `[FILE_LIST_END]` wird **vom gcode-Handler erzeugt** (`esp3d_gcode_handler_service` für das grblHAL-Ziel), wenn er das `"ok"` sieht, das den Befehl `$F` beendet. Die Ansicht selbst parst niemals rohe `"ok"`-Zeilen.

### 6.3 Fehlererkennung

```
[MSG:ERR: Failed to mount device]
```

Wird von `is_error_message()` erkannt. Führt zu einem sofortigen Übergang in den Zustand `Error` und leert dabei sowohl `all_files_` als auch `file_entries_`.

### 6.4 Parsing-Pipeline

```mermaid
flowchart LR
    LINE["Raw line from\nfirmware_file_entry callback"]
    EM{"is_end_marker()?"}
    ERR{"is_error_message()?"}
    FILE{"is_file_entry()?"}
    IGNORE["Zeile ignorieren"]

    LINE --> EM
    EM -- Ja --> FINALIZE["finalize_listing()"]
    EM -- Nein --> ERR
    ERR -- Ja --> ERRHANDLER["Error state\nclear lists\nshow error UI"]
    ERR -- Nein --> FILE
    FILE -- Ja --> EXTRACT["extract_entry_name()\nextract_entry_size()"]
    EXTRACT --> MEMCHECK{"freier Heap\n>= 30 KB?"}
    MEMCHECK -- Ja --> PUSH["all_files_.push_back(RawFile)\ntotal_entries_processed++"]
    MEMCHECK -- Nein --> FINALIZE
    FILE -- Nein --> IGNORE
```

---

## 7. Ablauf der Dateiliste

Die vollständige Sequenz von der Erstellung der Ansicht bis zu einer gefüllten Dateiliste:

```mermaid
sequenceDiagram
    participant UI as LVGL / UI-Aufgabe
    participant Screen as filesScreen::create()
    participant Handler as GCodeHandlerService
    participant Values as ESP3DValues
    participant Parser as process_listing_line()
    participant Builder as build_current_view()
    participant ListUI as ListMenuScreen

    UI->>Screen: createScreen(files)
    Screen->>Screen: firmware_file_entry registrieren
    Screen->>Screen: firmware_status registrieren
    Screen->>ListUI: mit Platzhalter "Loading..." erstellen
    Screen->>Screen: lv_timer (500 ms Verzögerung)
    Screen->>Handler: sendGcode("$F")
    Screen->>Screen: start_watchdog_timer()
    Screen->>ListUI: Aktionsschaltflächen ausblenden
    Screen->>ListUI: create_loading_spinner()

    loop Für jede Zeile [FILE:...]
        Handler->>Values: firmware_file_entry = line festlegen
        Values->>Parser: onFileEntryUpdate(line)
        Parser->>Parser: Pfad + Größe extrahieren
        Parser->>Screen: all_files_.push_back(RawFile)
        Parser->>ListUI: Beschriftung von update_scan_status()
    end

    Handler->>Values: firmware_file_entry = "[FILE_LIST_END]" festlegen
    Values->>Parser: onFileEntryUpdate("[FILE_LIST_END]")
    Parser->>Screen: finalize_listing()
    Screen->>Screen: stop_watchdog_timer()
    Screen->>Screen: destroy_loading_spinner()
    Screen->>Builder: build_current_view()
    Builder->>Screen: füllt file_entries_
    Screen->>ListUI: updateItemList(file_entries_)
    Screen->>ListUI: Aktionsschaltflächen anzeigen
```

### Persistenz der Master-Liste

`all_files_` wird **bei der Zerstörung einer Ansicht oder beim Wechsel der messageBox nicht geleert**. Das bedeutet:
- Nach der Rückkehr aus einem Bestätigungsdialog wird die vorhandene Liste sofort ohne erneuten Scan angezeigt.
- `all_files_` wird nur explizit durch `start_sd_listing()` (neuer Scan) oder bei einem SD-Fehler geleert.

---

## 8. Navigation im lokalen Verzeichnis

### 8.1 Modell

```mermaid
graph TD
    ROOT["/ (root)\nall_files_ gefiltert auf direkte untergeordnete Einträge"]
    D1["/subdir\nDateien + weitere Unterverzeichnisse"]
    D2["/subdir/deep\nnur Dateien"]

    ROOT -->|"Benutzer wählt den Verzeichniseintrag 'subdir'"| D1
    D1 -->|"Benutzer wählt den Verzeichniseintrag 'deep'"| D2
    D2 -->|"Benutzer wählt das übergeordnete Element '..'"| D1
    D1 -->|"Benutzer wählt das übergeordnete Element '..'"| ROOT
```

Während der Navigation gibt es **keine Anfragen an den Controller**. Jede Verzeichnisänderung baut `file_entries_` aus `all_files_` mithilfe von `build_current_view()` neu auf.

### 8.2 Logik von `build_current_view()`

```mermaid
flowchart TD
    START["build_current_view()\ncurrent_path = e.g. '/subdir'"]
    PREFIX["prefix = current_path + '/'"]
    LOOP["Für jedes RawFile in all_files_"]
    MATCH{"rf.path starts\nwith prefix?"}
    REL["rel = rf.path.substr(prefix.size())"]
    SLASH{"enthält rel '/'?"}
    ADDFILE["file_entries_.emplace_back(rel, rf.size, File)"]
    ADDDIR["dir = rel.substr(0, slash)\nif not in subdirs: subdirs.push_back(dir)"]
    PREPEND["For each dir in subdirs:\nfile_entries_.emplace_back(dir, Dir)"]

    START --> PREFIX --> LOOP --> MATCH
    MATCH -- Nein --> LOOP
    MATCH -- Ja --> REL --> SLASH
    SLASH -- Nein --> ADDFILE --> LOOP
    SLASH -- Ja --> ADDDIR --> LOOP
    LOOP -->|"erledigt"| PREPEND
```

### 8.3 Pfad-Helferfunktionen

| Funktion | Eingabe | Ausgabe |
|---|---|---|
| `get_parent_path(path)` | `/subdir/deep` | `/subdir` |
| `get_parent_path(path)` | `/subdir` | `/` |
| `get_parent_path(path)` | `/` | `/` (keine Aktion) |
| `append_to_path(name)` | `/` + `"subdir"` | `/subdir` |
| `append_to_path(name)` | `/subdir` + `"deep"` | `/subdir/deep` |

### 8.4 Sortierreihenfolge (`compareFileEntries`)

```
1. Parent (..) entry — always first
2. Error / Info placeholder rows — second
3. Files (alphabetical, case-insensitive)
4. Directories (alphabetical, case-insensitive)
```

---

## 9. Modi der Dateiaktionen

Der Hardware-Schalter mit 4 Positionen (oder die Touch-Emulation mit 3 Positionen) steuert, was geschieht, wenn der Benutzer eine Datei auswählt:

```mermaid
stateDiagram-v2
    [*] --> Process_file : screen created\n(reads initial switch position)

    Process_file --> Set_as_macro : Schalter → Position 1
    Set_as_macro --> Delete_file : Schalter → Position 2
    Delete_file --> Process_file_2 : Schalter → Position 3

    Process_file_2 --> Delete_file : Schalter → Position 2
    Delete_file --> Set_as_macro : Schalter → Position 1
    Set_as_macro --> Process_file : Schalter → Position 0
    Process_file --> Process_file_2 : Schalter → Position 3

    note right of Set_as_macro : isDirty()? saveToFile()\non mode exit
    note right of Process_file_2 : Identical to Process_file\n(no rename on grblHAL)
```

### Details zu den Aktionen

| Schalterposition | Symbol | Aktion bei Dateiauswahl |
|---|---|---|
| 0 — `Process_file` | `LV_SYMBOL_DRIVE` | Bestätigung anzeigen → `$F=<path>` → Wechsel zu `statusScreen` |
| 1 — `Set_as_macro` | `ESP3D_SYMBOL_ROBOT` (oder `LV_SYMBOL_FILE`, wenn Makros deaktiviert sind) | Dateiinformationen anzeigen / Makro-Kennzeichnung über `macroManager` umschalten |
| 2 — `Delete_file` | `LV_SYMBOL_TRASH` | Bestätigung anzeigen → `$FD=<path>` → lokale `all_files_` aktualisieren |
| 3 — `Process_file_2` | `LV_SYMBOL_DRIVE` | Wie Position 0 (grblHAL kennt kein Umbenennen) |

#### Verzeichnisauswahl (in jedem Modus)

- **Eintrag „Dir“**: in das Verzeichnis wechseln (lokal, ohne Netzwerkanfrage).
- **Eintrag `..` (übergeordnetes Verzeichnis)**: eine Ebene nach oben (lokal).
- **Fehler-/Info-Zeile**: wird ignoriert (nicht auswählbar).
- **Verzeichnis im Löschmodus**: wird mit `ESP3D_ERROR_BEEP` abgelehnt — nur Dateien können gelöscht werden.

#### Anzeige der Fußzeile

Die Fußzeile zeigt immer das Symbol des aktuellen Aktionsmodus und eine übersetzte Beschriftung. Auf Touch-Hardware dient die linke Zone der Fußzeile gleichzeitig als Schalter zum Durchschalten der Modi (3 Zustände: Run → Macro → Delete).

---

## 10. Interaktionen der Komponenten

### 10.1 Interaktionsdiagramm

```mermaid
graph TD
    subgraph "grblhal_module_files"
        FS["filesScreen\n(files_screen.cpp)"]
    end

    subgraph "cnc_shared"
        MM["macroManager\n(macro_manager.cpp)"]
        SS["statusScreen\n(status_screen.cpp)"]
        MS["mainScreen\n(main_screen.cpp)"]
    end

    subgraph "common_screens"
        LMS["ListMenuScreen"]
        MBS["messageBoxScreen\n(confirm / info / error)"]
    end

    subgraph "CNC-Firmware-Integration"
        GCH["GCodeHandlerService\n(grblHAL-Ziel)"]
        XValues["ESP3DValues\nfirmware_file_entry\nfirmware_status"]
    end

    subgraph "Kernplattform"
        UIM["UIManager\n(Registrierung der Ansichten)"]
        Settings["ESP3DSettings\nesp3d_macros_enabled"]
    end

    FS -->|"sendGcode($F, $F=, $FD=)"| GCH
    GCH -->|"firmware_file_entry-Updates"| XValues
    XValues -->|"onFileEntryUpdate-Callback"| FS
    XValues -->|"on_firmware_status_update-Callback"| FS
    FS -->|"create / updateItemList"| LMS
    FS -->|"show_confirmation\nshow_information\nshow_error"| MBS
    FS -->|"isMacro / toggleMacro\nisDirty / saveToFile"| MM
    FS -->|"setInitialState (JobStatus)"| SS
    FS -->|"Zurückwechsel zu"| MS
    FS -->|"registerScreen\ngetComponent"| UIM
    FS -->|"readByte macros_enabled"| Settings

    style FS fill:#2a4a7f,color:#fff
```

### 10.2 Lebenszyklus-Ereignisse des Bildschirms

| Ereignis | Handler | Wirkung |
|---|---|---|
| Bildschirm erstellt | `create()` → `onScreenCreated()` | Registrierung der Werte; Entscheidung zwischen Scan und Wiederverwendung der Liste |
| LVGL `LV_EVENT_DELETE` | `onScreenDestroy()` | Abmeldung vom UIManager; C++-Instanz löschen |
| `prepareForDestruction()` | Wird vor jedem Übergang aufgerufen | Watchdog stoppen; Registrierung beenden; Spinner ausblenden; Makros speichern, wenn sie geändert wurden |
| `redirect_target_` gesetzt | Anfang von `create()` | Verzögerter Redirect über `lv_timer`; überspringt den vollständigen Bildschirmaufbau |

### 10.3 Übergangsziele

| Benutzeraktion | Zielbildschirm |
|---|---|
| Bestätigen des Jobstarts | `statusScreen` (JobStatus / Steuerungsmodus) |
| Zurück-Taste | `mainScreen` |
| Bestätigen/Abbrechen-Dialog wird geschlossen | Kehrt zurück zu `filesScreen` (wird neu erstellt, verwendet `all_files_` wieder) |

---

## 11. Referenz der wichtigsten Funktionen

### 11.1 `process_listing_line(const char *line) → bool`

Parst eine einzelne Zeile, die vom grblHAL-Gcode-Handler ausgegeben wird. Gibt `true` zurück, um fortzufahren, und `false`, wenn die Liste vollständig oder abgebrochen ist.

```
Input variants
  [FILE:/path/name.ext|SIZE:n]  → add RawFile to all_files_
  [FILE_LIST_END]               → finalize_listing()
  [MSG:ERR: ...]                → error state, clear lists
  anything else                 → ignored
```

Speicherguard: Fällt der freie interne Heap unter `MIN_FREE_HEAP_BYTES` (30 KB), wird `finalize_listing()` sofort aufgerufen, um das Einsammeln zu beenden und das bisher Gesammelte anzuzeigen.

### 11.2 `build_current_view()`

Erstellt `file_entries_` aus `all_files_` für das aktuelle Verzeichnis (`current_path`) neu. Direkte Dateikinder werden zu `File`-Einträgen; tiefere Pfade tragen höchstens einen `Dir`-Eintrag für ihre unmittelbare Unterverzeichnis-Komponente bei.

Aufgerufen von: `display_file_list()`, das wiederum von `finalize_listing()` und von jeder lokalen Navigationsaktion aufgerufen wird.

### 11.3 `display_file_list()`

Einziger maßgeblicher Einstiegspunkt zum Befüllen des Listen-Widgets. Ablauf:

1. `build_current_view()` aufrufen.
2. Den Listentitel auf `current_path` aktualisieren.
3. Wenn `file_entries_` leer ist → `no_files`-Info-Meldung anzeigen.
4. Mit `compareFileEntries()` sortieren.
5. Einen `Parent`-Eintrag voranstellen, wenn `current_path != "/"` ist.
6. `ListMenuScreen::updateItemList()` aufrufen.
7. Den Fokus auf `pending_job_selection_index` wiederherstellen, falls gesetzt (Rückkehr nach Abbruch).

### 11.4 `compareFileEntries(a, b) → bool`

Strenge schwache Ordnung für `std::sort`. Priorität: Parent → Error/Info → File (alphabetisch) → Dir (alphabetisch). Case-insensitiv über `strcasecmp`.

### 11.5 `RawFile` (struct)

Interner Speicher für jede von `$F` zurückgegebene Datei. Felder: `path` (vollständiger absoluter Pfad), `size` (Bytezahl als Zeichenkette). Gespeichert in `all_files_` (statisch, bleibt über Bildschirmbesuche hinweg erhalten).

### 11.6 `finalize_listing()`

Gemeinsame Beendigung für den normalen Pfad am Ende der Liste und den Abbruchpfad bei wenig Speicher / Stillstand:

1. `stop_watchdog_timer()`
2. `list_state = Done`, `listing_active = false`
3. `destroy_loading_spinner()`
4. `display_file_list()`
5. Aktionsschaltflächen anzeigen

### 11.7 `setRedirectTarget(ESP3DScreenType target)`

Setzt eine einmalige Weiterleitung. Wenn `create()` das nächste Mal aufgerufen wird (z. B. nach dem Schließen einer messageBox), navigiert es sofort zu `target` über einen LVGL-Timer ohne Verzögerung, anstatt den Dateibildschirm neu aufzubauen. Wird nach einem erfolgreichen Jobstart verwendet, um zu `statusScreen` zu springen.

---

## 12. Strategie für Speichersicherheit

Der Heap des ESP32 ist stark begrenzt (siehe [docs/guides/esp32_memory_constraints.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md)). Das Modul verwendet mehrere defensive Muster:

### 12.1 Guard für minimalen freien Heap

```cpp
static const uint32_t MIN_FREE_HEAP_BYTES = 30000; // 30 KB
```

In `process_listing_line()` vor jedem `push_back` geprüft. Wird der Schwellenwert überschritten, wird `finalize_listing()` sofort aufgerufen — der Benutzer erhält die bereits gesammelten Dateien.

### 12.2 Eindämmung von `std::bad_alloc`

Jede `std::vector`-Mutation, die in einem LVGL-Callback-Kontext auftritt, ist in `try/catch(const std::exception&)` eingebettet. Ein nicht abgefangenes `std::bad_alloc` im LVGL-Kontext ruft `std::terminate` auf und startet das Board neu. Im Catch-Block protokolliert die Funktion den Fehler und gibt die teilweise aufgebaute Struktur zurück, ohne die Exception weiterzureichen.

### 12.3 Bewahrung von `file_entries_` über Dialoge hinweg

`prepareForDestruction()` löscht `file_entries_` und `all_files_` **absichtlich nicht**. Dadurch bleibt die Verzeichnisansicht des Benutzers über die Rückkehr vom Bestätigungsdialog hinweg erhalten (Start bestätigen, Löschen bestätigen, abbrechen). Die Listen werden nur geleert durch:

- `start_sd_listing()` — explizite Aktualisierung
- `on_firmware_status_update()` — SD-Karten-Fehler
- `process_listing_line()` — Fehlerzeile beim Mounten

### 12.4 `new (std::nothrow)` für die Bildschirm-Instanz

```cpp
files_screen_obj_instance = new (std::nothrow) ListMenuScreen(...);
```

Verhindert, dass ein geworfenes `std::bad_alloc` entkommt. Null wird sofort geprüft; bei einem Fehler gibt die Funktion zurück, ohne die Ansicht anzuzeigen.

---

## 13. Abhängigkeiten

### 13.1 Abhängigkeiten zur Compile-Zeit

| Abhängigkeit | Modul | Rolle |
|---|---|---|
| `ListMenuScreen` | [common_screens.md](common_screens.md) | Basis-Widget für die scrollbare Dateiliste |
| `messageBoxScreen` | [common_screens.md](common_screens.md) | Bestätigungs- und Fehlerdialoge |
| `macroManager` | [cnc_shared.md](cnc_shared.md) | Makro-Kennzeichnung und Persistenz auf der Seite des CNC-Handbediengeräts |
| `statusScreen` | [cnc_shared.md](cnc_shared.md) | Zielansicht nach dem Auftragsstart |
| `mainScreen` | [cnc_shared.md](cnc_shared.md) | Ziel der Rückwärtsnavigation |
| `ESP3DGCodeHandlerService` | [cnc_grblhal.md](cnc_grblhal.md) | Sendet die Befehle `$F`, `$F=`, `$FD=` |
| `ESP3DValues` | [values.md](values.md) | Stellt die Callbacks `firmware_file_entry` und `firmware_status` bereit |
| `ESP3DSettings` | [esp3d_core.md](esp3d_core.md) | Liest die Einstellung `esp3d_macros_enabled` |
| `ESP3DTranslationService` | [translations.md](translations.md) | Lokalisierte UI-Texte |
| `UIManager` | [ui_core.md](ui_core.md) | Registrierung von Ansichten und Nachschlagen von Komponenten |
| `VirtualButtonsComponent` | [ui_components.md](ui_components.md) | Aktionsschaltflächen und Auslesen der Schalterstellung |
| `esp3d_resources` | [ui_core.md](ui_core.md) | Bildbeschreibungen (`ok_b`, `refresh_b`, `back_b` usw.) |

### 13.2 Zur-Laufzeit-Registrierungen von Werten

| `ESP3DValuesIndex` | Richtung | Zweck |
|---|---|---|
| `firmware_file_entry` | Registrierung | Erhält jede geparste Zeile `[FILE:...]` und den Sentinel `[FILE_LIST_END]` |
| `firmware_status` | Registrierung | Erkennt einen Status mit dem Präfix `"error:"`, um die Dateiliste bei einem SD-Fehler abzubrechen |

Beide Registrierungen werden in `create()` eingerichtet und in `prepareForDestruction()` wieder abgebaut. `start_sd_listing()` meldet `firmware_file_entry` vorsorglich ab und wieder an, um eine doppelte Registrierung über mehrere Aktualisierungszyklen hinweg zu verhindern.

### 13.3 Verwandte grblHAL-Ansichten

| Ansicht | Modul | Beziehung |
|---|---|---|
| Ansichts-Router | [grblhal_module_screen_router.md](grblhal_module_screen_router.md) | Leitet `createScreen(ESP3DScreenType::files)` weiter |
| Verbindungsstatus | [grblhal_module_connection_status.md](grblhal_module_connection_status.md) | Unabhängig; wird in der Haupt- und der Statusansicht angezeigt |
| Werkzeugwechsel | [grblhal_module_change_tool.md](grblhal_module_change_tool.md) | Wird gestartet, wenn der Controller einen Werkzeugwechsel meldet |
| Sonde | [grblhal_module_probe.md](grblhal_module_probe.md) | Unabhängiger Sonden-Workflow |

Für die entsprechenden Implementierungen der Dateien-Ansicht in anderen Firmware-Zielen siehe [fluidnc_module_files.md](fluidnc_module_files.md) (ereignisgesteuert, Scan pro Verzeichnis) und [grbl_module_files.md](grbl_module_files.md) (Hintergrund-Scan-Aufgabe mit `dirent`).

---

## a14 Änderungen

- **Sortiervergleich korrigiert.** `std::sort` erfordert eine strikte schwache Ordnung (`compare(x, x)` muss false ergeben). Das vorherige frühzeitige `return true` für Parent-/Error-/Info-Einträge hat diese Bedingung verletzt, wenn zwei solche Einträge verglichen wurden (nicht definiertes Verhalten, möglicher Absturz). Die Einträge werden jetzt zuerst nach Rang sortiert: Parent, dann Error / Info, dann Dateien, dann Verzeichnisse; Parent / Error / Info sind untereinander gleichwertig.
- **Fehler während einer Auflistung.** Ein Firmware-Fehlerstatus während einer Auflistung (Prüfung des Präfix ohne Beachtung der Groß-/Kleinschreibung: Handler veröffentlichen `ERROR:<code>` oder `Error:…`) zeigt die übersetzte Meldung `no_sd_card`: Ein Fehler an dieser Stelle bedeutet, dass die Karte fehlt oder nicht lesbar ist (zum Beispiel FluidNC 4.x `sdmmc_card_init failed`, 3.x `Failed to mount device`). `last_error_status` wird an dieser Stelle nicht gelesen, da der Handler `firmware_status` bereits vorher veröffentlicht und darin noch der vorherige Fehler steht; der rohe Firmware-Text bleibt in den Logs und im Meldungsverlauf erhalten.
- Die Listenzeilen kommen über `firmware_file_entry` ein, einen Stream-Wert, der nie zusammengeführt oder übersprungen wird und mit `set_value_wait()` vom Handler gesetzt wird, sodass ein Burst aus Zeilen bei 115200 Baud nicht mehr abgeschnitten wird (siehe [values.md](values.md)).
