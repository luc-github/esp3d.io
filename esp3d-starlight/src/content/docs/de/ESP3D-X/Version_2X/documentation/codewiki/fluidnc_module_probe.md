---
title: "FluidNC-Modul — Tastprobe-Ansicht"
---

# FluidNC-Modul — Tastprobe-Ansicht

## Einführung

Die **Tastprobe-Ansicht** ist eine FluidNC-spezifische UI-Ansicht, die auf dem CNC-Handbediengerät eine interaktive Oberfläche für die CNC-Tastprobe bereitstellt. Sie steuert vollständige G38.2-Tastzyklen — schnelles Anfahren, Zurückfahren, präzise Vorschubbewegung und das Anwenden des Werkstücknullpunkts — anhand einer deterministischen Zustandsmaschine, die auf den aktuellen Firmware-Status und die `[PRB:...]`-Meldungen von FluidNC reagiert.

Die Ansicht ist in `main/display/cnc/fluidnc/screens/probe_screen.cpp` im Namespace `probeScreen` implementiert und stellt eine kleine öffentliche API für die Kommunikation zwischen den Ansichten bereit.

Parallele Tastprobe-Ansichten existieren für **grbl**- und **grblHAL**-Ziele (gleiche Struktur, gleiche GCode-Befehle). Dieses Dokument behandelt nur die FluidNC-Variante. Die gemeinsame CNC-Infrastruktur der Ansichten finden Sie in [fluidnc_module.md](fluidnc_module.md) und [UI_Framework_Screens.md](UI_Framework_and_Screens.md).

---

## Modularchitektur

```mermaid
graph TD
    subgraph "probeScreen-Namespace"
        CREATE["probeScreen::create()"]
        STATE["Zustandsautomat der Sonde\n(ProbeState enum)"]
        SEQ["Sondenablauf\nstartProbeSequence()\nstopProbeSequence()\nsendProbeCommand()"]
        API["Öffentliche API\ngetResult() / clearResult()\nsetReturnScreen()"]
    end

    subgraph "LVGL UI-Ebene"
        GS["GenericScreen\n(Bildschirm-Container + Rotation)"]
        VB["VirtualButtonsComponent\n(OK / Play-Stop / Back)"]
        PC["PanelComponent\n(4 Sondenparameter-Elemente)"]
        FSC["FirmwareStatusComponent\n(Overlay, verzögert)"]
        CSC["ConnectionStatusComponent\n(Overlay, verzögert)"]
        AXIS["Achsentaste\nbtnAxe + axe_label"]
        POS["Position Display\n(WPos big + MPos small)"]
        PARAMS["Probe Parameter Buttons 2x2\nOffset / MaxTravel / Retract / FeedRate"]
        SBAR["Probe Status Bar\n(label + spinner + icon)"]
        PINS["Pin State Indicators\n(7 squares: X Y Z A B C P)"]
    end

    subgraph "Value Subscriptions (ESP3DValues)"
        V1["firmware_status"]
        V2["probe_status"]
        V3["last_error_status"]
        V4["axis_count"]
        V5["pin_states"]
        V6["position_w[x-c]\nposition_m[x-c]"]
        V7["server_status"]
    end

    subgraph "GCode Output (ESP3DGCodeHandler)"
        G1["? (Echtzeit)"]
        G2["G91 G38.2 Achsenbewegung F Vorschub"]
        G3["G91 G1 Achsenrückzug F Vorschub"]
        G4["G91 G38.2 Achsenbewegung F Vorschub_half"]
        G5["G10 L20 P0 Achsversatz\n+ Wiederherstellung der Arbeitseinheit / des Abstandsmodus"]
        G6["! Feed Hold (Echtzeit)\n+ requestResetBeforeResume()"]
    end

    CREATE --> GS
    CREATE --> PC
    CREATE --> VB
    GS --> AXIS
    GS --> POS
    GS --> PARAMS
    GS --> SBAR
    GS --> PINS

    STATE --> SEQ
    SEQ --> G1 & G2 & G3 & G4 & G5 & G6

    V1 -->|on_firmware_status_update| STATE
    V2 -->|on_probe_status_update| STATE
    V3 -->|on_error_status_update| STATE
    V4 -->|on_axis_count_update| AXIS & PARAMS
    V5 -->|on_pins_state_update| PINS
    V6 -->|on_positions_update| POS
    V7 -->|on_connection_status_update| GS
```

