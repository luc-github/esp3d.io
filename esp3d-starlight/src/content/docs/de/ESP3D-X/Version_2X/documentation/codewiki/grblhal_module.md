---
title: "grblHAL-Modul"
---

# grblHAL-Modul

## Übersicht

`grblhal_module` ist die spezielle UI-Integrationsschicht für die **grblHAL-CNC-Firmware**. Sie befindet sich unter `main/display/cnc/grblhal/` und stellt alle Bildschirmlogik, Komponenten und die Protokollbehandlung bereit, die spezifisch für grblHAL sind — im Gegensatz zur gemeinsamen CNC-Infrastruktur in `cnc_shared` oder den firmwareunabhängigen Ansichten in `common_screens`.

grblHAL ist ein fortschrittlicher Echtzeit-Bewegungscontroller für CNC mit Funktionen, die eine spezielle UI-Behandlung erfordern:
- Ein **manuelles Werkzeugwechsel-Protokoll** auf Basis grblHAL-spezifischer Echtzeit-Bytes (`0xA3`) und Firmware-Zuständen (`TOOL`)
- Eine **flache Dateiliste der SD-Karte** über `$F` (rekursiv, vollständige Pfade, keine Verzeichnismarkierungen)
- Ein **PASSIVER Verbindungsmodus** (`R`-Status), in dem die entfernte Sitzung nur-Lesezugriff hat, weil ein anderer Client das Kontrolltoken hält
- **Erweiterte Achsennamen**, konfigurierbar über `$376` (Umbenennungsschema UVW)
- **Erkennung getrennter Tastfühlsonde** über `|Pn:O` in Statusmeldungen

Dieses Modul spiegelt die Struktur von `grbl_module` und `fluidnc_module` wider, wobei jedes firmware-spezifische Bildschirmvarianten auf der gemeinsamen Infrastruktur `cnc_shared` und dem gemeinsamen UI-Framework implementiert.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph grblhal_module["grblHAL-Modul (main/display/cnc/grblhal/)"]
        Router["Screen-Router\nesp3d_screen_type.cpp\ncreateScreen()"]
        ConnStatus["Verbindungsstatus-Komponente\ncomponents/connection_status.h"]
        ChangeTool["Werkzeugwechsel-Ansicht\nscreens/change_tool_screen.cpp"]
        Files["Dateien-Ansicht\nscreens/files_screen.cpp"]
        Probe["Sonden-Ansicht\nscreens/probe_screen.cpp"]
    end

    subgraph shared["Gemeinsames CNC (cnc_shared)"]
        MainScr["main_screen"]
        JogScr["jog_screen"]
        StatusScr["status_screen"]
        MacrosScr["macros_screen"]
        SettingsScr["settings_screen / settings_list_screen"]
        InfoScr["information_screen"]
        FirmwareStatus["FirmwareStatusComponent"]
    end

    subgraph common["Gemeinsame Ansichten"]
        InputScr["input_screen"]
        MsgBox["message_box_screen"]
        SplashScr["splash_screen"]
    end

    subgraph platform["Kernplattform"]
        Values["ESP3DValues\n(Event-Bus)"]
        GCodeHandler["esp3d_gcode_handler_service\n(grblHAL-Ziel)"]
        UIManager["UIManager"]
    end

    Router -->|leitet weiter an| ChangeTool
    Router -->|leitet weiter an| Files
    Router -->|leitet weiter an| Probe
    Router -->|leitet weiter an| MainScr
    Router -->|leitet weiter an| JogScr
    Router -->|leitet weiter an| StatusScr
    Router -->|leitet weiter an| MacrosScr
    Router -->|leitet weiter an| SettingsScr

    ChangeTool --> ConnStatus
    ChangeTool --> FirmwareStatus
    Probe --> ConnStatus
    Probe --> FirmwareStatus

    ChangeTool -->|registriert| Values
    Files -->|registriert| Values
    Probe -->|registriert| Values

    ChangeTool -->|sendGcode| GCodeHandler
    Files -->|sendGcode| GCodeHandler
    Probe -->|sendGcode| GCodeHandler

    ConnStatus -->|lesen| Values
    UIManager -->|aufrufen| Router
