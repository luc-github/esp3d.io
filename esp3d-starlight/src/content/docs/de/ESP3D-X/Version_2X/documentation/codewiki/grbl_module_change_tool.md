---
title: "grbl_module_change_tool"
---

# grbl_module_change_tool

## Einführung

Das Modul `grbl_module_change_tool` implementiert die **Ansicht Werkzeugwechsel** für das Ziel grbl CNC-Firmware. Es stellt einen vollständigen Benutzerablauf zum Verwalten von Werkzeugwechseln an einer von grbl gesteuerten CNC-Maschine bereit und unterstützt zwei unterschiedliche Betriebsmodi: einen physischen **CHANGE** (M6T), der die Firmware anhält, damit der Bediener das Schneidwerkzeug physisch wechseln kann, und einen logischen **SET** (M61Q), der die aktive Werkzeugnummer im Firmware-Status aktualisiert, ohne die Maschine zu bewegen.

Die Ansicht wird von LVGL gesteuert, läuft auf Core 1 und folgt den gleichen sicheren, timerbasierten Übergangs- und Lifecycle-Mustern, die im restlichen UI des CNC-Handbediengeräts verwendet werden. Sie registriert sich für das beobachtbare System `ESP3DValues` für den Firmware-Status, den Parser-Status und die aktuellen Maschinenpositionen; alle Aktualisierungen werden auf Änderungen geprüft, bevor LVGL-Objekte berührt werden.

**Quelldatei:** `main/display/cnc/grbl/screens/change_tool_screen.cpp`  
**Enum des Ansichtstyps:** `ESP3DScreenType::change_tool`

---

## Architektur

### Position des Moduls im System

```mermaid
graph TD
    A[grbl_module_screen_router<br/>esp3d_screen_type.cpp] -->|"createScreen()"| B[grbl_module_change_tool<br/>change_tool_screen.cpp]
    B -->|Navigieren zu| C[grbl_module_probe<br/>probe_screen.cpp]
    C -->|setReturnScreen / Ergebnis| B
    B -->|Zurück navigieren| D[main_screen]
    B -.->|optionales Overlay| E[grbl_module_connection_status<br/>ConnectionStatusComponent]
    B -.->|optionales Overlay| F[cnc_shared / firmware_status<br/>FirmwareStatusComponent]
    B -->|GCode-Befehle| G[CNC_Firmware_Integration<br/>esp3d_gcode_host_service]
    H[Core_Platform / ESP3DValues] -->|Registrierungen| B
```

Die Ansicht ist im grbl-Ansichten-Router ([grbl_module_screen_router](grbl_module_screen_router.md)) neben allen anderen grbl-Zielansichten registriert. Wenn der Router `ESP3DScreenType::change_tool` empfängt, delegiert er an `changeToolScreen::create()`.

---

## Komponentenstruktur

```mermaid
graph LR
    subgraph grbl_module_change_tool
        CT[Namespace changeToolScreen]
        ST[Enum ToolChangeState]
        TM[Enum ToolChangeMode]
        PC[PanelComponent<br/>Kopfzeile der Werkzeugauswahl]
        PD[Positionsanzeige<br/>WPos / MPos]
        SB[Statusleiste]
        FS[Overlay FirmwareStatusComponent]
        CS[Overlay ConnectionStatusComponent]
    end

    CT --> ST
    CT --> TM
    CT --> PC
    CT --> PD
    CT --> SB
    CT --> FS
    CT --> CS
```

| Komponente | Rolle |
|-----------|------|
| `ToolChangeState` | Interne Zustandsmaschine — steuert UI-Beschriftung, Schaltflächenbeschriftungen und zulässige Aktionen |
| `ToolChangeMode` | Wählt den zu sendenden GCode aus — CHANGE (`M6 T<n>`) oder SET (`M61 Q<n>`) |
| `PanelComponent` | Interaktiver Kopfbereich mit den Feldern **Mode** und **Target tool**; der Encoder navigiert/bearbeitet |
| Positionsanzeige | Zweireilige Live-Anzeige von Work-Position (WPos) und Machine-Position (MPos) pro Achse |
| Statusleiste | Einzeiliger Textbereich, der die aktuelle Statusmeldung widerspiegelt |
| `FirmwareStatusComponent` | Optionales Overlay — zeigt den Alarm-/Besetztstatus der Firmware; über die CNC-Ansichten hinweg gemeinsam genutzt |
| `ConnectionStatusComponent` | Optionales Overlay — zeigt den Zustand der Transportschnittstelle; antippen, um die Ansicht für den Verbindungsstatus zu öffnen |