---

## Beziehungen zwischen den Komponenten

```mermaid
graph LR
    subgraph "FluidNC-Modul"
        PROBE["probe_screen\n(dieses Modul)"]
        CT["change_tool_screen\nsetReturnScreen / getResult"]
        FILES["files_screen"]
    end

    subgraph "CNC Shared"
        MAIN["main_screen"]
    end

    subgraph "Gemeinsame UI-Infrastruktur"
        GS["GenericScreen"]
        PC["PanelComponent"]
        IS["input_screen\n(numerischer InputEditor)"]
    end

    subgraph "Kernplattform"
        VALUES["ESP3DValues\n(beobachtbares System)"]
        GCODE["ESP3DGCodeHandler"]
        UIMGR["UIManager\n(Sperrzustand, Design, Ausrichtung)"]
        TRANS["ESP3DTranslationService"]
    end

    PROBE -->|verwendet| GS & PC & IS
    PROBE -->|registriert sich für| VALUES
    PROBE -->|sendet GCode über| GCODE
    PROBE -->|liest den Sperrzustand von| UIMGR
    PROBE -->|übersetzt Beschriftungen über| TRANS

    CT -->|setReturnScreen| PROBE
    CT -->|getResult| PROBE
    MAIN -->|navigiert zu| PROBE

    PROBE -.->|kehrt zurück zu| MAIN
    PROBE -.->|kehrt zurück zu| CT
```

---

## Datenstrukturen

### `ProbeAxisValues`

Enthält die vier benutzerkonfigurierbaren Tastparameter **pro Achse**. Seit a14 sind sie **in NVS gespeichert** (Einstellungen `esp3d_<axis>_probe_params`, die nur von dieser Ansicht aus bearbeitet werden) als `"offset;max_travel;retract;feed_rate"`. Lineare Achsen enthalten einen Abschnitt pro Arbeitseinheit (`mm;…;in;…`, ausgewählt durch G20/G21 ohne Umrechnung, siehe [inch_mm_units_reference.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/inch_mm_units_reference.md)); Drehachsen (Grad) eine einfache Liste. `probe_axis_values_map` (Schlüssel: realer Achsenindex 0=X … 5=C) cached die Werte der Einheit, für die sie geladen wurden, zusammen mit einer pro Achse gemerkten Einheit (-1 = nicht geladen, 0 = mm, 1 = inch); sie werden neu geladen, wenn sich die Tasteinheit ändert. Eine Bearbeitung wird in den Abschnitt der aktiven Einheit geschrieben, der andere Abschnitt bleibt erhalten. Eine fehlerhafte gespeicherte Liste greift auf den Standardwert der Einstellung zurück.

| Feld | Standard X/Y (mm / in) | Standard Z (mm / in) | Standard A/B/C (°) | Beschreibung |
|---|---|---|---|---|
| `offset` | 0 / 0 | 10 / 0.4 | 0 | Arbeitskoordinaten-Offset, der nach dem Antasten über `G10 L20` angewendet wird |
| `max_travel` | 30 / 1.2 | −50 / −2 | 360 | Maximaler Tastweg; negativ = Tasten in Richtung des Maschinennullpunkts |
| `retract` | 5 / 0.2 | 3 / 0.12 | 10 | Retraktionsweg nach dem ersten Kontakt (immer positiv) |
| `feed_rate` | 300 / 12 | 200 / 8 | 100 | Vorschub für Antasten und Retraktion; der präzise Vorschub verwendet die Hälfte dieses Werts |

