---
title: "grbl_module_probe"
---

# grbl_module_probe

## Einführung

`grbl_module_probe` ist die grbl-Firmware-spezifische **Ansicht zum Tasten der Werkzeuglänge und des Werkstücknullpunkts**. Sie stellt eine CNC-Tastsonden-Benutzeroberfläche im Vollbildmodus bereit, die einen zweistufigen G38.2-Tastzyklus auf jeder verfügbaren Achse ausführt, dem Benutzer das Konfigurieren von vier Parametern pro Achse ermöglicht (Offset, maximaler Hub, Rückzugsweg, Vorschub), aktuelle Werkstück- und Maschinenpositionen anzeigt, die Zustände der aktiven Endschalter und der Tastsonden-Pins darstellt und das Ergebnis über `G10 L20 P0` zurück in das Werkstück-Koordinatensystem schreibt.

**Quelldateien:**
- `main/display/cnc/grbl/screens/probe_screen.cpp` — vollständige Implementierung (Namespace `probeScreen`)
- `main/display/cnc/grbl/screens/probe_screen.h` — öffentliche API (`create`, `setReturnScreen`, `clearResult`, `getResult`, `ProbeResult`)

Die Ansicht ist ein vollwertiges grbl-Modul: Sie registriert sich direkt bei den Observables von `ESP3DValues`, sendet G-Code über `esp3dGcodeHandler` und bindet sich in das gemeinsame `UIManager`-Sperrsystem zur Steuerung der Verbindung ein.

---

## Architekturübersicht

```mermaid
graph TD
    subgraph grbl_module["grbl_module (UI_Framework_&_Ansichten)"]
        PS[probeScreen namespace\ngrbl/screens/probe_screen.cpp]
        PH[probe_screen.h\nProbeResult · create · setReturnScreen]
    end

    subgraph ui_components["UI-Komponenten"]
        GS[GenericScreen]
        PC[PanelComponent\n4 Parameter-Elemente der Sonde]
        VBC[VirtualButtonsComponent\nOK · Wiedergabe/Stop · Zurück]
        FSC[FirmwareStatusComponent]
        CSC[ConnectionStatusComponent\ngrbl_module_connection_status]
        IS[inputScreen\nnumerischer Editor]
    end

    subgraph values["Kern - ESP3DValues"]
        FW[firmware_status]
        PRB[probe_status]
        ERR[last_error_status]
        AC[axis_count]
        PIN[pin_states]
        WP[position_wx…wc]
        MP[position_mx…mc]
        SS[server_status]
    end

    subgraph gcode["CNC-Firmware-Integration"]
        GH[esp3dGcodeHandler\nsendGcode]
    end

    subgraph router["grbl_module_screen_router"]
        SR[esp3d_screen_type.cpp\ncreateScreen]
    end

    subgraph caller["Ansicht aufrufen"]
        CTS[change_tool_screen\nor main_screen]
    end

    caller -->|"setReturnScreen()\ncreateScreen(probe)"| SR
    SR -->|"probeScreen::create()"| PS
    PS -->|"besitzt"| GS
    GS -->|"hostet"| VBC
    GS -->|"hostet"| PC
    PS -->|"verzögtes Erstellen"| FSC
    PS -->|"verzögtes Erstellen"| CSC
    PS -->|registriert| FW
    PS -->|registriert| PRB
    PS -->|registriert| ERR
    PS -->|registriert| AC
    PS -->|registriert| PIN
    PS -->|registriert| WP
    PS -->|registriert| MP
    PS -->|registriert| SS
    PS -->|"sendGcode(G38.2 / G1 / G10 / ? / !)"| GH
    PS -->|"show_numeric_input()"| IS
    IS -->|"probeParamInputCallback()"| PS
    caller -->|"getResult()"| PH
```

---

## Layout der Benutzeroberfläche

```
┌─────────────────────────────────────────┐
│  [FirmwareStatus]       [ConnStatus]    │  ← overlays, deferred
│                                         │
│              [Z]                        │  ← btnAxe (axis selector)
│          0000.000                       │  ← position_big_label (WPos)
│        MPos:0000.000                    │  ← position_small_label (MPos)
│                                         │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  O: 10.0     │  │  T: -50.0   │    │  ← Offset | MaxTravel
│  └──────────────┘  └──────────────┘    │
│  ┌──────────────┐  ┌──────────────┐    │
│  │  R: 3.0      │  │  F: 200     │    │  ← Retract | FeedRate
│  └──────────────┘  └──────────────┘    │
│                                         │
│  [status label ...........]  [●/✓/✗]  │  ← probe_status_label + icon/spinner
│                                         │
│  [X][Y][Z]          [A][B][C][P][O]   │  ← pin state indicators
│                                         │
│  [OK]          [▶/■]         [←]       │  ← VirtualButtons
└─────────────────────────────────────────┘
```

