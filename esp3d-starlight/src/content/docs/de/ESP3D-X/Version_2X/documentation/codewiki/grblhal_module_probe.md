---
title: "grblhal_module_probe"
---

# grblhal_module_probe

## Einführung

Das Modul `grblhal_module_probe` implementiert die **Ansicht zur Werkzeuglängen-/Werkstück-Tastmessung** für das Firmware-Ziel **grblHAL**. Es stellt eine Touch-/Encoder-gesteuerte Benutzeroberfläche bereit, die den Bediener durch einen zweistufigen Tastzyklus führt (schnelles Antasten → Zurückfahren → langsamer präziser Vorschub → Offset anwenden), überwacht den Maschinenzustand über die Echtzeit-Statusmeldungen von grblHAL und übermittelt das Messergebnis an die aufrufende Ansicht zurück.

Das Modul befindet sich unter:
```
main/display/cnc/grblhal/screens/probe_screen.cpp
namespace probeScreen
```

Es ist eine von drei parallelen Implementierungen von Tastansichten — die beiden anderen richten sich an [grbl_module_probe](grbl_module_probe.md) und [fluidnc_module_probe](fluidnc_module_probe.md) — wobei jede an das Statusmeldungsprotokoll ihrer Firmware angepasst ist, aber die gleiche visuelle Struktur teilt.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph grblhal_module["grblhal_module"]
        ROUTER["Ansichten-Router<br/>(esp3d_screen_type.cpp)"]
        CONN["ConnectionStatusComponent<br/>(grblhal-Variante)"]
        FW["FirmwareStatusComponent<br/>(gemeinsam für CNC)"]
        PROBE["probeScreen-Namespace<br/>(probe_screen.cpp)"]
        CHANGE["changeTool-Ansicht"]
        FILES["Dateien-Ansicht"]
    end

    subgraph ui_framework["UI-Framework"]
        GENERIC["GenericScreen"]
        PANEL["PanelComponent<br/>(4 Sondenparameter)"]
        VBTN["VirtualButtonsComponent<br/>(OK · Play/Stop · Back)"]
        INPUT_SCR["inputScreen (numerisch)"]
    end

    subgraph core_platform["Kernplattform"]
        VALUES["ESP3DValues<br/>(beobachtbarer Datenspeicher)"]
        GCODE_HANDLER["esp3dGcodeHandler<br/>(grblHAL)"]
        UIMGR["UIManager"]
        TRANS["TranslationService"]
    end

    ROUTER -->|"createScreen(probe)"| PROBE
    PROBE --> GENERIC
    PROBE --> PANEL
    PROBE --> CONN
    PROBE --> FW
    GENERIC --> VBTN
    PROBE -->|"Parameterbearbeitung"| INPUT_SCR
    PROBE -->|"subscribe/get"| VALUES
    PROBE -->|"sendGcode"| GCODE_HANDLER
    PROBE -->|"Sperrzustand"| UIMGR
    PROBE -->|"Beschriftungen übersetzen"| TRANS