---

## Zustandsmaschine

Der Lebenszyklus des Werkzeugwechsels ist als explizite Zustandsmaschine modelliert. Der aktuelle Zustand bestimmt, welche Aktionen die mittlere Schaltfläche anbietet (Start / Resume / Cancel) und ob das Panel und die Zurück-Schaltfläche zugänglich sind.

```mermaid
stateDiagram-v2
    [*] --> IDLE : create() - Firmware IDLE

    IDLE --> MOVING_TO_CHANGE : Button1 CHANGE-Modus\nM6 T-Ziel gesendet
    IDLE --> SUCCESS : Button1 SET-Modus\nM61 Q-Ziel gesendet

    MOVING_TO_CHANGE --> WAITING_USER : Firmware-Status HOLD\nWerkzeugwechsel-Pause
    MOVING_TO_CHANGE --> FAILED : ALARM oder Timeout

    WAITING_USER --> PROBING : Button1 RESUME\nGRBL_RT_CYCLE_START gesendet
    WAITING_USER --> CANCELLED : Button1 CANCEL\nfeed-hold + reset

    PROBING --> SUCCESS : Firmware-Status IDLE\ncurrent_tool = target_tool
    PROBING --> FAILED : ALARM oder Timeout

    CANCELLED --> IDLE : Firmware kehrt zu IDLE zurück
    FAILED --> IDLE : Firmware kehrt zu IDLE zurück\nHOLD zu IDLE oder Fehler zu IDLE
    SUCCESS --> IDLE : Benutzer bearbeitet das nächste Ziel\noder betritt die Ansicht erneut
```

### Zustandsreferenz

| Zustand | Bedeutung | Beschriftung der Mittel-Taste |
|-------|---------|---------------------|
| `IDLE` | Bereit zum Start | **Start** |
| `MOVING_TO_CHANGE` | M6-Befehl gesendet; die Firmware fährt zur Wechselposition | **Cancel** |
| `WAITING_USER` | Firmware angehalten (HOLD); der Benutzer wechselt das Werkzeug manuell | **Resume** |
| `PROBING` | Die Firmware tastet die Werkzeuglänge nach dem Fortsetzen ab | **Cancel** |
| `SUCCESS` | Werkzeugwechsel bestätigt; `current_tool` aktualisiert | **Start** (nächster Wechsel) |
| `FAILED` | Fehler, Alarm, Zeitüberschreitung oder gleiches Werkzeug erkannt | **Start** (Wiederholung) |
| `CANCELLED` | Benutzer hat abgebrochen; die Firmware wird zurückgesetzt | *(deaktiviert)* |

---

## Modi des Werkzeugwechsels

```mermaid
flowchart LR
    subgraph CHANGE_mode["CHANGE-Modus (M6)"]
        C1[Ziel T n auswählen] --> C2[Auf Start drücken]
        C2 --> C3[M6 T n senden]
        C3 --> C4[Firmware fährt zur\nPosition des Werkzeugwechsels]
        C4 --> C5[Firmware HOLD\nWerkzeug physisch wechseln]
        C5 --> C6[Auf Resume drücken]
        C6 --> C7[Firmware tastet die\nWerkzeuglänge ab]
        C7 --> C8[Erfolg - T n aktiv]
    end

    subgraph SET_mode["SET-Modus (M61)"]
        S1[Ziel T n auswählen] --> S2[Auf Start drücken]
        S2 --> S3[Sende M61 Q n]
        S3 --> S4[Firmware-Updates\naktuelles Werkzeug - keine Bewegung]
        S4 --> S5[Optional: Abfrage der Messsonde]
    end
```

Der aktive Modus wird umgeschaltet, indem **OK (Taste 0)** gedrückt wird, während das Panel-Element **Mode** den Fokus hat.

---

## Tastenbelegung

Der Bildschirm verwendet drei Hardware-/virtuelle Tasten, die `GenericScreen` zugeordnet sind:

| Taste | Physische ID | Normale Beschriftung | Kontextabhängiges Verhalten |
|--------|-------------|-------------|-----------------------------|
| **OK** | Taste 0 | OK-Symbol | Mode-Feld umschalten ODER Encoder-Bearbeitung im Target-Feld umschalten |
| **Change / Action** | Taste 1 | Change-Symbol | Start / Fortsetzen / Abbrechen je nach `current_state` |
| **Back** | Taste 2 | Back-Symbol | Zur Rückkehr-Ansicht navigieren (gesperrt während aktiver Vorgänge und der Sondierungsentscheidung) |

### Verhalten von Taste 1 nach Zustand

| `current_state` | Aktion von Taste 1 | Gesendeter GCode / Befehl |
|-----------------|-----------------|----------------------|
| `IDLE` + CHANGE-Modus | **Start** des Werkzeugwechsels | `M6 T<target>` |
| `IDLE` + SET-Modus | **Aktuelles Werkzeug setzen** | `M61 Q<target>` |
| `WAITING_USER` | **Fortsetzen** (Zyklusstart) | `GRBL_RT_CYCLE_START` (Echtzeit, hohe Priorität) |
| `MOVING_TO_CHANGE` oder `PROBING` | **Abbrechen** | Feed-Hold + Reset-Sequenz |

---

## Datenfluss

### Registrierung von Werten

```mermaid
graph LR
    V[ESP3DValues\nObservable] -->|parser_state| PSU[on_parser_state_update\nextrahiert aktuelle Werkzeugnummer T]
    V -->|firmware_status| FSU[on_firmware_status_update\nsteuert Zustandsübergänge + Alarm/Wiederherstellung]
    V -->|position_wx/wy/wz\nposition_mx/my/mz| PU[on_positions_update\ngepuffert über position_flush_timer]
    V -->|server_status| CSU[on_connection_status_update\nwird protokolliert und an das Overlay weitergeleitet]

    PSU --> CT[changeToolScreen\ninterner Zustand]
    FSU --> CT
    PU --> CT
    CSU --> CT
```

### Drosselung der Positionsaktualisierung

Positionswerte treffen in hoher Frequenz von der Firmware ein. Ein dedizierter LVGL-Timer (`position_flush_timer`) fasst Aktualisierungen zusammen und schreibt höchstens alle `POSITION_DISPLAY_MIN_INTERVAL_MS + 50 ms` in die Anzeige. Pending-Flags (`wpos_update_pending`, `mpos_update_pending`) verfolgen den Dirty-Status zwischen den Ticks.

```mermaid
sequenceDiagram
    participant FW as Firmware
    participant EV as ESP3DValues
    participant CB as on_positions_update
    participant TM as position_flush_timer
    participant UI as Positionsanzeige

    FW->>EV: Positionsaktualisierung
    EV->>CB: Callback
    CB->>CB: Wert speichern, ausstehendes Flag setzen
    TM->>UI: alle interval ms - flushen, wenn ausstehend
```

### Übergabelogik von `on_firmware_status_update`

Dies ist der Hauptantrieb der Zustandsmaschine. Sie behandelt vier Kategorien von Ereignissen:

1. **`MOVING_TO_CHANGE` → HOLD erkannt** → Übergang zu `WAITING_USER` (der Bediener muss das Werkzeug wechseln)
2. **`WAITING_USER` → RUN erkannt** → Übergang zu `PROBING` (die Firmware probeiert nun)
3. **`PROBING` → IDLE erkannt** → Übergang zu `SUCCESS`; `current_tool` wird auf `target_tool` gesetzt
4. **ALARM erkannt (in einem beliebigen nicht bearbeitbaren Zustand)** → Werkzeug in der Firmware zurücksetzen; Übergang zu `FAILED`
5. **HOLD→IDLE oder Fehler→IDLE-Wiederherstellung** → Übergang zurück zu `IDLE` oder `FAILED` (Absicherung für das gleiche Werkzeug)

---

## Lebenszyklus des Bildschirms