**Tasteinheit (a14):** Die Einheit einer linearen Achse ist die Arbeitseinheit G20/G21 oder die Berichtseinheit (`$13` / `report_inches`), wenn `esp3d_jog_position_unit` ("Commands in position unit") aktiviert ist; sie wird bei jeder Erstellung der Ansicht gelesen. Drehachsen sind nie in inch. Werte werden mit bis zu 4 Dezimalstellen angezeigt und gesendet (nachgestellte Nullen werden entfernt): eine Dezimalstelle wird zum Runden verwendet (eine 15,05-mm-Platte wurde zu `Z15.1`, 0,59 in wurde zu `Z0.6`). Der Vorschub ist eine Ganzzahl in mm/min und hat eine Dezimalstelle in in/min.

### `ProbeResult` (öffentlich)

Wird für die Kommunikation zwischen den Ansichten verwendet. Deklariert in `probe_screen.h`.

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // No probe performed / reset
    SUCCESS   = 1,  // Probe completed and offset applied
    FAILED    = 2,  // Error, alarm, or no contact
    CANCELLED = 3   // User pressed STOP
};
```

### `ProbeState` (intern)

Interne Enum der State Machine, die steuert, welche GCode-Befehle gesendet und welche Antworten der Firmware erwartet werden.

| Zustand | Beschreibung |
|---|---|
| `IDLE` | Bereit, wartet auf eine Benutzeraktion |
| `PRE_CHECK` | Maschine bereits Idle: Start sofort (der Wert wird direkt gelesen, da ESP3DValues nur bei einer Änderung meldet); andernfalls wird `?` gesendet und der Bildschirm wartet auf Idle. Ein stabiler Zustand, der ungleich Idle ist und von selbst nie Idle wird (Hold, Alarm, Door, Fehler), verweigert den Start und meldet dies; Übergangszustände (Run, Jog, Home) warten |
| `SEEK` | Schnelle G38.2-Abtastung läuft, wartet auf `[PRB:...]` |
| `RETRACT` | Rückzug `G1` läuft, wartet auf Idle |
| `FEED` | Langsame präzise G38.2 läuft, wartet auf `[PRB:...]` |
| `APPLY_OFFSET` | `G10 L20` läuft, wartet auf Idle |
| `SUCCESS` | Sequenz abgeschlossen, Offset angewendet |
| `FAILED` | Ein Schritt hat einen Fehler, einen Alarm oder keinen Kontakt erzeugt |
| `CANCELLED` | Benutzer hat STOP gedrückt: Feed Hold gesendet und die nächste Fortsetzung als Soft-Reset vorbereitet |

---

## State Machine der Sondensequenz

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : Benutzer drückt PLAY

    PRE_CHECK --> SEEK : firmware_status IDLE\nsenden G91 G38.2 F_feed
    PRE_CHECK --> FAILED : firmware_status ALARM oder Fehler\noder stabiles Hold / Door beim Start
    PRE_CHECK --> PRE_CHECK : firmware_status RUN\nwarten

    SEEK --> RETRACT : probe_status Kontakt 1\nsenden G91 G1 F feed_rate
    SEEK --> FAILED : probe_status Kontakt 0\nkein Kontakt erkannt
    SEEK --> FAILED : firmware_status ALARM oder Fehler

    RETRACT --> FEED : firmware_status IDLE\nsenden G91 G38.2 F_feed_half
    RETRACT --> FAILED : firmware_status ALARM oder Fehler

    FEED --> APPLY_OFFSET : probe_status Kontakt 1\nsenden G10 L20 P0
    FEED --> FAILED : probe_status Kontakt 0
    FEED --> FAILED : firmware_status ALARM oder Fehler

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE\nOffset angewendet, Modi wiederhergestellt
    APPLY_OFFSET --> FAILED : firmware_status ALARM oder Fehler

    SUCCESS --> IDLE : Benutzer drückt PLAY erneut
    FAILED --> IDLE : Benutzer drückt PLAY erneut
    CANCELLED --> IDLE : Benutzer drückt PLAY erneut

    SEEK --> CANCELLED : Benutzer drückt STOP\nfeed-hold senden
    RETRACT --> CANCELLED : Benutzer drückt STOP\nfeed-hold senden
    FEED --> CANCELLED : Benutzer drückt STOP\nfeed-hold senden
    APPLY_OFFSET --> CANCELLED : Benutzer drückt STOP\nfeed-hold senden
```