```

Siehe [grblhal_module](grblhal_module.md) für den umfangreicheren Satz von Ansichten.  
Siehe [cnc_grblhal](cnc_grblhal.md) für den GCode-Handler, der Befehle weiterleitet.  
Siehe [gcode_host](gcode_host.md) für die Mechanismen von Streaming und Flusssteuerung.

---

## Komponentenübersicht

### Datenstrukturen

#### `ProbeAxisValues`
Sonden-Parametersatz pro Achse. Pro Achsindex wird eine Instanz in einem `std::map<uint32_t, ProbeAxisValues>` aufbewahrt, die **Achsenwechsel übersteht** — Benutzereingaben auf einer Achse gehen nicht verloren, wenn der Benutzer eine andere Achse auswählt.

| Feld | Typ | Standard (Z) | Beschreibung |
|---|---|---|---|
| `offset` | `float` | `10.0` mm | Offset der Werkstückkoordinaten, der nach dem Kontakt über `G10 L20` angewendet wird |
| `max_travel` | `float` | `−50.0` mm | Maximale Sondenbewegung; negativ = abwärts (Z), positiv = aufwärts |
| `retract` | `float` | `3.0` mm | Retract-Distanz zwischen dem schnellen Suchdurchlauf und dem Vorschubdurchlauf (immer positiv) |
| `feed_rate` | `float` | `200.0` mm/min | Vorschub für den schnellen Suchdurchlauf; der Vorschubdurchlauf läuft mit `feed_rate / 2` |

Standardwerte pro Achsgruppe:

| Achse | offset | max_travel | retract | feed_rate |
|---|---|---|---|---|
| X, Y | 0 mm | +30 mm | 5 mm | 300 mm/min |
| Z | 10 mm | −50 mm | 3 mm | 200 mm/min |
| A, B, C | 0 mm | +360 mm | 10 mm | 100 mm/min |

#### `ProbeInputContext`
Flüchtiger Kontext, der an [inputScreen](common_screens.md) übergeben wird, wenn der Benutzer einen numerischen Editor für einen der vier Sondenparameter öffnet.

#### `ProbeResult` (Enum der öffentlichen API)
Endgültiges Ergebnis, das nach dem Verlassen der Ansicht an den Aufrufer zurückgegeben wird:
- `NONE` — es wurde noch keine Sonderung ausgeführt
- `SUCCESS` — Kontakt erkannt und Offset angewendet
- `FAILED` — die Sonderung hat nicht ausgelöst oder es ist ein grblHAL-Fehler aufgetreten
- `CANCELLED` — der Benutzer hat Stop gedrückt

#### `ProbeState` (Enum der internen Zustandsmaschine)
Siehe [Sondezustandsmaschine](#zustandsautomat-der-sonde) unten.

---

### UI-Komponenten

```mermaid
graph TD
    SCR["GenericScreen (ESP3DScreenType::probe)"]
    SCR --> AXE["Achs-Chip (btnAxe)<br/>Antippen wechselt die Achse"]
    SCR --> POS["Positionsbereich<br/>WPos (groß) / MPos (klein)"]
    SCR --> PARAMS["4x Parameterschaltflächen (2x2-Raster)<br/>O: Offset · T: MaxTravel<br/>R: Retract · F: FeedRate"]
    SCR --> STATBAR["Statusleiste der Sonde<br/>Textbeschriftung · Spinner · OK-/Schließen-Symbol"]
    SCR --> PINS_LIN["Pin-Anzeigen linear (XYZ)"]
    SCR --> PINS_ROT["Pin-Anzeigen rotierend (ABC · P · O)"]
    SCR --> VBTN["VirtualButtons<br/>btn0: OK/EncoderMode<br/>btn1: Play-Stop<br/>btn2: Back"]
    SCR --> FW_COMP["FirmwareStatusComponent<br/>(verzögert, oben links)"]
    SCR --> CONN_COMP["ConnectionStatusComponent<br/>(verzögert, oben rechts)"]
    PARAMS -->|"Encoder-Navigation + Aktivierung"| PANEL["PanelComponent<br/>(4 Elemente, Encoder-Fokusring)"]
    PARAMS -->|"Wert bearbeiten"| INPUT["inputScreen (numerisch)"]