```

---

## Modulkomponenten

Das Modul ist in fünf verschiedene Subkomponenten gegliedert:

| Submodul | Datei | Aufgabe |
|---|---|---|
| [Ansichts-Router](#screen-router) | `screens/esp3d_screen_type.cpp` | Zentraler `createScreen()`-Dispatcher für alle Ansichtstypen |
| [Verbindungsstatus](#verbindungsstatus-komponente) | `components/connection_status.h` | Klickbarer Verbindungsindikator mit Unterstützung für den grblHAL-Status PASSIVE |
| [Werkzeugwechsel-Ansicht](#ansicht-werkzeugwechsel) | `screens/change_tool_screen.cpp` | Werkzeugwechsel mit M6 / M61Q und vollständiger Zustandsmaschine des grblHAL-Protokolls |
| [Dateien-Ansicht](#dateien-ansicht) | `screens/files_screen.cpp` | SD-Karten-Browser mit der flachen `$F`-Auflistung von grblHAL |
| [Sonden-Ansicht](#antast-ansicht) | `screens/probe_screen.cpp` | Mehrstufige G38.2-Sondensequenz mit Anwendung des Offsets |

---

## Navigationsablauf der Ansichten

```mermaid
flowchart LR
    Main["hauptansicht"] --> Jog["jogansicht"]
    Main --> Status["statusansicht"]
    Main --> Settings["einstellungsansicht"]
    Main --> Files["dateienansicht ★"]
    Main --> Macros["makroansicht"]

    Settings --> SettingsList["einstellungslistenansicht"]
    Settings --> Info["informationsansicht"]

    Status --> ChangeTool["werkzeugwechselansicht ★"]
    Jog --> ChangeTool

    ChangeTool -->|Sondenabfrage| Probe["sondenansicht ★"]
    Probe -->|Ergebnis zurückgegeben| ChangeTool

    Files -->|Datei ausführen| Status
    Files -->|bestätigen/löschen| MsgBox["message_box_screen"]
    MsgBox -->|zurück| Files

    ChangeTool -->|numerische Eingabe| Input["input_screen"]
    Input -->|zurück| ChangeTool

    Probe -->|numerische Eingabe| Input
    Input -->|zurück| Probe

    style ChangeTool fill:#d4edda,stroke:#28a745
    style Files fill:#d4edda,stroke:#28a745
    style Probe fill:#d4edda,stroke:#28a745
```

> ★ = grblHAL-spezifische Screens. Alle anderen Screens werden über `cnc_shared` oder `common_screens` geteilt.

---

## Screen-Router

**Datei:** `main/display/cnc/grblhal/screens/esp3d_screen_type.cpp`  
**Detaillierte Dokumentation:** [grblhal_module_screen_router.md](grblhal_module_screen_router.md)

Die einzige Funktion `createScreen(ESP3DScreenType)` des Moduls ist der **einzige Einstiegspunkt** für alle Screen-Übergänge im grblHAL-Firmware-Ziel. Sie wird systemweit von allen timerbasierten Übergangs-Callbacks aufgerufen.

**Wichtigste Verhaltensweisen:**
- Leitet an `mainScreen::create()`, `filesScreen::create()`, `probeScreen::create()`, `changeToolScreen::create()` und alle gemeinsamen Screens weiter
- Kompiliert transportspezifische Screens (`scan_bt`, `wifi_scan`, `server_scan`, `output_selection`) bedingt anhand der Build-Flags
- Greift bei unbekannten Screen-Typen auf `mainScreen::create()` zurück
- Behandelt den Screen `connection_status` mit vorab konfiguriertem Rückkehrziel `ESP3DScreenType::settings`

---

## Verbindungsstatus-Komponente

**Datei:** `main/display/cnc/grblhal/components/connection_status.h`  
**Detaillierte Dokumentation:** [grblhal_module_connection_status.md](grblhal_module_connection_status.md)

Die `ConnectionStatusComponent` ist ein anklickbares Overlay-Widget, das auf allen grblHAL-CNC-Screens angezeigt wird. Es zeigt ein Verbindungssymbol an, das den aktuellen Zustand von Transport und Server widerspiegelt, und navigiert bei einem Klick zu `connection_status_screen`.

**grblHAL-spezifische Verbindungsstatus:**

| Statuszeichen | Bedeutung |
|---|---|
| `?` | Getrennt / nicht verbunden |
| `A` | Authentifizierung fehlgeschlagen |
| `T` | Verbindungsaufbau (Handshake des Transports oder Servers läuft) |
| `C` | Verbunden — volle Kontrolle |
| `R` | Verbunden — **schreibgeschützt** (grblHAL PASSIVE: Token wird von einem anderen Client gehalten) |
| `.` | Funk deaktiviert |

Der Zustand `R` (PASSIVE) ist einzigartig für grblHAL: Er signalisiert, dass ein anderer Client derzeit das Kontrolltoken hält, wodurch das CNC-Handbediengerät schreibgeschützt ist. Dieser Zustand fehlt in den Varianten grbl und fluidnc.

```mermaid
stateDiagram-v2
    [*] --> Disconnected : Anfang
    Disconnected --> Connecting : Transportstart
    Connecting --> Connected : Server-Bestätigung
    Connecting --> AuthFailed : Ungültige Zugangsdaten
    Connected --> ReadOnly : grblHAL PASSIVE\n(Token von einem anderen Client belegt)
    ReadOnly --> Connected : Token freigegeben
    Connected --> Disconnected : Verbindung verloren
    AuthFailed --> Disconnected : Wiederholen