> **Timeout-Sicherheit**: Ein Einmal-LVGL-Timer wird bei `startProbeSequence()` gestartet und deckt die **gesamte** Sequenz ab: SEEK = `|max_travel|` bei `feed_rate`, RETRACT = `retract` bei `feed_rate`, FEED = `|max_travel|` bei `feed_rate / 2`. Seine Dauer beträgt `clamp(sum of step times (min) × 60 × 1.5 + 5, 10, 300) seconds` (das Limit betrug 120 s, zu kurz bei der Halbgeschwindigkeitsfahrt auf langen Wegen). Beim Ablaufen wird ein Feed-Hold (`!`) gesendet und der Zustand wechselt zu `FAILED`.

> **STOP (a14):** Auf den Feed-Hold folgt `esp3dGcodeHandler.requestResetBeforeResume()`: Ein Fortsetzen würde die abgebrochene Probefahrt neu starten, daher wird das nächste `~` als Host-Purge + Soft-Reset behandelt (siehe [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)). Der Hold behält den Zustand der Maschine und die CANCELLED-/FAILED-Meldung bei, bis der Benutzer reagiert. Erneutes Drücken von STOP im Zustand CANCELLED sendet nichts (kein zweites `!`). Fehlerwerte werden ohne Rücksicht auf die Groß-/Kleinschreibung verglichen (`ERROR:<code>`, `ERROR:<msg>` oder eine rohe `Error:`-Zeile).

---

## GCode-Befehle

| Probenschritt | Gesendeter GCode | Hinweise |
|---|---|---|
| `PRE_CHECK` | `?` (Realtime), nur wenn nicht bereits Idle | Bestätigt, dass die Maschine Idle ist, bevor gestartet wird |
| `SEEK` | `G91 [unit] G38.2 {Axis}{max_travel} F{feed_rate}` | Schnelle Probefahrt; `max_travel` darf negativ sein (z. B. Z nach unten) |
| `RETRACT` | `G91 [unit] G1 {Axis}{±retract} F{feed_rate}` | Rückzug in die entgegengesetzte Richtung des Vorzeichens von `max_travel`, mit der Vorschubgeschwindigkeit des Benutzers (ein festes `F200` bedeutete 200 in/min in G20) |
| `FEED` | `G91 G38.2 {Axis}{max_travel} F{feed_rate/2}` | Langsame, präzise Probefahrt |
| `APPLY_OFFSET` | `G10 L20 P0 {Axis}{offset}`, danach die Wiederherstellungszeile | Setzt den Nullpunkt der Arbeitskoordinaten bei der gemessenen Position + Offset; stellt anschließend die Arbeitseinheit und den Distanzmodus wieder her, die beim Start aus `[GC:]` gelesen wurden |
| STOP / Timeout | `!` (Realtime Feed Hold) | Wird bei Abbruch durch den Benutzer oder bei Sicherheits-Timeout gesendet |

**Modale Wörter (`prepareProbeModalState()`, a14):** Jede Probefahrtzeile ist G91 und enthält ein Einheitenwort (`G20` / `G21`), wenn die Probeeinheit nicht der Arbeitseinheit entspricht (Meldung der Einheit mit `esp3d_jog_position_unit` oder eine Drehachse in G20). Beide sind modal, daher stellt die letzte Zeile einer erfolgreichen Sequenz den Distanzmodus und die Arbeitseinheit wieder her, die aus `[GC:]` gelesen wurden. Nach einem Fehler (Alarm) oder einem STOP (Hold, danach Reset beim Fortsetzen) wird nichts wiederhergestellt: Der Reset stellt die Standardmodi der Steuerung wieder her, und eine in der Warteschlange stehende Zeile würde im Alarm abgewiesen. Bei unbekanntem Parser-Zustand (noch kein `[GC:]`) wird nichts wiederhergestellt.