```

#### Buttons für Sondenparameter (2 × 2 Raster)

| ID | Kurze Beschriftung | Vollständige Beschriftung | Einheit | Einschränkungen |
|---|---|---|---|---|
| 0 | `O:` | Offset | mm / in | `-9999.9 … +9999.9`, 3 Nachkommastellen |
| 1 | `T:` | Max Travel | mm / in | `-9999.9 … +9999.9`, 3 Nachkommastellen |
| 2 | `R:` | Retract Distance | mm / in | `0 … +9999.9` (nur positive Werte), 3 Nachkommastellen |
| 3 | `F:` | Feed Rate | mm/min | `1 … +9999`, 0 Nachkommastellen (Ganzzahl) |

Das fokussierte Element wird mit einem dickeren Rahmen in der Farbe von `border_focus` hervorgehoben; alle anderen zeigen `ESP3D_MENU_BORDER_COLOR` in Standardbreite. Der [PanelComponent](ui_components.md) steuert die encoderbasierte Navigation zwischen diesen vier Elementen.

#### Virtuelle Buttons

| Index | Icon im Ruhezustand | Aktives Icon (Sondierung) | Funktion |
|---|---|---|---|
| 0 | `ok_b` | `ok_b` | Encoder-Modus umschalten (Navigation vs. Bearbeitung) |
| 1 | `play_b` | `stop_b` | Sonde starten / Sonde stoppen. Deaktiviert, solange die Sonde getrennt ist (`Pn:O`). |
| 2 | `back_b` | `back_b` | Zurück navigieren (mit Bereinigung des Übergangs) |

#### Pin-Anzeigen
Es werden acht quadratische Anzeigetexte gepflegt — eines pro Pin-Zeichen der Maschine:

| Index | Pin-Zeichen | Container | Angezeigt, wenn |
|---|---|---|---|
| 0–2 | X, Y, Z | `pins_container_linear` | `axis_count` erfasst es UND der Pin ist aktiv |
| 3–5 | A / U, B / V, C / W | `pins_container_rotary` | `axis_count` erfasst es UND der Pin ist aktiv |
| 6 | P | `pins_container_rotary` | Sondenkontakt ausgelöst (`Pn:P`) |
| 7 | O | `pins_container_rotary` | Sonde **getrennt** (`Pn:O`) |

`P` und `O` schließen sich in den grblHAL-Meldungen gegenseitig aus und teilen sich denselben Flex-Slot, daher wird kein zusätzlicher horizontaler Platz verbraucht.

---

## Achsenverwaltung

### Modi der Achsenzahl

Die Ansicht passt sich der konfigurierten Achsenzahl von grblHAL an (empfangen über `ESP3DValuesIndex::axis_count`):

```mermaid
graph LR
    subgraph three["3 Achsen oder weniger"]
        A0["Schalterposition 0-2 - X / Y / Z"]
        A3["Schalterposition 3 - LOCK"]
    end
    subgraph four["4 Achsen"]
        B0["Schalterposition 0-3 - X / Y / Z / A"]
    end
    subgraph five["5 oder mehr Achsen"]
        C0["Schalterposition 0-2 - X / Y / Z"]
        C3["Schalterposition 3 - erweiterter Steckplatz<br/>(Achsenchip antippen, um zwischen A-B-C zu wechseln)"]
    end
```

Die Sperrposition (Schalter Slot 3 bei Maschinen mit 3 oder weniger Achsen) setzt `UIManager::userSetLockState(true)`, graut alle interaktiven Elemente aus und deaktiviert die Schaltfläche Play.

### Umbenennung von UVW (grblHAL `$376`)
`getAxisLetter(uint32_t axis_index)` liest den Observable `axis_names` (`ESP3DValuesIndex::axis_names`). Wenn grblHAL `"XYZUVW"` meldet, werden die Achsen 3/4/5 anstelle von A/B/C als U/V/W benannt. Alle GCode-Befehle (`G38.2`, `G1`, `G10 L20`) und die Beschriftungen der Pin-Anzeigen berücksichtigen diese Benennung automatisch.

---

## Zustandsautomat der Sonde

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PRE_CHECK : Play gedrückt (Sonde verbunden)
    IDLE --> FAILED : Play gedrückt (Sonde nicht verbunden Pn:O)

    PRE_CHECK --> SEEK : firmware_status IDLE - Maschine bereit
    PRE_CHECK --> FAILED : firmware_status ALARM oder ERROR

    SEEK --> RETRACT : PRB contact 1 - Kontakt erkannt
    SEEK --> FAILED : PRB contact 0 - kein Kontakt oder ALARM/ERROR

    RETRACT --> FEED : firmware_status IDLE - Rückzug abgeschlossen
    RETRACT --> FAILED : firmware_status ALARM oder ERROR

    FEED --> APPLY_OFFSET : PRB contact 1 - Kontakt erkannt
    FEED --> FAILED : PRB contact 0 - kein Kontakt oder ALARM/ERROR

    APPLY_OFFSET --> SUCCESS : firmware_status IDLE - G10 abgeschlossen
    APPLY_OFFSET --> FAILED : firmware_status ALARM oder ERROR

    SEEK --> CANCELLED : Stopp gedrückt
    RETRACT --> CANCELLED : Stopp gedrückt
    FEED --> CANCELLED : Stopp gedrückt
    APPLY_OFFSET --> CANCELLED : Stopp gedrückt

    PRE_CHECK --> FAILED : Zeitüberschreitung
    SEEK --> FAILED : Zeitüberschreitung
    RETRACT --> FAILED : Zeitüberschreitung
    FEED --> FAILED : Zeitüberschreitung
    APPLY_OFFSET --> FAILED : Zeitüberschreitung

    SUCCESS --> IDLE : Play erneut gedrückt
    FAILED --> IDLE : Play erneut gedrückt
    CANCELLED --> IDLE : Play erneut gedrückt

    SUCCESS --> [*] : Zurückgedrückt
    FAILED --> [*] : Zurückgedrückt
    CANCELLED --> [*] : Zurückgedrückt
    IDLE --> [*] : Zurückgedrückt
```