- **`btnAxe`** — Achsen-Chip oben in der Mitte. Antippbar bei reinen Touch-Builds (schaltet alle Achsen durch) oder nur auf dem Slot für erweiterte Achsen bei Builds mit Hardware-Schalter. Wird zu einem `lock_b`-Symbol, wenn sich der Schalter bei ≤3-Achsen-Maschinen in Position 3 befindet.
- **`position_big_label`** — aktuelle Arbeitsposition (WPos) für die gewählte Achse, große Schrift (22 px).
- **`position_small_label`** — aktuelle Maschinenposition (MPos), mit dem Präfix `MPos:`, mittlere Schrift (14 px).
- **Schaltflächen für Sondenparameter** — 2×2-Raster, jede über `PanelComponent` navigierbar und antippbar, um einen numerischen Editor zu öffnen.
- **Statusleiste** — links: scrollendes Textlabel; rechts: LVGL-Spinner (aktiv) oder Symbol (`ok_b` grün / `close_b` rot).
- **Pin-Zustandsanzeigen** — bis zu 8 kompakte Quadrate (X Y Z A B C P O), ausgeblendet, wenn der Pin inaktiv ist.
- **Virtuelle Tasten** — OK (Encoder-Modus umschalten), Play/Stop (Sondenmessung starten/abbrechen), Back (zurück).

---

## Datentypen

### `ProbeResult` (öffentlich, `probe_screen.h`)

```cpp
enum class ProbeResult : uint8_t {
    NONE      = 0,  // no probe performed / result cleared
    SUCCESS   = 1,  // completed successfully
    FAILED    = 2,  // error, alarm, or no contact
    CANCELLED = 3   // user cancelled
};
```

Wird für die Kommunikation zwischen den Ansichten verwendet. Die aufrufende Ansicht (z. B. `change_tool_screen`) liest dies, nachdem der Benutzer von der Sonden-Ansicht über `probeScreen::getResult()` zurückgekehrt ist.

### `ProbeState` (privat, interne Zustandsmaschine)

```cpp
enum class ProbeState {
    IDLE,         // ready to start
    PRE_CHECK,    // sent "?", waiting for Idle
    SEEK,         // G38.2 fast pass in progress
    RETRACT,      // retract move in progress
    FEED,         // G38.2 slow precise pass in progress
    APPLY_OFFSET, // G10 L20 P0 in progress
    SUCCESS,      // terminal — probe OK
    FAILED,       // terminal — error / no contact
    CANCELLED     // terminal — user stopped
};
```

### `ProbeAxisValues` (privat, Parameter pro Achse)

```cpp
struct ProbeAxisValues {
    float offset;      // Probe offset applied via G10 L20 P0 (mm)
    float max_travel;  // Max probe travel distance; negative = toward workpiece (mm)
    float retract;     // Retract distance after fast contact (mm, always positive)
    float feed_rate;   // Fast-pass feed rate (mm/min); slow pass = feed_rate / 2
};
```

Gespeichert in einem `std::map<uint32_t, ProbeAxisValues>`, indexiert nach dem Index der realen Achse (0=X, 1=Y, 2=Z, 3=A/U, 4=B/V, 5=C/W). Die Werte überstehen Änderungen der Achsenzahl: `initializeProbeAxisValues()` fügt nur fehlende Einträge ein und behält alle Änderungen bei, die der Benutzer während der Sitzung vorgenommen hat.

### `ProbeInputContext` (privat, Zustand des Eingabe-Editors)

```cpp
struct ProbeInputContext {
    std::string title;
    std::string value;
    std::string unit;
    float min_value;
    float max_value;
    int decimal_places;
};
```

Wird von `openInputEditorForProbeParam()` unmittelbar vor dem Start von `inputScreen::show_numeric_input()` befüllt. Er wird in einer statischen Variable gehalten, weil die Eingabe-Ansicht eine separate LVGL-Ansicht ist, die den Kontext der Sonden-Ansicht zerstört und neu erstellt.

---

## Zustandsmaschine der Sonden-Sequenz

```mermaid
stateDiagram-v2
    direction LR

    [*] --> IDLE : Bildschirm erstellt

    IDLE --> PRE_CHECK : Schaltfläche 1 (Play)\nstartProbeSequence()
    PRE_CHECK --> SEEK : firmware_status == IDLE\nsendProbeCommand(SEEK)
    PRE_CHECK --> FAILED : firmware_status == ALARM/error
    SEEK --> RETRACT : PRB contact == 1\nsendProbeCommand(RETRACT)
    SEEK --> FAILED : PRB contact == 0
    SEEK --> FAILED : firmware_status == ALARM/error
    RETRACT --> FEED : firmware_status == IDLE\nsendProbeCommand(FEED)
    RETRACT --> FAILED : firmware_status == ALARM/error
    FEED --> APPLY_OFFSET : PRB contact == 1\nsendProbeCommand(APPLY_OFFSET)
    FEED --> FAILED : PRB contact == 0
    FEED --> FAILED : firmware_status == ALARM/error
    APPLY_OFFSET --> SUCCESS : firmware_status == IDLE
    APPLY_OFFSET --> FAILED : firmware_status == ALARM/error

    SEEK --> CANCELLED : Taste 1 (Stop)\nstopProbeSequence()
    RETRACT --> CANCELLED : Taste 1 (Stop)
    FEED --> CANCELLED : Taste 1 (Stop)
    APPLY_OFFSET --> CANCELLED : Taste 1 (Stop)

    PRE_CHECK --> FAILED : Zeitüberschreitung
    SEEK --> FAILED : Zeitüberschreitung
    RETRACT --> FAILED : Zeitüberschreitung
    FEED --> FAILED : Zeitüberschreitung
    APPLY_OFFSET --> FAILED : Zeitüberschreitung

    SUCCESS --> IDLE : Taste 1 (Play) erneut gedrückt
    FAILED --> IDLE : Taste 1 (Play) erneut gedrückt
    CANCELLED --> IDLE : Taste 1 (Play) erneut gedrückt
```

