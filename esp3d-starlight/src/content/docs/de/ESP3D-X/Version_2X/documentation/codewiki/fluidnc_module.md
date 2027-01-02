---
title: "FluidNC-Modul"
---

# FluidNC-Modul

## Übersicht

Das `fluidnc_module` stellt die **FluidNC-spezifische UI-Schicht** für die Firmware des Pibot CNC-Handbediengeräts bereit. Sie sitzt am unteren Ende der Hierarchie `UI_Framework_&_Screens` und implementiert drei Betriebsansichten sowie eine gemeinsame Komponente, die spezifisch für das Kommunikationsprotokoll der FluidNC-Firmware sind.

FluidNC verwendet eigene GCode-Erweiterungen und Statusformate (`$SD/List`, `M6T<n>`, `M61Q<n>`, `[PRB:...]`, `$SD/Run=`, `$SD/Delete=`, `$SD/Rename=`), die sich von grbl und grblHAL unterscheiden. Dieses Modul kapselt die gesamte protokollspezifische Logik und hält die gemeinsamen CNC-Ansichten sauber.

### Position in der Architektur

```
UI_Framework_&_Screens
└── cnc_shared                    (shared CNC screens: jog, status, macros, settings)
    └── fluidnc_module            ← THIS MODULE
        ├── components/
        │   └── connection_status (clickable connection state indicator)
        └── screens/
            ├── change_tool       (M6T / M61Q tool change workflow)
            ├── files             (SD card browser: $SD/List)
            └── probe             (G38.2 touch-probe sequence)
```

Geschwistermodule für andere Firmware-Ziele folgen dem gleichen Muster:
- `grbl_module` — grbl-spezifische Ansichten
- `grblhal_module` — grblHAL-spezifische Ansichten

---

## Architekturübersicht

```mermaid
graph TD
    subgraph fluidnc_module["fluidnc_module  (main/display/cnc/fluidnc/)"]
        CSS["ConnectionStatusComponent\ncomponents/connection_status.h"]
        CTS["change_tool_screen\nscreens/change_tool_screen.cpp"]
        FS["files_screen\nscreens/files_screen.cpp"]
        PS["probe_screen\nscreens/probe_screen.cpp"]
    end

    subgraph shared_ui["Gemeinsame Infrastruktur der Benutzeroberfläche"]
        GS["GenericScreen"]
        LMS["ListMenuScreen"]
        PC["PanelComponent"]
        VB["VirtualButtonsComponent"]
        FSC["FirmwareStatusComponent"]
    end

    subgraph platform["Kernplattform"]
        XV["ESP3DValues (observable)"]
        GH["esp3dGcodeHandler"]
        UM["UIManager"]
        TS["ESP3DTranslationService"]
    end

    CTS --> GS
    CTS --> PC
    CTS --> CSS
    CTS --> FSC
    FS  --> LMS
    PS  --> GS
    PS  --> PC
    PS  --> CSS
    PS  --> FSC

    CTS --> XV
    CTS --> GH
    FS  --> XV
    FS  --> GH
    PS  --> XV
    PS  --> GH
    CSS --> XV
    CSS --> UM
```

---

## Zusammenhang der Komponenten und Datenfluss

```mermaid
sequenceDiagram
    participant FW as FluidNC-Firmware
    participant GH as GcodeHandler
    participant XV as ESP3DValues
    participant Screen as FluidNC-Bildschirm
    participant LVGL as LVGL-Benutzeroberfläche (Core 1)

    FW->>GH: Statusantwort (Position, Zustand, [PRB:...])
    GH->>XV: beobachtbare Werte aktualisieren
    XV->>Screen: Registrierungs-Callback (Core 1)
    Screen->>LVGL: Beschriftungen / Symbole aktualisieren (Änderung erkannt)
    LVGL->>Screen: Schaltfläche / Encoder-Ereignis
    Screen->>GH: sendGcode(command)
    GH->>FW: GCode / Echtzeitbefehl
```

---

## Untermodule