```mermaid
sequenceDiagram
    participant Router as createScreen()
    participant NS as changeToolScreen::create()
    participant Sub as ESP3DValues-Registrierungen
    participant GS as GenericScreen / LVGL

    Router->>NS: create()
    NS->>NS: Ton deaktivieren, Übergangszustand zurücksetzen
    NS->>GS: new GenericScreen (3 Schaltflächen)
    NS->>NS: createToolSelectorHeader()
    NS->>NS: createPositionDisplay()
    NS->>NS: createStatusBar()
    NS->>NS: new FirmwareStatusComponent (std::nothrow)
    NS->>NS: new ConnectionStatusComponent (std::nothrow)
    NS->>Sub: parser_state, firmware_status, 6x Positionen, server_status registrieren
    NS->>NS: setToolChangeState(IDLE or FAILED)
    NS->>NS: handleProbeScreenReturn()
    NS->>NS: Ton wiederherstellen

    Note over NS,GS: Die Ansicht läuft jetzt auf Core 1

    GS-->>NS: onScreenDestroy (LV_EVENT_DELETE)
    NS->>NS: prepareForDestruction()
    NS->>Sub: Alle Registrierungen aufheben
    NS->>NS: Panel, Overlays löschen
    NS->>NS: ui_manager.unregisterScreen()
    NS->>NS: screen_instance löschen
```

### Zerstörungsschutz

Das Modul verwendet die projektstandardmäßigen `ESP3D_TRANSITION_*`-Makros, um einen double-free und eine vorzeitige Zerstörung zu verhindern:

- `is_prepared_for_destruction` — wird gesetzt, bevor eine Navigation startet; unterdrückt die Callbacks der Registrierung.
- `cleanup_timer` + `transition_timer` — zweistufige LVGL-Timer-Sequenz: `cleanup_timer_cb` schließt den Abbau ab, danach ruft `transition_timer_cb` `createScreen()` für die nächste Ansicht auf.
- Die Zurück-Navigation ist blockiert, solange `current_state` den Wert `MOVING_TO_CHANGE`, `WAITING_USER` oder `PROBING` hat und solange `awaiting_probe_decision` true ist.

---

## Integration der Probe-Ansicht

Wenn ein `SET`-Vorgang (M61Q) erfolgreich ist und ein optionaler Probe-Schritt gewünscht wird, zeigt die Ansicht eine Eingabeaufforderung innerhalb der Ansicht mit zwei Auswahlmöglichkeiten:

- **Probe** — navigiert zu `grbl_module_probe`, wobei die Ansicht zum Werkzeugwechsel als Rückkehrziel gesetzt wird.
- **Ignore** — verwirft die Eingabeaufforderung und bleibt im Zustand SUCCESS.

```mermaid
sequenceDiagram
    participant CTS as changeToolScreen
    participant MSG as Overlay für die Abtastabfrage
    participant PRB as probeScreen

    CTS->>MSG: showProbePrompt(true)
    MSG-->>CTS: onIgnoreButtonClick
    CTS->>CTS: SUCCESS-Zustand - "aktuelles Werkzeug auf TX gesetzt"

    MSG-->>CTS: onProbeButtonClick
    CTS->>PRB: probeScreen::setReturnScreen(change_tool)
    CTS->>PRB: probeScreen::clearResult()
    CTS->>CTS: prepareForDestruction()
    CTS->>PRB: createScreen(ESP3DScreenType::probe)

    PRB-->>CTS: kehrt zur Ansicht change_tool zurück
    CTS->>CTS: handleProbeScreenReturn()
    CTS->>CTS: liest probeScreen::getResult()
```

## Panel-Komponente — Werkzeugauswahl

Der Kopfbereich ist eine interaktive `PanelComponent` mit zwei Elementen:

| Panel-Element | ID | Inhalt | Encoder-Interaktion |
|-----------|-----|---------|---------------------|
| **Mode** | `ITEM_ID_MODE` | Text `CHANGE` oder `SET` | Nicht encodereditierbar; Umschalten mit der OK-Taste |
| **Target** | `ITEM_ID_TARGET` | Ziel-Werkzeugnummer `T<n>` | Der Encoder erhöht/verringert den Wert im Bearbeitungsmodus |

Der Encoder wechselt über `panel_component->enableEncoderFor()` zwischen dem **Navigationsmodus** (der Fokus wandert zwischen den Elementen) und dem **Bearbeitungsmodus** (der Encoder ändert den Wert des fokussierten Elements). Der Ziel-Werkzeugwert wird in `saved_target_tool` gespeichert und übersteht die Neuerstellung der Ansicht (z. B. bei der Rückkehr von der Sonde-Ansicht).