**Aktive Zustände** (Spinner sichtbar, die Schaltfläche Play wird zu Stop): `PRE_CHECK`, `SEEK`, `RETRACT`, `FEED`, `APPLY_OFFSET`.

**Endzustände** (Symbol sichtbar, `ProbeResult` gesetzt): `SUCCESS` → grünes `ok_b`; `FAILED` / `CANCELLED` → rotes `close_b`.

Die Übergänge werden von zwei unabhängigen Callbacks für Registrierungen ausgelöst:
- `on_firmware_status_update` — reagiert auf `"IDLE"` / `"RUN"` / `"ALARM"` / `"error:"` im Observable `firmware_status`.
- `on_probe_status_update` — parst `[PRB:x,y,z:0|1]` aus dem Observable `probe_status`.

---

## G-code-Befehle

| Phase | Befehlsvorlage | Beispiel (Z-Achse) | Hinweise |
|---|---|---|---|
| `PRE_CHECK` | `?` (Echtzeit) | `?` | Statusabfrage in Echtzeit mit hoher Priorität |
| `SEEK` | `G91 G38.2 [axis][max_travel] F[feed_rate]` | `G91 G38.2 Z-50.0 F200` | Relativ, hält bei Kontakt oder bei vollständiger Fahrt an |
| `RETRACT` | `G91 G1 [axis][±retract] F[feed_rate]` | `G91 G1 Z3 F200` | Richtung entgegengesetzt zum Vorzeichen von `max_travel`; Vorschubrate des Benutzers seit a14 (zuvor ein festes `F200`) |
| `FEED` | `G91 G38.2 [axis][max_travel] F[feed_rate/2]` | `G91 G38.2 Z-50.0 F100` | Halbe Geschwindigkeit für Genauigkeit |
| `APPLY_OFFSET` | `G10 L20 P0 [axis][offset]` | `G10 L20 P0 Z10.0` | Setzt den WCS-Nullpunkt mit Plattendicken-Offset |
| Stopp / Zeitüberschreitung | `!` (Echtzeit) | `!` | Vorschub-Halt mit hoher Priorität, gesendet von `stopProbeSequence()` |

`[axis]` wird über `getAxisLetter(real_index)` aufgelöst, das den Observable `axis_names` (`"XYZUVW"` / `"XYZABC"`) liest und die UVW-Umbenennung von grblHAL `$376` berücksichtigt. Fällt auf `"XYZABC"` zurück, wenn nicht gesetzt (Standard-grbl verwendet immer `"XYZABC"`).

---

## Parametersystem für die Sonde

Die vier Parameter werden in einem 2×2-Raster aus Schaltflächen angezeigt und sind je Achse unabhängig bearbeitbar:

| Schaltflächenindex | Kurzbezeichnung | Vollständige Bezeichnung | Einheit | Einschränkungen | Standard Z | Standard X/Y |
|---|---|---|---|---|---|---|
| 0 | `O:` | Offset | mm / in | −9999.9 … +9999.9, 3 Nachkommastellen | 10.0 | 0.0 |
| 1 | `T:` | Max. Hubweg | mm / in | −9999.9 … +9999.9, 3 Nachkommastellen | −50.0 | +30.0 |
| 2 | `R:` | Zurückfahrweg | mm / in | 0.0 … +9999.9, 3 Nachkommastellen | 3.0 | 5.0 |
| 3 | `F:` | Vorschubrate | mm bzw. in/min | 1.0 … +9999.9, 0 Nachkommastellen (Ganzzahl) | 200 | 300 |

Die Standardwerte unterscheiden sich nach Achsenfamilie:
- **X, Y** — offset=0, travel=+30, retract=5, feed=300
- **Z** — offset=10, travel=−50 (negativ = in Richtung des Werkstücks), retract=3, feed=200
- **A/B/C (Drehachse)** — offset=0, travel=+360, retract=10, feed=100

### Bearbeitungablauf

1. Der Benutzer tippt auf eine Parameterschaltfläche (oder navigiert mit dem Drehgeber und drückt anschließend OK).
2. `onPanelEvent(ON_ACTIVE, item_id)` → `openInputEditorForProbeParam(item_id)`.
3. `inputScreen::show_numeric_input()` wird mit Titel, aktuellem Wert, Einheit, Min/Max und Anzahl der Nachkommastellen gestartet.
4. Bei der Bestätigung wird der Callback der C-Funktion `probeParamInputCallback(value, user_data)` ausgelöst.
5. `onProbeParamValueChanged(item_id, new_value)` aktualisiert `probe_axis_values_map[effective_index]` und erneuert die Schaltflächenbezeichnung.
6. Der Fokus wird auf das bearbeitete Element zurückgesetzt und seine Rahmenhervorhebung erneut angewendet.