### 1. Komponente für den Verbindungsstatus

**Datei:** `main/display/cnc/fluidnc/components/connection_status.h`  
**Dokumentation:** [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md)

Eine leichtgewichtige, wiederverwendbare Overlay-Komponente, die den aktuellen Verbindungsstatus als anklickbares Symbol darstellt. Sie bildet fünf Zeichen für Verbindungszustände (`?`, `A`, `T`, `C`, `.`) auf unterschiedliche visuelle Zustände ab und öffnet beim Klick den gemeinsamen `connection_status_screen`.

Sie ist in einer Ecke jeder FluidNC-Ansicht (`change_tool`, `probe`) platziert und stellt eine statische Hilfs-API zur Positionsermittlung (`get_alignment()`, `get_x_position()`, `get_y_position()`) bereit, damit Ansichten sie unabhängig von der Bildschirmausrichtung korrekt platzieren können.

```mermaid
stateDiagram-v2
    [*] --> Unknown : "?" (Standard)
    Unknown --> Connecting : "T" (Transport)
    Connecting --> Connected : "C" (verbunden)
    Connected --> AuthFailed : "A" (Authentifizierungsfehler)
    Unknown --> RadioOff : "." (Funk aus)
    Connected --> RadioOff : "." (Funk aus)
    AuthFailed --> Connecting : Wiederholung
```

---

### 2. Ansicht Werkzeugwechsel

**Datei:** `main/display/cnc/fluidnc/screens/change_tool_screen.cpp`  
**Dokumentation:** [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md)

Implementiert den vollständigen FluidNC-Werkzeugwechsel-Ablauf mit Unterstützung für zwei Modi:

| Modus | GCode | Verhalten |
|------|-------|----------|
| **SET** (M61Q) | `M61Q<n>` | Aktuelle Werkzeugnummer ohne Bewegung setzen. Schnell, immer erlaubt. |
| **CHANGE** (M6T) | `M6T<n>` | Vollständige manuelle ATC-Sequenz: Fahrt zur Werkzeugwechselposition → HOLD-Pause → Benutzer wechselt das Werkzeug → Fortsetzen → ETS-Taster. |

Interne Zustandsmaschine:

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> MOVING_TO_CHANGE : M6T gesendet (CHANGE-Modus)
    IDLE --> SUCCESS : M61Q gesendet (SET-Modus)
    MOVING_TO_CHANGE --> WAITING_USER : Firmware HOLD erkannt
    WAITING_USER --> PROBING : Benutzer setzt fort (Zyklusstart)
    PROBING --> SUCCESS : Firmware kehrt zu IDLE zurück
    MOVING_TO_CHANGE --> FAILED : Alarm / Abbruch / Timeout
    WAITING_USER --> CANCELLED : Benutzer bricht ab
    PROBING --> FAILED : Alarm während des Tastens
    SUCCESS --> [*]
    FAILED --> IDLE : Erneut in den bearbeitbaren Zustand wechseln
    CANCELLED --> IDLE : Firmware kehrt zu IDLE zurück
```

Nach erfolgreichem M61Q (SET) navigiert die Ansicht optional zum [`probe_screen`](fluidnc_module_probe.md), um die neue Werkzeuglänge per Taster zu messen.

**Wichtige Implementierungsmerkmale:**
- Positionsanzeige (MPos + WPos für X/Y/Z) mit 250-ms-Drosselung, um LVGL vor einer Flut mit 10 Hz zu schützen
- 60-Sekunden-Sicherheitstimeout mit sauberem `M61Q`-Zurücksetzen beim Ablaufen
- Mit dem Encoder navigierbare Werkzeugauswahl (Modusumschaltung + Ziel-Werkzeugnummer) über `PanelComponent`

---

### 3. Ansicht Dateien

**Datei:** `main/display/cnc/fluidnc/screens/files_screen.cpp`  
**Dokumentation:** [fluidnc_module_files.md](fluidnc_module_files.md)

Ein SD-Karten-Dateibrowser auf Basis von `ListMenuScreen`, der das `$SD/List`-Streaming-Protokoll von FluidNC verwendet. Dateien werden asynchron als `[DIR:name]` / `[FILE:name|SIZE:bytes]`-Zeilen empfangen, die über `ESP3DValuesIndex::firmware_file_entry` veröffentlicht werden.

```mermaid
stateDiagram-v2
    [*] --> Idle
    Idle --> Searching : start_sd_listing() für Unterverzeichnis
    Idle --> Collecting : start_sd_listing() für Wurzelverzeichnis
    Searching --> Collecting : Tiefe des Zielverzeichnisses gefunden
    Collecting --> Done : Endmarkierung empfangen
    Collecting --> Error : Fehler beim Einhängen erkannt
    Collecting --> Timeout : Watchdog ausgelöst (10s Stillstand)
    Done --> [*]
    Error --> [*]
    Timeout --> [*]