Der Achsenbuchstabe wird aus `ESP3DValuesIndex::axis_names` aufgelöst, um die UVW-Benennung von grblHAL `$376` korrekt zu berücksichtigen (z. B. `U`, `V`, `W` anstelle von `A`, `B`, `C`). FluidNC greift auf `XYZABC` zurück, wenn das Feld fehlt.

---

## Layout der Benutzeroberfläche

Der Bildschirm verwendet einen `GenericScreen`-Container mit drei Bereichen:

```
┌──────────────────────────────────────────┐
│  [Axis label / lock icon]  WPos: 0.000   │
│                            MPos: 0.000   │
│  [O: 10.0]  [T: -50.0]                  │
│  [R:  3.0]  [F: 200  ]                  │
│  ──────────────────────────────────────  │
│  Probe status text...      [spinner/icon]│
│  X Y Z      A B C P  (pin indicators)   │
├──────────────────────────────────────────┤
│   [OK]         [Play/Stop]       [Back]  │
└──────────────────────────────────────────┘
```

- **Achsentaste** (`btnAxe`): zeigt den aktiven Achsbuchstaben oder ein Schlosssymbol. Ein Tippen wechselt die Achsen im Touch-Modus; der Hardware-Schalter-Modus verwendet die physische Position.
- **Positionsanzeige**: zwei übereinander angeordnete Beschriftungen — WPos (große Schrift, Arbeitskoordinaten) und MPos (mittlere Schrift, Maschinenkoordinaten) für die ausgewählte Achse.
- **Parameterschaltflächen (2×2-Raster)**: `O:` Versatz, `T:` max. Hub, `R:` Rückzug, `F:` Vorschub. Alle vier sind Elemente in `PanelComponent` und können mit dem Encoder navigiert werden.
- **Statusleiste**: eine scrollende Textbeschriftung sowie entweder ein Spinner (aktive Zustände) oder ein farbiges Symbol (`ok_b` grün = SUCCESS, `close_b` rot = FAILED/CANCELLED).
- **Pin-Anzeigen**: 7 kleine quadratische Beschriftungen (X Y Z A B C P), die je nach aktiven Pin-Zuständen aus `[PRB:...]` und den Limit-Eingängen ein- bzw. ausgeblendet werden; angezeigt werden nur Pins bis `axis_count` (P = Probepin ist immer sichtbar).
- **Taste 1 (Mitte)**: Das Symbol wechselt dynamisch zwischen `play_b` und `stop_b`, um den aktuellen Probierzustand widerzuspiegeln.

---

## Datenfluss der Werte-Registrierung

```mermaid
flowchart LR
    FW["FluidNC-Firmware\n(seriell / USB / TCP)"]
    GH["ESP3DGCodeHandlerService\n(parst FluidNC-Ausgabe)"]
    VAL["ESP3DValues\n(beobachtbarer Speicher)"]

    FW -->|Roh-GCode und Status| GH
    GH -->|geparste Felder| VAL

    VAL -->|firmware_status| FSU["on_firmware_status_update\nZustandsübergänge"]
    VAL -->|probe_status PRB| PSU["on_probe_status_update\nKontakterkennung"]
    VAL -->|last_error_status| ESU["on_error_status_update\nFAILED, wenn Antasten aktiv ist"]
    VAL -->|axis_count| ACU["on_axis_count_update\nParameter neu initialisieren, Achsen-UI neu zeichnen"]
    VAL -->|pin_states| PST["on_pins_state_update\nÄnderung erkennen und dann updatePinsStates ausführen"]
    VAL -->|"position_w[x-c]\nposition_m[x-c]"| POU["on_positions_update\nauf 250 ms pro Gruppe gedrosselt"]
    VAL -->|server_status| CSU["on_connection_status_update\nSystem sperren oder entsperren"]
```