Die Einheit für die Elemente 0–2 wird aus dem Observable `current_unit` aufgelöst (`"1"` = Zoll / sonst = mm). Element 3 hängt `/min` über die Übersetzungsbezeichnung `unit_per_min` an.

---

## Achsenbehandlung

### Auswahlmodi

| Build-Flag | Achsenzyklus | Sperrverhalten |
|---|---|---|
| Nur Touch (`!ESP3D_HARDWARE_SWITCH_FEATURE`) | Tippen auf `btnAxe` durchläuft ALLE echten Achsen (X→Y→Z→A→…→X) | Keine Sperrposition |
| Hardware-Schalter (`ESP3D_HARDWARE_SWITCH_FEATURE`) | `btnAxe` nur klickbar, wenn `axis_count > 4` und `axis_index == 3` — durchläuft die erweiterten Achsen (A/B/C) | Schalterposition 3 an einer Maschine mit ≤3 Achsen = Benutzersperre |

### Effektiver Achsenindex

`getCurrentAxisEffectiveIndex()` bildet den UI-Slot (`axis_index` 0–3) und `extended_axis_index` auf den echten Achsenindex (0–5) ab:

| `axis_count` | `axis_index` | `extended_axis_index` | Tatsächlicher Index |
|---|---|---|---|
| ≤ 3 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≤ 3 | 3 | — | Sperrzustand (keine Abtastung) |
| 4 | 0/1/2/3 | — | 0/1/2/3 (X/Y/Z/A) |
| ≥ 5 | 0/1/2 | — | 0/1/2 (X/Y/Z) |
| ≥ 5 | 3 | 0/1/2 | 3/4/5 (A/B/C) |

### Unterstützung für die UVW-Umbenennung

Sowohl die angezeigte Achsenbeschriftung (`getAxisName` → `getAxisLetter`) als auch alle G-Code-Befehle (`getAxisLetter`) ermitteln die Achsenbuchstaben aus dem Observable `axis_names`. Bei einer grblHAL-Maschine mit `$376=1` wird die 4. Achse als `U` (nicht `A`) getastet. Ist `axis_names` nicht gesetzt (Standard-grbl oder grblHAL mit ≤ 3 Achsen), lautet der Fallback `"XYZABC"`.

Jeder Achsenbuchstabe wird in einem statischen Speicher pro Index abgelegt (`static char letters[6][2]`), damit der zurückgegebene Pointer über den Aufruf hinaus gültig bleibt.

---

## Positionsanzeige

Zwei LVGL-Beschriftungen zeigen die aktuelle Achsposition an; aktualisiert werden sie über `ESP3DValues`-Registrierungen für alle zwölf Positions-Observables:

- **`position_big_label`** — WPos (`position_wx` … `position_wc`), große Schrift (22 px).
- **`position_small_label`** — MPos (`position_mx` … `position_mc`), mit Präfix `MPos:`, mittlere Schrift (14 px).

### Drosselung (Ebene 3)

Positions-Callbacks werden mit 10 Hz ausgelöst (einer pro Feld des Statusberichts). Ein minimales Anzeigeintervall von 250 ms verhindert, dass LVGL überflutet wird:

- Die WPos- und MPos-Gruppen führen **getrennte Zeitstempel** (`last_wpos_display_update_ms` / `last_mpos_display_update_ms`), da alle Callbacks aus einem Statusbericht im selben LVGL-Tick eintreffen. Ein gemeinsamer Zeitstempel würde die zweite Gruppe aushungern.
- Bei Drosselung wird eine ausstehende Kennzeichnung pro Gruppe gesetzt (`wpos_update_pending` / `mpos_update_pending`). Ein `position_flush_timer` wird alle 300 ms ausgelöst, um verpasste Aktualisierungen nachzuholen.
- Wenn die angezeigte Achse einen neuen Wert erhält und das Drosselstor passiert wird, wird die entsprechende ausstehende Kennzeichnung sofort gelöscht.

---

## Pin-Statusanzeigen

Acht kompakte quadratische Beschriftungen zeigen die Aktivität der Limit- und Probe-Pins an:

| Index | Pin | Quellzeichen | Sichtbarkeit |
|---|---|---|---|
| 0–5 | X Y Z A B C (oder U V W gemäß `$376`) | `getAxisLetter(i)` | Ausgeblendet, wenn Index ≥ `axis_count` |
| 6 | Probe ausgelöst (P) | `'P'` (fest) | Immer sichtbarer Platz |
| 7 | Probe getrennt (O) | `'O'` (fest) | grblHAL-Erweiterung; gegenseitig ausgeschlossen mit P |

Die Beschriftungen befinden sich in zwei Containern mit `LV_FLEX_FLOW_ROW`:
- `pins_container_linear` — X, Y, Z (oben links, absolute Position).
- `pins_container_rotary` — A, B, C, P, O (oben rechts, `LV_ALIGN_TOP_RIGHT`).

Ausgeblendete Flex-Elemente beanspruchen keinen horizontalen Platz, daher verursacht die Wiederverwendung des `P`-Platzes durch `O` keine zusätzlichen Layoutkosten.