```

**Vier Dateiaktionsmodi** (gesteuert über einen Hardware-Schalter oder einen Touch-Umschalter in der Fußzeile):

| Modus | Aktion bei der Dateiauswahl |
|------|--------------------------|
| Verarbeiten | `$SD/Run=<path>` starten → Wechsel zur Statusansicht |
| Makro | Datei über `macroManager` als Makro umschalten |
| Umbenennen | Texteingabe öffnen → `$SD/Rename=<old>><new>` |
| Löschen | Bestätigungsdialog → `$SD/Delete=<path>` |

**Speichersicherheit:** Die Sammlung stoppt, wenn der freie Heap unter 30 KB sinkt. Ein Watchdog-Timer mit 10 Sekunden löst aus, wenn keine neuen Einträge eintreffen.

---

### 4. Sondierungs-Ansicht

**Datei:** `main/display/cnc/fluidnc/screens/probe_screen.cpp`  
**Dokumentation:** [fluidnc_module_probe.md](fluidnc_module_probe.md)

Implementiert eine 4-stufige Touch-Sonden-Sequenz mit Standard-G-Code (G38.2, G1, G10 L20 P0). Unterstützt alle FluidNC-Achsen (X/Y/Z/A/B/C) mit Parametersätzen pro Achse (Offset, MaxTravel, Retract, FeedRate).

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> PRE_CHECK : Benutzer drückt START
    PRE_CHECK --> SEEK : Firmware bestätigt IDLE
    SEEK --> RETRACT : [PRB:...:1] Kontakt erkannt
    SEEK --> FAILED : [PRB:...:0] kein Kontakt / Timeout
    RETRACT --> FEED : Firmware gibt IDLE zurück
    FEED --> APPLY_OFFSET : [PRB:...:1] exakter Kontakt
    FEED --> FAILED : [PRB:...:0] kein Kontakt / Timeout
    APPLY_OFFSET --> SUCCESS : Firmware gibt IDLE zurück
    SUCCESS --> [*]
    FAILED --> [*]
    CANCELLED --> [*]
```

| Schritt | Gesendeter GCode | Zweck |
|------|-----------|---------|
| PRE_CHECK | `?` (Echtzeit) | Prüfen, ob die Maschine IDLE ist |
| SEEK | `G91 G38.2 <axis><travel> F<rate>` | Schneller Tastvorgang |
| RETRACT | `G91 G1 <axis><retract> F200` | Sich von der Oberfläche entfernen |
| FEED | `G91 G38.2 <axis><travel> F<rate/2>` | Langsames, präzises Tasten |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Nullpunkt der Werkstückkoordinaten setzen |

**Timeout-Sicherheit:** dynamisch berechnet als `(|max_travel| / feed_rate) × 60 × 1.5 + 5s`, begrenzt auf 10s und 120s.

Die Ansicht gibt ein `ProbeResult` (`SUCCESS` / `FAILED` / `CANCELLED` / `NONE`) über eine statische API zwischen den Ansichten zurück, sodass `change_tool_screen` das Tasten an den Werkzeugwechsel anschließen kann.

---

## Wichtige gemeinsame Muster