```

## Ansicht Werkzeugwechsel

**Datei:** `main/display/cnc/grblhal/screens/change_tool_screen.cpp`  
**Detaillierte Dokumentation:** [grblhal_module_change_tool.md](grblhal_module_change_tool.md)

Die Ansicht Werkzeugwechsel implementiert das **manuelle Werkzeugwechselprotokoll** von grblHAL (`T<n> M6`) und den sofortigen Befehl zum **Setzen des aktuellen Werkzeugs** (`M61Q<n>`). Sie stellt ein Panel mit zwei Elementen (Modusumschaltung + Auswahl des Zielwerkzeugs) und eine virtuelle Leiste mit drei Buttons bereit, die sich dynamisch an den aktuellen Protokollzustand anpasst.

### Werkzeugwechsel-Modi

| Modus | Befehl | Beschreibung |
|---|---|---|
| **SET** (Standard) | `M61Q<n>` | Setzt die aktuelle Werkzeugnummer ohne Bewegung (sofort) |
| **CHANGE** | `$341`, dann `T<n> M6` | Vollständiger manueller Werkzeugwechsel nach grblHAL: `$341`-Modus wird gelesen, die Maschine fährt zur Wechselposition, der Werkzeugstatus wird vom Handler automatisch bestätigt, der Benutzer setzt das Werkzeug ein (+ `$TPW` bei den `$341`-Modi 1-2), danach wird fortgefahren |

### Zustandsmaschine des grblHAL-Werkzeugwechselprotokolls

```mermaid
stateDiagram-v2
    [*] --> IDLE
    IDLE --> CHECKING_MODE : $341 gesendet\n(CHANGE-Modus)
    IDLE --> SUCCESS : M61Q&#60;n&#62; gesendet\n(SET-Modus)
    CHECKING_MODE --> MOVING_TO_CHANGE : $341 0-3 / unbekannt\nT&#60;n&#62; M6 gesendet
    CHECKING_MODE --> FAILED : $341 = 4 (M6 ignoriert)
    MOVING_TO_CHANGE --> WAITING_USER : Firmware wechselt in den Zustand "TOOL"\n(Handler bestätigt 0xA3)
    WAITING_USER --> PROBING : Benutzer fordert $TPW an\n(Abfrage des Tool-Setters, $341 1/2)
    WAITING_USER --> COMPLETING : Benutzer sendet ~ (Zyklusstart)
    PROBING --> WAITING_USER : $TPW-Abfrage abgeschlossen\n(Zustand TOOL erneut betreten)
    COMPLETING --> SUCCESS : Firmware kehrt zu IDLE zurück

    MOVING_TO_CHANGE --> FAILED : Timeout / ALARM
    MOVING_TO_CHANGE --> CANCELLED : Benutzer bricht ab
    PROBING --> FAILED : ALARM / Timeout
    COMPLETING --> FAILED : Timeout / ALARM
    SUCCESS --> IDLE : Neuer Zyklus
    FAILED --> IDLE : Zurücksetzen
    CANCELLED --> IDLE : Zurücksetzen
