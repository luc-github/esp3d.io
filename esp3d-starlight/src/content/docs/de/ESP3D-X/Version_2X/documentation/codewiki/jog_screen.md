---
title: "Jog-Ansicht"
---

# Jog-Ansicht

## Einführung

Die Jog-Ansicht (`main/display/cnc/screens/jog_screen.cpp`, Namespace `jogScreen`) ist die primäre Schnittstelle zur manuellen Bewegungsteuerung der CNC. Sie bietet eine Echtzeit-Anzeige der Achspositionen, Jogging in Schritten und kontinuierlich, Homing sowie das Setzen des Nullpunkts der Werkstückkoordinaten — all das gesteuert über einen Drehgeber, einen Hardware-Schalter mit vier Positionen (oder Touch) und drei virtuelle Tasten.

Die Ansicht wird für alle unterstützten CNC-Firmware-Ziele verwendet (FluidNC, grbl, grblHAL). Sie befindet sich in der Modulgruppe `cnc_shared` und ist von der Hauptansicht aus erreichbar. Über Back kehrt sie zu `ESP3DScreenType::main` zurück.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph "UI-Framework"
        UIManager["UIManager<br/>(Lebenszyklus des Bildschirms, Designs, Sperre)"]
        GenericScreen["GenericScreen<br/>(LVGL-Bildschirm + Container)"]
        PanelComponent["PanelComponent<br/>(Encoder-gesteuerte Elementliste)"]
        VirtualButtons["VirtualButtonsComponent<br/>(3 untere Schaltflächen)"]
        FirmwareStatus["FirmwareStatusComponent<br/>(Statusleiste oben rechts)"]
        ConnectionStatus["ConnectionStatusComponent<br/>(Transportsymbol oben links)"]
    end

    subgraph "jogScreen-Namensraum"
        CREATE["create()"]
        AXIS_DISPLAY["updateAxisDisplay()"]
        POS_DISPLAY["updatePositionDisplay()"]
        JOG_EXEC["executeJog()"]
        CONT_JOG["startContinuousJog()\nstopContinuousJog()"]
        MODE_MGR["updateJogUIMode()"]
        AXIS_VALUES["AxisValues-Map<br/>(Schrittweite / Vorschub pro Achse)"]
    end

    subgraph "Kerndienste"
        ESP3DValues["ESP3DValues<br/>(beobachtbares System)"]
        ESP3DSettings["ESP3DSettings<br/>(NVS-Einstellungen)"]
        GCodeHost["ESP3DGCodeHostService<br/>(Gcode-Pipeline)"]
        GCodeHandler["esp3dGcodeHandler<br/>(Gcode senden)"]
        Translation["ESP3DTranslationService"]
    end

    subgraph "Eingabe-Hardware"
        Switch["4-Positionsschalter<br/>(Achsenauswahl / Verriegelung)"]
        Encoder["Drehgeber"]
        Touch["Touch / virtuelle Tasten"]
    end

    CREATE --> GenericScreen
    CREATE --> PanelComponent
    CREATE --> FirmwareStatus
    CREATE --> ConnectionStatus
    CREATE --> VirtualButtons

    AXIS_DISPLAY --> UIManager
    AXIS_DISPLAY --> POS_DISPLAY
    MODE_MGR --> VirtualButtons
    MODE_MGR --> PanelComponent

    JOG_EXEC --> GCodeHandler
    CONT_JOG --> GCodeHandler
    CONT_JOG --> GCodeHost

    Switch -->|switch_event_cb| AXIS_DISPLAY
    Encoder -->|encoder_event_handler| PanelComponent
    Touch -->|onButton*Press/Release| MODE_MGR

    ESP3DValues -->|on_positions_update| POS_DISPLAY
    ESP3DValues -->|on_axis_count_update| AXIS_DISPLAY
    ESP3DValues -->|on_connection_status_update| UIManager
    ESP3DValues -->|on_planner_buffer_update| AXIS_DISPLAY
    ESP3DValues -->|on_pins_state_update| AXIS_DISPLAY

    ESP3DSettings --> AXIS_VALUES
    Translation --> AXIS_VALUES
