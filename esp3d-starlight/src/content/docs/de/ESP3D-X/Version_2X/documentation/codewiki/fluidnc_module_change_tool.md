---
title: "FluidNC-Modul — Ansicht Werkzeugwechsel"
---

# FluidNC-Modul — Ansicht Werkzeugwechsel

Die **Ansicht Werkzeugwechsel** ist die FluidNC-spezifische Benutzeroberfläche zur Verwaltung von CNC-Werkzeugwechseln über das Handbediengerät. Sie stellt zwei Betriebsmodi bereit — einen vollständigen motorischen Werkzeugwechsel über das `atc_manual`-Makro von FluidNC (`M6T`) und eine sofortige Werkzeugregistrierung am Ort (`M61Q`) — sowie Live-Anzeigen für Maschinen- und Arbeitsposition und einen optionalen Antast-Workflow nach dem Werkzeugwechsel.

---

## Inhaltsverzeichnis

1. [Modulübersicht](#modulübersicht)
2. [Position in der Architektur](#position-in-der-architektur)
3. [Kernabstraktionen](#kernabstraktionen)
   - [Zustandsautomat für den Werkzeugwechsel](#zustandsmaschine-für-den-werkzeugwechsel)
   - [Werkzeugwechsel-Modi](#werkzeugwechsel-modi)
   - [Elemente des Bedienpanels](#panel-elemente)
4. [Komponentenarchitektur](#komponentenarchitektur)
5. [Datenfluss & Wert-Registrierungen](#datenfluss-und-wert-registrierungen)
6. [Positionsanzeige & Drosselung](#positionsanzeige-und-drosselung)
7. [Modell der Benutzerinteraktion](#modell-der-benutzerinteraktion)
   - [Virtuelle Tasten](#virtuelle-buttons)
   - [Interaktion mit dem Panel-Encoder](#interaktion-mit-dem-panel-encoder)
   - [Ablauf der Antast-Abfrage](#ablauf-der-sondenabfrage)
8. [Lebenszyklus der Ansicht](#lebenszyklus-des-bildschirms)
9. [Speichersicherheit](#speichersicherheit)
10. [Wichtige Konstanten & Timeouts](#wichtige-konstanten--timeouts)
11. [Abhängigkeiten](#abhängigkeiten)

---

## Modulübersicht

| Eigenschaft | Wert |
|---|---|
| **Datei** | `main/display/cnc/fluidnc/screens/change_tool_screen.cpp` |
| **Namespace** | `changeToolScreen` |
| **Öffentliche API** | `changeToolScreen::create()` |
| **Rückgabeansicht** | `ESP3DScreenType::main` |
| **Zielfirmware** | nur FluidNC |

Die Ansicht ist eine **FluidNC-spezifische** Implementierung. Entsprechende Ansichten für die Firmware grbl und grblHAL befinden sich in ihren eigenen Schwestermodulen. Alle drei nutzen die gemeinsam genutzte CNC-Infrastruktur, die in [cnc_shared.md](cnc_shared.md) beschrieben ist.

---

## Position in der Architektur

```
UI Framework (UIManager, GenericScreen, PanelComponent, VirtualButtonsComponent)
       |
       +--> changeToolScreen::create()          [this module]
                  |
                  +--> FirmwareStatusComponent  [cnc_shared.md]
                  +--> ConnectionStatusComponent [fluidnc_module_connection_status.md]
                  +--> probeScreen              [fluidnc_module_probe.md]
                  +--> inputScreen::create()    [common_screens.md]
                  |
                  +--> ESP3DValues (subscribe)  [Core_Platform_&_Infrastructure.md]
                  +--> esp3dGcodeHandler        [CNC_Firmware_Integration.md]
```

Die Ansicht wird aus `main_screen.cpp` (siehe [cnc_shared.md](cnc_shared.md) — navigation_screens) über `createScreen(ESP3DScreenType::change_tool)` erreicht.

---

## Kernabstraktionen

### Zustandsmaschine für den Werkzeugwechsel

Die Ansicht besitzt eine lokale `ToolChangeState`-Enum, die alle Aktualisierungen der Benutzeroberfläche, alle Button-Zustände und das Versenden von GCode steuert. Die Zustandsmaschine wird ausschließlich über Firmware-Status-Callbacks und Benutzeraktionen weitergeschaltet — niemals durch Polling.

```
                     ┌─────────────────────────────────────────────────────┐
                     │                    create()                          │
                     ▼                                                      │
               ┌───────────┐                                               │
         ┌────▶│   IDLE    │◀── recovery (fw → IDLE after HOLD/error)     │
         │     └─────┬─────┘                                               │
         │           │ Button1 (START, CHANGE mode)                        │
         │           │ M6T<target> sent                                    │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │ MOVING_TO_CHANGE │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → HOLD                                            │
         │           │ (atc_manual pauses)                                  │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │  WAITING_USER    │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ Button1 (RESUME)                                     │
         │           │ GRBL_RT_CYCLE_START sent                             │
         │           │ fw → RUN                                             │
         │           ▼                                                      │
         │  ┌──────────────────┐   Button1 (CANCEL)   ┌───────────────┐   │
         │  │    PROBING       │─────────────────────▶│   CANCELLED   │   │
         │  └────────┬─────────┘                       └───────────────┘   │
         │           │ fw → IDLE                                            │
         │           ▼                                                      │
         │     ┌──────────┐   Button1 (SET mode)   ┌───────────┐          │
         │     │ SUCCESS  │◀───────────────────────│   IDLE    │          │
         │     └──────────┘   M61Q sent            └───────────┘          │
         │                                                                  │
         │  ALARM / timeout (60s) → FAILED from any active state           │
         └──────────────────────────────────────────────────────────────────┘
```

**Wiederherstellungspfad**: Wenn `last_firmware_state` `HOLD` oder `error` enthielt und die Firmware zu `IDLE` übergeht, wird ein `FAILED`- oder `CANCELLED`-Zustand automatisch wieder zu `IDLE` zurückgesetzt (oder zurück zu `FAILED`, wenn im CHANGE-Modus das Ziel dem aktuellen Werkzeug entspricht).

**Timeout-Behandlung**: Läuft der 60-Sekunden-Timeout ab, während die Firmware noch beschäftigt ist, wird `pending_timeout_revert` gesetzt und der FAILED-Zustand erst im nächsten Firmware-Status-Callback angewendet und nicht sofort, um eine Race Condition zwischen dem Rückgängig-Befehl und einer gerade laufenden Firmware-Statusänderung zu vermeiden.

---

### Werkzeugwechsel-Modi

| Modus | Gesendeter GCode | Verhalten von FluidNC | Bewegung |
|---|---|---|---|
| **SET** (`M61Q`) | `M61Q<num>` | Registriert die Werkzeugnummer nur im Parser-Status | Keine |
| **CHANGE** (`M6T`) | `M6T<num>` | Löst das Makro `atc_manual` aus: fährt zur Wechselposition, pausiert in HOLD, fährt nach Benutzerbestätigung fort, tastet mit ETS ab | Ja |

Die Beschriftung des Modus-Buttons zeigt den aktiven Modus an:
- **SET-Modus**: Die Beschriftung zeigt `M61Q` an
- **CHANGE-Modus**: Die Beschriftung zeigt `TX >` an, wobei `X` die aktuelle Werkzeugnummer ist

Ein Tippen auf den Modus-Button (oder Drücken von Button 0, wenn der Modus fokussiert ist) wechselt sofort zwischen den beiden Modi. Der Wechsel erfolgt immer sofort — er startet niemals den Encoder-Bearbeitungsmodus.

---

### Panel-Elemente

Das interaktive Panel enthält genau zwei Elemente, die von `PanelComponent` verwaltet werden:

| Konstante | Variable `panel_id` | Widget | Aktion |
|---|---|---|---|
| `ITEM_ID_MODE = 0` | `panel_id_mode` | `mode_btn` | SET-/CHANGE-Modus umschalten |
| `ITEM_ID_TARGET = 1` | `panel_id_target` | `target_btn` | Zielwerkzeug auswählen (0–255) |

Beide Elemente sind deaktiviert, sobald der Zustand nicht bearbeitbar ist (`MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING`) oder solange `awaiting_probe_decision` true ist.

---

## Komponentenarchitektur

```
GenericScreen (screen_instance)
│
├── Container (lv_obj_t)
│   │
│   ├── createToolSelectorHeader()
│   │     mode_btn  ──┐
│   │     target_btn ─┴── PanelComponent (2 items)
│   │
│   ├── createPositionDisplay()
│   │     MPos title │ WPos title
│   │     X: [mpos]  │ [wpos]
│   │     Y: [mpos]  │ [wpos]
│   │     Z: [mpos]  │ [wpos]
│   │
│   └── createStatusBar()
│         status_label
│         status_spinner (hidden unless MOVING/PROBING)
│         └── createProbePromptButtons() (hidden until M61Q succeeds)
│               probe_btn │ ignore_btn
│
├── Overlays (on container)
│   ├── FirmwareStatusComponent
│   └── ConnectionStatusComponent
│
└── Bottom button bar (GenericScreen)
      Button 0: ok_b
      Button 1: change_b / stop_b  (dynamic)
      Button 2: back_b
```

### Statische Variablengruppen

Der gesamte UI-Zustand wird in statischen Variablen auf Dateiebene gehalten (Ansicht mit einer Instanz):

| Gruppe | Wichtige Variablen |
|---|---|
| Bildschirm-/Komponenteninstanzen | `screen_instance`, `panel_component`, `firmware_status_component`, `connection_status_component` |
| Zustandsverfolgung | `current_state`, `current_mode`, `current_tool`, `target_tool`, `previous_tool`, `saved_target_tool` |
| Firmware-Verfolgung | `last_firmware_state`, `pending_timeout_revert` |
| Sondenablauf | `awaiting_probe_decision`, `returning_from_probe` |
| Positions-Drosselung | `last_wpos_display_update_ms`, `last_mpos_display_update_ms`, `wpos_update_pending`, `mpos_update_pending` |
| Timer | `timeout_timer`, `position_flush_timer`, `transition_timer`, `cleanup_timer` |

---

## Datenfluss und Wert-Registrierungen

Die Ansicht registriert sich während `create()` bei 8 Indizes im beobachtbaren Store [ESP3DValues](Core_Platform_and_Infrastructure.md) und meldet sich in `prepareForDestruction()` wieder ab.

| Index | Callback | Wirkung |
|---|---|---|
| `parser_state` | `on_parser_state_update` | Extrahiert den `T`-Wert → aktualisiert `current_tool` (nur bearbeitbare Zustände) |
| `firmware_status` | `on_firmware_status_update` | Steuert die gesamte Zustandsmaschine |
| `position_wx/wy/wz` | `on_positions_update` (WPos) | Aktualisiert die WPos-Beschriftungen mit 250-ms-Drosselung |
| `position_mx/my/mz` | `on_positions_update` (MPos) | Aktualisiert die MPos-Beschriftungen mit 250-ms-Drosselung |
| `server_status` | `on_connection_status_update` | Nur Protokollierung (keine UI-Aktion) |

### `on_firmware_status_update` — Übergangslogik

```
Received firmware status string
│
├── pending_timeout_revert == true?
│     YES → setToolChangeState(FAILED, timeout msg), clear flag, return
│
├── current_state == MOVING_TO_CHANGE?
│     "HOLD" in value → → WAITING_USER ("Install tool TN")
│
├── current_state == WAITING_USER?
│     "RUN" in value  → → PROBING
│
├── current_state == PROBING?
│     "IDLE" in value → → SUCCESS
│                         current_tool = target_tool
│                         auto-advance: target_tool = current_tool + 1
│
├── "ALARM" in value AND state is non-editable?
│     revertToolToFirmware(), → FAILED, cancel timeout_timer
│
└── (was HOLD/error) AND (now IDLE) AND (state is FAILED/CANCELLED)?
      → IDLE  (or FAILED if same-tool conflict in CHANGE mode)
```

### `on_parser_state_update` — Werkzeugextraktion

Der Helper `extract_tool_from_parser_state()` ruft `esp3dGcodeHandler.extractValue(str, 'T')` auf, um das Feld `T` aus der FluidNC-GCode-Parser-Statuszeichenkette zu parsen (z. B. `"G0 G54 G17 T2 F0 S0"`). Das Ergebnis aktualisiert `current_tool` nur, wenn sich der Bildschirm in einem bearbeitbaren Zustand befindet.

---

## Positionsanzeige und Drosselung

Die Positionsanzeige zeigt die Maschinenposition (MPos) und die Arbeitsposition (WPos) für X, Y und Z gleichzeitig an. Da die Firmware alle sechs Achsen in schneller Folge innerhalb eines einzigen Statusbericht-Zyklus ausgibt, verhindert eine zweistufige Drosselung übermäßige LVGL-Label-Aktualisierungen.

**Stufe 1 — Gate pro Callback (250 ms)**

```
on_positions_update(idx, value)
│
├── idx is wx/wy/wz?  → WPos group, check last_wpos_display_update_ms
│   └── interval < 250ms → wpos_update_pending = true, return (skip)
│   └── interval >= 250ms → read all 3 WPos from store, update labels, reset timestamp
│
└── idx is mx/my/mz?  → MPos group, check last_mpos_display_update_ms
    └── interval < 250ms → mpos_update_pending = true, return (skip)
    └── interval >= 250ms → read all 3 MPos from store, update labels, reset timestamp
```

**Stufe 2 — Flush-Timer (300 ms)**

```
position_flush_timer_cb()  [runs every 300ms]
│
└── wpos_update_pending OR mpos_update_pending?
      YES → clear both flags, call updatePositionDisplay() (reads all 6 values from store)
      NO  → no-op
```

**Warum separate Zeitstempel und Flags pro Gruppe**: `handle()` leitet alle Positions-Callbacks aus einem Statusbericht im selben LVGL-Tick weiter. Ein gemeinsamer Zeitstempel würde es der WPos-Durchleitung ermöglichen, das Gate für MPos zurückzusetzen, sodass eine Gruppe verhungert. Ein separater Zustand pro Gruppe stellt sicher, dass jede Gruppe unabhängig voneinander fortschreitet.

**Warum aus dem Store gelesen wird und nicht aus dem Callback-Wert**: Wenn der erste Callback einer Gruppe das Throttle-Gate passiert, würden die beiden übrigen Achsen dieser Gruppe blockiert. Das erneute Auslesen über `esp3dXValues.get_value()` innerhalb des durchgelassenen Callbacks stellt sicher, dass alle drei Beschriftungen atomar aus den zuletzt gespeicherten Werten aktualisiert werden.

---

## Modell der Benutzerinteraktion

### Virtuelle Buttons

Die Konfiguration der Buttons ist dynamisch — sie ändert sich bei jedem Aufruf von `setToolChangeState()` und `updateVirtualButtons()`:

| Zustand | Button 0 | Button 1 | Button 2 |
|---|---|---|---|
| IDLE / SUCCESS / FAILED / CANCELLED | `ok_b` aktiviert | `change_b` aktiviert (wenn gültiger Vorgang) | `back_b` aktiviert |
| MOVING\_TO\_CHANGE / PROBING | deaktiviert | `stop_b` aktiviert (CANCEL) | deaktiviert |
| WAITING\_USER | deaktiviert | `change_b` aktiviert (RESUME) | deaktiviert |
| Warten auf die Sondenentscheidung | alle deaktiviert | alle deaktiviert | alle deaktiviert |

Ein "gültiger Vorgang" im CHANGE-Modus erfordert `current_tool != target_tool`. Der SET-Modus ist immer gültig.

**Button 0 (OK)** — schaltet den Encoder zwischen `PANEL_NAVIGATION_MODE` und `PANEL_EDITING_MODE` für das TARGET-Element um; schaltet den Modus sofort um, wenn das MODE-Element den Fokus hat.

**Button 1** — kontextabhängig:

```
Button 1 released
│
├── awaiting_probe_decision → ignored
│
├── editable state (IDLE/SUCCESS/FAILED/CANCELLED)
│   ├── CHANGE mode
│   │   ├── current_tool == target_tool → FAILED (same tool error)
│   │   └── else → startToolChange() [M6T<target>]
│   └── SET mode → executeSetCurrentTool() [M61Q<target>]
│
├── WAITING_USER → send GRBL_RT_CYCLE_START → PROBING
│
└── MOVING_TO_CHANGE or PROBING → stopToolChange()
      revertToolToFirmware() [M61Q<previous_tool>]
      → CANCELLED
```

**Button 2 (BACK)** — während `MOVING_TO_CHANGE`, `WAITING_USER`, `PROBING` und `awaiting_probe_decision` blockiert. Andernfalls wird die-standard `ESP3D_TRANSITION_START`-Bereinigungssequenz zurück zum `RETURN_SCREEN` (main) ausgelöst.

### Interaktion mit dem Panel-Encoder

| Ereignis | Element | Wirkung |
|---|---|---|
| `ON_ACTIVE` auf MODE | Modustaste | Wechselt sofort zwischen CHANGE ↔ SET; Verbleib im Navigationsmodus |
| `ON_ACTIVE` auf TARGET | Zieltaste | Öffnet `inputScreen` für die numerische Eingabe (0–255, max. 3 Ziffern) |
| `ON_CHANGE` (Encoderdrehung) auf TARGET | Zieltaste | Erhöht/verringert `target_tool` (läuft von 0↔255 um) — nur im Bearbeitungsmodus |
| `ON_FOCUS` | einer der beiden | Nur Protokollierung |

### Ablauf der Sondenabfrage

Nach einem erfolgreichen `M61Q` (SET-Modus) blendet der Bildschirm zwei Buttons ein und deaktiviert alles andere, um eine optionale Werkzeuglängenmessung anzubieten:

```
executeSetCurrentTool()
│
├── M61Q<target> sent
├── current_tool = target_tool  (immediate, no wait)
└── showProbePrompt(true)
      awaiting_probe_decision = true
      Probe btn + Ignore btn shown
      status_label = "probe prompt" translation
      all panel items disabled
      all virtual buttons disabled

User taps "Probe tool"                User taps "Ignore"
│                                     │
├── showProbePrompt(false)            ├── showProbePrompt(false)
├── returning_from_probe = true       └── → SUCCESS ("Current tool set to TX")
├── prepareForDestruction()
├── navigate to probeScreen
│     probeScreen::setReturnScreen(change_tool)
│     probeScreen::clearResult()
│
└── (back in create() next cycle)
      handleProbeScreenReturn()
        getResult() == SUCCESS  → → SUCCESS ("Probe success")
        getResult() == FAILED   → → FAILED ("Probe failed")
        getResult() == CANCELLED/NONE → → SUCCESS ("Probe cancelled — tool set")
```

---

## Lebenszyklus des Bildschirms

### Erstellung (`create()`)

1. `ESP3D_SAVE_SOUND_STATE_AND_DISABLE` — schaltet den Ton während der Konstruktion stumm
2. Zerstört eine vorhandene `screen_instance` (Schutz gegen doppeltes Erstellen)
3. Setzt die Transition-Flags über `ESP3D_TRANSITION_RESET` zurück
4. Liest `parser_state` aus dem Store → initialisiert `current_tool`
5. Stellt `target_tool` aus `saved_target_tool` wieder her, falls zutreffend (behält die Auswahl des Benutzers über FAILED/CANCELLED-Zyklen hinweg)
6. `new (std::nothrow) GenericScreen` mit 3 Konfigurationen virtueller Buttons
7. `createToolSelectorHeader()` → `PanelComponent` mit 2 Elementen
8. `createPositionDisplay()` → 6 Positionsbeschriftungen
9. `createStatusBar()` → Statusbeschriftung + Spinner + Buttons für die Sondenabfrage (ausgeblendet)
10. `new (std::nothrow) FirmwareStatusComponent` + `ConnectionStatusComponent`
11. Startet `position_flush_timer` (300 ms)
12. Registriert 8 Indizes von `ESP3DValues`
13. Initialisiert die Positionsbeschriftungen aus den aktuellen Store-Werten
14. `setToolChangeState(IDLE or FAILED)` je nach aktuellem Firmware-Zustand
15. `handleProbeScreenReturn()` — verarbeitet das Ergebnis, wenn von der Sonden-Anzeige zurückgekehrt wird
16. `ESP3D_RESTORE_SOUND_STATE`

### Zerstörung (`prepareForDestruction()` + `onScreenDestroy()`)

`prepareForDestruction()` ist durch `cleanup_executed` und `is_prepared_for_destruction` geschützt, um eine doppelte Ausführung zu verhindern. Sie:

1. Speichert `target_tool` → `saved_target_tool` (für FAILED/CANCELLED; wird bei SUCCESS geleert)
2. Deregistriert alle 8 Indizes von `ESP3DValues`
3. Ruft `prepareForDestruction()` für alle drei Komponenten auf
4. Löscht `timeout_timer` und `position_flush_timer`
5. Entfernt den Event-Callback des LVGL-Encoders
6. Ruft `GenericScreen::prepareForDestruction()` auf
7. Setzt alle Zeiger auf UI-Elemente auf null (verhindert hängende Referenzen auf LVGL-Objekte)

`onScreenDestroy()` (LVGL-Handler für `LV_EVENT_DELETE`) löscht anschließend die C++-Objekte (`panel_component`, `firmware_status_component`, `connection_status_component`, `screen_instance`) und ruft `ui_manager.unregisterScreen()` auf.

### Persistenz des Zielwerkzeugs

`saved_target_tool` (statisch, initiiert mit `-1`) überbrückt aufeinanderfolgende `create()`-Aufrufe. Nach FAILED oder CANCELLED wird der Wert gespeichert, damit der Benutzer sein Ziel nicht erneut eingeben muss. Bei SUCCESS wird er auf `-1` geleert, damit das nächste Öffnen frisch mit `current_tool + 1` startet.

---

## Speichersicherheit

Dieses Modul folgt den eingebetteten Speichersicherheitsregeln des Projekts (siehe `docs/guides/esp32_memory_constraints.md`):

| Muster | Wo angewendet |
|---|---|
| `new (std::nothrow)` | Alle vier Objekte auf dem Heap (`GenericScreen`, `PanelComponent`, `FirmwareStatusComponent`, `ConnectionStatusComponent`) |
| Null- und Gültigkeitsprüfung nach jeder Allokation | Guard `if (!ptr \|\| !ptr->isValid())`, Fehler loggen, löschen, nullptr setzen, zurückkehren oder degradieren |
| `lv_obj_is_valid()` vor jedem LVGL-Zugriff | Alle Dereferenzierungen von Zeigern auf UI-Elemente |
| `snprintf`-Puffer mit fester Größe | Alle Stringformatierung — kein `std::string` in heißen Pfaden |
| Keine ungefangenen Exceptions im LVGL-Kontext | Degraded-Overlay-Muster: ein fehlgeschlagenes Overlay wird still übersprungen, statt eine Exception zu werfen |
| Schutz gegen doppeltes Freeen | Das Flag `cleanup_executed` verhindert, dass `prepareForDestruction()` zweimal ausgeführt wird |
| Cleanup des Encoder-Callbacks | `lv_obj_remove_event_cb()` wird in `prepareForDestruction()` aufgerufen, bevor das LVGL-Objekt gelöscht wird |

---

## Wichtige Konstanten & Timeouts

| Konstante | Wert | Zweck |
|---|---|---|
| `TOOL_CHANGE_TIMEOUT_MS` | 60 000 ms | Bricht den M6T-Vorgang automatisch ab und macht das Werkzeug rückgängig, wenn die Firmware nicht fertig wird |
| `POSITION_DISPLAY_MIN_INTERVAL_MS` | 250 ms | Minimales Intervall zwischen Beschriftungsaktualisierungen pro Achsgruppe (WPos und MPos werden getrennt verfolgt) |
| Periode des Flush-Timers | 300 ms | Periode von `position_flush_timer` (Drosselintervall + 50 ms Reserve) |
| `RETURN_SCREEN` | `ESP3DScreenType::main` | Navigationsziel für Button 2 (BACK) |
| Bereich der Werkzeugnummer | 0 – 255 | Gültiger Bereich für `current_tool` und `target_tool` (`uint8_t`), läuft bei Encoder-Drehung um |
| Maximale Länge des Eingabefelds | 3 Ziffern | Wird von `inputScreen` für die numerische Werkzeugeingabe erzwungen |

---

## Abhängigkeiten

| Modul | Rolle |
|---|---|
| [fluidnc_module_connection_status.md](fluidnc_module_connection_status.md) | `ConnectionStatusComponent` und `ConnectionStatusConfig` — Overlay, das den Zustand der Transport-/Serververbindung anzeigt |
| [cnc_shared.md](cnc_shared.md) — `firmware_status` | `FirmwareStatusComponent` und `FirmwareStatusConfig` — Overlay, das die Live-Statuszeile von FluidNC anzeigt |
| [fluidnc_module_probe.md](fluidnc_module_probe.md) | Optionale Werkzeuglängensonde nach dem Wechsel; das Ergebnis wird über `probeScreen::getResult()` und `probeScreen::clearResult()` verwendet |
| [common_screens.md](common_screens.md) — modal dialogs | `inputScreen::create()` für die numerische Eingabe der Werkzeugnummer (0–255, max. 3 Ziffern) |
| [ui_components.md](ui_components.md) | `GenericScreen`, `PanelComponent`, `VirtualButtonsComponent`, `RotaryBaseComponent` |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — values | `ESP3DValues`, beobachtbarer Store — `subscribe`, `unsubscribe`, `get_value` |
| [CNC_Firmware_Integration.md](CNC_Firmware_Integration.md) — cnc\_fluidnc | `esp3dGcodeHandler.sendGcode()` sendet `M6T`, `M61Q`, `GRBL_RT_CYCLE_START`; `extractValue()` parst den Parser-Status |
| [Core_Platform_&_Infrastructure.md](Core_Platform_and_Infrastructure.md) — translations | `esp3dTranslationService.translate()` für alle Beschriftungsstrings der UI |
| [ui_core.md](ui_core.md) | `UIManager` (`ui_manager`) — Bildschirmregistrierung, Stil-Helfer, Ausrichtungswinkel |


## Änderungen a14

- **Werkzeugwechsler-Erkennung (`$CD`).** Der Bildschirm ruft `esp3dGcodeHandler.requestToolChangerScan()` einmal pro Controller-Session auf (bei der Erstellung oder wenn sich der Controller nach dem Öffnen des Bildschirms verbindet). Solange die Antwort aussteht (`fw_tool_changer` = `s`), bleibt Start im M6T-Modus deaktiviert, mit einer Erklärung; bei `0` (kein `atc:` / `m6_macro:`) kann M6T nicht starten, und die Meldung ohne ATC nennt den Grund (wird gelöscht, wenn zu M61Q zurückgegangen wird); `?` (unbekannt) lässt M6T zu. Siehe [cnc_fluidnc.md](cnc_fluidnc.md#tool-changer-scan--cd-a14).
- **M6T ohne Werkzeugwechsler.** FluidNC aktualisiert dann nur die Werkzeugnummer: keine Bewegung, kein HOLD, es bleibt Idle und sendet `[GC:…T<n>]`. "Parser T == target while Idle" wird als erledigt behandelt, sobald die Maschine für `TOOL_CHANGE_NO_ATC_SETTLE_MS` (1 s, etwa 5 Auto-Reports im Abstand von 200 ms) Idle geblieben ist; jeder andere Status dazwischen (ein ATC, das zu bewegen beginnt oder hält) hebt diese Entscheidung auf. Es wird nichts rückgängig gemacht, und das nächste Werkzeug wird automatisch vorgeschlagen, wie bei einem abgeschlossenen Wechsel.
- **Abbrechen während der Bewegung.** Ein Abbruch während `MOVING_TO_CHANGE` / `PROBING` sendet einen Vorschub-Hold und `requestResetBeforeResume()`: der nächste Fortsetzungsversuch wird zu einem Soft-Reset, sodass die abgebrochene Sequenz nie neu gestartet werden kann (wie bei STOP der Sonde).
- **Kein Timeout, während der Benutzer arbeitet.** Es läuft kein Timeout, solange der Bildschirm auf den Werkzeugwechsel durch den Benutzer wartet (`WAITING_USER`); ein neues `TOOL_CHANGE_TIMEOUT_MS` (60 s) startet, wenn die Sequenz weitergeht. Ein ausstehendes Timeout endet nur bei IDLE: jede andere Änderung (zum Beispiel HOLD → RUN nach einem verspäteten Resume) ist nicht das Ende der Sequenz; ein ALARM beendet sie über die Alarmbehandlung.
- **Fehleranzeige.** Fehler erhalten ein Warnsymbol unter der Meldung (Fehlerfarbe, orange für eine Warnung); die Meldung hat eine feste Breite und scrollt, statt von Rand zu Rand zu gehen. Fehlerwerte werden ohne Beachtung der Groß-/Kleinschreibung verglichen (`ERROR:<code>` / `Error:…`).
- **Sonde vom Werkzeugwechsel aus.** "Benutzer hat die Sonde gestoppt" und "ohne Sonde abgebrochen" werden wie "Ignore" gemeldet: M61Q war bereits erfolgreich, nichts wurde abgebrochen. Die von hier geöffnete Sonden-Anzeige misst Z und zeigt einen Hinweis statt `Idle`.
- **Schutz gegen bleibende Tonstummaltung.** `SoundMuteGuard` (RAII) stellt den gespeicherten Stummzustand auf jedem Ausgangspfad von `create()` wieder her (normale Rückkehr, frühzeitige Rückkehr, Exception), damit der Buzzer nie bis zum Neustart stumm bleiben kann.
- Kleine Einheit `mm` / `in` nach den Titeln MPos / WPos (Einheit der gemeldeten Positionen).

UX-Ablauf: [change_tool_screen.md](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md).

---

## Design-Dokumente (Repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