```

### Layout der virtuellen Tasten nach Zustand

| Zustand | Button 0 (links) | Button 1 (Mitte) | Button 2 (rechts) |
|---|---|---|---|
| IDLE / SUCCESS / FAILED | OK (Encoder-Navigation) | START (falls gültig) | BACK |
| CHECKING_MODE / MOVING_TO_CHANGE | — | CANCEL | — |
| WAITING_USER | $TPW (Taster, `$341` 1/2 oder unbekannt) | FINISH (~) | — |
| PROBING | — | CANCEL | — |
| COMPLETING | — | CANCEL | — |

Abbruch / Timeout / Alarm: Soft-Reset (nicht nach einem Alarm), der Alarm wird ohne `M61Q` gemeldet, danach wird im Zustand Idle `$G` erneut gelesen und `M61Q<previous>` nur gesendet, wenn sich die Werkzeugnummer geändert hat. Siehe [grblhal_module_change_tool](grblhal_module_change_tool.md).

Nach einem erfolgreichen `M61Q` erscheint eine **Taster-Abfrage**, die den Benutzer fragt, ob die Taster-Ansicht geöffnet werden soll (`G38.2` Werkstück-Z-Tastfahrt bei stehender Maschine — nicht `$TPW`, das nur im Zustand Tool gültig ist) oder ob sie übersprungen werden soll. Das Navigieren zur Taster-Ansicht setzt `probeScreen::setReturnScreen(change_tool)`, und das Ergebnis wird bei der Rückkehr über `handleProbeScreenReturn()` verarbeitet.

---

## Dateien-Ansicht

**Datei:** `main/display/cnc/grblhal/screens/files_screen.cpp`  
**Detaillierte Dokumentation:** [grblhal_module_files.md](grblhal_module_files.md)

Die Dateien-Ansicht bietet einen SD-Karten-Browser, der auf das flache Dateilisten-Protokoll von grblHAL zugeschnitten ist. Anders als bei der Abfrage einzelner Verzeichnisse (wie bei anderen Firmwaren) gibt grblHAL **alle Dateien rekursiv in einer einzigen `$F`-Antwort** mit vollständigen absoluten Pfaden zurück.

### grblHAL-SD-Karten-Protokoll

| Befehl | Zweck |
|---|---|
| `$F` | Alle CNC-Dateien rekursiv auflisten (flach, keine `[DIR:]`-Einträge) |
| `$F=<path>` | Datei ausführen / starten |
| `$FD=<path>` | Datei löschen |

In grblHAL existiert **kein Umbenennen-Befehl**. Der Hardware-Schalter mit 4 Positionen ist belegt als: Run / Makro / Löschen / Run (Position 3 wiederholt Run anstelle von Umbenennen).

### Architektur der Dateiliste

```mermaid
flowchart TD
    A["$F-Befehl gesendet"] --> B["grblHAL streamt flache Liste\n[FILE:/path/name.gcode|SIZE:n]"]
    B --> C["onFileEntryUpdate()-Callback\npro erhaltene Zeile"]
    C --> D["process_listing_line()\nall_files_-Stammliste gefüllt"]
    D --> E{"is_end_marker?\n[FILE_LIST_END]"}
    E -->|Nein| C
    E -->|Ja| F["finalize_listing()\nbuild_current_view()"]
    F --> G["display_file_list()\nrendert ListMenuScreen"]

    H["Benutzer navigiert im Verzeichnis"] --> I["get_parent_path() / append_to_path()"]
    I --> F

    J["Watchdog-Timer (Intervall 1 s)"] -->|"10s Stillstand"| K["Timeout: Fehler anzeigen"]