### Leistungsoptimierungen

| Ebene | Mechanismus | Detail |
|---|---|---|
| **Ebene 2** — Pin-Zustände | Erkennung von Zeichenfolgenänderungen | `last_known_pin_states[]` wird über `strcmp` verglichen; alle 7 LVGL hide/show-Aufrufe werden übersprungen, wenn sich die Zeichenfolge nicht geändert hat (Callbacks laufen mit 10 Hz) |
| **Ebene 3** — Positionsanzeige | Zeitstempeldrosselung pro Gruppe | Separate `last_wpos_display_update_ms` / `last_mpos_display_update_ms`; Mindestintervall 250 ms pro Gruppe, damit beide WPos- und MPos-Callbacks unabhängig voneinander gedrosselt werden |
| **Ebene 3** — Positions-Flush | `position_flush_timer` | Wird alle 300 ms ausgelöst, um alle ausstehenden gedrosselten Aktualisierungen anzuwenden, sodass keine Aktualisierung dauerhaft verloren geht |
| **Verzögerte Overlays** | `lv_timer_create` beim Start | `FirmwareStatusComponent` und `ConnectionStatusComponent` werden erst nach `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS` erstellt, um das initiale Zeichnen der Ansicht nicht zu blockieren |

---

## Unterstützung für mehrere Achsen

Die Ansicht unterstützt 3 bis 6 physische Achsen über `axis_count` (gesteuert durch `ESP3DValuesIndex::axis_count`):

```mermaid
flowchart TD
    AC["axis_count-Wert"] --> A3["3 Achsen\nSlot 0=X  1=Y  2=Z\nSlot 3 = Position LOCK"]
    AC --> A4["4 Achsen\nSlot 0=X  1=Y  2=Z  3=A"]
    AC --> A5["5 oder 6 Achsen (erweitert)\nSlot 0=X  1=Y  2=Z\nSlot 3 durchläuft A, B, C\nüber extended_axis_index"]
```

**Touch-Modus** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): Ein Tippen auf die Achsenbeschriftung schaltet in einer Schleife durch **alle** echten Achsen (X→Y→Z→A→…→X). Die Sperrposition ist nicht Teil des Touch-Zyklus — das Sperren wird von der Hauptansicht verwaltet.

**Hardware-Schalter-Modus** (`ESP3D_HARDWARE_SWITCH_FEATURE`): Der physische Schalter mit 4 Positionen steuert die Achsauswahl. Die Schaltfläche für die Achsenbeschriftung ist nur anklickbar, wenn `axis_count > 4` ist und sich der Schalter in Position 3 befindet, um die erweiterte Achse (A/B/C) durchzuschalten.

Die Parameterwerte der Sonde (offset, max_travel, retract, feed_rate) werden pro Index der echten Achse gespeichert. `initializeProbeAxisValues()` fügt nur **fehlende** Einträge ein — bestehende Benutzeränderungen werden niemals überschrieben.

---

## Lebenszyklus und Bereinigung der Ansicht

```mermaid
sequenceDiagram
    participant Caller as Aufrufer (z. B. main_screen)
    participant PM as UIManager
    participant PS as probeScreen
    participant LVGL as LVGL

    Caller->>PS: create()
    PS->>LVGL: Neues GenericScreen + PanelComponent
    PS->>PM: registerScreen(probe)
    PS->>PS: Registrierung bei ESP3DValues (14 Indizes)
    PS->>LVGL: lv_obj_add_event_cb(DELETE, onScreenDestroy)

    Note over PS: Ansicht ist aktiv, Benutzer interagiert

    PS->>PS: Benutzer drückt auf Back (onButton2Release)
    PS->>LVGL: cleanup_timer löst prepareForDestruction aus
    PS->>PS: Sondenabfolge stoppen, falls aktiv (feed-hold senden)
    PS->>PS: probe_timeout_timer abbrechen
    PS->>PS: position_flush_timer abbrechen
    PS->>PS: Registrierung aller 14 ESP3DValues-Indizes aufheben
    PS->>LVGL: transition_timer ruft createScreen(next_target) auf
    LVGL->>PS: LV_EVENT_DELETE löst onScreenDestroy aus
    PS->>PM: unregisterScreen(probe)
    PS->>PS: GenericScreen-Instanz löschen
```