Jeder Endzustand (`SUCCESS`, `FAILED`, `CANCELLED`) setzt `ProbeResult` für die Kommunikation zwischen den Ansichten und aktualisiert das Symbol in der Statusleiste (`ok_b` grün / `close_b` rot).

---

## GCode-Sondensequenz

```mermaid
sequenceDiagram
    participant UI as probeScreen
    participant GH as esp3dGcodeHandler
    participant FW as grblHAL-Firmware
    participant VAL as ESP3DValues

    Note over UI: Play gedrückt - startProbeSequence()
    UI->>GH: "?" Echtzeitstatus, hohe Priorität
    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - PRE_CHECK zu SEEK
    UI->>GH: "G91 G38.2 Z-50.0 F200" - SEEK-Schnellpass

    FW-->>VAL: firmware_status = RUN
    FW-->>VAL: PRB 0.000,0.000,-12.345:1
    VAL-->>UI: on_probe_status_update - Kontakt true - SEEK zu RETRACT
    UI->>GH: "G91 G1 Z3 F200" - RETRACT (F = Vorschubgeschwindigkeit des Benutzers)

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - RETRACT zu FEED
    UI->>GH: "G91 G38.2 Z-50.0 F100" - Vorschubgeschwindigkeit durch 2 geteilt

    FW-->>VAL: PRB 0.000,0.000,-12.347:1
    VAL-->>UI: on_probe_status_update - Kontakt true - FEED zu APPLY_OFFSET
    UI->>GH: "G10 L20 P0 Z10.0" - APPLY_OFFSET

    FW-->>VAL: firmware_status = IDLE
    VAL-->>UI: on_firmware_status_update - SUCCESS
    Note over UI: Symbol ok_b angezeigt, ProbeResult SUCCESS gespeichert
```

### GCode-Befehle pro Schritt

| Schritt | GCode-Vorlage | Hinweise |
|---|---|---|
| PRE_CHECK | `?` (Echtzeit) | Wird mit hoher Priorität gesendet; prüft vor der Sonde, ob die Maschine im Zustand Idle ist |
| SEEK | `G91 G38.2 {axis}{max_travel} F{feed_rate}` | Schnelle Sondenfahrt; inkrementeller Modus |
| RETRACT | `G91 G1 {axis}{±retract} F{feed_rate}` | Richtung entgegengesetzt zum Vorzeichen von `max_travel`; Vorschub des Benutzers seit a14 (vorher ein fester `F200`) |
| FEED | `G91 G38.2 {axis}{max_travel} F{feed_rate/2}` | Langsame, präzise Fahrt mit halber Seek-Geschwindigkeit |
| APPLY_OFFSET | `G10 L20 P0 {axis}{offset}` | Legt den Werkstückkoordinaten-Offset am Berührungspunkt der Sonde fest |
| STOP | `!` (Vorschub-Halt, Echtzeit) | Hohe Priorität; wird bei Abbruch durch den Benutzer, Achswechsel oder Timeout gesendet |

---

## Sicherheit und Timeout

```mermaid
graph LR
    START["startProbeSequence()"]
    CALC["Timeout berechnen:\n(Bewegungs-, Rückzug- und Vorschubzeiten) x 60 x 1.5 + 5 s\nbegrenzt auf mind. 10 s, max. 300 s"]
    TIMER["Einmaliger lv_timer\n- probeTimeoutCallback()"]
    TIMEOUT["Feed Hold senden (!)\nsetProbeUIState(FAILED, timeout)"]
    CANCEL["stopProbeSequence()\nTimer gelöscht"]

    START --> CALC --> TIMER
    TIMER -->|"löst aus"| TIMEOUT
    CANCEL -->|"Benutzerstopp / Achswechsel / Zerstörung des Bildschirms"| TIMER
```