```

---

## Layout der Ansicht

```
┌──────────────────────────────────────────────┐
│ [ConnStatus]               [FirmwareStatus]  │
│                                              │
│              ┌──────┐                        │
│              │  X   │   ← Axis chip/button   │
│              └──────┘                        │
│   ┌──────────────────────────────────────┐   │
│   │           123.456                    │   │  ← WPos (big label)
│   │         MPos:125.000                 │   │  ← MPos (small label)
│   └──────────────────────────────────────┘   │
│   ┌─────────────┐  ┌─────────────────────┐   │
│   │  1.000mm    │  │  3000mm/min         │   │  ← Step / Feedrate buttons
│   └─────────────┘  └─────────────────────┘   │
│   ████████████████████████████░░░░░░░░░░░░░  │  ← Planner buffer bar
│                                              │
│   [X][Y][Z]           [A][B][C]              │  ← Limit/probe pin indicators
│                                              │
│  [home] [homeAll]          [zero]            │  ← Home / Zero buttons
│──────────────────────────────────────────────│
│  [OK/Jog-] [mode]          [Back/Jog+]      │  ← Virtual buttons
└──────────────────────────────────────────────┘
```

### UI-Elemente

| Element | LVGL-Objekt | Beschreibung |
|---|---|---|
| Achsen-Chip | `btnAxe` + `axe_label` | Zeigt den aktuellen Achsbuchstaben (X/Y/Z/A/B/C) oder das Schlosssymbol an; Antippen wechselt die Achse (nur bei Touch) oder die erweiterten Achsen (Hardwareschalter + >4 Achsen) |
| Positionstaste | `position_btn` | Enthält die große WPos-Beschriftung und die kleine MPos-Beschriftung; ist gleichzeitig das Panel-Element `jog`. a14: Badge für die Einheit (`mm` / `in` der gemeldeten Positionen, Grad für eine Drehachse) oben rechts und Badge für das aktive WCS (`G54`…, `---` solange unbekannt) unten rechts; die Taste ist für die Badges verbreitert und rutscht, während die Bearbeitungstaste für Custom angezeigt wird |
| Schritttaste | `step_btn` | Wechselt durch die voreingestellten Schrittweiten + Custom-Slot; ist das Panel-Element `step` |
| Vorschubtaste | `feedrate_btn` | Wechselt durch die voreingestellten Vorschübe + Custom-Slot; ist das Panel-Element `feedrate` |
| Planner-Balken | `planner_progress_bar` | Farbcodierter Balken, der den freien Planner-Puffer anzeigt (grün/gelb/rot) |
| Pin-Anzeigen | `pins_labels[0..5]` | Quadratische Chips für X/Y/Z (lineare Reihe) und A/B/C (Drehachsen-Reihe); ausgeblendet, solange dieser Pin nicht aktiv ist |
| Home-Taste | `home_btn` | Fährt die aktuelle Einzelachse an (`$H{axis}`); ausgeblendet, wenn das Anfahren der Einzelachse deaktiviert ist |
| Home All-Taste | `home_all_btn` | Fährt alle Achsen an (`$H`); ausgeblendet, wenn keine Achse einen Homing-Zyklus hat |
| Nulltaste | `zero_btn` | Setzt WPos für die aktuelle Achse auf null mit `G10 L20 P0 {axis}0` (a14, früher `G92`): Die Null wird im aktiven WCS gesetzt und vom Controller gespeichert; `G92` ist ein temporärer Versatz, der jedem WCS hinzugefügt wird und bei grbl beim Ausschalten verloren geht. Wie auf der Sonden-Ansicht, FluidDial und ESP3D-WebUI |
| WCS-Taste (a14) | — | Jeder Druck aktiviert das nächste Werkstück-Bezugssystem (G54 → G59 → G54), wird wie Home / Zero sofort gesendet. Der Text zeigt das WCS, das der nächste Druck sendet; deaktiviert, außer im Leerlauf, verbunden, entriegelt und ohne laufenden Job (`gcStateScreen::canChangeModalState()`); ein gesendetes, aber noch nicht von `[GC:]` gemeldetes WCS erlaubt einem schnellen zweiten Druck, von dort weiterzufahren |
| Stop-Jog-Taste (a14) | — | Ersetzt Home / Home All / WCS / Zero, solange der Maschinenzustand Jog oder Home ist (wird auch dann angezeigt, wenn gesperrt ist). Bei Jog: die in der Warteschlange liegenden Jog-Zeilen verwerfen, dann ein einzelner Realtime-Befehl `0x85`. Bei Home: Soft-Reset (das Homing ignoriert Jog-Abbruch und Feed-Hold), dieselbe Sequenz wie STOP auf der Status-Ansicht; das Symbol ist dann ein Stoppsymbol |
| Bearbeitungssymbol | `edit_btn` | Kleines Bearbeitungssymbol; erscheint über Step oder Feedrate, wenn im Bearbeitungsmodus auf dem Custom-Slot; Antippen oder Drücken von OK öffnet die numerische Eingabe |
| Virtuelle Tasten | `VirtualButtonsComponent` | 3 Tasten, deren Bedeutung sich mit `JogUIMode` ändert |

---

## Jog-UI-Modi

Die mittlere virtuelle Taste (Button 1) schaltet bei jedem Loslassen durch drei Modi. Der Modus legt fest, was die linke (Button 0) und die rechte (Button 2) virtuelle Taste tun.

```mermaid
stateDiagram-v2
    [*] --> NAVIGATION : create()

    NAVIGATION --> JOG_SEQUENTIAL : Taste 1 losgelassen\noder OK im Jog-Eintrag gedrückt
    JOG_SEQUENTIAL --> JOG_CONTINUOUS : Taste 1 losgelassen
    JOG_CONTINUOUS --> NAVIGATION : Taste 1 losgelassen

    NAVIGATION --> NAVIGATION : Zurück-Taste losgelassen → Rückkehr zum Hauptbildschirm

    JOG_SEQUENTIAL --> JOG_SEQUENTIAL : Btn0 Druck = Jog-\nBtn2 Druck = Jog+

    JOG_CONTINUOUS --> JOG_CONTINUOUS : Btn0 halten = kontinuierliches Jog-\nBtn2 halten = kontinuierliches Jog+\nBtn0/2 loslassen = Jog stoppen