---

## Timeout-Behandlung

Ein Watchdog-`timeout_timer` wird gestartet, sobald `MOVING_TO_CHANGE` beginnt. Erreicht die Firmware `HOLD` nicht innerhalb des konfigurierten Timeouts:

```mermaid
sequenceDiagram
    participant TM as timeout_timer
    participant CTS as changeToolScreen
    participant GCH as GCodeHost
    participant FW as Firmware

    TM->>CTS: timeoutCallback()
    CTS->>GCH: feed-hold + Reset senden
    GCH->>FW: Echtzeit-Befehl
    alt Firmware bereits IDLE
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    else Firmware noch beschäftigt
        CTS->>CTS: pending_timeout_revert = true
        FW-->>CTS: on_firmware_status_update("IDLE")
        CTS->>CTS: setToolChangeState(FAILED, "timeout")
    end
```

Das Flag `pending_timeout_revert` ist ein Mechanismus für verzögerte Fehlermeldung: Ist die Firmware zum Zeitpunkt des Timeout-Auftretens noch nicht IDLE, wird der Zustand FAILED stattdessen beim nächsten Übergang nach IDLE angewendet, wodurch ein Race Condition zwischen dem Timer und dem Status-Callback der Firmware vermieden wird.

---

## Parser-Zustand — Extraktion des aktuellen Werkzeugs

`on_parser_state_update` parst die Parser-Statuszeile im `$G`/`$I`-Stil von grbl, um die aktive Werkzeugnummer (`T<n>`) zu extrahieren, und hält `current_tool` synchron mit dem, was die Firmware meldet. Aktualisierungen werden nur angewendet, wenn `current_state` ein editierbarer Zustand ist (IDLE, SUCCESS, FAILED, CANCELLED), um das Überschreiben eines laufenden Vorgangs zu vermeiden.

---

## Abhängigkeiten

| Abhängigkeit | Modulverweis | Verwendung für |
|-----------|-----------------|----------|
| `GenericScreen` | [common_screens](common_screens.md) | Bildschirm-Container + virtuelle Tastenleiste mit 3 Tasten |
| `PanelComponent` | [ui_components](ui_components.md) | Interaktiver Modus-/Zielauswahl mit Encoder-Unterstützung |
| `FirmwareStatusComponent` | [cnc_shared](cnc_shared.md) | Optionale Überlagerung für Firmware-Alarme |
| `ConnectionStatusComponent` | [grbl_module_connection_status](grbl_module_connection_status.md) | Optionale Überlagerung für den Übertragungsstatus |
| `probeScreen` | [grbl_module_probe](grbl_module_probe.md) | Optionaler Sonden-Ablauf nach SET |
| `ESP3DValues` / `esp3dXValues` | [values](values.md) | Observables System für Firmware-Status, Positionen und Verbindung |
| `ESP3DGCodeHostService` | [gcode_host](gcode_host.md) | Senden von M6, M61, Zyklusstart in Echtzeit und Feed-Hold-Befehlen |
| `ESP3DTranslationService` | [translations](translations.md) | Alle für den Benutzer sichtbaren Statusmeldungen |
| `UIManager` / `ui_manager` | [ui_core](ui_core.md) | Bildschirmregistrierung, Ausrichtungswinkel |
| `createScreen()`-Router | [grbl_module_screen_router](grbl_module_screen_router.md) | Bildschirmübergänge zu/von change_tool |

---

## Beziehung zu parallelen Implementierungen

Der Bildschirm zum Werkzeugwechsel in grbl ist eine von drei parallelen Implementierungen, die dasselbe UX-Design teilen:

```mermaid
graph TD
    CTS[UX-Muster des change_tool_screen]
    CTS --> G[grbl_module_change_tool\nM6 T / M61 Q - grbl-Dialekt]
    CTS --> GH[grblHAL-Version\ngrblHAL-Dialekt]
    CTS --> FN[fluidnc_module_change_tool\nFluidNC-Dialekt]
```

Alle drei implementieren identische Zustandsmaschinen und UX-Abläufe. Die grbl-Variante verwendet grbl-spezifische GCode-Befehle (`M6 T<n>`, `M61 Q<n>`, `GRBL_RT_CYCLE_START`) und parst das Statusantwortformat von grbl. Siehe [fluidnc_module_change_tool](fluidnc_module_change_tool.md) für das FluidNC-Äquivalent.