Außerdem **verweigert** der Bildschirm **den Start** einer Sondenfolge, wenn `probe_disconnected_` den Wert `true` hat (gesetzt durch `Pn:O` in der Pin-Status-Zeichenkette). Der Play-Button wird in diesem Zustand ebenfalls vorsorglich deaktiviert.

---

## Datenfluss und Registrierungen

```mermaid
graph TD
    subgraph Store["ESP3DValues Observable Store"]
        FS["firmware_status"]
        PS["probe_status"]
        ES["last_error_status"]
        AC["axis_count"]
        PI["pin_states"]
        SS["server_status"]
        POS_W["position_w x y z a b c"]
        POS_M["position_m x y z a b c"]
        AN["axis_names"]
    end

    subgraph Subscriptions["probeScreen-Registrierungen"]
        FSU["on_firmware_status_update\n- Übergänge des Zustandsautomaten"]
        PSU["on_probe_status_update\n- Kontakterkennung aus PRB-Meldung"]
        ESU["on_error_status_update\n- FAILED bei Firmware-Fehler erzwingen"]
        ACU["on_axis_count_update\n- Parameter neu initialisieren, neu zeichnen"]
        PIU["on_pins_state_update\n- Pin-Anzeigen und Flag probe_disconnected"]
        CSU["on_connection_status_update\n- Umschalten der Systemsperre"]
        POSU["on_positions_update\n- gedrosselte Anzeige von WPos und MPos"]
    end

    FS --> FSU
    PS --> PSU
    ES --> ESU
    AC --> ACU
    PI --> PIU
    SS --> CSU
    POS_W --> POSU
    POS_M --> POSU
    AN -->|"direkt lesen"| GAL["getAxisLetter()"]
```

### Drosselung der Positionsanzeige

Positionsaktualisierungen eintreffen mit 10 Hz (Statusabfrage von grblHAL). Die Anzeige wendet pro Gruppe ein **Mindestintervall von 250 ms** an (WPos und MPos unabhängig voneinander), zusammen mit einem Flush-Timer, der 300 ms später ausgelöst wird, um eine ausstehende, gedrosselte Aktualisierung anzuwenden. WPos und MPos führen jeweils ihren eigenen Zeitstempel `last_*_display_update_ms`, damit eine Gruppe, die das Tor passiert, die andere nicht verdrängt — beide Gruppen werden aus einem einzigen grblHAL-Statusbericht im selben LVGL-Tick verarbeitet.

### Erkennung von Pin-Zustandsänderungen

`on_pins_state_update` vergleicht den eingehenden String mit dem letzten bekannten Wert mithilfe von `strcmp`. Wenn sie identisch sind, werden alle LVGL-Hide/Show-Vorgänge übersprungen. Das vermeidet 8+ Objektaktualisierungen pro Sekunde, wenn die Maschine im Leerlauf ist.

---

## Lebenszyklus des Bildschirms

