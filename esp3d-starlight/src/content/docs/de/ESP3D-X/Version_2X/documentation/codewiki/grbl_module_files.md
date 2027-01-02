---
title: "grbl_module_files"
---

# grbl_module_files

## Übersicht

Das Modul `grbl_module_files` implementiert die **Dateien-Ansicht** für das GRBL-CNC-Firmware-Ziel. Es stellt eine per Touch und Encoder bedienbare Oberfläche bereit, um die **lokale SD-Karte des CNC-Handbediengeräts** zu durchsuchen, G-code-Jobs zu starten, Makros zu verwalten, Dateien umzubenennen und Dateien zu löschen.

> **GRBL-Abgrenzung**: Anders als FluidNC (siehe [fluidnc_module_files.md](fluidnc_module_files.md)) stellt GRBL kein firmwareseitiges SD-Karten- oder Dateilisten-Protokoll bereit. Alle Dateioperationen richten sich daher auf die eigene SD-Karte des Handbediengeräts, und die Jobs werden Zeile für Zeile vom G-code-Host gestreamt, statt remote ausgelöst zu werden.

**Quelldatei**: `main/display/cnc/grbl/screens/files_screen.cpp`  
**Namespace**: `filesScreen`  
**Übergeordnetes Modul**: [grbl_module.md](grbl_module.md) → [UI_Framework_&_Screens](UI_Framework_and_Screens.md)

---

## Inhaltsverzeichnis