### Änderungserkennung (Ebene 2)

`on_pins_state_update()` vergleicht den eingehenden `|Pn:`-String mit `last_known_pin_states[12]` mittels `strcmp`. Alle LVGL-Vorgänge zum Aus- und Einblenden werden übersprungen, wenn sich der String nicht ändert — der Callback wird mit 10 Hz ausgelöst, wobei zwischen tatsächlichen Pin-Ereignissen identische Werte anliegen.

### Tor für getrennte Probe (`|Pn:O`)

`probe_disconnected_` wird von `updatePinsStates()` anhand des Zeichens `'O'` gesetzt. Daraus ergeben sich zwei Auswirkungen:

1. **Play-Taste vorbeugend deaktiviert** — `update_button(1, &play_b, false)`, solange keine aktive Probe-Sequenz läuft, damit die UI das Problem meldet, bevor der Benutzer tippt.
2. **Defensives Tor in `startProbeSequence()`** — selbst wenn die Taste bei getrennter Probe tippt, verweigert die Funktion den Aufruf, zeigt die Übersetzung `probe_error_disconnected` und gibt einen Fehlerpiepton aus.

---

## Sperr- und Verbindungstor

Der Bildschirm ist am zweistufigen Sperrsystem des `UIManager` beteiligt:

| Sperrstufe | Auslöser | Wirkung |
|---|---|---|
| **Systemsperre** | `server_status ≠ "C"` oder `canSendData() == false` | Play-Taste deaktiviert; Probeparameter-Tasten deaktiviert (`LV_STATE_DISABLED`); Positionsbeschriftungen abgedunkelt (30 % Deckkraft) |
| **Benutzersperre** | Schalter in Position 3 an einer Maschine mit ≤ 3 Achsen | Gleiche visuelle Wirkung; Achsenbeschriftung durch das Symbol `lock_b` ersetzt |

Beide Stufen werden in `updateAxisDisplay()` gemeinsam über `ui_manager.getLockState()` ausgewertet. `on_connection_status_update()` ruft `systemSetLockState()` bei einer Statusänderung sofort auf; `on_axis_count_update()` wird über `pending_axis_display_update` bis nach der bestätigten Verbindung (`"C"`) verschoben, um ein fehlerhaftes Auslesen der Achsenzahl zu vermeiden, bevor die Firmware geantwortet hat.

---

## LVGL-Lebenszyklus

```mermaid
sequenceDiagram
    participant SR as Screen Router
    participant PS as probeScreen::create()
    participant LVGL as LVGL (Core 1)
    participant EV as ESP3DValues

    SR->>PS: create()
    PS->>LVGL: GenericScreen(probe, button_configs)
    PS->>LVGL: PanelComponent(container, onPanelEvent)
    PS->>LVGL: btnAxe + axe_label
    PS->>LVGL: position_big_label + position_small_label
    PS->>LVGL: createProbeParameterButtons(container) - 4 Schaltflächen
    PS->>LVGL: createProbeStatusBar(container)
    PS->>LVGL: pins_container_linear + pins_container_rotary + 8 Pin-Beschriftungen
    PS->>EV: Registrierung × 15 (firmware_status, probe_status,\nerror_status, axis_count, pin_states,\npositions×12, server_status)
    PS->>LVGL: lv_timer (verzögert) → FirmwareStatusComponent\n+ ConnectionStatusComponent
    PS->>LVGL: updateAxisDisplay() - Anfangszustand

    note over LVGL: Ansicht aktiv - Callbacks werden bei ≤10 Hz ausgelöst

    PS->>LVGL: onButton1Release() → startProbeSequence()
    PS->>EV: firmware_status / probe_status steuern die Zustandsmaschine
    PS->>LVGL: setProbeUIState() - Spinner / Symbol / Beschriftung / Symbol der Schaltfläche

    PS->>LVGL: onButton2Release() → cleanup_timer_cb
    PS->>PS: prepareForDestruction()\n  - × 15 Registrierung aufgehoben\n  - stopProbeSequence, falls aktiv\n  - position_flush_timer löschen\n  - probe_timeout_timer löschen
    PS->>LVGL: transition_timer_cb → createScreen(next_screen_target)
    LVGL->>PS: LV_EVENT_DELETE → onScreenDestroy()\n  - panel_component löschen\n  - firmware_status_component löschen\n  - connection_status_component löschen\n  - ui_manager.unregisterScreen(probe)\n  - probe_screen_obj_instance löschen
```

**Wichtige Invarianten:**

- `prepareForDestruction()` ist durch `ESP3D_PREPARE_DESTRUCTION_GUARD` geschützt — idempotent; ein mehrfaches Aufrufen ist unkritisch.
- Die C++-Objekte des Bildschirms werden in `onScreenDestroy` gelöscht (ausgelöst durch LVGL `LV_EVENT_DELETE`), nicht im Cleanup-Timer.
- `FirmwareStatusComponent` und `ConnectionStatusComponent` werden in einem verzögerten Timer (`ESP3D_DEFERED_SCREEN_CREATION_DELAY_MS`) erstellt, damit `create()` schnell bleibt und Konflikte bei LVGL-Objekten während der Ladeanimation des Bildschirms vermieden werden.
- Der Sonden-Timeout-Timer (`probe_timeout_timer`) ist ein `lv_timer_t`, der nur einmal abläuft. In `probeTimeoutCallback` wird der Zeiger auf NULL gesetzt, **bevor** `stopProbeSequence()` aufgerufen wird — dies vermeidet ein doppeltes Löschen, da `stopProbeSequence()` ebenfalls versucht, den Timer abzubrechen.

