---
title: "GRBL-Modul"
---

# GRBL-Modul

## Übersicht

`grbl_module` ist die **GRBL-Firmware-spezifische UI-Schicht** des Pibot CNC Pendant. Sie stellt einen vollständigen Satz LVGL-Ansichten, eine Overlay-Komponente für den Verbindungsstatus und einen zentralen Ansichts-Router bereit — alle auf das klassische GRBL-CNC-Controller-Protokoll abgestimmt (nicht FluidNC oder grblHAL).

Seine Aufgaben sind:

- Das Parsen und Reagieren auf GRBL-Statusmeldungen (`<Idle|MPos:…>`, `[PRB:…]`, `error:…` usw.) über Registrierungen bei `ESP3DValues`
- Das Anzeigen des Maschinenzustands in Echtzeit (Positionen, Firmware-Status, Pin-Status)
- Die Interaktion des Bedieners mit der Maschine: Werkzeugwechsel, Antasten, Datei-Streaming, Einstellungen
- Das Weiterleiten jeder Anforderung zur Erstellung einer Ansicht an die richtige `create()`-Funktion über einen einzigen `createScreen()`-Dispatcher

Das Modul befindet sich unter `main/display/cnc/grbl/` und wird nur kompiliert, wenn im Build-System das GRBL-CNC-Ziel ausgewählt ist.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph grbl_module["GRBL-Modul - main/display/cnc/grbl/"]
        router["Screen Router\nesp3d_screen_type.cpp\ncreateScreen()"]

        subgraph screens["Ansichten"]
            change_tool["changeTool\nScreen"]
            files["files\nScreen"]
            probe["probe\nScreen"]
            shared_screens["Shared Screens\n(main, jog, status,\nsettings, macros, …)"]
        end

        subgraph components_grbl["GRBL-Komponenten"]
            conn_status["Connection Status\nComponent"]
        end
    end

    subgraph shared_cnc["Shared CNC Screens\nmain/display/cnc/screens/"]
        jog_s["Jog"]
        status_s["Status"]
        main_s["Hauptmodul"]
        settings_s["Einstellungen"]
        macros_s["Makros"]
    end

    subgraph infra["Kerninfrastruktur"]
        values["ESP3DValues\n(observables)"]
        gcode_host["GCode Host\ngcodeHostService"]
        gcode_handler["GRBL GCode\nHandler"]
        globalfs["GlobalFS\n(pendant SD)"]
        ui_mgr["UIManager"]
    end

    router --> change_tool
    router --> files
    router --> probe
    router --> shared_screens
    shared_screens --> shared_cnc

    change_tool --> conn_status
    probe --> conn_status

    change_tool --> values
    files --> values
    probe --> values

    change_tool --> gcode_handler
    files --> gcode_host
    probe --> gcode_handler

    files --> globalfs

    router --> ui_mgr
```

### Wichtige architektonische Einschränkungen

| Einschränkung | Detail |
|---|---|
| **LVGL single-thread** | Alle UI-Operationen laufen auf Core 1. Keine LVGL-Aufrufe aus FreeRTOS-Scan-Tasks. |
| **Ansichtswechsel über Timer** | Zerstörung und Erstellung verwenden `lv_timer_create`, um das Zerstören von Objekten innerhalb von Event-Callbacks zu vermeiden (Makro `ESP3D_TRANSITION_TIMER_BODY`). |
| **Wertaktualisierungen über Registrierungen** | Ansichten registrieren sich für `ESP3DValues`-Observables; die Callbacks werden vom GRBL-GCode-Handler im LVGL-Thread ausgelöst. |
| **Speichersicherheit** | Alle Heap-Allokationen verwenden `std::nothrow` mit expliziten `nullptr`-Prüfungen. Probeparameter werden in einem `std::map` mit statischem Guard pro Ansicht gespeichert. |
| **Kooperativer Abbruch** | Der asynchrone SD-Scan-Task prüft in seiner `readdir`-Schleife ein `scan_cancel_requested`-Flag — er wird niemals zwangsweise beendet. |

---

## Modulkomponenten

### 1. Ansichts-Router

**Datei:** `main/display/cnc/grbl/screens/esp3d_screen_type.cpp`

Ein einzelner `createScreen(ESP3DScreenType)`-Dispatcher, der jeden Enum-Wert von `ESP3DScreenType` auf die entsprechende `create()`-Funktion abbildet. Er ist der **einzige Einstiegspunkt** für die Ansichtsnavigation im GRBL-Modul und wendet Compile-time-Feature-Guards an (`ESP3D_WIFI_FEATURE`, `ESP3D_BT_SERIAL_FEATURE` usw.), damit nicht verwendete Ansichtsarten aus der Binärdatei ausgeschlossen werden.

→ Siehe [grbl_module_screen_router.md](grbl_module_screen_router.md)

---

### 2. Komponente für den Verbindungsstatus

**Datei:** `main/display/cnc/grbl/components/connection_status.h`

Ein leichtgewichtiges LVGL-Overlay-Widget, das in der oberen rechten Ecke jeder Ansicht platziert wird, die ein Feedback zum Verbindungsstatus benötigt. Es registriert sich für die Observables `server_status` und `transport_status`, leitet ein visuelles Icon aus den zweichenstelligen Statuscodes ab und öffnet bei einem Klick den `connection_status_screen`.

| Zeichen | Bedeutung |
|---|---|
| `?` | Getrennt / nicht verbunden |
| `A` | Authentifizierung fehlgeschlagen |
| `T` | Verbindung wird aufgebaut (Transport- oder Server-Handshake) |
| `C` | Verbunden — volle CNC-Steuerung aktiv |
| `.` | Funk aus |

→ Siehe [grbl_module_connection_status.md](grbl_module_connection_status.md)

---

### 3. Ansicht Werkzeugwechsel

**Datei:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`