```

### Modus-Zuordnung

| Modus | Button 0 | Button 1 (Mitte) | Button 2 |
|---|---|---|---|
| **NAVIGATION** | OK — Umschalten des Encoder-Bearbeitungsmodus; oder Jog-Modus starten, wenn der Jog-Eintrag fokussiert ist | Moduswechsel | Zurück |
| **JOG_SEQUENTIAL** | Jog − (Einzelschritt beim Drücken) | Moduswechsel | Jog + (Einzelschritt beim Drücken) |
| **JOG_CONTINUOUS** | Jog − (große Distanz beim Gedrückthalten; stoppt beim Loslassen) | Moduswechsel | Jog + (große Distanz beim Gedrückthalten; stoppt beim Loslassen) |

> **LVGL-Einschränkung**: Die Callbacks zum Drücken und Loslassen der Buttons laufen auf Core 1 innerhalb der LVGL-Aufgabe. `startContinuousJog()` und `stopContinuousJog()` senden GCode über `esp3dGcodeHandler` und dürfen den LVGL-Thread niemals blockieren. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für das Thread-Modell.

---

## Achsenverwaltung

### Achsenzahl und Auswahl

Der Bildschirm unterstützt 3 bis 6 Achsen. Ein Hardware-Schalter mit 4 Positionen (Positionen 0–3) wählt die aktive Achse. Position 3 ist besonders:

- **`axis_count <= 3`**: Position 3 = **Sperrzustand** — schaltet die Benutzersperre um; der Achsen-Chip zeigt ein Schloss-Symbol an.
- **`axis_count = 4`**: Position 3 = die 4. echte Achse (A, oder U, wenn grblHAL sie über `$376` umbenennt).
- **`axis_count >= 5`**: Position 3 = erweiterter Achsen-Slot, der per Tippen auf den Achsen-Chip zwischen A/B/C wechselt.

```mermaid
graph LR
    SW0["Schalterposition 0"] --> X["Achse X (idx 0)"]
    SW1["Schalterposition 1"] --> Y["Achse Y (idx 1)"]
    SW2["Schalterposition 2"] --> Z["Achse Z (idx 2)"]
    SW3["Schalterposition 3"] -->|"axis_count ≤ 3"| LOCK["Benutzersperre umschalten"]
    SW3 -->|"axis_count = 4"| A4["Achse A (idx 3)"]
    SW3 -->|"axis_count ≥ 5"| EXT["Ext. Slot - durchläuft Zyklen A→B→C per Chip-Tap"]