```mermaid
sequenceDiagram
    participant ROUTER as Screen-Router
    participant NS as probeScreen::create()
    participant LVGL as LVGL-Kern
    participant TIMER as LVGL-Timer

    ROUTER->>NS: create()
    NS->>NS: Zustand des Übergangs zurücksetzen
    NS->>NS: Registrieren bei ESP3DValues (Firmware, Sonde, Fehler, Achse, Pins, Positionen, Server)
    NS->>LVGL: new GenericScreen(ESP3DScreenType::probe)
    NS->>LVGL: new PanelComponent (4 Sondenparameter-Elemente)
    NS->>LVGL: Achsen-Chip, Positionsbeschriftungen und Parameterschaltflächen im 2x2-Raster erstellen
    NS->>LVGL: Sondenstatusleiste erstellen (Beschriftung + Spinner + Symbol)
    NS->>LVGL: Container für Pin-Anzeigen erstellen (linear XYZ + rotierend ABC P O)
    NS->>LVGL: Encoder-, Schalter- und Zerstörungs-Event-Callbacks registrieren
    NS->>TIMER: Verzögerter Timer - neue FirmwareStatusComponent
    NS->>TIMER: Verzögerter Timer - neue ConnectionStatusComponent
    NS->>TIMER: position_flush_timer (300 ms, wiederholend)
    NS->>NS: updateAxisDisplay() - Anfangszustand

    Note over NS,TIMER: Bildschirm ist aktiv

    ROUTER->>NS: Zurück-Schaltfläche oder Übergang
    NS->>NS: prepareForDestruction()
    NS->>NS: Alle ESP3DValues deregistrieren
    NS->>NS: stopProbeSequence(), wenn die Sonde aktiv ist
    NS->>TIMER: probe_timeout_timer löschen
    NS->>TIMER: position_flush_timer löschen
    NS->>LVGL: prepareForDestruction() an allen Komponenten
    NS->>LVGL: Encoder- und Schalter-Event-Callbacks entfernen
    LVGL->>NS: LV_EVENT_DELETE wird ausgelöst - onScreenDestroy()
    NS->>NS: Komponenten löschen, Bildschirm deregistrieren, GenericScreen löschen
```

Alle Aufräumarbeiten folgen dem Muster **prepare-then-destroy**, das im gesamten [UI Framework](ui_core.md) verwendet wird: `prepareForDestruction()` meldet sich zuerst ab und entfernt die Event-Handler; der LVGL-Callback `LV_EVENT_DELETE` gibt anschließend den Speicher frei. So wird verhindert, dass verwaiste Callbacks nach dem Löschen eines Objekts noch ausgelöst werden.

---

## Kommunikation zwischen den Ansichten (öffentliche API)

```cpp
namespace probeScreen {
    // Called before navigating to the probe screen to configure its return target
    void setReturnScreen(ESP3DScreenType screen);

    // Entry point — called by the screen router
    void create();

    // Called after returning from the probe screen to read the outcome
    ProbeResult getResult();

    // Reset result to NONE (call before launching a new probe sequence)
    void clearResult();
}
```

Typisches Aufrufmuster (z. B. aus der [changeTool-Ansicht](grblhal_module_change_tool.md)):
```cpp
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
// transition to probe screen via UIManager ...

// ... after returning:
if (probeScreen::getResult() == ProbeResult::SUCCESS) {
    // offset has been applied; resume tool change workflow
}
```

---

## Verhalten bei Sperre und Deaktivierung

| Bedingung | Wirkung |
|---|---|
| `server_status != "C"` (nicht verbunden) | `systemSetLockState(true)` — alle Elemente ausgegraut, Play deaktiviert |
| Schalter in Position 3 an einer Maschine mit 3 Achsen oder weniger | `userSetLockState(true)` — dieselbe visuelle Sperre |
| `probe_disconnected_` (`Pn:O` empfangen) | Play-Button proaktiv deaktiviert; Start der Sonde wird mit Fehlermeldung blockiert |
| Eine der obigen Bedingungen entfällt | Elemente wieder aktiviert, `panel_component->updateFocusVisuals()` wird aufgerufen |

Im gesperrten Zustand erhalten die vier Buttons für die Sondenparameter `LV_STATE_DISABLED`, und die Deckkraft ihrer Beschriftung sinkt auf 30 %. Die Positionsbeschriftungen werden ebenfalls abgedunkelt. Der Back-Button (`isLockable = false`) bleibt immer aktiv.

---

## Diagramm der Komponenteninteraktion