---

## LVGL-Einschränkungen

- Alle UI-Operationen (Objekterstellung, Event-Callbacks, Timer-Callbacks) laufen auf **Core 1** im LVGL-Task-Kontext — niemals aus Kommunikations- oder GCode-Host-Tasks.
- Der `position_flush_timer` bündelt Positionsaktualisierungen mit hoher Frequenz, damit der LVGL-Task nicht durch direkte `lv_label_set_text`-Aufrufe bei jedem Firmware-Status-Poll überlastet wird.
- Die Zerstörung des Bildschirms wird über `cleanup_timer` / `transition_timer` verzögert, um das Löschen von LVGL-Objekten innerhalb von Event-Callbacks zu vermeiden.
- Alle Speicherzuweisungen im Heap für Overlay-Komponenten verwenden `std::nothrow`; schlägt die Zuweisung fehl, wird das Overlay als nicht vorhanden behandelt, anstatt die Firmware zum Absturz zu bringen.

---

## Hinweise zum Speicher

- `screen_instance` (`GenericScreen*`), `panel_component`, `firmware_status_component` und `connection_status_component` werden im Heap mit `new (std::nothrow)` alloziert.
- `last_firmware_state` ist ein `std::string`, der nur in unkritischen Aktualisierungspfaden verwendet wird; nicht in den heißen Pfaden.
- Statische Zustandsvariablen (`current_tool`, `target_tool`, `saved_target_tool`, `returning_from_probe` usw.) sind statische Variablen im Modulbereich. Sie bleiben innerhalb derselben Firmware-Sitzung über die erneute Erstellung des Bildschirms hinweg erhalten, damit ein Wechsel zum Sondenbildschirm und die Rückkehr weder die Werkzeugauswahl des Benutzers noch den Kontext des laufenden Vorgangs verlieren.


## Änderungen an a14

- **Abbrechen während der Bewegung.** Ein Abbruch während `MOVING_TO_CHANGE` / `PROBING` sendet einen Feed-Hold und `requestResetBeforeResume()`: der nächste Fortsetzungsversuch wird zu einem Soft-Reset, sodass die abgebrochene Sequenz niemals neu gestartet werden kann (wie bei STOP der Sonde).
- **Kein Timeout, solange der Benutzer arbeitet.** Es läuft kein Timeout, solange der Bildschirm darauf wartet, dass der Benutzer das Werkzeug wechselt (`WAITING_USER`); ein neues `TOOL_CHANGE_TIMEOUT_MS` (60 s) startet, wenn die Sequenz weitergeht. Ein ausstehendes Timeout endet nur bei IDLE: jede andere Änderung (zum Beispiel HOLD → RUN nach einem verspäteten Resume) ist nicht das Ende der Sequenz; ein ALARM beendet sie über die Alarmbehandlung.
- **Fehleranzeige.** Fehler erhalten ein Warnsymbol unter der Meldung (Fehlerfarbe); die Meldung hat eine feste Breite und scrollt, anstatt von Rand zu Rand zu gehen. Fehlerwerte werden case-insensitiv abgeglichen (`ERROR:<code>` / `Error:…`).
- **Sonde aus dem Werkzeugwechsel.** "Benutzer hat die Sonde gestoppt" und "zurückgezogen ohne Sonderung" werden wie "Ignore" gemeldet: M61Q war bereits erfolgreich, nichts wurde abgebrochen. Der von hier geöffnete Sondenbildschirm misst Z und zeigt einen Hinweis anstelle von `Idle`.
- **Stummschaltungsschutz.** `SoundMuteGuard` (RAII) stellt den gespeicherten Stumm-Status auf jedem Verlassenspfad von `create()` wieder her (normale Rückkehr, frühzeitige Rückkehr, Ausnahme), damit der Buzzer niemals bis zum Neustart stumm bleiben kann.
- Kleine Einheit `mm` / `in` nach den Titeln MPos / WPos (Einheit der gemeldeten Positionen).

---

## Design-Dokumente (Repository)

- [change_tool_screen](https://github.com/luc-github/ESP3D-X/blob/main/docs/ux_flows/fluidnc/change_tool_screen.md)