```

> **Nur-Touch-Boards** (`!ESP3D_HARDWARE_SWITCH_FEATURE`): Ein Tippen auf den Achsen-Chip durchläuft alle echten Achsen in ordinaler Reihenfolge (X→Y→Z→A→B→C→X). Die Sperrposition ist vom Touch-Durchlauf ausgeschlossen.

### Benennung der Achsen

`axisLetter(real_idx)` liest `ESP3DValuesIndex::axis_names` aus dem Wertesystem. Diese Zeichenkette wird von grblHAL gefüllt, wenn `$376` Achsen umbenennt (z. B. `"XYZUVW"`). FluidNC und Standard-grbl greifen auf `"XYZABC"` zurück. Sowohl der angezeigte Achsen-Chip als auch der Buchstabe des Jog-GCode-Befehls verwenden dieselbe Quelle, sodass der Buchstabe immer firmware-genau ist.

---

## Verwaltung von Schritten und Vorschub

### AxisValues-Struktur

Jede echte Achse (Indizes 0–5) hat einen `AxisValues`-Eintrag in `axis_values_map`:

```cpp
struct AxisValues {
    std::vector<std::string> step_values;      // preset list from settings (e.g. "0.01;0.1;1;10")
    std::vector<std::string> feedrate_values;  // preset list from settings
    size_t current_step_index;                 // 0..step_values.size() (last = Custom slot)
    size_t current_feedrate_index;
    std::string step_unit;                     // "mm" / "in" / "deg"
    std::string feedrate_unit;                 // "mm/min" / "in/min" / "deg/min"
    std::string custom_step_value;             // session-only typed override; never persisted
    std::string custom_feedrate_value;
};
```

### Quelle der Einstellungen

| Achse | Schritt-Presets (String) | Vorschub-Presets (String) | Gespeicherter Schritt-Index (Byte) | Gespeicherter Vorschub-Index (Byte) |
|---|---|---|---|---|
| X | `esp3d_x_jog_steps` | `esp3d_x_jog_feedrates` | `esp3d_x_jog_step_idx` | `esp3d_x_jog_feedrate_idx` |
| Y | `esp3d_y_jog_steps` | `esp3d_y_jog_feedrates` | `esp3d_y_jog_step_idx` | `esp3d_y_jog_feedrate_idx` |
| Z | `esp3d_z_jog_steps` | `esp3d_z_jog_feedrates` | `esp3d_z_jog_step_idx` | `esp3d_z_jog_feedrate_idx` |
| A | `esp3d_a_jog_steps` | `esp3d_a_jog_feedrates` | `esp3d_a_jog_step_idx` | `esp3d_a_jog_feedrate_idx` |
| B | `esp3d_b_jog_steps` | `esp3d_b_jog_feedrates` | `esp3d_b_jog_step_idx` | `esp3d_b_jog_feedrate_idx` |
| C | `esp3d_c_jog_steps` | `esp3d_c_jog_feedrates` | `esp3d_c_jog_step_idx` | `esp3d_c_jog_feedrate_idx` |

Die Preset-Strings sind mit Semikola getrennt. Seit a14 enthalten die Listen der linearen Achsen einen Abschnitt pro Arbeitseinheit (`"mm;0.01;0.1;1;10;50;100;in;0.001;0.01;0.1;1;2;4"`), und die Ansicht verwendet den Abschnitt der aktiven Jog-Einheit unverändert, ohne Umrechnung (siehe [jog_unit_lists.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/jog_unit_lists.md)); Drehachsen verwenden eine einfache Liste in Grad. Die Listen werden neu geladen, wenn die Jog-Einheit wechselt (die Indizes werden aus ihren gespeicherten Einstellungen wiederhergestellt und anschließend begrenzt). Der ausgewählte Index-Byte wird bei jedem Encoder-Schritt in NVS gespeichert. Die Indizes werden beim Laden überprüft und auf 0 zurückgesetzt, wenn sie außerhalb des Bereichs liegen; dadurch werden Änderungen an den Preset-Listen bei Firmware-Upgrades sauber behandelt. `axis_values_map` wird bei Ansichtswechseln nicht geleert, außer wenn `axis_count` sich ändert, sodass die vom Benutzer gewählten Indizes erhalten bleiben, wenn man zur Jog-Ansicht zurücknavigiert.

### Benutzerdefinierter Slot

Der Cycler enthält einen zusätzlichen Slot über die Voreinstellungen hinaus (Index == `step_values.size()`). Bei Auswahl:

- Der Edit-Indikator (`EDIT`) erscheint über der aktiven Step- oder Feedrate-Schaltfläche.
- Durch Drücken von OK oder Antippen des Indikators wird [input_screen.md](physical_input.md) zur Eingabe von Gleitkommawerten geöffnet.
- Der eingegebene Wert wird in `custom_step_value` / `custom_feedrate_value` gespeichert — **nur für die Sitzung, wird niemals in NVS geschrieben**.
- Wenn noch kein Wert eingegeben wurde, wird die erste Voreinstellung als tatsächlicher Jog-Wert verwendet, damit die Maschine niemals einen leeren Befehlsstring erhält.

**Jog-Einheit (a14):** Bei linearen Achsen die Arbeitseinheit G20/G21 (`current_unit`) oder die Meldeeinheit (`$13` / `report_inches`, `report_unit`), wenn `esp3d_jog_position_unit` aktiviert ist (wird bei jedem Erstellen der Ansicht gelesen; die Ansicht mit den Einstellungen erstellt die Jog-Ansicht bei der Rückkehr neu). Drehaachsen verwenden immer Grad / Grad pro Minute. Eine Änderung der Arbeitseinheit (oder der Meldeeinheit im Modus Positionseinheit) lädt die Listen und Beschriftungen neu, sodass die angezeigte Einheit immer dem entspricht, was die Firmware anwendet (sonst einen Fehler um den Faktor 25,4).

---

## Erzeugung des Jog-Befehls

### Jog im Einzelschritt (`executeJog`)

Erstellt und sendet:
```
$J=G91[unit]{axis}{sign}{step}F{feedrate}
```

`[unit]` (`jogUnitWord()`, nicht-modal innerhalb eines `$J`): Drehsachse → immer `G21` (Grade werden nie skaliert, während ein modales G20 sie auf einer Firmware skalieren könnte, die jede Achse als linear behandelt); Linearachse → keine Angabe im klassischen Modus (das modale G20/G21 gilt), das Einheitswort der Meldung im Positions-Einheiten-Modus.

Vor dem Senden wird der Planner-Puffer (`ESP3DValuesIndex::buffer_blocks`) mit `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD = 5` verglichen. Liegen die verfügbaren Blöcke bei oder unter diesem Schwellenwert, wird der Befehl stillschweigend verworfen, um ein Überlaufen des Bewegungsplanners der Firmware zu vermeiden.

### Kontinuierlicher Jog (`startContinuousJog` / `stopContinuousJog`)

Sendet ein einzelnes `$J=G91` mit einer sehr großen Distanz, damit die Maschine so lange joggt, bis es explizit abgebrochen wird:

```mermaid
sequenceDiagram
    participant User as Benutzer (Taste gedrückt halten)
    participant CB as onButton0/2Press
    participant Start as startContinuousJog()
    participant GCH as esp3dGcodeHandler
    participant FW as CNC-Firmware
    participant Stop as stopContinuousJog()

    User->>CB: Taste gedrückt
    CB->>Start: startContinuousJog(direction)
    Start->>GCH: GRBL_RT_JOG_CANCEL (Echtzeit, hohe Priorität)
    Start->>Start: purgeByRequestId(ESP3D_JOG_REQUEST_ID)
    Start->>Start: esp3d_hal::wait(20 ms)
    Start->>GCH: $J=G91{axis}[sign]10000F{feedrate}
    GCH->>FW: kontinuierliche Bewegung

    User->>CB: Taste losgelassen
    CB->>Stop: stopContinuousJog()
    alt Dauer >= 1000 ms
        Stop->>GCH: GRBL_RT_JOG_CANCEL (Echtzeit, hohe Priorität)
        Stop->>Stop: purgeByRequestId()
    else Dauer < 1000 ms
        Stop->>Stop: purgeByRequestId()
        Stop->>GCH: GRBL_RT_JOG_CANCEL (Echtzeit, normal)
    end
    GCH->>FW: Bewegung anhalten