```

**Wichtige Designentscheidungen:**
- Die flache Master-Liste `all_files_` wird einmal pro Scan aufgebaut und bleibt beim Wechseln der Ansichten bestehen (übersteht Message-Box-Dialoge)
- Die Verzeichnissnavigation ist **rein lokal** — ein erneuter Scan pro Verzeichnis ist nicht nötig
- Das Sentinel `[FILE_LIST_END]` wird vom Gcode-Handler von grblHAL bei der abschließenden `ok`-Antwort erzeugt
- Speicherüberwachung: Die Sammlung stoppt, wenn der freie Heap unter 30 KB fällt

### Dateiaktionsmodi (Schaltersteuerung)

| Schalterstellung | Aktion | Symbol |
|---|---|---|
| 0 | Datei ausführen (`$F=<path>`) | Laufwerk |
| 1 | Makro-Tag umschalten (auf der Seite des Handbediengeräts) | Roboter |
| 2 | Datei löschen (`$FD=<path>`) | Papierkorb |
| 3 | Datei erneut ausführen (keine Umbenennung in grblHAL) | Laufwerk |

---

## Antast-Ansicht

**Datei:** `main/display/cnc/grblhal/screens/probe_screen.cpp`  
**Detaillierte Dokumentation:** [grblhal_module_probe.md](grblhal_module_probe.md)

Die Antast-Ansicht führt eine **4-stufige CNC-Antastsequenz** mit Standard-G-code-Befehlen aus, die von grblHAL unterstützt werden. Sie unterstützt bis zu 6 Achsen (X/Y/Z/A/B/C), wobei die Achsenbenennung über den Parameter `$376` von grblHAL konfiguriert werden kann (Umbenennung in UVW).

### Zustandsmaschine der Antastsequenz

```mermaid
stateDiagram-v2
    [*] --> IDLE : Bildschirm wird geöffnet
    IDLE --> PRE_CHECK : Benutzer drückt START
    PRE_CHECK --> SEEK : Firmware bestätigt IDLE\n(? Abfrageantwort)
    SEEK --> RETRACT : [PRB:...:1] Kontakt erkannt
    SEEK --> FAILED : [PRB:...:0] kein Kontakt / Timeout
    RETRACT --> FEED : Firmware kehrt zu IDLE zurück
    FEED --> APPLY_OFFSET : [PRB:...:1] exakter Kontakt
    FEED --> FAILED : [PRB:...:0] kein Kontakt / Timeout
    APPLY_OFFSET --> SUCCESS : Firmware kehrt zu IDLE zurück

    SEEK --> CANCELLED : Benutzer drückt STOP
    RETRACT --> CANCELLED : Benutzer drückt STOP
    FEED --> CANCELLED : Benutzer drückt STOP
    APPLY_OFFSET --> CANCELLED : Benutzer drückt STOP

    PRE_CHECK --> FAILED : ALARM / Fehlerzustand
    SEEK --> FAILED : ALARM
    RETRACT --> FAILED : ALARM
    FEED --> FAILED : ALARM
    APPLY_OFFSET --> FAILED : ALARM

    SUCCESS --> IDLE : neue Sonde
    FAILED --> IDLE : erneut versuchen
    CANCELLED --> IDLE : erneut versuchen
```

### G-code-Befehle pro Schritt

| Schritt | Gesendeter G-code | Beschreibung |
|---|---|---|
| PRE_CHECK | `?` (Realtime-Byte) | Maschinenzustand abfragen — muss IDLE sein, um fortzufahren |
| SEEK | `G91 G38.2 <axis><max_travel> F<feedrate>` | Schneller Antastlauf im ersten Durchgang |
| RETRACT | `G91 G1 <axis><retract> F200` | Vom Kontaktpunkt zurückfahren |
| FEED | `G91 G38.2 <axis><max_travel> F<feedrate/2>` | Langsamer, präziser zweiter Antastdurchgang |
| APPLY_OFFSET | `G10 L20 P0 <axis><offset>` | Nullpunkt des Werkstückkoordinatensystems setzen |

### Antast-Parameter (pro Achse)

Jede Achse verwaltet ihre eigenen konfigurierbaren Antast-Parameter, die über das PanelComponent bearbeitet werden können:

| Parameter | Bezeichnung | Standard (Z) | Beschreibung |
|---|---|---|---|
| Offset | `O:` | 10.0 mm | Werkzeuglängen-/Oberflächenversatz, der nach dem Kontakt angewendet wird |
| Max. Verfahrweg | `T:` | −50.0 mm | Maximaler Antastverfahrweg (negativ = abwärts bei Z) |
| Rückzug | `R:` | 3.0 mm | Weg, um vor dem zweiten Durchgang zurückzufahren |
| Vorschub | `F:` | 200 mm/min | Antastgeschwindigkeit im ersten Durchgang (zweiter Durchgang = F/2) |

### Verhalten bei mehreren Achsen und Schaltern

```mermaid
graph LR
    Switch["Hardware-Schalter\n(4 Positionen)"] -->|Position 0| X["Achse X"]
    Switch -->|Position 1| Y["Achse Y"]
    Switch -->|Position 2| Z["Achse Z"]
    Switch -->|"Position 3 (≤3 Achsen)"| Lock["Benutzersperre (Umschalten)"]
    Switch -->|"Position 3 (≥4 Achsen)"| ExtAxis["Erweiterte Achse\nA / B / C"]
    ExtAxis -->|btnAxe tippen| NextAxis["Zyklen A → B → C → A"]