### Wert-Registrierungen

Alle FluidNC-Ansichten registrieren sich bei den Observables von `ESP3DValues` und reagieren im LVGL-Task (Core 1) auf Änderungen. Der Lebenszyklus von Registrierung und Deregistrierung ist an das Erstellen der Ansicht und an `prepareForDestruction()` gebunden.

| Wert-Index | Verwendet von |
|-------------|---------|
| `server_status` | ConnectionStatusComponent (alle Ansichten) |
| `firmware_status` | change_tool, probe, files |
| `parser_state` | change_tool (extrahiert das aktuelle Werkzeug `T<n>`) |
| `firmware_file_entry` | files (Stream der SD-Liste) |
| `probe_status` | probe (`[PRB:x,y,z:ok]`) |
| `position_wx/wy/wz` | change_tool, probe |
| `position_mx/my/mz` | change_tool, probe |
| `axis_count` | probe |
| `axis_names` | probe (Unterstützung für grblHAL UVW) |
| `pin_states` | probe (Anzeigen der Endschalter) |

### Muster für den Ansichtenwechsel

Alle Ansichten folgen dem gleichen sicheren Übergangsmuster mit zwei Timern, um zu vermeiden, dass LVGL-Objekte innerhalb von Event-Callbacks zerstört werden:

```mermaid
sequenceDiagram
    participant User as Benutzerereignis
    participant Screen as Bildschirm
    participant CT as cleanup_timer (einmalig)
    participant TT as transition_timer (Verzögerung)
    participant NS as Nächster Bildschirm

    User->>Screen: Loslassen der Taste
    Screen->>CT: lv_timer_create(cleanup_timer_cb)
    CT->>Screen: prepareForDestruction()
    CT->>TT: lv_timer_create(transition_timer_cb)
    TT->>NS: createScreen(target_type)
```

Die Makros `ESP3D_TRANSITION_START`, `ESP3D_CLEANUP_TIMER_BODY` und `ESP3D_TRANSITION_TIMER_BODY` kodieren dieses Muster konsistent.

### Drosselung der Positionsanzeige

Alle Ansichten, die die Maschinen-/Arbeitsposition anzeigen, implementieren eine Drosselung von 250 ms pro Gruppe zusätzlich zu einem Flush-Timer, der übersprungene Werte auffängt:

```
Subscription rate:  ~10 Hz per axis (6 axes = 60 callbacks/s)
Throttle gate:      250 ms per WPos group / 250 ms per MPos group
position_flush_timer: ~300 ms period, fires if any pending flag is set
```

Dies ist entscheidend für die Reaktionsfähigkeit von LVGL — nicht gedrosselte Aktualisierungen würden 60 Neuzeichnungen pro Sekunde auslösen.

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|------------|------|
| `UI_Framework_&_Screens` → `cnc_shared` | GenericScreen, ListMenuScreen, FirmwareStatusComponent, PanelComponent, VirtualButtonsComponent |
| `Core_Platform_&_Infrastructure` | ESP3DValues, ESP3DSettings, ESP3DTranslationService |
| `CNC_Firmware_Integration` | esp3dGcodeHandler, ESP3DGCodeHandlerService (FluidNC-Zielplattform) |
| LVGL (ESP-IDF-Komponente) | UI-Rendering, Timer, Ereignisse |

---

## Verwandte Dokumentation

- [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) — Details zur Ansicht ConnectionStatusComponent
- [fluidnc_module_change_tool.md](fluidnc_module_change_tool.md) — Details zur Ansicht Werkzeugwechsel
- [fluidnc_module_files.md](fluidnc_module_files.md) — Details zur Ansicht Dateien
- [fluidnc_module_probe.md](fluidnc_module_probe.md) — Details zur Ansicht Sonde


## Design-Dokumente (Repository)

- [fluidnc](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/)
- [pibot_fluidnc_connection_comparison](https://github.com/luc-github/ESP3D-X/blob/main/docs/pibot_fluidnc_connection_comparison.md)