```

Die Verzögerung von 20 ms vor dem Senden des Befehls für große Distanzen gibt der Firmware Zeit, den Abbruch vor dem Start zu verarbeiten und ihren internen Puffer zu leeren.

---

## Positionsanzeige

```mermaid
sequenceDiagram
    participant FW as CNC-Firmware
    participant Val as ESP3DValues
    participant CB as on_positions_update
    participant Gate as Drosselung 250 ms pro Gruppe
    participant Label as LVGL-Beschriftungen
    participant Timer as position_flush_timer 300 ms

    FW->>Val: Statusmeldung für WPos und MPos
    Val->>CB: Callback für WPos-Gruppe oder MPos-Gruppe
    CB->>Gate: verstrichene Zeit für diese Gruppe prüfen
    alt innerhalb des 250-ms-Fensters
        Gate-->>CB: verwerfen und Pending-Flag setzen
        Timer->>Label: updatePositionDisplay synchronisiert gespeicherten Wert
    else außerhalb des Fensters
        Gate-->>CB: weitergeben und ausstehendes Flag löschen
        CB->>Label: lv_label_set_text
    end
```

**WPos** (Arbeitsposition) steuert die große Beschriftung. **MPos** (Maschinenposition) steuert die kleine Beschriftung `MPos:...`. Beide haben **unabhängige** Zeitstempel von 250 ms und Pending-Flags, da `handle()` alle Positions-Callbacks aus einem einzigen Statusbericht im selben LVGL-Tick verarbeitet — ein gemeinsamer Zeitstempel würde die zweite Gruppe drosseln, sobald die erste durchläuft.

Der 300-ms-Flush-Timer läuft kontinuierlich und ruft `updatePositionDisplay()` nur auf, wenn eines der Pending-Flags gesetzt ist. Dadurch wird sichergestellt, dass die Anzeige gegen den korrekten Wert konvergiert, auch wenn die Bewegung gestoppt ist und keine weiteren Statusberichte eintreffen.

---

## Planner-Puffer-Leiste

Die Leiste bildet die verfügbaren Pufferblöcke auf 0–100 % ab. Die Farbschwellen werden aus `planner_buffer_max_size` berechnet (beim Erstellen aus `ESP3DValuesIndex::planner_blocks` gelesen):

| Verfügbare Blöcke | Farbton der Leiste | Design-Token |
|---|---|---|
| 0 – 5 | Rot | `ESP3D_ACCENT_ALERT_COLOR` |
| 6 – `(5 + max/2)` | Gelb | `ESP3D_ACCENT_ACTION_COLOR` |
| Oberhalb der gelben Schwelle | Grün | `ESP3D_ACCENT_SELECT_COLOR` |

Die rote Schwelle ist fest auf 5 gesetzt, um zu `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` zu passen. Die Grenze zwischen Gelb und Grün teilt den verbleibenden Bereich gleichmäßig, sodass die Leiste unabhängig von der Planner-Größe der Firmware visuell proportional ist.

---

## Sperrsystem

Die Ansicht ist an zwei unabhängige Sperrdimensionen beteiligt, die von `UIManager` verwaltet werden:

| Sperrtyp | Auslöser | UIManager-Aufruf | Visuelle Wirkung |
|---|---|---|---|
| **Benutzersperre** | Wechsel zu Position 3, wenn `axis_count <= 3` | `userSetLockState(true/false)` | Schlosssymbol auf dem Achsen-Chip; Sperr-Piepton |
| **Systemsperre** | `server_status != "C"` oder `canSendData() == false` | `systemSetLockState(true/false)` | Alle Jog-/Home-/Zero-Funktionen deaktiviert; Beschriftungen abgedunkelt |

Beide werden in `ui_manager.getLockState()` kombiniert. Wenn gesperrt:
- Alle interaktiven Buttons werden visuell deaktiviert (`LV_STATE_DISABLED`).
- Positionsbeschriftungen werden mit dem Opazitäts-Token `text_disabled` abgedunkelt.
- Der Pfad für Jog-Befehle bricht ab, bevor etwas gesendet wird.
- `updateAxisDisplay()` wendet die Änderungserkennung an, bevor LVGL-Aufrufe ausgeführt werden, um bei jedem Statusbericht redundante Arbeit zu vermeiden.

`on_connection_status_update` plant ein um 1 Sekunde verzögertes `updateAxisDisplay()` über `axis_refresh_timer`, um schnelle aufeinanderfolgende Statusänderungen zu bündeln und eine Sättigung des LVGL-Threads während des Wiederverbindens zu vermeiden.

---

## Homing-Buttons

Die Sichtbarkeit wird bei jedem Aufruf von `updateAxisDisplay()` mithilfe von drei Helfern bewertet, die aus `ESP3DValues` lesen:

| Helfer | Gelesener Values-Index | Gibt true zurück, wenn |
|---|---|---|
| `canHomeAxis(idx)` | `homing_cycle_{x\|y\|z\|a\|b\|c}` | Der Wert ist `"1"` |
| `canHomeSingleAxis(idx)` | `homing_single_{x\|y\|z\|a\|b\|c}` | Der Wert ist `"1"` |
| `anyAxisCanHome()` | Iteriert alle aktiven Achsen über `canHomeAxis` | Mindestens eine Achse gibt true zurück |

Das Button-Layout passt sich dynamisch der sichtbaren Kombination an:

Seit a14 enthält die untere Reihe 1 bis 4 Buttons, von links nach rechts Home, Home All, WCS, Zero (Zero behält seinen rechten Platz): 1 = mittig, 2 = links / rechts, 3 = links / mittig / rechts, 4 = die freie Breite aufgeteilt in 5 gleiche Abstände (einschließlich der Ränder: die Platzabstände lassen auf einer 240 px breiten Fläche keinen Raum für 4 Buttons). Die Button-Größe wird pro Auflösung festgelegt, wenn die Standardgröße nicht zu 4 Buttons passt (`res_320_240`: 45 px). `updateBottomButtons()` hat eine eigene Änderungserkennung, daher wird es bei jedem Update aufgerufen, das sie ändern kann: die Homing-Fähigkeiten (`$/axes/*/homing/*` treffen Sekunden nach der Verbindung ein, möglicherweise nachdem die Ansicht erstellt wurde) und der Maschinenzustand. Während des Joggens oder Homings wird nur Stop Jog angezeigt (mittig).

---

## Handrad-Jog (a14)

Ein Hardware-Encoder wird gedreht, während das Jog-Element aktiv ist ([handwheel_jog.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/handwheel_jog.md)):

- Die LVGL-Encoder-Events sind nur das **Zugangstor** (`handwheelOnGateEvent`): Ansicht wach, Jog-Element aktiv, Modus erlaubt es. Die tatsächlich bewegten Rasterpulse werden aus dem Encoder-Treiber gelesen (absolute Position alle 10 ms abgetastet, nichts geht verloren, siehe [physical_input.md](physical_input.md)).
- **Empfindlichkeit 0** (klassisch, `esp3d_jog_wheel_sensitivity`, beim Betreten der Ansicht gelesen): ein `$J` pro Batch, Distanz = Rasterpulse × Schritt, mit der gewählten Vorschubrate. Jeder Rasterpuls wird beibehalten, auch wenn die Maschine nicht mithalten kann, und das Anhalten des Rades bricht nichts ab: 1 Rasterpuls = 1 voller Schritt.
- **Empfindlichkeit 1–100:** Die Vorschubrate folgt dem Rad (Radgeschwindigkeit × Schritt, begrenzt auf die gewählte Vorschubrate); oberhalb einer Geschwindigkeitsschwelle (logarithmisch interpoliert zwischen Empfindlichkeit 1 und 100, mit Hysterese und Bestätigung; kalibriert 2026-10-19: langsam 10–20, normal 20–80, schnell 290–700 Rasterpulse/s) entspricht ein Rasterpuls dem nächsten Schritt der Achsliste; die Distanz wird auf das begrenzt, was die Maschine folgen kann (geschätzter Rückstau), und darüber liegende Rasterpulse werden verworfen. Es bleibt nichts in der Warteschlange, daher stoppt das Anhalten des Rades die Achse ohne Jog-Abbruch.
- **Richtungswechsel** (beliebige Empfindlichkeit): Jog-Abbruch `0x85` + Leeren der in der Warteschlange stehenden Jog-Zeilen, danach wird der entgegengesetzte Batch in einem späteren Tick gesendet (der Controller braucht etwa 20 ms, um den Abbruch zu verarbeiten, `deferredJogSendCb`). Ein Richtungswechsel wird als Notfallreflex behandelt (Feldbericht 2026-10-14).
- Rasterpulse, die jetzt nicht gesendet werden können (Planner-Puffer voll, Abbruch gerade gesendet), werden gespeichert und im nächsten Tick erneut versucht, solange das Tor scharf ist.

## Weitere Änderungen in a14

- **Planner-Leiste:** Der Nenner (`planner_blocks`) wird bei jedem Update neu synchronisiert, da er erst nach dem Erstellen der Ansicht eintreffen kann; ein unbekannter Maximalwert zeigt die neutrale Select-Farbe statt Rot.
- Updates, die direkt nach `unsubscribe()` eintreffen, werden ignoriert (derselbe Schutz wie bei `on_axis_count_update`).
- Der initiale Fokus wird mit `setFocusedItem(id, true)` wiederhergestellt (kein Piepton beim Erstellen).
- Das WCS-Badge wird bei jedem Öffnen aktualisiert (grbl / grblHAL melden den Parser-Status nur bei der Verbindung; `$G` wird erneut gesendet, sobald verbunden).

---

## Integration der Panel-Komponente

Die `PanelComponent` verwaltet drei per Encoder navigierbare Elemente. Siehe [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) für den vollständigen `PanelComponent`-Vertrag.

| Element | LVGL-Objekt | Interaktion im Panel-Modus | Encoder-Aktion |
|---|---|---|---|
| `step_item_id` | `step_btn` | NAVIGATION → EDITING (OK) | Schritt-Preset durchschalten (±1 Platz, springt auf Custom) |
| `feedrate_item_id` | `feedrate_btn` | NAVIGATION → EDITING (OK) | Vorschub-Preset durchschalten (±1 Platz, springt auf Custom) |
| `jog_item_id` | `position_btn` | Immer EDITING, wenn fokussiert | Einzelnen Jog in Encoder-Richtung ausführen |

Der vereinheitlichte Callback `onPanelEvent()` verarbeitet alle Panel-Events und wendet das automatische Moduswechseln an:

- Fokussieren von `jog_item_id` im Modus **NAVIGATION** → automatischer Wechsel zu **JOG_SEQUENTIAL**.
- Fokussieren von `step_item_id` oder `feedrate_item_id` im Modus **JOG_SEQUENTIAL** → automatischer Wechsel zurück zu **NAVIGATION**.
- `suppress_focus_event_` verhindert Re-Entrancy bei programmgesteuerten Übergängen.

> **Nur-Touch-Boards** (`!ESP3D_HARDWARE_ENCODER_FEATURE`): Der Encoder wird emuliert, wenn ein Panel-Element aktiv ist. `setEncoderEmulation(true)` legt Button 1 auf CW-Schritt und Button 2 auf CCW-Schritt um und vertauscht die Icons entsprechend. Siehe [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) für die vollständige Emulationsarchitektur.

---

## Event-Registrierungen

```mermaid
graph LR
    subgraph "Registrierungen von ESP3DValues aktiv, solange der Bildschirm aktiv ist"
        V1["axis_count\non_axis_count_update"]
        V2["pin_states\non_pins_state_update"]
        V3["buffer_blocks\non_planner_buffer_update"]
        V4["server_status\non_connection_status_update"]
        V5["position_wx/wy/wz/wa/wb/wc\non_positions_update"]
        V6["position_mx/my/mz/ma/mb/mc\non_positions_update"]
    end

    V1 --> A1["initializeAxisValues()\nupdateAxisDisplay()"]
    V2 --> A2["updatePinsStates()"]
    V3 --> A3["planner_progress_bar Wert + Farbe"]
    V4 --> A4["UIManager Systemsperr\naxis_refresh_timer"]
    V5 --> A5["position_big_label (WPos)"]
    V6 --> A6["position_small_label (MPos)"]
```

Alle Registrierungen werden in `prepareForDestruction()` abgebaut. Jeder Callback schützt vor einer Zustellung nach der Registrierung (ein in der Warteschlange liegender Wertesnapshot kann noch eintreten, nachdem `unsubscribe()` zurückgegeben hat) mit einem `jog_screen_obj_instance->isValid()`-Check am Einstieg.

---

## Lebenszyklus des Bildschirms

```mermaid
sequenceDiagram
    participant Caller as main_screen / UIManager
    participant JogCreate as jogScreen erstellen
    participant Phase1 as LVGL-Timer Phase 1
    participant Phase2 as LVGL-Timer Phase 2
    participant Screen as GenericScreen

    Caller->>JogCreate: create()
    JogCreate->>JogCreate: ESP3D_TRANSITION_RESET
    JogCreate->>JogCreate: initializeAxisValues()
    JogCreate->>Screen: createScreenInstance() GenericScreen + PanelComponent
    JogCreate->>Screen: createAxisButton, createPositionButton, createPinsContainers
    JogCreate->>Screen: registerScreen UIManager + onScreenDestroy CB
    JogCreate->>Phase1: lv_timer_create aufgeschoben

    Phase1-->>Screen: FirmwareStatusComponent, ConnectionStatusComponent, Schritt-/Vorschub-Buttons, Planer-Leiste
    Phase1->>Phase2: lv_timer_create aufgeschoben

    Phase2-->>Screen: Home/Null/Edit-Schaltflächen, setupPanelItems, setupEventCallbacks, setupSubscriptions, updateAxisDisplay

    Note over Screen: Ansicht vollständig interaktiv

    Caller->>JogCreate: Zurück-Schaltfläche losgelassen
    JogCreate->>Screen: cleanup_timer_cb prepareForDestruction
    Screen->>Screen: Alle Registrierungen aufheben, Komponenten löschen, Callbacks entfernen
    Screen-->>Screen: LVGL LV_EVENT_DELETE löst onScreenDestroy aus
    Screen-->>Screen: jog_screen_obj_instance löschen, vom UIManager abmelden
```

Die Erstellung ist auf zwei verzögerte LVGL-Timerphasen aufgeteilt (zwischen ihnen `ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`), um das Zeitbudget einzuhalten und zu verhindern, dass andere LVGL-Tasks während des Initialisierungsschubs ausgehungert werden.

Fokus- und Bearbeitungsstatus (`last_focused_item_id`, `last_focused_was_editing`) überstehen Bildschirmwechsel. Bei der Rückkehr von der Eingabeansicht für benutzerdefinierte Werte wird das zuvor aktive Panel-Element und sein Bearbeitungsmodus genau so wiederhergestellt, wie es vor dem Wechsel war.

---

## Zusammenfassung des Datenflusses

```mermaid
flowchart TD
    FW["CNC Firmware\n(grbl / FluidNC / grblHAL)"]

    subgraph "ESP3DValues Observable"
        V1["server_status"]
        V2["axis_count"]
        V3["position_wx..wc / position_mx..mc"]
        V4["buffer_blocks"]
        V5["pin_states"]
        V6["homing_cycle_* / homing_single_*"]
    end

    FW -->|geparsste Statusmeldungen| V1 & V2 & V3 & V4 & V5 & V6

    subgraph "jog_screen-Callbacks"
        CB1["on_connection_status_update - Systemsperre"]
        CB2["on_axis_count_update - erneutes Initialisieren der Achswerte"]
        CB3["on_positions_update - WPos/MPos-Beschriftungen gedrosselt"]
        CB4["on_planner_buffer_update - Fortschrittsbalken"]
        CB5["on_pins_state_update - Pin-Anzeigen"]
    end

    V1 --> CB1
    V2 --> CB2
    V3 --> CB3
    V4 --> CB4
    V5 --> CB5
    V6 -->|On-Demand-Lesung durch canHomeAxis| HBTNupdate["Sichtbarkeit der Home-Schaltfläche"]

    subgraph "Benutzereingabe"
        SW["Hardware-Schalter - switch_event_cb"]
        ENC["Encoder - encoder_event_handler"]
        BTN["Virtuelle Schaltflächen - onButton0/1/2 Press/Release"]
        TOUCH["Touch-Achsen-Chip - onAxisButtonEvent"]
    end

    SW --> updateAxisDisplay["updateAxisDisplay()"]
    ENC --> PanelComponent["PanelComponent - onPanelEvent()"]
    BTN --> MODE["updateJogUIMode()"]
    TOUCH --> updateAxisDisplay

    PanelComponent -->|ON_CHANGE-Schritt| updateStepValue["updateStepValue(direction)"]
    PanelComponent -->|ON_CHANGE feedrate| updateFeedrateValue["updateFeedrateValue(direction)"]
    PanelComponent -->|ON_CHANGE jog| executeJog["executeJog()"]
    MODE -->|JOG_SEQUENTIAL Btn0/2 Drücken| executeJog
    MODE -->|JOG_CONTINUOUS Btn0/2 Drücken/Loslassen| ContJog["startContinuousJog()\nstopContinuousJog()"]

    executeJog --> GCH["esp3dGcodeHandler\n$J=G91{axis}{sign}{step}F{feedrate}"]
    ContJog --> GCH
    GCH --> FW
```

---

## Wichtige Konstanten und Schwellenwerte

| Konstante | Wert | Zweck |
|---|---|---|
| `ESP3D_PLANNER_BUFFER_SIZE_THRESHOLD` | 5 | Mindestanzahl freier Planner-Blöcke, bevor ein Jog-Befehl gesendet wird |
| `CONTINUOUS_JOG_DISTANCE_LINEAR_MM` | 10 000 mm | Für kontinuierliches lineares Jog (X/Y/Z) gesendete Distanz |
| `CONTINUOUS_JOG_DISTANCE_ROTARY_DEG` | 36 000 deg | Für kontinuierliches Dreh-Jog (A/B/C) gesendete Distanz |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Drosselintervall pro Gruppe für Aktualisierungen der WPos/MPos-Beschriftungen |
| Periodendauer von `position_flush_timer` | 300 ms | Timer, der die Beschriftungen nach einer gedrosselten Aktualisierung synchronisiert, wenn die Bewegung stoppt |
| Schwellenwert für die Stop-Strategie bei kontinuierlichem Jog | 1 000 ms | Dauer, oberhalb der der Echtzeit-Abbruch einem Leeren der Warteschlange vorgezogen wird |

---

## Verwandte Dokumentation

- [screens_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screens_architecture.md) — Gesamte Architektur der bildschirmbasierten Benutzeroberfläche, `GenericScreen`, `UIManager` und LVGL-Thread-Modell
- [screen_transitions_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/screen_transitions_flow.md) — Timersichere Übergangsmuster, die von `cleanup_timer_cb` und `transition_timer_cb` verwendet werden
- [Input_system.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/Input_system.md) — Hardware-Encoder, 4-Stellung-Schalter und Subsystem für virtuelle Tasten
- [input_emulation.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/input_emulation.md) — Encoder-Emulation für reine Touch-Boards (Button 1/2 auf CW/CCW-Schritte umgelegt)
- [gcode_host_architecture.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_architecture.md) — GCode-Pipeline, `purgeByRequestId` und Prioritätssystem, das von Jog- und Abbruchbefehlen verwendet wird
- [gcode_host_streaming_flow.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/architecture/gcode_host_streaming_flow.md) — Flusskontrolle des Planner-Puffers, auf die die Fortschrittsanzeige verweist
- [ui_style_guide.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ui_resources/ui_style_guide.md) — `ThemeStyles`, `applyButtonDefaultStyle` und Farbtoken-Konstanten, die auf diesem Bildschirm durchgängig verwendet werden


## Design-Dokumente (Repository)

- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/jog_screen.md)
- [jog_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/grblhal/jog_screen.md)