Die Zerstörung folgt dem standardmäßigen Makro-Muster `ESP3D_TRANSITION_*`, das über alle Bildschirme hinweg gemeinsam genutzt wird. `prepareForDestruction()` ist durch die Flags `cleanup_executed_` und `is_prepared_for_destruction_` gegen eine doppelte Ausführung geschützt. Ist die Sondensequenz aktiv, wenn die Zerstörung ausgelöst wird, wird vor dem Aufheben der Registrierung ein Echtzeit-Vorschub-Halt (`!`) gesendet.

---

## Öffentliche API

Deklariniert in `main/display/cnc/fluidnc/screens/probe_screen.h`.

| Funktion | Signatur | Beschreibung |
|---|---|---|
| `create` | `void create()` | Erstellt und lädt die Sondenansicht. Löst bei einem kritischen Allokationsfehler (Bildschirm, PanelComponent) einen `std::runtime_error` aus. |
| `setReturnScreen` | `void setReturnScreen(ESP3DScreenType screen)` | Überschreibt das Standard-Ziel für die Rückkehr (Hauptansicht). Muss **vor** `create()` aufgerufen werden, wenn ein benutzerdefinierter Aufrufer das Ergebnis empfangen soll. Wird nach jedem Übergang auf den Standard zurückgesetzt. |
| `clearResult` | `void clearResult()` | Setzt `last_result` auf `ProbeResult::NONE` zurück. Sollte aufgerufen werden, bevor zur Sondenansicht navigiert wird. |
| `getResult` | `ProbeResult getResult()` | Gibt das Ergebnis der letzten abgeschlossenen Sondensequenz zurück. |

### Typischer Aufrufer-Ablauf (z. B. `change_tool_screen`)

```mermaid
sequenceDiagram
    participant CT as change_tool_screen
    participant PS as probeScreen

    CT->>PS: clearResult()
    CT->>PS: setReturnScreen(change_tool)
    CT->>PS: create()

    Note over PS: Der Benutzer führt die Sondensequenz vollständig aus

    PS->>CT: navigiert zurück zu change_tool
    CT->>PS: getResult()
    PS-->>CT: ProbeResult SUCCESS oder FAILED oder CANCELLED
```

---

## Abhängigkeiten