Benutzeroberfläche für den Werkzeugwechsel an CNC-Maschinen. Unterstützt zwei Modi:

- **SET-Modus (M61Q)** — setzt die aktuelle Werkzeugnummer in der Firmware sofort, ohne Bewegung.
- **CHANGE-Modus (M6T)** — vollständiger automatischer Werkzeugwechsel über das FluidNC-Makro `atc_manual` (Fahrt zur Wechselposition → Pause, damit der Benutzer das Werkzeug einlegt → Sondierung mit langsamem Vorschub).

Nach einem M61Q wird dem Benutzer ein optionaler Sondierungsschritt über eine integrierte **Probe**-Schaltfläche angeboten, die an die Probe-Ansicht weiterleitet und das Ergebnis zurückgibt.

Zustandsmaschine: `IDLE → MOVING_TO_CHANGE → WAITING_USER → PROBING → SUCCESS / FAILED / CANCELLED`

→ Siehe [grbl_module_change_tool.md](grbl_module_change_tool.md)

---

### 4. Dateien-Ansicht

**Datei:** `main/display/cnc/grbl/screens/files_screen.cpp`

Dateibrowser für die **SD-Karte des lokalen CNC-Handbediengeräts** (GRBL hat keine firmwareseitige SD-Karte). Wichtigste Funktionen:

- **Asynchrones Verzeichnis-Scanning** (FreeRTOS-Task) hält den LVGL-Spinner animiert, während die SD-Karte gelesen wird — keine LVGL-Aufrufe im Task, keine Dateisystemaufrufe im LVGL-Thread.
- **Vier Dateiaktions-Modi** (Process/Macro/Rename/Delete), die über einen Hardware-Schalter oder einen Touch-Tipp im Footer umgeschaltet werden.
- **Job-Streaming** über `gcodeHostService.addStream()` — der GCode-Host sendet Zeilen mit `ok`-Flusssteuerung an den angeschlossenen GRBL-Controller.
- Unterstützt das Filtern nach Dateiendungen, Makro-Tags über `MacroManager`, Umbenennen und Löschen.
- Weiterleitungsmechanismus: Nach dem Start eines Jobs wechselt die Ansicht über einen verzögerten Timer zur Status-Ansicht.

→ Siehe [grbl_module_files.md](grbl_module_files.md)

---

### 5. Probe-Ansicht

**Datei:** `main/display/cnc/grbl/screens/probe_screen.cpp`

CNC-Probe-Schnittstelle mit einer **vierstufigen Zustandsmaschine**:

`PRE_CHECK → SEEK → RETRACT → FEED → APPLY_OFFSET`

Vom Benutzer konfigurierbare Parameter pro Achse (Offset, max. Hub, Rückfahrweg, Vorschub) werden in einem statischen `std::map` gespeichert, der das erneute Erstellen der Ansichten überdauert, und über das gemeinsame `inputScreen` bearbeitet. Unterstützt werden bis zu 6 Achsen (X Y Z A B C), die Erkennung einer getrennten Probe über grblHAL `|Pn:O`, Echtzeit-Pin-Anzeigen und eine dynamische Timeout-Berechnung.

→ Siehe [grbl_module_probe.md](grbl_module_probe.md)

---

## Datenfluss: Lebenszyklus der Ansicht

```mermaid
sequenceDiagram
    participant Op as Bediener
    participant Router as createScreen()
    participant Screen as GrblScreen::create()
    participant Values as ESP3DValues
    participant Handler as GRBL-GCode-Handler

    Op->>Router: Navigieren (Taste / Zurück / Menü)
    Router->>Screen: create()
    Screen->>Screen: LVGL-Objekte zuweisen
    Screen->>Values: subscribe(firmware_status, positions, …)

    loop Echtzeit-Aktualisierungen
        Handler-->>Values: update(value, idx)
        Values-->>Screen: callback(idx, value, action)
        Screen->>Screen: Beschriftungen aktualisieren / Zustandsmaschine des Antriebs
    end

    Op->>Screen: Taste / Encoder
    Screen->>Handler: sendGcode(cmd)

    Op->>Screen: Zurück
    Screen->>Screen: prepareForDestruction()
    Screen->>Values: unsubscribe(all)
    Screen-->>Router: createScreen(RETURN_SCREEN) [via lv_timer]
```