```mermaid
graph LR
    subgraph State["probeScreen statischer Zustand"]
        PM["probe_axis_values_map\nstd::map pro Achsindex"]
        ST["current_probe_state\nProbeState-Enum"]
        AX["axis_index\nextended_axis_index"]
        PD["probe_disconnected_\nbool - Pn:O-Gatter"]
    end

    subgraph LVGLObj["LVGL-Objekte"]
        BTN_AXE["btnAxe - Achs-Chip"]
        POS_BIG["position_big_label - WPos"]
        POS_SM["position_small_label - MPos"]
        PARAM_BTN["probe_param_btns 0 bis 3"]
        STAT_LABEL["probe_status_label"]
        SPINNER["processing_spinner"]
        ICON["probe_status_icon"]
        PIN_L["pins_labels 0 bis 7"]
    end

    subgraph ChildComp["Unterkomponenten"]
        PANEL_C["PanelComponent\nEncoder-Fokus, 4 Elemente"]
        VBTN_C["VirtualButtonsComponent\n3 Schaltflächen"]
        FW_C["FirmwareStatusComponent"]
        CONN_C["ConnectionStatusComponent"]
    end

    PM -->|"getCurrentProbeValues()"| PARAM_BTN
    ST -->|"setProbeUIState()"| SPINNER
    ST -->|"setProbeUIState()"| STAT_LABEL
    ST -->|"setProbeUIState()"| ICON
    ST -->|"update_button(1, play_b or stop_b)"| VBTN_C
    PD -->|"update_button(1, enabled?)"| VBTN_C
    AX -->|"getAxisName()"| BTN_AXE
    AX -->|"updatePositionDisplay()"| POS_BIG
    AX -->|"updatePositionDisplay()"| POS_SM
    PANEL_C -->|"ON_FOCUS - Rahmen-Hervorhebung"| PARAM_BTN
    PANEL_C -->|"ON_ACTIVE - inputScreen öffnen"| PARAM_BTN
```

---

## Zentrale Designentscheidungen

1. **Dauerhafte Parameterzuordnung pro Achse** — `probe_axis_values_map` wird beim Achsenwechsel nie geleert. Standardwerte werden nur für neue Einträge eingefügt (abgesichert durch `map::find`), sodass Benutzeränderungen bei Achsenwechsel innerhalb einer einzelnen Ansichtssitzung erhalten bleiben.

2. **Zweistufiges Sonden (Suchfahrt, dann Vorschub)** — Die schnelle Suchfahrt bei voller Vorschubrate findet den ungefähren Kontakt schnell; die langsame Vorschubfahrt bei `feed_rate / 2` aus der zurückgefahrenen Position erreicht eine präzise Wiederholgenauigkeit. Dies ist die übliche Sondenpraxis für grblHAL-/Grbl-Controller.

3. **grblHAL-spezifisches `Pn:O`-Sicherheitsgate** — Das Pin-Zeichen `O` signalisiert, dass der Sonden-Eingang offen (nicht angeschlossen) ist. Die Ansicht erkennt dies in `on_pins_state_update` und deaktiviert sowohl die Play-Schaltfläche als auch verweigert `startProbeSequence()`; das verhindert einen Falschkontakt oder eine unkontrollierte Bewegung, wie sie nur durch die erweiterte Pin-Meldung von grblHAL auftreten können.

4. **Keine dynamische Speicherallokation während des Sondierens** — GCode-Befehlszeichen werden in stack-allozierten `char cmd[128]`-Puffern erstellt. `probe_axis_values_map` ist die einzige Heap-Allokation und wird bei der Erstellung gefüllt, nicht während des Sonden-Vorgangs selbst.

5. **Verzögerte Erstellung der Overlay-Komponenten** — `FirmwareStatusComponent` und `ConnectionStatusComponent` werden über einen einzelnen LVGL-Timer (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) erstellt, nachdem das Haupt-Layout der Ansicht abgeschlossen ist; das verhindert eine Überlastung des LVGL-Tasks während des ersten Renderns.

6. **Zeitstempel für die Positions-Drosselung pro Gruppe** — WPos und MPos haben jeweils eigene `last_*_display_update_ms`-Zeitstempel. Ein gemeinsamer Zeitstempel würde dazu führen, dass das Gate der einen Gruppe verhungert, da beide Gruppen aus einem einzigen grblHAL-Statusbericht im selben LVGL-Tick gesendet werden.

7. **Achsenwechsel bricht den aktiven Sonden-Vorgang ab** — Wenn der Hardware-Schalter oder der Touch-Achsenwähler wechselt, während ein Sonden-Vorgang läuft, wird sofort `stopProbeSequence()` aufgerufen (Feed Hold `!`) und der Zustand geht mit einer Meldung "Achse geändert" in `FAILED` über. Dies verhindert das Sonden auf der falschen Achse.

---

## a14-Änderungen (wie bei der FluidNC-Sonden-Ansicht)