```

Die Tastabtastungs-Ansicht kann auch von der [Change Tool Screen](#ansicht-werkzeugwechsel) aus aufgerufen werden, als Teil des `M61Q`-Workflows zur Tastabtastung nach dem Werkzeugwechsel. Die Ergebnisse werden über `probeScreen::getResult()` / `setReturnScreen()` zurückgemeldet.

---

## Wichtige Abhängigkeiten

```mermaid
graph LR
    grblhal_module --> cnc_shared["cnc_shared\n(Hauptseite, Jog, Status, Makros,\nEinstellungsseiten)"]
    grblhal_module --> common_screens["common_screens\n(input_screen, message_box,\nconnection_status_screen)"]
    grblhal_module --> ui_core["ui_core\n(UIManager, ThemeStyles,\nResources)"]
    grblhal_module --> values["ESP3DValues\n(beobachtbarer Event-Bus)"]
    grblhal_module --> gcode_target["CNC-Firmware-Integration\n(cnc_grblhal-Target:\nesp3d_gcode_handler_service)"]
    grblhal_module --> ui_components["ui_components\n(PanelComponent,\nGenericScreen, ListMenuScreen,\nVirtualButtonsComponent)"]
```

| Abhängigkeit | Zweck |
|---|---|
| `cnc_shared` | Gemeinsame CNC-Ansichten (Hauptansicht, Jog, Status, Makros, Einstellungen) |
| `common_screens` | Modale Dialoge (Eingabe, Meldungsfeld), Netzwerk-Scan-Ansichten |
| `ui_core` | UIManager, Design-Tokens, Laden von Ressourcen |
| `ui_components` | PanelComponent, GenericScreen, ListMenuScreen |
| `CNC_Firmware_Integration / cnc_grblhal` | grblHAL-Gcode-Handler, PositionData, FirmwareMessage |
| `ESP3DValues` | Beobachtbarer Systemzustand: firmware_status, parser_state, positions, probe_status, pin_states |
| `translations` | Lokalisierte Zeichenketten für alle UI-Texte |

---

## Vergleich mit den grbl- und FluidNC-Modulen

| Funktion | grblHAL | grbl | FluidNC |
|---|---|---|---|
| Werkzeugwechsel-Protokoll | `$341` + `T<n> M6` + automatisches `0xA3`-Ack + `$TPW` | — | `M6T<n>` (einzelnes Kommando) |
| Aktuelles Werkzeug setzen | `M61Q<n>` | — | — |
| Dateiliste | `$F` flach (alle Dateien, vollständige Pfade) | `$F` pro Verzeichnis | Pro Verzeichnis über Firmware-Einträge |
| Datei löschen | `$FD=<path>` | `$FD=<path>` | Firmware-Kommando |
| Datei umbenennen | ❌ Nicht unterstützt | ❌ Nicht unterstützt | ✅ Unterstützt |
| SD-Endmarkierung | `[FILE_LIST_END]` (synthetisiert) | Firmware-gesteuert | Firmware-gesteuert |
| PASSIVE / schreibgeschützter Modus | ✅ Status `R` | ❌ | ❌ |
| Erkennung einer getrennten Tastsonde | ✅ Flag `\|Pn:O` | ❌ | ❌ |
| Umbenennung der Achsen UVW (`$376`) | ✅ | ❌ | ❌ |

---

## Dokumentation der Untermodule

- [grblhal_module_screen_router.md](grblhal_module_screen_router.md) — Zentraler Dispatcher zur Erstellung von Ansichten
- [grblhal_module_connection_status.md](grblhal_module_connection_status.md) — Verbindungszustands-Komponente mit PASSIVE-Modus
- [grblhal_module_change_tool.md](grblhal_module_change_tool.md) — M6/M61Q-Werkzeugwechsel-Protokoll und Zustandsmaschine
- [grblhal_module_files.md](grblhal_module_files.md) — SD-Karten-Dateibrowser mit flacher `$F`-Liste
- [grblhal_module_probe.md](grblhal_module_probe.md) — Mehrstufige G38.2-Tastabfolge


## Design-Dokumente (Repository)

- [grblhal](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/)
- [grblHAL_pendant_connection_flow](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/grblHAL_pendant_connection_flow.md)