---

## Datenfluss: Drosselung der Positionsanzeige

Alle GRBL-Ansichten, die MPos/WPos anzeigen, verwenden ein gemeinsames Drosselungsmuster (Mindestintervall von 250 ms), um zu vermeiden, dass der LVGL-Thread mit Positionsaktualisierungen im 10-Hz-Takt vom GRBL-Controller überflutet wird:

```mermaid
flowchart TD
    A["on_positions_update-Callback\n(Registrierung für ESP3DValues)"] --> B{Vergangene Zeit < 250 ms?}
    B -- ja --> C["Pending-Flag setzen\n(wpos_pending / mpos_pending)\nNeuesten Wert speichern"]
    B -- nein --> D["Beschriftung(en) sofort aktualisieren\nPending-Flag zurücksetzen\nZeitstempel erfassen"]
    C --> E["position_flush_timer_cb\nwird alle 300 ms ausgelöst"]
    E --> F{Irgendein Pending-Flag gesetzt?}
    F -- ja --> G["Alle Achsen aus dem\nESP3DValues-Speicher lesen\nAlle Positionsbeschriftungen aktualisieren\nFlags zurücksetzen"]
    F -- nein --> H["Keine Aktion"]
```

---

## Asynchrones SD-Scan-Muster (Dateien-Ansicht)

Die Dateien-Ansicht verwendet ein striktes Zwei-Ebenen-Eigentümerschaftsmodell, um die Thread-Sicherheit zwischen der FreeRTOS-Scan-Task und dem LVGL-UI-Thread aufrechtzuerhalten:

```mermaid
sequenceDiagram
    participant LVGL as LVGL-Task (Core 1)
    participant Task as Scan-Task (FreeRTOS)
    participant SD as GlobalFS / SD

    LVGL->>Task: xTaskCreate(file_scan_task)
    LVGL->>LVGL: Spinner anzeigen, scan_check_timer starten

    loop Verzeichnis-Scan
        Task->>SD: readdir()
        Task->>Task: An staging_entries_ anhängen
        Task->>Task: Flag scan_cancel_requested prüfen
    end

    Task->>Task: scan_completed = true setzen
    Task->>Task: vTaskDelete(self)

    LVGL->>LVGL: scan_check_timer_cb prüft scan_completed
    LVGL->>LVGL: staging_entries_ → entries_ kopieren
    LVGL->>LVGL: Dateilisten-Benutzeroberfläche neu aufbauen
    LVGL->>LVGL: scan_check_timer löschen
```

**Regel**: Die Scan-Task **ruft niemals** eine `lv_*`-Funktion auf. Der LVGL-Timer **ruft niemals** eine Dateisystemfunktion auf.

---

## Beziehungen zu anderen Modulen

| Modul | Beziehung |
|---|---|
| **fluidnc_module** | Geschwistermodul für die FluidNC-Firmware; identische Ansichtsstruktur, anderer GCode-Handler |
| **grblhal_module** | Geschwistermodul für die grblHAL-Firmware; ergänzt UVW-Achsen, `$376`-Benennung, `|Pn:O`-Tastenerkennung |
| **UI Framework & Screens** | Übergeordnetes Modul; stellt `GenericScreen`, `ListMenuScreen`, `UIManager` und gemeinsame CNC-Ansichten bereit (Hauptansicht, Jog, Status, Einstellungen, Makros) |
| **CNC Firmware Integration** | `ESP3DGCodeHandlerService` (GRBL-Ziel) parst die Antworten des Controllers und gibt Werte an `ESP3DValues` weiter; `gcodeHostService` streamt GCode-Dateien |
| **Core Platform & Infrastructure** | `ESP3DValues`-Observablesystem, `ESP3DSettings` (NVS), Logging-Makros |
| **Storage & Configuration** | `GlobalFileSystem` wird von der Dateien-Ansicht für die SD-Liste, das Umbenennen und das Löschen verwendet |

---

## Index der Submodul-Dokumentation

| Submodul | Beschreibung | Datei |
|---|---|---|
| Screen Router | Zentralisierter `createScreen()`-Dispatcher für alle GRBL-Ansichten | [grbl_module_screen_router.md](grbl_module_screen_router.md) |
| Connection Status Component | Overlay-Widget, das den Verbindungsstatus mit Klick zum Öffnen anzeigt | [grbl_module_connection_status.md](grbl_module_connection_status.md) |
| Change Tool Screen | Werkzeugwechsel M6T / M61Q mit Zustandsmaschine und optionaler Taste | [grbl_module_change_tool.md](grbl_module_change_tool.md) |
| Files Screen | SD-Dateibrowser für das CNC-Handbediengerät mit asynchronem Scan und GCode-Job-Streaming | [grbl_module_files.md](grbl_module_files.md) |
| Probe Screen | 4-stufige CNC-Tastsequenz mit Parametern pro Achse und Pin-Anzeigen | [grbl_module_probe.md](grbl_module_probe.md) |


## Design-Dokumente (Repository)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