### Timeout-Berechnung

```
timeout_ms = clamp((seek + retract + feed times in min) × 60 × 1.5 + 5 s, 10 s, 300 s) × 1000   // a14
```

Angewendet in `startProbeSequence()`. Der Sicherheitsfaktor von 1,5× deckt die Kommunikationslatenz ab; die +5-s-Marge deckt Verzögerungen beim Handshake ab. Die Obergrenze von 300 s (zuvor 120 s, zu kurz, wenn der FEED-Durchgang mit halber Geschwindigkeit mitgezählt wird) verhindert unbegrenzt lange Timeouts bei falsch konfigurierten Parametern.

---

## Referenz der Registrierungen

| `ESP3DValuesIndex` | Callback | Zweck |
|---|---|---|
| `firmware_status` | `on_firmware_status_update` | Steuert die Übergänge PRE_CHECK→SEEK→RETRACT→FEED→APPLY_OFFSET→SUCCESS/FAILED bei Idle/Run/Alarm |
| `probe_status` | `on_probe_status_update` | Parst `[PRB:x,y,z:0\|1]` — Kontakterkennung für die Phasen SEEK und FEED |
| `last_error_status` | `on_error_status_update` | Jede Firmware-Fehlermeldung während eines aktiven Probe → sofort FAILED |
| `axis_count` | `on_axis_count_update` | Initialisiert die Zuordnung der Achswerte neu; aktualisiert die Achsbeschriftung und die Anzeige der Probe-Parameter |
| `pin_states` | `on_pins_state_update` | Anzeigequadrate für die Limit-/Probe-Pins; setzt das Gate `probe_disconnected_` |
| `position_wx` … `position_wc` | `on_positions_update` | WPos-DRO (große Beschriftung), gedrosselt auf 250 ms |
| `position_mx` … `position_mc` | `on_positions_update` | MPos-DRO (kleine Beschriftung), gedrosselt auf 250 ms |
| `server_status` | `on_connection_status_update` | Steuerung der Systemsperre; `"C"` = entsperrt, alles andere = gesperrt |

---

## Referenz der öffentlichen API

**Header:** `main/display/cnc/grbl/screens/probe_screen.h`

### `probeScreen::create()`

```cpp
void create();
```

Erstellt den vollständigen Sondenbildschirm und macht ihn zum aktiven LVGL-Bildschirm. Wird ausschließlich vom grbl-Screen-Router (`esp3d_screen_type.cpp::createScreen`) aufgerufen. Löst bei kritischen Fehlern (Registrierungsfehler, Fehler bei der Registrierung des UIManager) einen `std::runtime_error` aus. Nicht kritische Komponentenfehler (`FirmwareStatusComponent`, `ConnectionStatusComponent`) werden protokolliert und stillschweigend übersprungen — der Bildschirm bleibt ohne diese Overlay-Widgets funktionsfähig.

### `probeScreen::setReturnScreen()`

```cpp
void setReturnScreen(ESP3DScreenType screen);
```

Überschreibt das Standard-Ziel für die Rückkehr (`main`-Bildschirm, `RETURN_SCREEN`) für die Schaltfläche Back und für die Navigation nach dem Abschluss. Muss **vor** `create()` aufgerufen werden, wenn ein von Standard abweichendes Rückkehrziel benötigt wird. Der Wert wird auf `RETURN_SCREEN` zurückgesetzt, wenn der Bildschirm zerstört wird.

### `probeScreen::clearResult()`

```cpp
void clearResult();
```

Setzt `last_result` auf `ProbeResult::NONE` zurück. Sollte vom Startbildschirm aufgerufen werden, bevor die Probe-Ansicht geöffnet wird, damit ein veraltetes Ergebnis aus einer früheren Sitzung beim Zurückkehren nicht falsch ausgelegt wird.

### `probeScreen::getResult()`

```cpp
ProbeResult getResult();
```

Gibt das Ergebnis der letzten Probensequenz zurück. Diese Abfrage sollte unmittelbar danach erfolgen, wenn der Benutzer von der Probe-Ansicht zurückkehrt.

| `ProbeResult` | Bedeutung |
|---|---|
| `NONE` | Keine Probe durchgeführt oder `clearResult()` wurde aufgerufen |
| `SUCCESS` | Zweidurchgang-Zyklus abgeschlossen und `G10 L20 P0` durch den Ruhezustand bestätigt |
| `FAILED` | Kein Kontakt, Alarm, Firmware-Fehler oder Zeitüberschreitung |
| `CANCELLED` | Der Benutzer hat die Schaltfläche Stop gedrückt |

---

## Integrationsschema

Der kanonische Aufrufer ist `change_tool_screen`, der die Prüfung des Probeergebnisses mit der Bestätigung des Werkzeugwechsels verknüpft:

```cpp
// Before launching the probe screen:
probeScreen::clearResult();
probeScreen::setReturnScreen(ESP3DScreenType::change_tool);
createScreen(ESP3DScreenType::probe);

// When returning from probe screen (in change_tool_screen::create()):
ProbeResult result = probeScreen::getResult();
if (result == ProbeResult::SUCCESS) {
    // proceed with tool change confirmation
} else if (result == ProbeResult::FAILED) {
    // show error state
}
```

---

## Encoder-Navigation (PanelComponent)

`PanelComponent` verwaltet den Fokus über die vier Parameter-Schaltflächen der Probe. Der Encoder erzeugt `LV_EVENT_KEY`-Ereignisse auf dem LVGL-Bildschirm-Objekt; `encoder_event_handler` leitet sie an `panel_component->handleEncoderEvent(e)` weiter.

Schaltfläche 0 (OK) schaltet `PanelComponent` bei Builds mit Hardware-Encoder (`ESP3D_HARDWARE_ENCODER_FEATURE`) zwischen `PANEL_NAVIGATION_MODE` (der Encoder scrollt den Fokus) und `PANEL_EDITING_MODE` (der Encoder passt den Wert an) um. Bei Builds nur mit Touch werden die Elemente direkt per Tippen aktiviert, ohne Unterscheidung zwischen den Modi.

**Fokus-Hervorhebung:** Die fokussierte Parameterschaltfläche erhält einen dickeren Rahmen (`ESP3D_BORDER_WIDTH_THICK`) in der Farbe des Design-Tokens `border_focus`. Nicht fokussierte Schaltflächen verwenden `ESP3D_BORDER_WIDTH_STANDARD` mit `ESP3D_MENU_BORDER_COLOR`. `onPanelEvent(ON_FOCUS, item_id)` wendet dies bei jedem Fokuswechsel auf alle vier Schaltflächen an. `onPanelEvent(ON_ACTIVE, item_id)` öffnet den numerischen Eingabe-Editor für den fokussierten Parameter.

---

## a14-Änderungen (wie bei der FluidNC-Probe-Ansicht)

Details siehe [fluidnc_module_probe.md](fluidnc_module_probe.md); Zusammenfassung:

- **In NVS gespeicherte Parameter** (`esp3d_<axis>_probe_params`, `"offset;max_travel;retract;feed_rate"`, nur von dieser Ansicht aus bearbeitbar). Lineare Achsen speichern einen Abschnitt pro Arbeitseinheit (`mm;…;in;…`), Drehachsen eine einfache Liste. `probe_axis_values_map` ist nun ein Cache der Werte der Einheit, für die sie geladen wurden, und wird neu geladen, wenn sich die Probeneinheit ändert; Änderungen werden in den Abschnitt der aktiven Einheit geschrieben. Standardwerte: X/Y `mm;0;30;5;300;in;0;1.2;0.2;12`, Z `mm;10;-50;3;200;in;0.4;-2;0.12;8`, A/B/C `0;360;10;100`.
- **Probeneinheit:** G20/G21 oder die Meldeeinheit (`$13`), wenn `esp3d_jog_position_unit` aktiviert ist; Drehachsen niemals in Zoll. Jede Zeile ist G91 mit einem Einheitswort, wenn die Probeneinheit nicht der Arbeitseinheit entspricht; nach einer erfolgreichen Probe werden die aus `[GC:]` gelesene Arbeitseinheit und der Abstandsmodus wiederhergestellt. Werte haben bis zu 4 Nachkommastellen; die Vorschubgeschwindigkeit hat 1 Nachkommastelle in in/min.
- **Backbewegung mit dem Benutzervorschub** (`F[feed_rate]`) anstelle eines festen `F200`, was in G20 200 in/min bedeutete.
- **Der Timeout erfasst die gesamte Sequenz** (Anfahren + Backbewegung + Vorschub mit halber Geschwindigkeit), × 1.5 + 5 s, begrenzt auf 10–300 s (vorher 120 s).
- **Start abgelehnt**, wenn sich die Maschine in einem stabilen Zustand befindet, der von selbst nie Idle erreicht (Hold nach einem STOP, Alarm, Tür, grblHAL-Tool, Fehler); eine bereits Idle Maschine startet sofort (der Wert wird direkt gelesen, ESP3DValues meldet nur Änderungen).
- **STOP** sendet einen Feed Hold und `requestResetBeforeResume()`: das nächste `~` wird zu einem Host-Purge + Soft-Reset, sodass die abgebrochene Bewegung nie fortgesetzt wird ([cnc_grbl.md](cnc_grbl.md), [cnc_fluidnc.md](cnc_fluidnc.md#reset-before-resume-a14)).
- Badges der Positionsschaltflächen: Einheit der gemeldeten Positionen und aktive WCS (wird bei jedem Öffnen mit `$G` aktualisiert, da grbl / grblHAL beim Verbinden nur den Parser-Status melden).

## Entsprechende Module

Die Probe-Ansicht ist über alle drei Firmware-Ziele hinweg strukturell identisch. Die Unterschiede beschränken sich auf die `.cpp`-Datei:

| Modul | Datei | Firmware | Bemerkenswerte Unterschiede |
|---|---|---|---|
| `grbl_module_probe` *(dieses Modul)* | `main/display/cnc/grbl/screens/probe_screen.cpp` | grbl | Standard-Statuszeichenketten von grbl; die grblHAL-Erweiterung `|Pn:O` ist in der Praxis nicht vorhanden |
| `fluidnc_module_probe` (siehe [fluidnc_module_probe](fluidnc_module_probe.md)) | `main/display/cnc/fluidnc/screens/probe_screen.cpp` | FluidNC | Befehle werden über WebSocket übermittelt; dateisystembekannt |
| grblHAL-Probe (innerhalb von `grblhal_module`) | `main/display/cnc/grblhal/screens/probe_screen.cpp` | grblHAL | `$376` UVW-Umbenennung; `|Pn:O`-Tor für eine getrennte Probe; `server_status == "R"` PASSIVE blockiert den Start der Probe |

Das `|Pn:O`-Tor und der Code zur UVW-Umbenennung sind in dieser grbl-Variante vorhanden (der Code wird per Kopie geteilt), aber `server_status == "R"` (PASSIVE-Modus) ist ein Konzept, das es nur in grblHAL gibt — grbl verwendet nur `"C"` und `"?"`.

---

## Abhängigkeiten

| Abhängigkeit | Rolle |
|---|---|
| `lvgl` | UI-Rendering, Ereignissystem, Timer |
| [values](values.md) | `ESP3DValues`-Observable-System — die Übermittlung aller Echtzeitdaten |
| [grbl_module_connection_status](grbl_module_connection_status.md) | In diese Ansicht eingebettete Verbindungsanzeige als Overlay |
| [cnc_shared](cnc_shared.md) | `FirmwareStatusComponent`-Overlay |
| [ui_components](ui_components.md) | `PanelComponent` (Encoder-Navigation), `VirtualButtonsComponent` |
| [common_screens](common_screens.md) | `inputScreen::show_numeric_input()` — numerischer Parametereditor |
| [grbl_module_screen_router](grbl_module_screen_router.md) | `createScreen()` — einziger Einstiegspunkt, der `probeScreen::create()` aufruft |
| [gcode_host](gcode_host.md) | `esp3dGcodeHandler.sendGcode()` — übergibt alle Probe-G-code-Befehle und Echtzeitbefehle |
| [ui_core](ui_core.md) | `UIManager` — Sperrzustand, Design-Tokens, Ausrichtung, Registrierung der Ansichten |
| `esp3dTranslationService` | Alle für den Benutzer sichtbaren Zeichenketten (Leerlauf, Verarbeitung, Beschriftungen der Probe-Schritte, Fehlermeldungen) |

---

## Wichtige Einschränkungen

- **Nur im LVGL-Thread.** Alle Methoden — einschließlich aller Registrierungs-Callbacks — laufen auf Core 1 (LVGL-Task). Innerhalb dieses Moduls ist keine zusätzliche Synchronisierung erforderlich.
- **Kein Blockieren in Callbacks.** `on_firmware_status_update` und `on_probe_status_update` rufen nur `lv_obj_*` und `sendProbeCommand()` auf. `sendProbeCommand()` reiht G-code ohne Blockieren über `esp3dGcodeHandler.sendGcode()` in die Warteschlange ein.
- **`prepareForDestruction()` ist verpflichtend**, bevor von der Ansicht navigiert wird. Das Makro `ESP3D_CLEANUP_TIMER_BODY` in `cleanup_timer_cb` und der Handler des Back-Buttons rufen es auf, bevor der Übergangs-Timer gestartet wird.
- **Keine Probe während der Sperre.** `startProbeSequence()` wird durch das Flag `isLockable = true` des Play-Buttons in `VirtualButtonsComponent` begrenzt, welches den Button automatisch deaktiviert, wenn `ui_manager.getLockState()` true ist.
- **Achswechsel während einer aktiven Probe.** Wenn die Schalterstellung oder der Achs-Button die ausgewählte Achse ändert, während eine Probe-Sequenz läuft, wird `stopProbeSequence()` sofort aufgerufen und der Wechsel in den Zustand `FAILED` mit der Übersetzungszeichenkette `probe_error_axis` erfolgt — ein sicherer Abbruch statt einer stillen Achsabweichung.
- **Speicherzuweisung für `std::map`.** `probe_axis_values_map` wird dynamisch zugewiesen, aber einmal bei der Erstellung der Ansicht gefüllt und während einer Probe-Sequenz nie vergrößert. Bei einer 3-Achs-Maschine enthält es 3 Einträge, bei einer 6-Achs-Maschine 6 Einträge.
- **`std::string` in den Callbacks der Zustandsmaschine.** `last_firmware_state` und temporäre Vergleiche in `on_firmware_status_update` verwenden `std::string`. Diese laufen mit ≤10 Hz und weisen Speicher nur bei einer Wertänderung zu — für einen Nicht-Echtzeit-UI-Pfad akzeptabel. Siehe [esp32_memory_constraints](https://github.com/luc-github/ESP3D-X/blob/main/docs/guides/esp32_memory_constraints.md) für die projektweiten Regeln zur Verwendung von `std::string`.