Details siehe [fluidnc_module_probe.md](fluidnc_module_probe.md); Zusammenfassung:

- **In NVS gespeicherte Parameter** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, nur von dieser Ansicht aus bearbeitet). Lineare Achsen speichern einen Abschnitt pro Maßeinheit (`mm;…;in;…`), Drehachsen eine einfache Liste. `probe_axis_values_map` ist nun ein Cache der Werte der Einheit, für die sie geladen wurden, und wird neu geladen, wenn die Sonden-Einheit wechselt; Änderungen werden in den Abschnitt der aktiven Einheit geschrieben. Standardwerte: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Sonden-Einheit:** G20/G21 oder die Melde-Einheit (`$13`), wenn `esp3d_jog_position_unit` aktiviert ist; Drehachsen niemals in Zoll. Jede Zeile ist G91 mit einem Einheitswort, wenn die Sonden-Einheit nicht der Maßeinheit entspricht; nach einer erfolgreichen Sonde werden die aus `[GC:]` gelesene Maßeinheit und der Abstandsmodus wiederhergestellt. Werte haben bis zu 4 Nachkommastellen; die Vorschubrate hat 1 Nachkommastelle in in/min.
- **Rückfahrt mit der Vorschubrate des Benutzers** (`F[feed_rate]`) anstelle eines festen `F200`, was in G20 200 in/min bedeutete.
- **Der Timeout erfasst die gesamte Sequenz** (Suchfahrt + Rückfahrt + Vorschub mit halber Geschwindigkeit), × 1,5 + 5 s, begrenzt auf 10–300 s (zuvor 120 s).
- **Start abgelehnt**, wenn sich die Maschine in einem stabilen Zustand befindet, der von selbst nie Idle erreicht (Hold nach einem STOP, Alarm, Door, grblHAL Tool, Fehler); eine bereits Idle Maschine startet sofort (Wert direkt gelesen, ESP3DValues meldet nur Änderungen).
- **STOP** sendet einen Feed Hold und `requestResetBeforeResume()`: das nächste `~` wird zu einem Host-Purge + Soft-Reset, sodass die abgebrochene Bewegung nie wieder aufgenommen wird ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Badges der Positionstasten: Einheit der gemeldeten Positionen und aktive WCS (wird bei jedem Öffnen mit `$G` aktualisiert, da grbl / grblHAL den Parser-Zustand nur bei der Verbindung melden).

---

## Verwandte Dokumentation

| Dokument | Beziehung |
|---|---|
| [grblhal_module](grblhal_module.md) | Übergeordnetes Modul — Ansichtssatz, Ansichten-Router |
| [grblhal_module_change_tool](grblhal_module_change_tool.md) | Hauptaufrufer der Sonden-Ansicht für den Werkzeugwechsel-Ablauf |
| [grblhal_module_files](grblhal_module_files.md) | Verwandte Ansicht im grblHAL-Ansichten-Set |
| [grblhal_module_connection_status](grblhal_module_connection_status.md) | `ConnectionStatusComponent` wird als Overlay verwendet |
| [grbl_module_probe](grbl_module_probe.md) | Entsprechende Sonden-Ansicht für die grbl-Firmware |
| [fluidnc_module_probe](fluidnc_module_probe.md) | Entsprechende Sonden-Ansicht für die FluidNC-Firmware |
| [cnc_shared](cnc_shared.md) | Gemeinsames `FirmwareStatusComponent`, Jog-Ansicht, Status-Ansicht |
| [cnc_grblhal](cnc_grblhal.md) | `esp3dGcodeHandler` — verteilt alle Sonden-GCode-Befehle |
| [gcode_host](gcode_host.md) | Streaming, Flusssteuerung, `ESP3DCommandType`-Prioritätsstufen |
| [ui_components](ui_components.md) | `PanelComponent`, `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen` wird für die numerische Bearbeitung der Sondenparameter verwendet |
| [ui_core](ui_core.md) | `GenericScreen`, `UIManager`, `ThemeStyles` |
| [values](values.md) | `ESP3DValues` beobachtbarer Store — alle registrierten Indizes |


## Design-Dokumente (Repository)

- [probe_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/probe_screen.md)