1. [Zweck und Umfang](#zweck-und-umfang)
2. [Architekturübersicht](#architekturübersicht)
3. [Wichtige Datenstrukturen](#wichtige-datenstrukturen)
4. [Diagramm der Komponenteninteraktion](#diagramm-der-komponenteninteraktion)
5. [Subsystem für den asynchronen Datei-Scan](#asynchrones-datei-scan-subsystem)
6. [Datei-Aktionsmodi](#modi-für-dateiaktionen)
7. [Lebenszyklus der Ansicht](#lebenszyklus-der-ansicht)
8. [Navigations- und Übergangsablauf](#navigations--und-übergangsablauf)
9. [Datenfluss](#datenfluss)
10. [Zustandsmaschine](#zustandsautomat)
11. [Muster für Speichersicherheit](#muster-für-speichersicherheit)
12. [Abhängigkeiten](#abhängigkeiten)
13. [Verwandte Module](#verwandte-module)

---

## Zweck und Umfang

`grbl_module_files` ist verantwortlich für:

| Zuständigkeit | Details |
|---|---|
| **SD-Durchsuchen** | Listet Dateien und Verzeichnisse von der lokalen SD-Karte des Handbediengeräts über `globalFs` auf |
| **Jobstart** | Streamt G-code-Dateien Zeile für Zeile zu GRBL über `gcodeHostService.addStream()` |
| **Erweiterungsfilterung** | Akzeptiert nur Dateien, die der konfigurierten Erweiterungsliste entsprechen (NVS-Einstellung `esp3d_files_extensions`) |
| **Verzeichnisnavigation** | Navigiert in Unterverzeichnisse und zurück zum übergeordneten Verzeichnis, mit laufender Pfadverfolgung |
| **Dateioperationen** | Umbenennen und Löschen von Dateien (Verzeichnisse nur zur Navigation) |
| **Makroverwaltung** | Markiert/entmarkiert Dateien als Makros über `macroManager`; speichert beim Verlassen des Modus oder der Ansicht |
| **Umschalten des Aktionsmodus** | Wechselt zwischen vier Betriebsmodi per Hardware-Schalter oder Touch-Bereich in der Fußzeile |
| **Asynchrones Scannen** | Führt die `readdir`-Schleife der SD-Karte in einer separaten FreeRTOS-Task aus, damit der LVGL-Spinner animiert bleibt |

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "LVGL Task (Core 1)"
        CREATE["filesScreen::create()"]
        SCAN_TIMER["scan_check_timer_cb\n(Abfrage alle 250 ms)"]
        DISPLAY["display_file_list()"]
        BUTTONS["Button-/Switch-Callbacks"]
        HANDLERS["Handler für Dateiaktionen"]
    end

    subgraph "Scan Task (beliebiger Core)"
        SCAN_TASK["file_scan_task()"]
        GLOBALFS["globalFs\n(opendir / readdir / stat)"]
    end

    subgraph "Shared State (volatile Flags)"
        FLAGS["scan_completed\nscan_result_valid\nscan_cancel_requested\nscan_error\nscan_entries_count"]
        STAGING["staging_entries_\n(vom Scan-Task geschrieben)"]
        ENTRIES["file_entries_\n(Eigentum des LVGL-Tasks)"]
    end

    subgraph "UI-Ebene"
        LMS["ListMenuScreen"]
        SPINNER["Loading spinner\n+ status label"]
        FOOTER["Footer\n(action-mode indicator)"]
    end

    subgraph "Services"
        GCODE["gcodeHostService\n.addStream()"]
        MACROS["macroManager"]
        SETTINGS["esp3dXsettings"]
        TRANS["esp3dTranslationService"]
    end

    CREATE --> LMS
    CREATE --> SCAN_TASK
    SCAN_TASK --> GLOBALFS
    GLOBALFS --> STAGING
    SCAN_TASK --> FLAGS
    SCAN_TIMER --> FLAGS
    SCAN_TIMER --> STAGING
    SCAN_TIMER --> ENTRIES
    ENTRIES --> DISPLAY
    DISPLAY --> LMS
    BUTTONS --> HANDLERS
    HANDLERS --> GCODE
    HANDLERS --> MACROS
    HANDLERS --> SETTINGS
    CREATE --> SPINNER
    SCAN_TIMER --> SPINNER
    CREATE --> FOOTER
    HANDLERS --> TRANS
```

Das Design erzwingt eine strikte **Trennung zweier Threads**:

- Der **Scan-Task** schreibt nur in `staging_entries_` und in volatile Flag-Variablen.
- Der **LVGL-Task** liest `staging_entries_` erst, nachdem `scan_completed` gesetzt ist (sequenzierter Handoff), und tauscht sie dann atomar in `file_entries_`.
- LVGL-Widget-Aufrufe werden **niemals** vom Scan-Task aus ausgeführt.

---

## Wichtige Datenstrukturen

### `FileEntry`

Stellt einen einzelnen Eintrag in der Dateiliste dar.

```cpp
struct FileEntry {
    std::string name;   // Display name (filename or "..")
    std::string size;   // File size as decimal string; empty for non-files
    enum class Type : uint8_t {
        File,    // Regular file matching the extension filter
        Dir,     // Subdirectory — navigation only
        Parent,  // ".." entry — go up one level
        Info,    // Non-selectable informational row ("Loading…", "No files")
        Error    // Non-selectable error row ("No SD card", "SD card error")
    } type;
};
```

`Info`- und `Error`-Einträge werden über `ui_manager.tagListNodeNonSelectable()` als nicht auswählbar markiert, damit der Benutzer nicht versehentlich darauf reagiert.

### `FileListState`

Verfolgt den Lebenszyklus des asynchronen Scans, nur für den LVGL-Task sichtbar:

| Zustand | Bedeutung |
|---|---|
| `Idle` | Kein Scan läuft oder Liste wurde ausdrücklich geleert |
| `Done` | Scan erfolgreich abgeschlossen; `file_entries_` ist gefüllt |
| `Error` | Scan fehlgeschlagen (keine SD-Karte oder Fehler beim Öffnen des Verzeichnisses) |

### `FileActionMode`

Steuert, was passiert, wenn ein Dateieintrag ausgewählt wird oder die OK-Taste gedrückt wird:

| Wert | Switch-Position | Symbol | Aktion |
|---|---|---|---|
| `Process_file` | 0 | `LV_SYMBOL_DRIVE` | Job über den G-code-Host starten |
| `Set_as_macro` | 1 | `ESP3D_SYMBOL_ROBOT` | Dateiinformationen anzeigen / Makro-Flag umschalten |
| `Rename_file` | 2 | `LV_SYMBOL_EDIT` | Eingabeansicht zum Umbenennen öffnen |
| `Delete_file` | 3 | `LV_SYMBOL_TRASH` | Das Löschen bestätigen und die Datei löschen |

Der aktive Modus ist immer im Fußzeilentext widergespiegelt (Symbol + übersetzte Bezeichnung).

### Statusvariablen des asynchronen Scans

| Variable | Geschrieben von | Gelesen von | Rolle |
|---|---|---|---|
| `staging_entries_` | Scan-Task | LVGL-Task (nach dem Handoff) | Zwischenspeicher für den Scan |
| `file_entries_` | nur LVGL-Task | nur LVGL-Task | Aktuelle, angezeigte Liste |
| `scan_completed` *(volatile)* | Scan-Task | LVGL-Task | Signal für den Abschluss |
| `scan_result_valid` *(volatile)* | Scan-Task | LVGL-Task | Ob der Scan erfolgreich war |
| `scan_cancel_requested` *(volatile)* | LVGL-Task | Scan-Task | Kooperatives Stoppsignal |
| `scan_error` *(volatile)* | Scan-Task | LVGL-Task | Fehlertyp bei einem Fehler |
| `scan_entries_count` *(volatile)* | Scan-Task | LVGL-Task | Echtzeit-Zähler für die Beschriftung des Spinners |
| `pending_rescan` | LVGL-Task | LVGL-Task (Timer) | Erneuter Scan nach kooperativeem Abbruch erforderlich |

---

## Diagramm der Komponenteninteraktion

```mermaid
graph LR
    subgraph "grbl_module_files"
        FS["filesScreen"]
    end

    subgraph "Basisschicht der Benutzeroberfläche"
        LMS["ListMenuScreen\n(list_menu_screen)"]
        VB["VirtualButtonsComponent"]
        MBS["messageBoxScreen"]
        IS["inputScreen"]
    end

    subgraph "Gemeinsame CNC-Ansichten"
        SS["statusScreen\n(Übergangsziel)"]
        MS["mainScreen\n(Zurück-Ziel)"]
        MM["macroManager"]
    end

    subgraph "Plattformdienste"
        GFS["globalFs\n(lokaler SD-Zugriff)"]
        GHS["gcodeHostService\n(Job-Streaming)"]
        XS["esp3dXsettings\n(Erweiterungen, Makro-Flag)"]
        TS["esp3dTranslationService"]
        UM["UIManager"]
    end

    FS -- "besitzt" --> LMS
    FS -- "besitzt" --> VB
    FS -- "zeigt Modalfenster an" --> MBS
    FS -- "zeigt Modalfenster an" --> IS
    FS -- "wechselt zu" --> SS
    FS -- "wechselt zu" --> MS
    FS -- "laden / speichern / umschalten" --> MM
    FS -- "opendir / readdir / stat\nrename / remove" --> GFS
    FS -- "addStream()" --> GHS
    FS -- "readByte / readString" --> XS
    FS -- "translate()" --> TS
    FS -- "register / unregister\ngetComponent" --> UM
```

---

## Asynchrones Datei-Scan-Subsystem

Das Scan-Subsystem folgt dem von `languages_screen` etablierten Muster, fügt jedoch eine **kooperative Abbrechung** hinzu, um eine schnelle Verzeichnisnavigation zu bewältigen, ohne einen Task zwangsweise zu beenden, der möglicherweise eine Dateisystemsperre hält.

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task
    participant TIMER as scan_check_timer (250 ms)
    participant TASK as file_scan_task (FreeRTOS)
    participant FS as globalFs (SD)

    LVGL->>LVGL: start_sd_listing()
    LVGL->>LVGL: Schaltflächen ausblenden, Spinner anzeigen
    LVGL->>LVGL: scan_check_timer erstellen
    LVGL->>TASK: launch_scan_task()

    loop readdir-Schleife
        TASK->>FS: accessFS / opendir / readdir / stat
        TASK->>TASK: scan_cancel_requested prüfen
        TASK->>TASK: Eintrag zu staging_entries_ hinzufügen
        TASK->>TASK: scan_entries_count aktualisieren (volatile)
    end

    TASK->>FS: closedir / releaseFS
    TASK->>TASK: set scan_result_valid\nset scan_completed = true
    TASK->>TASK: vTaskDelete(nullptr)

    loop alle 250 ms
        TIMER->>TIMER: scan_completed-Flag prüfen
        alt Scan läuft noch
            TIMER->>LVGL: Spinner-Beschriftung mit scan_entries_count aktualisieren
        else Scan abgeschlossen
            TIMER->>TIMER: lv_timer_delete(scan_check_timer)
            TIMER->>LVGL: destroy_loading_spinner()
            TIMER->>LVGL: Schaltflächen anzeigen
            alt Ergebnis gültig
                TIMER->>LVGL: staging_entries_ → file_entries_ austauschen
                TIMER->>LVGL: display_file_list()
            else Fehler
                TIMER->>LVGL: display_message(error text)
            end
        end
    end
```

### Ablauf der kooperativen Abbrechung

Wenn der Benutzer in ein Unterverzeichnis navigiert, während ein Scan noch läuft:

```mermaid
flowchart TD
    A[Benutzer navigiert im Verzeichnis] --> B{scan_task_handle != nullptr?}
    B -- Ja --> C["scan_cancel_requested = true\npending_rescan = true"]
    C --> D["Scan-Task verlässt die readdir-Schleife\nbeim nächsten Iterationscheck"]
    D --> E["scan_completed = true\n(Task löscht sich selbst)"]
    E --> F["scan_check_timer wird ausgelöst: scan_completed"]
    F --> G{pending_rescan?}
    G -- Ja --> H["pending_rescan = false\nlaunch_scan_task() für neuen Pfad"]
    H --> I["250-ms-Polling wieder aufnehmen"]
    G -- Nein --> J["Normaler Anzeigepfad"]
    B -- Nein --> K["launch_scan_task() sofort"]
```

> **Warum kooperativ und nicht erzwungen?** `vTaskDelete` an einem Task mitten in `accessFS` könnte den Dateisystem-Mutex gesperrt lassen und bei späteren SD-Zugriffen zu einem Deadlock führen. Der Task prüft `scan_cancel_requested` selbst, schließt das Verzeichnis sauber und wird anschließend beendet.

---

## Modi für Dateiaktionen

Die Modusauswahl wird durch Hardware-Schalterereignisse (`LV_EVENT_SWITCH_PRESSED`) ausgelöst oder, wenn `ESP3D_HARDWARE_SWITCH_FEATURE` nicht definiert ist, durch eine Touch-fähige Zone in der Fußzeile, die durch die vier Zustände durchschaltet.

```mermaid
stateDiagram-v2
    [*] --> Process_file : Anfang (Schalterstellung 0)
    Process_file --> Set_as_macro : Schalter → 1
    Set_as_macro --> Rename_file : Schalter → 2
    Rename_file --> Delete_file : Schalter → 3
    Delete_file --> Process_file : Schalter springt zurück → 0

    Set_as_macro --> Process_file : Schalter → 0\n(speichert zuerst geänderte Makros)
    Rename_file --> Process_file : Schalter → 0
    Delete_file --> Process_file : Schalter → 0

    note right of Set_as_macro
        macroManager::saveToFile()
        wird bei jedem Verlassen aufgerufen, wenn isDirty()
    end note
```

### Verhalten pro Modus beim Klick auf eine Datei

```mermaid
flowchart TD
    CLICK["File entry clicked\nor OK button pressed"] --> TYPE{Eintragstyp?}
    TYPE -- Übergeordnet --> NAV_UP["get_parent_path()\nstart_sd_listing()"]
    TYPE -- Verz --> NAV_DOWN["append_to_path()\nstart_sd_listing()"]
    TYPE -- Datei --> MODE{current_file_action_mode?}

    MODE -- Process_file --> CONFIRM_LAUNCH["messageBoxScreen::show_confirmation()\n→ onConfirmJobLaunch()"]
    MODE -- Set_as_macro --> INFO_CHECK{Einstellung macros_enabled?}
    INFO_CHECK -- aktiviert --> INFO_ACTION["InformationWithAction-Dialog\n(Makro-Umschalttaste + OK)"]
    INFO_CHECK -- deaktiviert --> INFO_SIMPLE["Einfacher Informationsdialog\n(Pfad + Größe, nur OK)"]
    MODE -- Rename_file --> RENAME["inputScreen::show_text_input()\n→ onFileRenamed()"]
    MODE -- Delete_file --> CONFIRM_DEL["messageBoxScreen::show_confirmation()\n→ onConfirmFileDelete()"]

    CONFIRM_LAUNCH -- Erfolg --> STATUS_SCREEN["statusScreen::setInitialState(JobStatus, Control)\n→ Übergang zu status_screen"]
    CONFIRM_LAUNCH -- Fehler --> ERR_BOX["messageBoxScreen::show_error()"]
    CONFIRM_DEL -- Erfolg --> UPDATE_LIST["Remove from file_entries_\nRebuild display in-place\nRestore focus index"]
    CONFIRM_DEL -- Fehler --> ERR_BOX2["messageBoxScreen::show_error()"]
    RENAME -- Erfolg --> RESORT["Update entry name\nRe-sort file_entries_\nFind new position\nRestore focus"]
```

### Matrix für Verzeichnis- und Dateioperationen

| Operation | Datei | Verzeichnis | Übergeordnet (`..`) |
|---|---|---|---|
| Verarbeiten (Auftrag ausführen) | ✅ Bestätigung → Stream | ❌ Fehlerpiepton | ❌ |
| Als Makro festlegen | ✅ Info-Dialog + Umschalter | ❌ Fehlerpiepton | ❌ |
| Umbenennen | ✅ Texteingabe-Ansicht | ❌ Fehlerpiepton | ❌ |
| Löschen | ✅ Bestätigung → Löschen | ❌ Fehlerpiepton | ❌ |
| Klick (beliebiger Modus) | Je nach Modus (siehe oben) | ✅ In das Verzeichnis navigieren | ✅ Aus dem Verzeichnis navigieren |

---

## Lebenszyklus der Ansicht

```mermaid
flowchart TD
    ROUTER["createScreen(ESP3DScreenType::files)\n[grbl_module_screen_router]"]
    --> B{redirect_target_ gesetzt?}

    B -- Ja --> REDIRECT["createScreen(redirect_target_)\nverzögert über lv_timer 0 ms\nredirect_target_ zurücksetzen"]
    B -- Nein --> C["Zustand des Übergangs zurücksetzen\nesp3d_files_extensions lesen\nSchalterstellung lesen"]

    C --> D["initial_entries erstellen: Info('Loading…')"]
    D --> E["new (nothrow) ListMenuScreen(…)"]
    E --> TOUCH_CHECK{Hardware-Schalter\nverfügbar?}
    TOUCH_CHECK -- Nein --> FOOTER_ZONE["setFooterActionZoneEnabled(true, 4)\n(Touch schaltet der Reihe nach 4 Modi durch)"]
    TOUCH_CHECK -- Ja --> FORCE_FOOTER["forceFooterDisplay(true)\n(Modus Hardware-Schalter)"]
    FOOTER_ZONE --> FORCE_FOOTER

    FORCE_FOOTER --> G["registerScreen(ESP3DScreenType::files)"]
    G --> H["onScreenDestroy registrieren (LV_EVENT_DELETE)\nswitch_event_cb registrieren (LV_EVENT_SWITCH_PRESSED)"]
    H --> I["onScreenCreated()\nFußzeile für den initialen Modus aktualisieren"]

    I --> J{file_entries_ leer?}
    J -- Ja --> K["lv_timer (500 ms Verzögerung)\n→ start_sd_listing()"]
    J -- Nein --> L["display_file_list()\n(erhaltene Liste wiederverwenden)"]

    K --> M["Asynchroner Scan → scan_check_timer_cb → display_file_list()"]

    DESTROY["Zurück / Auftrag gestartet / extern"] --> Q["prepareForDestruction()"]
    Q --> R["scan_cancel_requested = true\nscan_check_timer löschen\nSpinner zerstören\nEvent-Callbacks entfernen\nListMenuScreen::prepareForDestruction()"]
    R --> S["LVGL LV_EVENT_DELETE → onScreenDestroy()"]
    S --> T["unregisterScreen()\ndelete files_screen_obj_instance"]
```

### Wichtige Invariante des Lebenszyklus

`file_entries_` wird in `prepareForDestruction()` **niemals geleert**. Die Liste bleibt über modale Übergänge hinweg bestehen (Bestätigungsdialog → Abbrechen → zurück zur Dateiansicht), sodass die Scrollposition des Benutzers und der Dateiinhalt erhalten bleiben, ohne dass ein teurer erneuter Scan nötig ist. Die Liste wird nur geleert durch:

| Auslöser | Funktion |
|---|---|
| Benutzer klickt auf die Schaltfläche **Refresh** | `onRefreshButtonRelease()` |
| Neuer Scan startet (auch nach der Verzeichnisnavigation) | `start_sd_listing()` |

---

## Navigations- und Übergangsablauf

```mermaid
flowchart LR
    MAIN["main_screen"] -- "Menüpunkt Files" --> FILES["files_screen\n(grbl_module_files)"]

    FILES -- "Schaltfläche Back" --> MAIN
    FILES -- "Auftrag erfolgreich gestartet" --> STATUS["status_screen\n(JobStatus / Control mode)"]
    FILES -- "Datei umbenennen" --> INPUT["input_screen\n(Text, max. 255 Zeichen)"]
    INPUT -- "OK / Abbrechen" --> FILES
    FILES -- "Bestätigung für Starten / Löschen\nDateiinformationen / Fehler" --> MSGBOX["message_box_screen"]
    MSGBOX -- "OK / Abbrechen / Aktion" --> FILES
    FILES -- "redirect_target_ set" --> TARGET["beliebiger Zielbildschirm\n(Timer mit 0 ms Verzögerung)"]
```

Der Mechanismus `redirect_target_` erlaubt anderen Ansichten, eine Weiterleitung auf die Dateiansicht anzufordern: `setRedirectTarget(target)` speichert das Ziel; `create()` erkennt es, setzt die Flag zurück und plant `createScreen(target)` über einen `lv_timer` ohne Verzögerung. Dies verhindert verschachtelte Erzeugungsafrufe.

---

## Datenfluss

```mermaid
flowchart TD
    SD[("Lokale SD-Karte\n/sd/...")] -->|globalFs readdir + stat| STAGING["staging_entries_\n(Scan-Task)"]
    STAGING -->|Tausch nach scan_completed| ENTRIES["file_entries_\n(LVGL-Task)"]
    ENTRIES -->|Sortierung + optionaler Parent-Eintrag| DISPLAY_LIST["display_entries (lokal statisch)"]
    DISPLAY_LIST -->|"updateItemList()"| LMS["ListMenuScreen → LVGL-Listen-Widget"]
    LMS -->|displayFileItem-Callback| ROWS["Angezeigte Zeilen\n(Icon + Beschriftung)"]

    SETTINGS["esp3dXsettings\nesp3d_files_extensions"] -->|"hasValidExtension()"| STAGING
    SETTINGS2["esp3dXsettings\nesp3d_macros_enabled"] -->|Makrosymbol anzeigen?| ROWS
    MACROS["macroManager\n(JSON auf SD-Karte)"] -->|"isMacro()"| ROWS
    MACROS -->|"toggleMacro()\nsaveToFile()"| MACROS

    ROWS -->|Dateiklick / OK-Taste| HANDLER["Aktionshandler"]
    HANDLER -->|"addStream(path, admin)"| GHS["gcodeHostService\n→ GRBL über serielle Schnittstelle / BT / USB"]
    HANDLER -->|"rename() / remove()"| SD
```

### Filterung nach Dateiendungen

`esp3d_files_extensions` enthält eine semikolongetrennte Liste (z. B. `gcode;gco;nc;tap;txt`). Der Scan-Task ruft `hasValidExtension()` für jeden `DT_REG`-Eintrag mit **exakter Token-Übereinstimmung** und Sentinel-Semikola auf, was partielle Treffer verhindert (z. B. würde `g` nicht zu `gco` passen). Der Vergleich erfolgt ohne Beachtung der Groß-/Kleinschreibung. Der Sonderwert `*` umgeht die Filterung und akzeptiert alle Dateien.

### Sortierreihenfolge der Einträge

Nach Abschluss des Scans wird `file_entries_` mit `compareFileEntries()` sortiert:

1. `Parent` immer zuerst
2. `Error` / `Info` an zweiter Stelle (Einfügereihenfolge beibehalten)
3. `File` vor `Dir` (Dateien sind der Hauptinhalt)
4. Innerhalb desselben Typs: alphabetisch ohne Beachtung der Groß-/Kleinschreibung (`strcasecmp`)

---

## Zustandsautomat

### Zustand Vollbild

```mermaid
stateDiagram-v2
    [*] --> Creating : create()
    Creating --> Scanning : start_sd_listing()
    Scanning --> Displaying : scan_check_timer (Erfolg)
    Scanning --> ShowingError : scan_check_timer (SD-Fehler)
    Scanning --> CancelPending : schnelle Verzeichnisnavigation während des Scans
    CancelPending --> Scanning : pending_rescan → Neustart für neuen Pfad
    Displaying --> Modal : Dateiaktion (bestätigen / umbenennen / Informationen)
    Modal --> Displaying : Modal geschlossen (Dateiliste erhalten)
    ShowingError --> Scanning : Refresh-Schaltfläche
    Displaying --> Scanning : Refresh-Schaltfläche oder Verzeichnisnavigation
    Displaying --> [*] : Back-Schaltfläche oder Job gestartet
    ShowingError --> [*] : Back-Schaltfläche
```

### Aktualisierung beim Löschen am Ort

Anstatt nach einem erfolgreichen Löschen erneut zu scannen, führt das Modul eine optimistische lokale Aktualisierung durch, um die Verzögerung eines vollständigen SD-Rescans zu vermeiden:

```mermaid
flowchart LR
    DEL_OK["Löschen auf SD erfolgreich"] --> REMOVE["Eintrag aus file_entries_ löschen"]
    REMOVE --> REBUILD["Rebuild display_entries\n(with Parent if not at root)"]
    REBUILD --> CLAMP["pending_job_selection_index auf die neue Listengröße begrenzen"]
    CLAMP --> UPDATE["updateItemList() → LVGL-Liste"]
    UPDATE --> MOVE["move_to_index(new_selection_index)"]
```

Derselbe Ansatz wird beim Umbenennen verwendet: Der Eintrag wird in `file_entries_` aktualisiert, die Liste wird neu sortiert, die neue Position der umbenannten Datei wird ermittelt und `pending_job_selection_index` entsprechend aktualisiert.

---

## Muster für Speichersicherheit

Das Modul ist für einen ESP32 mit stark begrenztem DRAM ausgelegt. Es werden mehrere Schutzmaßnahmen angewendet:

### Heap-Wächter in der Scan-Aufgabe

```
MIN_FREE_HEAP_BYTES = 30 000 bytes
```

Fällt der freie interne Heap während der `readdir`-Schleife unter diesen Schwellenwert, wird der Scan vorzeitig mit den bisher gesammelten Einträgen beendet. Die Beschriftung des Spinners gibt die teilweise Anzahl wieder; die Benutzeroberfläche verhält sich dabei genau wie bei einem normalen Abschluss des Scans.

### `std::bad_alloc`-Auffangstellen

Jedes `std::vector::emplace_back()` oder `insert()`, das im LVGL-Task ausgeführt wird, ist in `try/catch(const std::exception &e)` eingebettet. Bei einem Allokationsfehler wird die vorhandene teilweise Liste beibehalten, oder der Pfad für die leere Liste zeigt eine übersetzte Zeile "Keine Dateien" an, anstatt an `std::terminate` weiterzugeben (was das Board zurücksetzt).

### `new (std::nothrow)` mit Null-Prüfung für das Bildschirmobjekt

```cpp
files_screen_obj_instance =
    new (std::nothrow) ListMenuScreen(…);
if (!files_screen_obj_instance || !files_screen_obj_instance->isValid()) {
    delete files_screen_obj_instance;
    files_screen_obj_instance = nullptr;
    return;  // Previous screen stays active
}
```

### Statische Puffer für wiederkehrende Allokationen

`display_entries`, `initial_entries` und `message_entries` sind in ihren Funktionen als `static` deklariert, um bei jeder Listenaktualisierung wiederholte Heap-Allokationen zu vermeiden, gemäß der im Projekt hinterlegten Coding-Regeln für den eingebetteten ESP32-Speicher.

---

## Abhängigkeiten

### Laufzeitabhängigkeiten

| Komponente | Verwendung |
|---|---|
| `ListMenuScreen` | Basis-Bildschirmklasse, die die scrollbare Liste, die virtuellen Tasten und die Fußzeile enthält |
| `VirtualButtonsComponent` | Drei Tasten: OK/Set, Refresh, Back; `getSwitchPosition()` für den anfänglichen Modus |
| `messageBoxScreen` | Dialoge `show_confirmation`, `show_information`, `show_error`, `InformationWithAction` |
| `inputScreen` | `show_text_input()` zum Umbenennen von Dateien (max. 255 Zeichen) |
| `statusScreen` | Ziel der Transition nach dem Auftragsstart; `setInitialState(JobStatus, Control)` wird vor der Transition aufgerufen |
| `mainScreen` | Ziel der Rückwärtsnavigation |
| `macroManager` | `isMacro()`, `toggleMacro()`, `isDirty()`, `saveToFile()` |
| `gcodeHostService` | `addStream(path, ESP3DAuthenticationLevel::admin, false)` — streamt die G-code-Datei zu GRBL |
| `globalFs` | `accessFS`, `opendir`, `readdir`, `closedir`, `releaseFS`, `stat`, `rename`, `remove` |
| `esp3dXsettings` | `readString(esp3d_files_extensions)`, `readByte(esp3d_macros_enabled)` |
| `esp3dTranslationService` | Alle für den Benutzer sichtbaren Zeichenketten |
| `UIManager` | `registerScreen`, `unregisterScreen`, `getComponent`, `tagListNodeNonSelectable`, `getOrientationAngle` |
| `esp3d_task_create_unpinned` | Erstellt die Scan-FreeRTOS-Task (Stack 4096 Bytes, Priorität idle+1) |
| LVGL-Timer | `lv_timer_create` für die Scan-Abfrage (250 ms), Transition, Bereinigung und verzögerten Start (500 ms) |

### Feature-Guards zur Build-Zeit

| Makro | Wirkung, wenn **nicht** definiert | Wirkung, wenn **definiert** |
|---|---|---|
| `ESP3D_HARDWARE_SWITCH_FEATURE` | Aktionsbereich der Fußzeile aktiviert; Touch schaltet durch 4 Modi | Der Hardware-Schalter steuert nur den Moduswechsel; die Fußzeile dient nur der Anzeige |

---

## Änderungen a14

- **Sortiervergleich korrigiert.** `std::sort` erfordert eine strikte schwache Ordnung (`compare(x, x)` muss false ergeben). Das vorherige frühzeitige `return true` für Parent-/Error-/Info-Einträge verletzte dies, wenn zwei solche Einträge verglichen wurden (nicht definiertes Verhalten, möglicher Absturz). Die Einträge werden jetzt zuerst nach Rang sortiert: Parent, dann Error / Info, dann Dateien, dann Verzeichnisse; Parent / Error / Info sind untereinander gleichwertig.

---

## Verwandte Module

| Modul | Beziehung |
|---|---|
| [grbl_module.md](grbl_module.md) | Übermodul, das alle GRBL-spezifischen Bildschirme und Komponenten zusammenfasst |
| [grbl_module_screen_router.md](grbl_module_screen_router.md) | `createScreen(ESP3DScreenType::files)` leitet zu `filesScreen::create()` weiter |
| [grbl_module_connection_status.md](grbl_module_connection_status.md) | Geschwisterkomponente; teilt den Kontext der GRBL-Transportverbindung |
| [grbl_module_change_tool.md](grbl_module_change_tool.md) | Geschwisterbildschirm im GRBL-Modul, der vom selben Menü aus erreichbar ist |
| [fluidnc_module_files.md](fluidnc_module_files.md) | FluidNC-Gegenstück: verwendet firmwareseitige Datei-Events (`onFileEntryUpdate`) anstelle einer lokalen SD-Scan-Task |
| [common_screens.md](common_screens.md) | Stellt `ListMenuScreen`, `inputScreen`, `messageBoxScreen` bereit — alle werden von diesem Modul verwendet |
| [ui_components.md](ui_components.md) | `VirtualButtonsComponent`, `ListMenuComponent`, `PanelComponent` |
| [cnc_shared.md](cnc_shared.md) | Gemeinsame CNC-Bildschirme: `statusScreen`, `macrosScreen`, `mainScreen`, `macroManager` |


## Design-Dokumente (Repository)

- [files_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/files_screen.md)