| Abhängigkeit | Rolle | Referenz |
|---|---|---|
| `GenericScreen` | Container des Host-Bildschirms, Rotation, `VirtualButtonsComponent` | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `PanelComponent` | Mit dem Encoder navigierbare Liste der 4 Parameter der Probe | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `FirmwareStatusComponent` | Overlay, das den Maschinenstatus von FluidNC anzeigt | [fluidnc_module.md](fluidnc_module.md) |
| `ConnectionStatusComponent` | Overlay, das den Verbindungsstatus des Transports anzeigt | [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) |
| `inputScreen` | Numerischer `InputEditor` zum Bearbeiten der Probenparameter | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DValues` | Observables System — Registrierungen steuern alle UI-Aktualisierungen | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `ESP3DGCodeHandlerService` | Sendet G38.2 / G1 / G10 und Echtzeit-Befehle `?` / `!` | [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) |
| `UIManager` | Sperrzustand (Benutzer + System), Design-Tokens, Ausrichtungswinkel | [UI_Framework_Screens.md](UI_Framework_and_Screens.md) |
| `ESP3DTranslationService` | Alle für den Benutzer sichtbaren Zeichenketten (Schrittbeschriftungen, Fehlermeldungen) | [Core_Platform_Infrastructure.md](Core_Platform_and_Infrastructure.md) |
| `esp_timer` | Monotone Uhr mit hoher Auflösung für die Zeitstempel der Positions-Drosselung | In ESP-IDF enthalten |

---

## Wichtige Implementierungshinweise

- **Kein `std::string` bei der Formatierung auf dem Hot-Path**: Die Anzeigewerte der Probenparameter werden mit `snprintf` in einen `char buffer[32]` fester Größe formatiert, um Heap-Allokationen in hochfrequenten Pfaden zu vermeiden.
- **`std::map` für Probenwerte**: akzeptabel, da auf die Map nur bei Benutzerinteraktion zugegriffen wird (Achsauswahl, Parameterbearbeitung, Start der Sequenz), niemals innerhalb eines Callbacks einer hochfrequenten Registrierung.
- **Kein `throw` aus LVGL-Timer-Callbacks**: Die verzögerte Erstellung des Overlays verwendet `new (std::nothrow)` und protokolliert Fehler, anstatt eine Ausnahme auszulösen; eine nicht abgefangene Ausnahme innerhalb eines LVGL-Timer-Callbacks würde `std::terminate` aufrufen und das Board zurücksetzen.
- **Auflösung des Achsbuchstabens zum Aufrufzeitpunkt**: `getAxisLetter()` liest `ESP3DValuesIndex::axis_names` bei jedem Aufruf (nicht gecacht), um die UVW-Benennung von grblHAL `$376` über die gesamte Sitzung hinweg korrekt widerzuspiegeln, ohne dass bei Einstellungsänderungen ein erneutes Rendern nötig ist.
- **Erhalt des Fokus über den InputEditor-Umweg**: `saved_focus_item_id` speichert das Element, das bearbeitet wird, bevor zu `input_screen` navigiert wird. Bei der erneuten Erstellung des Bildschirms (Rückkehr vom InputEditor) stellt `panel_component->setFocusedItem(saved_focus_item_id)` die visuelle Hervorhebung sofort wieder her.
- **Zwei-Callback-Zustandsmaschine**: `firmware_status` steuert die Phasenübergänge (Erkennung von Idle zwischen den Schritten), während `probe_status` den physischen Kontakt innerhalb der Phasen SEEK und FEED bestätigt oder verneint. Beide Callbacks sind erforderlich; keiner von ihnen allein reicht aus, um die Sequenz korrekt fortzuschreiten.
- **Positionen beim Achswechsel (a14)**: ESP3DValues meldet nur Änderungen, daher werden sie bei einer ruhenden Maschine nie aktualisiert; der Bildschirm liest die aktuellen Werte der neuen Achse, anstatt die vorherige Achse oder `0000.000` beizubehalten.
- **Badges der Positionsschaltflächen (a14)**: oben rechts die Einheit der gemeldeten Positionen (`mm` / `in`, `position_unit.h`) und unten rechts das aktive WCS (das von `G10 L20 P0` überschrieben wird), aktualisiert bei jedem Öffnen (bei grbl / grblHAL wird der Parser-Zustand nur bei der Verbindung abgefragt; `$G` wird erneut gesendet, sofern eine Verbindung besteht).
- **Geöffnet vom Werkzeugwechsel-Bildschirm aus (a14)**: Die Probe wird auf Z gesetzt, und die Statuszeile teilt dem Benutzer mit, was zu tun ist, anstatt `Idle` anzuzeigen (es wird nichts bewegt, bis Play gedrückt wird).
- **Visuelles Feedback bei Sperre**: Wenn `UIManager::getLockState()` den Wert `true` hat, erhalten alle interaktiven Elemente (Parameterschaltflächen, Positionsbeschriftungen, Panel-Elemente) `LV_OPA_30` und `LV_STATE_DISABLED`. Das `VirtualButtonsComponent` rendert mit sperrberücksichtigenden Stilen neu. Die Sperre wird entweder durch die Hardware-Schalterstellung 3 (≤ 3-Achsen-Modus) oder durch einen nicht verbundenen Transport ausgelöst (`server_status != "C"`).


## Designdokumente (Repository)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/probe_screen.md)
